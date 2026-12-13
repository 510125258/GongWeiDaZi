/** **纵向流**：在绝对定位之上加一层「排队」语义。
 *
 *  用户口径 2026-10-07：「由于绝对定位，试卷当前排版能力较弱，在保持绝对定位基础上，你有什么好的方案」。
 *
 *  ## 三条不动的边界
 *
 *  1. **位置仍然写在模型里**（绝对坐标一个不少），只是**由流算出来再写回**。
 *     所以预览、三个导出出口、撤销栈、分享**全都不用改** —— 它们读的还是那些数。
 *     一旦改成「渲染时算命」，预览/PDF/PNG/DOCX 就各算一遍，那正是这一族最怕的「四处不一致」。
 *  2. **没开就一件都不动**（`setup.flow` 缺省 false）：老卷子照原样。
 *  3. **同序进出**：位置没变时**原样返回同一个对象** —— 于是打字（每帧都过这里）不会
 *     产生任何模型变化：撤销栈不多一步、存盘不抖、预览不重拉。
 *
 *  ## 为什么**不需要 `order` 字段**
 *
 *  次序**直接由 `y` 推**（同高按 x）。于是：
 *  · 在两道题之间插一块 ⇒ 它的 y 就在那两者之间 ⇒ 排进去就在那儿，**下面的自己往下走**；
 *  · 把它拖过下一块 ⇒ y 越过去了 ⇒ 次序跟着换（就是「拖动=改次序」）；
 *  · **重排天然幂等**：已经排好的表按 y 再排一次还是那个顺序 —— 判据里最值钱的一条。
 *  少一个字段就少一处要维护、要 UI 的真相。
 *
 *  ## 高度用**框高**，不量内容
 *
 *  打字不改 `h` ⇒ 不会「边打字下面边乱跳」。代价是框高得手动调（后续可加「高度随内容」）。
 */

import { columnsOf, type ICanvasColumnSpec, type ICanvasFlowAlign, type ICanvasPageGeometry } from './i-canvas-geometry';
import { drawsNothing, plainOf } from './i-canvas-rich';
import { autoWidthOf, distributeChains, hugHeightOf, textWidthPx } from './i-canvas-text-flow';
import { contentGeometryOf } from './i-canvas-hf';
import { geometryOfPage, insertSizeFor, setupOfPage } from './i-canvas-doc';
import { autoModeOf, textSizeOf } from './i-canvas-model';
import type {
  ICanvasBlockLayout,
  ICanvasBoxLayout,
  ICanvasCell,
  ICanvasDocModel,
  ICanvasEl,
  ICanvasShapeVariant,
  ICanvasTableEl,
  ICanvasTextEl,
} from './i-canvas-model';
// 表格的几何**只有那一份**：格子多宽、在哪一格、表该多高，全部问它
import { TABLE_MIN_ROW_H, cellFreeOf, colsOf, colWidthsOfRow, contentHOf, csOf, gridOf, padSidesOf, rowHeightsOf, rsOf, splitTableByRows } from './i-canvas-table';

/** 纵排时的缺省**段间距**（px）。 */
export const DEFAULT_FLOW_GAP = 8;

/** 默认**不排队**的那几种：它们是版面上的「标记」而不是「内容」——
 *  装订栏钉在纸边、水印铺满整页、页码在页脚、线条是人手画的装饰。
 *  其余（文字/表格/图片/填空/选项组/形状）默认参与；想单独钉死的用元素上的 `pinned`。 */
const OVERLAY_KINDS = new Set<ICanvasEl['kind']>(['rule', 'binding', 'watermark', 'pagenum']);

/** 这一件参不参与纵排（`pinned` 是否决票，压倒一切）。
 *
 *  🔴 **画不出东西的件也不参与**：它一个像素都画不出来，占着版面只会把看得见的东西顶歪
 *  —— 合并格里那个空文字框吃掉一半富余，可见的字就落到中线以下
 *  （用户口径：「合并单元格的垂直对齐不正确」）。判据与**渲染**那一侧共用一份
 *  （`drawsNothing`，就是 `elementHtml` 那三个「返回空串」的出口）。
 *  ⚠️ 「不参与」= **一格不动**（`x`/`y` 保持原值，见各调用处那句注释）：它本来就看不见，
 *  留在原处最省事；哪天用户往里打字，它当场回到流里。 */
export function inFlow(el: ICanvasEl): boolean {
  return !el.pinned && !OVERLAY_KINDS.has(el.kind) && !drawsNothing(el);
}

/** 这一件**量得出「适应内容」的尺寸吗**（按轴分开）—— 面板上那两颗按钮据此置灰。
 *
 *  🔴 **量不出来的不许假装能量**：线条的横竖由框自己决定、格线按行列推、涂卡区按题数摊
 *  —— 它们的「内容尺寸」在模型里压根不存在；公式要**渲染出来**才量得准（这里是纯函数）。
 *  置灰 + 划过一句说明，比「点了没反应」诚实。
 *
 *  🔴 **文字件要按「这一件」判，不能按「型」一刀切**（2026-10-10 真机走查逮到的）：
 *  同一型里量不出来的只有一种 —— **一个字都没有**的那件（两轴都没东西可贴）。
 *  按型一刀切的话，那种情形下按钮**亮着却点不动** —— 正是这一轮要治的毛病，只是换了个样子。
 *  ⚠️ 判据与真正那两个算式**逐条对齐**（`autoWidthOf` / `hugHeightOf` 开头那两句），
 *  两处各写一套的话迟早出现「亮着点不动」或「灰着其实能用」。
 *
 *  ⚠️ **表格元件**（`kind: 'table'`）：高一直量得出来；**宽**（2026-10-11 开放，用户口径
 *  「宽度的适应内容要开放，其实是适应表格的宽度」）要**格里有东西**才量得出 ——
 *  一张全空的表收窄成 0 宽没有意义（与「空文字件两轴都量不出」同一条）。
 *  算它在 `layoutTable` 里（只有那里才有排好的格子），见那个函数。 */
export function autoSizeAxesOf(el: ICanvasEl): { w: boolean; h: boolean } {
  if (el.kind === 'text') {
    const hasText = !!plainOf(el.text).trim();
    return { w: hasText, h: hasText };
  }
  if (el.kind === 'table') return { w: gridOf(el).some((row) => row.some((c) => !!c && c.children.some((k) => inFlow(k)))), h: true };
  return { w: false, h: false };
}

/** 「适应内容」算出来的**宽**（量不出来 ⇒ `null`，那一轴不动）。 */
function contentWidthOf(el: ICanvasEl, w0: number): number | null {
  // 🔴 文字：按**当前折行**取最宽那一行（`autoWidthOf` 自己迭代到定点）。
  // 🔴 **表格不在这里**：它每一列的宽要**先把格子排出来**才知道（格内容能折行、能并排），
  //    而这是个纯函数、排不了版 —— 那份算式住在 `layoutTable`（`fitTableWidthOf`）。
  return el.kind === 'text' ? autoWidthOf(el as ICanvasTextEl, w0) : null;
}

/** 「适应内容」算出来的**高**（量不出来 ⇒ `null`）。
 *  ⚠️ 表格**不在这里**：它的高由 `layoutTable` 写（那里才有排好的格子），见那个函数。 */
function contentHeightOf(el: ICanvasEl, w: number): number | null {
  return el.kind === 'text' ? hugHeightOf(el, w) : null;
}

/** 把一件收成**贴着内容**的尺寸（用户口径 2026-10-10：「宽高分别添加**适应内容**和撑满剩余」）。
 *
 *  `w0` = 这一件**当前有效宽**（栏里收过栏宽、格子里收过格宽的那个数）。
 *  返回**同一个对象** = 一个字节都不用改。
 *
 *  🔴 **只管 `'content'` 那一档**：`'fill'`（撑满剩余）两轴都不走这里 ——
 *  两轴都要等排版（或 `autoSizeOutsideFlow`）把位置与邻居定下来才知道「还剩多少」
 *  （见 `packRows` 的落位那一段与 `reflow` 尾部那一趟）。
 *
 *  🔴 **宽必须先定、再量高**：宽变了折行就变，高跟着变 —— 反过来量出来的高是按旧宽算的。
 *  🔴 **`'content'` 是「正好」**（可长**可缩**）；**没设它的仍是「只长不缩」**（`Math.max(el.h, h)`）
 *  —— 用户手动拉高过的框不该被掰回去，这是改动前的口径，一个字不能松。
 *  🔴 **宽只由 `'content'` 动**：没设那一位时 `w` 返回原值（页面流里 `w0` 可能 ≠ `el.w`，
 *  那是排版收宽的事，不是这件自己能决定的）。
 *  ⚠️ 空文字（`autoWidthOf` / `hugHeightOf` 都给 null）⇒ 那一轴不动：没什么可贴的。 */
export function autoSizedEl(el: ICanvasEl, w0: number): ICanvasEl {
  const wantW = autoModeOf(el.autoW) === 'content';
  const w = wantW ? contentWidthOf(el, w0) : null;
  if (wantW && w === null) return el; // 空文字：开着「适应内容」也没处可贴
  // ⚠️ `w === null` 有两种来头：① 没开「适应内容」（`w` 归排版或用户）；② 开着但量不出来。
  //    两种都只有一个后果：宽不动，量高按排版给的有效宽算。
  const nw = w === null ? el.w : w;
  const ew = w === null ? w0 : w;
  const h = contentHeightOf(el, ew);
  if (h === null) return nw === el.w ? el : { ...el, w: nw };
  // 🔴 **没设 `autoH` 的件不再随内容长高**（用户口径 2026-10-12 第八十七轮
  //    「文字组件不要自动流到下一页，默认超出后截断」）：框高恒等于用户画的那个 `h`，
  //    超出的字由 `.blk{overflow:hidden}` 当场裁掉、想多露就自己拉高（或连下一个框）。
  //    ⚠️ 这是一条**口径翻转**：第三十一～三十三轮那条「只长不缩」（`Math.max(el.h, h)`）
  //    从此**只属于显式开了「适应内容」的件**（`autoModeOf === 'content'`，下面那一档）。
  //    ⚠️ `'manual'`（用户手动拉过）与 `null`（没设）**同档** —— 都不再长。
  const nh = autoModeOf(el.autoH) === 'content' ? h : el.h;
  return nw === el.w && nh === el.h ? el : { ...el, w: nw, h: nh };
}

/** **把百分比折成像素**（`autoW` / `autoH` 是 `'pct'` 时，见 {@link ICanvasAutoSize}）。
 *
 *  用户口径 2026-10-12（第一百零七轮）：「尺寸支持百分比和具体大小两种方式（**输入的百分比就按
 *  百分比，数值就按数值固定**）」，追问钉死基数 ＝ **可用区**（版心 / 栏宽 / 格内容区）——
 *  「就是『撑满剩余』量剩余空间用的那个盒子」。
 *
 *  `box` = **这一件当下所处那个盒子**的可用宽高，由调用方算好递进来（页面级 ＝ 版心/栏，
 *  格子里 ＝ 格内容区，见 `pctSizedOutsideFlow` 与 `layoutCell`）—— 这个函数自己**不认识页面、
 *  也不认识容器**，它只会乘。
 *
 *  🔴 **为什么要有 `'pct'` 这一档，而不是当场算成像素写回 `'manual'`**：那样一算就死了 ——
 *  换个纸张、改个页边距、把它挪进另一个宽度的格子，那个像素数**不会跟着变**，而用户输入的是
 *  「50%」这层意思。百分数**留在模型里**、每趟现算，这才是「输入的百分比就按百分比」。
 *
 *  ⚠️ **某一轴给不出盒子（`box.w` / `box.h` 是 `undefined`）⇒ 那一轴一格不动**：拿 `el.h`
 *  当基数算的话，每重排一趟就再乘一次 50%，几趟下来这一件就没了（自己咬自己，且不报错）。
 *  格子的高量不出来的场合（`cellH == null`）走的就是这一条。
 *  ⚠️ 只写 `w` / `h`，**不碰 `autoW` / `autoH`**：档位是用户定的（`'pct'`），这里落的是
 *  **这一趟的读数** —— 与 `'content'` / `'fill'` 那两档写回像素是同一个规矩。
 *  ⚠️ 返回**同一个对象** ＝ 一个字节都不用改（这一族的纪律，上层靠它判要不要重画）。 */
export function pctSizedEl(el: ICanvasEl, box: { w?: number; h?: number }): ICanvasEl {
  const pw = autoModeOf(el.autoW) === 'pct' ? Number(el.wPct) : NaN;
  const ph = autoModeOf(el.autoH) === 'pct' ? Number(el.hPct) : NaN;
  const okW = Number.isFinite(pw) && pw > 0 && typeof box.w === 'number' && box.w > 0;
  const okH = Number.isFinite(ph) && ph > 0 && typeof box.h === 'number' && box.h > 0;
  if (!okW && !okH) return el;
  const w = okW ? Math.max(1, Math.round((box.w as number) * pw / 100)) : el.w;
  let h = okH ? Math.max(1, Math.round((box.h as number) * ph / 100)) : el.h;
  // ⚠️ **图等比缩**（与 `heightInW` 同一条口径：「宽变了高跟着变，不这样会把图压扁」）——
  //    只在这一件的**高没人接管**时（`'manual'` 是用户亲手钉的数，别动）。不这么做的话，
  //    给一张图填「宽 50%」得到的是「宽减半、高照旧」：图上的人当场变瘦。
  //    ⚠️ 这一条**幂等**：第二趟量到 `w === el.w`，`h` 一格不动（所以不会越重排越扁）。
  if (!okH && w !== el.w && el.kind === 'image' && el.w > 0 && autoModeOf(el.autoH) !== 'manual') {
    h = Math.max(1, Math.round((el.h * w) / el.w));
  }
  return w === el.w && h === el.h ? el : { ...el, w, h };
}

/** 一件**摆在哪儿、多大** —— 「撑满剩余」量「挡路的件」只要这四个数。
 *  ⚠️ 它不是 `ICanvasEl`：开了自动纵排时量的是**排版器刚给的那个落点**，
 *  与模型里存着的那份不一定一样（模型那份是上一次排完写回去的）。 */
type FillRect = { id: string; x: number; y: number; w: number; h: number };

/** **「撑满剩余」铺到哪儿为止** —— 用户口径 2026-10-11：
 *
 *  > 宽高 的撑 满不能挤掉右侧或下方
 *
 *  追问两轮钉死：**两个方向都会挤**；铺法一律 **碰到件就停（两轴对称）**。
 *
 *  · **宽**：保持自己的 `x`，往右吃到**右边第一个挡路的件**的左缘（纵向压得上的那些里最靠左的），
 *    没有才吃到 `bounds.right`（这一件的容器右内缘：版心 / 那一栏 / 那一格）；
 *  · **高**：从自己的顶往下吃到**下边第一个挡路的件**的上缘（横向压得上的那些里最靠上的），
 *    没有才吃到 `bounds.bottom`。
 *  ⇒ 「挡路」两轴**各看另一轴**压不压得上（交集 > 0）—— 与 `sameRow` 判并排是同一把尺子。
 *  ⚠️ 2026-10-11（第七十轮）起**判据的形状一样了**：`sameRow` 纵向那半条也换成「交集 > 0」
 *  （从前它要压上 60%，比这一把**更严**）。⚠️ 但**量的东西不一样**，别当成同一句话：
 *  这里量的是**这一件自己那一条**（`self.y … self.y + self.h`，见 {@link FillRect}），
 *  `sameRow` 量的是**整条行带**（行里最高的那件到最低的那件）。
 *
 *  🔴 **两轴会互相影响 ⇒ 迭代到不动**：高变了，纵向压得上的件就变了（宽要重算）；宽变了，
 *  横向压得上的件也变了（高要重算）。单看一轴都是单调的（宽只往右长、高只往下缩）、两头有界；
 *  给 4 轮，与下面那道 hug 是同一个数 —— **不追求一趟到位**（剩下的下次重排自然对齐）。
 *  🔴 定点上再量一遍还是这几个数（右边那件的左缘正好落在 `x + w`、下边那件的上缘正好落在
 *  `y + h`）⇒ **幂等**，这一族的硬要求。
 *
 *  🔴 **地板 `floorOf`（内容高）**：`.blk` 是 `overflow:hidden`，估矮了是**当场裁字**。
 *  「剩余」比地板还小时**地板赢** —— 宁可压住下边那件，也不把字裁掉（与 `reflow` 尾趟
 *  那条 `Math.max(内容高, 剩余)` 同一个口径：那一处从前够不到，这一轮够得到了）。
 *
 *  🔴 **但地板盖不过「这一栏的整高」**（用户口径 2026-10-12 第八十九轮：「超出溢出了页面，
 *  **不能超出版心**」）。从前 `spanH` 是「地板与剩余取大」，而地板**没有上限** ⇒ 一个装不下
 *  自己那段字的「撑满剩余」件会长到**内容高**、**长出纸面**。真机现场（用户那份 `未命名-2.ick`）：
 *  第 2 件 329×**1482** 挂在版心底只有 1011 的页上（它那段字要 1482），于是
 *  ① 框挂在纸外面（用户报的「溢出版心」）；② **它下游那一件一个字都拿不到**（字被它吃光了）
 *  —— 用户报的「第 2 个连通没有生效」正是这一条。而且那是个**不动点**（`reflow` 连跑三遍一模一样），
 *  自己不会好。
 *
 *  ⇒ 分清楚三种「不够」，判据不同：
 *   · **挡路的件** —— 让（地板赢，就从它上缘压过去，「宁可压住下边那件也不裁字」）；
 *   · **容器的底边** —— 不让（版心 / 那一栏 / 那一格的底下就是纸外面）；
 *   · **但封顶的是「这一栏从栏顶算起的整高」（`bounds.ceil`），不是「这一件眼下的剩余」**
 *     —— 这两刀差着一整个「这一件上面已经排掉多少」：封在**剩余**上，就会把一件本来
 *     「挪到下一栏/下一页刚好装得下」的件**当场裁掉**（既有那条「装不下就整件进下一页」，
 *     见 `i-canvas-flow.spec.ts` 那一对用例，是**故意**的行为）。
 *     封在**整高**上则两头都守住：件永远不高于一整栏 ⇒ 排版器总能把它**整件**挪到一个
 *     装得下的新栏/新页（挪过去之后 `y` 就是栏顶，「剩余」= 整高，照旧撑满整幅）；
 *     而如果它连一整栏都装不下（真机那个 1482）⇒ 封在栏高上，**绝不会挂到纸外面**。
 *  ⚠️ 装不下那截按第八十七轮口径**当场裁掉**，想接着排就**连通到下一件**（链存在的理由）。
 *  ⚠️ **格子/容器那一支不封顶**（`ceil` 不给）：容器的**高是内容撑出来的**（只增不减），
 *     封顶就成了「容器不肯长大 ⇒ 白裁字」—— 那里天然不会溢出（容器跟着长）。
 *
 *  `keepGap`：下边那件**与这一件之间本来就要留的那点间距**（自动纵排＝段间距；自由摆放＝0）——
 *  撑满吃的是**间距以外**的空地。少了它，自动纵排下「下边那件」会被自己越顶越远
 *  （件往下走一格，量出来的「剩余」就跟着涨一格 ⇒ 每轮涨一个间距，收敛不了）。 */
function fillSpanOf(
  self: FillRect,
  others: readonly FillRect[],
  bounds: { right: number; bottom: number; ceil?: number },
  axes: { w: boolean; h: boolean },
  floorOf: (w: number) => number,
  keepGap = 0,
): { w: number; h: number } {
  /** 这一件**高 `h`** 时右边第一个挡路的件的左缘（没有就是容器右内缘） */
  const rightEdge = (h: number) => {
    let r = Math.round(bounds.right);
    for (const o of others) {
      if (o.id === self.id) continue;
      if (Math.min(o.y + o.h, self.y + h) - Math.max(o.y, self.y) <= 0) continue; // 纵向压不上
      if (o.x > self.x) r = Math.min(r, Math.round(o.x));
    }
    return r;
  };
  /** 这一件**宽 `w`** 时下边第一个挡路的件的上缘（没有就是容器底边） */
  const bottomEdge = (w: number) => {
    let b = Math.round(bounds.bottom);
    for (const o of others) {
      if (o.id === self.id) continue;
      if (Math.min(o.x + o.w, self.x + w) - Math.max(o.x, self.x) <= 0) continue; // 横向压不上
      if (o.y > self.y) b = Math.min(b, Math.round(o.y) - keepGap);
    }
    return b;
  };
  const spanW = (h: number) => Math.max(1, rightEdge(h) - self.x);
  /** 这一栏给得起**的最大高** —— 地板也得挨这一刀（`bounds.ceil` ＝ 从栏顶量起的整高；
   *  不给就是无穷：容器那一支的地板不封顶，见头注）。 */
  const hardH = bounds.ceil === undefined ? Number.POSITIVE_INFINITY : Math.max(1, Math.round(bounds.ceil));
  const spanH = (w: number) =>
    Math.max(1, Math.min(Math.round(floorOf(w)), hardH), bottomEdge(w) - self.y);
  let w = axes.w ? spanW(self.h) : self.w;
  let h = axes.h ? spanH(w) : self.h;
  for (let round = 0; round < 4 && (axes.w || axes.h); round += 1) {
    // ⚠️ 先宽后高：宽是高的**输入**（宽变了横向压得上的件就变），反过来量出来的是上一版的答案
    const nw = axes.w ? spanW(h) : w;
    const nh = axes.h ? spanH(nw) : h;
    if (nw === w && nh === h) break;
    w = nw;
    h = nh;
  }
  return { w, h };
}

/** 阅读次序：**先页、再栏、再上下、最后左右**。
 *
 *  🔴 `page` 必须排在最前：流跑完一遍之后，第 2 页的东西 `y` 又是从版心顶起的，
 *  只按 `y` 排会把两页的内容**交错**在一起 —— 排第二遍就散架了（幂等那条判据的红）。
 *  🔴 分栏（**先竖后横**时）`col` 同理排在 `y` 前：栏流的次序本来就是「填满第 1 栏再第 2 栏」，
 *  而排完一遍之后第 2 栏的 `y` 又是从版心顶起的。
 *  ⚠️ **先横后竖**（从左流向右）反过来：一批件是**同一行**里的几栏，`y` 相同、`x` 递增
 *  —— 排的正是「先上下、再左右」，所以那种流向**不加** `col` 那一档（加了反而乱）。 */
export function flowSequence(els: ICanvasEl[], cols: ICanvasColumnSpec | null = null): ICanvasEl[] {
  /** **识别导入写下的阅读序**（`order`）：有它就先按它排 —— 这是「不管几栏，先把顺序排好」
   *  的那一份顺序。之后无论纸张、栏数、流向怎么改，内容都按这个次序流进新的格子。
   *  ⚠️ 没有 `order` 的老文件/手工件照旧按 y/x / 先栏后 y 推，逐位不变。 */
  const ord = (el: ICanvasEl): number | null =>
    typeof el.order === 'number' && Number.isFinite(el.order) ? el.order : null;
  const byOrder = (a: ICanvasEl, b: ICanvasEl): number => {
    const ao = ord(a);
    const bo = ord(b);
    if (ao === null && bo === null) return 0;
    if (ao === null) return 1;
    if (bo === null) return -1;
    return ao - bo;
  };
  if (!cols || cols.flow === 'horizontal') {
    return [...els].sort((a, b) => a.page - b.page || byOrder(a, b) || a.y - b.y || a.x - b.x);
  }
  return [...els].sort(
    (a, b) => a.page - b.page || byOrder(a, b) || colIndexOf(a.x, cols) - colIndexOf(b.x, cols) || a.y - b.y || a.x - b.x,
  );
}

/** 两件算不算**同一行**（= 并排）：**纵向压得上「这一行占的那条带」，且横向不重叠**。
 *
 *  🔴 这一条不能省：试卷卷头那种「姓名：____ 学号：____」是**并排的两件**（一个标签一个填空），
 *  逐件排队会把它们拆成上下两行 —— 而用户看到的「一行」就这么散架了。
 *
 *  🔴 **横向那半条同样不能省**：只看纵向的话，「一张大表罩住里面一段字」、
 *  「新插的一块正落在下一块头上」都会被并成一行 —— 而它们该**上下分开**排队
 *  （「插一道题，下面的自己往下走」正是靠这个）。
 *
 *  🔴 **纵向那半条 2026-10-11（第七十轮）从「压上 60%」改成「压上这条带一丝就算」**：
 *  量的不再是**行首那一件**，而是**这一行已经收进来的那些件**占的那条带
 *  （`bandTop`/`bandBottom`，调用处每收一件就并一次）。用户口径：
 *
 *  > 不管哪种式都要支持水平摆放组合，而且可以错位布局
 *
 *  旧门槛两件一样高时只容得下 `0.4 × h` 的错位（h=21 就是 **8.4px**），一超就把手摆的
 *  这一排**拆成两行**，而两行各自「独占一行」⇒ 被撑满/居中一拉，用户看到的是
 *  **「横向组合被彻底拆散」**。按行带认之后**错开多深都认**（阶梯那种一路错下去的也认，
 *  因为带跟着一起长）；🔴 **2026-10-16 起行内一律贴顶**（用户：「只要上面的空间并且能放下就要上去，
 *  这个和 irt 同理」＋「按 irt，阶梯可以坍」）—— 低的那件上面空着就升上来，错位抹平。
 *  ⚠️ **幂等靠的是「行与行之间隔着 `gap`」**：排完之后这一行的件全在 `[cursor, cursor+rowH]`，
 *  下一行从 `cursor + rowH + gap` 起 —— 两行的带**恒不相交**，第二趟分组逐件相同。
 */
function sameRow(a: ICanvasEl, b: ICanvasEl): boolean {
  const hOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  // 🔴 **识别导入的件（有 `order`）还要纵向压得上**：它们的顺序是「先栏后行」排好的，
  //    只按横向判会把手动顺序里「上图、下一条题」这种纵向隔开的件并成一行
  //    （真机：第 3 题的图被并到上一行，把第 4 题挤下去）。手工件保持老口径（只看横向）。
  if (a.order !== undefined && b.order !== undefined) {
    const vOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (vOverlap <= 0) return false;
  }
  return hOverlap <= 0; // 横向挨着 / 分开 ⇒ 真的是并排（调用处拿它跟**这一行的每一件**比）
}

/** 一个 `x` **现在**落在第几栏。
 *
 *  ✨ 它是「分栏幂等」的关键一环：**栏号由 `x` 反推**，而放完之后每一件都在自己那一栏的
 *  横向范围里 —— 于是再反推一次得到的还是同一栏，次序、行分组、落点全都一样。
 *  （`gap/2` 是那半个栏间距的容差：贴在栏右缘的窄件与贴在下一栏左缘的窄件要能分开。）
 *
 *  ⚠️ 放之前它读的是**用户画的那个 `x`**（左边画的一律算第 1 栏）—— 那正是想要的：
 *  在版心左边写的东西，按栏往下流。 */
export function colIndexOf(x: number, cols: ICanvasColumnSpec): number {
  const pitch = cols.colW + cols.gap;
  return Math.max(0, Math.min(cols.count - 1, Math.floor((x - cols.left + cols.gap / 2) / pitch)));
}

/** `packRows` 的**框架**：一次排法要的全部环境。
 *
 *  🔴 **页面与容器共用同一个形状**（用户口径 2026-10-10：「页面中的栏也是一个容器」）——
 *  两层各按自己的口径算一份，`packRows` 只认这几个数，不关心自己排的是整页还是一个块。
 *  ⚠️ 它是个**函数**返回的东西（每翻一页重新问一次）：每页可以有自己的设置。 */
interface PackFrame {
  /** 这一格的**顶**（版心顶 / 容器内顶 —— 容器子件坐标相对容器，所以是 0 + 内边距）。 */
  top: number;
  /** **底边**：`null` = **一柱到底**（容器「先撑高」那一级就是它）。 */
  limit: number | null;
  cols: ICanvasColumnSpec | null;
  /** 件与件之间的**段间距**。 */
  gap: number;
  /** **基线网格**（px）：每一行的起点向上取整到网格线（0 / 缺省 = 不吸附）。 */
  grid?: number;
  /** **交叉轴对齐**（见 {@link ICanvasFlowAlign}）：纵排时管**一件多宽、靠哪边**。
   *  ⚠️ **页面不给这一位**（2026-10-12 起）：页面恒自由（`free`），自由档里没有「格」可对齐
   *  —— 页面上最后一次能设它的入口 2026-10-11 就撤了（用户口径「排布固定成自由，对齐一起删掉」），
   *  它此后只剩**格子/容器**那一层在用（`boxEnvOf` 从 `ICanvasBoxLayout.align` 取）。 */
  align?: ICanvasFlowAlign;
  /** **这一层横向一格不动**（= 排布那一档「自由」）：各件保留自己的 `x`/`w`，只依次往下堆。
   *
   *  🔴 **它压过 `align`**（自由档里根本没有「格」可对齐）。2026-10-11 之前这件事是
   *  **蹭**「不分栏 + `align: 'start'`」那条近路实现的 —— 于是「左」在页面上成了「不动」
   *  （用户口径：「版式的左对齐不生效」）。
   *
   *  🔴 **页面恒给 `true`**（2026-10-12，用户口径「分栏要和单栏一样的逻辑…不要有特殊处理」）：
   *  从前页面给的是「模型里 `setup.layout === 'stack'`」，而**面板上改栏数会顺手清掉那一位**
   *  ⇒ 分栏页成了唯一一个「纵排」的页面、比单栏多出一档**横向投影**，真机症状就是
   *  「分栏后拖动与拖左把手全部弹回去」。今天页面上**只剩「哪一格」这一件事**（`cols`）。
   *  唯一例外见 `packRows` 里那处 `slotGivesX`（横向流向那一档，格给 `x`）。
   *  ⚠️ **容器那一支照旧按自己的 `layout` 档给**（`layoutBox` 里 `layout === 'stack'`）：
   *  它从前也是蹭「`cols === null` + `'start'`」那条近路，不显式给这一位，
   *  「自由」档会被「左」那一条顺手改成「贴左缘」。 */
  free?: boolean;
  /** 不分栏（`cols === null`）时那一格的横范围 —— 「撑满」在**没分栏的页面**上要撑满版心，
   *  而版心不在 `cols` 里（那是整页的那一份）。
   *  ⚠️ 只有 `free`（自由）那一档里**普通件一个都不读这两个数**；其余档它们就是「那一格」。
   *  另一个读它们的（哪一档都读）是「宽＝撑满剩余」的件 —— 它要向右吃到这一格的右内缘，
   *  与这一层对齐选的哪档无关。那里给的是**内容区**（格子的 `pad`/`innerW`）。 */
  left: number;
  width: number;
  /** **排满最后一栏之后不许翻页**（容器用）。
   *  🔴 容器**没有页**：`page` 只是 `packRows` 记账用的。翻出去的那几件会带着 `page: 1` 落到
   *  **第 1 栏的位置**上（容器的渲染按坐标画，不看 `page`）⇒ 与第 1 栏的内容**叠在一起**。
   *  均衡分栏的底边定得再准，也挡不住「一件比整栏还高」那种把栏数顶穿的情形，
   *  所以最后一栏兜底：装不下就继续往下堆（`reach` 本来就是各栏取最大 ⇒ 容器照常长高）。 */
  noPaging?: boolean;
  /** **不认「并排的一行」**（{@link sameRow} 那条豁免）—— 一件一行，逐件往下排。
   *
   *  🔴 格子里那两档「排版器说了算」的排布（`竖排`/`横排`）要它。「并排豁免」是给
   *  **手摆出来的那一行**留的（页面卷头的「姓名：____」）—— 而它们只该活在**自由**档里
   *  （`stack` 那一支，`x`/`w` 本来就归用户）。不把这条分开，切排布会变成**单向门**
   *  （用户报的就是这个，2026-10-10 真机实测）：`横排`把两件摆成并排之后，切回 `竖排`时
   *  它们被 `sameRow` 认成「一行」⇒ **坐标一个像素都不动**、看着像「切了没反应」。
   *  ⚠️ **`stack` 支与页面那一路都不给这个** —— 手摆的并排一行正是那两处要保住的东西。 */
  noParallel?: boolean;
  /** **格里的文字件恒铺满这一格**（不看 `align` 是哪一档）—— 2026-10-11 起**格子**给 `true`。
   *
   *  🔴 来由就是这一轮那个 bug：格的 `align` 从前兼着「独占一行的件要不要拉成整格宽」，
   *  于是缺省那档「撑满」先把子件自己的 `w` 写满，用户再改成左/中/右时**拿一个已经铺满的
   *  框去靠边** —— 靠不动，屏幕上一动不动（用户口径：「表格的水平对齐不生效」）。
   *  现在两件事分开了：**文字件恒铺满**（这条），`align` 管**格里的字靠哪边**（渲染期
   *  写成 `text-align`，见 `i-canvas-table.ts` 的 `cellAlignOf`）。
   *  ⚠️ **只管文字件**（`kind === 'text'`）：只有它才有「框里的字」可排。「铺满」对图片/选项组
   *  那种是**拉宽本身**（图还会等比长高）——把它们也恒拉满，`左/中/右` 在那些格子里就又成了
   *  「点了没反应」；照旧由 `align` 说了算（缺省 `'stretch'` 仍是拉满，与改动前逐位相同）。
   *  ⚠️ **页面那一路不给它**（缺省 `false`）：页面那一栏的「对齐」是**真设置**
   *  （`ICanvasPageSetup.align`），语义一个字没变 —— 只是 2026-10-11 起**面板上不再有它的入口**
   *  （那一排连同「排布」一起按用户口径撤掉了，见 `ICanvasEditSections` 的「版式」卡），
   *  而**非分栏的页面一律自由**（`free` 压过 `align`），所以它只在**分栏页面**上还生效。 */
  fillAlways?: boolean;
  /** **这一页上「一格不动」的那些件**（钉住的 / 覆盖件），**页面坐标** —— 只有「撑满剩余」读它。
   *
   *  🔴 参与纵排的件在这一趟里**会被排版器搬走**（模型里那份坐标不是落点），所以量「挡路的件」
   *  对它们得用落点；而钉住的 / 覆盖件**一个像素都不动**（见 {@link inFlow}）—— 模型坐标就是
   *  它画在屏幕上的位置，撑满吃过去就是当场把它盖掉。只有页面那一路给得起这份名单。
   *  ⚠️ 容器（格子 / 块）那一路不给（`undefined`）：里面没有「钉住」这回事，子件全由格子自己排。
   *  ⚠️ 画不出东西的件（`drawsNothing`）在挑的时候已经剔掉 —— 它们占不了地方。 */
  fixed?: readonly FillRect[];
  /** **把件夹进「那一格」的宽里**（＝ {@link widthIn} 那一档）。
   *
   *  · **页面**：只在**分栏页**给（`cols !== null`）。单栏页上画一个比版心还宽的框**本来就不夹**
   *    （页面走的是 `cols === null`）；而分栏页一个件不可能宽过它那一栏 —— 识别件是按整页量的，
   *    不收就会横穿上下一栏（用户 2026-10-18：「还有超出栏的内容」）。
   *  · **容器**：一直给。表格的格是用户画出来的**硬框**，里面的东西比格还宽就该夹回来 ——
   *    第八十二轮那条真机回归闸（「往右拖，图反而变小」）量着它。 */
  clampW?: boolean;
}

/** **把一串件排成一列**（行内并排的整行走）—— 页流与块内流**共用这一个**。
 *
 *  这就是设计里说的「同一套递归的 `reflow`，只是作用域不同」：页面拿它排元素，
 *  **表格的一格**拿它排格里的东西（格内坐标相对那一格，所以从 `top = 0` 起）。
 *
 *  `limit`：**底边**。给了就排不下时翻页（`page` 从 0 起）；不给就是「一柱到底」——
 *  格内流用的正是这个：表格**先撑高**（「不拆题」那条梯子的第一级），撑不动才整块翻页。
 *
 *  `cols`：**分栏**。给了就按栏排；往哪边走由 `cols.flow` 定 ——
 *  **先竖后横**（缺省）填满一栏再下一栏、栏满进下一页（试卷/Word 那种，长文段跨栏跨页）；
 *  **先横后竖**（= 从左流向右）一行一件排过去、一行的栏用完了才往下走一行（短条目成排铺开）。
 *  这一步与翻页是**同一件事的两种出口**，所以放在同一个循环里，不为分栏另写一套排法。
 *
 *  `align`（**撑满**那条）：一行里**只有一件**时，把它**拉到整格宽**（纵排的「所有组件宽度
 *  自动撑满」，用户口径 2026-10-10）。⚠️ 并排的一行（「姓名：____」那种，`sameRow` 认出来的）
 *  **豁免** —— 两件都拉成整宽会叠在一起。
 *  ⚠️ **另有一档与「撑满」长得很像**：「宽＝撑满剩余」的件（`autoW: 'fill'`）不吃这条 ——
 *  它**保持自己那个 `x`**，往右只吃到**右边第一个挡路的件**（同一行里的邻居），没有才到格右缘。
 *  见下面 `fillShift` 与落位那一段。
 *  🔴 但这条豁免**归 `fr.noParallel` 管**（见 {@link PackFrame.noParallel}）：格子里那两档
 *  排版器说了算的排布要把它关掉，不然 `横排 → 竖排` 回不来。
 *  🔴 **它只在「落位那一刻」算**，`widthIn` 一个字不改：`widthIn` 还兼着 `sameRow` 的行分组
 *  （量行宽、判同栏），动了它「并排豁免」那条就跟着错了。 */
function packRows(
  els: ICanvasEl[],
  frame: (page: number) => PackFrame,
): { placed: Map<string, { page: number; y: number; x: number; w: number; h: number }>; bottom: number; pages: number } {
  const placed = new Map<string, { page: number; y: number; x: number; w: number; h: number }>();
  // 这一页的框架（每翻一页重新问一次 —— 下面那些小函数都读这几个 `let`）
  let fr = frame(0);
  let cols = fr.cols;
  let top = fr.top;
  const pitchOf = () => (cols ? cols.colW + cols.gap : 0);
  const colLeftOf = (col: number) => (cols ? cols.left + col * pitchOf() : 0);
  /** 这一件在「那一格」里能用多宽。**只收不放**。
   *
   *  · **分栏页**：收进栏宽（`frameOf` 给了 `clampW`）—— 一个件宽过栏就是「超出栏的内容」，
   *    渲染时会被纸裁掉，只能收。
   *  · **单栏页**：一个字都不收（`cols === null`）：用户口径 2026-10-12「分栏要和单栏一样的逻辑…
   *    不要有特殊处理」—— 单栏页上画一个比版心还宽的框本来就不夹。
   *  ⚠️ **它不管撑满** —— 撑满是「独占一行的件拉成整格宽」，见下面落位那一段。 */
  const widthIn = (el: ICanvasEl) => (fr.clampW === true && cols ? Math.min(el.w, cols.colW) : el.w);
  /** 宽定成 `w` 之后这一件多高：**图等比缩**（收窄缩高，撑满时放大也是同一条 ——
   *  不这样撑满会把图压扁），别的型原样（字块重排一行就行，表格/容器的高是别人算的）。 */
  const heightInW = (el: ICanvasEl, w: number) => {
    // 🔴 **高被百分比接管了就不按宽缩**（`autoH === 'pct'`）：那个高由 `pctSizedEl` 乘出来，
    //    再按宽缩一次就成了「用户填 50% 得到 25%」。与上面那一档 `'manual'` 的豁免同一条
    //    （两处漏一处就是「竖排保住了、横排越拖越小」那种只在一半场合复现的毛病）。
    if (autoModeOf(el.autoH) === 'pct') return el.h;
    if (el.w <= 0 || el.kind !== 'image' || w === el.w) return el.h;
    return Math.max(1, Math.round((el.h * w) / el.w));
  };
  const heightIn = (el: ICanvasEl) => heightInW(el, widthIn(el));
  /** **基线网格**：行起点向上取整到网格线（0 / 缺省 = 原样）。 */
  const snapY = (y: number) => (fr.grid && fr.grid > 0 ? fr.top + Math.ceil((y - fr.top - 1e-6) / fr.grid) * fr.grid : y);
  /** 这一格**横向**的左缘与宽（不分栏时就是整个版心/容器内宽）。 */
  const cellLeftOf = (c: number) => (cols ? colLeftOf(c) : fr.left);
  const cellWOf = () => (cols ? cols.colW : fr.width);
  /** 交叉轴对齐时整行的横向偏移（`'stretch'` 与 `'start'` 都是 0 —— 一个拉宽一个贴左缘）。 */
  const alignOff = (cellW: number, rowW: number) =>
    fr.align === 'center' ? Math.max(0, (cellW - rowW) / 2) : fr.align === 'end' ? Math.max(0, cellW - rowW) : 0;
  /** 这一行**按「撑满」拉宽**吗（独占一行 + 本层是「撑满」那一档，或本层是**格子**里的
   *  **文字件** —— {@link PackFrame.fillAlways}：格的 `align` 2026-10-11 起只管
   *  **格里的字**，不再是「要不要拉满」的开关）。
   *
   *  🔴 **三条豁免**：「宽＝适应内容」的件（自适应宽的定义就是「贴着最宽那一行」，再拉满
   *  等于白算）、**「宽＝撑满剩余」的件**（`autoW: 'fill'` —— 它**不走这一条**：见下面
   *  `fillShift` 与落位那一段，它要的不是「整格宽」而是「从自己到右边第一件/格右缘」）
   *  与 **`free`（自由）那一档**（各件保留自己的 `w` —— 拉宽就不是自由了；那一档给的
   *  `fillAlways` 是恒 `false`，这里再挡一道，免得哪天 `fillAlways` 的判法变了把它漏过去）。
   *  ⚠️ 容器内 `packGrid` 那一路有自己的一份（那边是**槽**，不是行），别按名字找它。 */
  const stretches = (el: ICanvasEl, alone: boolean) =>
    fr.free !== true &&
    autoModeOf(el.autoW) === null &&
    (fr.align === 'stretch' || (fr.fillAlways === true && el.kind === 'text')) &&
    alone;
  /** 一件**现在**落在第几栏（按它的 `x` 判）。分栏里「同一行」必须同栏 —— 见下面那处。 */
  const colOfX = (x: number) => (cols ? colIndexOf(x, cols) : 0);

  /** 一条「通栏带」的宽 = 这一页的整个版心（分栏时跨栏件铺满它） */
  const spanWidth = () => (cols ? cols.count * cols.colW + (cols.count - 1) * cols.gap : 0);
  /** 换到第 `p` 页：**重新问它自己的框架**（版心/栏都可能与上一页不同） */
  const gotoPage = (p: number) => {
    page = p;
    fr = frame(p);
    cols = fr.cols;
    top = fr.top;
    cursor = top;
    sectTop = top;
    colBottom = new Array(cols?.count ?? 1).fill(top) as number[];
  };

  let page = 0;
  let col = 0;
  let cursor = top;
  let reach = top; // 排完之后内容到哪儿了（块据此撑高）
  let bandTop = top; // 「先横后竖」时这一条**行带**的顶
  let bandH = 0; // 以及它的高（取带内最高的那件）
  /** **本段（一条栏流）的顶**：跨栏带之后另起一段，各栏都从这儿起排 */
  let sectTop = top;
  /** **每一栏排到哪儿了** —— 跨栏带要落在「本段最高的那一栏」底下（不然会压在前一栏的内容上） */
  let colBottom: number[] = new Array(cols?.count ?? 1).fill(top);
  for (let i = 0; i < els.length; ) {
    // **按「行」排**：同行的几件整行一起走，行内各自保持原来的相对位置
    // （不然「姓名：____」那种并排的两件会被拆成两行 —— 见 `sameRow`）
    // ⚠️ `fr.noParallel` 一来就**逐件成行**（格子里的竖排/横排）：见 `PackFrame.noParallel`
    // 🔴 **认行只看横向**（2026-10-16）：横向不叠就是并排。纵向那半条（「压上这条行带」）连同
    //    它的容差一起撤了 —— 低的件不必再靠容差挤进这一行，它是**升**上来的（见 `sameRow`）。
    const row = [els[i]];
    let minX = els[i].x;
    let maxR = els[i].x + widthIn(els[i]);
    const col0 = colOfX(els[i].x);
    let j = i + 1;
    // 🔴 **跟这一行已经收进来的每一件比**（2026-10-16，用户：「为什么有些会重叠」）：
    //    从前只跟**行首那一件**比横向 ⇒ 「各自都不跟行首叠、彼此却叠着」的两件照样被并成一行。
    //    那时行内各保各的 `y` 偏移，叠着不显眼；现在整行贴顶 ⇒ 当场叠成一团（真机截图：
    //    三张二维码，第 2、3 张压在一起）。并排的定义本来就该是「跟这一行的**谁**都不叠」。
    while (
      j < els.length
      && !els[j].spanning
      && !fr.noParallel
      // 🔴 **「两端撑满」的件独占一行**（2026-10-17）：它跟别人并排时，可用区会被邻居分走，
      //    挤到最后只剩 1px（`availSpanOf` 两头一夹）—— 而 `autoH:'content'` 按 1px 量高，
      //    每个字一行、高二百多像素，整栏中间一大块空白（真机：「中间还残留这种没有流动」）。
      //    独占一行 ⇒ 它拿到整条带宽；并排的几件各自成行（整理本来就是把版面线性化）。
      && autoModeOf(els[j].autoW) !== 'span'
      && autoModeOf(row[0].autoW) !== 'span'
      && row.every((m) => sameRow(m, els[j]))
    ) {
      if (cols) {
        // 🔴 分栏下「同一行」只多一条：**同一栏**。少了它，第 1 栏右边一件、第 2 栏左边一件
        //    会被并成一行（跨栏拖走）。
        //  ⚠️ 从前这里还有**第二条** ——「**整行不宽于一栏**」。2026-10-12 按用户口径
        //    （「分栏要和单栏一样的逻辑…不要有特殊处理，分栏后里面的组件需要保持和单栏那样」）
        //    **拿掉了**：单栏页上手摆的一排**本来就允许比版心宽**（`sameRow` 从不量版心宽），
        //    凭什么切到两栏就要把它拆成上下两行？代价如实记着：那一排比栏宽时，末尾那几件会
        //    **伸到后一栏的地界**上 —— 与「在单栏页上画一排比版心还宽的件」是同一件事，
        //    不再两套脾气。
        if (colOfX(els[j].x) !== col0) break;
      }
      row.push(els[j]);
      minX = Math.min(minX, els[j].x);
      maxR = Math.max(maxR, els[j].x + widthIn(els[j]));
      j += 1;
    }
    /** **独占一行的件**：撑满那一档只认它（并排的一行豁免 —— 见 `packRows` 的头注）。 */
    const alone = row.length === 1 && !row[0].spanning;
    /** **「撑满」这一趟认的挡路件**（2026-10-16 用户：「宽高撑满都是可用空间，这个一定要统一」）
     *  —— 名单只有三路，别的**一个都不算**：
     *  · **已经落位的**：取这一趟排出来的**落点**（模型里那份是上一版的），而且**只算同一页**的
     *    —— 别的页上的件在模型里可能正好落在这一件的带子里，拿它当挡路件就是**撞鬼**
     *    （真机读数：某件明明单独占着第 3 页，却被第 1 页那几张图在模型里的 `y=773` 挡在 701）；
     *  · **钉住的 / 覆盖件**（`fr.fixed`，按页给）：不参与纵排，模型坐标就是它现在的位置；
     *  · **本行里还没落位的邻居**：`x`/`w` 取模型里的，`y` 取**本行这个 `cursor`** —— 它们马上落在
     *    这一行上，拿模型里的旧 `y` 去判「纵向压不压得上」会一次都判不过（真机读数：`甲@y400`
     *    对上本行 `cursor=56` ⇒ band 不成立 ⇒ 撑满冲过去压住邻居）；
     *  · **其余一律不算**：参与纵排、还没落位、又不在本行的那些，最后都在这一件**下面**（或别的
     *    页上）—— 拿模型里的 `y` 当挡路件两边都会错：该挡的没挡上（撑过去压住它），
     *    不该挡的挡上了（缩到内容高以下，当场裁字）。 */
    const blockersOf = (id: string): FillRect[] => {
      const out: FillRect[] = [];
      for (const o of [...els, ...(fr.fixed ?? [])]) {
        if (o.id === id) continue;
        const p = placed.get(o.id);
        if (p) {
          if (p.page === page) out.push({ id: o.id, x: p.x, y: p.y, w: p.w, h: p.h });
          continue;
        }
        if (row.some((r) => r.id === o.id)) out.push({ id: o.id, x: o.x, y: cursor, w: o.w, h: o.h });
        else if ((fr.fixed ?? []).some((f) => f.id === o.id)) out.push({ id: o.id, x: o.x, y: o.y, w: o.w, h: o.h });
      }
      return out;
    };
    /** **「宽＝两端撑满」落在哪儿**（`availSpanOf`：两条边各吃到那一侧第一个挡路的件）。
     *  🔴 **行高那一笔与落位那一笔共用这一份**（见下面 `rowH` 那条注释）：图撑宽之后**高按比例长**
     *  —— 行高若按旧宽估，撑完的高就没进排版的那笔账（真机读数：一张图撑满版心 668 宽之后高也
     *  成了 668，而排版器仍按 119 记它 ⇒ 当场压住下面两件、还赖在本页不翻页）。 */
    const spanBoxXOf = (el: ICanvasEl): { x: number; w: number } => {
      // 🔴 **按「游标现在站的这一栏」量**（不是件的模型 `x` 判出来的那一栏）：
      //    多栏页上内容会自动流进左边的栏（见下面 `rowShift`），件的模型 `x` 可能还停在
      //    它画的那一栏；按旧 `x` 量出来的 span 会落在错的栏里。
      const bandLo = cols ? colLeftOf(col) : fr.left;
      const bandHi = bandLo + (cols ? cols.colW : fr.width);
      const s = availSpanOf(
        blockersOf(el.id),
        { id: el.id, x: el.x, y: cursor, w: el.w, h: heightIn(el) },
        'x',
        { lo: bandLo, hi: bandHi },
      );
      const raw = Math.max(1, Math.round(s.hi - s.lo));
      // 🔴 **文字**的下限取**它自己那一行要多宽**（`textWidthPx`，硬换行原样、不按框宽折），
      //    再夹进这一栏的带宽 —— 短标题不会因为邻居挤压变成一条竖线（2026-10-17 真机：
      //    1px 宽 + `autoH:'content'` ⇒ 每个字一行、高 222px，整栏中间一大块空白）。
      //  ⚠️ **这条下限只给文字**：表格/图片的 `w` 是它们自己的尺寸，切换到多栏时
      //    `span` **该缩就缩**（从前一刀切地「只长不缩」⇒ 表格保持单栏时代的 1475 宽，
      //    横穿两栏、压住右栏的内容）。
      const natural = el.kind === 'text'
        ? Math.min(Math.round(bandHi - bandLo), Math.max(el.w, textWidthPx(el.text, textSizeOf(el), el.ls ?? 0)))
        : null;
      if (natural !== null && raw < natural) return { x: el.x, w: Math.max(1, Math.round(natural)) };
      return { x: Math.round(s.lo), w: raw };
    };
    // 🔴 **撑满要先把行高算准**：图撑宽之后高是按比例长的，而行高是在这之前量的 ——
    //    不补这一刀，第一趟排出来的 `y` 是按旧高算的、第二趟才对 ⇒ 「连跑两次结果不变」当场破。
    //    （非图不必补：它们的 `h` 与宽无关，`heightInW` 原样返回。）
    //  ⚠️ 「撑满剩余」那一档的件按**格宽**估它撑完有多高：它真实拿到的是「到右边第一件为止」，
    //    比格宽窄 ⇒ 这一刀只会**估高**（安全方向）。面板不给图开这一档，所以这条几乎撞不上。
    //  🔴 **「两端撑满」那一档按它**真**拿到的那个宽估**（`spanBoxXOf`，与落位同一份算式）
    //    —— 这一档面板上给图开着，而且它拿到的宽往往比格宽**窄**（旁边有邻居）⇒ 按格宽估会**估高**、
    //    按旧宽估会**估矮**，两种都会让行高对不上。
    const rowH = Math.max(
      ...row.map((el) => heightIn(el)),
      stretches(row[0], alone) ? heightInW(row[0], cellWOf()) : 0,
      ...row.map((el) => (autoModeOf(el.autoW) === 'fill' ? heightInW(el, cellWOf()) : 0)),
      ...row.map((el) => (autoModeOf(el.autoW) === 'span' ? heightInW(el, spanBoxXOf(el).w) : 0)),
    );
    const rowW = maxR - minX;

    // **保持同页**（用户口径 2026-10-19）：这一组的**第一行**进来时先量整组高度；
    // 剩余空间放不下就整组挪到下一栏 / 下一页，别把它从中间拆开。
    // ⚠️ 组比一整页还高时只挪这一次，后面仍会按普通规则拆（否则会无限翻页）。
    const group = els[i].keepTogether;
    if (group && (i === 0 || els[i - 1]!.keepTogether !== group) && !fr.noPaging) {
      let need = 0;
      let n = 0;
      for (let k = i; k < els.length && els[k].keepTogether === group; k += 1) {
        need += heightIn(els[k]);
        n += 1;
      }
      need += Math.max(0, n - 1) * fr.gap;
      if (fr.limit !== null && cursor > sectTop && cursor + need > fr.limit) {
        if (cols && cols.flow === 'vertical') {
          colBottom[col] = cursor;
          col += 1;
          if (col >= cols.count) {
            col = 0;
            gotoPage(page + 1);
          }
          cursor = sectTop;
        } else {
          col = 0;
          bandTop = top;
          gotoPage(page + 1);
        }
      }
    }

    // **跨栏带**（`spanning`）：这一件横跨整个版心（标题 / 答题卡那种大表）—— 它天然不属于任何一栏。
    //  落下之后**另起一段**：从它下面开始，栏重新从第 1 栏排 —— 与 Word 的「连续分节」一个意思
    //  （通栏的标题在上、两栏的正文在下）。
    //  ⚠️ 只用**先竖后横**那一档：横向流向里「一行的几格」是一个整体，塞一条通栏带没有位置可言。
    if (cols && cols.flow === 'vertical' && els[i].spanning) {
      const el = els[i];
      let y = Math.max(cursor, ...colBottom); // 本段最高那一栏的底（页首时就是版心顶）
      // 放不下就整条带进下一页（**不清 `sectTop`**：带子不翻页，新页仍是同一段的续）
      if (fr.limit !== null && y > top && y + rowH > fr.limit) {
        gotoPage(page + 1);
        y = top;
      }
      const bandW = Math.round(spanWidth());
      placed.set(el.id, {
        page,
        y: Math.round(y),
        x: Math.round(cols.left),
        w: bandW,
        // 图跟着通栏宽等比缩（文字/表格保持自己的高）
        h: heightInW(el, bandW),
      });
      sectTop = y + rowH + fr.gap;
      cursor = sectTop;
      col = 0;
      colBottom.fill(sectTop);
      reach = Math.max(reach, y + rowH);
      i += 1;
      continue;
    }

    // 装不下就进下一栏 / 下一页。⚠️ **这一栏还没放过东西时不进**（`cursor > sectTop`）——
    // 否则「一行比整页还高」会把第一栏空出来、内容从第 2 栏才开始。
    // 一行只判一次 ⇒ 也不会死循环；比一栏还高的那一行就让它溢出去。
    if (fr.limit !== null && cursor > sectTop && cursor + rowH > fr.limit) {
      if (cols && cols.flow === 'vertical') {
        // 先竖后横：**进下一栏**（栏也满了才进下一页）
        colBottom[col] = cursor; // 记下这一栏排到哪儿了（跨栏带要用）
        // 🔴 **`noPaging` 且已经是最后一栏 ⇒ 不换栏、也不翻页**：就接着往下堆
        //    （容器没有下一页，翻出去只会与第 1 栏叠在一起 —— 见 `PackFrame.noPaging`）。
        if (!(fr.noPaging && col >= cols.count - 1)) {
          col += 1;
          if (col >= cols.count) {
            col = 0;
            gotoPage(page + 1); // 新的一页 = 新的一段，而且是**它自己**的版心与栏
          }
          cursor = sectTop; // 各栏都从**本段顶**起排（本段顶可能被通栏带压到下面）
        }
      } else {
        // 先横后竖（或不分栏）：这一条「行带」放不下了 ⇒ 整条进下一页
        col = 0;
        bandTop = top;
        bandH = 0;
        gotoPage(page + 1);
      }
    }
    // 横向：**整行挪进这一格**，行内保持彼此的相对位置。
    // ⚠️ 偏移量是**相对格左缘**量的，而且**收进格内**（`clamp`）——
    // 这两个字是「连跑两次结果不变」的来源：第 k 格的东西量出来必然 ≥ 0，
    // 超出格宽的又必然落到同一个上界（幂等靠的是「投影」而不是「记住原来的数」）。
    // 🔴 **撑满/居中/靠右/靠左**（`align`）只在**独占一行**时改这个偏移：并排的一行照旧走投影
    //   （那一行的宽是两件自己决定的，拉宽/居中都会把行内相对位置弄丢）。
    //   ⚠️ 独占一行时**四档一视同仁**：左也是「贴格左缘」（`alignOff` 对 `'start'`/`'stretch'` 都给 0）。
    //   从前「左」在这一支上走的是下面的投影 ⇒ **保留各件原来的 `x`**，而那本是**自由**档的语义
    //   （见上面 `'stack'` 那一段）—— 摆在「左」上就表现为**点了没反应**：
    //   格子与分栏页里「居中/靠右都动、唯独左不动」（用户口径：合并格的对齐「有些不生效」）。
    //   🔴 **2026-10-11 第二轮**：那条老出口最后剩的那一处（**不分栏的页面**，一个 `: 0`）也
    //   按用户口径拆掉了（「版式的左对齐不生效」）—— 于是**四档在两层的每一处都一视同仁**，
    //   全仓再没有「左 = 不动」这条路；要「各件保留自己的 `x`/`w`」走的是**排布那一档「自由」**
    //   （`fr.free`，见 {@link PackFrame.free}）。那一处「一字不动」的旧语义按用户口径
    //   **迁移**进了 `layout: 'stack'`（见 `migrateCanvasModel`），存量文档的版面一个像素不变。
    const cellW = cellWOf();
    const cellLeft = cellLeftOf(col);
    // 🔴 **多栏页：内容始终是流动的、左栏有位置就先填左栏**（用户口径 2026-10-17：
    //    「如果多栏，左栏有位置，内容应该自动流动」＋「始终要保持流动状态，不管人工，还是一键整理」）。
    //    页面是自由档 ⇒ `x` 本来是用户画的；但**多栏这一档下，栏是流的一部分**：
    //    这一行如果画在**别的栏**（后面一栏 / 前面一栏溢出来的），整行挪进游标这一栏 ——
    //    **行内相对位置原样保留**（并排的「姓名：___」不会散）。已经在这一栏里的行一个像素
    //    不动（栏内手动缩进/居中照旧）。挪的是落点，会被写回模型 ⇒ 下一趟它就在这一栏里，幂等。
    //    ⚠️ 只在页面级、先竖后横那一档：「先横后竖」本来就给 `x`（见 `slotGivesX`），
    //    格子里那一层由 `noParallel` 挡掉。
    const rowOwnCol = cols && cols.flow === 'vertical' && !fr.noParallel ? colOfX(row[0].x) : -1;
    const rowShift = rowOwnCol >= 0 && rowOwnCol !== col ? colLeftOf(col) - minX : 0;
    const stretch = stretches(row[0], alone);
    /** **横向流向（「一件一格，从左流向右」）那一档：格给 `x`** —— 那是这一档的**全部意义**
     *  （件按阅读序落进第 1、2、3…格）。🔴 它要在 `free` 之上**单独放行一次**：页面 2026-10-12 起
     *  恒 `free`（见 {@link PackFrame.free}），不放行这一档就一起没了 —— 件全堆在用户画的 `x` 上，
     *  「从左流向右」成了「哪儿都不去」。
     *  ⚠️ **先竖后横**那一档不在这儿给 `x`：它由下面 `rowShift` 把**不在当前栏**的行整行挪进来
     *  （已经在本栏的行保留自己的 `x`，栏内缩进/居中照旧）。 */
    const slotGivesX = fr.free === true && cols !== null && cols.flow === 'horizontal';
    // 🔴 **铺满的件不再算 `alignOff`**：它拿到的是整格宽（`w = cellW`），再按「槽内居中」
    //   挪一下就成了「400 宽的框从 150 起」—— 右半截伸出格右缘。
    //   2026-10-11 之前这里撞不上：`stretch` 只与 `align: 'stretch'` 同时为真，而那一档
    //   `alignOff` 本来就给 0；现在**文字件在左/中/右三档里也铺满**了（`PackFrame.fillAlways`），
    //   「铺满 + 居中」这个组合头一次出现。
    // 🔴 **识别分栏页：整行越出这一栏 ⇒ 整行挪回栏左缘**（用户口径 2026-10-18：
    //    「先竖后横，顺序排好自动流动」）。识别件带着原图的居中 x（比如第二页那张统计表
    //    x=593、宽 474，栏是 56..762），不挪的话它会横跨到下一栏、看着像「卡在中间」。
    //    只有真的越界才挪：栏内的缩进/居中照旧。
    const fitShift = fr.free === true && fr.clampW === true && cols && cols.flow === 'vertical'
      && (minX + rowShift < cellLeft - 0.5 || maxR + rowShift > cellLeft + cols.colW + 0.5)
      ? Math.round(cellLeft - (minX + rowShift))
      : 0;
    const shift = fr.free !== true || slotGivesX
      ? cellLeft + (alone ? (stretch ? 0 : alignOff(cellW, rowW)) : clampNum(minX - cellLeft, 0, Math.max(0, cellW - rowW))) - minX
      : 0;
    /** 行内每件的**左缘**：按它在行里的原偏移摆（不是都贴到行首 —— 那样并排的两件会
     *  叠在一起），再整体加上 `shift`（容器里的落位）、`rowShift`（多栏页挪进当前栏）
     *  与 `fitShift`（识别分栏页越界的整行拉回栏左缘）。
     *  🔴 **「撑满剩余」那一档不吃 `shift`**（它保持自己那个 `x`，只往右铺 —— 见
     *  `i-canvas-cell-layout.spec.ts` 那条「manual 与 fill 不是一档」）；但**吃 `rowShift`**：
     *  多栏页整行挪进当前栏时，「自己那个 `x`」就是挪过来的那个数，不能留在原来那一栏。 */
    // **基线网格**：这一行的起点吸到网格线（行高本身不动；行高是网格整数倍时基线自然齐）
    cursor = snapY(cursor);
    const lefts = row.map((el) =>
      Math.round(el.x + (autoModeOf(el.autoW) === 'fill' ? rowShift + fitShift : shift + rowShift + fitShift)),
    );
    for (let k = 0; k < row.length; k += 1) {
      const el = row[k];
      let x = lefts[k];
      let w = stretch ? cellW : widthIn(el);
      if (autoModeOf(el.autoW) === 'span') {
        // 🔴 **两端撑满＝「可用区」那两截剩余**（2026-10-16 用户：「两端撑满不正确，要撑满两端剩余的」
        //    → 追问后选定「**不挪它，两头各自长**」）：**不把它拉到栏/版心那一缘**，而是从它自己
        //    那两条边往两头各长出去 —— 长到「那一侧第一个挡路的件」为止，两侧都没件才长到那一缘
        //    （`availSpanOf`，与高那一轴、与「撑满剩余」**同一份算式**）。
        //    ⚠️ 老规矩（`x = colLeftOf(...)`、`w = 整栏宽`）在**旁边有件时会冲过去压在邻居身上**
        //    —— 那正是「不正确」的现场。
        // ⚠️ 这一份与上面 `rowH` 读的**是同一个函数**（`spanBoxXOf`）：图撑宽之后高按比例长，
        //    行高那一笔必须先知道它撑完多宽（`rowH` 那条注释）。从前这里自己算一份、行高那份
        //    还按旧宽估 ⇒ 图撑完压在下面那件上，而排版器以为这一行没那么高。
        const at2 = spanBoxXOf(el);
        x = at2.x;
        w = at2.w;
      } else if (autoModeOf(el.autoW) === 'fill') {
        // 🔴 **从自己往右吃到「右边第一个挡路的件」，没有就吃到这一格的右内缘。**
        //    「挡路的」= **同一行里落在自己右边**的那几件 —— 用的就是排版自己认出来的那一行
        //    （`sameRow`：纵向压得上、横向挨着），与用户看到的那一行是同一把尺子。
        //    ⚠️ 只认**同一行**：不在同一行（纵向压不上，或者横向本来就叠着）的件不算挡路 ——
        //    「行」是这一族唯一的「旁边」概念，跨行自己造一套判据就是第二个真相。
        //    （**唯一的例外**是下面那一份 `fr.fixed`：那些件压根不进排版器，「行」对它们不存在。）
        //  🔴 **认的那一格是「件自己站的那一栏」**（按它的 `x` 判，`colOfX`），不是「流游标现在
        //     走到的那一栏」：页面 2026-10-12 起恒 `free`，`x` 归用户 ⇒ 两者可以不一致，
        //     而拿游标那一栏去夹，症状就是**把件往左拖过栏界时被弹回栏左缘**
        //     （与单栏页上「撑满剩余的件被弹到版心左缘」是同一个 bug，只是那一格换成了栏）。
        //    ⚠️ 判栏用的是**它落位的那个 `x`**（此时 `x` 已经是 `lefts[k]`），不是模型里那个
        //     `el.x`：横向流向那一档里件会被挪进游标那一格（`slotGivesX`），那时「它自己那一栏」
        //     就是**落进去的那一格** —— 拿模型坐标问会问出一个它已经不站的地方。
        //     自由档里两者本来就相等（`shift === 0`），所以这一句在两种情形下都是同一件事。
        const ownLeft = cols ? colLeftOf(colOfX(x)) : fr.left;
        const ownW = cols ? cols.colW : fr.width;
        x = Math.max(x, Math.round(ownLeft)); // 不许伸到这一格的左内缘外面
        // 🔴 **这一夹还可能把它推进「同一行左边那个邻居」的框里**（第七十轮实测逮到的）：
        //    那一件的 `x` 画在版心外（`x=0`）、这一件被夹到版心左缘 56 —— 正好落进邻居的框，
        //    于是**排出来的两件横向叠着**，而「横向叠着=不同行」⇒ **第二趟分组变样**、
        //    `reflow` 不再幂等（真机症状：画完这一下，下一次重排版面自己跳一格）。
        //    这里再让一次：落在谁身上就贴到谁的右缘 —— 与「撑满不能挤掉」同一个口径，
        //    也让「同一行里横向不重叠」这条**排出来的结果**继续成立（分组那半条读的就是它）。
        //    ⚠️ 邻居是**「撑满剩余」**时这里量的是它**模型里**那个 `w`（那件自己还没落位）——
        //    两件「撑满剩余」挤在同一行、又要这一夹才碰得上，是个角落；先不追求逐位精确。
        for (let q = 0; q < row.length; q += 1) {
          if (q === k) continue;
          const l = lefts[q];
          if (l <= x && l + widthIn(row[q]) > x) x = l + widthIn(row[q]);
        }
        let right = Math.round(ownLeft + ownW);
        for (let q = 0; q < row.length; q += 1) if (q !== k && lefts[q] > x) right = Math.min(right, lefts[q]);
        // 🔴 **再让一次「钉住的 / 覆盖件」**（`fr.fixed`，用户口径 2026-10-11：「宽高 的撑满不能
        //    挤掉右侧或下方」⇒ 追问钉死「碰到件就停，两轴对称」）：它们**不参与纵排**，模型坐标
        //    就是屏幕上那个位置，撑满吃过去就是当场把它们盖掉。
        //    ⚠️ 参与纵排的件**一个都不往里传**：并排一行里除了自己谁都不占这条带，跨行的件会被
        //    排到下一行去（本来就不在自己旁边）—— 把它们的模型坐标传进来只会量出「上一版排版
        //    留下的旧位置」，让这一档变成看运气的事。
        const span = fillSpanOf(
          { id: el.id, x, y: Math.round(cursor), w: el.w, h: heightIn(el) },
          fr.fixed ?? [],
          { right, bottom: 0 },
          { w: true, h: false },
          () => el.h,
        );
        w = Math.max(1, span.w);
      }
      // 🔴 **「宽＝手工」那一档：这一夹**不许**顺带改高**（2026-10-11 第八十二轮，真机上量出来的）。
      //    容器（格子）比用户拖出来那个宽**窄**时，`w` 被夹回来（**只有容器夹** —— `PackFrame.clampW`）、
      //    而 `h` 仍按**用户拖出去的那个宽**等比缩 —— 方向是反的：**往右拖，图反而变小**。
      //    真机读数（格子内宽 335、图原本撑满整格）：拖右边一次 215 → 158、再拖一次 158 → 116，
      //    每趟恰好 ×335/455 —— 拖两次就成了一条缝，而屏幕上、控制台里一个错都不报。
      //    `'manual'` 的意思就是「这两个数是用户亲手定的，引擎别碰」（与 `autoSizedEl`
      //    那句「只长不缩」同一条口径）。`w === el.w` 时 `heightInW` 本来就原样返回，
      //    所以这一句只对「被夹过」的那些件生效；`'fill'`（撑满剩余）与「撑满」都不受影响
      //    —— 后者的 `stretches` 要求 `autoW === null`，本来就与这一档互斥。
      const h = autoModeOf(el.autoW) === 'manual' ? el.h : heightInW(el, w);
      // 🔴 **「高＝两端撑满」不在这一趟**（2026-10-16 用户：「尺寸中高度也添加两端撑满」＋「碰到其它
      //    元件就停止，没有元件就是撑满版心」＋「不要挤走任何东西，只撑可用空间」）：它搬去了
      //    `reflowOnce` **尾趟那道 4 轮不动点**，与「高＝撑满剩余」同一份可用区算式（见那边的注释）。
      //    不能留在这里的两条理由：
      //    · **手上没有这一件的最终高**：`rowH` 在落位**之前**就算好了（`cursor += rowH + fr.gap`）
      //      ⇒ 在这儿撑高，要么被下一行压住、要么得把下一行挤走 —— 用户的口径恰恰是**不许挤走**；
      //      尾趟改了高会**重排**，下面的件自己顺下去，那才是对的。
      //    · **挡路件取不到**：这一趟只认得「已落位的」与「本行的邻居」，还没落位的那些只有模型坐标
      //      ⇒ 拿它当挡路件会撞见一群幽灵（真机读数：一件明明单独占着第 3 页，却被第 1 页那几张图
      //      在模型里的 `y=773` 挡在 701；另一件被 `y=648` 的幽灵缩到 32，**比它自己的内容高 48
      //      还矮** ⇒ 当场裁字 —— 那一支连地板都没有）。
      // 🔴 **上一栏排满、这一件其实是「溢出来的」**：页面是**自由**档（`x` 归用户），栏游标
      //    已经走到下一栏，可它的 `x` 还停在**上一栏** —— 落下去就是两栏内容叠在一起（真机：
      //    A3 横排两栏、全部 `x=56`，第 25 件起整片压在栏一上，用户报「整理后有重叠」）。
      //    判据只认「它自己那一栏在游标**左边**」：自由页上 `x` 归用户，**右边**那一栏的件
      //    （先竖后横、列二还没轮到时）照旧留在自己那一栏，一个像素都不挪。
      //    ⚠️ 挪的是**落点**（会被 `reflow` 写回模型）⇒ 下一趟它已经在栏二里，幂等。
      // 行的整体横挪已经在 `lefts` 里做掉了（`shift` + `rowShift`）；这里不再逐件挪 ——
      // 逐件挪会把并排两件的相对间距压没（「姓名：___」会叠在一起）。
      placed.set(el.id, {
        page,
        y: Math.round(cursor),
        x,
        w: Math.round(w),
        h,
      });
    }
    if (cols && cols.flow === 'horizontal') {
      // **先横后竖**：这一件放进第 `col` 栏，然后往右走一格；一行的栏用完了才往下走一行。
      // 往下走多远用**这一条行带里最高的一件**（`bandH`）—— 用最后一件的高度会让
      // 高矮不齐的一行把下面那条带压上来。
      bandH = Math.max(bandH, rowH);
      col += 1;
      if (col >= cols.count) {
        col = 0;
        cursor = bandTop + bandH + fr.gap;
        bandTop = cursor;
        bandH = 0;
      }
    } else {
      cursor += rowH + fr.gap;
      // 这一栏排到哪儿了（跨栏带与「换到后面那一栏」两处都读它）
      if (cols) colBottom[col] = Math.max(colBottom[col] ?? top, cursor);
    }
    reach = Math.max(reach, cursor - fr.gap);
    i = j;
  }
  return { placed, bottom: reach, pages: page + 1 };
}

function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/* -------------------- 断流：把阅读序按「从这里另起一页」切成段 -------------------- */

/** 把**阅读序**按 `breakBefore` 切成几**段**：每一段都从「新的一页」开始排。
 *
 *  每一段至少有一件（**不留空段** —— 空段在下面会白白吃掉一页纸）。
 *
 *  🔴 **整条流的第一件的标记当没有**：它本来就落在第 1 页的页顶，认了它这一段就成「从第 2 页起」
 *  ⇒ 凭空多一张**空白首页**。右栏那颗开关在这一档也是置灰的（否则就是「点了没反应」）。
 *  ⚠️ **连续两件都带标记** ⇒ 两段各一件 ⇒ 两件**各起一页**，中间**不插**空白页（与 Word 一致）。
 *  ⚠️ 只有「整条流一件都没有」时返回的是一个空段（那时本来也排不出东西）。
 */
export function segmentsOf(members: readonly ICanvasEl[]): ICanvasEl[][] {
  const segs: ICanvasEl[][] = [];
  let cur: ICanvasEl[] = [];
  for (const el of members) {
    // `cur.length > 0 || segs.length > 0` ⇒ 前面**已经有件**了，这一刀才是真断流（首件不算）
    if (el.breakBefore === true && (cur.length > 0 || segs.length > 0)) {
      segs.push(cur);
      cur = [];
    }
    cur.push(el);
  }
  segs.push(cur);
  return segs;
}

/** **按段排**（{@link segmentsOf} 切出来的那几段）：每段都从**新的一页**起排，而且是**顺延**的。
 *
 *  🔴 **顺延 ＝ 真·分页符**（用户口径 2026-10-12：「前面装不下就自动加页、断流页跟着往后挪」）：
 *  第 n 段**不是**回到第 1 页重排，而是接着上一段用掉的那几页往后（`start += r.pages`）。
 *  段的**局部页号 + `start` ＝ 全局页号** —— 于是 `columnsOf` / `contentGeometryOf`
 *  （**每页自己的栏与版心**）一个字都不用改就按全局页生效。
 *
 *  ⚠️ **只有一段时与 `packRows` 逐位相同**（`start = 0`）：整条流一个标记都没有的那一档
 *  就是从前那一趟 —— 既有那一批 flow 用例正是这一条的天然阴性对照。
 *  ⚠️ 返回的 `bottom` / `pages` 就是**最后一段**的那两个数（与 `packRows` 同一个含义）：
 *  前几段用掉几页已经折进 `start` 里了（`pages` ＝ 各段页数之和）。
 */
function packAcrossSegments(
  members: readonly ICanvasEl[],
  frame: (page: number) => PackFrame,
): { placed: Map<string, Placement>; bottom: number; pages: number } {
  const placed = new Map<string, Placement>();
  let start = 0;
  let bottom = 0;
  let pages = 1;
  for (const seg of segmentsOf(members)) {
    // 🔴 段内问的是**全局第 `start + p` 页**的框架（版心 / 栏 / 段间距都可能与上一页不同）
    const r = packRows(seg, (p) => frame(start + p));
    for (const [id, at] of r.placed) placed.set(id, { ...at, page: at.page + start });
    bottom = r.bottom;
    start += r.pages;
    pages = start;
  }
  return { placed, bottom, pages };
}

/* ------------- 盒内流（表格的每一格 —— 从前是「容器」，模型里的 `block`） ------------- */

/** 一件的落点（`packRows` / `packGrid` 同一个形状）。 */
type Placement = { page: number; y: number; x: number; w: number; h: number };

/** **均分 N 栏时一栏多宽**。
 *
 *  🔴 **地板是 1，不是页面级那个 `max(40, …)`**（[i-canvas-geometry.ts](i-canvas-geometry.ts)
 *  的 `columnsOf`）：按这个式子 `N*colW + (N-1)*colGap ≤ 内宽` **按构造成立**
 *  （`floor` 只会让余数更小），于是**再多列也永不溢出容器** —— 用户口径 2026-10-10「列数不限」。
 *  套上 40 的地板，N 一大就 `N*40 > 内宽`，子件**静默**伸出容器右缘（纸面再裁一刀，屏幕上什么都不报）。
 *  ⚠️ 窄了不会出事：字自己折行、`hug` 把容器的高长上去 —— 这套本来就在跑。
 *  ⚠️ **用 `floor` 不用小数**：落位时 `x`/`w` 都要 `Math.round`，栏宽带小数会让最右一栏多出
 *  半像素，「逐件量 `x + w ≤ 内宽`」那条验收就得靠容差解释了。 */
function colWidthIn(innerW: number, count: number, colGap: number): number {
  return Math.max(1, Math.floor((innerW - (count - 1) * colGap) / count));
}

/** **网格**：一件一格、一行 `count` 格、放满换行 —— 容器「横排」那一档。
 *
 *  🔴 **不复用 `packRows`**：它的横向流按 `sameRow` 的**行组**走格，而 `sameRow` 会把并排的两件
 *  并成一组塞进**同一格** —— 网格要的恰恰是一件一格。（纵排那边相反：并排豁免**正是**要保留的
 *  行为，所以照用 `packRows`。）
 *  ⚠️ 也不翻页：容器的底是内容撑出来的（三级台阶的第一级），撑不动才**整块**翻页 —— 那是页流的事。
 *
 *  🔴 **两根轴各认各的字段**（用户口径 2026-10-10「单元格要支持独立编辑水平和垂直对齐方式」）：
 *   · `o.fillAlways`（**格子**里的**文字件**，2026-10-11 起）/ `align === 'stretch'` 让件铺满
 *     自己那一栏；否则件保持自己的宽、在自己那一栏的槽里靠左/中/右；
 *   · `valign`（= 垂直对齐）管**纵向**：同一行里几件高矮不一时，各自在**行带**里靠顶/中/底。
 *  ⚠️ 从前的 `align` 一个人管两根轴（横排的「交叉轴」是纵向）—— 分家之后，横排那一档
 *  `align` 的含义只剩横向，纵向归格子自己的 `valign`（缺省 `'start'` = 贴顶，与从前
 *  `align: 'stretch'` 时的表现逐位相同）。 */
function packGrid(
  els: ICanvasEl[],
  o: { innerW: number; count: number; colGap: number; gap: number; padL: number; padT: number; align: ICanvasFlowAlign; valign: ICanvasFlowAlign; fillAlways?: boolean },
): { placed: Map<string, Placement>; bottom: number } {
  const placed = new Map<string, Placement>();
  const colW = colWidthIn(o.innerW, o.count, o.colGap);
  let bottom = o.padT;
  for (let i = 0; i < els.length; i += o.count) {
    // 一行的宽高**先算齐**：行高取最高的那一件（`stretch` 时图会按格宽等比缩高，得先缩再量）
    const cells = els.slice(i, i + o.count).map((el) => {
      // 🔴 「宽＝撑满剩余」的件**无条件吃满这一槽**；「宽＝适应内容」的件**不参与均分**
      //    （与页面流 `stretches` 那处同一条判法，两处别各写一套）
      //    ⚠️ `fillAlways`（格子给 `true`）把**文字件**的「撑满」那一档**变成恒真的**：
      //    格的 `align` 2026-10-11 起只说**格里的字靠哪边**，不再管件铺不铺满（见 `PackFrame.fillAlways`）。
      const m = autoModeOf(el.autoW);
      // 🔴 **`m === null`（＝这一位没设过）才归「撑满」管**：`'manual'`（用户亲手拖出来的尺寸）
      //    也要留得住 —— 与页面流 `stretches` 那句「`autoW` 非空 ⇒ 不参与撑满」是同一条
      //    （那边一直是对的，这两处从前写的是 `m !== 'content'`，把 `'manual'` 漏进了撑满）。
      const filled = m === 'fill' || ((o.align === 'stretch' || (o.fillAlways === true && el.kind === 'text')) && m === null);
      const w = filled ? colW : Math.min(el.w, colW);
      // 🔴 **`'manual'` 那一档这一夹不许顺带改高**（与 `packRows` 落位那处**同一条**：
      //    两处漏一处就是「竖排保住了、横排越拖越小」）。理由与真机读数写在那边，
      //    一句话：容器比用户拖出来那个宽窄时，按**拖出去的那个宽**给高缩比例 —— 方向是反的
      //    （往右拖，图反而变小，而且每拖一次小一截）。`w === el.w` 时本来就原样返回。
      //    🔴 `'pct'` 那一档同理（2026-10-12 第一百零七轮）：高是 `pctSizedEl` 乘出来的，
      //    这里再按宽缩一次就是「填 50% 得到 25%」—— 与 `heightInW` 那头同一个豁免。
      const h = m !== 'manual' && autoModeOf(el.autoH) !== 'pct' && el.kind === 'image' && el.w > 0 && w !== el.w
        ? Math.max(1, Math.round((el.h * w) / el.w))
        : el.h;
      return { el, w, h };
    });
    const rowH = Math.max(...cells.map((c) => c.h));
    cells.forEach((c, j) => {
      // 纵向：这一件在**行带**里靠哪边（`valign`）；横向：在自己的槽里靠哪边（`align`）
      const dy = o.valign === 'center' ? Math.max(0, (rowH - c.h) / 2) : o.valign === 'end' ? Math.max(0, rowH - c.h) : 0;
      const dx = o.align === 'center' ? Math.max(0, (colW - c.w) / 2) : o.align === 'end' ? Math.max(0, colW - c.w) : 0;
      placed.set(c.el.id, {
        page: 0,
        x: Math.round(o.padL + j * (colW + o.colGap) + dx),
        y: Math.round(bottom + dy),
        w: Math.round(c.w),
        h: c.h,
      });
    });
    bottom += rowH + o.gap;
  }
  return { placed, bottom: els.length ? bottom - o.gap : o.padT };
}

/** **一个盒子怎么排**：**表格的每一格**用的就是这一套环境 —— 字段、缺省、口径三样都只有一份。
 *
 *  🔴 它的上一任主人是「容器」（`block`），2026-10-10 随容器删除一起交给格子
 *  （用户口径「每格＝一个小容器」）：容器那套机械一件不差地活在格子里，
 *  所以这里**没有第二份**（两份写的话迟早长成两种脾气：一个默认撑满、一个默认贴左，
 *  而用户看到的是「同样是格子，表现不一样」）。 */
interface BoxEnv {
  /** 盒子**自己**的宽（`'stack'`（自由）那一档各件保留自己的 `x`/`w`，用到它）。 */
  outerW: number;
  /** **内容区**宽（已经扣掉内边距）。 */
  innerW: number;
  layout: ICanvasBlockLayout;
  /** **水平对齐**。⚠️ 2026-10-11 起它在这个盒子里**只剩两件事**：横排时每一件在自己槽里
   *  靠哪边；「宽＝适应内容」的件靠哪边。**「独占一行的文字件要不要拉满格宽」不再看它** ——
   *  文字件恒拉满（{@link BoxEnv.fillAlways}），对齐只管**格里的字**（`i-canvas-table.ts`
   *  的 `cellAlignOf` → 渲染期 `text-align`）。 */
  align: ICanvasFlowAlign;
  /** **文字件一律铺满这一格**（恒 `true`，见 {@link PackFrame.fillAlways}）—— 与 `align`
   *  分家的那一半。⚠️ 只对 `kind === 'text'` 生效（见那边那条）。 */
  fillAlways: boolean;
  /** **垂直对齐**（横排时每一件在行带里靠顶/中/底）。⚠️ **只来自格子自己**（`ICanvasCell.valign`），
   *  不从整表那一份继承 —— 表没有这个字段（表的内容是行，行的位置由行高定）。 */
  valign: ICanvasFlowAlign;
  /** **栏数**：竖排时是「内容均分成几栏」，横排时是「一行几件」（⚠️ 横排缺省那一档见
   *  {@link BoxEnv.countAuto}）。 */
  count: number;
  /** 🔴 **「栏数」这一格用户填过没有**（`count` 是缺省 1，不等于「用户填了 1」）。
   *  横排靠它分两档：**没填 ⇒ 一行排开全部子件**、填了 ⇒ 每行就那么多件。
   *  ⚠️ 不分开的话「横排 + 缺省栏数」与竖排算出来**逐位相同**，用户切排布看不出区别
   *  （2026-10-10 真机实测：2 个子件下两边落点一个像素都不差）。 */
  countAuto: boolean;
  /** **逐边内边距**（用户口径 2026-10-11「单元格内边距」）。四处落点各用各的那一条：
   *  `padL` 是子件的横向原点、`padT` 是纵向原点、`padR` 扣在 `innerW` 里、
   *  `padB` 只在 `cellNeedH` 量行高时加（这里不用）。 */
  padT: number;
  padR: number;
  padB: number;
  padL: number;
  gap: number;
  colGap: number;
}

/** 由「外层那个盒子」+「（表格的）这一格」算出排布环境。**格子上写了就盖过整表那一份** ——
 *  「整表一套」改一处全改，要单独调某一格也调得动。 */
function boxEnvOf(box: ICanvasBoxLayout, cell: ICanvasCell | null | undefined, outerW: number, inheritGap: number): BoxEnv {
  // 🔴 **缺省与 `padOf` 同一个数**（`TABLE_DEFAULT_PAD`）：那一圈留白有**两个**读它的人 ——
  //   排版（这里）与量行高（`cellNeedH`）。两边缺省不一样的话，表格凭空多出/少掉几个像素，
  //   而且什么都不报（`pad` 没填时排出来贴着框、行高却按留了 3px 算）。
  //   ⚠️ 用 `??` 不用 `||`：`pad: 0`（贴着边框排）是**明写的意图**，不能被当成「没填」。
  // 🔴 取自 `padSidesOf`（与 `cellNeedH` **同一份**）：那一圈留白有**两个**读它的人 ——
  //    排版（这里）与量行高（`cellNeedH`）。两边不一样的话，表格凭空多出/少掉几个像素，
  //    而且什么都不报（`pad` 没填时排出来贴着框、行高却按留了 3px 算）。
  //    ⚠️ 逐边（`padT/R/B/L`）只是**盖过** `pad`，口径仍在那一处，这里不重算。
  const pad = padSidesOf(box as ICanvasTableEl, cell);
  const gap = Math.max(0, Number(cell?.gap ?? box.gap ?? inheritGap) || 0);
  /** **栏间距**：不填吃段间距，再缺省吃页面的 —— 只设了段间距的人得到的是一张方正的网格。 */
  const colGap = Math.max(0, Number(cell?.colGap ?? cell?.gap ?? box.colGap ?? box.gap ?? inheritGap) || 0);
  /** 🔴 **缺省是 `'column'`**（纵排 + 撑满），**不是**老行为 —— 用户口径 2026-10-10「不管老卷」。 */
  const layout: ICanvasBlockLayout = cell?.layout ?? box.layout ?? 'column';
  /** ⚠️ 缺省仍是 `'stretch'`（格子多半读不到这个字段了 —— 它现在只管**横排槽内靠哪边**与
   *  「宽＝适应内容」的件，见 {@link BoxEnv.align}）。 */
  const align: ICanvasFlowAlign = cell?.align ?? box.align ?? 'stretch';
  /** 🔴 **垂直对齐不从整表那一份继承**（`ICanvasBoxLayout` 里根本没有它）：它是**这一格自己的**
   *  决定，与「不选格时改整张表」那条不冲突 —— 那时候 `patchCells` 是**逐格**写明值的。
   *  缺省 `'start'`（贴顶）= 从前的行为（那时横排的纵向落位读的是 `align` 的缺省 `'stretch'`）。 */
  const valign: ICanvasFlowAlign = cell?.valign ?? 'start';
  const count = Math.max(1, Math.floor(Number(cell?.cols ?? box.cols ?? 1) || 1));
  /** 用 `== null` 不用 `??`：`0`/`''` 这种手改过的岛也算「填过」，交给上面的 `Math.max(1,…)` 收口。 */
  const countAuto = cell?.cols == null && box.cols == null;
  return {
    outerW,
    innerW: Math.max(1, outerW - pad.l - pad.r),
    layout,
    align,
    // 🔴 **格里的文字件恒铺满**（2026-10-11，见 `PackFrame.fillAlways`）：这一层从前的
    //    「撑满」是 `align` 的缺省档，而 `align` 现在只管**格里的字** —— 铺满这件事与它再无关系。
    //    ⚠️ 页面那一份**不给**这个（那边的「对齐」是有「撑满」这一档的真设置）。
    fillAlways: true,
    valign,
    count,
    countAuto,
    padT: pad.t,
    padR: pad.r,
    padB: pad.b,
    padL: pad.l,
    gap,
    colGap,
  };
}

/** 把一个**盒子里**排好（容器 / 表格的格子 —— 同一套机械）—— **自底向上**：
 *  里面的盒子（子容器/格里的表格）先排完（它的 `h` 才是终值），再排本层。
 *
 *  🔴 **第一句递归就是「多层嵌套」**（用户口径 2026-10-10「要支持多层嵌套」）：从前只排一层，
 *  孙容器里的件没人管、孙容器的高也不长（内容压在下一件上，屏幕上什么都不报）。
 *
 *  三级台阶的**第一、二级**都在这里：① 内容多了**先把盒子撑高**
 *  （`limit: null` + 各栏取最大）；② 盒子高到把下面的东西顶出页底 ⇒ 整块翻页 ——
 *  那是 `reflow` 的页流干的，这里不管（所以这儿的落点 `page` 全是 0，写回时也不看它）。
 *
 *  `kids`：里面的件（**已经自底向上排过**）。
 *  `baseH`：盒子**自己的高**（只长不缩的那个基线；格子的基线是 0 —— 它的高由内容定）。
 *  `relayoutChild`：某件被本层**撑宽**之后怎么重排它自己（容器/表格重排，别的型原样）。
 *  `hug`：文字件的高要不要随内容长（只长不缩）。**提交那一刻才做** —— 见 `reflow` 的注释。
 *  ⚠️ **段间距不在这儿继承**：`boxEnvOf` 已经把「盒子没填就吃页面的」那条链算完了
 *  （盒子 → 格子的覆写 → `inheritGap`），这里拿到的 `env.gap`/`env.colGap` 就是终值。 */
function layoutBox(
  env: BoxEnv,
  kids: ICanvasEl[],
  baseH: number,
  hug: boolean,
  relayoutChild: (el: ICanvasEl, w: number) => ICanvasEl,
): { children: ICanvasEl[]; h: number } {
  const { padT, padL, gap, colGap, layout, align, valign, innerW, fillAlways } = env;
  const kids0 = kids;
  // 🔴 **横排 + 栏数没填 ⇒ 一行排开全部子件**（用户口径 2026-10-10「横排和竖排要改变布局」）。
  //    ⚠️ 必须**在 `hug` 之前**定下来：`colW` 是撑满档子件的宽，宽定不下来行数就定不下来
  //    （字会按错的宽折行 ⇒ 截字）。所以这里量的是 `kids`（参数）里**参与排版的那几件**，
  //    不是 `hugged` 之后的（那时宽已经吃过 `colW` 了）。
  //    ⚠️ 一件都没有 ⇒ 退回 1（`Math.max`），空格子不因此变成 0 栏。
  const count = layout === 'row' && env.countAuto ? Math.max(1, kids.filter(inFlow).length) : env.count;
  const colW = colWidthIn(innerW, count, colGap);

  // ① **hug**：文字件的高长到内容实际要的高度（只长不缩），宽用**它排完之后那一格的宽**
  //    （撑满档 = 栏宽；自由档 = 容器内宽，与改动前那句 `hugHeightOf(c, el.w)` 一致）。
  //    用错宽不是「差几像素」而是**截字** —— 宽定不下来，行数就定不下来。
  //    ⚠️ 并排的一行（「姓名：____」那种）里那两件**不会**被撑宽，这里按栏宽估会偏矮一点点；
  //    与改动前「一律按容器宽估」是同一种近似（那一版偏得更狠），且那一行的件本来就都是单行高。
  const hugged = !hug
    ? kids0
    : kids0.map((c) => {
        if (!inFlow(c)) return c;
        // 🔴 「宽＝撑满剩余」无条件吃满这一槽；「宽＝适应内容」不参与撑满（与页面流 `stretches`
        //    同一条判法）⇒ 后者量高要用**它自己算出来的那个宽**
        const m = autoModeOf(c.autoW);
        // 🔴 格子这一层 `fillAlways` 恒真（见 {@link BoxEnv.fillAlways}）：`align` 早就不管铺满了。
        //    ⚠️ 但**只对文字件**恒真：图片/选项组那种「铺满」就是拉宽本身，恒拉满会让
        //    左/中/右在那些格子里又变成「点了没反应」（与 {@link PackFrame.fillAlways} 同一条）。
        // ⚠️ 与 `packGrid` 那处**同一个判据**（`m === null` 才归「撑满」管）：`'manual'` 是
        //    用户拖出来的尺寸，两处漏一处就是「横排保住了、竖排又弹回整格宽」。
        const filled = layout !== 'stack' && (m === 'fill' || ((align === 'stretch' || (fillAlways && c.kind === 'text')) && m === null));
        const w = layout === 'stack' ? env.outerW : filled ? colW : Math.min(c.w, colW);
        return autoSizedEl(c, w);
      });

  const flow = hugged.filter(inFlow);
  // ② **自由**（`'stack'`）= **改动前那个块内流**：各件保留自己的 `x`/`w`，只按次序往下堆。
  //    改动之后它是这一族里**唯一**的「老行为」出口 ⇒ 「老卷子一格不动」那条判据现在挂在
  //    **显式点「自由」**上（用户口径「不管老卷」的必然结果）。
  if (layout === 'stack') {
    // ⚠️ `left`/`width` 给的是**内容区**（`pad` / `innerW`）而不是 `0` / `outerW`：
    //    这一档里除了「撑满剩余」的件，没有谁会读它们（`free: true` ⇒ 横向偏移恒 0、
    //    各件保留自己的 `x`/`w`）；而「撑满剩余」讲的就是「铺满这一格的**内容区**」，
    //    给外面那圈会把内边距也吃进去（画出来比别的件宽一圈）。
    //    🔴 `free: true` 与 `align: 'start'` **一起给**：这一个 env 自己先得不自相矛盾
    //    （两个字段放在同一句里，读的人一眼就知道「这一档不看 `align`」）。从前它蹭的是
    //    「`align: 'start'` + 不分栏」那条近路 —— 那时两者在 `packRows` 里恰好同义，
    //    2026-10-11 起那条近路没了，「左」在页面上成了**真贴左缘**。
    //    ⚠️ **实测（阴性对照，2026-10-11）**：把这一位改成 `false`，全量单测**一条都不红**。
    //    原因是这一支拿 `x`/`w` 是**从子件自己身上**拿的（见下面那句「其余的只动 `y`」），
    //    而 `shift` 只有「撑满剩余」那一档读得到 —— 它在不分栏的 env 里走的是 `fillShift`
    //    （`cols` 为空 ⇒ 恒 0）。所以这一位**今天不是承重的**，留着是防着以后有人在这一支里
    //    读 `at.x`（或者同一行里既有「撑满剩余」又有邻居、拿 `lefts[q]` 当挡路件的时候）——
    //    那时候少了它，「自由」会被「左」顺手改成「贴格左缘」，屏幕上什么都不说。
    const inner = packRows(flowSequence(flow), () => ({
      top: 0,
      limit: null,
      cols: null,
      gap,
      align: 'start',
      free: true,
      left: padL,
      width: innerW,
    }));
    const children = hugged.map((c) => {
      const at = inner.placed.get(c.id);
      if (!at) return c;
      // 🔴 「宽＝撑满剩余」的件**连 `x`/`w`/`h` 一起收**：它就是来铺满这一格的
      //   （用户明说的意图压过「自由」那一条「各归各的」）。⚠️ `h` 一起收是因为图撑宽
      //   要按比例长高（`heightInW`）—— 别的型它原样返回。
      const fill = autoModeOf(c.autoW) === 'fill' ? { x: at.x, w: at.w, h: at.h } : null;
      if (!fill && c.y === at.y) return c;
      return { ...c, y: at.y, ...fill }; // 其余的只动 `y`：`x`/`w`/`h` 各归各的
    });
    const h = Math.max(baseH, Math.round(inner.bottom));
    if (h === baseH && children.every((c, i) => c === kids0[i])) return { children: kids0, h: baseH };
    return { children, h };
  }

  const spec: ICanvasColumnSpec = {
    count,
    colW,
    gap: colGap,
    left: padL,
    flow: layout === 'row' ? 'horizontal' : 'vertical',
  };

  /** **排一趟**：`list` 里进、落点出。
   *  均衡分栏那两趟、以及「子容器被撑宽之后重排」那一趟都调它 —— 一处排法，三次调用。 */
  const packOnce = (list: ICanvasEl[]): { placed: Map<string, Placement>; bottom: number } => {
    const inside = list.filter(inFlow);
    if (layout === 'row') return packGrid(inside, { innerW, count, colGap, gap, padL, padT, align, valign, fillAlways });
    // 🔴 次序要**带上容器自己那份 `cols`**：排完一趟之后各栏的 `y` 都从栏顶起，
    //    只按 `y` 排会把两栏**交错**起来（第二趟、下一次改动读到的次序就全乱了）。
    const seq = flowSequence(inside, spec);
    if (count === 1) {
      // 一栏 = 没有「分栏」那件事，走与改动前**逐位相同**的那条路
      // 🔴 但**不认并排豁免**：`竖排`要能把 `横排`排出来的那一行**收回来**（见 `noParallel`）。
      //    「手摆的一行别动」是**自由**档的事 —— 它走上面 `stack` 那一支。
      const r = packRows(seq, () => ({ top: padT, limit: null, cols: spec, clampW: true, gap, align, fillAlways, left: padL, width: innerW, noParallel: true }));
      return { placed: r.placed, bottom: r.bottom };
    }
    // ③ **均衡分栏**（用户口径「均分成几列」）：先探总高，再按「总高 ÷ N」定底边，装不下进下一栏。
    //    🔴 **为什么非要探一趟**：容器的底是内容撑出来的（`limit: null`），而 `limit: null` 时
    //    `packRows` **根本不会换栏**（换栏那一段整个套在 `if (fr.limit !== null …)` 里）——
    //    「容器先撑高」与「分栏」在容器里不能共用同一个 `limit`，只能先量后定。
    //    这也正是「均衡」的来处：Word/WPS 的分栏、CSS `column-count` 都是这个语义
    //    （「填满第 1 栏到容器底再换列」是循环定义 —— 容器的底本来就是这些件撑出来的）。
    //    ⚠️ 探高那一趟与正排那一趟**同宽**：`hug` 已经按栏宽做过（上面），两边用的高是同一份。
    //    ⚠️ 两趟都带 `noParallel`（与一栏那条同一个理由）：探高与正排**必须同一套行分组**，
    //    不然量出来的总高偏矮、按它切出来的栏装不下（第二趟得把件硬塞进去）。
    const probe = packRows(seq, () => ({ top: padT, limit: null, cols: null, gap, align: 'start', fillAlways, left: padL, width: innerW, noParallel: true }));
    const target = padT + Math.ceil(Math.max(0, probe.bottom - padT) / count);
    const r = packRows(seq, () => ({ top: padT, limit: target, cols: spec, clampW: true, gap, align, fillAlways, left: padL, width: innerW, noPaging: true, noParallel: true }));
    return { placed: r.placed, bottom: r.bottom };
  };

  let list = hugged;
  let out = packOnce(list);
  // 🔴 **里面的盒子被撑宽了 ⇒ 它**里面**得按新宽重排一遍，本层再排一趟**（与页流那一趟同一条理由）：
  //    子容器/格里的表格是**先按它自己写的 `w`** 排完的，本层才把它撑到整格宽 —— 不补这一刀，
  //    更里面那些件的宽还停在旧的那个数上（外框 400、里面的字只铺 300，右边空一条），
  //    而且**什么都不报**。
  //    ⚠️ 重排用 `list` 里那些**原始 y/x**（重排只改 `h` 与 `children`，不碰它自己的 `x`/`y`）
  //    ⇒ `flowSequence` 量出来的次序与第一趟一样，不会因为重排而乱序。
  //    ⚠️ **第二趟就停**：盒子的宽只由「它在不在独占一行」决定、与它自己的高无关（与页流同一条论证）。
  for (let pass = 0; pass < 2; pass++) {
    const grown = list.map((c) => relayoutChild(c, out.placed.get(c.id)?.w ?? c.w));
    if (grown.every((c, i) => c === list[i])) break;
    list = grown;
    out = packOnce(list);
  }

  const children = list.map((c) => {
    const at = out.placed.get(c.id);
    if (!at) return c; // 不参与的件（标了「固定位置」/ 覆盖件）：**一格不动**
    const next = { ...c, x: at.x, y: at.y, w: at.w, h: at.h };
    return c.x === next.x && c.y === next.y && c.w === next.w && c.h === next.h ? c : next;
  });
  // **只长不缩**（与页流同一条）：用户手动拉高过的盒子不被掰回去，内容多了再往上长。
  const h = Math.max(baseH, Math.round(out.bottom));
  if (h === baseH && children.every((c, i) => c === kids0[i])) return { children: kids0, h: baseH };
  return { children, h };
}

/** 一件被外层**撑宽**之后重排它自己（表格按新宽重排它每一格；别的型与宽无关，原样返回）。 */
const relayoutTo =
  (inheritGap: number, hug: boolean) =>
  (el: ICanvasEl, w: number): ICanvasEl =>
    el.kind === 'table' && el.w !== w ? layoutTable({ ...el, w }, inheritGap, hug) : el;

/** **格子里的「高＝撑满剩余」**（`autoH: 'fill'`）：这一件从**自己的顶**往下铺到
 *  **这一格的内容底边**（= 这一行的高 − 下内边距），**碰到下边有件就停在那件的上缘**
 *  —— 与宽那一轴（`packRows` 里 `fillShift` 那一段）、与页面那一趟（`reflow` 尾趟）
 *  用的是**同一份算式** {@link fillSpanOf}，只是这里的「容器」是**这一格**。
 *
 *  🔴 **它凭什么不是「自己咬自己」**（这一档从前在格子里是灰的，理由就写在那一句 title 上）：
 *  行高由**格内容**决定，而撑满又把这一件撑到行高 ⇒ 看着是个环。咬不上的那一环是
 *  {@link rowHeightsOf}：住着撑满子件的那几行**原地不动**（富余分给其余行，见 `fillHRowsOf`），
 *  于是「这一格现在多高」与「这一件撑完多高」是**同一个数** ⇒ 定点，一趟到位、幂等。
 *  ⚠️ **地板**取文字的内容高（别的型取 1），**不取它自己现在的高** —— 拿现在的高当地板，
 *  这一格就再也缩不回去了（行高被自己上一版撑出来的数钉死）。
 *
 *  `cellH` = 这一格所在（所跨）那几行的**高之和**（`null` = 量不出来 ⇒ 这一趟不碰，原样返回）。 */
function fillHeightInCell(kids: ICanvasEl[], env: BoxEnv, cellH: number | null): ICanvasEl[] {
  if (cellH === null) return kids;
  const flow = kids.filter(inFlow);
  if (!flow.some((c) => autoModeOf(c.autoH) === 'fill')) return kids;
  // 内容底边：格内坐标（`y = 0` 就是这一格的上缘，子件从 `padT` 起排）。
  // ⚠️ 扣的是**下内边距**：`cellNeedH` 量的是 `y + h` 再加 `padB`，两边同一个口径。
  const bottom = Math.round(cellH) - env.padB;
  const others: FillRect[] = flow.map((c) => ({ id: c.id, x: c.x, y: c.y, w: c.w, h: c.h }));
  let changed = false;
  const next = kids.map((c) => {
    if (!inFlow(c) || autoModeOf(c.autoH) !== 'fill') return c;
    const floor = Math.max(1, Math.round(c.kind === 'text' ? (hugHeightOf(c, c.w) ?? c.h) : 1));
    const span = fillSpanOf(
      { id: c.id, x: c.x, y: c.y, w: c.w, h: c.h },
      others,
      { right: env.padL + env.innerW, bottom },
      { w: false, h: true },
      () => floor,
      env.gap,
    );
    // ⚠️ **这里照旧取一次 `floor`**：这一支的容器是**格子/盒子**，它的高是内容撑出来的
    //    （只增不减）⇒ 地板不封顶（`ceil` 不给，见 `fillSpanOf` 头注）。封了顶就成了
    //    「容器不肯长大 ⇒ 白裁字」。
    const h = Math.max(floor, span.h);
    if (h === c.h) return c;
    changed = true;
    return { ...c, h };
  });
  return changed ? next : kids;
}

/** **表格里的一格**当成一个小容器排（用户口径「每格＝一个小容器」）。
 *  ⚠️ 格子的高**不存**（行高由内容算，见 `i-canvas-table.ts`）⇒ 基线是 0；
 *  它现在**有多高**只在这一趟的 `cellH` 里过一手 —— 给「高＝撑满剩余」的子件用
 *  （见 {@link fillHeightInCell}），不写回格子自己。 */
function layoutCell(
  table: ICanvasTableEl,
  cell: ICanvasCell,
  cellW: number,
  inheritGap: number,
  hug: boolean,
  cellH: number | null,
): ICanvasCell {
  if (cell.children.length === 0) return cell;
  // 🔴 **百分比（`autoW/autoH === 'pct'`）在这一层的基数 ＝ 这一格的**内容区**** —— 用户口径
  //  2026-10-12 追问钉死的「可用区」三个盒子里，格子里用的就是这第三个（与「撑满剩余」在格子里
  //  量剩余空间用的是同一个框）。⚠️ `env` 因此**提到 `kids0` 前面算**（它本来在后面，只喂
  //  `layoutBox`）—— 两处算两份的话，迟早出现「格子留白改过了、百分比的基数还是旧的」。
  const env = boxEnvOf({ ...table, cols: undefined }, cell, cellW, inheritGap);
  // ⚠️ **高那一轴只在量得出来时才给**：`cellH == null` ＝ 这一格的高跟着内容长，拿它当基数会
  //    每趟再乘一次（件几趟就没了）—— 见 `pctSizedEl` 上那条。扣掉上下内边距，与
  //    `fillHeightInCell` 的 `bottom` 同一个口径（`cellH` 是**行高之和**，含留白）。
  const pctBox = { w: env.innerW, h: cellH != null ? Math.max(1, cellH - env.padT - env.padB) : undefined };
  const kids0 = cell.children.map((c) => pctSizedEl(c.kind === 'table' ? layoutTable(c, inheritGap, hug) : c, pctBox));
  // 🔴 **表格那一份 `cols` 不能当「缺省栏数」传下去**：它的意思是这张表的**列数**
  //    （`ICanvasTableEl.cols`，与 `ICanvasBoxLayout.cols` 撞了名）。照读的话，一张 2 列的表里
  //    **每一格**都会把自己那几件再均分成 2 栏 —— 用户看到的是一句「往格里加了两件字，
  //    第二件自己跑到右半边去了」，而右栏「栏数」那一格还**空着**（= 缺省 1）：界面上说一栏、
  //    屏幕上排两栏。整表这一份只把 layout / align / pad / gap / colGap 当缺省传下去。
  const out = layoutBox(env, kids0, 0, hug, relayoutTo(inheritGap, hug));
  const kids = fillHeightInCell(out.children, env, cellH);
  if (kids.every((c, i) => c === kids0[i])) return cell;
  return { ...cell, children: kids };
}

/** 一格**内容**要多少宽（px）—— 「整表宽 ＝ 适应内容」用（用户口径 2026-10-11
 *  「宽度的适应内容要开放，其实是适应表格的宽度」→「**刚好装下内容**」）。
 *
 *  与量行的 {@link cellNeedH} 同一个形状（那边量下缘，这边量右缘）：
 *  · 文字按**它当前折行**取最宽那一行（`autoWidthOf` 自己迭代到定点 ⇒ 幂等）；别的型按它自己
 *    写的宽 —— **嵌套表也按它自己写的宽**（再往下递归量就是「表宽由里面的表定、里面的表又由
 *    表宽定」）。
 *     ⚠️ 判据是 `drawsNothing`（与 `cellNeedH` **同一份**）：画不出东西的件不占版面，这里也不占。
 *  · **横排**的格是「几件并排」⇒ 各件之和加栏间距；其余按**最靠右那一件的右缘**。
 *  ⚠️ 排布口径取**格子上写了的那一份**（`cell.layout ?? table.layout`）—— 与 `boxEnvOf` 同一句话；
 *  两处不一致的症状是「适应内容」量出来的宽与真排出来的宽对不上，那几件横着挤出格子。
 *  ⚠️ 尺子**与「格子现在多宽」无关**（文字的定点宽、别的型自己写的宽都不会因为格子宽而变）
 *  ⇒ 一趟就到位，不是不动点迭代。 */
function cellFitWidthOf(el: ICanvasTableEl, cell: ICanvasCell): number {
  const pad = padSidesOf(el, cell);
  const kids = cell.children.filter((k) => !drawsNothing(k));
  let content = 0;
  if (kids.length > 0) {
    const nat = (k: ICanvasEl) =>
      k.kind === 'text' ? autoWidthOf(k as ICanvasTextEl, Math.max(1, Math.round(k.w))) ?? k.w : k.w;
    const layout: ICanvasBlockLayout = cell.layout ?? el.layout ?? 'column';
    if (layout === 'row') {
      const colGap = Math.max(0, Number(cell.colGap ?? cell.gap ?? el.colGap ?? el.gap) || 0);
      content = kids.reduce((a, k) => a + nat(k), 0) + colGap * (kids.length - 1);
    } else {
      content = Math.max(...kids.map((k) => (Number(k.x) || 0) + nat(k)));
    }
  }
  // 最低给一行的最小高那么宽：空格子也得占得住，不然「适应内容」会把空列压成一条缝
  return Math.max(TABLE_MIN_ROW_H, Math.round(content + pad.l + pad.r));
}

/** **「整表宽 ＝ 适应内容」**算出来的那一份（`autoW === 'content'` 时才问它）。
 *  返回 `null` = **量不出来**（全空的表收成 0 宽没有意义 —— 与「空文字件两轴都量不出」同一条，
 *  也是面板那颗按钮置灰的判据，见 `autoSizeAxesOf`）。
 *
 *  每一列各自的「内容需要多宽」，跨列的格子照 {@link baseRowHeightsOf} 那套**平摊差额**：
 *  ① 先量所有**不跨列**的格子定下各列；② 再让跨列的格子把差额摊给它所跨的那几列。
 *  ⚠️ 同一份模型跑两遍结果一样（尺子与格子宽无关，见 {@link cellFitWidthOf}）。
 *  🔴 **两样都写**：`el.w` 与 `el.colW`（占比）—— 只写 `w` 的话各列还是**旧比例**，
 *  「刚好装下内容」只对**整张表**成立、对每一列不成立：内容宽的那一列照旧挤着，
 *  空出来的地方全落在别的列上（用户看到的还是「没适应」）。 */
function fitTableWidthOf(el: ICanvasTableEl): { w: number; colW: number[] } | null {
  const cols = colsOf(el);
  const grid = gridOf(el);
  const need: number[] = new Array(cols).fill(0);
  let any = false;
  const eats = (cell: ICanvasCell) => {
    const has = cell.children.some((k) => !drawsNothing(k));
    if (has) any = true;
    return has;
  };
  for (let r = 0; r < grid.length; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const cell = grid[r][c];
      if (!cell || csOf(cell) > 1) continue;
      eats(cell);
      need[c] = Math.max(need[c], cellFitWidthOf(el, cell));
    }
  }
  for (let r = 0; r < grid.length; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const cell = grid[r][c];
      if (!cell || csOf(cell) <= 1) continue;
      eats(cell);
      const span = Math.min(csOf(cell), cols - c);
      const want = cellFitWidthOf(el, cell);
      const have = need.slice(c, c + span).reduce((a, b) => a + b, 0);
      if (want <= have) continue;
      const add = want - have;
      const per = Math.floor(add / span);
      let rem = add - per * span;
      for (let k = 0; k < span; k += 1) {
        need[c + k] += per;
        if (k === span - 1) {
          need[c + k] += rem;
          rem = 0;
        }
      }
    }
  }
  if (!any) return null;
  const w = Math.max(cols, need.reduce((a, b) => a + b, 0));
  return { w, colW: need.map((n) => Math.max(1, Math.round((n / w) * 100))) };
}

/** 两份列宽占比是不是同一个意思（`undefined` 与空数组都是「没设」）。 */
const sameColW = (a: number[] | undefined, b: number[] | undefined): boolean =>
  a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));

/** **把一张表格排好**（自底向上：格里的表格先排，行高才量得准）。
 *
 *  🔴 表的高是**内容撑出来的**（`contentHOf`，只长不缩）：行高不存、由格内容算 ——
 *  写回 `el.h` 是为了「预览/导出/下次读盘」看到的是那一份终值（这一族的铁律：
 *  位置尺寸写在模型里，渲染时不再算一遍）。**渲染**时再按 `el.h` 把多出来的那截摊给各行
 *  （`rowHeightsOf`）—— 于是「把表格的下边缘往下拖」就是「行都高一点」。
 *  ⚠️ 列宽**在模型里**（`colW` 比例 + `el.w`）⇒ 拖列宽不需要重排表，只要重排**格子里面**。
 *  🔴 **宽也在这里**（用户口径 2026-10-11「宽度的适应内容要开放」）：`autoW === 'content'` 时
 *  这一趟顺带把「刚好装下内容」的那个宽算出来写回（`fitTableWidthOf`）—— 见下面 ①′。 */
function layoutTable(el: ICanvasTableEl, inheritGap: number, hug: boolean): ICanvasTableEl {
  const cols = colsOf(el);
  const before = gridOf(el);
  // ① 自底向上：格里的表格先排好（它们的 `h` 才是终值，格内容的高才量得准）
  const deep = before.map((row) =>
    row.map((cell) => (cell ? { ...cell, children: cell.children.map((k) => (k.kind === 'table' ? layoutTable(k, inheritGap, hug) : k)) } : null)),
  );
  // ② 每格按**它自己那一格的宽**排（跨列的格子 = 所跨那几列之和）。**按哪个表宽**由调用方给：
  //    「适应内容」那一趟宽要换一次，于是排法抽成一处、两次调用（下面 ①′）。
  const layAt = (at: ICanvasTableEl): ICanvasTableEl => {
    // 🔴 **这一张表现在每一行有多高**：只给「高＝撑满剩余」的子件量「这一格还剩多少」用
    //    （见 {@link fillHeightInCell}）。量的是 `at`（**模型里那一份 grid**）—— 与画布上、
    //    与命中测试、与导出**同一把尺子**（都问 `rowHeightsOf`），不是这一趟刚排出来的那份。
    //    ⚠️ 撑满的子件写回之后 `cellNeedH` 量出来的 `base` 正好等于这一行的高 ⇒ 下一趟量到同一个数
    //    （定点），所以「拿上一版的数」不会漂 —— 见 `rowHeightsOf` 的 `fillHRowsOf` 那一段。
    const rh = rowHeightsOf(at);
    // ⚠️ **逐行各取一次**（`colWidthsOfRow`）：某一行有自己的那一套列宽时，按整表那份排出来的
    //    格子宽是错的 ⇒ 格里的字按错的宽折行（屏幕上只是「右边空一条」，不报错）。
    const laid = deep.map((row, r) => {
      const cw = colWidthsOfRow(at, r);
      return row.map((cell, c) => {
        if (!cell) return null;
        const w = cw.slice(c, c + csOf(cell)).reduce((a, b) => a + b, 0);
        // 跨行的格子（`rs > 1`）：它拿到的是**所跨那几行之和**（与 `cellNeedH` 那两趟同一个口径）。
        const span = Math.min(rsOf(cell), Math.max(0, rh.length - r));
        const cellH = rh.slice(r, r + span).reduce((a, b) => a + b, 0);
        return layoutCell(el, cell, Math.max(1, w), inheritGap, hug, span > 0 ? cellH : null);
      });
    });
    return { ...at, cols, grid: laid };
  };
  let next = layAt(el);
  // ①′ **「宽 ＝ 适应内容」**：先把「刚好装下内容」的那个宽算出来，真的变了才付第二趟的钱。
  //    🔴 **宽变了就必须重排格子**：件是**铺满格子**的（`BoxEnv.fillAlways`），宽不动的话
  //    里面的字还停在旧的那个宽上 —— 表框宽了、里面的字仍按旧宽折行，右边空一条且不报错。
  //    ⚠️ `colW` 也一起变时同样要重排（占比变了 ⇒ 各列的宽变了，哪怕总宽没变）。
  if (autoModeOf(el.autoW) === 'content') {
    const fit = fitTableWidthOf(el);
    if (fit && (fit.w !== el.w || !sameColW(fit.colW, el.colW))) next = layAt({ ...el, w: fit.w, colW: fit.colW });
  }
  // 🔴 **「高＝适应内容」的表格是「正好」**（可长可缩）：`contentHOf` 就是格内容撑出来的那个高。
  //    没设这一位的仍是老口径「**只增不减**」—— 用户手动拉高过的表不该被掰回去。
  const need = Math.max(1, Math.round(contentHOf(next)));
  const h = autoModeOf(el.autoH) === 'content' ? need : Math.max(1, Math.round(Number(el.h) || 0), need);
  const same =
    h === el.h &&
    next.w === el.w &&
    sameColW(next.colW, el.colW) &&
    next.grid.every((row, r) => row.every((cell, c) => cell === deep[r][c]));
  return same ? el : { ...next, h };
}

/**
 * 按纵排把元素依次往下堆：装不下就进下一页，页不够就自动加页。
 *
 * - **只动 `y` 与 `page`**：`x`/`w`/`h` 一格不动（「多宽、靠左靠右」是用户的决定，流不管）
 *   —— ⚠️ **三处例外**：① 表格的 `h` 与**每一格里面**所有子件的坐标（格内容装不下时
 *   **先让表长高**，见 `layoutTable`）；
 *   ② **开了分栏时**，参与纵排的件 `x` 由栏算、`w` 收进栏宽（图连带等比缩高）——
 *   分栏本来就是「横向由栏说了算」，不收进去就只能横着伸出栏外；
 *   ③ **显式重排那一趟**会把一栏装不下的长文切开续排（`opts.split`，件会变多）；
 *   ④ **`opts.hug`**：文字件的高长到内容实际要的高度（只长不缩）。**默认不做** ——
 *      它是给「提交那一刻」用的（编辑框收起 / 拖完松手 / 重排一遍 / 换纸改分栏）：
 *      连续操作（每按一个字、拖动每一帧）里做会「边打字边长、把编辑框甩到下一页去」。
 * - 不参与的件（`OVERLAY_KINDS` 与 `pinned`）**原地不动**（跨栏的大件就用「固定位置」钉住）
 * - 页数**只增不减**（永不静默删掉用户留着的那张白页）
 * - 位置没变时返回**同一个对象**（见文件头第 3 条）
 */
/** 没开「自动纵排」的页面（`setup.flow` 关着）里那趟**宽高自适应**。
 *
 *  这一趟**只做尺寸**，也只碰**文字**（与 `autoSizedEl` 同一份算式与同一条「只长不缩」纪律）。
 *
 *  🔴 **「撑满剩余」在这里量的是「这一件与版心、与别的件的关系」**：没开自动纵排就没有排版器
 *  把别件往上堆，「挡路的件」只能**按坐标问**（同一页上、另一轴压得上的那些）。
 *
 *  🔴 **两轴同一把尺子**（用户口径 2026-10-11：「宽高 的撑 满不能挤掉右侧或下方」，
 *  追问钉死「**碰到件就停（两轴对称）**」）—— 铺到哪儿为止全由 {@link fillSpanOf} 说了算：
 *  · **宽**：**保持自己那个 `x`**（只收进版心，不伸进页边距），往右吃到**右边第一个挡路的件**
 *    （纵向压得上的那些里最靠左的）的左缘，没有才吃到版心右缘；
 *  · **高**：从自己的顶往下吃到**下边第一个挡路的件**（横向压得上的那些里最靠上的）的上缘，
 *    没有才吃到版心底。
 *  ⇒ 与开着自动纵排时那一趟（`packRows` 里那段 ＋ `reflow` 尾趟）**同一个问题、同一份算式**，
 *  只是那一趟手上有一把现成的行尺子（`sameRow`）与一份**落点**，这里没有排版器、只能按坐标问。
 *  **两处不一致就等于同一个按钮在开/关自动纵排时给出两种版面。**
 *
 *  🔴 **表格（2026-10-11 起）**：格子里的件与整张表的宽高都由 `layoutTable` 定（格子先排才量得准），
 *  所以开了「自动纵排」以外的这条路上，**表格也走那一趟** —— 「宽＝适应内容」正是那里面的活
 *  （`fitTableWidthOf`）。一趟只在**它开着某一档自适应**时才付（别的一格不动，与这一族的纪律一致）。
 *  ⚠️ 从前这一支整个不碰表格（「没开自动纵排时表格压根不重排」），于是新开放的「宽＝适应内容」
 *  在一张**关着自动纵排**的页面上会是**亮着点不动**的 —— 正是这一轮要治的那种毛病。
 *  ⚠️ 一件都没变 ⇒ 返回**同一个对象**（上层靠这个判「要不要重画」）。 */
/** **把所有页面级的百分比尺寸折成像素**（`autoW` / `autoH` 是 `'pct'` 的那些件）。
 *
 *  🔴 **盒子 ＝ 这一件所在那一栏的有效宽（`effColWOf`：分栏 ⇒ 栏宽，不分栏 ⇒ 版心宽）
 *  与版心高** —— 与「撑满剩余」量剩余空间用的是同一个框（用户口径：「就是那个盒子」）。
 *  ⚠️ 格子里的百分比**不在这里**：那一层在 `layoutCell` 里算（盒子是格内容区）。
 *
 *  🔴 **每趟都跑、不看 `hug`**（与 `autoSizeOutsideFlow` 那一趟的节奏不同）：这一趟不是「分配」
 *  （载入路不能碰的只有分配），只是把用户写的百分数乘上当下的可用区 —— 换纸张 / 改页边距 /
 *  改分栏之后**打开文件看到的就是对的**，不必等谁去碰一下。存量文件里一个 `'pct'` 都没有
 *  ⇒ 「载入一个字节不动」照旧成立。
 *  ⚠️ 一件都没有时**先短路**（`some` 那一句）：绝大多数文件走的还是原来那条路，一个对象都不新建。 */
function pctSizedOutsideFlow(model: ICanvasDocModel): ICanvasDocModel {
  if (!model.elements.some((el) => autoModeOf(el.autoW) === 'pct' || autoModeOf(el.autoH) === 'pct')) return model;
  const elements = model.elements.map((el) => {
    if (autoModeOf(el.autoW) !== 'pct' && autoModeOf(el.autoH) !== 'pct') return el;
    const g = contentGeometryOf(model, el.page);
    return pctSizedEl(el, { w: effColWOf(model, el.page), h: g.contentH });
  });
  return { ...model, elements };
}

function autoSizeOutsideFlow(model: ICanvasDocModel): ICanvasDocModel {
  const gap = Math.max(0, Number(model.setup?.gap ?? DEFAULT_FLOW_GAP) || 0);
  let changed = false;
  const elements = model.elements.map((el) => {
    // 🔴 **钉住的件也走这一趟**（用户口径 2026-10-13 第一百一十五轮：「固定位置要支持适应内容，
    //    **不要支持撑满**」）。从前这一句是 `if (!inFlow(el)) return el`，把钉住的件整个挡在门外
    //    ⇒ 那颗「适应内容」**亮着点不动**（这一族一直在治的就是这种毛病），而钉住恰恰是最要它的
    //    一档：钉在角上的一段注，字多了得把框收高 —— 它不在流里，没有别人替它算。
    //    ⚠️ **「撑满剩余」对钉住的件没有意义**：它量的是「这一件所在那一格 / 那一栏里还空着的
    //    那块」，而钉住的件不在流里、可以摆在任何地方 ⇒ 下面 `fill` 那一支对钉住的件一律不走
    //    （面板上那颗钮钉住时也不画，见 `ICanvasEditSections` 的 `AUTO_MODES` 那一处）。
    //    ⚠️ 覆盖件（`OVERLAY_KINDS`）与画不出东西的件照旧**一个字节都不碰**（`inFlow` 另外两条）。
    const pin = !!el.pinned;
    if (!inFlow(el) && !pin) return el;
    // 表格不走 `autoSizedEl`（它两轴都量不出来，见 `autoSizeAxesOf`）：尺寸全在下面那一趟里
    let next = el.kind === 'table' ? el : autoSizedEl(el, el.w);
    // 🔴 **「两端撑满」这一支不看 `pin`**（用户口径 2026-10-14）：它要的不是「剩余」，
    //    而是可用区那两个端点 ⇒ 钉住的件与流里的件在这儿是同一件事。
    if (autoModeOf(next.autoW) === 'span') {
      const at = spanBoxOf(model, next);
      if (at.x !== next.x || at.w !== next.w) next = { ...next, ...at };
    }
    // 🔴 **「撑满剩余」也不再看不看 `pin`**（用户口径 2026-10-14 反转了第一百一十五轮那条）：
    //    它量的是「从这个位置到下一个挡路者之间那块地方」，钉住的件一样有。
    const fill = fillBoxOf(model, next);
    if (fill && (fill.x !== next.x || fill.w !== next.w || fill.h !== next.h)) next = { ...next, ...fill };
    // 🔴 表格：宽（上面那一趟撑满 / 这一趟的「适应内容」）与高定下来之后，**按那个宽把格子排一遍**
    //   —— 件是铺满格子的，不排的话里面的字还停在旧的那个宽上（表框变宽、字照旧折行）。
    if (next.kind === 'table' && (autoModeOf(next.autoW) !== null || autoModeOf(next.autoH) !== null)) {
      const t = layoutTable(next as ICanvasTableEl, gap, true);
      if (t !== next) next = t;
    }
    if (next === el) return el;
    changed = true;
    return next;
  });
  return changed ? { ...model, elements } : model;
}

/** 这一页文字件的**有效宽**（分栏 ⇒ 栏宽；不分栏 ⇒ 版心宽）—— 链内收窄与折行都问它。
 *  ⚠️ 与 `reflowOnce` 里那一份**同一个数**（那边直接用它做闭包），改口径要两处一起改。 */
function effColWOf(model: ICanvasDocModel, page: number): number {
  return columnsOf(setupOfPage(model, page), page)?.colW ?? contentGeometryOf(model, page).contentW;
}

/** **「两端撑满」（`autoW === 'span'`）落在哪儿**：左端与右端**都贴住可用区**。
 *  · 单栏页 ⇒ 版心的左右内缘；分栏页 ⇒ **它现在站的那一栏**的两端（判栏用 `x`，与「撑满剩余」
 *    的 `colOfX` 是同一把尺子 —— 那一档也认「自己站的那一栏」）。
 *
 *  🔴 **它与「撑满剩余」的分界就在这里**：那一档从**自己那个 `x`** 往右铺、要问「还空着多少」，
 *  所以只对**进了流**的件成立（钉住的件不在流里，没有「剩余」可言，第一百一十五轮那条口径）；
 *  这一档**两个端点都由可用区给**，于是「任意位置」与「随文档流」下是同一件事
 *  （用户口径 2026-10-14：「尺寸配置中再加一个两端撑满，这个任意位置和随文档流都可以使用」）。 */
/** **「可用区」**：一条轴上「这一件能用哪儿」——两端各由**容器内缘**给，**被别的件挡住就停在
 *  它那儿**。宽高**两轴共用这一份**（2026-10-16 用户：「宽高撑满都是可用空间，这个一定要统一」）。
 *
 *  · 挡路件按**交叉轴**认（横向撑满看纵向压不压得上、纵向撑满看横向叠不叠着）—— 与 `sameRow`
 *    认「并排」是同一把尺子：叠着的不是邻居、也不算挡路。
 *  · 挡路件**不管是参与纵排的还是钉死的**（用户：「碰到其它元件就停止」）—— 传谁进来由调用方定，
 *    排版那一趟传「这一段里的人 ＋ 这一页钉住的」，尺寸那一趟传「这一页所有件」。
 */
function availSpanOf(
  // ⚠️ 只收矩形（`id`/`x`/`y`/`w`/`h`）：排版那一趟的钉住件是一份轻形状（`FillRect`），
  //    不是完整的 `ICanvasEl` —— 判据本来也只用这四个数。
  others: readonly { id: string; x: number; y: number; w: number; h: number }[],
  el: { id: string; x: number; y: number; w: number; h: number },
  axis: 'x' | 'y',
  bounds: { lo: number; hi: number },
  /** **段间距**：停在挡路件跟前时**把它让出来**（用户 2026-10-16：「高撑满的时候要把行的间距
   *  排除掉」）。不让的话撑满会把那一截吃掉，而排版随后还会在行与行之间再加一个 `gap` ⇒
   *  间距一次比一次大、每重排一趟就长一截（幂等当场破）。⚠️ 只管**纵向**那一轴（「行」的间距）。 */
  gap = 0,
): { lo: number; hi: number } {
  let lo = bounds.lo;
  let hi = bounds.hi;
  const myLo = axis === 'x' ? el.x : el.y;
  const myHi = myLo + (axis === 'x' ? el.w : el.h);
  for (const o of others) {
    if (o.id === el.id) continue;
    const band = axis === 'x' ? o.y < el.y + el.h && el.y < o.y + o.h : o.x < el.x + el.w && el.x < o.x + o.w;
    if (!band) continue;
    const oLo = axis === 'x' ? o.x : o.y;
    const oHi = oLo + (axis === 'x' ? o.w : o.h);
    const g = axis === 'y' ? gap : 0;
    if (oHi <= myLo + 0.5) lo = Math.max(lo, oHi + g); // 挡在自己前面 ⇒ 起点推到它后面（让出段间距）
    // 🔴 **近边在咱下面的一律挡住**（判据看的是 `myLo` ＝**自己那个起点**，不是 `myHi`）：
    //    从前这一句要求「整个在咱后面」（`oLo >= myHi`），于是**压在咱框里的**那一件
    //    （`oLo` 落在 `myLo..myHi` 之间）**既不算上、也不算下 ⇒ 当场被忽略** ✗。
    //    真机读数：一件自己从 198 长到 224 之后，挡路件（它上一版版面里量到的那一件，`y=559`）
    //    就落进了 `345..569` 这段框里 ⇒ 下一轮量到「下面空了」⇒ 一口气长到 702 ＝整条版心 ✗
    //    （两档差的就是这一条：`'fill'` 那一支从来按「`o.y > self.y`」认，所以它是对的）。
    //    ⚠️ **`Math.max(myHi, …)`：只封顶，不许回缩** —— 别件压过来是**别件**的病，
    //    不是这一件该缩的理由（缩下去当场裁字，`.blk` 是 `overflow:hidden`）。
    else if (oLo > myLo + 0.5) hi = Math.min(hi, Math.max(myHi, oLo - g)); // 挡在自己后面（或压在框里）⇒ 终点收到它前面
  }
  // ⚠️ **两个端点原样给、不在里面各自 round**：分开 round 会让「宽 ＝ hi − lo」差一个像素
  //    （真机/单测都量到 211 vs 212）。取整交给调用方，按「先减后 round」来。
  return { lo, hi };
}

/** 这一页的**段间距**（排版那一趟的 `PackFrame.gap` 同一处来源：页设置里的 `gap`，缺省 8）。 */
function flowGapOf(model: ICanvasDocModel, page: number): number {
  const st = setupOfPage(model, page) as { gap?: unknown } | undefined;
  return Math.max(0, Number(st?.gap ?? DEFAULT_FLOW_GAP) || 0);
}

/** 页面那一路的容器内缘：单栏 ⇒ 版心左右；分栏 ⇒ **自己站的那一栏**（判栏用 `x`，与
 *  「撑满剩余」的 `colOfX` 是同一把尺子）。 */
function spanBoundsOf(model: ICanvasDocModel, el: ICanvasEl, axis: 'x' | 'y'): { lo: number; hi: number } {
  const g = contentGeometryOf(model, el.page);
  if (axis === 'y') return { lo: g.margin.top, hi: g.margin.top + g.contentH };
  const cols = columnsOf(setupOfPage(model, el.page), el.page);
  if (!cols) return { lo: g.margin.left, hi: g.margin.left + g.contentW };
  const lo = cols.left + colIndexOf(el.x, cols) * (cols.colW + cols.gap);
  return { lo, hi: lo + cols.colW };
}

/** 可当挡路件的那些：**这一页上**画得出东西的每一件（画不出东西的不算 —— 一个像素都看不见，
 *  挡着只会白白缩一截，与 `inFlow` 同一条）。
 *  🔴 **必须按页问**（2026-10-16）：没开自动纵排的页面里，模型坐标就是屏幕上那个位置 ——
 *  但**别的页**上的件一样有坐标，而且第 2、3 页的 `y` 与第 1 页**是同一套数**（每页都从版心顶
 *  起排）⇒ 不按页过滤，第 1 页那几张图会把第 3 页上的件挡在半路（真机读数：单独占着第 3 页的
 *  那一件，被 `y=773` 的幽灵挡在 701）。开着自动纵排的那一路另有那份**无幽灵**的名单
 *  （`packRows` 的 `blockersOf` 与尾趟的 `others`：落点优先、只算同一页）。 */
function blocksOf(model: ICanvasDocModel, page: number): ICanvasEl[] {
  return model.elements.filter((o) => o.page === page && !drawsNothing(o));
}

/** 「两端撑满」**宽**那一轴：可用区的左右两端（分栏时＝自己站的那一栏）。 */
function spanBoxOf(model: ICanvasDocModel, el: ICanvasEl): { x: number; w: number } {
  const s = availSpanOf(blocksOf(model, el.page), el, 'x', spanBoundsOf(model, el, 'x'));
  return { x: Math.round(s.lo), w: Math.max(1, Math.round(s.hi - s.lo)) };
}

/** 「两端撑满」**高**那一轴（2026-10-16 用户：「尺寸中高度也添加两端撑满」）：上端贴可用区的
 *  上缘（版心/格内容区上缘，上面有件就贴它的下沿），下端吃到下边第一件为止 —— 没有件就是
 *  **整条版心高**（用户：「没有元件就是撑满版心」）。
 *  🔴 **地板（内容高）也在这份里**：与尾趟那两档同一条 —— `.blk` 是 `overflow:hidden`，
 *  估矮了是**当场裁字**（量不出内容高的型拿它现在的高当地板）。 */
function spanBoxOfH(model: ICanvasDocModel, el: ICanvasEl): { y: number; h: number } {
  const s = availSpanOf(blocksOf(model, el.page), el, 'y', spanBoundsOf(model, el, 'y'), flowGapOf(model, el.page));
  const content = el.kind === 'text' ? hugHeightOf(el, el.w) : el.kind === 'table' ? contentHOf(el as ICanvasTableEl) : null;
  const floor = Math.max(1, Math.round(content ?? el.h));
  return { y: Math.round(s.lo), h: Math.max(floor, Math.max(1, Math.round(s.hi - s.lo))) };
}

/** **「高＝两端撑满」在「没开自动纵排」的页面上那一趟**（2026-10-16）：与开着自动纵排那一趟
 *  同一份口径（见 {@link spanBoxOfH}）—— 只差**上端跟不跟着挪**：这一档页面上每一件都是
 *  绝对定位、`y` 归用户 ⇒ 上端真的由这一趟挪（与流里那些件恰好相反，它们的上端归流）。
 *
 *  🔴 **它必须存在**：面板上那两颗钮不看页面开没开自动纵排 —— 少了这一趟，这一档在那种页面上
 *  就是「亮着点不动」（这一族一直在治的毛病）。
 *  ⚠️ **每趟都跑、不看 `hug`**（与 `pctSizedOutsideFlow` 同一个理由）：换纸张 / 改页边距之后
 *  **打开文件看到的就是对的**，不必等谁去碰一下。
 *  ⚠️ 一件都没变 ⇒ 返回**同一个对象**（上层靠这个判「要不要重画」）。 */
function spanSizedOutsideFlow(model: ICanvasDocModel): ICanvasDocModel {
  if (!model.elements.some((el) => autoModeOf(el.autoH) === 'span')) return model;
  let changed = false;
  const elements = model.elements.map((el) => {
    if (autoModeOf(el.autoH) !== 'span' || drawsNothing(el)) return el;
    const at = spanBoxOfH(model, el);
    if (at.y === el.y && at.h === el.h) return el;
    changed = true;
    return { ...el, ...at };
  });
  return changed ? { ...model, elements } : model;
}

/** **「撑满剩余」（`autoW` / `autoH` 任一为 `'fill'`）落在哪儿**：从件**自己那个 `x`/`y`** 出发，
 *  向右 / 向下吃到「可用区边界 **或第一个挡路的件**」。
 *
 *  🔴 **它不需要「流」**（用户口径 2026-10-14：「撑满剩余也要支持任意位置」）——整段算的只是
 *  绝对矩形 + 这一页上别的件 + 版心边界，与谁在排队无关。第一百一十五轮那条反向口径
 *  （「固定位置…**不要**支持撑满」）**就此作废**：当时以为「剩余」是流算出来的概念，
 *  其实它量的是**从这个位置到下一个挡路者之间那块地方**，钉住的件一样有。
 *
 *  ⚠️ 两条老规矩一个字不动：**宽那一轴保持自己那个 `x`**（这是它与「撑满整格」的分界，
 *  见 `packRows` 里那一段），只把它收进版心（不伸进页边距）；**`y` 不动**（上面还有别的东西时
 *  往上挪就直接压上去了）。 */
function fillBoxOf(model: ICanvasDocModel, el: ICanvasEl): { x: number; y: number; w: number; h: number } | null {
  const fillW = autoModeOf(el.autoW) === 'fill';
  const fillH = autoModeOf(el.autoH) === 'fill';
  if (!fillW && !fillH) return null;
  const g = contentGeometryOf(model, el.page);
  const x = fillW ? Math.max(Math.round(el.x), Math.round(g.margin.left)) : el.x;
  // 「挡路的件」= **这一页上别的每一件**（钉住的 / 覆盖件也在内 —— 它们一格不动，正是会被压住的那一批），
  // 各自用**自己的坐标**量。⚠️ 画不出东西的件不算（`drawsNothing`）：它们一个像素都看不见，
  // 挡路只会白白缩一截 —— 与 `inFlow` 那一条是同一个理由。
  const others = model.elements.filter((o) => o.page === el.page && o.id !== el.id && !drawsNothing(o));
  const span = fillSpanOf(
    { id: el.id, x, y: el.y, w: el.w, h: el.h },
    others,
    { right: g.margin.left + g.contentW, bottom: g.margin.top + g.contentH, ceil: g.contentH },
    { w: fillW, h: fillH },
    // 地板：撑满可以缩，但**不能把字裁掉**（`.blk` 是 `overflow:hidden`）—— 量不出内容高的型拿现在的高当地板。
    (w) => (el.kind === 'text' ? hugHeightOf(el, w) : el.kind === 'table' ? contentHOf(el as ICanvasTableEl) : null) ?? el.h,
  );
  return { x, y: el.y, w: fillW ? span.w : el.w, h: fillH ? span.h : el.h };
}

/** **排版**（对外的那一个）：`reflowOnce` 走一趟，然后**追一拍**（见下）。
 *
 *  ## 🔴 为什么要追这一拍（用户口径 2026-10-12）
 *
 *  > 拖动改变文字组件宽高后，再点撑满剩余里面的文本没有实时更新，同理，**只要改变容器大小
 *  > 或更新内容都要实时反馈效果**。
 *
 *  文字链的分配（`reflowOnce` 的 ⓪，`distributeChains`）读的是**模型里存着的那份宽高**，
 *  而真正的宽高是**同一趟的后面**才解出来的 —— 两条路会给出不同的数：
 *
 *  · `autoW: 'fill'`（宽＝撑满剩余）的宽由**落位**给（拖窄过的件模型里还存着 200，落位给 329）；
 *  · `autoH: 'fill'`（高＝撑满剩余）的高由**尾趟那 4 轮不动点**给；
 *  · `autoH: 'content'`（高＝适应内容）的高由**内容**给（打一个字它就变）；
 *  · 分栏宽由**改栏数 / 换纸**给。
 *
 *  ⇒ 分配**慢了整整一拍**：屏幕上看到的是「几何已经是新的、框里的字还是按旧的分的」。
 *  真机读数（用户那份 `未命名-2.ick`，2 栏、链首 2303 字）：拖窄到 200 再点「宽＝撑满剩余」
 *  ⇒ 那一趟给出 `1372 / 1682`，而**同一份模型再排一趟**给出正确的 `2303 / 751`。
 *  这正是用户说的「没有实时更新」—— 一个不动点迭代本该收敛，却把它留给了「下一次重排」。
 *
 *  ## 追法：拿这一趟解出来的几何重新分配，分配真变了就再排一趟 —— **但只在收敛时才认**
 *
 *  · **只追一趟**：这一拍本来就只慢一拍（真机读数：第 2 趟就是正确的 `2303 / 751`，第 3 趟与它
 *    逐字节相同）。多追几趟**不会更对**：`autoH: 'content'` 那个成员的高度与它手里那段字是
 *    **互相定义**的，而两把尺子在「一行装不下整数个全角」时本来就差 ≤2 行（见文档 §94「已知遗留」）
 *    ⇒ 那种组合下每趟都会再吐一行给下游，追得越多推得越快。**收敛才认，不收敛原样退回**。
 *  · **早退**：① 不带 `hug` 的调用（载入 / 迁移 / 只改坐标）从来不追 —— 那些路**不做链分配**，
 *    追了反而会把「打开一个字节不动」破掉；② 这一趟什么都没动（`once === model`）⇒ 分配读的
 *    就是这一趟解出来的那份几何，已经是定点；③ 重新分配**返回同一个对象**（没有链 / 已经分好）
 *    ⇒ 当场收工；④ 追完那一趟**再分一次还变** ⇒ **退回 `once`**（＝本轮之前的行为，一个字节不多动）。
 *  · **钱**：用户那份 7657 字的文件量到 `reflow(hug)` = **1.12 ms**（不 hug 0.12 ms），
 *    所以「最坏多排一趟 + 两次 `distributeChains`」在这一档量级上是白拿的；早退那四条保证稳态
 *    （打字）通常只多一次 `distributeChains`（无链时连它都立刻返回同一个对象）。
 */
export function reflow(model: ICanvasDocModel, opts: { split?: boolean; hug?: boolean; editing?: string } = {}): ICanvasDocModel {
  const once = reflowOnce(model, opts);
  if (opts.hug !== true || once === model) return once;
  // 拿**这一趟解出来的**几何再分一次；分配没变（没链 / 已经分好）⇒ 这一趟本来就是定点。
  const caught = distributeChains(once, (p) => effColWOf(once, p), opts.editing);
  if (caught === once) return once;
  const out = reflowOnce(caught, opts);
  // 🔴 **收敛才认它**：拿 `out` 自己的几何再分一次，必须**返回同一个对象**（＝分配与几何互相是定点）。
  //    不收敛就**退回 `once`**（＝这一轮之前那个「慢一拍」的结果），一个字节都不多追 ——
  //    那种情形是**两把尺子对不上**（`linesOfPlain` 的行数模型 vs `splitTextAtHeight` 的逐字折行，
  //    见文档 §94「已知遗留」），再追几趟只会把偏差推得更快，不会收敛。
  return distributeChains(out, (p) => effColWOf(out, p), opts.editing) === out ? out : once;
}

function reflowOnce(model: ICanvasDocModel, opts: { split?: boolean; hug?: boolean; editing?: string } = {}): ICanvasDocModel {
  // ⚠️ **没开「自动纵排」的页面**：下面整段不跑（件是画在哪就在哪，`x`/`y` 归用户）。
  //    但**宽高自适应**是这一件自己的事、与流无关 —— 面板清空 W/H 那一刻若不算，
  //    用户看到的是「清空了没反应」。所以这里单独补一趟（只碰开着 autoW/autoH 的件，
  //    **别的一格不动**，返回同一个对象时上层也照旧不重画）。
  if (!model.setup?.flow) {
    // ⚠️ **百分比那一趟在这一支上也要跑**（不只是 `hug` 那一趟）：理由写在
    //    `pctSizedOutsideFlow` 上 —— 换纸张之后打开文件看到的就是对的。
    //  🔴 **「高＝两端撑满」也在这条路上**（`spanSizedOutsideFlow`，同样不看 `hug`）——
    //    面板上那两颗钮不看页面开没开自动纵排，少了它这一档在那种页面上就是「亮着点不动」。
    const sized = spanSizedOutsideFlow(pctSizedOutsideFlow(model));
    return opts.hug === true ? autoSizeOutsideFlow(sized) : sized;
  }

  // ⚠️ **让过位**的那份几何（页眉页脚先占地方）：下面续排用的 `contentH` 也从这儿取 ——
  //    不然「长文在页底切开」切在**名义版心**的高度上，接着排的那半截会压在页脚里
  const geo = contentGeometryOf(model, 0);
  const gap = Math.max(0, Number(model.setup.gap ?? DEFAULT_FLOW_GAP) || 0);
  const cols = columnsOf(model.setup);

  // ⓪ **文字链：顺用户拖出来的连通关系把字分下去**（`distributeChains`，见 `i-canvas-text-flow.ts`）。
  //  🔴 **第八十七轮起这里没有「自动切开」了**：从前那一趟（`splitForColumns`，挂 `opts.split`）
  //     会按栏/页预算**凭空冒出新的框**，而用户口径把它否掉了 ——
  //     「文字组件不要自动流到下一页，默认超出后截断，可以通过多个文字组件建立连通的关系实现流动」。
  //     现在**框是用户画的、几个就是几个**：装不下的字当场裁掉（`.blk{overflow:hidden}`），
  //     想让它接着排就自己再画一个框、把把手拖上去。
  //  🔴 **只在 `hug` 那一趟做**（打字每帧／松手提交）：分配**不改几何、不增减件**，
  //     所以每帧重算不跳版面、不打乱选中与光标；而「打开一个字节不动」靠**不进载入路**守住
  //     （载入那趟不传 `hug`）。空闲时确定性 ⇒ 下面那句「没变就返回同一对象」仍成立。
  /** 这一页文字件的**有效宽**（分栏 ⇒ 栏宽；不分栏 ⇒ 版心宽）—— 链内收窄与折行都问它。 */
  const colWOf = (p: number): number => effColWOf(model, p);
  // 🔴 **百分比尺寸先折成像素、再分链**（顺序有讲究）：链内收窄与折行都按**有效宽**算，而
  //    「宽＝50%」正是用户给这一件定的有效宽 —— 反过来的话，链会按 `'pct'` 之前那个旧像素数
  //    把字分下去，屏幕上表现为「框按 50% 画好了，字还按原来那个宽折行」。
  const sized0 = pctSizedOutsideFlow(model);
  const source = opts.hug === true ? distributeChains(sized0, colWOf, opts.editing) : sized0;

  // ① **先把每个「盒子」（容器 / 表格，连带里面那些，自底向上）排好**（盒内流，坐标相对盒子；
  //    **没有底边** ⇒ 先撑高）。这是「不拆题」那条梯子的第一级：先撑高，撑不动才整块翻页。
  //    ⚠️ 盒子的高**只增不减**：用户手动拉高过就尊重它（内容多了再往上长）。
  //    ⚠️ 页流随后可能把它**撑宽**（「撑满」那一档）—— 里面是按旧宽排的，见下面那趟重排。
  const withBoxes = source.elements.map((el) => {
    // 🔴 **表格是这一族唯一的「容器」**（用户口径 2026-10-10「删除容器，增强表格…取代容器」）：
    //    它每一格都是个小容器，所以它要在页流之前先把自己（连带每一格）排好。
    if (el.kind === 'table') return layoutTable(el, gap, opts.hug === true);
    return el;
  });

  // ①′ **文字件的高度随内容长高**（用户口径：「内容超后没有自动添加页」「不论多栏都没有自动跑到下一页」）：
  //    一件文字装不下自己的字（`.blk` 是 `overflow:hidden` ⇒ 多出来的**直接被裁掉**），
  //    把框高撑到内容实际要的高度，后面的件顺着往下走、装不下自己进下一栏/下一页。
  //    ⚠️ **只长不缩**（`max`）：用户手动拉高过的框不该被掰回去 —— 「我什么都没改它自己变了」。
  //    ⚠️ 只动**文字**：表格的高量不出来（行数随内容）、图有自己的比例、容器的高是它自己的事。
  //    ⚠️ 宽度用**栏里的有效宽**（分栏时 `w` 会被收进栏宽 ⇒ 折行更多 ⇒ 高要跟着重算）。
  //    🔴 **打字那一趟也走这里**（用户口径 2026-10-10：「编辑的时候外框会跟随变化，但是其它内容
  //       没有跟随移动，体验不好，**要所见即所得**」）—— 从前打字传 `hug: false` 不撑，
  //       代价是**屏幕上看到的与收笔之后不是一个版面**。甩到下一页那一头由 `ICanvasEditor`
  //       那个「把光标拉回视野」的 effect 接住（见那边的 `followEdit`）。
  //       ⚠️ 不传 `hug` 的调用方（迁移、载入、只改坐标的那些）照旧不撑：这一趟只由 `hug: true` 打开。
  //    ⚠️ 从前只碰**参与纵排**的件（标了「固定位置」的与覆盖件**一格不动**）—— 🔴 **第一百一十五
  //       轮起钉住的件也要量**（用户口径：「固定位置要支持适应内容」）：它不排队 ⇒ 流不会碰它的
  //       高，只能由这里替它量。覆盖件（装订栏那种竖排字）与画不出东西的件**照旧不动**。
  const hugged = opts.hug !== true
    ? withBoxes
    : withBoxes.map((el) => {
        // ⚠️ 表格**里面**已经在上面的 `layoutBox` 里 hug 过了（那里才知道每一格多宽）；
        //    表格自己的高由 `layoutTable` 算（行高是格内容撑出来的），这里不能再量一遍。
        if (el.kind === 'table' || (!inFlow(el) && !el.pinned)) return el;
        // 🔴 **钉住的件不收进栏宽**（`w0` 就是它自己的 `w`）：它不在栏里、可以摆在任何地方
        //    —— 拿栏宽去折行会量出一个它根本用不上的高。其余各件照旧按栏里的有效宽量。
        //    ⚠️ **「两端撑满」与「撑满剩余」都是例外**（用户口径 2026-10-14）：前者的两个端点由
        //    可用区给；后者量的是「从这个位置到下一个挡路者之间那块地方」——**都不需要「流」**。
        //    所以钉住件这一趟要把这两档都落实（它是钉住件唯一能定框的地方），定完再量高。
        if (el.pinned) {
          const at = autoModeOf(el.autoW) === 'span' ? spanBoxOf(model, el) : null;
          let base = at ? { ...el, ...at } : el;
          if (autoModeOf(base.autoH) === 'span') base = { ...base, ...spanBoxOfH(model, base) };
          const fill = fillBoxOf(model, base);
          if (fill) base = { ...base, ...fill };
          return autoSizedEl(base, base.w);
        }
        // 🔴 **宽自适应**（`autoW`）与**高自适应**（`autoH`）都收在 `autoSizedEl` 里，
        //    与容器里那些子件共用同一份算式（两处各写一套必然时灵时不灵）。
        //    传进去的 `w0` 是**栏里的有效宽** —— 分栏时件被收进栏宽，折行更多、高要重算。
        //    🔴 **「两端撑满」按整条带宽量**（2026-10-17）：它独占一行（见 `packRows` 组行那条），
        //    真实落点就是这一栏的整宽；按模型里那个旧 `w` 量（可能已被挤成 1px）会把高
        //    算成几百像素，整栏中间留一大块空白。
        const spanW = autoModeOf(el.autoW) === 'span';
        const bandW = spanW
          ? (cols ? cols.colW : contentGeometryOf(model, el.page).contentW)
          : (cols ? Math.min(el.w, cols.colW) : el.w);
        return autoSizedEl(el, bandW);
      });

  // 分栏：**页流按栏走**（填满一栏再下一栏，栏满进下一页）。格子的**里面**另有一套（`layoutCell`）
  // —— 用户口径 2026-10-10「页面中的栏也是一个容器，只是固定一列并纵向布局」：两层的**口径与词汇
  // 一样**（段间距 / 栏间距 / 对齐 / 撑满），但格子不分页（它先撑高），页流才翻页。
  // **每页问一次它自己的框架**：版心顶/底、栏、段间距都可能与上一页不同（默认跟随上一页）
  const frameOf = (p: number): PackFrame => {
    const st = setupOfPage(model, p);
    // 🔴 **版心要给页眉页脚让位**（用户口径 2026-10-08：「页眉页脚不要限制高度，栏高要自适应」）：
    //    正文排到哪儿为止看的是 `contentGeometryOf`，不是 `geometryOfPage` ——
    //    页脚写了几行，正文就在上面几行处收住。⚠️ 这条**只影响版心的上下**：
    //    左右与纸面一个字都不动（`contentGeometryOf` 的注释里有为什么不能并进 `geometryOfPage`）。
    const g = contentGeometryOf(model, p);
    const c = columnsOf(st, p);
    return {
      top: g.margin.top,
      limit: g.margin.top + g.contentH,
      cols: c,
      // 🔴 **识别分栏件收进栏宽**（用户口径 2026-10-18：「还有超出栏的内容」）：
      //    只对 OCR 导入写下的 `colFit` 页生效；手工分栏页照旧保留用户画的宽。
      clampW: st.colFit === true,
      gap: Math.max(0, Number(st.gap ?? DEFAULT_FLOW_GAP) || 0),
      grid: Math.max(0, Number(st.baselineGrid) || 0),
      // **交叉轴对齐**：页面**不给这一位**（见 {@link PackFrame.align}）—— 页面恒自由，
      // 自由档里没有「格」可对齐；`st.align` 自 2026-10-12 起**一个读者都没有了**
      // （面板上那一排 2026-10-11 就撤了：用户口径「排布固定成自由，对齐一起删掉」）。
      // 🔴 **页面恒自由：各件保留自己的 `x`/`w`，只依次往下堆**（见 {@link PackFrame.free}）。
      //
      //  **2026-10-12 起不再看 `setup.layout`**（用户口径：「分栏要和单栏一样的逻辑，当前分栏后
      //  许多地方逻辑变了，不要有特殊处理，分栏后里面的组件需要保持和单栏那样」）：
      //  从前这一位是 `st.layout === 'stack'`，而面板上「把栏数改成多栏」会**顺手把这一位清掉**
      //  （`ICanvasEditSections` 的 `setCols`）⇒ **分栏页是唯一一个「纵排」的页面**，
      //  于是它比单栏多出一档**横向投影**（`packRows` 里那句 `shift`：把件拽回栏左缘）——
      //  真机症状就是用户报的那一条：**分栏后拖动 `x` 与拖左把手缩放全部「弹回去」**。
      //
      //  🔴 **「自由」与「哪一格」是两件事，页面这一层只该有后者**：单栏页的那一格是版心、
      //  分栏页的那一格是某一栏（`cols`）—— 扣掉「那一格」的差，两层算的必须是同一套。
      //
      //  ⚠️ **版面一个像素都不变**（不必迁移）：横向投影**是幂等的**，而它每一趟的结果都由
      //  `reflow` **写回模型**（`placed` 覆盖 `x`/`w`）⇒ 盘上那些 `x`/`w` 本来就是投影的**输出**，
      //  关掉投影它们原样落在原地。`st.align` 同理（居中/靠右写回来的就是那些数）——
      //  于是**页面级的「对齐」也一起失去了最后一个读者**（面板上那一排早撤了）。
      free: true,
      // ⚠️ 这两个只有**没分栏**时才读得到（`cols === null` 那一档）：有栏时「那一格」由 `cols` 说了算。
      left: g.margin.left,
      width: g.contentW,
      // 「一格不动」的那些件（钉住的 / 覆盖件）：它们不参与纵排，模型坐标就是落点 ——
      // 「撑满剩余」要绕开它们（用户口径 2026-10-11：「宽高 的撑满不能挤掉右侧或下方」）。
      fixed: model.elements
        .filter((o) => o.page === p && !inFlow(o) && !drawsNothing(o))
        .map((o) => ({ id: o.id, x: o.x, y: o.y, w: o.w, h: o.h })),
    };
  };
  let members = flowSequence(hugged.filter(inFlow), cols);
  // 🔴 这里起是**按段排**（`packAcrossSegments`）：整条流一个 `breakBefore` 都没有时它与
  //    `packRows` 逐位相同；有标记时被切成几段、每段**从新的一页起**、而且是**顺延**的。
  let outer = packAcrossSegments(members, frameOf);
  // 🔴 **页流可能把容器撑宽**（「撑满」那一档把独占一行的件拉到整格宽）：容器里面是按**旧宽**排的
  //    ⇒ 用**新的宽**再排一遍容器，页流跟着重跑一趟（宽不变，位置可能因为容器的高变了而顺移）。
  //    ⚠️ **不做成不动点迭代**：容器的宽只由「它在页上是不是独占一行」决定，与它自己的高无关
  //    ⇒ 第二趟量出来的宽必然与第一趟相同，跑两趟就停。
  //    ⚠️ 只在**真的变了**那一趟付这第二遍的钱：位置一写回模型，下一次 `reflow` 的容器已经是终宽了。
  const relaid = withBoxes.map((el) => {
    const at = outer.placed.get(el.id);
    if (!at || at.w === el.w) return el;
    if (el.kind === 'table') return layoutTable({ ...el, w: at.w }, gap, opts.hug === true);
    return el;
  });
  if (relaid.some((el, i) => el !== withBoxes[i])) {
    // ⚠️ 重排要用 **`hugged` 那一份**（参与纵排的件在上面已经量过高），只有**换过宽的表**
    //    才换成 `relaid` 那份 —— 直接拿 `relaid` 会把 hug 量出来的高丢掉：表格从单栏切到
    //    两栏、宽一缩就触发这一趟，同一件文字第一趟 h=61、第二趟 h=41，位置每趟往下抖 20px
    //    （2026-10-17 真机：整理后第二次重排栏二整体下移）。
    const repack = relaid.map((el, i) => (el === withBoxes[i] ? hugged[i] : el));
    members = flowSequence(repack.filter(inFlow), cols);
    outer = packAcrossSegments(members, frameOf);
  }
  // 🔴 **钉住的件：上面那趟 hug 量出来的宽高，得**自己带**到这个出口上**（第一百一十五轮）。
  //    出口的几何只有两个来源：`placed`（排版器给的落点）与 `relaid`（= `withBoxes` 那一份）。
  //    `placed` 里**没有钉住的件** —— 它 `inFlow` 为假、压根不进 `members`（这正是「钉住」的意思）。
  //    于是上面那张 hug 表替它量出来的宽高**到不了这里**，表现为「那颗钮亮着点不动」：
  //    引擎算了、算完就丢。从前「钉住的一格不动」是靠**不量它**实现的，这一轮改成要量它，
  //    就必须把结果接回来（两处各写一套的话，症状是「同一个钮，开关一下自动纵排就不灵了」）。
  //    ⚠️ **只接 `!inFlow` 的那些**：参与纵排的件由 `placed` 覆盖（那边已经是量过的宽高），
  //    容器那一趟的 `layoutTable` 也不许被这里顶掉。
  //    ⚠️ 下标对齐是白给的：`hugged` 与 `relaid` 都是 `withBoxes` 的同序 `.map`。
  let base = relaid.map((el, i) =>
    hugged[i] !== withBoxes[i] && !inFlow(el) ? hugged[i] : el,
  );
  let placed = outer.placed;

  // ①‴ **跨页拆表**（用户口径 2026-10-11「让表格真能跨页」）：一张比整幅版心还高的表，
  //    按**行边界**切成几块，每块（连同重画一遍的表头）各落在自己那一页上。
  //    🔴 **只在显式动作那一趟做**（与 `splitForColumns` 同一个 `opts.split`、同一个理由：
  //    打字每帧都走这里，顺手切一刀就成了「边打字边冒出一张新表」）。
  //    🔴 **必须排在 `layoutTable` 之后**：切点按 `rowHeightsOf` 算，而它读的是**格里的件**
  //    （那些坐标是 `layoutTable` 写回模型的）—— 排在前面就是拿上一版的旧坐标切。
  //    ⚠️ 用**第 1 页**的版心高当预算（与 `splitForColumns` 传 `geo.contentH` 同一条）：
  //    各页可以有各自的纸与页眉页脚，按页各算一份得先把件排完才知道落在哪儿 ——
  //    那是「拆完再排、排完再拆」的不动点，不值当（多页异构是极少数）。
  let spliced = false;
  if (opts.split) {
    const pieces: ICanvasEl[] = [];
    for (const el of base) {
      // 钉住的 / 覆盖件**一格不动**（它们压根不参与纵排，「落在哪一页」对它们没有意义）
      if (el.kind !== 'table' || !inFlow(el)) {
        pieces.push(el);
        continue;
      }
      const parts = splitTableByRows(el, geo.contentH);
      if (parts.length > 1) spliced = true;
      pieces.push(...parts);
    }
    if (spliced) {
      // 拆完**直接重排一遍**（件变多了、`y` 也换了）—— 格子里面**不用重排**：
      // 格内件的坐标相对那一格，切行不动它们（见 `splitTableByRows` 的头注）
      base = pieces;
      // 🔴 **这里也要分段版**：拆出来的**每一块**都继承原表的 `breakBefore`（`splitTableByRows`
      //    的第 1 句就是 `{...el}`）⇒ 第 1 块起新页、后续块各自也起一页（本来就一块一页，
      //    与逐块顺排的结果一致），而**下游的件跟着落在最后一块那一页上** ——
      //    与不拆那一趟（`.placed` 由上面那次分段排算出来）**同一套口径**，页数才对得上。
      placed = packAcrossSegments(flowSequence(base.filter(inFlow), cols), frameOf).placed;
    }
  }

  // ①″ **「撑满剩余」（高）落地：从自己的顶往下，吃到下边第一个挡路的件为止**。
  //   用户口径（2026-10-10）：宽高各有两档 —— **适应内容**（框贴着内容）与**撑满剩余**
  //   （占掉还剩的地方）。**铺到哪儿为止**（用户口径 2026-10-11 这一轮改的）：
  //
  //   > 宽高 的撑 满不能挤掉右侧或下方
  //
  //   追问两轮钉死：**两个方向都会挤**；铺法一律 **碰到件就停（两轴对称）**。
  //   ⇒ 「剩余」＝ 从自己的顶往下**到下边第一个挡路的件的上缘**（没有才吃到版心底），
  //   算式收在 {@link fillSpanOf} 那一份里（宽那一轴与它同一份，见下面那句）。
  //   ⚠️ 这一档 2026-10-10 那版的脾气是「**顶到底铺满整幅**」—— 下面垫着件时会把它顶到下一页
  //   （用户口径里的「挤掉下方」）。改完的后果之一：**自动纵排下紧跟着还有件时，这一档几乎
  //   没什么可撑的**（那一件本来就贴着这一件的下缘站，只剩一个段间距的余地）。
  //  🔴 **必须排在排版之后**：撑到哪儿得先知道自己在哪儿 —— `y`/`w` 都是 `packRows` 给的。
  //   **宽那一轴不在这儿**：`packRows` 的落位那一段已经按同一条口径把它定下来了
  //   （同一个按钮的两轴各走各的自然出口，别在两处各写一套）。
  //  ⚠️ **被别的件挤下去就跟着缩**（每次都重量，不是「只长不缩」）—— 「撑满剩余」是用户
  //   点出来的明确意图，量出来比现在小就缩；不然换纸 / 后面添了东西之后，它会一直撑在
  //   按旧版面算出来的那个高度上（看起来就是「撑满」失效了）。
  //  ⚠️ **地板是内容高**：撑满可以缩，但**不能把字裁掉**。撑到挡路件那儿还不到内容高时
  //   **地板赢**（宁可把下边那件往下顶，也不丢字 —— `.blk` 是 `overflow:hidden`，估矮了
  //   是**当场丢内容**）。量不出内容高的型（图 / 形状 / 公式…）拿它现在的高当地板。
  //  ⚠️ **改了自己的高就得重排**（后面的件要顺移、可能进下一栏 / 下一页），而重排之后
  //   别人的落点变了 ⇒ 又得重量一遍。这是**不动点迭代**：这一轮起「挡路的件」把每一趟的
  //   涨幅夹住了（最多长到它的上缘，最少缩到内容地板），两头都有界；件数有限
  //   ⇒ 必然收敛。给 4 趟（同一页上摆两件「撑满高」才会用到第二趟），
  //   剩下的下次「重排一遍」自然对齐 —— 与「按栏续排 × 自适应宽」那条边界同一个口径：
  //   **不追求一趟到位**。
  //  ⚠️ **两档都在这趟里**（`'fill'`「撑满剩余」/ `'span'`「两端撑满」，2026-10-16 用户：
  //    「尺寸中高度也添加两端撑满」＋「碰到其它元件就停止，没有元件就是撑满版心」＋「不要挤走任何
  //    东西，只撑可用空间」＋「宽高撑满都是可用空间，这个一定要统一」）：两档量的是**同一份可用区**
  //    （`availSpanOf` —— 与宽那一轴用的是**同一个函数**），只差**上端那个端点跟不跟着走**。
  //    ⚠️ 它们**只能**住这一趟：改了高就得**重排**（下面的件自己顺下去、装不下就进下一栏/下一页），
  //    而排版那一趟（`packRows`）是在往下走的过程中算的、手上没有最终高 —— 在那儿撑高不是被
  //    下一行压住就是得把下一行挤走（用户口径恰恰是**不许挤走**）。
  //  ⚠️ 参与纵排的件由 `placed` 给；**钉住的 / 覆盖件**（`inFlow` 为假）不参与纵排 ⇒ 用它们自己的
  //    坐标当落点（它们一个像素都不动）。盒子里的子件也不在这一趟里 —— 它们没有「所在栏」可言，
  //    撑满由**那一格自己**在排版时收（`fillHeightInCell`：铺到这一格的内容底边，碰下边的件就停，
  //    口径与这里逐字相同）。
  //  ⚠️ **与上面那趟 hug 同一个开关**（`opts.hug`）：**打字那一趟也开着**（2026-10-10 起）——
  //    「撑满剩余」的件会跟着「还剩多少」每帧重算，这正是要的（它就是「吃掉剩下的地方」）；
  //    不传 `hug` 的调用方（载入、迁移、只改坐标）照旧一个都不动。
  /** 这一趟要认的那几件（开着 `'fill'` / `'span'` 高自适应的）。一件都没有 ⇒ 下面整段不跑。 */
  const sized = base.filter((el) => {
    const m = autoModeOf(el.autoH);
    return m === 'fill' || m === 'span';
  });
  /** 🔴 **有「高＝两端撑满」的件 ⇒ 不看 `hug` 也要跑**（与 `pctSizedOutsideFlow` 那条同一个理由：
   *  换纸张 / 改页边距之后**打开文件看到的就是对的**，不必等谁去碰一下 —— 而它在面板上、
   *  在真机上都是「点一下就要有反应」的一档，钉住的件更是只能靠这一趟定框）。
   *  ⚠️ **`'fill'`（撑满剩余）照旧只在 `hug` 那一趟动**（老规矩一个字节不改：
   *  载入 / 迁移 / 只改坐标的那些路不碰它）。 */
  const sizedSpan = sized.some((el) => autoModeOf(el.autoH) === 'span');
  if ((opts.hug === true || sizedSpan) && sized.length > 0) {
    /** 🔴 **挡路件那份名单在进这一趟之前就冻住**：它量的是「**排版定下来的那个版面**里，这一件
     *  旁边还空着哪儿」—— 而这一趟改了高就得**重排**（下面的件顺下去、装不下就进下一栏/下一页），
     *  重排之后别人挪走了、再量一遍量到的是「别人刚腾出来的地方」⇒ **越吃越多**，把整页吃光
     *  （真机读数：一件从 198 长到 464 —— 它把下边那批顶到下一页，下一轮量到「下面空了」，
     *  于是一口气长到 702 ＝整条版心，别人全被挤走 ✗）。用户口径：「**不要挤走任何东西，
     *  只撑可用空间**」。
     *  ⚠️ 冻结的是**位置**，不是「哪几件」：一件一件按页取用（这一件自己被挤到别页去了，
     *  跟着它换一页那批人）。
     *  ⚠️ 这一份名单**没有幽灵**：参与纵排的件取它**刚排出来的落点**（`placed` 覆盖了每一个
     *  参与纵排的件），钉住的 / 覆盖件不参与纵排 ⇒ 拿它自己的坐标 —— 从前「高＝两端撑满」
     *  那一支拿的是**模型坐标**，撞见的那群幽灵见 `packRows` 里那段注释（真机读数）。 */
    const frozen: { page: number; r: FillRect }[] = [];
    for (const o of base) {
      if (drawsNothing(o)) continue;
      const op = placed.get(o.id);
      frozen.push(op
        ? { page: op.page, r: { id: o.id, x: op.x, y: op.y, w: op.w, h: op.h } }
        : { page: o.page, r: { id: o.id, x: o.x, y: o.y, w: o.w, h: o.h } });
    }
    /** 🔴 **在流里的件：挡路的第一件 ＝ 流序上真正在它「下面」的那一件**（不管横轴压不压得上
     *  —— 流本来就是**纵向堆**的）。拿横轴的带子去认会认出**四行之外**那张图 ⇒ 撑过去把中间
     *  整段顶走（真机读数：一件 `x476..723` 的件，底下那行 `x64..311` **横轴压不上**，而四行
     *  之外的图压得上 ⇒ 它一口气长到那张图跟前，把中间两件顶到了下一页）。
     *  ⚠️ **同一行的成员要跳过**（并排的几件 `y` 相同 ⇒ 不是「下面」；按带子认的话它们本来也
     *  压得上、会当挡路的）。钉住的 / 覆盖件不在流序里 ⇒ 仍按带子认（它们就摆在那个位置）。
     *  ⚠️ 下一件在**别的页**上 ⇒ 这一件下面**没有**流里的挡路件（撑满到版心底）
     *  —— 也正是「没有元件就是撑满版心」那一条（它是这一页最后一行的情形）。 */
    const inFlowIds = new Set(base.filter(inFlow).map((e) => e.id));
    const nextBelowOf = new Map<string, string>();
    const flowOrder = flowSequence(base.filter(inFlow), cols).map((e) => e.id);
    for (let i = 0; i < flowOrder.length; i += 1) {
      const me = placed.get(flowOrder[i]);
      if (!me) continue;
      for (let j = i + 1; j < flowOrder.length; j += 1) {
        const nx = placed.get(flowOrder[j]);
        if (nx && nx.page === me.page && nx.y > me.y + 0.5) { nextBelowOf.set(flowOrder[i], flowOrder[j]); break; }
      }
    }
    for (let round = 0; round < 4; round += 1) {
      let touched = false;
      const next = base.map((el) => {
        const mode = autoModeOf(el.autoH);
        if (mode !== 'fill' && mode !== 'span') return el;
        // ⚠️ 门开在两种情形：`'span'` 每趟都算；`'fill'` 只认 `hug` 那一趟（见上面 `sizedSpan`）。
        if (mode === 'fill' && opts.hug !== true) return el;
        // ⚠️ **钉住的 / 覆盖件没有落点**（排版器不碰它们）⇒ 拿它自己那个矩形当落点：这一份
        //    `others` 因此是**全班人马**（参与纵排的用落点、不参与的用原位），两档共用。
        const at = placed.get(el.id) ?? { page: el.page, x: el.x, y: el.y, w: el.w, h: el.h };
        const fr = frameOf(at.page);
        if (fr.limit === null) return el;
        const content = el.kind === 'text' ? hugHeightOf(el, at.w) : el.kind === 'table' ? contentHOf(el) : null;
        const floor = Math.max(1, Math.round(content ?? el.h));
        /** 这一件的挡路件：**流里的只认流序上下面那一件**（见 `nextBelowOf` 那条注释），
         *  钉住的 / 覆盖件照旧按带子认（`availSpanOf` 自己判交叉轴压不压得上）。 */
        const nxt = nextBelowOf.get(el.id);
        const others = frozen
          .filter((f) => f.page === at.page && f.r.id !== el.id && (!inFlowIds.has(el.id) || f.r.id === nxt || !inFlowIds.has(f.r.id)))
          .map((f) => f.r);
        /** **`ceil` ＝ 这一栏从栏顶量起的整高**（不是「这一件眼下的剩余」）：封在整高上，
         *  装不下的件还能被排版器**整件挪到下一栏/下一页**去（见那段头注）。 */
        const ceil = Math.max(1, Math.round(fr.limit - fr.top));
        if (mode === 'span') {
          // 🔴 **两端撑满**：上端贴可用区的上缘（上面那件 + 段间距，没有就版心顶），下端吃到下边
          //    第一件挡路的（同上）。`gap` = 段间距：少了它量出来的是「到它上缘」—— 等于把这一件
          //    贴着它长上去，而且每重排一趟再吃一截（幂等当场破）。
          const s = availSpanOf(
            others,
            { id: el.id, x: at.x, y: at.y, w: at.w, h: el.h },
            'y',
            { lo: fr.top, hi: fr.limit },
            fr.gap,
          );
          // ⚠️ **参与纵排的件不上移 `y`**：它的 `y` 归流（排版器下一轮就重写），改 `y` 还会让
          //    `flowSequence` 按 `y` 重排 ⇒ 一条流当场乱掉。对流里的件，上端本来就等于它自己那个
          //    `y`（排版器正是把它摆在可用区上沿的）⇒ 两档算出来的高**逐位相同**，这正是「统一」
          //    要的结果；钉住的件不在流里 ⇒ 上端真的由这一趟挪（那是钉住件唯一能定框的地方）。
          const top = el.pinned ? Math.round(s.lo) : at.y;
          const h = Math.max(1, Math.min(Math.max(floor, Math.round(s.hi - top)), ceil));
          if (h === el.h && (!el.pinned || top === el.y)) return el;
          touched = true;
          return el.pinned ? { ...el, h, y: top } : { ...el, h };
        }
        // `keepGap` = **段间距**：下边那件与这一件之间本来就要留的那一点不算「剩余」
        // —— 少了它，量出来的是「到它上缘」，等于把这一件贴着它长上去（段间距被吃掉）。
        const span = fillSpanOf(
          { id: el.id, x: at.x, y: at.y, w: at.w, h: el.h },
          others,
          { right: at.x + at.w, bottom: fr.limit, ceil },
          { w: false, h: true },
          () => floor,
          fr.gap,
        );
        // ⚠️ **别再取一次 `floor`**：`spanH` 里已经算进去了，而且**挨过栏高那一刀**
        //    —— 在这儿再 `Math.max(floor, …)` 就是把那一刀撤销，框照样长出纸面。
        const h = span.h;
        if (h === el.h) return el;
        touched = true;
        return { ...el, h };
      });
      if (!touched) break;
      base = next;
      // 🔴 重排一律走**分段版**（改了高 ⇒ 顺延跟着重算；「撑满剩余」从前就是这么做的）。
      //    ⚠️ 重排**不会**反过来把这一趟算出来的高改大：挡路件那份名单是冻住的（见上面 `frozen`）。
      placed = packAcrossSegments(flowSequence(base.filter(inFlow), cols), frameOf).placed;
    }
  }

  /** 重排之后**内容**用到第几页（不含「模型里原来有几页」这一项） */
  const usedPages = Math.max(
    ...[...placed.values()].map((p) => p.page + 1),
    ...source.elements.map((e) => e.page + 1),
    1,
  );
  const neededPages = Math.max(model.pages, usedPages);

  /** 这一页**现在**是不是空的（可以收）：一件东西都没有，而且**没有它自己那一页的设置**
   *  （`pageSetups[p]` —— 那页单独换过纸 / 加过底图，删了就把那些设置一起丢了）。
   *  ⚠️ 「一件东西都没有」要问两种：排过的看落点；**钉住的 / 覆盖件**（装订栏、水印…）原地不动，
   *  只问落点会把它们所在的页当成空的 ✗。 */
  const emptyPage = (p: number) =>
    !source.pageSetups?.[p] &&
    ![...placed.values()].some((v) => v.page === p) &&
    !source.elements.some((e) => e.page === p && !placed.has(e.id));

  /** 🔴 **显式重排（重排一遍 / 改栏数 / 改纸）时，页数跟着内容走** —— 尾巴上连着的空页收掉。
   *  用户口径 2026-10-08：「页面设置改变栏数，没有实时刷新页数，导致出现空白页」。
   *  ⚠️ 只收**尾巴上连着**那一段：中间的空页不收（收了就得给后面的页重编号，那是另一件事）。
   *  ⚠️ 与「页数只增不减」不冲突：那条管的是**打字/拖动**那些连续操作（`opts.split` 不带），
   *     它们一页都不收 —— 除非底下这一趟是用户明说要重排。
   *  ⚠️ 代价：**手动加出来的尾部空页**在这一趟也会没掉（这正是用户要的）；
   *     要留住就等排完版再用「页数」加回来 —— 那条路（`setPages`）不经过这里，不会被收。 */
  let pages = neededPages;
  let pageSetups = source.pageSetups;
  if (opts.split) {
    while (pages > 1 && emptyPage(pages - 1)) pages -= 1;
    if (pageSetups && pageSetups.length > pages) pageSetups = pageSetups.slice(0, pages);
  }

  // 🔴 **「变了没有」按对象身份判**（逐件与模型里那一件比）：容器**里面**排好了、而它自己的
  //    `page/y/x/w/h` 一个都没动（很常见：容器在原地，只是子件被撑开）时，只比那五个数会漏掉
  //    ⇒ 直接返回 `source`，把整趟白算（屏幕上：重排一遍什么也没发生）。
  let changed = spliced;
  const elements = base.map((el, i) => {
    const at = placed.get(el.id);
    const next = at && (el.page !== at.page || el.y !== at.y || el.x !== at.x || el.w !== at.w || el.h !== at.h)
      ? { ...el, page: at.page, y: at.y, x: at.x, w: at.w, h: at.h }
      : el;
    // ⚠️ **拆过表那一趟逐位比不了**（`base` 比 `source.elements` 长）—— 那一趟上面已经判成「变了」
    if (!spliced && next !== source.elements[i]) changed = true;
    return next;
  });
  if (!changed && pages === source.pages) return source;
  const out: ICanvasDocModel = { ...source, pages, elements };
  return pageSetups === source.pageSetups ? out : { ...out, pageSetups };
}

/* -------------------- 断流开关：这一页与上一页连不连 -------------------- */

/** 这一页那颗**「不连续」开关**读成三件东西：**锚点件 / 现在开没开 / 它是不是整条流的第一件**。
 *
 *  · `anchor === undefined`（这一页一件参与纵排的件都没有 —— 只有钉住的 / 覆盖件，或者干脆空着）
 *    ⇒ 这颗开关**没处挂**（标记是挂在件上的），右栏置灰并写理由；
 *  · `head === true`（锚点就是**整条流的第一件**）⇒ 也置灰：`segmentsOf` 对第一条流的第一件
 *    **忽略**这个标记，留着能点就成了「点了没反应」；
 *  · `on` ＝ 锚点件上现在有没有这一位（右栏那颗开关的 `checked`）。
 *
 *  ⚠️ **锚点 ＝ 那一页阅读序里的第一件**（不是「这一页元素数组里的第一件」）：`flowSequence`
 *  先按页排，所以顺着整条流找第一件落在这一页的即可 —— 两种说法在这一页有件时是同一件。
 */
export function breakStateOf(model: ICanvasDocModel, page: number): { anchor?: ICanvasEl; on: boolean; head: boolean } {
  // ⚠️ 阅读序用**文档级**的栏（与 `reflow` 里 `flowSequence(…, cols)` 同一个数）——
  //    两处各用一套的话，右栏认出来的锚点与排版器认的那一件可能不是同一件。
  const seq = flowSequence(model.elements.filter(inFlow), columnsOf(model.setup));
  const anchor = seq.find((el) => el.page === page);
  return { anchor, on: anchor?.breakBefore === true, head: !!anchor && anchor.id === seq[0]?.id };
}

/** 把**这一页**也设成「不连续」（`on`）/ 恢复「连续」（`!on`）。
 *
 *  🔴 写的是**锚点件**那一位（{@link breakStateOf}）：标记跟着内容走，页号顺延也跟着走。
 *  ⚠️ 关掉时**把键删掉**（不是写 `false`）—— 仓库口径「清除用删空字段」：盘上不留一行
 *  `"breakBefore": false`，老卷子与「没设过」逐字节一致。
 *  ⚠️ 没锚点 / 本来就是这个状态 / 锚点是整条流的第一件 ⇒ **原样返回同一个对象**
 *  （上层那句「没变就不重画」照旧成立）。第一条流的第一件上，重排本来就忽略它
 *  （`segmentsOf`），所以这里**连写都不写** —— 免得盘上留下一位永远不起作用的标记。
 */
export function setPageBreak(model: ICanvasDocModel, page: number, on: boolean): ICanvasDocModel {
  const { anchor, head } = breakStateOf(model, page);
  if (!anchor || head) return model;
  const cur = anchor.breakBefore === true;
  if (cur === on) return model;
  const elements = model.elements.map((el) => {
    if (el.id !== anchor.id) return el;
    if (on) return { ...el, breakBefore: true };
    const { breakBefore: _b, ...rest } = el;
    return rest as ICanvasEl;
  });
  return { ...model, elements };
}

/* ------------------------- 换纸：把内容收进新版心 ------------------------- */

/** **把每件收进新版心**（横向）：`w` **只收不放**、`x` 平移回来。
 *
 *  换纸 / 换朝向 / 改边距时跑一趟。不跑的症状是真机量到的：A4 上按版心宽插的卷头，
 *  换到 A5 之后**四件横着挂在纸外面**（标题 682 宽挂在 559 的纸上，一直伸到纸外）。
 *
 *  ⚠️ **只动横向**：纵向的「排进新版心」是纵排的活（`reflow`）—— 这里动 `y`
 *     会与用户手摆的版面打架（卷头那三格「姓名/学号/班级」是**并排**的，重排 y 就散了）。
 *  ⚠️ **收到哪儿看它参不参与纵排**：参与纵排的收进**版心**；覆盖件（装订栏/水印/线条/页码）
 *     与标了「固定位置」的收进**纸面** —— 装订栏本来就该贴在纸边、在版心外面。
 */
export function fitToPaper(model: ICanvasDocModel): ICanvasDocModel {
  // ⚠️ **每一件按它自己那一页的几何收**（每页可以有自己的设置，默认跟随上一页）
  /** 这一件该收进哪个横向范围（版心 / 纸面） */
  const box = (el: ICanvasEl) => {
    const g = geometryOfPage(model, el.page);
    return inFlow(el) ? { lo: g.margin.left, hi: g.margin.left + g.contentW } : { lo: 0, hi: g.w };
  };
  /** `top`：这一件是不是**顶层件**（表里那些子件不走这一支）—— 纵向收不收要看它，见下 */
  const fit = (el: ICanvasEl, lo: number, hi: number, top = false): ICanvasEl => {
    const geo = geometryOfPage(model, el.page);
    const w = Math.max(1, Math.min(Math.round(el.w), Math.round(hi - lo)));
    const x = Math.round(Math.max(lo, Math.min(el.x, hi - w)));
    let { y, h } = el;
    if (top && OVERLAY_KINDS.has(el.kind)) {
      // 🔴 **页面家具纵向也收进纸里**：装订栏在 A3 上是 1475 高（竖贯版心），换到 A5（794 高）
      //    之后半截在纸外 —— 而它**不参与纵排**，那句「开纵排再重排」对它不成立，没人会把它挪回来。
      //    家具是「跨整页」的东西 ⇒ 收不下时**压扁**是对的。
      y = Math.round(Math.max(0, Math.min(el.y, Math.max(0, geo.h - 1))));
      h = Math.max(1, Math.min(Math.round(el.h), Math.round(geo.h - y)));
    } else if (top && (y < 0 || y + h > geo.h)) {
      // 🔴 **换页面尺寸后，掉到纸外的内容件也要收进纸里**（用户口径 2026-10-14：「修改页面尺寸后
      //    要自动重新布局」）。从前这一半**只对页面家具**做，理由写的是「标了固定位置的内容件是
      //    用户自己摆的，动它才叫乱动」——那条对**页内**的件成立，这一支也只在**已经出界**时才进来；
      //    可对**掉到纸外**的件就不成立了：它不参与纵排 ⇒ 没有任何东西会把它挪回来，
      //    而 `.ice-paper` 是 `overflow:hidden` ⇒ 屏幕上**看不见也点不到**。
      //    代价（用户 2026-10-14 真栽过一次）：原图尺寸 1217 高换成 A4 1123 之后，y=1127 那个页脚
      //    整条挂在纸外 —— 画布上没了，**导出 Word 反倒还在**（导出那边把框夹进纸面），
      //    于是「看的见的」和「导出去的」对不上，而这正是本仓最忌讳的那类静默不一致。
      //    ⚠️ **只挪位置、不压扁**（与家具那一支不同）：内容件是有尺寸的东西，压扁等于改用户摆好的样子。
      y = Math.round(Math.max(0, Math.min(el.y, Math.max(0, geo.h - h))));
      if (h > geo.h) h = Math.round(geo.h);
    }
    return w === el.w && x === el.x && y === el.y && h === el.h ? el : { ...el, x, w, y, h };
  };

  /** **表格每一格**里的子件收进那一格的内宽（子件坐标**相对那一格**，横向范围就是 `0..内宽`）。
   *  🔴 **递归**：格里的表格先收自己，再按**它的新宽**收它里面的 —— 只摊一层的话，
   *  换到小纸之后**第二层里的件**还挂在格子外面（屏幕上不报，纸面裁一刀）。
   *  ⚠️ 范围按布局分：**自由**档各件保留自己的 `x`，收进 `0..格宽`；
   *  其余档子件本来就落在内边距里面，收进**内宽**。
   *  格宽 = 所跨那几列的宽之和（跨列的格子宽，能放的东西也多）。 */
  const fitTable = (t: ICanvasTableEl): ICanvasTableEl => {
    let changed = false;
    const grid = gridOf(t).map((row, r) => {
      // ⚠️ 逐行各取一次（见 `layAt` 那条）：收进去的范围要与**画出来的那一格**一样宽
      const cw = colWidthsOfRow(t, r);
      return row.map((cell, c) => {
        if (!cell) return null;
        const w = Math.max(1, cw.slice(c, c + csOf(cell)).reduce((a, b) => a + b, 0));
        // ⚠️ 横向用**左右各自那一条**（逐边内边距进来之后两边可以不一样）
        const pad = padSidesOf(t, cell);
        // ⚠️ 口径**只有一处**（`cellFreeOf`，`cell?.layout ?? table.layout ?? 'column' === 'stack'`）：
        //    这里从前自己写了一遍同样的表达式，与「格里的对齐」那几处漂开一格就是收进去的范围
        //    与实际排出来的不一样（屏幕上表现为「换纸之后有一件卡在格子边上」）。
        const free = cellFreeOf(t, cell);
        const lo = free ? 0 : pad.l;
        const hi = free ? w : Math.max(lo + 1, w - pad.r);
        const kids = cell.children.map((k) => {
          if (!inFlow(k)) return k;
          const n = fit(k, lo, hi);
          return n.kind === 'table' ? fitTable(n) : n;
        });
        if (!kids.some((k, i) => k !== cell.children[i])) return cell;
        changed = true;
        return { ...cell, children: kids };
      });
    });
    return changed ? { ...t, cols: colsOf(t), grid } : t;
  };

  let changed = false;
  const elements = model.elements.map((el) => {
    const { lo, hi } = box(el);
    let next = fit(el, lo, hi, true);
    if (next.kind === 'table') next = fitTable(next);
    if (next !== el) changed = true;
    return next;
  });
  return changed ? { ...model, elements } : model;
}

/** 有几件跑到**纸外面**去了（换小纸之后给用户报个数 —— 纵向那一半得靠纵排，他不一定开着）。
 *  出界判据只看纸面：`x+w > 纸宽` 或 `y+h > 纸高`（版心是「该落在哪儿」，纸面是「还在不在纸上」）。 */
export function countOutsidePaper(model: ICanvasDocModel): number {
  // 每一件按**它自己那一页**的纸面判（各页的纸可以不同）
  return model.elements.filter((e) => {
    const geo = geometryOfPage(model, e.page);
    return e.x < 0 || e.y < 0 || e.x + e.w > geo.w || e.y + e.h > geo.h;
  }).length;
}

/* -------------------- 新件落在哪儿：「追加到末尾」（组件库点一下） -------------------- */

/** **点一下组件库，新件落在哪。**（用户口径 2026-10-12：「组件库中点击组件要追加到画布最后边」，
 *  同一天又写了一遍「组件库中点击组件直接追踪到末尾」——两句话是同一件事。）
 *
 *  口径只有一句：**跟在「这一页阅读次序最后那一件」的后面**（同一栏的正下方，隔一个段间距）。
 *  · **空页** ⇒ 版心左上角（不是正中：往下续才像「追加」，插在正中像「塞一条进来」）；
 *  · **这一页放不下** ⇒ 往后一页接着找，找到的那一页同样落在**它的末尾** ——
 *    不是页顶（落页顶会压住那一页已经有的东西，而那正是最容易被当成「加错页了」的读数）；
 *  · **一路到最后一页都放不下** ⇒ 照旧落在最后一页的末尾（超出版心那道虚线），
 *    **不自动加页**：加页是用户的事（面板上有那颗按钮），替他把纸变多是另一种越权。
 *    这一档会把 `y` 夹在**纸面之内**：`.ice-paper` 是 `overflow:hidden`，落到纸外的件
 *    **看不见也点不到**，屏幕上就是「点了没反应」——那比「压在最后一件上」还糟。
 *
 *  🔴 **`x` 不是一律版心左缘**：分栏页的阅读次序是「先竖后横」，一律给左缘的话这一件会被排进
 *  **第 1 栏**、插到整份卷子的中段去（次序由 {@link flowSequence} 那套推）。所以 `x` 取**末尾
 *  那一件所在那一栏**的左缘 —— 单栏页上这句算式给的正是版心左缘，一个分支都不用多。
 *  （**先横后竖**那一档反过来：下一「行带」从最左那一栏起，与那一套次序同源。）
 *
 *  🔴 **间距取这一页的 `gap`**（`setupOfPage(p).gap ?? DEFAULT_FLOW_GAP`）：与排版那一趟
 *  **同一个数** ⇒ 开着纵排的页面上「追加完再排一趟，一个字节都不动」（幂等）。自己另取一个数的话，
 *  用户每点一次组件都会看到它自己往上跳一小格。
 *
 *  🔴 **哪些件算「末尾」**：走 {@link inFlow} 那一套 —— 页码/水印/装订线/线条（以及 `pinned` 过的）
 *  **不参与**。不然页脚那条水印就会把新件顶到下一页去。
 *
 *  ⚠️ **版心那三个数从 `contentGeometryOf` 取**（让过页眉页脚的那一份）：按**名义**版心算的话，
 *  页脚写了几行，新件就落进页脚里。
 *  ⚠️ `w`/`h` 一并返回：**落在哪一页**与**尺寸按哪一页的版心算**是同一次判断的两半 ——
 *  拆成两处各算一次的话，屏幕上就会出现「A5 那一页上落进来一件按 A4 量的框」。 */
export function appendSpotFor(
  model: ICanvasDocModel,
  kind: ICanvasEl['kind'],
  page: number,
  /** 只有 `shape` 用得上：形状一档一个缺省尺寸（见 `insertSizeFor`）。 */
  variant?: ICanvasShapeVariant,
): { page: number; x: number; y: number; w: number; h: number } {
  const last = Math.max(0, model.pages - 1);
  const from = Math.max(0, Math.min(last, Math.round(page) || 0));
  for (let p = from; p <= last; p++) {
    const geo = contentGeometryOf(model, p);
    const size = insertSizeFor(kind, geo, variant);
    const at = tailSpotOn(model, p, geo);
    if (at.y + size.h <= geo.margin.top + geo.contentH) return { page: p, ...at, ...size };
  }
  // 一路都放不下：落最后一页的末尾，但**夹进纸面**（见文件头第三条）。夹的时候不越过版心顶 ——
  // 纸比件还矮时（`geo.h - size.h - 4 < margin.top`）只剩这一条退路。
  const geo = contentGeometryOf(model, last);
  const size = insertSizeFor(kind, geo, variant);
  const at = tailSpotOn(model, last, geo);
  return { page: last, x: at.x, y: Math.max(geo.margin.top, Math.min(at.y, geo.h - size.h - 4)), ...size };
}

/** 「这一页的末尾」那一点 —— `appendSpotFor` 的一半，单拎出来只为让上面那个循环读起来是一句话。 */
function tailSpotOn(model: ICanvasDocModel, page: number, geo: ICanvasPageGeometry): { x: number; y: number } {
  const st = setupOfPage(model, page);
  // 分栏只在**开着纵排**时才算数（与 `contentGeometryOf` 同一个判据）：没开纵排的页面是绝对定位，
  // 那些 `x` 是用户自己画上去的，没有「第几栏」这回事
  const cols = st.flow ? columnsOf(st, page) : null;
  const gap = Math.max(0, Number(st.gap ?? DEFAULT_FLOW_GAP) || 0);
  const els = model.elements.filter((e) => e.page === page && inFlow(e));
  // 空页（或这一页只有水印/页码那种不参与的件）⇒ 版心左上角
  if (!els.length) return { x: Math.round(cols ? cols.left : geo.margin.left), y: geo.margin.top };
  const tail = flowSequence(els, cols)[els.length - 1];
  const x = !cols
    ? geo.margin.left
    : cols.flow === 'horizontal'
      ? cols.left
      : cols.left + colIndexOf(tail.x, cols) * (cols.colW + cols.gap);
  return { x: Math.round(x), y: Math.round(tail.y + tail.h + gap) };
}
