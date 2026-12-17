use base64::{engine::general_purpose::STANDARD, Engine};
use deskplan_storage::{Change, Memo, Save, Store};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::{Emitter, Manager, State, WebviewWindow};

#[derive(Clone)]
pub(crate) struct MemoDb {
    root: Option<PathBuf>,
    store: Arc<Mutex<Option<Store>>>,
    pub(crate) analyst: Arc<crate::understanding::Analyst>,
}

impl MemoDb {
    pub(crate) fn new(root: Option<PathBuf>) -> Self {
        Self {
            root,
            store: Arc::default(),
            analyst: Arc::default(),
        }
    }

    // Serialize writes and retry an unavailable data directory on the next command.
    pub(crate) fn with<T>(
        &self,
        call: impl FnOnce(&mut Store) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut guard = self.store.lock().map_err(|_| "storage_unavailable")?;
        if guard.is_none() {
            let root = self.root.as_deref().ok_or("storage_unavailable")?;
            *guard = Some(Store::open(root)?);
        }
        call(guard.as_mut().ok_or("storage_unavailable")?)
    }

    pub(crate) fn with_pins<T, R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
        call: impl FnOnce(&mut Store) -> Result<T, String>,
    ) -> Result<T, String> {
        let (value, pins) = self.with(|store| {
            let cursor = store.pin_cursor();
            let value = call(store)?;
            let pins = cursor.map(|n| store.new_pins(n)).unwrap_or_default();
            Ok((value, pins))
        })?;
        if !pins.is_empty() {
            let _ = app.emit_to("main", "pins-earned", pins);
        }
        Ok(value)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WriteInput {
    #[serde(default)]
    selected: bool,
    reference: Option<String>,
    request_id: String,
    id: Option<String>,
    expected_revision: Option<i64>,
    title: String,
    plain: String,
    body: serde_json::Value,
    images: Vec<String>,
}

impl TryFrom<WriteInput> for Save {
    type Error = String;

    fn try_from(input: WriteInput) -> Result<Self, Self::Error> {
        const MAX_BYTES: usize = 8 * 1024 * 1024;
        if input.images.len() > 4
            || input
                .images
                .iter()
                .any(|v| v.len() > MAX_BYTES.div_ceil(3) * 4)
        {
            return Err("invalid_image".into());
        }
        let images = input
            .images
            .into_iter()
            .map(|data| STANDARD.decode(data).map_err(|_| "invalid_image"))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self {
            request_id: input.request_id,
            id: input.id,
            expected_revision: input.expected_revision,
            title: input.title,
            plain: input.plain,
            body: input.body,
            images,
        })
    }
}

#[derive(Clone, Serialize)]
struct Changed<'a> {
    id: &'a str,
    rev: i64,
    masked: bool,
    source: &'a str,
}

pub(crate) fn notify<R: tauri::Runtime>(window: &WebviewWindow<R>, memo: &Memo) {
    // Never broadcast note contents, including during changes to masking.
    let _ = window.app_handle().emit(
        "memo-changed",
        Changed {
            id: &memo.id,
            rev: memo.rev,
            masked: memo.masked,
            source: window.label(),
        },
    );
}

fn active_quick<R: tauri::Runtime>(window: &WebviewWindow<R>) -> bool {
    window.label() == "quick"
        && window.is_visible().unwrap_or(false)
        && window.is_focused().unwrap_or(false)
}

#[tauri::command]
pub(crate) async fn memo_list(
    db: State<'_, MemoDb>,
    scope: String,
    query: String,
) -> Result<Vec<Memo>, String> {
    db.with(|store| store.list(&scope, &query))
}

#[tauri::command]
pub(crate) async fn memo_get<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
    id: String,
    reveal: bool,
) -> Result<Memo, String> {
    let allowed = reveal && active_quick(&window);
    let memo = db.with(|store| store.get(&id, allowed))?;
    if allowed && !active_quick(&window) {
        return Err("masked".into());
    }
    Ok(memo)
}

#[tauri::command]
pub(crate) async fn memo_save<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
    input: WriteInput,
) -> Result<Memo, String> {
    let selected = input.selected;
    let reference = input.reference.clone();
    if let Some(day) = &reference {
        if day.is_empty() {
            return Err("invalid_input".into());
        }
        crate::understanding::reference(day, 0)?;
    }
    let input = Save::try_from(input)?;
    let memo = if input.id.is_none() {
        db.with_pins(window.app_handle(), |store| {
            store.save_dated(input, selected, reference)
        })?
    } else {
        db.with(|store| store.save_dated(input, selected, reference))?
    };
    db.analyst.invalidate(&memo.id);
    notify(&window, &memo);
    Ok(memo)
}

#[tauri::command]
pub(crate) async fn activity_summary<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
) -> Result<deskplan_storage::activity::Activity, String> {
    if window.label() != "main" {
        return Err("main_only".into());
    }
    db.with(Store::activity)
}

#[tauri::command]
pub(crate) async fn memo_change<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
    input: Change,
) -> Result<Memo, String> {
    if matches!(input.action.as_str(), "mask" | "unmask") && !active_quick(&window) {
        return Err("quick_inactive".into());
    }
    let memo = if input.action == "complete" {
        db.with_pins(window.app_handle(), |store| store.change(input))?
    } else {
        db.with(|store| store.change(input))?
    };
    db.analyst.invalidate(&memo.id);
    notify(&window, &memo);
    Ok(memo)
}

#[tauri::command]
pub(crate) async fn memo_image<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    db: State<'_, MemoDb>,
    note_id: String,
    image_id: String,
    reveal: bool,
) -> Result<String, String> {
    let allowed = reveal && active_quick(&window);
    let data = db.with(|store| store.image(&note_id, &image_id, allowed))?;
    let encoded = STANDARD.encode(data);
    if allowed && !active_quick(&window) {
        return Err("masked".into());
    }
    Ok(encoded)
}

#[cfg(test)]
mod ipc_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_malformed_or_excess_images_before_opening_db() {
        for images in [vec!["not base64"], vec!["AA=="; 5]] {
            let input: WriteInput = serde_json::from_value(serde_json::json!({
                "requestId":"test", "title":"", "plain":"去图书馆", "body":{}, "images":images
            }))
            .unwrap();
            assert_eq!(
                Save::try_from(input).err().as_deref(),
                Some("invalid_image")
            );
        }
    }

    #[test]
    fn change_event_is_content_free() {
        let event = Changed {
            id: "test",
            rev: 2,
            masked: true,
            source: "quick",
        };
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            serde_json::json!({
                "id":"test", "rev":2, "masked":true, "source":"quick"
            })
        );
    }
}
