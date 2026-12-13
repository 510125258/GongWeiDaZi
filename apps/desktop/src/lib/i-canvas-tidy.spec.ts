/** **一键整理**的钉子（用户口径 2026-10-17：文字/表格两端撑满、图片一行一个、顺序上→下左→右）。
 *
 *  这一层要守的只有三件事：
 *  ① 它**只写已有字段**（`autoW` / `x`）—— 不新增模型位、不碰渲染/导出；
 *  ② 该改的都改到（含嵌套表格里的文字），不该改的一位不动（`pinned`、其它型、图片的宽高）；
 *  ③ 没有一处要改时**返回同一个对象**（上层据此不进撤销栈、不写盘）。
 */

import { describe, expect, it } from 'vitest';
import { addEl, blankModel, geometryOfPage, newElement, setSetup, setupOfPage } from './i-canvas-doc';
import { reflow } from './i-canvas-flow';
import { columnsOf } from './i-canvas-geometry';
import { tidyCanvas } from './i-canvas-tidy';
import type { ICanvasDocModel, ICanvasTableEl, ICanvasTextEl } from './i-canvas-model';

const text = (y: number, seed: Record<string, unknown> = {}) =>
  newElement('text', 0, 100, y, { w: 200, h: 40, text: '正文', ...seed } as never) as ICanvasTextEl;

const image = (x: number, y: number, seed: Record<string, unknown> = {}) =>
  newElement('image', 0, x, y, { w: 100, h: 80, src: 'data:,', ...seed } as never);

/** 开了纵排的 A4（与 `i-canvas-flow.spec.ts` 的 `flowed()` 同一个底）。 */
const flowed = (m: ICanvasDocModel = blankModel()) => setSetup(m, { paper: 'A4', flow: true });

const contentLeft = (m: ICanvasDocModel) => Math.round(geometryOfPage(m, 0).margin.left);

describe('文字 / 表格：宽 → 两端撑满', () => {
  it('顶层文字件拿到 `autoW: "span"` ＋ `autoH: "content"`，尺寸与其它字段一位不动', () => {
    const t = text(100);
    const m = flowed(addEl(blankModel(), t));
    const out = tidyCanvas(m);
    const got = out.elements[0] as ICanvasTextEl;
    expect(got.autoW).toBe('span');
    expect(got.autoH).toBe('content');
    expect({ x: got.x, y: got.y, w: got.w, h: got.h, text: got.text }).toEqual({
      x: t.x,
      y: t.y,
      w: t.w,
      h: t.h,
      text: t.text,
    });
  });

  it('竖排文字：宽照旧撑满，**高不写「适应内容」**（量字那一层只认横排，写了会量错）', () => {
    const t = text(100, { verticalText: true, autoH: 'manual' });
    const got = tidyCanvas(flowed(addEl(blankModel(), t))).elements[0] as ICanvasTextEl;
    expect(got.autoW).toBe('span');
    expect(got.autoH).toBe('manual');
  });

  it('文字高「适应内容」：整理 + 重排之后，拉高过的框收回到内容高', () => {
    const t = text(100, { h: 400 });
    /* `hug: true` 与右栏点「适应内容」那一下同一条路（`useICanvasDoc.tidy` 也是这么提交的）：
       高由量字那一层按内容重算。 */
    const out = reflow(tidyCanvas(flowed(addEl(blankModel(), t))), { hug: true });
    const got = out.elements[0];
    expect(got.h).toBeGreaterThan(0);
    expect(got.h).toBeLessThan(100);
  });

  it('表格同样拿到 `autoW: "span"` ＋ `autoH: "content"`；格里的文字也整理（表格能嵌套）', () => {
    const inner = text(0);
    const table = newElement('table', 0, 100, 200, {
      cols: 1,
      grid: [[{ children: [inner], pad: 0 }]],
    } as never) as ICanvasTableEl;
    const out = tidyCanvas(flowed(addEl(blankModel(), table)));
    const got = out.elements[0] as ICanvasTableEl;
    expect(got.autoW).toBe('span');
    expect(got.autoH).toBe('content');
    expect(got.grid[0][0]!.children[0].autoW).toBe('span');
    expect(got.grid[0][0]!.children[0].autoH).toBe('content');
    // 表格自己的位置/列数不动（那是用户画的）
    expect({ x: got.x, y: got.y, w: got.w, cols: got.cols }).toEqual({
      x: table.x,
      y: table.y,
      w: table.w,
      cols: table.cols,
    });
  });

  it('嵌套表格：里层那张也整理', () => {
    const innermost = text(0);
    const nested = newElement('table', 0, 0, 0, {
      cols: 1,
      grid: [[{ children: [innermost], pad: 0 }]],
    } as never) as ICanvasTableEl;
    const outer = newElement('table', 0, 100, 100, {
      cols: 1,
      grid: [[{ children: [nested], pad: 0 }]],
    } as never) as ICanvasTableEl;
    const out = tidyCanvas(flowed(addEl(blankModel(), outer)));
    const got = out.elements[0] as ICanvasTableEl;
    const innerTable = got.grid[0][0]!.children[0] as ICanvasTableEl;
    expect(got.autoW).toBe('span');
    expect(innerTable.autoW).toBe('span');
    expect(innerTable.grid[0][0]!.children[0].autoW).toBe('span');
  });
});

describe('图片：一行一个（只挪 x，尺寸一位不动）', () => {
  it('左右并排的两张图都收到版心左缘，`w`/`h` 原样', () => {
    const a = image(56, 100);
    const b = image(400, 100);
    const m = flowed(addEl(addEl(blankModel(), a), b));
    const out = tidyCanvas(m);
    const left = contentLeft(m);
    const [ga, gb] = out.elements;
    expect(ga).toMatchObject({ id: a.id, x: left, w: a.w, h: a.h });
    expect(gb).toMatchObject({ id: b.id, x: left, w: b.w, h: b.h });
  });

  it('整理 + 重排之后两张图**不在同一行**（y 不同），次序仍是先左后右', () => {
    const a = image(56, 100);
    const b = image(400, 100);
    const m = flowed(addEl(addEl(blankModel(), a), b));
    const out = reflow(tidyCanvas(m));
    const [ea, eb] = out.elements;
    expect(ea.y).not.toBe(eb.y);
    // 原来在左边的那张仍排在前面（整理没有打乱阅读序）
    expect(ea.id).toBe(a.id);
    expect(eb.id).toBe(b.id);
    expect(ea.y).toBeLessThan(eb.y);
  });

  it('分栏页：留在它原来那一栏，不跨栏搬走', () => {
    const m = setSetup(flowed(blankModel()), { cols: 2 });
    const cols = columnsOf(setupOfPage(m, 0))!;
    const col2Left = Math.round(cols.left + (cols.colW + cols.gap));
    const img = image(col2Left + 20, 100);
    const out = tidyCanvas(addEl(m, img));
    expect(out.elements[0].x).toBe(col2Left);
  });
});

describe('不该动的一位不动', () => {
  it('`pinned`（固定位置）的件：几何一位不动（文字也不拉宽）', () => {
    const img = image(400, 100, { pinned: true });
    const t = text(300, { pinned: true });
    const m = flowed(addEl(addEl(blankModel(), img), t));
    /* ⚠️ 比的是**模型里那一份**（`addEl` 会 `{...el, page}` 复制一层），不是造它时那个对象。 */
    const before = m.elements.slice();
    const out = tidyCanvas(m);
    expect(out.elements[0]).toBe(before[0]);
    expect(out.elements[1]).toBe(before[1]);
    // 阴性对照：去掉 pinned 就会被改
    const free = tidyCanvas(flowed(addEl(blankModel(), image(400, 100))));
    expect(free.elements[0].x).not.toBe(400);
  });

  it('其它型（公式 / 线条 / 涂卡区…）一个字节不动', () => {
    const rule = newElement('rule', 0, 100, 100, { w: 300, h: 2 } as never);
    const formula = newElement('formula', 0, 100, 200);
    const bubbles = newElement('bubbles', 0, 100, 300);
    let m = flowed(blankModel());
    for (const el of [rule, formula, bubbles]) m = addEl(m, el);
    const before = m.elements.slice();
    const out = tidyCanvas(m);
    expect(out.elements).toEqual(before);
    for (let i = 0; i < before.length; i += 1) expect(out.elements[i]).toBe(before[i]);
  });

  it('格子里的图片不动（它的 `x` 相对那一格，不是页面坐标）', () => {
    const kid = image(10, 10);
    const table = newElement('table', 0, 100, 100, {
      cols: 1,
      grid: [[{ children: [kid], pad: 0 }]],
    } as never) as ICanvasTableEl;
    const out = tidyCanvas(flowed(addEl(blankModel(), table)));
    const got = out.elements[0] as ICanvasTableEl;
    expect(got.grid[0][0]!.children[0]).toBe(kid);
  });
});

describe('幂等与「没变就不动」', () => {
  it('整理过再整理一遍**返回同一个对象**', () => {
    const once = tidyCanvas(flowed(addEl(blankModel(), text(100))));
    expect(tidyCanvas(once)).toBe(once);
  });

  it('只有不用整理的东西（公式 / 线条）⇒ 原样返回同一个 model', () => {
    let m = flowed(blankModel());
    m = addEl(m, newElement('formula', 0, 100, 100));
    m = addEl(m, newElement('rule', 0, 100, 200));
    expect(tidyCanvas(m)).toBe(m);
  });

  it('空文档原样返回', () => {
    const m = flowed(blankModel());
    expect(tidyCanvas(m)).toBe(m);
  });
});
