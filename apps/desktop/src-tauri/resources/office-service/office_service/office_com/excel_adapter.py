"""Excel COM 适配器：DispatchEx 新实例、可见窗口打开文件、持有实例。

COM 惯例：Visible 先设再开文件（防闪窗）；DisplayAlerts=False + AutomationSecurity=3（禁宏提示/占用弹窗）；
`Workbooks.Open(path, 0, False)` 位置参数抑制链接提示。用 `win32com.client.DispatchEx`（默认 late binding）。
用户手动关 Excel → 下次 open 前 `_probe()` 探测到死 → 重新拉起；探测通过但 Open 仍失败 → 再重拉一次。
"""
from __future__ import annotations

import os
import time

from .base import (
    COM_AVAILABLE,
    FAMILY_SHEET,
    ComAdapter,
    ComError,
    _app_pid,
    _ensure_window_visible,
    _progid_registered,
    _strip_zone_identifier,
    _wait_file_ready,
    run_snippet,
    snapshot_workbook,
)


class _ProbeWindowClosed(Exception):
    """干净读到 Visible=False（Excel 窗口确实被用户关闭）——区别于瞬时 COM 读取异常。"""


class ExcelAdapter(ComAdapter):
    engine_name = "excel"
    family = FAMILY_SHEET

    def __init__(self) -> None:
        self._app = None
        self._wb = None
        self._dead = False
        self._proc_pid: int | None = None
        self._self_launched = False

    @classmethod
    def installed(cls) -> bool:
        return _progid_registered("Excel.Application")

    def _launch(self):
        from win32com.client import Dispatch, GetActiveObject

        # Dispatch = attach-or-create：有运行中的 Excel 直接复用（含关窗口但进程残留的），
        # 没有才新建——避免每次新建进程堆积、跨实例文件锁（只读）。
        # 记录「是否本次新建」：复用用户已有 Excel 时超时绝不能去 taskkill，否则丢用户数据。
        existed = False
        try:
            GetActiveObject("Excel.Application")
            existed = True
        except Exception:
            existed = False
        app = Dispatch("Excel.Application")
        _ensure_window_visible(app)  # Visible + UserControl（完整 UI/菜单栏）+ 前置
        try:
            app.DisplayAlerts = False
            app.AutomationSecurity = 3  # msoAutomationSecurityForceDisable
        except Exception:
            pass
        self._proc_pid = _app_pid(app)
        self._self_launched = not existed
        return app

    def _probe(self) -> bool:
        """探测已持有实例是否还活着（用户可能手动关掉了 Excel）。死了则清引用。

        注意：用户关闭 Excel 窗口后进程可能被 COM 引用残留（RCW）——Workbooks.Count 仍能返回。
        关键判据是窗口可见性：Visible=False（窗口已关）→ 视为应用已关闭，而非只看工作簿数。

        瞬时 COM 忙/模态会让属性读取抛错——先重试再定论；连续读取异常时**绝不永久清引用标死**
        （否则 alive 轮询在文件仍开着时误判关闭 → 前端复位 AI 按钮，用户只能重新点打开恢复）。
        只有「干净读到 Visible=False」（窗口确实被关）才清引用，让下次 open/real-exec 走重拉路径。
        """
        if self._app is None:
            return False
        app = self._app
        for attempt in range(3):
            try:
                # 窗口被用户关闭 → Visible=False，视为应用已关
                if not bool(app.Visible):
                    raise _ProbeWindowClosed
                app.Workbooks.Count
                return True
            except _ProbeWindowClosed:
                self._app = None
                self._wb = None
                self._dead = True
                return False
            except Exception:
                if attempt < 2:
                    time.sleep(0.4)
                    continue
                # 连续读取异常 → 用 GetActiveObject 分辨「进程/实例真没了」(标死，下次 open 走 _launch
                # 新建) 与「实例忙/模态中」(不标死——文件可能仍开着，本轮报假即可，前端连续判假兜底)
                try:
                    from win32com.client import GetActiveObject
                    GetActiveObject("Excel.Application")
                except Exception:
                    self._app = None
                    self._wb = None
                    self._dead = True
                return False
        return False

    def _find_open_wb(self, path: str):
        """在持有实例里找已打开的同路径 workbook（打开过就激活，避免只读副本）。"""
        if self._app is None:
            return None
        target = os.path.normcase(os.path.abspath(path))
        try:
            for wb in self._app.Workbooks:
                try:
                    if os.path.normcase(os.path.abspath(wb.FullName)) == target:
                        return wb
                except Exception:
                    continue
        except Exception:
            pass
        return None

    def open(self, path: str) -> dict:
        if not COM_AVAILABLE:
            raise ComError("本机未安装 pywin32（COM 不可用）")
        import pythoncom

        if self._dead or self._app is None or not self._probe():
            self._app = self._launch()
            self._dead = False
        _ensure_window_visible(self._app)  # 复用残留进程时强制拉回完整窗口
        _strip_zone_identifier(path)  # 剥 Mark of the Web，防安全提示/保护视图
        # 先在已开工作簿里找同路径：本实例开着 = 无跨进程写锁，跳过 wait_file_ready——
        # Excel 对已开文件不放独占句柄，独占探测会为它白等满 8s 超时
        existing = self._find_open_wb(path)
        if existing is not None:
            # 已在持有实例打开过同一文件 → 激活即可（可编辑，避免只读副本）
            try:
                existing.Activate()
                self._wb = existing
                return {"ok": True, "engine": "excel", "title": existing.Name}
            except Exception:
                pass
        _wait_file_ready(path)  # 等写入/杀毒释放句柄，防「文件被占用」
        try:
            # 静默打开：DisplayAlerts=False（_launch 已设）+ IgnoreReadOnlyRecommended(第7参)=True 抑制「建议只读」弹窗、
            # Notify(第11参)=False 抑制「文件被占用」通知；EnableEvents 关掉避免事件触发对话框
            prev_events = None
            try:
                prev_events = self._app.EnableEvents
                self._app.EnableEvents = False
            except Exception:
                pass
            try:
                wb = self._app.Workbooks.Open(path, 0, False, None, "", "", True, None, None, False, False)
            finally:
                try:
                    self._app.EnableEvents = prev_events
                except Exception:
                    pass
        except pythoncom.com_error:
            # 用户手动关了 Excel（或 RCW 尚未完全死）→ 重拉一次再开
            self._app = self._launch()
            self._dead = False
            try:
                wb = self._app.Workbooks.Open(path, 0, False, None, "", "", True, None, None, False, False)
            except Exception as e:  # noqa: BLE001
                self._dead = True
                self._app = None
                raise ComError(f"Excel 打开文件失败（应用可能已被关闭）: {e}") from e
        # 被其它 Excel/WPS 实例占用 → 可能临时只读（刚生成的 .xlsm 写句柄/杀毒扫描未释放）→ 关掉重开一次再判
        try:
            if wb.ReadOnly:
                try:
                    wb.Close(False)
                except Exception:
                    pass
                time.sleep(0.6)
                wb = self._app.Workbooks.Open(path, 0, False, None, "", "", True, None, None, False, False)
        except Exception:
            pass
        try:
            if wb.ReadOnly:
                try:
                    wb.Close(False)
                except Exception:
                    pass
                raise ComError("文件正被另一个 Excel/WPS 窗口占用，请先关闭该窗口再试（当前为只读）")
        except ComError:
            raise
        except Exception:
            pass
        self._wb = wb
        title = ""
        try:
            title = self._wb.Name
        except Exception:
            pass
        # 工作簿这时才真的开着 —— 窗口位置是 Excel 加载完才摆定的（实测先摆小窗），
        # 所以打开之后**再最大一次**（开头那次只够管到空框）。见 _app_top_hwnd 的三条实测。
        _ensure_window_visible(self._app)
        return {"ok": True, "engine": "excel", "title": title}

    def _attach(self, path: str):
        """取该路径的工作簿引用：本实例已开着就用那一份，否则先 Open 再给。

        real-exec 与 snapshot 共用。**先找已开工作簿**——伴生窗每次都在「本实例已开着的文件」
        上动手，先 `_wait_file_ready` 独占探测会为已开文件白等满 8s（Excel 对已开文件不放独占句柄）。
        """
        if not COM_AVAILABLE:
            raise ComError("本机未安装 pywin32（COM 不可用）")
        if self._dead or self._app is None or not self._probe():
            self._app = self._launch()
            self._dead = False
        wb = self._find_open_wb(path)
        if wb is None:
            _wait_file_ready(path)
            try:
                wb = self._app.Workbooks.Open(path, 0, False, None, "", "", True, None, None, False, False)
            except Exception as e:  # noqa: BLE001
                raise ComError(f"Excel 打开文件失败: {e}") from e
        self._wb = wb
        return wb

    def real_exec(self, path: str, code: str) -> dict:
        """在已打开的工作簿上执行 AI 脚本（持实例路径）。

        复用持有的 Excel 实例：未打开该文件则先 Open；脚本内可访问 app/wb。
        """
        wb = self._attach(path)
        res = run_snippet(code, self._app, wb)
        # 脚本可能 Quit 了 Excel → 重新探测标死，下次 open/exec 自动重拉
        self._probe()
        # 激活工作簿并前置，让用户看到执行结果
        if self._app is not None:
            try:
                wb.Activate()
                self._app.Activate()
                _ensure_window_visible(self._app)
            except Exception:
                pass
        return res

    def snapshot(self, path: str, max_rows: int = 50) -> list[dict]:
        """读用户此刻开着的那份工作簿（只读，不改文件、不激活窗口）。"""
        return snapshot_workbook(self._attach(path), max_rows)

    def alive(self) -> bool:
        """Excel 是否仍在运行（用户手动关 Excel → 探测死 → False，伴生窗据此自动关闭）。"""
        if self._app is None:
            return False
        return self._probe()

    def close_workbook(self, path: str) -> None:
        """关闭指定路径的工作簿（保持 Excel 运行）——生成 .xlsm 前释放旧文件占用锁。"""
        if self._app is None:
            return
        target = os.path.normcase(os.path.abspath(path))
        try:
            for wb in list(self._app.Workbooks):
                try:
                    if os.path.normcase(os.path.abspath(wb.FullName)) == target:
                        wb.Close(False)
                        if self._wb is wb:
                            self._wb = None
                except Exception:
                    pass
        except Exception:
            pass

    def close(self) -> None:
        if self._app is not None:
            try:
                self._app.DisplayAlerts = False
                self._app.Quit()
            except Exception:
                pass
        self._app = None
        self._wb = None
        self._dead = False
