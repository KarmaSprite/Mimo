use std::mem::size_of;

use windows::{
    core::{Error, HRESULT},
    Win32::{
        Foundation::{ERROR_TIMEOUT, E_ACCESSDENIED, E_POINTER, HWND, WAIT_TIMEOUT},
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_MULTITHREADED,
        },
        UI::{
            Accessibility::{
                CUIAutomation8, IUIAutomation2, IUIAutomationElement, IUIAutomationTextPattern,
                SupportedTextSelection_None, UIA_TextPatternId, UIA_E_TIMEOUT,
            },
            WindowsAndMessaging::{
                GetAncestor, GetClassNameW, GetForegroundWindow, GetGUIThreadInfo,
                GetWindowDisplayAffinity, GetWindowLongW, GetWindowThreadProcessId, ES_PASSWORD,
                GA_ROOT, GUITHREADINFO, GWL_STYLE,
            },
        },
    },
};

use super::Capture;

const MAX_SELECTION_UNITS: usize = 4096;
const PROVIDER_TIMEOUT_MS: u32 = 350;
const MAX_ANCESTORS: usize = 16;

pub fn foreground() -> Option<isize> {
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.0.is_null() {
        return None;
    }
    let mut pid = 0;
    let thread = unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    (thread != 0 && pid != 0 && pid != std::process::id()).then_some(hwnd.0 as isize)
}

/// Run on a dedicated worker thread. The caller owns the overall deadline.
pub fn capture(hwnd: isize) -> Capture {
    capture_selection(HWND(hwnd as _)).unwrap_or_else(|status| status)
}

fn capture_selection(hwnd: HWND) -> Result<Capture, Capture> {
    let native_before = native_focus(hwnd)?;
    let _apartment = ComApartment::enter().map_err(capture_error)?;
    let automation: IUIAutomation2 =
        unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) }
            .map_err(capture_error)?;
    unsafe {
        automation.SetAutoSetFocus(false).map_err(capture_error)?;
        automation
            .SetConnectionTimeout(PROVIDER_TIMEOUT_MS)
            .map_err(capture_error)?;
        automation
            .SetTransactionTimeout(PROVIDER_TIMEOUT_MS)
            .map_err(capture_error)?;
    }

    let element = unsafe { automation.GetFocusedElement() }.map_err(capture_error)?;
    check_element(&automation, &element, hwnd)?;
    let pattern: IUIAutomationTextPattern =
        unsafe { element.GetCurrentPatternAs(UIA_TextPatternId) }.map_err(capture_error)?;
    if unsafe { pattern.SupportedTextSelection() }.map_err(capture_error)?
        == SupportedTextSelection_None
    {
        return Err(Capture::Unsupported);
    }
    let selection = match unsafe { pattern.GetSelection() } {
        Ok(selection) => selection,
        // The bindings return E_POINTER for a successful COM call with a null range array.
        Err(error) if error.code() == E_POINTER => return Ok(Capture::Empty),
        Err(error) => return Err(capture_error(error)),
    };
    let count = unsafe { selection.Length() }.map_err(capture_error)?;
    let range = match count {
        0 => return Ok(Capture::Empty),
        1 => unsafe { selection.GetElement(0) }.map_err(capture_error)?,
        _ => return Err(Capture::Unsupported),
    };

    recheck_focus(&automation, &element, hwnd, native_before)?;
    let text = unsafe { range.GetText(MAX_SELECTION_UNITS as i32) }.map_err(capture_error)?;
    recheck_focus(&automation, &element, hwnd, native_before)?;
    Ok(bounded_text(&text))
}

fn native_focus(hwnd: HWND) -> Result<HWND, Capture> {
    if foreground() != Some(hwnd.0 as isize) {
        return Err(Capture::Unsupported);
    }
    let mut affinity = 0;
    if unsafe { GetWindowDisplayAffinity(hwnd, &mut affinity) }.is_ok() && affinity != 0 {
        return Err(Capture::Protected);
    }

    let thread = unsafe { GetWindowThreadProcessId(hwnd, None) };
    if thread == 0 {
        return Err(Capture::Unsupported);
    }
    let mut info = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    unsafe { GetGUIThreadInfo(thread, &mut info) }.map_err(capture_error)?;
    let focus = info.hwndFocus;
    if !same_root(focus, hwnd) {
        return Err(Capture::Unsupported);
    }

    let mut class_name = [0; 256];
    let size = unsafe { GetClassNameW(focus, &mut class_name) };
    if size <= 0 {
        return Err(Capture::Unsupported);
    }
    let class_name = String::from_utf16_lossy(&class_name[..size as usize]).to_ascii_lowercase();
    if (class_name == "edit" || class_name.starts_with("richedit"))
        && (unsafe { GetWindowLongW(focus, GWL_STYLE) } & ES_PASSWORD) != 0
    {
        return Err(Capture::Protected);
    }
    Ok(focus)
}

fn same_root(candidate: HWND, hwnd: HWND) -> bool {
    !candidate.0.is_null() && unsafe { GetAncestor(candidate, GA_ROOT) } == hwnd
}

fn check_element(
    automation: &IUIAutomation2,
    focus: &IUIAutomationElement,
    hwnd: HWND,
) -> Result<(), Capture> {
    check_password(focus)?;
    if !unsafe { focus.CurrentHasKeyboardFocus() }
        .map_err(capture_error)?
        .as_bool()
    {
        return Err(Capture::Unsupported);
    }

    let mut element = focus.clone();
    let walker = unsafe { automation.RawViewWalker() }.map_err(capture_error)?;
    for _ in 0..MAX_ANCESTORS {
        let native = unsafe { element.CurrentNativeWindowHandle() }.map_err(capture_error)?;
        if !native.0.is_null() {
            return if same_root(native, hwnd) {
                Ok(())
            } else {
                Err(Capture::Unsupported)
            };
        }
        element = unsafe { walker.GetParentElement(&element) }.map_err(capture_error)?;
        check_password(&element)?;
    }
    Err(Capture::Unsupported)
}

fn recheck_focus(
    automation: &IUIAutomation2,
    element: &IUIAutomationElement,
    hwnd: HWND,
    native_before: HWND,
) -> Result<(), Capture> {
    if native_focus(hwnd)? != native_before {
        return Err(Capture::Unsupported);
    }
    let current = unsafe { automation.GetFocusedElement() }.map_err(capture_error)?;
    if !unsafe { automation.CompareElements(element, &current) }
        .map_err(capture_error)?
        .as_bool()
    {
        return Err(Capture::Unsupported);
    }
    check_password(&current)?;
    if foreground() != Some(hwnd.0 as isize) {
        return Err(Capture::Unsupported);
    }
    Ok(())
}

fn check_password(element: &IUIAutomationElement) -> Result<(), Capture> {
    if unsafe { element.CurrentIsPassword() }
        .map_err(capture_error)?
        .as_bool()
    {
        return Err(Capture::Protected);
    }
    Ok(())
}

fn bounded_text(units: &[u16]) -> Capture {
    let mut end = units.len().min(MAX_SELECTION_UNITS);
    if end == MAX_SELECTION_UNITS && (0xd800..=0xdbff).contains(&units[end - 1]) {
        end -= 1;
    }
    if end == 0 {
        Capture::Empty
    } else {
        Capture::Selected(String::from_utf16_lossy(&units[..end]))
    }
}

fn capture_error(error: Error) -> Capture {
    const UIA_TIMEOUT: HRESULT = HRESULT(UIA_E_TIMEOUT as i32);
    const WIN32_TIMEOUT: HRESULT = HRESULT::from_win32(ERROR_TIMEOUT.0);
    const WAIT_TIMEOUT_ERROR: HRESULT = HRESULT::from_win32(WAIT_TIMEOUT.0);

    match error.code() {
        E_ACCESSDENIED => Capture::Protected,
        UIA_TIMEOUT | WIN32_TIMEOUT | WAIT_TIMEOUT_ERROR => Capture::Timeout,
        _ => Capture::Unsupported,
    }
}

struct ComApartment;

impl ComApartment {
    fn enter() -> windows::core::Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
        Ok(Self)
    }
}

impl Drop for ComApartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selection_keeps_spaces_and_line_breaks() {
        let selected = "  13:50 武术\r\n";
        assert_eq!(bounded_text(&[]), Capture::Empty);
        assert_eq!(
            bounded_text(&selected.encode_utf16().collect::<Vec<_>>()),
            Capture::Selected(selected.into())
        );
    }

    #[test]
    fn selection_limit_does_not_split_surrogates() {
        let prefix = "字".repeat(MAX_SELECTION_UNITS - 1);
        let units: Vec<_> = format!("{prefix}🙂议程").encode_utf16().collect();
        assert_eq!(bounded_text(&units), Capture::Selected(prefix));
    }

    #[test]
    fn selection_debug_hides_original_text() {
        assert_eq!(
            format!("{:?}", Capture::Selected("13:50 武术".into())),
            "Selected(<redacted>)"
        );
    }

    #[test]
    fn errors_distinguish_protection_and_timeout() {
        assert_eq!(
            capture_error(Error::from_hresult(E_ACCESSDENIED)),
            Capture::Protected
        );
        assert_eq!(
            capture_error(Error::from_hresult(HRESULT(UIA_E_TIMEOUT as i32))),
            Capture::Timeout
        );
    }
}
