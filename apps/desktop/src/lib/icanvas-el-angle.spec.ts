/** **旋转（能转的那几件）** —— iCook 第一百零九轮（2026-10-13）。
 *
 *  用户口径（按时间）：「**删除表格旋转；让文字支持旋转**」＋「**图片也要支持旋转**」（第一百零八轮）
 *  ⇒「**实施表格旋转**」＋「导出 word 就保持一样的吗」（第一百零九轮，答案是**一样**）。
 *  所以能转的是 **文字 / 图片 / 表格** 三件（`ROTATABLE_KINDS` 是唯一一份名册）。
 *  第一百零七轮这一族原本长在表格上，第一百零八轮整节搬到 `lib/i-canvas-rotate.ts` 并改名，
 *  本轮把表格接回名册 —— 几何那半**一直没动过**，出口那半多钉一遍表格。
 *
 *  ## 这一族的根：**几何一格不改，只折「点」**
 *
 *  件自己的 `x/y/w/h` 说的永远是**没转过**那一套框（排版、吸附、格内命中算的都是它）。
 *  转起来之后唯一多出来的事是：**外来的点**先折进件的坐标系、算完再折回纸面。所以下面的钉子
 *  分四组，与 `i-canvas-rotate.ts` 里那一节逐条对应：
 *   ① 折点（`intoRotLocal` / `outOfRotLocal`）—— 折错方向的症状是「点这一格选中隔壁那一格」；
 *   ② 回锚（`rotAnchorShift`）—— 少了它的症状是「拖右边的锚点、左边那条边跟着跑」；
 *   ③ 复合旋转（`composeSpins` / `spinStyleOf`）—— 平铺覆盖层（选中框、八颗锚点）跟着转；
 *   ④ 外接框（`rotAabbOf`）—— 移动时吸附要贴「眼睛看到的那条边」。
 *
 *  ⚠️ **每段都带阴性对照**：角度 `0` / 没这个键时，折点那两个函数必须**原样返回**，
 *  `elementHtml` 也必须**逐字节**与从前相同 —— 存量 `.ick` 一个字节都不许动。
 */

import { describe, expect, it } from 'vitest';
import {
  composeSpins,
  elAngleOf,
  foldVec,
  intoRotLocal,
  outOfRotLocal,
  rotAabbOf,
  rotAbout,
  rotAnchorShift,
  spinStyleOf,
  type ICanvasRotFrame,
} from './i-canvas-rotate';
import { elementHtml, modelDocHtml, readModel } from './i-canvas-html';
import { addEl, blankModel, newElement } from './i-canvas-doc';
import type { ICanvasImageEl, ICanvasTableEl, ICanvasTextEl } from './i-canvas-model';

/** 一个 100 × 50、中心在 `(50, 25)` 的框（折点那几条全用这一个框）。 */
const F: ICanvasRotFrame = { x: 0, y: 0, w: 100, h: 50 };

/** 纸面上那一点在这个框**没转过**时该在的位置 —— `outOfRotLocal` 的逆，测试里自己算一遍
 *  （与实现里那两个函数**不是**同一段代码，红起来才说明问题在实现而不在测试）。 */
const spin1 = (deg: number, px: number, py: number) => rotAbout(50, 25, deg, px, py);

describe('`elAngleOf`：读角', () => {
  it('没有 / 0 / 非数 ⇒ 0（存量 `.ick` 全走这一档）', () => {
    expect(elAngleOf({})).toBe(0);
    expect(elAngleOf({ angle: 0 })).toBe(0);
    expect(elAngleOf({ angle: undefined })).toBe(0);
    expect(elAngleOf({ angle: Number.NaN })).toBe(0);
    expect(elAngleOf({ angle: Number.POSITIVE_INFINITY })).toBe(0);
    // 字符串（AI 手写的岛里出现过）也认
    expect(elAngleOf({ angle: '30' as unknown as number })).toBe(30);
  });

  it('负角与超过一圈的角**归一成 `[0, 360)`**：`-90` 与 `270` 是同一档', () => {
    expect(elAngleOf({ angle: -90 })).toBe(270);
    expect(elAngleOf({ angle: 450 })).toBe(90);
    expect(elAngleOf({ angle: 360 })).toBe(0);
    expect(elAngleOf({ angle: -360 })).toBe(0);
  });

  it('手里拿的是整个 `ICanvasEl`（公式 / 形状那些**没有**这一位；新表也还没转过）也读得动，给 0', () => {
    for (const kind of ['table', 'formula', 'shape'] as const) {
      const t = newElement(kind, 0, 0, 0) as ICanvasTableEl;
      expect(elAngleOf(t)).toBe(0);
    }
  });
});

describe('`rotAbout`：绕一点转（顺时针为正）', () => {
  it('0 度 ⇒ 原样', () => {
    expect(rotAbout(10, 20, 0, 3, 4)).toEqual({ x: 3, y: 4 });
  });

  it('90 度把 `+x` 转到 `+y`（屏幕坐标 y 朝下 ＝ CSS 的顺时针）', () => {
    const p = rotAbout(0, 0, 90, 10, 0);
    expect(p.x).toBeCloseTo(0, 9);
    expect(p.y).toBeCloseTo(10, 9);
  });

  it('绕定点转：定点自己不动', () => {
    const p = rotAbout(7, -3, 137, 7, -3);
    expect(p.x).toBeCloseTo(7, 9);
    expect(p.y).toBeCloseTo(-3, 9);
  });
});

describe('① 折点：`intoRotLocal` / `outOfRotLocal`', () => {
  it('阴性对照：没转过 ⇒ 两个函数**原样返回**（都是同一个点）', () => {
    expect(intoRotLocal(F, 12, 34)).toEqual({ x: 12, y: 34 });
    expect(outOfRotLocal(F, 12, 34)).toEqual({ x: 12, y: 34 });
  });

  it('两个方向互为逆：折进去再折出来回到原点', () => {
    for (const deg of [30, 90, -45, 270]) {
      const f = { ...F, angle: deg };
      const page = { x: 133, y: -7 };
      const out = outOfRotLocal(f, page.x, page.y);
      const back = intoRotLocal(f, out.x, out.y);
      expect(back.x).toBeCloseTo(page.x, 9);
      expect(back.y).toBeCloseTo(page.y, 9);
    }
  });

  it('「纸面上这一点」折回来正是它的局部坐标：拿手算的那一份当判据', () => {
    const f = { ...F, angle: 90 };
    // 局部左上角 (0,0) 转 90° 之后落在纸面的哪儿
    const p = spin1(90, 0, 0);
    expect(p.x).toBeCloseTo(75, 9);
    expect(p.y).toBeCloseTo(-25, 9);
    const back = intoRotLocal(f, p.x, p.y);
    expect(back.x).toBeCloseTo(0, 9);
    expect(back.y).toBeCloseTo(0, 9);
  });

  it('中心那一点怎么转都不动（它是不动点）', () => {
    const f = { ...F, angle: 137 };
    const back = intoRotLocal(f, 50, 25);
    expect(back.x).toBeCloseTo(50, 9);
    expect(back.y).toBeCloseTo(25, 9);
  });
});

describe('② 回锚：`rotAnchorShift`', () => {
  /** 一张框上**某一侧的锚点**在纸面上的位置（与实现里 `rotAnchorLocal` 同一个定义，
   *  这里独立写一遍）。`handle` 就是那颗被拖的把手。 */
  const anchorAt = (f: { x: number; y: number; w: number; h: number }, deg: number, handle: { x: number; y: number }) => {
    const ax = handle.x < 0 ? f.x + f.w : handle.x > 0 ? f.x : f.x + f.w / 2;
    const ay = handle.y < 0 ? f.y + f.h : handle.y > 0 ? f.y : f.y + f.h / 2;
    return rotAbout(f.x + f.w / 2, f.y + f.h / 2, deg, ax, ay);
  };

  it('阴性对照：没转过 ⇒ `{0, 0}`（一个像素都不挪）', () => {
    expect(rotAnchorShift(0, F, { x: 0, y: 0, w: 140, h: 50 }, { x: 1, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(rotAnchorShift(undefined, F, { x: 0, y: 0, w: 140, h: 50 }, { x: 1, y: 0 })).toEqual({ x: 0, y: 0 });
  });

  it('🔴 拖右边的锚点 ⇒ **左边那条边在纸面上不动**（转过之后最容易错的一条）', () => {
    for (const deg of [30, 90, 137, 270]) {
      const base = { x: 40, y: 60, w: 100, h: 50 };
      const next = { x: 40, y: 60, w: 140, h: 50 }; // 局部只往右长了 40
      const s = rotAnchorShift(deg, base, next, { x: 1, y: 0 });
      const p0 = anchorAt(base, deg, { x: 1, y: 0 });
      const p1 = anchorAt(next, deg, { x: 1, y: 0 });
      // 回锚之后，被拖的那一侧的新位置 ＋ 位移 ＝ 它原来的位置
      expect(p1.x + s.x).toBeCloseTo(p0.x, 0);
      expect(p1.y + s.y).toBeCloseTo(p0.y, 0);
    }
  });

  it('🔴 反过来也成立：**另一边真的动了**（不然「不动」是白给的）', () => {
    const base = { x: 0, y: 0, w: 100, h: 50 };
    const next = { x: 0, y: 0, w: 140, h: 50 };
    const deg = 90;
    const s = rotAnchorShift(deg, base, next, { x: 1, y: 0 });
    const q0 = anchorAt(base, deg, { x: -1, y: 0 });
    const q1 = anchorAt(next, deg, { x: -1, y: 0 });
    const moved = Math.hypot(q1.x + s.x - q0.x, q1.y + s.y - q0.y);
    expect(moved).toBeGreaterThan(30); // 拖了 40px ⇒ 这一头也该动差不多这么远
  });

  it('角上的把手：对面那个**角**被铆住', () => {
    const base = { x: 0, y: 0, w: 100, h: 50 };
    const next = { x: 0, y: 0, w: 130, h: 70 };
    const deg = 45;
    const s = rotAnchorShift(deg, base, next, { x: 1, y: 1 });
    const p0 = anchorAt(base, deg, { x: 1, y: 1 });
    const p1 = anchorAt(next, deg, { x: 1, y: 1 });
    expect(p1.x + s.x).toBeCloseTo(p0.x, 0);
    expect(p1.y + s.y).toBeCloseTo(p0.y, 0);
  });
});

describe('③ 复合旋转：`composeSpins` / `spinStyleOf`', () => {
  it('阴性对照：一个都没转 ⇒ `null`（调用方照旧不写 `transform`）', () => {
    expect(composeSpins([])).toBeNull();
    expect(composeSpins([{ cx: 10, cy: 10, deg: 0 }])).toBeNull();
    expect(composeSpins([{ cx: 10, cy: 10, deg: 360 }])).toBeNull();
  });

  it('只转一层 ⇒ 定点就是它自己的中心（转角原样）', () => {
    const s = composeSpins([{ cx: 30, cy: 40, deg: 25 }]);
    expect(s).not.toBeNull();
    expect(s!.deg).toBe(25);
    expect(s!.ox).toBeCloseTo(30, 9);
    expect(s!.oy).toBeCloseTo(40, 9);
  });

  it('🔴 两层：复合成「绕某一定点转」之后与**逐层各转一次**逐点重合（先里后外）', () => {
    // ⚠️ 今天能转的只有叶子件（文字 / 图片），装不了别的件 ⇒ 编辑器那条路上**只有一条链**；
    //    这一条留着是因为 `composeSpins` 本来就按「一串」写的，将来真出现嵌套件时不用重写。
    const outer = { cx: 200, cy: 160, deg: 30 };
    const inner = { cx: 90, cy: 70, deg: 55 };
    const s = composeSpins([outer, inner])!; // 次序＝从外到内
    expect(s.deg).toBe(85);
    for (const p of [
      { x: 0, y: 0 },
      { x: 90, y: 70 },
      { x: 200, y: 160 },
      { x: -33, y: 412 },
    ]) {
      // 真身：先被里层转、再连里层一起被外层转
      const q = rotAbout(inner.cx, inner.cy, inner.deg, p.x, p.y);
      const real = rotAbout(outer.cx, outer.cy, outer.deg, q.x, q.y);
      const comp = rotAbout(s.ox, s.oy, s.deg, p.x, p.y);
      expect(comp.x).toBeCloseTo(real.x, 6);
      expect(comp.y).toBeCloseTo(real.y, 6);
    }
  });

  it('`spinStyleOf`：`transform-origin` 写的是**定点减这一件的左上角**（百分比不是按件算的）', () => {
    const s = composeSpins([{ cx: 30, cy: 40, deg: 25 }])!;
    const st = spinStyleOf({ x: 10, y: 4 }, s);
    expect(st.transform).toBe('rotate(25deg)');
    expect(st.transformOrigin).toBe('20px 36px');
  });
});

describe('④ 外接框：`rotAabbOf`', () => {
  it('阴性对照：没转过 ⇒ 原样返回**同一个对象**（调用方按 `===` 判）', () => {
    const b = { x: 1, y: 2, w: 3, h: 4 };
    expect(rotAabbOf(b, 0)).toBe(b);
    expect(rotAabbOf(b, undefined)).toBe(b);
  });

  it('90 度：宽高对调、中心不动', () => {
    const b = { x: 0, y: 0, w: 100, h: 40 };
    const a = rotAabbOf(b, 90);
    expect(a.w).toBeCloseTo(40, 9);
    expect(a.h).toBeCloseTo(100, 9);
    expect(a.x + a.w / 2).toBeCloseTo(50, 9);
    expect(a.y + a.h / 2).toBeCloseTo(20, 9);
  });

  it('45 度：边长是 `(w+h)/√2`（斜着的正方形最宽那一条）', () => {
    const a = rotAabbOf({ x: 0, y: 0, w: 100, h: 100 }, 45);
    expect(a.w).toBeCloseTo((200 * Math.SQRT1_2), 9);
    expect(a.h).toBeCloseTo((200 * Math.SQRT1_2), 9);
  });
});

/* --------------------------- ⑤ 折向量：`foldVec` --------------------------- */

describe('⑤ 折向量：`foldVec`（第一百一十轮）', () => {
  it('阴性对照：`deg` 为 0 / 缺省 ⇒ **原样**返回（顶层件、以及没转过的每一层）', () => {
    expect(foldVec(0, -1, 40, -4.5)).toEqual({ x: 40, y: -4.5 });
    expect(foldVec(0, 1, 40, -4.5)).toEqual({ x: 40, y: -4.5 });
    // 与「按度数的 `rotAbout`」也一致：0 度那一档一个字节都不多绕
    const z = foldVec(0, -1, 7, 9);
    const r = rotAbout(0, 0, 0, 7, 9);
    expect(z.x).toBe(r.x);
    expect(z.y).toBe(r.y);
  });

  it('90 度：纸面往右 40 ⇒ 表自己那套坐标系里是**往上** 40（真机读数 `Δ=(+4.5,+40.0)`）', () => {
    // 指针对着屏幕往右走 40px，件却往下跑 40px —— 就是「不折」的那一份；
    // 折进去之后，交给 `translate` 的那一对才是表自己那套里的 `(0, -40)`。
    const v = foldVec(90, -1, 40, 0);
    expect(v.x).toBeCloseTo(0, 9);
    expect(v.y).toBeCloseTo(-40, 9);
  });

  it('折进去再送出来 ＝ 回到原样（两个方向互逆）', () => {
    for (const deg of [30, 45, 90, 180, 275, -90]) {
      const inn = foldVec(deg, -1, 40, -4.5);
      const back = foldVec(deg, 1, inn.x, inn.y);
      expect(back.x).toBeCloseTo(40, 9);
      expect(back.y).toBeCloseTo(-4.5, 9);
    }
  });

  it('🔴 向量**只认角度、不认圆心**：一层层折 ≡ 按角度和折一次（两层嵌套的前提）', () => {
    // 位移往哪儿挪一圈都还是那个方向 —— 所以 `chainAngleOf` 把链上的角**加起来**就够了，
    // 不用（也不该）去求那几层的圆心。这一条就是 `chainAngleOf` 那几处调用点的地基。
    const x = 40;
    const y = -4.5;
    const first = foldVec(30, -1, x, y);
    const step = foldVec(60, -1, first.x, first.y);
    const once = foldVec(90, -1, x, y);
    expect(step.x).toBeCloseTo(once.x, 9);
    expect(step.y).toBeCloseTo(once.y, 9);
  });
});

/* ------------------------------ 出口：HTML ------------------------------ */

/** 一件**能转的**件（`deg` 为 0 时**不写那个键** —— 与面板同一条「清除用删空字段」）。
 *  🔴 **`id` 必须钉死**：`newElement` 每次都现生成一个，两次调用比字节就会全红在那一串随机 id 上
 *  （真事变红之前先被噪声淹没）。 */
function textEl(seed: Record<string, unknown> = {}): ICanvasTextEl {
  return newElement('text', 0, 100, 200, { id: 'X1', text: '甲', ...seed } as never) as ICanvasTextEl;
}

function imageEl(seed: Record<string, unknown> = {}): ICanvasImageEl {
  return newElement('image', 0, 100, 200, { id: 'X1', src: 'data:image/png;base64,AAAA', ...seed } as never) as ICanvasImageEl;
}

/** 表格那一件（第一百零九轮接回名册的那一族）：`cols`/`rows` 给最小的规整形状就够。 */
function tableEl(seed: Record<string, unknown> = {}): ICanvasTableEl {
  return newElement('table', 0, 100, 200, { id: 'X1', cols: 2, rows: 2, ...seed } as never) as ICanvasTableEl;
}

/** 名册（`ROTATABLE_KINDS`）里那三件 —— **一条判据跑三遍**，漏一族就红在这里。 */
const ROTATABLE = [textEl, imageEl, tableEl];

describe('出口：`elementHtml` 只在**真转过**时多写一层内壳（文字 / 图片 / 表格各一遍）', () => {
  const htmlOf = (el: ReturnType<typeof textEl> | ReturnType<typeof imageEl> | ReturnType<typeof tableEl>) =>
    elementHtml(addEl(blankModel(), el).elements[0]!, { page: 0, pages: 1 });

  it('阴性对照：没有 `angle` 键 / `angle: 0` / `angle: 360` / `NaN` ⇒ **逐字节相同**，且没有 `transform`', () => {
    for (const make of ROTATABLE) {
      const none = htmlOf(make({}));
      expect(htmlOf(make({ angle: 0 }))).toBe(none);
      expect(htmlOf(make({ angle: 360 }))).toBe(none);
      expect(htmlOf(make({ angle: Number.NaN }))).toBe(none);
      expect(none).not.toContain('transform');
      expect(none).not.toContain('data-el-angle');
    }
  });

  it('转 30 度 ⇒ 多一层内壳，那一句 `rotate(30deg)` 在里面（外层只多 `data-el-angle` 与「不许裁」那一句）', () => {
    for (const make of ROTATABLE) {
      const none = htmlOf(make({}));
      const spun = htmlOf(make({ angle: 30 }));
      expect(spun).toContain('transform:rotate(30deg)');
      expect(spun).toContain('data-el-angle="30"');
      /* 外层那一段（到第一个 `>` 为止）与没转过那份的差别**只有两处、都是点名的**：
         · `data-el-angle`（编辑档与覆盖层认它）；
         · `;overflow:visible`（**不许裁**：转出去的那几个角落在件自己的框外，`.blk` 是
           `overflow:hidden`，不补这一句屏幕上就是「转完之后高度被裁掉一截」——
           用户口径 2026-10-13「旋转后高度为何被裁」）。
         🔴 外层**绝不能**多一句 `transform`（拖动时 `.ice-ghost` 的位移靠**类里**那句，内联会把它压掉）。 */
      const head = (s: string) => s.slice(0, s.indexOf('>') + 1);
      expect(head(spun).replace(' data-el-angle="30"', '').replace(';overflow:visible', '')).toBe(head(none));
      expect(head(spun)).not.toContain('transform');
      expect(spun.endsWith('</div></div>')).toBe(true);
    }
  });

  it('🔴 转过之后外框补 `overflow:visible`（不补就是「高度被裁」）；件自己的框、宽高一个数不改', () => {
    for (const make of ROTATABLE) {
      const none = htmlOf(make({}));
      const spun = htmlOf(make({ angle: 30 }));
      /* 补在**外框**上（到第一个 `>` 为止那一段），不是内壳上 —— 裁不裁是外框说了算 */
      const head = spun.slice(0, spun.indexOf('>') + 1);
      expect(head).toContain('overflow:visible');
      expect(head).toContain('width:');   // 盒子照旧是轴对齐那个框
      /* 阴性对照：没转过的那一份**一个字节都不多**（`.blk` 自带的 `overflow:hidden` 照旧生效） */
      expect(none).not.toContain('overflow:visible');
    }
  });

  it('文字：**垂直对齐那一句跟着进内层**（留在外层 ⇒ 转过之后字回到顶端，且不报错）', () => {
    const spun = htmlOf(textEl({ angle: 30, valign: 'center' }));
    expect(spun).toContain('display:flex;flex-direction:column;justify-content:center;');
    // 内层那一句里既有 `rotate` 又有 `flex`，而外层（到第一个 `>`）里**没有** `flex`
    const head = spun.slice(0, spun.indexOf('>') + 1);
    expect(head).not.toContain('flex');
    expect(spun.indexOf('transform:rotate(30deg)')).toBeLessThan(spun.indexOf('display:flex'));
  });

  it('负角 / 超过一圈的角：写出来的是**归一后**那个度数（`-90` ⇒ `270`）', () => {
    expect(htmlOf(textEl({ angle: -90 }))).toContain('transform:rotate(270deg)');
    expect(htmlOf(imageEl({ angle: 450 }))).toContain('transform:rotate(90deg)');
    expect(htmlOf(tableEl({ angle: 450 }))).toContain('transform:rotate(90deg)');
  });

  it('🔴 表格照转（第一百零九轮「实施表格旋转」）：**整张表**（连同框线那一层）跟着内壳转', () => {
    const html = htmlOf(tableEl({ id: 'T1', angle: 30 }));
    expect(html).toContain('transform:rotate(30deg)');
    expect(html).toContain('data-el-angle="30"');
    /* 🔴 转的是**整张表**：内壳里装的是表自己那一层（`tablePaintHtml` —— 框线/底纹那些
       `box-sizing:border-box` 的格子 div；画布上的表**不是** `<table>` 骨架）。
       只把「格里的件」跟着转的话，屏幕上看着像没转（表框还正着）。 */
    const inner = html.slice(html.indexOf('transform:rotate(30deg)'));
    expect(inner).toContain('box-sizing:border-box');
  });

  it('🔴 格里的件**不单独转**（转的是整张表那一层，件跟着走 —— 两处都写会转两次）', () => {
    const html = htmlOf(tableEl({ id: 'T1', angle: 30 }));
    expect(html.match(/transform:rotate\(/g)!.length).toBe(1);
  });

  it('这个角**存得下、读得回**（岛那一趟不许把它丢掉，名册里三件各一遍）', () => {
    for (const make of ROTATABLE) {
      const doc = modelDocHtml('卷子', addEl(blankModel(), make({ angle: 30 })));
      const back = readModel(doc);
      expect(back).not.toBeNull();
      expect((back!.elements[0] as ICanvasTextEl).angle).toBe(30);
    }
  });

  it('模型那一趟也不多写：没转过时岛上**没有** `angle` 键（名册里三件各一遍）', () => {
    for (const make of ROTATABLE) {
      const doc = modelDocHtml('卷子', addEl(blankModel(), make({})));
      expect(doc).not.toContain('"angle"');
    }
  });
});
