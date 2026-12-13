/** 卡片正文的渲染器 + 把它**整段内联进产物**的那台机器。
 *
 *  产物里的筛选栏要能拨一下就把卡片重画一遍，而产物是断网可开的一个 .html，没有宿主可以问
 *  ——所以那段 runtime 必须自己会画。**它画的必须是屏幕上同一份实现**：另写一段 JS 才是漂移的
 *  真正来源（表格取色、数字格式、条件格式全得再写一遍），也正是这个方案明确否掉的那条路。
 *
 *  做法与 `report-dataset.reduceComponent` 同款：把现成的函数**源码**（`Function.prototype.toString`）
 *  拼成一段独立 JS 内联进 `<script>`。区别是那边只有一个自足函数，这边是一组互相引用的函数，
 *  所以多一件事：**这份名单必须把用到的每一个名字都列全**——漏一个，产物里就是未定义引用。
 *  守这条的是 `report-cell.spec.ts`：它把拼出来的源码单独跑一遍，逐组件与 TS 侧的结果对账。
 *
 *  **名单的约束**（加函数时照着核）：
 *  - 每个被列的函数只能引用：自己的入参、局部变量、JS 内建，以及**本名单里的名字**；
 *  - 模块级常量（`TONES`/`KINDS`/…）要在 `CONSTS` 里一并列上，源码里引用的是它们的名字；
 *  - 被列的函数里**不能出现 `import` 之外的模块名**——`chartOption` 的默认主题参数就是一处：
 *    它引用 `REPORT_THEMES`，所以那个表也在名单里（运行时其实总是显式传主题，但源码里有这个名字）。
 *
 *  名字一律不写字面量：函数的靠 `Function.prototype.name`、常量的靠 `constName` 探针
 *  ——压缩之后两处都要跟着改，写死的那个必然对不上。
 *
 *  内联出去的这段**不生成任何 HTML 之外的东西**：它只做「把一份结果画成卡片正文」，
 *  不解析筛选条件、不碰 SQL、不复制 `query_dsl` 的任何校验——筛选在编译期就已经是字典下标的集合了。
 */
import type { DatasetQueryResult, ReportAlign, ReportComponent, ReportKpiArrange, ReportKpiStyle, ReportKpiTier, ReportVAlign } from './office-client'
import { DEFAULT_LANG } from '@gongweidazi/shared'
import { REPORT_THEMES, type ReportTheme } from './report-theme'
// 页几何（第 1 期）：产物 runtime 里那段列宽式子要它，见 `probeReportG`
import { REPORT_G, type PageGeometry } from './artifact-geometry'
import {
  BAR_ALPHA,
  ICON_BOX,
  ICON_GAP,
  ICON_NAMES,
  ICON_PATHS,
  ICON_W,
  MAX_DECIMALS,
  MAX_FORMAT_RULES,
  MAX_NUMBER_FORMATS,
  KINDS,
  TONES,
  barColor,
  cellText,
  cellTextOf,
  columnStyles,
  dateFormatList,
  dateFormatOf,
  dateText,
  formatRules,
  iconColor,
  kpiStyle,
  lerpHex,
  num,
  numberFormatList,
  numberFormatOf,
  numberText,
  parseHex,
  plainText,
  pointColors,
  rgbaOf,
  tableStyles,
  thresholdTone,
  accentOf,
  type FormatIcon,
  type NumberFormat,
  templateText,
  unitOfFormat,
  withLegacyTemplate,
} from './report-format'
import { AXIS_NAME_GAP, CHART_FNS, GAP_PX, GRID_COLS, IMAGE_CONTENT_W, barFill, cellWidth, chartOption, columnWidthAt, fade, pickFadeOf, splitColumns, tipStyleOf, toNum, withColors, withTipTheme, type CellValues, type PivotGroup, type TableRenderRow, type TotalsRow } from './report-chart'
import { COMPARE_DENSITY, COMPARE_FNS, COMPARE_LABELS, COMPARE_TIERS, COMPARE_TITLE, COMPARE_VALUE_KEYS, compareBoxOf, compareCellText, compareModel, compareOf, compareStyleOf, compareTint, compareToneAt, kpiBadge, kpiProgress, kpiShare, type CompareBarRect, type CompareBarRole, type CompareLabels, type CompareRow } from './report-compare'
// `chartOption` 判形状要读的配对表（组合型 → 基型）：**它得跟 `chartOption` 一起被内联**，
// 所以进 `CONSTS`（见 `probeMixedBase` 那条注释）。
import { MIXED_BASE } from './report-chart-types'
// 版式件 / 数据展示件 / 组合卡的**判据**（取哪几行、条多长、摆几列）住在 `report-extra.ts`，
// 三个渲染面共用；这里只调它们拼串。**本模块只单向依赖它**——那边不许 import 本模块
// （`FNS` 把这些函数内联进产物 runtime，双向就成了环，见那个文件顶上那段）。
import { EXTRA_FNS, chartTableResult, chartTableSpecOf, dividerSpecOf, headingSpecOf, metricGroupSpecOf, progressSpecOf, rankSpecOf } from './report-extra'

/** 表格每页行数：超过就分页（导出物是拿来读的，一千行一次铺出来没人翻到头）。
 *  只对快照生效——打印页是纸，翻页没有意义。
 *
 *  **作者可以按表改**（`table.pageSize`，2026-09-26 用户：「右侧面板支持设置每页条数」）：
 *  这个常量是**缺省值**，不是上限。上下限见下面两颗——上限不是「渲染撑不住」（五十行与两百行
 *  在这个量级上都无所谓），而是**再大就不如不分页**：一页两百行已经没人会往下翻，
 *  那就该让作者干脆把分页关掉（那是另一件事，现在没有）。
 *  这里夹住输入，与 `tidyTable` 夹列宽是同一条口径：面板上任何一次编辑顺手把越界值修回来。 */
export const TABLE_PAGE_SIZE = 50
/** 每页条数的下限：小于一页五行的表，分页本身就比内容长。 */
export const MIN_PAGE_SIZE = 5
/** 每页条数的上限。 */
export const MAX_PAGE_SIZE = 200

/** 作者写下的每页条数 → 真正生效的那个数（缺省 `TABLE_PAGE_SIZE`，夹在上下限里）。
 *  **三个落点共用这一处**：`tidyTable` 写回时、产物 `tableHtml` 生成标记时、画布的 `TableCell`
 *  渲染时。各写各的式子必然漂，而漂了的症状是「面板上写着 200、产物里还是 50」。 */
export function pageSizeOf(spec: { pageSize?: number } | undefined): number {
  const n = Math.round(spec?.pageSize ?? TABLE_PAGE_SIZE)
  return Number.isFinite(n) ? Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, n)) : TABLE_PAGE_SIZE
}

/** 迷你趋势那条小折线的几何（T9）：**四个面共用这几个数，只在这一处写**——CSS 里叫
 *  `.kpi-spark`、画布那一面拿它开盒子、PPT 那一面按它折算 pt。各面各写一个数必然漂，
 *  而漂了的症状是「导出里那条线比屏幕上高一点」，没人会为此去查代码。
 *
 *  - `w`：SVG 那两面的 `viewBox` 宽。取 100 只是「够细的分辨率」——横轴一律被
 *    `preserveAspectRatio="none"` 重新映射到卡片自己的宽度上，与这个数无关。
 *  - `h`：线盒的高（px）。`viewBox` 的高也用它，于是竖轴在 HTML 那一面是 1:1。
 *  - `gap`：线盒与数值之间那一格（px）。
 *  - `dot`：末点那枚圆点的**半径**（px，G5）。HTML 那一面横轴被拉伸，画不了圆——那边用
 *    「一条零长度的路径 + 圆头描边」表达（`stroke-linecap: round` 在零长度段上画出的是一个
 *    直径 = 线宽的圆，而 `vector-effect="non-scaling-stroke"` 让它**不被拉伸**）。
 *  - `alpha`：折线下面那层面积填充的不透明度（G5）。同一条线色的淡版——**另给一个色值**会
 *    多出一处要与主题对齐的耦合，而它本来只是「这个数从哪来」的一层底。
 *
 *  它是一个**对象**常量：`constName` 那个探针按名字找得到它，内联进产物时会被整份声明出来
 *  （小字面量那种「被原地折进使用处、不必声明」的情形在这儿不适用）。 */
export const SPARK = { w: 100, h: 24, gap: 6, dot: 3, alpha: 0.14 }

/** 指标卡的字号档（`§22.9` S2）：**一对** px（标签 / 数值）。档名与文本块那四档同一套词
 *  （`ReportTextTier`），但**不是同一张表**——那边问的是「一段字多大」，这边问的是「一张卡的
 *  那两个数多大」，同一个档名在两处不是同一个号。所以这里是自己的表，面板那两个下拉也各取各的。
 *
 *  **`body` = 加这个字段之前那张卡**（13 / 28）：不写 `kpiStyle` 的定义因此逐像素不变。
 *  四档的步长按「一眼看得出换了一档」定：12/22 → 13/28 → 15/34 → 18/44。 */
export const KPI_TIERS = {
  note: { label: 12, value: 22 },
  body: { label: 13, value: 28 },
  subhead: { label: 15, value: 34 },
  title: { label: 18, value: 44 },
}

/** 面板上那枚下拉的顺序（小 → 大）。与 `TEXT_TIER_ORDER` 同一条路数：**名单只有这一处**，
 *  下拉、sidecar 的白名单与协议里那个联合类型三处照它对齐（跨语言那条靠镜像测试钉）。 */
export const KPI_TIER_ORDER: ReportKpiTier[] = ['note', 'body', 'subhead', 'title']

/** 面板上「排布」那枚分段器的顺序（`§22.9` S3）。**按「印得越来越多」排**：`valueOnly` 只一个数、
 *  `inline` 数与名同一行、`stack` 两行——所以它是从省地方到费地方，与字号档那条「小 → 大」同一
 *  条读法。**这一处与 sidecar 的 `KPI_ARRANGES` 顺序不同**（那边是 `stack` 打头的声明序），
 *  两处只有**成员**必须一致——镜像测试就是照成员比的，别把它改成比顺序。
 *  为什么名单不在这一处对齐：那边是白名单（报错时列 `allowed`），这边是**给人读的下拉顺序**，
 *  两个目的本来就不同；`tier` 那两处恰好同序是因为「小 → 大」两边都成立。 */
export const KPI_ARRANGE_ORDER: ReportKpiArrange[] = ['valueOnly', 'inline', 'stack']

/** 指标卡行与行之间那一格（`.kpi` 的 flex gap，px）。**与档位无关**：它是版面节奏，不是字号
 *  ——跟着档位一起缩放的话，`title` 档下那三行之间的缝会大得像是三张卡。 */
export const KPI_GAP = 4

/** 达成率那一条（G3）：条高 + **条与那句读数之间的缝**（横向，px）。与 `KPI_GAP` 同一条理由
 *  不随档位变——条是**读数的一部分**（0..100% 的尺子），放大字号时跟着变粗只会让它像一根
 *  进度条控件。两个数各面各写一份的话，条与字之间的缝在 HTML 与长图上会差几像素
 *  （那种差没人会去查代码），所以连这条缝也在这一处。 */
export const KPI_BAR = { h: 4, gap: 6 }

/** 徽标相对数值基线**抬起来的那几像素**（`.kpi-badge` 的 `vertical-align`，按档位）。
 *  **`body` 那档的 4 是 T8 量出来的**；其余三档按数值字号等比推——数值越大，13px 上下的小字
 *  挂在同一条基线上越显得往下坠，所以要抬得更多。**各面各写一个数必然漂**，而漂了的症状是
 *  「导出里徽标比屏幕上高一点」，没人会为此去查代码。 */
export const KPI_BADGE_LIFT: Record<ReportKpiTier, number> = { note: 3, body: 4, subhead: 5, title: 6 }

/** **卡片头**（大标题 / 小标题）那两行的行盒与两道缝（px，2026-10-14）。**各面共用这一组数**：
 *  HTML 那一面拼字符串（`headHtml`）、设计器那一面画 JSX（`ReportCanvas.CardHead`）、
 *  长图那一面拿 canvas 手绘（`report-image.headOnCanvas`）；而**凡自己算高的正文**（图的容器、
 *  打印页那张位图、图表卡那半张表）都得按 `headPxOf` 把这一截从自己的高里扣掉。
 *  各面各写一份**必然漂**，漂了的症状是「导出里标题比屏幕上矮一像素、图底下那行刻度被裁掉」——
 *  没人会为这个去查代码，所以这四笔账都摆在这一处。 */
export const HEAD_TITLE_H = 20 // 大标题那行的行盒（14px / 600）
export const HEAD_SUB_H = 16 // 小标题那行的行盒（12px）
export const HEAD_SUB_GAP = 2 // 大标题与小标题之间那一缝（`margin-top`）
export const HEAD_GAP = 8 // 头与正文之间那一缝（`margin-bottom`）

/** 一档字号 → 那几行的**行盒**高（px）：标签与达成率那行按 1.57（页面行高，`.kpi-label` 没写
 *  行高、吃的是 `--pico-line-height`）、数值那行按 1.2（`.kpi-value` 写死的那条）。
 *  `body` 那档出来的 20 / 34 就是加档位之前那两个数。
 *
 *  达成率那一行是「一句读数 + 一条尺子」**并排**（`.kpi-rate` 是 flex row、`align-items:center`），
 *  所以它的行盒高取**两者里高的那个**——尺子比行盒还粗时那一行会跟着长高，写成 `line` 就会在
 *  那种档位下少算几个像素（今天 4px 的条永远比行盒矮，取的是 `line`，但式子照实写）。
 *
 *  占比（G4）那一行**只有一句读数、没有尺子**，所以就是 `line`——与标签那一行同高。 */
function kpiTextBox(t: { label: number; value: number }) {
  const line = Math.round(t.label * 1.57)
  return { label: line, value: Math.round(t.value * 1.2), gap: KPI_GAP, rate: Math.max(line, KPI_BAR.h), share: line }
}

/** 指标卡那几行的**盒子**（px），**按档位查表**：`KPI_TEXT[tier].value` 这样读。
 *
 *  HTML 那一面不必知道这些数——字号与间距由 CSS 排（`report-export` 的 `.kpi-*` 那几条，
 *  它们读的是 `KPI_TIERS` 与 `KPI_BAR`）。**这个常量是给「自己算版面」的那两个面用的**
 *  （PNG 画布要算整块多高才好居中，PPT 要把「标签+数值（+达成率）」那一段的盒子单切出来、
 *  好把迷你趋势摆在它下面）。各算各的话，多一条迷你趋势之后居中位置就各差几像素——那种差
 *  没人会去查代码。
 *
 *  **它是一个对象常量、按档位查表，不是函数**（`§22.9` C）：内联探针 `constName` 认对象常量、
 *  不认函数，写成函数那一步就静默不声明，产物里 `ReferenceError`。 */
export const KPI_TEXT = {
  note: kpiTextBox(KPI_TIERS.note),
  body: kpiTextBox(KPI_TIERS.body),
  subhead: kpiTextBox(KPI_TIERS.subhead),
  title: kpiTextBox(KPI_TIERS.title),
}

/** 指标卡的六项设置**归一化之后**的样子（`component.kpiStyle`）。面板、五面与 sidecar 的白名单
 *  都读这一份——「不写等于什么」只在这里落地一次。
 *
 *  **缺省那一列就是加这个字段之前那张卡**（左对齐 / 垂直居中 / `body` 档 / 堆叠 / 用算出来的
 *  标签 / 不画达成率 / 不画占比），所以存量定义一个字不改就还是原来那个样子。
 *
 *  **认不出的取值一律退回缺省**（与 `compareOf` 同一条纪律）：文档是能手工改的、AI 也会写它，
 *  一个错字不该让整张卡炸掉——`tier: 'huge'` 的后果是「还是 13/28」，不是白屏。 */
export interface KpiSpec {
  align: ReportAlign
  valign: ReportVAlign
  tier: ReportKpiTier
  arrange: ReportKpiArrange
  title?: string
  progress: boolean
  share: boolean
}

/** `component.kpiStyle` → 归一化设置。缺省全在这里落地，别处一律不写第二份。
 *  **它会被内联进产物**（`kpiHtml` 调它），所以只用字面量与 JS 内建、不引用模块级常量。 */
export function kpiSpecOf(comp: { kpiStyle?: ReportKpiStyle }): KpiSpec {
  const s = comp.kpiStyle ?? {}
  return {
    align: s.align === 'center' || s.align === 'right' ? s.align : 'left',
    valign: s.valign === 'top' || s.valign === 'bottom' ? s.valign : 'middle',
    tier: s.tier === 'note' || s.tier === 'subhead' || s.tier === 'title' ? s.tier : 'body',
    arrange: s.arrange === 'inline' || s.arrange === 'valueOnly' ? s.arrange : 'stack',
    ...(typeof s.title === 'string' && s.title ? { title: s.title } : {}),
    progress: s.progress === true,
    share: s.share === true,
  }
}

/** 指标卡那行标签要印的字（G1）：作者写了 `kpiStyle.title` 就用它，否则**算**——**有度量就印
 *  那个度量的名字**（「销售金额合计」这种，卡上那个大数就是它），只有维度、没有度量时才退回
 *  「首行那个维度的取值」。日期值走 `plainText`：零点的时间不印（2026-09-26，见
 *  `report-format.plainText`）。
 *
 *  ⚠ 这一支的**方向**容易记反（这一处旧注释与方案文档 §22.9 G1 那两句都写成了「第一个维度的
 *  取值，没有维度时才退回度量名」——那是反的）：判据是 `mi == null`，**有度量那一支印的是
 *  `cols[mi].name`**。别照文档改这一段，`report-cell.spec.ts` 里两支各钉了一条。
 *  这一支自加 `kpiStyle` 之前就如此，`§22.9` 只是把它从 `kpiHtml` 里提出来给四个面共用。
 *
 *  **四个面共用这一处**：屏幕上、产物里、长图上、幻灯片上各写一遍那个三元表达式，迟早出现
 *  「某一面不认标题」——而那在读者眼里是「这张卡的内容变了」。
 *  **它会被内联进产物**：用到的 `splitColumns` / `plainText` 都在名单里。 */
export function kpiLabelOf(comp: { kpiStyle?: ReportKpiStyle }, result: DatasetQueryResult | undefined): string {
  const title = kpiSpecOf(comp).title
  if (title) return title
  const { cols, dims, measures, rows } = splitColumns(result)
  const mi = measures[0]
  return mi == null ? (dims[0] == null ? '' : plainText(rows[0]?.[dims[0]])) : cols[mi].name
}

/** 一串取值 → **归一化**的折线点（两轴都在 0..1 上，y 的 0 在顶上）。`null` 原样保留：
 *  那一期没有数，线要在这儿断开——直接连过去看着像「一期都没缺」，是本仓最贵的那类错。
 *
 *  **归一化是刻意的**：同一条线要在四个面上画，而四个面的盒子尺寸各不相同（产物里卡片的宽度
 *  由 CSS 栅格算出来、PNG 是画布像素、PPT 是 EMU），唯一能共用的就是 0..1 上的坐标。
 *  「同一条路径的坐标」在代码里就是这**一个**函数——四个面各自只多做「映射到自己那个盒子」
 *  这一步（SVG 是 `viewBox`、画布是 `lineTo`、PPT 是 freeform）。
 *
 *  竖轴两端各留 8% 的边：极值正好落在盒子上时那半根线会被裁掉（描边有宽度）。全平的一条
 *  （`max === min`）画在中线上，不贴着顶也不贴着底——那是「一直没变」，不是「一直贴着上限」。 */
export function sparkPoints(values: readonly (number | null)[]): ([number, number] | null)[] {
  const n = values.length
  if (!n) return []
  let lo = Infinity
  let hi = -Infinity
  for (const v of values) {
    if (typeof v !== 'number') continue
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  const span = hi - lo
  const top = 0.08
  const bottom = 0.92
  return values.map((v, i) => {
    const x = n === 1 ? 0.5 : i / (n - 1)
    if (typeof v !== 'number') return null
    const t = span > 0 ? (v - lo) / span : 0.5
    return [x, bottom - t * (bottom - top)] as [number, number]
  })
}

/** 归一化点 → SVG 的 `d`（坐标系就是 `0 0 SPARK.w SPARK.h`）。断开处起一条新路径（`M`）。
 *  一个点也没有（整条都算不出来）时给空串——调用方据此整块不画。
 *
 *  坐标截到 3 位小数：产物里那条 `d` 是要写进 HTML 的字符串，小数尾巴长得没边只会让产物变大，
 *  而 3 位在 100×24 的坐标系里已经细过一个像素。 */
export function sparkPathD(pts: readonly ([number, number] | null)[]): string {
  const q = (x: number) => Math.round(x * 1000) / 1000
  const out: string[] = []
  let open = false
  for (const p of pts) {
    if (!p) {
      open = false
      continue
    }
    out.push(`${open ? 'L' : 'M'}${q(p[0] * SPARK.w)},${q(p[1] * SPARK.h)}`)
    open = true
  }
  return out.join(' ')
}

/** 归一化点 → **面积那一层的** `d`（G5）：折线 + 收到盒子底边 + 闭合。断开处（`null`）
 *  **跟着断**——每一段连续的点各闭合一次，硬连起来会把「那一期没有数」涂成「跌到底再弹回来」。
 *
 *  一个点也画不出面积（底边与顶边重合，填出来是一条零面积的线），所以一段里少于两个点时
 *  不产出那一段——与 `sparkPathD`「孤零零一个点画不出线」同一条。
 *
 *  与折线共用**同一份**归一化点（`sparkPoints`），所以两层永远贴着：各算一遍的话，
 *  过滤条件一改就会露出「面积与线错开半个点」——那种图像数据坏了。 */
export function sparkAreaD(pts: readonly ([number, number] | null)[]): string {
  const q = (x: number) => Math.round(x * 1000) / 1000
  const out: string[] = []
  let run: [number, number][] = []
  const flush = () => {
    if (run.length >= 2) {
      const body = run.map((p) => `L${q(p[0] * SPARK.w)},${q(p[1] * SPARK.h)}`).join(' ')
      const last = run[run.length - 1]
      out.push(`M${q(run[0][0] * SPARK.w)},${SPARK.h} ${body} L${q(last[0] * SPARK.w)},${SPARK.h} Z`)
    }
    run = []
  }
  for (const p of pts) {
    if (!p) {
      flush()
      continue
    }
    run.push(p)
  }
  flush()
  return out.join(' ')
}

/** 末点那枚圆点落在哪儿（G5）：**最后一段**的最后一个点，一个点都没有时 `null`。
 *  取「最后一段」而不是「最后一个点」——末尾几期恰好没数时，圆点该落在还看得见的那一节上，
 *  画在断口之外等于凭空多出一个数。 */
export function sparkDot(pts: readonly ([number, number] | null)[]): [number, number] | null {
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const p = pts[i]
    if (p) return p
  }
  return null
}

/** HTML 转义。快照的每一个插值处都走它——**导出**（report-export.ts）与卡片正文共用这一份，
 *  两边各写一个迟早会分叉（比如一边忘了转 `"`）。 */
export function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** **数据卡上的高亮**（D1.4：表 / KPI / 对比卡）：读者此刻标着的那一格。
 *
 *  与 `report-chart.ts` 的 `ChartPick` **同形、同一条理由**：只有 `value` 是渲染面用得着的，
 *  `gi` / `from` 是选中态自己的事（锁哪一列、谁发起的），跨卡那一档（`scope:'source'`）
 *  在 `pickFor` 那一层就筛完了。多带两个字段进来，早晚有人拿 `gi` 在这儿做判断。
 *
 *  **哪一列不用 `gi` 说**：这三族一律认**结果里第一个维度列**（表那一族是折过之后仍在最前的
 *  那个，与 `stampRows` 盖值那一列逐字同源）。`gi` 是 **cube 的行轴列号**（`view.dims` 里的
 *  下标），与结果列下标只在「view 的第一维恰好是第一个加进去的粒度」时才相等——照它去索引
 *  结果列，在别的情形下会**静默标到另一列上**。 */
export interface CellPick {
  value: unknown
}

/** `pick` 的完整形态：产物里那份 `PICK[sid]` 会多带 `gi` / `from` / `name`，**结构上兼容**
 *  （多出来的键这里不看），所以调用方不必先摘一遍。`undefined` = 这一格不标。 */
export type CellPickLike = CellPick | { value?: unknown } | null | undefined

/** 这一行**是不是被标着的那一行**（D1.4）。判据只有一条：这一行在 `first` 那一列上的取值
 *  与 `pick.value` 两边 `String()` 后相等——与点击（`selectInto`）、图表（`withPick`）同一个口径。
 *
 *  **值不在这份结果里 = 这三族对整条选中态不作数**（D1.2 那条规矩）：一个命中都没有时调用方
 *  既不加标记也不加淡化，输出与本卡没配高亮**逐字节相同**。读者把筛选器一拨、刚才标的那一格
 *  可能已经不在这一面上了——那时**不能**「全都淡着、一个也没标」，那看着像数据坏了。
 *
 *  `first < 0`（这一支没有维度列）与 `pick.value === undefined` 都当场返回假。 */
function isPicked(row: unknown[], first: number, pick: CellPickLike): boolean {
  if (!pick || pick.value === undefined || first < 0) return false
  return String(row[first]) === String(pick.value)
}

/** 容器上那个**淡化系数**（D1.4）：`--sp-pick-fade` 给 `baseCss` 那条规则用（`calc(1 - var(…))`）。
 *
 *  **写在容器上、只写一遍**：逐格写一遍是几百个行内样式（产物体积白涨），而系数是作者配的
 *  一个数、整张卡同一个。命中与否才是逐格的事，那个由 `data-pick` 说。
 *
 *  调用方**只在真有命中项时才拼它**（判据只有 `isPicked` 一处）；没有命中项时一个字都不加，
 *  于是「值不在这份结果里」与「本卡没配高亮」的输出**逐字节相同**（D1.2 那条规矩）。 */
function pickFadeVar(comp: ReportComponent): string {
  return ` style="--sp-pick-fade:${pickFadeOf(comp)}"`
}

/** KPI：取 measures[0] 首行的值，标签**算**出来（第一个维度的取值，没有维度时才退回度量名
 *  ——`kpiLabelOf`；作者写了 `kpiStyle.title` 就用它）。
 *
 *  **有列但零行**时不给空值：一个大号空白比一句说明更像界面坏了。跨源筛选下这是常态
 *  ——选了一个只属于别的源的值，每一张不认这个值的卡片都会走到这里（方案 §四「空结果要显式」）。
 *  空态那一段**照样带全套类名**：它是一张卡的一种状态，不是另一张卡（少了类名，空态下的对齐
 *  会退回缺省——同一张卡「有数时居中、筛空后跑到左边」是最容易被当成「筛选坏了」的那类跳动）。
 *
 *  **版面三档走类名**（`§22.9` S1–S3）：`kpiSpecOf` 归一化之后拼成
 *  `kpi a-<align> v-<valign> t-<tier> arr-<arrange>`，字号那些数由 CSS 按 `.t-*` 查
 *  `KPI_TIERS`。所以这个函数**一个字号都不写**——写在这儿就等于 HTML 这一面自己算一份版面，
 *  而 PNG/PPTX 两面各算一份，三份必然漂（漂了的症状是「导出里比屏幕上大一号」）。
 *
 *  `pick` 与 `compareLabels` 是**末位上那两个可选的**：不给就是从前那一份输出（前者逐字节、
 *  后者在没配达成率时逐字节）。 */
function kpiHtml(
  comp: ReportComponent,
  result: DatasetQueryResult | undefined,
  noMatch: string,
  theme: ReportTheme,
  pick?: CellPickLike,
  compareLabels?: CompareLabels,
): string {
  const spec = kpiSpecOf(comp)
  const { cols, dims, measures, rows } = splitColumns(result)
  const mi = measures[0]
  const label = kpiLabelOf(comp, result)
  // 高亮（D1.4）：这张卡这一行是不是被标着的那一行。KPI 卡拿的是**首行**（它就是这一格的数），
  // 所以「标着的那一格 = 这张卡正在显示的那一格」——标的是那个大数字，标签与迷你趋势跟着淡下去。
  // 反过来（这个值不在这张卡上）**一个字节都不加**：见 `isPicked` 那段。
  const picked = isPicked(rows[0] ?? [], dims[0] ?? -1, pick)
  const open = `<div class="kpi a-${spec.align} v-${spec.valign} t-${spec.tier} arr-${spec.arrange}` +
    `${picked ? ' pick-fade' : ''}"${picked ? pickFadeVar(comp) : ''}>`
  // 只印数值（S3）时标签整块不画：留一个空 div 的话 `.kpi` 那条 flex gap 会白顶出一格空隙
  const labelHtml = spec.arrange === 'valueOnly' ? '' : `<div class="kpi-label">${esc(label)}</div>`
  // 标签与数值同排（S3 的 `inline`）：两枚各占一端由 CSS 摆，这里只管套一层行容器
  const row = (lab: string, val: string) =>
    spec.arrange === 'inline' ? `<div class="kpi-row">${lab}${val}</div>` : `${lab}${val}`
  if (cols.length && !rows.length) {
    return `${open}${row(labelHtml, `<div class="kpi-value muted">${esc(noMatch)}</div>`)}</div>`
  }
  const value = mi === undefined ? '' : rows[0]?.[mi]
  const tone = kpiStyle(comp, result, theme)?.color
  // 涨跌徽标（T8）：配了对照（含 `const` 那种手填目标）才有——`kpiBadge` 不给就是 null。
  // 跟着数值走**同一行**（不是另起一行）：KPI 卡上「这个数比上期怎么样」是数值的一部分读法，
  // 另起一行会在卡片矮的时候被挤掉，而挤掉的正是那句话本身。
  const badge = kpiBadge(comp, result)
  // 对照说明（G2）：`baseline.label`（作者填的「较上月」）落在徽标**左侧**、自己一枚 span。
  // **只跟着徽标一起出**：没有徽标时那句话孤零零挂着，读者会以为这是一个还没填完的槽位。
  // 字号跟徽标、颜色走辅助色——「在跟什么比」是上下文，「变了多少」才是有方向有颜色的那件事。
  const vs = badge ? compareOf(comp).baseLabel : undefined
  const badgeHtml = (vs ? `<span class="kpi-vs">${esc(vs)}</span>` : '') +
    (badge
      ? `<span class="kpi-badge"${
        badge.tone ? ` style="color:${theme.tone[badge.tone]}"` : ''
      }>${esc(badge.text)}</span>`
      : '')
  // kpi 的数字/日期格式都不写 col（它只有一个度量），与条件格式同一条规矩。
  //
  // **有尾巴时数值自己包一层**（`§22.9` 验收量出来的那条）：数值可以截，右边那两枚不能
  // ——截掉徽标等于把「比上期怎么样」这件事删了，而那正是作者配对照的理由。不包的话
  // 数值一长就把它们顶到卡片外面去（`overflow:hidden` 直接吃掉），症状是「屏幕上没有徽标、
  // 长图上有」——五面里只有 HTML 这一面会这样，因为另外几面都只从**数值那一枚**里扣
  // （长图的 `shrink`、PPTX 的 `fitText` 都是这个口径）。包了这一层，`.kpi-value.has-tail`
  // 才认得出「这条要按 flex 排」；**没有尾巴时一个字节都不多写**（存量定义逐字节不变）。
  const numText = esc(cellText(value, comp))
  const numHtml = badge ? `<span class="kpi-num">${numText}</span>` : numText
  const valueHtml = `<div class="kpi-value${badge ? ' has-tail' : ''}"${picked ? ' data-pick="1"' : ''}${
    tone ? ` style="color:${tone}"` : ''
  }>${numHtml}${badgeHtml}</div>`
  // 达成率（G3）：口径全在 `kpiProgress` 里（四个渲染面都读它，各面不重算），这里只落笔。
  // `null` 就是**整行不画**——不画一条空条：空条与「0%」长得一样，而那是两件事。
  const rate = spec.progress ? kpiProgress(comp, result, compareLabels) : null
  // 条长夹在 0..1（读数不夹，见 `KpiRate.ratio`）：超额的 128% 印在字上、条画满就够了，
  // 画到框外面去是一条会溢出的图形。底槽是页面辅助色的一层淡版——它只是尺子，不是读数。
  const rateHtml = rate
    ? `<div class="kpi-rate"><span class="kpi-rate-t" style="color:${theme.tone[rate.tone]}">${
      esc(rate.text)
    }</span><span class="kpi-bar" style="background:${rgbaOf(theme.page.muted, 0.18)}"><i style="width:${
      Math.round(Math.min(1, Math.max(0, rate.ratio)) * 1000) / 10
    }%;background:${theme.tone[rate.tone]}"></i></span></div>`
    : ''
  // 占比（G4）：口径全在 `kpiShare` 里（四个渲染面都读它，各面不重算），这里只落笔。
  // 与达成率那条不同，它**只有一句读数、没有尺子**——所以它跟着 `a-` 那三档走（与标签同一个
  // 读法：一行纯文字，居中就居中），而达成率那条永远从左端起（半宽的尺子读不出「80% 有多长」）。
  // 颜色走辅助色：它说的是「这个数占多大一份」，没有好坏可言，不该染上涨跌那两色。
  const share = spec.share ? kpiShare(result, compareLabels) : null
  const shareHtml = share ? `<div class="kpi-share">${esc(share.text)}</div>` : ''
  // 迷你趋势（T9）：配了 `spark` 才画，没有就是原来那张只有数的大字卡。
  // 取的是这张卡**另一条轴**的结果（`CellValues.spark`：cube 那条路 `sparkSeries` 换套维度再
  // 归并一遍，查库那条路 `sparkSpecOf` + `withSpark` 换条轴再查一次），
  // 与这里的 `rows` 不是同一张表——所以它不在 `result` 的列里找，而是单独一段。
  const spark = (result as CellValues | undefined)?.spark
  const pts = spark && spark.values.length ? sparkPoints(spark.values) : null
  const sparkD = pts ? sparkPathD(pts) : ''
  // G5：折线下面一层面积 + 末点一枚圆点。两层与折线共用**同一份归一化点**，所以永远贴着。
  // 线用**页面辅助色**而不是数值色：它是「这个数从哪来」的上下文，不是这个数本身。
  // 跟着条件格式变色会让「绿线」与「数值是绿的」两件事混成一个意思，也让配色多一处耦合。
  const areaD = pts ? sparkAreaD(pts) : ''
  const dot = pts ? sparkDot(pts) : null
  const q = (x: number) => Math.round(x * 1000) / 1000
  const sparkHtml = sparkD
    ? `<div class="kpi-spark"><svg viewBox="0 0 ${SPARK.w} ${SPARK.h}" preserveAspectRatio="none" aria-hidden="true">` +
      (areaD
        ? `<path d="${esc(areaD)}" fill="${esc(theme.page.muted)}" fill-opacity="${SPARK.alpha}" stroke="none"></path>`
        : '') +
      `<path d="${esc(sparkD)}" fill="none" stroke="${esc(theme.page.muted)}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"></path>` +
      // 末点那枚圆点：`viewBox` 被横向拉伸（`preserveAspectRatio="none"`），一枚 circle 会
      // 被拉成椭圆——所以画的是**一段零长度的路径**，靠 `stroke-linecap="round"` 收成圆。
      // `vector-effect="non-scaling-stroke"` 让线宽留在设备像素上，直径因此就是 2×SPARK.dot。
      // 零长度子路径在 SVG 规范里**是要按 round 端帽画出来的**，不是「什么都不画」。
      (dot
        ? `<path d="M${q(dot[0] * SPARK.w)},${q(dot[1] * SPARK.h)} l0,0" fill="none" stroke="${
          esc(theme.page.muted)
        }" stroke-width="${SPARK.dot * 2}" vector-effect="non-scaling-stroke" stroke-linecap="round"></path>`
        : '') +
      `</svg></div>`
    : ''
  return `${open}${row(labelHtml, valueHtml)}${rateHtml}${shareHtml}${sparkHtml}</div>`
}

/** 分页条。左右按钮的禁用态、`n / m` 与条数的文案都由快照里的运行时填（见 `runtimeJs`），
 *  这里只给一个装得下它们的壳。行数不够一页时根本不渲染。
 *
 *  **条数那一格把模板一起带走**（`data-tpl`，2026-09-26 用户：「底部分页中还要显示当前多少条/
 *  共多少条」）：那句话是有语言的，而运行时要按**搜索之后**的行数把那个数重写一遍。模板若靠
 *  `runtimeJs` 的形参传，没有内嵌 cube 的产物就整段拿不到（那一支的 `filterRuntimeJs` 压根不生成）；
 *  放进标记里则语言还留在它本来就该在的地方——**产物里每一条文案都是生成期烘好的**，运行时只做替换。
 *  `{n}` 是**单花括号**：这一族（`ReportFilterLabels` 的那几句）都走调用方自己的 `.replace`，
 *  i18next 的 `{{}}` 是设计器那一侧的口径。
 *
 *  `size`（每页几行）也挂在标记上（`data-page-size`）：运行时要按它算页数，而它**逐表不同**
 *  （`table.pageSize`），不是那个模块级的缺省常量——运行时读不到定义，只能从这一格拿。 */
function pagerHtml(total: number, tpl: string, size: number, sizeTpl: string): string {
  // 调用方没注这句就**整格不出**（只有直接调 `cellBodyHtml` 的单测会这样）：留一只空 span
  // 会在页码旁边摊出一段说不清来历的空白。
  const count = tpl
    ? `<span data-page-total data-tpl="${esc(tpl)}">${esc(tpl.replace('{n}', String(total)))}</span>`
    : ''
  /** 「每页几行」是**静态**的：翻页时它不变（它就是这条分页条的成因），所以不进运行时那套
      `data-tpl` 替换，生成期写死即可——与上面那句条数不同（那个要跟着搜索后的行数变）。 */
  const per = sizeTpl ? `<span>${esc(sizeTpl.replace('{n}', String(size)))}</span>` : ''
  return (
    `<div class="pager" data-pager data-page-size="${size}">` +
    count +
    per +
    '<button type="button" data-page="-1">‹</button>' +
    '<span data-page-label>1 / 1</span>' +
    '<button type="button" data-page="1">›</button>' +
    '</div>'
  )
}

/** 表格要画的**全部行**：明细（开了分组小计时按第一个维度分组）+ 每组末尾的小计 + 最后的合计。
 *  **四个渲染面共用这一份行序**（快照 / 画布 / PNG / PPTX）——各写一遍分组必然漂：同一份报表在
 *  屏幕上第 7 行看得见、导到 PPT 里就没了，或是小计跑到别的组底下。
 *
 *  返回的格子是**已经格式化好的文本**（`numberText` + 每列的数字格式）：一列显示 `1,234.57`、
 *  小计显示 `1234.5678` 的话，用户会以为哪个算错了。
 *
 *  **汇总模式**（`comp.subtotals === true`、维度 ≥ 2、且小计那一次真回来了）下：组序取
 *  **明细行首次出现的顺序**、组内保持原序，每组按第一个维度的取值去小计结果里**对值取**。
 *  组序不取小计那条查询自己的顺序——它自己也带排序（`query_dsl` 没给 sort 时默认「第一个度量
 *  降序、其余升序」），两条查询的组序本来就不一定一样；对值取在两个方向上都是同一个判断，
 *  所以 cube 与 DuckDB 两条路不会各有一套「对得上/对不上」。对不上的那一组只出明细、不出小计
 *  （正常不会发生：两条查询同一套筛选）。
 *
 *  维度 < 2 的表即使标了开关也不分组：那种表的每一组就是一行本身，小计是重影。这条与取数侧的
 *  `subtotalsSpecOf` / `cubeSubtotalsFor` 是同一条——手写 JSON 与面板两条路都走这里。
 *
 *  `subtotalLabel` 是**模板**（`{name}` 换成组值）、`totalsLabel` 是合计行首格那句，两者都是
 *  i18n 文案、从入参来（与 `empty`/`noMatch` 同一条路）：写进协议的话，AI 会拿它猜的语言把
 *  界面文案写进文档，而文档是几台渲染器共用的。 */
export function tableRenderRows(
  values: CellValues | undefined,
  comp: ReportComponent,
  subtotalLabel?: string,
  totalsLabel?: string,
): TableRenderRow[] {
  const cols = values?.columns ?? []
  const rows = values?.rows ?? []
  if (!cols.length || !rows.length) return []
  // 显示格式**逐列**先解析一次：一格一次 `dateFormatOf`/`numberFormatOf` 是在行×列上重复过滤
  // 同一张表（`cellTextOf` 就是这件事的缓存形式，判据仍只有它那一份——日期格式优先，与
  // `cellText` 同一套）。日期格与小计、合计走的是同一批函数，所以一列在哪儿都是一个样。
  const fmts = cols.map((c) => cellTextOf(comp, c.name))
  const out: TableRenderRow[] = []
  const first = cols.findIndex((c) => c.role === 'dimension')
  const dimCount = cols.filter((c) => c.role === 'dimension').length
  const subs = values?.subtotals
  if (comp.subtotals === true && dimCount >= 2 && first >= 0 && subs?.length && subtotalLabel) {
    // 组键：两边的取值都来自同一列（cube 那边是同一份字典），所以逐字比得起来（`cellKey`）
    const keyOf = cellKey
    const byKey: Record<string, TotalsRow> = {}
    for (const s of subs) byKey[keyOf(s.key)] = s.values
    // 一次遍历既分组、也把**原行下标**定下来：组是「首次出现即建」，组内保持原序，
    // 所以按下标取条件格式的色仍然是整列定义域那一套
    const groups: { key: string }[] = []
    const members: number[][] = []
    const seen: Record<string, number> = {}
    rows.forEach((r, i) => {
      const k = keyOf(r[first])
      let gi = seen[k]
      if (gi === undefined) {
        gi = groups.length
        seen[k] = gi
        groups.push({ key: k })
        members.push([])
      }
      members[gi].push(i)
    })
    groups.forEach((g, gi) => {
      const group = members[gi]
      for (const i of group) {
        out.push({ cells: cols.map((_c, j) => fmts[j](rows[i][j])), kind: 'data', index: i })
      }
      const sum = byKey[g.key]
      if (!sum) return
      // 小计行：维度格只有**第一格**写文案（小计那条查询里没有别的维度），度量格走同一套
      // 格式化器——与明细一列一个样式，读者才对得上。组值也过它：一组明细印 `2026年9月`、
      // 它的小计行印 `2026-09` 的话，看着就像哪边算错了。`{name}` 用**函数**替换：
      // 字符串替换会把组值里的 `$&` 之类当替换模式展开，而组值是数据
      const cells = cols.map(() => '')
      cells[first] = subtotalLabel.replace('{name}', () => fmts[first](rows[group[0]][first]))
      let k = 0
      cols.forEach((c, j) => {
        if (c.role === 'dimension') return
        cells[j] = fmts[j](sum[k])
        k += 1
      })
      out.push({ cells, kind: 'subtotal' })
    })
  } else {
    rows.forEach((r, i) => out.push({ cells: cols.map((_c, j) => fmts[j](r[j])), kind: 'data', index: i }))
  }
  // 合计行走最后：快照把它放进 `<tfoot>`、PNG/PPTX 从 `tableMetrics` 的 `footer` 取
  const foot = totalsLabel ? totalsRow(values, comp, totalsLabel) : undefined
  if (foot) out.push({ cells: foot, kind: 'totals' })
  return out
}

/** 表格的**可见列**：`component.table.columns[name].hidden` 那一批从取数结果里摘掉，五个渲染面
 *  都从这里拿那份投影后的 `values`。
 *
 *  **摘在结果这一层，不在各渲染面各摘各的**：`tableRenderRows` / `tableMetrics` / `tableStyles`
 *  三处都**按下标**对齐 `values.columns`，五张脸各摘一次的话，藏一列会让列宽、条件格式的色、
 *  小计的格子挨个错位——而那在屏幕上是「颜色串了一列」，没人会想到是「藏列」干的。
 *
 *  **`totals` 与 `subtotals[].values` 必须跟着重排**：它们按**度量顺序**排（不是按列下标，
 *  见 `totalsRow`），所以藏掉一个维度列时它们纹丝不动、藏掉一个**度量列**时后面每个值都会错
 *  一格——错得刚好是「合计比明细少一点」那种看不出是错的错。
 *
 *  **一列都不剩时整份不摘**（当没配）：全藏起来的表与「配错了列名」在屏幕上是同一张空卡，
 *  而空卡解释不了任何事。面板那边同样不让作者把最后一列取消勾选。
 *
 *  **列轴那一维（`table.pivot`）摘不得**：它是**列轴的轴**，不是一列。摘掉它就等于把透视关掉，
 *  而屏幕上「列都没了」与「作者本来就没开透视」分不出来——那正是最坏的一种静默失效。所以这里
 *  对它一律当「显示」（面板上也把那颗开关置灰，见 `TableFields`）。 */
export function visibleTableValues(
  comp: ReportComponent,
  values: CellValues | undefined,
): CellValues | undefined {
  const cols = values?.columns
  if (!values || !cols?.length) return values
  const spec = comp.type === 'table' ? comp.table?.columns : undefined
  if (!spec) return values
  const axis = comp.type === 'table' ? comp.table?.pivot : undefined
  const keep = cols.map((c) => (c.name === axis ? true : spec[c.name]?.hidden !== true))
  if (keep.every(Boolean)) return values
  if (!keep.some(Boolean)) return values
  const pick = <T>(row: T[] | undefined): T[] | undefined =>
    row ? row.filter((_v, j) => keep[j]) : row
  // 度量顺序 = 非维度列的下标序列；`totals[k]` 属于 `measures[k]`
  const measures = cols.map((c, j) => (c.role === 'dimension' ? -1 : j)).filter((j) => j >= 0)
  const keepMeasure = measures.map((j) => keep[j])
  const pickTotals = (row: TotalsRow | undefined): TotalsRow | undefined =>
    row && keepMeasure.some(Boolean) ? row.filter((_v, k) => keepMeasure[k] ?? false) : row
  return {
    ...values,
    columns: cols.filter((_c, j) => keep[j]),
    rows: (values.rows ?? []).map((r) => pick(r) ?? []),
    ...(values.totals ? { totals: pickTotals(values.totals) } : {}),
    ...(values.subtotals
      ? { subtotals: values.subtotals.map((s) => ({ ...s, values: pickTotals(s.values) as TotalsRow })) }
      : {}),
  }
}

/** 一格取值的**身份**（对组键用）：`null` 单独一格，因为空组是常态（那一列有空值），
 *  而 `String(null)` 会与字面量 `"null"` 撞上。数字与字符串分开前缀，`1` 与 `"1"` 不混。
 *
 *  取值的显示文本**不**参与身份：同一格在两种日期格式下是同一个组，换个格式不该把组拆开。 */
export function cellKey(v: unknown): string {
  return v === null || v === undefined ? '\u0000' : typeof v === 'string' ? 's' + v : 'n' + String(v)
}

/** 透视（`component.table.pivot`）在**归并之后**折一次：列轴那个维度的取值变成列，行轴是其余维度。
 *
 *  **这是渲染问题不是取数问题**——cube 的 grain 里本来就有那个维度（`dimensions` 全进 `GROUP BY`），
 *  归并层也本来就能按它归并，缺的只是「把它画成列」。所以这一层一个字节的取数都不用改，两条取数
 *  路径（DuckDB 与 cube）给的都是同一份扁平结果。
 *
 *  **列轴取值现算**：读者一拨筛选器，某个取值可能整片消失，列要跟着消失。写死一份列清单就会留下
 *  一排空列——而空列与「这一列真的是 0」在屏幕上长得一样。
 *
 *  **顺序全是「首次出现」**（组与列轴取值都是）：cube 的 grain 已经按作者要的排序排过，尊重它，
 *  不自己按字典序再排一遍。
 *
 *  **列合计（`§22.2`）在这里长成最右那一组**：`values.pivotTotals` 是「把列轴那一维从分组里
 *  去掉之后再算一遍」的结果（两条取数路径各给一份），一格 = 这一行的行轴取值在那个更粗的
 *  分组下的度量值。**按行轴取值对行**，不靠次序——两份结果的组序本来就不一定一样（与小计那条
 *  「为什么存键而不是靠次序对组」同一段理由）。
 *
 *  **它不是「把左边那几列加起来」**：那种加法只对可加度量成立（`avg`、去重计数会给出一个
 *  像模像样的错数），所以取数那两处都是**重算**，折的这一层只负责摆格子。
 *
 *  三样缺一都不长那一组：组件标了 `totals`（**只认开关**，与 `totalsRow` 同一条）、
 *  `values.pivotTotals` 真回来了、调用方给了 `totalLabel` 那一句文案（「合计」两个字要走
 *  i18n，折点自己翻不出来）。前两条是「作者要了没有」，第三条是「这一面有没有把话递下来」
 *  ——调用的那五个面各传一次，漏传的症状是**那一列不见了**（有一条扫描钉着这五处）。
 *
 *  **折完把 `totals` / `subtotals` / `pivotTotals` 摘掉**：`totals` 是平面表的表尾**一行**、
 *  `subtotals` 只按第一个维度聚合，两个数都摆不进「某个列轴取值下」那一格（sidecar 也明文拒
 *  `PIVOT_WITH_SUBTOTALS`）；`pivotTotals` 已经折进那一组了，留着只是一份重复的大数据。
 *
 *  没有 `pivot`（或它指不到、行轴一维都不剩、一个度量都没有）时**原样返回入参**
 *  ——那几条都是「当没配」，与加这个键之前逐字节相同。 */
export function pivotValues(
  comp: ReportComponent,
  values: CellValues | undefined,
  /** 合计那一组的表头文案（见上：**不传就不长那一组**）。 */
  totalLabel?: string,
): { values: CellValues | undefined; groups: PivotGroup[] | undefined } {
  const flat = { values, groups: undefined as PivotGroup[] | undefined }
  const name = comp.type === 'table' ? comp.table?.pivot : undefined
  const cols = values?.columns
  const rows = values?.rows
  if (!values || !name || !cols?.length || !rows?.length) return flat
  const ci = cols.findIndex((c) => c.role === 'dimension' && c.name === name)
  if (ci < 0) return flat
  const rowIdx = cols.map((_c, j) => j).filter((j) => j !== ci && cols[j].role === 'dimension')
  const mIdx = cols.map((_c, j) => j).filter((j) => cols[j].role !== 'dimension')
  // 行轴要留一维（只剩表头的话 sidecar 报 `PIVOT_NEEDS_TWO_DIMS`）、至少要有一个度量
  // （没有度量时透视只是把列轴那一列搬到右边，没有意义）——两条都当「没配」
  if (!rowIdx.length || !mIdx.length) return flat

  // 列轴取值：首次出现序。同一格的文本走 `cellTextOf`（日期格式优先），与明细格同一套
  const text = cellTextOf(comp, name)
  const colVals: { key: string; text: string }[] = []
  const seen = new Set<string>()
  for (const r of rows) {
    const k = cellKey(r[ci])
    if (seen.has(k)) continue
    seen.add(k)
    colVals.push({ key: k, text: text(r[ci]) })
  }
  const groups: PivotGroup[] = colVals.map((v) => ({ key: v.key, text: v.text, span: mIdx.length }))

  // 列合计那一组（见上）。两列**按名字**对：两份结果是「同一个查询去掉一个维度」，度量名逐字
  // 相同，但**列的位置不保证**（cube 那条路度量列跟在维度列后面、查库那条路由 `query_dsl` 拼）。
  // 行轴那几维的名字有一个对不上（那份结果少了一维、或名字被改过）就**整组不要**：硬按位置
  // 凑出来的是「数字看着很正常的错数」，比少一列坏得多。度量名对不上只让那一格空着（看得见）。
  const tot = comp.totals === true ? values.pivotTotals : undefined
  const tCols = tot?.columns ?? []
  const tRow = tot?.rows ?? []
  const tDim = rowIdx.map((j) => tCols.findIndex((c) => c.role === 'dimension' && c.name === cols[j].name))
  const tMea = mIdx.map((m) => tCols.findIndex((c) => c.name === cols[m].name))
  const want = totalLabel !== undefined && tRow.length > 0 && tDim.every((j) => j >= 0)
  const byRow: Record<string, unknown[]> = {}
  if (want) {
    for (const r of tRow) byRow[tDim.map((j) => cellKey(r[j])).join('\u0001')] = tMea.map((j) => (j < 0 ? null : r[j]))
    // `key: ''`：这一组在列轴上**没有取值**（它不是「某个取值那一列」）。`cellKey` 给任何真取值
    // 都带前缀（`s` / `n` / `\u0000`），空串撞不上任何一个。`key` 眼下没有读者，这一格是留给
    // 将来要按它认「这是合计那一组」的地方的。
    groups.push({ key: '', text: totalLabel, span: mIdx.length })
  }

  // 折行：行轴取值相同的那些行并成一行，度量值落到「列轴取值 × 度量」那一格。
  // 落不到的格子留 `null`（空）——**不补 0**：那一格是真的没有数，补 0 会画出一个
  // 「这个地区这个月卖了 0 元」的假结论（与对比卡不补行同一条）。合计那一组同理。
  const order: string[] = []
  const folded: Record<string, unknown[]> = {}
  for (const r of rows) {
    const k = rowIdx.map((j) => cellKey(r[j])).join('\u0001')
    let cells = folded[k]
    if (!cells) {
      cells = new Array(rowIdx.length + groups.length * mIdx.length).fill(null)
      rowIdx.forEach((j, i) => { cells[i] = r[j] })
      folded[k] = cells
      order.push(k)
    }
    colVals.forEach((v, gi) => {
      if (cellKey(r[ci]) !== v.key) return
      mIdx.forEach((m, mi) => { cells[rowIdx.length + gi * mIdx.length + mi] = r[m] })
    })
    const hit = want ? byRow[k] : undefined
    if (hit) mIdx.forEach((_m, mi) => { cells[rowIdx.length + colVals.length * mIdx.length + mi] = hit[mi] })
  }
  const { totals: _totals, subtotals: _subtotals, pivotTotals: _pivotTotals, ...rest } = values
  return {
    values: {
      ...rest,
      columns: [...rowIdx.map((j) => cols[j]),
        ...colVals.flatMap(() => mIdx.map((m) => cols[m])),
        ...(want ? mIdx.map((m) => cols[m]) : [])],
      rows: order.map((k) => folded[k]),
    },
    groups,
  }
}

/** 表尾合计那一行的**逐格文本**（宽度对齐 `result.columns`）：第一个维度格写 label、其余维度格
 *  空着、度量格走同一套显示格式（`cellTextOf`，与明细同一个格式化函数——不然一列显示
 *  `1,234.57`、合计显示 `1234.5678`，用户会以为哪个算错了）。
 *
 *  返回 `undefined` = 这张表不该有合计行。四条判据：**组件没标 `totals`**（只认组件上的那个开关，
 *  不认结果里有没有 `totals` —— 导出的 `data.values` 是能手工改的，光看数据会在一个没开合计的
 *  组件上画出一行合计）、`values.totals` 不存在、一个维度都没有（那这张表本来就只有一行，表尾是
 *  重影）、没有度量列（没东西可加，画出来就是「合计」两个字孤零零占着第一格）。后三条与取数侧的
 *  `totalsSpecOf` / `cubeTotalsFor` 是同一条——手写 JSON 与面板两条路都走这里，所以「什么时候有
 *  合计」在渲染面只有这一处判据。
 *
 *  label 是 i18n 文案，从入参来（与 `empty`/`noMatch` 同一条路）：写进协议的话，AI 会拿它猜的
 *  语言把界面文案写进文档，而文档是四台渲染器共用的。 */
export function totalsRow(
  values: CellValues | undefined,
  comp: ReportComponent,
  label: string,
): string[] | undefined {
  const cols = values?.columns ?? []
  const totals = values?.totals
  if (comp.totals !== true || !totals || !cols.length) return undefined
  const first = cols.findIndex((c) => c.role === 'dimension')
  if (first < 0) return undefined
  if (!totals.length || !cols.some((c) => c.role !== 'dimension')) return undefined
  const out = cols.map(() => '')
  out[first] = label
  let k = 0
  cols.forEach((c, j) => {
    if (c.role === 'dimension') return
    out[j] = cellTextOf(comp, c.name)(totals[k])
    k += 1
  })
  return out
}

/** 明细表：快照是交付物，不截断（预览截断只为渲染速度，文件里没有这个约束）。
 *
 *  **有列但零行**照样出表头，底下一行明说「无匹配数据」：只出表头的空表与「这张卡片本来就没列」
 *  长得一样，读者分不出是筛没了还是坏了。跨源筛选下这是常态（见 `kpiHtml` 同一条注释）。
 *
 *  行序（分组、小计插在哪儿）全交给 `tableRenderRows`——四个面共用那一份，这里只负责包标记。
 *  合计行走 `<tfoot>`：Tablesort 只遍历 `tBodies[].rows`、分页的 `paginate()` 只 hide
 *  `tBodies[0].rows`，所以合计行**每一页都在、永远在最后、排不掉**——白拿，一行 JS 都不用加。
 *  也不做 `position: sticky`：PNG/PPTX 没有滚动，「钉住」在那里没有意义。
 *
 *  小计行走 `<tbody>` 里的小计行（它**是**数据的一部分，只是排法特殊），代价是这张表变成
 *  **汇总模式：不排序、不分页**——Tablesort 会把小计行当数据一起排（组被打散、小计跑到别的组
 *  底下），按行号切的分页则会从组中间切断，甚至出现「小计被藏起来、它的明细行还在」。
 *
 *  **显示选项（`component.table`）三样都在这里落标记**：列显隐在更上游就摘掉了
 *  （`visibleTableValues`，所以这里拿到的 `result` 已经是可见列）；列宽写进 `<colgroup>`；
 *  冻结列给前 n 列的格子挂 `fz` 类（粘性偏移由 `applyFrozenOffsets` 量了再写，CSS 算不出来）。
 *  表内搜索框挂在表格**上面**（`interactive` 时才出——静态面没有输入框可以点）。
 *
 *  **高亮（D1.4，末位那个 `pick`）**：命中的那一行整行不淡、行首那一格画一道框，其余按
 *  `selectStyle.fade` 淡下去。判据只有 `isPicked` 一处（第一个维度列），**与 `stampRows`
 *  盖值那一列同源**——两处各取一列的话，读者点的那一格与屏幕上标出来的那一格会错开一行。
 *
 *  **已知行为（不是漏做）**：表有分页（`TABLE_PAGE_SIZE`），命中的那一行**可能不在当前页**。
 *  产物**不自动翻页**——读者只是点了一下，屏幕却跳了页，比「标在别页」更糟。所以那一档接受
 *  「其余都淡着、命中那一行在下一页」，读者按一下 › 就看得到。`repaintPick` 那边另有一条
 *  对应的：重画这一张表时**把当前页码原样带过去**，读者不会因为点了一格就被送回第一页。 */
/** 一格卡片**两侧消耗掉**的宽度：`.cell` 的左右内边距 12×2 + 边框 1×2（见 `report-export`
 *  的 `baseCss` 里 `.cell` 那一行）。`cellWidth(w)` 给的是**盒子**宽，表能用的只有减掉两侧的
 *  那部分。**改 `baseCss` 那一行就要跟着改这个数**：症状是「钳完之后还差二十几个像素」，
 *  肉眼看不出来——`report-export.spec.ts` 有一条把这两处钉在一起。 */
export const CARD_CHROME_PX = 26

/** 量过的列排不下时，**没量过**的那几列至少该留多宽。取的是运行时拖列宽那一段的地板
 *  （`report-export` 的 `Math.max(48, …)`）：与读者自己拖出来的最小列宽同一个数。 */
const MIN_COL_HOLD = 48

/** 作者量过的那几列**排不下时按比例缩**（2026-09-25 修的存量缺陷）。
 *
 *  **症状**：`table-layout: fixed` 下，表宽 = max(容器的 100%, 量过的那些列之和)，多出来的宽度
 *  按列均分给**没量过**的那些。于是「量过的之和」一旦超过卡片宽，没量过的那几列份额就是 **0**
 *  ——它们的数不是被省略号截掉，是**根本画不出来**（D4.2 实测：16 列量了 8 列合计 976px，
 *  卡片 708px 时后 8 列各 0px；1440 上把三列各量到 500px 同样复现）。窄屏那一档 D4.2 用
 *  「钉住版面 + 外层横滑」修过（那条 CSS 还在，管的是另一件事：手机上页面被钉成 708px），
 *  **768 与桌面照旧塌**——所以这一条修在**生成期**，四个面一次修完。
 *
 *  **做法**：给没量过的那几列留一块 `hold`，量过的按比例缩进剩下的地方——
 *  - `hold = min(没量过列数 × 48, 可用宽 × 0.4)`：前者是「一列至少认得出是列」的地板，
 *    后者是**上限**——免得没量过的几列把作者量好的版面吃掉大半；
 *  - 缩的比例 `k = (可用宽 − hold) ÷ 量过之和`，只在真的排不下（`k < 1`）时生效。
 *  ⇒ 每一列都拿到**正数**宽度，表的总宽恒 ≤ 卡片可用宽：四个面都不用横滑、也不会溢出卡片。
 *
 *  **为什么不用 `min-width: max-content` + 横滑**（那是 D4.2 在窄屏上用的招）：那条只在**能滚**
 *  的地方成立。打印页与 PNG 长图是**定宽**交付物（PDF 在 `IMAGE_W = 1204` 上打），表比卡宽就会
 *  溢出卡片、在纸上被切掉——比 0px 更坏。生成期钳住是唯一四面都能用的一条。
 *
 *  **一条都没量过**（`widths` 里没有正数）时原样返回：那时连 `<colgroup>` 都不出，这个缺陷
 *  也谈不上（全是 `auto` 布局，浏览器按内容摊）。**恰好都量过**（没有没量过的列）时同样原样
 *  返回：没有谁是 0，表比卡宽就让它宽（作者的全部列都量过的情形，那是他要的版面）。 */
export function fitWidths(widths: readonly (number | undefined)[], avail: number): (number | undefined)[] {
  const num = (w: number | undefined): number => (typeof w === 'number' && w > 0 ? w : 0)
  const sum = widths.reduce<number>((n, w) => n + num(w), 0)
  const blanks = widths.filter((w) => num(w) === 0).length
  if (!sum || !blanks || sum + MIN_COL_HOLD * blanks <= avail) return [...widths]
  const hold = Math.min(MIN_COL_HOLD * blanks, avail * 0.4)
  const k = Math.max(0, Math.min(1, (avail - hold) / sum))
  return widths.map((w) => (num(w) ? num(w) * k : w))
}

/** 量过列宽的表（`.tfixed`）**必须把 colgroup 补全**，否则那张表就废了一半（2026-09-26）。
 *
 *  固定布局下**没写宽度的列只能平分剩余的宽度**，与内容无关：于是「客户名称」与「数量」拿一样
 *  宽——长的被省略号截掉、短的留着空，而表宽恒等于卡片宽 ⇒ **横向滚动条永远不出现**
 *  （用户报的正是这句：「怎么不出现横向滚动条了，而且列内容挤了」）。实测：16 列、只量了一列
 *  84px 的表，1576px 窗口下另外 15 列各 94px、好几列被截。
 *
 *  所以把没量过的那几列**按内容量出来补进去**：表宽于是等于各列内容需要的宽度之和，装不下就
 *  交给 `.scroll` 横滑——与拖列宽那条同一个姿态（`colgroupOf` 也是量完当下每一列才进固定布局，
 *  只是它从前只在**没有** colgroup 时才补，已有那份就原样用）。
 *
 *  **量法：先把自己翻回 `auto` + `max-content` 量一遍**，再翻回来。固定布局下量到的正是「被压扁
 *  之后」的宽度，量了等于没量。这一步是一次同步重排（只在初始化/重画时各做一次，不落帧）。
 *
 *  **量的是整列，不是某一格**（2026-09-26 第二轮，用户：「图标要始终跟在标题文本后边，被截掉的
 *  原因是内容宽度小于标题宽度，所以自适应宽度也要算上标题栏当成一个整体」）：`auto` +
 *  `max-content` 下**每个格子报出来的宽度就是这一列的实宽**——浏览器已经替我们取了「这一列所有
 *  格子的需要」里的最大值，表头整行（标题 + 那枚行内箭头）与正文各行都在账上。所以量**一整行
 *  正文格**（不是表头）就够了：它与列一一对应，而透视表的表头是两行、还带 `rowspan`/`colspan`，
 *  逐格量会错位。表被筛空时正文里那唯一一行是**一格跨全表**的空态提示（不是正文格），得跳过它
 *  去找下一行；一行正文都没有才退回表头最后一行。
 *
 *  **取整只能往上取**：从前的 `Math.round` 把 86.41 砍成 86，内容盒于是差 0.4px 装不下那行字
 *  ——`text-overflow: ellipsis` 判的是**行盒**（字 + 间距 + 箭头）溢出，差这 0.4px 就把**整条
 *  标题**连同箭头换成「客户地区…」（16 列真报表、1280px 窗口下 8 个标题如此，量出来全是 86.41
 *  对上账上 86.40）。向上取整之后，账与列宽之间那点小数只会往「宽一点」偏。
 *
 *  **作者钉过宽的那几列：至少要放得下自己的标题**（同一轮）：`columns[名].w` 是作者拖出来的，
 *  而拖的起点是**当下渲染出来的宽度**（画布 `gripDown` 的 `startW` 取的就是 `getBoundingClientRect`
 *  ——旧代码量窄多少，钉下来的就跟着窄多少），所以「84」这种值未必是有意收窄，而是上一个缺陷的
 *  存底。做法是把正文与合计行**摘掉再量一遍**，拿到「只有标题栏时这一列多宽」：量到的值本身
 *  **不会低于钉住的那个数**（实测钉 200px 就量到 200、钉 40px 量到的是标题要的 86.41），于是
 *  「放宽的照旧、窄过标题的抬到标题宽度」这两件事是同一条式子给的。
 *
 *  **两种量法各只在用得上的时候做**：要补的列才需要整列那一遍，钉住的列才需要标题栏那一遍——
 *  最常见的「一列都没量过」那张表因此不多花一次重排。
 *
 *  **产物那一份是内联进运行时的同一段源码**（见 `report-export` 的 `initExtras`）——两边各写
 *  一遍的话，同一个毛病会只修好一半：画布补了、产物没补，而用户看的是产物。 */
export function fillColWidths(table: HTMLTableElement): void {
  const cg = table.querySelector('colgroup')
  if (!cg) return
  const cols = Array.from(cg.children) as HTMLElement[]
  const pinned = cols.some((c) => !!c.style.width)
  // 🔴 **一列都没钉住 ⇒ 立刻收手**：这是「作者一列都没拖过」的那张表，它的宽就该恒等于卡片宽、
  //    布局就该是纯 `auto`。从前这里照样往下走，把**每一列**都按内容量出来写死，末尾再无条件
  //    钉一句 `min-width: max-content`（见函数尾）⇒ 表的最小宽成了「各列内容宽之和」（每列还
  //    `Math.ceil` 各进了一位），列一多必然超过卡片，外层那条 `overflow: auto`（画布
  //    `ReportCanvas` 的滚动盒）于是**常驻**一条横向滚动条——用户口径 2026-10-13：「表格始终
  //    显示着横向滚动条」。
  //    ⚠️ 判据必须取**进门那一刻**：这个函数自己会把量出来的宽度写回 `<col>`，跑过一趟之后
  //    每一列都有了 `style.width`，下一趟再判就成了 `pinned` ——用它自己的上一趟当依据，
  //    这条早退永远不生效。
  //    产物那一面本来就只在 `hasW`（作者量过列宽）时才出 `<colgroup>` 与 `.tfixed`
  //    （`report-cell.tableHtml`）⇒ 这一句对产物是**空操作**，只把画布拉回同一套判据。
  if (!pinned) return
  const blanks = cols.some((c) => !c.style.width)
  const prevLayout = table.style.tableLayout
  const prevWidth = table.style.width
  table.style.tableLayout = 'auto'
  table.style.width = 'max-content'
  // ① 整列的需要：表头整行 + 正文 + 合计行一起算（正文行与列一一对应，见上面那段）
  let full: number[] = []
  if (blanks) {
    // 正文里只认**格数与列数对得上**的那一行：表被筛空时正文只剩一格跨全表的「无匹配数据」，
    // 照格序对列会把整表宽度记到第一列、余下各列一并落空，表头于是挤成一团（用户 2026-09-26
    // 那一句「筛选数据为空，表头就乱了」）。一行都对不上（画布那面根本不画空态行）才退回
    // 表头最后一行——它与列同样一一对应。
    const body = Array.from(table.tBodies[0]?.rows ?? [])
    const row = body.find((r) => r.cells.length === cols.length) ?? table.tHead?.rows[table.tHead.rows.length - 1]
    if (row) full = Array.from(row.cells).map((c) => Math.ceil(c.getBoundingClientRect().width))
  }
  // ② 只有标题栏时的需要：把正文与合计行摘掉再量一遍（合计行的数比标题宽得多，留着会把钉住的列撑开）
  let head: number[] = []
  if (pinned) {
    const off: [HTMLElement, string][] = []
    for (const b of [table.tBodies[0], table.tFoot]) {
      if (b) {
        off.push([b, b.style.display])
        b.style.display = 'none'
      }
    }
    const hr = table.tHead?.rows[table.tHead.rows.length - 1]
    if (hr) head = Array.from(hr.cells).map((c) => Math.ceil(c.getBoundingClientRect().width))
    for (const [b, d] of off) b.style.display = d
  }
  table.style.tableLayout = prevLayout
  table.style.width = prevWidth
  cols.forEach((c, i) => {
    const w = c.style.width ? head[i] : full[i]
    if (w) c.style.width = `${w}px`
  })
  // 与拖列宽那条同一条兜底：量过的列之和可以超过卡片宽，那时表要按内容撑开、让外层横滑。
  // ⚠️ 走到这儿的一定是「至少钉住了一列」的表（进门的早退管着）；一列都没钉住的纯 auto 表
  // 在此**之前**就返回了 —— 它们不给下限，横滑条因此不再常驻。
  table.style.minWidth = 'max-content'
}

function tableHtml(
  comp: ReportComponent,
  result: CellValues | undefined,
  empty: string,
  noMatch: string,
  theme: ReportTheme,
  interactive: boolean,
  totalsLabel?: string,
  subtotalLabel?: string,
  searchLabel?: string,
  searchNoneLabel?: string,
  pick?: CellPickLike,
  /** 分页条上那句条数的**模板**（`ReportFilterLabels.rowsTotal`，「共 {n} 条」）。与上面那几句
   *  同一条「追加在末位」的纪律；缺省 = 那一格整格不出（见 `pagerHtml`）。 */
  rowsTotalLabel?: string,
  /** 分页条上「每页几行」那句的模板（`ReportFilterLabels.pageSize`，「每页 {n} 条」）。同上一条。 */
  pageSizeLabel?: string,
): string {
  // **列显隐在这里之前就做完了**：`visibleTableValues` 摘掉隐藏列并同步重排 totals/subtotals，
  // 这里若再摘一次，`tableStyles` 那些按下标对齐的数组就会与 cols 错开。
  // 透视接着折（`pivotValues`）：它改的是**列清单本身**，所以必须在所有按下标对齐的东西之前。
  // 合计那一句文案**照传**（`totalsLabel`）：平面表上它喂的是表尾那一行，透视表上喂的是最右那一组
  // ——同一颗开关两种形状，文案是同一句（见 `pivotValues` 第三条判据）。
  const { values, groups } = pivotValues(comp, visibleTableValues(comp, result), totalsLabel)
  const cols = values?.columns ?? []
  const rows = values?.rows ?? []
  if (!cols.length) return `<div class="muted">${esc(empty)}</div>`
  const spec = comp.table
  // 冻结列的上限：透视之后只有**行轴那几列**冻得住——列轴那几组本来就在右边的滚动区里
  // （把它们也冻上会盖住正文，而且「前 n 列」在这里已经不是一个有意义的说法了）
  const rowDims = groups ? cols.filter((c) => c.role === 'dimension').length : cols.length
  const frozen = Math.max(0, Math.min(Math.trunc(spec?.frozen ?? 0) || 0, rowDims))
  /** **右边**冻住的后 m 列（2026-09-26 用户：「要支持左右两边可以锁定」）。上限是
   *  `rowDims − frozen`：两边加起来不许把可滚的列吃光，否则同一格会既粘左又粘右
   *  （面板上那颗输入框卡的是同一个数）。 */
  const frozenRight = Math.max(0, Math.min(Math.trunc(spec?.frozenRight ?? 0) || 0, rowDims - frozen))
  const entries = tableRenderRows(values, comp, subtotalLabel, totalsLabel)
  const summary = entries.some((e) => e.kind === 'subtotal')
  // 高亮（D1.4）：哪一行被标着、这张表要不要淡。**一个命中项都没有就什么都不加**——于是
  // 「值不在这一面上」与「本卡没配高亮」输出逐字节相同（见 `isPicked` 那段）。
  // 列取**折过之后仍在最前的那一个维度列**，与 `stampRows` 盖值那一列同源。
  const firstDim = cols.findIndex((c) => c.role === 'dimension')
  const hitAt = (e: TableRenderRow): boolean =>
    e.kind === 'data' && isPicked(rows[e.index ?? -1] ?? [], firstDim, pick)
  const hasHit = pick ? entries.some(hitAt) : false
  // 两个粘性类是**两头各一根**：`fz` 粘左、`fzr` 粘右（偏移都由 `applyFrozenOffsets` 量了再写）
  const fz = (j: number) => (j < frozen ? ' fz' : j >= cols.length - frozenRight ? ' fzr' : '')
  // 数值列显式声明排序法：Tablesort 默认拿首行文本去猜，而这里显示的是 `toLocaleString()`
  // 的「1,234」，不声明就会按字符串排序（1,234 排在 900 前面）。排序器在 runtimeJs 里注册。
  // 汇总模式与透视表下都不声明：`data-sortable` 都没了，这个属性只会让人以为还能点。
  const numAttr = (j: number) =>
    summary || groups || cols[j].role === 'dimension' ? '' : ' data-sort-method="number"'
  const th = (j: number, html: string, extra = '') =>
    `<th class="${cols[j].role === 'dimension' ? 'l' : 'r'}${fz(j)}"${numAttr(j)}${extra}>${html}</th>`
  // 表头：**透视表两行**（第一行是行轴维度 + 列轴各组的组名，第二行是度量名），平表一行。
  // 组名那几格 `colspan` = 组里的度量数；行轴那几格 `rowspan="2"` 贯穿两行。
  const head = groups
    ? `<tr>${cols.slice(0, rowDims).map((c, j) => th(j, esc(c.name), ' rowspan="2"')).join('')}`
      + groups.map((g) => `<th class="r" colspan="${g.span}">${esc(g.text)}</th>`).join('') + '</tr>'
      + `<tr>${cols.slice(rowDims).map((c, j) => th(rowDims + j, esc(c.name))).join('')}</tr>`
    : `<tr>${cols.map((c, j) => th(j, esc(c.name))).join('')}</tr>`
  // 列宽：只给**作者量过的那几列**写 `<col>`（其余交给浏览器的 auto 布局按内容摊）。
  // 一条 `w` 都没有时整只 `<colgroup>` 都不出——空 colgroup 与没有它渲染结果一样，
  // 但会让「这份定义里量过列宽吗」在 DOM 上看不出来。
  //
  // 量过列宽就**同时切成 `table-layout: fixed`**：auto 布局里 `<col>` 的 width 只是「建议」，
  // 表格 `width:100%` 时浏览器会按内容比再摊一遍，作者拖出来的 140px 到屏幕上可能是一百七
  // ——两个面各摊一次还会摊出两个结果。fixed 布局下这一串宽度就是**比例**（表比它们之和大时，
  // 多出来的按列均摊，CSS 2.1 §17.5.2.1），两端同一套算法。这也正是读者在产物里拖列宽时
  // runtime 加的那个类（`.tfixed`），作者与读者走的是同一档。
  const widths = cols.map((c) => spec?.columns?.[c.name]?.w)
  const hasW = widths.some((w) => typeof w === 'number' && w > 0)
  // **排不下就按比例缩**（`fitWidths`）：不缩的话，没量过的那几列份额是 0——那是 2026-09-25
  // 修掉的存量缺陷（「量过的列之和 > 卡片宽」，768 与桌面同样会塌，不只是窄屏）。
  const fitted = fitWidths(widths, cellWidth(comp.layout?.w ?? 12) - CARD_CHROME_PX)
  const colgroup = hasW
    ? `<colgroup>${fitted.map((w) => (typeof w === 'number' && w > 0 ? `<col style="width:${Math.round(w)}px">` : '<col>')).join('')}</colgroup>`
    : ''
  // 条件格式的样式按整列算再按下标取——这里不截断，与 report-format 的域天然一致
  const styles = tableStyles(comp, values, theme)
  const cell = (e: TableRenderRow, j: number): string => {
    // 只有数据行取条件格式的色：小计/合计「是这一列的总数」，不是第 N 行数据
    const st = e.kind === 'data' ? styles[j]?.[e.index ?? -1] : undefined
    // **数据条与图标集（C2）**：两样都没有时这一格与加它们之前**逐字节相同**（不套 span、
    // 不加属性）——判据 3′ 那四条基线里有两条量的就是这里的输出，多一个字节就红。
    // 条自己：左起、上下各让 1px（贴着格子边的那条会与行分隔线连成一片）、圆角 2px。
    // 长度与颜色都由 `columnStyles` 算好（`bar` 与 `barColor` 同生同灭），少一个就不画。
    const bar =
      st?.bar !== undefined && st.barColor
        ? `<i style="position:absolute;left:0;top:1px;bottom:1px;border-radius:2px;`
          + `width:${(st.bar * 100).toFixed(2)}%;`
          + `background:${rgbaOf(st.barColor, BAR_ALPHA)}"></i>`
        : ''
    const hasBar = bar !== ''
    const css = [
      st?.color ? `color:${st.color}` : '',
      st?.bg ? `background:${st.bg}` : '',
      // 条是绝对定位的，得有个定位的祖先（只有真画条时才写这一条）
      hasBar ? 'position:relative' : '',
    ].filter(Boolean).join(';')
    // 图标在字前面（Excel 的位置感），两者一起进同一个盒子
    const inner = (st?.icon ? iconSvg(st.icon, theme) : '') + esc(e.cells[j])
    // **有条才套那一层 span**：条与字同处一格，而绝对定位的那一层画在行内内容之上——
    // 不把字（与图标）抬进一个 `position:relative` 的盒子，条就会盖住它们。
    const content = hasBar ? `<span style="position:relative">${inner}</span>` : inner
    // 命中那一行**整行挂标记**（那一行不淡），**首格再挂一个**（框画在这一格上）。
    // 两个标记各管一半：整行的那个管「其余各格别淡」，首格那个管「框画在哪儿」。
    const marked = hitAt(e) && firstDim === j
    return `<td class="${cols[j].role === 'dimension' ? 'l' : 'r'}${fz(j)}"${css ? ` style="${css}"` : ''}${marked ? ' data-pick="1"' : ''}>${bar}${content}</td>`
  }
  const body = rows.length
    ? entries
        .filter((e) => e.kind !== 'totals')
        .map((e) => `<tr${e.kind === 'subtotal' ? ' class="subtotal-row"' : ''}${hitAt(e) ? ' data-pick="1"' : ''}>${e.cells.map((_t, j) => cell(e, j)).join('')}</tr>`)
        .join('')
    : `<tr><td class="l" colspan="${cols.length}"><span class="muted">${esc(noMatch)}</span></td></tr>`
  // **一行数据都没有时不画合计行**：同一套筛选下合计那条查询只会回一整行 NULL（sum）或 0
  // （count），压在「无匹配数据」底下既像是那些 0 属于上面那张空表、又比那句说明更难懂。
  // `tableRenderRows` 在零行时本来就不排合计那条，这里的 `rows.length` 只是把这条口径写明白。
  const foot = entries.find((e) => e.kind === 'totals')
  const tfoot = foot
    ? `<tfoot><tr class="totals-row">${foot.cells.map((_t, j) => cell(foot, j)).join('')}</tr></tfoot>`
    : ''
  // 每页几行：**作者可以按表改**（`table.pageSize`），缺省与夹取都在 `pageSizeOf` 一处。
  // 分页条出不出按它判（不是按那个常量）——作者把每页缩到 10 行，20 行的表就该有分页条。
  const page = pageSizeOf(spec)
  const pager = interactive && !summary && rows.length > page ? pagerHtml(rows.length, rowsTotalLabel ?? '', page, pageSizeLabel ?? '') : ''
  // 透视表**不给点排序**：表头是两行、还带 `rowspan`/`colspan`，Tablesort 读表头那一套会认错列
  // （它按最后一行的格子数对列，行轴那几格在第二行里没有对应物）。与汇总模式不排序同一个姿态：
  // 与其点下去排错，不如不给点。
  const attrs = summary || groups ? '' : ' data-sortable'
  // 量过列宽就带 `tfixed` 类（理由见上面 colgroup 那段：那是与 fixed 布局配对的写法）。
  // 有命中项再带上 `pick-fade`——两样进的是**同一个类属性**，各写一个 `class=` 就是后一个
  // 把前一个顶掉（`tfixed` 没了，列宽当场按 auto 重摊一遍，表格抖一下）。
  const cls = [hasW ? 'tfixed' : '', hasHit ? 'pick-fade' : ''].filter(Boolean).join(' ')
  const fixed = cls ? ` class="${cls}"` : ''
  // 表内搜索：**只在 `interactive` 的面上出**（静态面没有输入框可以点，画一只假的比不画更糟，
  // 与排序箭头同一条）。框里的字由 runtime 逐格比对后 hide 行——先筛行再分页，见 `paginate`。
  // 零匹配那句**跟框一起出**（默认藏着，runtime 按命中数开合）：一张只剩表头的表与「这张卡片
  // 坏了」长得一样，而读者刚刚亲手做了件事。
  const search =
    interactive && spec?.search === true
      ? `<input class="tsearch" type="search" data-tsearch placeholder="${esc(searchLabel ?? '')}" />`
        + `<div class="tnone" data-tnone hidden>${esc(searchNoneLabel ?? '')}</div>`
      : ''
  // 冻结列：偏移由 `applyFrozenOffsets` 量了再写到每一格上（CSS 算不出「前几列加起来多宽」），
  // 这里只留两个把手 `data-frozen` / `data-frozen-right`——量的时候不必再去猜组件里写了什么。
  const frozAttr = frozen || frozenRight ? ` data-frozen="${frozen}" data-frozen-right="${frozenRight}"` : ''
  // 淡化系数只写在这一处（容器上），逐格写一遍是几百个行内样式（见 `pickFadeVar` 那段）
  const pickAttr = hasHit ? pickFadeVar(comp) : ''
  // 「适应内容」的表格：卡片填满整格，表格 `height:100%` 把栅格取整多出来的几像素
  // 摊进行高；`margin-bottom:0` 去掉 Pico 的下边距（否则又会顶出一截）。
  const fitAttr = spec?.height === 'content' ? ' style="margin-bottom:0;height:100%"' : ''
  return `<div class="cell-body">${search}<div class="scroll"><table${attrs}${fixed}${pickAttr}${frozAttr}${fitAttr}>${colgroup}<thead>${head}</thead><tbody>${body}</tbody>${tfoot}</table></div>${pager}</div>`
}

/** 冻住前 n 列的粘性偏移：**唯一一处算法**，产物 runtime 与设计器画布都调它（所以它进 FNS、
 *  挂在 `__spCell` 上）。
 *
 *  为什么非得量不可：`position: sticky` 的 `left` 要的是「前面那几列加起来多宽」，而这张表是
 *  `width:100%` 的 auto 布局——宽度由内容比决定，CSS 里写不出来。写死 px 等于把列宽扯成两套
 *  真源，一改列宽就错位（而那在屏幕上只是「冻住的列叠在一起」，看不出是宽度算的）。
 *
 *  量的是**表头那一行**：列的宽度由它定（正文格与它同宽）。量完写到每一行的这一列上——
 *  `table.rows` 一次拿到全部行（thead → tbody → tfoot 的顺序），只写表头的话正文会从冻住的
 *  表头底下滑过去。
 *
 *  **不写 `left` 就是「没冻」**：CSS 里那两档只给 `position: sticky` 与层级，偏移全靠这里。
 *  所以量不出来时（`display:none` 的页面、还没排版的 iframe）是「没冻住」而不是「叠成一堆」。
 *  `getBoundingClientRect().width` 取的是**渲染**宽度，`offsetWidth` 会四舍五入成整数——
 *  十几列各差 0.4px，最后一列的偏移就能差出 5px。 */
export function applyFrozenOffsets(table: HTMLTableElement, n: number, m = 0): void {
  const rows = Array.from(table.rows)
  const head = rows[0]
  if (!head || (n <= 0 && m <= 0)) return
  const total = head.cells.length
  const lefts = Math.min(n, total)
  let left = 0
  for (let j = 0; j < lefts; j += 1) {
    const w = head.cells[j].getBoundingClientRect().width
    for (const row of rows) {
      const cell = row.cells[j]
      if (cell) cell.style.left = `${left}px`
    }
    left += w
  }
  // 右边那 m 列：**从右往左**累加（`right` 与 `left` 一样是粘性偏移，只是量的是另一头）。
  // 与左边不重叠——两头的数由调用方夹过（`rowDims − frozen`）。
  const rights = Math.min(m, total - lefts)
  let right = 0
  for (let k = 0; k < rights; k += 1) {
    const j = total - 1 - k
    const w = head.cells[j].getBoundingClientRect().width
    for (const row of rows) {
      const cell = row.cells[j]
      if (cell) cell.style.right = `${right}px`
    }
    right += w
  }
}

/** 图标集那五个中的一个 → 一段内联 `<svg>`（C2）。
 *
 *  **不用 `<img>`、不用图标字体、不引外链**：产物是断网可开的一个 .html，那条纪律不能变
 *  （见 `report-export` 的文件头）。所以是内联的 `<path>`——五个形状合起来不到 200 字节。
 *
 *  尺寸与右边那一格空隙取的是 `ICON_W`/`ICON_GAP`：**PNG 那一面按同一对数给那一列加宽**
 *  （`tableMetrics` 的 `natural`），两处引用同一个常数，不是两处各写一个数。
 *  `vertical-align:-1px` 是让图标与数字的基线对齐（不写它会骑在字腰以上）——
 *  它与加宽无关，所以落在这一处的行内样式里，不进那两个常数。 */
function iconSvg(icon: FormatIcon, theme: ReportTheme): string {
  const d = ICON_PATHS[icon]
  if (!d) return ''
  return `<svg width="${ICON_W}" height="${ICON_W}" viewBox="0 0 ${ICON_BOX} ${ICON_BOX}" aria-hidden="true"`
    + ` style="vertical-align:-1px;margin-right:${ICON_GAP}px">`
    + `<path d="${d}" fill="${iconColor(icon, theme)}"></path></svg>`
}

/** 迷你条：一条轨 + 零线 + 模型给的那几根杠，都从**零线**起量、往两边长（§22.10 S4 三档：
 *  `rail` 对照在上、本期在下两根，`delta` 只画差额那一根，`duo` 对照关于零线翻到左边、本期在右）。
 *
 *  哪几根、各在哪一段**全由 `compareModel` 出**，这里只把 `role` 翻成道与色——五个面各判一次
 *  「这根是什么」的话，同一个 `duo` 在屏幕上朝左、导出里朝右，是迟早的事。
 *
 *  三根共用同一套轨道坐标（`zero` 与模型算好的区间），所以**同一张卡里两行的长短可以直接比**；
 *  逐行各归一化的话，一个 10 与一个 1000 会画成一样长。全是 0..1 的比例，落笔靠百分比——
 *  画布与 PNG 两个面按同一份比例自己画，宽度由各自算。
 *
 *  颜色走主题（由调用方给进来），不写死在 CSS 里：深色主题下写死的灰会与卡片底色撞上。
 *  差额那一根与差额那一格**同一个色**（`tone` 判过涨跌、也被条件格式改写过，这里不重判，
 *  没档就是正文色）。**取 `CompareRow['tone']` 而不是自己写那两个字面量**：那一个字段的类型
 *  就是「这条轨该上哪一档」的全部口径，在这里再抄一遍等于多一处会漂的声明。 */
function barHtml(bar: CompareBarRect[], zero: number, theme: ReportTheme, tone?: CompareRow['tone']): string {
  const pct = (v: number) => `${(v * 100).toFixed(3)}%`
  // 三条道，道高 4px、轨道 10px：对照在上（0）、差额在中（3）、本期在下（6）。
  // **上下两条**而不是叠着画——叠着时短的那根会被长的盖住，「本期比对照短」在图上就消失了。
  const LANE: Record<CompareBarRole, number> = { base: 0, diff: 3, cur: 6 }
  const COLOR: Record<CompareBarRole, string> = {
    base: theme.page.muted,
    diff: tone ? theme.tone[tone] : theme.page.text,
    cur: theme.page.text,
  }
  const seg = (s: CompareBarRect, lane: number, color: string) =>
    `<i style="position:absolute;top:${lane}px;height:4px;min-width:1px;border-radius:2px;` +
    `left:${pct(s.from)};width:${pct(s.to - s.from)};background:${color}"></i>`
  return (
    // 零线：负值那些行是从它往左长的，没有它那根杠看着像画错了方向
    `<i style="position:absolute;top:0;bottom:0;width:1px;left:${pct(zero)};background:${theme.page.cardBorder}"></i>` +
    bar.map((s) => seg(s, LANE[s.role], COLOR[s.role])).join('')
  )
}

/** 对比卡的正文：一张小表，列是「本期 / 对照 / 差额 / 差额率 / 迷你条」，行是维度取值。
 *
 *  **复用表格那一整套标记与类**（`.cell-body` / `.scroll` / `table` / `th.l|r` / `td`）：对比卡
 *  本来就是一只有表头的表，另起一套类名等于把边框、内边距、吸顶表头再抄一遍，抄的那份迟早
 *  与表格那边不一样。新东西只有迷你条。
 *
 *  每一格的**字**一律来自 `compareModel`（五个面同一份）：`+240` 与 `240`、`+24.0%` 与 `24%`
 *  在屏幕上都是「对比」，读者却会得出两个结论。这里只负责包标记。
 *
 *  **有列但零行照样出表头**，底下一行明说「无匹配数据」——与 `tableHtml` 同一条：只出表头的
 *  空表与「这张卡片本来就没列」长得一样，读者分不出是筛没了还是坏了。
 *
 *  `pick`（D1.4 高亮）是**末位可选的那一个**：不给就是从前那一份输出（逐字节）。那一行整行
 *  不被淡化、它的**标签格**上画出框——与表格那边同一条（整行的标记管「别淡」，首格的管
 *  「框画在哪儿」），只是这里的「首格」是标签列。
 *
 *  `totalsLabel`（§22.10 G3）是**最后一个**：表尾合计那一行首格的字，与表格那张卡**同一句**
 *  （同一个 i18n 键，一路从 `cellBodyHtml` 传进来）。不给 = 不画合计行——见 `compareModel`。 */
function compareHtml(
  comp: ReportComponent,
  result: CellValues | undefined,
  empty: string,
  noMatch: string,
  theme: ReportTheme,
  labels?: CompareLabels,
  pick?: CellPickLike,
  totalsLabel?: string,
): string {
  const cols = result?.columns ?? []
  if (!cols.length) return `<div class="muted">${esc(empty)}</div>`
  const m = compareModel(comp, result, labels, totalsLabel)
  /** 命中的是哪一行：**按 `ri` 取原始行、拿首维取值比**，与图表（`withPick`）和表格（`stampRows`）
   *  同一个口径——`label` 是**画出来的**（多维接成 `a · b`、日期还过一遍格式），拿它去比等于拿成品
   *  反推原值，配了日期格式的那一列会**一个都命中不了**。
   *
   *  §22.10 G2 之前这里是「模型下标 = 原始行下标」，靠一条长度闸兜着；加了排序与前 N 之后那条
   *  一一映射断了，所以改**按 `ri` 查**（模型行自己记着它是原始行的第几行）。闸留住、只是换了
   *  问法：`ri` 越界就当没命中——那条闸盖的是「取数结果与模型对不上」那一类，那时错位标出来的
   *  是**另一行**，而屏幕上一点异常都看不出来（与 `withPick` 那条长度闸同款）。 */
  const raw = splitColumns(result)
  const first = raw.dims[0] ?? -1
  const hitAt = (r: CompareRow): boolean =>
    r.ri >= 0 && r.ri < raw.rows.length && isPicked(raw.rows[r.ri] ?? [], first, pick)
  const hasHit = pick ? m.rows.some((r) => hitAt(r)) : false
  const head = m.cols.map((c) => `<th class="${c.align === 'left' ? 'l' : 'r'}">${esc(c.label)}</th>`).join('')
  const cells = (r: CompareRow, hit: boolean): string =>
    m.cols
      .map((c) => {
        if (c.key === 'bar') {
          // 轨道宽度 100%：它就是一列，条长由里面的百分比定，不由列宽定——列宽是「排得下多少字」
          // 决定的，与数据无关
          const track = r.bar ? barHtml(r.bar, m.zero, theme, r.tone) : ''
          return `<td class="l"><span style="position:relative;display:inline-block;width:100%;min-width:48px;height:10px">${track}</span></td>`
        }
        // 字（含方向标）全在 `compareCellText` 里拼——五个面同一份
        // 颜色档（§22.10 G4）：条件格式与 `goodWhen` 谁赢已经在模型里结算过，这里只查表。
        const tone = compareToneAt(r, c.key)
        const color = tone ? theme.tone[tone] : ''
        // 框只画在**标签格**上：数值那几格被标出来会让「这一行被选中」看着像「这个数被选中」
        // （差额那一格本来就有颜色档，再叠一个框，两个强调互相盖）
        const marked = hit && c.key === 'label'
        return (
          `<td class="${c.align === 'left' ? 'l' : 'r'}"${color ? ` style="color:${color}"` : ''}${marked ? ' data-pick="1"' : ''}>` +
          `${esc(compareCellText(r, c))}</td>`
        )
      })
      .join('')
  // 版面（§22.10 S1–S3 + S5）。**缺省那一档一个字节都不多写**：五样全缺省时下面三段
  // （类 / 变量 / 标题）都是加这个字段之前那一段，输出逐字节相同。
  //
  // 表头的两档靠**类**切换（`tinted` 多压一层底、`none` 整行不画）：底色与 `thead` 上的事
  // 行内写不了（`th` 有自己那条规则）。字号与内边距走**变量**：它们要落到每一个 `th`/`td` 上，
  // 逐个格子写行内样式是几百个字节（与 `.pick-fade` 那条同一个理由），所以变量挂在 `table` 上，
  // 由 baseCss 那几条规则（`.cmp th` / `.cmp td` / `.cmp`）读——兜底值就是今天那两个数。
  const st = compareStyleOf(comp)
  const bx = compareBoxOf(st)
  const tint = compareTint(theme)
  const headCls = st.head === 'tinted' ? ' tinted' : st.head === 'none' ? ' nohead' : ''
  const vars = [
    ...(st.tier === 'body' ? [] : [`--cmp-px:${bx.px}px`]),
    ...(st.density === 'cozy'
      ? []
      : [`--cmp-hy:${bx.headY}px`, `--cmp-hx:${bx.headX}px`, `--cmp-ry:${bx.rowY}px`, `--cmp-rx:${bx.rowX}px`]),
    ...(st.zebra ? [`--cmp-zebra:${tint.zebra}`] : []),
    ...(st.head === 'tinted' ? [`--cmp-head:${tint.head}`] : []),
  ]
  const styleAttr = vars.length ? ` style="${vars.join(';')}"` : ''
  const title = st.title ? `<div class="cmp-title">${esc(st.title)}</div>` : ''
  // 有列、筛完一行不剩：那一格占位**照旧要有**（表头不画时它也一样要——它就是正文区里唯一那行）
  const body = m.rows.length
    ? m.rows
        .map((r) => {
          const hit = hitAt(r)
          return `<tr${hit ? ' data-pick="1"' : ''}>${cells(r, hit)}</tr>`
        })
        .join('')
    : `<tr><td class="l" colspan="${m.cols.length}"><span class="muted">${esc(noMatch)}</span></td></tr>`
  // 类与变量**分成两处拼**（与 `tableHtml` 那条同款）：命中项一个都没有时两个都是空串，
  // 于是「值不在这份结果里」与「本卡没配高亮」的输出逐字节相同。
  const cls = ` class="cmp${st.zebra ? ' zebra' : ''}${headCls}${hasHit ? ' pick-fade' : ''}"`
  const fadeAttr = hasHit ? pickFadeVar(comp) : ''
  // 表尾合计（§22.10 G3）：标记与表格那张卡的合计行**逐字同款**（`<tfoot>` + `class="totals-row"`），
  // 所以那几条已经烘在产物里的规则（`tfoot td` 的加粗与那条 2px 上边框、悬停底色）在这一面白拿
  // ——这一笔一个 CSS 字节都没加。**它不在 `<tbody>` 里**：排序脚本遍历的是 `tBodies[0].rows`、
  // 高亮的淡化也只看正文那几行，合计行因此天然「排不动、点不动、淡不了」（与它 `ri = -1` 同一条）。
  const foot = m.footer ? `<tfoot><tr class="totals-row">${cells(m.footer, false)}</tr></tfoot>` : ''
  return `<div class="cell-body">${title}<div class="scroll"><table${cls}${fadeAttr}${styleAttr}>`
    + `<thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table></div></div>`
}

/* ── 版式件 / 数据展示件 / 组合卡的正文档（2026-10-13，第一百三十一轮）──────────────
 *
 *  这七个的画法**都在这儿**，而不是各自一个模块：它们与表格/指标卡共用同一批小工具
 *  （`esc` / `cellTextOf` / `barColor`），挪出去就是一次环（见 `report-extra.ts` 顶上那段）。
 *  三族各自的**判据**（取哪几行、条多长、摆几列）在 `report-extra.ts`，这里只管拼串。
 *
 *  ⚠️ 这里面每一个都会被内联进产物运行时（`FNS`），所以只能调「也在名单里」的东西，
 *  并且**不读任何模块级常量**——见 `FNS` 那段说明。
 */

/** 分隔线：一条**居中**的线。
 *
 *  居中不是装饰：分栏格里那条竖线、几行高里的那条横线，贴着上沿画会看着像「上面那一段的
 *  下边框」。所以外面套一只 flex 居中的壳，线本身 `height:0` / `width:0` + 单边 border。
 *  **不用 `<hr>`**：它自带一圈浏览器样式（上下 margin、`border-style: inset`），
 *  在产物那份 Pico 里还要再压一遍，不如自己画一条。 */
function dividerHtml(comp: ReportComponent, theme: ReportTheme): string {
  const s = dividerSpecOf(comp)
  const color = theme.page.cardBorder
  const line =
    s.dir === 'v'
      ? `display:block;border-left:${s.thick}px ${s.line} ${color};height:100%`
      : `display:block;border-top:${s.thick}px ${s.line} ${color};width:100%`
  return `<div style="display:flex;align-items:center;justify-content:center;width:100%;height:100%"><i style="${line}"></i></div>`
}

/** 标题条：左边一道强调色竖条 + 一行字（可居中/右对齐），底下可选一条通栏细线。
 *
 *  字号/字重**不在这里定**——它在产物那份 `.hd-t` 规则上（`report-export.extraCss`，
 *  数值取自 `TEXT_TIERS.subhead`）。原因不只是「一处改处处改」：这个函数在 `FNS` 名单里、
 *  会被内联进产物运行时，**内联之后读不到模块级常量**，所以档位表在这里根本取不着。
 *  这里只给结构与颜色；长图那一面读同一张表自己算字号。 */
function headingHtml(comp: ReportComponent, theme: ReportTheme): string {
  const h = headingSpecOf(comp)
  const justify = h.align === 'center' ? 'center' : h.align === 'right' ? 'flex-end' : 'flex-start'
  const bar = h.bar
    ? `<i style="display:block;flex:0 0 auto;width:3px;height:1.1em;border-radius:2px;background:${accentOf(theme)}"></i>`
    : ''
  const text = `<span class="hd-t" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(h.text)}</span>`
  const rule = h.rule
    ? `<div style="height:1px;background:${theme.page.cardBorder};margin-top:4px"></div>`
    : ''
  return `<div style="display:flex;flex-direction:column;justify-content:center;width:100%;height:100%">`
    + `<div style="display:flex;align-items:center;gap:8px;justify-content:${justify}">${bar}${text}</div>${rule}</div>`
}

/** 进度：一条轨 + 一根填充（横条），或一圈环（`shape:'ring'`）。
 *
 *  环走**内联 SVG**而不是 canvas：产物是断网可开的一个 .html，PNG 那一面自己有 canvas，
 *  两边各画各的、但读的是同一份 `progressSpecOf`（进度百分比与目标线都在那儿）。
 *  用 SVG 的 `stroke-dasharray` 画弧，比 `<canvas>` 少一层脚本，也比「三段 div 拼圆」可靠。
 *
 *  条长**夹在 0..100%**：读数不夹（`item.text` 是原始值），但一条 128% 的条画不进那一格，
 *  而 `overflow:hidden` 会把它裁成一条满格——那正是「看起来刚好达成」，是错的意思。 */
function progressHtml(comp: ReportComponent, result: CellValues | undefined, noMatch: string, theme: ReportTheme): string {
  const spec = progressSpecOf(comp, result)
  const item = spec.item
  if (!item) return `<div class="muted">${esc(noMatch)}</div>`
  const accent = accentOf(theme)
  const pct = Math.max(0, Math.min(1, item.ratio)) * 100
  // 目标线只在条上画（环上画不动：一环上「目标在 70%」的位置要算角度，而那个位置随半径变）
  const targetPct = spec.target === null ? null : Math.max(0, Math.min(1, spec.target / spec.max)) * 100
  const mark =
    targetPct === null
      ? ''
      : `<i style="position:absolute;top:-2px;bottom:-2px;width:2px;left:${targetPct}%;background:${theme.page.text}"></i>`
  const inner =
    spec.shape === 'ring'
      ? (() => {
          const r = 26
          const c = 2 * Math.PI * r
          return `<svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">`
            + `<circle cx="32" cy="32" r="${r}" fill="none" stroke="${theme.page.cardBorder}" stroke-width="8"></circle>`
            + `<circle cx="32" cy="32" r="${r}" fill="none" stroke="${accent}" stroke-width="8" stroke-linecap="round"`
            + ` stroke-dasharray="${((pct / 100) * c).toFixed(2)} ${c.toFixed(2)}"`
            + ` transform="rotate(-90 32 32)"></circle></svg>`
        })()
      : `<div style="position:relative;width:100%;height:10px;border-radius:5px;background:${theme.page.cardBorder}">`
        + `<i style="position:absolute;left:0;top:0;bottom:0;width:${pct.toFixed(2)}%;border-radius:5px;background:${accent}"></i>${mark}</div>`
  const label = item.label ? `<div class="muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(item.label)}</div>` : ''
  return `<div class="cell-body" style="align-items:${spec.shape === 'ring' ? 'center' : 'stretch'}">`
    + label
    + `<div style="display:flex;align-items:center;gap:10px;width:100%">${inner}`
    + `<span class="pg-v">${esc(item.text)}</span></div></div>`
}

/** 排行：名次 + 标签 + 条 + 读数，一行一条。
 *
 *  条长取的是 `RankRow.ratio`（绝对值归一），**不在这里再归一化一次**：那一份是五个面共用的
 *  尺子，重算一遍就会出现「屏幕上第一条占满、导出里第一条占七成」。
 *  名次那一列**不夹位数**（`1..N` 而已），列宽交给 CSS 的 `tabular-nums` 对齐。 */
function rankHtml(comp: ReportComponent, result: CellValues | undefined, noMatch: string, theme: ReportTheme): string {
  const spec = rankSpecOf(comp, result)
  if (!spec.rows.length) return `<div class="muted">${esc(noMatch)}</div>`
  const accent = accentOf(theme)
  const rows = spec.rows
    .map((r) => {
      const bar = spec.bar
        ? `<i style="position:absolute;left:0;top:0;bottom:0;width:${(r.ratio * 100).toFixed(2)}%;border-radius:3px;background:${rgbaOf(accent, 0.16)}"></i>`
        : ''
      return `<div class="rk-r"><span class="rk-n">${r.rank}</span>`
        + `<span class="rk-l" title="${esc(r.label)}">${esc(r.label)}</span>`
        + `<span class="rk-b"><i class="rk-w" style="position:relative;display:block;height:6px;border-radius:3px;background:${theme.page.rowBorder}">${bar}</i></span>`
        + `<span class="rk-v">${esc(r.text)}</span></div>`
    })
    .join('')
  return `<div class="rk">${rows}</div>`
}

/** 指标组：一条查询的每个度量一小格，按 `cols` 折行。
 *
 *  **一格里摆几个数是数据决定的，不是 CSS 决定的**：`cols` 只决定「一行几个」。
 *  用 `grid-template-columns: repeat(N, 1fr)` 而不是 flex-wrap——后者在末行只有一格时
 *  那一格会撑满整行，与上面那几格宽度对不齐。 */
function metricGroupHtml(comp: ReportComponent, result: CellValues | undefined, noMatch: string, theme: ReportTheme): string {
  const spec = metricGroupSpecOf(comp, result)
  if (!spec.items.length) return `<div class="muted">${esc(noMatch)}</div>`
  const cells = spec.items
    .map((m) => {
      const label = spec.label && m.label ? `<div class="mg-l muted">${esc(m.label)}</div>` : ''
      return `<div style="min-width:0">${label}<div class="mg-v" style="color:${theme.page.text}">${esc(m.text)}</div></div>`
    })
    .join('')
  return `<div class="mg" style="display:grid;grid-template-columns:repeat(${spec.cols},1fr);gap:8px;width:100%;height:100%;align-content:center">${cells}</div>`
}

/** 图表 + 明细表：**上半张图 + 下半张表**，两块共用同一次取数。
 *
 *  两半都是**现成的两支**再拼起来：图那半就是一个 `data-chart` 的容器（产物运行时按它建
 *  实例、打印那面换成 `data:` 位图，与单独的图表卡逐字同一套）；表那半就是 `tableHtml`
 *  拿**截前 n 行**的那份结果（`chartTableResult`）。
 *  这样写而不是新造一个「小表」渲染器：表头、数字格式、对齐、条件格式、冻列本来就有一整套
 *  判据，第二份实现必然与真表漂。
 *
 *  `split` 是**图占几成高**：两半都用 `flex-basis` 的百分比，中间那道缝由父容器的 gap 给
 *  ——写死像素的话，卡片一行高与六行高时图与表的分界会偏得不成样子。 */
function chartTableHtml(
  comp: ReportComponent,
  result: CellValues | undefined,
  empty: string,
  noMatch: string,
  theme: ReportTheme,
  slot: string,
  /** 明细那半是**真表**，所以合计/小计那一行照传（不传的话那一行首格会空着——
   *  `tableRenderRows` 仍会把那一行排出来，因为它是按 `comp.table.totals` 判的）。 */
  totalsLabel?: string,
  subtotalLabel?: string,
): string {
  const spec = chartTableSpecOf(comp)
  const rows = result?.rows ?? []
  // 容器上那个键**必须带落点后缀**（`comp.id + slot`）：`paintCharts` 按 `[data-chart="键"]`
  // 找容器、`options` 表也按同一个键存 option（`paintCard` 那边 `key = comp.id + slot`）。
  // 少了后缀，下钻抽屉里那个落点**什么都不画**（找不到容器），而主画布那份照旧——
  // 症状是「点进去之后图没了」，与 `case 'chart'` 那条是同一个坑。
  const chart = rows.length
    ? `<div class="chart" data-chart="${esc(comp.id + slot)}" style="flex:0 0 ${spec.split}%;min-height:0"></div>`
    : `<div class="muted" style="flex:0 0 ${spec.split}%">${esc(result?.columns?.length ? noMatch : empty)}</div>`
  // 表那半：**同一份结果截前 n 行**，其余一切照旧（`tableHtml` 认得出 `rowCount` 没变，
  // 于是「共 N 行」那句印的是这条查询的真实行数）
  const body = `<div style="flex:1 1 auto;min-height:0;overflow:hidden">${
    tableHtml(comp, chartTableResult(comp, result), empty, noMatch, theme, false, totalsLabel, subtotalLabel)
  }</div>`
  return `<div class="cell-body" style="gap:8px">${chart}${body}</div>`
}

/** **卡片头的读数**（大标题 / 小标题 / 对齐）——用户口径 2026-10-14：

 *  > irt 所有组件都要支持添加大标题小标题，而且还可以统一设置对齐方式
 *
 *  🔴 **各面共用这一份判据**（与 `headingSpecOf` 同款）：设计师那一面画 React、产物那一面
 *  拼 HTML 串、长图那一面拿 canvas 手绘，三边读的必须是同一个函数——各写一份的症状是
 *  「屏幕上居中、导出去靠左」。
 *
 *  - 两项都空 ⇒ `null`（**整棵 `head` 不写就是今天的样子**，老定义一字不改）；
 *  - `align` 不写 ⇒ 用传进来的 `fallbackAlign`（第 2 期接「报表级默认」；今天一律 `left`）。
 *  ⚠️ **不拿 `kpiStyle.title` 兜底**：那是指标卡**值本身**的标签（`kpiLabelOf` 印在卡里），
 *  与「卡片头」是两件事——硬兜会把同一句话印两遍（收口见 `docs/REPORT-HEAD-PLAN.md` 第 3 期）。 */
export function headSpecOf(
  comp: ReportComponent,
  fallbackAlign: ReportAlign = 'left',
): { title: string; subtitle: string; align: ReportAlign } | null {
  const title = (comp.head?.title ?? '').trim()
  const subtitle = (comp.head?.subtitle ?? '').trim()
  if (!title && !subtitle) return null
  return { title, subtitle, align: comp.head?.align ?? fallbackAlign }
}

/** 卡片头那一段 HTML（产物那一面用它；设计器那一面照这份排版画 JSX，长图那一面拿 canvas 手绘）。
 *
 *  两行都**一行到底**（超了省略号）——卡片的头不该把内容挤没；头**占卡片内部的高**，
 *  正文跟着下移（宁可内容挤，也不缩字号：同一份报表里标题大小必须一致）。
 *
 *  ⚠️ **颜色走主题那两条 CSS 变量**（`--page-text` / `--page-muted`），不烘死成 `theme.page.text`：
 *  读者换主题时产物只换 CSS 那一层 + 重画**有数据的那几格**，而文本块、图片、图这三型
 *  **不在重画名单里**（见 `report-export` 的 `paintInto` 调用处）——写死颜色的话，
 *  换到深色主题上这三型的标题会留着一身旧色（深底深字）。文本块的正文本来就是这么走的
 *  （`textInnerHtml` 里一个颜色都不写），头与它同一条路。 */
export function headHtml(comp: ReportComponent, fallbackAlign: ReportAlign = 'left'): string {
  const head = headSpecOf(comp, fallbackAlign)
  if (!head) return ''
  const line = (text: string, style: string) =>
    text
      ? `<div style="${style};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(text)}</div>`
      : ''
  const title = line(head.title, `font-size:14px;font-weight:600;line-height:${HEAD_TITLE_H}px;color:var(--accent)`)
  const subtitle = line(head.subtitle, `font-size:12px;line-height:${HEAD_SUB_H}px;color:var(--page-muted);margin-top:${HEAD_SUB_GAP}px`)
  // ⚠️ **宽度显式 100%**（用户口径 2026-10-14：「组件中的整体样式要撑满」）：正文那一层在几个型里
  //    是 flex（kpi 的 `display:flex` 那一支就是），不写这一句这块头被缩成内容宽 ⇒ `text-align`
  //    相对的是一个比卡片窄得多的盒子（居中看着没居中）。`box-sizing` 一起给上，免得再被内边距咬。
  return `<div style="width:100%;box-sizing:border-box;text-align:${head.align};margin-bottom:${HEAD_GAP}px">${title}${subtitle}</div>`
}

/** 卡片头**在卡片内部占掉的高**（px）—— 凡是**自己算高**的正文都得从自己的高里扣掉这一截
 *  （图的容器 / 打印页那张位图 / 长图上那半张表），否则头把正文整块顶出卡片，
 *  被 `.cell{overflow:hidden}` 从底下裁掉一截。
 *
 *  ⚠️ 与 `headHtml` 用的是**同一组常量**（上面那四个）：各写一份就会出现「头 36、正文按 28 扣」，
 *  差的那 8 像素正好是图底下那行刻度。整棵 `head` 不写 ⇒ `0`（那一格一个字节都不变）。 */
export function headPxOf(comp: ReportComponent): number {
  const head = headSpecOf(comp)
  if (!head) return 0
  return (head.title ? HEAD_TITLE_H : 0) + (head.subtitle ? HEAD_SUB_H + HEAD_SUB_GAP : 0) + HEAD_GAP
}

/** **卡片头 + 正文**两只盒子（有头才有这一层）。四个面都从这儿进。
 *
 *  🔴 **为什么正文要套一层 `.cbody`**：正文里那些 `height:100%`（`.cell-body`、kpi 那一支、
 *  图表卡那半张表…）量的是**父盒**的高 —— 头直接摆在他们上面时，那个 100% 仍然是**整格**的高
 *  ⇒ 正文整块被头顶出卡片，底下被 `.cell{overflow:hidden}` 裁掉一截（表格少最后一行、
 *  图少一行刻度）。套上这只 `flex:1 1 auto;min-height:0` 的盒子之后，100% 量的就是
 *  「头下面那一块」，头占高这件事才真的成立。**与设计器那一面同款**（`ReportDesigner` 给
 *  `Cell` 的就是这么一只盒子）——两面各写一份的症状是「画布上刚好、导出去底下少一行」。
 *
 *  ⚠️ 外层那格自己要多一句 `display:flex;flex-direction:column`（`headCellDecl`）——
 *  没有它，这只盒子就是个普通 div，`flex:1` 无从谈起。 */
export function headWrapHtml(comp: ReportComponent, body: string): string {
  const head = headHtml(comp)
  if (!head) return body
  return head + `<div class="cbody" style="flex:1 1 auto;min-height:0">${body}</div>`
}

/** 有头的那一格要多这一句 CSS（`display:flex;flex-direction:column`，见 `headWrapHtml`）。
 *  没有头 ⇒ **空串**（存量产物的字节一个都不变，那几条基线判据钉着）。 */
export function headCellDecl(comp: ReportComponent): string {
  return headSpecOf(comp) ? ';display:flex;flex-direction:column' : ''
}

/** **把报表级默认对齐落到这一件上**（返回一件**派生的副本**，定义一个字节不动）。
 *
 *  「统一设置对齐方式」（用户口径 2026-10-14）就是这两条拼起来的：**整份一档**
 *  （`report.headAlign`）＋ **单卡覆盖**（`head.align`）—— 卡片自己写了就听它的。
 *  ⚠️ 走「派生副本」而不是「渲染时现读文档」：三个渲染面各拿得到的东西不一样
 *  （产物 runtime 手里只有这一件与几个常量），把它做成**纯函数**，三面就都只是多调一次。
 *  ⚠️ **它必须在渲染前跑**（生成期那份与 runtime 重画那份都要）——漏了重画那一份的症状是
 *  「拨一下筛选，卡片标题的对齐跳回左边」。 */
export function headWithDefault(comp: ReportComponent, fallbackAlign: ReportAlign): ReportComponent {
  const head = headSpecOf(comp, fallbackAlign)
  if (!head || comp.head?.align === head.align) return comp
  return { ...comp, head: { ...comp.head, align: head.align } }
}

/** **数值列的报表级默认落到这一件上**（用户口径 2026-10-16：「画布上的元件都只显示数据，
 *  没有单位的，这个如何解决？」→ 选定「报表级默认」那一档）：与 {@link headWithDefault}
 *  **同一处、同一条纪律** —— 返回**派生副本，定义不动**；没配、或者这一件自己写全了 ⇒
 *  原样返回**同一个对象**（于是没配这一档的文档，产物字节与从前逐字相同）。
 *
 *  合并规则（第 ③ 期起**两类分开算**，2026-10-17）：
 *  · **模板**（`template`，今天唯一的工作口径）是**一条完整的显示口径** ⇒ 卡片写了就整条以它为准，
 *    不做任何按位继承（把 `#,##0` 与报表级的 `0.00%` 拼起来没有意义）；卡片没写才继承报表级那一条；
 *  · **老三位**（`decimals`/`unit`/`percent`，已退休，只有手改的旧定义还在）照旧**逐位覆盖**：
 *    单卡那一条写了哪一位就压哪一位，其余从报表级那一条补。`unit` 与 `percent` 互斥 ——
 *    单卡写了其中一位，另一位的继承值就丢掉（否则会拼出 `123元%`）；自己写了老键的那一条
 *    **不继承模板**（`numberText` 模板优先，两个都带上等于卡片写的那一位被静默丢掉）；
 *  · 单卡一条都没提到的报表级规则**照原样带上**（那一列没配过的件靠它兜）。
 *
 *  ⚠️ **它必须自足**（只用 `Array.isArray` / 展开 / 循环）：这个函数会被内联进产物
 *  （`cellRuntimeSource` 的 FNS 名单），在那里 `numberFormatList`、`numberFormatOf` 都是未定义的名字。
 *  ⚠️ 依赖 `numberFormatOf` 那条**两级查找**（`col` 对不上就退到没写 `col` 的那条）——
 *  否则「整份一个单位」这种没有 `col` 的默认落不到任何一列上。 */
export function formatsWithDefault(comp: ReportComponent, reportFmts?: readonly NumberFormat[]): ReportComponent {
  const base = Array.isArray(reportFmts) ? reportFmts.filter((f) => !!f && typeof f === 'object') : []
  if (!base.length) return comp
  const card = (Array.isArray(comp.numberFormats) ? comp.numberFormats : []).filter((f) => !!f && typeof f === 'object') as NumberFormat[]
  const pick = (col?: string): NumberFormat | undefined =>
    base.find((f) => f.col === col) ?? base.find((f) => f.col === undefined)
  const out: NumberFormat[] = []
  for (const r of card) {
    // 🔴 **卡片写了模板 ⇒ 整条以它为准**（第 ③ 期补的那一格，2026-10-17）：模板是**一条完整的
    //    显示口径**（前后缀、小数位、千分位都写在里面），没有「逐位继承」这回事 —— 把卡片的
    //    `#,##0` 与报表级的 `0.00%` 按位拼起来只会拼出没人想要的东西。
    //    ⚠️ **漏了这一句的症状非常响**：`template` 那时不在这张逐位表里，于是卡片的模板被整条
    //    **丢掉**、只剩一个空壳 `{col}`（用户 2026-10-17 报的「图表不生效」就是它 ——
    //    tooltip 的 formatter 是靠卡片那一条模板发的，丢了就整条不画；表格那边则表现为
    //    全篇缺省（`0.00%`）盖住了卡片自己写的 `#,##0 元`）。
    if (typeof r.template === 'string' && r.template.trim() !== '') {
      out.push(r)
      continue
    }
    const b = pick(r.col) ?? {}
    // 互斥那两条先算：单卡写了 `unit` ⇒ 不继承 `percent`（反之亦然）
    const unit = r.unit !== undefined ? r.unit : r.percent === true ? undefined : b.unit
    const percent = r.percent !== undefined ? r.percent : r.unit !== undefined ? undefined : b.percent
    const decimals = r.decimals !== undefined ? r.decimals : b.decimals
    // 老三位（第 ③ 期已从协议里退休，只有手改的旧定义还在）逐位覆盖，与从前一样；**但自己写了
    // 老键的那一条不继承模板**：`numberText` 是模板优先，两个都带上等于卡片写的那一位被静默丢掉。
    const hasLegacy = r.decimals !== undefined || r.unit !== undefined || r.percent !== undefined
    const tpl = hasLegacy ? undefined : b.template
    out.push({
      ...(r.col !== undefined ? { col: r.col } : {}),
      ...(decimals !== undefined ? { decimals } : {}),
      ...(unit !== undefined ? { unit } : {}),
      ...(percent !== undefined ? { percent } : {}),
      ...(typeof tpl === 'string' ? { template: tpl } : {}),
    })
  }
  for (const f of base) if (!out.some((x) => x.col === f.col)) out.push(f)
  return { ...comp, numberFormats: out } as ReportComponent
}

/** **整份文档都套上报表级默认**（`report.numberFormats`）：长图那一面自己按 `doc` 遍历
 *  （`imageSizesOf` / `renderReportImage` / 里面那几个按页画的循环），所以在**入口套一次**
 *  ——与画布那一面（`CardVisual` 进 `Cell` 之前套）同一条口径：**定义不动**，只派发副本。
 *  没配 ⇒ 原样返回**同一个对象**（连 `pages` 数组都不重建）。 */
export function formatsWithDefaultAll(doc: { report?: { numberFormats?: readonly NumberFormat[] }; pages?: readonly { components?: readonly ReportComponent[] }[] }): typeof doc {
  const fmts = doc.report?.numberFormats
  if (!Array.isArray(fmts) || !fmts.length) return doc
  let changed = false
  const pages = (doc.pages ?? []).map((p) => {
    const comps = (p.components ?? []).map((c) => formatsWithDefault(c, fmts))
    if (comps.every((c, i) => c === (p.components ?? [])[i])) return p
    changed = true
    return { ...p, components: comps }
  })
  return changed ? { ...doc, pages } : doc
}

/** **卡片正文 + 卡片头**（头在上、正文在下，见 `headWrapHtml`）——**走这条路的是「正文是一段
 *  HTML 串」的那些型**：kpi / table / compare 与 2026-10-13 那七种。
 *
 *  ⚠️ **头是通用键**（每一型都认），所以它摆在这一层，而不是塞进下面那十五个分支 ——
 *  逐支各插一句必然漏，而漏掉的那一型在产物里就是「设计器上有标题、导出去没了」
 *  （🔴 **2026-10-14 真漏了**：`chart` / `text` / `image` 三型的正文根本不进这里 ——
 *  一个由调用方给容器、一个走插值、一个走 `<img>`，于是它们的头**谁也没拼**。
 *  用户报的「添加了标题，预览不显示」就是它。这三型的头现在由 `componentHtml` 那三支自己
 *  调 `headWrapHtml` 补上，见那边。**这四处的头必须是同一个函数的产物**。）
 *  ⚠️ 它**不改正文的判据**：下面那一段（`cellInnerHtml`）就是原来那个 `cellBodyHtml` 改名过来的，
 *  正文一个字节没动；头与那只 `.cbody` 只在最前面拼。 */
export function cellBodyHtml(
  comp: ReportComponent,
  result: CellValues | undefined,
  empty: string,
  noMatch: string,
  theme: ReportTheme,
  interactive: boolean,
  totalsLabel?: string,
  subtotalLabel?: string,
  compareLabels?: CompareLabels,
  searchLabel?: string,
  searchNoneLabel?: string,
  pick?: CellPickLike,
  rowsTotalLabel?: string,
  pageSizeLabel?: string,
  slot: string = '',
): string {
  const body = cellInnerHtml(comp, result, empty, noMatch, theme, interactive, totalsLabel, subtotalLabel,
    compareLabels, searchLabel, searchNoneLabel, pick, rowsTotalLabel, pageSizeLabel, slot)
  return headWrapHtml(comp, body)
}

/** 数据组件的**卡片正文**（kpi / table / compare，以及 2026-10-13 那七种新的里的五种）。
 *  图表那支不在这里：它的容器由调用方给（快照给空 div 让 echarts 现场画、打印页给 `data:`
 *  位图），所以只回一个空串。
 *
 *  `empty` 是「连列都没有」（这张卡片没数据源 / 查不出来），`noMatch` 是「有列、筛完一行不剩」。
 *  两句必须分开：合成一句的话，跨源筛选下读者读到的「暂无数据」会让他去查数据源，
 *  而真正的原因是他刚拨的那个筛选器。
 *
 *  `totalsLabel` / `subtotalLabel` 是合计行与小计行的文案（i18n），**追加在末位**：字符串换字符串
 *  的误操作不会编译失败，插在中间就会有人把「无匹配数据」那句传到这一格上。小计那句是**模板**
 *  （`{name}` 换成组值）。
 *
 *  `compareLabels` 是同一路数的第五个（对比卡那四个表头 **+ 指标卡那句达成率**），理由一样
 *  追加在末位——五个词里传错一个，屏幕上是「对照」而产物里是「基期」，同一份报表两个说法。
 *  指标卡读它只有达成率那一行（`rate` 那个词），所以没开达成率的定义传不传都一样。
 *  `searchLabel` 是第六个（表内搜索框的占位文案），同一个理由。
 *
 *  `pick`（D1.4）是**第七个、也是末位**：读者此刻标着的那一格。三族各按同一条规矩标
 *  （`isPicked` 那段），**一个命中项都没有时输出与不传它逐字节相同**——所以 PNG / PDF / PPTX
 *  那几面不传，产物也不会多出半个字节。
 *
 *  `pageSizeLabel` 是第九个（分页条那句「每页几行」，2026-09-26 同日）：与上一条同一族。
 *
 *  `rowsTotalLabel` 是第八个（分页条那句条数，2026-09-26）：只有 `interactive` 的表会渲染出
 *  分页条，所以静态那几面不传它，输出照旧逐字节相同。
 *
 *  **版式件（divider / heading / spacer）也走这一支**：它们不取数，但「这一格的正文是什么」
 *  是同一件事，各面再分派一次等于把「谁是版式件」这句判据抄在四个地方。
 *  真正**不进来**的只有 `chart`（容器由调用方给，见上）与 `text` / `image` / `filter` / `panel`
 *  （它们的正文根本不是一段 HTML 串：一个走插值、一个走 `<img>`、一个是活的 antd 控件、
 *  一个整格不出）——⚠️ 但**卡片头**对那几型照样有效：它们的头由 `componentHtml` /
 *  长图那一面自己调 `headWrapHtml` 补，见那两处。 */
function cellInnerHtml(
  comp: ReportComponent,
  result: CellValues | undefined,
  empty: string,
  noMatch: string,
  theme: ReportTheme,
  interactive: boolean,
  totalsLabel?: string,
  subtotalLabel?: string,
  compareLabels?: CompareLabels,
  searchLabel?: string,
  searchNoneLabel?: string,
  pick?: CellPickLike,
  /** 分页条上那句条数的模板（`ReportFilterLabels.rowsTotal`）。只有表格卡读它——对比卡没有分页
   *  （2026-09-26 用户问过「对比表要不要也加」，答：不加，见三态方案 §12 第 127 条）。 */
  rowsTotalLabel?: string,
  /** 分页条上「每页几行」那句的模板（同上一格，只有表格卡读它）。 */
  pageSizeLabel?: string,
  /** **落点后缀**（2026-10-13，第十五个、也是末位）：`''` = 主画布、`BOX_SLOT` = 下钻抽屉里
   *  那一块（§6.1 的「两个落点」）。**只有 `chart_table` 读它**——它正文里有一个图表容器，
   *  而容器的键必须与 `options`/`charts` 那两张表同一个（`comp.id + slot`），见 `chartTableHtml`。
   *  别的类型不按 id 造 DOM 把手，给了也一个字节都不多写。
   *
   *  **为什么不像 `chart` 那样让调用方把容器递进来**：图表卡片的正文就是那一个空 div，
   *  递给调用方很自然；而 `chart_table` 的正文是「图 + 表」一整套，拆一半出去，两个落点
   *  就各有半份实现。 */
  slot: string = '',
): string {
  if (comp.type === 'kpi') return kpiHtml(comp, result, noMatch, theme, pick, compareLabels)
  if (comp.type === 'table') {
    return tableHtml(comp, result, empty, noMatch, theme, interactive, totalsLabel, subtotalLabel, searchLabel, searchNoneLabel, pick, rowsTotalLabel, pageSizeLabel)
  }
  if (comp.type === 'compare') return compareHtml(comp, result, empty, noMatch, theme, compareLabels, pick, totalsLabel)
  // 版式件三个（2026-10-13）：不取数，`result` 一概不看。
  if (comp.type === 'divider') return dividerHtml(comp, theme)
  if (comp.type === 'heading') return headingHtml(comp, theme)
  // 空白占位**没有正文**——它的全部本事就是把这几个格子占住（见登记表那条）。
  // 这里返回空串是**明确的**，不是漏掉：空白格子里画任何东西都成了别的组件。
  if (comp.type === 'spacer') return ''
  if (comp.type === 'progress') return progressHtml(comp, result, noMatch, theme)
  if (comp.type === 'rank') return rankHtml(comp, result, noMatch, theme)
  if (comp.type === 'metric_group') return metricGroupHtml(comp, result, noMatch, theme)
  if (comp.type === 'chart_table') {
    return chartTableHtml(comp, result, empty, noMatch, theme, slot, totalsLabel, subtotalLabel)
  }
  return ''
}

/** 模块级常量在内联源码里叫什么名字；**被打包器折成字面量的返回 `undefined`**（那时不必声明）。
 *
 *  `TONES` 这类 const 一旦与别的模块撞名就会被打包器改名（`TONES$1`），而内联出去的函数体里
 *  引用的正是改名后的那个——把字面量当名字写死就对不上了。真名只有一处问得到：
 *  `Function.prototype.toString()` 给的是**打包后**的文本，探针函数体里那个标识符就是它。
 *  （函数本身不吃这个亏：名字来自 `Function.prototype.name`，与引用同生同灭。）
 *
 *  小字面量（`8`、`50`）会被原地折进使用处，探针体里就只剩个数字。折的是**整个绑定**，
 *  用到它的那些函数里也一样折了，所以那一份不必再声明——声明反而会凭空多出一个没人引用的 var。 */
function constName(probe: () => unknown): string | undefined {
  return /return\s+([A-Za-z_$][\w$]*)/.exec(probe.toString())?.[1]
}

function probeTONES() {
  return TONES
}
function probeKINDS() {
  return KINDS
}
function probeMaxFormatRules() {
  return MAX_FORMAT_RULES
}
function probeMaxNumberFormats() {
  return MAX_NUMBER_FORMATS
}
function probeMaxDecimals() {
  return MAX_DECIMALS
}
/** 轴名与轴端刻度之间那道缝（`report-chart.AXIS_NAME_GAP`）：`chartOption` 被内联时要用它。 */
function probeAxisNameGap() {
  return AXIS_NAME_GAP
}
function probeTablePageSize() {
  return TABLE_PAGE_SIZE
}
function probeMinPageSize() {
  return MIN_PAGE_SIZE
}
function probeMaxPageSize() {
  return MAX_PAGE_SIZE
}
/** C2 那五个图标的路径与闭集名单：`iconSvg` 与 `columnStyles` 都按名字引用它们，
 *  所以两个都要一起内联（前者画形状、后者挡掉认不出的名字）。 */
function probeICON_PATHS() {
  return ICON_PATHS
}
function probeICON_NAMES() {
  return ICON_NAMES
}
/** 图标盒的坐标系边长与它落在格子里的显示宽、空隙（数据条那几个数由各自的使用处折进源码，
 *  这几个也多半会被折掉；探针取不到名字就不声明，见 `constName`）。 */
function probeICON_BOX() {
  return ICON_BOX
}
function probeICON_W() {
  return ICON_W
}
function probeICON_GAP() {
  return ICON_GAP
}
function probeBAR_ALPHA() {
  return BAR_ALPHA
}
function probeSPARK() {
  return SPARK
}
/** 卡片头那四笔账（行盒两道 + 缝两道）：`headHtml` 拼串时读它们，而 `headHtml` 是要内联进产物的
 *  ——不声明的话产物里那句 `line-height:${HEAD_TITLE_H}px` 就是未定义引用（运行时才炸）。 */
function probeHEAD_TITLE_H() {
  return HEAD_TITLE_H
}
function probeHEAD_SUB_H() {
  return HEAD_SUB_H
}
function probeHEAD_SUB_GAP() {
  return HEAD_SUB_GAP
}
function probeHEAD_GAP() {
  return HEAD_GAP
}
function probeReportThemes() {
  return REPORT_THEMES
}
/** `chartOption` 的第 4 个入参缺省值是它（函数源码里带着这个名字，所以必须一起内联）。 */
function probeDefaultLang() {
  return DEFAULT_LANG
}
/** `compareModel` 的第 3 个入参缺省值是它（同理：函数源码里带着这个名字）。
 *  产物那条路**一定**显式传真文案进来，这一份只是源码里有、必须一起内联的那一份。 */
function probeCompareLabels() {
  return COMPARE_LABELS
}
/** `chartOption` 判形状要读的那张配对表（组合型 → 基型）。**它与 `chartOption` 一起被内联**：
 *  漏了它的症状是产物里 `ReferenceError: MIXED_BASE is not defined`，而且**首屏看不出来**——
 *  正文是生成期画好的，一拨筛选/换主题那次重画才炸（同 `report-export.inlineFn` 那条注释）。 */
function probeMixedBase() {
  return MIXED_BASE
}
/** 对比卡版面的那三张表（§22.10 S1–S3 + S5）。`compareStyleOf` / `compareBoxOf` 与 `compareHtml`
 *  都读它们，而这三个函数都在内联名单里 ⇒ 三张表必须一起声明。漏了它们的症状与 `MIXED_BASE`
 *  那条一样：**首屏看不出来**（正文是生成期画好的），读者一拨筛选、那次重画才整片空白。 */
function probeCompareTiers() {
  return COMPARE_TIERS
}
function probeCompareDensity() {
  return COMPARE_DENSITY
}
function probeCompareTitle() {
  return COMPARE_TITLE
}
/** 对比卡的四个值列键（§22.10 G4）：`compareRulesOf` 读它来认「这条规则是不是给这张卡的」。
 *  它在内联名单里，**漏了它的症状与上面那三张表同一条**——生成期那份静态颜色还在，
 *  一拨筛选、那次重画就整片空白。 */
function probeCompareValueKeys() {
  return COMPARE_VALUE_KEYS
}

/** 要一并内联的模块级常量：探针（取名字）+ 值（取内容），值只在上面那几处写一遍。 */
/** 量过的列**排不下时要按比例缩**（`fitWidths`，2026-09-25 修的那个存量缺陷），而它要算
 *  「这一格卡片能用多宽」——`cellWidth(layout.w) − CARD_CHROME_PX`。列宽那条式子全仓只有
 *  `report-chart.columnWidthAt` 一处，它又要 `GRID_COLS` / `GAP_PX`，内容宽还走 `IMAGE_CONTENT_W`：
 *  四个常量 + 两个函数一起进名单，少一个的症状是**产物里拨一下筛选、
 *  表格整片不画**（生成期那份静态正文还在，只有重画才现场调）。
 *
 *  **第 1 期起这三个探针的「值」按 `g` 给**（见 `constsOf`）：名字仍是那几个模块常量的名字
 *  （压缩后是短名，句法上外面写不出来），但烘进产物的数换成了**这一族**的。报表推出来与从前
 *  逐字节相同；文档/演示才烘出另一套。 */
function probeGridCols() {
  return GRID_COLS
}
function probeGapPx() {
  return GAP_PX
}
function probeImageContentW() {
  return IMAGE_CONTENT_W
}
/** 页几何（第 1 期）。`cellWidth` / `columnWidthAt` 的缺省参数从裸常量改成了
 *  **`REPORT_G` 的属性读**（`e.gapPx` 这种），于是产物里留下的是那个对象的**压缩短名**：
 *  打包器**不会**把属性读折成字面量（裸常量会，所以上面那几个 probe 一直够用），
 *  漏登记的当场就是 `ReferenceError: Z is not defined`——现象是**产物里拨一下筛选、
 *  整张表不画**（生成期那份静态表还在，只有重画才现场调）。
 *  这一条是 `report-cell.spec.ts` 的 BUNDLED 对账抓出来的，别删那条对账。 */
function probeReportG() {
  return REPORT_G
}
function probeCardChromePx() {
  return CARD_CHROME_PX
}
function probeMinColHold() {
  return MIN_COL_HOLD
}

/** 要一并内联的模块级常量：探针（取名字）+ 值（取内容），值只在上面那几处写一遍。
 *
 *  **第 1 期起它是 `g` 的函数**：单子本身不变，变的是几何那四项的**值**——列数 / 缝 / 内容宽 /
 *  整个几何对象都按**这一族**给。于是产物 runtime 是「按族烘出来的」：报表那一族烘出来与从前
 *  逐字节相同（`REPORT_G` 就是那几个模块常量里的数），文档/演示才烘出另一套。
 *
 *  为什么不干脆把那四个换成 `g.cols` 字面量、把常量探针删掉：块里那些函数读的是**压缩后的
 *  短名**，而短名是从探针体里抠出来的（`constName`）——探针在，名字才在。值换成族几何之后，
 *  「名字对应哪个数」这件事只在这张单子上写一次。 */
function constsOf(g: PageGeometry): { probe: () => unknown; value: unknown }[] {
  return [
  { probe: probeTONES, value: TONES },
  { probe: probeKINDS, value: KINDS },
  { probe: probeMaxFormatRules, value: MAX_FORMAT_RULES },
  { probe: probeMaxNumberFormats, value: MAX_NUMBER_FORMATS },
  { probe: probeMaxDecimals, value: MAX_DECIMALS },
  { probe: probeAxisNameGap, value: AXIS_NAME_GAP },
  { probe: probeTablePageSize, value: TABLE_PAGE_SIZE },
  // 每页条数的上下限（`pageSizeOf` 夹取时要它们）
  { probe: probeMinPageSize, value: MIN_PAGE_SIZE },
  { probe: probeMaxPageSize, value: MAX_PAGE_SIZE },
  { probe: probeICON_PATHS, value: ICON_PATHS },
  { probe: probeICON_NAMES, value: ICON_NAMES },
  { probe: probeICON_BOX, value: ICON_BOX },
  { probe: probeICON_W, value: ICON_W },
  { probe: probeICON_GAP, value: ICON_GAP },
  { probe: probeBAR_ALPHA, value: BAR_ALPHA },
  { probe: probeSPARK, value: SPARK },
  // 卡片头那四笔账（`headHtml` 要内联进产物，见那几个 probe 的注释）
  { probe: probeHEAD_TITLE_H, value: HEAD_TITLE_H },
  { probe: probeHEAD_SUB_H, value: HEAD_SUB_H },
  { probe: probeHEAD_SUB_GAP, value: HEAD_SUB_GAP },
  { probe: probeHEAD_GAP, value: HEAD_GAP },
  { probe: probeReportThemes, value: REPORT_THEMES },
  { probe: probeDefaultLang, value: DEFAULT_LANG },
  { probe: probeCompareLabels, value: COMPARE_LABELS },
  { probe: probeMixedBase, value: MIXED_BASE },
  { probe: probeCompareTiers, value: COMPARE_TIERS },
  { probe: probeCompareDensity, value: COMPARE_DENSITY },
  { probe: probeCompareTitle, value: COMPARE_TITLE },
  { probe: probeCompareValueKeys, value: COMPARE_VALUE_KEYS },
  // 列宽那条式子与它要的三项（见上面那几个 probe 的注释）：量过的列排不下时要按比例缩，
  // 而「这一格卡片能用多宽」就是 `cellWidth(w) − CARD_CHROME_PX`。
  { probe: probeGridCols, value: g.cols },
  { probe: probeGapPx, value: g.gapPx },
  { probe: probeImageContentW, value: g.contentW },
  // 列宽那条式子读的是几何对象（不是裸常量），所以对象自己也得进名单——见 `probeReportG` 的注释
  { probe: probeReportG, value: g },
  { probe: probeCardChromePx, value: CARD_CHROME_PX },
  { probe: probeMinColHold, value: MIN_COL_HOLD },
  ]
}

/** 要内联的函数，**顺序无关**（函数声明会提升；常量在上面先落）。
 *
 *  `chartOption` 下面那二十来个是它的家族函数：快照运行时里 `chartOption` 是个**光杆函数**，
 *  它调谁就得把谁也内联进来。漏一个的表现是「图先画出来了，一动筛选/换主题就整片空白」
 *  ——第一次渲染与后续重画走的不是同一条路（首屏是服务端塞好的 option，重画才现场调它）。
 *  排查时按 `ReferenceError` 去控制台找缺失的名字，别怀疑数据。
 *
 *  **名单里有几处的读者不止本块**：`applyFrozenOffsets` 与 `visibleTableValues` 都挂在下面
 *  那个 `__spCell` 对象上，但**产物 runtime 走的不是它们**——`visibleTableValues` 由
 *  `cellBodyHtml` 在块内自己调，冻结偏移则由 runtime **另内联了一份**（`inlineFn`，见
 *  `report-export`）。别看着 `__spCell` 上有就把 runtime 那份内联删掉：`__spCell` 只存在于
 *  **带筛选**的产物里，没有筛选栏的产物照样要能冻列。
 *
 *  `pivotValues` 是**反过来**的那一类：挂了但块内 `tableHtml` 也调它（同一个位置）。
 *  runtime 那边 `stampRows` 要按同一份折叠算行模型，只能从 `__spCell` 上取（打包后是短名）。 */
const FNS = [
  esc,
  // 零点的时间抹掉（2026-09-26）：`numberText` 的非数字那一支走它，各渲染面拼标签（图表类目、
  // KPI 标题、筛选下拉、面包屑）也调它。**它在名单里，图表那几族才调得到**（`CHART_FNS` 是
  // 同一个块里的名字，不必再登记一次——重复 `var` 同一个名字是合法的，但名单会变成两处，
  // 迟早漂）。少一个的症状与下面 `dateText` 那条一样：静态正文还在，拨一下筛选才现场掉字。
  plainText,
  numberText,
  templateText,
  // 老键 ⇒ 模板那一折（第 ③ 期第 1 步）：`numberText` 调它 ⇒ **它必须跟着进来**。漏了它的症状
  // 就是「内联一致」那套 spec 报的 `vr is not defined`（构建期变过名的那个名字），而**产物里
  // 数字会整片掉字**——凡是走 `numberText` 的地方（每一格、每个 tooltip）都抛 ReferenceError。
  withLegacyTemplate,
  // 轴名那个单位（`numberFormats[].unit` 从协议里删掉之后，只能从模板末尾认回来）：
  // `report-chart` 那一族（`chartOption` → `CHART_FNS`）调它 ⇒ 同一个理由。
  unitOfFormat,
  // hover 那一格的样式（2026-10-17）：`chartOption` 与 `withTipTheme` 都调它 ⇒ 同上。
  tipStyleOf,
  withTipTheme,
  // 柱子的渐变填充（2026-10-17）：`chartOption` 的系列那一支调它。
  barFill,
  fade,
  numberFormatOf,
  numberFormatList,
  // 日期显示格式（A5）：与数字那一套成对，`cellTextOf` 是「这一格印成什么文本」的唯一分派处
  // （`cellText` 只是它的单格形式）。**名单里少一个的症状是静默的**：那一格留着生成期画好的
  // 静态正文，看着像数据没刷新——`report-cell.spec.ts` 的 BUNDLED 对账会当场炸出来。
  dateText,
  dateFormatOf,
  dateFormatList,
  cellTextOf,
  cellText,
  pagerHtml,
  // 每页几行那个夹取（缺省 + 上下限）：`tableHtml` 调它，所以它得跟进来
  pageSizeOf,
  // 高亮（D1.4）：三族各自调这两个。`pickFadeOf` 在 `CHART_FNS` 里（图与数据卡两族共用
  // 那一处夹取，见 `report-chart` 那段注释）。**只有传了 pick 才走得到它们**，所以
  // `report-cell.spec.ts` 的内联对账必须**带一条有 `pick` 的**——不然名单漏了它们那一组照样全绿。
  isPicked,
  pickFadeVar,
  kpiHtml,
  // 指标卡的设置与标题（§22.9）：`kpiHtml` 直接调它们——「六项缺省各落在哪」与「标签印什么」
  // 各只有一处，五个面共用。漏掉 `kpiSpecOf` 的症状是**拨一下筛选、这张卡整片不画**。
  kpiSpecOf,
  kpiLabelOf,
  // 迷你趋势那条线的几何（T9 + §22.9 G5 的面积与末点）：`kpiHtml` 直接调它们，四个都得跟着
  // 进产物。**面积与折线共用同一份归一化点**，所以 `sparkPoints` 的读者不止一个。
  sparkPoints,
  sparkPathD,
  sparkAreaD,
  sparkDot,
  totalsRow,
  tableRenderRows,
  visibleTableValues,
  // 透视（A2）：`tableHtml` 在块内自己调它（与 `visibleTableValues` 同一个位置），`cellKey`
  // 是它与 `tableRenderRows` 共用的那把组键尺子——三个都得在名单里，少一个的症状是
  // 「拨一下筛选，表头整片消失」（生成期那份静态表头还在，重画时才现场调）
  cellKey,
  pivotValues,
  applyFrozenOffsets,
  // 量过的列排不下时按比例缩（`fitWidths`）——它调列宽那条式子（`cellWidth` → `columnWidthAt`），
  // 三个都得在名单里：这一支**只在重画时**跑到（生成期那份静态表格已经在 HTML 里了），
  // 漏一个的症状是「拨一下筛选，整张表不画」
  fitWidths,
  columnWidthAt,
  cellWidth,
  tableHtml,
  // 对比卡（`compareModel` 与它引用的 `compareOf`/`diffText`/`pctText`/`dirMark` 名单在
  // `report-compare.ts` 里挨着那几个函数写着——这几处是一件事，分开写必然漂）
  ...COMPARE_FNS,
  barHtml,
  compareHtml,
  // 2026-10-13 那七种的正文（第一百三十一轮）。**七个都在名单里**，包括版式件那三个
  // ——它们其实不会被重画（不取数、没有 cube 视图，`redraw` 那条路走不到），但`cellBodyHtml`
  // 是**一个**分派口，把「谁的名字在名单里」与「谁会真的被重画」绑成两件事只会让人下一次
  // 加类型时漏登记，而漏掉的症状是**拨一下筛选那一格整片不画**（生成期那份静态正文还在）。
  dividerHtml,
  headingHtml,
  progressHtml,
  rankHtml,
  metricGroupHtml,
  chartTableHtml,
  // 上面那七个调的判据（`report-extra.ts` 那一族）：与 `CHART_FNS`/`COMPARE_FNS` 同一条规矩
  // ——名单紧挨着那些函数写，不在这儿再抄一遍
  ...EXTRA_FNS,
  accentOf,
  // 卡片头（2026-10-14）：`cellBodyHtml` 在最前面拼它 ⇒ 这几个名字都得跟进来
  // （`cellInnerHtml` 是它调的那个「各型正文」，也是新名字，漏一个产物里就是未定义引用；
  //  `headWrapHtml` 同理——它是 `cellBodyHtml` 与 `componentHtml` 共用那一只头+正文盒）。
  headSpecOf,
  headHtml,
  headWrapHtml,
  headWithDefault,
  // 数值列的报表级默认（2026-10-16）：与 `headWithDefault` 同一条路 —— runtime 重画前
  // 把它落到这一件上，**留空 = 不注入**（见 `filterRuntimeJs` 的 `REPORT_NMF`）。
  formatsWithDefault,
  cellBodyHtml,
  cellInnerHtml,
  num,
  parseHex,
  lerpHex,
  formatRules,
  columnStyles,
  // 阈值那一档的求解（§22.10 G4）：`columnStyles` 与对比卡的 `compareRulesOf` **共用这一处**
  // ——两条各写一份的话，同一条规则在表格上命中 90 那一档、在对比卡上命中 80 那一档。
  // 它在 `FNS` 里的理由与上面那一族同一条：拨一下筛选，重画时才现场调。
  thresholdTone,
  tableStyles,
  kpiStyle,
  pointColors,
  // C2（数据条 / 图标集）：`columnStyles` 算长度与颜色、`iconSvg` 拼那一段内联 SVG、
  // `rgbaOf` 把条色摊成半透明的一层。四个都得在名单里——少一个的症状是**产物里那几格
  // 静默没有条/图标**（生成期那份静态正文还在，拨一下筛选重画时才现场调），
  // `report-cell.spec.ts` 的 BUNDLED 对账会当场炸出来。
  barColor,
  iconColor,
  rgbaOf,
  iconSvg,
  splitColumns,
  toNum,
  withColors,
  chartOption,
  // 图表的家族函数（各图型的 option 组装）：名单在 `report-chart.ts` 的 `CHART_FNS`，
  // 紧挨着那些函数本身——加一种图型时这两处是一件事，分开写必然漂
  ...CHART_FNS,
]

/** JSON → 可安全塞进 `<script>` 的字面量：把所有 `<` 转义，`</script>` 就不可能提前闭合标签。 */
function lit(obj: unknown): string {
  return JSON.stringify(obj).replace(/</g, '\\u003c')
}

/** 卡片渲染器的整段源码，供产物内联。拼出来的是一个**自足的块**：常量与函数各自 `var` 一份，
 *  末尾把外面那段 runtime 用得着的入口挂到 `globalThis.__spCell` 上——它只知道这个稳定名字，
 *  不知道打包后那些压缩名。
 *
 *  **这个对象的键 = runtime 能碰到的全部**：块里的函数名是压缩过的短名，句法上外面根本写不出来，
 *  漏挂一个的后果不是报错而是「那一步静默不做」——`tableRenderRows` 就这么漏过一次，现象是
 *  带阶梯的表一点就整篇哑掉（`redraw` 抛在那个 TypeError 上）。改这里时对着 runtime 里的
 *  `CELL.` 逐个核。
 *
 *  **`g` 是这份产物那一族的页几何**（第 1 期）。缺省报表，于是 `cellRuntimeSource()` 的老调用
 *  点烘出来的字节与从前一模一样；产物那一面由 `snapshotHtml` 传 `geometryOfDoc(report)` 进来。 */
export function cellRuntimeSource(g: PageGeometry = REPORT_G): string {
  const consts = constsOf(g).flatMap(({ probe, value }) => {
    const name = constName(probe)
    return name ? [`var ${name} = ${lit(value)};`] : []
  })
  const fns = FNS.map((f) => `var ${f.name} = ${f.toString()};`)
  const out = `globalThis.__spCell = { cellBodyHtml: ${cellBodyHtml.name}, chartOption: ${chartOption.name},`
    + ` tableRenderRows: ${tableRenderRows.name}, visibleTableValues: ${visibleTableValues.name},`
    + ` pivotValues: ${pivotValues.name},`
    // D1.4 补：`stampRows` 的三条支线（表 / 对比卡 / KPI）都要认「第一个维度列」，取法一律
    // `splitColumns(result).dims[0]`。挂出来是因为 runtime 那边写不出块里的短名——见上面那段。
    + ` splitColumns: ${splitColumns.name},`
    // §22.10 G2：对比卡那一支要按模型行的 `ri` 去找原始行（排序/前 N 之后两边下标不再相等），
    // 而 `ri` 只有模型知道 ⇒ 把 `compareModel` 也挂出来。**不是给 `compareHtml` 用的**：那处
    // 在同一个块里，直接调名字。
    + ` compareModel: ${compareModel.name},`
    + ` applyFrozenOffsets: ${applyFrozenOffsets.name},`
    // 卡片头那一档（2026-10-14）：runtime 重画时要把「报表级默认对齐」落到这一件上，
    // 而上面那个 object 是**明列的**（不从 FNS 推）——不挂出来，runtime 里就是未定义引用。
    + ` headWithDefault: ${headWithDefault.name},`
    // 数值列的报表级默认（2026-10-16）：同一条理由，runtime 里那句是
    // `CELL.formatsWithDefault(comp, REPORT_NMF)`。
    + ` formatsWithDefault: ${formatsWithDefault.name},`
    // 🔴 **hover 那段要用它**（2026-10-17 真机逮到的：`numberText is not defined`）——
    //    那段 runtime 代码与内联的 FNS **不在同一个作用域**，这个导出对象就是为此存在的
    //    （上面那几条同一条理由）。少了这一句的症状：**产物里 tooltip 整条不画**
    //    —— formatter 抛 ReferenceError 被 ECharts 吞掉，而轴指示线照画。
    + ` numberText: ${numberText.name} };`
  return ['(function () {', ...consts, ...fns, out, '})();'].join('\n')
}
