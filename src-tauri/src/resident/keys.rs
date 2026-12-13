use super::{game, with, Activity};
use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

trait Registry {
    fn register(&self, key: &str) -> bool;
    fn unregister(&self, key: &str) -> bool;
}

impl Registry for AppHandle {
    fn register(&self, key: &str) -> bool {
        self.global_shortcut()
            .on_shortcut(key, |app, _, event| {
                if event.state != ShortcutState::Pressed {
                    return;
                }
                let prefs = with(app, |s| {
                    (!s.paused() && !s.binding.release_failed).then(|| s.saved.prefs.clone())
                });
                // Guard the interval between foreground changes and the next poll.
                if prefs.is_some_and(|prefs| game::sample(&prefs) != Activity::Hide) {
                    crate::shortcut::start(app);
                }
            })
            .is_ok()
    }

    fn unregister(&self, key: &str) -> bool {
        self.global_shortcut().unregister(key).is_ok()
    }
}

#[derive(Clone, Default)]
pub(super) struct Binding {
    pub active: Option<String>,
    pub release_failed: bool,
    conflict: bool,
}

impl Binding {
    pub(super) fn apply(&mut self, app: &AppHandle, key: &str, paused: bool, retry: bool) {
        self.sync(app, key, paused, retry)
    }

    fn sync(&mut self, registry: &impl Registry, key: &str, paused: bool, retry: bool) {
        if retry {
            self.conflict = false;
        }
        let desired = (!paused && !key.is_empty()).then_some(key);
        if self.active.as_deref() == desired {
            self.release_failed = false;
            return;
        }
        if let Some(active) = &self.active {
            self.release_failed = !registry.unregister(active);
            if self.release_failed {
                return;
            }
            self.active = None;
        }
        if let Some(key) = desired.filter(|_| !self.conflict) {
            self.conflict = !registry.register(key);
            if !self.conflict {
                self.active = Some(key.into());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    #[derive(Default)]
    struct Fake {
        events: RefCell<Vec<String>>,
        occupied: Cell<bool>,
        cannot_release: Cell<bool>,
    }
    impl Registry for Fake {
        fn register(&self, key: &str) -> bool {
            self.events.borrow_mut().push(format!("+{key}"));
            !self.occupied.get()
        }
        fn unregister(&self, key: &str) -> bool {
            self.events.borrow_mut().push(format!("-{key}"));
            !self.cannot_release.get()
        }
    }

    #[test]
    fn release_restore_conflict_no_repeated_registration_then_change_key() {
        let registry = Fake::default();
        let mut binding = Binding::default();
        binding.sync(&registry, "Alt+Q", false, false);
        binding.sync(&registry, "Alt+Q", true, false);
        assert!(binding.active.is_none());
        registry.occupied.set(true);
        binding.sync(&registry, "Alt+Q", false, false);
        registry.occupied.set(false);
        for _ in 0..10 {
            binding.sync(&registry, "Alt+Q", false, false);
        }
        assert!(binding.active.is_none());
        binding.sync(&registry, "Alt+W", false, true);
        assert_eq!(binding.active.as_deref(), Some("Alt+W"));
        assert_eq!(
            *registry.events.borrow(),
            ["+Alt+Q", "-Alt+Q", "+Alt+Q", "+Alt+W"]
        );
    }

    #[test]
    fn disabled_stays_disabled_and_failed_release_is_not_claimed_as_success() {
        let registry = Fake::default();
        let mut binding = Binding::default();
        for paused in [false, true, false] {
            binding.sync(&registry, "", paused, false);
        }
        assert!(registry.events.borrow().is_empty());
        binding.sync(&registry, "Ctrl+Shift+Q", false, true);
        registry.cannot_release.set(true);
        binding.sync(&registry, "Ctrl+Shift+Q", true, false);
        assert!(binding.release_failed);
        assert_eq!(binding.active.as_deref(), Some("Ctrl+Shift+Q"));
        registry.cannot_release.set(false);
        binding.sync(&registry, "", true, true);
        assert!(!binding.release_failed && binding.active.is_none());
    }
}
