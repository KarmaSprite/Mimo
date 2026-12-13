use super::Preferences;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Policy {
    #[default]
    Hide,
    Silent,
    Ignore,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Activity {
    #[default]
    Normal,
    Silent,
    Hide,
}

#[derive(Default)]
pub(super) struct Detector {
    pub(super) active: Activity,
    leaving: bool,
}

impl Detector {
    // Enter immediately. Require two consecutive clear samples before restoring
    // a shortcut or showing a window during brief switches of the foreground.
    pub(super) fn update(&mut self, sample: Activity) {
        let restoring = self.active == Activity::Hide && sample != Activity::Hide
            || self.active == Activity::Silent && sample == Activity::Normal;
        if restoring && !self.leaving {
            self.leaving = true;
            return;
        }
        self.leaving = false;
        self.active = sample;
    }
}

#[cfg(any(windows, test))]
fn classify(prefs: &Preferences, exe: Option<&str>, exclusive: bool, fullscreen: bool) -> Activity {
    let matches = |list: &[String]| {
        exe.is_some_and(|name| list.iter().any(|item| item.eq_ignore_ascii_case(name)))
    };
    if matches(&prefs.exceptions) {
        return Activity::Normal;
    }
    if exclusive || matches(&prefs.games) {
        return Activity::Hide;
    }
    match (fullscreen, prefs.fullscreen_policy) {
        (true, Policy::Hide) => Activity::Hide,
        (true, Policy::Silent) => Activity::Silent,
        _ => Activity::Normal,
    }
}

#[cfg(not(windows))]
pub(super) fn sample(_: &Preferences) -> Activity {
    Activity::Normal
}

#[cfg(windows)]
pub(super) fn sample(prefs: &Preferences) -> Activity {
    use windows::Win32::UI::{
        Shell::{
            SHQueryUserNotificationState, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
        },
        WindowsAndMessaging::{
            GetClassNameW, GetForegroundWindow, GetShellWindow, GetWindowThreadProcessId,
            IsWindowVisible,
        },
    };
    let status = unsafe { SHQueryUserNotificationState() }.ok();
    let exclusive = status == Some(QUNS_RUNNING_D3D_FULL_SCREEN);
    let presentation = status == Some(QUNS_PRESENTATION_MODE);
    let window = unsafe { GetForegroundWindow() };
    let mut pid = 0;
    if window.0.is_null()
        || unsafe { GetWindowThreadProcessId(window, Some(&mut pid)) } == 0
        || pid == std::process::id()
        || window == unsafe { GetShellWindow() }
        || !unsafe { IsWindowVisible(window) }.as_bool()
    {
        return classify(prefs, None, exclusive, presentation);
    }
    let mut class = [0; 128];
    let length = unsafe { GetClassNameW(window, &mut class) }.max(0) as usize;
    if matches!(
        String::from_utf16_lossy(&class[..length]).as_str(),
        "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
    ) {
        return classify(prefs, None, exclusive, presentation);
    }
    let exe = if prefs.games.is_empty() && prefs.exceptions.is_empty() {
        None
    } else {
        foreground_name(pid)
    };
    classify(
        prefs,
        exe.as_deref(),
        exclusive,
        presentation || covers_monitor(window),
    )
}

#[cfg(windows)]
fn foreground_name(pid: u32) -> Option<String> {
    use windows::{
        core::PWSTR,
        Win32::{
            Foundation::CloseHandle,
            System::Threading::{
                OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_FORMAT,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
    };
    // Only compare the basename against explicit local rules. Never log,
    // persist or expose a foreground path, window title or process list.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut path = vec![0u16; 32768];
    let mut length = path.len() as u32;
    let query = unsafe {
        QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_FORMAT(0),
            PWSTR(path.as_mut_ptr()),
            &mut length,
        )
    };
    let _ = unsafe { CloseHandle(process) };
    query.ok()?;
    let name = path[..length as usize]
        .rsplit(|unit| *unit == b'\\' as u16)
        .next()?;
    String::from_utf16(name).ok()
}

#[cfg(windows)]
fn covers_monitor(window: windows::Win32::Foundation::HWND) -> bool {
    use windows::Win32::{
        Foundation::{POINT, RECT},
        Graphics::Gdi::{
            ClientToScreen, GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONULL,
        },
        UI::WindowsAndMessaging::{GetClientRect, IsZoomed},
    };
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let mut origin = POINT::default();
    let mut rect = RECT::default();
    let monitor = unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONULL) };
    if !unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool()
        || unsafe { GetClientRect(window, &mut rect) }.is_err()
        || !unsafe { ClientToScreen(window, &mut origin) }.as_bool()
    {
        return false;
    }
    let screen = info.rcMonitor;
    borderless(
        [
            origin.x,
            origin.y,
            origin.x + rect.right,
            origin.y + rect.bottom,
        ],
        [screen.left, screen.top, screen.right, screen.bottom],
        unsafe { IsZoomed(window) }.as_bool(),
    )
}

#[cfg(any(windows, test))]
fn borderless(client: [i32; 4], monitor: [i32; 4], maximized: bool) -> bool {
    !maximized && client.iter().zip(monitor).all(|(a, b)| a.abs_diff(b) <= 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maximized_desktop_and_partially_covered_work_area_are_not_games() {
        let screen = [-1920, 0, 0, 1080];
        assert!(!borderless(screen, screen, true));
        assert!(!borderless([-1920, 0, 0, 1040], screen, false));
        assert!(borderless([-1920, 0, 0, 1080], screen, false));
    }

    #[test]
    fn exclusive_and_named_games_hide_video_can_be_muted_and_exceptions_win() {
        let prefs = Preferences {
            games: vec!["game.exe".into()],
            exceptions: vec!["editor.exe".into()],
            fullscreen_policy: Policy::Silent,
            ..Default::default()
        };
        assert_eq!(classify(&prefs, None, true, false), Activity::Hide);
        assert_eq!(
            classify(&prefs, Some("GAME.EXE"), false, false),
            Activity::Hide
        );
        assert_eq!(
            classify(&prefs, Some("video.exe"), false, true),
            Activity::Silent
        );
        assert_eq!(
            classify(&prefs, Some("Editor.exe"), true, true),
            Activity::Normal
        );
    }

    #[test]
    fn switching_foreground_briefly_never_restores_an_overlay() {
        let mut detector = Detector::default();
        for sample in [
            Activity::Hide,
            Activity::Normal,
            Activity::Hide,
            Activity::Normal,
        ] {
            detector.update(sample);
            assert_eq!(detector.active, Activity::Hide);
        }
        detector.update(Activity::Normal);
        assert_eq!(detector.active, Activity::Normal);
    }
}
