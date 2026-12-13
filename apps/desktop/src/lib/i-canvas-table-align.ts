/** **表格的一键对齐**（用户口径 2026-10-19：「试卷的各种对齐」）。
 *
 *  这一份只做**整表级**的三件事，不碰单元格里的文字排版（那由 `cell.align` / `valign` 管）：
 *  · 列宽均分：`colW` 全写 1，并清掉逐行那一份（不齐的行会按旧比例画出参差）；
 *  · 表头行居中：首行的格子水平/垂直都居中；
 *  · 数字列右对齐：整列都是数字（含千分位、小数点、百分号）的列，格子改成靠右。
 *
 *  都是**纯函数**：返回 `updateEl` 能直接吃的那几位；没变化时由调用方按对象身份判断。
 */
import { plainOf } from './i-canvas-rich';
import { autoWidthOf } from './i-canvas-text-flow';
import { colsOf, gridOf, padSidesOf } from './i-canvas-table';
import type { ICanvasFlowAlign, ICanvasTableEl, ICanvasTextEl } from './i-canvas-model';

/** 列宽均分（整表一份比例；逐行列宽清掉）。 */
export function equalizeTableColumns(el: ICanvasTableEl): { colW: number[]; colWByRow: undefined } {
  return { colW: Array.from({ length: colsOf(el) }, () => 1), colWByRow: undefined };
}

/** **按内容分列宽**：每列取「这一列所有格子里最宽的那个内容 + 内边距」，
 *  写成 `colW` 的比例（总宽仍由表宽定），并清掉逐行列宽。
 *  ⚠️ 跨列格按 `cs` 均摊到所跨的列；量不出来（空列）给一个最小宽。 */
export function fitTableColumns(el: ICanvasTableEl): { colW: number[]; colWByRow: undefined } {
  const cols = colsOf(el);
  const desired = Array.from({ length: cols }, () => 0);
  for (const row of gridOf(el)) {
    row.forEach((cell, c) => {
      if (!cell) return;
      const pad = padSidesOf(el, cell);
      let content = 0;
      for (const k of cell.children) {
        const w = k.kind === 'text'
          ? autoWidthOf(k as ICanvasTextEl, 10000) ?? k.w
          : k.w;
        content = Math.max(content, w);
      }
      if (!cell.children.length) content = 0;
      const span = Math.max(1, Math.min(cols - c, Math.round(Number(cell.cs ?? 1) || 1)));
      const need = (content + pad.l + pad.r) / span;
      for (let i = 0; i < span && c + i < cols; i += 1) desired[c + i] = Math.max(desired[c + i]!, need);
    });
  }
  const min = 8;
  const ratios = desired.map((v) => Math.max(min, Math.round(v)));
  return { colW: ratios, colWByRow: undefined };
}

/** 表头行（首行）水平/垂直都居中。 */
export function centerTableHeader(el: ICanvasTableEl): { grid: ICanvasTableEl['grid'] } {
  const grid = el.grid.map((row, r) =>
    row?.map((cell) => (cell && r === 0 ? { ...cell, align: 'center' as const, valign: 'center' as const } : cell)),
  );
  return { grid };
}

/** 一格里的纯文字（多个文字子件按件序接起来）。 */
function cellPlain(cell: { children: { kind: string }[] } | null): string {
  if (!cell) return '';
  return (cell.children as { kind: string; text?: string }[])
    .filter((k) => k.kind === 'text')
    .map((k) => plainOf(String((k as ICanvasTextEl).text ?? '')))
    .join(' ')
    .trim();
}

/** **整列都是数字**的列改成靠右（`start|end`；`end` = 右）。
 *  空格子不算反例；一列里一个非数字的文字都没有 ⇒ 不算数字列。 */
export function alignNumericColumns(el: ICanvasTableEl, align: ICanvasFlowAlign = 'end'): { grid: ICanvasTableEl['grid'] } {
  const cols = colsOf(el);
  const grid = gridOf(el);
  const numeric = Array.from({ length: cols }, (_, c) => {
    const check = (rows: typeof grid) => {
      let saw = false;
      for (const row of rows) {
        const text = cellPlain(row[c] ?? null);
        if (!text) continue;
        saw = true;
        if (!/^[-+]?\d[\d,，]*(?:\.\d+)?%?$/.test(text)) return false;
      }
      return saw;
    };
    // 首行通常是表头（「金额」这种文字）：整列含首行不全是数字时，去掉首行再试一次
    if (check(grid)) return { on: true, from: 0 };
    if (grid.length > 1 && check(grid.slice(1))) return { on: true, from: 1 };
    return { on: false, from: 0 };
  });
  return {
    grid: el.grid.map((row, r) =>
      row?.map((cell, c) => (cell && numeric[c]!.on && r >= numeric[c]!.from ? { ...cell, align } : cell)),
    ),
  };
}
