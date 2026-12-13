use super::{platform, present, Capture, Desktop};
use std::{
    sync::{atomic::Ordering, mpsc},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager};

// Never access the clipboard. Only the explicit shortcut starts a UIA operation.
pub(super) fn start(app: &AppHandle) {
    if super::resident::paused(app) || !app.state::<Desktop>().hotkey.load(Ordering::Acquire) {
        return;
    }
    let Some(hwnd) = platform::foreground() else {
        return;
    };
    if app
        .state::<Desktop>()
        .capturing
        .swap(true, Ordering::AcqRel)
    {
        return;
    }
    let (tx, rx) = mpsc::sync_channel(1);
    let worker = app.clone();
    thread::spawn(move || {
        let result = platform::capture(hwnd);
        let _ = tx.send(result);
        worker
            .state::<Desktop>()
            .capturing
            .store(false, Ordering::Release);
    });
    let handle = app.clone();
    thread::spawn(move || {
        let capture = rx
            .recv_timeout(Duration::from_millis(1200))
            .unwrap_or(Capture::Timeout);
        // A late provider cannot reopen the window or replace an active draft.
        let ui = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            if platform::foreground() == Some(hwnd)
                && !super::resident::paused(&ui)
                && ui.state::<Desktop>().hotkey.load(Ordering::Acquire)
            {
                let _ = present(&ui, Some(capture));
            }
        });
    });
}
