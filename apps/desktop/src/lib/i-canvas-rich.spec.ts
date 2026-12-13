/** **画布上的行内富文本**（文字元素与页眉页脚共用一份）的钉子。
 *
 *  这一层错了症状都很安静，所以判据一律钉在**具体字符串**上：
 *  · 切一半标签 ⇒ 半句变粗体、跑出框外（不报错）
 *  · 实体算错 ⇒ 屏幕上满篇 `&amp;` `&lt;`
 *  · chip 反推错 ⇒ 公式在编辑框里变回源码（正是当初要治的那个毛病）
 *  · 白名单松一格 ⇒ 老文件里手写的 `<div>` 变成真的 div
 */

import { describe, expect, it } from 'vitest';
import { docxRunsOf, editorDocOf, flatOf, keepStyle, plainOf, richHtml, richToSource, runsOf, sourceToRich, splitRich, tiptapOf } from './i-canvas-rich';

describe('plainOf —— 「看得见的那串字」是唯一的排版依据', () => {
  it('标签去掉，字原样留着', () => {
    expect(plainOf('<b>甲</b>乙')).toBe('甲乙');
    expect(plainOf('<span style="color:#c00">红</span>字')).toBe('红字');
  });

  it('🔴 模型形**不转义** —— `plainOf` 不做实体还原（那是渲染形 `runsOf` 的事）', () => {
    // 模型里 `&` 就写 `&`；用户真打了 `&amp;` 这五个字，屏幕上也是这五个字 ⇒ 量宽就得量五个
    expect(plainOf('a & b')).toBe('a & b');
    expect(plainOf('a &amp; b')).toBe('a &amp; b');
  });

  it('`<br>` 是换行；`</br>` 什么都不算（与 hf 那条口径一致）', () => {
    expect(plainOf('甲<br>乙')).toBe('甲' + String.fromCharCode(10) + '乙');
    expect(plainOf('甲<br/>乙')).toBe('甲' + String.fromCharCode(10) + '乙'); // 两种写法归一个
    expect(plainOf('甲</br>乙')).toBe('甲乙');
  });

  it('🔴 老文件里的字面量一个都不吃：`a < b`、`1<2>3` 原样', () => {
    expect(plainOf('a < b')).toBe('a < b');
    expect(plainOf('1<2>3')).toBe('1<2>3'); // `<2>` 不是白名单标签 ⇒ 当字面量
    expect(plainOf('没封口的 <b')).toBe('没封口的 <b');
  });

  it('公式源码原样留着（排版那层再交给 mathSegments 去认）', () => {
    expect(plainOf('设 $A$ 等于')).toBe('设 $A$ 等于');
  });
});

describe('richHtml —— 白名单**重建**（不是黑名单过滤）', () => {
  it('老文件回归：纯文本与字面量照旧', () => {
    expect(richHtml('a < b')).toBe('a &lt; b');
    expect(richHtml('甲<br>乙')).toBe('甲<br>乙');
  });

  it('白名单里的标签照过；`$..$` 仍排成 MathML', () => {
    expect(richHtml('甲<b>乙</b>')).toBe('甲<b>乙</b>');
    expect(richHtml('$x$')).toContain('<math');
  });

  it('认不出的标签连尖括号一起当字面量（宁可让用户看见他写了什么）', () => {
    expect(richHtml('<div>甲</div>')).toBe('&lt;div&gt;甲&lt;/div&gt;');
    expect(richHtml('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('🔴 公式里的 `<` 不是标签 —— 切词不许在它上面切（真数据：老文件里的集合题）', () => {
    // 切在 `<` 上的话，跨过切口的 `$..$` 就断成两半：左边那个 `$` 落单、后面每个 `$` 都跟错了
    // 邻居，屏幕上就是「半截源码 + 半截乱排的公式」——用户报的原话是「显示了源码」。
    const src = '1. 设集合  $ = \\{x \\mid -2 < x < 4\\} $， $ B = \\{2, 3, 4, 5\\} $，则  $ A \\cap B = $';
    const out = richHtml(src);
    expect(out.match(/<math/g) ?? []).toHaveLength(3); // 三段都排成了 MathML
    expect(out).not.toContain('$'); // 定界符一个都没漏到屏幕上
    expect(out).not.toContain('class="math"'); // 也没走「排不了 ⇒ 原样显示源码」那条兜底
    expect(out).toContain('设集合');
  });

  it('同一条口径：没有 `$` 定界、光靠 `\\ { }` 认出来的公式，也不许被 `<` 切开', () => {
    // 切两半之后前半是 `A = \{x \mid -2 `（括号没闭合 ⇒ temml 排不了 ⇒ 源码兜底），
    // 后半才是真公式 —— 屏幕上就是「半截源码 + 半截公式」。
    const out = richHtml('A = \\{x \\mid -2 < x < 4\\}');
    expect(out.match(/<math/g) ?? []).toHaveLength(1);
    expect(out).not.toContain('class="math"');
  });

  it('字面 `<` 与远处公式里的 `>` 互不干扰（两者之间的字不许被当成一个 `<...>` 切走）', () => {
    const out = richHtml('设 a < b，且 $x > 0$');
    expect(out.match(/<math/g) ?? []).toHaveLength(1);
    expect(out).not.toContain('class="math"');
    expect(out).toContain('a &lt; b');
  });

  it('🔴 `richHtml` 不幂等 —— 喂渲染形会把 `&lt;` 变成 `&amp;lt;`', () => {
    const once = richHtml('a < b');
    expect(once).toBe('a &lt; b');
    expect(richHtml(once)).toBe('a &amp;lt; b'); // 所以它**只能吃模型形**（这条是钉给后人看的）
  });
});

describe('splitRich —— 按可见字符切，两半各自标签闭合', () => {
  it('切在一层标签中间：head 补闭合、tail 重开', () => {
    expect(splitRich('<b>甲乙</b>', 1)).toEqual({ head: '<b>甲</b>', tail: '<b>乙</b>' });
  });

  it('切在嵌套标签里：内层先闭、外层后闭，次序不能反', () => {
    expect(splitRich('<b>甲<i>乙</i>丙</b>丁', 2)).toEqual({
      head: '<b>甲<i>乙</i></b>',
      tail: '<b>丙</b>丁',
    });
  });

  it('🔴 切在最头/最尾得到**干净的空串**（调用点靠它判「还要不要建框」）', () => {
    expect(splitRich('<b>甲乙</b>', 0)).toEqual({ head: '', tail: '<b>甲乙</b>' });
    expect(splitRich('<b>甲乙</b>', 2)).toEqual({ head: '<b>甲乙</b>', tail: '' });
    expect(splitRich('甲乙', -5)).toEqual({ head: '', tail: '甲乙' }); // 越界夹回来
    expect(splitRich('甲乙', 99)).toEqual({ head: '甲乙', tail: '' });
  });

  it('🔴 切点落在 `$..$` 里面时**退到公式左边**（绝不把公式劈成两个半截）', () => {
    expect(splitRich('前$A$后', 3)).toEqual({ head: '前', tail: '$A$后' });
    expect(splitRich('前$A$后', 2)).toEqual({ head: '前', tail: '$A$后' });
    // 切在公式**右边**就不退：公式整段留在 head
    expect(splitRich('前$A$后', 5)).toEqual({ head: '前$A$后', tail: '' });
  });

  it('两半的标签都配平（数开口 = 数闭口）', () => {
    const { head, tail } = splitRich('<b>甲<i>乙</i>丙</b>丁<u>戊</u>', 3);
    for (const half of [head, tail]) {
      const open = (half.match(/<[a-z][a-z0-9]*/gi) ?? []).length;
      const close = (half.match(/<\//g) ?? []).length;
      expect(open).toBe(close);
    }
    expect(plainOf(head) + plainOf(tail)).toBe('甲乙丙丁戊');
  });
});

describe('runsOf —— HTML → 一段段 run（给 DOCX 落 w:rPr）', () => {
  it('哪种标签算什么格式', () => {
    expect(runsOf('甲<b>乙</b>')).toEqual([{ text: '甲' }, { text: '乙', bold: true }]);
    expect(runsOf('<i>甲</i>')).toEqual([{ text: '甲', italic: true }]);
    expect(runsOf('<u>甲</u>')).toEqual([{ text: '甲', underline: true }]);
    expect(runsOf('<s>甲</s>')).toEqual([{ text: '甲', strike: true }]);
    expect(runsOf('<span style="color:#c00">甲</span>')).toEqual([{ text: '甲', color: '#c00' }]);
  });

  it('🔴 相邻同格式**并成一段**（不并的话 Word 里是一串碎片 run）', () => {
    expect(runsOf('甲<br>乙')).toEqual([{ text: '甲' + String.fromCharCode(10) + '乙' }]);
    expect(runsOf('<b>甲</b><b>乙</b>')).toEqual([{ text: '甲乙', bold: true }]);
  });

  it('格式一变就断开（不是无脑并）', () => {
    expect(runsOf('<b>甲</b>乙<b>丙</b>')).toEqual([
      { text: '甲', bold: true },
      { text: '乙' },
      { text: '丙', bold: true },
    ]);
  });

  it('实体在 run 里还原成字（Word 那头要的是字）', () => {
    expect(runsOf('a &amp; b &lt;c&gt;')).toEqual([{ text: 'a & b <c>' }]);
  });

  it('🔴 渲染形里真标签**压过**公式那条判据（落单的 `$` 夹着 `<b>` 时，`<b>` 还是标签）', () => {
    // 渲染形里 `$` 没有定界的意思（公式已经是 MathML 了），所以这里 `$..$` 框住的只是个巧合。
    // 判据要是反了（公式优先），这一段的粗体就没了 —— 而 `runsOf` 是 DOCX 的唯一出口。
    expect(runsOf('a$ <b> b$')).toEqual([{ text: 'a$ ' }, { text: ' b$', bold: true }]);
  });
});

describe('🔴 连敲的两个空格：`&nbsp;` 要还原成 U+00A0 这个真字', () => {
  // 真机实测（第八十五轮）：`white-space` 一折叠（编辑框 `.ice-rf-edit` 与画布 `.txt` 都是
  // `pre-line`），浏览器就把**连着的第二个空格**塞成 U+00A0、TipTap 写成 `&nbsp;`；模型里留着
  // 那 6 个字符的话，画布上**原样画出「&nbsp;」**（模型码点 65,38,110,98,115,112,59,32,66）。
  const NB = String.fromCharCode(160);

  it('编辑器回读：`&nbsp;` → U+00A0（不是普通空格、更不是那 6 个字符）', () => {
    const src = richToSource('<p>A&nbsp; B</p>');
    expect(src).toBe('A' + NB + ' B');
    expect(src.charCodeAt(1)).toBe(160);
    expect(src).not.toContain('nbsp');
  });

  it('阴性对照：**普通空格**一个字节不变（别把 32 也换成 160）', () => {
    const src = richToSource('<p>A  B</p>');
    expect(src).toBe('A  B');
    expect(src.charCodeAt(1)).toBe(32);
  });

  it('🔴 用户**真写了** `&nbsp;` 这 6 个字符时一个字都不许吞（`&amp;nbsp;` 那条路）', () => {
    expect(richToSource('<p>&amp;nbsp;</p>')).toBe('&nbsp;');
    expect(runsOf('&amp;nbsp;')).toEqual([{ text: '&nbsp;' }]);
  });

  it('DOCX 那条出口（`runsOf`）同样还原成 U+00A0 —— Word 那头要的是字', () => {
    expect(runsOf('A&nbsp; B')).toEqual([{ text: 'A' + NB + ' B' }]);
  });

  it('画布那一侧画的就是那个字（`richHtml` 不许把它转义成实体）', () => {
    const out = richHtml('A' + NB + ' B');
    expect(out).toContain('A' + NB + ' B');
    expect(out).not.toContain('nbsp');
    // 阴性对照：字面量那 6 个字符在画布上要**看得见**（转义成 `&amp;nbsp;`）
    expect(richHtml('A&nbsp; B')).toContain('A&amp;nbsp; B');
  });

  it('一个来回：编辑器 → 模型 → 编辑器，那个字还在原地', () => {
    const src = richToSource('<p>A&nbsp; B</p>');
    expect(sourceToRich(src)).toContain('A' + NB + ' B');
    expect(richToSource(sourceToRich(src))).toBe(src);
  });
});

describe('sourceToRich ↔ richToSource —— 编辑器进出（chip 就是公式）', () => {
  it('纯字往返一个字节不差', () => {
    expect(richToSource(sourceToRich('甲<b>乙</b>'))).toBe('甲<b>乙</b>');
  });

  it('🔴 公式变成带原文的 chip，回读变回 `$..$`（绝不把 MathML 反推成源码）', () => {
    const html = sourceToRich('$x>0$');
    expect(html).toContain('ice-chip');
    expect(html).toContain('data-tex="x&gt;0"');
    expect(richToSource(html)).toBe('$x>0$');
  });

  it('公式夹在句子里也往返得回来', () => {
    expect(richToSource(sourceToRich('设 $A$ 等于'))).toBe('设 $A$ 等于');
  });

  it('🔴 公式里带 `<` 时**只有一个 chip**（切词把公式劈开的话会冒出好几个）', () => {
    const src = '设 $ = \\{x \\mid -2 < x < 4\\} $ 完';
    const html = sourceToRich(src);
    expect((html.match(/ice-chip/g) ?? []).length).toBe(1);
    expect(html).toContain('data-tex=" = \\{x \\mid -2 &lt; x &lt; 4\\} "');
    expect(richToSource(html)).toBe(src);
  });

  it('正文里的字面 `<` 与公式里的 `>` 互不干扰（chip 仍然只有一个）', () => {
    const src = '设 a < b，且 $x > 0$';
    const html = sourceToRich(src);
    expect((html.match(/ice-chip/g) ?? []).length).toBe(1);
    expect(richToSource(html)).toBe(src);
  });

  it('🔴 DOCX 那条路（`docxRunsOf`）同样只落**一个**公式 run（半截 LaTeX 到 Word 里排不出来）', () => {
    const runs = docxRunsOf('设 $ = \\{x \\mid -2 < x < 4\\} $ 完');
    expect(runs.filter((r) => 'math' in r)).toEqual([{ math: '= \\{x \\mid -2 < x < 4\\}' }]);
  });

  it('编辑器那一侧：`</p><p>` 是换行，`strong/em/strike` 归一到 `b/i/s`', () => {
    expect(richToSource('<p>甲</p><p>乙</p>')).toBe('甲' + String.fromCharCode(10) + '乙');
    expect(richToSource('<p><strong>甲</strong><em>乙</em><s>丙</s></p>')).toBe('<b>甲</b><i>乙</i><s>丙</s>');
  });

  it('编辑器自己的脏东西（白名单外的 span）丢掉，字留着', () => {
    expect(richToSource('<p><span style="font-size:40px">甲</span></p>')).toBe('甲');
  });

  it('`flatOf` / `tiptapOf` 是一对（页眉页脚那一对的老钉子，搬过来继续钉）', () => {
    expect(flatOf('<p>甲</p><p>乙</p>')).toBe('甲<br>乙');
    expect(tiptapOf('甲<br>乙')).toBe('<p>甲</p><p>乙</p>');
    expect(flatOf(tiptapOf('甲<br>乙'))).toBe('甲<br>乙');
  });
});

/* ------------------------------------------------------------------------------------------- */
/* 首尾那两头的换行（用户口径 2026-10-10：「编辑器中手动换行后，退出编辑状态换行没有了」）           */
/* ------------------------------------------------------------------------------------------- */

describe('首尾的换行：**用户按的**要留住（只有切点那种才剃）', () => {
  const NL = String.fromCharCode(10);

  it('`richToSource`：编辑器里的首尾空段回读成真换行（`flatOf` 那头会拿一个 `<br>` 当段落自己的，所以只剃一个）', () => {
    expect(richToSource('<p>甲</p><p></p>')).toBe(`甲${NL}`);
    expect(richToSource('<p></p><p>甲</p>')).toBe(`${NL}甲`);
    expect(richToSource('<p></p><p></p><p>甲</p>')).toBe(`${NL}${NL}甲`);
  });

  it('`editorDocOf` 把首尾的空段排回来（不排回来 = 进编辑框看不见、随手一动就写没了）', () => {
    expect(editorDocOf(`甲${NL}`)).toBe('<p>甲</p><p></p>');
    expect(editorDocOf(`${NL}甲`)).toBe('<p></p><p>甲</p>');
  });

  it('🔴 进出编辑器**一个来回**（模型 → 编辑器 → 模型）首尾照样在', () => {
    for (const src of [`甲${NL}`, `${NL}甲`, `${NL}甲${NL}`, `甲${NL}${NL}`]) {
      expect(richToSource(editorDocOf(src)), JSON.stringify(src)).toBe(src);
    }
  });

  it('🔴 渲染那一步要给**末尾那个换行**补一个 `<br>`（`pre-line` 下块尾的换行不产生行盒）', () => {
    expect(richHtml(`甲${NL}`)).toBe(`甲${NL}<br>`);
    // 补在换行**之后**：光一个 `<br>` 收尾（`甲<br>`）浏览器照样只画一行
    expect(richHtml(`甲${NL}`).endsWith(`${NL}<br>`)).toBe(true);
    // 阴性对照：结尾没有换行的件，一个字节都不多
    expect(richHtml('甲')).toBe('甲');
    expect(richHtml(`甲${NL}乙`)).toBe(`甲${NL}乙`);
  });

  it('🔴 切出来的前一截（`keepTail = false` / 元素上的 `tailCut`）**不补**：切点那个换行不占行盒', () => {
    expect(richHtml(`甲${NL}`, false)).toBe(`甲${NL}`);
    expect(richHtml(`甲${NL}`, false)).not.toContain('<br>');
  });
});

describe('🔴 第一百二十二轮：背景色 / 上标下标 / 着重号 —— 「三样都按选中的那几个字」', () => {
  // 用户口径 2026-10-13（「文本编辑态设置的内容还欠缺」那一串里点的名 ＋ 追问
  // 「改整块还是选中的字」答「三样都按选中的字」）⇒ 三样都是**行内 mark**，
  // 落在这里就是 run 上的三位（`bg` / `sup` / `sub` / `emph`），由 DOCX 出口换成
  // `w:shd` / `w:vertAlign` / `w:em`。

  it('背景色走 `background-color`（与 `color` 同一档取值域，但**名字各取各的**）', () => {
    expect(docxRunsOf('<span style="background-color:#ffff00">甲</span>')).toEqual([{ text: '甲', bg: '#ffff00' }]);
    // 🔴 两条不许串：一个是前景、一个是底色，取值长得一模一样
    expect(docxRunsOf('<span style="color:#ffff00">甲</span>')).toEqual([{ text: '甲', color: '#ffff00' }]);
    expect(docxRunsOf('<span style="background-color:#ffff00">甲</span>')[0]).not.toHaveProperty('color');
  });

  it('上标 / 下标是两个**标签**（不是 span —— TipTap 那边也是两个自定义 mark）', () => {
    expect(docxRunsOf('甲<sup>2</sup>')).toEqual([{ text: '甲' }, { text: '2', sup: true }]);
    expect(docxRunsOf('甲<sub>2</sub>')).toEqual([{ text: '甲' }, { text: '2', sub: true }]);
  });

  it('🔴 着重号读的是**形状**（第一百三十六轮改的：以前读位置 `over`/`under`）', () => {
    expect(docxRunsOf('<span style="text-emphasis:dot;text-emphasis-position:under">甲</span>'))
      .toEqual([{ text: '甲', emph: 'dot' }]);
    expect(docxRunsOf('<span style="text-emphasis:circle;text-emphasis-position:over">甲</span>'))
      .toEqual([{ text: '甲', emph: 'circle' }]);
    expect(docxRunsOf('<span style="text-emphasis:sesame;text-emphasis-position:over">甲</span>'))
      .toEqual([{ text: '甲', emph: 'sesame' }]);
    // 位置**不影响**这一格：它是形状，落上还是落下由形状定（`EMPH_SIDE`）——
    // 存量里那句「字上点」读出来仍是 `dot`，而 Word 那边 `dot` 本来也画在字下
    expect(docxRunsOf('<span style="text-emphasis:dot;text-emphasis-position:over">甲</span>'))
      .toEqual([{ text: '甲', emph: 'dot' }]);
    // 第四种形状（白名单不放行的）当没有 —— 不许猜一个「最像的」
    expect(docxRunsOf('<span style="text-emphasis:triangle">甲</span>')).toEqual([{ text: '甲' }]);
  });

  it('🔴 三样都进了 `RUN_FMT`：**只差那一格**的两段不许被静默并掉', () => {
    // 漏补 `RUN_FMT` 的症状是「导出的 Word 里后半句格式丢了」，两处都不报错
    expect(docxRunsOf('<span style="background-color:#ffff00">甲</span>乙')).toEqual([
      { text: '甲', bg: '#ffff00' },
      { text: '乙' },
    ]);
    expect(docxRunsOf('甲<sup>乙</sup>')).toEqual([{ text: '甲' }, { text: '乙', sup: true }]);
    expect(docxRunsOf('甲<sub>乙</sub>')).toEqual([{ text: '甲' }, { text: '乙', sub: true }]);
    expect(docxRunsOf('<span style="text-emphasis:dot">甲</span>乙')).toEqual([
      { text: '甲', emph: 'dot' },
      { text: '乙' },
    ]);
    // 反面：**一模一样**的两段照旧并成一段（上面那几条不是「一律不并」）
    expect(docxRunsOf('<sup>甲</sup><sup>乙</sup>')).toEqual([{ text: '甲乙', sup: true }]);
  });

  it('渲染形：`sup` / `sub` 是标签，着重号是 span 上那两条样式', () => {
    expect(richHtml('甲<sup>2</sup>')).toBe('甲<sup>2</sup>');
    expect(richHtml('甲<sub>2</sub>')).toBe('甲<sub>2</sub>');
    expect(richHtml('<span style="text-emphasis:dot;text-emphasis-position:under">甲</span>'))
      .toBe('<span style="text-emphasis:dot;text-emphasis-position:under">甲</span>');
  });

  it('🔴 白名单是**重建**：取值域外的一样都不留（`style` 是注入的老窝）', () => {
    // 三档形状放行（点 / 圈 / 逗号，第一百三十六轮开的），第四种一律不留
    expect(keepStyle('text-emphasis:circle')).toBe('text-emphasis:circle');
    expect(keepStyle('text-emphasis:sesame')).toBe('text-emphasis:sesame');
    expect(keepStyle('text-emphasis:triangle')).toBe('');
    // 🔴 **`comma` 必须被丢掉**：它不是合法 CSS 关键字，编辑器把样式设进 DOM 时会被 CSSOM
    // 整条扔掉 ⇒ 放行它等于「点了逗号没反应、而且存不住」（用户 2026-10-14 报的就是这个）
    expect(keepStyle('text-emphasis:comma')).toBe('');
    expect(keepStyle('text-emphasis:double-circle')).toBe('');
    expect(keepStyle('text-emphasis-position:left')).toBe('');
    expect(keepStyle('background:url(http://x/y.png)')).toBe(''); // 短横线一多的那个坑
    expect(keepStyle('background-color:url(http://x/y.png)')).toBe('');
    // 认得出的照旧留着，次序按原文
    expect(keepStyle('color:#c00;text-emphasis:dot')).toBe('color:#c00;text-emphasis:dot');
  });

  it('🔴 编辑器真吐的那一份是 `rgb(...)` —— 归一成十六进制才算数（用户报的「颜色不生效」）', () => {
    // 前面那些用例喂的都是**手写的十六进制**，而真机上 TipTap 的 `getHTML()` 走 DOM，
    // **浏览器会把内联样式归一化**：写进去的 `#c00000` 回读就是 `rgb(192, 0, 0)`。
    // 只认 `#` 的后果：颜色在**编辑框里看得见**（那是 TipTap 自己的 doc），
    // 一收起来就没了（`richToSource` 把整条声明丢掉），屏幕上盘上都不报错。
    expect(docxRunsOf('<span style="color: rgb(192, 0, 0);">甲</span>')).toEqual([{ text: '甲', color: '#c00000' }]);
    expect(docxRunsOf('<span style="background-color: rgb(22, 119, 255);">甲</span>')).toEqual([{ text: '甲', bg: '#1677ff' }]);
    expect(keepStyle('color:rgb(192,0,0)')).toBe('color:#c00000');
    // **模型形**里落的也必须是十六进制（下游 `runsVia` 那两条正则认的就是 `#`）
    expect(richToSource('<p>甲<span style="color: rgb(192, 0, 0);">乙</span>丙</p>'))
      .toBe('甲<span style="color:#c00000">乙</span>丙');
  });

  it('🔴 `rgb(...)` 的取值域：只收 0~255 的整数，带透明度的只认 `a = 1`', () => {
    expect(keepStyle('color:rgba(192,0,0,1)')).toBe('color:#c00000');
    expect(keepStyle('color:rgba(192,0,0,0.5)')).toBe(''); // 色板里全是十六进制，不收半透明
    expect(keepStyle('color:rgb(300,0,0)')).toBe(''); // 越界不是颜色，是别人塞进来的东西
    expect(keepStyle('color:rgb(1,2)')).toBe('');
    expect(keepStyle('color:rgb(192,0,0);background:url(http://x/y.png)')).toBe('color:#c00000');
  });

  it('🔴 收尾的 `</span>` 要**配对着**吐（从前永远吐不出来 ⇒ 颜色一直漫到块尾）', () => {
    // 收尾标签身上没有 `style`（`styleOf('</span>')` 是空串），拿 `t.style` 当判据它一个都吐不出来；
    // 后果是「点了三个字，那一块从这三个字起全变色」——与「三样都按选中的字」当场矛盾。
    expect(richToSource('<p>甲<span style="color:#c00000">乙</span>丙</p>'))
      .toBe('甲<span style="color:#c00000">乙</span>丙');
    // ⚠️ 中间那一层是白名单外（开头被拆掉、没吐）时，收尾**不许记账到外层头上**（这就是用栈不用计数器的理由）
    expect(richToSource('<p><span style="color:#c00000">甲<span style="font-size:40px">乙</span>丙</span>丁</p>'))
      .toBe('<span style="color:#c00000">甲乙丙</span>丁');
    // 阴性对照：一个 span 都没有 ⇒ 一个字节都不多（老 `.ick` 的逐字节那一条）
    expect(richToSource('<p>甲乙</p>')).toBe('甲乙');
  });

  it('阴性对照：一个都没写 ⇒ run 上**一个键都不多**（老文件的字节逐位不变）', () => {
    expect(docxRunsOf('甲乙')).toEqual([{ text: '甲乙' }]);
    expect(docxRunsOf('<b>甲乙</b>')).toEqual([{ text: '甲乙', bold: true }]);
  });
});
