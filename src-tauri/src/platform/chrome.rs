use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM},
    Graphics::Gdi::{
        CreateRoundRectRgn, DeleteObject, RedrawWindow, SetWindowRgn, RDW_ALLCHILDREN, RDW_ERASE,
        RDW_FRAME, RDW_INVALIDATE, RDW_UPDATENOW,
    },
    UI::{
        HiDpi::GetDpiForWindow,
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            GetClientRect, GetWindowLongW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
            IsZoomed, SetForegroundWindow, SetWindowLongW, SetWindowPos, GWL_EXSTYLE, GWL_STYLE,
            STYLESTRUCT, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
            WM_DPICHANGED, WM_EXITSIZEMOVE, WM_NCACTIVATE, WM_NCDESTROY, WM_NCPAINT, WM_SIZE,
            WM_STYLECHANGING, WS_CAPTION, WS_EX_WINDOWEDGE, WS_MAXIMIZEBOX, WS_MINIMIZEBOX,
            WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
        },
    },
};

fn frameless(style: u32, index: i32, widget: bool) -> u32 {
    if index == GWL_EXSTYLE.0 {
        return style & !WS_EX_WINDOWEDGE.0;
    }
    let mut remove = WS_CAPTION;
    if widget {
        remove |= WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_THICKFRAME;
    }
    (style & !remove.0) | WS_POPUP.0
}

// A single native region clips the material, WebView and resize surface together.
pub(crate) fn round(hwnd: HWND, width: i32, height: i32, diameter: i32) -> bool {
    if width <= 0 || height <= 0 {
        return false;
    }
    unsafe {
        let region = CreateRoundRectRgn(0, 0, width + 1, height + 1, diameter, diameter);
        if region.is_invalid() {
            return false;
        }
        if SetWindowRgn(hwnd, Some(region), true) == 0 {
            // Ownership passes to Windows only on success.
            let _ = DeleteObject(region.into());
            return false;
        }
    }
    true
}

// Refresh the child surfaces too. Invalidating just the host can leave the
// old scrollbar corner visible through a transparent WebView.
pub(crate) fn repaint(hwnd: HWND) {
    unsafe {
        if IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() {
            let _ = RedrawWindow(
                Some(hwnd),
                None,
                None,
                RDW_INVALIDATE | RDW_ERASE | RDW_FRAME | RDW_ALLCHILDREN | RDW_UPDATENOW,
            );
        }
    }
}

fn shape_main(hwnd: HWND) {
    unsafe {
        if IsIconic(hwnd).as_bool() {
            return;
        }
        if IsZoomed(hwnd).as_bool() {
            let _ = SetWindowRgn(hwnd, None, true);
            return;
        }
        let mut rect = RECT::default();
        if GetClientRect(hwnd, &mut rect).is_ok() {
            let dpi = GetDpiForWindow(hwnd).max(96);
            round(hwnd, rect.right, rect.bottom, ((32 * dpi + 48) / 96) as i32);
        }
    }
}

pub(crate) fn attach(hwnd: HWND, widget: bool) -> windows::core::Result<()> {
    // Tao keeps WS_CAPTION on undecorated top-level windows and can rebuild
    // the styles on show/restore. Strip it before DWM first paints our frame.
    // SAFETY: called once, on the owner thread, for our own top-level HWND.
    unsafe {
        SetWindowSubclass(hwnd, Some(chrome), 1, usize::from(widget)).ok()?;
        for index in [GWL_STYLE, GWL_EXSTYLE] {
            let style = GetWindowLongW(hwnd, index) as u32;
            let next = frameless(style, index.0, widget);
            if next != style {
                SetWindowLongW(hwnd, index, next as i32);
            }
        }
        SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
        )?;
        if !widget {
            shape_main(hwnd);
        }
        Ok(())
    }
}

unsafe extern "system" fn chrome(
    hwnd: HWND,
    message: u32,
    w: WPARAM,
    l: LPARAM,
    id: usize,
    widget: usize,
) -> LRESULT {
    if message == WM_STYLECHANGING && l.0 != 0 {
        let index = w.0 as i32;
        if index == GWL_STYLE.0 || index == GWL_EXSTYLE.0 {
            // Windows supplies a writable STYLESTRUCT for this message only.
            let change = &mut *(l.0 as *mut STYLESTRUCT);
            change.styleNew = frameless(change.styleNew, index, widget != 0);
        }
    }
    if message == WM_NCPAINT {
        return LRESULT(0);
    }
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
    let result = DefSubclassProc(hwnd, message, w, param);
    if widget == 0 && matches!(message, WM_SIZE | WM_DPICHANGED) {
        shape_main(hwnd);
    }
    if matches!(message, WM_NCACTIVATE | WM_EXITSIZEMOVE | WM_DPICHANGED) {
        repaint(hwnd);
    }
    result
}

#[test]
fn restoring_styles_keeps_windows_frameless_and_main_resizable() {
    use windows::Win32::UI::WindowsAndMessaging::{WS_EX_TOPMOST, WS_VISIBLE};
    let main = WS_VISIBLE | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU;
    let restored = (main | WS_CAPTION).0;
    assert_eq!(frameless(restored, GWL_STYLE.0, false), (main | WS_POPUP).0);
    assert_eq!(
        frameless(restored, GWL_STYLE.0, true),
        (WS_VISIBLE | WS_POPUP).0
    );
    assert_eq!(
        frameless((WS_EX_WINDOWEDGE | WS_EX_TOPMOST).0, GWL_EXSTYLE.0, true),
        WS_EX_TOPMOST.0
    );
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
