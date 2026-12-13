/** 卡片渲染器内联那台机器的单测。
 *
 *  产物里那段 runtime 只能拿到**源码**（`report-cell.cellRuntimeSource()`），所以这里做的事
 *  就是产物做的事：把整段源码当普通 JS 跑一遍，再跟 TS 侧的真函数逐条对账。
 *  名字（函数靠 `Function.prototype.name`、常量靠探针）正是最容易悄悄对不上的地方——
 *  打包改名之后 `var TONES$1 = …` 这种偏差在这里会当场变成「未定义引用」或数字不一样。
 *
 *  **必须先真过一遍打包器**，不能拿 vitest 里那份源码直接跑：vitest 走的是 SSR 转换，
 *  它把跨模块引用改写成 `__vite_ssr_import_1__.pointColors`——于是 `var pointColors = …`
 *  在那边根本接不上。那是**测试这台机器**的转换，浏览器与产物都不用它（dev 那条路取下来的
 *  模块里就是裸名字，已核过）。所以这里用 esbuild 按产物的形状重新打一遍：单作用域 + 压缩。
 */
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HEAD_GAP, HEAD_SUB_GAP, HEAD_SUB_H, HEAD_TITLE_H, KPI_ARRANGE_ORDER, KPI_TIER_ORDER, SPARK, applyFrozenOffsets, cellBodyHtml, fillColWidths, fitWidths, headCellDecl, headHtml, headPxOf, headSpecOf, headWithDefault, kpiSpecOf, pivotValues, sparkPathD, sparkPoints, visibleTableValues } from './report-cell'
import { chartOption } from './report-chart'
import { CHART_TYPES as ALL_CHART_TYPES } from './report-chart-types'
import { compareTint, type CompareLabels } from './report-compare'
import { REPORT_THEMES, type ReportTheme } from './report-theme'
import type { CellValues } from './report-chart'
import type { DatasetQueryResult, ReportChartStyle, ReportCompareStyle, ReportComponent } from './office-client'

interface CellRuntime {
  cellBodyHtml: typeof cellBodyHtml
  chartOption: typeof chartOption
  /** 透视（A2）：产物那边 `stampRows` 折的是内联出去的这一份（`CELL.pivotValues`） */
  pivotValues: typeof pivotValues
}

/** esbuild 不是 client 的直接依赖（它挂在 vite 底下），所以路径得从 vite 那边要——
 *  也正因为它不是直接依赖，这里的类型自己写一份最小的，不去 import 它。 */
interface EsbuildLike {
  build(options: Record<string, unknown>): Promise<{ outputFiles: { text: string }[] }>
}

async function loadEsbuild(): Promise<EsbuildLike> {
  const req = createRequire(import.meta.url)
  const esbuildPath = createRequire(req.resolve('vite')).resolve('esbuild')
  return (await import(/* @vite-ignore */ pathToFileURL(esbuildPath).href)) as EsbuildLike
}

/** 按产物的形状打一遍：整棵依赖并成一个作用域 + 压缩，再把那段 runtime 源码跑起来。 */
async function buildRuntime(): Promise<{ run: CellRuntime; src: string }> {
  const esbuild = await loadEsbuild()
  const built = await esbuild.build({
    stdin: {
      contents: "export { cellRuntimeSource } from './report-cell'",
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
      loader: 'ts',
      sourcefile: 'entry.ts',
    },
    bundle: true,
    minify: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    logLevel: 'silent',
  })
  const mod = { exports: {} as { cellRuntimeSource: () => string } }
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function('module', 'exports', built.outputFiles[0].text)(mod, mod.exports)
  const src = mod.exports.cellRuntimeSource()
  // 内联出去的那段在产物里就是这么跑的：`<script>` 里一个 IIFE，末尾把入口挂到 `globalThis`
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const run = new Function(`${src}\nreturn globalThis.__spCell;`)() as CellRuntime
  return { run, src }
}

const BUNDLED = await buildRuntime()

const EMPTY = '（无数据）'

/** 「有列、一行不剩」那句。与 `EMPTY` 一样要**逐字**对账：两个分支写反了（把「筛空了」印成
 *  「没数据」）是这一改最可能的走样，而屏幕上那两句话读起来都通顺。 */
const NO_MATCH = '无匹配数据'

/** 第三份主题是手搓的：光拿两份内置主题，哪一处把主题写死成 `REPORT_THEMES.business`
 *  断言照样过。色板换两个极端值，「颜色确实从入参来」这件事才咬得住。 */
function customTheme(): ReportTheme {
  return { ...REPORT_THEMES.business, ec: { ...REPORT_THEMES.business.ec, palette: ['#111111', '#222222'] } }
}

const THEMES: ReportTheme[] = [REPORT_THEMES.business, REPORT_THEMES.vivid, customTheme()]

const KPI: ReportComponent = {
  id: 'k1',
  type: 'kpi',
  layout: { x: 0, y: 0, w: 3, h: 2 },
  data: { query: {} },
  format: [{ kind: 'sign' }],
}

const KPI_RESULT: DatasetQueryResult = {
  ok: true,
  columns: [
    { name: '区域', role: 'dimension' },
    { name: '销售金额合计', role: 'measure' },
  ],
  rows: [['华东', 600]],
  rowCount: 1,
}

/** 只有维度、没有度量：kpi 落到「标签取首行那个维度、值为空」那一支 */
const DIM_ONLY: DatasetQueryResult = {
  ok: true,
  columns: [{ name: '区域', role: 'dimension' }],
  rows: [['华东'], ['华南']],
  rowCount: 2,
}

/** T8：带对照的指标卡——卡上多挂**一枚涨跌徽标**（`▲ +20.0%`）。算的是对比卡那同一套
 *  `compareModel`，只是这台卡不分组，所以那份模型里恰好只有一行。 */
const KPI_BADGE: ReportComponent = {
  ...KPI,
  compare: { baseline: { kind: 'period', mode: 'prev' } },
}

/** 徽标那张卡的取数结果：**两列同名**——cube 插的那棵树照抄第一个指标的名字（见
 *  `report_cube._grain_pass` 第 3b 步），所以第二列就是对照那一列。 */
const KPI_BADGE_RESULT: DatasetQueryResult = {
  ok: true,
  columns: [
    { name: '销售金额合计', role: 'measure' },
    { name: '销售金额合计', role: 'measure' },
  ],
  rows: [[600, 500]],
  rowCount: 1,
}

/** G4 那张卡的取数结果：行还是那一行，**另带一处分母**（`share`）——与 `totals` 同形，
 *  按度量顺序、只有度量列。600 / 2400 = 25%。 */
const WITH_SHARE = {
  ...KPI_BADGE_RESULT,
  rows: [[600]],
  share: [2400],
} as unknown as CellValues

const TABLE: ReportComponent = {
  id: 't1',
  type: 'table',
  layout: { x: 0, y: 0, w: 12, h: 4 },
  data: { query: {} },
  format: [
    { col: '销售金额合计', kind: 'scale' },
    { col: '地区', kind: 'threshold', steps: [{ gte: 500, tone: 'bad' }], else: 'good' },
  ],
}

const TABLE_RESULT: DatasetQueryResult = {
  ok: true,
  columns: [
    { name: '地区', role: 'dimension' },
    { name: '销售金额合计', role: 'measure' },
  ],
  rows: [
    ['华东', 600],
    ['华南', 900],
    ['<script>&"', -1200],
  ],
  rowCount: 3,
}

/** T6 那张表：三格阅读选项全开（列宽 + 冻结 + 表内搜索）。放在这里是为了让它也走一遍
 *  「内联出去的那份 `cellBodyHtml`」——产物里那张表就是这段源码画的。 */
const TABLE_T6: ReportComponent = {
  ...TABLE,
  table: { columns: { 销售金额合计: { w: 140 } }, frozen: 1, search: true },
}

/** 每页条数由作者按表改（`table.pageSize`）：`pageSizeOf` 那个夹取漏进 `FNS`/`CONSTS` 时
 *  这条当场红——内联出去的 `tableHtml` 引用的名字在产物里根本没声明。**故意挑一个小页**：
 *  同一份 `MANY_ROWS` 在缺省那 50 行下只分两页，压到 5 行则是十一页——走的是「作者那个数」
 *  那一支，不是缺省那一支。 */
const TABLE_PAGED: ReportComponent = { ...TABLE, table: { pageSize: 5 } }

const MANY_ROWS: DatasetQueryResult = {
  ok: true,
  columns: [{ name: '地区', role: 'dimension' }],
  rows: Array.from({ length: 51 }, (_, i) => [`地区${i}`]),
  rowCount: 51,
}

/** 合计那一趟的结果：`totals` 按**度量顺序**排，与 `columns` 里的度量列一一对应（维度列不占位）。
 *  形状照抄无维度查询的 `rows[0]`——查库那条路就是把它整行搬过来的。 */
const SUMMED: CellValues = { ...TABLE_RESULT, totals: [1500] }

/** 分组小计那一套：两维度 + 一度量。**小计那条查询故意倒着给**（华南在前）——行序取的是明细行
 *  首次出现的顺序，按位置对/按数组顺序输出都同样绿，倒着给才咬得住「按第一个维度的值对组」。 */
const SUB_COLS = [
  { name: '地区', role: 'dimension' as const },
  { name: '品类', role: 'dimension' as const },
  { name: '销售额', role: 'measure' as const },
]

const SUB_ROWS: CellValues = {
  ok: true,
  columns: SUB_COLS,
  rows: [
    ['华东', '甲', 10],
    ['华东', '乙', 20],
    ['华南', '甲', 30],
    ['华东', '丙', 40],
  ],
  rowCount: 4,
  subtotals: [
    { key: '华南', values: [30] },
    { key: '华东', values: [70] },
  ],
}

const SUB_TABLE: ReportComponent = {
  id: 't2',
  type: 'table',
  layout: { x: 0, y: 0, w: 12, h: 4 },
  data: { query: {} },
  subtotals: true,
}

const NO_COLUMNS: DatasetQueryResult = { ok: true, columns: [], rows: [], rowCount: 0 }

/** A2 透视那一套：两维度 + 一度量，地区当行、月份当列。
 *
 *  这份数据的形状是**挑过的**，三件事都咬得住：①「2月」在第二行才首次出现（首次出现序与
 *  字典序在这份数据上恰好同序，但下面另有一条专测那一件事）；②华南那行**只有 1 月**
 *  ——（华南 × 2月）那一格必须是空的，补 0 与留空在屏幕上是两种结论；③一行行轴值出现两次
 *  （华东两行），折起来必须并成一行。 */
const PIVOT_TABLE: ReportComponent = {
  id: 'pv1',
  type: 'table',
  layout: { x: 0, y: 0, w: 12, h: 4 },
  data: { query: {} },
  table: { pivot: '月份' },
}

const PIVOT_ROWS: CellValues = {
  ok: true,
  columns: [
    { name: '地区', role: 'dimension' },
    { name: '月份', role: 'dimension' },
    { name: '销售额', role: 'measure' },
  ],
  rows: [
    ['华东', '1月', 10],
    ['华东', '2月', 20],
    ['华南', '1月', 30],
  ],
  rowCount: 3,
}

/** 对比卡那一套：一个维度 + 两个指标（本期 / 对照）。两行一涨一跌，方向标与配色两条分支都走到。 */
const CMP_RESULT: CellValues = {
  ok: true,
  columns: [
    { name: '区域', role: 'dimension' },
    { name: '营业额', role: 'measure' },
    { name: '营业额 上年', role: 'measure' },
  ],
  rows: [
    ['华东', 300, 100],
    ['华南', 100, 150],
  ],
  rowCount: 2,
}

/** 对照取第二个指标（`query.measures[1]`）：取数侧只看列角色，卡上只写这一条配置。 */
const CMP: ReportComponent = {
  id: 'cmp1',
  type: 'compare',
  layout: { x: 0, y: 0, w: 6, h: 4 },
  data: { query: {} },
  compare: { baseline: { kind: 'measure' } },
}

/** 与 `report-compare.spec.ts` 同一个理由：故意与源语言兜底不同，「文案确实是从入参来的」才咬得住。 */
const CMP_LABELS: CompareLabels = { cur: '本期值', base: '基期', diff: '增减', pct: '增减幅', rate: '达成率', share: '占比' }

/** 有列、一行不剩：跨源筛选下最常见的那种结果（方案 §四「空结果要显式」）。 */
const ZERO_ROWS: DatasetQueryResult = {
  ok: true,
  columns: [
    { name: '地区', role: 'dimension' },
    { name: '销售额', role: 'measure' },
  ],
  rows: [],
  rowCount: 0,
}

const CHART_RESULT: DatasetQueryResult = {
  ok: true,
  columns: [
    { name: '月份', role: 'dimension' },
    { name: '销售额', role: 'measure' },
    { name: '毛利', role: 'measure' },
  ],
  rows: [
    ['1月', 100, 30],
    ['2月', 200, 55],
    ['3月', 150, 80],
  ],
  rowCount: 3,
}

/** 两维度 + 五度量的宽结果：**每一种图型的需求它都满足**（含按位读的 K 线 4 列、箱线 5 列，
 *  以及层级/流向那几族要的第二个维度）。
 *
 *  拿原来那份窄结果（一维度两度量）跑全部 45 种，只会证明它们退化时不炸——而本文件要验的是
 *  「内联出去的那份源码算得出同样的东西」，所以喂的必须是真的会走满各分支的数据。 */
const WIDE_CHART_RESULT: DatasetQueryResult = {
  ok: true,
  columns: [
    { name: '月份', role: 'dimension' },
    { name: '品类', role: 'dimension' },
    { name: '开盘', role: 'measure' },
    { name: '收盘', role: 'measure' },
    { name: '最低', role: 'measure' },
    { name: '最高', role: 'measure' },
    { name: '成交量', role: 'measure' },
  ],
  rows: [
    ['1月', '甲', 100, 120, 90, 130, 30],
    ['1月', '乙', 55, 50, 45, 60, 20],
    ['2月', '甲', 200, 180, 170, 210, 40],
    ['2月', '乙', 0, 0, 0, 0, 0],
  ],
  rowCount: 4,
}

function chart(
  type: NonNullable<ReportComponent['chart']>['type'],
  format?: ReportComponent['format'],
  style?: ReportChartStyle,
  numberFormats?: ReportComponent['numberFormats'],
): ReportComponent {
  return {
    id: `c_${type}`,
    type: 'chart',
    layout: { x: 0, y: 0, w: 6, h: 6 },
    data: { query: {} },
    chart: { type, style },
    format,
    ...(numberFormats ? { numberFormats } : {}),
  }
}

/** 名单取自 `report-chart-types.ts`——手写的话，新加一种图型忘了加到这里，它就从没被这层
 *  「内联源码 vs TS 侧」的比对测过，而这份测试看起来还是全绿的。 */
const CHART_TYPES = ALL_CHART_TYPES

describe('cellRuntimeSource：打包之后的那段源码', () => {
  it('里面没有 `import`/`export`（进了产物就是语法错误）', () => {
    expect(BUNDLED.src).not.toMatch(/\bimport\b/)
    expect(BUNDLED.src).not.toMatch(/\bexport\b/)
  })

  it('两个入口都挂上了——常量名对不上时这段在 `buildRuntime` 里就当场抛未定义引用', () => {
    expect(typeof BUNDLED.run.cellBodyHtml).toBe('function')
    expect(typeof BUNDLED.run.chartOption).toBe('function')
  })
})

describe('内联的 cellBodyHtml 与 TS 侧逐字一致', () => {
  const cases: [string, ReportComponent, DatasetQueryResult | undefined, boolean][] = [
    ['kpi · 有度量', KPI, KPI_RESULT, true],
    ['kpi · 只有维度', KPI, DIM_ONLY, false],
    ['kpi · 取不到数', KPI, undefined, false],
    // T8：徽标那一段（`kpiBadge` 漏进 `COMPARE_FNS` 时这条当场红——产物里那个名字根本没声明）
    ['kpi · 涨跌徽标（T8）', KPI_BADGE, KPI_BADGE_RESULT, false],
    ['table · 带条件格式', TABLE, TABLE_RESULT, true],
    ['table · 超过一页（带分页条）', TABLE, MANY_ROWS, true],
    ['table · 超过一页但不可交互（无分页条）', TABLE, MANY_ROWS, false],
    ['table · 列宽 + 冻结列 + 表内搜索（T6）', TABLE_T6, TABLE_RESULT, true],
    // 每页条数由作者改（2026-09-26）：`pageSizeOf` 那条夹取的引用
    ['table · 作者把每页缩到 5 行', TABLE_PAGED, MANY_ROWS, true],
    // A2：透视（两行表头 + `rowspan`/`colspan` + 列轴的折法）——`pivotValues` 漏进 `FNS` 时
    // 这条当场红（内联出去那份 `tableHtml` 引用的名字在产物里根本没声明）
    ['table · 透视（A2）', PIVOT_TABLE, PIVOT_ROWS, true],
    ['table · 空结果', TABLE, undefined, true],
    ['table · 零列', TABLE, NO_COLUMNS, false],
    ['table · 有列但零行', TABLE, ZERO_ROWS, true],
    ['kpi · 有列但零行', KPI, ZERO_ROWS, false],
  ]

  for (const theme of THEMES) {
    for (const [label, comp, result, interactive] of cases) {
      it(`${label} · ${theme.ec.palette[0]}`, () => {
        expect(BUNDLED.run.cellBodyHtml(comp, result, EMPTY, NO_MATCH, theme, interactive)).toBe(
          cellBodyHtml(comp, result, EMPTY, NO_MATCH, theme, interactive),
        )
      })
    }
  }

  it('非数据组件的正文是空串（图表那支由调用方给容器）', () => {
    const text: ReportComponent = { id: 'x', type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: 'hi' }
    for (const theme of THEMES) {
      expect(BUNDLED.run.cellBodyHtml(text, TABLE_RESULT, EMPTY, NO_MATCH, theme, true)).toBe(
        cellBodyHtml(text, TABLE_RESULT, EMPTY, NO_MATCH, theme, true),
      )
    }
  })

  it('表尾合计行：内联的那份也画得出来（`totalsRow` 漏进 `FNS` 时这条当场红）', () => {
    // 合计是**每次拨筛选都要重画**的东西（快照的 redraw 会重新渲染表格），所以它必须在
    // 内联出去的名单里。漏掉的话函数体里的那个名字在产物里根本没有声明——症状是整张表消失。
    const comp: ReportComponent = { ...TABLE, totals: true }
    for (const theme of THEMES) {
      expect(BUNDLED.run.cellBodyHtml(comp, SUMMED, EMPTY, NO_MATCH, theme, true, '合计')).toBe(
        cellBodyHtml(comp, SUMMED, EMPTY, NO_MATCH, theme, true, '合计'),
      )
    }
  })

  it('分组小计行：内联的那份也算得出来（`tableRenderRows` 漏进 `FNS` 时这条当场红）', () => {
    // 小计与合计同一条边界：它也在每次拨筛选时重画。漏掉那个名字的话，产物里 `tableHtml` 引用的
    // 它根本没声明——ReferenceError，症状同样是整张表消失。
    for (const theme of THEMES) {
      expect(BUNDLED.run.cellBodyHtml(SUB_TABLE, SUB_ROWS, EMPTY, NO_MATCH, theme, true, '合计', '{name} 小计')).toBe(
        cellBodyHtml(SUB_TABLE, SUB_ROWS, EMPTY, NO_MATCH, theme, true, '合计', '{name} 小计'),
      )
    }
  })

  it('对比卡：内联的那份也算得出来（`COMPARE_FNS` 里漏一个就是整个 ReferenceError）', () => {
    // 三种配置各跑一遍：没有对照（只剩本期列）、固定值对照、第二个指标对照——`compareModel` 的
    // 三条支路都在里面，`splitColumns` / `numberText` / `num` 那几个下游也才真的被调到。
    const cases: ReportComponent[] = [
      { ...CMP, compare: undefined },
      { ...CMP, compare: { baseline: { kind: 'const', value: 100 } } },
      CMP,
      // 版面那五档也走一遍（§22.10 第 2 批）：`compareStyleOf` / `compareBoxOf` / `compareTint`
      // 三个都在 `COMPARE_FNS` 里，而它们读的三张表（字号 / 行距 / 标题）在 `CONSTS` 里——
      // 漏了任何一处，症状都一样：**首屏看不出来**（正文是生成期画好的），读者一拨筛选、
      // 产物现场重画那一下才整片空白。
      {
        ...CMP,
        compare: {
          baseline: { kind: 'measure' },
          style: { tier: 'title', density: 'compact', zebra: true, head: 'tinted', title: '各区域销售对比' },
        },
      },
      { ...CMP, compare: { baseline: { kind: 'measure' }, style: { head: 'none' } } },
    ]
    for (const theme of THEMES) {
      for (const comp of cases) {
        expect(BUNDLED.run.cellBodyHtml(comp, CMP_RESULT, EMPTY, NO_MATCH, theme, true, undefined, undefined, CMP_LABELS)).toBe(
          cellBodyHtml(comp, CMP_RESULT, EMPTY, NO_MATCH, theme, true, undefined, undefined, CMP_LABELS),
        )
      }
    }
  })

  it('不传文案时两边都落到各自那份源语言兜底（`probeCompareLabels` 漏进 `CONSTS` 时这条当场红）', () => {
    // `compareModel` 缺省参数里那个名字在产物里必须**真的有声明**。漏了的话一调到这一支就是
    // ReferenceError，而首屏是生成期塞好的 HTML——症状要等读者拨一下筛选、产物现场重算才出现。
    for (const theme of THEMES) {
      expect(BUNDLED.run.cellBodyHtml(CMP, CMP_RESULT, EMPTY, NO_MATCH, theme, true)).toBe(
        cellBodyHtml(CMP, CMP_RESULT, EMPTY, NO_MATCH, theme, true),
      )
    }
  })

})

describe('表尾合计行真落到了卡片正文上（不是「两边一起没接上」）', () => {
  // 与上面那组同一个理由：比「内联 vs TS」两边同源，两处一起没接上照样绿。这一组直接读 HTML。
  const comp: ReportComponent = { ...TABLE, totals: true }
  const html = (c = comp, result: CellValues | undefined = SUMMED) =>
    cellBodyHtml(c, result, EMPTY, NO_MATCH, THEMES[0], true, '合计')

  it('首格写那句文案、度量格跟上（与表里那几行同一套数字格式）', () => {
    const out = html({ ...comp, numberFormats: [{ col: '销售金额合计', decimals: 2, unit: '万元' }] })
    expect(out).toContain('<tfoot><tr class="totals-row">')
    expect(out).toContain('<td class="l">合计</td>')
    // 合计那一格也走 numberFormats：一列显示 `600.00万元`、合计显示 `1500` 的话，用户会以为算错了。
    // 千分位也是 `numberText` 给的（`toLocaleString`），这里逐字钉住它没被哪条岔路绕过
    expect(out).toContain('<td class="r">1,500.00万元</td>')
  })

  it('没标开关就不画（结果里带着合计数据也不画）', () => {
    expect(html({ ...TABLE })).not.toContain('totals-row')
  })

  it('一行数据都没有时不画：空表底下压一行 0 读起来像「那些 0 属于这张空表」', () => {
    expect(html(comp, { ...ZERO_ROWS, totals: [0] })).not.toContain('totals-row')
  })
})

describe('分组小计行真落到了卡片正文上（行序 · 汇总模式 · 组键）', () => {
  // 与上面那两组同一个理由：内联源码 vs TS 侧是同源的，两处一起没接上照样绿。这一组直接读 HTML。
  const html = (c: Partial<ReportComponent> = {}, result: CellValues = SUB_ROWS) =>
    cellBodyHtml({ ...SUB_TABLE, ...c }, result, EMPTY, NO_MATCH, THEMES[0], true, '合计', '{name} 小计')

  it('每组末尾多一行：首格是模板替换后的文案，其余维度格空着、度量格是那条查询回来的数', () => {
    const out = html()
    expect(out).toContain(
      '<tr class="subtotal-row"><td class="l">华东 小计</td><td class="l"></td><td class="r">70</td></tr>',
    )
    expect(out).toContain(
      '<tr class="subtotal-row"><td class="l">华南 小计</td><td class="l"></td><td class="r">30</td></tr>',
    )
    // 70 不是「把华东那三行加起来」——口径是**按组重算**（avg/比率加起来是错的），
    // 所以这个数只能来自 `values.subtotals`：拿 rows 求和那条路在这份 fixture 上会给出别的数
  })

  it('组序取明细行首次出现的顺序，不是小计那条查询自己的顺序', () => {
    // 小计数组倒着给（见 `SUB_ROWS`）：按位置对、或照数组顺序输出，这条都要红
    expect(SUB_ROWS.subtotals?.map((s) => s.key)).toEqual(['华南', '华东'])
    const out = html()
    expect(out.indexOf('华东 小计')).toBeLessThan(out.indexOf('华南 小计'))
  })

  it('组内保持原序、小计紧跟组尾', () => {
    const out = html()
    // 华东的第三条明细（丙）排在它自己的小计**前面**：组内没有被重排
    expect(out.indexOf('>丙<')).toBeLessThan(out.indexOf('华东 小计'))
    // 而华东那一组整个排在华南的第一行之前（不是「所有明细先铺完、小计都堆到后面」）
    expect(out.indexOf('华东 小计')).toBeLessThan(out.indexOf('>华南<'))
  })

  it('汇总模式：不出排序标记（小计行会被当数据一起排，组被打散、小计跑到别的组底下）', () => {
    // 同一份数据只差这个开关：没开时该有的都有，开了就得没——反面那条是给这条当牙的
    const plain = cellBodyHtml({ ...SUB_TABLE, subtotals: undefined }, SUB_ROWS, EMPTY, NO_MATCH, THEMES[0], true)
    expect(plain).toContain('data-sortable')
    expect(plain).toContain('data-sort-method')
    const out = html()
    expect(out).not.toContain('data-sortable')
    expect(out).not.toContain('data-sort-method')
  })

  it('汇总模式：一页装不下也不出分页条（按行号切会把组从中间切断）', () => {
    const many: CellValues = {
      ok: true,
      columns: SUB_COLS,
      rows: [
        ...Array.from({ length: 30 }, (_, i): (string | number)[] => ['华东', `品类${i}`, i + 1]),
        ...Array.from({ length: 30 }, (_, i): (string | number)[] => ['华南', `品类${i}`, i + 1]),
      ],
      rowCount: 60,
      subtotals: [
        { key: '华东', values: [465] },
        { key: '华南', values: [465] },
      ],
    }
    const plain = cellBodyHtml({ ...SUB_TABLE, subtotals: undefined }, many, EMPTY, NO_MATCH, THEMES[0], true)
    expect(plain).toContain('data-pager')
    expect(html({}, many)).not.toContain('data-pager')
  })

  it('维度只有 1 个时不分组：那种表的每一组就是一行本身，小计是重影', () => {
    const one: CellValues = { ...TABLE_RESULT, subtotals: [{ key: '华东', values: [600] }] }
    expect(html({}, one)).not.toContain('subtotal-row')
  })

  it('小计里没有的那一组只出明细、不出小计行（正常不会发生——两条查询同一套筛选）', () => {
    const out = html({}, { ...SUB_ROWS, subtotals: [{ key: '华南', values: [30] }] })
    expect(out).toContain('华南 小计')
    expect(out).not.toContain('华东 小计')
    expect(out).toContain('>丙<') // 那一组的明细一行都不少
  })

  it('组键把 null 单独归一：空值那一组不会与字面量 "null" 那一组合并', () => {
    const rows: CellValues = {
      ok: true,
      columns: SUB_COLS,
      rows: [
        [null, '甲', 1],
        ['null', '甲', 2],
      ],
      rowCount: 2,
      subtotals: [
        { key: null, values: [1] },
        { key: 'null', values: [2] },
      ],
    }
    const out = html({}, rows)
    // 两组各得一行：`String(null)` 一归一就被并成一组，只剩一行
    expect(out.match(/subtotal-row/g)).toHaveLength(2)
    expect(out).toContain('> 小计</td>') // null 那一组：`?? ''` 让它印成空
    expect(out).toContain('>null 小计</td>')
    expect(out).toContain('<td class="r">1</td>') // 两组的数各归各的
    expect(out).toContain('<td class="r">2</td>')
  })

  it('组值里的 `$&` 不被当替换模式展开（`{name}` 用函数替换）', () => {
    // 字符串 `.replace('{name}', v)` 会把组值里的 `$&` 展开成匹配到的 `{name}`，
    // 「A$&B 小计」于是变成「A{name}B 小计」——组值是数据，不许被当替换模式解析
    const rows: CellValues = {
      ok: true,
      columns: SUB_COLS,
      rows: [['A$&B', '甲', 1]],
      rowCount: 1,
      subtotals: [{ key: 'A$&B', values: [1] }],
    }
    expect(html({}, rows)).toContain('A$&amp;B 小计')
  })

  it('与小计同时开着合计时，合计仍在 tbody 之后（每页都在、排不掉）', () => {
    const out = html({ totals: true }, { ...SUB_ROWS, totals: [100] })
    expect(out).toContain('<tfoot><tr class="totals-row">')
    expect(out.indexOf('</tbody>')).toBeLessThan(out.indexOf('<tfoot>'))
    expect(out).toContain('<td class="r">100</td>')
  })
})

describe('表格的阅读选项真落到了卡片正文上（列显隐 · 列宽 · 冻结列 · 表内搜索）', () => {
  // 与合计/小计那几组同一个理由：上面比的是「内联源码 vs TS 侧」，两处一起没接上照样绿。
  // 这一组直接读渲染出来的 HTML。
  const html = (c: Partial<ReportComponent> = {}, result: CellValues = TABLE_RESULT, interactive = true) =>
    cellBodyHtml({ ...TABLE, ...c }, result, EMPTY, NO_MATCH, THEMES[0], interactive)

  it('列宽：量过的列出带 px 的 `<col>`、没量过的出裸 `<col>`，且整张表切成固定布局', () => {
    const out = html({ table: { columns: { 销售金额合计: { w: 140 } } } })
    expect(out).toContain('<colgroup><col><col style="width:140px"></colgroup>')
    // `tfixed` 与 colgroup 是**配对**的：auto 布局下 `<col>` 的宽度只是建议，浏览器会按内容比重摊
    // 一遍——作者拖出来的 140px 到屏幕上可能是一百七，两个面还各摊一次、摊出两个结果。
    expect(out).toContain('<table data-sortable class="tfixed">')
  })

  it('一条列宽都没有时不出 `<colgroup>`、也不带 `tfixed`（空 colgroup 让「量过没有」看不出来）', () => {
    const out = html({ table: { frozen: 1 } })
    expect(out).not.toContain('<colgroup>')
    expect(out).not.toContain('tfixed')
  })

  it('冻结列：前 n 列挂 `fz`、表上留一个 `data-frozen` 把手（偏移由 JS 量了再写）', () => {
    const out = html({ table: { frozen: 1 } })
    expect(out).toContain('data-frozen="1"')
    expect(out).toContain('<th class="l fz">地区</th>')
    expect(out).toContain('<th class="r" data-sort-method="number">销售金额合计</th>')
    // 正文每一格也要挂：只冻表头的话，正文会从冻住的表头底下滑过去
    expect(out).toContain('<td class="l fz">华东</td>')
    // 第二列不冻：`class="r"` 后面**不许**再跟着那个 `fz`（条件格式的内联色可能跟在后面）
    expect(out).toMatch(/<td class="r"(?: style="[^"]*")?>600<\/td>/)
  })

  it('冻结列数超过列数时夹到列数；0 / 负数 = 不冻（也就没有那个把手）', () => {
    expect(html({ table: { frozen: 9 } })).toContain('data-frozen="2"')
    expect(html({ table: { frozen: 0 } })).not.toContain('data-frozen')
    expect(html({ table: { frozen: -1 } })).not.toContain('data-frozen')
  })

  it('**右边那一头**（`table.frozenRight`）：后 m 列挂 `fzr`、表上带 `data-frozen-right`', () => {
    // 2026-09-26 用户：「要支持左右两边可以锁定」。两头的类名分开（`fz` 粘左 / `fzr` 粘右），
    // 因为偏移量测的是相反的两端。
    const out = html({ table: { frozenRight: 1 } })
    expect(out).toContain('data-frozen-right="1"')
    expect(out).toMatch(/<th class="l[^"]*">地区<\/th>/) // 左边那列照旧不冻（没有 fz / fzr）
    expect(out).toMatch(/<th class="r fzr[^"]*"[^>]*>销售金额合计<\/th>/)
    expect(out).toMatch(/<td class="r fzr"[^>]*>600<\/td>/)
    // 两头一起给：同一张表上两个把手都在，两个类各落各的列
    const both = html({ table: { frozen: 1, frozenRight: 1 } })
    expect(both).toContain('data-frozen="1" data-frozen-right="1"')
    expect(both).toMatch(/<th class="l fz[^"]*">地区<\/th>/)
    expect(both).toMatch(/<th class="r fzr[^"]*"[^>]*>销售金额合计<\/th>/)
    // 两边加起来吃光可滚的列 → 右边夹到 0（同一格不许既粘左又粘右）
    const eaten = html({ table: { frozen: 2, frozenRight: 2 } })
    expect(eaten).toContain('data-frozen="2" data-frozen-right="0"')
    expect(eaten).not.toContain('fzr')
  })

  it('藏掉一列之后，冻结的是**剩下的第一列**（列显隐先摘、冻结列数才轮到它）', () => {
    const out = html({ table: { frozen: 1, columns: { 地区: { hidden: true } } } })
    expect(out).toContain('<th class="r fz" data-sort-method="number">销售金额合计</th>')
    expect(out).not.toContain('>地区<')
  })

  it('表内搜索：框与「零匹配」那句一起出（那句默认藏着，runtime 按命中数开合）', () => {
    const out = html({ table: { search: true } })
    expect(out).toContain('<input class="tsearch" type="search" data-tsearch')
    expect(out).toContain('<div class="tnone" data-tnone hidden>')
  })

  it('表内搜索：静态面（打印页 / 长图）不出框——画一只点不动的输入框比不画更糟', () => {
    expect(html({ table: { search: true } }, TABLE_RESULT, false)).not.toContain('tsearch')
    expect(html({ table: { search: true } }, TABLE_RESULT, false)).not.toContain('tnone')
  })

  it('搜索那两句走调用方注进来的文案，不是源码里的兜底', () => {
    // 传参这一句是承重的：与合计/小计同一条路（少传一个，产物里那句就悄悄换成另一种语言）
    const out = cellBodyHtml(
      { ...TABLE, table: { search: true } }, TABLE_RESULT, EMPTY, NO_MATCH, THEMES[0], true,
      undefined, undefined, undefined, 'Search…', 'No matching rows',
    )
    expect(out).toContain('placeholder="Search…"')
    expect(out).toContain('<div class="tnone" data-tnone hidden>No matching rows</div>')
  })

  it('列显隐：藏掉的那一列连正文一起没有（不是只在表头划掉）', () => {
    const out = html({ table: { columns: { 销售金额合计: { hidden: true } } } })
    expect(out).not.toContain('销售金额合计')
    expect(out).not.toContain('600')
    expect(out).toContain('<th class="l">地区</th>')
  })
})

/** 透视（A2）：把第二个维度折成表头里的列。**这是渲染问题不是取数问题**——cube 的 grain 里本来
 *  就有那个维度（`dimensions` 全进 `GROUP BY`），归并层也本来就按它归并，缺的只是「把它画成列」。
 *
 *  与上面几组同一个办法：直接读渲染出来的 HTML（「内联 vs TS 侧」两边同源，两处一起没接上
 *  照样绿），末尾再拿内联出去的那一份对一次账——透视的折法在**产物里**每次拨筛选都要重跑
 *  （`stampRows` 也按同一份折叠算行模型），名单里漏一个的症状是静默的。 */
describe('透视（A2）：列轴那个维度折成表头里的列', () => {
  const html = (c: Partial<ReportComponent> = {}, result: CellValues = PIVOT_ROWS) =>
    cellBodyHtml({ ...PIVOT_TABLE, ...c }, result, EMPTY, NO_MATCH, THEMES[0], true)
  /** 表头那一段（正文里也内联着 `tableHtml` 的源码，整份 HTML 里搜「1月」会搜到源码里那句注释） */
  const thead = (out: string) => out.slice(out.indexOf('<thead>'), out.indexOf('</thead>'))

  it('折出来的形状：列 = 行轴那几列 + 每个列轴取值 × 每个度量', () => {
    const pv = pivotValues(PIVOT_TABLE, PIVOT_ROWS)
    expect(pv.values?.columns?.map((c) => c.name)).toEqual(['地区', '销售额', '销售额'])
    // 三行明细折成两行（华东那两行并成一行），落不到的那一格是空的
    expect(pv.values?.rows).toEqual([
      ['华东', 10, 20],
      ['华南', 30, null],
    ])
    // 组名的 `colspan` = 这一组里有几个度量（这里只有销售额一个，两个度量时就是 2）
    expect(pv.groups).toEqual([
      { key: 's1月', text: '1月', span: 1 },
      { key: 's2月', text: '2月', span: 1 },
    ])
  })

  it('表头两行：第一行是行轴维度（`rowspan=2`）与各组组名（`colspan`），第二行是度量名', () => {
    const head = thead(html())
    expect(head).toContain('<tr><th class="l" rowspan="2">地区</th>')
    expect(head).toContain('<th class="r" colspan="1">1月</th><th class="r" colspan="1">2月</th></tr>')
    expect(head).toContain('<tr><th class="r">销售额</th><th class="r">销售额</th></tr>')
  })

  it('正文是折过的那两行（行序取首次出现序，不按列轴取值重排）', () => {
    const out = html()
    expect(out).toContain('<tbody><tr><td class="l">华东</td><td class="r">10</td><td class="r">20</td></tr>')
    expect(out).toContain('<tr><td class="l">华南</td><td class="r">30</td><td class="r"></td></tr></tbody>')
  })

  it('落不到的格子**留空，不补 0**', () => {
    // 补 0 画出来的是「华南 2 月卖了 0 元」——一个数据里根本没有的结论（与对比卡不补行同一条）
    expect(html()).not.toContain('>0<')
  })

  it('组序取**首次出现序**，不是字典序', () => {
    // 取值故意排成字典序的反面：乙 在前。cube 的 grain 已经按作者要的排序排过，尊重它
    const rows: CellValues = {
      ok: true,
      columns: PIVOT_ROWS.columns,
      rows: [
        ['华东', '乙', 1],
        ['华南', '甲', 2],
      ],
      rowCount: 2,
    }
    const head = thead(html({}, rows))
    expect(head.indexOf('>乙<')).toBeLessThan(head.indexOf('>甲<'))
  })

  it('列轴取值在归并后消失时**列跟着消失**（写死一份列清单就会留下一排空列）', () => {
    const r = PIVOT_ROWS.rows ?? []
    const filtered: CellValues = { ...PIVOT_ROWS, rows: [r[0] ?? [], r[2] ?? []], rowCount: 2 }
    expect(thead(html()).match(/colspan="1"/g)).toHaveLength(2)
    const one = thead(html({}, filtered))
    expect(one).not.toContain('2月')
    expect(one.match(/colspan="1"/g)).toHaveLength(1)
    // 那一列的数据也一起没了（不是只剩一个空列）
    expect(html({}, filtered)).not.toContain('>20<')
  })

  it('没有 `pivot` 时**原样返回同一个引用**，表头还是从前那一行', () => {
    const flat: ReportComponent = { ...PIVOT_TABLE, table: undefined }
    const pv = pivotValues(flat, PIVOT_ROWS)
    expect(pv.values).toBe(PIVOT_ROWS)
    expect(pv.groups).toBeUndefined()
    const out = cellBodyHtml(flat, PIVOT_ROWS, EMPTY, NO_MATCH, THEMES[0], true)
    expect(thead(out)).toBe(
      '<thead><tr><th class="l">地区</th><th class="l">月份</th><th class="r" data-sort-method="number">销售额</th></tr>',
    )
  })

  it('指不到任何一列、只剩一维、或一个度量都没有时都当**没配**（原样返回）', () => {
    // 手改 JSON 留下的失效名字：不当没配的话整张表会被折成空的
    expect(pivotValues({ ...PIVOT_TABLE, table: { pivot: '没有这一列' } }, PIVOT_ROWS).values).toBe(PIVOT_ROWS)
    // 只剩一维：折出来只有表头（sidecar 那条 `PIVOT_NEEDS_TWO_DIMS` 拒的就是这个形状）
    expect(pivotValues({ ...TABLE, table: { pivot: '地区' } }, TABLE_RESULT).values).toBe(TABLE_RESULT)
    // 一个度量都没有：透视只是把那一列搬到右边，没有意义
    const dims: CellValues = {
      ok: true,
      columns: [
        { name: '地区', role: 'dimension' },
        { name: '月份', role: 'dimension' },
      ],
      rows: [['华东', '1月']],
      rowCount: 1,
    }
    expect(pivotValues(PIVOT_TABLE, dims).values).toBe(dims)
  })

  it('折完把 `totals` / `subtotals` / `pivotTotals` 摘掉（那三个数摆不进折完的行模型里）', () => {
    // `totals` 是平面表的表尾**一行**、`subtotals` 只按第一个维度聚合（sidecar 仍明文拒
    // `PIVOT_WITH_SUBTOTALS`）、`pivotTotals` 已经折进最右那一组了。这里摘掉是为了不让一份
    // 手改过的 JSON 把五个面画错：折完的 `columns` 已经不是原来那几列，留着这三样谁也对不上。
    const pv = pivotValues(PIVOT_TABLE, { ...PIVOT_ROWS, totals: [60], subtotals: [{ key: '华东', values: [30] }] })
    expect(pv.values?.totals).toBeUndefined()
    expect(pv.values?.subtotals).toBeUndefined()
    expect(pv.values?.pivotTotals).toBeUndefined()
  })

  /** 列合计那一次「去掉列轴再归并」的结果（`§22.2`）：只剩行轴那一维 + 度量。
   *  华东那 30 是 10+20 重算出来的、华南那 30 只是 1 月那一格——两行都恰好等于「把看得见的
   *  格子加起来」，所以下面另有一条专测「列轴上缺的那一格**不做加法**」。 */
  const PIVOT_SUM: CellValues = {
    ok: true,
    columns: [
      { name: '地区', role: 'dimension' },
      { name: '销售额', role: 'measure' },
    ],
    rows: [
      ['华东', 30],
      ['华南', 30],
    ],
    rowCount: 2,
  }

  it('勾上合计：最右**多一组**「合计」，格子取的是那一次重算的结果', () => {
    const pv = pivotValues(
      { ...PIVOT_TABLE, totals: true },
      { ...PIVOT_ROWS, pivotTotals: PIVOT_SUM },
      '合计',
    )
    expect(pv.groups?.map((g) => g.text)).toEqual(['1月', '2月', '合计'])
    // 折完的列 = 行轴那一维 + 每组一份度量 + 合计那一组一份度量（同一个列名出现三次）
    expect(pv.values?.columns?.map((c) => c.name)).toEqual(['地区', '销售额', '销售额', '销售额'])
    // 华南那一行在列轴「2月」上没有格子（原数据里就没有），合计那格照样有值
    expect(pv.values?.rows).toEqual([
      ['华东', 10, 20, 30],
      ['华南', 30, null, 30],
    ])
  })

  it('合计那一格**不是把各列加起来**——`avg` / 去重计数这类指标靠的就是这一条', () => {
    // 把华东那两格改成「重算出来与逐列相加**不同**」的一组：10、20 相加是 30，而归并回来的
    // 是 25（平均）。数值上分得开，才说明走的是「再归并一次」而不是就地求和。
    const avg: CellValues = { ...PIVOT_SUM, rows: [['华东', 25], ['华南', 30]] }
    const pv = pivotValues(
      { ...PIVOT_TABLE, totals: true },
      { ...PIVOT_ROWS, pivotTotals: avg },
      '合计',
    )
    expect(pv.values?.rows).toEqual([
      ['华东', 10, 20, 25],
      ['华南', 30, null, 30],
    ])
  })

  it('少一样就不长那一组：没给文案 / 没开开关 / 那次归并没回来', () => {
    const on = { ...PIVOT_TABLE, totals: true }
    const withSum = { ...PIVOT_ROWS, pivotTotals: PIVOT_SUM }
    // ① 不传那句文案（两参调用）：**逐字回到从前**——这就是「老定义一个字节不变」那条判据的落点
    const two = pivotValues(on, withSum)
    expect(two.groups?.map((g) => g.text)).toEqual(['1月', '2月'])
    expect(two.values?.columns).toHaveLength(3)
    // ② 开关没开：数据里带着 pivotTotals 也不画（判据只认组件上那颗开关，与表尾合计同一条）
    expect(pivotValues(PIVOT_TABLE, withSum, '合计').groups?.map((g) => g.text)).toEqual(['1月', '2月'])
    // ③ 那次归并没回来（查库那条失败、或维度不够）：只有文案不算数
    expect(pivotValues(on, PIVOT_ROWS, '合计').groups?.map((g) => g.text)).toEqual(['1月', '2月'])
  })

  it('行轴那一维在那份结果里找不到时**整组不长**（宁可少一组，也不猜着填）', () => {
    // 两个结果之间列的位置不保证一样，所以是按名字认的。名字对不上时按位置猜会填出一列
    // 「看着很正常的错数」——同一批行轴、同一个量纲，屏幕上一点异常都看不出来。
    const wrong: CellValues = {
      ...PIVOT_SUM,
      columns: [{ name: '区域', role: 'dimension' }, { name: '销售额', role: 'measure' }],
    }
    const pv = pivotValues({ ...PIVOT_TABLE, totals: true }, { ...PIVOT_ROWS, pivotTotals: wrong }, '合计')
    expect(pv.groups?.map((g) => g.text)).toEqual(['1月', '2月'])
  })

  it('HTML 面上它是最右边多一格组名，而**表尾那一行不出现**（透视表里「合计」只有这一副形状）', () => {
    const out = cellBodyHtml(
      { ...PIVOT_TABLE, totals: true },
      { ...PIVOT_ROWS, pivotTotals: PIVOT_SUM },
      EMPTY, NO_MATCH, THEMES[0], true, '合计',
    )
    expect(thead(out)).toContain('<th class="r" colspan="1">合计</th>')
    expect(out).toContain('>30<')
    // 平面表那条 `<tfoot class="totals-row">` 在透视表上不再出现：折完 `totals` 已经被摘掉了
    expect(out).not.toContain('totals-row')
  })

  it('冻结列夹在**行轴那几列**上（列轴那些组本来就在右边的滚动区里）', () => {
    const out = html({ table: { pivot: '月份', frozen: 9 } })
    expect(out).toContain('data-frozen="1"')
    expect(out).toContain('<th class="l fz" rowspan="2">地区</th>')
    // 组名那几格不许挂 `fz`：挂着它们会盖住正文（`fz` 是粘性偏移，量的是「前几列加起来多宽」）
    expect(thead(out)).toContain('<th class="r" colspan="1">1月</th>')
  })

  it('列轴那一列**藏不掉**（按定义里的 `hidden` 摘掉它，整张表就折回平表了）', () => {
    const out = html({ table: { pivot: '月份', columns: { 月份: { hidden: true } } } })
    expect(thead(out)).toContain('1月')
  })

  it('藏掉一个度量列 = 它在**每一组**里都没有（列显隐在折之前就摘完了）', () => {
    // 两个度量才咬得住这一条：只有一个度量时它一关就退回平表（见下一条）
    const two: CellValues = {
      ok: true,
      columns: [...(PIVOT_ROWS.columns ?? []), { name: '毛利', role: 'measure' }],
      rows: [
        ['华东', '1月', 10, 3],
        ['华东', '2月', 20, 5],
        ['华南', '1月', 30, 8],
      ],
      rowCount: 3,
    }
    const out = html({ table: { pivot: '月份', columns: { 销售额: { hidden: true } } } }, two)
    expect(out).not.toContain('销售额')
    expect(out).not.toContain('>10<')
    // 另一个度量照样在**每一组**里：表头第二行两个 `毛利`、两组各一列
    expect(thead(out).match(/>毛利</g)).toHaveLength(2)
    expect(out).toContain('<td class="r">3</td>')
    expect(out).toContain('<td class="r">5</td>')
  })

  it('**最后一个度量**也被藏掉时折不动了，退回平表（面板那边不许关到这一步）', () => {
    // `pivotValues` 对「一个度量都没有」当没配：那种折法剩下的只有行轴那几列，比平表更难懂。
    // 面板在透视开着时**不许关掉最后一个度量**（`TableFields` 里那条 `last`），所以这条路只有
    // 手改 JSON 才走得通——这条钉住它的行为，免得哪天变成一张谁也解释不了的空表。
    const out = html({ table: { pivot: '月份', columns: { 销售额: { hidden: true } } } })
    expect(thead(out)).toContain('<th class="l">地区</th><th class="l">月份</th>')
    expect(thead(out)).not.toContain('rowspan')
  })

  it('条件格式写**度量列名**时作用到每一组的那一列（折出来的两组共用同一个列名）', () => {
    const out = html({
      table: { pivot: '月份' },
      // `else` 不给：没命中的格子不许跟着变色，不然「两格都变色」这条断言就废了
      format: [{ col: '销售额', kind: 'threshold', steps: [{ gte: 15, tone: 'bad' }] }],
    })
    expect(out).toMatch(/<td class="r" style="[^"]*">20<\/td>/)
    expect(out).toContain('<td class="r">10</td>')
  })

  it('透视表**不给点排序**（表头两行还带 `rowspan`/`colspan`，Tablesort 与会话框都认错列）', () => {
    const out = html()
    expect(out).not.toContain('data-sortable')
    expect(out).not.toContain('data-sort-method')
    // 反面那条当牙：同一份数据、去掉 `pivot` 就都回来了
    const flat = cellBodyHtml({ ...PIVOT_TABLE, table: undefined }, PIVOT_ROWS, EMPTY, NO_MATCH, THEMES[0], true)
    expect(flat).toContain('data-sortable')
  })

  it('内联出去的那份 `pivotValues` 与 TS 侧算出同一份（`FNS` 里漏掉时这条当场红）', () => {
    // 产物里 `stampRows` 折的是**内联出去的那一份**（`CELL.pivotValues`）：它没进名单的话
    // 产物里根本没有那个声明——症状是拨一下筛选，表头整片消失（生成期那份静态表头还在）
    expect(BUNDLED.run.pivotValues(PIVOT_TABLE, PIVOT_ROWS)).toEqual(pivotValues(PIVOT_TABLE, PIVOT_ROWS))
  })
})

describe('列显隐：投影在 `values` 这一层做一次（`totals` / `subtotals` 跟着按度量顺序重排）', () => {
  const TWO: CellValues = {
    ok: true,
    columns: [
      { name: '地区', role: 'dimension' },
      { name: '销售金额合计', role: 'measure' },
      { name: '成本合计', role: 'measure' },
    ],
    rows: [['华东', 600, 300]],
    rowCount: 1,
    totals: [600, 300],
    subtotals: [{ key: '华东', values: [600, 300] }],
  }
  const comp = (table: ReportComponent['table']): ReportComponent => ({ ...TABLE, table })
  const hide = (name: string) => comp({ columns: { [name]: { hidden: true } } })

  it('没藏任何列时**原样返回同一个对象**（不白白重建那份结果）', () => {
    expect(visibleTableValues(comp({ columns: { 地区: { w: 120 } } }), TWO)).toBe(TWO)
    expect(visibleTableValues(TABLE, TWO)).toBe(TWO)
  })

  it('藏维度列：`totals` 纹丝不动（它按度量顺序排，维度列根本不占位）', () => {
    const out = visibleTableValues(hide('地区'), TWO)!
    expect(out.columns!.map((c) => c.name)).toEqual(['销售金额合计', '成本合计'])
    expect(out.rows).toEqual([[600, 300]])
    expect(out.totals).toEqual([600, 300])
    expect(out.subtotals?.[0].values).toEqual([600, 300])
  })

  it('藏**度量**列：`totals` 与 `subtotals[].values` 跟着摘同一个下标', () => {
    // 这一条是承重的：不摘的话藏掉「销售金额合计」会让合计行显示成本那个数——「合计比明细少
    // 一点」那种看不出是错的错。
    const out = visibleTableValues(hide('销售金额合计'), TWO)!
    expect(out.columns!.map((c) => c.name)).toEqual(['地区', '成本合计'])
    expect(out.rows).toEqual([['华东', 300]])
    expect(out.totals).toEqual([300])
    expect(out.subtotals?.[0].values).toEqual([300])
  })

  it('藏第二列：`totals` 摘的是它自己那一格（不是永远摘末尾）', () => {
    const out = visibleTableValues(hide('成本合计'), TWO)!
    expect(out.totals).toEqual([600])
    expect(out.rows).toEqual([['华东', 600]])
  })

  it('全藏 = 当没配（整份原样返回）：全空卡与「列名配错了」在屏幕上分不出来', () => {
    expect(visibleTableValues(comp({ columns: { 地区: { hidden: true }, 销售金额合计: { hidden: true }, 成本合计: { hidden: true } } }), TWO)).toBe(TWO)
  })

  it('非表格组件、缺列、缺结果都原样过（这条投影只认 table）', () => {
    expect(visibleTableValues(KPI, TWO)).toBe(TWO)
    expect(visibleTableValues(hide('地区'), NO_COLUMNS)).toBe(NO_COLUMNS)
    expect(visibleTableValues(hide('地区'), undefined)).toBeUndefined()
  })
})

describe('冻结列的偏移：量的是**渲染宽度**、写的是每一行', () => {
  /** 假表：`applyFrozenOffsets` 只碰 `rows[].cells[].style` 与 `getBoundingClientRect().width`
   *  （jsdom 里量出来恒是 0，那样的断言对「偏移算对了没有」一无所知，所以这儿自己给宽度）。 */
  const fake = (widths: number[], rowCount = 3) => {
    const cells = (offsetWidth: number) => widths.map((w) => ({
      offsetWidth, // 陷阱值：实现若改用 offsetWidth（四舍五入成整数），下面那几条当场红
      style: {} as CSSStyleDeclaration,
      getBoundingClientRect: () => ({ width: w }),
    }))
    const rows = Array.from({ length: rowCount }, () => ({ cells: cells(999) }))
    return { rows } as unknown as HTMLTableElement
  }
  const lefts = (table: HTMLTableElement, j: number) =>
    table.rows.length ? Array.from({ length: table.rows.length }, (_, i) => table.rows[i].cells[j].style.left) : []
  const rights = (table: HTMLTableElement, j: number) =>
    table.rows.length ? Array.from({ length: table.rows.length }, (_, i) => table.rows[i].cells[j].style.right) : []

  it('前 n 列的 left 是「前面那几列加起来」：30 / 50 → 0 / 30 / 80', () => {
    const t = fake([30, 50, 70])
    applyFrozenOffsets(t, 2)
    expect(lefts(t, 0)).toEqual(['0px', '0px', '0px'])
    expect(lefts(t, 1)).toEqual(['30px', '30px', '30px'])
    // 第三列不冻（没轮到它）——但实现是整行写一遍，冻的那两列各自写；第三列一个字都没写
    expect(lefts(t, 2)).toEqual([undefined, undefined, undefined])
  })

  it('**右边那 m 列**的 right 是「右边那几列加起来」：70 / 50 → 0 / 70（从右往左）', () => {
    const t = fake([30, 50, 70])
    applyFrozenOffsets(t, 0, 2)
    // 最后一列贴右边 0、倒数第二列让开最后一列的宽
    expect(rights(t, 2)).toEqual(['0px', '0px', '0px'])
    expect(rights(t, 1)).toEqual(['70px', '70px', '70px'])
    // 没轮到的那一列一个字都没写
    expect(rights(t, 0)).toEqual([undefined, undefined, undefined])
    // 两头一起：各写各的，互不干扰
    const both = fake([30, 50, 70])
    applyFrozenOffsets(both, 1, 1)
    expect(lefts(both, 0)).toEqual(['0px', '0px', '0px'])
    expect(rights(both, 2)).toEqual(['0px', '0px', '0px'])
    expect(rights(both, 0)).toEqual([undefined, undefined, undefined])
    expect(lefts(both, 2)).toEqual([undefined, undefined, undefined])
    // 两边加起来超过列数时按「左边先占」夹（右边只拿剩下的那一列）
    const over = fake([30, 50, 70])
    applyFrozenOffsets(over, 2, 2)
    expect(lefts(over, 1)).toEqual(['30px', '30px', '30px'])
    expect(rights(over, 2)).toEqual(['0px', '0px', '0px'])
    expect(rights(over, 1)).toEqual([undefined, undefined, undefined])
  })

  it('小数宽度不做四舍五入：0.4 / 0.4 累出 0.8 而不是 1（十几列能差出 5px）', () => {
    const t = fake([0.4, 0.4, 0.4])
    applyFrozenOffsets(t, 3)
    expect(lefts(t, 2)).toEqual(['0.8px', '0.8px', '0.8px'])
  })

  it('每一行都写（表头冻住而正文不冻 = 正文从表头底下滑过去）', () => {
    const t = fake([30], 4)
    applyFrozenOffsets(t, 1)
    expect(lefts(t, 0)).toEqual(['0px', '0px', '0px', '0px'])
  })

  it('n = 0 / 没有行 / n 超过列数都不抛（夹到列数）', () => {
    const t = fake([30, 50])
    applyFrozenOffsets(t, 0)
    expect(lefts(t, 0)).toEqual([undefined, undefined, undefined])
    applyFrozenOffsets(t, 9)
    expect(lefts(t, 1)).toEqual(['30px', '30px', '30px'])
    expect(() => applyFrozenOffsets({ rows: [] } as unknown as HTMLTableElement, 2)).not.toThrow()
  })

  it('某一行比表头短时跳过那一格（同花顺式的不齐行不该让整列不冻）', () => {
    const t = fake([30, 50])
    // 把最后一行截短成一格
    const last = t.rows[t.rows.length - 1] as unknown as { cells: unknown[] }
    last.cells = last.cells.slice(0, 1)
    expect(() => applyFrozenOffsets(t, 2)).not.toThrow()
    expect(lefts(t, 0)).toEqual(['0px', '0px', '0px'])
  })
})

describe('补全列宽：量的是整列、只往上取整、钉住的列至少放得下标题（2026-09-26）', () => {
  /** 假表：`fillColWidths` 只碰 colgroup、两处 `getBoundingClientRect().width` 与两处 display
   *  （jsdom 里量出来恒是 0，那对「宽窄算对了没有」一无所知，所以这儿自己给宽度）。
   *
   *  `full` 是**整列**量一遍时每一格报的数（浏览器给的是「这一列所有格子的需要」里的最大值，
   *  表头那行在里面）；`head` 是**摘掉正文与合计行之后再量一遍**时表头报的数。两者故意给不同的
   *  值：实现读的是哪一份，从写进 colgroup 的宽度就看得出来。表头那几格还记着「量它的时候正文
   *  摘掉没有」（`sawHidden`）——第二遍没摘就量的话，那条断言当场红。
   *
   *  `span` 是**筛空**那副样子：正文里只剩一格横跨全表的空态提示（报出来的是整张表的宽度，
   *  与任何一列都不对应），量列宽时得绕过它。 */
  const fake = (o: { pin?: (number | undefined)[]; full: number[]; head?: number[]; foot?: boolean; span?: number }) => {
    const st = { hidden: false, sawHidden: false }
    const mk = (ws: number[], watch: boolean) => ws.map((w, i) => ({
      style: {} as CSSStyleDeclaration,
      getBoundingClientRect: () => {
        if (watch) st.sawHidden = st.hidden
        return { width: watch && st.hidden ? (o.head ?? o.full)[i] ?? w : w }
      },
    }))
    const cols = (o.pin ?? o.full.map(() => undefined)).map((w) => ({
      style: (w ? { width: `${w}px` } : {}) as CSSStyleDeclaration,
    }))
    const header = { cells: mk(o.head ?? o.full, true) }
    const body = { rows: o.span === undefined ? [{ cells: mk(o.full, false) }] : [{ cells: mk([o.span], false) }], style: { display: '' } as CSSStyleDeclaration }
    const foot = o.foot ? { rows: [], style: { display: '' } as CSSStyleDeclaration } : undefined
    const table = {
      style: {} as CSSStyleDeclaration,
      querySelector: () => ({ children: cols }),
      tHead: { rows: [header] },
      tBodies: [body],
      tFoot: foot,
    }
    // 摘正文那一步写的是 display，实现读的就是它——把假的 body/foot 的 display 与 st 绑起来
    for (const el of [body, foot]) {
      if (!el) continue
      Object.defineProperty(el.style, 'display', {
        get: () => (st.hidden ? 'none' : ''),
        set: (v: string) => { st.hidden = v === 'none' },
      })
    }
    return { table: table as unknown as HTMLTableElement, cols, st }
  }
  const widths = (cols: { style: CSSStyleDeclaration }[]) => cols.map((c) => c.style.width)

  it('没量过的列：量到的 86.41 写成 87（**只能往上取**，四舍五入成 86 就差 0.4px 装不下表头）', () => {
    // **第一列钉着**：这一条（以及下面几条）量的都是「钉过列宽的那张表怎么补全」，而
    // `fillColWidths` 从 2026-10-13 起**一列都没钉住就整只不动**（见那一组新用例）。产物那面
    // 本来就只在作者量过列宽时才出 `<colgroup>`，所以钉一列也是它唯一会走到的入口。
    const { table, cols } = fake({ pin: [84, undefined, undefined], full: [86.41, 100, 60.41] })
    fillColWidths(table)
    // 陷阱值 60.41 → 61 与 86.41 → 87：`Math.round` 会给出 60 / 86，那时表头那行盒超出内容盒
    // 0.4px，`.tfixed` 的 `text-overflow: ellipsis` 把**整条标题**换成「客户地区…」（真机上
    // 16 列的报表有 8 个标题如此）。这条断言就是那个缺陷的回归位。
    expect(widths(cols)).toEqual(['87px', '100px', '61px'])
    expect(table.style.minWidth).toBe('max-content')
  })

  it('钉住的列：窄过标题的抬到标题宽度（84 → 87），比标题宽的**原样不动**（200 → 200）', () => {
    const { table, cols } = fake({ pin: [84, 200], full: [86.41, 200], head: [86.41, 200] })
    fillColWidths(table)
    expect(widths(cols)).toEqual(['87px', '200px'])
  })

  it('全是钉住的列时也量标题那一遍（整列那一遍跳过）：40 → 87，真的读了 head 那一份数', () => {
    // full 给 0：实现若拿整列的量去写钉住的列，就一个数都写不进去，宽度原地停在 40 / 200
    const { table, cols } = fake({ pin: [40, 200], full: [0, 0], head: [86.41, 200] })
    fillColWidths(table)
    expect(widths(cols)).toEqual(['87px', '200px'])
  })

  it('量标题那一遍把正文与合计行**摘掉**再量，量完还原', () => {
    const { table, cols, st } = fake({ pin: [84], full: [86.41], head: [86.41], foot: true })
    fillColWidths(table)
    expect(st.sawHidden).toBe(true)
    expect(widths(cols)).toEqual(['87px'])
  })

  it('表被筛空：正文那格横跨全表的空态提示不当列宽用，改从表头那一行量', () => {
    // 那一格报的是**整张表**的宽度（288）。照格序对列的话 288 全记给第一列、后两列一个数都
    // 写不进去，`fixed` 布局下它俩只能平分剩下的——表头于是挤成一团（用户 2026-09-26 报的
    // 「筛选数据为空，表头就乱了」）。改之前这儿量出来的是 ['288px', undefined, undefined]。
    const { table, cols } = fake({ pin: [84, undefined, undefined], full: [86.41, 100, 60.41], head: [86.41, 100, 60.41], span: 288 })
    fillColWidths(table)
    expect(widths(cols)).toEqual(['87px', '100px', '61px'])
  })

  it('正文一行都没有（画布那面根本不画空态行）：退回表头最后一行，照旧量得出列宽', () => {
    const { table, cols } = fake({ pin: [84, undefined], full: [86.41, 100], head: [86.41, 100] })
    ;(table.tBodies[0] as unknown as { rows: unknown[] }).rows = []
    fillColWidths(table)
    expect(widths(cols)).toEqual(['87px', '100px'])
  })

  /** 🔴 **一列都没钉住 ⇒ 一根手指都不许动**（用户口径 2026-10-13：「表格始终显示着横向滚动条」）。
   *
   *  从前这里是不分青红皂白往下走的：把**每一列**按内容量出来写死，末尾再无条件来一句
   *  `min-width: max-content`。auto 布局里 `<col width>` 就是这一列的下限，于是表的最小宽成了
   *  「各列内容宽之和」（每列还各 `Math.ceil` 进了一位）——列一多必然超过卡片，画布外层那条
   *  `overflow: auto` 就**常驻**一条横向滚动条，而产物那一面同样的表（没有 colgroup）根本不滚：
   *  同一个东西两个样子。
   *
   *  判据取**进门那一刻**：这个函数自己会把宽度写回 `<col>`，跑过一趟之后每一列都有了
   *  `style.width`，拿它上一趟的成果当依据的话，这道早退永远不生效。 */
  it('一列都没钉住 ⇒ 一个数都不写、连 minWidth 都不碰（判据取进门那一刻，不能被自己上一趟骗了）', () => {
    const { table, cols } = fake({ full: [86.41, 100, 60.41], head: [86.41, 100, 60.41] })
    fillColWidths(table)
    expect(widths(cols)).toEqual([undefined, undefined, undefined])
    expect(table.style.minWidth).toBeUndefined()
    // 再跑一趟仍是老样子 —— 「写回宽度」不构成「下一趟就动手」的理由
    fillColWidths(table)
    expect(widths(cols)).toEqual([undefined, undefined, undefined])
    expect(table.style.minWidth).toBeUndefined()
  })

  it('没有 colgroup / 没有表头行都不抛', () => {
    expect(() => fillColWidths({ querySelector: () => null } as unknown as HTMLTableElement)).not.toThrow()
    // 空格子：colgroup 有一列没宽度、但没有正文行也没有表头行——一个数都量不出来，原样收场
    const bare = { querySelector: () => ({ children: [{ style: {} }] }), style: {}, tBodies: [], tHead: { rows: [] } }
    expect(() => fillColWidths(bare as unknown as HTMLTableElement)).not.toThrow()
  })
})

describe('对比卡真落到了卡片正文上（列 · 方向标 · 配色 · 迷你条）', () => {
  // 与合计/小计那两组同一个理由：上面比的是「内联源码 vs TS 侧」，两处一起没接上照样绿。
  // 这一组直接读渲染出来的 HTML。`compareModel` 自己的算法归 `report-compare.spec.ts`，
  // 这里只钉「标记确实按那个模型落了笔」。
  const html = (c: Partial<ReportComponent> = {}, result: CellValues = CMP_RESULT) =>
    cellBodyHtml({ ...CMP, ...c }, result, EMPTY, NO_MATCH, THEMES[0], true, undefined, undefined, CMP_LABELS)

  it('表头是注进来的那四个词，行是维度值 + 逐列的字', () => {
    const out = html()
    expect(out).toContain('<table class="cmp">')
    expect(out).toContain(
      '<th class="l"></th><th class="r">本期值</th><th class="r">基期</th><th class="r">增减</th><th class="r">增减幅</th><th class="l"></th>',
    )
    expect(out).toContain('<td class="l">华东</td>')
    // 300 vs 100：涨 200、涨一倍
    expect(out).toContain('▲ +200</td>')
    expect(out).toContain('<td class="r">+200.0%</td>')
    // 100 vs 150：跌 50
    expect(out).toContain('▼ -50</td>')
    expect(out).toContain('<td class="r">-33.3%</td>')
  })

  it('**没配条件格式**时：差额那一格按涨跌上色，其余格一格都不上色（本期那个数也涨了，但它不是结论）', () => {
    const t = THEMES[0]
    const out = html()
    expect(out).toContain(`<td class="r" style="color:${t.tone.good}">▲ +200</td>`)
    expect(out).toContain(`<td class="r" style="color:${t.tone.bad}">▼ -50</td>`)
    expect(out).toContain('<td class="r">300</td>')
    expect(out).toContain('<td class="r">100</td>')
  })

  it('对比条那一列是「一条轨 + 一处零线 + 上下两根横杠」，长度按整张卡的轨道比例', () => {
    const t = THEMES[0]
    const out = html()
    // 轨道比例：值域 0..300，零点在最左
    expect(out).toContain(`<i style="position:absolute;top:0;bottom:0;width:1px;left:0.000%;background:${t.page.cardBorder}"></i>`)
    // 华东：对照 100（三分之一，上行、次要色）
    expect(out).toContain(
      `<i style="position:absolute;top:0px;height:4px;min-width:1px;border-radius:2px;left:0.000%;width:33.333%;background:${t.page.muted}"></i>`,
    )
    // 华东：本期 300（满轨，下行、正文色）
    expect(out).toContain(
      `<i style="position:absolute;top:6px;height:4px;min-width:1px;border-radius:2px;left:0.000%;width:100.000%;background:${t.page.text}"></i>`,
    )
  })

  it('没有对照时只剩「本期」一列：另外五列的标记一个都不出', () => {
    const out = html({ compare: undefined })
    expect(out).toContain('<th class="l"></th><th class="r">本期值</th>')
    expect(out).not.toContain('基期')
    expect(out).not.toContain('增减')
    expect(out).not.toContain('<i style=')
  })

  it('有列、一行不剩时印那句「无匹配数据」（与表格同一句，跨源筛选下最常见）', () => {
    const out = html({}, { ...CMP_RESULT, rows: [], rowCount: 0 })
    expect(out).toContain(`<td class="l" colspan="6"><span class="muted">${NO_MATCH}</span></td>`)
  })

  it('连列都没有时印「无数据」，整张表都不画（没源 / 查不出来走这条）', () => {
    expect(html({}, NO_COLUMNS)).toBe(`<div class="muted">${EMPTY}</div>`)
  })

  it('维度值里的尖括号照旧转义（那一列的字也是数据，与表格同一套 `esc`）', () => {
    const out = html({}, { ...CMP_RESULT, rows: [['<b>&', 300, 100]] })
    expect(out).toContain('<td class="l">&lt;b&gt;&amp;</td>')
    expect(out).not.toContain('<b>')
  })

  /* 版面那五档（§22.10 S1–S3 + S5）。这一组只钉**标记**（哪个类、哪个变量、有没有那一段字）：
     数从哪儿来归 `report-compare.spec.ts`，画成什么样归各渲染面的 spec。 */
  const styled = (style: ReportCompareStyle) => html({ compare: { ...CMP.compare, style } })

  it('五档全缺省（连这个键都不写）**一个字节都不多写**：没有 style、没有那几个类、没有标题', () => {
    // 「老定义逐字节不变」这一条在这里的落法：把「没写 style」与「写了各档缺省值」两份对拍。
    // 两份必须是同一串——差一个字节就说明缺省档漏出去了一样东西（而屏幕上只是「看着差不多」）。
    const bare = html()
    expect(bare).toBe(html({ compare: { ...CMP.compare, style: {} } }))
    expect(bare).toBe(styled({ tier: 'body', density: 'cozy', zebra: false, head: 'plain' }))
    expect(bare).toContain('<table class="cmp">')
    expect(bare).not.toContain('cmp-title')
    expect(bare).not.toContain('--cmp-')
  })

  it('字号与行距走 table 上的变量（逐个格子写行内样式是几百个字节，与 `.pick-fade` 同一个理由）', () => {
    expect(styled({ tier: 'title' })).toContain('<table class="cmp" style="--cmp-px:18px">')
    expect(styled({ density: 'compact' })).toContain(
      '<table class="cmp" style="--cmp-hy:4px;--cmp-hx:8px;--cmp-ry:3px;--cmp-rx:8px">',
    )
    // 两档同时改时**拼在同一处**（分成两条 style 属性的话后面的会整个盖掉前面的）
    expect(styled({ tier: 'note', density: 'loose' })).toContain(
      '<table class="cmp" style="--cmp-px:12px;--cmp-hy:8px;--cmp-hx:12px;--cmp-ry:8px;--cmp-rx:12px">',
    )
  })

  it('隔行底色：类 + 一个颜色变量，色取自主题那条「字色压 5%」', () => {
    const out = styled({ zebra: true })
    expect(out).toContain('<table class="cmp zebra" style="--cmp-zebra:')
    expect(out).toContain(compareTint(THEMES[0]).zebra)
  })

  it('表头三档：`tinted` 加类加底色变量、`none` 加另一种类（那一行是**藏起来**，不是不写）', () => {
    const tinted = styled({ head: 'tinted' })
    expect(tinted).toContain('<table class="cmp tinted" style="--cmp-head:')
    expect(tinted).toContain(compareTint(THEMES[0]).head)
    // 三档走的是**同一个** `<thead>`：`none` 只是让 baseCss 把它藏起来（`display:none`）。
    // 不在这里省掉那一段的理由有二：①省了就要多一条「表头为空」的分支，而正文那行占位
    // 判断又得跟着它走；②列数、列宽那两处都还要读表头那行（`fillColWidths` 量标题那遍）。
    // 所以判据是**类**：`nohead` 在就往死里藏、不在就照画。
    expect(tinted).toContain('<thead><tr><th class="l"></th>')
    const none = styled({ head: 'none' })
    expect(none).toContain('<table class="cmp nohead">')
    expect(none).toContain('<thead><tr>')
  })

  it('表头不画时**占位那一行照旧要有**：它是正文区里唯一那行（少了它整张卡是空的）', () => {
    const out = html(
      { compare: { ...CMP.compare, style: { head: 'none' } } },
      { ...CMP_RESULT, rows: [], rowCount: 0 },
    )
    expect(out).toContain(`<td class="l" colspan="6"><span class="muted">${NO_MATCH}</span></td>`)
  })

  it('标题排在滚动区**之外**（跟着卡走，不跟着表横向滚走），字走 `esc`', () => {
    const out = styled({ title: '各区域 <销售> 对比' })
    expect(out).toContain('<div class="cell-body"><div class="cmp-title">各区域 &lt;销售&gt; 对比</div><div class="scroll">')
    // 放在 `<div class="scroll">` 前面才是「在外面」——放里面的话表一横滚标题就跟着跑
    expect(out.indexOf('cmp-title')).toBeLessThan(out.indexOf('class="scroll"'))
  })

  it('高亮命中与版面两套类**拼在同一个 class 上**（分成两条属性时后一条会盖掉前一条）', () => {
    const out = cellBodyHtml(
      { ...CMP, compare: { ...CMP.compare, style: { zebra: true, head: 'tinted' } } },
      CMP_RESULT, EMPTY, NO_MATCH, THEMES[0], true,
      undefined, undefined, CMP_LABELS, undefined, undefined, { value: '华东' },
    )
    expect(out).toContain('<table class="cmp zebra tinted pick-fade"')
  })

  /* 表尾合计行（§22.10 G3）。**要三样同时给到**（开关 + 文案 + 取数那一层回来的那一行），
     所以这一组用自己那套夹具：别的用例传的是「没文案」那一份，天然就没有这一行。 */
  const CMP_TOTALS: CellValues = { ...CMP_RESULT, totals: [400, 250] }
  const htmlTotals = (c: Partial<ReportComponent> = {}, result: CellValues = CMP_TOTALS) =>
    cellBodyHtml({ ...CMP, ...c }, result, EMPTY, NO_MATCH, THEMES[0], true, '合计', undefined, CMP_LABELS)

  it('合计那一行落成 `<tfoot>`：标记与表格那张卡**逐字同款**（加粗与那条上边框因此白拿）', () => {
    const t = THEMES[0]
    const out = htmlTotals({ compare: { ...CMP.compare, totals: true } })
    // 本期合计 400、对照合计 250（**按度量顺序取的那一格**，见 `report-compare` 的 `footer`）
    expect(out).toContain(
      '<tfoot><tr class="totals-row">'
      + '<td class="l">合计</td><td class="r">400</td><td class="r">250</td>'
      + `<td class="r" style="color:${t.tone.good}">▲ +150</td><td class="r">+60.0%</td>`,
    )
    // 它在 `</tbody>` **之后**：排序脚本遍历的是 `tBodies[0].rows`、淡化的也只看正文那几行，
    // 合计行因此天然排不动、淡不了（与它 `ri = -1` 同一条）
    expect(out.indexOf('<tfoot>')).toBeGreaterThan(out.indexOf('</tbody>'))
    // 对比条那一格是**空轨**：合计行没有迷你条（一行之和与单个分组比长短读不出东西）
    expect(out).toContain(
      '<td class="l"><span style="position:relative;display:inline-block;width:100%;min-width:48px;height:10px"></span></td>',
    )
  })

  it('开关／文案／取数那一行缺任何一样，`<tfoot>` 整段不出现（老定义因此逐字节不变）', () => {
    expect(htmlTotals()).not.toContain('<tfoot>')                                    // 没开开关
    expect(htmlTotals({ compare: { ...CMP.compare, totals: true } }, CMP_RESULT)).not.toContain('<tfoot>') // 取数没回来那一行
    expect(html()).not.toContain('<tfoot>')                                          // 没给文案（别的用例走的就是这一份）
    // 开了、也回来了，那就得有——否则上面三条断言证明不了什么
    expect(htmlTotals({ compare: { ...CMP.compare, totals: true } })).toContain('<tfoot>')
  })

  /* 条件格式（§22.10 G4）。规则 / 它的 `else` / `goodWhen` 三档谁赢**在模型里结算过一次**
     （见 `report-compare.spec.ts` 那组），这一面只钉「查表查出来的那一个色确实写进了 `style`」
     ——五个面各写一遍「先看规则再看 `tone`」的话，迟早有一面把顺序写反。 */
  it('配了条件格式：命中的按规则上色、没命中的走 `else`，两档**都压得住 `goodWhen`**', () => {
    const t = THEMES[0]
    const out = html({ format: [{ col: 'diff', kind: 'threshold', steps: [{ gte: 0, tone: 'warn' }], else: 'good' }] })
    // 华东 +200 命中 ≥0 ⇒ warn（同一张卡不配规则时它是 good，见上面那条）
    expect(out).toContain(`<td class="r" style="color:${t.tone.warn}">▲ +200</td>`)
    // 华南 -50 一档都不中 ⇒ `else` 的 good（按 `goodWhen` 本该是 bad）——这一格正是「谁赢」那一条
    expect(out).toContain(`<td class="r" style="color:${t.tone.good}">▼ -50</td>`)
  })

  it('本期 / 对照 / 差额率那三格也能上色（G4 之前它们**一格都不上色**）', () => {
    const t = THEMES[0]
    const out = html({ format: [{ col: 'cur', kind: 'threshold', steps: [{ gte: 200, tone: 'bad' }] }] })
    expect(out).toContain(`<td class="r" style="color:${t.tone.bad}">300</td>`)
    // 没配规则的那几格照旧一个 `style` 都不带（存量定义逐字节不变就落在这一句上）
    expect(out).toContain('<td class="r">100</td>')
    expect(out).toContain('<td class="r">+200.0%</td>')
  })

  it('表尾合计行走的是同一个 `cells`，规则在那一行上照样生效（命中与回落各一次）', () => {
    const t = THEMES[0]
    const cmp = { ...CMP.compare, totals: true }
    // 合计 400 vs 250：差额 +150。规则门槛 200 ⇒ 够不着 ⇒ 回落 `goodWhen`（涨 = good）
    const miss = htmlTotals({ compare: cmp, format: [{ col: 'diff', kind: 'threshold', steps: [{ gte: 200, tone: 'warn' }] }] })
    expect(miss).toContain(`<td class="r" style="color:${t.tone.good}">▲ +150</td>`)
    const hit = htmlTotals({ compare: cmp, format: [{ col: 'diff', kind: 'threshold', steps: [{ gte: 100, tone: 'warn' }] }] })
    expect(hit).toContain(`<td class="r" style="color:${t.tone.warn}">▲ +150</td>`)
  })
})

describe('KPI 卡上的涨跌徽标真落到了卡片正文上（T8）', () => {
  // 与对比卡那组同一个理由：上面比的是「内联源码 vs TS 侧」，两处一起没接上照样绿。
  // 这一组直接读渲染出来的 HTML，钉住那枚 `<span>` 的落点与配色；涨跌怎么算归
  // `report-compare.spec.ts`。
  const html = (c: Partial<ReportComponent> = {}, result: DatasetQueryResult = KPI_BADGE_RESULT) =>
    cellBodyHtml({ ...KPI_BADGE, ...c }, result, EMPTY, NO_MATCH, THEMES[0], true)

  it('徽标落在**数值那一段里面**（同一行），是枚 `<span class="kpi-badge">`', () => {
    const out = html()
    expect(out).toContain('<span class="kpi-badge"')
    // 600 vs 500：涨 20%，方向标与率都在
    expect(out).toContain('>▲ +20.0%</span>')
    // **不是另起一行**：它必须在 `.kpi-value` 那个 div 里——另起一行时卡片一矮就被挤掉，
    // 而挤掉的正是「这个数比上期怎么样」这句话本身
    expect(out).toMatch(/<div class="kpi-value has-tail"[^>]*><span class="kpi-num">600<\/span><span class="kpi-badge"/)
  })

  it('有尾巴时数值自己包一层 `.kpi-num`（长数值不许把徽标顶出卡片）', () => {
    // 判据是**两件事一起**：数值被单拎出来（只有它能收缩），而尾巴那两枚是它的兄弟。
    // 只钉 `has-tail` 的话，标记写了、数值还是光秃秃的文本节点，flex 那条规则就不生效
    // ——症状回到「屏幕上没有徽标、长图上有」，而那时标记看着是对的。
    const out = html()
    expect(out).toMatch(/<div class="kpi-value has-tail"[^>]*><span class="kpi-num">600<\/span><span class="kpi-badge"/)
    // 对照说明也在同一层（它只跟着徽标出，见 G2）
    const withVs = html({ compare: { baseline: { kind: 'const', value: 500, label: '较上月' } } })
    expect(withVs).toMatch(/<span class="kpi-num">600<\/span><span class="kpi-vs">较上月<\/span><span class="kpi-badge"/)
    // **没有尾巴时一个字节都不多写**：存量那张卡（不配对照）连 `has-tail` 都没有，
    // 数值还是光秃秃的文本——这条是「存量定义逐字节不变」在标记这一层的判据
    const plain = html({ compare: undefined })
    expect(plain).toContain('class="kpi-value"')
    expect(plain).not.toContain('has-tail')
    expect(plain).not.toContain('kpi-num')
  })

  it('`const`（手填的目标 / 预算）一样出徽标：KPI 上那一档比在对比卡上更常用', () => {
    const out = html({ compare: { baseline: { kind: 'const', value: 500 } } })
    expect(out).toContain('>▲ +20.0%</span>')
  })

  it('配色取主题的涨跌色档（`theme.tone`），不是写死的红绿', () => {
    const t = THEMES[0]
    expect(html()).toContain(`style="color:${t.tone.good}"`)
    // 成本类指标写 `down`：同一个数、同一个方向标，只有颜色反过来
    const down = html({ compare: { baseline: { kind: 'const', value: 500 }, goodWhen: 'down' } })
    expect(down).toContain(`style="color:${t.tone.bad}"`)
    expect(down).toContain('>▲ +20.0%</span>')
  })

  it('没配对照时**一枚徽标都不挂**（不是挂个灰色的 0%）', () => {
    const out = html({ compare: undefined })
    expect(out).not.toContain('kpi-badge')
    expect(out).toContain('<div class="kpi-value"')
  })

  it('对照那一侧没数时也不挂（窗没开 / 同期算不出来）', () => {
    expect(html({}, { ...KPI_BADGE_RESULT, rows: [[600, null]] })).not.toContain('kpi-badge')
  })

  it('持平那枚 `— 0.0%` **不上色**（0 既不正也不负，涂成绿的会让人以为涨了）', () => {
    const out = html({}, { ...KPI_BADGE_RESULT, rows: [[500, 500]] })
    expect(out).toContain('<span class="kpi-badge">— 0.0%</span>')
  })
})

describe('指标卡的版面与功能旋钮真落到了卡片正文上（§22.9）', () => {
  // 与上面 T8 那一组同一条理由：旋钮在文档里、类名在 CSS 里，两处各自都对、中间那一段没接上
  // 照样全绿。这一组直接读渲染出来的 HTML，钉住「哪个键变成了哪一段标记」。
  // 分档的**数值**（字号、行盒、徽标抬起几像素）归各面自己的 spec 与真机走查，不在这里比。
  const html = (c: Partial<ReportComponent> = {}, result: DatasetQueryResult = KPI_BADGE_RESULT) =>
    cellBodyHtml({ ...KPI, ...c }, result, EMPTY, NO_MATCH, THEMES[0], true)

  it('四档取值**无条件**拼在类名上：不写 `kpiStyle` 也带着缺省那一套（CSS 只认类名）', () => {
    expect(html()).toContain('<div class="kpi a-left v-middle t-body arr-stack">')
    expect(html({ kpiStyle: {} })).toBe(html())
  })

  it('S1/S3：对齐、垂直对齐、排布三个键各自变成一枚类名记号', () => {
    expect(html({ kpiStyle: { align: 'center' } })).toContain('<div class="kpi a-center v-middle t-body arr-stack">')
    expect(html({ kpiStyle: { valign: 'top' } })).toContain('<div class="kpi a-left v-top t-body arr-stack">')
    expect(html({ kpiStyle: { arrange: 'inline' } })).toContain('<div class="kpi a-left v-middle t-body arr-inline">')
  })

  it('S2：字号档进类名（`t-<档>`），**一个字号都不写在行内**——三面各算一份版面必然漂', () => {
    const out = html({ kpiStyle: { tier: 'title' } })
    expect(out).toContain('<div class="kpi a-left v-middle t-title arr-stack">')
    expect(out).not.toContain('font-size')
  })

  it('认不出的取值退回缺省（文档能手工改）：`tier: "huge"` 的后果是「还是 13/28」，不是白屏', () => {
    const 手改 = { align: 'middle', tier: 'huge', arrange: 'wrap' } as unknown as ReportComponent['kpiStyle']
    expect(html({ kpiStyle: 手改 })).toContain('<div class="kpi a-left v-middle t-body arr-stack">')
  })

  it('G1：写了 `title` 就用它当标签（没写还是算出来的那个）', () => {
    // 没写 `title` 时的标签是**算**出来的：有度量就印度量名、只有维度时才印那个维度的取值
    // （`kpiLabelOf`；下面那条测的就是这个三元表达式的两支）
    expect(html({}, KPI_RESULT)).toContain('<div class="kpi-label">销售金额合计</div>')
    expect(html({}, DIM_ONLY)).toContain('<div class="kpi-label">华东</div>')
    // 写了就一律用它——这正是 G1 要的那件事（作者固定一个标题，不必去改度量名）
    expect(html({ kpiStyle: { title: '本月销售额（元）' } }, KPI_RESULT))
      .toContain('<div class="kpi-label">本月销售额（元）</div>')
    expect(html({ kpiStyle: { title: '本月销售额（元）' } }, DIM_ONLY))
      .toContain('<div class="kpi-label">本月销售额（元）</div>')
    // 标题里的尖括号一样转义（与标签同一条：它也是数据）
    expect(html({ kpiStyle: { title: '<b>&' } }, KPI_RESULT)).toContain('<div class="kpi-label">&lt;b&gt;&amp;</div>')
  })

  it('S3 `valueOnly`：标签**整块不画**（留个空 div 会让 `.kpi` 那条 flex gap 白顶出一格）', () => {
    const out = html({ kpiStyle: { arrange: 'valueOnly' } }, KPI_RESULT)
    expect(out).not.toContain('kpi-label')
    expect(out).not.toContain('kpi-row')
    expect(out).toContain('<div class="kpi-value"')
  })

  it('S3 `inline`：标签与数值同包进一层 `.kpi-row`（谁在左谁在右由 CSS 摆）', () => {
    const out = html({ kpiStyle: { arrange: 'inline' } }, KPI_RESULT)
    expect(out).toMatch(/<div class="kpi-row"><div class="kpi-label">销售金额合计<\/div><div class="kpi-value"/)
    // `stack` 那一档没有这层壳——两档的差别必须是**结构**，不是同一个结构配两条 CSS
    expect(html({}, KPI_RESULT)).not.toContain('kpi-row')
  })

  it('G2：`baseline.label` 落成徽标**左边**那枚 `.kpi-vs`（「较上月」说的是在跟什么比）', () => {
    const out = html({ compare: { baseline: { kind: 'const', value: 500, label: '较上月' } } })
    expect(out).toContain('<span class="kpi-vs">较上月</span><span class="kpi-badge"')
    // 没填就是那枚光秃秃的徽标：一个「还没填完的槽位」不该凭空出现
    expect(html({ compare: { baseline: { kind: 'const', value: 500 } } })).not.toContain('kpi-vs')
    // 有对照、也填了「较上月」，但那一侧没数（徽标挂不出来）时，那句话也不单独挂着
    // ——读者会以为这是一个还没填完的槽位（`kind:'none'` 上连 `label` 都不合法，走不到）
    expect(html({ compare: { baseline: { kind: 'period', mode: 'prev', label: '较上月' } } }, KPI_RESULT))
      .not.toContain('kpi-vs')
  })

  it('G3：开了达成率才画 `.kpi-rate`，含那句读数与一条按 `ratio` 定长的尺子', () => {
    const out = html({ kpiStyle: { progress: true }, compare: { baseline: { kind: 'const', value: 500 } } })
    expect(out).toContain('<div class="kpi-rate">')
    expect(out).toContain('达成率 120.0%')
    // 600 / 500 = 1.2 ⇒ 条画满（夹在 0..1）；底槽是页面辅助色的一层淡版
    expect(out).toMatch(/<i style="width:100%;background:[^"]+"><\/i>/)
    expect(out).toContain('<span class="kpi-bar" style="background:')
  })

  it('G3：没开就不画（与「开着但整行不成立」输出**逐字节相同**——都没有那一行）', () => {
    const 开但没目标 = html({ kpiStyle: { progress: true } })
    const 没开 = html()
    expect(开但没目标).not.toContain('kpi-rate')
    expect(开但没目标).toBe(没开)
  })

  it('G3：目标为 0 时也整行不画（`t = 0` 无意义），条长不出现 `NaN`', () => {
    const out = html({ kpiStyle: { progress: true }, compare: { baseline: { kind: 'const', value: 0 } } })
    expect(out).not.toContain('kpi-rate')
  })

  it('G4：开了占比才画 `.kpi-share`，那句读数走**注进来的**那条文案', () => {
    // 600 / 2400 = 25%（分母是同一个筛选范围下、一个分组维度都不留的那一行，走 `values.share`）
    const out = html({ kpiStyle: { progress: true, share: true }, compare: { baseline: { kind: 'const', value: 500 } } }, WITH_SHARE)
    expect(out).toContain('<div class="kpi-share">')
    expect(out).toContain('占比 25.0%')
    // 那一行排在达成率**之后**、迷你趋势**之前**（三个读数自上而下：值 / 达成 / 占比 / 趋势）
    const 率 = out.indexOf('kpi-rate')
    const 占比 = out.indexOf('kpi-share')
    expect(率).toBeGreaterThan(-1)
    expect(占比).toBeGreaterThan(率)
  })

  it('G4：没开就不画（与「开着但没有分母」输出**逐字节相同**——都没有那一行）', () => {
    // 没有分组维度的卡就落在「没有分母」这一档：那张卡上这个数本来就是全量，占比恒 100%
    const 开但没分母 = html({ kpiStyle: { share: true } })
    expect(开但没分母).not.toContain('kpi-share')
    expect(开但没分母).toBe(html())
  })

  it('G4：分母 ≤ 0 时整行不画（0 是除零；负的全量下这句话本就不成立）', () => {
    for (const t of [0, -2400]) {
      const out = html({ kpiStyle: { share: true } }, { ...WITH_SHARE, share: [t] } as CellValues)
      expect(out, String(t)).not.toContain('kpi-share')
    }
  })

  it('G5：面积填在折线**下面**、末点单独一枚圆点，两者与折线同一份点', () => {
    const 带折线 = { ...KPI_BADGE_RESULT, spark: { labels: ['a', 'b', 'c'], values: [10, 30, 20] } } as CellValues
    const out = html({}, 带折线)
    // 面积那一笔排在最前（同一条线色的低透明一层底），透明度取 `SPARK.alpha`
    expect(out).toMatch(new RegExp(`fill-opacity="${SPARK.alpha}"`))
    const 底 = out.indexOf('fill-opacity=')
    const 线 = out.indexOf('stroke-width="2"')
    expect(底).toBeGreaterThan(-1)
    expect(底).toBeLessThan(线)
    // 末点是一段**零长度路径**（`l0,0` + 圆端帽）：`viewBox` 被横向拉伸，circle 会变成椭圆
    expect(out).toMatch(/d="M[\d.]+,[\d.]+ l0,0"/)
  })

  it('G5：断开处（`null`）面积跟着断——`M` 的条数因此翻倍', () => {
    // 一段里**少于两个点不产面积**（底边与顶边重合，填出来是零面积），所以断开那一段要够长
    const 断 = [10, 20, null, 30, 40]
    const 连 = [10, 20, 30, 40]
    const spark = (values: (number | null)[]) =>
      ({ ...KPI_BADGE_RESULT, spark: { labels: values.map((_, i) => `p${i}`), values } }) as CellValues
    // 一笔面积 + 一笔折线 + 一笔末点（零长度那一段也是 `M` 起头），所以不断开时是 3
    const 数M = (s: string) => (s.match(/ d="[^"]*"/g) ?? []).join('').split('M').length - 1
    expect(数M(html({}, spark(连)))).toBe(3)
    expect(数M(html({}, spark(断)))).toBe(5) // 前两笔各断成两段：面积两笔 + 折线两笔，末点照旧
    // 末点画在**最后一段**的末点上：断开时它仍在（那一枚不是「最后一个点有没有数」的判据）
    expect(html({}, spark(断))).toMatch(/d="M[\d.]+,[\d.]+ l0,0"/)
  })
})

describe('迷你趋势（T9）：四个渲染面共用的那条归一化折线', () => {
  // 这条线要在四个面上画（快照 HTML / 画布 / PNG / PPTX），而四个面的盒子尺寸各不相同
  // （CSS 栅格算出来的宽度、画布像素、EMU），所以中间那份**归一化点**是唯一的契约。
  // 这一组钉的就是它：谁自己去算「最高点贴顶」，那一条线就比别的面贴边一像素——
  // 肉眼分不出来，而这里当场红。
  /** 点比到 3 位小数——`sparkPathD` 本来也截到 3 位（0.92 这类十进制在二进制里是循环小数，
   *  逐字比会在末位差一丢丢）。那点差到不了产物里，但会让断言无缘无故地红。 */
  const pts = (vs: readonly (number | null)[]) =>
    sparkPoints(vs).map((p) => (p ? [Number(p[0].toFixed(3)), Number(p[1].toFixed(3))] : null))

  it('竖轴两端各留 8% 的边：极值不贴盒子边（描边有宽度，贴边会被裁掉半根）', () => {
    expect(pts([0, 100]).map((p) => p?.[1])).toEqual([0.92, 0.08])
  })

  it('全平的一条画在中线（0.5）：那是「一直没变」，不是「一直贴着上限」', () => {
    expect(pts([7, 7, 7]).map((p) => p?.[1])).toEqual([0.5, 0.5, 0.5])
  })

  it('横轴按序号均分，首尾正好是 0 与 1；单点时落中点（免得除零）', () => {
    expect(pts([1, 2, 3]).map((p) => p?.[0])).toEqual([0, 0.5, 1])
    expect(pts([5])).toEqual([[0.5, 0.5]])
  })

  it('`null` 原样保留、**仍占着横轴那一格**（那一期没有数，线要在那儿断开、但后面的点不能左移）', () => {
    expect(pts([1, null, 3])).toEqual([[0, 0.92], null, [1, 0.08]])
  })

  it('空数组 / 整条都是 null 都不抛（点仍是点，只是没得画）', () => {
    expect(sparkPoints([])).toEqual([])
    expect(sparkPoints([null, null])).toEqual([null, null])
  })

  it('`d` 在断开处起一条**新路径**（`M`），不是把两端连起来', () => {
    expect(sparkPathD(sparkPoints([1, 2, 3]))).toBe('M0,22.08 L50,12 L100,1.92')
    expect(sparkPathD(sparkPoints([1, null, 3]))).toBe('M0,22.08 M100,1.92')
  })

  it('一个点也没有时给空串——调用方据此整块不画（不是画一个没有 `d` 的 `<svg>`）', () => {
    expect(sparkPathD([])).toBe('')
    expect(sparkPathD(sparkPoints([null, null]))).toBe('')
  })

  /** 结果里带着那条折线（`CellValues.spark`，由 `sparkSeries` 换套维度另算一遍）。
   *  这里直接构造：这一组测的是**画**，不是算（算归 `report-dataset.spec.ts`）。 */
  const SPARK_RESULT = {
    ...KPI_RESULT,
    spark: { labels: ['2024-01', '2024-02', '2024-03'], values: [10, 30, 20] },
  } as CellValues

  const html = (result: DatasetQueryResult = SPARK_RESULT) =>
    cellBodyHtml(KPI, result, EMPTY, NO_MATCH, THEMES[0], true)

  it('结果是带着折线来的才画：`<svg>` 接在数值那一段后面，仍是同一个 `.kpi`', () => {
    const out = html()
    expect(out).toContain('<div class="kpi-spark">')
    // **不是第二张卡**：迷你趋势是这张卡的一个尾巴，拆出去就会跟着别的卡换行。
    // 那个 `[ "]` 是**两张卡都认**的写法：`§22.9` D1 之后每张卡的 class 上都跟着四档取值
    // （`a-left v-middle t-body arr-stack`），所以 `class="kpi"` 那个精确串已经不存在了——
    // 但「只有一张卡」这条判据要的正是「`kpi` 后面要么收引号、要么接着别的 class」。
    expect(out.match(/class="kpi[ "]/g)).toHaveLength(1)
    expect(out).toMatch(/<\/div><div class="kpi-spark">/)
  })

  it('结果里没有 `spark` 就一块都不画（没配的卡逐字与从前相同）', () => {
    expect(html(KPI_RESULT)).not.toContain('kpi-spark')
  })

  it('横轴交给卡片自己的宽度：`preserveAspectRatio="none"` + 描边不跟着缩（否则线会一头粗一头细）', () => {
    const out = html()
    expect(out).toContain(`viewBox="0 0 ${SPARK.w} ${SPARK.h}"`)
    // 缺了 `none` 时线只占卡片左边一小块；缺了 `non-scaling-stroke` 时竖轴被压扁、
    // 描边跟着缩成一根发丝——两个都不是报错，只是画歪了
    expect(out).toContain('preserveAspectRatio="none"')
    expect(out).toContain('vector-effect="non-scaling-stroke"')
  })

  it('线取页面辅助色（`theme.page.muted`），**不**跟条件格式走', () => {
    // KPI 上挂了 `{kind:'sign'}`，数值本身是带色的；线若跟着那个色，「绿线」与「数值是绿的」
    // 就混成一个意思。逐份主题比一遍，写死某个色板的那份在这里露馅。
    for (const theme of THEMES) {
      const out = cellBodyHtml(KPI, SPARK_RESULT, EMPTY, NO_MATCH, theme, true)
      expect(out, `主题 ${theme.ec.palette[0]} 的线色不对`).toContain(`stroke="${theme.page.muted}"`)
    }
  })

  it('内联的那份也算得出来（`sparkPoints`/`sparkPathD` 漏进 `FNS`、或 `SPARK` 漏进 `CONSTS` 时这条当场红）', () => {
    // 产物里那段 runtime 只有源码，它调谁就得把谁也带出去——漏一个的表现是 ReferenceError
    // （快照在用户拨筛选器时整片空白），而 TS 侧永远是绿的
    for (const theme of THEMES) {
      expect(BUNDLED.run.cellBodyHtml(KPI, SPARK_RESULT, EMPTY, NO_MATCH, theme, true)).toBe(
        cellBodyHtml(KPI, SPARK_RESULT, EMPTY, NO_MATCH, theme, true),
      )
    }
  })
})

describe('数字格式真落到了卡片正文上（不是「两边一起没接上」）', () => {
  // 上面那组比的是「内联源码 vs TS 侧」，两个同源实现——两处**一起**没接上（比如 `tableHtml`
  // 压根没把逐列的 fmts 传给它那两次 `numberText`）照样绿。这一组直接读渲染出来的 HTML，
  // 钉住那条线真接通了；`numberText` 自己的行为归 `report-format.spec.ts`。
  const FMT: ReportComponent['numberFormats'] = [{ col: '销售金额合计', decimals: 2, unit: '万元' }]

  it('表格：度量列按格式印，维度列原样', () => {
    const html = cellBodyHtml({ ...TABLE, numberFormats: FMT }, TABLE_RESULT, EMPTY, NO_MATCH, THEMES[0], true)
    expect(html, '小数位与单位都没接上').toContain('600.00万元')
    // 维度格逐字钉住：格式漏到维度列上时那句 `String(v)` 会带着 unit 一起印出来（`华东万元`）
    expect(html).toContain('>华东</td>')
    expect(html).not.toContain('华东万元')
  })

  it('KPI：那条不写 `col` 的格式作用在唯一那个度量上', () => {
    const html = cellBodyHtml(
      { ...KPI, numberFormats: [{ decimals: 1, unit: '元' }] },
      KPI_RESULT, EMPTY, NO_MATCH, THEMES[0], false,
    )
    expect(html).toContain('600.0元')
  })
})

/** 日期列的显示格式（A5）。月份是 `dimension`——**这正是这一条与数字格式在形态上的差别**：
 *  `numberFormats` 只认度量列（`FORMAT_COL_NOT_MEASURE`），日期格式只认日期列。 */
const DATE_TABLE_RESULT: DatasetQueryResult = {
  ok: true,
  columns: [
    { name: '月份', role: 'dimension', dateLike: true },
    { name: '销售金额合计', role: 'measure' },
  ],
  rows: [
    ['2026-09-01', 600],
    ['2026-10-01', 900],
  ],
  rowCount: 2,
}

describe('日期格式真落到了卡片正文上（不是「两边一起没接上」）', () => {
  // 与上面那一组同一条理由：内联源码 vs TS 侧是两个同源实现，一起没接上照样绿。这里读渲染出来的
  // HTML。`dateText` 自己的行为归 `report-format.spec.ts`。
  const T = { ...TABLE, dateFormats: [{ col: '月份', pattern: 'YYYY年M月' as const }] }

  it('表格：日期列按 pattern 印，别的列一个字节都不变', () => {
    const html = cellBodyHtml(T, DATE_TABLE_RESULT, EMPTY, NO_MATCH, THEMES[0], true)
    expect(html, '日期格式没接上（还是库里的 2026-09-01）').toContain('2026年9月')
    expect(html).not.toContain('2026-09-01')
    // 度量列仍在原路上：格式漏到它身上时 `600` 会变成一个认不出的日期原样返回
    expect(html).toContain('>600</td>')
  })

  it('合计行的那一列也按同一个 pattern（一列在明细与合计里两个样就是这功能最不该出的错）', () => {
    // 合计走的是 `totalsRow`——它和 `tableRenderRows` 是**两处**调用点，只接上一处的症状
    // 恰好就是「明细对了、合计没对」，所以单独钉一次
    const html = cellBodyHtml(
      { ...T, totals: true },
      { ...DATE_TABLE_RESULT, totals: [1500] }, EMPTY, NO_MATCH, THEMES[0], true, '合计',
    )
    expect(html).toContain('2026年9月')
    expect(html).toContain('1,500')
  })

  it('KPI：那条不写 `col` 的日期格式作用在唯一那个值上（值就是日期维度时）', () => {
    const kpi = { ...KPI, format: undefined, dateFormats: [{ pattern: 'YYYY-MM' as const }] }
    const html = cellBodyHtml(
      kpi,
      { ok: true, columns: [{ name: '月份', role: 'dimension' }], rows: [['2026-09-01']], rowCount: 1 },
      EMPTY, NO_MATCH, THEMES[0], false,
    )
    expect(html).toContain('2026-09')
  })

  it('没写 `dateFormats` 时那份结果逐字不变（这一轮对老报表是零改动）', () => {
    const html = cellBodyHtml(TABLE, DATE_TABLE_RESULT, EMPTY, NO_MATCH, THEMES[0], true)
    expect(html).toContain('2026-09-01')
    expect(html).not.toContain('2026年9月')
  })

  it('内联出去的那份也算得出同一个日期文本（`dateText` 漏进 `FNS` 时这条当场红）', () => {
    expect(BUNDLED.run.cellBodyHtml(T, DATE_TABLE_RESULT, EMPTY, NO_MATCH, THEMES[0], true)).toBe(
      cellBodyHtml(T, DATE_TABLE_RESULT, EMPTY, NO_MATCH, THEMES[0], true),
    )
  })
})

describe('数据条与图标集真落到了卡片正文上（C2）', () => {
  // 与上面两组同一条理由：读渲染出来的 HTML，而不是比「内联源码 vs TS 侧」那种同源实现。
  // 这一列是 600 / 900 / -1200 —— **有负值**是故意的：条长按整列最小→最大归一（不是零基线），
  // 所以 -1200 是空条、600 是 85.71%；零基线的话这两格分别是「没有」与 66.67%。
  const bar = (theme: ReportTheme) =>
    cellBodyHtml({ ...TABLE, format: [{ col: '销售金额合计', kind: 'bar' }] }, TABLE_RESULT, EMPTY, NO_MATCH, theme, true)
  const icon = (theme: ReportTheme) =>
    cellBodyHtml(
      { ...TABLE, format: [{ col: '销售金额合计', kind: 'icon', iconSteps: [
        { at: -2000, icon: 'down' }, { at: 0, icon: 'flat' }, { at: 700, icon: 'up' },
      ] }] },
      TABLE_RESULT, EMPTY, NO_MATCH, theme, true,
    )
  const cells = (html: string): string[] => html.match(/<td[^>]*>[\s\S]*?<\/td>/g) ?? []

  it('数据条：整列归一 · 半透明底 · 条不占列宽（绝对定位）', () => {
    const html = bar(THEMES[0])
    expect(cells(html)[1]).toContain('width:85.71%')   // 600
    expect(cells(html)[3]).toContain('width:100.00%')  // 900 = 列最大
    expect(cells(html)[5]).toContain('width:0.00%')    // -1200 = 列最小（不是「没有条」）
    expect(cells(html)[1]).toContain('position:absolute')
    expect(cells(html)[1]).toContain('background:rgba(22,119,255,0.3)') // 主题主色 + 30%
    expect(cells(html)[0], '维度列没有规则').not.toContain('<i ')
  })

  it('数据条：颜色从**传进来的主题**取（写死成 business 时这条当场红）', () => {
    expect(bar(THEMES[2])).toContain('rgba(17,17,17,0.3)') // customTheme 的 palette[0]
    expect(bar(THEMES[2])).not.toContain('rgba(22,119,255,0.3)')
  })

  it('图标集：取「at 不超过本格数值」的最高那档，颜色按图标语义取', () => {
    const html = icon(THEMES[0])
    expect(cells(html)[1]).toContain('fill="#8c8c8c"') // 600 → flat（中性 → page.muted）
    expect(cells(html)[3]).toContain('fill="#52c41a"') // 900 → up → tone.good
    expect(cells(html)[5]).toContain('fill="#cf1322"') // -1200 → down → tone.bad
    expect(cells(html)[1]).toContain('<path d="M3 7h10v2H3z"') // 内联 SVG，形状写死在产物里
    expect(cells(html)[1]).toMatch(/<svg[\s\S]*<\/svg>600<\/td>/) // 图标在数字前面
  })

  it('两样都不写时，产物**逐字不变**（那一层标记是条件吐出来的）', () => {
    const html = cellBodyHtml({ ...TABLE, format: [{ col: '销售金额合计', kind: 'scale' }] },
      TABLE_RESULT, EMPTY, NO_MATCH, THEMES[0], true)
    expect(html).not.toContain('<i ')
    expect(html).not.toContain('<svg')
    expect(html).not.toContain('position:relative')
  })

  it('内联出去的那份画得一模一样（`iconSvg`/`rgbaOf`/`ICON_PATHS` 漏进 FNS/CONSTS 时当场红）', () => {
    for (const [comp, theme] of [
      [{ ...TABLE, format: [{ col: '销售金额合计', kind: 'bar' }] }, THEMES[0]],
      [{ ...TABLE, format: [{ col: '销售金额合计', kind: 'icon', iconSteps: [{ at: 0, icon: 'warn' as const }] }] }, THEMES[1]],
    ] as [ReportComponent, ReportTheme][]) {
      expect(BUNDLED.run.cellBodyHtml(comp, TABLE_RESULT, EMPTY, NO_MATCH, theme, true)).toBe(
        cellBodyHtml(comp, TABLE_RESULT, EMPTY, NO_MATCH, theme, true),
      )
    }
  })
})

describe('高亮（D1.4）：命中的那格被标出来，其余在**容器**上淡下去', () => {
  // 三族的判据只有一条：**点击值 = 结果里第一个维度列上的某个取值**（与 `stampRows` 盖值、
  // 与图表那边 `withPick` 同一个口径）。这一组钉三件事：
  //   ① **一个数字都没动**——剥掉高亮那三处标记之后与不传 `pick` 逐字节相同；
  //   ② 标记落在**对的那一行 / 那一格**上（首维那一格，不是随便一格）；
  //   ③ 值不在这份结果里时**一个字节都不加**（D1.2 那条规矩：不是「全都淡着、一个也没标」）。
  const pick = (value: unknown) => ({ value })

  const html = (
    comp: ReportComponent,
    result: DatasetQueryResult | CellValues | undefined,
    p?: { value?: unknown } | null,
  ) => cellBodyHtml(comp, result, EMPTY, NO_MATCH, THEMES[0], true, undefined, undefined, CMP_LABELS, undefined, undefined, p)

  /** 把高亮那三处标记剥掉：①容器上那个系数变量；②容器上的 `pick-fade` 类；③`data-pick="1"`。
   *  **只剥这三样**——其余任何一个字节不同都算没通过，而这条断言要证的正是「数字一个都没动」。
   *  类名按**逐词**摘（不是整串替）：容器的类不止一个（`tfixed` / `kpi` / `cmp`），
   *  摘空了连 `class=""` 都不留——那份输出要与「不传 pick」逐字节相同，多一个空类就是多一个字节。 */
  const strip = (out: string): string =>
    out
      .replace(/ style="--sp-pick-fade:[^"]*"/g, '')
      .replace(/ class="([^"]*)"/g, (_m, cls: string) => {
        const kept = cls.split(' ').filter((c) => c && c !== 'pick-fade').join(' ')
        return kept ? ` class="${kept}"` : ''
      })
      .replace(/ data-pick="1"/g, '')

  it('表：命中那一行整行挂标记、首维那一格再挂一个——框只画在那一格上', () => {
    const out = html(TABLE, TABLE_RESULT, pick('华南'))
    // 那一行的**首维格**上挂着标记（框画在这一格上），整行也挂（那一行不淡）
    expect(out).toContain('<tr data-pick="1"><td class="l" data-pick="1">华南</td>')
    // 整张表一共**恰好两个**标记：整行的那个管「这一行别淡」，首维那个管「框画在哪」。
    // 数值列再挂一个的话，一行里会冒出两个框（相邻两格的框看着像一条粗线压在中间）
    expect(out.match(/data-pick/g)).toHaveLength(2)
    // 别的行一个标记都没有
    expect(out).toContain('<tr><td class="l">华东</td>')
  })

  it('表：容器上带 `pick-fade` 与那个系数；剥掉三处标记后与不传 `pick` 逐字节相同', () => {
    const out = html(TABLE, TABLE_RESULT, pick('华南'))
    // 系数只写在**容器**上（逐格写一遍是几百个行内样式）；`pick-fade` 与 `tfixed` 共用一个
    // 类属性（照抄那一段的取舍：各写一个 `class=` 就是后一个把前一个顶掉）
    expect(out).toContain('<table data-sortable class="pick-fade" style="--sp-pick-fade:0.45">')
    expect(strip(out)).toBe(html(TABLE, TABLE_RESULT))
    // 量过列宽的那张表同理：`tfixed` 得留着
    expect(html(TABLE_T6, TABLE_RESULT, pick('华南'))).toContain('class="tfixed pick-fade"')
  })

  it('值不在这份结果里 = 一个字节都不加（不是「全都淡着、一个也没标」）', () => {
    const plain = html(TABLE, TABLE_RESULT)
    expect(html(TABLE, TABLE_RESULT, pick('西南'))).toBe(plain)
    expect(html(TABLE, TABLE_RESULT, {})).toBe(plain)
    expect(html(TABLE, TABLE_RESULT, null)).toBe(plain)
    expect(html(TABLE, TABLE_RESULT, undefined)).toBe(plain)
    // 连**那张表自己的行**都不在（零行）：照样什么都不加
    expect(html(TABLE, ZERO_ROWS, pick('华东'))).toBe(html(TABLE, ZERO_ROWS))
  })

  it('系数取自卡片上的 `selectStyle.fade`，越界在这里再夹一次（sidecar 挡不住旧产物）', () => {
    const at = (fade: unknown) =>
      /--sp-pick-fade:([\d.]+)/.exec(
        html({ ...TABLE, selectStyle: { fade: fade as number } }, TABLE_RESULT, pick('华南')),
      )?.[1]
    expect(at(0)).toBe('0')
    expect(at(0.2)).toBe('0.2')
    // 上限 0.8 是刻意的：0.9 以上那一格基本看不见，读者会以为数据没了（方案 §3.2）
    expect(at(5)).toBe('0.8')
    expect(at(-1)).toBe('0')
    // 不是数的（旧产物、手拼的文档）落回缺省 0.45，不是 NaN——`NaN` 会让整条 calc 作废，
    // 症状是「淡得不彻底」，而屏幕上看着像是作者把 fade 配小了
    expect(at('0.3')).toBe('0.45')
    expect(at(undefined)).toBe('0.45')
  })

  it('KPI：命中就把框画在那个大数字上，标签与迷你趋势跟着淡下去', () => {
    const out = html(KPI, KPI_RESULT, pick('华东'))
    expect(out).toContain('<div class="kpi a-left v-middle t-body arr-stack pick-fade" style="--sp-pick-fade:0.45">')
    // 标记与条件格式那层行内色**同处一格**（`data-pick` 插在 `style` 前面）：那个数本身一字不动
    expect(out).toContain(`<div class="kpi-value" data-pick="1" style="color:${THEMES[0].tone.good}">600</div>`)
    expect(out.match(/data-pick/g)).toHaveLength(1)
    expect(strip(out)).toBe(html(KPI, KPI_RESULT))
  })

  it('KPI：卡上连维度列都没有时（`first < 0`）不标也不淡', () => {
    const measureOnly: DatasetQueryResult = {
      ok: true,
      columns: [{ name: '销售额', role: 'measure' }],
      rows: [[600]],
      rowCount: 1,
    }
    expect(html(KPI, measureOnly, pick('华东'))).toBe(html(KPI, measureOnly))
  })

  it('对比卡：整行不淡、框画在**标签格**上（数值那几格不挂标记）', () => {
    const out = html(CMP, CMP_RESULT, pick('华南'))
    expect(out).toContain('<tr data-pick="1"><td class="l" data-pick="1">华南</td>')
    // 差额那一格本来就有颜色档（涨绿跌红），再叠一个框就是两个强调互相盖
    expect(out).toContain(`<td class="r" style="color:${THEMES[0].tone.bad}">▼ -50</td>`)
    expect(out.match(/data-pick/g)).toHaveLength(2)
    expect(out).toContain('<table class="cmp pick-fade" style="--sp-pick-fade:0.45">')
    expect(strip(out)).toBe(html(CMP, CMP_RESULT))
  })

  it('多维对比卡：按**原始首维取值**命中，不是拿拼好的标签去比', () => {
    // 标签是多维拼出来的（`华东 · 甲`），拿它去比 `pick` 永远命中不了——配了日期格式的那一列
    // 更是两边压根不是同一个串（`2026年9月` vs 原始那个月值）。判据一律取原始行，与图表的
    // `withPick`、表格的 `stampRows` 同一条；这条用例咬的就是「别顺手用 `label`」。
    const two: CellValues = {
      ok: true,
      columns: [
        { name: '区域', role: 'dimension' },
        { name: '品类', role: 'dimension' },
        { name: '营业额', role: 'measure' },
        { name: '营业额 上年', role: 'measure' },
      ],
      rows: [
        ['华东', '甲', 300, 100],
        ['华东', '乙', 100, 150],
      ],
      rowCount: 2,
    }
    const out = html(CMP, two, pick('华东'))
    // 两行的首维都是「华东」，所以两行都命中——标签却是两个**不同的**串（没有一个等于 `华东`）
    expect(out).toContain('>华东 · 甲</td>')
    expect(out).toContain('>华东 · 乙</td>')
    expect(out.match(/data-pick/g)).toHaveLength(4)
  })

  it('配了排序与前 N：正文按那个次序落笔（§22.10 G2）', () => {
    // 算法那一半在 `report-compare.spec.ts`；这里只钉「正文这一面真按它落笔」。两条路各有一种
    // 静默失败：排序没落到这一面（模型排了、正文照旧按取数顺序画），以及截断画成了「画完再藏」
    // （那时迷你条的轨道还是按全部行定的，剩下的那几根长短对不上屏幕上看得到的那几根）。
    const desc = html({ ...CMP, compare: { baseline: { kind: 'measure' }, sort: { by: 'diff', dir: 'desc' } } }, CMP_RESULT)
    expect(desc.indexOf('<td class="l">华东</td>')).toBeLessThan(desc.indexOf('<td class="l">华南</td>'))
    const asc = html({ ...CMP, compare: { baseline: { kind: 'measure' }, sort: { by: 'diff' } } }, CMP_RESULT)
    expect(asc.indexOf('<td class="l">华南</td>')).toBeLessThan(asc.indexOf('<td class="l">华东</td>'))
    // 只看前 N：那一行**根本不画**（不是画出来再拿 CSS 藏掉）
    const one = html({ ...CMP, compare: { baseline: { kind: 'measure' }, sort: { by: 'diff' }, top: 1 } }, CMP_RESULT)
    expect(one).toContain('<td class="l">华南</td>')
    expect(one).not.toContain('华东')
  })

  it('内联出去的那份标得一模一样（`isPicked`/`pickFadeVar` 漏进 `FNS` 时当场红）', () => {
    // **这两个名字只有传了 `pick` 才走得到**：不补这条的话，名单漏了它们那一组照样全绿
    // （首屏是生成期塞好的静态正文，症状要等读者真点一下才出现）。
    const both = (
      comp: ReportComponent,
      result: DatasetQueryResult,
      p: { value?: unknown } | undefined,
      theme: ReportTheme,
    ) => {
      const args = [comp, result, EMPTY, NO_MATCH, theme, true, undefined, undefined, CMP_LABELS, undefined, undefined, p] as const
      expect(BUNDLED.run.cellBodyHtml(...args)).toBe(cellBodyHtml(...args))
    }
    for (const theme of THEMES) {
      // 真命中的三条（不命中的那些走的是早退那一支，标记那几行代码根本没被执行到）
      both(TABLE, TABLE_RESULT, pick('华南'), theme)
      both(KPI, KPI_RESULT, pick('华东'), theme)
      both(CMP, CMP_RESULT, pick('华南'), theme)
      // 不命中的那一条：两边的**早退**也得是同一条
      both(TABLE, TABLE_RESULT, pick('西南'), theme)
    }
  })
})

describe('内联的 chartOption 与 TS 侧逐字一致', () => {
  // 这一组是 `CHART_FNS` 那份内联名单的**唯一**守卫：内联出去的源码里，`chartOption` 是个
  // 光杆函数，它调谁就得把谁也带出去。漏一个的表现是 ReferenceError 而不是画错——所以
  // 「每种图型都真调一遍」就是这条边界的验收口径。
  for (const theme of THEMES) {
    for (const type of CHART_TYPES) {
      it(`${type} · ${theme.ec.palette[0]}`, () => {
        expect(BUNDLED.run.chartOption(chart(type), WIDE_CHART_RESULT, theme)).toEqual(
          chartOption(chart(type), WIDE_CHART_RESULT, theme),
        )
      })
    }

    it(`条形图带条件取色 · ${theme.ec.palette[0]}`, () => {
      const comp = chart('bar', [{ col: '销售额', kind: 'scale' }])
      expect(BUNDLED.run.chartOption(comp, CHART_RESULT, theme)).toEqual(chartOption(comp, CHART_RESULT, theme))
    })

    it(`全套样式也逐字一致 · ${theme.ec.palette[0]}`, () => {
      // 样式那几支会调到 `legendPos` 这些**只有写了 style 才走得到**的 helper；
      // 而 `withUnit` 那套是 `numberFormats` 才会走到的——两组都在这里带上，
      // 名单缺人那条边界看着仍是全绿的，直到用户在分享页上拨一下筛选、快照现场重算整片空白。
      const style: ReportChartStyle = {
        smooth: false,
        numbers: true,
        legend: 'top',
        radius: 6,
        zoom: true,
        refLine: { kind: 'value', value: 100 },
      }
      // 只给一部分度量写单位：这样轴名会**回落度量名**、每个系列标签各带自己的单位，
      // 两条分支（`axisName` / `withUnit`）一次都走到
      const numberFormats: ReportComponent['numberFormats'] = [
        { col: '开盘', unit: '万元' },
        { col: '收盘', unit: '元' },
      ]
      for (const type of CHART_TYPES) {
        expect(
          BUNDLED.run.chartOption(chart(type, undefined, style, numberFormats), WIDE_CHART_RESULT, theme),
        ).toEqual(chartOption(chart(type, undefined, style, numberFormats), WIDE_CHART_RESULT, theme))
      }
    })
  }

  it('取不到数时两边都回同一份空配置', () => {
    const comp = chart('bar')
    expect(BUNDLED.run.chartOption(comp, undefined, REPORT_THEMES.business)).toEqual(
      chartOption(comp, undefined, REPORT_THEMES.business),
    )
  })

  it('不传主题时落到同一个默认主题（源码里那个默认参数也在名单里）', () => {
    const comp = chart('pie')
    expect(BUNDLED.run.chartOption(comp, CHART_RESULT)).toEqual(chartOption(comp, CHART_RESULT))
  })

  it('显式传语言时内联的那份也一样（快照重画走的正是这条实参路径）', () => {
    // 上面那几轮都是**不传**语言、靠默认参数落到 `DEFAULT_LANG`；而快照里那段 runtime 是显式传的
    // （`CELL.chartOption(comp, result, THEME, L.locale)`）。内联出去的 `calNames` 若少带了什么，
    // 只在「拨一下筛选器」那条现场重算路径上现形——所以这里把实参那条路也走一遍
    for (const lang of ['zh-CN', 'en-US']) {
      expect(BUNDLED.run.chartOption(chart('calendar'), WIDE_CHART_RESULT, REPORT_THEMES.business, lang)).toEqual(
        chartOption(chart('calendar'), WIDE_CHART_RESULT, REPORT_THEMES.business, lang),
      )
    }
  })

  it('带 `pick` 时两边也一样（高亮那两个助手也在名单里）', () => {
    // D1.3 的 `withPick` / `pickFadeOf` 是**只有传 pick 才走得到**的两个函数：不带着 pick 跑一遍，
    // 名单里漏了它们这条边界看着仍是全绿的——直到读者在分享页上点一格，`ReferenceError` 落在
    // `paintCard` 里，症状是「点了没反应」，而且只有真点下去才看得见。
    const pick = { value: '1月' }
    for (const theme of THEMES) {
      for (const type of CHART_TYPES) {
        expect(BUNDLED.run.chartOption(chart(type), WIDE_CHART_RESULT, theme, undefined, { pick })).toEqual(
          chartOption(chart(type), WIDE_CHART_RESULT, theme, undefined, { pick }),
        )
      }
      // 没配 `selectStyle` 的走缺省那一档，配了的走 `pickFadeOf` 的取值那一支（两个分支各走一遍）
      const styled = { ...chart('bar'), onClick: 'select' as const, selectStyle: { fade: 0 } }
      expect(BUNDLED.run.chartOption(styled, WIDE_CHART_RESULT, theme, undefined, { pick })).toEqual(
        chartOption(styled, WIDE_CHART_RESULT, theme, undefined, { pick }),
      )
    }
  })
})

/** **量过的列排不下时按比例缩**（`fitWidths`，2026-09-25 修的存量缺陷）。
 *
 *  症状：`table-layout: fixed` 下，表宽 = max(容器的 100%, 量过的那些列之和)，多出来的宽度按列
 *  均分给**没量过**的那些。于是「量过的之和 > 卡片宽」时，没量过的那几列份额就是 **0**——它们的
 *  数不是被省略号截掉，是根本画不出来（D4.2 实测：16 列量了 8 列合计 976px，卡片 708px 时后 8 列
 *  各 0px；1440 上把三列各量到 500px 同样复现）。
 *
 *  这一组钉四件事：装得下时**一个数都不动**（存量报表逐字节不变）、排不下时按比例缩且**每一列
 *  都是正数**、没量过的那几列有地板、以及表的总宽恒 ≤ 卡片可用宽（四个面都不用横滑、也不溢出）。 */
describe('表格列宽排不下时按比例缩（`fitWidths`）', () => {
  const sum = (ws: (number | undefined)[]) => ws.reduce<number>((n, w) => n + (typeof w === 'number' ? w : 0), 0)

  it('装得下就一个数都不动（连没量过的那些原样是 `undefined`）', () => {
    const ws = [120, 100, undefined, undefined]
    expect(fitWidths(ws, 900)).toEqual(ws)
    expect(fitWidths(ws, 220 + 48 * 2)).toEqual(ws)   // 刚好够「量过的 + 两条地板」
  })

  it('一个都没量过 / 恰好都量过：原样返回（前者的缺陷谈不上，后者没有谁是 0）', () => {
    expect(fitWidths([undefined, undefined], 500)).toEqual([undefined, undefined])
    const all = [300, 300, 300]
    expect(fitWidths(all, 500)).toEqual(all)
  })

  it('排不下时按比例缩：每一列都是正数，总和 ≤ 卡片可用宽', () => {
    // D4.2 实测那一份：16 列、量了 8 列合计 976px，卡片可用 708px
    const avail = 708
    const ws = [120, 120, 160, 88, 180, 88, 110, 110, ...new Array(8).fill(undefined)]
    const out = fitWidths(ws, avail)
    expect(out).toHaveLength(16)
    expect(out.slice(0, 8).every((w) => typeof w === 'number' && w > 0)).toBe(true)
    // 没量过的那些仍是 `undefined`（它们不进 `<colgroup>` 的 width），但它们拿到的份额 = 剩下的
    expect(out.slice(8).every((w) => w === undefined)).toBe(true)
    expect(sum(out)).toBeLessThanOrEqual(avail)
    // 缩减是**等比例**的：作者量出来的相对关系一个都没变
    expect(out[0]! / out[1]!).toBeCloseTo(120 / 120, 5)
    expect(out[2]! / out[0]!).toBeCloseTo(160 / 120, 5)
    expect(out[4]! / out[3]!).toBeCloseTo(180 / 88, 5)
  })

  it('没量过的那几列有地板（至少 48 = 运行时拖列宽那个地板），但最多只占可用宽的 40%', () => {
    const avail = 708
    const ws = [400, 400, 400, ...new Array(10).fill(undefined)]   // 10 条地板要 480，超过 40% 那档
    const out = fitWidths(ws, avail)
    const left = avail - sum(out)
    expect(left).toBeGreaterThan(0)                       // 没量过的那些一定分得到东西（不是 0px）
    expect(left / 10).toBeGreaterThan(0)
    expect(left).toBeCloseTo(avail * 0.4, 5)              // 顶到 40% 那档
    expect(sum(out)).toBeLessThanOrEqual(avail)
  })
})

/** 指标卡那几份取值名单的**跨语言镜像**（`§22.9` D1/D2/S3）。
 *
 *  为什么要有：这三份名单在四处各有一份写法——TS 的常量（面板下拉与五面渲染读它）、sidecar 的
 *  白名单（`report_schema` 的 `KPI_TIERS` / `KPI_ARRANGES` / `KPI_STYLE_KEYS`，落盘校验读它）、
 *  以及协议里的联合类型。任一处漂了，症状都不是报错而是**静默**：面板给得出的档位保存时被判非法，
 *  或者模型写进来的档位渲染面认不出、悄悄退回 `body`——后者在读者眼里是「这张卡的字号没生效」。
 *  抠字面量那条路数与 `report-text.spec.ts` 的 `pyTuple` 逐字同款。 */
function pyTuple(module: string, name: string): string[] {
  const src = readFileSync(new URL(`../../src-tauri/resources/office-service/office_service/${module}`, import.meta.url), 'utf8')
  const at = src.indexOf(`${name} = (`)
  expect(at, `${module} 里没有 ${name}`).toBeGreaterThan(0)
  const open = src.indexOf('(', at)
  const body = src.slice(open + 1, src.indexOf(')', open))
  return [...body.matchAll(/"([^"]*)"/g)].map((m) => m[1])
}

/** 同上，抠一个**字符串集合**字面量：`KPI_STYLE_KEYS = {"align", …}`。 */
function pySet(module: string, name: string): string[] {
  const src = readFileSync(new URL(`../../src-tauri/resources/office-service/office_service/${module}`, import.meta.url), 'utf8')
  const at = src.indexOf(`${name} = {`)
  expect(at, `${module} 里没有 ${name}`).toBeGreaterThan(0)
  const open = src.indexOf('{', at)
  const body = src.slice(open + 1, src.indexOf('}', open))
  return [...body.matchAll(/"([^"]*)"/g)].map((m) => m[1])
}

describe('指标卡的取值名单跨语言镜像', () => {
  it('字号档四档两边一致，且**同序**（`body` 必须是缺省那一档）', () => {
    expect(pyTuple('report_schema.py', 'KPI_TIERS')).toEqual([...KPI_TIER_ORDER])
    expect(KPI_TIER_ORDER).toContain('body')
    // 缺省档就是 `body`：`kpiSpecOf` 里那个兜底与「不写 `tier` 等于什么」是同一件事
    expect(kpiSpecOf({}).tier).toBe('body')
  })

  it('排布三档两边**成员**一致（顺序有意不同：面板按「省地方 → 费地方」排给作者看）', () => {
    expect([...KPI_ARRANGE_ORDER].sort()).toEqual([...pyTuple('report_schema.py', 'KPI_ARRANGES')].sort())
    expect(kpiSpecOf({}).arrange).toBe('stack')
  })

  it('`kpiStyle` 认得的六个键两边一致——面板写的就是 sidecar 收的', () => {
    // 从**归一化后的形状**取：`KpiSpec` 的键就是那六项（`title` 可缺省，所以并上一个已写的样例）
    const keys = Object.keys(kpiSpecOf({ kpiStyle: { title: 'x' } }))
    expect(keys.sort()).toEqual([...pySet('report_schema.py', 'KPI_STYLE_KEYS')].sort())
  })
})

/* ------------------------------ 卡片头（`head`，2026-10-14） ------------------------------ */

describe('🔴 卡片头：读数、拼串、与「没有头逐字节不变」', () => {
  const theme = REPORT_THEMES.business
  const withHead = (head: ReportComponent['head']): ReportComponent => ({ ...TABLE, head })

  it('两项都空 ⇒ `null`（整棵 `head` 不写 = 今天的样子）', () => {
    expect(headSpecOf(TABLE)).toBeNull()
    expect(headSpecOf(withHead({}))).toBeNull()
    expect(headSpecOf(withHead({ title: '   ', subtitle: ' ' }))).toBeNull()
  });

  it('两端空白去掉；`align` 缺省取传进来的那个（第 2 期的「报表级默认」从这一格接）', () => {
    expect(headSpecOf(withHead({ title: '  销售  ' }))).toEqual({ title: '销售', subtitle: '', align: 'left' })
    expect(headSpecOf(withHead({ title: 'a' }), 'center')).toMatchObject({ align: 'center' })
    expect(headSpecOf(withHead({ title: 'a', align: 'right' }), 'center')).toMatchObject({ align: 'right' })
  });

  it('🔴 **不拿 `kpiStyle.title` 兜底** —— 那是「值本身」的标签（印在卡里），硬兜会把同一句印两遍', () => {
    expect(headSpecOf({ ...KPI, kpiStyle: { title: '华东区' } })).toBeNull()
  });

  it('🔴 有头 ⇒ 正文被套进那只「吃剩下的高」的盒子，**原来那段一个字节不动**', () => {
    const plain = cellBodyHtml(TABLE, TABLE_RESULT, EMPTY, NO_MATCH, theme, true)
    const headed = withHead({ title: '销售', subtitle: '2026 上半年', align: 'center' })
    expect(cellBodyHtml(headed, TABLE_RESULT, EMPTY, NO_MATCH, theme, true)).toBe(
      headHtml(headed) + `<div class="cbody" style="flex:1 1 auto;min-height:0">${plain}</div>`,
    )
    // 没有头那一支：**逐字节就是原来那段**（不套盒子、不多一个字节）
    expect(cellBodyHtml(TABLE, TABLE_RESULT, EMPTY, NO_MATCH, theme, true)).toBe(plain)
  })

  it('🔴 那只盒子是**承重的**：正文里那些 `height:100%` 量的必须是「头下面那一块」', () => {
    // 用户 2026-10-14 报「添加了标题，预览不显示」之后顺着查出来的另一半：头直接摆在正文上面时，
    // `.cell-body{height:100%}` 仍然是**整格**的高 ⇒ 正文被头顶出卡片、底下被 `.cell{overflow:hidden}`
    // 裁掉一截（表格少最后一行、图少一行刻度）。判据钉两件事：盒子在、且那一格自己变成了 flex 列
    // （没有 `display:flex` 的话 `flex:1 1 auto` 无从谈起）。
    const headed = withHead({ title: '销售' })
    const html = cellBodyHtml(headed, TABLE_RESULT, EMPTY, NO_MATCH, theme, true)
    expect(html).toContain('<div class="cbody" style="flex:1 1 auto;min-height:0">')
    expect(headCellDecl(headed)).toBe(';display:flex;flex-direction:column')
    // 没有头 ⇒ **空串**（`componentHtml` 把它拼在那一格的 `style` 尾巴上，空串 = 一个字节不多）
    expect(headCellDecl(TABLE)).toBe('')
  })

  it('🔴 头占的高（`headPxOf`）与拼出来的那几行**同一组数**', () => {
    expect(headPxOf(TABLE)).toBe(0)
    expect(headPxOf(withHead({ title: 'a' }))).toBe(HEAD_TITLE_H + HEAD_GAP)
    expect(headPxOf(withHead({ subtitle: 'b' }))).toBe(HEAD_SUB_H + HEAD_SUB_GAP + HEAD_GAP)
    expect(headPxOf(withHead({ title: 'a', subtitle: 'b' }))).toBe(HEAD_TITLE_H + HEAD_SUB_H + HEAD_SUB_GAP + HEAD_GAP)
    // 🔴 与 `headHtml` 里那几个数**逐字对上**：对不上就是「头 36、正文按 28 扣」，
    //    差的那几像素正好是图底下那行刻度（图的容器 / 打印页那张位图都按 `headPxOf` 往下挪）
    const html = headHtml(withHead({ title: 'a', subtitle: 'b' }))
    expect(html).toContain(`line-height:${HEAD_TITLE_H}px`)
    expect(html).toContain(`line-height:${HEAD_SUB_H}px`)
    expect(html).toContain(`margin-top:${HEAD_SUB_GAP}px`)
    expect(html).toContain(`margin-bottom:${HEAD_GAP}px`)
  });

  it('对齐落在那一块上，两行都**一行到底**（超了省略号）', () => {
    const html = headHtml(withHead({ title: '销售', align: 'right' }))
    expect(html).toContain('text-align:right')
    expect(html).toContain('text-overflow:ellipsis')
    // 🔴 **显式撑满**（用户口径 2026-10-14：「组件中的整体样式要撑满」）：正文那一层在几个型里是
    //    flex，不写宽度这一块头会被缩成内容宽 —— 那时 `text-align` 相对的是一个比卡片窄的盒子。
    expect(html).toContain('width:100%')
  });

  it('🔴 内联进产物的那一份也认（`headSpecOf`/`headHtml`/`cellInnerHtml` 都必须在名单里）', () => {
    const headed = withHead({ title: '销售', subtitle: '副标题' })
    expect(BUNDLED.run.cellBodyHtml(headed, TABLE_RESULT, EMPTY, NO_MATCH, theme, true)).toBe(
      cellBodyHtml(headed, TABLE_RESULT, EMPTY, NO_MATCH, theme, true),
    )
  });
});

describe('🔴 报表级默认对齐（`headWithDefault`）：整份一档 + 单卡覆盖', () => {
  it('没自己写对齐的卡跟着整份那一档走', () => {
    const bare = { ...TABLE, head: { title: '销售' } }
    expect(headWithDefault(bare, 'center').head?.align).toBe('center')
  });

  it('🔴 自己写了就**听它的**（单卡覆盖压过整份那档）', () => {
    const own = { ...TABLE, head: { title: '销售', align: 'right' as const } }
    expect(headWithDefault(own, 'center').head?.align).toBe('right')
  });

  it('没有头的件**原样返回同一个对象**（不白造一份副本）', () => {
    expect(headWithDefault(TABLE, 'center')).toBe(TABLE)
  });

  it('本来就等于默认时也不新建（渲染每帧都调它）', () => {
    const same = { ...TABLE, head: { title: 'a', align: 'center' as const } }
    expect(headWithDefault(same, 'center')).toBe(same)
  });
});
