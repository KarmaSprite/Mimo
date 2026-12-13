use super::*;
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
