use deskplan_core::{
    CandidateIntent, CandidateKind, CourseOccurrence, CourseRange, CourseStatus, Proposal,
};
use deskplan_storage::{
    blocks::{Block, BlockChange},
    clock::{ClockAction, ClockView},
    Change, Memo, Save, Store,
};
use rusqlite::Connection;
use serde_json::{json, Value};
use tempfile::tempdir;
use uuid::Uuid;

const MIN: i64 = 60_000;
const SECRET: &str = "PRIVATE_TEST_7391";

fn note(store: &mut Store) -> Memo {
    store
        .save(Save {
            request_id: Uuid::new_v4().to_string(),
            id: None,
            expected_revision: None,
            title: SECRET.into(),
            plain: SECRET.into(),
            body: json!({"type":"doc","content":[{"type":"paragraph"}]}),
            images: vec![],
        })
        .unwrap()
}

fn meeting(title: &str, start: i64) -> Proposal {
    Proposal {
        kind: CandidateKind::Event,
        intent: CandidateIntent::Add,
        title: title.into(),
        evidence: String::new(),
        time_text: None,
        start_ms: Some(start),
        end_ms: Some(start + 1000),
        due_ms: None,
        day: None,
        minutes: None,
        place: None,
        target: None,
        issues: vec![],
    }
}

fn add_reminder(store: &mut Store, title: &str, fire: i64) -> String {
    store
        .add_fixed(meeting(title, fire + MIN), Some(1), None, &[])
        .unwrap()
        .item_id
}

// Use the actual IPC JSON, including camelCase keys and optional fields.
fn act(store: &mut Store, now: i64, input: Value) -> ClockView {
    let action: ClockAction = serde_json::from_value(input).unwrap();
    store.clock_action(action, now).unwrap()
}

fn no_popup(_: usize) -> bool {
    panic!("unexpected external notification")
}

#[test]
fn idle_poll_needs_no_writer_and_the_next_poll_observes_new_work() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let other = Connection::open(root.path().join("deskplan.sqlite3")).unwrap();
    other.execute_batch("BEGIN IMMEDIATE").unwrap();
    assert!(!store.clock_tick(MIN, false, false, no_popup).unwrap());
    other.execute_batch("ROLLBACK").unwrap();

    add_reminder(&mut store, "取资料", 3 * MIN);
    assert!(!store.clock_tick(2 * MIN, false, false, no_popup).unwrap());
    assert!(store.clock_tick(3 * MIN, false, true, no_popup).unwrap());
    assert_eq!(store.clock_read(3 * MIN).unwrap().reminders.len(), 1);
    assert!(!store.clock_tick(3 * MIN, false, true, no_popup).unwrap());
}

#[test]
fn m48_bound_pause_extend_sleep_and_restart_keep_one_session_and_an_open_task() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let task = format!("memo:{}", note(&mut store).id);
    let start = json!({"action":"start","taskId":task,"minutes":2});
    let initial = act(&mut store, 0, start.clone()).focus.unwrap();
    assert!(initial.running);
    assert_eq!(initial.title.as_deref(), Some(SECRET));
    assert_eq!(act(&mut store, 500, start).focus.unwrap().elapsed_ms, 500);
    let paused = act(&mut store, MIN, json!({"action":"pause"}))
        .focus
        .unwrap();
    assert!(!paused.running && !paused.finished);
    drop(store);
    let mut store = Store::open(root.path()).unwrap();
    let extended = act(&mut store, 5 * MIN, json!({"action":"extend","minutes":1}))
        .focus
        .unwrap();
    assert_eq!((extended.elapsed_ms, extended.remaining_ms), (MIN, 2 * MIN));
    assert!(!extended.running);
    act(&mut store, 6 * MIN, json!({"action":"resume"}));
    assert_eq!(
        store.clock_read(7 * MIN).unwrap().focus.unwrap().elapsed_ms,
        2 * MIN
    );
    drop(store);
    let mut store = Store::open(root.path()).unwrap();
    assert!(store.clock_tick(90 * MIN, false, false, no_popup).unwrap());
    assert!(!store.clock_tick(91 * MIN, false, false, no_popup).unwrap());
    let ended = store.clock_read(91 * MIN).unwrap().focus.unwrap();
    assert!(ended.finished && !ended.running);
    assert_eq!((ended.elapsed_ms, ended.remaining_ms), (3 * MIN, 0));
    let continued = act(&mut store, 92 * MIN, json!({"action":"extend"}))
        .focus
        .unwrap();
    assert!(continued.running);
    assert_eq!(continued.remaining_ms, 5 * MIN);
    assert!(act(&mut store, 92 * MIN + 1234, json!({"action":"stop"}))
        .focus
        .is_none());
    assert!(!store.agenda_notes().unwrap()[0].done);
    let db = Connection::open(root.path().join("deskplan.sqlite3")).unwrap();
    let totals: (i64, i64) = db
        .query_row(
            "SELECT count(*),sum(elapsed_ms) FROM focus_sessions",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(totals, (1, 3 * MIN + 1234));
}

#[test]
fn m48_free_timer_switch_is_atomic_and_validates_bindings_and_duration() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let task = format!("memo:{}", note(&mut store).id);
    let first = act(&mut store, 1000, json!({"action":"start"}))
        .focus
        .unwrap();
    assert_eq!(first.remaining_ms, 25 * MIN);
    assert!(first.task_id.is_none() && first.title.is_none());
    for input in [
        json!({"action":"start","minutes":0}),
        json!({"action":"start","taskId":"entry:invalid"}),
        json!({"action":"extend","minutes":1441}),
    ] {
        assert!(store
            .clock_action(serde_json::from_value(input).unwrap(), 2000)
            .is_err());
    }
    let next = act(
        &mut store,
        3333,
        json!({"action":"start","taskId":task,"minutes":1}),
    )
    .focus
    .unwrap();
    assert_eq!(next.task_id.as_ref(), Some(&task));
    assert_eq!(next.elapsed_ms, 0);
    let mut notices = Vec::new();
    for now in [MIN + 3333, MIN + 4000] {
        store
            .clock_tick(now, false, false, |n| {
                notices.push(n);
                true
            })
            .unwrap();
    }
    assert_eq!(notices, [1]);
    let db = Connection::open(root.path().join("deskplan.sqlite3")).unwrap();
    let stopped: i64 = db
        .query_row(
            "SELECT elapsed_ms FROM focus_sessions WHERE state='stopped'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(stopped, 2333);
}

#[test]
fn m20_sleep_summarizes_once_and_snooze_gets_a_new_trigger() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    add_reminder(&mut store, "会议", 2 * MIN);
    add_reminder(&mut store, "课程", 3 * MIN);
    assert!(!store.clock_tick(MIN, false, false, no_popup).unwrap());
    assert!(store.clock_tick(10 * MIN, false, false, no_popup).unwrap());
    let list = store.clock_read(10 * MIN).unwrap().reminders;
    assert_eq!(list.len(), 2);
    assert!(list.iter().all(|r| r.missed));
    assert_eq!(list[0].due_ms, 2 * MIN);
    let snooze = json!({"action":"snooze","id":list[0].id,"minutes":5});
    assert_eq!(act(&mut store, 10 * MIN, snooze.clone()).reminders.len(), 1);
    assert!(store
        .clock_action(serde_json::from_value(snooze).unwrap(), 10 * MIN)
        .is_err());
    assert!(act(
        &mut store,
        10 * MIN,
        json!({"action":"dismiss","id":list[1].id})
    )
    .reminders
    .is_empty());
    drop(store);
    let mut store = Store::open(root.path()).unwrap();
    assert!(!store
        .clock_tick(15 * MIN - 1, false, false, no_popup)
        .unwrap());
    assert!(store.clock_tick(15 * MIN, false, true, no_popup).unwrap());
    let again = store.clock_read(15 * MIN).unwrap().reminders;
    assert_eq!(again.len(), 1);
    assert_ne!(again[0].id, list[0].id);
    assert!(!again[0].missed);
    assert!(!store.clock_tick(20 * MIN, false, false, no_popup).unwrap());
}

#[test]
fn m49_foreground_system_and_fallback_choose_one_channel_and_do_not_repeat() {
    for (foreground, available) in [(true, true), (false, true), (false, false)] {
        let root = tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        add_reminder(&mut store, "会议", MIN);
        add_reminder(&mut store, "讨论", MIN + 2000);
        let mut calls = Vec::new();
        assert!(store
            .clock_tick(MIN + 3000, false, foreground, |n| {
                calls.push(n);
                available
            })
            .unwrap());
        assert_eq!(calls, if foreground { vec![] } else { vec![2] });
        drop(store);
        let mut store = Store::open(root.path()).unwrap();
        assert!(!store
            .clock_tick(MIN + 5000, false, !foreground, no_popup)
            .unwrap());
        let reminders = store.clock_read(2 * MIN).unwrap().reminders;
        assert_eq!(
            reminders.len(),
            if foreground || !available { 2 } else { 0 }
        );
    }
}

#[test]
fn m49_interrupted_delivery_is_reviewed_once_after_restart() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    add_reminder(&mut store, "会议", MIN);
    let crash = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        store
            .clock_tick(MIN, false, false, |_| panic!("simulated crash after claim"))
            .unwrap();
    }));
    assert!(crash.is_err());
    drop(store);
    let mut store = Store::open(root.path()).unwrap();
    assert!(store.clock_tick(2 * MIN, false, false, no_popup).unwrap());
    assert!(!store
        .clock_tick(2 * MIN + 2, false, false, no_popup)
        .unwrap());
    assert!(store.clock_read(2 * MIN + 2).unwrap().reminders[0].missed);
}

#[test]
fn game_and_running_focus_defer_reminders_without_a_popup_on_release() {
    for game in [true, false] {
        let root = tempdir().unwrap();
        let mut store = Store::open(root.path()).unwrap();
        add_reminder(&mut store, "会议", MIN);
        if !game {
            act(&mut store, 0, json!({"action":"start"}));
        }
        assert!(!store.clock_tick(MIN, game, false, no_popup).unwrap());
        assert!(store.clock_read(MIN).unwrap().reminders.is_empty());
        if !game {
            act(&mut store, MIN + 1, json!({"action":"pause"}));
        }
        assert!(store.clock_tick(MIN + 2, false, false, no_popup).unwrap());
        assert!(store.clock_read(MIN + 2).unwrap().reminders[0].missed);
        assert!(!store.clock_tick(MIN + 3, false, false, no_popup).unwrap());
    }
}

#[test]
fn m49_concurrent_worker_does_not_recover_or_finalize_an_in_flight_batch() {
    let root = tempdir().unwrap();
    let mut first = Store::open(root.path()).unwrap();
    let mut second = Store::open(root.path()).unwrap();
    add_reminder(&mut first, "会议", MIN);
    add_reminder(&mut first, "讨论", MIN + 2000);
    first
        .clock_tick(MIN, false, false, |n| {
            assert_eq!(n, 1);
            assert!(!second.clock_tick(MIN + 1, false, true, no_popup).unwrap());
            assert!(second
                .clock_tick(MIN + 2000, false, false, |count| {
                    assert_eq!(count, 1);
                    false
                })
                .unwrap());
            true
        })
        .unwrap();
    let list = first.clock_read(MIN + 3000).unwrap().reminders;
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].title, "讨论");
    assert!(!list[0].missed);
}

#[test]
fn m24_m25_masked_origin_is_redacted_in_ongoing_and_reopened_clock_views() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let source = note(&mut store);
    let receipt = store
        .add_fixed(
            meeting(SECRET, MIN),
            Some(0),
            Some((source.id.clone(), source.rev)),
            &[],
        )
        .unwrap();
    let entry = format!("entry:{}", receipt.item_id);
    assert!(store.clock_tick(MIN, false, true, no_popup).unwrap());
    let visible = act(&mut store, MIN, json!({"action":"start","taskId":entry}));
    assert_eq!(visible.reminders[0].title, SECRET);
    assert_eq!(visible.focus.unwrap().title.as_deref(), Some(SECRET));
    store
        .change(Change {
            request_id: Uuid::new_v4().to_string(),
            id: source.id,
            expected_revision: source.rev,
            action: "mask".into(),
        })
        .unwrap();
    for _ in 0..2 {
        let hidden = store.clock_read(MIN + 1).unwrap();
        let encoded = serde_json::to_string(&hidden).unwrap();
        assert!(!encoded.contains(SECRET) && !encoded.contains(&entry));
        assert_eq!(hidden.reminders[0].title, "已隐藏");
        assert_eq!(hidden.focus.unwrap().title.as_deref(), Some("已隐藏"));
        drop(store);
        store = Store::open(root.path()).unwrap();
    }
}

#[test]
fn m25_block_resolves_parent_privacy_even_after_binding() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let source = note(&mut store);
    let id = Uuid::new_v4().to_string();
    store
        .apply_blocks(
            store.plan_version().unwrap(),
            &[BlockChange {
                before: None,
                after: Some(Block {
                    id: id.clone(),
                    rev: 1,
                    parent: format!("memo:{}", source.id),
                    start_ms: MIN,
                    end_ms: 2 * MIN,
                    locked: false,
                }),
            }],
        )
        .unwrap();
    let visible = act(
        &mut store,
        0,
        json!({"action":"start","taskId":format!("block:{id}")}),
    );
    assert_eq!(visible.focus.unwrap().title.as_deref(), Some(SECRET));
    store
        .change(Change {
            request_id: Uuid::new_v4().to_string(),
            id: source.id,
            expected_revision: source.rev,
            action: "mask".into(),
        })
        .unwrap();
    let hidden = store.clock_read(MIN).unwrap();
    assert!(!serde_json::to_string(&hidden).unwrap().contains(SECRET));
    assert!(hidden.focus.unwrap().task_id.is_none());
}

#[test]
fn edited_occurrence_invalidates_snooze_and_undo_retains_original_receipt() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let item = add_reminder(&mut store, "会议", MIN);
    store.clock_tick(MIN, false, true, no_popup).unwrap();
    let id = store.clock_read(MIN).unwrap().reminders.remove(0).id;
    act(
        &mut store,
        MIN,
        json!({"action":"snooze","id":id,"minutes":1}),
    );
    let moved = store
        .edit_entry(&item, 1, meeting("会议", 4 * MIN), Some(1))
        .unwrap();
    assert!(!store.clock_tick(2 * MIN, false, false, no_popup).unwrap());
    assert!(store.clock_tick(3 * MIN, false, true, no_popup).unwrap());
    store.undo(&moved.undo_id.unwrap()).unwrap();
    assert!(store.clock_read(3 * MIN).unwrap().reminders.is_empty());
    assert!(store.clock_tick(3 * MIN, false, false, no_popup).unwrap());
    let restored = store.clock_read(3 * MIN).unwrap().reminders;
    assert_eq!(restored.len(), 1);
    assert!(restored[0].missed && restored[0].due_ms == 2 * MIN);
    assert_ne!(restored[0].id, id);
}

#[test]
fn course_override_cancellation_and_undo_change_the_live_queue_without_replaying() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let data: Value =
        serde_json::from_str(include_str!("../../../examples/acceptance.json")).unwrap();
    let class: CourseOccurrence = serde_json::from_value(data["fixed_events"][0].clone()).unwrap();
    let start = class.start.timestamp_millis();
    let end = class.end.timestamp_millis();
    let range = CourseRange {
        status: CourseStatus::Fresh,
        updated_at: None,
        occurrences: vec![class],
    };
    store.sync_courses(start, end, &range).unwrap();
    let mut course = store.courses().unwrap().remove(0);
    course.value.reminder_min = Some(10);
    store
        .change_course(
            store.plan_version().unwrap(),
            &course.id,
            course.rev,
            Some(&course.value),
        )
        .unwrap();
    let undo = store
        .change_course(
            store.plan_version().unwrap(),
            &course.id,
            course.rev + 1,
            None,
        )
        .unwrap();
    let due = start - 10 * MIN;
    assert!(!store.clock_tick(due, false, false, no_popup).unwrap());
    store.undo_course(&undo).unwrap();
    assert!(store.clock_tick(due, false, true, no_popup).unwrap());
    let view = act(
        &mut store,
        due,
        json!({"action":"start","taskId":format!("course:{}",course.id)}),
    );
    assert_eq!(view.reminders[0].title, course.value.title);
    assert_eq!(view.focus.unwrap().title, Some(course.value.title));
    assert!(!store.clock_tick(due + 1, false, true, no_popup).unwrap());
}
