import { describe, expect, it } from 'vitest';
import { newElement } from './i-canvas-doc';
import { newCell } from './i-canvas-table';
import { alignNumericColumns, centerTableHeader, equalizeTableColumns, fitTableColumns } from './i-canvas-table-align';
import type { ICanvasTableEl } from './i-canvas-model';

const text = (t: string) => newElement('text', 0, 0, 0, { text: t, w: 40, h: 20 } as never);
const table = (grid: ReturnType<typeof newCell>[][], seed: Record<string, unknown> = {}) =>
  newElement('table', 0, 0, 0, { cols: grid[0]!.length, grid, ...seed } as never) as ICanvasTableEl;

describe('表格一键对齐（2026-10-19 试卷各种对齐）', () => {
  it('列宽均分：colW 全 1，逐行列宽清掉', () => {
    const t = table([[newCell([text('甲')]), newCell([text('乙')])]], { colW: [3, 1], colWByRow: [[3, 1]] });
    expect(equalizeTableColumns(t)).toEqual({ colW: [1, 1], colWByRow: undefined });
  });

  it('表头居中：只改首行的水平/垂直对齐', () => {
    const t = table([[newCell([text('表头')]), newCell([text('值')])], [newCell([text('甲')]), newCell([text('1')])]]);
    const grid = centerTableHeader(t).grid;
    expect(grid[0]![0]).toMatchObject({ align: 'center', valign: 'center' });
    expect(grid[0]![1]).toMatchObject({ align: 'center', valign: 'center' });
    expect(grid[1]![0]!.align).toBeUndefined();
  });

  it('数字列右对齐：整列都是数字才改；有文字的那一列不动', () => {
    const t = table([
      [newCell([text('项目')]), newCell([text('金额')])],
      [newCell([text('甲')]), newCell([text('1,234.5')])],
      [newCell([text('乙')]), newCell([text('12%')])],
    ]);
    const grid = alignNumericColumns(t).grid;
    expect(grid[0]![0]!.align).toBeUndefined(); // 项目列有文字
    expect(grid[1]![0]!.align).toBeUndefined();
    expect(grid[0]![1]!.align).toBeUndefined(); // 表头不跟着数据右对齐
    expect(grid[1]![1]!.align).toBe('end');
    expect(grid[2]![1]!.align).toBe('end');
  });
});

describe('表格按内容分列宽（2026-10-19 试卷各种对齐）', () => {
  it('长文字那一列拿到更大比例，短文字列更窄', () => {
    const t = table([
      [newCell([text('很长很长的一段文字')]), newCell([text('1')])],
      [newCell([text('甲')]), newCell([text('2')])],
    ]);
    const colW = fitTableColumns(t).colW;
    expect(colW).toHaveLength(2);
    expect(colW[0]!).toBeGreaterThan(colW[1]!);
  });
});
