pub mod activity;
mod agenda;
pub mod blocks;
pub mod clock;
pub mod courses;
mod document;
mod entries;
mod images;
mod migrations;
pub mod policy;
pub mod snapshots;

pub use agenda::AgendaNote;
pub use entries::{BatchEvent, BatchUndo, Confirmation};

use images::StoredImage;
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

const TRASH_RETENTION_MS: i64 = 30 * 24 * 60 * 60 * 1000;
const MAX_IMAGES_PER_SAVE: usize = 4;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    pub mime: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Memo {
    pub id: String,
    pub rev: i64,
    pub title: String,
    pub plain: String,
    pub body: Option<Value>,
    pub reference: Option<String>,
    pub masked: bool,
    pub pinned: bool,
    pub archived: bool,
    pub deleted_ms: Option<i64>,
    pub updated_ms: i64,
    pub attachments: Vec<Attachment>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Save {
    pub request_id: String,
    pub id: Option<String>,
    pub expected_revision: Option<i64>,
    pub title: String,
    pub plain: String,
    pub body: Value,
    pub images: Vec<Vec<u8>>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub request_id: String,
    pub id: String,
    pub expected_revision: i64,
    pub action: String,
}

pub struct Store {
    root: PathBuf,
    connection: Connection,
}

impl Store {
    pub fn open(root: &Path) -> Result<Self, String> {
        fs::create_dir_all(root).map_err(unavailable)?;
        let database = root.join(migrations::DATABASE);
        let existing = database.try_exists().map_err(unavailable)?;
        let mut connection = Connection::open(database).map_err(unavailable)?;
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(unavailable)?;
        connection
            .pragma_update(None, "foreign_keys", true)
            .map_err(unavailable)?;
        connection
            .pragma_update(None, "secure_delete", true)
            .map_err(unavailable)?;
        migrations::upgrade(&mut connection, root, existing)?;
        connection
            .execute_batch(include_str!("activity.sql"))
            .map_err(unavailable)?;
        connection
            .execute_batch(include_str!("portable.sql"))
            .map_err(unavailable)?;
        expire_trash(&mut connection, now_ms())?;
        let _ = clean_retired_images(&connection, root, None);

        Ok(Self {
            root: root.to_owned(),
            connection,
        })
    }

    pub fn list(&self, scope: &str, query: &str) -> Result<Vec<Memo>, String> {
        let predicate = match scope {
            "active" => "deleted_ms IS NULL AND archived = 0",
            "archived" => "deleted_ms IS NULL AND archived = 1",
            "trash" => "deleted_ms IS NOT NULL",
            _ => return Err("invalid_input".into()),
        };
        let search = format!(
            "SELECT id, rev, masked, pinned, archived, deleted_ms, updated_ms,
                    CASE WHEN masked = 0 THEN title ELSE '' END,
                    CASE WHEN masked = 0 THEN plain ELSE '' END, NULL, NULL
             FROM notes WHERE ({predicate}) AND (?2 IS NULL OR deleted_ms > ?2) AND
             (?1 = '' OR (masked = 0 AND
                (instr(lower(title), lower(?1)) > 0 OR instr(lower(plain), lower(?1)) > 0)))
             ORDER BY pinned DESC, updated_ms DESC, id ASC"
        );
        let transaction = self
            .connection
            .unchecked_transaction()
            .map_err(unavailable)?;
        let mut memos = {
            let mut statement = transaction.prepare(&search).map_err(unavailable)?;
            let cutoff = (scope == "trash").then(|| now_ms() - TRASH_RETENTION_MS);
            let rows = statement
                .query_map(params![query.trim(), cutoff], read_memo)
                .map_err(unavailable)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(unavailable)?
        };
        for memo in memos.iter_mut().filter(|memo| !memo.masked) {
            memo.attachments = attachments(&transaction, &memo.id)?;
        }
        transaction.commit().map_err(unavailable)?;
        Ok(memos)
    }

    pub fn get(&self, id: &str, reveal: bool) -> Result<Memo, String> {
        let transaction = self
            .connection
            .unchecked_transaction()
            .map_err(unavailable)?;
        let memo = load_memo(&transaction, id, reveal)?;
        transaction.commit().map_err(unavailable)?;
        Ok(memo)
    }

    pub fn save(&mut self, input: Save) -> Result<Memo, String> {
        self.save_from(input, false)
    }

    pub fn save_from(&mut self, input: Save, selected: bool) -> Result<Memo, String> {
        self.save_dated(input, selected, None)
    }

    pub fn save_dated(
        &mut self,
        input: Save,
        selected: bool,
        reference: Option<String>,
    ) -> Result<Memo, String> {
        validate_request_id(&input.request_id)?;
        document::validate(&input.body)?;
        if input.images.len() > MAX_IMAGES_PER_SAVE {
            return Err("invalid_image".into());
        }
        let kind = match (&input.id, input.expected_revision) {
            (None, None) => "create",
            (Some(_), Some(revision)) if revision > 0 => "edit",
            _ => return Err("invalid_input".into()),
        };
        let payload_hash = save_payload_hash(&input, selected, reference.as_deref())?;
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        if let Some(receipt) = receipt(
            &transaction,
            &input.request_id,
            kind,
            input.id.as_deref(),
            &payload_hash,
        )? {
            return receipt.memo(&transaction);
        }

        if input.id.is_none()
            && input.title.trim().is_empty()
            && input.plain.trim().is_empty()
            && input.images.is_empty()
        {
            return Err("invalid_input".into());
        }

        let now = now_ms();
        let body = serde_json::to_string(&input.body).map_err(write_failed)?;
        let id = match (input.id, input.expected_revision) {
            (Some(id), Some(expected_revision)) => {
                let state = current_state(&transaction, &id, expected_revision)?;
                if state.masked {
                    return Err("masked".into());
                }
                if state.deleted_ms.is_some() {
                    return Err("invalid_input".into());
                }
                let updated = transaction
                    .execute(
                        "UPDATE notes SET rev = ?1, title = ?2, plain = ?3,
                                          body_json = ?4, updated_ms = ?5,
                                          selected = selected OR ?6,
                                          reference_day = coalesce(?7, reference_day)
                         WHERE id = ?8 AND rev = ?9",
                        params![
                            next_revision(state.rev)?,
                            input.title,
                            input.plain,
                            body,
                            now,
                            selected,
                            reference,
                            id,
                            state.rev
                        ],
                    )
                    .map_err(write_failed)?;
                check_updated(updated)?;
                id
            }
            _ => {
                let id = Uuid::new_v4().to_string();
                transaction
                    .execute(
                        "INSERT INTO notes
                             (id, rev, title, plain, body_json, created_ms, updated_ms, selected, reference_day)
                         VALUES (?1, 1, ?2, ?3, ?4, ?5, ?5, ?6, ?7)",
                        params![id, input.title, input.plain, body, now, selected, reference],
                    )
                    .map_err(write_failed)?;
                activity::recorded(&transaction, now)?;
                id
            }
        };

        let mut staged = StagedImages::new(&self.root);
        for bytes in input.images {
            let image = images::store(&self.root, &bytes)?;
            staged.images.push(image);
        }
        for image in &staged.images {
            transaction
                .execute(
                    "INSERT INTO attachments (id, note_id, relative_path, mime, bytes, sha256, created_ms)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![image.id, id, image.relative_path, image.mime, image.bytes, image.sha256, now],
                )
                .map_err(write_failed)?;
        }
        snapshot(&transaction, &id)?;
        record_request(
            &transaction,
            &input.request_id,
            kind,
            &id,
            &payload_hash,
            None,
        )?;
        let memo = load_memo(&transaction, &id, false)?;
        transaction.commit().map_err(write_failed)?;
        staged.committed = true;
        Ok(memo)
    }

    pub fn change(&mut self, input: Change) -> Result<Memo, String> {
        validate_request_id(&input.request_id)?;
        let action = Action::parse(&input.action)?;
        let payload_hash = format!(
            "{:x}",
            Sha256::digest(input.expected_revision.to_be_bytes())
        );
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(write_failed)?;
        if let Some(receipt) = receipt(
            &transaction,
            &input.request_id,
            &input.action,
            Some(&input.id),
            &payload_hash,
        )? {
            let memo = receipt.memo(&transaction)?;
            drop(transaction);
            if action == Action::Purge {
                clean_retired_images(&self.connection, &self.root, Some(&input.id))?;
            }
            return Ok(memo);
        }

        let mut state = current_state(&transaction, &input.id, input.expected_revision)?;
        let next_revision = next_revision(state.rev)?;
        let now = now_ms();
        let memo = if action == Action::Purge {
            if state.deleted_ms.is_none() {
                return Err("invalid_input".into());
            }
            transaction
                .execute(
                    "INSERT INTO retired_images (relative_path, note_id)
                     SELECT relative_path, note_id FROM attachments WHERE note_id = ?1",
                    [&input.id],
                )
                .map_err(write_failed)?;
            let deleted = transaction
                .execute(
                    "DELETE FROM notes WHERE id = ?1 AND rev = ?2",
                    params![input.id, state.rev],
                )
                .map_err(write_failed)?;
            check_updated(deleted)?;
            transaction
                .execute(
                    "UPDATE memo_requests SET payload_hash = NULL WHERE note_id = ?1",
                    [&input.id],
                )
                .map_err(write_failed)?;
            record_request(
                &transaction,
                &input.request_id,
                &input.action,
                &input.id,
                &payload_hash,
                Some((next_revision, now)),
            )?;
            purged_memo(input.id.clone(), next_revision, now)
        } else {
            let original = state;
            state.apply(action, now)?;
            if state != original {
                let changed = transaction
                    .execute(
                        "UPDATE notes SET rev = ?1, masked = ?2, pinned = ?3, archived = ?4,
                                          deleted_ms = ?5, updated_ms = ?6
                         WHERE id = ?7 AND rev = ?8",
                        params![
                            next_revision,
                            state.masked,
                            state.pinned,
                            state.archived,
                            state.deleted_ms,
                            now,
                            input.id,
                            state.rev
                        ],
                    )
                    .map_err(write_failed)?;
                check_updated(changed)?;
                if action == Action::Complete {
                    activity::complete(&transaction, &input.id, now)?;
                }
                snapshot(&transaction, &input.id)?;
            }
            record_request(
                &transaction,
                &input.request_id,
                &input.action,
                &input.id,
                &payload_hash,
                None,
            )?;
            load_memo(&transaction, &input.id, false)?
        };
        transaction.commit().map_err(write_failed)?;
        if action == Action::Purge {
            clean_retired_images(&self.connection, &self.root, Some(&input.id))?;
        }
        Ok(memo)
    }

    pub fn image(&self, note_id: &str, image_id: &str, reveal: bool) -> Result<Vec<u8>, String> {
        let (masked, relative_path, sha256): (bool, Option<String>, Option<String>) = self
            .connection
            .query_row(
                "SELECT n.masked, a.relative_path, a.sha256
                 FROM notes n LEFT JOIN attachments a ON a.note_id = n.id AND a.id = ?2
                 WHERE n.id = ?1",
                params![note_id, image_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(unavailable)?
            .ok_or_else(|| "not_found".to_owned())?;
        if masked && !reveal {
            return Err("masked".into());
        }
        let (relative_path, sha256) = relative_path
            .zip(sha256)
            .ok_or_else(|| "not_found".to_owned())?;
        images::read(&self.root, &relative_path, &sha256)
    }
}

fn read_memo(row: &Row<'_>) -> rusqlite::Result<Memo> {
    let body_json: Option<String> = row.get(9)?;
    let body = body_json
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                9,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?;
    Ok(Memo {
        id: row.get(0)?,
        rev: row.get(1)?,
        masked: row.get(2)?,
        pinned: row.get(3)?,
        archived: row.get(4)?,
        deleted_ms: row.get(5)?,
        updated_ms: row.get(6)?,
        title: row.get(7)?,
        plain: row.get(8)?,
        body,
        reference: row.get(10)?,
        attachments: Vec::new(),
    })
}

fn load_memo(connection: &Connection, id: &str, reveal: bool) -> Result<Memo, String> {
    let mut memo = connection
        .query_row(
            "SELECT id, rev, masked, pinned, archived, deleted_ms, updated_ms,
                    CASE WHEN masked = 0 OR ?2 THEN title ELSE '' END,
                    CASE WHEN masked = 0 OR ?2 THEN plain ELSE '' END,
                    CASE WHEN masked = 0 OR ?2 THEN body_json ELSE NULL END,
                    CASE WHEN masked = 0 OR ?2 THEN reference_day ELSE NULL END
             FROM notes WHERE id = ?1",
            params![id, reveal],
            read_memo,
        )
        .optional()
        .map_err(unavailable)?
        .ok_or_else(|| "not_found".to_owned())?;
    if reveal || !memo.masked {
        memo.attachments = attachments(connection, id)?;
    }
    Ok(memo)
}

fn attachments(connection: &Connection, id: &str) -> Result<Vec<Attachment>, String> {
    let mut statement = connection
        .prepare("SELECT id, mime FROM attachments WHERE note_id = ?1 ORDER BY created_ms, rowid")
        .map_err(unavailable)?;
    let rows = statement
        .query_map([id], |row| {
            Ok(Attachment {
                id: row.get(0)?,
                mime: row.get(1)?,
            })
        })
        .map_err(unavailable)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(unavailable)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Action {
    Pin,
    Unpin,
    Archive,
    Complete,
    Unarchive,
    Trash,
    Restore,
    Mask,
    Unmask,
    Purge,
}

impl Action {
    fn parse(action: &str) -> Result<Self, String> {
        match action {
            "pin" => Ok(Self::Pin),
            "unpin" => Ok(Self::Unpin),
            "archive" => Ok(Self::Archive),
            "complete" => Ok(Self::Complete),
            "unarchive" => Ok(Self::Unarchive),
            "trash" => Ok(Self::Trash),
            "restore" => Ok(Self::Restore),
            "mask" => Ok(Self::Mask),
            "unmask" => Ok(Self::Unmask),
            "purge" => Ok(Self::Purge),
            _ => Err("invalid_input".into()),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct NoteState {
    rev: i64,
    masked: bool,
    pinned: bool,
    archived: bool,
    deleted_ms: Option<i64>,
}

impl NoteState {
    fn apply(&mut self, action: Action, now: i64) -> Result<(), String> {
        match action {
            Action::Trash => {
                self.deleted_ms.get_or_insert(now);
            }
            Action::Restore => self.deleted_ms = None,
            Action::Mask => self.masked = true,
            Action::Unmask => self.masked = false,
            Action::Pin if self.deleted_ms.is_none() => self.pinned = true,
            Action::Unpin if self.deleted_ms.is_none() => self.pinned = false,
            Action::Archive if self.deleted_ms.is_none() => self.archived = true,
            Action::Complete if self.deleted_ms.is_none() && !self.archived && !self.masked => {
                self.archived = true;
            }
            Action::Unarchive if self.deleted_ms.is_none() => self.archived = false,
            _ => return Err("invalid_input".into()),
        }
        Ok(())
    }
}

fn current_state(connection: &Connection, id: &str, expected: i64) -> Result<NoteState, String> {
    let state = connection
        .query_row(
            "SELECT rev, masked, pinned, archived, deleted_ms FROM notes WHERE id = ?1",
            [id],
            |row| {
                Ok(NoteState {
                    rev: row.get(0)?,
                    masked: row.get(1)?,
                    pinned: row.get(2)?,
                    archived: row.get(3)?,
                    deleted_ms: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(unavailable)?
        .ok_or_else(|| "not_found".to_owned())?;
    if state.rev != expected {
        return Err("stale_revision".into());
    }
    Ok(state)
}

fn next_revision(rev: i64) -> Result<i64, String> {
    rev.checked_add(1).ok_or_else(|| "write_failed".into())
}

fn check_updated(changed: usize) -> Result<(), String> {
    if changed == 1 {
        Ok(())
    } else {
        Err("stale_revision".into())
    }
}

fn snapshot(connection: &Connection, id: &str) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO revisions (note_id, rev, title, plain, body_json, saved_ms)
             SELECT id, rev, title, plain, body_json, updated_ms FROM notes WHERE id = ?1",
            [id],
        )
        .map(|_| ())
        .map_err(write_failed)
}

struct Receipt {
    note_id: String,
    purged: Option<(i64, i64)>,
}

impl Receipt {
    fn memo(self, connection: &Connection) -> Result<Memo, String> {
        match self.purged {
            Some((revision, time)) => Ok(purged_memo(self.note_id, revision, time)),
            None => load_memo(connection, &self.note_id, false),
        }
    }
}

fn receipt(
    connection: &Connection,
    request_id: &str,
    kind: &str,
    note_id: Option<&str>,
    payload_hash: &str,
) -> Result<Option<Receipt>, String> {
    let row = connection
        .query_row(
            "SELECT kind, note_id, payload_hash, purged_rev, purged_ms FROM memo_requests WHERE request_id = ?1",
            [request_id],
            |row| Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<i64>>(3)?,
                row.get::<_, Option<i64>>(4)?,
            )),
        )
        .optional()
        .map_err(unavailable)?;
    let Some((recorded_kind, recorded_note, recorded_hash, purged_rev, purged_ms)) = row else {
        return Ok(None);
    };
    if recorded_kind != kind || note_id.is_some_and(|id| id != recorded_note) {
        return Err("invalid_input".into());
    }
    match recorded_hash.as_deref() {
        Some(hash) if hash == payload_hash => (),
        Some(_) => return Err("invalid_input".into()),
        None => return Err("not_found".into()),
    }
    Ok(Some(Receipt {
        note_id: recorded_note,
        purged: purged_rev.zip(purged_ms),
    }))
}

fn record_request(
    connection: &Connection,
    request_id: &str,
    kind: &str,
    note_id: &str,
    payload_hash: &str,
    purged: Option<(i64, i64)>,
) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO memo_requests (request_id, kind, note_id, payload_hash, purged_rev, purged_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![request_id, kind, note_id, payload_hash, purged.map(|(rev, _)| rev), purged.map(|(_, ms)| ms)],
        )
        .map(|_| ())
        .map_err(write_failed)
}

fn purged_memo(id: String, rev: i64, time: i64) -> Memo {
    Memo {
        id,
        rev,
        title: String::new(),
        plain: String::new(),
        body: None,
        reference: None,
        masked: false,
        pinned: false,
        archived: false,
        deleted_ms: Some(time),
        updated_ms: time,
        attachments: Vec::new(),
    }
}

fn expire_trash(connection: &mut Connection, now: i64) -> Result<(), String> {
    let cutoff = now - TRASH_RETENTION_MS;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(unavailable)?;
    transaction
        .execute(
            "INSERT INTO retired_images (relative_path, note_id)
             SELECT a.relative_path, a.note_id FROM attachments a JOIN notes n ON n.id = a.note_id
             WHERE n.deleted_ms <= ?1",
            [cutoff],
        )
        .map_err(unavailable)?;
    transaction
        .execute(
            "UPDATE memo_requests SET payload_hash = NULL
             WHERE note_id IN (SELECT id FROM notes WHERE deleted_ms <= ?1)",
            [cutoff],
        )
        .map_err(unavailable)?;
    transaction
        .execute("DELETE FROM notes WHERE deleted_ms <= ?1", [cutoff])
        .map_err(unavailable)?;
    transaction.commit().map_err(unavailable)
}

fn clean_retired_images(
    connection: &Connection,
    root: &Path,
    id: Option<&str>,
) -> Result<(), String> {
    let paths = {
        let mut statement = connection
            .prepare("SELECT relative_path FROM retired_images WHERE ?1 IS NULL OR note_id = ?1")
            .map_err(write_failed)?;
        let rows = statement
            .query_map([id], |row| row.get::<_, String>(0))
            .map_err(write_failed)?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(write_failed)?
    };
    let mut failed = false;
    for path in paths {
        if images::remove(root, &path).is_err() {
            failed = true;
            continue;
        }
        connection
            .execute(
                "DELETE FROM retired_images WHERE relative_path = ?1",
                [path],
            )
            .map_err(write_failed)?;
    }
    if failed {
        Err("write_failed".into())
    } else {
        Ok(())
    }
}

struct StagedImages<'a> {
    root: &'a Path,
    images: Vec<StoredImage>,
    committed: bool,
}

impl<'a> StagedImages<'a> {
    fn new(root: &'a Path) -> Self {
        Self {
            root,
            images: Vec::new(),
            committed: false,
        }
    }
}

impl Drop for StagedImages<'_> {
    fn drop(&mut self) {
        if !self.committed {
            for image in &self.images {
                let _ = images::remove(self.root, &image.relative_path);
            }
        }
    }
}

fn validate_request_id(id: &str) -> Result<(), String> {
    if id.trim().is_empty() {
        Err("invalid_input".into())
    } else {
        Ok(())
    }
}

fn save_payload_hash(
    input: &Save,
    selected: bool,
    reference: Option<&str>,
) -> Result<String, String> {
    let fields = (
        &input.id,
        input.expected_revision,
        &input.title,
        &input.plain,
        &input.body,
    );
    // A missing date keeps the metadata format used by earlier save receipts.
    let metadata = match reference {
        Some(reference) => serde_json::to_vec(&(fields, reference)),
        None => serde_json::to_vec(&fields),
    }
    .map_err(write_failed)?;
    let mut digest = Sha256::new();
    digest.update((metadata.len() as u64).to_be_bytes());
    digest.update(metadata);
    // Preserve fingerprints already written by V1 for ordinary saves.
    if selected {
        digest.update([1]);
    }
    for image in &input.images {
        digest.update((image.len() as u64).to_be_bytes());
        digest.update(image);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| {
            duration.as_millis().min(i64::MAX as u128) as i64
        })
}

fn unavailable(_: impl std::error::Error) -> String {
    "storage_unavailable".into()
}

fn write_failed(_: impl std::error::Error) -> String {
    "write_failed".into()
}

#[cfg(test)]
mod tests;
