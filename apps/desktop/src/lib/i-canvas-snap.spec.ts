/** 吸附的钉子。它是**连续操作**（每帧都算），毛病全在「吸不住 / 吸上去又弹回来 / 该动的不动
 *  不该动的动了」这几样上 —— 都只有拖起来才知道，所以在这儿逐条钉。
 */

import { describe, expect, it } from 'vitest';
import { SNAP_PX, lockCornerBox, snapCorner, snapEdge, snapMove, snapResize, type ISnapCtx } from './i-canvas-snap';
import { columnsOf, type ICanvasColumnSpec } from './i-canvas-geometry';
import type { ICanvasEl } from './i-canvas-model';

const A4 = { w: 794, h: 1123 };
const M = { top: 56, right: 56, bottom: 56, left: 56 };

/** A4 **两栏**：栏几何从**真那个函数**（`columnsOf`）取 —— 免得这里写死一份、盘上又走另一份。
 *  缺省版心 682、栏距 24 ⇒ 每栏 329 ⇒ 第一栏 `56..385`、第二栏 `409..738`。
 *  ⚠️ **385 与 409 就是这一轮的靶子**：两条都**不是**纸沿、也**不是**版心沿 ——
 *  没有这次改动，它们在 `candidates` 里一条候选都算不上。 */
const COLS2 = columnsOf({ cols: 2 })!;

function ctx(others: Partial<ICanvasEl>[] = [], cols: ICanvasColumnSpec | null = null): ISnapCtx {
  return { others: others as ICanvasEl[], paper: A4, margin: M, cols };
}

const box = (x: number, y: number, w = 100, h = 40) => ({ x, y, w, h });

describe('移动吸附', () => {
  it('阈值内吸到另一块的左边（差 3px 就吸上去）', () => {
    // ⚠️ 用**窄框**：两块等宽时「左边对左边」与「中线对中线」的位移**必然相同**，
    //    而规则是同距离中线优先（见下一条）——那测的就不是边线了
    const r = snapMove(box(203, 500, 60), ctx([{ x: 200, y: 100, w: 100, h: 40 }]));
    expect(r.x).toBe(200);
    expect(r.guides).toEqual([{ v: true, at: 200 }]);
  });

  it('🔴 同距离时**中线优先**（等宽的两块并排，吸的是中线不是左边）', () => {
    const r = snapMove(box(203, 500), ctx([{ x: 200, y: 100, w: 100, h: 40 }]));
    expect(r.guides).toEqual([{ v: true, at: 250 }]); // 对方中线
  });

  it('阈值外不动（差 20px 时不该被吸走 —— 那是「明明想错开一点」）', () => {
    const r = snapMove(box(220, 500), ctx([{ x: 200, y: 100, w: 100, h: 40 }]));
    expect(r.x).toBe(220);
    expect(r.guides).toEqual([]);
  });

  it('右边、上边、下边、以及**中线**都能吸', () => {
    expect(snapMove(box(97, 500), ctx([{ x: 200, y: 100, w: 100, h: 40 }])).x).toBe(100); // 自己的右边贴对方左边
    expect(snapMove(box(500, 103), ctx([{ x: 200, y: 100, w: 100, h: 40 }])).y).toBe(100);
    expect(snapMove(box(500, 137), ctx([{ x: 200, y: 100, w: 100, h: 40 }])).y).toBe(140); // 自己的下边贴对方下边
    expect(snapMove(box(500, 118), ctx([{ x: 200, y: 100, w: 100, h: 40 }])).y).toBe(120); // 中线对中线
  });

  it('吸版心四边与纸面（纸张设置改了以后，版心边是用户最想对齐的那条）', () => {
    expect(snapMove(box(54, 500), ctx()).x).toBe(56); // 版心左边
    expect(snapMove(box(3, 500, 100, 40), ctx()).x).toBe(0); // 纸面左边
    expect(snapMove(box(500, 53), ctx()).y).toBe(56); // 版心上边
  });

  it('版心中线也能吸（「这一栏居中」比「与上面那块左对齐」更常要）', () => {
    // 版心 794-112=682，中线在 56+341=397；框宽 100 ⇒ 左上角在 397-50=347 时居中
    expect(snapMove(box(350, 500), ctx()).x).toBe(347);
  });

  it('🔴 只改 x/y —— 尺寸不归它管', () => {
    const r = snapMove(box(203, 500, 120, 30), ctx([{ x: 200, y: 100, w: 100, h: 40 }]));
    expect(r.x).toBe(200);
    expect(Object.keys(r).sort()).toEqual(['guides', 'x', 'y']);
  });

  it('两条轴互不干扰（x 吸住不影响 y 该不该吸）', () => {
    const r = snapMove(box(203, 500), ctx([{ x: 200, y: 100, w: 100, h: 40 }]));
    expect(r.y).toBe(500);
    expect(r.guides).toHaveLength(1);
  });

  it('阈值边界：正好 SNAP_PX 吸、多 1px 不吸', () => {
    expect(snapMove(box(200 + SNAP_PX, 500), ctx([{ x: 200, y: 100, w: 100, h: 40 }])).x).toBe(200);
    expect(snapMove(box(200 + SNAP_PX + 1, 500), ctx([{ x: 200, y: 100, w: 100, h: 40 }])).x).toBe(200 + SNAP_PX + 1);
  });
});

describe('改尺寸吸附', () => {
  it('🔴 拖右边只动右边，左边纹丝不动（「拖右边结果左边也跑了」是最招人烦的一种）', () => {
    const r = snapResize(box(100, 100, 97, 40), { x: 1, y: 0 }, ctx([{ x: 200, y: 100, w: 50, h: 40 }]));
    expect(r.x).toBe(100); // 左边没动
    expect(r.w).toBe(100); // 右边从 197 吸到 200 ⇒ 宽 100
    expect(r.guides).toEqual([{ v: true, at: 200 }]);
  });

  it('拖左边只动左边，右边不动', () => {
    const r = snapResize(box(203, 100, 97, 40), { x: -1, y: 0 }, ctx([{ x: 200, y: 100, w: 50, h: 40 }]));
    expect(r.x).toBe(200);
    expect(r.x + r.w).toBe(300); // 右边还是原来的 300
  });

  it('竖向同理', () => {
    const r = snapResize(box(100, 100, 50, 37), { x: 0, y: 1 }, ctx([{ x: 100, y: 140, w: 50, h: 20 }]));
    expect(r.y).toBe(100);
    expect(r.h).toBe(40);
  });

  it('🔴 反拖过头得到最小 1px，不是负的宽高（负宽高在浏览器里是「元素消失」而不是报错）', () => {
    const r = snapResize(box(100, 100, 10, 10), { x: 1, y: 1 }, ctx());
    expect(r.w).toBeGreaterThanOrEqual(1);
    expect(r.h).toBeGreaterThanOrEqual(1);
  });

  it('改尺寸不吸中线（拖边框时框的中线自己在动，「吸住自己」手感很怪）', () => {
    // 版心中线 397：把右边拖到 397-4=393 时**不该**吸上去（中线不参与）
    const r = snapResize(box(200, 100, 197, 40), { x: 1, y: 0 }, ctx());
    expect(r.w).toBe(197);
  });

  it('两个方向可以同时吸', () => {
    const r = snapResize(box(100, 100, 97, 37), { x: 1, y: 1 }, ctx([{ x: 200, y: 140, w: 50, h: 20 }]));
    expect([r.w, r.h]).toEqual([100, 40]);
    expect(r.guides).toHaveLength(2);
  });
});

describe('单条边吸附（`snapEdge`）—— 拖角时只吸**主导**那一条边，走的就是它', () => {
  it('阈值内给出「挪多少 + 吸到哪条线」', () => {
    const hit = snapEdge(197, 'x', ctx([{ x: 200, y: 100, w: 50, h: 40 }]));
    expect(hit).toEqual({ delta: 3, at: 200 });
  });

  it('🔴 阴性对照：阈值外给 `null`（不是给一个 `delta: 0` 的假命中 —— 那会画出一根没吸住的线）', () => {
    expect(snapEdge(220, 'x', ctx([{ x: 200, y: 100, w: 50, h: 40 }]))).toBeNull();
  });

  it('🔴 阴性对照：**另一条轴**上的目标不参与（x 那条边不会吸到 y 的线上去）', () => {
    // 目标的上边在 300；拿它当 x 的候选去问 ⇒ 一条都不该命中
    expect(snapEdge(300, 'x', ctx([{ x: 600, y: 300, w: 50, h: 40 }]))).toBeNull();
    expect(snapEdge(300, 'y', ctx([{ x: 600, y: 300, w: 50, h: 40 }]))).toEqual({ delta: 0, at: 300 });
  });
});

describe('🔴 拖**角** ⇒ 等比缩放（`lockCornerBox`）—— 用户口径 2026-10-11 第八十三轮「所有组件：拖动四个角是需要等比缩放」', () => {
  /** 基准 400×200（2:1），左上角在 (100, 100) */
  const base = { x: 100, y: 100, w: 400, h: 200 };
  const se = { x: 1 as const, y: 1 as const };
  const nw = { x: -1 as const, y: -1 as const };
  const ratioOf = (b: { w: number; h: number }) => b.w / b.h;

  it('拖右下角、**横向为主** ⇒ 宽说了算、高按比例跟，左上角一个像素不动', () => {
    const dragged = { x: 100, y: 100, w: 460, h: 210 }; // 手拖的：+60 / +10
    const r = lockCornerBox(base, dragged, se);
    expect([r.x, r.y]).toEqual([100, 100]); // 对角（左上）钉在原地
    expect(r.w).toBe(460); // 主导轴听手的
    expect(r.h).toBe(230); // 🔴 不是手拖到的 210 —— 这一轴按比例推出来
    expect(Math.abs(ratioOf(r) - ratioOf(base))).toBeLessThan(1e-9);
    // **阴性对照**：不锁的话就是手拖那个框（宽高各走各的）—— 测的必须是「锁」，不是恒等
    expect(r).not.toEqual(dragged);
  });

  it('🔴 **竖向为主** ⇒ 主导轴换成 y：高听手的，宽按比例跟（用户口径「变化更明显的那一轴」）', () => {
    const r = lockCornerBox(base, { x: 100, y: 100, w: 410, h: 270 }, se);
    expect(r.h).toBe(270);
    expect(r.w).toBe(540); // 不是手拖到的 410
    expect(Math.abs(ratioOf(r) - ratioOf(base))).toBeLessThan(1e-9);
  });

  it('拖左上角（`nw`）⇒ **右下角**钉在原地（对边不动那条纪律的另一半）', () => {
    const r = lockCornerBox(base, { x: 40, y: 70, w: 460, h: 230 }, nw);
    expect(r.x + r.w).toBe(base.x + base.w); // 400 + 100 = 500
    expect(r.y + r.h).toBe(base.y + base.h); // 200 + 100 = 300
    expect(r.w).toBe(460);
    expect(r.h).toBe(230);
  });

  it('🔴 **不是角 ⇒ 原样返回那一份**（四条边中点那一档的语义是「只改这一轴」，与等比互斥）', () => {
    const dragged = { x: 100, y: 100, w: 460, h: 210 };
    expect(lockCornerBox(base, dragged, { x: 1, y: 0 })).toBe(dragged);
    expect(lockCornerBox(base, dragged, { x: 0, y: -1 })).toBe(dragged);
  });

  it('🔴 **反拖过界**（拖到对边外面）⇒ 缩到「每轴 ≥ 1px」那一档就停住，比例仍守住、不吐 NaN', () => {
    // 老写法是「宽塌成 1、高不动」—— 这一档是**行为变化**，真机走查与文档都记了
    const r = lockCornerBox(base, { x: 100, y: 100, w: -300, h: -100 }, se);
    expect([r.w, r.h]).toEqual([2, 1]);
    expect(Number.isFinite(r.w) && Number.isFinite(r.h)).toBe(true);
    expect(r.w).toBeGreaterThanOrEqual(1);
    expect(r.h).toBeGreaterThanOrEqual(1);
    expect(Math.abs(ratioOf(r) - ratioOf(base))).toBeLessThan(1e-9);
  });

  it('🔴 撞**地板**：一轴被顶住 ⇒ 另一轴**按比例一起走**（不是单独把那一轴抬上去 —— 那样比例就破了）', () => {
    // 表格给地板：行各有各的内容地板；这里只给高那一轴
    const r = lockCornerBox(base, { x: 100, y: 100, w: 200, h: 100 }, se, { h: 190 });
    expect(r.h).toBe(190); // 手想缩到 100 ⇒ 顶在 190
    expect(r.w).toBe(380); // 🔴 宽跟着比例走，不是留在手拖到的 200
    expect(Math.abs(ratioOf(r) - ratioOf(base))).toBeLessThan(1e-9);
  });

  it('基准退化（宽 0）⇒ 退回老的自由缩放，绝不吐 NaN', () => {
    const dragged = { x: 100, y: 100, w: 460, h: 210 };
    expect(lockCornerBox({ x: 0, y: 0, w: 0, h: 200 }, dragged, se)).toBe(dragged);
  });

  it('同一输入算两遍**逐字段相同**（比例基准恒取 `base`，不是上一帧 —— 逐帧累乘才会漂）', () => {
    const dragged = { x: 100, y: 100, w: 437, h: 213 };
    expect(lockCornerBox(base, dragged, se)).toEqual(lockCornerBox(base, dragged, se));
  });
});

describe('🔴 拖角的完整一趟（`snapCorner`）—— 只吸**主导**那条边', () => {
  const base = { x: 100, y: 100, w: 400, h: 200 };
  const se = { x: 1 as const, y: 1 as const };
  /** 右手边有个目标（左边缘 562）、下边也有个目标（上边缘 302）—— 两条都在 6px 内 */
  const others = [
    { x: 562, y: 500, w: 50, h: 40 },
    { x: 700, y: 302, w: 50, h: 40 },
  ];

  it('🔴 阴性对照（先把靶子确认在射程内）：`snapResize` 走同一份 `ctx` **两条轴都吸得上**', () => {
    const plain = snapResize({ x: 100, y: 100, w: 460, h: 200 }, se, ctx(others));
    expect(plain.guides).toHaveLength(2); // ← 少了这一条，下面那条「只有一根」就是空转
  });

  it('🔴 只吸主导那一条边 ⇒ **辅助线最多一根**，且吸到哪儿尺寸就停在那儿', () => {
    const r = snapCorner(base, { x: 100, y: 100, w: 460, h: 200 }, se, ctx(others));
    // 横向为主（1.15 vs 1.0）⇒ 只吸右边那条；下边那根**不画**（画了就是「画着线却没停上去」）
    expect(r.guides).toEqual([{ v: true, at: 562 }]);
    expect(r.x + r.w).toBe(562); // 右边缘真的落在辅助线上
    expect(r.w).toBe(462); // 560 → 562
    expect(r.h).toBe(231); // 按 2:1 推出来（不是 200）
  });

  it('没有角那两颗手柄时照旧交给 `snapResize`（这一档不锁比例）', () => {
    const r = snapCorner(base, { x: 100, y: 100, w: 460, h: 200 }, { x: 1, y: 0 }, ctx(others));
    expect(r.w).toBe(462); // 吸上了
    expect(r.h).toBe(200); // 高一个字节不动（不是按比例推的）
  });
});

describe('🔴 栏界吸附 —— 用户口径 2026-10-12「分栏后中间的栏框要有吸附功能」', () => {
  it('拖件吸到**第一栏的右缘**（385：不是纸沿、也不是版心沿，从前它一条候选都不是）', () => {
    const r = snapMove(box(388, 500, 60), ctx([], COLS2));
    expect(r.x).toBe(385);
    expect(r.guides).toEqual([{ v: true, at: 385 }]);
  });

  it('拖件吸到**第二栏的左缘**（409 —— 栏距那条缝的另一侧）', () => {
    expect(snapMove(box(406, 500, 60), ctx([], COLS2)).x).toBe(409);
  });

  it('🔴 阴性对照：**同一份框、不带栏** ⇒ 一个像素都不动（证明上面那两条是分栏带来的）', () => {
    const r = snapMove(box(388, 500, 60), ctx());
    expect(r.x).toBe(388);
    expect(r.guides).toEqual([]);
  });

  it('🔴 改尺寸也吃栏界：拖**右边**吸到 385 ⇒ 宽 = 385 − 56，左边纹丝不动', () => {
    const r = snapResize(box(56, 500, 326, 40), { x: 1, y: 0 }, ctx([], COLS2));
    expect(r.x).toBe(56);
    expect(r.w).toBe(329); // 右边 382 → 385
    expect(r.guides).toEqual([{ v: true, at: 385 }]);
  });

  it('🔴 栏界**只属于 x 轴**：竖线不许跑到 y 上当候选（`385` 就在射程里，仍不许吸）', () => {
    const r = snapMove(box(500, 383, 100, 40), ctx([], COLS2));
    expect(r.y).toBe(383);
    expect(r.guides).toEqual([]);
  });

  it('四栏：中间那几条栏界也都在（栏宽 152.5 是小数，照吸）', () => {
    const c4 = columnsOf({ cols: 4 })!;
    expect([c4.colW, c4.gap]).toEqual([152.5, 24]); // 版心 682、三条缝 72 ⇒ 每栏 152.5
    expect(snapMove(box(407, 500, 40), ctx([], c4)).x).toBe(409); // 第三栏左缘
    expect(snapMove(box(586, 500, 40), ctx([], c4)).x).toBe(585.5); // 第四栏左缘
  });

  it('🔴 阴性对照：栏界进来以后，**别的吸法一个字节都没变**（栏线也在射程内，仍让更近的那条赢）', () => {
    const others = [{ x: 700, y: 100, w: 100, h: 40 }];
    // 对方左缘 700（差 3）与第二栏右缘 738（差 5）都在半径里 ⇒ 该听 700 的，与不带栏时同一个解
    expect(snapMove(box(703, 500, 60), ctx(others, COLS2))).toEqual(snapMove(box(703, 500, 60), ctx(others)));
  });
});