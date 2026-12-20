mod backups;
mod clock;
mod course_import;
mod exit;
mod locations;
mod memos;
mod notify;
mod platform;
mod resident;
mod schedule;
mod shortcut;
mod understanding;

use platform::Capture;
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewWindow, WindowEvent,
};

#[derive(Default)]
struct Desktop {
    hotkey: AtomicBool,
    capturing: AtomicBool,
    webview_dir: std::path::PathBuf,
    quick: Mutex<QuickSession>,
}

#[derive(Default)]
struct QuickSession {
    main_ready: bool,
    capture_id: u32,
    origins: std::collections::VecDeque<(u32, (isize, u32))>,
    pending: Option<Preview>,
    picker_started: Option<std::time::Instant>,
}

impl QuickSession {
    // A second shortcut may be declined by the editor. Associate the return
    // window with the preview the editor actually saved, without exposing HWNDs.
    fn register(&mut self, origin: Option<(isize, u32)>) -> u32 {
        self.capture_id = self.capture_id.wrapping_add(1);
        if let Some(origin) = origin {
            if self.origins.len() == 16 {
                self.origins.pop_front();
            }
            self.origins.push_back((self.capture_id, origin));
        }
        self.capture_id
    }

    fn take_origin(&mut self, id: u32) -> Option<(isize, u32)> {
        let index = self.origins.iter().position(|(token, _)| *token == id)?;
        self.origins.remove(index).map(|(_, origin)| origin)
    }

    fn picking_image(&self) -> bool {
        self.picker_started
            .is_some_and(|time| time.elapsed() < std::time::Duration::from_secs(300))
    }
}

#[tauri::command]
fn picking_image(window: WebviewWindow, state: tauri::State<'_, Desktop>, active: bool) {
    if window.label() == "quick" {
        state.quick.lock().unwrap().picker_started = active.then(std::time::Instant::now);
    }
}

#[derive(Clone, Serialize)]
struct Preview {
    #[serde(rename = "captureId")]
    capture_id: u32,
    kind: &'static str,
    text: String,
}

impl From<Option<Capture>> for Preview {
    fn from(result: Option<Capture>) -> Self {
        let kind = match result {
            None => "manual",
            Some(Capture::Selected(text)) => {
                return Self {
                    capture_id: 0,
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
            capture_id: 0,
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
    #[cfg(windows)]
    platform::chrome::repaint(windows::Win32::Foundation::HWND(window.hwnd()?.0));
    if window.label() == "quick" {
        resident::widget_ready(window.app_handle());
        window
            .app_handle()
            .emit_to("quick", "float-mode", resident::mode(window.app_handle()))?;
    } else if window.label() == "main" {
        let mut session = state.quick.lock().unwrap();
        session.main_ready = true;
        if let Some(preview) = session.pending.take() {
            window.emit_to("main", "capture", preview)?;
        }
    }
    Ok(())
}

#[cfg(windows)]
fn configure_desktop_input(window: &WebviewWindow) {
    let _ = window.with_webview(|webview| unsafe {
        let Ok(settings) = webview
            .controller()
            .CoreWebView2()
            .and_then(|core| core.Settings())
        else {
            return;
        };
        let _ = settings.SetAreDefaultContextMenusEnabled(false);
        let _ = settings.SetAreDefaultScriptDialogsEnabled(false);
    });
}

// Hide the controller and hint at lower memory use without suspending the
// event bridge needed for drafts, masked memos, exit and hotkey capture.
fn background_memory(window: &WebviewWindow, hidden: bool) {
    apply_webview_budget(window, hidden, hidden);
}

fn apply_webview_budget(window: &WebviewWindow, hidden: bool, low: bool) {
    #[cfg(windows)]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use webview_core::Interface;
        let _ = window.with_webview(move |webview| unsafe {
            // Use the WebView's UI thread and never retain the COM interface.
            // A hidden parent HWND alone need not change document.visibilityState.
            let controller = webview.controller();
            let _ = controller.SetIsVisible(!hidden);
            let Ok(core) = controller.CoreWebView2() else {
                return;
            };
            let Ok(core) = core.cast::<ICoreWebView2_19>() else {
                return;
            };
            let level = if low {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
            } else {
                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
            };
            let _ = core.SetMemoryUsageTargetLevel(level);
        });
    }
    #[cfg(not(windows))]
    let _ = (window, hidden, low);
}

fn dismiss(app: &AppHandle) -> tauri::Result<()> {
    #[cfg(all(windows, feature = "native-widget"))]
    resident::native::hide(app);
    if let Some(quick) = app.get_webview_window("quick") {
        if !resident::collapse(app) && quick.is_visible()? {
            resident::hide_widget(&quick)?;
            background_memory(&quick, true);
        }
        {
            let state = app.state::<Desktop>();
            let mut quick = state.quick.lock().unwrap();
            quick.picker_started = None;
        }
        app.emit_to("quick", "dismiss", ())?;
    }
    Ok(())
}

#[tauri::command]
fn hide_window(window: WebviewWindow) -> tauri::Result<()> {
    if window.label() == "quick" {
        dismiss(window.app_handle())
    } else {
        window.hide()?;
        resident::main_visibility(window.app_handle(), false);
        window
            .state::<Desktop>()
            .quick
            .lock()
            .unwrap()
            .origins
            .clear();
        Ok(())
    }
}

#[tauri::command]
fn open_main(app: AppHandle, memo_id: Option<String>) -> tauri::Result<()> {
    if let Some(main) = app.get_webview_window("main") {
        // Prepare the renderer before Windows starts restoring the taskbar thumbnail.
        let hidden = !main.is_visible()?;
        let minimized = main.is_minimized()?;
        if hidden || minimized {
            background_memory(&main, false);
        }
        if minimized {
            main.unminimize()?;
        }
        if hidden {
            resident::recover_main_position(&main);
            main.show()?;
        }
        resident::main_visibility(&app, true);
        dismiss(&app)?;
        if !main.is_focused()? {
            main.set_focus()?;
        }
        if let Some(id) = memo_id {
            main.emit_to("main", "open-memo", id)?;
        }
    }
    Ok(())
}

fn present(app: &AppHandle, capture: Option<Capture>) -> tauri::Result<()> {
    if resident::paused(app) {
        return Ok(());
    }
    #[cfg(windows)]
    let origin = capture.as_ref().and_then(|_| platform::chrome::origin());
    #[cfg(not(windows))]
    let origin = None;
    open_main(app.clone(), None)?;
    let state = app.state::<Desktop>();
    let mut session = state.quick.lock().unwrap();
    let mut preview = Preview::from(capture);
    preview.capture_id = session.register(origin);
    if session.main_ready {
        app.emit_to("main", "capture", preview)?;
    } else {
        session.pending = Some(preview);
    }
    Ok(())
}

#[tauri::command]
fn return_capture(window: WebviewWindow, capture_id: u32) -> tauri::Result<()> {
    if window.label() != "main" {
        return Ok(());
    }
    let origin = window
        .state::<Desktop>()
        .quick
        .lock()
        .unwrap()
        .take_origin(capture_id);
    if origin.is_some() && window.is_focused()? {
        hide_window(window)?;
        #[cfg(windows)]
        if let Some(previous) = origin {
            platform::chrome::return_to(previous);
        }
    }
    Ok(())
}

#[tauri::command]
fn open_quick(app: AppHandle) -> tauri::Result<()> {
    present(&app, None)
}

fn install_tray(app: &AppHandle) -> tauri::Result<()> {
    let main = MenuItem::with_id(app, "main", "打开主窗", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "暂停或恢复悬浮窗与快捷键", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "exit", "彻底退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&main, &pause, &exit])?;
    TrayIconBuilder::new()
        .icon(app.default_window_icon().expect("bundled icon").clone())
        .tooltip("mimo · 日程和备忘")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "main" => {
                let _ = open_main(app.clone(), None);
            }
            "pause" => {
                resident::toggle_manual(app);
            }
            "exit" => exit::request(app),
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
                let app = tray.app_handle();
                let _ = open_main(app.clone(), None);
            }
        })
        .build(app)?;
    Ok(())
}

fn resync_due(last: i64, now: i64) -> bool {
    const OFFSET: i64 = 8 * 3_600_000;
    let day = |t: i64| t.saturating_add(OFFSET).div_euclid(86_400_000);
    !(0..=6000).contains(&now.saturating_sub(last)) || day(last) != day(now)
}

fn start_worker(app: AppHandle) {
    std::thread::spawn(move || {
        let mut cycle = 0u8;
        let mut last = chrono::Utc::now().timestamp_millis();
        loop {
            resident::tick(&app);
            let now = chrono::Utc::now().timestamp_millis();
            if resync_due(last, now) {
                cycle = 0;
                let _ = app.emit("schedule-changed", ());
                let _ = app.emit("clock-changed", ());
            }
            last = now;
            if cycle == 0 {
                let foreground = ["main", "quick"].iter().any(|label| {
                    app.get_webview_window(label)
                        .is_some_and(|w| w.is_focused().unwrap_or(false))
                });
                let _ = clock::tick(&app, resident::silent(&app), foreground);
            }
            cycle = (cycle + 1) % 5;
            std::thread::sleep(std::time::Duration::from_secs(2));
        }
    });
}

pub fn run() {
    tauri::Builder::default()
        .manage(exit::ExitGuard::default())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let startup = locations::resolve(app.handle()).and_then(|paths| {
                backups::Backups::init(&paths.root, paths.portable)
                    .map(|(state, active)| (paths, state, active))
            });
            let (paths, backup, active) = match startup {
                Ok(value) => value,
                Err(message) => {
                    locations::startup_error(&message);
                    app.handle().exit(1);
                    return Ok(());
                }
            };
            app.manage(Desktop {
                webview_dir: paths.webview.clone(),
                ..Default::default()
            });
            app.manage(backup);
            app.manage(memos::MemoDb::new(Some(active)));
            app.manage(schedule::Previews::default());
            app.manage(schedule::exchange::LastBatch::default());
            app.manage(schedule::planning::Pending::default());
            app.manage(course_import::Pending::default());
            resident::init(app.handle(), Some(paths.root));
            for config in &app.config().app.windows {
                if config.label == "quick" {
                    continue;
                }
                let builder = tauri::WebviewWindowBuilder::from_config(app, config)?;
                #[cfg(all(windows, feature = "native-widget"))]
                let builder =
                    builder.initialization_script(include_str!("resident/widget-intents.js"));
                // Prevent the first legacy frame from remaining underneath
                // the transparent WebView after native decorations are removed.
                #[cfg(windows)]
                let builder = builder.visible(false);
                let built = builder.data_directory(paths.webview.clone()).build()?;
                #[cfg(windows)]
                configure_desktop_input(&built);
                #[cfg(windows)]
                if !config.decorations {
                    platform::chrome::attach(
                        windows::Win32::Foundation::HWND(built.hwnd()?.0),
                        false,
                    )?;
                }
            }
            install_tray(app.handle())?;
            resident::activate(app.handle());
            #[cfg(windows)]
            for config in &app.config().app.windows {
                if config.visible {
                    if let Some(window) = app.get_webview_window(&config.label) {
                        window.show()?;
                        if config.focus {
                            window.set_focus()?;
                        }
                    }
                }
            }
            backups::automatic(app.handle().clone());
            start_worker(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                if window.label() == "quick" {
                    let _ = dismiss(window.app_handle());
                } else {
                    if window.hide().is_ok() {
                        resident::main_visibility(window.app_handle(), false);
                        window
                            .state::<Desktop>()
                            .quick
                            .lock()
                            .unwrap()
                            .origins
                            .clear();
                    }
                }
            }
            WindowEvent::Focused(true) if window.label() == "main" => {
                // A taskbar restore can bypass open_main.
                if let Some(main) = window.app_handle().get_webview_window("main") {
                    if main.is_visible().unwrap_or(false) && !main.is_minimized().unwrap_or(true) {
                        background_memory(&main, false);
                    }
                }
            }
            WindowEvent::Moved(_) if window.label() == "quick" => {
                resident::move_event(window.app_handle())
            }
            WindowEvent::Focused(false) if window.label() == "quick" => {
                let picking = window
                    .state::<Desktop>()
                    .quick
                    .lock()
                    .unwrap()
                    .picking_image();
                if !picking && resident::dismiss_on_blur(window.app_handle()) {
                    let _ = dismiss(window.app_handle());
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            schedule::exchange::exchange_catalog,
            schedule::exchange::exchange_apply,
            schedule::exchange::exchange_undo,
            backups::write_exchange,
            backups::migration,
            backups::preferences_sync,
            backups::first_run,
            backups::backup_status,
            backups::backup_create,
            backups::backup_restore,
            course_import::course_preview,
            course_import::course_confirm,
            open_main,
            open_quick,
            hide_window,
            hotkey_available,
            quick_ready,
            resident::resident_read,
            #[cfg(all(windows, feature = "native-widget"))]
            resident::native::widget_intents,
            resident::resident_write,
            resident::float_mode,
            resident::float_layout,
            return_capture,
            resident::float_drag,
            clock::clock_read,
            clock::clock_action,
            picking_image,
            exit::request_exit,
            exit::exit_ready,
            exit::exit_result,
            exit::exit_decision,
            memos::memo_list,
            memos::memo_get,
            memos::memo_save,
            memos::memo_change,
            memos::activity_summary,
            memos::memo_image,
            understanding::interpret_preview,
            understanding::interpret_memo,
            understanding::confirm_suggestion,
            understanding::undo_suggestion,
            understanding::read_policy,
            understanding::write_policy,
            schedule::planning::plan_candidates,
            schedule::planning::plan_preview,
            schedule::planning::plan_confirm,
            schedule::schedule_day,
            schedule::schedule_preview,
            schedule::schedule_confirm,
            schedule::schedule_undo,
            schedule::schedule_note_plan,
            schedule::schedule_reorder
        ])
        .run(tauri::generate_context!())
        .expect("启动 mimo 失败");
}

pub fn taskbar_probe() -> String {
    platform::taskbar_probe()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resume_clock_correction_and_local_midnight_refresh_both_windows() {
        let midnight = 16 * 3_600_000;
        assert!(!super::resync_due(0, 6000));
        assert!(super::resync_due(0, 6001));
        assert!(super::resync_due(5000, 1000));
        assert!(super::resync_due(midnight - 1, midnight));
        assert!(!super::resync_due(midnight, midnight + 2000));
    }

    #[test]
    fn only_a_recent_open_picker_suppresses_dismiss() {
        let mut session = QuickSession::default();
        assert!(!session.picking_image());
        session.picker_started = Some(std::time::Instant::now());
        assert!(session.picking_image());
        session.picker_started =
            std::time::Instant::now().checked_sub(std::time::Duration::from_secs(301));
        assert!(!session.picking_image());
    }

    #[test]
    fn captures_return_only_to_their_own_window_once() {
        let mut session = QuickSession::default();
        let first = session.register(Some((11, 1)));
        let second = session.register(Some((22, 2)));
        let manual = session.register(None);
        assert_eq!(session.take_origin(manual), None);
        assert_eq!(session.take_origin(first), Some((11, 1)));
        assert_eq!(session.take_origin(first), None);
        assert_eq!(session.take_origin(second), Some((22, 2)));
        let stale = session.register(Some((1, 2)));
        for id in 1..=16 {
            session.register(Some((id, 3)));
        }
        assert_eq!(session.take_origin(stale), None);
    }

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
