"""真实预览 COM 适配器基类：Excel/WPS 统一接口 + ProgID 安装探测。

Adapter 模式：业务代码只依赖 `ComAdapter` 抽象，Excel/WPS 的 COM 差异封装在各自实现里。
pywin32 缺失时服务仍能启动（COM_AVAILABLE=False，detect-office 返回 false，real-open 报错）。

**三族**（2026-10-02 从"只有表格"扩开）：`sheet`（工作簿）/ `doc`（文档）/ `deck`（演示）。
族由**文件后缀**定（`family_of_path`），**不另开一个入参**——一份文件属于哪一族是确定的，
多一个入参就多一处能传错的地方。两套引擎（MS Office / WPS）× 三族 = 六条 ProgID。
"""
from __future__ import annotations

import abc
import ast
import datetime
import os
import threading
import winreg
from typing import Any

# COM 可用性：pywin32 未安装时不抛错（服务照常启动）
try:
    import pythoncom  # noqa: F401
    import win32com.client as _wc  # noqa: F401
    COM_AVAILABLE = True
except ImportError:
    COM_AVAILABLE = False


# ---------------------------------------------------------------------------
# 三族：族名 + 由后缀认族
# ---------------------------------------------------------------------------

FAMILY_SHEET = "sheet"
FAMILY_DOC = "doc"
FAMILY_DECK = "deck"

#: 认得出的后缀。**认不出按 sheet**——这条路原来只服务工作簿，老调用方（.xlsx/.xlsm）
#: 一个都不能因为这次扩容而改行为。
_FAMILY_EXTS: dict[str, str] = {}
for _e in (".xlsx", ".xlsm", ".xlsb", ".xls", ".csv", ".tsv", ".et"):
    _FAMILY_EXTS[_e] = FAMILY_SHEET
for _e in (".docx", ".docm", ".doc", ".dotx", ".dot", ".rtf", ".odt", ".wps"):
    _FAMILY_EXTS[_e] = FAMILY_DOC
for _e in (".pptx", ".pptm", ".ppt", ".ppsx", ".potx", ".dps"):
    _FAMILY_EXTS[_e] = FAMILY_DECK


def family_of_path(path: str) -> str:
    """文件后缀 → 族。认不出的（含没后缀）按 `sheet`（老行为）。"""
    return _FAMILY_EXTS.get(os.path.splitext(path or "")[1].lower(), FAMILY_SHEET)


class ComError(Exception):
    """COM 操作失败（含用户可读消息）"""

    def __init__(self, user_message: str):
        super().__init__(user_message)
        self.user_message = user_message


class ComTimeout(ComError):
    """脚本在 COM worker 线程上执行超时（线程被占为已知限制）"""


_PROGID_CACHE: dict[str, bool] = {}
_PROGID_LOCK = threading.Lock()


def _progid_registered(progid: str) -> bool:
    """Windows registry 探测 COM ProgID 是否注册（Excel/WPS 安装检测，不启动应用）。

    64 位 python 的 HKEY_CLASSES_ROOT 不显示 32 位应用注册 → 回退 HKLM\\Software\\Wow6432Node\\Classes。
    """
    with _PROGID_LOCK:
        if progid in _PROGID_CACHE:
            return _PROGID_CACHE[progid]
    ok = False
    try:
        winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, progid)
        ok = True
    except OSError:
        try:
            winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, rf"Software\Wow6432Node\Classes\{progid}")
            ok = True
        except OSError:
            ok = False
    with _PROGID_LOCK:
        _PROGID_CACHE[progid] = ok
    return ok


# 只有这些进程的窗口才允许被「最大化」。**白名单不是洁癖，是真机上踩出来的**（2026-10-06）：
# 客户端在 WPS 打开期间会把自己的窗口标题写成「WPS · <文件名>」，于是"标题含文件名"这个条件
# **第一个命中的就是客户端自己**（class='Tauri Window'，exe=gongweidazi-client.exe）——
# 结果是我们把自家窗口最大化了，真正的「<文件名> - WPS Office」（class='OpusApp'，exe=wps.exe）
# 纹丝不动，用户看到的仍是「打开后是很小的窗口」。
_OFFICE_ENGINE_EXES = frozenset(
    {
        "wps.exe",
        "et.exe",
        "wpp.exe",
        "wpsoffice.exe",  # WPS 文字 / 表格 / 演示（专业版同族）
        "winword.exe",
        "excel.exe",
        "powerpnt.exe",  # Microsoft Office
        "soffice.exe",
        "soffice.bin",  # 随包 LibreOffice（同一条 startfile 链）
    }
)


def _process_exe(pid: int) -> str:
    """进程可执行文件名（小写）。取不到返回空串（跨完整性级别时 OpenProcess 会失败）。"""
    import ctypes
    from ctypes import wintypes

    k32 = ctypes.windll.kernel32
    k32.OpenProcess.restype = wintypes.HANDLE
    k32.QueryFullProcessImageNameW.argtypes = [
        wintypes.HANDLE,
        wintypes.DWORD,
        wintypes.LPWSTR,
        ctypes.POINTER(wintypes.DWORD),
    ]
    h = k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not h:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(1024)
        n = wintypes.DWORD(1024)
        if not k32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(n)):
            return ""
        return buf.value.replace("/", "\\").rsplit("\\", 1)[-1].lower()
    finally:
        k32.CloseHandle(h)


def _bring_to_front(hwnd: int) -> None:
    """把窗口抬到最前、并尽量把焦点也给它（纯 Win32）。

    ⚠️ 为什么不是一句 `SetForegroundWindow` 就完事（用户口径 2026-10-06「打开后的 office/wps
    层级要在主窗前面」）：**前台锁**。窗口是侧车（后台进程）用 `os.startfile` 拉起来的，
    在 Windows 眼里它没有前台权限 —— 直接 `SetForegroundWindow` 会被**静默忽略**，
    现象就是「点了 WPS，窗口确实开了，但压在客户端主窗后面，用户以为没反应」。三招一起上：

      ① `AttachThreadInput` 把本线程挂到**当前前台线程**的输入队列上，再 `SetForegroundWindow`
         —— 借权限，这是绕前台锁的标准做法。（先 `PeekMessage` 保证本线程**有**消息队列，
         否则挂接会直接失败。）
      ② `BringWindowToTop`。
      ③ `SetWindowPos(HWND_TOPMOST)` 闪一下再 `HWND_NOTOPMOST`：这一步**不需要前台权限**，
         所以即使焦点没抢到，「层级在主窗之前」这件事也由它保底。

    ⚠️ 别在这里 `SW_RESTORE` 图省事：那会把刚最大化的窗口**打回普通尺寸**。
    只有最小化的窗口才恢复（最小化的窗口给不了焦点）。
    """
    if not hwnd:
        return
    import ctypes
    from ctypes import wintypes

    u32 = ctypes.windll.user32
    k32 = ctypes.windll.kernel32
    u32.SetWindowPos.argtypes = [
        wintypes.HWND,
        wintypes.HWND,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_uint,
    ]
    u32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    k32.GetCurrentThreadId.restype = wintypes.DWORD

    msg = wintypes.MSG()
    u32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 0)  # PM_NOREMOVE=0：碰出消息队列

    if u32.IsIconic(hwnd):
        u32.ShowWindow(hwnd, 9)  # SW_RESTORE（只对最小化的窗口）
    fg = u32.GetForegroundWindow()
    fg_thread = u32.GetWindowThreadProcessId(fg, None) if fg else 0
    my_thread = k32.GetCurrentThreadId()
    attached = False
    if fg_thread and fg_thread != my_thread:
        attached = bool(u32.AttachThreadInput(fg_thread, my_thread, True))
    try:
        u32.BringWindowToTop(hwnd)
        u32.SetForegroundWindow(hwnd)
    finally:
        if attached:
            u32.AttachThreadInput(fg_thread, my_thread, False)
    SWP_NOSIZE, SWP_NOMOVE, SWP_NOACTIVATE = 0x0001, 0x0002, 0x0010
    flags = SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE
    u32.SetWindowPos(hwnd, wintypes.HWND(-1), 0, 0, 0, 0, flags)  # HWND_TOPMOST
    u32.SetWindowPos(hwnd, wintypes.HWND(-2), 0, 0, 0, 0, flags)  # HWND_NOTOPMOST


def _maximize_window_titled(fragment: str, timeout: float = 8.0) -> bool:
    """把**标题含 fragment、且属于 Office 引擎进程**的那个可见顶层窗口最大化（纯 Win32，零 COM）。

    ⚠️ 为什么不能用 COM 那条路（用户口径 2026-10-06「启动 office/wps 默认最大化」）：
    预览按钮走的是 `WpsAdapter.open` → **纯 `os.startfile`、零 COM 交互**（COM 附着会让 WPS 弹
    「文件正在使用，只读/通知/取消」），所以 `_ensure_window_visible` 在那条链上**根本不会被调用** ——
    窗口尺寸只能在这里、用 Win32 管。

    ⚠️ 为什么必须按**进程**过滤（见 `_OFFICE_ENGINE_EXES` 的注释）：只按标题匹配会命中客户端自己。

    ⚠️ 也不能「找一次就完」：文档加载完 WPS 才把窗口摆定（实测先摆 588x266），所以回读
    `IsZoomed` 反复补，直到真最大化或超时。**已经最大化的窗口第一次就返回**，不产生额外等待。
    """
    import ctypes
    import time
    from ctypes import wintypes

    u32 = ctypes.windll.user32
    u32.GetWindowTextLengthW.restype = ctypes.c_int
    u32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u32.IsWindowVisible.argtypes = [wintypes.HWND]
    u32.IsZoomed.argtypes = [wintypes.HWND]
    u32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    u32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    EnumProc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)

    needle = fragment.lower()

    def find() -> int:
        hits: list[int] = []

        def cb(hwnd, _lparam):
            if not u32.IsWindowVisible(hwnd):
                return True
            n = u32.GetWindowTextLengthW(hwnd)
            if n <= 0:
                return True
            buf = ctypes.create_unicode_buffer(n + 1)
            u32.GetWindowTextW(hwnd, buf, n + 1)
            if needle not in buf.value.lower():
                return True
            # 先比标题再查进程：查进程要开句柄，别对每个窗口都做。
            pid = wintypes.DWORD()
            u32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if _process_exe(pid.value) not in _OFFICE_ENGINE_EXES:
                return True
            hits.append(hwnd)
            return True

        u32.EnumWindows(EnumProc(cb), 0)
        return hits[0] if hits else 0

    find_deadline = time.time() + timeout
    hwnd = 0
    while time.time() < find_deadline:
        hwnd = find()
        if hwnd:
            break
        time.sleep(0.3)
    if not hwnd:
        return False
    # 最大化**单独给一段时限**：找窗口可能已经花掉大半 timeout，而「摆定后又被 WPS 改回去」
    # 恰恰要在这段里补。已经最大化的窗口第一轮就 return，不产生额外等待。
    settle_deadline = time.time() + 5.0
    zoomed = False
    while True:
        if u32.IsZoomed(hwnd):
            zoomed = True
            break
        if time.time() >= settle_deadline:
            break
        u32.ShowWindow(hwnd, 3)  # SW_MAXIMIZE
        time.sleep(0.3)
    # 最大化成没成都要抬到主窗之前（用户口径 2026-10-06：打开的 Office/WPS 层级要在主窗前面）。
    _bring_to_front(hwnd)
    return zoomed


def _maximize_window_titled_async(fragment: str, timeout: float = 8.0) -> None:
    """后台线程版：窗口要等 WPS 起来才存在，别让「打开」这个请求干等最多 8 秒。"""
    import threading

    def run() -> None:
        try:
            _maximize_window_titled(fragment, timeout)
        except Exception:
            pass

    threading.Thread(target=run, daemon=True).start()


def _app_top_hwnd(app: Any) -> int:
    """从 Application 取**顶层窗口**句柄；取不到返回 0（纯 Win32，不新建 COM 对象）。

    ⚠️ 三条真机事实（2026-10-06），老代码正栽在第 1 条上：
      1. `Application.Hwnd` **只有 Excel 族有**；Word / WPS 文字上它是 AttributeError（不是值为 0，
         是**根本没有这个属性**）—— 于是 `int(app.Hwnd)` 那一整段被 except 吞掉，
         **Word 族从来没有被最大化过**，窗口一直停在 588x266。
      2. Word 族要改用 `ActiveWindow.Hwnd`；但它给的是**文档窗格**（实测 588x92，比整个框
         588x266 矮掉标题栏+功能区），直接拿它 ShowWindow(SW_MAXIMIZE) 是没用的。
      3. 所以无论拿到谁，一律 `GetAncestor(GA_ROOT)` 上溯到**顶层框**再最大化。
    """
    import ctypes
    from ctypes import wintypes

    u32 = ctypes.windll.user32
    u32.GetAncestor.argtypes = [wintypes.HWND, ctypes.c_uint]
    u32.GetAncestor.restype = wintypes.HWND
    getters = (
        lambda: app.Hwnd,  # Excel / WPS 表格
        lambda: app.HWND,  # PowerPoint / WPS 演示
        lambda: app.ActiveWindow.Hwnd,  # Word / WPS 文字
    )
    for get in getters:
        try:
            hwnd = int(get())
        except Exception:
            continue
        if hwnd:
            root = int(u32.GetAncestor(hwnd, 2) or 0)  # GA_ROOT = 2
            return root or hwnd
    return 0


def _ensure_window_visible(app: Any) -> None:
    """确保 Office/WPS 窗口完整显示（含菜单栏/功能区）。

    关键：`UserControl=True` —— 自动化实例默认 UserControl=False（精简 UI、无菜单栏）；
    设为 True 让应用认为「用户接管」，显示完整 UI。附 Visible/Win32 前置。
    """
    if app is None:
        return
    try:
        app.Visible = True
    except Exception:
        pass
    try:
        app.UserControl = True  # 关键：显示完整 UI（菜单栏）
    except Exception:
        pass
    # ⚠️ **这里刻意不碰 `app.WindowState`**：三族的常量各不相同（Excel -4137 / Word 1 / PPT 3），
    #    而 PPT 的 1 恰好是 **ppWindowNormal** —— "逐个试着设"猜错一下就把已经最大化的窗口
    #    **还原成普通尺寸**，是**有副作用**的写法。下面这条 Win32 最大化和族无关，一条就够。
    try:
        import ctypes
        import time

        u32 = ctypes.windll.user32
        hwnd = _app_top_hwnd(app)
        if hwnd:
            # SW_MAXIMIZE = 3：**这一条对 Excel / Word / PPT / WPS 四族都成立**，是"启动即最大化"的主力。
            # （原来是 SW_RESTORE = 9：只把窗口从最小化恢复成原尺寸，不会占满屏。）
            #
            # ⚠️ **必须带校验重试**（2026-10-06 实测踩到）：这里跑在**文档打开之前**，而 WPS/Excel 是
            #    **异步**把窗口摆出来的 —— 我们最大化了，它随后又按自己的默认尺寸摆一遍，
            #    结果窗口只 588x266、IsZoomed 为假。所以回读 IsZoomed 确认，没到位就再补一次；
            #    不要用固定 sleep 赌一个时长。已经最大化的窗口第一次就通过，不产生额外等待。
            #    （各族的 open() 在**文档打开之后**还会再调一次本函数，那一次才是真正收口的。）
            u32.ShowWindow(hwnd, 3)
            for _ in range(8):
                if u32.IsZoomed(hwnd):
                    break
                time.sleep(0.25)
                u32.ShowWindow(hwnd, 3)
            # 打开后要**压在主窗前面**（用户口径 2026-10-06）——三招见 _bring_to_front。
            _bring_to_front(hwnd)
    except Exception:
        pass


def _wait_file_ready(path: str, timeout: float = 8.0) -> None:
    """等文件完全空闲（无任何进程持有）后再打开，避免「文件正在使用」弹窗/只读打开。

    用 CreateFile 独占打开（share=0）探测：成功 = 没有进程持有写句柄/杀毒/残留 WPS 实例；
    追加模式（open "a"）检测不到独占持有，WPS 打开时会撞「文件正在使用」。探测句柄立即关闭。
    """
    import ctypes
    import time
    from ctypes import wintypes

    GENERIC_READ = 0x80000000
    GENERIC_WRITE = 0x40000000
    OPEN_EXISTING = 3
    INVALID_HANDLE_VALUE = wintypes.HANDLE(-1).value  # 0xFFFFFFFFFFFFFFFF

    k32 = ctypes.windll.kernel32
    k32.CreateFileW.restype = wintypes.HANDLE
    k32.CreateFileW.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
        wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
    ]
    k32.CloseHandle.restype = wintypes.BOOL
    k32.CloseHandle.argtypes = [wintypes.HANDLE]

    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            h = k32.CreateFileW(
                path, GENERIC_READ | GENERIC_WRITE, 0, None, OPEN_EXISTING, 0, None
            )
            if h != INVALID_HANDLE_VALUE:
                k32.CloseHandle(h)
                return
        except Exception:
            pass
        time.sleep(0.2)


def _app_pid(app) -> int | None:
    """COM 自动化实例对应的进程 PID（Hwnd → GetWindowThreadProcessId）。拿不到返回 None。

    供 real_open 超时后精准 taskkill「本次自己拉起的」卡死实例（不自杀用户已有的 Excel）。
    """
    if app is None:
        return None
    try:
        import ctypes
        from ctypes import wintypes

        hwnd = int(app.Hwnd)
        if not hwnd:
            return None
        user32 = ctypes.windll.user32
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
        return int(pid.value) or None
    except Exception:
        return None


def _strip_zone_identifier(path: str) -> None:
    """剥掉文件 Mark of the Web（Zone.Identifier ADS）——下载/外部来的文件 Excel/WPS 打开会弹安全提示/保护视图。"""
    try:
        import ctypes
        ctypes.windll.kernel32.DeleteFileW(path + ":Zone.Identifier")
    except Exception:
        pass


def _strip_reattach(code: str, family: str = FAMILY_SHEET) -> str:
    """剥掉片段里「重新附着」COM 的样板赋值（整行删除）。

    LLM 常无视「app/目标对象已预绑定，禁止新建/打开」的提示，自己写
    `app = win32com.client.Dispatch("KET.Application"); wb = app.ActiveWorkbook`。
    自建实例在无活动文档 / WPS SDI 多进程下 `ActiveWorkbook`/`ActiveDocument` 常为 None
    或不是目标文件，于是随机报 NoneType/com_error（本产品实测：TypeError: 'NoneType' object is not callable）。
    剥离后绑定的变量恒指向 run_snippet 注入的那份真实打开的文档，执行稳定。

    三族的差别只有四个词：**目标变量名**、**"活动对象"属性**、**集合名**、**首元素变量**（见下表）。
    """
    # 族 → (目标变量, 活动对象属性, 集合名)；与 run_snippet 的绑定表一一对应
    _FAMILY_WORDS = {
        FAMILY_SHEET: ("wb", "ActiveWorkbook", "Workbooks"),
        FAMILY_DOC: ("doc", "ActiveDocument", "Documents"),
        FAMILY_DECK: ("prs", "ActivePresentation", "Presentations"),
    }
    target_var, active_prop, collection = _FAMILY_WORDS.get(family, _FAMILY_WORDS[FAMILY_SHEET])
    bound_vars = {"app", target_var}

    reattach_calls = {"Dispatch", "EnsureDispatch", "DynamicDispatch", "GetObject", "GetActiveObject", "CoCreateInstance"}

    def is_reattach(node: ast.AST) -> bool:
        if isinstance(node, ast.Call):
            f = node.func
            # win32com.client.Dispatch / gencache.EnsureDispatch / GetObject(path) ...
            if (isinstance(f, ast.Attribute) and f.attr in reattach_calls) or (
                isinstance(f, ast.Name) and f.id in reattach_calls
            ):
                return True
            # app.Workbooks.Open(...) / app.Documents.Add()：另开一份，同样脱离注入的目标对象
            if isinstance(f, ast.Attribute) and f.attr in ("Open", "Add"):
                v = f.value
                while isinstance(v, ast.Attribute):
                    if v.attr == collection:
                        return True
                    v = v.value
            return False
        # wb = app.ActiveWorkbook：取「活动对象」不可靠（尤其 WPS）
        return isinstance(node, ast.Attribute) and node.attr == active_prop

    try:
        tree = ast.parse(code)
    except SyntaxError:
        return code  # 语法错误留给后续 compile 报错，这里不做二次解析
    drop: set[int] = set()
    for n in ast.walk(tree):
        if (
            isinstance(n, ast.Assign)
            and len(n.targets) == 1
            and isinstance(n.targets[0], ast.Name)
            and n.targets[0].id in bound_vars
            and is_reattach(n.value)
            and isinstance(getattr(n, "lineno", None), int)
        ):
            for ln in range(n.lineno, getattr(n, "end_lineno", n.lineno) + 1):
                drop.add(ln)
    if not drop:
        return code
    return "\n".join(l for i, l in enumerate(code.splitlines(), 1) if i not in drop)


def run_snippet(code: str, app: Any, target: Any, family: str = FAMILY_SHEET) -> dict:
    """在受限命名空间执行 AI 脚本：注入 app（Application）+ 目标对象 + 它的首个元素，捕获 stdout。

    三族注入的变量名不同（同一份代码在不同族上跑，模型看到的"惯用变量"是各家的惯例）：

    | 族 | 目标对象 | 首元素 | 说明 |
    |---|---|---|---|
    | `sheet` | `wb`（Workbook） | `ws` = `wb.Sheets(1)` | LLM 常忘写 `ws = ...` 直接引用，预绑定避免 NameError |
    | `doc` | `doc`（Document） | —— | 文档没有"第一张表"这种默认操作对象，不硬塞 |
    | `deck` | `prs`（Presentation） | `slide` = `prs.Slides(1)` | 同 sheet 的道理 |

    执行前把目标对象与其应用激活（脚本偶发读 ActiveXxx，需与注入的对象一致），
    再剥离片段内自建 COM 附着样板（见 `_strip_reattach`），确保操作落到真实打开的文件。
    脚本异常 → {ok:False, message, stdout}（业务结果，不抛 ComError）。调用方负责先附着目标对象。
    """
    import contextlib
    import io
    import sys
    import traceback

    try:
        target.Activate()
    except Exception:  # noqa: BLE001
        try:
            # 演示稿的 Activate 在 Window 上，Presentation 本身没有
            target.Windows(1).Activate()
        except Exception:  # noqa: BLE001
            pass
    try:
        app.Activate()
    except Exception:  # noqa: BLE001
        pass
    code = _strip_reattach(code, family)
    src_lines = code.splitlines()

    target_var = {FAMILY_SHEET: "wb", FAMILY_DOC: "doc", FAMILY_DECK: "prs"}.get(family, "wb")
    ns: dict = {"app": app, target_var: target}
    # 预绑定首个元素为惯用变量名（脚本里自定义会覆盖它）
    first_var, first_call = {
        FAMILY_SHEET: ("ws", lambda t: t.Sheets(1)),
        FAMILY_DECK: ("slide", lambda t: t.Slides(1)),
    }.get(family, (None, None))
    if first_var is not None:
        try:
            ns[first_var] = first_call(target)
        except Exception:  # noqa: BLE001
            pass
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out):
            exec(compile(code, "<gongweidazi-real-exec>", "exec"), ns)
    except Exception as e:  # noqa: BLE001
        # 只回类型+消息时（老实现）连在哪行失败都看不到——附片段内最后一帧的行号与该行源码
        lineno = None
        try:
            tb = traceback.extract_tb(sys.exc_info()[2])
            for fr in reversed(tb):
                if fr.filename == "<gongweidazi-real-exec>":
                    lineno = fr.lineno
                    break
        except Exception:  # noqa: BLE001
            pass
        msg = f"{type(e).__name__}: {e}"
        if lineno:
            msg += f"（脚本第 {lineno} 行"
            if 0 < lineno <= len(src_lines) and src_lines[lineno - 1].strip():
                msg += f"：{src_lines[lineno - 1].strip()[:120]}"
            msg += "）"
        return {"ok": False, "message": msg, "stdout": out.getvalue()}
    return {"ok": True, "stdout": out.getvalue()}


# ---------------------------------------------------------------------------
# 工作簿取样（snapshot）：读**用户此刻打开着的那一份**
# ---------------------------------------------------------------------------

SNAPSHOT_MAX_SHEETS = 20
SNAPSHOT_MAX_COLS = 200

#: COM 读错误格返回的是 VT_ERROR（0x800A0000 | XlCVError），低 16 位就是那个枚举值
_XL_ERR_BASE = 0x800A0000
_XL_ERR_TEXT = {
    2000: "#NULL!",
    2007: "#DIV/0!",
    2015: "#VALUE!",
    2023: "#REF!",
    2029: "#NAME?",
    2036: "#NUM!",
    2042: "#N/A",
}


def _norm_cell_val(v: Any) -> Any:
    """COM 单元格值 → 可 JSON 化的值（与 officecli 那条老路的输出同形）。

    进出要点：空 → ""；错误格是 VT_ERROR 的负数 HRESULT，低 16 位就是那个 `XlCVError`
    枚举（**不能**按「数值等于 2000/2007」判——那是正经数字，年份/金额里到处都是）；
    日期格 COM 直接给 datetime（`.Value` 而非 `.Value2`，不必自己翻序列号）。
    """
    if v is None or v == "":
        return ""
    if isinstance(v, bool):
        return v
    if isinstance(v, int):
        if v < -2_000_000_000:
            u = v & 0xFFFFFFFF
            if (u >> 16) == (_XL_ERR_BASE >> 16):
                return _XL_ERR_TEXT.get(u & 0xFFFF, "#ERROR")
        return v
    if isinstance(v, float):
        return v
    # pywintypes.datetime 是 datetime 子类；纯日期（零点整）按日期给，别拖一串 00:00:00
    if isinstance(v, datetime.datetime):
        if (v.hour, v.minute, v.second, v.microsecond) == (0, 0, 0, 0):
            return v.strftime("%Y-%m-%d")
        return v.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(v, datetime.date):
        return v.strftime("%Y-%m-%d")
    return str(v)


def snapshot_workbook(wb: Any, max_rows: int = 50) -> list[dict]:
    """打开着的工作簿 → 每表 {name, rowCount, columns, rows, truncated[, columnsTruncated, error]}。

    口径与客户端 `formatWorkbookSample` 对齐：**第 1 行是表头候选（columns）**、`rows` 从第 2 行起，
    `max_rows` 是「数据行数」（0 = 只读表头）。行/列上界读 `UsedRange`（只取两个数，不搬数据），
    真正取值只取 `max_rows+1` 行 × `SNAPSHOT_MAX_COLS` 列。单表失败 fail-open。
    """
    data_rows = max(0, int(max_rows))
    sheets: list[dict] = []
    try:
        book = wb.Sheets
        count = int(book.Count)
    except Exception as e:  # noqa: BLE001
        raise ComError(f"读取工作表列表失败: {e}") from e

    for i in range(1, count + 1):
        ws = book(i)
        name = str(ws.Name)
        try:
            ur = ws.UsedRange
            last_row = int(ur.Row) + int(ur.Rows.Count) - 1
            last_col = int(ur.Column) + int(ur.Columns.Count) - 1
        except Exception:  # noqa: BLE001
            last_row, last_col = 0, 0
        # UsedRange 在最空的那张表上也会回一个 A1 → 减掉这一格的假象
        if last_row <= 1 and last_col <= 1:
            try:
                if ws.Cells(1, 1).Value in (None, ""):
                    last_row, last_col = 0, 0
            except Exception:  # noqa: BLE001
                pass
        row_count = max(0, last_row)
        if i > SNAPSHOT_MAX_SHEETS:
            sheets.append({"name": name, "rowCount": row_count, "columns": [], "rows": [],
                           "truncated": True, "sampled": False})
            continue
        n_cols = min(last_col, SNAPSHOT_MAX_COLS)
        n_rows = min(last_row, data_rows + 1)
        if n_cols < 1 or n_rows < 1:
            sheets.append({"name": name, "rowCount": row_count, "columns": [], "rows": [],
                           "truncated": False})
            continue
        try:
            vals = ws.Range(ws.Cells(1, 1), ws.Cells(n_rows, n_cols)).Value
        except Exception as e:  # noqa: BLE001
            sheets.append({"name": name, "rowCount": row_count, "columns": [], "rows": [],
                           "truncated": True, "error": f"读取该 sheet 样本失败: {e}"})
            continue
        if not isinstance(vals, tuple):  # 单格区间返回标量
            vals = ((vals,),)
        elif vals and not isinstance(vals[0], tuple):  # 单行区间有时回一维
            vals = (vals,)
        grid = [[_norm_cell_val(v) for v in row] for row in vals]
        sheet: dict = {
            "name": name,
            "rowCount": row_count,
            "columns": grid[0] if grid else [],
            "rows": grid[1:1 + data_rows],
            "truncated": row_count > data_rows + 1,
        }
        if last_col > SNAPSHOT_MAX_COLS:
            sheet["columnsTruncated"] = True
        sheets.append(sheet)
    return sheets


# ---------------------------------------------------------------------------
# 文档取样（doc）与演示取样（deck）——与 snapshot_workbook 同一个口径：
# 读**用户此刻开着的那一份**（未保存的改动也在里面）
# ---------------------------------------------------------------------------

SNAPSHOT_MAX_PARAGRAPHS = 300
SNAPSHOT_MAX_TABLES = 10
SNAPSHOT_MAX_TABLE_ROWS = 20
SNAPSHOT_MAX_TABLE_COLS = 12
SNAPSHOT_MAX_SLIDES = 80
SNAPSHOT_MAX_SHAPES_PER_SLIDE = 40


def _clean_text(v: Any) -> str:
    """Word/PowerPoint 的文本 → 可读文本。

    ⚠️ Word 的 `Range.Text` 把**段落标记**也带出来（`\\r`），表格单元格末尾还多一个 `\\x07`
    （cell mark），软换行是 `\\x0b`。原样回给模型会让它以为文本里真有这些怪字符
    （模型会照着抄进它写的新字符串里）。这里软换行留成 `\\n`，段落标记与 cell mark 去掉
    ——"一段一条"由上层表达，不靠控制字符。
    """
    s = str(v or "")
    return s.replace("\x0b", "\n").replace("\r", "").replace("\x07", "")


def snapshot_document(doc: Any, max_paragraphs: int = SNAPSHOT_MAX_PARAGRAPHS) -> dict:
    """打开着的文档 → 段落清单（**带样式名**）+ 表格规模与左上角样本。

    为什么给样式名：公文/论文里"标题 1 / 正文"就是用户嘴里的"标题""正文"，模型据此才知道
    哪几段是标题。用 `NameLocal`——**本地化过的那个名字**才是用户在界面上看到的。
    ⚠️ 每条**带 `index`（`Paragraphs` 里的真实序号，从 1 起）**：空段落被跳过了，
    所以"列表里的第 n 条"≠"`doc.Paragraphs(n)`"——模型要改第几段得按这个 index 写。
    空段落不占位（空行不提供信息，只会把 `max_paragraphs` 吃光）。单段/单格失败 fail-open
    （与 `snapshot_workbook` 单表失败同一条）。
    """
    out: dict = {"kind": FAMILY_DOC, "paragraphCount": 0, "paragraphs": [], "tables": [], "truncated": False}
    try:
        out["name"] = str(doc.Name)
    except Exception:  # noqa: BLE001
        pass
    try:
        paras = doc.Paragraphs
        total = int(paras.Count)
    except Exception as e:  # noqa: BLE001
        raise ComError(f"读取段落失败: {e}") from e
    out["paragraphCount"] = total
    limit = max(0, int(max_paragraphs))
    for i in range(1, min(total, limit) + 1):
        try:
            p = paras(i)
            text = _clean_text(p.Range.Text)
            if not text.strip():
                continue
            style = ""
            try:
                style = str(p.Style.NameLocal)
            except Exception:  # noqa: BLE001
                pass
            out["paragraphs"].append({"index": i, "style": style, "text": text})
        except Exception:  # noqa: BLE001
            continue
    out["truncated"] = total > limit
    # 表格只给**规模 + 左上角样本**：整表搬出来会把上下文吃光，要看细节让模型自己 exec 去读
    try:
        tcount = int(doc.Tables.Count)
    except Exception:  # noqa: BLE001
        tcount = 0
    for ti in range(1, min(tcount, SNAPSHOT_MAX_TABLES) + 1):
        try:
            t = doc.Tables(ti)
            rows, cols = int(t.Rows.Count), int(t.Columns.Count)
            sample = []
            for r in range(1, min(rows, SNAPSHOT_MAX_TABLE_ROWS) + 1):
                line = []
                for c in range(1, min(cols, SNAPSHOT_MAX_TABLE_COLS) + 1):
                    try:
                        # 合并单元格里 Cell() 会抛——那一格按空处理（fail-open）
                        line.append(_clean_text(t.Cell(r, c).Range.Text))
                    except Exception:  # noqa: BLE001
                        line.append("")
                sample.append(line)
            out["tables"].append({"index": ti, "rows": rows, "cols": cols, "sample": sample})
        except Exception:  # noqa: BLE001
            continue
    return out


def snapshot_deck(prs: Any, max_slides: int = SNAPSHOT_MAX_SLIDES) -> dict:
    """打开着的演示 → 逐页的**文字**（按形状顺序，标题通常在最前）。

    只收有文字的形状；图表/图片/表格里的字要细节就让模型自己 `exec` 读那一页。
    """
    out: dict = {"kind": FAMILY_DECK, "slideCount": 0, "slides": [], "truncated": False}
    try:
        out["name"] = str(prs.Name)
    except Exception:  # noqa: BLE001
        pass
    try:
        slides = prs.Slides
        total = int(slides.Count)
    except Exception as e:  # noqa: BLE001
        raise ComError(f"读取幻灯片失败: {e}") from e
    out["slideCount"] = total
    limit = max(0, int(max_slides))
    for i in range(1, min(total, limit) + 1):
        try:
            shapes = slides(i).Shapes
            texts: list[str] = []
            for si in range(1, int(shapes.Count) + 1):
                if len(texts) >= SNAPSHOT_MAX_SHAPES_PER_SLIDE:
                    break
                try:
                    sh = shapes(si)
                    if not bool(sh.HasTextFrame) or not bool(sh.TextFrame.HasText):
                        continue
                    t = _clean_text(sh.TextFrame.TextRange.Text)
                    if t.strip():
                        texts.append(t)
                except Exception:  # noqa: BLE001
                    continue
            out["slides"].append({"index": i, "texts": texts})
        except Exception:  # noqa: BLE001
            continue
    out["truncated"] = total > limit
    return out


class ComAdapter(abc.ABC):

    #: 这一族是什么（`sheet` / `doc` / `deck`）。**子类必须覆写**——`run_snippet` 与
    #: `_strip_reattach` 靠它决定注入哪几个变量名、剥哪一套"重新附着"样板。
    family: str = FAMILY_SHEET

    @property
    @abc.abstractmethod
    def engine_name(self) -> str:
        """'excel' | 'word' | 'ppt' | 'wps'"""

    @classmethod
    @abc.abstractmethod
    def installed(cls) -> bool:
        """本机是否安装该引擎（registry 探测）"""

    @abc.abstractmethod
    def open(self, path: str) -> dict:
        """呼起真实应用（可见窗口）并打开文件。返回 {ok:True, engine, title?}"""

    @abc.abstractmethod
    def close(self) -> None:
        """退出应用（best-effort）"""

    # ---- real-exec：在已打开的文档上执行 AI 脚本（Excel/Word/PPT 持实例 / WPS 瞬时附着） ----
    def real_exec(self, path: str, code: str) -> dict:
        raise NotImplementedError("real-exec 未接入")

    # ---- snapshot：读**当前打开着的那一份**（伴随窗；不再走磁盘字节 + officecli） ----
    # 形状按族不同：sheet → 每表一条的 list；doc/deck → 单个 dict（见三个 snapshot_* 函数）
    def snapshot(self, path: str, max_rows: int = 50) -> Any:
        raise NotImplementedError("snapshot 未接入")
