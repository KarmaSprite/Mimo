//! Verified, local, plaintext snapshots. The caller switches the active store
//! only after restore succeeds, with its own rollback copy of the current store.
mod database;
mod files;

use crate::{
    images,
    migrations::{DATABASE, VERSION},
    Store,
};
use files::{directory, write_error, Staging};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::{fs, io::Read, path::Path};
use uuid::Uuid;

const MANIFEST: &str = "manifest.json";
const FORMAT: &str = "mimo-snapshot-v1";
const INVALID: &str = "snapshot_invalid";
const VERSION_ERROR: &str = "snapshot_version";
const PATH: &str = "snapshot_path";
const WRITE: &str = "write_failed";
const LIMIT: &str = "snapshot_limit";
const SPACE: &str = "snapshot_space";
const MAX_IMAGES: usize = 10_000;
const MAX_IMAGE: u64 = 8 * 1024 * 1024;
const MAX_DATABASE: u64 = 1024 * 1024 * 1024;
const MAX_TOTAL: u64 = 8 * MAX_DATABASE;
const MAX_MANIFEST: u64 = 4 * 1024 * 1024;
const KEEP: usize = 7;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub id: String,
    pub created_ms: i64,
    pub size_bytes: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    format: String,
    id: String,
    created_ms: i64,
    database_version: i64,
    database: Entry,
    attachments: Vec<Entry>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    path: String,
    size_bytes: u64,
    sha256: String,
}

fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|v| v.to_string() == id)
}

fn valid_attachment(path: &str) -> bool {
    path.strip_prefix("attachments/")
        .and_then(|name| name.split_once('.'))
        .is_some_and(|(id, ext)| valid_id(id) && matches!(ext, "png" | "jpg" | "gif" | "webp"))
}

impl Entry {
    fn check(&self, max: u64) -> Result<(), String> {
        if self.size_bytes > max {
            return Err(LIMIT.into());
        }
        if self.size_bytes == 0
            || self.sha256.len() != 64
            || !self
                .sha256
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err(INVALID.into());
        }
        Ok(())
    }

    fn image(&self, root: &Path, decode: bool) -> Result<Vec<u8>, String> {
        let handle = files::input(&root.join(&self.path), MAX_IMAGE)?;
        let bytes = images::read(root, &self.path, &self.sha256).map_err(|_| INVALID)?;
        drop(handle);
        if bytes.len() as u64 != self.size_bytes {
            return Err(INVALID.into());
        }
        if decode {
            let (ext, _) = images::validate_image(&bytes).map_err(|_| INVALID)?;
            if !self.path.ends_with(ext) {
                return Err(INVALID.into());
            }
        }
        Ok(bytes)
    }
}

impl Manifest {
    fn check(&self, id: &str) -> Result<Snapshot, String> {
        if self.format != FORMAT || self.database_version != VERSION {
            return Err(VERSION_ERROR.into());
        }
        if self.id != id || self.created_ms < 0 {
            return Err(INVALID.into());
        }
        if self.database.path != DATABASE {
            return Err(PATH.into());
        }
        if self.attachments.len() > MAX_IMAGES {
            return Err(LIMIT.into());
        }
        self.database.check(MAX_DATABASE)?;
        let mut total = self.database.size_bytes;
        let mut previous = "";
        for image in &self.attachments {
            if !valid_attachment(&image.path) || previous >= image.path.as_str() {
                return Err(PATH.into());
            }
            image.check(MAX_IMAGE)?;
            previous = &image.path;
            total += image.size_bytes;
            if total > MAX_TOTAL {
                return Err(LIMIT.into());
            }
        }
        Ok(Snapshot {
            id: id.into(),
            created_ms: self.created_ms,
            size_bytes: total,
        })
    }

    fn load(root: &Path, id: &str) -> Result<Self, String> {
        let mut bytes = Vec::new();
        files::input(&root.join(MANIFEST), MAX_MANIFEST)?
            .take(MAX_MANIFEST + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| INVALID)?;
        if bytes.len() as u64 > MAX_MANIFEST {
            return Err(LIMIT.into());
        }
        let manifest: Self = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        manifest.check(id)?;
        // The three mandatory entries are opened by name. Reject any
        // additional sidecars, unlisted images or nested directories.
        let images = directory(&root.join("attachments"), false)?;
        for (dir, count) in [(root, 3), (&images, manifest.attachments.len())] {
            let actual = fs::read_dir(dir)
                .map_err(|_| INVALID)?
                .take(count + 1)
                .count();
            if actual != count {
                return Err(INVALID.into());
            }
        }
        Ok(manifest)
    }

    fn verify(&self, root: &Path, restore_to: Option<&Path>, decode: bool) -> Result<(), String> {
        let target = restore_to.map(|dir| dir.join(DATABASE));
        let (size, hash) = files::digest(&root.join(DATABASE), target.as_deref(), MAX_DATABASE)?;
        if size != self.database.size_bytes || hash != self.database.sha256 {
            return Err(INVALID.into());
        }
        let db = database::open(
            &restore_to.unwrap_or(root).join(DATABASE),
            restore_to.is_some(),
        )?;
        if database::attachments(&db)? != self.attachments {
            return Err(INVALID.into());
        }
        for image in &self.attachments {
            let bytes = image.image(root, decode)?;
            if let Some(target) = restore_to {
                files::put(&target.join(&image.path), &bytes)?;
            }
        }
        if let Some(target) = restore_to {
            database::reset_permissions(&db)?;
            drop(db);
            // Check the actual written files after fsync and the sanitized
            // database before allowing any live-store maintenance to run.
            database::open(&target.join(DATABASE), false)?;
            for image in &self.attachments {
                image.image(target, false)?;
            }
            Store::open(target)?;
        }
        Ok(())
    }
}

impl Store {
    /// An otherwise empty installation contains schema defaults and consent
    /// settings only. Even a single archived or trashed memo is worth saving.
    pub fn has_data(&self) -> Result<bool, String> {
        self.connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM notes) OR EXISTS(SELECT 1 FROM schedule_entries)
             OR EXISTS(SELECT 1 FROM course_instances) OR EXISTS(SELECT 1 FROM focus_sessions)
             OR EXISTS(SELECT 1 FROM clock_reminders) OR EXISTS(SELECT 1 FROM activity_pins)
             OR EXISTS(SELECT 1 FROM activity_checkoffs)",
                [],
                |r| r.get(0),
            )
            .map_err(crate::unavailable)
    }

    pub fn snapshot(&self, vault: &Path, now: i64) -> Result<Snapshot, String> {
        self.snapshot_preserving(vault, now, None)
    }

    /// Pin the source of a pending restore during rollback-copy rotation.
    /// A crash before switching the active pointer must leave it retryable.
    pub fn snapshot_preserving(
        &self,
        vault: &Path,
        now: i64,
        pending: Option<&str>,
    ) -> Result<Snapshot, String> {
        let source = directory(&self.root, false)?;
        let vault = directory(vault, true)?;
        let id = Uuid::new_v4().to_string();
        let stage = Staging::create(vault.join(format!(".{id}.part")))?;

        // A distinct SQLite writer reservation protects attachment references
        // from another process, including under WAL. The backup API itself must
        // read from a connection with no write transaction.
        let lock = Connection::open_with_flags(
            source.join(DATABASE),
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
        .map_err(crate::unavailable)?;
        lock.execute_batch("BEGIN IMMEDIATE")
            .map_err(crate::unavailable)?;
        let estimated: u64 = self
            .connection
            .query_row(
                "SELECT page_count*page_size+coalesce((SELECT sum(bytes) FROM attachments),0)
             FROM pragma_page_count(), pragma_page_size()",
                [],
                |r| r.get(0),
            )
            .map_err(crate::unavailable)?;
        if estimated > MAX_TOTAL {
            return Err(LIMIT.into());
        }
        if estimated > files::free_space(&vault)? {
            return Err(SPACE.into());
        }
        let database = database::copy(&self.connection, &stage.0)?;
        let attachments = database::attachments(&database::open(&stage.0.join(DATABASE), false)?)?;
        let manifest = Manifest {
            format: FORMAT.into(),
            id: id.clone(),
            created_ms: now,
            database_version: VERSION,
            database,
            attachments,
        };
        let summary = manifest.check(&id)?;
        for image in &manifest.attachments {
            files::put(&stage.0.join(&image.path), &image.image(&source, false)?)?;
        }
        drop(lock);

        let json = serde_json::to_vec(&manifest).map_err(|_| WRITE)?;
        files::put(&stage.0.join(MANIFEST), &json)?;
        Manifest::load(&stage.0, &id)?.verify(&stage.0, None, true)?;

        // Never count incomplete or damaged folders towards the seven verified
        // copies. Keep this successful backup even if the wall clock moved back.
        let mut previous = list(&vault)?;
        if let Some(id) = pending {
            let index = previous
                .iter()
                .position(|item| item.id == id)
                .ok_or(INVALID)?;
            previous[..=index].rotate_right(1);
        }
        fs::rename(&stage.0, vault.join(&id)).map_err(write_error)?;
        stage.keep();
        for old in previous.into_iter().skip(KEEP - 1) {
            let retired = vault.join(format!(".{}.retired", Uuid::new_v4()));
            if fs::rename(vault.join(old.id), &retired).is_ok() {
                drop(Staging(retired));
            }
        }
        Ok(summary)
    }
}

pub fn list(vault: &Path) -> Result<Vec<Snapshot>, String> {
    if !vault.try_exists().map_err(crate::unavailable)? {
        return Ok(Vec::new());
    }
    let root = directory(vault, false)?;
    let mut verified = Vec::new();
    for item in fs::read_dir(&root).map_err(crate::unavailable)? {
        let item = item.map_err(crate::unavailable)?;
        let Some(id) = item
            .file_name()
            .to_str()
            .filter(|id| valid_id(id))
            .map(str::to_owned)
        else {
            continue;
        };
        let Ok(folder) = directory(&item.path(), false) else {
            continue;
        };
        let Ok(manifest) = Manifest::load(&folder, &id) else {
            continue;
        };
        if manifest.verify(&folder, None, false).is_ok() {
            verified.push(manifest.check(&id)?);
        }
    }
    verified.sort_by(|a, b| {
        b.created_ms
            .cmp(&a.created_ms)
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(verified)
}

/// Never opens or replaces the user's live directory. The destination must
/// not exist, and the caller owns the final switch after a rollback snapshot.
pub fn restore(vault: &Path, id: &str, destination: &Path) -> Result<(), String> {
    restore_with_space(vault, id, destination, files::free_space)
}

fn restore_with_space(
    vault: &Path,
    id: &str,
    destination: &Path,
    available: impl FnOnce(&Path) -> Result<u64, String>,
) -> Result<(), String> {
    if !valid_id(id) {
        return Err(PATH.into());
    }
    let vault = directory(vault, false)?;
    let source = directory(&vault.join(id), false)?;
    let manifest = Manifest::load(&source, id)?;
    let parent = directory(destination.parent().ok_or(PATH)?, false)?;
    if parent.starts_with(&vault) {
        return Err(PATH.into());
    }
    let destination = parent.join(destination.file_name().ok_or(PATH)?);
    if fs::symlink_metadata(&destination).is_ok() {
        return Err(PATH.into());
    }
    let summary = manifest.check(id)?;
    if summary.size_bytes > available(&parent)? {
        return Err(SPACE.into());
    }
    let stage = Staging::create(destination)?;
    manifest.verify(&source, Some(&stage.0), true)?;
    stage.keep();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn m54_full_destination_keeps_original_and_verified_backup() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(&root.path().join("live")).unwrap();
        let vault = root.path().join("vault");
        let backup = store.snapshot(&vault, 1).unwrap();
        let output = root.path().join("new");
        assert_eq!(
            restore_with_space(&vault, &backup.id, &output, |_| Ok(backup.size_bytes - 1)),
            Err(SPACE.into())
        );
        assert!(!output.exists());
        assert_eq!(list(&vault).unwrap(), [backup]);
        assert!(!store.has_data().unwrap());
    }
}
