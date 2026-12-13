/** **表格结构**的钉子：加/删行列 · 合并/拆分 · 选区与按格改排布 · 摊平（`flatCellKidsOf`）。
 *
 *  用户口径 2026-10-10：「删除容器，增强表格：让表格可以支持嵌套，也可以放其它元素，
 *  支持合并单元格，支持设置边框等，这样就可以完全取代容器而且更加好用」。
 *  这几支函数是**加行加列 / 合并拆分**在模型层的**唯一**实现（右栏那张卡只是调它们），
 *  而它们此前**一条测试都没有** —— 合并尤其阴：错了不会报错，只会在导出件里少一格、
 *  或者把内容悄悄丢掉。
 *  ⚠️ 从前这里还有一档「边框 —— 整表一套」：用户 2026-10-10 后来改成「把表格改成布局，
 *  只显示虚线不需要实际线框」，`border` 字段与那整套边框机器一并删了，那一档也跟着删。
 *
 *  ⚠️ 这一份钉的是**结构**（谁跨几格、谁被盖住、`colW` 跟不跟着走）；
 *  排版（格里的件排成什么样）在 `i-canvas-cell-layout.spec.ts`，页面那一层在 `i-canvas-flow.spec.ts`。
 */

import { describe, expect, it } from 'vitest';
import { lockCornerBox } from './i-canvas-snap';
import { newElement } from './i-canvas-doc';
import {
  barPieces,
  I_CANVAS_TABLE_PRESETS,
  TABLE_DEFAULT_PAD,
  TABLE_MIN_ROW_H,
  addCol,
  addRow,
  anchorsOfRanges,
  asOneRect,
  baseRowHeightsOf,
  cellCountOfRanges,
  cellAtPoint,
  cellAlignOf,
  cellBorderOverrideOf,
  cellBoxOf,
  cellContentOffset,
  cellFreeOf,
  cellEdgesOf,
  cellSideLinesOf,
  cellNeedH,
  collapsedColWidths,
  coalesceRanges,
  colWidthPatch,
  colWidthsOf,
  colWidthsOfRow,
  colsOf,
  csOf,
  diagInkOf,
  diagOf,
  drawnEdgesOf,
  edgeLineOf,
  fillHRowsOf,
  flatCellKidsOf,
  frameResizeFloor,
  frameResizePatch,
  gridOf,
  hasCellPaint,
  lineOf,
  mergeRect,
  newCell,
  normRange,
  normRanges,
  padSidesOf,
  patchCells,
  patchCellsIn,
  percentagesAfterEdit,
  rangesHave,
  removeCol,
  removeRow,
  reorientTable,
  rowHeightPatch,
  rowHeightsOf,
  rowPxForPct,
  rowsOf,
  rowsOfRanges,
  colsOfRanges,
  rsOf,
  selectionBoxOf,
  setCellSides,
  setTableBorderPreset,
  splitAt,
  splitTableByRows,
  tableBorderPresetOf,
  tableBoxes,
  toggleCellRange,
} from './i-canvas-table';
import type {
  ICanvasCell,
  ICanvasEl,
  ICanvasFlowAlign,
  ICanvasTableBorder,
  ICanvasTableEl,
  ICanvasTableLine,
} from './i-canvas-model';
import type { ICanvasCellRange } from './i-canvas-table';

/** 一张 `rows × cols` 的全空格表（`w` 给死 400 —— 几何那几支要按它算）。
 *  🔴 **这一份 fixture 是 2026-10-10 那一版的老表：一条线都没有**（存量 `.ick` 就长这样）——
 *  所以把那个键**删掉**（不是写 `border: undefined`：那会留一个真键，仓库口径是「清除用删空字段」）。
 *  ⚠️ `newElement('table')` 自 2026-10-11 起**自带「网格」边框**（新插的表像 Word 的缺省表）,
 *  而要边框的用例自己会写 `border` ⇒ 缺省这一份保持「没有」最省事，也不会把
 *  「老表一个字节都不吐」那几条判据悄悄改成别的意思。 */
function tbl(cols: number, rows: number): ICanvasTableEl {
  const t = newElement('table', 0, 0, 0, { w: 400, h: 0 } as never) as ICanvasTableEl;
  delete t.border;
  return {
    ...t,
    cols,
    grid: Array.from({ length: rows }, () => Array.from({ length: cols }, () => newCell())),
  };
}

/** 一个文字件（格里的件坐标**相对那一格**）。 */
const kid = (x: number, y: number, h = 20): ICanvasEl => newElement('text', 0, x, y, { w: 60, h, text: `k${x},${y}` } as never);

/** **形状读数**：每格写 `跨列x跨行`，被盖住的位置写 `.` —— 合并那几支全靠它一眼看清。
 *  （逐格 `toEqual` 也能钉，但 `2x1 . / 1x1 1x1` 这种一眼就知道对不对。） */
function shape(t: ICanvasTableEl): string {
  return gridOf(t)
    .map((row) => row.map((c) => (c ? `${csOf(c)}x${rsOf(c)}` : '.')).join(' '))
    .join(' / ');
}

/** 第 `r,c` 格里的件（被盖住的位置返回 `null`）。 */
const cellAt = (t: ICanvasTableEl, r: number, c: number): ICanvasCell | null => gridOf(t)[r]?.[c] ?? null;

/** 往格子里放件。🔴 **必须整份重造 `grid`**：`gridOf` 每次都给一个**新数组**（那是它的归一化产物），
 *  在它的返回值上赋值改的是那个临时数组 —— 模型一格没动，而用例会**假装通过**（空格子也算对）。 */
function putKids(t: ICanvasTableEl, at: Array<[number, number, ICanvasEl[]]>): ICanvasTableEl {
  const grid = gridOf(t).map((row) => [...row]);
  for (const [r, c, kids] of at) grid[r][c] = { ...(grid[r][c] as ICanvasCell), children: kids };
  return { ...t, grid };
}

describe('加 / 删行列 —— 结构跟着走的那几条', () => {
  it('插一行（`at` 在中间）：行数 +1、那一行是空的，别的行一件不动', () => {
    const t = addRow(tbl(2, 2), 1);
    expect(rowsOf(t)).toBe(3);
    expect(shape(t)).toBe('1x1 1x1 / 1x1 1x1 / 1x1 1x1');
  });

  it('🔴 跨过插入线的合并格**跟着长一行**（不然那条合并会被新行从中间劈开）', () => {
    // 1 列 2 行的表，(0,0) 竖着合并整列 ⇒ 在 at=1 插一行正好插进那条合并中间
    const merged = mergeRect(tbl(1, 2), 0, 0, 1, 0);
    expect(shape(merged)).toBe('1x2 / .');
    const t = addRow(merged, 1);
    expect(shape(t)).toBe('1x3 / . / .'); // 锚点长到 3，新行那格顺手被它盖住
  });

  it('🔴 只剩一行时**不删**（删光的表画不出来）——返回的是**同一个对象**（不白记一次撤销）', () => {
    const t = tbl(2, 1);
    expect(removeRow(t, 0)).toBe(t);
  });

  it('删一行：那一行的件跟着走（撤销能退回来），下一行的件**一件不动**', () => {
    const t = putKids(tbl(1, 2), [[0, 0, [kid(0, 0)]], [1, 0, [kid(0, 1)]]]);
    const out = removeRow(t, 0);
    expect(rowsOf(out)).toBe(1);
    expect(cellAt(out, 0, 0)?.children.map((k) => (k as { text?: string }).text)).toEqual(['k0,1']);
  });

  it('删掉合并**跨过**的那一行：锚点缩一行；缩到 1 时 `rs` 这一格**直接删掉**（不留 `rs: 1` 的噪声）', () => {
    const t = mergeRect(tbl(1, 3), 0, 0, 2, 0); // 跨 3 行
    const a = removeRow(t, 1);
    expect(shape(a)).toBe('1x2 / .');
    const b = removeRow(a, 1);
    expect(shape(b)).toBe('1x1');
    expect('rs' in (cellAt(b, 0, 0) as ICanvasCell)).toBe(false);
  });

  it('插一列：列数 +1、每行都长一格', () => {
    const t = addCol(tbl(2, 2), 1);
    expect(colsOf(t)).toBe(3);
    expect(shape(t)).toBe('1x1 1x1 1x1 / 1x1 1x1 1x1');
  });

  it('列宽**跟着走**：插列插一个平均值、删列把那一项去掉（不这么做，列宽整体错一位）', () => {
    const t: ICanvasTableEl = { ...tbl(2, 1), colW: [1, 3] };
    const added = addCol(t, 1);
    expect(added.colW).toEqual([1, 2, 3]);
    expect(removeCol(added, 1).colW).toEqual([1, 3]);
  });

  it('表里没有 `colW` 时**不凭空造一个**（缺省 = 均分，造出来就是往老文件里写噪声）', () => {
    expect(addCol(tbl(2, 1), 1).colW).toBeUndefined();
    expect(removeCol(tbl(2, 1), 1).colW).toBeUndefined();
  });

  it('只剩一列时不删', () => {
    const t = tbl(1, 2);
    expect(removeCol(t, 0)).toBe(t);
  });
});

describe('合并 / 拆分', () => {
  it('2×2 全并成一格：其他三个位置变 `null`，锚点带 `cs`/`rs`', () => {
    const t = mergeRect(tbl(2, 2), 0, 0, 1, 1);
    expect(shape(t)).toBe('2x2 . / . .');
  });

  it('🔴 被并进来的件**搬进新格并按坐标平移**（相对新格左上角）—— 不改坐标就是「并完内容全挤在左上角」', () => {
    // 400 宽两列 ⇒ 每列 200：右格原点在 (200, 0)，所以右格那件平移 +200
    const t = putKids(tbl(2, 1), [[0, 0, [kid(0, 0)]], [0, 1, [kid(10, 5)]]]);
    const out = mergeRect(t, 0, 0, 0, 1);
    const kids = cellAt(out, 0, 0)?.children ?? [];
    expect(kids).toHaveLength(2);
    expect(kids.map((k) => [k.x, k.y])).toEqual([[0, 0], [210, 5]]);
  });

  it('🔴 **半进半出**不合（有格子只被矩形切掉一半 ⇒ 那半个「格子」没地方放内容）——返回同一个对象', () => {
    const t = mergeRect(tbl(3, 1), 0, 0, 0, 1); // 先把 (0,0)-(0,1) 并了
    expect(shape(t)).toBe('2x1 . 1x1');
    expect(mergeRect(t, 0, 1, 0, 2)).toBe(t); // 再想把它跟第三格并 —— 切掉了那个 2x1 的一半
  });

  it('一格（1×1）不合，返回同一个对象', () => {
    const t = tbl(2, 2);
    expect(mergeRect(t, 1, 1, 1, 1)).toBe(t);
  });

  it('左上角是**被盖住的空位**时不合（合并得有个主语）', () => {
    const t = mergeRect(tbl(2, 2), 0, 0, 0, 1); // (0,1) 成了空位
    expect(mergeRect(t, 0, 1, 1, 1)).toBe(t);
  });

  it('拆开：跨距回到 1（那一格字段删掉），被盖的位置补**空格子**，件全留在左上那一格', () => {
    const merged = mergeRect(tbl(2, 2), 0, 0, 1, 1);
    const t = splitAt({ ...merged, grid: gridOf(merged).map((row) => [...row]) }, 0, 0);
    expect(shape(t)).toBe('1x1 1x1 / 1x1 1x1');
    expect('cs' in (cellAt(t, 0, 0) as ICanvasCell)).toBe(false);
    expect('rs' in (cellAt(t, 0, 0) as ICanvasCell)).toBe(false);
  });

  it('本来就没合并的一格：拆它返回同一个对象', () => {
    const t = tbl(2, 2);
    expect(splitAt(t, 1, 1)).toBe(t);
  });
});

describe('格选区 —— 「格内容」那张卡与拖放共用的那一套', () => {
  it('normRange：**反着拖**（右下往左上）也摆正', () => {
    expect(normRange(tbl(3, 3), { r0: 2, c0: 2, r1: 0, c1: 1 })).toEqual({ r0: 0, c0: 1, r1: 2, c1: 2 });
  });

  it('🔴 normRange 把角标**夹到表内**（删完行列之后旧选区还在界面上，不夹就会取到 `undefined` 那一格）', () => {
    expect(normRange(tbl(2, 2), { r0: 0, c0: 0, r1: 9, c1: 9 })).toEqual({ r0: 0, c0: 0, r1: 1, c1: 1 });
    expect(normRange(tbl(2, 2), { r0: -3, c0: -3, r1: 0, c1: 0 })).toEqual({ r0: 0, c0: 0, r1: 0, c1: 0 });
  });

  it('patchCells：选区内每一格都改到（选区外的**一件不动**）', () => {
    const t = tbl(3, 2);
    const out = patchCells(t, { r0: 0, c0: 1, r1: 0, c1: 2 }, { layout: 'row', cols: 2 });
    expect(cellAt(out, 0, 1)?.layout).toBe('row');
    expect(cellAt(out, 0, 2)?.cols).toBe(2);
    expect(cellAt(out, 0, 0)?.layout).toBeUndefined();
    expect(cellAt(out, 1, 1)?.layout).toBeUndefined();
  });

  it('🔴 传 `undefined` = **把那一格删掉**（不是留一个值为 `undefined` 的真键）—— 右栏那颗输入框清空时走这条', () => {
    const t = patchCells(tbl(2, 1), { r0: 0, c0: 0, r1: 0, c1: 0 }, { pad: 8 });
    expect(cellAt(t, 0, 0)?.pad).toBe(8);
    const back = patchCells(t, { r0: 0, c0: 0, r1: 0, c1: 0 }, { pad: undefined });
    expect('pad' in (cellAt(back, 0, 0) as ICanvasCell)).toBe(false);
  });

  it('🔴 被合并盖住的位置**跳过**（那不是一格，改它没有主语）；锚点仍然改到', () => {
    const merged = mergeRect(tbl(2, 1), 0, 0, 0, 1);
    const out = patchCells({ ...merged, grid: gridOf(merged).map((row) => [...row]) }, { r0: 0, c0: 0, r1: 0, c1: 1 }, { align: 'center' });
    expect(cellAt(out, 0, 0)?.align).toBe('center');
    expect(cellAt(out, 0, 1)).toBeNull();
  });

  it('选区里一个锚点都没有（理论上到不了，靠 normRange 兜底）⇒ 返回**同一个对象**', () => {
    const t = tbl(2, 2);
    // 越界到表外、夹回来之后仍然落在表内 —— 所以这里用「表只有被盖住的格」这种极端形状来验：
    // 1×1 的表，唯一那一格被自己盖住是不可能的，改用「空的 grid」那一档（脏数据）
    const broken = { ...t, grid: [[null]] as (ICanvasCell | null)[][] };
    expect(patchCells(broken, { r0: 0, c0: 0, r1: 0, c1: 0 }, { align: 'center' })).toBe(broken);
  });
});

/** **画布上那个格选中框盖多大** —— 用户口径 2026-10-10「合并的选中框视觉也要整跨」。
 *
 *  一格是 200×24（`tbl` 的 `w` 400、两列 ⇒ 每列 200；空格子 ⇒ `TABLE_MIN_ROW_H` 24）。 */
describe('格选中框：合并格**整跨**一起框住', () => {
  it('🔴 **没有合并**时它 = 按角标算的那个矩形（老文件的表现一格不变）', () => {
    expect(selectionBoxOf(tbl(2, 2), { r0: 0, c0: 0, r1: 0, c1: 0 })).toEqual({ x: 0, y: 0, w: 200, h: 24 });
    expect(selectionBoxOf(tbl(2, 2), { r0: 0, c0: 1, r1: 1, c1: 1 })).toEqual({ x: 200, y: 0, w: 200, h: 48 });
    expect(selectionBoxOf(tbl(2, 2), { r0: 0, c0: 0, r1: 1, c1: 1 })).toEqual({ x: 0, y: 0, w: 400, h: 48 });
  });

  it('🔴 **横向**合并 2 格 ⇒ 框盖住**两列**（只按角标算的话只有 200 宽 —— 屏幕上像「只选了半格」）', () => {
    const wide = mergeRect(tbl(2, 2), 0, 0, 0, 1);
    expect(selectionBoxOf(wide, { r0: 0, c0: 0, r1: 0, c1: 0 })).toEqual({ x: 0, y: 0, w: 400, h: 24 });
    // 右栏那张卡改的本来就是这个锚点一格（`patchCells`）：框与它对齐才对得上
    // 阴性对照：把 `selectionBoxOf` 退回 `cellBoxOf(el, r0, c0, 1, 1)` ⇒ 上面这一条当场红（w 变 200）
  });

  it('🔴 **纵向**合并 2 行 ⇒ 盖住**两行**（同理），且框跟着合并的**那一侧**长', () => {
    const tall = mergeRect(tbl(2, 2), 0, 0, 1, 0);
    expect(selectionBoxOf(tall, { r0: 0, c0: 0, r1: 0, c1: 0 })).toEqual({ x: 0, y: 0, w: 200, h: 48 });
    // 同一张表里选**没合并**的那一列：还是原样一格
    expect(selectionBoxOf(tall, { r0: 0, c0: 1, r1: 0, c1: 1 })).toEqual({ x: 200, y: 0, w: 200, h: 24 });
  });

  it('🔴 判据是「**相交**」不是「起点落在选区内」：拖选合并格的**后半截**也整格亮起来', () => {
    const wide = mergeRect(tbl(2, 1), 0, 0, 0, 1); // 一行两列全并成一格
    expect(selectionBoxOf(wide, { r0: 0, c0: 1, r1: 0, c1: 1 })).toEqual({ x: 0, y: 0, w: 400, h: 24 });
    // 阴性对照：改成「锚点自己在不在框里」（`b.r === r0 && b.c === c0` 那种写法）⇒ 这里返回 `null`，
    // 屏幕上表现为**框整个不画**（拖选合并格的右半边时选中框消失）。
  });

  it('🔴 一个锚点都没有 ⇒ `null`（不画框；返回一个 `Infinity` 的框会把整页的层搞乱）', () => {
    const broken = { ...tbl(2, 2), grid: [[null, null], [null, null]] as (ICanvasCell | null)[][] };
    expect(selectionBoxOf(broken, { r0: 0, c0: 0, r1: 0, c1: 0 })).toBeNull();
  });

  it('🔴 表很大也**不炸栈**（逐格累加，不是 `Math.min(...arr)`：几万个实参会把调用栈打穿）', () => {
    const big = tbl(300, 300); // 9 万格
    const box = selectionBoxOf(big, { r0: 0, c0: 0, r1: 299, c1: 299 });
    expect(box).toEqual({ x: 0, y: 0, w: 400, h: 300 * TABLE_MIN_ROW_H });
  });
});

describe('别把格子的内边距缺省弄丢（`pad` 有两个读它的人）', () => {
  it('缺省内边距就是 `TABLE_DEFAULT_PAD`（排版与量行高必须是同一个数）', () => {
    expect(TABLE_DEFAULT_PAD).toBe(3);
    expect(tbl(1, 1).pad).toBeUndefined(); // 表上没写 = 吃缺省，不是吃 0
  });
});

/** **逐格的垂直对齐**（用户口径 2026-10-10「单元格要支持独立编辑水平和垂直对齐方式，
 *  合并后扣单元格也同理」）。
 *
 *  这一档钉的是**那点富余怎么算**（`cellContentOffset`）：富余 = 格高 − 内容自己要的高，
 *  它是**渲染期的派生量** —— 🔴 一写进 `children` 的 `y`，`cellNeedH`（`max(y+h)+pad`）
 *  就会把它读成「内容更高」⇒ **行高每存一次盘长一截**（`reflow` 那条幂等断言就是这个的
 *  阴性对照）。所以这里连「模型一个字节都不动」也一起钉住。 */
describe('🔴 垂直对齐 —— 一格内容在格高里的那点富余（派生量，绝不落模型）', () => {
  /** 一行两格：**左格**的内容高 100（行高由它撑起）、**右格**只有 20 ⇒ 富余全在右格。
   *  `v` 给右格的垂直对齐（不给 = 模型里连这个键都没有 = 缺省）。 */
  const rowOf2 = (v?: ICanvasFlowAlign): ICanvasTableEl => {
    const base = putKids({ ...tbl(2, 1) }, [
      [0, 0, [kid(0, TABLE_DEFAULT_PAD, 100)]],
      [0, 1, [kid(0, TABLE_DEFAULT_PAD, 20)]],
    ]);
    if (!v) return base;
    const grid = gridOf(base).map((row) => [...row]);
    grid[0][1] = { ...(grid[0][1] as ICanvasCell), valign: v };
    return { ...base, grid };
  };
  /** 右边那一格的盒子（有富余的那一格）。 */
  const rightBox = (t: ICanvasTableEl) => tableBoxes(t)[0][1];
  /** 右格的富余：格高 − 它自己要的高（100+3 / 20+3 那套算术见 `cellNeedH`）。 */
  const slackOf = (t: ICanvasTableEl) => rightBox(t).h - cellNeedH(t, rightBox(t).cell);

  it('缺省（模型里没写）与 `start` 都是**顶**：一个像素都不挪', () => {
    const t = rowOf2();
    expect(slackOf(t)).toBeGreaterThan(0); // 先证明这一格**真的**有富余（不然下面全是空过）
    expect(cellContentOffset(t, rightBox(t))).toEqual({ x: 0, y: 0 });
    const s = rowOf2('start');
    expect(cellContentOffset(s, rightBox(s))).toEqual({ x: 0, y: 0 });
  });

  it('中：挪**一半**富余（`floor` —— 半个像素不往右挪，两次排版结果一样）', () => {
    const t = rowOf2('center');
    expect(cellContentOffset(t, rightBox(t))).toEqual({ x: 0, y: Math.floor(slackOf(t) / 2) });
  });

  it('底：挪**整个**富余（格子的下缘贴住内容的底线）', () => {
    const t = rowOf2('end');
    expect(cellContentOffset(t, rightBox(t))).toEqual({ x: 0, y: slackOf(t) });
  });

  it('`stretch` 视同 `start`（纵向没有「撑满」这一档：把一件拉满行高只会抻变形）', () => {
    const t = rowOf2('stretch');
    expect(cellContentOffset(t, rightBox(t))).toEqual({ x: 0, y: 0 });
  });

  it('🔴 没有富余时**恒 0**（`end` 也一样）—— 富余是**减出来**的，不是「按对齐方式给的位移」', () => {
    // 一行一格：行高就是它自己要的高 ⇒ 富余 0（这一条挡住「不看富余、直接按 end 往上抬」那种写法，
    // 那种写法在**单格表**上会把内容抬到格子上缘外面去）
    const one = putKids(tbl(1, 1), [[0, 0, [kid(0, TABLE_DEFAULT_PAD, 20)]]]);
    const grid = gridOf(one).map((row) => [...row]);
    grid[0][0] = { ...(grid[0][0] as ICanvasCell), valign: 'end' };
    const t = { ...one, grid };
    expect(cellContentOffset(t, tableBoxes(t)[0][0])).toEqual({ x: 0, y: 0 });
  });

  it('跨行的格子（`rs>1`）：富余按**所跨那几行之和**算（盒子本来就给的是跨距高）', () => {
    // 2×2：(0,0) 竖着合并两行、内容只有 20；(0,1) 高 100 ⇒ 第一行被撑到 106，第二行是地板 24
    const merged = mergeRect(tbl(2, 2), 0, 0, 1, 0);
    const t0 = putKids(merged, [[0, 1, [kid(0, TABLE_DEFAULT_PAD, 100)]]]);
    const grid = gridOf(t0).map((row) => [...row]);
    grid[0][0] = { ...(grid[0][0] as ICanvasCell), children: [kid(0, TABLE_DEFAULT_PAD, 20)], valign: 'end' };
    const t = { ...t0, grid };
    const box = tableBoxes(t)[0][0];
    expect(box.rs).toBe(2);
    expect(box.h).toBe(cellNeedH(t, cellAt(t, 0, 1) as ICanvasCell) + TABLE_MIN_ROW_H);
    expect(cellContentOffset(t, box)).toEqual({ x: 0, y: box.h - cellNeedH(t, box.cell) });
  });

  it('🔴 算它**一个字节都不改模型**（这份偏移是派生的：写回去就是「行高每存一次长一截」）', () => {
    const before = rowOf2('end');
    const snapshot = JSON.stringify(before);
    cellContentOffset(before, rightBox(before));
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it('`patchCells` 能写能删 `valign`（与 `align` 走同一条：`undefined` = 删掉那个键）', () => {
    const t = patchCells(tbl(2, 2), { r0: 0, c0: 0, r1: 0, c1: 0 }, { valign: 'center' });
    expect(cellAt(t, 0, 0)?.valign).toBe('center');
    expect(cellAt(t, 1, 0)?.valign).toBeUndefined(); // 选区外一件不动
    const back = patchCells(t, { r0: 0, c0: 0, r1: 0, c1: 0 }, { valign: undefined });
    expect('valign' in (cellAt(back, 0, 0) as ICanvasCell)).toBe(false);
  });
});

/** **「自由」格里不吃对齐**（用户口径 2026-10-11 第八十二轮：「表格组件，格内容中：设置成自由后
 *  应该要**禁用对齐方式**，**不受对齐方式约束**」；追问定的是「置灰 ＋ **彻底不生效**」）。
 *
 *  🔴 这一族钉的是**判据只有一处**（`cellFreeOf`）：`cellAlignOf` / `cellContentOffset` 两个
 *  函数喂着四条出口（画布渲染、就地编辑框、DOCX 的 `w:jc`/`w:vAlign`、XLSX 的
 *  `ha`/`va`）。少一处就是**画布上不认、导出件里还认**，而且两边都不报错。
 *  ⚠️ **每条都带阴性对照**（同一格、同一个 `align`/`valign`，只把排布从「自由」拨回「竖排」）
 *  —— 没有它的话，「函数恒返回 `undefined`」也能让这一档全绿。 */
describe('🔴 「自由」格里不吃对齐（`cellFreeOf` 一处解析，四条出口共用）', () => {
  /** 一张 1×1 表，那一格带上要量的那两位。`cellLayout` 不给 ⇒ 逐格那一位**压根不写**
   *  （这样才量得出「逐格优先、整表兜底」那条链）。 */
  const one = (opts: { tableLayout?: 'column' | 'row' | 'stack'; cellLayout?: 'column' | 'row' | 'stack'; align?: string; valign?: ICanvasFlowAlign } = {}): ICanvasTableEl => {
    const base = putKids({ ...tbl(1, 1), ...(opts.tableLayout ? { layout: opts.tableLayout } : {}) }, [
      [0, 0, [kid(0, TABLE_DEFAULT_PAD, 20)]],
    ]);
    const grid = gridOf(base).map((row) => [...row]);
    const cell: ICanvasCell = { ...(grid[0][0] as ICanvasCell) };
    if (opts.cellLayout) cell.layout = opts.cellLayout;
    if (opts.align) cell.align = opts.align as never;
    if (opts.valign) cell.valign = opts.valign;
    grid[0][0] = cell;
    return { ...base, grid };
  };
  const box = (t: ICanvasTableEl) => tableBoxes(t)[0][0];

  it('判据本身：缺省/竖排/横排都不是「自由」，逐格那一位**压过**整表', () => {
    // ⚠️ 每一处都**把那一格也传进去**：`cellFreeOf(table, cell)` 少了第二个参数就只看整表
    //    —— 逐格优先那条链在这份用例里才是要钉的东西（五条出口都传了 `cell`/`box.cell`）。
    const at = (t: ICanvasTableEl) => cellFreeOf(t, cellAt(t, 0, 0));
    expect(at(one())).toBe(false); // 逐格没写、整表也没写 ⇒ 缺省 `'column'`
    expect(at(one({ tableLayout: 'stack' }))).toBe(true); // 整表那一位兜底
    expect(at(one({ tableLayout: 'column', cellLayout: 'stack' }))).toBe(true); // 逐格压过整表
    expect(at(one({ tableLayout: 'stack', cellLayout: 'column' }))).toBe(false); // 反向也压得过
    expect(at(one({ tableLayout: 'row' }))).toBe(false); // 横排不是自由
  });

  it('`cellAlignOf`：「自由」格**恒不吐** `text-align`（阴性对照：同一格拨回竖排 ⇒ 照吐）', () => {
    // 阴性对照那半条是**必须的**：只钉「自由 ⇒ undefined」的话，把函数改成恒返回 undefined 也绿。
    const byTable = one({ tableLayout: 'stack' });
    expect(cellAlignOf(byTable, cellAt(byTable, 0, 0))).toBeUndefined();
    const free = one({ cellLayout: 'stack', align: 'center' });
    expect(cellAlignOf(free, cellAt(free, 0, 0))).toBeUndefined();
    const col = one({ cellLayout: 'column', align: 'center' });
    expect(cellAlignOf(col, cellAt(col, 0, 0))).toBe('center');
    const row = one({ tableLayout: 'row', align: 'end' });
    expect(cellAlignOf(row, cellAt(row, 0, 0))).toBe('right');
  });

  it('`cellContentOffset`：「自由」格**恒不挪**（阴性对照：同一格拨回竖排 ⇒ 照挪一整个富余）', () => {
    // 富余从哪来：两格一行、左格内容高 100 把行撑起来，右格只有 20 —— 右格那一位 `valign: 'end'`
    // 在竖排下要挪 `格高 − 内容高`；在自由档下一个像素都不许动。
    const with2 = (layout: 'column' | 'stack'): ICanvasTableEl => {
      const base = putKids({ ...tbl(2, 1) }, [
        [0, 0, [kid(0, TABLE_DEFAULT_PAD, 100)]],
        [0, 1, [kid(0, TABLE_DEFAULT_PAD, 20)]],
      ]);
      const grid = gridOf(base).map((r) => [...r]);
      grid[0][1] = { ...(grid[0][1] as ICanvasCell), layout, valign: 'end' };
      return { ...base, grid };
    };
    const col = with2('column');
    const colBox = tableBoxes(col)[0][1];
    expect(cellContentOffset(col, colBox).y).toBeGreaterThan(0); // 先证明**真的有富余**（不然下面全是空过）
    const free = with2('stack');
    const freeBox = tableBoxes(free)[0][1];
    expect(freeBox.h).toBe(colBox.h); // 两边的几何逐位相同 ⇒ 差的只可能是那一条判据
    expect(cellContentOffset(free, freeBox)).toEqual({ x: 0, y: 0 });
  });

  it('🔴 判据只看**排布**，与 `align`/`valign` 写了什么无关（两档都留着值、只是不生效）', () => {
    // 迁移/面板都不擦这两个字段（「清除用删空字段」只对用户动手那一下成立）——
    // 所以「自由」格里它们**照样躺在模型里**，只是五条出口一个都不读。
    const t = one({ cellLayout: 'stack', align: 'center', valign: 'end' });
    const c = cellAt(t, 0, 0) as ICanvasCell;
    expect(c.align).toBe('center');
    expect(c.valign).toBe('end');
    expect(cellAlignOf(t, c)).toBeUndefined();
    expect(cellContentOffset(t, box(t))).toEqual({ x: 0, y: 0 });
  });
});

/** **摊平**（`flatCellKidsOf`）：格里的件 → 表内坐标。渲染（`tableLayoutHtml`）与
 *  「把件拿出格子」（`moveOutOfCell` / `cellHolding`）两处共用这一份 —— 各算各的必然分家，
 *  而分家的症状（画布上对、拖出来落错地方）**两边都不报错**。所以这里钉的是**每一个数**。 */
describe('🔴 摊平 —— 格里的件 → 表内坐标（两处出口共用这一份）', () => {
  it('坐标 = 格内容区原点 + 件自己的坐标；**顺序＝行序**（从左到右、从上到下）', () => {
    const t = putKids(tbl(2, 2), [
      [0, 0, [kid(5, 7)]],
      [0, 1, [kid(1, 2)]],
      [1, 0, [kid(3, 4)]],
    ]);
    // 表宽 400 ⇒ 两列各 200；第 0 行的高 = 这一行最高的那一格要的高 = 7 + 20 + 3(pad) = 30
    // ⇒ 第 1 行那一格的原点 y 就是 30（下面那条 30 + 4 里的 30 就是它）
    const flat = flatCellKidsOf(t);
    expect(flat.map((p) => [p.x, p.y])).toEqual([
      [5, 7], // 第 0 行第 0 格：格原点 (0,0)
      [1 + 200, 2], // 第 0 行第 1 格：格原点 (200,0)
      [3, 30 + 4], // 第 1 行第 0 格：格原点 (0,30)
    ]);
    expect(flat.map((p) => (p.el as { text?: string }).text)).toEqual(['k5,7', 'k1,2', 'k3,4']);
  });

  it('🔴 带上**这一格的垂直对齐富余**（`cellContentOffset`）：居中挪一半、靠底挪整个', () => {
    const rowOf2 = (v?: ICanvasFlowAlign): ICanvasTableEl => {
      const base = putKids({ ...tbl(2, 1) }, [
        [0, 0, [kid(0, TABLE_DEFAULT_PAD, 100)]],
        [0, 1, [kid(0, TABLE_DEFAULT_PAD, 20)]],
      ]);
      if (!v) return base;
      const grid = gridOf(base).map((row) => [...row]);
      grid[0][1] = { ...(grid[0][1] as ICanvasCell), valign: v };
      return { ...base, grid };
    };
    const rightYOf = (t: ICanvasTableEl) => flatCellKidsOf(t)[1].y;
    const plain = rowOf2();
    const box = tableBoxes(plain)[0][1];
    const slack = box.h - cellNeedH(plain, box.cell);
    expect(slack).toBeGreaterThan(0); // 先证明真有富余（不然下面全是空过）
    expect(rightYOf(plain)).toBe(TABLE_DEFAULT_PAD);
    expect(rightYOf(rowOf2('center'))).toBe(TABLE_DEFAULT_PAD + Math.floor(slack / 2));
    expect(rightYOf(rowOf2('end'))).toBe(TABLE_DEFAULT_PAD + slack);
  });

  it('🔴 **只摊一层**：嵌在格里的表还是它自己那一件（它自己再摊自己的格）', () => {
    const inner = tbl(1, 1);
    const outer = putKids(tbl(1, 1), [[0, 0, [inner as ICanvasEl]]]);
    const flat = flatCellKidsOf(outer);
    expect(flat).toHaveLength(1);
    expect(flat[0].el.kind).toBe('table');
    expect([flat[0].x, flat[0].y]).toEqual([0, 0]);
  });

  it('合并过的格子**只出锚点那一份**（被盖住的位置没有件、也不重复出）', () => {
    const t = putKids(mergeRect(tbl(2, 2), 0, 0, 1, 0), [[0, 0, [kid(1, 1)]]]);
    const flat = flatCellKidsOf(t);
    expect(flat).toHaveLength(1);
    expect([flat[0].x, flat[0].y]).toEqual([1, 1]);
  });

  it('🔴 一个字节都不改模型（纯读）', () => {
    const t = putKids(tbl(2, 1), [[0, 1, [kid(0, TABLE_DEFAULT_PAD, 20)]]]);
    const snapshot = JSON.stringify(t);
    flatCellKidsOf(t);
    expect(JSON.stringify(t)).toBe(snapshot);
  });
});

describe('行高按占比（`rowH`）—— 用户口径 2026-10-10「单元格宽高要支持设置占比行或列」', () => {
  const sumOf = (a: number[]): number => a.reduce((x, y) => x + y, 0);

  it('🔴 **阴性对照**：没设 `rowH` ⇒ 走老路（多出来的那截按内容底的比例摊），且模型里**不多一个键**', () => {
    const t = { ...tbl(2, 2), h: 300 };
    expect(rowHeightsOf(t)).toEqual([150, 150]); // 两行地板一样 ⇒ 富余对半分
    expect('rowH' in t).toBe(false);
  });

  it('设了 `rowH` ⇒ 富余**按占比**分（40:60）', () => {
    const t: ICanvasTableEl = { ...tbl(2, 2), h: 300, rowH: [40, 60] };
    const h = rowHeightsOf(t);
    expect(h).toEqual([120, 180]);
    expect(sumOf(h)).toBe(300);
  });

  it('🔴 **内容地板顶住**：占比算出来比这行内容还矮的行，钉在内容高上，富余让给其余行', () => {
    // 第 0 行放了 200 高的件 ⇒ 这一行至少要 200 + pad
    const t = putKids({ ...tbl(2, 2), h: 300, rowH: [10, 90] }, [[0, 0, [kid(0, 0, 200)]]]);
    const base = baseRowHeightsOf(t);
    expect(base[0]).toBe(200 + TABLE_DEFAULT_PAD);
    const h = rowHeightsOf(t);
    // 第 0 行按占比只有 30 ⇒ 被地板顶回 203；富余全给第 1 行
    expect(h[0]).toBe(base[0]);
    expect(h[1]).toBe(300 - base[0]);
    expect(sumOf(h)).toBe(300);
  });

  it('🔴 **各行之和严格 === 表高**（框与画出来的表永远等大）—— 各种占比/各种高都成立', () => {
    for (const want of [49, 100, 137, 300, 501]) {
      for (const rowH of [[1, 1], [40, 60], [1, 2, 3], [0, 5], [7, 0, 1]]) {
        const rows = rowH.length;
        const t: ICanvasTableEl = { ...tbl(2, rows), h: want, rowH };
        const h = rowHeightsOf(t);
        const base = baseRowHeightsOf(t);
        expect(sumOf(h)).toBe(Math.max(want, sumOf(base)));
        for (let i = 0; i < rows; i += 1) expect(h[i]).toBeGreaterThanOrEqual(base[i]);
      }
    }
  });

  it('长度与行数对不上 ⇒ 当「没设」（与 `colWidthsOf` 对 `colW` 同一条判法）', () => {
    const t: ICanvasTableEl = { ...tbl(2, 2), h: 300, rowH: [40] };
    expect(rowHeightsOf(t)).toEqual([150, 150]);
  });

  it('占比全是 0 ⇒ 也当「没设」（`some(v > 0)` 那条守卫）', () => {
    const t: ICanvasTableEl = { ...tbl(2, 2), h: 300, rowH: [0, 0] };
    expect(rowHeightsOf(t)).toEqual([150, 150]);
  });

  it('🔴 幂等：同一份模型连算两遍，一个数都不动（这一族最怕「每存一次长一截」）', () => {
    const t: ICanvasTableEl = { ...tbl(3, 3), h: 400, rowH: [30, 50, 20] };
    const before = JSON.stringify(t);
    const a = rowHeightsOf(t);
    const b = rowHeightsOf({ ...t, h: sumOf(a) });
    expect(b).toEqual(a);
    expect(JSON.stringify(t)).toBe(before); // 算这一支**一个字节都不改模型**
  });

  it('插一行 ⇒ `rowH` 跟着插平均值（镜像 `addCol` 对 `colW` 那一条）', () => {
    const t = addRow({ ...tbl(2, 2), rowH: [40, 60] }, 1);
    expect(t.rowH).toEqual([40, 50, 60]);
    expect(rowsOf(t)).toBe(3);
  });

  it('删一行 ⇒ `rowH` 跟着删那一条', () => {
    expect(removeRow({ ...tbl(2, 2), rowH: [40, 60] }, 0).rowH).toEqual([60]);
    expect(removeRow({ ...tbl(2, 2), rowH: [40, 60] }, 1).rowH).toEqual([40]);
  });

  it('🔴 **老表不凭空造**：没设过 `rowH` 的表，插行/删行之后仍然没有这个键', () => {
    expect('rowH' in addRow(tbl(2, 2), 1)).toBe(false);
    expect('rowH' in removeRow(tbl(2, 3), 0)).toBe(false);
  });

  it('🔴 长度已经不对的 `rowH`，插行时**不拿它当底**（否则越插越歪）', () => {
    const t = addRow({ ...tbl(2, 2), rowH: [40] }, 1);
    expect(t.rowH).toEqual([40]); // 原样带过去，仍按「没设」处理
  });

  it('加列 / 删列**不碰** `rowH`（行列正交）', () => {
    expect(addCol({ ...tbl(2, 2), rowH: [40, 60] }, 1).rowH).toEqual([40, 60]);
    expect(removeCol({ ...tbl(2, 2), rowH: [40, 60] }, 0).rowH).toEqual([40, 60]);
  });

  /* ---- 画布上**拖行分界线**写进去的那一份（用户口径 2026-10-11「列变宽 / 行变高」）----
     拖动那一支写的是 `{ h: Σrh, rowH: rh }`（`rh` 是一串**像素**，与拖列宽写 `colW = cw` 同一做法）。
     下面三条钉的就是「这么写一定还原得回来」—— 那一支的全部正确性都压在这三条上。 */

  it('🔴 拖行分界线写进去的 `{h: Σrh, rowH: rh}` ⇒ **逐行还原**（写什么画什么，不漂）', () => {
    // 三行、被拖的那一行拉高到 80：rh 逐行 ≥ 各自的内容地板
    const base = baseRowHeightsOf(tbl(2, 3));
    const rh = [base[0], 80, base[2]];
    const t: ICanvasTableEl = { ...tbl(2, 3), h: sumOf(rh), rowH: rh };
    expect(rowHeightsOf(t)).toEqual(rh);
  });

  it('🔴 拖完再拖一次（拿上一次的结果当快照）结果稳定 —— 幂等，且**不改起点数组**', () => {
    const base = baseRowHeightsOf(tbl(2, 3));
    const rh = [base[0], 80, base[2]];
    const once = rowHeightsOf({ ...tbl(2, 3), h: sumOf(rh), rowH: rh });
    const twice = rowHeightsOf({ ...tbl(2, 3), h: sumOf(once), rowH: once });
    expect(twice).toEqual(once);
    expect(rh).toEqual([base[0], 80, base[2]]); // 快照自己一个数都不动（纯函数）
  });

  it('🔴 拖到**内容地板以下**：写进去的再矮也画不出比地板矮的行，且 `Σ === el.h`', () => {
    // 第 0 行塞一个 200 高的件 ⇒ 地板 203；拖拽那一支夹住的正是这个数（`max(base[i], …)`）
    const t0 = putKids({ ...tbl(2, 2), h: 300 }, [[0, 0, [kid(0, 0, 200)]]]);
    const base = baseRowHeightsOf(t0);
    // 就算有人硬写一个比地板小的 `rowH`，画出来也不许低于地板；总高仍然严格等于 `el.h`
    const t: ICanvasTableEl = { ...t0, h: 300, rowH: [1, 1] };
    const h = rowHeightsOf(t);
    expect(h[0]).toBeGreaterThanOrEqual(base[0]);
    expect(sumOf(h)).toBe(300);
  });
});

describe('🔴 撑满**高**住进格子以后，`el.h` 的富余分给谁 —— 用户口径 2026-10-11 第八十四轮「图片的高也要支持撑满」（「是单元格里面的」）', () => {
  const sumOf = (a: number[]): number => a.reduce((x, y) => x + y, 0);
  /** 格里的一个**图片**子件（判据只看 `autoH` 那一位、与型别无关；用图是为了贴真机那一幕）。 */
  const img = (y: number, h: number, seed: Record<string, unknown> = {}): ICanvasEl =>
    newElement('image', 0, 0, y, { w: 380, h, src: 'data:image/png;base64,AA', ...seed } as never);
  /** 三行一格、高 300、**整表内边距 0**（量的是富余分配本身，别把那一圈留白也带进来解释一遍）：
   *  这么一来每一行的 `base` 就等于件自己写的高（都不低于 {@link TABLE_MIN_ROW_H}）。 */
  const pad0: ICanvasTableEl = { ...tbl(1, 3), h: 300, pad: 0 };
  /** 三行各放一件、**第 1 行住着那张图** —— `seed` 决定它是不是「撑满剩余」。 */
  const rows = (seed: Record<string, unknown>): ICanvasTableEl =>
    putKids(pad0, [
      [0, 0, [kid(0, 0, 30)]],
      [1, 0, [img(0, 100, seed)]],
      [2, 0, [kid(0, 0, 70)]],
    ]);
  /** 改动前那条**老路**：富余按**整表** `base` 摊、不看谁撑满 ——
   *  这正是用户看到「一按撑满，其余各行当场塌回内容高」的那一份。拿它当阴性对照。 */
  const noPin = (base: number[], want: number): number[] => {
    const extra = want - sumOf(base);
    const out: number[] = [...base];
    let used = 0;
    for (let i = 0; i < base.length; i += 1) {
      if (i === base.length - 1) {
        out[i] = base[i] + (extra - used);
        break;
      }
      const add = Math.floor((extra * base[i]) / sumOf(base));
      out[i] = base[i] + add;
      used += add;
    }
    return out;
  };

  it('🔴 **阴性对照**：一件撑满的都没有 ⇒ `fillHRowsOf` 全 `false`，`rowHeightsOf` 走**老路**（逐位相同）', () => {
    const t = rows({}); // 没写 `autoH`
    expect(fillHRowsOf(t)).toEqual([false, false, false]);
    expect(baseRowHeightsOf(t)).toEqual([30, 100, 70]);
    // 富余 100 按 `base` 的比例（30:100:70）摊、余数给末行 —— 与改动前逐位相同
    expect(rowHeightsOf(t)).toEqual([45, 150, 105]);
    expect(rowHeightsOf(t)).toEqual(noPin([30, 100, 70], 300));
    expect(sumOf(rowHeightsOf(t))).toBe(300);
  });

  it('🔴 判据只看 `autoH === \'fill\'`（`\'content\'` / `\'manual\'` / 老模型里那个 `true` 都不算）', () => {
    const one = (v: unknown) => fillHRowsOf(rows({ autoH: v }));
    expect(one('fill')).toEqual([false, true, false]);
    expect(one('content')).toEqual([false, false, false]);
    expect(one('manual')).toEqual([false, false, false]);
    expect(one(true)).toEqual([false, false, false]); // 这一位最早是个布尔，读出来是「适应内容」
    expect(one(undefined)).toEqual([false, false, false]);
  });

  it('🔴 只看**高**那一轴：开着 `autoW`（宽撑满）**不进这一档**', () => {
    expect(fillHRowsOf(rows({ autoW: 'fill' }))).toEqual([false, false, false]);
  });

  it('🔴 跨行的格子（`rs > 1`）算进**它所跨的每一行**（它的高本来就是那几行之和）', () => {
    const t = putKids(mergeRect(tbl(1, 3), 0, 0, 1, 0), [[0, 0, [img(0, 100, { autoH: 'fill' })]]]);
    expect(fillHRowsOf(t)).toEqual([true, true, false]);
  });

  it('🔴 **纯读**：这几支一个字节都不改模型', () => {
    const t = rows({ autoH: 'fill' });
    const snapshot = JSON.stringify(t);
    fillHRowsOf(t);
    rowHeightsOf(t);
    expect(JSON.stringify(t)).toBe(snapshot);
  });

  it('🔴 **撑满那一行原位不动**，富余只在其余各行之间分（不再「整张表的富余全被它吃掉」）', () => {
    // 撑满的子件铺满那一格之后，它自己的 `h` 就是**这一行现在的高** ⇒ `base` 也成了这个数
    const t = putKids(pad0, [
      [0, 0, [kid(0, 0, 30)]],
      [1, 0, [img(0, 150, { autoH: 'fill' })]],
      [2, 0, [kid(0, 0, 70)]],
    ]);
    expect(baseRowHeightsOf(t)).toEqual([30, 150, 70]);
    const h = rowHeightsOf(t);
    expect(h[1]).toBe(150); // 这一行由它那一格说了算
    expect([h[0], h[2]]).toEqual([45, 105]); // 富余 50 只在 30:70 之间分
    expect(sumOf(h)).toBe(300);
    // 🔴 阴性对照（**真跑**）：老路按整表 base 摊 ⇒ 撑满那行虚胖到 180、其余两行塌回内容高附近
    expect(noPin([30, 150, 70], 300)).toEqual([36, 180, 84]);
    expect(h).not.toEqual(noPin([30, 150, 70], 300));
  });

  it('🔴 **按下「撑满」那一瞬间版面一格不动**（构造性：撑满那行自己顶出来的那一份，正好补上它让出来的那一份）', () => {
    const before = rows({});
    const hPre = rowHeightsOf(before);
    expect(hPre).toEqual([45, 150, 105]);
    // 「按下撑满」之后：排版器把这张图铺到这一格的内容底边 ⇒ 它自己的 `h` 就是这一行现在的高
    const after = putKids(pad0, [
      [0, 0, [kid(0, 0, 30)]],
      [1, 0, [img(0, hPre[1], { autoH: 'fill' })]],
      [2, 0, [kid(0, 0, 70)]],
    ]);
    expect(rowHeightsOf(after)).toEqual(hPre); // **逐位相同**
  });

  it('🔴 除不尽时**撑满那行严格不动**、其余各行只差取整那一下（|Δ| ≤ 1）', () => {
    const mk = (h1: number, seed: Record<string, unknown>) =>
      putKids(pad0, [[0, 0, [kid(0, 0, 24)]], [1, 0, [img(0, h1, seed)]], [2, 0, [kid(0, 0, 24)]]]);
    const pre = rowHeightsOf(mk(143, {}));
    expect(pre).toEqual([37, 224, 39]); // 富余 109 按 24:143:24 摊，末行吃余数
    const post = rowHeightsOf(mk(pre[1], { autoH: 'fill' }));
    expect(post[1]).toBe(pre[1]);
    expect(Math.abs(post[0] - pre[0])).toBeLessThanOrEqual(1);
    expect(Math.abs(post[2] - pre[2])).toBeLessThanOrEqual(1);
    expect(sumOf(post)).toBe(300);
  });

  it('🔴 **全是**撑满（1×1 那种）⇒ 退回按比例摊（否则富余没人要、`Σ` 对不上 `el.h`）', () => {
    const t = putKids({ ...tbl(1, 1), h: 300, pad: 0 }, [[0, 0, [img(0, 100, { autoH: 'fill' })]]]);
    expect(fillHRowsOf(t)).toEqual([true]);
    expect(rowHeightsOf(t)).toEqual([300]); // 表多高它就多高 —— 这一档「撑满」的意思就是吃掉全部富余
  });

  it('🔴 各种表高下 **`Σ` 恒 === `max(el.h, Σbase)`**，且每行 ≥ 自己的 `base`', () => {
    for (const want of [60, 100, 250, 300, 501]) {
      const t: ICanvasTableEl = { ...rows({ autoH: 'fill' }), h: want };
      const base = baseRowHeightsOf(t);
      const h = rowHeightsOf(t);
      expect(sumOf(h)).toBe(Math.max(want, sumOf(base)));
      for (let i = 0; i < h.length; i += 1) expect(h[i]).toBeGreaterThanOrEqual(base[i]);
    }
  });
});

describe('🔴 逐行列宽（`colWByRow`）—— 用户口径 2026-10-11「只需要拖动选中格子的边框」', () => {
  const sumOf = (a: number[]): number => a.reduce((x, y) => x + y, 0);
  /** 2 列 2 行、宽 400、高 200 ⇒ 规整时两行都是 `[200, 200]`、两行高都是 100 */
  const t2 = (): ICanvasTableEl => ({ ...tbl(2, 2), h: 200 });

  it('🔴 **阴性对照**：没设 `colWByRow` ⇒ 每一行都用整表那份 `colW`，模型里**不多一个键**', () => {
    const t: ICanvasTableEl = { ...t2(), colW: [1, 3] };
    expect(colWidthsOf(t)).toEqual([100, 300]);
    expect(colWidthsOfRow(t, 0)).toEqual(colWidthsOf(t));
    expect(colWidthsOfRow(t, 1)).toEqual(colWidthsOf(t));
    expect('colWByRow' in t).toBe(false);
    // 画出来也一样：两行的盒子逐格相等（存量 `.ick` 一个像素都不动）
    const boxes = tableBoxes(t);
    expect(boxes[0].map((b) => [b.x, b.w])).toEqual(boxes[1].map((b) => [b.x, b.w]));
  });

  it('设了 `colWByRow` ⇒ **只有那一行**按它算，其余行照旧；**每一行各自 `Σ === el.w`**', () => {
    const t: ICanvasTableEl = { ...t2(), colWByRow: [[1, 3], [1, 1]] };
    expect(colWidthsOfRow(t, 0)).toEqual([100, 300]);
    expect(colWidthsOfRow(t, 1)).toEqual([200, 200]);
    for (const r of [0, 1]) expect(sumOf(colWidthsOfRow(t, r))).toBe(400);
    // 整表那一份（右栏「列尺寸」与两个出口问的）不受牵连
    expect(colWidthsOf(t)).toEqual([200, 200]);
  });

  it('🔴 `cellBoxOf` 的缺省走**这一行**那一份：同一个 `c` 在上下两行的 `x` 不同', () => {
    const t: ICanvasTableEl = { ...t2(), colWByRow: [[1, 3], [1, 1]] };
    expect(cellBoxOf(t, 0, 1)).toMatchObject({ x: 100, w: 300 });
    expect(cellBoxOf(t, 1, 1)).toMatchObject({ x: 200, w: 200 });
    expect(cellBoxOf(t, 1, 0, 2)).toMatchObject({ x: 0, w: 400 }); // 跨列按**本行**的宽相加
  });

  it('🔴 `cellAtPoint` **先定行、再拿那一行的宽找列**：同一个 `lx` 在上下两行落在不同的列', () => {
    const t: ICanvasTableEl = { ...t2(), colWByRow: [[1, 3], [1, 1]] };
    // lx=150：第 0 行的分界线在 100（⇒ 第 1 列），第 1 行在 200（⇒ 第 0 列）
    expect(cellAtPoint(t, 150, 10)).toMatchObject({ r: 0, c: 1 });
    expect(cellAtPoint(t, 150, 150)).toMatchObject({ r: 1, c: 0 });
  });

  it('🔴 形状不合法 ⇒ **整份当「没设」**（绝不半信半疑地用一半）', () => {
    const bad: ICanvasTableEl[] = [
      { ...t2(), colWByRow: [[1, 3]] }, // 项数 ≠ 行数
      { ...t2(), colWByRow: [[1, 3], [1]] }, // 某一项长度 ≠ 列数
      { ...t2(), colWByRow: [[1, 3], [1, 1], [1, 1]] }, // 项数多了
    ];
    for (const t of bad) {
      expect(colWidthsOfRow(t, 0)).toEqual([200, 200]);
      expect(colWidthsOfRow(t, 1)).toEqual([200, 200]);
    }
  });

  it('某一行的占比全是 0 ⇒ **只有那一行**回落，别的行不受牵连', () => {
    const t: ICanvasTableEl = { ...t2(), colWByRow: [[0, 0], [1, 3]] };
    expect(colWidthsOfRow(t, 0)).toEqual([200, 200]);
    expect(colWidthsOfRow(t, 1)).toEqual([100, 300]);
  });

  it('🔴 幂等：连算两遍一个数都不动，且**一个字节都不改模型**', () => {
    const t: ICanvasTableEl = { ...t2(), colWByRow: [[1, 3], [2, 1]] };
    const before = JSON.stringify(t);
    const shape1 = tableBoxes(t).map((row) => row.map((b) => [b.x, b.w]));
    expect(tableBoxes(t).map((row) => row.map((b) => [b.x, b.w]))).toEqual(shape1);
    expect(JSON.stringify(t)).toBe(before);
  });

  /* ---- 增删行列的维护（与 `colW` / `rowH` 那两组是镜像）---- */

  it('插行 ⇒ 新行**照抄上一行**那一份（`at = 0` 就抄第 0 行）；删行 ⇒ 去掉那一项', () => {
    const t: ICanvasTableEl = { ...tbl(2, 2), colWByRow: [[1, 3], [2, 2]] };
    expect(addRow(t, 1).colWByRow).toEqual([[1, 3], [1, 3], [2, 2]]);
    expect(addRow(t, 0).colWByRow).toEqual([[1, 3], [1, 3], [2, 2]]);
    expect(rowsOf(addRow(t, 1))).toBe(3);
    expect(removeRow(t, 0).colWByRow).toEqual([[2, 2]]);
    expect(removeRow(t, 1).colWByRow).toEqual([[1, 3]]);
  });

  it('插列 ⇒ **每一行各自**插一个本行平均值；删列 ⇒ 每一行都去掉那一项', () => {
    const t: ICanvasTableEl = { ...tbl(2, 2), colWByRow: [[1, 3], [2, 2]] };
    const added = addCol(t, 1);
    expect(added.cols).toBe(3);
    expect(added.colWByRow).toEqual([[1, 2, 3], [2, 2, 2]]);
    expect(removeCol(added, 1).colWByRow).toEqual([[1, 3], [2, 2]]);
    // 🔴 插/删完每一行仍然与列数对齐（对不上整份会被当「没设」，静默回落 —— 屏幕上什么都不说）
    for (const row of addCol(t, 0).colWByRow as number[][]) expect(row).toHaveLength(3);
    for (const row of removeCol(t, 0).colWByRow as number[][]) expect(row).toHaveLength(1);
  });

  it('🔴 **老表不凭空造**：没设过 `colWByRow` 的表，增删行列之后仍然没有这个键', () => {
    expect('colWByRow' in addRow(tbl(2, 2), 1)).toBe(false);
    expect('colWByRow' in removeRow(tbl(2, 3), 0)).toBe(false);
    expect('colWByRow' in addCol(tbl(2, 2), 1)).toBe(false);
    expect('colWByRow' in removeCol(tbl(2, 2), 0)).toBe(false);
  });

  it('🔴 形状已经不对的 `colWByRow`，增删时**不拿它当底**（原样带过去，仍按「没设」处理）', () => {
    const t: ICanvasTableEl = { ...tbl(2, 2), colWByRow: [[1, 3]] };
    expect(addRow(t, 1).colWByRow).toEqual([[1, 3]]);
    expect(addCol(t, 1).colWByRow).toEqual([[1, 3]]);
    expect(removeCol(t, 0).colWByRow).toEqual([[1, 3]]);
  });

  it('加行/删行**不碰** `colW`；加列/删列**不碰** `rowH`（行列正交，两条镜像一起钉）', () => {
    const t: ICanvasTableEl = { ...tbl(2, 2), colW: [1, 3], rowH: [40, 60] };
    expect(addRow(t, 1).colW).toEqual([1, 3]);
    expect(removeRow(t, 0).colW).toEqual([1, 3]);
    expect(addCol(t, 1).rowH).toEqual([40, 60]);
    expect(removeCol(t, 0).rowH).toEqual([40, 60]);
  });

  it('🔴 跨页拆表：`colWByRow` 与行高占比**同一套切法**（表头那几行跟着克隆到第 2 块起）', () => {
    const per: number[][] = [[1, 3], [1, 1], [2, 2], [3, 1]];
    const t: ICanvasTableEl = { ...tbl(2, 4), y: 100, h: 96, headRows: 1, colWByRow: per };
    const parts = splitTableByRows(t, 60);
    expect(parts.map((p) => rowsOf(p))).toEqual(parts.map((p) => (p.colWByRow as number[][]).length));
    for (const p of parts) for (const row of p.colWByRow as number[][]) expect(row).toHaveLength(2);
    expect(parts.map((p) => p.colWByRow)).toEqual([
      [[1, 3], [1, 1]],
      [[1, 3], [2, 2]], // 第 1 项是克隆的表头
      [[1, 3], [3, 1]],
    ]);
    // 拼起来（去掉每块克隆的那一行表头）就是原表
    const stitched = parts.flatMap((p, i) => (p.colWByRow as number[][]).slice(i === 0 ? 0 : 1));
    expect(stitched).toEqual(per);
  });

  it('🔴 跨页拆表**阴性对照**：没设过的表拆完仍然没有这个键（老表不凭空造）', () => {
    for (const p of splitTableByRows({ ...tbl(2, 4), y: 100, h: 96, headRows: 1 }, 60)) {
      expect('colWByRow' in p).toBe(false);
    }
  });

  /* ---- 拖回原位 ⇒ 逐行那一份**收回去**（用户口径 2026-10-11「重新合成一根」）---- */

  it('🔴 **阴性对照**：没设过 `colWByRow` ⇒ `null`（没有要收回的东西，调用方一个字节都不该动）', () => {
    expect(collapsedColWidths({ ...t2(), colW: [1, 3] })).toBeNull();
    expect(collapsedColWidths(t2())).toBeNull();
  });

  it('🔴 每一行画出来都一样 ⇒ 给出那一份（＝该写进 `colW` 的像素）', () => {
    // 两行的占比写法不同、**画出来一模一样**（[1,3] 与 [2,6] 是同一张表）⇒ 也该收回
    expect(collapsedColWidths({ ...t2(), colWByRow: [[1, 3], [2, 6]] })).toEqual([100, 300]);
    // 三行、全一样（`tbl(2, 3)` 是 2 列 3 行）
    const t3: ICanvasTableEl = { ...tbl(2, 3), colWByRow: [[1, 1], [1, 1], [1, 1]] };
    expect(collapsedColWidths(t3)).toEqual(colWidthsOfRow(t3, 0));
  });

  it('🔴 只要有一行不一样 ⇒ `null`（还留着逐行的：别的行本来就与它不同）', () => {
    expect(collapsedColWidths({ ...t2(), colWByRow: [[1, 3], [1, 1]] })).toBeNull();
    // 差**一个像素**也不行：收回成 `colW` 就是把那一像素抹平（屏幕上那条线会跳一下）
    const t: ICanvasTableEl = { ...t2(), colWByRow: [[200, 200], [201, 199]] };
    expect(colWidthsOfRow(t, 1)).toEqual([201, 199]);
    expect(collapsedColWidths(t)).toBeNull();
  });

  it('🔴 形状不合法（整份当「没设」）⇒ `null` —— **不因为「刚好看着规整」就把它擦掉**', () => {
    expect(collapsedColWidths({ ...t2(), colWByRow: [[1, 1]] })).toBeNull();
  });

  it('🔴 纯读：算它一个字节都不改模型', () => {
    const t: ICanvasTableEl = { ...t2(), colWByRow: [[1, 3], [2, 6]] };
    const before = JSON.stringify(t);
    expect(collapsedColWidths(t)).toEqual([100, 300]);
    expect(JSON.stringify(t)).toBe(before);
  });
});

describe('🔴 拖表格自己的 8 个锚点（`frameResizePatch`）—— 用户口径 2026-10-11「拖拽组件的 8 个锚点只需改变四周单元格的长或宽，当前是整体表格在缩放」', () => {
  const sumOf = (a: number[]): number => a.reduce((x, y) => x + y, 0);
  /** 2 列 2 行、宽 400、高 200 ⇒ 规整时列 `[200, 200]`、行 `[100, 100]` */
  const t2 = (): ICanvasTableEl => ({ ...tbl(2, 2), h: 200 });
  const MIN = 24; // 与编辑器那个 `TABLE_MIN_COL` 同一个数（地板由调用方给，这一族不自己定）
  const e = { x: 1, y: 0 };
  const w = { x: -1, y: 0 };
  const s = { x: 0, y: 1 };
  const n = { x: 0, y: -1 };
  const se = { x: 1, y: 1 };

  it('🔴 **阳性对照**：拖右边（`e`）＋60 ⇒ **只有最后一列**变宽，前面那一列一个像素都不动', () => {
    const t = t2();
    const p = frameResizePatch(t, { x: t.x, y: t.y, w: 460, h: 200 }, e, MIN);
    expect(p.w).toBe(460);
    expect(p.x).toBe(t.x); // 左边不动
    expect(p.colW).toEqual([200, 260]); // 末列 +60，首列照旧
    // 写回模型 ⇒ 画出来就是它（幂等：拖到哪儿就是哪儿）
    expect(colWidthsOf({ ...t, w: p.w, colW: p.colW })).toEqual([200, 260]);
  });

  it('🔴 **核心阴性对照**：列宽本来不等（`colW: [1,3]`）时，**别的列绝不被按比例重摊**', () => {
    const t: ICanvasTableEl = { ...t2(), colW: [1, 3] }; // [100, 300]
    const p = frameResizePatch(t, { x: 0, y: 0, w: 460, h: 200 }, e, MIN);
    expect(p.colW).toEqual([100, 360]);
    // 「整体表格在缩放」长这样：[115, 345] —— 那是只写 `w` 的旧写法摊出来的
    expect(p.colW).not.toEqual([115, 345]);
  });

  it('拖左边（`w`）往右 40：首列 −40、`x` +40，**右边缘守恒**', () => {
    const t = t2();
    const p = frameResizePatch(t, { x: t.x + 40, y: t.y, w: 360, h: 200 }, w, MIN);
    expect(p.w).toBe(360);
    expect(p.x).toBe(t.x + 40);
    expect(p.x + p.w).toBe(t.x + t.w);
    expect(p.colW).toEqual([160, 200]);
  });

  it('拖下边（`s`）＋40：**只有最后一行**变高，上面那行不动、`Σ === h`', () => {
    const t = t2();
    const p = frameResizePatch(t, { x: 0, y: 0, w: 400, h: 240 }, s, MIN);
    expect(p.h).toBe(240);
    expect(p.rowH).toEqual([100, 140]);
    expect(sumOf(p.rowH as number[])).toBe(p.h);
    // 写进去的那一份**就是**画出来的那一份（`rowHeightsOf` 的占比支逐行还原）
    expect(rowHeightsOf({ ...t, h: p.h, rowH: p.rowH })).toEqual([100, 140]);
  });

  it('拖上边（`n`）往下 30：首行变矮、**下边缘守恒**', () => {
    const t = t2();
    const p = frameResizePatch(t, { x: 0, y: t.y + 30, w: 400, h: 170 }, n, MIN);
    expect(p.rowH).toEqual([70, 100]);
    expect(p.h).toBe(170);
    expect(p.y).toBe(t.y + 30);
    expect(p.y + p.h).toBe(t.y + t.h);
  });

  it('四角那颗（`se`）：横竖**各自**只动挨边的那一列 / 那一行', () => {
    const t: ICanvasTableEl = { ...t2(), colW: [1, 3] };
    const p = frameResizePatch(t, { x: 0, y: 0, w: 460, h: 240 }, se, MIN);
    expect(p.colW).toEqual([100, 360]);
    expect(p.rowH).toEqual([100, 140]);
  });

  it('🔴 **夹地板（列）**：末列压到 `minCol` 就停在哪儿 —— **框也跟着停在那一份**，不是手拖到的那个数', () => {
    const t = t2();
    const p = frameResizePatch(t, { x: 0, y: 0, w: 100, h: 200 }, e, MIN); // 手想把它压到 100 宽
    expect(p.colW).toEqual([200, MIN]);
    expect(p.w).toBe(200 + MIN); // 框回正成「首列照旧 + 末列地板」
  });

  it('🔴 **夹地板（行）**：末行压到**内容地板**就停在哪儿 —— 框绝不比内容矮（矮了格里的件就被裁）', () => {
    const t = putKids(t2(), [[1, 0, [kid(0, 0, 60)]]]); // 末行里有件 ⇒ 那一行的内容地板比 24 高
    const base = baseRowHeightsOf(t);
    expect(base[1]).toBeGreaterThan(TABLE_MIN_ROW_H);
    const p = frameResizePatch(t, { x: 0, y: 0, w: 400, h: 20 }, s, MIN);
    expect(p.rowH?.[1]).toBe(base[1]);
    expect(p.h).toBe(sumOf(p.rowH as number[])); // 框 = 各行之和（末行停在地板上，别的行照旧）
    expect(rowHeightsOf({ ...t, h: p.h, rowH: p.rowH })).toEqual(p.rowH);
  });

  it('🔴 逐行的表（`colWByRow`）：**每一行**的末列一起变，整表那份 `colW` 一个字节不动', () => {
    const t: ICanvasTableEl = { ...t2(), colW: [1, 1], colWByRow: [[1, 3], [1, 1]] }; // 行0 [100,300] 行1 [200,200]
    const p = frameResizePatch(t, { x: 0, y: 0, w: 460, h: 200 }, e, MIN);
    expect(p.colWByRow).toEqual([[100, 360], [200, 260]]);
    expect('colW' in p).toBe(false); // 整表那份不动（它只是「以后并回规整」的那个候选）
    const el = { ...t, w: p.w, colWByRow: p.colWByRow };
    expect(colWidthsOfRow(el, 0)).toEqual([100, 360]);
    expect(colWidthsOfRow(el, 1)).toEqual([200, 260]);
    expect(el.colW).toEqual([1, 1]); // 🔴 整表那一份**一个字节不动**（只是以后并回规整的候选）
  });

  it('🔴 **阴性对照**：拖的是竖边 ⇒ 高那一轴**不写键**、`h` 一格不动', () => {
    const t = t2();
    const p = frameResizePatch(t, { x: 0, y: 0, w: 460, h: 200 }, e, MIN);
    expect('rowH' in p).toBe(false);
    expect(p.h).toBe(200);
  });

  it('🔴 **阴性对照**：一列 / 一行的表 ⇒ 那一列 / 那一行自己吃下变化（没有别的列可让）', () => {
    const one = { ...tbl(1, 1), h: 200 };
    const p = frameResizePatch(one, { x: 0, y: 0, w: 460, h: 240 }, se, MIN);
    expect(p.colW).toEqual([460]);
    expect(p.rowH).toEqual([240]);
  });
});

describe('🔴 拖角的**地板**与**比例不漂**（`frameResizeFloor` ＋ `lockCornerBox` ＋ `frameResizePatch`）—— 用户口径 2026-10-11 第八十三轮「所有组件：拖动四个角是需要等比缩放」', () => {
  const sumOf = (a: number[]): number => a.reduce((x, y) => x + y, 0);
  /** 2 列 2 行、宽 400、高 200 ⇒ 列 `[200, 200]`、行 `[100, 100]` */
  const t2 = (): ICanvasTableEl => ({ ...tbl(2, 2), h: 200 });
  const MIN = 24;
  const se = { x: 1, y: 1 } as const; // `lockCornerBox` 的手柄是字面量 0/±1（别的一支容忍 number）
  const drawn = (t: ICanvasTableEl) => ({ w: Math.max(colsOf(t), Math.round(t.w)), h: sumOf(rowHeightsOf(t)) });

  it('`frameResizeFloor` = 挨边那列 / 那行的**地板**（别的列 / 行照旧）', () => {
    const t = t2();
    const f = frameResizeFloor(t, se, MIN);
    expect(f.w).toBe(200 + MIN); // 别的列照旧 200 ＋ 末列的地板 24
    expect(f.h).toBe(100 + TABLE_MIN_ROW_H); // 别的行照旧 100 ＋ 末行的内容地板 24
  });

  it('🔴 框比地板还小 ⇒ `frameResizePatch` 夹到的**就是 `frameResizeFloor` 给的那一份**（同一处地板）', () => {
    const t = t2();
    const f = frameResizeFloor(t, se, MIN);
    expect(frameResizePatch(t, { x: t.x, y: t.y, w: 10, h: 10 }, se, MIN)).toMatchObject({ w: f.w, h: f.h });
    // 反过来：正好给地板那一份 ⇒ 一个字节都不再动（`floor` 是**下界**，不是「目标值」）
    expect(frameResizePatch(t, { x: t.x, y: t.y, w: f.w, h: f.h }, se, MIN)).toMatchObject({ w: f.w, h: f.h });
  });

  it('🔴 **`patch ∘ lock` 恒等**：按比例锁过的框喂进 `frameResizePatch` ⇒ 原样吐回 —— 这才是「比例不漂」真正依赖的那一条', () => {
    const t = t2();
    const base = { x: t.x, y: t.y, ...drawn(t) };
    const floor = frameResizeFloor(t, se, MIN);
    // 横向为主 / 竖向为主 / 往回收 / 一把拖很远 ⇒ 每一档都试
    for (const [dx, dy] of [
      [60, 20],
      [10, 70],
      [-30, -10],
      [200, 5],
    ]) {
      const box = { x: base.x, y: base.y, w: base.w + dx, h: base.h + dy };
      const locked = lockCornerBox(base, box, se, floor);
      const p = frameResizePatch(t, locked, se, MIN);
      // patch 那一夹必须是**恒等**（锁出来的框已在两条轴的地板之上，它无可再夹）
      expect([p.w, p.h]).toEqual([locked.w, locked.h]);
      expect(Math.abs(locked.w / locked.h - base.w / base.h)).toBeLessThan(0.02);
    }
  });

  it('端到端：锁 ＋ 写补丁 ⇒ 挨边那列 / 那行吃到变化，**别的列 / 行逐像素不变**、外框比例守住', () => {
    const t: ICanvasTableEl = { ...t2(), colW: [1, 3] }; // 画出来是 [100, 300]
    const base = { x: t.x, y: t.y, ...drawn(t) };
    const locked = lockCornerBox(base, { x: t.x, y: t.y, w: 460, h: 205 }, se, frameResizeFloor(t, se, MIN));
    const p = frameResizePatch(t, locked, se, MIN);
    expect(p.w).toBe(locked.w);
    expect(p.colW?.[0]).toBe(100); // 🔴 首列一个像素不动（不是按比例重摊成 115 那种）
    expect(p.rowH?.[0]).toBe(100);
    expect(p.colW?.[1]).toBe(locked.w - 100);
    expect(p.rowH?.[1]).toBe(locked.h - 100);
    expect(sumOf(p.colW as number[])).toBe(p.w); // 合计恰好 = 框（幂等：拖到哪儿就是哪儿）
    expect(sumOf(p.rowH as number[])).toBe(p.h);
    expect(Math.abs(p.w / p.h - 2)).toBeLessThan(0.02);
  });

  it('🔴 阴性对照：**边中点**（`e`）不许走等比 —— `lockCornerBox` 原样放行、`h` 一格不动', () => {
    const t = t2();
    const base = { x: t.x, y: t.y, ...drawn(t) };
    const box = { x: base.x, y: base.y, w: 460, h: base.h };
    expect(lockCornerBox(base, box, { x: 1, y: 0 }, frameResizeFloor(t, { x: 1, y: 0 }, MIN))).toBe(box);
    const p = frameResizePatch(t, box, { x: 1, y: 0 }, MIN);
    expect(p.h).toBe(200);
    expect('rowH' in p).toBe(false);
  });
});

describe('🔴 分界线热条给控制点**让一小块**（`barPieces`）—— 用户口径 2026-10-13「行线或列线正好和控制节点对齐时，分不清是拖控制点还是拖行/列线」', () => {
  /** 2 行 2 列、宽 400 高 200 ⇒ 列 `[200,200]`、行 `[100,100]`：那条行线正好落在**左/右中点**
   *  那两颗 `.ice-handle` 上（`w` / `e`），那条列线正好落在**上/下中点**（`n` / `s`）—— 这就是用户报的那一眼。 */
  const T = { x: 100, y: 50, w: 400, h: 200 };
  /** 八个把手那一份（与编辑器 `handleHoles` 同一句算式：百分比 ＋ `HANDLE_SIZE/2` 的半个身位，8×8） */
  const holesOf = (b: { x: number; y: number; w: number; h: number }): { x: number; y: number; w: number; h: number }[] => {
    const out: { x: number; y: number; w: number; h: number }[] = [];
    for (const hx of [-1, 0, 1]) {
      for (const hy of [-1, 0, 1]) {
        if (hx === 0 && hy === 0) continue;
        out.push({ x: b.x + ((hx + 1) / 2) * b.w - 4, y: b.y + ((hy + 1) / 2) * b.h - 4, w: 8, h: 8 });
      }
    }
    return out;
  };

  it('🔴 **阴性对照**：一颗把手都没压在这条线上 ⇒ 原样返回**同一根条**（`pieces[0] === bar`，调用方那一档行内样式逐字照旧）', () => {
    const bar = { x: T.x, y: T.y + 100 - 3, w: T.w, h: 7 }; // 两行表里那根行线
    // 只留**贴着上下沿**那几颗（纵轴上离这根行线一百多像素）⇒ 横轴上够不着
    const topBot = holesOf(T).filter((h) => h.y < T.y + 20 || h.y > T.y + T.h - 20);
    expect(topBot.length).toBe(6); // 上沿三颗 ＋ 下沿三颗
    const out = barPieces(bar, topBot, 'x');
    expect(out.length).toBe(1);
    expect(out[0]).toBe(bar); // 🔴 同一性，不是「值相等」
    // 空洞列表也一样（没选中任何件那一档）
    expect(barPieces(bar, [], 'x')[0]).toBe(bar);
  });

  it('🔴 **两行的表**：行线被左/右中点那两颗把手挖掉两头 ⇒ 中间那一整段照旧拖得动，表框一个像素不动', () => {
    const bar = { x: T.x, y: T.y + 100 - 3, w: T.w, h: 7 };
    const out = barPieces(bar, holesOf(T), 'x');
    expect(out.length).toBe(1); // 两头各挖掉 8px，中间 384px 还是一根
    const p = out[0];
    expect(p.y).toBe(bar.y); // 挖的是**长轴**（横），高度一个像素不动
    expect(p.h).toBe(7);
    expect(p.x).toBe(T.x + 4); // 左边让出半颗把手（8×8 骑在中点 ⇒ 条里只剩 4px）
    expect(p.w).toBe(400 - 8);
    // 🔴 **切出来的段不改变手势语义**：段仍然落在整根条的范围内（调用方照原样贴 `data-rowhand`）
    expect(p.x).toBeGreaterThanOrEqual(bar.x);
    expect(p.x + p.w).toBeLessThanOrEqual(bar.x + bar.w);
  });

  it('🔴 **两列的表**：列线被上/下中点那两颗挖掉两头（纵轴那一份，与行线逐条对称）', () => {
    const bar = { x: T.x + 200 - 3, y: T.y, w: 7, h: T.h };
    const out = barPieces(bar, holesOf(T), 'y');
    expect(out.length).toBe(1);
    expect(out[0].x).toBe(bar.x); // 挖的是长轴（纵），宽度不动
    expect(out[0].w).toBe(7);
    expect(out[0].y).toBe(T.y + 4);
    expect(out[0].h).toBe(200 - 8);
  });

  it('🔴 **挖穿了就是 0 段**：短条整根被一颗把手盖住 ⇒ 一段都不画（留着只会误导「这儿能拖线」）', () => {
    const bar = { x: T.x, y: T.y + 100 - 3, w: T.w, h: 7 };
    // 一颗足够长（横轴上盖住整条）的洞 ⇒ 4 + 4 两段都短过 `BAR_MIN`
    const out = barPieces(bar, [{ x: T.x - 10, y: bar.y - 1, w: T.w + 20, h: 9 }], 'x');
    expect(out).toEqual([]);
  });

  it('🔴 **中间那颗洞一挖两段**（三列表里那两颗 `w` / `e` 之外的把手落在中间边界上时的情形）：两段都够长就各留一段', () => {
    const bar = { x: T.x, y: T.y + 100 - 3, w: T.w, h: 7 };
    const out = barPieces(bar, [{ x: T.x + 200 - 4, y: bar.y - 1, w: 8, h: 9 }], 'x');
    expect(out.length).toBe(2);
    expect(out[0]).toEqual({ x: T.x, y: bar.y, w: 196, h: 7 });
    expect(out[1]).toEqual({ x: T.x + 204, y: bar.y, w: 196, h: 7 });
  });

  it('🔴 两颗把手**挨得近**（缝比 `BAR_MIN` 还短）⇒ 中间那条缝也一起消失，屏幕上只有一个宽一点的缺口', () => {
    const bar = { x: T.x, y: T.y + 100 - 3, w: T.w, h: 7 };
    const out = barPieces(bar, [
      { x: T.x + 200, y: bar.y - 1, w: 8, h: 9 },
      { x: T.x + 212, y: bar.y - 1, w: 8, h: 9 }, // 与上一颗差 4px 缝
    ], 'x');
    // 🔴 **一条按不中的碎片都不许留**：那 4px 缝短过 `BAR_MIN` ⇒ 不画
    expect(out.every((p) => p.w >= 8)).toBe(true);
    expect(out).toEqual([
      { x: T.x, y: bar.y, w: 200, h: 7 },
      { x: T.x + 220, y: bar.y, w: 180, h: 7 },
    ]);
  });

  it('⚠️ 横轴上够不着的洞**一个像素都不切**（上下别的边界线上那些把手不许影响这一根）', () => {
    const bar = { x: T.x, y: T.y + 100 - 3, w: T.w, h: 7 };
    // 洞在纵轴上离得很远（比如表格顶端那两颗角把手）⇒ 长轴上一刀不切
    const out = barPieces(bar, [{ x: T.x + 200 - 4, y: T.y - 100, w: 8, h: 8 }], 'x');
    expect(out.length).toBe(1);
    expect(out[0]).toBe(bar);
  });

  it('⚠️ 洞**越出条外**的那一截按条夹住（半颗把手压在线上也一样挖到条头）', () => {
    const bar = { x: T.x, y: T.y + 100 - 3, w: T.w, h: 7 };
    // 洞从条左边 100px 外开始、只压到条里 50px ⇒ 挖掉的是 `[条头, 条头+50]`
    const out = barPieces(bar, [{ x: T.x - 100, y: bar.y - 1, w: 150, h: 9 }], 'x');
    expect(out.length).toBe(1);
    expect(out[0]).toEqual({ x: T.x + 50, y: bar.y, w: 350, h: 7 });
  });
});

describe('🔴 跨页拆表（`splitTableByRows`）—— 用户口径 2026-10-11「让表格真能跨页」', () => {
  const sumOf = (a: number[]): number => a.reduce((x, y) => x + y, 0);
  /** 4 行空表（每行地板 {@link TABLE_MIN_ROW_H} = 24，合计 96） */
  const t4 = (): ICanvasTableEl => ({ ...tbl(2, 4), y: 100, h: 96 });

  it('🔴 **阴性对照：装得下就一件都不动**（返回同一件 —— 与「没变就返回自己」同一条）', () => {
    const t = t4();
    const one = splitTableByRows(t, 96);
    expect(one).toHaveLength(1);
    expect(one[0]).toBe(t); // 同一个对象，不是「长得一样的新表」
    expect(splitTableByRows(t, 500)[0]).toBe(t);
  });

  it('按**行边界**切：各块的高之和 === 原表的高（拆完后面的件一个都不动）', () => {
    const t = t4();
    const hs = rowHeightsOf(t);
    const parts = splitTableByRows(t, 60);
    expect(parts.map((p) => rowsOf(p))).toEqual([2, 2]); // 每块 2 行、不切在一行中间
    expect(parts.map((p) => p.h)).toEqual([48, 48]);
    expect(sumOf(parts.map((p) => p.h))).toBe(sumOf(hs));
  });

  it('🔴 第二块起**克隆一份表头**（每页重画一遍）—— 表头那几行与第 1 块里的一模一样', () => {
    const t: ICanvasTableEl = { ...t4(), headRows: 1 };
    const parts = splitTableByRows(t, 60);
    expect(parts).toHaveLength(3); // 表头占掉第 2、3 块各一行的预算 ⇒ 正文切得更碎
    for (const p of parts.slice(1)) {
      expect(rowsOf(p)).toBe(2); // 表头 + 正文一行
      expect(p.headRows).toBe(1);
      expect(p.grid[0]).toEqual(t.grid[0]); // 克隆出来的那一行就是表头
    }
    expect(parts[0].headRows).toBe(1);
    expect(rowsOf(parts[0])).toBe(2);
  });

  it('🔴 没有表头 ⇒ 后面那块**不含克隆行**，而且 `headRows` 这个键**根本不在**（老表不凭空造键）', () => {
    const parts = splitTableByRows(t4(), 60);
    expect('headRows' in parts[1]).toBe(false);
    expect('headRows' in parts[0]).toBe(false);
  });

  it('🔴 切完再切一刀**切不动**（每块自己就装得下 —— 重排一遍不该又冒出一张表）', () => {
    const parts = splitTableByRows({ ...t4(), headRows: 1 }, 60);
    for (const p of parts) expect(splitTableByRows(p, 60)[0]).toBe(p);
  });

  it('🔴 id 是**算出来的**：同一份模型跑两遍一模一样（`reflow` 靠对象身份判「变了没有」）', () => {
    const t = t4();
    const a = splitTableByRows(t, 60);
    const b = splitTableByRows(t, 60);
    expect(a.map((p) => p.id)).toEqual(b.map((p) => p.id));
    expect(a.map((p) => p.id)).toEqual([t.id, `${t.id}~2`]); // 首行行号入 id
    expect(a[0].id).toBe(t.id); // 第 1 块沿用原 id（选中/撤销都还认得它）
  });

  it('`y` 一块接一块往下排（流按 `y` 排序 ⇒ 次序与行序一致）', () => {
    const t = t4();
    const parts = splitTableByRows(t, 60);
    expect(parts[0].y).toBe(100);
    expect(parts[1].y).toBe(148);
  });

  it('🔴 一行比整页还高 ⇒ **不切**（切点只在行边界上，整行推到下一页）', () => {
    const t = putKids({ ...tbl(2, 2), h: 0 }, [[0, 0, [kid(0, 0, 200)]]]);
    expect(baseRowHeightsOf(t)[0]).toBe(200 + TABLE_DEFAULT_PAD);
    expect(splitTableByRows(t, 100)[0]).toBe(t);
  });

  it('表头自己就占满一页 ⇒ 也不切（切了也放不下）', () => {
    const t: ICanvasTableEl = { ...putKids({ ...tbl(2, 2), h: 0 }, [[0, 0, [kid(0, 0, 200)]]]), headRows: 1 };
    expect(splitTableByRows(t, 100)[0]).toBe(t);
  });

  it('🔴 一行都切不出来（`maxH` 小得离谱）⇒ 原样返回，绝不给一张空表', () => {
    const t = t4();
    expect(splitTableByRows(t, 10)[0]).toBe(t);
    expect(splitTableByRows(t, 0)[0]).toBe(t);
    expect(splitTableByRows(t, -5)[0]).toBe(t);
  });

  it('比两页还高 ⇒ 切三块', () => {
    const t: ICanvasTableEl = { ...tbl(2, 6), h: 144 }; // 6 × 24
    const parts = splitTableByRows(t, 60);
    expect(parts.map((p) => rowsOf(p))).toEqual([2, 2, 2]);
    expect(sumOf(parts.map((p) => p.h))).toBe(144);
  });

  it('🔴 **切出来的每一块都不超过 `maxH`**（第 2 块起表头那一份是**先扣掉**再放正文的）', () => {
    // 少了这一条：一块会高过一整页 ⇒ 它自己又被推到下一页、还是放不下（屏幕上就是「没拆动」）
    for (const rows of [5, 6, 9]) {
      for (const headRows of [0, 1, 2]) {
        for (const maxH of [120, 200, 350, 700]) {
          const t: ICanvasTableEl = { ...tbl(2, rows), h: rows * TABLE_MIN_ROW_H, headRows };
          for (const p of splitTableByRows(t, maxH)) {
            if (p === t) continue; // 没切（兜底那几条，另有用例）
            expect(p.h).toBeLessThanOrEqual(maxH);
            expect(sumOf(rowHeightsOf(p))).toBe(p.h); // 而且它自己量出来也是这个高
          }
        }
      }
    }
  });

  it('🔴 `rowH` 跟着切；各块自己再解一次行高，**合计仍是原表那个合计**（不涨一截）', () => {
    const t: ICanvasTableEl = { ...tbl(2, 4), h: 200, rowH: [10, 20, 30, 40] };
    const hs = rowHeightsOf(t);
    const parts = splitTableByRows(t, 100);
    // `hs` = [24, 39, 58, 79]（200 的富余按 10:20:30:40 分）⇒ 整页 100 切成 63 / 58 / 79 三块
    expect(parts.map((p) => p.rowH)).toEqual([[10, 20], [30], [40]]);
    // 每块的「行高之和」恒等于这一块自己的高（块内部怎么分是它自己的事，**
    // 但总高不许变** —— 变了就是「拆一次表，下面所有东西顺移一段」）
    for (const p of parts) expect(sumOf(rowHeightsOf(p))).toBe(p.h);
    expect(sumOf(parts.map((p) => p.h))).toBe(sumOf(hs));
  });

  it('没设过 `rowH` 的表，拆完**仍然没有这个键**（老表不凭空造键）', () => {
    const parts = splitTableByRows(t4(), 60);
    expect('rowH' in parts[1]).toBe(false);
  });

  it('格里的件与整表那几个字段原样继承：正文那几格**就是原表那几格**（没重造、没丢件）', () => {
    const t = putKids({ ...t4(), border: { outer: { style: 'double', weight: 3 } } }, [[2, 0, [kid(1, 2, 30)]]]);
    const src = gridOf(t);
    const parts = splitTableByRows(t, 60);
    expect(parts[1].grid[0][0]).toBe(src[2][0]); // 正文那一格是同一个对象
    expect(cellAt(parts[1], 0, 0)!.children).toHaveLength(1);
    expect(parts[1].border).toEqual({ outer: { style: 'double', weight: 3 } });
    expect(parts[1].cols).toBe(2);
    expect(parts[1].w).toBe(400);
    expect(parts[1].x).toBe(t.x);
  });
});

describe('🔴 占比输入那一排：填进去的数**就是**这一列/行的占比（`percentagesAfterEdit`）', () => {
  /** 2 列等分（画布上的像素）—— 面板里两个格子都显示灰字 50。 */
  const even2 = [200, 200];

  it('从等分开始填 30 ⇒ 剩下那格摊到 70（填 30 就是 30%，不是 37）', () => {
    expect(percentagesAfterEdit(even2, 0, 30)).toEqual([30, 70]);
    expect(percentagesAfterEdit(even2, 1, 30)).toEqual([70, 30]);
  });

  it('🔴 连填两次是**幂等**的：接着填 70 不再漂（这是「只改这一格」那版的病）', () => {
    const a = percentagesAfterEdit(even2, 0, 30); // [30, 70]
    const b = percentagesAfterEdit([a[0] * 4, a[1] * 4], 1, 70); // 像素只是等比的放大，读数不变
    expect(b).toEqual([30, 70]);
  });

  it('其余各格按**原来的相对比例**摊：3 列 20/30/50 里把第 2 格填成 10', () => {
    // 余下 90 按 20:50 摊 ⇒ 20/70*90 ≈ 25.7 → 26；50/70*90 ≈ 64.3 → 64
    expect(percentagesAfterEdit([20, 30, 50], 1, 10)).toEqual([26, 10, 64]);
  });

  it('拖过列宽之后接着填：读数是**拖完的比例**（传进来的是生效像素）', () => {
    expect(percentagesAfterEdit([300, 100], 1, 50)).toEqual([50, 50]);
  });

  it('每格夹在 1..99（0 会让别的格无处可去、100 会把它压没）', () => {
    expect(percentagesAfterEdit(even2, 0, 0)).toEqual([1, 99]);
    expect(percentagesAfterEdit(even2, 0, 100)).toEqual([99, 1]);
    expect(percentagesAfterEdit(even2, 0, -5)).toEqual([1, 99]);
  });

  it('只有一列时不炸（没有「别的格」，余量整个给它）', () => {
    expect(percentagesAfterEdit([400], 0, 40)).toEqual([40]);
  });

  it('长尾：5 列等分，把第 1 格填成 60 ⇒ 其余 4 格各 10，和仍 ≈ 100', () => {
    const out = percentagesAfterEdit([100, 100, 100, 100, 100], 0, 60);
    expect(out).toEqual([60, 10, 10, 10, 10]);
    expect(out.reduce((a, b) => a + b, 0)).toBe(100);
  });
});

/* ---------------------------------------------------------------------------
 * 框线 · 底纹 · 斜线 · 逐边内边距（用户口径 2026-10-11「增强组件中的表格，做到类似word的功能」）
 *
 *  🔴 这一档钉的是**唯一的边界判据**（`edgeLineOf`）：渲染、编辑档虚线、DOCX、XLSX 四处都调它。
 *  它判错的症状是「屏幕上有线、导出件里没有」（或反过来），而**两边都不报错** —— 所以四种情形
 *  （自己写 / 对面写 / 外沿 / 内线）在这里逐条钉死。
 * ------------------------------------------------------------------------- */

/** 一条实线（钉判据用，颜色醒目一点好看出「用的是哪一条」）。 */
const RED: ICanvasTableLine = { style: 'solid', weight: 2, color: '#ff0000' };
const BLUE: ICanvasTableLine = { style: 'dashed', weight: 1, color: '#0000ff' };

/** 表级边框：网格（外框红、内线蓝）—— 两种线一眼分得开，判据取错了当场看得出来。 */
const GRID_BORDER: ICanvasTableBorder = { outer: RED, inner: BLUE };

describe('一条线归一化（`lineOf`）', () => {
  it('什么都不填 ⇒ 缺省是实线 1px #333333（与 `rule` 那个元素同一套词）', () => {
    expect(lineOf({})).toEqual({ style: 'solid', weight: 1, color: '#333333' });
    expect(lineOf({ color: '#abcdef' })).toEqual({ style: 'solid', weight: 1, color: '#abcdef' });
  });

  it('🔴 两个「不画」的来源合流：`style: "none"` 与 `weight <= 0` 都给 undefined', () => {
    expect(lineOf({ style: 'none' })).toBeUndefined();
    expect(lineOf({ weight: 0 })).toBeUndefined();
    expect(lineOf({ weight: -3 })).toBeUndefined();
    expect(lineOf(undefined)).toBeUndefined();
    expect(lineOf(null)).toBeUndefined();
  });

  it('四种线型原样带出来', () => {
    for (const style of ['solid', 'dashed', 'dotted', 'double'] as const) {
      expect(lineOf({ style })?.style).toBe(style);
    }
  });
});

describe('逐边内边距（`padSidesOf`）', () => {
  const t = tbl(2, 2);

  it('三层回落：逐边 → 格子的 `pad` → 表的 `pad` → 缺省 3', () => {
    expect(padSidesOf(t, newCell())).toEqual({ t: 3, r: 3, b: 3, l: 3 });
    expect(padSidesOf({ ...t, pad: 8 }, newCell())).toEqual({ t: 8, r: 8, b: 8, l: 8 });
    expect(padSidesOf({ ...t, pad: 8 }, { ...newCell(), pad: 5 })).toEqual({ t: 5, r: 5, b: 5, l: 5 });
  });

  it('🔴 `pad: 0` 是**明写的意图**（贴着边框排），不能被当成「没填」', () => {
    expect(padSidesOf(t, { ...newCell(), pad: 0 })).toEqual({ t: 0, r: 0, b: 0, l: 0 });
  });

  it('逐边只盖过**它自己那一条**，其余仍跟着 `pad`', () => {
    expect(padSidesOf({ ...t, pad: 8 }, { ...newCell(), padT: 0, padL: 12 })).toEqual({ t: 0, r: 8, b: 8, l: 12 });
  });
});

describe('🔴 一条边画什么（`edgeLineOf`）—— 全族唯一的判据', () => {
  it('① 这一格这条边自己写了 ⇒ 用它（盖过表级的两条）', () => {
    const t = tbl(2, 2);
    const grid = gridOf(t);
    grid[0][0] = { ...grid[0][0]!, border: { top: RED } };
    const withCell = { ...t, border: GRID_BORDER, grid };
    expect(edgeLineOf(withCell, 0, 0, 'top')).toEqual(lineOf(RED));
    // 其余三条没写 ⇒ 照旧走表级
    expect(edgeLineOf(withCell, 0, 0, 'left')).toEqual(lineOf(RED)); // 外沿 ⇒ outer(红)
    expect(edgeLineOf(withCell, 0, 0, 'right')).toEqual(lineOf(BLUE)); // 内线 ⇒ inner(蓝)
  });

  it('①′ 一个 `ICanvasTableLine`（不带 top/left/… 键）= 四条边一套', () => {
    const t = tbl(2, 2);
    const grid = gridOf(t);
    grid[0][0] = { ...grid[0][0]!, border: RED };
    const withCell = { ...t, border: GRID_BORDER, grid };
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      expect(edgeLineOf(withCell, 0, 0, side)).toEqual(lineOf(RED));
    }
  });

  it('①″ `style: "none"` = **明说不画**，不再往下问（表级那条被拿掉）', () => {
    const t = tbl(2, 2);
    const grid = gridOf(t);
    grid[0][0] = { ...grid[0][0]!, border: { top: { style: 'none' } } };
    const withCell = { ...t, border: GRID_BORDER, grid };
    expect(edgeLineOf(withCell, 0, 0, 'top')).toBeUndefined();
  });

  it('② 对面那一格写了 ⇒ 用它（相邻两格共用的是一条边，不能让一边说了算）', () => {
    const t = tbl(2, 2);
    const grid = gridOf(t);
    grid[0][1] = { ...grid[0][1]!, border: { left: RED } };
    const withCell = { ...t, border: GRID_BORDER, grid };
    // 从左边那一格看这条共用的边，与从右边那一格看，是**同一条**
    expect(edgeLineOf(withCell, 0, 0, 'right')).toEqual(lineOf(RED));
    expect(edgeLineOf(withCell, 0, 1, 'left')).toEqual(lineOf(RED));
  });

  it('③④ 外沿看 `outer`、内线看 `inner`（四条外沿都算外沿）', () => {
    const t = { ...tbl(2, 2), border: GRID_BORDER };
    expect(edgeLineOf(t, 0, 0, 'top')).toEqual(lineOf(RED));
    expect(edgeLineOf(t, 0, 0, 'left')).toEqual(lineOf(RED));
    expect(edgeLineOf(t, 1, 1, 'bottom')).toEqual(lineOf(RED));
    expect(edgeLineOf(t, 1, 1, 'right')).toEqual(lineOf(RED));
    expect(edgeLineOf(t, 0, 0, 'right')).toEqual(lineOf(BLUE));
    expect(edgeLineOf(t, 1, 1, 'top')).toEqual(lineOf(BLUE));
  });

  it('🔴 表级一个 `border` 都没有（老 `.ick`）⇒ 四条边全是 undefined', () => {
    const t = tbl(2, 2);
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      expect(edgeLineOf(t, 0, 0, side)).toBeUndefined();
    }
  });

  it('合并格：跨距算进去，外沿判的是**表的**边不是格子的边', () => {
    const t = tbl(2, 2);
    const merged = mergeRect(t, 0, 0, 0, 1); // 第一行合成一格（cs = 2）
    const withCell = { ...merged, border: GRID_BORDER };
    // 这一格横跨两列 ⇒ 它的 right 就是**表的右外沿**
    expect(edgeLineOf(withCell, 0, 0, 'right', 2, 1)).toEqual(lineOf(RED));
    expect(edgeLineOf(withCell, 0, 0, 'top', 2, 1)).toEqual(lineOf(RED));
    // 底下那两格看自己那条顶边：这是**内线**
    expect(edgeLineOf(withCell, 1, 0, 'top')).toEqual(lineOf(BLUE));
  });
});

describe('🔴 共用的边只画一次（`cellEdgesOf`）', () => {
  it('2×2 网格：每格只画到 top/left，最右列补 right、最下行补 bottom', () => {
    const t = { ...tbl(2, 2), border: GRID_BORDER };
    const boxes = tableBoxes(t);
    // (0,0)：内线右边 + 内线下边都由邻居来接 ⇒ 只有 top/left
    expect(cellEdgesOf(t, boxes[0][0]).right).toBeUndefined();
    expect(cellEdgesOf(t, boxes[0][0]).bottom).toBeUndefined();
    expect(cellEdgesOf(t, boxes[0][0]).top).toEqual(lineOf(RED));
    // (0,1)：最右列 ⇒ 补 right（外沿）
    expect(cellEdgesOf(t, boxes[0][1]).right).toEqual(lineOf(RED));
    // (1,1)：最右列 + 最下行 ⇒ right 与 bottom 都补（都是外沿）
    expect(cellEdgesOf(t, boxes[1][1]).bottom).toEqual(lineOf(RED));
  });

  it('🔴 每一条边在整张表上**恰好被画一次**（数一遍四边，不能多也不能少）', () => {
    const t = { ...tbl(3, 3), border: GRID_BORDER };
    let drawn = 0;
    for (const row of tableBoxes(t)) {
      for (const box of row) {
        const e = cellEdgesOf(t, box);
        for (const side of ['top', 'right', 'bottom', 'left'] as const) if (e[side]) drawn += 1;
      }
    }
    // 3×3 的网格：竖线 4 条 × 3 行高 = 12 条「边段」 + 横线 4 条 × 3 列 = 12 ⇒ 24
    expect(drawn).toBe(24);
  });
});

describe('这张表有没有要画的（`hasCellPaint`）—— 「一个字节都不吐」的闸', () => {
  it('🔴 没有任何框线/底纹/斜线的老表 ⇒ false（渲染那一层一个字节都不吐）', () => {
    expect(hasCellPaint(tbl(2, 2))).toBe(false);
  });

  it('只写了 `none` 的格子**不算**「有要画的」', () => {
    const t = tbl(2, 2);
    const grid = gridOf(t);
    grid[0][0] = { ...grid[0][0]!, border: { top: { style: 'none' } } };
    expect(hasCellPaint({ ...t, grid })).toBe(false);
  });

  it('表级边框 / 逐格底纹 / 斜线 / 逐格边框 —— 四样里任何一样都算', () => {
    expect(hasCellPaint({ ...tbl(2, 2), border: GRID_BORDER })).toBe(true);
    expect(hasCellPaint({ ...tbl(2, 2), border: { outer: { style: 'none' } } })).toBe(false);
    const withFill = tbl(2, 2);
    withFill.grid[0][0] = { ...withFill.grid[0][0]!, fill: '#eeeeee' };
    expect(hasCellPaint(withFill)).toBe(true);
    const withDiag = tbl(2, 2);
    withDiag.grid[0][0] = { ...withDiag.grid[0][0]!, diag: 'tlbr' };
    expect(hasCellPaint(withDiag)).toBe(true);
  });
});

describe('🔴 逐格覆盖要不要写进 DOCX（`cellBorderOverrideOf`）', () => {
  it('这一格四条边与表级**一模一样** ⇒ `undefined`（一个字都不写，交给 `w:tblBorders`）', () => {
    // 无脑逐格写一发的话，表级那套线会被逐格那条 `single` 当场盖回来
    const t = { ...tbl(2, 2), border: GRID_BORDER };
    const boxes = tableBoxes(t);
    expect(cellBorderOverrideOf(t, boxes[0][0])).toBeUndefined();
    expect(cellBorderOverrideOf(t, boxes[1][1])).toBeUndefined();
  });

  it('只在一格上盖一条线 ⇒ **两边都判出「有差」**（共用的边不能让一边说了算）', () => {
    // Word 的规矩是「共用的边由**先出现的那一格**说了算」—— 只让写的那一格写的话，
    // 另一格继承来的表级线会被拿上来，屏幕上那条线在导出件里就没了，而两边都不报错。
    const t = tbl(2, 2);
    const grid = gridOf(t);
    grid[0][1] = { ...grid[0][1]!, border: { left: RED } };
    const withCell = { ...t, border: GRID_BORDER, grid };
    const boxes = tableBoxes(withCell);
    const left = cellBorderOverrideOf(withCell, boxes[0][0])!;
    const right = cellBorderOverrideOf(withCell, boxes[0][1])!;
    expect(left).toBeTruthy();
    expect(right).toBeTruthy();
    // 两边算出来的那条共用的边**恒等** ⇒ 两边都写也不打架
    expect(left.right).toEqual(lineOf(RED));
    expect(right.left).toEqual(lineOf(RED));
  });

  it('🔴 四条边**全给**（含 `undefined` 那些）—— 不给的话这一格写死的 `none` 当不上话', () => {
    const t = tbl(2, 2);
    const grid = gridOf(t);
    grid[0][0] = { ...grid[0][0]!, border: { top: { style: 'none' } } };
    const withCell = { ...t, border: GRID_BORDER, grid };
    const one = cellBorderOverrideOf(withCell, tableBoxes(withCell)[0][0])!;
    expect(Object.keys(one).sort()).toEqual(['bottom', 'left', 'right', 'top']);
    expect(one.top).toBeUndefined(); // 明说不画 ⇒ 导出侧落 `w:val="nil"`
    expect(one.left).toEqual(lineOf(RED)); // 四条边里剩下的照旧：外沿红
    expect(one.bottom).toEqual(lineOf(BLUE)); // 内线蓝（(0,0) 的下边不是表的底边）
    expect(one.right).toEqual(lineOf(BLUE));
  });

  it('老表（表级一条线都没有）⇒ 四条边全 `undefined` 与表级一致 ⇒ 不写', () => {
    const t = tbl(2, 2);
    expect(cellBorderOverrideOf(t, tableBoxes(t)[0][0])).toBeUndefined();
  });

  it('`cellSideLinesOf` 四条边**都问**（不像 `cellEdgesOf` 那样省掉有邻居来接的那两条）', () => {
    const t = { ...tbl(2, 2), border: GRID_BORDER };
    const s = cellSideLinesOf(t, tableBoxes(t)[0][0]);
    expect(s.top).toEqual(lineOf(RED));
    expect(s.left).toEqual(lineOf(RED));
    expect(s.right).toEqual(lineOf(BLUE)); // 共用的那条，这里也要问得到
    expect(s.bottom).toEqual(lineOf(BLUE));
  });
});

describe('斜线那一笔用什么颜色（`diagInkOf`）—— 与画布同一份判据', () => {
  it('取这一格**上边**那条线；上边不画才轮到左边（`diagHtml` 的 `e.top ?? e.left`）', () => {
    const t = { ...tbl(2, 2), border: GRID_BORDER };
    // 上边（外沿）= 红 ⇒ 直接取它
    expect(diagInkOf(t, tableBoxes(t)[0][0])).toBe('#ff0000');
    // 上边**明说不画** ⇒ 才轮到左边那条
    const t2 = tbl(2, 2);
    const grid = gridOf(t2);
    grid[1][1] = { ...grid[1][1]!, border: { top: { style: 'none' }, left: { color: '#00ff00' } } };
    const withCell = { ...t2, border: GRID_BORDER, grid };
    expect(diagInkOf(withCell, tableBoxes(withCell)[1][1])).toBe('#00ff00');
  });

  it('这一格一条线都没有 ⇒ `undefined`（导出侧落缺省墨色，不发明一个颜色）', () => {
    const t = tbl(2, 2);
    expect(diagInkOf(t, tableBoxes(t)[0][0])).toBeUndefined();
  });
});

describe('斜线表头（`diagOf`）', () => {
  it('三档原样出来；没设 / 脏值 ⇒ undefined', () => {
    expect(diagOf({ ...newCell(), diag: 'tlbr' })).toBe('tlbr');
    expect(diagOf({ ...newCell(), diag: 'trbl' })).toBe('trbl');
    expect(diagOf({ ...newCell(), diag: 'both' })).toBe('both');
    expect(diagOf(newCell())).toBeUndefined();
    expect(diagOf(null)).toBeUndefined();
    expect(diagOf({ ...newCell(), diag: 'x' as never })).toBeUndefined();
  });
});

describe('🔴 面板能改的每一格都在 `ICanvasCellLayoutPatch` 里（漏了 = 保存不上且不报错）', () => {
  it('`fill` / `diag` / `padT..padL` / `border` 全都能按格写进去', () => {
    const t = tbl(2, 2);
    const next = patchCells(t, { r0: 0, c0: 1, r1: 0, c1: 1 }, {
      fill: '#ffe08a',
      diag: 'both',
      padT: 1,
      padR: 2,
      padB: 4,
      padL: 8,
      border: { bottom: RED },
    });
    const cell = gridOf(next)[0][1]!;
    expect(cell.fill).toBe('#ffe08a');
    expect(cell.diag).toBe('both');
    expect(padSidesOf(next, cell)).toEqual({ t: 1, r: 2, b: 4, l: 8 });
    expect(edgeLineOf(next, 0, 1, 'bottom')).toEqual(lineOf(RED));
  });

  it('传 `undefined` = **请把那一格删掉**（清空 = 跟随表级，不留真键）', () => {
    const t = tbl(2, 2);
    const once = patchCells(t, { r0: 0, c0: 0, r1: 0, c1: 0 }, { fill: '#fff', padT: 5 });
    const twice = patchCells(once, { r0: 0, c0: 0, r1: 0, c1: 0 }, { fill: undefined, padT: undefined });
    const cell = gridOf(twice)[0][0]!;
    expect('fill' in cell).toBe(false);
    expect('padT' in cell).toBe(false);
    expect(padSidesOf(twice, cell).t).toBe(TABLE_DEFAULT_PAD);
  });
});

/** 编辑档那把**虚线尺子**要逐边让位（用户口径 2026-10-11「有框线的边不画虚线」）：
 *  那条边画得出真线 ⇒ 不画虚线；画不出 ⇒ 还画虚线（今天的样子）。
 *  这一支是尺子**唯一**的判据 —— 判错的症状是「真线上又压了一条虚线」（脏），
 *  而屏幕上只是看起来有点糊，谁都不报错。 */
describe('`drawnEdgesOf`：尺子逐边让位（这条边上到底有没有真线）', () => {
  const box00 = (t: ICanvasTableEl) => tableBoxes(t)[0][0]!;
  const box01 = (t: ICanvasTableEl) => tableBoxes(t)[0][1]!;

  it('没设过框线 ⇒ 四条边都没线（尺子全画虚线，与 2026-10-10 一版一致）', () => {
    expect(drawnEdgesOf(tbl(2, 2), box00(tbl(2, 2)))).toEqual({ top: false, right: false, bottom: false, left: false });
  });

  it('表级「网格」⇒ 四条边都有线', () => {
    const t = { ...tbl(2, 2), border: { outer: {}, inner: {} } };
    expect(drawnEdgesOf(t, box00(t))).toEqual({ top: true, right: true, bottom: true, left: true });
  });

  it('只设内线 ⇒ 那一格的**外沿**没线、靠里的两条有线', () => {
    const t = { ...tbl(2, 2), border: { inner: {} } };
    // 左上那格：上（外沿）左（外沿）没有；右（内部竖线）下（内部横线）有
    expect(drawnEdgesOf(t, box00(t))).toEqual({ top: false, right: true, bottom: true, left: false });
  });

  it('🔴 共用的那条边**两边都问**：只有对面那格写了 ⇒ 我这边也算有线（不然真线上压一条虚线）', () => {
    const t = tbl(2, 2);
    (t.grid[0]![1] as ICanvasCell).border = { left: RED }; // 右边那格在**共用边**上写了线
    // 左边那格的 `right` 自己没写，跨过去读到的正是这一条 ⇒ 有线
    expect(drawnEdgesOf(t, box00(t)).right).toBe(true);
    // 而它上/下/左仍然没有
    expect(drawnEdgesOf(t, box00(t))).toMatchObject({ top: false, bottom: false, left: false });
  });

  it('🔴 就写在外沿上的那一条也算：只有左边那格写了 ⇒ 它的 `left` 有线', () => {
    const t = tbl(2, 2);
    (t.grid[0]![0] as ICanvasCell).border = { top: BLUE };
    expect(drawnEdgesOf(t, box00(t)).top).toBe(true);
    expect(drawnEdgesOf(t, box00(t)).left).toBe(false);
  });

  it('合并格按**整跨**问：并起来那一片的外沿照旧有线', () => {
    const t = { ...tbl(2, 2), border: { outer: {}, inner: {} } };
    const merged = mergeRect(t, 0, 0, 0, 1); // 第一行两格并成一个
    const box = tableBoxes(merged)[0][0]!;
    expect(box.cs).toBe(2);
    // 并起来之后它右边**没有邻居**（`c + cs === cols`）⇒ 按外沿那条线算 ✓
    expect(drawnEdgesOf(merged, box)).toEqual({ top: true, right: true, bottom: true, left: true });
  });

  it('🔴 阴性对照：一格明说「这条边不要」⇒ 那一条边**两边都**没线（共用边只画一次的同一条账）', () => {
    const t = { ...tbl(2, 2), border: { inner: {} } };
    (t.grid[0]![0] as ICanvasCell).border = { right: { style: 'none' } };
    // 左上那格：`right` 明说不要 ⇒ 没线；**对面那格**（右上）的 `left` 是同一条边，
    // 它自己没写 ⇒ 读出的是「不要」⇒ 那一格的那条边也没线
    expect(drawnEdgesOf(t, box00(t)).right).toBe(false);
    expect(drawnEdgesOf(t, box01(t)).left).toBe(false);
  });

  it('🔴 自己写了「不要」，但**对面那格**在这条边上画着线 ⇒ 尺子认出有线（那条线是它画的）', () => {
    // 渲染那条规矩：里面的竖线由**右边那格**的 `left` 画出来（`cellEdgesOf` 只给每一格画
    // `top`/`left`，`right`/`bottom` 留给最外一圈）。所以左边那格写死 `right: none`
    // **盖不住**这条边 —— 屏幕上的线是右边那格画的。
    // 尺子若只问自己那一边（`at(r, c, 'right')`），这条边上就会**压一条虚线**，而真线明明在；
    // 所以那半句 `|| at(r, c + cs, 'left')` 不是多余的。
    const t = tbl(2, 2);
    (t.grid[0]![0] as ICanvasCell).border = { right: { style: 'none' } };
    (t.grid[0]![1] as ICanvasCell).border = RED; // 整格四条边一套 ⇒ 它的 `left` 是那条红线
    expect(drawnEdgesOf(t, box00(t)).right).toBe(true);
    expect(drawnEdgesOf(t, box01(t)).left).toBe(true); // 同一件事，从画线那一边读

    // 横向同一条账：下面那格的 `top` 才是里面那条横线
    const v = tbl(2, 2);
    (v.grid[0]![0] as ICanvasCell).border = { bottom: { style: 'none' } };
    (v.grid[1]![0] as ICanvasCell).border = BLUE;
    expect(drawnEdgesOf(v, box00(v)).bottom).toBe(true);

    // 阴性对照：对面那格也没有线 ⇒ 这条边才回到「画虚线」（上面那条判据不是恒真）
    const t2 = tbl(2, 2);
    (t2.grid[0]![0] as ICanvasCell).border = { right: { style: 'none' } };
    expect(drawnEdgesOf(t2, box00(t2)).right).toBe(false);
  });
});

/** 面板上那四颗预设（无 / 外框 / 内线 / 网格）的**唯一**入口与**唯一**读数。
 *  🔴 写与读必须是一对：写进去的读不回来（或者读回来的不是屏幕上那一版），
 *  症状是「按了预设、画面上没变」或「打开面板高亮的是另一颗」—— 两边都不报错。 */
describe('边框预设：`setTableBorderPreset` / `tableBorderPresetOf`', () => {
  const R = { r0: 1, c0: 1, r1: 1, c1: 1 }; // 2×2 表里的「右下那一格」

  it('整表：四颗预设各写成什么样', () => {
    const t = tbl(2, 2);
    expect(setTableBorderPreset(t, null, 'outer').border).toEqual({ outer: { style: 'solid', weight: 1, color: '#333333' } });
    expect(setTableBorderPreset(t, null, 'inner').border).toEqual({ inner: { style: 'solid', weight: 1, color: '#333333' } });
    expect(setTableBorderPreset(t, null, 'grid').border).toEqual({
      outer: { style: 'solid', weight: 1, color: '#333333' },
      inner: { style: 'solid', weight: 1, color: '#333333' },
    });
    // 「无」= **把那个键删掉**（不是留一个空壳 `{}`）—— 存量判据「有没有 `border` 键」还认这个
    expect('border' in setTableBorderPreset(setTableBorderPreset(t, null, 'grid'), null, 'none')).toBe(false);
  });

  it('整表：给了线值就用它（线型 / 粗细 / 颜色一起带上）', () => {
    const b = setTableBorderPreset(tbl(2, 2), null, 'outer', { style: 'dashed', weight: 3, color: '#ff0000' }).border;
    expect(b?.outer).toEqual({ style: 'dashed', weight: 3, color: '#ff0000' });
  });

  it('🔴 写进去的读得回来（四颗预设逐个往返）', () => {
    for (const p of I_CANVAS_TABLE_PRESETS) {
      const t = setTableBorderPreset(tbl(2, 2), null, p);
      expect(tableBorderPresetOf(t, null), `整表 ${p}`).toBe(p);
    }
  });

  it('🔴 选中一片时写的是**那几格**：外沿走 `outer`、里面的走 `inner`，没打开的那条明说 `none`', () => {
    const t = setTableBorderPreset(tbl(2, 2), { r0: 0, c0: 0, r1: 0, c1: 1 }, 'outer'); // 第一行两格
    expect('border' in t).toBe(false); // 表级一个字节没动
    const c01 = gridOf(t)[0][1]!;
    // 右上那格：上（选区上沿）有、右（表的外沿＝选区右沿）有、下（选区下沿 —— 这一片只有一行，
    // 所以那一格的下边**就是**选区下沿）有、左（选区**里面**那条竖线）明说不要
    expect(c01.border).toEqual({ top: { style: 'solid', weight: 1, color: '#333333' }, right: { style: 'solid', weight: 1, color: '#333333' }, bottom: { style: 'solid', weight: 1, color: '#333333' }, left: { style: 'none' } });
    expect(tableBorderPresetOf(t, { r0: 0, c0: 0, r1: 0, c1: 1 })).toBe('outer');
  });

  it('单格＝那四条边全是外沿 ⇒ 四边一样时写成**整格一条线**的简写', () => {
    const t = setTableBorderPreset(tbl(2, 2), R, 'grid');
    expect(gridOf(t)[1][1]!.border).toEqual({ style: 'solid', weight: 1, color: '#333333' });
  });

  it("🔴 「无」写进格子 = 明说四条边都不要（`{style:'none'}`），不是删键", () => {
    // 删键 = 「跟随表级」：表级本来有网格的话，那一格会**又长出线来** —— 与用户点的那颗「无」相反
    const t = setTableBorderPreset(setTableBorderPreset(tbl(2, 2), null, 'grid'), R, 'none');
    expect(gridOf(t)[1][1]!.border).toEqual({ style: 'none' });
    expect(drawnEdgesOf(t, tableBoxes(t)[1][1]!)).toEqual({ top: false, right: false, bottom: false, left: false });
  });

  it('🔴 没变就返回**原对象**（否则白记一步撤销）', () => {
    const t = tbl(2, 2);
    expect(setTableBorderPreset(t, null, 'none')).toBe(t);
    const g = setTableBorderPreset(t, null, 'grid');
    expect(setTableBorderPreset(g, null, 'grid')).toBe(g);
    const cell = setTableBorderPreset(t, R, 'outer');
    expect(setTableBorderPreset(cell, R, 'outer')).toBe(cell);
  });

  it('🔴 读数不猜：四条边缺一条（对不上任何一颗）⇒ `undefined`', () => {
    const t = tbl(2, 2);
    (t.grid[0]![0] as ICanvasCell).border = { top: RED }; // 只有上边一条线
    // 🔴 这个「不猜」只属于**选区**那条路（问「这几格看起来是什么」）。
    //    `null`（整表）问的是另一件事 ——「表级那条定义是什么」—— 那一问永远有确切答案（这里是「无」）。
    const whole = { r0: 0, c0: 0, r1: 1, c1: 1 };
    expect(tableBorderPresetOf(t, whole)).toBeUndefined();
    expect(tableBorderPresetOf(t, null)).toBe('none');
  });

  it('🔴 一格一个样 ⇒ 也不猜（多选时那几格不一致）', () => {
    const t = setTableBorderPreset(tbl(2, 2), { r0: 0, c0: 0, r1: 0, c1: 1 }, 'outer');
    const mixed = patchCells(t, { r0: 0, c0: 0, r1: 0, c1: 0 }, { border: { style: 'none' } });
    expect(tableBorderPresetOf(mixed, { r0: 0, c0: 0, r1: 0, c1: 1 })).toBeUndefined();
  });

  it('🔴 1×1 的表：只写了 `{outer}` ⇒ 读「外框」不是「网格」（里面一条边都没有）', () => {
    const t = { ...tbl(1, 1), border: { outer: {} } };
    // 🔴 整表那一问问的是**表级那条定义**、不是「屏幕上有几条线」——
    //    所以 1×1 的表写 `{inner}` 照样读「内线」，哪怕四条边全是外沿、一个像素都不画。
    //    「点哪颗亮哪颗」才是面板要的；按屏幕读的话，四颗预设在这张表上会互相顶掉（表格上明明写着内线）。
    expect(tableBorderPresetOf(t, null)).toBe('outer');
    expect(tableBorderPresetOf({ ...tbl(1, 1), border: { inner: {} } }, null)).toBe('inner');
    expect(tableBorderPresetOf(tbl(1, 1), null)).toBe('none');
  });

  it('没选格时读的是**整表**，与选区无关：选区那一格的样子不影响整表读数', () => {
    const t = setTableBorderPreset(setTableBorderPreset(tbl(3, 3), null, 'grid'), { r0: 1, c0: 1, r1: 1, c1: 1 }, 'none');
    expect(tableBorderPresetOf(t, null)).toBe('grid');
    expect(tableBorderPresetOf(t, { r0: 1, c0: 1, r1: 1, c1: 1 })).toBe('none');
  });

  it('合并格按**整跨**算外沿：并起来那一片选它自己 ⇒ 读「外框」（这一片一条内部边都没有）', () => {
    const t = tbl(2, 2);
    const merged = mergeRect(t, 0, 0, 0, 1);
    const out = setTableBorderPreset(merged, { r0: 0, c0: 0, r1: 0, c1: 1 }, 'grid');
    // 🔴 只圈着一格（哪怕它横跨两列）时，「外框」与「网格」**写出来的模型一字不差**：
    //    四条边全是这一片的外沿，`inner` 在它身上根本没有落点 ⇒ 读到的是先比中的那一颗。
    //    不是「猜错了」，是这两颗在这一片身上本来就分不开。
    expect(gridOf(out)[0][0]!.border).toEqual({ style: 'solid', weight: 1, color: '#333333' });
    expect(tableBorderPresetOf(out, { r0: 0, c0: 0, r1: 0, c1: 1 })).toBe('outer');
    // 只选**被盖住的那一半**（角标 0,1 是合并格的地盘）也要算上那一整格 ⇒ 一样读得出
    expect(tableBorderPresetOf(out, { r0: 0, c0: 1, r1: 0, c1: 1 })).toBe('outer');
  });
});

/** **逐边边框刷** —— 用户口径 2026-10-12 第一百零七轮「**要支持设单元格四条边框单独设置**」，
 *  追问钉死做法是「**边框刷：先选边，再设线**」（面板上那四颗 `上 / 下 / 左 / 右` 钮 ＋ 下面一排线样子）。
 *
 *  🔴 这一支与「预设」那一支是**两个出口**，不是一件事：
 *   · 预设写**表级**那个 `{outer, inner}`（只有「外沿 / 内部」两档）或整格一条线 —— 它回答的是
 *     「哪几条边属于**这一片**的外沿」，形状上就**表达不了四条边各不相同**；
 *   · 这一支写**每一格自己的 `border`**、而且**只动点亮的边** —— 它回答的是「**这一格的这一条边**
 *     长什么样」。所以它**不认 `edgeOnRange`**：在格子上点亮「上」就是要改这一格的上边。
 *
 *  ⚠️ 三个容易写错的地方，下面各有一条钉着：
 *   ① 简写与逐边是**混着用**的（`cellSidesOf` 先摊平再落笔，没点亮的边保持原样，不是从零重写四条）；
 *   ② 四条边最终**恰好一样**时**塌回整格一条线**那种简写（与 `setTableBorderPreset` 同一条口径）；
 *   ③ **没变必须返回原对象** —— `pushHistory` 只在 `next === present` 时早退，多新建一个就是白记一步撤销。
 */
describe('逐边边框刷：`setCellSides`', () => {
  /** 2×2 的左上那一格（`top` / `left` 正好落在表格外沿上，表级回落那条判据要看它）。 */
  const TL = { r0: 0, c0: 0, r1: 0, c1: 0 };
  /** 3×3 正中间那一格。 */
  const ONE = { r0: 1, c0: 1, r1: 1, c1: 1 };
  /** 3×3 整张表。 */
  const ALL = { r0: 0, c0: 0, r1: 2, c1: 2 };
  const box = (t: ICanvasTableEl, r: number, c: number) => tableBoxes(t)[r][c]!;

  it('点亮一条边 ⇒ **只写那一条**（没点亮的边一个字段都不落）', () => {
    const out = setCellSides(tbl(2, 2), ALL, ['top'], RED);
    expect(cellAt(out, 0, 0)!.border).toEqual({ top: RED });
    expect(cellAt(out, 1, 1)!.border).toEqual({ top: RED }); // 整表选区内每一格都写到了
    expect('right' in (cellAt(out, 0, 0)!.border as object)).toBe(false);
  });

  it('点亮两条边 ⇒ 各落各的', () => {
    const out = setCellSides(tbl(2, 2), TL, ['top', 'left'], RED);
    expect(cellAt(out, 0, 0)!.border).toEqual({ top: RED, left: RED });
    expect('right' in (cellAt(out, 0, 0)!.border as object)).toBe(false);
    expect('bottom' in (cellAt(out, 0, 0)!.border as object)).toBe(false);
  });

  it('🔴 简写先**摊平**再落笔：整格一条线的格子点亮 `top` ⇒ 另外三条还是原来那条线', () => {
    const t = tbl(2, 2);
    (t.grid[0]![0] as ICanvasCell).border = BLUE; // 整格四条边一套（面板最常走这条）
    const out = setCellSides(t, TL, ['top'], RED);
    expect(cellAt(out, 0, 0)!.border).toEqual({ top: RED, right: BLUE, bottom: BLUE, left: BLUE });
    // 阴性对照：没点亮的**别的格**也还是原来那条线（不是整表被摊平）
    expect(cellAt(out, 1, 1)!.border).toBeUndefined();
  });

  it('🔴 四条最终**一样** ⇒ 塌回整格一条线那种简写（不摊成四条）', () => {
    const out = setCellSides(tbl(2, 2), TL, ['top', 'right', 'bottom', 'left'], RED);
    const b = cellAt(out, 0, 0)!.border!;
    expect(b).toEqual(RED);
    // 真的塌了，不是「四条恰好同值」：判据是那四个键**一个都不在**
    expect(['top', 'right', 'bottom', 'left'].some((s) => s in b)).toBe(false);
  });

  it('半条线（只有 `style`）⇒ 缺的字段按缺省补齐（实线 / 1px / `#333`）', () => {
    const out = setCellSides(tbl(2, 2), TL, ['top'], { style: 'dashed' });
    expect(cellAt(out, 0, 0)!.border).toEqual({ top: { style: 'dashed', weight: 1, color: '#333333' } });
  });

  it('`{style: "none"}` ⇒ **明说这条不要**：表级有网格也压得住（这才叫「单独设置」）', () => {
    const t = setTableBorderPreset(tbl(2, 2), null, 'grid');
    const out = setCellSides(t, TL, ['top'], { style: 'none' });
    expect(edgeLineOf(out, 0, 0, 'top', 1, 1)).toBeUndefined(); // 自己那条边赢，回落不到表级
    expect(drawnEdgesOf(out, box(out, 0, 0)).top).toBe(false);
    // 阴性对照：**没点名的那几条边**照样画着表级那条线（不是整格关掉）
    expect(drawnEdgesOf(out, box(out, 0, 0)).bottom).toBe(true);
    expect(drawnEdgesOf(out, box(out, 0, 0)).left).toBe(true);
  });

  it('阳性对照（同一条判据的另一头）：点名 `top` 设红线 ⇒ 那条边就是红的', () => {
    const out = setCellSides(setTableBorderPreset(tbl(2, 2), null, 'grid'), TL, ['top'], RED);
    expect(edgeLineOf(out, 0, 0, 'top', 1, 1)).toEqual(RED);
    expect(drawnEdgesOf(out, box(out, 0, 0)).top).toBe(true);
  });

  it('🔴 只写选中的那几格：没碰的格**连对象都没换**（`toBe` 同一个引用）', () => {
    const t = tbl(3, 3);
    const out = setCellSides(t, ONE, ['top'], RED);
    expect(cellAt(out, 0, 0)).toBe(cellAt(t, 0, 0));
    expect(cellAt(out, 2, 2)).toBe(cellAt(t, 2, 2));
    expect(cellAt(out, 1, 1)).not.toBe(cellAt(t, 1, 1)); // 碰了的那一格才是新对象
  });

  it('合并格按**相交**算：只圈住被盖住的那一半，整格照样改', () => {
    const merged = mergeRect(tbl(3, 3), 0, 0, 0, 1);
    const out = setCellSides(merged, { r0: 0, c0: 1, r1: 0, c1: 1 }, ['top'], RED);
    expect(cellAt(out, 0, 0)!.border).toEqual({ top: RED });
    expect(cellAt(out, 0, 1)).toBeNull(); // 被盖住那一格还是空的（没凭空长出东西）
  });

  it('🔴 一条边都没点亮 ⇒ **原样返回同一个对象**（面板上那排灰着的控件走的就是这条）', () => {
    const t = tbl(2, 2);
    expect(setCellSides(t, ALL, [], RED)).toBe(t);
  });

  it('🔴 没变就返回**原对象**（否则白记一步撤销）', () => {
    const t = tbl(2, 2);
    const a = setCellSides(t, TL, ['top'], RED);
    expect(setCellSides(a, TL, ['top'], RED)).toBe(a); // 同样的边、同样的线
    expect(setCellSides(a, TL, ['top'], { ...RED })).toBe(a); // 值相等的新对象也算没变（比的是语义）
    expect(setCellSides(a, TL, ['bottom'], RED)).not.toBe(a); // 换一条边才是真变了
  });

  it('只改**线型**也是逐边的（`top` 与 `bottom` 各留各的样式）', () => {
    const t = setCellSides(tbl(2, 2), TL, ['top'], RED);
    const out = setCellSides(t, TL, ['bottom'], BLUE);
    expect(cellAt(out, 0, 0)!.border).toEqual({ top: RED, bottom: BLUE });
  });
});

describe('🔴 Ctrl 多选格：`toggleCellRange` / `coalesceRanges` / `asOneRect` —— 用户口径 2026-10-13「表格要支持按住 ctrl 多选单元格」', () => {
  const R = (r0: number, c0: number, r1: number, c1: number): ICanvasCellRange => ({ r0, c0, r1, c1 });
  /** 一片选区的**形状读数**（`r0,c0-r1,c1` 串起来）—— 多块时一眼看清是**哪几块**。 */
  const shapeOf = (rs: ICanvasCellRange[]): string => rs.map((r) => `${r.r0},${r.c0}-${r.r1},${r.c1}`).join(' | ');

  it('空选区上点一格 ⇒ 一个 1×1 的块（Ctrl 点第一格与普通点一格结果一样）', () => {
    expect(toggleCellRange([], 2, 3)).toEqual([R(2, 3, 2, 3)]);
  });

  it('🔴 **同一块里再点一格 ⇒ 减掉**（不是「加第二块」）', () => {
    const a = toggleCellRange([], 0, 0);
    expect(toggleCellRange(a, 0, 0)).toEqual([]); // 减到一格不剩 ⇒ 空数组（调用方据此清成 null）
  });

  it('🔴 **减一格要把它所在那块切成至多四条带**（3×3 挖掉正中 ⇒ 上下两条横带 ＋ 左右两条竖带）', () => {
    const out = toggleCellRange([R(0, 0, 2, 2)], 1, 1);
    expect(shapeOf(out)).toBe('0,0-0,2 | 2,0-2,2 | 1,0-1,0 | 1,2-1,2');
    expect(rangesHave(out, 1, 0)).toBe(true);
    expect(rangesHave(out, 1, 1)).toBe(false); // 🔴 挖掉的那一格真的不在里面了
    expect(rangesHave(out, 0, 1)).toBe(true);
  });

  it('🔴 减**边上**那一格：只切出一条带（1×3 挖掉最左 ⇒ 剩一条 1×2）', () => {
    expect(shapeOf(toggleCellRange([R(0, 0, 0, 2)], 0, 0))).toBe('0,1-0,2');
  });

  it('🔴 **点成一排的相邻格还是「一块」**（不然「选了三个相邻格却合并不了」）', () => {
    let rs = toggleCellRange([], 0, 0);
    rs = toggleCellRange(rs, 0, 1);
    rs = toggleCellRange(rs, 0, 2);
    expect(shapeOf(rs)).toBe('0,0-0,2');
    expect(asOneRect(rs)).toEqual(R(0, 0, 0, 2));
  });

  it('🔴 **隔着一格点的两块各是各的**（并起来会把中间那一格也吃掉）', () => {
    let rs = toggleCellRange([], 0, 0);
    rs = toggleCellRange(rs, 0, 2);
    expect(shapeOf(rs)).toBe('0,2-0,2 | 0,0-0,0');
    expect(rs.length).toBe(2);
    expect(asOneRect(rs)).toBeNull();
    // 🔴 拼起来的判据是「**恰好**拼成矩形」：斜着错开的两块不许并
    expect(coalesceRanges([R(0, 0, 0, 0), R(1, 1, 1, 1)]).length).toBe(2);
  });

  it('🔴 新加的那一块排**最前面**（`ranges[0]` ＝手上最新的 —— 元素库的落点认它）', () => {
    let rs = toggleCellRange([], 0, 0);
    rs = toggleCellRange(rs, 2, 2);
    expect(rs[0]).toEqual(R(2, 2, 2, 2));
  });

  it('`coalesceRanges`：**一块整个盖住另一块**（夹取之后可能出现）⇒ 并成大的那块', () => {
    expect(coalesceRanges([R(0, 0, 2, 2), R(1, 1, 1, 1)])).toEqual([R(0, 0, 2, 2)]);
  });

  it('行 / 列并集：**多块时是并集**（第 1、3 行 ⇒ 正好这两行，中间那一行不进来）', () => {
    const rs = [R(0, 0, 0, 1), R(2, 0, 2, 1)];
    expect(rowsOfRanges(rs)).toEqual([0, 2]);
    expect(colsOfRanges(rs)).toEqual([0, 1]);
    expect(cellCountOfRanges(rs)).toBe(4); // 按行列数数，不是「几块」
  });

  it('🔴 `patchCellsIn`：**逐块都写到**，一块没命中就返回**原对象**（不白记一步撤销）', () => {
    const t = tbl(3, 3);
    const out = patchCellsIn(t, [R(0, 0, 0, 0), R(2, 2, 2, 2)], { fill: '#eee' });
    expect(cellAt(out, 0, 0)!.fill).toBe('#eee');
    expect(cellAt(out, 2, 2)!.fill).toBe('#eee');
    expect(cellAt(out, 1, 1)!.fill).toBeUndefined(); // 🔴 中间那一格一个字节不动
    expect(patchCellsIn(t, [], { fill: '#eee' })).toBe(t);
  });

  it('🔴 **一块时与单块那条路逐位相同**（`patchCellsIn` ＝ `patchCells`；老路径一个字节不变）', () => {
    const t = tbl(3, 3);
    const rg = R(0, 1, 1, 2);
    expect(patchCellsIn(t, [rg], { pad: 9 })).toEqual(patchCells(t, rg, { pad: 9 }));
  });

  it('`normRanges`：**逐块夹到表内、顺序照旧**（不排序 —— 排序会把最新那块挪走）', () => {
    const t = tbl(2, 2);
    const out = normRanges(t, [R(5, 5, 9, 9), R(0, 0, 0, 0)]);
    expect(shapeOf(out)).toBe('1,1-1,1 | 0,0-0,0');
  });

  it('🔴 `normRanges`：**夹取把两块压到同一处 ⇒ 并成一块**（真机走查逮到的那一条）', () => {
    // Ctrl 选了第 1、3 两行 ⇒ 点「删除行」⇒ 两行都没了，都夹到剩下来的那一行上。
    // 不并的话 `ranges` 里躺着两块一模一样的东西：屏幕上叠着看不出来，但
    // 卡头会写「已选 4 格」（表里只剩 2 格）、「合并」照样灰着还说「选了好几块不相邻的格子」。
    const one = tbl(2, 1); // 删完只剩的那一行（3 行 → 1 行）
    expect(shapeOf(normRanges(one, [R(0, 0, 0, 1), R(2, 0, 2, 1)]))).toBe('0,0-0,1');
    // 同样的事在两块都越界时也成立（`tbl(2, 2)` 上两块全越到同一格）
    const two = tbl(2, 2);
    expect(shapeOf(normRanges(two, [R(7, 7, 7, 7), R(9, 9, 9, 9)]))).toBe('1,1-1,1');
  });

  it('🔴 `normRanges`：并完之后 **`ranges[0]` 还是原来最靠前的那一块**（顺序这条命被保住）', () => {
    // 三块，好让「并进下标小的那个」与「丢掉下标小的、留下大的」分得开：
    // 并的是下标小的那一头（`coalesceRanges` 的 `out[i] = …`，`splice(j,1)`）。
    const t = tbl(4, 3);
    const out = normRanges(t, [R(2, 3, 2, 3), R(2, 1, 2, 2), R(0, 0, 0, 0)]);
    expect(shapeOf(out)).toBe('2,1-2,3 | 0,0-0,0'); // 头一块并掉了右邻，**仍排在头一个**
    expect(out[0]).toEqual(R(2, 1, 2, 3));
  });

  it('阴性对照：`normRanges` **真不相邻的两块一块都不并**（并了就说明判据过宽）', () => {
    const t = tbl(3, 3);
    expect(shapeOf(normRanges(t, [R(0, 0, 0, 0), R(2, 1, 2, 1)]))).toBe('0,0-0,0 | 2,1-2,1');
  });

  it('`anchorsOfRanges`：与 `selectionBoxOf` **同一套相交判据**（合并格被选到一半也算整格）', () => {
    const t = mergeRect(tbl(2, 2), 0, 0, 0, 1); // 第一行并成一格
    const hit = anchorsOfRanges(t, [R(0, 1, 0, 1)]); // 只点到被盖住的那一半
    expect(hit.length).toBe(1);
    expect(hit[0].r).toBe(0);
    expect(hit[0].c).toBe(0); // 锚点是左边那一格（整跨一起算）
    expect(anchorsOfRanges(t, [])).toEqual([]);
  });

  it('阴性对照：`asOneRect` 只在**恰好一块**时给东西（空数组 ⇒ `null`，不是 `undefined` 那种「随便吧」）', () => {
    expect(asOneRect([])).toBeNull();
    expect(asOneRect([R(1, 1, 1, 1)])).toEqual(R(1, 1, 1, 1));
  });
});

describe('🔴 行高：**只改这一行**、表格被推着走（用户口径 2026-10-13 第一百一十三轮）', () => {
  // 用户原话：「表格改变行高的时候，**不要改变其它行**，让表格被推着走」——
  // 作废第八十轮那条「相邻两行互相借、表框高一个像素不动」（真机上读起来是「拖上面那行、
  // 下面那行跟着塌」）。两条路（拖行分界线 / 右栏「行尺寸」）共用同一支 `rowHeightPatch`。
  const sumOf = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0);
  /** 三行、第 0 行格里有件 ⇒ **三行的内容地板互不相同**。这是下面那几条阴性对照的地基：
   *  地板一样的话「按比例摊给各行」与「只动一行」算出来的数会撞在一起，判据就成了摆设。 */
  const uneven = (): ICanvasTableEl => putKids({ ...tbl(2, 3), h: 300 }, [[0, 0, [kid(0, 0, 150)]]]);

  it('🔴 **只改这一行、其余各行一个像素不动**；表格的高跟着走（`h = ΣrowH`）', () => {
    const t = uneven();
    const base = baseRowHeightsOf(t);
    const rh = rowHeightsOf(t);
    const { h, rowH } = rowHeightPatch(rh, base, 1, rh[1] + 60);
    expect(rowH[0]).toBe(rh[0]); // ← 这一条就是这一轮的全部诉求
    expect(rowH[2]).toBe(rh[2]);
    expect(rowH[1]).toBe(rh[1] + 60);
    expect(h).toBe(sumOf(rh) + 60); // 表高**跟着长**（不是「互相借、表框高一个像素不动」）
    expect(rowHeightsOf({ ...t, h, rowH })).toEqual(rowH); // 写什么画什么（幂等的地基）
  });

  it('阴性对照：**列那一轴那条算法**（`percentagesAfterEdit`）会把三行都动一遍 —— 正是这一轮要治的那件事', () => {
    const rh = rowHeightsOf(uneven());
    const before = rh.map((p) => Math.round((p / sumOf(rh)) * 100));
    const after = percentagesAfterEdit(rh, 1, 50);
    expect(after[1]).toBe(50);
    expect(after[0]).not.toBe(before[0]); // 别的两行被摊了（行这一轴从此不走这一条）
    expect(after[2]).not.toBe(before[2]);
  });

  it('地板：写一个比这一行内容地板还矮的数 ⇒ 顶回地板，表高跟着缩到那一份', () => {
    const t = uneven();
    const base = baseRowHeightsOf(t);
    const rh = rowHeightsOf(t);
    const { rowH, h } = rowHeightPatch(rh, base, 0, -1000);
    expect(rowH[0]).toBe(base[0]); // 绝不把格里的件裁掉（这一族最不能接受的方向）
    expect(h).toBe(base[0] + rh[1] + rh[2]);
  });

  it('`rowPxForPct`：解的是 `q/(O+q) = v/100`（**其余各行之和**当分母，与这一行现在多高无关）', () => {
    expect(rowPxForPct([100, 100, 100], 0, 50)).toBe(200); // 其余两行 200 ⇒ 它也得 200 才是 50%
    expect(rowPxForPct([100, 100, 100], 0, 25)).toBe(67); // 200·25/75
    expect(rowPxForPct([100, 400, 100], 1, 50)).toBe(200); // 换一行、其余之和不同 ⇒ 另一个数
  });

  it('🔴 **填什么就读回什么**（受控输入唯一的契约）：`rowPxForPct` ＋ `rowHeightPatch` 走一趟再按占比读回来', () => {
    const t = uneven();
    const base = baseRowHeightsOf(t);
    const rh = rowHeightsOf(t);
    for (const v of [10, 25, 40, 60, 90]) {
      const { h, rowH } = rowHeightPatch(rh, base, 1, rowPxForPct(rh, 1, v));
      expect(rowHeightsOf({ ...t, h, rowH })).toEqual(rowH); // 逐行还原（幂等）
      expect(Math.abs(Math.round((rowH[1] / h) * 100) - v)).toBeLessThanOrEqual(1);
    }
  });

  it('`v` 夹在 1..99（`0` / `100` / 负数 / `NaN` 都落到两头，不会解出 0 或无穷）', () => {
    expect(rowPxForPct([100, 100], 0, 0)).toBe(rowPxForPct([100, 100], 0, 1));
    expect(rowPxForPct([100, 100], 0, 100)).toBe(rowPxForPct([100, 100], 0, 99));
    expect(rowPxForPct([100, 100], 0, -5)).toBe(rowPxForPct([100, 100], 0, 1));
    expect(rowPxForPct([100, 100], 0, Number.NaN)).toBe(rowPxForPct([100, 100], 0, 1));
  });

  it('单行表 / 越界的行号：不炸、也不动别的行（`other = 0` ⇒ 0，由 `rowHeightPatch` 顶到地板）', () => {
    expect(rowPxForPct([100], 0, 50)).toBe(0);
    const t = uneven();
    const base = baseRowHeightsOf(t);
    const rh = rowHeightsOf(t);
    const out = rowHeightPatch(rh, base, 99, 80); // 越界 ⇒ 夹到最后一行
    expect(out.rowH[2]).toBe(80);
    expect(out.rowH[0]).toBe(rh[0]);
  });

  it('入参**一个数都不动**（纯函数：拖动那条路每一帧都拿按下那一刻的快照喂它）', () => {
    const rh = [50, 60, 70];
    const base = [10, 10, 10];
    rowHeightPatch(rh, base, 1, 999);
    expect(rh).toEqual([50, 60, 70]);
    expect(base).toEqual([10, 10, 10]);
  });

  it('`h` 恰好是各行之和 —— 与「把表拖高、富余摊给各行」那条路**同一个不变量**', () => {
    const t = uneven();
    const { h, rowH } = rowHeightPatch(rowHeightsOf(t), baseRowHeightsOf(t), 2, 200);
    expect(sumOf(rowH)).toBe(h);
    expect(rowHeightsOf({ ...t, h, rowH })).toEqual(rowH);
  });
});

describe('🔴 列宽：填**像素**就钉死那个像素（用户口径 2026-10-13 第一百一十四轮）', () => {
  // 用户原话：「列尺寸和行尺寸要和宽高**一样支持设置百分比和数值**」，追问后钉的口径是
  // 「**数值=像素，框里显示像素**」。于是列那一轴从「只有百分比一种写法」变成两种：
  // 百分比照旧走 `percentagesAfterEdit`（整数百分比，第八十轮起逐字节没动），
  // 像素走这一支 `colWidthPatch` —— **同一件事的两种精度**，都是「第 i 格独占它那一份、
  // 余量按原来的相对比例摊给其余各格」，区别只在用户填的那个数是什么单位。
  // ⚠️ 行那一轴**没有**像素这一支的孪生（它走 `rowHeightPatch`：「别的行一个像素不动、
  // 表高被推着走」）—— 两轴故意不同，见 `rowHeightPatch` 的文档头。
  const sumOf = (a: readonly number[]): number => a.reduce((x, y) => x + y, 0);

  it('🔴 **只钉住这一列**：别的列按**原来的相对比例**吃掉剩下的（Σ 守恒 ⇒ 表宽一个像素不变）', () => {
    const out = colWidthPatch([100, 200, 300], 1, 400);
    expect(out[1]).toBe(400);
    expect(sumOf(out)).toBe(600); // ← Σ 不动：`widthsFrom` 只认比例，Σ 变了表宽就跟着变
    expect(out[0] / out[2]).toBeCloseTo(100 / 300, 6); // 其余两列的相对关系原样保留
  });

  it('🔴 **填什么就读回什么**（受控输入唯一的契约）：写进 `colW` 再经 `colWidthsOf` 读回来', () => {
    const t = tbl(3, 2); // w = 400、3 列
    for (const target of [50, 100, 200, 300]) {
      const out = colWidthPatch(colWidthsOf(t), 0, target);
      const read = colWidthsOf({ ...t, colW: out });
      expect(read[0]).toBe(target); // 填 200 画出来就是 200（不是「填 200 得 199」）
      expect(sumOf(read)).toBe(400); // 表宽一个像素不变
    }
  });

  it('🔴 **与百分比那一支的差别**（用户为何要两种写法）：1% 的粒度落在窄表上就是一两个像素', () => {
    const t = tbl(3, 2); // 400 宽 3 列 ⇒ [133, 133, 134]，想要 117 px ＝ 29.25%
    const px = colWidthsOf(t);
    expect(colWidthsOf({ ...t, colW: percentagesAfterEdit(px, 0, 29) })[0]).toBe(116); // 只能填 29%
    expect(colWidthsOf({ ...t, colW: colWidthPatch(px, 0, 117) })[0]).toBe(117); // 填 117 就是 117
  });

  it('钉一个**装不下**的数 ⇒ 其余各列各留 ≥1 像素（超出的部分被夹回 `Σ − (n−1)`）', () => {
    // 不做这一夹的话其余列会被 `widthsFrom` 兜底成 1、合计超过表宽 ⇒ **最后一列被悄悄吃掉一截**
    //（症状是「钉完最后一列反而变窄」）
    expect(colWidthPatch([133, 133, 134], 0, 1000)).toEqual([398, 1, 1]);
    // 读回来合计**仍恰好**是表宽（末列吃余数那一层还在）
    const read = colWidthsOf({ ...tbl(3, 2), colW: colWidthPatch([133, 133, 134], 0, 1000) });
    expect(read).toEqual([398, 1, 1]);
    expect(sumOf(read)).toBe(400);
  });

  it('单列的表：没有「其余各列」可言，给什么是什么（不炸、也不除零）', () => {
    expect(colWidthPatch([400], 0, 250)).toEqual([250]);
    expect(colWidthPatch([], 0, 250)).toEqual([250]);
  });

  it('越界的列号：夹回最后一列（与 `rowHeightPatch` 同一条）', () => {
    const out = colWidthPatch([100, 100, 100], 99, 200);
    expect(out[2]).toBe(200);
    expect(out).toEqual([50, 50, 200]);
  });

  it('摊出来的其余各列**取到两位小数**（`.ick` 里不留 `466.66666666666663` 那种噪声）', () => {
    const out = colWidthPatch([500, 100, 200], 0, 100);
    expect(out).toEqual([100, 233.33, 466.67]);
    expect(sumOf(out)).toBeCloseTo(800, 6); // Σ 守恒（两位小数内）
  });

  it('入参**一个数都不动**（纯函数：右栏那排每次提交都拿当前生效的那一份喂它）', () => {
    const px = [100, 200, 300];
    colWidthPatch(px, 1, 400);
    expect(px).toEqual([100, 200, 300]);
  });

  it('🔴 **幂等**：拿结果再钉一次同一个数 ⇒ 逐位不变（连点两次「失焦」不会漂）', () => {
    const once = colWidthPatch([100, 200, 300], 1, 400);
    expect(colWidthPatch(once, 1, 400)).toEqual(once);
  });
});

describe('reorientTable —— 水平/垂直表格互转', () => {
  /** 直接造模型里的表（`tableFromHtml` 要走 `DOMParser`，node 单测里没有 DOM）。 */
  const table = (rows: string[][]): ICanvasTableEl => {
    const cols = Math.max(1, ...rows.map((r) => r.length));
    const t = tbl(cols, rows.length);
    rows.forEach((row, r) =>
      row.forEach((text, c) => {
        t.grid[r]![c]!.children = [newElement('text', 0, 0, 0, { w: 40, h: 20, text, tier: 'body' } as never)];
      }),
    );
    return t;
  };
  const textsOf = (t: ICanvasTableEl) =>
    t.grid.map((row) => row.map((c) => (c ? c.children.map((k) => (k as { text?: string }).text ?? '').join('') : '')));

  it('水平 1×N → 垂直 N×1：顺序不变、两轴自适应', () => {
    const t = table([['A', 'B', 'C', 'D']]);
    const out = reorientTable(t, 'vertical')!;
    expect(out.cols).toBe(1);
    expect(textsOf(out)).toEqual([['A'], ['B'], ['C'], ['D']]);
    expect(out.autoW).toBe('span');
    expect(out.autoH).toBe('content');
    expect(out.colW).toBeUndefined();
    expect(out.rowH).toBeUndefined();
    expect(out.colWByRow).toBeUndefined();
  });

  it('垂直 N×1 → 水平 1×N：顺序不变', () => {
    const t = table([['A'], ['B'], ['C'], ['D']]);
    const out = reorientTable(t, 'horizontal')!;
    expect(out.cols).toBe(4);
    expect(textsOf(out)).toEqual([['A', 'B', 'C', 'D']]);
  });

  it('普通 2×2 摊平：垂直 4×1 / 水平 1×4，阅读序先行后列', () => {
    const t = table([
      ['A', 'B'],
      ['C', 'D'],
    ]);
    expect(textsOf(reorientTable(t, 'vertical')!)).toEqual([['A'], ['B'], ['C'], ['D']]);
    expect(textsOf(reorientTable(t, 'horizontal')!)).toEqual([['A', 'B', 'C', 'D']]);
    // 原表不动
    expect(textsOf(t)).toEqual([
      ['A', 'B'],
      ['C', 'D'],
    ]);
  });

  it('已经是目标方向 ⇒ null；合并格摊开时 cs/rs 清掉', () => {
    const h = table([['A', 'B']]);
    const v = table([['A'], ['B']]);
    expect(reorientTable(h, 'horizontal')).toBeNull();
    expect(reorientTable(v, 'vertical')).toBeNull();
    expect(reorientTable(table([['A']]), 'horizontal')).toBeNull();
    const merged = table([
      ['A', 'B'],
      ['C', 'D'],
    ]);
    merged.grid[0]![0] = { ...merged.grid[0]![0]!, cs: 2 };
    merged.grid[0]![1] = null;
    const out = reorientTable(merged, 'vertical')!;
    expect(out.grid.map((r) => r[0]!.cs)).toEqual([undefined, undefined, undefined]);
    // A 横跨两格（B 本来就被它盖住、是 null），摊平后只剩 A / C / D
    expect(textsOf(out)).toEqual([['A'], ['C'], ['D']]);
  });
});
