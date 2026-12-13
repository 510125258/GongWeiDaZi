/** 图表渲染的奇偶校验（BI 这一轮扩到**全部图型**；个数不写死在这儿——`CHART_TYPES` 每加一种
 *  标题就过时一次，让下面那条用例的标题自己带上数）。
 *
 *  报表的图有两个渲染面：屏幕上的 React 画布、以及导出/预览/分享共用的那份 HTML 快照
 *  （report-export.snapshotHtml）。两边**共用同一个 `chartOption`**，但快照要走
 *  `JSON.stringify`（report-export.jsLiteral）——**函数会在那一步被静默丢掉**：屏幕上 tooltip
 *  正常、导出的文件里没有 tooltip，不报错也不崩，只是少东西。本文件把这条边界钉死。
 *
 *  另一半是「图上的数字 == 查询结果」：图表最容易出的错不是画不出来，是画错数。
 *
 *  【名单从哪来】`ALL_TYPES` 取自 `report-chart-types.ts` 的 `CHART_TYPES`，**不手写**：
 *  手写的话，新加一种图型忘了加进本文件 = 它从来没被测过，而这份测试看起来还是全绿的。
 *
 *  【注册表从哪来】下面直接 import `echarts-runtime.ts`——测的就是**生产那一份**注册表。
 *  在本文件里另抄一份 `echarts.use([...])` 的话，漏注册的图型在这里照样画得出来，
 *  而线上一片空白。 */
import { describe, expect, it } from 'vitest'
import { SVGRenderer } from 'echarts/renderers'
import echarts from './echarts-runtime'
import { CHART_TYPES, CHART_NEEDS, chartStyleKnobs } from './report-chart-types'
import { chartOption, chartDrillMap, dayOf, toNum } from './report-chart'
import { pointColors } from './report-format'
import { REPORT_THEMES } from './report-theme'
import { DEFAULT_LANG } from '@gongweidazi/shared'
import type {
  DatasetQueryResult,
  ReportChart,
  ReportChartStyle,
  ReportChartType,
  ReportComponent,
  ReportFormatRule,
  ReportNumberFormat,
} from './office-client'

/** 「一定有列、一定有行」的那份取数结果。协议上这两栏是可选的（取数失败时只有 `message`），
 *  但这两份是手写的固定数据，本文件处处要按下标取列读值——把可选性在这一处收掉，
 *  下面几十行就不必逐个 `!`。**只收类型，不改数据**。 */
type Filled = DatasetQueryResult & {
  columns: { name: string; role: 'dimension' | 'measure' }[]
  /** 单元格是混着的：维度列是字符串、度量列是数字。按列角色分开读，别整列当数字用。 */
  rows: (string | number)[][]
}

const RESULT: Filled = {
  ok: true,
  columns: [
    { name: '区域', role: 'dimension' },
    { name: '销售金额合计', role: 'measure' },
    { name: '记录数', role: 'measure' },
  ],
  // 最后一行两个度量都是 0：百分比堆叠里分母为 0 的类别（不许出 NaN）
  rows: [
    ['华东', 600, 3],
    ['华南', 900, 2],
    ['华北', 300, 1],
    ['西北', 0, 0],
  ],
}

/** 满足**每一种**图型的需求的那份结果：两维度 + 五度量。
 *
 *  第二维度（品类）是给层级/流向/河流/热力图那几族用的——它们要两个维度当两轴或两端；
 *  五个度量是给按位读的那两种用的（K 线取前 4、箱线取前 5）。用一个满足不了需求的窄结果去跑
 *  「每种都画得出来」，只会证明它们**退化时**不炸，证明不了它们**正常时**画得对。
 *
 *  末行全 0：流向那几族要把负值/零夹成 0（份额为 0 的连线在几何上没有位置）。 */
const RICH: Filled = {
  ok: true,
  columns: [
    { name: '区域', role: 'dimension' },
    { name: '品类', role: 'dimension' },
    { name: '开盘', role: 'measure' },
    { name: '收盘', role: 'measure' },
    { name: '最低', role: 'measure' },
    { name: '最高', role: 'measure' },
    { name: '成交量', role: 'measure' },
  ],
  rows: [
    ['华东', '家具', 120, 140, 110, 150, 40],
    ['华东', '办公', 90, 80, 70, 100, 30],
    ['华南', '家具', 60, 75, 55, 80, 25],
    ['华南', '办公', 0, 0, 0, 0, 0],
  ],
}

/** 日历那张图要的是**日期列**，而 RICH 和 RESULT 的维度是区域/品类——拿它们去画日历只会得到
 *  一张空格子。那是「退化」而不是「正常时画得对不对」，所以日历自己一份结果。
 *
 *  日期写成三种写法混着，正是要钉住 `dayOf` 那几条分支（补零的、不补零的、纯数字的），
 *  末尾两行故意是**认不出来**的值（空串、中文月份）——它们必须被丢掉而不是画错格子。 */
const DATED: Filled = {
  ok: true,
  columns: [
    { name: '日期', role: 'dimension' },
    { name: '销售额', role: 'measure' },
  ],
  rows: [
    ['2026-01-05', 120],
    ['2026-01-06', 90],
    ['2026/1/9', 60],
    ['20260120', 200],
    ['2026-02-03', 30],
    ['', 999],
    ['一月', 999],
  ],
}

/** 甘特那两型要的是「一个任务名 + 两个度量」，而两份结果的**第 2 列语义不同** ——
 *  这正是它们做成两个磁贴而不是「一个磁贴 + 一个开关」的理由（判别式猜错时两种读法画出来
 *  都是一根条，看不出错，用户在左栏点的那一下**就是**语义）：
 *   - `GANTT`：第 2 列是**结束日期**（`gantt_end`）
 *   - `GANTT_DUR`：第 2 列是**工期（天）**（`gantt_duration`）
 *
 *  两份结果的区间刻意配成同一批（01-05 + 4 天、01-08 + 12 天、01-20 + 13 天），于是两种读法
 *  在这两份结果上必须画出**逐像素相同**的一张图 —— 下面真渲染那条就是这么钉的（顺带钉住
 *  「工期按天换算」，时间轴的轴是毫秒）。
 *
 *  日期仍是三种写法混着（`2026.1.20` / `2026/2/2`，见 `ganttMs`），末行**故意缺开始**：它必须
 *  整行不画，而不是从轴左端画一根「从 0 开始」的假条。 */
const GANTT: Filled = {
  ok: true,
  columns: [
    { name: '任务', role: 'dimension' },
    { name: '开始', role: 'measure' },
    { name: '结束', role: 'measure' },
  ],
  rows: [
    ['设计', '2026-01-05', '2026-01-09'],
    ['开发', '2026-01-08', '2026-01-20'],
    ['测试', '2026.1.20', '2026/2/2'],
    ['上线', '', '2026-02-05'],
  ],
}

const GANTT_DUR: Filled = {
  ok: true,
  columns: [
    { name: '任务', role: 'dimension' },
    { name: '开始', role: 'measure' },
    { name: '工期(天)', role: 'measure' },
  ],
  rows: [
    ['设计', '2026-01-05', 4],
    ['开发', '2026-01-08', 12],
    ['测试', '2026.1.20', 13],
    ['上线', '', 5],
  ],
}

/** 这一型该拿哪份结果画。缺省 RICH，日历与甘特各有一份（见 `DATED` / `GANTT`）。 */
function fixtureFor(type: ReportChartType): Filled {
  if (type === 'calendar') return DATED
  if (type === 'gantt_end') return GANTT
  if (type === 'gantt_duration') return GANTT_DUR
  return RICH
}

const ALL_TYPES = CHART_TYPES

function comp(chart: ReportChart, format?: ReportFormatRule[], numberFormats?: ReportNumberFormat[]): ReportComponent {
  return {
    id: 'c1',
    type: 'chart',
    layout: { x: 0, y: 0, w: 12, h: 6 },
    chart,
    ...(format ? { format } : {}),
    ...(numberFormats ? { numberFormats } : {}),
  }
}

/** 一次性写满**这一型能用的所有旋钮**。右栏面板就是这样一次给出全部开关的，所以这份夹具
 *  等于「把每个开关都拨到非缺省」，是屏幕上看不到的那半边的机器版。
 *
 *  它按 `chartStyleKnobs` 生成——新增一个旋钮却忘了在这里补一行时，下面那条
 *  「夹具覆盖了这一型全部旋钮」的断言会红。**`unit` 曾经也是这里的一行**，2026-09-22 挪去了
 *  `numberFormats[].unit`（它按列挂、不再是图型专有的旋钮），所以它不在这份夹具里。 */
function fullStyle(type: ReportChartType): ReportChartStyle {
  const on = chartStyleKnobs(type)
  const s: ReportChartStyle = {}
  if (on.has('smooth')) s.smooth = false
  if (on.has('numbers')) s.numbers = true
  if (on.has('legend')) s.legend = 'top'
  // 2026-10-16：图例的水平对齐（新旋钮）——这份夹具必须覆盖**每一个**旋钮，漏了就与开关数对不上
  if (on.has('legendAlign')) s.legendAlign = 'right'
  if (on.has('radius')) s.radius = 6
  if (on.has('zoom')) s.zoom = true
  if (on.has('refLine')) s.refLine = { kind: 'value', value: 100 }
  return s
}

/** option 里出现函数的路径（快照那条路上会被 JSON.stringify 静默丢掉） */
function functionPaths(v: unknown, path = 'option'): string[] {
  if (typeof v === 'function') return [path]
  if (Array.isArray(v)) return v.flatMap((x, i) => functionPaths(x, `${path}[${i}]`))
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => functionPaths(x, `${path}.${k}`))
  return []
}

/** 老写法在 option 里的路径。`containLabel` 在 echarts 6 里算遗留：没注册兼容组件时它每渲一次
 *  往 `console.log` 打一条 `[ECharts] Specified grid.containLabel but no use(LegacyGridContainLabel)`，
 *  而且走的还是另一套布局。改写成 `outerBoundsMode/outerBoundsContain` 之后几何逐字不变（那一对
 *  的等价关系是 types 里写明的），所以这里把老键钉死，免得哪天顺手写回来。 */
function containLabelPaths(v: unknown, path = 'option'): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => containLabelPaths(x, `${path}[${i}]`))
  if (v && typeof v === 'object') {
    return Object.entries(v).flatMap(([k, x]) => (k === 'containLabel' ? [path] : containLabelPaths(x, `${path}.${k}`)))
  }
  return []
}

type Series = Record<string, unknown> & { data: unknown[] }
const seriesOf = (option: Record<string, unknown>, i = 0): Series =>
  (option.series as Series[])[i]

/** 数据点的取值：裸值或 {value, itemStyle} 两种写法都认 */
function valueAt(data: unknown[], i: number): unknown {
  const d = data[i]
  return d && typeof d === 'object' && 'value' in (d as object) ? (d as { value: unknown }).value : d
}

/** 给**所有度量列**写上同一个单位（`numberFormats[].unit`，2026-09-22 从 `chart.style.unit`
 *  挪过来的）。这正是旧文档迁移出来的形状，所以拿它做的断言同时也是「迁移后轴名一字不变」的证据。 */
function unitFmts(result: Filled, unit: string): ReportNumberFormat[] {
  return (result.columns ?? []).filter((c) => c.role === 'measure').map((c) => ({ col: c.name, unit }))
}
const optu = (type: ReportChartType, unit: string, style?: ReportChartStyle, result: Filled = RICH) =>
  chartOption(comp({ type, ...(style ? { style } : {}) }, undefined, unitFmts(result, unit)), result) as Record<string, unknown>
const s0u = (type: ReportChartType, unit: string, style?: ReportChartStyle) => seriesOf(optu(type, unit, style))

describe('chartOption：每一种图型的骨架', () => {
  it('每一种都画得出系列，且系列类型是 ECharts 认得的名字', () => {
    // 「认得」= 下面那段真渲染跑得出来。这里只拦明显的手滑（写出个 'barx' 这种名字，
    // ECharts 会静默不画——option 完全正确、屏幕上什么都没有）
    const known = [
      'bar',
      'line',
      'pie',
      'scatter',
      'effectScatter',
      'pictorialBar',
      'radar',
      'gauge',
      'funnel',
      'treemap',
      'sunburst',
      'tree',
      'sankey',
      'graph',
      'chord',
      'heatmap',
      'candlestick',
      'boxplot',
      'themeRiver',
      'parallel',
    ]
    for (const type of ALL_TYPES) {
      const option = chartOption(comp({ type }), RICH) as Record<string, unknown>
      const s = seriesOf(option)
      expect(s, `${type} 没有系列`).toBeTruthy()
      expect(known, `${type} 落到了没注册的图型 ${String(s.type)}`).toContain(s.type)
    }
  })

  it('option 是纯数据：一个函数都不能有', () => {
    // 快照那条路要 JSON.stringify，函数在那一步被静默丢掉（doc 头那条边界）。
    // **两轮**：不带 style、以及写满该图型全部旋钮之后 —— 样式那条路最容易顺手塞进一个
    // `formatter: (v) => …`（ECharts 文档里到处是这种写法），而那正好是会被丢掉的那一类
    for (const type of ALL_TYPES) {
      expect(functionPaths(chartOption(comp({ type }), RICH)), `${type} 的 option 里有函数`).toEqual([])
      const full = fullStyle(type)
      // 夹具是按 chartStyleKnobs 生成的，漏了旋钮就与那一型的开关数对不上
      expect(Object.keys(full).length, `${type} 的样式夹具漏了新旋钮`).toBe(chartStyleKnobs(type).size)
      expect(functionPaths(chartOption(comp({ type, style: full }), RICH)), `${type} 带上样式后有函数`).toEqual([])
    }
  })

  it('「把刻度标签算进 grid」一律走新写法', () => {
    // 两个方向都要钉：老键不许出现（会打日志、且是另一套布局），新键必须真的在（有人把两笔一起
    // 删掉的话，上面那条照样绿——而图上少的是「标签被算进网格」，不看不知道）。
    let withGrid = 0
    for (const type of ALL_TYPES) {
      for (const style of [undefined, fullStyle(type)]) {
        const option = chartOption(comp({ type, style }), RICH) as Record<string, unknown>
        expect(containLabelPaths(option), `${type} 又写回了 containLabel`).toEqual([])
        const grid = option.grid as Record<string, unknown> | undefined
        // 非直角坐标系（饼/雷达/关系图那几族）本来就没有 grid
        if (!grid) continue
        withGrid += 1
        expect(grid.outerBoundsMode, `${type} 的 grid 没写 outerBoundsMode`).toBe('same')
        expect(grid.outerBoundsContain, `${type} 的 grid 没写 outerBoundsContain`).toBe('axisLabel')
      }
    }
    // 空判防线：真检查到 grid 的图型太少的话，上面那两条断言等于没跑
    expect(withGrid, '没检查到几个带 grid 的图型').toBeGreaterThan(20)
  })

  it('style 不写 / 写空对象 / 显式 undefined 三者逐字节相同（缺省不是「关」）', () => {
    // 这是「不写 style 就一点都没变」的机器判据：`style` 里每一项的缺省都得退回各图型原来
    // 写死的那个值（`?? 原值` 而不是 `|| 默认`）。写成 `||` 的话，`smooth:false`、`radius:0`、
    // `numbers:false` 会各自被当成「没写」而回弹成 true/省略 —— 用户一关就关不掉
    for (const type of ALL_TYPES) {
      const [bare, empty, undef] = [
        chartOption(comp({ type }), RICH),
        chartOption(comp({ type, style: {} }), RICH),
        chartOption(comp({ type, style: undefined }), RICH),
      ]
      expect(empty, `${type}：写空 style 与不写不等价`).toEqual(bare)
      expect(undef, `${type}：显式 undefined 与不写不等价`).toEqual(bare)
    }
  })

  it('每一种都吐出 ECharts 认得的那几个顶层键（xAxis/legend 之类只在用到的族上出现）', () => {
    // 打错键名（`series` 写成 `serie`）不报错、只是图上什么都没有，所以把「至少有个 series」之外的
    // 顶层键也钉一下：它们必须是 ECharts 的合法顶层键，不然就是写错了位置
    const TOP = new Set([
      'color',
      'tooltip',
      'legend',
      'grid',
      'xAxis',
      'yAxis',
      'series',
      'dataZoom',
      'radar',
      'polar',
      'angleAxis',
      'radiusAxis',
      'singleAxis',
      'visualMap',
      'parallel',
      'parallelAxis',
      // 日历与矩阵都是**坐标系**，与 grid/polar/radar 同一层
      'calendar',
      'matrix',
      // 2026-10-17：竖向图的左右轴名是**自己画的**（`graphic` 贴画布两个上角）——
      // ECharts 6 的轴名布局会为了避开刻度把它挪到轴内侧，`nameTextStyle.align` 调不到边上
      'graphic',
    ])
    for (const type of ALL_TYPES) {
      // 两轮：不带样式、以及写满旋钮（`zoom` 会多出 `dataZoom`、`legend` 会改位置）
      for (const style of [undefined, fullStyle(type)]) {
        const option = chartOption(style ? comp({ type, style }) : comp({ type }), RICH) as Record<string, unknown>
        const bad = Object.keys(option).filter((k) => !TOP.has(k))
        expect(bad, `${type} 的 option 里有不像 ECharts 顶层键的键`).toEqual([])
      }
    }
  })

  it('RICH 那份结果满足每一种图型的需求（喂窄了的话上面两条就只是在测退化）', () => {
    const dims = RICH.columns.filter((c) => c.role === 'dimension').length
    const measures = RICH.columns.filter((c) => c.role === 'measure').length
    for (const type of ALL_TYPES) {
      const need = CHART_NEEDS[type]
      expect(dims, `${type} 要 ${need.dims} 个维度，RICH 只有 ${dims} 个`).toBeGreaterThanOrEqual(need.dims ?? 1)
      if (need.exactMeasures) {
        // 按位读的那两种：多给几列不影响（builder 会 slice），但**少了**就会读出无意义的图
        expect(measures, `${type} 要正好 ${need.exactMeasures} 个度量`).toBeGreaterThanOrEqual(need.exactMeasures)
      } else {
        expect(measures, `${type} 要 ${need.measures} 个度量`).toBeGreaterThanOrEqual(need.measures ?? 1)
      }
    }
  })

  it('每一种都吐出 ECharts 认得的那几个顶层键（xAxis/legend 之类只在用到的族上出现）', () => {
    // 打错键名（`series` 写成 `serie`）不报错、只是图上什么都没有，所以把「至少有个 series」之外的
    // 顶层键也钉一下：它们必须是 ECharts 的合法顶层键，不然就是写错了位置
    const TOP = new Set([
      'color',
      'tooltip',
      'legend',
      'grid',
      'xAxis',
      'yAxis',
      'series',
      'radar',
      'polar',
      'angleAxis',
      'radiusAxis',
      'singleAxis',
      'visualMap',
      'parallel',
      'parallelAxis',
      // 日历与矩阵都是**坐标系**，与 grid/polar/radar 同一层
      'calendar',
      'matrix',
      // 2026-10-17：竖向图的左右轴名是**自己画的**（`graphic` 贴画布两个上角）——
      // ECharts 6 的轴名布局会为了避开刻度把它挪到轴内侧，`nameTextStyle.align` 调不到边上
      'graphic',
    ])
    for (const type of ALL_TYPES) {
      const option = chartOption(comp({ type }), RICH) as Record<string, unknown>
      const bad = Object.keys(option).filter((k) => !TOP.has(k))
      expect(bad, `${type} 的 option 里有不像 ECharts 顶层键的键`).toEqual([])
    }
  })
})

describe('chartOption：图上的数 == 查询结果的数', () => {
  it('柱/线/面积画的就是那两列，面积落成 line', () => {
    for (const [type, ecType] of [['bar', 'bar'], ['line', 'line'], ['area', 'line']] as const) {
      const s = seriesOf(chartOption(comp({ type }), RESULT) as Record<string, unknown>)
      expect(s.type, `${type} 的 ECharts 图型`).toBe(ecType)
      expect(s.data, `${type} 的数对不上`).toEqual([600, 900, 300, 0])
    }
  })

  it('面积图的 areaStyle 只挂在面积图上', () => {
    // 2026-10-17 起面积是**竖向渐变**（参考报表那一档：顶端 22% → 底端透明），不再是一层纯色
    const area = seriesOf(chartOption(comp({ type: 'area' }), RESULT) as Record<string, unknown>)
      .areaStyle as { color?: { type?: string; colorStops?: unknown[] } }
    expect(area?.color?.type).toBe('linear')
    expect(area?.color?.colorStops).toHaveLength(2)
    expect(seriesOf(chartOption(comp({ type: 'line' }), RESULT) as Record<string, unknown>).areaStyle).toBeUndefined()
  })

  it('多度量时整列数字进第二个系列（不是只画第一个）', () => {
    const option = chartOption(comp({ type: 'bar' }), RESULT) as Record<string, unknown>
    const series = option.series as Series[]
    expect(series.map((s) => s.name)).toEqual(['销售金额合计', '记录数'])
    expect(series[1].data).toEqual([3, 2, 1, 0])
  })

  it('语义层把数字给成文本也画得出（toNum 兜住，不当成 0）', () => {
    const texty: DatasetQueryResult = { ...RESULT, rows: [['华东', '600', '3']] }
    const s = seriesOf(chartOption(comp({ type: 'bar' }), texty) as Record<string, unknown>)
    expect(valueAt(s.data, 0)).toBe(600)
  })

  it('饼图的每一瓣就是第一个度量的数（0 也画，不吞）', () => {
    const data = seriesOf(chartOption(comp({ type: 'pie' }), RESULT) as Record<string, unknown>).data as {
      name: string
      value: number
    }[]
    expect(data.map((d) => d.value)).toEqual([600, 900, 300, 0])
    expect(data.map((d) => d.name)).toEqual(['华东', '华南', '华北', '西北'])
  })

  it('散点：X/Y 取前两个度量，维度名进数据项（tooltip 靠它）', () => {
    const option = chartOption(comp({ type: 'scatter' }), RESULT) as Record<string, unknown>
    const data = seriesOf(option).data as { value: number[]; name: string }[]
    expect(data.map((d) => d.value)).toEqual([[600, 3], [900, 2], [300, 1], [0, 0]])
    expect(data.map((d) => d.name)).toEqual(['华东', '华南', '华北', '西北'])
    expect((option.xAxis as Record<string, unknown>).type).toBe('value')
    expect((option.yAxis as Record<string, unknown>).name).toBe('记录数')
  })
})

describe('chartOption：堆叠与百分比', () => {
  it('堆叠柱：全部度量同一个栈（协议不开放栈名）', () => {
    const series = chartOption(comp({ type: 'stack_bar' }), RESULT).series as Series[]
    expect(series.map((s) => s.stack)).toEqual(['total', 'total'])
    expect(series.map((s) => s.type)).toEqual(['bar', 'bar'])
  })

  it('百分比堆叠：每个类目加起来是 100（轴上是百分比）；分母为 0 的类目是 0 而不是 NaN', () => {
    const option = chartOption(comp({ type: 'percent_bar' }), RESULT) as Record<string, unknown>
    const series = option.series as Series[]
    for (let i = 0; i < RESULT.rows!.length; i += 1) {
      const sum = series.reduce((s, ser) => s + toNum(valueAt(ser.data, i)), 0)
      expect(Number.isNaN(sum), `第 ${i} 行算出 NaN`).toBe(false)
      // 西北那一行两个度量都是 0 → 分母 0，整行保持 0
      expect(sum, `第 ${i} 行的占比加起来不是 100`).toBeCloseTo(i === 3 ? 0 : 100, 6)
    }
    expect(series.map((s) => s.stack)).toEqual(['total', 'total'])
    // 乘 100 是为了配这个轴标签（喂 0..1 会把 50% 显示成「0.5%」），轴上限钉在 100
    expect(option.yAxis).toMatchObject({ max: 100, axisLabel: { formatter: '{value}%' } })
  })

  it('堆叠/百分比不读 series（协议里 series 只归组合型那一族七个读）', () => {
    for (const type of ['stack_bar', 'percent_bar'] as const) {
      const s = seriesOf(chartOption(comp({ type, series: [{ kind: 'line' }] }), RESULT) as Record<string, unknown>)
      expect(s.type, `${type} 被 series 带跑了`).toBe('bar')
      expect(s.stack).toBe('total')
    }
  })
})

describe('chartOption：双轴组合', () => {
  it('缺省：第 1 个度量柱/左轴，其余线/右轴', () => {
    const option = chartOption(comp({ type: 'combo' }), RESULT) as Record<string, unknown>
    const series = option.series as Series[]
    expect(series.map((s) => [s.name, s.type, s.yAxisIndex])).toEqual([
      ['销售金额合计', 'bar', 0],
      ['记录数', 'line', 1],
    ])
    expect((option.yAxis as unknown[]).length).toBe(2)
  })

  it('显式写 series 就按写的来；全挂左轴时只留一根轴', () => {
    const option = chartOption(
      comp({ type: 'combo', series: [{ kind: 'line', axis: 'left' }, { kind: 'bar', axis: 'left' }] }),
      RESULT,
    ) as Record<string, unknown>
    const series = option.series as Series[]
    expect(series.map((s) => s.type)).toEqual(['line', 'bar'])
    // 没有系列挂右轴就不建第二根轴（多一根空轴白占一块地方）
    expect(series.every((s) => s.yAxisIndex === undefined)).toBe(true)
    expect(Array.isArray(option.yAxis)).toBe(false)
  })

  it('🔴 组合型只有**一个**度量时画成曲线（用户 2026-10-17：一个指标照样可以绘制曲线）', () => {
    const ONE = {
      ok: true as const,
      columns: [
        { name: '月份', role: 'dimension' as const },
        { name: '客单价', role: 'measure' as const },
      ],
      rows: [['1月', 400], ['2月', 386], ['3月', 413]],
      rowCount: 3,
    }
    const option = chartOption(comp({ type: 'combo' }, undefined, [{ col: '客单价', template: '#,##0 元' }]), ONE) as Record<string, unknown>
    const series = seriesOf(option) as unknown as { type: string; smooth?: boolean; symbol?: string }
    // 参考报表那张「客单价走势」：一条平滑曲线（不是柱），也不是柱+线两份重复的数
    expect(series.type).toBe('line')
    expect(series.smooth).toBe(true)
    expect(series.symbol).toBe('circle')
    // 单指标只有一个轴：不凭空长出一根右轴
    expect(Array.isArray(option.yAxis)).toBe(false)
    // 单指标的组合型：左轴名「度量名(单位)」（没有右轴；原生轴名贴在绘图区左缘）
    const y = option.yAxis as { name?: string; nameTextStyle?: { align?: string } }
    expect(y.name).toBe('客单价(元)')
    expect(y.nameTextStyle?.align).toBe('right')
  })

  it('series 写超了不炸（校验会拦；渲染这边取到 undefined 就按缺省）', () => {
    const series = chartOption(comp({ type: 'combo', series: [{ kind: 'area' }, {}] }), RESULT)
      .series as Series[]
    expect((series[0].areaStyle as { color?: { type?: string } })?.color?.type).toBe('linear')
    expect(series[1].type).toBe('line')
  })
})

describe('chartOption：「显示折线」那六个（柱族各自的组合版）', () => {
  /** 柱型 ⇄ 它的组合型，与 `MIXED_PAIRS` 同一张表（`combo` 不在这里：它本来就在各张表里）。 */
  const PAIRS: [ReportChartType, ReportChartType][] = [
    ['h_bar', 'h_combo'],
    ['stack_bar', 'stack_combo'],
    ['h_stack_bar', 'h_stack_combo'],
    ['percent_bar', 'percent_combo'],
    ['h_percent_bar', 'h_percent_combo'],
    ['pictorial_bar', 'pictorial_combo'],
  ]
  /** 类目轴坐在 Y 上 = 横向那几种（非横向时 Y 是数值轴，或是一对数值轴） */
  const catOnY = (o: Record<string, unknown>) => (o.yAxis as Record<string, unknown>)?.type === 'category'

  it('形状按基型判：柱那一条与基型逐项相同（否则会静默画成一根普通柱）', () => {
    for (const [base, mixed] of PAIRS) {
      const bo = chartOption(comp({ type: base }), RESULT) as Record<string, unknown>
      const mo = chartOption(comp({ type: mixed }), RESULT) as Record<string, unknown>
      const b = seriesOf(bo)
      const m = seriesOf(mo)
      expect(m.type, `${mixed} 的柱没长成 ${base} 的样子`).toBe(b.type)
      expect(m.stack, `${mixed} 的柱没跟着 ${base} 堆叠`).toBe(b.stack)
      expect(catOnY(mo), `${mixed} 的轴方向与 ${base} 不一致（横向丢了）`).toBe(catOnY(bo))
      // 百分比那两种折过占比：柱上第 1 个数不一样就说明形状没跟过来
      expect(valueAt(m.data, 0), `${mixed} 的柱没跟着 ${base} 折算`).toBe(valueAt(b.data, 0))
    }
  })

  it('**折线不进柱子的栈**：`stack` 按类目轴分组，挂到另一根数值轴上照样会叠', () => {
    // 这一条是拿真机踩出来的（比对 `getDataURL()` 才看出画面变了）：给折线也写 `stack:'total'`
    // 时 ECharts 仍把它叠到柱子上——线的位置变成「柱 + 线」，右轴刻度跟着涨，画面看着完全正常。
    // 读者以为线画的是那个指标，其实画的是两者之和，属于本仓最贵的那类静默错数。
    for (const [, mixed] of PAIRS) {
      const series = chartOption(comp({ type: mixed }), RESULT).series as Series[]
      const line = series[1]
      expect(line.type, `${mixed} 的第 2 条不是线`).toBe('line')
      expect(line.stack, `${mixed} 把折线叠进了柱子的栈`).toBeUndefined()
      // 象形那套符号配置也不能漏到线上（`symbol:'rect'` + `symbolRepeat` 会在线上画一串方块）。
      // ⚠️ 2026-10-17 起折线自己带一颗**圆点**（白底彩环，见 `report-chart` 那一段），
      // 所以这里判的不是「有没有 symbol」，而是「是不是象形那一套」。
      expect(line.symbol, `${mixed} 给折线塞了象形的符号配置`).not.toBe('rect')
      expect(line.symbolRepeat, `${mixed} 给折线塞了象形的重复配置`).toBeUndefined()
    }
  })

  it('横向那三种：两根数值轴都在 X 上，第二条画在顶上', () => {
    for (const type of ['h_combo', 'h_stack_combo', 'h_percent_combo'] as const) {
      const option = chartOption(comp({ type }), RESULT) as Record<string, unknown>
      const x = option.xAxis as Record<string, unknown>[]
      // 建到 Y 上就会是「两根数值轴叠在左边」，而系列挂 `yAxisIndex` 时 ECharts 直接抛
      // `yAxis "1" not found`（上一轮就是这么红的）
      expect(Array.isArray(x), `${type} 的第二根数值轴没建在 X 上`).toBe(true)
      expect(x.map((a) => a.position ?? 'bottom'), `${type} 的第二根轴该画在顶上`).toEqual(['bottom', 'top'])
      expect((option.yAxis as Record<string, unknown>).type, `${type} 的类目轴不在 Y 上`).toBe('category')
      for (const s of option.series as Series[]) {
        expect(s.yAxisIndex, `${type} 有系列挂到了 yAxisIndex`).toBeUndefined()
      }
    }
  })
})

describe('chartOption：条件格式的逐点取色', () => {
  const RULE: ReportFormatRule = {
    col: '销售金额合计',
    kind: 'threshold',
    steps: [{ gte: 500, tone: 'good' }],
    else: 'bad',
  }
  const T = REPORT_THEMES.business

  it('柱子上逐点染色，命中档给好色、没命中给 else', () => {
    const data = seriesOf(chartOption(comp({ type: 'bar' }, [RULE]), RESULT, T) as Record<string, unknown>)
      .data as { value: number; itemStyle?: { color: string } }[]
    expect(data.map((d) => d.itemStyle?.color)).toEqual([T.tone.good, T.tone.good, T.tone.bad, T.tone.bad])
    expect(data.map((d) => d.value)).toEqual([600, 900, 300, 0])
  })

  it('规则指向别的列时，这个系列一点色都不上', () => {
    const data = seriesOf(chartOption(comp({ type: 'bar' }, [RULE]), RESULT) as Record<string, unknown>, 1).data
    expect(data.every((d) => typeof d === 'number')).toBe(true)
  })

  it('折线的点按阈值染色（线仍是系列色：整条线一个色，逐点染要拆线）', () => {
    const data = seriesOf(chartOption(comp({ type: 'line' }, [RULE]), RESULT, T) as Record<string, unknown>).data
    expect(data[0]).toMatchObject({ value: 600, itemStyle: { color: T.tone.good } })
    expect(data[2]).toMatchObject({ value: 300, itemStyle: { color: T.tone.bad } })
  })

  it('pointColors 与表格取色同源：同列同值同色，列名对不上就一片不上色', () => {
    const values = RESULT.rows!.map((r) => r[1])
    const c = (col: string) => pointColors(comp({ type: 'bar' }, [RULE]), col, values, T)
    expect(c('销售金额合计')).toEqual([T.tone.good, T.tone.good, T.tone.bad, T.tone.bad])
    expect(c('不存在的列')).toEqual([undefined, undefined, undefined, undefined])
    // 没写 col 的规则（kpi 那种）在图上无从对应 → 不上色
    expect(pointColors(comp({ type: 'bar' }, [{ kind: 'sign' }]), '销售金额合计', values, T)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ])
  })
})

// ---------------------------------------------------------------------------
// 真 ECharts 里画一遍
// ---------------------------------------------------------------------------

// 注册表直接用 `echarts-runtime.ts` 那一份——**这才是重点**：漏注册的图型在本文件里也画不出来，
// 于是「屏幕上是一片空白」这件事在测试里就红了。本文件只额外补一个 SVG 渲染器：
// Canvas 那条路要 node-canvas，而这里要验的是「系列有没有被画出来」，与渲染器无关。
// ECharts 的 SSR 模式不需要 DOM（本仓没有 jsdom）。
echarts.use([SVGRenderer])

function renderSvg(option: unknown): string {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 600, height: 300 })
  chart.setOption(option as never)
  const svg = chart.renderToSVGString()
  chart.dispose()
  return svg
}

/** SVG 里的图画元素个数。坐标轴与分割线也是 `<path>`，所以这个数**不是**「系列画出来了」的证据
 *  ——下面的断言用「有系列 vs 没系列」的差分，就是为了不被轴线的 path 糊弄过去。 */
function marks(svg: string): number {
  return (svg.match(/<(path|circle|rect|polyline|polygon)\b/g) ?? []).length
}

/** 真渲染出来的**矩形**与**字**，供甘特量条的两端（`marks` 只数得出个数，量不出位置）。
 *
 *  为什么不照 `renderSvg` 那串去正则：ECharts 6 的 SVG 渲染器把矩形序列化成 `<path>`
 *  （整串里只剩背景那一个 `<rect>`），照 `d` 反解圆角路径既脆又难读。`storage.getDisplayList`
 *  是**落笔前那一层**，拿到的就是矩形本体（x / y / width），而且与 SVG 里画出来的完全一致
 *  —— 序列化器吃的就是这同一份 list。两个口径下有差的地方只有一处：轴起点那个刻度标签被
 *  ECharts 判了重叠而不画，`includeIgnore:false` 与 SVG 都不含它（`true` 才含）。
 *
 *  字体元素在 list 里是 `tspan`，但这里按 `style.text` 取（`text` / `tspan` 都是那一族）。 */
function ganttShapes(option: unknown): { rects: { x1: number; x2: number; y: number; fill: string }[]; texts: string[] } {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width: 600, height: 300 })
  chart.setOption(option as never)
  const list = chart.getZr().storage.getDisplayList(true, false) as unknown as {
    type: string
    shape?: { x: number; y: number; width: number }
    style?: { fill?: string; text?: string }
  }[]
  const rects = list
    .filter((e) => e.type === 'rect' && e.shape)
    .map((e) => {
      // 从右往左画的矩形 zrender 存的是**负宽度**，比较之前先归一化（否则 x1 会大于 x2）
      const { x, width, y } = e.shape!
      return { x1: Math.min(x, x + width), x2: Math.max(x, x + width), y, fill: String(e.style?.fill ?? '') }
    })
  const texts = list.filter((e) => typeof e.style?.text === 'string' && e.style.text !== '').map((e) => e.style!.text!)
  chart.dispose()
  return { rects, texts }
}

/** 每种图型画出来比「同一份 option 去掉系列」多几个图元。调试用：`SHOW=1 vitest run ...`。 */
function drawnDelta(type: ReportChartType): { drawn: number; blank: number } {
  const option = chartOption(comp({ type }), fixtureFor(type)) as Record<string, unknown>
  const drawn = marks(renderSvg(option))
  const blank = marks(renderSvg({ ...option, series: [] }))
  if (process.env.SHOW) console.log(`  ${type}: ${drawn}/${blank} → +${drawn - blank}`)
  return { drawn, blank }
}

describe('真 ECharts 里画一遍', () => {
  it(`全部 ${ALL_TYPES.length} 种都把系列画出来了（不是只剩坐标轴）`, () => {
    const thin: string[] = []
    for (const type of ALL_TYPES) {
      const { drawn, blank } = drawnDelta(type)
      expect(drawn, `${type} 与「没有系列」画出来一样多 → 系列没画出来`).toBeGreaterThan(blank)
      // 实测（echarts 6 + SVG 渲染器 + 2 维 5 度量 4 行）：最厚的是象形柱 +116，最薄的是热力图 +4
      // （它只多出 8 个格子，还得扣掉 visualMap 那条色阶本来就在画的图元）。3 这个下限留了一格余量，
      // 它拦的是「只画出一个点/一条线」那种退化，不是「画得不够好看」
      if (drawn - blank < 3) thin.push(`${type} 只多出 ${drawn - blank} 个图元`)
    }
    expect(thin, '画出来了，但太薄（可能退化了）').toEqual([])
  })

  it('参考线与缩放条真的画出来了（组件漏注册时这里才会红）', () => {
    // **不能只断言「没报错」**：`MarkLineComponent` / `DataZoomComponent` 没 use 的时候，
    // ECharts 是**静默忽略**的 —— option 完全正确、屏幕上什么都没有、控制台一个字都不打。
    // 所以比图元数：一条虚线 + 一条滑块都是实打实的 `<path>` / `<rect>`
    const base = marks(renderSvg(chartOption(comp({ type: 'bar' }), RICH)))
    const ref = marks(renderSvg(chartOption(comp({ type: 'bar', style: { refLine: { kind: 'avg' } } }), RICH)))
    expect(ref, '参考线没落笔（MarkLineComponent 漏注册？）').toBeGreaterThan(base)
    const zoom = marks(renderSvg(chartOption(comp({ type: 'bar', style: { zoom: true } }), RICH)))
    expect(zoom, '缩放条没落笔（DataZoomComponent 漏注册？）').toBeGreaterThan(base)
  })

  it('日历与矩阵的坐标系真画得出来（组件漏注册时是静默的一片空白）', () => {
    // 这两个坐标系与 `GridComponent` 平级，走的是 `echarts.use` 那份名单（`echarts-runtime.ts`）。
    // 漏注册**不报错**：option 完全正确、图上什么都没有——所以比图元数，不看有没有抛异常
    const plain = marks(renderSvg(chartOption(comp({ type: 'heatmap' }), RICH)))
    const withCal = marks(renderSvg(chartOption(comp({ type: 'calendar' }), DATED)))
    const withMatrix = marks(renderSvg(chartOption(comp({ type: 'matrix' }), RICH)))
    expect(withCal, '日历一个图元都没多（CalendarComponent 漏注册？）').toBeGreaterThan(plain)
    expect(withMatrix, '矩阵一个图元都没多（MatrixComponent 漏注册？）').toBeGreaterThan(plain)
  })

  it('日历画出来的星期/月份名就是传进去的那一种（印在 SVG 上的字）', () => {
    // 上面那条钉的是 option 的形状，这条钉的是「那两圈字真的到了纸上」——`nameMap` 写错了键名
    // （`dayLabel` 写成 `dayLabels`）时 option 看着还是对的，图上也还是中文，因为 ECharts 会用
    // 自己的内置那一份兜底。所以必须看画出来的字
    const texts = (lang: string) => {
      const svg = renderSvg(chartOption(comp({ type: 'calendar' }), DATED, undefined, lang))
      return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1])
    }
    const zh = texts('zh-CN')
    expect(zh).toContain('1月')
    expect(zh).toContain('日')
    const en = texts('en-US')
    expect(en).toContain('Jan')
    expect(en, '英文下还印着中文月份 → 名字没落到 nameMap 上（ECharts 拿内置的兜底了）').not.toContain('1月')
  })

  it('色阶三族的数值标签印的是**那一格的值**（`{c}` 会把整个数据项打出来）', () => {
    // 这条是拿真渲染钉 `{@[n]}` 与 `{c}` 的差别：数据项是数组时 `{c}` 求值成
    // 「华东,家具,120」这种串。它不报错、只是印错——所以必须看画出来的字
    const cases: [ReportChartType, Filled, string][] = [
      ['heatmap', RICH, '华东,家具,120'],
      ['matrix', RICH, '华东,家具,120'],
      ['calendar', DATED, '2026-01-05,120'],
    ]
    for (const [type, result, wrong] of cases) {
      const svg = renderSvg(chartOption(comp({ type, style: { numbers: true } }), result))
      const texts = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1])
      expect(texts, `${type} 的标签印成了整个数据项`).not.toContain(wrong)
      expect(texts, `${type} 的标签没印出那一格的值`).toContain('120')
    }
  })
})

describe('chartOption：新增图型的「读的是哪几列」', () => {
  // 这一组是这次扩图型最要紧的一类错：**画得出来、但读错了列**。
  // 单看截图看不出来（图很漂亮），所以按列名逐条钉死。
  const DIMS = RICH.columns.filter((c) => c.role === 'dimension').map((c) => c.name)
  const MEAS = RICH.columns.filter((c) => c.role === 'measure').map((c) => c.name)
  const col = (name: string) => RICH.columns.findIndex((c) => c.name === name)
  const values = (name: string) => RICH.rows.map((r) => r[col(name)])
  /** 第 r 行、列名 name 那一格的**数字**（这几列都是度量，读出来必是数字；维度列走 `col` 取下标）。 */
  const cell = (r: number, name: string) => Number(RICH.rows[r][col(name)])

  it('横向柱：类目搬到 Y 轴、数值搬到 X 轴（不是只把柱子转个向）', () => {
    const option = chartOption(comp({ type: 'h_bar' }), RICH) as Record<string, unknown>
    expect((option.xAxis as Record<string, unknown>).type).toBe('value')
    expect((option.yAxis as Record<string, unknown>).type).toBe('category')
    expect((option.yAxis as Record<string, unknown>).data).toEqual(['华东', '华东', '华南', '华南'])
  })

  it('纵向柱：类目在 X、数值在 Y（横向那几种不能把这个也带歪）', () => {
    const option = chartOption(comp({ type: 'bar' }), RICH) as Record<string, unknown>
    expect((option.xAxis as Record<string, unknown>).type).toBe('category')
    expect((option.yAxis as Record<string, unknown>).type).toBe('value')
  })

  it('阶梯线：不是平滑线，且真的带 step', () => {
    const s = seriesOf(chartOption(comp({ type: 'step_line' }), RICH) as Record<string, unknown>)
    expect(s).toMatchObject({ type: 'line', smooth: false, step: 'middle' })
  })

  it('折线/面积仍然平滑（阶梯那个开关不能顺手把这两种也关了）', () => {
    for (const type of ['line', 'area'] as const) {
      expect(seriesOf(chartOption(comp({ type }), RICH) as Record<string, unknown>).smooth, type).toBe(true)
    }
  })

  it('象形柱：裁剪基准是全图最大的一根，不是每根各铺满', () => {
    const s = seriesOf(chartOption(comp({ type: 'pictorial_bar' }), RICH) as Record<string, unknown>)
    expect(s.type).toBe('pictorialBar')
    // 最大的一根 = 第 1 行的「最高」= 150
    expect(s.symbolBoundingData).toBe(150)
    expect(s.symbolRepeat).toBe('fixed')
  })

  it('漏斗/仪表都只吃第 1 个度量（漏斗一瓣一个数、仪表只有一个数）', () => {
    const f = seriesOf(chartOption(comp({ type: 'funnel' }), RICH) as Record<string, unknown>)
    expect((f.data as { value: number }[]).map((d) => d.value)).toEqual(values(MEAS[0]))
    const g = seriesOf(chartOption(comp({ type: 'gauge' }), RICH) as Record<string, unknown>)
    expect((g.data as { value: number }[])[0].value).toBe(RICH.rows![0][col(MEAS[0])])
  })

  it('仪表盘的刻度上限抬到 1/2/5×10ⁿ 的下一档（120 → 200）', () => {
    const g = seriesOf(chartOption(comp({ type: 'gauge' }), RICH) as Record<string, unknown>)
    expect(g.max).toBe(200)
  })

  it('热力图：两个维度当两轴（不是拿度量当轴），点按 [x, y, 值]', () => {
    const option = chartOption(comp({ type: 'heatmap' }), RICH) as Record<string, unknown>
    // 类目按**首次出现**的顺序去重：区域 4 行 2 值、品类 4 行 2 值
    expect((option.xAxis as Record<string, unknown>).data).toEqual(['华东', '华南'])
    expect((option.yAxis as Record<string, unknown>).data).toEqual(['家具', '办公'])
    const pts = seriesOf(option).data as [string, string, number][]
    expect(pts[0]).toEqual(['华东', '家具', RICH.rows![0][col(MEAS[0])]])
    // 色一列一个值：点数 == 行数（同名格不去重，ECharts 让后一个盖住前一个）
    expect(pts.length).toBe(RICH.rows!.length)
  })

  it('日历：日期列落到格子上，认不出的行直接不画', () => {
    const option = chartOption(comp({ type: 'calendar' }), DATED) as Record<string, unknown>
    expect(seriesOf(option).coordinateSystem).toBe('calendar')
    // 三种写法都认（补零的、不补零的、纯数字的）；末尾两行一个空串一个中文月份，都得丢
    expect(seriesOf(option).data).toEqual([
      ['2026-01-05', 120],
      ['2026-01-06', 90],
      ['2026-01-09', 60],
      ['2026-01-20', 200],
      ['2026-02-03', 30],
    ])
  })

  it('日历：画布范围取**数据自己的跨度**，不是数据所在的那一整年', () => {
    const cal = (result: Filled) =>
      (chartOption(comp({ type: 'calendar' }), result) as Record<string, unknown>).calendar as Record<string, unknown>
    // 一个多月的日报就画一个多月：给整年的话大半张图是空格子
    expect(cal(DATED).range).toEqual(['2026-01-05', '2026-02-03'])
    // 只有一天 → 给那个月（一天的跨度铺不出格子）
    const oneDay: Filled = { ok: true, columns: DATED.columns, rows: [['2026-03-08', 5]] }
    expect(cal(oneDay).range).toBe('2026-03')
    // 一格日期都认不出来 → 退回当年，画的是一张空日历（既不抛错、也不退回柱状图）
    const noDay: Filled = { ok: true, columns: DATED.columns, rows: [['一月', 5]] }
    expect(cal(noDay).range).toBe(String(new Date().getFullYear()))
  })

  it('日历：星期/月份名按**入参的语言**写死，不看读者的浏览器语言', () => {
    // ECharts 那两圈字默认跟随 `document.documentElement.lang`（`core/locale.js` 在**模块加载时**
    // 就定死了），产物是发给别人看的：作者用中文、读者的浏览器是英文，日历就该印英文。
    // 所以由我们按调用方给的语言逐字给全（`calNames`），这两个数组就是那条约定的形状。
    const cal = (lang: string) =>
      (chartOption(comp({ type: 'calendar' }), DATED, undefined, lang) as Record<string, unknown>).calendar as Record<
        string,
        Record<string, unknown>
      >
    const zh = cal('zh-CN')
    expect(zh.dayLabel.nameMap).toEqual(['日', '一', '二', '三', '四', '五', '六'])
    expect(zh.monthLabel.nameMap).toEqual(['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'])
    // 中文习惯周一开头（与产物筛选栏那条 `weekStart` 同一判据）；`firstDay` 只换列的先后
    expect(zh.dayLabel.firstDay).toBe(1)
    const en = cal('en-US')
    expect(en.dayLabel.nameMap).toEqual(['S', 'M', 'T', 'W', 'T', 'F', 'S'])
    expect(en.monthLabel.nameMap).toEqual(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'])
    expect(en.dayLabel.firstDay).toBe(0)
  })

  it('语言只喂给日历一处：其余 44 种图型的 option 与入参语言无关', () => {
    // 这条拦的是「后来往别的图型里塞了内置文案」——那种泄漏在中文下永远看不出来
    const drift = ALL_TYPES.filter(
      (type) =>
        type !== 'calendar' &&
        JSON.stringify(chartOption(comp({ type }), RICH, undefined, 'en-US')) !==
          JSON.stringify(chartOption(comp({ type }), RICH, undefined, 'zh-CN')),
    )
    expect(drift, '这些图型的 option 跟着语言变了——语言本该只落在日历的格子上').toEqual([])
  })

  it('矩阵：两个维度当两轴，且表头**必须**显式 show（缺省是不画的）', () => {
    const option = chartOption(comp({ type: 'matrix' }), RICH) as Record<string, unknown>
    const m = option.matrix as Record<string, Record<string, unknown>>
    // 类目按首次出现去重，与热力图同一条规矩
    expect(m.x.data).toEqual(['华东', '华南'])
    expect(m.y.data).toEqual(['家具', '办公'])
    // 少了这两个 show 就是一张没有标签的色块图（option 完全正确、ECharts 一声不吭）
    expect(m.x.show).toBe(true)
    expect(m.y.show).toBe(true)
    const pts = seriesOf(option).data as [string, string, number][]
    expect(pts[0]).toEqual(['华东', '家具', cell(0, MEAS[0])])
    expect(pts.length).toBe(RICH.rows!.length)
  })

  it('色阶三族共用同一条色阶：范围取数据自己的最大最小，不是从 0 起', () => {
    const cases: [ReportChartType, Filled][] = [
      ['heatmap', RICH],
      ['matrix', RICH],
      ['calendar', DATED],
    ]
    for (const [type, result] of cases) {
      const option = chartOption(comp({ type }), result) as Record<string, unknown>
      const vm = option.visualMap as Record<string, unknown>
      const vals = (seriesOf(option).data as unknown[][]).map((d) => Number(d[d.length - 1]))
      expect(vm.min, `${type} 的色阶下限`).toBe(Math.min(...vals))
      expect(vm.max, `${type} 的色阶上限`).toBe(Math.max(...vals))
      // 日历那份里那两条 999 是**认不出日期**的行：它们若被算进色阶，上限就成了 999
      expect(vm.inRange).toEqual({
        color: [REPORT_THEMES.business.scale[0], REPORT_THEMES.business.ec.palette[0]],
      })
    }
  })

  it('桑基/关系图/和弦共用一份节点表：两端名字合并，值取第 1 个度量', () => {
    for (const type of ['sankey', 'graph', 'chord'] as const) {
      const option = chartOption(comp({ type }), RICH) as Record<string, unknown>
      const s = seriesOf(option)
      expect((s.data as { name: string }[]).map((d) => d.name), type).toEqual(['华东', '家具', '办公', '华南'])
      expect(s.links, type).toEqual([
        { source: '华东', target: '家具', value: values(MEAS[0])[0] },
        { source: '华东', target: '办公', value: values(MEAS[0])[1] },
        { source: '华南', target: '家具', value: values(MEAS[0])[2] },
        { source: '华南', target: '办公', value: values(MEAS[0])[3] },
      ])
    }
  })

  it('流向图把负值夹成 0（负的流量在几何上没有位置）', () => {
    const neg: DatasetQueryResult = {
      ...RICH,
      rows: [['A', 'B', -5], ['A', 'C', 10]],
    }
    const s = seriesOf(chartOption(comp({ type: 'sankey' }), neg) as Record<string, unknown>)
    expect((s.links as { value: number }[]).map((l) => l.value)).toEqual([0, 10])
  })

  it('K 线：四个度量按位读作 开/收/低/高，多给的列切掉', () => {
    const s = seriesOf(chartOption(comp({ type: 'candlestick' }), RICH) as Record<string, unknown>)
    expect(s.type).toBe('candlestick')
    // 6 列度量里只取前 4（开盘/收盘/最低/最高）；「成交量」不进数据
    expect(s.data).toEqual(RICH.rows!.map((r) => r.slice(col(MEAS[0]), col(MEAS[0]) + 4)))
    expect((s.data as unknown[])[0]).toHaveLength(4)
  })

  it('K 线是红涨绿跌（阳线取 tone.bad 那个红，名字看着反）', () => {
    const T = REPORT_THEMES.business
    const s = seriesOf(chartOption(comp({ type: 'candlestick' }), RICH, T) as Record<string, unknown>)
    expect(s.itemStyle).toMatchObject({ color: T.tone.bad, color0: T.tone.good })
    expect(T.tone.bad).not.toBe(T.tone.good)
  })

  it('箱线：五个度量按位读作 最小/下四分位/中位/上四分位/最大', () => {
    const s = seriesOf(chartOption(comp({ type: 'boxplot' }), RICH) as Record<string, unknown>)
    expect(s.type).toBe('boxplot')
    expect((s.data as unknown[])[0]).toHaveLength(5)
    expect((s.data as number[][])[0]).toEqual(RICH.rows![0].slice(col(MEAS[0]), col(MEAS[0]) + 5) as number[])
  })

  it('雷达/平行坐标：一根轴一个度量（不是一行一根轴）', () => {
    const r = chartOption(comp({ type: 'radar' }), RICH) as Record<string, unknown>
    expect((r.radar as { indicator: { name: string }[] }).indicator.map((i) => i.name)).toEqual(MEAS)
    expect((seriesOf(r).data as unknown[]).length).toBe(RICH.rows!.length)

    const p = chartOption(comp({ type: 'parallel' }), RICH) as Record<string, unknown>
    expect((p.parallelAxis as { name: string }[]).map((a) => a.name)).toEqual(MEAS)
    expect((seriesOf(p).data as unknown[]).length).toBe(RICH.rows!.length)
  })

  it('矩形树图/旭日：第 1 维度当父、第 2 维度当子，父的值是子的和', () => {
    // 品类是第 2 个**维度列**（下标 1），不是度量——别拿「家具」去 columns 里找（那是取值）
    for (const type of ['treemap', 'sunburst'] as const) {
      const s = seriesOf(chartOption(comp({ type }), RICH) as Record<string, unknown>)
      const nodes = s.data as { name: string; value: number; children: { name: string; value: number }[] }[]
      expect(nodes.map((n) => n.name), type).toEqual(['华东', '华南'])
      expect(nodes[0].children.map((c) => c.name), type).toEqual(['家具', '办公'])
      expect(nodes[0].value, type).toBe(cell(0, MEAS[0]) + cell(1, MEAS[0]))
      expect(nodes[0].children[0].value, type).toBe(cell(0, MEAS[0]))
    }
  })

  it('树图把平的父节点挂到一个根底下（它只要一个根）', () => {
    const s = seriesOf(chartOption(comp({ type: 'tree' }), RICH) as Record<string, unknown>)
    const root = (s.data as { name: string; children: unknown[] }[])[0]
    expect(root.children).toHaveLength(2)
    // 根的名字用第 1 个维度的**列名**（「区域」），不是第一行的取值
    expect(root.name).toBe(DIMS[0])
    // 报表里的图是「一次看全」的：点一下缩回去反而像坏了
    expect(s.expandAndCollapse).toBe(false)
  })

  it('极坐标柱：类目绕圈（angleAxis）、度量往外长（radiusAxis）', () => {
    const option = chartOption(comp({ type: 'polar_stack_bar' }), RICH) as Record<string, unknown>
    expect((option.angleAxis as Record<string, unknown>).type).toBe('category')
    expect((option.radarAxis as unknown)).toBeUndefined()
    expect(option.polar).toBeTruthy()
    const series = option.series as Series[]
    expect(series.every((s) => s.coordinateSystem === 'polar' && s.stack === 'total')).toBe(true)
    expect(series[0].data).toEqual(values(MEAS[0]))
  })

  it('主题河流：数据项是 [时间, 数值, 名称]，时间取第 1 维度、色带取第 2 维度', () => {
    const option = chartOption(comp({ type: 'theme_river' }), RICH) as Record<string, unknown>
    expect((option.singleAxis as Record<string, unknown>).data).toEqual(['华东', '华南'])
    const data = seriesOf(option).data as unknown[][]
    // 这个顺序是 ECharts 定死的（ThemeRiverSeries 的 encode: single→0 / value→1 / itemName→2），
    // 而且**第 3 位不能是 undefined**（取数时会直接把那一项滤掉，图就少一条色带）
    expect(data[0]).toEqual(['华东', RICH.rows![0][col(MEAS[0])], '家具'])
    expect(data).toHaveLength(RICH.rows!.length)
    // 一个维度时第 3 位退回空串而不是 undefined（否则整份数据被 ECharts 滤空）
    const noDim2: DatasetQueryResult = { ok: true, columns: [RICH.columns[0], RICH.columns[2]], rows: [['华东', 120]] }
    const one = seriesOf(chartOption(comp({ type: 'theme_river' }), noDim2) as Record<string, unknown>)
    expect((one.data as unknown[][])[0][2]).toBe('')
  })

  it('气泡：第三个度量折算成直径，且都落在 8..30 之间（同值时不给 Infinity）', () => {
    const s = seriesOf(chartOption(comp({ type: 'bubble' }), RICH) as Record<string, unknown>)
    const sizes = (s.data as { symbolSize: number }[]).map((d) => d.symbolSize)
    expect(sizes).toHaveLength(RICH.rows!.length)
    for (const v of sizes) {
      expect(Number.isFinite(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(8)
      expect(v).toBeLessThanOrEqual(30)
    }
    // 最小的一行拿 8、最大的一行拿 30
    expect(Math.min(...sizes)).toBe(8)
    expect(Math.max(...sizes)).toBe(30)
  })

  it('气泡那一列的三个度量同值时给中间的直径（不是 NaN / Infinity）', () => {
    const flat: DatasetQueryResult = { ...RICH, rows: [['A', 'B', 1, 2, 5], ['A', 'C', 3, 4, 5]] }
    const s = seriesOf(chartOption(comp({ type: 'bubble' }), flat) as Record<string, unknown>)
    expect((s.data as { symbolSize: number }[]).map((d) => d.symbolSize)).toEqual([16, 16])
  })

  it('玫瑰/实心饼与圆环饼只有半径不同（不是换了个图型）', () => {
    const radius = (type: ReportChartType) =>
      seriesOf(chartOption(comp({ type }), RICH) as Record<string, unknown>).radius
    expect(radius('pie')).toEqual(['40%', '68%'])
    expect(radius('pie_plain')).toBe('62%')
    expect(radius('rose')).toEqual(['15%', '70%'])
    expect(seriesOf(chartOption(comp({ type: 'rose' }), RICH) as Record<string, unknown>).roseType).toBe('radius')
    expect(seriesOf(chartOption(comp({ type: 'pie_plain' }), RICH) as Record<string, unknown>).roseType).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// 甘特：ECharts 没有甘特系列，用两条纯数据堆叠条凑出「一条 [开始, 结束] 的条」
// ---------------------------------------------------------------------------

describe('甘特：两条堆叠条凑出来的区间', () => {
  const opt = (type: ReportChartType, result: Filled = GANTT, style?: ReportChartStyle) =>
    chartOption(style ? comp({ type, style }) : comp({ type }), result) as Record<string, unknown>
  const seriesOf2 = (option: Record<string, unknown>) => option.series as Series[]

  it('两条堆叠横条：偏移那条透明、可见那条是「条长」，且不给图例', () => {
    const option = opt('gantt_end')
    const series = seriesOf2(option)
    expect(series.map((s) => s.type)).toEqual(['bar', 'bar'])
    expect(series.map((s) => s.stack)).toEqual(['g', 'g'])
    // 偏移条不响应鼠标、不进 tooltip：它是几何的垫底，不是一份数据
    expect(series[0]).toMatchObject({ silent: true, tooltip: { show: false }, itemStyle: { color: 'transparent' } })
    expect(series.map((s) => s.name)).toEqual(['开始', '结束'])
    // 可见的系列永远只有一条，图例是一句废话（`legend` 因此也不在 `CHART_STYLE_APPLIES` 里）；
    // 手写 JSON 硬塞一个进来也不画 —— 图例图标取的是**同下标**那条系列的颜色，偏移条那条
    // 透明色会让唯一的图例项画成一个看不见的色块
    expect(option.legend).toBeUndefined()
    expect(opt('gantt_end', GANTT, { legend: 'top' }).legend).toBeUndefined()
  })

  it('日期列走时间轴（刻度要它）+ 隐藏数值轴（几何要它），系列挂在隐藏那根上', () => {
    const axes = opt('gantt_end').xAxis as Record<string, unknown>[]
    expect(axes.map((a) => a.type)).toEqual(['time', 'value'])
    // 刻度文案自己钉死（见下面那条真渲染的注释）
    expect(axes[0].axisLabel).toMatchObject({ formatter: '{yyyy}-{MM}-{dd}' })
    expect(axes[1].show).toBe(false)
    // 两根钉的是同一对数，分工不同：一根出日期刻度、一根给系列定位
    expect(axes[0].min).toBe(axes[1].min)
    expect(axes[0].max).toBe(axes[1].max)
    // 挂错轴的症状是**一片空白**：ECharts 6 里堆叠柱在时间轴上不成立（见实现里的注释）
    for (const s of seriesOf2(opt('gantt_end'))) expect(s.xAxisIndex).toBe(1)
  })

  it('纯数字列只走一根数值轴', () => {
    const option = opt('gantt_end', RICH)
    expect((option.xAxis as Record<string, unknown>).type).toBe('value')
    expect(seriesOf2(option).map((s) => s.xAxisIndex)).toEqual([0, 0])
  })

  it('轴的两端取数据自己的「最早开始」与「最晚结束」，按 UTC 正午算', () => {
    const axis = (opt('gantt_end').xAxis as Record<string, unknown>[])[0]
    // 01-05 起、02-02 终（测试那一行的结束）；末行缺开始 → 不参与极值
    expect(axis.min).toBe(Date.UTC(2026, 0, 5, 12))
    expect(axis.max).toBe(Date.UTC(2026, 1, 2, 12))
    // 偏移条的值就是「开始」本身。按**正午**而不是零点：产物是发给别人看的，按零点算的话
    // UTC−5 的读者看到的日期会退回前一天
    expect(valueAt(seriesOf2(opt('gantt_end'))[0].data, 0)).toBe(Date.UTC(2026, 0, 5, 12))
  })

  it('三档区间各画哪一段（ECharts 把正值与负值分开叠，偏移条得跟着换边）', () => {
    const spans = (a: number, b: number) => {
      const option = opt('gantt_end', { ok: true, columns: GANTT.columns, rows: [['A', a, b]] })
      const series = seriesOf2(option)
      return { off: valueAt(series[0].data, 0), len: valueAt(series[1].data, 0), axis: option.xAxis as Record<string, number> }
    }
    // 同号（都在正侧）：偏移 = 起点、可见 = 跨度
    expect(spans(10, 30)).toMatchObject({ off: 10, len: 20 })
    // 同号（都在负侧）：两条一起翻到负侧（偏移 = 区间右端、可见 = 跨度），画出来还是 [-30,-10]
    expect(spans(-30, -10)).toMatchObject({ off: -10, len: -20 })
    // 跨零：负半边归偏移条、正半边归可见条，两段在 0 处接上
    expect(spans(-20, 30)).toMatchObject({ off: -20, len: 30 })
    // 结束早于开始照样画成 [min,max]，不夹成零长的条（夹掉等于把数据错误藏起来）
    expect(spans(30, 10)).toMatchObject({ off: 10, len: 20 })
    // 轴要把**两个端点**都算进去。跨零那行第二段是**从 0 起**画的，拿 `off + len` 反推会漏掉
    // 30，轴就成了 [-20, 10] —— 条被切掉一截还照样画，不报错
    expect(spans(-20, 30).axis).toMatchObject({ min: -20, max: 30 })
  })

  it('缺一端、或那一格认不出来的行整行 null（否则会从 0 起画一根假条）', () => {
    // 末行只有结束、没有开始
    const series = seriesOf2(opt('gantt_end'))
    expect(series[0].data[3]).toBeNull()
    expect(series[1].data[3]).toBeNull()
    // 认不出来的格子也得当空 —— 拿 `toNum` 顶替的话它给 0，就是一根从 0 起的假条
    const dirty: Filled = { ok: true, columns: GANTT.columns, rows: [['A', '不是数', 30], ['B', 10, '也不是']] }
    const series2 = seriesOf2(opt('gantt_end', dirty))
    expect(series2[0].data).toEqual([null, null])
    expect(series2[1].data).toEqual([null, null])
  })

  it('真渲染：可见条的两端就是那两个日期，偏移条正好顶到它的左端', () => {
    const { rects } = ganttShapes(opt('gantt_end'))
    // 每行一对（按 y 分行）；三行认得出日期，末行缺开始 → 整行不画
    expect(rects).toHaveLength(6)
    const fillers = rects.filter((r) => r.fill === 'transparent')
    const vis = rects.filter((r) => r.fill !== 'transparent')
    expect(fillers).toHaveLength(3)
    expect(vis).toHaveLength(3)
    const ys = [...new Set(rects.map((r) => r.y))].sort((a, b) => a - b)
    expect(ys).toHaveLength(3)
    // 自上而下就是数据的顺序（类目轴 `inverse`：第一行任务在最上面）
    const rowOf = (y: number) => ({ filler: fillers.find((r) => r.y === y)!, vis: vis.find((r) => r.y === y)! })
    const rows = ys.map(rowOf)
    for (const r of rows) {
      // 可见条接在偏移条的右端：这是「堆叠」这件事的全部内容（差一个像素就是没叠上）
      expect(Math.abs(r.vis.x1 - r.filler.x2), '可见条没接在偏移条右端').toBeLessThan(1)
    }
    // x 轴是**时间**的线性映射（不是按行号均分）：拿 01-05 → 01-08 那 3 天定标，再看 15 天后
    // 的 01-20、28 天后的 02-02。第二行与第三行在 01-20 上**共用同一条边**
    const [design, dev, test] = rows
    const perDay = (dev.vis.x1 - design.vis.x1) / 3
    const near = (got: number, want: number, what: string) =>
      expect(Math.abs(got - want), `${what}：量到 ${got.toFixed(1)}，按天算该在 ${want.toFixed(1)}`).toBeLessThan(1)
    near(design.vis.x2, design.vis.x1 + 4 * perDay, '设计 01-05 → 01-09')
    near(dev.vis.x2, design.vis.x1 + 15 * perDay, '开发终于 01-20')
    near(test.vis.x1, design.vis.x1 + 15 * perDay, '测试始于 01-20')
    near(test.vis.x2, design.vis.x1 + 28 * perDay, '测试终于 02-02')
  })

  it('真渲染：工期那一型在同一批区间上画出**逐像素相同**的一张图', () => {
    // 两份结果的区间配成同一批（见夹具的注释）。这条钉的是「工期按天换算」（时间轴的轴是毫秒），
    // 以及两种读法除了「第 2 列是什么」之外没有任何别的差别
    expect(ganttShapes(opt('gantt_duration', GANTT_DUR)).rects).toEqual(ganttShapes(opt('gantt_end')).rects)
  })

  it('真渲染：跨零的条是两段同色的条在 0 处接上（不是只剩右半边）', () => {
    const one: Filled = { ok: true, columns: GANTT.columns, rows: [['A', -20, 30]] }
    const option = opt('gantt_end', one)
    // 轴的两端就是那两个端点（不是 [-20, 10]）
    expect(option.xAxis as Record<string, number>).toMatchObject({ min: -20, max: 30 })
    const rects = ganttShapes(option).rects.sort((a, b) => a.x1 - b.x1)
    expect(rects).toHaveLength(2)
    const [left, right] = rects
    // 左半边是**区间本身**的一部分，得跟着上色：偏移条那条系列整体是透明的，光靠可见条
    // 只画得出右半边（只画一半的条看着像根正常的短条，不报错）
    expect(left.fill, '跨零的左半边还是透明的').not.toBe('transparent')
    expect(left.fill, '一根条的两半不该是两个颜色').toBe(right.fill)
    expect(Math.abs(left.x2 - right.x1), '两段没在 0 处接上').toBeLessThan(1)
  })

  it('真渲染：日期刻度印的是自己钉的写法，中英文逐字相同', () => {
    const texts = (lang: string) => ganttShapes(chartOption(comp({ type: 'gantt_end' }), GANTT, undefined, lang)).texts
    const zh = texts('zh-CN')
    // 时间刻度是 ECharts 按**模块加载时**的 locale 格式化的（`lang` 到不了这一层），所以刻度
    // 文案由我们自己钉成 `{yyyy}-{MM}-{dd}`。实测：把那个 formatter 删掉这条**照样绿** ——
    // 两种 locale 都退化成 `20:00 7 9 11` 那串（难读，但不分语言），所以真正咬住这件事的是
    // 上面那条 option 断言（模板必须在），这条验的是「印出来的字」也一致，顺带证明两边不是都空
    expect(zh).toEqual(texts('en-US'))
    expect(zh.filter((t) => /^\d{4}-\d{2}-\d{2}$/.test(t)).length, '日期刻度一个都没印出来').toBeGreaterThan(2)
  })

  it('真渲染：numbers 的标签印的是**原始单元格文本**，不是毫秒时间戳', () => {
    const texts = ganttShapes(opt('gantt_end', GANTT, { numbers: true })).texts
    // 用户表里怎么写就怎么印。时间轴上给管道 `{c}` 会把 1767… 那位数印在图上
    expect(texts).toContain('2026-01-09')
    expect(texts).toContain('2026/2/2')
    expect(texts.filter((t) => /^\d{10,}$/.test(t)), '把毫秒时间戳印上去了').toEqual([])
  })
})

// ---------------------------------------------------------------------------
// chart.style：六条旋钮各自落到 option 的哪一处
// ---------------------------------------------------------------------------

describe('chart.style：每条旋钮落在哪儿', () => {
  const opt = (type: ReportChartType, style?: ReportChartStyle, result: Filled = RICH) =>
    chartOption(style ? comp({ type, style }) : comp({ type }), result) as Record<string, unknown>
  const s0 = (type: ReportChartType, style?: ReportChartStyle) => seriesOf(opt(type, style))
  /** 只有一个度量的那份结果：单度量时柱族**本来没有图例**（auto），多度量才有 —— 要验
   *  「写了 top 就有」必须拿单度量的来试，否则验的是 auto 本来就会画的那一条 */
  const ONE: Filled = { ok: true, columns: [RESULT.columns[0], RESULT.columns[1]], rows: [['华东', 600]] }

  it('smooth：折线/面积可切直角，阶梯型怎么给都是直角', () => {
    expect(s0('line').smooth).toBe(true)
    expect(s0('line', { smooth: false }).smooth).toBe(false)
    expect(s0('area', { smooth: false }).smooth).toBe(false)
    // 两条一起给时 ECharts 画的是阶梯，那源码里就别留着 `smooth: true`（手写 JSON 绕过面板的写法）
    expect(s0('step_line', { smooth: true })).toMatchObject({ smooth: false, step: 'middle' })
    // 柱族整条不吃这个键（写了也一个键都不发）
    expect(s0('bar', { smooth: false }).smooth).toBeUndefined()
  })

  it('radius：只给柱子；`0` 与不写一模一样（否则「不写」就能被它破坏）', () => {
    // 2026-10-17 起普通柱**恒带一份 `itemStyle`**（渐变填充），所以判据从「整份 itemStyle
    // 存不存在」收窄到 `borderRadius` —— 「不写圆角」仍然是「一个字节都不多」。
    const r12 = s0('bar', { radius: 12 }).itemStyle as { borderRadius?: number; color?: unknown }
    expect(r12.borderRadius).toBe(12)
    expect((s0('combo', { radius: 8 }).itemStyle as { borderRadius?: number }).borderRadius).toBe(8)
    expect((s0('bar', { radius: 0 }).itemStyle as { borderRadius?: number }).borderRadius).toBeUndefined()
    // 折线自己那份 `itemStyle` 只管**圆点**（白底彩环，2026-10-17），圆角一个字节都不许进
    const lineStyle = s0('line', { radius: 12 })?.itemStyle as { borderRadius?: number } | undefined
    expect(lineStyle?.borderRadius).toBeUndefined()
  })

  it('柱子的**渐变填充**：普通柱才有（象形柱与堆叠柱不吃），横向柱顺着柱子生长方向渐变', () => {
    const fill = (type: Parameters<typeof s0>[0], style?: Record<string, unknown>) =>
      (s0(type, style)?.itemStyle as { color?: { type?: string; x2?: number; y2?: number; colorStops?: unknown[] } })
    const vertical = fill('bar')?.color
    expect(vertical?.type).toBe('linear')
    expect([vertical?.x2, vertical?.y2]).toEqual([0, 1])
    expect(vertical?.colorStops).toHaveLength(2)
    // 横向柱：渐变跟着 X 走（否则柱子越靠右越淡，读着像「右边那几根更弱」）
    expect([fill('h_bar')?.color?.x2, fill('h_bar')?.color?.y2]).toEqual([1, 0])
    // 堆叠柱与象形柱不吃：它们各自着色（堆叠每段会读成一根小柱子）
    expect(fill('stack_bar')?.color).toBeUndefined()
    expect(fill('pictorial_bar')?.color).toBeUndefined()
  })

  it('组合图**两侧轴名**：一个度量一根轴时就是「度量名(单位)」（参考图那一档）', () => {
    const option = chartOption(
      comp({ type: 'combo' }, undefined, [{ col: '销售金额合计', unit: '元' }, { col: '记录数', unit: '个' }]),
      RESULT,
    ) as Record<string, unknown>
    // 🔴 两个轴名交给 ECharts 原生 `name`（2026-10-17 用户第二轮：「要和红框区域的宽度
    // 一个靠左、一个靠右，就是图表区的宽度」）：`nameLocation:'end'` 把锚点放在绘图区
    // 左右缘，`nameTextStyle.align` 让左边那颗贴左、右边那颗贴右——刻度列多宽都不用自己算。
    const axes = option.yAxis as { name?: string; nameGap?: number; nameTextStyle?: { align?: string; padding?: number[] } }[]
    expect(axes.map((a) => a.name)).toEqual(['销售金额合计(元)', '记录数(个)'])
    // 左轴右对齐（文字向绘图区**外侧**伸）、右轴左对齐——「名称要在线的两端外侧，不要在线内」
    expect(axes.map((a) => a.nameTextStyle?.align)).toEqual(['right', 'left'])
    // 与下方那列刻度数字对齐：左名右缘 = 左刻度右缘、右名左缘 = 右刻度左缘（默认 8px 边距）
    expect(axes.map((a) => a.nameTextStyle?.padding)).toEqual([[0, 8, 0, 0], [0, 0, 0, 8]])
    // 名字浮在红框上缘之上（“不要在线上”），与下方图表留出 18px
    expect(axes.map((a) => a.nameGap)).toEqual([18, 18])
    // 不再画 `graphic`（那两颗锚的是卡片内容盒的角，不是绘图区的角）
    expect(option.graphic).toBeUndefined()
    // 同一列没有单位时：轴名就是度量名本身（单位那截不凭空长出来）
    const noUnit = chartOption(comp({ type: 'combo' }), RESULT) as Record<string, unknown>
    const noUnitAxes = noUnit.yAxis as { name?: string }[]
    expect(noUnitAxes.map((a) => a.name)).toEqual(['销售金额合计', '记录数'])
    // **名字里已经带着这个单位**就别再补一遍（真机上就有：列名 `销售额(元)合计` + 单位 `元`
    // 不该长成 `销售额(元)合计(元)`）。判据是「括号里那串」，不是 substring。
    const namedResult = {
      ...RESULT,
      columns: [
        { name: '区域', role: 'dimension' as const },
        { name: '销售额(元)合计', role: 'measure' as const },
        { name: '记录数', role: 'measure' as const },
      ],
    }
    const named = chartOption(
      comp({ type: 'combo' }, undefined, [{ col: '销售额(元)合计', unit: '元' }]),
      namedResult,
    ) as Record<string, unknown>
    const namedAxes = named.yAxis as { name?: string }[]
    expect(namedAxes[0]?.name).toBe('销售额(元)合计')
    // 没配单位的单轴图：轴名照旧只写「所有度量同一个单位」那一档（这里两个度量、单位不同 ⇒ 不写）
    const plain = chartOption(comp({ type: 'bar' }), RESULT) as Record<string, unknown>
    expect((plain.yAxis as { name?: string }).name).toBeUndefined()
  })

  it('legend：auto 沿用原来那一句，none 一条都不画，top/bottom 按写的摆', () => {
    // 单度量的柱本来**没有**图例（auto），只有写 top 才画出来
    expect(opt('bar', undefined, ONE).legend).toBeUndefined()
    expect(opt('bar', { legend: 'top' }, ONE).legend).toMatchObject({ top: 0 })
    // 多度量那一条 auto 本来就画在顶上，`legend:'top'` 与它同形；`none` 才拿得掉
    expect(opt('bar', undefined, RESULT).legend).toMatchObject({ top: 0 })
    expect(opt('bar', { legend: 'none' }, RESULT).legend).toBeUndefined()
    // 饼族一直画着（压在底下），`none` 是唯一能去掉它的写法
    expect(opt('pie').legend).toMatchObject({ bottom: 0 })
    expect(opt('pie', { legend: 'none' }).legend).toBeUndefined()
    // 雷达/河流是能滚的那一支：换位置时不能把 type 丢了
    expect(opt('radar').legend).toMatchObject({ type: 'scroll', bottom: 0 })
    expect(opt('radar', { legend: 'top' }).legend).toMatchObject({ type: 'scroll', top: 0 })
    expect(opt('theme_river', { legend: 'none' }).legend).toBeUndefined()
  })

  it('图例一动，留给它的那几像素也跟着动（否则顶上/底下空一条）', () => {
    const grid = (type: ReportChartType, style?: ReportChartStyle) => opt(type, style).grid as Record<string, unknown>
    expect(grid('bar').top).toBe(32)
    expect(grid('bar', { legend: 'none' }).top).toBe(12)
    const bottom = grid('bar', { legend: 'bottom' })
    expect(bottom.top).toBe(12)
    expect(bottom.bottom).toBe(24)
  })

  it('numbers：标签位置随方向与堆叠走，单位接在数后面', () => {
    const label = (type: ReportChartType, style: ReportChartStyle) => s0(type, style).label as Record<string, unknown>
    expect(label('bar', { numbers: true })).toMatchObject({ show: true, position: 'top', formatter: '{c}' })
    expect(label('h_bar', { numbers: true }).position).toBe('right')
    // 堆叠的写在段里（外面全是别人的段，写外面就找不到归属）
    expect(label('stack_bar', { numbers: true })).toMatchObject({ position: 'inside', color: '#fff' })
    expect((s0u('bar', '万元', { numbers: true }).label as Record<string, unknown>).formatter).toBe('{c}万元')
    // 百分比族画的就是百分比，格式与轴标签同一个口径
    expect(label('percent_bar', { numbers: true }).formatter).toBe('{c}%')
    expect(s0('polar_bar', { numbers: true }).label).toMatchObject({ position: 'inside', formatter: '{c}' })
    // 甘特：条是横的，标签写在右端 —— 它在**第 2 条系列**（可见条）上，偏移条那条不带标签；
    // 标签文本本身是**逐行预算好塞进数据项**的（时间轴上 `{c}` 印出来是毫秒戳），见真渲染那条
    const ganttLabel = (type: ReportChartType) => seriesOf(opt(type, { numbers: true }), 1).label as Record<string, unknown>
    expect(ganttLabel('gantt_end')).toMatchObject({ show: true, position: 'right' })
    expect(ganttLabel('gantt_duration')).toMatchObject({ show: true, position: 'right' })
    // 饼/漏斗本来只印名字，开了之后名字后面接值
    expect(opt('pie', { numbers: true }).series).toMatchObject([{ label: { formatter: '{b} {c}' } }])
    expect(s0('funnel', { numbers: true }).label).toMatchObject({ formatter: '{b} {c}' })
    // 热力图/矩阵明确关着标签，开的时候要描边（格子底从浅到深，单色的字必有一端读不出来）
    expect(s0('heatmap').label).toMatchObject({ show: false })
    expect(s0('heatmap', { numbers: true }).label).toMatchObject({ show: true, formatter: '{@[2]}', textBorderWidth: 2 })
    expect(s0('matrix', { numbers: true }).label).toMatchObject({ formatter: '{@[2]}' })
    expect(s0u('matrix', '万元', { numbers: true }).label).toMatchObject({ formatter: '{@[2]}万元' })
    // **`{@[n]}` 不是 `{c}`**：这三族的数据项是数组（`[x, y, 值]` / `[日期, 值]`），
    // `{c}` 求值出来是整个数组拼的串（「华东,一月,10万元」）。真渲染那条断言见下面
    // 「色阶族的标签印的是那一格的值」——这条只钉住源码里写的模板
    expect(seriesOf(opt('calendar', { numbers: true }, DATED)).label).toMatchObject({ formatter: '{@[1]}' })
  })

  it('zoom：缩放条缩哪根轴、以及让出的那一格', () => {
    const dz = (type: ReportChartType, style: ReportChartStyle) => opt(type, style).dataZoom as Record<string, unknown>[]
    // `showDetail` 关的是滑块自带的那两段「首尾类目名」：它们画在滑块**两端的外侧**，
    // 纵向图垂到画布外、横向图盖住最后一个刻度（真机量过，见 CHART_STYLE 那轮的屏幕验收）
    expect(opt('bar').dataZoom).toBeUndefined()
    expect(dz('bar', { zoom: true })).toEqual([{ type: 'slider', showDetail: false, xAxisIndex: 0, bottom: 0, height: 14 }])
    // 横向图缩的是 Y（类目轴在 Y 上），滑块竖在右边，让的是 grid.right
    expect(dz('h_bar', { zoom: true })).toEqual([{ type: 'slider', showDetail: false, yAxisIndex: 0, right: 0, width: 14 }])
    expect((opt('h_bar', { zoom: true }).grid as Record<string, unknown>).right).toBe(26)
    expect((opt('bar', { zoom: true }).grid as Record<string, unknown>).bottom).toBe(24)
    // 甘特也是横向的（类目轴在 Y），与横向柱同一套让位
    expect(dz('gantt_end', { zoom: true })).toEqual([{ type: 'slider', showDetail: false, yAxisIndex: 0, right: 0, width: 14 }])
    expect((opt('gantt_end', { zoom: true }).grid as Record<string, unknown>).right).toBe(26)
    // K 线/箱线也收（长类目轴正需要缩），它们与柱族同一套让位
    expect(dz('candlestick', { zoom: true })).toEqual([{ type: 'slider', showDetail: false, xAxisIndex: 0, bottom: 0, height: 14 }])
    expect(dz('boxplot', { zoom: true })).toEqual([{ type: 'slider', showDetail: false, xAxisIndex: 0, bottom: 0, height: 14 }])
  })

  it('refLine：平均线交给 ECharts 算，目标值按方向落到 x/y 上，标签一律不画', () => {
    const ml = (type: ReportChartType, style: ReportChartStyle) =>
      s0(type, style).markLine as { label: { show: boolean }; data: Record<string, unknown>[] }
    expect(s0('bar').markLine).toBeUndefined()
    expect(ml('bar', { refLine: { kind: 'avg' } }).data[0]).toEqual({ type: 'average' })
    expect(ml('bar', { refLine: { kind: 'value', value: 100 } }).data[0]).toEqual({ yAxis: 100 })
    expect(ml('h_bar', { refLine: { kind: 'value', value: 100 } }).data[0]).toEqual({ xAxis: 100 })
    // 标签必须关着：默认文案是 ECharts 内置的，而 chartOption 拿不到 locale（一开就是语言泄漏）
    expect(ml('bar', { refLine: { kind: 'avg' } }).label.show).toBe(false)
    // K 线/箱线不认它（数据项是一组数，`average` 在那里没有定义；侧校验也会拒）
    expect(s0('candlestick', { refLine: { kind: 'avg' } }).markLine).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// numberFormats：单位落在 option 的哪儿
// ---------------------------------------------------------------------------

/** 原先这一组叫「`unit` 旋钮」，挂在 `chart.style` 下。2026-09-22 那个旋钮删了，单位改成
 *  **按列挂在组件上**（`numberFormats[].unit`）——一个组件里不同度量可以有不同单位，这正是旧写法
 *  做不到的事。这一组断言与从前**逐字相同**（同一个单位给所有度量时，轴名、标签、量表的读数
 *  一字不变），多出来的是下面那条「单位不一致」。 */
describe('numberFormats：单位落在 option 的哪儿', () => {
  /** 一个数字格式都没写的那份 option（= 迁移前「没写 unit」的形状） */
  const plain = (type: ReportChartType) => chartOption(comp({ type }), RICH) as Record<string, unknown>

  it('数值轴的名字就是单位本身，散点那族接在度量名后面', () => {
    // 竖向图的左轴名 2026-10-17 起走 ECharts 原生 `name`（贴绘图区左缘，见 `yNameOption`）
    const left = optu('bar', '万元').yAxis as { name?: string; nameTextStyle?: { align?: string } }
    expect(left.name).toBe('万元')
    expect(left.nameTextStyle?.align).toBe('right')
    expect((plain('bar').yAxis as { name?: string }).name).toBeUndefined()
    // 横向时数值轴搬到 X 上，单位跟着搬
    expect((optu('h_bar', '万元').xAxis as Record<string, unknown>).name).toBe('万元')
    // 散点两根轴本来就有名字（度量名），单位接在后面
    expect((optu('scatter', '万元').xAxis as Record<string, unknown>).name).toBe('开盘(万元)')
    expect((optu('polar_bar', '万元').radiusAxis as Record<string, unknown>).name).toBe('万元')
    expect(s0u('gauge', '万元').detail).toMatchObject({ formatter: '{value}万元' })
    // 饼没有轴，单位只落在数值标签里（所以要与 numbers 一起开）
    expect(optu('pie', '万元', { numbers: true }).series).toMatchObject([{ label: { formatter: '{b} {c}万元' } }])
  })

  it('单位只写在一部分度量上时，轴名回落度量名，各系列标签带自己的那个', () => {
    // 轴名是一句话给**整根轴**的：度量之间的单位不一致，写谁的都等于替另一个说假话，
    // 所以宁可退回度量名（与散点「两根轴各叫各的」同一条取舍）
    const option = chartOption(comp({ type: 'bar', style: { numbers: true } }, undefined, [
      { col: '开盘', unit: '元' },
      { col: '收盘', unit: '万元' },
    ]), RICH)
    expect((option.yAxis as Record<string, unknown>).name).toBeUndefined()
    expect(seriesOf(option, 0).label).toMatchObject({ formatter: '{c}元' })
    expect(seriesOf(option, 1).label).toMatchObject({ formatter: '{c}万元' })
    // 没配格式的那几条度量就不带后缀（空串与不写是同一个输出）
    expect(seriesOf(option, 2).label).toMatchObject({ formatter: '{c}' })
  })
})

describe('chartOption：取不到数时的兜底', () => {
  it('没结果 / 没列 / 没图型都画得出来，不抛异常', () => {
    expect(() => chartOption({ id: 'c', type: 'chart', layout: { x: 0, y: 0, w: 1, h: 1 } })).not.toThrow()
    expect(() => chartOption(comp({ type: 'scatter' }), { ok: true })).not.toThrow()
    expect(() => chartOption(comp({ type: 'percent_bar' }), { ok: true })).not.toThrow()
    // chart 缺 type → 按柱画（协议一定给了 type，手写的 json 可能没给）
    const option = chartOption({ id: 'c', type: 'chart', layout: { x: 0, y: 0, w: 1, h: 1 } }, RESULT) as Record<
      string,
      unknown
    >
    expect(seriesOf(option).type).toBe('bar')
  })

  it('散点只有一个度量时不崩（校验会拦，手写 json 不拦）', () => {
    const one: DatasetQueryResult = {
      ok: true,
      columns: [{ name: '区域', role: 'dimension' }, { name: '销售金额合计', role: 'measure' }],
      rows: [['华东', 600]],
    }
    const s = seriesOf(chartOption(comp({ type: 'scatter' }), one) as Record<string, unknown>)
    // 只有一个度量时 X 与 Y 都落在它身上（图不好看，但不是崩溃或空白轴）
    expect(valueAt(s.data, 0)).toEqual([600, 600])
  })
})

/** 下钻的点击映射（设计见 docs/REPORT-DRILLDOWN-PLAN.md §3.5）。
 *
 *  **名单仍从 `ALL_TYPES` 来**：§3.5 那张表逐族列的是「点到的那一项是第几行」，而取值与层名
 *  全族只此一处（`rows[i][dims[0]]` + `L[j]`）。漏测一型 = 那一型点下去锁错值而没人知道——
 *  正是本仓反复吃过的那种静默失败。 */
describe('chartDrillMap：45 种图型的点击映射', () => {
  /** 行号从节点自己身上取（`params.data.sp.i`）的只有这三型，其余 42 型都是 `dataIndex` */
  const NODE_TYPES = ['treemap', 'sunburst', 'tree']

  it('逐位等于结果行第一个维度列的原值；只有层级图三型标记成节点', () => {
    for (const type of ALL_TYPES) {
      const r = fixtureFor(type)
      const map = chartDrillMap(comp({ type }), r.columns!, r.rows!)
      const want = r.rows!.map((row) => row[0])
      // 日历是唯一「数据项序 ≠ 行序」的族（下一条钉它），其余都是逐位对应
      expect(map.values, type).toEqual(type === 'calendar' ? want.filter((v) => dayOf(v)) : want)
      expect(map.node, type).toBe(NODE_TYPES.includes(type))
    }
  })

  it('日历：认不出的日期被投影掉——中间夹一个空值，下标就塌一格', () => {
    // 空值刻意**夹在中间**：放在末尾的坏行看不出去别（投影前后的尾巴本来就一样长），
    // 而这正是「照 dataIndex 直接查 rows 会锁成另一天」那条 bug 的形状
    const GAPPED: Filled = {
      ok: true,
      columns: [{ name: '日期', role: 'dimension' }, { name: '销售额', role: 'measure' }],
      rows: [
        ['2026-01-05', 120],
        ['', 999],
        ['2026-01-06', 90],
        ['一月', 999],
        ['2026-01-07', 60],
      ],
    }
    const map = chartDrillMap(comp({ type: 'calendar' }), GAPPED.columns!, GAPPED.rows!)
    expect(map.values).toEqual(['2026-01-05', '2026-01-06', '2026-01-07'])
    // 第 3 格（下标 2）是 01-07；照行号取会得到第 2 行那个日期
    expect(map.values[2]).toBe('2026-01-07')
    expect(GAPPED.rows![2][0]).toBe('2026-01-06')
  })

  it('一个维度列都没有（取数退化）→ 空表', () => {
    const NO_DIM: Filled = {
      ok: true,
      columns: [{ name: '销售额', role: 'measure' }],
      rows: [[1], [2]],
    }
    expect(chartDrillMap(comp({ type: 'bar' }), NO_DIM.columns!, NO_DIM.rows!).values).toEqual([])
  })

  it('判据是列角色而不是下标 0：度量列排在最前时也找得到那个维度', () => {
    const MEASURE_FIRST: Filled = {
      ok: true,
      columns: [{ name: '销售额', role: 'measure' }, { name: '区域', role: 'dimension' }],
      rows: [[600, '华东'], [900, '华南']],
    }
    expect(chartDrillMap(comp({ type: 'bar' }), MEASURE_FIRST.columns!, MEASURE_FIRST.rows!).values)
      .toEqual(['华东', '华南'])
  })
})

describe('{ drill: true }：只给层级图的节点盖行号', () => {
  const drilled = (type: ReportChartType) =>
    chartOption(comp({ type }), RICH, REPORT_THEMES.business, DEFAULT_LANG, { drill: true })

  /** 把 `sp` 摘掉之后要与不传这一位的输出**逐字节相同** */
  function stripSp(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(stripSp)
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([k]) => k !== 'sp')
          .map(([k, x]) => [k, stripSp(x)]),
      )
    }
    return v
  }

  it('其余 36 型一字不变——PNG / PDF / PPTX 那条路就是这么调的', () => {
    for (const type of ALL_TYPES) {
      if (type === 'treemap' || type === 'sunburst' || type === 'tree') continue
      expect(drilled(type), type).toEqual(chartOption(comp({ type }), RICH))
    }
  })

  it('三型只在节点上多一个行号：摘掉 sp 与不传逐字节相同', () => {
    for (const type of ['treemap', 'sunburst', 'tree'] as ReportChartType[]) {
      expect(stripSp(drilled(type)), type).toEqual(chartOption(comp({ type }), RICH))
      // 空判防线：真的盖上了才算（摘掉 sp 相等这条，一个都没盖上时也成立）
      expect(JSON.stringify(drilled(type)).includes('"sp"'), type).toBe(true)
    }
  })

  it('父节点盖「组里第一行」、叶子盖它自己那一行（点父节点锁它自己、点叶子锁它那一组）', () => {
    const data = seriesOf(drilled('treemap') as Record<string, unknown>).data as {
      name: string
      sp?: { i: number }
      children?: { name: string; sp?: { i: number } }[]
    }[]
    const shape = (n: { name: string; sp?: { i: number }; children?: { name: string; sp?: { i: number } }[] }) =>
      [n.name, n.sp?.i, (n.children ?? []).map((c) => [c.name, c.sp?.i])]
    // RICH 的行序：华东/家具、华东/办公、华南/家具、华南/办公
    expect(data.map(shape)).toEqual([
      ['华东', 0, [['家具', 0], ['办公', 1]]],
      ['华南', 2, [['家具', 2], ['办公', 3]]],
    ])
  })
})
