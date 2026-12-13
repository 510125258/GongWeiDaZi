/** 报表渲染的纯计算部分（配色、布局常量、ECharts option 组装）。
 *
 *  单独成模块是为了能被 vitest 直接测：本仓没有 jsdom，组件测不了、纯函数测得了。
 *  EChart.tsx 与 ReportCanvas.tsx（屏幕那一面的 `Cell`）从这里取，report-export.ts 的 HTML 快照也复用同一套
 *  option —— 快照上的图与屏幕上看到的图必须是同一份配置算出来的。
 *
 *  这里只 import type，不进任何 echarts 运行时（`EChartsCoreOption` 编译期擦除）。
 */
import type { EChartsCoreOption } from 'echarts/core'
import { DEFAULT_LANG } from '@gongweidazi/shared'
import { numberFormatOf, numberText, plainText, pointColors, unitOfFormat, type NumberFormat } from './report-format'
// 迷你趋势取末几期那个数（`withSpark` 的缺省）。`report-dataset` 只从本模块取**类型**，
// 所以这一条是有向的，不构成循环。
import { SPARK_POINTS } from './report-dataset'
// 组合型 → 基型（形状按基型判，见 `cartesianOption` 里那五条判据）
import { MIXED_BASE } from './report-chart-types'
import { REPORT_THEMES, type ReportTheme } from './report-theme'
// 页几何（第 1 期）：三族共用一张表，报表取今天这一套。本模块里那几个几何常量全是它的转发壳。
import { REPORT_G, rowPitchOf, type PageGeometry } from './artifact-geometry'
import type {
  DatasetQueryResult,
  ReportAlign,
  ReportChartStyle,
  ReportChartType,
  ReportComponent,
  ReportPage,
} from './office-client'

/** 概览看板（积分/消耗图）的统一色板。报表那一侧的颜色已经搬进 `report-theme.ts`，
 *  这里只留 `PointsChartRow.tsx` 真正用到的那几个键：图表色板与轴/图例/分割线来自
 *  business 主题（默认观感与改造前一致），另有四个**只有概览图在用**的点缀色留在原地 ——
 *  它们跟报表主题无关，借道主题表会把两个功能的配色绑在一起，改一个动了另一个。 */
export const EC = {
  ...REPORT_THEMES.business.ec,
  green: '#52c41a',
  red: '#cf1322',
  gold: '#faad14',
  blue: '#1677ff',
  cyan: '#13c2c2',
  purple: '#722ed1',
  orange: '#fa8c16',
  magenta: '#eb2f96',
} as const

/** 与 sidecar 的 report_schema.MAX_COMPONENT_LIMIT 同量级：取数上限 1000，展示只画前 50 行 */
export const MAX_ROWS_SHOWN = 50
/** 列宽的上下限（像素，T6 的 `component.table.columns[].w`）。**与 sidecar 的
 *  `report_schema.MIN_COL_W` / `MAX_COL_W` 同值**：那边超界当场驳回，这里超界就夹住——
 *  于是面板/拖拽写出去的值永远不会撞上那条校验（镜像一处不算多余，两处不一致才是）。
 *  下限是「表头两个字排得下」，上限是「一页 12 栏栅格最宽也就一千出头」。 */
export const MIN_COL_W = 24
export const MAX_COL_W = 2000
/** 取不到数的卡片里的占位文案。两个导出器（HTML 快照 / PNG 长图）共用同一个兜底值，
 *  正常路径由调用方传 i18n 译文进来；这里只是 node 环境下直接调用时的源语言缺省。 */
export const EMPTY_CELL = '（无数据）'
/** 表尾合计行首格那句（同上一条口径：正常路径由调用方注 i18n 译文，这是没注时的兜底）。
 *  放在这里而不是导出器里，是因为**快照与 PNG 长图两个面都要它**。 */
export const TOTALS_LABEL_CELL = '合计'
/** 分组小计行首格那句的**模板**（`{name}` 换成这个组的第一个维度取值）。
 *  写成模板而不是两格（一格写「华东」一格写「小计」），是因为语序随语言变：
 *  中文是「华东 小计」、英文是「East subtotal」。同一个理由也适用于多维（只有第一维进了这一格）。 */
export const SUBTOTAL_LABEL_CELL = '{name} 小计'
/** 表内搜索框的占位文案（T6 的 `component.table.search`）。同一路数的兜底值——正常路径由调用方
 *  注 i18n 译文进来，这里是没注时（单测、node 环境直接调用）的源语言缺省。 */
export const SEARCH_LABEL_CELL = '搜索…'
/** 表内搜索一行都没匹配上时那句（同上。它跟搜索框一起出，默认藏着，由 runtime 按命中数开合）。 */
export const SEARCH_NONE_LABEL_CELL = '没有匹配的行'
/** 分页条上那句条数的**模板**（2026-09-26 用户：「底部分页中还要显示当前多少条/共多少条」）。
 *  同一路数的兜底值；`{n}` 是**单花括号**——这一族走调用方自己的 `.replace`，不是 i18next 的 `{{}}`。 */
export const ROWS_TOTAL_CELL = '共 {n} 条'
/** 分页条上「每页几行」那句的**模板**（2026-09-26 用户：「表格底部要显示每页多少条」）。
 *  同一路数的兜底值；与 `ROWS_TOTAL_CELL` 一样是**单花括号**、走调用方自己的 `.replace`。 */
export const PAGE_SIZE_CELL = '每页 {n} 条'
/** layout 网格：12 列 × 48px 行高（与 sidecar 校验器的 GRID_COLS 一致）
 *
 *  **这几个数现在从 `artifact-geometry.ts` 的报表几何取**（第 1 期：三族共用一张几何表，
 *  报表取的是今天这一套，逐位不变）。留下的导出名是**兼容壳**——全仓的读点还认这些名字，
 *  但值的唯一来源是那张表。新代码请直接引几何对象（`REPORT_G` / `GEOMETRY[family]`），
 *  别再加一条「常量 → 常量」的转发。 */
export const GRID_COLS = REPORT_G.cols
export const ROW_PX = REPORT_G.rowPx
export const GAP_PX = REPORT_G.gapPx

/** 网格里一格占多高：h 行 + 中间的 gap（否则图表比卡片矮一截）。
 *
 *  `row` 是**那一层的行距**（含 gap），缺省是页的 `ROW_PITCH`（= `ROW_PX + GAP_PX`，
 *  展开就是原来那条 `h * ROW_PX + (h - 1) * GAP_PX`，逐位不变）。进窗口时由调用方给
 *  `placementOf(...).row` —— 窗口里的行距不再是 60（见 `report-panels.panelInnerRowPitch`），
 *  写死这一条的症状是「窗口里的图比卡片高一点，底下被裁掉」。 */
export function cellHeight(h: number, row: number = rowPitchOf(REPORT_G), g: PageGeometry = REPORT_G): number {
  return h * row - g.gapPx
}

/** 一格占多宽：同样是 w 列 + 中间的 gap。列宽按导出长图的定宽算，与网页端的 1fr 同式。
 *
 *  `g` 缺省是**报表的几何**（第 1 期唯一的缺省，见 `artifact-geometry.REPORT_G`）。
 *  文档 / 演示的调用点必须显式传自己那一族——不传不报错，只是静默按报表的列宽排。
 *
 *  `contentWidth` **不给就从 `g` 里取**（`g.contentW`）——从前它写的是缺省参数
 *  `= IMAGE_CONTENT_W`，而缺省参数**读的是模块常量**：产物 runtime 里那个几何对象
 *  （`probeReportG`）换成了文档那一套时，列宽仍会按报表的 1180 算。改成在体内取，
 *  「这一族的宽」就只有一个出处。 */
export function cellWidth(w: number, contentWidth?: number, g: PageGeometry = REPORT_G): number {
  return w * columnWidthAt(contentWidth ?? g.contentW, g) + (w - 1) * g.gapPx
}

/** 一层栅格里**每一列**占多宽（像素）。**全仓的列宽式子只此一份**——`cellWidth` 里那个 `col`
 *  就是它，别处谁也不许再写一遍（两面差一个像素就是「设计器里摆好了、导出件里压着邻卡」）。
 *
 *  D3 之前它只被问过一次（按**页**的内容宽），因为子卡坐标是页绝对的；D3 之后**每一层各问一次**
 *  ——窗口的「12 列」单位是它自己内容区的宽（`docs/REPORT-D3-NESTED-LAYOUT-PLAN.md` §3.2）。
 *  **域没变**（还是 12 列、还是 `x + w ≤ 12`），变的是那个 12 的单位。
 *
 *  `g` 给的是**列数与间隙**（`cols` / `gapPx`），不给宽——宽一律由 `contentWidth` 那一路传进来，
 *  所以「每层各问一次」这条不受影响。 */
export function columnWidthAt(contentWidth: number, g: PageGeometry = REPORT_G): number {
  return (contentWidth - (g.cols - 1) * g.gapPx) / g.cols
}

/** 一个窗口**内容区**的宽（像素）：外框宽减掉**左右两圈**内边距（`panel.pad`）。
 *
 *  `pad` 是**往内收**的（与退役的组框相反，见 `report-panels.PANEL_PAD_DEFAULT` 那条注释），
 *  所以是减两倍，不是加两倍。
 *
 *  **纵轴与这一条链无关**（§3.3，2026-09-25 订正）：这里算的只有宽。行距另有一条自己的链
 *  ——`report-panels.panelInnerRowPitch`（`row' = 父层行距 − 2 × pad ÷ 内容区行数`），
 *  **它跟的是父层的行距，不是父层的宽**：窗口变宽不会让里面的行变矮，只有改窗口的高（或
 *  标题栏行数、内边距）才会。
 *
 *  §3.3 原本写的是「行高永远是绝对像素、纵轴只做加法」，并留了一句「将来有人顺手给
 *  `cellHeight` 加参数，那是在改版面、不是重构」。**那一改 2026-09-25 真的发生了**：
 *  纵轴也递归了（理由见 `GridPlacement.row` 那条注释——非对称让窗口内永远配不平四周的边距）。
 *  所以 `cellHeight` 现在接的是**行距**（`row`），不是内容宽；两个参数长得很像但不是一个东西，
 *  别顺手把 `contentWidth` 传进来。 */
export function panelInnerWidth(outerWidth: number, pad: number): number {
  return outerWidth - 2 * pad
}

/** 页里实际用掉几行（组件可能不从 (0,0) 起，也可能有空行） */
export function gridRows(page: ReportPage): number {
  return (page?.components ?? []).reduce((m, c) => Math.max(m, c.layout.y + c.layout.h), 0)
}

/** PNG 长图的定宽与留白。**每个数都是快照 CSS 的镜像**：`body{padding:12px}`；
 *  内容宽 1180 是这一面自己的定宽（快照的 `.page` 没有 max-width，宽度由载体给，
 *  屏幕/分享页那两条路因此不从这里读）。画布 = 内容 + 两侧留白，由式子推、不手写。
 *
 *  **12 是「所见即所得」定的**：设计态画布那栏是 `padding:12`，产物也照这个数来，
 *  两边才算同一份版面。栅格 gap 12 本来就是两边共用的，只有外边距一直各写各的。
 *
 *  改这几个数就是改 PNG 与快照的差距 —— 两边一起改。 */
export const IMAGE_PAD = REPORT_G.pad
export const IMAGE_CONTENT_W = REPORT_G.contentW
export const IMAGE_W = IMAGE_CONTENT_W + IMAGE_PAD * 2
/** 2 倍图：发到群里被压缩/放大后仍然清楚 */
export const IMAGE_SCALE = REPORT_G.scale

// 行盒高度按快照 CSS 的 line-height:1.57 折算，字符高度与网页端对齐
const LINE = 1.57
/** 每页顶上那句页名（快照的 `.ptitle`：`margin:0 0 12px; font-size:12px`）。
 *  **在页顶、不是页脚** —— 与设计态画布那一栏逐像素一致（那里也是页名在格子上方 12px 灰字），
 *  行盒 12×1.57。`MB` 是它**下方**那 12。 */
export const PAGE_NAME_H = Math.round(12 * LINE)
export const PAGE_NAME_MB = 12
/** 页名显示时页与页之间那一格（快照 `.flow.named .page + .page` 的 margin-top）：上一页正文
 *  ↓ 24 ↓ 页名。与设计态画布那栏的 `marginTop:24` 同数。
 *  从前这里是 33（16 下内距 + 1px 分割线 + 16 外距）——那条线已删，上下也改了数。 */
export const PAGE_GAP = REPORT_G.pageGap
/** 末页到页脚那一格：快照里是 `footer{margin-top:12px}`（页脚不是「页」，没有那道分割线）。 */
export const FOOT_MT = 12
/** 页脚那句出处（快照的 `footer`）。上下那 12px 与页边留白同数（原来那句 20px 是从 Pico 抄来的，
 *  现在整份产物的节奏都是 12），行盒 12×1.57 —— 加起来才是快照里那一块的真实高度。
 *  少算这两圈，长图就比快照矮一截、那句出处也浮上去（见 report-chart.spec 的实测基准）。 */
export const FOOTER_PAD = 12
/** 页脚那一行本身的高（行盒），不含上下那两圈留白。 */
export const FOOTER_LINE_H = Math.round(12 * LINE)
export const FOOTER_H = FOOTER_PAD * 2 + FOOTER_LINE_H

/** 页脚块的整高（`lines` 行）：0 行 = 整块不出（与「没内容就整块不出」同一条口径）。
 *
 *  从前页脚恒是一行，所以各处写的都是 `FOOT_MT + FOOTER_H`；水印那行（§7 E1c）加进来之后
 *  才可能是两行——**两行不是两个页脚块**，上下那两圈 `FOOTER_PAD` 只各算一次。
 *  四个面（HTML/PDF、长图、分页图、PPTX）都走这一个式子，谁也不会多数出一个 `FOOTER_PAD`。 */
export function footerBlockH(lines: number): number {
  return lines > 0 ? FOOT_MT + FOOTER_PAD * 2 + lines * FOOTER_LINE_H : 0
}

/* ---------------- 水印（§7 E1c） ---------------- */

/** 水印 / 追溯（§7 E1c.1）。**四个面共用这一个形状**：同一份导出里姓名、编号、那一句话
 *  必须逐字相同，各面自己拼一次就会出现「PDF 上是张三、PNG 上是李四」那种说不清的事。 */
export interface ReportWatermark {
  /** 作者填的那个词（姓名 / 单位 / 「华东大区」）。平铺层上重复的就是它。 */
  text: string
  /** 这一份的唯一编号（如 `SP-20260925-3F9A`）。**与生成期一一对应**——截图流出去之后靠它
   *  对上是谁的那一份。页脚那句里有、平铺层里有、HTML 注释里也有。 */
  id: string
  /** 页脚那一行**整句**（「本件为 张三 于 2026-09-25 专阅 · SP-…」）。
   *  **由生成期一处拼好**：四个面各拼一次，跨零点那一次就会出现两个日期（与 `now` 那条同一条理由）。 */
  line: string
}

/** 平铺层上重复的那个词 = 「姓名 · 编号」。**编号也进平铺**：页脚在多数面上只出现一次
 *  （长图 / PDF 只在末尾），而截图是可以从中间裁的——只有姓名的话，裁下来那张就追溯不回去了。 */
export function wmTile(wm: ReportWatermark): string {
  return `${wm.text} · ${wm.id}`
}

/** 水印的浓淡与角度。**四个面共用这一组数**：浓一点正文读数就受影响，淡一点截图放大就看不见；
 *  而它**必须跨面一致**——同一份报表的 PNG 与 PDF 一个浓一个淡，作者会当成渲染 bug。
 *  HTML 那一面在 `baseCss` 里写的是同一组数（CSS 里没法 import，注释互相指着）。 */
export const WM_ALPHA = 0.06
export const WM_ANGLE_DEG = -28
export const WM_SIZE_PX = 20
/** 平铺格。宽度取整份画布的三分之一（HTML 面写的是 25%，那边按视口自适应）。 */
export const WM_CELL_W = Math.round(IMAGE_W / 3)
export const WM_CELL_H = 84

/** 长图高度。纯计算：所有卡片都是定高的（表格超长按卡片裁切，不撑高画布），
 *  所以画之前就能算准 —— 不必先量后画。
 *
 *  逐项就是快照的盒子模型：`12 + Σ(页名 + 网格 + 页与页之间那格) + 末页到页脚 + 页脚 + 12`。
 *  去掉工具条（`.bar`）之后，这个数与分享页量出来的文档高度**逐像素相等**。
 *
 *  页与页之间那格只加在**后面还有一页**的时候：快照里它挂在「后一页的上外边距」上（见
 *  report-export 的 `.flow .page + .page` 那两条），末页底下不再留，所以末页后面跟着页脚时
 *  算的是**另一格**（`FOOT_MT`，页脚不是「页」，没有那一格）。
 *
 *  `opts.footer` 是**拼好的整行**（调用方先 `composeFooter(base)` 再传进来）：它决定页脚占不占
 *  那一格，所以必须与真正画上去的是同一个串。
 *
 *  `opts.watermark` 只问「有没有」（§7 E1c）——那一行的高与水印自己那点内容无关，而调用方
 *  手里本来就只有一个「有没有」：`watermark` 这个选项要么整份给、要么不给。两行都占时
 *  **页脚块还是那一块**（`footerBlockH(2)`），不是两块。
 *
 *  `opts.showPageNames:false` 时页名那一截整段不占（与各渲染面「不出就不占位置」同一个口径），
 *  页间距同时退回 **`GAP_PX`**（栅格 gap，整份看起来是连续的一页）—— 快照那边同理：
 *  页名整段不写时 `.flow.named` 那条不命中，只剩 `.flow .page + .page` 的 12。
 *  不传 = 出，与从前一致。 */
export function reportImageHeight(
  report: { pages?: ReportPage[] },
  opts: { footer?: string; showPageNames?: boolean; watermark?: boolean; g?: PageGeometry } = {},
): number {
  const g = opts.g ?? REPORT_G
  const pages = report?.pages ?? []
  const named = opts.showPageNames !== false
  let h = g.pad
  for (const [i, page] of pages.entries()) {
    if (named) h += PAGE_NAME_H + PAGE_NAME_MB
    const rows = gridRows(page)
    if (rows > 0) h += rows * g.rowPx + (rows - 1) * g.gapPx
    if (i < pages.length - 1) h += named ? g.pageGap : g.gapPx
  }
  h += footerBlockH((opts.footer ? 1 : 0) + (opts.watermark ? 1 : 0))
  return Math.ceil(h + g.pad)
}

/** 分页导出时**单页**那张图的高度：与长图的差别只有一处——这张图自带上下两圈 12px，
 *  是一张能单独发出去的图，而不是长图里被截下来的一段。所以它是 `2×IMAGE_PAD`。
 *  长图那边页与页之间那格是 `PAGE_GAP`（24，页名显示时）——如今它**正好等于** `2×IMAGE_PAD`，
 *  于是「N 张分页图之和」与长图相等（`report-chart.spec` 钉着这个等式，两边谁改了都会红）。
 *
 *  **页与页之间那道不算在这里**：它只属于「后面还跟着一页」的时候（见 `reportImageHeight`），
 *  单页图自己既不是前面那页的后面、也不是后面那页的前面，所以它是上下对称的 `2×IMAGE_PAD`；
 *  末尾那张要带页脚时，那一格由调用方连同页脚一起加（`FOOT_MT + FOOTER_H`）。
 *
 *  `showTitle:false`（导出面板把「页名」拨到隐藏）连页名那一截一起省掉——不出就不占位置，
 *  与 PDF / 快照同一个口径。 */
export function pageImageHeight(page: ReportPage, opts: { showTitle?: boolean; g?: PageGeometry } = {}): number {
  const g = opts.g ?? REPORT_G
  let h = g.pad
  if (opts.showTitle !== false) h += PAGE_NAME_H + PAGE_NAME_MB
  const rows = gridRows(page)
  if (rows > 0) h += rows * g.rowPx + (rows - 1) * g.gapPx
  return Math.ceil(h + g.pad)
}

export function toNum(v: unknown): number {
  if (typeof v === 'number') return v
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

/** 组件取数结果的列角色拆分（columns 由 sidecar 按语义模型标注） */
export function splitColumns(result?: DatasetQueryResult) {
  const cols = result?.columns ?? []
  const dims: number[] = []
  const measures: number[] = []
  cols.forEach((c, i) => (c.role === 'dimension' ? dims : measures).push(i))
  return { cols, dims, measures, rows: result?.rows ?? [] }
}

// ---------------------------------------------------------------------------
// 表格卡片的排版判据（画布与 PPTX 计划共用）
// ---------------------------------------------------------------------------

/** 一次取数的结果，外加**表尾合计那一行**（`component.totals`，见 report-actions 的第二条查询）。
 *
 *  `totals` 放的是**度量列的值，按度量顺序**——与 `reduceComponent` 清空维度之后那一行、
 *  与 `{...query, dimensions: []}` 那条查询的 `rows[0]` **同形**（两条路都给不出维度格），
 *  所以两个取数路径各写一行就拼得出来，不需要按列名去挑格子。
 *
 *  **刻意不并进 `rows`**：`rows` 要过排序、分页、画布 50 行截断、`rowCount` 四道，合计值混进去
 *  就是四条静默错数的路径（用户按度量列一排，「合计」跑到某一行底下）。
 *
 *  结构上只是 `DatasetQueryResult` 多一个可选键，所以既有调用点全部照旧编译，只有要画合计的
 *  那几面读 `.totals`。`spark`（T9 的迷你趋势）同一条路数：它是**这张卡的另一条分组**，
 *  与 `columns`/`rows` 那张扁平表不同形，所以也进不了 `rows`。 */
export type CellValues = DatasetQueryResult & {
  totals?: TotalsRow
  subtotals?: SubtotalRow[]
  spark?: SparkSeries
  /** 指标卡「占比」的**分母**（`§22.9` G4）：同一筛选范围下、一个维度都不留的那一行合计。
   *  形状与 `totals` 逐字相同（`TotalsRow`），只是用处不同——合计是**表尾那一行**，这个是
   *  一个比率的分母。两者共用同一条额外取数（`totalsSpecOf` 那个形状：`dimensions: []`），
   *  但**各记各的账**（`extraQueries` 的位 1 与位 8）：一张卡同时要两样时是两条查询，
   *  合成一条会让「这张卡到底要查几次」这个记账说不清——而记账错了的症状是拨开关屏幕不动。
   *
   *  **只有 KPI 卡会读它**，所以表尾那一族（`totalsRow` 等）一个字节都没动。 */
  share?: TotalsRow
  /** 透视表的**列合计**那一组（`§22.2`）：按行轴那几个维度再归并/再查一次的那一份结果。
   *
   *  与 `totals` / `subtotals` 都不同形——它**不是一行**，而是「每一个行轴取值一行」，
   *  所以要整份带 `columns`（折的时候按**名字**把度量列对回来，见 `report-cell.pivotValues`）。
   *  两条取数路径各回一份：cube 那条走 `cubePivotTotalsFor`（拷贝视图去掉列轴那一维再归并），
   *  查库那条走 `pivotTotalsSpecOf`（同一条查询去掉那个 `dimensions` 项）。
   *
   *  **它不是「把看得见的各列加起来」**：那种加法只对可加度量成立，`avg` / 去重计数会给一个
   *  像模像样的错数。两条路都是「去掉列维**重算**一遍」，所以任何指标都对。
   *
   *  `totals` 这个开关在**透视形状**下指的就是这一组（平面表上指表尾那一行）——同一个键、
   *  同一颗开关，形状不同落点不同（口径见 `report-sources.wantsPivotTotals`）。 */
  pivotTotals?: DatasetQueryResult
}

/** 迷你趋势（T9）：KPI 那张卡按日期粒度再归并（或再查）一次的结果。`labels` 是那几期的名字、
 *  `values` 是对应的取值（`null` = 这一期算不出来，那一段线要断开）。
 *
 *  **两条取数路径各给一份**：cube 那条走 `sparkSeries`（换套维度再归并一遍），查库那条走
 *  `sparkSpecOf` + `withSpark`（换条轴再查一次）。两边**同一个口径**——都是「按那条轴升序排完
 * 取末 N 期」，这是它值得单列一条额外查询的原因：早先查库那条路给不出它（cube 不在时它不存在），
 * 于是设计器里刚配好那根线**要等保存之后才出现**，看着就是「这个开关没生效」。 */
export interface SparkSeries {
  labels: string[]
  values: (number | null)[]
}

/** 表尾合计那一行的**度量值**（按度量顺序）。两条取数路径各回一份这个形状（见上面 `totals`），
 *  渲染面一律把它当「一格一个数」用，不按下标去猜维度格在哪。 */
export type TotalsRow = (number | string | null)[]

/** 分组小计：**一个组一条**。`key` 是第一个维度的取值（用来与明细行对组），`values` 是那一组的
 *  度量值（按度量顺序，与 `TotalsRow` 同形）。
 *
 *  **为什么存键而不是靠次序对组**：小计那条查询自己也带排序（`query_dsl` 没给 sort 时默认
 *  「第一个度量降序、其余升序」），所以它回来的组序与明细行的组序**本来就不一定一样**；
 *  cube 那条路虽然两边都是首次出现序，但对齐两条路的成本比多存一个值高——而且按值对组在
 *  两个方向上都是同一个判断，不会出现「cube 对得上、DuckDB 对不上」。 */
export interface SubtotalRow {
  key: unknown
  values: TotalsRow
}

/** 把合计那条查询的结果并进明细结果（**两条取数路径共用的那一步**）。
 *
 *  `sum.rows[0]` 就是表尾那一行、不用挑格子：那条查询是 `dimensions: []`，回来的列只有度量，
 *  所以第 0 行本身就是「按度量顺序的一串值」——两个取数路径（查库 / 归并 cube）给的都是这个形状。
 *
 *  合计那条**失败或没回行**就原样交回明细：这件事与「整张卡片取不到数」是两回事，没有表尾
 *  而已，不该把已经查出来的明细一起废掉。 */
export function withTotals(got: CellValues, sum?: DatasetQueryResult): CellValues {
  return sum?.ok ? { ...got, totals: (sum.rows?.[0] ?? []) as TotalsRow } : got
}

/** 把 KPI 占比那条查询的结果并进结果（**与 `withTotals` 逐字同一条口径**，只是落在另一个键上）。
 *
 *  两处分开写而不是「一个函数带个键名入参」：那个键名会成为这个函数的一个自由参数，而这段
 *  源码是要被内联进产物的（`filterRuntimeJs`）——多一个字符串参数就多一处「内联时传错」的
 *  机会，而传错的症状是那张卡的占比变成合计、屏幕上看着毫无异常。 */
export function withShare(got: CellValues, sum?: DatasetQueryResult): CellValues {
  return sum?.ok ? { ...got, share: (sum.rows?.[0] ?? []) as TotalsRow } : got
}

/** 把**分组小计**那条查询的结果并进明细结果（与 `withTotals` 同一条口径，含「失败就交回明细」）。
 *
 *  `dimensions: [d0]` 那条查询回来的是 `[d0 取值, 度量…]`（`query_dsl` 拼 SQL 时维度列在前，
 *  见它那句 `select` 的组装）：第 0 格是组键、其余按度量顺序，与 cube 那条路
 *  （`cubeSubtotalsFor` 归并出来的一行）**同形**，所以两处各写一行就拼得出来。
 *  维度列不是恰好一个就整条丢掉——那只可能是查询拼错了，硬猜下标比少画一行小计更坏。 */
export function withSubtotals(got: CellValues, sub?: DatasetQueryResult): CellValues {
  if (!sub?.ok) return got
  const dims = (sub.columns ?? []).filter((c) => c.role === 'dimension').length
  if (dims !== 1) return got
  const subtotals = (sub.rows ?? []).map((r) => ({ key: r[0], values: r.slice(1) as TotalsRow }))
  return { ...got, subtotals }
}

/** 把**透视列合计**那条查询的结果并进明细结果（`§22.2`）。
 *
 *  与上面三条不同：这一条**不挑格子**——整份结果原样挂上去（要的是「每一个行轴取值一行」，
 *  挑哪一行都不对）。两份结果的列**按名字对**（见 `report-cell.pivotValues`），所以这里一个
 *  下标都不用碰，也就不需要 `withSubtotals` 那种「维度列不是恰好一个就丢掉」的形状校验：
 *  列对不上时那几格留空，而屏幕上是「列合计那一列空着」而不是「整格画错」。
 *
 *  失败就原样交回明细（与 `withTotals` 同一条）：少一列合计不该把已经查出来的明细一起废掉。 */
export function withPivotTotals(got: CellValues, sum?: DatasetQueryResult): CellValues {
  return sum?.ok ? { ...got, pivotTotals: sum } : got
}

/** 把**迷你趋势**那条查询的结果并成一条小折线（`sparkSpecOf` 发出去的那一条）。
 *
 *  口径与 `sparkSeries` **逐字同一条**：那条查询已经是按轴升序回来的（见 `sparkSpecOf`），
 *  这里取**末 N 期**——不是前 N 期。两处各切各的那一端迟早会分家，而分家的样子是「设计器里
 *  画的与产物里画的不是同一段」，两张图都看着很正常。
 *
 *  维度列不是恰好一个就整条丢掉（与 `withSubtotals` 同一句）：那只可能是查询拼错了，硬猜下标
 *  比少画一条线更坏。`points` 缺省由这里补（`SPARK_POINTS`，与 `sparkSeries` 那边同一个数）。 */
export function withSpark(got: CellValues, series: DatasetQueryResult | undefined, points?: number): CellValues {
  if (!series?.ok) return got
  const dims = (series.columns ?? []).filter((c) => c.role === 'dimension').length
  if (dims !== 1) return got
  const rows = series.rows ?? []
  const n = points == null ? SPARK_POINTS : Math.floor(points)
  const tail = n > 0 ? rows.slice(-n) : []
  const labels: string[] = []
  const values: (number | null)[] = []
  // 行的形状：维度列在前、度量列在后（同上那条 `query_dsl` 的 select）。**按角色挑格子**
  // 而不是写死 0/1——列序是拼 SQL 的人定的，而这里猜错的代价是「折线画的是别的列」。
  const mi = (series.columns ?? []).findIndex((c) => c.role === 'measure')
  if (mi < 0) return got
  for (const r of tail) {
    labels.push(String(r[0] ?? ''))
    values.push(typeof r[mi] === 'number' ? (r[mi] as number) : null)
  }
  return { ...got, spark: { labels, values } }
}

/** 表格卡片的内容节奏。**从画布那份量出来的**（见 `report-image.ts` 的 tableCell），
 *  挪到这里是为了让 PPTX 计划与画布问同一份数——各写一份必然漂。
 *  `PADX` 是 th/td 的左右内边距；行高 = 行盒 13×1.57 + 上下 padding + 1px 分隔线。 */
export const TABLE_PADX = 10
/** 表头/正文的字号与字重。**数才是那一份真相**，下面两支 font 短写由它们拼出来：
 *  画布拿去 `measureText`，PPTX 计划拿去换算 pt（两条路必须同一个数）。 */
export const TABLE_HEAD_PX = 13
export const TABLE_HEAD_WEIGHT = 600
export const TABLE_BODY_PX = 13
export const TABLE_HEAD_H = Math.round(TABLE_HEAD_PX * 1.57) + 12 + 1
export const TABLE_ROW_H = Math.round(TABLE_BODY_PX * 1.57) + 10 + 1
/** 表头与正文的 canvas `font` 短写。**列宽是按这两支量的**，所以它们也是版面的一部分。 */
export const TABLE_HEAD_FONT = `${TABLE_HEAD_WEIGHT} ${TABLE_HEAD_PX}px`
export const TABLE_BODY_FONT = `${TABLE_BODY_PX}px`

/** 表格要画的一行。**四个渲染面（快照 / 画布 / PNG / PPTX）共用这一个行模型**——分组顺序、
 *  小计插在哪儿、合计行在哪儿，各写一遍必然漂（长图里小计跑到别的组底下、快照里少一行）。
 *
 *  `cells` 是**已经格式化好的文本**（`numberText` + 每列的数字格式，见 `tableRenderRows`）：
 *  一列显示 `1,234.57`、小计显示 `1234.5678` 的话，用户会以为哪个算错了。 */
export interface TableRenderRow {
  cells: string[]
  kind: 'data' | 'subtotal' | 'totals'
  /** 数据行的**原行下标**（条件格式按整列算再按下标取：色阶的定义域是整个数据集，
   *  裁切不该改变某一格的颜色）。小计/合计行没有——它们不吃条件格式的色。 */
  index?: number
}

export interface TableMetrics {
  headH: number
  rowH: number
  /** 每列宽，已按内容比归一化到内容框整宽 */
  colWidths: number[]
  head: string[]
  /** **透视表的表头第二行**（`table.pivot`）：逐列要印的度量名，行轴那几格是空串。
   *  没有它时表头只有一行——单行表头那份逐字节不变。
   *
   *  **为什么 PNG / PPTX 走「两行文字」而 HTML / 画布走 `colspan` 分组**：那两个面本来就是
   *  自己画字的（没有 table 布局可借），`colspan` 要另做一套「组名比组内各列加起来还宽时
   *  按比例撑宽」的算法，而撑宽之后还得与 `colWidths` 的归一化再对一次账。两行文字说的是
   *  同一件事（上面一行是组、下面一行是度量），行轴那几格在两行之间**垂直居中**——就是
   *  `rowspan="2"` 画出来的样子。 */
  headSub?: string[]
  /** 真画得下的那些行的文本（已按卡片高度裁切，汇总模式下**按整组裁**，见 `groupCut`） */
  rows: string[][]
  /** 与 `rows` 一一对应的行类别：静态产物靠它画小计行的加粗与上边框 */
  kinds: ('data' | 'subtotal')[]
  /** 与 `rows` 一一对应的**原行下标**（小计行是 `-1`） */
  indexes: number[]
  /** 表尾合计那一行的文本（`tableRenderRows` 排在最后那条 `kind:'totals'`）。
   *  它**不占 `rows` 的下标**（`indexes` 里找不到它），所以条件格式不会把它当数据行染上色。 */
  footer?: string[]
}

/** 透视表（`component.table.pivot`）列轴上的**一组**：一组 = 列轴的一个取值 × 全部度量列。
 *
 *  `text` 是印在表头上的字（列轴取值的显示格式走 `cellTextOf`，与明细格同一套——表头印
 *  `2026-09`、格子里印别的写法是这张表最容易被看出来的一处不一致）。 */
export interface PivotGroup {
  /** 这一组在**归并结果里的身份**（空值单独一格，与 `tableRenderRows` 对组键同一条口径）。 */
  key: string
  text: string
  /** 这一组里有几个度量列（= 这张表有几个度量）。 */
  span: number
}

/** 汇总模式（开了分组小计）下**按整组裁**：`n` 条里最近一条小计行之后就停。
 *
 *  切在某组的中间，长图会给出「有明细、没小计」的假象——那一组的合计根本没出现，而读者对着
 *  半组数字看不出少了一块。往前退（少画完整的组）比往前补（画出框外、被卡片裁掉半组）好：
 *  前者的空白是「没地方了」，后者看起来像「这一组就这几行」。
 *  第一组就比 `n` 大（前面找不到小计行）时只能照旧切在 `n`——否则整张表一行都画不出来。 */
export function groupCut(rows: { kind: string }[], n: number): number {
  if (n >= rows.length) return rows.length
  for (let i = n - 1; i >= 0; i -= 1) if (rows[i].kind === 'subtotal') return i + 1
  return n
}

/** 表格内容的节奏（表头/正文两行的高度、横向内边距、量宽用的那支字体）。**缺省就是上面那四支
 *  常量**——表格卡与透视表一律不传它，所以那两族的输出一个字节都不动。
 *
 *  它存在是因为**对比卡有自己的节奏**（§22.10 S2：行密度三档 + 字号四档，表在
 *  `report-compare.ts` 的 `COMPARE_DENSITY` / `COMPARE_TIERS`）。那两个面（长图、PPTX）都是
 *  「自己算版面」的：行高、列宽、裁切本来全问 `tableMetrics`，卡自己的节奏只能从这里进去——
 *  各自再算一遍的话，同一份报表在长图与 PPT 里行距会不一样。 */
export interface TableRhythm {
  headH: number
  rowH: number
  padX: number
  /** 量列宽用的那支字体（**表头那支**，见下面那段「量宽按表头字体」）。 */
  headFont: string
}

/** 表格卡片排得下什么、每列多宽。**画布与 PPTX 共用这一份判据**——各写一份的话，
 *  同一份报表在屏幕上第 7 行看得见、导到 PPT 里就没了，或是列宽对不上。
 *
 *  `rows` 是 `tableRenderRows` 给的那一份（明细 + 小计 + 末尾那条合计行）：行序、分组、
 *  小计的位置全在那一处定，这里只回答「画得下几条、每列多宽」。
 *
 *  `measure(text, fontSpec)` 由调用方注入（画布喂 `ctx.measureText`，单测喂假测量器）：
 *  列宽是「按内容比归一化」，没有测量就没有宽度，这是它唯一的外部输入。
 *
 *  `boxW/boxH` 是**已扣掉卡片内边距的内容框**（画布那边就是 pw/ph）。
 *
 *  量宽按**表头那支字体**（600 粗）量每一格，合计也是：它是粗的，拿正文那支量会窄，
 *  于是一个比所有明细都宽的合计值会被省略号吃掉——而那正是这张表最该看清的数。
 *
 *  `colExtra(j)` 是**这一列因为格子里的东西而要多占的宽**（C2 的图标：它在文字前面，
 *  是行内的一块）。数据条不走这里——条是格子里绝对定位/自绘的一层底，不占宽（见
 *  `report-format` 的文件头）。HTML 那一面由浏览器的 auto 布局自己让出这一格，这里补的
 *  就是同一个数（`ICON_W + ICON_GAP`，两处引用同一个常数）。**PPTX 那一面不传**：它不出图标，
 *  也就不该为图标留位置。（2026-09-29 第 5 期 A 块：报表不再有 PPTX 那一面——出口退役，
 *  见 `docs/DECK-PPTX-PLAN.md` §3 A 块。这句话留着是因为 `colExtra` 仍是可选形参。）
 *
 *  `rhythm` 是**这一张卡自己的节奏**（见 {@link TableRhythm}）：不传 = `TABLE_HEAD_H` /
 *  `TABLE_ROW_H` / `TABLE_PADX` / `TABLE_HEAD_FONT` 那四支。**要传就整套传**（四支是配套的：
 *  只换行高不换字体会量出对不上的列宽）。今天唯一的调用方是对比卡（§22.10 S1/S2）。 */
export function tableMetrics(
  rows: TableRenderRow[],
  cols: { name: string; role: 'dimension' | 'measure' }[],
  boxW: number,
  boxH: number,
  measure: (text: string, fontSpec: string) => number,
  groups?: PivotGroup[],
  colExtra?: (j: number) => number,
  rhythm?: TableRhythm,
): TableMetrics {
  const headH0 = rhythm ? rhythm.headH : TABLE_HEAD_H
  const rowH = rhythm ? rhythm.rowH : TABLE_ROW_H
  const padX = rhythm ? rhythm.padX : TABLE_PADX
  const headFont = rhythm ? rhythm.headFont : TABLE_HEAD_FONT
  // 透视表（`groups`）的表头是**两行**：上面一行是列轴各组的组名（行轴那几格垂直居中贯穿两行），
  // 下面一行是度量名。宽度这一关自动就过了——组名逐列各量一次，一组里有几个度量就摊到几列上，
  // 加起来必然不小于组名本身（`colspan` 要的就是这个）。所以这里不为它另开一套撑宽算法。
  const rowDims = groups ? cols.filter((c) => c.role === 'dimension').length : cols.length
  const head = groups
    ? [...cols.slice(0, rowDims).map((c) => c.name), ...groups.flatMap((g) => new Array(g.span).fill(g.text))]
    : cols.map((c) => c.name)
  const headSub = groups
    ? [...new Array(rowDims).fill(''), ...cols.slice(rowDims).map((c) => c.name)]
    : undefined
  const headH = groups ? headH0 * 2 : headH0
  const base: TableMetrics = {
    headH,
    rowH,
    colWidths: [],
    head,
    ...(headSub ? { headSub } : {}),
    rows: [],
    kinds: [],
    indexes: [],
  }
  if (!cols.length) return base
  // 合计行**从明细里摘出去**：它住 `<tfoot>`（快照）/ 内容框底部（PNG、PPTX），不占明细的下标
  const body = rows.filter((r) => r.kind !== 'totals')
  const last = rows[rows.length - 1]
  const foot = last && last.kind === 'totals' ? last.cells : undefined
  // 合计行那一格高度从明细里让出来（它是跟着内容框底一起裁的，不是溢出去画）
  const footH = foot ? rowH : 0
  // 先按高度估一个条数当上界（只量放得下的那几行：卡片是定高裁切的，底下看不见的量了也白量，
  // 而且 `Math.max(...shown)` 的展开参数个数会跟着数据集行数走，早晚撑爆栈）
  const cap = Math.max(1, Math.ceil((boxH - headH - footH) / rowH) + 1)
  const shown = body.slice(0, groupCut(body, cap))
  const natural = head.map((name, j) =>
    Math.max(
      measure(name, headFont),
      ...(headSub ? [measure(headSub[j] ?? '', headFont)] : []),
      ...shown.map((r) => measure(r.cells[j] ?? '', headFont)),
      ...(foot ? [measure(foot[j] ?? '', headFont)] : []),
      0,
    ) + padX * 2 + Math.max(0, colExtra ? colExtra(j) : 0),
  )
  // 近似 table 的 auto 布局：`table{width:100%}` 会把富余宽度摊给各列，
  // 所以按内容比**归一化**到整宽（只压缩不撑开的话，窄表会缩在左边一小坨）
  const total = natural.reduce((s, n) => s + n, 0)
  const colWidths = natural.map((n) => (n * boxW) / total)
  // 真画得下的行：表头之后每行占 rowH，越过内容框底（再让出合计那一行）就停
  let drawn = 0
  let used = headH
  while (drawn < shown.length && used + rowH <= boxH - footH) {
    drawn += 1
    used += rowH
  }
  // 高度这一关比 `cap` 更紧时又可能切在组中间——同一条判据再让一次
  drawn = groupCut(shown, drawn)
  const cut = shown.slice(0, drawn)
  return {
    headH,
    rowH,
    colWidths,
    head,
    ...(headSub ? { headSub } : {}),
    rows: cut.map((r) => r.cells),
    kinds: cut.map((r) => (r.kind === 'subtotal' ? 'subtotal' : 'data')),
    indexes: cut.map((r) => r.index ?? -1),
    ...(foot ? { footer: foot } : {}),
  }
}

/** 有颜色就写成数据项对象、没有就写裸值。**颜色只能挂在数据项上**：option 最后会被
 *  `JSON.stringify` 塞进快照的 `<script>`（report-export.jsLiteral），函数会在那一步被静默丢掉
 *  ——所以这里一个 formatter 都不能写，tooltip/label 全走 ECharts 的字符串模板。
 *
 *  export 是为了 `report-cell.ts` 那份内联名单：产物的 runtime 也调它。 */
export function withColors(raw: unknown[], colors: (string | undefined)[]): unknown[] {
  return raw.map((v, i) => (colors[i] ? { value: v, itemStyle: { color: colors[i] } } : v))
}

export function legendAlignOf(comp: ReportComponent, fallback?: ReportAlign): ReportAlign | undefined {
  return comp.chart?.style?.legendAlign ?? fallback
}

/** 图例该摆在哪儿——`chart.style.legend` 的**唯一**解释处（五个家族共用）。
 *
 *  返回三态：`undefined` = `auto`（缺省），各家族按原样画；`null` = 不画；对象 = 位置。
 *  文字颜色与「能不能滚」不归它管（跟着图型走，由各家族自己补）。
 *
 *  进 `CHART_FNS`：快照重画时它得跟着内联出去（源码里只有它的名字）。 */
function legendPos(style: ReportChartStyle): { top: number } | { bottom: number } | null | undefined {
  const v = style.legend ?? 'auto'
  if (v === 'auto') return undefined
  if (v === 'none') return null
  return v === 'top' ? { top: 0 } : { bottom: 0 }
}

/** **数值轴的名字与轴端刻度之间的那道缝**（用户口径 2026-10-17：「指标名称和数据加大间距」）。
 *  左/右两根数值轴、散点那两根都用它 —— 一处改，全族一起变。
 *  ⚠️ 它是**模块级常量**：`chartOption` 会被内联进产物，所以 report-cell 的 `CONSTS` 里
 *  挂着一条探针（`probeAxisNameGap`）；漏了那条，产物里这个名字是未定义引用。 */
export const AXIS_NAME_GAP = 16

/** 数值轴上的单位：**接在轴原有的名字后面**。直角坐标那几种的数值轴本来没有名字，于是那里就
 *  只有「(万元)」；散点/气泡的轴名是度量名，于是成了「销售额(万元)」。没有单位时**原样返回**
 *  （`undefined` 进、`undefined` 出 —— 不写单位时轴上不能凭空多一个空名字）。 */
function withUnit(name: string | undefined, unit: string | undefined): string | undefined {
  return unit ? `${name ?? ''}(${unit})` : name
}

/** 颜色 → 同色带透明度（只认 `#rgb` / `#rrggbb`）。**认不出就原样返回**：主题色都是这两种，
 *  别的写法（`rgba()`、颜色名）多半是手改的 JSON，原样留着比猜一个更好。
 *  ⚠️ 自足 + 不写反引号（它会被内联进产物 —— `barFill` 在 `chartOption` 那条链上）。 */
export function fade(hex: string, alpha: number): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex) ?? /^#([0-9a-fA-F]{3})$/.exec(hex)
  if (!m) return hex
  const raw = m[1] ?? ''
  const h = raw.length === 3
    ? raw.charAt(0) + raw.charAt(0) + raw.charAt(1) + raw.charAt(1) + raw.charAt(2) + raw.charAt(2)
    : raw
  return 'rgba(' + parseInt(h.slice(0, 2), 16) + ',' + parseInt(h.slice(2, 4), 16) + ','
    + parseInt(h.slice(4, 6), 16) + ',' + alpha + ')'
}

/** 柱子的**一道渐变**（用户口径 2026-10-17，照参考图那几根柱）：起点那一端实色、另一端淡到 55%。
 *  竖向柱上下渐变，横向柱左右渐变（跟着柱子生长的方向）。
 *  ⚠️ **只给普通柱**：象形柱那几段自己带颜色（偏移那一条还是透明的），堆叠柱每段各长一道渐变
 *  会读成好几根小柱子 —— 两处都不吃这一层（判据在调用处）。 */
export function barFill(color: string, horizontal: boolean): Record<string, unknown> {
  return {
    type: 'linear',
    x: 0,
    y: 0,
    x2: horizontal ? 1 : 0,
    y2: horizontal ? 0 : 1,
    colorStops: [{ offset: 0, color }, { offset: 1, color: fade(color, 0.55) }],
  }
}

/** 一次取数的结果 + 主题，摊成各图型都要的那几样。**家族函数一律只吃它**：三十来个图型
 *  各自 `splitColumns` 一遍、「类目取第几个维度」各判一次，必然漂。
 *
 *  里面的几个取值器（`nameOf`/`num`/`dimName`）只在本模块内用，**不进 option**
 *  ——option 必须是纯数据（见 `withColors` 那段）。 */
interface ChartCtx {
  comp: ReportComponent
  /** 图例的水平对齐（调用方已在**报表级那一档**上兜过底）。 */
  legendAlign?: ReportAlign
  type: ReportChartType
  theme: ReportTheme
  T: ReportTheme['ec']
  palette: string[]
  cols: DatasetQueryResult['columns']
  dims: number[]
  measures: number[]
  rows: unknown[][]
  /** 类目标签：第 1 个维度的取值，没有维度就退回行号 */
  cats: string[]
  /** 可读性旋钮（`chart.style`）。**缺省是空对象**，各处一律 `?? 原值`——缺省语义是
   *  「各图型原来的样子」，不是「关」，所以整棵不写与写 `{}` 必须走回原表达式 */
  style: ReportChartStyle
  /** 第 i 个度量列的**单位**（`numberFormats[].unit`）。逐度量取，不是整张图一个：
   *  「销售额按万元、增长率按 %」是两张同事物的两面 */
  unitOf: (mi: number) => string | undefined
  /** **所有**度量共有的那一个单位（都有、且都相同），否则 undefined。
   *  只有「一个名字管一片区域」的地方用它（数值轴名）——两轴两台度量时谁都不写，
   *  免得替用户断言它们同量纲（各系列标签仍带各自的单位）。 */
  unit: string | undefined
  /** 第 i 个度量列的名字 */
  nameOf: (mi: number) => string
  /** 第 i 个维度列的**名字**（不是取值） */
  dimName: (i: number) => string
  /** 第 ri 行第 mi 个度量的数（语义层把数字给成文本也认） */
  num: (ri: number, mi: number) => number
  /** 图型里那些**内置文字**的语言（只有日历的星期/月份名用得上，见 `calNames`）。
   *  从调用方传进来，不从环境读——产物是发给别人看的，读者的环境语言与作者无关 */
  lang: string
  /** 这一次出的 option 是**给可下钻的那一面**用的（产物 + 预览 iframe），见 `chartOption`。
   *  它只影响层级图：节点上多盖一个 `sp.i`（行号），点击时靠它回查取值。**PNG/PDF/PPTX
   *  一律不传**，输出的 option 与从前逐字节相同。 */
  drill: boolean
}

function chartCtx(
  comp: ReportComponent,
  result: DatasetQueryResult | undefined,
  theme: ReportTheme,
  lang: string,
  drill = false,
  legendAlign?: ReportAlign,
): ChartCtx {
  const { cols, dims, measures, rows } = splitColumns(result)
  const dimIdx = dims[0]
  // 单位取 `unitOfFormat`：显式 `unit`（老定义）或**模板末尾那几笔字面量**（新定义，见它那段）
  // ——`unit` 这第 ③ 期已经从协议里删了，只写 `template: '#,##0 万元'` 的卡片照样得有「销售额(万元)」。
  // 数值轴刻度的小数位仍归 ECharts 自己算：轴名只是**名字**，与箱子里的数怎么印是两件事。
  const unitOf = (mi: number) => {
    const name = cols[mi]?.name
    return name == null ? undefined : unitOfFormat(numberFormatOf(comp, name))
  }
  const us = measures.map(unitOf)
  const shared = us.every((u) => u === us[0]) ? us[0] : undefined
  return {
    comp,
    type: comp.chart?.type ?? 'bar',
    theme,
    T: theme.ec,
    legendAlign,
    palette: theme.ec.palette,
    cols,
    dims,
    measures,
    rows,
    // 类目名是**画出来的标签**，走 `plainText`（零点的时间不印，见它那段说明）：图不认
    // 声明式的日期格式（`report_schema` 直接拒 `chart` 上的 `dateFormats`），所以日期这一列
    // 在图上全靠这一条与 `dateText` 同源的规则。**拾取值不在这儿**——那条路走 `rows`（原值）。
    cats: rows.map((r, i) => (dimIdx == null ? String(i + 1) : plainText(r[dimIdx]))),
    style: comp.chart?.style ?? {},
    unitOf,
    unit: shared,
    nameOf: (mi) => cols[mi]?.name ?? '',
    dimName: (i) => cols[dims[i]]?.name ?? '',
    num: (ri, mi) => toNum((rows[ri] ?? [])[mi]),
    lang,
    drill,
  }
}

/** 图表上的高亮（D1.3）：读者此刻标着的那一格。
 *
 *  **只有 `value` 是渲染面用得着的**：`gi` / `from` 是选中态自己的事（锁哪一列、谁发起的），
 *  跨卡那一档（`scope:'source'`）在 `pickFor` 那一层就筛完了——到了画法上只剩「哪一项被标着」。
 *  多带两个字段进来，早晚有人拿 `gi` 在图里做判断，那就是第二份口径。 */
export interface ChartPick {
  value: unknown
}

/** `opts.pick` 的完整形态：产物里那份 `PICK[sid]` 会多带 `gi` / `from` / `name`，
 *  **结构上兼容**（多出来的键这里不看），所以调用方不必先摘一遍。 */
type ChartPickLike = ChartPick | { value?: unknown } | null | undefined

/** 非命中项淡到多淡（`selectStyle.fade`，D1）。缺省 0.45，**上限 0.8 在这里再夹一次**：
 *  sidecar 的校验管的是**写出来的**文档，而这一段是产物运行时——旧产物、手拼的文档都可能
 *  带着越界的值，0.9 以上那一项基本看不见，读者会以为数据没了（另一类静默错）。
 *
 *  **图与数据卡两族共用这一处**（D1.4：`report-cell` 的表格 / KPI / 对比卡从这儿 import）：
 *  `selectStyle` 是**卡片**上的属性、不是图表上的，两族各夹一次迟早会夹出两个数——
 *  同一张卡上一半淡 0.45、一半淡 0.8 那种画面，没人会想到是两处夹取干的。
 *
 *  进 `CHART_FNS`：`chartOption` 在产物里现场调它（`report-cell` 那几族同样落在那份名单上）。 */
export function pickFadeOf(comp: ReportComponent): number {
  const v = comp.selectStyle?.fade
  if (typeof v !== 'number' || !isFinite(v)) return 0.45
  return Math.min(0.8, Math.max(0, v))
}

/** 高亮（D1.3）：把 `pick` 摊到**数据项的样式**上——命中的那一项留住，其余按 `fade` 淡下去。
 *
 *  **数据项不是结果行的那几个图型一律不动**（下面那张 `off` 表）：那一项是哪一行没有答案，
 *  于是这一面对整条选中态不作数（D1.2 那条规矩：值不在这一面上 = 这一面不参与，**不猜**）。
 *  两条来源：日历把认不出日期的行**直接不画**（`chartDrillMap` 里记着这条，它是全表唯一
 *  破例的一个）；层级图与流向族的数据项是节点/连线（`ChartDrillMap.node`）。
 *  **猜错的症状是淡错了那一项**，而屏幕上什么都看不出来。
 *
 *  **一个数字都不碰**：只写 `itemStyle`（非命中项降 `opacity`、命中项留住并加一道描边），
 *  `series.data` 的数值、坐标轴、图例、标签全都不动。数据项原本不是对象形态的（裸数字、
 *  `[x, y, 值]` 这类数组）就地包一层 `{ value: 原值 }`——值还是那个值，只是换成 ECharts
 *  那条通用的对象形态（`withColors` 早就在这么做，两处同一条形状）。
 *
 *  **命中的强调写在 `itemStyle` 上，不当 `emphasis` 用**：`emphasis` 是**悬停态**，
 *  靠它表达「选中」会在鼠标一移开时丢样式。`emphasis` 至多用来加强，不能当唯一手段——
 *  所以 `fade: 0`（不淡化）那一档照样看得出被标的是哪一项：那道描边就是它。
 *
 *  **判据与点击那条路同源**：数据项序 i ↔ 结果第 i 行（`chartDrillMap` 的注释记着这条对应
 *  对 44 种图型成立），命中的就是 `rows[i][第一个维度列]` 等于 `pick.value` 的那一项。
 *  **长度对不上的（数据项数与行数不同）一律不动**：那说明这一族的对应不是这条，猜不如不猜。
 *
 *  **值不在这份结果里 = 整条选中态在这张图上不作数**（D1.2 那条规矩）：读者把筛选器一拨，
 *  刚才标的那一格可能已经不在这一面上了。这时**一个字都不改**——不是「全都淡下去」：
 *  全都淡着、一个也没标，看着像数据坏了。所以下面先找命中项，一个都没有就直接原样返回。
 *
 *  已知边界：折线那一族的 `itemStyle` 只落在**数据点**上（线本身归 `lineStyle` 管，
 *  ECharts 没有逐项的线样式），所以那几族淡下去的是点、不是线。命中的那一点仍有描边，
 *  与其余点的对比照样看得出来。
 *
 *  进 `CHART_FNS`：产物里 `chartOption` 现场调它。 */
function withPick(option: EChartsCoreOption, ctx: ChartCtx, pick: ChartPickLike): EChartsCoreOption {
  if (!pick || pick.value === undefined) return option
  // 这张表只列**已知**的那一类（数据项是节点/连线/投影）；数据项数与行数对不上的（下面那句）
  // 是**未知**的那一类，两种按同一条规矩处理：不动。表同样只有这里在读，所以**当局部常量**
  // 而不是模块级的：模块级常量要进 `report-cell.ts` 的 `CONSTS` 名单（探针 + 值两处登记），
  // 多一处登记就多一处能漏的地方，这里不值得
  const off: Record<string, 1> = {
    calendar: 1,
    treemap: 1,
    sunburst: 1,
    tree: 1,
    sankey: 1,
    graph: 1,
    chord: 1,
  }
  if (off[ctx.type]) return option
  const d = ctx.dims[0]
  if (d == null || !ctx.rows.length) return option
  const hit = ctx.rows.map((r) => String((r ?? [])[d]) === String(pick.value))
  if (hit.indexOf(true) < 0) return option
  const raw = (option as { series?: unknown }).series
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  const fade = pickFadeOf(ctx.comp)
  for (const s of list) {
    if (!s || typeof s !== 'object') continue
    const data = (s as { data?: unknown }).data
    // 数据项数与行数对不上 → 这一族的「第几项 = 第几行」不成立，整条系列不动
    if (!Array.isArray(data) || data.length !== ctx.rows.length) continue
    ;(s as { data: unknown[] }).data = data.map((item, i) => {
      const style = hit[i]
        ? { opacity: 1, borderColor: ctx.theme.page.text, borderWidth: 1.5 }
        : { opacity: 1 - fade }
      // 对象形态就地合并（`withColors` / 饼族自己写的 `color` 都得留着），其余包成 `{ value }`
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        return { ...item, itemStyle: { ...((item as { itemStyle?: object }).itemStyle ?? {}), ...style } }
      }
      return { value: item, itemStyle: style }
    })
  }
  return option
}

/** 图表的 option。`theme` 只影响颜色（色板、轴、图例、分割线）——布局与尺寸一个字都不动，
 *  四个渲染面（屏幕/快照/PNG/PDF）因此拿到的是同一份配置。
 *
 *  **全部图型都在这里**（名单见 `report-chart-types.ts`，取值集合见 office-client 的
 *  `ReportChartType`）。下面这一串 `if` 是**按形状分派**，不是按族：同一种数据读法的归一个
 *  家族函数，形状一样但方向/形态不同的（横向、堆叠、阶梯）挤在同一个函数里靠一个开关分。
 *  校验在 sidecar 的 `report_schema`（哪几种要几个维度/度量、combo 的 series 怎么对齐度量列）。
 *
 *  **穷尽性**：末尾那条 `return cartesianOption(ctx)` 是兜底，所以新增图型忘了在这里分派
 *  不会报错、只会画成柱状图——`report-parity.spec.ts` 的「每一种都画得出系列」钉着这条。
 *
 *  `lang` 只影响**图型里内置的那些字**（眼下只有日历的星期/月份名，见 `calNames`）：图表本来
 *  不该有内置字，其余各族画的全是数据与用户自己写的串。缺省取 `DEFAULT_LANG` 只为让直接调用
 *  的测试与 node 环境有个确定结果——**每个渲染面都必须显式传**，否则产物上的日历会退回中文。
 *
 *  `opts.drill` = 「这一份 option 是给可下钻的那一面用的」。**只影响层级图**（节点上多盖一个
 *  行号，见 `hierarchyOption`），其余 36 种图型一个字都不变；PNG / PDF / PPTX 那条路不传，
 *  输出与从前逐字节相同。
 *
 *  `opts.pick`（D1.3）= 读者此刻标着的那一格。**只在交互那一面传**（画布与抽屉；PNG/PDF/PPTX
 *  不传，输出与从前逐字节相同），落点是**数据项的样式**（见 `withPick`）——一个数字都不动。 */
export function chartOption(
  comp: ReportComponent,
  result?: DatasetQueryResult,
  theme: ReportTheme = REPORT_THEMES.business,
  lang: string = DEFAULT_LANG,
  opts: { drill?: boolean; pick?: ChartPickLike; legendAlign?: ReportAlign; hoverFormat?: boolean } = {},
): EChartsCoreOption {
  const ctx = chartCtx(comp, result, theme, lang, opts.drill === true, opts.legendAlign)
  // **hover 那一格跟着主题走**（2026-10-17 用户：「把 hover 的样式优化和主题关联，字号/间距等等」）：
  // 44 个图型各自都设了 `tooltip`（有的还 `show:false`），所以样式**不逐个图型去写**，
  // 在这里统一补一层 —— 与 `withPick` 同一条规矩：一个落点，家族函数一概不知道有这回事。
  const out = withTipTheme(withPick(baseOption(ctx), ctx, opts.pick), theme)
  // hover 那一行的**函数版**：只在**能写函数的那两面**传（画布与交互产物的 runtime）。
  // 画布这一面从前压根没有它 —— 于是卡上配的数字格式在图上只看得见「单位后缀」那一半，
  // 小数位/百分比一概不生效（用户 2026-10-17 报的「图表不生效」）。见 `withHoverFmt`。
  return opts.hoverFormat === true ? withHoverFmt(out, comp, numberText, tipStyleOf(theme)) : out
}

/** **hover 那一格的样式**：颜色全部来自主题（卡片底 / 卡片边 / 正文 / 弱化），字号与间距
 *  **按图这一族自己的尺子**定（轴标签与轴名是 10px、图例 12px ⇒ hover 取 12px/20px 这一档，
 *  比轴上的字大半档、又比卡片的正文小半档）。
 *
 *  ⚠️ **要改 hover 的字号或间距，只改这一处**（44 个图型共用；两段式渲染面也共用同一份值 ——
 *  画布那面与产物 runtime 都调它）。
 *  ⚠️ **自足**（只读入参那个主题对象）：它会被内联进产物（`report-cell.ts` 的 FNS）。
 *  ⚠️ **不写反引号**：这份源码会被 `inlineFn` 塞进外层模板字面量（见 `withHoverFmt` 那段）。 */
export function tipStyleOf(theme: ReportTheme): {
  bg: string
  border: string
  text: string
  muted: string
  size: number
  lineH: number
  pad: number
  padX: number
  radius: number
  gap: number
  weight: number
  shadow: string
} {
  const dark = theme?.dark === true
  const page = theme?.page
  return {
    bg: page?.cardBg ?? '#ffffff',
    border: page?.cardBorder ?? '#e5e7eb',
    text: page?.text ?? '#262626',
    muted: page?.muted ?? '#8c8c8c',
    size: 12,
    lineH: 20,
    pad: 8,
    padX: 10,
    radius: 6,
    gap: 4,
    // **数值列的字重**（2026-10-17 用户：「数据部分统一成加粗的样式」）：同一格里标签与表头
    // 都是常规，只有数字加粗 —— 读者扫一眼先看见数，再看是哪一项
    weight: 600,
    // 深色主题的底下本来就是暗的：阴影要更重才看得出「浮在上面」这一层
    shadow: dark ? '0 6px 20px rgba(0,0,0,.45)' : '0 6px 20px rgba(15,23,42,.14)',
  }
}

/** 把上面那份样式**并进这个 option 的 tooltip**（每个图型都已经设了 tooltip，这里只补样式键）。
 *
 *  - **`show:false` 的那几族原样返回**（`flow`/`gantt` 那种不出 hover 的图型，别给它把框打开）；
 *  - `formatter` / `trigger` / `position` 一概不动（那是各家族的事）；
 *  - 轴触发那几族**顺带把指示线也带上主题色**（ECharts 缺省是一根中灰虚线，与主题的轴线两回事）。
 *
 *  ⚠️ 自足 + 不写反引号（它会被内联进产物 —— `chartOption` 在 FNS 名单里）。 */
export function withTipTheme<T extends object>(option: T, theme: ReportTheme): T {
  const o = option as { tooltip?: Record<string, unknown> }
  const tip = o.tooltip
  if (!tip || tip.show === false) return option
  const t = tipStyleOf(theme)
  tip.backgroundColor = t.bg
  tip.borderColor = t.border
  tip.borderWidth = 1
  tip.padding = [t.pad, t.padX]
  tip.textStyle = { color: t.text, fontSize: t.size, lineHeight: t.lineH }
  // 圆角与投影 ECharts 没有独立选项，只能走 extraCssText（拼串，不写反引号）
  tip.extraCssText = 'border-radius:' + t.radius + 'px;box-shadow:' + t.shadow + ';'
  if (tip.trigger === 'axis' && tip.axisPointer === undefined) {
    tip.axisPointer = { type: 'line', lineStyle: { color: theme?.ec?.tick ?? '#8c8c8c', width: 1, type: 'dashed' } }
  }
  return option
}

/** **hover 那一行的函数版**：每个数都过**同一份**数字格式实现（单位 / 小数位 / 千分位与表格逐位一致），
 *  前面补回颜色小圆点；**这个件一条格式都没配就原样返回**（不配 ⇒ 与 ECharts 默认渲染逐字相同）。
 *
 *  🔴 **画布与产物共用这一份**（2026-10-17）：从前产物里是**手写的一段 JS**、画布这边干脆没有
 *  ⇒ 同一张图，屏幕上 hover 一种读数、产物里另一种（用户报的「图表不生效」正是这一族的头一个症状）。
 *
 *  🔴 **印数那一支从入参来**（`fmtText`），**既不裸调 `numberText`、也不写 `CELL.`**：
 *  这个函数要落在两个**作用域完全不同**的地方 ——
 *  · 画布：`numberText` 是模块 import（画布那面没有 `CELL`）；
 *  · 产物 runtime：那段与内联的 FNS **不在同一个作用域**（2026-10-17 真机逮到的
 *    `numberText is not defined` 就是这一课），只能走 `CELL.numberText`。
 *  于是两处各把**自己那一个**传进来（`withHoverFmt(out, comp, numberText)` / `(…, CELL.numberText)`），
 *  算法只有一份。
 *
 *  🔴 **它必须自足**（只用入参 + `Array.isArray` / `typeof` / 循环），因为**同一份实体会被内联进产物**
 *  （`report-export` 的 `hoverFormatJs` → `inlineFn`）。
 *  🔴 **里面一个反引号都不能写**（只用单引号与 `+`）：它是被 `fn.toString()` 塞进**外层模板字面量**的。
 *
 *  ⚠️ **兜底不能省**：出岔子就退回原值 —— 2026-10-17 那一版抛 `ReferenceError` 被 ECharts 吞掉，
 *  现象是「指示线在、框不在」，查了很久。 */
export function withHoverFmt<T extends object>(
  option: T,
  comp: ReportComponent,
  fmtText: (v: number, fmt?: NumberFormat) => string,
  tip?: { muted?: string; gap?: number; weight?: number },
): T {
  const list = Array.isArray(comp?.numberFormats) ? (comp.numberFormats as NumberFormat[]) : []
  const o = option as { tooltip?: Record<string, unknown> }
  // 这个型压根不出 tooltip（或者自己关了）⇒ 一个字节不动，别给它把框打开
  if (!o.tooltip || o.tooltip.show === false) return option
  const t = tip || { muted: '', gap: 4 }
  const headStyle = (t.muted ? 'color:' + t.muted + ';' : '') + 'margin-bottom:' + t.gap + 'px'
  const fmtOf = (name?: string): NumberFormat | undefined =>
    list.find((f) => f.col === name) ?? list.find((f) => f.col === undefined)
  /** 一个值印成什么。🔴 **没有格式也照样走这一条**（用户口径 2026-10-17：「模板自定义的样式
   *  没有和普通的一样」—— 从前只给「配过数字格式」的卡换这一套，没配的还留着 ECharts 自己那套
   *  间距与行结构，于是同一份报表里两张图的 hover 长得不一样）。没格式 ⇒ 走 numberText 的
   *  缺省那一支（toLocaleString），与表格里那一格**同一条口径**。
   *  ⚠️ 这一段注释里也不能有反引号（理由见下面那句）。 */
  const textOf = (v: unknown, fmt: NumberFormat | undefined): string =>
    typeof v === 'number' ? fmtText(v, fmt)
      : Array.isArray(v) ? v.map((x) => (typeof x === 'number' ? fmtText(x, fmt) : String(x ?? ''))).join(', ')
        : String(v ?? '')
  o.tooltip.formatter = (p: unknown) => {
    const arr = (Array.isArray(p) ? p : [p]) as Record<string, unknown>[]
    /* 原值那一手（出岔子时退回它）：**别把整条 tooltip 弄没了**，见上面那段 */
    const raw = () =>
      arr.map((it) => '<div>' + String(it?.marker ?? '') + (it?.value === undefined ? '' : String(it.value)) + '</div>').join('')
    try {
      let head = ''
      for (const it of arr) {
        if (it && it.axisValueLabel !== undefined) { head = String(it.axisValueLabel); break }
      }
      if (!head && arr.length) head = String(arr[0]?.name ?? '')
      const cells = arr.map((it) => {
        const text = textOf(it?.value, fmtOf(it?.seriesName as string | undefined))
        const sname = it?.seriesName
        /* 饼族每一片有自己的名字（用 it.name）；轴触发那一类多系列时用系列名，
           只有一条系列时不重复（上面那行 head 已经说了是哪个类目）。
           ⚠️ 这段注释里的反引号也**不能写**：注释同样会被 .toString() 带进产物那份源码里。 */
        const label = sname === undefined ? ''
          : it?.componentSubType === 'pie' ? String(it?.name ?? '')
            : arr.length > 1 ? String(sname) : ''
        /* 两格一行（标签在左、数值在右）：整体是**网格**，两列跨行对齐 —— 名字长短不一时
           数值那一列仍是齐的。行距/字色由 tooltip 那份 textStyle 逐行继承；
           表头那一行单独弱化一档、横跨两列并留出 gap（用户口径 2026-10-17：样式与主题关联） */
        return '<div>' + String(it?.marker ?? '') + label + '</div>'
          + '<div style="text-align:right;white-space:nowrap;font-weight:' + (t.weight || 600) + '">' + text + '</div>'
      })
      const headCell = head === '' ? '' : '<div style="grid-column:1 / span 2;' + headStyle + '">' + head + '</div>'
      return '<div style="display:grid;grid-template-columns:auto auto;column-gap:16px;align-items:baseline">'
        + headCell + cells.join('') + '</div>'
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) console.warn('hover 格式失败，退回原值：', e)
      return raw()
    }
  }
  return option
}

/** 按形状分派到各家族函数（`chartOption` 的后半段，单独一个函数是为了让高亮那一层
 *  **只有一个落点**：`opts.pick` 只在这里被摊开，家族函数一律不知道有高亮这回事——
 *  知道的话，44 种图型就有 44 份「怎么淡」的写法）。 */
function baseOption(ctx: ChartCtx): EChartsCoreOption {
  const type = ctx.type
  if (type === 'pie' || type === 'pie_plain' || type === 'rose') return pieOption(ctx)
  if (type === 'scatter' || type === 'bubble' || type === 'effect_scatter') return xyOption(ctx)
  if (type === 'funnel') return funnelOption(ctx)
  if (type === 'gauge') return gaugeOption(ctx)
  if (type === 'radar') return radarOption(ctx)
  if (type === 'heatmap') return heatmapOption(ctx)
  if (type === 'calendar') return calendarOption(ctx)
  if (type === 'matrix') return matrixOption(ctx)
  if (type === 'sankey' || type === 'graph' || type === 'chord') return flowOption(ctx)
  if (type === 'theme_river') return riverOption(ctx)
  if (type === 'treemap' || type === 'sunburst' || type === 'tree') return hierarchyOption(ctx)
  if (type === 'polar_bar' || type === 'polar_stack_bar') return polarOption(ctx)
  if (type === 'candlestick') return candlestickOption(ctx)
  if (type === 'boxplot') return boxplotOption(ctx)
  if (type === 'parallel') return parallelOption(ctx)
  if (type === 'gantt_end' || type === 'gantt_duration') return ganttOption(ctx)
  // 剩下的全是直角坐标系 + 类目轴：柱／条／堆叠／百分比／折线／面积／阶梯／组合／象形柱
  return cartesianOption(ctx)
}

/** 直角坐标系那一大族：柱 / 条 / 堆叠 / 百分比 / 折线 / 面积 / 阶梯 / 双轴组合 / 象形柱。
 *  数据读法完全一样（类目轴取第 1 个维度、每个度量一条系列），差别只在**两轴的方向**与
 *  **系列自己的形态**上，所以挤在一个函数里，而不是拆成十五份几乎相同的代码。 */
function cartesianOption(ctx: ChartCtx): EChartsCoreOption {
  const { type, comp, rows, measures, cats, nameOf, palette, T, theme, style, unit, unitOf } = ctx
  /** **组合型的基型**（`stack_combo` → `stack_bar`）；不是组合型就是 `undefined`。
   *  **形状一律按基型判**：组合型只是「多一条折线系列」的那一版，横向 / 堆叠 / 百分比 / 象形这些
   *  形状特征全在基型上——照 `type` 判的话，那六个新图型会**静默画成一根普通柱**（数字照样出，
   *  只是形状不对），正是这一族最容易出的那类错。 */
  const mixedBase = MIXED_BASE[type]
  const shape = mixedBase ?? type
  const horizontal = shape === 'h_bar' || shape === 'h_stack_bar' || shape === 'h_percent_bar'
  const stacked =
    shape === 'stack_bar' ||
    shape === 'percent_bar' ||
    shape === 'h_stack_bar' ||
    shape === 'h_percent_bar' ||
    type === 'stack_line' ||
    type === 'stack_area'
  const percent = shape === 'percent_bar' || shape === 'h_percent_bar'
  /** **这一条系列要不要进堆叠。** 两件事各管一半：`stacked`（形状，按基型算）说这张图堆不堆，
   *  组合型那一族再把**线**摘出去——`stack` 是按**类目轴**分组的，ECharts **不看数值轴**：
   *  实测（两轴各一根、比对 `getDataURL()`）给折线也写上 `stack:'total'` 时，折线照样被叠到
   *  柱子上——它的位置变成「柱 + 线」，右轴刻度跟着一起涨，画出来完全正常。这正是这一族最容易
   *  出的静默错数：读者以为线画的是那个指标，其实画的是两者之和。
   *  **线的「堆叠」是另一回事**：`stack_line` / `stack_area` 那两型每条都是线，全堆才是它的意思
   *  （所以这里摘的只有组合型，不是所有线）。 */
  const stacks = (kind: string) => stacked && !(combo && kind !== 'bar')
  /** 有折线的那些（`combo` 与它那六个兄弟）：系列形态逐条可调（`chart.series`）。 */
  const combo = mixedBase !== undefined
  const pictorial = shape === 'pictorial_bar'
  const step = type === 'step_line'
  const specs = combo ? (comp.chart?.series ?? []) : []
  // combo 缺省：第 1 个度量柱/左轴、其余线/右轴（与 report_schema 给 LLM 的提示语同一套）。
  // **`kind` 只取可写的三种**（协议里 `series.kind` 就这仨，面板也照这仨显示）；
  // 「象形那条柱」是**形状**、不是一种 kind，所以由下面的 `seriesType` 派生出系列类型
  const kindOf = (i: number) =>
    combo
      // 🔴 **只有一个度量时画成折线**（用户口径 2026-10-17，照 `会话 1/月度销售报表.html`
      // 那份参考报表：「单指标也可以有曲线」）。组合型的本义是「第 1 个柱、其余线」，
      // 只有一个度量时没有「其余」—— 再画柱与线是同一份数，重复；参考报表里那张单指标的
      // 客单价走势就是一条平滑曲线。
      ? (specs[i]?.kind ?? (measures.length === 1 ? 'line' : i === 0 ? 'bar' : 'line'))
      : type === 'line' || step || type === 'stack_line'
        ? 'line'
        : type === 'area' || type === 'stack_area'
          ? 'area'
          : 'bar'
  /** 这一条系列**画成什么系列类型**：`area` 落成 `line`；**象形柱那一条是 `pictorialBar`**
   *  ——形状在基型上，组合型里那条柱也一样（`pictorial_combo` 缺省成普通 `bar` 的话，同样的
   *  符号配置画出来是**另一张图**，实测过）。别照 `kind` 判形状，除非你确实想要 ECharts 的 `bar`。 */
  const seriesType = (kind: string) =>
    kind === 'area' ? 'line' : kind === 'bar' && pictorial ? 'pictorialBar' : kind
  const axisOf = (i: number) => specs[i]?.axis ?? (i === 0 ? 'left' : 'right')
  const hasRight = combo && measures.some((_, i) => axisOf(i) === 'right')
  /** 某一根数值轴上**唯一**的那个度量下标；多度量同轴 ⇒ -1（「谁代表这根轴」没有答案，
   *  那时宁可不起名，也不能拿其中一个人的名字替另一个说话）。 */
  const soloOn = (side: 'left' | 'right'): number => {
    // ⚠️ `measures` 的元素是**列下标**（不是 0..n-1）；判「挂哪根轴」用的是**位置**
    //    （`axisOf(pos)` 读 `series[pos]`），交给 `nameOf`/`unitOf` 的必须是列下标本身。
    const xs = measures.filter((_, pos) => (hasRight ? axisOf(pos) : 'left') === side)
    return xs.length === 1 ? xs[0] : -1
  }
  /** **这根轴印什么名字**（用户口径 2026-10-17，照参考图「销售额（元）／订单数（单）」）：
   *  组合图上**一个度量一根轴**时就是「度量名(单位)」——两根轴各自有名，读者不必去猜右边那根
   *  是谁；单位取这一列自己的（`numberFormats` 的模板末尾，见 `unitOfFormat`）。
   *  其余情形退回原来那一档：只有「全部度量同一个单位」才给左轴写个单位。 */
  const axisNameOf = (side: 'left' | 'right'): string | undefined => {
    // 判据是 `combo` 而不是 `hasRight`：只有一个度量的组合型不会有右轴，但那根左轴仍需
    // 「客单价(元)」这样的名字（参考报表那张单指标的曲线，轴上的数是这一列的）
    if (combo) {
      const mi = soloOn(side)
      if (mi >= 0) {
        const nm = nameOf(mi)
        const u = unitOf(mi)
        // **名字里已经带着这个单位**就别再补一遍（`销售额(元)合计` + 单位「元」 =
        // `销售额(元)合计(元)`，读着像笔误）。判据用「括号里那串」而不是 substring：
        // 单位「元」与列名「元素数」不能混。
        return u && nm.indexOf('(' + u + ')') >= 0 ? nm : withUnit(nm, u)
      }
      return side === 'left' ? unit : undefined
    }
    return side === 'left' ? unit : undefined
  }
  /** **横向图**的轴名样式（名字在数值轴的末端，交给 ECharts 自己摆）。
   *  竖向图的名字**不走这里** —— 见 `tipLeft` / `tipRight` 那段。 */
  const axisNameStyleOf = () => ({
    nameTextStyle: { color: T.tick, fontSize: 10 },
    nameGap: AXIS_NAME_GAP,
  })
  /** 🔴 **竖向图的两个轴名交给 ECharts，落在绘图区左右缘的「外侧」**（用户口径 2026-10-17：
   *  「名称要在线的两端外侧，不要在线内」）。
   *
   *  之前用 `graphic` 画在画布**两个角**上——那是卡片内容盒的两角，而绘图区还被刻度列
   *  往里让了一截（`containLabel`），于是名字永远比红框宽出去一截。ECharts 自己的
   *  `nameLocation:'end'` 把锚点放在**轴端点**（正好是绘图区左/右缘）；再把左轴设成
   *  `align:'right'`（文字从锚点向左伸）、右轴设成 `align:'left'`（向右伸），名字就落在
   *  绘图区**外面**，不压进图里。刻度列多宽都不用我们算。
   *  ⚠️ `nameTextStyle` 是纯数据 ⇒ 进得了产物那份 JSON。 */
  const yNameOption = (n: string | undefined, align: 'left' | 'right') =>
    n
      ? {
          name: n,
          nameLocation: 'end' as const,
          // 名字与绘图区上缘**留出明显的一道缝**（用户 2026-10-17：「下方间距再加点」；
          // 「不要在线上」）：4 → 18，名字浮在轴线上方。
          nameGap: 18,
          nameTextStyle: {
            color: T.tick,
            fontSize: 10,
            align,
            verticalAlign: 'bottom' as const,
            // 与**下方那列刻度数字**对齐（用户 2026-10-17：「左边和下方数据右对齐；右边和下方数据
            // 左对齐」）：ECharts 给刻度标签留的默认边距是 8px，名字用同样的 padding 往内收，
            // 左名右缘 = 左刻度右缘、右名左缘 = 右刻度左缘。
            padding: align === 'right' ? [0, 8, 0, 0] : [0, 0, 0, 8],
          },
        }
      : {}
  const tipLeft = horizontal ? undefined : axisNameOf('left')
  const tipRight = horizontal || !hasRight ? undefined : axisNameOf('right')
  /** 第二条数值轴（右轴 / 横向时是顶轴）。**不画分割线**：两根轴各画一套线会织成网格。 */
  const rightAxis = {
    type: 'value' as const,
    splitLine: { show: false },
    axisLabel: { color: T.tick },
    ...(() => {
      if (horizontal) {
        const n = axisNameOf('right')
        return n ? { name: n, ...axisNameStyleOf() } : {}
      }
      return yNameOption(tipRight, 'left')
    })(),
  }

  // 百分比堆叠：先按类别求和当分母，再把原值折成 0..100 的占比。**乘 100 是为了坐标轴**
  // ——轴上的标签是 `{value}%`（字符串模板，不能用函数），喂 0..1 就会把 50% 显示成「0.5%」。
  // 分母为 0 的类别保持 0（不产生 NaN：NaN 在图上是空白，看着跟「没数据」一样，比 0 更难查）
  const totals = percent ? cats.map((_, ri) => measures.reduce((s, mi) => s + toNum(rows[ri]?.[mi]), 0)) : []
  // 象形柱的裁剪基准：符号块按「全图最大值」折算，否则每根柱各按自己的值铺满，
  // 看着像每根都一样高（这正是这个图型唯一的语义）
  const peak = pictorial
    ? Math.max(1, ...rows.map((r) => measures.reduce((m, mi) => Math.max(m, toNum(r[mi])), 0)))
    : 0

  // 图例：`auto`（缺省）＝这一族原来的表达式（**多度量才画**，单度量那一条图例是废话）；
  // `none` 不画；`top`/`bottom` 按写的位置摆。底下同时有缩放条时图例上挪一格 ——
  // 两个都在 `bottom:0` 会叠在一起，而 ECharts 不会替你让位
  const spot = legendPos(style)
  const at =
    spot === undefined ? (measures.length > 1 ? { top: 0 } : undefined) : spot === null ? undefined : spot
  const legend = at && 'bottom' in at && style.zoom === true && !horizontal ? { bottom: 20 } : at
  // 缩放条：只在写了的时候发。**横向那几种的滑块竖在右边**（类目轴在 Y 上），所以让的是 grid.right
  const zoomed = style.zoom === true
  // 数值标签：柱族/折线族本来一个都没有，这里是纯新增
  const numbers = style.numbers === true
  const ref = style.refLine
  // 圆角只给柱子：堆叠柱每段各圆一次，串起来是一节节胶囊（所以适用表里没有堆叠柱）；
  // `radius:0` 不发键 —— 发了就等于把「不写 style」与「写了 style」的 option 变得不逐字节相同
  const radius = style.radius && style.radius > 0 ? style.radius : 0
  /** 轴名那一行**不与图例同排**（用户口径 2026-10-17：「不能和图例在一行」）：图例在顶时往下让
   *  一格，落在「图例 → 绘图区」之间那道空里；图例不在顶时就在画布最上面。
   *  名字现在由 ECharts 自己摆在绘图区上缘（`yNameOption`），这里只**给那一行留出 grid.top**。
   *  🔴 与图例之间**留一道明显的缝**（用户口径 2026-10-17：「图例和下方名称间距大些」）：
   *  图例占 0..20，名字落在 32（差 12px），绘图区再从 32+12+8 = 52 起。 */
  const grid = {
    left: 8,
    right: (zoomed && horizontal ? 26 : 16) + (horizontal && hasRight ? 28 : 0),
    // 顶上那 20px 只给「图例在顶上」；图例在底下时它的地方记在 bottom 上
    // 轴名那一行（ECharts 的原生 name）占的高度：图例在顶时它排在图例下面，
    // 否则就在画布最上面。
    top: (legend && 'top' in legend ? 32 : 12) + (horizontal && hasRight ? 20 : 0)
      + (tipLeft || tipRight ? (legend && 'top' in legend ? 30 : 22) : 0),
    bottom: zoomed && !horizontal ? 24 : legend && 'bottom' in legend ? 24 : 4,
    // 「把刻度标签算进 grid」那两笔。**写法是 echarts 6 换过的**：`containLabel` 现在算遗留——
    // 没注册 `LegacyGridContainLabel` 时它每进程往 stdout 打一条 `[ECharts] Specified
    // grid.containLabel but no use(LegacyGridContainLabel)`（走 `console.log`，不是 warn；
    // 同一条只打一次），并且转去另一条布局路。官方给的等价写法就是这两笔
    // （`echarts/types/dist/shared.d.ts`：「containLabel is equivalent to {outerBoundsMode:'same',
    // outerBoundsContain:'axisLabel'}」）。几何逐字不变——拿 display list 的包围盒比过
    // 10 个图型 × 600×300 与 240×140（两条路只差那个 clamp，这些尺寸里没吃到）。
    outerBoundsMode: 'same' as const,
    outerBoundsContain: 'axisLabel' as const,
  }

  const catAxis = {
    type: 'category' as const,
    data: cats,
    axisLine: { lineStyle: { color: T.axisLine } },
    axisLabel: { color: T.tick, hideOverlap: true },
  }
  const leftAxis = {
    type: 'value' as const,
    // 百分比堆叠的轴固定 0..100：不钉住的话 ECharts 会按最大值取整，看着像堆满了其实没有
    ...(percent ? { max: 100 } : {}),
    // 轴名见 `axisNameOf`：组合图上「一个度量一根轴」⇒ 「度量名(单位)」；其余情形仍是
    // 「全部度量同一个单位才写那一个单位」。**不写单位、也不写轴名时一个字节都不发**。
    ...(horizontal
      ? (() => {
          const n = axisNameOf('left')
          return n ? { name: n, ...axisNameStyleOf() } : {}
        })()
      : yNameOption(tipLeft, 'right')),
    splitLine: { lineStyle: { color: T.split } },
    axisLabel: { color: T.tick, ...(percent ? { formatter: '{value}%' } : {}) },
  }

  /** **hover 那一行的模板**：`{b0}`（类目）＋ 每系列一行 `{aN}: {cN}单位` ——
   *  单位**跟在数字后面**（用户口径 2026-10-16：「单位放到数字后面」，纠正了上一版把它并进
   *  series 名的写法）。
   *  ⚠️ 轴触发的 tooltip 由**根这一只**统一渲染（`series.tooltip` 只在 `trigger: 'item'` 时生效），
   *  而 option 里又不能写函数（会被 `JSON.stringify` 静默丢掉，见 `withColors`）⇒ 只能是字符串模板，
   *  下标写法 `{a0}`/`{c0}` 正是 ECharts 给多系列轴触发的那一套。
   *  ⚠️ 代价：自定义模板里没有颜色小圆点（那是默认渲染才有的）。这是这一串唯一动到的观感。
   *  ⚠️ **一个单位都没有 ⇒ 不发这一句**（option 与从前逐字节相同）。 */
  const hoverFmt = measures.some((mi) => unitOf(mi))
    ? '{b0}' + measures.map((mi, i) => `<br/>{a${i}}: {c${i}}${unitOf(mi) ?? ''}`).join('')
    : null
  return {
    color: palette,
    tooltip: hoverFmt ? { trigger: 'axis' as const, formatter: hoverFmt } : { trigger: 'axis' },
    // 🔴 **图例的水平对齐**（2026-10-16 用户：「图例要支持设置水平对齐方式，和标题同样的四项」）：
    //    与 `top`/`bottom` 那一档**互不干涉**（一个管纵向、一个管横向）。`undefined`／没写 ⇒
    //    **一个字节都不发** ⇒ 各家族原来的观感（ECharts 的缺省）不动。
    legend: legend
      ? {
          ...legend,
          ...(() => {
            const left = legendAlignOf(comp, ctx.legendAlign)
            return left ? { left } : {}
          })(),
          textStyle: { color: T.legend },
        }
      : undefined,
    grid,
    // 竖向图的左右轴名已交给 ECharts 的 `name`（贴绘图区两缘，见 `yNameOption`）——
    // 不再画 `graphic`：那两个锚点是**卡片内容盒**的角，不是红框（绘图区）的角。
    // 缩放条：横向图缩 Y（类目轴在 Y），其余缩 X。**只给滑块、不给滚轮档** —— 滑块看得见，
    // 报表是给别人看的，「能拖」得写在脸上；滚轮那一档在静态导出里连痕迹都没有。
    // **滑块自带那两段「首尾类目名」也关掉**（`showDetail`）：它悬在滑块两端的**外侧**，
    // 纵向图里垂到画布下面被切、横向图里顶到画布上边并盖住最后一个刻度；而这两段字与轴上的
    // 类目名完全重复，删掉不丢信息。缩放窗口本身靠滑块里的预览影子和轴上的类目名看
    ...(zoomed
      ? {
          dataZoom: [
            horizontal
              ? { type: 'slider' as const, showDetail: false, yAxisIndex: 0, right: 0, width: 14 }
              : { type: 'slider' as const, showDetail: false, xAxisIndex: 0, bottom: 0, height: 14 },
          ],
        }
      : {}),
    // 横向那几种把两轴对调：类目走 Y、数值走 X。**横向 + 右轴**（`h_combo` 那一族，2026-09-26 才
    // 有）两根数值轴都在 X 上：第二条画在**顶上**，不然两条轴的数字叠在一起。
    xAxis: horizontal
      ? hasRight
        ? [leftAxis, { ...rightAxis, position: 'top' as const }]
        : leftAxis
      : catAxis,
    // 右轴不画分割线：两根轴各画一套横线会织成网格，读起来比不画还乱
    yAxis: horizontal ? catAxis : hasRight ? [leftAxis, rightAxis] : leftAxis,
    series: measures.map((mi, i) => {
      const kind = kindOf(i)
      const raw = rows.map((r) => r[mi])
      return {
        // ⚠️ **series 名不带单位**（试过一版，用户 2026-10-16 纠正）：「单位放到数字后面」——
        // 名字上挂 `(元)` 是「名称(元): 100」，那是轴名的写法不是读数；而且图例也会跟着变。
        // 单位改由下面根 tooltip 那串模板写在**数字后面**。
        name: nameOf(mi),
        type: seriesType(kind),
        // 面积：**竖向渐变**（参考报表那一档：顶端 22% 不透明、底端透明），不再是 ECharts
        // 缺省那层半透明纯色 —— 纯色压在网格线上像一块补丁
        ...(kind === 'area'
          ? {
              areaStyle: {
                color: {
                  type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
                  colorStops: [
                    { offset: 0, color: fade(palette[i % palette.length], 0.22) },
                    { offset: 1, color: fade(palette[i % palette.length], 0) },
                  ],
                },
              },
            }
          : {}),
        // 阶梯线不加平滑：两者同时给时 ECharts 按阶梯画，留着 `smooth:true` 只会让源码与画面对不上。
        // **`step` 优先于 style** —— 手写 JSON 绕过面板塞进来的 `smooth:true` 也画不出「阶梯 + 平滑」
        ...(kind === 'line' || kind === 'area' ? { smooth: step ? false : (style.smooth ?? true) } : {}),
        // **点**：白底 + 本系列色的圆环（用户口径 2026-10-17，照着那张参考图「添加类似的曲线」）。
        // ECharts 缺省是一颗 4px 的**实心**小圆点，压在平滑线上几乎看不见；白底彩环那一档
        // 让「折到哪一个类目上」一眼可读，也不会把线本身糊成一串色块。
        // 环色取 `palette[i]`（线色来自调色板，环必须同色）；`itemStyle.color` 只管符号的**填充**，
        // 线的颜色仍归 ECharts。⚠️ 条件格式/高亮点上的逐项 `itemStyle` 会盖过这一层 —— 那是要的。
        ...(kind === 'line' || kind === 'area'
          ? {
              symbol: 'circle' as const,
              symbolSize: 7,
              // **实心彩点 + 一圈卡片底色的描边**（参考报表：`itemStyle: { color: 系列色,
              // borderColor: '#FFFFFF', borderWidth: 1 }`）。上一版做成了白底彩环 —— 那是把
              // 参考图看反了，这里改回来。
              itemStyle: {
                color: palette[i % palette.length],
                borderColor: theme.page.cardBg,
                borderWidth: 1,
              },
            }
          : {}),
        ...(step ? { step: 'middle' as const } : {}),
        // 普通柱：**渐变填充**（参考图那一档）＋ 圆角；象形柱与堆叠柱只吃圆角，不吃渐变
        ...(seriesType(kind) === 'bar' && !stacks(kind)
          ? {
              itemStyle: {
                ...(radius ? { borderRadius: radius } : {}),
                color: barFill(palette[i % palette.length], horizontal),
              },
            }
          : radius && kind === 'bar' ? { itemStyle: { borderRadius: radius } } : {}),
        // 数值标签：堆叠的写进段里（外面全是别人的段，写外面就找不到归属），
        // 横向的写在柱子右边，其余写在顶上。单位直接接在数后面（没有函数可用，见文件头那条）。
        // **位置与颜色按逐系列那份 `stacks(kind)` 判**：组合型里没进栈的折线，标签得跟柱族
        // 一样写在点上，写成「段内」的话 ECharts 会把它塞在哪儿全看运气
        ...(numbers
          ? {
              label: {
                show: true,
                position: stacks(kind) ? 'inside' : horizontal ? 'right' : 'top',
                color: stacks(kind) ? '#fff' : T.tick,
                fontSize: 10,
                formatter: (percent ? '{c}%' : '{c}') + (unitOf(mi) ?? ''),
              },
            }
          : {}),
        // 参考线：平均线交给 ECharts 自己算（它按**画出来的**值平均，百分比堆叠平均的是百分比），
        // 目标值按方向落到 x 或 y 上。**标签强制关**：markLine 的默认文案是 ECharts 内置的，
        // 而 chartOption 拿不到 locale（三个调用点都没有 i18n 入参），一开就是语言泄漏
        ...(ref
          ? {
              markLine: {
                silent: true,
                symbol: 'none',
                label: { show: false },
                lineStyle: { type: 'dashed' as const, color: T.legend },
                data: [
                  ref.kind === 'avg'
                    ? { type: 'average' as const }
                    : horizontal
                      ? { xAxis: ref.value }
                      : { yAxis: ref.value },
                ],
              },
            }
          : {}),
        // **象形那套符号配置只发给象形那一条**（按派生出来的系列类型判，不按形状判）：组合型里
        //  另外那几条是线，给线塞 `symbol:'rect'` + `symbolRepeat` 会在线上画出一串方块
        ...(seriesType(kind) === 'pictorialBar'
          ? {
              symbol: 'rect',
              symbolSize: ['60%', '100%'],
              symbolRepeat: 'fixed',
              symbolMargin: '-20%',
              symbolClip: true,
              symbolBoundingData: peak,
            }
          : {}),
        ...(stacks(kind) ? { stack: 'total' } : {}),
        // **挂哪根轴**：横向那几种的数值轴在 X 上（`h_combo` 那一族也有右轴），所以下标要挂
        //  `xAxisIndex`；照 `yAxisIndex` 写的话 ECharts 直接抛 `yAxis "1" not found`
        ...(hasRight
          ? horizontal
            ? { xAxisIndex: axisOf(i) === 'right' ? 1 : 0 }
            : { yAxisIndex: axisOf(i) === 'right' ? 1 : 0 }
          : {}),
        // 逐点取色走的是表格/KPI 那个同一个求值器；堆叠/百分比也按**原值**取色（规则说的是这一列，
        // 不是它被画成的比例）
        data: withColors(
          rows.map((r, ri) => {
            const v = toNum(r[mi])
            if (!percent) return v
            const total = totals[ri]
            return total > 0 ? (v / total) * 100 : 0
          }),
          pointColors(comp, nameOf(mi), raw, theme),
        ),
      }
    }),
  }
}

/** 甘特横轴上的一个日期 → **UTC 正午**的毫秒数；认不出回 null。
 *
 *  按正午而不是零点算：产物是发给别人看的，读者的时区与作者无关。按 UTC 零点算的话，
 *  UTC−5 的读者看到的日期会退回前一天；正午让 ±12h 内的时区都落在同一天。
 *
 *  认 `2026-01-05` / `2026/1/5` / `2026.1.5`，只给到月的按 1 号 —— 那种列若不认成日期，
 *  数值轴上 `toNum('2026-01')` 是 0，整张图的条全变成零长，比按 1 号算更糟。 */
function ganttMs(v: unknown): number | null {
  // **先砍掉时间那一段**（2026-09-26）：库里是 TIMESTAMP 的日期列（`2024-03-15T00:00:00`）
  // 在这条式子下面一个也认不出来，症状是**整张甘特图的条静默消失**（认不出 → null →
  // 条长算成零），而数据其实是好的。`dayOf` 那份没这个毛病（它的正则不带 `$`）。
  const m = /^\s*(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?\s*$/.exec(String(v ?? '').replace(/[T ].*$/, ''))
  if (!m) return null
  const mo = Number(m[2])
  const d = Number(m[3] ?? 1)
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
  return Date.UTC(Number(m[1]), mo - 1, d, 12)
}

/** 数值轴上的一个数；空与认不出的都回 null。
 *  **不能拿 `toNum` 顶替**：它在认不出时给 0，于是一个写错的格子会画出一根「从 0 开始」的条。 */
function ganttNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

/** 甘特的横轴按时间画还是按数值画（用户拍板「自动判」、不加控件）：**第 1 个度量列整列都
 *  认得成日期**才算时间轴。
 *
 *  只看第 1 列、不看第 2 列：`gantt_duration` 的第 2 列本来就是个数（工期），要它也像日期就
 *  永远判不成时间轴，而「日期起点 + 天数工期」恰恰是这个图型最自然的输入。
 *  另外要求「**整列**都是日期」：混着普通数字的日期列多半是数据没洗干净，那时按数值画每根条
 *  至少还画得出来，按时间画是整片空白。 */
function ganttTimeAxis(rows: unknown[][], mi: number | undefined): boolean {
  if (mi == null) return false
  let seen = 0
  for (const r of rows) {
    const cell = r[mi]
    if (cell === null || cell === undefined || cell === '') continue
    if (ganttMs(cell) === null) return false
    seen += 1
  }
  return seen > 0
}

/** 甘特可见条覆盖的那段区间 `[min(p,q), max(p,q)]`，摊成「偏移条的值 + 可见条的值」。
 *
 *  **两条必须跟 ECharts 的堆叠同号**：它把正值往上叠、负值往下叠（正负各叠各的），所以直白的
 *  「偏移 = 起点、可见 = 终点−起点」在碰到负数时会画错位置（起点为负时可见条从 0 起画）。
 *  三档按区间落在哪一侧分开算，画出来的都是 `[min, max]`：
 *
 *  - 整段非负：偏移 = lo（画 `[0, lo]`），可见 = hi−lo（落在 `[lo, hi]`）
 *  - 整段非正：偏移 = hi（画 `[hi, 0]`），可见 = lo−hi（落在 `[lo, hi]`）
 *  - 跨零：偏移 = lo（负，往画到 0），可见 = hi（正，从 0 画到 hi）—— 两段在 0 处接上
 *
 *  这样做而不是把负的条长夹成 0：夹掉等于把「结束早于开始」这个数据错误藏起来。
 *
 *  跨零那一档的两段**都得画出来**才算 `[min, max]`，而偏移条那条系列整体是透明的 ——
 *  所以它得按行上色（见 `ganttOption` 里那个 `paint`）。 */
function ganttSpan(p: number, q: number): [number, number] {
  const lo = Math.min(p, q)
  const hi = Math.max(p, q)
  if (lo >= 0) return [lo, hi - lo]
  if (hi <= 0) return [hi, lo - hi]
  return [lo, hi]
}

/** 甘特：**一个维度（任务名）+ 两个度量**，横向画成一条「开始 → 结束」的条。
 *
 *  ECharts 没有甘特系列 —— 官方那个甘特是 `series.custom` 的示例，矩形靠 `renderItem` **函数**
 *  画，而函数进不了 JSON 快照（见 `withColors`）。这里用两条**堆叠**横条凑出同一个几何：
 *  一条透明的偏移条（= 开始）打底，一条可见的条（= 条长）叠在它右边。整份 option 仍是纯数据。
 *
 *  两个图型读第 2 个度量的方式不同（`gantt_end` 是结束值、`gantt_duration` 是工期本身），
 *  所以没有「一个图型 + 一个开关」那一档：判别式猜错时两种读法画出来都是一根条，看不出错。 */
function ganttOption(ctx: ChartCtx): EChartsCoreOption {
  const { type, comp, rows, measures, cats, nameOf, palette, T, theme, style } = ctx
  const m1 = measures[0]
  const m2 = measures[1]
  const end = type === 'gantt_end'
  const time = ganttTimeAxis(rows, m1)
  const raw2 = rows.map((r) => (m2 == null ? undefined : r[m2]))
  const colors = pointColors(comp, m2 == null ? '' : nameOf(m2), raw2, theme)

  const offs: (number | null)[] = []
  const lens: (number | null)[] = []
  /** 每行的负半边要不要自己上色（只有跨零那档要，见下） */
  const paint: boolean[] = []
  const texts: string[] = []
  let lo = Infinity
  let hi = -Infinity
  for (const r of rows) {
    const a = m1 == null ? null : time ? ganttMs(r[m1]) : ganttNum(r[m1])
    const cell = m2 == null ? undefined : r[m2]
    // 这一行的**另一个端点**：`gantt_end` 是结束值，`gantt_duration` 是开始 + 工期
    let b: number | null = null
    if (a !== null) {
      if (end) {
        b = time ? ganttMs(cell) : ganttNum(cell)
      } else {
        const d = ganttNum(cell)
        // 时间轴上工期按**天**算：轴是毫秒，而工期那一列是人写的数；数值轴上两者同量纲，原样用
        if (d !== null) b = a + (time ? d * 86400000 : d)
      }
    }
    const span = a !== null && b !== null ? ganttSpan(a, b) : null
    // 任一端缺就**整行 null**：只写一条的后果是叠加基准退到 0，画出一根「从 0 开始」的假条
    offs.push(span ? span[0] : null)
    lens.push(span ? span[1] : null)
    // 跨零（开始为负、结束为正）那一行，偏移条画的**就是**区间的左半边，得跟着上色 ——
    // 偏移条整条系列是透明的，光靠可见条只画得出右半边。判据与 `ganttSpan` 第三档同形
    paint.push(span !== null && span[0] < 0 && span[1] > 0)
    texts.push(plainText(cell))
    // 极值取**这一行的两个端点**，不从 `span` 反推：三档里 `span` 两段的位置各不相同
    // （跨零那档第二段是**从 0 起**画的，`span[0] + span[1]` 并不是另一个端点），反推出来的
    // 轴会短一截 —— 条被切掉一截还照样画，不报错
    if (a !== null && b !== null) {
      lo = Math.min(lo, a, b)
      hi = Math.max(hi, a, b)
    }
  }

  // 轴的两端都**自己算**，两头都不用 ECharts 的自动 extent。取值：`min` = 最早的开始、
  // `max` = 最晚的结束。极值全等（每行都同日同起止）时轴会退化，给它一格宽度（时间轴一天）。
  // 条形图两端顶格是常态（甘特尤其如此），不留余量。一条条都算不出来的（空数据）就一条都不钉。
  const bounds = lo < Infinity ? { min: lo, max: hi > lo ? hi : lo + (time ? 86400000 : 1) } : {}
  // 系列挂哪根轴：时间轴那一档要两根轴，系列挂在隐藏的数值轴（见下）上
  const axisIndex = time ? 1 : 0

  const numbers = style.numbers === true
  const zoomed = style.zoom === true

  return {
    color: palette,
    tooltip: { trigger: 'axis' },
    // **不给图例**：可见的系列永远只有一条（偏移那条是隐形的），一条图例是废话——与
    // `cartesianOption` 的「单度量不画图例」同判据，只是这里判的不是度量个数而是可见条数。
    // `legend` 因此也不在 `CHART_STYLE_APPLIES` 里（`pruneChartStyle` 会摘掉它）。
    // 顺带绕开一个 ECharts 的坑：图例图标取的是**同下标那条系列**的颜色，于是偏移条那条
    // `color:'transparent'` 会让唯一的图例项画成一个看不见的色块 —— 实测给系列级 `itemStyle`
    // 或给 `legend.data` 项写 `itemStyle` 都改不动它。
    grid: {
      left: 8,
      // 缩放条竖在右边（类目轴在 Y 上），照 cartesianOption 横向那支让出 grid.right
      right: zoomed ? 26 : 16,
      top: 12,
      bottom: 4,
      outerBoundsMode: 'same' as const,
      outerBoundsContain: 'axisLabel' as const,
    },
    ...(zoomed
      ? {
          dataZoom: [
            { type: 'slider' as const, showDetail: false, yAxisIndex: 0, right: 0, width: 14 },
          ],
        }
      : {}),
    // 时间/数值轴在 X、类目轴在 Y（与横向柱同一套对调），`inverse` 让第一行任务在最上面。
    //
    // **时间那一档要两根 X 轴**，这是实测逼出来的：**堆叠柱在时间轴上不成立** —— ECharts 6.1 里
    // 时间轴上的第二条堆叠柱基准退到轴左端，可见条零宽（数值轴上同一条数据画得完全正确）。
    // 自动 extent 也在时间轴上失准（上限取到「最晚的那个**开始**」，把最后一段工期整个切掉），
    // 数值轴上却把堆叠算进去了（`[10,50]` 对 A10→30 / B20→50）。同一份数据两种轴两种结果。
    // 所以：`[0]` 时间轴只出刻度（日期文案要它），`[1]` 隐藏的数值轴承载系列（几何要它）。
    // 两根钉的是同一对数（毫秒），`show:false` 只关掉它自己的线和刻度，不动它给系列定位的本事。
    xAxis: time
      ? [
          {
            type: 'time' as const,
            ...bounds,
            splitLine: { lineStyle: { color: T.split } },
            // 刻度文案**自己钉死**：ECharts 的时间刻度按**模块加载时**的 locale 格式化
            // （`lang` 到不了这一层，`calNames` 也治不了它），不钉的话产物上的日期会跟着读者的
            // 浏览器语言变。代价是统一成 `2026-01-05` 这种写法，不本地化成「1月5日」
            axisLabel: { color: T.tick, formatter: '{yyyy}-{MM}-{dd}' },
          },
          { type: 'value' as const, ...bounds, show: false },
        ]
      : {
          type: 'value' as const,
          ...bounds,
          splitLine: { lineStyle: { color: T.split } },
          axisLabel: { color: T.tick },
        },
    yAxis: { ...catAxisOf(cats, T), inverse: true },
    series: [
      {
        // 偏移条：把可见条推到「开始」那个位置（= 区间左半边的底）。值必须占着（写成 null 基准会
        // 退回 0），所以那半边靠**透明**盖住而不是靠空。不进图例（名字不上 `legend.data`）、不响应鼠标
        type: 'bar' as const,
        name: m1 == null ? '' : nameOf(m1),
        xAxisIndex: axisIndex,
        stack: 'g',
        silent: true,
        tooltip: { show: false },
        itemStyle: { color: 'transparent' },
        // 跨零那一行例外：它画的负半边是区间本身的一部分，逐项改成和可见条同色。
        // 颜色取 `palette[0]` —— 可见条实渲出来就是这个色（四套主题都量过，是 ECharts 给
        // 「系列 1 却拿到第 0 号色」的那条内部规矩，别自己按 palette[1] 猜）
        data: offs.map((v, i) =>
          v === null || !paint[i] ? v : { value: v, itemStyle: { color: colors[i] ?? palette[0] } },
        ),
      },
      {
        type: 'bar' as const,
        name: m2 == null ? '' : nameOf(m2),
        xAxisIndex: axisIndex,
        stack: 'g',
        // 数值标签：**文本逐行预算好、当字符串模板塞进数据项**。时间轴上不能给 `{c}` ——
        // 那会把毫秒时间戳印在图上；而用原始单元格文本，与用户表里写的字完全一致
        ...(numbers
          ? { label: { show: true, position: 'right' as const, color: T.tick, fontSize: 10 } }
          : {}),
        data: lens.map((v, i) => {
          if (v === null) return null
          const color = colors[i]
          if (!color && !numbers) return v
          return {
            value: v,
            ...(color ? { itemStyle: { color } } : {}),
            ...(numbers ? { label: { formatter: texts[i] } } : {}),
          }
        }),
      },
    ],
  }
}

/** 饼 / 实心饼 / 玫瑰：只有第 1 个度量进画——别的度量在这个形状里没有位置（不是「忽略」，是
 *  一个圆盘切出来的每一瓣只能有一个数）。需求由 sidecar 的 CHART_NEEDS 把住。 */
function pieOption(ctx: ChartCtx): EChartsCoreOption {
  const { type, comp, rows, measures, cats, nameOf, palette, T, theme, style, unitOf } = ctx
  const m = measures[0]
  const raw = rows.map((r) => (m == null ? undefined : r[m]))
  // 饼族的图例一直是画着的（缺省就压在底下），所以这里 `auto` 与 `bottom` 同形；`none` 才不画
  const spot = legendPos(style)
  const legend = spot === undefined ? { bottom: 0 } : spot
  return {
    color: palette,
    tooltip: { trigger: 'item' },
    legend: legend ? { ...legend, textStyle: { color: T.legend } } : undefined,
    series: [
      {
        type: 'pie',
        // 数值标签：饼本来只印名字（ECharts 缺省 `{b}`），开了就在名字后面接上值。
        // 单位取**进画的那一个度量**（`m`）的：这张图只有它有位置放数
        ...(style.numbers === true ? { label: { formatter: `{b} {c}${unitOf(m) ?? ''}` } } : {}),
        // **hover 也要带上单位**（用户口径 2026-10-16：「图表 hover 显示的内容没有单位」）：
        // ECharts 的 tooltip 只认**字符串模板** —— option 最后会被 `JSON.stringify` 塞进快照，
        // 函数在那一步被静默丢掉（见 `withColors` 那段），所以这里拼的是字符串。
        // ⚠️ 只在真配了单位时才写这一句：不配 ⇒ option 逐字节与从前相同（基线判据钉着）。
        ...(unitOf(m) ? { tooltip: { formatter: `{b}: {c}${unitOf(m)}` } } : {}),
        ...(type === 'rose' ? { roseType: 'radius' as const } : {}),
        // 玫瑰的圆心留白：花瓣从内圈长出来才看得出「长短」而不是「扇形角度」
        radius: type === 'pie_plain' ? '62%' : type === 'rose' ? ['15%', '70%'] : ['40%', '68%'],
        data: rows.map((r, i) => {
          const v = m == null ? 0 : toNum(r[m])
          const c = pointColors(comp, m == null ? undefined : nameOf(m), raw, theme)[i]
          return { name: cats[i], value: v, ...(c ? { itemStyle: { color: c } } : {}) }
        }),
      },
    ],
  }
}

/** 气泡：第三个度量折算成点的直径（8..30px）。全列同值时给中间值——除以 0 会出 Infinity，
 *  而 Infinity 的 symbolSize 在 canvas 上是一块糊住的色斑。 */
function bubbleSize(v: number, lo: number, hi: number): number {
  if (!(hi > lo)) return 16
  return Math.round(8 + ((v - lo) / (hi - lo)) * 22)
}

/** 散点 / 气泡 / 涟漪散点：直角坐标系，但两轴都是**数值轴**（X = 第 1 个度量、Y = 第 2 个）。
 *  维度名进 tooltip —— 没有函数可用，靠数据项的 name 让 ECharts 默认 tooltip 带出来。 */
function xyOption(ctx: ChartCtx): EChartsCoreOption {
  const { type, comp, rows, measures, cats, nameOf, palette, T, theme, unitOf } = ctx
  const xi = measures[0] ?? -1
  const yi = measures[1] ?? xi
  const si = type === 'bubble' ? (measures[2] ?? -1) : -1
  const ys = rows.map((r) => (yi < 0 ? 0 : toNum(r[yi])))
  const cs = pointColors(comp, yi < 0 ? undefined : nameOf(yi), rows.map((r) => (yi < 0 ? undefined : r[yi])), theme)
  const sizes = si < 0 ? [] : rows.map((r) => toNum(r[si]))
  const lo = sizes.length ? Math.min(...sizes) : 0
  const hi = sizes.length ? Math.max(...sizes) : 0
  const valueAxis = (name: string, align: 'left' | 'right') => ({
    type: 'value' as const,
    name,
    // 名字都在轴尾：Y 那根往右长（left）、X 那根往左收（right）—— 见 `axisNameStyleOf` 那段
    nameTextStyle: { color: T.tick, fontSize: 10, align },
    nameGap: AXIS_NAME_GAP,
    splitLine: { lineStyle: { color: T.split } },
    axisLine: { lineStyle: { color: T.axisLine } },
    axisLabel: { color: T.tick },
  })
  return {
    color: palette,
    tooltip: { trigger: 'item' },
    // 「算进 grid」的那两笔只管刻度标签、不管轴名，所以上/右留出的余量是给两根轴的名字的
    // （写法为什么不是 `containLabel`：见 `cartesianOption` 里那一段）
    grid: { left: 8, right: 20, top: 24, bottom: 4, outerBoundsMode: 'same' as const, outerBoundsContain: 'axisLabel' as const },
    // 这两根轴**各自就是一个度量**（X = 第 1 个、Y = 第 2 个），所以单位逐轴取，
    // 「开盘(万元) / 成交量(股)」这种两轴两单位是它的正常形态
    xAxis: valueAxis(withUnit(xi < 0 ? '' : nameOf(xi), unitOf(xi)) ?? '', 'right'),
    yAxis: valueAxis(withUnit(yi < 0 ? '' : nameOf(yi), unitOf(yi)) ?? '', 'left'),
    series: [
      {
        type: type === 'effect_scatter' ? 'effectScatter' : 'scatter',
        // 涟漪只在首帧跑一次（render）：持续跑的话，导出的 PNG 每次抓到的相位都不同
        ...(type === 'effect_scatter'
          ? { showEffectOn: 'render' as const, rippleEffect: { scale: 2.6, brushType: 'stroke' as const } }
          : {}),
        symbolSize: si < 0 ? 10 : 12,
        data: rows.map((r, i) => ({
          value: [xi < 0 ? 0 : toNum(r[xi]), ys[i]],
          name: cats[i],
          ...(si < 0 ? {} : { symbolSize: bubbleSize(sizes[i], lo, hi) }),
          ...(cs[i] ? { itemStyle: { color: cs[i] } } : {}),
        })),
      },
    ],
  }
}

/** 漏斗：一行一瓣，按值从大到小排（`sort: 'descending'`）。 */
function funnelOption(ctx: ChartCtx): EChartsCoreOption {
  const { comp, rows, measures, cats, nameOf, palette, theme, style, unitOf } = ctx
  const m = measures[0]
  const raw = rows.map((r) => (m == null ? undefined : r[m]))
  return {
    color: palette,
    tooltip: { trigger: 'item' },
    series: [
      {
        type: 'funnel',
        sort: 'descending' as const,
        left: 8,
        right: 8,
        top: 12,
        bottom: 8,
        minSize: '0%',
        gap: 2,
        // 漏斗本来只印名字（ECharts 缺省 `{b}`），开了数值标签就在名字后面接上值与单位
        label: {
          position: 'inside' as const,
          color: '#fff',
          fontSize: 11,
          ...(style.numbers === true ? { formatter: `{b} {c}${unitOf(m) ?? ''}` } : {}),
        },
        data: rows.map((r, i) => {
          const v = m == null ? 0 : toNum(r[m])
          const c = pointColors(comp, m == null ? undefined : nameOf(m), raw, theme)[i]
          return { name: cats[i], value: v, ...(c ? { itemStyle: { color: c } } : {}) }
        }),
      },
    ],
  }
}

/** 仪表盘的刻度上限：把数抬到 1/2/5×10ⁿ 的下一档。**必须是纯数字**（函数进不了 option），
 *  所以「好看的刻度」只能在这里一次算死。0 与负数给 100：一个 0 上限的仪表盘是个空壳。 */
function niceCeil(v: number): number {
  if (!(v > 0)) return 100
  const p = Math.pow(10, Math.floor(Math.log10(v)))
  const n = v / p
  return (n < 1 ? 1 : n < 2 ? 2 : n < 5 ? 5 : 10) * p
}

/** 仪表盘：**只有一个数**，取第 1 个度量的首行（与 KPI 卡同一个口径）。 */
function gaugeOption(ctx: ChartCtx): EChartsCoreOption {
  const { measures, cats, nameOf, palette, T, dims, num, unitOf } = ctx
  const m = measures[0]
  const value = m == null ? 0 : num(0, m)
  // 标签：有维度列就用第 1 行的维度取值（「华东」），没有就退回度量名——与 kpiHtml 的字序一致
  const label = m == null ? (dims.length ? cats[0] ?? '' : '') : nameOf(m)
  return {
    color: palette,
    tooltip: { trigger: 'item' },
    series: [
      {
        type: 'gauge',
        min: 0,
        max: niceCeil(value),
        startAngle: 210,
        endAngle: -30,
        center: ['50%', '56%'],
        radius: '82%',
        axisLine: { lineStyle: { width: 12, color: [[1, T.split]] } },
        progress: { show: true, width: 12 },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: T.tick, fontSize: 9, distance: 12 },
        pointer: { width: 4, itemStyle: { color: T.legend } },
        anchor: { show: true, size: 8, itemStyle: { color: T.legend } },
        title: { offsetCenter: [0, '76%'], fontSize: 11, color: T.tick },
        // 值是纯数字（函数进不了 option）：千分位那套格式化在这里用不上，千级以上的数是直接印出来的。
        // 单位只能这样接在数字后面（tooltip 的 valueFormatter 只能是函数，进不了快照）
        detail: {
          valueAnimation: false,
          offsetCenter: [0, '42%'],
          fontSize: 18,
          color: T.legend,
          formatter: `{value}${unitOf(m) ?? ''}`,
        },
        data: [{ value, name: label }],
      },
    ],
  }
}

/** 雷达：**每根轴是一个度量、一条系列是一行**（与平行坐标同一个读法）。
 *  轴的上下限交给 ECharts 各轴自算——我们的度量列常常不同量纲（金额 600 与笔数 3），
 *  钉一个共用上限会把小数那根轴压成贴地的一条线。 */
function radarOption(ctx: ChartCtx): EChartsCoreOption {
  const { rows, measures, cats, nameOf, palette, T, style } = ctx
  const indicator = measures.map((mi) => ({ name: nameOf(mi) }))
  // 图例是滚动的那一支（LegendComponent 一并装上）；缺省压在底下。
  // 图例挪到顶上时雷达整体下移一格 —— 雷达的半径是写死的 62%，不下移就把轴名压在字底下
  const spot = legendPos(style)
  const legend = spot === undefined ? { bottom: 0 } : spot
  return {
    color: palette,
    tooltip: { trigger: 'item' },
    // 一条系列一行：行数是数据集的规模，图例得能滚（scroll 那支由 LegendComponent 一并装上）。
    // **不写 `data`**：雷达有 `legendVisualProvider`，ECharts 会自己从数据项的名字里收
    // ——写死了反而多一份要对齐的名单，而且第一维度有重名时（同一个区域的两行）那两份名单
    // 长得还不一样，图例上看着有四项、点一项却动了两个多边形
    legend: legend ? { type: 'scroll' as const, ...legend, textStyle: { color: T.legend } } : undefined,
    radar: {
      // 空结果时给两根占位轴：`indicator: []` 会让雷达坐标系整个不成立（图是空的，也不报错）
      indicator: indicator.length ? indicator : [{ name: '' }, { name: '' }, { name: '' }],
      center: legend && 'top' in legend ? ['50%', '54%'] : ['50%', '46%'],
      radius: '62%',
      axisName: { color: T.tick, fontSize: 10 },
      axisLine: { lineStyle: { color: T.split } },
      splitLine: { lineStyle: { color: T.split } },
      splitArea: { show: false },
    },
    series: [
      {
        type: 'radar',
        symbolSize: 4,
        lineStyle: { width: 1.5 },
        areaStyle: { opacity: 0.12 },
        data: rows.map((r, i) => ({ name: cats[i], value: measures.map((mi) => toNum(r[mi])) })),
      },
    ],
  }
}

/** 热力图 / 日历 / 矩阵共用的那条色阶（visualMap）。这三族都是「一格一值、颜色编码值」，
 *  所以颜色只能由色阶统一给——条件格式的逐点取色在这里没有位置（同一个格子两个色源必然打架）。
 *
 *  `min`/`max` 取**数据自己的取值范围**、不是从 0 起：月度销售额都在 90~100 之间时，
 *  0 起点会把整片格子压成同一个浅色，图就白画了。 */
function scaleBar(vals: number[], theme: ReportTheme, palette: string[]) {
  return {
    min: vals.length ? Math.min(...vals) : 0,
    max: vals.length ? Math.max(...vals) : 0,
    calculable: true,
    orient: 'horizontal' as const,
    left: 'center',
    bottom: 4,
    itemWidth: 12,
    itemHeight: 90,
    textStyle: { color: theme.ec.tick },
    inRange: { color: [theme.scale[0], palette[0]] },
  }
}

/** 热力图：**两个维度当两轴、一个度量当颜色**（第 3 个及以后的度量没有位置）。
 *  颜色由 visualMap 统一给（所以这一族不吃条件格式的逐点取色——同一个格子两个色源必然打架）。 */
function heatmapOption(ctx: ChartCtx): EChartsCoreOption {
  const { rows, dims, measures, palette, T, theme, style, unitOf } = ctx
  const d0 = dims[0]
  const d1 = dims[1]
  const m = measures[0]
  const xs: string[] = []
  const ys: string[] = []
  const pts = rows.map((r) => {
    const x = d0 == null ? '' : plainText(r[d0])
    const y = d1 == null ? '' : plainText(r[d1])
    if (!xs.includes(x)) xs.push(x)
    if (!ys.includes(y)) ys.push(y)
    return [x, y, m == null ? 0 : toNum(r[m])]
  })
  const vals = pts.map((p) => p[2] as number)
  return {
    tooltip: { position: 'top' as const, trigger: 'item' },
    // 底下那条 44 是给色阶条的：它横在轴下面，不留出来就压在类目名上
    grid: { left: 8, right: 8, top: 8, bottom: 44, outerBoundsMode: 'same' as const, outerBoundsContain: 'axisLabel' as const },
    xAxis: { ...catAxisOf(xs, T), splitArea: { show: true } },
    yAxis: { ...catAxisOf(ys, T), splitArea: { show: true } },
    visualMap: scaleBar(vals, theme, palette),
    series: [
      {
        type: 'heatmap',
        data: pts,
        // 数值标签：热力图本来明确关着（`show:false`）。格子底色由 visualMap 从浅到深连续铺，
        // 一格一个色，**单色的字在两端必有一端读不出来** —— 所以字用白、描一圈深边，
        // 这是唯一能同时压住最浅格与最深格的做法（`formatter` 只能用字符串模板，没有函数可用）
        //
        // `{@[2]}` 不是 `{c}`：这一族的数据项是**数组**（`[x, y, 值]`），`{c}` 求值出来是
        // 整个数组拼成的串（「华东,一月,10万元」），`{@[n]}` 才是按下标取那一格。
        // 直角轴那几族的 `{c}` 是对的——它们的数据项就是个裸数字。
        label:
          style.numbers === true
            ? {
                show: true,
                color: '#fff',
                textBorderColor: 'rgba(0,0,0,.45)',
                textBorderWidth: 2,
                fontSize: 10,
                formatter: `{@[2]}${unitOf(m) ?? ''}`,
              }
            : { show: false },
        itemStyle: { borderColor: theme.page.cardBg, borderWidth: 1 },
      },
    ],
  }
}

/** 日期取值 → `YYYY-MM-DD`。认这几种写法：`2026-01-05`、`2026/1/5`、`20260105`，
 *  以及带时间的 ISO 串（`2026-01-05T08:00:00+08:00`，只取日期那一段）。
 *
 *  **认不出来的一律丢**：日历上没有「这一格该放哪」的答案，硬塞进 `new Date(NaN)` 会让
 *  整个坐标系画不出来——少几格比整张图空白强。也**不猜** `05/01/2026` 这种月日顺序有歧义的
 *  写法（哪一面猜错了都是静默画错）。
 *
 *  这不是「类型判断」，是**格式判断**：取数结果里列只带 `dimension`/`measure` 角色、
 *  从来没有类型，日期到客户端就是字符串（sidecar 那边 `.isoformat()` 出来的）。 */
export function dayOf(v: unknown): string | null {
  const m = /^\s*(\d{4})[-/.]?(\d{1,2})[-/.]?(\d{1,2})/.exec(String(v ?? ''))
  if (!m) return null
  const mo = Number(m[2])
  const d = Number(m[3])
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
  return `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** 日历那圈星期名 / 月份名，以及「一周从哪天起」——**日历要问一个语言的全部东西**。
 *
 *  ECharts 自己那套只有中文与英文两份，而且是**按渲染环境的语言挑**的（模块加载时读一次
 *  `document.documentElement.lang`）。产物是发给别人看的，读者的环境语言与作者无关，所以
 *  这一处的语言必须由我们写进 option，不能交给它猜。
 *
 *  用 `Intl` 现算数组、而不是给 ECharts 的 `nameMap: 'ZH' | 'EN'`：中文与英文算出来与内置
 *  那两份**逐字相同**（`weekday:'narrow'` → `日一二三四五六`、`month:'short'` → `1月`；英文
 *  → `S M T W T F S` / `Jan`…），而它还认得语言包里将来会长出来的别的语言（日文
 *  `日月火水木金土`、法文 `dim.`…）——写死那两套字符串就只剩中英两种。产物里那条自绘的筛选
 *  日历也是这个口径（`report-export.ts` 的 `filterRuntimeJs`），连兜底值都同一个。
 *
 *  **下标基准是「周日在前」**，与内置那两份数组一致：`nameMap` 永远按 `getDay()` 取值，
 *  `firstDay` 只决定先画哪一列（实测 `firstDay: 1` 画出来是 `一…日`），两者互不干扰。 */
function calNames(lang: string): { days: string[]; months: string[]; firstDay: number } {
  // 2024-01-07 是周日。锚在 UTC 上算：本地时区会把这一天挪到别的星期去
  const sunday = Date.UTC(2024, 0, 7)
  const days: string[] = []
  for (let i = 0; i < 7; i += 1) {
    days.push(new Intl.DateTimeFormat(lang, { weekday: 'narrow', timeZone: 'UTC' }).format(sunday + i * 86400000))
  }
  const months: string[] = []
  for (let m = 0; m < 12; m += 1) {
    months.push(new Intl.DateTimeFormat(lang, { month: 'short', timeZone: 'UTC' }).format(Date.UTC(2024, m, 15)))
  }
  // 中文习惯周一开头、英文习惯周日开头。`Intl` 不管这件事，产物筛选栏那条 `weekStart` 同判据
  return { days, months, firstDay: lang.toLowerCase().startsWith('zh') ? 1 : 0 }
}

/** 日历热力图：**一个维度当日期、一个度量当颜色**（与热力图同一个系列，只是坐标系换成日历）。
 *
 *  与热力图的三处不同：
 *  - 日期列要**先认成日期**才能落到格子上（见 `dayOf`），认不出的行直接不画；
 *  - 画布范围取**数据自己的跨度**（最早那天 → 最晚那天），不是数据所在的那一整年——
 *    一个月的日报就画一个月。ECharts 的 `range` 给数组时画的是**一块连续的日历**，
 *    跨年会给一个 `2025-2026` 的年份标签，不会上下摞成两块；
 *  - 星期/月份那圈字是 ECharts **内置**的，得由我们按调用方的语言写死（见 `calNames`）。 */
function calendarOption(ctx: ChartCtx): EChartsCoreOption {
  const { rows, dims, measures, palette, theme, style, lang, unitOf } = ctx
  const d = dims[0]
  const m = measures[0]
  const pts: [string, number][] = []
  for (const r of rows) {
    const day = d == null ? null : dayOf(r[d])
    if (day) pts.push([day, m == null ? 0 : toNum(r[m])])
  }
  const days = pts.map((p) => p[0]).sort()
  const first = days[0]
  const last = days[days.length - 1]
  // 只有一天时给「那个月」，否则给首尾两天。一格日期都没有（日期列认不出来）时退回当年：
  // 画一张空日历，用户看得出来是「日期这一列不对」，比抛错或退回柱状图都好查
  const range: string | [string, string] =
    first === undefined ? String(new Date().getFullYear()) : first === last ? first.slice(0, 7) : [first, last]
  const { days: dayNames, months: monthNames, firstDay } = calNames(lang)
  return {
    tooltip: { position: 'top' as const, trigger: 'item' },
    visualMap: scaleBar(pts.map((p) => p[1]), theme, palette),
    calendar: {
      range,
      // 底下那条 44 与热力图同数，留给色阶条
      top: 20,
      right: 8,
      bottom: 44,
      left: 8,
      // 格子铺满可用空间：报表磁贴从 2×4 到 6×10 都有，写死尺寸没有哪个能通用
      cellSize: ['auto', 'auto'] as [string, string],
      // 空格子的底色与边框都从主题来。ECharts 缺省是白底 + #ccc 边：白底压在 `screen`
      // 那套深色主题上是一块刺眼的白，边框也比这套主题里任何一条线都重
      itemStyle: { color: theme.ec.split, borderColor: theme.page.cardBg, borderWidth: 1 },
      // 星期/月份那圈字自己给（见 `calNames`）。`firstDay` 挂在 dayLabel 上，只换列序
      dayLabel: { color: theme.ec.tick, fontSize: 10, nameMap: dayNames, firstDay },
      monthLabel: { color: theme.ec.tick, fontSize: 10, nameMap: monthNames },
      yearLabel: { color: theme.ec.legend, fontSize: 11 },
    },
    series: [
      {
        type: 'heatmap',
        coordinateSystem: 'calendar',
        data: pts,
        // 日历的格子只有两格宽，字挤不下 —— 所以**只在用户明确要数值时才画**，
        // 且比热力图那套小一号。`{@[1]}` 是「取数据项的第 2 格」（`[日期, 值]`）
        label:
          style.numbers === true
            ? {
                show: true,
                color: '#fff',
                textBorderColor: 'rgba(0,0,0,.45)',
                textBorderWidth: 2,
                fontSize: 9,
                formatter: `{@[1]}${unitOf(m) ?? ''}`,
              }
            : { show: false },
      },
    ],
  }
}

/** 矩阵热力图：读数与热力图**完全一样**（两个维度当两轴、一个度量当颜色），
 *  差别只在坐标系：`matrix` 的两轴是**树**，`x`/`y` 的每一项都可以写成
 *  `{ value: '甲', children: ['A1','A2'] }`，表头会分两层画出来（区域 → 城市）。
 *
 *  **`show: true` 不能省**：`MatrixDim.shouldShow()` 读的就是它，缺省是**不画**表头的——
 *  省掉之后得到一张没有任何标签的色块图（option 完全正确、ECharts 一声不吭）。 */
function matrixOption(ctx: ChartCtx): EChartsCoreOption {
  const { rows, dims, measures, palette, theme, style, unitOf } = ctx
  const d0 = dims[0]
  const d1 = dims[1]
  const m = measures[0]
  const pts: [string, string, number][] = rows.map((r) => [
    d0 == null ? '' : plainText(r[d0]),
    d1 == null ? '' : plainText(r[d1]),
    m == null ? 0 : toNum(r[m]),
  ])
  // 轴上的名字按**首次出现**去重（与热力图同一条规矩），顺序就是数据里读到的顺序
  const xNames = [...new Set(pts.map((p) => p[0]))]
  const yNames = [...new Set(pts.map((p) => p[1]))]
  return {
    tooltip: { position: 'top' as const, trigger: 'item' },
    visualMap: scaleBar(pts.map((p) => p[2]), theme, palette),
    matrix: {
      x: { data: xNames, show: true, label: { color: theme.ec.tick, fontSize: 10 } },
      y: { data: yNames, show: true, label: { color: theme.ec.tick, fontSize: 10 } },
      // 上下留出表头的位置，底下的 44 与热力图同数（色阶条）
      top: 28,
      bottom: 44,
      left: 8,
      right: 8,
      itemStyle: { borderColor: theme.page.cardBg },
    },
    series: [
      {
        type: 'heatmap',
        coordinateSystem: 'matrix',
        data: pts,
        label:
          style.numbers === true
            ? {
                show: true,
                color: '#fff',
                textBorderColor: 'rgba(0,0,0,.45)',
                textBorderWidth: 2,
                fontSize: 10,
                formatter: `{@[2]}${unitOf(m) ?? ''}`,
              }
            : { show: false },
      },
    ],
  }
}

/** 类目轴（热力图与直角轴那一族共用这一份形状） */
function catAxisOf(data: string[], T: ReportTheme['ec']) {
  return {
    type: 'category' as const,
    data,
    axisLine: { lineStyle: { color: T.axisLine } },
    axisLabel: { color: T.tick, hideOverlap: true },
  }
}

/** 桑基 / 关系图 / 和弦：**两个维度当两端、一个度量当流量**。三者数据形状完全一样
 *  （节点表 + 连线表），差别只在布局与观感上，所以共用一个取数器。
 *
 *  负值一律夹成 0：这三种图型画的是「流量」，负的流量在几何上没有位置
 *  （桑基会把整条连线画反、和弦直接忽略该值）。 */
function flowOption(ctx: ChartCtx): EChartsCoreOption {
  const { type, rows, dims, measures, palette, T } = ctx
  const d0 = dims[0]
  const d1 = dims[1]
  const m = measures[0]
  const seen = new Map<string, true>()
  const links = rows.map((r) => {
    const source = d0 == null ? '' : plainText(r[d0])
    const target = d1 == null ? '' : plainText(r[d1])
    // 两列共用一个节点表：桑基/和弦里同一个名字就是同一个节点，重名的两端本来也该合并
    for (const n of [source, target]) if (n && !seen.has(n)) seen.set(n, true)
    return { source, target, value: Math.max(0, m == null ? 0 : toNum(r[m])) }
  })
  const data = [...seen.keys()].map((name) => ({ name }))
  const label = { color: T.legend, fontSize: 10 }

  if (type === 'graph') {
    return {
      color: palette,
      tooltip: { trigger: 'item' },
      series: [
        {
          type: 'graph',
          layout: 'force' as const,
          roam: false,
          data,
          links,
          symbolSize: 8,
          label: { ...label, show: true, position: 'right' as const },
          force: { repulsion: 60, edgeLength: 40, gravity: 0.1 },
          lineStyle: { color: T.axisLine, curveness: 0.1, opacity: 0.6 },
          emphasis: { focus: 'adjacency' as const },
        },
      ],
    }
  }
  if (type === 'chord') {
    return {
      color: palette,
      tooltip: { trigger: 'item' },
      series: [
        {
          type: 'chord',
          data,
          links,
          label,
          edgeLabel: { show: false },
          lineStyle: { opacity: 0.5 },
          itemStyle: { borderWidth: 0 },
          emphasis: { focus: 'adjacency' as const },
        },
      ],
    }
  }
  return {
    color: palette,
    tooltip: { trigger: 'item' },
    series: [
      {
        type: 'sankey',
        left: 8,
        right: 8,
        top: 8,
        bottom: 8,
        nodeWidth: 10,
        nodeGap: 8,
        data,
        links,
        label,
        itemStyle: { borderWidth: 0 },
        lineStyle: { color: 'gradient' as const, opacity: 0.4, curveness: 0.5 },
        emphasis: { focus: 'adjacency' as const },
      },
    ],
  }
}

/** 主题河流：**两个维度 + 一个度量**，读法是「时间轴 = 第 1 个维度、色带 = 第 2 个维度」。
 *  数据项的形状由 ECharts 定死：`[时间, 数值, 名称]`。 */
function riverOption(ctx: ChartCtx): EChartsCoreOption {
  const { rows, dims, measures, palette, T, style } = ctx
  const d0 = dims[0]
  const d1 = dims[1]
  const m = measures[0]
  const axis: string[] = []
  const data = rows.map((r) => {
    const t = d0 == null ? '' : plainText(r[d0])
    if (!axis.includes(t)) axis.push(t)
    return [t, m == null ? 0 : toNum(r[m]), d1 == null ? '' : plainText(r[d1])]
  })
  const spot = legendPos(style)
  const legend = spot === undefined ? { bottom: 0 } : spot
  return {
    color: palette,
    tooltip: { trigger: 'axis' },
    // 色带是「第 2 个维度」的取值，条数就是图例条数 —— 与雷达同理，得能滚
    legend: legend ? { type: 'scroll' as const, ...legend, textStyle: { color: T.legend } } : undefined,
    // 河流用单轴（singleAxis）而不是直角坐标系：它只有一根时间轴，没有值轴
    singleAxis: {
      type: 'category' as const,
      data: axis,
      // 图例挪到顶上时给它腾出那一格。底下那 44 是「图例 + 轴标签」共用的，无论图例在不在都留着
      // —— 收回它会把类目名压在轴线上，而这只在「用户明确关了图例」时才看得出来
      top: legend && 'top' in legend ? 32 : 8,
      bottom: 44,
      left: 8,
      right: 16,
      axisLine: { lineStyle: { color: T.axisLine } },
      axisLabel: { color: T.tick, hideOverlap: true },
      splitLine: { lineStyle: { color: T.split } },
    },
    series: [{ type: 'themeRiver', emphasis: { focus: 'series' as const }, label: { show: false }, data }],
  }
}

/** 矩形树图 / 旭日 / 树图：**维度按层嵌套、度量当面积**。两个维度就是「父 → 子」两层，
 *  一个维度就是平铺一层。三者共用这一棵节点树，只在最后的观感上分。 */
function hierarchyOption(ctx: ChartCtx): EChartsCoreOption {
  const { type, rows, dims, measures, palette, T, theme, dimName, drill } = ctx
  const d0 = dims[0]
  const d1 = dims[1]
  const m = measures[0]
  /** `sp.i` 是**行号**，只为下钻而盖：层级图的父节点是聚出来的，`params.data` 上没有「第几行」
   *  这条信息，而点击要拿它回查取值（§3.5）。父节点盖**组里第一行**的号——那正是它自己的名字
   *  所在的那一行，所以点父节点锁的是它自己、点叶子锁的是叶子所在的那一组（一次只前进一层）。 */
  interface Node {
    name: string
    value: number
    children?: Node[]
    sp?: { i: number }
  }
  const nodes: Node[] = []
  // 用 Map 不用对象：维度取值是数据里来的，`__proto__` 这种键配普通对象会串到原型上
  const index = new Map<string, number>()
  for (let ri = 0; ri < rows.length; ri += 1) {
    const r = rows[ri]
    const parent = d0 == null ? '' : plainText(r[d0])
    const v = m == null ? 0 : toNum(r[m])
    if (d1 == null) {
      nodes.push({ name: parent || String(nodes.length + 1), value: v, ...(drill ? { sp: { i: ri } } : {}) })
      continue
    }
    const child = plainText(r[d1])
    let at = index.get(parent)
    if (at == null) {
      at = nodes.push({ name: parent, value: 0, children: [], ...(drill ? { sp: { i: ri } } : {}) }) - 1
      index.set(parent, at)
    }
    nodes[at].value += v
    nodes[at].children!.push({ name: child, value: v, ...(drill ? { sp: { i: ri } } : {}) })
  }
  const border = { borderColor: theme.page.cardBg, borderWidth: 1 }

  if (type === 'sunburst') {
    return {
      color: palette,
      tooltip: { trigger: 'item' },
      series: [
        {
          type: 'sunburst',
          radius: [0, '92%'],
          center: ['50%', '52%'],
          data: nodes,
          label: { color: '#fff', fontSize: 10, minAngle: 8 },
          itemStyle: border,
          emphasis: { focus: 'ancestor' as const },
        },
      ],
    }
  }
  if (type === 'tree') {
    // 树图只要**一个**根：平铺出来的一层挂到一个「列名」当名的根底下（「地区」）
    const root = { name: dimName(0) || '', value: nodes.reduce((s, n) => s + n.value, 0), children: nodes }
    return {
      color: palette,
      tooltip: { trigger: 'item' },
      series: [
        {
          type: 'tree',
          data: [root],
          left: 8,
          right: 96,
          top: 8,
          bottom: 8,
          symbolSize: 6,
          // 默认点一下折叠一层：报表里的图是「一次看全」的，点了就缩回去反而像坏了
          expandAndCollapse: false,
          initialTreeDepth: 2,
          label: { position: 'left' as const, verticalAlign: 'middle' as const, align: 'right' as const, color: T.legend, fontSize: 10 },
          leaves: { label: { position: 'right' as const, align: 'left' as const } },
          lineStyle: { color: T.axisLine, width: 1 },
          itemStyle: { borderWidth: 0 },
        },
      ],
    }
  }
  return {
    color: palette,
    tooltip: { trigger: 'item' },
    series: [
      {
        type: 'treemap',
        data: nodes,
        roam: false,
        nodeClick: false,
        breadcrumb: { show: false },
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        label: { color: '#fff', fontSize: 11 },
        upperLabel: { show: true, color: T.legend, fontSize: 10, height: 16 },
        itemStyle: { ...border, gapWidth: 1 },
        levels: [{ itemStyle: { borderWidth: 0, gapWidth: 2 } }],
      },
    ],
  }
}

/** 极坐标柱：类目绕圈排（angleAxis）、数值往外长（radiusAxis），堆叠档只多一个 stack。 */
function polarOption(ctx: ChartCtx): EChartsCoreOption {
  const { type, comp, rows, measures, cats, nameOf, palette, T, theme, style, unit, unitOf } = ctx
  const stacked = type === 'polar_stack_bar'
  // 图例：`auto` ＝这一族原来的表达式（**多度量才画**、压在底下），`none` 不画，其余按写的摆
  const spot = legendPos(style)
  const legend = spot === undefined ? (measures.length > 1 ? { bottom: 0 } : undefined) : spot
  return {
    color: palette,
    tooltip: { trigger: 'item' },
    legend: legend ? { ...legend, textStyle: { color: T.legend } } : undefined,
    // 图例在顶上时整块下移一格：极坐标的半径是写死的 66%，不下移就把角度轴的类目名压在图例底下
    polar: { center: ['50%', legend && 'top' in legend ? '54%' : '46%'], radius: [16, '66%'] },
    angleAxis: {
      type: 'category' as const,
      data: cats,
      startAngle: 90,
      axisLine: { lineStyle: { color: T.axisLine } },
      axisLabel: { color: T.tick, fontSize: 10, hideOverlap: true },
    },
    radiusAxis: {
      // 数值轴本来没有名字，所以这里就是单位本身（与直角坐标那族同一个口径：**全度量一致才写**）
      ...(unit ? { name: unit, nameTextStyle: { color: T.tick, fontSize: 10 } } : {}),
      axisLine: { lineStyle: { color: T.axisLine } },
      axisLabel: { color: T.tick, fontSize: 10 },
      splitLine: { lineStyle: { color: T.split } },
    },
    series: measures.map((mi) => ({
      name: nameOf(mi),
      type: 'bar',
      coordinateSystem: 'polar' as const,
      ...(stacked ? { stack: 'total' } : {}),
      // 数值标签写在柱子里面（外面是别人的柱子，写外面就找不到归属）
      ...(style.numbers === true
        ? {
            label: {
              show: true,
              position: 'inside' as const,
              color: '#fff',
              fontSize: 10,
              formatter: `{c}${unitOf(mi) ?? ''}`,
            },
          }
        : {}),
      data: withColors(
        rows.map((r) => toNum(r[mi])),
        pointColors(comp, nameOf(mi), rows.map((r) => r[mi]), theme),
      ),
    })),
  }
}

/** 按位读的图型（K 线 4 列、箱线 5 列）在列数不够时把最后一位补齐：画出来是一根扁的，
 *  但**不会抛**。真正把住列数的是 sidecar 的校验与右栏那句提示，渲染这一侧只保证不炸
 *  ——「取不到数也不许炸」是 `report-parity.spec` 钉着的一条。 */
function padTo(v: number[], n: number): number[] {
  const out = v.slice(0, n)
  while (out.length < n) out.push(out.length ? out[out.length - 1] : 0)
  return out
}

/** K 线：**四个度量按位读作 开/收/低/高**（ECharts 的数据项顺序就是这个）。
 *  颜色是**红涨绿跌**（国内习惯）：所以阳线取 `tone.bad`（红）、阴线取 `tone.good`（绿）
 *  ——名字看着反，含义是对的，改的时候别按名字直觉调。 */
function candlestickOption(ctx: ChartCtx): EChartsCoreOption {
  const { rows, measures, cats, nameOf, palette, T, theme, style } = ctx
  const up = theme.tone.bad
  const down = theme.tone.good
  const zoomed = style.zoom === true
  return {
    color: palette,
    tooltip: { trigger: 'axis' },
    grid: { left: 8, right: 16, top: 12, bottom: zoomed ? 24 : 4, outerBoundsMode: 'same' as const, outerBoundsContain: 'axisLabel' as const },
    xAxis: catAxisOf(cats, T),
    yAxis: { type: 'value' as const, splitLine: { lineStyle: { color: T.split } }, axisLabel: { color: T.tick } },
    ...(zoomed ? { dataZoom: [{ type: 'slider' as const, showDetail: false, xAxisIndex: 0, bottom: 0, height: 14 }] } : {}),
    series: [
      {
        name: nameOf(measures[0] ?? 0) || 'K线',
        type: 'candlestick',
        data: rows.map((r) => padTo(measures.map((mi) => toNum(r[mi])), 4)),
        itemStyle: { color: up, color0: down, borderColor: up, borderColor0: down },
      },
    ],
  }
}

/** 箱线：**五个度量按位读作 最小/下四分位/中位/上四分位/最大**（ECharts 的数据项顺序）。 */
function boxplotOption(ctx: ChartCtx): EChartsCoreOption {
  const { rows, measures, cats, palette, T, theme, style } = ctx
  const zoomed = style.zoom === true
  return {
    color: palette,
    tooltip: { trigger: 'item' },
    grid: { left: 8, right: 16, top: 12, bottom: zoomed ? 24 : 4, outerBoundsMode: 'same' as const, outerBoundsContain: 'axisLabel' as const },
    xAxis: catAxisOf(cats, T),
    yAxis: { type: 'value' as const, splitLine: { lineStyle: { color: T.split } }, axisLabel: { color: T.tick } },
    ...(zoomed ? { dataZoom: [{ type: 'slider' as const, showDetail: false, xAxisIndex: 0, bottom: 0, height: 14 }] } : {}),
    series: [
      {
        type: 'boxplot',
        data: rows.map((r) => padTo(measures.map((mi) => toNum(r[mi])), 5)),
        // 盒体用**主题色阶的浅端**填、主色描边：默认的纯白盒子在四种主题下都糊在卡片底上
        itemStyle: { color: theme.scale[1], borderColor: palette[0], borderWidth: 1.5 },
      },
    ],
  }
}

/** 平行坐标：**每根轴是一个度量、一条折线是一行**（与雷达同一个读法，只是摊平了）。 */function parallelOption(ctx: ChartCtx): EChartsCoreOption {
  const { rows, measures, nameOf, palette, T } = ctx
  return {
    color: palette,
    parallel: {
      left: 8,
      right: 16,
      top: 24,
      bottom: 8,
      parallelAxisDefault: {
        axisLine: { lineStyle: { color: T.axisLine } },
        axisTick: { show: false },
        axisLabel: { color: T.tick, fontSize: 10 },
        splitLine: { lineStyle: { color: T.split } },
      },
    },
    parallelAxis: measures.map((mi, i) => ({ dim: i, name: nameOf(mi) })),
    series: [
      {
        type: 'parallel',
        smooth: true,
        lineStyle: { width: 1.5, opacity: 0.6 },
        data: rows.map((r) => measures.map((mi) => toNum(r[mi]))),
      },
    ],
  }
}

/** 一次点击要的那点材料：数据项序 → 要锁的**原值**（§3.5 那张逐族表的唯一实现）。 */
export interface ChartDrillMap {
  /** 数据项序 → 该锁的原值。空表 = 这张图没有可点的取值（连维度列都没有） */
  values: unknown[]
  /** 数据项**不是**结果行：层级图的节点自己盖着行号（`sp.i`），`dataIndex` 对它们没有意义 */
  node: boolean
}

/** 点一个数据项要锁哪个值（下钻的取法只有这一处，产物与屏幕共用，见 `report-export`）。

  两件事各走各的：**值认位置**（结果里第一个维度列的那一格），**层名认卡片阶梯的第 j 级**
  （`view.drill.names[j]`，它总是语义名）。深度 0 时两者对不上的正是「轴上那一维写成对象形态」
  那种卡片：`_dim_ref` 给对象维度的输出列名是**物理列名**（`订单日期`），而 `L[0]` 是语义名
  （`订单日期月`）。拿列名当层名，锁下去的取值会落到 `drillGrain` 里不存在的键上——一个都没
  收窄，而画面上看不出任何异常，这正是本仓最贵的那类错。

  `values` 的下标是**数据项序**，不是行序：44 种图型两者逐位相同（那一项就是第几行画的），
  **日历是唯一例外**——`calendarOption` 把 `dayOf` 认不出日期的行直接不画。照 `dataIndex`
  去查 `rows` 会锁成**另一天**的取值，所以这里按同一条判据投影一次。

  内联进产物（`CHART_FNS` + `filterRuntimeJs`）：只许碰入参和 `dayOf`。 */
export function chartDrillMap(
  comp: ReportComponent,
  cols: { name: string; role: 'dimension' | 'measure' }[],
  rows: unknown[][],
): ChartDrillMap {
  const t = comp.chart?.type
  const node = t === 'treemap' || t === 'sunburst' || t === 'tree'
  let dim = -1
  for (let i = 0; i < cols.length; i += 1) {
    if (cols[i].role === 'dimension') {
      dim = i
      break
    }
  }
  const values: unknown[] = []
  if (dim >= 0) {
    for (let ri = 0; ri < rows.length; ri += 1) {
      const v = (rows[ri] ?? [])[dim]
      if (t === 'calendar' && !dayOf(v)) continue
      values.push(v)
    }
  }
  return { values, node }
}

/** `chartOption` 在 HTML 快照里要**连带内联**的全部函数（消费方是 `report-cell.ts` 的 `FNS`）。
 *
 *  名单留在这里而不是那边，是因为它与上面那串家族函数是一件事的两面：加一种图型 = 加一个
 *  家族函数 = 加一行名单。分开两份，就会出现「图型加了、快照里没内联」——而那个症状很隐蔽
 *  （首屏是服务端塞好的 option，图是画出来的；直到用户拨一下筛选、快照现场重算，才整片空白）。
 *
 *  `chartOption` 自己不在名单里：它是入口，由 `report-cell.ts` 单独列出并挂到 `globalThis.__spCell`。 */
export const CHART_FNS = [
  chartCtx,
  legendPos,
  legendAlignOf, // 图例水平对齐（2026-10-16）：`baseOption` 现场调它 ⇒ 必须跟着内联出去
  withUnit,
  catAxisOf,
  bubbleSize,
  niceCeil,
  padTo,
  scaleBar,
  dayOf,
  calNames,
  ganttMs,
  ganttNum,
  ganttTimeAxis,
  ganttSpan,
  cartesianOption,
  ganttOption,
  pieOption,
  xyOption,
  funnelOption,
  gaugeOption,
  radarOption,
  heatmapOption,
  calendarOption,
  matrixOption,
  flowOption,
  riverOption,
  hierarchyOption,
  polarOption,
  candlestickOption,
  boxplotOption,
  parallelOption,
  chartDrillMap,
  // 高亮（D1.3）：`chartOption` 现场调这三个——`pickFadeOf` 取那个系数、`withPick` 摊样式。
  // 那两个「不动」的名单（`off` 表）与 `ChartCtx` 一样是**函数里的东西**，不必在这里登记
  //
  // **`pickFadeOf` 的读者不止图表那一族**（D1.4）：`report-cell` 的表格 / KPI / 对比卡也调它
  // （卡片上那个 `--sp-pick-fade` 变量就是它的值），三族的 CSS 变量因此取的是同一个数。
  // 它在名单上，所以那三族在产物里照样调得到。
  pickFadeOf,
  withPick,
  baseOption,
]
