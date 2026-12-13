"""WPS 表格 COM 适配器：正常启动（完整标题栏）+ 短暂 COM 验证后立即释放。

WPS 的两个坑（相对 Excel）：
1. 纯 COM `Dispatch` 拉起的实例走「自动化启动路径」，自绘标题栏不渲染（顶部空白、无最小化/关闭按钮）。
   → 必须用 `os.startfile(path)` 走正常启动路径。
2. 任何外部 COM 引用被持有，用户点 × 关闭窗口会**卡死**（WPS 等待客户端释放引用）。
   → 只 `GetObject(path)` 短暂挂上验证/取标题/激活，随后立即 `del + gc.collect()` 释放。

- 打开：`os.startfile(path)` 正常拉起（文件已在 WPS 打开时自动激活已有窗口，不叠 tab）；
  `GetObject(path)` 经 ROT 挂到 SDI 独立进程里的 Workbook 验证。
- 生命周期：不持久持有引用 → 无 `_probe`；`close()` 附上即放，best-effort 关闭工作簿。
- ProgID（仅用于检测安装）：`KET.Application`（新版）→ `ET.Application`（旧版）→ `WPS.ET`。
"""
from __future__ import annotations

import gc
import os
import time

from .base import (
    FAMILY_SHEET,
    COM_AVAILABLE,
    ComAdapter,
    ComError,
    _ensure_window_visible,
    _maximize_window_titled_async,
    _progid_registered,
    _strip_zone_identifier,
    _wait_file_ready,
    run_snippet,
    snapshot_workbook,
)

_WPS_PROGIDS = ("KET.Application", "ET.Application", "WPS.ET")


class WpsAdapter(ComAdapter):
    engine_name = "wps"
    family = FAMILY_SHEET

    def __init__(self) -> None:
        self._last_path: str | None = None

    @classmethod
    def installed(cls) -> bool:
        return any(_progid_registered(p) for p in _WPS_PROGIDS)

    def _try_attach_open(self, path: str):
        """若文件已开在 WPS（ROT 可挂到）→ 返回该工作簿；否则 None。

        仅当 WPS 已在运行（GetActiveObject 成功）才尝试 GetObject——对「未打开」的文件
        GetObject 会**自动拉起一个自动化实例**（秒级、窗口不完整、Visible=False）。
        已打开的文件 GetObject 毫秒级返回 → 直接附着（不重复 startfile，避免 WPS 弹「文件正在使用」）；
        自动拉起的实例用 `_ensure_window_visible` 补全成完整窗口，直接作为本次打开（**不再**
        Close + startfile 重复开，否则两个 WPS 实例互相冲突仍会弹窗）。
        """
        import time
        import win32com.client

        for prog_id in _WPS_PROGIDS:
            try:
                win32com.client.GetActiveObject(prog_id)
            except Exception:
                continue
            t0 = time.time()
            try:
                wb = win32com.client.GetObject(path)
            except Exception:
                continue
            if time.time() - t0 >= 0.3:
                # 自动拉起的自动化实例：补全窗口，直接作为本次打开
                try:
                    _ensure_window_visible(wb.Application)
                except Exception:
                    pass
            return wb
        return None

    def _attach_or_start(self, path: str):
        """附着已打开的工作簿；未打开则 os.startfile 正常拉起（完整标题栏）后轮询 GetObject（SDI/ROT）。

        文件已在 WPS 打开时**不再 startfile**（WPS 会弹「文件正在使用」）。open() 与 real_exec() 共用。
        """
        import win32com.client

        if not os.path.isfile(path):
            raise ComError(f"文件不存在: {path}")
        _strip_zone_identifier(path)  # 剥 Mark of the Web，防安全提示/保护视图
        # 已开在 WPS → 直接附着（不 startfile），避免「文件正在使用」弹窗
        wb = self._try_attach_open(path)
        if wb is not None:
            return wb
        _wait_file_ready(path)  # 等写入/杀毒释放句柄，防「文件被占用」
        try:
            os.startfile(path)
        except OSError as e:
            raise ComError(f"启动 WPS 失败: {e}") from e
        deadline = time.time() + 20
        while time.time() < deadline:
            try:
                return win32com.client.GetObject(path)
            except Exception:
                time.sleep(0.5)
        raise ComError("WPS 打开文件超时（应用未启动或版本不兼容）")

    def open(self, path: str) -> dict:
        """纯 startfile 打开（等同用户直接双击，**零 COM 交互**）。

        GetObject/COM 附着会让 WPS 视为「被另一个程序占用」而弹「文件正在使用，只读/通知/取消」——
        直接双击无 COM 不弹。real-exec（脚本）才走 GetObject 附着，仅执行时需要。
        """
        if not COM_AVAILABLE:
            raise ComError("本机未安装 pywin32（COM 不可用）")
        self._last_path = path
        _strip_zone_identifier(path)
        _wait_file_ready(path, timeout=5.0)
        try:
            os.startfile(path)
        except OSError as e:
            raise ComError(f"启动 WPS 失败: {e}") from e
        # 这条链**零 COM**，所以窗口尺寸只能在这里用 Win32 管（用户口径：启动就最大化）。
        # 用**去后缀的主名**匹配标题：WPS 标题形如「<文件名> - WPS Office」，但版本不同后缀未必带。
        # 后台线程里做：窗口要等 WPS 起来才存在，别让「打开」这个请求干等（最多 8 秒）。
        # 用**去后缀的主名**匹配标题：「<文件名> - WPS Office」，但版本不同后缀未必带。
        _maximize_window_titled_async(os.path.splitext(os.path.basename(path))[0])
        return {"ok": True, "engine": "wps", "title": os.path.basename(path)}

    def real_exec(self, path: str, code: str) -> dict:
        """在已打开的工作簿上执行 AI 脚本（瞬时附着路径，遵守关闭卡死约束）。"""
        if not COM_AVAILABLE:
            raise ComError("本机未安装 pywin32（COM 不可用）")
        self._last_path = path
        wb = None
        app = None
        try:
            wb = self._attach_or_start(path)
            try:
                app = wb.Application
                app.DisplayAlerts = False
            except Exception:
                app = None
            res = run_snippet(code, app, wb)
            # 激活工作簿并前置，让用户看到执行结果
            try:
                wb.Activate()
                if app is not None:
                    app.Activate()
            except Exception:
                pass
            return res
        finally:
            # 关键：立即释放 COM 引用——持有会让用户点 × 关闭 WPS 卡死
            app = None
            wb = None
            gc.collect()

    def snapshot(self, path: str, max_rows: int = 50) -> list[dict]:
        """读用户此刻开着的那份工作簿（只读，不改文件、不激活窗口）。

        ⚠️ 同样受「持有引用会卡死关闭」那条约束：读完立刻 `del + gc.collect()`。
        """
        if not COM_AVAILABLE:
            raise ComError("本机未安装 pywin32（COM 不可用）")
        self._last_path = path
        wb = None
        try:
            wb = self._attach_or_start(path)
            return snapshot_workbook(wb, max_rows)
        finally:
            wb = None
            gc.collect()

    def alive(self) -> bool:
        """WPS 打开的文件窗口是否仍可见（可见窗口标题含文件名）。

        两个坑都来自「只看进程/GetActiveObject」：
        1. SDI 冷启动时 GetActiveObject 找不到 → 误判「死亡」→ 打开后按钮被复位（上一版已修）；
        2. 用户关掉 WPS 窗口后 wps.exe/aspcenter 等**后台进程仍残留** → 误判「存活」→ 按钮不复位、
           伴随窗不自动关。
        改按可见窗口探测：WPS 打开的文件标题形如「职工信息.xlsx - WPS Office」，只要有可见窗口标题
        含文件名 → 存活（与 Excel 持实例的 Visible 语义一致）。

        性能红线：本方法在**单线程 COM worker** 上被前端双轮询（主窗 + 伴随窗，各 1.5s）调用。
        早期实现用两次 `tasklist` 子进程取 wps/et PID，单次耗时 ~1.2s，双轮询即把 worker 占满 →
        `submit_timeout` 撞 3s 上限 → 判活被误判为 False → 伴随窗打开约 5s 自关。故改走
        `QueryFullProcessImageNameW` 直接取窗口属主进程名（无子进程，单次 ~ms）。
        """
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        user32.IsWindowVisible.argtypes = [wintypes.HWND]
        user32.IsWindowVisible.restype = wintypes.BOOL
        user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user32.GetWindowThreadProcessId.restype = wintypes.DWORD
        user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        user32.GetWindowTextW.restype = ctypes.c_int
        user32.EnumWindows.argtypes = [ctypes.c_void_p, wintypes.LPARAM]
        user32.EnumWindows.restype = wintypes.BOOL
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.QueryFullProcessImageNameW.argtypes = [
            wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)
        ]
        kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        _WPS_EXES = ("wps.exe", "et.exe")

        def _window_exe(pid: int) -> str:
            """窗口属主进程镜像名（小写 basename）；取不到返回 ''.无子进程开销。"""
            h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if not h:
                return ""
            try:
                buf = ctypes.create_unicode_buffer(260)
                size = wintypes.DWORD(260)
                if kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
                    return os.path.basename(buf.value).lower()
            finally:
                kernel32.CloseHandle(h)
            return ""

        target = os.path.basename(self._last_path).lower() if self._last_path else None
        found = [False]

        def cb(hwnd, _lparam):
            if not user32.IsWindowVisible(hwnd):
                return True
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if _window_exe(pid.value) not in _WPS_EXES:
                return True
            if target is None:
                found[0] = True
                return False
            buf = ctypes.create_unicode_buffer(512)
            user32.GetWindowTextW(hwnd, buf, 512)
            if target in buf.value.lower():
                found[0] = True
                return False
            return True

        WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        user32.EnumWindows(WNDENUMPROC(cb), 0)
        return found[0]

    def close_workbook(self, path: str) -> None:
        """关闭指定路径的 WPS 工作簿（保持 WPS 运行）——释放旧文件占用锁。

        WPS SDI 坑：文档在独立 et.exe 进程，`GetObject(path)`（ROT）附不到文档实例，
        Close 静默无效、锁不释放。实测 KET.Application 的 Workbooks 集合能列出全部文档
        （含 SDI 独立进程内的），按 FullName 匹配再 Close 即可真正释放文件锁。
        """
        if not COM_AVAILABLE:
            return
        import win32com.client

        target = os.path.normcase(os.path.abspath(path))
        closed = False
        for prog_id in _WPS_PROGIDS:
            try:
                app = win32com.client.GetActiveObject(prog_id)
            except Exception:
                continue
            try:
                for wb in list(app.Workbooks):
                    try:
                        if os.path.normcase(os.path.abspath(str(wb.FullName))) == target:
                            try:
                                app.DisplayAlerts = False
                            except Exception:
                                pass
                            wb.Close(False)
                            closed = True
                    except Exception:
                        pass
            except Exception:
                pass
            app = None
            gc.collect()
            if closed:
                return
        # 兜底：GetObject(path) 挂 ROT（Excel 单进程等非 SDI 场景）
        if not closed:
            try:
                wb = win32com.client.GetObject(path)
                try:
                    wb.Application.DisplayAlerts = False
                except Exception:
                    pass
                wb.Close(False)
                wb = None
                gc.collect()
            except Exception:
                pass

    def close(self) -> None:
        """best-effort 关闭 WPS（附上即放，不持有引用）。

        SDI 下 `GetActiveObject` 拿到的 shell 实例 Workbooks 为空（文档在独立 et.exe 进程），
        逐个 Close 关不到实际文档 → 直接 Quit 整个 WPS，保证文件锁释放。real-close 仅测试用，
        client 端不调用，不影响用户手动关闭的场景。
        """
        if not COM_AVAILABLE:
            return
        import win32com.client

        for prog_id in _WPS_PROGIDS:
            try:
                app = win32com.client.GetActiveObject(prog_id)
            except Exception:
                continue
            try:
                app.DisplayAlerts = False
                app.Quit()
            except Exception:
                pass
            app = None
            gc.collect()
            return
