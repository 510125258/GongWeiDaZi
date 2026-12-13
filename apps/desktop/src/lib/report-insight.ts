/** AI 报表第五阶段（解读）的纯计算部分：把「已算出的数字」压成有界摘要、把一段散文排成
 *  「AI 解读」页的组件。单独成模块是为了能被 vitest 直接测——本仓没有 jsdom，组件测不了、
 *  纯函数测得了，所以凡是能拆出来的判断都留在这里。
 *
 *  两条不变量（动了这里就要一起想）：
 *  ① 摘要里的每个数字都来自 DuckDB 已经算好的结果（设计稿 §14：解读必须建立在已算出的数之上）；
 *  ② 生成的 layout 必须能过 sidecar 的 report_schema 校验（h ≤ 20、y ≥ 0、页数 ≤ 12；
 *     **纵向与组件总数都没有上限**，2026-09-26）——过不了会被整份打回，那就连报表本身都丢了。
 *     这里主动返回 null 更安全（现在只剩「一个字都没有」与「页数顶到 12」两条会走到 null）。
 */
import { REPORT_G, rowPitchOf, type PageGeometry } from './artifact-geometry'
import { plainText } from './report-format'
import { imageAltOf } from './report-picture'
import type { DatasetQueryResult, ReportDoc, ReportLayout } from './office-client'

/** 解读页的固定 id：重跑时按它替换，不会越滚越多页 */
export const INSIGHT_PAGE_ID = 'ai_insight'

/** 摘要里每个组件最多带几行明细——解读要的是「量级与趋势」，不是把表抄一遍 */
export const INSIGHT_MAX_ROWS = 5
/** 摘要总字符上限：这一整段会作为一轮 LLM 的输入，不能让它随报表规模膨胀 */
export const INSIGHT_DIGEST_CAP = 4000

/** 与 sidecar report_schema 的常量对齐（改了那边要同步）。
 *  **`MAX_LAYOUT_BOTTOM` / `MAX_COMPONENTS` 2026-09-26 一起消失了**：画布不再限制高度、组件总数
 *  也不再封顶（见 `report_schema.py` 那段）。解读页因此**有多少段就铺多少段**，不再因为「超过
 *  60 行」整页放弃。**`MAX_PAGES` 2026-10-09 也撤了**（用户：「正文页和视图都不要限制页数」），
 *  所以解读页也不再因为「报表已经有 12 页」整页放弃。 */
const MAX_LAYOUT_H = 20

/** 估算用：12 列通栏在预览抽屉里大致一行放得下多少字。宁可高估——低估会让解读被裁掉。 */
const CHARS_PER_LINE = 42
/** 正文行高的量级（AiMarkdown 渲染出来的样子）；与网格的 ROW_PX 不是一回事 */
const LINE_PX = 24
/** 版式自带的上下留白 */
const BLOCK_PAD_PX = 12

/** 单元格宽度 → 折行数：CJK 占一个身位，Latin/数字按半个估 */
function displayLen(s: string): number {
  let n = 0
  for (const ch of s) n += ch.codePointAt(0)! > 0x2e80 ? 1 : 0.5
  return n
}

function lineRows(line: string): number {
  const t = line.trim()
  if (!t) return 1
  // 标题行字号更大，多算一行兜住
  const extra = /^#{1,6}\s/.test(t) ? 1 : 0
  return Math.max(1, Math.ceil(displayLen(t) / CHARS_PER_LINE)) + extra
}

/** 折行数 → 网格行高。`cellHeight(h)` 必须装得下需要的像素（行距就是 `rowPitchOf(g)`，
 *  展开成常量就是原来那条 `ROW_PX + GAP_PX`，逐位不变）。
 *  这里**不夹上限**——调用方要用「> MAX_LAYOUT_H」判断该不该换块，夹了就永远判不出来。 */
function rowsToH(rows: number, g: PageGeometry): number {
  const need = rows * LINE_PX + BLOCK_PAD_PX
  return Math.max(1, Math.ceil((need + g.gapPx) / rowPitchOf(g)))
}

function fmt(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e4) / 1e4)
  // 日期走 `plainText`（零点的时间不印）：这段摘要是**喂给模型的**，而模型会把里面的日期原样
  // 写进「AI 解读」的散文里——不在这里抹掉，屏幕上就会出现「2024-03-15T00:00:00 达到峰值」
  // （用户 2026-09-26 报的就是这一类）。与各渲染面同一条规则，见 `report-format.plainText`。
  const s = plainText(v)
  return s.length > 40 ? `${s.slice(0, 40)}…` : s
}

/** 报表结构 + 各组件已算出的值 → 有界摘要（喂给 LLM 的全部事实，它不许在这之外自己推数） */
export function buildInsightDigest(
  report: ReportDoc,
  values: Record<string, DatasetQueryResult | undefined>,
): string {
  const out: string[] = [`报表：${report.report?.name ?? ''}`]
  for (const page of report.pages ?? []) {
    if (page.id === INSIGHT_PAGE_ID) continue
    out.push(`\n【${page.title ?? page.id}】`)
    for (const comp of page.components ?? []) {
      if (comp.type === 'text') {
        const t = (comp.text ?? '').trim()
        if (t) out.push(`- 文字：${t.slice(0, 200)}`)
        continue
      }
      // 筛选器是画布上的交互件、不取数：不跳的话它会以「无数据（取数失败）」混进摘要，
      // 那是给模型的噪音，还会让它去分析一个根本不该有数的组件。
      if (comp.type === 'filter') continue
      // 图片块同理不取数，但它**得留一行**：模型不知道那儿有张图的话，写出来的结论会绕着
      // 「这一页只有三张表」说事，而作者摆那张图是有话要说的。报的是**替代文字**——
      // **那串 data URI 一个字节都不进摘要**：单张上限 256KB，进去一次就把整份提示词撑爆，
      // 而它对结论毫无用处。
      if (comp.type === 'image') {
        const alt = imageAltOf(comp).trim()
        out.push(`- 图片：${alt || '（无替代文字）'}`)
        continue
      }
      const r = values[comp.id]
      const head = `${comp.id} ${comp.type}`
      if (!r || r.ok === false) {
        out.push(`- ${head}：无数据（${r?.message ?? '取数失败'}）`)
        continue
      }
      const cols = (r.columns ?? []).map((c) => c.name)
      const rows = r.rows ?? []
      if (!rows.length) {
        out.push(`- ${head}：${cols.join(' | ')}（0 行）`)
        continue
      }
      out.push(`- ${head}：${cols.join(' | ')}（共 ${r.rowCount ?? rows.length} 行）`)
      for (const row of rows.slice(0, INSIGHT_MAX_ROWS)) out.push(`    ${row.map(fmt).join(' | ')}`)
      if (rows.length > INSIGHT_MAX_ROWS) out.push('    …（更多行略）')
    }
  }
  const s = out.join('\n')
  return s.length > INSIGHT_DIGEST_CAP ? `${s.slice(0, INSIGHT_DIGEST_CAP)}\n…（摘要已截断）` : s
}

export interface InsightBlock {
  text: string;
  layout: ReportLayout;
}

/** 一段散文 → 解读页的组件列表。**除了「一个字都没有」，不会返回 null**（2026-09-26）：
 *  从前它会因为「铺下来超过 60 行网格」整页放弃（宁可这一版没有解读，也不写一份被
 *  `overflow:hidden` 悄悄裁掉半截的）；画布不再限制高度之后，页有多高由这些块自己决定，
 *  「装不下」这件事不存在了。**切块照旧**——每块仍 ≤ `MAX_LAYOUT_H` 行，因为那是**单张卡**的
 *  上限（一块文本一口气铺 60 行长文是排版事故），与画布多高是两码事。
 *
 *  `g` 是这份产物那一族的页几何（`geometryOfDoc(report)`）。缺省是报表的——那是设计器里
 *  拿不到 doc 的零散调用点的兜底，渲染链上各处都显式传。 */
export function insightLayout(text: string, g: PageGeometry = REPORT_G): InsightBlock[] | null {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const chunks: { lines: string[]; rows: number }[] = []
  let cur: string[] = []
  let curRows = 0
  const flush = () => {
    while (cur.length && !cur[0].trim()) cur.shift()
    while (cur.length && !cur[cur.length - 1].trim()) cur.pop()
    if (cur.length) chunks.push({ lines: cur, rows: curRows })
    cur = []
    curRows = 0
  }
  for (const line of lines) {
    const r = lineRows(line)
    if (cur.length && rowsToH(curRows + r, g) > MAX_LAYOUT_H) flush()
    cur.push(line)
    curRows += r
  }
  flush()
  if (!chunks.length) return null

  const blocks: InsightBlock[] = []
  let y = 0
  for (const c of chunks) {
    const h = Math.min(MAX_LAYOUT_H, rowsToH(c.rows, g))
    blocks.push({ text: c.lines.join('\n'), layout: { x: 0, y, w: g.cols, h } })
    y += h
  }
  return blocks
}

/** 把解读页追加到报表末尾（已存在同名页则替换，避免重跑时越滚越多）。
 *  **页数那一关没有了**（2026-10-09，`MAX_PAGES` 与 sidecar 的同名常量一起撤）：从前报表已有
 *  12 页时这里返回 `null`——那道门是替 sidecar 挡的（「解读不值得让整份报表校验失败」），
 *  那边不再有这条上限，这里也就不该再有。
 *  **组件总数那一关也没有**（2026-09-26，协议里那条上限已删）：解读页有几段就是几个组件。 */
export function appendInsightPage(
  report: ReportDoc,
  blocks: InsightBlock[],
  title: string,
): ReportDoc | null {
  if (!blocks.length) return null
  const pages = (report.pages ?? []).filter((p) => p.id !== INSIGHT_PAGE_ID)
  return {
    ...report,
    pages: [
      ...pages,
      {
        id: INSIGHT_PAGE_ID,
        title,
        components: blocks.map((b, i) => ({
          id: `insight_${i + 1}`,
          type: 'text' as const,
          layout: b.layout,
          text: b.text,
        })),
      },
    ],
  }
}
