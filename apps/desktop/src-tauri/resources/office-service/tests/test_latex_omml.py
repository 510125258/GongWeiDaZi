# -*- coding: utf-8 -*-
"""LaTeX→OMML 的判据。

这一层错了的症状**只在 Word 里看得见**：公式是源码、或者 Word 直接报「文档已损坏」——
而画布、PDF、PNG 三处全是对的（它们走 MathML / 走浏览器）。所以这些钉子钉在这儿：

- **结构对不对**：分式/根式/上下标/定界符/上划线各产出哪个 `m:` 元素
- **符号与函数名**：`\\pi` 出 π、`\\sin` 出正体 sin、`\\{` 出 `{`（**不能多一个反斜杠**）
- **认不出来的一律降级成文字**：矩阵、`\\foo`、各种残缺输入 —— **永不抛错**，
  因为一条公式不该让整份导出失败
- **XML 得好**：每条产出都用真实命名空间包起来解析一遍（`m:` 前缀不声明是没法单独解析的，
  这一步同时钉住了「前缀有没有写对」）

跑法（随包 python 没有 pytest，用系统 python）：
    python -m pytest apps/client/src-tauri/resources/office-service/tests/test_latex_omml.py
"""
import pathlib
import sys
import xml.etree.ElementTree as ET

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from office_service.latex_omml import to_omml  # noqa: E402

M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"
W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def omml(tex: str) -> str:
    """产出 + 顺手验 XML（包上真实命名空间再解析）。"""
    out = to_omml(tex)
    if out:
        ET.fromstring('<w:document xmlns:w="%s" xmlns:m="%s">%s</w:document>' % (W_NS, M_NS, out))
    return out


def test_frac_goes_to_m_frac():
    out = omml(r"\frac{\pi}{6}")
    assert "<m:f>" in out and "<m:num>" in out and "<m:den>" in out
    assert "π" in out and ">6<" in out


def test_sup_sub_and_both():
    assert "<m:sSup>" in omml("x^{2}")
    assert "<m:sSub>" in omml("F_{1}")
    both = omml("x_1^2")
    assert "<m:sSubSup>" in both
    assert both.index("<m:sub>") < both.index("<m:sup>")  # 顺序有讲究：sub 在前


def test_sqrt_and_nth_root():
    plain = omml(r"\sqrt{2}")
    assert "<m:rad>" in plain and 'm:degHide m:val="1"' in plain
    nth = omml(r"\sqrt[3]{x}")
    assert "<m:rad>" in nth and 'm:degHide m:val="0"' in nth and ">3<" in nth


def test_overline_goes_to_bar():
    out = omml(r"\overline{z}")
    assert "<m:bar>" in out and 'm:pos m:val="top"' in out and ">z<" in out


def test_left_right_become_delimiters():
    out = omml(r"\left( \frac{a}{b} \right)")
    assert "<m:d>" in out
    assert 'm:begChr m:val="("' in out and 'm:endChr m:val=")"' in out
    assert "<m:f>" in out  # 括号里那层分式还在


def test_symbols_and_funcs():
    assert "π" in omml(r"\pi") and "≤" in omml(r"\le") and "∩" in omml(r"\cap")
    assert "△" in omml(r"\triangle")
    # 函数名**正体**：`m:sty val="p"`（斜体的 sin 是三个变量，不是函数名）
    sin = omml(r"\sin\theta")
    assert '<m:sty m:val="p"/>' in sin and ">sin<" in sin and "θ" in sin


def test_escaped_brace_is_a_brace():
    """`\\{` 是那个字符本身 —— 早先它落进「不认识的命令」那条，导出成 `\\{`（多一个反斜杠）。"""
    out = omml(r"\{2,3\}")
    # ⚠️ 每个字符各自一个 `m:r`，所以别指望 `{2,3}` 连成一片 —— 逐段看
    assert 'xml:space="preserve">{</m:t>' in out
    assert 'xml:space="preserve">}</m:t>' in out
    assert "\\{" not in out and "\\}" not in out


def test_unknown_degrades_to_text():
    out = omml(r"\foo{bar}")
    assert "foo" in out and "bar" in out  # 原样留着，**不吞**


def test_matrix_env_goes_to_m_matrix():
    """矩阵 → `m:m`（**不是**降级成字面文字）。

    用户 2026-10-14 报「导出 Word 后有些公式显示不对」，就是试卷里那两个
    `\\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix}`（2×2 行列式）——
    那一版整族不支持，导出件里写着 `\\beginvmatrixa&b\\c&d\\endvmatrix`。
    """
    out = omml(r"\begin{matrix} a & b \\ c & d \end{matrix}")
    assert "<m:m>" in out and "<m:mr>" in out and out.count("<m:e>") == 4
    assert "\\begin" not in _visible_text(out)


def test_vmatrix_gets_bars_and_keeps_neighbours():
    """行列式外面是 `|…|`；且**矩阵左右还有别的算式**时不许把它们吃掉。"""
    out = omml(r"\begin{vmatrix} a & b \\ c & d \end{vmatrix} = ad - bc")
    assert "<m:m>" in out
    assert 'm:begChr m:val="|"' in out and 'm:endChr m:val="|"' in out
    text = _visible_text(out)
    assert "=ad-bc" in text.replace(" ", ""), text  # 公式剩下那半截还在


def test_matrix_cells_are_parsed_not_raw():
    """格子里的下标/分式要照常解析（`a_6` 出来是 sSub，不是字面 `a_6`）。"""
    out = omml(r"\begin{vmatrix} a_6 & 9 \\ 9 & a_8 \end{vmatrix} = 0")
    assert out.count("<m:sSub>") == 2 and "_" not in _visible_text(out)


def test_unknown_env_still_degrades_to_text():
    """`cases` / `align` 仍不支持 —— 但**连包装一起原样留着**，绝不吞内容。"""
    out = omml(r"\begin{cases} x = 1 \\ y = 2 \end{cases}")
    assert out.startswith("<m:oMath>")
    text = _visible_text(out)
    assert "cases" in text and "x=1" in text.replace(" ", "")


@pytest.mark.parametrize("bad", ["}{", r"\frac{", r"\frac{1}", r"\left(", "x^", r"\sqrt[", "####", "{a{b}"])
def test_never_raises_and_always_well_formed(bad):
    out = omml(bad)
    assert out.startswith("<m:oMath>")  # 连空产出都不许有（空产出等于公式消失）


def test_empty_input_is_empty_output():
    assert to_omml("") == ""
    assert to_omml("   ") == ""


def test_math_parts_splits_segments():
    """片段是**客户端切好的**（`ocr-html.ts` 的 `mathSegments`）—— 这里只负责分段翻。"""
    from office_service.latex_omml import math_parts

    parts = math_parts([
        {"kind": "text", "value": "设集合 "},
        {"kind": "math", "value": r"A \cap B"},
        {"kind": "text", "value": " 等于"},
    ])
    assert [k for k, _ in parts] == ["text", "math", "text"]
    assert parts[1][1].startswith("<m:oMath>") and "∩" in parts[1][1]


def test_math_parts_never_loses_content():
    """翻不成公式的片段**当文字留着**（绝不吞）；空片段跳过。"""
    from office_service.latex_omml import math_parts

    parts = math_parts([{"kind": "math", "value": "   "}, {"kind": "text", "value": ""}, {"kind": "text", "value": "甲"}])
    # 空白公式段翻不出东西 ⇒ **降级成文字**（那点空白是原文里的，留着）；空串跳过
    assert parts == [("text", "   "), ("text", "甲")]


# 真实会遇到的公式（试卷/教材的口径）。**这一组是回归网**：
# 符号表漏一个命令，症状就是导出件里冒出字面的 `\mid` 这种 —— 用户报过一次。
_REAL_FORMULAS = [
    r"A = \{x \mid -2 < x < 4\}",
    r"A \cap B = \{2, 3, 4, 5\}",
    r"z(\overline{z} + i) = 6 - 2i",
    r"\dfrac{x^{2}}{9} + \dfrac{y^{2}}{4} = 1",
    r"\cos^{2}\theta + \sin^{2}\theta = 1",
    r"x \in \mathbb{R}, y \leqslant 1",
    r"\vec{a} \cdot \vec{b} = |\vec{a}||\vec{b}|\cos\theta",
    r"\lim_{n \to \infty} \left(1 + \frac{1}{n}\right)^{n} = e",
    r"\sqrt[3]{x} \geqslant \frac{1}{2}, \quad x \neq 0",
    r"\triangle ABC \cong \triangle DEF",
    r"P(A \cup B) = P(A) + P(B) - P(A \cap B)",
    r"\sum_{k=1}^{n} k^{2} = \frac{n(n+1)(2n+1)}{6}",
    # 用户 2026-10-14 报的那两个行列式（试卷第 6/7 题）——矩阵支持补上之后加进回归网
    r"\begin{vmatrix} a & b \\ c & d \end{vmatrix} = ad - bc",
    r"\begin{vmatrix} a_6 & 9 \\ 9 & a_8 \end{vmatrix} = 0",
]


def _visible_text(xml: str) -> str:
    import re

    return "".join(re.findall(r"<m:t[^>]*>([^<]*)</m:t>", xml))


@pytest.mark.parametrize("tex", _REAL_FORMULAS)
def test_no_latex_command_survives(tex):
    """🔴 **一条命令都不许原样漏出来** —— 漏了就是「导出件里写着 `\mid`」那种（用户报过的）。"""
    import re

    text = _visible_text(omml(tex))
    # ⚠️ 这个正则少写一个反斜杠就变成「匹配 `[abc`」——它曾经就是这样，
    #    于是矩阵降级那种漏（导出件里写着 `\beginvmatrix`）从它眼皮底下过去了（2026-10-14 用户撞上）。
    leftover = re.findall(r"\\[a-zA-Z]+", text)
    assert leftover == [], "这些命令没认出来、原样落成文字了：%s" % leftover


def test_mid_is_the_such_that_bar():
    """`\mid` = ∣（U+2223）。用户报的就是它显示不对（打出的是字面 `\mid`）。"""
    text = _visible_text(omml(r"\{x \mid x > 0\}"))
    assert "∣" in text and r"\mid" not in text
