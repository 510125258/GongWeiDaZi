/** **对齐还原 / 批量对齐**的钉子（用户口径 2026-10-18：「包括各种对齐等等」）。
 *
 *  守三件事：
 *  ① 识别框的左右留白能推出左/中/右，但**保守**（正文长块不会被判成右对齐）；
 *  ② 多选一键对齐：文字铺满 + `align`，图片/表格只挪 `x`、尺寸不动；
 *  ③ 没变就返回同一个对象。
 */

import { describe, expect, it } from 'vitest';
import { addEl, blankModel, geometryOfPage, newElement } from './i-canvas-doc';
import { alignQuestionNumbers, alignSelection, distributeSelection, inferTextAlignFromBox } from './i-canvas-align';
import type { ICanvasDocModel, ICanvasImageEl, ICanvasTableEl, ICanvasTextEl } from './i-canvas-model';

const text = (x: number, w: number, seed: Record<string, unknown> = {}) =>
  newElement('text', 0, x, 100, { w, h: 40, text: '甲', ...seed } as never) as ICanvasTextEl;
const image = (x: number, w: number, h = 80) =>
  newElement('image', 0, x, 200, { w, h, src: 'data:,' } as never) as ICanvasImageEl;
const table = (x: number, w: number) =>
  newElement('table', 0, x, 300, { cols: 1, grid: [[{ children: [] }]], w, h: 80 } as never) as ICanvasTableEl;

const box = (m: ICanvasDocModel) => {
  const geo = geometryOfPage(m, 0);
  return { left: geo.margin.left, contentW: geo.contentW };
};

describe('inferTextAlignFromBox：从识别框推原图对齐', () => {
  const left = 56;
  const contentW = 682;

  it('贴左缘 ⇒ 判不出来（缺省左对齐，不往模型里写 `align`）', () => {
    expect(inferTextAlignFromBox({ x: 56, w: 400, left, contentW })).toBeUndefined();
  });

  it('短块贴右缘 ⇒ 右对齐（「试卷类型：B」那种）', () => {
    expect(inferTextAlignFromBox({ x: 56 + contentW - 120, w: 120, left, contentW })).toBe('right');
  });

  it('左右留白对称 ⇒ 居中（标题）', () => {
    expect(inferTextAlignFromBox({ x: 56 + (contentW - 300) / 2, w: 300, left, contentW })).toBe('center');
  });

  it('正文长块虽然也顶到右缘，但不会被判成右对齐', () => {
    // 宽 660 > 版心 55%，右留白 22 —— 只按「右留白小」会误伤整篇正文
    expect(inferTextAlignFromBox({ x: 56, w: 660, left, contentW })).toBeUndefined();
    expect(inferTextAlignFromBox({ x: 60, w: 660, left, contentW })).toBeUndefined();
  });

  it('两栏卷的右栏正文（约半版心、顶右缘）也不会被判成右对齐', () => {
    expect(inferTextAlignFromBox({ x: 400, w: 339, left, contentW })).toBeUndefined();
  });

  it('判据是保守的：既不像左也不对称 ⇒ 不写', () => {
    expect(inferTextAlignFromBox({ x: 100, w: 200, left, contentW })).toBeUndefined();
  });
});

describe('alignSelection：多选一键左/中/右', () => {
  it('文字：写 `align` 并铺满宽度（不铺满看不出对齐）', () => {
    const t = text(100, 200);
    const m = addEl(blankModel({ paper: 'A4' }), t);
    const out = alignSelection(m, [t.id], 'center');
    expect(out.elements[0]).toMatchObject({ align: 'center', autoW: 'span' });
    expect(out.elements[0].wPct).toBeUndefined();
  });

  it('图片：只挪 `x`，宽高一个像素不动；尺寸钉成手工', () => {
    const m = addEl(blankModel({ paper: 'A4' }), image(100, 100, 80));
    const { left, contentW } = box(m);
    const center = alignSelection(m, [m.elements[0].id], 'center');
    expect(center.elements[0].x).toBe(Math.round(left + (contentW - 100) / 2));
    expect(center.elements[0]).toMatchObject({ w: 100, h: 80, autoW: 'manual', autoH: 'manual' });
    const right = alignSelection(m, [m.elements[0].id], 'right');
    expect(right.elements[0].x).toBe(Math.round(left + contentW - 100));
    expect([right.elements[0].w, right.elements[0].h]).toEqual([100, 80]);
  });

  it('比版心还宽的图片：一律贴左缘（右对齐会把左边推出纸外）', () => {
    const m = addEl(blankModel({ paper: 'A4' }), image(100, 900, 80));
    const out = alignSelection(m, [m.elements[0].id], 'right');
    expect(out.elements[0].x).toBe(box(m).left);
  });

  it('表格：挪框 + 宽钉成手工；高不动', () => {
    const m = addEl(blankModel({ paper: 'A4' }), table(100, 200));
    const out = alignSelection(m, [m.elements[0].id], 'right');
    expect(out.elements[0]).toMatchObject({ x: Math.round(box(m).left + box(m).contentW - 200), w: 200, h: 80, autoW: 'manual' });
  });

  it('公式：只挪 x，宽高不动', () => {
    const f = newElement('formula', 0, 100, 100, { w: 200, h: 80, tex: 'x^2' } as never);
    const m = addEl(blankModel({ paper: 'A4' }), f);
    const out = alignSelection(m, [f.id], 'center');
    expect(out.elements[0].x).toBe(Math.round(box(m).left + (box(m).contentW - 200) / 2));
    expect([out.elements[0].w, out.elements[0].h]).toEqual([200, 80]);
  });

  it('混合选择：文字对齐、图片和表格挪框，各走各的', () => {
    let m = blankModel({ paper: 'A4' });
    const t = text(100, 200);
    const i = image(100, 100);
    m = addEl(addEl(m, t), i);
    const out = alignSelection(m, [t.id, i.id], 'left');
    const gt = out.elements.find((e) => e.id === t.id)!;
    const gi = out.elements.find((e) => e.id === i.id)!;
    expect(gt).toMatchObject({ align: 'left', autoW: 'span' });
    expect(gi.x).toBe(box(m).left);
  });

  it('没变就返回同一个对象（第二遍）', () => {
    const m = addEl(blankModel({ paper: 'A4' }), image(100, 100));
    const once = alignSelection(m, [m.elements[0].id], 'left');
    const twice = alignSelection(once, [m.elements[0].id], 'left');
    expect(twice).toBe(once);
  });

  it('其它型（线条）原样不动', () => {
    const rule = newElement('rule', 0, 100, 100, { w: 200, h: 2 } as never);
    const m = addEl(blankModel({ paper: 'A4' }), rule);
    expect(alignSelection(m, [rule.id], 'center')).toBe(m);
  });

  it('竖排文字不动（横对齐是另一个轴上的事）', () => {
    const v = text(100, 200, { verticalText: true });
    const m = addEl(blankModel({ paper: 'A4' }), v);
    expect(alignSelection(m, [v.id], 'center')).toBe(m);
  });

  it('找不到的 id 静默跳过', () => {
    const m = blankModel({ paper: 'A4' });
    expect(alignSelection(m, ['nope'], 'center')).toBe(m);
  });
});

describe('等间距 / 题号列（2026-10-19 试卷各种对齐）', () => {
  const mkBox = (m: ICanvasDocModel, x: number, y: number, text = '甲') =>
    addEl(m, newElement('text', 0, x, y, { w: 10, h: 10, text } as never));

  it('水平等间距：首尾不动，中间的空隙相等', () => {
    let m = blankModel({ paper: 'A4' });
    m = mkBox(m, 0, 0);
    m = mkBox(m, 10, 0);
    m = mkBox(m, 100, 0);
    const next = distributeSelection(m, m.elements.map((e) => e.id), 'x');
    expect(next.elements.map((e) => e.x)).toEqual([0, 50, 100]);
    expect(next.elements.map((e) => e.w)).toEqual([10, 10, 10]); // 不缩放
  });

  it('题号列：题号左缘落到同一列，hang 统一为题号列宽 + 半字', () => {
    let m = blankModel({ paper: 'A4' });
    m = mkBox(m, 56, 0, '1. 甲');
    m = mkBox(m, 80, 40, '10. 乙');
    const next = alignQuestionNumbers(m, m.elements.map((e) => e.id));
    const els = next.elements as ICanvasTextEl[];
    expect(els.every((e) => e.x === 56)).toBe(true);
    expect(els.every((e) => e.autoW === 'manual')).toBe(true);
    expect(els[0]!.hang).toBe(els[1]!.hang);
    expect(els[0]!.hang).toBe(2); // 「10.」宽 1.5 字 + 半字
    expect(els[0]!.tabStops).toEqual([2]);
    expect(els[0]!.text).toBe('1.\t甲');
    expect(els[1]!.text).toBe('10.\t乙');
    expect(els[0]!.w).toBe(20); // 右边不动，但抬到最小宽
    expect(els[1]!.w).toBe(34);
  });

  it('不足三件 / 没有题号 ⇒ 原样返回同一个对象', () => {
    let m = blankModel({ paper: 'A4' });
    m = mkBox(m, 0, 0);
    m = mkBox(m, 100, 0);
    expect(distributeSelection(m, m.elements.map((e) => e.id), 'x')).toBe(m);
    expect(alignQuestionNumbers(m, m.elements.map((e) => e.id))).toBe(m);
  });
});
