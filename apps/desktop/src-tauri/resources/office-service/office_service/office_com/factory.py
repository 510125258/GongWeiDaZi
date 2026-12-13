"""COM 引擎工厂：检测 + 适配器选型 + 实例注册表。

实例注册表仿 __main__.py 的 ACTIVE_PROCS/PROCS_LOCK 模式（Lock + dict）。
**每个 (引擎, 族) 一个适配器实例**（持真实应用），重复 open 叠文档、持最新一份。

⚠️ 为什么注册表要按 **(引擎, 族)** 分而不是只按引擎：`wps` 这一个引擎名对应**三个不同的应用**
（WPS 表格 `KET` / WPS 文字 `KWPS` / WPS 演示 `KWPP`）——它们各自有独立的进程与窗口，
共用一个适配器会互相顶掉（打开一个 docx 会把表格那个实例的引用冲掉）。
所以键是 `f"{engine}:{family}"`，族由**文件后缀**定（`family_of_path`），
而 `engine_alive` / `close_engine` 这种**没有 path 的调用**按键前缀匹配全部（见 `_adapters_for`）。
"""
from __future__ import annotations

import os
import threading

from .base import FAMILY_SHEET, family_of_path
from .base import ComAdapter, ComError, ComTimeout
from .excel_adapter import ExcelAdapter
from .ppt_adapter import PptAdapter, WpsPptAdapter
from .word_adapter import WordAdapter, WpsWordAdapter
from .wps_adapter import WpsAdapter
from .worker import worker

_ADAPTERS: dict[str, ComAdapter] = {}
_ADAPTERS_LOCK = threading.Lock()

# real-open 打开文件在单 COM worker 线程上执行：一旦 Open 撞上弹窗/占用而阻塞，
# 不带超时会占死整条线程，后续所有 COM 请求排队 → 前端永远「正在打开」。加超时兜底。
_OPEN_TIMEOUT = 20.0
# engine-alive 只是给前端轮询判活，用超时兜底防 worker 挂死把 HTTP 拖住
_ALIVE_TIMEOUT = 3.0
# snapshot 读的是「已开着的那份」，正常毫秒级；给宽一点兜住大表/长文档的取值
_SNAPSHOT_TIMEOUT = 30.0

#: 引擎名 → {族: 适配器类}。`wps` 三族各一个类，`excel`/`word`/`ppt` 各只有自己那一族
#: （传错族的调用由 `get_adapter` 按住，不会静默拿错适配器）。
_ADAPTER_CLASSES: dict[str, dict[str, type[ComAdapter]]] = {
    "excel": {FAMILY_SHEET: ExcelAdapter},
    "wps": {FAMILY_SHEET: WpsAdapter, "doc": WpsWordAdapter, "deck": WpsPptAdapter},
    "word": {"doc": WordAdapter},
    "ppt": {"deck": PptAdapter},
}


def _adapter_key(engine: str, family: str) -> str:
    return f"{engine}:{family}"


def _adapters_for(engine: str) -> list[ComAdapter]:
    """取该引擎名下**全部族**的适配器（判活/关闭这类没有 path 的调用用）。"""
    with _ADAPTERS_LOCK:
        return [ad for k, ad in _ADAPTERS.items() if k.startswith(f"{engine}:")]


def detect_engines() -> dict[str, bool]:
    """检测本机装了哪些 Office 应用（registry，不启动应用）。

    返回六个键：MS 三族 `excel`/`word`/`ppt` + WPS 三族 `wps`/`wps_word`/`wps_ppt`。
    ⚠️ 前端那两个按钮的口径是「用 MS Office 打开 / 用 WPS 打开」，所以**不要**把它压成一个
    `wps` 布尔：WPS 装了表格不代表装了文字（真机上就有只装一部分的）。
    """
    return {
        "excel": ExcelAdapter.installed(),
        "word": WordAdapter.installed(),
        "ppt": PptAdapter.installed(),
        "wps": WpsAdapter.installed(),
        "wps_word": WpsWordAdapter.installed(),
        "wps_ppt": WpsPptAdapter.installed(),
    }


def get_adapter(engine: str, path: str = "") -> ComAdapter:
    """按 (引擎, 族) 取适配器。族由 `path` 后缀定；**没给 path 时按 sheet**（老调用方的行为不变）。"""
    family = family_of_path(path) if path else FAMILY_SHEET
    by_family = _ADAPTER_CLASSES.get(engine)
    if not by_family:
        raise ComError("未知引擎")
    cls = by_family.get(family)
    if cls is None:
        raise ComError(f"「{engine}」打不开这一族文件")
    key = _adapter_key(engine, family)
    with _ADAPTERS_LOCK:
        ad = _ADAPTERS.get(key)
        if ad is None:
            ad = cls()
            _ADAPTERS[key] = ad
        return ad


def _kill_self_launched_wedged(ad: ComAdapter) -> bool:
    """taskkill 本次自拉的、卡死在打开中的 Excel 实例（PID 精准，只杀自己的）。

    卡死的 COM 调用正在 worker 线程上阻塞——杀掉对端进程后该调用以 RPC 错返回，
    worker 线程随即释放，后续请求不再排队。复用用户已有 Excel 的情况（_self_launched=False）
    不杀，只靠提示让用户自己关掉卡住的窗口。
    """
    if not getattr(ad, "_self_launched", False):
        return False
    pid = getattr(ad, "_proc_pid", None)
    if not pid:
        return False
    try:
        import subprocess

        subprocess.Popen(
            ["taskkill", "/F", "/PID", str(pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return True
    except Exception:
        return False


def _native_path(path: str) -> str:
    """交给 COM 的路径一律**转成 Windows 原生形式**（反斜杠 + 绝对）。

    🔴 这一道是 2026-10-02 真机二分出来的，**PowerPoint 认这个**：
    拿正斜杠路径 `Presentations.Open("F:/a/b.pptx")` 打开后，`Save()` 与 `SaveAs(同一路径)`
    一律报「…**正在使用中**。PowerPoint 目前无法修改。」——**改得动、存不回**（编辑确实生效，
    回读是新值）；把同一个变量换成反斜杠路径，同一份文件、同一段代码就正常存回。
    细账：`SaveAs` 到**别的路径**可以、`SaveAs` 到**同一路径**不行；`ReadOnly` 恒为 0；
    未改动时 `Save` 是空操作所以"看起来能存"。**WPS 演示与 Word/Excel 都不受影响**
    （WPS 演示拿正斜杠照样存得回），但三族统一走这一道——路径形态是外部输入，
    不该让每个 COM 应用各自去猜，且这条坑**只表现为一句与路径无关的报错**，极难反查。

    `abspath` 顺带把相对路径钉成绝对（COM 要绝对路径），`normpath` 统一分隔符。
    """
    return os.path.normpath(os.path.abspath(path)) if path else path


def real_open(engine: str, path: str) -> dict:
    """在 COM 线程呼起真实应用打开文件（可见窗口，持实例）。带超时：打开卡死则清理自拉实例并报错。"""
    path = _native_path(path)
    ad = get_adapter(engine, path)
    try:
        return worker.submit_timeout(ad.open, _OPEN_TIMEOUT, path)
    except ComTimeout:
        # 丢弃被占死的适配器，避免后续复用同一卡死实例；卡死的调用仍在 worker 上，
        # 杀对端实例让该调用报错返回、线程释放（自愈，无需重启服务）。
        key = _adapter_key(engine, ad.family)
        with _ADAPTERS_LOCK:
            if _ADAPTERS.get(key) is ad:
                _ADAPTERS.pop(key, None)
        killed = _kill_self_launched_wedged(ad)
        hint = "已结束卡住的 Office 实例，请重试" if killed else "请关闭卡住的 Office/WPS 窗口后重试"
        raise ComError(f"打开文件超时（>{_OPEN_TIMEOUT:.0f}s），Office/WPS 可能卡在弹窗或文件被占用；{hint}")


def real_exec(engine: str, path: str, code: str, timeout_sec: float = 120.0) -> dict:
    """在 COM 线程对已打开的文件执行 AI 脚本（带超时，防脚本卡死挂起 HTTP）。"""
    path = _native_path(path)
    return worker.submit_timeout(get_adapter(engine, path).real_exec, timeout_sec, path, code)


def read_snapshot(engine: str, path: str, max_rows: int = 50):
    """在 COM 线程读已打开文件的结构（伴随窗的 `read_open_*`）。

    返回形状**按族不同**：`sheet` → 每表一条的 list；`doc`/`deck` → 单个 dict。
    """
    path = _native_path(path)
    ad = get_adapter(engine, path)
    noun = {"sheet": "工作簿", "doc": "文档", "deck": "演示"}.get(ad.family, "工作簿")
    try:
        return worker.submit_timeout(ad.snapshot, _SNAPSHOT_TIMEOUT, path, max_rows)
    except ComTimeout as e:
        raise ComError(f"读取{noun}超时（>{_SNAPSHOT_TIMEOUT:.0f}s）：Office/WPS 可能卡在弹窗里") from e


def engine_alive(engine: str) -> bool:
    """该引擎名下**任一**实例是否仍在运行——伴生窗轮询，应用关闭则自动关小窗。

    只在已有适配器时探测（适配器由 real-open 创建并持有真实应用）；没有适配器说明
    当前窗口与引擎没有绑定关系，无从判断 → 视为存活，避免新建空适配器误判为关闭。

    ⚠️ `wps` 名下有**三个**适配器（表格/文字/演示）：任一还活着就算活着——
    用户开着 WPS 文字做文档时，不能因为表格那个实例早关了就把伴随窗收掉。

    超时按「存活」处理：判活请求自身排队超时（worker 被打开/执行脚本占用）绝不等于引擎已关，
    误判为死亡会**误杀仍开着的伴随窗**（真实事故：WPS 判活曾单次 ~1.2s，双轮询占满 worker →
    撞 3s 上限 → 伴随窗打开约 5s 自关）。宁可漏关，不可误关。
    """
    ads = _adapters_for(engine)
    if not ads:
        return True
    for ad in ads:
        try:
            if bool(worker.submit_timeout(ad.alive, _ALIVE_TIMEOUT)):
                return True
        except ComTimeout:
            return True  # 排队超时 ≠ 已关
        except Exception:
            continue
    return False


def close_workbook(engine: str, path: str) -> None:
    """关闭指定路径的文件（保持应用运行）——生成 .xlsm / 释放占用锁用。

    名字里的 workbook 是历史包袱：这一条现在对三族都适用（表格走 `close_workbook`，
    文档/演示走各自的 `close_document`），按**实际适配器**有没有那个方法分派。
    """
    path = _native_path(path)
    ad = get_adapter(engine, path)
    closer = getattr(ad, "close_workbook", None) or getattr(ad, "close_document", None)
    if closer is None:
        return
    try:
        worker.submit(closer, path)
    except Exception:
        pass


def close_engine(engine: str) -> dict:
    """退出该引擎名下的**全部**适配器（`wps` 三个族一起关）。"""
    keys = [k for k in list(_ADAPTERS) if k.startswith(f"{engine}:")]
    ads: list[ComAdapter] = []
    for k in keys:
        with _ADAPTERS_LOCK:
            ad = _ADAPTERS.pop(k, None)
        if ad is not None:
            ads.append(ad)
    for ad in ads:
        try:
            worker.submit(ad.close)
        except Exception:
            pass
    return {"ok": True}


def close_all() -> None:
    # 注册表键是 `engine:family`，这里按引擎名去重后再关（wps 名下有三个族）
    for engine in {k.split(":", 1)[0] for k in list(_ADAPTERS)}:
        try:
            close_engine(engine)
        except Exception:
            pass
