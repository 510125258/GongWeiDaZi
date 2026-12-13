/** **识别分栏**的钉子（用户口径 2026-10-18：「把各栏的放入各栏中……还包含跨栏的内容」）。
 *
 *  只测纯计算：单栏 / 两栏 / 三栏 / 跨栏件 / 稀疏页不误判。
 */

import { describe, expect, it } from 'vitest';
import { detectColumns, flowInsertTarget, readingOrderOf, relaxTextSpanning, reorderPageAt, reorderPageFromGeometry, type ICanvasColumnRect } from './i-canvas-columns';
import { addEl, blankModel, newElement } from './i-canvas-doc';
import { columnsOf } from './i-canvas-geometry';

const rect = (x: number, y: number, w: number, h = 40): ICanvasColumnRect => ({ x, y, w, h });
const page = { left: 56, contentW: 682, top: 56, contentH: 1000 };

describe('detectColumns：从识别框推栏位', () => {
  it('单栏（每块都横穿版心）⇒ 1 栏、没有跨栏件', () => {
    const rects = Array.from({ length: 8 }, (_, i) => rect(56, 80 + i * 90, 682));
    const d = detectColumns(rects, page);
    expect(d.count).toBe(1);
    expect(d.columns.every((c) => c === 0)).toBe(true);
    expect(d.spanning.every((s) => !s)).toBe(true);
  });

  it('两栏：左右各一堆，通栏标题是跨栏件', () => {
    const title = rect(56, 56, 682, 30);
    const left = Array.from({ length: 8 }, (_, i) => rect(56, 110 + i * 50, 280));
    const right = Array.from({ length: 8 }, (_, i) => rect(400, 110 + i * 50, 280));
    const d = detectColumns([title, ...left, ...right], page);
    expect(d.count).toBe(2);
    expect(d.gap).toBeGreaterThan(30);
    expect(d.regionLefts[0]).toBe(56);
    expect(d.regionLefts[1]).toBe(400);
    expect(d.spanning[0]).toBe(true);
    expect(d.columns[1]).toBe(0);
    expect(d.columns[9]).toBe(1);
  });

  it('上半页一大段通栏标题/注意事项也挡不住两栏识别', () => {
    const header = rect(56, 56, 682, 320);
    const left = Array.from({ length: 6 }, (_, i) => rect(56, 400 + i * 50, 280));
    const right = Array.from({ length: 6 }, (_, i) => rect(400, 400 + i * 50, 280));
    const d = detectColumns([header, ...left, ...right], page);
    expect(d.count).toBe(2);
    expect(d.spanning[0]).toBe(true);
  });

  it('通栏大表也算跨栏（够宽）', () => {
    const left = Array.from({ length: 6 }, (_, i) => rect(56, 110 + i * 50, 280));
    const right = Array.from({ length: 6 }, (_, i) => rect(400, 110 + i * 50, 280));
    const table = rect(56, 500, 682, 80);
    const d = detectColumns([...left, ...right, table], page);
    expect(d.count).toBe(2);
    expect(d.spanning[d.spanning.length - 1]).toBe(true);
  });

  it('贴在左栏右缘的窄件不是跨栏', () => {
    const left = Array.from({ length: 6 }, (_, i) => rect(56, 110 + i * 50, 200));
    const right = Array.from({ length: 6 }, (_, i) => rect(400, 110 + i * 50, 280));
    const edge = rect(270, 200, 60);
    const d = detectColumns([...left, ...right, edge], page);
    expect(d.count).toBe(2);
    expect(d.columns[d.columns.length - 1]).toBe(0);
    expect(d.spanning[d.spanning.length - 1]).toBe(false);
  });

  it('三栏：两条空档', () => {
    const p = { left: 56, contentW: 900, top: 56, contentH: 800 };
    const a = Array.from({ length: 5 }, (_, i) => rect(56, 100 + i * 40, 200));
    const b = Array.from({ length: 5 }, (_, i) => rect(330, 100 + i * 40, 200));
    const c = Array.from({ length: 5 }, (_, i) => rect(604, 100 + i * 40, 200));
    const d = detectColumns([...a, ...b, ...c], p);
    expect(d.count).toBe(3);
    expect(d.regionLefts).toEqual([56, 330, 604]);
    expect(d.columns[0]).toBe(0);
    expect(d.columns[5]).toBe(1);
    expect(d.columns[10]).toBe(2);
  });

  it('单栏页里一排小图标（中间有大空档）也不会被误判成两栏', () => {
    const text = Array.from({ length: 8 }, (_, i) => rect(56, 80 + i * 80, 682));
    // 一行 4 个小图标，中间留了两个大空档 —— 但整页正文横穿这些 x，不是 gutter
    const icons = [rect(60, 760, 40, 40), rect(220, 760, 40, 40), rect(480, 760, 40, 40), rect(640, 760, 40, 40)];
    expect(detectColumns([...text, ...icons], page).count).toBe(1);
  });

  it('稀疏的单栏页不会被误判成多栏', () => {
    const rects = [rect(200, 80, 200), rect(200, 200, 200), rect(200, 320, 200), rect(200, 440, 200)];
    expect(detectColumns(rects, page).count).toBe(1);
  });

  it('块太少 / 页几何无效 ⇒ 单栏', () => {
    expect(detectColumns([rect(56, 56, 100)], page).count).toBe(1);
    expect(detectColumns([rect(56, 56, 100)], { ...page, contentW: 0 }).count).toBe(1);
  });
});

describe('readingOrderOf：先把顺序排好', () => {
  const rects: ICanvasColumnRect[] = [
    { x: 56, y: 100, w: 200, h: 30 }, // 0 左一
    { x: 56, y: 160, w: 200, h: 30 }, // 1 左二
    { x: 400, y: 100, w: 200, h: 30 }, // 2 右一
    { x: 400, y: 160, w: 200, h: 30 }, // 3 右二
  ];
  const columns = [0, 0, 1, 1];
  const spanning = [false, false, false, false];

  it('无跨栏：先竖后横 —— 左栏上下读完，再右栏', () => {
    const ranks = readingOrderOf(rects, columns, spanning, 2);
    // 左一 < 左二 < 右一 < 右二
    expect(ranks[0]).toBeLessThan(ranks[1]);
    expect(ranks[1]).toBeLessThan(ranks[2]);
    expect(ranks[2]).toBeLessThan(ranks[3]);
  });

  it('有跨栏件：它按自己的 y 把内容切成段，段内仍按栏读', () => {
    const withSpan: ICanvasColumnRect[] = [
      ...rects,
      { x: 56, y: 130, w: 682, h: 20 }, // 4 跨栏（在左一之后、左二之前）
    ];
    const cols2 = [...columns, -1];
    const span2 = [...spanning, true];
    const ranks = readingOrderOf(withSpan, cols2, span2, 2);
    // 段一：左一 → 右一；跨栏；段二：左二 → 右二
    expect(ranks[0]).toBeLessThan(ranks[2]);
    expect(ranks[2]).toBeLessThan(ranks[4]);
    expect(ranks[4]).toBeLessThan(ranks[1]);
    expect(ranks[1]).toBeLessThan(ranks[3]);
  });

  it('单栏：按 y/x（同一行从左到右）', () => {
    const ranks = readingOrderOf(rects, [0, 0, 0, 0], spanning, 1);
    // (y100,x56) → (y100,x400) → (y160,x56) → (y160,x400)
    expect(ranks[0]).toBeLessThan(ranks[2]);
    expect(ranks[2]).toBeLessThan(ranks[1]);
    expect(ranks[1]).toBeLessThan(ranks[3]);
  });
});

describe('readingOrderOf：同一行带内从左到右', () => {
  it('图在右侧、y 略高，也要排在左边那道题之后', () => {
    const rects: ICanvasColumnRect[] = [
      { x: 56, y: 100, w: 600, h: 100 }, // 0 题干
      { x: 700, y: 80, w: 100, h: 60 }, // 1 右侧插图（y 更靠上）
    ];
    const ranks = readingOrderOf(rects, [0, 0], [false, false], 2);
    expect(ranks[0]).toBeLessThan(ranks[1]);
  });
});

describe('relaxTextSpanning：普通正文不再被误标成跨栏', () => {
  const text = (seed: Record<string, unknown>) =>
    newElement('text', 0, 56, 100, { w: 200, h: 21, text: '字', spanning: true, ...seed } as never);

  it('colFit：左对齐/未设对齐的文字跨栏去掉；居中标题保留；表格保留', () => {
    let m = blankModel({ cols: 2, colFit: true, flow: true });
    const left = text({ text: '普通正文' });
    const centered = text({ text: '标题', align: 'center' });
    const table = newElement('table', 0, 56, 300, { cols: 1, grid: [[{ children: [] }]], spanning: true } as never);
    m = addEl(addEl(addEl(m, left), centered), table);
    const out = relaxTextSpanning(m);
    const byText = (t: string) => out.elements.find((e) => (e as { text?: string }).text === t)!;
    expect(byText('普通正文').spanning).toBeUndefined();
    expect(byText('标题').spanning).toBe(true);
    expect(out.elements.find((e) => e.kind === 'table')!.spanning).toBe(true);
  });

  it('非 colFit 模型一个字节不动', () => {
    const m = addEl(blankModel({ cols: 2 }), text({ text: '正文' }));
    expect(relaxTextSpanning(m)).toBe(m);
  });
});


describe('reorderPageFromGeometry：拖完按新位置更新 order', () => {
  const make = () => {
    let m = blankModel({ paper: 'A4', cols: 2, colGap: 24, flow: true });
    const l1 = newElement('text', 0, 56, 100, { w: 100, h: 21, text: '左上' } as never);
    const l2 = newElement('text', 0, 56, 200, { w: 100, h: 21, text: '左下' } as never);
    const r1 = newElement('text', 0, 409, 100, { w: 100, h: 21, text: '右上' } as never);
    const r2 = newElement('text', 0, 409, 200, { w: 100, h: 21, text: '右下' } as never);
    m = addEl(addEl(addEl(addEl(m, l1), l2), r1), r2);
    return { m, l1, l2, r1, r2 };
  };
  const orderOf = (m: ReturnType<typeof make>['m'], id: string) => m.elements.find((e) => e.id === id)!.order!;

  it('按当前版面写 order：先左栏上下，再右栏上下', () => {
    const { m, l1, l2, r1, r2 } = make();
    const out = reorderPageFromGeometry(m, 0);
    expect([orderOf(out, l1.id), orderOf(out, l2.id), orderOf(out, r1.id), orderOf(out, r2.id)]).toEqual([0, 1, 2, 3]);
  });

  it('把左上拖到左下下面后再算 ⇒ 它在左栏里的次序跟着变', () => {
    const { m, l1, l2 } = make();
    const moved = m.elements.map((e) =>
      e.id === l1.id ? { ...e, y: 300 } : e,
    );
    const out = reorderPageFromGeometry({ ...m, elements: moved }, 0);
    expect(orderOf(out, l2.id)).toBeLessThan(orderOf(out, l1.id));
  });

  it('onlyIfMissing：已有完整 order 的页面原样返回', () => {
    const { m } = make();
    const once = reorderPageFromGeometry(m, 0);
    expect(reorderPageFromGeometry(once, 0, { onlyIfMissing: true })).toBe(once);
  });
});

describe('拖动排序：按指针插入，其它件相对次序不动', () => {
  const content = { left: 56, top: 56, width: 682, height: 1000 };
  const make = () => {
    let m = blankModel({ paper: 'A4', cols: 2, colGap: 24, flow: true });
    const l1 = newElement('text', 0, 56, 100, { w: 100, h: 21, text: '左上' } as never);
    const l2 = newElement('text', 0, 56, 200, { w: 100, h: 21, text: '左下' } as never);
    const r1 = newElement('text', 0, 409, 100, { w: 100, h: 21, text: '右上' } as never);
    const r2 = newElement('text', 0, 409, 200, { w: 100, h: 21, text: '右下' } as never);
    m = addEl(addEl(addEl(addEl(m, l1), l2), r1), r2);
    return { m, l1, l2, r1, r2 };
  };
  const orderSeq = (m: ReturnType<typeof make>['m']) =>
    [...m.elements].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((e) => e.id);

  it('单栏：指针越过邻居中心才插到它后面；只动被拖件', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    const a = newElement('text', 0, 56, 100, { w: 100, h: 21, text: 'A' } as never);
    const b = newElement('text', 0, 56, 200, { w: 100, h: 21, text: 'B' } as never);
    const c = newElement('text', 0, 56, 300, { w: 100, h: 21, text: 'C' } as never);
    m = addEl(addEl(addEl(m, a), b), c);
    const slot = flowInsertTarget(m.elements, null, content, { x: 100, y: 250 }, a.id)!;
    expect(slot.index).toBe(1); // 除 a 外 [b,c]；指针过了 b 的中心、没到 c 的
    const out = reorderPageAt(m, 0, a.id, slot.index);
    expect(orderSeq(out)).toEqual([b.id, a.id, c.id]);
  });

  it('两栏：拖到右栏两件之间，左侧原有次序完全不动', () => {
    const { m, l1, l2, r1, r2 } = make();
    const cols = columnsOf(m.setup);
    const slot = flowInsertTarget(m.elements, cols, content, { x: 500, y: 160 }, l1.id)!;
    // 除 l1 外：[l2(左), r1(右上), r2(右下)]；指针在 r1 中心之下、r2 中心之上 ⇒ 插在 r2 前
    expect(slot.index).toBe(2);
    expect(slot.x).toBe(cols!.left + (cols!.colW + cols!.gap)); // 插入线画在右栏
    const out = reorderPageAt(m, 0, l1.id, slot.index);
    expect(orderSeq(out)).toEqual([l2.id, r1.id, l1.id, r2.id]);
  });

  it('插到末尾：index 超出时夹到末尾', () => {
    const { m, l1, l2, r1, r2 } = make();
    const out = reorderPageAt(m, 0, l1.id, 99);
    expect(orderSeq(out)).toEqual([l2.id, r1.id, r2.id, l1.id]);
  });
});
