/** 纸张几何的钉子。这一份是「画布/编辑/导出三处唯一取几何的地方」，
 *  算错了症状是**三个面各画各的**（画布 A4、导出 Letter），而屏幕上不报错。
 *
 *  钉两类：① 毫米→像素的折算（含朝向换边）；② `setup.margin` 的规整
 *  （数字 / 四边 / 脏数据三种输入）。
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MARGIN_PX,
  DEFAULT_PAPER,
  I_CANVAS_PAPERS,
  PAPERS,
  marginOf,
  pageGeometryOf,
  paperSizeMm,
  paperSizePx,
} from './i-canvas-geometry';

describe('纸张表与换算', () => {
  it('缺省是列表第一项（不在别处另写一张「缺省是哪张」的表）', () => {
    expect(DEFAULT_PAPER).toBe(I_CANVAS_PAPERS[0]);
    expect(DEFAULT_PAPER).toBe('A4');
  });

  it('列表里每一张都在表里（写错一个名字就是下拉里一个空档）', () => {
    for (const p of I_CANVAS_PAPERS) expect(PAPERS[p], p).toBeTruthy();
  });

  it('🔴 毫米是真相：A4 竖 = 794×1123px @96dpi（与老族文档那份同数）', () => {
    expect(paperSizePx('A4')).toEqual({ w: 794, h: 1123 });
    expect(paperSizePx('A4', 'landscape')).toEqual({ w: 1123, h: 794 });
  });

  it('Letter 正好是 8.5in × 11in（816×1056）—— 折算没跑偏的旁证', () => {
    expect(paperSizePx('Letter')).toEqual({ w: 816, h: 1056 });
  });

  it('国内开本也在表里（试卷常用 8开 / 16开）', () => {
    expect(paperSizePx('8开')).toEqual({ w: 983, h: 1398 });
    expect(paperSizePx('16开')).toEqual({ w: 699, h: 983 });
  });

  it('横版 = 长边短边换个个儿（不是另存一行）', () => {
    for (const p of I_CANVAS_PAPERS) {
      const a = paperSizeMm(p);
      const b = paperSizeMm(p, 'landscape');
      expect([b.w, b.h], p).toEqual([a.h, a.w]);
    }
  });

  it('表里存的都是**竖版**（宽 < 高）—— 存反了整套方向就颠倒了', () => {
    for (const [name, [w, h]] of Object.entries(PAPERS)) expect(w, name).toBeLessThan(h);
  });
});

describe('页边距的规整', () => {
  it('没给 → 四边都是缺省 56px（= 老族文档那份的 pad）', () => {
    expect(marginOf()).toEqual({ top: 56, right: 56, bottom: 56, left: 56 });
    expect(DEFAULT_MARGIN_PX).toBe(56);
  });

  it('给一个数字 → 四边同数（老族那种写法要读得回来）', () => {
    expect(marginOf({ margin: 40 })).toEqual({ top: 40, right: 40, bottom: 40, left: 40 });
  });

  it('给四边就四边各是各的，缺的那边吃缺省', () => {
    expect(marginOf({ margin: { top: 80, left: 120 } })).toEqual({ top: 80, right: 56, bottom: 56, left: 120 });
  });

  it('🔴 脏数据一律回缺省（一个 NaN 就能让整页算不出来）', () => {
    expect(marginOf({ margin: NaN })).toEqual({ top: 56, right: 56, bottom: 56, left: 56 });
    expect(marginOf({ margin: { top: 'x' as never } }).top).toBe(56);
    expect(marginOf({ margin: -10 }).left).toBe(56);
  });

  it('上限 200（超过就没版心了）', () => {
    expect(marginOf({ margin: 999 }).top).toBe(200);
  });
});

describe('pageGeometryOf —— 画布/编辑/导出三处唯一取几何的地方', () => {
  it('缺省：A4 竖，版心 = (794-112) × (1123-112)', () => {
    const g = pageGeometryOf();
    expect([g.paper, g.orientation, g.w, g.h]).toEqual(['A4', 'portrait', 794, 1123]);
    expect([g.contentW, g.contentH]).toEqual([794 - 112, 1123 - 112]);
  });

  it('认不出来的纸张名回落缺省（脏数据不许把页面画成 0×0）', () => {
    const g = pageGeometryOf({ paper: 'A0' as never });
    expect(g.paper).toBe('A4');
    expect(g.w).toBe(794);
  });

  it('边距顶到上限 200 时版心仍为正（A5 559 宽减 2×200 = 159）', () => {
    const g = pageGeometryOf({ paper: 'A5', margin: 999 });
    expect(g.margin.left).toBe(200);
    expect(g.contentW).toBe(159);
  });
});
