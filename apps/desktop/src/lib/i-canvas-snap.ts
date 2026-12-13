/** 拖动/改尺寸时的**吸附** —— 纯函数，输入「当前框 + 其它框 + 页几何」，输出「吸到哪、画哪几条辅助线」。
 *
 *  ## 为什么要单开一份
 *
 *  吸附是**连续操作**（每帧都算），而它的毛病全在一眼看不出的地方：吸不住、吸上去又弹回来、
 *  两个方向互相打架。放在组件里就只能靠肉眼试；放这里能逐条钉。
 *
 *  ## 吸谁
 *
 *  | 目标 | 来源 |
 *  |---|---|
 *  | 其它元素的**左右边 / 上下边**（+ 移动时的**中线**） | 同一页里除自己以外的元素 |
 *  | **版心**的四条边与两条中线、**纸面**的四条边 | `pageGeometryOf` 算出来的纸面与页边距 |
 *  | **栏框**的左右两条边（竖线，**只喂 x 轴**） | `ctx.cols` —— 那一页的栏数 / 栏宽 / 栏距 |
 *
 *  ## 两条不退让的规则
 *
 *  - **同一条轴上只吸一次**：x 方向只认最近的那个候选，吸住就不再被更远的改写
 *  - **同距离时中线优先**：试卷里「这一栏居中」比「与上面那块左对齐」更常要
 *
 *  ⚠️ 阈值是**纸面像素**（不是屏幕像素）：缩放由外层 `zoom` 负责，这里算的是文档坐标，
 *  所以阈值不随缩放变 —— 缩到 50% 时手感仍然是「6 个文档像素」而不是「12 个屏幕像素」。
 */

import type { ICanvasColumnSpec, ICanvasMargin } from './i-canvas-geometry';
import type { ICanvasEl } from './i-canvas-model';

/** 吸附半径（纸面 px）。6 是手感的数：再小要蹭半天，再大就会「明明想错开一点却被吸过去」。 */
export const SNAP_PX = 6;

export interface ISnapBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 一条辅助线：`v` 画在某个 x 上，`h` 画在某个 y 上 */
export interface ISnapGuide {
  v: boolean;
  at: number;
}

export interface ISnapCtx {
  /** 同一页里**除自己以外**的元素 */
  others: readonly ICanvasEl[];
  paper: { w: number; h: number };
  margin: ICanvasMargin;
  /** 那一页的**栏几何**（`columnsOf(setup)`；没分栏就是 `null`）—— 栏界要靠它才成为吸附目标。
   *
   *  ⚠️ 取的是**被拖那一件所在那页**的那一份（`ctxOf` 里与 `paper` / `margin` 同一个来源）：
   *  各页的栏数可以不同，拿别页的栏去吸本页的件就是「吸到一根看不见的线上」。
   *  ⚠️ 可选：不传 ⇒ 与从前**逐位相同**（没有这一维）。 */
  cols?: ICanvasColumnSpec | null;
}

/** 移动的结果：只可能改位置（尺寸跟着框走） */
export interface ISnapMove {
  x: number;
  y: number;
  guides: ISnapGuide[];
}

/** 改尺寸的结果：四条边都可能动 */
export interface ISnapResize extends ISnapBox {
  guides: ISnapGuide[];
}

/** 一条轴上的候选线：`lines` 是边线，`centers` 是中线（**中线可以不给** —— 改尺寸时不吸中线，
 *  因为拖边框的时候框的中线自己在动，「吸住自己」的手感很怪）。 */
function candidates(ctx: ISnapCtx, axis: 'x' | 'y', withCenters: boolean): { lines: number[]; centers: number[] } {
  const { paper, margin, others, cols } = ctx;
  const size = axis === 'x' ? paper.w : paper.h;
  const near = axis === 'x' ? margin.left : margin.top;
  const far = axis === 'x' ? paper.w - margin.right : paper.h - margin.bottom;
  const lines = [0, size, near, far];
  // **栏框**（用户口径 2026-10-12「分栏后中间的栏框要有吸附功能」）：分栏之后，「中间那条栏界」
  // 恰恰是最该对齐的一条线 —— 而它**不在**上面那四条里（纸沿与版心沿都在最外圈，中间的缝没人管）。
  // 每一栏的**左右两条边**都算（＝栏距那条缝的两侧各一条）；最外那两条与 `near` / `far` 重合，
  // 重合不碍事：同一条线进两次 ⇒ 位移相同 ⇒ 排序结果一个字节不变。
  // ⚠️ **只喂 x 轴**：栏是**竖条**，它的上下两条边就是版心的上下边（已经在 `near` / `far` 里了）。
  //    谁哪天顺手把这段挪到轴外面去，`y` 上就会多出一堆「看不见的竖线候选」——
  //    `i-canvas-snap.spec.ts` 里那条「栏界只属于 x 轴」就是钉这个的。
  if (cols && axis === 'x') {
    const pitch = cols.colW + cols.gap;
    for (let i = 0; i < cols.count; i += 1) {
      const l = cols.left + i * pitch;
      lines.push(l, l + cols.colW);
    }
  }
  const centers = withCenters ? [size / 2, (near + far) / 2] : [];
  for (const o of others) {
    if (axis === 'x') {
      lines.push(o.x, o.x + o.w);
      if (withCenters) centers.push(o.x + o.w / 2);
    } else {
      lines.push(o.y, o.y + o.h);
      if (withCenters) centers.push(o.y + o.h / 2);
    }
  }
  return { lines, centers };
}

/** 一条轴上：这个框自己的几条线各自去找候选，**谁最近听谁的**。
 *  返回「要挪多少」与「吸到的那条线在哪」（辅助线就画在它上面）。
 *
 *  ⚠️ 写成「先收集再排序」而不是「边扫边留最好的那个」：后者要在闭包里改外层的 `let`，
 *  而 TS 的控制流分析看不见闭包里的赋值 —— 它会认定那个变量恒为 `null`（编译期就红）。
 *  排序的第二个键是 `center`，也就是**同距离时中线优先**。 */
function snapAxis(edges: readonly number[], cand: { lines: number[]; centers: number[] }): { delta: number; at: number } | null {
  const hits: { delta: number; at: number; center: boolean }[] = [];
  const consider = (target: number, center: boolean) => {
    for (const e of edges) {
      const delta = target - e;
      if (Math.abs(delta) <= SNAP_PX) hits.push({ delta, at: target, center });
    }
  };
  for (const l of cand.lines) consider(l, false);
  for (const c of cand.centers) consider(c, true);
  if (!hits.length) return null;
  hits.sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta) || Number(b.center) - Number(a.center));
  return { delta: hits[0].delta, at: hits[0].at };
}

/** **单条边**去吸一次（拖**角**时只吸**主导**的那一条边，见 {@link snapCorner}）。
 *
 *  🔴 与 {@link snapResize} 共用同一个 {@link snapAxis} —— 两处各写一套的话，
 *  「拖边吸得住、拖角吸不住」这种一半对一半的错最难查（屏幕上只是「这次没吸上」）。
 *  `withCenters: false`：改尺寸/改角的场合**不吸中线**（框的中线自己在动，吸住自己手感很怪）。 */
export function snapEdge(line: number, axis: 'x' | 'y', ctx: ISnapCtx): { delta: number; at: number } | null {
  return snapAxis([line], candidates(ctx, axis, false));
}

/** 移动时吸附：**只改 x/y**。 */
export function snapMove(box: ISnapBox, ctx: ISnapCtx): ISnapMove {
  const gx = snapAxis([box.x, box.x + box.w / 2, box.x + box.w], candidates(ctx, 'x', true));
  const gy = snapAxis([box.y, box.y + box.h / 2, box.y + box.h], candidates(ctx, 'y', true));
  const guides: ISnapGuide[] = [];
  if (gx) guides.push({ v: true, at: gx.at });
  if (gy) guides.push({ v: false, at: gy.at });
  return { x: box.x + (gx?.delta ?? 0), y: box.y + (gy?.delta ?? 0), guides };
}

/** 改尺寸时吸附：**只吸正在拖的那条边**，对边纹丝不动 ——
 *  「拖右边结果左边也跑了」是这类交互最招人烦的一种。 */
export function snapResize(box: ISnapBox, handle: { x: -1 | 0 | 1; y: -1 | 0 | 1 }, ctx: ISnapCtx): ISnapResize {
  const guides: ISnapGuide[] = [];
  let { x, y, w, h } = box;
  const right = box.x + box.w;
  const bottom = box.y + box.h;

  if (handle.x !== 0) {
    const active = handle.x > 0 ? right : box.x;
    const hit = snapAxis([active], candidates(ctx, 'x', false));
    if (hit) {
      guides.push({ v: true, at: hit.at });
      const moved = active + hit.delta; // 这条边吸到哪
      if (handle.x > 0) w = moved - box.x;
      else {
        x = moved;
        w = right - moved;
      }
    }
  }
  if (handle.y !== 0) {
    const active = handle.y > 0 ? bottom : box.y;
    const hit = snapAxis([active], candidates(ctx, 'y', false));
    if (hit) {
      guides.push({ v: false, at: hit.at });
      const moved = active + hit.delta;
      if (handle.y > 0) h = moved - box.y;
      else {
        y = moved;
        h = bottom - moved;
      }
    }
  }
  // 最小 1px：反过来拖过头会得到负的宽高，那在浏览器里是「元素消失」而不是报错
  return { x, y, w: Math.max(1, w), h: Math.max(1, h), guides };
}

/* ─────────────────────────── 拖**角**：等比缩放 ─────────────────────────── */

/** 一件东西**最小**能到什么尺寸（拖角撞上去就**整体**停在那一档）。只有表格给得起：
 *  它两条轴各有各的地板（列 ≥ `minCol`、行 ≥ 它自己的**内容地板**）。 */
export interface ISnapFloors {
  w?: number;
  h?: number;
}

/** 拖角时**哪一轴说了算**：相对变化更明显的那一轴（用户口径 2026-10-11 第八十三轮
 *  「所有组件：拖动四个角是需要等比缩放」）。
 *
 *  ⚠️ 比的是**手拖出来的原框**与**这一场手势开始时**的基准（`base`）—— 不是拿上一帧比：
 *  逐帧累乘会漂，拖到一半松手再拖就与第一趟对不上了。
 *  两条轴的相对变化**恰好相等**时取 x：随便挑一个，但必须是确定的一个（否则同一拖动
 *  在两台机器上可能给出不同的结果）。 */
function dominantAxisOf(base: ISnapBox, box: ISnapBox): 'x' | 'y' {
  if (!(base.w > 0) || !(base.h > 0)) return 'x';
  return Math.abs(box.w / base.w - 1) >= Math.abs(box.h / base.h - 1) ? 'x' : 'y';
}

/** **按基准的宽高比**锁住外形 —— 拖角那一路的几何全在这儿（纯函数，逐条钉在单测里）。
 *
 *  进：`base` = 这一场手势**开始时**那一帧（比例基准，见 `snapCorner`）、`box` = 手拖出来的框、
 *  `handle` = 哪一颗角；出：锁好比例的新框（对边 / 对角一个像素不动）。
 *
 *  🔴 **对边不动**：整颗尺寸成对算完再定坐标 —— 拖右上角时右下角必须钉在原地，
 *  与 {@link snapResize}「拖右边结果左边也跑了」是同一条纪律。
 *  🔴 **不是角 ⇒ 原样返回**：写成「谁调都安全」的纯函数，哪天有人在四条边中点那一路
 *  无条件调它也不会被改（那一档的语义是「只改这一轴」，与等比互斥）。
 *  🔴 **反拖过界**（手拖到对边外面去了，算出来的比例是负的）：一路缩到「每一轴 ≥ 1px」
 *  那一档**就停住**，比例仍然保持 —— 绝不吐 `NaN`、也绝不塌成 0 或负宽高
 *  （负宽高在浏览器里是「元素消失」而不是报错）。
 *  ⚠️ 本仓改前的老写法是「宽塌成 1、高不动」⇒ **这一档是行为变化**，真机走查与文档都记了。
 *
 *  ⚠️ `dominantAxis` 由 {@link snapCorner} 显式传进来（它先拿这把尺子挑了要吸的那条边）；
 *  不传就自己算 —— 判据只有 `dominantAxisOf` 一处。 */
export function lockCornerBox(
  base: ISnapBox,
  box: ISnapBox,
  handle: { x: -1 | 0 | 1; y: -1 | 0 | 1 },
  floors?: ISnapFloors,
  dominantAxis?: 'x' | 'y',
): ISnapBox {
  // ① 不是角 ⇒ 原样（四条边中点那一档不归这儿管）
  if (handle.x === 0 || handle.y === 0) return box;
  // ② 基准退化成 0 ⇒ 比例无从谈起，退回老的自由缩放
  if (!(base.w > 0) || !(base.h > 0)) return box;
  const axis = dominantAxis ?? dominantAxisOf(base, box);
  const raw = axis === 'x' ? box.w / base.w : box.h / base.h;
  // ③ 夹下界（`raw` 是负的也走这一句：地板恒 > 0 ⇒ 一路夹到那一档为止）
  const s = Math.max(Number.isFinite(raw) ? raw : 1, (floors?.w ?? 1) / base.w, (floors?.h ?? 1) / base.h);
  // ④ **成对写尺寸**：先取整**主导那一轴**，另一轴由它推 —— 两轴各自取整的话，
  //    窄件（5×400 在 `s = 1.1` 上）能差出 9%，而屏幕上表现为「拖角时比例在抖」。
  let w: number;
  let h: number;
  if (axis === 'x') {
    w = Math.max(1, Math.round(base.w * s));
    h = Math.max(1, Math.round(base.h * (w / base.w)));
  } else {
    h = Math.max(1, Math.round(base.h * s));
    w = Math.max(1, Math.round(base.w * (h / base.h)));
  }
  return {
    x: handle.x < 0 ? base.x + base.w - w : base.x,
    y: handle.y < 0 ? base.y + base.h - h : base.y,
    w,
    h,
  };
}

/** 拖**角**的完整一趟：挑主导轴 ⇒ **只吸那一条边** ⇒ 按 `base` 的比例锁住外形。
 *
 *  🔴 **不把 `handle` 整个喂给 `snapResize`**：那是两条轴都吸，而 {@link lockCornerBox}
 *  紧接着会把非主导那一轴按比例改写 ⇒ **辅助线在说谎**（屏幕上画着一根线，尺寸却没停在
 *  那根线上）。所以这里只对主导那条边调 {@link snapEdge}，`guides` **最多一根**。
 *  ⚠️ 吸附结果落到地板以下时以地板为准（差 ≤ `SNAP_PX`）：宁可差几个像素，也不许破比例。 */
export function snapCorner(
  base: ISnapBox,
  box: ISnapBox,
  handle: { x: -1 | 0 | 1; y: -1 | 0 | 1 },
  ctx: ISnapCtx,
  floors?: ISnapFloors,
): ISnapResize {
  const guides: ISnapGuide[] = [];
  const corner = handle.x !== 0 && handle.y !== 0 && base.w > 0 && base.h > 0;
  // 🔴 **不是角（或比例无从谈起）⇒ 与从前一模一样**：两轴各吸各的。
  //    写成「谁调都安全」的**唯一**入口 —— 编辑器那一支因此只有一条路，
  //    哪天有人在四条边中点那一路也调它，行为不会变（这一档的语义是「只改这一轴」）。
  if (!corner) return snapResize(box, handle, ctx);
  const axis = dominantAxisOf(base, box);
  let b = box;
  const sign = axis === 'x' ? handle.x : handle.y;
  const line = axis === 'x' ? (sign > 0 ? box.x + box.w : box.x) : sign > 0 ? box.y + box.h : box.y;
  const hit = snapEdge(line, axis, ctx);
  if (hit) {
    guides.push({ v: axis === 'x', at: hit.at });
    // 这条边吸到哪儿 ⇒ 主导那一维跟着变多少（拖右边 +delta 就是宽 +delta；拖左边是 −delta）
    const dim = axis === 'x' ? box.w : box.h;
    const next = Math.max(1, dim + (sign > 0 ? hit.delta : -hit.delta));
    b = axis === 'x' ? { ...box, w: next } : { ...box, h: next };
  }
  // 主导轴一路带下去：`snapCorner` 与 `lockCornerBox` 认的必须是同一条，否则又回到「线在说谎」
  return { ...lockCornerBox(base, b, handle, floors, axis), guides };
}
