use deskplan_core::{CandidateIntent, CandidateKind, Proposal};
use deskplan_storage::{Change, Memo, Save, Store};
use serde_json::json;
use tempfile::tempdir;
use uuid::Uuid;

fn input(title: &str, plain: &str) -> Save {
    Save {
        request_id: Uuid::new_v4().to_string(),
        id: None,
        expected_revision: None,
        title: title.into(),
        plain: plain.into(),
        body: json!({"type":"doc","content":[{"type":"paragraph"}]}),
        images: Vec::new(),
    }
}

fn change(store: &mut Store, memo: &Memo, action: &str) -> Memo {
    store
        .change(Change {
            request_id: Uuid::new_v4().to_string(),
            id: memo.id.clone(),
            expected_revision: memo.rev,
            action: action.into(),
        })
        .unwrap()
}

fn event(title: &str, evidence: &str, start_ms: i64, end_ms: i64) -> Proposal {
    Proposal {
        kind: CandidateKind::Event,
        intent: CandidateIntent::Add,
        title: title.into(),
        evidence: evidence.into(),
        time_text: None,
        start_ms: Some(start_ms),
        end_ms: Some(end_ms),
        due_ms: None,
        day: None,
        minutes: None,
        place: None,
        target: None,
        issues: Vec::new(),
    }
}

#[test]
fn fixed_entry_is_manual_deduplicated_and_undoable_with_source() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let original_text = "今晚跨日开 Rust 会议";
    let original = store
        .save_dated(
            input("会议通知", original_text),
            true,
            Some("2026-12-13".into()),
        )
        .unwrap();
    let note = change(&mut store, &original, "pin");
    let source = Some((note.id.clone(), note.rev));
    let mut fixed = event("Rust 会议", "跨日开 Rust 会议", 86_399_000, 86_401_000);
    let stale = Some((original.id, original.rev));
    assert_eq!(
        store.add_fixed(fixed.clone(), Some(15), stale, &[]),
        Err("stale_revision".into())
    );
    assert_eq!(
        store.add_fixed(fixed.clone(), Some(1441), source.clone(), &[]),
        Err("invalid_input".into())
    );
    fixed.evidence = "伪造证据".into();
    assert_eq!(
        store.add_fixed(fixed.clone(), None, source.clone(), &[]),
        Err("invalid_input".into())
    );
    fixed.evidence = "跨日开 Rust 会议".into();
    let receipt = store
        .add_fixed(fixed.clone(), Some(15), source.clone(), &[])
        .unwrap();
    let entries = store.entries().unwrap();
    assert_eq!(entries.len(), 1);
    let entry = &entries[0];
    assert_eq!(entry.id, receipt.item_id);
    assert!(entry.manual);
    assert_eq!(entry.reminder_min, Some(15));
    assert_eq!(entry.value, fixed);
    assert_eq!(entry.source_id.as_ref(), Some(&note.id));
    assert_eq!(entry.source_rev, Some(note.rev));
    assert!(store.agenda_notes().unwrap().is_empty());
    assert_eq!(
        store.order_notes(std::slice::from_ref(&note.id)),
        Err("invalid_input".into())
    );
    let mut same = fixed.clone();
    same.title = "  rust    会议  ".into();
    let duplicate = store.add_fixed(same, Some(15), source, &[]).unwrap();
    assert!(duplicate.duplicate && duplicate.undo_id.is_none());
    assert_eq!(duplicate.item_id, receipt.item_id);
    drop(store);

    let mut store = Store::open(root.path()).unwrap();
    let undo_id = receipt.undo_id.unwrap();
    store.undo(&undo_id).unwrap();
    store.undo(&undo_id).unwrap();
    assert!(store.entries().unwrap().is_empty());
    let notes = store.agenda_notes().unwrap();
    assert_eq!(notes[0].id, note.id);
    assert_eq!(notes[0].reference.as_deref(), Some("2026-12-13"));
}

#[test]
fn hidden_and_inactive_notes_are_excluded() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let visible = store.save(input("普通备忘", "开放内容")).unwrap();
    let archived = store.save(input("归档", "归档内容")).unwrap();
    change(&mut store, &archived, "archive");
    let trashed = store.save(input("删除", "删除内容")).unwrap();
    change(&mut store, &trashed, "trash");
    let note = store.save(input("遮挡", "活动安排原文")).unwrap();
    let masked = change(&mut store, &note, "mask");
    let hidden_source = Some((masked.id.clone(), masked.rev));
    assert_eq!(
        store.add_fixed(event("活动", "", 10, 20), None, hidden_source, &[]),
        Err("private".into())
    );
    assert_eq!(
        store.note_plan(&masked.id, masked.rev, None, true),
        Err("private".into())
    );

    let agenda = store.agenda_notes().unwrap();
    assert_eq!(agenda.len(), 1);
    assert_eq!(agenda[0].id, visible.id);
}

#[test]
fn note_order_and_plan_survive_restart_and_reject_invalid_updates() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let pinned = store.save(input("置顶", "固定")).unwrap();
    let pinned = change(&mut store, &pinned, "pin");
    let priority = store.save(input("备忘", "明天考 Rust")).unwrap();
    let hidden = store.save(input("遮挡", "私密内容")).unwrap();
    let hidden = change(&mut store, &hidden, "mask");
    assert_eq!(store.agenda_notes().unwrap()[0].id, pinned.id);

    store
        .order_notes(std::slice::from_ref(&priority.id))
        .unwrap();
    assert_eq!(
        store.order_notes(&[pinned.id.clone(), pinned.id.clone()]),
        Err("invalid_input".into())
    );
    assert_eq!(
        store.order_notes(&[pinned.id.clone(), hidden.id]),
        Err("invalid_input".into())
    );
    assert_eq!(
        store.order_notes(&["missing".into()]),
        Err("invalid_input".into())
    );
    store
        .note_plan(&priority.id, priority.rev, Some("2026-12-14"), true)
        .unwrap();
    assert_eq!(
        store.note_plan(&priority.id, priority.rev, None, false),
        Err("stale_revision".into())
    );
    drop(store);

    let mut store = Store::open(root.path()).unwrap();
    let notes = store.agenda_notes().unwrap();
    assert_eq!(notes.len(), 2);
    let planned = &notes[0];
    assert_eq!(planned.id, priority.id);
    assert_eq!(planned.rev, priority.rev + 1);
    assert_eq!(planned.rank, Some(0));
    assert_eq!(planned.goal_day.as_deref(), Some("2026-12-14"));
    assert!(planned.done);
    assert_eq!(planned.updated_ms, priority.updated_ms);
    assert_eq!(notes[1].id, pinned.id);
    store
        .note_plan(&planned.id, planned.rev, None, false)
        .unwrap();
    store.order_notes(&[]).unwrap();
    let notes = store.agenda_notes().unwrap();
    assert_eq!(notes[0].id, pinned.id);
    assert_eq!(notes[1].rank, None);
    assert_eq!(notes[1].goal_day, None);
    assert!(!notes[1].done);
}

#[test]
fn fixed_entry_verifies_preview_conflicts_across_connections() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let mut other = Store::open(root.path()).unwrap();
    let first = event("第一场会议", "", 10, 20);
    let second = event("第二场会议", "", 10, 22);
    let added = store.add_fixed(first.clone(), None, None, &[]).unwrap();
    let first_key = (added.item_id, 1);
    assert_eq!(
        other.add_fixed(second.clone(), None, None, &[]),
        Err("stale_revision".into())
    );

    store.edit_entry(&first_key.0, 1, first, Some(5)).unwrap();
    assert_eq!(
        other.add_fixed(second.clone(), None, None, std::slice::from_ref(&first_key)),
        Err("stale_revision".into())
    );
    let first_key = (first_key.0, 2);
    let added = other
        .add_fixed(second, None, None, std::slice::from_ref(&first_key))
        .unwrap();
    let second_key = (added.item_id, 1);
    let third = event("第三场会议", "", 18, 23);
    let mut preview = vec![first_key.clone(), second_key];
    preview.sort_unstable_by(|a, b| b.cmp(a));
    let third_added = store
        .add_fixed(third.clone(), None, None, &preview)
        .unwrap();

    store.undo(&third_added.undo_id.unwrap()).unwrap();
    other.undo(&added.undo_id.unwrap()).unwrap();
    assert_eq!(
        store.add_fixed(third.clone(), None, None, &preview),
        Err("stale_revision".into())
    );
    store.add_fixed(third, None, None, &[first_key]).unwrap();
    store
        .add_fixed(event("相邻会议", "", 23, 25), None, None, &[])
        .unwrap();
    assert_eq!(other.entries().unwrap().len(), 3);
}
