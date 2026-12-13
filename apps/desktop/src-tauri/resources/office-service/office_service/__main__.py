"""GongWeiDaZi 本地文档服务（sidecar）。

客户端（Tauri 桌面端）的**本地能力**后端，HTTP POST JSON，文件一律 base64 字节进出：
- snapshot        读**用户此刻打开着的**工作簿 → 结构（sheet 名+行数）+ 每表前 N 行样本（喂 LLM）；走 COM
- convert         xlsx/xlsm/csv/tsv → csv/tsv/xlsx 字节（目录树右键「转为 …」；不含 xlsm）
- to-xlsm         xlsx/csv/tsv → xlsm 字节（保留内容 + 注入空/指定 VBA 工程；inject_vba 内部做安全扫描）
- legacy-to-x     .doc/.xls/.ppt �� .docx/.xlsx/.pptx 字节（随包 LibreOffice 引擎；预览 / 目录树「转为 …」/ 分享 三处共用）
- canvas-docx     iCook 画布的**模型计划 JSON** → .docx 字节（绝对定位那一族，见 canvas_docx.py；纸型/边距跟着设计走，不写死）
- canvas-xlsx     iCook 画布的**模型计划 JSON** → .xlsx 字节（一张表一个工作表，见 canvas_xlsx.py）
- x-to-legacy     .docx/.xlsx/.pptx → .doc/.xls/.ppt 字节（**本机 Office/WPS 的 COM**：随包引擎的矩阵不允许输出旧格式）
- detect-office   探测本机 Excel/WPS 是否安装（registry ProgID）
- real-open       用 COM 呼起真实 Excel/WPS 打开文件（可见窗口，持实例）
- real-exec       在已打开的 Excel/WPS 工作簿上实时执行 AI 脚本（COM worker 线程注入 app/wb，AST 拦截危险操作）
- close-workbook  关掉指定路径的工作簿（保持应用运行）——释放文件占用锁
- real-close      关闭引擎（best-effort）

旧二进制格式 .xls/.doc/.ppt 不再支持（上传层直接拒）。
"""
import base64
import csv
import http.server
import io
import json
import os
import pathlib
import re
import sys
import traceback

SERVICE_HOST = os.environ.get("OFFICE_HOST", "0.0.0.0")
SERVICE_PORT = int(os.environ.get("OFFICE_PORT", "3102"))
MAX_UPLOAD = 512 * 1024 * 1024  # 512MB，与 API 单文件上传上限对齐（200MB 文件 base64 后 274MB 也能进）


from office_service import gongweidazi_xlsm as _sx  # noqa: E402  xlsx→xlsm 转换（to-xlsm 端点）
from office_service import lobridge as _lo  # noqa: E402  随包 LibreOffice 的唯一调用点
from office_service.office_com import ComError, close_engine, close_workbook, detect_engines, engine_alive, read_snapshot, real_exec, real_open  # noqa: E402
# ── 报表数据层（2026-10-09 随报表编辑器一起恢复；源：c7949e0^ / fd94a33^）───────────────
# 四个模块各管一段：`datasets` 导入与画像（DuckDB）、`query_dsl` 把 Query DSL 编译成 SQL、
# `report_join` 联表、`semantic` 语义层、`report_schema` 报表协议校验 + 落盘、`report_cube`
# 物化数据（`<名>.dataset`）。**doc/deck 那几支没有一起回来**（那两族已删）。
# ⚠️ `datasets.py` 需要 `duckdb`（随包 python 的依赖，见 requirements.txt）。
from office_service import datasets  # noqa: E402  数据集（DuckDB 导入 + 画像）
from office_service import query_dsl  # noqa: E402  Query DSL 校验 + SQL 编译
from office_service import report_schema  # noqa: E402  报表协议（Report JSON 校验 + 落盘）
from office_service import report_cube  # noqa: E402  报表物化数据（预聚合 + 字典编码）

# csv/tsv → pandas 读 → openpyxl 写临时 xlsx（镜像已内置）
import openpyxl  # noqa: E402
import pandas as pd  # noqa: E402

#: 认的引擎名。**三族共用的两套应用**：MS Office 按族分三个名（三个独立程序，可能只装一部分），
#: WPS 只有一个名（`wps`）——它的三族由**文件后缀**在 `get_adapter` 里分派（见 office_com/factory.py）。
_ENGINES = ("excel", "word", "ppt", "wps")
_ENGINE_ERR = "engine 必须是 excel/word/ppt/wps 之一"


def _valid_engine(engine: str) -> bool:
    return engine in _ENGINES



# csv/tsv → xlsx 行/列封顶：防超大 csv 的 openpyxl 写耗时与表格爆炸
MAX_TABLE_ROWS = 5000
MAX_TABLE_COLS = 256


def _tabular_xlsx(data: bytes, sep: str, cap: bool = True) -> bytes:
    """csv/tsv → xlsx 字节（openpyxl）。

    首行写粗体 + 浅底色（把"表头"语义编码进单元格样式）；
    数字列整列转数值（仅"干净数字"：无前导零/千分位/科学计数）→ 单元格右对齐；
    前导零（001）、千分位、混合文本列保留字符串。
    cap=True（to-xlsm）：限 MAX_TABLE_ROWS×MAX_TABLE_COLS；cap=False（文件转换）：全量数据不截断。
    """
    raw = _read_text(data)  # utf-8-sig/utf-8/gbk/latin-1 兜底探测
    # on_bad_lines="warn"：参差行（字段数不符）跳过而非整个文件 500，转换不因一行脏数据挂掉
    df = pd.read_csv(io.StringIO(raw), sep=sep, dtype=object, keep_default_na=False, on_bad_lines="warn")
    if cap:
        df = df.head(MAX_TABLE_ROWS).iloc[:, :MAX_TABLE_COLS]
    _NUM_RE = re.compile(r"^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$")
    for col in df.columns:
        s = df[col].astype(str).str.strip()
        ok = s.str.match(_NUM_RE)
        nonempty = s != ""
        if nonempty.any() and (ok == nonempty).all():
            df[col] = pd.to_numeric(s, errors="coerce")
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "表格"
    for ci, col in enumerate(df.columns, 1):
        cell = ws.cell(1, ci, "" if col is None else str(col))
        cell.font = openpyxl.styles.Font(bold=True)
        cell.fill = openpyxl.styles.PatternFill("solid", fgColor="DCE6F1")
    for ri, (_, row) in enumerate(df.iterrows(), 2):
        for ci, v in enumerate(row, 1):
            if v is None or str(v) == "":
                continue
            ws.cell(ri, ci, v)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
def _read_text(data: bytes) -> str:
    """字节 → 文本：utf-8-sig/utf-8/gbk/latin-1 兜底探测（中文 Excel 导出的 GBK csv 必需）。"""
    for enc in ("utf-8-sig", "utf-8", "gbk", "latin-1"):
        try:
            return data.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return data.decode("utf-8", errors="replace")





def _tabular_bytes(grid: list, delimiter: str) -> bytes:
    """rows → CSV/TSV 字节（UTF-8 带 BOM：Excel 打开中文不乱码）。csv.writer 保证字段正确转义（含逗号/引号/换行的单元格）。"""
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=delimiter, lineterminator="\r\n")
    for row in grid:
        w.writerow(row)
    return ("﻿" + buf.getvalue()).encode("utf-8")


def _xlsx_to_tabular(data: bytes, delimiter: str) -> bytes:
    """xlsx 首个工作表 → csv/tsv 字节（UTF-8 BOM；openpyxl read_only 流式，不截断）。"""
    wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    grid = []
    try:
        for row in wb.active.iter_rows(values_only=True):
            grid.append(["" if v is None else str(v) for v in row])
    finally:
        wb.close()
    return _tabular_bytes(grid, delimiter)


def _xlsm_to_xlsx(data: bytes) -> bytes:
    """xlsm 字节 → xlsx 字节：openpyxl 重存（keep_vba=False 丢弃 VBA 工程，数据/样式保留）。"""
    wb = openpyxl.load_workbook(io.BytesIO(data))
    try:
        buf = io.BytesIO()
        wb.save(buf)
        return buf.getvalue()
    finally:
        wb.close()


# 转换用的 Node 小脚本（走 kit 的通用 convert：目标格式由**输出后缀**决定）。
# 为什么内联 `-e` 而不是落一个 .mjs：这段只在需要时跑一次，落文件反而多一处要装配的东西。
_LEGACY_NODE_SCRIPT = """
// ⚠️ `-e` 时**没有脚本名**：参数从 argv[1] 起（写成 slice(2) 会把 kit 路径吃掉，
//    报 ERR_UNSUPPORTED_ESM_URL_SCHEME——看着像 URL 有问题，其实是少取了一个）
const [kitUrl, src, dst] = process.argv.slice(1)
const { createConverter } = await import(kitUrl)
const conv = await createConverter({ timeoutMs: 120000 })
try {
  await conv.convert({ inputPath: src, outputPath: dst })
} finally {
  await conv.dispose?.()
}
"""

# 源后缀 → 目标后缀：**只允许同族**（Word→Word、Excel→Excel、PPT→PPT）。
# kit 自己的矩阵也是这么划的（doc/docx/odt 一族），这里再挡一道，免得把 .doc 转成 .pptx 这种荒唐组合发下去。
_LEGACY_PAIRS = {"doc": "docx", "xls": "xlsx", "ppt": "pptx"}


# 带 X → 旧版二进制：**只能用本机装的 Office/WPS 的 COM**。
# 为什么不用随包引擎：它的转换矩阵**不允许输出旧格式**（`docx → doc` 会被引擎直接拒，实测），
# 所以两个方向用两个引擎——旧→新走随包（零依赖、秒级），新→旧走本机 Office/WPS。
# 没装就明确报"本机没装 Word/WPS"，不要让人对着一个失败猜。
_LEGACY_SAVE_PLANS = {
    # 目标后缀: (可用的 ProgID，按优先级), SaveAs 的格式常量
    "doc": (("Word.Application", "KWPS.Application"), 0),          # wdFormatDocument97
    "xls": (("Excel.Application", "KET.Application"), 56),         # xlExcel8（97-2003 工作簿）
    "ppt": (("PowerPoint.Application", "KWPP.Application", "WPS.Application"), 1),  # ppSaveAsPresentation
}

_LEGACY_PS_TEMPLATE = r"""
$ErrorActionPreference = 'Stop'
$progIds = @({progids})
$src = '{src}'; $dst = '{dst}'; $fmt = {fmt}
$app = $null; $used = ''
foreach ($p in $progIds) {{ try {{ $app = New-Object -ComObject $p; $used = $p; break }} catch {{ }} }}
if (-not $app) {{ Write-Output 'NOENGINE'; exit 3 }}
try {{
  if ($used -like '*PowerPoint*' -or $used -like 'KWPP*' -or $used -eq 'WPS.Application') {{
    $doc = $app.Presentations.Open($src, $true, $false, $false)
  }} elseif ($used -like '*Excel*' -or $used -like 'KET*') {{
    $doc = $app.Workbooks.Open($src, 0, $true)
  }} else {{
    $doc = $app.Documents.Open($src, $false, $true)
  }}
  $doc.SaveAs([ref]$dst, [ref]$fmt)
  $doc.Close($false)
  Write-Output 'OK'
}} finally {{ try {{ $app.Quit() }} catch {{ }} }}
"""


def _x_to_legacy(data: bytes, src_name: str, dst: str) -> bytes:
    """带 X（.docx/.xlsx/.pptx）→ 旧版二进制（.doc/.xls/.ppt），走本机 Office/WPS 的 COM。"""
    import subprocess, tempfile
    plan = _LEGACY_SAVE_PLANS.get(dst)
    if not plan:
        raise RuntimeError("只能转成 .doc/.xls/.ppt")
    progids, fmt = plan
    src_ext = src_name.rsplit(".", 1)[-1].lower() if "." in src_name else ""
    with tempfile.TemporaryDirectory(prefix="sp-x2legacy-") as tmp:
        src = pathlib.Path(tmp) / f"in.{src_ext}"
        out = pathlib.Path(tmp) / f"out.{dst}"
        src.write_bytes(data)
        # 路径里的单引号会破掉 PowerShell 字面量（极少见但会静默转错），先挡掉
        for pth in (str(src), str(out)):
            if "'" in pth:
                raise RuntimeError("路径里带单引号，转换器处理不了")
        script = _LEGACY_PS_TEMPLATE.format(
            progids=", ".join(f"'{p}'" for p in progids),
            src=str(src).replace("\\", "\\"),
            dst=str(out).replace("\\", "\\"),
            fmt=fmt,
        )
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
            capture_output=True,
            timeout=180,
        )
        stdout = (proc.stdout or b"").decode("utf-8", "replace")
        if "NOENGINE" in stdout:
            raise RuntimeError("本机没装 Word/WPS（或对应组件），转不出旧格式——这一档要用本机 Office/WPS；旧格式转新格式那条路不依赖它")
        if proc.returncode != 0 or not out.is_file():
            err = ((proc.stderr or b"").decode("utf-8", "replace") + stdout).strip()
            raise RuntimeError(f"转换失败：{err[-300:] or '引擎没有产出文件'}")
        return out.read_bytes()


def _legacy_to_x(data: bytes, src_ext: str, dst: str) -> bytes:
    """用**随包 LibreOffice 引擎**把 .doc/.xls/.ppt 转成带 X 的格式。

    实现（node 桥、kit 路径、环境变量）都在 `lobridge` 一处——工具箱的「Office → PDF/图片」
    走的是同一个入口，两处各写一份必然漂。
    """
    import tempfile

    with tempfile.TemporaryDirectory(prefix="sp-legacy-") as tmp:
        src = pathlib.Path(tmp) / ("in.%s" % src_ext)
        out = pathlib.Path(tmp) / ("out.%s" % dst)
        src.write_bytes(data)
        _lo.convert(src, out)
        return out.read_bytes()

def _convert_tabular(data: bytes, src_ext: str, dst: str) -> bytes:
    """xlsx/xlsm/csv/tsv 源 → csv/tsv/xlsx 目标（不含 xlsm；xlsm 走 to-xlsm）。
    xlsx/xlsm → csv/tsv：openpyxl 读首个工作表；xlsm → xlsx：去 VBA 重存；
    csv/tsv → xlsx：复用 _tabular_xlsx（cap=False 全量）；csv ↔ tsv：csv.reader 重定界（保留引号转义/结构）。"""
    if src_ext in ("xlsx", "xlsm"):
        if src_ext == "xlsm" and dst == "xlsx":
            return _xlsm_to_xlsx(data)
        return _xlsx_to_tabular(data, "\t" if dst == "tsv" else ",")
    sep = "\t" if src_ext == "tsv" else ","
    if dst == "xlsx":
        return _tabular_xlsx(data, sep, cap=False)
    raw = _read_text(data)
    rows = list(csv.reader(io.StringIO(raw), delimiter=sep))
    return _tabular_bytes(rows, "\t" if dst == "tsv" else ",")


# real-exec 的脚本黑名单（安全红线：AI 脚本禁止删除文件 / 起子进程 / 杀进程 / 动态执行）。
# 网络不拦 —— 产品需要脚本出网（下载/上传数据）。
_BLOCKED_DELETION = {
    "os": {"remove", "unlink", "rmdir", "removedirs"},
    "shutil": {"rmtree"},
}
_BLOCKED_PATH_METHODS = {"unlink", "rmdir"}
# 子进程逃逸：可借 shell/外部工具绕过沙箱约束（含 exec rm 删除）
_BLOCKED_MODULES = {"subprocess", "pty", "pexpect", "importlib", "ctypes", "_ctypes", "mmap", "multiprocessing", "concurrent", "concurrent.futures"}
# os 危险函数：起子进程 / 同 uid 直接杀 HTTP 服务进程
_BLOCKED_OS_FUNCS = {
    "system", "popen",
    "spawnl", "spawnle", "spawnlp", "spawnlpe",
    "spawnv", "spawnve", "spawnvp", "spawnvpe",
    "execl", "execle", "execlp", "execlpe",
    "execv", "execve", "execvp", "execvpe",
    "posix_spawn", "posix_spawnp",
    "fork", "forkpty", "startfile",
    "kill", "killpg",
}
_BLOCKED_SIGNAL_FUNCS = {"kill", "killpg", "raise_signal", "pthread_kill"}
# 动态执行：eval/exec/compile 是绕过静态 AST 分析的通道
_BLOCKED_BUILTINS = {"eval", "exec", "compile", "__import__"}


def script_blocked_ops(source: str) -> list[str]:
    """用 Python ast 扫描脚本中的被禁操作；返回命中的操作名列表（无则空）。

    覆盖：删除（os.*/shutil.rmtree/pathlib）、子进程逃逸（subprocess/pty/os.system/os.fork 等）、
    同 uid 杀进程（os.kill/signal.kill）、动态执行（eval/exec/compile/__import__/importlib）。
    权威解析而非字符串匹配 —— 注释/字符串里出现 "os.remove" 不算数，不产生误伤。
    """
    import ast

    tree = ast.parse(source)
    # import 绑定：名字 -> (模块名, 函数名?)。from os import remove as rm → rm -> ('os','remove')；
    # import os as o → o -> ('os', None)。
    bindings: dict[str, tuple[str, str | None]] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                module = alias.name.split(".")[0]
                bindings[alias.asname or module] = (module, None)
        elif isinstance(node, ast.ImportFrom) and node.module:
            for alias in node.names:
                if alias.name == "*":
                    continue
                bindings[alias.asname or alias.name] = (node.module, alias.name)

    hits: list[str] = []
    for node in ast.walk(tree):
        # 模块导入黑名单：import subprocess / from subprocess import run / import importlib ...
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            modules = (
                [alias.name.split(".")[0] for alias in node.names]
                if isinstance(node, ast.Import)
                else [node.module] if node.module else []
            )
            for mod in modules:
                if mod in _BLOCKED_MODULES:
                    hits.append(f"import {mod}")
            continue
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if isinstance(func, ast.Attribute):
            if isinstance(func.value, ast.Name):
                base = func.value.id
                binding = bindings.get(base)
                if binding and binding[1] is None:
                    base = binding[0]  # import os as o → 还原成 os
                if base in _BLOCKED_DELETION and func.attr in _BLOCKED_DELETION[base]:
                    hits.append(f"{base}.{func.attr}")
                    continue
                if base == "os" and func.attr in _BLOCKED_OS_FUNCS:
                    hits.append(f"os.{func.attr}")
                    continue
                if base == "signal" and func.attr in _BLOCKED_SIGNAL_FUNCS:
                    hits.append(f"signal.{func.attr}")
                    continue
            # pathlib：Path(...).unlink() / Path(...).rmdir()（基底是 Call 也能命中）
            if func.attr in _BLOCKED_PATH_METHODS:
                hits.append(f"path.{func.attr}")
        elif isinstance(func, ast.Name):
            binding = bindings.get(func.id)
            if binding and binding[1]:
                module, attr = binding
                if module in _BLOCKED_DELETION and attr in _BLOCKED_DELETION[module]:
                    hits.append(f"{module}.{attr}")
                    continue
                if module == "os" and attr in _BLOCKED_OS_FUNCS:
                    hits.append(f"os.{attr}")
                    continue
                if module == "signal" and attr in _BLOCKED_SIGNAL_FUNCS:
                    hits.append(f"signal.{attr}")
                    continue
                if module == "builtins" and attr in _BLOCKED_BUILTINS:
                    hits.append(attr)
                    continue
            # 动态执行内置函数直调（eval(...) / exec(...) / __import__(...))
            if func.id in _BLOCKED_BUILTINS:
                hits.append(func.id)
    return hits


def dangerous_literals(source: str) -> str | None:
    """硬编码的大循环上界（range 的字面量参数 ≥ 5 位）：多半是凭空凑的行数——
    跑完不报错，只是静默产出一份没人要的数据。返回命中的数字文案，无则 None。

    只看 AST：字符串/注释里出现 100000 不算数（正则时代会误伤）。"""
    import ast

    try:
        tree = ast.parse(source)
    except SyntaxError:
        return None
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "range":
            for arg in node.args:
                # 负数/一元运算不认，只看直接的字面量
                if isinstance(arg, ast.Constant) and isinstance(arg.value, int) and arg.value >= 100000:
                    return str(arg.value)
    return None


# 沙箱自带的那几个文件：种子进沙箱、但不回传（snippet/辅助库不是产出）。
# 回传与镜像删除用的是同一张名单——两边都认它们「不是产物」。
class OfficeHandler(http.server.BaseHTTPRequestHandler):
    def do_POST(self):  # noqa: N802
        try:
            length = int(self.headers.get("Content-Length", 0))
            if length > MAX_UPLOAD:
                return self._respond_json(413, {"ok": False, "category": "BAD_REQUEST", "message": "payload too large"})
            raw = self.rfile.read(length)
            req = json.loads(raw.decode("utf-8"))
            self._handle(req)
        except json.JSONDecodeError:
            self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "invalid JSON"})
        except Exception as e:  # noqa: BLE001
            traceback.print_exc(file=sys.stderr)
            self._respond_json(500, {"ok": False, "category": "INTERNAL_ERROR", "message": str(e)})

    def _handle(self, req: dict):
        cmd = req.get("cmd")
        try:
            if cmd and cmd.startswith("fileops-"):
                # 「工具箱」那条路：**纯确定性文件操作，不调模型**（docs/FREE-TOOLS-PLAN.md）。
                # 入参与产出都是**绝对路径**——字节不进 JSON（一份 200MB 的 PDF 走 base64 会变 266MB）。
                # 路径闸：调用方在 `root` 里给允许的目录，服务端强制每个 in/out 都在其内。
                from office_service import fileops as _fo

                fn = _fo.OPS.get(cmd[len("fileops-"):])
                if fn is None:
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST",
                                                    "message": "不认识的文件操作：%s" % cmd})
                try:
                    result = fn(root=(req.get("root") or None), **(req.get("args") or {}))
                except NotImplementedError as e:
                    return self._respond_json(501, {"ok": False, "category": "NOT_IMPLEMENTED", "message": str(e)})
                except RuntimeError as e:
                    return self._respond_json(422, {"ok": False, "category": "FILEOP_FAILED", "message": str(e)})
                return self._respond_json(200, {"ok": True, "result": result})

            if cmd == "canvas-docx":
                # i 族画布 → .docx（**绝对定位**那一族，见 office_service/canvas_docx.py）。
                # 入参是一份**计划 JSON**（元素 + 纸型，毫米/像素），产出是 .docx 字节。
                # 与老族那份 doc_docx 是两回事：那份按段落流排，这份按 framePr 绝对定位。
                from office_service import canvas_docx as _cd

                plan = req.get("plan")
                # 两种形状都收：`{ paper, elements[] }`（**单页**，老形状）与
                # `{ pages: [{paper, elements[]}, …] }`（**整份**，每页一节、各带自己的纸型）。
                if not isinstance(plan, dict) or not (
                    isinstance(plan.get("elements"), list) or isinstance(plan.get("pages"), list)
                ):
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST",
                                                    "message": "plan 必须是 { paper, elements[] } 或 { pages[] }"})
                try:
                    out = _cd.build(plan)
                except Exception as e:  # noqa: BLE001
                    return self._respond_json(422, {"ok": False, "category": "CANVAS_DOCX_FAILED", "message": str(e)})
                base = (req.get("name") or "canvas").rsplit(".", 1)[0]
                return self._respond_json(200, {
                    "ok": True,
                    "name": base + ".docx",
                    "data": base64.b64encode(out).decode("ascii"),
                })

            if cmd == "canvas-xlsx":
                # i 族画布 → .xlsx（**一张表一个工作表**，见 office_service/canvas_xlsx.py）。
                # 入参与 canvas-docx 同形：一份计划 JSON（工作表 + 网格 + 合并关系）。
                from office_service import canvas_xlsx as _cx

                plan = req.get("plan")
                if not isinstance(plan, dict) or not isinstance(plan.get("sheets"), list):
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST",
                                                    "message": "plan 必须是 { sheets[] }"})
                try:
                    out = _cx.build(plan)
                except ValueError as e:
                    return self._respond_json(422, {"ok": False, "category": "CANVAS_XLSX_FAILED", "message": str(e)})
                except Exception as e:  # noqa: BLE001
                    return self._respond_json(422, {"ok": False, "category": "CANVAS_XLSX_FAILED", "message": str(e)})
                base = (req.get("name") or "canvas").rsplit(".", 1)[0]
                return self._respond_json(200, {
                    "ok": True,
                    "name": base + ".xlsx",
                    "data": base64.b64encode(out).decode("ascii"),
                })


            if cmd == "snapshot":
                # 读**用户此刻打开着的那一份**（伴随窗）：走 COM，不再回磁盘读字节——
                # 未保存的改动也在里面，而那正是伴随窗的前提（「用户开着的那份」）。
                engine = req.get("engine") or ""
                path = req.get("path") or ""
                if not _valid_engine(engine):
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": _ENGINE_ERR})
                if not isinstance(path, str) or not path.strip():
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "缺少 path"})
                if not pathlib.Path(path).is_file():
                    return self._respond_json(400, {"ok": False, "category": "REAL_OPEN_FILE_MISSING", "message": f"文件不存在: {path}"})
                try:
                    max_rows = int(req.get("maxRows", 50))
                except (TypeError, ValueError):
                    max_rows = 50
                try:
                    sheets = read_snapshot(engine, path, max_rows)
                    return self._respond_json(200, {"ok": True, "snapshot": sheets})
                except ComError as e:
                    return self._respond_json(422, {"ok": False, "category": "SNAPSHOT_FAILED", "message": e.user_message})
                except Exception as e:  # noqa: BLE001
                    return self._respond_json(422, {"ok": False, "category": "SNAPSHOT_FAILED", "message": str(e)})

            if cmd == "to-xlsm":
                # xlsx 字节 → xlsm 字节（保留内容 + 注入空/指定 VBA 工程；inject_vba 内部做安全扫描）
                try:
                    data = base64.b64decode(req.get("data", ""))
                except Exception:
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "data 不是合法 base64"})
                name = req.get("name", "") or ""
                vba_modules = req.get("vbaModules") or {}
                this_workbook = req.get("thisWorkbook") or ""
                if not name or not data:
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "缺少 name/data"})
                try:
                    code_page = int(req.get("codePage", 936) or 936)
                except (TypeError, ValueError):
                    code_page = 936
                try:
                    # csv/tsv → 先转 xlsx 再嵌 VBA 工程（复用预览的 _tabular_xlsx：表头样式/数字列/行列封顶）
                    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
                    if ext in ("csv", "tsv"):
                        sep = "\t" if ext == "tsv" else ","
                        data = _tabular_xlsx(data, sep)
                    xlsm = _sx.xlsx_to_xlsm_bytes(
                        data,
                        code_page=code_page,
                        modules=vba_modules if isinstance(vba_modules, dict) and vba_modules else None,
                        this_workbook=this_workbook or None,
                    )
                    base = name.rsplit(".", 1)[0] if "." in name else name
                    return self._respond_json(200, {
                        "ok": True,
                        "xlsmName": base + ".xlsm",
                        "data": base64.b64encode(xlsm).decode("ascii"),
                    })
                except ValueError as e:
                    return self._respond_json(422, {"ok": False, "category": "VBA_REJECTED", "message": str(e)})
                except Exception as e:  # noqa: BLE001
                    return self._respond_json(422, {"ok": False, "category": "TO_XLSM_FAILED", "message": str(e)})

            if cmd == "run-python":
                # 本地 Agent 的代码执行口：在**工作区 cwd** 里跑一段 Python。
                # 随包 Python = sys.executable；`-I` 隔离用户 site，`-X utf8` 固定中文输出。
                import subprocess
                code = req.get("code")
                root = req.get("root")
                cwd = req.get("cwd") or root
                if not isinstance(code, str) or not code.strip():
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "缺少 code"})
                if not isinstance(root, str) or not root.strip():
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "缺少 root"})
                try:
                    root_q = pathlib.Path(root).resolve()
                    cwd_q = pathlib.Path(cwd).resolve()
                    cwd_q.relative_to(root_q)
                except (OSError, ValueError):
                    return self._respond_json(400, {"ok": False, "category": "PATH_DENIED", "message": "cwd 必须在工作区内"})
                cwd_q.mkdir(parents=True, exist_ok=True)
                try:
                    timeout_sec = float(req.get("timeoutSec", 120) or 120)
                except (TypeError, ValueError):
                    timeout_sec = 120.0
                env = os.environ.copy()
                env["PYTHONIOENCODING"] = "utf-8"
                env["PYTHONUTF8"] = "1"
                try:
                    proc = subprocess.run(
                        [sys.executable, "-I", "-X", "utf8", "-c", code],
                        cwd=str(cwd_q),
                        env=env,
                        capture_output=True,
                        timeout=timeout_sec,
                    )
                except subprocess.TimeoutExpired:
                    return self._respond_json(200, {
                        "ok": False, "category": "PYTHON_TIMEOUT",
                        "message": "Python 执行超时（%ss）" % int(timeout_sec),
                        "stdout": "", "stderr": "", "code": None,
                    })
                stdout = (proc.stdout or b"").decode("utf-8", "replace")[-20000:]
                stderr = (proc.stderr or b"").decode("utf-8", "replace")[-20000:]
                return self._respond_json(200, {
                    "ok": proc.returncode == 0,
                    "code": proc.returncode,
                    "stdout": stdout,
                    "stderr": stderr,
                    "message": "" if proc.returncode == 0 else "Python 退出码 %d" % proc.returncode,
                })

            if cmd == "convert":
                # xlsx/xlsm/csv/tsv → csv/tsv/xlsx 字节（目录树右键「转为 csv/tsv/xlsx」；xlsm 走 to-xlsm）
                try:
                    data = base64.b64decode(req.get("data", ""))
                except Exception:
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "data 不是合法 base64"})
                name = req.get("name", "") or ""
                dst = (req.get("dst", "") or "").lower()
                if not name or not data or dst not in ("csv", "tsv", "xlsx"):
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "缺少 name/data 或 dst 非法"})
                src_ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
                if src_ext not in ("xlsx", "xlsm", "csv", "tsv"):
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "源文件仅支持 xlsx/xlsm/csv/tsv"})
                if src_ext == dst:
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "目标格式与源相同"})
                try:
                    out = _convert_tabular(data, src_ext, dst)
                    base = name.rsplit(".", 1)[0] if "." in name else name
                    return self._respond_json(200, {
                        "ok": True,
                        "name": base + "." + dst,
                        "data": base64.b64encode(out).decode("ascii"),
                    })
                except Exception as e:  # noqa: BLE001
                    return self._respond_json(422, {"ok": False, "category": "CONVERT_FAILED", "message": str(e)})

            if cmd == "legacy-to-x":
                # .doc/.xls/.ppt → 带 X 的格式。三处共用：预览、目录树「转为 …」、分享（分享前自动转）。
                try:
                    data = base64.b64decode(req.get("data", ""))
                except Exception:
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "data 不是合法 base64"})
                name = req.get("name", "") or ""
                dst = (req.get("dst", "") or "").lower()
                src_ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
                if not name or not data or _LEGACY_PAIRS.get(src_ext) != dst:
                    return self._respond_json(400, {
                        "ok": False,
                        "category": "BAD_REQUEST",
                        "message": "只支持同族转换：.doc→.docx、.xls→.xlsx、.ppt→.pptx",
                    })
                try:
                    out = _legacy_to_x(data, src_ext, dst)
                    base = name.rsplit(".", 1)[0] if "." in name else name
                    return self._respond_json(200, {
                        "ok": True,
                        "name": base + "." + dst,
                        "data": base64.b64encode(out).decode("ascii"),
                    })
                except Exception as e:  # noqa: BLE001
                    return self._respond_json(422, {"ok": False, "category": "LEGACY_CONVERT_FAILED", "message": str(e)})

            if cmd == "x-to-legacy":
                # 带 X → 旧版二进制（本机 Office/WPS 的 COM）。目录树「转为 doc/xls/ppt」用。
                try:
                    data = base64.b64decode(req.get("data", ""))
                except Exception:
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "data 不是合法 base64"})
                name = req.get("name", "") or ""
                dst = (req.get("dst", "") or "").lower()
                src_ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
                pairs = {"docx": "doc", "xlsx": "xls", "pptx": "ppt"}
                if not name or not data or pairs.get(src_ext) != dst:
                    return self._respond_json(400, {
                        "ok": False,
                        "category": "BAD_REQUEST",
                        "message": "只支持同族回退：.docx→.doc、.xlsx→.xls、.pptx→.ppt",
                    })
                try:
                    out = _x_to_legacy(data, name, dst)
                    base = name.rsplit(".", 1)[0] if "." in name else name
                    return self._respond_json(200, {
                        "ok": True,
                        "name": base + "." + dst,
                        "data": base64.b64encode(out).decode("ascii"),
                    })
                except Exception as e:  # noqa: BLE001
                    return self._respond_json(422, {"ok": False, "category": "X_TO_LEGACY_FAILED", "message": str(e)})

            if cmd == "detect-office":
                return self._respond_json(200, {"ok": True, "engines": detect_engines()})

            if cmd == "engine-alive":
                engine = req.get("engine") or ""
                if not _valid_engine(engine):
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": _ENGINE_ERR})
                return self._respond_json(200, {"ok": True, "alive": engine_alive(engine)})

            if cmd == "real-open":
                engine = req.get("engine") or req.get("app") or ""
                path = req.get("path") or ""
                if not _valid_engine(engine):
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": _ENGINE_ERR})
                if not isinstance(path, str) or not path.strip():
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "缺少 path"})
                if not pathlib.Path(path).is_file():
                    return self._respond_json(400, {"ok": False, "category": "REAL_OPEN_FILE_MISSING", "message": f"文件不存在: {path}"})
                try:
                    res = real_open(engine, path)
                    return self._respond_json(200, {"ok": True, **res})
                except ComError as e:
                    return self._respond_json(422, {"ok": False, "category": "REAL_OPEN_FAILED", "message": e.user_message})
                except Exception as e:  # noqa: BLE001
                    return self._respond_json(422, {"ok": False, "category": "REAL_OPEN_FAILED", "message": str(e)})

            if cmd == "close-workbook":
                # 关闭指定路径的工作簿（保持应用运行）——生成 .xlsm 前释放旧文件占用锁。
                # ⚠️ 客户端今天**不发**它（`convertToSibling` 走的是"撞名就顺延序号"那条路），
                #    但方案 §1.1 把它列在保留清单里：它是"文件被占用"时唯一的解套口，别按 0 引用删。
                engine = req.get("engine") or req.get("app") or ""
                path = req.get("path") or ""
                if not _valid_engine(engine):
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": _ENGINE_ERR})
                if not isinstance(path, str) or not path.strip():
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "缺少 path"})
                close_workbook(engine, path)
                return self._respond_json(200, {"ok": True})

            if cmd == "real-close":
                return self._respond_json(200, close_engine(req.get("engine") or req.get("app") or ""))

            if cmd == "real-exec":
                engine = req.get("engine") or ""
                path = req.get("path") or ""
                code = req.get("code") or ""
                if not _valid_engine(engine):
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": _ENGINE_ERR})
                if not isinstance(path, str) or not pathlib.Path(path).is_file():
                    return self._respond_json(400, {"ok": False, "category": "REAL_EXEC_FILE_MISSING", "message": f"文件不存在: {path}"})
                if not isinstance(code, str) or not code.strip():
                    return self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": "缺少 code"})
                blocked = script_blocked_ops(code)
                if blocked:
                    return self._respond_json(200, {
                        "ok": False,
                        "category": "REAL_EXEC_BLOCKED",
                        "message": f"代码包含禁止的操作: {', '.join(blocked)}",
                        "blockedOps": blocked,
                    })
                # 纯猜/凑出来的大循环上界：跑完不报错、只会静默产出错数据 → 在环境侧用 AST 拦
                # （原先在客户端用正则判，会把字符串里出现的数字也算上，且分不清意图）
                big = dangerous_literals(code)
                if big:
                    return self._respond_json(200, {
                        "ok": False,
                        "category": "REAL_EXEC_BLOCKED",
                        "message": f"循环上界是硬编码的大数字 {big}，多半不是真实数据量。表里确有这么多行就用实际"
                                   f"行数（ur = ws.UsedRange; last = ur.Row + ur.Rows.Count - 1）；若是凭空凑的数，"
                                   f"改成用户要求的数量。",
                    })
                try:
                    timeout_sec = float(req.get("timeoutSec", 120) or 120)
                except (TypeError, ValueError):
                    timeout_sec = 120.0
                try:
                    res = real_exec(engine, path, code, timeout_sec)
                    return self._respond_json(200, {"ok": True, **res})
                except ComError as e:
                    return self._respond_json(200, {"ok": False, "category": "REAL_EXEC_FAILED", "message": e.user_message})
                except Exception as e:  # noqa: BLE001
                    return self._respond_json(200, {"ok": False, "category": "REAL_EXEC_FAILED", "message": str(e)})

            # ── 报表数据层（2026-10-09 恢复；路由与 8e1028a^ 的逐字相同，doc/deck 那三档没回来）──
            if cmd == "dataset-import":
                return self._respond_json(200, datasets.dataset_import(req))

            if cmd == "dataset-profile":
                return self._respond_json(200, datasets.dataset_profile(req))

            if cmd == "dataset-model":
                return self._respond_json(200, datasets.dataset_model(req))

            if cmd == "dataset-inspect":
                return self._respond_json(200, datasets.dataset_inspect(req))

            if cmd == "dataset-query":
                return self._respond_json(200, query_dsl.dataset_query(req))

            if cmd == "dataset-drop":
                return self._respond_json(200, datasets.dataset_drop(req))

            if cmd == "dataset-prev":
                return self._respond_json(200, datasets.dataset_prev(req))

            if cmd == "report-save":
                return self._respond_json(200, report_schema.report_save(req))

            if cmd == "report-cube":
                return self._respond_json(200, report_cube.report_cube(req))

            self._respond_json(400, {"ok": False, "category": "BAD_REQUEST", "message": f"unknown cmd {cmd}"})
        except Exception as e:  # noqa: BLE001
            traceback.print_exc(file=sys.stderr)
            self._respond_json(500, {"ok": False, "category": "INTERNAL_ERROR", "message": str(e)})

    def _respond_json(self, status: int, obj: dict):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):  # noqa: A002
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    server = http.server.ThreadingHTTPServer((SERVICE_HOST, SERVICE_PORT), OfficeHandler)
    print(f"office-service listening on http://{SERVICE_HOST}:{SERVICE_PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
