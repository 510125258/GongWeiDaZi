/** **一键整理**（用户口径 2026-10-17：「ick 能否添加一键整理功能，如果是文本全部自动两端对齐；
 *  表格同理，图片一行一个；顺序从上到下、从左到右」）。
 *
 *  🔴 **它不是一条新的排版规则，而是把用户本来在右栏一件一件点的手工操作批量执行一遍**：
 *
 *  · **文字** → 宽 **「两端撑满」**（`autoW: 'span'`）＋ 高 **「适应内容」**（`autoH: 'content'`），
 *    就是右栏「尺寸」卡里那一宽一高两颗现成按钮（用户口径 2026-10-17 追加：「文本高度要自适应内容」）。
 *    语义一个字都不用新造：`i-canvas-flow.ts` 的 `availSpanOf` 本来就是「两头各自长，碰到
 *    同行的件就停，没有件才长到版心/栏的那一缘」；高由量字那一层按内容给（`.blk` 不再裁字）。
 *    ⚠️ 它**不是** `text-align: justify`：文字自己的左/中/右对齐一位都不动（用户 2026-10-17
 *    追问后明确的：「一键整理只是把人工操作改成了自动操作」，而右栏今天没有「两端对齐」那一档）。
 *  · **表格** → 宽 **「两端撑满」**、高 **「适应内容」**（`layoutTable` 对 `autoH:'content'`
 *    的表格是「可长可缩」—— 留着手工高的话它一直占着 OCR 那个大框）。
 *  · **图片** → 只把 `x` 挪到它**所在栏的左缘**（等于手工把图拖到版心左边）。所有图片的起点
 *    因此相同 ⇒ 横向必然重叠 ⇒ 排版器 `sameRow`（「横向不叠才算并排」）判不出并排
 *    ⇒ **自然一行一个**，而 `w`/`h`/`autoW`/比例一个像素都不动。
 *  · **顺序** → 什么都不用做：`reflow` 的 `flowSequence` 本来就是「页 → 上到下（`y`）→
 *    左到右（`x`）」，用户口径那条规则就是它的既有行为。
 *
 *  ## 它**不碰**什么
 *
 *  · **不碰渲染 / 导出**：`autoW: 'span'` 与 `x` 都是盘上已有的字段，导出之前 `reflow` 已经把
 *    它们落成真实的 `x`/`w` —— `i-canvas-html.ts`、`canvas_docx.py` 一个字节都不用改。
 *  · **不碰模型版本**：没有新字段，老 `.ick` 不点「整理」就逐字节不变。
 *  · **不重排 `elements` 数组**：阅读序由排版器给；动数组只会顺带改掉没写 `z` 的件的叠放次序。
 *  · **不动 `pinned`（固定位置）的件**：那是用户有意钉住的（装订栏、印章…）。
 *  · **不动格子内部的图片**：格子里的坐标是**相对那一格**的，格子内部本来就逐件成行，
 *    把 `x` 归到页面左缘反而是错的。
 *
 *  ## 结构性共享
 *
 *  哪一层没变就返回原对象；整份没有一处要改时返回**同一个 `model`** —— 上层（`useICanvasDoc`）
 *  据此决定「不进撤销栈、不写盘、不重拉预览」，与 `reflow` 的「没变就返回同一对象」同一条纪律。
 */

import { geometryOfPage, setupOfPage } from './i-canvas-doc';
import { colIndexOf } from './i-canvas-flow';
import { columnsOf } from './i-canvas-geometry';
import type { ICanvasDocModel, ICanvasEl, ICanvasTableEl } from './i-canvas-model';

/** 这一件**所在那一栏（不分栏 = 版心）的左缘**，页面坐标（px）。
 *
 *  ⚠️ 分栏页上**按它原来的 `x` 判栏**（`colIndexOf`），不是一律归到版心左边：把第 2 栏的图
 *  拖到第 1 栏去会打乱用户的栏内次序，而「一行一个」在栏内同样成立。 */
function leftEdgeOf(model: ICanvasDocModel, el: ICanvasEl): number {
  const cols = columnsOf(setupOfPage(model, el.page), el.page);
  if (cols) {
    const c = colIndexOf(el.x, cols);
    return Math.round(cols.left + c * (cols.colW + cols.gap));
  }
  return Math.round(geometryOfPage(model, el.page).margin.left);
}

/** 整理一件。`top` = 是不是**页面级的顶层件**（表格格子里那些是 `false`）。
 *
 *  🔴 递归**进表格格子**：表格能嵌套，格里的文字也是「全部文字」的一部分。
 *  格里的文字同样只设 `autoW: 'span'`（格子内部量的是格内容宽，不是版心 —— 引擎自己知道）。 */
function tidyEl(model: ICanvasDocModel, el: ICanvasEl, top: boolean): ICanvasEl {
  // 钉住的件：几何一位都不动。它的「固定位置」本来就是用户手摆的结果，
  // 「一键整理」没有理由把它们挪走或拉宽。
  if (el.pinned) return el;

  if (el.kind === 'text') {
    // **宽 → 两端撑满**、**高 → 适应内容**（用户口径 2026-10-17 补的：「文本高度要自适应内容」）——
    // 右栏「尺寸」卡里那一宽一高两颗钮，批量按一遍。两档都是现成的，不新造任何语义。
    // ⚠️ **竖排文字不碰高那一轴**：量字那一层只认横排（容量是框高，轴对调了），
    //    给它「适应内容」会量出一个错的数 —— 面板上那一颗本来就是灰的。
    const autoH = el.verticalText ? el.autoH : 'content';
    return el.autoW === 'span' && el.autoH === autoH
      ? el
      : { ...el, autoW: 'span', autoH };
  }

  if (el.kind === 'table') {
    // **表格也一样：宽撑满、高适应内容**（用户口径 2026-10-17：「有部分文本和表格还没有自适应高度」）——
    // `layoutTable` 对 `autoH === 'content'` 的表格是「可长可缩」（`need`＝格内容撑出来的高），
    // 留着手工高的话表格会一直占着 OCR 那个框那么大，格里的字却只有几行。
    let next: ICanvasTableEl = el.autoW === 'span' && el.autoH === 'content' ? el : { ...el, autoW: 'span', autoH: 'content' };
    let gridChanged = false;
    const grid = el.grid.map((row) =>
      row.map((cell) => {
        if (!cell) return cell;
        let cellChanged = false;
        const children = cell.children.map((kid) => {
          const after = tidyEl(model, kid, false);
          if (after !== kid) cellChanged = true;
          return after;
        });
        if (!cellChanged) return cell;
        gridChanged = true;
        return { ...cell, children };
      }),
    );
    if (gridChanged) next = { ...next, grid };
    return next;
  }

  if (el.kind === 'image' && top) {
    const x = leftEdgeOf(model, el);
    return x === el.x ? el : { ...el, x };
  }

  return el;
}

/** **一键整理**：见文件头。没有一处要改时返回**同一个 `model`**（上层据此什么都不做）。 */
export function tidyCanvas(model: ICanvasDocModel): ICanvasDocModel {
  let changed = false;
  const elements = model.elements.map((el) => {
    const next = tidyEl(model, el, true);
    if (next !== el) changed = true;
    return next;
  });
  return changed ? { ...model, elements } : model;
}
