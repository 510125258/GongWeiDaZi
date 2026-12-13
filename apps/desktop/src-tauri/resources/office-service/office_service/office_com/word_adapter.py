"""Word / WPS 文字的 COM 适配器（族 = `doc`）。

与表格那条（`excel_adapter.py` / `wps_adapter.py`）**同一个骨架**：
Dispatch 附着实例 → 可见窗口打开 → 持有实例 → `real_exec` / `snapshot` / `alive` / `close`。
差别只在对象模型的名词：`Workbooks`→`Documents`、`Workbook`→`Document`、`wb`→`doc`。

⚠️ 三处 Word 特有的坑（都不是靠猜，是从对象模型的性质来的）：

1. **`Documents.Open` 的参数比 `Workbooks.Open` 老实**：Word 的位置参数有一长串
   （`ConfirmConversions`/`ReadOnly`/`AddToRecentFiles`…），用位置传等于把十几个布尔量排排坐，
   所以这里**用命名参数**。WPS 文字对命名参数的支持没验证过 ⇒ 外面套一层最小调用的兜底
   （命名参数被拒就退化成 `Documents.Open(path)`，弹窗风险再靠 `DisplayAlerts=0` 兜）。
2. **`DisplayAlerts = 0`（wdAlertsNone）**：抑制「文件正被占用」「格式转换」这类模态框；
   文件真被占用时 Word 会静默按只读打开 —— 由 `doc.ReadOnly` 判并如实报错（与 Excel 同款）。
3. **`Visible`**：`Documents.Open(..., Visible=True)` 与 `app.Visible=True` 都要——只设后者时，
   某些版本仍会把文档开在一个不可见的窗口里（用户以为"没打开"）。
"""
from __future__ import annotations

import os
import time

from .base import (
    COM_AVAILABLE,
    FAMILY_DOC,
    ComAdapter,
    ComError,
    _app_pid,
    _ensure_window_visible,
    _progid_registered,
    _strip_zone_identifier,
    _wait_file_ready,
    run_snippet,
    snapshot_document,
)

WD_ALERTS_NONE = 0
MSO_AUTOMATION_SECURITY_FORCE_DISABLE = 3


class _ProbeWindowClosed(Exception):
    """干净读到 Visible=False（Word 窗口确实被用户关闭）——区别于瞬时 COM 读取异常。"""


class WordAdapter(ComAdapter):
    """MS Word（`Word.Application`）。WPS 文字见 `WpsWordAdapter`。"""

    engine_name = "word"
    family = FAMILY_DOC
    #: 本适配器认的 ProgID（**按顺序试**：新版在前）。子类改这一项就是另一个产品。
    progids: tuple[str, ...] = ("Word.Application",)

    def __init__(self) -> None:
        self._app = None
        self._doc = None
        self._dead = False
        self._proc_pid: int | None = None
        self._self_launched = False

    @classmethod
    def installed(cls) -> bool:
        return any(_progid_registered(p) for p in cls.progids)

    # ---- 附着 / 探测 ----

    def _launch(self):
        from win32com.client import Dispatch, GetActiveObject

        # Dispatch = attach-or-create：有运行中的实例直接复用，没有才新建。
        # 记「是否本次新建」：复用用户已有实例时超时绝不能 taskkill（会丢用户数据）。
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
        _ensure_window_visible(app)
        try:
            app.DisplayAlerts = WD_ALERTS_NONE
        except Exception:
            pass
        try:
            # 禁宏提示（与 Excel 同一条）；Word 的属性名一致
            app.AutomationSecurity = MSO_AUTOMATION_SECURITY_FORCE_DISABLE
        except Exception:
            pass
        self._proc_pid = _app_pid(app)
        self._self_launched = not existed
        return app

    def _probe(self) -> bool:
        """探测持有实例是否还活着。判据与 Excel 那条同款（窗口可见性 + 集合可读）。

        连续读取异常时**不永久清引用**——文件可能仍开着，误判会让伴随窗自关。
        只有「干净读到 Visible=False」或 `GetActiveObject` 确认实例没了才标死。
        """
        if self._app is None:
            return False
        app = self._app
        for attempt in range(3):
            try:
                if not bool(app.Visible):
                    raise _ProbeWindowClosed
                app.Documents.Count
                return True
            except _ProbeWindowClosed:
                self._app = None
                self._doc = None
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
                    self._doc = None
                    self._dead = True
                return False
        return False

    def _find_open_doc(self, path: str):
        """在持有实例里找已打开的同路径文档（打开过就激活，避免只读副本）。"""
        if self._app is None:
            return None
        target = os.path.normcase(os.path.abspath(path))
        try:
            for doc in self._app.Documents:
                try:
                    if os.path.normcase(os.path.abspath(doc.FullName)) == target:
                        return doc
                except Exception:
                    continue
        except Exception:
            pass
        return None

    # ---- 打开 ----

    def open(self, path: str) -> dict:
        if not COM_AVAILABLE:
            raise ComError("本机未安装 pywin32（COM 不可用）")
        import pythoncom

        if self._dead or self._app is None or not self._probe():
            self._app = self._launch()
            self._dead = False
        _ensure_window_visible(self._app)
        _strip_zone_identifier(path)  # 剥 Mark of the Web，防受保护视图/安全提示
        existing = self._find_open_doc(path)
        if existing is not None:
            try:
                existing.Activate()
                self._doc = existing
                return {"ok": True, "engine": self.engine_name, "title": self._title(existing)}
            except Exception:
                pass
        _wait_file_ready(path)  # 等写入/杀毒释放句柄，防「文件被占用」
        try:
            doc = self._open_document(self._app, path)
        except pythoncom.com_error:
            # 用户手动关了 Word（或 RCW 尚未完全死）→ 重拉一次再开
            self._app = self._launch()
            self._dead = False
            try:
                doc = self._open_document(self._app, path)
            except Exception as e:  # noqa: BLE001
                self._dead = True
                self._app = None
                raise ComError(f"{self.engine_name} 打开文件失败（应用可能已被关闭）: {e}") from e
        self._doc = doc
        # 被别的 Word/WPS 窗口占着 → Word 会静默按只读开；如实报错，别让用户改了半天空欢喜
        try:
            if bool(doc.ReadOnly):
                raise ComError(f"文件正被另一个 {self.engine_name}/WPS 窗口占用，请先关闭该窗口再试（当前为只读）")
        except ComError:
            raise
        except Exception:
            pass
        # 文档这时才真的开着 —— ActiveWindow.Hwnd 要等文档窗格存在才有意义，
        # 所以打开之后**再最大一次**（开头那次只够管到空框）。见 _app_top_hwnd 的三条实测。
        _ensure_window_visible(self._app)
        return {"ok": True, "engine": self.engine_name, "title": self._title(doc)}

    def _open_document(self, app, path: str):
        """打开文档：**先试命名参数**（抑制弹窗最全），被拒再退化成最小调用。

        ⚠️ 为什么不一上来就最小调用：`ConfirmConversions`/`AddToRecentFiles` 不关掉的话，
        遇到 .rtf/.doc 这类会弹「转换文件？」框，而那个框在自动化里没人点 —— 直接卡死。
        """
        try:
            return app.Documents.Open(
                FileName=path,
                ConfirmConversions=False,
                ReadOnly=False,
                AddToRecentFiles=False,
                Revert=False,
                Visible=True,
                OpenAndRepair=False,
            )
        except Exception:  # noqa: BLE001
            # WPS 文字等对命名参数支持未知：退到最小调用（弹窗由 DisplayAlerts=0 兜）
            return app.Documents.Open(path)

    def _attach(self, path: str):
        """取该路径的文档引用：本实例已开着就用那一份，否则先 Open 再给（real-exec 与 snapshot 共用）。"""
        if not COM_AVAILABLE:
            raise ComError("本机未安装 pywin32（COM 不可用）")
        if self._dead or self._app is None or not self._probe():
            self._app = self._launch()
            self._dead = False
        doc = self._find_open_doc(path)
        if doc is None:
            _wait_file_ready(path)
            try:
                doc = self._open_document(self._app, path)
            except Exception as e:  # noqa: BLE001
                raise ComError(f"{self.engine_name} 打开文件失败: {e}") from e
        self._doc = doc
        return doc

    def _title(self, doc) -> str:
        try:
            return str(doc.Name)
        except Exception:
            return ""

    # ---- 三个动作 ----

    def real_exec(self, path: str, code: str) -> dict:
        """在已打开的文档上执行 AI 脚本（注入 `app` / `doc`）。"""
        doc = self._attach(path)
        res = run_snippet(code, self._app, doc, FAMILY_DOC)
        # 脚本可能 Quit 了应用 → 重新探测标死，下次自动重拉
        self._probe()
        if self._app is not None:
            try:
                doc.Activate()
                self._app.Activate()
                _ensure_window_visible(self._app)
            except Exception:
                pass
        return res

    def snapshot(self, path: str, max_rows: int = 50) -> dict:
        """读用户此刻开着的那份文档（只读，不改文件、不激活窗口）。

        `max_rows` 在文档族里是**最多取多少段**（工具参数名沿用 maxRows，语义按族解释）。
        """
        return snapshot_document(self._attach(path), max_rows)

    def alive(self) -> bool:
        if self._app is None:
            return False
        return self._probe()

    def close_document(self, path: str) -> None:
        """关闭指定路径的文档（保持应用运行）——释放文件占用锁。"""
        if self._app is None:
            return
        target = os.path.normcase(os.path.abspath(path))
        try:
            for doc in list(self._app.Documents):
                try:
                    if os.path.normcase(os.path.abspath(doc.FullName)) == target:
                        doc.Close(False)
                        if self._doc is doc:
                            self._doc = None
                except Exception:
                    pass
        except Exception:
            pass

    def close(self) -> None:
        if self._app is not None:
            try:
                self._app.DisplayAlerts = WD_ALERTS_NONE
                self._app.Quit(False)  # wdDoNotSaveChanges
            except Exception:
                try:
                    self._app.Quit()
                except Exception:
                    pass
        self._app = None
        self._doc = None
        self._dead = False


class WpsWordAdapter(WordAdapter):
    """WPS 文字（`KWPS.Application`）。

    ⚠️ **WPS 的 SDI 多进程**（表格那边踩过）：每个文档可能是一个独立进程，`GetActiveObject`
    拿到的不一定是"用户开着那份"的那个实例 —— 所以附着仍以**按 FullName 找**为准
    （`_find_open_doc`），找不到就 Open（WPS 对已开文件会切到那个窗口）。
    """

    engine_name = "wps"
    family = FAMILY_DOC
    progids = ("KWPS.Application", "WPS.Application")
