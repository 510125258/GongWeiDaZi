/** iCook 画布上的**形状**（`kind: 'shape'`）—— 目录、几何、以及**画布与 Word 共用的一份数字**。
 *
 *  用户口径 2026-10-13 第一百二十八轮：「添加形状类别的组件：像 word 那样的基础形状，
 *  右侧要配置不同参数样式」。三处追问都钉死了：
 *  · 入口 **一组磁贴、一种形状一格**（点一下追加到末尾，与其余组件同一套手感）；
 *  · 清单 **五小类 24 种**（线条 4 / 基本 10 / 箭头 5 / 标注 2 / 流程 3）；
 *  · 右栏 **四组参数**（填充与描边 · 形状专属那一格 · 框内文字 · 旋转与不透明度）。
 *
 *  ## 为什么这一份是「一份数字，三处用」
 *
 *  同一个形状要在三个地方长得一样：**画布**（`i-canvas-html.ts`，而 HTML/PDF/PNG 共用它）、
 *  **元素库的磁贴图标**（`ICanvasElIcon.tsx`）与 **Word 出口**（`canvas_docx.py`）。前两处
 *  用的就是本文件 `shapeSvgBody` 吐出来的那段 SVG；第三处**不可能**共用渲染代码（那是 Python 拼
 *  OOXML），所以共用的是**参数**：{@link shapeAdjOf} 算出来的那几个调节值，一边拿去算路径、
 *  一边拿去写 `a:avLst`。两边各画各的、数字同源 —— 圆角多大、尾巴朝哪、星形几个角，改一处两边一起变。
 *
 *  ## 变体名与 DrawingML 预置几何
 *
 *  {@link ICanvasShapeDef.preset} 就是 Word 那边的 `a:prstGeom@prst`。绝大多数变体名**照抄**
 *  预置名，只有三处例外（都在表里写了理由）：`round`→`roundRect`、`star`→`star<角数>`（角数可调）、
 *  `line*`→`line`。
 *
 *  ⚠️ 几条**已知的近似**（画布是**预览**，Word 那边画的是它自己的预置几何）：
 *  · 星形的内半径按**正多角星**那个比值 0.382 算，Word 的 `star6`/`star8` 内半径略不同
 *    （`star5` 是正五角星，两边一致）；
 *  · 标注尾巴的**根部宽度**画布取了短边的 18%，Word 那个 `wedge*Callout` 由调节值反推 ——
 *    **指向与位置一致，根部宽窄可能差几个像素**；
 *  · 线条族那三条直的**画法是我们自己的**（框的中线），而 Word 的 `line` 预置画的是**框的对角线**
 *    —— 所以出口时要把框压平（{@link shapePlanBoxOf}）才能两边对上，见那段说明。
 */

import type { ICanvasShapeLineStyle, ICanvasShapeTail, ICanvasShapeVariant } from './i-canvas-model';

/** 五小类（顺序即元素库里的组顺序）。 */
export type ICanvasShapeGroup = 'line' | 'basic' | 'arrow' | 'callout' | 'flow';

/** 一档形状的**目录条目**。 */
export interface ICanvasShapeDef {
  variant: ICanvasShapeVariant;
  group: ICanvasShapeGroup;
  /** DrawingML 预置几何名；`star` 是占位（真名按角数拼，见 {@link shapePresetOf}）。 */
  preset: string;
  /** 插进画布时的缺省尺寸 px。 */
  size: { w: number; h: number };
  /** 中文名。**只给两处兜底**：磁贴 `defaultValue` 与 Excel 内容清单（面板上的名字走
   *  `icanvas.shape.<variant>`）—— 所以它不是第二份真相，是这两处的兜底。 */
  cn: string;
  /** **只画线**：不摆框内文字、填充没意义（线条族）。 */
  strokeOnly?: boolean;
  /** 有「圆角半径」可调。 */
  radius?: boolean;
  /** 有「角数」可调。 */
  points?: boolean;
  /** 有「尾巴指向」可调。 */
  callout?: boolean;
  /** 有「箭头两端」可调。 */
  arrow?: boolean;
}

/** 目录。**顺序即磁贴顺序**（组内）。 */
export const SHAPE_DEFS: readonly ICanvasShapeDef[] = [
  // ── 线条 ───────────────────────────────────────────────────────────────
  // 🔴 **直的那三条画在框的「水平中线」上，不是框的对角线**（用户口径 2026-10-13：
  //    「直线，箭头，双向箭头 都是斜着的」）。这一族当初照 DrawingML 的 `line` 预置画**对角线**
  //    （那个预置就是从 (0,0) 到 (w,h)），缺省框 240×20 ⇒ 插出来自带 **4.8° 的斜**，
  //    磁贴图标也是斜的。改成中线之后：磁贴与画布上都是**横的**（两处共用
  //    {@link shapeSvgBody}，改一处两边一起变），出口那边把框**压平**保住同一个「横」
  //    （见 {@link shapePlanBoxOf}）—— 要斜的**转一下**（右栏「旋转」，整件绕自身中心转）。
  //    框高仍有意义：它是**抓手那一圈**（选中、拖、八颗锚点），不再是「斜多少」。
  { variant: 'line', group: 'line', preset: 'line', size: { w: 240, h: 20 }, cn: '直线', strokeOnly: true, arrow: true },
  { variant: 'lineArrow', group: 'line', preset: 'line', size: { w: 240, h: 20 }, cn: '箭头', strokeOnly: true, arrow: true },
  { variant: 'lineDouble', group: 'line', preset: 'line', size: { w: 240, h: 20 }, cn: '双向箭头', strokeOnly: true, arrow: true },
  { variant: 'elbow', group: 'line', preset: 'bentConnector3', size: { w: 200, h: 140 }, cn: '肘形连接符', strokeOnly: true, arrow: true },
  // ── 基本形状 ───────────────────────────────────────────────────────────
  { variant: 'rect', group: 'basic', preset: 'rect', size: { w: 240, h: 120 }, cn: '矩形' },
  // `round` 用 `roundRect`：变体名短、面板上那格叫「圆角半径」比「调节值」好懂
  { variant: 'round', group: 'basic', preset: 'roundRect', size: { w: 240, h: 120 }, cn: '圆角矩形', radius: true },
  { variant: 'ellipse', group: 'basic', preset: 'ellipse', size: { w: 240, h: 120 }, cn: '椭圆' },
  { variant: 'triangle', group: 'basic', preset: 'triangle', size: { w: 200, h: 140 }, cn: '三角形' },
  { variant: 'rtTriangle', group: 'basic', preset: 'rtTriangle', size: { w: 200, h: 140 }, cn: '直角三角形' },
  { variant: 'diamond', group: 'basic', preset: 'diamond', size: { w: 200, h: 140 }, cn: '菱形' },
  { variant: 'parallelogram', group: 'basic', preset: 'parallelogram', size: { w: 240, h: 120 }, cn: '平行四边形' },
  { variant: 'trapezoid', group: 'basic', preset: 'trapezoid', size: { w: 240, h: 120 }, cn: '梯形' },
  { variant: 'hexagon', group: 'basic', preset: 'hexagon', size: { w: 240, h: 120 }, cn: '六边形' },
  // `star` 一格、角数在右栏调（4/5/6/8 ⇒ star4…star8）—— 与「星形角数」那一格对应
  { variant: 'star', group: 'basic', preset: 'star', size: { w: 160, h: 160 }, cn: '星形', points: true },
  // ── 箭头（块箭头） ─────────────────────────────────────────────────────
  { variant: 'rightArrow', group: 'arrow', preset: 'rightArrow', size: { w: 240, h: 120 }, cn: '右箭头' },
  { variant: 'leftArrow', group: 'arrow', preset: 'leftArrow', size: { w: 240, h: 120 }, cn: '左箭头' },
  { variant: 'upArrow', group: 'arrow', preset: 'upArrow', size: { w: 120, h: 200 }, cn: '上箭头' },
  { variant: 'downArrow', group: 'arrow', preset: 'downArrow', size: { w: 120, h: 200 }, cn: '下箭头' },
  { variant: 'leftRightArrow', group: 'arrow', preset: 'leftRightArrow', size: { w: 280, h: 120 }, cn: '左右箭头' },
  // ── 标注 ───────────────────────────────────────────────────────────────
  { variant: 'wedgeRectCallout', group: 'callout', preset: 'wedgeRectCallout', size: { w: 280, h: 130 }, cn: '矩形标注', callout: true },
  { variant: 'wedgeEllipseCallout', group: 'callout', preset: 'wedgeEllipseCallout', size: { w: 280, h: 130 }, cn: '椭圆标注', callout: true },
  // ── 流程 ───────────────────────────────────────────────────────────────
  { variant: 'flowChartProcess', group: 'flow', preset: 'flowChartProcess', size: { w: 240, h: 110 }, cn: '流程·过程' },
  { variant: 'flowChartDecision', group: 'flow', preset: 'flowChartDecision', size: { w: 220, h: 140 }, cn: '流程·判定' },
  // 🔴 **例外四（2026-10-13 真机逮到的）**：Word 里「流程·数据」那一件的预置名叫
  //    `flowChartInputOutput`，**根本没有 `flowChartData` 这个预置名**。写错的后果不是
  //    「画成方框」而是**整份文档打不开**：`a:prstGeom@prst` 是**枚举类型**，一个不在
  //    `ST_ShapeType` 里的值让 Word 判定整份 XML 不合法（WPS 宽一些，会悄悄退回矩形
  //    —— 所以这条只有拿真 Word 开一次才看得见，见 `i-canvas-shape.spec.ts` 里那张
  //    预置名名单）。变体名照旧叫 `flowChartData`（磁贴上写的是「流程·数据」）。
  { variant: 'flowChartData', group: 'flow', preset: 'flowChartInputOutput', size: { w: 240, h: 120 }, cn: '流程·数据' },
];

/** 五小类的顺序（元素库里那个组标题、右栏那个下拉的分组，都按它）。 */
export const SHAPE_GROUPS: readonly ICanvasShapeGroup[] = ['line', 'basic', 'arrow', 'callout', 'flow'];

/** 五小类的**中文兜底**（真名走 `icanvas.shape.group.*`）。两处读它：元素库那个组标题与右栏
 *  变体下拉的分组标题 —— **同一句话在两处印成不一样的字，读起来就像两件不同的东西**。
 *  ⚠️ 写成 `Record<ICanvasShapeGroup, …>`：加一小类而这里没表态，编译期当场报缺键。 */
export const SHAPE_GROUP_CN: Record<ICanvasShapeGroup, string> = {
  line: '线条',
  basic: '基本形状',
  arrow: '箭头',
  callout: '标注',
  flow: '流程',
};

const BY_VARIANT: Record<string, ICanvasShapeDef> = Object.fromEntries(SHAPE_DEFS.map((d) => [d.variant, d]));

/** 取一档目录（**认不出来的变体按矩形** —— 老文件里万一有个别的写法，画成框总比什么都不画强）。 */
export function shapeDefOf(variant: ICanvasShapeVariant | string | undefined): ICanvasShapeDef {
  return BY_VARIANT[variant ?? ''] ?? BY_VARIANT.rect;
}

/** 这一小类里有哪几档（磁贴分组用）。 */
export function shapeDefsIn(group: ICanvasShapeGroup): ICanvasShapeDef[] {
  return SHAPE_DEFS.filter((d) => d.group === group);
}

/** 拼 DrawingML 那边那句 `a:prstGeom@prst`（唯一一处「变体名 → 预置名」，见文件头）。 */
export function shapePresetOf(el: { variant: ICanvasShapeVariant; points?: number }): string {
  const def = shapeDefOf(el.variant);
  return def.preset === 'star' ? `star${starPointsOf(el)}` : def.preset;
}

/** 星形角数（4/5/6/8，别的写法一律 5）。 */
export function starPointsOf(el: { points?: number }): 4 | 5 | 6 | 8 {
  const n = Math.round(Number(el.points ?? 5));
  return n === 4 || n === 6 || n === 8 ? n : 5;
}

/** 线型（**唯一一处回读老写法 `dashed`**）。 */
export function shapeLineStyleOf(el: { lineStyle?: ICanvasShapeLineStyle; dashed?: boolean }): ICanvasShapeLineStyle {
  return el.lineStyle ?? (el.dashed ? 'dash' : 'solid');
}

/** 尾巴指向（缺省 `bl` = Word 自带那个朝向）。 */
export function shapeTailOf(el: { tail?: ICanvasShapeTail }): ICanvasShapeTail {
  return el.tail ?? 'bl';
}

/** 尾巴长短（以**半个框**为一档的百分比，缺省 150）。 */
export function shapeTailLenOf(el: { tailLen?: number }): number {
  const v = Number(el.tailLen);
  return Number.isFinite(v) && v > 0 ? Math.min(300, v) : 150;
}

/** 箭头大小（百分比，缺省 100）。 */
export function shapeArrowSizeOf(el: { arrowSize?: number }): number {
  const v = Number(el.arrowSize);
  return Number.isFinite(v) && v > 0 ? Math.min(300, v) : 100;
}

/** 圆角半径（占**短边**的百分比 0–50，缺省 17 ≈ Word 的 `adj=16667`）。 */
export function shapeRadiusOf(el: { radius?: number }): number {
  const v = Number(el.radius);
  return Number.isFinite(v) ? Math.max(0, Math.min(50, v)) : 17;
}

/** 八个方位 → 单位向量（`adj1`/`adj2` 与画布那一侧**共用**这一张表）。 */
const TAIL_VEC: Record<ICanvasShapeTail, readonly [number, number]> = {
  tl: [-1, -1],
  t: [0, -1],
  tr: [1, -1],
  l: [-1, 0],
  r: [1, 0],
  bl: [-1, 1],
  b: [0, 1],
  br: [1, 1],
};

/** 尾巴尖在 `adj1`/`adj2` 那个空间里的位置（0–100000，50000 = 框心；出了 0–100000 就是伸出框外）。 */
export function shapeTailAdjOf(el: { tail?: ICanvasShapeTail; tailLen?: number }): { adj1: number; adj2: number } {
  const [dx, dy] = TAIL_VEC[shapeTailOf(el)];
  const f = shapeTailLenOf(el) / 100;
  return { adj1: Math.round(50000 + dx * f * 50000), adj2: Math.round(50000 + dy * f * 50000) };
}

/** 这一件的 **`a:avLst` 调节值** —— 画布那半（{@link shapeSvgBody}）与 Word 那半
 *  （`canvas_docx.py` 的 `_shape_av_lst`）**都读它**，所以两边必然同源。 */
export function shapeAdjOf(el: {
  variant: ICanvasShapeVariant;
  radius?: number;
  points?: number;
  tail?: ICanvasShapeTail;
  tailLen?: number;
}): Record<string, number> {
  const def = shapeDefOf(el.variant);
  if (def.radius) return { adj: Math.round(shapeRadiusOf(el) * 1000) };
  if (def.callout) {
    const { adj1, adj2 } = shapeTailAdjOf(el);
    return { adj1, adj2 };
  }
  return {};
}

/** 这一档要不要画箭头端（只有线条族有）。 */
export function shapeArrowsOf(el: { variant: ICanvasShapeVariant; head?: boolean; tailEnd?: boolean }): { head: boolean; tailEnd: boolean } {
  const def = shapeDefOf(el.variant);
  if (!def.arrow) return { head: false, tailEnd: false };
  // 缺省：`lineArrow` 只末端、`lineDouble` 两端、其余不带（与磁贴插出来那一下一致）
  const tailDef = el.variant === 'lineArrow' || el.variant === 'lineDouble';
  const headDef = el.variant === 'lineDouble';
  return { head: el.head ?? headDef, tailEnd: el.tailEnd ?? tailDef };
}

/* ------------------------------- 几何 ------------------------------- */

/** 「直的那三条」（`line` / `lineArrow` / `lineDouble`）—— 画在中线上、出口要压平的那一族。
 *  ⚠️ `elbow` **不在内**：它自己就是折的，框高是它的**形状**，压平了折线就没了。 */
export function isFlatLine(el: { variant: ICanvasShapeVariant }): boolean {
  return el.variant === 'line' || el.variant === 'lineArrow' || el.variant === 'lineDouble';
}

/** **出口那一趟给 Word 的框**（计划的 `x`/`y`/`w`/`h`，px 整数）。
 *
 *  只有「直的那三条」与画布上的框不同。画布上它们画在**框的水平中线**上（见 {@link SHAPE_DEFS}
 *  线条那一段），而 Word 的 `a:prstGeom prst="line"` 的几何**就是框的对角线**（从 (0,0) 到
 *  (w,h)，DrawingML 定死的一句话）—— 把 240×20 那个**抓手框**原样发过去，Word 就画出一条
 *  **斜 4.8°** 的线，与屏幕上那条横线对不上。所以出口时把框压成 **2 px 高的一条**、
 *  仍旧落在框的中线上：Word 画的还是同一条横线、同一个位置、同一个长度
 *  （2 px 的对角线斜 0.48°，看不出来），旋转也仍绕**同一个中心**
 *  —— 2 px 的框中心还是 `y + h/2`，与画布那句 `transform:rotate` 绕的点逐值相同。
 *  ⚠️ **不压成 0/1 px**：Python 那边 `_px_to_emu(max(1.0, h))` 本来就夹到 1，而 1 px 的框
 *  中心落在 `.5` 上，纸面上要挪半像素；2 px 配偶数框高是**整点对整点**。
 *  ⚠️ 其余 21 档原样吐回（**一个数都不改**）⇒ 它们的计划逐字节不变。 */
export function shapePlanBoxOf(el: { variant: ICanvasShapeVariant; x: number; y: number; w: number; h: number }): { x: number; y: number; w: number; h: number } {
  if (!isFlatLine(el)) return { x: Math.round(el.x), y: Math.round(el.y), w: Math.round(el.w), h: Math.round(el.h) };
  return { x: Math.round(el.x), y: Math.round(el.y + el.h / 2 - 1), w: Math.round(el.w), h: 2 };
}

const R2 = (v: number): number => Math.round(v * 100) / 100;

/** 一段 SVG 里那个**形状的身子** —— 出去的是 `<path>`/`<polygon>` 这些孩子（外层 `<svg>` 由调用方给）。
 *
 *  🔴 **画布与磁贴图标用的是同一个函数**（图标把颜色换成 `currentColor`、线宽减到 1.6）——
 *  所以「元素库里长什么样」与「画布上长什么样」永远是一件事，不会各画各的。
 *  @param g 形状本身（变体 + 框 + 可调的那几位）
 *  @param ink 墨（颜色/线宽/线型/箭头/不透明度…） */
export interface ICanvasShapeGeom {
  variant: ICanvasShapeVariant;
  w: number;
  h: number;
  radius?: number;
  points?: number;
  tail?: ICanvasShapeTail;
  tailLen?: number;
}

export interface ICanvasShapeInk {
  /** 描边色 */
  color: string;
  /** 填充色；`'none'` / 空串 = 无填充 */
  fill: string;
  weight: number;
  lineStyle: ICanvasShapeLineStyle;
  head?: boolean;
  tailEnd?: boolean;
  /** 箭头长度，**viewBox 单位**（绝对值，不是百分比）。缺省按线宽推（`weight × 4 + 8`）。
   *  ⚠️ 之所以是绝对值：磁贴图标把整段几何缩到 22 px 见方，按百分比算出来的箭头会跟着缩没。 */
  arrowLen?: number;
  /** 0~1；只在**图形那一层**上（框里的字不掉） */
  opacity?: number;
  /** 磁贴图标用：填充跟着 `currentColor` 走、半透明 */
  fillOpacity?: number;
  /** 双线中间那条缝的颜色（缺省跟填充，没填充就白 —— 纸是白的） */
  gapColor?: string;
}

/** 描边那一串属性（实线/虚线/点线各一份 dasharray）。 */
function strokeAttrs(ink: ICanvasShapeInk, width: number): string {
  const w = R2(width);
  const s = ink.lineStyle;
  const dash = s === 'dash' ? ` stroke-dasharray="${R2(width * 4 + 4)} ${R2(width * 3 + 3)}"` : s === 'dot' ? ` stroke-dasharray="${R2(Math.max(0.6, width))} ${R2(width * 2 + 2)}"` : '';
  return `fill="none" stroke="${ink.color}" stroke-width="${w}"${dash} stroke-linejoin="round"`;
}

/** 轮廓路径（一切形状都落成一条 `<path d>`；`rect`/`roundRect`/`ellipse` 也写成路径，
 *  少一种标签少一处分支）。 */
function outlineD(g: ICanvasShapeGeom): string {
  const { w, h } = g;
  const ss = Math.min(w, h);
  const adj = shapeAdjOf(g);
  switch (g.variant) {
    case 'round': {
      const r = Math.min(ss / 2, (ss * (adj.adj ?? 17000)) / 100000);
      return `M${R2(r)} 0H${R2(w - r)}A${R2(r)} ${R2(r)} 0 0 1 ${R2(w)} ${R2(r)}V${R2(h - r)}A${R2(r)} ${R2(r)} 0 0 1 ${R2(w - r)} ${R2(h)}H${R2(r)}A${R2(r)} ${R2(r)} 0 0 1 0 ${R2(h - r)}V${R2(r)}A${R2(r)} ${R2(r)} 0 0 1 ${R2(r)} 0Z`;
    }
    case 'ellipse':
      return `M0 ${R2(h / 2)}A${R2(w / 2)} ${R2(h / 2)} 0 1 0 ${R2(w)} ${R2(h / 2)}A${R2(w / 2)} ${R2(h / 2)} 0 1 0 0 ${R2(h / 2)}Z`;
    case 'triangle':
      return `M${R2(w / 2)} 0L${R2(w)} ${R2(h)}L0 ${R2(h)}Z`;
    case 'rtTriangle':
      return `M0 0L0 ${R2(h)}L${R2(w)} ${R2(h)}Z`;
    case 'diamond':
      return `M${R2(w / 2)} 0L${R2(w)} ${R2(h / 2)}L${R2(w / 2)} ${R2(h)}L0 ${R2(h / 2)}Z`;
    case 'parallelogram': {
      const x1 = R2((ss * 25000) / 100000);
      return `M${x1} 0H${R2(w)}L${R2(w - x1)} ${R2(h)}H0Z`;
    }
    case 'trapezoid': {
      const x1 = R2((ss * 25000) / 100000);
      return `M${x1} 0H${R2(w - x1)}L${R2(w)} ${R2(h)}H0Z`;
    }
    case 'hexagon': {
      const x1 = R2((ss * 25000) / 100000);
      return `M${x1} 0H${R2(w - x1)}L${R2(w)} ${R2(h / 2)}L${R2(w - x1)} ${R2(h)}H${x1}L0 ${R2(h / 2)}Z`;
    }
    case 'star':
      return starD(w, h, starPointsOf(g));
    case 'rightArrow': {
      const head = R2((ss * 50000) / 100000);
      const half = R2((ss * 50000) / 200000);
      const x1 = R2(w - head);
      return `M0 ${R2(h / 2 - half)}H${x1}V0L${R2(w)} ${R2(h / 2)}L${x1} ${R2(h)}V${R2(h / 2 + half)}H0Z`;
    }
    case 'leftArrow': {
      const head = R2((ss * 50000) / 100000);
      const half = R2((ss * 50000) / 200000);
      const x2 = R2(head);
      return `M${R2(w)} ${R2(h / 2 - half)}H${x2}V0L0 ${R2(h / 2)}L${x2} ${R2(h)}V${R2(h / 2 + half)}H${R2(w)}Z`;
    }
    case 'upArrow': {
      const headH = R2((ss * 50000) / 100000);
      const half = R2((ss * 50000) / 200000);
      const x1 = R2(w / 2 - half);
      const x2 = R2(w / 2 + half);
      return `M0 ${headH}L${R2(w / 2)} 0L${R2(w)} ${headH}H${x2}V${R2(h)}H${x1}V${headH}Z`;
    }
    case 'downArrow': {
      const headH = R2((ss * 50000) / 100000);
      const half = R2((ss * 50000) / 200000);
      const y = R2(h - headH);
      const x1 = R2(w / 2 - half);
      const x2 = R2(w / 2 + half);
      return `M0 ${y}H${x1}V0H${x2}V${y}H${R2(w)}L${R2(w / 2)} ${R2(h)}Z`;
    }
    case 'leftRightArrow': {
      const head = R2((ss * 50000) / 100000);
      const half = R2((ss * 50000) / 200000);
      const x1 = R2(head);
      const x2 = R2(w - head);
      return `M0 ${R2(h / 2)}L${x1} 0V${R2(h / 2 - half)}H${x2}V0L${R2(w)} ${R2(h / 2)}L${x2} ${R2(h)}V${R2(h / 2 + half)}H${x1}V${R2(h)}Z`;
    }
    case 'wedgeRectCallout':
      return wedgeRectD(g, adj.adj1 ?? 29167, adj.adj2 ?? 112500);
    case 'wedgeEllipseCallout':
      return wedgeEllipseD(g, adj.adj1 ?? 29167, adj.adj2 ?? 112500);
    case 'flowChartDecision':
      return `M${R2(w / 2)} 0L${R2(w)} ${R2(h / 2)}L${R2(w / 2)} ${R2(h)}L0 ${R2(h / 2)}Z`;
    case 'flowChartData': {
      const x1 = R2((ss * 25000) / 100000);
      return `M${x1} 0H${R2(w)}L${R2(w - x1)} ${R2(h)}H0Z`;
    }
    // line / lineArrow / lineDouble / elbow / rect / flowChartProcess
    case 'elbow':
      return `M0 0H${R2(w / 2)}V${R2(h)}H${R2(w)}`;
    case 'line':
    case 'lineArrow':
    case 'lineDouble':
      // **横的一条，落在框的水平中线上**（不是对角线 —— 理由见 {@link SHAPE_DEFS} 线条那一段）
      return `M0 ${R2(h / 2)}H${R2(w)}`;
    default:
      return `M0 0H${R2(w)}V${R2(h)}H0Z`;
  }
}

/** 正多角星（外接椭圆 `w`×`h`，内半径 = 外半径 × 0.382 —— 正五角星那个比值）。 */
function starD(w: number, h: number, n: number): string {
  const rx = w / 2;
  const ry = h / 2;
  const pts: string[] = [];
  for (let i = 0; i < n * 2; i++) {
    const k = i % 2 === 0 ? 1 : 0.382;
    const a = -Math.PI / 2 + (i * Math.PI) / n;
    pts.push(`${R2(rx + rx * k * Math.cos(a))} ${R2(ry + ry * k * Math.sin(a))}`);
  }
  return `M${pts.join('L')}Z`;
}

/** 尾巴尖（与 Word 那两个调节值同一份数字：`adj` 空间里 50000 = 框心）。 */
function tailTip(g: ICanvasShapeGeom, adj1: number, adj2: number): { x: number; y: number } {
  return { x: (g.w * adj1) / 100000, y: (g.h * adj2) / 100000 };
}

/** **矩形标注**：从框心朝尾巴尖那条射线穿出矩形的那条边上下手 —— 走一圈回到尖上，
 *  于是**根部那条横线本来就不在路径里**（一条闭合路径同时管填充与描边，与 Word 画出来的一样）。 */
function wedgeRectD(g: ICanvasShapeGeom, adj1: number, adj2: number): string {
  const { w, h } = g;
  const { x: tx, y: ty } = tailTip(g, adj1, adj2);
  const cx = w / 2;
  const cy = h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  const d = Math.max(2, Math.min(w, h) * 0.18);
  // 射线打到哪条边：分别算「打到左右边」与「打到上下边」的参数，谁先谁算数
  const sV = dx !== 0 ? (dx > 0 ? (w - cx) / dx : -cx / dx) : Infinity;
  const sH = dy !== 0 ? (dy > 0 ? (h - cy) / dy : -cy / dy) : Infinity;
  const s = Math.max(0, Math.min(sV, sH));
  const bx = cx + dx * s;
  const by = cy + dy * s;
  const T = `L${R2(tx)} ${R2(ty)}`;
  if (sV <= sH) {
    // 尾巴从左右边出去：绕框一圈，在右边（或左边）那条边上留出根部
    const a = Math.max(0, Math.min(h, by - d));
    const b = Math.max(0, Math.min(h, by + d));
    return dx > 0
      ? `M0 0H${R2(w)}V${R2(a)}${T}L${R2(w)} ${R2(b)}V${R2(h)}H0Z`
      : `M0 0H${R2(w)}V${R2(h)}H0V${R2(b)}${T}L0 ${R2(a)}Z`;
  }
  const a = Math.max(0, Math.min(w, bx - d));
  const b = Math.max(0, Math.min(w, bx + d));
  // ⚠️ 下边那一条要**从右往左**绕（走圈的方向定了先碰到哪个根点）：先碰到 b 再碰到 a
  return dy > 0
    ? `M0 0H${R2(w)}V${R2(h)}H${R2(b)}${T}L${R2(a)} ${R2(h)}H0Z`
    : `M0 0H${R2(a)}${T}L${R2(b)} 0H${R2(w)}V${R2(h)}H0Z`;
}

/** **椭圆标注**：同一条路数 —— 绕远路那一圈 + 尾巴，根部那一段不在路径里。
 *
 *  🔴 那一圈**用折线近似、不用 `A` 弧**：同一个端点对 + 同一对半径在 SVG 里有**两个**可能的椭圆心
 *  （关于弦中点对称），两个 flag 选哪个心是条很难讲清的规矩 —— 选错就是「弧整个翻到另一边」，
 *  而屏幕上只是「这个标注有点怪」。取 48 段折线之后每段约 6°：半径 140 px 时弓高 **0.13 px**，
 *  肉眼看不出是多边形，而结果是**确定的**。 */
function wedgeEllipseD(g: ICanvasShapeGeom, adj1: number, adj2: number): string {
  const { w, h } = g;
  const rx = w / 2;
  const ry = h / 2;
  const { x: tx, y: ty } = tailTip(g, adj1, adj2);
  const th = Math.atan2((ty - ry) / ry, (tx - rx) / rx);
  const dth = 0.30; // 根部张角（弧度）
  const a1 = th + dth;
  const p = (a: number) => `${R2(rx + rx * Math.cos(a))} ${R2(ry + ry * Math.sin(a))}`;
  const N = 48;
  const span = 2 * Math.PI - 2 * dth; // 绕远路：从 a1 转一圈回到 a2（a2 = a1 - 2·dth 的反方向）
  const pts: string[] = [];
  for (let i = 1; i <= N; i++) pts.push(p(a1 + (span * i) / N));
  return `M${p(a1)}L${pts.join('L')}L${R2(tx)} ${R2(ty)}Z`;
}

/** 线条族的**两个端点与朝向**（箭头要按它摆）。返回 `null` = 这一档不画箭头。 */
function lineEnds(
  g: ICanvasShapeGeom,
  hasArrow: boolean,
): { p0: readonly [number, number]; u0: readonly [number, number]; p1: readonly [number, number]; u1: readonly [number, number] } | null {
  if (!hasArrow) return null;
  const { w, h } = g;
  if (g.variant === 'elbow') {
    return { p0: [0, 0], u0: [-1, 0], p1: [w, h], u1: [1, 0] };
  }
  // 直的那三条：端点落在水平中线上。🔴 `u` 是**箭头指的方向**（`arrowHeadD` 把顶点摆在端点上、
  // 三角的身子朝 `-u` 退回线里）—— 起点那支必须**朝外（-x）**。写成 +x 的话顶点虽仍在 x=0 上，
  // 身子却往 x<0 那侧退 ⇒ **整支箭头跑到框外**，屏幕上就是「线头左边挂了个小三角、还不是箭头」
  // （用户口径 2026-10-13：「双箭头不正确」）。终点那支朝 +x、身子退进线内，本来就是对的那半边。
  const my = h / 2;
  return { p0: [0, my], u0: [-1, 0], p1: [w, my], u1: [1, 0] };
}

/** 一个箭头（实心三角，顶点就在线头上 —— Word 那边也是顶点落在端点上）。 */
function arrowHeadD(x: number, y: number, ux: number, uy: number, size: number): string {
  const len = Math.max(6, size);
  const half = len * 0.42;
  const bx = x - ux * len;
  const by = y - uy * len;
  const px = -uy;
  const py = ux;
  return `M${R2(x)} ${R2(y)}L${R2(bx + px * half)} ${R2(by + py * half)}L${R2(bx - px * half)} ${R2(by - py * half)}Z`;
}

/** **形状的身子**（一段 SVG 的孩子）。 */
export function shapeSvgBody(g: ICanvasShapeGeom, ink: ICanvasShapeInk): string {
  const def = shapeDefOf(g.variant);
  const d = outlineD(g);
  const op = ink.opacity != null && ink.opacity < 1 ? ` opacity="${R2(ink.opacity)}"` : '';
  const hasFill = !def.strokeOnly && !!ink.fill && ink.fill !== 'none';
  const fo = ink.fillOpacity != null ? ` fill-opacity="${R2(ink.fillOpacity)}"` : '';
  const fillEl = hasFill ? `<path d="${d}" fill="${ink.fill}"${fo}/>` : '';
  // 双线：先画一条粗的，再沿着同一条路径抹一道背景色的细线 —— 屏幕上就是两条平行线
  if (ink.lineStyle === 'double') {
    const gap = ink.gapColor ?? (hasFill ? ink.fill : '#ffffff');
    const wide = `<path d="${d}" ${strokeAttrs({ ...ink, lineStyle: 'solid' }, ink.weight * 2.6)}/>`;
    const thin = `<path d="${d}" fill="none" stroke="${gap}" stroke-width="${R2(ink.weight * 1.2)}"/>`;
    return `<g${op}>${fillEl}${wide}${thin}</g>`;
  }
  if (ink.lineStyle === 'none') {
    // 不要框线：只有填充（没填充就什么都不画，与「无填充 + 无线」= 空形状一致）
    return hasFill ? `<g${op}>${fillEl}</g>` : '';
  }
  const strokeEl = `<path d="${d}" ${strokeAttrs(ink, ink.weight)}/>`;
  const ends = lineEnds(g, !!def.arrow);
  const alen = ink.arrowLen ?? ink.weight * 4 + 8;
  const arrows = def.arrow && ends
    ? [
        ink.head ? `<path d="${arrowHeadD(ends.p0[0], ends.p0[1], ends.u0[0], ends.u0[1], alen)}" fill="${ink.color}"/>` : '',
        ink.tailEnd ? `<path d="${arrowHeadD(ends.p1[0], ends.p1[1], ends.u1[0], ends.u1[1], alen)}" fill="${ink.color}"/>` : '',
      ].join('')
    : '';
  return `<g${op}>${fillEl}${strokeEl}${arrows}</g>`;
}
