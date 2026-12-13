/** 元素库磁贴上那枚小图标：**每种元素一个手绘字形**，一张 24×24 的网格。
 *
 *  为什么不找一套通用图标集：这 13 种里有一半（涂卡区、格线、装订栏、题目块、填空）在通用
 *  图标集里根本没有对应物，凑一套的结果是「题目块与表格长得一模一样」——而磁贴正是靠图标被
 *  认出来的。字形只求**一眼分得开**，不求形似。做法与刻度逐条对着 `ChartTypeIcon` 抄
 *  （同一个 viewBox、同一档描边、同一套 `SOLID`/`DIM`/`HALF`），因为这两块面板在屏幕上就
 *  挨着看——用户口径 2026-10-09：「ick组件改成和irt一样的」。
 *
 *  **颜色：一档一个色相**（`EL_CATEGORY_COLOR`），于是不用读名字也能看出左边那三组是什么；
 *  同一个字形里的深浅（`DIM`/`HALF`）只是「另一部分」，不是第二种颜色。`elIconColor` 同时是
 *  「这一格悬停提示的底色」那唯一一处口径（用户口径 2026-10-09：「多彩文字提示，颜色配置和
 *  图标一样」）——`ICanvasPalette` 的 `tipColor` 取的就是它，两处各写一张表的话改色时必漏一处。
 *
 *  ⚠️ `GLYPHS` 写成 `Record<ICanvasElKind, …>`：模型里加一种元素而这里没表态，编译期当场报
 *  缺键——正是 `ChartTypeIcon` 与 `CHART_NEEDS` 用的那个手法。**`formula` 也在里面**，即使
 *  元素库里不给它（见 `i-canvas-kind-profile.ts`：公式已并入文字）：老文件里的公式元素照样
 *  画得出来，哪天入口回来时这个字形已经在等着了。
 */
import type { ReactNode } from 'react'
import type { ICanvasElKind, ICanvasShapeVariant } from '../lib/i-canvas-model'
import { shapeArrowsOf, shapeDefOf, shapeSvgBody } from '../lib/i-canvas-shape'

/** 元素库分几档、每档叫什么，**不在这里**（名字要翻，见 `icanvas.lib.group.*`）；这里只管
 *  「哪一件归哪一档」与「那一档是什么颜色」。 */
export type ICanvasElCat = 'content' | 'shape' | 'answer' | 'layout'

/** 四档的**顺序**（用户口径 2026-10-09：内容 / 作答 / 版面；2026-10-13 第一百二十八轮
 *  「添加形状类别」在「内容」后面插进 **形状** 一档）——`ICanvasPalette` 按它排分组。
 *  ⚠️ **2026-10-12 起「作答」「版面」两档一件都不给**（用户口径：「删除组件中的作答和版面相关
 *  内容」，名单那一处见 `lib/i-canvas-kind-profile.ts`）⇒ 元素库今天是「内容 + 形状」两组
 *  （`ICanvasPalette` 那句 `.filter((g) => g.rows.length > 0)` 把空组收起）。
 *  那两档本身**不删**：下面那张 `EL_CATEGORY` 是 `Record<ICanvasElKind, …>`，而模型里
 *  那九种元素（老文件、AI 产出的）一个都没少，它们的档位与配色照旧得有出处。 */
// 🔴 **顺序即元素库里那几组的先后**（用户口径 2026-10-16：「组件中把版面移到内容下方」）——
//    「版式」那一组紧挨着「内容」，不摆到最末。加了占位件之后它才有行（空组会被收起）。
export const EL_CATEGORIES: readonly ICanvasElCat[] = ['content', 'layout', 'shape', 'answer']

/** 一件元素归哪一档。🔴 **分组只有这一个真相源**：`ICanvasPalette` 拿它分堆，不另写一张表
 *  ——两张表迟早会对不上，而症状只是「某个元素跑到了别的组里」，谁也不会发现。 */
export const EL_CATEGORY: Record<ICanvasElKind, ICanvasElCat> = {
  // 占位件（2026-10-16）：**版式**那一档 —— 它不装内容、只在版面上占一块地方
  spacer: 'layout',
  // 内容：卷面上那些「装东西」的
  text: 'content',
  formula: 'content',
  table: 'content',
  image: 'content',
  // 形状：像 Word 那样的基础形状（第一百二十八轮回来的一档，一族 24 格）
  shape: 'shape',
  // 作答：学生要动笔的地方
  fill: 'answer',
  choice: 'answer',
  bubbles: 'answer',
  // 版面：纸上的线与框，不承载内容
  rule: 'layout',
  grid: 'layout',
  binding: 'layout',
  pagenum: 'layout',
  watermark: 'layout',
}

/** 每档一个色相。内容蓝（与这一族右栏那枚标题图标同色）、形状橙、作答绿、版面紫——四色在色环上
 *  隔得开，排成一列时一眼能分出段。 */
export const EL_CATEGORY_COLOR: Record<ICanvasElCat, string> = {
  content: '#1677ff',
  shape: '#fa8c16',
  answer: '#52c41a',
  layout: '#722ed1',
}

/** 这枚图标该是什么颜色。**导出**是因为它同时是「这一格的悬停底色」那唯一一处口径
 *  （与 `ChartTypeIcon.iconColor` 同一条理由，见文件头）。 */
export function elIconColor(kind: ICanvasElKind): string {
  return EL_CATEGORY_COLOR[EL_CATEGORY[kind]]
}

/** 半透明那几档：同一块图标里区分「另一部分」用，不是配色。 */
const DIM = 0.32
const HALF = 0.6
/** 填入色块时的公共属性——描边字形的属性在 `<svg>` 上统一给。 */
const SOLID = { fill: 'currentColor', stroke: 'none' } as const

const GLYPHS: Record<ICanvasElKind, ReactNode> = {
  // 占位件：一个**虚线框**（与报表那边 `spacer` 那颗图标一个读法：这地方是空的、占着）
  spacer: (
    <>
      <rect x={4} y={7} width={16} height={10} rx={2} strokeDasharray="3 2.4" opacity={HALF} />
    </>
  ),
  // 文字：一段话 —— 头一行重、后面几行轻。与 `ChartTypeIcon` 的 `text` 同一个读法。
  text: (
    <>
      <path d="M4.4 6.2h15.2" strokeWidth={2.6} />
      <path d="M4.4 11.2h15.2M4.4 15.4h15.2M4.4 19.6h8.6" opacity={HALF} />
    </>
  ),
  // 公式：一根根号（带那条长长的横梁）。元素库里今天不给它，字形先备着（见文件头）。
  formula: (
    <>
      <path d="M3.8 13.2h2.6l2.8 5.6L13.8 5.8h6.4" />
      <path d="M9.6 10.4h9.2" opacity={HALF} />
    </>
  ),
  // 填空：一句话中间空出来那截 —— 两边是点到为止的淡笔画，中间那条才是要填的横线。
  fill: (
    <>
      <path d="M3.2 15.6h4.4M16.4 15.6h4.4" opacity={HALF} />
      <path d="M8.8 15h6.4" strokeWidth={2.6} />
    </>
  ),
  // 表格：一只框 + 一条表头分隔线 + 两道**竖**列线。与 `grid`（田字格）、`block`（框里是横排的
  // 字）一眼分得开：这里的线是竖的、而且顶上那条横线把表头划了出来。
  table: (
    <>
      <rect x="3" y="4.6" width="18" height="14.8" rx="2" />
      <path d="M3 9.2h18" opacity={0.7} />
      <path d="M9.6 9.2v10.2M15.4 9.2v10.2" opacity={HALF} />
    </>
  ),
  // 图片：一只相框 + 里面那道山脊与太阳 = 「一张图」。框线画实（不半透明）：图片块的四条边
  // 就是画布上能被看见的那四条。
  image: (
    <>
      <rect x="3" y="4.6" width="18" height="14.8" rx="2.2" />
      <path d="M4.6 17.2 9.2 11.4l3.6 4.6 2.6-3 3.8 4.2" opacity={HALF} />
      <circle cx="15.8" cy="8.6" r="1.7" {...SOLID} />
    </>
  ),
  // 选项组：两道小题，每道前面一颗圈 —— **第一颗填实** = 「这里是要选的」，光两颗空心圈读起来
  // 只是一张清单。
  choice: (
    <>
      <circle cx="6.2" cy="8.4" r="2.6" {...SOLID} />
      <path d="M11.4 8.4h9" opacity={HALF} />
      <circle cx="6.2" cy="15.6" r="2.6" />
      <path d="M11.4 15.6h9" opacity={HALF} />
    </>
  ),
  // 涂卡区：一片椭圆形涂点（两列三行），零星几颗是填过的。**椭圆而不是圆**：答题卡上的框格
  // 本来就是扁的，圆点看起来像一张点阵。
  bubbles: (
    <>
      <ellipse cx="8.4" cy="6.6" rx="2.5" ry="1.8" />
      <ellipse cx="15.6" cy="6.6" rx="2.5" ry="1.8" {...SOLID} />
      <ellipse cx="8.4" cy="12" rx="2.5" ry="1.8" {...SOLID} />
      <ellipse cx="15.6" cy="12" rx="2.5" ry="1.8" />
      <ellipse cx="8.4" cy="17.4" rx="2.5" ry="1.8" />
      <ellipse cx="15.6" cy="17.4" rx="2.5" ry="1.8" {...SOLID} />
    </>
  ),
  // 线条：一条线 + 两端的短竖（像一条标注线）。单画一条线太素，与 `rule` 在别处的用法对不上。
  rule: (
    <>
      <path d="M3.6 12h16.8" strokeWidth={2.2} />
      <path d="M3.6 9.4v5.2M20.4 9.4v5.2" opacity={HALF} />
    </>
  ),
  // 格线：一只**田字格** —— 与 `table` 的差别正在这里：那是多格的表格线，这是一格里的十字，
  // 而且中间那个十字**是虚线**（格线是给人写字用的辅助线，不是内容）。
  grid: (
    <>
      <rect x="4.4" y="4.4" width="15.2" height="15.2" rx="1.6" />
      <path d="M12 4.4v15.2M4.4 12h15.2" strokeDasharray="2.8 2.4" opacity={HALF} />
    </>
  ),
  // 装订栏：右边一条**竖虚线**（装订线的位置）+ 左边几行字 = 「页边那一条」。
  binding: (
    <>
      <path d="M17.6 3.6v16.8" strokeDasharray="3 2.6" opacity={0.7} />
      <path d="M4.6 7.2h8.8M4.6 12h8.8M4.6 16.8h5.6" opacity={HALF} />
    </>
  ),
  // 形状：一只圆角方 + 一个圆，并排。**并排不重叠**：两个空心字形叠在一起，交叉处会多出一堆
  // 线，看着像画坏了。
  // ⚠️ 第一百二十八轮起元素库里**这一枚字形不再露面**：形状那一档一格一种形状，
  //    用的是 `ICanvasShapeIcon`（画布同一套几何）。留在这儿是因为 `GLYPHS` 是
  //    `Record<ICanvasElKind, …>`（编译期要求每种都表态），且它仍是「形状」这一类
  //    在别处（比如文档里）的统称字形。
  shape: (
    <>
      <rect x="3.2" y="7.6" width="9" height="8.8" rx="2" />
      <circle cx="16.6" cy="12" r="4.8" />
    </>
  ),
  // 页码：一页纸（右上角折起来）+ 底下那条短短的字 —— 页码就长在纸的那个位置。
  pagenum: (
    <>
      <path d="M6 3.4h7.6L18.4 8v12.6H6z" />
      <path d="M13.6 3.4V8h4.8" opacity={HALF} />
      <path d="M9.6 16.6h4.8" strokeWidth={2.2} />
    </>
  ),
  // 水印：一页纸 + 上面一枚**斜着的淡字**（旋转的十字块 = 一个字的样子）。斜是水印在纸上的
  // 常态，不斜的话与别的那几枚带框的字形分不开；而这枚用**最淡的那一档**（`DIM`）——水印本来
  // 就该是「几乎看不见，但一直在那儿」。
  watermark: (
    <>
      <rect x="3.6" y="4.8" width="16.8" height="14.4" rx="2" />
      <g transform="rotate(-20 12 12)" opacity={DIM}>
        <path d="M8.6 8.8h6.8M8.6 15.2h6.8M12 8.8v6.4M9.4 12h5.2" />
      </g>
    </>
  ),
}

/** 磁贴上那枚图标。`size` 按磁贴的排版给（`TilePalette.ICON_W`），字形本身不随尺寸变粗变细
 *  （描边是绝对值）。 */
export function ICanvasElIcon({ kind, size = 22 }: { kind: ICanvasElKind; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
      style={{ display: 'block', color: elIconColor(kind) }}
    >
      {GLYPHS[kind]}
    </svg>
  )
}

/** **形状那一档**的磁贴图标：一格一种形状（用户口径 2026-10-13 第一百二十八轮
 *  「一组磁贴、一种形状一格」）。
 *
 *  🔴 **与画布用的是同一个几何函数**（`shapeSvgBody`）：磁贴上长什么样，点下去就是什么样
 *  —— 24 枚形状要是另画一套简笔画，迟早会出现「磁贴上是个箭头、画布上是个梯形」。
 *  ⚠️ **线宽与箭头要按缩放补回来**：viewBox 是那一档的**缺省尺寸**（240×120 之类），而磁贴
 *  只有 22 px 见方（`xMidYMid meet` ⇒ 缩放 = `size / max(w,h)`）—— 照搬 1.7 px 会缩成 0.15 px，
 *  屏幕上就是一枚空磁贴。所以线宽取 `1.7 / 缩放`（viewBox 单位），箭头长度同理。
 *  ⚠️ `dangerouslySetInnerHTML`：几何那一层吐的是**字符串**（HTML 渲染、导出、磁贴共用一份），
 *  不是 React 节点；内容全是本仓自己拼的 `<path>`，没有用户输入。
 *  🔴 **箭头两端要照 {@link shapeArrowsOf} 的缺省补上**（第一百二十八轮追加，用户口径
 *  「直线，箭头，双向箭头 都是斜着的」那一轮里一并发现的）：原来看出来是**光秃秃两条斜杠**
 *  —— `ink.head` / `ink.tailEnd` 不给就是 `undefined`，`shapeSvgBody` 一个箭头都不画。
 *  画布那半一直传着这两位，磁贴这半漏了 ⇒ 磁贴与画布**同一份几何、两样结果**。 */
export function ICanvasShapeIcon({ variant, size = 22 }: { variant: ICanvasShapeVariant; size?: number }) {
  const { w, h } = shapeDefOf(variant).size
  const scale = size / Math.max(w, h)
  const weight = 1.7 / scale
  const { head, tailEnd } = shapeArrowsOf({ variant })
  const body = shapeSvgBody(
    { variant, w, h },
    { color: 'currentColor', fill: 'currentColor', fillOpacity: 0.16, weight, lineStyle: 'solid', head, tailEnd, arrowLen: weight * 3.5 },
  )
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="xMidYMid meet"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
      style={{ display: 'block', color: EL_CATEGORY_COLOR.shape }}
    >
      <g dangerouslySetInnerHTML={{ __html: body }} />
    </svg>
  )
}
