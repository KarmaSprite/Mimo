use super::{
    files, valid_attachment, Entry, DATABASE, INVALID, LIMIT, MAX_DATABASE, MAX_IMAGES, PATH,
    VERSION_ERROR, WRITE,
};
use crate::migrations;
use rusqlite::{Connection, OpenFlags, MAIN_DB};
use std::path::Path;

pub(super) fn sql_write(e: rusqlite::Error) -> String {
    if e.sqlite_error_code() == Some(rusqlite::ErrorCode::DiskFull) {
        super::SPACE
    } else {
        WRITE
    }
    .into()
}

// Compare every table, trigger, index and view to a clean local migration.
// Never execute a received migration or write via a received trigger first.
type SchemaRow = (String, String, String, Option<String>);
fn schema(db: &Connection) -> rusqlite::Result<Vec<SchemaRow>> {
    let mut q =
        db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name")?;
    let rows = q.query_map([], |r| {
        Ok((
            r.get(0)?,
            r.get(1)?,
            r.get(2)?,
            r.get::<_, Option<String>>(3)?
                .map(|s| s.replace("\r\n", "\n")),
        ))
    })?;
    rows.collect()
}

fn check(db: &Connection) -> Result<(), String> {
    db.pragma_update(None, "trusted_schema", false)
        .map_err(|_| INVALID)?;
    let version: i64 = db
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .map_err(|_| INVALID)?;
    if version != migrations::VERSION {
        return Err(VERSION_ERROR.into());
    }
    let mut local = Connection::open_in_memory().map_err(crate::unavailable)?;
    migrations::upgrade(&mut local, Path::new(""), false)?;
    // Accept exactly the original v5 or a complete local extension.
    let incoming = schema(db).map_err(|_| INVALID)?;
    if incoming != schema(&local).map_err(crate::unavailable)? {
        local
            .execute_batch(include_str!("../activity.sql"))
            .map_err(crate::unavailable)?;
        if incoming != schema(&local).map_err(crate::unavailable)? {
            local
                .execute_batch(include_str!("../portable.sql"))
                .map_err(crate::unavailable)?;
            if incoming != schema(&local).map_err(crate::unavailable)? {
                return Err(INVALID.into());
            }
        }
    }
    let integrity: String = db
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .map_err(|_| INVALID)?;
    if integrity != "ok"
        || db
            .prepare("PRAGMA foreign_key_check")
            .and_then(|mut statement| statement.exists([]))
            .map_err(|_| INVALID)?
    {
        return Err(INVALID.into());
    }
    // SQLite checks physical integrity, but JSON documents live in TEXT
    // columns. Reject broken payloads before the UI needs to reopen them.
    let invalid: bool = db
        .query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM plan_state WHERE id=1)
             OR EXISTS(SELECT 1 FROM notes WHERE NOT json_valid(body_json))
             OR EXISTS(SELECT 1 FROM revisions WHERE NOT json_valid(body_json))
             OR EXISTS(SELECT 1 FROM schedule_entries WHERE NOT json_valid(value_json))
             OR EXISTS(SELECT 1 FROM course_instances WHERE NOT json_valid(base_json)
                       OR (local_json IS NOT NULL AND NOT json_valid(local_json)))",
            [],
            |r| r.get(0),
        )
        .map_err(|_| INVALID)?;
    if invalid {
        return Err(INVALID.into());
    }
    Ok(())
}

pub(super) fn open(path: &Path, write: bool) -> Result<Connection, String> {
    let access = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let db = Connection::open_with_flags(path, access | OpenFlags::SQLITE_OPEN_NOFOLLOW)
        .map_err(|_| INVALID)?;
    check(&db)?;
    Ok(db)
}

pub(super) fn attachments(db: &Connection) -> Result<Vec<Entry>, String> {
    let mut q=db.prepare("SELECT id,relative_path,mime,bytes,sha256 FROM attachments ORDER BY relative_path LIMIT ?1")
        .map_err(|_|INVALID)?;
    let rows = q
        .query_map([MAX_IMAGES + 1], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(2)?,
                Entry {
                    path: r.get(1)?,
                    size_bytes: r.get(3)?,
                    sha256: r.get(4)?,
                },
            ))
        })
        .map_err(|_| INVALID)?;
    let mut files = Vec::new();
    for row in rows {
        let (id, mime, entry) = row.map_err(|_| INVALID)?;
        if files.len() >= MAX_IMAGES {
            return Err(LIMIT.into());
        }
        if !valid_attachment(&entry.path) {
            return Err(PATH.into());
        }
        let ext = match mime.as_str() {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/gif" => "gif",
            "image/webp" => "webp",
            _ => return Err(INVALID.into()),
        };
        if entry.path != format!("attachments/{id}.{ext}") {
            return Err(INVALID.into());
        }
        entry.check(super::MAX_IMAGE)?;
        files.push(entry);
    }
    Ok(files)
}

// Receipts hold anonymous call metadata. They and local machine authorization
// are intentionally not portable. Repeat on restore even for a rehashed input.
pub(super) fn reset_permissions(db: &Connection) -> Result<(), String> {
    db.execute_batch(
        "PRAGMA secure_delete=ON;
        BEGIN IMMEDIATE;
        DELETE FROM ai_calls;
        DELETE FROM ai_policy;
        INSERT INTO ai_policy(singleton) VALUES(1);
        DELETE FROM retired_images;
        COMMIT;",
    )
    .map_err(sql_write)
}

pub(super) fn copy(db: &Connection, folder: &Path) -> Result<Entry, String> {
    let path = folder.join(DATABASE);
    files::put(&path, &[])?;
    db.backup(MAIN_DB, &path, None).map_err(sql_write)?;
    let dest = open(&path, true)?;
    // Normalize only the isolated copy. A read-only verification must not
    // require or create a separate WAL or shared-memory file in the vault.
    dest.execute_batch("PRAGMA journal_mode=DELETE;")
        .map_err(sql_write)?;
    reset_permissions(&dest)?;
    drop(dest);
    let (size_bytes, sha256) = files::digest(&path, None, MAX_DATABASE)?;
    Ok(Entry {
        path: DATABASE.to_owned(),
        size_bytes,
        sha256,
    })
}
