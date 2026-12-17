use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

#[derive(Default)]
pub(crate) struct ExitGuard(Mutex<Pending>);

#[derive(Default)]
struct Pending {
    registered: u8,
    waiting: u8,
    token: u32,
}

fn bit(label: &str) -> u8 {
    match label {
        "main" => 1,
        "quick" => 2,
        _ => 0,
    }
}

impl Pending {
    fn begin(&mut self) -> (u32, u8) {
        self.token = self.token.wrapping_add(1);
        self.waiting = self.registered;
        (self.token, self.waiting)
    }

    fn respond(&mut self, token: u32, label: &str, ready: bool) -> Option<bool> {
        let bit = bit(label);
        if token != self.token || self.waiting & bit == 0 {
            return None;
        }
        if !ready {
            self.waiting = 0;
            return Some(false);
        }
        self.waiting &= !bit;
        (self.waiting == 0).then_some(true)
    }
}

#[tauri::command]
pub(crate) fn exit_ready(window: WebviewWindow, state: State<'_, ExitGuard>) {
    state.0.lock().unwrap().registered |= bit(window.label());
}

#[tauri::command]
pub(crate) fn exit_result(
    window: WebviewWindow,
    state: State<'_, ExitGuard>,
    token: u32,
    ready: bool,
) {
    let outcome = state
        .0
        .lock()
        .unwrap()
        .respond(token, window.label(), ready);
    match outcome {
        Some(true) => window.app_handle().exit(0),
        Some(false) if window.label() == "main" => {
            // Reapply controller visibility as well as showing the HWND.
            let _ = crate::open_main(window.app_handle().clone(), None);
        }
        Some(false) => {
            crate::background_memory(&window, false);
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        None => {}
    }
}

#[tauri::command]
pub(crate) fn request_exit(window: WebviewWindow) {
    if window.label() == "main" {
        request(window.app_handle());
    }
}

pub(crate) fn request(app: &AppHandle) {
    let (token, waiting) = app.state::<ExitGuard>().0.lock().unwrap().begin();
    if waiting == 0 {
        app.exit(0);
    } else {
        let _ = app.emit("prepare-exit", token);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_active_editor_must_confirm_the_same_exit_attempt() {
        let mut state = Pending {
            registered: 3,
            ..Default::default()
        };
        let (one, _) = state.begin();
        assert_eq!(state.respond(one, "quick", true), None);
        assert_eq!(state.respond(one, "main", false), Some(false));
        assert_eq!(state.respond(one, "main", true), None);
        let (two, _) = state.begin();
        assert_eq!(state.respond(one, "main", true), None);
        assert_eq!(state.respond(two, "main", true), None);
        assert_eq!(state.respond(two, "main", true), None);
        assert_eq!(state.respond(two, "quick", true), Some(true));
    }
}
