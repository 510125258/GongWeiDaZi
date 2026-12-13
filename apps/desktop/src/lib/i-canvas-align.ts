/** **对齐还原 / 批量对齐**（用户口径 2026-10-18：「还有哪些问题能一键快速解决的，包括各种对齐等等」）。
 *
 *  两件事住在这一份：
 *  · {@link inferTextAlignFromBox}：识别那一刻按 **bbox 的左右留白** 判断原图是左/中/右对齐。
 *    OCR 的 `block_bbox` 是**紧贴字形**的框 —— 居中标题左右留白对称、右侧的「试卷类型：B」
 *    右留白近 0、正文段落贴左缘。**必须在把框改成「两端撑满」之前做**：`x` 一被排版器
 *    改写，原位置就没了（所以 `modelFromOcrResult` 在还拿着 bbox 的时候写进模型）。
 *  · {@link alignSelection}：多选后一键左/中/右。文字是**铺满宽度再设字对齐**（content 宽的
 *    框里设 `text-align` 看不出效果）；图片/表格是**挪框**（`x`），尺寸不动。
 *
 *  ⚠️ 判据**故意保守**：正文段落的最长一行通常顶到右缘，若只按「右留白 ≈ 0」判右对齐，
 *  整篇正文都会被判成右对齐。所以右对齐只认**短块**（宽 < 版心 55%）；居中只认**左右
 *  留白对称**且宽 < 版心 90%。判不出来就**不写** `align`（缺省左对齐）—— 宁可不动，
 *  也不能把一篇左对齐的卷子改成右对齐。
 */
import { findEl, geometryOfPage, updateEl } from './i-canvas-doc';
import { questionPrefixOf } from './i-canvas-options';
import { plainOf, splitRich } from './i-canvas-rich';
import { textWidthPx } from './i-canvas-text-flow';
import { textSizeOf, type ICanvasAlign, type ICanvasDocModel, type ICanvasEl, type ICanvasTextEl } from './i-canvas-model';

/** 从识别框的左右留白推原图对齐。`undefined` = 判不出来（保持缺省左对齐）。 */
export function inferTextAlignFromBox(opts: {
  /** 框左缘（页面坐标） */
  x: number;
  /** 框宽（**识别给的 bbox 宽**，不是量字量出来的宽） */
  w: number;
  /** 版心左缘 */
  left: number;
  /** 版心宽 */
  contentW: number;
}): ICanvasAlign | undefined {
  const { x, w, left, contentW } = opts;
  if (!(contentW > 0) || !(w > 0)) return undefined;
  const tol = Math.max(6, Math.round(contentW * 0.015));
  const leftGap = x - left;
  const rightGap = left + contentW - (x + w);
  // 贴左缘：正文最常见的形状，不写 `align`（缺省就是左）
  if (leftGap <= tol) return undefined;
  // 右对齐：**只认短块**。正文段落的 bbox 往往也顶到右缘，但它很宽 —— 不能判成右对齐。
  // ⚠️ 阈值收在 35%：两栏卷的**右栏正文**也顶右缘，而它大约占半版心 —— 55% 会把它误判成右对齐。
  if (rightGap <= tol && leftGap > tol && w < contentW * 0.35) return 'right';
  // 居中：左右留白对称。宽块（正文/长标题）不认 —— 对称可能只是巧合。
  if (leftGap > tol && rightGap > tol && Math.abs(leftGap - rightGap) <= tol && w < contentW * 0.9) {
    return 'center';
  }
  return undefined;
}

/** 这一件所在的**版心盒子**（页面级）。格子里的件另有盒子，批量对齐只处理页面级。 */
function pageBoxOf(model: ICanvasDocModel, el: ICanvasEl): { left: number; contentW: number } {
  const geo = geometryOfPage(model, el.page);
  return { left: geo.margin.left, contentW: geo.contentW };
}

/** 顶端两级：页面级的图片/表格才谈得上「按版心挪框」。 */
function isTopLevel(model: ICanvasDocModel, id: string): boolean {
  return model.elements.some((e) => e.id === id);
}

/** **批量对齐**（多选后一键左/中/右）。
 *
 *  · **文字**：写 `align`，同时把宽改成「两端撑满」—— 不铺满的话，`text-align`
 *    只在 content 宽里生效，屏幕上看起来「点了没反应」。已经在格子里的文字由格子排版器
 *    给宽，`span` 在格子里也是同一个意思（格内容宽）。
 *  · **图片 / 表格**：只挪 `x`，宽高一个字节不动；顺手把宽钉成 `'manual'`，否则下一趟
 *    排版器会把「撑满/适应内容」重新算回去，x 又跑了。图片连高一起钉住（「对齐不该改尺寸」）。
 *  · 别的型（线条 / 填空 / 选项组…）原样不动：它们没有「文字对齐」这回事。
 *
 *  **没变就返回同一个 `model`**（上层据此不进撤销栈、不写盘）。 */
export function alignSelection(
  model: ICanvasDocModel,
  ids: readonly string[],
  align: ICanvasAlign,
): ICanvasDocModel {
  let next = model;
  for (const id of ids) {
    const el = findEl(next, id);
    if (!el) continue;
    if (el.kind === 'text') {
      // 竖排文字的「对齐」是另一个轴上的事（量字那一层也只认横排）—— 批量横对齐不碰它
      if ((el as { verticalText?: boolean }).verticalText) continue;
      const span = el.autoW === 'span' && el.wPct === undefined;
      if (el.align === align && span) continue;
      next = updateEl(next, id, {
        align,
        autoW: 'span',
        wPct: undefined,
      } as never);
      continue;
    }
    if ((el.kind !== 'image' && el.kind !== 'table' && el.kind !== 'formula') || !isTopLevel(next, id)) continue;
    const box = pageBoxOf(next, el);
    const raw = align === 'left' ? box.left : align === 'center' ? box.left + (box.contentW - el.w) / 2 : box.left + box.contentW - el.w;
    // 比版心还宽的件：左缘就是唯一安全的位置（右对齐会把左边推出纸外）
    const x = Math.max(box.left, Math.round(raw));
    const pinH = el.kind === 'image';
    if (el.x === x && el.autoW === 'manual' && el.wPct === undefined && (!pinH || el.autoH === 'manual')) continue;
    next = updateEl(next, id, {
      x,
      autoW: 'manual',
      wPct: undefined,
      ...(pinH ? { autoH: 'manual', hPct: undefined } : {}),
    } as never);
  }
  return next;
}

/** **水平 / 垂直等间距**：首尾不动，中间的件按「件与件之间的空隙相等」摆。
 *  只处理同一页的顶层件；件数 < 3 或总宽已经超过首尾跨度 ⇒ 原样返回。
 *  ⚠️ 不缩放任何件（图片/表格/文字的 w/h 一个字节都不动）。 */
export function distributeSelection(
  model: ICanvasDocModel,
  ids: readonly string[],
  axis: 'x' | 'y',
): ICanvasDocModel {
  const wanted = new Set(ids);
  const els = model.elements.filter((e) => wanted.has(e.id));
  if (els.length < 3) return model;
  const page = els[0].page;
  if (els.some((e) => e.page !== page)) return model;
  const ordered = [...els].sort((a, b) => (axis === 'x' ? a.x - b.x : a.y - b.y));
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  const span =
    axis === 'x'
      ? last.x + last.w - first.x
      : last.y + last.h - first.y;
  const sum = ordered.reduce((s, e) => s + (axis === 'x' ? e.w : e.h), 0);
  const gap = (span - sum) / (ordered.length - 1);
  if (!(gap >= -0.5)) return model; // 已经挤在一起：不硬塞，免得叠成一团
  let cursor = axis === 'x' ? first.x : first.y;
  let next = model;
  for (const e of ordered) {
    const at = Math.round(cursor);
    const cur = axis === 'x' ? e.x : e.y;
    if (at !== cur) next = updateEl(next, e.id, (axis === 'x' ? { x: at } : { y: at }) as never);
    cursor += (axis === 'x' ? e.w : e.h) + Math.max(0, gap);
  }
  return next;
}

/** **填空线等长**：选中的 `fill` 件统一成最宽的那一条（只改宽，位置不动）。 */
export function equalizeFillWidths(model: ICanvasDocModel, ids: readonly string[]): ICanvasDocModel {
  const wanted = new Set(ids);
  const fills = model.elements.filter((e) => wanted.has(e.id) && e.kind === 'fill');
  if (fills.length < 2) return model;
  const w = Math.max(...fills.map((e) => e.w));
  let next = model;
  for (const e of fills) if (e.w !== w) next = updateEl(next, e.id, { w } as never);
  return next;
}

/** **题号列对齐**：选中的题（文字件）左缘落到同一列，`hang` 统一成最宽那个题号 + 半字。
 *
 *  它不拆题号、不改文字内容：题号仍在正文里；首行的正文起点会随题号宽度差半个字
 *  （要逐字对齐得用制表位/拆题号，那个是另一档），但**题号列本身**与**折行后的续行**
 *  都落在同一列。选中的件里认不出题号的跳过。 */
export function alignQuestionNumbers(model: ICanvasDocModel, ids: readonly string[]): ICanvasDocModel {
  const wanted = new Set(ids);
  const els = model.elements.filter(
    (e): e is ICanvasTextEl => wanted.has(e.id) && e.kind === 'text' && !!questionPrefixOf(plainOf(e.text)),
  );
  if (!els.length) return model;
  const targetX = Math.min(...els.map((e) => e.x));
  let maxChars = 0;
  for (const e of els) {
    const number = questionPrefixOf(plainOf(e.text))!.trimEnd();
    const fontPx = textSizeOf(e);
    maxChars = Math.max(maxChars, textWidthPx(number, fontPx, e.ls ?? 0) / Math.max(1, fontPx));
  }
  // 题号之后的**正文列**：最宽题号 + 半字。`\t` 就是停在这里；折行也缩到这里。
  const bodyCol = Math.round((maxChars + 0.5) * 2) / 2;
  let next = model;
  for (const e of els) {
    const plain = plainOf(e.text);
    const number = questionPrefixOf(plain)!.trimEnd();
    const cut = number.length;
    const text = plain[cut] === '\t'
      ? e.text
      : (() => {
          const r = splitRich(e.text, cut);
          // 题号后的空格由制表位接管（留着会多半个字）
          return `${r.head}\t${r.tail.replace(/^[\s　]+/, '')}`;
        })();
    const tabStops = [...new Set([...(e.tabStops ?? []), bodyCol])].sort((a, b) => a - b);
    const right = e.x + e.w;
    const w = Math.max(20, Math.round(right - targetX));
    if (e.x === targetX && e.w === w && e.hang === bodyCol && e.autoW === 'manual' && e.text === text && (e.tabStops ?? []).join(',') === tabStops.join(',')) continue;
    next = updateEl(next, e.id, { x: targetX, w, hang: bodyCol, tabStops, text, autoW: 'manual', wPct: undefined } as never);
  }
  return next;
}
