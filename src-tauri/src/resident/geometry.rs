use super::Mode;
use serde::{Deserialize, Serialize};
use tauri::{Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

// Keep offsets from the nearer pair of edges in logical pixels. Expanding,
// clamping on a smaller monitor and automatic DPI changes never rewrite them.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub(super) struct Anchor {
    monitor: String,
    right: bool,
    bottom: bool,
    x: f64,
    y: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

fn area(monitor: &Monitor) -> Rect {
    let a = monitor.work_area();
    Rect {
        x: a.position.x,
        y: a.position.y,
        w: a.size.width as i32,
        h: a.size.height as i32,
    }
}

fn bounds(window: &WebviewWindow) -> tauri::Result<Rect> {
    let p = window.outer_position()?;
    let s = window.outer_size()?;
    Ok(Rect {
        x: p.x,
        y: p.y,
        w: s.width as i32,
        h: s.height as i32,
    })
}

fn name(monitor: &Monitor) -> String {
    monitor
        .name()
        .cloned()
        .unwrap_or_else(|| format!("{:?}", monitor.position()))
}

impl Anchor {
    fn from_rect(monitor: String, work: Rect, rect: Rect, scale: f64) -> Self {
        let left = rect.x - work.x;
        let right = work.w - rect.w - left;
        let top = rect.y - work.y;
        let bottom = work.h - rect.h - top;
        Self {
            monitor,
            right: right <= left,
            bottom: bottom <= top,
            x: left.min(right).max(0) as f64 / scale,
            y: top.min(bottom).max(0) as f64 / scale,
        }
    }

    fn place(&self, work: Rect, scale: f64, mode: Mode, height: Option<u16>) -> Rect {
        let (width, height) = match mode {
            Mode::Capsule | Mode::Next => (320., f64::from(height.unwrap_or(128).clamp(74, 500))),
            Mode::Wide => (440., 470.),
            Mode::Quick => (440., 470.),
        };
        let pixels = |dip: f64| (dip * scale).round() as i32;
        let w = pixels(width).min(work.w);
        let h = pixels(height).min(work.h);
        let dx = pixels(self.x).clamp(0, work.w - w);
        let dy = pixels(self.y).clamp(0, work.h - h);
        Rect {
            x: work.x + if self.right { work.w - w - dx } else { dx },
            y: work.y + if self.bottom { work.h - h - dy } else { dy },
            w,
            h,
        }
    }
}

pub(super) fn capture(window: &WebviewWindow) -> Option<Anchor> {
    let monitor = window.current_monitor().ok()??;
    Some(Anchor::from_rect(
        name(&monitor),
        area(&monitor),
        bounds(window).ok()?,
        monitor.scale_factor(),
    ))
}

pub(super) fn position(
    window: &WebviewWindow,
    anchor: Option<Anchor>,
    mode: Mode,
    height: Option<u16>,
) -> Result<Anchor, String> {
    let preferred = if let Some(saved) = &anchor {
        window
            .available_monitors()
            .ok()
            .and_then(|list| list.into_iter().find(|m| name(m) == saved.monitor))
    } else {
        window
            .cursor_position()
            .ok()
            .and_then(|p| window.monitor_from_point(p.x, p.y).ok().flatten())
    };
    let display = preferred
        .or_else(|| window.primary_monitor().ok().flatten())
        .or_else(|| window.current_monitor().ok().flatten())
        .ok_or("monitor_unavailable")?;
    let saved = anchor.unwrap_or_else(|| Anchor {
        monitor: name(&display),
        right: true,
        bottom: true,
        x: 16.,
        y: 16.,
    });
    let target = saved.place(area(&display), display.scale_factor(), mode, height);
    if target.w <= 0 || target.h <= 0 {
        return Err("monitor_unavailable".into());
    }
    let old = bounds(window).map_err(|_| "window_unavailable")?;
    if (old.x, old.y) != (target.x, target.y) {
        window
            .set_position(PhysicalPosition::new(target.x, target.y))
            .map_err(|_| "move_failed")?;
    }
    // Recheck the actual size after crossing monitors (WM_DPICHANGED).
    let now = bounds(window).map_err(|_| "window_unavailable")?;
    if (now.w, now.h) != (target.w, target.h) {
        window
            .set_size(PhysicalSize::new(target.w as u32, target.h as u32))
            .map_err(|_| "resize_failed")?;
    }
    #[cfg(windows)]
    round_outline(window, target, display.scale_factor(), mode);
    Ok(saved)
}

// One region clips the WebView and the native blur together, including fractional DPI.
// SetWindowRgn takes ownership only after a successful call.
#[cfg(windows)]
fn round_outline(window: &WebviewWindow, rect: Rect, scale: f64, mode: Mode) {
    use tauri::Manager;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{CreateRoundRectRgn, DeleteObject, SetWindowRgn};
    let app = window.app_handle();
    let radius = match mode {
        Mode::Capsule => 19.,
        Mode::Quick => 20.,
        Mode::Next => 19.,
        Mode::Wide => 18.,
    };
    let diameter = ((radius * 2. * scale).round() as i32)
        .min(rect.w)
        .min(rect.h);
    let desired = Some((rect.w, rect.h, diameter));
    if super::with(app, |s| s.outline == desired) {
        return;
    }
    let Ok(hwnd) = window.hwnd() else { return };
    let region = unsafe { CreateRoundRectRgn(0, 0, rect.w + 1, rect.h + 1, diameter, diameter) };
    if region.is_invalid() {
        return;
    }
    if unsafe { SetWindowRgn(HWND(hwnd.0), Some(region), true) } == 0 {
        let _ = unsafe { DeleteObject(region.into()) };
    } else {
        super::with(app, |s| s.outline = desired);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_inward_and_collapses_to_the_same_pixel_on_either_edge() {
        let work = Rect {
            x: -1920,
            y: -160,
            w: 1920,
            h: 1040,
        };
        for x in [-1910, -410] {
            let original = Rect {
                x,
                y: 702,
                w: 400,
                h: 160,
            };
            let anchor = Anchor::from_rect("left".into(), work, original, 1.25);
            let wide = anchor.place(work, 1.25, Mode::Wide, None);
            assert_eq!(wide.w, 550);
            let next = anchor.place(work, 1.25, Mode::Next, Some(272));
            assert_eq!((next.w, next.h), (400, 340));
            assert_eq!(next.y + next.h, original.y + original.h);
            assert_eq!(wide.y + wide.h, original.y + original.h);
            if x == -1910 {
                assert_eq!(wide.x, x);
            } else {
                assert_eq!(wide.x + wide.w, x + original.w);
            }
            assert_eq!(anchor.place(work, 1.25, Mode::Capsule, None), original);
        }
    }

    #[test]
    fn unplug_dpi_and_taskbar_recovery_preserve_preferred_monitor_and_offsets() {
        let work = Rect {
            x: 1920,
            y: 0,
            w: 2560,
            h: 1360,
        };
        let rect = Rect {
            x: 3968,
            y: 1136,
            w: 480,
            h: 192,
        };
        let anchor = Anchor::from_rect("external".into(), work, rect, 1.5);
        let smaller = Rect {
            x: 56,
            y: 0,
            w: 800,
            h: 650,
        };
        assert_eq!(
            anchor.place(smaller, 1.5, Mode::Wide, None),
            Rect {
                x: 164,
                y: 0,
                w: 660,
                h: 650
            }
        );
        assert_eq!(
            anchor.place(smaller, 1.0, Mode::Capsule, None),
            Rect {
                x: 515,
                y: 501,
                w: 320,
                h: 128
            }
        );
        assert_eq!(anchor.place(work, 1.5, Mode::Capsule, None), rect);
        assert_eq!(anchor.monitor, "external");
    }
}
