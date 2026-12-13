use crate::unavailable;
use rusqlite::{Connection, TransactionBehavior, MAIN_DB};
use std::{fs, path::Path};
use uuid::Uuid;

pub(crate) const DATABASE: &str = "deskplan.sqlite3";
pub(crate) const VERSION: i64 = 5;

const V1: &str = "
    CREATE TABLE notes (
        id TEXT PRIMARY KEY NOT NULL,
        rev INTEGER NOT NULL CHECK(rev >= 1),
        title TEXT NOT NULL,
        plain TEXT NOT NULL,
        body_json TEXT NOT NULL,
        masked INTEGER NOT NULL DEFAULT 0 CHECK(masked IN (0, 1)),
        pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0, 1)),
        archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0, 1)),
        created_ms INTEGER NOT NULL,
        updated_ms INTEGER NOT NULL,
        deleted_ms INTEGER
    );
    CREATE TABLE revisions (
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        rev INTEGER NOT NULL,
        title TEXT NOT NULL,
        plain TEXT NOT NULL,
        body_json TEXT NOT NULL,
        saved_ms INTEGER NOT NULL,
        PRIMARY KEY (note_id, rev)
    );
    CREATE TABLE attachments (
        id TEXT PRIMARY KEY NOT NULL,
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        relative_path TEXT NOT NULL UNIQUE,
        mime TEXT NOT NULL,
        bytes INTEGER NOT NULL CHECK(bytes > 0),
        sha256 TEXT NOT NULL,
        created_ms INTEGER NOT NULL
    );
    CREATE TABLE memo_requests (
        request_id TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL,
        note_id TEXT NOT NULL,
        payload_hash TEXT,
        purged_rev INTEGER,
        purged_ms INTEGER,
        CHECK ((purged_rev IS NULL) = (purged_ms IS NULL))
    );
    CREATE TABLE retired_images (
        relative_path TEXT PRIMARY KEY NOT NULL,
        note_id TEXT NOT NULL
    );
    CREATE INDEX active_notes ON notes(deleted_ms, archived, pinned, updated_ms);
    CREATE INDEX note_attachments ON attachments(note_id);
";

const V2: &str = "
    CREATE TABLE schedule_entries (
        id TEXT PRIMARY KEY NOT NULL,
        rev INTEGER NOT NULL CHECK (rev > 0),
        active INTEGER NOT NULL CHECK (active IN (0, 1)),
        manual INTEGER NOT NULL CHECK (manual IN (0, 1)),
        retained_mask INTEGER NOT NULL DEFAULT 0 CHECK (retained_mask IN (0, 1)),
        source_id TEXT,
        source_rev INTEGER,
        reminder_min INTEGER CHECK (reminder_min BETWEEN 0 AND 1440),
        value_json TEXT NOT NULL,
        dedup_key TEXT NOT NULL,
        busy_start_ms INTEGER,
        busy_end_ms INTEGER,
        CHECK ((source_id IS NULL) = (source_rev IS NULL)),
        FOREIGN KEY (source_id, source_rev) REFERENCES revisions(note_id, rev) ON DELETE SET NULL
    );
    CREATE INDEX entry_dedup ON schedule_entries(active, dedup_key);
    CREATE INDEX entry_busy_time ON schedule_entries(active, busy_start_ms);
    CREATE TABLE entry_origins (
        entry_id TEXT NOT NULL REFERENCES schedule_entries(id) ON DELETE CASCADE,
        note_id TEXT NOT NULL,
        note_rev INTEGER NOT NULL,
        PRIMARY KEY (entry_id, note_id, note_rev),
        FOREIGN KEY (note_id, note_rev) REFERENCES revisions(note_id, rev) ON DELETE CASCADE
    );
    CREATE INDEX entry_origin_note ON entry_origins(note_id, note_rev);
    CREATE TABLE entry_operations (
        id TEXT PRIMARY KEY NOT NULL,
        entry_id TEXT NOT NULL REFERENCES schedule_entries(id) ON DELETE CASCADE,
        request_key TEXT,
        before_json TEXT,
        result_rev INTEGER NOT NULL,
        added_note_id TEXT,
        added_note_rev INTEGER,
        undone INTEGER NOT NULL DEFAULT 0 CHECK (undone IN (0, 1)),
        CHECK ((added_note_id IS NULL) = (added_note_rev IS NULL)),
        FOREIGN KEY (added_note_id, added_note_rev) REFERENCES revisions(note_id, rev) ON DELETE SET NULL
    );
    CREATE UNIQUE INDEX entry_request_key ON entry_operations(request_key) WHERE undone = 0;
    CREATE TRIGGER remove_entry_source BEFORE DELETE ON notes BEGIN
        UPDATE schedule_entries SET retained_mask = 1
        WHERE OLD.masked = 1 AND id IN (SELECT entry_id FROM entry_origins WHERE note_id = OLD.id);
        UPDATE schedule_entries
        SET value_json = json_set(value_json, '$.evidence', '', '$.timeText', NULL, '$.target', NULL)
        WHERE source_id = OLD.id;
        UPDATE entry_operations
        SET before_json = json_set(before_json, '$.source', NULL, '$.value.evidence', '',
                                   '$.value.timeText', NULL, '$.value.target', NULL)
        WHERE json_extract(before_json, '$.source[0]') = OLD.id;
    END;
";

pub(crate) fn upgrade(
    connection: &mut Connection,
    root: &Path,
    existing: bool,
) -> Result<(), String> {
    match version(connection)? {
        VERSION => return Ok(()),
        0..=4 => (),
        _ => return Err("storage_unavailable".into()),
    }

    if existing {
        let backups = root.join("backups");
        fs::create_dir_all(&backups).map_err(unavailable)?;
        let snapshot = backups.join(format!("before-v{VERSION}-{}.sqlite3", Uuid::new_v4()));
        if let Err(error) = connection.backup(MAIN_DB, &snapshot, None) {
            let _ = fs::remove_file(snapshot);
            return Err(unavailable(error));
        }
    }

    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(unavailable)?;
    match version(&transaction)? {
        VERSION => return transaction.commit().map_err(unavailable),
        0 => {
            transaction.execute_batch(V1).map_err(unavailable)?;
        }
        1..=4 => (),
        _ => return Err("storage_unavailable".into()),
    }
    if version(&transaction)? < 2 {
        transaction.execute_batch(V2).map_err(unavailable)?;
        transaction
            .execute_batch(include_str!("policy.sql"))
            .map_err(unavailable)?;
    }
    if version(&transaction)? < 3 {
        transaction
            .execute_batch(include_str!("agenda.sql"))
            .map_err(unavailable)?;
    }
    if version(&transaction)? < 4 {
        transaction
            .execute_batch(include_str!("blocks.sql"))
            .map_err(unavailable)?;
        transaction
            .execute_batch(include_str!("courses.sql"))
            .map_err(unavailable)?;
    }
    transaction
        .execute_batch(include_str!("clock.sql"))
        .map_err(unavailable)?;
    if transaction
        .prepare("PRAGMA foreign_key_check")
        .and_then(|mut statement| statement.exists([]))
        .map_err(unavailable)?
    {
        return Err("storage_unavailable".into());
    }
    transaction
        .pragma_update(None, "user_version", VERSION)
        .map_err(unavailable)?;
    transaction.commit().map_err(unavailable)
}

fn version(connection: &Connection) -> Result<i64, String> {
    connection
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(unavailable)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Store;

    #[test]
    fn upgrades_v4_without_recreating_blocks_or_duplicating_reminders() {
        let root = tempfile::tempdir().unwrap();
        let database = root.path().join(DATABASE);
        {
            let old = Connection::open(&database).unwrap();
            for sql in [
                V1,
                V2,
                include_str!("policy.sql"),
                include_str!("agenda.sql"),
                include_str!("blocks.sql"),
                include_str!("courses.sql"),
            ] {
                old.execute_batch(sql).unwrap();
            }
            old.execute_batch(r#"INSERT INTO notes (id,rev,title,plain,body_json,created_ms,updated_ms)
                VALUES ('memo',1,'','会议','{}',1,1);
                INSERT INTO blocks(id,rev,memo_id,start_ms,end_ms,locked) VALUES('one',1,'memo',60000,120000,1);
                INSERT INTO schedule_entries(id,rev,active,manual,value_json,dedup_key,reminder_min)
                VALUES('meeting',1,1,1,'{"kind":"event","title":"会议","startMs":180000}', 'k',1);
                PRAGMA user_version=4;"#).unwrap();
        }
        for _ in 0..2 {
            let store = Store::open(root.path()).unwrap();
            assert!(store.blocks().unwrap()[0].locked);
            assert_eq!(
                store
                    .connection
                    .query_row("SELECT fire_ms FROM clock_sources", [], |row| row
                        .get::<_, i64>(0))
                    .unwrap(),
                120000
            );
        }
        let mut files = fs::read_dir(root.path().join("backups")).unwrap();
        let backup = Connection::open(files.next().unwrap().unwrap().path()).unwrap();
        assert_eq!(version(&backup).unwrap(), 4);
        assert!(files.next().is_none());
    }

    #[test]
    fn upgrades_v3_without_losing_note_order_and_keeps_a_v3_backup() {
        let root = tempfile::tempdir().unwrap();
        let database = root.path().join(DATABASE);
        {
            let old = Connection::open(&database).unwrap();
            for sql in [
                V1,
                V2,
                include_str!("policy.sql"),
                include_str!("agenda.sql"),
            ] {
                old.execute_batch(sql).unwrap();
            }
            old.execute_batch("INSERT INTO notes (id, rev, title, plain, body_json, created_ms, updated_ms,agenda_rank)
              VALUES ('v3',1,'','未排','{}',1,1,7);
              INSERT INTO revisions SELECT id,rev,title,plain,body_json,updated_ms FROM notes;
              PRAGMA user_version=3;").unwrap();
        }
        for _ in 0..2 {
            let store = Store::open(root.path()).unwrap();
            assert_eq!(store.agenda_notes().unwrap()[0].rank, Some(7));
            assert_eq!(store.plan_version().unwrap(), 0);
            assert!(store.blocks().unwrap().is_empty() && store.courses().unwrap().is_empty());
        }
        let mut snapshots = fs::read_dir(root.path().join("backups")).unwrap();
        let backup = Connection::open(snapshots.next().unwrap().unwrap().path()).unwrap();
        assert_eq!(version(&backup).unwrap(), 3);
        assert!(snapshots.next().is_none());
    }

    #[test]
    fn upgrades_v2_once_preserving_notes_and_confirmations() {
        let root = tempfile::tempdir().unwrap();
        let database = root.path().join(DATABASE);
        {
            let old = Connection::open(&database).unwrap();
            old.execute_batch(V1).unwrap();
            old.execute_batch(V2).unwrap();
            old.execute_batch(include_str!("policy.sql")).unwrap();
            old.execute_batch(
                "INSERT INTO notes (id, rev, title, plain, body_json, created_ms, updated_ms)
                 VALUES ('old', 1, '', '原文', '{}', 10, 10),('free', 1, '', '未排', '{}', 15, 15);
                 INSERT INTO revisions SELECT id, rev, title, plain, body_json, updated_ms FROM notes;
                 INSERT INTO schedule_entries (id, rev, active, manual, source_id, source_rev, value_json, dedup_key)
                 VALUES ('event', 1, 1, 0, 'old', 1, '{\"kind\":\"action\",\"intent\":\"add\",\"title\":\"报告\",\"evidence\":\"原文\",\"issues\":[]}', 'key');
                 INSERT INTO entry_origins VALUES ('event','old',1);
                 PRAGMA user_version=2;",
            ).unwrap();
        }
        for _ in 0..2 {
            let store = Store::open(root.path()).unwrap();
            let items = store.entries().unwrap();
            assert_eq!(items.len(), 1);
            assert_eq!(items[0].value.evidence, "原文");
            let notes = store.agenda_notes().unwrap();
            assert_eq!(notes.len(), 1);
            assert_eq!(notes[0].plain, "未排");
            assert_eq!(notes[0].rank, None);
            assert!(!notes[0].done);
        }
        let mut backups = fs::read_dir(root.path().join("backups")).unwrap();
        let snapshot = Connection::open(backups.next().unwrap().unwrap().path()).unwrap();
        assert!(backups.next().is_none());
        assert_eq!(version(&snapshot).unwrap(), 2);
        assert!(snapshot.prepare("SELECT agenda_rank FROM notes").is_err());
    }

    #[test]
    fn upgrades_v1_and_keeps_the_original_schema_and_data_in_the_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let database = root.path().join(DATABASE);
        {
            let old = Connection::open(&database).unwrap();
            old.execute_batch(V1).unwrap();
            old.execute_batch(
                "INSERT INTO notes (id, rev, title, plain, body_json, created_ms, updated_ms)
                 VALUES ('v1', 1, '', '旧备忘', '{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}]}', 1, 1);
                 INSERT INTO revisions SELECT id, rev, title, plain, body_json, updated_ms FROM notes;
                 PRAGMA user_version=1;",
            ).unwrap();
        }
        let upgraded = Store::open(root.path()).unwrap();
        assert_eq!(upgraded.get("v1", false).unwrap().plain, "旧备忘");
        assert!(upgraded.entries().unwrap().is_empty());
        assert!(!upgraded.selected("v1").unwrap());
        assert_eq!(
            version(&Connection::open(&database).unwrap()).unwrap(),
            VERSION
        );

        let snapshot = fs::read_dir(root.path().join("backups"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let snapshot = Connection::open(snapshot).unwrap();
        assert_eq!(version(&snapshot).unwrap(), 1);
        assert!(snapshot.prepare("SELECT selected FROM notes").is_err());
        let plain: String = snapshot
            .query_row("SELECT plain FROM notes WHERE id = 'v1'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(plain, "旧备忘");
    }
}
