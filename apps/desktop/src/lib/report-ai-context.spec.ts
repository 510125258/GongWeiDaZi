/** 「报表定义摘要」——底部 AI 小卡片每轮贴在用户那句话前面的那段上下文。
 *
 *  存在的理由（2026-10-17 用户截图）：小卡片发出去的输入文件只有 `.irt` **快照**，里面没有
 *  列名；定义（`.json`）与物化数据（`.dataset`）在树里不单独成行、拿不到 id 传过去 ⇒
 *  模型只能回过头要数据源。这一段把「数据源与列、每张卡取哪几列」摊成文本补上。
 *
 *  两条边界一起钉住：
 *  ① 摘要里必须**有列名**与**卡片的维度/指标**（那正是模型缺的东西）；
 *  ② 摘要**不进聊天气泡** —— 只拼进发给模型的 `text`（面板那一侧是 `sentText`，气泡用 `text`）。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { reportAiContext } from './report-ai-context'
import type { ReportDoc } from './office-client'

const doc: ReportDoc = {
  version: '1.0',
  report: { name: '销售月报', theme: 'wine' },
  dataSources: [{ id: '销售', datasetId: 'd1' }],
  pages: [
    {
      id: 'p_1',
      title: '概览',
      components: [
        {
          id: 'c_1',
          type: 'table',
          layout: { x: 0, y: 0, w: 12, h: 4 },
          data: {
            source: '销售',
            query: { dimensions: ['月份'], measures: ['销售额', { agg: 'sum', column: '订单数', alias: '订单总数' }] },
          },
          numberFormats: [{ col: '销售额', template: '#,##0 元' }],
          head: { title: '本月明细' },
        },
      ],
    },
    { id: 'p_2', title: '明细', components: [] },
  ],
} as unknown as ReportDoc

describe('reportAiContext：给模型的那段定义摘要', () => {
  const text = reportAiContext(doc)

  it('① 数据源与**列名**都在（模型缺的就是这个）', () => {
    expect(text).toContain('销售')
    expect(text).toContain('月份')
    expect(text).toContain('销售额')
    expect(text).toContain('订单总数') // 指标别名也算一列
  })

  it('① 每张卡说明「哪一页、什么型、取了哪几列、数字格式」', () => {
    expect(text).toContain('[概览] c_1（table')
    expect(text).toContain('维度 月份')
    expect(text).toContain('指标 销售额、订单总数')
    expect(text).toContain('销售额 ⇒ #,##0 元')
    expect(text).toContain('本月明细')
  })

  it('**说清是改这份报表本身**（不是另出一份新文件）', () => {
    expect(text).toContain('不要另出一份新文件')
  })

  it('空文档不炸（先建空壳、进设计器再选源那条路）', () => {
    const empty = reportAiContext({ version: '1.0', report: {}, dataSources: [], pages: [] } as unknown as ReportDoc)
    expect(empty).toContain('【当前打开的这份报表')
  })

  it('🔴 有字段清单时「数据源与列」用**真实表头**，并明令不许自己造名字（2026-10-17）', () => {
    const withFields = reportAiContext(doc, undefined, {
      销售: { dimensions: [{ name: '月份' }], measures: [{ name: '销售金额', column: '销售金额' }], columns: ['月份', '销售金额', '订单数'] },
    })
    // 真实表头（`销售金额`）在，旧定义里的名字（`销售额`）不再被当成列清单
    expect(withFields).toContain('销售：月份、销售金额、订单数')
    expect(withFields).toContain('必须逐字照抄')
    expect(withFields).toContain('不要自己起名')
    // 对象形态的维度念成「列（粒度）」，列名仍是表头
    const dated = reportAiContext(
      {
        ...doc,
        pages: [{ id: 'p_1', title: '概览', components: [{
          id: 'c_1', type: 'chart', layout: { x: 0, y: 0, w: 6, h: 4 },
          data: { query: { dimensions: [{ column: '下单日期', transform: 'month' }], measures: ['金额'] } },
        }] }],
      } as unknown as ReportDoc,
    )
    expect(dated).toContain('维度 下单日期（month）')
  })
})

describe('摘要不进气泡：只拼进发给模型的 text', () => {
  const PANEL = readFileSync(new URL('../components/AIEditorPanel.tsx', import.meta.url), 'utf8')

  it('气泡用用户那句、API 用拼好的那句', () => {
    // 拼上下文
    expect(PANEL).toContain('const ctx = contextOf ? await contextOf() : ')
    // 发送时用 sentText
    expect(PANEL).toContain('text: sentText,')
    // 气泡里 append 的仍是 text（上下文不露给用户）
    expect(PANEL).toContain('content: text,')
  })
})
