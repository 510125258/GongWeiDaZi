/** 画布模型 → **.xlsx 计划**（给随包 office-service 的 `canvas-xlsx` 落成工作簿）。
 *
 *  ## 为什么表格要另写一份「网格」
 *
 *  iCook 是**纸上的文档**，但它里面的**表格**导到 Excel 是刚需（用户口径 2026-10-09：
 *  「导出 Word 后面添加导出 Excel」）—— 所以这一份留着：一张表一个工作表。
 *  但表格不是「二维文本」：有合并（`rowspan`/`colspan`），而字面拆出来的二维数组**会把合并拆散** ——
 *  表头横跨两列、左边一列竖跨三行，落到 Excel 里就成了错位的格子。
 *  所以这里先把 HTML 摊成**网格**：被合并盖住的那些格子写 `null`（Excel 那头据此跳过），
 *  锚点那一格带上 `cs`/`rs`。
 *
 *  ## 落点（用户口径 2026-10-09：「单元格合并不能丢，页面上所有内容都不能丢」）
 *
 *  · **一张表 = 一个工作表**（顺序即阅读顺序；名字 `表1`…，Excel 的名字有长度与字符限制）
 *  · **其余全部**进 `其它内容` 工作表，`页 | 内容` 两列、按**页序**排：
 *    每一页先是**页眉**、再是这一页的元素（按位置）、最后**页脚** —— 与纸面上的阅读顺序一致
 *  · 🔴 **一件都不许静默丢**：每一种元素都得有话说（线条/形状/格线/涂卡区/装订栏/水印/页码
 *    这些「不是文字」的也各写一句），**页眉页脚与页面底图也要进来** —— 它们不是元素
 *    （住在 `setup` 里），最容易整类漏掉，而漏了在画布与导出件两边都不报错 ⇒ 用户只能自己发现
 *  · 图片写成 `［图片］`（这一版不嵌入：字节要跟着计划走，而 Excel 的图不好定位）
 *  · **题目块要摊平**：块自己不是内容，它**肚子里那些**才是 —— 块里若是一张表，
 *    那张表也要有自己的工作表（不摊平的话整道题一起没了）
 */

import type {
  ICanvasDocModel,
  ICanvasEl,
  ICanvasGridEl,
  ICanvasTableEl,
  ICanvasTableLine,
  ICanvasTextEl,
} from './i-canvas-model';
// 表格的格子与合并在模型里：`colsOf`/`gridOf`（一格是什么）/`csOf`/`rsOf`（跨几列几行）
// 框线/斜线走**画布同一条判据**（`cellSideLinesOf` 肚子里就是 `edgeLineOf`）——
// 各写一套的症状是「屏幕上有线、Excel 里没有」，而两边都不报错。
import {
  cellSideLinesOf,
  colWidthsOf,
  colWidthsOfRow,
  cellFreeOf,
  colsOf,
  csOf,
  diagInkOf,
  diagOf,
  lineOf,
  perRowWidthsOf,
  rsOf,
  rowsOf,
  tableBoxes,
  type ICanvasTableSide,
} from './i-canvas-table';
import { setupOfPage } from './i-canvas-doc';
import { hfPageBoxes } from './i-canvas-hf';
import { pageNumText } from './i-canvas-html';
import { mathSegments, textLinesOf } from './ocr-html';
// 纯文本投影（文字件的 `text` 是富文本，进单元格前要把标签清掉）
import { plainOf } from './i-canvas-rich';
// 形状目录（内容清单里那一格写的是形状的**中文名**，见 `case 'shape'`）
import { shapeDefOf } from './i-canvas-shape';
import temml from 'temml';

/** 网格里的一格。`null` = 被左上角那一格的合并盖住（Excel 那头跳过不写） */
export interface ICanvasXlsxCell {
  t: string;
  /** colspan / rowspan（>1 时才带上） */
  cs?: number;
  rs?: number;
  /** 表头行（第一行）—— Excel 那头加粗 */
  head?: boolean;
  /** 逐格对齐（用户口径 2026-10-10「单元格要支持独立编辑水平和垂直对齐方式」）：
   *  横向 `ha`（`center`/`right`）/ 纵向 `va`（`center`/`bottom`）——
   *  🔴 **缺省（左 / 顶）不带上**：老计划逐字不变，Excel 那头见不到这个键就落到同一套缺省。 */
  ha?: 'center' | 'right';
  va?: 'center' | 'bottom';
  /** 底纹（`#rrggbb`）⇒ Excel 那头落 `PatternFill`（用户口径 2026-10-11「底纹/单元格背景色」）。 */
  fill?: string;
  /** **这一格四条边各自画什么**（用户口径 2026-10-11「框线回来」）。
   *  ⚠️ 与 DOCX 那条出口**不是一回事**：那边 `border` 是**逐格覆盖**（只在盖过表级时才带，
   *  没写的边由 `w:tblBorders` 兜）—— Excel 的格子里**没有「表级边框」这个容器**，
   *  每一格的四条边都得自己带全，所以这里是**生效的那四条**。
   *  ⚠️ `null` = **这条边明说不画**；四条边**都给**（缺一条就说不清「那一格那条边」）。
   *  ⚠️ **只在「这张表在画布上真的有线」时才带**（见 `xlsxGridOfTable` 头注）——
   *  键整个不在 ⇒ Excel 那头落它自己那套缺省细灰线（老计划逐字节不变）。 */
  border?: Partial<Record<ICanvasTableSide, ICanvasXlsxLine | null>>;
  /** 斜线表头 ⇒ Excel 的单元格斜线（`diagonalDown` / `diagonalUp`），
   *  与 DOCX 那边 `w:tl2br`/`w:tr2bl` 同一份模型口径。 */
  diag?: 'tlbr' | 'trbl' | 'both';
  /** 斜线那一笔用什么色 —— 与画布同一份判据（`diagInkOf`：这一格上边那条线，没有才轮到左边）。
   *  斜线不该自己发明一个颜色。没给 ⇒ Excel 那头落到与画布/Word 同一份缺省墨色。 */
  diagColor?: string;
}

/** 计划里一条线（边框 / 斜线那一笔）—— 与 DOCX 那条出口**同一套词**
 *  （`i-canvas-docx.ts` 的 `ICanvasDocxLine`：`style` / `width` / `color`），
 *  两份 python 也照抄同一套缺省。 */
interface ICanvasXlsxLine {
  style: string;
  width: number;
  color: string;
}

/** 四条边的次序 —— 逐边那几处判据共用这一份。 */
const TABLE_SIDES: readonly ICanvasTableSide[] = ['top', 'right', 'bottom', 'left'];

/** **一条线 → 计划里那份**；**不画线 ⇒ `undefined`**（`lineOf` 一处归一化：`none` / 粗细 0 都收口）。 */
const xlsxLineOf = (l?: ICanvasTableLine): ICanvasXlsxLine | undefined => {
  const one = lineOf(l);
  return one ? { style: one.style, width: one.weight, color: one.color } : undefined;
};

export interface ICanvasXlsxSheet {
  name: string;
  rows: (ICanvasXlsxCell | null)[][];
  /** 列宽（字符数，与列一一对应）—— 源头是**元素在画布上的宽度**按列均分 */
  widths?: number[];
}

export interface ICanvasXlsxPlan {
  sheets: ICanvasXlsxSheet[];
}

/** **一张结构化表格 → Excel 网格**（`null` = 被合并盖住 ⇒ Excel 那头跳过不写；锚点带 `cs`/`rs`）。
 *
 *  ⚠️ 从前这里是**解析 `el.html`**（`tableGridOf`）—— 模型换了形状（用户口径 2026-10-10
 *  「表格取代容器」）之后格子与合并**就在模型里**，那份 HTML 解析器连同它的 `rowspan` 补位
 *  一整套规则都删了：现在「哪一格被盖住」是模型写死的 `null`，不用再推。
 *  ⚠️ **一格里可以有好几件**（每格＝一个小容器）⇒ 只取**文字件**、按件序用 `\n` 接起来；
 *  换行两种都认（**字面 `\n`** 与真换行，规则见 `textLinesOf`）—— Excel 单元格里拼成**真换行**，
 *  配合 openpyxl 的 `wrap_text` 与行高估算，用户看到的是两行而不是 `\n`。
 *
 *  ## 框线 / 底纹 / 斜线（用户口径 2026-10-11）
 *
 *  Excel 这一面本来就是**网格**，所以它一直都在画线 —— 画的是**它自己那套**（一格一条细灰线），
 *  与画布上有没有框线无关。这一轮把它接到模型上，规矩是：
 *
 *  · **整张表在画布上一条线都不画**（存量 `.ick`、或面板上选了「无」）⇒ 这一份计划里
 *    **一个 `border` 键都不带**，Excel 那头落它原来那套缺省细灰线 —— **老计划逐字节不变**
 *    （表在 Excel 里没有线是看不出来的，那是 Excel 出口与屏幕**有意**的一处不同）。
 *  · **只要有一条边有线**（哪怕只有一格的一条边）⇒ 逐格**逐边**以模型为准，没线的那几条边
 *    明说 `null`（不画）—— 从这一刻起，Excel 里看到的就是画布上那张表。
 *  ⚠️ 判据是「**画出来的**有没有线」（走 `cellSideLinesOf`），不是「模型里写没写」：
 *    `border: {style:'none'}` 铺满整张表也算一条线都没有（「明说不画」不产生线）。
 *  ⚠️ **底纹与斜线各自独立**：只设了底纹（一条线都没有）的表，照样落那套缺省灰线。 */
export function xlsxGridOfTable(el: ICanvasTableEl): {
  rows: (ICanvasXlsxCell | null)[][];
  cols: number;
  /** **工作表列空间**里每一列多宽（px）—— 规整的表就是 `colWidthsOf`，逐行的表是并集网格那一份。
   *  调用方（`sheetsOf`）拿它换算 Excel 的字符列宽，从而**与画布同一条尺子**。 */
  widthsPx: number[];
} {
  const cols = colsOf(el);
  // 🔴 **逐行各一套列宽的表要摊成「并集网格」**（用户口径 2026-10-11「只改选中的那一格，
  //    其它的被拉伸或被挤压」）：工作表是一张**整表一套列**的网格，而这一行与那一行的列边界
  //    不在一个位置 ⇒ 取**所有行边界的并集**当工作表列；每一行自己的格子在并集里各占一段，
  //    `cs`（Excel 的合并宽度）就是那一段的长度。**并集是构造出来的，所以一格不差。**
  //    ⚠️ 规整的表（绝大多数、也是全部存量文件）⇒ 下面每一个分支都走原来那条路，逐字节不变。
  const perRow = perRowWidthsOf(el);
  let union: number[] | null = null;
  let colAt: number[] | null = null; // 每一行每一列的**起点**在并集里的下标（长度 = (cols+1) × 行数）
  if (perRow) {
    const marks = new Set<number>();
    const cums: number[][] = [];
    for (let r = 0; r < rowsOf(el); r += 1) {
      const w = colWidthsOfRow(el, r);
      const acc = [0];
      for (const v of w) acc.push(acc[acc.length - 1] + v);
      cums.push(acc);
      for (const v of acc) marks.add(v);
    }
    union = [...marks].sort((a, b) => a - b);
    const at = new Map(union.map((v, i) => [v, i]));
    colAt = [];
    for (const acc of cums) for (const v of acc) colAt.push(at.get(v) as number);
  }
  const idx = (r: number, c: number) => (colAt as number[])[r * (cols + 1) + Math.min(c, cols)];
  const outCols = union ? union.length - 1 : cols;
  const widthsPx = union
    ? union.slice(0, -1).map((v, i) => union![i + 1] - v)
    : colWidthsOf(el);
  // 锚点格（未被合并盖住的那些）—— 逐格那点判据（框线/斜线取色）要的就是这个 box
  const boxes = tableBoxes(el);
  const sides = boxes.map((row) => row.map((box) => cellSideLinesOf(el, box)));
  const painted = sides.some((row) => row.some((s) => TABLE_SIDES.some((k) => s[k])));
  const rows = boxes.map((row, r) => {
    // 先铺一排 `null`（被合并盖住的位置 ⇒ Excel 那头跳过不写），再按锚点格填进去
    const line: (ICanvasXlsxCell | null)[] = new Array(outCols).fill(null);
    row.forEach((box, i) => {
      const cell = box.cell;
      const raw = cell.children
        .filter((k): k is ICanvasTextEl => k.kind === 'text')
        .map((k) => k.text)
        .join('\n');
      const t = textLinesOf(raw).map(textToPlain).join('\n').trim();
      // 逐格对齐：与 DOCX 那条出口**同一套映射**（`center`→中、`end`→右/底、
      // `'stretch'` 与 `'start'` 都是缺省 ⇒ 不带这个键）
      // 🔴 **「自由」格里两颗都不带**（与 DOCX 的 `w:jc` 同一条口径，见 `cellFreeOf`）：
      //    自由档的件按自己的坐标摆，Excel 里再写一个居中/靠下就是**导出件与画布不是同一个版面**
      //    —— 而面板上那两颗已经灰了。两处各写一套的症状正是这一轮要治的。
      const free = cellFreeOf(el, cell);
      const a = free ? undefined : cell.align;
      const v = free ? undefined : cell.valign;
      const diag = diagOf(cell);
      // 斜线那一笔的颜色**只在真有斜线时才去解** —— 而且**调的是那个函数本身**
      // （`diagInkOf`，不是在这里再写一遍 `top ?? left`）：两处各写一份的话，
      // 屏幕上一条墨线、Excel 里换成另一格色，而两边都不报错。
      const ink = diag ? diagInkOf(el, box) : undefined;
      // 🔴 落点与 `cs` 都改成**并集空间**的：逐行的表里，本行第 0 格在并集里可能横跨好几列
      //    （别的行在这中间还有边界）—— 漏了这一步的症状是**内容叠在隔壁列上**、且不报错。
      const at = union ? idx(r, box.c) : box.c;
      const csU = union ? idx(r, box.c + csOf(cell)) - idx(r, box.c) : csOf(cell);
      line[at] = {
        t,
        ...(csU > 1 ? { cs: csU } : {}),
        ...(rsOf(cell) > 1 ? { rs: rsOf(cell) } : {}),
        ...(r === 0 ? { head: true } : {}),
        ...(a === 'center' ? { ha: 'center' as const } : a === 'end' ? { ha: 'right' as const } : {}),
        ...(v === 'center' ? { va: 'center' as const } : v === 'end' ? { va: 'bottom' as const } : {}),
        ...(cell.fill ? { fill: cell.fill } : {}),
        ...(painted
          ? {
              border: Object.fromEntries(
                TABLE_SIDES.map((k) => [k, xlsxLineOf(sides[r][i][k]) ?? null]),
              ) as ICanvasXlsxCell['border'],
            }
          : {}),
        ...(diag ? { diag, ...(ink ? { diagColor: ink } : {}) } : {}),
      };
    });
    return line;
  });
  return { rows, cols: outCols, widthsPx };
}

/* ------------------------- 公式 → 纯文本 -------------------------
 *
 * 🔴 Excel 的单元格**只装字符串**：落不了 OMML（Word 那条路）、也落不了 MathML（网页那条路）。
 *
 * **统一处理**（用户口径 2026-10-09：「不能使用匹配来处理，而是要使用统一处理方式，
 * 有开源的库直接使用最好」）：画布上那个公式本来就是 **temml** 排的（`ocr-html.ts` 的 `mathHtml`），
 * 这里**用同一个引擎取文字** ——
 *   ① `temml.__renderToMathMLTree` 把 LaTeX 排成 **MathML 树**：**符号在这一步就换成了真字符**
 *      （`\times` → ×、`\pi` → π、`\angle` → ∠、`{{2}}` 这种套组它也照样认）；
 *   ② 再按 **MathML 的标签**走一遍取字（`msup` → 上标、`mfrac` → `a/b`、`msqrt` → `√(…)`…）。
 *
 * 🔴 **一手都不自己拆 LaTeX**：原先这里有一张我手抄的「命令 → 符号」表，
 * 漏一条就少一个字 —— 真机那句 `≥ $ 10m^{{2}} $` 就是它的漏网之鱼（双花括号不认，
 * 屏幕上成了 `10m2`）。现在**符号表归 temml**，这一层只剩「MathML 标签 → 怎么念」的结构规则。
 * ⚠️ 唯一保留的手写表是**上标/下标的 Unicode 写法** —— 那是**渲染选择**，不是 LaTeX 知识
 * （MathML 只说「这是上标」，说 ² 还是 ^2 是我们的事）。
 *
 * ⚠️ 分片（一句话里哪一段是公式）仍走 **`mathSegments`**：那是**切分**不是解析，
 * 画布与 Word 出口都用它，一处规则三处取用。
 */

/** 上标/下标的 Unicode 写法（映射不了就退回 `^(…)`，一个字都不吃）。 */
const SUP: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
  '+': '⁺', '-': '⁻', n: 'ⁿ', i: 'ⁱ',
};
const SUB: Record<string, string> = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉',
  '+': '₊', '-': '₋', n: 'ₙ', x: 'ₓ', a: 'ₐ', e: 'ₑ', i: 'ᵢ', o: 'ₒ', r: 'ᵣ', u: 'ᵤ', v: 'ᵥ',
};

/** MathML 树节点（temml 造的）。`type` 就是标签名（`msup` / `mfrac` / `mi` / `mo` / `mtext`…）；
 *  ⚠️ **叶子是 `TextNode`**（字在 `.text` 上，没有 `type`）—— 忘了它整棵树都会取成空。 */
interface MmlNode {
  type?: string;
  text?: string;
  children?: unknown;
}

/** 直接孩子（temml 的 `children` 里会夹着数组，摊平到底）。 */
const mmlKids = (n: MmlNode): MmlNode[] =>
  Array.isArray(n.children) ? (n.children as unknown[]).flat(9).filter((x): x is MmlNode => !!x && typeof x === 'object') : [];

/** 上下标：**单字符直接贴上**（`m^{2}` → `m²`、`30^{\circ}` → `30∘`）、
 *  整组都能映射就用 Unicode（`x_{1}` → `x₁`）、否则 `^(…)`（一个字都不吃）。 */
function scriptOf(raw: string, table: Record<string, string>, mark: string): string {
  const t = raw.trim();
  const chars = [...t];
  if (chars.length === 1) {
    if (t in table) return table[t];
    /* 单个**符号**（`∘` `°` `†`…）贴上就完事；单个**字母数字**不行 —— `a^{k}` 写成 `ak`
       会被读成「a 乘 k」，所以那种留着 `^(k)`。 */
    return /[0-9A-Za-z]/.test(t) ? `${mark}(${t})` : t;
  }
  if (t && chars.every((c) => c in table)) return chars.map((c) => table[c]).join('');
  return `${mark}(${t})`;
}

/** MathML 树 → 一行文字。**按标签取字**；认不出的标签就把它肚子里的字接着取（绝不丢字）。 */
function mmlText(node: MmlNode): string {
  // 叶子：temml 的 `TextNode`（符号在这一步已经是真字符了：`\times` → ×、`\pi` → π）
  if (typeof node.text === 'string') return node.text;
  const type = node.type ?? '';
  const kids = mmlKids(node);
  switch (type) {
    // 叶子：字都在孩子里（temml 已经把 LaTeX 命令换成真字符了）
    case 'mi':
    case 'mn':
    case 'mo':
    case 'mtext':
    case 'ms':
      return kids.map(mmlText).join('');
    case 'msup':
      return `${mmlText(kids[0] ?? {})}${scriptOf(mmlText(kids[1] ?? {}), SUP, '^')}`;
    case 'msub':
      return `${mmlText(kids[0] ?? {})}${scriptOf(mmlText(kids[1] ?? {}), SUB, '_')}`;
    case 'msubsup':
      return `${mmlText(kids[0] ?? {})}${scriptOf(mmlText(kids[1] ?? {}), SUB, '_')}${scriptOf(mmlText(kids[2] ?? {}), SUP, '^')}`;
    case 'mfrac':
      return `${mmlText(kids[0] ?? {})}/${mmlText(kids[1] ?? {})}`;
    case 'msqrt':
      return `√(${kids.map(mmlText).join('')})`;
    case 'mroot':
      return `${mmlText(kids[1] ?? {})}√(${mmlText(kids[0] ?? {})})`;
    case 'mtable': // 行与行用 `; ` 隔开（一行一件，读起来像矩阵）
      return kids.map(mmlText).join('; ');
    case 'mtr':
      return kids.map(mmlText).join(' ');
    default: // mrow / math / mstyle / mover / munder / mtd / …：接着往下取
      return kids.map(mmlText).join('');
  }
}

/** 公式 → 一行纯文字。**画布怎么排，这里就怎么取**（同一个 temml）。 */
export function mathPlainOf(tex: string): string {
  const src = String(tex ?? '').trim();
  if (!src) return '';
  try {
    const tree = (temml as unknown as { __renderToMathMLTree: (t: string, o: unknown) => MmlNode }).__renderToMathMLTree(
      src,
      {},
    );
    const out = mmlText(tree).replace(/\s+/g, ' ').trim();
    if (out) return out;
  } catch {
    /* 排不出来（temml 不认的写法）→ 落到下面把源码摆出来 */
  }
  /* 与画布**同一条口径**：排不出来就把源码摆出来（那边也是 `<span class="math">源码</span>`），
     而不是悄悄把这一段吃掉 —— 「丢东西」比「看见源码」难查得多。 */
  return src;
}

/** 一行的纯文字：**把 `$…$` 里的公式翻成人能读的字**，其余原样。
 *
 *  🔴 先投到**纯文本投影**：文字件里的 `text` 现在是富文本，不清掉标签的话单元格里会出现
 *  `<b>` 这种字面量（Excel 那头本来就只取纯文本，行内格式不带）。 */
export function textToPlain(s: string): string {
  return mathSegments(plainOf(String(s ?? '')))
    .map((seg) => (seg.kind === 'math' ? mathPlainOf(seg.value) : seg.value))
    .join('');
}

/** 「格线」那一族变体的中文名（写进单元格里要认得出来是哪一种）。 */
const GRID_LABEL: Record<ICanvasGridEl['variant'], string> = {
  tian: '田字格',
  mi: '米字格',
  square: '方格',
  fourline: '四线三格',
  ruled: '横线',
  axis: '坐标格',
};

/** 富文本 → 一行纯文字（页眉页脚那一格是富文本，`ICanvasHFBox.html` 已经替好占位符）。 */
function plainTextOf(html: string): string {
  return String(html ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .trim();
}

/** 一件元素在「其它内容」那一行里写什么。
 *
 *  🔴 **每一种都要有话说**（用户口径：「页面上所有内容都不能丢」）：只有 `table` / `block`
 *  返回 `null` —— 前者进它自己的工作表、后者摊平成子件（见 `sheetsOf`）。
 *  线条、形状、格线、涂卡区这些「不是文字」的也各写一句摘要：**看不见的丢失最难查**，
 *  宁可多一行「［线条］」，也不要让用户以为画布上那件东西没导出去。 */
function textOf(el: ICanvasEl, pages: number): string | null {
  switch (el.kind) {
    // 占位件**故意什么都不写**：它本来就不该有输出（与画布、导出件一致）。
    // ⚠️ 别按「每一种都要有话说」那条给它补一行 ［占位］ —— 那是「怕你看不见丢失」的兜底，
    //    而这一件**没有丢**：它就是个空的。
    case 'spacer':
      return null;
    case 'text':
      return textToPlain(el.text);
    case 'formula':
      return mathPlainOf(el.tex);
    case 'choice':
      return el.items.map((it) => `${it.key}. ${textToPlain(it.text)}`).join('  ');
    case 'fill':
      return '＿＿＿';
    case 'image':
      return '［图片］';
    case 'table':
      return null; // 表进它自己的工作表
    case 'shape':
      // 名字走目录里那份中文（`cn`）—— 这一份出口是**内容清单**，本来就没排版，
      // 写英文变体名（`wedgeRectCallout`）对看表的人毫无用处。
      return el.text?.trim() ? el.text : `［图形：${shapeDefOf(el.variant).cn}］`;
    case 'rule':
      return '［线条］';
    case 'binding':
      return `［装订栏］${textToPlain(el.text)}`;
    case 'pagenum':
      // 页码在**渲染那一刻**才成形（模型里不存号）—— 这里按它所在那一页算出来，当文字带走
      return pageNumText(el.format, el.page, pages);
    case 'watermark':
      return `［水印］${textToPlain(el.text)}`;
    case 'grid':
      return `［格线：${GRID_LABEL[el.variant] ?? el.variant} ${el.cols}×${el.rows}］`;
    case 'bubbles':
      return el.variant === 'digits'
        ? `［涂卡区：考号 ${Math.max(1, Math.round(el.to ?? 9))} 位］`
        : `［涂卡区：第 ${el.from ?? 1}-${el.to ?? 20} 题，每题 ${el.count ?? 4} 个涂点］`;
  }
}

/** 工作表名字：Excel 不许 `[]:*?/\`、不超 31 字，且不许重名。 */
export function sheetNameOf(base: string, index: number): string {
  const clean = base.replace(/[[\]:*?/\\]/g, '').slice(0, 28);
  return `${clean || '表'}${index}`.slice(0, 31);
}

/**
 * 模型 → 计划。**整份模型**（跨页按顺序，与 DOCX 那头「只导当前页」不同 ——
 * 一份工作簿本来就能装很多表，没道理只导眼前那一页）。
 */
export function sheetsOf(model: ICanvasDocModel, title?: string): ICanvasXlsxPlan {
  /* **先在纸上摊平**：表**自己**进它那张工作表，但**格子里的表**要提到纸面上来
     （表的坐标 + 那一格内容区的偏移 + 格里的相对坐标 = 它在纸上的坐标）。
     ⚠️ 不提上来的话**它整张没有**：`xlsxGridOfTable` 只认页面上那一层的表
     （与从前「容器没摊平，整块一起没」是同一个坑）。
     ⚠️ **文字件不摊**（见下面那条 `filter`）：它已经在表的网格里了。 */
  const flatten = (els: readonly ICanvasEl[]): ICanvasEl[] =>
    els.flatMap((e) => {
      if (e.kind !== 'table') return [e];
      const inner = tableBoxes(e).flatMap((row) =>
        row.flatMap((box) =>
          flatten(
            box.cell.children
              // 🔴 **文字件不摊平**：它已经在上面那张表的网格里（`xlsxGridOfTable` 铺的就是它）——
              //    再摊一份就是**同一句话在工作表里占两行**（表里一格 + 纸面上横跨整幅一行）。
              //    摊平这条路是给表格**装不下**的那几样留的：图 / 答案框 / **更里面那张表**。
              .filter((c) => c.kind !== 'text')
              .map((c) => ({ ...c, page: e.page, x: e.x + box.x + c.x, y: e.y + box.y + c.y } as ICanvasEl)),
          ),
        ),
      );
      return [e, ...inner];
    });
  const flat: ICanvasEl[] = flatten(model.elements);
  const byPos = (a: ICanvasEl, b: ICanvasEl) => a.page - b.page || a.y - b.y || a.x - b.x;
  const pages = Math.max(1, model.pages);
  const sheets: ICanvasXlsxSheet[] = [];

  /* 🔴 **一页一张工作表**（用户口径 2026-10-09：「导出 Excel 要一页一张工作表，
     一页的内容要放一起按顺序放」）—— 页内按**纸面上的阅读顺序**（先 `y` 后 `x`）往下摆：
     表格就地把它的**合并网格**铺在当前行上（合并一格不丢），其余内容各占**横跨整幅的一行**。 */
  for (let p = 0; p < pages; p += 1) {
    const els = flat.filter((e) => e.page === p).sort(byPos);
    // 这一页铺几列：本页所有表里**最宽**的那张（没有表就一列，文字横跨整幅）
    const grids = els
      .filter((e) => e.kind === 'table')
      .map((e) => ({ el: e as ICanvasTableEl, ...xlsxGridOfTable(e as ICanvasTableEl) }))
      .filter((g) => g.rows.length > 0 && g.cols > 0);
    const cols = Math.max(1, ...grids.map((g) => g.cols));
    const rows: (ICanvasXlsxCell | null)[][] = [];

    /** 非表格的内容 → **横跨整幅的一行**（像纸面上那样占满一行）。
     *  ⚠️ 多行的（字面 `\n` 也算）留在一个格里，靠 Excel 的 `wrap_text` 断行。 */
    const pushWide = (text: string) => {
      const t = textLinesOf(text).map(textToPlain).join('\n').trim();
      if (!t) return;
      rows.push(cols > 1 ? [{ t, cs: cols }, ...Array<null>(cols - 1).fill(null)] : [{ t }]);
    };

    // 页眉 / 页面底图 / 这一页的元素（按位置）/ 页脚 —— 与纸面上的顺序一致
    const { header, footer } = hfPageBoxes(model, p, title);
    for (const b of header) pushWide(`［页眉］${plainTextOf(b.html)}`);
    if (setupOfPage(model, p).background?.src) pushWide('［页面底图］');
    for (const el of els) {
      if (el.kind === 'table') {
        const g = grids.find((x) => x.el === el);
        if (!g) continue;
        for (const row of g.rows) rows.push([...row, ...Array<null>(Math.max(0, cols - row.length)).fill(null)]);
        continue;
      }
      const t = textOf(el, pages);
      if (t) pushWide(t);
    }
    for (const b of footer) pushWide(`［页脚］${plainTextOf(b.html)}`);

    // 列宽：取**本页最宽那张表**在画布上的**逐列**宽（`widthsPx` —— 规整的表就是 `colWidthsOf`，
    // 与画布、与 DOCX 同一条；逐行的表是并集网格那一份，同样是 px，所以两档同一条尺），
    // 换算成 Excel 的「字符数」列宽（1 字符 ≈ 8px，就是从前的 `/8` 那把尺）。
    // 没设 `colW` 的表照样是均分（`colWidthsOf` 的缺省），所以老表出来的数**与从前一样**。
    // ⚠️ 那张表的列数比本页列数少（页里还有别的表）时，多出来的列沿用最后一个数。
    // ⚠️ **行高在这条出口不落地**（`rowH` 白设？不 —— 画布/HTML/PDF/PNG/DOCX 都认它）：
    //    Excel 那一头没有「行高占比」的落点，openpyxl 靠 `wrap_text` 自己估行高。
    const widest = grids.reduce<{ el: ICanvasTableEl; w: number; cols: number; widthsPx: number[] } | null>(
      (best, g) => (!best || g.el.w > best.w ? { el: g.el, w: g.el.w, cols: g.cols, widthsPx: g.widthsPx } : best),
      null,
    );
    const colPx = widest ? widest.widthsPx : null;
    const widths = Array.from({ length: cols }, (_, i) =>
      colPx ? Math.max(6, Math.round(colPx[Math.min(i, colPx.length - 1)] / 8)) : 80,
    );
    sheets.push({
      name: `第${p + 1}页`,
      rows,
      widths,
    });
  }

  return { sheets };
}
