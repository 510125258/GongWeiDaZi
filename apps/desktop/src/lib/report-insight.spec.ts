/** 解读（第五阶段）纯函数单测。
 *
 *  钉住三件事：
 *  ① 摘要只包含「已算出的数」，且**有界**（报表多大都不会把一轮 LLM 的输入撑爆）；
 *  ② 版式算出来的 layout 一定过得了 sidecar 的 report_schema（h ≤ 20；**纵向没有上限**，
 *     2026-09-26），且内容一行都不许丢——切块是按整行切、每块 ≤ 20 行；
 *  ③ 追加页幂等——重跑不翻倍，且不碰作者自己的页。
 */
import { describe, expect, it } from 'vitest'
import {
  appendInsightPage,
  buildInsightDigest,
  INSIGHT_PAGE_ID,
  insightLayout,
} from './report-insight'
import type { DatasetQueryResult, ReportDoc } from './office-client'

const KPI: DatasetQueryResult = {
  ok: true,
  columns: [{ name: '销售金额合计', role: 'measure' }],
  rows: [[212849.35]],
  rowCount: 1,
}

const BY_REGION: DatasetQueryResult = {
  ok: true,
  columns: [
    { name: '地区', role: 'dimension' },
    { name: '销售金额合计', role: 'measure' },
  ],
  rows: [['华东', 120000], ['华南', 92849.35]],
  rowCount: 2,
}

function report(pages: ReportDoc['pages']): ReportDoc {
  return {
    version: '1.0',
    report: { name: '销售月报' },
    dataSources: [{ id: '数据', datasetId: 'ds-1' }],
    pages,
  }
}

const BASE = report([
  {
    id: 'p1',
    title: '经营概览',
    components: [
      { id: 'k1', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } },
      { id: 't1', type: 'table', layout: { x: 0, y: 2, w: 12, h: 4 }, data: { query: {} } },
      { id: 'x1', type: 'text', layout: { x: 0, y: 6, w: 12, h: 2 }, text: '华东领先' },
    ],
  },
])

describe('buildInsightDigest', () => {
  it('带上已算出的值、列名与行数', () => {
    const s = buildInsightDigest(BASE, { k1: KPI, t1: BY_REGION })
    expect(s).toContain('销售月报')
    expect(s).toContain('经营概览')
    expect(s).toContain('212849.35')
    expect(s).toContain('华东')
    expect(s).toContain('（共 2 行）')
  })

  it('明细行数有界：100 行只带前 5 行', () => {
    const big: DatasetQueryResult = {
      ok: true,
      columns: [{ name: '地区', role: 'dimension' }],
      rows: Array.from({ length: 100 }, (_, i) => [`地区${i}`]),
      rowCount: 100,
    }
    const s = buildInsightDigest(BASE, { t1: big })
    expect(s).toContain('地区4')
    expect(s).not.toContain('地区5')
    expect(s).toContain('更多行略')
    expect(s).toContain('（共 100 行）')
  })

  it('总长度有界（报表再大也不把一轮 LLM 的输入撑爆）', () => {
    const wide: DatasetQueryResult = {
      ok: true,
      columns: [{ name: '地区', role: 'dimension' }],
      rows: Array.from({ length: 5 }, (_, i) => ['x'.repeat(200) + i]),
      rowCount: 5,
    }
    const comps = Array.from({ length: 60 }, (_, i) => ({
      id: `t${i}`,
      type: 'table' as const,
      layout: { x: 0, y: 0, w: 12, h: 4 },
      data: { query: {} },
    }))
    const values = Object.fromEntries(comps.map((c) => [c.id, wide]))
    const s = buildInsightDigest(report([{ id: 'p1', title: '大表', components: comps }]), values)
    expect(s.length).toBeLessThan(4200)
    expect(s).toContain('摘要已截断')
  })

  it('取数失败的组件降级成一行说明，不抛错', () => {
    const s = buildInsightDigest(BASE, { k1: { ok: false, message: 'QUERY_INVALID' } })
    expect(s).toContain('无数据')
    expect(s).toContain('QUERY_INVALID')
  })

  it('text 组件的文字进摘要，但它没有取数结果', () => {
    const s = buildInsightDigest(BASE, { k1: KPI })
    expect(s).toContain('华东领先')
  })

  it('跳过解读页自己（重跑时不会把自己的上版解读当输入）', () => {
    const withInsight = report([
      ...BASE.pages,
      { id: INSIGHT_PAGE_ID, title: 'AI 解读', components: [{ id: 'insight_1', type: 'text', layout: { x: 0, y: 0, w: 12, h: 4 }, text: '上一版解读' }] },
    ])
    expect(buildInsightDigest(withInsight, {})).not.toContain('上一版解读')
  })
})

describe('insightLayout', () => {
  it('短文一块，通栏、从 y=0 起，h 落在 1..20', () => {
    const blocks = insightLayout('华东地区销售最高，占总额的 56%。')!
    expect(blocks).toHaveLength(1)
    expect(blocks[0].layout.x).toBe(0)
    expect(blocks[0].layout.y).toBe(0)
    expect(blocks[0].layout.w).toBe(12)
    expect(blocks[0].layout.h).toBeGreaterThanOrEqual(1)
    expect(blocks[0].layout.h).toBeLessThanOrEqual(20)
  })

  it('字越多 h 越大（估算真的跟长度走，不是写死的）', () => {
    const short = insightLayout('华东最高。')![0].layout.h
    const long = insightLayout(Array.from({ length: 20 }, () => '华东地区销售最高，占总额的 56%。').join('\n'))![0]
      .layout.h
    expect(long).toBeGreaterThan(short)
  })

  it('空文本返回 null（没内容就别加页）', () => {
    expect(insightLayout('')).toBeNull()
    expect(insightLayout('   \n\n  ')).toBeNull()
  })

  it('长文按整行切块：每块 h ≤ 20、y 累加、内容一行不丢', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `第${i}行`.repeat(20))
    const blocks = insightLayout(lines.join('\n'))!
    expect(blocks.length).toBeGreaterThan(1)
    let y = 0
    for (const b of blocks) {
      expect(b.layout.h).toBeGreaterThanOrEqual(1)
      expect(b.layout.h).toBeLessThanOrEqual(20)
      expect(b.layout.y).toBe(y)
      y += b.layout.h
    }
    const got = blocks.flatMap((b) => b.text.split('\n'))
    expect(got).toEqual(lines)
  })

  it('再长也不放弃：400 行的解读照样切块铺下去，铺成一张很高的页（2026-09-26 画布不限制高度）', () => {
    const lines = Array.from({ length: 400 }, (_, i) => `第${i}行`.repeat(20))
    // 从前这条返回 null（「连 60 行都装不下」= 最多三块）——现在页有多高由这些块自己决定
    const blocks = insightLayout(lines.join('\n'))
    expect(blocks).not.toBeNull()
    // 越过了原来那条 60 行上限：最后一块的底边在 60 行以下
    const last = blocks![blocks!.length - 1].layout
    expect(last.y + last.h).toBeGreaterThan(60)
    // **一行都不许丢**（与上面 40 行那条同一条判据，只是长得多）
    expect(blocks!.flatMap((b) => b.text.split('\n'))).toEqual(lines)
  })
})

describe('appendInsightPage', () => {
  const blocks = insightLayout('华东最高。')!

  it('追加到末尾，作者自己的页原样不动', () => {
    const out = appendInsightPage(BASE, blocks, 'AI 解读')!
    expect(out.pages).toHaveLength(2)
    expect(out.pages[0]).toEqual(BASE.pages[0])
    expect(out.pages[1].id).toBe(INSIGHT_PAGE_ID)
    expect(out.pages[1].title).toBe('AI 解读')
    expect(out.pages[1].components[0].type).toBe('text')
    expect(out.pages[1].components[0].text).toBe('华东最高。')
  })

  it('已有解读页则是替换，重跑不翻倍', () => {
    const once = appendInsightPage(BASE, blocks, 'AI 解读')!
    const twice = appendInsightPage(once, blocks, 'AI 解读')!
    expect(twice.pages).toHaveLength(2)
    expect(twice.pages.filter((p) => p.id === INSIGHT_PAGE_ID)).toHaveLength(1)
  })

  it('没有内容可写时不加页', () => {
    expect(appendInsightPage(BASE, [], 'AI 解读')).toBeNull()
  })

  it('页数不再封顶（2026-10-09）：22 页的报表照样加解读页', () => {
    // 从前这一条断言 `null`——「页数会顶到 sidecar 上限（12）时放弃解读，不冒险让整份校验失败」。
    // 那条上限三层一起撤了（用户：「正文页和视图都不要限制页数」），替 sidecar 挡的那道门
    // 也就不该再有：翻成阳性对照。
    const many = report(
      Array.from({ length: 22 }, (_, i) => ({
        id: `p${i}`,
        title: `第${i}页`,
        components: [{ id: `x${i}`, type: 'text' as const, layout: { x: 0, y: 0, w: 12, h: 2 }, text: 't' }],
      })),
    )
    expect(appendInsightPage(many, blocks, 'AI 解读')!.pages).toHaveLength(23)
  })

  it('组件很多也不再放弃（2026-09-26 那条「总数组件」上限删了）：41 个组件的报表照样加解读页', () => {
    const comps = Array.from({ length: 41 }, (_, i) => ({
      id: `x${i}`,
      type: 'text' as const,
      layout: { x: 0, y: 0, w: 12, h: 2 },
      text: 't',
    }))
    // 从前这一条返回 null（40 是整份文档的组件总数上限）
    expect(appendInsightPage(report([{ id: 'p1', title: '满', components: comps }]), blocks, 'AI 解读')).not.toBeNull()
  })
})
