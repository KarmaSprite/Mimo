use deskplan_core::{CandidateIntent, CandidateKind, Proposal};
use deskplan_storage::blocks::{Block, BlockChange};
use deskplan_storage::{Change, Confirmation, Memo, Save, Store};
use serde_json::json;
use tempfile::tempdir;
use uuid::Uuid;

fn memo(store: &mut Store) -> Memo {
    store
        .save(Save {
            request_id: Uuid::new_v4().to_string(),
            id: None,
            expected_revision: None,
            title: "报告".into(),
            plain: "周五前交报告".into(),
            body: json!({"type":"doc","content":[{"type":"paragraph"}]}),
            images: Vec::new(),
        })
        .unwrap()
}

fn change_memo(store: &mut Store, memo: &Memo, action: &str) -> Memo {
    store
        .change(Change {
            request_id: Uuid::new_v4().to_string(),
            id: memo.id.clone(),
            expected_revision: memo.rev,
            action: action.into(),
        })
        .unwrap()
}

fn block(parent: String, start_ms: i64, end_ms: i64) -> Block {
    Block {
        id: Uuid::new_v4().to_string(),
        rev: 1,
        parent,
        start_ms,
        end_ms,
        locked: false,
    }
}

fn create(after: &Block) -> BlockChange {
    BlockChange {
        before: None,
        after: Some(after.clone()),
    }
}

fn move_block(before: &Block, start_ms: i64, end_ms: i64) -> BlockChange {
    BlockChange {
        before: Some(before.clone()),
        after: Some(Block {
            rev: before.rev + 1,
            start_ms,
            end_ms,
            ..before.clone()
        }),
    }
}

#[test]
fn swap_batch_undo_survives_restart_and_advances_revisions() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let parent = format!("memo:{}", memo(&mut store).id);
    let mut a = block(parent.clone(), 10, 20);
    let mut b = block(parent, 20, 30);
    b.locked = true;
    let slot = store.plan_version().unwrap();
    let old_undo = store.apply_blocks(slot, &[create(&a), create(&b)]).unwrap();

    let changes = [move_block(&a, 20, 30), move_block(&b, 10, 20)];
    let before_move = store.plan_version().unwrap();
    let undo = store.apply_blocks(before_move, &changes).unwrap();
    assert!(Uuid::parse_str(&undo).is_ok());
    assert_eq!(
        store.blocks().unwrap(),
        [
            changes[1].after.clone().unwrap(),
            changes[0].after.clone().unwrap()
        ]
    );
    assert_eq!(store.undo_blocks(&old_undo), Err("stale_revision".into()));
    drop(store);

    let mut store = Store::open(root.path()).unwrap();
    store.undo_blocks(&undo).unwrap();
    a.rev = 3;
    b.rev = 3;
    assert_eq!(store.blocks().unwrap(), [a.clone(), b.clone()]);
    assert_eq!(store.undo_blocks(&undo), Err("stale_revision".into()));

    let remove = BlockChange {
        before: Some(a.clone()),
        after: None,
    };
    let version = store.plan_version().unwrap();
    let undo = store.apply_blocks(version, &[remove]).unwrap();
    assert_eq!(store.blocks().unwrap(), [b.clone()]);
    store.undo_blocks(&undo).unwrap();
    a.rev = 4;
    assert_eq!(store.blocks().unwrap(), [a, b]);
}

#[test]
fn failed_batch_leaves_blocks_plan_version_and_existing_undo_intact() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let parent = format!("memo:{}", memo(&mut store).id);
    let a = block(parent.clone(), 10, 20);
    let b = block(parent.clone(), 25, 30);
    let version = store.plan_version().unwrap();
    let undo = store
        .apply_blocks(version, &[create(&a), create(&b)])
        .unwrap();
    let current_version = store.plan_version().unwrap();

    let c = block(parent, 20, 25);
    let staged = create(&c);
    assert_eq!(
        store.apply_blocks(current_version, &[staged.clone(), move_block(&a, 29, 35)]),
        Err("conflict".into())
    );
    assert_eq!(
        store.apply_blocks(current_version, &[staged.clone(), staged]),
        Err("invalid_input".into())
    );
    let mut forged = a.clone();
    forged.end_ms -= 1;
    assert_eq!(
        store.apply_blocks(current_version, &[move_block(&forged, 35, 45)]),
        Err("stale_revision".into())
    );
    assert_eq!(
        store.apply_blocks(current_version, &[create(&a)]),
        Err("stale_revision".into())
    );
    assert_eq!(store.plan_version().unwrap(), current_version);
    assert_eq!(store.blocks().unwrap(), [a, b]);
    store.undo_blocks(&undo).unwrap();
    assert!(store.blocks().unwrap().is_empty());
}

#[test]
fn second_connection_invalidates_preview_and_undo_after_note_order_and_busy_edits() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let mut other = Store::open(root.path()).unwrap();
    let note = memo(&mut store);
    let candidate = block(format!("memo:{}", note.id), 40, 60);
    let version = store.plan_version().unwrap();
    other.order_notes(std::slice::from_ref(&note.id)).unwrap();
    assert_eq!(
        store.apply_blocks(version, &[create(&candidate)]),
        Err("stale_revision".into())
    );
    let version = store.plan_version().unwrap();
    let undo = store.apply_blocks(version, &[create(&candidate)]).unwrap();
    let version = store.plan_version().unwrap();
    let fixed = Proposal {
        kind: CandidateKind::Event,
        intent: CandidateIntent::Add,
        title: "会议".into(),
        evidence: String::new(),
        time_text: None,
        start_ms: Some(70),
        end_ms: Some(80),
        due_ms: None,
        day: None,
        minutes: None,
        place: None,
        target: None,
        issues: Vec::new(),
    };
    other.add_fixed(fixed, None, None, &[]).unwrap();
    assert!(store.plan_version().unwrap() > version);
    assert_eq!(store.undo_blocks(&undo), Err("stale_revision".into()));
    assert_eq!(store.blocks().unwrap(), [candidate]);

    let raw = rusqlite::Connection::open(root.path().join("deskplan.sqlite3")).unwrap();
    let saved: Option<String> = raw
        .query_row("SELECT changes_json FROM block_undo", [], |row| row.get(0))
        .unwrap();
    assert!(saved.is_none());
}

#[test]
fn hidden_memo_keeps_busy_time_and_purge_frees_the_slot() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let note = memo(&mut store);
    let replacement = memo(&mut store);
    let original = block(format!("memo:{}", note.id), 10, 20);
    let other = block(format!("memo:{}", replacement.id), 10, 20);
    let version = store.plan_version().unwrap();
    let undo = store.apply_blocks(version, &[create(&original)]).unwrap();
    let hidden = change_memo(&mut store, &note, "mask");
    let trashed = change_memo(&mut store, &hidden, "trash");
    assert_eq!(store.blocks().unwrap(), std::slice::from_ref(&original));
    assert_eq!(store.undo_blocks(&undo), Err("stale_revision".into()));
    let version = store.plan_version().unwrap();
    assert_eq!(
        store.apply_blocks(version, &[create(&other)]),
        Err("conflict".into())
    );
    change_memo(&mut store, &trashed, "purge");
    assert!(store.blocks().unwrap().is_empty());
    let version = store.plan_version().unwrap();
    assert_eq!(
        store.apply_blocks(version, &[create(&original)]),
        Err("invalid_input".into())
    );
    store.apply_blocks(version, &[create(&other)]).unwrap();
    assert_eq!(store.blocks().unwrap(), [other]);
}

#[test]
fn removing_an_entry_by_undo_releases_its_blocks() {
    let root = tempdir().unwrap();
    let mut store = Store::open(root.path()).unwrap();
    let source = memo(&mut store);
    let action = Proposal {
        kind: CandidateKind::Action,
        intent: CandidateIntent::Add,
        title: "交报告".into(),
        evidence: source.plain,
        time_text: None,
        start_ms: None,
        end_ms: None,
        due_ms: Some(30),
        day: None,
        minutes: None,
        place: None,
        target: None,
        issues: Vec::new(),
    };
    let receipt = store
        .confirm(Confirmation {
            source_id: source.id,
            source_rev: source.rev,
            proposal: action,
            target: None,
            automatic: false,
        })
        .unwrap();
    let work = block(format!("entry:{}", receipt.item_id), 10, 20);
    let version = store.plan_version().unwrap();
    let undo = store.apply_blocks(version, &[create(&work)]).unwrap();
    store.undo(&receipt.undo_id.unwrap()).unwrap();
    assert!(store.blocks().unwrap().is_empty());
    assert_eq!(store.undo_blocks(&undo), Err("stale_revision".into()));
    let version = store.plan_version().unwrap();
    assert_eq!(
        store.apply_blocks(version, &[create(&work)]),
        Err("invalid_input".into())
    );
}
