"""GongWeiDaZi 宏工作簿辅助库 —— AI 脚本用它把生成的 VBA 注入 .xlsm。

用法（AI 生成的沙箱脚本内）：

    import gongweidazi_xlsm

    # 1) 取一个带空 VBA 工程的 openpyxl 工作簿（必须用它起步，不能用 openpyxl.Workbook()）
    wb = gongweidazi_xlsm.template_workbook()   # 默认 936：中文/通用（支持中文+英文宏）
    # 英文/西欧用户生成英文宏文件：wb = gongweidazi_xlsm.template_workbook(code_page=1252)
    ws = wb.active
    ws.title = "报价单"
    # ... openpyxl 写内容 ...
    wb.save(out_xlsm_path)          # 存为 .xlsm，VBA 工程随模板保留

    # 2) 注入 AI 生成的 VBA（就地修改，返回 warn 级安全发现）
    warnings = gongweidazi_xlsm.inject_vba(
        out_xlsm_path,
        modules={"Module1": vba_body},        # 标准模块：已存在则覆盖，不存在则新建
        this_workbook=wb_open_body,           # Workbook_Open 等事件（可省略）
    )

    # 3) 修改【用户上传的】宏工作簿：从用户文件起步（保留数据 + 现有宏），禁从模板重建
    wb2 = gongweidazi_xlsm.load_vba_workbook(user_xlsm_path)  # openpyxl 工作簿，含用户数据+VBA
    ws2 = wb2.active
    # ... openpyxl 改数据 / 加内容 ...
    wb2.save(out_xlsm_path)
    gongweidazi_xlsm.inject_vba(
        out_xlsm_path,
        modules={"Module1": 改后的宏, "Module2": 新增的宏},
        this_workbook=wb_open_body,
    )
    cp = gongweidazi_xlsm.vba_code_page(out_xlsm_path)   # 936=中文 / 1252=英文 / 932=日文 ...

约定：
- 模块名（Module1/Module2...）用 ASCII；Sub/Function 名与字符串可用中文（限 936 文件）。
- 英文/西欧用户的文件用 template_workbook(code_page=1252) 生成（原生英文代码页），宏写英文。
- 源码传"函数体"即可，不需要 Attribute VB_Name 头（库自动补）。
- 注入前做结构校验（Sub/Function/If/For/Do 等配对、括号平衡），结构性错误直接拒绝。
- 删模块用 delete_module()、改名用 rename_module()（只可动标准模块，ThisWorkbook/工作表/用户窗体禁动）。
- block 级危险 API（Shell/FileSystemObject/URLDownloadToFile/RegDelete 等）会被拒绝并抛 ValueError。
- 字符可编码性校验：宏源码必须能被目标文件代码页编码（936=中文、1252=英文/西欧、932=日文、949=韩文、
  1251=西里尔…）；写不进的字符会提前报错，不会静默变成乱码。
"""

from __future__ import annotations

import json
import os
import pathlib
import re
import struct
import zipfile

from openpyxl import load_workbook
from pyopenvba import ExcelFile
from pyopenvba.vba import VBAModuleKind


# ---------------------------------------------------------------------------
# 安全扫描（移植自 packages/vba 的 L1 静态扫描规则）
# ---------------------------------------------------------------------------

# (规则名, 严重级, 分类, 正则)
_RULES: list[tuple[str, str, str, re.Pattern]] = [
    ("WScript.Shell", "block", "process", re.compile(r"\bWScript\s*\.\s*Shell\b", re.I)),
    ("Shell", "block", "process", re.compile(r"(?:^|[^.])\bShell\b", re.I)),
    ("Shell.Application", "block", "process", re.compile(r"\bShell\s*\.\s*Application\b", re.I)),
    ("CallByName", "warn", "eval", re.compile(r"\bCallByName\b", re.I)),
    ("ExecuteExcel4Macro", "warn", "eval", re.compile(r"\bExecuteExcel4Macro\b", re.I)),
    ("CreateObject", "warn", "process", re.compile(r"\bCreateObject\b", re.I)),
    ("FileSystemObject", "block", "fs", re.compile(r"\bFileSystemObject\b", re.I)),
    ("ADODB", "warn", "network", re.compile(r"\bADODB\b", re.I)),
    ("XMLHTTP", "warn", "network", re.compile(r"\b(?:MSXML2\.)?XMLHTTP\b", re.I)),
    ("WinHttp", "warn", "network", re.compile(r"\bWinHttp\b", re.I)),
    ("URLDownloadToFile", "block", "network", re.compile(r"\bURLDownloadToFile\b", re.I)),
    ("RegWrite", "warn", "registry", re.compile(r"\bRegWrite\b", re.I)),
    ("RegDelete", "block", "registry", re.compile(r"\bRegDelete\b", re.I)),
    ("Environ", "warn", "process", re.compile(r"\bEnviron\s*\(", re.I)),
    ("Kill", "warn", "fs", re.compile(r"\bKill\s+[\"']", re.I)),
    ("MkDir/RmDir", "warn", "fs", re.compile(r"\b(?:MkDir|RmDir)\s*\(?[\"']", re.I)),
    ("Open...For Output", "warn", "fs", re.compile(r"\bOpen\s+[\"'][^\"']*[\"']\s+For\s+Output\b", re.I)),
]


def _effective_policy(policy: dict | None) -> dict:
    """归一化安全策略：未传则读 GONGWEIDAZI_VBA_SECURITY_POLICY 环境变量（JSON），无则默认严格。
    返回 {defaultSeverity, overrides}；非法值回退默认，保证策略参数永不导致比默认更松。"""
    if policy is None:
        raw = os.environ.get("GONGWEIDAZI_VBA_SECURITY_POLICY")
        if raw:
            try:
                policy = json.loads(raw)
            except ValueError:
                policy = None
    if not isinstance(policy, dict):
        return {"defaultSeverity": "block", "overrides": {}}
    default = policy.get("defaultSeverity")
    overrides = policy.get("overrides")
    return {
        "defaultSeverity": default if default in ("block", "warn") else "block",
        "overrides": overrides if isinstance(overrides, dict) else {},
    }


def scan_vba(sources: dict[str, str], policy: dict | None = None) -> list[dict]:
    """扫描整组 VBA 源码，返回风险发现（按源码名 + 行序）。block 级发现应拒绝生成。

    policy: 安全策略 {defaultSeverity, overrides}（见 _effective_policy）；None 走环境变量/默认严格。
    有效严重级：warn 基座规则恒 warn；block 基座规则 = overrides[规则] ?? defaultSeverity。
    """
    pol = _effective_policy(policy)
    findings: list[dict] = []
    for name, code in sources.items():
        for lineno, line in enumerate(code.splitlines(), start=1):
            for rule_name, base_severity, category, rx in _RULES:
                if not rx.search(line):
                    continue
                severity = (
                    base_severity
                    if base_severity == "warn"
                    else pol["overrides"].get(rule_name, pol["defaultSeverity"])
                )
                findings.append(
                    {
                        "module": name,
                        "rule": rule_name,
                        "severity": severity,
                        "category": category,
                        "line": lineno,
                        "snippet": line.strip()[:80],
                    }
                )
    return findings


# ---------------------------------------------------------------------------
# 公共 API
# ---------------------------------------------------------------------------

def _validate_code_page(code_page: int) -> None:
    """校验代码页有对应 Python 编码（决定能否写该语言宏）。"""
    import codecs

    try:
        codecs.lookup(f"cp{code_page}")
    except LookupError:
        label = _CODEPAGE_LABELS.get(code_page, f"代码页 {code_page}")
        raise ValueError(
            f"暂不支持 {label}（cp{code_page}）宏代码页（无对应编码）。"
            "支持 936 中文/1252 英文/932 日文/949 韩文/1251 西里尔等 Windows 代码页。"
        ) from None


def _patch_dir_code_page(plain: bytes, new_cp: int) -> bytes:
    """dir 流记录：id:u16 + size:u32 + data（[MS-OVBA]）。定位 0x0003 PROJECTCODEPAGE 替换代码页值。"""
    i = 0
    while i + 2 <= len(plain):
        rid = struct.unpack_from("<H", plain, i)[0]
        if rid == 0x0010:  # dir terminator
            break
        if rid == 0x0009:  # PROJECTVERSION — 无 Size 字段（固定 10 字节）
            i += 12
            continue
        if rid == 0x0019:  # MODULENAME — size:u32 后跟模块名
            if i + 6 > len(plain):
                break
            size = struct.unpack_from("<I", plain, i + 2)[0]
            i += 6 + size
            continue
        if i + 6 > len(plain):
            break
        size = struct.unpack_from("<I", plain, i + 2)[0]
        if rid == 0x0003:  # PROJECTCODEPAGE
            if size < 2:
                raise ValueError("PROJECTCODEPAGE data 过短")
            return plain[: i + 6] + struct.pack("<H", new_cp) + plain[i + 8 :]
        i += 6 + size
    raise ValueError("dir 流未找到 PROJECTCODEPAGE（0x0003）记录")


def _patch_xlsm_code_page(xlsm_path, new_cp: int) -> None:
    """把 xlsm 内 vbaProject.bin 的 dir 流代码页改为目标值（vbaProject.bin 是 CFB，dir 流是压缩的）。"""
    from pyopenvba.vba import CFB, compress, decompress

    with zipfile.ZipFile(xlsm_path, "r") as zin:
        entries = {n: zin.read(n) for n in zin.namelist()}
    cfb = CFB.from_bytes(entries["xl/vbaProject.bin"])
    patched = _patch_dir_code_page(decompress(cfb.get_stream("dir")), new_cp)
    cfb.write_stream("dir", compress(patched))
    entries["xl/vbaProject.bin"] = cfb.to_bytes()
    with zipfile.ZipFile(xlsm_path, "w", zipfile.ZIP_DEFLATED) as zout:
        for n, d in entries.items():
            zout.writestr(n, d)


def template_workbook(code_page: int = 936):
    """动态生成带空 VBA 工程的 openpyxl 工作簿（**不依赖任何模板文件**）。

    原理：pyOpenVBA create_new 生成 1252 空工程 → 补丁 vbaProject.bin 的 dir 流
    PROJECTCODEPAGE（0x0003）为目标代码页 → keep_vba 读入。支持任意有 Python 编码的
    Windows 代码页：936 中文 / 1252 英文 / 932 日文 / 949 韩文 / 1251 西里尔…
    写入内容后 wb.save() 保存的 .xlsm 会保留 VBA 工程。
    """
    _validate_code_page(code_page)
    import tempfile

    fd, tmp = tempfile.mkstemp(suffix=".xlsm", prefix=f"tpl{code_page}-")
    os.close(fd)
    try:
        with ExcelFile.create_new(tmp) as ef:
            pass  # create_new 即建好带空 VBA 工程的文件（1252 代码页）
        if code_page != 1252:
            _patch_xlsm_code_page(tmp, code_page)
        return load_workbook(pathlib.Path(tmp), keep_vba=True)
    finally:
        try:
            os.unlink(tmp)
        except OSError:
            pass


def load_vba_workbook(path: str | pathlib.Path):
    """从【已有的】.xlsm 起步（保留用户数据 + 现有 VBA 工程），openpyxl 改数据后另存为 .xlsm。

    修改用户上传的宏工作簿时必须用它，禁止用 template_workbook()（会丢用户数据和现有宏）。
    """
    path = pathlib.Path(path)
    if not path.exists():
        raise FileNotFoundError(f"xlsm 不存在: {path}")
    if not _has_vba_project(path):
        raise ValueError(
            "目标文件不含 VBA 工程（vbaProject.bin），无法作为宏工作簿修改。"
            "生成全新宏工作簿请用 gongweidazi_xlsm.template_workbook()。"
        )
    return load_workbook(path, keep_vba=True)


# 代码页 → 来源 Excel 语言（提示 AI 该用什么语言写宏；未知代码页显示原始值）
_CODEPAGE_LABELS = {936: "中文", 1252: "英文", 932: "日文", 949: "韩文", 1251: "西里尔文"}

# 停用/清空模块时自动写入的占位源码（按文件代码页选语言；占位只是注释，业务只表达「停用」意图）。
# 每项必须能被对应代码页编码、且是合法 VBA（注释语句）。未知代码页回退 ASCII。
_PLACEHOLDER_BY_CODEPAGE = {
    936: "Rem 已停用",
    1252: "Rem deactivated",
    932: "Rem 無効化",
    949: "Rem 비활성화",
    1251: "Rem отключён",
}
_PLACEHOLDER_DEFAULT = "Rem deactivated"


def _placeholder_source(code_page: int) -> str:
    return _PLACEHOLDER_BY_CODEPAGE.get(code_page, _PLACEHOLDER_DEFAULT)


def vba_code_page(xlsm_path: str | pathlib.Path) -> int:
    """读取目标 .xlsm 的 VBA 工程代码页（936=中文、1252=英文/西欧、932=日文、949=韩文…）。

    决定注入的宏源码可用哪些字符：源码必须能被 cp{code_page} 编码，否则写入会乱码。
    """
    path = pathlib.Path(xlsm_path)
    if not path.exists():
        raise FileNotFoundError(f"xlsm 不存在: {path}")
    if not _has_vba_project(path):
        raise ValueError("目标文件不含 VBA 工程（vbaProject.bin），无法读取代码页。")
    with ExcelFile(path) as ef:
        return int(ef.vba_project().code_page)


def inject_vba(
    xlsm_path: str | pathlib.Path,
    *,
    modules: dict[str, str] | None = None,
    this_workbook: str | None = None,
    policy: dict | None = None,
) -> list[dict]:
    """把 VBA 源码注入 xlsm（就地）。返回 warn 级安全发现（block 级直接抛 ValueError）。

    - modules: {模块名: 源码}，标准模块；已存在则覆盖，不存在则新建。建议 ASCII 模块名。
      传空源码 = 停用/清空该模块：自动写入代码页支持的占位注释（如 936 文件写 "Rem 已停用"），
      业务只表达意图，占位写法由本库决定。
    - this_workbook: ThisWorkbook 事件代码（Workbook_Open/BeforeSave/SheetChange 等），覆盖式。
    - policy: 安全策略 {defaultSeverity, overrides}；None 走 GONGWEIDAZI_VBA_SECURITY_POLICY 环境变量/默认严格。
    源码传函数体即可，不必带 Attribute VB_Name 头。
    字符可编码性校验：源码必须能被目标文件代码页编码（936=中文、1252=英文…），写不进的字符提前报错。
    """
    path = pathlib.Path(xlsm_path)
    if not path.exists():
        raise FileNotFoundError(f"xlsm 不存在: {path}")
    if not _has_vba_project(path):
        raise ValueError(
            "目标文件不含 VBA 工程（vbaProject.bin）。"
            "必须用 gongweidazi_xlsm.template_workbook() 起步、openpyxl 写内容后 wb.save() 存成 .xlsm，再调用 inject_vba。"
        )

    sources: dict[str, str] = {}
    if modules:
        for name, code in modules.items():
            sources[name] = code if (code and code.strip()) else ""  # 空源码 = 停用，占位稍后按代码页填
    if this_workbook is not None:
        if not this_workbook.strip():
            raise ValueError("this_workbook 源码为空")
        sources["ThisWorkbook"] = this_workbook

    # ⑤ 注入前结构校验：结构性错误提前拦截（错误经「脚本执行失败」链路回喂 LLM 自纠）
    struct_errors: list[str] = []
    for name, code in sources.items():
        for err in validate_vba(code):
            struct_errors.append(f"{name}: {err}")
    if struct_errors:
        raise ValueError("VBA 结构校验未通过: " + "; ".join(struct_errors))

    findings = scan_vba(sources, policy=policy)
    blocks = [f for f in findings if f["severity"] == "block"]
    if blocks:
        detail = "; ".join(f"{f['module']}:{f['line']} {f['rule']}（{f['snippet']}）" for f in blocks)
        raise ValueError(f"VBA 安全扫描未通过，已拒绝写入: {detail}")

    with ExcelFile(path) as ef:
        proj = ef.vba_project()
        # 字符可编码性校验：文件代码页装不下的字符写入会变乱码（如 1252 文件写中文），提前精确报错
        code_page = int(proj.code_page)
        writes = {
            name: (_placeholder_source(code_page) if not code or not code.strip() else code)
            for name, code in sources.items()
        }
        _assert_encodable(writes, code_page)
        if modules:
            for name in modules:
                exists = any(m.name.casefold() == name.casefold() for m in proj.modules)
                if exists:
                    ef.set_module(name, writes[name])
                else:
                    proj.add_module(name, writes[name])
        if this_workbook is not None:
            ef.set_module("ThisWorkbook", writes["ThisWorkbook"])
        ef.save()

    warns = [f for f in findings if f["severity"] == "warn"]
    for f in warns:
        print(f"[VBA 警告] {f['module']}:{f['line']} {f['rule']}（{f['snippet']}）", flush=True)
    return warns


def _require_standard_module(proj, name: str, action: str):
    """删除/改名前置校验：模块存在且是标准模块（文档模块/用户窗体禁动）。"""
    mod = next((m for m in proj.modules if getattr(m, "name", "").casefold() == name.casefold()), None)
    if mod is None:
        raise ValueError(f"模块 {name} 不存在，无法{action}。")
    if getattr(mod, "kind", None) != VBAModuleKind.standard:
        raise ValueError(
            f"模块 {name} 是文档/特殊模块（ThisWorkbook、工作表或用户窗体），禁止{action}；"
            "只能操作标准模块（Module1/Module2…）。"
        )


def delete_module(xlsm_path: str | pathlib.Path, name: str) -> None:
    """彻底删除 .xlsm 中的一个标准模块（就地）。文档模块（ThisWorkbook/Sheet/用户窗体）禁删。"""
    path = pathlib.Path(xlsm_path)
    if not path.exists():
        raise FileNotFoundError(f"xlsm 不存在: {path}")
    if not _has_vba_project(path):
        raise ValueError("目标文件不含 VBA 工程（vbaProject.bin），无法删除模块。")
    with ExcelFile(path) as ef:
        _require_standard_module(ef.vba_project(), name, "删除")
        ef.vba_project().delete_module(name)
        ef.save()


def rename_module(xlsm_path: str | pathlib.Path, old_name: str, new_name: str) -> None:
    """重命名 .xlsm 中的一个标准模块（就地）。新名须为 ASCII 标识符且不与现有模块重名；
    过程间按过程名调用，改名不影响其他模块引用。文档模块禁改。"""
    path = pathlib.Path(xlsm_path)
    if not path.exists():
        raise FileNotFoundError(f"xlsm 不存在: {path}")
    if not _has_vba_project(path):
        raise ValueError("目标文件不含 VBA 工程（vbaProject.bin），无法重命名模块。")
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", new_name):
        raise ValueError(f"新模块名 {new_name!r} 非法：模块名须为 ASCII 标识符（字母开头，可含字母/数字/下划线）。")
    with ExcelFile(path) as ef:
        proj = ef.vba_project()
        _require_standard_module(proj, old_name, "重命名")
        if any(m.name.casefold() == new_name.casefold() for m in proj.modules):
            raise ValueError(f"模块 {new_name} 已存在，无法重命名。")
        proj.rename_module(old_name, new_name)
        ef.save()


# ---------------------------------------------------------------------------
# 内部工具
# ---------------------------------------------------------------------------

def _assert_encodable(sources: dict[str, str], code_page: int) -> None:
    """源码必须能被 cp{code_page} 编码；装不下的字符（1252 文件写中文等）抛错，避免静默变 ? 乱码。"""
    for name, code in sources.items():
        unencodable = _unencodable_chars(code, code_page)
        if unencodable:
            sample = "、".join(repr(c) for c in list(unencodable)[:8])
            label = _CODEPAGE_LABELS.get(code_page, f"代码页 {code_page}")
            raise ValueError(
                f"模块 {name} 含无法用该文件代码页 cp{code_page} 编码的字符（{sample}），写入会乱码。"
                f"该文件由 {label} 版 Excel 生成，宏代码需用 {label} 支持的语言编写；"
                "如需中文宏，请基于 gongweidazi_xlsm.template_workbook() 重建后用中文重写。"
            )


def _unencodable_chars(text: str, code_page: int) -> set[str]:
    try:
        text.encode(f"cp{code_page}")
        return set()
    except LookupError:
        return set()  # 未知代码页（无对应 Python codec），跳过校验不误伤
    except UnicodeEncodeError:
        return {c for c in set(text) if not _can_encode(c, code_page)}


def _can_encode(ch: str, code_page: int) -> bool:
    try:
        ch.encode(f"cp{code_page}")
        return True
    except (UnicodeEncodeError, LookupError):
        return False


# ---------------------------------------------------------------------------
# VBA 轻量结构校验（注入前拦截结构性错误；无外部依赖，少报不漏报）
# ---------------------------------------------------------------------------

def _vba_code_only(line: str) -> str:
    """去掉字符串与注释、保留关键字/括号/续行符，供结构校验用。"""
    out: list[str] = []
    i, n = 0, len(line)
    while i < n:
        c = line[i]
        if c == '"':
            i += 1
            while i < n:
                if line[i] == '"':
                    if i + 1 < n and line[i + 1] == '"':
                        i += 2
                        continue
                    break
                i += 1
            out.append("  ")  # 字符串占位（长度无关紧要，仅挡关键字/括号误判）
        elif c == "'":
            break  # 注释到行尾
        else:
            out.append(c)
        i += 1
    return re.sub(r"^\s*Rem\b.*$", "", "".join(out), flags=re.I)


def _vba_statements(source: str) -> list[tuple[int, str]]:
    """物理行 → 逻辑语句 [(起始行号, 代码文本)]；拼接 _ 续行、剥离注释/字符串。"""
    physical = source.splitlines()
    stmts: list[tuple[int, str]] = []
    cur_line: int | None = None
    cur_text = ""
    for idx, raw in enumerate(physical, start=1):
        code = _vba_code_only(raw)
        if cur_line is None:
            cur_line, cur_text = idx, code
        else:
            cur_text += code
        if not cur_text.strip():
            continue  # 注释行，属于当前语句或忽略
        if cur_text.rstrip().endswith("_"):
            cur_text = cur_text.rstrip()[:-1]
            continue
        stmts.append((cur_line, cur_text.strip()))
        cur_line, cur_text = None, ""
    if cur_line is not None and cur_text.strip():
        stmts.append((cur_line, cur_text.strip()))
    return stmts


def validate_vba(source: str) -> list[str]:
    """VBA 源码结构校验（轻量）：返回结构错误列表，空列表 = 通过。

    检查过程（Sub/Function/Property）与块（If/For/Do/While/Select/With/Type/Enum）配对、
    括号平衡、孤立 End/Next/Loop/Wend。单行 `If…Then stmt` 视为内联不要求 End If；
    ElseIf/Else 不进栈。方法名（Range.Select 等）因前面是点号被跳过，避免误报。
    """
    errors: list[str] = []
    stack: list[tuple[str, int]] = []  # (opener, 起始行号)
    _PROC_RE = re.compile(r"(?:(?:Public|Private|Friend|Static|Global)\s+)?(Sub|Function|Property)\b", re.I)
    _CLOSER_PROC = {"Sub": "End Sub", "Function": "End Function", "Property": "End Property"}
    _VBA_CLOSERS = {"If": "End If", "For": "Next", "Do": "Loop", "While": "Wend",
                    "Select": "End Select", "With": "End With", "Type": "End Type", "Enum": "End Enum"}

    def kw(text: str, name: str) -> bool:
        return bool(re.search(rf"(?<![.\w]){name}\b", text, re.I))

    def pop_or_report(line: int, closer: str, opener: str) -> None:
        if stack and stack[-1][0] == opener:
            stack.pop()
        elif any(k == opener for k, _ in stack):
            while stack and stack[-1][0] != opener:
                stack.pop()
            stack.pop()
            errors.append(f"第 {line} 行：{closer} 与前面的块交叉不匹配")
        else:
            errors.append(f"第 {line} 行：多余的 {closer}（没有配对的 {opener}）")

    for line, text in _vba_statements(source):
        o, c = text.count("("), text.count(")")
        if c > o:
            errors.append(f"第 {line} 行：右括号多于左括号")
        elif o > c:
            errors.append(f"第 {line} 行：括号未闭合")
        if re.fullmatch(r"End", text, re.I):
            errors.append(f"第 {line} 行：孤立的 End")
            continue
        if re.match(r"Exit\b", text, re.I):
            continue  # Exit Sub/For/Do/Property 等，无配对要求
        # 闭合语句
        if re.match(r"End\s+(?:Sub|Function|Property|If|Select|With|Type|Enum)\b", text, re.I):
            m = re.match(r"End\s+(Sub|Function|Property|If|Select|With|Type|Enum)\b", text, re.I)
            opener = {"Sub": "Sub", "Function": "Function", "Property": "Property", "If": "If",
                      "Select": "Select", "With": "With", "Type": "Type", "Enum": "Enum"}[m.group(1)]
            pop_or_report(line, f"End {m.group(1)}", opener)
            continue
        head = re.match(r"(next|loop|wend)\b", text, re.I)
        if head:
            opener = {"next": "For", "loop": "Do", "wend": "While"}[head.group(1).lower()]
            pop_or_report(line, head.group(1), opener)
            continue
        # 单行 If…Then stmt → 内联，不进栈
        if kw(text, "If"):
            m = re.search(r"\bThen\b(.+)$", text, re.I)
            if m and m.group(1).strip():
                continue
        # 打开语句
        m = _PROC_RE.match(text)
        if m:
            stack.append((m.group(1), line))
            continue
        if kw(text, "If"):
            stack.append(("If", line))
        elif re.search(r"\bSelect\s+Case\b", text, re.I):
            stack.append(("Select", line))
        elif kw(text, "Do"):
            stack.append(("Do", line))
        elif kw(text, "While"):
            stack.append(("While", line))
        elif kw(text, "For"):
            stack.append(("For", line))
        elif kw(text, "With"):
            stack.append(("With", line))
        elif kw(text, "Type"):
            stack.append(("Type", line))
        elif kw(text, "Enum"):
            stack.append(("Enum", line))
    for opener, line in stack:
        errors.append(f"第 {line} 行：{opener} 未闭合（缺 {_CLOSER_PROC.get(opener, _VBA_CLOSERS.get(opener, 'End ' + opener))}）")
    return errors


# VBA 关键字集（提取过程调用时排除；仅用于索引的 best-effort 过滤，不参与校验）
_VBA_KEYWORDS = frozenset(
    """abs and any as bool byref byval call case cdbl cint clng const csng cstr currency date
    declare defbool defbyte defcur defdate defdbl defint deflng defobj defsng defstr defvar
    dim do double each else elseif empty end enum eqv erase error exit false for friend
    function get gosub goto if imp in input is len let like lock long loop lset mid mod name
    new next not nothing null on open option optional or paramarray preserve print private
    property public raiseevent randomize redim rem resume return rset select set single
    static step stop string sub then to true type typename ubound variant wend while with
    witherror xor write""".split()
)


def vba_proc_index(source: str) -> list[dict]:
    """轻量提取 VBA 源码中的过程索引（供快照/提示词看全貌；与 validate_vba 同源解析）。

    返回 [{name, kind, line, params, returns?, calls:[]}]：
    - kind ∈ Sub / Function / Property Get / Property Set / Property Let
    - params 为括号内签名原文（含 ByVal/As 类型），无参过程为 ""；returns 仅函数/属性 Get 的 As 类型
    - calls 为过程体内 `标识符(` 调用集（去 VBA 关键字与过程自身名，best-effort）
    基于 _vba_statements：已剥注释/字符串、拼接 _ 续行，跨行签名可正确识别。
    """
    procs: list[dict] = []
    current: dict | None = None
    _HEAD = re.compile(
        r"(?:(?:Public|Private|Friend|Static|Global)\s+)?(Sub|Function|Property)\s+"
        r"(?:(Get|Set|Let)\s+)?(\w+)",
        re.I,
    )
    _RETURNS = re.compile(r"\)\s*As\s+([A-Za-z_][\w.]*)\s*$", re.I)
    for line, text in _vba_statements(source):
        m = _HEAD.match(text)
        if m:
            kind = m.group(1).title()
            name = m.group(3)
            if kind == "Property":
                kind = f"Property {m.group(2)}" if m.group(2) else "Property"
            proc: dict = {"name": name, "kind": kind, "line": line, "params": "", "calls": []}
            open_paren = text.find("(")
            close_paren = text.rfind(")")
            if open_paren != -1:
                proc["params"] = text[open_paren + 1 : close_paren].strip() if close_paren > open_paren else ""
            rtn = _RETURNS.search(text)
            if rtn:
                proc["returns"] = rtn.group(1)
            current = proc
            procs.append(proc)
            continue
        if current is not None:
            if re.match(r"End\s+(Sub|Function|Property)\b", text, re.I):
                current = None
                continue
            for cm in re.finditer(r"\b([A-Za-z_]\w*)\s*\(", text):
                ident = cm.group(1)
                if ident.casefold() in _VBA_KEYWORDS or ident.casefold() == current["name"].casefold():
                    continue
                if ident not in current["calls"]:
                    current["calls"].append(ident)
    return procs


def _has_vba_project(path: pathlib.Path) -> bool:
    try:
        with zipfile.ZipFile(path) as zf:
            return "xl/vbaProject.bin" in zf.namelist()
    except (zipfile.BadZipFile, OSError):
        return False


def _empty_vba_project_bytes(code_page: int = 936) -> bytes:
    """生成空 VBA 工程（vbaProject.bin）——注入 xlsx 使其成为 .xlsm 的关键部分。"""
    import io
    import tempfile

    with tempfile.TemporaryDirectory() as td:
        p = pathlib.Path(td) / "t.xlsm"
        template_workbook(code_page).save(str(p))
        with zipfile.ZipFile(p) as zf:
            return zf.read("xl/vbaProject.bin")


def _ns_prefix(xml: str, tag: str) -> str:
    """这份 XML 里 tag 用的命名空间前缀（officecli 写 `x:`，openpyxl 不写）。"""
    m = re.search(rf"<(\w+:)?{re.escape(tag)}\b", xml)
    return (m.group(1) or "") if m else ""


def _worksheet_parts_in_order(wb_xml: str, rels_xml: str, names: set[str]) -> list[str]:
    """按 workbook 里的出现顺序返回工作表部件名 —— codeName 的序号必须跟顺序走，不能按 sheetN.xml。"""
    rel_map: dict[str, str] = {}
    for tag in re.findall(r"<Relationship\b[^>]*?/?>", rels_xml):
        rid = re.search(r'\bId="([^"]+)"', tag)
        tgt = re.search(r'\bTarget="([^"]+)"', tag)
        typ = re.search(r'\bType="([^"]+)"', tag)
        if rid and tgt and typ and typ.group(1).endswith("/worksheet"):
            rel_map[rid.group(1)] = tgt.group(1)
    p = _ns_prefix(wb_xml, "workbook")
    parts: list[str] = []
    for tag in re.findall(rf"<{p}sheet\b[^>]*?/?>", wb_xml):
        m = re.search(r'(?:\w+:)?id="([^"]+)"', tag)
        target = rel_map.get(m.group(1) if m else "", "")
        part = target.lstrip("/")            # Target 常是 /xl/worksheets/sheet1.xml（带前导斜杠）
        if part not in names and f"xl/{part}" in names:   # 相对 Target（worksheets/sheet1.xml）
            part = f"xl/{part}"
        if part in names:
            parts.append(part)
    return parts


def _bind_vba_code_names(parts: dict[str, bytes], names: set[str], read) -> None:
    """给 workbook.xml / 各工作表 XML 写上 `codeName`，让注入工程里的 ThisWorkbook/Sheet1
    文档模块认领得到工作表。**不写就一条宏都跑不起来。**

    没绑定时 Excel 找不到归属，会另造一套孤儿模块（`ThisWorkbook1`/`Sheet2`…）并让原模块悬空，
    症状是 `运行时错误 '429': ActiveX 部件不能创建对象`、`Application.Run` 报「宏不可用或全部被禁用」。
    这种坏法是「**能打开但宏全废**」，**不会**触发「需要修复」提示 —— 比修复提示隐蔽得多。

    只写 codeName，**不要**再手工补 `Sheet2/Sheet3` 那些文档模块：实测那样反而造出
    `Sheet21`/`Sheet31` 孤儿，比不写更糟。剩下的表模块让 Excel 自己建。

    `parts` 里需已放好 workbook.xml / workbook.xml.rels 的原文；本函数就地改写它们并把
    工作表部件补进 `parts`。`read(name) -> bytes` 用来按需取工作表原文。
    """
    raw_wb = parts.get("xl/workbook.xml")
    if raw_wb is None:
        return
    wb = raw_wb.decode("utf-8")
    p = _ns_prefix(wb, "workbook")

    m = re.search(rf"<{p}workbookPr\b[^>]*?>", wb)
    if m is not None:
        if "codeName=" not in m.group(0):     # 已有绑定就别覆盖
            wb = wb[:m.start()] + re.sub(rf"<{p}workbookPr\b",
                                         f'<{p}workbookPr codeName="ThisWorkbook"',
                                         m.group(0), count=1) + wb[m.end():]
    else:
        # workbookPr 必须排在 bookViews/sheets 之前、fileSharing 之后
        anchor = None
        for t in ("bookViews", "sheets"):
            mm = re.search(rf"<{p}{t}\b", wb)
            if mm is not None and (anchor is None or mm.start() < anchor):
                anchor = mm.start()
        if anchor is None:
            return
        wb = wb[:anchor] + f'<{p}workbookPr codeName="ThisWorkbook"/>' + wb[anchor:]
    parts["xl/workbook.xml"] = wb.encode("utf-8")

    rels_raw = parts.get("xl/_rels/workbook.xml.rels", b"")
    for k, part in enumerate(
        _worksheet_parts_in_order(wb, rels_raw.decode("utf-8"), names), start=1
    ):
        s = parts.get(part) or read(part)
        s = s.decode("utf-8")
        ps = _ns_prefix(s, "worksheet")
        cn = f"Sheet{k}"
        m2 = re.search(rf"<{ps}sheetPr\b[^>]*?>", s)
        if m2 is not None:
            if "codeName=" in m2.group(0):
                continue
            s = s[:m2.start()] + re.sub(rf"<{ps}sheetPr\b",
                                        f'<{ps}sheetPr codeName="{cn}"',
                                        m2.group(0), count=1) + s[m2.end():]
        else:
            # sheetPr 是 worksheet 的第一个子元素，插在根标签后即合法位置
            s = re.sub(rf"(<{ps}worksheet\b[^>]*?>)", rf'\1<{ps}sheetPr codeName="{cn}"/>', s, count=1)
        parts[part] = s.encode("utf-8")


def xlsx_to_xlsm_bytes(
    data: bytes,
    code_page: int = 936,
    modules: dict[str, str] | None = None,
    this_workbook: str | None = None,
    vba_policy: dict | None = None,
) -> bytes:
    """xlsx 字节 → xlsm 字节（保留全部内容 + 注入空/指定 VBA 工程）。

    - 把空 vbaProject.bin 写进 xlsx 的 zip 包，并更新 [Content_Types].xml（bin default + workbook
      main 类型改 macroEnabled）与 workbook.xml.rels（vbaProject 关系）——这是 xlsx→xlsm 的标准改造。
    - 顺带写 `codeName` 绑定（`workbookPr/@codeName="ThisWorkbook"` + 每表 `sheetPr/@codeName="SheetK"`），
      见 `_bind_vba_code_names`：**漏了宏就是哑的**，且不会报「需要修复」。
    - 提供 modules/this_workbook 时顺带注入 VBA（走 inject_vba，含安全策略扫描）。
    """
    import io
    import tempfile

    vba_bin = _empty_vba_project_bytes(code_page)
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as zin:
        names = set(zin.namelist())
        # 只预读要改写的部件（workbook.xml + rels + 各工作表），其余条目照原样流式复制
        patched: dict[str, bytes] = {}
        for k in ("xl/workbook.xml", "xl/_rels/workbook.xml.rels"):
            if k in names:
                patched[k] = zin.read(k)
        _bind_vba_code_names(patched, names, zin.read)
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zout:
            # 复制全部条目，但跳过下面要改写的两个文件（避免 zip 重复名）
            for item in zin.infolist():
                if item.filename in ("[Content_Types].xml", "xl/_rels/workbook.xml.rels"):
                    continue
                zout.writestr(item, patched[item.filename] if item.filename in patched
                              else zin.read(item.filename))
            zout.writestr("xl/vbaProject.bin", vba_bin)
            if "[Content_Types].xml" in names:
                ct = zin.read("[Content_Types].xml").decode("utf-8")
                if "vbaProject" not in ct:
                    ct = ct.replace(
                        '<Default Extension="xml"',
                        '<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/><Default Extension="xml"',
                    )
                ct = ct.replace(
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
                    "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
                )
                zout.writestr("[Content_Types].xml", ct)
            rels_path = "xl/_rels/workbook.xml.rels"
            if rels_path in names:
                rels = zin.read(rels_path).decode("utf-8")
                if "vbaProject" not in rels:
                    rels = rels.replace(
                        "</Relationships>",
                        '<Relationship Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin" Id="rIdVBA"/></Relationships>',
                    )
                zout.writestr(rels_path, rels)
    out.seek(0)
    xlsm = out.getvalue()
    if modules or this_workbook:
        with tempfile.TemporaryDirectory() as td:
            p = pathlib.Path(td) / "t.xlsm"
            p.write_bytes(xlsm)
            inject_vba(str(p), modules=modules, this_workbook=this_workbook, policy=vba_policy)
            xlsm = p.read_bytes()
    return xlsm
