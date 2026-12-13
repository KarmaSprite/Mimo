use crate::unavailable;
use rusqlite::{Connection, TransactionBehavior, MAIN_DB};
use std::{fs, path::Path};
use uuid::Uuid;

pub(crate) const DATABASE: &str = "deskplan.sqlite3";
pub(crate) const VERSION: i64 = 1;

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

pub(crate) fn upgrade(
    connection: &mut Connection,
    root: &Path,
    existing: bool,
) -> Result<(), String> {
    match version(connection)? {
        VERSION => return Ok(()),
        0 => (),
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
        VERSION => (),
        0 => {
            transaction.execute_batch(V1).map_err(unavailable)?;
            let mut foreign_keys = transaction
                .prepare("PRAGMA foreign_key_check")
                .map_err(unavailable)?;
            if foreign_keys.exists([]).map_err(unavailable)? {
                return Err("storage_unavailable".into());
            }
            drop(foreign_keys);
            transaction
                .pragma_update(None, "user_version", VERSION)
                .map_err(unavailable)?;
        }
        _ => return Err("storage_unavailable".into()),
    }
    transaction.commit().map_err(unavailable)
}

fn version(connection: &Connection) -> Result<i64, String> {
    connection
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(unavailable)
}
