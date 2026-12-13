/** 「往画布上放一张图」的钉子。错了的症状是**图插进来比例是错的**（压扁/拉长）
 *  或**框是 0×0**（那个元素画不出来也点不中），两种都不报错。
 *
 *  ⚠️ 这个文件 import 了 `@tauri-apps/plugin-dialog`（选图那一步要它）——
 *  判据只碰**纯函数** `fitImageBox`，所以跑在 node 里也没问题。
 */

import { describe, expect, it } from 'vitest';
import { fitImageBox } from './i-canvas-image';

describe('fitImageBox —— 按原图比例缩进上限里', () => {
  it('小图**不放大**（放大只会糊）', () => {
    expect(fitImageBox(100, 80, 500, 500)).toEqual({ w: 100, h: 80 });
  });

  it('宽是限制边时按宽缩、高跟着走（1000×100 → 300 宽 ⇒ 30 高）', () => {
    expect(fitImageBox(1000, 100, 300, 1000)).toEqual({ w: 300, h: 30 });
  });

  it('高是限制边时按高缩、宽跟着走（100×1000 → 200 高 ⇒ 20 宽）', () => {
    expect(fitImageBox(100, 1000, 1000, 200)).toEqual({ w: 20, h: 200 });
  });

  it('比例保住（两边同时顶到上限时也按同一个系数缩）', () => {
    const { w, h } = fitImageBox(2000, 1000, 500, 500);
    expect(w / h).toBeCloseTo(2, 1);
    expect(w).toBe(500);
  });

  it('🔴 量不出尺寸（0 / NaN）也**不产出 0×0 的框** —— 那种元素画不出来也选不中', () => {
    for (const [w, h] of [[0, 0], [Number.NaN, 10], [-5, 20]]) {
      const box = fitImageBox(w, h, 300, 300);
      expect(box.w, `${w}x${h}`).toBeGreaterThanOrEqual(8);
      expect(box.h, `${w}x${h}`).toBeGreaterThanOrEqual(8);
    }
  });

  it('宽高取整（画布上一切坐标都是整数像素）', () => {
    const box = fitImageBox(1000, 333, 300, 1000);
    expect(Number.isInteger(box.w)).toBe(true);
    expect(Number.isInteger(box.h)).toBe(true);
  });
});
