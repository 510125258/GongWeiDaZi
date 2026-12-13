/** i 族画布的**元素模型** —— 编辑态读它，预览/分享/导出读它渲染出来的 HTML。
 *
 *  ## 为什么是这个形状
 *
 *  **绝对定位**（用户 2026-10-07 拍板）：每个元素带自己的 `x/y/w/h`。这样
 *  **识别结果几乎无损地搬进来**（OCR 给的 `block_bbox` 直接就是这四个数），
 *  而「装订栏摆哪儿、分割线画多长」也随便 —— 流式模型做不到这两件事。
 *  代价是「排版」不会自动：元素不会自己往上挤、不会自动分页（见 §不做）。
 *
 *  ## 它住在哪
 *
 *  **客户端，不进 `packages/shared`**：这份模型只有**编辑态**读它。
 *  预览、分享页、版本快照、导出读的都是**渲染好的 HTML**（`i-canvas-html.ts` 产出），
 *  接口一个字段都不认识它。放进 shared 只会让 web/admin 那边凭空多一份用不到的契约。
 *
 *  ## 与文件的关系
 *
 *  `.ick` 仍然是「一份自包含 HTML 就是全部」（`ICANVAS-OCR-PLAN.md` §3 契约 3），
 *  模型以一段 **JSON 岛**（`<script type="application/json" id="…">`）附在里面：
 *  两个读者各取所需，谁都不必解析对方那半份。老文件没有岛 → 走一次反推（见 `i-canvas-html.ts`）。
 */

import type { ICanvasFlowAlign, ICanvasMargin, ICanvasPageSetup } from './i-canvas-geometry';

/** 元素种类。**顺序即元素库里的顺序**（用户口径 2026-10-07 列的那几样；
 *  2026-10-08 补 `bubbles` / `grid` —— 幼儿园到大学的卷面缺口，见各自的类型注释）。
 *  ⚠️ 2026-10-10 **`block`（容器）从这一族里删掉了**（用户口径：「删除容器，增强表格：
 *  让表格可以支持嵌套，也可以放其它元素，支持合并单元格，支持设置边框等，这样就可以完全
 *  取代容器而且更加好用」）—— 老文件里的容器在读盘时**无损迁成 1×1 无边框表格**
 *  （`migrateCanvasModel`），所以这里删掉它不会让谁的卷子少一块。 */
export const I_CANVAS_EL_KINDS = ['text', 'formula', 'fill', 'table', 'image', 'choice', 'bubbles', 'rule', 'grid', 'binding', 'shape', 'pagenum', 'watermark', 'spacer'] as const;

export type ICanvasElKind = (typeof I_CANVAS_EL_KINDS)[number];

/** **能转的那几件**（{@link ICanvasRotatableEl.angle} 这一位只给它们）。
 *
 *  用户口径 2026-10-13 第一百零九轮：「**实施表格旋转**」—— 表格回转（第一百零八轮刚把它摘掉），
 *  而且这一回**两个出口都真转**（Word 走 DrawingML 浮动文本框，见下）。
 *
 *  🔴 **「谁能转」只有这一份真相**：面板（出不出那一行）、编辑器（覆盖层跟不跟着转、尺寸/移动那两趟
 *  折不折点、格子上那一摞覆盖层折不折点）、渲染（加不加内壳）几处**都读它**，别再各写各的
 *  `kind === '…'`。加一种能转的件只需改这一行；漏改的症状是「面板上有那一行、画布上不转」
 *  （或反过来），而两处都不报错。
 *  ⚠️ 2026-10-13 第一百二十八轮把 **`shape`** 也加了进来（「像 word 那样的基础形状」必然要能转；
 *  形状的墨全在 SVG 里、`transform` 绕自身中心转，与图片同一条路数）。 */
export const ROTATABLE_KINDS: ReadonlySet<ICanvasElKind> = new Set<ICanvasElKind>(['text', 'image', 'table', 'shape']);

/** 文字档位。与识别那条链的 `FONT_PX` 同源：title 21 / subhead 17 / body 14 / note 12 */
export type ICanvasTextTier = 'title' | 'subhead' | 'body' | 'note';
export type ICanvasAlign = 'left' | 'center' | 'right' | 'justify';

/** **一段的缩进覆盖**（单位：字）—— 见 {@link ICanvasTextEl.paraIndent}。 */
export interface ICanvasParaIndent {
  left?: number;
  first?: number;
  right?: number;
}

/** **一条轴的尺寸由谁说了算**（用户口径 2026-10-10：「宽高分别添加**适应内容**和**撑满剩余**
 *  功能按钮」，两个概念就这么两个词，别再起第三个）。
 *
 *  · `'content'` **适应内容** —— 框贴着里头的东西：文字按当前折行取最宽那一行、表格按格内容、
 *    填空按下划线长度…量得出来的才算数（量不出来的型**面板上那颗按钮置灰**）。
 *  · `'fill'` **撑满剩余** —— 撑满**这一件当前所在容器里还空着的那一块**（用户口径
 *    2026-10-10：「撑满剩余就是撑满当前页剩余的空白区，**不是撑满整页的宽和高**」）：
 *    **两轴对称 —— 碰到件就停**（用户口径 2026-10-11：「宽高 的撑 满不能挤掉右侧或下方」；
 *    追问钉死「两个方向都会挤」「碰到件就停」）：
 *    宽＝**保持自己那个 `x`**，往右吃到**右边第一个挡路的件**的左缘，
 *    没有才吃到容器右内缘（页面上＝版心右缘、分栏时＝栏右缘、格子里＝格内容右缘）；
 *    高＝从自己的顶往下吃到**下边第一个挡路的件**的上缘，没有才吃到容器底边。
 *    「挡路」两轴**各看另一轴**压不压得上（交集 > 0）—— 与 `sameRow` 判并排是同一把尺子
 *    （2026-10-11 第七十轮起形状也一样：`sameRow` 纵向那半条也改成「交集 > 0」；
 *    ⚠️ 但量的是**整条行带**，不是这一件自己那一条 —— 见 `i-canvas-flow.ts` 的 `fillSpanOf`）。
 *    ⚠️ 两轴都**只看「还有多少空地」**，不看这一层对齐选的是哪档（居中/靠右都不改它的 `x`）。
 *    ⚠️ 撑到挡路件那儿还不到**内容高**时**内容高赢**（`.blk` 是 `overflow:hidden`，宁可压住
 *    下边那件也不裁字）。口径改动的经过与后果见 `docs/ICANVAS-EXAM-DESIGN-PLAN.md` §第六十八轮。
 *
 *  ⚠️ **缺省（这一位没写）＝ 跟着排版器走**：页面流里独占一行的件被「撑满」拉成整版心，
 *  格子里被拉成整格宽 —— 老文件没有这两位，读出来是 `undefined`，行为与改动前一模一样。
 *  · `'manual'` **手工尺寸** —— 「这个数是我拖出来的，**排版器不许再动它**」（2026-10-11 第八十二轮）：
 *    用户口径「**图片放到单元格中后，无论哪种模式都应该要支持随意缩放**」。
 *    为什么非要有**第三个值**：从前「手工尺寸」与「没设过」是同一个状态（都读成 `null`），
 *    而排版器对这两件事的态度相反 —— 没设过就跟着「撑满」走、手工拖过的**必须保持原样**。
 *    合成一个 `null` 的后果是真机上的那一幕：在格子里把图拖大，松手**弹回整格宽**
 *    （`layoutBox` 的 `filled` / `packGrid` 的 `filled` 都只认「非 `'content'`」）。
 *    ⇒ 判据从「`!== 'content'`」收紧成「`=== null`」（见那两处），`'manual'` 才留得住自己的 `w`/`h`。
 *    ⚠️ **只有「用户亲手改尺寸」这一条路会写它**（拖手柄、右栏填数、取消两颗自动钮）：
 *    存量文件里一个都没有，所以老卷子的版面**逐字节不变**（读得懂的仍是那三档）。
 *  · `'pct'` **百分比尺寸** —— 用户口径 2026-10-12（第一百零七轮）：「尺寸支持百分比和具体大小
 *    两种方式（**输入的百分比就按百分比，数值就按数值固定**）」。
 *    基数**不是纸面**，是那一件**当下所处的可用区**（{@link ICanvasElBase.wPct} 那段写全了）。
 *    ⚠️ 为什么要**第四档**而不是把百分比算成像素再写回 `'manual'`：算一次就死了 ——
 *    换个纸张、改个页边距、把它挪进另一个宽度的格子，那个像素数**不会跟着变**，
 *    而用户输入的是「50%」这层意思。所以百分比**留在模型里**，每趟重排现算。
 *    ⚠️ 它对**所有件**开放（不止表格）：解析与落点都在一个地方（`pctSizedEl`），
 *    哪个型能用到它只看右栏那颗框给不给填。
 *  · `'span'` **两端撑满** —— 用户口径 2026-10-14：「尺寸配置中再加一个两端撑满，
 *    这个任意位置和随文档流都可以使用」。
 *    把这一件的**左端与右端都贴到可用区**（单栏 ⇒ 版心两端；分栏 ⇒ 它现在站的那一栏两端），
 *    `x` 也跟着贴过去 —— 与 `'fill'`（撑满剩余）的分界正在这里：那一档**从自己那个 `x`**
 *    往右铺、要问「还剩多少」，所以对「任意位置」的件不成立（没进流就没有「剩余」）；
 *    这一档**两个端点都由可用区给**，于是两种摆放档下是同一件事。
 *    ⚠️ **只开在「宽度」那一轴**（右栏那张 `AUTO_MODES` 表里带 `axes: ['w']`）：高度那一轴的
 *    「上下两端」是排版器的事（纵排里 `y` 由流给），画出来会是一颗按不动的钮。 */
export type ICanvasAutoSize = 'content' | 'fill' | 'span' | 'manual' | 'pct';

/** 读一位「尺寸模式」。**老模型里可能存着 `true`**（这一位最早是个布尔，只活在文字件上）
 *  ⇒ 照旧当「适应内容」，不必给模型加版本号。 */
export function autoModeOf(v: boolean | ICanvasAutoSize | undefined | null): ICanvasAutoSize | null {
  if (v === 'fill' || v === 'span' || v === 'content' || v === 'manual' || v === 'pct') return v;
  return v === true ? 'content' : null;
}

/** 右栏填尺寸那一格解析出来的东西（见 {@link parseSizeInput}）。 */
export type ICanvasSizeInput =
  | { mode: 'pct'; pct: number }
  | { mode: 'manual'; px: number };

/** **把右栏填的那串字解析成两种尺寸之一** —— 用户口径 2026-10-12：「输入的百分比就按百分比，
 *  数值就按数值固定」。
 *
 *  · 写了 `%`（`50%`、`33.5 %`）⇒ `{mode:'pct'}`，**存的是那个百分数本身**，不是算出来的像素。
 *  · 只写数（`300`、`120.5`）⇒ `{mode:'manual'}`，钉死这么多像素。
 *  · 什么都不写、或者写了看不懂的东西 ⇒ `null`（**调用方什么都不做**，框里下一次渲染弹回原值）。
 *
 *  ⚠️ **负数与 0 一律按看不懂处理**：`0%` 会让件在版面上消失（而后再也点不中它）、负数连
 *  框都画不出来 —— 能算出来、但那个状态没有任何用，不如当作没填。
 *  ⚠️ 百分数**不夹上限**（`200%` 是合法的「比可用区宽一倍」，与像素路一样允许超出纸面）。
 *  ⚠️ 它**只认 `%` 这一个记号**，不认 `px`/`厘米`/`pt`：单位多了就会有「换算按哪一档 DPI」
 *  这种说不清的事，而画布自始至终只有一个坐标系（px @96dpi，就是模型里 `x/y/w/h` 那个）。 */
export function parseSizeInput(raw: string): ICanvasSizeInput | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const m = /^([0-9]*\.?[0-9]+)\s*(%?)$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  return m[2] === '%' ? { mode: 'pct', pct: n } : { mode: 'manual', px: Math.round(n) };
}

/** 右栏那一格里**显示什么**（{@link parseSizeInput} 的反面）。
 *  百分比档显示 `50%` —— 用户填进去什么就显示什么，**不显示算出来的像素**（不然一改纸张
 *  那个数就变了，看着像自己动过手）。其余档显示取整后的像素数，与 `x`/`y` 那两个框一致。 */
export function sizeTextOf(el: ICanvasElBase, axis: 'w' | 'h'): string {
  const key = axis === 'w' ? 'autoW' : 'autoH';
  const pct = axis === 'w' ? el.wPct : el.hPct;
  if (autoModeOf(el[key]) === 'pct' && typeof pct === 'number' && pct > 0) return `${pct}%`;
  return String(Math.round(Number(el[axis]) || 0));
}

/** 每个元素都有的四件事：**身份 + 在哪一页 + 摆在哪儿**。 */
export interface ICanvasElBase {
  id: string;
  kind: ICanvasElKind;
  /** 属于第几页（**从 0 起**）。第一期元素**不跨页** —— 跨页要在分页时切开，那是另一件事。 */
  page: number;
  /** 页内坐标与尺寸（px @96dpi，**就是识别那条链的坐标系**：原点在纸面左上角） */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 叠放次序。缺省按数组顺序（后来的在上）。 */
  z?: number;
  /** **宽**由谁说了算（用户口径 2026-10-10：「宽高分别添加**适应内容**和**撑满剩余**功能按钮」）。
   *  ⚠️ `w` **字段照样留着、不删**：它仍当兜底（面板读数、命中、导出、以及「还没排过」的场合），
   *  与 `colW`「留一份底、渲染时再归一」是同一个思路。
   *  ⚠️ 缩放手柄一拖、或面板里填回一个数 ⇒ **这一位改成 `'manual'`**（「手工尺寸」，见
   *  {@link ICanvasAutoSize}）—— 从前是「清掉」，可在**格子**里清掉等于**交还给「撑满」**，
   *  于是拖出来的尺寸当场弹回整格宽（2026-10-11 第八十二轮）。
   *  ⚠️ **量不出内容尺寸的型**（线条 / 格线 / 涂卡区…）只有 `'fill'` 一档可用，见 `autoSizeAxesOf`。 */
  autoW?: ICanvasAutoSize;
  /** **高**由谁说了算。`'content'` 是「正好」（可长**可缩**）；没这一位的件仍是老口径
   *  「只长不缩」（`Math.max(el.h, 内容高)`）—— 用户手动拉高过的框不该被掰回去。 */
  autoH?: ICanvasAutoSize;
  /** **宽 ＝ 可用区的百分之几**（`autoW === 'pct'` 时才有意义，见 {@link ICanvasAutoSize}）。
   *
   *  🔴 **「可用区」到底是哪个盒子**（用户 2026-10-12 追问后定的口径）：
   *  · **在格子里** ⇒ 那一格的**内容区**（扣掉 `padding`；`packRows` 里那一支用的是格宽，
   *    与「撑满剩余」量剩余空间用的是同一个框 —— 用户口径：「就是那个盒子」）。
   *  · **页面级的件** ⇒ **版心宽**（`contentW`）；带 `spanning` 的跨栏件也按整个版心算。
   *  · **某一栏里的件** ⇒ 那一栏的**栏宽**（`colW`，已扣 `colGap` 的一半那一档）。
   *  · **高** ⇒ 同一个盒子的**可用高**（页面级是版心高 `contentH`、格子里是格内容高）。
   *  ⚠️ 盒子量不出来时（格子高是「跟着内容长」那种，`cellH == null`）**高这一轴不落**：
   *  按 `el.h` 当基数算的话，每重排一趟就再乘一次 50%，几趟下来件就没了。
   *  ⚠️ 写它的时候**不写 `w`**：`w` 留着当兜底读数（面板、命中、导出前那一趟都能碰上），
   *  与那一档「`w` 字段不删」的老规矩一致。真值由 `pctSizedEl` 每趟重排现算。 */
  wPct?: number;
  /** **高 ＝ 可用区的百分之几**。基数与那一堆坑同 {@link ICanvasElBase.wPct}。 */
  hPct?: number;
  /** **固定位置**：开了「自动纵排」时，这一件**不跟着流走**（装订栏、水印、压在角落的印章…）。
   *  ⚠️ 与 `z` 是两件事：那个管谁压在谁身上，这个管「排不排队」。 */
  pinned?: boolean;
  /** **跨栏**：分栏时这一件**横跨整个版心**（标题、答题卡那种大表）。
   *
   *  🔴 它仍然**参与纵排**（不是「钉住」）：落下之后**另起一段** —— 从它下面开始，栏重新从第 1 栏排。
   *  与 Word 的「连续分节」一个意思：通栏的标题在上、两栏的正文在下。
   *  ⚠️ 文字要**居中**得靠元素自己的 `align`（跨栏只负责把框铺满版心）。 */
  spanning?: boolean;
  /** **从这一件起另起一页**（＝ Word 的 `w:pageBreakBefore`）：它自己落在**新那一页的页顶**，
   *  上一页排到哪儿就在哪儿收住。用户口径 2026-10-12（第八十七轮追问）：
   *  「选中页面要支持设置是否连续，默认连续，相当于是否断流」＋「断流页顺延（真·分页符）：
   *  前面装不下就自动加页、断流页跟着往后挪」。
   *
   *  🔴 **标记挂在件上，不挂页号**：`reflow` 每趟整体重写 `el.page`，而顺延会让同一份内容落到
   *  **别的物理页**上 —— 存成 `pageSetups[p].break` 或一个 `breaks: number[]`（下标＝页号）的话，
   *  标记留在原下标、指向了别的内容（「两个『第几页』打架且不报错」）。跟着件走则重排不动它、
   *  `pageSetups` 一个下标都不用平移。
   *  ⚠️ 同一条流里**第一件**的这一位**当没有**（它本来就落在页顶，认了就是凭空多一张空白首页）
   *  —— 见 `segmentsOf`；右栏那颗开关在这一档**置灰**（不然就是「点了没反应」）。
   *  ⚠️ **连续两件都带这一位** ⇒ 两件各起一页（中间**不插**空白页），与 Word 一致。
   *  ⚠️ 钉住的 / 覆盖件（`inFlow` 为假）上写它没有任何作用 —— 它们不参与纵排。
   *  ⚠️ 它**管不了**「这一页的纸 / 边距」：顺延之后内容可能落到一张**为别的内容设过纸**的页上
   *  （既有行为，`hug` 长高今天就跨页）。「设置跟着内容走」要把 `pageSetups` 迁成分节级 —— 另一期的事。
   *  ⚠️ **纯属新增、无数据改写** ⇒ 不升版本号（版本号是用来触发迁移的，不是记事本）。 */
  breakBefore?: boolean;
  /** **保持同页**（用户口径 2026-10-19：「题与选项不拆散、大题标题与首题同页」）：
   *  同一个非空字符串的件在纵排时**当一组** —— 剩余空间放不下整组就整组挪到下一栏/下一页。
   *  · 多选后「保持同页」写一个共同的分组 id；「取消保持同页」删键；
   *  · 缺省没有 ⇒ 老行为（逐行判）；
   *  · 组比一整页还高时仍会拆（否则会无限翻页），这是有意的兜底。 */
  keepTogether?: string;
  /** **阅读序**（小在前）：识别导入时按原版面算一次并**持久保存**；之后换纸张 / 改栏数
   *  都按同一份顺序重新流，手动拖动松手时按新位置重算这一页的顺序
   *  （用户口径 2026-10-19）。缺省没有时按 `y`、`x` 推。 */
  order?: number;
}

/** **能转的那几件共有的那一位**（谁是「能转的」见 {@link ROTATABLE_KINDS}）。
 *
 *  **旋转角**（度，**顺时针为正**，**绕这一件自己的中心**转）。缺省 / `0` ⇒ **不写这个键**。
 *
 *  用户口径 2026-10-13 第一百零八轮：「让文字支持旋转」＋（追问）「图片也要支持旋转」；
 *  第一百零九轮「实施表格旋转」（表格回转，名单见 {@link ROTATABLE_KINDS}）。
 *
 *  🔴 **它住在这一层、不住在 {@link ICanvasElBase} 上**：基座会被**每一个** kind 继承，而
 *  「转着排」这件事只有这三件有 —— 给基座加一位就是给**每一件**都多一个键
 *  （存量文件逐字节比对、导出、命中全都要跟着过一遍）。
 *
 *  ⚠️ **绕中心**：`transform-origin` 缺省就是 `50% 50%`，与 CSS 那一份逐字对齐 —— 换成绕左上角的话，
 *  模型里 `x/y` 的含义会跟着变（那是**框的左上角**，不是件心的参照），拖动、对齐、导出全都要重算。
 *  ⚠️ 值**不归一化**（面板给什么存什么，`-90` 与 `270` 是两个值）：归一化会让面板上那个数在用户
 *  没动它的时候自己变。算几何时才归一，见 `i-canvas-rotate.ts` 的 `elAngleOf`。
 *  ⚠️ **进出口不一视同仁**：画布 / 预览 / PDF / PNG 共用渲染那一份，**自动跟着转**；**Word 真转**
 *  （文字与表格走 DrawingML 浮动文本框 `wp:anchor`＋`wps:wsp`＋`a:xfrm@rot`，图片写进它自己那句
 *  `<a:xfrm@rot>`）；**Excel 出口是内容清单**（不带排版），不转。
 *  ⚠️ **格里的件转不了**（`w:tc` 里没有可用的锚定方式）—— 只有图片（inline drawing）照转。
 *  ⚠️ **纯属新增可选键** ⇒ 不抬模型版本、无迁移（照 `breakBefore` 的先例）。 */
export interface ICanvasRotatableEl {
  angle?: number;
}

/** 文本块。识别出来的 `text` / `doc_title` / `paragraph_title` 都落成它。 */
export interface ICanvasTextEl extends ICanvasElBase, ICanvasRotatableEl {
  kind: 'text';
  text: string;
  tier: ICanvasTextTier;
  /** **字体**：`I_CANVAS_HF_FONTS` 里的一个**键**（`song` / `hei` / `kai` / `fang` / `yahei`）
   *  —— 用户口径 2026-10-13 第一百二十二轮（「文本编辑态设置的内容还欠缺」那一串里点的名）。
   *
   *  🔴 **存的是键、不是字体名**（与页眉页脚那一格同一条）：网页那边要的是**字体栈**
   *  （`hfFontCss`）、Word 那边要的是**中文字体名**（`hfFontDocx` ⇒ `w:rFonts`），
   *  两边各按各的映射取 —— 把 CSS 字符串塞进模型就没有第二种出口了。
   *  ⚠️ 那一张表是**页眉页脚与文字件共用**的（`i-canvas-hf.ts`）：同一件事在仓里只有一份，
   *  名字里的 `HF` 是历史（它先长在页眉页脚上），别再建第二张。
   *  ⚠️ **不填 ⇒ 走 `.blk` 那一份（`'SimSun',serif`），渲染与导出一个字节都不多**
   *  （这一族有逐字节比对的单测）。纯属新增可选键 ⇒ 不抬模型版本、无迁移。 */
  font?: string;
  /** **自由字号**（px）—— 用户口径同上。它**盖过** {@link tier}：档位降级成「没填时的缺省」。
   *
   *  ⚠️ 与**行内**的字号不是一回事：行内 mark（上标 / 下标、以及将来可能的「选中几个字改字号」）
   *  改的是那一段字，这一位改的是**整块**（`.blk` 那个盒子的 `font-size`）。
   *  🔴 **面板与量字那一层必须读同一个数**（{@link textSizeOf}）：量字那把尺子是
   *  「一行 = 字号 × 1.45」，字号读错一处，屏幕上排的行与量出来的就对不上
   *  （而 `.blk` 是 `overflow:hidden` ⇒ 多出来的那几行当场被裁掉，不报错）。
   *  ⚠️ **不填 ⇒ 走档位表**（{@link I_CANVAS_FONT_PX}），一个字节都不多。
   *  纯属新增可选键 ⇒ 不抬模型版本、无迁移。 */
  size?: number;
  align?: ICanvasAlign;
  /** **行距倍数**（用户口径 2026-10-10：「文字要支持行距/字距」）。
   *  不填 ⇒ 走 {@link TEXT_LINE_RATIO}（1.45，与 `.blk` 那条 CSS 同一个数）—— **老文件一字节不变**。 */
  lh?: number;
  /** **字距**（px，加在每个字**后面**）。不填 ⇒ 0。
   *  ⚠️ 它同时改**折行位置**（每行少放几个字）与**最宽那一行**的宽 —— 量字那一层要跟着认它。 */
  ls?: number;
  /** **段间距**（px）—— 用户口径 2026-10-13 第一百二十二轮（「文本编辑态设置的内容还欠缺」
   *  那一串里点的名：段间距 / 首行缩进 / 悬挂）。
   *
   *  🔴 **「一段」＝ 用户按下的那一个换行**（用户口径原话：「每个换行＝一段」）——
   *  不是空行分段，也不是标点分句。于是这一位改的是 `text` 里那些 `\n` 的**上下间距**：
   *  排出来的每一段之间多留这么多像素。改成下面那两位时问的是同一个「段」。
   *
   *  ⚠️ **与页面级的那个「段间距」不是一回事**（`i-canvas-flow.ts` 的 `DEFAULT_FLOW_GAP`，
   *  i18n 键 `icanvas.flow.gap`）：那个说的是**自动纵排时两件元素之间**的空隙。
   *  两位同义不同物 ⇒ 面板上**另起一个键**（`icanvas.props.text.paraGap`），别复用。
   *
   *  ⚠️ **不填 / 0 ⇒ 一个字节都不多**（渲染、量字、导出三处一起守）—— 存量的件逐字节不变，
   *  这一族有逐字节比对的单测。纯属新增可选键 ⇒ 不抬模型版本、无迁移
   *  （照 {@link verticalText} / `breakBefore` 的先例）。 */
  para?: number;
  /** **左缩进**（单位**字**，`1` = 一个字号宽 = `1em`）：**所有行**（含首行）一起往右让。
   *  它是另外两位的**基线**：首行 = 基线 + {@link indent}，其余行 = 基线 + {@link hang}
   *  （`hang` 单独给时首行停在基线；`hang` 与 `indent` 同时给时按 Word 再让 `indent`，
   *  见 {@link hang} 的注释）。
   *  🔴 **单位是「字」不是 px**（{@link para} 那个才是 px）：缩进天然跟着字号走。
   *  ⚠️ **不填 / 0 ⇒ 一个字节都不多**；纯属新增可选键 ⇒ 不抬模型版本、无迁移。 */
  indentLeft?: number;
  /** **右缩进**（单位**字**）：所有行右边留出这么多（少装这么多字）。
   *  ⚠️ 不填 / 0 ⇒ 一个字节都不多；与左缩进一起给时，可用宽 = 框宽 − 左 − 右。 */
  indentRight?: number;
  /** **从题干拆出来的选项框：题干正文列相对框左缘的偏移**（单位字）。
   *
   *  盒子的 `x` 仍留在题目左缘（流式排版才能把整行对齐），所以「选项缩进 N 字」要落在
   *  `optionBase + N`，不能只写 N；用户 2026-10-19：「有题目的设置成 0.5，只有选项的需要
   *  设置成 1.5」——有了这一位，两边填同一个值就能对齐。
   *  ⚠️ 不填 ⇒ 0（手工建的单选项框，基准就是框左缘）；纯新增可选键 ⇒ 不抬版本、无迁移。 */
  optionBase?: number;
  /** **逐段缩进覆盖**（键 = 段落序号，`\n` 分隔的第几段；下标 0 起）。
   *
   *  用户口径 2026-10-19：「题干和选项在同一个框里时，只缩选项行」。整件级的
   *  {@link indentLeft}/{@link indent}/{@link hang} 会连题干一起缩；这一位只改点名的段。
   *  没点名的段仍走整件级那三位。单位和整件级一样是**字**。
   *  ⚠️ 不填 ⇒ 一个字节都不多；纯新增可选键 ⇒ 不抬模型版本、无迁移。 */
  paraIndent?: Record<number, ICanvasParaIndent>;
  /** **制表位**（单位**字**）：`text` 里的 `\t` 落到下一个「制表位」——
   *  即从行首起每隔这么多字一个停靠点。与 CSS `tab-size` 同一句；
   *  缺省 / 0 ⇒ 不认制表位（按普通空白）。
   *  ⚠️ 不填 ⇒ 一个字节都不多；纯新增可选键 ⇒ 不抬模型版本、无迁移。 */
  tabSize?: number;
  /** **自定义制表位**（单位**字**，从段首算，升序）：给了就优先于 {@link tabSize} 的等距停靠。 */
  tabStops?: number[];
  /** **制表位引导线**：`\t` 走过的那段空白画什么（`none` 缺省 / 点 / 虚线）。
   *  ⚠️ 只在 `tabSize > 0` 时有意义；不填 ⇒ 一个字节都不多。 */
  tabLeader?: 'none' | 'dot' | 'dash';
  /** **首行缩进**（单位**字**）：**每一段的第一行**相对左缩进再往右让这么多，
   *  其余行不动（中文排版那个「空两格」）。与 {@link hang} 同时给时按 Word 的
   *  `w:left` + `w:firstLine`：首行 = `indentLeft + hang + indent`，其余行 = `indentLeft + hang`。
   *
   *  🔴 **单位是「字」不是 px**（{@link para} 那个才是 px）：这一档天然跟着字号走 ——
   *  同一个「缩进 2 字」在 14px 与 21px 的块上各缩各的，换字号不用回来重调；
   *  Word 面板里这一格写的就是「字符」（见 `canvas_docx.py` 的 `w:ind`）。
   *  ⚠️ **不填 / 0 ⇒ 一个字节都不多**；纯属新增可选键 ⇒ 不抬模型版本、无迁移。 */
  indent?: number;
  /** **悬挂缩进**（单位**字**）：**首行**停在 {@link indentLeft} 处，**其余行**再往右让
   *  这么多（`indent` 的反面，中文里的「悬挂缩进 2 字符」）。
   *
   *  🔴 **口径以 Word 为准**（用户口径 2026-10-19：「以 Word 为准，不管存量的」）：
   *  这一位单独给 ⇒ Word 的 `w:left="H" w:hanging="H"`，画布这边落成
   *  `padding-inline-start:H em; text-indent:-H em` —— 首行齐左、折行让 H。
   *  与 {@link indent} 同时给时，首行再让 `indent`（`w:left="H" w:firstLine="I"`）。
   *  ⚠️ 三者都按「每个换行＝一段」的那个段来算。
   *  ⚠️ **不填 / 0 ⇒ 一个字节都不多**；纯属新增可选键 ⇒ 不抬模型版本、无迁移。 */
  hang?: number;
  /** **垂直对齐**（用户口径 2026-10-10：「文字框要支持水平和垂直对齐方式」）：
   *  框里那段文字**整块**落在框高里 —— 顶（`'start'`，缺省）/ 中（`'center'`）/ 底（`'end'`）。
   *
   *  🔴 与格子的 {@link ICanvasCell.valign} **同一个联合类型、同一套档名**（面板也是同一个
   *  Segmented），但**实现路子不同**：格子那套是渲染期挪坐标（富余不写回模型，见它的注释），
   *  文字件这套是**纯 CSS**（`display:flex;flex-direction:column;justify-content:…`）——
   *  文字件的框高就是 `el.h`，没有「行高」这一层要躲。
   *  ⚠️ `'stretch'` 视同 `'start'`（纵向没有「撑满」这一档：把一段字拉满框高只会把它抻变形）。
   *  ⚠️ **不填 = 顶 = 从前**：渲染一个字节都不多写（这一族有逐字节比对的单测）。 */
  valign?: ICanvasFlowAlign;
  /** **竖排**（这一件的字上下走、字面朝上，一列一列**从右往左**排）—— 用户口径 2026-10-13
   *  第一百一十五轮：「文本要一键切换横排和竖排」。
   *
   *  渲染成 `writing-mode:vertical-rl;text-orientation:upright;`（与「装订栏」那一件
   *  `i-canvas-html.ts` 里那一句**同一份写法** —— 那是全仓唯一一处真竖排，别再发明第二套）。
   *
   *  🔴 **它换的是「两把轴」**（不是只换个字形朝向），对齐那两位要跟着读：
   *  · `text-align`（{@link align}）走的是**行内轴**，竖排下它是**竖直**的（上→下）；
   *  · `flex-direction:column` 的 `justify-content`（{@link valign}）走的是**块轴**，
   *    竖排下它是**水平**的（右→左）。
   *  ⇒ 面板上那两行的**标题**要跟着换（「水平对齐」↔「垂直对齐」），但绑的仍是原来的字段
   *  —— 标题说的永远是**屏幕上那一根轴**，字段与语义一个都不多出第二种。
   *
   *  ⚠️ **量字那一层（`i-canvas-text-flow.ts`）今天只认横排**：折行是按**框宽**算的，
   *  竖排的容量是**框高**（轴与轴对调）⇒ 开着这一位的件**不许**「适应内容」（面板上那两行
   *  会灰掉并写出理由，见 `ICanvasEditSections`）。真要做竖排的自适应是**另一轮**（那一层
   *  八个以上的函数都要跟着对调轴，动到的是逐字节闸的邻居）。
   *  ⚠️ **纯属新增可选键**（缺省不写、渲染一个字节都不多）⇒ 不抬模型版本、无迁移
   *  （照 {@link ICanvasRotatableEl} / `breakBefore` 的先例）。 */
  verticalText?: boolean;
  /** **上一条**：这一件的字从 `contOf` 那一件**流过来**（{@link contNext} 的反面，见 `i-canvas-chain.ts`）。
   *
   *  🔴 **第八十七轮起它是「派生的回指针」，不是真相**：真相是 {@link contNext}（有向链），
   *  这一位由 `i-canvas-chain.ts` 的 `relinkOf` **统一重写** —— **谁也不许单独改它**
   *  （单独的写点会让两位互相打架，而屏幕上只表现为「字突然少了一段」）。
   *  留着它是因为**面板要判「这一件连着吗」**（「断开连通」那颗按钮只在连着时才画）。 */
  contOf?: string;
  /** **这一件的字接着流进谁**（链的下一条，用户口径 2026-10-12 第八十七轮：
   *  「可以通过多个文字组件建立连通的关系实现流动」）。
   *
   *  🔴 **流向由用户手拖定**（把 `A` 那颗连通把手拖到 `B` 上 ⇒ `A.contNext = B`），
   *  **不由版面位置定** —— 这是它与旧那条「按空间序续排」（`splitForColumns`）最大的差别：
   *  链里某件被挪到哪儿、挪到第几页，**流向一个字都不变**。
   *  ⚠️ 一条链是**一条有向的路**（每人最多一个下一条、一个上一条）：想让它流进两处做不到。
   *  ⚠️ **末件攥着整条链装不下的全部字**（模型里一个字不丢，屏幕上由 `.blk` 裁掉）——
   *  所以删掉中间某一件时，那一段字跟着它走，别的件不受影响。 */
  contNext?: string;
  /** **这一件的结尾是「切点」**（不是用户在那里按了回车）—— 由 `distributeChains` 写。
   *
   *  🔴 **它结尾那个 `\n` 是切点，不是用户按的回车** —— 两者的区别在屏幕上看得见：
   *  用户按的回车要留一行空白（`richHtml` 会补一个 `<br>`，`linesOfPlain` 会数它），
   *  而切点那个换行本来就该**不占行盒**（`pre-line` 块尾的换行不产生行盒，从前就是靠它
   *  才「切完接着排、行数一点不浪费」）。这两位不分开，顺着链切出来**每一段都白掉一行**。
   *  ⚠️ 只有 `distributeChains`（`i-canvas-text-flow.ts`）写它，**每一趟分配整条链重发**
   *  （量出来的活状态，没有陈旧一说）；**真切掉了才标** —— 把剩余全吃下的那一件不标
   *  （否则用户自己在末尾按的那个回车会被静默吃掉）。
   *  ⚠️ 没这一位（老模型、以及**一件都没切**的常态）⇒ 一个字都不变：末尾的回车照旧留白。 */
  tailCut?: boolean;
  /** **这一件的「连通」露不露**（用户口径 2026-10-13 第一百一十七轮：「连通标题栏右侧添加开关，
   *  默认关闭，关闭后不要显示连接节点以及卡片中的上游和下游」）。
   *
   *  关着的时候，这一件在屏幕上**不是「没连着」，是整件不参与连通**：
   *  · 画布上那两颗连接点整层不画（`ICanvasEditor` 那一层按这一位过滤）；
   *  · 右栏「连通」卡里**两个选择器与卡头那颗读数胶囊都不画**（号指的是画布上那两颗点，
   *    点都没了，号就没有落脚处）。
   *
   *  🔴 **缺省 = 关**（`undefined` 与 `false` 同档）⇒ 这一位**只在打开时写**，关掉＝删键
   *  （「清除用删空字段」）。存量 `.ick` 一个字节都不多，也不抬模型版本、无迁移
   *  （纯属新增可选键，照 {@link verticalText} 的先例）。
   *  🔴 **关掉只是「不显示」，不是「断开」**：{@link contNext} / {@link contOf} 一个字都不动 ——
   *  再打开，那条链原样还在。**字也照旧流**（分配那一趟不看这一位）。
   *  ⚠️ 它只管**看见**（画布那两颗点 ＋ 右栏那张卡的内容），不管**能不能连**：
   *  拖到一件关着开关的文字件上照样连得上（落点是**件**，不是那颗点）。 */
  linkNodes?: boolean;
}

/** 公式块。`tex` 是 LaTeX，渲染时走 temml（与识别那条链同一个后端） */
export interface ICanvasFormulaEl extends ICanvasElBase {
  kind: 'formula';
  tex: string;
  /** 行间公式（居中独占一行）还是行内。只影响对齐，不影响尺寸 */
  display?: boolean;
  /** **公式编号**（用户口径 2026-10-19：「公式编号右对齐」）：画在公式框的右缘（`(1)`）。
   *  ⚠️ 不填 / 空串 ⇒ 一个字节都不多；纯新增可选键 ⇒ 不抬模型版本、无迁移。 */
  number?: string;
}

/** 填空。三种样式：下划线（`___`）、括号（`（ ）`）、空框（一个方框）。 */
export interface ICanvasFillEl extends ICanvasElBase {
  kind: 'fill';
  /** 横线长度（px）。**不跟着框宽走** —— 填空题的横线就该是它自己那个长度 */
  span: number;
  style: 'underline' | 'paren' | 'blank';
  /** **引导线**（下划线那一条线长什么样）：`solid`（缺省）/ `dot` / `dash`。 */
  leader?: 'solid' | 'dot' | 'dash';
  /** 线粗（px） */
  weight?: number;
}

/** **表格的一格**：它自己就是一个**小容器** —— 里面能放任意多件、还能设排布与内边距。
 *
 *  🔴 这就是「表格取代容器」的那条根（用户口径 2026-10-10：「每格＝一个小容器」）：
 *  容器那套排布机械（纵排/横排/自由 · 均分几列 · 对齐 · 内边距）原样搬进格子里。
 *
 *  被合并盖住的格子在 `grid` 里写 `null`（锚点那一格带 `cs`/`rs`）—— 与识别那条链
 *  （`gridFromHtml`）同一套表示，Excel / Word 两个出口直接吃它。
 *  ⚠️ 子元素坐标**相对这一格**（与外层元素同一套：绝对定位 + 由排版器写回）。 */
/** **一条线**（表格的边框 / 内线）—— 与 {@link ICanvasRuleEl} 同一套词，别再发明第二套。
 *
 *  ⚠️ **三个字段都可以不填**（缺省：实线 / 1px / `#333333`）：面板上「只改颜色」不该被迫把
 *  粗细一起写死。解析只有一个函数（`i-canvas-table.ts` 的 `lineOf`），渲染 / 编辑档虚线 /
 *  DOCX / XLSX 四处**都调它** —— 各写一套的症状是「屏幕上有线、导出件里没有」，两边都不报错。 */
export interface ICanvasTableLine {
  /** 线型。缺省 `solid`；`none`（或 `weight <= 0`）= **这条边不画**。 */
  style?: 'solid' | 'dashed' | 'dotted' | 'double' | 'none';
  /** 线粗（px）。缺省 1。 */
  weight?: number;
  /** 线色（`#rrggbb`）。缺省 `#333333`。 */
  color?: string;
}

/** **整表一套边框**：外框 / 内线分开（OOXML 的 `w:tblBorders` 就是这个形状）。
 *
 *  🔴 **`undefined` = 不画线**，也就是 2026-10-10 那一版「布局网格」的样子 ——
 *  存量 `.ick` 里没有 `border` 键 ⇒ **一个像素都不变**。只有**新插进来的表**才预设「网格」
 *  （见 `i-canvas-doc.ts`），面板也可以改回「无」。 */
export interface ICanvasTableBorder {
  /** 表的外沿（最外那四条边） */
  outer?: ICanvasTableLine;
  /** 内线（格子与格子之间的分隔线） */
  inner?: ICanvasTableLine;
}

/** **一个格子上逐边的线**（OOXML 的 `w:tcBorders` 就是这个形状）。
 *
 *  ⚠️ 逐边不填那一条 = **跟随表级**（{@link ICanvasTableEl.border}）—— 不是「不画」。
 *  要**明说不画**得写 `{ style: 'none' }`：面板上「这一条不要」与「没管过这一条」
 *  是两件事，而两者画出来**都是没有线**，所以只有一处（`edgeLineOf`）能分清。 */
export interface ICanvasCellBorder {
  top?: ICanvasTableLine;
  right?: ICanvasTableLine;
  bottom?: ICanvasTableLine;
  left?: ICanvasTableLine;
}

export interface ICanvasCell extends ICanvasBoxLayout {
  /** 跨列（colspan，>1 时才写）。被它盖住的格子在 `grid` 里是 `null`。 */
  cs?: number;
  /** 跨行（rowspan，>1 时才写）。 */
  rs?: number;
  /** **垂直对齐**（用户口径 2026-10-10：「单元格要支持独立编辑水平和垂直对齐方式，合并后
   *  拆分单元格也同理」）：这一格的内容**整块**落在格子的高度里 —— 顶（`'start'`，缺省）
   *  / 中（`'center'`）/ 底（`'end'`）。
   *
   *  🔴 **只住在格子上**，不像别的排布字段那样从整表那一份继承：表的内容是**行**，行的位置
   *  由行高定，整表写一个「垂直对齐」没有意义（右栏那一行也只在选中格时才有主语）。
   *  ⚠️ `'stretch'` 视同 `'start'`（纵向没有「撑满」这一档：把一件拉满行高只会把它抻变形）。
   *  ⚠️ 富余（比同一行里最高的那一格矮出来的那截）**不写进子件坐标**，是渲染期的派生量 ——
   *  写回去会被 `cellNeedH`（`= max(y+h) + pad`）读成「内容更高」⇒ 行高每排一次长一截。
   *  算它的只有一处：`i-canvas-table.ts` 的 `cellContentOffset`。 */
  valign?: ICanvasFlowAlign;
  /** **底纹**（单元格背景色，`#rrggbb`）。不填 = 透明。 */
  fill?: string;
  /** **斜线表头**：`'tlbr'` 左上→右下 · `'trbl'` 右上→左下 · `'both'` 两条都画。 */
  diag?: 'tlbr' | 'trbl' | 'both';
  /** **逐边内边距**（px）—— 盖过整格那一个 {@link ICanvasBoxLayout.pad}（再缺省
   *  `TABLE_DEFAULT_PAD`）。Word 的 `w:tcMar` 就是四边分开的，所以这里也分四边。
   *  ⚠️ 不填 ≠ 0：不填是「**跟随** `pad`」，填 0 是「这一边贴边排」。 */
  padT?: number;
  padR?: number;
  padB?: number;
  padL?: number;
  /** **这一格自己的边框**（盖过整表的 {@link ICanvasTableEl.border}）。
   *  · 整格四条边**一套** ⇒ 直接写一个 {@link ICanvasTableLine}（面板最常走这条）；
   *  · 要**逐边**不同（「只留一条下框线」那种）⇒ 写 {@link ICanvasCellBorder}。
   *  ⚠️ **一条边到底画什么**只有一处判据（`i-canvas-table.ts` 的 `edgeLineOf`）：这一格这条边
   *  写了就用这一格的，没写再看**对面那一格**写了没，都没有才轮到表级的
   *  {@link ICanvasTableEl.border}（外沿看 `outer`、内线看 `inner`）—— 否则两个相邻的格子
   *  各画一条、粗细对不上，而屏幕与导出件**两边都不报错**。 */
  border?: ICanvasTableLine | ICanvasCellBorder;
  /** 格子里放的东西。**可以有任意多件**，顺序无关（位置由排版器写回坐标决定）。 */
  children: ICanvasEl[];
}

/** 表格。**结构化的格子**（不是一段 HTML）—— 这是它「能取代容器」的根：格子里能放东西。
 *
 *  ## 三条设计口径（用户 2026-10-10 拍板）
 *
 *  · **每格＝一个小容器**：`grid` 每一格带自己的 `children` 与排布字段；表格自己那几个
 *    排布字段（{@link ICanvasBoxLayout}）是**格子的缺省值** —— 格子上写了就盖过它。
 *    于是「整表一套」改一处就全改，要单独调某一格也调得动。
 *  · **列宽可拖 + 行高自适应**：`colW` 只存**比例**（列与列之间的关系，拖列宽就是改它）；
 *    **行高不存**（`h` 只是结果）—— 由排版器按格内容算出来写回，与 Word/WPS 一个脾气。
 *  · **网格是布局**（用户口径 2026-10-10：「把表格改成布局，只显示虚线不需要实际线框」）：
 *    格里的件各自**绝对定位**到纸面，渲染里**没有 `<table>` 骨架**。这条**照旧有效**。
 *  · **框线回来了**（用户口径 2026-10-11「增强组件中的表格，做到类似word的功能」）：
 *    {@link ICanvasTableEl.border} ＋ 逐格的 {@link ICanvasCell.border} / `fill` / `diag` /
 *    逐边 `padT..padL`，以及 {@link ICanvasTableEl.headRows}（表头跨页重复）。
 *    ⚠️ 缺省**仍然是不画线** —— 存量 `.ick` 一个像素都不变；线是「按绝对定位画出来的框」，
 *    不是把 `<table>` 骨架请回来（骨架会把格内件的原点挪走，见 `i-canvas-html.ts`）。
 *
 *  ⚠️ 表格的**高也是算出来的**（格内容撑的，只长不缩）：`reflow` 把它写回 `el.h`。
 *  ⚠️ 从前那版是一段 `<table>` HTML 字符串（只读：不能加行加列、不能合并、不能往格里放件，
 *    「合并」只能从识别原文里的 `colspan` 认出来）。2026-10-10 换成结构化之后，
 *    **加行加列 / 合并拆分 / 往格里放件 / 拖列宽**才成为可能。 */
export interface ICanvasTableEl extends ICanvasElBase, ICanvasBoxLayout, ICanvasRotatableEl {
  kind: 'table';
  /** 列数。**存一份**（不从 `grid` 现推）：空表也得有列宽可算，加列时也不必先造格子。 */
  cols: number;
  /** **每列宽的比例**（长度与列数对齐；不齐或没给 ⇒ 均分）。比例之和不必为 1，渲染时归一化。
   *
   *  ⚠️ 它是**整表那一份**（每一行都一样时的那一份）—— 要「某一行自己另有一套」看
   *  {@link ICanvasTableEl.colWByRow}。用户在画布上拖**某一格**的左右边框时，写的是那一份。 */
  colW?: number[];
  /** **每一行各自的列宽比例**（用户口径 2026-10-11：「只改选中的那一格，其它的被拉伸或被挤压」）。
   *
   *  形状：`colWByRow[r]` 是第 `r` 行的列宽比例，长度 === {@link ICanvasTableEl.cols}
   *  （与其他比例字段同一套规矩：只认比例、和不必为 1、渲染时各自按 `Σ` 归一）。
   *  ⚠️ **`undefined` = 这张表是规整的**（每一行都用整表那份 {@link ICanvasTableEl.colW}）——
   *  存量 `.ick` 里没有这个键 ⇒ **一个像素都不变**，两个出口的逐字节比对也不会红。
   *  🔴 **一旦出现，长度必须 === 行数**，且每一项都有效；插行/删行/拆表都要跟着维护
   *  （{@link addRow} / {@link removeRow} / `splitTableByRows`，与 `colW` 那一套是镜像）。
   *  不维护的症状是「插一行之后列宽整体错一位」，而屏幕上什么都不说。
   *
   *  ⚠️ **高那一轴没有对应物**：行是一条**横带**（同一行里所有格子一样高），所以拖格子的
   *  上下边框改的仍是整行（用户 2026-10-11 拍板「竖向保持整行」）—— Word 也是这个脾气，
   *  而且只有这样才能落进 DOCX/XLSX 的网格。 */
  colWByRow?: number[][];
  /** **每行高的比例**（用户口径 2026-10-10：「单元格宽高要支持设置占比行或列」）。
   *  **与 {@link ICanvasTableEl.colW} 完全对称**：长度必须 === 行数，不齐或没给 ⇒ 当「没设」，
   *  走从前那条「内容算底 + 把 `el.h` 多出来的那截按底的比例摊」。
   *
   *  ⚠️ 它只管**怎么分**，不管**总共多高**：总高仍是 `max(el.h, 内容高)`（
   *  {@link rowHeightsOf}），比例改不动「表比内容矮」这件事（那会让格里的件被裁）。
   *  ⚠️ 插行/删行时**跟着走**（{@link addRow} / {@link removeRow}，与 `addCol`/`removeCol`
   *  维护 `colW` 那一套是镜像）——不维护的话用户一插行比例就悄悄失效，而且什么都不报。
   *  ⚠️ 比例之和不必为 1，渲染时归一化；**每行还有个「不低于内容所需」的地板**。 */
  rowH?: number[];
  /** **整表的边框**（外框 / 内线）。`undefined` = **不画线** —— 存量 `.ick` 就是这一档
   *  （所以老文件逐字节不变）；**新插进来的表**由 `i-canvas-doc.ts` 预设成「网格」，
   *  面板也可以改回「无」。逐格要盖过它就写 {@link ICanvasCell.border}。 */
  border?: ICanvasTableBorder;
  /** **前几行是表头**（跨页时每页重画一遍）。缺省 0 = 没有表头。
   *  ⚠️ 跨页是**我们自己拆的**（拆成两张表，见 `i-canvas-table.ts` 的 `splitTableByRows`）——
   *  Word 的 `w:tblHeader` 在**浮动表**（`w:tblpPr`）上各版本行为不一致，指望不上。 */
  headRows?: number;
  /** 二维格子（`grid[r][c]`）。`null` = 被合并盖住。 */
  grid: (ICanvasCell | null)[][];
}

/** 图片。`src` 一律是 **data URL** —— 自包含 HTML 不许引外链（分享出去会挂） */
export interface ICanvasImageEl extends ICanvasElBase, ICanvasRotatableEl {
  kind: 'image';
  src: string;
}

/** 答案选项组。`items` 就是那几项，标号由渲染时按 `key` 画（A. / B. …） */
export interface ICanvasChoiceEl extends ICanvasElBase {
  kind: 'choice';
  items: { key: string; text: string }[];
  /** 横排（一行 A. B. C. D.）还是竖排（一列） */
  layout: 'row' | 'column';
  /** 选项外圈是圆括号还是方括号（试卷两种都常见） */
  bracket?: 'paren' | 'square';
}

/**
 * **涂卡区**（机读答题卡那一套）：题号 + 每题的若干涂点，或考号的那种 0-9 数字阵。
 *
 * 为什么单开一种而不是拿 `choice` 拼：答题卡上「涂点」是**要用户拿 2B 铅笔涂的方块**，
 * 与 `choice`（印出来的 A.（选项文字））是两件事；而且它要按**题号区间 × 每列几题**折列排，
 * 一个 `choice` 摆不出 100 道题那种阵列。
 *
 * ⚠️ 涂点的横竖尺寸都来自**框**（`w/h`）+ 题数，所以拖框就是整体缩放，不必再存一堆尺寸。
 */
export type ICanvasBubblesVariant = 'letters' | 'digits';
export interface ICanvasBubblesEl extends ICanvasElBase {
  kind: 'bubbles';
  /** `letters` = 选择题涂点（第 `from` 题到第 `to` 题）· `digits` = 考号涂点（0-9，共 `to` 位） */
  variant: ICanvasBubblesVariant;
  /** 起始题号（`letters`）/ 起始位（`digits` 恒 1） */
  from?: number;
  /** 结束题号 / 位数 */
  to?: number;
  /** `letters` 每题几个涂点（A B C D = 4）；`digits` 恒 10（0-9） */
  count?: number;
  /** 每列排几题（`letters`）/ 每行排几位（`digits`）—— 折列的节奏 */
  perColumn?: number;
  /** 涂点画成什么：方块 `box`（机读卡最常见）/ 圆圈 `circle` / 方括号 `bracket` */
  shape?: 'box' | 'circle' | 'bracket';
  /** 要不要在每题前面画题号（`digits` 不画） */
  showNumbers?: boolean;
}

/** 线条。**横竖由 `w/h` 谁大决定**，不另开一个字段 —— 两个真相源一定分家。 */
export interface ICanvasRuleEl extends ICanvasElBase {
  kind: 'rule';
  /** 线粗（px） */
  weight: number;
  dashed?: boolean;
  color?: string;
}

/**
 * **格线**：一块区域里**等距重复的线** —— 田字格、米字格、方格、四线三格、横线、坐标格。
 *
 * 为什么是一个元素 + 六个变体、不是六个元素：它们**本质是同一件事**（等距重复的线），
 * 只差「画的是一组还是两组、有没有辅助线」。幼儿园写字到高中数学函数图都要它，
 * 而它们共用同一套参数（几行几列、格子多大）与同一套渲染/导出（一张表格）。
 *
 * ⚠️ **格子尺寸由框与行列数推**（`w/cols`、`h/rows`），模型里不另存一份 —— 两个真相源一定分家。
 * 方形的四种（田字/米字/方格/坐标格）**恒取正方形**（格子不方就不叫方格了），
 * 于是框比格子大时**左侧/上侧对齐**、右边/下边留白。
 */
export type ICanvasGridVariant = 'tian' | 'mi' | 'square' | 'fourline' | 'ruled' | 'axis';
export interface ICanvasGridEl extends ICanvasElBase {
  kind: 'grid';
  /** `tian` 田字格 · `mi` 米字格 · `square` 方格 · `fourline` 四线三格 · `ruled` 横线 · `axis` 坐标格 */
  variant: ICanvasGridVariant;
  /** 列数（`fourline` / `ruled` 恒按 1 列算 —— 它们是一行一行的） */
  cols: number;
  /** 行数（`ruled` = 几条横线） */
  rows: number;
  color?: string;
  /** 线粗（px），缺省 1 */
  weight?: number;
}

/** **装订栏**：纸边那一条竖条 —— 竖排的字 + 一条虚线（密封线）+ **剪刀位**。
 *
 *  ⚠️ 三样的位置关系是**定死**的，不在模型里各存一份坐标：字竖向居中、虚线走框的**右边缘**
 *  （`border-right`）、剪刀骑在虚线的**两端**。存三份坐标 = 拖一下就要同时改三处，
 *  而对不齐的症状（剪刀离开线、字压到线上）**只在画出来之后**看得见。 */
export interface ICanvasBindingEl extends ICanvasElBase {
  kind: 'binding';
  /** 竖排下来的那行字（如「密 封 线 内 不 要 答 题」） */
  text: string;
  /** 那条虚线（密封线）画不画 */
  dashed?: boolean;
  /** **剪刀位**：线的两端各一个 ✂（试卷惯例，表示「沿这里裁/封」）。
   *  ⚠️ 它**不依赖** `dashed` —— 只留剪刀、不留线是允许的（两端各一个 ✂ 自己就说得清）。 */
  scissors?: boolean;
}

/** 一个框内部怎么排：`'stack'`（自由，各件保留自己的 `x`/`w`，只依次往下堆）
 *  / `'column'`（纵排，缺省）/ `'row'`（横排）。 */
export type ICanvasBlockLayout = 'stack' | 'column' | 'row';

/** **盒子里怎么排** —— 一个框内部那一套排布（**表格的每一格**用的就是它）。
 *
 *  🔴 这一套原样来自「容器」（用户口径 2026-10-10：「每格＝一个小容器」）：容器删了之后
 *  它一格不差地活在**格子里** —— 排版器（`i-canvas-flow.ts` 的 `layoutBox`）认的还是它。 */
export interface ICanvasBoxLayout {
  /** 里头的**段间距**（件与件之间，px）；不填吃页面设置里的那一个。
   *  ⚠️ 右栏那一行叫「段间距」—— 与页面版式卡里那个**同一个词、同一个 i18n 键**。 */
  gap?: number;
  /** 里头的**栏间距**（列与列之间，px）；不填吃 `gap`，再缺省吃页面的 `setup.colGap`。
   *  ⚠️ 与页面级 `setup.colGap`（右栏也叫「栏间距」）**故意同名**：同一件事。 */
  colGap?: number;
  /** 里头怎么排。**缺省 `'column'`**（纵排 + 撑满）——
   *  用户口径 2026-10-10：「不管老卷」，所以新行为就是缺省行为，不为兼容把缺省钉在旧路上。
   *  `'stack'`（右栏叫「自由」）留作**显式**的一档：各件保留自己的 `w` 与 `x`，只依次往下堆。 */
  layout?: ICanvasBlockLayout;
  /** **均分成几列**（≥1，缺省 1，**不设上限** —— 用户口径「列数不限」）。
   *  `'stack'`（自由）时不生效：那一档各件保留自己的 `x`。 */
  cols?: number;
  /** **水平对齐**（右栏那一行就叫「水平对齐」，见 {@link ICanvasFlowAlign}）。
   *
   *  🔴 **它在两层里是两件事**（2026-10-11 分开的，别再当成一个口径）：
   *   · **页面级**（{@link ICanvasPageSetup.align}）：⚠️ **已退役（2026-10-12）**，这一段留着
   *     只为讲清它当年是什么 —— 页面恒自由，没有「格」可对齐，`PackFrame.align` 页面不给这一位。
   *     从前它管的是：纵排时每一行靠哪边、独占一行的件要不要拉成整格宽；横排时每件在槽里靠哪边。
   *     ⚠️ 它**从来不管**「各件保留自己的 `x`」—— 那是页面级「排布」那一维的事，同日一起退役。
   *   · **格子这一层**（{@link ICanvasCell.align}）：用户口径 2026-10-11「水平对齐不生效…
   *     按 Word 那套：**排格里的字**」—— 它只管**格里的字靠哪边**（左/中/右），
   *     件照旧**铺满整格宽**（`'撑满'` 那一档因此从面板上撤了）。判据与导出的 Word
   *     **同一句**：`i-canvas-docx.ts` 的 `cellJcOf` → `w:jc`；画布那一侧由
   *     `i-canvas-table.ts` 的 `cellAlignOf` 一处解析、`i-canvas-html.ts` 落成 `text-align`。
   *     存量 `.ick` 里的 `'stretch'` **视同没设**（画出来就是左对齐 = 从前那个样子）。
   *  🔴 它**不再是**「交叉轴对齐」：横排那一档的**纵向**落位 2026-10-10 起归格子自己的
   *  {@link ICanvasCell.valign} 管（用户口径「水平与垂直两个对齐各编各的」）——
   *  同一个字段按「排布」变意思是这一族最难讲清的一处，所以这里写死：`align` = 横向。 */
  align?: ICanvasFlowAlign;
  /** **内边距**（px，四边相同）。缺省 0。 */
  pad?: number;
}

/** **形状**：像 Word 那样的基础形状 —— 画流程、圈重点、做强调框与答题框、画几何图。
 *
 *  🔴 2026-10-13 第一百二十八轮**整族重做**（用户口径「添加形状类别的组件：像 word 那样的
 *  基础形状，右侧要配置不同参数样式」）：变体表从 6 种扩到 **24 种**，并按小类分五组
 *  （线条 / 基本形状 / 箭头 / 标注 / 流程，见 `lib/i-canvas-shape.ts` 的 `SHAPE_DEFS`）。
 *  ⚠️ 老那三种写法（`note` 强调框 / `arrow` 字形箭头）**就此不在册**：盘上 319 份 `.ick`
 *  一份都没用过形状（2026-10-13 实测），所以这一族**没有存量数据**要照顾。
 *  ⚠️ 变体名的选取口径：**尽量照抄 DrawingML 的预置几何名**（`rect` / `roundRect` / `ellipse`
 *  / `triangle` / `rightArrow` / `wedgeRectCallout` / `flowChartProcess` …）—— Word 出口那一侧
 *  一个变体就是一句 `a:prstGeom@prst`，两边名字对得上，谁也不必再维护一张对照表
 *  （几处例外：`round`＝`roundRect`、`star`＝`star<角数>`、`line*`＝`line`，见该文件的 `preset`）。
 *  ⚠️ 与当初「落不下去的变体不加」同一条口径：每一种都得能落到 **Word 与 Excel 两个出口**上。 */
export type ICanvasShapeVariant =
  // 线条
  | 'line'
  | 'lineArrow'
  | 'lineDouble'
  | 'elbow'
  // 基本形状
  | 'rect'
  | 'round'
  | 'ellipse'
  | 'triangle'
  | 'rtTriangle'
  | 'diamond'
  | 'parallelogram'
  | 'trapezoid'
  | 'hexagon'
  | 'star'
  // 箭头
  | 'rightArrow'
  | 'leftArrow'
  | 'upArrow'
  | 'downArrow'
  | 'leftRightArrow'
  // 标注
  | 'wedgeRectCallout'
  | 'wedgeEllipseCallout'
  // 流程
  | 'flowChartProcess'
  | 'flowChartDecision'
  | 'flowChartData';

/** 描边线型（Word「形状轮廓 → 粗细/虚线」那一行）。`none` = 不要框线。
 *  ⚠️ `double` 不是 `a:prstDash` 的一档，是**复合线**（`a:ln@cmpd="dbl"`）—— 见 {@link ICanvasShapeEl.lineStyle}。 */
export type ICanvasShapeLineStyle = 'solid' | 'dash' | 'dot' | 'double' | 'none';

/** 标注的**尾巴指向**（八个方位；`bl` 即 Word 自带那个缺省朝向）。 */
export type ICanvasShapeTail = 'tl' | 't' | 'tr' | 'r' | 'br' | 'b' | 'bl' | 'l';

export interface ICanvasShapeEl extends ICanvasElBase, ICanvasRotatableEl {
  kind: 'shape';
  variant: ICanvasShapeVariant;
  /** 形状里那句话（强调框「注意」、答题框之类；不写就是纯图形） */
  text?: string;
  /** 底色。不填 = **无填充**（只要框线那种） */
  fill?: string;
  /** 描边色 */
  color?: string;
  /** 描边线宽 px */
  weight?: number;
  /** 老写法（实线/虚线两档）。**读得懂、不再写**：统一走 {@link ICanvasShapeEl.lineStyle}
   *  （`lineStyleOf` 是唯一那一处回读 —— 老文件里的 `dashed` 照样画得对）。 */
  dashed?: boolean;
  /** 线型，缺省 `solid`（见 {@link ICanvasShapeLineStyle}） */
  lineStyle?: ICanvasShapeLineStyle;
  /** **圆角半径**：占**短边**的百分比 0–50（`round` 用）。
   *  缺省 17 ≈ Word 圆角矩形自带那个 `adj=16667`（16667/1000 × 短边 /100）。 */
  radius?: number;
  /** **星形角数** 4 / 5 / 6 / 8（`star` 用），缺省 5 —— 落成 DrawingML 的 `star4…star8`。 */
  points?: number;
  /** **标注的尾巴指向**，缺省 `bl`（见 {@link ICanvasShapeTail}）。 */
  tail?: ICanvasShapeTail;
  /** 尾巴伸出去多远：以**半个框**为一档的百分比，缺省 150（150 ⇒ 尾巴尖在框外半个框处）。
   *  ⚠️ 与 `tail` 合成 DrawingML 那两个调节值 `adj1`/`adj2`，**画布与 Word 用同一份数字**
   *  （`shapeAdjOf`）—— 所以两边尾巴指向必然一致。 */
  tailLen?: number;
  /** 起始端画箭头（线条族） */
  head?: boolean;
  /** 末端画箭头（线条族；`lineArrow` / `lineDouble` 插出来就带） */
  tailEnd?: boolean;
  /** 箭头大小：百分比，缺省 100 —— 画布按它缩放箭头，Word 那一侧映射到 `sm`/`med`/`lg`
   *  （DrawingML 只有这三档，映射表见 `canvas_docx.py` 的 `_arrow_size`）。 */
  arrowSize?: number;
  /** 框内文字字号 px，缺省 14 */
  textSize?: number;
  /** 框内文字颜色，缺省 `#333333` */
  textColor?: string;
  /** 框内文字居中方式，缺省 `center`（Word 形状里的字也默认居中） */
  textAlign?: 'left' | 'center' | 'right';
  /** **不透明度** 0~1，缺省 1（＝不写这一位）。
   *  ⚠️ 与 {@link ICanvasWatermarkEl.opacity} 同一条口径（都是 0~1）；作用范围**只有图形那一层**
   *  —— 框里的字不掉透明度（Word 那边 `a:alpha` 也是只挂在填充/描边上）。 */
  opacity?: number;
}

/** **页码**：自动写当前页 —— 数字由**渲染那一刻**填（模型里不存，存了就页一动全错）。
 *
 *  ⚠️ 也正因为这样：`elementHtml(el, ctx)` 要拿到「第几页 / 共几页」，
 *  两个调用方（`renderModel` 与编辑器）都得把 ctx 带上。 */
export type ICanvasPageNumFormat = 'n' | 'n-of-m' | 'dash';

export interface ICanvasPageNumEl extends ICanvasElBase {
  kind: 'pagenum';
  format: ICanvasPageNumFormat;
  align?: ICanvasAlign;
}

/** **水印**：斜排的浅色大字（绝密 / 内部资料 / 样张）。 */
export interface ICanvasWatermarkEl extends ICanvasElBase {
  kind: 'watermark';
  text: string;
  /** 角度（度），默认 -30 */
  angle?: number;
  /** 不透明度 0~1，默认 0.12 */
  opacity?: number;
  /** 字号 px，默认 48 */
  size?: number;
}

/** **占位件**（2026-10-16 用户：「添加一个类似 irt 的点位组件」→ 追问确认＝**占位组件**，
 *  对应报表那边的 `spacer`）：**一个字段都没有**，产物里**什么都不画**，只是**占住那块版面**。
 *  画布上可以拖角改大小、可以拖到别处；导出时**跳过**（不画任何东西，但别的件的位置照旧是算好的
 *  ⇒ 那块地方自然空着）。
 *
 *  ⚠️ 它**必须参与纵排**（`drawsNothing` 对它返回 `false`，走 `default` 那一支 ✓）：不参与的话
 *  「占位」就没有意义了（它占的位置正是它存在的理由 ✗）。
 *  ⚠️ 与报表那边同一条口径：**协议字段一个都不加** —— 想让它可见/带字，那是「文字件」的事。 */
export interface ICanvasSpacerEl extends ICanvasElBase {
  kind: 'spacer';
}

export type ICanvasEl =
  | ICanvasSpacerEl
  | ICanvasTextEl
  | ICanvasFormulaEl
  | ICanvasFillEl
  | ICanvasTableEl
  | ICanvasImageEl
  | ICanvasChoiceEl
  | ICanvasBubblesEl
  | ICanvasRuleEl
  | ICanvasGridEl
  | ICanvasBindingEl
  | ICanvasShapeEl
  | ICanvasPageNumEl
  | ICanvasWatermarkEl;

/** 模型岛的版本号。**形状一变就升它**，读的时候按它分诊（`migrateCanvasModel`）。
 *
 *  - **1**：最初那一版
 *  - **2**（2026-10-10）：表格从「一段 `<table>` HTML」变成**结构化的格子**（`grid` + 边框 +
 *    列宽比例，见 {@link ICanvasTableEl}）。读盘时 `migrateCanvasModel` 会把 v1 的
 *    `html` 拆成格子，拆完版本号才写回 2 —— **老文件照旧打得开**。
 *    ⚠️ 拆是**单向**的（HTML → 格子），因为格子能表达 HTML 表达不了的东西（格里放件、拖列宽）。
 *  - **3**（2026-10-11）：**页面的「左」拆成两件事**（用户口径：「版式的左对齐不生效」）。
 *    不分栏的页面上 `align: 'start'` 从前等于「各件保留自己的 `x`」—— 于是点「左」什么都不动；
 *    这一版把那份语义搬进 `setup.layout: 'stack'`（右栏叫「自由」），
 *    `align: 'start'` 回归「真贴版心左缘」。`migrateCanvasModel` 把**不分栏的页面**上
 *    写过的 `align: 'start'` 搬成 `layout: 'stack'`（**版面一个像素不变**）。
 *    ⚠️ 分栏的页面**不动**：那一档从前的算法是「收进栏内」（不是「一格不动」），
 *    新口径里它的意思是「贴栏左缘」—— 与「左/中/右 三档从此一视同仁」是同一条，见 v3 迁移注。
 *  - **4**（2026-10-11）：**「自动纵排」那颗开关与「版式」卡的「排布」那一行一起撤掉**
 *    （用户口径：「版式中删除排布，直接自由；删除自动纵排开关，直接纵排」）——
 *    缺省那一档成了唯一那一档：`setup.flow: true`（纵排）＋每页 `layout: 'stack'`（自由）。
 *    `migrateCanvasModel` 的 v4 那一趟把它们写进盘上的老卷子；**分栏的页面照旧不动**
 *    （自由与分栏互斥，理由与 v3 同一条）。`align` 一个字节不擦。
 *  - **5**（2026-10-12）：**文字链从此是「有向的」**（用户口径：「文字组件不要自动流到下一页，
 *    默认超出后截断，可以通过多个文字组件建立连通的关系实现流动」＋「按拖拽方向」）——
 *    加了 {@link ICanvasTextEl.contNext}（这一件的字接着流进谁），
 *    而 `contOf` 降级成**派生的回指针**（由 `relinkOf` 统一重写）。
 *    🔴 **必须迁**：老文件里只有 `contOf`、**没有 `contNext`** ⇒ 不迁就是**断链** ——
 *    当年由 `splitForColumns` 切出来的每一件都成了孤件，屏幕上那段字散成几块。
 *    `migrateCanvasModel` 按 `contOf` 分组、组内按**空间阅读序**补出 `contNext`（见那边的 v5 注）。
 *    ⚠️ **v5 里另有一位纯新增的 `breakBefore`**（同一轮的**第二期**，2026-10-12：页面的「不连续」）——
 *    可选位、缺省即「连续」，**盘上没有任何东西要改写** ⇒ 不为它加迁移 helper、**版本号也不再抬**
 *    （抬了只会让老文件白跑一趟）。见 {@link ICanvasElBase.breakBefore} 与 `i-canvas-flow.ts` 的
 *    `segmentsOf` / `packAcrossSegments`。 */
export const I_CANVAS_MODEL_VERSION = 5;

/** 一份画布的**全部内容**：纸张设置 + 页数 + 元素。 */
export interface ICanvasDocModel {
  version: number;
  /** **文档默认**（第 1 页就是它）。后面每一页都从它起算、再逐页叠加 `pageSetups` */
  setup: ICanvasPageSetup;
  /** **每页自己的设置**（下标 = 页号，`null`/缺项 = **跟随上一页**）。
   *
   *  用户口径 2026-10-08：「每页默认和前一页设置一样，可以单独对页面进行设置」——
   *  所以这是**链式**的：第 3 页没写就跟第 2 页、第 2 页没写就跟第 1 页。
   *  ⚠️ 存的是**差量**（只写这一页改掉的那几格），所以第 1 页后来改了、没覆盖过的后面几页跟着变 ✓。
   *  ⚠️ 第 1 页**永远不写这里**：它就是 `setup` 本身（改它 = 改整份的默认）。 */
  pageSetups?: (Partial<ICanvasPageSetup> | null)[];
  /** 页数（≥1）。删到最后一页也不许是 0 —— 没有页的画布画不出来 */
  pages: number;
  elements: ICanvasEl[];
}

/** 元素库那一条的说明：**摆在哪、叫什么叫、插进去默认多大**。
 *
 *  ⚠️ **默认尺寸不是随手挑的**：文字块按「A4 版心宽（682）的六成」给，
 *  这样插进去以后左右还能各拖一点；填空给一个真实的横线长度；线条默认横贯版心。
 *  挑得离谱的症状是「插进去一个东西，得先拖三下才能用」。 */
export interface ICanvasElSpec {
  /** 语言包键（`icanvas.el.<kind>`），取不到时用 `fallback` */
  fallback: string;
  /** 插进画布的默认尺寸（px @96dpi） */
  size: { w: number; h: number };
}

/** 元素库的登记表。**加一种元素只动这一处 + 渲染那两处**（`i-canvas-html.ts` 与编辑器的元素体）。
 *
 *  ⚠️ 写成 `Record<ICanvasElKind, …>` 是故意的：`I_CANVAS_EL_KINDS` 里加一项而这里没补，
 *  **编译期就过不去** —— 与 `artifact-kinds.ts` / `FileKindIcon` 是同一个路数。 */
export const I_CANVAS_EL_SPECS: Record<ICanvasElKind, ICanvasElSpec> = {
  text: { fallback: '文字', size: { w: 400, h: 40 } },
  formula: { fallback: '公式', size: { w: 240, h: 48 } },
  fill: { fallback: '填空', size: { w: 120, h: 28 } },
  table: { fallback: '表格', size: { w: 420, h: 120 } },
  image: { fallback: '图片', size: { w: 240, h: 180 } },
  choice: { fallback: '选项组', size: { w: 420, h: 30 } },
  bubbles: { fallback: '涂卡区', size: { w: 420, h: 200 } },
  rule: { fallback: '线条', size: { w: 400, h: 2 } },
  grid: { fallback: '格线', size: { w: 400, h: 200 } },
  binding: { fallback: '装订栏', size: { w: 40, h: 600 } },
  shape: { fallback: '形状', size: { w: 240, h: 120 } },
  pagenum: { fallback: '页码', size: { w: 200, h: 28 } },
  // 占位件：默认给一块**看得见的空**（60 高 ≈ 一行半），拖角就能改
  spacer: { fallback: '占位', size: { w: 200, h: 60 } },
  watermark: { fallback: '水印', size: { w: 600, h: 120 } },
};

/** 文字档位 → 字号（px）。**与识别那条链的 `FONT_PX` 同数**：
 *  两条链各写一份的话，「识别出来的标题」与「手插的标题」会差一号字。 */
export const I_CANVAS_FONT_PX: Record<ICanvasTextTier, number> = { title: 21, subhead: 17, body: 14, note: 12 };

/** 档位顺序（属性面板上的下拉就是这个顺序） */
export const I_CANVAS_TIER_ORDER: readonly ICanvasTextTier[] = ['title', 'subhead', 'body', 'note'];

/** **一个文字件实际用的字号（px）**：`size`（自由字号）优先，没给才查档位表。
 *
 *  🔴 **这是全仓唯一一处「文字件的字号是多少」** —— 渲染（`elementHtml` 的 `font-size`）、
 *  量字（`i-canvas-text-flow.ts` 三个入口）、面板上那行超出读数、Word 出口全走它。
 *  各算一份的那一天，屏幕上排出来的行与量出来的行**当场分家**：量多了字被
 *  `.blk` 的 `overflow:hidden` 裁掉（不报错），量少了框底留一条缝。
 *
 *  ⚠️ 与页眉页脚那一份（`hfSizeOf`）**同一个口径**（`size` 优先、认不出就回落、上限 120），
 *  但**不共用同一个函数**：那边还要多认一个「所在块的档位」（`blockTier`），
 *  文字件没有那一层。两处都短，各自写清楚比硬凑一个多参数的强。
 *  ⚠️ 认不出 / 非正数 / 没填 ⇒ **老口径**（档位表；档位也认不出就 `body`）——
 *  存量 `.ick` 渲染出来一个像素都不变。 */
export function textSizeOf(el: { size?: number; tier?: ICanvasTextTier }): number {
  const base = I_CANVAS_FONT_PX[(el.tier ?? 'body') as ICanvasTextTier] ?? I_CANVAS_FONT_PX.body;
  const n = Number(el.size);
  return Number.isFinite(n) && n > 0 ? Math.min(200, Math.round(n)) : base;
}

/** **段相关那三样的归一值**（{@link ICanvasTextEl.para} / `.indentLeft` / `.indent` / `.hang`）。
 *
 *  `null` ＝ **一样都没开** ⇒ 调用方走老那条路（渲染一个字节不多、量字逐位不变）。
 *  非正数 / `NaN` / 缺省一律当 0（面板清空是**删键**，但手工改过的岛里什么都可能有）；
 *  ⚠️ 只有 `indent` 允许负数（转换层用它表达「首行比悬挂基线更靠左」），
 *  归一后由 {@link indentFlowOf} 兜住「首行不能跑到框外」。
 *
 *  🔴 **住在这一层**（不在 `i-canvas-text-flow.ts` 里）：量字那一层与**渲染**那一层都要认它，
 *  而 `i-canvas-html.ts` 不 import 量字那一层（`i-canvas-text-flow.ts` 反过来 import 了
 *  好几个更上层的模块 —— 把那一位搬过来就成环，而这个仓里 lib 成环过一次、症状是整页白屏）。
 *  它只吃三个数的形状 ⇒ `ICanvasTypo` 与 `ICanvasTextEl` 两个都喂得进来。 */
export function indentFlowOf(v?: { indentLeft?: number; indentRight?: number; indent?: number; hang?: number } | null): {
  /** 所有行的左缩进（字）—— 首行也含 */
  left: number;
  /** 首行相对 `left` 的偏移（字）—— 负数＝悬挂 */
  first: number;
  /** 右缩进（字）—— 所有行右边留出的量 */
  right: number;
} {
  const indentLeft = v?.indentLeft && v.indentLeft > 0 ? v.indentLeft : 0;
  const indentRight = v?.indentRight && v.indentRight > 0 ? v.indentRight : 0;
  const hang = v?.hang && v.hang > 0 ? v.hang : 0;
  const indent = Number.isFinite(Number(v?.indent)) ? Number(v?.indent) : 0;
  const left = indentLeft + hang;
  // **与 Word 的 `w:ind` 同一句**（用户口径 2026-10-19「以 Word 为准」）：
  // 只给 hang ⇒ 首行停在左缩进、其余行让 hang；hang + indent ⇒ 首行再让 indent。
  const first = hang > 0 ? (indent > 0 ? indent : -hang) : indent;
  // 首行起点 = left + first ≥ 0：负首行只有挂了左缩进/悬挂才成立，别让它跑到框外
  const safe = first < 0 && left + first < 0 ? { left: -first, first } : { left, first };
  return { ...safe, right: indentRight };
}

/** **第 `index` 段的缩进**（0 起）：整件级那三位 + `paraIndent[index]` 的覆盖。
 *  ⚠️ 覆盖是**绝对值**（不是叠加），这样「只缩选项行」可以直接写目标位置。 */
export function paragraphIndentOf(
  v?: { indentLeft?: number; indentRight?: number; indent?: number; hang?: number; paraIndent?: Record<number, ICanvasParaIndent> } | null,
  index = 0,
): { left: number; first: number; right: number } {
  const base = indentFlowOf(v);
  const o = v?.paraIndent?.[index];
  if (!o) return base;
  return {
    left: o.left ?? base.left,
    first: o.first ?? base.first,
    right: o.right ?? base.right,
  };
}

export function paraFlowOf(v: { para?: number; indentLeft?: number; indentRight?: number; indent?: number; hang?: number; paraIndent?: Record<number, ICanvasParaIndent>; tabSize?: number; tabStops?: number[] }): {
  para: number;
  left: number;
  first: number;
  right: number;
} | null {
  const para = v.para && v.para > 0 ? v.para : 0;
  const { left, first, right } = indentFlowOf(v);
  const hasParaIndent = !!v.paraIndent && Object.keys(v.paraIndent).length > 0;
  const hasTab = (!!v.tabSize && v.tabSize > 0) || (v.tabStops?.length ?? 0) > 0;
  return para || left || first || right || hasParaIndent || hasTab ? { para, left, first, right } : null;
}

/** 页边距的四边顺序（属性面板与几何那份共用一个顺序，别各排各的） */
export type { ICanvasFlowAlign, ICanvasMargin, ICanvasPageSetup };
