"""i 族画布 → DOCX：**绝对定位**那一族。

与老族的 `doc_docx.py`（1893 行、流式段落）是**两回事**，所以另开一份：

* 老那份按 `w:sectPr` + 段落 + 表格排版，`framePr` / `anchor` / `txbxContent` / `drawing`
  一个都没有（实测）—— 它是给「元素从上往下流」的文档写的。
* 画布这一族是**绝对定位**（每个元素带 x/y/w/h，见 `lib/i-canvas-model.ts`）。
  照搬老写手的结果是「所有位置全丢、内容被重排成一条」。

**定位手段用 `w:framePr`**（段落框架）：它是 Word **原生的**绝对定位，
`w:x`/`w:y` 相对页锚定，Word 与 LibreOffice 都认。每个元素 = 一个带 framePr 的 `w:p`。

**纸型跟着设计走**（用户口径：「导出要根据当前设计页面大小导，不能写死」）：
`w:pgSz` / `w:pgMar` 全部来自入参 `paper`，换算只有一处（下面 `_mm_to_twips`）。

单位：**入参是毫米**（纸与边距）与**像素 @96dpi**（元素坐标，与画布同一套）；
twips 换算只在 `_mm_to_twips` / px 那两行 —— 别在别处再写一遍。

✅ **公式是 Word 原生公式对象**（OMML，双击能进去编辑）：LaTeX → OMML 那套在 `latex_omml.py`
（为什么得自己写着在那个文件头）。它认识的结构有限（分式/根式/上下标/定界符/上划线 + 常见符号），
认不出来的一律**降级成文字、永不抛错** —— 一条公式不该让整份导出失败。
（要一整套 TeX 解析 + OMML 生成），不塞进这一步。画布上的公式仍是 MathML ✓，
导出件里是它的源码 —— 这一条要在界面上讲清楚，别让用户以为公式丢了。
"""

from __future__ import annotations

import base64
import math
import re
import zipfile
from io import BytesIO
from xml.sax.saxutils import escape

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
PIC_NS = "http://schemas.openxmlformats.org/drawingml/2006/picture"
# 公式（OMML）的命名空间。**必须在 document 根上声明** —— 少一个 `xmlns:m`，
# Word 打开时直接报「文档已损坏」，而 LibreOffice 那边反倒能打开（所以别拿它判）。
M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"

# 字号档位（px）与画布同源（`I_CANVAS_FONT_PX`：21 / 17 / 14 / 12）。
# ⚠️ Word 的 `w:sz` 单位是**半磅**：字号 pt = px × 0.75，`w:sz` = pt × 2 = px × 1.5。
_TIER_PX = {"title": 21.0, "subhead": 17.0, "body": 14.0, "note": 12.0}
_DEFAULT_PX = 14.0

# 线宽：`w:bdr` 用 1/8 磅。1px ≈ 0.75pt ≈ 6 个八分之一磅
_BORDER_UNIT = 6


def _mm_to_twips(mm: float) -> int:
    """毫米 → twips（1 twip = 1/1440 英寸）。**全文件只此一处换算**。"""
    return int(round(float(mm) * 1440.0 / 25.4))


def _px_to_twips(px: float) -> int:
    """像素 @96dpi → twips（1px = 1/96 英寸 = 15 twips）。"""
    return int(round(float(px) * 15.0))


def _px_to_emu(px: float) -> int:
    """像素 @96dpi → EMU。**转过的那几件（`_dml_rot_box`）只认这一套**：
    1px = 1/96 英寸 = 0.75pt、1pt = 12700 EMU ⇒ 1px = 9525 EMU
    （twips 那套是 ×15，两个刻度别混）。"""
    return int(round(float(px) * 9525.0))


# 🔴 **转过的那张表**在 `_dml_rot_box` 里要的两个余量（第一百二十三轮，用户报
#    「旋转后的表格导出 word 边框有丢失」）。两个都只在**表**上生效（`gutter=True`），
#    文字那两档传缺省 ⇒ 一个字节都不变。
#
#    病根是两处**各自独立**的裁切，缺哪一样都补不上：
#    ① **表的边画在格线上**（一半在格内、一半在格外的画法）⇒ 内容区正好等于表宽时，
#       左 / 上两条边框各有一半落在内容区外被裁掉；
#    ② 框**内容区只有 `cy - tIns - bIns` 那么高**，而里头的表 + 表后那一段会**长过它**
#       ⇒ 超出去的那一截（含**下边框**）被裁。真机上这一截不是零：见 `_rot_slack_of`。
#    修法：四沿让位 `_ROT_GUTTER_PT`（①），框高再多给 `_rot_slack_of(el)`（②）。
#    ⚠️ 框长大之后**旋转中心跟着挪**（`a:xfrm@rot` 绕**自己的中心**转）⇒ 位置必须反解，
#    见 `_dml_rot_box` 里那段闭式补偿；不然「边框不丢了，但整张表挪窝了」。
_ROT_GUTTER_PT = 3.0  # 四沿让位（pt）。真边框 1px ⇒ 3pt 已是它的 8 倍余量。
_ROT_SLACK_PX = 24.0  # 框高多给的**下限**（px）—— 盖住「表后那一段」自身的半宽。

# **表后那一段**（`w:txbxContent` 以 `w:tbl` 结尾时引擎会把它当空文本框，所以必须有）。
# 🔴 压平成**确定的高**（`line=1 exact` ＋ `sz=2` ⇒ 近乎 0），因为本文件**不写 `styles.xml`**：
#    留 `<w:p/>` 的话它的高由**读者的缺省样式**决定（10.5pt 单倍行距 ≈ 18.7px），
#    于是余量得去猜别人的字号。压平之后余量只要盖住边框自身的半宽，稳。
_ROT_TRAIL_P = (
    '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="1" w:lineRule="exact"/>'
    '<w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr></w:pPr></w:p>'
)

# **浮框那一件的宿主段落**（转过 / 竖排 / 连通这三档，见 `_dml_rot_box` 的三个入口）。
#
# 🔴 **宿主上不许再挂 `w:framePr`**（第一百二十三轮，用户报「这两个文件导出都有问题」时
#    顺手逮到的第三个问题，**HEAD 就有**）：框里那个 `<w:drawing>` 已经是**页锚定**的
#    （`wp:positionH/V relativeFrom="page"`），宿主再挂一笔就是**两个绝对定位叠着** ——
#    而 `w:framePr` 那一笔是要**占正文流**的（`w:h` 就等于件自己的高）。
#    真机：`未命名-2` 一页两件满高浮框（h=1011px ≈ 整版心）⇒ 第二个被挤到第 2 页，
#    而墨迹由 drawing 照旧画在第 1 页 ⇒ **多出一张全空白页**（页数 2、第 2 页 0 墨迹）。
#    ⚠️ 但**坏的远不止多一张空页**：真机读数 `未命名-2` 第 1 页墨迹 442105、正文墨迹
#    y 13..2338 —— 右栏那段字**顶出纸面上沿**（版心从 y=117 才开始）、页脚被挤到版心中段。
#    摘掉这一笔之后同一页是 401629 / y 126..2284，与画布一致。所以这是**整页版面的**修复。
#
# 🔴 **也不能只摘掉那一笔就完**：剩下的宿主是**流内的空段**，一件占一行。件一多照样顶页，
#    而且顶出去的是**真内容**（不是空白页 —— 这个比空白页坏）。真机读数：
#      · 2 件 / 30 件：摘与不摘**逐像素相同**（401629 / 1054805，bbox 一动不动）；
#      · **60 件**：不压平 ⇒ 页数 2，第 2 页落下 **731185** 个墨迹像素（整段真内容）；
#      · 120 件：不压平 ⇒ 页数 3，压平 ⇒ 恒 1 页。
#    所以顺带**压平**，与 `_ROT_TRAIL_P` 同一个写法（`line=1 exact` ＋ `sz=2`；本文件**不写
#    `styles.xml`**，留空段的话高由**读者的缺省字号**决定 ⇒ 得去猜别人的字号）。
#    `w:pPr` 里也就不再需要 `w:jc`：这一段的内容只有那个**不在流里**的 drawing，对齐无从谈起。
# ⚠️ 判据要**两把尺子一起用**：只量页数会在 ≤30 件时把 V1 误判成合格；只量墨迹会在
#    60 件时漏掉「第 2 页有真内容」。且**阴性对照必须拿 `git show HEAD:` 那份代码跑**
#    （HEAD 的宿主是 `framePr` 直排、连 drawing 都没有，拿它自己的出件去「摘」是摘不到的）。
_BOX_HOST_PPR = (
    '<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>'
    '<w:spacing w:before="0" w:after="0" w:line="1" w:lineRule="exact"/>'
    '<w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr>'
)


def _box_host(runs: str) -> str:
    """浮框那一件的**宿主段落**：定位**全交给**框里的 `<w:drawing>`，宿主只负责把它带上纸。

    与 `_para` 分开写，是因为 `w:pPr` 的第一位就是 `w:framePr`，而这里**恰恰不能有它**
    （理由见 `_BOX_HOST_PPR` 上面那段）。
    """
    return "<w:p><w:pPr>%s</w:pPr>%s</w:p>" % (_BOX_HOST_PPR, runs)


def _sz_halfpoints(px: float) -> int:
    """字号 px → `w:sz` 的半磅值。"""
    return max(2, int(round(float(px) * 1.5)))


def _char_spacing(ls: float) -> str:
    """**字距**（px）→ `<w:spacing w:val>`。单位是**二十分之一磅**（px → pt → ×20）。

    ⚠️ 在 `w:rPr` 里的位置是 schema 定死的：**color 之后、sz 之前**（写反了 WPS 静默丢掉）。
    ⚠️ 0 / 没给 ⇒ **一个标签都不写**（老文件落出来的字节与从前逐位相同）。
    """
    n = int(round(float(ls or 0) * 0.75 * 20))  # px @96dpi → pt(×0.75) → 1/20 pt
    return '<w:spacing w:val="%d"/>' % n if n else ""


# **画布那边的缺省字体与缺省行距**（`ocr-html.ts` 的 `.blk`：`font-family:'SimSun',serif` +
# `line-height:1.45`）—— 与 `_TIER_PX` 一样是**与画布同源**的常量，画布改了这里跟着改。
# 🔴 从前这两样**一个都没落**（文字只写 `w:sz`）⇒ 字体与行距全交给引擎的缺省，导出件与画布
#    不是一个样子（用户口径 2026-10-11「导出 word 后的字体/行距都不是所见所得」）。
_CANVAS_FONT = "SimSun"
_CANVAS_FONT_EA = "宋体"
_TEXT_LINE_RATIO = 1.45

# **中文与西文/数字之间的自动间距**（Word 的「自动调整中文与西文的间距」）**缺省是开的**，
# 而画布（HTML）根本没有这一层 ⇒ 同一个句子在 Word 里更宽，**宽出来的那点就够让它多折一行**
# （用户报的「有许多换行了」就是这个）。画布上没有的东西，导出件里也一律关掉。
# ⚠️ 它在 `w:pPr` 里的位置是 schema 定死的：`pBdr` 之后、`spacing` 之前（见 `_para`）。
_NOSPACE = '<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>'


def _rfonts(latin: str, ea: str) -> str:
    """`w:rFonts`：西文用 `latin`、中文用 `ea`（宋体与 SimSun 是同一个字体的两个名字）。

    ⚠️ 它是 `w:rPr` 里的**第一项**（schema 的顺序：rFonts → b → i → color → spacing → sz）。
    """
    return '<w:rFonts w:ascii="%s" w:hAnsi="%s" w:eastAsia="%s"/>' % (
        escape(latin),
        escape(latin),
        escape(ea),
    )


def _line_spacing(line_px: float, before_px: float = 0.0, rule: str = "atLeast") -> str:
    """**行盒高（px）** → `<w:spacing w:line w:lineRule="{rule}"/>`。单位是 twips。

    口径与 CSS 的 `line-height:1.45` **同一条**：行盒高 = 倍数 × **字号**（px → twips × 15）。

    🔴 **`auto` 那一档不能用**（2026-10-11 实测）：它的 `w:line` 是「**倍数 × 单倍行距**」的
    二百四十分之一，而单倍行距是**字体自己的**行高（宋体 ≈1.4em）⇒ 同一个 1.45 在 Word 里
    量出来 21.6pt，画布上是 15.2pt。
    `atLeast` 是**最小值**（内容更高时行盒自己长）—— 正是 HTML 里行内公式把行盒顶高的那个行为；
    从前「`exact` 更不能用：它是死高，行内分式当场被裁掉一半」这句**只对「行盒里有更高的东西」
    的段落成立**，见下面那条。

    🔴 **`rule` 这一位**（第一百二十七轮，用户报「连通的最后一页文本没有显示完整，导出 word 后
    有部分被截」）：`atLeast` 有一个管不到的地方 —— **行盒高比字体自己的行盒还矮时，它一个数
    都不认**，引擎按字体自己的行盒排（真机实测：宋体 14px 自然行盒 ≈ 18.17px，`w:line="252"`
    = 16.8px 被无视，排出来还是 18.17px）。画布那边 `.blk { line-height }` 是**死数**
    （CSS 给多少就是多少）⇒ 同一件「行距 1.2」的字：画布排 60 行（正好装满它那个框）、
    Word 只排得下 56 行 —— 而链上的字是**按画布的 60 行切**的 ⇒ **末几行在 Word 里被裁掉**，
    屏幕上就是「最后一页那一截没了」（真机读数：两条 `atLeast` 的盒子 56 带 / 盒底余 0.0px，
    换 `exact` 之后 60 带 / 行距 16.82px / 盒底余 5.3px，与画布逐点对上）。
    ⇒ 段落里**没有比行盒更高的东西**时走 **`exact`**（死高，与画布同一个数）、有才退回
    `atLeast` —— 判据在 {@link _line_rule}，`_para` 每段自己算。
    ⚠️ 行距 ≥ 字体自然行盒时（今天的缺省 1.45 = 20.3px > 18.17px）两档**读数逐点相同**
    （真机量过：整份全换 `exact`，那 7 个盒子的带数 / 行距 / 墨迹盒一个像素不动）。
    ⚠️ 在 `w:pPr` 里排在 `autoSpaceDE/DN` **之后**、`jc` **之前**（schema 的顺序）。
    ⚠️ 0 / 没给 ⇒ **不写这一项**。其余元素（图片、公式、线条、涂卡区）在画布上也**不靠这一项
    定位** ⇒ 照旧不写（只写正文就会被 Word 按自己的缺省排下来，与画布对不上）。

    `before_px`（**段间距**，第一百二十二轮）：这一段**之上**留多少 px ⇒ 并进**同一条**
    `w:spacing` 的 `w:before`（一段的 `w:pPr` 里只允许有一条 `w:spacing` —— 另起一条
    第二条会被 Word 判文档坏）。
    ⚠️ **缺省 0 ⇒ 老那一段逐字节不变**（这一族有逐字节比对的单测）。
    """
    n = int(round(float(line_px or 0) * 15.0))  # px @96dpi → twips
    b = int(round(float(before_px or 0) * 15.0))
    if not n and not b:
        return ""
    head = ' w:before="%d"' % b if b else ""
    body = ' w:line="%d" w:lineRule="%s"' % (n, rule) if n else ""
    return "<w:spacing%s%s/>" % (head, body)


def _line_rule(line_px: float, body: str) -> str:
    """这一段的行盒高写成**死高**（`exact`）还是**下限**（`atLeast`）—— 理由见 {@link _line_spacing}。

    `body` 是**已经拼好的那一段的内容**（`_para` 里过完 `_math_line_align` 的那一份，
    不含 `w:pPr`）：只要里面有**比行盒还高**的东西，就必须让行盒自己长（`atLeast`），
    否则判 `exact`（与画布那句 CSS 同一个数）。两样「更高的东西」：

    · `<m:oMath>`（行内公式，含行首那个被提升出来的 `m:oMathPara`）——
      真机实测 `exact` 会把分式裁掉一半（2026-10-11，见 `_line_spacing` 的注）；
    · 自带 `w:sz` 且**比行盒还大**的 `w:r`（`w:sz` 是半磅 ⇒ `px = w:sz / 1.5`）。
      顺带把「行距 < 1」那一档挡住：那时字号本身就比行盒大，退回 `atLeast`，
      免得 `exact` 去裁字形的上下缘（画布那边 CSS 是让字叠着排的，两边都谈不上对）。
    """
    if line_px <= 0:
        return "atLeast"  # 这一位没用上（不写 `w:line`）
    if "<m:oMath" in body:
        return "atLeast"
    # **着重号**（第一百三十六轮补）：它画在**字身之外**（字上那颗在字顶之上、字下那颗在字底之下），
    # 而 `exact` 会把超出行盒的东西**裁掉**。真机复现（WPS，body 档 14px + 行距 1.0 ⇒ `w:line=210`）：
    # 字上的「圈」被削成**一条线**、「逗号」整个没了；字下那颗点反而完好（框是 `auto`、向下长得开）。
    # 用户报的就是这个（「由于行高不够，着重号被截了一半」）。
    # ⚠️ 缺省行距 1.45 时两档**读数逐位相同**（记号本来就在行盒里）⇒ 这条只动本来就在被裁的那些行。
    if "<w:em " in body:
        return "atLeast"
    for m in re.finditer(r'<w:sz w:val="(\d+)"', body):
        if int(m.group(1)) / 1.5 > line_px + 0.5:
            return "atLeast"
    return "exact"


def _ind_values(left_ch: float, first_ch: float, right_ch: float, px: float) -> str:
    """左/右/首行（相对左）→ `w:ind`。单位**字**，按字号换 twips。"""
    tw = 15.0 * float(px or 0)
    left = int(round(float(left_ch or 0.0) * tw))
    right = int(round(float(right_ch or 0.0) * tw))
    first = int(round(float(first_ch or 0.0) * tw))
    attrs = []
    if left:
        attrs.append('w:left="%d"' % left)
    if right:
        attrs.append('w:right="%d"' % right)
    if first < 0:
        attrs.append('w:hanging="%d"' % -first)
    elif first > 0:
        attrs.append('w:firstLine="%d"' % first)
    return "<w:ind %s/>" % " ".join(attrs) if attrs else ""


def _ind_ppr(
    indent_ch: float,
    hang_ch: float,
    px: float,
    indent_left_ch: float = 0.0,
    indent_right_ch: float = 0.0,
) -> str:
    """**左缩进 / 右缩进 / 首行缩进 / 悬挂缩进**（单位**字**）→ `w:ind`（单位 twips）。

    🔴 **「一个字」＝ 一个字号宽**（`px`），不是「一个汉字的实际墨迹宽」——
    与画布那边 `text-indent:{n}em` / `padding-inline-start:{n}em` 用的是**同一把尺子**
    （CSS 的 `em` 就是字号）。Word 面板里那一格写「字符」，量出来也是这个。
    🔴 **口径与画布同一句**（用户口径 2026-10-19「以 Word 为准」）：
    · `w:left = indentLeft + hang`；
    · 只给 `hang` ⇒ 首行相对 `w:left` 的偏移 = `−hang`（`w:hanging`）；
    · `hang + indent` ⇒ 偏移 = `+indent`（`w:firstLine`，首行 = 左 + hang + indent）；
    · 只给 `indent` ⇒ 偏移 = `indent`。
    ⚠️ 全 0 ⇒ **空串**（老那一段逐字节不变）。
    ⚠️ `w:ind` 在 `w:pPr` 里排在 `w:spacing` **之后**、`jc` **之前**（见 `_para`）。
    """
    left_ch = float(indent_left_ch or 0.0) + float(hang_ch or 0.0)
    # 与 `indentFlowOf` / 画布同一句（Word 的 `w:ind`）：
    # 只给 hang ⇒ 首行停在左缩进、其余行让 hang；hang + indent ⇒ 首行再让 indent。
    if float(hang_ch or 0.0) > 0:
        first_ch = float(indent_ch or 0.0) if float(indent_ch or 0.0) > 0 else -float(hang_ch)
    else:
        first_ch = float(indent_ch or 0.0)
    # 首行不能跑到框外：负偏移最多退到 0
    if first_ch < 0 and left_ch + first_ch < 0:
        left_ch = -first_ch
    return _ind_values(left_ch, first_ch, indent_right_ch, px)


def _text_parts(s: str) -> list:
    """一行文字 → `<w:t>` 片段。**制表符要落成 `w:tab/`**：字面 `\\t` 塞进 `w:t`
    里，Word 只当普通空白（还是折成一个空格），题号列这类自定义停靠点就永远对不上。
    ⚠️ 不含 `\\t` 时输出与从前逐字节相同（这两个出口有逐字节闸）。"""
    if "\t" not in s:
        return ['<w:t xml:space="preserve">%s</w:t>' % escape(s)]
    parts = []
    for j, seg in enumerate(s.split("\t")):
        if j:
            parts.append("<w:tab/>")
        if seg:
            parts.append('<w:t xml:space="preserve">%s</w:t>' % escape(seg))
    return parts


def _run(text: str, px: float, bold: bool = False, ls: float = 0.0) -> str:
    """一段文字 → `w:r`。**换行在这里就换成 w:br/** —— 字面换行符塞进 w:t 是不换行的。

    ⚠️ 一个元素**只能出一个 `w:p`**：多段各自带同一份 framePr 的话，
    它们会**叠在同一个位置**上（看起来像「只画了一行」）。
    所以要换行就换 `w:br/`，不是换段落。
    """
    b = "<w:b/>" if bold else ""
    parts = []
    for i, ln in enumerate(str(text).split("\n")):
        if i:
            parts.append("<w:br/>")
        parts.extend(_text_parts(ln))
    # 🔴 **字体**：画布那边 `.blk` 是 `font-family:'SimSun',serif`，这里必须显式落下来。
    #    这一族（填空/选项/线条/装订栏/竖排……）在画布上都是 `.blk` 里的字，同一个缺省。
    return (
        "<w:r><w:rPr>%s%s%s<w:sz w:val=\"%d\"/><w:szCs w:val=\"%d\"/></w:rPr>%s</w:r>"
        % (
            _rfonts(_CANVAS_FONT, _CANVAS_FONT_EA),
            b,
            _char_spacing(ls),
            _sz_halfpoints(px),
            _sz_halfpoints(px),
            "".join(parts),
        )
    )


# **着重号：形状 → `w:em@w:val`**。这份表**不是**按名字对号，是按**真机渲染量出来的**
# （第一百三十六轮：同一件里五个一模一样的字各带一个值，WPS 与真 Word 导成 PDF 再栅格化，
#  两个引擎读数**逐字相同**）：
#
#   | 模型里存的形状 | 画布上 | Word/WPS 里画成      | 用的 `w:val` |
#   |---|---|---|---|
#   | `dot`    | 字**下**实心点 | 字**下**实心点 | `underDot` |
#   | `circle` | 字**上**空心圈 | 字**上**空心圈 | `circle`   |
#   | `sesame` | 字**上**逗号   | 字**上**逗号   | `comma`    |
#
#   ⚠️ 模型那一列是**名字**：逗号那档叫 `sesame` 是 CSS 的规矩 —— `comma` 不是合法 CSS 关键字，
#   编辑器把样式设进 DOM 时会被 CSSOM **整条丢掉**（点了没反应、且存不住），见客户端 `EmphShape`。
#
# 🔴 **`dot` 那一档取 `underDot` 而不是 `dot`**：两者在中文下渲染出来**一模一样**（都是字下
#   实心点，量过），但 `dot` 的字下是**跟着语言走**的（ECMA-376 那张表：非中日韩语境下它会画到
#   字上），`underDot` 是**无条件**字下。中文着重号的正典就在字下，取稳的那一个。
# 🔴 **没有「字上实心点」**：Word 压根画不出来（`dot` 与 `underDot` 都落字下）—— 所以模型里
#   存的是形状、不存位置，面板上也不给位置那一行。
_EMPH_VAL = {"dot": "underDot", "circle": "circle", "sesame": "comma"}


def _rich_run(r: dict, px: float, font: str = "", color: str = "", ls: float = 0.0, font_ea: str = "") -> str:
    """一段**带格式**的字（页眉页脚那种富文本：粗/斜/下划线/删除线/颜色）。

    ⚠️ `w:rPr` 里那几项的**顺序**是 schema 定死的
    （rFonts → b → i → strike → color → **spacing** → sz → **u** → **shd** → **vertAlign** → **em**），
    写反了 WPS 有时照收、有时丢掉那一项 —— 而「有时」是最难查的一种。
    `ls`（**字距**）是**整格**的（与 `font`/`color` 一样）：文字元素按元素级传进来，
    页眉页脚没有这个属性 ⇒ 缺省 0 ⇒ **一个标签都不写**。
    ⚠️ **换行符**仍然落成 `w:br/`，与 `_run` 同一个规矩（一个元素只出一个 `w:p`）。
    `font` / `color` 是**整格**的缺省（见客户端的 `ICanvasHFSlot`）：这一段自己带了就用它自己的，
    没带才吃整格那份 —— 老文件里的行内 `span.style.color` 照样优先。

    **第一百二十二轮补的三样**（用户口径 2026-10-13：「文本编辑态设置的内容还欠缺」那一串
    里点的名，三样都**作用在选中的那几个字上** ⇒ 全在这条 run 上）：
    · `bg`（**背景色 / 高亮**）⇒ `w:shd`。用 `shd` 而**不是** `w:highlight`：后者只认那几个
      **具名**的颜色（`yellow` / `green`…），画布上给的是任意十六进制 —— 具名那套会把
      「#ffcc00」悄悄换成 Word 自己的黄。
    · `sup` / `sub` ⇒ `w:vertAlign`。**互斥**（CSS 里 `vertical-align` 只有一个值，
      客户端那边两个 mark 也是互斥的）⇒ 先判 `sup`。
    · `emph`（**着重号 / 加点字**）⇒ `w:em`。取值是**形状**（`dot` / `circle` / `comma`），
      落上还是落下由形状定 —— 映射见下面 `_EMPH_VAL` 那段，**是按真机渲染量出来的**，
      不是按 `w:val` 的名字对号（名字与实际画出来的东西是错位的）。
    ⚠️ 三样都**没带 ⇒ 一个标签都不写**（老文件落出来的字节与从前逐位相同）。"""
    t = str(r.get("text") or "")
    props = []
    fam = str(r.get("font") or font or "")
    if fam:
        # 中西文都指到同一个名字上：页眉页脚是中文语境，`w:eastAsia` 才是真正生效的那一格。
        # `font_ea` 只在**正文**那条路给（画布 `.blk` 是 `'SimSun',serif` ⇒ 西文 SimSun、
        # 中文 宋体；同一个文件的英中两个名字）。页眉页脚照旧一份名字管三格。
        props.append(_rfonts(fam, font_ea or fam))
    if r.get("bold"):
        props.append("<w:b/>")
    if r.get("italic"):
        props.append("<w:i/>")
    if r.get("strike"):
        props.append("<w:strike/>")
    hexc = str(r.get("color") or color or "").lstrip("#")
    if re.fullmatch(r"[0-9a-fA-F]{6}", hexc):
        props.append('<w:color w:val="%s"/>' % hexc.upper())
    props.append(_char_spacing(ls))  # 字距：color 之后、sz 之前（schema 的顺序，见 docstring）
    size = _sz_halfpoints(r.get("size") or px)
    props.append('<w:sz w:val="%d"/><w:szCs w:val="%d"/>' % (size, size))
    if r.get("underline"):
        props.append('<w:u w:val="single"/>')
    hexb = str(r.get("bg") or "").lstrip("#")
    if re.fullmatch(r"[0-9a-fA-F]{6}", hexb):
        props.append('<w:shd w:val="clear" w:color="auto" w:fill="%s"/>' % hexb.upper())
    if r.get("sup"):
        props.append('<w:vertAlign w:val="superscript"/>')
    elif r.get("sub"):
        props.append('<w:vertAlign w:val="subscript"/>')
    emph = str(r.get("emph") or "")
    if emph in _EMPH_VAL:
        props.append('<w:em w:val="%s"/>' % _EMPH_VAL[emph])
    parts = []
    for i, ln in enumerate(t.split("\n")):
        if i:
            parts.append("<w:br/>")
        parts.extend(_text_parts(ln))
    return "<w:r><w:rPr>%s</w:rPr>%s</w:r>" % ("".join(props), "".join(parts))


def _frame_ppr(el: dict, anchor: str = "page") -> str:
    """元素的框 → `w:framePr`。**这就是绝对定位那一下。**

    `w:wrap="none"` 是必须的：不写的话 Word 会把框架当成「文字环绕区」，
    后面的内容会绕着它排，位置看着就散了。
    """
    x = _px_to_twips(el.get("x", 0))
    y = _px_to_twips(el.get("y", 0))
    w = _px_to_twips(max(1.0, el.get("w", 1)))
    h = _px_to_twips(max(1.0, el.get("h", 1)))
    return (
        "<w:framePr w:w=\"%d\" w:h=\"%d\" w:x=\"%d\" w:y=\"%d\" "
        "w:hAnchor=\"%s\" w:vAnchor=\"%s\" w:wrap=\"none\"/>" % (w, h, x, y, anchor, anchor)
    )


# ---- 行首那个公式：一个字都不许自己居中（第一百二十六轮） ---------------------
#
# 🔴 **OMML 的规矩**：一段里**行首就是 `m:oMath`**（这一行除了公式什么都没有）时，
#    引擎把它当成「独立公式段」（等价于 `m:oMathPara`），而那个 `m:oMathPara` 的
#    `m:jc` **缺省是 `center`** —— **段落自己那句 `w:jc` 管不到它**。
#    真机（WPS）量纸面上墨迹的左缘，单位＝计划 px（段落写着 `w:jc="left"`）：
#      · 行首是**文字**的行（`1. 设集合…`）          ⇒ x=120（贴左，对）
#      · 紧跟着、行首就是公式的那行（`$A.\{2\}$`）   ⇒ x=381（**页心**，错）
#      · 连着几行都是行首公式 ⇒ 互相对齐，但**整组居中**
#    空 `<w:r>` 垫在前面**没用**（还是 381）。卷子里的选项行、单独的公式件、
#    独占一行的推导，全是这个形状。
#
# 修法：**只把「行首那个」公式套进 `m:oMathPara`**，`m:jc` 写成**这一段自己的对齐**
#    —— 居中的段落照旧居中（跟画布上那句 `text-align` 同一个意思）。
#    ⚠️ **行内公式一个字节都不许动**：`m:oMathPara` 是**块级**的，套到行内公式上会把它
#    挤到独立一行。判据＝「从本行开头到这个公式之间，有没有出现过**真字**」
#    （`<w:t>` 的非空内容；`<w:br/>` 把行重新起头）。
#    ⚠️ **两段公式紧挨着**（`$a$$b$`）时只套第一段 —— 真机量过：第二段仍留在同一行，
#    两段都套才会被拆成两段。所以「同一行已经套过一次」就不再套。
#    ⚠️ 一段行首公式都没有 ⇒ **返回原串本身**（这一族有逐字节比对的单测）。
_MATH_RE = re.compile(r"<m:oMath>.*?</m:oMath>", re.S)
_BR_RE = re.compile(r"<w:br/>")
_WT_RE = re.compile(r"<w:t[^>]*>(.*?)</w:t>", re.S)


def _math_line_align(runs: str, align: str = "left") -> str:
    """把**行首**那个 `m:oMath` 套进 `m:oMathPara`（`m:jc` = `align`）；行内的不动。"""
    if "<m:oMath>" not in runs:
        return runs
    out = []
    prev = 0
    wrapped = set()
    hit = False
    for m in _MATH_RE.finditer(runs):
        start = 0
        for b in _BR_RE.finditer(runs, 0, m.start()):
            start = b.end()
        if start in wrapped:
            continue  # 这一行的行首公式已经套过了（`$a$$b$` 那形状）
        if any(t.strip() for t in _WT_RE.findall(runs[start:m.start()])):
            continue  # 公式前面已经有字 ⇒ 行内公式，不动它
        out.append(runs[prev:m.start()])
        out.append(
            '<m:oMathPara><m:oMathParaPr><m:jc m:val="%s"/></m:oMathParaPr>%s</m:oMathPara>'
            % (_JC.get(align, "left"), m.group(0))
        )
        prev = m.end()
        wrapped.add(start)
        hit = True
    if not hit:
        return runs
    out.append(runs[prev:])
    return "".join(out)


def _tabs_ppr(tab_ch: float, px: float, leader: str = "", stops=None) -> str:
    """**制表位**（单位字）→ `w:tabs`。给了 `stops` 就按自定义停靠点，否则从行首起等距。"""
    step_px = float(tab_ch or 0.0) * float(px or 0.0)
    lead = ' w:leader="%s"' % leader if leader else ""
    if stops:
        positions = sorted({int(round(float(s) * float(px or 0.0) * 15.0)) for s in stops if float(s or 0.0) > 0})
        if not positions:
            return ""
        return "<w:tabs>%s</w:tabs>" % "".join(
            '<w:tab w:val="left" w:pos="%d"%s/>' % (pos, lead) for pos in positions
        )
    if step_px <= 0:
        return ""
    step = int(round(step_px * 15.0))  # px → twips
    if step <= 0:
        return ""
    stops_xml = "".join(
        '<w:tab w:val="left" w:pos="%d"%s/>' % (step * i, lead)
        for i in range(1, 65)
    )
    return "<w:tabs>%s</w:tabs>" % stops_xml


def _para(
    frame: str,
    runs: str,
    align: str = "left",
    bdr: str = "",
    line_px: float = 0.0,
    rpr: str = "",
    td: str = "",
    ind: str = "",
    before_px: float = 0.0,
    tabs: str = "",
) -> str:
    """一段 = **一个 `w:p`**。`w:pPr` 里各项的顺序是 schema 定死的：

    `framePr` → `pBdr` → `autoSpaceDE/DN` → `tabs` → `spacing` → `ind` → `jc` → `textDirection` → `rPr`

    写反了 Word 会说「文档已损坏」（WPS 大多照收 —— 所以别拿「WPS 能开」判它对了）。
    `line_px` 是**行盒高（px）**（0 = 不写 = 引擎缺省；正文一律传 倍数 × 字号）。
    `rpr` 是**段落标记自己的 `w:rPr`**：段落里没自带 `w:rPr` 的那几段（**行内公式**就是这样）
    继承的就是它 —— 不写的话公式按引擎缺省的字号排，标题里的公式会明显偏小。
    `td` 是**竖排**那一位（`<w:textDirection w:val="tbRl"/>`）：**页面上那几件已经不走这条路**
    （真机实测这条路只有真 Word 认、WPS 不认 ⇒ 改走 `_dml_rot_box` 的 `bodyPr@vert`，
    见 `_text_el`）；**现在只剩「住在 `w:tc` 里的文字件」还在用它** ——
    格子里没有可靠的浮框锚定，这是那条边界留下的唯一入口。
    它在 schema 里紧挨着 `jc` —— **必须夹在 `jc` 与 `rPr` 中间**（`textDirection` 前面只有
    `jc`，后面才是 `textAlign`）。写错位置 Word 直接判「文档已损坏」。
    `ind` 是**首行缩进 / 悬挂缩进**那一条 `w:ind`（由 `_ind_ppr` 拼好；空串 = 不写）。
    它夹在 `spacing` 与 `jc` **中间** —— 与 `_place` 注 `w:ind` 那处**同一个位置**
    （`_place` 只往「格里的件」注，而那一路的件不走多段落那条路，两条不会撞出第二个 `w:ind`）。
    `before_px` 是**段间距**，并进 `w:spacing`（见 `_line_spacing`）。
    `w:lineRule` 由 `_line_rule(line_px, runs)` **逐段**判：段里没有比行盒更高的东西就走
    `exact`（死高，与画布那句 CSS 同一个数），有（行内公式 / 更大的字号）才退回 `atLeast` ——
    理由与真机读数见 `_line_spacing` 的头。判据用的是**过完 `_math_line_align` 的那一份**
    （行首公式被提升成 `m:oMathPara` 之后仍在，`<m:oMath` 照样命中）。
    ⚠️ 两个缺省（`""` / `0.0`）⇒ **老那一段逐字节不变**（这一族有逐字节比对的单测）。
    `runs` 先过一道 `_math_line_align`：**行首那个公式**要被套进 `m:oMathPara` 才能跟着
    这一段的对齐走（引擎缺省把它居中，理由见那个函数的头）。没有行首公式时**原串返回**。
    """
    runs = _math_line_align(runs, align)
    return "<w:p><w:pPr>%s%s%s%s%s%s<w:jc w:val=\"%s\"/>%s%s</w:pPr>%s</w:p>" % (
        frame,
        bdr,
        _NOSPACE,
        tabs,
        _line_spacing(line_px, before_px, _line_rule(line_px, runs)),
        ind,
        align,
        td,
        rpr,
        runs,
    )


_JC = {"left": "left", "center": "center", "right": "right", "justify": "both"}


def _runs_from_segs(segs, px: float, bold: bool = False, ls: float = 0.0) -> str:
    """片段 → 一串 `w:r`（公式那段换成 `m:oMath`）。

    `segs` 由客户端切好（规则见 `latex_omml.math_parts` 的注释）。没有 `segs` 时调用方
    退回整段文字 —— **老计划照样能落**。
    """
    from office_service import latex_omml

    parts = []
    for kind, value in latex_omml.math_parts(segs):
        if kind == "math":
            parts.append(value)
        else:
            parts.append(_run(value, px, bold, ls))
    return "".join(parts)


def _run_or_math(r: dict, px: float, font: str = "", color: str = "", ls: float = 0.0, font_ea: str = "") -> str:
    """`runs` 里的一段：带 `math` 的落成**真公式**（`m:oMath`），其余按富文本落 `w:r`。

    文字元素与页眉页脚共用这一个 `runs` 通道 —— 行内格式与行内公式都在里面。
    分成两条路就会漏掉其中一样（漏公式 = 导出件里是 `$x$` 源码；漏格式 = 加粗全丢），
    而两种漏法都是**文档照常打开、只是不对劲**。
    """
    tex = r.get("math")
    if tex:
        from office_service import latex_omml

        return latex_omml.to_omml(str(tex))
    return _rich_run(r, px, font, color, ls, font_ea)


def _paras_of(el: dict, px: float, fam: str, col: str, ls: float, ea: str) -> list:
    """这一件文字的正文 → **一段一串 `w:r`**（`\\n` 是段边界，分隔符两边都不留）。

    🔴 **「一段」＝ 用户按下的那一个换行**（用户口径 2026-10-13：「每个换行＝一段」）——
    与客户端 `i-canvas-html.ts` 的 `textBodyHtml`（`richParas` 切出来的 `<div>`）
    **同一个口径**：两边各切一次、切法必须一样，不然画布上一段两行、导出件里成了一段。
    ⚠️ 段数**恒等于** `text.split("\\n").length`（空段也留一个空 `w:p`，
    与画布上那个 `<br>` 占的一行对齐）—— 别在这里把空段过滤掉。
    ⚠️ **行内公式（`m:oMath`）切不开**：它自己不带换行符，落在它所在的那一段里。
    ⚠️ `segs` 那条**老通道**（客户端早就不发了）整段当一个 —— 与从前一样。

    只在「段间距 / 首行缩进 / 悬挂缩进」那三位有一位时才会被调用（见 `_text_el`）。
    """
    runs = el.get("runs")
    if runs:
        out = [[]]
        for r in runs:
            if not isinstance(r, dict):
                continue
            if r.get("math"):
                out[-1].append(_run_or_math(r, px, fam, col, ls, ea))
                continue
            for i, ln in enumerate(str(r.get("text") or "").split("\n")):
                if i:
                    out.append([])
                if ln:
                    out[-1].append(_rich_run(dict(r, text=ln), px, fam, col, ls, ea))
        return ["".join(p) for p in out]
    if el.get("segs"):
        return [_runs_from_segs(el["segs"], px, False, ls)]
    return [_run(ln, px, False, ls) for ln in str(el.get("text") or " ").split("\n")]


def _text_el(el: dict, in_cell: bool = False) -> str:
    """一件文字 = **一个 `w:p`**（换行交给 `w:br/`，理由见下面那段）。

    ⚠️ **例外**：给了「段间距 / 首行缩进 / 悬挂缩进」任一位时是**浮框里一段一个 `w:p`**
    （那三样按定义就得逐段落，见下面那一段的注）。

    `in_cell` ＝ 这一件住在 `w:tc` 里（由 `_render_el` 一路传下来）。**只影响竖排那一档
    与多段落那一档**：格子里没有可靠的浮框锚定（见 `_cell_body`），竖排只能退回段落那句
    `w:textDirection`、那三样则不生效。
    """
    # 字号：**整格那份（自由 px）优先**，没给才查档位表 —— 页眉页脚的字号现在是自由值，
    # 拿档位表去查会把它悄悄换回 12/14/17/21 那四档里的一个（两边都不报错）。
    px = float(el.get("size") or 0) or _TIER_PX.get(el.get("tier") or "body", _DEFAULT_PX)
    align = _JC.get(el.get("align") or "left", "left")
    is_hf = bool(el.get("hf"))
    # 🔴 **字体**（2026-10-11）：正文（画布 `.blk`）的缺省是 `'SimSun',serif` —— 必须**显式**
    #    落 `w:rFonts`。不写的话引擎按自己的缺省挑字体（Word 走主题字体、WPS 恰好挑中宋体），
    #    「在这台机器上看着对」是最坏的一种对。
    #    页眉页脚**没有这一格**：画布那边它走 `HF_BASE_FONT`（一套系统无衬线栈），Word 里没有
    #    对应的字体名 —— 宁可交给引擎，也不硬塞一个宋体进去；它自己带了 `font` 时照旧用它的。
    fam = str(el.get("font") or ("" if is_hf else _CANVAS_FONT))
    # 🔴 **用户自己选的字体**（第一百二十二轮「字体」那一格）：模型里存的是**键**，客户端
    #    已经换成了中文字体名（`hfFontDocx`：宋体/黑体/楷体/仿宋/微软雅黑）—— 与页眉页脚
    #    那条路同一个写法 ⇒ **中英两格都用它**。
    #    ⚠️ 从前这里**恒给 `宋体`**：选了楷体就会落成 `w:ascii="楷体" w:eastAsia="宋体"`
    #    —— 中文那半仍是宋体，屏上「只改了一半」，而文档照开、不报错。
    #    ⚠️ 没选 ⇒ 老那对 `SimSun` / `宋体` 一字不动（这一族有逐字节比对的单测）。
    ea = "" if is_hf else (fam if el.get("font") else _CANVAS_FONT_EA)
    # ⚠️ **一个元素一段**：换行交给 `_run` 里的 `w:br/`。
    #    逐行各出一段的话，每段都带同一份 framePr ⇒ **全叠在一个位置上**
    #    （实测的表现为「只看得见一行」，而文档能开、不报错）。
    #
    # 🔴 **文字里的 `$...$` 要落成真公式**（用户报的「word 导出还是源码」就是这个）：
    #    片段由客户端切好（规则只有一处，见 `latex_omml.math_parts` 的注释），
    #    公式那段在这里换成 `m:oMath` —— 与画布上排成 MathML 是同一个判断。
    # **行距 / 字距**（用户口径 2026-10-10「文字要支持行距/字距」）。
    # **字距**照旧「填了才写」（`_char_spacing(0)` 返回空串）—— 画布上字距缺省就是 0，一致。
    # **行距**：填了用填的那个倍数，**没填走画布那个缺省 1.45**（`TEXT_LINE_RATIO`）。
    # 🔴 从前这里是「没填 ⇒ 一个字节都不写」⇒ 引擎按**单倍**排 ⇒ 同一个块在 Word 里比画布上
    #    矮一大截（用户口径 2026-10-11「行距不是所见所得」）。
    line_px = (float(el.get("lh") or 0.0) or _TEXT_LINE_RATIO) * px
    ls = float(el.get("ls") or 0.0)
    # `color` / `size` 是**整格**的缺省（#rrggbb、px）—— 文字元素没有这两样。
    col = str(el.get("color") or "")
    segs = el.get("segs")
    runs = el.get("runs")
    if segs:
        body = _runs_from_segs(segs, px, False, ls)
    elif runs:
        # **页眉页脚与文字元素**（都是富文本）：客户端把文字拆成了 runs，这里只负责落。
        # `ls` 同属整格那一档（页眉页脚没有这个属性 ⇒ 缺省 0 ⇒ 不写标签）。
        # `fam` / `ea` 在上面算好了（正文 = 画布那个宋体那一对；页眉页脚 = 没设就没有）。
        body = "".join(_run_or_math(r, px, fam, col, ls, ea) for r in runs) or _run(" ", px, False, ls)
    else:
        body = _run(str(el.get("text") or " "), px, False, ls)
    # **段落标记自己的 `w:rPr`**：段落里没自带 `w:rPr` 的那几段 —— **行内公式就是这样**
    # （`m:oMath` 一路上不带任何 `w:rPr`）—— 继承的就是它。不写的话公式按引擎缺省排，
    # 标题/副标题里的公式会明显偏小（画布那边公式跟着所在块的字号走）。
    mark = '<w:rPr>%s<w:sz w:val="%d"/><w:szCs w:val="%d"/></w:rPr>' % (
        (_rfonts(fam, ea or fam) if fam else ""),
        _sz_halfpoints(px),
        _sz_halfpoints(px),
    )
    # **行距落在段落属性上**（`_para` 里按 schema 的顺序拼）
    #
    # 🔴 **转过 / 竖排的那一件走另一条路**（用户口径：第一百零八轮「让文字支持旋转」＋
    #    第一百一十五轮「要，Word 里也真竖」）：`w:framePr` **既没有旋转位、那句话也只有
    #    真 Word 认**（真机实测，见下）⇒ 换 **DrawingML 浮动文本框**，见 `_box_text_box`。
    #    `angle` 为 0 且没竖排 ⇒ **老那一段逐字节不变**。
    ang = float(el.get("angle") or 0.0)
    # 🔴 **竖排**（用户口径 2026-10-13 第一百一十五轮追问：「要，Word 里也真竖」）：
    #    页面上那几件走 **`wps:bodyPr@vert="eaVert"`**（东亚竖排：字形立着、列从右往左
    #    = 画布那句 `vertical-rl` ＋ `upright`）。
    #    🔴 **不是段落那句 `w:textDirection`** —— 真机量过：**只有真 Word 认、WPS 一个字都不认**
    #    （同一份文件：Word 里 8 个字 Δy=84pt 一路往下，WPS 里 Δx=84pt 照旧横着排），
    #    而这台机器上 `.docx` 的裁判是 WPS。改走浮框之后两台引擎读数一致。
    #    全表与复现脚本见 `docs/ICANVAS-EXAM-DESIGN-PLAN.md` 第一百一十五轮那一节。
    #    ⚠️ **格里的文字件是例外**：`w:tc` 里没有可靠的浮框锚定（见 `_cell_body`），
    #    只能退回段落那一句 `w:textDirection`（`in_cell` 那一位传进来的就是这件事）。
    #    代价是**格里的竖排在 WPS 里不竖**（Word 认）—— 与 `angle` 那条边界同一个形状，
    #    写进文档的「已知边界」。
    #    ⚠️ 没这一位 ⇒ 老那一段逐字节不变。
    is_vert = bool(el.get("vertical"))
    # 🔴 **连通（链上）的那一件**（第一百二十三轮，用户报「使用了连通的文本导出 word
    #    版式和内容都有丢失」）：链上的字是**故意塞多的** —— 画布那边由 `distributeChains`
    #    把「装不下的余量」推进下一件，而 `.blk` 是 `overflow:hidden`，**在框沿上裁掉**。
    #    导出走 `w:framePr` 那一套时**没有这个裁切**：`framePr` 不给 `w:hRule` 就是 `auto`
    #    ⇒ **框随内容长高**（实测 `w:hRule` 三档 `exact`/`atLeast`/不写，WPS 读数逐位相同，
    #    这条杠杆扳不动），字一路淌到纸外、压在页脚上 —— 屏幕上看到的就是「版式和内容都有丢失」
    #    （其实 5359 个字一个不少地进了 XML，丢的是**版面**）。
    #    ⇒ 链上的件改走**定尺浮框**（`_box_text_box` ⇒ `_dml_rot_box`）：内容区正好
    #    `w × h`，**真的裁**，与画布同一处、同一个量。`angle` 那档本来就走这条路，
    #    所以「转过 ＋ 连通」叠着用是一个框、框体照样转。
    #    ⚠️ **格里的件是例外**（`in_cell`）：`w:tc` 里没有可靠的浮框锚定 —— 与竖排 / 旋转
    #    两条边界同一个形状，写进文档的「已知边界」。
    #    ⚠️ 没这一位 ⇒ 老那一段**逐字节不变**。
    chained = bool(el.get("chained"))
    # 🔴 **段间距 / 首行缩进 / 悬挂缩进**（第一百二十二轮，用户口径「每个换行＝一段」）：
    #    这三样都得**逐段**落（一段一个 `w:pPr`），而 `w:framePr` 那条路上
    #    **一个元素只能出一个 `w:p`**（见 `_run` 的注：多段各自带同一份 framePr ⇒ 全叠在一个
    #    位置上）⇒ 见任一位就走**浮框里一段一个 `w:p`**：复用转过 / 竖排那条 `_dml_rot_box`
    #    （`w:txbxContent` 里装多段本来就是它的本分，会正常一段一段往下排），
    #    所以这两档可以**叠着用**（转过且分段 ⇒ 一个框、框里多段、框体照样转）。
    #    ⚠️ **单位**：`para` 是 **px**（→ `w:spacing/@w:before`）、`indent`/`hang` 是**字**
    #    （→ `w:ind`，见 `_ind_ppr`）—— 与客户端那三格同一条口径。
    #    ⚠️ **段间距只加在第二段起**（首段之上是件的上缘，画布那边也只在 `i > 0` 上加
    #    `margin-block-start`）。
    #    ⚠️ **格里的件退回老路**（`w:tc` 里没有可靠的浮框锚定，见 `_cell_body`）：
    #    三样在格子里**不生效** —— 与竖排 / 旋转两条边界同一个形状，写进文档的「已知边界」。
    #    ⚠️ 三位都不给 ⇒ 老那一段**逐字节不变**（这一族有逐字节比对的单测）。
    para = float(el.get("para") or 0.0)
    indent_left_ch = float(el.get("indentLeft") or 0.0)
    indent_right_ch = float(el.get("indentRight") or 0.0)
    indent_ch = float(el.get("indent") or 0.0)
    hang_ch = float(el.get("hang") or 0.0)
    para_indent = el.get("paraIndent") or {}
    # 整件级的基线（首行 = 左 + hang + indent / 只给 hang 时首行停在左缩进）
    base_left = indent_left_ch + hang_ch
    base_first = (indent_ch if indent_ch > 0 else -hang_ch) if hang_ch > 0 else indent_ch
    if (para > 0 or indent_left_ch > 0 or indent_right_ch > 0 or indent_ch > 0 or hang_ch > 0 or para_indent) and not in_cell:
        def ind_at(i: int) -> str:
            o = para_indent.get(str(i)) or para_indent.get(i) or {}
            return _ind_values(
                float(o.get("left", base_left)),
                float(o.get("first", base_first)),
                float(o.get("right", indent_right_ch)),
                px,
            )
        blk = "".join(
            _para(
                "",
                p,
                align,
                line_px=line_px,
                rpr=mark,
                ind=ind_at(i),
                before_px=(para if i else 0.0),
                tabs=_tabs_ppr(float(el.get("tabSize") or 0.0), px, str(el.get("tabLeader") or ""), el.get("tabStops")),
            )
            for i, p in enumerate(_paras_of(el, px, fam, col, ls, ea))
        )
        return _box_host(_dml_rot_box(el, blk, is_vert))
    if ang or (is_vert and not in_cell) or (chained and not in_cell):
        return _box_text_box(el, body, align, line_px, mark, ang, is_vert)
    td = '<w:textDirection w:val="tbRl"/>' if is_vert else ""
    return _para(
        _frame_ppr(el),
        body,
        align,
        line_px=line_px,
        rpr=mark,
        td=td,
        tabs=_tabs_ppr(float(el.get("tabSize") or 0.0), px, str(el.get("tabLeader") or ""), el.get("tabStops")),
    )


# **转过的那几件**（文字 / 表格）的 `wp:docPr` id 序号（`build()` 每份文档开头清零）。
# 同一个 id 在一份 document.xml 里出现两次 —— Word 大多照收，但那是**运气**，不靠它。
_ROT_SHAPE_SEQ = 0

# `wps` 命名空间**根上没有**（本文件 `w:document` 只声明了 w/r/wp/a/pic/m）⇒ 在最里面那件上内联。
_WPS_NS = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape"


def _rot_slack_of(el: dict) -> float:
    """转过的那张表：框高**还要多给多少**（px），才不至于把下边框切掉。

    ## 为什么这个数不能是常量（第一百二十三轮真机量出来的）

    画布上格里的件是**绝对定位**的（按 `y` 摆），而 Word 那侧一格里的每一件各自成一段、
    **段前距又把行撑起来** —— 于是 Word 排出来的行**比画布的地板高**，高出来的那一截
    就把框的内容区顶穿、把下边框切掉。真机那一件：行地板 83px，Word 排成 105px。

    高出来的量**不是零散的**：它正是「格子里的件探出该行地板多少」——画布拿空件不当内容
    （空文字件不落 DOM），Word 却照样给它排一段。所以按这个量给，**多行表也各给各的**。

    ⚠️ 只认**格子的直接子件**（`cell['c']`）：更深处（格中格）不进去 —— 那一档画布自己也
    按格子摊平了，探不出来。探不出来 / 计划没给 `rowHpx` ⇒ 退回常量下限
    {@link _ROT_SLACK_PX}（盖住「表后那一段」自身的半宽）。
    """
    grid = el.get("grid")
    raw_h = el.get("rowHpx")
    if not isinstance(grid, list) or not isinstance(raw_h, list) or len(raw_h) != len(grid):
        return _ROT_SLACK_PX
    over = 0.0
    for r, row in enumerate(grid):
        if not isinstance(row, list) or r >= len(raw_h):
            continue
        floor = float(raw_h[r] or 0)
        deep = 0.0
        for cell in row:
            kids = cell.get("c") if isinstance(cell, dict) else None
            for kid in kids if isinstance(kids, list) else []:
                if isinstance(kid, dict):
                    deep = max(deep, float(kid.get("y") or 0) + float(kid.get("h") or 0))
        over += max(0.0, deep - floor)
    return max(_ROT_SLACK_PX, over)


def _dml_rot_box(
    el: dict, inner: str, vert: bool = False, gutter: bool = False, slack: float | None = None
) -> str:
    """**转过 / 竖排的那一件**：DrawingML 浮动文本框
    （`wp:anchor` ＋ `wps:wsp` ＋ `a:xfrm@rot`），里面装 `w:txbxContent`。

    `vert` ＝ 框里的字**竖排**（`wps:bodyPr@vert="eaVert"`，东亚竖排：字形立着、列从右往左
    —— 就是画布上那句 `writing-mode:vertical-rl; text-orientation:upright`）。
    🔴 **为什么竖排也得借这个框**（第一百一十五轮真机量出来的）：段落的
    `w:textDirection` **只有真 Word 认，WPS 一个字都不认**（同一份文件、同一把尺子：
    Word 里 8 个字 Δy=84pt 一路往下，WPS 里 Δx=84pt 照旧横着排）——
    而这台机器上 `.docx` 的裁判是 WPS（用户双击看到的就是它）。换成 `bodyPr@vert="eaVert"`
    之后**两台引擎都真竖**（Δy=84pt / Δx=0，Word 与 WPS 读数一致）。
    ⚠️ 于是框里那段 `w:p` **不再写 `w:textDirection`**：实测两台引擎在 `eaVert` 之下都不理它
    （带与不带读数逐位相同），留着只是死字节；两句话叠着说同一件事，哪天真被同时认下就是
    「转两次转回横排」。段落那一句**只剩格子里还在用**（`_text_el` 里那条分岔）。

    🔴 **为什么不是 VML**（第一百零八轮的坑，第一百零九轮量出来的）：
    第一百零八轮照 `fileops.py` 加水印那套写了 **VML**（`w:pict`/`v:shape`/`v:textbox`），
    验收时只读了 `Shape.Rotation`（对象模型**读得出 30.0**）就收工了 —— 而真导出的 PDF 里
    **一个字都没转**：真 Word 16.0 与 WPS 12.0 两台引擎量到同一件事，
    转过 90° 的文字墨迹还是 62.0×24.7pt（横的），**格里的表更惨 —— 整张塌成一条线**
    （71.7×80.7pt ＋ 一条游线）。换成 DrawingML 之后同一把尺子：文字 9.7×109.3pt、
    表格 68.0×170.7pt＝正好是「框体转 90°」的尺寸（两张裁图肉眼也对上了）。
    （WPS 自己用 COM 造一个「转过、里面装表」的文本框，落下来的 XML 是 `mc:AlternateContent`：
    `mc:Choice Requires="wps"` 走 DrawingML ＋ `mc:Fallback` 走 VML。我们**只写 DrawingML 那一支**
    —— 真 Word 与 WPS 都认，省掉一份「后路被谁先读到」的糊涂账。）

    四个要点：
    · **`a:xfrm@rot` 单位是 1/60000 度**（顺时针为正、绕**自己的中心**转）——
      VML 那个 `rotation` 认的是**度**，两套刻度差 60000 倍，别混；
    · **位置由 `wp:positionH/V relativeFrom="page"` ＋ `wp:posOffset` 说了算**（EMU），
      里面那句 `<a:off>` 一律 0（文本框自己的原点就在框体左上角）；
    · **`wps:` 内联在最里面那件上**（见 `_WPS_NS`）；
    · **框体的长宽用「没转过」的那一份**（`el.w`/`el.h`）：旋转只折「点」、几何一格不改 ——
      画布那边也是这么存的（口径见 `i-canvas-rotate.ts`）。
    ⚠️ **宿主那一段照旧带 `framePr`**（调用方负责）：本文件每一件都是「页锚定、不参与正文流」，
    这一件也不破例 —— 不带的话它会在正文里占掉一行，把后面的流式内容顶下去。

    🔴 **`gutter=True`：只给「表」用的两个余量**（第一百二十三轮，用户报
    「旋转后的表格导出 word 边框有丢失」；两个常量的注释见它们自己那处）。

    · **框比内容大一圈**：四沿 inset = `_ROT_GUTTER_PT`（表的边画在格线上、一半在外，
      内容区正好等于表宽时左/上边框必被裁），框高再多给 `slack`
      （表后那一段 + Word 把行排得比画布地板高的那一截 —— 由 {@link _rot_slack_of} 按这张表
      自己算；缺省 `None` ⇒ 退回下限 `_ROT_SLACK_PX`）；
    · 🔴 **内容区尺寸不变**：`cx = w + 2P` ⇒ 去掉左右 inset 仍是 `w`；
      `cy = h + Δ + 2P` ⇒ 去掉上下 inset 是 `h + Δ`（Δ = `slack`）。表仍然 `anchor="t"` 贴着内容顶，
      多出来的 Δ 在**表底下**、透明（框体本来就没填充没描边）。
    · 🔴 **位置必须反解**（这一段是整件事的关键）：`a:xfrm@rot` 绕**自己的中心**转 ⇒
      框一大，中心就从「件的中心」挪到「框的中心」，画面跟着飘。所以要把锚点反解回去，
      让**转完之后表的中心**仍落在 `(x + w/2, y + h/2)`（画布口径）。闭式：
        框内坐标：表心 `T = (P + w/2, P + h/2)`、框心 `C = (cx/2, cy/2)`
        转完表心落在 `M = C + R(θ)(T − C)` ⇒ `(X0, Y0) = (x + w/2, y + h/2) − M`
      （`R(θ)` 与 `a:xfrm@rot` 同一套刻度：**顺时针为正、绕自身中心**。）
      ⚠️ `θ = 0` 时它退化成 `(x − P, y − P)` —— 内容再往里走 P，正好回到 `(x, y)`。
      ⚠️ 缺省（`gutter=False`，文字那两档）走**老那一句** `(x, y)`，逐字节不变。
    """
    global _ROT_SHAPE_SEQ
    _ROT_SHAPE_SEQ += 1
    n = _ROT_SHAPE_SEQ
    ang = float(el.get("angle") or 0.0)
    w = _px_to_emu(max(1.0, el.get("w", 1)))
    h = _px_to_emu(max(1.0, el.get("h", 1)))
    # pt → px（×4/3）→ EMU；px → EMU 都走 `_px_to_emu` 那一套刻度（别混 twips）。
    p = _px_to_emu(_ROT_GUTTER_PT / 0.75) if gutter else 0
    d = _px_to_emu(slack if slack is not None else _ROT_SLACK_PX) if gutter else 0
    cx = w + 2 * p
    cy = h + d + 2 * p
    if gutter:
        th = math.radians(ang)
        tx, ty = p + w / 2.0, p + h / 2.0  # 表心（框内坐标）
        sx, sy = cx / 2.0, cy / 2.0  # 框心
        dx, dy = tx - sx, ty - sy
        mx = sx + dx * math.cos(th) - dy * math.sin(th)
        my = sy + dx * math.sin(th) + dy * math.cos(th)
        ox = int(round(_px_to_emu(el.get("x", 0)) + w / 2.0 - mx))
        oy = int(round(_px_to_emu(el.get("y", 0)) + h / 2.0 - my))
    else:
        ox = _px_to_emu(el.get("x", 0))
        oy = _px_to_emu(el.get("y", 0))
    return (
        '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0"'
        ' relativeHeight="%d" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">'
        '<wp:simplePos x="0" y="0"/>'
        '<wp:positionH relativeFrom="page"><wp:posOffset>%d</wp:posOffset></wp:positionH>'
        '<wp:positionV relativeFrom="page"><wp:posOffset>%d</wp:posOffset></wp:positionV>'
        '<wp:extent cx="%d" cy="%d"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>'
        '<wp:docPr id="%d" name="SPRot%d"/><wp:cNvGraphicFramePr/>'
        '<a:graphic><a:graphicData uri="%s">'
        '<wps:wsp xmlns:wps="%s"><wps:cNvSpPr txBox="1"/>'
        '<wps:spPr><a:xfrm rot="%d"><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln><a:noFill/></a:ln></wps:spPr>'
        '<wps:txbx><w:txbxContent>%s</w:txbxContent></wps:txbx>'
        '<wps:bodyPr rot="0" vert="%s" wrap="square" lIns="%d" tIns="%d" rIns="%d" bIns="%d"'
        ' anchor="t" anchorCtr="0"><a:noAutofit/></wps:bodyPr>'
        '</wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
        % (
            251659264 + n,
            ox,
            oy,
            cx,
            cy,
            n,
            n,
            _WPS_NS,
            _WPS_NS,
            int(round(ang * 60000.0)),
            cx,
            cy,
            inner,
            "eaVert" if vert else "horz",
            p,
            p,
            p,
            p,
        )
    )


def _box_text_box(el: dict, body: str, align: str, line_px: float, mark: str, ang: float, vert: bool) -> str:
    """**转过 / 竖排 / 连通的那一件文字**：`w:framePr` 装不下这三档 ⇒ 整段塞进 DrawingML 浮动文本框。

    · 角度从 `el["angle"]` 取（`ang` 这一位是调用方 `_text_el` 已经算过的同一个值，
      签名留着不动，免得动那条缝）；`vert` 走 `wps:bodyPr@vert="eaVert"`（见 `_dml_rot_box`）。
    · 里面那一段**去掉 `framePr`**（位置改由 anchor 说了算；两个绝对定位同时挂着会打架）；
    · ⚠️ **垂直对齐（中 / 底）照旧靠 `y`/`h`**（调用方已经算好塞在 `el` 里），
      这里不另立规矩 —— 换一条算法的话画布与导出件会分家。
    · ⚠️ **两样一起用**（竖排 ＋ 转角）时，次序与画布一致：**先把字排竖、再让框体转**
      （画布那边也是这么落的：`writing-mode` 挂在内壳上、`transform` 挂在外壳上）。
    """
    assert ang or vert or el.get("chained"), "转过 / 竖排 / 连通的那一件才会走到这里"
    # 制表位在浮动框里同样有效（题号列那类 `\t` 也会被转过/竖排的件用到）；
    # 没设制表位时 `_tabs_ppr` 返回空串 ⇒ 老那一段逐字节不变。
    px = _DEFAULT_PX
    inner = _para(
        "",
        body,
        align,
        line_px=line_px,
        rpr=mark,
        tabs=_tabs_ppr(float(el.get("tabSize") or 0.0), px, str(el.get("tabLeader") or ""), el.get("tabStops")),
    )
    return _box_host(_dml_rot_box(el, inner, vert))


def _fill_el(el: dict) -> str:
    """填空：横线用下划线字符拼（**不画边框** —— 一排边框在 Word 里会被当成段落边框，
    跟着段落跑，位置反而更飘）。三种样式都与画布上一致。"""
    span = float(el.get("span") or 96)
    n = max(2, int(round(span / 12.0)))  # 每个全角下划线约 12px（14px 字号下实测）
    style = el.get("style") or "underline"
    leader = el.get("leader") or "solid"
    line = {"dot": "·", "dash": "‐"}.get(leader)
    if style == "paren":
        body = "（%s）" % ((line or "＿") * n)
    elif style == "blank":
        body = "［%s］" % ((line or "　") * n)
    else:
        body = (line or "＿") * n
    return _para(_frame_ppr(el), _run(body, _DEFAULT_PX))


def _choice_el(el: dict) -> str:
    """选项组：横排 `A.（ ） B.（ ）`、竖排每项一段"""
    items = el.get("items") or []
    br = ("[", "]") if (el.get("bracket") == "square") else ("（", "）")
    px = _DEFAULT_PX
    if (el.get("layout") or "row") == "column":
        body = "\n".join("%s. %s%s%s" % (it.get("key", ""), br[0], it.get("text", ""), br[1]) for it in items)
        return _para(_frame_ppr(el), _run(body, px))
    row = "   ".join("%s. %s%s%s" % (it.get("key", ""), br[0], it.get("text", ""), br[1]) for it in items)
    return _para(_frame_ppr(el), _run(row, px))


def _rule_el(el: dict) -> str:
    """线条：**横线**用段落下边框（`w:pBdr/w:bottom`），竖线退化成「一列竖排的短横」——
    Word 里没有「一条竖线段」这种东西，硬画要用 drawing（这一版不做）。"""
    weight = int(el.get("weight") or 1)
    style = "dashed" if el.get("dashed") else "single"
    vertical = float(el.get("h", 0)) > float(el.get("w", 0))
    if vertical:
        # 竖线：一行一个「｜」，靠 framePr 的高度自然拉成一列
        return _para(_frame_ppr(el), _run("\n".join("｜" for _ in range(max(1, int(float(el.get("h", 0)) / 16.0)))), _DEFAULT_PX))
    color = (el.get("color") or "#333333").lstrip("#")
    bdr = (
        "<w:pBdr><w:bottom w:val=\"%s\" w:sz=\"%d\" w:space=\"0\" w:color=\"%s\"/></w:pBdr>"
        % (style, max(2, min(96, weight * _BORDER_UNIT)), color)
    )
    return _para(_frame_ppr(el), _run(" ", _DEFAULT_PX), bdr=bdr)


def _binding_el(el: dict) -> str:
    """装订栏：**竖排的字** + **密封线** + **剪刀位**（一字一行 —— Word 的竖排要用
    `w:textDirection`，那在部分阅读器里不认；一字一行是稳的，读起来也正是竖排那个意思）。

    三样各占一个 framePr 段：
    · 字：整条框，竖向居中；
    · 线：**贴在框的右边缘**上的一列窄框（HTML 那边就是 `border-right`，位置得对得上），
      虚线的字形是 `┆`（U+2506，三段虚线竖线）—— 用 `｜` 就成了实线；
    · 剪刀：骑在线那一列的**两端**（`✂` 占一行的位置，正好就是「两端」）。

    ⚠️ 段落下边框（`w:pBdr`）**不能拿来画这条线**：它画在**页面版心**的边上，不是框架的边上 ——
    症状是那条虚线跑到纸的另一头去，而 Word 里看着「就是有根线」。
    """
    text = re.sub(r"\s+", "", str(el.get("text") or ""))
    out = _para(_frame_ppr(el), _run("\n".join(text), 12.0))
    if el.get("dashed") or el.get("scissors"):
        n = max(2, int(float(el.get("h", 0)) / 16.0))
        # 只留剪刀时中间那列留空（用全角空格占位，行距与有线时一致）
        col = ["┆" if el.get("dashed") else "　"] * n
        if el.get("scissors"):
            col[0] = "✂"
            col[-1] = "✂"
        line = dict(el, x=float(el.get("x", 0)) + max(0.0, float(el.get("w", 40)) - 8), w=8)
        out += _para(_frame_ppr(line), _run("\n".join(col), 10.0))
    return out


# ---- 形状：DrawingML 预置几何（第一百二十八轮整族重做） -------------------------
#
# 用户口径 2026-10-13：「添加形状类别的组件：像 word 那样的基础形状，右侧要配置
# 不同参数样式」。这一半与画布那半（`lib/i-canvas-shape.ts` 的 `shapeSvgBody`）
# **共用同一份数字**：
#   · 变体 → 预置名：**客户端算好带在计划里**（计划里的 `preset`，唯一那张映射表在
#     `shapePresetOf`；星形按角数拼成 `star4…star8` 也在那边）；
#   · 调节值 → `a:avLst`：同样由客户端算好（计划里的 `adj`，见 `shapeAdjOf`）。
# ⇒ 这里**不维护第二张变体表、也从不算第二遍圆角 / 尾巴**：「两边各算一次」必然走样，
#   而走样的症状（圆角差一点、尾巴指错一格）没人会当成 bug 报上来。
#
# 🔴 **为什么整族从「表格边框」换成 DrawingML**：老那一版把形状落成**一个 1×1 的表格**
#   （单元格边框 = 一个方框），只画得出「矩形 + 虚实」，圆角 / 椭圆 / 三角 / 星形 /
#   块箭头 / 标注 / 流程**全都没有**。而 Word 自带这一整套几何（`a:prstGeom`），名字与
#   它纸面上「插入 → 形状」那一套是同一份 —— 交给它自己画，比我们拿边框拼准。
#   ⚠️ 定位与旋转**复用 `_dml_rot_box` 已经验过的那一套**（`wp:anchor` 页锚定 ＋
#   `a:xfrm@rot`，单位 **1/60000 度**）：形状第一百二十八轮起也在 `ROTATABLE_KINDS` 里，
#   转过的那一件走的就是同一个属性。
#
# ⚠️ **框里那行字不跟着填充走、也不掉不透明度**（`a:alpha` 只挂在填充 / 描边上）——
#   与画布那条口径逐字一致（见 `shapePaintHtml` 的头）。
#
# ⚠️ 两条**画布是预览、Word 是正品**的已知近似（画布那半的文件头也写了这两条）：
#   · 星形的内半径按正多角星那个比值算，Word 的 `star6`/`star8` 略有不同（`star5` 一致）；
#   · 标注尾巴的根部宽窄由 `adj1`/`adj2` 反推，**指向与位置一致**，宽窄可能差几个像素。

# 箭头大小：画布给的是**百分比**（50–300，缺省 100），而 OOXML 只认 sm / med / lg 三档
# ⇒ 这里切两刀（不是换算）。60% 以下算小、150% 以内算中、再大算大。
_SHAPE_ARROW_STEPS = ((75, "sm"), (150, "med"))


def _shape_arrow_attr(pct: float) -> str:
    """箭头大小的百分比 → `w`/`len` 那一档（`sm` / `med` / `lg`）。"""
    for limit, name in _SHAPE_ARROW_STEPS:
        if pct < limit:
            return name
    return "lg"


def _shape_av_lst(adj) -> str:
    """计划里的 `adj` → `a:avLst`（`<a:gd name="adj" fmla="val 17000"/>`…）。

    两个名字（圆角矩形的 `adj`、标注尾巴的 `adj1`/`adj2`）与那几个数值**都由客户端算好**
    （见 `shapeAdjOf`）—— 这里只做两道防线：
    · **名字剔成字母数字**：它要写进 XML 的属性名，带个引号或尖括号就是一份坏文档；
    · **数值取整并夹住**：标注尾巴拖得长时 `adj` 会**超出 0–100000**（那是合法的，
      `ST_AdjustmentVal` 是有符号整数），夹一下免得拼出 `val nan` 这种读都读不出来的东西。
    ⚠️ **键序照客户端给的顺序**（`adj1` 在前、`adj2` 在后）：那两个调节值在 Word 里
    一个是横向、一个是纵向，**对调之后标注的尾巴会指到镜像那一格去**。
    ⚠️ 没给调节值 ⇒ `<a:avLst/>`（空表 = 全用预置几何自带的缺省，比如星形的内半径）。
    """
    if not adj:
        return "<a:avLst/>"
    gds = []
    for name, v in adj.items():  # dict 保序（Python 3.7+）
        nm = re.sub(r"[^A-Za-z0-9]", "", str(name))[:32]
        if not nm:
            continue
        try:
            n = int(round(float(v)))
        except (TypeError, ValueError):
            continue
        n = max(-1000000, min(1000000, n))
        gds.append('<a:gd name="%s" fmla="val %d"/>' % (nm, n))
    return "<a:avLst>%s</a:avLst>" % "".join(gds) if gds else "<a:avLst/>"


def _shape_srgb(hexc, alpha: float) -> str:
    """`#rrggbb` → `a:srgbClr`。`alpha` < 1 时挂一个 `a:alpha`
    （单位是**千分之一百分**：85% = `85000`）。

    ⚠️ 认不出的颜色一律退回深灰 `333333`（与画布那句 `el.color ?? '#333333'` 同一个缺省）——
    宁可画成深灰，也不要拼出一个 Word 读不懂的颜色值（它会说文档损坏）。
    """
    c = str(hexc or "").lstrip("#")
    if not re.fullmatch(r"[0-9a-fA-F]{6}", c):
        c = "333333"
    c = c.upper()
    if 0.0 <= alpha < 1.0:
        return '<a:srgbClr val="%s"><a:alpha val="%d"/></a:srgbClr>' % (
            c,
            max(1000, int(round(alpha * 100000))),
        )
    return '<a:srgbClr val="%s"/>' % c


def _dml_shape_box(el: dict) -> str:
    """**一个形状**：DrawingML 浮动件（`wp:anchor` ＋ `wps:wsp` ＋ `a:prstGeom`）。

    几何全交给预置名（计划里的 `preset`），这里只拼「画成什么样」的那几位：
    · **填充** `a:solidFill` / `a:noFill`（计划没带 `fill` 就是无填充 —— 线条族面板上
      压根没有那一格，也就带不出来；真给了填充，Word 自己也不会画在连接符上：它没有内部）；
    · **描边** `a:ln`：粗细（px → EMU，走 `_px_to_emu` 那一套刻度 = 1px 0.75pt）、
      线型（虚线 `a:prstDash val="dash"` / 点线 `sysDot`；**双线**是 `a:ln@cmpd="dbl"`；
      **无**就是 `a:ln` 里一句 `a:noFill`）、箭头两端（`a:headEnd` / `a:tailEnd`，
      只有线条族有 —— 由计划带不带这两个布尔说了算）；
    · **调节值** `a:avLst`（见 {@link _shape_av_lst}）；
    · **转角** `a:xfrm@rot`（**1/60000 度**、绕自身中心 —— 与画布那句 `transform:rotate`
      是同一件事，只是刻度不同）；
    · **框里那行字** `wps:txbx`：字号 / 字色 / 对齐；垂直居中、四沿内缩与画布那句
      `padding:4px 6px` 是**同一个数**（那边是 CSS 的 px，这边换成 EMU）。
    ⚠️ **`<wps:cNvSpPr/>` 上不写 `txBox="1"`**：那是「文本框」的记号（`_dml_rot_box` 用
    的就是它），而这一件是**自选图形** —— Word 自己落下来的形状也是这么写的。
    ⚠️ **框体的长宽用「没转过」的那一份**（`el.w` / `el.h`）：旋转只折「点」、几何一格不改，
    与 `_dml_rot_box` / `i-canvas-rotate.ts` 同一条口径。
    ⚠️ 宿主那一段由调用方给 —— 本文件每一件都是「页锚定、不参与正文流」。
    """
    global _ROT_SHAPE_SEQ
    _ROT_SHAPE_SEQ += 1
    n = _ROT_SHAPE_SEQ
    # 预置名要写进属性值：**先剔成字母数字**（写进去的是 XML 属性值，带个引号或尖括号
    # 就是一份坏文档）。`star5` / `wedgeRectCallout` / `flowChartProcess` 全在这个集合里。
    # 🔴 **只做「没给 ⇒ `rect`」，不做「认不出的 ⇒ `rect`」**：这一位要判就得在 Python 这边
    #    再养一份「哪个名字合法」的表，而它只会在**加新形状时忘了同步**这一点上出错 ——
    #    那是对着真用户的功能出错。反过来说，这一位**只有我们的客户端会填**
    #    （`elOf` 那里算好才发，`shapePresetOf` 是唯一那张映射表 ⇒ 只会是目录里那 24 个映射
    #    出来的名字），所以「认不出的名字」在真机上到不了这里。
    #    ⚠️ **不拿 `variant` 顶上**：它俩 24 个里虽然 21 个逐字相同，但那 3 处例外
    #    （`round`→`roundRect`、`star`→`star<角数>`、线条族→`line`）正是最容易混进来的那几个。
    preset = re.sub(r"[^A-Za-z0-9]", "", str(el.get("preset") or "")) or "rect"
    ang = float(el.get("angle") or 0.0)
    w = _px_to_emu(max(1.0, el.get("w", 1)))
    h = _px_to_emu(max(1.0, el.get("h", 1)))
    weight = max(1.0, float(el.get("weight") or 1))
    op = float(el.get("opacity")) if el.get("opacity") is not None else 1.0

    fill = str(el.get("fill") or "").lstrip("#")
    fill_xml = (
        "<a:solidFill>%s</a:solidFill>" % _shape_srgb(fill, op)
        if re.fullmatch(r"[0-9a-fA-F]{6}", fill)
        else "<a:noFill/>"
    )

    style = str(el.get("lineStyle") or "solid")
    if style == "none":
        # 「无边框」的矩形就是「一块能写字的区域」（语文卷那种「在框里作答」的框）——
        # 描边整条不画，但填充与框里的字照旧。
        ln = "<a:ln><a:noFill/></a:ln>"
    else:
        # `a:ln` 里的次序是 schema 定死的：fill → prstDash → headEnd → tailEnd（`cmpd` 是属性）
        dash = {"dash": "dash", "dot": "sysDot"}.get(style, "")
        ends = ""
        if el.get("tailEnd") or el.get("head"):
            hw = _shape_arrow_attr(float(el.get("arrowSize") or 100))
            if el.get("head"):
                ends += '<a:headEnd type="triangle" w="%s" len="%s"/>' % (hw, hw)
            if el.get("tailEnd"):
                ends += '<a:tailEnd type="triangle" w="%s" len="%s"/>' % (hw, hw)
        ln = '<a:ln w="%d"%s><a:solidFill>%s</a:solidFill>%s%s</a:ln>' % (
            _px_to_emu(weight),
            ' cmpd="dbl"' if style == "double" else "",
            _shape_srgb(el.get("color"), op),
            '<a:prstDash val="%s"/>' % dash if dash else "",
            ends,
        )

    text = str(el.get("text") or "")
    txbx = ""
    if text:
        px = float(el.get("textSize") or _DEFAULT_PX)
        align = _JC.get(str(el.get("textAlign") or "center"), "center")
        # 框里的字走 `_rich_run`（富文本那一条）—— 它是本文件唯一支持「字号 + 颜色」的那条 run，
        # 而形状里的字正需要这两样；`w:rPr` 里各项的次序由它自己按 schema 排好。
        inner = _para(
            "",
            _rich_run({"text": text}, px, _CANVAS_FONT, str(el.get("textColor") or ""), 0.0, _CANVAS_FONT_EA),
            align,
        )
        txbx = "<wps:txbx><w:txbxContent>%s</w:txbxContent></wps:txbx>" % inner

    body = (
        '<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="%d" tIns="%d" rIns="%d" bIns="%d"'
        ' anchor="ctr" anchorCtr="0"><a:noAutofit/></wps:bodyPr>'
        % (_px_to_emu(6), _px_to_emu(4), _px_to_emu(6), _px_to_emu(4))
    )
    return (
        '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0"'
        ' relativeHeight="%d" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">'
        '<wp:simplePos x="0" y="0"/>'
        '<wp:positionH relativeFrom="page"><wp:posOffset>%d</wp:posOffset></wp:positionH>'
        '<wp:positionV relativeFrom="page"><wp:posOffset>%d</wp:posOffset></wp:positionV>'
        '<wp:extent cx="%d" cy="%d"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>'
        '<wp:docPr id="%d" name="SPShape%d"/><wp:cNvGraphicFramePr/>'
        '<a:graphic><a:graphicData uri="%s">'
        '<wps:wsp xmlns:wps="%s"><wps:cNvSpPr/>'
        '<wps:spPr><a:xfrm rot="%d"><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm>'
        '<a:prstGeom prst="%s">%s</a:prstGeom>%s%s</wps:spPr>%s%s'
        '</wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>'
        % (
            251659264 + n,
            _px_to_emu(el.get("x", 0)),
            _px_to_emu(el.get("y", 0)),
            w,
            h,
            n,
            n,
            _WPS_NS,
            _WPS_NS,
            int(round(ang * 60000.0)),
            w,
            h,
            preset,
            _shape_av_lst(el.get("adj")),
            fill_xml,
            ln,
            txbx,
            body,
        )
    )


def _shape_el(el: dict) -> str:
    """形状 → {@link _dml_shape_box}（**页锚定**的浮动件，宿主那一段由 `_box_host` 给）。

    ⚠️ 老那一版返回的是 `<w:tbl>`（1×1 的表格 + 单元格边框），只画得出方框；
    这一版与文字 / 表格那两档走同一条路（`_box_host` ＋ `<w:drawing>`）——
    于是**转角**（`a:xfrm@rot`）与**页锚定**这两件都是现成的，不必再发明一套。
    """
    return _box_host(_dml_shape_box(el))


def _pagenum_el(el: dict) -> str:
    """页码：Word 的 **PAGE / NUMPAGES 域**，不是写死的数字 —— 页一增一减它自己跟着走。"""
    fmt = str(el.get("format") or "n-of-m")

    def fld(instr: str) -> str:
        # `w:fldSimple` 里的占位文字是**域没算出来时的显示**（Word 打开即重算）
        return '<w:fldSimple w:instr=" %s "><w:r><w:t>1</w:t></w:r></w:fldSimple>' % instr

    if fmt == "n":
        body = fld("PAGE")
    elif fmt == "dash":
        body = _run("- ", _DEFAULT_PX) + fld("PAGE") + _run(" -", _DEFAULT_PX)
    else:
        body = (_run("第 ", _DEFAULT_PX) + fld("PAGE") + _run(" 页 / 共 ", _DEFAULT_PX)
                + fld("NUMPAGES") + _run(" 页", _DEFAULT_PX))
    return _para(_frame_ppr(el), body, _JC.get(str(el.get("align") or "center"), "center"))


def _watermark_el(el: dict) -> str:
    """水印：大号**浅灰**字。

    ⚠️ **不斜**：让文字倾斜得走 drawing（与形状那条同一条边界）—— 与画布上那个斜排
    不是一回事。这一条要在界面上说清楚（提示随件走，不是随画布走）。
    """
    size = max(8.0, float(el.get("size") or 48))
    txt = escape(str(el.get("text") or ""))
    run = ('<w:r><w:rPr><w:sz w:val="%d"/><w:color w:val="BFBFBF"/><w:b/></w:rPr>'
           '<w:t xml:space="preserve">%s</w:t></w:r>' % (_sz_halfpoints(size), txt))
    return _para(_frame_ppr(el), run, "center")


def _formula_el(el: dict) -> str:
    """公式：**Word 原生公式对象**（OMML，双击进去能编辑）。

    LaTeX → OMML 那一套在 `latex_omml.py`（为什么得自己写着在那个文件头）。
    ⚠️ 它**永不抛错**：排不出来就退回原样的文字 —— 一条公式不该让整份文档失败。
    有编号时用「居中制表位 + 右制表位」把公式和编号摆在同一条行上（Word 的行间公式编号）。
    """
    from office_service import latex_omml

    math = latex_omml.to_omml(str(el.get("tex") or ""))
    if not math:
        return _para(_frame_ppr(el), _run("", _DEFAULT_PX))
    num = str(el.get("number") or "").strip()
    if num:
        if not (num.startswith("(") or num.startswith("（")):
            num = "(%s)" % num
        width = max(1, int(round(float(el.get("w") or 400) * 15.0)))
        tabs = '<w:tabs><w:tab w:val="center" w:pos="%d"/><w:tab w:val="right" w:pos="%d"/></w:tabs>' % (
            width // 2,
            width,
        )
        body = '<w:r><w:tab/></w:r>' + math + '<w:r><w:tab/><w:t xml:space="preserve">%s</w:t></w:r>' % escape(num)
        return _para(_frame_ppr(el), body, "left", tabs=tabs)
    # 公式**直接放进 w:p**（不套 w:r）：`m:oMath` 是段落的同级内容，套了 Word 认不出来
    return _para(_frame_ppr(el), math)


# **四边全零的内边距**：给「按坐标落的格子」那些表用（见 `_cell_body_at` 那一段）。
_ZERO_PAD = {"t": 0, "r": 0, "b": 0, "l": 0}

# 表格边框：模型里一条线的三个字段（`style` / `width` / `color`，见 `i-canvas-table.ts`）。
#   缺省 = 1px 实线 `#333` —— 与画布、与从前那条硬编码**画出来一样**。
_LINE_DEFAULT = {"style": "solid", "width": 1.0, "color": "#333333"}
# 线型：模型里的词 → OOXML 的 `w:val`（`solid` 那种在 OOXML 里叫 `single`）。
_LINE_VAL = {"solid": "single", "dashed": "dashed", "dotted": "dotted", "double": "double"}
# 「这一条边**明说不画**」的记号 —— 与「计划里没给这一档」**不是一回事**（见 `_tbl_borders`）。
_LINE_NIL = {"style": "none"}


def _line_bdr(line) -> str:
    """一条边框线 → `<w:xx …/>` 里的**属性串**（不含标签名）。

    ⚠️ `w:sz` 是**八分之一磅**：px @96dpi → pt(×0.75) → ×8 ≈ **px × 6**（`_BORDER_UNIT`）。
    🔴 **夹到至少 2**：`w:sz="0"` 在 Word 里是**不画** —— 用户设个 0.1px 的线不该整条消失。
    ⚠️ 判「不画」= `style == 'none'` 或 宽 <= 0，**与画布同一条规矩**（`lineCss`）——
       另写一套的话症状是「屏幕上没线、导出件里却有线」，两边都不报错。
    """
    src = line if isinstance(line, dict) else {}
    style = str(src.get("style") or _LINE_DEFAULT["style"])
    try:
        width = float(src.get("width")) if src.get("width") is not None else _LINE_DEFAULT["width"]
    except (TypeError, ValueError):
        width = _LINE_DEFAULT["width"]
    color = str(src.get("color") or _LINE_DEFAULT["color"]).lstrip("#")
    if style == "none" or width <= 0:
        return 'w:val="nil"'
    return 'w:val="%s" w:sz="%d" w:color="%s"' % (
        _LINE_VAL.get(style, "single"),
        max(2, int(round(width * _BORDER_UNIT))),
        color,
    )


def _tbl_borders(el: dict) -> str:
    """整张表的 `<w:tblBorders>`：`top/left/bottom/right` 用**外框**、`insideH/insideV` 用**内线**。

    🔴 **「没有 `border` 这个键」与「`border` 是空的」是两件事** —— 判据是 `in`，**不是真值**
    （空字典也是假值，拿真值判会把两条路合成一条）：

    · **没有这个键** = **老客户端**（2026-10-10 那一版）给的计划 ⇒ 整张表落到缺省线
      （= 1px 实线 `#333`，与那时画布上 `CANVAS_EL_CSS` 那条完全一样）；
    · **有这个键但缺 `outer`/`inner`** = 新客户端**明说这一档不画**（`w:val="nil"`）。
      ⚠️ 少了这一条，用户把边框设成「无」之后导出件里**反而长回一圈线**，而两边都不报错。

    ⚠️ **逐格那一份只在真的与表级不一样时才写**（`_tc_borders` / 客户端的 `cellBorderOverrideOf`）：
    `w:tblBorders` 已经把内外都说了，而逐格那一份会**盖过**它 —— 无脑逐格写一发，
    整表那套线会被逐格那条 `single` 当场盖回来。
    """
    if "border" not in el:
        outer = inner = None  # 老计划：走 `_line_bdr` 的缺省那条路
    else:
        b = el.get("border") if isinstance(el.get("border"), dict) else {}
        outer = b.get("outer", _LINE_NIL)
        inner = b.get("inner", _LINE_NIL)
    parts = ["<w:%s %s/>" % (s, _line_bdr(outer)) for s in ("top", "left", "bottom", "right")]
    parts += ["<w:%s %s/>" % (s, _line_bdr(inner)) for s in ("insideH", "insideV")]
    return "<w:tblBorders>%s</w:tblBorders>" % "".join(parts)


def _mar(tag: str, pad) -> str:
    """四边内边距 ⇒ `<w:tcMar>`（逐格）或 `<w:tblCellMar>`（整表缺省那一份）。
    次序照 schema：`top → left → bottom → right`。

    ⚠️ **没给就不写**：Word 自己的缺省（左右 0.19cm、上下 0）与画布的 `pad` 不是一回事，
    但「没给这个键」的老计划本来就该保持原样（逐字节不变）—— 新客户端**恒给**（`i-canvas-docx.ts`）。
    ⚠️ 单位 twips，与 `w:tcW` 同一套（`_px_to_twips` 是全文件唯一那处换算）。
    """
    if not isinstance(pad, dict):
        return ""
    inner = "".join(
        '<w:%s w:w="%d" w:type="dxa"/>' % (t, _px_to_twips(max(0.0, float(pad.get(k) or 0))))
        for t, k in (("top", "t"), ("left", "l"), ("bottom", "b"), ("right", "r"))
    )
    return "<w:%s>%s</w:%s>" % (tag, inner, tag)


def _shd(fill) -> str:
    """底纹（`cell.fill`，`#rrggbb`）⇒ `w:shd`。

    ⚠️ **白名单只认 6 位十六进制**：`rgba(...)` / 颜色名写进 OOXML 里 Word 判文件坏，
    不写只是没底纹 —— 所以宁可这条悄悄不画（渲染那一层也是同一条白名单，见 `cssPaint`）。
    """
    c = str(fill or "").lstrip("#")
    return '<w:shd w:val="clear" w:color="auto" w:fill="%s"/>' % c if re.fullmatch(r"[0-9a-fA-F]{6}", c) else ""


def _tc_borders(cell: dict) -> str:
    """**这一格自己的** `<w:tcBorders>`（只在真的与表级不一样时才调它 —— 见 `_table_el`）。

    · `border` 四条边给的是**算好的最终值**（客户端 `cellBorderOverrideOf` 逐边问过 `edgeLineOf`）：
      `None` = 这条边**明说不画**（`w:val="nil"`）—— 只写「有线的」那几条的话，这一格自己
      写死的 `none` 就当不上话、表级那条线会从缝里漏出来；
    · **斜线表头** `diag` 也住在这里（`w:tl2br` / `w:tr2bl`）—— OOXML 里画得出对角线的**唯一**地方
      （画布那边走 CSS 渐变，两条路都落得下去）。
    ⚠️ 次序照 schema：`top → left → bottom → right → tl2br → tr2bl`。
    """
    out = ""
    b = cell.get("border")
    if isinstance(b, dict):
        for s in ("top", "left", "bottom", "right"):
            one = b.get(s)
            # 🔴 四条边**全给**（客户端 `cellBorderOverrideOf` 的规矩）：值是 `None` = 这条边
            #    **明说不画** ⇒ `w:val="nil"`。照 `_line_bdr` 的缺省那条路走的话，这一格自己
            #    写死的「不画」会**变成一条 1px 实线**，而表级那条 `nil` 也被它盖掉 ——
            #    用户把某一格的边设成「无」之后导出件里反而多出一条线，两边都不报错。
            out += "<w:%s %s/>" % (s, _line_bdr(_LINE_NIL if one is None else one))
    diag = cell.get("diag")
    if diag in ("tlbr", "both", "trbl"):
        # 颜色跟着**这一格生效的那条线**走（客户端算好的 `diagColor`，与画布 `diagHtml` 同一份判据）
        color = str(cell.get("diagColor") or "#333333").lstrip("#")
        if not re.fullmatch(r"[0-9a-fA-F]{6}", color):
            color = "333333"
        if diag in ("tlbr", "both"):
            out += _bd("tl2br", "single", _BORDER_UNIT, color)
        if diag in ("trbl", "both"):
            out += _bd("tr2bl", "single", _BORDER_UNIT, color)
    return "<w:tcBorders>%s</w:tcBorders>" % out if out else ""


def _render_el(el: dict, media: list, in_cell: bool = False) -> str:
    """**一件元素 → 它那一串 OOXML**（顶层件与**格里的件**共用这一个出口）。

    ⚠️ 一张表**整件**走这里（`kind:'table'` ⇒ `_table_el`）—— 客户端的 `elOf` 就是这么发的
    （用户口径 2026-10-11「导出成真 Word 表」）。
    ⚠️ 认不出来的 `kind` 落到 `_text_el`（与从前一模一样）：宁可少画一件，
    也不要让整份导出因为一个新元素而失败。

    `in_cell` ＝「这一件住在 `w:tc` 里」（只有 `_cell_body` / `_cell_body_at` 两处传 True）：
    格子里的件**没有可靠的浮框锚定**（见 `_cell_body` 那段），所以**竖排**在格子里只能退回
    段落那一句（`_text_el` 里分岔）。其余各种件不看这一位 —— 但它必须**一路传下去**：
    漏传的症状是「格里的竖排件在页面上飘出格子」（浮框按纸面锚定），而文档能开、不报错。
    """
    kind = el.get("kind") or "text"
    # 🔴 **占位件什么都不出**（2026-10-16）：它不画任何东西，与画布、TS 计划一致。
    #    ⚠️ 少了这一句它会被下面那条 `kind not in _BUILDERS` **静默回落成一段文字** ✗ ——
    #       Word 里凭空多一个空段落，而这正是这条链最容易漏的那一类（见
    #       `canvas-add-element-touchpoints`：第 5 处漏了两边都不报错）。
    #    返回空串而不是 None：调用方把返回值当 XML 片段拼（`None` 会在拼接处炸）。
    if kind == "spacer":
        return ""
    if kind == "image":
        return _image_el(el, media)
    if kind == "table":
        return _table_el(el, media)
    if kind == "text" or kind not in _BUILDERS:
        return _text_el(el, in_cell=in_cell)
    return _BUILDERS[kind](el)


# 绝对定位那两个标签（段落级 `w:framePr` / 表格级 `w:tblpPr`）—— **进了格子一概摘掉**，见 `_cell_body`。
_ABS_RE = re.compile(r"<w:(?:framePr|tblpPr)\b[^>]*/>")

# 🔴 **一格 / 一行里有没有真内容**（只用来决定行高 `exact` / `atLeast`）：
# 空段落也长成 `<w:t xml:space="preserve"></w:t>` 那样 —— 只判「有没有 `<w:t>`」会把空行
# 当成有内容。文字要有**非空白字符**；公式（`m:oMath`）、图（`w:drawing`）、嵌套表（`w:tbl`）
# 都算内容（它们真的会把行撑高）。
_CELL_CONTENT_RE = re.compile(r"<w:t(?:\s[^>]*)?>[^<]*\S[^<]*</w:t>|<m:oMath|<w:drawing|<w:tbl[\s>]")


def _cell_body(items: list, media: list) -> str:
    """**格里的件** → `w:tc` 里的块级内容（一串 `w:p` / 嵌套 `w:tbl`）。

    🔴 **绝对定位一概摘掉**：格子里没有「把这一件钉在纸面某处」这回事 —— 留着 `w:framePr`
    要么被 Word 当成页面锚定（件跑出格子、飘到纸的另一头），要么直接判文件坏；
    而 `w:tblpPr`（浮动表定位）在**嵌套表**上**根本不允许**，它只能给最外层那张。
    ⚠️ 摘掉的是**定位**、不是内容：`w:framePr` 只带 `w/h/x/y/anchor/wrap`，一个字的正文都不在里面。

    🔴 所以格里的件走的**就是顶层那一个 `_render_el`** —— 另写一份「格子版」渲染器的话，
    行内格式 / 公式 / 图片 / 嵌套表这几条路会立刻分家（格里的加粗没了、格里成了公式源码），
    而两边都不报错。
    """
    out = []
    for it in items or []:
        if not isinstance(it, dict):
            continue
        one = _ABS_RE.sub("", _render_el(it, media, in_cell=True))
        if one:
            out.append(one)
    xml = "".join(out)
    if not xml:
        return "<w:p/>"
    # 🔴 `w:tc` 里**必须有 `w:p`**（见 `_table_el` 那条）：末尾那一块是嵌套表时补一个空段 ——
    #    补的代价是一个字节，不补的代价是 Word/WPS 把整格当空的（2026-10-09 用户报过这一条）。
    if xml.rstrip().endswith("</w:tbl>"):
        xml += "<w:p/>"
    return xml


# ---- 格内定位：格里的件**按坐标落**，不是按顺序往下流 ------------------------------------
#
# 🔴 画布上格里的件是**绝对定位**的（`i-canvas-html.ts` 的 `tableLayoutHtml`：每个件一个
#    `position:absolute` 的 div，坐标就是计划里那对 `x`/`y`）；而 Word 的 `w:tc` 里只有
#    **块级流**。从前把定位整个摘掉、按数组顺序一段段往下堆 ⇒ 格里件一多就全错位
#    （用户口径 2026-10-11「表格导出还是不正确」：四张图各住一格，图下的字母标签全串到
#    别的图上去了）。修法：把坐标翻译成流的两个量 —— 往下让 `w:spacing/@w:before`、
#    往右让 `w:ind/@w:left`（计划里那两个坐标的口径就是「画布画在哪儿」，见客户端
#    `cellBlockListOf`）。
# 🔴 **这是近似**：流只有「先来后到」这一维 —— 两个件 `y` 一样时只能一上一下
#    （画布上它们是并排的）。凑不出来的只有这一种排法。
_JC_TAG = "<w:jc "


def _place(xml: str, before_px: float, left_px: float, right_px: float) -> str:
    """一块格内容 → **按坐标落**的那一块（左边让 `left_px`、往下让 `before_px`）。

    注入的两项在 `w:pPr` 里的位置是 schema 定死的：`w:spacing` → `w:ind` → `w:jc`。
    `_para` 恒写 `w:jc`，所以**插在它前面**一定落在正确的位置上（别插到 `</w:pPr>` 的末尾
    —— 那会排到 `w:rPr` 后面去，Word 判文档坏、WPS 却照收）。

    ⚠️ **块级件**（嵌套表 / 形状 / 涂卡区 / 格线 —— 它们装不进 `w:p`）用**一段零高的空段**
      把「往下让多少」带过去：`w:line="1" w:lineRule="exact"` 是 1/20 磅的一行。
    """
    before = _px_to_twips(max(0.0, before_px))
    left, right = _px_to_twips(max(0.0, left_px)), _px_to_twips(max(0.0, right_px))
    if not xml.startswith("<w:p"):
        return (
            '<w:p><w:pPr><w:spacing w:before="%d" w:after="0" w:line="1" '
            'w:lineRule="exact"/></w:pPr></w:p>%s' % (before, xml)
        )
    ind = '<w:ind w:left="%d" w:right="%d"/>' % (left, right) if (left or right) else ""
    if not before and not ind:
        return xml
    i = xml.find("<w:pPr>")
    j = xml.find("</w:pPr>", i + 1) if i >= 0 else -1
    if i < 0 or j < 0:
        return xml
    head, ppr, tail = xml[: i + 7], xml[i + 7 : j], xml[j:]
    # ⚠️ 只认 `w:pPr` 自己那一层：段落标记的 `w:rPr` 里也可能有一条 `w:spacing`（字距），
    #    拿它当行距去合并的话，字距会被 `w:before` 顶掉（症状是「导出件里的字距没了」）。
    cut = ppr.find("<w:rPr>")
    cut = len(ppr) if cut < 0 else cut
    at = ppr.find(_JC_TAG, 0, cut)
    at = cut if at < 0 else at
    if before:
        if "<w:spacing " in ppr[:cut]:
            # 已经有行距那一项 ⇒ 把 `w:before` **并进同一条**（一段的 `w:pPr` 里只能有一条）
            ppr = ppr.replace("<w:spacing ", '<w:spacing w:before="%d" ' % before, 1)
        else:
            ppr = ppr[:at] + '<w:spacing w:before="%d"/>' % before + ppr[at:]
        at = ppr.find(_JC_TAG)
        at = len(ppr) if at < 0 else at
    if ind:
        ppr = ppr[:at] + ind + ppr[at:]
    return head + ppr + tail


def _cell_body_at(items: list, media: list, cell_w_px: float) -> str:
    """**格里的件按坐标落**（新计划那条路 —— 理由见上面那一段）。

    顺序**按 `(y, x)` 重排**：计划里那一串是**模型的件序**（＝层级），而流是按行读的
    —— 不重排的话「先加图、后添字」的格子会把字母排到图上面去。
    ⚠️ 每一块的「往下让多少」是**与上一块下缘的差**（不是绝对坐标）：段落是**累着**排的，
      给绝对坐标会把前面的高度白算一遍。
    """
    blocks = []
    for it in items or []:
        if not isinstance(it, dict):
            continue
        one = _ABS_RE.sub("", _render_el(it, media, in_cell=True))
        if not one:
            continue
        blocks.append(
            (
                float(it.get("y") or 0.0),
                float(it.get("x") or 0.0),
                float(it.get("w") or 0.0),
                float(it.get("h") or 0.0),
                one,
            )
        )
    if not blocks:
        return "<w:p/>"
    blocks.sort(key=lambda b: (b[0], b[1]))
    out = []
    cursor = 0.0
    for y, x, w, h, one in blocks:
        out.append(_place(one, y - cursor, x, cell_w_px - x - w))
        # ⚠️ `max`：两块**叠着**放时（画布上允许）流里做不到，只能让后一块紧跟前一块
        cursor = max(cursor, y) + max(0.0, h)
    xml = "".join(out)
    if xml.rstrip().endswith("</w:tbl>"):
        xml += "<w:p/>"
    return xml


def _table_el(el: dict, media: list) -> str:
    """表格：**带合并的网格**（入参 `grid`：每格 `{t|segs,cs,rs,jc,va}`，被盖住的位置是 `None`）。

    ⚠️ **2026-10-11 起这是主路径**（用户口径「框线回来 + 导出成真 Word 表」）：表格**整件**进计划
    （客户端的 `elOf` 直接发 `kind:'table'`，不再摊成纸面上的散件）。从前它只在**防御路径**上。

    几个坑，都只吃在 Word 里（屏幕上只表现为「表格不对」）：

    · 🔴 **单元格里必须有 `w:p`**：OOXML 规定 `w:tc` 里装的是**块级**元素，直接塞 `w:r` 的后果是
      **整张表一个字都不显示**（Word/WPS 都按空单元格渲染，且不报任何错）——
      2026-10-09 用户报的「导出的 word 表格是空的」就是这一条。**嵌套表**也一样：
      末尾那一块是 `w:tbl` 时补一个空段（见 `_cell_body`）。
    · **合并**：跨列写 `w:gridSpan`；跨行在锚点写 `w:vMerge w:val="restart"`，下面被跨的格子
      **照样要写一个空的 `w:tc`**（里面 `w:vMerge`，没有内容）—— 少写一个，整行的列就串位。
    · **边框**：整表一套落在 `w:tblBorders`（`_tbl_borders`）；**逐格只在真的与表级不一样时**
      才写 `w:tcBorders`（`_tc_borders`）—— 无脑逐格写一发会把整表那套线当场盖回来。
    · **格里的件**（`c`，一串计划件）走**顶层那一个** `_render_el`，落成格内的块级内容
      （见 `_cell_body`）：文字/图片/公式/嵌套表/涂卡区…各自用自己那套渲染器，**定位一概摘掉**。
      老的 `t`/`segs` 那一支留着（老计划仍然落得下去）。
    · **逐列宽 / 逐行高**（用户口径 2026-10-10「单元格宽高要支持设置占比行或列」）：计划里
      `colWpx`（每列 px，客户端 `colWidthsOf`）落逐列 `w:gridCol`、每格 `w:tcW` = **所跨各列之和**；
      `rowHpx`（每行 px，客户端 `rowHeightsOf`）落 `<w:trPr><w:trHeight w:hRule="atLeast"/>`。
      **两个键都不在计划里**（没设占比）⇒ 逐列仍是均分数、一行 trPr 都不写，与从前逐字节相同。
    · 🔴 **逐行各一套列宽**（计划的 `colWpxByRow`，用户口径 2026-10-11「只需要拖动选中格子的
      边框」）：这一行的列边界与别的行不在一个位置，而 `w:tblGrid` 只有一套 ⇒ 取**所有行边界的
      并集**当网格 + 逐格 `w:gridSpan` + `w:tblLayout fixed`（见那一处注释）。
      没给这个键 ⇒ 逐字节与从前相同。
    · **逐格对齐**：新计划里**块自带 `jc`**（客户端按这一格的 `align` 算好，见 `docxGridOf`）；
      老的 `jc` 这一档仍然认（落在那一段 `w:pPr` 上）。`va`（`center`/`bottom`）落 `w:tcPr/w:vAlign`。
      🔴 都**只在非缺省时**才在计划里 ⇒ 要按「有没有这个键」写，而不是按「值是不是缺省」写。
    · 🔴 **`w:tcPr` 子元素的次序是 schema 规定死的**：
      `tcW → gridSpan → vMerge → tcBorders → shd → tcMar → vAlign` —— 排错了 Word 直接判文件坏，
      而在这里**照不出错**（文档照样拼得出来、LibreOffice 多半还能打开）。
    · **底纹**（`fill`，用户口径 2026-10-11）⇒ `w:shd`；**逐边内边距**（`pad`）⇒ `w:tcMar`；
      **表头行**（`headRows`）⇒ 那几行的 `w:trPr/w:tblHeader`。
    · 🔴 **转过的那张表**（`angle`，用户口径 2026-10-13 第一百零九轮「实施表格旋转」）：
      整件塞进 `_dml_rot_box` 的 DrawingML 浮动文本框（`w:tblpPr` 那一下要让位，见下面的注释），
      尾巴补一个空段。**没转 ⇒ 一个字节都不多**（老计划逐字节不变）。
      ⚠️ **格里的表转不了**：客户端 `elOf` 对「格里的件」本来就不带 `angle`（`inCell`），
      万一带了，`_cell_body` 只摘得掉 `w:framePr`/`w:tblpPr`、摘不掉 anchor 那一层 ⇒ 整表会飘出格子。
      与文字那一支同一条边界（见 §文档里的「导出边界」）。
    """
    cols = max(1, int(el.get("cols") or 1))
    grid = el.get("grid")
    if not isinstance(grid, list) or not grid:
        # 版本错位兜底：老客户端只给 `rows`（二维纯文本、没有合并）——照样能落，只是没有合并
        rows = el.get("rows") or []
        grid = [[{"t": c} for c in (r or [])] for r in rows]
        cols = max(1, max((len(r) for r in grid), default=1))
    px = _DEFAULT_PX
    col_w = max(1, int(round(_px_to_twips(float(el.get("w", 400))) / cols)))
    # **逐列宽**（计划的 `colWpx`，客户端 `colWidthsOf` 算出来的每列 px）：列宽占比那条链的出口。
    # 长度对不上 / 没给 ⇒ 逐列都用上面那个均分数（**老计划逐字节不变**）。
    raw_w = el.get("colWpx")
    col_ws = (
        [max(1, _px_to_twips(v)) for v in raw_w]
        if isinstance(raw_w, list) and len(raw_w) == cols
        else [col_w] * cols
    )

    # 🔴 **逐行各一套列宽**（计划的 `colWpxByRow`，用户口径 2026-10-11「只需要拖动选中格子的
    #    边框」即「只改选中的那一格，其它的被拉伸或被挤压」）：这一行的列边界与别的行**不在
    #    一个位置**，而 Word 的 `w:tblGrid` 是**整表一套**的。
    #    做法：取**所有行边界的并集**当网格，每一格再用 `w:gridSpan` 跨到它自己那两条边界上 ——
    #    于是 `w:tcW`（= 所跨那几格之和）**按构造**就等于这一行这一格真正的宽，一个 twip 都不差。
    #    ⚠️ 逐行的 px 每行之和都等于表宽（客户端 `widthsFrom` 保证），且 `_px_to_twips` 是
    #    整数 px 的精确 15 倍 ⇒ 各行的累计末端**恒等**，并集网格是一条不闭合不上的缝。
    #    ⚠️ 没给这个键（老计划、以及**规整**的表）⇒ 下面每一个分支都走原来那条路，逐字节不变。
    raw_by_row = el.get("colWpxByRow")
    per_row = (
        [[max(1, _px_to_twips(v)) for v in row] for row in raw_by_row]
        if isinstance(raw_by_row, list)
        and len(raw_by_row) == len(grid)
        and all(isinstance(row, list) and len(row) == cols for row in raw_by_row)
        else None
    )
    cum = None
    idx_of = None
    if per_row is not None:
        cum = []
        for row in per_row:
            acc = [0]
            for v in row:
                acc.append(acc[-1] + v)
            cum.append(acc)
        bounds = sorted({v for acc in cum for v in acc})
        idx_of = {v: i for i, v in enumerate(bounds)}
        col_ws = [bounds[i + 1] - bounds[i] for i in range(len(bounds) - 1)]

    def _span_u(r, start, span):
        """**并集网格**上第 `r` 行从第 `start` 列（1 起）起共 `span` 列跨了几格。"""
        acc = cum[r]
        lo = idx_of[acc[start - 1]]
        hi = idx_of[acc[min(start - 1 + span, cols)]]
        return max(1, hi - lo)

    def _span_w(start, span, r):
        """第 `start` 列（1 起）起共 `span` 列的宽之和 —— 合并格子的 `w:tcW` 就是它。
        越过表宽就截到最后一列（与客户端「余数给末列」同一条：**各列之和恒等于表宽**）。"""
        if per_row is not None:
            acc = cum[r]
            return acc[min(start - 1 + span, cols)] - acc[start - 1]
        return sum(col_ws[min(i, cols - 1)] for i in range(start - 1, start - 1 + span))

    borders = _tbl_borders(el)
    # **表头行数**（计划的 `headRows`，用户口径 2026-10-11「表头跨页重复」）：前几行落 `w:tblHeader`。
    # 没给 / 0 ⇒ 一行都不写（老计划逐字节不变）；夹在 0..行数之间（脏数据不至于把整张表都当表头）。
    head_rows = min(max(0, int(el.get("headRows") or 0)), len(grid))
    # **逐行高**（计划的 `rowHpx`）⇒ 落 `w:trHeight w:hRule="atLeast"`。
    # ⚠️ `atLeast` 不是 `exact` —— 我们的行高本来就是「按占比分 + **每行不低于内容所需**」，
    #    `atLeast` 正好是同一个意思；`exact` 会把内容截掉。
    # 行数对不上 / 没给 ⇒ 一行都不写（**老计划逐字节不变**）。
    raw_h = el.get("rowHpx")
    row_hs = (
        [_px_to_twips(v) for v in raw_h]
        if isinstance(raw_h, list) and len(raw_h) == len(grid)
        else None
    )
    # **有没有按坐标落的格子**（见 `_cell_body_at`）：有的话整表的格边距要清零 ——
    # 件的位置里已经含着内边距了，Word 再补一份左右各 0.19cm 的缺省边距 ⇒ 整张表的内容
    # 往右下各挪一小截（这一处与逐格那一处都要，见下面 `tcs.append`）。
    def _at_cell(cc) -> bool:
        c = cc.get("c") if isinstance(cc, dict) else None
        return bool(c) and all(
            isinstance(b, dict) and isinstance(b.get("y"), (int, float)) for b in c
        )

    any_at = any(_at_cell(cc) for row in grid if isinstance(row, list) for cc in row)
    # 每列还剩几行被上面的 `vMerge` 盖着
    covered = [0] * (cols + 2)
    trs = []
    for r, row in enumerate(grid):
        tcs = []
        # 🔴 **这一行里有没有真内容**（决定行高写 `exact` 还是 `atLeast`，见下面 `tr_inner`）。
        row_has_content = False
        # 🔴 **列号就是下标**（`grid` 是「一行一格」的展开网格，被盖住的位置占位为 `None`）——
        #    别在循环里再按 `cs` 往前跳：那会把「被跨的那几列」数第二遍，
        #    结果是一行里**最后一格被跳过**（真数据上丢过「考位布置要求」那一格，2026-10-09）。
        for idx, cell in enumerate(row if isinstance(row, list) else []):
            c = idx + 1
            if c > cols:
                break
            if not isinstance(cell, dict):
                # 被盖住的位置：**竖着盖的**要补一个空的 vMerge 格；**横着盖的**（左边那格 gridSpan 里）
                # 什么都不写 —— 写重了整行的列就串位
                if covered[c] > 0:
                    covered[c] -= 1
                    # ⚠️ 并集网格上「被竖着盖住的那一格」也可能跨好几格 ⇒ `gridSpan` 少不得
                    #    （少写一个整行的列就串位）；次序照 schema：`tcW → gridSpan → vMerge`。
                    u = _span_u(r, c, 1) if per_row is not None else 1
                    tcs.append(
                        '<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/>%s'
                        '<w:vMerge/></w:tcPr><w:p/></w:tc>'
                        % (_span_w(c, 1, r), '<w:gridSpan w:val="%d"/>' % u if u > 1 else "")
                    )
                continue
            cs = max(1, int(cell.get("cs") or 1))
            rs = max(1, int(cell.get("rs") or 1))
            # 跨几格：规整的表上就是 `cs`；逐行的表上要**换算到并集网格**
            # （并集比模型列更细 ⇒ 同一格可能跨好几格；换算完 `w:tcW` 与 `w:gridSpan` 才是同一件事）
            cs_u = _span_u(r, c, cs) if per_row is not None else cs
            span = '<w:gridSpan w:val="%d"/>' % cs_u if cs_u > 1 else ""
            vmerge = '<w:vMerge w:val="restart"/>' if rs > 1 else ""
            # 逐格对齐：两个键**在不在**由客户端说了算（白名单挡一手，别把任意串写进 OOXML）
            va = cell.get("va") if cell.get("va") in ("center", "bottom") else ""
            jc = cell.get("jc") if cell.get("jc") in ("center", "right") else ""
            blocks = cell.get("c")
            cell_w = _span_w(c, cs, r)
            at = _at_cell(cell)
            if at:
                # **格内定位那条路**：件的坐标就是画布上画在哪儿（见 `_cell_body_at`）
                content = _cell_body_at(blocks, media, cell_w / 15.0)
            elif isinstance(blocks, list) and blocks:
                # **新那条路**：格里的件各自成块（对齐随块走 —— 客户端按这一格的 `align` 算好了）
                content = _cell_body(blocks, media)
            else:
                # **老计划那条路**：一格里就是一段文字，对齐落在这张表自己那一格上
                segs = cell.get("segs")
                txt = (
                    _runs_from_segs(segs, px)
                    if segs
                    else "".join(_run(ln, px) for ln in str(cell.get("t") or "").split("\n"))
                )
                body = _math_line_align(txt or _run("", px), jc or "left")
                # 没有对齐就**连 `w:pPr` 都不写**（老计划的段落逐字节不变）
                content = (
                    '<w:p><w:pPr><w:jc w:val="%s"/></w:pPr>%s</w:p>' % (jc, body)
                    if jc
                    else "<w:p>%s</w:p>" % body
                )
            if not row_has_content and _CELL_CONTENT_RE.search(content or ""):
                row_has_content = True
            # 🔴 内容**必须包在 `w:p` 里**（见函数头那条；格里的件由 `_cell_body` 保证）
            # ⚠️ `w:tcPr` 的次序照 schema：
            #    `tcW → gridSpan → vMerge → tcBorders → shd → tcMar → vAlign`。
            tcs.append(
                '<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/>%s%s%s%s%s%s'
                '</w:tcPr>%s</w:tc>'
                % (
                    cell_w,
                    span,
                    vmerge,
                    _tc_borders(cell),
                    _shd(cell.get("fill")),
                    # 🔴 **按坐标落的格子两样都不写**：坐标里已经含着内边距，也含着
                    #    `valign` 挪过的那一段（客户端 `cellBlockListOf` 算进去了）——
                    #    再写一份就是**又缩一次、又挪一次**，而两边都不报错。
                    "" if at else _mar("tcMar", cell.get("pad")),
                    "" if at else ('<w:vAlign w:val="%s"/>' % va if va else ""),
                    content,
                )
            )
            if rs > 1:
                for k in range(cs):
                    covered[c + k] = rs - 1
        # 🔴 schema 次序：`w:tr` = `w:tblPrEx? w:trPr? w:tc+` ⇒ `w:trPr` **必须排在所有 `w:tc` 之前**，
        #    插错位置 Word 直接判文件坏。
        # ⚠️ `w:trPr` 内部也是规定死的：`trHeight` 在 `tblHeader` **之前**。
        # 🔴 **整行都是空的 ⇒ 行高写 `exact`**（用户口径 2026-10-17：「导出后挤在一起，
        #    是不是因为表格里没有内容」）。空单元格里只剩一个空段落：`atLeast` 允许 WPS 按
        #    它自己的缺省行距往上长（实测整张表比模型高一截）⇒ 压住下面那一行文字。
        #    空行没有内容可裁，钉死到计划行高才与画布一致；**有内容的行照旧 `atLeast`**
        #    （内容不能被裁）。
        tr_inner = (
            '<w:trHeight w:val="%d" w:hRule="%s"/>' % (row_hs[r], "atLeast" if row_has_content else "exact")
            if row_hs and row_hs[r] > 0
            else ""
        )
        if r < head_rows:
            # **表头行**（用户口径 2026-10-11「表头跨页重复」）—— 🔴 **顺带写上、别拿它当判据**：
            # `w:tblPr` 里有 `w:tblpPr` ⇒ 这是一张**浮动表**，而 `w:tblHeader` 在浮动表上
            # 各版本 Word 行为不一致（2010–2019 的打印 / PDF 导出**不重复表头**，LibreOffice 会）。
            # 跨页是**我们自己拆的**（拆成两张 `w:tbl`、各自锚到自己那页，见 `i-canvas-table.ts`
            # 的 `splitTableByRows`）。
            tr_inner += "<w:tblHeader/>"
        tr_pr = "<w:trPr>%s</w:trPr>" % tr_inner if tr_inner else ""
        trs.append("<w:tr>%s%s</w:tr>" % (tr_pr, "".join(tcs)))
    # ⚠️ **表格没有 framePr**（那是段落级的），也**不能塞进 `w:p`**。
    #    表格自己的绝对定位叫 `w:tblpPr`（`w:tblpX/tblpY` + 页锚定）—— 就是这一处用它。
    # 🔴 **转过的那张表不写它**（第一百零九轮「实施表格旋转」）：转过的一张整件要进
    #    `_dml_rot_box` 的浮动文本框，而 `w:tblpPr` 只允许挂在**最外层那张浮动表**上 ——
    #    进了文本框它就不是最外层了。位置改由那个 anchor 的 `wp:positionH/V` 说
    #    （同一份 x/y、同样是页锚定，落点一样）。
    ang = float(el.get("angle") or 0.0)
    tblp = (
        ""
        if ang
        else (
            "<w:tblpPr w:leftFromText=\"0\" w:rightFromText=\"0\" w:topFromText=\"0\" w:bottomFromText=\"0\" "
            "w:vertAnchor=\"page\" w:horzAnchor=\"page\" w:tblpX=\"%d\" w:tblpY=\"%d\"/>"
            % (_px_to_twips(el.get("x", 0)), _px_to_twips(el.get("y", 0)))
        )
    )
    gridcols = "".join('<w:gridCol w:w="%d"/>' % w for w in col_ws)
    # 🔴 **逐行的表才写 `w:tblLayout fixed`**：缺省的 `auto` 下 Word 会按内容重新分列，
    #    而我们这套「并集网格 + 逐格 gridSpan」要的是**照网格来**。规整的表**一个字都不加**
    #    （每一行本来就正好铺满同一套网格，`auto` 也没得改）—— 老计划的逐字节比对因此不受影响。
    layout = '<w:tblLayout w:type="fixed"/>' if per_row is not None else ""
    # ⚠️ `w:tblPr` 的次序同样规定死：`tblpPr → tblW → tblBorders → tblLayout → tblCellMar`。
    table = (
        "<w:tbl><w:tblPr>%s<w:tblW w:w=\"%d\" w:type=\"dxa\"/>%s%s%s</w:tblPr>"
        "<w:tblGrid>%s</w:tblGrid>%s</w:tbl>"
        % (
            tblp,
            sum(col_ws),
            borders,
            layout,
            _mar("tblCellMar", _ZERO_PAD) if any_at else _mar("tblCellMar", el.get("pad")),
            gridcols,
            "".join(trs),
        )
    )
    # 🔴 **转过的那张表**：整件塞进 DrawingML 浮动文本框（见 `_dml_rot_box` 那张单子）。
    #    尾巴补一段：`w:txbxContent` 里块级内容**以表结尾**时引擎会把它当空文本框
    #    （与 `_cell_body` 里「末尾那一块是 `w:tbl` 补一个空段」同源）。
    #    🔴 **这一段要压平**（`_ROT_TRAIL_P` 不是 `<w:p/>`）：本文件不写 `styles.xml`，
    #    留空段的话它的高由读者的缺省字号决定，而**它正是把下边框顶出内容区的那个力**
    #    （见 `_ROT_GUTTER_PT` / `_ROT_SLACK_PX` 那处）。压平后高是确定的。
    #    🔴 `gutter=True`：给这张表留出边框余量并反解位置 —— 用户报的
    #    「旋转后的表格导出 word 边框有丢失」就是缺这一位。没转 ⇒ 一个字节都不多。
    if not ang:
        return table
    return _box_host(
        _dml_rot_box(el, table + _ROT_TRAIL_P, gutter=True, slack=_rot_slack_of(el)),
    )


_MIME_EXT = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/bmp": "bmp", "image/webp": "png"}


def _image_el(el: dict, media: list) -> str:
    """图片：data URL → 落进 `word/media/`，帧内放一个 inline drawing。"""
    src = str(el.get("src") or "")
    m = re.match(r"data:([^;]+);base64,(.*)$", src, re.S)
    if not m:
        return _para(_frame_ppr(el), _run("［图片］", _DEFAULT_PX))
    mime, b64 = m.group(1), m.group(2)
    try:
        raw = base64.b64decode(b64)
    except Exception:  # noqa: BLE001
        return _para(_frame_ppr(el), _run("［图片］", _DEFAULT_PX))
    idx = len(media) + 1
    media.append((idx, _MIME_EXT.get(mime, "png"), raw))
    cx = _px_to_twips(float(el.get("w", 100))) * 635  # twips → EMU（1 twip = 635 EMU）
    cy = _px_to_twips(float(el.get("h", 100))) * 635
    rid = "rIdImg%d" % idx
    # **旋转**（用户口径 2026-10-13 第一百零八轮「图片也要支持旋转」）：`a:xfrm@rot`，
    # 单位 **1/60000 度**、顺时针为正、绕**图自己的中心**转 —— 与画布上那句 `transform:rotate()`
    # 同一套口径（CSS 的 `transform-origin` 缺省就是 `50% 50%`）。
    # ⚠️ 与文字那支的 VML 不是一套：那个认**度**，这个认 1/60000 度。
    # 🔴 **不转时一个字节都不多**（0 / 没这个键 ⇒ `rot` 整个属性不写）：存量文件的导出件逐字节不变。
    ang = float(el.get("angle") or 0.0)
    rot = ' rot="%d"' % int(round(ang * 60000.0)) if ang else ""
    drawing = (
        "<w:r><w:drawing><wp:inline distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\">"
        "<wp:extent cx=\"%d\" cy=\"%d\"/><wp:docPr id=\"%d\" name=\"Picture %d\"/>"
        "<a:graphic><a:graphicData uri=\"%s\"><pic:pic>"
        "<pic:nvPicPr><pic:cNvPr id=\"%d\" name=\"image%d\"/><pic:cNvPicPr/></pic:nvPicPr>"
        "<pic:blipFill><a:blip r:embed=\"%s\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>"
        "<pic:spPr><a:xfrm%s><a:off x=\"0\" y=\"0\"/><a:ext cx=\"%d\" cy=\"%d\"/></a:xfrm>"
        "<a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr>"
        "</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"
        % (cx, cy, idx, idx, PIC_NS, idx, idx, rid, rot, cx, cy)
    )
    return _para(_frame_ppr(el), drawing)



def _bd(tag: str, val: str, sz: int, color: str) -> str:
    """一条单元格边框。`val="none"` 就是**不画**（纯方格那种「没有中线」靠它）。"""
    return '<w:%s w:val="%s" w:sz="%d" w:color="%s"/>' % (tag, val, sz, color)


def _tblp(el: dict) -> str:
    """表格的绝对定位（`w:tblpPr`，页锚定）—— 表格没有 framePr，那是段落级的。"""
    return ('<w:tblpPr w:leftFromText="0" w:rightFromText="0" w:topFromText="0" w:bottomFromText="0" '
            'w:vertAnchor="page" w:horzAnchor="page" w:tblpX="%d" w:tblpY="%d"/>'
            % (_px_to_twips(el.get("x", 0)), _px_to_twips(el.get("y", 0))))


def _grid_el(el: dict) -> str:
    """格线：**一张表格**（与 `_shape_el` 同一条路数 —— 只用表格边框，不碰 drawing）。

    结构是这样的：**一格 = 2×2 个子格**。
      · 子格之间那道边 = 格内中线（田字/米字是**虚线**，纯方格**不画**）；
      · 格子与格子之间那道边 = 实线；
      · 米字格那两条对角线用**子格的对角边框**拼：左上 + 右下的 `tl2br` 接起来
        正好是整格的主对角线，右上 + 左下的 `tr2bl` 是另一条 —— 这是 OOXML 里
        唯一画得出对角线的地方（画布那边走 CSS 渐变，两条路都落得下去）。
    四线三格 / 横线那一档只画横线：一列 N 行，每行只留一条边框。
    """
    variant = str(el.get("variant") or "tian")
    color = str(el.get("color") or "#333333").lstrip("#")
    weight = max(1, int(el.get("weight") or 1))
    sz = max(2, min(96, weight * _BORDER_UNIT))
    cols = max(1, int(el.get("cols") or 1))
    rows = max(1, int(el.get("rows") or 1))
    w = max(8.0, float(el.get("w", 400)))
    h = max(8.0, float(el.get("h", 200)))
    tblp = _tblp(el)
    empty_p = '<w:p><w:pPr><w:rPr><w:sz w:val="8"/></w:rPr></w:pPr></w:p>'

    if variant in ("fourline", "ruled"):
        n = rows * 3 if variant == "fourline" else rows
        rh = max(1, int(round(_px_to_twips(h) / n)))
        trs = []
        for i in range(n):
            top = _bd("top", "single", sz, color) if i == 0 else ""
            trs.append('<w:tr><w:trPr><w:trHeight w:val="%d"/></w:trPr>'
                       '<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/><w:tcBorders>%s%s</w:tcBorders>'
                       '</w:tcPr>%s</w:tc></w:tr>'
                       % (rh, _px_to_twips(w), top, _bd("bottom", "single", sz, color), empty_p))
        return ('<w:tbl><w:tblPr>%s<w:tblW w:w="%d" w:type="dxa"/></w:tblPr>'
                '<w:tblGrid><w:gridCol w:w="%d"/></w:tblGrid>%s</w:tbl>'
                % (tblp, _px_to_twips(w), _px_to_twips(w), "".join(trs)))

    r2, c2 = rows * 2, cols * 2
    cw = max(1, int(round(_px_to_twips(w) / c2)))
    rh = max(1, int(round(_px_to_twips(h) / r2)))
    mid = "dashed" if variant in ("tian", "mi") else "none"
    trs = []
    for r in range(r2):
        tcs = []
        for c in range(c2):
            # 子格四条边：奇数索引那道 = 格内中线（虚/无），偶数索引那道 = 格线（实）
            vsz = sz * 2 if (variant == "axis" and r == rows and r % 2 == 0) else sz
            hsz = sz * 2 if (variant == "axis" and c == cols and c % 2 == 0) else sz
            diag = ""
            if variant == "mi":
                if (r % 2 == 0 and c % 2 == 0) or (r % 2 == 1 and c % 2 == 1):
                    diag += _bd("tl2br", "single", sz, color)
                if (r % 2 == 1 and c % 2 == 0) or (r % 2 == 0 and c % 2 == 1):
                    diag += _bd("tr2bl", "single", sz, color)
            tcs.append('<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/><w:tcBorders>%s%s%s%s%s</w:tcBorders>'
                       '<w:vAlign w:val="center"/></w:tcPr>%s</w:tc>'
                       % (cw, _bd("top", "single" if r % 2 == 0 else mid, vsz, color),
                          _bd("bottom", "single" if r % 2 == 1 else mid, vsz, color),
                          _bd("left", "single" if c % 2 == 0 else mid, hsz, color),
                          _bd("right", "single" if c % 2 == 1 else mid, hsz, color), diag, empty_p))
        trs.append('<w:tr><w:trPr><w:trHeight w:val="%d"/></w:trPr>%s</w:tr>' % (rh, "".join(tcs)))
    grid = "".join('<w:gridCol w:w="%d"/>' % cw for _ in range(c2))
    return ('<w:tbl><w:tblPr>%s<w:tblW w:w="%d" w:type="dxa"/></w:tblPr>'
            '<w:tblGrid>%s</w:tblGrid>%s</w:tbl>' % (tblp, _px_to_twips(w), grid, "".join(trs)))


def _bubbles_el(el: dict) -> str:
    """涂卡区：**一张表格**，一格一个涂点。

    · `letters`（选择题涂点）：一行 = 一题（题号 + N 个涂点），每题一行竖着排；
    · `digits`（考号涂点）：一行 = 一个数字（0-9 从上往下），一列 = 一位考号，顶上标位号。
    ⚠️ 圆圈在 Word 里**退化成方框**（圆要走 drawing，与 `_shape_el` 同一条既定口径）——
    涂卡本来就是「涂满那个格子」，方框读起来一样。
    """
    variant = str(el.get("variant") or "letters")
    digits = variant == "digits"
    frm = int(el.get("from") or 1)
    to = int(el.get("to") or (9 if digits else 20))
    count = 10 if digits else max(2, int(el.get("count") or 4))
    per_col = max(1, int(el.get("perColumn") or 5))
    show_no = (not digits) and el.get("showNumbers", True)
    n = max(1, to - frm + 1)
    w = max(8.0, float(el.get("w", 420)))
    h = max(8.0, float(el.get("h", 200)))
    tblp = _tblp(el)
    letters = "ABCDEFGH"
    none4 = "".join(_bd(s, "none", 0, "auto") for s in ("top", "left", "bottom", "right"))
    full4 = "".join(_bd(s, "single", 6, "333333") for s in ("top", "left", "bottom", "right"))

    def txt_cell(label: str, cw: int, borders: str, sz_half: int = 14) -> str:
        txt = ('<w:r><w:rPr><w:sz w:val="%d"/></w:rPr><w:t>%s</w:t></w:r>' % (sz_half, label)) if label else ""
        p = '<w:p><w:pPr><w:jc w:val="center"/><w:rPr><w:sz w:val="%d"/></w:rPr></w:pPr>%s</w:p>' % (sz_half, txt)
        return ('<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/><w:tcBorders>%s</w:tcBorders>'
                '<w:vAlign w:val="center"/></w:tcPr>%s</w:tc>' % (cw, borders, p))

    if digits:
        cw = max(1, int(round(_px_to_twips(w) / n)))
        rh = max(1, int(round(_px_to_twips(h) / 11)))  # 10 行数字 + 1 行位号
        trs = ['<w:tr><w:trPr><w:trHeight w:val="%d"/></w:trPr>%s</w:tr>'
               % (rh, "".join(txt_cell("第%d位" % (frm + c), cw, none4, 12) for c in range(n)))]
        for r in range(10):
            trs.append('<w:tr><w:trPr><w:trHeight w:val="%d"/></w:trPr>%s</w:tr>'
                       % (rh, "".join(txt_cell(str(r), cw, full4, 16) for _ in range(n))))
        grid = "".join('<w:gridCol w:w="%d"/>' % cw for _ in range(n))
        return ('<w:tbl><w:tblPr>%s<w:tblW w:w="%d" w:type="dxa"/></w:tblPr>'
                '<w:tblGrid>%s</w:tblGrid>%s</w:tbl>' % (tblp, _px_to_twips(w), grid, "".join(trs)))

    columns = max(1, (n + per_col - 1) // per_col)
    per_rows = min(per_col, n)
    ncol = columns * ((1 if show_no else 0) + count)
    cw = max(1, int(round(_px_to_twips(w) / ncol)))
    rh = max(1, int(round(_px_to_twips(h) / per_rows)))
    trs = []
    for r in range(per_rows):
        tcs = []
        for c in range(columns):
            i = c * per_col + r
            if show_no:
                tcs.append(txt_cell("%d." % (frm + i) if i < n else "", cw, none4, 16))
            for k in range(count):
                tcs.append(txt_cell((letters[k] if k < len(letters) else "?") if i < n else "", cw, full4, 16))
        trs.append('<w:tr><w:trPr><w:trHeight w:val="%d"/></w:trPr>%s</w:tr>' % (rh, "".join(tcs)))
    grid = "".join('<w:gridCol w:w="%d"/>' % cw for _ in range(ncol))
    return ('<w:tbl><w:tblPr>%s<w:tblW w:w="%d" w:type="dxa"/></w:tblPr>'
            '<w:tblGrid>%s</w:tblGrid>%s</w:tbl>' % (tblp, _px_to_twips(w), grid, "".join(trs)))


_BUILDERS = {
    "text": _text_el,
    "fill": _fill_el,
    "choice": _choice_el,
    "rule": _rule_el,
    "binding": _binding_el,
    "formula": _formula_el,
    "shape": _shape_el,
    "pagenum": _pagenum_el,
    "watermark": _watermark_el,
    "grid": _grid_el,
    "bubbles": _bubbles_el,
}


def _sect_pr(paper: dict) -> str:
    """一份**节属性**（纸型 ＋ 边距）。单页时就是 body 末尾那一个；多页时每页各一个。

    ⚠️ 孩子是**有序**的：`w:type`（本文件不写，缺省即 `nextPage`）→ `w:pgSz` → `w:pgMar`。
    """
    pw = _mm_to_twips(float(paper.get("wMm") or 210.0))
    ph = _mm_to_twips(float(paper.get("hMm") or 297.0))
    mg = paper.get("marginMm") or {}
    mar = "".join(
        " w:%s=\"%d\"" % (k, _mm_to_twips(float(mg.get(k) or 0.0))) for k in ("top", "right", "bottom", "left")
    )
    return "<w:sectPr><w:pgSz w:w=\"%d\" w:h=\"%d\"/><w:pgMar%s/></w:sectPr>" % (pw, ph, mar)


def _sect_break_p(paper: dict) -> str:
    """**分节符**：把这一页的 `sectPr` 挂在一个**压平的空段**上（OOXML 的常规写法）。

    `w:pPr` 里那个带 `sectPr` 的段落**就是这一节的最后一段** ⇒ 下一节从新的一页起。
    纸型/边距跟着这一节走 ⇒ **每页可以有自己的纸**（画布允许每页单独设，见 `setupOfPage`）。

    🔴 这一段必须**压平**（`line=1 exact` ＋ `sz=2`，与 `_ROT_TRAIL_P` / `_BOX_HOST_PPR` 同一套）：
       它虽然是空的，但**要占正文流**。留成普通空段的话，一节的内容本来就贴着版心高，
       凭空多出来的这一行足以把内容顶到下一张纸 ⇒ 「多出一页」，而且是不报错的那种。
    ⚠️ `w:sectPr` 在 `w:pPr` 里排**最后**（`autoSpace*` → `spacing` → `rPr` → `sectPr`）。
    """
    return (
        '<w:p><w:pPr><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>'
        '<w:spacing w:before="0" w:after="0" w:line="1" w:lineRule="exact"/>'
        '<w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr>%s</w:pPr></w:p>' % _sect_pr(paper)
    )


def build(plan: dict) -> bytes:
    """`plan` → `.docx` 字节。**纸型/边距全来自计划**，没有一处写死。

    两种计划形状：

    | 形状 | 什么时候用 | 出来是什么 |
    |---|---|---|
    | `{ paper, elements[] }` | 单页（**老形状，逐字节不变**） | 一份文档、末尾一个 `sectPr` |
    | `{ pages: [{paper, elements[]}, …] }` | **整份**（≥2 页） | 每页一节，**各带自己的纸型/边距** |

    🔴 老形状那条路**一个字节都不许变**（`tests/test_canvas_new_elements.py` 里满篇阴性对照都压在上面）；
       所以下面是把旧的 `paper → (pw, ph, mar)` 那一小段原样搬进 `_sect_pr`，拼串逐字照旧。
    """
    # 转过的那几件（文字 / 表格）各自要一个 `wp:docPr` id（见 `_dml_rot_box`）—— 每份文档从头数。
    # ⚠️ 多页时这一个计数器**跨页接着数**（整份就一份 document.xml），别按页重置。
    global _ROT_SHAPE_SEQ
    _ROT_SHAPE_SEQ = 0

    media: list = []
    body = []
    pages = plan.get("pages")
    # ⚠️ 条件写 `and pages` 而不是 `len(pages) >= 2`：**长度 1 时这条路与老形状等价**
    #    （循环只跑一趟 ⇒ 不挂分节符，`sect` 取 `pages[-1]`），放宽一点更抗调用方写岔。
    if isinstance(pages, list) and pages:
        for i, pg in enumerate(pages):
            for el in (pg.get("elements") or []):
                body.append(_render_el(el, media))
            if i < len(pages) - 1:  # 最后一页不挂分节符：它的 sectPr 在 body 末尾
                body.append(_sect_break_p(pg.get("paper") or {}))
        sect = _sect_pr((pages[-1].get("paper") or {}))
    else:
        for el in plan.get("elements") or []:
            body.append(_render_el(el, media))
        sect = _sect_pr(plan.get("paper") or {})
    body.append("<w:p/>")  # 收尾空段：Word 对「最后一页只有框架」的文档偶尔会丢掉末页

    doc = (
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
        "<w:document xmlns:w=\"%s\" xmlns:r=\"%s\" xmlns:wp=\"%s\" xmlns:a=\"%s\" xmlns:pic=\"%s\" xmlns:m=\"%s\">"
        "<w:body>%s%s</w:body></w:document>"
        % (W_NS, R_NS, WP_NS, A_NS, PIC_NS, M_NS, "".join(body), sect)
    )

    rels = [
        # ⚠️ Id 必须与 `_image_el` 里 `r:embed` 写的那个**逐字一致**（`rIdImg<i>`）——
        # 对不上时 Word 的表现是「图不显示」，而文档照样能打开、不报任何错。
        "<Relationship Id=\"rIdImg%d\" Type=\"%s/image\" Target=\"media/image%d.%s\"/>" % (i, R_NS, i, ext)
        for (i, ext, _raw) in media
    ]
    document_rels = (
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">%s</Relationships>"
        % "".join(rels)
    )

    overrides = [
        "<Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/>"
    ]
    defaults = [
        "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>",
        "<Default Extension=\"xml\" ContentType=\"application/xml\"/>",
    ]
    exts = sorted({ext for (_i, ext, _r) in media})
    for ext in exts:
        defaults.append("<Default Extension=\"%s\" ContentType=\"image/%s\"/>" % (ext, "jpeg" if ext == "jpg" else ext))
    content_types = (
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
        "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">%s%s</Types>"
        % ("".join(defaults), "".join(overrides))
    )

    root_rels = (
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
        "<Relationship Id=\"rId1\" Type=\"%s/officeDocument\" Target=\"word/document.xml\"/>"
        "</Relationships>" % R_NS
    )

    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", content_types)
        z.writestr("_rels/.rels", root_rels)
        z.writestr("word/document.xml", doc)
        if media:
            z.writestr("word/_rels/document.xml.rels", document_rels)
        for (i, ext, raw) in media:
            z.writestr("word/media/image%d.%s" % (i, ext), raw)
    return buf.getvalue()
