/** **表格的「适应内容」高度**（用户口径 2026-10-17）：
 *
 *  > 「给表格或带表格的添加配置：固定高度和适应内容，固定就是用户设计的时候多高就多高，
 *  >   如果选择适应内容则表格在预览和产物就自动跟随数据变化不出现滚动条」
 *
 *  配置落在 `component.table.height`（`'fixed'` 缺省 / `'content'`）。渲染前按当前取数结果
 *  把 `'content'` 的卡片撑高，然后整页收流（把下面的卡片顶下去）。四个渲染面都从这一处过：
 *  HTML/预览/PDF 走 `reportBodyParts`，PNG 走 `renderReportImage(s)`；**编辑态**则把同一份
 *  结果写回草稿（`ReportDesigner` 那条 effect），所以画布上看到的高度就是产物里的高度
 *  （用户口径 2026-10-17：「编辑态同理」）。
 *
 *  **为什么不用 CSS 的 `grid-auto-rows: auto`**：PDF 打印、PNG 与 PPTX 都不吃那套；而且
 *  「高多少」是这张表自己算出来的一个数，写在 `layout.h` 里四个面才逐像素同一份。
 *
 *  ⚠️ 旧定义（不写 `height`）在这里**原样返回同一个对象**：产物字节一个都不变。
 */
import type { ReportComponent, ReportDoc } from './office-client'
import { TABLE_HEAD_H, TABLE_ROW_H, type CellValues } from './report-chart'
import { chartTableResult, chartTableSpecOf } from './report-extra'
import { headPxOf, pageSizeOf, pivotValues, tableRenderRows, visibleTableValues } from './report-cell'
import { placementOf } from './report-panels'
import { fitPanelHeights, packFlowPinned } from './report-design'

/** 卡片上下内边距（`.cell { padding: 10px 12px }`）——**与其它卡片保持一致**
 *  （用户口径 2026-10-17：「两个有表格的卡片上下内边距要保持和其它卡片一样」）。
 *  行高取整多出来的那一截由表格自己拉伸吃掉，不再是卡里的空白。 */
const CARD_VPAD = 20
/** `.cell-body` 的 `gap`（搜索框 / 表 / 分页条之间的缝）。 */
const BODY_GAP = 6
/** 表内搜索框那一行 + 下边距（实测 26 + 6）。**静态面不出**（打印页没有可点的输入框）。 */
const SEARCH_H = 32
/** 分页条那一行（实测 22）。**静态面不出**。 */
const PAGER_H = 22
/** 表格上下边框 + 行高的取整余量（实测 12 行比 12×31+32 多 6px；再加 2px 吸收亚像素）。 */
const TABLE_LINE = 8

export interface FitTableOpts {
  /** 有搜索框 / 分页条的面（预览、HTML 产物）：这两行也占高。 */
  interactive: boolean
  totalsLabel?: string
  subtotalLabel?: string
}

/** 一张表（或图表+明细的下半张）在**当前结果**下需要的高度（px，含表头与合计行）。
 *  `chart_table` 传的是 `chartTableResult` 之后那份（行已截到 `chartTable.rows`）。 */
function tablePx(
  comp: ReportComponent,
  result: CellValues | undefined,
  opts: FitTableOpts,
): { px: number; dataRows: number; pageSize: number } {
  const { values, groups } = pivotValues(comp, visibleTableValues(comp, result), opts.totalsLabel)
  const entries = tableRenderRows(values, comp, opts.subtotalLabel, opts.totalsLabel)
  const dataRows = entries.filter((e) => e.kind !== 'totals').length
  const pageSize = pageSizeOf(comp.table)
  const shown = opts.interactive ? Math.min(dataRows, pageSize) : dataRows
  const headH = (groups ? 2 : 1) * TABLE_HEAD_H
  const footH = entries.some((e) => e.kind === 'totals') ? TABLE_ROW_H : 0
  // 零行时表里还有一行「无匹配数据」，高度别算成只剩表头
  return { px: headH + Math.max(1, shown) * TABLE_ROW_H + footH + TABLE_LINE, dataRows, pageSize }
}

export interface FitPxOpts extends FitTableOpts {
  /** 这一件所在那一层的行距（含 gap）。像素高本身不依赖它——`neededRows` 拿它折成格数。 */
  row: number
}

/** `chart_table` 的「适应内容」高度：**尊重作者设的 `split`**（图占几成高），
 *  用「表那半至少要装得下当前行数」反解整张卡要多高：
 *    `(1 − split) × 容器高 ≥ 表高` ⇒ `容器高 = 表高 / (1 − split)`
 *  于是表那半正好等于内容高，图那半是 `split / (1 − split) × 表高`——作者把「图占几成高」
 *  调大/调小，就是**只改图那半**（表那半跟着数据走、不跟着变）。 */
export function chartTableFit(
  comp: ReportComponent,
  result: CellValues | undefined,
  opts: FitPxOpts,
): { split: number; px: number } | null {
  if (comp.type !== 'chart_table' || comp.table?.height !== 'content') return null
  if (!result || result.ok === false || !(result.columns?.length)) return null
  const head = headPxOf(comp)
  const split = Math.min(80, Math.max(20, chartTableSpecOf(comp).split))
  const t = tablePx(comp, chartTableResult(comp, result), { ...opts, interactive: false })
  const container = (t.px + 8) / (1 - split / 100)
  return { split, px: CARD_VPAD + head + container }
}

/** 这块卡按当前数据**实际需要的内容高（px）**——卡片盒子的高度就用它，不跟着 60px 的栅格
 *  行高取整。`fitTableHeights` 再把它折成 `layout.h`（决定后面的卡片从哪一行开始）。
 *
 *  ⚠️ 返回 `null` 的三种情况：不是 `content`；没有结果 / 取数失败 / 还没拿到列。
 *  三者都**不缩**——卡片上显示的是错误或空态，留原来的高更不容易让人误会。 */
export function fitContentPx(
  comp: ReportComponent,
  result: CellValues | undefined,
  opts: FitPxOpts,
): number | null {
  if (!result || result.ok === false || comp.table?.height !== 'content') return null
  if (!(result.columns?.length)) return null
  const head = headPxOf(comp)
  if (comp.type === 'table') {
    const t = tablePx(comp, result, opts)
    const search = opts.interactive && comp.table?.search ? SEARCH_H + BODY_GAP : 0
    const pager = opts.interactive && t.dataRows > t.pageSize ? PAGER_H + BODY_GAP : 0
    return CARD_VPAD + head + search + t.px + pager
  }
  if (comp.type === 'chart_table') return chartTableFit(comp, result, opts)?.px ?? null
  return null
}

/** 这块卡按当前数据需要几格高。
 *
 *  **用 `cellHeight(h) ≥ 内容高` 的整格**（`ceil((px + gap) / row)`）：卡片上下内边距与别的
 *  卡一样是 10px，盒子**填满整格**；行高取整多出来的那几像素由表格自己拉伸吃掉
 *  （`<table style="height:100%">`），所以既没有卡内空白、也没有卡片之间多出来的一行。 */
function neededRows(
  doc: ReportDoc,
  pageId: string,
  comp: ReportComponent,
  result: CellValues | undefined,
  opts: FitTableOpts,
): number | null {
  const place = placementOf(doc, pageId, comp.id, { x: 0, y: 0 })
  const px = fitContentPx(comp, result, { ...opts, row: place.row })
  return px === null ? null : Math.max(1, Math.ceil((px + place.gap) / place.row))
}

/** 把 `table.height === 'content'` 的卡片按当前结果撑高，并**整页收流**。
 *  没有任何卡片需要改时返回**同一个 `doc`**（调用方按对象身份判「这一笔有没有动」）。 */
export function fitTableHeights(
  doc: ReportDoc,
  values: Record<string, CellValues | undefined>,
  opts: FitTableOpts,
): ReportDoc {
  let changed = false
  const pages = (doc.pages ?? []).map((page) => {
    let pageChanged = false
    const components = (page.components ?? []).map((comp) => {
      if (!comp.layout) return comp
      const rows = neededRows(doc, page.id, comp, values[comp.id], opts)
      if (rows === null || rows === comp.layout.h) return comp
      pageChanged = true
      return { ...comp, layout: { ...comp.layout, h: rows } }
    })
    if (!pageChanged) return page
    changed = true
    return { ...page, components }
  })
  if (!changed) return doc
  // 先让窗口长到装得下子卡，再整页收流（与设计器 `update` 那条漏斗同序）。
  return packFlowPinned(fitPanelHeights({ ...doc, pages }), new Set<string>())
}
