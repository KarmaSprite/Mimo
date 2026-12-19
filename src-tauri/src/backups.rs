use crate::{
    locations::{check_chain, plain_file},
    memos::MemoDb,
};
use deskplan_storage::{
    snapshots::{self, Snapshot},
    Store,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use uuid::Uuid;

const STATE: &str = "restore-state.json";
const DB: &str = "deskplan.sqlite3";
const DAMAGED: &str =
    "无法确认当前数据目录。请保留 data 文件夹并检查 restore-state.json 与数据库。";
const BUSY: &str = "mimo 已在使用这个数据目录。请从托盘打开，或彻底退出后再重试。";
const DAY: i64 = 86_400_000;
fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

#[derive(Default, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Pointer {
    active: Option<String>,
    pending: Option<String>,
}

fn valid(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|v| v.to_string() == id)
}

impl Pointer {
    fn read(root: &Path) -> Result<Self, String> {
        let file = root.join(STATE);
        if !plain_file(&file).map_err(|_| DAMAGED)? {
            return Ok(Self::default());
        }
        if file.metadata().map_err(|_| DAMAGED)?.len() > 512 {
            return Err(DAMAGED.into());
        }
        let pointer: Pointer =
            serde_json::from_slice(&fs::read(&file).map_err(|_| DAMAGED)?).map_err(|_| DAMAGED)?;
        if pointer
            .active
            .iter()
            .chain(&pointer.pending)
            .any(|id| !valid(id))
        {
            return Err(DAMAGED.into());
        }
        Ok(pointer)
    }

    // One durable record commits the new directory and consumes the pending request together.
    fn persist(&self, root: &Path) -> Result<(), String> {
        let file = root.join(STATE);
        plain_file(&file).map_err(|_| "snapshot_path")?;
        let temp = root.join(format!(".restore-{}.tmp", Uuid::new_v4()));
        let mut handle = File::create_new(&temp).map_err(|_| "write_failed")?;
        let bytes = serde_json::to_vec(self).map_err(|_| "write_failed")?;
        handle
            .write_all(&bytes)
            .and_then(|()| handle.sync_all())
            .map_err(|_| "write_failed")?;
        drop(handle);
        fs::rename(temp, file).map_err(|_| "write_failed".into())
    }

    fn current(&self, root: &Path) -> Result<PathBuf, String> {
        let path = match &self.active {
            Some(id) => root.join(format!("restored-{id}")),
            None => root.to_owned(),
        };
        check_chain(&path).map_err(|_| DAMAGED)?;
        if !plain_file(&path.join(DB)).map_err(|_| DAMAGED)? && self.active.is_some() {
            return Err(DAMAGED.into());
        }
        Ok(path)
    }
}

struct Session {
    pointer: Pointer,
    outcome: Option<String>,
    last: Option<i64>,
    daily_error: Option<String>,
}

pub(crate) struct Backups {
    root: PathBuf,
    vault: PathBuf,
    _instance: File,
    first: bool,
    portable: bool,
    session: Mutex<Session>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    portable: bool,
    profile: Option<String>,
    items: Vec<Snapshot>,
    pending: Option<String>,
    outcome: Option<String>,
    daily_error: Option<String>,
}

impl Backups {
    pub(crate) fn init(root: &Path, portable: bool) -> Result<(Self, PathBuf), String> {
        let lock = root.join("mimo.lock");
        plain_file(&lock).map_err(|_| DAMAGED)?;
        let instance = File::options()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(lock)
            .map_err(|_| DAMAGED)?;
        instance.try_lock().map_err(|_| BUSY)?;
        let vault = root.join("backups");
        let mut pointer = Pointer::read(root)?;
        let mut current = pointer.current(root)?;
        let mut outcome = None;
        if let Some(id) = pointer.pending.take() {
            // Stage before rotating so even the oldest retained copy can be selected.
            let candidate = Uuid::new_v4().to_string();
            let next = root.join(format!("restored-{candidate}"));
            let prepare = || -> Result<(), String> {
                snapshots::restore(&vault, &id, &next)?;
                drop(Store::open(&next)?);
                if plain_file(&current.join(DB)).map_err(|_| "snapshot_path")? {
                    Store::open(&current)?.snapshot(&vault, now())?;
                }
                Ok(())
            };
            match prepare() {
                Ok(()) => {
                    pointer.active = Some(candidate);
                    current = next;
                    outcome = Some("restored".into());
                }
                Err(error) => outcome = Some(error),
            }
            pointer
                .persist(root)
                .map_err(|_| "恢复未能提交，原数据仍保留。请检查写入权限和磁盘空间后重试。")?;
        }
        let first = !plain_file(&current.join(DB)).map_err(|_| DAMAGED)?;
        let session = Session {
            pointer,
            outcome,
            last: None,
            daily_error: None,
        };
        Ok((
            Self {
                root: root.into(),
                vault,
                _instance: instance,
                first,
                portable,
                session: Mutex::new(session),
            },
            current,
        ))
    }

    fn schedule(&self, id: Option<String>) -> Result<(), String> {
        let mut session = self.session.lock().map_err(|_| "storage_unavailable")?;
        if let Some(id) = &id {
            if !valid(id)
                || !snapshots::list(&self.vault)?
                    .iter()
                    .any(|item| &item.id == id)
            {
                return Err("snapshot_invalid".into());
            }
        }
        let next = Pointer {
            active: session.pointer.active.clone(),
            pending: id,
        };
        next.persist(&self.root)?;
        session.pointer = next;
        session.outcome = None;
        Ok(())
    }

    fn create(&self, db: &MemoDb, at: i64, auto: bool) -> Result<(), String> {
        let mut session = self.session.lock().map_err(|_| "storage_unavailable")?;
        if session.pointer.pending.is_some() {
            return if auto {
                Ok(())
            } else {
                Err("restore_pending".into())
            };
        }
        let mut create = || -> Result<(), String> {
            if auto {
                let last = match session.last {
                    Some(ms) => Some(ms),
                    None => snapshots::list(&self.vault)?
                        .iter()
                        .map(|s| s.created_ms)
                        .filter(|t| *t <= at)
                        .max(),
                };
                session.last = last;
                if last.is_some_and(|ms| (0..DAY).contains(&at.saturating_sub(ms))) {
                    return Ok(());
                }
            }
            db.with(|store| {
                if auto && !store.has_data()? {
                    return Ok(());
                }
                session.last = Some(store.snapshot(&self.vault, at)?.created_ms);
                Ok(())
            })
        };
        let result = create();
        session.daily_error = result.as_ref().err().cloned();
        result
    }

    fn report(&self) -> Result<Report, String> {
        let session = self.session.lock().map_err(|_| "storage_unavailable")?;
        Ok(Report {
            portable: self.portable,
            profile: if self.portable {
                None
            } else {
                self.root
                    .parent()
                    .and_then(Path::file_name)
                    .and_then(|name| name.to_str())
                    .map(str::to_owned)
            },
            items: snapshots::list(&self.vault)?,
            pending: session.pointer.pending.clone(),
            outcome: session.outcome.clone(),
            daily_error: session.daily_error.clone(),
        })
    }
}

pub(crate) fn automatic(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(60));
        let _ = app
            .state::<Backups>()
            .create(&app.state::<MemoDb>(), now(), true);
        std::thread::sleep(std::time::Duration::from_secs(240));
    });
}

#[tauri::command]
pub(crate) fn first_run(backups: State<'_, Backups>) -> bool {
    backups.first
}

async fn apply(
    window: WebviewWindow,
    change: impl FnOnce(&Backups, &MemoDb) -> Result<(), String> + Send + 'static,
) -> Result<Report, String> {
    if window.label() != "main" {
        return Err("wrong_window".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = window.state::<Backups>();
        change(&state, &window.state::<MemoDb>())?;
        state.report()
    })
    .await
    .map_err(|_| "storage_unavailable")?
}

#[tauri::command]
pub(crate) async fn backup_status(window: WebviewWindow) -> Result<Report, String> {
    apply(window, |_, _| Ok(())).await
}

#[tauri::command]
pub(crate) async fn backup_create(window: WebviewWindow) -> Result<Report, String> {
    apply(window, |state, db| state.create(db, now(), false)).await
}

#[tauri::command]
pub(crate) async fn backup_restore(
    window: WebviewWindow,
    id: Option<String>,
) -> Result<Report, String> {
    apply(window, move |state, _| state.schedule(id)).await
}

#[tauri::command]
pub(crate) fn write_exchange(
    window: WebviewWindow,
    backups: State<'_, Backups>,
    content: String,
) -> Result<String, String> {
    if window.label() != "main" || content.len() > 4_000_000 {
        return Err("invalid_input".into());
    }
    let folder = backups.root.join("exports");
    check_chain(&backups.root).map_err(|_| "snapshot_path")?;
    if !folder.exists() {
        fs::create_dir(&folder).map_err(|_| "write_failed")?;
    }
    check_chain(&folder).map_err(|_| "snapshot_path")?;
    let path = folder.join(format!("Mimo-{}.mimo.json", now()));
    let mut file = File::create_new(&path).map_err(|_| "write_failed")?;
    file.write_all(content.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|_| "write_failed")?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub(crate) fn preferences_sync(
    window: WebviewWindow,
    backups: State<'_, Backups>,
    db: State<'_, MemoDb>,
    payload: Option<String>,
) -> Result<Option<String>, String> {
    if window.label() != "main" {
        return Err("wrong_window".into());
    }
    if let Some(text) = payload {
        db.with(|s| s.set_local_preferences(&text))?;
        return Ok(None);
    }
    let restored = backups
        .session
        .lock()
        .map_err(|_| "unavailable")?
        .outcome
        .as_deref()
        == Some("restored");
    if restored {
        db.with(|s| s.local_preferences())
    } else {
        Ok(None)
    }
}

fn source_vault(path: &str) -> Result<PathBuf, String> {
    let folder = PathBuf::from(path.trim().trim_matches('"'));
    if !folder.is_absolute() || folder.to_string_lossy().starts_with(r"\\") {
        return Err("snapshot_path".into());
    }
    check_chain(&folder).map_err(|_| "snapshot_path")?;
    let vault = if folder.ends_with("backups") {
        folder
    } else if folder.ends_with("data") {
        folder.join("backups")
    } else {
        folder.join("data").join("backups")
    };
    check_chain(&vault).map_err(|_| "snapshot_path")?;
    Ok(vault)
}

fn migrate(backups: &Backups, path: &str, id: Option<String>) -> Result<Vec<Snapshot>, String> {
    let vault = source_vault(path)?;
    let list = snapshots::list(&vault)?;
    if let Some(id) = id {
        if backups
            .session
            .lock()
            .map_err(|_| "unavailable")?
            .pointer
            .pending
            .is_some()
        {
            return Err("restore_pending".into());
        }
        if !list.iter().any(|s| s.id == id) {
            return Err("snapshot_invalid".into());
        }
        let stage = backups.root.join(format!(".migration-{}", Uuid::new_v4()));
        snapshots::restore(&vault, &id, &stage)?;
        let result = Store::open(&stage).and_then(|s| s.snapshot(&backups.vault, now()));
        // Only retire our own generated staging directory, never a supplied path.
        if stage.parent() == Some(backups.root.as_path()) && check_chain(&stage).is_ok() {
            let _ = fs::remove_dir_all(&stage);
        }
        backups.schedule(Some(result?.id))?;
    }
    Ok(list)
}

#[tauri::command]
pub(crate) async fn migration(
    window: WebviewWindow,
    path: String,
    id: Option<String>,
) -> Result<Vec<Snapshot>, String> {
    if window.label() != "main" {
        return Err("wrong_window".into());
    }
    tauri::async_runtime::spawn_blocking(move || migrate(&window.state::<Backups>(), &path, id))
        .await
        .map_err(|_| "unavailable")?
}

#[cfg(test)]
mod tests {
    #[test]
    fn migration_keeps_source_and_current_copy() {
        let old = tempdir().unwrap();
        let new = tempdir().unwrap();
        let from = old.path().join("data");
        let mut original = Store::open(&from).unwrap();
        original.set_local_preferences("teaching-week").unwrap();
        original.save(Save{request_id:Uuid::new_v4().to_string(),id:None,expected_revision:None,title:String::new(),plain:"原库".into(),body:serde_json::json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"原库"}]}]}),images:vec![]}).unwrap();
        let item = original.snapshot(&from.join("backups"), now()).unwrap();
        let (b, root) = Backups::init(new.path(), true).unwrap();
        let db = MemoDb::new(Some(root));
        save(&db, "当前库");
        let path = old.path().to_str().unwrap();
        assert_eq!(migrate(&b, path, None).unwrap().len(), 1);
        migrate(&b, path, Some(item.id)).unwrap();
        assert_eq!(db.with(|s| s.agenda_notes()).unwrap()[0].plain, "当前库");
        drop((db, b));
        let (b, root) = Backups::init(new.path(), true).unwrap();
        let restored = Store::open(&root).unwrap();
        assert_eq!(
            restored.local_preferences().unwrap().as_deref(),
            Some("teaching-week")
        );
        assert_eq!(restored.agenda_notes().unwrap()[0].plain, "原库");
        assert_eq!(original.agenda_notes().unwrap()[0].plain, "原库");
        assert_eq!(b.report().unwrap().items.len(), 2);
    }

    use super::*;
    use deskplan_storage::Save;
    use tempfile::tempdir;

    fn save(db: &MemoDb, body: &str) -> String {
        db.with(|s| s.save(Save{request_id:Uuid::new_v4().to_string(),id:None,expected_revision:None,title:String::new(),plain:body.into(),body:serde_json::json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":body}]}]}),images: vec![]})).unwrap().id
    }

    #[test]
    fn automatic_skips_empty_and_throttles_across_restarts() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let (a, active) = Backups::init(root, true).unwrap();
        assert!(a.first && Backups::init(root, true).is_err());
        let db = MemoDb::new(Some(active));
        let t = now();
        a.create(&db, t, true).unwrap();
        assert!(a.report().unwrap().items.is_empty());
        save(&db, "离线备忘");
        a.create(&db, t, true).unwrap();
        drop((db, a));
        let (b, active) = Backups::init(root, true).unwrap();
        assert!(!b.first);
        let db = MemoDb::new(Some(active));
        b.create(&db, t + DAY - 1, true).unwrap();
        assert_eq!(b.report().unwrap().items.len(), 1);
        b.create(&db, t + DAY, true).unwrap();
        assert_eq!(b.report().unwrap().items.len(), 2);
    }

    #[test]
    fn restart_consumes_once_and_saves_the_last_edit_first() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let (a, active) = Backups::init(root, true).unwrap();
        let db = MemoDb::new(Some(active));
        let first = save(&db, "一");
        a.create(&db, now(), false).unwrap();
        let id = a.report().unwrap().items.remove(0).id;
        a.schedule(Some(id.clone())).unwrap();
        a.schedule(None).unwrap();
        assert!(a.report().unwrap().pending.is_none());
        a.schedule(Some(id)).unwrap();
        assert!(a.create(&db, now(), false).is_err());
        let extra = save(&db, "二");
        drop((a, db));
        let (b, current) = Backups::init(root, true).unwrap();
        assert_ne!(current, root);
        assert_eq!(b.report().unwrap().items.len(), 2);
        let store = Store::open(&current).unwrap();
        assert_eq!(store.get(&first, false).unwrap().plain, "一");
        assert!(store.get(&extra, false).is_err());
        assert_eq!(
            Store::open(root).unwrap().get(&extra, false).unwrap().plain,
            "二"
        );
        drop((b, store));
        let (c, again) = Backups::init(root, true).unwrap();
        assert_eq!(again, current);
        assert!(c.report().unwrap().pending.is_none());
    }

    #[test]
    fn lost_snapshot_and_invalid_pointer_never_replace_data() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let (a, active) = Backups::init(root, false).unwrap();
        let db = MemoDb::new(Some(active));
        let original = save(&db, "保留");
        a.create(&db, now(), false).unwrap();
        let id = a.report().unwrap().items.remove(0).id;
        assert!(a.schedule(Some("../".into())).is_err());
        a.schedule(Some(id.clone())).unwrap();
        fs::rename(a.vault.join(id), root.join("lost")).unwrap();
        drop((a, db));
        let (b, current) = Backups::init(root, false).unwrap();
        assert_eq!(current, root);
        assert!(b.report().unwrap().outcome.is_some());
        drop(b);
        fs::write(root.join(STATE), br#"{"active":"../other","pending":null}"#).unwrap();
        assert!(Backups::init(root, false).is_err());
        assert_eq!(
            Store::open(root)
                .unwrap()
                .get(&original, false)
                .unwrap()
                .plain,
            "保留"
        );
    }
}
