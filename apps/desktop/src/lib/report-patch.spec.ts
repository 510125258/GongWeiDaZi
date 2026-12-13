/** 组件级 AI 编辑（V2）补丁合并的单测。
 *
 *  钉住的核心不是「合并对不对」（浅合并错不到哪去），而是**没被点名的东西原样带过去**：
 *  `toBe` 引用相等是「未提及的页 / 组件逐字不变」的机器可验证形式——设计稿 §18 把静默改坏
 *  未提及组件列为最危险的一类 bug，这条断言就是防它的那道锁。其余是错误路径：一次收全、
 *  有错就一点都不改。
 */
import { describe, expect, it } from 'vitest'
import { applyReportPatches, type ReportPatch } from './report-patch'
import type { ReportComponent, ReportDoc } from './office-client'

function comp(id: string, extra: Partial<ReportComponent> = {}): ReportComponent {
  return { id, type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, ...extra }
}

function doc(): ReportDoc {
  return {
    version: '1.0',
    report: { name: '销售月报' },
    dataSources: [{ id: '数据', datasetId: 'ds-1' }],
    pages: [
      { id: 'p1', title: '总览', components: [comp('c1'), comp('c2', { type: 'chart', chart: { type: 'bar' } })] },
      { id: 'p2', title: '明细', components: [comp('c3', { type: 'table' })] },
    ],
  }
}

const ok = (r: ReturnType<typeof applyReportPatches>) => {
  if ('errors' in r) throw new Error(`预期成功，却报错：${r.errors.join(' / ')}`)
  return r
}

describe('applyReportPatches', () => {
  it('未提及的页与组件保持同一引用（增量改动的核心保证）', () => {
    const base = doc()
    const r = ok(applyReportPatches(base, [{ op: 'set', id: 'c1', fields: { layout: { x: 3, y: 0, w: 3, h: 2 } } }]))

    // 碰过的组件是新的
    expect(r.doc.pages[0].components[0]).not.toBe(base.pages[0].components[0])
    // 同页里没碰的组件、整页没碰的页，连对象带数组原样带过去
    expect(r.doc.pages[0].components[1]).toBe(base.pages[0].components[1])
    expect(r.doc.pages[1]).toBe(base.pages[1])
    expect(r.doc.dataSources).toBe(base.dataSources)
  })

  it('修订不丢顶层键：refresh.template（映射记忆）连引用原样带过去', () => {
    const base: ReportDoc = {
      ...doc(),
      refresh: {
        at: '2026-08-17T00:00:00.000Z',
        source: '职工信息_v2.xlsx',
        mappings: [],
        recon: [],
        hadLowConfidence: true,
        template: [{ from: '部门', to: '所属部门', kind: 'dimension', at: '2026-08-17T00:00:00.000Z', confidence: 0.85 }],
      },
    }
    const r = ok(applyReportPatches(base, [{ op: 'set', id: 'c2', fields: { chart: { type: 'line' } } }]))

    // 修订只重建 pages / report；记忆挂在顶层，掉了就等于「改一次图，下期又得逐条重认一遍」
    expect(r.doc.refresh).toBe(base.refresh)
    expect(r.doc.refresh?.template?.[0].from).toBe('部门')
  })

  it('set 是顶层浅合并：没写的字段不动，data / query 不可能被误伤', () => {
    const base = doc()
    const c2 = base.pages[0].components[1]
    const r = ok(applyReportPatches(base, [{ op: 'set', id: 'c2', fields: { chart: { type: 'pie' } } }]))

    const next = r.doc.pages[0].components[1]
    expect(next.chart).toEqual({ type: 'pie' })
    expect(next.layout).toEqual(c2.layout)
    expect(next.id).toBe('c2')
    expect(r.applied).toEqual(['set c2'])
  })

  it('fields 里值为 null = 删掉那个键', () => {
    const base = doc()
    base.pages[0].components[1].text = undefined
    const r = ok(
      applyReportPatches(base, [{ op: 'set', id: 'c2', fields: { type: 'text', text: '本月概览', chart: null } }]),
    )
    const next = r.doc.pages[0].components[1] as unknown as Record<string, unknown>
    expect(next.type).toBe('text')
    expect(next.text).toBe('本月概览')
    expect('chart' in next).toBe(false)
  })

  it('add 追加到指定页末尾；remove 跨页查找并删掉', () => {
    const base = doc()
    const r = ok(
      applyReportPatches(base, [
        { op: 'add', page: 'p2', component: comp('c9', { type: 'text', text: '结尾' }) },
        { op: 'remove', id: 'c1' },
      ]),
    )
    expect(r.doc.pages[1].components.map((c) => c.id)).toEqual(['c3', 'c9'])
    expect(r.doc.pages[0].components.map((c) => c.id)).toEqual(['c2'])
    expect(r.applied).toEqual(['add c9 → p2', 'remove c1'])
    // 没被 add/remove 的那页仍是原引用
    expect(r.doc.pages[0]).not.toBe(base.pages[0])
    expect(base.pages[0].components.map((c) => c.id)).toEqual(['c1', 'c2'])
  })

  it('不改入参（纯函数）', () => {
    const base = doc()
    const snapshot = JSON.stringify(base)
    ok(applyReportPatches(base, [{ op: 'remove', id: 'c1' }, { op: 'set', id: 'c2', fields: { type: 'text' } }]))
    expect(JSON.stringify(base)).toBe(snapshot)
  })

  it('错误一次收全，且一处非法就一点都不改', () => {
    const base = doc()
    const r = applyReportPatches(base, [
      { op: 'set', id: 'nope', fields: {} },
      { op: 'add', page: 'p1', component: comp('c1') },
      { op: 'remove', id: 'c3' },
      { op: 'frobnicate', id: 'c1' },
    ] as unknown as ReportPatch[])
    if (!('errors' in r)) throw new Error('预期报错')
    // 三个错一次收全（remove c3 本身合法，但整批不生效——半改一半比不改更难排查）
    expect(r.errors).toHaveLength(3)
    expect(r.errors[0]).toContain('nope')
    expect(r.errors[0]).toContain('c1/c2/c3') // 附带现有 id，让模型一轮就能改对
    expect(r.errors[1]).toContain('已被占用')
    expect(r.errors[2]).toContain('frobnicate')
  })

  it('改组件 id / 缺 id / 空补丁 / 字段形状不对 → 各有明确报错', () => {
    const base = doc()
    const bad = (patches: unknown) => {
      const r = applyReportPatches(base, patches)
      if (!('errors' in r)) throw new Error('预期报错')
      return r.errors.join('\n')
    }
    expect(bad([{ op: 'set', id: 'c1', fields: { id: 'c2' } }])).toContain('组件 id 不能改')
    expect(bad([{ op: 'set', fields: { type: 'text' } }])).toContain('要写组件 id')
    expect(bad([{ op: 'set', id: 'c1', fields: 'pie' }])).toContain('要写对象')
    expect(bad([{ op: 'add', page: 'p1', component: { type: 'text' } }])).toContain('非空 id')
    expect(bad([{ op: 'add', page: 'p9', component: comp('c9') }])).toContain('找不到页')
    expect(bad([])).toContain('至少要给一个补丁')
    expect(bad('nope')).toContain('至少要给一个补丁')
  })

  it('改名走 meta.name；与现状一致时不算生效', () => {
    const base = doc()
    const r = ok(applyReportPatches(base, [{ op: 'set', id: 'c1', fields: {} }], { name: '销售月报（修订）' }))
    expect(r.doc.report.name).toBe('销售月报（修订）')
    // 空 fields 的 set 不算一笔（写了等于没写），只有改名生效
    expect(r.applied).toEqual(['name → 销售月报（修订）'])
    expect(base.report.name).toBe('销售月报')

    // 补丁什么都没改也不改名 → 算「没有一处生效」，让模型知道这一轮白跑了
    const noop = applyReportPatches(base, [{ op: 'set', id: 'c1', fields: {} }])
    if (!('errors' in noop)) throw new Error('预期报错')
    expect(noop.errors[0]).toContain('没有任何一处生效')
  })
})

/** 跨卡片规则：**同期对照要一条日期区间筛选器当时间轴**。
 *
 *  这条规则只拦「**这次编辑**把报表弄成非法态」那一种（补丁层管中间态，`report_schema.validate`
 *  管终局）。所以这一组里最重要的其实不是「被拒」，而是**不误伤**：本来就不合法的基准、
 *  以及没碰对照的补丁，一律照旧放行——补丁层是模型在修订轮里唯一够得着的工具（`create_report`
 *  被确定性地挡掉了），这里多拦一次，模型就彻底没有出口了。 */
describe('applyReportPatches · 同期对照 ↔ 日期区间筛选器', () => {
  /** 基准：一张普通指标卡 + 一张**对照卡**（要改的就是它）。 */
  function docWithCompare(): ReportDoc {
    const d = doc()
    d.pages[1].components.push(comp('c4', { type: 'compare' }))
    return d
  }
  /** 那么改对照卡的一笔补丁。 */
  const toPeriod: ReportPatch = {
    op: 'set',
    id: 'c4',
    fields: { compare: { baseline: { kind: 'period', mode: 'prev' } } },
  }
  const range = { id: 'f_1', label: '订单日期', field: '订单日期', control: 'dateRange' as const }

  it('没有任何 dateRange 筛选器时改成同期对照 → 被拒，并点名那张卡', () => {
    const base = docWithCompare()
    const r = applyReportPatches(base, [toPeriod])
    if (!('errors' in r)) throw new Error('预期报错')
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0]).toContain('c4（compare）')
    expect(r.errors[0]).toContain('dateRange')
    // 出路要一起给：补丁够不着 filters，别让模型反复重试同一份补丁
    expect(r.errors[0]).toContain('const 或 measure')
    expect(r.errors[0]).toContain('设计器')
    // 一处非法就一点都不改
    expect(base.pages[1].components[1].compare).toBeUndefined()
  })

  it('报表里恰好一条 dateRange 筛选器时，同一笔补丁照常生效', () => {
    const base: ReportDoc = { ...docWithCompare(), filters: [range] }
    const r = ok(applyReportPatches(base, [toPeriod]))
    expect(r.applied).toEqual(['set c4'])
    expect(r.doc.pages[1].components[1].compare).toEqual({ baseline: { kind: 'period', mode: 'prev' } })
  })

  it('**两条**也拒（「恰好一条」的另一半：两条时引擎不知道信哪条）', () => {
    const base: ReportDoc = { ...docWithCompare(), filters: [range, { ...range, id: 'f_2' }] }
    const r = applyReportPatches(base, [toPeriod])
    if (!('errors' in r)) throw new Error('预期报错')
    expect(r.errors[0]).toContain('2 条')
    expect(r.errors[0]).toContain('f_1/f_2')
  })

  it('改成 const / measure 对照、或只动 layout → 不触发', () => {
    const base = docWithCompare()
    const asConst: ReportPatch = { op: 'set', id: 'c4', fields: { compare: { baseline: { kind: 'const', value: 100 } } } }
    expect(ok(applyReportPatches(base, [asConst])).applied).toEqual(['set c4'])
    const layoutOnly: ReportPatch = { op: 'set', id: 'c4', fields: { layout: { x: 0, y: 2, w: 6, h: 4 } } }
    expect(ok(applyReportPatches(base, [layoutOnly])).applied).toEqual(['set c4'])
  })

  it('基准本来就不合法时不再拦（终局判据归 report_schema.validate）', () => {
    // 手工改坏的文档：已经是 period 对照而没有 dateRange。这时连改**别的**卡的补丁也不该被牵连
    // ——补丁层是修订轮里唯一的工具，拦在这里模型就一个出口都没有了。
    const base = docWithCompare()
    base.pages[1].components[1].compare = { baseline: { kind: 'period', mode: 'prev' } }
    const r = ok(applyReportPatches(base, [{ op: 'set', id: 'c1', fields: { layout: { x: 3, y: 0, w: 3, h: 2 } } }]))
    expect(r.applied).toEqual(['set c1'])
  })
})

/** D3.8：一份**已经有 `children`** 的基准——那几个组件的 `layout` 从此是**相对父内容区**的坐标。 */
function docWithPanel(): ReportDoc {
  const d = doc()
  d.pages[0].components.push({
    id: 'P',
    type: 'panel',
    layout: { x: 0, y: 4, w: 8, h: 6 },
    children: ['c1', 'c2'],
  })
  return d
}

describe('applyReportPatches · `children` 写不动（D3.8）', () => {
  it('set 里写 `children` → 忽略，面板的 `children` 逐字不变，别的字段照常生效', () => {
    const base = docWithPanel()
    const before = base.pages[0].components[2]
    const r = ok(
      applyReportPatches(base, [{ op: 'set', id: 'P', fields: { children: ['c2'], title: '改个名' } }]),
    )

    // `children` 没动：这是这条护栏的全部意义——写错坐标的文档没有别的关卡拦得住
    expect(r.doc.pages[0].components[2].children).toEqual(['c1', 'c2'])
    // 同一笔里别的字段照常落地，说明是「忽略这一项」而不是「整笔作废」
    expect((r.doc.pages[0].components[2] as unknown as Record<string, unknown>).title).toBe('改个名')
    expect(r.applied[0]).toBe('set P')
    expect(r.applied[1]).toContain('children 忽略（P）')
    expect(before.children).toEqual(['c1', 'c2'])
  })

  it('只写 `children` 的一笔**不报错**（忽略不拒），文档一字不动', () => {
    const base = docWithPanel()
    const r = ok(applyReportPatches(base, [{ op: 'set', id: 'P', fields: { children: ['c1'] } }]))
    expect(r.doc.pages[0].components[2]).toBe(base.pages[0].components[2])
    expect(r.applied).toEqual(['children 忽略（P）：子卡只由设计器按拖放定'])
  })

  it('add 一个带 `children` 的组件 → 落下去的组件里没有这个键', () => {
    const base = docWithPanel()
    const r = ok(
      applyReportPatches(base, [
        {
          op: 'add',
          page: 'p1',
          component: { id: 'P2', type: 'panel', layout: { x: 0, y: 10, w: 6, h: 4 }, children: ['c3'] },
        },
      ]),
    )
    const added = r.doc.pages[0].components[3] as unknown as Record<string, unknown>
    expect('children' in added).toBe(false)
    expect(added.type).toBe('panel')
    expect(r.applied[0]).toBe('add P2 → p1')
    expect(r.applied[1]).toContain('children 忽略（P2）')
  })
})
