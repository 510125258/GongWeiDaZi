/** 画布模型 → **DOCX 导出计划**（一份纯 JSON，交给随包 office-service 的 `canvas-docx` op）。
 *
 *  ## 为什么中间要有一份计划
 *
 *  Python 那头只管「把计划拼成 OOXML」，**不懂我们的模型**；这头只管「把模型翻译成计划」，
 *  **不懂 OOXML**（`w:framePr` 那些字面量只在 `canvas_docx.py` 里）。
 *  两边各管一段，改任一边都不用碰另一边 —— 老族那条链就是这个形状（`doc-docx.ts` 出计划、
 *  `doc_docx.py` 落盘）。
 *
 *  ## 单位
 *
 *  **纸与边距走毫米**（`paperSizeMm` 给的就是毫米 —— 毫米是真相，见 `i-canvas-geometry.ts`）；
 *  **元素坐标走像素 @96dpi**（与画布、与识别那条链同一套）。换算各自只在 Python 那一头做一次。
 *
 *  ## 表格**整件进计划**（用户口径 2026-10-11「框线回来 + 导出成真 Word 表」）
 *
 *  从前（2026-10-10 那一版）表格在 {@link flatten} 里被摊成纸面上的绝对定位散件、**自己不进计划**
 *  —— 那是「网格在渲染里不存在」那个口径的产物。这一轮把表格**整件**交给 python 落成一张真的
 *  `<w:tbl>`：框线/底纹/合并在 Word 里都是原生表格的东西（能选中、能加行、能改），
 *  而「格里的件」是**格内的块级内容**（`docxGridOf` 逐格给一串计划件）。
 *  摊平那一支（`flatCellKidsOf`）仍然留给**渲染**与**把件拿出格子**用，与这里不再共用 —— 这两件事
 *  本来也不是一回事：渲染要的是「绝对定位到纸面」，Word 要的是「格子里的一块内容」。
 */

import { paperSizeMm } from './i-canvas-geometry';
import {
  cellBorderOverrideOf,
  cellContentOffset,
  cellSideLinesOf,
  colWidthsOf,
  colWidthsOfRow,
  colsOf,
  cellFreeOf,
  diagInkOf,
  diagOf,
  lineOf,
  padSidesOf,
  perRowWidthsOf,
  rowHeightsOf,
  tableBoxes,
  type ICanvasTableCellBox,
  type ICanvasTableSide,
} from './i-canvas-table';
import { byZ } from './i-canvas-html';
import { geometryOfPage, setupOfPage } from './i-canvas-doc';
import { hfFontDocx, hfPageBoxes, hfRunsOf } from './i-canvas-hf';
// 文字元素进 Word 的那一路：行内格式与行内公式都拆成 runs（公式段是 `{ math }`）
import { docxRunsOf, plainOf } from './i-canvas-rich';
// 形状那一份目录 / 调节值 / 预置名（「一份数字、两处用」，见 `lib/i-canvas-shape.ts` 文件头）
import { shapeAdjOf, shapeArrowsOf, shapeArrowSizeOf, shapeLineStyleOf, shapePlanBoxOf, shapePresetOf } from './i-canvas-shape';
// 文字件的**纵向余量**要用「内容实际要多高」（画布那一套估算，与 `reflow` 同一支）
import { hugHeightOf } from './i-canvas-text-flow';
import {
  type ICanvasDocModel,
  type ICanvasEl,
  type ICanvasTableEl,
  type ICanvasTableLine,
  type ICanvasTextEl,
} from './i-canvas-model';

/** 纸与边距（毫米） */
export interface ICanvasDocxPaper {
  wMm: number;
  hMm: number;
  marginMm: { top: number; right: number; bottom: number; left: number };
}

/** 计划里的一条元素：坐标是**像素 @96dpi**，纸是**毫米** */
export type ICanvasDocxEl = Record<string, unknown> & { kind: string; x: number; y: number; w: number; h: number };

/** 元素在计划里可能带着**画布坐标之外**的东西（页码要页号、水印要角度），
 *  但坐标那一套三个出口是同一条：px @96dpi。 */

export interface ICanvasDocxPlan {
  paper: ICanvasDocxPaper;
  elements: ICanvasDocxEl[];
}

/** **整份**（≥2 页）的计划：每页一项，**各带自己的纸型**。
 *  ⚠️ 与 `ICanvasDocxPlan` 是两种形状、**互斥**：单页那份**不许**包一层 `pages`
 *     （老形状的字节闸压在上面，见 `planAllOf`）。 */
export interface ICanvasDocxPages {
  pages: ICanvasDocxPlan[];
}

/** 像素 @96dpi → 毫米 */
const pxToMm = (px: number) => (px / 96) * 25.4;

/* ------------------------------- 表格进计划 ------------------------------- */

/** 计划里的一条**线**。
 *  🔴 **字段名要换**：模型那边叫 `weight`，python 的 `_line_bdr` 读的是 **`width`** ——
 *  不换的话用户设的 3px 粗细在导出件里落到缺省 1px，而两边都不报错。 */
interface ICanvasDocxLine {
  style: string;
  width: number;
  color: string;
}

/** 一条线 → 计划里那份；**不画线 ⇒ `undefined`**（`lineOf` 一处归一化：`none` / 粗细 0 都收口）。 */
function docxLineOf(l?: ICanvasTableLine): ICanvasDocxLine | undefined {
  const one = lineOf(l);
  return one ? { style: one.style, width: one.weight, color: one.color } : undefined;
}

/** 计划里**一格**。`null`（在 `docxGridOf` 的返回里）= 被左上角那一格的合并盖住
 *  —— python 那边照这个补 `w:vMerge` 续格，**少写一个整行的列就串位**。 */
interface ICanvasDocxCell {
  /** 跨列 / 跨行（>1 才带上）。 */
  cs?: number;
  rs?: number;
  /** **格里的件**（顺序即件在画布上的行序）。坐标是**格内**的 —— python 那边一概不定位，
   *  按顺序落成格内的块级内容（一段一段的 `w:p`、嵌套表落 `w:tbl`）。 */
  c?: ICanvasDocxEl[];
  /** 底纹（`#rrggbb`）⇒ `w:shd`。 */
  fill?: string;
  /** **逐格边框**（只在「与表级那条不一样」时才带 —— 见 `cellBorderOverrideOf`）⇒ `w:tcBorders`。
   *  ⚠️ **四条边都给**：`null` = 这一条边**明说不画**（`w:val="nil"`）—— 只给「有线的」那几条的话，
   *  这一格自己写死的 `none` 就当不上话，表级那条线会从缝里漏出来。 */
  border?: Partial<Record<ICanvasTableSide, ICanvasDocxLine | null>>;
  /** 斜线表头 ⇒ `w:tcBorders` 里的 `w:tl2br` / `w:tr2bl`（有它就一定要写 `w:tcBorders`）。 */
  diag?: 'tlbr' | 'trbl' | 'both';
  /** 斜线那一笔用**哪一格色** —— 与画布同一份判据（`diagHtml` 取 `edgeLineOf` 的上边/左边那条线）：
   *  斜线不该自己发明一个颜色。⚠️ 与逐格 `border` **不是一回事**：那条只在覆盖时才带，
   *  而这里恒是「这一格生效的那条线」的颜色。 */
  diagColor?: string;
  /** **逐边内边距**（px）⇒ `w:tcMar`（只在盖过表级那一份时才带）。 */
  pad?: { t: number; r: number; b: number; l: number };
  /** 纵向对齐（`center`/`bottom`）⇒ `w:tcPr/w:vAlign`；缺省（顶）不带。 */
  va?: 'center' | 'bottom';
}

/** **整张表 → 计划里的网格**（锚点格带 `cs`/`rs`，被盖住的位置是 `null`）。
 *
 *  ⚠️ 形状与 `xlsxGridOfTable`（`i-canvas-xlsx.ts`）是**同一族**的活：一份「二维网格 + 合并 +
 *  逐格属性」的投影。放在这个出口文件里（而不是 `i-canvas-table.ts`）是因为它要 `docxRunsOf`
 *  —— 工具那一层只懂模型、不懂「Word 要什么」，让它反过来依赖富文本那一条会成环。
 *  🔴 **格里的件走的正是 `elOf`**（与顶层件**同一个**翻译）—— 另写一份「格子版」的话，
 *  行内格式/公式/图片这几条路会立刻分家（症状是「格里的加粗没了」「格里是公式源码」，
 *  而两边都不报错）。它们进 Word 之后**不带绝对定位**（python 那边把 `w:framePr`/`w:tblpPr`
 *  整个摘掉）：格子里没有「绝对定位」这回事，留着要么被 Word 当成页面锚定、要么判文件坏。 */
function docxGridOf(el: ICanvasTableEl): (ICanvasDocxCell | null)[][] {
  const cols = colsOf(el);
  const tablePad = padSidesOf(el);
  return tableBoxes(el).map((row) => {
    const line: (ICanvasDocxCell | null)[] = new Array(cols).fill(null);
    for (const box of row) {
      const cell = box.cell;
      const pad = padSidesOf(el, cell);
      const padDiffers = pad.t !== tablePad.t || pad.r !== tablePad.r || pad.b !== tablePad.b || pad.l !== tablePad.l;
      const sides = cellSideLinesOf(el, box);
      const override = cellBorderOverrideOf(el, box, sides);
      // 🔴 「自由」格 ⇒ 不带 `va`（`w:vAlign`）：与 `jc` 同一条口径 —— 那一档的件按自己的 `y`
      //    摆，Word 再给它居中一次就是**导出件与画布不是同一个版面**（见 `cellFreeOf`）。
      const cellVa = cellFreeOf(el, cell) ? undefined : cell.valign;
      const va = cellVa === 'center' ? 'center' : cellVa === 'end' ? 'bottom' : undefined;
      const diag = diagOf(cell);
      // 斜线那一笔的颜色**只在真有斜线时才去解**（走的是画布同一条判据，见 `diagInkOf`）
      const diagInk = diag ? diagInkOf(el, box) : undefined;
      line[box.c] = {
        ...(box.cs > 1 ? { cs: box.cs } : {}),
        ...(box.rs > 1 ? { rs: box.rs } : {}),
        ...(cell.fill ? { fill: cell.fill } : {}),
        ...(override
          ? {
              border: Object.fromEntries(
                (['top', 'right', 'bottom', 'left'] as ICanvasTableSide[]).map((s) => [s, docxLineOf(override[s]) ?? null]),
              ) as ICanvasDocxCell['border'],
            }
          : {}),
        ...(diag ? { diag, ...(diagInk ? { diagColor: diagInk } : {}) } : {}),
        ...(padDiffers ? { pad } : {}),
        ...(va ? { va } : {}),
        c: cellBlockListOf(el, box),
      };
    }
    return line;
  });
}

/** 一格里的件 → 计划里的块（顺序＝件序）。**翻不出来的件（`elOf` 给 `null`，比如没图的图片）
 *  静静地不进这一格** —— 与顶层件同一条：画出来是空的，导出件里也不该有它。
 *
 *  🔴 **格子的纵向对齐要变成坐标**（用户口径 2026-10-11「表格导出还是不正确」）：
 *  画布把格里的件**绝对定位**，并按这一格的 `valign` 整体挪一段（居中挪一半、靠底全挪下去，
 *  见 {@link cellContentOffset}）。计划里那对 `x`/`y` 的口径就是**画布画在哪儿** ——
 *  这一段不算进来的话，靠底那一格的整片内容在导出件里会**整体往上跑一截**
 *  （四张图各住一格时，表现为「图高低不齐、图下的字母标签串到别处」）。
 *  ⚠️ 缺省（顶）与没有富余 ⇒ `{0,0}`，坐标**一个字节都不动**（存量文件的计划逐字节不变）。 */
function cellBlockListOf(el: ICanvasTableEl, box: ICanvasTableCellBox): ICanvasDocxEl[] {
  const out: ICanvasDocxEl[] = [];
  const off = cellContentOffset(el, box);
  for (const k of box.cell.children) {
    const one = elOf(k, 0, true);
    if (!one) continue;
    /* 文字那一块：**这一格的 `align` 优先**，件自己写了的兜底 ——
     * 与画布同一套（`i-canvas-flow.ts` 的 `align = cell?.align ?? box.align ?? 'stretch'`：
     * 格子那一档是**缺省**，决定这一块横着落在格子的哪一边）。
     * ⚠️ **近似**：件自己的 `align` 在画布上是「字在自己那个框里怎么对齐」，而框宽由排版器定；
     * Word 这边只落一条 `w:jc`。绝大多数件是「宽＝整格」，两条路落出来一样。
     * 🔴 **「自由」格里那一档整片不认**（用户口径 2026-10-11 第八十二轮：「设置成自由后应该要
     *  禁用对齐方式，**不受对齐方式约束**」）—— **只掐格子那一档，件自己写的那一份照旧**：
     *  自由档说的是「件按自己的坐标摆」，不是「件里面的字不许有对齐」。两处各写一套的症状
     *  就是这一轮要治的：画布上灰了、导出的 Word 里还在居中（见 `cellFreeOf`）。 */
    const jc = cellJcOf(cellFreeOf(el, box.cell) ? undefined : box.cell.align) ?? cellJcOf(k.kind === 'text' ? k.align : undefined);
    const at = off.x || off.y ? { ...one, x: one.x + off.x, y: one.y + off.y } : one;
    out.push(at.kind === 'text' && jc ? { ...at, align: jc } : at);
  }
  return out;
}

/** 格子那一档的对齐 → Word 的 `jc`。`start`/`stretch`/`left` 都是缺省 ⇒ `undefined`（不写）。 */
function cellJcOf(a?: string): 'center' | 'right' | undefined {
  return a === 'center' ? 'center' : a === 'end' || a === 'right' ? 'right' : undefined;
}

/** **一张表 → 计划里那一条**（整件进计划，见文件头）。
 *
 *  ⚠️ `border` / `pad` **恒在**（哪怕这张表压根没设过线）：「计划里**没有** `border` 这个键」
 *  在 python 那边是**老客户端**的意思（整表落缺省线），而新客户端**无**边框要的是**一条线都没有**
 *  —— 不显式发一个 `{}` 的话，用户把边框设成「无」，导出件里反而长回一圈线，两边都不报错。
 *  逐格那一份同理（`docxGridOf` 里只在真的与表级不同时才给）。
 *  ⚠️ `rowHpx` 给的是**当前算出来的行高**（`rowHeightsOf`）：Word 那边落
 *  `<w:trHeight w:hRule="atLeast"/>`，与画布「行高跟着内容长」同一个脾气。 */
function tableItemOf(el: ICanvasTableEl, base: { x: number; y: number; w: number; h: number }, inCell = false): ICanvasDocxEl {
  const outer = docxLineOf(el.border?.outer);
  const inner = docxLineOf(el.border?.inner);
  // 🔴 **逐行各一套列宽**（用户口径 2026-10-11「只改选中的那一格，其它的被拉伸或被挤压」）：
  //    画布上每一行的列边界可以不一样，而 `w:tblGrid` 只有一套 ⇒ 发一串**逐行的像素宽**，
  //    python 那边取**所有行边界的并集**当网格、每格用 `w:gridSpan` 跨过去。
  //    ⚠️ **规整的表（绝大多数、也是全部存量文件）不发这个键** ⇒ 出口逐字节不变。
  const perRow = perRowWidthsOf(el);
  const colWpxByRow = perRow ? perRow.map((_, r) => colWidthsOfRow(el, r)) : null;
  return {
    ...base,
    kind: 'table',
    cols: colsOf(el),
    grid: docxGridOf(el),
    colWpx: colWidthsOf(el),
    ...(colWpxByRow ? { colWpxByRow } : {}),
    rowHpx: rowHeightsOf(el),
    border: { ...(outer ? { outer } : {}), ...(inner ? { inner } : {}) },
    pad: padSidesOf(el),
    ...(el.headRows ? { headRows: Math.max(1, Math.round(el.headRows)) } : {}),
    /* 🔴 **转过才带 `angle`**（用户口径 2026-10-13 第一百零九轮「实施表格旋转」＋
       「导出 word 就保持一样的吗」⇒ 答案是**一样**）。与文字那一支同一个取舍：
       · **表自己那句 `w:tblpPr` 要摘掉**（`w:tblpPr` 只允许给最外层那张浮动表，
         而且它没有旋转位）—— 位置改由 python 那个 DrawingML 浮动框说了算；
       · **格里的表不带**（`inCell`）：`w:tc` 里没有可用的锚定方式（与格里的文字件同一条边界）。
       ⚠️ `0` / 没这个键 ⇒ 计划里**一个键都不多**，存量文件的计划逐字节不变。 */
    ...(el.angle && !inCell ? { angle: el.angle } : {}),
  };
}

/** 文字件在**框高里**的纵向余量（`w:framePr` 没有「内容纵向对齐」那一档 ⇒ 用挪坐标代替）。
 *
 *  `w:framePr` 的属性表只有 `w/h/x/y/hAnchor/vAnchor/wrap/xAlign/yAlign`，**没有**「内容在框高里
 *  居中/靠底」这一档（`w:vAlign` 只有表格的单元格认，而网格在 DOCX 里已经一笔都不画了）。
 *  所以这一族既有的手法：算出框里的富余（`el.h` − 内容实际要高），居中挪一半、靠底全挪下去。
 *
 *  🔴 **挪了 `y` 就必须同时把框高收成内容高（`hug`）** —— 这一条是 2026-10-11
 *  「文本组件导出不正确」那句逼出来的。挪完之后内容正好只占框**底下那 `need` 高**这一截
 *  ⇒ 框高写 `need`，框的下缘与挪之前**一模一样**（只有上缘落到内容顶上）。为什么必须收，
 *  见 `frameHOf`（页锚定的框挂出纸面会被整框拉回来）。
 *
 *  🔴 **这是近似**：量高用的是客户端那套估算（CJK 1em / 西文 0.5em ＋ 字距，见
 *  `i-canvas-text-flow` 的 `textHeightPx`），Word 真实折行会差几个像素 —— 只能做到「看起来
 *  是那个位置」，做不到逐像素。
 *  顶（缺省）/ `'stretch'` / 没有富余 / 量不出高 ⇒ **`{shift:0, hug:el.h}`**
 *  （`y` 与 `h` 一个字节都不动，老计划逐字节不变）。 */
function textValignOf(el: ICanvasTextEl): { shift: number; hug: number } {
  const h = Math.round(el.h);
  const v = el.valign;
  if (v !== 'center' && v !== 'end') return { shift: 0, hug: h };
  const need = hugHeightOf(el, el.w);
  if (need === null) return { shift: 0, hug: h };
  const slack = h - need;
  if (slack <= 0) return { shift: 0, hug: h };
  return { shift: v === 'center' ? Math.floor(slack / 2) : slack, hug: need };
}

/** 文字件的框高写进 `w:framePr/@w:h` 的那个数：**不许挂出纸面**。
 *
 *  🔴 这是一条**平台事实**（2026-10-11 实测两次，WPS）：`w:framePr` 是**页锚定**的，
 *  `w:y` 从纸顶算起、`w:h` 是框的高；**框底一旦越过纸底**，Word/WPS 就把**整个框往上拉**，
 *  拉的正是越出去那一截，框里的字跟着跑（真 WPS 出 PDF 量的，px @96dpi）：
 *
 *  | 场景 | `w:y` / `w:h` | 框底 | 越出 | 字落在 | 该落 |
 *  |---|---|---|---|---|---|
 *  | 靠底那个文字件（画布 `y=944 h=123 valign:end`） | 1046 / 123 | 1169 | 46.5 | 1003.8 | 1049.7 |
 *  | 顶对齐、框高 300 的文字件 | 1000 / 300 | 1300 | 177.5 | 826.8 | 1004.2 |
 *  | 同上，框高改 21 | 1000 / 21 | 1021 | — | **1004.1** ✓ | 1004.2 |
 *
 *  所以框高写 `min(hug, 纸高 − y)`（`Math.floor`，别贴着纸底那条线站）。**不越界 ⇒ `hug` 原样
 *  返回，一个字节都不动** —— 用户那份卷子里一件都不越界，所以这一半对它整体是空的。
 *  ⚠️ 图片/表格那两个族**同受这条钳制**（它们的框带的是真内容高，夹不进去），
 *  这一轮**没动**它们 —— 谁在纸底摆一个大件谁就会撞上，别当成新 bug 去查。 */
function frameHOf(hug: number, y: number, pageH: number): number {
  if (pageH <= 0) return hug;
  const room = Math.floor(pageH) - y;
  return room >= 1 && hug > room ? room : hug;
}

/** 一个文字块 → 计划里那一条。 */
function textBlockOf(el: ICanvasTextEl, text: string, box: { x: number; y: number; w: number; h: number }): ICanvasDocxEl {
  /* `runs` = **同一段文字拆成的段**：行内格式（粗/斜/下划线/删除线/颜色）与行内公式
     （`{ math: tex }` 段）都在里面。「哪一段是公式」这条规则仍然只有一处
     （`ocr-html.ts` 的 `mathSegments`）—— 导出件与画布必须用同一条。
     `text` 仍带着，给只想要纯文本的出口（**投到纯文本投影**，别把标签漏出去）。
     🔴 **绝不能再发 `segs`**：python 那边 `segs` **优先于** `runs`，两边都发的话
        行内格式会被**静默丢掉**（文档能开、不报错，只是加粗全没了）。 */
  return {
    ...box,
    kind: 'text',
    text: plainOf(text),
    tier: el.tier,
    align: el.align ?? 'left',
    runs: docxRunsOf(text),
    /* **行距 / 字距**（用户口径 2026-10-10「文字要支持行距/字距」）：只有填了才带 ——
       ⚠️ 不填时计划里**一个键都不多**（这一族有逐字节比对的单测）。Python 那头见到才写
       `w:spacing`（`w:line = round(lh × 240)` 是「倍数 × 240」那条老规矩）。 */
    ...(el.lh ? { lh: el.lh } : {}),
    ...(el.ls ? { ls: el.ls } : {}),
    /* **竖排**（用户口径 2026-10-13 第一百一十五轮追问：「要，Word 里也真竖」）：
       python 那头见到这一位就走**浮动文本框 ＋ `wps:bodyPr@vert="eaVert"`**
       （`canvas_docx.py` 的 `_box_text_box`）—— **不是**段落那句 `w:textDirection`：
       真机实测那句话**只有真 Word 认、WPS 一个字都不认**，而 `.docx` 在这台机器上的裁判是 WPS。
       ⚠️ **不填 ⇒ 计划里一个键都不多**（这一族有逐字节比对的单测）。
       ⚠️ **格里的件是例外**（与 `angle` 那条边界同一个形状）：`w:tc` 里没有可靠的浮框锚定
       ⇒ 格里退回段落那句 `w:textDirection`，代价是**格里的竖排在 WPS 里不竖**（Word 认）。 */
    ...(el.verticalText ? { vertical: true } : {}),
    /* **字体 / 自由字号**（第一百二十二轮：右栏「文本编辑态设置」缺的那两件）：
       字体**只带 Word 那边的名字**（`hfFontDocx`：模型里存的是键），字号带 px。
       ⚠️ 两条都**不填时计划里一个键都不多**（这一族有逐字节比对的单测）。
       ⚠️ 字号与 `tier` **两个都带**是有意的：python 那边 `size` 优先、`tier` 兜底 ——
       与画布、量字那一层（`textSizeOf`）**同一条口径**，别在某一边只发一个。 */
    ...(el.font && hfFontDocx(el.font) ? { font: hfFontDocx(el.font) } : {}),
    ...(el.size ? { size: el.size } : {}),
    /* **段间距 / 左缩进 / 首行缩进 / 悬挂缩进**（第一百二十二轮，用户口径「每个换行＝一段」）：
       python 那头见到任一位就走**多段落**那条路（`_box_text_box` 的浮框里一段一个 `w:p`）
       —— `w:framePr` 装不下「每段各自一个缩进」（一段只有一个 `w:pPr`），
       而**没有 framePr 的多个 `w:p` 会全叠在同一个位置上**（见 `_text_el` 的注）。
       ⚠️ **单位不同**（与模型 / 量字 / 渲染三处同一档）：`para` 是 **px**、
       `indentLeft` / `indent` / `hang` 是**字**（em）—— python 那边按字号换算成 twips。
       ⚠️ 都不填 ⇒ 计划里一个键都不多（这一族有逐字节比对的单测）。 */
    ...(el.para && el.para > 0 ? { para: el.para } : {}),
    ...(el.indentLeft && el.indentLeft > 0 ? { indentLeft: el.indentLeft } : {}),
    ...(el.indentRight && el.indentRight > 0 ? { indentRight: el.indentRight } : {}),
    ...(el.indent && el.indent > 0 ? { indent: el.indent } : {}),
    ...(el.hang && el.hang > 0 ? { hang: el.hang } : {}),
    ...(el.paraIndent && Object.keys(el.paraIndent).length ? { paraIndent: el.paraIndent } : {}),
    ...(el.tabSize && el.tabSize > 0 ? { tabSize: el.tabSize } : {}),
    ...(el.tabStops && el.tabStops.length ? { tabStops: el.tabStops } : {}),
    ...(el.tabLeader && el.tabLeader !== 'none' ? { tabLeader: el.tabLeader } : {}),
  };
}

/** 一条元素 → 计划里的若干条（摊不出来的走 `elOf` 的 `null` ⇒ 这条不出现）。
 *  ⚠️ 顺序就是它们在画布上从上到下的顺序（层级那一趟 `byZ` 之后仍然如此）。 */
function elsOf(el: ICanvasEl, pageH = 0): ICanvasDocxEl[] {
  const one = elOf(el, pageH);
  return one ? [one] : [];
}

/** 一条元素 → 计划里的一条。**只有它自己那几种字段**，不多带。
 *
 *  🔴 `pageH`（纸高 px，0 = 不夹）只给**文字件**用：页锚定的框挂出纸面会被 Word/WPS
 *  整框拉回来（见 `textValignOf` 与 `frameHOf`）。
 *
 *  🔴 `inCell`＝这一件住在**表格的某一格里**（只有 `cellBlockListOf` 传 `true`）。它今天只影响
 *  **一件事**：格子里的**文字件与表格不带 `angle`**（见 `case 'text'` 与 `tableItemOf` 里那两段）。
 *  ⚠️ **格里的图片照带**（inline drawing 的 `a:xfrm@rot` 在 `w:tc` 里本来就合法）。 */
function elOf(el: ICanvasEl, pageH = 0, inCell = false): ICanvasDocxEl | null {
  const base = { x: Math.round(el.x), y: Math.round(el.y), w: Math.round(el.w), h: Math.round(el.h) };
  switch (el.kind) {
    // 🔴 **占位件不进计划**（2026-10-16）：它什么都不画，进计划只会在 Word 里多一行空段落。
    //    别的件的位置照旧是算好的（它们是绝对定位）⇒ 那块地方自然空着 ✓。
    case 'spacer':
      return null;
    case 'text': {
      const va = textValignOf(el);
      const y = base.y + va.shift;
      // **垂直对齐**（中/底）靠把 `y` 往下挪、同时把框高收成内容高（见 `textValignOf`）；
      // 再把框夹进纸里（见 `frameHOf`）。两条都没动到 ⇒ `y`/`h` 就是 `base` 那两个数
      // （老件逐字节不变）
      const h = frameHOf(va.hug, y, pageH);
      return {
        ...textBlockOf(el, el.text, { ...base, ...(y !== base.y || h !== base.h ? { y, h } : {}) }),
        /* 🔴 **转过才带 `angle`**（用户口径 2026-10-13 第一百零八轮：「Word 也要真转」——
           不照搬上一轮「装不下就不转」那条口径）。`0` / 没这个键 ⇒ 计划里**一个键都不多**，
           存量文件的计划逐字节不变（这一族有逐字节比对的单测）。
           🔴 **格里的文字件不带**（`inCell`）：Word 那边转文字靠的是 **DrawingML 浮动文本框**
           （`w:framePr` 没有旋转这一位，见 `canvas_docx.py` 的 `_dml_rot_box`），而浮动框在
           `w:tc` 里**没有可用的锚定方式**（页锚定落进格子里会被 Word 判成坏文件）。
           这是本轮**已知的一条边界**：格里的字在 Word 里不转 —— 但**格里的图片照转**
           （inline drawing 的 `a:xfrm@rot` 在格子里好好的，见下面 `case 'image'`）。 */
        ...(el.angle && !inCell ? { angle: el.angle } : {}),
        /* 🔴 **在链上才带 `chained`**（第一百二十三轮，用户报「使用了连通的文本导出 word
           版式和内容都有丢失」）。链上的字是**故意塞多的**（`distributeChains` 把装不下的
           余量推进下一件），画布 `.blk` 是 `overflow:hidden`、**在框沿上裁**；而导出走
           `w:framePr` 那一套**没有这个裁切** —— `framePr` 不写 `w:hRule` 就是 `auto`，
           框随内容长高，字一路淌到纸外压在页脚上。Python 那头据这一位换成**定尺浮框**
           （真的裁，与画布同一处），见 `canvas_docx.py` 的 `_text_el` / `_box_text_box`。
           ⚠️ **格里的件照带这一位**（与 `angle` 的取舍不同）：`w:tc` 里浮不动是 Python
           那边判 `in_cell` 的事，计划层不必重判一次。
           ⚠️ 不在链上 ⇒ 计划里**一个键都不多**，存量文件的计划逐字节不变。 */
        ...(el.contNext || el.contOf ? { chained: true } : {}),
      };
    }
    case 'formula':
      return { ...base, kind: 'formula', tex: el.tex, ...(el.number ? { number: el.number } : {}) };
    case 'fill':
      return { ...base, kind: 'fill', span: el.span, style: el.style, leader: el.leader ?? 'solid', weight: el.weight ?? 1 };
    case 'choice':
      return { ...base, kind: 'choice', items: el.items, layout: el.layout, bracket: el.bracket ?? 'paren' };
    case 'bubbles':
      // 涂卡区（2026-10-08 补）：**整套参数原样带过去** —— Python 那边自己算折列与涂点大小
      // （与画布上同一套算法，各写各的话两边会排得不一样）
      return {
        ...base,
        kind: 'bubbles',
        variant: el.variant,
        from: Math.round(el.from ?? 1),
        to: Math.round(el.to ?? (el.variant === 'digits' ? 9 : 20)),
        count: Math.round(el.count ?? 4),
        perColumn: Math.round(el.perColumn ?? 5),
        shape: el.shape ?? 'box',
        showNumbers: el.showNumbers !== false,
      };
    case 'grid':
      // 格线（2026-10-08 补）：行列数与线色线粗带过去，**格子边长由那边按框算**（同一套规矩）
      return {
        ...base,
        kind: 'grid',
        variant: el.variant,
        cols: Math.max(1, Math.round(el.cols)),
        rows: Math.max(1, Math.round(el.rows)),
        color: el.color,
        weight: el.weight ?? 1,
      };
    case 'rule':
      return { ...base, kind: 'rule', weight: el.weight, dashed: !!el.dashed, color: el.color };
    case 'binding':
      return { ...base, kind: 'binding', text: el.text, dashed: !!el.dashed, scissors: !!el.scissors };
    case 'shape': {
      // 形状（第一百二十八轮整族重做）：**几何交给 Python 那边按预置几何画**
      // （`wps:wsp` + `a:prstGeom` —— Word 拿到的就是它自己那套基础形状），这边只把
      // 「画成什么样」的那几位带过去。
      // 🔴 **预置名与调节值都在这里算好带过去**（`shapePresetOf` / `shapeAdjOf`）：
      //    Python 那边**不再维护第二张变体表**，也从不算第二遍圆角/尾巴 —— 两边各算一次
      //    必然走样（这正是「一份数字、两处用」那条口径要防的）。
      // ⚠️ 老写法 `dashed` 换成了 `lineStyle`（回读老文件那一处只在 `shapeLineStyleOf` 里）。
      const adj = shapeAdjOf(el);
      const arrows = shapeArrowsOf(el);
      return {
        ...base,
        /* 🔴 **框要过一道 `shapePlanBoxOf`**（第一百二十八轮追加，用户口径「直线，箭头，双向箭头
           都是斜着的」）：画布上那三条画的是**框的水平中线**，而 Word 的 `line` 预置几何是**框的
           对角线** —— 原样发过去，Word 就画出一条斜 4.8° 的线。这一句把它们出口的框压成
           2 px 高的一条（中线不变）：同一个位置、同一个长度、同一个旋转中心。
           其余 21 档原样吐回，计划逐字节不变。 */
        ...shapePlanBoxOf({ ...base, variant: el.variant }),
        kind: 'shape',
        variant: el.variant,
        preset: shapePresetOf(el),
        ...(Object.keys(adj).length ? { adj } : {}),
        text: el.text ?? '',
        ...(el.fill ? { fill: el.fill } : {}),
        color: el.color ?? '#333333',
        weight: el.weight ?? 1,
        lineStyle: shapeLineStyleOf(el),
        ...(arrows.head ? { head: true } : {}),
        ...(arrows.tailEnd ? { tailEnd: true } : {}),
        arrowSize: shapeArrowSizeOf(el),
        ...(el.textSize ? { textSize: el.textSize } : {}),
        ...(el.textColor ? { textColor: el.textColor } : {}),
        ...(el.textAlign ? { textAlign: el.textAlign } : {}),
        ...(el.opacity != null && el.opacity < 1 ? { opacity: el.opacity } : {}),
        // 转过才带 `angle`（形状第一百二十八轮起在 `ROTATABLE_KINDS` 里）——
        // Python 那边落成 `a:xfrm@rot`（单位 **1/60000 度**），与图片同一句。
        ...(el.angle ? { angle: el.angle } : {}),
      };
    }
    case 'pagenum':
      // 页号/总页数**不进计划**：Word 那头是 `PAGE`/`NUMPAGES` 域，让它自己在排版时算
      return { ...base, kind: 'pagenum', format: el.format, align: el.align ?? 'center' };
    case 'watermark':
      return { ...base, kind: 'watermark', text: el.text, size: el.size ?? 48 };
    case 'image': {
      // 没图就不给（Python 那头也会回落成「［图片］」，但两处都判一次更省事）
      if (!el.src) return null;
      // **转过才带 `angle`**（第一百零八轮）：图片落的是 DrawingML inline drawing，
      // `a:xfrm@rot`（单位 **1/60000 度**）挂上就转得动 —— **格里的图片照样带**
      // （inline drawing 在 `w:tc` 里本来就合法），与上面文字件那条 `inCell` 的取舍不同。
      return { ...base, kind: 'image', src: el.src, ...(el.angle ? { angle: el.angle } : {}) };
    }
    case 'table':
      // **整件进计划**（用户口径 2026-10-11「导出成真 Word 表」）—— 见 `tableItemOf`
      return tableItemOf(el, base, inCell);
    default:
      return null;
  }
}

/** 模型 → **一页**的计划（`page` 缺省 = 第 1 页）。
 *  ⚠️ **一份计划只说一页的事**：`page` 是「哪一页」，不是「从哪一页起」——
 *     要整份就去 `planAllOf`（它按页各调一次本函数，拼成 `pages[]`）。
 *  `title` 只给 `{title}` 那个占位符用（页眉页脚里可以写文件名）—— 不给就拼成空。 */
export function planOf(model: ICanvasDocModel, page?: number, title?: string): ICanvasDocxPlan {
  // ⚠️ 几何取**要导的那一页**的（每页可以有自己的设置，默认跟随上一页）
  const geo = geometryOfPage(model, page ?? 0);
  // 🔴 **自定义页尺寸（识别进来的那一页）不许被套成纸张**：
  //    它的页宽高是接口按原图给的（实测 780×1103、1819×1287 这种），
  //    走 `paperSizeMm` 会把它悄悄换成 A4 ⇒ 导出件与画布上是**两张不同的纸**，
  //    而两边都不报错。判据在 `i-canvas-docx.spec.ts`（那条就是先红了的）。
  const mm = geo.custom ? { w: pxToMm(geo.w), h: pxToMm(geo.h) } : paperSizeMm(geo.paper, geo.orientation);
  // 🔴 夹框那条用的纸高必须是**纸真正的**那一个（走毫米 → px），**不是 `geo.h`**：
  //    `geometryOfPage` 把 A4 的 1122.52px 取整成了 **1123**，照它夹就还差 7 twips
  //    挂在纸外，WPS 照样拉（这条是单测先红才发现的）。
  const pageBottomPx = (mm.h / 25.4) * 96;
  // **按层级排**：DOCX 的框架段落是「后画的压前面的」，PPTX 的形状顺序就是层级 ——
  // 排在这里，两个出口一起对（与画布同一份 `byZ`）
  const elements = byZ(model.elements ?? [])
    .filter((e) => e.page === (page ?? 0))
    // 🔴 **坐标不用挪**（老注释里那句「第二页起要往下挪一页的高度」已作废）：
    //    每一件在 Word 里都是**页锚定**的（`w:framePr w:vAnchor="page"` / `wp:anchor
    //    relativeFrom="page"`）⇒ 它落在**哪一张纸**上，坐标就从哪一张纸量。
    //    整份导出靠 `planAllOf` 给每页一段**分节符**（`canvas_docx.py` 的 `_sect_break_p`）：
    //    这一页的锚点段落全在本节里、本节只占一张纸 ⇒ 件就落在它自己那一页。
    //    真机判据：3 页拼一份，每一张与「单独导那一页」**逐点相同**（见文档第一百二十四轮）。
    .flatMap((e) => elsOf(e, pageBottomPx));

  // **页眉页脚**：位置算术与画布/预览**同一份**（`hfBoxesOf`）⇒ 导出件与屏幕上逐点一致。
  // 它们以**普通文字块**的身份进计划（绝对定位那套照旧），但带的是 `runs`（不是 `text`）——
  // 富文本那点格式（粗/斜/下划线/颜色）只有 `runs` 装得下，python 那边照它落 `w:rPr`。

  // **底图**：整页那张铺满纸、页眉/页脚那两张铺在各自的边距带子上；`bg: true` 只是标记。
  // 它们在**最前面** ⇒ DOCX 的 framePr 与 PPTX 的形状都是「后面的压前面的」，于是它们在最底下。
  const pg0 = page ?? 0;
  const setup0 = setupOfPage(model, pg0);
  const bgEls: ICanvasDocxEl[] = ([
    setup0.background?.src ? { src: setup0.background.src, x: 0, y: 0, w: geo.w, h: geo.h } : null,
    setup0.header?.background?.src ? { src: setup0.header.background.src, x: 0, y: 0, w: geo.w, h: geo.margin.top } : null,
    setup0.footer?.background?.src
      ? { src: setup0.footer.background.src, x: 0, y: geo.h - geo.margin.bottom, w: geo.w, h: geo.margin.bottom }
      : null,
  ].filter(Boolean) as { src: string; x: number; y: number; w: number; h: number }[]).map(
    (b) => ({ kind: 'image', bg: true, ...b }) as ICanvasDocxEl,
  );

  const hf = hfPageBoxes(model, pg0, title); // 与画布/预览同一份算法（含编号起点）
  const hfEls: ICanvasDocxEl[] = [
    ...hf.header,
    ...hf.footer,
    // `hf: true` 只是**标记**（python 那边不认这一格，照旧当文字块画）：调用方要能把它和正文分开
  ].map(
    (b) =>
      ({
        kind: 'text',
        hf: true,
        x: b.x,
        y: b.y,
        w: b.w,
        h: b.h,
        runs: hfRunsOf(b.html),
        align: b.align,
        tier: b.tier,
        /* 字体 / 字号 / 颜色是**整格**的（见 `ICanvasHFSlot`）：python 那边按这两个落 `w:rFonts` 与
           `w:color`，字号落 `w:sz`（不用 `tier` 那张表 —— 字号现在是自由值）。 */
        size: b.size,
        font: hfFontDocx(b.font),
        color: b.color,
      }) as ICanvasDocxEl,
  );

  return {
    /* 顺序 = **层级**：底图在前（最底下）、正文居中、页眉页脚在后。
       ⚠️ 别再加一条 `elements:` —— 同名键后一个会**静默赢**，底图就没了。 */
    elements: [...bgEls, ...elements, ...hfEls],
    paper: {
      wMm: mm.w,
      hMm: mm.h,
      marginMm: {
        top: pxToMm(geo.margin.top),
        right: pxToMm(geo.margin.right),
        bottom: pxToMm(geo.margin.bottom),
        left: pxToMm(geo.margin.left),
      },
    },
  };
}

/** **整份**的计划（Word 导出用这一份）：一页一节，**每页带自己的纸型与边距**。
 *
 *  🔴 形状是「`{pages: [...]}`，每一项就是一个 `planOf` 的结果」—— 与 python 侧
 *     `canvas_docx.build` 的第二种入参形状**逐字对齐**（那边单页那支形状不动，逐字节不变）。
 *  🔴 **只有一页时退回单页形状**（返回 `planOf(model, 0)` 而不是 `{pages: [ … ]}`）：
 *     不是省事 —— 老形状那条路的出件**逐字节不变**，是本族满篇阴性对照压着的一条。
 */
export function planAllOf(model: ICanvasDocModel, title?: string): ICanvasDocxPlan | ICanvasDocxPages {
  const n = Math.max(1, model.pages);
  if (n <= 1) return planOf(model, 0, title);
  return { pages: Array.from({ length: n }, (_, p) => planOf(model, p, title)) };
}
