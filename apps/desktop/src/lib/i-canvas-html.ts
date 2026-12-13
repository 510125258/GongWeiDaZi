/** 画布模型 **⇄ HTML**。
 *
 *  ## 为什么两边都要
 *
 *  `.ick` 的契约是「**一份自包含 HTML 就是全部**」（`ICANVAS-OCR-PLAN.md` §3 契约 3）——
 *  预览、分享页、版本快照、导出读的都是那份 HTML，它们**不认识模型**。而编辑态要的是
 *  结构化的元素（能选中、能拖、能改属性），解析 HTML 反推太脆。
 *  所以模型以一段 **JSON 岛**附在 HTML 里：**两个读者各取所需**。
 *
 *  ## 三件事
 *
 *  1. `modelDocHtml` —— 模型 → 可落盘的完整 HTML（正向，走的就是今天那条路）
 *  2. `readModel` —— HTML → 模型（**只读岛**）
 *
 *  ⚠️ **不做「从老文件反推」**（用户口径 2026-10-07：「无需考虑老试卷，到时候人工去删除」）：
 *  今天已经转出来的那些 `.ick`（纯 HTML、没有岛）**不进编辑器** —— `readModel` 返回 `null`，
 *  界面据此提示「这份文件没有可编辑的模型，请重新转换一次」。为一批**注定要被删掉**的文件
 *  写启发式反推，是拿「可能改坏用户版面」换「省一次转换」——不值。
 *
 *  ⚠️ **正向渲染复用识别那条链**（`renderText` / `mathHtml`）：
 *  另写一套的话，「识别出来的公式」与「手插的公式」会一个能排一个排不出来。
 */

import { canvasDocHtml, mathHtml, type CanvasPage } from './ocr-html';
// 文字元素的**行内富文本**：与页眉页脚共用同一份管线（白名单重建 + `$..$` 排公式）
import { drawsNothing, richHtml, richParas } from './i-canvas-rich';
import { paraFlowOf, paragraphIndentOf, textSizeOf, type ICanvasBubblesEl, type ICanvasDocModel, type ICanvasEl, type ICanvasGridEl, type ICanvasShapeEl, type ICanvasTableEl, type ICanvasTextEl } from './i-canvas-model';
import { charEm } from './i-canvas-text-flow';
import { shapeArrowsOf, shapeArrowSizeOf, shapeDefOf, shapeLineStyleOf, shapeSvgBody } from './i-canvas-shape';
// 表格的几何**只有那一份**（列宽/行高/每格的位置都从这儿来 —— 渲染绝不自己再算一遍）
import { cellAlignOf, cellEdgesOf, diagOf, flatCellKidsOf, hasCellPaint, tableBoxes, type ICanvasLine } from './i-canvas-table';
// 能转的那几件（`ROTATABLE_KINDS`）共用的读角 —— 表格第一百零八轮已经退回不转了
import { elAngleOf } from './i-canvas-rotate';
import type { ICanvasCell } from './i-canvas-model';
import { migrateCanvasModel, setupOfPage } from './i-canvas-doc';
import { pageGeometryOf } from './i-canvas-geometry';
import { hfBoxesHtml, hfFontCss, hfPageBoxes, pageBgHtml } from './i-canvas-hf';

/** 换行符（写在变量里：字面量里的反斜杠在这个仓里反复出过事） */
const NL = String.fromCharCode(10);

/** JSON 岛的 id。反推与正推都认这一个字符串。 */
export const MODEL_ISLAND_ID = 'gongweidazi-canvas-model';

/** 元素容器的类名前缀。**反推靠它认自家产出的东西**。 */
const EL_CLASS = 'cel';

/* ------------------------------ 正向：模型 → HTML ------------------------------ */

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 渲染一件元素时**当页**的上下文。目前只有页码要用它 ——
 *  页号与总页数**不进模型**（存了就页一动全错），由渲染那一刻填。 */
export interface ICanvasRenderCtx {
  /** 从 0 起（与 `el.page` 同一套），文案里要 +1 */
  page: number;
  pages: number;
  /** **正在就地改字**的那一件的 id（没有就传空）—— 它自己那一份**不画字**。
   *  编辑层是浮在同一格上的另一份 DOM，两处都画就是**双影**（真机实测：打一个字母，
   *  底下那份旧字仍在原地）。⚠️ 只隐藏「字」：框与命中区照旧在原地（见 `case 'text'`）。
   *  ⚠️ 格子里的件走的是**同一个 ctx**（见 `tableLayoutHtml`），所以格里的件也压得住。 */
  hideTextOf?: string;
  /** 🔴 **这一面是不是编辑器**（2026-10-16）。只有**占位件**读它 —— 那种件在产物里一个字节都不吐
   *  （与报表那边的 `spacer` 同一条口径），可**编辑器里必须看得见**，否则「占位」就成了「凭空少了一块」
   *  （用户口径：「占位在画布中要和 irt 类似的样式，不然看不见了」）。
   *  ⚠️ 预览态**不传**（那是产物那一面 ✓）；导出那几面也不传 ✓。 */
  editing?: boolean;
}

/** 页码那段文字（三个出口共用这一条口径：DOCX 走域、PPTX 走逐页文本、这里走渲染期）。 */
export function pageNumText(fmt: string, page: number, pages: number): string {
  const n = page + 1;
  if (fmt === 'n') return String(n);
  if (fmt === 'dash') return `- ${n} -`;
  return `第 ${n} 页 / 共 ${pages} 页`;
}

/** 格线那一件（`grid`）：**整片线都是内联的渐变与细条**，一个元素一段 HTML，不靠外部样式表。
 *
 * 为什么不是「一格一个 div」：一道 10×8 的田字格是 80 个格子，逐格画要几百个节点、
 * 落盘的文件也白白胖一圈。等距重复的线正好是 `repeating-linear-gradient` 的本职 ——
 * 两组正交的渐变就铺满整片实线格；米字格的斜线再各叠一层 45°/135° 的
 * （周期取 `cell/√2`，出来的正好是**过格角的对角线**）；只有**虚线的中线**（田字格那一横一竖）
 * 没法规化，而它们是贯穿整片的连续线，用几根 0 宽的虚线细条摆出来最省。
 *
 * ⚠️ 方形那四种**恒取正方形**（格子不方就不叫方格了）：边长 = `min(w/cols, h/rows)`，
 * 整片从**左上角**铺开，框比它大时右/下留白 —— **不居中**，居中会让它在纵排里对不齐上一行的字。 */
function gridHtml(el: ICanvasGridEl): string {
  const color = el.color ?? '#333333';
  const wgt = Math.max(1, Math.round(el.weight ?? 1));
  const cols = Math.max(1, Math.round(el.cols || 1));
  const rows = Math.max(1, Math.round(el.rows || 1));
  // 「一线一格」的两种（四线三格每格 4 条线 3 个空；横线一条一格）：只画横线
  if (el.variant === 'fourline' || el.variant === 'ruled') {
    const n = el.variant === 'fourline' ? rows * 3 : rows;
    const step = Math.max(2, Math.round(el.h / n));
    return `<div style="position:relative;width:100%;height:100%;overflow:hidden;background-image:repeating-linear-gradient(180deg, ${color} 0 ${wgt}px, transparent ${wgt}px ${step}px)"></div>`;
  }
  const cell = Math.max(4, Math.floor(Math.min(el.w / cols, el.h / rows)));
  const gw = cell * cols;
  const gh = cell * rows;
  const layers = [
    `repeating-linear-gradient(90deg, ${color} 0 ${wgt}px, transparent ${wgt}px ${cell}px)`,
    `repeating-linear-gradient(180deg, ${color} 0 ${wgt}px, transparent ${wgt}px ${cell}px)`,
  ];
  if (el.variant === 'mi') {
    // 米字：过格角的两族对角线（周期取 cell/√2 —— 间距对了才落回格角上）
    const per = (cell / Math.SQRT2).toFixed(2);
    layers.push(`repeating-linear-gradient(45deg, ${color} 0 ${wgt}px, transparent ${wgt}px ${per}px)`);
    layers.push(`repeating-linear-gradient(135deg, ${color} 0 ${wgt}px, transparent ${wgt}px ${per}px)`);
  }
  const guides: string[] = [];
  if (el.variant === 'tian' || el.variant === 'mi') {
    // 田字格那一横一竖的虚线中线：每格一根，贯穿整片
    for (let k = 0; k < cols; k++)
      guides.push(
        `<i style="position:absolute;left:${k * cell + cell / 2}px;top:0;width:0;height:${gh}px;border-left:${wgt}px dashed ${color}"></i>`,
      );
    for (let k = 0; k < rows; k++)
      guides.push(
        `<i style="position:absolute;left:0;top:${k * cell + cell / 2}px;width:${gw}px;height:0;border-top:${wgt}px dashed ${color}"></i>`,
      );
  }
  if (el.variant === 'axis') {
    // 坐标格：中间那一横一竖加重（轴），于是「一片格子」变成「一个坐标系」
    const ax = Math.max(2, wgt + 1);
    guides.push(`<i style="position:absolute;left:0;top:${gh / 2}px;width:${gw}px;height:0;border-top:${ax}px solid ${color}"></i>`);
    guides.push(`<i style="position:absolute;left:${gw / 2}px;top:0;width:0;height:${gh}px;border-left:${ax}px solid ${color}"></i>`);
  }
  return (
    `<div style="position:relative;width:100%;height:100%;overflow:hidden">` +
    `<div style="position:relative;width:${gw}px;height:${gh}px;border:${wgt}px solid ${color};box-sizing:border-box;background-image:${layers.join(',')}">` +
    `${guides.join('')}</div></div>`
  );
}

/** 涂卡区那一件（`bubbles`）：题号 + 每题的若干涂点，按「每列几题」折列。
 *  涂点的边长由**框**与题数推（拖框就是整体缩放）；字母/数字印在涂点里 —— 机读卡就是这样的。 */
function bubblesHtml(el: ICanvasBubblesEl): string {
  const isDigits = el.variant === 'digits';
  const from = Math.max(0, Math.round(el.from ?? 1));
  const to = Math.max(from, Math.round(el.to ?? (isDigits ? 9 : 20)));
  const count = isDigits ? 10 : Math.max(2, Math.round(el.count ?? 4));
  const perColumn = Math.max(1, Math.round(el.perColumn ?? 5));
  const shape = el.shape ?? 'box';
  const showNo = !isDigits && el.showNumbers !== false;
  const n = to - from + 1;
  /* 折列：**两个变体的排法不一样**（这就是它们各自的本职）
   *  · `letters`：`perColumn` 题一列 ⇒ 列数向上取整；
   *  · `digits`：**一位一列**，列里竖排 0-9 十个涂点，列顶标「第 N 位」——
   *    考号涂卡就是这个样子（与两个导出出口**同一套排法**，各写各的就排不到一块儿去）。 */
  const columns = isDigits ? n : Math.max(1, Math.ceil(n / perColumn));
  const perColRows = isDigits ? 11 : Math.min(perColumn, Math.max(1, n));
  const colW = el.w / columns;
  const rowH = el.h / perColRows;
  const gap = Math.max(2, Math.min(6, Math.round(rowH * 0.16)));
  const noW = showNo ? Math.max(14, Math.round(rowH * 1.1)) : 0;
  const bs = Math.max(
    6,
    Math.floor(Math.min((colW - noW - gap * (count + 1)) / count, (rowH - gap) / (isDigits ? 1.15 : 1))),
  );
  const radius = shape === 'circle' ? 'border-radius:50%;' : 'border-radius:2px;';
  const dot = (label: string) =>
    `<span style="display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:${bs}px;height:${bs}px;border:1px solid #333;${radius}font-size:${Math.max(7, Math.round(bs * 0.62))}px;line-height:1;color:#333">${esc(label)}</span>`;
  const LETTERS = 'ABCDEFGH';
  const cols: string[] = [];
  for (let c = 0; c < columns; c++) {
    const rowsHtml: string[] = [];
    if (isDigits) {
      // 列顶那位号（行高与下面十行一致，涂点才对得齐）
      rowsHtml.push(
        `<div style="display:flex;align-items:center;justify-content:center;height:${rowH}px;font-size:${Math.max(8, Math.round(rowH * 0.4))}px;color:#333">第${from + c}位</div>`,
      );
      for (let k = 0; k < 10; k++) {
        rowsHtml.push(
          `<div style="display:flex;align-items:center;justify-content:center;height:${rowH}px">${dot(String(k))}</div>`,
        );
      }
      cols.push(`<div style="display:flex;flex-direction:column;flex:1 1 0;min-width:0">${rowsHtml.join('')}</div>`);
      continue;
    }
    for (let r = 0; r < perColumn; r++) {
      const i = c * perColumn + r;
      if (i >= n) break;
      const head = showNo
        ? `<span style="flex:0 0 ${noW}px;font-size:${Math.max(9, Math.round(rowH * 0.5))}px;color:#333">${from + i}.</span>`
        : '';
      const dots = Array.from({ length: count }, (_, k) => dot(LETTERS[k] ?? '?')).join('');
      rowsHtml.push(
        `<div style="display:flex;align-items:center;gap:${gap}px;height:${rowH}px">${head}${dots}</div>`,
      );
    }
    cols.push(`<div style="display:flex;flex-direction:column;flex:1 1 0;min-width:0">${rowsHtml.join('')}</div>`);
  }
  return `<div style="position:relative;width:100%;height:100%;display:flex;gap:${gap * 2}px;overflow:hidden">${cols.join('')}</div>`;
}

/** 表格＝**布局网格**（用户口径 2026-10-10：「把表格改成布局，只显示虚线不需要实际线框，
 *  导出的元素使用绝对定位」）。
 *
 *  ## 网格在渲染里**不存在**
 *
 *  这里从前吐一个 `<table>` 骨架 + 一串 `<i>` 格线；现在**一件都不吐** —— 格里的件各自
 *  **绝对定位**到「表的原点 + 这一格的内容区原点 + 这一格的垂直对齐富余 + 件自己的坐标」上
 *  （`flatCellKidsOf` 那一份算术，`i-canvas-doc.ts` 把件拿出格子时也问它）。于是 HTML / PDF / PNG / 分享 / 预览
 *  与画布所见**逐点一致**：屏幕上摆哪儿，导出件里就在哪儿。
 *
 *  🔴 **不许再把 `<table>` 请回来**：骨架会把「绝对定位」变回「跟着表格布局走」——
 *  一格内边距、一条边框就能让整格的件整体错开（排版器给它们的坐标是从**内容区**起算的，
 *  而 `<td>` 的 padding/border 会把那个原点挪走）；何况网格本来就只是**排版用的骨架**，
 *  不是画出来的东西。
 *  ⚠️ 垂直对齐那几个像素**只在渲染这一刻加**（`cellContentOffset`）：写进模型会让行高
 *  每排一次长一截 —— 见那边的注释。
 *  ⚠️ **这一件自己那个绝对定位框留着**（见 `elementHtml` 的 `case 'table'`）：它是可选中、
 *  可拖、可命中的那一件，也是裁剪边界。摊平摊掉的是**格子**，不是这一件。
 *
 *  ## 网格只是**编辑态的尺子**
 *
 *  编辑档里每一格一个**虚线框**（`ICanvasEditor` 的 `.ice-grid` 覆盖层，与版心线/栏线同一套）；
 *  预览与任何导出里**一格都没有** —— 它是尺子，不是排版。
 *  🔴 所以虚线**绝不能画在这里**：这一处出口同时喂着画布、预览、分享与四个导出。
 *
 *  ## 2026-10-11：框线回来了，但它仍然是**画出来的**
 *
 *  用户：「增强组件中的表格，做到类似word的功能」—— 框线 / 底纹 / 斜线表头回来了。
 *  实现是**格子那一层绝对定位的 `<div>`**（{@link tablePaintHtml}），**不是** `<table>` 骨架 ——
 *  骨架那条路上面那段 🔴 说得够清楚了（`<td>` 的 padding/border 会把格内件的原点挪走）。
 *  画线只碰「画出来什么样」，与排版彻底解耦 ⇒ 画布/预览/分享/HTML/PDF/PNG 六面一次全对。
 *  🔴 **一条线都没设的表一个字节都不吐**（{@link hasCellPaint}）—— 存量 `.ick` 逐字节不变。
 *
 *  ## 三条出口各自怎么摊
 *
 *  · HTML / PDF / PNG / 分享 / 预览 —— 这一处；
 *  · DOCX —— `i-canvas-docx.ts` 出**真 `<w:tbl>`**（`w:tblBorders` / `w:tcBorders` 那一套）；
 *  · XLSX —— `i-canvas-xlsx.ts` **照旧吃模型的 `grid`**（Excel 本身就是一张网格、没有绝对
 *    定位，拆了反而摆不出行列）。**与这里不一样是有意的**，别当成漏做。
 */

/** 一个颜色值 → 能安全塞进 `style="…"` 的 CSS 值。
 *
 *  🔴 **白名单而不是转义**：`.ick` 是**一份自包含 HTML**，样式里的值会被浏览器当成 CSS 解析
 *  —— 让模型里的任意字符串进到这儿等于开了一个注入面（`red;background:url(...)` 那种）。
 *  只放行 `#rgb` / `#rrggbb`（面板色板给的就是这两种）；别的**当没填**。 */
function cssPaint(v: string | undefined): string {
  const s = String(v ?? '').trim();
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(s) ? s : '';
}

/** 一条归一化的线 → CSS `border-*` 的值。 */
function cssLine(l: ICanvasLine): string {
  return `${l.weight}px ${l.style} ${l.color}`;
}

/** **斜线表头**那一笔（一个 `<i>` + 一条 `linear-gradient`，不用 SVG、不加额外结构）。
 *
 *  角度那一处算术：斜线要**正好压在对角上**，就得让渐变的**等高线**沿着对角线走 ——
 *  等高线垂直于渐变方向，所以渐变方向取对角线的垂线。屏幕坐标（y 向下）里方向 `(dx, dy)`
 *  对应的 CSS 角度是 `atan2(dx, -dy)`：
 *    · 左上→右下（方向 `(w, h)`）⇒ 垂线 `(h, -w)` ⇒ `atan2(h, w)`；
 *    · 右上→左下（方向 `(-w, h)`）⇒ 垂线 `(h, w)` ⇒ `atan2(h, -w)`。
 *  ⚠️ **`to bottom right` 那种关键字不能用**：它指向的是「角」，渐变线垂直于**另一条**对角线，
 *  画出来是一条横穿中线的斜带，不是对角线（方格里看着还挺像，长方格里一眼就歪）。
 *  ⚠️ 50% 那一条**正好过盒子的中心** ⇒ 硬停在 50% 就是那条对角线本身。 */
function diagHtml(cell: ICanvasCell, edge: ICanvasLine | undefined, w: number, h: number): string {
  const d = diagOf(cell);
  if (!d) return '';
  // 颜色跟着**这一格生效的那条线**走（表级没设过就落缺省墨色）—— 斜线不该自己发明一个颜色
  const color = cssPaint(edge?.color) || '#333333';
  /** 渐变**方向** `(dx, dy)`（屏幕坐标 y 向下）⇒ CSS 角度。
   *  ⚠️ 传进来的必须是**对角线的垂线**（等高线才沿着对角线）；传对角线自己会得到一条
   *  斜穿中线的带子 —— 方格里看着还挺像、长方格里一眼就歪。
   *  ⚠️ 停靠点是对称的 ⇒ 角度差 180° 渲染**逐像素相同**，垂线取哪个转向都行。 */
  const angleOf = (dx: number, dy: number) => ((Math.atan2(dx, -dy) * 180) / Math.PI).toFixed(2);
  const stop = `transparent calc(50% - 0.5px),${color} calc(50% - 0.5px),${color} calc(50% + 0.5px),transparent calc(50% + 0.5px)`;
  const one = (a: string) => `linear-gradient(${a}deg,${stop})`;
  // 左上→右下（对角线 `(w, h)`）的垂线是 `(h, -w)`；右上→左下（对角线 `(w, -h)`）的垂线是 `(h, w)`
  const tlbr = angleOf(h, -w);
  const trbl = angleOf(h, w);
  const angles = d === 'tlbr' ? [tlbr] : d === 'trbl' ? [trbl] : [tlbr, trbl];
  return `<i style="position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;background-image:${angles
    .map(one)
    .join(',')}"></i>`;
}

/** 网格里那些件 → 一串绝对定位的 HTML。**摊平只有这一份算术**（{@link flatCellKidsOf}）。
 *
 *  **排序＝按 `z`**（`z` 小的在下）—— 与页面上那一句**同一句**。从前这里是「格子之间按行序、
 *  格里再按 z」：网格在渲染里没有了，就不该再留「格」这一层分组。
 *  ⚠️ 偏移为 **0** 时**原样传**（不 clone 一件）：没设垂直对齐、也没挪过的那条路上一个字节都不多
 *  —— 那一族的逐字节比对单测就压在这上面。 */
function tableLayoutHtml(el: ICanvasTableEl, ctx: ICanvasRenderCtx): string {
  return byZ(
    flatCellKidsOf(el).map((p) => {
      // 🔴 **格子那一份「水平对齐」压过子件自己那一份**（2026-10-11 起它 = **格里的字靠哪边**）：
      //    与导出的 Word 同一句判据 —— `cellJcOf(cell.align) ?? cellJcOf(text.align)`（`i-canvas-docx.ts`）。
      //    这里给它一份**改了 `align` 的副本**去画：模型里的那个字段**一个字节都不动**
      //    （写回去就是把用户的字对齐偷偷改掉 —— 与「撑满把子件的宽写满」那口锅同一种）。
      //    ⚠️ 只认文字件：`align` 在别的型上不是「字怎么排」（公式是 `display`、表格是列）。
      //    ⚠️ 这一格没设过 ⇒ 一个 style 都不加（存量 `.ick` 逐字节不变）。
      const j = p.el.kind === 'text' ? cellAlignOf(el, p.cell) : undefined;
      const kid = j ? ({ ...p.el, align: j } as ICanvasEl) : p.el;
      return p.x || p.y ? ({ ...kid, x: p.x, y: p.y } as ICanvasEl) : kid;
    }),
  )
    .map((k) => elementHtml(k, ctx))
    .filter(Boolean)
    .join('');
}

/** **格子那一层**：底纹（`background-color`）+ 四条边（`border-*`）+ 斜线表头。
 *
 *  🔴 **一条线都没设 ⇒ 返回空串**（{@link hasCellPaint}）：存量 `.ick` 逐字节不变 ——
 *  `i-canvas-html.spec.ts` 里那道手写老 HTML 的闸指着它。
 *
 *  四条边**不是每格都画满**：共用的那条边只由**靠上/靠左**的那一格画，最右列 / 最下一行
 *  才补自己的 `right` / `bottom`（见 `cellEdgesOf` 的注释 —— 各画各的会变成粗细不一的双线）。
 *
 *  ⚠️ `box-sizing:border-box` **必须显式写**（仓里没有全局的 `*{box-sizing}`）：不写的话
 *  `width` 是**内容宽**，边框加在外面 ⇒ 每一格都比它该在的地方大一圈，整张表越往右下越歪。
 *  ⚠️ 这一层排在格里的件**前面**（DOM 顺序 = 绘制顺序）：框线/底纹在下、内容在上，与 Word 同序。
 *  ⚠️ 不挂 `data-el-id`：它是**装饰**不是元素 —— 挂上会把命中测试与反推都带偏。 */
function tablePaintHtml(el: ICanvasTableEl): string {
  if (!hasCellPaint(el)) return '';
  const out: string[] = [];
  for (const row of tableBoxes(el)) {
    for (const box of row) {
      const e = cellEdgesOf(el, box);
      const fill = cssPaint(box.cell.fill);
      const borders =
        (e.top ? `border-top:${cssLine(e.top)};` : '') +
        (e.right ? `border-right:${cssLine(e.right)};` : '') +
        (e.bottom ? `border-bottom:${cssLine(e.bottom)};` : '') +
        (e.left ? `border-left:${cssLine(e.left)};` : '');
      const diag = diagHtml(box.cell, e.top ?? e.left, box.w, box.h);
      // 这一格三样都没有（邻居会来画那两条共用的边）⇒ 连一个 div 都不吐
      if (!fill && !borders && !diag) continue;
      out.push(
        `<div style="position:absolute;box-sizing:border-box;left:${Math.round(box.x)}px;top:${Math.round(box.y)}px;width:${Math.round(box.w)}px;height:${Math.round(box.h)}px;${fill ? `background-color:${fill};` : ''}${borders}">${diag}</div>`,
      );
    }
  }
  return out.join('');
}

/** 一个元素 → 一段 HTML。**空串 = 这个元素画不出东西**（空文字、没图的图片）。
 *  `ctx` 只有页码用得到（见 `ICanvasRenderCtx`）；不传时按第 1 页 / 共 1 页画。 */
/** 按**层级**排（`z` 小的在下）。同层保持插入顺序 —— `Array.sort` 是稳定的（ES2019），
 *  所以「没动过层级」的元素仍然按老规矩叠（晚加的在上）。 */
export function byZ(els: ICanvasEl[]): ICanvasEl[] {
  return [...els].sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
}

/** **真正落进 CSS 的那个 `z-index`**（返回 `undefined` ＝ 这一件**一个字节都不写**）。
 *
 *  🔴 用户口径 2026-10-12（第八十六轮「组件层级：下移或置底后组件会消失」）：
 *  **负的 `z` 不许写进 CSS**。画布上装件的那一层 `.ice-body`、导出件里的 `.page` 都**不是**
 *  层叠上下文（`position` 有、`z-index` 没写）⇒ 一个 `z-index:-1` 会一路窜到**更外面**那个
 *  层叠上下文里，在**这张纸的白底之前**就画完 ⇒ 纸（以及整页底图）自己把它盖住，
 *  屏幕上/导出件里就是**凭空消失**。右栏那两颗按钮**第一次按就中**：
 *  「下移」＝`(el.z ?? 0) - 1`（没设过 z 的件 `0-1 = -1`）、「置底」＝`min(0, …) - 1`。
 *
 *  ⇒ **层级的表达方式收成一条**：`z` 是**排序键**，谁压谁由 {@link byZ} 排出来的**树序**说了算
 *  （编辑档 `bodyPartsByPage`、落盘 `renderModel`、三个导出出口**都排**，见那两处的「别一处排一处不排」）；
 *  `z-index` 只补**树序说不了话**的那些情形（格里的件嵌在表里，跟页面级的件没法用树序比）。
 *  所以 `z ≤ 0` 与「没设过」**同档**：都按树序 —— 负 `z` 的件就落在**件那一层的最底下**
 *  （在纸的白底、整页底图、页眉页脚**之上**；在没写 z 的件**之下**）。这正是「置底」要的那件事，
 *  而且它**还在纸上、还点得中**（`.ice-body` 那个透明层压在它**下面**，不会吞掉指针 ——
 *  真机实测：改走「纸/`.page` 自己 `isolation:isolate`」那条路时元素看得见却**点不中**）。
 *
 *  ⚠️ 别改成「夹成 0」再写出去：`z-index:0` 会**新建层叠上下文**并把这一件提到同层 `auto` 的件
 *  之上，那是另一件事（这里要的是「回到树序那一档」＝**不写**）。 */
export function paintZ(z: number | undefined): number | undefined {
  if (!z) return undefined; // 没设过 / 0 / NaN
  const r = Math.round(z);
  return r > 0 ? r : undefined;
}

/** **转过之后那一层「内壳」**的样式：铺满外框 ＋ 绕**自己的中心**转。
 *
 *  🔴 **为什么非要有这一层**（用户口径 2026-10-13 第一百零八轮「让文字支持旋转」＋「图片也要支持旋转」）：
 *  这一件自己的那个框 **绝不能**挂内联 `transform` —— 编辑档拖动时是给这个节点打 `.ice-ghost`
 *  类名、靠**类里**那句 `transform:translate(var(--ice-ghost-x), var(--ice-ghost-y))` 让它跟着手走，
 *  而**内联样式压过类**：自己身上再挂一句内联 `transform`，那一场拖动就**整个不动**
 *  （松手才「啪」地跳过去），而屏幕上、控制台里**一个错都不报**。
 *  所以转的是里面那一层：外层照旧只担 `left/top/width/height`（幽灵位移照旧管用），
 *  内层把内容绕自己的中心转过去（`transform-origin` 缺省 `50% 50%`，正好是件心 ——
 *  与模型里「绕自身中心」那条口径对齐）。
 *  🔴 **转过之后外框必须补一句 `overflow:visible`**：`.blk` 是 `overflow:hidden`（见
 *  `ocr-html.ts` 的 `CANVAS_EL_CSS`），而转出去的那几个角**落在件自己的框外** ——
 *  不补这一句，屏幕上就是「转完之后高度被裁掉一截」（用户口径 2026-10-13：「旋转后高度为何被裁」）。
 *  ⚠️ 补的**只是「不许裁」**：件自己的框、选中框、八颗锚点**照旧轴对齐**（几何一格不改那条口径不动），
 *  框外的角就这么透出去、压在邻居身上 —— 这是「绕自身中心转」的应有之义。
 *  ⚠️ `.blk img { width:100%;height:100% }` 是**后代**选择器 ⇒ 图片外面套一层照样铺满。 */
function rotInnerStyle(deg: number): string {
  return `position:absolute;left:0;top:0;width:100%;height:100%;transform:rotate(${deg}deg);`;
}

/** 转过之后**外框**上补的那一句（为什么必须有，见 {@link rotInnerStyle}）。
 *  ⚠️ 只在转过的那一支拼进去 ⇒ **不转时一个字节都不多**（存量 `.ick` 逐字节不变）。 */
const ROT_OUTER = ';overflow:visible';

/** 文字件的**身子**（框里面那点东西）—— 用户口径 2026-10-13 第一百二十二轮：
 *  「段间距 / 首行缩进 / 悬挂」三样，**一段＝一个换行**。
 *
 *  ## 为什么非要有块级结构
 *
 *  这三样说的都是**段**（`\n` 切出来的那几截），而行内标签做不到：
 *  `text-indent` 只认**块的首行**（行内盒上不生效）、`margin` / `padding` 对行内盒没有上下左右的
 *  那几档。所以开了这三样就把每一段落成一个 `<div>` —— 量字那一层（`i-canvas-text-flow.ts`）
 *  也是按「段」分别折行的，两边说的是同一件事。
 *
 *  🔴 **没开这三样 ⇒ 逐字节还是老那一句 `richHtml`**（这一族有逐字节比对的闸）：
 *  存量 `.ick` 的渲染、HTML 导出、PDF、PNG 一个字节都不动。
 *
 *  ⚠️ **缩进落成两条 CSS**：`padding-inline-start:left em` 管**每一行**、`text-indent:first em`
 *  管**首行**，其中 `left = indentLeft + hang`、`first` 按 Word 那一句取
 *  （只给 hang ⇒ `−hang`，否则 `indent`）—— 与量字那边「每行容量 = 框宽 − left 个字、
 *  首行再偏 first 个字」是同一条口径（首行起点 = `left + first`）。
 *  ⚠️ **段间距落成 `margin-top`**（第 2 段起）：于是**末尾不留缝**（框底不会凭空多一条）——
 *  与估高那边的 `(段数 − 1) × para` 是同一条。
 *  ⚠️ **空段补一个 `<br>`**：空 `<div>` 在浏览器里高 **0**，而量字那边把空行数成**一整行**
 *  ⇒ 不补的话「框比字高一行」（屏幕上多一条白，且切点与排出来的样子对不上）。
 *  ⚠️ **切出来的前一截**（`tailCut`）结尾那个换行是**切点**、不是用户按的回车 ⇒ 末尾那个空段
 *  不画（与 `richHtml` 不补 `<br>`、`paraGapOf` 少算一道缝是同一句）。 */
/** **制表位 + 引导线**：把一段富文本里的 `\t` 换成「走到下一个制表位」的定宽 span。
 *
 *  CSS 的 `tab-size` 只能做等距停靠，**画不出引导线**；这里直接把 `\t` 换成一个
 *  `width:Nem` 的空 span（点线/虚线用重复背景），于是停靠点与量字那一层严格同一个数。
 *  ⚠️ 只在 `tabSize > 0` 且这一段真有 `\t` 时调用 —— 其余路径一个字节都不多。
 *  ⚠️ `<math>` 里的内容不参与宽度（公式宽度量不出来；tab 落进公式里不是正常用法）。 */
function tabHtml(html: string, tabEm: number, stops: readonly number[] | undefined, leader: 'none' | 'dot' | 'dash' | undefined, lsEm: number): string {
  if ((!(tabEm > 0) && !(stops && stops.length)) || !html.includes('\t')) return html;
  const span = (em: number) => {
    const width = `display:inline-block;width:${em}em;height:1em;vertical-align:baseline;`;
    if (leader === 'dot') {
      return `<span style="${width}background-image:radial-gradient(circle,#333 1px,transparent 1.2px);background-size:6px 4px;background-repeat:repeat-x;background-position:0 100%"></span>`;
    }
    if (leader === 'dash') {
      return `<span style="${width}background-image:repeating-linear-gradient(90deg,#333 0 3px,transparent 3px 7px);background-size:7px 2px;background-repeat:repeat-x;background-position:0 100%"></span>`;
    }
    return `<span style="${width}"></span>`;
  };
  let out = '';
  let used = 0;
  let i = 0;
  while (i < html.length) {
    const ch = html[i]!;
    if (ch === '<') {
      const j = html.indexOf('>', i);
      if (j < 0) { out += html.slice(i); break; }
      const tag = html.slice(i, j + 1);
      out += tag;
      i = j + 1;
      if (tag.startsWith('<math')) {
        const k = html.indexOf('</math>', i);
        if (k >= 0) { out += html.slice(i, k + 7); i = k + 7; }
      }
      continue;
    }
    if (ch === '&') {
      const j = html.indexOf(';', i);
      if (j < 0) { out += html.slice(i); break; }
      const ent = html.slice(i, j + 1);
      out += ent;
      const one = ent === '&nbsp;' ? ' ' : ent === '&lt;' ? '<' : ent === '&gt;' ? '>' : ent === '&amp;' ? '&' : 'x';
      used += charEm(one) + lsEm;
      i = j + 1;
      continue;
    }
    if (ch === '\t') {
      const next = stops && stops.length
        ? stops.find((v) => v > used + 1e-6) ?? (tabEm > 0 ? tabEm * (Math.floor(used / tabEm) + 1) : used + 0.5)
        : tabEm > 0 ? tabEm * (Math.floor(used / tabEm) + 1) : used + 0.5;
      const adv = Math.max(0.01, next - used);
      out += span(adv);
      used += adv;
      i += 1;
      continue;
    }
    out += ch;
    used += charEm(ch) + lsEm;
    i += 1;
  }
  return out;
}

function textBodyHtml(el: ICanvasTextEl): string {
  const flow = paraFlowOf(el);
  if (!flow) return richHtml(el.text, !el.tailCut);
  const paras = richParas(el.text);
  // 末尾那个空段：**不切的那一件要画**（补 `<br>` 撑出行盒，见下），**切出来的前一截不画**。
  if (el.tailCut && paras.length > 1 && paras[paras.length - 1] === '') paras.pop();
  // 🔴 **用逻辑属性（`padding-inline-start` / `margin-block-start`）而不是 `padding-left` /
  //    `margin-top`** —— 竖排那一件（`writing-mode:vertical-rl`）下轴是对调的：行内方向朝下、
  //    块方向从右往左，物理属性会把「悬挂缩进」写在顶上、「段间距」横向撑开。
  //    横排时这两个名字**逐像素等于** `padding-left` / `margin-top`（`inline` = 左、`block` = 上）。
  //    ⚠️ `text-indent` 本来就是逻辑的（缩的是**行内**方向的首行），两档都不用换。
  // 🔴 **缩进那两条写 `em`、段间距写 `px`**（与模型 / 量字那一层同一档单位）：`em` 挂在段落的
  //    字号上 ⇒ 换字号时「空两格」自己跟着走（量字那边也是这么算的：`hang × 字号`）。
  //    `first` 可以是负数（悬挂缩进）：`padding` 把整段推到 `left`，首行再用负 `text-indent`
  //    退回左缘 —— 与 Word 的 `w:left` + `w:hanging` 是同一条口径。
  const ind = (i: number) => {
    const one = paragraphIndentOf(el, i);
    return `${one.left ? `padding-inline-start:${one.left}em;` : ''}${one.right ? `padding-inline-end:${one.right}em;` : ''}${one.first ? `text-indent:${one.first}em;` : ''}${el.tabSize && el.tabSize > 0 ? `tab-size:${el.tabSize}em;` : ''}`;
  };
  const fontPx = textSizeOf(el);
  const lsEm = fontPx > 0 ? (el.ls ?? 0) / fontPx : 0;
  return paras
    .map((p, i) => {
      const mt = i > 0 && flow.para ? `margin-block-start:${flow.para}px;` : '';
      const style = mt + ind(i);
      // ⚠️ `richHtml(p, false)`：段里**不可能**还有换行（每一个都被切成了段边界）⇒
      //    这一位在这儿没有意义，写 `false` 是明说「别指望它替我做块尾那件事」。
      const html = tabHtml(richHtml(p, false) || '<br>', el.tabSize ?? 0, el.tabStops, el.tabLeader, lsEm);
      return style ? `<div style="${style}">${html}</div>` : `<div>${html}</div>`;
    })
    .join('');
}

/** **形状的身子**：一段 SVG ＋ 框里那一行字（第一百二十八轮整族重做，几何在 `lib/i-canvas-shape.ts`）。
 *
 *  🔴 `viewBox` 就是**像素框本身**（`preserveAspectRatio="none"`）⇒ 描边宽度**一笔不差**等于
 *  模型里那个 `weight`（px），不会被缩放吃掉 —— 三角形那个先例就是这么定的，形状这一族照搬。
 *  🔴 **`overflow:visible` 是非有不可的一句**：`.blk` 是 `overflow:hidden`，而箭头尖、标注尾巴、
 *  以及描边粗细**一半**都落在框外（描边是骑在轮廓上的）—— 不放开这一句，屏幕上就是
 *  「尾巴没了」「框线细了一半」。与 `ROT_OUTER` 同一个道理（那边是转出去，这边是画出去）。
 *  ⚠️ **框里那行字单独一层**（绝对定位铺满框）：它不跟着图形的填充走，也**不掉不透明度**
 *  —— Word 那边的 `a:alpha` 同样只挂在填充/描边上（见 `ICanvasShapeEl.opacity`）。
 *  ⚠️ **线条族（`strokeOnly`）不摆字**：一条线上写不下一句话，摆上去只会糊成一团。 */
function shapePaintHtml(el: ICanvasShapeEl): string {
  const def = shapeDefOf(el.variant);
  const w = Math.round(el.w);
  const h = Math.round(el.h);
  const color = el.color ?? '#333333';
  const arrows = shapeArrowsOf(el);
  const body = shapeSvgBody(
    { variant: el.variant, w, h, radius: el.radius, points: el.points, tail: el.tail, tailLen: el.tailLen },
    {
      color,
      fill: el.fill ?? 'none',
      weight: el.weight ?? 1,
      lineStyle: shapeLineStyleOf(el),
      head: arrows.head,
      tailEnd: arrows.tailEnd,
      arrowLen: (shapeArrowSizeOf(el) / 100) * ((el.weight ?? 1) * 4 + 8),
      opacity: el.opacity,
    },
  );
  const svg =
    `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" ` +
    `style="position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible">${body}</svg>`;
  if (def.strokeOnly || !el.text) return svg;
  const align = el.textAlign ?? 'center';
  const justify = align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center';
  const text =
    `<div style="position:absolute;left:0;top:0;width:100%;height:100%;box-sizing:border-box;padding:4px 6px;` +
    `display:flex;align-items:center;justify-content:${justify};font-size:${el.textSize ?? 14}px;` +
    `color:${el.textColor ?? '#333333'};text-align:${align};overflow:hidden">${esc(el.text)}</div>`;
  return svg + text;
}

export function elementHtml(el: ICanvasEl, ctx: ICanvasRenderCtx = { page: el.page, pages: 1 }): string {
  // 🔴 **画不出东西的件一个字节都不吐**（空文字、没图的图片、没选项的选项组）——
  //    判据与**排版**那一侧共用一份（`drawsNothing`）：屏幕上没有的东西，既不该留一个
  //    看不见的空框挡点击，也不该占版面（见 `i-canvas-flow.ts` 的 `inFlow`）。
  //    ⚠️ 从前这三条散在各个 `case` 里各写一遍 —— 排版那边谁也没跟上，于是「屏幕上没有、
  //    版面里占着」：合并格里一个看不见的空文字框能把可见的字顶到中线以下
  //    （用户口径：「合并单元格的垂直对齐不正确」）。
  if (drawsNothing(el)) return '';
  // 🔴 **占位件：产物里一个字节都不吐，编辑器里画一个虚线框**（2026-10-16）——与报表那边的
  //    `spacer` 同款（那边在设计器里也是画出来的）。不画的话「占位」看着就是「凭空少了一块」✗。
  //    ⚠️ 它**不**走 `drawsNothing`（那一档是「空文字/没图/没选项」＝手滑留下的空壳，判「不参与纵排」）；
  //    占位件是**故意**空的 ⇒ 必须参与纵排，位置正是它存在的理由。
  // 🔴 **层级要落到 `z-index` 上**：元素是绝对定位的，谁压在谁身上只有这一处说了算。
  //    ⚠️ 不写（`z` 没设过）时**一个 z-index 都不加**：凭空写一个 0 会把同层的相对顺序
  //    也钉死成 DOM 顺序，那与浏览器本来的一致，但多此一举；不写反而更省事。
  //    🔴 **负的 `z` 与「没设过」同档，也不写** —— 写了会让这一件沉到纸白底之下、凭空消失
  //    （用户口径 2026-10-12「组件层级：下移或置底后组件会消失」）。判据与整整一段缘由见
  //    {@link paintZ}。就地改字那一层取的是**同一个** `paintZ(editingEl.z)`（见 `ICanvasEditor`），
  //    两边必须同一档，否则「编辑框跟元素同层」那条口径就断了。 */
  const zi = paintZ(el.z);
  const z = zi === undefined ? '' : `z-index:${zi};`;
  const box = `position:absolute;${z}left:${Math.round(el.x)}px;top:${Math.round(el.y)}px;width:${Math.round(el.w)}px;height:${Math.round(el.h)}px`;
  // 🔴 **占位件**（2026-10-16）：产物里一个字节都不吐，**编辑器里画一个虚线框** —— 与报表那边的
  //    `spacer` 同款（那边在设计器里也是画出来的）。
  //    ⚠️ **必须在 `box` 之后、而且必须套外壳**：第一版我把它放在函数顶部、只吐一个
  //    「100%×100%」的内层 div ✗ ⇒ 它没有定位也没有尺寸，`dangerouslySetInnerHTML` 注进去之后
  //    **塌成一条 2px 的缝**（真机读数：父盒 780×2 ✗）⇒ 「看不见 + 点不中」两条症状一起出现。
  //    别的每一型吐的都是 `<div class="cel blk" style="${box}">…</div>` ⇒ 这一型照同一条。
  //    ⚠️ 它**不**走 `drawsNothing`（那一档是「空文字/没图/没选项」＝手滑留下的空壳，判「不参与纵排」）；
  //    占位件是**故意**空的 ⇒ 必须参与纵排，位置正是它存在的理由。
  const id = ` data-el-id="${esc(el.id)}"`;
  // 种类也写到 DOM 上：编辑态（以及将来「按种类挂样式」这类需要）认它。
  // 落盘那份文档里它也在，只是没有对应样式 —— 一个 data 属性，无害。
  const kindAttr = ` data-el-kind="${esc(el.kind)}"`;
  // 🔴 **占位件**（2026-10-16 用户：「占位在画布中要和 irt 类似的样式，不然看不见了」）：产物里
  //    一个字节都不吐，**编辑器里画一个虚线框** —— 与报表那边的 `spacer` 同款。
  //    ⚠️ **必须在 `box`/`id`/`kindAttr` 之后，而且必须套外壳**：第一版我把它放在函数顶部、
  //    只吐一个「100%×100%」的内层 div ✗ ⇒ 既没定位也没尺寸 ⇒ 用 `dangerouslySetInnerHTML`
  //    注进去之后**塌成一条 2px 的缝**（真机读数：父盒 780×2 ✗）⇒「看不见 + 点不中」两条症状
  //    一起出现。别的每一型吐的都是 `<div class="cel blk" style="${box}">…</div>` ⇒ 照同一条。
  //    ⚠️ 它**不**走 `drawsNothing`（那一档是「空文字/没图/没选项」＝手滑留下的空壳，判「不参与
  //    纵排」）；占位件是**故意**空的 ⇒ 必须参与纵排，位置正是它存在的理由。 */
  if (el.kind === 'spacer') {
    if (ctx.editing !== true) return '';
    return `<div class="${EL_CLASS} blk"${id}${kindAttr} tabindex="0" style="${box}">`
      + '<div style="position:absolute;left:0;top:0;right:0;bottom:0;box-sizing:border-box;border:1px dashed #b6c0cc;'
      + 'border-radius:4px;background:repeating-linear-gradient(45deg,rgba(140,148,168,.07) 0 6px,transparent 6px 12px)"></div></div>';
  }
  switch (el.kind) {
    case 'text': {
      // 空文字在上面那道 `drawsNothing` 闸就返回空串了（`<b></b>` 也算空）。
      /* **字号**：`size`（自由字号）优先、`tier` 兜底 —— 这一处与量宽量高那一层
         （`i-canvas-text-flow.ts`）、右栏那个读数**必须是同一个数**（{@link textSizeOf}）。
         ⚠️ 两个字都没填 ⇒ 与从前**逐字节相同**（这一族有逐字节比对的闸）。 */
      const fs = textSizeOf(el);
      /* **字体**（第一百二十二轮）：模型里存的是**键**，这里换成 CSS 字体栈。
         🔴 字体栈里只有单引号（`I_CANVAS_HF_FONTS` 那一张表的注释写了理由）——
         栈里来一对双引号会把 `style="…"` **当场截断**，后面的对齐 / 颜色全丢。
         ⚠️ 没填 / 认不出的键 ⇒ 空串，一个字节都不多。 */
      const famKey = hfFontCss(el.font);
      const fam = famKey ? `font-family:${famKey};` : '';
      const align = el.align ? `text-align:${el.align};` : '';
      /* **行距 / 字距**（用户口径 2026-10-10「文字要支持行距/字距」）：只有填了才吐 style ——
         ⚠️ **不填时一个字节都不多**（`.blk` 那条 `line-height:1.45` 就是缺省；这一族有逐字节比对的单测）。
         ⚠️ 这两个数与 `i-canvas-text-flow.ts` 量宽/量高那一层**必须同一份口径**
         （行高 = 字号 × `lh`、字距 = 每字后面加 `ls` px）—— 那边量矮了字就被 `overflow:hidden` 裁掉。 */
      const typo = `${el.lh ? `line-height:${el.lh};` : ''}${el.ls ? `letter-spacing:${el.ls}px;` : ''}`;
      /* **垂直对齐**（用户口径 2026-10-10「文字框要支持水平和垂直对齐方式」）：框里那段文字
         **整块**落在框高里 —— 中 / 底靠一列 flex 挪。三个要点：
         · **`flex-direction:column`**（不是 row）：`align-items` 缺省 `stretch` ⇒ 里面那块文字
           仍然**吃满框宽**，于是 `text-align` 照旧生效；改成 row 会把它压成 shrink-to-fit，
           横排对齐当场全废。
         · 里面是**一个匿名 flex 项**：`richHtml` 吐的全是行内标签与 `<br>`（没有块级结构）。
           `justify-content` 挪的就是整摞字。
         · ⚠️ **不设 / `'stretch'`（= 顶）时一个字节都不多写**：老模型与从前**逐字节相同**
           （`i-canvas-html.spec.ts` 那道逐字节闸指着它）。 */
      const va = el.valign === 'center' || el.valign === 'end'
        ? `display:flex;flex-direction:column;justify-content:${el.valign === 'center' ? 'center' : 'flex-end'};`
        : '';
      // 🔴 出口只有这一处：编辑态、HTML 导出、PDF、PNG 全走它 —— 富文本在这里生效一处顶四处。
      //    `!el.tailCut`：**切出来的前一截**结尾那个换行是切点，不给它补 `<br>`（不占行盒）。
      /* 🔴 **正在就地改字的这一件：它自己那一份的字不画**（用户口径 2026-10-12 第八十五轮
         「这两个数据应该是共享的」的收尾那一笔）。编辑层**就压在同一格上**，两处都画 ⇒
         屏幕上两份字叠在一起（真机实测：编辑框透明之后，打一个字母，底下那份旧字还留在原地）。
         · 用 `visibility:hidden` 而**不是** `color:transparent`：富文本里可以有**自带颜色**的
           `span`，那是压不住的；而文字件身上没有任何自己的底色 / 边框（见这一支的 style），
           隐藏掉的就只有字 —— 底图、水位、压在它下面的件照样透出来（编辑层是透明的）。
         · **HTML 照旧吐**（不是不吐这一段）：框、`data-el-id`、命中区都还在原地。
         · ⚠️ 没进编辑态时**一个字节都不多**（`hideTextOf` 是空的 —— 那几道逐字节比对的闸指着它）。 */
      const hide = ctx.hideTextOf === el.id ? 'visibility:hidden;' : '';
      /* 🔴 **竖排**（用户口径 2026-10-13 第一百一十五轮「文本要一键切换横排和竖排」）：
         与「装订栏」那一件同一个写法（`binding` 那支，全仓唯一一处真竖排）。
         · **继承**：`writing-mode` 是继承属性 ⇒ 写在框上，里面的富文本 / `<br>` 全跟着竖；
         · ⚠️ **转过之后要进内壳**（与 `va` 同一条理由：内壳是 `position:absolute` 跳出了流，
           留在外层的症状是「竖排 + 转角」时字横回去，别处都不报错）；
         · ⚠️ **不竖时一个字节都不多**（连 `data-el-vertical` 都不吐）—— 这一族有逐字节比对的闸。 */
      const vert = el.verticalText ? 'writing-mode:vertical-rl;text-orientation:upright;' : '';
      const vertAttr = el.verticalText ? ' data-el-vertical="1"' : '';
      // 🔴 **转过之后多一层内壳**（为什么不能转在**这一件自己的框**上，见 `rotInnerStyle`）。
      //    ⚠️ **`va` 那一套要跟着进内层**：它是给**框里那摞字**定位的（一列 flex 把整摞字
      //    推到中 / 底），而内层是 `position:absolute`（跳出流）—— 留在外层的症状是
      //    「转过之后垂直对齐失效」，字回到顶端，别处都不报错。
      //    ⚠️ **不转时一个字节都不多**（`elAngleOf` 给 0 就走老那一句）：存量 `.ick` 逐字节不变。
      const deg = elAngleOf(el);
      const body = textBodyHtml(el);
      if (!deg) return `<div class="${EL_CLASS} blk txt"${id}${vertAttr} tabindex="0" spellcheck="false" style="${box};font-size:${fs}px;${fam}${align}${typo}${va}${vert}${hide}">${body}</div>`;
      return `<div class="${EL_CLASS} blk txt"${id}${vertAttr} data-el-angle="${deg}" tabindex="0" spellcheck="false" style="${box}${ROT_OUTER};font-size:${fs}px;${fam}${align}${typo}${hide}"><div style="${rotInnerStyle(deg)}${va}${vert}">${body}</div></div>`;
    }
    case 'grid':
      return `<div class="${EL_CLASS} blk"${id} tabindex="0" style="${box}">${gridHtml(el)}</div>`;
    case 'bubbles':
      return `<div class="${EL_CLASS} blk"${id} tabindex="0" style="${box}">${bubblesHtml(el)}</div>`;
    case 'formula': {
      const num = String(el.number ?? '').trim();
      if (num) {
        // 编号画在**公式框右缘**：框通常就是版心宽，于是它落在版心右缘（与 Word 的行间编号同一处）。
        const no = /^[（(].*[）)]$/.test(num) ? num : `(${num})`;
        return `<div class="${EL_CLASS} blk"${id} tabindex="0" style="${box};display:flex;align-items:center;justify-content:center;position:relative">${mathHtml(el.tex)}<span style="position:absolute;right:0;font-size:.9em">${esc(no)}</span></div>`;
      }
      return `<div class="${EL_CLASS} blk"${id} tabindex="0" style="${box};${el.display ? 'text-align:center;' : ''}">${mathHtml(el.tex)}</div>`;
    }
    case 'fill': {
      // 三种样式画出来必须**一眼分得清**：横线 / 括号 / 空框
      const w = Math.max(8, Math.round(el.span));
      const bs = el.leader === 'dot' ? 'dotted' : el.leader === 'dash' ? 'dashed' : 'solid';
      const line = `<span style="display:inline-block;width:${w}px;border-bottom:${el.weight ?? 1}px ${bs} #333;height:1em"></span>`;
      const inner = el.style === 'paren' ? `（${line}）` : el.style === 'blank' ? `<span style="display:inline-block;width:${w}px;height:1.2em;border:1px ${bs} #333"></span>` : line;
      return `<div class="${EL_CLASS} blk"${id} tabindex="0" style="${box};line-height:1.45">${inner}</div>`;
    }
    case 'table':
      // 🔴 **不吐骨架**：格里的件各自绝对定位（见 `tableLayoutHtml`），框线/底纹/斜线是
      //    **画出来的**一层（`tablePaintHtml`）—— 两样都不是 `<table>`。
      //    ⚠️ 从前这里刻意带上「不带 `tbl` 这个类」那条纪律（`.tbl td` 的硬编码边框会盖在
      //    每一格上）—— 现在连 `<table>` 都没有了，那条暗礁随骨架一起消失。
      //    ⚠️ 自己那个绝对定位框**留着**：表是可选中、可拖、可命中的那一件（也是裁剪边界）。
      //    一格都没有的表 ⇒ 里面一件都不吐，但这一件**照旧占版面**（它是用户摆在那儿的布局框，
      //    编辑档里还有虚线尺子指着它）—— 与「画不出东西的件不占版面」不冲突：那条管的是叶子件。
      //    🔴 **画的这一层排在件前面**（DOM 顺序 = 绘制顺序）：框线/底纹在下、内容在上（同 Word）。
      //    🔴 **转过之后多一层内壳**（用户口径 2026-10-13 第一百零九轮「实施表格旋转」；
      //    口径与文字/图片那两支同，见 `rotInnerStyle`）：**画的与排的都进内层**，
      //    外层照旧只担 `left/top/width/height` —— 拖件时 `.ice-ghost` 的类级 `translate`
      //    靠外层跟手，`transform` 挂外层就会把那一场拖动整个冻住且一个字都不报。
      //    ⚠️ **不转时一个字节都不多**（`elAngleOf` 给 0 就走老那一句）：存量 `.ick` 逐字节不变。
      const paint = `${tablePaintHtml(el)}${tableLayoutHtml(el, ctx)}`;
      const deg = elAngleOf(el);
      if (!deg) return `<div class="${EL_CLASS} blk"${id}${kindAttr} tabindex="0" style="${box}">${paint}</div>`;
      return `<div class="${EL_CLASS} blk"${id}${kindAttr} data-el-angle="${deg}" tabindex="0" style="${box}${ROT_OUTER}"><div style="${rotInnerStyle(deg)}">${paint}</div></div>`;
    case 'image': {
      // 没图的图片同上：`drawsNothing` 已经挡掉了（`src` 到这里必定非空）。
      // 🔴 **转过之后多一层内壳**（口径与文字那支同，见 `rotInnerStyle`）—— 图片里没有内层对齐，
      //    文字那支的 `va` 在这儿不适用，内壳里只有 `rotate` 那一句。
      //    ⚠️ **不转时一个字节都不多**：存量 `.ick` 逐字节不变（这一族有逐字节的用例）。
      const deg = elAngleOf(el);
      if (!deg) return `<div class="${EL_CLASS} blk"${id} tabindex="0" style="${box}"><img src="${el.src}" alt=""></div>`;
      return `<div class="${EL_CLASS} blk"${id} data-el-angle="${deg}" tabindex="0" style="${box}${ROT_OUTER}"><div style="${rotInnerStyle(deg)}"><img src="${el.src}" alt=""></div></div>`;
    }
    case 'choice': {
      // 没选项的选项组同上。
      const br = el.bracket === 'square' ? ['[', ']'] : ['（', '）'];
      const one = (it: { key: string; text: string }) => `${it.key}. ${br[0]}${esc(it.text)}${br[1]}`;
      const body =
        el.layout === 'column'
          ? el.items.map((it) => `<div>${one(it)}</div>`).join('')
          : el.items.map((it) => `<span style="margin-right:16px">${one(it)}</span>`).join('');
      return `<div class="${EL_CLASS} blk txt"${id} tabindex="0" style="${box};font-size:14px">${body}</div>`;
    }
    case 'rule': {
      // **横竖由 w/h 谁大决定**（模型那边也是这么定的，只有一个真相源）
      const vertical = el.h > el.w;
      const color = el.color ?? '#333';
      const style = el.dashed ? 'dashed' : 'solid';
      const line = vertical
        ? `border-left:${el.weight}px ${style} ${color}`
        : `border-top:${el.weight}px ${style} ${color}`;
      // 线本身占 0 高/宽，靠 border 画；**不撑盒子**，所以尺寸原样
      return `<div class="${EL_CLASS}"${id} tabindex="0" style="${box};${line};box-sizing:border-box"></div>`;
    }
    case 'shape': {
      // 🔴 **像 Word 那样的基础形状**（用户口径 2026-10-13 第一百二十八轮整族重做）：
      //    24 种变体、墨全在一段 SVG 里（`shapePaintHtml` + `lib/i-canvas-shape.ts`），
      //    外框照旧只担 `left/top/width/height`。
      //    ⚠️ 从前那一套「用框 + 边框 + `➜`/`△` 字形」的写法**整个换掉了**：那几条分支
      //    只有在「出口只有矩形/圆/文本」的年代才成立，而那条限制是已删的 PPTX 留下的。
      //    🔴 **转过之后多一层内壳**（口径与文字/图片那两支同，见 `rotInnerStyle`）——
      //    形状第一百二十八轮起也在 `ROTATABLE_KINDS` 里。
      const paint = shapePaintHtml(el);
      const deg = elAngleOf(el);
      if (!deg) return `<div class="${EL_CLASS} blk"${id}${kindAttr} tabindex="0" style="${box};overflow:visible">${paint}</div>`;
      return `<div class="${EL_CLASS} blk"${id}${kindAttr} data-el-angle="${deg}" tabindex="0" style="${box}${ROT_OUTER}"><div style="${rotInnerStyle(deg)}">${paint}</div></div>`;
    }
    case 'pagenum': {
      const align = el.align ?? 'center';
      return `<div class="${EL_CLASS} blk"${id} tabindex="0" style="${box};font-size:12px;color:#666;display:flex;align-items:center;justify-content:${align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center'}">${esc(pageNumText(el.format, ctx.page, ctx.pages))}</div>`;
    }
    case 'watermark': {
      // 斜排的浅色大字：`transform` + 透明度。**不挡操作**（pointer-events:none）——
      // 水印铺在整页上，挡住的话底下什么都点不中（它在元素列表里仍然选得中）
      const angle = el.angle ?? -30;
      const op = el.opacity ?? 0.12;
      const fs = el.size ?? 48;
      return `<div class="${EL_CLASS} blk"${id} tabindex="0" style="${box};display:flex;align-items:center;justify-content:center;overflow:visible"><span style="transform:rotate(${angle}deg);opacity:${op};font-size:${fs}px;font-weight:700;white-space:nowrap;pointer-events:none;letter-spacing:4px">${esc(el.text)}</span></div>`;
    }
    case 'binding': {
      // 竖排：`writing-mode` 是 WebView2 原生支持的（不必逐字转 90°）
      const dash = el.dashed ? 'border-right:1px dashed #999;' : '';
      // **剪刀位**骑在虚线两端（`right:0` 就贴在 `border-right` 那条线上）。
      // ⚠️ 剪刀必须**留在框内**：`.blk` 是 `overflow:hidden`，挪出框外会被裁掉，
      //    而屏幕上只表现为「剪刀不见了」，不报错。
      // ⚠️ 剪刀自己写一份 `writing-mode:horizontal-tb`：`vertical-rl` 是继承属性，
      //    不写的话 ✂ 会跟着竖排（立是立着，但行高与基线会飘）。
      const clip = (v: string) =>
        el.scissors
          ? `<span style="position:absolute;${v}:0;right:0;writing-mode:horizontal-tb;font-size:13px;line-height:1;color:#999">✂</span>`
          : '';
      return `<div class="${EL_CLASS} blk"${id} tabindex="0" style="${box};${dash}writing-mode:vertical-rl;text-orientation:upright;font-size:12px;color:#666;letter-spacing:2px;display:flex;align-items:center;justify-content:center;overflow:hidden">${clip('top')}${esc(el.text)}${clip('bottom')}</div>`;
    }
  }
}

/** 模型 → 一页一页的 `CanvasPage`（交给 `canvasDocHtml` 拼成完整文档）。
 *  页几何**从设置算**（纸张/方向/边距），不另外存一份页宽高 —— ⚠️ 每页可以有自己的设置。 */
export function renderModel(model: ICanvasDocModel, title?: string): CanvasPage[] {
  const pages = Math.max(1, model.pages);
  const out: CanvasPage[] = [];
  for (let p = 0; p < pages; p++) {
    // ⚠️ **一页一算**：每页可以有自己的设置（默认跟随上一页，见 `setupOfPage`）
    const st = setupOfPage(model, p);
    const geo = pageGeometryOf(st);

    // **页眉页脚跟正文一起画进这张纸**（所见即所得；它不是元素，没有 data-el-id）
    const hf = hfPageBoxes(model, p, title); // 页眉页脚（含各自的编号起点）只有这一份算法
    const html = byZ(model.elements.filter((e) => e.page === p))
      // **页码要当页的上下文**：页号不进模型（存了就页一动全错），渲染这一刻才知道
      .map((e) => elementHtml(e, { page: p, pages }))
      .filter(Boolean)
      .join(NL);
    // **底图在最底下**（整页底图 + 页眉页脚那两条带子），然后是页眉/正文/页脚
    out.push({
      width: geo.w,
      height: geo.h,
      html: pageBgHtml(model, p) + hfBoxesHtml(hf.header) + html + hfBoxesHtml(hf.footer),
    });
  }
  return out;
}

/** 模型 → **可落盘的完整 HTML**（含 JSON 岛）。 */
export function modelDocHtml(title: string, model: ICanvasDocModel): string {
  return canvasDocHtml(title, renderModel(model, title), islandOf(model));
}

/** 岛本身。**转义 `<` 是必须的** —— 元素内容里出现 `</script>` 就会把这份文档切开。 */
export function islandOf(model: ICanvasDocModel): string {
  const json = JSON.stringify(model).replace(/</g, '\\u003c');
  return `<script type="application/json" id="${MODEL_ISLAND_ID}">${json}</script>`;
}

/** **画布落盘前的归一化**：岛读得出来就按它把整份文档重画一遍（正文一并重排）；读不出来**原样返回**。
 *
 * 为什么要有它（用户口径 2026-10-08：「开始实施」）：这份文件是**两个读者**——岛给编辑器、
 * 正文给预览/分享/导出。AI（或任何在编辑器之外写这份文件的东西）手写正文时，两边很容易对不上：
 *   · **只改岛** ⇒ 预览、分享页、导出看到的还是**旧的**（画布对、别处旧）；
 *   · **只改正文** ⇒ 用户下次在画布上存一次盘，编辑器按岛把正文重画一遍，**改的全没**（不报错）。
 * 收工时按岛重画一遍，落盘的那份文件就自己满足这条不变量 —— 写的人（模型）只需要对岛负责。
 *
 * ⚠️ **没有岛就一个字节都不动**：识别转出来的老画布本来就不进编辑器（见文件头），重画等于毁掉它。
 * ⚠️ 只在**落盘那一条路**上调用（`agent-runner` 的 `placeFile`），**编辑器打开文件时绝不写盘** ——
 *    「打开就写」会踩那条老账：删掉正开着的文件，它自己又回来了（见 `use-i-canvas-doc` 的 `flush`）。 */
export function normalizeCanvasHtml(title: string, html: string): string {
  const model = readModel(html);
  return model ? modelDocHtml(title, model) : html;
}

/* ------------------------------ 反向：HTML → 模型 ------------------------------ */

/** 从 HTML 里读模型。
 *
 *  - 有岛：读它（**认形状**，读不出来返回 `null`，别把半个模型塞给编辑器）
 *  - 没岛（今天已经转出来的那些 `.ick`）：**返回 `null`** ⇒ 界面提示「重新转换一次」。
 *    **不做反推**（用户口径：「无需考虑老试卷，到时候人工去删除」）—— 见文件头。
 *
 *  🔴 **读出来先过一遍 `migrateCanvasModel`**：老版本的岛（v1）里，表格是一段 `<table>` HTML、
 *  容器还是 `kind:'block'` —— 直接塞给编辑器的话，渲染器既没有 `case 'block'` 也不认 `html`，
 *  屏幕上就是**东西整棵不见了**（`.filter(Boolean)` 滤掉，一个字都不报）。 */
export function readModel(html: string): ICanvasDocModel | null {
  const m = new RegExp(`<script[^>]*id=["']${MODEL_ISLAND_ID}["'][^>]*>([\\s\\S]*?)</script>`, 'i').exec(html);
  if (m) {
    try {
      const raw = JSON.parse(m[1].replace(/\\u003c/g, '<')) as ICanvasDocModel;
      return isModel(raw) ? migrateCanvasModel(raw) : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** 形状检查。**只认自己写出去的东西**：版本、页数、元素数组、每个元素那几个必需字段。 */
function isModel(v: unknown): v is ICanvasDocModel {
  const m = v as ICanvasDocModel | null;
  if (!m || typeof m !== 'object') return false;
  if (typeof m.version !== 'number' || !Array.isArray(m.elements)) return false;
  if (!Number.isFinite(m.pages) || m.pages < 1) return false;
  return m.elements.every(
    (e) => e && typeof e.id === 'string' && typeof e.kind === 'string' && [e.page, e.x, e.y, e.w, e.h].every((n) => Number.isFinite(n)),
  );
}
