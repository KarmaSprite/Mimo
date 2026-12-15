use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            GetWindowThreadProcessId, IsWindowVisible, SetForegroundWindow, WM_NCACTIVATE,
            WM_NCDESTROY,
        },
    },
};

pub(crate) fn attach(hwnd: HWND) -> windows::core::Result<()> {
    // This is called on the owner thread, once per undecorated top-level window.
    unsafe { SetWindowSubclass(hwnd, Some(chrome), 1, 0).ok() }
}

unsafe extern "system" fn chrome(
    hwnd: HWND,
    message: u32,
    w: WPARAM,
    l: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    if message == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(chrome), id);
    }
    // Keep Tao's activation bookkeeping. -1 tells DefWindowProc not to
    // redraw a legacy caption over the WebView when activation changes.
    let param = if message == WM_NCACTIVATE {
        LPARAM(-1)
    } else {
        l
    };
    DefSubclassProc(hwnd, message, w, param)
}

pub(crate) fn origin() -> Option<(isize, u32)> {
    let id = super::foreground()?;
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(HWND(id as _), Some(&mut pid)) };
    (pid != 0).then_some((id, pid))
}

pub(crate) fn return_to((id, expected): (isize, u32)) {
    let hwnd = HWND(id as _);
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == expected && IsWindowVisible(hwnd).as_bool() {
            let _ = SetForegroundWindow(hwnd);
        }
    }
}
