/** **图片 / 表格的批量整理**（用户口径 2026-10-18：「图片/表格批量处理」）。
 *
 *  两件事都只改模型里已有的字段，几何与尺寸由下一趟 `reflow` 落：
 *
 *  · {@link fitImagesToContent}：**超出版心的图片按比例缩回版心**（小图一个字节不动）。
 *    识别出来的插图框常常按原图像素给，宽过纸面；用户手拖过的那几件也不会被碰 ——
 *    只认「宽 > 版心宽」这一个条件。
 *  · {@link styleTables}：选中表格的**框线开关 / 格内容居中**。OCR 导进来的表格没有
 *    `border`，选项表又本来就不该有框线 —— 所以这里**只作用于选中的表**，不做全表一刀切。
 *
 *  **没变就返回同一个 `model`**（上层据此不进撤销栈、不写盘）。
 */
import { findEl, geometryOfPage, updateEl } from './i-canvas-doc';
import { defaultTableBorder } from './i-canvas-table';
import type { ICanvasDocModel, ICanvasEl, ICanvasTableEl, ICanvasTextEl } from './i-canvas-model';

/** 只处理**页面级**的图片：格子里的坐标是相对那一格的，按页面版心缩会缩错。 */
function topLevelOf(model: ICanvasDocModel, id: string): ICanvasEl | undefined {
  return model.elements.find((e) => e.id === id);
}

/** **图片适应版心**：只缩不放大，保持原比例。`w`/`h` 一起钉成手工尺寸，
 *  否则下一趟排版器会把「撑满/适应内容」重新算回去。 */
export function fitImagesToContent(model: ICanvasDocModel, ids: readonly string[]): ICanvasDocModel {
  let next = model;
  for (const id of ids) {
    const el = topLevelOf(next, id);
    if (!el || el.kind !== 'image') continue;
    const geo = geometryOfPage(next, el.page);
    const contentW = Math.max(1, geo.contentW);
    if (el.w <= contentW + 0.5) continue;
    const scale = contentW / el.w;
    const w = Math.round(contentW);
    const h = Math.max(1, Math.round(el.h * scale));
    const left = geo.margin.left;
    const x = Math.round(Math.min(Math.max(el.x, left), left + contentW - w));
    next = updateEl(next, id, {
      x,
      w,
      h,
      autoW: 'manual',
      autoH: 'manual',
      wPct: undefined,
      hPct: undefined,
    } as never);
  }
  return next;
}

/** 表格批量动作。 */
export type ICanvasTableAction = 'borderOn' | 'borderOff' | 'centerCells';

/** **选中表格的框线 / 格内容对齐**。
 *
 *  · `borderOn` / `borderOff`：写/删表格的 `border`（缺省样式与新建表格那一份同源）。
 *  · `centerCells`：把格里**直接放着的文字**改成居中；图片、公式、嵌套表格不动。
 *
 *  只作用于 `ids` 里**是表格**的那几件；找不到 / 不是表格的 id 静默跳过。 */
export function styleTables(
  model: ICanvasDocModel,
  ids: readonly string[],
  action: ICanvasTableAction,
): ICanvasDocModel {
  let next = model;
  for (const id of ids) {
    const el = findEl(next, id);
    if (!el || el.kind !== 'table') continue;
    const table = el as ICanvasTableEl;

    if (action === 'borderOn') {
      if (table.border) continue;
      next = updateEl(next, id, { border: defaultTableBorder() } as never);
      continue;
    }
    if (action === 'borderOff') {
      if (!table.border) continue;
      next = updateEl(next, id, { border: undefined } as never);
      continue;
    }

    let changed = false;
    const grid = table.grid.map((row) =>
      row.map((cell) => {
        if (!cell) return cell;
        let cellChanged = false;
        const children = cell.children.map((kid) => {
          if (kid.kind !== 'text') return kid;
          const text = kid as ICanvasTextEl;
          if (text.align === 'center') return kid;
          cellChanged = true;
          return { ...text, align: 'center' } as ICanvasEl;
        });
        if (!cellChanged) return cell;
        changed = true;
        return { ...cell, children };
      }),
    );
    if (changed) next = updateEl(next, id, { grid } as never);
  }
  return next;
}
