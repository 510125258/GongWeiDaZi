/** 导出长图的版面计算单测。
 *
 *  这里钉的是**版面必须与 HTML 快照对齐**：同一份 report.json，快照在浏览器里量出来的
 *  文档高度、与长图画布的分配高度，应当是同一个数。差一点就会出现「长图底部多一截空白」
 *  或「最后一页被裁掉」，而这两种错都不会报错。
 */
import { describe, expect, it } from 'vitest'
import {
  FOOT_MT,
  FOOTER_H,
  FOOTER_LINE_H,
  FOOTER_PAD,
  GAP_PX,
  IMAGE_CONTENT_W,
  IMAGE_PAD,
  PAGE_GAP,
  PAGE_NAME_H,
  PAGE_NAME_MB,
  ROW_PX,
  SUBTOTAL_LABEL_CELL,
  TABLE_HEAD_H,
  TABLE_ROW_H,
  TOTALS_LABEL_CELL,
  cellWidth,
  cellHeight,
  chartOption,
  tipStyleOf,
  withTipTheme,
  legendAlignOf,
  columnWidthAt,
  footerBlockH,
  gridRows,
  groupCut,
  pageImageHeight,
  panelInnerWidth,
  reportImageHeight,
  tableMetrics,
  wmTile,
} from './report-chart'
import { pivotValues, tableRenderRows } from './report-cell'
import { REPORT_THEMES } from './report-theme'
import type { CellValues } from './report-chart'
import type {
  DatasetQueryResult,
  ReportChartType,
  ReportComponent,
  ReportDoc,
  ReportSelectStyle,
} from './office-client'

/** 与线上跑通的「人员分析报表」同构：KPI(3) + 图(8) + 表(8) 三张卡片顺排，第二页是一段 AI 解读 */
const REPORT: ReportDoc = {
  version: '1.0',
  report: { name: '人员分析报表' },
  dataSources: [{ id: '数据', datasetId: 'd1' }],
  pages: [
    {
      id: 'p1',
      title: '人员分析',
      components: [
        { id: 'k1', type: 'kpi', layout: { x: 0, y: 0, w: 12, h: 3 } },
        { id: 'c1', type: 'chart', chart: { type: 'bar' }, layout: { x: 0, y: 3, w: 12, h: 8 } },
        { id: 't1', type: 'table', layout: { x: 0, y: 11, w: 12, h: 8 } },
      ],
    },
    {
      id: 'ai_insight',
      title: 'AI 解读',
      components: [{ id: 'insight_1', type: 'text', layout: { x: 0, y: 0, w: 12, h: 5 }, text: '总体来看……' }],
    },
  ],
}

describe('cellWidth', () => {
  it('12 列正好铺满内容区（与 .page 的 1180px 对齐）', () => {
    expect(cellWidth(12)).toBeCloseTo(IMAGE_CONTENT_W, 6)
  })

  it('跨列宽度 = 各列宽 + 中间的 gap', () => {
    expect(cellWidth(6)).toBeCloseTo(cellWidth(1) * 6 + 5 * GAP_PX, 6)
  })
})

describe('栅格链（D3.2）：列宽随父容器内宽，行高**不**跟着递归', () => {
  it('列宽式子只此一份：`cellWidth` 里那个 col 就是 `columnWidthAt`', () => {
    for (const cw of [IMAGE_CONTENT_W, 1180 / 2, 260, 12]) {
      expect(cellWidth(1, cw)).toBeCloseTo(columnWidthAt(cw), 9)
      expect(cellWidth(12, cw)).toBeCloseTo(cw, 9) // 12 列 + 11 个 gap 展开正好是内容宽
    }
  })

  it('内容区宽 = 外框宽 − 2 × pad（往内收，所以是减两倍）', () => {
    expect(panelInnerWidth(600, 0)).toBe(600)
    expect(panelInnerWidth(600, 6)).toBe(588)
    // 内边距是**往内收**的（与退役的组框相反）：pad 大了内容区只会更小，不会更大
    expect(panelInnerWidth(600, 24)).toBeLessThan(panelInnerWidth(600, 6))
  })

  it('三层嵌套：同一张 w=3 的卡，像素宽逐层变小；而 cellHeight(3) 三层恒等', () => {
    // 一层一层往下算：页 → w=6 的窗口 → 它里面 w=6 的窗口 → 里面 w=3 的卡。
    // **每一层都只用上面那两个函数**，没有第二种换算——这条链就是 D3 的「容器有自己的栅格」。
    const PAD = 6
    const inner1 = panelInnerWidth(cellWidth(6, IMAGE_CONTENT_W), PAD)
    const inner2 = panelInnerWidth(cellWidth(6, inner1), PAD)
    const c1 = cellWidth(3, IMAGE_CONTENT_W)
    const c2 = cellWidth(3, inner1)
    const c3 = cellWidth(3, inner2)
    expect(inner1).toBeLessThan(IMAGE_CONTENT_W)
    expect(inner2).toBeLessThan(inner1)
    expect(c2).toBeLessThan(c1)
    expect(c3).toBeLessThan(c2)
    // 逐层小下去的是**宽度**：这正是「12 这个域不变、变的是它的单位」的可观测后果。
    expect(c1 - c2).toBeGreaterThan(10)   // 一层就窄得看得出来，不是浮点噪声
    expect(c2 - c3).toBeGreaterThan(10)

    // **纵轴不递归**（§3.3）：`cellHeight` 刻意不接 `contentWidth`——它签名上就没有那个参数，
    // 所以「三层里高度不同」这件事**写不出来**（真有人加了参数，`tsc` 先红，不靠这条断言）。
    // 这里钉的是那个数本身：行高永远是绝对的 `ROW_PX`，与所在层的列宽无关。
    expect(cellHeight(3)).toBe(3 * ROW_PX + 2 * GAP_PX)
  })
})

describe('gridRows', () => {
  it('取最靠下的那张卡片的下沿（不是组件个数）', () => {
    expect(gridRows(REPORT.pages[0])).toBe(19) // 11 + 8
    expect(gridRows(REPORT.pages[1])).toBe(5)
  })

  it('空页不占行', () => {
    expect(gridRows({ id: 'p', title: '空', components: [] })).toBe(0)
  })
})

describe('reportImageHeight', () => {
  const opts = { footer: '数据快照' }

  it('与分享页量出来的文档高度一致', () => {
    // 1581 = 这份 REPORT 在真机 WebView2 里打开**瀑布态快照**量到的 body.scrollHeight（1642）
    // 减去工具条那一截（`.bar` 高 73.5、上外边距 −12，净占 61.5）——长图里没有工具条，
    // 剩下的每一块（页名 / 网格 / 页间距 / 页脚 / 留白）都该逐像素对上。
    // 对不上就是版面已经和快照 CSS 漂了。数字是量出来的，不是推的：改动这里必须重新量。
    // （实测 1580.5，差这 0.5 是页脚那行 12×1.57=18.84 被高度表 Math.round 成了 19。）
    expect(reportImageHeight(REPORT, opts)).toBe(1581)
  })

  it('高度随内容单调增长', () => {
    const bare = reportImageHeight({ pages: [] }, opts)
    // 一页都没有时也照样算上「页脚前面那一格」（`FOOT_MT`）——页脚块的起点与前面有没有页无关
    expect(bare).toBe(IMAGE_PAD * 2 + FOOT_MT + FOOTER_H)
    expect(reportImageHeight(REPORT, opts)).toBeGreaterThan(bare)
  })

  it('没有页脚就相应少一截：页脚那 43px，加上「末页到页脚」那一格', () => {
    // 不带页脚时长图就到底了，末页后面再没有东西，那一格也就不存在（见 reportImageHeight）。
    // 带页脚时它必须还在——快照里页脚与末页之间正是隔着这 12px。
    const full = reportImageHeight(REPORT, opts)
    expect(full - reportImageHeight(REPORT, {})).toBe(FOOT_MT + FOOTER_H)
  })

  it('页脚那一块 = 上下各 12px 的 padding + 一行 12px 的字（少算就比快照矮一截、出处浮上去）', () => {
    expect(FOOTER_PAD).toBe(IMAGE_PAD)
    expect(FOOTER_H).toBe(24 + Math.round(12 * 1.57))
  })

  it('每多一页就多「页名 + 网格 + 页间距」', () => {
    const one = { ...REPORT, pages: [REPORT.pages[0]] }
    const two = REPORT
    const rows2 = gridRows(REPORT.pages[1])
    expect(reportImageHeight(two, opts) - reportImageHeight(one, opts)).toBe(
      PAGE_NAME_H + PAGE_NAME_MB + PAGE_GAP + (rows2 * ROW_PX + (rows2 - 1) * GAP_PX),
    )
  })

  /** 页名在**页顶**（快照瀑布态那句 `.ptitle`），每一页都出——包括只有一页的报表：
   *  长图没有页签栏，不在每页顶上报一遍就再没有「这页叫什么」的出处了。
   *  这是**没有页脚**的一页：末尾不再多留那道页间距（快照里正文盒子到文档底也是 12，不是 45）。 */
  it('单页报表同样为页名留出一截', () => {
    const one = { pages: [REPORT.pages[0]] }
    expect(reportImageHeight(one, {})).toBe(
      IMAGE_PAD + PAGE_NAME_H + PAGE_NAME_MB + gridRows(one.pages[0]) * ROW_PX + (gridRows(one.pages[0]) - 1) * GAP_PX + IMAGE_PAD,
    )
  })

  /** 导出面板把「页名」拨到隐藏 = 那一截**不占位置**（不是留白）——与另外三个面同一个口径。
   *  顺带页间距也从 24 退回 12：快照那边页名整段不写时 `.flow.named` 那条不命中，
   *  只剩 `.flow .page + .page` 的 12。两处都是「不出就不占位置」。 */
  it('关掉页名就少掉每页那一截，页间距退回栅格 gap', () => {
    const off = reportImageHeight(REPORT, { ...opts, showPageNames: false })
    expect(reportImageHeight(REPORT, opts) - off).toBe(
      (PAGE_NAME_H + PAGE_NAME_MB) * REPORT.pages.length + (PAGE_GAP - GAP_PX) * (REPORT.pages.length - 1),
    )
  })

  /** 页名关掉时页与页之间就是**栅格 gap** —— 整份看起来是连续的一页。
   *  这正是「页名那段整段不占位」的落点：中间那一格与 `.grid` 的 gap、与页边留白同数，
   *  与 HTML 那条 `.flow .page + .page { margin-top: 12px }` 是一件事。 */
  it('页名关掉时页间距 == 栅格 gap', () => {
    const rows0 = gridRows(REPORT.pages[0])
    const rows1 = gridRows(REPORT.pages[1])
    expect(reportImageHeight(REPORT, { showPageNames: false })).toBe(
      IMAGE_PAD +
        (rows0 * ROW_PX + (rows0 - 1) * GAP_PX) +
        GAP_PX +
        (rows1 * ROW_PX + (rows1 - 1) * GAP_PX) +
        IMAGE_PAD,
    )
  })
})

describe('水印（§7 E1c）：两行页脚共用一圈 padding，不是两个页脚块', () => {
  it('0 行整块不出（`FOOT_MT` 那格也不留），1 行就是今天那个块，第 2 行只多一个行高', () => {
    expect(footerBlockH(0)).toBe(0)
    expect(footerBlockH(1)).toBe(FOOT_MT + FOOTER_H)
    expect(footerBlockH(2) - footerBlockH(1)).toBe(FOOTER_LINE_H)
    // 两行**显著小于**两个一行块：上下那两圈留白是块的、不是行的。
    // 这一条是这段的主判据——照抄两遍 `FOOT_MT + FOOTER_H` 的话，长图末尾会凭空多出 24px 空白，
    // 而快照那边（真 DOM）不会，于是「四面对齐」这条就破了，且不报错。
    expect(footerBlockH(2)).toBeLessThan(footerBlockH(1) * 2)
  })

  it('长图：在页脚之上加水印，正好多一行', () => {
    const foot = { footer: '数据快照' }
    expect(reportImageHeight(REPORT, { ...foot, watermark: true }) - reportImageHeight(REPORT, foot)).toBe(FOOTER_LINE_H)
    // 上面那条不是「两个都没算」：基准自己确实带页脚那一块
    expect(reportImageHeight(REPORT, foot) - reportImageHeight(REPORT, {})).toBe(footerBlockH(1))
  })

  it('长图：只给水印、不给页脚时那一块照样整个出现', () => {
    expect(reportImageHeight(REPORT, { watermark: true }) - reportImageHeight(REPORT, {})).toBe(footerBlockH(1))
  })

  /** 平铺层上重复的是「姓名 · 编号」。**编号必须在里面**：截图可以从中间裁，
   *  而页脚在长图 / PDF 上只在末尾出现一次——只印姓名的话，裁下来那张就谁都对不上了。 */
  it('瓦片文案 = 名字 · 编号', () => {
    expect(wmTile({ text: '华东大区', id: 'SP-20260925-AB12CD34', line: '整句' })).toBe('华东大区 · SP-20260925-AB12CD34')
  })
})

describe('pageImageHeight（分页导出的单张图）', () => {
  it('单页那张图 = 页名 + 网格 + 上下两圈留白（页间距不归它，见下一条）', () => {
    expect(pageImageHeight(REPORT.pages[0])).toBe(
      IMAGE_PAD + PAGE_NAME_H + PAGE_NAME_MB + gridRows(REPORT.pages[0]) * ROW_PX + (gridRows(REPORT.pages[0]) - 1) * GAP_PX + IMAGE_PAD,
    )
  })

  it('关掉页名就少掉那一截', () => {
    expect(pageImageHeight(REPORT.pages[0]) - pageImageHeight(REPORT.pages[0], { showTitle: false })).toBe(PAGE_NAME_H + PAGE_NAME_MB)
  })

  /** 两个式子**不许各自漂**：分页那套的每张图都自带上下两圈留白（2×12），长图整份只有头尾各一圈，
   *  而长图**页与页之间**那格现在是 24（页名显示时）—— 正好等于 `2×IMAGE_PAD`，于是 N 张分页图
   *  加起来**与长图相等**，式子里的差是 0。写死这个等式，往后谁改了一个而忘了另一个，这里就红。
   *  页脚那一块只在最后一张上出（前面按调用方的口径补上 `FOOT_MT + FOOTER_H`，与长图同一处判据），
   *  所以左边要把这两截加回去。 */
  it('N 张加起来（末张带页脚）= 长图 − (PAGE_GAP − 2×IMAGE_PAD)×(N−1)', () => {
    const pages = REPORT.pages
    const n = pages.length
    const sum = pages.reduce((s, p, i) => s + pageImageHeight(p) + (i === n - 1 ? FOOT_MT + FOOTER_H : 0), 0)
    expect(sum).toBe(reportImageHeight(REPORT, { footer: '数据快照' }) - (PAGE_GAP - IMAGE_PAD * 2) * (n - 1))
  })
})

describe('groupCut（汇总模式下按整组裁）', () => {
  const rows = (...kinds: string[]) => kinds.map((kind) => ({ kind }))
  // 三轮：三个数据行 + 一条小计，重复三遍。索引 3 / 7 / 11 是小计行
  const THREE_GROUPS = rows('data', 'data', 'data', 'subtotal', 'data', 'data', 'data', 'subtotal', 'data', 'data', 'data', 'subtotal')

  it('装得下就一行不裁', () => {
    expect(groupCut(THREE_GROUPS, 12)).toBe(12)
    expect(groupCut(THREE_GROUPS, 99)).toBe(12)
  })

  it('切点退回最近那条小计行之后：第一组完整、第二组整个不出现', () => {
    // 装得下 6 条 → 4（第一组的 3 条明细 + 它的那条小计），不是 6
    expect(groupCut(THREE_GROUPS, 6)).toBe(4)
    // 7 条时第二组的小计正好在位置上（索引 7 = 第 8 条）——但 `n` 是「能画几条」，
    // 只看到索引 6，所以仍退回 4
    expect(groupCut(THREE_GROUPS, 7)).toBe(4)
    expect(groupCut(THREE_GROUPS, 8)).toBe(8)
  })

  it('第一组就比 `n` 大时只能照旧切在 `n`：不然整张表一行都画不出来', () => {
    // 这一条是**让步**而不是正确行为（那一组的合计没出现），代价小的一边：
    // 空白会被读成「没地方了」，而一行不出是「这张表没有数」
    expect(groupCut(THREE_GROUPS, 2)).toBe(2)
    expect(groupCut(THREE_GROUPS, 0)).toBe(0)
  })

  it('没有小计行的表（没开小计）原样返回 `n`', () => {
    expect(groupCut(rows(...Array(9).fill('data')), 5)).toBe(5)
  })
})

describe('tableMetrics 与分组小计（长图/PPTX 的版面）', () => {
  // 长图与 PPTX 都吃这一份「画得下几条、每列多宽」，所以这两面**不可能各自漂**——
  // 这里钉的正是这两面共用的那个判据。
  const COLS = [
    { name: '地区', role: 'dimension' as const },
    { name: '品类', role: 'dimension' as const },
    { name: '销售额', role: 'measure' as const },
  ]
  const cell = (region: string, i: number): (string | number)[] => [region, `品类${i}`, i + 1]
  const GROUPED: CellValues = {
    ok: true,
    columns: COLS,
    // 三组各三行：组是连着的（渲染面按「首次出现」分组，散着给的会被归到一起，行数就不好数了）
    rows: [...[0, 1, 2].map((i) => cell('华东', i)), ...[0, 1, 2].map((i) => cell('华南', i)), ...[0, 1, 2].map((i) => cell('华北', i))],
    rowCount: 9,
    subtotals: [
      { key: '华东', values: [6] },
      { key: '华南', values: [6] },
      { key: '华北', values: [6] },
    ],
  }
  const comp = (extra: Partial<ReportComponent> = {}): ReportComponent =>
    ({ id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} }, subtotals: true, ...extra })
  const ROWS = tableRenderRows(GROUPED, comp(), SUBTOTAL_LABEL_CELL, TOTALS_LABEL_CELL)
  /** 假测量器：一格一字 8px。列宽那几条比的是**相对**变化，够用。 */
  const measure = (text: string): number => text.length * 8
  /** 内容框恰好装得下 `n` 条明细（`tableMetrics` 那个 `cap` 就是按它估的）。 */
  const boxOf = (n: number): number => TABLE_HEAD_H + n * TABLE_ROW_H

  it('卡片装得下 5 条时只画第一组那 4 条（第 4 条是小计行），不是画 5 条切在第二组中间', () => {
    const m = tableMetrics(ROWS, COLS, 400, boxOf(5), measure)
    expect(m.rows.length).toBe(4)
    expect(m.kinds).toEqual(['data', 'data', 'data', 'subtotal'])
    // 小计行的原行下标是 -1（它不吃条件格式的色：色阶的定义域是整个数据集，裁切不该改某一格的颜色）
    expect(m.indexes).toEqual([0, 1, 2, -1])
    expect(m.rows[3]).toEqual(['华东 小计', '', '6'])
  })

  it('连第一组都装不下时切在能画的那几条：那一组的小计没出现，是有意的让步', () => {
    const m = tableMetrics(ROWS, COLS, 400, boxOf(3), measure)
    expect(m.rows.length).toBe(3)
    expect(m.kinds.at(-1)).toBe('data')
    // 「有明细、没小计」的假象在这里代价最小：整组不画的话一行都出不来
    expect(m.rows.map((r) => r[0])).toEqual(['华东', '华东', '华东'])
  })

  it('高度只够 2 条时也不为了凑一个整组多画：宁可少一组，也不画到框外被裁掉半行', () => {
    // 2.5 行：**高度这一关**比条数那一关更紧，而它切在第 3 条（第一组的小计）之前。
    // 少了这一让的话，第 4 条（那条小计）会被画到内容框底下——长图里它正好被卡片裁掉一半
    const m = tableMetrics(ROWS, COLS, 400, TABLE_HEAD_H + 2.5 * TABLE_ROW_H, measure)
    expect(m.rows.length).toBe(2)
    expect(m.rows.map((r) => r[0])).toEqual(['华东', '华东'])
    expect(m.kinds).toEqual(['data', 'data'])
  })

  it('高度正好切在某组中间时退到上一组的边界：半组看起来像「这一组就这几行」', () => {
    // 每组一行：`body` = 明细,小计,明细,小计,…（小计落在奇数下标上）
    const oneEach: CellValues = {
      ok: true,
      columns: COLS,
      rows: [['华东', '甲', 1], ['华南', '甲', 2], ['华北', '甲', 3]],
      rowCount: 3,
      subtotals: [
        { key: '华东', values: [1] },
        { key: '华南', values: [2] },
        { key: '华北', values: [3] },
      ],
    }
    const rows = tableRenderRows(oneEach, comp(), SUBTOTAL_LABEL_CELL, TOTALS_LABEL_CELL)
    // 装得下 3 条 → 画得下 华东 那一整组（明细 + 小计）就停，不把 华南 的明细单独带出来
    const m = tableMetrics(rows, COLS, 400, boxOf(3), measure)
    expect(m.rows.map((r) => r[0])).toEqual(['华东', '华东 小计'])
    expect(m.kinds).toEqual(['data', 'subtotal'])
  })

  it('画不出来的那几行也不参与量宽：它们撑宽列宽的话，画得出来的数就被压成省略号', () => {
    // 高度只够 2 行（条数那一关估到 3）时，第 3 条是**下一组**的明细，既画不出来、也不该量进去
    const wide: CellValues = {
      ok: true,
      columns: COLS,
      rows: [['华东', '甲', 1], ['华南', '甲', 1234567890123], ['华北', '甲', 3]],
      rowCount: 3,
      subtotals: [
        { key: '华东', values: [1] },
        { key: '华南', values: [1234567890123] },
        { key: '华北', values: [3] },
      ],
    }
    const rows = tableRenderRows(wide, comp(), SUBTOTAL_LABEL_CELL, TOTALS_LABEL_CELL)
    const m = tableMetrics(rows, COLS, 400, boxOf(2), measure)
    expect(m.rows.map((r) => r[0])).toEqual(['华东', '华东 小计'])
    // 与「只有前两组」那张表逐列同宽——也就是那第 3 条一个字都没量进去
    expect(m.colWidths).toEqual(tableMetrics(rows.slice(0, 2), COLS, 400, boxOf(2), measure).colWidths)
    // 而整张表都画得下时列宽**确实**不一样：上面那条不是在比较两份相同的计算
    expect(m.colWidths).not.toEqual(tableMetrics(rows, COLS, 400, boxOf(20), measure).colWidths)
  })

  it('合计行被摘出正文：进 `footer`、不占 `indexes`（条件格式不会把它当数据行染色）', () => {
    const withTotals = tableRenderRows({ ...GROUPED, totals: [18] }, comp({ totals: true }), SUBTOTAL_LABEL_CELL, TOTALS_LABEL_CELL)
    const m = tableMetrics(withTotals, COLS, 400, boxOf(20), measure)
    expect(m.footer).toEqual(['合计', '', '18'])
    expect(m.rows.some((r) => r[0] === '合计')).toBe(false)
    // 正文里只有小计行的 -1，没有合计行那条
    expect(m.indexes.filter((i) => i === -1)).toHaveLength(3)
  })

  it('合计那一格也算进列宽：比所有明细都宽的合计值不会被省略号吃掉', () => {
    // 它是这张表最该看清的数，却恰恰可能是最长的那格（`measure` 是按表头那支粗体量的）
    const long = tableRenderRows({ ...GROUPED, totals: [1234567890123] }, comp({ totals: true }), SUBTOTAL_LABEL_CELL, TOTALS_LABEL_CELL)
    const wide = tableMetrics(long, COLS, 400, boxOf(20), measure)
    const narrow = tableMetrics(ROWS, COLS, 400, boxOf(20), measure)
    expect(wide.footer?.[2]).toBe('1,234,567,890,123')
    expect(wide.colWidths[2]).toBeGreaterThan(narrow.colWidths[2])
    // 归一化到整宽：量出来的比例变了，总和仍是内容框宽
    expect(wide.colWidths.reduce((s, w) => s + w, 0)).toBeCloseTo(400, 6)
  })
})

describe('tableMetrics 与透视表的两行表头（长图 / PPTX 的版面）', () => {
  // 这两面**没有 `colspan` 可借**（它们自己画字，HTML 与画布那两面才有真表格布局），所以
  // 组名在 `head` 里逐列铺开（一组有几个度量就占几列）、度量名另起一行放 `headSub`，`headH`
  // 跟着翻倍。宽度那一关因此不必另做一套「组名比组内各列加起来还宽时撑宽」的算法——组名逐列
  // 各量一次，摊到 span 列上，加起来必然不小于组名本身，而那正是 `colspan` 要的效果。
  //
  // 这一层钉的是「给它什么字、表头占多高」；**字落在哪儿**（行轴那几格垂直居中、组名骑在它
  // 那几列的正中）是画字那两面自己的事（`report-image.ts` 的 `tableCell` / `report_pptx.py`
  // 的 `_add_table`）。
  const PIVOT_COLS = [
    { name: '地区', role: 'dimension' as const },
    { name: '月份', role: 'dimension' as const },
    { name: '销售额', role: 'measure' as const },
  ]
  const FLAT: CellValues = {
    ok: true,
    columns: PIVOT_COLS,
    rows: [['华东', '1月', 10], ['华东', '2月', 20], ['华南', '1月', 30]],
    rowCount: 3,
  }
  const pcomp = (extra: Partial<ReportComponent> = {}): ReportComponent =>
    ({ id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} }, table: { pivot: '月份' }, ...extra })
  /** 真走一遍那一串：`pivotValues` 折列 → `tableRenderRows` 排版 → `tableMetrics` 量宽高。 */
  const chain = (values: CellValues, c = pcomp(), boxH = TABLE_HEAD_H * 2 + 20 * TABLE_ROW_H) => {
    const { values: folded, groups } = pivotValues(c, values)
    const rows = tableRenderRows(folded as CellValues, c, SUBTOTAL_LABEL_CELL, TOTALS_LABEL_CELL)
    return { m: tableMetrics(rows, folded?.columns ?? [], 400, boxH, measure, groups), groups, folded }
  }
  const measure = (text: string): number => String(text).length * 8

  it('组名在 `head` 里逐列铺开、度量名进 `headSub`，表头高度翻倍', () => {
    const { m, groups } = chain(FLAT)
    expect(groups?.map((g) => [g.text, g.span])).toEqual([['1月', 1], ['2月', 1]])
    expect(m.head).toEqual(['地区', '1月', '2月'])
    expect(m.headSub).toEqual(['', '销售额', '销售额'])
    expect(m.headH).toBe(TABLE_HEAD_H * 2)
    // 列数还是「行轴 + 组 × 度量」——两行表头不多出一列
    expect(m.colWidths).toHaveLength(3)
    expect(m.colWidths.reduce((s, w) => s + w, 0)).toBeCloseTo(400, 6)
    expect(m.rows).toEqual([['华东', '10', '20'], ['华南', '30', '']])
  })

  it('一组里几个度量就铺几列：组名重复出现，第二个度量名跟着排下去', () => {
    const two: CellValues = {
      ok: true,
      columns: [
        { name: '地区', role: 'dimension' },
        { name: '月份', role: 'dimension' },
        { name: '销售额', role: 'measure' },
        { name: '毛利', role: 'measure' },
      ],
      rows: [['华东', '1月', 10, 3], ['华东', '2月', 20, 5]],
      rowCount: 2,
    }
    const { m, groups } = chain(two)
    expect(groups?.map((g) => g.span)).toEqual([2, 2])
    expect(m.head).toEqual(['地区', '1月', '1月', '2月', '2月'])
    expect(m.headSub).toEqual(['', '销售额', '毛利', '销售额', '毛利'])
  })

  it('没有 `groups` 时逐项与今天相同（`headSub` 根本不出现）', () => {
    const flat = tableMetrics(tableRenderRows(FLAT, pcomp(), SUBTOTAL_LABEL_CELL, TOTALS_LABEL_CELL), PIVOT_COLS, 400, 400, measure)
    expect(flat.headSub).toBeUndefined()
    expect(flat.head).toEqual(['地区', '月份', '销售额'])
    expect(flat.headH).toBe(TABLE_HEAD_H)
  })

  it('表头多占的那一行从正文里扣：同一个框里两行表头比一行少画一条', () => {
    // 不扣的话最后一条会被画到框外（长图里正好被卡片裁掉一半）
    const box = TABLE_HEAD_H * 2 + 2.5 * TABLE_ROW_H
    const { m } = chain(FLAT, pcomp(), box)
    const one = tableMetrics(tableRenderRows(FLAT, pcomp(), SUBTOTAL_LABEL_CELL, TOTALS_LABEL_CELL), PIVOT_COLS, 400, box, measure)
    expect(m.rows.length).toBe(2)
    expect(one.rows.length).toBe(3)
  })
})

describe('高亮（D1.3）：`pick` 只落在数据项的样式上', () => {
  /** 一条类目轴 + 两个度量：直角坐标、饼、漏斗、雷达那几族都吃得下 */
  const R: DatasetQueryResult = {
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

  /** 真日期：日历那一族只画认得出日期的行，喂「1月」的话它的数据项数是 0，
   *  于是「不动」那条断言会被**长度那条闸**顺手挡下来，off 表就永远测不到 */
  const DATES: DatasetQueryResult = {
    ok: true,
    columns: [
      { name: '日期', role: 'dimension' },
      { name: '销售额', role: 'measure' },
    ],
    rows: [
      ['2026-01-05', 10],
      ['2026-02-06', 20],
      ['2026-03-07', 30],
    ],
    rowCount: 3,
  }

  const comp = (type: ReportChartType, selectStyle?: ReportSelectStyle): ReportComponent => ({
    id: `c_${type}`,
    type: 'chart',
    layout: { x: 0, y: 0, w: 6, h: 6 },
    data: { query: {} },
    chart: { type },
    onClick: 'select',
    ...(selectStyle ? { selectStyle } : {}),
  })

  const T = REPORT_THEMES.business

  it('🔴 hover 也带单位（用户 2026-10-16：「图表 hover 显示的内容没有单位」）', () => {
    const u = (type: ReportChartType): ReportComponent => ({
      ...comp(type),
      numberFormats: [{ col: '销售额', unit: '元' }],
    })
    // 饼族：tooltip 用**字符串模板**把单位接上（option 会被 `JSON.stringify` 塞进快照，
    // 函数在那一步被静默丢掉 ⇒ 只能拼字符串，见 `withColors` 那段）
    expect(JSON.stringify(chartOption(u('pie'), R, T))).toContain('"{b}: {c}元"')
    // 轴触发那一类（柱 / 折线 / 面积）：**根 tooltip 拼字符串模板**，单位写在**数字后面**
    // （用户 2026-10-16：「单位放到数字后面」—— 上一版把它并进 series 名，被这句纠正）
    const bar = JSON.stringify(chartOption(u('bar'), R, T))
    expect(bar).toContain('{b0}<br/>{a0}: {c0}元<br/>{a1}: {c1}') // 两个度量各自的单位（毛利没配就不带）
    // series 名**不带**单位（图例也别跟着变）
    expect(bar).toContain('"name":"销售额"')
    expect(bar).not.toContain('"name":"销售额(元)"')
    // 没配单位 ⇒ **不发 formatter**（字符串模板那一句只跟单位走；产物的 hover 函数版另算）
    expect(JSON.stringify(chartOption(comp('pie'), R, T))).not.toContain('元')
    const plain = JSON.parse(JSON.stringify(chartOption(comp('bar'), R, T))).tooltip
    expect(plain.trigger).toBe('axis')
    expect(plain.formatter).toBeUndefined()
  })

  it('🔴 hover 那一格跟着主题走（2026-10-17 用户：「样式与主题关联，字号/间距等等」）', () => {
    // 浅色主题：底色/边框/字色都取自主题的卡片那一档，字号与间距是**这一族自己的尺子**
    // （轴标签 10 / 图例 12 ⇒ hover 12px、行距 20、内边距 8×10）
    const light = JSON.parse(JSON.stringify(chartOption(comp('bar'), R, T))).tooltip
    expect(light.backgroundColor).toBe(T.page.cardBg)
    expect(light.borderColor).toBe(T.page.cardBorder)
    expect(light.borderWidth).toBe(1)
    expect(light.padding).toEqual([8, 10])
    expect(light.textStyle).toEqual({ color: T.page.text, fontSize: 12, lineHeight: 20 })
    expect(light.extraCssText).toContain('border-radius:6px')
    expect(light.extraCssText).toContain('box-shadow')
    // 轴触发那几族：指示线也带上主题色（ECharts 缺省那根中灰与主题的轴线是两回事）
    expect(light.axisPointer.lineStyle.color).toBe(T.ec.tick)
    // 深色主题：底色/字色跟着换，投影更重（否则在暗底上看不出「浮在上面」这一层）
    const D = REPORT_THEMES.midnight
    const dark = JSON.parse(JSON.stringify(chartOption(comp('bar'), R, D))).tooltip
    expect(dark.backgroundColor).toBe(D.page.cardBg)
    expect(dark.textStyle.color).toBe(D.page.text)
    expect(dark.extraCssText).toContain('rgba(0,0,0,.45)')
    // **不出 hover 的那几族不许长出框来**：根上写着 `show:false` 的 option 原样返回
    // （甘特那族根上是普通轴 tooltip，它序列里那条透明偏移系列的 `show:false` 在另一层）
    // **数值列加粗**（2026-10-17 用户：「数据部分统一成加粗的样式」）：点开画布那条路，看真 HTML
    expect(tipStyleOf(T).weight).toBe(600)
    const withFmt = chartOption(comp('bar'), R, T, undefined, { hoverFormat: true }) as { tooltip: { formatter: (p: unknown) => string } }
    const html = withFmt.tooltip.formatter([{ axisValueLabel: '否', seriesName: '销售额', value: 1234.5, marker: '<i></i>' }])
    expect(html).toContain('font-weight:600')
    // 标签那一格不加粗（同一个格子里只有数字是重的）
    expect(html).not.toContain('font-weight:600"><i></i>')
    const hidden = { tooltip: { show: false } as Record<string, unknown> }
    expect(withTipTheme(hidden, T)).toBe(hidden)
    expect(hidden.tooltip.backgroundColor).toBeUndefined()
  })

  /** 把**样式**那一层剥掉：删掉每一处 `itemStyle`，再把只剩 `value` 的对象还原成裸值。
   *  「除样式外逐键相同」这句判据的「除」就是它——两边（带 pick / 不带 pick）都剥一遍，
   *  剩下的必须逐键相同。不剥的话，下面那条断言只能比出「多了个 itemStyle」，
   *  而真正要挡的是「顺手把某个数值也改了」。 */
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip)
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (k === 'itemStyle') continue
        out[k] = strip(x)
      }
      const keys = Object.keys(out)
      if (keys.length === 1 && keys[0] === 'value') return out.value
      return out
    }
    return v
  }

  /** 一个 option 里**所有**系列的数据项（逐族的数据都在 `series[].data` 上） */
  const itemsOf = (o: unknown): { itemStyle?: Record<string, number | string> }[] => {
    const series = (o as { series?: unknown }).series
    const list = Array.isArray(series) ? series : [series]
    return list.flatMap((s) => ((s as { data?: unknown[] })?.data ?? []) as never)
  }

  it('带 pick 与不带 pick：除样式外逐键相同（数值、轴、图例一个字都不动）', () => {
    // 覆盖到三个不同的取数形状：直角坐标（含条件取色那条路）、饼族、热力图（数据项是数组）
    for (const type of ['bar', 'line', 'pie', 'heatmap', 'funnel', 'radar', 'scatter'] as ReportChartType[]) {
      const c = comp(type)
      const plain = chartOption(c, R, T)
      const picked = chartOption(c, R, T, undefined, { pick: { value: '2月' } })
      expect(strip(picked), `${type} 的数值被动了`).toEqual(strip(plain))
    }
  })

  it('命中的那一项留住（满不透明 + 一道描边），其余按缺省 0.45 淡下去', () => {
    const c = comp('bar')
    const plain = chartOption(c, R, T)
    const picked = chartOption(c, R, T, undefined, { pick: { value: '2月' } })
    const data = itemsOf(picked)
    // 数据项原本是裸数字（没有条件取色），这里包成对象形态——**值还是那个值**
    expect(data[1].itemStyle).toEqual({ opacity: 1, borderColor: T.page.text, borderWidth: 1.5 })
    expect((data[1] as unknown as { value: number }).value).toBe(200)
    expect(data[0].itemStyle).toEqual({ opacity: 0.55 })
    expect(data[2].itemStyle).toEqual({ opacity: 0.55 })
    // 轴、数值、图例全都没动
    expect(picked.xAxis).toEqual(plain.xAxis)
    expect(picked.yAxis).toEqual(plain.yAxis)
  })

  it('`fade: 0`：一项都不淡，命中项靠那道描边认出来', () => {
    // 这一档是最容易写成「什么也没发生」的：没有 opactiy 差，只剩描边
    const c = comp('bar', { fade: 0 })
    const data = itemsOf(chartOption(c, R, T, undefined, { pick: { value: '1月' } }))
    expect(data[0].itemStyle).toEqual({ opacity: 1, borderColor: T.page.text, borderWidth: 1.5 })
    expect(data[1].itemStyle).toEqual({ opacity: 1 })
  })

  it('`selectStyle.fade` 越界时**在这里再夹一次**（上限 0.8，下限 0）', () => {
    // sidecar 挡的是写出来的文档；这一段是产物运行时，旧产物与手拼的文档都可能带着越界的值
    const missOpacity = (fade: number) =>
      itemsOf(chartOption(comp('bar', { fade }), R, T, undefined, { pick: { value: '1月' } }))[1].itemStyle?.opacity
    expect(missOpacity(0.2)).toBeCloseTo(0.8, 6)
    expect(missOpacity(0.95)).toBeCloseTo(0.2, 6) // 夹到 0.8
    expect(missOpacity(-1)).toBeCloseTo(1, 6) // 夹到 0
  })

  it('数据项不是结果行的图型一律不动（日历 · 层级图 · 流向族）', () => {
    // 日历**数据项数与行数相同**（三个日期都认得出），所以挡下它的是 off 表、不是长度那一条
    for (const [type, res] of [
      ['calendar', DATES],
      ['treemap', R],
      ['sankey', R],
    ] as [ReportChartType, DatasetQueryResult][]) {
      const c = comp(type)
      // 「不动」= 连样式都一样：`toEqual` 就够，不必剥
      expect(chartOption(c, res, T, undefined, { pick: { value: '2月' } }), `${type} 不该被碰`).toEqual(
        chartOption(c, res, T),
      )
      expect(itemsOf(chartOption(c, res, T))[0]?.itemStyle, `${type} 本来就该没有逐项样式`).toBeUndefined()
    }
  })

  it('数据项数与行数对不上时整条系列不动（仪表盘只有一项，行有三行）', () => {
    // off 表列的是**已知**的那一类；这一条是**未知**的那一类——两种按同一条规矩处理
    const c = comp('gauge')
    expect(chartOption(c, R, T, undefined, { pick: { value: '2月' } })).toEqual(chartOption(c, R, T))
  })

  it('没配 `select` 的卡片照样能收到 pick（选中态是源的，不是卡片自己的）', () => {
    // `pick` 是按**源**记的（`PICK[sid]`），跨卡那一档（§5）会让没配 onClick 的卡也标出来
    const plainComp: ReportComponent = { ...comp('bar'), onClick: undefined }
    const data = itemsOf(chartOption(plainComp, R, T, undefined, { pick: { value: '3月' } }))
    expect(data[2].itemStyle).toEqual({ opacity: 1, borderColor: T.page.text, borderWidth: 1.5 })
  })

  it('不传 pick / pick 里没有值 / 值不在这份结果里：三种都回原样', () => {
    const c = comp('bar')
    const plain = chartOption(c, R, T)
    expect(chartOption(c, R, T, undefined, { pick: null })).toEqual(plain)
    expect(chartOption(c, R, T, undefined, { pick: {} })).toEqual(plain)
    expect(chartOption(c, R, T, undefined, { pick: { value: '9月' } })).toEqual(plain)
    // 取不到数（`result` 缺）时也不炸
    expect(chartOption(c, undefined, T, undefined, { pick: { value: '1月' } })).toEqual(chartOption(c, undefined, T))
  })
})

describe('图例的水平对齐（2026-10-16 用户：「图例要支持设置水平对齐方式，和标题同样的四项」）', () => {
  it('🔴 件上那一档优先；其次**报表级**；都没有 ⇒ `undefined`（一个字节都不发、各家族原来的观感不动）', () => {
    const mk = (v?: 'left' | 'center' | 'right') =>
      ({ id: 'x', type: 'chart', layout: { x: 0, y: 0, w: 6, h: 6 }, chart: { type: 'bar', style: v ? { legendAlign: v } : {} } }) as never
    expect(legendAlignOf(mk('right'))).toBe('right');
    expect(legendAlignOf(mk('center'))).toBe('center');
    expect(legendAlignOf(mk(), 'right')).toBe('right'); // 件上没写 ⇒ 报表级那一档
    expect(legendAlignOf(mk('left'), 'right')).toBe('left'); // 件上写了 ⇒ 听它的
    expect(legendAlignOf(mk())).toBeUndefined();
  });
});
