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

    fn update(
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
