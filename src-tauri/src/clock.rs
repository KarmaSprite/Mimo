//! Tauri commands share one store with the tray worker. No labels cross the
//! event bus or the OS notification boundary, including while a note is open.
use crate::memos::MemoDb;
use chrono::Utc;
use deskplan_storage::clock::{ClockAction, ClockView};
use tauri::{AppHandle, Emitter, Manager, State};

#[tauri::command]
pub(crate) async fn clock_read(db: State<'_, MemoDb>) -> Result<ClockView, String> {
    db.with(|store| store.clock_read(Utc::now().timestamp_millis()))
}

#[tauri::command]
pub(crate) async fn clock_action<R: tauri::Runtime>(
    db: State<'_, MemoDb>,
    app: AppHandle<R>,
    input: ClockAction,
) -> Result<ClockView, String> {
    let view = db.with_pins(&app, |store| {
        store.clock_action(input, Utc::now().timestamp_millis())
    })?;
    let _ = app.emit("clock-changed", ());
    Ok(view)
}

pub(crate) fn tick(app: &AppHandle, silent: bool, foreground: bool) -> Result<(), String> {
    let db = app.state::<MemoDb>();
    let tick = |store: &mut deskplan_storage::Store| {
        store.clock_tick(Utc::now().timestamp_millis(), silent, foreground, |count| {
            crate::notify::deliver(app, count)
        })
    };
    let changed = if silent {
        db.with(tick)?
    } else {
        db.with_pins(app, tick)?
    };
    if changed {
        let _ = app.emit("clock-changed", ());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use tauri::{
        ipc::{CallbackFn, InvokeBody},
        test::{
            get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY,
        },
        webview::InvokeRequest,
        Listener, WebviewWindow, WebviewWindowBuilder,
    };

    fn invoke(
        window: &WebviewWindow<MockRuntime>,
        command: &str,
        args: Value,
    ) -> Result<Value, Value> {
        get_ipc_response(
            window,
            InvokeRequest {
                cmd: command.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "http://tauri.localhost".parse().unwrap(),
                body: InvokeBody::Json(args),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
        )
        .map(|response| response.deserialize::<Value>().unwrap())
    }

    #[test]
    fn shared_clock_ipc_announces_success_without_broadcasting_contents() {
        let dir = tempfile::tempdir().unwrap();
        let app = mock_builder()
            .manage(MemoDb::new(Some(dir.path().to_path_buf())))
            .invoke_handler(tauri::generate_handler![clock_read, clock_action])
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = |label: &str| {
            WebviewWindowBuilder::new(&app, label, Default::default())
                .build()
                .unwrap()
        };
        let main = window("main");
        let quick = window("quick");
        let (sender, events) = std::sync::mpsc::channel();
        app.listen("clock-changed", move |event| {
            sender.send(event.payload().to_owned()).unwrap()
        });

        let start = invoke(
            &main,
            "clock_action",
            json!({"input":{"action":"start","minutes":2}}),
        )
        .unwrap();
        assert_eq!(start["focus"]["remainingMs"], 120_000);
        assert_eq!(start["focus"]["running"], true);
        let paused = invoke(&quick, "clock_action", json!({"input":{"action":"pause"}})).unwrap();
        assert_eq!(paused["focus"]["running"], false);
        assert_eq!(invoke(&main, "clock_read", json!({})).unwrap(), paused);
        assert!(invoke(
            &main,
            "clock_action",
            json!({"input":{"action":"extend","minutes":0}})
        )
        .is_err());
        assert_eq!(events.try_iter().collect::<Vec<_>>(), ["null", "null"]);
    }
}
