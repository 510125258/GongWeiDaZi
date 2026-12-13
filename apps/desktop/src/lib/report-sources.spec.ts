/** 数据源的增删改：加一份、删一份、换一份、解绑，以及「这张卡片归谁」。
 *
 *  `rebindSource` / `rebindComponent` 每条路都在四个地方动刀，每一处漏掉都是**存不下去**而不是
 *  「没生效」：留着旧列名的 query → UNKNOWN_FIELD、格式规则的 col → UNKNOWN_COLUMN、组合图多出来
 *  的 series → BAD_CHART_SERIES、筛选器的 field → FILTER_NOT_FILTERABLE。所以逐条钉住，
 *  外加一条「不该动的别动」——版式与文本样式说的是长什么样，与数据无关。
 *
 *  `removeSource` 反过来**一处都不许偷偷改**：卡片是用户做的东西，
 *  「删源」不是「删卡片」。绑过它的卡片连 `data.source` 一起留着（指向空 id），因为摘掉那个键
 *  会让它悄悄落到第一份源上——「存不下去」就变成「存下去了但数字不对」。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { DatasetInspectResult, DatasetQuerySpec, ReportComponent, ReportDoc, ReportFilter, ReportSource, ReportSourceJoin } from './office-client'
import type { DrillStep } from './report-drill'
import {
  addSource,
  datasetIdOfComponent,
  datasetOf,
  extraQueries,
  fieldsOfInspect,
  fieldsOfJoined,
  filterExtrasBySource,
  filterHits,
  filterInSource,
  hashOfSource,
  isTextSource,
  joinChainTables,
  joinDraftOf,
  joinOfDraft,
  joinOfSource,
  joinsOf,
  pickableSources,
  queryForSource,
  queryKeyOf,
  rebindComponent,
  rebindSource,
  removeSource,
  reorderSource,
  reportCards,
  setSourceJoin,
  sheetOfComponent,
  sourceIdOf,
  sourceIdOfComponent,
  sourceIdOfTable,
  sourceFileMap,
  sourceNameOf,
  sourceRefsOf,
  SOURCE_EXTS,
  sparkSpecOf,
  subtotalsSpecOf,
  totalsSpecOf,
  pivotDim,
  pivotTotalsSpecOf,
  wantsShare,
  wantsPivotTotals,
  wantsSpark,
  wantsSubtotals,
  wantsTotals,
} from './report-sources'

const FIELDS = {
  dimensions: [{ name: '地区' }, { name: '品类' }],
  measures: [{ name: '销售额' }],
  columns: ['地区', '品类', '销售额'],
}

function doc(): ReportDoc {
  return {
    version: '1.0',
    report: { name: '销售报表', theme: 'vivid' },
    dataSources: [{ id: '订单', datasetId: 'ds_old' }],
    filters: [{ id: 'f_1', label: '地区', field: '地区', control: 'select' }],
    dataHash: 'sha256:old',
    pages: [
      {
        id: 'p_1',
        title: '概览',
        components: [
          {
            id: 'c_1',
            type: 'chart',
            layout: { x: 0, y: 0, w: 6, h: 6 },
            data: {
              query: { dimensions: ['旧维度'], measures: ['旧销售额', '旧利润'], limit: 50 },
              values: [{ 旧维度: 'A', 旧销售额: 1 }],
            },
            chart: { type: 'combo', series: [{ kind: 'bar' }, { kind: 'line' }] },
            format: [{ col: '旧销售额', kind: 'sign' }],
          },
          { id: 'c_2', type: 'text', layout: { x: 0, y: 6, w: 12, h: 2 }, text: '一段正文', textStyle: { tier: 'title' } },
        ],
      },
    ],
    refresh: { at: '2026-09-01T00:00:00.000Z', source: '旧.xlsx', hadLowConfidence: false, mappings: [], recon: [] },
  }
}

/** 两张源、三张卡片、三种作用范围的筛选器。筛选器**每一类各留一条**：没有 `sources`（按名自动）、
 *  只属于一份源、两份源都算——删源时它们走三条不同的路，只测一条等于没测。 */
function multi(): ReportDoc {
  return {
    version: '1.0',
    report: { name: '大屏', theme: 'vivid' },
    dataSources: [
      { id: '订单', datasetId: 'ds_a', dataHash: 'sha256:a' },
      { id: '库存', datasetId: 'ds_b', sheet: 'Sheet2', dataHash: 'sha256:b' },
    ],
    filters: [
      { id: 'f_1', label: '地区', field: '地区', control: 'select' },
      { id: 'f_2', label: '仓库', field: '仓库', control: 'select', sources: ['库存'] },
      { id: 'f_3', label: '月份', field: '月份', control: 'select', sources: ['订单', '库存'] },
    ],
    pages: [
      {
        id: 'p_1',
        title: '概览',
        components: [
          {
            id: 'c_1',
            type: 'chart',
            layout: { x: 0, y: 0, w: 6, h: 6 },
            data: { source: '订单', query: { dimensions: ['旧维度'], measures: ['旧销售额'], limit: 50 } },
            chart: { type: 'combo', series: [{ kind: 'bar' }, { kind: 'line' }] },
            format: [{ col: '旧销售额', kind: 'sign' }],
          },
          { id: 'c_2', type: 'kpi', layout: { x: 6, y: 0, w: 3, h: 2 }, data: { source: '库存', query: { measures: ['库存量'] } } },
          { id: 'c_3', type: 'text', layout: { x: 0, y: 6, w: 12, h: 2 }, text: '一段正文' },
        ],
      },
    ],
  }
}

describe('rebindSource', () => {
  const next = () => rebindSource(doc(), '新表', 'ds_new', FIELDS)

  it('换成新源（id 与 datasetId 一起换）', () => {
    expect(next().dataSources).toEqual([{ id: '新表', datasetId: 'ds_new' }])
  })

  it('每个取数组件的 query 按新字段重绑（版式不动）', () => {
    const c = next().pages[0].components[0]
    expect(c.data?.query).toEqual({ dimensions: ['地区'], measures: ['销售额'], limit: 100 })
    expect(c.layout).toEqual({ x: 0, y: 0, w: 6, h: 6 })
  })

  it('快照态 values 留着不动（那是导出/刷新流程写的，换源不归它管）', () => {
    expect(next().pages[0].components[0].data?.values).toEqual([{ 旧维度: 'A', 旧销售额: 1 }])
  })

  it('条件格式整块删掉：规则的 col 写的是旧源的输出列名，留着报 UNKNOWN_COLUMN 存不下去', () => {
    expect(next().pages[0].components[0].format).toBeUndefined()
  })

  it('组合图的 series 比新度量多时删掉（留着的多余项无从对应，报 BAD_CHART_SERIES）', () => {
    // 新源只有 1 个度量、旧 series 有 2 项 → 多出来的那项必须走
    expect(next().pages[0].components[0].chart).toEqual({ type: 'combo' })
  })

  it('series 不比度量多时**原样留着**——删了等于凭空改外观', () => {
    const base = doc()
    base.pages[0].components[0].chart = { type: 'combo', series: [{ kind: 'bar' }] }
    // 造一个两度量的新源，让 series（1 项）合法
    const two = { ...FIELDS, measures: [{ name: '销售额' }, { name: '利润' }] }
    expect(rebindSource(base, '新表', 'ds_new', two).pages[0].components[0].chart).toEqual({
      type: 'combo',
      series: [{ kind: 'bar' }],
    })
  })

  it('筛选器整块丢掉：它的 field 指着旧源的列名，留着报 FILTER_NOT_FILTERABLE', () => {
    expect(next().filters).toBeUndefined()
  })

  it('dataHash 丢掉：数据换成新源了，旧哈希对不上新 dataset', () => {
    expect(next().dataHash).toBeUndefined()
  })

  it('文本组件一个字不改（它不取数）', () => {
    expect(next().pages[0].components[1]).toEqual(doc().pages[0].components[1])
  })

  it('页与刷新记录不动（刷新记录描述的是上一次刷新，换源不改写历史）', () => {
    expect(next().pages[0].title).toBe('概览')
    expect(next().refresh).toEqual(doc().refresh)
  })

  it('拿不到字段清单（inspect 失败）时落回 DSL 的兜底查询，不是留一坨旧列名', () => {
    const c = rebindSource(doc(), '新表', 'ds_new', undefined).pages[0].components[0]
    expect(c.data?.query).toEqual({ measures: [{ agg: 'count' }], limit: 100 })
  })
})

describe('解绑（把每一份源都删掉）', () => {
  // 「解绑」不是独立的一招，就是**逐份删干净**——少一条规则就少一处能对不上的地方。
  // 这几条钉的是解绑之后的那个状态：卡片留着、筛选器与顶层哈希落空。
  const next = () => removeSource(doc(), '订单')

  it('源摘掉（`dataSources: []`，与新建空报表同形）', () => {
    const got = next()
    expect(got.dataSources).toEqual([])
    expect(datasetOf(got)).toBeUndefined()
  })

  it('卡片一个都不许动：query、取到的 values、版式、图型、条件格式全留着', () => {
    const before = doc().pages[0].components
    expect(next().pages[0].components).toEqual(before)
  })

  it('卡片留着的那份 query 正是「重选之前存不下去」的来源——不是这里偷偷替用户删掉的理由', () => {
    // 这条钉的是取舍本身：解绑后任何取数卡片都缺源（协议报 NO_DATASOURCE），保存会被拒。
    // 真删卡片就再没有「存不下去」这回事，但那是用户没要求的破坏性动作。
    expect(next().pages[0].components[0].data?.query).toBeDefined()
  })

  it('筛选器丢掉：一份源都不剩时它要么筛不出东西、要么 field 指着旧源的列名', () => {
    expect(next().filters).toBeUndefined()
  })

  it('dataHash 丢掉：它描述的是上一份数据，而这里已经没有下家可对', () => {
    expect(next().dataHash).toBeUndefined()
  })

  it('页、文本组件、刷新记录都不动', () => {
    const got = next()
    expect(got.pages[0].title).toBe('概览')
    expect(got.pages[0].components[1]).toEqual(doc().pages[0].components[1])
    expect(got.refresh).toEqual(doc().refresh)
  })

  it('多源时逐份删到底与一次删光同形（删到最后一份时筛选器才整片落空）', () => {
    const one = removeSource(multi(), '库存')
    expect(one.filters).toHaveLength(2) // 还有「订单」接得住
    expect(removeSource(one, '订单').filters).toBeUndefined()
  })
})

describe('rebindComponent', () => {
  it('按新字段重拼查询；条件格式整块删掉、超额的 series 删掉（各自都是存不下去的）', () => {
    const c = rebindComponent(multi().pages[0].components[0], FIELDS)
    expect(c.data?.query).toEqual({ dimensions: ['地区'], measures: ['销售额'], limit: 100 })
    expect(c.format).toBeUndefined()
    expect(c.chart).toEqual({ type: 'combo' })
  })

  it('快照态 values 与版式留着（那是「上次查到什么」与「长什么样」，与源无关）', () => {
    const c = rebindComponent(doc().pages[0].components[0], FIELDS)
    expect(c.data?.values).toEqual([{ 旧维度: 'A', 旧销售额: 1 }])
    expect(c.layout).toEqual({ x: 0, y: 0, w: 6, h: 6 })
  })

  it('`data.source` 不碰：重绑到哪一份源是调用方的决定，不是这里能猜的', () => {
    expect(rebindComponent(multi().pages[0].components[0], FIELDS).data?.source).toBe('订单')
    expect(rebindComponent(doc().pages[0].components[0], FIELDS).data?.source).toBeUndefined()
  })

  it('文本组件原样返回（同一个引用），它压根不取数', () => {
    const text = multi().pages[0].components[2]
    expect(rebindComponent(text, FIELDS)).toBe(text)
  })

  it('拿不到字段清单（inspect 失败）时落回 DSL 的兜底查询，不是留一坨旧列名', () => {
    expect(rebindComponent(multi().pages[0].components[0], undefined).data?.query).toEqual({
      measures: [{ agg: 'count' }],
      limit: 100,
    })
  })
})

describe('addSource', () => {
  const added = (doc: ReportDoc) => addSource(doc, { id: '目标', datasetId: 'ds_c', fields: FIELDS })
  /** 解绑后的那份文档：源全删了、卡片还留着（见上面那个 describe）。 */
  const unbound = () => removeSource(doc(), '订单')

  it('追加一份源，有主的卡片一个都不动（连对象都是同一个）', () => {
    const before = multi()
    const after = addSource(before, { id: '目标', datasetId: 'ds_c', fields: FIELDS })
    expect(after.dataSources.map((s) => s.id)).toEqual(['订单', '库存', '目标'])
    expect(after.pages[0].components[0]).toBe(before.pages[0].components[0])
    expect(after.pages[0].components[1]).toBe(before.pages[0].components[1])
  })

  it('筛选器整串留着：加一份源不动别人的作用范围', () => {
    expect(added(multi()).filters).toEqual(multi().filters)
  })

  it('只在这份文件有多张 sheet 时才写 `sheet`（缺省 = 整份模型交给 plan）', () => {
    expect(added(multi()).dataSources[2].sheet).toBeUndefined()
    const sheet = addSource(multi(), { id: '库存·Sheet1', datasetId: 'ds_c', sheet: 'Sheet1' })
    expect(sheet.dataSources[2]).toEqual({ id: '库存·Sheet1', datasetId: 'ds_c', sheet: 'Sheet1' })
  })

  it('撞名往后编号——`sourceNameOf` 只看文件名，项目里两个文件夹各有一份同名表是常事', () => {
    expect(added(multi()).dataSources[2].id).toBe('目标') // 不撞就原样用
    expect(addSource(multi(), { id: '订单', datasetId: 'ds_c' }).dataSources.map((s) => s.id)).toEqual([
      '订单',
      '库存',
      '订单 2',
    ])
  })

  it('解绑之后重选一份源 = 整张重绑回来，与旧的 rebindSource 是**同一份文档**', () => {
    // 这条钉的是新旧两条路的等价：卡片全都没主时 addSource 会认领它们，于是「解绑 → 重选」
    // 与老的「换源」落到同一处。等价一旦破了，用户看到的会是「重选回来数字不对」。
    const again = addSource(unbound(), { id: '新表', datasetId: 'ds_new', fields: FIELDS })
    expect(again).toEqual(rebindSource(doc(), '新表', 'ds_new', FIELDS))
  })

  it('认领来的卡片带上显式 `data.source`，不含糊地落在第一份源上', () => {
    const again = addSource(unbound(), { id: '新表', datasetId: 'ds_new', fields: FIELDS })
    expect(again.pages[0].components[0].data?.source).toBe('新表')
  })

  it('新源里拿不到字段清单时一样认领（落回兜底查询）', () => {
    const again = addSource(unbound(), { id: '新表', datasetId: 'ds_new' })
    expect(again.pages[0].components[0].data?.query).toEqual({ measures: [{ agg: 'count' }], limit: 100 })
  })

  it('文本组件不因为认领而多出 `data`', () => {
    const again = addSource(unbound(), { id: '新表', datasetId: 'ds_new', fields: FIELDS })
    expect('data' in again.pages[0].components[1]).toBe(false)
  })
})

describe('关联那一条（`ReportSource.join`，设计见 §4 的 A1）', () => {
  /** 加 `join` 之前的那种源：五个键全写满，就是存量文档里能出现的最胖的一份。 */
  const legacy = { id: '订单', datasetId: 'ds_a', sheet: 'Sheet1', dataHash: 'sha256:a', frozen: '行数超上限' }
  const withLegacy = (): ReportDoc =>
    ({ version: '1.0', report: { name: '报表' }, dataSources: [legacy], pages: [] }) as ReportDoc

  it('无 `join` 的源过一遍加源/删源，逐字节相同', () => {
    // 「逐字节」在这里是**字面量对拍**，不是 `toEqual` 大概齐：`join: undefined` 这种键
    // `JSON.stringify` 会丢掉、`toEqual` 也看不出来，而 `docDirty` 比的正是 JSON 串、
    // sidecar 那边还多一道键白名单。所以钉两样：**键清单里没有 `join`**、**序列化一字不差**。
    const before = JSON.stringify(legacy)
    const shrunk = removeSource(addSource(withLegacy(), { id: '目标', datasetId: 'ds_c' }), '目标')
    expect(shrunk.dataSources).toHaveLength(1)
    expect(Object.keys(shrunk.dataSources[0])).toEqual(['id', 'datasetId', 'sheet', 'dataHash', 'frozen'])
    expect(JSON.stringify(shrunk.dataSources[0])).toBe(before)
    // 整个文档也过一眼：这条路上没有别的东西顺手把 `join` 撒进去
    expect(JSON.stringify(shrunk).includes('"join"')).toBe(false)
  })

  it('带 `join` 的源过一遍 JSON 还是同一份（它是文档的一部分，不是运行时状态）', () => {
    const one: ReportSourceJoin = {
      with: { datasetId: 'ds_c', sheet: '客户' },
      on: [{ left: '客户ID', right: '客户ID' }],
      type: 'left',
    }
    const source: ReportSource = { id: '订单 × 客户', datasetId: 'ds_a', sheet: '订单', join: [one] }
    const back = JSON.parse(JSON.stringify(source)) as ReportSource
    expect(back).toEqual(source)
    // 每一层的字段就是协议上写的那几个：多一个键就是多一份必须跟着迁移的状态
    expect(Object.keys(back.join![0])).toEqual(['with', 'on', 'type'])
    expect(Object.keys(back.join![0].with)).toEqual(['datasetId', 'sheet'])
    expect(Object.keys(back.join![0].on[0])).toEqual(['left', 'right'])
  })

  it('`type` 只有 left / inner 两档——`full` / `right` 在类型这一层就写不进来', () => {
    type JoinType = ReportSourceJoin['type']
    const all: JoinType[] = ['left', 'inner']
    expect(all).toHaveLength(2)
    // `@ts-expect-error`：这一行要是哪天编译得过，说明联合里多了一档（`tsc --noEmit` 会当场报
    // 「未使用的 @ts-expect-error」）。理由见 A1.1 的字段注释：`right` 是换个主表、`full` 会造
    // 出一组说不清的 NULL，两条都由 sidecar 的 BAD_JOIN_TYPE 拒，写侧也不造。
    // @ts-expect-error 只有两档
    const full: JoinType = 'full'
    expect(full).toBe('full')
  })
})

describe('配一条关联（`JoinDraft` → `ReportSourceJoin`，A1.4）', () => {
  const full: ReportSourceJoin = {
    with: { datasetId: 'ds_c', sheet: '客户' },
    on: [
      { left: '客户ID', right: '客户ID' },
      { left: '区域', right: '大区' },
    ],
    type: 'inner',
  }

  it('配出来的形状与 A1.1 的接口逐字段对齐（文档里的那条过一遍界面草稿，一个字段都不许变）', () => {
    expect(joinOfDraft(joinDraftOf(full))).toEqual(full)
    // 「逐字段」是真的逐字段：`toEqual` 看不见多出来的键，键清单看得见。
    const back = joinOfDraft(joinDraftOf(full))!
    expect(Object.keys(back)).toEqual(['with', 'on', 'type'])
    expect(Object.keys(back.with)).toEqual(['datasetId', 'sheet'])
    expect(Object.keys(back.on[0])).toEqual(['left', 'right'])
    // 多组关联键的顺序**就是用户填的顺序**（它不影响语义，但影响那张卡片的 SQL 长什么样）
    expect(back.on.map((p) => p.left)).toEqual(['客户ID', '区域'])
  })

  it('没有关联时给一条空草稿，而空草稿落地还是 `undefined`（那颗「确定」灰着的理由）', () => {
    expect(joinDraftOf()).toEqual({ on: [{ left: '', right: '' }], type: 'left' })
    expect(joinOfDraft(joinDraftOf())).toBeUndefined()
  })

  it('关联表没定 / 一组完整的键都没有 → `undefined`', () => {
    const base = joinDraftOf(full)
    expect(joinOfDraft({ ...base, datasetId: undefined })).toBeUndefined()
    expect(joinOfDraft({ ...base, datasetId: '  ' })).toBeUndefined()
    expect(joinOfDraft({ ...base, sheet: undefined })).toBeUndefined()
    expect(joinOfDraft({ ...base, on: [{ left: '', right: '' }] })).toBeUndefined()
    // 只填了一边的那一行**丢掉**（那是「加了第三组还没选完」），剩下的完整行照样落地
    expect(joinOfDraft({ ...base, on: [...full.on, { left: '品类', right: '' }] })).toEqual(full)
  })

  it('空白一律 trim 掉再判：手写进文档的那份带空格也不会「确定」灰着', () => {
    const got = joinOfDraft({
      datasetId: ' ds_c ',
      sheet: ' 客户 ',
      on: [{ left: ' 客户ID ', right: '客户ID ' }],
      type: 'left',
    })
    expect(got).toEqual({ with: { datasetId: 'ds_c', sheet: '客户' }, on: [{ left: '客户ID', right: '客户ID' }], type: 'left' })
  })

  it('`type` 只在两档里取——草稿里混进第三档也落成 `left`，写侧不造 `full` / `right`', () => {
    const base = joinDraftOf(full)
    // 草稿是运行时来的（`Segmented` 那一格），类型上写着两档，值上不一定
    expect(joinOfDraft({ ...base, type: 'full' as unknown as 'left' })!.type).toBe('left')
    expect(joinOfDraft({ ...base, type: 'right' as unknown as 'left' })!.type).toBe('left')
    expect(joinOfDraft({ ...base, type: 'inner' })!.type).toBe('inner')
  })
})

describe('落一条 / 摘一条关联（`setSourceJoin`，A1.4）', () => {
  const doc = (): ReportDoc =>
    ({
      version: '1.0',
      report: { name: '报表' },
      dataSources: [
        { id: '订单', datasetId: 'ds_a', sheet: '订单', dataHash: 'sha256:a' },
        { id: '库存', datasetId: 'ds_b', sheet: '库存' },
        { id: '旧源', datasetId: 'ds_a' },
      ],
      pages: [],
    }) as ReportDoc
  const join: ReportSourceJoin = { with: { datasetId: 'ds_c', sheet: '客户' }, on: [{ left: '客户ID', right: '客户ID' }], type: 'left' }
  /** 链上第 2 条：左键吃第 1 条带进来的列（`客户·区域`）——§21 那条链唯一写得通的写法。 */
  const join2: ReportSourceJoin = { with: { datasetId: 'ds_d', sheet: '区域表' }, on: [{ left: '客户·区域', right: '区域' }], type: 'inner' }

  it('落上去只动那一份源，卡片与别的源原样（引用相同）', () => {
    const before = doc()
    const next = setSourceJoin(before, '订单', [join])
    expect(next.dataSources!.find((s) => s.id === '订单')!.join).toEqual([join])
    expect(next.dataSources![1]).toBe(before.dataSources![1])
    expect(next.dataSources![2]).toBe(before.dataSources![2])
    expect(next.pages).toBe(before.pages)
    expect(next.filters).toBe(before.filters)
  })

  it('传进来的就是这一串的全部：接一条（两条）、换成另一条都由调用方先算好', () => {
    const one = setSourceJoin(doc(), '订单', [join])
    const two = setSourceJoin(one, '订单', [join, join2])
    expect(two.dataSources!.find((s) => s.id === '订单')!.join).toEqual([join, join2])
    // 改第 2 条 = 传一条新的进来；顺序就是链上的顺序（第 1 条先接）
    const swapped = setSourceJoin(two, '订单', [join, { ...join2, type: 'left' }])
    expect(swapped.dataSources!.find((s) => s.id === '订单')!.join![1].type).toBe('left')
  })

  it('摘的时候是**删键**不是写 `undefined`：键清单里不能留下 `join`', () => {
    const withJoin = setSourceJoin(doc(), '订单', [join])
    const off = setSourceJoin(withJoin, '订单')
    expect(Object.keys(off.dataSources![0])).toEqual(['id', 'datasetId', 'sheet', 'dataHash'])
    expect(JSON.stringify(off).includes('"join"')).toBe(false)
    // 原本没关联的那两份过一遍摘除，逐字节相同
    const plain = doc()
    expect(JSON.stringify(setSourceJoin(plain, '库存'))).toBe(JSON.stringify(plain))
  })

  it('源 id 找不到就原样返回**同一个引用**——调用方那边才不白标一次脏', () => {
    const before = doc()
    expect(setSourceJoin(before, '没有这份')).toBe(before)
    expect(setSourceJoin(before, '没有这份', [join])).toBe(before)
  })

  it('`joinOfSource` 按源 id 取（**空的一律 `undefined`**，不是空数组）；`sourceIdOfTable` 只认同一个 (datasetId, sheet)', () => {
    const d = setSourceJoin(doc(), '订单', [join, join2])
    expect(joinOfSource(d, '订单')).toEqual([join, join2])
    expect(joinOfSource(d, '库存')).toBeUndefined()
    expect(joinOfSource(d, undefined)).toBeUndefined()
    expect(sourceIdOfTable(d, 'ds_a', '订单')).toBe('订单')
    expect(sourceIdOfTable(d, 'ds_b', '库存')).toBe('库存')
    // 「没写 sheet」（整份模型交给 plan 那种存量源）与「点名某张表」不是一回事
    expect(sourceIdOfTable(d, 'ds_a')).toBe('旧源')
    expect(sourceIdOfTable(d, 'ds_a', '客户')).toBeUndefined()
    expect(sourceIdOfTable(d, 'ds_zzz', '订单')).toBeUndefined()
  })
})

describe('读侧只有一个归一入口（`joinsOf`，§21）', () => {
  it('数组原样，**一个对象**（A1 时期写的存量报表）也算一条', () => {
    const one: ReportSourceJoin = { with: { datasetId: 'ds_c', sheet: '客户' }, on: [{ left: '客户ID', right: '客户ID' }], type: 'left' }
    expect(joinsOf({ join: one })).toEqual([one])
    expect(joinsOf({ join: [one] })).toEqual([one])
    expect(joinsOf({})).toEqual([])
    expect(joinsOf(undefined)).toEqual([])
  })

  it('里面那些不是东西的项丢掉（手改的文档里可能有 `null`、字符串）', () => {
    const one: ReportSourceJoin = { with: { datasetId: 'ds_c', sheet: '客户' }, on: [{ left: 'a', right: 'b' }], type: 'left' }
    const messy = { join: [one, null, 'x', undefined] } as unknown as ReportSource
    expect(joinsOf(messy)).toEqual([one])
  })

  it('`joinOfSource` 与它同一条口径：存量的对象形状取出来也是**一串**', () => {
    const one: ReportSourceJoin = { with: { datasetId: 'ds_c', sheet: '客户' }, on: [{ left: 'a', right: 'b' }], type: 'left' }
    const d = { version: '1.0', report: { name: 'r' }, dataSources: [{ id: '订单', datasetId: 'ds_a', join: one }], pages: [] } as unknown as ReportDoc
    expect(joinOfSource(d, '订单')).toEqual([one])
  })
})

/** 一条关联在界面上**怎么念**（`joinChainTables`）。两个窗共用这一份，且**都逐段摆**
 *  （`JoinChainLine`）：只看不改那只（「关联关系」）在块身第一条横带上，配关联那只（「编辑关联」）
 *  在内容区顶上——同一件事在两处必须同一种读法，否则用户会以为点开看的那一条与点开改的那一条
 *  不是一回事。
 *
 *  **链上第 k 条的左边不是主表本身**，而是前 k−1 条之后那张视图，所以前面那几段也要念出来：
 *  只写「客户 ⇄ 区域」等于说它是一次两表关联（§21.4）。
 *
 *  **段数、缺名字少一段这些规则只写在这一处**。2026-09-26 深夜之前这里还有第二个导出的念法
 *  （把分段 `join(' ⇄ ')` 成一整句，给编辑窗的**标题**用）；标题改成固定四个字、表名串进内容区
 *  逐段摆之后，那个用法一个读者都没有了，于是连函数一起删（§21.20）——留着它就是给「把整串表名
 *  拼回一句话」留一条随时会被人捡起来的路。 */
describe('一条关联的念法（`joinChainTables`）', () => {
  const B: ReportSourceJoin = { with: { datasetId: 'ds_b', sheet: '客户' }, on: [{ left: '客户ID', right: '客户ID' }], type: 'left' }
  const C: ReportSourceJoin = { with: { datasetId: 'ds_c', sheet: '区域' }, on: [{ left: '客户·区域ID', right: '区域ID' }], type: 'left' }

  it('分段：链头两条 `[订单, 客户]`，链上第 2 条把前面那几段一起带上（段数 = 前面几条 + 2）', () => {
    expect(joinChainTables('订单', [], B)).toEqual(['订单', '客户'])
    expect(joinChainTables('订单', [B], C)).toEqual(['订单', '客户', '区域'])
  })

  it('不带那一条（「改」的链头 / 「新建」时）也要给出主表那一段', () => {
    expect(joinChainTables('订单', [])).toEqual(['订单'])
    expect(joinChainTables('订单', [B])).toEqual(['订单', '客户'])
  })

  it('名字缺一个就**少一段**，不猜也不留空位（版面上宁可少摆一段）', () => {
    const noSheet = { with: { datasetId: 'ds_c' }, on: [], type: 'left' } as unknown as ReportSourceJoin
    expect(joinChainTables('订单', [], noSheet)).toEqual(['订单'])
    expect(joinChainTables('', [], B)).toEqual(['客户'])
    expect(joinChainTables('订单', [noSheet], C)).toEqual(['订单', '区域'])
  })
})

describe('removeSource', () => {
  const after = () => removeSource(multi(), '库存')

  it('那一份没了，别的源留着', () => {
    expect(after().dataSources).toEqual([{ id: '订单', datasetId: 'ds_a', dataHash: 'sha256:a' }])
  })

  it('卡片整片不动（组件那棵树是同一个引用）：删源不是删卡片', () => {
    const before = multi()
    const next = removeSource(before, '库存')
    expect(next.pages).toBe(before.pages)
  })

  it('绑过它的卡片留着 `data.source` 这个空 id——摘掉它就会悄悄落到第一份源上', () => {
    const c = after().pages[0].components[1]
    expect(c.data?.source).toBe('库存')
    expect(c.data?.query).toEqual({ measures: ['库存量'] })
  })

  it('筛选器按作用范围裁：范围里还有别人就只摘掉这一份，落空的整条丢', () => {
    expect(after().filters).toEqual([
      { id: 'f_1', label: '地区', field: '地区', control: 'select' },
      { id: 'f_3', label: '月份', field: '月份', control: 'select', sources: ['订单'] },
    ])
  })

  it('按名自动的筛选器（没有作用范围）一份源都不剩时才丢', () => {
    const one = { ...multi(), dataSources: [{ id: '订单', datasetId: 'ds_a' }] }
    expect(removeSource(one, '订单').filters).toBeUndefined()
  })

  it('作用范围里只剩一个**已经删掉的 id** 时也整条丢——留着是一条谁都不认的控件', () => {
    // 这条钉的是一个具体的写法陷阱：判「还有没有源接得住」要比活着的那些源，
    // 不能写成「范围里有没有别人」——那对 ['库存'] 会答「有」（仓库自己不是「订单」）。
    const d = { ...multi(), filters: [{ id: 'f_x', label: '仓库', field: '仓库', control: 'select' as const, sources: ['库存'] }] }
    expect(removeSource(d, '库存').filters).toBeUndefined()
  })

  it('顶层 dataHash 只在**一份源都不剩**时丢（它描述的是第一份源）', () => {
    expect(removeSource(doc(), '订单').dataHash).toBeUndefined()
    const two = { ...multi(), dataHash: 'sha256:top' }
    expect(removeSource(two, '库存').dataHash).toBe('sha256:top')
  })

  it('认不出的 id 原样返回（同一个引用，调用方那边才不白标一次脏）', () => {
    const d = multi()
    expect(removeSource(d, '没有这份')).toBe(d)
  })
})

describe('sourceNameOf', () => {
  it('单表取文件主名；多 sheet 才带上表名（同一份工作簿挂两张表是常态）', () => {
    expect(sourceNameOf('销售明细.xlsx')).toBe('销售明细')
    expect(sourceNameOf('销售明细.xlsx', 'Sheet2')).toBe('销售明细·Sheet2')
    expect(sourceNameOf('a.b.csv', '2024')).toBe('a.b·2024')
  })
})

describe('sourceFileMap', () => {
  const docWith = (...ids: string[]): ReportDoc => ({ ...doc(), dataSources: ids.map((id) => ({ id, datasetId: 'ds' })) })

  it('源名回头认文件：认 `主名·表名`、认撞名后缀、也认存量那种光一个主名的', () => {
    const files = [{ id: 'fa', name: '销售明细.xlsx' }, { id: 'fb', name: '订单.xlsx' }]
    const map = sourceFileMap(docWith('销售明细·Sheet2', '销售明细·Sheet3', '订单', '订单 2'), files)
    expect(map).toEqual({
      '销售明细·Sheet2': ['fa'],
      '销售明细·Sheet3': ['fa'],
      订单: ['fb'],
      '订单 2': ['fb'],
    })
  })

  it('只收主名**最长**的候选：`订单·加急·数据` 是「订单·加急」的，不是「订单」的', () => {
    const files = [{ id: 'fa', name: '订单.xlsx' }, { id: 'fb', name: '订单·加急.xlsx' }]
    expect(sourceFileMap(docWith('订单·加急·数据'), files)).toEqual({ '订单·加急·数据': ['fb'] })
  })

  it('同名文件分不出来，就给**两个**：调用方据此往「别删」那边倒', () => {
    const files = [{ id: 'fa', name: '订单.xlsx' }, { id: 'fb', name: '订单.xlsx' }]
    expect(sourceFileMap(docWith('订单·数据', '订单·数据 2'), files)).toEqual({
      '订单·数据': ['fa', 'fb'],
      '订单·数据 2': ['fa', 'fb'],
    })
  })

  it('对不上任何候选的源不进表——文件被删了、或名字是手改的，就当这份文件没加过', () => {
    const files = [{ id: 'fa', name: '销售明细.xlsx' }]
    expect(sourceFileMap(docWith('别的表·Sheet1'), files)).toEqual({})
    expect(sourceFileMap(docWith('销售明细·Sheet2'), [])).toEqual({})
  })
})

describe('sourceIdOfComponent / hashOfSource', () => {
  it('缺省 = 第一份源（存量文档里没有这个键，于是逐字保持老行为）', () => {
    const d = multi()
    expect(sourceIdOfComponent(d, d.pages[0].components[0])).toBe('订单')
    const legacy = doc()
    expect(sourceIdOfComponent(legacy, legacy.pages[0].components[0])).toBe('订单')
  })

  it('一份源都没有、卡片也没写着归谁时是 undefined；写着的那份被删了则留着那个空 id', () => {
    // 两条的差别就是 `removeSource` 那条取舍的另一面：空 id 是**故意留着**的（保存会被拒并
    // 指出是哪几张），而不是回落到「现在没源」那种干净的空。
    const legacy = doc()
    expect(sourceIdOfComponent({ ...legacy, dataSources: [] }, legacy.pages[0].components[0])).toBeUndefined()
    const d = multi()
    expect(sourceIdOfComponent({ ...d, dataSources: [] }, d.pages[0].components[0])).toBe('订单')
  })

  it('文本卡片问它只会拿到那份缺省——它不取数，调用方该先按 `data.query` 过滤', () => {
    const d = multi()
    expect(sourceIdOfComponent(d, d.pages[0].components[2])).toBe('订单')
  })

  it('逐源哈希；旧的单源形状回落到顶层那一个', () => {
    const d = multi()
    expect(hashOfSource(d, '库存')).toBe('sha256:b')
    expect(hashOfSource(doc(), '订单')).toBe('sha256:old') // 只有顶层 dataHash 的老文件
    expect(hashOfSource(d, '没有这份')).toBeUndefined()
    // 顶层那个只配给第一份源：第二份源拿不到它就是拿不到，不能借用别人的哈希
    expect(hashOfSource({ ...doc(), dataSources: [{ id: 'a' }, { id: 'b' }] }, 'b')).toBeUndefined()
  })
})

describe('reportCards（全报表组件清单）', () => {
  /** 两页、三张卡：第 2 页那张是**跨页成员**的用法所依赖的那一条（只看本页就列不出它）。
   *  第二张卡显式绑到第二份源上，第一张走缺省（= 第一份源）。 */
  function two(): ReportDoc {
    const d = multi()
    return {
      ...d,
      dataSources: [{ id: '订单', datasetId: 'ds_a' }, { id: '库存', datasetId: 'ds_b' }],
      pages: [
        {
          id: 'p_1',
          title: '概览',
          components: [
            { id: 'c_1', type: 'chart', layout: { x: 0, y: 0, w: 6, h: 6 }, data: { query: { dimensions: ['地区'], measures: ['销售额'] } }, chart: { type: 'bar' } },
            { id: 'c_2', type: 'table', layout: { x: 6, y: 0, w: 6, h: 6 }, data: { source: '库存', query: { dimensions: ['仓库'], measures: ['库存量'] } } },
          ],
        },
        { id: 'p_2', title: '明细', components: [{ id: 'c_3', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: { measures: ['销售额'] } } }] },
      ],
    }
  }

  it('整份报表都列出来，带**0 起**的页码与这一张归哪份源', () => {
    const rows = reportCards(two())
    expect(rows.map((r) => [r.id, r.page, r.source])).toEqual([
      ['c_1', 0, '订单'],   // 没写 `data.source` → 第一份源（`sourceIdOfComponent` 的口径）
      ['c_2', 0, '库存'],
      ['c_3', 1, '订单'],   // 第 2 页那张也在：跨页挑成员正是这份清单存在的理由
    ])
  })

  it('`comp` 就是文档里那个对象本身——面板还要读它的 `drill`', () => {
    const d = two()
    const rows = reportCards(d)
    expect(rows[0].comp).toBe(d.pages[0].components[0])
  })

  it('标题 = 本地化的类型名 + `维度 → 指标`；不给类型名就退回类型标识符', () => {
    const rows = reportCards(two(), { types: { bar: '柱状图', table: '明细表', kpi: '指标卡' } })
    expect(rows.map((r) => r.title)).toEqual(['柱状图 · 地区 → 销售额', '明细表 · 仓库 → 库存量', '指标卡 · 销售额'])
    // 缺省那一份：不新造名字，直接把类型标识符摆上去（面板上仍认得出是哪一张）
    expect(reportCards(two())[0].title).toBe('bar · 地区 → 销售额')
  })

  it('对象形态的维度按 `kindsOf` 念成语义名（与筛选栏那排下拉同一个口径）', () => {
    const d = two()
    const dim = { column: '订单日期', transform: 'month' as const }
    d.pages[0].components[0] = {
      ...d.pages[0].components[0],
      data: { query: { dimensions: [dim], measures: ['销售额'] } },
    }
    // `column` 那一格是**必须的**：`drillAxisName` 按「同一列 + 同一粒度」在语义层里反查那个
    // 造出来的名字（`订单日期月`），不是按列名加后缀拼出来的
    const kindsOf = (sid: string | undefined) =>
      sid === '订单' ? { 订单日期月: { type: 'string' as const, transform: 'month' as const, column: '订单日期' } } : undefined
    expect(reportCards(d, { types: { bar: '柱状图' }, kindsOf })[0].title).toBe('柱状图 · 订单日期月 → 销售额')
    // 拿不到那份语义层就退回物理列名（比面板那份粗一点，但认人这件事不变）
    expect(reportCards(d, { types: { bar: '柱状图' } })[0].title).toBe('柱状图 · 订单日期 → 销售额')
  })

  it('页内次序与页序一致；空文档回空表', () => {
    expect(reportCards(two()).map((r) => r.id)).toEqual(['c_1', 'c_2', 'c_3'])
    expect(reportCards({ version: '1.0' } as ReportDoc)).toEqual([])
  })
})

describe('filterHits', () => {
  const 订单 = { id: '订单', fields: { dimensions: [{ name: '地区' }], measures: [{ name: '销售额' }], columns: ['地区', '销售额', '备注'] } }
  const 库存 = { id: '库存', fields: { dimensions: [{ name: '仓库' }], measures: [{ name: '库存量' }], columns: ['仓库', '库存量'] } }
  const f = (patch: Partial<ReportFilter> = {}): ReportFilter => ({ id: 'f_1', label: '地区', field: '地区', control: 'select', ...patch })

  it('写了 sources 的按它限定；里头有不存在的 id 就落空——保存时由协议报 UNKNOWN_SOURCE', () => {
    expect(filterHits(f({ sources: ['库存'] }), [订单, 库存])).toEqual(['库存'])
    expect(filterHits(f({ sources: ['订单', '没有这份'] }), [订单, 库存])).toEqual(['订单'])
  })

  it('多源时按字段名自动：**只认维度与物理列**，度量名不算', () => {
    expect(filterHits(f(), [订单, 库存])).toEqual(['订单'])
    expect(filterHits(f({ field: '备注' }), [订单, 库存])).toEqual(['订单']) // 物理列也算
    expect(filterHits(f({ field: '销售额' }), [订单, 库存])).toEqual([]) // 度量不是可筛的列
    expect(filterHits(f({ field: '谁都不认' }), [订单, 库存])).toEqual([])
  })

  it('字段清单还没拉回来时一份都不吃（等多源那条路重查，好过发一条必然报错的查询出去）', () => {
    expect(filterHits(f(), [{ id: '订单' }, { id: '库存' }])).toEqual([])
  })

  it('单源报表里照旧全吃——与 sidecar 单源时的行为对齐，不吃就与导出件分家了', () => {
    // 单源时**不等字段清单**、也**不看字段认不认得**：这两条都是多源才需要的判断。
    expect(filterHits(f(), [订单])).toEqual(['订单'])
    expect(filterHits(f(), [{ id: '订单' }])).toEqual(['订单']) // 字段清单没到也吃
    expect(filterHits(f({ field: '谁都不认' }), [订单])).toEqual(['订单'])
  })

  it('一份源都没有时落空', () => {
    expect(filterHits(f(), [])).toEqual([])
  })
})

describe('filterExtrasBySource', () => {
  const 订单 = { id: '订单', fields: { dimensions: [{ name: '地区' }], measures: [{ name: '销售额' }], columns: ['地区', '销售额'] } }
  const 库存 = { id: '库存', fields: { dimensions: [{ name: '仓库' }], measures: [{ name: '库存量' }], columns: ['仓库', '库存量'] } }
  const doc = (filters: ReportFilter[], ids = ['订单']): ReportDoc =>
    ({ report: { name: 'r' }, pages: [], dataSources: ids.map((id) => ({ id, datasetId: 'd' })), filters }) as unknown as ReportDoc
  const f = (patch: Partial<ReportFilter> = {}): ReportFilter => ({ id: 'f_1', label: '地区', field: '地区', control: 'select', ...patch })

  it('没写默认值的筛选器一条都不编——「全部」= 不加条件（与 `compileFilters` 同一条口径）', () => {
    expect(filterExtrasBySource(doc([f()]))).toEqual({})
    expect(filterExtrasBySource(doc([]))).toEqual({})
  })

  it('默认值按控件编成条件：单选 `=`、多选 `in`、日期两端同一个值', () => {
    expect(filterExtrasBySource(doc([f({ default: '华东' })])))
      .toEqual({ 订单: [{ field: '地区', control: 'select', op: '=', value: '华东' }] })
    expect(filterExtrasBySource(doc([f({ control: 'multi', default: ['华东', '华南'] })])))
      .toEqual({ 订单: [{ field: '地区', control: 'multi', op: 'in', value: ['华东', '华南'] }] })
    expect(filterExtrasBySource(doc([f({ control: 'date', field: '下单日', default: '2024-03-15' })])))
      .toEqual({ 订单: [{ field: '下单日', control: 'date', op: 'between', value: ['2024-03-15', '2024-03-15'] }] })
  })

  it('多源按字段名分：认得的源才拿得到这条条件（与 `filterHits` 同一份规则）', () => {
    const d = doc([f({ default: '华东' }), f({ id: 'f_2', field: '仓库', default: '北仓' })], ['订单', '库存'])
    expect(filterExtrasBySource(d, [订单, 库存])).toEqual({
      订单: [{ field: '地区', control: 'select', op: '=', value: '华东' }],
      库存: [{ field: '仓库', control: 'select', op: '=', value: '北仓' }],
    })
    // 清单还没拉回来 → 一份都不吃（宁可少并，也不发一条必然报 UNKNOWN_FIELD 的查询出去）
    expect(filterExtrasBySource(d, [{ id: '订单' }, { id: '库存' }])).toEqual({})
  })

  it('单源不分字段：那份源认不认得都吃（与 sidecar 单源时的行为对齐）', () => {
    expect(filterExtrasBySource(doc([f({ field: '谁都不认', default: 'x' })])))
      .toEqual({ 订单: [{ field: '谁都不认', control: 'select', op: '=', value: 'x' }] })
  })

  it('一条源都没有时落空', () => {
    expect(filterExtrasBySource(doc([f({ default: '华东' })], []))).toEqual({})
  })
})

describe('datasetIdOfComponent / sourceIdOf / datasetOf / pickableSources', () => {
  it('逻辑名取源文件主名（它是 `{数据源}` 印给读者的那个词）', () => {
    expect(sourceIdOf('销售明细.xlsx')).toBe('销售明细')
    expect(sourceIdOf('a.b.csv')).toBe('a.b')
    expect(sourceIdOf('.hidden')).toBe('.hidden')
    expect(sourceIdOf('无名')).toBe('无名')
  })

  it('datasetOf 读第一份源；空报表返回 undefined', () => {
    expect(datasetOf(doc())).toBe('ds_old')
    expect(datasetOf({ ...doc(), dataSources: [] })).toBeUndefined()
  })

  it('可挑选的源只认 .xlsx / .csv（sidecar 那边还认 xlsm/tsv，这个入口不列）', () => {
    expect(SOURCE_EXTS).toEqual(['.xlsx', '.csv'])
    const files = [{ name: 'a.xlsx' }, { name: 'b.CSV' }, { name: 'c.xlsm' }, { name: 'd.tsv' }, { name: 'e.html' }]
    expect(pickableSources(files).map((f) => f.name)).toEqual(['a.xlsx', 'b.CSV'])
  })

  it('文本型的源认 .csv/.tsv：它们没有 sheet 名，源名里那句「默认」由调用方按语言给', () => {
    expect(isTextSource('订单.csv')).toBe(true)
    expect(isTextSource('订单.CSV')).toBe(true)
    expect(isTextSource('订单.tsv')).toBe(true)
    expect(isTextSource('订单.xlsx')).toBe(false)
    expect(isTextSource('订单.xlsm')).toBe(false)
  })
})

describe('datasetIdOfComponent', () => {
  it('按卡片自己的源取数据集；没写着那份键的（存量文档）落到第一份源上', () => {
    const d = multi()
    expect(datasetIdOfComponent(d, d.pages[0].components[0])).toBe('ds_a')
    expect(datasetIdOfComponent(d, d.pages[0].components[1])).toBe('ds_b')
    expect(datasetIdOfComponent(d, { ...d.pages[0].components[0], data: {} })).toBe('ds_a')
  })

  it('那份源被删了就是 undefined——**不回落到第一份源**，否则删源之后数字会悄悄换口径', () => {
    const gone = removeSource(multi(), '库存')
    expect(datasetIdOfComponent(gone, gone.pages[0].components[1])).toBeUndefined()
    // 也不许「源还在但没 datasetId」的中间态冒充有源
    const blank = { ...multi(), dataSources: [{ id: '订单' }, { id: '库存' }] }
    expect(datasetIdOfComponent(blank, blank.pages[0].components[0])).toBeUndefined()
  })
})

describe('sourceRefsOf', () => {
  it('逐源给出「源 id → 数据集」，**只含盖过 datasetId 的那些**', () => {
    // 多源报表保存时必须给 sidecar 这一组：只给顶层那一个句柄的话，每份源都会按第一份的数据集
    // 去校验与盖章——B 的卡片按 A 的表报一串 UNKNOWN_FIELD，而 A 的 id 还会盖到 B 头上。
    expect(sourceRefsOf(multi())).toEqual([
      { sourceId: '订单', datasetId: 'ds_a' },
      { sourceId: '库存', datasetId: 'ds_b' },
    ])
  })

  it('还没盖过 datasetId 的源不进去（那是新建空壳报表那条路，调用方退回只给顶层句柄）', () => {
    // 塞进一个空句柄会让 sidecar 直接报 ARG_INVALID（「没给 datasetId，文档里也没有」），
    // 而那本该是「第一次保存」这种完全正常的情形。
    const d = { ...multi(), dataSources: [{ id: '订单' }, { id: '库存', datasetId: 'ds_b' }] }
    expect(sourceRefsOf(d)).toEqual([{ sourceId: '库存', datasetId: 'ds_b' }])
    expect(sourceRefsOf({ ...multi(), dataSources: [] })).toEqual([])
  })
})

describe('sheetOfComponent', () => {
  it('取卡片那份源写明的 `sheet`——它是「取数要收窄到哪一张表」的唯一出处', () => {
    const d = multi()
    expect(sheetOfComponent(d, d.pages[0].components[1])).toBe('Sheet2') // c_2 绑在「库存」上
  })

  it('源上没写 sheet（单表文件、所有存量文档）→ undefined，一句都不改：整份模型照旧交给 plan', () => {
    // 这一条是老报表「打开就好」的全部依据。回落成「第一张表」会让存量里那条 `query.sheet`
    // 当场变成 UNKNOWN_SHEET——等于打开就坏。
    const d = multi()
    expect(sheetOfComponent(d, d.pages[0].components[0])).toBeUndefined()
    const legacy = doc()
    expect(sheetOfComponent(legacy, legacy.pages[0].components[0])).toBeUndefined()
  })

  it('缺省那份源（卡片没写 `data.source`）看的是第一份源', () => {
    const d = multi()
    const c = { ...d.pages[0].components[1], data: { query: { measures: ['库存量'] } } }
    expect(sheetOfComponent(d, c)).toBeUndefined() // 落到「订单」，它没有 sheet
  })

  it('那份源被删了 → undefined（拿不到表就别擅自收窄到别人的表上）', () => {
    const gone = removeSource(multi(), '库存')
    expect(sheetOfComponent(gone, gone.pages[0].components[1])).toBeUndefined()
  })
})

describe('fieldsOfInspect', () => {
  const ins = () => ({
    ok: true,
    sheets: [
      { name: 'Sheet1', rowCount: 10, columns: [{ name: '地区', type: 'string' }], dimensions: ['地区'], measures: ['销售额'] },
      { name: 'Sheet2', rowCount: 2, columns: [{ name: '仓库', type: 'string' }], dimensions: ['仓库'], measures: ['库存量'] },
    ],
  })

  it('不给 sheet 就取第一张（与建报表时的 `reportFieldsOf` 同一口径）', () => {
    expect(fieldsOfInspect(ins())).toEqual({
      dimensions: [{ name: '地区' }],
      measures: [{ name: '销售额' }],
      columns: ['地区'],
      // 这两张 fixture 的列都是 `string`，画像里没给 `dateLike` → 一条日期列都没有。
      // 它是「所有字段下拉都读真实列」那条路要的东西：哪些列该出粒度控件、该配日期控件。
      dateLikeColumns: [],
      // 同理：没有数值列 → 「分档」入口一条都不出现（A4）。判据与 sidecar 的
      // `BIN_NOT_NUMERIC` 同源，客户端这份只管「别把存不下去的选项摆出来」。
      numericColumns: [],
    })
  })

  it('给了 sheet 就取那一张——A 的卡片要按 A 那份清单拼默认查询', () => {
    expect(fieldsOfInspect(ins(), 'Sheet2')).toEqual({
      dimensions: [{ name: '仓库' }],
      measures: [{ name: '库存量' }],
      columns: ['仓库'],
      dateLikeColumns: [],
      numericColumns: [],
    })
  })

  it('数值列才进 `numericColumns`：日期列与文本列都不行（分桶比的是数值大小）', () => {
    // `currency` / `percentage` 与 `number` 同档——三个名字是与 `query_dsl._NUMERIC_TYPES`
    // 同值的那一份。字符串列不在里面：`CASE WHEN col < 200` 打在文本上比出来的是
    // 「100 在 9 前面」那种序，画出来是一张顺序莫名其妙的图。
    const mixed = {
      ok: true,
      sheets: [
        {
          name: 'Sheet1',
          rowCount: 10,
          columns: [
            { name: '金额', type: 'number' },
            { name: '汇率', type: 'currency' },
            { name: '占比', type: 'percentage' },
            { name: '下单时间', type: 'date', dateLike: true },
            { name: '地区', type: 'string' },
          ],
          dimensions: ['地区'],
          measures: ['销售额'],
        },
      ],
    }
    expect(fieldsOfInspect(mixed)?.numericColumns).toEqual(['金额', '汇率', '占比'])
  })

  it('`dateLike` 的列进 `dateLikeColumns`：判据看值不看列名（名字不叫日期的也算）', () => {
    const withDates = {
      ok: true,
      sheets: [
        {
          name: 'Sheet1',
          rowCount: 10,
          columns: [
            { name: '下单时间', type: 'date', dateLike: true },
            { name: '发货日', type: 'string', dateLike: true },
            { name: '地区', type: 'string' },
          ],
          dimensions: ['地区'],
          measures: ['销售额'],
        },
      ],
    }
    expect(fieldsOfInspect(withDates)?.dateLikeColumns).toEqual(['下单时间', '发货日'])
  })

  it('给了 sheet 而那张不在 → undefined，**不回落到第一张**', () => {
    // 回落等于把 B 那列的清单印在 A 的卡片上，用户照着选完，保存时才报 UNKNOWN_FIELD——
    // 错在很远的地方才炸，而且看起来像是协议的问题。
    expect(fieldsOfInspect(ins(), '没有这张')).toBeUndefined()
  })

  it('ok:false 与「没有 sheet」都算没拿到——两条路在这里一视同仁', () => {
    expect(fieldsOfInspect({ ok: false, category: 'X' })).toBeUndefined()
    expect(fieldsOfInspect({ ok: true, sheets: [] })).toBeUndefined()
  })
})

/** 详情形（`datasets._inspect_joined`）：**带 `join` 的那次 inspect** 回的是平铺的一张清单，
 *  **没有 `sheets[]`**——右表的列带着 `<右表名>·` 前缀混在里面（这就是链上第 2 条左键的候选）。
 *
 *  它是 `fieldsOfInspect` 的**对面**那半，两份读法不可互换：把它们拿错，读者不会报错，只会拿到
 *  `undefined`——而 `undefined` 在界面上是「一个候选都没有」，看起来像「这张表没列」。
 *  2026-09-26 真机上正是这么坏的（弹窗左边的「主表列」0 个候选、右边 9 个）。 */
describe('fieldsOfJoined', () => {
  // fixture 照真机那份详情形抄（`columns[]` 的 `rawType/nullRate/distinctCount` 等键读者用不到，
  // 省掉——**所以这里是个 `as unknown as`**：形状是照抄的，只是没抄全，写全了这几条读不出差别）。
  // 最后那一列是链上第 1 条带进来的，前缀是 `report_join.JOIN_SEP`。
  const ins = () =>
    ({
      ok: true,
      datasetId: 'ds_main',
      sheet: '客户_恒信集团',
      rowCount: 2,
      leftRowCount: 2,
      columns: [
        { name: '订单编号', type: 'string', dateLike: false },
        { name: '销售日期', type: 'date', dateLike: true },
        { name: '数量', type: 'number', dateLike: false },
        { name: '职工信息·工号', type: 'string', dateLike: false },
      ],
      dimensions: [
        // 新 sidecar：`dimensions` 只交**表头**；轴名单独放在 `dimensionKinds` 里
        { column: '销售日期', type: 'date', cardinality: 2, name: '销售日期' },
      ],
      dimensionKinds: {
        销售日期: { type: 'date', column: '销售日期' },
        销售日期年: { type: 'date', column: '销售日期', transform: 'year' },
        销售日期月: { type: 'date', column: '销售日期', transform: 'month' },
      },
      measures: [{ name: '数量合计', expression: { agg: 'sum', column: '数量' }, type: 'number', sourceColumn: '数量' }],
    }) as unknown as DatasetInspectResult

  it('平铺的那一份照收：**关联带进来的前缀列也在候选里**（链上第 2 条左键就靠它）', () => {
    const got = fieldsOfJoined(ins())
    expect(got?.columns).toEqual(['订单编号', '销售日期', '数量', '职工信息·工号'])
    expect(got?.dimensions).toEqual([{ name: '销售日期' }])
    // 轴名只在那份额外清单里——少读它，关联源上的日期链会悄悄消失
    expect(got?.dimensionKinds?.['销售日期月']).toEqual({
      type: 'date', column: '销售日期', transform: 'month',
    })
    expect(got?.measures).toEqual([{ name: '数量合计', column: '数量' }])
    expect(got?.dateLikeColumns).toEqual(['销售日期'])
    expect(got?.numericColumns).toEqual(['数量'])
  })

  it('维度类型取**物理列**的类型，不是模型里那个（文本存的日期在这里是 `string`）', () => {
    // 照模型抄的话界面上会给出一个「配得上、存不下去」的日期控件：`query_dsl` 判范围算子用的是
    // 物理类型（见 `fieldsOfJoined` 的头注）。
    const got = fieldsOfJoined({
      ...ins(),
      columns: [
        { name: '下单日', type: 'string', dateLike: true },
        { name: '金额', type: 'number', dateLike: false },
      ],
      dimensions: [{ column: '下单日', type: 'date', cardinality: 3, name: '下单日' }],
      dimensionKinds: {
        下单日: { type: 'string', column: '下单日' },
        下单日月: { type: 'string', column: '下单日', transform: 'month' },
      },
    } as unknown as DatasetInspectResult)
    expect(got?.dimensionKinds?.['下单日月']).toEqual({ type: 'string', transform: 'month', column: '下单日' })
  })

  it('**概览那一份它读不动**（两半不可互换：拿错只会拿到 undefined，不报错）', () => {
    // 这一条就是那次回归的形状：调用点带了 `sheet`（于是 sidecar 回详情形），却拿 `fieldsOfInspect`
    // 去读它——回头那个反向的错也一并钉住，免得下次有人「顺手统一成一个函数」。
    expect(
      fieldsOfJoined({ ok: true, sheets: [{ name: 'Sheet1', rowCount: 3, columns: [{ name: '地区', type: 'string' }] }] } as DatasetInspectResult),
    ).toBeUndefined()
    expect(fieldsOfInspect(ins())).toBeUndefined()
  })

  it('ok:false 与一列都没有：算没拿到（调用方按「还没拉到」处理）', () => {
    expect(fieldsOfJoined({ ok: false, category: 'X' })).toBeUndefined()
    expect(fieldsOfJoined({ ok: true, columns: [] })).toBeUndefined()
  })
})

describe('queryKeyOf / queryForSource', () => {
  const Q = { dimensions: ['地区'], measures: ['销售额'], limit: 100 }
  const own = [{ field: '地区', op: 'in', value: ['华东'] }]
  const bar = [{ field: '仓库', op: 'in', value: ['一号库'] }]

  it('源上的 sheet 并进来——同一份工作簿的两张表不是同一条查询', () => {
    // 收窄这一下是「源决定表」的全部实现。记账没收窄（而取数收了）就是每打开一次全量重查，
    // 而记账收了窄（而取数没）就会把「换了另一张表」当成「查过了」跳过、数字一直停在旧表上。
    expect(queryKeyOf('ds_a', Q, 'Sheet2')).not.toBe(queryKeyOf('ds_a', Q))
    expect(queryForSource(Q, 'Sheet2')).toEqual({ ...Q, sheet: 'Sheet2' })
  })

  it('键按**数据集**算：两份源拼出逐字相同的 query 也必须是两个键', () => {
    expect(queryKeyOf('ds_a', Q)).not.toBe(queryKeyOf('ds_b', Q))
  })

  it('报表级筛选**并进**组件自己那条条件（AND），不是替换它', () => {
    expect(queryForSource({ ...Q, filters: own }, undefined, bar)).toEqual({
      ...Q,
      filters: [...own, ...bar],
    })
  })

  it('没有 sheet、没有筛选时原样交出去（老报表的查询一个字都不改）', () => {
    expect(queryForSource(Q)).toEqual(Q)
    expect(queryForSource(Q, undefined, [])).toEqual(Q)
  })

  it('入参一个都不动', () => {
    const raw = { ...Q, filters: own }
    queryForSource(raw, 'Sheet2', bar)
    expect(raw).toEqual({ ...Q, filters: own })
    expect(raw).not.toHaveProperty('sheet')
  })

  it('标了合计/小计要发的是**多出来**的查询，所以那几位必须进键——差它就是「拨了开关屏幕没动」', () => {
    // `wanted` 不改 query，改的是要发几条查询；而记账只看 query 的形状。差这一位，
    // 拨开关那一趟 effect 会因为「这条查询我查过了」直接跳过，屏幕上的合计行永远不出现。
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 1)).not.toBe(queryKeyOf('ds_a', Q))
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 2)).not.toBe(queryKeyOf('ds_a', Q))
    // 两位各管一条查询：只标小计的表不该被当成「合计也查过了」
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 1)).not.toBe(queryKeyOf('ds_a', Q, undefined, undefined, 2))
    // 归一成 0：undefined / 缺省是同一个键（设计器初值那处就是这么调的）
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 0)).toBe(queryKeyOf('ds_a', Q))
    expect(queryKeyOf('ds_a', Q, undefined, undefined, undefined)).toBe(queryKeyOf('ds_a', Q))
  })

  it('迷你趋势那条轴与期数也要进键：它们既不在 query 里，那一位位掩码也带不出来', () => {
    // 位 4 只说「这张卡配了迷你趋势」，**配的是哪条轴**一个字都不体现。差这一项，轴从「按月」
    // 改成「按年」时 effect 会当成「这条查询查过了」跳过，屏幕上那根线还是旧轴的。
    const may = { dimension: { column: '订单日期', transform: 'month' }, points: 6 }
    const year = { dimension: { column: '订单日期', transform: 'year' }, points: 6 }
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 4, undefined, undefined, may)).not.toBe(
      queryKeyOf('ds_a', Q, undefined, undefined, 4, undefined, undefined, year),
    )
    // `points` 更微妙：它**不改发出去的查询**（末几期是回来之后切的那一刀），所以只进键、不进
    // spec——不进键的话，改几期这个动作永远不会重算，屏幕上仍是上一刀的期数
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 4, undefined, undefined, may)).not.toBe(
      queryKeyOf('ds_a', Q, undefined, undefined, 4, undefined, undefined, { ...may, points: 12 }),
    )
    // 没配迷你趋势的卡片：不传与传 undefined 是同一个键（设计器初值那处传的是 `c.spark`）
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 0, undefined, undefined, undefined)).toBe(
      queryKeyOf('ds_a', Q),
    )
  })

  it('列轴那一维也要进键：位 16 只说「这张表要列合计」，**去掉的是哪一维**带不出来', () => {
    // 与上面 `spark` 那条同一个坑，而它更刺眼：折线画错了看得出来，一列合计错了看不出来
    // ——同一批行轴、同一个量纲，数值还都很合理。列轴从「地区」改成「月份」时那一组要重算
    // （去地区算 ≠ 去月份算），键不变就意味着屏幕上那一列还是上一个列轴的数。
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 16, undefined, undefined, undefined, '地区')).not.toBe(
      queryKeyOf('ds_a', Q, undefined, undefined, 16, undefined, undefined, undefined, '月份'),
    )
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 16, undefined, undefined, undefined, '地区')).not.toBe(
      queryKeyOf('ds_a', Q, undefined, undefined, 0, undefined, undefined, undefined, undefined),
    )
    // 没开透视的卡片：不传与传 undefined 同一个键（设计器那两处传的都是 `pivotDim(c)`）
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 0, undefined, undefined, undefined, undefined)).toBe(
      queryKeyOf('ds_a', Q),
    )
  })

  it('读者拨的**指标门槛**也要进键——它是唯一一位**连 SQL 都不发**的', () => {
    // 其余几位（sheet / 合计位 / spark 轴 / 列轴）好歹还是「发出去的查询或额外查询变了」，
    // 这一位变了的时候那条 SQL **逐字相同**（`query_dsl.plan` 不认识 `having`），门槛只能在
    // 回来的行上过一遍。不进键，设计器就会把它记成「问过了」直接跳过，屏幕上纹丝不动。
    const mf = [['f_8', '销售额', '>=', 1000000]]
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 0, undefined, undefined, undefined, undefined, mf)).not.toBe(
      queryKeyOf('ds_a', Q),
    )
    // 门槛本身变了（同一个 id、同一个字段、**换个数**）也要换键——这正是「拨一下数字不动」那条
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 0, undefined, undefined, undefined, undefined, mf)).not.toBe(
      queryKeyOf('ds_a', Q, undefined, undefined, 0, undefined, undefined, undefined, undefined, [['f_8', '销售额', '>=', 2000000]]),
    )
    // 没有指标筛选器的报表：不传与传空数组同一个键（设计器那条按源各算一份，没有就是空数组）
    expect(queryKeyOf('ds_a', Q, undefined, undefined, 0, undefined, undefined, undefined, undefined, [])).toBe(
      queryKeyOf('ds_a', Q),
    )
  })

  /** 下面这一组是**下钻那条备路**（DuckDB）接进来的地方：路径要改成查询、也要进键。 */
  describe('下钻路径', () => {
    const ask = (path: DrillStep[], levels = ['地区', '城市', '门店']) => ({ levels, path })
    const step = (dimension: string, value: DrillStep['value']): DrillStep => ({ dimension, value })

    it('加在**报表级筛选之后**：规则 3 要摘的排序项得连被阶梯换掉的那几维一起摘', () => {
      const raw = { ...Q, sort: [{ field: '销售额', direction: 'desc' as const }, { field: '地区', direction: 'asc' as const }] }
      const out = queryForSource(raw, undefined, bar, ask([step('地区', '华东')]))
      expect(out.filters).toEqual([...bar, { field: '地区', op: '=', value: '华东' }])
      // 阶梯接管维度（j=1）：「地区」不在输出里了，它的排序项必须跟着走
      expect(out.dimensions).toEqual(['城市', '门店'])
      expect(out.sort).toEqual([{ field: '销售额', direction: 'desc' }])
    })

    it('深度 0 / 没传 drill → 一个字都不改（「同一个引用」那条性质由 drillRewrite 自己钉着）', () => {
      expect(queryForSource(Q, undefined, bar, ask([]))).toEqual(queryForSource(Q, undefined, bar))
      // 没有 sheet、也没有筛选时连对象都不换
      expect(queryForSource(Q)).toBe(Q)
      expect(queryForSource(Q, undefined, undefined, ask([]))).toBe(Q)
    })

    it('键里带上路径：同一条查询下钻一层之后必须换一个键（否则「点了没反应」）', () => {
      const a = queryKeyOf('ds_a', Q, undefined, undefined, 0, ask([]))
      const b = queryKeyOf('ds_a', Q, undefined, undefined, 0, ask([step('地区', '华东')]))
      expect(a).not.toBe(b)
      // 不同层数、不同取值都是不同的键
      expect(b).not.toBe(queryKeyOf('ds_a', Q, undefined, undefined, 0, ask([step('地区', '华南')])))
      expect(b).not.toBe(queryKeyOf('ds_a', Q, undefined, undefined, 0, ask([step('地区', '华东'), step('城市', '上海')])))
    })

    it('深度 0 与「压根没传 drill」是**同一个键**——差这一下，每打开一次报表就把每张卡片重查一遍', () => {
      // 设计器的记账初值拿的是「没下钻」那份（那时还没有任何路径），实际取数那趟永远带着空路径
      expect(queryKeyOf('ds_a', Q, undefined, undefined, 0, ask([]))).toBe(queryKeyOf('ds_a', Q))
      expect(queryKeyOf('ds_a', Q, undefined, undefined, 1, ask([]))).toBe(queryKeyOf('ds_a', Q, undefined, undefined, 1))
    })

    it('阶梯换了也要换键（它在改写里真的用得上）', () => {
      const p = [step('地区', '华东')]
      expect(queryKeyOf('ds_a', Q, undefined, undefined, 0, ask(p, ['地区', '城市']))).not.toBe(
        queryKeyOf('ds_a', Q, undefined, undefined, 0, ask(p, ['地区', '门店'])),
      )
    })
  })
})

describe('wantsTotals / totalsSpecOf（合计那条额外查询）', () => {
  const dims: DatasetQuerySpec = { dimensions: ['地区'], measures: ['销售额'] }
  const spec: DatasetQuerySpec = {
    ...dims,
    sheet: 'Sheet2',
    limit: 100,
    sort: [{ field: '销售额', direction: 'desc' }],
  }

  it('只有 table 有合计行——别的组件标了也不查，与渲染面 `totalsRow` 同一条判据', () => {
    expect(wantsTotals({ type: 'table', totals: true } as ReportComponent)).toBe(true)
    expect(wantsTotals({ type: 'table' } as ReportComponent)).toBe(false)
    for (const type of ['kpi', 'chart', 'text', 'filter'] as const) {
      expect(wantsTotals({ type, totals: true } as ReportComponent)).toBe(false)
    }
  })

  it('对比卡那一支看的是 `compare.totals`（键住在 `compare` 下面，与表格那颗同名不同层）', () => {
    const cmp = (compare: unknown): ReportComponent =>
      ({ type: 'compare', compare }) as unknown as ReportComponent
    expect(wantsTotals(cmp({ totals: true }))).toBe(true)
    // 只认真正的 `true`（与 `sort`/`top` 同一条：文档是能手工改的，`"yes"` / `1` 都当没配）
    for (const v of [false, undefined, 'yes', 1, null, {}]) {
      expect(wantsTotals(cmp({ totals: v }))).toBe(false)
    }
    // **顶层那颗不算**：`comp.totals` 是平面表的表尾（同一颗键在透视表上指列合计），两件事
    expect(wantsTotals({ type: 'compare', totals: true } as ReportComponent)).toBe(false)
    // 「维度够不够」不在这里判（与 `wantsShare` 同一条）：没有分组维度的卡合计行画不出来，
    // 但那条判据落在渲染侧与 `cubeTotalsFor`/`totalsRow` 里——两处各写一遍迟早分家
    expect(wantsTotals(cmp({ totals: true, baseline: { kind: 'none' } }))).toBe(true)
  })

  it('**透视表不算**：同一颗开关在那一副形状下指的是最右那一组列合计（见 `wantsPivotTotals`）', () => {
    // 两支互斥，不是「两个都发」：平面表那条查询把维度全清空，透视表要的是「只摘掉列轴那一维」，
    // 发两条等于白花一次钱，而第一条的结果**折完就被摘掉了**（`pivotValues` 里那一步）。
    const pv = { type: 'table', totals: true, table: { pivot: '月份' } } as ReportComponent
    expect(wantsTotals(pv)).toBe(false)
    expect(wantsPivotTotals(pv)).toBe(true)
    // 关掉列轴那一格之后又回到平面表那条
    expect(wantsTotals({ ...pv, table: { pivot: undefined } })).toBe(true)
  })

  it('`pivot` 要**真是一个非空名字**才算数（空串与空白当没开，与面板那颗下拉同一条）', () => {
    const t = (pivot: unknown): ReportComponent =>
      ({ type: 'table', totals: true, table: { pivot } }) as unknown as ReportComponent
    expect(wantsPivotTotals(t(''))).toBe(false)
    expect(wantsPivotTotals(t('   '))).toBe(false)
    expect(wantsPivotTotals(t(123))).toBe(false)
    expect(wantsPivotTotals(t(undefined))).toBe(false)
    expect(wantsPivotTotals(t('月份'))).toBe(true)
    expect(pivotDim(t('月份'))).toBe('月份')
    expect(pivotDim(t(''))).toBeUndefined()
    // 别的组件没有 table 这一块，一律 undefined / false
    expect(pivotDim({ type: 'kpi', table: { pivot: '月份' } } as ReportComponent)).toBeUndefined()
    expect(wantsPivotTotals({ type: 'kpi', totals: true } as ReportComponent)).toBe(false)
  })

  it('**没标就不查**：这条开关同时是正确性开关与成本开关，`undefined` 就是不花那笔钱', () => {
    // 两个调用点的形状都是 `sumSpec ? … await queryDatasetById(sumSpec) : …`，
    // 所以这里的 `undefined` 就等于「一次也不多发」——不必去 spy 那个 IPC 函数。
    expect(totalsSpecOf(false, dims, spec)).toBeUndefined()
  })

  it('口径 = 清空分组维度；`sort`/`limit` 一并去掉（排序字段去维度后已不在输出列里）', () => {
    expect(totalsSpecOf(true, dims, spec)).toEqual({ ...dims, sheet: 'Sheet2', dimensions: [] })
  })

  it('组件静态筛选与报表筛选（已并进 spec）原样保留——筛选栏拨成什么样，合计就是那个范围的总数', () => {
    const withFilters: DatasetQuerySpec = {
      ...spec,
      filters: [{ field: '地区', op: 'in', value: ['华东'] }],
    }
    expect(totalsSpecOf(true, dims, withFilters)?.filters).toEqual(withFilters.filters)
  })

  it('没有分组维度 / 没有度量都不查：前者这张表本来就只有一行（表尾是重影），后者没东西可加', () => {
    // 与渲染面 `totalsRow`、cube 那条路 `cubeTotalsFor` 的抑制条件是同一条——三处一致才不会
    // 落进「查了却不画」（白花钱）或「画了却没数」（屏幕上出现一行空白）。
    expect(totalsSpecOf(true, { measures: ['销售额'] }, spec)).toBeUndefined()
    expect(totalsSpecOf(true, { dimensions: ['地区'] }, spec)).toBeUndefined()
    expect(totalsSpecOf(true, { dimensions: [], measures: [] }, spec)).toBeUndefined()
  })
})

describe('pivotTotalsSpecOf（列合计那条额外查询，§22.2）', () => {
  const dims: DatasetQuerySpec = { dimensions: ['地区', '月份'], measures: ['销售额'] }
  const spec: DatasetQuerySpec = {
    ...dims,
    sheet: 'Sheet2',
    limit: 100,
    sort: [{ field: '销售额', direction: 'desc' }],
    topN: { measure: '销售额', n: 5 },
    having: [{ measure: '销售额', op: '>', value: 0 }],
  }

  it('口径 = **只摘掉列轴那一维**（与 `totalsSpecOf` 的清空维度是同一颗开关的两种形状）', () => {
    expect(pivotTotalsSpecOf(true, '月份', dims, spec)).toEqual({
      ...dims,
      dimensions: ['地区'],
      sheet: 'Sheet2',
    })
  })

  it('`sort` / `limit` / `topN` / `having` 一并去掉——四个「怎么摆这些分组行」的键都随维度没了', () => {
    // 这四个键说的都是「行轴上挑哪几行」：行轴换了一组维度之后，原来说的那几行既不在这里、
    // 按它们排出来的次序也不成立。**不摘 `filters`**：那是「算哪些行」的范围，与怎么摆无关
    // （与 `totalsSpecOf` 同一条口径）。
    const withFilters: DatasetQuerySpec = { ...spec, filters: [{ field: '地区', op: 'in', value: ['华东'] }] }
    const out = pivotTotalsSpecOf(true, '地区', dims, withFilters)
    expect(out).toEqual({
      dimensions: ['月份'],
      measures: ['销售额'],
      sheet: 'Sheet2',
      filters: withFilters.filters,
    })
    expect(out?.sort).toBeUndefined()
    expect(out?.limit).toBeUndefined()
    expect(out?.topN).toBeUndefined()
    expect(out?.having).toBeUndefined()
  })

  it('对象形态的维度按**它输出列的名字**认（`_dim_ref`「别名就是列名」，不是拼出来的语义名）', () => {
    // `{column:'订单日期', transform:'month'}` 的输出列就叫「订单日期」——从前以为会拼成
    // 「订单日期月」，照那个名字去比就永远比不中，那一组合计于是**静默地**长不出来。
    const obj: DatasetQuerySpec = {
      dimensions: ['地区', { column: '订单日期', transform: 'month' }],
      measures: ['销售额'],
    }
    expect(pivotTotalsSpecOf(true, '订单日期', obj, spec)?.dimensions).toEqual(['地区'])
    expect(pivotTotalsSpecOf(true, '订单日期月', obj, spec)).toBeUndefined()
  })

  it('**没开就不查 / 指不到就不查**：这一条同时是正确性开关与成本开关', () => {
    // 没开（位 16 没置起来）
    expect(pivotTotalsSpecOf(false, '月份', dims, spec)).toBeUndefined()
    // 没给列轴那一维（组件上没写、或写着个空串）
    expect(pivotTotalsSpecOf(true, undefined, dims, spec)).toBeUndefined()
    // 名字不在 `query.dimensions` 里：留着它当参数去查会静默地查成「没摘」，那一列于是是错的
    expect(pivotTotalsSpecOf(true, '不存在的维度', dims, spec)).toBeUndefined()
    // 没有度量就没东西可算
    expect(pivotTotalsSpecOf(true, '月份', { dimensions: ['地区', '月份'] }, spec)).toBeUndefined()
    // 只有一维时摘掉它就等于清空维度——那是平面表那条合计的形状，不是列合计
    expect(pivotTotalsSpecOf(true, '月份', { dimensions: ['月份'], measures: ['销售额'] }, spec)).toBeUndefined()
  })

  it('**不动传进来的那两个 query**（`spec` 是拼好的那一份，`raw` 是组件自己的定义）', () => {
    const before = JSON.stringify([dims, spec])
    pivotTotalsSpecOf(true, '月份', dims, spec)
    expect(JSON.stringify([dims, spec])).toBe(before)
  })
})

describe('wantsShare（占比那条额外查询，§22.9 G4）', () => {
  const dims: DatasetQuerySpec = { dimensions: ['地区'], measures: ['销售额'] }
  const spec: DatasetQuerySpec = { ...dims, sheet: 'Sheet2', limit: 100 }

  it('只有 KPI 有占比这一行，而且得真开了那一档——别的组件标了也不查', () => {
    expect(wantsShare({ type: 'kpi', kpiStyle: { share: true } } as ReportComponent)).toBe(true)
    expect(wantsShare({ type: 'kpi', kpiStyle: {} } as ReportComponent)).toBe(false)
    expect(wantsShare({ type: 'kpi' } as ReportComponent)).toBe(false)
    // 只认 `=== true`：手写的 `"yes"` / 1 一律当没开（与 `wantsTotals` 那些同一条）
    expect(wantsShare({ type: 'kpi', kpiStyle: { share: 'yes' } } as unknown as ReportComponent)).toBe(false)
    for (const type of ['table', 'chart', 'text', 'filter'] as const) {
      expect(wantsShare({ type, kpiStyle: { share: true } } as ReportComponent)).toBe(false)
    }
  })

  it('**没开就不查**：这条开关同时是正确性开关与成本开关，`undefined` 就是不花那笔钱', () => {
    expect(totalsSpecOf(wantsShare({ type: 'kpi', kpiStyle: {} } as ReportComponent), dims, spec)).toBeUndefined()
  })

  it('分母那条查询**就是合计那一条**（`totalsSpecOf`，一个字节都不另写）', () => {
    // 「一个分组维度都不留的那一行」两处要的是同一句话——各写一个 `shareSpecOf` 的话，
    // 哪天有人只改了其中一条，症状是「合计对了、占比错了」，而两张卡隔着半屏没人会发现
    const comp = { type: 'kpi', kpiStyle: { share: true } } as ReportComponent
    expect(totalsSpecOf(wantsShare(comp), dims, spec)).toEqual(totalsSpecOf(true, dims, spec))
    // 没有分组维度就不查：那张卡上这个数本来就是全量，占比恒 100%（渲染面也不画那一行）
    expect(totalsSpecOf(wantsShare(comp), { measures: ['销售额'] }, spec)).toBeUndefined()
  })
})

describe('wantsSubtotals / subtotalsSpecOf（分组小计那条额外查询）', () => {
  const dims: DatasetQuerySpec = { dimensions: ['地区', '品类'], measures: ['销售额', '毛利'] }
  const spec: DatasetQuerySpec = {
    ...dims,
    sheet: 'Sheet2',
    limit: 100,
    sort: [{ field: '销售额', direction: 'desc' }],
  }

  it('只有 table 有分组小计——别的组件标了也不查，与渲染面 `tableRenderRows` 同一条判据', () => {
    expect(wantsSubtotals({ type: 'table', subtotals: true } as ReportComponent)).toBe(true)
    expect(wantsSubtotals({ type: 'table' } as ReportComponent)).toBe(false)
    for (const type of ['kpi', 'chart', 'text', 'filter'] as const) {
      expect(wantsSubtotals({ type, subtotals: true } as ReportComponent)).toBe(false)
    }
  })

  it('**没标就不查**：与合计那条同一个成本开关，`undefined` 就是不花那笔钱', () => {
    expect(subtotalsSpecOf(false, dims, spec)).toBeUndefined()
  })

  it('口径 = 维度**只留第一个**；`sort`/`limit` 一并去掉（与 `totalsSpecOf` 同一句）', () => {
    // 不是「把组里的行加起来」：avg 与比率加起来不等于整体口径（各组的平均再平均 ≠ 总平均），
    // 所以是**按组重算**——把维度截到第一个，让上面对每个组各算一次真值
    expect(subtotalsSpecOf(true, dims, spec)).toEqual({ ...dims, sheet: 'Sheet2', dimensions: ['地区'] })
  })

  it('维度 < 2 个不查：那种表的每一组就是一行本身，小计是重影', () => {
    // 与渲染面 `tableRenderRows`、cube 那条路 `cubeSubtotalsFor` 是同一条——手写 JSON 也一致
    expect(subtotalsSpecOf(true, { dimensions: ['地区'], measures: ['销售额'] }, spec)).toBeUndefined()
    expect(subtotalsSpecOf(true, { dimensions: [], measures: ['销售额'] }, spec)).toBeUndefined()
  })

  it('没有度量不查（与合计那条同一句：没东西可加）', () => {
    expect(subtotalsSpecOf(true, { dimensions: ['地区', '品类'] }, spec)).toBeUndefined()
  })

  it('组件静态筛选与报表筛选原样保留——筛选栏拨成什么样，小计就是那个范围的分组口径', () => {
    const withFilters: DatasetQuerySpec = {
      ...spec,
      filters: [{ field: '地区', op: 'in', value: ['华东'] }],
    }
    expect(subtotalsSpecOf(true, dims, withFilters)?.filters).toEqual(withFilters.filters)
  })
})

describe('wantsSpark / sparkSpecOf（迷你趋势那条额外查询）', () => {
  const q: DatasetQuerySpec = { measures: ['销售额'] }
  const spec: DatasetQuerySpec = {
    ...q,
    sheet: 'Sheet2',
    limit: 100,
    sort: [{ field: '销售额', direction: 'desc' }],
    topN: { measure: '销售额', n: 5 },
  }
  const axis = { column: '订单日期', transform: 'month' }

  it('只有 KPI 有迷你趋势，而且得真配了那条轴——别的组件标了也不查', () => {
    expect(wantsSpark({ type: 'kpi', spark: { dimension: axis } } as ReportComponent)).toBe(true)
    // 字符串轴也认（与 `query.dimensions` 里的写法同一套语言）
    expect(wantsSpark({ type: 'kpi', spark: { dimension: '订单日期月' } } as ReportComponent)).toBe(true)
    expect(wantsSpark({ type: 'kpi' } as ReportComponent)).toBe(false)
    expect(wantsSpark({ type: 'kpi', spark: {} } as ReportComponent)).toBe(false)
    for (const type of ['table', 'chart', 'text', 'filter'] as const) {
      expect(wantsSpark({ type, spark: { dimension: axis } } as ReportComponent)).toBe(false)
    }
  })

  it('**没标就不查**：与合计/小计同一个成本开关，`undefined` 就是不花那笔钱', () => {
    expect(sparkSpecOf(false, axis, q, spec)).toBeUndefined()
    // 位掩码那一位开着、但轴上什么都没写（面板清空后的样子）也一样不查
    expect(sparkSpecOf(true, undefined, q, spec)).toBeUndefined()
  })

  it('口径 = 换那条轴、只留头一个度量、**按轴升序**；`limit`/`topN`/`having` 一并去掉', () => {
    // 升序是**要害**：末 N 期只能在排完序之后切（`withSpark`），交给 `limit` 切到的是最早那几期
    expect(sparkSpecOf(true, axis, q, spec)).toEqual({
      ...spec,
      dimensions: [axis],
      measures: ['销售额'],
      sort: [{ field: '订单日期', direction: 'asc' }],
      limit: undefined,
      topN: undefined,
      having: undefined,
    })
  })

  it('`sort` 的字段名按轴的写法取：字符串轴用它自己，对象轴用里面那个 `column`', () => {
    // 与 `_dim_ref`「别名就是列名」同一把尺子——猜错的代价是 UNKNOWN_FIELD（这条查询整条作废）
    expect(sparkSpecOf(true, '订单日期月', q, spec)?.sort).toEqual([{ field: '订单日期月', direction: 'asc' }])
    expect(sparkSpecOf(true, axis, q, spec)?.sort).toEqual([{ field: '订单日期', direction: 'asc' }])
  })

  it('没有度量就不查：这张卡本来就没有可画的那条线', () => {
    expect(sparkSpecOf(true, axis, { dimensions: ['地区'] }, spec)).toBeUndefined()
  })

  it('组件静态筛选与报表筛选原样保留——筛选栏拨成什么样，那条线就是那个范围', () => {
    const withFilters: DatasetQuerySpec = { ...spec, filters: [{ field: '地区', op: 'in', value: ['华东'] }] }
    expect(sparkSpecOf(true, axis, q, withFilters)?.filters).toEqual(withFilters.filters)
  })
})

describe('extraQueries（这张卡要发几条额外查询：位掩码）', () => {
  const t = (extra: Partial<ReportComponent>): ReportComponent => ({ type: 'table', ...extra }) as ReportComponent
  const k = (extra: Partial<ReportComponent>): ReportComponent => ({ type: 'kpi', ...extra }) as ReportComponent

  it('每一位各管一条额外查询，各是 2 的幂（相加不会串位）', () => {
    expect(extraQueries(t({}))).toBe(0)
    expect(extraQueries(t({ totals: true }))).toBe(1)
    expect(extraQueries(t({ subtotals: true }))).toBe(2)
    expect(extraQueries(t({ totals: true, subtotals: true }))).toBe(3)
    expect(extraQueries(k({ spark: { dimension: '订单日期月' } }))).toBe(4)
    expect(extraQueries(k({ kpiStyle: { share: true } }))).toBe(8)
    // 同一张卡上两档都开：4 + 8（撞位的话这里会出来 0 或者别的数）
    expect(extraQueries(k({ spark: { dimension: '订单日期月' }, kpiStyle: { share: true } }))).toBe(12)
  })

  it('位 16 是**透视形状的合计**：与位 1 互斥（同一个开关的两种形状），各自记账才看得出形状变了', () => {
    expect(extraQueries(t({ totals: true, table: { pivot: '月份' } }))).toBe(16)
    // 关掉列轴那一格：同一张表退回位 1。**两位不是同一个数**——形状换了就是另一条查询要发，
    // 键跟着变（`queryKeyOf` 那一位），合成一位的话切形状时屏幕不动
    expect(extraQueries(t({ totals: true, table: { pivot: undefined } }))).toBe(1)
    // 换成别的形状也各是各的：透视 + 小计 = 16 + 2（小计那一维与列轴无关，仍按行轴头一维分）
    expect(extraQueries(t({ totals: true, subtotals: true, table: { pivot: '月份' } }))).toBe(18)
    // 没开透视的存量定义**一个字节都不变**：位 1 照旧
    expect(extraQueries(t({ totals: true }))).toBe(1)
  })

  it('非 table / 非 kpi 组件即使都标了也是 0（每一位各自判过 type，不是这里再判一次）', () => {
    expect(extraQueries({ type: 'chart', totals: true, subtotals: true } as ReportComponent)).toBe(0)
    expect(extraQueries({ type: 'chart', kpiStyle: { share: true }, spark: { dimension: '订单日期月' } } as ReportComponent))
      .toBe(0)
  })
})

describe('reorderSource（右栏那一列拖拽排序）', () => {
  /** 三份源、三类卡片：**没写源的取数卡片**（缺省 = 第一份「订单」）、写明源的那张、以及一个
   *  不取数的文本组件。要动的只有第一类，所以三类都得在场。三份源是为了把「搬家」与「换位」
   *  分开——两份源时那两种挪法给出同一个结果，测不出来。 */
  function draggable(): ReportDoc {
    return {
      version: '1.0',
      report: { name: '销售报表', theme: 'vivid' },
      dataSources: [
        { id: '订单', datasetId: 'ds_a' },
        { id: '库存', datasetId: 'ds_b', sheet: 'Sheet2' },
        { id: '门店', datasetId: 'ds_c', sheet: 'Sheet3' },
      ],
      pages: [
        {
          id: 'p_1',
          title: '概览',
          components: [
            {
              id: 'c_1',
              type: 'chart',
              layout: { x: 0, y: 0, w: 6, h: 6 },
              data: { query: { dimensions: ['地区'], measures: ['销售额'] } },
            },
            {
              id: 'c_2',
              type: 'kpi',
              layout: { x: 6, y: 0, w: 3, h: 2 },
              data: { source: '库存', query: { measures: ['库存量'] } },
            },
            { id: 'c_3', type: 'text', layout: { x: 0, y: 6, w: 12, h: 2 }, text: '一段正文' },
          ],
        },
      ],
    }
  }

  const ids = (d: ReportDoc) => (d.dataSources ?? []).map((s) => s.id)

  it('搬家不是换位：把最后一份拖到最前，中间那些整体后移', () => {
    // 换位的话是 ['门店','库存','订单']——两种挪法只有三份源以上才分得开
    expect(ids(reorderSource(draggable(), '门店', '订单'))).toEqual(['门店', '订单', '库存'])
  })

  it('往后拖也一样：把第一份拖到最后一份的位置上', () => {
    expect(ids(reorderSource(draggable(), '订单', '门店'))).toEqual(['库存', '门店', '订单'])
  })

  it('那一行自己那几个字段跟着走（dataset/sheet 不是按位置存的）', () => {
    expect(reorderSource(draggable(), '门店', '订单').dataSources[0]).toEqual({
      id: '门店',
      datasetId: 'ds_c',
      sheet: 'Sheet3',
    })
  })

  it('拖回原位、或 id 认不出来：原样返回**同一个引用**（不白标一次脏、不白记一步撤销）', () => {
    const d = draggable()
    expect(reorderSource(d, '订单', '订单')).toBe(d)
    expect(reorderSource(d, '订单', '查无此源')).toBe(d)
    expect(reorderSource(d, '查无此源', '订单')).toBe(d)
  })

  it('先建卡片、后加第二份源：拖完那些「没写源」的卡片仍指着**老的第一份**', () => {
    // 这条是这个函数存在的理由。没写 `data.source` 的卡片，归属是**由数组顺序暗指的**——
    // 不钉死的话，把别的源拖到第 0 位那一刻它们就改了口径（列名对不上 → 保存被拒 UNKNOWN_FIELD，
    // 而报错说的是某张卡片字段不存在，人在拖列表，症状在别处）。
    const d = draggable()
    expect(sourceIdOfComponent(d, d.pages[0].components[0])).toBe('订单')
    const next = reorderSource(d, '库存', '订单')
    // 正面控制：顺序**真变了**（否则下面那条断言在「什么都没发生」上也是绿的）
    expect(ids(next)).toEqual(['库存', '订单', '门店'])
    // 口径一字未变，而且是明写下来的
    expect(next.pages[0].components[0].data?.source).toBe('订单')
    expect(sourceIdOfComponent(next, next.pages[0].components[0])).toBe('订单')
  })

  it('钉的是**老**的第一份，不是新顺序里的第一份', () => {
    // 拖「门店」到最前时，新第一份是门店——照着它钉就等于**顺手把那些卡片改绑了**
    const next = reorderSource(draggable(), '门店', '订单')
    expect(next.pages[0].components[0].data?.source).toBe('订单')
  })

  it('只补「没写源」的取数卡片：写明了的那张与不取数的文本都原样（同一个引用）', () => {
    const d = draggable()
    const next = reorderSource(d, '门店', '订单')
    expect(next.pages[0].components[1]).toBe(d.pages[0].components[1])
    // 文本组件**不凭空多一层 `data`**：它不取数，多那一层只是给「缺省 = 第一份」这条暗规则
    // 添一个莫名其妙的持有者
    expect(next.pages[0].components[2]).toBe(d.pages[0].components[2])
    expect('data' in next.pages[0].components[2]).toBe(false)
  })

  it('一张要补的卡片都没有时，`pages` 连那个数组引用都不动', () => {
    const d = draggable()
    d.pages[0].components = [d.pages[0].components[1]] // 只留写明源的那张 KPI
    expect(reorderSource(d, '库存', '订单').pages).toBe(d.pages)
  })

  it('另一页没有要补的卡片时，那一页原样（逐页判，不是整份一起重造）', () => {
    const d = draggable()
    d.pages.push({ id: 'p_2', title: '明细', components: [d.pages[0].components[1]] })
    expect(reorderSource(d, '库存', '订单').pages[1]).toBe(d.pages[1])
  })
})

/** 那一列**接上了没有**（右栏没有组件测试基建——本仓只测 lib，见 CONTAINER-PLAN §8——所以同
 *  「跳转那一栏」那条：读源码守最要紧的两个形状）。守的是两件**只有读者那侧看得出来**的事：
 *
 *  1. 排序**落回上面那个纯函数**。就地 `splice` 一遍数组的话，「钉住缺省源」那一整组测的是一份
 *     没人用的副本，而在真报表上那一拖会顺手改掉一批卡片的口径。
 *  2. **只有手柄能抓**。整行顺手挂 `listeners` 的话，指针按下去 4px 就变成拖拽——而这一行
 *     **整行可点弹预览**（`ReportSourcePreviewModal` 那个入口），两件事会互相吃掉。 */
describe('数据源那一列：排序接上了', () => {
  const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')

  it('排序走 lib 里那个纯函数（设计器自己不挪数组）', () => {
    expect(designer).toContain('ids={dataSources.map((s) => s.id)}')
    expect(designer).toContain('onMove={(from, to) => update(reorderSource(draft, from, to))}')
  })

  it('手柄是**唯一**抓得起来的地方（`...handle` 全文件只出现一次）', () => {
    expect(designer.split('...handle').length - 1).toBe(1)
    expect(designer).toContain('props={{ ...handle, onClick: (e) => e.stopPropagation() }}')
    // 拖拽收尾时浏览器补发的那一发 `click` 会落在这一行身上（拖完弹一张预览盖住右栏）：手柄
    // 自己掐断它，是这条唯一挡得住的地方
    expect(designer).toContain('onClick: (e) => e.stopPropagation()')
  })

  it('只有一份源时手柄换成空位，且 `disabled` 与「画不画」同步给（一处给漏就是假的抓手）', () => {
    expect(designer).toContain('disabled={!canReorder}')
    expect(designer).toContain('const canReorder = dataSources.length > 1')
    expect(designer).toContain('<DragHandleSlot />')
  })
})

/** 块尾那两颗**各占一行整宽，一主一次**（用户口径：还是换成两行，但两个按钮分个主次）。
 *
 *  守的是四件：①两颗上下两行（并排那一版在 117 的槽里装不下「添加单个数据源」，得缩到 12px
 *  才勉强一行）；②整宽（`AddButton` 自带 `width: '100%'`，不套槽就不会撑出面板）；③**主次分得开**
 *  ——加一份源是主色、配关联是次色，两颗长得一模一样的话「两件事」就说不出来；④词条**不复用**
 *  `source.add` / `source.join`，那两个还是文件选择器与关联弹窗的标题。 */
describe('数据源块尾：两颗上下两行，一主一次', () => {
  const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')

  it('文案分得开：单个 / 关联，且是新开的词条', () => {
    expect(designer).toContain('ai.report.source.addOne')
    expect(designer).toContain('ai.report.source.addJoin')
    // `add'`（带引号，新开的两个词条不匹配）全文件只剩一处——文件选择器那只弹窗的标题。
    // 复用它的话，改这两颗按钮的文案等于顺手改掉那只弹窗的标题。
    expect(designer.split("ai.report.source.add'").length - 1).toBe(1)
  })

  it('上下两行、各占整宽，块身里不再套并排的槽', () => {
    const tail = designer.slice(designer.indexOf('ai.report.source.addOne') - 900, designer.indexOf('ai.report.source.addJoin') + 200)
    // 两行的形状：一列 flex + `GAP.field` 那档间距
    expect(tail).toContain("flexDirection: 'column'")
    expect(tail).toContain('gap: GAP.field')
    // 并排那一版留下的东西全没了：槽（`...FILL, display: 'flex'`）与那支为 117 宽量出来的按钮样式
    expect(designer).not.toContain("...FILL, display: 'flex'")
    expect(designer).not.toContain('TWO_UP_BTN')
    // 整宽由 `AddButton` 自己给（`width: '100%'`），不靠外层槽
    expect(designer).toContain('const FULL_BTN')
    expect(designer.split('style={FULL_BTN}').length - 1).toBe(2)
  })

  it('**主次分得开**：加一份源是主色，配关联是次色（块尾这一块里只给一颗）', () => {
    const addOne = designer.indexOf('ai.report.source.addOne')
    const addJoin = designer.indexOf('ai.report.source.addJoin')
    // 主色那一颗就在 `addOne` 那一段里（`<AddButton type="primary" …>`）
    expect(designer.slice(addOne - 200, addOne)).toContain('type="primary"')
    // 次色那一颗**不写 `type`**（antd 默认那档）：两颗都上主色，主次就没了
    expect(designer.slice(addJoin - 200, addJoin)).not.toContain('type="primary"')
    // 整份文件里别处当然还有主色按钮（「新建面板」那两颗），所以只看块尾这一段
    const tail = designer.slice(addOne - 900, addJoin + 200)
    expect(tail.split('type="primary"').length - 1).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// 指标筛选器的作用范围（§22.5）
// ---------------------------------------------------------------------------

/** `filterInSource` 是 `filterHits` 的**前半截**，单拎出来是因为有三处调用点手上只有**一个**
 *  源 id（画布预览 `valuesOfCube`、产物里 `MFILTERS[sid]` 的分桶、设计器 DuckDB 那条回落路）。
 *
 *  为什么它必须与 `filterHits` 用同一条规则：维度那几档即使全喂也不会串源——sidecar 按源建
 *  `filterGrain`，哪条筛选器进哪几份 cube 是**物化时就定死的**。指标那一档没有那道闸（阈值是在
 *  归并层现算的），喂错源就是「限定到 A 的门槛顺带筛掉了 B 上那张同名指标卡」——两份源都有
 *  「金额合计」是常事，而屏幕上完全看不出区别。 */
describe('filterInSource（这条筛选器管不管这份源）', () => {
  const auto: ReportFilter = { id: 'f_1', label: '地区', field: '地区', control: 'select' }
  const scoped: ReportFilter = { ...auto, sources: ['订单'] }
  const num: ReportFilter = { id: 'f_8', label: '销售额', field: '销售额', control: 'number' }
  const numScoped: ReportFilter = { ...num, sources: ['订单'] }

  it('写了 `sources`：只认它点名的那几份', () => {
    expect(filterInSource(scoped, '订单')).toBe(true)
    expect(filterInSource(scoped, '客户')).toBe(false)
  })

  it('没写：一律为真（「自动」那一半要字段清单，`filterHits` 才判得了）', () => {
    // 这里回 `true` 是**故意放行**：指标那一档到执行点还有一道逐卡的闸
    // （`measureHavingOf` 看的是这张卡视图的 `measures`，比按源判更准），
    // 而没有那道闸的维度档压根不走这条判断（它走 `filterHits`）。
    expect(filterInSource(auto, '订单')).toBe(true)
    expect(filterInSource(auto, '客户')).toBe(true)
  })

  it('**指标那一档也一样**（这一条正是上面那个「顺带筛掉 B」的判据）', () => {
    expect(filterInSource(numScoped, '订单')).toBe(true)
    expect(filterInSource(numScoped, '客户')).toBe(false)
    expect(filterInSource(num, '客户')).toBe(true)
  })

  it('与 `filterHits` 不打架：明写的那一份两边给出同一个答案', () => {
    const sources = [
      { id: '订单', fields: undefined },
      { id: '客户', fields: undefined },
    ]
    expect(filterHits(scoped, sources)).toEqual(['订单'])
    expect(sources.map((s) => filterInSource(scoped, s.id))).toEqual([true, false])
  })
})
