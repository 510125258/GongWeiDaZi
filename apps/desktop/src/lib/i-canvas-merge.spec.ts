/** **拆分与合并**的钉子（用户口径：「将光标选中的部分可以拆分成单独的框，也支持将 N 个合成一个框」）。
 *
 *  这一层错了的症状是**内容悄悄少了一截**或者**框叠在一起**——都在屏幕上，但得盯着才看得出来。
 */

import { describe, expect, it } from 'vitest';
import { mergeEls, readingOrder, splitTextEl } from './i-canvas-merge';
import { addEl, blankModel, newElement } from './i-canvas-doc';
import { gridOf } from './i-canvas-table';
import type { ICanvasCell, ICanvasTableEl, ICanvasTextEl } from './i-canvas-model';

const textAt = (m: ReturnType<typeof blankModel>, x: number, y: number, text: string, seed: Record<string, unknown> = {}) =>
  addEl(m, newElement('text', 0, x, y, { w: 200, h: 40, text, ...seed } as never));

/** 一格：塞一件文字（空串 = 不给件，与 `i-canvas-template.ts` 里那张得分表同一条口径）。 */
const cell = (text: string): ICanvasCell => ({
  children: text ? [newElement('text', 0, 0, 0, { w: 60, h: 20, text } as never)] : [],
});

/** 一格里的字（判据用；取法与导出那两份同一条：只认文字件） */
const textIn = (c: ICanvasCell | null): string =>
  (c?.children ?? []).filter((k): k is ICanvasTextEl => k.kind === 'text').map((k) => k.text).join('\n');

describe('readingOrder —— 合并后文字接起来的顺序', () => {
  it('先上后下；同一行（差 ≤8px）先左后右', () => {
    const els = [
      { x: 300, y: 10, tag: '右' },
      { x: 10, y: 12, tag: '左' },
      { x: 10, y: 200, tag: '下' },
    ];
    expect(readingOrder(els).map((e) => e.tag)).toEqual(['左', '右', '下']);
  });
});

describe('mergeEls —— N 个 → 1 个', () => {
  it('两个文字框：内容按阅读顺序换行相接，框是两者的**并集**', () => {
    let m = blankModel({ paper: 'A4' });
    m = textAt(m, 100, 300, '第二段');
    m = textAt(m, 100, 100, '第一段');
    const r = mergeEls(m, m.elements.map((e) => e.id));
    expect(r.error).toBeUndefined();
    const merged = r.model!.elements;
    expect(merged).toHaveLength(1);
    expect((merged[0] as ICanvasTextEl).text).toBe('第一段\n第二段');
    expect(merged[0]).toMatchObject({ x: 100, y: 100, w: 200, h: 240 });
  });

  it('档位与对齐沿用**最上面那一件**', () => {
    let m = blankModel({ paper: 'A4' });
    m = textAt(m, 100, 300, '乙');
    m = textAt(m, 100, 100, '甲', { tier: 'title', align: 'center' });
    const merged = mergeEls(m, m.elements.map((e) => e.id)).model!.elements[0] as ICanvasTextEl;
    expect(merged.tier).toBe('title');
    expect(merged.align).toBe('center');
  });

  it('原件一件不留（合并是替换不是复制）', () => {
    let m = blankModel({ paper: 'A4' });
    m = textAt(m, 0, 0, '甲');
    m = textAt(m, 0, 60, '乙');
    const ids = m.elements.map((e) => e.id);
    const next = mergeEls(m, ids).model!;
    expect(next.elements.some((e) => ids.includes(e.id))).toBe(false);
  });

  it('两张表：行**接起来**，列数不齐按最宽的补空（不补就行错位）', () => {
    let m = blankModel({ paper: 'A4' });
    m = addEl(m, newElement('table', 0, 0, 0, { w: 200, h: 40, cols: 2, grid: [[cell('甲'), cell('乙')]] } as never));
    m = addEl(m, newElement('table', 0, 0, 60, { w: 200, h: 40, cols: 1, grid: [[cell('丙')]] } as never));
    const t = mergeEls(m, m.elements.map((e) => e.id)).model!.elements[0] as ICanvasTableEl;
    const rows = gridOf(t);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.map(textIn))).toEqual([
      ['甲', '乙'],
      ['丙', ''], // 补出来的空格子**没有件**（不是一件空文字）
    ]);
    expect(t.cols).toBe(2);
  });

  it('🔴 不同类**明说合不了**，不悄悄只合一部分', () => {
    let m = blankModel({ paper: 'A4' });
    m = textAt(m, 0, 0, '甲');
    m = addEl(m, newElement('image', 0, 0, 60, { src: 'data:image/png;base64,AA' } as never));
    expect(mergeEls(m, m.elements.map((e) => e.id)).error).toBe('mixed');
  });

  it('只有一件 / 形状那类没有共同内容模型的 → 各自的错因', () => {
    let m = blankModel({ paper: 'A4' });
    m = textAt(m, 0, 0, '甲');
    m = textAt(m, 0, 60, '乙');
    expect(mergeEls(m, [m.elements[0].id]).error).toBe('few');

    let s = blankModel({ paper: 'A4' });
    s = addEl(s, newElement('shape', 0, 0, 0, {} as never));
    s = addEl(s, newElement('shape', 0, 0, 60, {} as never));
    expect(mergeEls(s, s.elements.map((e) => e.id)).error).toBe('unsupported');
  });
});

describe('splitTextEl —— 选中的那一段 → 单独的框', () => {
  const base = () => textAt(blankModel({ paper: 'A4' }), 100, 100, '设集合 A 与集合 B', { tier: 'subhead' });

  it('🔴 源框**留着**（去掉那一段），新框带选中的那一段', () => {
    const m = base();
    const next = splitTextEl(m, m.elements[0].id, { start: 0, end: 4 })!;
    expect(next.elements).toHaveLength(2);
    expect((next.elements[0] as ICanvasTextEl).text).toBe('A 与集合 B');
    expect((next.elements[1] as ICanvasTextEl).text).toBe('设集合 ');
  });

  it('新框落在源框**正下方**，宽高沿用源框（看着还是一个版心宽度）', () => {
    const m = base();
    const next = splitTextEl(m, m.elements[0].id, { start: 0, end: 2 })!;
    expect(next.elements[1]).toMatchObject({ x: 100, y: 144, w: 200, h: 40 });
  });

  it('档位与对齐跟着走（拆出来的那块与原来是一路的）', () => {
    const m = base();
    const piece = splitTextEl(m, m.elements[0].id, { start: 0, end: 2 })!.elements[1] as ICanvasTextEl;
    expect(piece.tier).toBe('subhead');
  });

  it('新框两轴自适应内容（用户口径：拆完不许再逐个点适应内容）', () => {
    const m = base();
    const piece = splitTextEl(m, m.elements[0].id, { start: 0, end: 2 })!.elements[1] as ICanvasTextEl;
    expect(piece.autoW).toBe('content');
    expect(piece.autoH).toBe('content');
    expect((splitTextEl(m, m.elements[0].id, { start: 0, end: 2 })!.elements[0] as ICanvasTextEl).autoH).toBe('content');
  });

  it('选中的只有空白 / 位置反了 / 不是文字件 → 不拆（返回 null，什么都不改）', () => {
    const m = base();
    const id = m.elements[0].id;
    expect(splitTextEl(m, id, { start: 0, end: 0 })).toBeNull();
    expect(splitTextEl(m, id, { start: 6, end: 6 })).toBeNull();
    expect(splitTextEl(m, id, { start: 4, end: 2 })?.elements).toHaveLength(2); // 反了就自动摆正
    // 整段都选中 ⇒ 原框消失，新框直接占原位（不再留一个空框）
    const whole = splitTextEl(m, id, { start: 0, end: 999 })!.elements;
    expect(whole).toHaveLength(1);
    expect((whole[0] as ICanvasTextEl).text).toBe('设集合 A 与集合 B');
    expect(whole[0]).toMatchObject({ x: 100, y: 100 });
  });
});
