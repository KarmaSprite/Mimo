use super::with;
use std::ffi::c_void;
use windows::{
    core::{s, w},
    Win32::{
        Foundation::HWND,
        Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE,
            DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND, DWMWCP_ROUND,
        },
        System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
    },
};

use tauri::{AppHandle, Manager};

pub(super) fn sync(app: &AppHandle, frost: bool) {
    if with(app, |state| state.blur == Some(frost)) {
        return;
    }
    for label in ["main", "quick"] {
        let Some(window) = app.get_webview_window(label) else {
            return;
        };
        let Ok(handle) = window.hwnd() else {
            return;
        };
        let hwnd = HWND(handle.0);
        // Keep the WebView's transparent surface when the compositor declines the effect.
        if !set_frost(hwnd, frost) && frost {
            set_frost(hwnd, false);
        }
        // The floating window already has its own DPI-aware clipping region.
        let corners = if label == "main" {
            DWMWCP_ROUND
        } else {
            DWMWCP_DONOTROUND
        };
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
    with(app, |state| state.blur = Some(frost));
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

fn set_frost(hwnd: HWND, enabled: bool) -> bool {
    const WCA_ACCENT_POLICY: u32 = 19;
    const ACCENT_ENABLE_ACRYLICBLURBEHIND: u32 = 4;
    const ACCENT_DISABLED: u32 = 0;
    type SetAttribute = unsafe extern "system" fn(HWND, *mut Attribute) -> i32;

    let mut accent = Accent {
        state: if enabled {
            ACCENT_ENABLE_ACRYLICBLURBEHIND
        } else {
            ACCENT_DISABLED
        },
        flags: 0,
        // Windows requires non-zero alpha for this effect. CSS owns the tint.
        color: if enabled { 0x01000000 } else { 0 },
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
