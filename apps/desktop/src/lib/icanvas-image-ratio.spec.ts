/** **「恢复比例」的钉子**（第一百零五轮，2026-10-12）。这一族坏掉时屏幕上一条错都不报：
 *
 *  · 框按 1:1 纠 ⇒ 一张好图被**压成正方形**，屏幕上看起来是「这个功能算错了」；
 *  · 只写 `w`/`h`、没把两轴落回 `'manual'` ⇒ `撑满剩余`那一档在 `reflow` 里**当场重算掉**，
 *    比例又歪回去，屏幕上看起来是「这个功能没用」（按了、钮也亮着、图纹丝不动）；
 *  · 那颗钮万一长到别的型身上 ⇒ 文字/表格上多出一颗按了只会说「量不出原图尺寸」的钮。
 *
 *  所以这个文件守两件事：纯函数 `fitRatioIntoBox` 的算术，以及**读源码守形状**
 *  （面板那一侧写了哪几个字段、那颗钮是不是只有图片看得到）—— 两边任何一边单独改都会红。
 *
 *  ⚠️ 与 `i-canvas-image.spec.ts` **分家**：那份钉的是**插入那一趟**（`fitImageBox`），
 *  这份钉**纠正那一趟**（`fitRatioIntoBox`）—— 两个函数对「量不出尺寸」的兜法**故意不同**
 *  （插入退回 1×1 至少插得进去；纠正给 `null` 让调用方什么都不做）。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fitRatioIntoBox } from './i-canvas-image';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('fitRatioIntoBox —— 按原图比例把框纠回来', () => {
  it('宽是限制边时按宽缩、高跟着走（2:1 的图放进 200×200 ⇒ 200×100）', () => {
    expect(fitRatioIntoBox(100, 50, 200, 200)).toEqual({ w: 200, h: 100 });
  });

  it('高是限制边时按高缩、宽跟着走（2:1 的图放进 100×300 ⇒ 100×50）', () => {
    expect(fitRatioIntoBox(100, 50, 100, 300)).toEqual({ w: 100, h: 50 });
  });

  it('🔴 **只缩不长** —— 结果两轴都 ≤ 现在这个框，且恰好有一边贴着它', () => {
    // 「不长」是这条口径的全部要点：纸是定尺寸的，长出去就是压到旁边的件身上。
    // 「恰好有一边贴着」是防止「白缩一圈」：不贴就是两轴都退了一步，用户按一下图变小了、
    // 屏幕上还看不出为什么（本来就只是歪，不是大）。
    for (const [bw, bh] of [[200, 200], [100, 300], [50, 50], [999, 40], [12, 12]]) {
      const r = fitRatioIntoBox(100, 50, bw, bh)!;
      const at = `${bw}x${bh}`;
      expect(r.w, `${at} 宽长出去了`).toBeLessThanOrEqual(bw);
      expect(r.h, `${at} 高长出去了`).toBeLessThanOrEqual(bh);
      expect(r.w === bw || r.h === bh, `${at} 两轴都缩了（白缩一圈）`).toBe(true);
    }
  });

  it('本来就没歪 ⇒ 原样还回来（幂等：连按两下不会越按越小）', () => {
    const { w, h } = fitRatioIntoBox(1000, 333, 300, 1000)!;
    expect({ w, h }).toEqual({ w: 300, h: 100 });
    expect(fitRatioIntoBox(1000, 333, w, h)).toEqual({ w, h });
  });

  it('位置一个像素都不动 —— 这个函数压根不接 `x`/`y`', () => {
    expect(Object.keys(fitRatioIntoBox(4, 3, 80, 60)!).sort()).toEqual(['h', 'w']);
  });

  it('🔴 量不出原图尺寸 / 框本身退化了 ⇒ `null`（**不退回 1×1**：那会把好图压成正方形）', () => {
    const bad: Array<[number, number, number, number]> = [
      [0, 0, 100, 100],
      [Number.NaN, 10, 100, 100],
      [-5, 20, 100, 100],
      [100, 50, 0, 100],
      [100, 50, 100, Number.NaN],
    ];
    for (const args of bad) {
      expect(fitRatioIntoBox(...args), args.join(',')).toBeNull();
    }
  });

  it('宽高取整、下限 1（画布上一切坐标都是整数像素；0 宽的框画不出来也选不中）', () => {
    const r = fitRatioIntoBox(1000, 333, 300, 1000)!;
    expect(Number.isInteger(r.w)).toBe(true);
    expect(Number.isInteger(r.h)).toBe(true);
    // 极扁的图别算出 0 高
    expect(fitRatioIntoBox(10000, 1, 400, 400)!.h).toBeGreaterThanOrEqual(1);
  });
});

describe('「恢复比例」那颗钮 —— 读源码守形状', () => {
  const panel = read('../components/ICanvasEditSections.tsx');
  const lib = read('./i-canvas-image.ts');

  it('只有图片有这一行，且整份面板里只此一颗（`el.kind === \'image\'` 那道闸在）', () => {
    expect(panel).toContain("{el.kind === 'image' ? (");
    // 标签那句只出现一次：`ratio`/`ratioHint`/`ratioNoSize`/`ratioOk` 是四个键，
    // 数的时候带上收尾那个单引号，别把 `ratioNoSize` 数进来。
    expect(panel.split("t('icanvas.props.ratio'").length - 1, '「恢复比例」那颗钮不止一颗').toBe(1);
  });

  it('🔴 两轴一起写回 `manual`（只写一半会被 `撑满剩余` 在 `reflow` 里当场重算掉）', () => {
    expect(panel).toContain("{ w, h, autoW: 'manual', autoH: 'manual' }");
  });

  it('原图尺寸**现量**（模型里图只存 `src`，不存天然尺寸）', () => {
    expect(panel).toContain('await measureImage(cur.src)');
  });

  it('两条路都**说清楚**（量不出原图尺寸 / 本来就没歪），不许点了没反应', () => {
    expect(panel).toMatch(/if \(!nat\) \{\n\s*message\.warning\(/);
    expect(panel).toMatch(/message\.info\(t\('icanvas\.props\.ratioOk'/);
  });

  it('🔴 量不出来给 `null`（不是 1×1）；而**插入那一趟**照旧退回 1×1', () => {
    expect(lib).toContain('resolve(w > 0 && h > 0 ? { w, h } : null)');
    expect(lib).toContain('img.onerror = () => resolve(null)');
    expect(lib).not.toContain('resolve({ w: 1, h: 1 })');
    // 两条路**故意不同**：插入这一趟遇见坏图仍要插得进去
    expect(lib).toContain('(await measureImage(src)) ?? { w: 1, h: 1 }');
  });
});
