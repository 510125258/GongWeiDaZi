/** 图表类型的**唯一名单**：左栏磁贴、右栏下拉、画布/导出的兜底提示、AI 工具说明，
 *  以及 sidecar 落盘校验（`report_schema.py` 的 `CHART_TYPES`）都以这里为准。
 *
 *  `CHART_NEEDS` 写成 `Record<ReportChartType, …>` 而不是数组，是**故意的**：协议新增一个图型
 *  而这里没表态，编译期当场报「缺键」。数组写法漏一个只是少一块磁贴，没有任何地方会响
 *  ——`report-design.ts` 的 `FIELD_EDITOR` 用的是同一个手法。
 *
 *  文件的顺序就是**左栏磁贴的顺序**（族内、族间都是），`Object.keys` 保序。
 *
 *  需求（`measures`/`exactMeasures`/`dims`）在 sidecar 有一份**同样的**名单（`CHART_NEEDS`），
 *  两边靠 `report-chart-types.spec.ts` 的跨语言镜像钉住。这里是界面上「先给一句提示」用的，
 *  那边是落盘时把关用的——用户看到的警告与保存时被拒的理由必须是同一条。
 */
import type { ReportChartStyle, ReportChartType, ReportLegendPos } from './office-client'

/** 左栏那几段小标题。值只用来拼 i18n key（`ai.report.design.chartGroup.<key>`），不直接显示。 */
export type ChartFamily = 'bar' | 'line' | 'pie' | 'xy' | 'polar' | 'flow' | 'stat'

/** 族的展示顺序（= 左栏从上到下、右栏下拉的分组顺序） */
export const CHART_FAMILY_ORDER: ChartFamily[] = ['bar', 'line', 'pie', 'xy', 'polar', 'flow', 'stat']

export interface ChartNeeds {
  family: ChartFamily
  /** 至少要几个度量列（缺省 = 1） */
  measures?: number
  /** **恰好**几个度量列：K 线的开/收/低/高、箱线的最小/四分位/中位/四分位/最大都是**按位读**的，
   *  多给一列不是「多一条系列」而是把语义读错位（第 5 个度量被当成 high），所以这几种必须卡死。 */
  exactMeasures?: number
  /** 至少要几个维度列（缺省 = 1）。热力图/流向/河流/层级这几族要**两个**维度当两轴或两端。 */
  dims?: number
}

export const CHART_NEEDS: Record<ReportChartType, ChartNeeds> = {
  // --- 柱状 / 条形：全是直角坐标系 + 类目轴，横向那几种把两轴对调 ---
  bar: { family: 'bar' },
  h_bar: { family: 'bar' },
  stack_bar: { family: 'bar' },
  h_stack_bar: { family: 'bar' },
  percent_bar: { family: 'bar' },
  h_percent_bar: { family: 'bar' },
  pictorial_bar: { family: 'bar' },
  // 甘特：一个维度（任务名）+ 两个度量（开始、然后 结束值/工期）。**ECharts 没有甘特系列**
  // ——官方那个甘特是 `series.custom` 的示例，靠 `renderItem` 函数画矩形，而函数进不了 JSON
  // 快照（见 `report-chart.ts` 的 `withColors`）。这里的做法是纯数据的**横向堆叠条**：
  // 一条透明的偏移条（=开始）加一条可见的条（=结束−开始 或 工期），几何与那个示例相同。
  //
  // **两个图型而不是一个加开关**：判别式（第 2 个度量是结束值还是工期）猜错时画出来都是一根
  // 条，看不出错，所以不给缺省——用户在左栏点的那一下就是语义。
  // family 取 `bar`：甘特本来就是横向条形图，且新族若忘了进 `CHART_FAMILY_ORDER`，
  // `CHART_FAMILIES` 会把它整块滤掉（磁贴在左栏根本不出现）。
  gantt_end: { family: 'bar', measures: 2 },
  gantt_duration: { family: 'bar', measures: 2 },

  // --- 折线 / 面积：combo 也在这族（它是柱+线的组合，数据仍是一维度多度量）---
  line: { family: 'line' },
  step_line: { family: 'line' },
  stack_line: { family: 'line' },
  area: { family: 'line' },
  stack_area: { family: 'line' },
  // 🔴 **组合型不再要求两个度量**（2026-10-17 用户：「一个指标照样可以绘制曲线」，
  // 照 `会话 1/月度销售报表.html` 那份参考报表）：只有一个度量时渲染侧把它画成**折线**
  // （见 `report-chart` 的 `kindOf`）。从前这里写 `measures: 2`，面板那颗「显示折线」
  // 因此被灰掉 —— 那是把「线 = 第 2 条系列」当成了唯一写法。
  combo: { family: 'line' },
  // **柱族那六种的「显示折线」版**（2026-09-26 用户：「加上各自保形」）：它们的**形状全在基型上**
  // （横向 / 堆叠 / 百分比 / 象形），这里只是「多一条折线系列」的那一版——渲染侧按 `MIXED_BASE`
  // 判形状（见 `report-chart.cartesianOption`）。family 与 combo 一样记 `line`：它确实是柱+线。
  h_combo: { family: 'line' },
  stack_combo: { family: 'line' },
  h_stack_combo: { family: 'line' },
  percent_combo: { family: 'line' },
  h_percent_combo: { family: 'line' },
  pictorial_combo: { family: 'line' },

  // --- 饼图 / 占比：只有第一个度量进画，别的度量在这个形状里没有位置 ---
  pie: { family: 'pie' },
  pie_plain: { family: 'pie' },
  rose: { family: 'pie' },
  funnel: { family: 'pie' },
  gauge: { family: 'pie' },

  // --- 散点 / 分布：X/Y 按位取前两个度量（热力图例外，它是两维一格）---
  scatter: { family: 'xy', measures: 2 },
  // 第三个度量是「大小」——少了它这张图就退化成散点，而用户明确选的是气泡，
  // 静默退化比报一句「气泡图要三个度量（X/Y/大小）」更糟
  bubble: { family: 'xy', measures: 3 },
  effect_scatter: { family: 'xy', measures: 2 },
  heatmap: { family: 'xy', dims: 2 },
  // 日历也是「一格一值」，但只有**一个**维度：那一列是日期（`YYYY-MM-DD` 这类），
  // 落到日历的哪一格由它自己算出来，用户不挑格子的位置。所以 dims 用缺省的 1。
  calendar: { family: 'xy' },
  // 矩阵与热力图读数完全一样（两个维度当两轴），差别只在**是两棵层级树**而不是两条平铺的
  // 类目轴：`x`/`y` 各自可以有 `{value, children}` 的父子结构。
  matrix: { family: 'xy', dims: 2 },

  // --- 极坐标 / 雷达：雷达的每根轴是一个**度量**，一条系列是一行 ---
  polar_bar: { family: 'polar' },
  polar_stack_bar: { family: 'polar' },
  radar: { family: 'polar', measures: 3 },

  // --- 层级 / 流向：两个维度分别是「父与子」或「源与靶」 ---
  treemap: { family: 'flow' },
  sunburst: { family: 'flow' },
  tree: { family: 'flow' },
  sankey: { family: 'flow', dims: 2 },
  graph: { family: 'flow', dims: 2 },
  chord: { family: 'flow', dims: 2 },
  theme_river: { family: 'flow', dims: 2 },

  // --- 统计 / 专业：这几个的度量是「一列一个统计量」，按位读 ---
  candlestick: { family: 'stat', exactMeasures: 4 },
  boxplot: { family: 'stat', exactMeasures: 5 },
  parallel: { family: 'stat', measures: 2 },
}

/** 全部图型，顺序即展示顺序 */
export const CHART_TYPES = Object.keys(CHART_NEEDS) as ReportChartType[]

/** **「显示折线」那一族**：每个柱型 ⇄ 它的组合型（多一条折线系列）。**双向 1:1**——面板那颗开关
 *  要能在两者之间来回，所以这一张表同时当正查与反查用。
 *
 *  组合型的 `family` 记 `line`（它确实是柱+线），可**形状全在基型上**（横向 / 堆叠 / 百分比 / 象形）
 *  ——渲染侧因此按 `MIXED_BASE` 判形状（见 `report-chart.cartesianOption` 里那五条判据）。
 *  **缺项 = 这个柱型没有组合版**：甘特那两种（它的「条」是时段，配一条折线没有意义）。
 *
 *  2026-09-26 用户：「柱状图添加一个开关：同时显示折线」→「加上各自保形」。 */
export const MIXED_PAIRS: Partial<Record<ReportChartType, ReportChartType>> = {
  bar: 'combo',
  h_bar: 'h_combo',
  stack_bar: 'stack_combo',
  h_stack_bar: 'h_stack_combo',
  percent_bar: 'percent_combo',
  h_percent_bar: 'h_percent_combo',
  pictorial_bar: 'pictorial_combo',
}
/** 组合型 → 它的**基型**（`stack_combo` → `stack_bar`）。渲染侧判形状读它。 */
export const MIXED_BASE = Object.fromEntries(
  Object.entries(MIXED_PAIRS).map(([base, mixed]) => [mixed, base]),
) as Partial<Record<ReportChartType, ReportChartType>>
/** 那**六个新**图型（`combo` 不在内——它本来就在各张风格表里）。风格表的增量用它，省得抄六遍。 */
export const MIXED_VARIANTS: ReportChartType[] = Object.values(MIXED_PAIRS).filter((t) => t !== 'combo')

/** 按族切好的一份，给左栏与下拉直接铺 */
export const CHART_FAMILIES = CHART_FAMILY_ORDER.map((key) => ({
  key,
  types: CHART_TYPES.filter((t) => CHART_NEEDS[t].family === key),
}))

/** 左栏那几块「组件」磁贴（图标 + 名称）：与图型磁贴同一套排版，所以名单也放这儿。
 *  `chart` 不在其中——它已经摊成上面那 45 块磁贴，再来一颗「图表」按钮就是同一件事的第二个入口。
 *  顺序与 `COMPONENT_KINDS` 的书写顺序一致（spec 钉着）——**两边一起加**，
 *  `report-component-types.spec.ts` 那条钉的就是「这份名单 = `COMPONENT_TYPES` 减 `chart`」。 */
export const COMPONENT_TILES = [
  'kpi',
  'table',
  'compare',
  'text',
  'image',
  'filter',
  'panel',
  // 版式件三个（2026-10-13，第一百三十一轮）：不取数，只管版面。
  'divider',
  'heading',
  'spacer',
  // 数据展示件三个：取数，但都不带下钻（名次/进度/指标组都不是「一个值可以钻进去」的东西）。
  'progress',
  'rank',
  'metric_group',
  // 组合卡：一条查询画两块（上面图、下面明细表）。
  'chart_table',
] as const
export type ComponentTile = (typeof COMPONENT_TILES)[number]

/** `chart.style` 的六个键（见 office-client 的 `ReportChartStyle`）。顺序即右栏从上到下的排版顺序。
 *  **原第七个 `unit` 不在这里**：单位归 `ReportNumberFormat`（`numberFormats[].unit`），
 *  图型名单独列在下面的 `CHART_UNIT_TYPES`。 */
export type ChartStyleKnob = 'smooth' | 'numbers' | 'legend' | 'legendAlign' | 'radius' | 'zoom' | 'refLine'
export const CHART_STYLE_KNOBS: ChartStyleKnob[] = ['smooth', 'numbers', 'legend', 'legendAlign', 'radius', 'zoom', 'refLine']

/** 每个旋钮**在哪些图型上真的看得见**。key 是旋钮，值是图型名单。
 *
 *  这一张表有两个消费者：右栏（只显示能用的那几个开关）、sidecar（用在不生效的图型上报
 *  `CHART_STYLE_UNUSED`）。**两边判据必须同一条**，否则会出现「面板不显示、保存却被拒」。
 *  界面这份是主，Python 那份在 `report_schema.py`，靠 `report-chart-types.spec.ts` 的镜像钉住。
 *
 *  名单不是「哪些图型支持这个字段」而是「写上去之后**画面上有没有它**」——所以三条刻意的例外：
 *
 *  - `smooth` 不收 `step_line`：阶梯线的定义就是「拐角是方的」，两者同时给时 ECharts 按阶梯画，
 *    留着 `smooth` 只是让协议与画面对不上（渲染侧也照这条把 `step` 放在前面）。
 *  - `radius` 只收**不堆叠**的柱（`bar`/`h_bar`/`combo`）：圆角是逐个数据项画在矩形上的，堆叠的
 *    每段都会各自变成一颗胶囊，比直角难看得多；`pictorial_bar` 也不收——它的「柱子」是
 *    `symbol:'rect'` 的符号块，不走 `itemStyle.borderRadius`，收了也是静默不生效。
 *  - `refLine` 不收 K 线/箱线：那两族的每个数据项是**一组数**（4 列/5 列），ECharts 的
 *    `type:'average'` 在数组数据上没有定义；K 线真要的是均线（MA），那是另一个功能。
 *    它的 `zoom` 仍然收：长类目轴正需要缩。
 *  - 甘特只收 `numbers` 与 `zoom`。`smooth` 没有线可平滑；`legend` 是废话（可见的系列永远只有
 *    一条，偏移那条是隐形的，与「单度量不画图例」同判据）；`radius` 不收是因为可见条是**堆叠段**
 *    （叠在偏移段上），照堆叠柱那条例外；`refLine` 在任务轴上一条横线没有意义。
 */
/** 「有图例的那些型」——`legend`（图例位置）与 `legendAlign`（图例水平对齐）**共用这一份**：
 *  两处各抄一遍迟早漂，而漂的表现是「有图例、却设不了对齐」。 */
const LEGEND_TYPES: ReportChartType[] = [
  'bar', 'h_bar', 'stack_bar', 'h_stack_bar', 'percent_bar', 'h_percent_bar', 'pictorial_bar',
  'line', 'step_line', 'stack_line', 'area', 'stack_area', 'combo', ...MIXED_VARIANTS,
  'pie', 'pie_plain', 'rose', 'radar', 'theme_river',
  'polar_bar', 'polar_stack_bar',
]

export const CHART_STYLE_APPLIES: Record<ChartStyleKnob, ReportChartType[]> = {
  smooth: ['line', 'stack_line', 'area', 'stack_area', 'combo', ...MIXED_VARIANTS],

  numbers: [
    'bar', 'h_bar', 'stack_bar', 'h_stack_bar', 'percent_bar', 'h_percent_bar', 'pictorial_bar',
    'gantt_end', 'gantt_duration',
    'line', 'step_line', 'stack_line', 'area', 'stack_area', 'combo', ...MIXED_VARIANTS,
    'pie', 'pie_plain', 'rose', 'funnel', 'heatmap', 'calendar', 'matrix',
    'polar_bar', 'polar_stack_bar',
  ],

  legend: LEGEND_TYPES,
  // 🔴 **「图例水平对齐」与「图例位置」同一份名单**（2026-10-16）：有图例的地方才有得对齐。
  legendAlign: LEGEND_TYPES,

  // 圆角只收**不堆叠**的柱，也不收象形柱（它是符号块，不吃 `borderRadius`）——所以组合型里
  // 只有 `h_combo` 跟着 `h_bar` 进来（`combo` 本来就在）。
  radius: ['bar', 'h_bar', 'combo', 'h_combo'],

  // 类目轴太长才有得缩。热力图两个类目轴、散点是数值轴，都不收
  zoom: [
    'bar', 'h_bar', 'stack_bar', 'h_stack_bar', 'percent_bar', 'h_percent_bar', 'pictorial_bar',
    'gantt_end', 'gantt_duration',
    'line', 'step_line', 'stack_line', 'area', 'stack_area', 'combo', ...MIXED_VARIANTS,
    'candlestick', 'boxplot',
  ],

  refLine: [
    'bar', 'h_bar', 'stack_bar', 'h_stack_bar', 'percent_bar', 'h_percent_bar', 'pictorial_bar',
    'line', 'step_line', 'stack_line', 'area', 'stack_area', 'combo', ...MIXED_VARIANTS,
  ],
}

/** **哪些图型印得出单位**（`numberFormats[].unit`）。`chart.style.unit` 是 2026-09-22 删掉的，
 *  这张名单留着是因为那个判据与旋钮无关——它说的是「这个型有没有一个地方能放下数值后缀」。
 *
 *  收的是「有数值轴、或有常在的数值读数」的图型。饼/漏斗/热力图/日历/矩阵这几族的单位
 *  **只出现在数值标签里**，所以它们要与 `style.numbers` 一起开才看得见（面板上两个开关相邻，
 *  不会摸不着头脑）。甘特不收：常见那一档的横轴是**时间轴**，给时间轴挂一个单位名是替用户说假话。
 *
 *  名字与用途都变了（从「一个旋钮的适用范围」变成「写 unit 之前先问的一句」），所以与
 *  `CHART_STYLE_APPLIES` 分开列、不硬塞成它的第七个 key：旋钮那张表的键是右栏的开关，
 *  而这里没有开关——`unit` 的输入框在「数字格式」那一块里。
 *
 *  两个消费者同前：右栏（决定数字格式那块画不画单位输入）、sidecar（写在别的型上报
 *  `NUMBER_FORMAT_ON_CHART`）。Python 那份在 `report_schema.py`，靠spec 的镜像钉住。 */
export const CHART_UNIT_TYPES: ReportChartType[] = [
  'bar', 'h_bar', 'stack_bar', 'h_stack_bar', 'percent_bar', 'h_percent_bar', 'pictorial_bar',
  'line', 'step_line', 'stack_line', 'area', 'stack_area', 'combo', ...MIXED_VARIANTS,
  'pie', 'pie_plain', 'rose', 'funnel', 'heatmap', 'calendar', 'matrix',
  'polar_bar', 'polar_stack_bar',
  'scatter', 'bubble', 'effect_scatter',
  'candlestick', 'boxplot', 'gauge',
]

/** 这一型能用哪几个旋钮（右栏据此决定画哪些开关，切型时据此裁掉用不上的）。 */
export function chartStyleKnobs(type: ReportChartType): Set<ChartStyleKnob> {
  const out = new Set<ChartStyleKnob>()
  for (const knob of CHART_STYLE_KNOBS) if (CHART_STYLE_APPLIES[knob].includes(type)) out.add(knob)
  return out
}

/** 切图型时把新图型用不上的旋钮摘掉。**风格偏好与形状正交，整个丢掉等于白干**——用户从柱状图
 *  切到折线图再切回来，圆角不该凭空消失。
 *
 *  但摘是必须的：sidecar 对「设在不生效图型上的旋钮」报 `CHART_STYLE_UNUSED`（**存不进去**），
 *  而那时右栏已经不显示那个开关了 —— 用户既看不见也删不掉，只能眼看着保存被拒。
 *  代价是摘掉的确实就丢了（这个取舍是有意的：能存下去比留着更值）。
 *
 *  **数字格式（含单位）不在这里**：它按 `col` 挂在组件上、不是图型专有的旋钮，切型时
 *  单位仍然成立（同一列换个画法还是那个数）。图型与单位的兼容由 `CHART_UNIT_TYPES` 单独判。
 *
 *  空了返回 `undefined` 而不是空对象：协议上 `style:{}` 与不写等价，但存进库里的 json
 *  会一直带着那个空壳，「配过又清空」与「从来没配过」在文件里就是两种样子。 */
export function pruneChartStyle(
  style: ReportChartStyle | undefined,
  type: ReportChartType,
): ReportChartStyle | undefined {
  if (!style) return undefined
  const on = chartStyleKnobs(type)
  const out: ReportChartStyle = {}
  // 逐条写、不循环 `out[k] = style[k]`：键与值的对应在循环里是**相关联合**，TS 判不出来，
  // 只能 `as` 硬转，那就把这张表的类型保护丢了。漏写一条由 spec 里那条「该留的都留住了」拦下
  if (on.has('smooth') && style.smooth !== undefined) out.smooth = style.smooth
  if (on.has('numbers') && style.numbers !== undefined) out.numbers = style.numbers
  if (on.has('legend') && style.legend !== undefined) out.legend = style.legend
  // 🔴 2026-10-16：图例的水平对齐（与 `legend` 相邻）。**漏这一条＝面板上能点、落盘被静默摘掉**
  if (on.has('legendAlign') && style.legendAlign !== undefined) out.legendAlign = style.legendAlign
  if (on.has('radius') && style.radius !== undefined) out.radius = style.radius
  if (on.has('zoom') && style.zoom !== undefined) out.zoom = style.zoom
  if (on.has('refLine') && style.refLine !== undefined) out.refLine = style.refLine
  return Object.keys(out).length ? out : undefined
}

/** 图例位置的取值，**顺序即右栏那排按钮的顺序**（`auto` 必须在第一位：它是缺省那一档）。
 *  集合本身要与 sidecar 的 `report_schema.LEGEND_POSITIONS` 一致——面板给得出、落盘却被拒
 *  是最难查的一类错（用户照着改完还是存不进去），`report-chart-types.spec.ts` 那条镜像钉着。 */
export const CHART_LEGEND_POSITIONS: ReportLegendPos[] = ['auto', 'none', 'top', 'bottom']

/** 参考线的三种形态。`none` 是**只有界面才有**的那一档（协议里对应「不写 `refLine`」），
 *  所以它不在 `REFLINE_KINDS` 里 —— 镜像测试比对时要把这一档去掉再比。 */
export const CHART_REF_LINE_KINDS = ['none', 'avg', 'value'] as const
export type ChartRefLineKind = (typeof CHART_REF_LINE_KINDS)[number]

/** 一句话说清「这张图要几列」，给右栏与画布的提示用；够了就回 null。
 *
 *  与 sidecar 的 `_chart_needs_issue` 逐字对应（同一组数字、同一套措辞顺序），
 *  `report-chart-types.spec.ts` 的镜像测试钉着名单，需求数字则由两边的注释互指。 */
export function chartNeedsText(
  type: ReportChartType,
  dims: number,
  measures: number,
): { key: 'dims' | 'measures' | 'exact'; n: number } | null {
  const n = CHART_NEEDS[type] ?? { family: 'bar' as const }
  if (n.dims && dims < n.dims) return { key: 'dims', n: n.dims }
  if (n.exactMeasures && measures !== n.exactMeasures) return { key: 'exact', n: n.exactMeasures }
  if (n.measures && measures < n.measures) return { key: 'measures', n: n.measures }
  return null
}
