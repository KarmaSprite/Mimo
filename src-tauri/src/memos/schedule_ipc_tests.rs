#[path = "schedule_ipc_tests/g05.rs"]
mod g05;

use super::{invoke, memo_get, memo_save, Change, MemoDb};
use crate::{schedule, understanding};
use chrono::DateTime;
use serde_json::{json, Value};
use std::{sync::Barrier, thread};
use tauri::{
    test::{mock_builder, mock_context, noop_assets, MockRuntime},
    App, Manager, WebviewWindow, WebviewWindowBuilder,
};

const MONDAY: &str = "2026-12-14";
const FRIDAY: &str = "2026-12-18";

struct ScheduleIpc {
    main: WebviewWindow<MockRuntime>,
    quick: WebviewWindow<MockRuntime>,
    app: App<MockRuntime>,
    _data: tempfile::TempDir,
}

impl ScheduleIpc {
    fn new() -> Self {
        let data = tempfile::tempdir().unwrap();
        let app = mock_builder()
            .manage(MemoDb::new(Some(data.path().to_path_buf())))
            .manage(schedule::Previews::default())
            .manage(schedule::planning::Pending::default())
            .invoke_handler(tauri::generate_handler![
                memo_save,
                memo_get,
                understanding::interpret_preview,
                understanding::interpret_memo,
                understanding::confirm_suggestion,
                understanding::undo_suggestion,
                schedule::planning::plan_candidates,
                schedule::planning::plan_preview,
                schedule::planning::plan_confirm,
                schedule::schedule_day,
                schedule::schedule_preview,
                schedule::schedule_confirm,
                schedule::schedule_undo,
                schedule::schedule_note_plan,
                schedule::schedule_reorder
            ])
            .build(mock_context(noop_assets()))
            .unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let quick = WebviewWindowBuilder::new(&app, "quick", Default::default())
            .build()
            .unwrap();
        Self {
            main,
            quick,
            app,
            _data: data,
        }
    }

    fn call(&self, command: &str, args: Value) -> Value {
        invoke(&self.main, command, args)
            .unwrap_or_else(|error| panic!("{command} failed with {error}"))
    }

    fn day(&self, day: &str) -> Vec<Value> {
        let response = self.call("schedule_day", json!({"day":day}));
        assert_eq!(response["day"], day);
        response["items"].as_array().unwrap().clone()
    }

    fn save_memo(&self, input: Value) -> Value {
        invoke(&self.quick, "memo_save", json!({"input":input})).unwrap()
    }

    fn interpret_memo(&self, memo: &Value) -> Value {
        self.call(
            "interpret_memo",
            json!({"input":{
                "id":memo["id"], "rev":memo["rev"], "actionId":uuid::Uuid::new_v4().to_string(),
                "trigger":"organize", "selected":false, "reference":""
            }}),
        )
    }

    fn preview(&self, title: &str, start: &str, end: &str, place: &str) -> Value {
        self.call(
            "schedule_preview",
            json!({"input":{
                "action":"add",
                "title":title,
                "startMs":timestamp(start),
                "endMs":timestamp(end),
                "place":place,
                "reminderMin":30
            }}),
        )
    }

    fn confirm(&self, preview: &Value) -> Value {
        self.call("schedule_confirm", json!({"token":preview["token"]}))
    }
}

fn memo_input(text: &str, reference: &str, selected: bool) -> Value {
    json!({
        "id":null, "requestId":uuid::Uuid::new_v4().to_string(), "expectedRevision":null,
        "selected":selected, "reference":reference, "plain":text, "title":"", "images":[],
        "body":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":text}]}]}
    })
}

#[test]
fn widget_receives_tasks_and_local_promotions_but_no_private_or_unrelated_notes() {
    let ipc = ScheduleIpc::new();
    let ordinary = ipc.save_memo(memo_input("乐谱摘抄", MONDAY, false));
    let promoted = ipc.save_memo(memo_input("洗衣液", MONDAY, false));
    let task = ipc.save_memo(memo_input("记得交报告", MONDAY, false));
    assert_eq!(ipc.day(MONDAY).len(), 3);
    let widget = |ids: Value| {
        invoke(
            &ipc.quick,
            "schedule_day",
            json!({"day":MONDAY,"widgetTaskIds":ids}),
        )
        .unwrap()
    };
    let first = widget(json!([]));
    assert_eq!(first["items"].as_array().unwrap().len(), 1);
    assert_eq!(first["items"][0]["sourceId"], task["id"]);
    let next = widget(json!([promoted["id"]]));
    let items = next["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(item_with_source(items, &promoted["id"])["title"], "洗衣液");
    assert!(items.iter().all(|i| i["evidence"].is_null()));
    assert!(items.iter().all(|i| i["sourceId"] != ordinary["id"]));
    ipc.app
        .state::<MemoDb>()
        .with(|store| {
            store.change(Change {
                id: promoted["id"].as_str().unwrap().into(),
                request_id: uuid::Uuid::new_v4().to_string(),
                action: "mask".into(),
                expected_revision: 1,
            })
        })
        .unwrap();
    assert_eq!(widget(json!([promoted["id"]])), first);
    assert_eq!(ipc.day(MONDAY).len(), 2);
}

fn timestamp(text: &str) -> i64 {
    DateTime::parse_from_rfc3339(text)
        .unwrap()
        .timestamp_millis()
}

fn item_with_source<'a>(items: &'a [Value], source: &Value) -> &'a Value {
    items
        .iter()
        .find(|item| item["sourceId"] == *source)
        .unwrap_or_else(|| panic!("missing schedule item for {source}"))
}

#[test]
fn g04_m05_confirms_report_links_to_original_and_undoes_from_g03() {
    let ipc = ScheduleIpc::new();
    let cases: Value =
        serde_json::from_str(include_str!("../../../examples/acceptance.json")).unwrap();
    let example = cases["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|example| example["id"] == "M05")
        .unwrap();
    let text = example["action_or_input"].as_str().unwrap();
    let memo = ipc.save_memo(memo_input(text, MONDAY, true));
    let source_id = &memo["id"];
    let review = ipc.interpret_memo(&memo);
    let items = review["items"].as_array().unwrap();
    let course = items
        .iter()
        .find(|item| item["value"]["intent"] == "change")
        .unwrap();
    assert_eq!(course["blocked"], true);
    let deadline = timestamp("2026-12-18T17:00:00+08:00");
    let report = items
        .iter()
        .find(|item| item["value"]["dueMs"] == deadline)
        .unwrap();
    assert_eq!(report["blocked"], false);
    assert!(ipc
        .day(FRIDAY)
        .iter()
        .all(|item| item["kind"] != "deadline"));
    let receipt = ipc.call("confirm_suggestion", json!({"token":report["token"]}));
    assert_eq!(receipt["duplicate"], false);

    let friday = ipc.day(FRIDAY);
    let [item] = friday.as_slice() else {
        panic!("expected just the confirmed report: {friday:?}")
    };
    assert_eq!(item["kind"], "deadline");
    assert_eq!(item["dueMs"], deadline);
    assert!(item["startMs"].is_null());
    assert_eq!(item["sourceId"], *source_id);
    assert_eq!(item["sourceRev"], memo["rev"]);
    assert_eq!(item["evidence"], "实验报告本周五17点前交");
    let reopened = ipc.call("memo_get", json!({"id":item["sourceId"],"reveal":false}));
    assert_eq!(reopened["plain"], text);
    assert_eq!(reopened["reference"], MONDAY);
    assert!(ipc.day("2026-12-17").is_empty());

    let query = || {
        ipc.call(
            "interpret_preview",
            json!({"text":"我今天有什么", "selected":false, "reference":FRIDAY}),
        )
    };
    assert_eq!(query()["results"][0]["sourceId"], *source_id);
    ipc.call("undo_suggestion", json!({"undoId":receipt["undoId"]}));
    assert_eq!(query()["results"], json!([]));
    let friday = ipc.day(FRIDAY);
    assert_eq!(item_with_source(&friday, source_id)["kind"], "unassigned");
}

#[test]
fn g04_confirmed_meeting_and_same_time_deadline_appear_once_without_conflict() {
    let ipc = ScheduleIpc::new();
    let meeting = ipc.save_memo(memo_input("明天下午三点开会", MONDAY, false));
    let report = ipc.save_memo(memo_input("明天下午三点前交报告", MONDAY, false));
    for memo in [&meeting, &report] {
        let review = ipc.interpret_memo(memo);
        let [suggestion] = review["items"].as_array().unwrap().as_slice() else {
            panic!("expected one suggestion: {review:?}");
        };
        assert_eq!(suggestion["blocked"], false);
        let receipt = ipc.call("confirm_suggestion", json!({"token":suggestion["token"]}));
        assert_eq!(receipt["duplicate"], false);
    }

    let tuesday = ipc.day("2026-12-15");
    let [fixed, deadline] = tuesday.as_slice() else {
        panic!("expected just the confirmed meeting and deadline: {tuesday:?}");
    };
    let at_three = timestamp("2026-12-15T15:00:00+08:00");
    assert_eq!(fixed["sourceId"], meeting["id"]);
    assert_eq!(fixed["kind"], "fixed");
    assert_eq!(fixed["startMs"], at_three);
    assert!(fixed["endMs"].is_null());
    assert!(fixed["dueMs"].is_null());
    assert_eq!(deadline["sourceId"], report["id"]);
    assert_eq!(deadline["kind"], "deadline");
    assert_eq!(deadline["dueMs"], at_three);
    assert!(deadline["startMs"].is_null());
    assert!(deadline["endMs"].is_null());
    for item in [fixed, deadline] {
        assert_eq!(item["conflict"], false);
        assert_eq!(item["conflictWith"], json!([]));
    }
    assert!(ipc.day(MONDAY).is_empty());
    assert!(ipc.day("2026-12-16").is_empty());
}

#[test]
fn g04_action_time_is_visible_but_not_a_busy_interval() {
    let ipc = ScheduleIpc::new();
    let action = ipc.save_memo(memo_input("明天下午三点复习英语", MONDAY, false));
    let review = ipc.interpret_memo(&action);
    let candidate = &review["items"][0];
    assert_eq!(candidate["value"]["kind"], "action");
    ipc.call("confirm_suggestion", json!({"token":candidate["token"]}));
    let tuesday = ipc.day("2026-12-15");
    assert_eq!(tuesday.len(), 1);
    assert_eq!(tuesday[0]["kind"], "unassigned");
    assert_eq!(
        tuesday[0]["startMs"],
        timestamp("2026-12-15T15:00:00+08:00")
    );
    assert_eq!(tuesday[0]["fixed"], false);
    assert!(ipc.day(MONDAY).is_empty());
    let other = ipc.preview(
        "联席会",
        "2026-12-15T14:30:00+08:00",
        "2026-12-15T16:00:00+08:00",
        "前厅",
    );
    assert_eq!(other["conflicts"], json!([]));
}

#[test]
fn g04_manual_meeting_preview_is_read_only_and_undo_releases_conflicts() {
    let ipc = ScheduleIpc::new();
    let first_start = "2026-12-17T14:00:00+08:00";
    let first_end = "2026-12-17T15:00:00+08:00";
    let second_start = "2026-12-17T14:30:00+08:00";
    let second_end = "2026-12-17T15:35:00+08:00";
    let day = "2026-12-17";

    let first = ipc.preview("项目例会", first_start, first_end, "会议室301");
    assert!(first["before"].is_null());
    assert_eq!(first["conflicts"], json!([]));
    assert!(ipc.day(day).is_empty());
    let first_receipt = ipc.confirm(&first);
    assert_eq!(first_receipt["duplicate"], false);

    let second = ipc.preview("评审会议", second_start, second_end, "会议室302");
    assert_eq!(second["conflicts"].as_array().unwrap().len(), 1);
    assert_eq!(second["conflicts"][0]["title"], "项目例会");
    assert_eq!(second["conflicts"][0]["place"], "会议室301");
    assert_eq!(second["conflicts"][0]["startMs"], timestamp(first_start));
    assert_eq!(second["after"]["title"], "评审会议");
    assert_eq!(second["after"]["place"], "会议室302");
    assert_eq!(second["after"]["startMs"], timestamp(second_start));
    assert_eq!(second["after"]["endMs"], timestamp(second_end));
    assert_eq!(second["after"]["conflictWith"], json!(["项目例会"]));
    assert_eq!(ipc.day(day).len(), 1);

    let receipt = ipc.confirm(&second);
    let fixed = ipc.day(day);
    let [first, second] = fixed.as_slice() else {
        panic!("expected two meetings: {fixed:?}");
    };
    assert_eq!(first["kind"], "fixed");
    assert_eq!(first["title"], "项目例会");
    assert_eq!(first["conflictWith"], json!(["评审会议"]));
    assert_eq!(first["conflict"], true);
    assert_eq!(second["title"], "评审会议");
    assert_eq!(second["conflictWith"], json!(["项目例会"]));
    assert_eq!(second["conflict"], true);
    assert_eq!(second["reminderMin"], 30);

    ipc.call("schedule_undo", json!({"undoId":receipt["undoId"]}));
    let remaining = ipc.day(day);
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0]["id"], first["id"]);
    assert_eq!(remaining[0]["reminderMin"], 30);
    assert_eq!(remaining[0]["conflict"], false);
    assert_eq!(remaining[0]["conflictWith"], json!([]));
}

#[test]
fn g04_two_windows_can_confirm_one_token_once_and_old_conflict_previews_expire() {
    let ipc = ScheduleIpc::new();
    let day = "2026-12-17";
    let stale = ipc.preview(
        "旧预览",
        "2026-12-17T14:45:00+08:00",
        "2026-12-17T15:30:00+08:00",
        "会议室302",
    );
    let pending = ipc.preview(
        "并发确认",
        "2026-12-17T14:00:00+08:00",
        "2026-12-17T15:00:00+08:00",
        "会议室301",
    );
    assert_eq!(stale["conflicts"], json!([]));
    assert_eq!(pending["conflicts"], json!([]));

    let gate = Barrier::new(2);
    let confirm = |window| {
        gate.wait();
        invoke(
            window,
            "schedule_confirm",
            json!({"token":pending["token"]}),
        )
    };
    let results = thread::scope(|scope| {
        let main = scope.spawn(|| confirm(&ipc.main));
        let quick = scope.spawn(|| confirm(&ipc.quick));
        [main.join().unwrap(), quick.join().unwrap()]
    });
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .find_map(|result| result.as_ref().err())
            .unwrap(),
        "stale_revision"
    );
    assert_eq!(
        invoke(
            &ipc.quick,
            "schedule_confirm",
            json!({"token":stale["token"]})
        )
        .unwrap_err(),
        "stale_revision"
    );
    let items = ipc.day(day);
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["title"], "并发确认");
}

#[test]
fn g04_cross_midnight_is_one_entry_and_touching_midnight_does_not_cross() {
    let ipc = ScheduleIpc::new();
    let first_day = "2026-12-21";
    let second_day = "2026-12-22";
    let crossing = ipc.preview(
        "跨日项目交接",
        "2026-12-21T23:10:00+08:00",
        "2026-12-22T00:30:00+08:00",
        "会议室301",
    );
    let before_midnight = ipc.preview(
        "午夜结束",
        "2026-12-20T23:15:00+08:00",
        "2026-12-21T00:00:00+08:00",
        "会议室302",
    );
    let receipt = ipc.confirm(&crossing);
    ipc.confirm(&before_midnight);

    assert_eq!(ipc.day("2026-12-20")[0]["title"], "午夜结束");
    let first = ipc.day(first_day);
    let second = ipc.day(second_day);
    assert_eq!(first.len(), 1);
    assert_eq!(second.len(), 1);
    assert_eq!(first[0]["title"], "跨日项目交接");
    assert_eq!(first[0]["id"], second[0]["id"]);
    assert_eq!(first[0]["startMs"], second[0]["startMs"]);
    assert_eq!(first[0]["endMs"], second[0]["endMs"]);
    assert!(ipc.day("2026-12-23").is_empty());

    ipc.call("schedule_undo", json!({"undoId":receipt["undoId"]}));
    assert!(ipc.day(first_day).is_empty());
    assert!(ipc.day(second_day).is_empty());
    assert_eq!(ipc.day("2026-12-20").len(), 1);
}

#[test]
fn g04_m36_and_m39_sorting_and_goal_date_survive_day_navigation() {
    let ipc = ScheduleIpc::new();
    let shop = ipc.save_memo(memo_input("记得买洗衣液", MONDAY, false));
    let rust = ipc.save_memo(memo_input("有空学 Rust", MONDAY, false));
    let first = ipc.day(MONDAY);
    assert_eq!(first[0]["sourceId"], shop["id"]);
    assert_eq!(first[0]["bucket"], "action");
    assert_eq!(first[1]["sourceId"], rust["id"]);
    assert_eq!(first[1]["bucket"], "later");

    let exam = ipc.save_memo(memo_input("明天考 Rust", MONDAY, false));
    let goal = ipc.save_memo(memo_input("准备期末考试", MONDAY, false));
    let reference = ipc.save_memo(memo_input("宿舍门牌 305", MONDAY, false));
    let ranked = ipc.day(MONDAY);
    assert_eq!(ranked[0]["sourceId"], exam["id"]);
    assert_eq!(ranked[0]["bucket"], "action");
    assert_ne!(ranked[0]["reason"], ranked[1]["reason"]);
    assert_eq!(ranked[1]["sourceId"], shop["id"]);
    assert_eq!(ranked[2]["sourceId"], rust["id"]);
    assert_eq!(
        item_with_source(&ranked, &reference["id"])["bucket"],
        "note"
    );
    let goal_item = item_with_source(&ranked, &goal["id"]);
    assert_eq!(goal_item["bucket"], "goal");
    assert!(goal_item["goalDay"].is_null());
    assert_eq!(goal_item["done"], false);

    ipc.call(
        "schedule_reorder",
        json!({"day":MONDAY, "ids":[ranked[2]["id"],ranked[1]["id"],ranked[0]["id"]]}),
    );
    let manual = ipc.day(MONDAY);
    assert_eq!(manual[0]["sourceId"], rust["id"]);
    assert_eq!(manual[1]["sourceId"], shop["id"]);
    assert_eq!(manual[2]["sourceId"], exam["id"]);
    assert!(manual[..3].iter().all(|item| item["locked"] == true));

    ipc.call(
        "schedule_note_plan",
        json!({"id":goal["id"], "rev":goal_item["rev"], "goalDay":"2026-12-16", "done":false}),
    );
    let later = ipc.day(FRIDAY);
    assert_eq!(later[0]["sourceId"], rust["id"]);
    let goal_after_exam = item_with_source(&later, &goal["id"]);
    assert_eq!(goal_after_exam["goalDay"], "2026-12-16");
    assert_eq!(goal_after_exam["done"], false);
    assert_eq!(goal_after_exam["bucket"], "goal");
    assert_eq!(goal_after_exam["kind"], "unassigned");
}

#[test]
fn g04_editing_a_memo_updates_suggested_order_and_keeps_manual_order() {
    let ipc = ScheduleIpc::new();
    let shopping = ipc.save_memo(memo_input("记得买洗衣液", MONDAY, false));
    let rust = ipc.save_memo(memo_input("有空学 Rust", MONDAY, false));
    let original = ipc.day(MONDAY);
    assert_eq!(original[0]["sourceId"], shopping["id"]);
    assert_eq!(original[1]["sourceId"], rust["id"]);
    assert_eq!(original[1]["bucket"], "later");

    let edit_rust = |text: &str, previous: &Value| {
        let mut input = memo_input(text, MONDAY, false);
        input["id"] = previous["id"].clone();
        input["expectedRevision"] = previous["rev"].clone();
        let edited = ipc.save_memo(input);
        assert_eq!(edited["id"], previous["id"]);
        assert!(edited["rev"].as_i64().unwrap() > previous["rev"].as_i64().unwrap());
        edited
    };
    let exam = edit_rust("明天考 Rust", &rust);
    let suggested = ipc.day(MONDAY);
    assert_eq!(suggested.len(), 2);
    assert_eq!(suggested[0]["id"], original[1]["id"]);
    assert_eq!(suggested[0]["sourceRev"], exam["rev"]);
    assert_eq!(suggested[0]["title"], "明天考 Rust");
    assert_eq!(suggested[0]["bucket"], "action");
    assert_ne!(suggested[0]["reason"], original[1]["reason"]);
    assert_eq!(suggested[1]["sourceId"], shopping["id"]);

    ipc.call(
        "schedule_reorder",
        json!({"day":MONDAY, "ids":[suggested[1]["id"],suggested[0]["id"]]}),
    );
    let saved_order = ipc.day(MONDAY);
    assert_eq!(saved_order[0]["id"], suggested[1]["id"]);
    assert_eq!(saved_order[1]["id"], suggested[0]["id"]);
    assert!(saved_order.iter().all(|item| item["locked"] == true));

    let edited_again = edit_rust("明天考 Rust，记得带电脑", &exam);
    let edited_order = ipc.day(MONDAY);
    assert_eq!(edited_order.len(), 2);
    assert_eq!(edited_order[0]["id"], saved_order[0]["id"]);
    assert_eq!(edited_order[1]["id"], saved_order[1]["id"]);
    assert_eq!(edited_order[1]["sourceRev"], edited_again["rev"]);
    assert_eq!(edited_order[1]["reason"], suggested[0]["reason"]);
    assert!(edited_order.iter().all(|item| item["locked"] == true));

    ipc.call("schedule_reorder", json!({"day":MONDAY, "ids":[]}));
    let restored = ipc.day(MONDAY);
    assert_eq!(restored[0]["id"], suggested[0]["id"]);
    assert_eq!(restored[1]["id"], suggested[1]["id"]);
    assert!(restored.iter().all(|item| item["locked"] == false));
}

#[test]
fn g04_masked_memo_meeting_exposes_only_busy_time_in_schedule_and_conflicts() {
    let ipc = ScheduleIpc::new();
    let day = "2026-12-17";
    let evidence = "核对合成项目明细";
    let title = "合成内部评审";
    let place = "会议室908";
    let start = timestamp("2026-12-17T14:00:00+08:00");
    let end = timestamp("2026-12-17T15:00:00+08:00");
    let memo = ipc.save_memo(memo_input(evidence, MONDAY, false));
    let before = ipc.day(day);
    assert_eq!(item_with_source(&before, &memo["id"])["kind"], "unassigned");
    let pending = ipc.call(
        "schedule_preview",
        json!({"input":{
            "action":"add", "title":title, "startMs":start, "endMs":end,
            "place":place, "reminderMin":25, "sourceId":memo["id"],
            "sourceRev":memo["rev"], "evidence":evidence
        }}),
    );
    ipc.confirm(&pending);
    let visible = ipc.day(day);
    let meeting = item_with_source(&visible, &memo["id"]);
    assert_eq!(meeting["kind"], "fixed");
    assert_eq!(meeting["title"], title);
    assert_eq!(meeting["place"], place);
    assert_eq!(meeting["evidence"], evidence);
    assert_eq!(meeting["sourceRev"], memo["rev"]);
    assert_eq!(meeting["reminderMin"], 25);

    let mask = Change {
        id: memo["id"].as_str().unwrap().to_owned(),
        request_id: uuid::Uuid::new_v4().to_string(),
        action: "mask".into(),
        expected_revision: memo["rev"].as_i64().unwrap(),
    };
    // The mock webviews have no foreground focus, so set privacy via the same store.
    ipc.app
        .state::<MemoDb>()
        .with(|store| store.change(mask))
        .unwrap();

    let assert_busy = |item: &Value| {
        assert_eq!(item["kind"], "fixed");
        assert_eq!(item["title"], "忙碌");
        assert_eq!(item["sourceLabel"], "忙碌");
        assert_eq!(item["startMs"], start);
        assert_eq!(item["endMs"], end);
        for field in ["sourceId", "sourceRev", "place", "evidence", "reminderMin"] {
            assert_eq!(item.get(field), Some(&Value::Null), "{field}");
        }
    };
    let masked = ipc.day(day);
    assert_eq!(masked.len(), 1);
    assert_busy(&masked[0]);
    assert_eq!(masked[0]["conflictWith"], json!([]));

    let other = ipc.preview(
        "公开碰头",
        "2026-12-17T14:30:00+08:00",
        "2026-12-17T15:30:00+08:00",
        "会议室303",
    );
    let conflicts = other["conflicts"].as_array().unwrap();
    assert_eq!(conflicts.len(), 1);
    assert_busy(&conflicts[0]);
    assert_eq!(conflicts[0]["conflictWith"], json!([]));
    assert_eq!(other["after"]["conflict"], true);
    assert_eq!(other["after"]["conflictWith"], json!(["忙碌"]));

    ipc.confirm(&other);
    let both = ipc.day(day);
    assert_eq!(both.len(), 2);
    assert_busy(&both[0]);
    assert_eq!(both[0]["conflictWith"], json!(["公开碰头"]));
    assert_eq!(both[1]["title"], "公开碰头");
    assert_eq!(both[1]["conflictWith"], json!(["忙碌"]));
}
