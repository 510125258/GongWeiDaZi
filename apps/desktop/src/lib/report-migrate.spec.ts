/** 报表文档的**读入迁移**，以及「整份 `ReportDoc` 只有一个入口」那条源码守卫。
 *
 *  这份测试存在的理由与 `report-chart-types.spec.ts` 那几组镜像同款：漂了不会报错，只会在用户
 *  那儿表现成别的东西。这里钉三件事——
 *   ① **迁移本身**：`chart.style.unit` → `numberFormats[].unit`，以及**数字格式的老三位**
 *      （`decimals`/`unit`/`percent`）→ `template`（第 ③ 期）。旧文档不迁移，就再也存不回去
 *      （sidecar 那两份白名单 `CHART_STYLE_KEYS` / `NUMBER_FORMAT_KEYS` 都已除名，一存一个
 *      `BAD_CHART_STYLE` / `BAD_NUMBER_FORMAT`）。
 *   ② **观感不变**：迁移后的轴名与 `style.unit` 那个时代**逐字相同**（第 ③ 期起那个单位住在
 *      模板末尾，由 `report-format.unitOfFormat` 认回来）。这是「旧文档不回归」的根据，
 *      也是这次删键敢删的理由；配一条阳性对照证明今天没有任何代码还记得那个旧键。
 *   ③ **迁移只有一处**：新加一处裸读，就会有一批旧文档永远打不开——而那批文档恰恰是
 *      「用户还没来得及编辑」的那些，最难被当场发现。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { measureColumns, migrateReportDoc } from './report-migrate'
import { numberText } from './report-format'
import { hostlessFilterIds } from './report-design'
import { chartOption } from './report-chart'
import type {
  DatasetQueryResult,
  DatasetQuerySpec,
  ReportChartStyle,
  ReportComponent,
  ReportDoc,
} from './office-client'

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 一份**旧**文档里的图表组件：`chart.style.unit` 还在。
 *
 *  今天的 `ReportChartStyle` 已经没有这个键了（那正是要迁移的理由），所以这里得绕一下类型——
 *  绕的这一步就是「它是一份历史文件」这件事在类型系统里的样子。 */
function legacyChart(
  id: string,
  measures: NonNullable<DatasetQuerySpec['measures']>,
  style: Record<string, unknown>,
  extra: Partial<ReportComponent> = {},
): ReportComponent {
  return {
    id,
    type: 'chart',
    layout: { x: 0, y: 0, w: 6, h: 6 },
    data: { query: { dimensions: ['地区'], measures } },
    chart: { type: 'bar', style: style as unknown as ReportChartStyle },
    ...extra,
  }
}

function docOf(...components: ReportComponent[]): ReportDoc {
  return {
    version: '1.0',
    report: { name: '旧报表', theme: 'business', view: 'flow' },
    dataSources: [{ id: '销售', datasetId: 'd1' }],
    pages: [{ id: 'p_1', title: '概览', components }],
  }
}

/** 与上面那份 `query` 对得上的一轮取数：一维度一度量，度量列名 = 字符串条目本身。 */
const RESULT: DatasetQueryResult = {
  ok: true,
  columns: [
    { name: '地区', role: 'dimension' },
    { name: '销售额', role: 'measure' },
  ],
  rows: [
    ['华东', 1200],
    ['华南', 800],
  ],
  rowCount: 2,
}

// ---------------------------------------------------------------------------
// measureColumns：与 query_dsl._default_alias 同一批形状
// ---------------------------------------------------------------------------

describe('measureColumns：度量 → 输出列名', () => {
  /** 右侧那列是 `report_schema.query_dsl._default_alias` 的结果（`alias or agg(column)`，
   *  无 column 的 count 写 `count(*)`）。**形状要与 Python 侧逐个对齐**：迁移写错列名会被
   *  sidecar 判成 `UNKNOWN_COLUMN`，把一份本来好好的报表判死。 */
  const cases: [string, DatasetQuerySpec['measures'], string[]][] = [
    ['字符串 = 语义度量名本身', ['销售额'], ['销售额']],
    ['对象给了 alias', [{ agg: 'sum', column: '订单数', alias: '订单数合计' }], ['订单数合计']],
    ['对象没给 alias → agg(column)', [{ agg: 'avg', column: '单价' }], ['avg(单价)']],
    ['count 没给 column → count(*)', [{ agg: 'count' }], ['count(*)']],
    ['空 alias 当作没写（Python 那边是 `alias or …`）', [{ agg: 'sum', column: 'x', alias: '' }], ['sum(x)']],
    ['混合且保持原序', ['销售额', { agg: 'count' }, { agg: 'sum', column: '数量', alias: '件数' }], ['销售额', 'count(*)', '件数']],
    ['没写 measures', undefined, []],
    ['measures 是空数组', [], []],
  ]

  for (const [label, measures, want] of cases) {
    it(label, () => {
      expect(measureColumns({ measures })).toEqual(want)
    })
  }
})

// ---------------------------------------------------------------------------
// 迁移
// ---------------------------------------------------------------------------

describe('migrateReportDoc：旧 chart.style.unit → numberFormats', () => {
  it('每个度量列各得一条**折好的模板**，`unit` 键被删掉（留着就是「两个都写了听谁的」）', () => {
    const comp = legacyChart('c_1', ['销售额', { agg: 'count' }], { numbers: true, unit: '万元' })
    const doc = docOf(comp)
    migrateReportDoc(doc)

    // 第 ③ 期起落盘的口径只有 `col` + `template`：`style.unit` 这一趟搬进 `numberFormats`
    // 之后**紧接着**被折成模板（`report-migrate.migrateNumberFormats`），两趟是同一次读入里走的。
    // 轴名那个「万元」由 `report-format.unitOfFormat` 从模板末尾认回来（见本文件最末那一组）。
    expect(comp.numberFormats).toEqual([
      { col: '销售额', template: '#,##0.###万元' },
      { col: 'count(*)', template: '#,##0.###万元' },
    ])
    expect(comp.chart?.style).toEqual({ numbers: true })
    expect('unit' in (comp.chart?.style ?? {})).toBe(false)
  })

  it('幂等：跑两遍与跑一遍逐字相同', () => {
    const comp = legacyChart('c_1', ['销售额'], { unit: '万元' })
    const doc = docOf(comp)
    const once = structuredClone(migrateReportDoc(doc))
    const twice = structuredClone(migrateReportDoc(migrateReportDoc(doc)))
    expect(twice).toEqual(once)
    expect(comp.numberFormats).toEqual([{ col: '销售额', template: '#,##0.###万元' }])
    // 第二遍**一个字节都不动**：老键已经没有了，`migrateNumberFormats` 原数组返回
    const list = comp.numberFormats
    migrateReportDoc(docOf(comp))
    expect(comp.numberFormats).toBe(list)
  })

  it('已经写了 `numberFormats` 的：**不覆盖** `style.unit`（那个键照样删），但里面的老键照折', () => {
    const own = [{ col: '销售额', decimals: 2 }]
    const comp = legacyChart('c_1', ['销售额'], { unit: '万元' }, { numberFormats: own })
    migrateReportDoc(docOf(comp))

    // 「不覆盖」说的是 `style.unit` 不往自己配过的那条上再塞一个单位；而 `decimals` 这类老键
    // 是**协议层面退休**的东西，一律折成模板（否则这份文档存不回去）
    expect(comp.numberFormats).toEqual([{ col: '销售额', template: '#,##0.00' }])
    expect(comp.chart?.style).toEqual({})
  })

  it('单位是空串 / 全空白 / 不是字符串 → 只删键，不塞 numberFormats', () => {
    for (const bad of ['', '   ', 123, null, { x: 1 }]) {
      const comp = legacyChart('c_1', ['销售额'], { unit: bad })
      migrateReportDoc(docOf(comp))
      expect(comp.numberFormats, `unit=${JSON.stringify(bad)} 不该生出格式条目`).toBeUndefined()
      expect('unit' in (comp.chart?.style ?? {})).toBe(false)
    }
  })

  it('一个度量都没有的 chart：同样只删键（空数组与「没写」在协议上是两种形状）', () => {
    const comp = legacyChart('c_1', [], { unit: '万元' })
    migrateReportDoc(docOf(comp))
    expect(comp.numberFormats).toBeUndefined()
    expect(comp.chart?.style).toEqual({})
  })

  it('没写 style 的图表一字不动（迁移不凭空造一棵 style）', () => {
    const comp: ReportComponent = {
      id: 'c_1',
      type: 'chart',
      layout: { x: 0, y: 0, w: 6, h: 6 },
      data: { query: { measures: ['销售额'] } },
      chart: { type: 'bar' },
    }
    migrateReportDoc(docOf(comp))
    expect(comp.chart).toEqual({ type: 'bar' })
  })

  it('没有老键的组件一字不动（迁移不凭空造东西）', () => {
    // 这一条原来说的是「别的组件类型不碰」——第 ③ 期起**类型不再是判据**了：老键出现在哪里
    // 就折到哪里（表、图、KPI 一样），所以这里改成「**没有老键**才不碰」，那才是真正的边界。
    const table: ReportComponent = {
      id: 'c_2',
      type: 'table',
      layout: { x: 0, y: 0, w: 6, h: 6 },
      data: { query: { dimensions: ['地区'], measures: ['销售额'] } },
      numberFormats: [{ col: '销售额', template: '#,##0.00' }, { template: '0.0%' }],
    }
    const doc = docOf(table)
    doc.report.numberFormats = [{ template: '#,##0 元' }]
    const before = structuredClone(doc)
    migrateReportDoc(doc)
    expect(doc).toEqual(before)
  })

  it('shape 半残的文档不炸（迁移跑在**校验之前**，不能反过来被坏文档带崩）', () => {
    for (const bad of [{}, { pages: [] }, { pages: [{}] }, { pages: [{ components: [] }] }]) {
      expect(() => migrateReportDoc(bad as ReportDoc)).not.toThrow()
    }
  })

  it('多页多组件一起走（迁移是整份文档的，不是第一个图表）', () => {
    const a = legacyChart('c_1', ['销售额'], { unit: '万元' })
    const b = legacyChart('c_2', ['销售额'], { unit: '元' })
    const doc = docOf(a)
    doc.pages.push({ id: 'p_2', title: '明细', components: [b] })
    migrateReportDoc(doc)
    expect(b.numberFormats).toEqual([{ col: '销售额', template: '#,##0.###元' }])
  })
})

// ---------------------------------------------------------------------------
// 迁移之二：筛选器的落脚点
// ---------------------------------------------------------------------------

/** 有报表级 `filters`、整份文档却**一个筛选器格子都没有**的存量形状。
 *
 *  这是 2026-09-27 之前 AI 与设计器都会产出的那种文档：那条栏靠正文上方一条**回落栏**顶替。
 *  那条栏撤掉之后，这种文档里那几条筛选器会**哪儿都不出现**（sidecar 的 `FILTER_NO_CELL` 也把
 *  它拒了），所以读入时必须补一格——**这是删回落栏的前置条件，不是可选项**。 */
function filteredDoc(): ReportDoc {
  const comp: ReportComponent = {
    id: 'c_1',
    type: 'table',
    layout: { x: 0, y: 0, w: 12, h: 4 },
    data: { query: { dimensions: ['地区'], measures: ['销售额'] } },
  }
  return { ...docOf(comp), filters: [{ id: 'f1', label: '区域', field: '地区', control: 'select' }] }
}

describe('migrateReportDoc：给存量报表补上筛选器格子', () => {
  it('有 `filters`、没有格子 → 正文页顶部补一格，其余组件整体下移它那两行', () => {
    const doc = migrateReportDoc(filteredDoc())
    const comps = doc.pages![0].components!
    const cell = comps.find((c) => c.type === 'filter')!
    expect(cell.layout).toEqual({ x: 0, y: 0, w: 12, h: 2 })
    expect(comps.find((c) => c.id === 'c_1')!.layout.y).toBe(2)
    // 筛选器本身一个字没动（迁移只给它找地方，不改它的定义）
    expect(doc.filters).toEqual([{ id: 'f1', label: '区域', field: '地区', control: 'select' }])
    // 也不升版本：这是一次**改写**，不是版本升级（见文件头）
    expect(doc.version).toBe('1.0')
  })

  it('幂等：跑两遍与跑一遍逐字相同（第二遍不再长第二格）', () => {
    const once = structuredClone(migrateReportDoc(filteredDoc()))
    const twice = structuredClone(migrateReportDoc(migrateReportDoc(filteredDoc())))
    expect(twice).toEqual(once)
    expect(once.pages![0].components!.filter((c) => c.type === 'filter')).toHaveLength(1)
  })

  it('每一页**正文页**各补一格；视图页不补（sidecar 的 `VIEW_HAS_FILTER` 拒）', () => {
    const doc = filteredDoc()
    doc.pages.push({ id: 'p_2', title: '第二页', components: [{ id: 'x2', type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: 'a' }] })
    doc.pages.push({ id: 'p_v', title: '视图', drillView: true, components: [{ id: 'x3', type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: 'b' }] })
    const out = migrateReportDoc(doc)
    expect(out.pages![0].components!.some((c) => c.type === 'filter')).toBe(true)
    expect(out.pages![1].components!.some((c) => c.type === 'filter')).toBe(true)
    expect(out.pages![2].components!.some((c) => c.type === 'filter')).toBe(false)
    // 视图页那两个字都没动
    expect(out.pages![2].components![0].layout.y).toBe(0)
  })

  it('已经有格子 / 没有筛选器 / 全被窗口列上 → **原样返回同一个引用**（不白白重建）', () => {
    const celled = filteredDoc()
    celled.pages![0].components!.push({ id: 'fx', type: 'filter', layout: { x: 0, y: 4, w: 12, h: 2 } })
    expect(migrateReportDoc(celled)).toBe(celled)
    // 没有筛选器
    const plain = docOf({ id: 'c_1', type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: 'a' })
    expect(migrateReportDoc(plain)).toBe(plain)
    // 唯一那条被某个窗口的标题栏列上了 → 它有归宿，不该凭空长出一格
    const claimed = filteredDoc()
    claimed.pages![0].components!.push({
      id: 'P', type: 'panel', layout: { x: 0, y: 0, w: 12, h: 6 },
      panel: { title: '华东区', filters: ['f1'] }, children: [],
    } as ReportComponent)
    expect(migrateReportDoc(claimed)).toBe(claimed)
  })

  it('补完之后 `hostlessFilterIds` 就是空的（补格子的目的正是这个）', () => {
    expect(hostlessFilterIds(filteredDoc())).toEqual(['f1'])
    expect(hostlessFilterIds(migrateReportDoc(filteredDoc()))).toEqual([])
  })

  it('两半一起走：同一份文档里旧 `style.unit` 与缺格子一次都补齐', () => {
    const doc = filteredDoc()
    doc.pages![0].components!.push(legacyChart('c_2', ['销售额'], { unit: '万元' }, { layout: { x: 0, y: 4, w: 6, h: 6 } }))
    const out = migrateReportDoc(doc)
    const chart = out.pages![0].components!.find((c) => c.id === 'c_2')!
    expect(chart.numberFormats).toEqual([{ col: '销售额', template: '#,##0.###万元' }])
    expect('unit' in (chart.chart?.style ?? {})).toBe(false)
    expect(out.pages![0].components!.some((c) => c.type === 'filter')).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 观感不变：轴名
// ---------------------------------------------------------------------------

describe('迁移后的轴名与 style.unit 时代逐字相同', () => {
  it('全部度量共享一个单位 → 轴名就是那个单位（与旧写法同一条规则、同一个串）', () => {
    const comp = legacyChart('c_1', ['销售额'], { unit: '万元' })
    migrateReportDoc(docOf(comp))
    const option = chartOption(comp, RESULT) as Record<string, unknown>
    // 名字走 ECharts 原生轴名（2026-10-17 起贴绘图区左缘，见 `report-chart.yNameOption`）
    const y = option.yAxis as { name?: string; nameTextStyle?: { align?: string } }
    expect(y.name).toBe('万元')
    expect(y.nameTextStyle?.align).toBe('right')
  })

  it('**阳性对照**：不迁移就什么单位都没有——今天没有任何一处还认得 `style.unit`', () => {
    // 上面那条要是没有这一条配着，它可能只是「随便写点什么都会出现在轴上」而通过。
    // 这条同时钉住了一个事实：删键之后**没有兜底**，文档里留着旧键就是彻底不生效。
    const comp = legacyChart('c_1', ['销售额'], { unit: '万元' })
    const option = chartOption(comp, RESULT) as Record<string, unknown>
    expect(option.graphic).toBeUndefined()
    expect((option.yAxis as { name?: string }).name).toBeUndefined()
  })

  it('迁移只搬家、不改口径：`numberFormats` 与手工写新格式的结果逐字相同', () => {
    const migrated = legacyChart('c_1', ['销售额'], { numbers: true, unit: '万元' })
    migrateReportDoc(docOf(migrated))
    const written = legacyChart('c_1', ['销售额'], { numbers: true }, { numberFormats: [{ col: '销售额', unit: '万元' }] })
    expect(chartOption(migrated, RESULT)).toEqual(chartOption(written, RESULT))
  })
})

// ---------------------------------------------------------------------------
// 迁移之三：数字格式的老键 ⇒ 模板（第 ③ 期第 2 步）
// ---------------------------------------------------------------------------

/** 第 ③ 期把 `decimals`/`unit`/`percent` 从协议里删掉了（数字格式只做模板），而 sidecar 的
 *  `NUMBER_FORMAT_KEYS` 是**白名单** ⇒ 存量定义还写着老键的话，**只是被打开再存一次**就会被
 *  `BAD_NUMBER_FORMAT` 拒。所以读入时必须把它们折成 `template` 并**删键**（折法与本文件上面
 *  那条 `style.unit` 那一趟用的**是同一份** `withLegacyTemplate`，也是渲染那一份）。 */
describe('migrateReportDoc：数字格式的老键折成模板', () => {
  /** 一份表卡，`numberFormats` 由调用方给。 */
  const withFmts = (fmts: unknown) => {
    const comp = {
      id: 'c_1',
      type: 'table',
      layout: { x: 0, y: 0, w: 12, h: 4 },
      data: { query: { measures: ['销售额'] } },
      numberFormats: fmts,
    } as unknown as ReportComponent
    return { comp, doc: docOf(comp) }
  }

  const folded = (fmts: unknown) => {
    const { comp, doc } = withFmts(fmts)
    migrateReportDoc(doc)
    return comp.numberFormats
  }

  it('三位各折一条，且**键本身不能留在盘上**（留着就是下一次保存被白名单拒）', () => {
    expect(folded([{ col: '销售额', decimals: 2 }])).toEqual([{ col: '销售额', template: '#,##0.00' }])
    expect(folded([{ col: '销售额', unit: '万元' }])).toEqual([{ col: '销售额', template: '#,##0.###万元' }])
    expect(folded([{ col: '销售额', percent: true }])).toEqual([{ col: '销售额', template: '#,##0.###%' }])
    // 混着写：一位不留
    expect(folded([{ col: '销售额', decimals: 1, unit: '元', percent: true }]))
      .toEqual([{ col: '销售额', template: '#,##0.0%' }])
    // 没写 `col` 的那条（KPI / 报表级的「全篇缺省」）照样折，`col` 也不会凭空长出来
    expect(folded([{ decimals: 0 }])).toEqual([{ template: '#,##0' }])
  })

  it('**模板赢**：老键与模板同写，模板留着、老键删掉（与 `numberText` 同一条口径）', () => {
    expect(folded([{ col: '销售额', decimals: 4, unit: '块', template: '#,##0.00 元' }]))
      .toEqual([{ col: '销售额', template: '#,##0.00 元' }])
  })

  it('其余键一律保留（只在折过的那一条上动，不顺手抹掉别的东西）', () => {
    // 手改的定义里可能有协议之外的键（sidecar 会拒，但迁移不该在这里替它删）
    const out = folded([{ col: '销售额', decimals: 1, note: '手写的备注' }]) as unknown as Record<string, unknown>[]
    expect(out[0]).toEqual({ col: '销售额', template: '#,##0.0', note: '手写的备注' })
  })

  it('报表级那一份（`report.numberFormats`）也折 —— 漏了它，全篇缺省用老键的整份存不回去', () => {
    const doc = docOf({ id: 'c_1', type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: 'a' })
    doc.report.numberFormats = [{ unit: '元' }, { col: '销售额', decimals: 2 }]
    migrateReportDoc(doc)
    expect(doc.report.numberFormats).toEqual([{ template: '#,##0.###元' }, { col: '销售额', template: '#,##0.00' }])
  })

  it('迁移折出来的模板 ≡ 渲染折出来的模板（两处共用一份折法，读数才不会分家）', () => {
    // 这条把「读入写下的」与「渲染现折的」摆在一起比：它们是同一个 `withLegacyTemplate` 的
    // 两次调用 —— 哪天有人给其中一处加了条特例，这里就红。
    for (const old of [
      { col: '销售额', decimals: 2, unit: '元' },
      { col: '销售额', decimals: 1, percent: true },
      { col: '销售额', unit: '万元' },
      { col: '销售额' },
    ]) {
      const { comp, doc } = withFmts([old])
      migrateReportDoc(doc)
      const now = comp.numberFormats![0]
      for (const v of [1234.5, 0, -5, 1.25]) {
        expect(numberText(v, now), `${JSON.stringify(old)} 收 ${v}`).toBe(numberText(v, old))
      }
    }
  })
})

// ---------------------------------------------------------------------------
// 唯一入口（源码守卫）
// ---------------------------------------------------------------------------

/** `src/` 下的非测试源文件。 */
function sourceFiles(): string[] {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        if (e.name !== 'node_modules') walk(p)
        continue
      }
      if (/\.tsx?$/.test(e.name) && !/\.spec\.tsx?$/.test(e.name)) out.push(p)
    }
  }
  walk(root)
  return out
}

/** 一处「读出来就是一份 `ReportDoc`」的裸读：`JSON.parse(…)` 的结果落在 `ReportDoc` 类型上。
 *  **两种写法都要抓**，它们是同一个意思：
 *  - `JSON.parse(…) as ReportDoc` —— 强制转换在后（本仓今天用的写法）；
 *  - `const doc: ReportDoc = JSON.parse(…)` —— 类型标注在前。
 *  只看后面那一侧的话，第二种写法能整批地溜过去，而它恰好是最普通的写法。
 *
 *  **逐处判**（每个 `JSON.parse(` 前后各看一小段）而不是整文件搜一条跨行正则：后者会把
 *  「同一个文件里既有 JSON.parse、又有个 ReportDoc 类型标注」（`project-service.ts` 读
 *  `report.name` 那处就是）误判成裸读。
 *  **已知盲区**：变量在别处声明成 `ReportDoc`、这里只写 `x = JSON.parse(…)`（既没转换也没标注）
 *  就看不出来——那要看符号表。今天没有这个形状；下面那组用例把它显式记着，免得当成已覆盖。
 *  判据本身由那组合成源码的用例钉着——它自己写歪了，是一条永远绿的空断言。 */
function rawDocReads(src: string): number {
  let n = 0
  for (const m of src.matchAll(/JSON\.parse\(/g)) {
    const after = src.slice(m.index, m.index + 160)
    const before = src.slice(Math.max(0, m.index - 80), m.index)
    if (/\bas\s+ReportDoc\b/.test(after) || /:\s*ReportDoc\s*=\s*$/.test(before)) n++
  }
  return n
}

describe('裸读判据本身（合成的源码串，与真实文件无关）', () => {
  const cases: [string, string, number][] = [
    ['`as ReportDoc` 那个写法', 'const d = JSON.parse(await readText(p)) as ReportDoc', 1],
    ['类型标注在前那个写法', 'const d: ReportDoc = JSON.parse(await readText(p))', 1],
    ['**已知盲区**：变量在别处声明，这里只写 `base = JSON.parse(…)`（判据不看符号表）', 'let base: ReportDoc;\nbase = JSON.parse(await readText(run.baseReportPath))', 0],
    ['只读 `report.name` 的那处（不该算）', 'const n = (JSON.parse(t) as { report?: { name?: string } }).report?.name', 0],
    ['解析别的类型（不该算）', 'const c = JSON.parse(t) as ReportComponent', 0],
    ['两处各算一处', 'a = JSON.parse(x) as ReportDoc\nb = JSON.parse(y) as ReportDoc', 2],
  ]
  for (const [label, src, want] of cases) {
    it(`${label} → ${want}`, () => expect(rawDocReads(src)).toBe(want))
  }
})

/** 只留 `lib/report-migrate.ts` 这样的短路径，断言失败时看得清是哪个文件。 */
const shortName = (f: string) => f.split(sep).slice(-2).join('/')

describe('整份 ReportDoc 只有一个入口', () => {
  const files = sourceFiles()
  const hits = files.filter((f) => rawDocReads(readFileSync(f, 'utf8')) > 0)

  it('**阳性对照**：这套判据抓得到 `report-migrate.ts` 里那一处', () => {
    // 没有这一条，正则哪天写歪了（或者源文件挪了目录），下面那条就是一条永远绿的空断言
    expect(files.length, '一个源文件都没走到（路径写错了？）').toBeGreaterThan(50)
    expect(hits.map(shortName)).toContain('lib/report-migrate.ts')
  })

  it('除它之外没有第二处（新加一处 = 一批没被编辑过的旧文档永远打不开）', () => {
    expect(hits.map(shortName)).toEqual(['lib/report-migrate.ts'])
  })

  it('已知的读取点真的走了 `readReportDoc`（而不是各自 readText 一遍）', () => {
    // ⚠️ 2026-10-09：原来这条盯**两个**读取点——`report-actions.ts` 与 `agent-runner.ts`。
    //    后者的那一处（老 `createReportTool` / `updateReportTool` 读树里那份定义）随**旧 agent 工具层**
    //    一起退役了（DSH 换底座），本分支恢复报表编辑器时**没有把它捞回来**，所以只剩这一个读取点。
    //    哪天再给 AI 一条「读树里那份定义」的路，这里要连它一起钉。
    const at = (rel: string) => readFileSync(join(fileURLToPath(new URL('../', import.meta.url)), rel), 'utf8')
    for (const rel of ['lib/report-actions.ts']) {
      const src = at(rel)
      expect(src, `${rel} 没 import readReportDoc`).toMatch(/import \{ readReportDoc \} from '\.\/report-migrate'/)
      expect(src, `${rel} 没调用 readReportDoc`).toMatch(/readReportDoc\(/)
    }
  })
})
