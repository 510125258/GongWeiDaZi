"""专用 COM daemon 线程。

Excel/WPS 的 COM 对象（RCW）绑定创建线程的 COM 公寓（STA）——后续所有调用必须回到
同一线程。office-service 是 ThreadingHTTPServer（每请求新线程），所以所有 COM 调用经
`worker.submit()` 排队到这条独占线程执行。仿 __main__.py 的 `_mirror_writer` daemon 线程。
"""
from __future__ import annotations

import queue
import threading
from typing import Any, Callable

from .base import ComTimeout

_STOP = object()


class ComWorker:
    """单例：独占 COM 线程，`submit()` 阻塞返回结果（异常原样抛出）。"""

    _instance: "ComWorker | None" = None
    _lock = threading.Lock()

    def __init__(self) -> None:
        self._q: "queue.Queue[Any]" = queue.Queue()
        self._thread: threading.Thread | None = None
        self._started = False

    @classmethod
    def instance(cls) -> "ComWorker":
        with cls._lock:
            if cls._instance is None:
                cls._instance = cls()
            return cls._instance

    def submit(self, fn: Callable, *args: Any, **kwargs: Any) -> Any:
        """在 COM 线程执行 fn；阻塞等结果；异常原样抛出。"""
        self._ensure_started()
        res_q: "queue.Queue[tuple[bool, Any]]" = queue.Queue()
        self._q.put((fn, args, kwargs, res_q))
        ok, val = res_q.get()
        if not ok:
            raise val
        return val

    def submit_timeout(self, fn: Callable, timeout: float, *args: Any, **kwargs: Any) -> Any:
        """带超时的 submit：脚本卡死时向调用方抛 ComTimeout，不无限挂起。

        注意：COM worker 是单线程，脚本未返回前该线程被占——这是已知限制（运行中前端禁用按钮）。
        """
        self._ensure_started()
        res_q: "queue.Queue[tuple[bool, Any]]" = queue.Queue()
        self._q.put((fn, args, kwargs, res_q))
        try:
            ok, val = res_q.get(timeout=timeout)
        except queue.Empty:
            raise ComTimeout(f"脚本执行超过 {int(timeout)}s") from None
        if not ok:
            raise val
        return val

    def shutdown(self) -> None:
        if self._started:
            self._q.put(_STOP)

    def _ensure_started(self) -> None:
        if self._started:
            return
        with self._lock:
            if self._started:
                return
            self._started = True
            self._thread = threading.Thread(target=self._run, daemon=True, name="office-com-worker")
            self._thread.start()

    def _run(self) -> None:
        pythoncom = None
        try:
            import pythoncom
            pythoncom.CoInitialize()
        except ImportError:
            pass
        try:
            while True:
                item = self._q.get()
                if item is _STOP:
                    break
                fn, args, kwargs, res_q = item
                try:
                    res_q.put((True, fn(*args, **kwargs)))
                except Exception as e:  # noqa: BLE001
                    res_q.put((False, e))
        finally:
            if pythoncom is not None:
                try:
                    pythoncom.CoUninitialize()
                except Exception:
                    pass


worker = ComWorker.instance()
