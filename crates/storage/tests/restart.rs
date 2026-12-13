//! A second process reads SQLite and the managed PNG without the original file.
use deskplan_storage::{Change, Memo, Save, Store};
use serde_json::json;
use std::{fs, path::Path, process::Command};
use tempfile::tempdir;
use uuid::Uuid;

const PNG: &[u8] = include_bytes!("../../../src-tauri/icons/icon.png");

fn input(text: &str) -> Save {
    Save {
        request_id: Uuid::new_v4().to_string(),
        id: None,
        expected_revision: None,
        title: String::new(),
        plain: text.into(),
        body: json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":text}]}]}),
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

#[test]
fn offline_restart() {
    if let Some(directory) = std::env::var_os("DESKPLAN_TEST_RESTART") {
        let path = Path::new(&directory);
        // Only the parent-created disposable directory can be used by this fixture.
        assert_eq!(fs::read(path.join("fixture")).unwrap(), b"deskplan-test-v1");
        assert!(!path.join("outside.png").exists());
        let mut store = Store::open(&path.join("profile")).unwrap();
        let archived = store.list("archived", "图书馆").unwrap();
        assert_eq!(archived.len(), 1);
        let note = change(&mut store, &archived[0], "unarchive");
        let current = store.get(&note.id, false).unwrap();
        assert_eq!(current.plain, "去图书馆 Rust 读书会");
        assert_eq!(current.body, Some(input(&current.plain).body));
        assert_eq!(current.attachments.len(), 1);
        assert_eq!(
            store
                .image(&note.id, &current.attachments[0].id, false)
                .unwrap(),
            PNG
        );
        for query in ["图", "书馆", "馆 rust"] {
            assert_eq!(store.list("active", query).unwrap().len(), 1);
        }
        let list = store.list("active", "").unwrap();
        assert_eq!(list.len(), 2);
        let hidden = list.iter().find(|v| v.masked).unwrap();
        assert!(hidden.title.is_empty() && hidden.plain.is_empty() && hidden.body.is_none());
        assert!(store.list("active", "合成隐私").unwrap().is_empty());
        assert_eq!(store.get(&hidden.id, true).unwrap().plain, "合成隐私");
        assert!(store.get(&hidden.id, false).unwrap().plain.is_empty());
        return;
    }

    let sandbox = tempdir().unwrap();
    let dir = sandbox.path();
    fs::write(dir.join("fixture"), b"deskplan-test-v1").unwrap();
    let external = dir.join("outside.png");
    fs::write(&external, PNG).unwrap();
    {
        let mut store = Store::open(&dir.join("profile")).unwrap();
        let mut request = input("去图书馆 Rust 读书会");
        request.images.push(fs::read(&external).unwrap());
        let note = store.save(request.clone()).unwrap();
        assert_eq!(store.save(request).unwrap().id, note.id);
        change(&mut store, &note, "archive");
        let secret = store.save(input("合成隐私")).unwrap();
        change(&mut store, &secret, "mask");
    }
    fs::remove_file(external).unwrap();
    let status = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "offline_restart"])
        .env("DESKPLAN_TEST_RESTART", dir)
        .env_remove("DEEPSEEK_API_KEY")
        .status()
        .unwrap();
    assert!(status.success());
}
