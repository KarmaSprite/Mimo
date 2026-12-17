//! Opt-in Windows renderer. Only the main WebView owns editing and exit.
use super::{glass, layer, preferences::Theme, with};
use crate::memos::MemoDb;
use chrono::Utc;
use std::{
    cell::Cell,
    ffi::c_void,
    sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::HWND;

#[derive(serde::Deserialize)]
pub(crate) struct Hint {
    id: String,
    kind: String,
    day: Option<String>,
}
type Hints = std::collections::HashMap<String, (String, Option<String>)>;
static HINTS: std::sync::LazyLock<std::sync::Mutex<Hints>> =
    std::sync::LazyLock::new(Default::default);

#[tauri::command]
pub(crate) fn widget_intents(window: tauri::WebviewWindow, items: Vec<Hint>) {
    if window.label() != "main" {
        return;
    }
    let hints = items
        .into_iter()
        .filter(|item| {
            item.id.len() <= 128 && matches!(item.kind.as_str(), "task" | "work" | "note")
        })
        .map(|item| (item.id, (item.kind, item.day)))
        .collect();
    *HINTS.lock().unwrap() = hints;
}

#[repr(C)]
struct Line {
    title: [u16; 96],
    place: [u16; 64],
    start: i64,
    end: i64,
}

#[repr(C)]
struct Snapshot {
    rows: [Line; 10],
    count: i32,
    minutes: i32,
    dark: i32,
    reduce: i32,
    clarity: i32,
    alerts: i32,
    focus: i64,
    paused: i32,
}

extern "C" {
    fn mimo_create(action: extern "C" fn()) -> *mut c_void;
    fn mimo_present(view: *const Snapshot, top: i32, first: i32) -> i32;
    fn mimo_hide();
}

// All HWND operations and the generation counter live on the creating thread.
thread_local! {
    static GENERATION: Cell<u64> = const { Cell::new(0) };
    static LIVE: Cell<bool> = const { Cell::new(false) };
    static NEXT: Cell<Option<Instant>> = const { Cell::new(None) };
    static BUSY: Cell<bool> = const { Cell::new(false) };
}
static OWNER: OnceLock<AppHandle> = OnceLock::new();
static FALLBACK: AtomicBool = AtomicBool::new(false);

pub(super) fn fallback() -> bool {
    FALLBACK.load(Ordering::Relaxed)
}

extern "C" fn home() {
    if let Some(app) = OWNER.get() {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ = crate::open_main(app.clone(), None);
        }));
    }
}

fn label<const N: usize>(value: &str) -> [u16; N] {
    let mut out = [0; N];
    let mut used = 0;
    for c in value.chars() {
        if used + c.len_utf16() >= N {
            break;
        }
        let c = if c.is_control() { ' ' } else { c };
        used += c.encode_utf16(&mut out[used..]).len();
    }
    out
}

fn snapshot(app: &AppHandle) -> Result<Snapshot, String> {
    let now = Utc::now().timestamp_millis();
    let (rows, clock) = app.state::<MemoDb>().with(|db| {
        Ok((
            crate::schedule::widget_rows(db, now, &HINTS.lock().unwrap())?,
            db.clock_read(now)?,
        ))
    })?;
    let prefs = with(app, |s| s.saved.prefs.clone());
    let mut view = Snapshot {
        rows: std::array::from_fn(|_| Line {
            title: [0; 96],
            place: [0; 64],
            start: 0,
            end: 0,
        }),
        count: rows.len() as i32,
        minutes: prefs.countdown_minutes.into(),
        dark: match prefs.theme {
            Theme::Light => 0,
            Theme::Dark => 1,
            Theme::System => -1,
        },
        reduce: prefs.reduced.into(),
        clarity: if prefs.glass { prefs.clarity.into() } else { 0 },
        alerts: clock.reminders.len() as i32,
        focus: 0,
        paused: 0,
    };
    for (dest, (name, room, start, end)) in view.rows.iter_mut().zip(rows) {
        *dest = Line {
            title: label(&name),
            place: label(room.as_deref().unwrap_or("")),
            start,
            end,
        };
    }
    if let Some(f) = clock.focus.filter(|f| !f.finished) {
        view.paused = (!f.running).into();
        view.focus = if f.running {
            now + f.remaining_ms
        } else {
            f.remaining_ms
        };
    }
    Ok(view)
}

fn fail(app: &AppHandle) {
    FALLBACK.store(true, Ordering::Relaxed);
    // Recover with the existing renderer for this session if Win32 is unavailable.
    unsafe { mimo_hide() };
    LIVE.set(false);
    super::collapse(app);
}

fn refresh(app: &AppHandle, first: bool) {
    let ticket = GENERATION.get();
    let ui = app.clone();
    BUSY.set(true);
    NEXT.set(Some(Instant::now() + Duration::from_secs(10)));
    tauri::async_runtime::spawn_blocking(move || {
        let data = snapshot(&ui);
        let owner = ui.clone();
        let _ = ui.run_on_main_thread(move || {
            if ticket != GENERATION.get() {
                return;
            }
            BUSY.set(false);
            if !LIVE.get() || !with(&owner, |s| s.wants_widget()) {
                return;
            }
            let Ok(mut view) = data else {
                return fail(&owner);
            };
            // SAFETY: one HWND owned by this UI thread. The callback has static
            // lifetime. mimo_present copies the entire snapshot before returning.
            let hwnd = HWND(unsafe { mimo_create(home) });
            if hwnd.0.is_null() {
                return fail(&owner);
            }
            if view.dark < 0 {
                view.dark = owner
                    .get_webview_window("main")
                    .is_some_and(|w| matches!(w.theme(), Ok(tauri::Theme::Dark)))
                    .into();
            }
            let now = Utc::now().timestamp_millis();
            let top = with(&owner, |s| {
                s.layer.course_start = view.rows.iter().map(|line| line.start).find(|t| *t > now);
                let allow = !s.silent();
                s.layer.update(&s.saved.prefs, allow, now, Instant::now()).0
            });
            let frost = glass::material(view.clarity > 0, view.clarity as u8);
            if first && !glass::set_frost(hwnd, frost) {
                view.clarity = 0;
            }
            if unsafe { mimo_present(&view, top.into(), first.into()) } == 0 {
                return fail(&owner);
            }
            if !top {
                layer::keep_hwnd_above_shell(hwnd);
            }
        });
    });
}

pub(super) fn show(app: &AppHandle) {
    let ui = app.clone();
    let _ = app.run_on_main_thread(move || {
        if !with(&ui, |s| s.wants_widget()) || LIVE.replace(true) {
            return;
        }
        OWNER.get_or_init(|| ui.clone());
        GENERATION.set(GENERATION.get().wrapping_add(1));
        refresh(&ui, true);
    });
}

pub(crate) fn hide(app: &AppHandle) {
    let ui = app.clone();
    let _ = app.run_on_main_thread(move || {
        if with(&ui, |s| s.wants_widget()) {
            return;
        }
        GENERATION.set(GENERATION.get().wrapping_add(1));
        if LIVE.replace(false) {
            // SAFETY: stops timers and scrubs the last snapshot on the UI thread.
            unsafe {
                mimo_hide();
            }
        }
        BUSY.set(false);
    });
}

pub(super) fn tick(app: &AppHandle) {
    if !LIVE.get() {
        return;
    }
    if !with(app, |s| s.wants_widget()) {
        return hide(app);
    }
    if let Some(next) = NEXT.get() {
        if BUSY.get() && Instant::now() > next {
            fail(app);
        } else if !BUSY.get() && Instant::now() >= next {
            refresh(app, false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn labels_are_terminated_without_cutting_surrogate_pairs() {
        assert_eq!(label::<4>("课🌿堂"), [0x8bfe, 0xd83c, 0xdf3f, 0]);
        assert_eq!(label::<3>("课🌿堂"), [0x8bfe, 0, 0]);
        assert_eq!(label::<4>("a\0b"), [97, 32, 98, 0]);
    }
    #[test]
    fn win32_layout() {
        assert_eq!(std::mem::size_of::<Line>(), 336);
        assert_eq!(std::mem::size_of::<Snapshot>(), 3400);
    }
}
