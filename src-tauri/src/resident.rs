mod game;
mod geometry;
pub(crate) use geometry::recover_main_position;
#[cfg(windows)]
mod glass;
mod keys;
mod layer;
#[cfg(all(windows, feature = "native-widget"))]
pub(crate) mod native;
mod preferences;

use game::{Activity, Detector};
use keys::Binding;
#[cfg(not(windows))]
use preferences::Theme;
use preferences::{Patch, Preferences, Saved};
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
    #[serde(skip)]
    main_visible: bool,
    #[serde(flatten)]
    prefs: Preferences,
    mode: Mode,
    hotkey: bool,
    release_failed: bool,
    glass_unavailable: bool,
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
        if !self.main_visible && !self.paused && self.prefs.floating {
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
    main_visible: bool,
    widget: Widget,
    float_height: Option<u16>,
    layer: layer::Layer,
    root: Option<PathBuf>,
    saved: Saved,
    detector: Detector,
    binding: Binding,
    mode: Mode,
    dragging: Option<Instant>,
    dirty: bool,
    #[cfg(windows)]
    blur: Option<glass::Frost>,
    glass_unavailable: bool,
}

impl State {
    fn wants_widget(&self) -> bool {
        !self.main_visible && !self.paused() && self.saved.prefs.floating
    }

    fn needs_recovery(&self, now: Instant) -> bool {
        self.wants_widget()
            && matches!(self.widget, Widget::Loading { since, .. }
                if now.duration_since(since) >= Duration::from_secs(6))
    }

    fn dismiss_on_blur(&self) -> bool {
        // Only the transient capture editor is focus-bound. The daily widget
        // and its clock remain where the user left them, including expansion.
        self.mode == Mode::Quick && !self.saved.prefs.pinned
    }

    fn paused(&self) -> bool {
        self.saved.prefs.manual || self.detector.active == Activity::Hide
    }

    fn silent(&self) -> bool {
        self.paused() || self.detector.active == Activity::Silent
    }

    fn view(&self) -> View {
        View {
            main_visible: self.main_visible,
            prefs: self.saved.prefs.clone(),
            mode: self.mode,
            hotkey: self.binding.active.is_some(),
            release_failed: self.binding.release_failed,
            glass_unavailable: self.glass_unavailable,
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
    #[cfg(windows)]
    let visible = app
        .config()
        .app
        .windows
        .iter()
        .any(|w| w.label == "main" && w.visible);
    #[cfg(not(windows))]
    let visible = app
        .get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(true));
    with(app, |s| s.main_visible = visible);
    refresh(app, None, false);
}

pub(crate) fn main_visibility(app: &AppHandle, visible: bool) {
    with(app, |s| {
        s.main_visible = visible;
        s.layer.reset();
    });
    if !visible {
        if let Some(main) = app.get_webview_window("main") {
            crate::background_memory(&main, true);
        }
        collapse(app);
    }
}

pub(crate) fn paused(app: &AppHandle) -> bool {
    with(app, |s| s.paused())
}

pub(crate) fn silent(app: &AppHandle) -> bool {
    with(app, |s| s.silent())
}

pub(crate) fn dismiss_on_blur(app: &AppHandle) -> bool {
    app.try_state::<Resident>()
        .is_some_and(|s| s.lock().unwrap().dismiss_on_blur())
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
    // Tao's native theme refresh calls DefWindowProc directly to repaint
    // captions. The Windows WebViews already apply the chosen theme.
    #[cfg(not(windows))]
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
    glass::sync(app, current.prefs.glass, current.prefs.clarity);
    match current.overlay(old) {
        Overlay::Hide => {
            let _ = crate::dismiss(app);
        }
        Overlay::ShowCapsule => {
            collapse(app);
        }
        Overlay::Keep => {
            if let Some(window) = app.get_webview_window("quick") {
                if window.is_visible().unwrap_or(false) {
                    let _ = layer::sync(&window, false);
                }
            }
        }
    }
    let result = resident_read(app.clone());
    if old != Some(&result) {
        let _ = app.emit("resident-changed", &result);
    }
    result
}

pub(crate) fn tick(app: &AppHandle) {
    // Avoid queuing an unbounded number of callbacks when the UI thread stalls.
    use std::sync::atomic::{AtomicBool, Ordering};
    static QUEUED: AtomicBool = AtomicBool::new(false);
    if QUEUED.swap(true, Ordering::AcqRel) {
        return;
    }
    let ui = app.clone();
    let (tx, rx) = mpsc::sync_channel(1);
    let posted = app.run_on_main_thread(move || {
        let old = resident_read(ui.clone());
        let sample = game::sample(&old.prefs);
        let refresh_needed = with(&ui, |s| {
            let previous = s.detector.active;
            s.detector.update(sample);
            #[cfg(windows)]
            if s.blur.is_none() {
                return true;
            }
            previous != s.detector.active || s.binding.release_failed
        });
        // A stable foreground needs neither shortcut registration nor a new
        // preferences snapshot. Still track display changes and timed raises.
        let view = if refresh_needed {
            refresh(&ui, Some(old), false)
        } else {
            old
        };
        #[cfg(all(windows, feature = "native-widget"))]
        native::tick(&ui);
        // A page that never completes its handshake must not strand a user
        // with neither window. A late ready signal rechecks main_visible.
        if with(&ui, |s| s.needs_recovery(Instant::now())) {
            let _ = crate::open_main(ui.clone(), None);
        }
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
        if !view.paused && with(&ui, |s| s.widget == Widget::Live) {
            if let Some(window) = ui.get_webview_window("quick") {
                if window.is_visible().unwrap_or(false) {
                    if !refresh_needed {
                        let _ = layer::sync(&window, false);
                    }
                    if !moving {
                        let _ = position(&window, view.mode);
                    }
                }
            }
        }
        QUEUED.store(false, Ordering::Release);
        let _ = tx.send(());
    });
    if posted.is_err() {
        QUEUED.store(false, Ordering::Release);
    }
    let _ = rx.recv_timeout(Duration::from_secs(2));
}

fn position(window: &WebviewWindow, mode: Mode) -> Result<(), String> {
    let app = window.app_handle();
    let (anchor, height) = with(app, |s| (s.saved.anchor.clone(), s.float_height));
    let saved = geometry::position(window, anchor, mode, height)?;
    with(app, |s| s.saved.anchor = Some(saved));
    Ok(())
}

// The WebView can report ready before the builder's owner-thread callback.
// A second close while loading must not create a second renderer. Recheck
// visibility and do-not-disturb at delivery, not only at the original click.
#[derive(Default, PartialEq, Debug, Clone, Copy)]
enum Widget {
    #[default]
    Absent,
    Loading {
        attached: bool,
        ready: bool,
        since: Instant,
    },
    Live,
}

impl Widget {
    fn signal(&mut self, native: bool) -> bool {
        if let Self::Loading {
            attached, ready, ..
        } = self
        {
            if native {
                *attached = true;
            } else {
                *ready = true;
            }
            if *attached && *ready {
                *self = Self::Live;
                return true;
            }
        }
        false
    }
}

fn create_widget(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == "quick")
        .expect("bundled desktop window");
    tauri::WebviewWindowBuilder::from_config(app, config)?
        .visible(false)
        .data_directory(app.state::<crate::Desktop>().webview_dir.clone())
        .build()
}

fn launch_widget(app: AppHandle) {
    // WebView2 creation from a synchronous IPC handler can deadlock. Build
    // off-thread, then subclass and position the HWND on its owning thread.
    std::thread::spawn(move || {
        let result = create_widget(&app);
        let ui = app.clone();
        let _ = app.run_on_main_thread(move || {
            let Ok(window) = result else {
                with(&ui, |s| s.widget = Widget::Absent);
                if with(&ui, |s| s.wants_widget()) {
                    let _ = crate::open_main(ui, None);
                }
                return;
            };
            #[cfg(windows)]
            {
                crate::configure_desktop_input(&window);
                if let Ok(handle) = window.hwnd() {
                    let _ = crate::platform::chrome::attach(
                        windows::Win32::Foundation::HWND(handle.0),
                        true,
                    );
                }
                let prefs = with(&ui, |s| {
                    s.blur = None;
                    s.saved.prefs.clone()
                });
                glass::sync(&ui, prefs.glass, prefs.clarity);
            }
            finish_widget(&ui, true);
        });
    });
}

pub(crate) fn widget_ready(app: &AppHandle) {
    finish_widget(app, false);
}

fn finish_widget(app: &AppHandle, native: bool) {
    if !with(app, |s| s.widget.signal(native)) {
        return;
    }
    if with(app, |s| s.wants_widget()) {
        if set_mode(app, Mode::Capsule).is_err() {
            let _ = crate::open_main(app.clone(), None);
        }
    } else if let Some(window) = app.get_webview_window("quick") {
        crate::background_memory(&window, true);
    }
}

pub(crate) fn hide_widget(window: &WebviewWindow) -> tauri::Result<()> {
    layer::hide(window)
}

pub(crate) fn collapse(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<Resident>() else {
        return false;
    };
    let mut s = state.lock().unwrap();
    if s.wants_widget() {
        #[cfg(all(windows, feature = "native-widget"))]
        if !native::fallback() {
            drop(s);
            native::show(app);
            return true;
        }
        match s.widget {
            Widget::Absent => {
                s.widget = Widget::Loading {
                    attached: false,
                    ready: false,
                    since: Instant::now(),
                };
                drop(s);
                launch_widget(app.clone());
                return true;
            }
            Widget::Loading { .. } => return true,
            Widget::Live => {
                drop(s);
                return set_mode(app, Mode::Capsule).is_ok();
            }
        }
    }
    drop(s);
    with(app, |s| s.layer.reset());
    notify_mode(app, Mode::Capsule);
    false
}

fn notify_mode(app: &AppHandle, mode: Mode) {
    let changed = with(app, |s| std::mem::replace(&mut s.mode, mode) != mode);
    if changed {
        let _ = app.emit_to("quick", "float-mode", mode);
        let _ = app.emit("resident-changed", resident_read(app.clone()));
    }
}

fn set_mode(app: &AppHandle, mode: Mode) -> Result<(), String> {
    if paused(app) {
        return Err("resident_paused".into());
    }
    let window = app
        .get_webview_window("quick")
        .ok_or("window_unavailable")?;
    with(app, |s| {
        s.dragging = None;
        s.layer.applied = None;
    });
    position(&window, mode)?;
    let was_compact = with(app, |s| matches!(s.mode, Mode::Capsule | Mode::Next));
    notify_mode(app, mode);
    let hidden = !window.is_visible().unwrap_or(false);
    let compact = matches!(mode, Mode::Capsule | Mode::Next);
    if hidden || was_compact != compact {
        crate::apply_webview_budget(&window, false, compact);
    }
    layer::sync(&window, mode != Mode::Quick && hidden)
}

#[tauri::command]
pub(crate) fn float_layout(
    window: WebviewWindow,
    height: u16,
    course_start: Option<i64>,
) -> Result<(), String> {
    if window.label() != "quick" {
        return Err("window_unavailable".into());
    }
    let app = window.app_handle();
    let (mode, moving) = with(app, |s| {
        s.float_height = Some(height.clamp(74, 500));
        s.layer.course_start = course_start;
        (s.mode, s.dragging.is_some())
    });
    if !moving && matches!(mode, Mode::Capsule | Mode::Next) && window.is_visible().unwrap_or(false)
    {
        position(&window, mode)?;
        layer::sync(&window, false)?;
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
    fn creation_handles_both_callback_orders_and_late_cancellation() {
        for native_first in [true, false] {
            let mut s = State {
                widget: Widget::Loading {
                    attached: false,
                    ready: false,
                    since: Instant::now(),
                },
                ..Default::default()
            };
            assert!(s.wants_widget());
            assert!(!s.widget.signal(native_first));
            assert!(!s.widget.signal(native_first));
            let later = Instant::now() + Duration::from_secs(7);
            assert!(s.needs_recovery(later));
            s.saved.prefs.manual = true;
            assert!(!s.needs_recovery(later));
            s.saved.prefs.manual = false;
            s.main_visible = true;
            assert!(!s.needs_recovery(later));
            assert!(s.widget.signal(!native_first));
            assert!(!s.wants_widget());
            assert!(!s.widget.signal(native_first));
            s.main_visible = false;
            s.detector.update(Activity::Hide);
            assert!(!s.wants_widget());
            s.detector.update(Activity::Normal);
            s.detector.update(Activity::Normal);
            assert!(s.wants_widget());
            s.saved.prefs.floating = false;
            assert!(!s.wants_widget());
        }
    }

    #[test]
    fn desktop_click_only_dismisses_unpinned_capture() {
        let mut state = State::default();
        for pinned in [true, false] {
            state.saved.prefs.pinned = pinned;
            for mode in [Mode::Capsule, Mode::Next, Mode::Wide] {
                state.mode = mode;
                assert!(!state.dismiss_on_blur());
            }
            state.mode = Mode::Quick;
            assert_eq!(state.dismiss_on_blur(), !pinned);
        }
    }

    #[test]
    fn startup_and_unpausing_do_not_duplicate_the_main_window() {
        let mut state = State {
            main_visible: true,
            ..Default::default()
        };
        assert_eq!(state.view().overlay(None), Overlay::Keep);
        state.saved.prefs.manual = true;
        let paused = state.view();
        state.saved.prefs.manual = false;
        assert_eq!(state.view().overlay(Some(&paused)), Overlay::Keep);
        state.main_visible = false;
        assert_eq!(state.view().overlay(None), Overlay::ShowCapsule);
    }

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
