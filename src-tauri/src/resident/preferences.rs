use super::{game::Policy, geometry::Anchor};
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::Path};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Theme {
    #[default]
    Dark,
    Light,
    System,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Preferences {
    pub theme: Theme,
    pub glass: bool,
    pub clarity: u8,
    pub reduced: bool,
    pub shortcut: String,
    pub floating: bool,
    pub manual: bool,
    pub pinned: bool,
    pub games: Vec<String>,
    pub exceptions: Vec<String>,
    pub fullscreen_policy: Policy,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            theme: Theme::default(),
            glass: true,
            clarity: 70,
            reduced: false,
            shortcut: "Alt+Q".into(),
            floating: false,
            manual: false,
            pinned: false,
            games: Vec::new(),
            exceptions: Vec::new(),
            fullscreen_policy: Policy::Hide,
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Patch {
    theme: Option<Theme>,
    glass: Option<bool>,
    clarity: Option<u8>,
    reduced: Option<bool>,
    pub(super) shortcut: Option<String>,
    floating: Option<bool>,
    #[serde(alias = "paused")]
    pub(super) manual: Option<bool>,
    pinned: Option<bool>,
    games: Option<Vec<String>>,
    exceptions: Option<Vec<String>>,
    fullscreen_policy: Option<Policy>,
}

impl Preferences {
    pub(super) fn update(&self, patch: Patch) -> Result<Self, String> {
        let next = Preferences {
            theme: patch.theme.unwrap_or(self.theme),
            glass: patch.glass.unwrap_or(self.glass),
            clarity: patch.clarity.unwrap_or(self.clarity),
            reduced: patch.reduced.unwrap_or(self.reduced),
            shortcut: patch.shortcut.unwrap_or_else(|| self.shortcut.clone()),
            floating: patch.floating.unwrap_or(self.floating),
            manual: patch.manual.unwrap_or(self.manual),
            pinned: patch.pinned.unwrap_or(self.pinned),
            games: patch.games.unwrap_or_else(|| self.games.clone()),
            exceptions: patch.exceptions.unwrap_or_else(|| self.exceptions.clone()),
            fullscreen_policy: patch.fullscreen_policy.unwrap_or(self.fullscreen_policy),
        };
        next.validate()?;
        Ok(next)
    }

    fn validate(&self) -> Result<(), String> {
        if self.clarity > 100 {
            return Err("invalid_clarity".into());
        }
        let key = &self.shortcut;
        if !key.is_empty()
            && !["Alt+", "Ctrl+Shift+"].iter().any(|prefix| {
                key.strip_prefix(prefix).is_some_and(|letter| {
                    letter.len() == 1 && letter.as_bytes()[0].is_ascii_uppercase()
                })
            })
        {
            return Err("invalid_shortcut".into());
        }
        for group in [&self.games, &self.exceptions] {
            if group.len() > 64
                || group.iter().any(|item| {
                    item.len() <= 4
                        || item.len() > 200
                        || item.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
                        || item.chars().any(char::is_control)
                        || !item.to_ascii_lowercase().ends_with(".exe")
                })
            {
                return Err("invalid_application".into());
            }
        }
        Ok(())
    }
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Saved {
    pub(super) prefs: Preferences,
    pub(super) anchor: Option<Anchor>,
}

const FILE: &str = "resident.json";

impl Saved {
    pub(super) fn load(root: Option<&Path>) -> Option<Self> {
        let path = root?.join(FILE);
        let meta = fs::symlink_metadata(&path).ok()?;
        if !meta.is_file() || meta.len() > 65536 {
            return None;
        }
        let saved: Self = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
        saved.prefs.validate().ok()?;
        Some(saved)
    }

    pub(super) fn save(&self, root: Option<&Path>) -> Result<(), String> {
        let root = root.ok_or("storage_unavailable")?;
        fs::create_dir_all(root).map_err(|_| "storage_unavailable")?;
        let temp = root.join(format!("resident-{}.tmp", uuid::Uuid::new_v4()));
        let mut file = fs::File::create_new(&temp).map_err(|_| "storage_unavailable")?;
        let bytes = serde_json::to_vec(self).map_err(|_| "invalid_settings")?;
        let written = file.write_all(&bytes).and_then(|()| file.sync_all());
        drop(file);
        if written
            .and_then(|()| fs::rename(&temp, root.join(FILE)))
            .is_err()
        {
            let _ = fs::remove_file(temp);
            return Err("storage_unavailable".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn new_profiles_are_dark_and_keep_existing_theme_and_clarity() {
        assert_eq!(Preferences::default().theme, Theme::Dark);
        let saved: Preferences = serde_json::from_value(json!({"theme":"light"})).unwrap();
        assert_eq!(saved.theme, Theme::Light);
        assert_eq!(saved.clarity, 70);
        let patch = |n| serde_json::from_value(json!({"clarity":n})).unwrap();
        assert_eq!(saved.update(patch(0)).unwrap().clarity, 0);
        assert_eq!(saved.update(patch(100)).unwrap().clarity, 100);
        assert!(saved.update(patch(101)).is_err());
    }

    #[test]
    fn partial_settings_round_trip_preserves_manual_pause_and_rejects_paths() {
        let root = tempfile::tempdir().unwrap();
        let patch = serde_json::from_value(
            json!({"clarity":85,"paused":true,"shortcut":"Ctrl+Shift+Q","games":["demo.exe"]}),
        )
        .unwrap();
        let mut saved = Saved {
            prefs: Preferences::default().update(patch).unwrap(),
            anchor: None,
        };
        saved.save(Some(root.path())).unwrap();
        saved.prefs = saved
            .prefs
            .update(serde_json::from_value(json!({"theme":"system"})).unwrap())
            .unwrap();
        saved.save(Some(root.path())).unwrap();
        let loaded = Saved::load(Some(root.path())).unwrap().prefs;
        assert_eq!(loaded, saved.prefs);
        assert!(loaded.manual);
        assert_eq!(loaded.clarity, 85);
        assert_eq!(loaded.shortcut, "Ctrl+Shift+Q");
        assert!(loaded
            .update(serde_json::from_value(json!({"exceptions":["C:/demo.exe"]})).unwrap())
            .is_err());
        assert!(loaded
            .update(serde_json::from_value(json!({"shortcut":"A"})).unwrap())
            .is_err());
    }
}
