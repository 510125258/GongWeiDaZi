"""LaTeX → OMML：画布上的公式**在 Word 里是真正的公式对象**（可双击进去编辑），不是源码。

## 为什么得自己写

Word 的公式是 **OMML**（`m:` 命名空间），既不是 MathML 也不是 LaTeX。随包运行时里没有任何
现成件：画布上那份 MathML 是客户端用 temml 排的，而 MathML→OMML 的官方 XSLT 是微软的东西、
不能随包。所以这里做的是**够用的一小套** —— 覆盖识别那条链实际会吐出来的构造。

## 支持（实测见过的都在里面）

- 结构：`\\frac{}{}` · `\\sqrt{}` / `\\sqrt[n]{}` · `^{}` / `_{}` / `^{}_{}` ·
  `\\left( \\right)` 这一族定界符 · `\\overline{}` / `\\bar{}` · `\\text{}` / `\\mathrm{}`
- **矩阵环境**：`matrix` / `pmatrix` / `bmatrix` / `Bmatrix` / `vmatrix` / `Vmatrix` / `array`
  （行按 `\\\\`、列按 `&`；`array` 的 `{cc}` 列格式吃掉不产字符）→ Word 的 `m:m`
- 符号：希腊字母、运算、关系、箭头、集合、几何（见 `_SYMBOLS`）
- 还认 `\\,` `\\;` `\\!` `\\quad` 这类空白，以及 `{...}` 分组

## **不**支持的（原样当文字落下去，绝不吞）

多行环境 `cases` / `align` / `aligned`、宏定义、`\\over` 那种老写法。
遇到不认识的东西一律降级成文字 —— 导出的公式**宁可难看，不能少东西**。

## 一处取舍：上下标里的 `{}`

`x^{2}` 与 `x^2` 都认；但 `x^12` 按 LaTeX 的口径是「上标只取 1」——
识别结果里这种写法很常见（`x^12` 多半是想写 `x^{12}`），所以**这里把 `^`/`_` 后面连续的数字
整段都吃掉**（与 KaTeX 的宽松模式同一条），免得导出成 `x¹2`。
"""

from __future__ import annotations

from xml.sax.saxutils import escape

# LaTeX 命令 → Unicode。**只列我们真会遇到的**：识别那条链的公式来自试卷与教材，
# 希腊字母 + 四则 + 关系 + 箭头 + 集合 + 几何就够；缺的会在下面报出来（降级成文字）。
#
# ⚠️ 用户报过 `\mid` 显示不对（打出的是字面 `\mid`）—— 就是**这张表漏了它**。
# 补这张表时按「教材上真会出现」扫一遍，别只补被报的那一个。
_SYMBOLS = {
    # 希腊（小写）
    "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "epsilon": "ε", "varepsilon": "ε",
    "zeta": "ζ", "eta": "η", "theta": "θ", "vartheta": "ϑ", "iota": "ι", "kappa": "κ",
    "lambda": "λ", "mu": "μ", "nu": "ν", "xi": "ξ", "pi": "π", "rho": "ρ", "sigma": "σ",
    "tau": "τ", "upsilon": "υ", "phi": "φ", "varphi": "φ", "chi": "χ", "psi": "ψ", "omega": "ω",
    # 希腊（大写）
    "Gamma": "Γ", "Delta": "Δ", "Theta": "Θ", "Lambda": "Λ", "Xi": "Ξ", "Pi": "Π",
    "Sigma": "Σ", "Phi": "Φ", "Psi": "Ψ", "Omega": "Ω",
    # 运算
    "times": "×", "div": "÷", "cdot": "·", "pm": "±", "mp": "∓", "ast": "∗",
    "sum": "∑", "prod": "∏", "coprod": "∐", "bigcup": "⋃", "bigcap": "⋂",
    "int": "∫", "oint": "∮", "iint": "∬", "infty": "∞", "partial": "∂",
    "nabla": "∇", "circ": "∘", "bullet": "•", "surd": "√",
    "odot": "⊙", "oplus": "⊕", "otimes": "⊗", "ominus": "⊖", "oslash": "⊘",
    # 关系
    "le": "≤", "leq": "≤", "leqslant": "⩽", "ge": "≥", "geq": "≥", "geqslant": "⩾",
    "ne": "≠", "neq": "≠", "approx": "≈", "equiv": "≡", "sim": "∼", "simeq": "≃",
    "cong": "≅", "propto": "∝", "ll": "≪", "gg": "≫", "doteq": "≐",
    # 集合 / 逻辑
    "in": "∈", "notin": "∉", "ni": "∋", "subset": "⊂", "subseteq": "⊆",
    "supset": "⊃", "supseteq": "⊇", "nsubseteq": "⊈", "sqsubseteq": "⊑",
    "cup": "∪", "cap": "∩", "setminus": "∖", "smallsetminus": "∖",
    "emptyset": "∅", "varnothing": "∅", "forall": "∀", "exists": "∃", "nexists": "∄",
    "neg": "¬", "lnot": "¬", "land": "∧", "wedge": "∧", "lor": "∨", "vee": "∨",
    "therefore": "∴", "because": "∵",
    # **`\mid` 这一族**（「使得」那根竖线）：漏掉的症状是打出字面 `\mid` —— 用户报的就是它
    "mid": "∣", "nmid": "∤", "vert": "|", "Vert": "‖", "parallel": "∥", "nparallel": "∦",
    # 箭头
    "to": "→", "rightarrow": "→", "leftarrow": "←", "leftrightarrow": "↔",
    "Rightarrow": "⇒", "Leftarrow": "⇐", "Leftrightarrow": "⇔", "mapsto": "↦",
    "longrightarrow": "⟶", "longleftarrow": "⟵", "uparrow": "↑", "downarrow": "↓",
    "nearrow": "↗", "searrow": "↘", "hookrightarrow": "↪",
    # 几何
    "angle": "∠", "triangle": "△", "perp": "⊥", "degree": "°", "square": "□",
    # 其它常见的
    "cdots": "⋯", "ldots": "…", "dots": "…", "vdots": "⋮", "ddots": "⋱",
    "prime": "′", "star": "⋆", "ell": "ℓ", "hbar": "ℏ", "Re": "ℜ", "Im": "ℑ", "aleph": "ℵ",
}

# 重音（`m:acc`）：`\vec{a}` 这类 —— 画在字母**上面**，不是跟在后面
_ACCENTS = {"vec": "⃗", "hat": "̂", "widehat": "̂", "tilde": "̃", "widetilde": "̃",
            "dot": "̇", "ddot": "̈", "check": "̌", "breve": "̆"}

# 黑板体（`\mathbb{R}` = 实数集 ℝ）：整张字母表都在，省得只为常见的几个开特例
_BB = {"A": "𝔸", "B": "𝔹", "C": "ℂ", "D": "𝔻", "E": "𝔼", "F": "𝔽", "G": "𝔾", "H": "ℍ",
       "I": "𝕀", "J": "𝕁", "K": "𝕂", "L": "𝕃", "M": "𝕄", "N": "ℕ", "O": "𝕆", "P": "ℙ",
       "Q": "ℚ", "R": "ℝ", "S": "𝕊", "T": "𝕋", "U": "𝕌", "V": "𝕍", "W": "𝕎", "X": "𝕏",
       "Y": "𝕐", "Z": "ℤ"}

# 只是分式的别名（`\dfrac` / `\tfrac` / `\cfrac` 与 `\frac` 同形）
_FRAC_ALIAS = {"dfrac", "tfrac", "cfrac"}

# 矩阵环境 → 两侧定界符（`matrix` 没有）。这一族**以前整族不支持**，
# 症状是导出件里写着 `\beginvmatrixa&b\c&d\endvmatrix`——用户报「导出 Word 后公式显示不对」
# 报的就是试卷里那两个行列式（2026-10-14）。`array` 的列格式由调用处吃掉。
_MATRIX_DELIMS = {
    "matrix": ("", ""),
    "pmatrix": ("(", ")"),
    "bmatrix": ("[", "]"),
    "Bmatrix": ("{", "}"),
    "vmatrix": ("|", "|"),
    "Vmatrix": ("‖", "‖"),
    "array": ("", ""),
}


def _split_top(src: str, sep: str) -> list:
    """按 `sep` 切，**只在花括号外**（`\\frac{a}{b}` 里的 `&` 不算分隔符）。

    ⚠️ **被转义的括号不算层数**：`\\left\\{ … \\right\\}` 里的 `\\{` 若当成开括号，
    深度就一直挂着、后面的 `&` 再也切不开（症状是整行挤进第一个格子）。
    ⚠️ 分隔符那两下**要先判**：行分隔符本身就是 `\\\\`（反斜杠 + 反斜杠），
    先走「转义对」那条就会被当普通字符吃掉，整份矩阵只剩一行。
    """
    out, cur, depth, i = [], [], 0, 0
    while i < len(src):
        if depth == 0 and src.startswith(sep, i):
            out.append("".join(cur))
            cur = []
            i += len(sep)
            continue
        ch = src[i]
        if ch == "\\" and i + 1 < len(src):
            cur.append(src[i:i + 2])  # 转义对整体收下，不参与层数
            i += 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        cur.append(ch)
        i += 1
    out.append("".join(cur))
    return out

# 摆位/大小那类命令：**吃掉不产字符**（`\bigl(` 里的 `(` 自己会当普通字符落下来）
_NOOPS = {"big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr",
          "Biggl", "Biggr", "left.", "right.", "limits", "nolimits", "displaystyle",
          "textstyle", "scriptstyle", "scriptscriptstyle", "mathstrut", "phantom"}

# 空白命令：吃掉，不产字符
_SPACES = {",", ";", "!", ":", "quad", "qquad", " "}

# 函数名：**正体**排（`\sin` 出来的应该是「sin」这仨字母，不是斜体的 s·i·n，
# 也不是原样的 `\sin`）。Word 里用 `m:sty val="p"`（upright）表示。
_FUNCS = {"sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan",
          "sinh", "cosh", "tanh", "log", "ln", "lg", "exp", "lim", "max", "min",
          "sup", "inf", "det", "gcd", "bmod", "pmod"}


class _P:
    """够用的一遍扫描解析器：把 LaTeX 切成「原子」，再把上下标挂到前一个原子上。"""

    def __init__(self, src: str):
        self.s = src
        self.i = 0

    # ---------- 基础 ----------
    def eof(self) -> bool:
        return self.i >= len(self.s)

    def peek(self) -> str:
        return self.s[self.i] if self.i < len(self.s) else ""

    def take(self) -> str:
        ch = self.s[self.i]
        self.i += 1
        return ch

    def skip_spaces(self) -> None:
        while not self.eof() and self.s[self.i] in " \t\n":
            self.i += 1

    # ---------- 记号 ----------
    def command(self) -> str:
        """吃掉一个 `\\cmd`（不带反斜杠）"""
        out = []
        while not self.eof() and (self.s[self.i].isalpha()):
            out.append(self.take())
        if not out:  # `\{` `\}` `\%` 这种单字符命令
            return self.take() if not self.eof() else ""
        return "".join(out)

    def group(self) -> str:
        """取一个「参数」：`{...}` 取里面（可嵌套），否则取一个原子（含它自己的上下标）。"""
        self.skip_spaces()
        if self.peek() == "{":
            self.i += 1
            depth, start = 1, self.i
            while not self.eof():
                ch = self.take()
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        inner = self.s[start:self.i - 1]
                        return self.parse(inner)
                elif ch == "\\":
                    self.take()  # 跳过被转义的那个字符，免得 `\{` 被当成组结束
            return self.parse(self.s[start:self.i])
        # 单原子：字母/数字连吃（`x^12` 那种要整段吃），否则就一个字符
        if self.peek() == "\\":
            return self.atom()
        chunk = []
        while not self.eof() and (self.s[self.i].isalnum()):
            chunk.append(self.take())
        if chunk:
            return run("".join(chunk))
        return run(escape(self.take())) if not self.eof() else ""

    def atom(self) -> str:
        """一个原子 + 挂在它身上的上下标。"""
        base = self.single()
        # ⚠️ 先看是不是 `\frac` / `\sqrt` 这种带参数的
        return self.scripts(base)

    def single(self) -> str:
        self.skip_spaces()
        if self.eof():
            return ""
        ch = self.peek()
        if ch == "{":
            return self.group()
        if ch == "\\":
            self.i += 1
            cmd = self.command()
            return self.structural(cmd)
        if ch and ch in "+-=<>/±":
            # 单独的关系符也是原子（`a+b` 里的 `+`）
            return run(escape(self.take()))
        # 字母/数字/汉字/其它
        chunk = []
        while not self.eof() and (self.s[self.i].isalnum() or ord(self.s[self.i]) > 0x2E7F):
            chunk.append(self.take())
        if chunk:
            return run(escape("".join(chunk)))
        return run(escape(self.take()))

    def raw_group(self) -> str:
        """取一个参数的**原文**（不解析）——`\\mathbb{R}` 这种要逐字符换的用得上：
        `group()` 的产物是 OMML，换不了字母。"""
        self.skip_spaces()
        if self.peek() != "{":
            return self.take() if not self.eof() else ""
        self.i += 1
        depth, start = 1, self.i
        while not self.eof():
            ch = self.take()
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    return self.s[start:self.i - 1]
            elif ch == "\\":
                self.take()
        return self.s[start:self.i]

    def structural(self, cmd: str) -> str:
        """带参数的结构：frac / sqrt / overline / text / left…right / 重音 / 黑板体"""
        if cmd in _SPACES or cmd in _NOOPS:
            return ""
        if cmd == "frac" or cmd in _FRAC_ALIAS:
            num, den = self.group(), self.group()
            return "<m:f><m:num>%s</m:num><m:den>%s</m:den></m:f>" % (num, den)
        if cmd == "begin":
            return self.environment(self.raw_group())
        if cmd in _ACCENTS:
            # 重音写在字母**上面**（`m:acc`）—— 不是跟在后面当一个字符
            return ('<m:acc><m:accPr><m:chr m:val="%s"/></m:accPr><m:e>%s</m:e></m:acc>'
                    % (escape(_ACCENTS[cmd]), self.group()))
        if cmd == "mathbb":
            # `\mathbb{R}` = 实数集 ℝ：取**原文**再逐字母换（组的产物是 OMML，换不了）
            raw = self.raw_group()
            return run(escape("".join(_BB.get(ch, ch) for ch in raw)))
        if cmd == "sqrt":
            deg = ""
            self.skip_spaces()
            if self.peek() == "[":  # \sqrt[3]{x}
                self.i += 1
                start = self.i
                while not self.eof() and self.peek() != "]":
                    self.i += 1
                deg = self.parse(self.s[start:self.i])
                if not self.eof():
                    self.i += 1
            body = self.group()
            if deg:
                return "<m:rad><m:radPr><m:degHide m:val=\"0\"/></m:radPr><m:deg>%s</m:deg><m:e>%s</m:e></m:rad>" % (deg, body)
            return "<m:rad><m:radPr><m:degHide m:val=\"1\"/></m:radPr><m:deg/><m:e>%s</m:e></m:rad>" % body
        if cmd in ("overline", "bar"):
            return "<m:bar><m:barPr><m:pos m:val=\"top\"/></m:barPr><m:e>%s</m:e></m:bar>" % self.group()
        if cmd in ("underline",):
            return "<m:bar><m:barPr><m:pos m:val=\"bot\"/></m:barPr><m:e>%s</m:e></m:bar>" % self.group()
        if cmd in ("text", "mathrm", "operatorname"):
            body = self.group()
            # 文字里不该再排公式：把里面的 run 摘出来当纯文字（``\text{cm}`` 之类）
            return body
        if cmd == "left":
            # `\left( ... \right)`：两边可以不一样（`\left\{ ... \right.` 那种也认）
            beg = self.take() if not self.eof() else ""
            if beg == "\\":
                beg = self.command()
            end, body = self.until_right()
            return ('<m:d><m:dPr><m:begChr m:val="%s"/><m:endChr m:val="%s"/></m:dPr>'
                    "<m:e>%s</m:e></m:d>" % (escape(_delim(beg)), escape(_delim(end)), body))
        if cmd in _FUNCS:
            # 正体（`m:sty val="p"`）：函数名不该排成斜体变量
            return ('<m:r><m:rPr><m:sty m:val="p"/></m:rPr>'
                    '<m:t xml:space="preserve">%s</m:t></m:r>' % cmd)
        if len(cmd) == 1 and not cmd.isalpha():
            # `\{` `\}` `\%` `\_` 这种**单字符命令** = 那个字符本身。
            # ⚠️ 早先它们落到下面那条「不认识的命令」里，于是导出成 `\{`（多一个反斜杠）
            return run(escape(cmd))
        if cmd == "":
            # `\`（换行命令）：矩阵那一版不支持，给个空格，**别留一个孤零零的反斜杠**
            return run(" ")
        if cmd in _SYMBOLS:
            return run(_SYMBOLS[cmd])
        # 不认识的命令：**原样当文字**（宁可难看，不能少东西）
        return run(escape("\\" + cmd))

    def until_right(self) -> tuple:
        """吃到 `\\right` 为止，返回 `(结束符, 内容)`。没配对时吃到尾。"""
        start = self.i
        depth = 0
        while not self.eof():
            if self.s.startswith("\\right", self.i) and depth == 0:
                body = self.parse(self.s[start:self.i])
                self.i += len("\\right")
                self.skip_spaces()
                end = self.take() if not self.eof() else ""
                if end == "\\":
                    end = self.command()
                return (end, body)
            ch = self.take()
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
        return (".", self.parse(self.s[start:self.i]))

    def until_end(self, env: str) -> str:
        """吃到 `\\end{env}` 为止，返回**原文**（每个格子要各自再解析一遍）。没配对时吃到尾。"""
        marker = "\\end{%s}" % env
        start = self.i
        depth = 0
        while not self.eof():
            if depth == 0 and self.s.startswith(marker, self.i):
                body = self.s[start:self.i]
                self.i += len(marker)
                return body
            ch = self.take()
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
        return self.s[start:self.i]

    def environment(self, env: str) -> str:
        """`\\begin{...} … \\end{...}`：**矩阵那一族**落成 `m:m`（外面按需套 `m:d` 定界符）。

        🔴 这一族原来是整族不支持的（降级成 `\\beginvmatrixa&b\\c&d\\endvmatrix` 那样的字面文字）——
        用户 2026-10-14 报「导出 Word 后有些公式显示不对」，就是试卷里那两个 2×2 行列式。
        """
        delims = _MATRIX_DELIMS.get(env)
        if delims is None:
            # 不认识的环境（`cases` / `align` 走这条）：**连包装一起当文字**落下去，绝不吞内容
            body = self.until_end(env)
            return run(escape("\\begin{%s}%s\\end{%s}" % (env, body, env)))
        if env == "array":
            self.skip_spaces()
            if self.peek() == "{":  # 列格式 `{cc}`：吃掉，不产字符
                self.raw_group()
        body = self.until_end(env)
        raw_rows = _split_top(body, "\\\\")
        grid = [[self.parse(cell) for cell in _split_top(row, "&")] for row in raw_rows]
        cols = max([len(r) for r in grid] or [1])
        mc = '<m:mc><m:mcPr><m:count m:val="%d"/><m:mcJc m:val="center"/></m:mcPr></m:mc>' % cols
        rows_xml = "".join(
            "<m:mr>%s</m:mr>" % "".join("<m:e>%s</m:e>" % c for c in r + [""] * (cols - len(r)))
            for r in grid
        )
        mat = "<m:m><m:mPr><m:mcs>%s</m:mcs></m:mPr>%s</m:m>" % (mc, rows_xml)
        beg, end = delims
        if not beg and not end:
            return mat
        return ('<m:d><m:dPr><m:begChr m:val="%s"/><m:endChr m:val="%s"/></m:dPr><m:e>%s</m:e></m:d>'
                % (escape(beg), escape(end), mat))

    def scripts(self, base: str) -> str:
        """把紧随其后的 `^{}` / `_{}` 挂上去（上下标可以任意顺序、也可以都有）。"""
        sup = sub = ""
        while True:
            self.skip_spaces()
            ch = self.peek()
            # ⚠️ 必须判 `ch` 非空：python 里 `'' in '^_'` 是 **True**，
            #    到文末时 ch 就是空串 —— 少这一句，脚本会在这儿**转死**（实测挂住过）
            if ch and ch in "^_":
                self.i += 1
                arg = self.group()
                if ch == "^":
                    sup = arg
                else:
                    sub = arg
                continue
            break
        if sup and sub:
            return "<m:sSubSup><m:e>%s</m:e><m:sub>%s</m:sub><m:sup>%s</m:sup></m:sSubSup>" % (base, sub, sup)
        if sup:
            return "<m:sSup><m:e>%s</m:e><m:sup>%s</m:sup></m:sSup>" % (base, sup)
        if sub:
            return "<m:sSub><m:e>%s</m:e><m:sub>%s</m:sub></m:sSub>" % (base, sub)
        return base

    def parse(self, src: str | None = None) -> str:
        if src is not None:
            sub = _P(src)
            return sub.parse()
        out = []
        while not self.eof():
            if self.peek() == "}":
                break
            out.append(self.atom())
        return "".join(x for x in out if x)


def _delim(ch: str) -> str:
    """定界符：`\\{` `\\}` 这种已经取成了单字符；`.` 表示「这一边不画」。"""
    return {"{": "{", "}": "}", ".": "", "|": "|"}.get(ch, ch)


def run(text: str) -> str:
    """一段文字 → OMML 的 `m:r`。空串不产节点。"""
    if not text:
        return ""
    return "<m:r><m:t xml:space=\"preserve\">%s</m:t></m:r>" % text


def to_omml(tex: str) -> str:
    """LaTeX → `<m:oMath>…</m:oMath>`（放进 `w:p` 里就是 Word 的原生公式）。

    **永不抛错**：解析里出任何状况都退回「原样的文字」—— 导出件里宁可公式难看，
    也不能因为一条公式让整份文档失败。
    """
    src = str(tex or "").strip()
    if not src:
        return ""
    try:
        body = _P(src).parse()
    except Exception:  # noqa: BLE001
        body = run(escape(src))
    if not body:
        body = run(escape(src))
    return "<m:oMath>%s</m:oMath>" % body

def math_parts(segs) -> list:
    """把**一段文字的片段**翻成 `[("text", 文字) | ("math", oMath 元素)]`。

    片段来自客户端（`ocr-html.ts` 的 `mathSegments`）—— 也就是说「哪一段是公式」这个判断
    **只有一处**：画布上排 Markdown/MathML 用它，三个导出出口也用它。各判一套的话，
    就会出现「画布上是公式、导出件里是源码」这种两边都以为自己对的局面。

    ⚠️ 不认识 / 空值一律当文字**原样留着**（绝不吞）。
    """
    out = []
    for seg in segs or []:
        if not isinstance(seg, dict):
            continue
        value = str(seg.get("value") or "")
        if not value:
            continue
        if seg.get("kind") == "math":
            omml = to_omml(value)
            if omml:
                out.append(("math", omml))
                continue
        out.append(("text", value))
    return out
