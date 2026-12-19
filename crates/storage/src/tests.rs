use super::*;
use deskplan_core::{CandidateIntent, CandidateKind, Entry, Proposal, Receipt};
use image::{DynamicImage, ImageFormat};
use serde_json::json;
use std::io::Cursor;
use tempfile::tempdir;

fn document(text: &str) -> Value {
    let paragraphs: Vec<_> = text
        .split('\n')
        .map(|line| {
            if line.is_empty() {
                json!({"type":"paragraph"})
            } else {
                json!({"type":"paragraph","content":[{"type":"text","text":line}]})
            }
        })
        .collect();
    json!({"type":"doc","content":paragraphs})
}

fn save_input(request: &str, text: &str) -> Save {
    Save {
        request_id: request.into(),
        id: None,
        expected_revision: None,
        title: String::new(),
        plain: text.into(),
        body: document(text),
        images: Vec::new(),
    }
}

fn edit_input(request: &str, memo: &Memo, text: &str) -> Save {
    Save {
        id: Some(memo.id.clone()),
        expected_revision: Some(memo.rev),
        ..save_input(request, text)
    }
}

fn change_input(request: &str, memo: &Memo, action: &str) -> Change {
    Change {
        request_id: request.into(),
        id: memo.id.clone(),
        expected_revision: memo.rev,
        action: action.into(),
    }
}

#[test]
fn activity_credits_only_explicit_completion_and_keeps_awards() {
    let dir = tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    let stats = |db: &mut Store| serde_json::to_value(db.activity().unwrap()).unwrap();
    assert_eq!(stats(&mut db)["days"], json!([]));
    let memo = db.save(save_input("first", "只在本机")).unwrap();
    let edited = db.save(edit_input("second", &memo, "私密内容")).unwrap();
    let archived = db
        .change(change_input("ordinary", &edited, "archive"))
        .unwrap();
    assert!(db
        .change(change_input("reject", &archived, "complete"))
        .is_err());
    let initial = stats(&mut db);
    assert_eq!(initial["days"][0]["completed"], 0);
    assert_eq!(initial["days"][0]["recorded"], 1);
    assert!(!initial.to_string().contains("私密内容"));
    let active = db
        .change(change_input("put-back", &archived, "unarchive"))
        .unwrap();
    let masked = db.change(change_input("hide", &active, "mask")).unwrap();
    assert!(db
        .change(change_input("blocked", &masked, "complete"))
        .is_err());
    let current = db
        .change(change_input("reveal", &masked, "unmask"))
        .unwrap();
    assert!(db
        .change(change_input("stale", &active, "complete"))
        .is_err());
    let input = change_input("check", &current, "complete");
    let done = db.change(input.clone()).unwrap();
    db.change(input).unwrap();
    let first = stats(&mut db);
    assert_eq!(first["days"][0]["completed"], 1);
    assert_eq!(first["pins"]["done-1"], first["days"][0]["day"]);
    drop(db);
    let mut db = Store::open(dir.path()).unwrap();
    assert_eq!(stats(&mut db), first);
    let active = db.change(change_input("back", &done, "unarchive")).unwrap();
    assert_eq!(stats(&mut db)["days"][0]["completed"], 0);
    assert_eq!(stats(&mut db)["pins"], first["pins"]);
    let done = db
        .change(change_input("again", &active, "complete"))
        .unwrap();
    let deleted = db.change(change_input("delete", &done, "trash")).unwrap();
    db.change(change_input("purge", &deleted, "purge")).unwrap();
    let after = stats(&mut db);
    assert_eq!(after["days"][0]["completed"], 1);
    assert_eq!(after["days"][0]["recorded"], 0);
    assert_eq!(
        db.connection
            .query_row("SELECT count(note_id) FROM activity_checkoffs", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
        0
    );
}

#[test]
fn activity_groups_by_beijing_midnight_and_keeps_the_first_milestone_day() {
    let dir = tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    for i in 0..10 {
        let memo = db
            .save(save_input(&format!("create-{i}"), "合成记录"))
            .unwrap();
        db.change(change_input(&format!("done-{i}"), &memo, "complete"))
            .unwrap();
    }
    db.connection.execute_batch(
        "INSERT INTO focus_sessions(state,started_ms,checkpoint_ms,elapsed_ms,target_ms,ended_ms,current)
        VALUES ('finished',0,57599000,1800000,1800000,57599000,0),
               ('stopped',0,57600000,1800000,3600000,57600000,0),
               ('paused',0,57600000,3600000,3600000,NULL,1);"
    ).unwrap();
    let view = serde_json::to_value(db.activity().unwrap()).unwrap();
    assert_eq!(view["days"][0]["day"], "1970-01-01");
    assert_eq!(view["days"][1]["day"], "1970-01-02");
    assert_eq!(view["days"][1]["focusMs"], 1_800_000);
    assert_eq!(view["pins"]["focus-1"], "1970-01-02");
    for key in ["done-10", "daily-10", "record-10"] {
        assert_eq!(view["pins"][key], view["days"][2]["day"]);
    }
    assert!(view["pins"]["done-50"].is_null());
}

#[test]
fn weekly_pins_count_distinct_days_once_across_new_year_and_keep_the_first_minute() {
    let dir = tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    let monday: i64 = db
        .connection
        .query_row("SELECT unixepoch('2026-12-28 02:16:00')*1000", [], |r| {
            r.get(0)
        })
        .unwrap();
    let day = 86_400_000;
    for week in 0..2 {
        let cursor = db.pin_cursor().unwrap();
        for (i, d) in [0, 0, 1, 3, 4, 6, 6].into_iter().enumerate() {
            let note = db
                .save(save_input(&format!("w{week}-{i}"), "test"))
                .unwrap();
            let at = monday + (week * 7 + d) * day + i as i64 * 60_000;
            activity::complete(&db.connection, &note.id, at).unwrap();
            if i < 5 {
                assert!(!db.new_pins(cursor).contains(&"week-done".into()));
            }
        }
        assert_eq!(
            db.new_pins(cursor)
                .iter()
                .filter(|c| *c == "week-done")
                .count(),
            1
        );
    }
    drop(db);
    let mut db = Store::open(dir.path()).unwrap();
    let cursor = db.pin_cursor().unwrap();
    let view = serde_json::to_value(db.activity().unwrap()).unwrap();
    assert_eq!(view["pins"]["week-done@2026-12-28"], "2027-01-03");
    assert_eq!(view["pinTimes"]["week-done@2026-12-28"], "10:21");
    assert_eq!(view["pins"]["week-done@2027-01-04"], "2027-01-10");
    assert_eq!(view["pinTimes"]["done-1"], "10:16");
    assert!(db.new_pins(cursor).is_empty());
}

#[test]
fn weekly_focus_uses_summed_minutes_and_backfills_only_known_dates() {
    let dir = tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    let monday: i64 = db
        .connection
        .query_row("SELECT unixepoch('2026-12-14 02:00:00')*1000", [], |r| {
            r.get(0)
        })
        .unwrap();
    let day = 86_400_000;
    let cursor = db.pin_cursor().unwrap();
    for (d, mins) in [(0, 50), (1, 25), (3, 24), (3, 1)] {
        let end = monday + d * day + (60 - mins) * 60_000;
        let elapsed = mins * 60_000;
        db.connection.execute(
            "INSERT INTO focus_sessions(state,started_ms,checkpoint_ms,elapsed_ms,target_ms,ended_ms,current)
             VALUES ('finished',?1-?2,?1,?2,?2,?1,0)", [end, elapsed]).unwrap();
        activity::focused(&db.connection, elapsed, end).unwrap();
        assert_eq!(
            db.new_pins(cursor).contains(&"week-focus".into()),
            mins == 1
        );
    }
    // Create every fixture before relocating any of them into the test week.
    let notes: Vec<_> = (0..5)
        .map(|d| db.save(save_input(&format!("weekly-{d}"), "test")).unwrap())
        .collect();
    for (d, note) in notes.into_iter().enumerate() {
        let ms = monday + d as i64 * day;
        db.connection
            .execute(
                "UPDATE notes SET created_ms=?1 WHERE id=?2",
                params![ms, note.id],
            )
            .unwrap();
        activity::recorded(&db.connection, ms).unwrap();
    }
    assert!(db.new_pins(cursor).contains(&"week-record".into()));
    db.connection.execute("INSERT INTO activity_checkoffs(day) SELECT date(created_ms/1000,'unixepoch','+8 hours') FROM notes", []).unwrap();
    let view = serde_json::to_value(db.activity().unwrap()).unwrap();
    assert_eq!(view["pinTimes"]["week-focus@2026-12-14"], "10:59");
    assert_eq!(view["pinTimes"]["week-record@2026-12-14"], "10:00");
    assert_eq!(view["pins"]["week-done@2026-12-14"], "2026-12-18");
    assert!(view["pinTimes"]["week-done@2026-12-14"].is_null());
    db.connection
        .execute("DELETE FROM activity_checkoffs", [])
        .unwrap();
    let repeated = serde_json::to_value(db.activity().unwrap()).unwrap();
    assert_eq!(view["pins"], repeated["pins"]);
    assert_eq!(view["pinTimes"], repeated["pinTimes"]);
}

#[test]
fn pins_do_not_wait_for_stats_or_replay_after_restore_and_retries() {
    let dir = tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    let cursor = db.pin_cursor().unwrap();
    for i in 1..10 {
        db.save(save_input(&format!("memo-{i}"), "合成")).unwrap();
    }
    let retry = save_input("memo-10", "合成");
    let tenth = db.save(retry.clone()).unwrap();
    assert_eq!(db.new_pins(cursor), ["record-10"]);
    let cursor = db.pin_cursor().unwrap();
    db.save(retry).unwrap();
    let trashed = db
        .change(change_input("trash-tenth", &tenth, "trash"))
        .unwrap();
    db.change(change_input("purge-tenth", &trashed, "purge"))
        .unwrap();
    assert!(db.new_pins(cursor).is_empty());
    drop(db);
    let mut db = Store::open(dir.path()).unwrap();
    let cursor = db.pin_cursor().unwrap();
    let active = db.save(save_input("replacement", "合成")).unwrap();
    assert!(db.new_pins(cursor).is_empty());
    let input = change_input("finish", &active, "complete");
    db.change(input.clone()).unwrap();
    assert!(db.new_pins(cursor).contains(&"done-1".to_string()));
    let cursor = db.pin_cursor().unwrap();
    db.change(input).unwrap();
    assert!(db.new_pins(cursor).is_empty());
}

#[test]
fn focus_pins_survive_immediate_extension_and_suppress_other_awards_while_running() {
    use crate::clock::ClockAction::{Extend, Start, Stop};
    let dir = tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    let start = 53_999_000;
    db.clock_action(
        Start {
            task_id: None,
            minutes: Some(60),
        },
        start,
    )
    .unwrap();
    let cursor = db.pin_cursor().unwrap();
    let memo = db.save(save_input("a", "合成")).unwrap();
    db.change(change_input("done", &memo, "complete")).unwrap();
    assert!(db.new_pins(cursor).is_empty());
    db.clock_action(Extend { minutes: Some(5) }, start + 3_601_000)
        .unwrap();
    let cursor = db.pin_cursor().unwrap();
    db.clock_action(Stop, start + 3_603_000).unwrap();
    assert!(db.new_pins(cursor).is_empty());
    let view = serde_json::to_value(db.activity().unwrap()).unwrap();
    assert_eq!(view["pins"]["focus-1"], "1970-01-01");
    assert_eq!(view["days"][0]["focusMs"], 3_602_000);
    assert!(view["pins"]["done-1"].is_string());
}

#[test]
fn natural_focus_end_creates_one_immediate_award() {
    let dir = tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    let cursor = db.pin_cursor().unwrap();
    db.clock_action(
        crate::clock::ClockAction::Start {
            task_id: None,
            minutes: Some(60),
        },
        1000,
    )
    .unwrap();
    db.clock_tick(3_601_000, false, true, |_| true).unwrap();
    assert_eq!(db.new_pins(cursor), ["focus-1"]);
    let cursor = db.pin_cursor().unwrap();
    db.clock_tick(3_603_000, false, true, |_| true).unwrap();
    assert!(db.new_pins(cursor).is_empty());
}

#[test]
fn activity_reopens_legacy_v5_and_survives_backup_restore() {
    let dir = tempdir().unwrap();
    let mut db = Store::open(dir.path()).unwrap();
    let memo = db.save(save_input("old", "合成旧记录")).unwrap();
    db.connection
        .execute_batch(
            "DROP TABLE shift_series; DROP TABLE local_preferences; DROP TABLE imported_notes;",
        )
        .unwrap();
    let prior = tempdir().unwrap();
    let snap = db.snapshot(prior.path(), now_ms()).unwrap();
    let target = dir.path().join("g49");
    snapshots::restore(prior.path(), &snap.id, &target).unwrap();
    let previous = Store::open(&target).unwrap();
    assert_eq!(previous.get(&memo.id, false).unwrap().plain, "合成旧记录");
    assert!(previous.local_preferences().unwrap().is_none());
    db.connection
        .execute_batch(
            "DROP TRIGGER undo_checkoff; DROP TABLE activity_checkoffs; DROP TABLE activity_pins;",
        )
        .unwrap();
    db.connection
        .execute_batch("DROP INDEX activity_created;")
        .unwrap();
    let original = tempdir().unwrap();
    let old = db.snapshot(original.path(), now_ms()).unwrap();
    let restored_dir = tempdir().unwrap();
    let legacy = restored_dir.path().join("legacy");
    snapshots::restore(original.path(), &old.id, &legacy).unwrap();
    drop(db);
    let mut db = Store::open(&legacy).unwrap();
    assert_eq!(db.get(&memo.id, false).unwrap().plain, "合成旧记录");
    db.change(change_input("new", &memo, "complete")).unwrap();
    let expected = serde_json::to_value(db.activity().unwrap()).unwrap();
    let vault = tempdir().unwrap();
    let snapshot = db.snapshot(vault.path(), now_ms()).unwrap();
    let target = dir.path().join("restored");
    snapshots::restore(vault.path(), &snapshot.id, &target).unwrap();
    let mut restored = Store::open(&target).unwrap();
    assert_eq!(
        serde_json::to_value(restored.activity().unwrap()).unwrap(),
        expected
    );
}

fn png() -> Vec<u8> {
    let mut bytes = Cursor::new(Vec::new());
    DynamicImage::new_rgba8(1, 1)
        .write_to(&mut bytes, ImageFormat::Png)
        .unwrap();
    bytes.into_inner()
}

fn attachment_path(store: &Store, id: &str) -> PathBuf {
    let relative: String = store
        .connection
        .query_row(
            "SELECT relative_path FROM attachments WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .unwrap();
    store.root.join(relative)
}

#[test]
fn foreign_keys_and_schema_version_are_enabled_on_each_open() {
    let root = tempdir().unwrap();
    for _ in 0..2 {
        let store = Store::open(root.path()).unwrap();
        let version: i64 = store
            .connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        let foreign_keys: bool = store
            .connection
            .pragma_query_value(None, "foreign_keys", |row| row.get(0))
            .unwrap();

        assert_eq!(version, migrations::VERSION);
        assert!(foreign_keys);
        assert!(store
            .connection
            .execute(
                "INSERT INTO revisions VALUES ('missing', 1, '', '', '{}', 1)",
                [],
            )
            .is_err());
    }
    assert!(!root.path().join("backups").exists());
}

#[test]
fn existing_database_requires_a_snapshot_before_upgrade() {
    let root = tempdir().unwrap();
    let database = root.path().join(migrations::DATABASE);
    let backup_folder = root.path().join("backups");
    {
        let existing = Connection::open(&database).unwrap();
        existing
            .execute_batch("CREATE TABLE legacy (name TEXT); INSERT INTO legacy VALUES ('原文');")
            .unwrap();
    }
    fs::write(&backup_folder, b"blocked").unwrap();
    assert!(matches!(Store::open(root.path()), Err(code) if code == "storage_unavailable"));
    {
        let existing = Connection::open(&database).unwrap();
        let version: i64 = existing
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, 0);
        assert!(existing.prepare("SELECT id FROM notes").is_err());
    }
    fs::remove_file(&backup_folder).unwrap();
    let upgraded = Store::open(root.path()).unwrap();
    assert!(upgraded.list("active", "").unwrap().is_empty());
    let snapshot_path = fs::read_dir(backup_folder)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let snapshot = Connection::open(snapshot_path).unwrap();
    let legacy: String = snapshot
        .query_row("SELECT name FROM legacy", [], |row| row.get(0))
        .unwrap();
    let version: i64 = snapshot
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    assert_eq!(legacy, "原文");
    assert_eq!(version, 0);
}

#[test]
fn persists_rich_content_history_rejecting_stale_edits_and_request_conflicts() {
    let root = tempdir().unwrap();
    let mut first = Store::open(root.path()).unwrap();
    let mut second = Store::open(root.path()).unwrap();
    let mut input = save_input("double-send", "学习 Rust\n先找资料");
    input.body = json!({"type":"doc","content":[
        {"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"学习 Rust","marks":[{"type":"bold"}]}]},
        {"type":"taskList","content":[{"type":"taskItem","attrs":{"checked":false},"content":[
            {"type":"paragraph","content":[{"type":"text","text":"先找资料"}]}
        ]}]}
    ]});
    let original = first.save(input.clone()).unwrap();
    assert_eq!(second.save(input.clone()).unwrap(), original);
    let mut conflict = input.clone();
    conflict.title = "不同内容".into();
    assert_eq!(second.save(conflict), Err("invalid_input".into()));
    assert_eq!(first.list("active", "").unwrap().len(), 1);

    let latest = first
        .save(edit_input("edit-first", &original, "新的原文"))
        .unwrap();
    assert_eq!(latest.rev, 2);
    assert_eq!(
        second.save(edit_input("edit-late", &original, "过期草稿")),
        Err("stale_revision".into())
    );
    assert_eq!(second.get(&latest.id, false).unwrap(), latest);
    let old_body: String = second
        .connection
        .query_row(
            "SELECT body_json FROM revisions WHERE note_id = ?1 AND rev = 1",
            [&original.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&old_body).unwrap(),
        input.body
    );
}

#[test]
fn selected_origin_persists_after_edits_and_reopen() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let selected = store
        .save_from(save_input("selected-create", "把学习挪到晚上"), true)
        .unwrap();
    assert!(store.selected(&selected.id).unwrap());

    let original = store.save(save_input("ordinary-create", "原文")).unwrap();
    let ordinary = store
        .save(edit_input("ordinary-edit", &original, "补充原文"))
        .unwrap();
    assert!(!store.selected(&ordinary.id).unwrap());
    assert_eq!(
        store.save_from(edit_input("stale-selection", &original, "过期选区"), true),
        Err("stale_revision".into())
    );
    assert_eq!(store.get(&ordinary.id, false).unwrap(), ordinary);
    assert!(!store.selected(&ordinary.id).unwrap());

    let from_selection = store
        .save_from(
            edit_input("selected-edit", &ordinary, "把学习挪到晚上"),
            true,
        )
        .unwrap();
    assert!(store.selected(&from_selection.id).unwrap());

    let latest = store
        .save(edit_input("later-edit", &from_selection, "把学习挪到明晚"))
        .unwrap();
    assert!(store.selected(&latest.id).unwrap());
    drop(store);

    let reopened = Store::open(root.path()).unwrap();
    assert_eq!(reopened.get(&latest.id, false).unwrap(), latest);
    assert!(reopened.selected(&latest.id).unwrap());
    assert!(reopened.selected(&selected.id).unwrap());
}

#[test]
fn reference_day_persists_across_edits_and_reopen() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let original = store
        .save_dated(
            save_input("dated-create", "明天交报告"),
            true,
            Some("2026-12-12".into()),
        )
        .unwrap();
    assert_eq!(original.reference.as_deref(), Some("2026-12-12"));

    let corrected = store
        .save_dated(
            edit_input("correct-date", &original, "明天交报告"),
            true,
            Some("2026-12-11".into()),
        )
        .unwrap();
    let edited = store
        .save(edit_input("ordinary-edit", &corrected, "明晚交报告"))
        .unwrap();
    assert_eq!(edited.reference.as_deref(), Some("2026-12-11"));
    drop(store);

    let mut reopened = Store::open(root.path()).unwrap();
    assert_eq!(reopened.get(&edited.id, false).unwrap(), edited);
    assert_eq!(reopened.list("active", "").unwrap()[0].reference, None);

    let masked = reopened
        .change(change_input("mask-dated", &edited, "mask"))
        .unwrap();
    assert_eq!(masked.reference, None);
    assert_eq!(reopened.get(&edited.id, false).unwrap().reference, None);
    assert_eq!(
        reopened.get(&edited.id, true).unwrap().reference.as_deref(),
        Some("2026-12-11")
    );
}

#[test]
fn reference_day_distinguishes_save_request_conflicts() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let input = save_input("dated-retry", "明天开会");
    let original = store
        .save_dated(input.clone(), false, Some("2026-12-12".into()))
        .unwrap();
    drop(store);

    let mut reopened = Store::open(root.path()).unwrap();
    assert_eq!(
        reopened
            .save_dated(input.clone(), false, Some("2026-12-12".into()))
            .unwrap(),
        original
    );
    assert_eq!(
        reopened.save_dated(input.clone(), false, Some("2026-12-13".into())),
        Err("invalid_input".into())
    );
    assert_eq!(reopened.save(input), Err("invalid_input".into()));
    assert_eq!(reopened.get(&original.id, false).unwrap(), original);
}

#[test]
fn supports_literal_search_pin_archive_and_restore() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let first = store
        .save(save_input("first", "图书馆 Rust%_读书会"))
        .unwrap();
    store.save(save_input("second", "图纸 rustXY")).unwrap();
    for query in ["书", "书馆", "馆 rUsT", "%_"] {
        let found = store.list("active", query).unwrap();
        assert_eq!(found.len(), 1, "{query}");
        assert_eq!(found[0].id, first.id);
        assert!(found[0].body.is_none());
    }
    let pinned = store.change(change_input("pin", &first, "pin")).unwrap();
    assert_eq!(store.list("active", "").unwrap()[0].id, pinned.id);
    let archived = store
        .change(change_input("archive", &pinned, "archive"))
        .unwrap();
    assert!(store.list("active", "书馆").unwrap().is_empty());
    assert_eq!(store.list("archived", "书馆").unwrap()[0].id, archived.id);

    let trashed = store
        .change(change_input("trash", &archived, "trash"))
        .unwrap();
    assert!(store.list("archived", "书馆").unwrap().is_empty());
    assert_eq!(store.list("trash", "书馆").unwrap()[0].id, trashed.id);
    let restored = store
        .change(change_input("restore", &trashed, "restore"))
        .unwrap();
    assert!(restored.pinned && restored.archived);
    assert!(store.list("trash", "").unwrap().is_empty());
    let unarchived = store
        .change(change_input("unarchive", &restored, "unarchive"))
        .unwrap();
    assert_eq!(store.list("active", "书馆").unwrap()[0].id, unarchived.id);
}

#[test]
fn stored_mask_controls_search_reads_images_and_old_receipts() {
    let root = tempdir().unwrap();
    let original_id;
    let image_id;
    let mut input = save_input("private", "合成原文");
    input.title = "合成标题".into();
    input.images.push(png());
    {
        let mut store = Store::open(root.path()).unwrap();
        let original = store.save(input.clone()).unwrap();
        image_id = original.attachments[0].id.clone();
        original_id = original.id.clone();
        let mask_input = change_input("mask", &original, "mask");
        let masked = store.change(mask_input.clone()).unwrap();
        assert!(masked.masked && masked.title.is_empty() && masked.plain.is_empty());
        assert!(masked.body.is_none() && masked.attachments.is_empty());
        assert_eq!(store.change(mask_input).unwrap(), masked);
        assert_eq!(store.save(input.clone()).unwrap(), masked);
        assert_eq!(
            store.save(edit_input("private-edit", &masked, "不应覆盖")),
            Err("masked".into())
        );
    }
    let mut store = Store::open(root.path()).unwrap();
    let hidden = store.get(&original_id, false).unwrap();
    assert_eq!(
        store.list("active", "").unwrap(),
        std::slice::from_ref(&hidden)
    );
    assert!(store.list("active", "合成原文").unwrap().is_empty());
    assert!(store.list("active", "合成标题").unwrap().is_empty());
    assert_eq!(
        store.image(&original_id, &image_id, false),
        Err("masked".into())
    );
    assert_eq!(
        store.image(&original_id, "unknown", false),
        Err("masked".into())
    );
    assert_eq!(
        store.image(&original_id, &image_id, true).unwrap(),
        input.images[0]
    );
    assert_eq!(store.get(&original_id, true).unwrap().plain, input.plain);
    let unmasked = store
        .change(change_input("unmask", &hidden, "unmask"))
        .unwrap();
    assert_eq!(unmasked.title, input.title);
    assert_eq!(
        store.image(&original_id, &image_id, false).unwrap(),
        input.images[0]
    );
}

#[test]
fn permanently_removes_trash_images_and_keeps_retries_from_recreating_it() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let mut input = save_input("to-remove", "临时图片");
    input.images.push(png());
    let original = store.save(input.clone()).unwrap();
    let path = attachment_path(&store, &original.attachments[0].id);
    assert_eq!(
        store.change(change_input("active-purge", &original, "purge")),
        Err("invalid_input".into())
    );
    let trash = store
        .change(change_input("trash", &original, "trash"))
        .unwrap();
    let purge = change_input("purge", &trash, "purge");
    let removed = store.change(purge.clone()).unwrap();
    assert!(removed.title.is_empty() && removed.plain.is_empty() && removed.attachments.is_empty());
    assert!(!path.exists());
    assert_eq!(store.get(&original.id, true), Err("not_found".into()));
    assert_eq!(store.change(purge).unwrap(), removed);
    assert_eq!(store.save(input), Err("not_found".into()));
    assert!(store.list("trash", "").unwrap().is_empty());
    let histories: i64 = store
        .connection
        .query_row("SELECT count(*) FROM revisions", [], |row| row.get(0))
        .unwrap();
    assert_eq!(histories, 0);
}

#[test]
fn removes_trash_at_thirty_days_on_open() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let expired = store.save(save_input("expired", "过期")).unwrap();
    let retained = store.save(save_input("recent", "保留")).unwrap();
    let now = now_ms();
    for (memo, deleted) in [
        (&expired, now - TRASH_RETENTION_MS),
        (&retained, now - TRASH_RETENTION_MS + 60_000),
    ] {
        store
            .connection
            .execute(
                "UPDATE notes SET deleted_ms = ?1 WHERE id = ?2",
                params![deleted, memo.id],
            )
            .unwrap();
    }
    drop(store);
    let reopened = Store::open(root.path()).unwrap();
    assert_eq!(reopened.get(&expired.id, true), Err("not_found".into()));
    assert_eq!(reopened.list("trash", "").unwrap()[0].id, retained.id);
}

#[test]
fn rolls_back_failed_image_and_database_writes_leaving_the_draft_retriable() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let mut input = save_input("retry", "可以重试的正文");
    let attachments = root.path().join("attachments");
    input.images.extend([png(), b"invalid".to_vec()]);
    assert_eq!(store.save(input.clone()), Err("invalid_image".into()));
    assert_eq!(fs::read_dir(&attachments).unwrap().count(), 0);
    assert!(store.list("active", "").unwrap().is_empty());
    input.images.pop();

    store
        .connection
        .execute_batch(
            "CREATE TEMP TRIGGER simulated_write_failure BEFORE INSERT ON revisions
         BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;",
        )
        .unwrap();
    assert_eq!(store.save(input.clone()), Err("write_failed".into()));
    assert_eq!(fs::read_dir(&attachments).unwrap().count(), 0);
    assert!(store.list("active", "").unwrap().is_empty());
    store
        .connection
        .execute_batch("DROP TRIGGER simulated_write_failure")
        .unwrap();

    let recovered = store.save(input).unwrap();
    assert_eq!(recovered.plain, "可以重试的正文");
    assert_eq!(recovered.attachments.len(), 1);
    let attachment = &recovered.attachments[0].id;
    fs::remove_file(attachment_path(&store, attachment)).unwrap();
    assert_eq!(
        store.image(&recovered.id, attachment, false),
        Err("missing_image".into())
    );
    assert_eq!(
        store
            .save(edit_input("amend", &recovered, "图片缺失时可改正文"))
            .unwrap()
            .plain,
        "图片缺失时可改正文"
    );
}

#[test]
fn accepts_an_empty_document_with_an_attachment_and_rejects_unsafe_structure() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let mut input = save_input("attachment-only", "");
    input.images.push(png());
    assert_eq!(store.save(input).unwrap().attachments.len(), 1);

    for body in [
        json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"text","marks":[{"type":"link","attrs":{"href":"https://example.invalid"}}]}]}]}),
        json!({"type":"doc","content":[{"type":"paragraph","attrs":{"html":"<b>text</b>"}}]}),
        json!({"type":"doc","content":[{"type":"taskList","content":[{"type":"paragraph"}]}]}),
    ] {
        let unsafe_input = Save {
            body,
            ..save_input("invalid-doc", "正文")
        };
        assert_eq!(store.save(unsafe_input), Err("invalid_input".into()));
    }
    assert_eq!(store.list("active", "").unwrap().len(), 1);
}

#[test]
fn sqlite_page_limit_preserves_an_existing_memo_and_retries_the_draft() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let original = store.save(save_input("original", "原始文本")).unwrap();
    let page_count: i64 = store
        .connection
        .pragma_query_value(None, "page_count", |row| row.get(0))
        .unwrap();
    store
        .connection
        .pragma_update(None, "max_page_count", page_count)
        .unwrap();
    let text = "合成数据".repeat(10_000);
    let mut input = edit_input("full-disk", &original, &text);
    input.images.push(png());

    assert_eq!(store.save(input.clone()), Err("write_failed".into()));
    assert_eq!(store.get(&original.id, false).unwrap(), original);
    assert!(!root.path().join("attachments").exists());
    drop(store);

    let mut reopened = Store::open(root.path()).unwrap();
    reopened
        .connection
        .pragma_update(None, "max_page_count", page_count + 1_024)
        .unwrap();
    assert_eq!(reopened.get(&original.id, false).unwrap(), original);
    let recovered = reopened.save(input).unwrap();
    assert_eq!(recovered.plain, text);
    assert_eq!(recovered.attachments.len(), 1);
}

fn proposal(kind: CandidateKind, intent: CandidateIntent, title: &str, evidence: &str) -> Proposal {
    Proposal {
        kind,
        intent,
        title: title.into(),
        evidence: evidence.into(),
        time_text: None,
        start_ms: None,
        end_ms: None,
        due_ms: None,
        day: None,
        minutes: None,
        place: None,
        target: None,
        issues: Vec::new(),
    }
}

fn confirm_input(source: &Memo, proposal: Proposal, target: Option<&Entry>) -> Confirmation {
    Confirmation {
        source_id: source.id.clone(),
        source_rev: source.rev,
        proposal,
        target: target.map(|item| (item.id.clone(), item.rev)),
        automatic: false,
    }
}

fn enable_follow(store: &mut Store) {
    store
        .set_policy(&policy::Policy {
            mode: "local".into(),
            follow: true,
            ..policy::Policy::default()
        })
        .unwrap();
}

#[test]
fn m09_confirms_one_item_and_rejects_missing_evidence_or_stale_source() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let text = "周五下午五点前交报告。";
    let source = store.save(save_input("report", text)).unwrap();
    let mut report = proposal(CandidateKind::Action, CandidateIntent::Add, "交报告", text);
    report.due_ms = Some(1_797_584_400_000);
    let mut invalid = confirm_input(&source, report.clone(), None);
    invalid.proposal.evidence = "周四17:00".into();
    assert_eq!(store.confirm(invalid), Err("invalid_input".into()));
    assert!(store.entries().unwrap().is_empty());

    let input = confirm_input(&source, report.clone(), None);
    let first = store.confirm(input.clone()).unwrap();
    assert!(first.undo_id.is_some() && !first.duplicate);
    let duplicate = Receipt {
        item_id: first.item_id.clone(),
        undo_id: None,
        duplicate: true,
    };
    assert_eq!(store.confirm(input.clone()).unwrap(), duplicate);
    let repeated = store.save(save_input("pasted-again", text)).unwrap();
    assert_eq!(
        store
            .confirm(confirm_input(&repeated, report, None))
            .unwrap(),
        duplicate
    );
    assert_eq!(store.entries().unwrap().len(), 1);

    store
        .save(edit_input("updated-source", &source, "已移除报告日期"))
        .unwrap();
    assert_eq!(store.confirm(input), Err("stale_revision".into()));
}

#[test]
fn m10_corrects_one_item_and_undo_restores_original_deadline_and_reminder() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let friday = 1_797_584_400_000;
    let saturday = 1_797_645_600_000;
    let earlier = "实验报告于 12 月 18 日 17:00 前交，提前 30 分钟提醒。";
    let correction = "更正，报告改到周六上午十点前交。";
    let source = store.save(save_input("original", earlier)).unwrap();
    let note = store.save(save_input("correction", correction)).unwrap();
    let mut report = proposal(
        CandidateKind::Action,
        CandidateIntent::Add,
        "实验报告",
        earlier,
    );
    report.due_ms = Some(friday);
    let created = store
        .confirm(confirm_input(&source, report.clone(), None))
        .unwrap();
    store
        .edit_entry(&created.item_id, 1, report, Some(30))
        .unwrap();
    let before = store.entries().unwrap().remove(0);

    let mut proposal = proposal(
        CandidateKind::Action,
        CandidateIntent::Change,
        "报告更正",
        correction,
    );
    proposal.due_ms = Some(saturday);
    assert_eq!(
        store.confirm(confirm_input(&note, proposal.clone(), None)),
        Err("invalid_input".into())
    );
    let confirmed = store
        .confirm(confirm_input(&note, proposal, Some(&before)))
        .unwrap();
    let entries = store.entries().unwrap();
    assert_eq!(entries.len(), 1);
    let current = &entries[0];
    assert_eq!(current.id, before.id);
    assert_eq!(current.value.title, "实验报告");
    assert_eq!(current.value.due_ms, Some(saturday));
    assert_eq!(current.reminder_min, Some(30));
    assert_eq!(current.source_id.as_deref(), Some(note.id.as_str()));

    let undo = confirmed.undo_id.unwrap();
    store.undo(&undo).unwrap();
    let restored = store.entries().unwrap().remove(0);
    assert!(restored.rev > current.rev);
    assert_eq!(restored.value, before.value);
    assert_eq!(restored.source_id, before.source_id);
    assert_eq!(restored.reminder_min, Some(30));
    store.undo(&undo).unwrap();
    assert_eq!(store.entries().unwrap(), [restored]);
}

#[test]
fn m11_and_m31_reject_undo_and_automatic_follow_after_manual_edit() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    enable_follow(&mut store);
    let original_text = "明天下午三点开会";
    let source = store.save(save_input("first", original_text)).unwrap();
    let mut event = proposal(
        CandidateKind::Event,
        CandidateIntent::Add,
        "开会",
        original_text,
    );
    event.start_ms = Some(1_797_318_000_000);
    event.place = Some("实训楼302".into());
    let added = store
        .confirm(confirm_input(&source, event.clone(), None))
        .unwrap();
    event.start_ms = event.start_ms.map(|time| time + 7_200_000);
    event.place = Some("实训楼405".into());
    store
        .edit_entry(&added.item_id, 1, event.clone(), Some(20))
        .unwrap();
    assert_eq!(
        store.undo(added.undo_id.as_deref().unwrap()),
        Err("stale_revision".into())
    );

    let new_text = "明天下午四点开会";
    let new_source = store
        .save(edit_input("change-time", &source, new_text))
        .unwrap();
    let mut change = proposal(
        CandidateKind::Event,
        CandidateIntent::Change,
        "开会",
        new_text,
    );
    change.start_ms = event.start_ms.map(|time| time - 3_600_000);
    let before = store.entries().unwrap().remove(0);
    let mut input = confirm_input(&new_source, change, Some(&before));
    input.automatic = true;
    assert_eq!(store.confirm(input), Err("invalid_input".into()));
    assert_eq!(store.entries().unwrap(), [before]);
}

#[test]
fn m32_follows_one_untouched_source_and_undoes_the_change() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let old_text = "明天下午三点开会";
    let source = store.save(save_input("first", old_text)).unwrap();
    let mut event = proposal(CandidateKind::Event, CandidateIntent::Add, "开会", old_text);
    let previous_time = 1_797_318_000_000;
    event.start_ms = Some(previous_time);
    store.confirm(confirm_input(&source, event, None)).unwrap();
    // The fixture gives the initial event a reminder without a subsequent manual edit.
    store
        .connection
        .execute("UPDATE schedule_entries SET reminder_min = 15", [])
        .unwrap();
    let original = store.entries().unwrap().remove(0);

    let new_text = "明天下午四点开会";
    let saved = store
        .save(edit_input("edit-source", &source, new_text))
        .unwrap();
    let mut change = proposal(
        CandidateKind::Event,
        CandidateIntent::Change,
        "开会",
        new_text,
    );
    change.start_ms = Some(previous_time + 3_600_000);
    let mut confirm = confirm_input(&saved, change, Some(&original));
    confirm.automatic = true;
    assert_eq!(store.confirm(confirm.clone()), Err("invalid_input".into()));
    enable_follow(&mut store);
    let receipt = store.confirm(confirm).unwrap();
    let moved = store.entries().unwrap().remove(0);
    assert_eq!(moved.id, original.id);
    assert_eq!(moved.value.start_ms, Some(previous_time + 3_600_000));
    assert_eq!(moved.reminder_min, Some(15));
    assert!(!moved.manual);
    store.undo(receipt.undo_id.as_deref().unwrap()).unwrap();
    let undone = store.entries().unwrap().remove(0);
    assert_eq!(undone.value.start_ms, Some(previous_time));
    assert_eq!(undone.reminder_min, Some(15));
}

#[test]
fn m35_latches_source_privacy_and_hidden_events_still_block_overlap() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let source = store.save(save_input("first", "私人会议")).unwrap();
    let added = store.save(save_input("second", "加上会议室 B")).unwrap();
    let mut event = proposal(
        CandidateKind::Event,
        CandidateIntent::Add,
        "私人会议",
        "私人会议",
    );
    event.start_ms = Some(1_797_318_000_000);
    event.end_ms = Some(1_797_321_600_000);
    store
        .confirm(confirm_input(&source, event.clone(), None))
        .unwrap();
    let before = store.entries().unwrap().remove(0);
    assert_eq!(before.source_id.as_deref(), Some(source.id.as_str()));
    let mut change = proposal(
        CandidateKind::Event,
        CandidateIntent::Change,
        "私人会议",
        "加上会议室 B",
    );
    change.place = Some("B".into());
    store
        .confirm(confirm_input(&added, change, Some(&before)))
        .unwrap();

    let masked = store.change(change_input("mask", &source, "mask")).unwrap();
    let now = store.entries().unwrap().remove(0);
    assert!(now.masked);
    assert_eq!(now.value.title, "忙碌");
    assert_eq!(now.value.start_ms, event.start_ms);
    assert_eq!(now.value.end_ms, event.end_ms);
    assert!(now.source_id.is_none() && now.source_rev.is_none());
    assert!(now.value.evidence.is_empty() && now.value.place.is_none());
    assert_eq!(
        store.confirm(confirm_input(&masked, event.clone(), None)),
        Err("private".into())
    );

    let alternative = store.save(save_input("other", "公开会议")).unwrap();
    event.title = "公开会议".into();
    event.evidence = "公开会议".into();
    assert_eq!(
        store.confirm(confirm_input(&alternative, event.clone(), None)),
        Err("conflict".into())
    );
    event.start_ms = event.end_ms;
    event.end_ms = None;
    assert!(store
        .confirm(confirm_input(&alternative, event, None))
        .is_ok());

    let trash = store
        .change(change_input("trash", &masked, "trash"))
        .unwrap();
    store
        .change(change_input("purge", &trash, "purge"))
        .unwrap();
    let entries = store.entries().unwrap();
    assert_eq!(entries[0], now);
    assert!(!entries[1].masked);
}
