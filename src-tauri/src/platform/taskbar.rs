use std::mem::size_of;

use windows::{
    core::{w, BOOL, PCWSTR},
    Win32::{
        Foundation::{HWND, LPARAM, RECT},
        Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONULL},
        UI::{
            HiDpi::GetDpiForWindow,
            Shell::{SHAppBarMessage, ABM_GETSTATE, ABM_GETTASKBARPOS, ABS_AUTOHIDE, APPBARDATA},
            WindowsAndMessaging::{
                EnumChildWindows, EnumWindows, FindWindowW, GetSystemMetrics, GetWindowRect,
                IsWindowVisible, SM_CMONITORS,
            },
        },
    },
};

const SAMPLE: &str = "13:50 武术";
// An experimental allocation, including the label padding.
const SAMPLE_WIDTH_DIP: u32 = 104;
const SAMPLE_HEIGHT_DIP: u32 = 24;
const EDGE_MARGIN_DIP: u32 = 8;

/// Read-only measurement for the primary shell taskbar. No window is created.
pub fn taskbar_probe() -> String {
    let monitors = unsafe { GetSystemMetrics(SM_CMONITORS) };
    let Ok(taskbar) = (unsafe { FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()) }) else {
        return fallback(&format!("{monitors} 屏 · 缩放未知"), "未找到主任务栏");
    };
    let dpi = unsafe { GetDpiForWindow(taskbar) };
    let scale = if dpi == 0 {
        "缩放未知".to_owned()
    } else {
        format!("{}%（{dpi} DPI）", (dpi * 100 + 48) / 96)
    };
    let monitor = unsafe { MonitorFromWindow(taskbar, MONITOR_DEFAULTTONULL) };
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if !unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        return fallback(
            &format!("{monitors} 屏 · {scale}"),
            "无法读取主任务栏所在屏幕",
        );
    }
    let screen = info.rcMonitor;
    let report = format!(
        "{monitors} 屏 · 主任务栏所在屏 {}×{} px · {scale}",
        width(screen),
        height(screen)
    );
    if dpi == 0 {
        return fallback(&report, "无法确定需要预留的物理像素");
    }

    match probe_geometry(taskbar, screen, dpi) {
        Ok((gap, needed)) if gap >= needed => fallback(
            &report,
            &format!(
                "几何候选空位 {gap} px，样例预留 {needed} px；Shell 合成布局、点击和重建仍待验证"
            ),
        ),
        Ok((gap, needed)) => fallback(
            &report,
            &format!("可见窗口之间最大空位 {gap} px，样例需要 {needed} px"),
        ),
        Err(reason) => fallback(&report, reason),
    }
}

fn fallback(screen: &str, reason: &str) -> String {
    format!("{screen} · 样例「{SAMPLE}」退回托盘 · {reason}")
}

fn probe_geometry(taskbar: HWND, screen: RECT, dpi: u32) -> Result<(i32, i32), &'static str> {
    let mut appbar = APPBARDATA {
        cbSize: size_of::<APPBARDATA>() as u32,
        hWnd: taskbar,
        ..Default::default()
    };
    if unsafe { SHAppBarMessage(ABM_GETSTATE, &mut appbar) } & ABS_AUTOHIDE as usize != 0 {
        return Err("任务栏已设为自动隐藏");
    }
    if !unsafe { IsWindowVisible(taskbar) }.as_bool() {
        return Err("任务栏当前不可见");
    }
    if unsafe { SHAppBarMessage(ABM_GETTASKBARPOS, &mut appbar) } == 0 {
        return Err("Shell 未返回任务栏边界");
    }
    let bar = appbar.rc;
    let mut window = RECT::default();
    if unsafe { GetWindowRect(taskbar, &mut window) }.is_err() || window != bar {
        return Err("Shell 边界和窗口位置无法相互验证");
    }
    if bar.left != screen.left
        || bar.right != screen.right
        || bar.top < screen.top
        || bar.bottom > screen.bottom
        || (bar.top != screen.top && bar.bottom != screen.bottom)
        || width(bar) <= height(bar)
    {
        return Err("任务栏为竖栏或未知布局");
    }
    if height(bar) < scale_dip(SAMPLE_HEIGHT_DIP, dpi) {
        return Err("任务栏高度不足以容纳样例");
    }

    let mut occupancy = Occupancy {
        taskbar,
        bounds: bar,
        intervals: Vec::new(),
        found_taskbar: false,
        reliable: true,
    };
    let data = LPARAM((&mut occupancy as *mut Occupancy) as isize);
    // EnumWindows is ordered from the top of Z-order. Windows below the taskbar do not occlude it.
    let _ = unsafe { EnumWindows(Some(collect_above_taskbar), data) };
    if !occupancy.found_taskbar || !occupancy.reliable {
        return Err("无法核对任务栏前方窗口的遮挡");
    }
    let before_children = occupancy.intervals.len();
    let _ = unsafe { EnumChildWindows(Some(taskbar), Some(collect_child), data) };
    if !occupancy.reliable || occupancy.intervals.len() == before_children {
        return Err("无法区分任务栏内部控件的占用范围");
    }
    if unsafe { GetWindowRect(taskbar, &mut window) }.is_err() || window != bar {
        return Err("测量时任务栏位置发生变化");
    }

    let margin = scale_dip(EDGE_MARGIN_DIP, dpi);
    let left = bar.left + margin;
    let right = bar.right - margin;
    let widest = widest_gap(left, right, margin, &mut occupancy.intervals);
    Ok((widest, scale_dip(SAMPLE_WIDTH_DIP, dpi)))
}

struct Occupancy {
    taskbar: HWND,
    bounds: RECT,
    intervals: Vec<(i32, i32)>,
    found_taskbar: bool,
    reliable: bool,
}

impl Occupancy {
    fn record(&mut self, hwnd: HWND) -> BOOL {
        if !unsafe { IsWindowVisible(hwnd) }.as_bool() {
            return true.into();
        }
        let mut rect = RECT::default();
        if unsafe { GetWindowRect(hwnd, &mut rect) }.is_err() {
            self.reliable = false;
            return false.into();
        }
        if rect.top < self.bounds.bottom && self.bounds.top < rect.bottom && height(rect) > 0 {
            let left = rect.left.max(self.bounds.left);
            let right = rect.right.min(self.bounds.right);
            if left < right {
                self.intervals.push((left, right));
            }
        }
        true.into()
    }
}

unsafe extern "system" fn collect_above_taskbar(hwnd: HWND, data: LPARAM) -> BOOL {
    let occupancy = unsafe { &mut *(data.0 as *mut Occupancy) };
    if hwnd == occupancy.taskbar {
        occupancy.found_taskbar = true;
        return false.into();
    }
    occupancy.record(hwnd)
}

unsafe extern "system" fn collect_child(hwnd: HWND, data: LPARAM) -> BOOL {
    unsafe { &mut *(data.0 as *mut Occupancy) }.record(hwnd)
}

fn widest_gap(left: i32, right: i32, margin: i32, intervals: &mut [(i32, i32)]) -> i32 {
    if left >= right {
        return 0;
    }
    intervals.sort_unstable();
    let mut covered = left;
    let mut widest = 0;
    for &(start, end) in intervals.iter() {
        let start = (start - margin).clamp(left, right);
        let end = (end + margin).clamp(left, right);
        widest = widest.max(start - covered);
        covered = covered.max(end);
    }
    widest.max(right - covered)
}

fn scale_dip(dip: u32, dpi: u32) -> i32 {
    (dip * dpi).div_ceil(96) as i32
}

fn width(rect: RECT) -> i32 {
    rect.right - rect.left
}

fn height(rect: RECT) -> i32 {
    rect.bottom - rect.top
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_overlapping_occupancy_with_margins() {
        let mut occupied = [(145, 200), (0, 25), (115, 155)];
        assert_eq!(widest_gap(8, 192, 8, &mut occupied), 74);
    }

    #[test]
    fn full_width_container_leaves_no_gap() {
        assert_eq!(widest_gap(-992, -8, 8, &mut [(-1000, 0), (-100, -25)]), 0);
    }

    #[test]
    fn reserve_grows_at_larger_scaling() {
        assert_eq!(scale_dip(SAMPLE_WIDTH_DIP, 96), 104);
        assert_eq!(scale_dip(SAMPLE_WIDTH_DIP, 120), 130);
        assert_eq!(scale_dip(SAMPLE_WIDTH_DIP, 144), 156);
    }
}
