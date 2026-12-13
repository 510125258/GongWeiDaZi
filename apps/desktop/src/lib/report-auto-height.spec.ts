/** 表格「适应内容」的渲染前撑高（用户口径 2026-10-17）。
 *
 *  三件事：`content` 的卡片按行数变高、下面的卡片被顶下去；`fixed`（不写）逐字节不动；
 *  没有取数结果时不动（设计画布/首次打开）。`chart_table` 的表那半同样按行数撑。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fitTableHeights } from './report-auto-height'
import { reportBodyHtml } from './report-export'
import { clampLayouts, fitPanelHeights, separatePanels } from './report-design'
import type { ReportComponent, ReportDoc } from './office-client'

const valuesOf = (rows: number) => ({
  ok: true,
  columns: [
    { name: '地区', role: 'dimension' as const },
    { name: '金额', role: 'measure' as const },
  ],
  rows: Array.from({ length: rows }, (_, i) => [`区${i}`, String(i + 1)]),
})

const table = (id: string, y: number, height?: 'fixed' | 'content'): ReportComponent => ({
  id,
  type: 'table',
  layout: { x: 0, y, w: 6, h: 4 },
  data: { query: { dimensions: ['地区'], measures: ['金额'] } },
  ...(height ? { table: { height } } : {}),
})

const doc = (comps: ReportComponent[]): ReportDoc => ({
  version: '1.0',
  report: { name: 't' },
  dataSources: [{ id: 'src' }],
  pages: [{ id: 'p_1', title: '概览', components: comps }],
}) as ReportDoc

describe('fitTableHeights：适应内容', () => {
  it('按行数撑高，并把下面的卡片顶下去；固定的那张一个字节不动', () => {
    const d = doc([table('c_1', 0, 'content'), table('c_2', 4)])
    const values = { c_1: valuesOf(12), c_2: valuesOf(2) }
    const out = fitTableHeights(d, values, { interactive: true })
    const a = out.pages[0].components![0]
    const b = out.pages[0].components![1]
    expect(a.layout.h).toBeGreaterThan(4)
    expect(b.layout.h).toBe(4) // 固定：格数不变
    expect(b.layout.y).toBeGreaterThanOrEqual(a.layout.y + a.layout.h) // 被顶下去、不重叠
  })

  it('没写 height / 没有取数结果：原样返回同一个对象', () => {
    const fixed = doc([table('c_1', 0)])
    expect(fitTableHeights(fixed, { c_1: valuesOf(12) }, { interactive: true })).toBe(fixed)
    const content = doc([table('c_1', 0, 'content')])
    expect(fitTableHeights(content, {}, { interactive: true })).toBe(content)
  })

  it('取数失败 / 还没拿到列：不按零行缩（卡片上显示的是错误，不是「本来就小」）', () => {
    const d = doc([table('c_1', 0, 'content')])
    expect(fitTableHeights(d, { c_1: { ok: false } as never }, { interactive: true })).toBe(d)
    expect(fitTableHeights(d, { c_1: { ok: true, columns: [], rows: [] } }, { interactive: true })).toBe(d)
  })

  it('分页面（interactive）只按每页条数算，不按全部行算', () => {
    const d = doc([{ ...table('c_1', 0, 'content'), table: { height: 'content', pageSize: 5 } }])
    const paged = fitTableHeights(d, { c_1: valuesOf(60) }, { interactive: true })
    const all = fitTableHeights(d, { c_1: valuesOf(60) }, { interactive: false })
    expect(paged.pages[0].components![0].layout.h).toBeLessThan(all.pages[0].components![0].layout.h)
  })

  it('幂等：同一份结果再跑一遍是同一个对象', () => {
    const d = doc([table('c_1', 0, 'content')])
    const once = fitTableHeights(d, { c_1: valuesOf(12) }, { interactive: true })
    expect(fitTableHeights(once, { c_1: valuesOf(12) }, { interactive: true })).toBe(once)
  })

  it('编辑态漏斗收敛：60 行不被夹回 20，再 fit 一遍是同一个对象（不来回打架）', () => {
    const d = doc([table('c_1', 0, 'content')])
    const v = { c_1: valuesOf(60) }
    const fitted = fitTableHeights(d, v, { interactive: true })
    expect(fitted.pages[0].components![0].layout.h).toBeGreaterThan(20)
    // 设计器 `update` 那条漏斗：clamp → fitPanelHeights → separatePanels
    const funnel = clampLayouts(fitPanelHeights(separatePanels(fitted)))
    expect(funnel.pages[0].components![0].layout.h).toBe(fitted.pages[0].components![0].layout.h)
    expect(fitTableHeights(funnel, v, { interactive: true })).toBe(funnel)
  })

  it('正文生成器也吃到：格子上的 `grid-row … span h` 跟着变大', () => {
    const d = doc([table('c_1', 0, 'content')])
    const html = reportBodyHtml(d, { c_1: valuesOf(12) }, { interactive: true })
    const m = /grid-row:1\/span (\d+)/.exec(html)
    expect(m).not.toBeNull()
    expect(Number(m![1])).toBeGreaterThan(4)
    // 变高之后表格整段在卡里，不靠滚动看最后几行（`.scroll` 仍然存在，但卡片至少够高）
    expect(html).toContain('class="scroll"')
  })

  it('chart_table 的下半张表也按行数撑（行数被 chartTable.rows 截住）', () => {
    const chartTable: ReportComponent = {
      id: 'c_1',
      type: 'chart_table',
      layout: { x: 0, y: 0, w: 6, h: 5 },
      chart: { type: 'bar' },
      chartTable: { split: 55, rows: 5 },
      table: { height: 'content' },
      data: { query: { dimensions: ['地区'], measures: ['金额'] } },
    }
    const out = fitTableHeights(doc([chartTable]), { c_1: valuesOf(12) }, { interactive: true })
    expect(out.pages[0].components![0].layout.h).toBeGreaterThan(5)
  })
})

describe('每栏的入口都在（用户口径 2026-10-17：给表格或带表格的加配置）', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n')

  it('明细表与「图表+明细表」各有一颗「固定高度 / 适应内容」', () => {
    // 两处 Segmented 各用一个键：少一处就是「有一种表格配不了」
    expect(panel.match(/ai\.report\.design\.panel\.tableHeightContent/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    expect(panel).toContain("t('ai.report.design.panel.tableHeight'")
    expect(panel).toContain("tidyTable({ ...comp.table, height: v === 'content' ? 'content' : undefined })")
  })

  it('编辑态同样跑这一份（用户口径：「编辑态同理」）', () => {
    const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
      .replace(/\r\n/g, '\n')
    expect(designer).toContain('fitTableHeights(draft, fitValues')
    expect(designer).toContain("c.table?.height === 'content'")
    expect(designer).toContain('if (fitted !== draft) update(fitted)')
  })
})
