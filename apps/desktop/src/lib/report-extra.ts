/** 2026-10-13（第一百三十一轮）新加的那几种组件**取出来的数长什么样**——四个渲染面
 *  （画布 / HTML 产物 / PNG 长图 / 产物运行时那次重画）共用这一份判据。
 *
 *  **为什么单独一个模块、只放判据不放画法**：四个面的画法差别太大（DOM 串、canvas 2d、
 *  React 元素），合成一处只会揉成谁也读不懂的一团；但「排行取前几名」「进度条的分母是谁」
 *  「指标组摆几个数」这类**形状**必须只有一份——各面自己算一遍的话，加一档缺省值就要改四处，
 *  而漏掉的那一处**不报错**：屏幕上与产物里差一点点，谁也不会发现。
 *  这与 `report-component-types.ts` 那条「声明一处、画法各面」是同一条纪律。
 *
 *  ⚠️ **本模块只依赖叶子模块**（`report-format` / `report-chart` / `office-client` 的类型），
 *  **不许 import `report-cell`**：那边的 `FNS` 名单要把这里几个函数内联进产物的运行时，
 *  而 `report-cell` 反过来要 import 本模块 —— 双向就成了环，环在这个仓里炸过
 *  （见 `docs/` 里那条「lib 直 import 成环 ⇒ 整站不渲染」的记账）。
 *
 *  ⚠️ **这里每个被 `report-cell` 内联的函数都只能调「也在内联名单里的东西」**：
 *  块里的函数名打包后是压缩短名，外面拼不出来。所以下面这些函数只调 `cellTextOf` /
 *  `splitColumns` / `toNum` / `clampInt` 这几个，**一个模块级常量都不读**（常量要另外登记
 *  探针，见 `report-cell.ts` 的 `constsOf`）——缺省值一律写成函数体里的字面量。
 */
import type { ReportAlign, ReportComponent } from './office-client'
import { cellTextOf } from './report-format'
import { splitColumns, toNum, type CellValues } from './report-chart'

/** 夹一个整数：`undefined` / 认不出的取缺省，认得出的一律夹进 `[lo, hi]`。
 *
 *  **认不出与写错要分开**：`max: 0`、`cols: 99` 这种是「写了一个不成立的数」，夹进范围；
 *  而**不写**是「按缺省来」。两者在进度条上差得很远（分母 0 → 条恒空）。 */
function clampInt(v: unknown, lo: number, hi: number, dflt: number): number {
  if (v === undefined || v === null) return dflt
  const n = Math.round(toNum(v))
  return Math.min(hi, Math.max(lo, n))
}

/* ── 分隔线 ─────────────────────────────────────────────────────────────── */

export interface DividerSpec {
  dir: 'h' | 'v'
  line: 'solid' | 'dashed' | 'dotted'
  thick: number
}

/** 分隔线的形状。缺省**一条横线**：横向分隔是绝大多数用法，竖线要自己在面板上切。 */
export function dividerSpecOf(comp: ReportComponent): DividerSpec {
  const d = comp.divider ?? {}
  return {
    dir: d.dir === 'v' ? 'v' : 'h',
    line: d.line === 'dashed' || d.line === 'dotted' ? d.line : 'solid',
    thick: clampInt(d.thick, 1, 8, 1),
  }
}

/* ── 标题条 ─────────────────────────────────────────────────────────────── */

export interface HeadingSpec {
  text: string
  /** 左边那道短竖条 */
  bar: boolean
  /** 底下那条通栏细线 */
  rule: boolean
  align: ReportAlign
}

/** 标题条。缺省「左边一道主色竖条 + 左对齐」——那就是「小标题」在报表里最常见的长相；
 *  底下那条通栏细线缺省**不画**（它一画，标题就像换页了）。 */
export function headingSpecOf(comp: ReportComponent): HeadingSpec {
  const h = comp.heading ?? {}
  return {
    text: h.text ?? '',
    bar: h.bar !== false,
    rule: h.rule === true,
    align: h.align === 'center' || h.align === 'right' ? h.align : 'left',
  }
}

/* ── 进度 ───────────────────────────────────────────────────────────────── */

export interface ProgressItem {
  /** 这一条的标签（第一个维度的值）。一个维度都没有时是空串 */
  label: string
  value: number
  /** 按这一格列上的数字格式印出来的读数 */
  text: string
  /** **值 ÷ 满格**。负数与 >1 都**不夹**——读数照实印，各面自己夹「条画多长」 */
  ratio: number
}

export interface ProgressSpec {
  shape: 'bar' | 'ring'
  /** 满格值。写 0 或负数会被顶回缺省（分母 0 的条恒空，看着像坏了） */
  max: number
  /** 目标线（面板上那个「目标值」）。没写就是 `null` */
  target: number | null
  /** 一行都没有就是 `null`——各面据此出「没有匹配的行」那句话，而不是画一条 0% 的条 */
  item: ProgressItem | null
}

/** 进度：**第一行那一个度量相对于满格值**。
 *
 *  只读第一行是有意的：进度是「一个数走到哪儿了」，一条查询里给它一个维度是常态
 *  （按区域/按月份筛出一条），多行时取第一行而不是求和——求和会把「三条各 40% 的进度」
 *  画成一条 120% 的条，而那个读数是印不出来的。要汇总请另配一张指标卡。 */
export function progressSpecOf(comp: ReportComponent, result: CellValues | undefined): ProgressSpec {
  const p = comp.progress ?? {}
  const { cols, dims, measures, rows } = splitColumns(result)
  const row = rows[0] as unknown[] | undefined
  const mi = measures[0] ?? -1
  const di = dims[0]
  // `max: 0` 顶回 100：分母 0 的进度条恒空，那是「看起来坏了」而不是「数据如此」
  const rawMax = toNum(p.max)
  const max = rawMax > 0 ? rawMax : 100
  const target = typeof p.target === 'number' && Number.isFinite(p.target) ? p.target : null
  if (!row) return { shape: p.shape === 'ring' ? 'ring' : 'bar', max, target, item: null }
  const value = toNum(row[mi])
  return {
    shape: p.shape === 'ring' ? 'ring' : 'bar',
    max,
    target,
    item: {
      label: di == null ? '' : cellTextOf(comp, cols[di]?.name)(row[di]),
      value,
      text: cellTextOf(comp, cols[mi]?.name)(row[mi]),
      ratio: value / max,
    },
  }
}

/* ── 排行 ───────────────────────────────────────────────────────────────── */

export interface RankRow {
  /** 名次，**从 1 起**（不是数组下标） */
  rank: number
  /** 第一个维度的值；一个维度都没配时退成序号字串 */
  label: string
  value: number
  /** 按列上的数字格式印出来的读数 */
  text: string
  /** **绝对值** ÷ 这一榜里最大的那个绝对值。负数与正数画出一样长的条——
   *  名次已经说明了方向，条再翻个个儿只会让人读反 */
  ratio: number
}

export interface RankSpec {
  top: number
  bar: boolean
  /** 按第一个度量**从大到小**排，取前 `top` 行。一行都没有就是空数组 */
  rows: RankRow[]
}

/** 排行：按第一个度量倒序取前 N 行。
 *
 *  **排序不落盘**：`data.query` 上那个 `orderBy` 是取数时的排序（决定 `rows` 的次序、
 *  也决定超出行数上限时**截掉的是哪些行**），这里是**画之前的再排一次**——两者是两件事，
 *  所以「排行」这一档不新开一个排序字段，也不去改写 `query.orderBy`。 */
export function rankSpecOf(comp: ReportComponent, result: CellValues | undefined): RankSpec {
  const r = comp.rank ?? {}
  const { cols, dims, measures, rows } = splitColumns(result)
  const mi = measures[0] ?? -1
  const di = dims[0]
  const labelOf = cellTextOf(comp, di == null ? undefined : cols[di]?.name)
  const valueOf = cellTextOf(comp, cols[mi]?.name)
  const sorted = rows
    .map((row) => ({ row: row as unknown[], v: toNum((row as unknown[])[mi]) }))
    .sort((a, b) => b.v - a.v)
    .slice(0, clampInt(r.top, 1, 50, 8))
  // 条的尺子是**最大绝对值**，不是原始最大值：全是负数时原始最大是 -3，拿它当分母的话
  // 其余那些（-100）算出来是 33 倍，夹到 1 就成了**整榜全满**——一榜长度都一样的条等于没画。
  // 按绝对值取之后条长表示**量的大小**，方向交给名次那一列（负数与正数画出一样长的条：
  // 名次已经说明了方向，条再翻个个儿只会让人读反）。
  //
  // ⚠️ **代价要知道**：全是负数时量最大的那一行是**垫底**（名次最大），于是条从上往下是**变长**
  // 的。这是「按量画条」与「按值排名」两件固有的事各说各的话，不是排错了——真要把两列对齐，
  // 那得改成「按名次画条」（第一行恒满格），而那样条就不再表示量了。
  let widest = 0
  for (const s of sorted) widest = Math.max(widest, Math.abs(s.v))
  return {
    top: clampInt(r.top, 1, 50, 8),
    bar: r.bar !== false,
    rows: sorted.map((s, i) => ({
      rank: i + 1,
      label: di == null ? String(i + 1) : labelOf(s.row[di]),
      value: s.v,
      text: valueOf(s.row[mi]),
      ratio: widest > 0 ? Math.abs(s.v) / widest : 0,
    })),
  }
}

/* ── 指标组 ─────────────────────────────────────────────────────────────── */

export interface MetricItem {
  /** 列名（就是面板上那几栏度量的名字）。不给标签时各面不画它 */
  label: string
  text: string
  value: number
}

export interface MetricGroupSpec {
  /** 一行摆几个（1–4） */
  cols: number
  label: boolean
  /** **查询里有几个度量就摆几个**（不是固定三个）：`want.measures = 3` 只管新建时默认给几个，
   *  作者在面板上加了第四个，那一格就该摆四个——少摆一个是不出声的丢数据 */
  items: MetricItem[]
}

/** 指标组：一条查询的**每个度量**一格，取第一行（维度清空时那一行就是各度量的合计）。
 *
 *  与 `kpi` 同一个形状（`want.dims = 0`），差别只在一格摆几个数。 */
export function metricGroupSpecOf(comp: ReportComponent, result: CellValues | undefined): MetricGroupSpec {
  const g = comp.metricGroup ?? {}
  const { cols: all, measures, rows } = splitColumns(result)
  const row = rows[0] as unknown[] | undefined
  return {
    cols: clampInt(g.cols, 1, 4, 3),
    label: g.label !== false,
    items: measures.map((mi) => ({
      label: all[mi]?.name ?? '',
      text: row ? cellTextOf(comp, all[mi]?.name)(row[mi]) : '',
      value: row ? toNum(row[mi]) : 0,
    })),
  }
}

/* ── 图表 + 明细表 ──────────────────────────────────────────────────────── */

export interface ChartTableSpec {
  /** 图占几成高（20–80） */
  split: number
  /** 明细那半最多几行（1–20） */
  rows: number
}

/** 上下怎么分。图那半的**图型不在这里**——它走 `comp.chart`，与图表卡片同一个键
 *  （见 `ReportComponent.chart` 那段）。 */
export function chartTableSpecOf(comp: ReportComponent): ChartTableSpec {
  const t = comp.chartTable ?? {}
  return { split: clampInt(t.split, 20, 80, 55), rows: clampInt(t.rows, 1, 20, 5) }
}

/** 明细那半要画的那份结果：**就是把同一份结果截前 n 行**。
 *
 *  这样写而不是另造一个「小表」渲染器：表的画法（表头、数字格式、对齐、条件格式、
 *  冻列）本来就有一整套判据，第二份实现必然与真表漂。于是 `chart_table` 的两半是
 *  「图表卡片」与「表格卡片」各截一段，两条老路一个字都不用改。
 *
 *  **`rowCount` 保留原值**：它是「这条查询一共几行」，分页条与「共 N 行」那句读它；
 *  改小了会印出一个不存在的数。 */
export function chartTableResult(comp: ReportComponent, result: CellValues | undefined): CellValues | undefined {
  if (!result) return result
  const n = chartTableSpecOf(comp).rows
  const rows = result.rows ?? []
  return rows.length <= n ? result : { ...result, rows: rows.slice(0, n) }
}

/** 内联进产物运行时的名单（见本模块顶上那段说明）。顺序无关——函数声明会提升。 */
export const EXTRA_FNS = [
  clampInt,
  dividerSpecOf,
  headingSpecOf,
  progressSpecOf,
  rankSpecOf,
  metricGroupSpecOf,
  chartTableSpecOf,
  chartTableResult,
]
