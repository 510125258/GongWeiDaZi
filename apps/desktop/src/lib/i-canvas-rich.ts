/** **画布上的行内富文本** —— 一套口径，两处用：**文字元素**（`ICanvasTextEl.text`）与
 *  **页眉页脚槽**（`ICanvasHFSlot.text`）。原来这一套只住在 `i-canvas-hf.ts` 里，
 *  文字元素要富文本时把它提出来共用（hf 那边保留同名导出做薄转发，免得调用点整片变红）。
 *
 *  ## 两个「世界」，别混
 *
 *  这一层最容易出错的地方是**同一段字有两种写法**，而它们看起来很像：
 *
 *  · **模型形（raw）**：存在岛里、编辑器回读的那一份。这里的 `<b>` 是**结构**，
 *    而 `a < b` 里的 `<` 是**字面量**；`&` 就写 `&`（不转义）。
 *    吃它的是 `plainOf` / `splitRich` / `sourceToRich`。
 *  · **渲染形（html）**：喂给浏览器的那一份。字面量已转义成 `&lt;` `&amp;`，标签都是我们自己拼的。
 *    吃它的是 `richHtml` / `runsOf` / `richToSource`。
 *
 *  ⚠️ **`richHtml` 不幂等**（输出再喂一遍会把 `&lt;` 变成 `&amp;lt;`）—— 它只能吃模型形。
 *  页眉页脚当年只有「渲染」这一条路，所以没暴露；文字元素多了「编辑 → 存回模型 → 再渲染」
 *  这一圈，混了当场就看得见。
 *
 *  ## 白名单是**重建**，不是黑名单过滤
 *
 *  只认 `b/strong/i/em/u/s/strike/sup/sub` 与带白名单 `style` 的 `span`（`color` /
 *  `background-color` / `font-weight` / `font-style` / `text-decoration` / 着重号那一对）；
 *  认不出的标签**连尖括号一起
 *  当字面量（宁可让用户看见他写了什么，也别悄悄吞掉）。输出的每一个尖括号都是我们自己拼的。
 */

import { mathHtml, mathPairs, mathSegments, renderText } from './ocr-html';
import type { ICanvasEl } from './i-canvas-model';

/** 行内标签白名单。`span` 单独处理（它带 `style`），不在这个集合里。
 *
 *  ⚠️ `sup` / `sub`（上标 / 下标）也在这儿 —— 它们是**真标签**而不是 `span` 样式：
 *  浏览器的 `<sup>` 自带 `vertical-align`，与 `span` + 内联样式是两回事，而且
 *  `<sup>` 里的字**字号按比例缩**（见 `CANVAS_EL_CSS` 那两条），不是加个样式就等价。 */
export const RICH_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'sup', 'sub']);

/** 公式 chip 的类名。**只有一处** —— 编辑器渲染它、样式表认它、回读时按它认人。 */
export const CHIP_CLASS = 'ice-chip';

const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** 实体回字面量。⚠️ `&amp;` **必须最后**换 —— 先换它的话，`&amp;lt;` 会被拆成 `&lt;` 再变成 `<`。
 *
 *  ⚠️ `&nbsp;` 要还原成 **U+00A0 这个真字** —— 不是普通空格，更不是留着那 6 个字符。为什么会有它：
 *  `white-space` 一折叠（编辑框 `.ice-rf-edit` 与画布 `.txt` 都是 `pre-line`），浏览器就把
 *  **连着的第二个空格**塞成 U+00A0（折叠模式下普通空格画不出来），TipTap 的 `getHTML()` 再写成
 *  `&nbsp;`。从前这一条没有，于是模型里存的就是那 6 个字符、**画布上原样画出「&nbsp;」**
 *  （第八十五轮真机实测：敲 `A  B` ⇒ 模型码点 65,38,110,98,115,112,59,32,66）。还原成 U+00A0
 *  之后两头逐点一致：编辑框与画布都照 `pre-line` 排，而 U+00A0 不参与折叠 ⇒ 两处都是两个空格宽。
 *  ⚠️ 必须排在 `&amp;` **前面**：用户**真写了** `&nbsp;` 这 6 个字符时，富文本里是 `&amp;nbsp;`，
 *  这一条匹配不上，回合末由 `&amp;` 还原成字面量（正是要的，一个字都不许吞）。 */
const unesc = (t: string) =>
  t
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, '\u00a0')
    .replace(/&amp;/g, '&');

/* ------------------------------ 切词 ------------------------------ */

type Tok =
  | { tag: true; raw: string; name: string; closing: boolean; void: boolean; style: string; tex: string | null }
  | { tag: false; raw: string };

/** 一个颜色取值 → `#rrggbb`（模型里一律只存十六进制）。认不出的给 `null`。
 *
 *  🔴 **必须收 `rgb(...)`，这不是「顺手多认一种写法」**：编辑器（TipTap 的 `Color` /
 *  `BackgroundColor`）往 DOM 上写的是十六进制，但**浏览器会把内联样式归一化**
 *  —— `getHTML()` 回读到的永远是 `rgb(192, 0, 0)`。只认 `#` 的话，用户在右栏点的颜色
 *  **在编辑框里看得见、一出编辑框就没了**：`richToSource` 把整条声明丢掉，连那个 `span`
 * 都因为「白包了」被拆掉（`inlineRichToSource` 只在 `t.style` 非空时才吐标签）。
 *  用户报的「颜色设置不生效」正是这一条，**背景色同一个病**。
 *
 *  ⚠️ 带 alpha 的**只收 `a = 1`**（等价于不透明）：色板里全是十六进制，多认一档只会让
 *  `style` 的取值域变宽，而这一层站岗的规矩就是「取值域越窄越好」。
 *  ⚠️ 认不出 ⇒ `null`（那条声明丢掉），与从前一致。 */
const HEX_COLOR = /^#([0-9a-f]{3,8})$/i;
const RGB_COLOR = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(\d*\.?\d+)\s*)?\)$/i;

function colorToHex(v: string): string | null {
  const s = v.trim();
  if (HEX_COLOR.test(s)) return s.toLowerCase();
  const m = RGB_COLOR.exec(s);
  if (!m) return null;
  if (m[4] !== undefined && Number(m[4]) !== 1) return null;
  const n = [m[1], m[2], m[3]].map(Number);
  if (n.some((x) => !Number.isFinite(x) || x < 0 || x > 255)) return null;
  return '#' + n.map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** 着重号的**形状**：点（`dot`）/ 圈（`circle`）/ 逗号（`sesame`）。
 *
 *  ⚠️ **逗号那一档的值是 `sesame`，不是 `comma`** —— 这**不是**口味，是硬约束：
 *  `comma` **不是合法的 CSS 关键字**（合法的只有 dot / circle / double-circle / triangle /
 *  sesame），而编辑器那一份样式是 **JS 设进 DOM 的**（ProseMirror 走 `style.cssText`），
 *  CSSOM 会把不合法的声明**整条丢掉** ⇒ 点了「逗号」什么都不出现，而且**存不住**
 *  （`richToSource` 回读时那条声明已经没了，模型里的着重号被静默删掉）。
 *  真机实测（无头 Edge）：`cssText='text-emphasis:comma;…'` → 读回只剩
 *  `text-emphasis-position: over;`；`cssText='text-emphasis:sesame;…'` → 两条都在。
 *  `sesame` 就是中文的ゴマ点，本来就是「、」形 —— 与 Word 的 `w:val="comma"` 一一对应
 *  （映射见 `canvas_docx.py` 的 `_EMPH_VAL`）。
 *
 *  🔴 **唯一一份取值域**：白名单、run、编辑器、右栏面板、Word 出口全从这里取。
 *
 *  🔴 **唯一一份取值域**：白名单（`RICH_STYLE_OK`）、run（`ICanvasRichRun.emph`）、编辑器
 *  （`IceEmphasis`）、右栏面板、Word 出口（`canvas_docx.py` 的 `w:em@w:val`）全从这里取 ——
 *  几处各写一份的话，症状是「面板上点得动、存不住」或「画布上有、导出件里没有」，都不报错。
 *
 *  ⚠️ **它是形状，不是位置**：落上还是落下**由形状定**（点→字下、圈与逗号→字上）。这条不是
 *  设计口味，是 Word 的能力 —— `w:em` 在中文里只有「字下实心点 / 字上空心圈 / 字上逗号」三种，
 *  且形状与位置绑死（真机量过：`dot` 与 `underDot` 渲染出来一模一样，都是字下实心点）。 */
export type EmphShape = 'dot' | 'circle' | 'sesame'

/** 每种形状落在字的哪一边（横排）。**唯一一份** —— 编辑器的 `renderHTML` 照它写行内 style，
 *  渲染层的两条 CSS 规则照它把字形画到那一边；两处不一致的症状是「编辑时一个样、收起来另一个样」。 */
export const EMPH_SIDE: Record<EmphShape, 'over' | 'under'> = {
  dot: 'under',
  circle: 'over',
  sesame: 'over',
}

/** `EmphShape` 的类型守卫 —— 白名单、编辑器、面板三处**共用这一份**判据，别各写一串 `===`。 */
export function isEmphShape(v: unknown): v is EmphShape {
  return v === 'dot' || v === 'circle' || v === 'sesame'
}

/** 允许的 `span` 样式：只认这几个属性 + 严格取值（`style` 是注入的老窝，不能整段放行）。 */
const RICH_STYLE_OK: [RegExp, (v: string) => string | null][] = [
  [/^color$/i, colorToHex],
  [/^font-weight$/i, (v) => (/^(bold|[6-9]00)$/i.test(v.trim()) ? 'bold' : null)],
  [
    /^text-decoration(-line)?$/i,
    (v) => {
      const x = v.trim().toLowerCase();
      return x === 'underline' || x === 'line-through' ? x : null;
    },
  ],
  [/^font-style$/i, (v) => (/^italic$/i.test(v.trim()) ? 'italic' : null)],
  /* **背景色（高亮）**：与 `color` **同一只归一器**（十六进制与 `rgb(...)` 都收，
     出来一律是 `#rrggbb` —— 编辑器回读的就是 `rgb(...)`，理由见 `colorToHex`）。
     用 `background-color` 而不是 `background`：短横线一多，`background` 会在同一格里
     悄悄接受 `url(...)` 这种外部引用（`style` 是注入的老窝，这一层不许放行）。 */
  [/^background-color$/i, colorToHex],
  /* **着重号（加点字）**：**三档形状** —— 点 / 圈 / 逗号。
     第 122 轮只放行了「点」一种，理由是「取值域越窄，`style` 越进不来东西」；第一百三十六轮
     开这三档，是因为形状恰好是**唯一 Word 也跟得上的那一维**：`w:em@w:val` 正好有
     `dot` / `circle` / `comma`（真机渲染读数见 `docs/ICANVAS-EXAM-DESIGN-PLAN.md`
     第一百三十六轮那一节）。取值域照旧是**枚举**，不是「任意字符串」—— 这层是注入的老窝。 */
  [
    /^text-emphasis$/i,
    (v) => {
      const x = v.trim().toLowerCase();
      return isEmphShape(x) ? x : null;
    },
  ],
  /* **着重号落在字的上面还是下面**。CSS 里横排时 `over` = 上方、`under` = 下方。
     ⚠️ 与 `text-emphasis` 是**两个属性**（那个是简写，不含位置）—— 中文的缺省在下方。 */
  [
    /^text-emphasis-position$/i,
    (v) => {
      const x = v.trim().toLowerCase();
      return x === 'over' || x === 'under' ? x : null;
    },
  ],
];

/** `style="…"` → 只剩允许的那几条（一条都不剩 ⇒ 这个 span 白包了，拆掉）。 */
export function keepStyle(style: string): string {
  const out: string[] = [];
  for (const decl of style.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const k = decl.slice(0, i).trim();
    const v = decl.slice(i + 1);
    for (const [re, ok] of RICH_STYLE_OK) {
      if (!re.test(k)) continue;
      const kept = ok(v);
      if (kept) out.push(k.toLowerCase() + ':' + kept);
      break;
    }
  }
  return out.join(';');
}

const styleOf = (raw: string): string => {
  const m = /style\s*=\s*"([^"]*)"|style\s*=\s*'([^']*)'/i.exec(raw);
  return m ? (m[1] ?? m[2] ?? '') : '';
};

/** 取一个属性值（已回字面量）。找不到返回 `null`（与「属性是空串」区分开）。 */
const attrOf = (raw: string, name: string): string | null => {
  const m = new RegExp(name + '\\s*=\\s*"([^"]*)"|' + name + "\\s*=\\s*'([^']*)'", 'i').exec(raw);
  return m ? unesc(m[1] ?? m[2] ?? '') : null;
};

/** 一个标签的**字面形状**（`<b>` / `</span>` / `<span style="…">`）。粘着匹配（`y`），
 *  `lastIndex` 由调用方给 —— 这样在长串里找标签不必反复切子串。 */
const TAG_RE = /<(\/?)([a-z0-9]+)([^>]*)>/iy;

const isKnownTag = (name: string): boolean => name === 'br' || name === 'span' || RICH_TAGS.has(name);

/** 从 `from` 起**下一个白名单标签**；一个都没有就返回 `null`。
 *
 *  🔴 **切点只有这一种** —— 这正是修那个「公式显示成源码」的关键：切词的产物要拿去
 *  `renderText` **逐段**认公式（`richHtml` / `sourceToRich`），在别的地方切一刀，跨过切口的
 *  那个 `$..$` 就断成两半：左边那个 `$` 落单、后面每一个 `$` 都跟错了邻居，屏幕上就是
 *  「半截源码 + 半截乱排的公式」。真数据长这样（老文件，公式里带小于号）：
 *  `1. 设集合  $ = \{x \mid -2 < x < 4\} $， $ B = …`。
 *
 *  于是这些 `<` 都**不当切点**，字面量整段留在一起：公式里当小于号用的 `<`、`<div>` 这种
 *  不在白名单里的、`1<2>3` 这种只是长得像的、以及封不上口的 `<b`。
 *  ⚠️ **白名单标签永远算标签**（哪怕正好夹在一对 `$` 中间）：渲染形里落单的 `$` 是常有的
 *  （公式那一路早就是 MathML 了，`$` 在那儿没有定界的意思），拿它去压标签会让 DOCX 掉格式；
 *  而模型形里 `$..$` 内部根本不会出现白名单标签 —— 进得来的公式要么是 chip 回的 LaTeX，
 *  要么是识别链给的，两边都不写 `<b>`。 */
function nextTagAt(text: string, from: number): { at: number; raw: string; name: string; closing: boolean } | null {
  for (let at = text.indexOf('<', from); at >= 0; at = text.indexOf('<', at + 1)) {
    TAG_RE.lastIndex = at;
    const m = TAG_RE.exec(text);
    if (!m) continue;
    const name = m[2].toLowerCase();
    if (!isKnownTag(name)) continue;
    return { at, raw: m[0], name, closing: m[1] === '/' };
  }
  return null;
}

/** 把一段字切成**标签**与**字面量**。只认白名单里的标签，其余 `<...>` 一律算字面量
 *  （而且**不切**，见 `nextTagAt`）。
 *
 *  ⚠️ 这是**两份世界共用**的切词：进来的 `raw` 是模型形还是渲染形，由调用方负责
 *  （标签的识别规则两边一致，差别只在文字段要不要 `unesc`）。 */
export function tokensOf(text: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < text.length) {
    const t = nextTagAt(text, i);
    if (!t) {
      out.push({ tag: false, raw: text.slice(i) });
      break;
    }
    if (t.at > i) out.push({ tag: false, raw: text.slice(i, t.at) });
    out.push({
      tag: true,
      raw: t.raw,
      name: t.name,
      closing: t.closing,
      void: t.name === 'br',
      style: t.name === 'span' ? keepStyle(styleOf(t.raw)) : '',
      tex: t.name === 'span' ? attrOf(t.raw, 'data-tex') : null,
    });
    i = t.at + t.raw.length;
  }
  return out;
}

/* --------------------- 白名单重建（模型形 → 渲染形） --------------------- */

/** 把一段模型形文字清成**只有允许标签**的 HTML，字面量转义。
 *
 *  ⚠️ 守在**渲染层**（模型岛是 JSON、可以手工改，出口这道得自己站岗）。
 *  ⚠️ 认不出的标签**连同尖括号一起转义**（当字面量显示）—— 与「占位符认不出就原样留着」
 *  同一条口径：宁可让用户看见他写了什么，也别悄悄吞掉。
 *  ⚠️ 文字片段走 `renderText`，所以 `$..$` 公式**照旧排成 MathML** —— 富文本与公式共存靠的就是这一句。 */
export function richHtml(text: string, keepTail = true): string {
  const out = inlineRichHtml(text);
  // 🔴 **块尾的换行不产生行盒**（`.txt` 是 `white-space: pre-line`，真机量过，不是推的）：
  //    `甲\n` 与 `甲` 量出来都是 21px（一行）—— 用户按下去的那个回车一个像素都看不见。
  //    要把那一行**撑出来**，只能在那个换行**后面**补一个 `<br>`。
  //    ⚠️ 必须补在**换行之后**：光一个 `<br>` 收尾（`甲<br>`）照样是 21px —— 行盒是那个
  //    换行（LF）撑出来的，`<br>` 只让它数得着。
  //    ⚠️ 与 `linesOfPlain` 那条「末尾的换行也算一行」是**一对**：那边不这么数，框高就少
  //    一行，多出来的这一行会被 `.blk` 的 `overflow:hidden` 裁掉（屏幕上还是看不见）。
  // 🔴 `keepTail = false` = **这一件是被切出来的前一截**（`el.tailCut`）：它结尾那个 `\n` 是
  //    切点、不是用户按的回车，**照老规矩不给行盒**。不分开的话，一条 60 行的长文按栏切完，
  //    每一截的尾巴上都要多占一行 —— 切点落在段边界上时这是**每一件**，一栏 10 行就只排得下 9 行。
  return keepTail && text.endsWith('\n') ? out + '<br>' : out;
}

/** 上面那一套的**行内那一半**。 */
function inlineRichHtml(text: string): string {
  let out = '';
  // 🔴 **只关自己开过的 span**：样式一个都没留下时那段 `<span style="font-size:9px">` 被丢掉，
  //    这时若还照原文吐 `</span>`，出去的 HTML 就多一个孤零零的闭合标签 ——
  //    浏览器会忽略它（所以看不出来），但这一层的输出是要**喂给 `runsOf` 拆 run** 的，
  //    而那里是按栈配对的：多一个 `</span>` 就会把外层那层粗体**提前弹掉**（后面半句不粗了）。
  let spanOpen = 0;
  for (const t of tokensOf(text)) {
    if (!t.tag) {
      out += renderText(t.raw);
      continue;
    }
    if (t.void) {
      // ⚠️ `</br>` 什么都不出（hf 原文如此）。写成「见到 br 就吐」的话，`甲</br>乙` 会多一个
      //    换行 —— 而且多出来的这个只在**手工改过岛**的文件里才出现，很难对上账。
      if (!t.closing) out += '<br>';
      continue;
    }
    if (t.name === 'span') {
      if (t.closing) {
        if (spanOpen > 0) {
          out += '</span>';
          spanOpen -= 1;
        }
        continue;
      }
      if (t.style) {
        out += '<span style="' + t.style + '">';
        spanOpen += 1;
      }
      continue;
    }
    out += '<' + (t.closing ? '/' : '') + t.name + '>';
  }
  return out;
}

/* ------------------------------ 纯文本投影 ------------------------------ */

/** 模型形 → **看得见的那串字**（标签去掉、`<br>` 变成换行、其余**原样**）。
 *
 *  量宽高、切续排、搜索、导出 Excel 都建立在它上面：**排版算的永远是字，不是标签**。 */
export function plainOf(text: string): string {
  let out = '';
  for (const t of tokensOf(text)) {
    if (!t.tag) {
      out += t.raw;
      continue;
    }
    if (t.void) {
      if (!t.closing) out += '\n';
    }
  }
  return out;
}

/** 这一件**画不出东西**吗（空文字、没图的图片、没选项的选项组）—— **渲染与排版共用这一份**。
 *
 *  渲染那一侧就是 `elementHtml` 那三个「返回空串」的出口；排版那一侧认它来判
 *  「这一件**不占版面**」（见 `inFlow`）。两处各写一套的症状是**屏幕上没有的东西却占着地方**：
 *  合并格里那个看不见的空文字框把可见的字顶到中线以下、页面上那个把整张表往下压
 *  （用户口径：「合并单元格的垂直对齐不正确」）。
 *
 *  ⚠️ 判空看的是 `plainOf`（**看得见的那串字**）：`<b></b>` 这种 `.trim()` 非空、
 *  屏幕上却一个字都没有 —— 它也算画不出东西。
 *  ⚠️ 认不出的种类一律当**画得出**（宁可多占一格，也别把没认全的种类悄悄吞掉）。 */
export function drawsNothing(el: ICanvasEl): boolean {
  switch (el.kind) {
    case 'text':
      return !plainOf(el.text).trim();
    case 'image':
      return !el.src;
    case 'choice':
      return !el.items.length;
    default:
      return false;
  }
}

/* --------------------------- 富文本 → 一段段 run --------------------------- */

/** 一段 run（DOCX 要的是「哪几个字粗、什么颜色」，不是 HTML）。 */
export interface ICanvasRichRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  /** **背景色（高亮）**：`#` + 3~8 位十六进制（与 `color` 同一档取值域）。 */
  bg?: string;
  /** **着重号**：点（`dot`）/ 圈（`circle`）/ 逗号（`comma`）三档形状。
   *  ⚠️ **它记的是形状，落在字上还是字下由形状定**（点→字下、圈与逗号→字上）。这是照 Word 的
   *  实际能力定的：`w:em` 在中文里只有「字下实心点 / 字上空心圈 / 字上逗号」三种，且形状与位置
   *  **绑死** —— 真机量过，`dot` 与 `underDot` 渲染出来一模一样（都是字下实心点），所以
   *  「字上实心点」这个东西 Word 根本没有，模型里也就不存它（第 122 轮存的是 `'over' | 'under'`）。 */
  emph?: EmphShape;
  /** 上标 / 下标。互斥（CSS 里 `vertical-align` 只有一个值）。 */
  sup?: boolean;
  sub?: boolean;
}

/** 一个 run 上那几格格式（并段时逐格比 —— 少比一格就会出现「明明不一样却被并掉」）。
 *  🔴 **新加一格格式必须补进这张表**，否则「只差那一格」的两个相邻 run 会被静默并成一个，
 *  合并之后的格式取自前一个 —— 症状是「导出的 Word 里后半句格式丢了」，不报错。 */
const RUN_FMT = ['bold', 'italic', 'underline', 'strike', 'color', 'bg', 'emph', 'sup', 'sub'] as const;

/** 一个 `{ math }` 段：DOCX 那边要的是 **LaTeX 本身**（python 负责换成 `m:oMath`），
 *  不是画布上那份排好的 MathML。 */
export interface ICanvasMathRun {
  math: string;
}

/** DOCX 出口的 run：要么是一段带格式的字，要么是一段公式。 */
export type ICanvasDocxRun = ICanvasRichRun | ICanvasMathRun;

/** run 序列的**构建机**：标签那半（格式栈、并段规则）两份世界完全共用，差别只在
 *  「一段文字怎么变成若干段」—— 由调用方按 `splitText` 给。
 *  ⚠️ 两份各写一套的话，「哪几个字是粗的」这个判定迟早会分家，而
 *  「导出的 Word 与画布上不一样」是最难对上账的一类毛病。 */
function runsVia(text: string, splitText: (raw: string) => ({ text: string } | { math: string })[]): ICanvasDocxRun[] {
  const out: ICanvasDocxRun[] = [];
  const st = {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    color: undefined as string | undefined,
    bg: undefined as string | undefined,
    emph: undefined as EmphShape | undefined,
    sup: false,
    sub: false,
  };
  const stack: (typeof st)[] = [];
  const pushText = (t: string) => {
    if (!t) return;
    const fmt: Omit<ICanvasRichRun, 'text'> = {
      ...(st.bold ? { bold: true } : {}),
      ...(st.italic ? { italic: true } : {}),
      ...(st.underline ? { underline: true } : {}),
      ...(st.strike ? { strike: true } : {}),
      ...(st.color ? { color: st.color } : {}),
      ...(st.bg ? { bg: st.bg } : {}),
      ...(st.emph ? { emph: st.emph } : {}),
      ...(st.sup ? { sup: true } : {}),
      ...(st.sub ? { sub: true } : {}),
    };
    const last = out[out.length - 1];
    if (last && 'text' in last && RUN_FMT.every((k) => last[k] === fmt[k])) {
      last.text += t;
      return;
    }
    out.push({ text: t, ...fmt });
  };
  for (const tok of tokensOf(text)) {
    if (!tok.tag) {
      for (const s of splitText(tok.raw)) {
        if ('math' in s) {
          const tex = s.math.trim();
          if (tex) out.push({ math: tex });
        } else pushText(s.text);
      }
      continue;
    }
    if (tok.void) {
      if (!tok.closing) pushText(String.fromCharCode(10));
      continue;
    }
    if (tok.closing) {
      const prev = stack.pop();
      if (prev) Object.assign(st, prev);
      continue;
    }
    stack.push({ ...st });
    // `tok.style` 已经过 `keepStyle` ⇒ 属性名小写、取值只剩白名单里那几种
    const stl = tok.style;
    if (tok.name === 'b' || tok.name === 'strong') st.bold = true;
    else if (tok.name === 'i' || tok.name === 'em') st.italic = true;
    else if (tok.name === 'u') st.underline = true;
    else if (tok.name === 's' || tok.name === 'strike') st.strike = true;
    else if (tok.name === 'sup') st.sup = true;
    else if (tok.name === 'sub') st.sub = true;
    else if (tok.name === 'span') {
      if (/font-weight:bold/.test(stl)) st.bold = true;
      if (/font-style:italic/.test(stl)) st.italic = true;
      if (/text-decoration:underline/.test(stl)) st.underline = true;
      if (/text-decoration:line-through/.test(stl)) st.strike = true;
      // 🔴 **属性名前面必须钉一个「串首或分号」**（`(?:^|;)`）：`keepStyle` 只是把属性名
      //    小写、拿它去比白名单，**并没有把取值里的子串隔开** —— 不加这一钉，
      //    `background-color:#ffff00` 里的尾巴 `color:#ffff00` 会被上面那条当场认成**前景色**
      //    （底色一设，字也跟着变黄 ⇒ 黄底黄字，屏幕上那一段**看不见了**，两端都不报错）。
      //    真机症状：2026-10-13 加「背景色」那一格时逮到的。
      const c = /(?:^|;)color:(#[0-9a-f]{3,8})/.exec(stl);
      if (c) st.color = c[1];
      const g = /(?:^|;)background-color:(#[0-9a-f]{3,8})/.exec(stl);
      if (g) st.bg = g[1];
      // **着重号**：形状与位置是两条声明（`text-emphasis` 这个简写不含位置）。
      // 🔴 **这里读的是形状，不是位置**（第 122–135 轮读的是位置 `over`/`under`，第一百三十六轮
      // 改的）：位置由形状定 —— 点→字下、圈与逗号→字上。所以存量里那句
      // `text-emphasis:dot;text-emphasis-position:over`（字上点）读出来是 `dot`，
      // 而 Word 那边 `dot` 本来也画在字下（它没有「字上实心点」这一档，见 `ICanvasRichRun.emph`）。
      const em = /text-emphasis:(dot|circle|sesame)/.exec(stl);
      if (em && isEmphShape(em[1])) st.emph = em[1];
    }
  }
  return out;
}

/** **渲染形** → 一段段 run（页眉页脚那条 DOCX 出口用）。只认白名单里那几种标签，够 DOCX 用了。
 *
 *  ⚠️ **相邻同格式的并成一段**：`甲<br>乙` 这种自然就并成一个 run（换行符留在文字里，
 *  由 `_rich_run` 变 `w:br/`）。不并的话换行自己单独占一个 `w:r`，导出的 Word 里
 *  是一串**碎片 run** —— 显示上看不出来，但复制/查找/后续编辑都会变得别扭。 */
export function runsOf(html: string): ICanvasRichRun[] {
  // 渲染形里非白名单的标签**已经转义过了**，所以 `tokensOf` 只认得出白名单那几个（正是要的）；
  // 文字段是转义过的，回字面量交给 `unesc`。
  return runsVia(html, (raw) => [{ text: unesc(raw) }]) as ICanvasRichRun[];
}

/** **模型形** → DOCX 的 run 序列：`$..$` 落成 `{ math: tex }`（到了 Word 那边就是真公式）。
 *
 *  ⚠️ 与 `runsOf` 分成两条是**必须**的：文字元素的模型形里 `$..$` 还是源码，而 Word 要的
 *  正是那份源码（LaTeX）；渲染形里它已经是 MathML —— 拿 MathML 的字去排只能得到一堆
 *  没排版的字符。 */
export function docxRunsOf(text: string): ICanvasDocxRun[] {
  return runsVia(text, (raw) => mathSegments(raw).map((s) => (s.kind === 'math' ? { math: s.value } : { text: s.value })));
}

/* -------------------- 整件的行内格式（选中文本框那一档） -------------------- */

/** 能「整件开 / 关」的那几格**标签**格式（颜色 / 背景 / 着重号是样式，另走下面那几支）。 */
export type RichWholeMark = 'bold' | 'italic' | 'underline' | 'strike' | 'sup' | 'sub';

/** 只取**文字** run（公式 run 不带格式，不参与「整件是不是全带着」的判断）。 */
function textRunsOf(text: string): ICanvasRichRun[] {
  return docxRunsOf(text).filter((r): r is ICanvasRichRun => 'text' in r && r.text.length > 0);
}

/** **整件**是不是都带着某一格格式。空文字 ⇒ `false`（没有「整体」可言）。 */
export function wholeMarkOn(text: string, key: RichWholeMark): boolean {
  const runs = textRunsOf(text);
  return runs.length > 0 && runs.every((r) => r[key] === true);
}

/** **整件**切换某一格格式（开 ↔ 关）。
 *  ⚠️ 上下标**互斥**（与编辑器里那两颗同一个口径：CSS 的 `vertical-align` 只有一个值）。 */
export function toggleWholeMark(text: string, key: RichWholeMark): string {
  const on = !wholeMarkOn(text, key);
  return sourceOfRuns(docxRunsOf(text).map((r) => {
    if (!('text' in r)) return r;
    const n: ICanvasRichRun = { ...r };
    if (key === 'bold') n.bold = on;
    else if (key === 'italic') n.italic = on;
    else if (key === 'underline') n.underline = on;
    else if (key === 'strike') n.strike = on;
    else if (key === 'sup') { n.sup = on; n.sub = undefined; }
    else { n.sub = on; n.sup = undefined; }
    return n;
  }));
}

/** 整件**一致**的某一格取值（没设 / 混杂 ⇒ `null`）。 */
function commonTextFmt<T>(text: string, get: (r: ICanvasRichRun) => T): T | null {
  const runs = textRunsOf(text);
  if (!runs.length) return null;
  const first = get(runs[0]);
  return runs.every((r) => get(r) === first) ? first : null;
}

/** 把每个文字 run 换一份（公式 run 原样）。 */
function mapTextRuns(text: string, fn: (r: ICanvasRichRun) => ICanvasRichRun): string {
  return sourceOfRuns(docxRunsOf(text).map((r) => ('text' in r ? fn(r) : r)));
}

/** 整件一致的前景色（没设 / 混杂 ⇒ `''`）。 */
export function wholeColorOf(text: string): string {
  return commonTextFmt(text, (r) => r.color ?? '') ?? '';
}
export function withWholeColor(text: string, color: string): string {
  return mapTextRuns(text, (r) => ({ ...r, color: color || undefined }));
}

/** 整件一致的背景色（没设 / 混杂 ⇒ `''`）。 */
export function wholeBgOf(text: string): string {
  return commonTextFmt(text, (r) => r.bg ?? '') ?? '';
}
export function withWholeBg(text: string, bg: string): string {
  return mapTextRuns(text, (r) => ({ ...r, bg: bg || undefined }));
}

/** 整件一致的着重号形状（没设 / 混杂 ⇒ `null`）。 */
export function wholeEmphOf(text: string): EmphShape | null {
  return commonTextFmt<EmphShape | null>(text, (r) => r.emph ?? null) ?? null;
}
export function withWholeEmph(text: string, emph: EmphShape | null): string {
  return mapTextRuns(text, (r) => ({ ...r, emph: emph ?? undefined }));
}

/** **run 序列 → 模型形**（{@link docxRunsOf} 的反向）。
 *
 *  ⚠️ 与 `richToSource` 不是同一个东西：那个吃的是**编辑器吐的 HTML**（要处理段落、chip、
 *  实体还原）；这里吃的是**已经解析好的 run**，只负责把它们重新拼回模型形。
 *  文字原样写回（模型形**不转义**），公式写回 `$tex$`；标签按白名单重开。
 *  ⚠️ 顺序固定（span → sub/sup → u/s → i → b）：`docxRunsOf` 只认「在不在」，
 *  嵌套次序不影响结果，但**固定下来**才能保证同一份格式永远吐同一串字节。 */
function sourceOfRuns(runs: ICanvasDocxRun[]): string {
  let out = '';
  for (const r of runs) {
    if ('math' in r) {
      out += '$' + r.math + '$';
      continue;
    }
    let s = r.text;
    const styles: string[] = [];
    if (r.color) styles.push('color:' + r.color);
    if (r.bg) styles.push('background-color:' + r.bg);
    if (r.emph) styles.push('text-emphasis:' + r.emph + ';text-emphasis-position:' + EMPH_SIDE[r.emph]);
    if (styles.length) s = '<span style="' + styles.join(';') + '">' + s + '</span>';
    if (r.sub) s = '<sub>' + s + '</sub>';
    if (r.sup) s = '<sup>' + s + '</sup>';
    if (r.underline) s = '<u>' + s + '</u>';
    if (r.strike) s = '<s>' + s + '</s>';
    if (r.italic) s = '<i>' + s + '</i>';
    if (r.bold) s = '<b>' + s + '</b>';
    out += s;
  }
  return out;
}

/* ------------------------------ 按字切，不乱切标签 ------------------------------ */

/** 切点落在**一个 `$..$` 公式内部**时，把切点退到那个 `$` 上（公式整个留给后半段）。
 *
 *  切在公式中间不会报错 —— 两半各得一个半个的 `$`，屏幕上就是**两处「公式源码」**，
 *  而这是最难查的那类 bug（不崩、不红、只是排出来的东西不对）。
 *  ⚠️ 退而**不是**前进：与续排那条「宁可少放」同一条口径。 */
export function mathSafeCut(plain: string, at: number): number {
  for (const [a, b] of mathPairs(plain)) if (at > a && at < b) return a;
  return at;
}

/** **模型形**文字按**可见字符**偏移切成两半，两半各自**标签闭合完整**。
 *
 *  head 补上闭标签、tail 重开那些标签 —— 不这么做的话，`<b>甲乙</b>` 从中间切开就是
 *  `<b>甲` / `乙</b>`：两边各渲染出一段跑到框外的粗体，而这种坏法**不报错**。
 *
 *  `plainAt` 越界夹回来；`plainAt=0` 时 head 为空、`plainAt=全长` 时 tail 为空。 */
export function splitRich(text: string, plainAt: number): { head: string; tail: string } {
  const toks = tokensOf(text);
  const plain = plainOf(text);
  const cut = mathSafeCut(plain, Math.max(0, Math.min(Math.round(plainAt), plain.length)));
  // 切点落在最头/最尾时，两半要**干干净净的空串** —— 走下面那套「补闭合 / 重开标签」的话，
  // 切在 0 会得到 `<b></b>` 这种**渲染不出东西、却不是空串**的结果，而调用点是靠
  // 「这半是不是空串」判「还要不要再建一个框」的（续排、分栏、拆分那条链）。
  // ⚠️ 判在 `mathSafeCut` **之后**：切点被公式退回来时也可能正好退到 0。
  if (cut <= 0) return { head: '', tail: text };
  if (cut >= plain.length) return { head: text, tail: '' };
  const open: { name: string; raw: string }[] = [];
  let head = '';
  let tail = '';
  let seen = 0; // 走到第几个**可见字符**
  let atCut: { name: string; raw: string }[] | null = null;
  for (const t of toks) {
    const start = seen;
    const end = t.tag ? seen : seen + t.raw.length;
    // 切点正好落在标签上时算后半段（`start >= cut`）—— 这样 head 的补闭合标签少一层，更干净
    const side = end <= cut ? 'head' : start >= cut ? 'tail' : 'both';
    if (atCut === null && side !== 'head') atCut = open.map((o) => ({ ...o }));
    if (t.tag) {
      if (t.void) {
        if (!t.closing) {
          if (side === 'head') head += '<br>';
          else tail += '<br>';
        }
      } else if (t.closing) {
        if (side === 'head') head += '</' + t.name + '>';
        else tail += '</' + t.name + '>';
        const i = open.map((o) => o.name).lastIndexOf(t.name);
        if (i >= 0) open.splice(i, 1);
      } else {
        if (side === 'head') head += t.raw;
        else tail += t.raw;
        open.push({ name: t.name, raw: t.raw });
      }
      continue;
    }
    if (side === 'head') head += t.raw;
    else if (side === 'tail') tail += t.raw;
    else {
      const k = cut - start;
      head += t.raw.slice(0, k);
      tail += t.raw.slice(k);
    }
    seen = end;
  }
  if (atCut === null) atCut = open.map((o) => ({ ...o }));
  // head：把切点那一刻还开着的标签**就地闭上**；tail：把它们**原样重开**
  head += atCut
    .map((o) => '</' + o.name + '>')
    .reverse()
    .join('');
  tail = atCut.map((o) => o.raw).join('') + tail;
  return { head, tail };
}

/** **模型形 → 一段一条**：`\n`（以及模型形里写成一个 `<br>` 的那种换行）就是段边界。
 *
 *  🔴 **不能 `text.split('\n')`**：`<b>甲\n乙</b>` 那么切出来是 `<b>甲` 与 `乙</b>`，
 *  两半各渲染出一段**跑到框外的粗体**，而这种坏法**不报错** —— 与 `splitRich` 同一个坑，
 *  所以这里跟它同一套：**段尾把还开着的标签就地闭上、下一段开头原样重开**。
 *
 *  ⚠️ **分隔符两边都不留**（它是个分隔符，不是字）：`甲\n乙` ⇒ 两段 `甲` / `乙`，
 *  而不是 `甲` / `\n乙`。留着的症状是「每段前面多一个空行」。
 *  ⚠️ **空段留着**（连着两个换行 ⇒ 中间那段是空串）：那是用户按出来的空行，
 *  与 `linesOfPlain` 把空行数成一行是**一对**（渲染那边会给它补一个 `<br>` 撑出行盒）。
 *  ⚠️ 段落数与 {@link plainOf} 切出来的段数**始终相等**（`richParas(x).length === plainOf(x).split('\n').length`）
 *  —— 量字那一层就是按后者数的，两处对不上就是「屏幕上多一段、框高少一行」（被裁掉）。
 *
 *  只有**开了「段间距 / 首行缩进 / 悬挂」**的件才走这条路（`paraFlowOf` 判）：
 *  没开时渲染那一步照旧走 {@link richHtml} 那一句，**逐字节不变**（这一族有逐字节闸）。 */
export function richParas(text: string): string[] {
  const out: string[] = [];
  /** 当前还开着的标签（`raw` 是原样的开标签，用来在下一段开头**重开**）。 */
  const open: { name: string; raw: string }[] = [];
  let cur = '';
  const closeAll = (): string => open.map((o) => '</' + o.name + '>').reverse().join('');
  const reopenAll = (): string => open.map((o) => o.raw).join('');
  /** 收掉当前这一段（段尾补闭合、下一段开头重开）。**`open` 不动** —— 标签是跨段的。 */
  const brk = (): void => {
    out.push(cur + closeAll());
    cur = reopenAll();
  };
  for (const t of tokensOf(text)) {
    if (t.tag) {
      if (t.void) {
        // `<br>` 与 `\n` 同义（`plainOf` 就是这么认的）⇒ 它也是段边界。`</br>` 什么都不出。
        if (!t.closing) brk();
        continue;
      }
      if (t.closing) {
        cur += '</' + t.name + '>';
        const i = open.map((o) => o.name).lastIndexOf(t.name);
        if (i >= 0) open.splice(i, 1);
        continue;
      }
      cur += t.raw;
      open.push({ name: t.name, raw: t.raw });
      continue;
    }
    let from = 0;
    for (let i = 0; i < t.raw.length; i += 1) {
      if (t.raw[i] !== '\n') continue;
      cur += t.raw.slice(from, i); // ⚠️ 换行本身**不进任何一段**
      brk();
      from = i + 1;
    }
    cur += t.raw.slice(from);
  }
  out.push(cur + closeAll());
  return out;
}

/* ------------------------------ 编辑器进出 ------------------------------ */

/** **模型形 → 编辑器认的 HTML**：白名单标签照过，`$..$` 变成**原子 chip**
 *  （里面是与画布同一份 MathML，所以编辑时看到的就是最终样子）。
 *
 *  ⚠️ chip 上带着原始 LaTeX（`data-tex`）：回读时不必把 MathML 反推成 LaTeX（那是不可逆的）。 */
export function sourceToRich(text: string): string {
  let out = '';
  let spanOpen = 0; // 与 `richHtml` 同一条规矩：只关自己开过的 span
  for (const t of tokensOf(text)) {
    if (!t.tag) {
      out += mathSegments(t.raw)
        .map((s) =>
          s.kind === 'math'
            ? `<span class="${CHIP_CLASS}" data-tex="${escAttr(s.value)}">${mathHtml(s.value)}</span>`
            : escText(s.value).replace(/\n/g, '<br>'),
        )
        .join('');
      continue;
    }
    if (t.void) {
      if (!t.closing) out += '<br>';
      continue;
    }
    if (t.name === 'span') {
      if (t.closing) {
        if (spanOpen > 0) {
          out += '</span>';
          spanOpen -= 1;
        }
        continue;
      }
      if (t.style) {
        out += `<span style="${t.style}">`;
        spanOpen += 1;
      }
      continue;
    }
    out += '<' + (t.closing ? '/' : '') + t.name + '>';
  }
  return out;
}

/** **模型形 → 编辑器认的整份文档**（TipTap 的 content）。
 *
 *  🔴 与 `sourceToRich` 分开是**必须**的：那一份是**行内**的（页眉页脚那条路要的就是它），
 *  而 TipTap 的文档是**块级**的 —— 段落要包 `<p>`。
 *  ⚠️ 反复调用要幂等：这里面**只认模型形**，吐出来的是编辑器 HTML（与 `richToSource` 成对）。 */
export function editorDocOf(text: string, keepEdges = true): string {
  let t = sourceToRich(text);
  // 🔴 **首尾的空段留着**（`keepEdges`）：模型里存着的换行，编辑器里就得看得见。
  //    少了这一条就是「模型里存着、编辑器里看不见」：`甲\n` 打开编辑框只剩一行，随手一动
  //    那个换行就被写没了（用户口径 2026-10-10：「编辑器中手动换行后，退出编辑状态换行没有了」）。
  //    格内（`keepEdges: false`）照旧把两头剃干净 —— 那是格内那条口径。
  if (!keepEdges) t = t.replace(/^(?:<br\s*\/?>)+/i, '').replace(/(?:<br\s*\/?>)+$/i, '');
  if (!t.trim()) return '';
  return tiptapOf(t);
}

/** **编辑器给的 HTML → 模型形**（`sourceToRich` 的反向）。
 *
 *  · chip（`span[data-tex]`）→ `$latex$`（里面的 MathML 整段跳过）
 *  · `<br>` 与段落边界 → 换行；`strong`/`em`/`strike` 归一成 `b`/`i`/`s`（模型里只留一种写法）
 *  · 认不出的标签**整个丢掉**（这是编辑器自己的输出，不是用户手写的东西）
 *  · 文字段回字面量（`&amp;` → `&`）—— 模型形不转义
 *  · **首尾的空段按「用户按的」留着**（`'one'`/`'keep'`，见 `flatOf`）。 */
export function richToSource(html: string): string {
  return inlineRichToSource(html, { head: 'one', tail: 'keep' });
}

/** 上面那一套的**行内那一半**。
 *
 *  `edges` 直通 `flatOf`（首尾那两条边上的空行怎么剃，见 `FlatEdge`）。 */
function inlineRichToSource(html: string, edges: { head?: FlatEdge; tail?: FlatEdge } = {}): string {
  const flat = flatOf(html, edges);
  let out = '';
  let skip = 0; // 正在跳过的 chip 内部
  /** 已经吐出去的 `<span>` 各是**哪一层**（收尾要一一对应地闭上，见下面那一段）。 */
  const spanStack: boolean[] = [];
  for (const t of tokensOf(flat)) {
    if (skip > 0) {
      if (t.tag && t.name === 'span') skip += t.closing ? -1 : 1;
      continue;
    }
    if (!t.tag) {
      out += unesc(t.raw);
      continue;
    }
    if (t.void) {
      if (!t.closing) out += '\n';
      continue;
    }
    if (t.name === 'span') {
      if (!t.closing && t.tex !== null) {
        out += '$' + t.tex + '$';
        skip = 1;
        continue;
      }
      if (t.closing) {
        // 🔴 **配对着关**：一个 `</span>` 该不该吐，只由**它那一层**说了算。
        //    从前这里写的是 `if (t.style) …`，而**收尾标签身上没有 `style`**
        //    （`styleOf('</span>')` 是空串）⇒ 它**永远吐不出来**：模型形里只剩开头、没有收尾，
        //    那一段颜色**一直漫到块尾** —— 用户口径「三样都按选中的字」当场变成
        //    「按到这一块结束」（真机走查逮到的，屏幕上看着像「点一下整块都变色了」）。
        //    ⚠️ 必须用**栈**、不能用计数器：中间那一层要是白名单外被拆掉（它没吐开头），
        //    计数器会把它那一份错记在外层头上，收尾的位置就整体挪一格。
        if (spanStack.pop()) out += '</span>';
        continue;
      }
      const keep = !!t.style;
      spanStack.push(keep);
      if (keep) out += `<span style="${t.style}">`;
      continue;
    }
    const name = t.name === 'strong' ? 'b' : t.name === 'em' ? 'i' : t.name === 'strike' ? 's' : t.name;
    out += '<' + (t.closing ? '/' : '') + name + '>';
  }
  return out;
}

/* -------------------- 扁平 HTML ↔ 编辑器段落（页眉页脚那一对） -------------------- */

/** 首尾空段的剃法（`flatOf` 第三个数那一对）。
 *
 *  · `'all'`（缺省）：全剃；
 *  · `'one'`：只剃**结构性的那一个** `<br>` —— `<p>` 自己会被换成 `<br>`（本函数头一条替换），
 *    所以 `<p>甲</p>` 出来是 `<br>甲`，那**一个不是用户按的**；多出来的几个才是他按的空段，留着；
 *  · `'keep'`：一个都不剃。 */
export type FlatEdge = 'all' | 'one' | 'keep';

/** **扁平行内**：模型里存的**始终是「一行字」**（多行靠 `<br>`）——与富文本编辑器
 *  （TipTap，天然按 `<p>` 分段）之间的两道转换。
 *
 *  ⚠️ 放在 lib 而不是编辑器组件里：进出这一对转换**是模型契约的一部分**，
 *  而且只有这里 node 单测够得着。
 *
 *  ## 首尾的空段（`edges`）
 *
 *  两头**不对称**，因为 `<p>`/`</p>` 在这个函数里不是对称处理的：
 *  · **头**上恒有**一个**结构性的 `<br>`（段落自己带来的）⇒ 剃法有「只剃那一个」（`'one'`）；
 *  · **尾**上**一个都没有**（`</p>` 是被删掉的）⇒ 剃法只能是「一个都别剃」或「全剃」。
 *
 *  三种口径落在这一对数上：
 *  · **页眉页脚**（缺省 `'all'`/`'all'`，一个字都别动）：两头全剃 —— 「末尾留空」与「没写」
 *    在那一族里就是同一个样子（渲染时还要再剔一遍，见 `hfLinesOf`）；
 *  · **文字件**（`'one'`/`'keep'`）：用户在框里真按下去的那个回车得留着（用户口径 2026-10-10
 *    「编辑器中手动换行后，退出编辑状态换行没有了」），剃掉的只有头上那个结构性的。 */
export function flatOf(html: string, edges: { head?: FlatEdge; tail?: FlatEdge } = {}): string {
  let out = html
    .replace(/<\/p>\s*<p[^>]*>/gi, '<br>')
    .replace(/<p[^>]*>/gi, '<br>')
    .replace(/<\/p>/gi, '');
  const head = edges.head ?? 'all';
  const tail = edges.tail ?? 'all';
  if (head === 'one') out = out.replace(/^<br\s*\/?>/i, '');
  else if (head === 'all') out = out.replace(/^(?:<br\s*\/?>)+/i, '');
  if (tail === 'one') out = out.replace(/<br\s*\/?>$/i, '');
  else if (tail === 'all') out = out.replace(/(?:<br\s*\/?>)+$/i, '');
  return out.trim();
}

/** 反过来：扁平 HTML → 编辑器认的段落（它只认块级）。**与 `flatOf` 是一对**。 */
export function tiptapOf(html: string): string {
  const lines = html.split(/<br\s*\/?>/i);
  return lines.map((l) => `<p>${l || ''}</p>`).join('');
}

/** 有字的行（数行高用）。**按渲染形切**，`<br>` 与换行都算，空行不占。 */
export function richLinesOf(html: string): string[] {
  return html
    .split(new RegExp('<br\\s*/?>|' + String.fromCharCode(10)))
    .map((seg) => seg.trim())
    .filter((seg) => seg.replace(/<[^>]*>/g, '').trim() !== '');
}

/** 这一段里有没有公式（`$..$`）。判断用**纯文本投影**，别把标签里的 `$` 当公式。 */
export function hasMath(text: string): boolean {
  return mathSegments(plainOf(text)).some((s) => s.kind === 'math');
}

/** 把一段公式插进**模型形文字**：`$tex$` 落在 `at` 这个偏移处（越界夹回来）。
 *
 *  ⚠️ 前后**不自动加空格** —— 替用户改正文不是我们该做的事（他插的是公式，不是排版）。
 *  ⚠️ `at` 是**模型形**的偏移（它直接切 `text` 那个串）；要接在末尾就给 `text.length`。 */
export function insertFormulaAt(text: string, at: number, tex: string): string {
  const t = tex.trim();
  if (!t) return text;
  const i = Math.max(0, Math.min(text.length, Math.round(at)));
  return `${text.slice(0, i)}$${t}$${text.slice(i)}`;
}
