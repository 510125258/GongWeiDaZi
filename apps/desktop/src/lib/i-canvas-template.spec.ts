/** 试卷卷头的钉子。它错了的症状是**换纸张/改边距之后卷头跑到纸外面去**
 *  （而画布上那一块就是不见了，不报错）—— 所以逐条量它有没有落在版心里。
 */

import { describe, expect, it } from 'vitest';
import { examHeaderEls } from './i-canvas-template';
import { pageGeometryOf } from './i-canvas-geometry';
import { setSetup, blankModel } from './i-canvas-doc';
import { gridOf } from './i-canvas-table';
import type { ICanvasTableEl, ICanvasTextEl } from './i-canvas-model';

const boxOf = (setup: Parameters<typeof setSetup>[1]) => {
  const g = pageGeometryOf(setup);
  return { g, box: { margin: g.margin, contentW: g.contentW } };
};

describe('试卷卷头', () => {
  it('一组八件：标题 + 三个标签 + 三个填空 + 一张得分表', () => {
    const { box } = boxOf({ paper: 'A4' });
    const els = examHeaderEls(box, 0);
    expect(els).toHaveLength(8);
    expect(els.filter((e) => e.kind === 'table')).toHaveLength(1);
    expect(els.filter((e) => e.kind === 'fill')).toHaveLength(3);
    expect(els.filter((e) => e.kind === 'text')).toHaveLength(4); // 标题 + 三个标签
  });

  it('🔴 全部落在**版心**里（换纸、改边距之后仍然如此）', () => {
    for (const setup of [{ paper: 'A4' } as const, { paper: 'A3', orientation: 'landscape' } as const, { paper: '8开' } as const, { margin: 120 } as const]) {
      const { g, box } = boxOf(setup);
      for (const el of examHeaderEls(box, 0)) {
        expect(el.x, JSON.stringify(setup)).toBeGreaterThanOrEqual(g.margin.left - 0.5);
        expect(el.y).toBeGreaterThanOrEqual(g.margin.top - 0.5);
        expect(el.x + el.w, `${JSON.stringify(setup)} 右界`).toBeLessThanOrEqual(g.margin.left + g.contentW + 0.5);
      }
    }
  });

  it('标题居中且横贯版心', () => {
    const { g, box } = boxOf({ paper: 'A4' });
    const t = examHeaderEls(box, 0)[0] as ICanvasTextEl;
    expect(t.align).toBe('center');
    expect(t.x).toBe(g.margin.left);
    expect(t.w).toBe(g.contentW);
  });

  it('插在哪一页由调用方说了算', () => {
    const { box } = boxOf({ paper: 'A4' });
    expect(examHeaderEls(box, 3).every((e) => e.page === 3)).toBe(true);
  });

  it('得分表是试卷惯例那三行（题号 / 得分 / 评卷人）', () => {
    const { box } = boxOf({ paper: 'A4' });
    const t = examHeaderEls(box, 0).find((e) => e.kind === 'table') as ICanvasTableEl;
    const rows = gridOf(t).map((r) =>
      r.map((c) => (c?.children ?? []).filter((k): k is ICanvasTextEl => k.kind === 'text').map((k) => k.text).join('\n')),
    );
    expect(t.cols).toBe(5);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual(['题号', '一', '二', '三', '总分']);
    expect(rows[2][0]).toBe('评卷人');
    // 空格子**不给件**（不是一件空文字）—— 插出来就是「等你往里放东西」
    expect(rows[1].slice(1)).toEqual(['', '', '', '']);
    expect(gridOf(t)[1][1]?.children).toHaveLength(0);
  });

  it('标题可以换（默认给个占位，不硬编码成某一科）', () => {
    const { box } = boxOf({ paper: 'A4' });
    expect((examHeaderEls(box, 0, '三年级数学期末')[0] as ICanvasTextEl).text).toBe('三年级数学期末');
  });

  it('和模型放一起不会撞 id（一次插八件，每件都是新的）', () => {
    const { box } = boxOf({ paper: 'A4' });
    const els = examHeaderEls(box, 0);
    expect(new Set(els.map((e) => e.id)).size).toBe(8);
    void blankModel();
  });
});
