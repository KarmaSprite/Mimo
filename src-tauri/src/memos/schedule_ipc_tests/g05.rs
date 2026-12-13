use super::{invoke, item_with_source, memo_input, timestamp, Change, MemoDb, ScheduleIpc};
use chrono::{DateTime, Utc};
use deskplan_core::{CourseOccurrence, CourseRange, CourseStatus};
use serde_json::{json, Value};
use tauri::Manager;
use uuid::Uuid;

const DAY: &str = "2098-12-17";
const NEXT_DAY: &str = "2098-12-18";
const COURSE_DAY: &str = "2098-12-15";
const NEXT_COURSE_DAY: &str = "2098-12-22";

fn at(day: &str, time: &str) -> i64 {
    timestamp(&format!("{day}T{time}:00+08:00"))
}

fn task(item: &Value) -> Value {
    json!({"id":item["id"], "rev":item["rev"]})
}

fn timed_task(item: &Value, minutes: u32) -> Value {
    json!({"id":item["id"], "rev":item["rev"], "minutes":minutes})
}

fn preview(ipc: &ScheduleIpc, input: Value) -> Value {
    ipc.call("plan_preview", json!({"input":input}))
}

fn confirm(ipc: &ScheduleIpc, preview: &Value) -> Value {
    assert!(preview["token"].is_string(), "{preview:?}");
    ipc.call("plan_confirm", json!({"token":preview["token"]}))
}

fn undo(ipc: &ScheduleIpc, receipt: &Value) {
    assert!(receipt["undoId"].is_string(), "{receipt:?}");
    ipc.call("schedule_undo", json!({"undoId":receipt["undoId"]}));
}

fn placement(item: &Value, start: &str, minutes: u32, locked: bool) -> Value {
    let mut task = timed_task(item, minutes);
    task["locked"] = json!(locked);
    json!({
        "day":DAY, "action":"place", "tasks":[task], "startMs":at(DAY,start)
    })
}

fn block_for<'a>(items: &'a [Value], parent: &Value, start: &str) -> &'a Value {
    items
        .iter()
        .find(|item| {
            item["kind"] == "block"
                && item["parentId"] == parent["id"]
                && item["startMs"] == at(DAY, start)
        })
        .unwrap_or_else(|| panic!("missing block for {parent:?} starting at {start} in {items:?}"))
}

fn due_memo(ipc: &ScheduleIpc, text: &str, due_day: &str, due_time: &str) -> (Value, Value) {
    let memo = ipc.save_memo(memo_input(text, DAY, false));
    let review = ipc.interpret_memo(&memo);
    let due = at(due_day, due_time);
    let suggestion = review["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|suggestion| suggestion["value"]["dueMs"] == due)
        .unwrap_or_else(|| panic!("missing due time {due} in {review:?}"));
    assert_eq!(suggestion["blocked"], false);
    ipc.call("confirm_suggestion", json!({"token":suggestion["token"]}));
    let day = ipc.day(due_day);
    let deadline = item_with_source(&day, &memo["id"]).clone();
    assert_eq!(deadline["kind"], "deadline");
    assert_eq!(deadline["dueMs"], due);
    (memo, deadline)
}

fn seed_courses(ipc: &ScheduleIpc) {
    fn course(id: &str, title: &str, day: &str, start: &str, end: &str) -> CourseOccurrence {
        CourseOccurrence {
            id: id.into(),
            title: title.into(),
            start: DateTime::<Utc>::from_timestamp_millis(at(day, start)).unwrap(),
            end: DateTime::<Utc>::from_timestamp_millis(at(day, end)).unwrap(),
            periods: vec![],
            room: Some("教学楼 101".into()),
        }
    }
    let range = CourseRange {
        status: CourseStatus::Fresh,
        updated_at: DateTime::<Utc>::from_timestamp_millis(at(COURSE_DAY, "00:00")),
        occurrences: vec![
            course("A1", "网络基础", COURSE_DAY, "08:30", "10:05"),
            course("A2", "网络基础", NEXT_COURSE_DAY, "08:30", "10:05"),
            course("B1", "云计算基础", DAY, "14:00", "15:35"),
        ],
    };
    ipc.app
        .state::<MemoDb>()
        .with(|store| {
            store.sync_courses(
                at(COURSE_DAY, "00:00"),
                at(NEXT_COURSE_DAY, "23:00"),
                &range,
            )
        })
        .unwrap();
}

#[test]
fn g05_m40_remove_only_the_dragged_block_and_keep_source_and_deadline() {
    let ipc = ScheduleIpc::new();
    let text = "今天下午五点前交实验报告";
    let (memo, deadline) = due_memo(&ipc, text, DAY, "17:00");
    let first = preview(&ipc, placement(&deadline, "13:00", 30, false));
    assert!(first["changes"][0]["before"].is_null());
    assert_eq!(first["changes"][0]["after"]["parentId"], deadline["id"]);
    assert_eq!(ipc.day(DAY), std::slice::from_ref(&deadline));
    let first_receipt = confirm(&ipc, &first);
    assert_eq!(first_receipt["duplicate"], false);
    assert_eq!(confirm(&ipc, &first)["duplicate"], true);

    let second = preview(&ipc, placement(&deadline, "14:00", 30, false));
    confirm(&ipc, &second);
    let both = ipc.day(DAY);
    let block = block_for(&both, &deadline, "13:00");
    let other = block_for(&both, &deadline, "14:00");
    let remove = preview(
        &ipc,
        json!({"day":DAY, "action":"remove", "tasks":[task(block)]}),
    );
    assert_eq!(remove["changes"][0]["before"]["id"], block["id"]);
    assert!(remove["changes"][0]["after"].is_null());
    assert_eq!(ipc.day(DAY), both);
    let receipt = confirm(&ipc, &remove);
    let remaining = ipc.day(DAY);
    assert!(remaining.iter().all(|item| item["id"] != block["id"]));
    assert_eq!(block_for(&remaining, &deadline, "14:00"), other);
    let due = remaining
        .iter()
        .find(|item| item["kind"] == "deadline")
        .unwrap();
    assert_eq!(due["id"], deadline["id"]);
    assert_eq!(due["dueMs"], at(DAY, "17:00"));
    let source = ipc.call("memo_get", json!({"id":memo["id"],"reveal":false}));
    assert_eq!(source["plain"], text);

    undo(&ipc, &receipt);
    let restored = ipc.day(DAY);
    assert_eq!(block_for(&restored, &deadline, "13:00")["id"], block["id"]);
    assert_eq!(block_for(&restored, &deadline, "14:00"), other);
    assert_eq!(restored.len(), both.len());
}

#[test]
fn g05_m41_stale_adjustment_keeps_the_other_windows_manual_edit() {
    let ipc = ScheduleIpc::new();
    let (_, deadline) = due_memo(&ipc, "今天下午五点前交实验报告", DAY, "17:00");
    let original = preview(&ipc, placement(&deadline, "13:00", 30, false));
    confirm(&ipc, &original);
    let before = ipc.day(DAY);
    let block = block_for(&before, &deadline, "13:00");
    let adjust = preview(
        &ipc,
        json!({
            "day":DAY, "action":"adjust", "tasks":[task(block)],
            "startMs":at(DAY,"14:00"), "endMs":at(DAY,"15:00")
        }),
    );
    assert_eq!(adjust["changes"][0]["after"]["startMs"], at(DAY, "14:00"));
    assert_eq!(ipc.day(DAY), before);

    let manual = invoke(
        &ipc.quick,
        "plan_preview",
        json!({"input":placement(block, "15:30", 30, true)}),
    )
    .unwrap();
    let receipt = invoke(&ipc.quick, "plan_confirm", json!({"token":manual["token"]})).unwrap();
    assert_eq!(
        invoke(&ipc.main, "plan_confirm", json!({"token":adjust["token"]})).unwrap_err(),
        "stale_revision"
    );
    let after = ipc.day(DAY);
    let moved = block_for(&after, &deadline, "15:30");
    assert_eq!(moved["id"], block["id"]);
    assert_eq!(moved["endMs"], at(DAY, "16:00"));
    assert_eq!(moved["locked"], true);
    assert_eq!(
        after.iter().filter(|item| item["kind"] == "block").count(),
        1
    );
    undo(&ipc, &receipt);
    assert_eq!(
        block_for(&ipc.day(DAY), &deadline, "13:00")["id"],
        block["id"]
    );
}

#[test]
fn g05_m05_and_m17_reschedule_after_a_one_off_course_move_and_restore_with_undo() {
    let ipc = ScheduleIpc::new();
    seed_courses(&ipc);
    let a1 = &ipc.day(COURSE_DAY)[0];
    let a2 = ipc.day(NEXT_COURSE_DAY);
    let move_course = preview(
        &ipc,
        json!({
            "day":COURSE_DAY, "action":"courseMove", "tasks":[task(a1)], "place":"实训楼 302",
            "startMs":at(DAY,"14:00"), "endMs":at(DAY,"15:35")
        }),
    );
    assert_eq!(move_course["changes"][0]["before"]["id"], a1["id"]);
    assert_eq!(move_course["changes"][0]["after"]["place"], "实训楼 302");
    assert_eq!(move_course["changes"][0]["after"]["conflict"], true);
    assert_eq!(ipc.day(COURSE_DAY), std::slice::from_ref(a1));
    confirm(&ipc, &move_course);
    assert!(ipc.day(COURSE_DAY).is_empty());
    assert_eq!(ipc.day(NEXT_COURSE_DAY), a2);
    let fixed = ipc.day(DAY);
    assert_eq!(fixed.len(), 2);
    assert!(fixed.iter().all(|item| {
        item["kind"] == "course"
            && item["startMs"] == at(DAY, "14:00")
            && item["endMs"] == at(DAY, "15:35")
            && item["conflict"] == true
    }));

    let (_, report) = due_memo(&ipc, "明天下午五点前交实验报告", NEXT_DAY, "17:00");
    let review = ipc.save_memo(memo_input("记得复习英语", DAY, false));
    let project = ipc.save_memo(memo_input("记得写项目", DAY, false));
    let snapshot = ipc.day(DAY);
    let review = item_with_source(&snapshot, &review["id"]);
    let project = item_with_source(&snapshot, &project["id"]);
    let adjust = preview(
        &ipc,
        json!({
            "day":DAY, "action":"adjust",
            "tasks":[timed_task(&report,60),timed_task(review,40),timed_task(project,90)],
            "startMs":at(DAY,"14:00"), "endMs":at(DAY,"18:00"),
            "breaks":[{"startMs":at(DAY,"16:20"),"endMs":at(DAY,"16:40")}]
        }),
    );
    assert_eq!(adjust["changes"].as_array().unwrap().len(), 2);
    assert_eq!(adjust["skipped"].as_array().unwrap().len(), 1);
    assert_eq!(adjust["skipped"][0]["title"], project["title"]);
    assert!(adjust["skipped"][0]["reason"]
        .as_str()
        .unwrap()
        .contains("90 分钟"));
    assert_eq!(ipc.day(DAY), snapshot);
    let receipt = confirm(&ipc, &adjust);
    let after = ipc.day(DAY);
    assert_eq!(
        block_for(&after, &report, "16:40")["endMs"],
        at(DAY, "17:40")
    );
    assert_eq!(
        block_for(&after, review, "15:35")["endMs"],
        at(DAY, "16:15")
    );
    assert_eq!(
        after.iter().filter(|item| item["kind"] == "course").count(),
        2
    );
    assert_eq!(confirm(&ipc, &adjust)["duplicate"], true);
    assert_eq!(ipc.day(DAY), after);
    undo(&ipc, &receipt);
    assert_eq!(ipc.day(DAY), snapshot);
}

#[test]
fn g05_m06_cancel_and_undo_only_the_selected_occurrence() {
    let ipc = ScheduleIpc::new();
    seed_courses(&ipc);
    let tuesday = ipc.day(COURSE_DAY);
    let next_tuesday = ipc.day(NEXT_COURSE_DAY);
    let cancel = preview(
        &ipc,
        json!({"day":COURSE_DAY, "action":"courseCancel", "tasks":[task(&tuesday[0])]}),
    );
    assert_eq!(cancel["changes"][0]["before"]["id"], tuesday[0]["id"]);
    assert!(cancel["changes"][0]["after"].is_null());
    assert_eq!(ipc.day(COURSE_DAY), tuesday);
    let receipt = confirm(&ipc, &cancel);
    assert!(ipc.day(COURSE_DAY).is_empty());
    assert_eq!(ipc.day(NEXT_COURSE_DAY), next_tuesday);
    undo(&ipc, &receipt);
    let restored = ipc.day(COURSE_DAY);
    assert_eq!(restored.len(), 1);
    for field in ["id", "startMs", "endMs", "title", "place"] {
        assert_eq!(restored[0][field], tuesday[0][field]);
    }
    assert_eq!(ipc.day(NEXT_COURSE_DAY), next_tuesday);
}

#[test]
fn g05_m42_changed_cancelled_course_requests_review_without_reserving_time() {
    let ipc = ScheduleIpc::new();
    seed_courses(&ipc);
    let first = &ipc.day(COURSE_DAY)[0];
    let cancel = preview(
        &ipc,
        json!({"day":COURSE_DAY,"action":"courseCancel","tasks":[task(first)]}),
    );
    let receipt = confirm(&ipc, &cancel);
    let schedule = |day: &str| ipc.call("schedule_day", json!({"day":day}));
    assert_eq!(schedule(COURSE_DAY)["cancelledCourseReview"], false);
    let missing = CourseRange {
        status: CourseStatus::Fresh,
        updated_at: None,
        occurrences: vec![],
    };
    ipc.app
        .state::<MemoDb>()
        .with(|store| {
            store.sync_courses(at(COURSE_DAY, "00:00"), at(COURSE_DAY, "23:59"), &missing)
        })
        .unwrap();
    assert_eq!(schedule(COURSE_DAY)["cancelledCourseReview"], true);
    assert!(ipc.day(COURSE_DAY).is_empty());
    assert_eq!(schedule(NEXT_COURSE_DAY)["cancelledCourseReview"], false);
    assert_eq!(ipc.day(NEXT_COURSE_DAY).len(), 1);
    assert_eq!(
        invoke(
            &ipc.main,
            "schedule_undo",
            json!({"undoId":receipt["undoId"]})
        )
        .unwrap_err(),
        "stale_revision"
    );
}

#[test]
fn g05_m18_and_m19_accept_an_exact_edge_and_show_time_until_deadline() {
    let ipc = ScheduleIpc::new();
    ipc.confirm(&ipc.preview(
        "项目例会",
        "2098-12-17T14:00:00+08:00",
        "2098-12-17T16:00:00+08:00",
        "",
    ));
    let review = ipc.save_memo(memo_input("记得复习英语", DAY, false));
    let day = ipc.day(DAY);
    let review = item_with_source(&day, &review["id"]);
    let exact = preview(
        &ipc,
        json!({
            "day":DAY, "action":"adjust", "tasks":[timed_task(review,60)],
            "startMs":at(DAY,"13:00"), "endMs":at(DAY,"16:00")
        }),
    );
    confirm(&ipc, &exact);
    let day = ipc.day(DAY);
    assert_eq!(block_for(&day, review, "13:00")["endMs"], at(DAY, "14:00"));
    assert_eq!(block_for(&day, review, "13:00")["conflict"], false);

    let (_, report) = due_memo(&ipc, "今天下午四点半前交实验报告", DAY, "16:30");
    let before = ipc.day(DAY);
    let too_late = preview(
        &ipc,
        json!({
            "day":DAY, "action":"adjust", "tasks":[timed_task(&report,45)],
            "startMs":at(DAY,"16:00"), "endMs":at(DAY,"17:00")
        }),
    );
    assert_eq!(too_late["changes"], json!([]));
    assert!(too_late["token"].is_null());
    let reason = too_late["skipped"][0]["reason"].as_str().unwrap();
    assert!(reason.contains("截止前") && reason.contains("30 分钟"));
    assert_eq!(ipc.day(DAY), before);
    assert_eq!(
        invoke(
            &ipc.main,
            "plan_preview",
            json!({"input":placement(&report, "16:00", 45, false)}),
        )
        .unwrap_err(),
        "deadline"
    );
}

#[test]
fn g05_locked_and_masked_blocks_protect_time_and_preview_cancel_preserves_the_snapshot() {
    let ipc = ScheduleIpc::new();
    let text = "记得检查内部合成标记";
    let private = ipc.save_memo(memo_input(text, DAY, false));
    let sorted = ipc.day(DAY);
    let parent = item_with_source(&sorted, &private["id"]);
    let locked = preview(&ipc, placement(parent, "13:00", 60, true));
    confirm(&ipc, &locked);
    let before_mask = ipc.day(DAY);
    let block = block_for(&before_mask, parent, "13:00");
    assert_eq!(block["locked"], true);
    assert_eq!(
        ipc.call("plan_candidates", json!({"day":DAY}))
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["id"] == block["id"])
            .count(),
        0
    );

    ipc.app
        .state::<MemoDb>()
        .with(|store| {
            store.change(Change {
                id: private["id"].as_str().unwrap().into(),
                request_id: Uuid::new_v4().to_string(),
                action: "mask".into(),
                expected_revision: private["rev"].as_i64().unwrap(),
            })
        })
        .unwrap();
    let public = ipc.save_memo(memo_input("记得发项目说明", DAY, false));
    let snapshot = ipc.day(DAY);
    let parent = item_with_source(&snapshot, &public["id"]);
    let masked = snapshot
        .iter()
        .find(|item| item["startMs"] == at(DAY, "13:00"))
        .unwrap();
    assert_eq!(masked["title"], "忙碌");
    assert_eq!(masked["endMs"], at(DAY, "14:00"));
    assert!(masked["sourceId"].is_null());
    assert!(masked["parentId"].is_null());
    assert!(!json!(snapshot).to_string().contains(text));
    assert_eq!(
        invoke(
            &ipc.main,
            "plan_preview",
            json!({"input":placement(parent, "13:30", 30, false)}),
        )
        .unwrap_err(),
        "conflict"
    );

    let abandoned = preview(&ipc, placement(parent, "14:00", 30, false));
    assert!(abandoned["token"].is_string());
    assert_eq!(ipc.day(DAY), snapshot);
    let adjust = preview(
        &ipc,
        json!({
            "day":DAY, "action":"adjust", "tasks":[timed_task(parent,30)],
            "startMs":at(DAY,"13:00"), "endMs":at(DAY,"15:00")
        }),
    );
    assert_eq!(adjust["changes"][0]["after"]["startMs"], at(DAY, "14:00"));
    assert_eq!(ipc.day(DAY), snapshot);
}

#[test]
fn g05_edit_a_manual_meeting_over_its_own_time_and_undo_the_reminder() {
    let ipc = ScheduleIpc::new();
    ipc.confirm(&ipc.preview(
        "项目例会",
        "2098-12-17T13:00:00+08:00",
        "2098-12-17T14:00:00+08:00",
        "会议室 101",
    ));
    let original = ipc.day(DAY);
    let item = &original[0];
    let edit = ipc.call("schedule_preview", json!({"input":{
        "action":"edit", "id":item["id"], "rev":item["rev"], "title":"项目讨论",
        "startMs":at(DAY,"13:30"), "endMs":at(DAY,"14:30"), "reminderMin":10, "place":"会议室 201"
    }}));
    assert_eq!(edit["conflicts"], json!([]));
    assert_eq!(ipc.day(DAY), original);
    let receipt = ipc.confirm(&edit);
    let after = ipc.day(DAY);
    assert_eq!(after.len(), 1);
    assert_eq!(after[0]["id"], item["id"]);
    assert_eq!(after[0]["title"], "项目讨论");
    assert_eq!(after[0]["reminderMin"], 10);
    assert_eq!(after[0]["place"], "会议室 201");
    undo(&ipc, &receipt);
    let restored = ipc.day(DAY);
    assert_eq!(restored.len(), 1);
    for field in ["id", "title", "startMs", "endMs", "place", "reminderMin"] {
        assert_eq!(restored[0][field], item[field]);
    }
    assert_eq!(restored[0]["reminderMin"], 30);
}

#[test]
fn g05_locked_block_requires_a_separate_unlock_before_moving() {
    let ipc = ScheduleIpc::new();
    let memo = ipc.save_memo(memo_input("记得复习英语", DAY, false));
    let day = ipc.day(DAY);
    let parent = item_with_source(&day, &memo["id"]);
    confirm(&ipc, &preview(&ipc, placement(parent, "13:00", 60, true)));
    let original = ipc.day(DAY);
    let block = block_for(&original, parent, "13:00");
    for input in [
        placement(block, "14:00", 60, false),
        placement(block, "13:00", 30, false),
        json!({"day":DAY,"action":"remove","tasks":[task(block)]}),
    ] {
        assert_eq!(
            invoke(&ipc.main, "plan_preview", json!({"input":input})).unwrap_err(),
            "locked"
        );
    }
    assert_eq!(ipc.day(DAY), original);
    confirm(&ipc, &preview(&ipc, placement(block, "13:00", 60, false)));
    let unlocked = ipc.day(DAY);
    let movable = block_for(&unlocked, parent, "13:00");
    assert_eq!(movable["locked"], false);
    let receipt = confirm(&ipc, &preview(&ipc, placement(movable, "14:00", 60, false)));
    assert_eq!(block_for(&ipc.day(DAY), parent, "14:00")["id"], block["id"]);
    undo(&ipc, &receipt);
    assert_eq!(block_for(&ipc.day(DAY), parent, "13:00")["locked"], false);
}
