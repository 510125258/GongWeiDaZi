/** **图片 / 表格批量整理**的钉子（用户口径 2026-10-18）。
 *
 *  · 图片只缩不放、保持比例；小图一个字节不动；
 *  · 表格框线开关 / 格内容居中只作用于选中的表；
 *  · 没变就返回同一个对象。
 */

import { describe, expect, it } from 'vitest';
import { addEl, blankModel, geometryOfPage, newElement } from './i-canvas-doc';
import { fitImagesToContent, styleTables } from './i-canvas-batch';
import type { ICanvasImageEl, ICanvasTableEl, ICanvasTextEl } from './i-canvas-model';

const image = (x: number, w: number, h = 80) =>
  newElement('image', 0, x, 100, { w, h, src: 'data:,' } as never) as ICanvasImageEl;
const text = (seed: Record<string, unknown> = {}) =>
  newElement('text', 0, 0, 0, { w: 100, h: 20, text: '甲', ...seed } as never) as ICanvasTextEl;
const table = (children: ICanvasTextEl[] = [text()], seed: Record<string, unknown> = {}) =>
  newElement('table', 0, 100, 200, {
    cols: 1,
    grid: [[{ children }]],
    ...seed,
  } as never) as ICanvasTableEl;

const contentW = (m: ReturnType<typeof blankModel>) => Math.round(geometryOfPage(m, 0).contentW);
const left = (m: ReturnType<typeof blankModel>) => Math.round(geometryOfPage(m, 0).margin.left);

describe('fitImagesToContent：超宽图片按比例缩回版心', () => {
  it('超宽图缩到版心宽，比例保持，宽高钉成手工', () => {
    const m = addEl(blankModel({ paper: 'A4' }), image(100, 900, 300));
    const w = contentW(m);
    const out = fitImagesToContent(m, [m.elements[0].id]);
    const got = out.elements[0];
    expect(got.w).toBe(w);
    expect(got.h).toBe(Math.round(300 * (w / 900)));
    expect(got).toMatchObject({ autoW: 'manual', autoH: 'manual' });
    expect(got.x).toBeLessThanOrEqual(left(m) + w - w);
  });

  it('小图 / 刚好版心宽的不动', () => {
    const m = addEl(blankModel({ paper: 'A4' }), image(100, 200, 100));
    expect(fitImagesToContent(m, [m.elements[0].id])).toBe(m);
  });

  it('缩完之后不越出版心右缘', () => {
    const m = addEl(blankModel({ paper: 'A4' }), image(700, 900, 300));
    const out = fitImagesToContent(m, [m.elements[0].id]);
    const w = contentW(m);
    expect(out.elements[0].x + out.elements[0].w).toBeLessThanOrEqual(left(m) + w);
  });

  it('第二遍返回同一个对象', () => {
    const m = addEl(blankModel({ paper: 'A4' }), image(100, 900, 300));
    const once = fitImagesToContent(m, [m.elements[0].id]);
    expect(fitImagesToContent(once, [m.elements[0].id])).toBe(once);
  });

  it('不是图片 / 找不到的 id 静默跳过', () => {
    const t = text();
    const m = addEl(blankModel({ paper: 'A4' }), t);
    expect(fitImagesToContent(m, [t.id, 'nope'])).toBe(m);
  });
});

describe('styleTables：框线开关 / 格内容居中', () => {
  it('加框线 → 去框线（只动 `border`）', () => {
    const m = addEl(blankModel({ paper: 'A4' }), table([text()], { border: undefined }));
    const on = styleTables(m, [m.elements[0].id], 'borderOn');
    const got = on.elements[0] as ICanvasTableEl;
    expect(got.border).toMatchObject({ outer: { weight: 1 }, inner: { weight: 1 } });
    const off = styleTables(on, [m.elements[0].id], 'borderOff');
    expect((off.elements[0] as ICanvasTableEl).border).toBeUndefined();
  });

  it('格内容居中：只改文字件的 `align`，别的件不动', () => {
    const a = text();
    const b = text({ align: 'right' });
    const img = image(0, 40, 40);
    const m = addEl(blankModel({ paper: 'A4' }), table([a, b, img as never]));
    const out = styleTables(m, [m.elements[0].id], 'centerCells');
    const kids = (out.elements[0] as ICanvasTableEl).grid[0][0]!.children;
    expect(kids[0]).toMatchObject({ align: 'center' });
    expect(kids[1]).toMatchObject({ align: 'center' });
    expect(kids[2].kind).toBe('image');
    expect((kids[2] as unknown as { align?: string }).align).toBeUndefined();
  });

  it('已经没有框线 / 已经居中 ⇒ 返回同一个对象', () => {
    const centered = text({ align: 'center' });
    const m = addEl(blankModel({ paper: 'A4' }), table([centered], { border: undefined }));
    expect(styleTables(m, [m.elements[0].id], 'borderOff')).toBe(m);
    expect(styleTables(m, [m.elements[0].id], 'centerCells')).toBe(m);
    const withBorder = styleTables(m, [m.elements[0].id], 'borderOn');
    expect(styleTables(withBorder, [m.elements[0].id], 'borderOn')).toBe(withBorder);
  });

  it('不是表格的 id 静默跳过', () => {
    const t = text();
    const m = addEl(blankModel({ paper: 'A4' }), t);
    expect(styleTables(m, [t.id], 'borderOn')).toBe(m);
  });
});
