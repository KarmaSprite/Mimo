use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

#[derive(Default)]
pub(crate) struct ExitGuard(Mutex<Pending>);

#[derive(Default)]
struct Pending {
    registered: u8,
    waiting: u8,
    token: u32,
    drafts: u8,
    confirming: bool,
}

#[derive(Debug, PartialEq)]
enum Outcome {
    Exit,
    Cancel,
    Ask(u8),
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
        self.drafts = 0;
        self.confirming = false;
        (self.token, self.waiting)
    }

    fn respond(&mut self, token: u32, label: &str, ready: bool, dirty: bool) -> Option<Outcome> {
        let bit = bit(label);
        if token != self.token || self.waiting & bit == 0 {
            return None;
        }
        if !ready && !dirty {
            self.waiting = 0;
            return Some(Outcome::Cancel);
        }
        if dirty {
            self.drafts |= bit;
        }
        self.waiting &= !bit;
        if self.waiting != 0 {
            return None;
        }
        if self.drafts == 0 {
            return Some(Outcome::Exit);
        }
        self.confirming = true;
        Some(Outcome::Ask(self.drafts))
    }

    fn decide(&mut self, token: u32, label: &str, discard: bool) -> bool {
        if token != self.token || label != "main" || !self.confirming {
            return false;
        }
        self.confirming = false;
        discard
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
    dirty: bool,
) {
    let outcome = state
        .0
        .lock()
        .unwrap()
        .respond(token, window.label(), ready, dirty);
    let app = window.app_handle();
    match outcome {
        Some(Outcome::Exit) => app.exit(0),
        Some(Outcome::Ask(drafts)) => {
            // Collect flags only. The tiny or hidden widget never hosts the decision.
            if crate::open_main(app.clone(), None).is_ok() {
                let _ = app.emit_to("main", "exit-drafts", (token, drafts));
            }
        }
        Some(Outcome::Cancel) if window.label() == "main" => {
            let _ = crate::open_main(app.clone(), None);
        }
        Some(Outcome::Cancel) => {
            crate::background_memory(&window, false);
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        None => {}
    }
}

#[tauri::command]
pub(crate) fn exit_decision(
    window: WebviewWindow,
    state: State<'_, ExitGuard>,
    token: u32,
    discard: bool,
) {
    let exit = state
        .0
        .lock()
        .unwrap()
        .decide(token, window.label(), discard);
    if exit {
        window.app_handle().exit(0);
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
        assert_eq!(state.respond(one, "quick", true, false), None);
        assert_eq!(
            state.respond(one, "main", false, false),
            Some(Outcome::Cancel)
        );
        assert_eq!(state.respond(one, "main", true, false), None);
        let (two, _) = state.begin();
        assert_eq!(state.respond(one, "main", true, false), None);
        assert_eq!(state.respond(two, "main", true, false), None);
        assert_eq!(state.respond(two, "main", true, false), None);
        assert_eq!(
            state.respond(two, "quick", true, false),
            Some(Outcome::Exit)
        );
    }

    #[test]
    fn only_main_can_decide_once_after_all_drafts_are_known() {
        let mut state = Pending {
            registered: 3,
            ..Default::default()
        };
        let (first, _) = state.begin();
        assert_eq!(state.respond(first, "quick", false, true), None);
        assert!(!state.decide(first, "main", true));
        assert_eq!(
            state.respond(first, "main", false, true),
            Some(Outcome::Ask(3))
        );
        assert!(!state.decide(first, "quick", true));
        assert!(!state.decide(first, "main", false));
        assert!(!state.decide(first, "main", true));
        let (second, _) = state.begin();
        assert_eq!(state.respond(second, "main", true, false), None);
        assert_eq!(
            state.respond(second, "quick", false, true),
            Some(Outcome::Ask(2))
        );
        assert!(!state.decide(first, "main", true));
        assert!(state.decide(second, "main", true));
        assert!(!state.decide(second, "main", true));
    }

    #[test]
    fn a_new_attempt_or_pending_save_invalidates_discard() {
        let mut state = Pending {
            registered: 3,
            ..Default::default()
        };
        let (old, _) = state.begin();
        assert_eq!(state.respond(old, "main", false, true), None);
        assert_eq!(
            state.respond(old, "quick", true, false),
            Some(Outcome::Ask(1))
        );
        let (new, _) = state.begin();
        assert!(!state.decide(old, "main", true));
        assert_eq!(state.respond(new, "main", false, true), None);
        assert_eq!(
            state.respond(new, "quick", false, false),
            Some(Outcome::Cancel)
        );
        assert!(!state.decide(new, "main", true));
    }
}
