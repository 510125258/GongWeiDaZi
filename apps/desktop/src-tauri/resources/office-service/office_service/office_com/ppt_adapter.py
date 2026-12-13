"""PowerPoint / WPS 演示的 COM 适配器（族 = `deck`）。骨架同 `word_adapter.py`。

⚠️ 演示这一族有三条**它自己**的脾气，都写在对应位置：

1. **`Presentation` 没有 `Activate()`**——要前置的是**窗口**：`prs.Windows(1).Activate()`。
   （`run_snippet` 里对目标对象激活失败会退到 `Windows(1)`，就是为这一族留的。）
2. **PowerPoint 的 `Application` 没有 `DisplayAlerts`**（设了会抛）——所有"关弹窗"的属性
   一律 try/except 包住；它不接受 `Visible=False`（会抛），所以我们也不去设它，
   窗口本来就必须可见（自动化隐藏窗口这一族历史上就不支持）。
3. **`Presentations.Open` 必须带窗口**：`WithWindow=False` 在多个版本上直接抛
   "PowerPoint 无法打开该文件"，所以恒传 `WithWindow=True`。
"""
from __future__ import annotations

import os
import time

from .base import (
    COM_AVAILABLE,
    FAMILY_DECK,
    ComAdapter,
    ComError,
    _app_pid,
    _ensure_window_visible,
    _maximize_window_titled,
    _progid_registered,
    _strip_zone_identifier,
    _wait_file_ready,
    run_snippet,
    snapshot_deck,
)

MSO_AUTOMATION_SECURITY_FORCE_DISABLE = 3


class _ProbeWindowClosed(Exception):
    """干净读到 Visible=False（窗口确实被关）——区别于瞬时 COM 读取异常。"""


class PptAdapter(ComAdapter):
    """MS PowerPoint（`PowerPoint.Application`）。WPS 演示见 `WpsPptAdapter`。"""

    engine_name = "ppt"
    family = FAMILY_DECK
    progids: tuple[str, ...] = ("PowerPoint.Application",)

    def __init__(self) -> None:
        self._app = None
        self._prs = None
        self._dead = False
        self._proc_pid: int | None = None
        self._self_launched = False

    @classmethod
    def installed(cls) -> bool:
        return any(_progid_registered(p) for p in cls.progids)

    def _launch(self):
        from win32com.client import Dispatch, GetActiveObject

        existed = False
        for prog_id in self.progids:
            try:
                GetActiveObject(prog_id)
                existed = True
                break
            except Exception:
                continue
        app = None
        last_err: Exception | None = None
        for prog_id in self.progids:
            try:
                app = Dispatch(prog_id)
                break
            except Exception as e:  # noqa: BLE001
                last_err = e
        if app is None:
            raise ComError(f"启动失败（{self.progids[0]} 不可用）: {last_err}")
        # ⚠️ 这里**没有** DisplayAlerts：PowerPoint 的 Application 没这个属性（设了会抛）。
        #    `_ensure_window_visible` 内部每一项都自带 try/except，对这一族是安全的。
        _ensure_window_visible(app)
        try:
            app.AutomationSecurity = MSO_AUTOMATION_SECURITY_FORCE_DISABLE
        except Exception:
            pass
        self._proc_pid = _app_pid(app)
        self._self_launched = not existed
        return app

    def _probe(self) -> bool:
        """探测持有实例是否还活着。

        ⚠️ 这一族**不能靠 `Visible=False` 判"窗口关了"**（PowerPoint 不接受隐藏窗口，
        `Visible` 恒为 True）；用户关掉那个唯一的窗口 = 应用退出，此时读任何属性都会抛，
        由下面的 `GetActiveObject` 兜底判定。判据与表格/文档那条保持同一条纪律：
        **连续读取异常也不永久标死**，只有确认实例没了才标。
        """
        if self._app is None:
            return False
        app = self._app
        for attempt in range(3):
            try:
                if not bool(app.Visible):
                    raise _ProbeWindowClosed
                app.Presentations.Count
                return True
            except _ProbeWindowClosed:
                self._app = None
                self._prs = None
                self._dead = True
                return False
            except Exception:
                if attempt < 2:
                    time.sleep(0.4)
                    continue
                try:
                    from win32com.client import GetActiveObject

                    GetActiveObject(self.progids[0])
                except Exception:
                    self._app = None
                    self._prs = None
                    self._dead = True
                return False
        return False

    def _find_open_prs(self, path: str):
        if self._app is None:
            return None
        target = os.path.normcase(os.path.abspath(path))
        try:
            for prs in self._app.Presentations:
                try:
                    if os.path.normcase(os.path.abspath(prs.FullName)) == target:
                        return prs
                except Exception:
                    continue
        except Exception:
            pass
        return None

    def open(self, path: str) -> dict:
        if not COM_AVAILABLE:
            raise ComError("本机未安装 pywin32（COM 不可用）")
        import pythoncom

        # 窗口标题的匹配片段：PowerPoint/WPS 演示的标题都是「<文件名> - <应用名>」。
        # 为什么要按标题找窗（而不是只用下面的 `_ensure_window_visible`）：
        # pywin32 晚绑定下 **PowerPoint 的 `Application.HWND` 会回一个 method 对象**
        # （`int(app.HWND)` 直接 TypeError，`app.HWND()` 又报「找不到成员」），于是
        # `_app_top_hwnd` 取不到句柄 —— 窗口既不最大化、也不前置（真机：1440×753 摆在
        # 后台，用户报「PPT 打开后的层级与窗口和 Excel/Word 不一样」）。
        # `_maximize_window_titled` 走**标题 + 进程**这条纯 Win32 的路，与 WPS 那一族同一把尺子。
        title = os.path.basename(path)

        if self._dead or self._app is None or not self._probe():
            self._app = self._launch()
            self._dead = False
        _ensure_window_visible(self._app)
        _strip_zone_identifier(path)
        existing = self._find_open_prs(path)
        if existing is not None:
            try:
                existing.Windows(1).Activate()
                self._prs = existing
                try:
                    _maximize_window_titled(title, timeout=2.0)
                except Exception:
                    pass
                return {"ok": True, "engine": self.engine_name, "title": self._title(existing)}
            except Exception:
                pass
        _wait_file_ready(path)
        try:
            prs = self._open_presentation(self._app, path)
        except pythoncom.com_error:
            self._app = self._launch()
            self._dead = False
            try:
                prs = self._open_presentation(self._app, path)
            except Exception as e:  # noqa: BLE001
                self._dead = True
                self._app = None
                raise ComError(f"{self.engine_name} 打开文件失败（应用可能已被关闭）: {e}") from e
        self._prs = prs
        try:
            if bool(prs.ReadOnly):
                raise ComError(f"文件正被另一个 {self.engine_name}/WPS 窗口占用，请先关闭该窗口再试（当前为只读）")
        except ComError:
            raise
        except Exception:
            pass
        # 演示稿这时才真的开着 —— HWND / ActiveWindow 都要等窗口存在才有意义，
        # 所以打开之后**再最大一次**（开头那次只够管到空框）。见 _app_top_hwnd 的三条实测。
        _ensure_window_visible(self._app)
        # 🔴 PowerPoint 的 COM 句柄读不出来（见上面 `title` 那段），上面这一句对它是空转；
        # 按标题找窗再最大化 + 前置一次。用**文件名**当片段：新开的演示窗口标题里一定有它。
        try:
            _maximize_window_titled(title, timeout=3.0)
        except Exception:
            pass
        return {"ok": True, "engine": self.engine_name, "title": self._title(prs)}

    def _open_presentation(self, app, path: str):
        """打开演示稿：**恒带窗口**（`WithWindow=False` 在多个版本上直接抛，见文件头）。"""
        try:
            return app.Presentations.Open(FileName=path, ReadOnly=False, Untitled=False, WithWindow=True)
        except Exception:  # noqa: BLE001
            # 命名参数被拒（WPS 演示未验证）→ 退到位置参数（FileName, ReadOnly, Untitled, WithWindow）
            return app.Presentations.Open(path, False, False, True)

    def _attach(self, path: str):
        if not COM_AVAILABLE:
            raise ComError("本机未安装 pywin32（COM 不可用）")
        if self._dead or self._app is None or not self._probe():
            self._app = self._launch()
            self._dead = False
        prs = self._find_open_prs(path)
        if prs is None:
            _wait_file_ready(path)
            try:
                prs = self._open_presentation(self._app, path)
            except Exception as e:  # noqa: BLE001
                raise ComError(f"{self.engine_name} 打开文件失败: {e}") from e
        self._prs = prs
        return prs

    def _title(self, prs) -> str:
        try:
            return str(prs.Name)
        except Exception:
            return ""

    def real_exec(self, path: str, code: str) -> dict:
        """在已打开的演示稿上执行 AI 脚本（注入 `app` / `prs` / `slide`）。"""
        prs = self._attach(path)
        res = run_snippet(code, self._app, prs, FAMILY_DECK)
        self._probe()
        if self._app is not None:
            try:
                prs.Windows(1).Activate()
                _ensure_window_visible(self._app)
            except Exception:
                pass
        return res

    def snapshot(self, path: str, max_rows: int = 50) -> dict:
        """读用户此刻开着的那份演示（只读）。

        ⚠️ `max_rows` 在这一族里是**最多取多少页**（工具参数名沿用 maxRows，语义按族解释）。
        """
        return snapshot_deck(self._attach(path), max_rows)

    def alive(self) -> bool:
        if self._app is None:
            return False
        return self._probe()

    def close_document(self, path: str) -> None:
        """关闭指定路径的演示稿（保持应用运行）。"""
        if self._app is None:
            return
        target = os.path.normcase(os.path.abspath(path))
        try:
            for prs in list(self._app.Presentations):
                try:
                    if os.path.normcase(os.path.abspath(prs.FullName)) == target:
                        prs.Close()
                        if self._prs is prs:
                            self._prs = None
                except Exception:
                    pass
        except Exception:
            pass

    def close(self) -> None:
        if self._app is not None:
            try:
                self._app.Quit()
            except Exception:
                pass
        self._app = None
        self._prs = None
        self._dead = False


class WpsPptAdapter(PptAdapter):
    """WPS 演示（`KWPP.Application`）。SDI 多进程那条与 `WpsWordAdapter` 同理。"""

    engine_name = "wps"
    family = FAMILY_DECK
    progids = ("KWPP.Application", "WPS.Application")
