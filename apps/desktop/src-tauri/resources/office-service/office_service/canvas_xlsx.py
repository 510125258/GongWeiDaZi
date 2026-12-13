"""i 族画布 → XLSX：**一张表一个工作表**（绝对定位那一族落到表格上的那一面）。

与 `canvas_docx.py` / `canvas_pptx.py` 是同一族的三个出口：入参都是一份**计划 JSON**
（那份 JSON 由客户端 `lib/i-canvas-*.ts` 造好，纸型/尺寸/合并关系都在里面）。
分工也一致：**排版判断在 TS 那边做**（它手上有模型），这里只负责把它落成 OOXML。

## 为什么这里用 openpyxl（而 DOCX 那头是手写 OOXML）

DOCX 要绝对定位（`w:framePr`），python-docx 表达不了，只能手写；而 Excel 这一面本来就是
**网格**——合并、列宽、加粗、冻结，openpyxl 全都有现成的，手写没有半点好处。

## 两条与其它出口不同的取舍

* **不筛页**：一份工作簿装得下很多表，所以整份模型都导（DOCX 那头是「只导当前页」）。
* **不是表的元素进「其它内容」工作表**：画布上有、导出件里没有，是那种用户只能自己发现的坑。
  图片写成 `［图片］`（这一版不嵌入）。
"""

from __future__ import annotations

from io import BytesIO

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

# Excel 的工作表名：不许 ; : , 之类，且不许超 31 字（这里保守取 28 再加序号）
_BAD_NAME = set('[]:*?/\\')


def _safe_name(raw: str, used: set) -> str:
    name = "".join(ch for ch in str(raw or "").strip() if ch not in _BAD_NAME)[:28] or "表"
    cand, n = name, 1
    while cand in used:
        n += 1
        cand = "%s_%d" % (name[:26], n)
    used.add(cand)
    return cand


def _est_height(row: list, widths: list) -> float:
    """按内容估行高：一格里字多（或带换行）就往上给 —— 不给的话 Excel 只显示一行，
    用户打开看到的是「被截断的表」，而内容是好的。

    ⚠️ 宽度要按**这一格占了几列**算（合并的 `cs`）：一页一张工作表之后，非表格的内容
    都是**横跨整幅的一行**，按 `widths[0]`（单列宽）算会窄得离谱 ⇒ 行高虚高，屏幕上就是
    一行字顶着一大片空白。"""
    lines = 1
    col = 0
    for cell in row:
        if not isinstance(cell, dict):
            col += 1
            continue
        cs = max(1, int(cell.get("cs") or 1))
        span = widths[col:col + cs]
        w = max(4.0, float(sum(span) or (widths[0] if widths else 10.0) or 10.0))
        col += cs
        v = cell.get("t")
        if isinstance(v, str) and v:
            lines = max(lines, min(8, int(len(v) / w) + v.count("\n") + 1))
    return 15.0 * lines + 3.0


# --------------------------- 框线 / 底纹 / 斜线 ---------------------------
#
# 用户口径 2026-10-11「增强组件中的表格，做到类似 word 的功能」。计划里那几个键与 DOCX 那条
# 出口**同一套词**（客户端 `i-canvas-docx.ts` 的 `ICanvasDocxLine`）：一条线 = `{style, width, color}`，
# `style` 认 `solid|dashed|dotted|double`，`width` 是**画布上的 px**。
#
# 🔴 **「没有 `border` 这个键」与「有但是空的」是两件事**（与 `canvas_docx.py` 的 `_tbl_borders`
#    同一条，判据是 `in` 不是真值 —— 空字典也是假值，拿真值判会把两条路合成一条）：
#    · **没有** = 老计划、或这张表在画布上一条线都不画（存量 `.ick` 就是那个样子）⇒ 落
#      **Excel 自己那套缺省细灰线**。表在 Excel 里没有线是看不出来的，这是这个出口**有意**
#      与屏幕不同的一处，也是老计划逐字节不变的那条闸；
#    · **有** ⇒ 逐边以计划为准：那一条边是 `null`、或样式 `none`、或宽 <= 0 ⇒ **明说不画**。
#  ⚠️ **底纹与斜线各自独立**：只设了底纹（一条线都没有）的表照样落那套缺省灰线。
#
# ⚠️ Excel 的格子里**没有「表级边框」这个容器**（DOCX 那边有 `w:tblBorders`）—— 每一格四条边
#    都得自己带全，所以这里逐格都是**生效的那四条**，而不是「与表级不一样的覆盖」。

_DEFAULT_GRID_INK = "FF808080"  # 一条线都不画那张表的缺省灰线（这个出口从前的样子）
_DEFAULT_LINE_INK = "FF333333"  # 计划里那条线认不出颜色时的墨色（与画布/Word 同一份 #333）

# 线型里 Excel 自己就有名字的那三种（其余按粗细落到 thin/medium/thick）
_LINE_STYLE = {"dashed": "dashed", "dotted": "dotted", "double": "double"}


def _argb(color) -> str | None:
    """颜色 → Excel 的 `AARRGGBB`；**认不出来 ⇒ `None`**（缺省由调用处各自定）。

    ⚠️ 认不出来要**明着说不知道**，别替一个色上去 —— 底纹那条路上「认不出来」的意思是
    「没有底纹」，而线那条路上是「用缺省墨色」，两处的缺省**不是一回事**。
    """
    raw = str(color or "").strip().lstrip("#").upper()
    if len(raw) == 8:
        return raw if all(ch in "0123456789ABCDEF" for ch in raw) else None
    if len(raw) == 6 and all(ch in "0123456789ABCDEF" for ch in raw):
        return "FF" + raw
    return None


def _side_of(line):
    """计划里一条线 → openpyxl 的 `Side`；**不画 ⇒ `None`**（`None` 就是「这条边没有线」）。

    ⚠️ Excel 的粗细只有 `thin`/`medium`/`thick` 三档**名字**（没有磅数）—— 画布上那条
    1/2/4px 的线落到名字上，是「看起来差不多」的意思，不是精确换算（`w:sz` 那种八分之一磅
    在 Excel 里根本不存在）。
    🔴 判「不画」= `style == 'none'` 或 宽 <= 0，**与画布同一条规矩**（客户端的 `lineCss`）——
       另写一套的症状是「屏幕上没线、Excel 里却有线」，而两边都不报错。
    """
    if not isinstance(line, dict):
        return None
    style = str(line.get("style") or "solid")
    try:
        width = float(line.get("width")) if line.get("width") is not None else 1.0
    except (TypeError, ValueError):
        width = 1.0
    if style == "none" or width <= 0:
        return None
    name = _LINE_STYLE.get(style) or ("thick" if width >= 4 else ("medium" if width >= 2 else "thin"))
    return Side(style=name, color=_argb(line.get("color")) or _DEFAULT_LINE_INK)


def _border_of(cell: dict, default: Border) -> Border:
    """**这一格的边框**。

    · 计划里**没有** `border` 这个键 ⇒ 原样给 `default`（缺省细灰线，老计划逐字节不变）；
    · 有计划 ⇒ 逐边以它为准，顺带把**斜线表头**（`diag`）叠上去。

    ⚠️ `diag` 只借这一格的**墨色**（`diagColor`，画布上取的是这一格上边那条线）——
    「有没有斜线」与「这一格有没有框线」是两件事，只有斜线没有框线的格子照样画得出那一笔。
    """
    side = cell.get("border")
    diag = cell.get("diag")
    if side is None and not diag:
        return default
    if isinstance(side, dict):
        kw = {s: _side_of(side.get(s)) for s in ("left", "right", "top", "bottom")}
    else:
        # 没有逐边那一份 ⇒ 四条边就是**缺省那套**（`default` 的四个 `Side` 都是值对象，直接借）
        kw = {"left": default.left, "right": default.right, "top": default.top, "bottom": default.bottom}
    if diag in ("tlbr", "trbl", "both"):
        kw["diagonal"] = Side(style="thin", color=_argb(cell.get("diagColor")) or _DEFAULT_LINE_INK)
        kw["diagonalDown"] = diag in ("tlbr", "both")  # 左上 → 右下
        kw["diagonalUp"] = diag in ("trbl", "both")  # 左下 → 右上
    return Border(**kw)


def _fill_of(cell: dict):
    """底纹 → `PatternFill`；没有 / 认不出来 ⇒ `None`。"""
    fg = _argb(cell.get("fill"))
    return PatternFill("solid", fgColor=fg) if fg else None


def build(plan: dict) -> bytes:
    sheets = plan.get("sheets") or []
    if not sheets:
        raise ValueError("这份画布上没有可导出的表格")

    # **缺省那套细灰线**：计划里没给 `border` 的格子落它（这个出口从前的样子，老计划逐字节不变）
    thin = Side(style="thin", color=_DEFAULT_GRID_INK)
    default_border = Border(left=thin, right=thin, top=thin, bottom=thin)

    wb = Workbook()
    wb.remove(wb.active)
    used: set = set()

    for si, sheet in enumerate(sheets, start=1):
        ws = wb.create_sheet(title=_safe_name(sheet.get("name") or ("表%d" % si), used))
        rows = [r for r in (sheet.get("rows") or []) if isinstance(r, list)]
        widths = [float(w) for w in (sheet.get("widths") or [])]
        for c, w in enumerate(widths, start=1):
            ws.column_dimensions[get_column_letter(c)].width = w

        for r, row in enumerate(rows, start=1):
            values = []
            for c, cell in enumerate(row, start=1):
                # 网格里 `None` = 被左上角那一格的合并盖住 —— 跳过（写进合并区会报错）
                if not isinstance(cell, dict):
                    continue
                text = cell.get("t") or ""
                values.append(text)
                target = ws.cell(row=r, column=c)
                # 已经被上面那一格的合并盖住的格子是 MergedCell（**只读**）——
                # 计划里本该是 `null`，但机器人写的计划不一定守规矩，这里兜一下：
                # 宁可跳过（内容是合并区里的那一份），也不要整份导出崩在这儿。
                if target.__class__.__name__ == "MergedCell":
                    continue
                target.value = text or None
                # 逐格对齐（用户口径 2026-10-10「单元格要支持独立编辑水平和垂直对齐方式」）：
                # 计划里的 `ha`/`va` **只在非缺省时才有**（客户端的缺省是 左 / 顶 —— 与画布一致）；
                # 老计划（那两个键整个不存在）落到同一条缺省。
                # ⚠️ 纵向缺省从 `center` 改成了 `top`：画布上格子里的件本来就在**顶**上，
                #    从前一律居中 ⇒ 导出件与屏幕上不一样（`wrap_text` 与行高估算都是老样子）。
                # 白名单挡一手：openpyxl 见到不认识的取值会**抛异常**，整份导出就崩在这儿。
                ha = cell.get("ha") if cell.get("ha") in ("left", "center", "right") else "left"
                va = cell.get("va") if cell.get("va") in ("top", "center", "bottom") else "top"
                target.alignment = Alignment(horizontal=ha, vertical=va, wrap_text=True)
                # 框线 / 底纹 / 斜线（见上面那一节）—— 逐格算一次，合并区里那几个格子借同一份
                one_border = _border_of(cell, default_border)
                one_fill = _fill_of(cell)
                target.border = one_border
                if one_fill is not None:
                    target.fill = one_fill
                if cell.get("head"):
                    target.font = Font(bold=True)
                cs = max(1, int(cell.get("cs") or 1))
                rs = max(1, int(cell.get("rs") or 1))
                if cs > 1 or rs > 1:
                    ws.merge_cells(start_row=r, start_column=c, end_row=r + rs - 1, end_column=c + cs - 1)
                    # 合并区里除左上角外的格子没有边框/底纹，Excel 看着会缺线缺色 —— 补上
                    # ⚠️ 借的是**锚点那一格**的（合并之后 Excel 画的就是合并区那一圈，
                    #    逐格补同一份 = 这一圈的线/色不会缺角）
                    for rr in range(r, r + rs):
                        for cc in range(c, c + cs):
                            if rr == r and cc == c:
                                continue
                            covered = ws.cell(row=rr, column=cc)
                            covered.border = one_border
                            if one_fill is not None:
                                covered.fill = one_fill
            ws.row_dimensions[r].height = _est_height(row, widths)

        # 表头行冻住：长表往下滚还看得见列名
        if rows and any(isinstance(cell, dict) and cell.get("head") for cell in (rows[0] or [])):
            ws.freeze_panes = "A2"

    buf = BytesIO()
    wb.save(buf)
    return buf.getvalue()
