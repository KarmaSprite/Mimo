use super::{preferences::FloatLayer, with, Mode, Preferences};
use std::time::{Duration, Instant};
use tauri::{Manager, WebviewWindow};

const PULSE: Duration = Duration::from_secs(5);

#[derive(Default)]
pub(super) struct Layer {
    pub(super) course_start: Option<i64>,
    pub(super) applied: Option<bool>,
    last_shown: Option<i64>,
    raised: Option<Instant>,
}

impl Layer {
    pub(super) fn reset(&mut self) {
        self.applied = None;
        self.raised = None;
    }

    pub(super) fn update(
        &mut self,
        prefs: &Preferences,
        allow: bool,
        now_ms: i64,
        now: Instant,
    ) -> (bool, bool) {
        if prefs.float_layer != FloatLayer::Smart || !allow {
            self.raised = None;
            return (prefs.float_layer == FloatLayer::Always, false);
        }
        let due = self.course_start.is_some_and(|start| {
            start > now_ms && start - now_ms <= i64::from(prefs.rise_minutes) * 60_000
        });
        if due && self.course_start != self.last_shown {
            self.last_shown = self.course_start;
            self.raised = Some(now);
            return (true, !prefs.hold_after_rise);
        }
        if !prefs.hold_after_rise
            && self
                .raised
                .is_some_and(|start| now.duration_since(start) >= PULSE)
        {
            self.raised = None;
        }
        (self.raised.is_some(), false)
    }
}

pub(super) fn sync(window: &WebviewWindow, show: bool) -> Result<(), String> {
    let app = window.app_handle();
    let (top, timer, changed) = with(app, |s| {
        let (top, timer) = match s.mode {
            Mode::Quick | Mode::Wide => (true, false),
            Mode::Capsule | Mode::Next => {
                let allow = !s.main_visible && !s.silent() && s.saved.prefs.floating;
                s.layer.update(
                    &s.saved.prefs,
                    allow,
                    chrono::Utc::now().timestamp_millis(),
                    Instant::now(),
                )
            }
        };
        (top, timer, s.layer.applied != Some(top))
    });
    if show || changed {
        apply(window, top, show)?;
        with(app, |s| s.layer.applied = Some(top));
    }
    #[cfg(windows)]
    if !top {
        keep_above_shell(window);
    }
    if timer {
        // Re-evaluate the current mode when the pulse expires. A stale timer
        // must never demote a subsequently opened capture or clock dialog.
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(PULSE);
            let ui = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(window) = ui.get_webview_window("quick") {
                    if window.is_visible().unwrap_or(false) {
                        let _ = sync(&window, false);
                    }
                }
            });
        });
    }
    Ok(())
}

#[cfg(windows)]
fn keep_above_shell(window: &WebviewWindow) {
    if let Ok(handle) = window.hwnd() {
        keep_hwnd_above_shell(windows::Win32::Foundation::HWND(handle.0));
    }
}

#[cfg(windows)]
pub(super) fn keep_hwnd_above_shell(hwnd: windows::Win32::Foundation::HWND) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetShellWindow, GetWindow, GetWindowLongW,
        SetWindowPos, GWL_EXSTYLE, GW_HWNDNEXT, GW_HWNDPREV, HWND_NOTOPMOST, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, WS_EX_TOPMOST,
    };
    // Explorer can place its desktop above HWND_BOTTOM. Only correct this
    // when the desktop itself is active, and keep all ordinary apps above us.
    unsafe {
        let desktop = GetForegroundWindow();
        if desktop.0.is_null() {
            return;
        }
        if desktop != GetShellWindow() {
            let mut class = [0; 64];
            let len = GetClassNameW(desktop, &mut class).max(0) as usize;
            if !matches!(
                String::from_utf16_lossy(&class[..len]).as_str(),
                "Progman" | "WorkerW"
            ) {
                return;
            }
        }
        let mut cursor = desktop;
        // Bound the walk even if Explorer recreates a window during the check.
        for _ in 0..32 {
            let Ok(below) = GetWindow(cursor, GW_HWNDNEXT) else {
                return;
            };
            if below == hwnd {
                let after = GetWindow(desktop, GW_HWNDPREV)
                    .ok()
                    .filter(|w| GetWindowLongW(*w, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0 == 0)
                    .unwrap_or(HWND_NOTOPMOST);
                if GetForegroundWindow() == desktop {
                    let _ = SetWindowPos(
                        hwnd,
                        Some(after),
                        0,
                        0,
                        0,
                        0,
                        SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER,
                    );
                }
                return;
            }
            cursor = below;
        }
    }
}

// The widget is shown with SWP_SHOWWINDOW to avoid activation. Tao's
// cached VISIBLE flag can still be false, making window.hide() a no-op.
// Use the same native path in both directions.
#[cfg(windows)]
pub(super) fn hide(window: &WebviewWindow) -> tauri::Result<()> {
    use windows::Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{ShowWindow, SW_HIDE},
    };
    let handle = window.hwnd()?;
    // SAFETY: this is the live widget HWND. The result is its prior visibility.
    unsafe {
        let _ = ShowWindow(HWND(handle.0), SW_HIDE);
    }
    Ok(())
}

#[cfg(not(windows))]
pub(super) fn hide(window: &WebviewWindow) -> tauri::Result<()> {
    window.hide()
}

#[cfg(windows)]
fn apply(window: &WebviewWindow, top: bool, show: bool) -> Result<(), String> {
    use windows::Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{
            SetWindowPos, HWND_BOTTOM, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER,
            SWP_NOSIZE, SWP_SHOWWINDOW,
        },
    };
    let hwnd = window.hwnd().map_err(|_| "window_unavailable")?;
    let mut flags = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER;
    if show {
        flags |= SWP_SHOWWINDOW;
    }
    let order = if top { HWND_TOPMOST } else { HWND_BOTTOM };
    // SAFETY: use only our own top-level HWND. Do not activate the webview or
    // move the foreground app. HWND_BOTTOM also removes the topmost style.
    unsafe { SetWindowPos(HWND(hwnd.0), Some(order), 0, 0, 0, 0, flags) }
        .map_err(|_| "show_failed".into())
}

#[cfg(not(windows))]
fn apply(window: &WebviewWindow, top: bool, show: bool) -> Result<(), String> {
    window.set_always_on_top(top).map_err(|_| "show_failed")?;
    if show {
        window.show().map_err(|_| "show_failed")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smart_pulses_once_per_start_and_drops_after_five_seconds() {
        let prefs = Preferences::default();
        let mut layer = Layer {
            course_start: Some(610_000),
            ..Default::default()
        };
        let now = Instant::now();
        assert_eq!(layer.update(&prefs, true, 9_999, now), (false, false));
        assert_eq!(layer.update(&prefs, true, 10_000, now), (true, true));
        assert_eq!(
            layer.update(&prefs, true, 14_000, now + Duration::from_secs(4)),
            (true, false)
        );
        assert_eq!(
            layer.update(&prefs, true, 15_000, now + PULSE),
            (false, false)
        );
        layer.reset();
        assert_eq!(
            layer.update(&prefs, true, 20_000, now + PULSE),
            (false, false)
        );
        layer.course_start = Some(620_000);
        assert_eq!(
            layer.update(&prefs, true, 20_000, now + PULSE),
            (true, true)
        );
    }

    #[test]
    fn silent_modes_suppress_smart_and_desktop_never_rises() {
        let mut prefs = Preferences {
            hold_after_rise: true,
            ..Default::default()
        };
        let mut layer = Layer {
            course_start: Some(10_000),
            ..Default::default()
        };
        let now = Instant::now();
        assert_eq!(layer.update(&prefs, false, 1, now), (false, false));
        assert_eq!(layer.update(&prefs, true, 2, now), (true, false));
        assert_eq!(
            layer.update(&prefs, true, 12_000, now + PULSE),
            (true, false)
        );
        assert_eq!(
            layer.update(&prefs, false, 12_000, now + PULSE),
            (false, false)
        );
        assert_eq!(
            layer.update(&prefs, true, 12_000, now + PULSE),
            (false, false)
        );
        prefs.float_layer = FloatLayer::Always;
        assert_eq!(layer.update(&prefs, true, 1, now), (true, false));
        prefs.float_layer = FloatLayer::Desktop;
        assert_eq!(layer.update(&prefs, true, 1, now), (false, false));
    }
}
