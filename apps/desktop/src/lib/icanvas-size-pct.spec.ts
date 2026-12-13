/** **百分比尺寸** —— iCook 第一百零七轮（2026-10-12）。
 *
 *  用户口径：「尺寸支持百分比和具体大小两种方式（**输入的百分比就按百分比，数值就按数值固定**）」，
 *  追问钉死**基数 ＝ 可用区**（版心 / 栏宽 / 格内容区）——「就是『撑满剩余』量剩余空间用的那个盒子」。
 *
 *  🔴 这一族的钉子只有一条，但它是整件事成立的根：**百分数留在模型里**（`wPct` / `hPct`），
 *  每趟重排**现乘**。当场算成像素写回 `'manual'` 的话，换个纸张 / 改个页边距 / 挪进另一个宽度的
 *  格子，那个数就不会跟着变了 —— 所以下面「换纸张」那两条是**核心判据**：同一个模型在 A4 与 A5 上
 *  量出来的宽**不是同一个像素数、是同一个比例**。
 *
 *  ⚠️ 另一条同样重要：**给不出盒子就不落**（`box.w` / `box.h` 是 `undefined`）。落下去的话每趟重排
 *  再乘一次 50%，几趟下来这一件就没了 —— 而屏幕上、控制台里一个错都不报。格子高量不出来的场合
 *  （`cellH == null`）走的就是这一条。
 *
 *  ⚠️ 每段都带**阴性对照**：两轴都不是 `'pct'` 的件必须**原样返回同一个对象**（这一族全靠
 *  「没变就返回同一个」判要不要重画，多新建一个对象就是每一帧都重画一次）。
 */

import { describe, expect, it } from 'vitest';
import { parseSizeInput, sizeTextOf, type ICanvasEl, type ICanvasTableEl } from './i-canvas-model';
import { addEl, blankModel, newElement, setSetup } from './i-canvas-doc';
import { pctSizedEl, reflow } from './i-canvas-flow';
import { contentGeometryOf } from './i-canvas-hf';
import { gridOf, newCell } from './i-canvas-table';

/** 一件文字（坐标无所谓，这一族只看尺寸）。 */
const text = (seed: Record<string, unknown> = {}): ICanvasEl =>
  newElement('text', 0, 0, 100, { w: 400, h: 40, text: 'x', ...seed } as never);

/** 一件图（**等比缩高**那条判据要看它）。 */
const image = (seed: Record<string, unknown> = {}): ICanvasEl =>
  newElement('image', 0, 0, 100, { w: 400, h: 300, src: 'data:,', ...seed } as never);

/** 开了「自动纵排」的一页（页面级那一趟要它）。 */
const flowed = (paper = 'A4') => setSetup(blankModel(), { paper, flow: true } as never);

/** 一张 1 列 1 行的表，`pad: 0`（格内容区正好 ＝ 表格的宽，读数一眼看得懂）。 */
function tbl(kid: ICanvasEl): ICanvasTableEl {
  const t = newElement('table', 0, 0, 100, { w: 400, h: 100, pad: 0 } as never) as ICanvasTableEl;
  return { ...t, cols: 1, grid: [[newCell([kid])]] };
}

/** 排完之后那张表**左上那一格里的件**。 */
const kidOf = (m: { elements: ICanvasEl[] }): ICanvasEl => gridOf(m.elements[0] as ICanvasTableEl)[0][0]!.children[0];

describe('parseSizeInput —— 那一格里写的字怎么解', () => {
  it('带 `%` ⇒ 百分比档，**存的是那个百分数本身**（不是算出来的像素）', () => {
    expect(parseSizeInput('50%')).toEqual({ mode: 'pct', pct: 50 });
    expect(parseSizeInput(' 33.5 % ')).toEqual({ mode: 'pct', pct: 33.5 });
    expect(parseSizeInput('200%')).toEqual({ mode: 'pct', pct: 200 });
  });

  it('纯数字 ⇒ 手工档，四舍五入成像素（与 `x` / `y` 那两个框同一套）', () => {
    expect(parseSizeInput('300')).toEqual({ mode: 'manual', px: 300 });
    expect(parseSizeInput('120.6')).toEqual({ mode: 'manual', px: 121 });
  });

  it('🔴 空串 / 看不懂 / `0` / 负数 ⇒ `null`（调用方**什么都不做**，框弹回原值）', () => {
    for (const bad of ['', '   ', 'abc', '50px', '50%%', '%', '0', '0%', '-5', '-5%', '1,5', '5 0']) {
      expect(parseSizeInput(bad), `「${bad}」不该解析出东西`).toBeNull();
    }
  });
});

describe('sizeTextOf —— 那一格里显示什么', () => {
  it('百分比档显示**百分数本身**（显示算出来的像素的话，换个纸张那个数自己就变了）', () => {
    expect(sizeTextOf(text({ autoW: 'pct', wPct: 50, w: 341 }), 'w')).toBe('50%');
  });

  it('其余档显示取整后的像素数', () => {
    expect(sizeTextOf(text({ autoW: 'manual' }), 'w')).toBe('400');
    expect(sizeTextOf(text(), 'h')).toBe('40');
  });

  it('🔴 档位不是 `pct` 时**不认那个残留字段**（切走之后框里不该还写着百分号）', () => {
    expect(sizeTextOf(text({ autoW: 'content', wPct: 50 }), 'w')).toBe('400');
    expect(sizeTextOf(text({ autoW: 'pct', wPct: 0 }), 'w')).toBe('400'); // 0 不合法 ⇒ 当没设
  });
});

describe('pctSizedEl —— 只会乘，盒子由调用方给', () => {
  it('宽 ＝ 盒子宽 × 百分数（四舍五入）', () => {
    const out = pctSizedEl(text({ autoW: 'pct', wPct: 50 }), { w: 683 });
    expect(out.w).toBe(342); // 341.5 ⇒ 342
    expect(out.h).toBe(40); // 高没设百分比 ⇒ 一格不动
  });

  it('高 ＝ 盒子高 × 百分数', () => {
    const out = pctSizedEl(text({ autoH: 'pct', hPct: 25 }), { h: 400 });
    expect(out.h).toBe(100);
    expect(out.w).toBe(400);
  });

  it('🔴 **给不出盒子 ⇒ 那一轴一格不动**（每趟再乘一次的话，几趟下来件就没了）', () => {
    const el = text({ autoW: 'pct', wPct: 50, autoH: 'pct', hPct: 50 });
    expect(pctSizedEl(el, {})).toBe(el); // 同一个对象，不是「值相等的新对象」
    const half = pctSizedEl(el, { w: 800 }); // 只有宽给得出
    expect(half.w).toBe(400);
    expect(half.h).toBe(el.h);
  });

  it('🔴 幂等：拿**上一趟的结果**再算一遍，一个字节都不变', () => {
    const once = pctSizedEl(text({ autoW: 'pct', wPct: 50 }), { w: 800 });
    expect(pctSizedEl(once, { w: 800 })).toBe(once);
  });

  it('图：只给宽 ⇒ **等比缩高**（不缩的话图会被压扁）', () => {
    // 盒子 1200 ⇒ 宽 600：**比原来宽**也要缩得住（不是只有变窄才缩）
    const out = pctSizedEl(image({ autoW: 'pct', wPct: 50 }), { w: 1200 });
    expect(out.w).toBe(600);
    expect(out.h).toBe(450); // 600 × (300 / 400)
  });

  it('图：两轴都给了百分比 ⇒ **各按各的算**，不按比例', () => {
    const out = pctSizedEl(image({ autoW: 'pct', wPct: 50, autoH: 'pct', hPct: 25 }), { w: 1200, h: 400 });
    expect(out.w).toBe(600); // 两轴各按各的算 ⇒ 比例被改掉是**用户的意思**
    expect(out.h).toBe(100);
  });

  it('图：高是**手工钉的**（`autoH` 是 manual）⇒ 宽变了也不许动高', () => {
    const out = pctSizedEl(image({ autoW: 'pct', wPct: 50, autoH: 'manual' }), { w: 1200 });
    expect(out.w).toBe(600);
    expect(out.h).toBe(300);
  });

  it('阴性对照：两轴都不是 `pct` ⇒ **原样返回同一个对象**', () => {
    const el = text();
    expect(pctSizedEl(el, { w: 800, h: 600 })).toBe(el);
    const other = text({ autoW: 'fill', autoH: 'content' });
    expect(pctSizedEl(other, { w: 800, h: 600 })).toBe(other);
  });
});

describe('页面级：盒子 ＝ 版心（分栏 ⇒ 栏宽）', () => {
  it('`wPct: 50` ⇒ 宽 ＝ **版心宽** × 50%', () => {
    const m = addEl(flowed(), text({ autoW: 'pct', wPct: 50 }));
    const g = contentGeometryOf(m, 0);
    const out = reflow(m);
    expect(out.elements[0].w).toBe(Math.round(g.contentW * 0.5));
    expect(out.elements[0].h).toBe(40);
  });

  it('`hPct: 25` ⇒ 高 ＝ **版心高** × 25%', () => {
    const m = addEl(flowed(), text({ autoH: 'pct', hPct: 25 }));
    const out = reflow(m);
    expect(out.elements[0].h).toBe(Math.round(contentGeometryOf(m, 0).contentH * 0.25));
  });

  it('🔴 **核心判据：换纸张之后跟着变**（算成像素钉死的话，这里会是同一个数）', () => {
    const mk = (paper: string) => addEl(flowed(paper), text({ autoW: 'pct', wPct: 50 }));
    const a4 = reflow(mk('A4'));
    const a5 = reflow(mk('A5'));
    const g4 = contentGeometryOf(a4, 0);
    const g5 = contentGeometryOf(a5, 0);
    expect(g4.contentW).not.toBe(g5.contentW); // 前提：两种纸的版心真的不一样
    expect(a4.elements[0].w).toBe(Math.round(g4.contentW * 0.5));
    expect(a5.elements[0].w).toBe(Math.round(g5.contentW * 0.5));
  });

  it('🔴 **改页边距之后也跟着变**（同一个道理的另一半：边长那一轴）', () => {
    const mk = (margin: number) => {
      const m = addEl(flowed(), text({ autoW: 'pct', wPct: 50 }));
      return setSetup(m, { margin: { top: margin, right: margin, bottom: margin, left: margin } } as never);
    };
    const wide = reflow(mk(20));
    const narrow = reflow(mk(120));
    expect(wide.elements[0].w).toBeGreaterThan(narrow.elements[0].w);
    expect(narrow.elements[0].w).toBe(Math.round(contentGeometryOf(narrow, 0).contentW * 0.5));
  });

  it('没开「自动纵排」的页面：`hug` 那一趟照样按版心算（换纸张后打开文件看到的就是对的）', () => {
    const m = addEl(blankModel({ paper: 'A4' }), text({ autoW: 'pct', wPct: 50 }));
    const out = reflow(m, { hug: true });
    expect(out.elements[0].w).toBe(Math.round(contentGeometryOf(m, 0).contentW * 0.5));
  });

  it('🔴 重排两趟与一趟读数相同（幂等：不会越重排越小）', () => {
    const once = reflow(addEl(flowed(), text({ autoW: 'pct', wPct: 50, autoH: 'pct', hPct: 25 })));
    const twice = reflow(once);
    expect(twice.elements[0].w).toBe(once.elements[0].w);
    expect(twice.elements[0].h).toBe(once.elements[0].h);
  });

  it('阴性对照：一个 `pct` 都没有的模型 **原样返回同一个对象**（这一族靠它判要不要重画）', () => {
    const m = addEl(blankModel({ paper: 'A4' }), text());
    expect(reflow(m, { hug: true })).toBe(m);
    // 开了纵排的那一页：位置归排版器（那个 y 会动），但**尺寸一个字节都不动**
    const f = addEl(flowed(), text());
    const out = reflow(f);
    expect(out.elements[0].w).toBe(400);
    expect(out.elements[0].h).toBe(40);
  });
});

describe('格子里：盒子 ＝ 那一格的**内容区**', () => {
  it('`wPct: 50` ⇒ 宽 ＝ **格内容区** × 50%（`pad: 0` ⇒ 正好是表宽的一半）', () => {
    const m = addEl(flowed(), tbl(text({ autoW: 'pct', wPct: 50 })) as never);
    expect(kidOf(reflow(m)).w).toBe(200);
  });

  it('🔴 格内容区**扣掉那一格的 `pad`**（不是表宽）', () => {
    const t = tbl(text({ autoW: 'pct', wPct: 50 }));
    const m = addEl(flowed(), { ...t, pad: 40 } as never);
    expect(kidOf(reflow(m)).w).toBe(160); // (400 − 40 − 40) × 50%
  });

  it('🔴 幂等：表里的件重排两趟不会越乘越小', () => {
    const once = reflow(addEl(flowed(), tbl(text({ autoW: 'pct', wPct: 50 })) as never));
    const twice = reflow(once);
    expect(kidOf(twice).w).toBe(kidOf(once).w);
    expect(kidOf(twice).h).toBe(kidOf(once).h);
  });

  it('阴性对照：格里那件没设百分比 ⇒ 一个字节都不动（手工尺寸那条老口径照旧）', () => {
    const m = addEl(flowed(), tbl(text({ w: 60, h: 20, autoW: 'manual', autoH: 'manual' })) as never);
    expect(kidOf(reflow(m)).w).toBe(60);
  });
});
