# -*- coding: utf-8 -*-
"""i 族画布**新元素**在导出件里的落地判据（2026-10-08 补的 `grid` / `bubbles` / 三角形）。

（原先还有第四样**描红**（`w:outline`），2026-10-10 按用户口径「删除描红」整族撤掉 ——
计划里不再有这个键、`canvas_docx.py` 那一支与这里的断言一起没了。）

用户口径：「idoc 需要支持从幼儿园到大学的所有试卷类型」。画布与编辑器那条链有单测兜着
（`i-canvas-html.spec.ts`），**但导出件是另一条链**：同一条路漏一边，症状是
「画布上看得见、导出件里没有」，而两边都不报错 —— 这一份就钉这一条。

判据是「**打开导出的字节，数里面真有几个表格**」，不是「字符串里出现了某个词」：
DOCX 那边格线是**表格**（一格 2×2 子格）、涂卡是**表格**（一格一个涂点）。
（PPTX 出口随 iPPT 一起删了，2026-10-09。）

跑法（随包 python 没有 pytest，这一份也能直接跑）：
    python tests/test_canvas_new_elements.py
    <随包 python> tests/test_canvas_new_elements.py     # 真跑导出要用这一只（它才带 python-docx/pptx）
"""
import io
import pathlib
import re
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from office_service import canvas_docx  # noqa: E402

DOCX_PLAN = {
    "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {"top": 15, "right": 15, "bottom": 15, "left": 15}},
    "elements": [
        # 田字格：4 列 3 行
        {"kind": "grid", "variant": "tian", "cols": 4, "rows": 3, "x": 56, "y": 100, "w": 384, "h": 288},
        # 四线三格：3 行（每行 4 线 3 空）
        {"kind": "grid", "variant": "fourline", "cols": 1, "rows": 3, "x": 56, "y": 420, "w": 384, "h": 120},
        # 涂卡区：第 1-20 题、每题 4 个涂点、每列 5 题
        {"kind": "bubbles", "variant": "letters", "from": 1, "to": 20, "count": 4, "perColumn": 5,
         "shape": "box", "showNumbers": True, "x": 56, "y": 580, "w": 500, "h": 200},
        # 考号涂卡：9 位
        {"kind": "bubbles", "variant": "digits", "from": 1, "to": 9, "count": 10, "perColumn": 10,
         "shape": "circle", "showNumbers": False, "x": 56, "y": 800, "w": 300, "h": 260},
        # 三角形（形状第一百二十八轮起走 DrawingML 预置几何 —— `preset` 就是那句
        # `a:prstGeom@prst` 的值，真客户端由 `elOf` 算好才发，这里照它给）
        {"kind": "shape", "variant": "triangle", "preset": "triangle", "w": 100, "h": 80, "x": 600, "y": 100},
    ],
}

def _docx_xml(raw: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        return z.read("word/document.xml").decode("utf-8")


def test_docx_格线是表格_田字格一格两乘二子格():
    from docx import Document

    doc = Document(io.BytesIO(canvas_docx.build(DOCX_PLAN)))
    tables = doc.tables
    assert len(tables) == 4, "格线两件 + 涂卡两件 = 4 张表，实际 %d" % len(tables)
    tian = tables[0]
    assert len(tian.rows) == 3 * 2, "田字格：一格 2×2 子格 ⇒ 3 行格子 = 6 行子格"
    assert len(tian.columns) == 4 * 2
    # 米字格的对角边框只该出现在 mi 那一档；这一份是田字格，**一个都不许有**
    assert "tl2br" not in _docx_xml(canvas_docx.build(DOCX_PLAN)), "田字格不该有对角线"


def test_docx_米字格有两条对角线():
    plan = {"paper": DOCX_PLAN["paper"],
            "elements": [dict(DOCX_PLAN["elements"][0], variant="mi", cols=2, rows=2)]}
    xml = _docx_xml(canvas_docx.build(plan))
    assert "tl2br" in xml and "tr2bl" in xml, "米字格的两条对角线靠子格对角边框拼出来"


def test_docx_四线三格是三行格线():
    from docx import Document

    doc = Document(io.BytesIO(canvas_docx.build(DOCX_PLAN)))
    four = doc.tables[1]
    assert len(four.rows) == 3 * 3, "四线三格：一行内容 = 3 个空（9 段行高 / 10 条线）"
    assert len(four.columns) == 1, "四线三格没有竖线"


def test_docx_涂卡区一格一个涂点():
    from docx import Document

    doc = Document(io.BytesIO(canvas_docx.build(DOCX_PLAN)))
    letters, digits = doc.tables[2], doc.tables[3]
    # 选择题：20 题 ÷ 每列 5 题 = 4 列 ×（题号 + 4 个涂点）= 20 列；5 行
    assert (len(letters.rows), len(letters.columns)) == (5, 4 * 5)
    # 考号：9 位 = 9 列；10 个数字 + 1 行位号 = 11 行
    assert (len(digits.rows), len(digits.columns)) == (11, 9)


def test_docx_三角形是预置几何不是字形():
    """形状整族重做（第一百二十八轮）之后，三角形在导出件里是 **DrawingML 预置几何**。

    ⚠️ 这一条**原来钉的是反的**（`△` 那个字形 —— 老那一版把形状落成 1×1 的表格 + 字形，
    只画得出「方框 + 一个符号」）。改的是判据、不是把断言删掉：**两种画法在屏幕上都在**，
    但只有一种能让 Word 拿到它自己那套基础形状（圆角 / 标注 / 星形 / 流程靠字形是画不出来的）。
    阴性对照一起钉：那两个字形从此**一个都不许再出现**（出现了就是老路又回来了）。
    """
    xml = _docx_xml(canvas_docx.build(DOCX_PLAN))
    assert '<a:prstGeom prst="triangle">' in xml, "三角形要落成 a:prstGeom@prst=triangle"
    assert "<wps:wsp" in xml and "SPShape" in xml, "形状走 DrawingML 浮动件（wps:wsp）"
    assert "△" not in xml and "➜" not in xml, "字形那一条老路一个字节都不许再出现"
    # 阴性对照：形状**不再是一张表**（老那一版会把表格数从 4 顶到 5）
    assert xml.count("<w:tbl>") == 4, "格线两件 + 涂卡两件 = 4 张表；形状不该再是一张表"


# ---- 形状：DrawingML 预置几何（第一百二十八轮） ---------------------------------
#
# 用户口径 2026-10-13「添加形状类别的组件：像 word 那样的基础形状，右侧要配置不同参数样式」。
# 24 种变体的几何全交给 `a:prstGeom`（Word 自己那套基础形状），这里钉的是**参数怎么落**：
# 预置名 / 调节值 / 填充 / 描边 / 箭头 / 转角 / 框里那行字。
# 🔴 每一条都带**阴性对照**（不给那一位 ⇒ 一个字节都不多）—— 这一族与文字/表格那两档
#    同住一个浮动件，多写一位就可能让存量件（图片 / 转过的那几件）的导出件跟着变。


def _shape_xml(**over) -> str:
    """一个形状 → 导出件的 `word/document.xml`。缺省给一个最素的矩形（240×120 @ (100,100)）。"""
    el = {"kind": "shape", "variant": "rect", "preset": "rect", "x": 100, "y": 100, "w": 240, "h": 120}
    el.update(over)
    return _doc_xml({"paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}, "elements": [el]})


def _wsp(xml: str) -> str:
    """XML 里那一件 `wps:wsp`（后面几条都只关心这一截，别被宿主段落干扰）。"""
    return re.search(r"<wps:wsp .*?</wps:wsp>", xml).group(0)


def test_docx_形状_预置名照计划落():
    """`preset` 一位不差地进 `a:prstGeom@prst`（24 种变体靠的就是它）。"""
    for preset in ("rect", "roundRect", "ellipse", "star8", "wedgeRectCallout", "flowChartProcess", "bentConnector3"):
        assert '<a:prstGeom prst="%s">' % preset in _shape_xml(preset=preset), preset


def test_docx_形状_没给preset就画成矩形_且不许把脏值写进属性():
    """手写的计划（不带 `preset`）⇒ 画成矩形；脏值在**进门那一下**就被剔干净。

    🔴 判据**只钉这两条**：`preset` 没给 ⇒ `rect`；给的值先剔成字母数字。
    刻意**不钉**「认不出的名字也退回矩形」—— 那要在这边再养一份「哪个名字合法」的表，
    而它只会在「加了新形状忘了同步」这一点上出错（对着真用户出错）；
    这一位又**只有我们的客户端会填**（`elOf` 算好才发），所以那条路真机上走不到。
    """
    assert '<a:prstGeom prst="rect">' in _shape_xml(preset=None, variant="triangle"), "没给 preset ⇒ 矩形"
    assert '<a:prstGeom prst="rect">' in _shape_xml(preset=None), "连 variant 都没有 ⇒ 矩形"
    # ⚠️ 判据要**指名道姓**：整份 XML 里那句 `<wp:wrapNone/>` 也带 "None" 三个字母
    assert 'prst="None"' not in _shape_xml(preset=None), "别把 None 拼进属性值"
    # 脏值（引号 / 尖括号）**一个都不许漏进属性值** —— 那会当场拼出一份坏 XML
    dirty = _shape_xml(preset='x"><a:evil f="1')
    assert "<a:evil" not in dirty, "脏值不许漏进属性值"
    assert '<a:prstGeom prst="xaevilf1">' in dirty, "剔成字母数字（引号尖括号全掉）"


def test_docx_形状_调节值进a_avLst_且次序不许对调():
    """圆角矩形的 `adj`、标注尾巴的 `adj1`/`adj2` 都由客户端算好（`shapeAdjOf`）。

    🔴 `adj1`/`adj2` 在 Word 里一个管横向、一个管纵向 —— **对调之后尾巴指到镜像那一格**，
    而屏幕上只是「尾巴换个方向」，不像坏。
    """
    xml = _shape_xml(preset="roundRect", adj={"adj": 17000})
    assert '<a:gd name="adj" fmla="val 17000"/>' in xml, "圆角半径 = adj/1000（17% → 17000）"
    xml = _shape_xml(preset="wedgeRectCallout", adj={"adj1": 20000, "adj2": 80000})
    assert '<a:gd name="adj1" fmla="val 20000"/><a:gd name="adj2" fmla="val 80000"/>' in xml, "键序照客户端"
    # 阴性对照：没给调节值 ⇒ 空表（全用预置几何自带的缺省，比如星形的内半径）
    assert "<a:avLst/>" in _shape_xml(), "没给 adj ⇒ 空的 avLst"
    # 越界的调节值（尾巴拖得很长时 adj 会超出 0–100000，那是合法的）不许拼出读不懂的东西
    assert "val -25000" in _shape_xml(preset="wedgeRectCallout", adj={"adj1": -25000, "adj2": 200000})
    assert "nan" not in _shape_xml(preset="roundRect", adj={"adj": float("nan")}), "NaN 要挡在门外"


def test_docx_形状_填充与描边():
    """填充 / 描边那几位与画布同一套口径：无填充 = `a:noFill`，无边框 = `a:ln` 里 `a:noFill`。"""
    xml = _shape_xml(fill="#e8f0fe", color="#cc0000", weight=2)
    assert '<a:solidFill><a:srgbClr val="E8F0FE"/></a:solidFill>' in xml, "填充色"
    assert '<a:ln w="19050">' in xml, "2px 线宽 → 19050 EMU（1px = 9525）"
    assert '<a:srgbClr val="CC0000"/>' in xml, "描边色"
    assert "<a:noFill/><a:ln" in _shape_xml(), "没给 fill ⇒ 无填充（默认那一件就是）"
    assert "<a:ln><a:noFill/></a:ln>" in _shape_xml(lineStyle="none"), "线型「无」= 描边整条不画"


def test_docx_形状_线型四档():
    """实线 / 虚线 / 点线 / 双线：前三档是 `a:prstDash`，双线是 `a:ln@cmpd="dbl"`。"""
    assert "a:prstDash" not in _shape_xml(lineStyle="solid"), "实线不写 prstDash"
    assert '<a:prstDash val="dash"/>' in _shape_xml(lineStyle="dash")
    assert '<a:prstDash val="sysDot"/>' in _shape_xml(lineStyle="dot"), "点线是 sysDot（不是 dot）"
    dbl = _shape_xml(lineStyle="double")
    assert 'cmpd="dbl"' in dbl and "a:prstDash" not in dbl, "双线靠 cmpd，不靠 dash"


def test_docx_形状_箭头两端与三档大小():
    """箭头只有线条族有（计划带不带这两个布尔说了算），大小三档：sm / med / lg。"""
    xml = _shape_xml(preset="line", lineStyle="solid", tailEnd=True)
    assert '<a:tailEnd type="triangle" w="med" len="med"/>' in xml, "缺省 100% ⇒ med"
    assert "<a:headEnd" not in xml, "只给了一端 ⇒ 另一端一个字节都不写"
    xml = _shape_xml(preset="line", head=True, tailEnd=True, arrowSize=200)
    assert '<a:headEnd type="triangle" w="lg" len="lg"/>' in xml, "两端都有（headEnd 在 tailEnd 之前）"
    assert xml.index("<a:headEnd") < xml.index("<a:tailEnd"), "schema 的次序：headEnd 在前"
    assert '<a:tailEnd type="triangle" w="lg" len="lg"/>' in xml
    assert 'w="sm"' in _shape_xml(preset="line", tailEnd=True, arrowSize=50), "50% ⇒ sm"
    assert "<a:headEnd" not in _shape_xml(preset="line"), "没给箭头 ⇒ 一个都没有（阴性对照）"


def test_docx_形状_转角走a_xfrm_rot():
    """转过的那一件：`a:xfrm@rot`，单位 **1/60000 度**（与图片、转过的那几件同一套刻度）。"""
    assert '<a:xfrm rot="1800000">' in _shape_xml(angle=30), "30° × 60000"
    assert '<a:xfrm rot="0">' in _shape_xml(), "没转过 ⇒ 0（不是不写：这一件本来就要一个 xfrm）"


def test_docx_形状_框里的字进txbx_但线条族没有():
    """框里那行字：`wps:txbx` ＋ 字号 / 字色 / 对齐；**不跟着填充走、也不掉不透明度**。"""
    xml = _shape_xml(text="框里的字", textSize=20, textColor="#cc0000", textAlign="left")
    assert "<wps:txbx>" in xml and "框里的字" in xml, "字要在 w:txbxContent 里"
    assert '<w:sz w:val="30"/>' in xml, "20px → w:sz 30（半磅）"
    assert '<w:color w:val="CC0000"/>' in xml, "字色"
    assert '<w:jc w:val="left"/>' in xml, "对齐"
    assert "<wps:txbx>" not in _shape_xml(), "没给字 ⇒ 一个 txbx 都不写（阴性对照）"


def test_docx_形状_不透明度挂在填充与描边上():
    """`a:alpha` 只挂填充 / 描边用的那两个颜色，**框里的字不掉**（与画布那条口径一致：
    画布上那句 `opacity` 挂在图形那一层，框里那行字是单独一层）。"""
    xml = _shape_xml(fill="#e8f0fe", color="#333333", opacity=0.5, text="字", textColor="#cc0000")
    assert xml.count('<a:alpha val="50000"/>') == 2, "填充与描边各一个"
    assert '<w:color w:val="CC0000"/>' in xml, "字色照旧走 w:color"
    txbx = re.search(r"<wps:txbx>.*?</wps:txbx>", xml).group(0)
    assert "a:alpha" not in txbx, "框里的字不掉不透明度"
    assert "a:alpha" not in _shape_xml(fill="#e8f0fe"), "不透明 = 1 ⇒ 一个 alpha 都不写"


def test_docx_形状_页锚定取像素坐标():
    """位置：`wp:positionH/V relativeFrom="page"` ＋ `wp:posOffset`（EMU = px × 9525）——
    与转过的那几件同一个口径（`w:framePr` 那条路落不下来形状：它没有旋转位）。"""
    xml = _shape_xml(x=100, y=100)
    assert '<wp:positionH relativeFrom="page"><wp:posOffset>952500</wp:posOffset></wp:positionH>' in xml
    assert '<wp:positionV relativeFrom="page"><wp:posOffset>952500</wp:posOffset></wp:positionV>' in xml
    assert '<wp:extent cx="2286000" cy="1143000"/>' in xml, "框体长宽 = 没转过的那一份（240×120 px）"
    assert 'anchorCtr="0"' in _wsp(xml) and 'anchor="ctr"' in _wsp(xml), "框里的字垂直居中"


# ── Excel 出口（用户口径 2026-10-09：「导出 Word 后面添加导出 Excel」）─────────────
XLSX_PLAN = {
    "sheets": [
        {
            "name": "第1页",
            "widths": [8, 10, 10],
            "rows": [
                # 页眉 / 正文：**横跨整幅的合并行**（cs = 本页列数）—— 一页一张工作表之后，
                # 非表格的内容都这么摆（用户口径：「一页的内容要放一起按顺序放」）
                [{"t": "［页眉］XX 中学", "cs": 3}, None, None],
                [{"t": "一、成绩表", "cs": 3}, None, None],
                # 表格：就地铺它的合并网格（表头加粗、rowspan 保住）
                [{"t": "姓名", "head": True}, {"t": "科目", "head": True}, {"t": "分数", "head": True}],
                [{"t": "甲"}, {"t": "数学", "rs": 2}, {"t": "1. 第一步\n2. 第二步"}],
                [{"t": "乙"}, None, {"t": "88"}],
                [{"t": "［页脚］第 1 页 / 共 1 页", "cs": 3}, None, None],
            ],
        },
    ]
}

def test_xlsx_一页一张工作表_合并与换行都保住():
    """Excel 出口的判据（2026-10-09 改成**一页一张工作表**）：
    **打开导出的字节**核工作表名、横跨整幅的合并、表格自己的合并、以及换行与行高。

    ⚠️ 合并（`cs`/`rs`）是这条链唯一的真风险 —— 字面拆成二维数组会把合并拆散，
    表头横跨两列、左边一列竖跨三行，落到 Excel 里就成了错位的格子（而两边都不报错）。
    """
    import io as _io

    from openpyxl import load_workbook

    from office_service import canvas_xlsx

    wb = load_workbook(_io.BytesIO(canvas_xlsx.build(XLSX_PLAN)))
    assert wb.sheetnames == ["第1页"], wb.sheetnames
    ws = wb["第1页"]
    assert ws["A1"].value == "［页眉］XX 中学"
    assert ws["A3"].value == "姓名" and ws["A3"].font.bold, "表头要加粗"
    assert ws["B4"].value == "数学"
    merged = {str(r) for r in ws.merged_cells.ranges}
    assert "A1:C1" in merged, merged          # 横跨整幅的那一行
    assert "B4:B5" in merged, merged          # 表格自己的 rowspan
    assert "A6:C6" in merged, merged
    # 转义符/换行：真换行留住 + 打开换行（不然 Excel 只显示一行，用户看到的是被截断的表）
    assert ws["C4"].value == "1. 第一步\n2. 第二步"
    assert ws["C4"].alignment.wrap_text is True
    assert ws.row_dimensions[4].height > 15.0, "带换行的行要给高一点"


def test_xlsx_逐格对齐_计划里给了才落_缺省是左与顶():
    """用户口径 2026-10-10「单元格要支持独立编辑水平和垂直对齐方式」。

    计划里的 `ha`/`va` **只在非缺省时才有**（客户端那头的缺省是 左 / 顶）；没给就落到**画布
    那一套缺省**，而不是「不写让 Excel 自己定」—— Excel 自己的纵向缺省是**底**，与画布上
    「件贴在格子顶上」不一致，不写就成了「导出件与屏幕上不一样」而两边都不报错。
    """
    import io as _io

    from openpyxl import load_workbook

    from office_service import canvas_xlsx

    plan = {
        "sheets": [
            {
                "name": "对齐",
                "widths": [10, 10, 10],
                "rows": [
                    [{"t": "中中", "ha": "center", "va": "center"}, {"t": "右", "ha": "right"}, {"t": "底", "va": "bottom"}],
                    [{"t": "缺省"}],
                ],
            }
        ]
    }
    ws = load_workbook(_io.BytesIO(canvas_xlsx.build(plan)))["对齐"]
    assert (ws["A1"].alignment.horizontal, ws["A1"].alignment.vertical) == ("center", "center")
    assert ws["B1"].alignment.horizontal == "right"
    assert ws["B1"].alignment.vertical == "top", "没给 `va` 的格子也要明写纵向（缺省是顶，不是什么都不写）"
    assert ws["C1"].alignment.vertical == "bottom"
    assert (ws["A2"].alignment.horizontal, ws["A2"].alignment.vertical) == ("left", "top")
    assert ws["A2"].alignment.wrap_text is True


def _xlsx_ws(rows, name="表", widths=(10, 10, 10)):
    """一个只装这一撮格子的计划 → 打开导出的字节，把工作表递回来（下面几条共用）。"""
    import io as _io

    from openpyxl import load_workbook

    from office_service import canvas_xlsx

    plan = {"sheets": [{"name": name, "widths": list(widths), "rows": rows}]}
    return load_workbook(_io.BytesIO(canvas_xlsx.build(plan)))[name]


def test_xlsx_没有border键的格子落缺省那套细灰线():
    """用户口径 2026-10-11「做到类似 word 的功能」—— **一条线都不画**那一档的判据。

    这张表在画布上一个框线都没有（存量 `.ick`、或面板上选了「无」）⇒ Excel 这一面照旧落
    **这个出口从前的样子**（一格一条 1px 灰线）：表在 Excel 里没有线是看不出来的，这是
    这个出口**有意**与屏幕不同的一处，也是「老计划逐字节不变」那条闸。

    🔴 判据是「计划里**没有** `border` 这个键」，不是「`border` 是空的」—— 空字典是新客户端
    **明说「这一格不画线」**（下面那条），两者落到的东西必须不一样。
    """
    ws = _xlsx_ws([[{"t": "甲"}, {"t": "乙", "fill": "#fef3c7"}]])
    for a in ("A1", "B1"):
        bd = ws[a].border
        assert (bd.left.style, bd.right.style, bd.top.style, bd.bottom.style) == ("thin", "thin", "thin", "thin"), a
        assert bd.top.color.rgb == "FF808080", "缺省那套细灰线的颜色"
    # ⚠️ **底纹不算「有线」**：只设了底纹的格子照样落缺省灰线（两条路各自独立）
    assert ws["B1"].fill.fgColor.rgb == "FFFEF3C7"
    assert ws["B1"].fill.patternType == "solid"
    assert ws["A1"].fill.patternType is None, "没设底纹的格子不该有填充"


def test_xlsx_框线逐边以计划为准_没线的那条边明说不画():
    """逐边那一步：计划里 `border` 四条边**各自**说了算，`None` = **这条边明说不画**。

    ⚠️ 与 DOCX 那条出口不是一回事：那边 `border` 是**逐格覆盖**（没写的边由 `w:tblBorders`
    兜底）；Excel 的格子里没有「表级边框」这个容器 ⇒ 这边给的是**生效的那四条**，一条都不能少
    —— 少给一条就是「Excel 自己补一条」而两边都不报错。
    """
    ws = _xlsx_ws(
        [
            [
                {
                    "t": "甲",
                    "border": {
                        "top": {"style": "solid", "width": 2, "color": "#ff0000"},
                        "right": None,
                        "bottom": {"style": "double", "width": 1, "color": "#0000ff"},
                        "left": {"style": "dashed", "width": 1, "color": "#333333"},
                    },
                },
                {"t": "乙", "border": {"left": None, "right": {"style": "solid", "width": 4, "color": "#00ff00"}}},
            ]
        ]
    )
    a, b = ws["A1"].border, ws["B1"].border
    # 粗细是**名字**不是磅数：1px→thin、2px→medium、4px→thick（线型里 Excel 自己有的照搬）
    assert (a.top.style, a.top.color.rgb) == ("medium", "FFFF0000")
    assert a.right is None, "`None` = 这条边明说不画（不是「落缺省」）"
    assert a.bottom.style == "double"
    assert a.left.style == "dashed"
    assert b.right.style == "thick" and b.right.color.rgb == "FF00FF00"
    assert b.left is None
    # 计划里**没写**的那两条边 —— 这一格给的是「生效的那四条」，没写就是没有
    assert b.top is None and b.bottom is None


def test_xlsx_明说none的那条边也不画_与没写那条边一个样():
    """🔴 「这一条不要」的**两种写法**落到同一处：`None`（没写）与 `{"style": "none"}`
    （面板上按的「无」）—— 都是**这条边不画**。

    ⚠️ 判据是「`style == 'none'` **或** 宽 <= 0」，与画布同一条规矩（客户端 `lineOf`）。
    只认宽的话，面板上设成「无」（计划里给的是 `{"style":"none"}`、根本没有宽）会**照画一条
    实线** —— 用户按了「无」而 Excel 里还在，两边都不报错。`width: 0` 那一档同理（画布上
    把它也当「不画」）。
    """
    ws = _xlsx_ws(
        [
            [
                {
                    "t": "甲",
                    "border": {
                        "top": {"style": "none"},
                        "right": {"style": "solid", "width": 0},
                        "bottom": {"style": "solid", "width": 1, "color": "#333333"},
                        # 左：明说画线（阳性对照 —— 上面两条不是「一律没有」）
                        "left": {"style": "solid", "width": 2, "color": "#ff0000"},
                    },
                }
            ]
        ]
    )
    bd = ws["A1"].border
    assert bd.top is None, "`style:'none'` = 这条边不画"
    assert bd.right is None, "`width: 0` 也是不画（与画布的 `lineOf` 同一条）"
    assert bd.left is not None and bd.left.style == "medium", "阳性对照：写了线的照样落"
    assert bd.bottom is not None and bd.bottom.style == "thin"


def test_xlsx_底纹与斜线表头():
    """底纹 ⇒ `PatternFill`；斜线表头 ⇒ Excel 自己的单元格斜线（`diagonalDown`/`diagonalUp`）。

    ⚠️ 斜线**不算「有线」**：只画了一条斜线、一个框线都没有的表，照旧落缺省那套细灰线。
    那一笔的颜色借的是**这一格上边那条线**（客户端 `diagInkOf`），没有才轮到左边。
    """
    ws = _xlsx_ws(
        [
            [{"t": "斜", "diag": "tlbr", "diagColor": "#0000ff"}, {"t": "叉", "diag": "both", "diagColor": "#ff0000"}],
        ]
    )
    a, b = ws["A1"].border, ws["B1"].border
    assert a.diagonalDown is True and a.diagonalUp is False, "左上→右下"
    assert (a.diagonal.style, a.diagonal.color.rgb) == ("thin", "FF0000FF")
    assert b.diagonalDown is True and b.diagonalUp is True, "两条都要"
    # 没有框线 ⇒ 四条边仍是缺省那套细灰线
    assert a.top.style == "thin" and a.top.color.rgb == "FF808080"


def _xlsx_fill_of(raw: bytes, ref: str) -> str:
    """**Excel 真正读到的那一份**：某个格子的样式指向的填充（`<fill>` 那一段 XML）。

    ⚠️ 为什么要下到字节这一层：合并区里除左上角外的格子是 `MergedCell`，而 openpyxl 的
    **读取端**不把填充还给它们（`border` 会还）—— 拿对象判会得到一个**假的负数**
    （对象里没有、Excel 里明明有）。这条链上「合并 + 底纹」是唯一一处只能这么验的地方。
    表格线（`<c … s="N"/>` → `<cellXfs>` 第 N 个 → `fillId`）→ `<fills>` 第 fillId 个。
    """
    import re as _re
    import zipfile as _zip

    z = _zip.ZipFile(io.BytesIO(raw))
    styles = z.read("xl/styles.xml").decode()
    fills = _re.findall(r"<fill>.*?</fill>", styles, _re.S)
    # ⚠️ 只取**开标签**（`fillId` 在它身上）：`<xf/>` 与 `<xf>…<alignment/>…</xf>` 两种写法
    #    openpyxl 都会吐（带对齐的那一档有子元素），写死 `/>` 会一条都匹配不上。
    xfs = _re.findall(r"<xf [^>]*", _re.search(r"<cellXfs.*?</cellXfs>", styles, _re.S).group(0))
    idx = dict(_re.findall(r'<c r="([A-Z]+[0-9]+)"(?: s="([0-9]+)")?', z.read("xl/worksheets/sheet1.xml").decode()))
    at = int(idx.get(ref) or 0)  # 没写 `s` = 第 0 个（Excel 的缺省，没有填充）
    fill_id = int(_re.search(r'fillId="([0-9]+)"', xfs[at]).group(1))
    return fills[fill_id]


def test_xlsx_合并区里几个格子借锚点那一份框线与底纹():
    """合并区里除左上角外的格子是 `MergedCell` —— 边框与底纹要**借锚点那一份**补上，
    不然 Excel 里那一圈线/一块色是缺角的（内容倒是对的，所以这种错只能看出来）。
    """
    import io as _io

    from openpyxl import load_workbook

    from office_service import canvas_xlsx

    plan = {
        "sheets": [
            {
                "name": "合并",
                "widths": [10, 10],
                "rows": [
                    [
                        {
                            "t": "合计",
                            "cs": 2,
                            "fill": "#f2f2f2",
                            "border": {
                                "top": {"style": "solid", "width": 1, "color": "#ff0000"},
                                "right": {"style": "solid", "width": 1, "color": "#ff0000"},
                                "bottom": {"style": "solid", "width": 1, "color": "#ff0000"},
                                "left": {"style": "solid", "width": 1, "color": "#ff0000"},
                            },
                        },
                        None,
                    ]
                ],
            }
        ]
    }
    raw = canvas_xlsx.build(plan)
    ws = load_workbook(_io.BytesIO(raw))["合并"]
    assert "A1:B1" in {str(r) for r in ws.merged_cells.ranges}
    assert ws["A1"].border.top.color.rgb == "FFFF0000"
    assert ws["B1"].border.top.color.rgb == "FFFF0000", "被盖住的那一格也要有线，不然合并区那一圈缺角"
    assert "F2F2F2" in _xlsx_fill_of(raw, "A1")
    assert "F2F2F2" in _xlsx_fill_of(raw, "B1"), "底纹也要借锚点那一份（这一条只能读字节，见助手那条注释）"



def _docx_grid(raw: bytes, index: int = 0) -> list:
    """把导出的 docx 里第 `index` 张表**还原成网格**（含合并语义）。

    这是「合并有没有丢」的**裁判**：`w:gridSpan` = 跨列、`w:vMerge`（无 val）= 「接着上面那格」、
    `val="restart"` = 竖合并的锚点。还原之后的形状**与计划里的 `grid` 一模一样**
    （锚点 `{t,cs,rs}`、被盖住的位置是 `None`），所以「丢没丢」是一次 `==`，不用人去数。
    """
    import xml.etree.ElementTree as ET

    W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    root = ET.fromstring(zipfile.ZipFile(io.BytesIO(raw)).read("word/document.xml"))
    tbl = root.findall(".//" + W + "tbl")[index]

    rows: list = []       # 每格：('a', t, cs) 锚点 / ('c',) 竖合并的续格 / ('h',) 横着盖住
    for tr in tbl.findall(W + "tr"):
        row: list = []
        for tc in tr.findall(W + "tc"):
            tcpr = tc.find(W + "tcPr")
            cs, vm = 1, None
            if tcpr is not None:
                gs = tcpr.find(W + "gridSpan")
                if gs is not None:
                    cs = int(gs.get(W + "val") or 1)
                node = tcpr.find(W + "vMerge")
                if node is not None:
                    vm = node.get(W + "val") or "continue"
            text = "".join(t.text or "" for t in tc.iter(W + "t"))
            if vm == "continue":
                row.append(("c", "", cs))
            else:
                row.append(("a", text, cs, vm == "restart"))
        rows.append(row)

    # 展开成「每列一格」的网格：横着被盖住的位置记 `None`，**竖合并的续格先留着标记**
    # （算 `rs` 要用它；算完再归一成 `None`）
    grid: list = []
    for row in rows:
        cells: list = []
        for cell in row:
            cells.append(cell)
            if cell[0] != "c":
                cells.extend([None] * (cell[2] - 1))
        grid.append(cells)

    # 算 `rs`：锚点下面连着几个「竖合并续格」；顺便把续格归一成 `None`
    out: list = []
    for r, cells in enumerate(grid):
        line: list = []
        for cell in cells:
            if cell is None or (isinstance(cell, tuple) and cell[0] == "c"):
                line.append(None)
                continue
            _, text, cs, is_v = cell
            rs = 1
            if is_v:
                rr, cc = r + 1, len(line)
                while rr < len(grid) and cc < len(grid[rr]) and isinstance(grid[rr][cc], tuple) and grid[rr][cc][0] == "c":
                    rs += 1
                    rr += 1
            line.append({"t": text, **({"cs": cs} if cs > 1 else {}), **({"rs": rs} if rs > 1 else {})})
        out.append(line)
    return out


DOCX_MERGED_PLAN = {
    "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
    "elements": [
        {
            "kind": "table",
            "x": 40,
            "y": 60,
            "w": 500,
            "h": 200,
            "cols": 3,
            "grid": [
                [{"t": "考场安排", "cs": 3}, None, None],
                [{"t": "第一考场", "rs": 2}, {"t": "甲"}, {"t": "1"}],
                [None, {"t": "乙"}, {"t": "2"}],
                [{"t": "第二考场"}, {"t": "丙"}, {"t": "3"}],
            ],
        }
    ],
}


def test_docx_表格有字且合并不丢():
    """🔴 两条：**单元格里必须有字**（用户口径 2026-10-09：「导出的 word 表格是空的」）、
    **合并一格不丢**（同日：「表格合并也不能丢」）。

    空表的根因：`w:tc` 里直接塞 `w:r` —— OOXML 规定单元格里装**块级**元素，
    于是 Word/WPS 按空单元格渲染，文档照样能开、一个字都不报。
    """
    from docx import Document

    from office_service import canvas_docx

    raw = canvas_docx.build(DOCX_MERGED_PLAN)
    d = Document(io.BytesIO(raw))
    assert len(d.tables) == 1
    tb = d.tables[0]
    assert len(tb.rows) == 4 and len(tb.columns) == 3
    assert tb.rows[0].cells[0].text.strip() == "考场安排", "表头那个字没落进去"
    assert tb.rows[1].cells[1].text.strip() == "甲"

    # 合并：把导出的字节**还原成网格**，与计划逐格比（锚点文字、cs、rs、盖住的位置全都要对上）
    assert _docx_grid(raw) == DOCX_MERGED_PLAN["elements"][0]["grid"]

    import zipfile

    xml = zipfile.ZipFile(io.BytesIO(raw)).read("word/document.xml").decode("utf-8")
    assert xml.count("<w:gridSpan") == 1, "跨列要写 w:gridSpan"
    assert "<w:vMerge w:val=\"restart\"/>" in xml and "<w:vMerge/>" in xml, "竖合并的锚点与续格都要写"



DOCX_ALIGN_PLAN = {
    "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
    "elements": [
        {
            "kind": "table",
            "x": 40,
            "y": 60,
            "w": 400,
            "h": 120,
            "cols": 2,
            "grid": [
                [{"t": "居中", "jc": "center", "va": "center"}, {"t": "缺省"}],
                [{"t": "靠右", "jc": "right"}, {"t": "靠底", "va": "bottom"}],
            ],
        }
    ],
}


def test_docx_逐格对齐_水平落wjc纵向落wvAlign():
    """用户口径 2026-10-10「单元格要支持独立编辑水平和垂直对齐方式，合并后扣单元格也同理」。

    两头都要钉：**设了的真落进 OOXML**（横向 `w:pPr/w:jc`、纵向 `w:tcPr/w:vAlign`），
    **没设的一个字都不多**（老计划里连这两个键都没有 ⇒ 那一段连 `w:pPr` 都不出现）。
    ⚠️ 次序照 schema：`vAlign` 在 `tcW/gridSpan/vMerge` **之后**（`w:tcPr` 的子元素顺序是规定的，
    排错了 Word/WPS 会拒开整份文档）。

    裁判用 **python-docx 的两个枚举**（真语义），不用字符串：`cell.vertical_alignment` 与
    `paragraph.alignment` —— 自己拼字符串比对的话，写错位置但拼对了也是绿的。
    """
    import zipfile

    from docx import Document
    from docx.enum.table import WD_ALIGN_VERTICAL
    from docx.enum.text import WD_PARAGRAPH_ALIGNMENT

    from office_service import canvas_docx

    raw = canvas_docx.build(DOCX_ALIGN_PLAN)
    tb = Document(io.BytesIO(raw)).tables[0]

    # 纵向：中 / 底 / 缺省（缺省那两格**什么都不写**，读出来是 None = 顶）
    assert tb.rows[0].cells[0].vertical_alignment == WD_ALIGN_VERTICAL.CENTER
    assert tb.rows[1].cells[1].vertical_alignment == WD_ALIGN_VERTICAL.BOTTOM
    assert tb.rows[0].cells[1].vertical_alignment is None
    # 横向：中 / 右 / 缺省
    assert tb.rows[0].cells[0].paragraphs[0].alignment == WD_PARAGRAPH_ALIGNMENT.CENTER
    assert tb.rows[1].cells[0].paragraphs[0].alignment == WD_PARAGRAPH_ALIGNMENT.RIGHT
    assert tb.rows[0].cells[1].paragraphs[0].alignment is None

    xml = zipfile.ZipFile(io.BytesIO(raw)).read("word/document.xml").decode("utf-8")
    assert xml.count("<w:vAlign") == 2, "只有设过的两格该写 vAlign"
    assert xml.count("<w:jc") == 2, "只有设过的两格该写 jc"
    # 次序：`vAlign` 紧跟 `tcW`（就在 tcPr 里），不是跑到 `w:p` 那边去
    import re

    assert re.search(r"<w:tcPr><w:tcW [^>]*/><w:vAlign w:val=\"center\"/></w:tcPr>", xml), "vAlign 的位置或写法不对"
    # 缺省那两格的段落里**连 `w:pPr` 都没有**（老计划逐字节不变的判据）：
    # 带 jc 的是 `<w:p><w:pPr>…`、不带的正是 `<w:p><w:r>…`，各两处
    assert xml.count("<w:p><w:pPr><w:jc") == 2
    assert xml.count("<w:p><w:r>") == 2, "没设对齐的格子不该多出 w:pPr"


DOCX_FORMULA_PLAN = {
    "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
    "elements": [
        {
            "kind": "table",
            "x": 40,
            "y": 60,
            "w": 400,
            "h": 80,
            "cols": 2,
            "grid": [
                [
                    {"t": "绝缘手套", "segs": [{"kind": "text", "value": "绝缘手套"}]},
                    {"t": "≥ 10m²", "segs": [{"kind": "text", "value": "≥ "}, {"kind": "math", "value": " 10m^{{2}} "}]},
                ]
            ],
        }
    ],
}


def test_docx_单元格里的公式落成真公式而不是丢掉():
    """🔴 单元格里的 `$…$` **要落成 OMML 公式**（Word 里是能编辑的公式对象），**不能丢**。

    2026-10-09 真机：那一格在 docx 里只剩 `≥ `，公式那一段没了 —— 查下来**不是转换器坏了**
    （`latex_omml.to_omml` 对 `10m^{{2}}` 照样出 `m:sSup`），而是**我的裁判只读 `w:t`**、
    读不到 `m:t`。这条判据盯的是"公式真的在"：`m:oMath` 要在，且**文字那半段也要在**。
    """
    import zipfile

    from docx import Document

    from office_service import canvas_docx

    raw = canvas_docx.build(DOCX_FORMULA_PLAN)
    xml = zipfile.ZipFile(io.BytesIO(raw)).read("word/document.xml").decode("utf-8")
    assert "<m:oMath>" in xml, "公式没落成 OMML（被丢了）"
    assert "10m" in xml and "≥ " in xml, "公式旁边的文字也要在"
    tb = Document(io.BytesIO(raw)).tables[0]
    assert tb.rows[0].cells[0].text.strip() == "绝缘手套"
    # `m:t` 里的字（公式那半段）——裁判读不到它，所以单独钉一次
    import xml.etree.ElementTree as ET

    M = "{http://schemas.openxmlformats.org/officeDocument/2006/math}"
    math_text = "".join(t.text or "" for t in ET.fromstring(xml).iter(M + "t"))
    assert "10m" in math_text and "2" in math_text, math_text

DOCX_SIZES_PLAN = {
    "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
    "elements": [
        {
            "kind": "table",
            "x": 40,
            "y": 60,
            "w": 400,
            "h": 200,
            "cols": 3,
            # 第一格跨两列（合并）⇒ 它的 `w:tcW` 必须是**所跨两列之和**，不是「列宽 × 2」
            "grid": [
                [{"t": "甲", "cs": 2}, None, {"t": "乙"}],
                [{"t": "丙"}, {"t": "丁"}, {"t": "戊"}],
            ],
            "colWpx": [200, 100, 100],
            "rowHpx": [90, 30],
        }
    ],
}


def test_docx_逐列宽与逐行高_落进gridCol和trHeight():
    """用户口径 2026-10-10「单元格宽高要支持设置占比行或列」。

    两头都要钉：

    · **设了真落进去**：逐列 `w:gridCol` 各不相同、`w:tblW` = 各列之和、跨列格的 `w:tcW` =
      **所跨各列之和**（不是「首列宽 × 跨度」—— 占比不均时那个数是错的）、逐行
      `<w:trPr><w:trHeight w:hRule="atLeast"/>`。
      ⚠️ `atLeast` 不是 `exact`：我们的行高是「按占比分 + 每行不低于内容所需」，
      `exact` 会把内容截掉。
    · 🔴 **`w:trPr` 必须在所有 `w:tc` 之前**（`w:tr` = `w:tblPrEx? w:trPr? w:tc+`）——
      次序错了 Word 直接判文件坏，而且这里**照不出错**：文档照样拼得出来。
    """
    import re

    from docx import Document

    raw = canvas_docx.build(DOCX_SIZES_PLAN)
    xml = zipfile.ZipFile(io.BytesIO(raw)).read("word/document.xml").decode("utf-8")

    # 逐列：200/100/100 px → 3000/1500/1500 twips
    assert xml.count('<w:gridCol w:w="3000"/>') == 1
    assert xml.count('<w:gridCol w:w="1500"/>') == 2, "逐列宽没落进 gridCol（还是均分？）"
    # 表宽 = 各列之和（6000 = 400px）
    assert '<w:tblW w:w="6000" w:type="dxa"/>' in xml
    # 跨两列那格 = 3000 + 1500
    assert re.search(r'<w:tcW w:w="4500" w:type="dxa"/><w:gridSpan w:val="2"/>', xml), \
        "合并格的 tcW 不是所跨各列之和"
    # 逐行高：90/30 px → 1350/450 twips，且 `atLeast`
    assert xml.count('<w:trPr><w:trHeight w:val="1350" w:hRule="atLeast"/></w:trPr>') == 1
    assert xml.count('<w:trPr><w:trHeight w:val="450" w:hRule="atLeast"/></w:trPr>') == 1

    # 次序：`w:trPr` 在 `w:tc` 之前（两行都查）
    for m in re.finditer(r"<w:tr>.*?</w:tr>", xml, re.S):
        seg = m.group(0)
        assert seg.index("<w:trPr>") < seg.index("<w:tc>"), "w:trPr 排到 w:tc 后面了"

    # 语义那一头：python-docx 读出来的格子宽 = 1500 twips（×635 EMU）
    tb = Document(io.BytesIO(raw)).tables[0]
    assert tb.rows[1].cells[2].width == 1500 * 635
    assert len(tb.columns) == 3


def test_docx_没设占比时逐列仍均分_且一行trPr都不写():
    """**阴性对照**（老计划逐字节不变的判据）：计划里没有 `colWpx`/`rowHpx` 时，
    逐列宽仍是从前的均分数、`w:trPr` 一个都不出现 —— 老表在 Word 里的样子**一个字节都没变**。"""
    import re

    raw = canvas_docx.build(DOCX_MERGED_PLAN)
    xml = zipfile.ZipFile(io.BytesIO(raw)).read("word/document.xml").decode("utf-8")
    # 500px / 3 列 ⇒ 均分 = 2500 twips，逐列都一样
    assert set(re.findall(r'<w:gridCol w:w="(\d+)"/>', xml)) == {"2500"}, "没设占比却走了逐列那条路"
    assert "<w:trPr>" not in xml, "没设行高却写了 trPr"


def test_docx_布局网格一条tcBorders都不写_字号仍是缺省():
    """**阴性对照**：布局网格（只有 `t`）在 Word 里的样子 —— 一条 `w:tcBorders` 都不写
    （逐格那份会盖过整表那套）、字号仍是缺省的 14px（`w:sz` 21）。"""
    raw = canvas_docx.build(DOCX_MERGED_PLAN)
    xml = zipfile.ZipFile(io.BytesIO(raw)).read("word/document.xml").decode("utf-8")
    assert "<w:tcBorders>" not in xml, "逐格边框写出来了（会盖掉整表那套）"
    assert '<w:sz w:val="21"/>' in xml, "缺省字号被动过"


# ---------------------------------------------------------------------------
# 表格做成 Word 那样（用户口径 2026-10-11）——
# 框线 / 底纹 / 逐边内边距 / 斜线表头 / 表头跨页重复 / 格里的非文字件。
#
# 🔴 **2026-10-11 起 `_table_el` 是主路径**（从前只在防御路径上）：客户端的 `elOf` 直接发
#    `kind:'table'`，格里的件住在 `grid[r][c].c` 里（一串计划件，坐标是**格内**的）。
#    上面那几条 `DOCX_MERGED_PLAN`（只有 `t`、没有 `border` 键）留着当
#    「**老计划逐字节不变**」的阴性对照 —— 两条路都得活着，但只有一条是主路。
# ---------------------------------------------------------------------------

# 1×1 真 PNG（`_image_el` 只做 base64 解码，不校验像素；用真图免得日后加校验时这条先红）
_PX1 = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


def _rich_plan(**table_over):
    """一张 2×2 的**新式**表（主路径）：表头行 + 底纹 + 斜线 + 逐格内边距 + 覆盖边框 +
    格里的文字/图片/嵌套表，一次把新加的几样全喂进去。"""
    table = {
        "kind": "table",
        "x": 40,
        "y": 60,
        "w": 400,
        "h": 200,
        "cols": 2,
        "grid": [
            [
                {
                    "cs": 2,
                    "fill": "FFF2CC",
                    "diag": "tlbr",
                    "diagColor": "#c00000",
                    "pad": {"t": 2, "l": 4, "b": 6, "r": 8},
                    # 🔴 四条边**全给**：`None` = 这条边明说不画（与「没这个键」不是一回事）
                    "border": {
                        "top": {"style": "double", "width": 3, "color": "#c00000"},
                        "left": None,
                        "bottom": None,
                        "right": None,
                    },
                    "c": [
                        {
                            "kind": "text", "x": 0, "y": 0, "w": 100, "h": 20,
                            "runs": [{"text": "考场安排"}], "tier": "body",
                        }
                    ],
                },
                None,
            ],
            [
                {"c": [{"kind": "image", "x": 2, "y": 3, "w": 60, "h": 40, "src": _PX1}]},
                {
                    "c": [
                        {
                            "kind": "table", "x": 0, "y": 0, "w": 100, "h": 40, "cols": 1,
                            "grid": [[{"t": "里层"}]],
                        }
                    ]
                },
            ],
        ],
        "colWpx": [200, 200],
        "rowHpx": [40, 60],
        "border": {
            "outer": {"style": "solid", "width": 2, "color": "#333333"},
            "inner": {"style": "dotted", "width": 1, "color": "#999999"},
        },
        "pad": {"t": 3, "r": 3, "b": 3, "l": 3},
        "headRows": 1,
    }
    table.update(table_over)
    return {"paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}, "elements": [table]}


def _flow_plan(**table_over):
    """`_rich_plan` **把格里的坐标摘掉** ⇒ 走老那条**流式**路（2026-10-10 及更早的计划）。

    🔴 两条路的判据就是「格里的件带不带坐标」（`canvas_docx._at_cell`）：带的走
    `_cell_body_at`（按坐标落），不带的走 `_cell_body`（按数组顺序往下流）。
    `w:tcMar` / `w:vAlign` 只对**流那条路**有意义 —— 定位那条路的坐标里已经含着了
    （见客户端 `cellBlockListOf`），所以钉那两样的测试得走这条。
    """
    p = _rich_plan(**table_over)
    for row in p["elements"][0]["grid"]:
        for cell in row:
            for b in (cell or {}).get("c") or []:
                b.pop("x", None)
                b.pop("y", None)
    return p


def _doc_xml(plan) -> str:
    """计划 → `word/document.xml`（次序那几条只能按下标断言，得看 XML 原文）。"""
    return _docx_xml(canvas_docx.build(plan))


def test_docx_表级框线_外框与内线各落一档():
    """用户口径 2026-10-11「框线回来 + 导出成真 Word 表」。

    `w:tblBorders` 的六条：`top/left/bottom/right` 吃**外框**、`insideH/insideV` 吃**内线**。
    ⚠️ 2px → `w:sz="12"`、1px → `w:sz="6"`（`w:sz` 是**八分之一磅**）。
    """
    xml = _doc_xml(_rich_plan())
    b = re.search(r"<w:tblBorders>.*?</w:tblBorders>", xml).group(0)
    for s in ("top", "left", "bottom", "right"):
        assert '<w:%s w:val="single" w:sz="12" w:color="333333"/>' % s in b, (s, b)
    for s in ("insideH", "insideV"):
        assert '<w:%s w:val="dotted" w:sz="6" w:color="999999"/>' % s in b, (s, b)


def test_docx_边框键在但缺一档_那一档是nil而不是缺省():
    """🔴 **「没有 `border` 这个键」与「`border` 里没有 `outer`」是两件事** —— 判据是 `in`。

    · 没有键 = 老计划 ⇒ 落到缺省的 1px 实线（那时画布上就是这个样子）；
    · 有键但缺 `outer` = 新客户端**明说不画** ⇒ `w:val="nil"`。

    少了这一条，用户把边框设成「无」之后导出件里**反而长回一圈线**，而两边都不报错。
    """
    # ① 老计划（没有 `border` 键）：缺省那条 1px 实线
    legacy = _rich_plan()
    legacy["elements"][0].pop("border")
    b = re.search(r"<w:tblBorders>.*?</w:tblBorders>", _doc_xml(legacy)).group(0)
    assert '<w:top w:val="single" w:sz="6" w:color="333333"/>' in b

    # ② 新计划但两档都不给：一条实线都不该有
    empty = _rich_plan(border={})
    b = re.search(r"<w:tblBorders>.*?</w:tblBorders>", _doc_xml(empty)).group(0)
    assert b.count('w:val="nil"') == 6, "「明说不画」被当成了「没给」"


def test_docx_底纹落wshd_且只在设过的那一格():
    """`cell.fill` ⇒ `w:tcPr/w:shd`。**没设的格子一个字节都不写**（不是写一个白底）。"""
    xml = _doc_xml(_rich_plan())
    assert xml.count("<w:shd ") == 1, "底纹写了不止一格"
    assert '<w:shd w:val="clear" w:color="auto" w:fill="FFF2CC"/>' in xml

    # 白名单：写不进 OOXML 的颜色（颜色名 / rgba）宁可**这条悄悄不画**，也不能塞进 XML
    bad = _rich_plan()
    bad["elements"][0]["grid"][0][0]["fill"] = "rgba(0,0,0,.1)"
    assert "<w:shd " not in _doc_xml(bad), "非 6 位十六进制也写进去了（Word 会判文件坏）"


def test_docx_内边距逐边落tcMar与tblCellMar():
    """用户口径 2026-10-11「单元格内边距」（逐边）。

    表级那一份落 `w:tblCellMar`，逐格覆盖落 `w:tcMar`。
    ⚠️ 次序照 schema：`top → left → bottom → right`；单位 twips（1px = 15）。
    """
    xml = _doc_xml(_flow_plan())
    # 表级：四边都是 3px ⇒ 45 twips
    assert '<w:tblCellMar><w:top w:w="45" w:type="dxa"/><w:left w:w="45" w:type="dxa"/>' \
           '<w:bottom w:w="45" w:type="dxa"/><w:right w:w="45" w:type="dxa"/></w:tblCellMar>' in xml
    # 逐格（表头那格）：2/4/6/8 px ⇒ 30/60/90/120 twips，次序是 top→left→bottom→right
    assert '<w:tcMar><w:top w:w="30" w:type="dxa"/><w:left w:w="60" w:type="dxa"/>' \
           '<w:bottom w:w="90" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>' in xml
    assert xml.count("<w:tcMar>") == 1, "没设逐格内边距的格子也写了 tcMar"

    # 阴性对照：表级与逐格都**不给 `pad`** ⇒ 两个标签都不出现（老计划逐字节不变）
    bare = _flow_plan(pad=None)
    bare["elements"][0]["grid"][0][0].pop("pad")
    xml2 = _doc_xml(bare)
    assert "<w:tblCellMar>" not in xml2 and "<w:tcMar>" not in xml2


def test_docx_逐格覆盖边框只在有差时写_且四条边全给():
    """🔴 **逐格 `w:tcBorders` 只在「与表级有差」时才写**（老规矩：逐格那份会**盖过**
    `w:tblBorders` —— 无脑逐格写一发，整表那套线会被逐格那条 `single` 当场盖回来）。

    写的时候**四条边全给**：`None` 那些落 `w:val="nil"` —— 只给「有线的」那几条的话，
    这一格自己写死的「不画」就当不上话、表级那条线会从缝里漏出来。
    """
    xml = _doc_xml(_rich_plan())
    assert xml.count("<w:tcBorders>") == 1, "只有表头那一格与表级有差，别的格不该写"
    tb = re.search(r"<w:tcBorders>.*?</w:tcBorders>", xml).group(0)
    assert '<w:top w:val="double" w:sz="18" w:color="c00000"/>' in tb
    assert tb.count('w:val="nil"') == 3, "另外三条边没写「明说不画」"

    # 阴性对照：把那一格的覆盖**与斜线**都去掉 ⇒ 一条 `w:tcBorders` 都不写
    # （⚠️ 只去 `border` 是不够的：斜线也住在这个标签里，两条路都得撤掉才看得出「有没有差」这条闸）
    plain = _rich_plan()
    plain["elements"][0]["grid"][0][0].pop("border")
    plain["elements"][0]["grid"][0][0].pop("diag")
    assert "<w:tcBorders>" not in _doc_xml(plain)


def test_docx_斜线表头落tl2br_颜色跟着那一格的线():
    """`cell.diag` ⇒ `w:tcBorders` 里的 `w:tl2br`（OOXML 里画得出对角线的**唯一**地方）。

    颜色跟**这一格生效的那条线**走（客户端算好的 `diagColor`，与画布 `diagHtml` 同一份判据）
    —— 斜线不该自己发明一个颜色。
    """
    xml = _doc_xml(_rich_plan())
    assert '<w:tl2br w:val="single" w:sz="6" w:color="c00000"/>' in xml

    # 另一头：`trbl` 落 `w:tr2bl`、`both` 两条都落、不给 `diag` 一条都不落
    for d, n in (("trbl", 1), ("both", 2), (None, 0)):
        p = _rich_plan()
        cell = p["elements"][0]["grid"][0][0]
        if d:
            cell["diag"] = d
        else:
            cell.pop("diag")
        x = _doc_xml(p)
        assert x.count("<w:tl2br") + x.count("<w:tr2bl") == n, (d, n)
        assert x.count("<w:tr2bl") == (1 if d in ("trbl", "both") else 0)


def test_docx_表头行落tblHeader_且在trHeight之后():
    """用户口径 2026-10-11「表头跨页重复」：前 `headRows` 行落 `w:trPr/w:tblHeader`。

    🔴 **次序两处都要对**：`w:trPr` 在**所有 `w:tc` 之前**（`w:tr` = `w:tblPrEx? w:trPr? w:tc+`）、
    `w:tblHeader` 在 `w:trHeight` **之后**（`w:trPr` 内部也是规定死的）。排错了 Word 判文件坏，
    而这里**照不出错**（文档照样拼得出来）。
    """
    xml = _doc_xml(_rich_plan())
    assert xml.count("<w:tblHeader/>") == 1, "表头只该是第一行"
    trs = re.findall(r"<w:tr>.*?</w:tr>", xml, re.S)
    assert "<w:tblHeader/>" in trs[0] and "<w:tblHeader/>" not in trs[1]
    # 次序：`trHeight` 在 `tblHeader` 之前，且 `w:trPr` 整段在第一个 `w:tc` 之前
    assert trs[0].index("<w:trHeight") < trs[0].index("<w:tblHeader")
    assert trs[0].index("</w:trPr>") < trs[0].index("<w:tc>")

    # 缺省（不给 / 0）：一行都不写 —— 老计划逐字节不变
    assert "<w:tblHeader/>" not in _doc_xml(_rich_plan(headRows=0))
    assert "<w:tblHeader/>" not in _doc_xml(_rich_plan(headRows=None))
    # 脏数据（比行数还大）夹到行数：不至于把整张表都当表头
    assert _doc_xml(_rich_plan(headRows=99)).count("<w:tblHeader/>") == 2


def test_docx_格子里的件走同一个渲染器_且绝对定位一概摘掉():
    """🔴 **格里的件与顶层件走同一个 `_render_el`**（另写一份「格子版」的话，行内格式 /
    公式 / 图片 / 嵌套表这几条路会立刻分家，而两边都不报错）。

    🔴 **绝对定位一概摘掉**：格子里没有「把这一件钉在纸面某处」这回事 —— 留着 `w:framePr`
    要么被 Word 当成页面锚定（件跑出格子、飘到纸的另一头），要么直接判文件坏；
    而 `w:tblpPr`（浮动表定位）在**嵌套表**上**根本不允许**，它只能给最外层那张。
    """
    raw = canvas_docx.build(_rich_plan())
    xml = _docx_xml(raw)

    # 最外层那张表**要有** `w:tblpPr`（表格的绝对定位就是它）
    assert xml.count("<w:tblpPr ") == 1, "最外层那张浮动表定位没写"
    # 格里的图：`w:drawing` 落在 `w:tc` **里面**
    assert "<w:drawing>" in xml
    tc_with_img = next(m for m in re.findall(r"<w:tc>.*?</w:tc>", xml, re.S) if "<w:drawing>" in m)
    assert "<w:framePr" not in tc_with_img, "格里的图还带着段落级绝对定位"
    # 格里的嵌套表：真的是一张 `<w:tbl>` + `w:tblGrid`，而且**没有** `w:tblpPr`
    inner = next(m for m in re.findall(r"<w:tc>.*?</w:tc>", xml, re.S) if "<w:tblGrid>" in m)
    assert "<w:tblGrid>" in inner and "里层" in inner
    # 两层结构：外层一张 + 里层一张（`w:tblpPr` 只该出现在最外层）
    assert xml.count("<w:tbl>") == 2

    # 🔴 `w:tc` 里**必须有 `w:p`**：末尾那一块是嵌套表时补一个空段
    #    （不补的代价是 Word/WPS 把整格当空的 —— 2026-10-09 用户报过「导出的表格是空的」）
    assert re.search(r"</w:tbl><w:p/></w:tc>", xml), "嵌套表后面没补空段"

    # python-docx 真读一遍（真语义，不是字符串）：外层就一张表、合并真落下去、格里的字在
    from docx import Document

    d = Document(io.BytesIO(raw))
    assert len(d.tables) == 1, "嵌套表被当成了顶层表"
    assert d.tables[0].rows[0].cells[0].text.strip() == "考场安排"


def test_docx_格里件的文字在格内_纸面上不再另发一份():
    """🔴 **阴性对照**：「格里的件摊到纸面上」与「整件进计划」两条路并存的话，
    同一句话在 Word 里**印两遍**（一遍在表格里、一遍浮在纸面上），而两边都不报错。

    判据：全文里那句话**只出现一次**，且没有任何 `w:framePr`。
    """
    plan = _rich_plan(
        grid=[
            [{"c": [{"kind": "text", "x": 0, "y": 0, "w": 100, "h": 20,
                     "runs": [{"text": "只此一份"}], "tier": "body"}]}],
            [{"t": "第二行"}],
        ],
        cols=1, colWpx=[400], rowHpx=None, headRows=None, pad=None, border=None,
    )
    xml = _doc_xml(plan)
    assert xml.count("只此一份") == 1, "这句话印了两遍（格内一份 + 纸面一份）"
    # 格里的件**不带**段落级绝对定位（顶层那些件才有）
    assert "<w:framePr" not in xml


def test_docx_tcPr子元素次序照schema():
    """🔴 `w:tcPr` 的子元素次序是 schema 规定死的：
    `tcW → gridSpan → vMerge → tcBorders → shd → tcMar → vAlign`。

    排错了 Word 直接判文件坏，而在这里**照不出错**（文档照样拼得出来、LibreOffice 多半还能打开）
    —— 所以直接按**下标**断言这一串。
    """
    plan = _flow_plan()
    # 让第一格把七样全带上（`vMerge` 得靠 `rs` 才出现）
    plan["elements"][0]["grid"][0][0]["rs"] = 2
    plan["elements"][0]["grid"][0][0]["va"] = "bottom"
    xml = _doc_xml(plan)
    tc_pr = re.search(r"<w:tcPr>.*?</w:tcPr>", xml, re.S).group(0)
    order = ["<w:tcW", "<w:gridSpan", "<w:vMerge", "<w:tcBorders", "<w:shd", "<w:tcMar", "<w:vAlign"]
    at = [tc_pr.index(t) for t in order]
    assert at == sorted(at), "w:tcPr 子元素次序排错了：%s" % tc_pr

    # `w:tblPr` 同理：`tblpPr → tblW → tblBorders → tblCellMar`
    tbl_pr = re.search(r"<w:tblPr>.*?</w:tblPr>", xml, re.S).group(0)
    t_at = [tbl_pr.index(t) for t in ("<w:tblpPr", "<w:tblW", "<w:tblBorders", "<w:tblCellMar")]
    assert t_at == sorted(t_at), "w:tblPr 子元素次序排错了：%s" % tbl_pr


def test_docx_跨页拆出来的两张表_各自锚到自己那页_第二张首行带tblHeader():
    """跨页拆表（客户端 `i-canvas-table.ts` 的 `splitTableByRows`）在导出件里的样子。

    🔴 **跨页是客户端拆的**（`w:tblpPr` 是浮动表，而 `w:tblHeader` 在浮动表上各版本 Word
    行为不一致）—— 所以到计划这一层就已经是**两张独立的地表**了：各自 `w:tblpPr` 锚到自己
    那页的坐标；第二张的表头行是**克隆出来的真格子**（不是一个「重复表头」的开关），
    它自己带着 `headRows` ⇒ 首行落 `w:tblHeader`。
    ⚠️ 这里钉的是「两张表各画各的」这条口径；**切在哪儿**是客户端的活（那边有单测）。
    """

    def one(y, rows, head):
        return {
            "kind": "table", "x": 40, "y": y, "w": 400, "h": 40 * len(rows), "cols": 1,
            "grid": [[{"t": t}] for t in rows], "colWpx": [400], "rowHpx": [40] * len(rows),
            "pad": None, "border": None, **({"headRows": head} if head else {}),
        }

    plan = {
        "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
        "elements": [one(60, ["表头", "一", "二"], 1), one(760, ["表头", "三"], 1)],
    }
    xml = _doc_xml(plan)
    assert xml.count("<w:tbl>") == 2, "拆出来的两块各自是一张真表"
    assert xml.count("<w:tblpPr ") == 2, "两块各自锚到自己那页（不是叠在同一处）"
    # 各自的锚点坐标就是各自计划件上的 `y`（px → twips ×15）
    assert re.findall(r'w:tblpY="(\d+)"', xml) == [str(60 * 15), str(760 * 15)]
    # 第二张的表头是克隆出来的**真格子**（不是一个开关）：两处都有那句字，且各带一个 `w:tblHeader`
    assert xml.count("表头") == 2
    assert xml.count("<w:tblHeader/>") == 2
    trs = re.findall(r"<w:tr>.*?</w:tr>", xml, re.S)
    assert len(trs) == 5  # 3 行 + 2 行
    assert "<w:tblHeader/>" in trs[0] and "<w:tblHeader/>" in trs[3]
    assert "<w:tblHeader/>" not in trs[1] and "<w:tblHeader/>" not in trs[2]
    # python-docx 真读一遍：两张顶层表、四句正文都在
    from docx import Document

    d = Document(io.BytesIO(canvas_docx.build(plan)))
    assert len(d.tables) == 2
    assert d.tables[1].rows[0].cells[0].text.strip() == "表头"


def test_docx_文字元素的所见即所得三件_字体_缺省行距_中西文自动间距():
    """用户口径 2026-10-11「导出 word 后的字体/行距都不是所见所得，有许多换行了还有的重叠了，
    但 ick 中是正常的」。这一条钉的就是那三件（画布那边的出处：`ocr-html.ts` 的 `.blk` +
    `i-canvas-text-flow.ts` 的 `TEXT_LINE_RATIO`）：

    · **字体** `w:rFonts` —— 一个都不写的话跟着**引擎的缺省**走（Word 走主题字体、WPS 这台
      恰好挑中宋体）⇒「在这台机器上看着对」；
    · **缺省行距** `w:spacing w:line w:lineRule="atLeast"` = **倍数 × 字号**（px → twips ×15）；
      🔴 `auto` 那一档**不能用**：它的倍数是「× **字体自己的**单倍行距」，实测 1.45 排出
      21.6pt，而画布是 15.2pt（改前就是这个症状）；`exact` 更不能用（死高，分式当场裁掉）；
    · **中西文自动间距关掉** —— Word 缺省是**开**的，而画布（HTML）根本没有这一层，
      宽度一多就多折一行（用户看到的「换行了」）。
    """
    paper = {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}
    body = {
        "kind": "text", "tier": "body", "x": 56, "y": 100, "w": 400, "h": 60,
        "text": "正文", "runs": [{"text": "正文"}],
    }
    xml = _doc_xml({
        "paper": paper,
        "elements": [
            body,
            # 用户自己填了 2 倍行距 ⇒ 走填的那个（2 × 14px = 28px = 420 twips）
            {**body, "y": 200, "lh": 2.0},
        ],
    })
    # ① 字体：每一段 `w:r` 与**段落标记**（`w:pPr/w:rPr`）都指到宋体那一对
    assert xml.count('w:ascii="SimSun" w:hAnsi="SimSun" w:eastAsia="宋体"') == 4, xml
    # ② 行距：缺省走画布那个 1.45（14px × 1.45 = 20.3px → 304 twips）、填了的走填的那个
    #    `lineRule` 是 `exact`（死高）—— 纯文字、行盒比字体自然行盒高，两种写法读数相同，
    #    但只有 `exact` 与画布 `.blk{line-height}` 是**同一个数**（理由见 `_line_spacing`）
    assert '<w:spacing w:line="304" w:lineRule="exact"/>' in xml
    assert '<w:spacing w:line="420" w:lineRule="exact"/>' in xml
    assert 'w:lineRule="auto"' not in xml, "auto 的倍数是「× 字体单倍行距」，与画布对不上"
    # ③ 中西文自动间距：每一段都关（有几段 `w:p` 就有几份）
    assert xml.count('<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>') == xml.count("<w:p>") == 2
    # ④ `w:pPr` 里那几项的顺序（schema 定死；写反了 Word 说文档损坏、WPS 却大多照收）
    ppr = re.search(r"<w:pPr>.*?</w:pPr>", xml, re.S).group(0)
    order = [ppr.index(t) for t in ("<w:framePr ", "<w:autoSpaceDE ", "<w:spacing ", "<w:jc ", "<w:rPr>")]
    assert order == sorted(order), "pPr 子元素次序：framePr → autoSpace → spacing → jc → rPr，实际 %r" % order

    # ---- 阴性对照一：**页眉页脚不许被塞宋体** -------------------------------------------
    # 画布那边页眉页脚走 `HF_BASE_FONT`（一套系统无衬线栈），Word 里**没有**对应的一格
    # ⇒ 宁可交给引擎，也不硬塞一个宋体进去（它自己带了 `font` 时才写）。
    hf_xml = _doc_xml({
        "paper": paper,
        "elements": [{**body, "hf": True, "tier": "note", "text": "页眉", "runs": [{"text": "页眉"}]}],
    })
    assert "SimSun" not in hf_xml, "页眉页脚没有缺省字体这一档"

    # ---- 阴性对照二：**非文字元素一行行距都不写** ----------------------------------------
    # 图片/公式/线条在画布上都不靠这一项定位 —— 给它们也补行距会把位置整体挪下去。
    math_xml = _doc_xml({
        "paper": paper,
        "elements": [{"kind": "formula", "x": 56, "y": 100, "w": 300, "h": 60, "tex": "x^2"}],
    })
    assert "w:spacing" not in math_xml, "公式元素不该有行距"
    assert "<w:rPr>" not in math_xml, "公式元素的段落标记也不该带 rPr"


def test_docx_格内定位_按坐标落_不是按数组顺序往下流():
    """用户口径 2026-10-11「表格导出还是不正确」。

    画布上格里的件是**绝对定位**的（`i-canvas-html.ts` 的 `tableLayoutHtml`：每个件一个
    `position:absolute` 的 div），而 `w:tc` 里只有**块级流**。老那条路把坐标整个摘掉、
    按**数组顺序**（＝模型层级）一段段往下堆 ⇒ 格里件一多全错位（四张图各住一格时，
    图下的字母标签全串到别的图上去）。

    这一条钉的就是新的那条：**件带坐标 ⇒ 按 `(y, x)` 重排、按坐标落**。
    """
    plan = {
        "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
        "elements": [
            {
                "kind": "table", "x": 40, "y": 60, "w": 400, "h": 200, "cols": 1,
                "grid": [
                    [
                        {
                            "pad": {"t": 2, "l": 4, "b": 6, "r": 8},
                            "va": "bottom",
                            # 🔴 数组顺序**故意倒着给**（`C` 在最前、`A` 在最后）：模型里的件序
                            #    ＝层级，画布按 z 画、流按行读 —— 不重排的话字母会跑到上面去。
                            "c": [
                                {"kind": "text", "x": 0, "y": 100, "w": 60, "h": 40,
                                 "runs": [{"text": "CCC"}], "tier": "body"},
                                {"kind": "text", "x": 30, "y": 60, "w": 100, "h": 20,
                                 "runs": [{"text": "BBB"}], "tier": "body"},
                                {"kind": "text", "x": 10, "y": 20, "w": 100, "h": 30,
                                 "runs": [{"text": "AAA"}], "tier": "body"},
                            ],
                        }
                    ]
                ],
                "colWpx": [400], "rowHpx": [180], "headRows": None,
                "pad": {"t": 3, "r": 3, "b": 3, "l": 3},
            }
        ],
    }
    xml = _doc_xml(plan)
    tc = re.search(r"<w:tc>.*?</w:tc>", xml, re.S).group(0)

    # ① 顺序按 `(y, x)`：A（y=20）→ B（y=60）→ C（y=100），与模型里的件序无关
    assert tc.index("AAA") < tc.index("BBB") < tc.index("CCC"), "格里的件没按坐标重排"

    # ② 往下让的是**与上一块下缘的差**（不是绝对坐标）：A 20-0=20px、B 60-50=10px、C 100-80=20px
    #    ⇒ 300 / 150 / 300 twips（1px = 15）。给绝对坐标会把前面的高度白算一遍。
    befores = re.findall(r'<w:spacing w:before="(\d+)"', tc)
    assert befores == ["300", "150", "300"], befores

    # ③ 往右让 `w:ind`：左 = 件的 `x`、右 = 格宽 - 左 - 件宽（1px = 15）
    #    A: 10 / 400-10-100=290；B: 30 / 270；C: 0 / 340
    inds = re.findall(r'<w:ind w:left="(\d+)" w:right="(\d+)"/>', tc)
    assert inds == [("150", "4350"), ("450", "4050"), ("0", "5100")], inds

    # ④ 🔴 定位那条路**不写** `w:tcMar` / `w:vAlign`：坐标里已经含着了（再写一份就是
    #    又缩一次又挪一次，而两边都不报错）；整表的 `w:tblCellMar` 也一并清零。
    assert "<w:tcMar>" not in tc, "按坐标落的格子还写着逐格内边距"
    assert "<w:vAlign" not in tc, "按坐标落的格子还写着纵向对齐"
    assert '<w:tblCellMar><w:top w:w="0" w:type="dxa"/>' in xml, "整表格边距没清零"

    # ⑤ **段落自己那份行距 / 字距不许被 `w:before` 顶掉**：一段的 `w:pPr` 里只能有**一条**
    #    段落级 `w:spacing` ⇒ 「往下让多少」是**并进同一条**（`w:before` 加个属性），不是另起一条、
    #    更不是整条换掉；而 `w:rPr` 里那条**字距**（同名标签、另一层）一个字节都不许动。
    c3 = plan["elements"][0]["grid"][0][0]["c"][2]
    c3["lh"] = 2.0   # 2 × 14px = 28px ⇒ 420 twips
    c3["ls"] = 2.0   # 2px ⇒ 30（二十分之一磅）
    xml2 = _doc_xml(plan)
    tc2 = re.search(r"<w:tc>.*?</w:tc>", xml2, re.S).group(0)
    assert '<w:spacing w:before="300" w:line="420" w:lineRule="exact"/>' in tc2,         "段落自己的行距没并进 `w:spacing`：%s" % tc2
    assert '<w:spacing w:val="30"/>' in tc2, "`w:rPr` 里那条字距被动了"

    # ---- 阴性对照：**格里的件不带坐标**（老计划）⇒ 还是流式那条路 --------------------
    plain = {
        "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
        "elements": [
            {
                "kind": "table", "x": 40, "y": 60, "w": 400, "h": 200, "cols": 1,
                "grid": [[{"pad": {"t": 2, "l": 4, "b": 6, "r": 8}, "va": "bottom",
                           "c": [{"kind": "text", "w": 100, "h": 20,
                                  "runs": [{"text": "老计划"}], "tier": "body"}]}]],
                "colWpx": [400], "rowHpx": [180], "headRows": None,
                "pad": {"t": 3, "r": 3, "b": 3, "l": 3},
            }
        ],
    }
    old = _doc_xml(plain)
    assert "<w:tcMar>" in old and "<w:vAlign" in old, "老计划（不带坐标）被误判成定位那条路了"
    assert '<w:tblCellMar><w:top w:w="45" w:type="dxa"/>' in old, "老计划的表级内边距被动过"


# ---------------------------------------------------------------------------
# **旋转**（用户口径 2026-10-13：第一百零八轮「删除表格旋转；让文字支持旋转」＋「图片也要支持旋转」，
#   第一百零九轮「实施表格旋转」＋「导出 word 就保持一样的吗」⇒ 答案是**一样**）。
#   旋转最终落在 **文字 / 图片 / 表格** 三件上，两条出口：
#   · 图片走 DrawingML inline 的 `a:xfrm@rot` —— 单位 **1/60000 度**；
#   · 文字与表格走 DrawingML **浮动文本框**（`wp:anchor` ＋ `wps:wsp` ＋ `a:xfrm@rot`，
#     `w:framePr` / `w:tblpPr` 都没有旋转这一位）。
#   🔴 **为什么不是 VML**（第一百零八轮踩过、第一百零九轮量出来的）：VML 那条路
#      （`w:pict`/`v:shape`/`v:textbox`）**对象模型读得出 `Shape.Rotation`，导出的 PDF 里却一个字没转**
#      —— 真 Word 16.0 与 WPS 12.0 两台引擎量到同一件事（转过 90° 的文字墨迹还是 62.0×24.7pt、
#      是横的；格里的表更惨，整张塌成一条线）。换成 DrawingML 之后同一把尺子：
#      表 181.0×50.0 ⇒ 50.0×180.7、文字 51.3×9.7 ⇒ 9.3×51.0（两台引擎都是这个数，肉眼也对上了）。
#   三件都带阴性对照：`angle` 为 0 / 没这个键 ⇒ **导出件逐字节不变**。
# ---------------------------------------------------------------------------


def test_docx_图片转过_落a_xfrm_rot_单位是六万分之一度():
    """`a:xfrm@rot`：顺时针为正、绕**图自己的中心** —— 与画布那句 `transform:rotate()` 同一套
    （CSS 的 `transform-origin` 缺省就是 `50% 50%`）。"""

    def one(deg=None):
        el = {"kind": "image", "x": 100, "y": 100, "w": 96, "h": 96, "src": _PX1}
        if deg is not None:
            el["angle"] = deg
        return _doc_xml({"paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}, "elements": [el]})

    # 阴性对照：没这个键 / 0 ⇒ **一个 `rot` 属性都不写**（存量文件的导出件逐字节不变）
    none = one()
    assert "rot=" not in none, "没转过却写了 rot：%s" % none
    assert one(0) == none, "`angle: 0` 与没有这个键落出来的字节不一样"

    # 30 度 ⇒ 30 × 60000；负角**照写**（模型不归一，只按面板上那个数说话）
    assert '<a:xfrm rot="1800000">' in one(30), one(30)
    assert '<a:xfrm rot="-2700000">' in one(-45), "负角被吞了"

    # 🔴 转的是**图自己那个 `a:xfrm`**（挂到别处 = 屏幕上什么都不转，而两边都不报错）
    xfrm = re.search(r'<a:xfrm rot="1800000">(.*?)</a:xfrm>', one(30), re.S).group(1)
    assert "<a:off" in xfrm and "<a:ext" in xfrm, "rot 挂到了别的 xfrm 上：%s" % xfrm


def test_docx_文字转过_换成DrawingML浮动文本框_wps命名空间要内联():
    """Word 里让一段文字转着排得走**浮动文本框**（`w:framePr` 没有旋转这一位）。
    四个要点一个都不能少（少了都是「文档能开、只是不对劲」）：

    ① `wps:` 命名空间**根上没有**（本文件 `w:document` 只声明了 w/r/wp/a/pic/m）⇒ 在 `wps:wsp` 上**内联**；
    ② `a:xfrm@rot` 单位是 **1/60000 度**（VML 那套认「度」，差 60000 倍）；
    ③ 位置由 `wp:positionH/V relativeFrom="page"` 说，长度认 **EMU**（px × 9525）；
    ④ 框体的长宽用**没转过的那一份**（几何一格不改，只折「点」）。
    """

    def one(deg=None):
        el = {
            "kind": "text", "x": 200, "y": 300, "w": 160, "h": 40,
            "text": "转个字", "tier": "body",
        }
        if deg is not None:
            el["angle"] = deg
        return _doc_xml({"paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}, "elements": [el]})

    # 阴性对照：不转 ⇒ 还是**老那一段**（`w:framePr` 绝对定位），一个 drawing 字节都不多
    none = one()
    assert "<w:drawing" not in none and "rot=" not in none, "没转过却走了文本框那条路"
    assert one(0) == none, "`angle: 0` 与没有这个键落出来的字节不一样"

    spun = one(30)
    # ① ②
    assert '<wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' in spun, spun
    assert '<wps:cNvSpPr txBox="1"/>' in spun, "不是文本框那颗 preset"
    assert "<wps:txbx><w:txbxContent>" in spun, "txbx / txbxContent 缺一"
    assert '<a:xfrm rot="1800000">' in spun, "30 度 ⇒ 30 × 60000"
    # ③ 200px→1905000 / 300→2857500 / 160→1524000 / 40→381000
    assert '<wp:positionH relativeFrom="page"><wp:posOffset>1905000</wp:posOffset>' in spun, spun
    assert '<wp:positionV relativeFrom="page"><wp:posOffset>2857500</wp:posOffset>' in spun, spun
    assert '<wp:extent cx="1524000" cy="381000"/>' in spun, spun
    # ④ 框体那一份（里面那句 `a:off` 一律 0：文本框自己的原点在框体左上角）
    assert '<a:off x="0" y="0"/><a:ext cx="1524000" cy="381000"/>' in spun, spun

    # 🔴 **框里那一件与宿主那一段，两处都不带 `framePr`**（宿主那一笔是第一百二十三轮补摘的）：
    #    定位**全交给**框里那个 `<w:drawing>`（`relativeFrom="page"` ＋ EMU）。
    #    宿主再挂一笔就是**两个绝对定位叠着**，而那一笔是要**占正文流**的（`w:h` = 件的高）
    #    ⇒ 一页两件满高浮框时第二个被挤到第 2 页、墨迹却仍画在第 1 页
    #    ⇒ **多出一张全空白页**（真机：`未命名-2` 导出 2 页、第 2 页 0 墨迹像素）。
    box = re.search(r"<w:txbxContent>(.*?)</w:txbxContent>", spun, re.S).group(1)
    assert "<w:framePr" not in box, "文本框里的段落还挂着自己的 framePr：%s" % box
    assert "转个字" in box, "字没进文本框"
    assert spun.count("<w:framePr") == 0, "宿主那一段还挂着 framePr（两个绝对定位叠着）"
    # 宿主还必须**压平**（`_box_host`）：只摘掉 framePr 的话它是一件占一行的**流内空段**，
    # 件一多照样顶页 —— 而且顶出去的是**真内容**（真机：60 件时第 2 页落下 731185 个墨迹像素、
    # 120 件时 3 页；压平后 2 / 30 / 60 / 120 件恒 1 页）。
    _HOST = ('<w:body><w:p><w:pPr><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>'
             '<w:spacing w:before="0" w:after="0" w:line="1" w:lineRule="exact"/>')
    assert _HOST in spun, "宿主的 pPr 不是压平那一套：%s" % spun[:400]

    # 真放到 python-docx 里解析一遍：XML 不合规（少个闭合标签之类）在这一步就会炸
    from docx import Document

    doc = Document(io.BytesIO(canvas_docx.build({
        "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
        "elements": [{"kind": "text", "x": 200, "y": 300, "w": 160, "h": 40,
                      "text": "转个字", "tier": "body", "angle": 30}],
    })))
    assert doc.paragraphs is not None

    # 几件一起转 ⇒ `wp:docPr` 的 id **不重样**（同一份 document.xml 里出现两次是运气，不靠它）
    two = _doc_xml({
        "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
        "elements": [
            {"kind": "text", "x": 200, "y": 300, "w": 160, "h": 40, "text": "甲", "tier": "body", "angle": 30},
            {"kind": "text", "x": 200, "y": 400, "w": 160, "h": 40, "text": "乙", "tier": "body", "angle": -20},
        ],
    })
    ids = re.findall(r'<wp:docPr id="(\d+)"', two)
    assert len(ids) == 2 and len(set(ids)) == 2, ids
    # 负角**照写**（模型不归一，只按面板上那个数说话）：-20 ⇒ -1200000
    assert '<a:xfrm rot="-1200000">' in two, two


def test_docx_表格转过_整表进浮动文本框_tblpPr要让位():
    """第一百零九轮「实施表格旋转」。表**整件**塞进 DrawingML 浮动文本框（与文字同一套），
    三处与「没转过的那张表」不一样，一处都不能少：

    ① `w:tblpPr` **摘掉** —— 它只允许挂在**最外层那张浮动表**上，进了文本框就不是最外层了
       （位置改由 anchor 的 `wp:positionH/V` 说，同一份 x/y、同样是页锚定，落点一样）；
    ② 尾巴补一个空段（`w:txbxContent` 里块级内容以表结尾时引擎当空文本框 —— 与 `_cell_body` 同源）；
    ③ 宿主那一段**既不带 `w:framePr`、又是压平的**（宿主那一笔是第一百二十三轮补摘的，
       见 `_BOX_HOST_PPR`）—— 见下面 ③ 那一段的注释。
    """

    def one(deg=None):
        el = {
            "kind": "table", "x": 100, "y": 100, "w": 240, "h": 80, "cols": 2,
            "grid": [[{"t": "甲"}, {"t": "乙"}], [{"t": "丙"}, {"t": "丁"}]],
        }
        if deg is not None:
            el["angle"] = deg
        return _doc_xml({"paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}, "elements": [el]})

    # 阴性对照：没这个键 / 0 ⇒ **老那一段逐字节不变**（表照旧靠 `w:tblpPr` 页锚定）
    none = one()
    assert "<w:tblpPr" in none and "<w:drawing" not in none, "没转过却走了文本框那条路"
    assert one(0) == none, "`angle: 0` 与没有这个键落出来的字节不一样"

    spun = one(90)
    # ①
    assert "<w:tblpPr" not in spun, "转过的那张表还挂着 tblpPr（它只能给最外层那张浮动表）"
    assert '<a:xfrm rot="5400000">' in spun, "90 度 ⇒ 90 × 60000"
    # ② 表**在文本框里面**，且尾巴那一段补上了
    box = re.search(r"<w:txbxContent>(.*?)</w:txbxContent>", spun, re.S).group(1)
    assert "<w:tbl>" in box and "甲" in box and "丁" in box, "表没进文本框：%s" % box
    assert "</w:tbl><w:p>" in box, "表后面没补段（引擎会把它当空文本框）"
    # ③ 🔴 **宿主那一段不带 `w:framePr`、而且是压平的**（第一百二十三轮补）：
    #    定位全交给框里那个页锚定的 `<w:drawing>`；宿主再挂一笔就是两个绝对定位叠着，
    #    而那一笔**要占正文流**（`w:h` = 件的高）⇒ 一页两件满高浮框时第二个被挤到第 2 页、
    #    墨迹却仍画在第 1 页 ⇒ **多出一张全空白页**（真机：`未命名-2`）。
    #    宿主改走 `_box_host`。⚠️ 锚点取**宿主那一段的开头**：框里那个 `_ROT_TRAIL_P`
    #    也带同一条 `w:spacing`，只判「有没有这条 spacing」在表这一档会假绿。
    assert "<w:framePr" not in box and spun.count("<w:framePr") == 0, spun
    assert ('<w:body><w:p><w:pPr><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>'
            '<w:spacing w:before="0" w:after="0" w:line="1" w:lineRule="exact"/>') in spun, \
        "宿主的 pPr 不是压平那一套：%s" % spun[:400]

    # ④ 🔴 **边框余量**（第一百二十三轮，用户报「旋转后的表格导出 word 边框有丢失」）。
    #    两处**各自独立**的裁切，缺哪一样都补不上：
    #    · 表的边**画在格线上**（一半在格内、一半在格外）⇒ 内容区正好等于表宽时
    #      左 / 上边框各有一半落在内容区外被裁；
    #    · `w:txbxContent` 里表后**必须有**一段 `w:p` ⇒ 它把内容顶出 `cy-tIns-bIns`，
    #      **下边框**正好压在框沿上被裁。
    #    所以四沿 inset 各 3pt（38100 EMU），框比表大 **2P（宽）/ Δ+2P（高）**。
    #    ⚠️ **把 inset 改回 0、或把框收成 w×h，这一条就红**（两个 bug 各自都能被它抓住）。
    assert 'lIns="38100" tIns="38100" rIns="38100" bIns="38100"' in spun, spun
    assert '<wp:extent cx="%d" cy="%d"/>' % (
        240 * 9525 + 2 * 38100,
        80 * 9525 + 24 * 9525 + 2 * 38100,
    ) in spun, spun
    #    🔴 **位置必须反解**：`a:xfrm@rot` 绕**自己的中心**转 ⇒ 框一大，中心就从「件的中心」
    #    挪到「框的中心」，画面跟着飘。反解后（x=100/y=100、w=240、h=80、θ=90°）落在：
    assert '<wp:positionH relativeFrom="page"><wp:posOffset>800100</wp:posOffset>' in spun, spun
    assert '<wp:positionV relativeFrom="page"><wp:posOffset>800100</wp:posOffset>' in spun, spun
    #    **阴性对照**：`952500`＝100px＝「框的左上角直接摆在件的左上角」那一套老算法。
    #    残留它 = 「边框补上了，但整张表挪了 P」。
    assert "<wp:posOffset>952500</wp:posOffset>" not in spun, "位置没做补偿，表跟着框挪了"

    # 表与文字同在一份里转 ⇒ `wp:docPr` id 不重样（两张表 + 一段字的序也得连着数）
    two = _doc_xml({
        "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
        "elements": [
            {"kind": "text", "x": 200, "y": 300, "w": 160, "h": 40, "text": "字", "tier": "body", "angle": 30},
            {"kind": "table", "x": 100, "y": 100, "w": 240, "h": 80, "cols": 2, "angle": -90,
             "grid": [[{"t": "甲"}, {"t": "乙"}]]},
        ],
    })
    ids = re.findall(r'<wp:docPr id="(\d+)"', two)
    assert len(ids) == 2 and len(set(ids)) == 2, ids

    # 真放到 python-docx 里解析一遍（浮动文本框里的表照样得是合规 XML）
    from docx import Document

    doc = Document(io.BytesIO(canvas_docx.build({
        "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
        "elements": [{
            "kind": "table", "x": 100, "y": 100, "w": 240, "h": 80, "cols": 2, "angle": 90,
            "grid": [[{"t": "甲"}, {"t": "乙"}], [{"t": "丙"}, {"t": "丁"}]],
        }],
    })))
    assert doc.paragraphs is not None


def test_docx_表格转过_框高余量按格里的件探出行地板多少算():
    """第一百二十三轮真机量出来的**第二处**余量：Word 排出来的行**比画布的地板高**。

    病根：画布上格里的件是**绝对定位**的（按 `y` 摆），而 Word 那侧一格里的每一件各自成段、
    **段前距又把行撑起来** —— 高出来的那一截把框的内容区顶穿，**下边框**被切。
    真机那一件：行地板 83px，Word 排成 105px（探出行地板的那一件是个空文字件：
    `y=83, h=40`；画布不拿空件当内容，Word 照样给它排一段）。

    ⚠️ 所以余量**不能是常量**：多行表各探各的，得**加总**。
    """
    from office_service.canvas_docx import _ROT_SLACK_PX, _rot_slack_of

    def tbl(**kw):
        el = {"kind": "table", "x": 0, "y": 0, "w": 240, "h": 80, "cols": 1, "grid": [[{}]]}
        el.update(kw)
        return el

    # 没给 `rowHpx` / 对不上 ⇒ 退回常量下限（老计划逐字节不变）
    assert _rot_slack_of(tbl()) == _ROT_SLACK_PX
    assert _rot_slack_of(tbl(rowHpx=[])) == _ROT_SLACK_PX

    # 格里的件**没探出**行地板 ⇒ 还是下限
    flat = tbl(rowHpx=[80], grid=[[{"c": [{"kind": "text", "y": 10, "h": 20}]}]])
    assert _rot_slack_of(flat) == _ROT_SLACK_PX

    # 探出 40px ⇒ 按 40 给（真机那一件的数）
    deep = tbl(rowHpx=[83], grid=[[{"c": [{"kind": "text", "y": 30, "h": 21},
                                         {"kind": "text", "y": 83, "h": 40}]}]])
    assert _rot_slack_of(deep) == 40.0

    # 🔴 **多行各探各的、加总**（常量给不出的那一档）
    multi = tbl(rowHpx=[83, 83], grid=[
        [{"c": [{"kind": "text", "y": 83, "h": 40}]}],
        [{"c": [{"kind": "text", "y": 40, "h": 90}]}],
    ])
    assert _rot_slack_of(multi) == 40.0 + 47.0

    # 落到框上：框高 = h + 该表算出来的余量 + 2P
    el = {"kind": "table", "x": 100, "y": 100, "w": 240, "h": 80, "cols": 1, "angle": 90,
          "rowHpx": [80], "grid": [[{"c": [{"kind": "text", "y": 80, "h": 60}]}]]}
    got = _doc_xml({"paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}, "elements": [el]})
    assert '<wp:extent cx="%d" cy="%d"/>' % (
        240 * 9525 + 2 * 38100,
        80 * 9525 + 60 * 9525 + 2 * 38100,
    ) in got, got


# ---------------------------------------------------------------------------
# **连通（链上）的文字**（用户口径 2026-10-13：「使用了连通的文本导出 word 版式和内容都有丢失」）。
#
#   病根：链上的字是**故意塞多的** —— `distributeChains` 把 A 装不下的余量推进 B，
#   画布 `.blk` 是 `overflow:hidden`、**在框沿上裁**。而导出走 `w:framePr` 那一套
#   **没有这个裁切**：`framePr` 不给 `w:hRule` 就是 `auto` ⇒ **框随内容长高**，
#   字一路淌到纸外、压在页脚上。（`w:hRule` 这条杠杆扳不动：`exact` / `atLeast` /
#   不写三档，WPS 读数逐位相同 —— 真机量过。XML 里 5359 个字一个不少，
#   丢的是**版面**，所以肉眼看就是「版式和内容都有丢失」。）
#   ⇒ 链上的件改走**定尺浮框**（`_box_text_box` ⇒ `_dml_rot_box`）：内容区正好 `w × h`，
#      **真的裁**，与画布同一处、同一个量。`angle` 那档本来就走这条路。
#   ⚠️ **格里的件是例外**（`w:tc` 里没有可靠的浮框锚定）—— 与竖排 / 旋转同一个形状。
#   阴性对照：没这一位 ⇒ **导出件逐字节不变**（存量文件一个字都不动）。
# ---------------------------------------------------------------------------


def test_docx_连通的文字_走定尺浮框_不再随内容长高():
    """链上的文字件必须进**定尺浮框**（内容区 = 元素自己的 w×h，超出**裁掉**）。

    判据分三层，缺一层就漏一种坏法：
    ① 走上浮框那条路（`w:drawing` / `w:txbxContent`）；
    ② 框体尺寸**就是元素那一份**（不是内容撑出来的 —— 框一长高，字就淌到纸外）；
    ③ **阴性对照**：不在链上、不转、不竖排 ⇒ 老那一段**逐字节不变**。
    """

    def one(**over):
        el = {
            "kind": "text", "x": 200, "y": 300, "w": 160, "h": 40,
            "text": "连通的字" * 12, "tier": "body",
        }
        el.update(over)
        return _doc_xml({"paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}, "elements": [el]})

    # ③ 阴性对照：没这一位 ⇒ 老那一段（`w:framePr` 绝对定位），一个 drawing 字节都不多
    plain = one()
    assert "<w:drawing" not in plain and "<w:txbxContent>" not in plain, "没在链上却走了浮框"
    assert "<w:framePr" in plain, "老那一段不见了"

    # ① ② 在链上 ⇒ 定尺浮框。
    #    ⚠️ **这一层认的键是 `chained`**（计划层的说法）：模型里那两位是
    #    `contNext` / `contOf`，由客户端 `elOf` **任一位在就写成 `chained: true`**
    #    （那一层的事归 `i-canvas-docx.spec.ts` 钉，见本文件同轮的客户端用例）。
    got = one(chained=True)
    assert "<w:drawing" in got and "<w:txbxContent>" in got, "在链上却没走浮框：%s" % got
    # 框体 = 元素那一份：160px→1524000、40px→381000（**不带余量**：文字没有边框要留位，
    # 也不必给「表后那段」让位 —— 余量只在表上开，见 `_dml_rot_box` 的 `gutter`）
    assert '<wp:extent cx="1524000" cy="381000"/>' in got, got
    assert '<a:ext cx="1524000" cy="381000"/>' in got, got
    # 位置：不转 ⇒ 框左上角就摆在 (200, 300)（200→1905000 / 300→2857500）
    assert '<wp:positionH relativeFrom="page"><wp:posOffset>1905000</wp:posOffset>' in got, got
    assert '<wp:positionV relativeFrom="page"><wp:posOffset>2857500</wp:posOffset>' in got, got
    # 没转就别转：`a:xfrm@rot` 是 0（框体那一笔缺省就是 0，写了也无害）
    assert '<a:xfrm rot="0">' in got, got
    # 字**全在里面**（塞多的那些也在 —— 裁切交给框，不能靠丢字来「不溢出」）
    assert "连通的字连通的字" in got, "字被截掉了：链上的字必须整份进框"
    # 🔴 **宿主那一段不带 `w:framePr`、而且是压平的**（第一百二十三轮那条，
    #    就是用户报「导出多一张空白页」的病根）：定位**全交给**框里那个页锚定的 `<w:drawing>`；
    #    宿主再挂一笔是**两个绝对定位叠着**，而那一笔**要占正文流**（`w:h` = 件的高）
    #    ⇒ 一页两件满高浮框（`未命名-2` 每件 h=1011px ≈ 整版心）时第二个被挤到第 2 页、
    #    墨迹却仍画在第 1 页 ⇒ **多出一张全空白页**（实测：页数 2、第 2 页 0 墨迹像素）。
    #    而且坏的远不止多一张空页：真机第 1 页墨迹 442105、正文墨迹 y 13..2338 —— 右栏那段字
    #    **顶出纸面上沿**（版心从 y=117 起）、页脚被挤到版心中段；摘掉后是 401629 / y 126..2284。
    #    ⚠️ 光摘掉那一笔也不够 —— 宿主会变成**一件占一行的流内空段**，件一多照样顶页，
    #    而且顶出去的是**真内容**（真机：60 件时第 2 页落下 731185 个墨迹像素、120 件时 3 页；
    #    2 / 30 件时才与压平那版逐像素相同）⇒ 还得压平。
    assert got.count("<w:framePr") == 0, "宿主那一段还挂着 framePr：%s" % got[:400]
    assert ('<w:body><w:p><w:pPr><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>'
            '<w:spacing w:before="0" w:after="0" w:line="1" w:lineRule="exact"/>') in got, \
        "宿主的 pPr 不是压平那一套：%s" % got[:400]

    # 🔴 **转过 ＋ 连通**叠着用：一个框，框体照样转（不是两条路各出一份）
    both = one(chained=True, angle=30)
    assert both.count("<w:drawing") == 1, "转过且连通时出了两个框"
    assert '<a:xfrm rot="1800000">' in both, both
    # 🔴 **格里的件退回老路**（`w:tc` 里浮不动）—— 这一位不该在格子里生效
    in_cell = _doc_xml({
        "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
        "elements": [{
            "kind": "table", "x": 60, "y": 60, "w": 300, "h": 120, "cols": 1,
            "grid": [[{"c": [{"kind": "text", "x": 4, "y": 4, "w": 120, "h": 30,
                              "text": "格里的字", "tier": "body", "chained": True}]}]],
        }],
    })
    assert "<w:txbxContent>" not in in_cell, "格里的件也塞了浮框（w:tc 里锚不住）"


# ---------------------------------------------------------------------------
# **竖排**（用户口径 2026-10-13 第一百一十五轮：「文本要一键切换横排和竖排」＋追问
#   「**要，Word 里也真竖**」）。
#   🔴 **落法＝DrawingML 浮动文本框 ＋ `wps:bodyPr@vert="eaVert"`**（东亚竖排：字形立着、
#      列从右往左 —— 与画布那句 `writing-mode:vertical-rl; text-orientation:upright` 同一档）。
#   🔴 **不是**段落那句 `<w:textDirection w:val="tbRl"/>` —— 真机量过
#      （复现脚本 `F:\tmp\wps-vert-probe.py`，同一份文件、同一把尺子「逐字读落点」）：
#      **只有真 Word 认、WPS 一个字都不认** —— Word 里 8 个字 Δy=84pt 一路往下，
#      WPS 里 Δx=84pt 照旧横着排；而这台机器上 `.docx` 的裁判是 **WPS**
#      （用户双击打开看到的就是它）。换成 `bodyPr@vert="eaVert"` 之后两台引擎读数一致
#      （Δy=84pt / Δx=0）。全表见 docs/ICANVAS-EXAM-DESIGN-PLAN.md 第一百一十五轮那一节。
#   ⚠️ 于是**框里那段 `w:p` 不再写 `w:textDirection`**：实测在 `eaVert` 之下两台引擎都不理它
#      （带与不带读数逐位相同）⇒ 留着只是死字节；两句叠着说同一件事，哪天真被同时认下
#      就是「转两次、转回横排」。
#   🔴 **两样一起用时（竖排 ＋ 转角）次序照画布**：**先把字排竖、再让框体转**
#      （画布那边也是这么落的：`writing-mode` 挂内壳、`transform` 挂外壳）。
#   🔴 **格里的文字件是例外**：`w:tc` 里没有可靠的浮框锚定（见 `_cell_body`）⇒ 只能退回段落
#      那句 `w:textDirection`。代价是**格里的竖排在 WPS 里不竖**（Word 认）—— 与 `angle`
#      那条边界同一个形状，写进文档的「已知边界」。
#   阴性对照：没这一位 ⇒ **导出件逐字节不变**。
# ---------------------------------------------------------------------------


def test_docx_文字竖排_走浮框的eaVert_而不是段落那句textDirection():
    """页面上的竖排文字 ⇒ DrawingML 浮动文本框 ＋ `wps:bodyPr@vert="eaVert"`。

    🔴 **主角是那条「不许出现 `w:textDirection`」**：那句话真机上 WPS 一个字都不认；
    一旦有人图省事把竖排改回段落属性，导出件在**用户真正双击的那个引擎里**就悄悄变回横排
    —— 而单测全绿、文档能开、没有任何报错。
    """

    def one(vertical=None):
        el = {"kind": "text", "x": 200, "y": 300, "w": 160, "h": 40, "text": "竖排", "tier": "body"}
        if vertical is not None:
            el["vertical"] = vertical
        return _doc_xml({"paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}, "elements": [el]})

    # 阴性对照：没这个键 / 假值 ⇒ **一个字节都不多**（存量文件的导出件逐字节不变）
    none = one()
    assert "eaVert" not in none, "没竖排却写了 eaVert"
    assert "textDirection" not in none, "没竖排却写了 textDirection"
    assert "writingMode" not in none, "把画布那句 CSS 漏进 OOXML 了"
    assert "<w:txbxContent>" not in none, "没竖排也发了浮框"
    assert one(False) == none, "`vertical: false` 与没有这个键落出来的字节不一样"

    vert = one(True)
    # 竖排走的是浮框（`w:framePr` 装不下方向、而段落那句 WPS 又不认）
    assert "<w:txbxContent>" in vert, vert
    # 🔴 框体属性：`vert="eaVert"`（东亚竖排）**且** `rot="0"`（这一份没转角）
    assert re.search(r'<wps:bodyPr rot="0" vert="eaVert"', vert), vert
    assert 'vert="horz"' not in vert, "竖排却落了 horz"
    # 🔴🔴 不许出现段落那句 —— WPS 不认它（理由见本节抬头）
    assert "textDirection" not in vert, "竖排跑回段落属性那条路（WPS 不认，用户看到的还是横的）"
    # 落一次就够了（落进每个 run 里 = 一处改成多处，肉眼看不出来）
    assert vert.count('vert="eaVert"') == 1, "eaVert 落了不止一次"

    # 真放到 python-docx 里解析一遍：XML 不合规（少个闭合标签之类）在这一步就会炸
    from docx import Document

    doc = Document(io.BytesIO(canvas_docx.build({
        "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
        "elements": [{"kind": "text", "x": 200, "y": 300, "w": 160, "h": 40,
                      "text": "竖排", "tier": "body", "vertical": True}],
    })))
    assert doc.paragraphs is not None


def test_docx_竖排加转角_两样一起_先排竖再转框体():
    """竖排 ＋ 转角：同一个浮框里**两样一起** —— 框体 `rot=角度×60000`、框内 `vert="eaVert"`。

    次序与画布一致：**先把字排竖、再让框体转**（`writing-mode` 挂内壳、`transform` 挂外壳）。
    ⚠️ 竖排**不另起一层**（不像从前那样在框里那段 `w:p` 上再补一句 `w:textDirection`）：
    同一件事说两遍，哪天真被同时认下就是「转两次」。
    """

    def one(**over):
        el = {"kind": "text", "x": 200, "y": 300, "w": 160, "h": 40, "text": "竖转", "tier": "body"}
        el.update(over)
        return _doc_xml({"paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}, "elements": [el]})

    # 阳性对照：只转不竖 ⇒ **同一个浮框**，但里头是 `horz`（证明下面那条 `eaVert` 是竖排带来的）
    only_spun = one(angle=30)
    assert "<w:txbxContent>" in only_spun and 'vert="horz"' in only_spun
    assert 'vert="eaVert"' not in only_spun

    spun = one(vertical=True, angle=30)
    assert '<a:xfrm rot="1800000">' in spun, "30 度 ⇒ 30 × 60000（这一条不该被竖排咬坏）"
    assert re.search(r'<wps:bodyPr rot="0" vert="eaVert"', spun), spun
    assert spun.count('vert="eaVert"') == 1 and spun.count("<w:txbxContent>") == 1
    # 🔴 竖排那句**没有**混进段落属性（两层同时说同一件事 ⇒ 有的引擎会叠加）
    assert "textDirection" not in spun, spun
    # ⚠️ 框体 `rot` 与 `bodyPr@rot` 是两个不同的位：前者是「框转了多少度」，
    #    后者是「框里的字自己再转多少」—— 这里恒 0，转的是框。
    assert '<wps:bodyPr rot="0"' in spun, spun

    from docx import Document

    doc = Document(io.BytesIO(canvas_docx.build({
        "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
        "elements": [{"kind": "text", "x": 200, "y": 300, "w": 160, "h": 40,
                      "text": "竖转", "tier": "body", "vertical": True, "angle": 30}],
    })))
    assert doc.paragraphs is not None


def test_docx_格里的文字竖排走textDirection_页面那条eaVert不许跟进来():
    """`w:textDirection` 在 `w:tc` 里本来就合法 ⇒ 格里的文字件**只能**走它（与页面那一档反着来）。

    与 `angle` 那条边界的形状一样：VML/DrawingML 浮框在 `w:tc` 里**没有可用的锚定方式**
    （见 `_cell_body`），所以格里的竖排没有第二条路 —— 代价是**格里的竖排在 WPS 里不竖**。
    """

    p = _rich_plan()
    kid = p["elements"][0]["grid"][0][0]["c"][0]
    assert kid["kind"] == "text", "夹具挪了位置（下面那条 `kid` 就不是格里的文字件了）"
    # 阴性对照：没这一位 ⇒ 表格那一份里也一个字节都不多
    assert "textDirection" not in _doc_xml(p)
    assert "eaVert" not in _doc_xml(p)

    kid["vertical"] = True
    vert = _doc_xml(p)
    assert '<w:textDirection w:val="tbRl"/>' in vert, vert
    # 🔴 它落在**那一格的 `w:tc` 里**（不是浮到纸面上）：那一格的内容里就有
    tc = re.search(r"<w:tc>.*?</w:tc>", vert, re.S).group(0)
    assert "<w:textDirection" in tc, "没落进格内容：%s" % tc
    # 🔴 与 `angle` 那条边界**不同**：格子里没有浮框那一套，而 textDirection 照样在
    assert "<w:drawing" not in tc and "<w:pict" not in tc, "格里冒出了浮框（`w:tc` 里没有可用的锚定方式）"
    # 🔴 页面那一档的 `eaVert` 浮框**不许跟进来**（两条路只许开一条）
    assert 'vert="eaVert"' not in vert, "格里的竖排也发了页面那套 `eaVert` 浮框"



def test_docx_文字的行内三样_背景色_上下标_着重号():
    """用户口径 2026-10-13（第一百二十二轮：「文本编辑态设置的内容还欠缺」那一串里点的名）
    —— **背景色 / 上标下标 / 着重号**三样；同一轮用户又钉了一句「**三样都按选中的字**」
    ⇒ 三样全落在 **run** 上（`w:shd` / `w:vertAlign` / `w:em`），不是段落、也不是整块。

    ⚠️ `w:rPr` 里那三项的次序是 schema 定死的（… → sz → u → **shd** → **vertAlign** → **em**），
    写反了 Word 说文档损坏、WPS 大多照收 —— 所以这里连次序一起断言。
    """
    paper = {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}
    el = {
        "kind": "text", "tier": "body", "x": 56, "y": 100, "w": 400, "h": 60,
        "text": "甲乙丙丁戊己", "runs": [
            {"text": "甲", "bg": "#ffff00"},
            {"text": "乙", "sup": True},
            {"text": "丙", "sub": True},
            {"text": "丁", "emph": "dot"},
            {"text": "戊", "emph": "circle"},
            # 几样一起挂在一段上（客户端那边这些是同一个 `textStyle` mark 上的属性）
            {"text": "己", "bg": "#ffcc00", "sup": True, "emph": "sesame",
             "color": "#ff0000", "underline": True},
        ],
    }
    xml = _doc_xml({"paper": paper, "elements": [el]})
    # ① 背景色落 `w:shd`。🔴 **不是** `w:highlight`：后者只认那几个**具名**颜色，
    #    任意十六进制会被悄悄换成 Word 自己的黄（画布上给的就是任意十六进制）。
    assert '<w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>' in xml, xml
    assert '<w:shd w:val="clear" w:color="auto" w:fill="FFCC00"/>' in xml, xml
    assert "<w:highlight" not in xml, "具名高亮会把 #ffcc00 换成 Word 自己的黄"
    # ② 上标 / 下标（互斥，各落各的 `w:vertAlign`）
    assert '<w:vertAlign w:val="superscript"/>' in xml
    assert '<w:vertAlign w:val="subscript"/>' in xml
    # ③ 着重号：**三档形状 ⇒ 三个 `w:val`**，映射按真机渲染量出来的（见 `_EMPH_VAL`）——
    #    ⚠️ 这里**故意**不是「形状名 = `w:val`」：点落的是 `underDot`。照名字对号会把
    #    「点」写成 `dot`，中文下渲染出来一样，但换个语境（非中日韩）`dot` 会跑字上去。
    assert '<w:em w:val="underDot"/>' in xml   # 点 ⇒ 字下实心点
    assert '<w:em w:val="circle"/>' in xml      # 圈 ⇒ 字上空心圈
    assert '<w:em w:val="comma"/>' in xml       # 逗号 ⇒ 字上逗号（模型里那档叫 `sesame`）
    # ④ 几样一起挂的那一段：**同一个 `w:r` 里全都有**（不许拆成几个 run 各管一样）
    m = re.search(r"<w:r>(?:(?!</w:r>).)*?>己<(?:(?!</w:r>).)*?</w:r>", xml, re.S)
    assert m, "第六段（己）没落出来"
    one = m.group(0)
    for piece in ('<w:color w:val="FF0000"/>', '<w:u w:val="single"/>',
                  '<w:shd w:val="clear" w:color="auto" w:fill="FFCC00"/>',
                  '<w:vertAlign w:val="superscript"/>', '<w:em w:val="comma"/>'):
        assert piece in one, "%s 没跟同一段：%s" % (piece, one)
    # ⑤ `w:rPr` 的次序（schema 定死）
    rpr = re.search(r"<w:rPr>.*?</w:rPr>", one, re.S).group(0)
    order = [rpr.index(t) for t in ("<w:color ", "<w:sz ", "<w:u ", "<w:shd ", "<w:vertAlign ", "<w:em ")]
    assert order == sorted(order), "rPr 次序 color → sz → u → shd → vertAlign → em，实际 %r" % order

    # ---- 阴性对照：三样都没带 ⇒ `w:rPr` 里一个标签都不多（老文件逐位不变） ----
    plain = {**el, "text": "甲乙", "runs": [{"text": "甲乙"}]}
    px = _doc_xml({"paper": paper, "elements": [plain]})
    for tag in ("<w:shd", "<w:vertAlign", "<w:em "):
        assert tag not in px, "%s 在没勾选时也落了下来" % tag
    # 阴性对照之二：**不认识的形状一个标签都不发**（老客户端若发来 'over'/'under'，
    # 那是第 122–135 轮那两个位置值，这一轮起模型里存的是形状 —— 不认识就当没有，
    # 不许猜、更不许按名字硬套一个 `w:val`）
    for bogus in ("over", "under", "triangle", "double-circle", "comma", ""):
        bad = {**el, "text": "甲乙", "runs": [{"text": "甲", "emph": bogus}, {"text": "乙"}]}
        bx = _doc_xml({"paper": paper, "elements": [bad]})
        assert "<w:em " not in bx, "形状 %r 不认，却落了 w:em" % bogus


def test_docx_文字选字体与自由字号_中英两格都跟着走():
    """用户口径 2026-10-13 第一百二十二轮：「字体 ＋ 自由字号」两格（右栏编辑态的「排版」块）。

    🔴 盯的是**那个静默的坑**：`_text_el` 从前**恒给 `w:eastAsia="宋体"`** ⇒ 选了楷体会落成
    `w:ascii="楷体" w:eastAsia="宋体"` —— 西文楷体、**中文仍是宋体**，屏幕上「只改了一半」，
    而文档照开、一个字都不报。
    字号那一格：`size`（自由 px）**盖过** `tier` 档位表（`w:sz` = px × 1.5 半磅）。
    """
    paper = {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}
    el = {"kind": "text", "tier": "body", "x": 56, "y": 100, "w": 400, "h": 60,
          "text": "楷体十八", "runs": [{"text": "楷体十八"}], "font": "楷体", "size": 18}
    xml = _doc_xml({"paper": paper, "elements": [el]})
    # ① 中英两格**同一个名字**（表里给的就是中文字体名，与页眉页脚那条路同一个写法）
    assert xml.count('w:ascii="楷体" w:hAnsi="楷体" w:eastAsia="楷体"') == 2, xml  # 那段字 + 段落标记
    assert "宋体" not in xml, "选了字体之后中文字格仍是宋体（就是那个静默的坑）"
    # ② 自由字号盖过档位：18px → 27 半磅（`tier: body` 那份 14px → 21 一个都不许留）
    assert '<w:sz w:val="27"/>' in xml
    assert '<w:sz w:val="21"/>' not in xml, "档位表把自由字号盖回去了"
    # ③ 行距跟着**自由字号**走：1.45 × 18px = 26.1px → 391 twips
    #    （量字那一层 `textSizeOf` 与这里是同一个数，两边分家就是「导出的行与画布对不上」）
    assert '<w:spacing w:line="391" w:lineRule="exact"/>' in xml, xml

    # ---- 阴性对照：两格都没填 ⇒ 老那对（SimSun / 宋体 ＋ 档位那号字）一字不动 ----
    plain = {k: v for k, v in el.items() if k not in ("font", "size")}
    px = _doc_xml({"paper": paper, "elements": [plain]})
    assert px.count('w:ascii="SimSun" w:hAnsi="SimSun" w:eastAsia="宋体"') == 2, px
    # ⚠️ 判据只能认 `w:rFonts` 里那一格：这两个字**本身**就是文档正文（「楷体十八」）
    assert '="楷体"' not in px, "没选字体却把字体名写进了 rFonts"
    assert '<w:sz w:val="21"/>' in px and '<w:sz w:val="27"/>' not in px


def test_docx_段落三样_段间距与首行缩进与悬挂_一段一个w_p():
    """用户口径 2026-10-13 第一百二十二轮：段间距 / 首行缩进 / 悬挂缩进，
    并且把「段落」钉死了 —— **「每个换行＝一段」**（不是「空行分段」、也不是「整块一段」）。

    🔴 **为什么必须换浮框**：这三样按定义就是**逐段落**的（一段一个 `w:pPr`），
    而 `w:framePr` 那条路上「一个元素只能出一个 `w:p`」—— 多段各自带同一份 framePr
    会**全叠在一个位置**（`_run` 的注里记着这个坑）。所以见任一位就走
    `_dml_rot_box` 的 `w:txbxContent`（框里装多段本来就是它的本分）。
    🔴 **`w:firstLine` 与 `w:hanging` 互斥**（schema 二选一）：口径以 Word 为准
    （用户 2026-10-19）：首行 = `indentLeft + indent`、其余行 = `indentLeft + hang`，
    于是 `w:left = indentLeft + hang`、首行偏移 = `indent − hang`（负 ⇒ `w:hanging`）。
    ⚠️ **段间距只加在第二段起**（首段之上是件的上缘），且**并进同一条 `w:spacing`**
    —— 一段的 `w:pPr` 里只允许有一条。
    """
    paper = {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}
    # 正文档 14px ⇒ 一个字 = 14 × 15 = 210 twips；段间距 10px = 150 twips。
    el = {
        "kind": "text", "tier": "body", "x": 56, "y": 100, "w": 400, "h": 120,
        "text": "甲\n乙丙\n", "runs": [{"text": "甲\n乙丙\n"}],
        "para": 10, "indent": 2, "hang": 1,
    }
    xml = _doc_xml({"paper": paper, "elements": [el]})

    def one(_el):
        return _doc_xml({"paper": paper, "elements": [_el]})

    # ① 三段（**末尾那个换行也算一段** —— 画布上它占一行）⇒ 框里三个 `w:p`
    m = re.search(r"<w:txbxContent>(.*?)</w:txbxContent>", xml, re.S)
    assert m, "没走浮框那条路（多段走 framePr 会全叠在一个位置上）：%s" % xml
    box = m.group(1)
    assert box.count("<w:p>") == 3, "段数不对（每个换行＝一段）：%s" % box
    # 末段是空段 ⇒ **空 `w:p` 也在**（画布上那一行是空的、但占着高度），不是被过滤掉
    assert box.endswith("</w:p>") and "</w:pPr></w:p>" in box, box
    # ② 段边界落成**段**而不是 `w:br/`（落成 br 的话段间距 / 缩进就没地方挂）
    assert "<w:br/>" not in box, "换行还是落成了 w:br：%s" % box
    # ③ 首行缩进 2 字 + 悬挂 1 字 ⇒ `w:left="210" w:firstLine="420"`（**每段各一条**）
    assert box.count('<w:ind w:left="210" w:firstLine="420"/>') == 3, box
    assert "w:hanging" not in box, "两个都给时应当用 w:firstLine（相对 w:left），不是 w:hanging"
    # ④ 段间距：**只挂第 2、3 段**，且**并进已有那条 `w:spacing`**（`w:before` 在前）
    assert box.count('<w:spacing w:before="150" w:line=') == 2, box
    assert box.count("<w:spacing ") == 3, "有几段就该有几条 spacing：%s" % box
    # ⑤ `w:pPr` 次序（schema 定死）：autoSpace → spacing → ind → jc
    first = re.search(r"<w:pPr>(.*?)</w:pPr>", box, re.S).group(1)
    order = [first.index(t) for t in ("<w:autoSpaceDE", "<w:spacing ", "<w:ind ", "<w:jc ")]
    assert order == sorted(order), "pPr 次序 spacing → ind → jc，实际 %r：%s" % (order, first)

    # ⑥ 与「转过 / 竖排」叠着用：**一个框、框里多段、框体照样转 / 照样竖**
    spun = one({**el, "angle": 30})
    assert '<a:xfrm rot="1800000">' in spun and spun.count("<w:p>") == 4, spun
    vert = one({**el, "vertical": True})
    assert '<wps:bodyPr rot="0" vert="eaVert"' in vert, vert

    # ---- 单独一样也给得动（三样各管各的） ----
    # 只给悬挂 ⇒ `w:left="H" w:hanging="H"`（首行不动、其余行让 H）
    hang = one({"kind": "text", "tier": "body", "x": 56, "y": 100, "w": 400, "h": 60,
                "text": "甲乙", "runs": [{"text": "甲乙"}], "hang": 2})
    assert '<w:ind w:left="420" w:hanging="420"/>' in hang, hang
    assert "w:firstLine" not in hang, hang
    # 只给首行 ⇒ `w:firstLine`（没有 `w:left`）
    ins = one({"kind": "text", "tier": "body", "x": 56, "y": 100, "w": 400, "h": 60,
               "text": "甲乙", "runs": [{"text": "甲乙"}], "indent": 2})
    assert '<w:ind w:firstLine="420"/>' in ins, ins
    # 只给左缩进 ⇒ 只写 `w:left`
    left = one({"kind": "text", "tier": "body", "x": 56, "y": 100, "w": 400, "h": 60,
                "text": "甲乙", "runs": [{"text": "甲乙"}], "indentLeft": 2})
    assert '<w:ind w:left="420"/>' in left, left
    # 左缩进 + 悬挂 ⇒ 其余行 = 左 + 悬挂，首行 = 左 ⇒ w:left=630, hanging=210
    lh = one({"kind": "text", "tier": "body", "x": 56, "y": 100, "w": 400, "h": 60,
              "text": "甲乙", "runs": [{"text": "甲乙"}], "indentLeft": 2, "hang": 1})
    assert '<w:ind w:left="630" w:hanging="210"/>' in lh, lh
    # 只给段间距：仍走多段（`w:before` 得有个落点），但**一条 `w:ind` 都不写**
    gap = one({"kind": "text", "tier": "body", "x": 56, "y": 100, "w": 400, "h": 60,
               "text": "甲\n乙", "runs": [{"text": "甲\n乙"}], "para": 10})
    assert gap.count('<w:spacing w:before="150" w:line=') == 1, gap
    assert "<w:ind " not in gap, "没给缩进却写了 w:ind：%s" % gap

    # ---- 阴性对照：三样都不给 ⇒ **老那一段逐字节不变**（这一族有逐字节比对的单测） ----
    plain = {k: v for k, v in el.items() if k not in ("para", "indent", "hang")}
    px_xml = one(plain)
    assert "<w:txbxContent>" not in px_xml and "<w:drawing" not in px_xml, "没给三样却走了浮框"
    assert "<w:ind " not in px_xml and "w:before=" not in px_xml, px_xml
    assert px_xml.count("<w:p>") == 1, "没给三样却出了多个 w:p"
    assert "<w:br/>" in px_xml, "没给三样时换行仍应落 `w:br/`（老那一段）"
    assert one({**plain, "para": 0, "indent": 0, "hang": 0}) == px_xml, "0 与没给这个键落出来的字节不一样"

    # ---- 已知边界：格里的件退回老路（`w:tc` 里没有可靠的浮框锚定，见 `_cell_body`） ----
    in_cell = canvas_docx._text_el(el, in_cell=True)
    assert "<w:drawing" not in in_cell and "<w:ind " not in in_cell, "格里的件也走了浮框：%s" % in_cell
    assert in_cell.count("<w:p>") == 1 and "<w:br/>" in in_cell, in_cell


# ---------------------------------------------------------------------------
# 整份导出（第一百二十四轮）：`{ pages: [ {paper, elements[]}, … ] }` ⇒ 一页一节
# ---------------------------------------------------------------------------

def _page(w_mm: float, text: str, h_mm: float = 297.0) -> dict:
    return {
        "paper": {"wMm": w_mm, "hMm": h_mm, "marginMm": {"top": 15, "right": 15, "bottom": 15, "left": 15}},
        "elements": [{"kind": "text", "tier": "body", "x": 56, "y": 100, "w": 400, "h": 60,
                      "text": text, "runs": [{"text": text}]}],
    }


def test_docx_多页_一页一节_每节带自己的纸型():
    """用户口径：连通那份**三页**，导出的 Word 只有一页。

    形状是 `{ pages: [ {paper, elements[]} … ] }`（客户端 `planAllOf` 给的）。
    判据是**数节、数分节符、逐节比纸型**，不是「字符串里有个 sectPr」。
    """
    three = [_page(210.0, "甲"), _page(210.0, "乙"), _page(297.0, "丙", 210.0)]  # 第 3 页 A4 横
    xml = _docx_xml(canvas_docx.build({"pages": three}))

    assert xml.count("<w:sectPr>") == 3, "三页该有三个节，实际 %d" % xml.count("<w:sectPr>")
    # 非末页各挂一个**分节符**（挂在压平的空段上）；末页那个在 body 末尾。
    assert xml.count('<w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr><w:sectPr>') == 2, xml[-800:]
    assert xml.rstrip().endswith("</w:sectPr></w:body></w:document>"), "末节的 sectPr 不在 body 末尾"

    # 🔴 **每节带自己那一页的纸型**：前两节 210×297、第三节 297×210（横）
    pgsz = re.findall(r'<w:pgSz w:w="(\d+)" w:h="(\d+)"/>', xml)
    assert len(pgsz) == 3, pgsz
    assert pgsz[0] == pgsz[1] and pgsz[0][0] < pgsz[0][1], "前两节该是 A4 竖：%s" % (pgsz,)
    assert pgsz[2][0] > pgsz[2][1], "第 3 页 A4 横，那一节该是横的：%s" % (pgsz,)

    # 三页的字都在，而且**各在自己那一节里**（= 出现的位置随页序递增）
    at = [xml.find(">%s<" % t) for t in ("甲", "乙", "丙")]
    assert -1 not in at, "有字没进导出件：%s" % (at,)
    assert at == sorted(at), "三页的字没按页序落：%s" % (at,)


def test_docx_多页_分节符那一段必须是压平的():
    """🔴 分节符所在的那一段**要占正文流**：留成普通空段的话，凭空多出来的一行足以把
    本节内容顶到下一张纸（= 凭空多一页，且不报错）。所以它必须 `line=1 exact` ＋ `sz=2`。
    """
    xml = _docx_xml(canvas_docx.build({"pages": [_page(210.0, "甲"), _page(210.0, "乙")]}))
    # ⚠️ 锚点要**钉在「这一段的 pPr 从头到 sectPr、中间不许跨过 `</w:p>`」**上：
    #    正文里别的宿主段落也是 `<w:p><w:pPr>` 开头，宽松的非贪婪匹配会从**第一个**宿主段
    #    一路吃到下面那个分节符（假绿：量的是别人的 pPr）。阴性对照写在这条里。
    got = re.findall(r"<w:p><w:pPr>((?:(?!</w:p>).)*?)<w:sectPr>", xml, re.S)
    assert len(got) == 1, "只该有一个分节符段，实际 %d 个：%s" % (len(got), got)
    brk = got[0]
    assert brk == ('<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>'
                   '<w:spacing w:before="0" w:after="0" w:line="1" w:lineRule="exact"/>'
                   '<w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr>'), "分节符那一段没压平：%s" % brk
    assert 'w:line="1" w:lineRule="exact"' in brk and 'w:jc' not in brk, brk


def test_docx_多页_单页与老形状逐字节相同():
    """阴性对照：**单页那条路一个字节都不许变**（本族满篇字节闸压在上面）。

    三条一起钉：① 老形状仍只有一个 sectPr、且**一个分节符都不多**；
    ② `pages` 长度 1 ⇒ 与老形状**逐字节相同**（不挂分节符、sectPr 取 `pages[-1]`）；
    ③ 老形状的计划里**没有** `pages` 这一位。
    """
    one = _page(210.0, "甲")
    old = canvas_docx.build(one)
    xml = _docx_xml(old)
    assert xml.count("<w:sectPr>") == 1, "单页却出了多个节"
    assert "w:lineRule=\"exact\"/><w:rPr><w:sz w:val=\"2\"/><w:szCs w:val=\"2\"/></w:rPr><w:sectPr>" not in xml, \
        "单页却挂了分节符"
    assert canvas_docx.build({"pages": [one]}) == old, "pages 长度 1 与老形状落出来的字节不一样"


# ---------------------------------------------------------------------------
# 行首公式不许被居中（第一百二十六轮）
# ---------------------------------------------------------------------------


def _segs(*parts) -> list:
    """`segs` 简写：`("t", 文字)` / `("m", LaTeX)`。"""
    return [{"kind": "text" if k == "t" else "math", "value": v} for k, v in parts]


def _math_plan(segs: list, align: str = "left") -> dict:
    return {
        "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
        "elements": [{"kind": "text", "tier": "body", "x": 56, "y": 100, "w": 400, "h": 120,
                      "align": align, "segs": segs}],
    }


_OM = '<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>'
_WRAP_LEFT = '<m:oMathPara><m:oMathParaPr><m:jc m:val="left"/></m:oMathParaPr>'


def test_docx_行首公式要跟着段落对齐():
    """🔴 用户报的「左对齐的文本导出后居中了」。

    根因：**行首就是公式**的那一行，引擎把它当成独立公式段（等价 `m:oMathPara`），
    而那个 `m:oMathPara` 的 `m:jc` **缺省是 `center`** —— 段落自己那句 `w:jc` 管不到它。
    真机（WPS）：行首是文字的行 x=120（对），行首是公式的行 x=381（页心，错）。

    修法：**只把行首那个** `m:oMath` 套进 `m:oMathPara`，`m:jc` 抄这一段的 `align`。
    """
    xml = _docx_xml(canvas_docx.build(_math_plan(_segs(
        ("t", "1. 设集合 "), ("m", "A"), ("t", "\n"), ("m", "A.\\{2\\}"),
    ))))
    assert xml.count("<m:oMath>") == 2, "两条公式都要在：%s" % xml
    assert xml.count("<m:oMathPara>") == 1, "只该套**行首**那条：%s" % xml
    assert _WRAP_LEFT + "<m:oMath>" in xml, "行首那条没套上 left：%s" % xml
    assert 'm:val="center"' not in xml, "行首公式不该走缺省的居中：%s" % xml
    # 阴性对照：**行内**那条（「设集合」后面那个）一个字节都不许被套
    head = xml.split("<m:oMathPara>")[0]
    assert head.count("<m:oMath>") == 1, "行内公式被套走了：%s" % head


def test_docx_行首公式_居中段落照旧居中():
    """同一个套法，`m:jc` 抄的是**这一段自己**的对齐 ⇒ 居中的段落仍居中（画布是所见即所得）。"""
    xml = _docx_xml(canvas_docx.build(_math_plan(_segs(("m", "x")), align="center")))
    assert '<m:oMathParaPr><m:jc m:val="center"/>' in xml, xml
    assert '<w:jc w:val="center"/>' in xml, "段落自己那句也不许丢"


def test_docx_行首公式_同一行两段只套第一段():
    """`$a$$b$`：真机量过，**两段都套会被拆成两行**，只套第一段则两段留在同一行。"""
    xml = _docx_xml(canvas_docx.build(_math_plan(_segs(("m", "a"), ("m", "b")))))
    assert xml.count("<m:oMath>") == 2 and xml.count("<m:oMathPara>") == 1, xml
    after = xml.split("</m:oMathPara>")[1]
    assert after.startswith("<m:oMath>"), "套住的该是第一段：%s" % after
    assert after.count("<m:oMath>") == 1, "第二段也被套了：%s" % after


def test_docx_行内公式一个字节不许动():
    """阴性对照（本族满篇字节闸）：公式前面已经有字 ⇒ **原串返回**（`is`，不是 `==`）。"""
    inline = '<w:r><w:t xml:space="preserve">Q1: </w:t></w:r>' + _OM
    assert canvas_docx._math_line_align(inline, "left") is inline, "行内公式被套了"
    plain = '<w:r><w:t xml:space="preserve">纯文字</w:t></w:r>'
    assert canvas_docx._math_line_align(plain, "left") is plain, "没公式的段落被动了"
    xml = _docx_xml(canvas_docx.build(_math_plan(_segs(("t", "Q1: "), ("m", "x"), ("t", " 完")))))
    assert "<m:oMathPara>" not in xml, "行内公式不该套 oMathPara：%s" % xml
    assert "<m:oMath>" in xml, "公式本身要还在"


def test_docx_行首公式_空的w_r垫在前面挡不住():
    """真机量过：`<w:br/>` 后面先来一个**空 `w:r`** 再放公式，照样是 381（居中）。

    所以判据必须是「这一行有没有出现**真字**」，空 `<w:t>` / 纯空白都不算 ——
    否则修不掉这个形状（而 `_run("\\n")` 落出来的正是「br ＋ 空 `w:t`」）。
    """
    runs = '<w:r><w:br/><w:t xml:space="preserve"></w:t></w:r>' + _OM
    out = canvas_docx._math_line_align(runs, "left")
    assert out is not runs and _WRAP_LEFT in out, "空 w:r 垫在前面，行首那条仍要套：%s" % out


def test_docx_老计划格里行首公式也跟着格的对齐():
    """🔴 老计划那条路（`_table_el` 里逐格拼 `w:p`）**不走 `_para`**，得单独接上。

    这一路的对齐住在**格**上（`cell["jc"]`，只有 center/right 才写；没有＝引擎缺省＝左）。
    """
    plan = {
        "paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}},
        "elements": [{"kind": "table", "x": 40, "y": 60, "w": 500, "h": 200, "cols": 1,
                      "grid": [[{"t": "A.\\{2\\}", "segs": _segs(("m", "A.\\{2\\}"))}]]}],
    }
    xml = _docx_xml(canvas_docx.build(plan))
    assert _WRAP_LEFT in xml, "格里的行首公式也要套（否则跟着缺省居中走）：%s" % xml
    # 居中的格照旧居中
    plan["elements"][0]["grid"][0][0]["jc"] = "center"
    assert '<m:oMathParaPr><m:jc m:val="center"/>' in _docx_xml(canvas_docx.build(plan))


def test_docx_行盒比字体自然行盒矮时走死高():
    """🔴 用户报的「连通的最后一页文本没有显示完整，导出 word 后有部分被截」（第一百二十七轮）。

    `atLeast` 是**最小值**，可它管不到一个地方：**行盒高比字体自己的行盒还矮时它一个数都不认**，
    引擎按字体自己的行盒排。真机实测（WPS，宋体 14px）：自然行盒 ≈ 18.17px，`w:line="252"`
    （16.8px，即 `lh:1.2`）被无视，排出来还是 18.17px。画布那边 `.blk{line-height}` 是**死数**
    ⇒ 同一件字画布排得下 60 行、Word 只排得下 56 行，而链上的字正是**按画布的 60 行切**的
    ⇒ 末几行在 Word 里被裁掉（屏幕上就是「最后一页那一截没了」）。

    判据分三档，缺一档都会咬到别的形状：
    · 纯文字、行盒够高 ⇒ `exact`（与画布同一个数）；
    · 段里有**行内公式** ⇒ `atLeast`（`exact` 会把分式裁掉一半，2026-10-11 实测）；
    · 段里有**比行盒更大的字号**（`lh < 1` 那一档）⇒ `atLeast`（别去裁字形的上下缘）。
    """
    # ① 纯文字 + 矮行盒 ⇒ 死高，而且写的**就是画布那个数**（1.2 × 14px = 16.8px → 252 twips）
    el = {"kind": "text", "tier": "body", "x": 56, "y": 100, "w": 329, "h": 1011, "lh": 1.2,
          "text": "连通的字", "runs": [{"text": "连通的字"}]}
    xml = _doc_xml({"paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}, "elements": [el]})
    assert '<w:spacing w:line="252" w:lineRule="exact"/>' in xml, xml

    # ② 同一个行盒，段里换成行内公式 ⇒ 退回下限（否则公式被裁）
    m = _math_plan(_segs(("t", "Q1: "), ("m", "\\frac{1}{5}")))
    m["elements"][0]["lh"] = 1.2
    mx = _docx_xml(canvas_docx.build(m))
    assert '<w:spacing w:line="252" w:lineRule="atLeast"/>' in mx, mx
    assert "<m:oMath>" in mx, "公式本身要还在"

    # ③ 字号比行盒还大（`lh < 1`）⇒ 也退回下限：`exact` 是死高，会去裁字形的上下缘
    big = {"kind": "text", "tier": "body", "x": 56, "y": 100, "w": 329, "h": 400,
           "lh": 0.8, "size": 18, "runs": [{"text": "十八号字"}]}
    bx = _doc_xml({"paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}, "elements": [big]})
    # 0.8 × 18px = 14.4px → 216 twips；字号 27 半磅 = 18px > 14.4px
    assert '<w:spacing w:line="216" w:lineRule="atLeast"/>' in bx, bx

    # ---- 阴性对照一：**行盒 = 字体自身那一档**（`lh:1`）⇒ 不算「比行盒更大」，走死高 ----
    # 判据差 0.5px 的余量就在这里：`w:sz/1.5` 与行盒**相等**时不许误判成 `atLeast`。
    eq = dict(el, lh=1.0)
    ex = _doc_xml({"paper": {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}, "elements": [eq]})
    assert '<w:spacing w:line="210" w:lineRule="exact"/>' in ex, ex

    # ---- 阴性对照二：`line_px` 为 0 ⇒ 这一位根本用不上，一个 `w:spacing` 都不许多 ----
    assert canvas_docx._line_spacing(0.0, 0.0, canvas_docx._line_rule(0.0, "<w:r/>")) == ""
    # `_line_rule` 直接对着内容串判（不走计划）—— 两样「更高的东西」各一条
    assert canvas_docx._line_rule(20.3, '<w:r><w:t>x</w:t></w:r>') == "exact"
    assert canvas_docx._line_rule(20.3, _OM) == "atLeast"
    assert canvas_docx._line_rule(20.3, '<w:r><w:rPr><w:sz w:val="40"/></w:rPr><w:t>x</w:t></w:r>') == "atLeast"


def test_docx_行首公式提升成oMathPara之后仍算有公式():
    """`_line_rule` 拿的是**过完 `_math_line_align` 的那一份**（`_para` 里就这个顺序）。

    行首那条公式被提升成 `<m:oMathPara>` 之后，`<m:oMath` 这个子串**照样命中**
    （`m:oMathPara` 本身就以它开头）—— 顺序反过来就会判成纯文字、写死高、把分式裁掉。
    """
    runs = _OM
    aligned = canvas_docx._math_line_align(runs, "left")
    assert aligned != runs and "<m:oMathPara>" in aligned, aligned
    assert canvas_docx._line_rule(16.8, aligned) == "atLeast", aligned


def test_docx_有着重号的那一段行距退回atLeast_否则记号被裁一半():
    """用户口径 2026-10-14：「导 word 后由于行高不够，着重号被截了一半」。

    真机复现（WPS）：body 档 14px + 行距 1.0 ⇒ `w:line=210 w:lineRule=exact` ⇒ 字上的「圈」
    被削成**一条线**、「逗号」**整个没了**（字下那颗点反而完好 —— 框是 `auto`、向下长得开）。
    修法与行内公式同一条：**行盒里有着重号就不再写死高**（`atLeast` 让它自己长）。

    阴性对照两条：
      · 不带着重号的那一段**照旧 `exact`** —— 缺省行距 1.45 时两档读数逐位相同（记号本来就在
        行盒里），这条只该动本来就在被裁的那些行；
      · 这是**段落级**的判据，不是「整份都不写死高」。
    """
    paper = {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}
    el = {
        "kind": "text", "tier": "body", "x": 56, "y": 100, "w": 400, "h": 60,
        "lh": 1.0, "text": "甲乙",
        "runs": [{"text": "甲", "emph": "circle"}, {"text": "乙"}],
    }
    xml = _doc_xml({"paper": paper, "elements": [el]})
    assert 'w:line="210"' in xml, xml
    assert 'w:lineRule="atLeast"' in xml, "有着重号的那一段没退回 atLeast，记号会被 exact 裁掉"
    assert 'w:lineRule="exact"' not in xml, xml

    plain = {**el, "text": "甲乙", "runs": [{"text": "甲乙"}]}
    px = _doc_xml({"paper": paper, "elements": [plain]})
    assert 'w:lineRule="exact"' in px, "没有着重号的那一段不该跟着改（阴性对照）"


def test_docx_全空的行高写exact_免得引擎按自己的行距撑高压住下一行():
    """用户口径 2026-10-17：「导出后挤在一起，是不是因为表格里没有内容」。

    空单元格里只剩一个空段落：`atLeast` 允许 WPS 按它自己的缺省行距把行撑高 ⇒ 整张表比模型
    高一截，压住下面那一行文字（画布上不重叠、导出件里重叠）。空行**没有内容可裁** ⇒
    钉死到计划行高；有内容的行照旧 `atLeast`（内容不能被裁）。
    """
    paper = {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}
    empty = {
        "kind": "table", "x": 56, "y": 100, "w": 400, "h": 48, "cols": 2,
        "grid": [[{"c": []}, {"c": []}], [{"c": []}, {"c": []}]],
        "rowHpx": [24, 24],
    }
    xml = _doc_xml({"paper": paper, "elements": [empty]})
    assert xml.count('<w:trHeight w:val="360" w:hRule="exact"/>') == 2, xml

    filled = {
        "kind": "table", "x": 56, "y": 100, "w": 400, "h": 48, "cols": 2,
        "grid": [[{"t": "甲"}, {"t": ""}], [{"t": ""}, {"t": ""}]],
        "rowHpx": [24, 24],
    }
    xml2 = _doc_xml({"paper": paper, "elements": [filled]})
    assert xml2.count('<w:trHeight w:val="360" w:hRule="atLeast"/>') == 1, "有字那一行不该被钉死"
    assert xml2.count('<w:trHeight w:val="360" w:hRule="exact"/>') == 1, "全空那一行该钉死"


def test_docx_填空的引导线写进下划线字符_实线保持原样():
    """引导线（2026-10-19）：Word 没有「填空件」这种对象，线仍靠字符拼。
    `dot` / `dash` 只换拼线用的字符；缺省实线必须与从前**逐字节同义**（还是 `＿`）。"""
    paper = {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}
    base = {"kind": "fill", "x": 56, "y": 100, "w": 200, "h": 24, "span": 96, "style": "underline"}

    solid = _doc_xml({"paper": paper, "elements": [dict(base)]})
    assert "＿" in solid and "·" not in solid and "‐" not in solid, solid

    dot = _doc_xml({"paper": paper, "elements": [dict(base, leader="dot")]})
    assert "·" in dot and "＿" not in dot, dot

    dash = _doc_xml({"paper": paper, "elements": [dict(base, leader="dash")]})
    assert "‐" in dash and "＿" not in dash, dash

    blank = _doc_xml({"paper": paper, "elements": [dict(base, style="blank")]})
    assert "［　" in blank, "blank 样式没给引导线时仍是全角空格"

    blank_dot = _doc_xml({"paper": paper, "elements": [dict(base, style="blank", leader="dot")]})
    assert "［·" in blank_dot, "blank + 点线：括号里换成点"


def test_docx_公式编号用居中加右制表位摆在同一行():
    """行间公式编号（2026-10-19）：公式居中、编号右缘，靠两个制表位（Word 的标准做法）。"""
    paper = {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}
    el = {"kind": "formula", "x": 56, "y": 100, "w": 400, "h": 40, "tex": "x^2", "number": "1"}
    xml = _doc_xml({"paper": paper, "elements": [el]})
    assert '<w:tab w:val="center" w:pos="3000"/>' in xml, "居中制表位 = 半宽（400px * 15 = 6000 twip）"
    assert '<w:tab w:val="right" w:pos="6000"/>' in xml, "右制表位 = 整宽"
    assert "(1)" in xml, "编号没带括号就补上"

    given = _doc_xml({"paper": paper, "elements": [dict(el, number="（2）")]})
    assert "（2）" in given and "（（2））" not in given, "已经带括号的不重复补"

    plain = _doc_xml({"paper": paper, "elements": [{k: v for k, v in el.items() if k != "number"}]})
    assert "<w:tabs>" not in plain, "没有编号就不该写制表位（阴性对照）"


def test_docx_题号后的制表符落成wtab且自定义停靠点生效():
    """题号列（2026-10-19）：模型里是真 `\\t`，Word 那边必须是 `w:tab/` + `w:tabs`。
    字面制表符塞进 `w:t` 只会被当空白折掉 —— 导出件与画布就分家了。"""
    paper = {"wMm": 210.0, "hMm": 297.0, "marginMm": {}}
    el = {
        "kind": "text", "x": 56, "y": 100, "w": 600, "h": 24, "tier": "body",
        "text": "1.\t若集合", "tabStops": [1.5], "hang": 1.5,
    }
    xml = _doc_xml({"paper": paper, "elements": [el]})
    assert "<w:tab/>" in xml, "制表符要落成 w:tab，不能留在 w:t 里"
    assert "\t" not in xml, "document.xml 里不许可字面制表符"
    assert '<w:tabs><w:tab w:val="left" w:pos="315"/></w:tabs>' in xml, "1.5 字 = 315 twip"

    leader = _doc_xml({"paper": paper, "elements": [dict(el, tabLeader="dot")]})
    assert '<w:tab w:val="left" w:pos="315" w:leader="dot"/>' in leader

    plain = _doc_xml({"paper": paper, "elements": [{k: v for k, v in el.items() if k not in ("tabStops", "hang", "tabLeader")}]})
    assert "<w:tabs>" not in plain, "没设停靠点就不该写 w:tabs（阴性对照）"

    # 行内制表符在两个文字出口（`_run` / `_rich_run`）都得换——带 runs 的那条走后者
    rich = _doc_xml({"paper": paper, "elements": [dict(el, runs=[{"text": "1.\t若集合"}])]})
    assert "<w:tab/>" in rich and "\t" not in rich


if __name__ == "__main__":
    fns = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for fn in fns:
        fn()
        print("ok", fn.__name__)
    print(chr(10) + "%d 条全过" % len(fns))