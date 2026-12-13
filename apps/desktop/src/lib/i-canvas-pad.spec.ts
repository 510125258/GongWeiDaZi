/** 「扩图」四个数的**存放**（按类型一份）的钉子。
 *
 *  这里钉的都是「错了不报错、只是值不对」那一类：读出来是 NaN、串了类型、
 *  localStorage 干脆用不了 —— 而它最后会变成裁剪坐标，**一个 NaN 就让那张图整张不画**
 *  （`drawImage` 遇到 NaN 静默跳过）。所以每一格都得规整到位。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_IMAGE_PAD } from '@gongweidazi/shared';
import { imagePadKey, loadImagePad, saveImagePad } from './i-canvas-pad';

/** 一个够用的 localStorage 假件（vitest 的 node 环境里没有真的） */
function fakeStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    _map: m,
  };
}

let store: ReturnType<typeof fakeStorage>;

beforeEach(() => {
  store = fakeStorage();
  vi.stubGlobal('window', { localStorage: store });
});
afterEach(() => vi.unstubAllGlobals());

describe('扩图配置：按类型存', () => {
  it('键带类型（2026-10-09 起只剩 iCook 一型，键名格式不变）', () => {
    expect(imagePadKey('ick')).toBe('icanvas.imgpad.ick');
  });

  it('没存过 → 默认四边 1.0', () => {
    expect(loadImagePad('ick')).toEqual(DEFAULT_IMAGE_PAD);
  });

  it('存了就读回来（而且**按类型各读各的**）', () => {
    saveImagePad('ick', { left: 1.2, right: 1.1, top: 1, bottom: 0.9 });
    expect(loadImagePad('ick')).toEqual({ left: 1.2, right: 1.1, top: 1, bottom: 0.9 });
  });

  it('🔴 存坏了（不是 JSON / 是别的形状）→ 回默认，不抛', () => {
    store.setItem('icanvas.imgpad.ick', '{ 这不是 json');
    expect(loadImagePad('ick')).toEqual(DEFAULT_IMAGE_PAD);
    store.setItem('icanvas.imgpad.ick', '"一个字符串"');
    expect(loadImagePad('ick')).toEqual(DEFAULT_IMAGE_PAD);
  });

  it('🔴 存进去的值也要规整（NaN / 超界不许落盘）', () => {
    saveImagePad('ick', { left: NaN, right: 99, top: 0, bottom: 1.05 } as never);
    expect(JSON.parse(store.getItem('icanvas.imgpad.ick')!)).toEqual({ left: 1, right: 3, top: 0.5, bottom: 1.05 });
  });

  it('🔴 localStorage 抛异常时（隐私模式 / 禁用存储）两头都不炸', () => {
    vi.stubGlobal('window', {
      get localStorage(): never {
        throw new Error('denied');
      },
    });
    expect(loadImagePad('ick')).toEqual(DEFAULT_IMAGE_PAD);
    expect(() => saveImagePad('ick', DEFAULT_IMAGE_PAD)).not.toThrow();
  });
});
