use super::with;
use std::ffi::c_void;
use windows::{
    core::{s, w},
    Win32::{
        Foundation::HWND,
        Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
            DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
        },
        System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
    },
};

use tauri::{AppHandle, Manager};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub(super) enum Frost {
    Off = 0,
    Blur = 3,
    Acrylic = 4,
}

pub(super) fn material(glass: bool, clarity: u8) -> Frost {
    match (glass, clarity) {
        (false, _) | (_, 0 | 100..) => Frost::Off,
        (true, 80..) => Frost::Blur,
        _ => Frost::Acrylic,
    }
}

pub(super) fn sync(app: &AppHandle, glass: bool, clarity: u8) {
    let frost = material(glass, clarity);
    if with(app, |state| state.blur == Some(frost)) {
        return;
    }
    let mut unavailable = false;
    for label in ["main", "quick"] {
        let Some(window) = app.get_webview_window(label) else {
            // The desktop surface is created only on first use.
            continue;
        };
        let Ok(handle) = window.hwnd() else {
            return;
        };
        let hwnd = HWND(handle.0);
        // Keep the reading surface opaque. Only the desktop companion samples the backdrop.
        let effect = if label == "quick" { frost } else { Frost::Off };
        if !set_frost(hwnd, effect) && effect != Frost::Off {
            unavailable = true;
            set_frost(hwnd, Frost::Off);
        }
        // Both WebViews fill their rectangular clients. DWM owns the corners
        // on Windows 11. Unsupported systems keep the rectangular window.
        let corners = DWMWCP_ROUND;
        let border = DWMWA_COLOR_NONE;
        // SAFETY: both attributes take one DWORD copied synchronously by DWM.
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_BORDER_COLOR,
                std::ptr::from_ref(&border).cast(),
                std::mem::size_of_val(&border) as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                std::ptr::from_ref(&corners).cast(),
                std::mem::size_of_val(&corners) as u32,
            );
        }
    }
    with(app, |state| {
        state.blur = Some(frost);
        state.glass_unavailable = unavailable;
    });
}

// Use the per-window accent path on both Windows 10 and 11. The system
// backdrop can add an opaque fill when a utility window loses activation.
#[repr(C)]
struct Accent {
    state: u32,
    flags: u32,
    color: u32,
    animation: u32,
}

#[repr(C)]
struct Attribute {
    kind: u32,
    value: *mut c_void,
    size: usize,
}

pub(super) fn set_frost(hwnd: HWND, frost: Frost) -> bool {
    const WCA_ACCENT_POLICY: u32 = 19;
    type SetAttribute = unsafe extern "system" fn(HWND, *mut Attribute) -> i32;

    let mut accent = Accent {
        state: frost as u32,
        flags: 0,
        // Acrylic requires non-zero alpha. The lighter blur uses no native tint.
        color: if frost == Frost::Acrylic {
            0x01000000
        } else {
            0
        },
        animation: 0,
    };
    let mut data = Attribute {
        kind: WCA_ACCENT_POLICY,
        value: std::ptr::from_mut(&mut accent).cast(),
        size: std::mem::size_of::<Accent>(),
    };
    // SAFETY: resolve the optional user32 export at runtime. Both repr(C)
    // structures and the app's HWND are valid throughout this synchronous call.
    unsafe {
        let Ok(module) = GetModuleHandleW(w!("user32.dll")) else {
            return false;
        };
        let Some(set) = GetProcAddress(module, s!("SetWindowCompositionAttribute")) else {
            return false;
        };
        let set: SetAttribute = std::mem::transmute(set);
        set(hwnd, &mut data) != 0
    }
}

#[test]
fn transparent_and_opaque_endpoints_do_not_request_blur() {
    assert_eq!(material(false, 80), Frost::Off);
    assert_eq!(material(true, 0), Frost::Off);
    assert_eq!(material(true, 75), Frost::Acrylic);
    assert_eq!(material(true, 80), Frost::Blur);
    assert_eq!(material(true, 95), Frost::Blur);
    assert_eq!(material(true, 100), Frost::Off);
}
