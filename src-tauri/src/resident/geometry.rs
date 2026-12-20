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
    #[serde(default)]
    dragged: bool,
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
    fn top_right(monitor: String) -> Self {
        Self {
            monitor,
            right: true,
            bottom: false,
            dragged: false,
            x: 16.,
            y: 16.,
        }
    }

    fn restore(self) -> Self {
        // Older builds persisted the initial position as well as user moves.
        // Recognize only that exact default. New drags can choose it again.
        if !self.dragged && self.right && self.bottom && self.x == 16. && self.y == 16. {
            Self::top_right(self.monitor)
        } else {
            self
        }
    }

    fn snap_inset(offset: f64) -> f64 {
        // An intentional flush placement must remain possible. Snap only on capture.
        if (offset - 16.).abs() <= 6. {
            16.
        } else {
            offset
        }
    }

    fn from_rect(monitor: String, work: Rect, rect: Rect, scale: f64) -> Self {
        let left = rect.x - work.x;
        let right = work.w - rect.w - left;
        let top = rect.y - work.y;
        let bottom = work.h - rect.h - top;
        Self {
            monitor,
            right: right <= left,
            bottom: bottom <= top,
            dragged: true,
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

fn usable(work: Rect, scale: f64) -> bool {
    work.w > 0 && work.h > 0 && scale.is_finite() && scale > 0.0
}

fn title_reachable(window: Rect, work: Rect, scale: f64) -> bool {
    let width = (96. * scale).round() as i32;
    let height = (22. * scale).round() as i32;
    let overlap = (window.x + window.w).min(work.x + work.w) - window.x.max(work.x);
    overlap >= width
        && window.y >= work.y - (8. * scale).round() as i32
        && window.y + height <= work.y + work.h
}

// Only rescue hidden windows. Windows owns placement during taskbar restores and snaps.
pub(crate) fn recover_main_position(window: &WebviewWindow) {
    if window.is_maximized().unwrap_or(true) || window.is_minimized().unwrap_or(true) {
        return;
    }
    let (Ok(old), Ok(screens)) = (bounds(window), window.available_monitors()) else {
        return;
    };
    let valid = |m: &Monitor| usable(area(m), m.scale_factor());
    if old.w <= 0
        || old.h <= 0
        || screens
            .iter()
            .any(|m| valid(m) && title_reachable(old, area(m), m.scale_factor()))
    {
        return;
    }
    let display = window
        .primary_monitor()
        .ok()
        .flatten()
        .filter(valid)
        .or_else(|| screens.into_iter().find(valid));
    if let Some(display) = display {
        let work = area(&display);
        let _ = window.set_position(PhysicalPosition::new(
            work.x + (work.w - old.w).max(0) / 2,
            work.y + (work.h - old.h).max(0) / 2,
        ));
    }
}

pub(super) fn capture(window: &WebviewWindow) -> Option<Anchor> {
    let monitor = window.current_monitor().ok()??;
    // During a display transition Windows can briefly report an empty work area.
    // Retain the last anchor until the next resident tick.
    if !usable(area(&monitor), monitor.scale_factor()) {
        return None;
    }
    let mut saved = Anchor::from_rect(
        name(&monitor),
        area(&monitor),
        bounds(window).ok()?,
        monitor.scale_factor(),
    );
    saved.x = Anchor::snap_inset(saved.x);
    saved.y = Anchor::snap_inset(saved.y);
    Some(saved)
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
    // A monitor may still be enumerated with a zero work area after resume.
    // Prefer the current usable screen during the transition, preserving the saved anchor.
    let valid = |monitor: &Monitor| usable(area(monitor), monitor.scale_factor());
    let display = preferred
        .filter(valid)
        .or_else(|| window.current_monitor().ok().flatten().filter(valid))
        .or_else(|| window.primary_monitor().ok().flatten().filter(valid))
        .or_else(|| window.available_monitors().ok()?.into_iter().find(valid))
        .ok_or("monitor_unavailable")?;
    if !usable(area(&display), display.scale_factor()) {
        return Err("monitor_unavailable".into());
    }
    let saved = anchor
        .map(Anchor::restore)
        .unwrap_or_else(|| Anchor::top_right(name(&display)));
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
    // Recheck the size only when WM_DPICHANGED could have run during the move.
    let now = if (old.x, old.y) != (target.x, target.y) {
        bounds(window).map_err(|_| "window_unavailable")?
    } else {
        old
    };
    if (now.w, now.h) != (target.w, target.h) {
        window
            .set_size(PhysicalSize::new(target.w as u32, target.h as u32))
            .map_err(|_| "resize_failed")?;
    }
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reachable_title_preserves_snapped_and_mixed_dpi_positions() {
        let left = Rect {
            x: -1920,
            y: -200,
            w: 1920,
            h: 1040,
        };
        let right = Rect {
            x: 0,
            y: 40,
            w: 2560,
            h: 1400,
        };
        let main = Rect {
            x: -1920,
            y: -207,
            w: 960,
            h: 1040,
        };
        assert!(title_reachable(main, left, 1.0));
        assert!(!title_reachable(main, right, 1.5));
        let partial = Rect {
            x: -800,
            y: 85,
            ..main
        };
        assert!(title_reachable(partial, right, 1.5));
        assert!(!title_reachable(Rect { x: -940, ..partial }, right, 1.5));
        assert!(!title_reachable(Rect { y: -40, ..partial }, right, 1.5));
    }

    #[test]
    fn gentle_snap_preserves_flush_and_free_positions() {
        for n in [0., 9., 23., 108.] {
            assert_eq!(Anchor::snap_inset(n), n);
        }
        for n in [10., 14.4, 21.9] {
            assert_eq!(Anchor::snap_inset(n), 16.);
        }
    }

    #[test]
    fn transient_monitor_samples_do_not_replace_dpi_aware_anchors() {
        let mut work = Rect {
            x: -1600,
            y: 0,
            w: 0,
            h: 900,
        };
        assert!(!usable(work, 1.25));
        work.w = 1600;
        for invalid in [0.0, f64::NAN, f64::INFINITY] {
            assert!(!usable(work, invalid));
        }
        assert!(usable(work, 1.25));
        let placed = Anchor::top_right("left".into()).place(work, 1.25, Mode::Next, None);
        assert_eq!(placed.w, 400);
        assert!(placed.x >= work.x && placed.x + placed.w <= 0);
    }

    #[test]
    fn top_right_stays_fixed_above_all_widget_heights_and_focus_panel() {
        let work = Rect {
            x: -1920,
            y: 60,
            w: 1920,
            h: 1020,
        };
        let anchor = Anchor::top_right("left".into());
        for (mode, height) in [
            (Mode::Capsule, 78),
            (Mode::Next, 500),
            (Mode::Wide, 470),
            (Mode::Capsule, 128),
        ] {
            let rect = anchor.place(work, 1.25, mode, Some(height));
            assert_eq!((rect.x + rect.w, rect.y), (-20, 80));
            assert_eq!(rect.h, (f64::from(height) * 1.25).round() as i32);
        }
    }

    #[test]
    fn only_legacy_default_moves_even_if_dragged_back_to_that_exact_spot() {
        let legacy: Anchor =
            serde_json::from_str(r#"{"monitor":"left","right":true,"bottom":true,"x":16,"y":16}"#)
                .unwrap();
        let custom = Anchor {
            x: 17.,
            ..legacy.clone()
        };
        assert_eq!(custom.clone().restore(), custom);
        assert_eq!(legacy.restore(), Anchor::top_right("left".into()));
        let work = Rect {
            x: 0,
            y: 0,
            w: 1280,
            h: 800,
        };
        let rect = Rect {
            x: 944,
            y: 656,
            w: 320,
            h: 128,
        };
        let dragged = Anchor::from_rect("left".into(), work, rect, 1.);
        let saved: Anchor = serde_json::from_value(serde_json::to_value(dragged).unwrap()).unwrap();
        assert_eq!(saved.restore().place(work, 1., Mode::Capsule, None), rect);
    }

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
