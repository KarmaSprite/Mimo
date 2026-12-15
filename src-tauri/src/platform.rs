#[cfg(windows)]
pub(crate) mod chrome;
#[cfg(windows)]
mod selection;
#[cfg(windows)]
mod taskbar;

#[cfg(windows)]
pub use selection::{capture, foreground};
#[cfg(windows)]
pub use taskbar::taskbar_probe;

#[derive(PartialEq, Eq)]
pub enum Capture {
    Selected(String),
    Empty,
    Unsupported,
    Protected,
    Timeout,
}

impl std::fmt::Debug for Capture {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Selected(_) => "Selected(<redacted>)",
            Self::Empty => "Empty",
            Self::Unsupported => "Unsupported",
            Self::Protected => "Protected",
            Self::Timeout => "Timeout",
        })
    }
}

#[cfg(not(windows))]
pub fn foreground() -> Option<isize> {
    None
}

#[cfg(not(windows))]
pub fn capture(_hwnd: isize) -> Capture {
    Capture::Unsupported
}

#[cfg(not(windows))]
pub fn taskbar_probe() -> String {
    "当前系统不提供 Windows 任务栏探测".into()
}
