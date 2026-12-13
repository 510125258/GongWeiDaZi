//! **无边框窗口全屏**（用户口径 2026-10-17：「需要走『无边框窗口全屏』」）。
//!
//! 为什么不用 wry 的 DOM 全屏转换：tao 在「最大化 + 全屏」叠加时，`WM_NCCALCSIZE` 会把客户区
//! 按工作区裁一刀——窗口 1080、WebView 仍 1032，底部留下一条任务栏高度的黑带。旧办法是**先
//! 退出最大化**再全屏，代价是窗口先缩回普通尺寸、再撑满（用户看到的「先缩小再全屏」）。
//!
//! 这里绕开那套转换：直接把窗口改成**无边框 + 铺满整个显示器 + 置顶**（WS_POPUP，位置取
//! `rcMonitor` 而不是工作区），WebView 跟着窗口一起变成 1920×1080；退出时按进入前保存的
//! `WINDOWPLACEMENT` 还原（原来最大化就还回最大化）。全程没有「还原到普通尺寸」这一步，
//! 所以既没有缩放动画，也不会留黑带。
//!
//! JS 侧用 `sp-app-fullscreen` 这个类把目标容器铺满视口（见 `lib/fullscreen.ts`），
//! 窗口尺寸这一层由这里负责；退出时 JS 再调 `exit_borderless_fullscreen`。
//! **不碰 DOM 全屏**：一碰，tauri-runtime-wry 就会在同一条消息循环里按它自己记的几何还原窗口，
//! 和这边的还原抢着写（见 `lib/fullscreen.ts` 顶部那段）。
#![cfg_attr(not(windows), allow(unused_variables, dead_code))]

#[cfg(windows)]
mod imp {
    use std::mem::size_of;
    use std::sync::Mutex;

    use tauri::WebviewWindow;
    use windows::Win32::Foundation::{HWND, POINT, RECT};
    use windows::Win32::Graphics::Gdi::{
        ClientToScreen, GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClientRect, GetWindowLongPtrW, GetWindowPlacement, GetWindowRect, SetWindowLongPtrW,
        SetWindowPlacement, SetWindowPos, ShowWindow, GWL_EXSTYLE, GWL_STYLE, HWND_NOTOPMOST,
        HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER,
        SWP_NOSIZE, SWP_SHOWWINDOW, SW_SHOW, SW_SHOWNORMAL, WINDOWPLACEMENT,
        WINDOWPLACEMENT_FLAGS, WINDOW_EX_STYLE, WINDOW_STYLE, WS_CLIPCHILDREN, WS_CLIPSIBLINGS,
        WS_EX_APPWINDOW, WS_MAXIMIZE, WS_MINIMIZE, WS_OVERLAPPEDWINDOW, WS_POPUP, WS_VISIBLE,
    };

    #[derive(Clone, Copy)]
    struct Saved {
        placement: WINDOWPLACEMENT,
        style: isize,
        exstyle: isize,
    }

    static SAVED: Mutex<Option<Saved>> = Mutex::new(None);

    fn hwnd_of(window: &WebviewWindow) -> Result<HWND, String> {
        window.hwnd().map_err(|e| e.to_string())
    }

    pub fn enter(window: &WebviewWindow) -> Result<(), String> {
        let hwnd = hwnd_of(window)?;
        let mut slot = SAVED.lock().map_err(|e| e.to_string())?;
        if slot.is_some() {
            return Ok(()); // 已经在无边框全屏里：换目标由 JS 侧把类名挪过去
        }
        unsafe {
            let mut placement = WINDOWPLACEMENT::default();
            placement.length = size_of::<WINDOWPLACEMENT>() as u32;
            GetWindowPlacement(hwnd, &mut placement)
                .map_err(|e| format!("GetWindowPlacement 失败: {e}"))?;
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            let exstyle = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO::default();
            info.cbSize = size_of::<MONITORINFO>() as u32;
            if !GetMonitorInfoW(monitor, &mut info).as_bool() {
                return Err("GetMonitorInfoW 失败".into());
            }
            let r = info.rcMonitor;
            // 最大化中的窗口光清 WS_MAXIMIZE **不够**：Windows 内部仍按最大化摆放，客户区
            // 会停在 1904×1071（少掉一圈不可见边框），WebView 跟着铺不满。
            // 先用**一次 SetWindowPlacement** 把「退出最大化」与「落到整块显示器」合成一个
            // 动作：showCmd 写 SW_SHOWNORMAL、rcNormalPosition 直接写显示器矩形。它没有
            // ShowWindow(SW_RESTORE) 的还原动画，所以看不到「先缩小」。之后才是改样式与
            // SetWindowPos；那一步留下的不可见边框由下面的补偿量兜住。
            let mut target = placement;
            target.showCmd = SW_SHOWNORMAL.0 as u32;
            target.flags = WINDOWPLACEMENT_FLAGS::default();
            target.rcNormalPosition = r;
            SetWindowPlacement(hwnd, &target)
                .map_err(|e| format!("SetWindowPlacement 失败: {e}"))?;
            // WS_POPUP：没有标题栏/边框；位置与大小取**整个显示器**（rcMonitor，不是工作区），
            // 再置顶 ⇒ 任务栏那一块也被盖住。原 WS_MAXIMIZE/WS_MINIMIZE 必须清掉，
            // 否则 SetWindowPos 仍按最大化/最小化语义走、尺寸不生效。
            let base = (style as u32)
                & !(WS_OVERLAPPEDWINDOW.0 | WS_MAXIMIZE.0 | WS_MINIMIZE.0 | WS_VISIBLE.0);
            let popup = WINDOW_STYLE(
                base | WS_POPUP.0 | WS_VISIBLE.0 | WS_CLIPSIBLINGS.0 | WS_CLIPCHILDREN.0,
            );
            let ex = WINDOW_EX_STYLE((exstyle as u32) | WS_EX_APPWINDOW.0);
            SetWindowLongPtrW(hwnd, GWL_STYLE, popup.0 as isize);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex.0 as isize);
            SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                r.left,
                r.top,
                r.right - r.left,
                r.bottom - r.top,
                SWP_FRAMECHANGED | SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            )
            .map_err(|e| format!("SetWindowPos 失败: {e}"))?;
            // Windows 11 即使 WS_POPUP 也会给窗口留一圈不可见边框（实测窗口 1920×1080、
            // 客户区只有 1904×1071，WebView 跟着少 16×9）。这里量一次实际差值，把窗口
            // 放大同样的量、位置外移同样的偏移，让**客户区**正好等于整块显示器。
            let mut wr = RECT::default();
            let mut cr = RECT::default();
            if GetWindowRect(hwnd, &mut wr).is_ok() && GetClientRect(hwnd, &mut cr).is_ok() {
                let mut origin = POINT::default();
                let _ = ClientToScreen(hwnd, &mut origin);
                let extra_w = (wr.right - wr.left) - cr.right;
                let extra_h = (wr.bottom - wr.top) - cr.bottom;
                if extra_w != 0 || extra_h != 0 {
                    let _ = SetWindowPos(
                        hwnd,
                        Some(HWND_TOPMOST),
                        r.left - (origin.x - wr.left),
                        r.top - (origin.y - wr.top),
                        (r.right - r.left) + extra_w,
                        (r.bottom - r.top) + extra_h,
                        SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                    );
                }
            }
            *slot = Some(Saved { placement, style, exstyle });
        }
        Ok(())
    }

    pub fn exit(window: &WebviewWindow) -> Result<(), String> {
        let hwnd = hwnd_of(window)?;
        let saved = SAVED.lock().map_err(|e| e.to_string())?.take();
        let Some(saved) = saved else {
            return Ok(());
        };
        unsafe {
            SetWindowLongPtrW(hwnd, GWL_STYLE, saved.style);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, saved.exstyle);
            // 先摘掉置顶、刷新边框，再按进入前那份 placement 还原（原最大化会回到最大化）。
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_NOTOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_NOOWNERZORDER,
            );
            SetWindowPlacement(hwnd, &saved.placement)
                .map_err(|e| format!("SetWindowPlacement 失败: {e}"))?;
            let _ = ShowWindow(hwnd, SW_SHOW);
        }
        Ok(())
    }
}

#[tauri::command]
pub fn enter_borderless_fullscreen(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    {
        imp::enter(&window)
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Ok(())
    }
}

#[tauri::command]
pub fn exit_borderless_fullscreen(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    {
        imp::exit(&window)
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Ok(())
    }
}
