mod platform;
mod shortcut;

use platform::Capture;
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[derive(Default)]
struct Desktop {
    hotkey: AtomicBool,
    capturing: AtomicBool,
    quick: Mutex<QuickSession>,
}

#[derive(Default)]
struct QuickSession {
    ready: bool,
    pending: Option<Preview>,
}

#[derive(Clone, Serialize)]
struct Preview {
    kind: &'static str,
    text: String,
}

impl From<Option<Capture>> for Preview {
    fn from(result: Option<Capture>) -> Self {
        let kind = match result {
            None => "manual",
            Some(Capture::Selected(text)) => {
                return Self {
                    kind: "selected",
                    text,
                }
            }
            Some(Capture::Empty) => "empty",
            Some(Capture::Protected) => "protected",
            Some(Capture::Unsupported) => "unsupported",
            Some(Capture::Timeout) => "timeout",
        };
        Self {
            kind,
            text: String::new(),
        }
    }
}

#[tauri::command]
fn hotkey_available(state: tauri::State<'_, Desktop>) -> bool {
    state.hotkey.load(Ordering::Acquire)
}

#[tauri::command]
fn quick_ready(window: WebviewWindow, state: tauri::State<'_, Desktop>) -> tauri::Result<()> {
    if window.label() == "quick" {
        let mut session = state.quick.lock().unwrap();
        session.ready = true;
        if let Some(preview) = session.pending.take() {
            window.app_handle().emit_to("quick", "capture", preview)?;
        }
    }
    Ok(())
}

fn dismiss(app: &AppHandle) -> tauri::Result<()> {
    if let Some(quick) = app.get_webview_window("quick") {
        if quick.is_visible()? {
            quick.hide()?;
        }
        app.state::<Desktop>().quick.lock().unwrap().pending = None;
        app.emit_to("quick", "dismiss", ())?;
    }
    Ok(())
}

#[tauri::command]
fn hide_window(window: WebviewWindow) -> tauri::Result<()> {
    if window.label() == "quick" {
        dismiss(window.app_handle())
    } else {
        window.hide()
    }
}

#[tauri::command]
fn open_main(app: AppHandle) -> tauri::Result<()> {
    dismiss(&app)?;
    if let Some(main) = app.get_webview_window("main") {
        main.unminimize()?;
        main.show()?;
        main.set_focus()?;
    }
    Ok(())
}

fn position_quick(window: &WebviewWindow) -> tauri::Result<()> {
    let point = window.cursor_position()?;
    let Some(screen) = window.monitor_from_point(point.x, point.y)? else {
        return window.center();
    };
    let area = screen.work_area();
    let scale = screen.scale_factor();
    let x = area.position.x + (area.size.width as i32 - (416.0 * scale) as i32).max(0);
    let y = area.position.y + (area.size.height as i32 - (251.0 * scale) as i32).max(0);
    window.set_position(PhysicalPosition::new(x, y))
}

fn present(app: &AppHandle, capture: Option<Capture>) -> tauri::Result<()> {
    let Some(quick) = app.get_webview_window("quick") else {
        return Ok(());
    };
    if quick.is_visible()? {
        return quick.set_focus();
    }
    let _ = position_quick(&quick);
    {
        let state = app.state::<Desktop>();
        let mut session = state.quick.lock().unwrap();
        let preview = Preview::from(capture);
        if session.ready {
            app.emit_to("quick", "capture", preview)?;
        } else {
            session.pending = Some(preview);
        }
    }
    quick.show()?;
    quick.set_focus()
}

#[tauri::command]
fn open_quick(app: AppHandle) -> tauri::Result<()> {
    present(&app, None)
}

fn install_tray(app: &AppHandle) -> tauri::Result<()> {
    let quick = MenuItem::with_id(app, "quick", "打开快记", true, None::<&str>)?;
    let main = MenuItem::with_id(app, "main", "打开主窗", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "彻底退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&quick, &main, &exit])?;
    TrayIconBuilder::new()
        .icon(app.default_window_icon().expect("bundled icon").clone())
        .tooltip("DeskPlan · 快记")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "main" => {
                let _ = open_main(app.clone());
            }
            "quick" => {
                let _ = present(app, None);
            }
            "exit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                let _ = present(tray.app_handle(), None);
            }
        })
        .build(app)?;
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .manage(Desktop::default())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            install_tray(app.handle())?;
            let registered = app
                .global_shortcut()
                .on_shortcut("Alt+Q", |app, _, event| {
                    if event.state == ShortcutState::Pressed {
                        shortcut::start(app);
                    }
                })
                .is_ok();
            app.state::<Desktop>()
                .hotkey
                .store(registered, Ordering::Release);
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                if window.label() == "quick" {
                    let _ = dismiss(window.app_handle());
                } else {
                    let _ = window.hide();
                }
            }
            WindowEvent::Focused(false) if window.label() == "quick" => {
                let _ = dismiss(window.app_handle());
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            open_main,
            open_quick,
            hide_window,
            hotkey_available,
            quick_ready
        ])
        .run(tauri::generate_context!())
        .expect("启动 DeskPlan 失败");
}

pub fn taskbar_probe() -> String {
    platform::taskbar_probe()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_selected_text_enters_the_preview() {
        for (result, kind) in [
            (Some(Capture::Empty), "empty"),
            (Some(Capture::Unsupported), "unsupported"),
            (Some(Capture::Protected), "protected"),
            (Some(Capture::Timeout), "timeout"),
            (None, "manual"),
        ] {
            let view = Preview::from(result);
            assert_eq!(view.kind, kind);
            assert!(view.text.is_empty());
        }
        let view = Preview::from(Some(Capture::Selected("周四实验".into())));
        assert_eq!(view.text, "周四实验");
    }
}
