import { describe, expect, it } from 'vitest';
import { addEl, blankModel, newElement } from './i-canvas-doc';
import { reflow } from './i-canvas-flow';
import { autoKeepQuestionGroups } from './i-canvas-keep';

describe('保持同页（2026-10-19 试卷各种对齐）', () => {
  const build = (keep: boolean) => {
    let m = blankModel({ paper: 'A4', flow: true });
    m = addEl(m, newElement('text', 0, 56, 56, { w: 600, h: 800, text: '大块', tier: 'body' }));
    m = addEl(m, newElement('text', 0, 56, 900, { w: 600, h: 150, text: '题', tier: 'body', ...(keep ? { keepTogether: 'g' } : {}) }));
    m = addEl(m, newElement('text', 0, 56, 1060, { w: 600, h: 150, text: '选项', tier: 'body', ...(keep ? { keepTogether: 'g' } : {}) }));
    return reflow(m, { hug: false });
  };

  it('不设 keep：第二件留在第 1 页，第三件被挤到第 2 页', () => {
    const out = build(false);
    expect(out.elements.map((e) => e.page)).toEqual([0, 0, 1]);
  });

  it('同一组：放不下就整组挪到第 2 页，不拆开', () => {
    const out = build(true);
    expect(out.elements.map((e) => e.page)).toEqual([0, 1, 1]);
  });
});

describe('基线网格（2026-10-19 试卷各种对齐）', () => {
  it('每一行起点吸到网格线（相对版心顶）', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    m = { ...m, setup: { ...m.setup, baselineGrid: 20 } };
    for (let i = 0; i < 4; i += 1) {
      m = addEl(m, newElement('text', 0, 56, 56 + i * 37, { w: 600, h: 21, text: `第${i}件`, tier: 'body' }));
    }
    const out = reflow(m, { hug: false });
    for (const el of out.elements) expect((el.y - 56) % 20).toBe(0);
  });
});

describe('自动题组保持同页（2026-10-19）', () => {
  it('题干 + 连续选项框写同一组；没选项的题不分组', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    m = addEl(m, newElement('text', 0, 56, 0, { w: 600, h: 20, text: '1. 题干', tier: 'body' }));
    m = addEl(m, newElement('text', 0, 56, 30, { w: 600, h: 20, text: 'A. 甲', tier: 'body' }));
    m = addEl(m, newElement('text', 0, 56, 60, { w: 600, h: 20, text: 'B. 乙', tier: 'body' }));
    m = addEl(m, newElement('text', 0, 56, 90, { w: 600, h: 20, text: '2. 下一题', tier: 'body' }));
    const out = autoKeepQuestionGroups(m);
    const g = out.elements[0]!.keepTogether;
    expect(g).toBeTruthy();
    expect(out.elements[1]!.keepTogether).toBe(g);
    expect(out.elements[2]!.keepTogether).toBe(g);
    expect(out.elements[3]!.keepTogether).toBeUndefined();
  });
});
