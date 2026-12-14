mod game;
mod geometry;
mod keys;
mod preferences;

use game::{Activity, Detector};
use keys::Binding;
use preferences::{Patch, Preferences, Saved, Theme};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{atomic::Ordering, mpsc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    #[default]
    Capsule,
    Next,
    Wide,
    Quick,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct View {
    #[serde(flatten)]
    prefs: Preferences,
    mode: Mode,
    hotkey: bool,
    release_failed: bool,
    paused: bool,
    fullscreen: bool,
    silent: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum Overlay {
    Keep,
    Hide,
    ShowCapsule,
}

impl View {
    fn overlay(&self, previous: Option<&View>) -> Overlay {
        if previous.is_some_and(|old| {
            old.paused == self.paused && old.prefs.floating == self.prefs.floating
        }) {
            return Overlay::Keep;
        }
        if !self.paused && self.prefs.floating {
            return Overlay::ShowCapsule;
        }
        if previous.is_some_and(|old| !old.paused) {
            return Overlay::Hide;
        }
        Overlay::Keep
    }
}

type Resident = Mutex<State>;

#[derive(Default)]
struct State {
    root: Option<PathBuf>,
    saved: Saved,
    detector: Detector,
    binding: Binding,
    mode: Mode,
    dragging: Option<Instant>,
    dirty: bool,
    #[cfg(windows)]
    blur: Option<bool>,
    #[cfg(windows)]
    outline: Option<(i32, i32, i32)>,
}

impl State {
    fn paused(&self) -> bool {
        self.saved.prefs.manual || self.detector.active == Activity::Hide
    }

    fn silent(&self) -> bool {
        self.paused() || self.detector.active == Activity::Silent
    }

    fn view(&self) -> View {
        View {
            prefs: self.saved.prefs.clone(),
            mode: self.mode,
            hotkey: self.binding.active.is_some(),
            release_failed: self.binding.release_failed,
            paused: self.paused(),
            fullscreen: self.detector.active != Activity::Normal,
            silent: self.silent(),
        }
    }
}

// Only hold the state lock for snapshots and local updates. Window calls may
// dispatch Moved/Focused and shortcut registration waits on the UI thread.
fn with<T>(app: &AppHandle, f: impl FnOnce(&mut State) -> T) -> T {
    f(&mut app.state::<Resident>().lock().unwrap())
}

pub(crate) fn init(app: &AppHandle, root: Option<PathBuf>) {
    let saved = Saved::load(root.as_deref()).unwrap_or_default();
    let mut state = State {
        root,
        saved,
        ..Default::default()
    };
    state.detector.update(game::sample(&state.saved.prefs));
    app.manage(Mutex::new(state));
}

pub(crate) fn activate(app: &AppHandle) {
    refresh(app, None, false);
}

pub(crate) fn paused(app: &AppHandle) -> bool {
    with(app, |s| s.paused())
}

pub(crate) fn silent(app: &AppHandle) -> bool {
    with(app, |s| s.silent())
}

pub(crate) fn pinned(app: &AppHandle) -> bool {
    app.try_state::<Resident>()
        .is_some_and(|s| s.lock().unwrap().saved.prefs.pinned)
}

pub(crate) fn mode(app: &AppHandle) -> String {
    match with(app, |s| s.mode) {
        Mode::Capsule => "capsule",
        Mode::Next => "next",
        Mode::Wide => "wide",
        Mode::Quick => "quick",
    }
    .into()
}

#[tauri::command]
pub(crate) fn resident_read(app: AppHandle) -> View {
    with(&app, |s| s.view())
}

#[tauri::command]
pub(crate) fn resident_write(app: AppHandle, patch: Patch) -> Result<View, String> {
    let retry = patch.shortcut.is_some();
    let old = resident_read(app.clone());
    let prefs = old.prefs.update(patch)?;
    let sample = game::sample(&prefs);
    with(&app, |s| {
        let updated = Saved {
            prefs,
            anchor: s.saved.anchor.clone(),
        };
        updated.save(s.root.as_deref())?;
        s.saved = updated;
        s.dirty = false;
        if sample != Activity::Normal {
            s.detector.update(sample);
        }
        Ok::<(), String>(())
    })?;
    Ok(refresh(&app, Some(old), retry))
}

pub(crate) fn toggle_manual(app: &AppHandle) {
    let mut patch = Patch::default();
    patch.manual = Some(!with(app, |s| s.saved.prefs.manual));
    let _ = resident_write(app.clone(), patch);
}

fn refresh(app: &AppHandle, previous: Option<View>, retry: bool) -> View {
    let (current, mut binding) = with(app, |s| (s.view(), s.binding.clone()));
    binding.apply(app, &current.prefs.shortcut, current.paused, retry);
    app.state::<crate::Desktop>()
        .hotkey
        .store(binding.active.is_some(), Ordering::Release);
    with(app, |s| s.binding = binding);
    let old = previous.as_ref();
    if old.is_none_or(|view| view.prefs.theme != current.prefs.theme) {
        let theme = match current.prefs.theme {
            Theme::Dark => Some(tauri::Theme::Dark),
            Theme::Light => Some(tauri::Theme::Light),
            Theme::System => None,
        };
        for label in ["main", "quick"] {
            if let Some(window) = app.get_webview_window(label) {
                let _ = window.set_theme(theme);
            }
        }
    }
    #[cfg(windows)]
    sync_glass(app, current.prefs.glass);
    match current.overlay(old) {
        Overlay::Hide => {
            let _ = crate::dismiss(app);
        }
        Overlay::ShowCapsule => {
            let _ = set_mode(app, Mode::Capsule);
        }
        Overlay::Keep => {}
    }
    let result = resident_read(app.clone());
    if old != Some(&result) {
        let _ = app.emit("resident-changed", &result);
    }
    result
}

#[cfg(windows)]
fn sync_glass(app: &AppHandle, enabled: bool) {
    use tauri::window::{Color, Effect, EffectsBuilder};
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND, DWMWCP_ROUND,
    };
    if with(app, |s| s.blur == Some(enabled)) {
        return;
    }
    for label in ["main", "quick"] {
        let Some(window) = app.get_webview_window(label) else {
            return;
        };
        // Desktop Acrylic can turn solid on deactivation. Blur lets the WebView
        // supply the only tint and keeps its opacity adjustable without resetting the native effect.
        let effects = enabled.then(|| {
            EffectsBuilder::new()
                .effect(Effect::Blur)
                .color(Color(0, 0, 0, 0))
                .build()
        });
        if window.set_effects(effects).is_err() {
            return;
        }
        if let Ok(handle) = window.hwnd() {
            // The floating window already has its own DPI-aware region.
            // Older DWM versions simply ignore these Windows 11 attributes.
            let corners = if label == "main" {
                DWMWCP_ROUND
            } else {
                DWMWCP_DONOTROUND
            };
            let handle = windows::Win32::Foundation::HWND(handle.0);
            let border = DWMWA_COLOR_NONE;
            // SAFETY: both attributes take a single DWORD, copied synchronously.
            unsafe {
                let _ = DwmSetWindowAttribute(
                    handle,
                    DWMWA_BORDER_COLOR,
                    std::ptr::from_ref(&border).cast(),
                    std::mem::size_of_val(&border) as u32,
                );
                let _ = DwmSetWindowAttribute(
                    handle,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    std::ptr::from_ref(&corners).cast(),
                    std::mem::size_of_val(&corners) as u32,
                );
            }
        }
    }
    with(app, |s| s.blur = Some(enabled));
}

pub(crate) fn tick(app: &AppHandle) {
    let ui = app.clone();
    let (tx, rx) = mpsc::sync_channel(1);
    let _ = app.run_on_main_thread(move || {
        let old = resident_read(ui.clone());
        let sample = game::sample(&old.prefs);
        with(&ui, |s| s.detector.update(sample));
        let view = refresh(&ui, Some(old), false);
        let moving = with(&ui, |s| {
            if s.dragging
                .is_some_and(|t| t.elapsed() < Duration::from_millis(500))
            {
                return true;
            }
            s.dragging = None;
            if s.dirty && s.saved.save(s.root.as_deref()).is_ok() {
                s.dirty = false;
            }
            false
        });
        if !moving && !view.paused {
            if let Some(window) = ui.get_webview_window("quick") {
                if window.is_visible().unwrap_or(false) {
                    let _ = position(&window, view.mode);
                }
            }
        }
        let _ = tx.send(());
    });
    let _ = rx.recv_timeout(Duration::from_secs(2));
}

fn position(window: &WebviewWindow, mode: Mode) -> Result<(), String> {
    let app = window.app_handle();
    let anchor = with(app, |s| s.saved.anchor.clone());
    let saved = geometry::position(window, anchor, mode)?;
    with(app, |s| s.saved.anchor = Some(saved));
    Ok(())
}

pub(crate) fn collapse(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<Resident>() else {
        return false;
    };
    let show = {
        let s = state.lock().unwrap();
        !s.paused() && s.saved.prefs.floating
    };
    if show {
        return set_mode(app, Mode::Capsule).is_ok();
    }
    false
}

fn set_mode(app: &AppHandle, mode: Mode) -> Result<(), String> {
    if paused(app) {
        return Err("resident_paused".into());
    }
    let window = app
        .get_webview_window("quick")
        .ok_or("window_unavailable")?;
    with(app, |s| s.dragging = None);
    position(&window, mode)?;
    let changed = with(app, |s| std::mem::replace(&mut s.mode, mode) != mode);
    if changed {
        let _ = window.emit_to("quick", "float-mode", mode);
        let _ = app.emit("resident-changed", resident_read(app.clone()));
    }
    // The quick window starts with focus=false. Explicit capture is the only
    // path that requests foreground focus, after its preview is delivered.
    if mode != Mode::Quick && !window.is_visible().unwrap_or(false) {
        window.show().map_err(|_| "show_failed")?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn float_mode(app: AppHandle, mode: String) -> Result<(), String> {
    let mode = match mode.as_str() {
        "capsule" => Mode::Capsule,
        "next" => Mode::Next,
        "wide" => Mode::Wide,
        "quick" => Mode::Quick,
        _ => return Err("invalid_float_mode".into()),
    };
    set_mode(&app, mode)
}

#[tauri::command]
pub(crate) fn float_drag(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "quick" || paused(window.app_handle()) {
        return Err("drag_unavailable".into());
    }
    with(window.app_handle(), |s| s.dragging = Some(Instant::now()));
    window
        .start_dragging()
        .map_err(|_| "drag_unavailable".into())
}

pub(crate) fn move_event(app: &AppHandle) {
    let Some(state) = app.try_state::<Resident>() else {
        return;
    };
    if state.lock().unwrap().dragging.is_none() {
        return;
    }
    if let Some(anchor) = app
        .get_webview_window("quick")
        .and_then(|window| geometry::capture(&window))
    {
        with(app, |s| {
            s.dragging = Some(Instant::now());
            s.saved.anchor = Some(anchor);
            s.dirty = true;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_and_automatic_pause_keep_the_original_floating_preference() {
        for enabled in [true, false] {
            let mut state = State::default();
            state.saved.prefs.floating = enabled;
            let before = state.view();
            state.detector.update(Activity::Hide);
            let hidden = state.view();
            assert_eq!(hidden.overlay(Some(&before)), Overlay::Hide);
            assert!(state.paused() && state.silent());
            state.saved.prefs.manual = true;
            state.detector.update(Activity::Normal);
            state.detector.update(Activity::Normal);
            assert!(state.paused());
            assert_eq!(state.view().overlay(Some(&hidden)), Overlay::Keep);
            state.saved.prefs.manual = false;
            assert!(!state.paused());
            assert_eq!(
                state.view().overlay(Some(&hidden)),
                if enabled {
                    Overlay::ShowCapsule
                } else {
                    Overlay::Keep
                }
            );
            assert_eq!(state.view().prefs.floating, enabled);
            state.detector.update(Activity::Silent);
            assert!(!state.paused() && state.silent());
        }
    }
}
