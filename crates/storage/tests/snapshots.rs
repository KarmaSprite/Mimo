use deskplan_core::{CandidateIntent, CandidateKind, Proposal};
use deskplan_storage::{
    policy::Policy,
    snapshots::{list, restore},
    Change, Memo, Save, Store,
};
use image::{DynamicImage, ImageFormat};
use rusqlite::Connection;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::Cursor, path::Path};
use tempfile::tempdir;
use uuid::Uuid;

const DB: &str = "deskplan.sqlite3";
const MANIFEST: &str = "manifest.json";
const TEXT: &str = "PRIVATE_TEST_7391";

fn png() -> Vec<u8> {
    let mut dst = Cursor::new(Vec::new());
    DynamicImage::new_rgb8(3, 5)
        .write_to(&mut dst, ImageFormat::Png)
        .unwrap();
    dst.into_inner()
}

fn memo(s: &mut Store, with_image: bool) -> Memo {
    s.save(Save {
        request_id: Uuid::new_v4().to_string(),
        id: None,
        expected_revision: None,
        title: "".into(),
        plain: TEXT.into(),
        body: json!({"type":"doc","content":[{"type":"paragraph"}]}),
        images: if with_image { vec![png()] } else { Vec::new() },
    })
    .unwrap()
}

fn change(s: &mut Store, memo: &Memo, action: &str) {
    s.change(Change {
        request_id: Uuid::new_v4().to_string(),
        id: memo.id.clone(),
        expected_revision: memo.rev,
        action: action.into(),
    })
    .unwrap();
}

fn manifest(folder: &Path) -> Value {
    serde_json::from_slice(&fs::read(folder.join(MANIFEST)).unwrap()).unwrap()
}

fn rewrite_manifest(folder: &Path, json: &Value) {
    fs::write(folder.join(MANIFEST), serde_json::to_vec(json).unwrap()).unwrap();
}

fn rehash_db(folder: &Path) {
    let mut data = manifest(folder);
    let bytes = fs::read(folder.join(DB)).unwrap();
    data["database"]["sizeBytes"] = json!(bytes.len());
    data["database"]["sha256"] = json!(format!("{:x}", Sha256::digest(&bytes)));
    rewrite_manifest(folder, &data);
}

#[test]
fn m53_restore_images_origins_private_trash_and_delivery_receipts_in_new_directory() {
    let tmp = tempdir().unwrap();
    let live = tmp.path().join("live");
    let vault = live.join("backups");
    let target = tmp.path().join("restored");
    assert!(list(&vault).unwrap().is_empty());
    let mut original = Store::open(&live).unwrap();
    assert!(!original.has_data().unwrap());
    let image = memo(&mut original, true);
    let trash = memo(&mut original, true);
    change(&mut original, &trash, "trash");
    assert!(original.has_data().unwrap());
    let event = Proposal {
        kind: CandidateKind::Event,
        intent: CandidateIntent::Add,
        title: TEXT.into(),
        evidence: TEXT.into(),
        time_text: None,
        start_ms: Some(60_000),
        end_ms: None,
        due_ms: None,
        day: None,
        minutes: None,
        place: None,
        target: None,
        issues: vec![],
    };
    original
        .add_fixed(event, Some(0), Some((image.id.clone(), image.rev)), &[])
        .unwrap();
    let mut count = 0;
    original
        .clock_tick(60_000, false, false, |n| {
            count += n;
            true
        })
        .unwrap();
    assert_eq!(count, 1);
    change(&mut original, &image, "mask");
    original
        .set_policy(&Policy {
            mode: "hybrid".into(),
            daily_limit: 12,
            follow: true,
            auto_add: true,
        })
        .unwrap();
    let db = Connection::open(live.join(DB)).unwrap();
    db.execute_batch(
        "INSERT INTO ai_calls(action_id,day,category,route,model,result)
                      VALUES('TEST_RECEIPT_1173','2026-12-14','save','test','test','ok');",
    )
    .unwrap();
    drop(db);
    for name in [
        "KEY.test",
        "log.txt",
        "speech.wav",
        "attachments/unreferenced.png",
    ] {
        fs::write(live.join(name), b"not part of data").unwrap();
    }

    let backup = original.snapshot(&vault, 100_000).unwrap();
    let folder = vault.join(&backup.id);
    let metadata = manifest(&folder);
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 3);
    assert_eq!(metadata["attachments"].as_array().unwrap().len(), 2);
    assert!(!metadata.to_string().contains(TEXT));
    assert_eq!(
        metadata["attachments"][0]["sha256"],
        format!("{:x}", Sha256::digest(png()))
    );
    assert!(!fs::read(folder.join(DB))
        .unwrap()
        .windows(b"TEST_RECEIPT_1173".len())
        .any(|w| w == b"TEST_RECEIPT_1173"));
    let before = original.policy("2026-12-14").unwrap();
    assert_eq!(before.policy.mode, "hybrid");
    assert_eq!(before.used, 1);
    assert_eq!(
        list(&vault).unwrap().as_slice(),
        std::slice::from_ref(&backup)
    );
    restore(&vault, &backup.id, &target).unwrap();

    for _ in 0..2 {
        let mut restored = Store::open(&target).unwrap();
        assert!(restored.get(&image.id, false).unwrap().plain.is_empty());
        assert_eq!(
            restored.get(&image.id, true).unwrap(),
            original.get(&image.id, true).unwrap()
        );
        assert_eq!(
            restored.get(&trash.id, true).unwrap(),
            original.get(&trash.id, true).unwrap()
        );
        assert!(restored.get(&trash.id, false).unwrap().deleted_ms.is_some());
        assert_eq!(
            restored
                .image(&image.id, &image.attachments[0].id, false)
                .unwrap_err(),
            "masked"
        );
        assert_eq!(
            restored
                .image(&image.id, &image.attachments[0].id, true)
                .unwrap(),
            png()
        );
        assert_eq!(restored.entries().unwrap(), original.entries().unwrap());
        assert!(restored.entries().unwrap()[0].masked);
        let policy = restored.policy("2026-12-14").unwrap();
        assert_eq!(
            policy.policy,
            Policy {
                mode: "local".into(),
                ..Default::default()
            }
        );
        assert_eq!(policy.used, 0);
        assert!(!restored
            .clock_tick(60_001, false, false, |_| panic!("duplicate"))
            .unwrap());
        assert!(restored.clock_read(60_001).unwrap().reminders.is_empty());
    }
}

#[test]
fn m54_corrupt_missing_or_out_of_bounds_files_never_replace_existing_data() {
    let tmp = tempdir().unwrap();
    let live = tmp.path().join("live");
    let vault = tmp.path().join("vault");
    let target = tmp.path().join("output");
    let mut original = Store::open(&live).unwrap();
    let note = memo(&mut original, true);
    let backup = original.snapshot(&vault, 1).unwrap();
    let folder = vault.join(&backup.id);
    let data = manifest(&folder);
    let path = folder.join(data["attachments"][0]["path"].as_str().unwrap());
    let reject = |reason: &str| {
        assert_eq!(restore(&vault, &backup.id, &target).unwrap_err(), reason);
        assert!(!target.exists());
        assert_eq!(original.get(&note.id, false).unwrap(), note);
    };
    assert_eq!(
        restore(&vault, &backup.id, &live).unwrap_err(),
        "snapshot_path"
    );
    assert_eq!(
        restore(&vault, "../live", &target).unwrap_err(),
        "snapshot_path"
    );

    for path in [
        "../live/secret",
        "attachments/../../bad.png",
        "attachments\\bad.png",
        "C:/root",
        "attachments/a.png:stream",
    ] {
        let mut modified = data.clone();
        modified["attachments"][0]["path"] = json!(path);
        rewrite_manifest(&folder, &modified);
        reject("snapshot_path");
    }
    let mut modified = data.clone();
    modified["databaseVersion"] = json!(i64::MAX);
    rewrite_manifest(&folder, &modified);
    reject("snapshot_version");
    modified = data.clone();
    modified["database"]["sizeBytes"] = json!(u64::MAX);
    rewrite_manifest(&folder, &modified);
    reject("snapshot_limit");

    rewrite_manifest(&folder, &data);
    fs::write(&path, b"invalid").unwrap();
    reject("snapshot_invalid");
    fs::remove_file(&path).unwrap();
    reject("snapshot_invalid");
    fs::write(&path, png()).unwrap();
    fs::write(folder.join(DB), b"broken").unwrap();
    reject("snapshot_invalid");
    assert!(list(&vault).unwrap().is_empty());
}

#[test]
fn m54_rehashed_foreign_schema_or_invalid_relations_are_rejected_before_use() {
    let tmp = tempdir().unwrap();
    let vault = tmp.path().join("vault");
    let original = Store::open(&tmp.path().join("live")).unwrap();
    let target = tmp.path().join("new");
    for (sql, reason) in [
        (
            "CREATE TRIGGER extra AFTER DELETE ON ai_policy BEGIN SELECT 1; END;",
            "snapshot_invalid",
        ),
        (
            "PRAGMA foreign_keys=OFF;INSERT INTO revisions VALUES ('missing',1,'','','{}',1);",
            "snapshot_invalid",
        ),
        (
            "INSERT INTO notes(id,rev,title,plain,body_json,created_ms,updated_ms)
          VALUES ('row',1,'','','broken',1,1);",
            "snapshot_invalid",
        ),
        ("PRAGMA user_version=999;", "snapshot_version"),
    ] {
        let backup = original.snapshot(&vault, 1).unwrap();
        let folder = vault.join(&backup.id);
        let db = Connection::open(folder.join(DB)).unwrap();
        db.execute_batch(sql).unwrap();
        drop(db);
        rehash_db(&folder);
        assert_eq!(restore(&vault, &backup.id, &target).unwrap_err(), reason);
        assert!(!target.exists());
    }
    assert!(!original.has_data().unwrap());
}

#[test]
fn m53_restore_never_trusts_consent_in_received_bytes() {
    let tmp = tempdir().unwrap();
    let vault = tmp.path().join("vault");
    let original = Store::open(&tmp.path().join("live")).unwrap();
    let backup = original.snapshot(&vault, 1).unwrap();
    let folder = vault.join(&backup.id);
    let db = Connection::open(folder.join(DB)).unwrap();
    db.execute_batch("UPDATE ai_policy SET mode='hybrid',follow=1,daily_limit=50,auto_add=1")
        .unwrap();
    drop(db);
    rehash_db(&folder);
    let target = tmp.path().join("new");
    restore(&vault, &backup.id, &target).unwrap();
    let restored = Store::open(&target).unwrap();
    let policy = restored.policy("2026-12-14").unwrap().policy;
    assert_eq!(policy.mode, "local");
    assert!(!policy.follow && !policy.auto_add && policy.daily_limit == 0);
}

#[test]
fn m54_hard_links_are_not_managed_backup_files() {
    let tmp = tempdir().unwrap();
    let vault = tmp.path().join("vault");
    let original = Store::open(&tmp.path().join("live")).unwrap();
    let backup = original.snapshot(&vault, 1).unwrap();
    let external = tmp.path().join("elsewhere");
    fs::hard_link(vault.join(&backup.id).join(DB), &external).unwrap();
    let target = tmp.path().join("new");
    assert_eq!(
        restore(&vault, &backup.id, &target).unwrap_err(),
        "snapshot_path"
    );
    assert!(!target.exists());
    assert!(external.exists());
}

#[test]
fn m54_m55_rotate_seven_only_after_verified_success_keep_corrupt_and_unrelated_files() {
    let tmp = tempdir().unwrap();
    let live = tmp.path().join("live");
    let vault = tmp.path().join("vault");
    let mut original = Store::open(&live).unwrap();
    let image = memo(&mut original, true);
    let bad = original.snapshot(&vault, 0).unwrap();
    let bad_db = vault.join(&bad.id).join(DB);
    fs::write(&bad_db, b"broken").unwrap();
    fs::write(vault.join("before-v4.sqlite3"), b"unrelated").unwrap();
    for now in 1..=7 {
        original.snapshot(&vault, now).unwrap();
    }
    let prior = list(&vault).unwrap();
    assert_eq!(prior.len(), 7);
    let source = live.join(format!("attachments/{}.png", image.attachments[0].id));
    fs::write(&source, b"corrupt").unwrap();
    assert_eq!(
        original.snapshot(&vault, 8).unwrap_err(),
        "snapshot_invalid"
    );
    assert_eq!(list(&vault).unwrap(), prior);
    assert_eq!(fs::read_dir(&vault).unwrap().count(), 9);
    fs::write(&source, png()).unwrap();
    original.snapshot(&vault, 9).unwrap();
    let now = list(&vault).unwrap();
    assert_eq!(
        now.iter().map(|s| s.created_ms).collect::<Vec<_>>(),
        [9, 7, 6, 5, 4, 3, 2]
    );
    assert_eq!(fs::read_dir(&vault).unwrap().count(), 9);
    assert_eq!(fs::read(bad_db).unwrap(), b"broken");
    assert_eq!(
        fs::read(vault.join("before-v4.sqlite3")).unwrap(),
        b"unrelated"
    );
}

#[cfg(windows)]
#[test]
#[ignore = "requires Windows permission to create a directory junction"]
fn m54_reject_attachment_junction_even_when_the_target_has_matching_bytes() {
    let tmp = tempdir().unwrap();
    let vault = tmp.path().join("vault");
    let mut original = Store::open(&tmp.path().join("live")).unwrap();
    memo(&mut original, true);
    let backup = original.snapshot(&vault, 1).unwrap();
    let link = vault.join(&backup.id).join("attachments");
    let actual = tmp.path().join("outside");
    fs::rename(&link, &actual).unwrap();
    let result=std::process::Command::new("pwsh.exe")
        .args(["-NoProfile","-NonInteractive","-Command",
        "$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:MIMO_SNAPSHOT_TEST_LINK -Target $env:MIMO_SNAPSHOT_TEST_TARGET | Out-Null"])
        .env("MIMO_SNAPSHOT_TEST_LINK",&link).env("MIMO_SNAPSHOT_TEST_TARGET",&actual)
        .output().unwrap();
    assert!(result.status.success());
    let target = tmp.path().join("new");
    let restored = restore(&vault, &backup.id, &target);
    fs::remove_dir(link).unwrap();
    assert_eq!(restored.unwrap_err(), "snapshot_path");
    assert!(!target.exists());
    assert_eq!(fs::read_dir(actual).unwrap().count(), 1);
}

#[test]
fn m53_online_snapshot_includes_committed_wal_only_and_no_sidecars() {
    let tmp = tempdir().unwrap();
    let live = tmp.path().join("live");
    let vault = tmp.path().join("vault");
    let mut store = Store::open(&live).unwrap();
    let db = Connection::open(live.join(DB)).unwrap();
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
        .unwrap();
    let image = memo(&mut store, true);
    assert!(live.join("deskplan.sqlite3-wal").exists());
    let backup = store.snapshot(&vault, 1).unwrap();
    assert_eq!(list(&vault).unwrap().len(), 1);
    assert_eq!(fs::read_dir(vault.join(&backup.id)).unwrap().count(), 3);
    let target = tmp.path().join("new");
    restore(&vault, &backup.id, &target).unwrap();
    let restored = Store::open(&target).unwrap();
    assert_eq!(restored.get(&image.id, true).unwrap(), image);
    assert_eq!(
        restored
            .image(&image.id, &image.attachments[0].id, true)
            .unwrap(),
        png()
    );
}

#[test]
fn m53_schedule_only_store_keeps_snoozed_reminder_and_never_replays_original() {
    let tmp = tempdir().unwrap();
    let vault = tmp.path().join("vault");
    let mut original = Store::open(&tmp.path().join("live")).unwrap();
    let event = Proposal {
        kind: CandidateKind::Event,
        intent: CandidateIntent::Add,
        title: "会议".into(),
        evidence: String::new(),
        time_text: None,
        start_ms: Some(60_000),
        end_ms: None,
        due_ms: None,
        day: None,
        minutes: None,
        place: None,
        target: None,
        issues: vec![],
    };
    original.add_fixed(event, Some(0), None, &[]).unwrap();
    assert!(original.has_data().unwrap());
    original
        .clock_tick(60_000, false, true, |_| panic!("unexpected popup"))
        .unwrap();
    let id = original.clock_read(60_000).unwrap().reminders.remove(0).id;
    original
        .clock_action(
            deskplan_storage::clock::ClockAction::Snooze {
                id: id.clone(),
                minutes: Some(1),
            },
            60_000,
        )
        .unwrap();
    let backup = original.snapshot(&vault, 70_000).unwrap();
    let target = tmp.path().join("new");
    restore(&vault, &backup.id, &target).unwrap();
    let mut restored = Store::open(&target).unwrap();
    assert!(!restored
        .clock_tick(119_999, false, false, |_| panic!("duplicate"))
        .unwrap());
    assert!(restored
        .clock_tick(120_000, false, true, |_| panic!("unexpected popup"))
        .unwrap());
    let list = restored.clock_read(120_000).unwrap().reminders;
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].due_ms, 120_000);
    assert_ne!(list[0].id, id);
}
