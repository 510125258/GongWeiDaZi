/** **旋转**：能转的那几件（见 `ROTATABLE_KINDS`）共用的一套几何。
 *
 *  用户口径 2026-10-13 第一百零八轮：「**删除表格旋转；让文字支持旋转**」（追问追加「图片也要支持旋转」）
 *  —— 这一套是第一百零七轮给表格写的，本轮**整节搬过来并按职责改名**（`tableAngleOf` → `{@link elAngleOf}`、
 *  `intoTableLocal` → `{@link intoRotLocal}` …）：那几十行从头到尾**与表格无关**，只是当年长在
 *  `i-canvas-table.ts` 里、名字带着 `table`。搬家之后「谁能转」只剩一处真相（`ROTATABLE_KINDS`）。
 *
 *  ## 一条总口径：**几何一格不改，只折「点」**
 *
 *  🔴 元素自己的 `x/y/w/h` 说的永远是**没转过**那一套框（排版、吸附、格内命中算的都是它）。
 *  转起来之后**唯一**多出来的事是：**外来的点**（指针、纸面上的落点）要先**折进件自己的坐标系**，
 *  算完再把结果**折回纸面**。所以下面只有三种东西：
 *   ① 折点（{@link intoRotLocal} / {@link outOfRotLocal}）；
 *   ② 锚点拖完之后**重新铆住对面那条边**（{@link rotAnchorShift}）；
 *   ③ 平铺覆盖层（选中框、尺子那些**不是件的子节点**的层）**跟着转**（{@link composeSpins} / {@link spinStyleOf}）。
 *  改了 `angle` 而**没折**那一处的症状是「拖右边的锚点、左边那条边跟着跑」「选中框与件错开一个角」
 *  —— 而屏幕上、控制台里**一个错都不报**。
 *
 *  ⚠️ **嵌套**（表格格子里的件）：每一层都要折一次，而且**从里往外**（子件的坐标先被子件自己的角转、
 *  再连它一起被外层的角转）。{@link intoRotLocal} 一次只折一层，层层折是调用方的事
 *  （编辑器那几处走 `chainOf` 一路折下去）。 */

// 只借个类型：读角那几个调用点手里拿的是整个 `ICanvasEl`（表格 / 公式那些**没有**这一位），
// 判断「能不能转」是调用方的事（`ROTATABLE_KINDS`），这里只管把有值的那一位读出来。
import type { ICanvasEl } from './i-canvas-model';

/** **读这一件的旋转角**（度，顺时针为正）—— 归一成 `[0, 360)`。
 *  `undefined` / `0` / 非数 / `NaN` 一律 ⇒ `0`（存量 `.ick` 没有这个键，走的就是这一档）。
 *  ⚠️ 模型里**不归一化**（面板给什么存什么）：那是为了让面板上那个数不自己变；
 *  算几何时一律过这里 —— 不然 `-90` 与 `270` 会在两处比出不同的结果（`transform` 只认度数，
 *  多转一圈看不出来；可「转没转过」这个判断会分家，那才是要命的）。 */
export function elAngleOf(el: { angle?: number } | ICanvasEl): number {
  const a = Number((el as { angle?: number }).angle);
  if (!Number.isFinite(a) || a === 0) return 0;
  return ((a % 360) + 360) % 360;
}

/** 绕 `(cx, cy)` 转 `deg` 度（**顺时针为正**，与 CSS 的 `rotate()` 一致）。
 *  `deg === 0` ⇒ 原样返回。传负角就是反着转（折进件坐标系走的就是负角）。 */
export function rotAbout(cx: number, cy: number, deg: number, px: number, py: number): { x: number; y: number } {
  if (!deg) return { x: px, y: py };
  const t = (deg * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const dx = px - cx;
  const dy = py - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

/** 一件**在纸面上的框**（绝对原点 ＋ 宽高 ＋ 旋转角）—— 折坐标只要这几个数。
 *  ⚠️ 格子里的件「自己的 `x/y`」与「绝对原点」**不是一回事**（`x/y` 是相对那一格的），
 *  所以这里收的是**绝对**那一份，别把 `el.x/el.y` 直接塞进来。 */
export interface ICanvasRotFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  angle?: number;
}

/** 这一件的**中心**（纸面坐标）—— 旋转一律绕它（`transform-origin` 缺省 `50% 50%`）。 */
export function rotCenterOf(f: ICanvasRotFrame): { x: number; y: number } {
  return { x: f.x + f.w / 2, y: f.y + f.h / 2 };
}

/** **纸面上的点 ⇒ 这一件「没转过」时该在的位置**（仍在纸面坐标系里）。
 *  要件内局部坐标（相对左上角）再减 {@link ICanvasRotFrame} 的原点。
 *  ⚠️ 返回的**不是**局部坐标是有意的：拖动、锚点、落点那几处都要在**同一个**纸面坐标系里
 *  加减（再折回去），中途换成局部坐标就会有人忘了加回来 —— 症状是「转过之后拖动飞出去」。 */
export function intoRotLocal(f: ICanvasRotFrame, px: number, py: number): { x: number; y: number } {
  const a = elAngleOf(f);
  if (!a) return { x: px, y: py };
  const c = rotCenterOf(f);
  return rotAbout(c.x, c.y, -a, px, py);
}

/** **反过来**（没转过那一套坐标 ⇒ 纸面）—— 画锚点、算覆盖层位置用。 */
export function outOfRotLocal(f: ICanvasRotFrame, lx: number, ly: number): { x: number; y: number } {
  const a = elAngleOf(f);
  if (!a) return { x: lx, y: ly };
  const c = rotCenterOf(f);
  return rotAbout(c.x, c.y, a, lx, ly);
}

/** **把一个位移向量折进 / 折出「转过 `deg` 的那一层」**（第一百一十轮）。
 *
 *  🔴 与 {@link intoRotLocal} 是**同一件事的两半**，区别只有一个：那个折的是**点**（要圆心），
 *  这个折的是**向量** —— 位移往哪儿挪一圈都还是那个方向，所以**只认角度、不认圆心**。
 *  `sign`：`-1` 折进去（纸面 ⇒ 那一层的坐标系）、`+1` 送出来（反过来）。
 *
 *  ⚠️ **为什么非折不可**（真机读数）：格子里那一件住在**转过 90° 的表的内壳**里，它身上那颗
 *  `translate`（`.ice-ghost`）是在**表自己的坐标系**里量的。指针在屏幕上往右走 40px，
 *  直接把纸面位移写进去 ⇒ 件在屏幕上**往下**跑 40px（实测 `Δ=(+4.5, +40.0)`；同一套夹具里
 *  那张没转过的表，对照件是 `Δ=(+40.0, −4.5)` —— 跟着手）。折一次就对了。
 *  ⚠️ 症状**只在「外面套着一层转过的表」时才显形** —— 表自己那一件怎么看都对，
 *  屏幕上、控制台里**一个错都不报**。
 *  ⚠️ `deg === 0`（绝大多数件、以及所有顶层件）⇒ **原样返回**，一个字节都不多绕。 */
export function foldVec(deg: number, sign: 1 | -1, x: number, y: number): { x: number; y: number } {
  return deg ? rotAbout(0, 0, sign * deg, x, y) : { x, y };
}

/** **转过之后那一件的外接框（AABB，轴对齐）** —— 形状不变、心也不变，只是把斜着的四条边
 *  框住。
 *  🔴 用处只有一处：**移动时的吸附**。纸面上那一堆候选线（别的件、版心、栏）全是按**没转过**
 *  的框算出来的，拿一件斜着的去贴它们，屏幕上必然「差半个身位就粘住了」（离得越远差得越多）。
 *  喂外接框进去，贴的是**眼睛看到的那条边**。
 *  ⚠️ 拿到的位移要**原样加到真框的 `x/y`** 上（外接框与真框同心，位移是同一个）。
 *  `angle` 为 0 ⇒ 原样返回**同一个对象**（调用方可以 `===` 判「没转过」）。 */
export function rotAabbOf(
  b: { x: number; y: number; w: number; h: number },
  angle: number | undefined,
): { x: number; y: number; w: number; h: number } {
  const a = elAngleOf({ angle });
  if (!a) return b;
  const t = (a * Math.PI) / 180;
  const cos = Math.abs(Math.cos(t));
  const sin = Math.abs(Math.sin(t));
  const w = b.w * cos + b.h * sin;
  const h = b.w * sin + b.h * cos;
  return { x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - h / 2, w, h };
}

/** 拖 8 颗锚点时**对面那条边（那一点）**在框上的位置 —— 用户没在拖的那一侧，
 *  「转过之后拖动」必须让它**在纸面上一动不动**。 */
function rotAnchorLocal(b: { x: number; y: number; w: number; h: number }, handle: { x: number; y: number }) {
  return {
    x: handle.x < 0 ? b.x + b.w : handle.x > 0 ? b.x : b.x + b.w / 2,
    y: handle.y < 0 ? b.y + b.h : handle.y > 0 ? b.y : b.y + b.h / 2,
  };
}

/** **转过之后，新框要平移多少才能让对面那条边不动**（纸面坐标下的位移）。
 *
 *  🔴 为什么非要这一趟：转过之后的框是**绕新中心**转的，而拖出来的新框是按**局部轴**长的
 *  —— 直接写回去，那条没被拖的边会**在纸面上滑走**（转 90° 时最明显：拖右边，上边跑掉）。
 *  算式就一句话：那条边（准确说是**那一侧的锚点**）在新框里的纸面位置，减去它在旧框里的纸面
 *  位置，差多少补多少。
 *  ⚠️ 锚点取**对面那条边的中点**（角上是那个角）：左右中点的锚点横向在对面边上、纵向在正中
 *  —— 于是「拖右边」只铆住左边那一条线，上下两头由中心自己带着走（那是旋转的正常样子）。 */
export function rotAnchorShift(
  angle: number | undefined,
  base: { x: number; y: number; w: number; h: number },
  next: { x: number; y: number; w: number; h: number },
  handle: { x: number; y: number },
): { x: number; y: number } {
  const a = elAngleOf({ angle });
  if (!a) return { x: 0, y: 0 };
  const a0 = rotAnchorLocal(base, handle);
  const a1 = rotAnchorLocal(next, handle);
  const cb = { x: base.x + base.w / 2, y: base.y + base.h / 2 };
  const cn = { x: next.x + next.w / 2, y: next.y + next.h / 2 };
  const p0 = rotAbout(cb.x, cb.y, a, a0.x, a0.y);
  const p1 = rotAbout(cn.x, cn.y, a, a1.x, a1.y);
  return { x: Math.round(p0.x - p1.x), y: Math.round(p0.y - p1.y) };
}

/** 一串「各自绕自己的中心转」叠起来的变换（**从外到内**，见 {@link composeSpins}）。 */
export interface ICanvasSpinLink {
  cx: number;
  cy: number;
  deg: number;
}

/** **一串绕着各自中心的旋转，合起来仍然是一个「绕某一点转某个角」**（二维旋转的复合还是旋转
 *  ＋平移，而旋转＋平移一定能写成「绕某个定点转」）。
 *  · 平铺覆盖层（选中框那八颗锚点、格线尺子）就靠它跟着件一起转：它们画在**平铺的层**里、
 *    不是件的子节点，继承不到件那个 `transform`，只能自己再转一次。
 *  · 返回的 `{deg, ox, oy}` 直接翻译成 CSS：`rotate(deg)` ＋ `transform-origin: (ox,oy)`
 *    （原点要减掉那一件自己的左上角，见 {@link spinStyleOf}）。
 *  · 一个链接都没有（都是 0 度）⇒ `null`（调用方照旧不写 `transform`）。
 *
 *  🔴 **`links` 的次序是「从外到内」**（与 `chainOf` 一个方向）；折点的时候**倒着走**
 *  （先里后外）—— 因为子件的坐标是先被**内层**的角转、再连它一起被**外层**的角转（CSS 的父子
 *  嵌套就是这个次序）。⛔ 传反了只有「两层都转过」时才看得出来（单层转的怎么传都对），
 *  所以这是这一支最容易漏测的一处：症状是那两个覆盖层与件**错开一个角**，而两块都不报错。 */
export function composeSpins(links: readonly ICanvasSpinLink[]): { deg: number; ox: number; oy: number } | null {
  const deg = links.reduce((a, l) => a + elAngleOf({ angle: l.deg }), 0) % 360;
  if (deg === 0) return null;
  // ⚠️ **只转一层**（压倒多数的情形：一件、外面没套别的）走个直路：定点就是它自己的中心。
  //    公式那一趟会算出 `29.999999999999993` 这种数（矩阵求逆的浮点尾巴），写进
  //    `transform-origin` 里虽然不影响画面，但那一串数字会跟着 DOM 走查、快照、肉眼比对，
  //    到处多一层噪声。数学上两者是同一个数（见下面那条 `(I − R)·O = M(0,0)`）。
  if (links.length === 1) return { deg, ox: links[0]!.cx, oy: links[0]!.cy };
  // 复合映射 `M` 试出来：`M(0,0)` 就是它的平移项，而 `M(p) = R(p - O) + O`
  // ⇒ `(I − R)·O = M(0,0)`，`I − R` 在 `deg ≠ 0` 时恒可逆（行列式 `2 − 2cos ≠ 0`）。
  let p = { x: 0, y: 0 };
  for (let i = links.length - 1; i >= 0; i -= 1) {
    const l = links[i];
    p = rotAbout(l.cx, l.cy, elAngleOf({ angle: l.deg }), p.x, p.y);
  }
  const t = (deg * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  // (I − R) = [[1−cos, sin], [−sin, 1−cos]]
  const a11 = 1 - cos;
  const a12 = sin;
  const a21 = -sin;
  const a22 = 1 - cos;
  const det = a11 * a22 - a12 * a21;
  const ox = (a22 * p.x - a12 * p.y) / det;
  const oy = (-a21 * p.x + a11 * p.y) / det;
  return { deg, ox, oy };
}

/** **平铺层里的一件跟着转过去**要写的两个 CSS 值。
 *  `rect` 是它**没转过**时该在的框（纸面坐标 —— 与今天画的逐位相同）；`spin` 来自
 *  {@link composeSpins}。`transform-origin` 写的是**定点相对这一件左上角**的偏移
 *  （写在件自己身上时百分比是按**件**的尺寸算的，`50% 50%` 只有「件与件同心」那一档才对）。 */
export function spinStyleOf(
  rect: { x: number; y: number },
  spin: { deg: number; ox: number; oy: number },
): { transform: string; transformOrigin: string } {
  return { transform: `rotate(${spin.deg}deg)`, transformOrigin: `${spin.ox - rect.x}px ${spin.oy - rect.y}px` };
}
