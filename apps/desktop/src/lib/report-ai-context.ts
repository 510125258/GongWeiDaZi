/** **这份报表的定义摘要** —— 底部 AI 小卡片每轮发出去之前贴在用户那句话前面的那一段。
 *
 *  为什么需要（2026-10-17 用户：截图里 AI 说「这份快照里只有表名、没有字段名……我得到数据源本身」）：
 *  小卡片发出去的输入文件只有那份 `.irt` **快照**（渲染好的 HTML），里面没有列名与查询定义；
 *  定义（同名 `.json`）与物化数据（`.dataset`）在树里不单独成行、拿不到 id 传过去。
 *  于是模型只能看见「有哪几张表」，精确到「哪张卡绑哪一列」时只能回头要数据源。
 *
 *  这一段把定义里**做决定要用的那几样**摊成纯文本：数据源与列、每张卡的维度/指标/数字格式。
 *  它进的是发给模型的 `text`，**不进聊天气泡**（气泡里显示的仍是用户自己那句话）。
 *
 *  ⚠️ **别把整份定义塞进去**：一份二十张卡的报表定义有几万行，塞进去又慢又贵，模型也读不完 ——
 *  只给「哪张卡、什么型、取哪几列」，其余让模型自己按需问。
 *  ⚠️ 纯函数、不读环境：单测直接喂一份 `ReportDoc`。
 */
import type { ReportComponent, ReportDoc } from './office-client'
import type { ReportFields } from './report-design'

/** 一个维度条目 → 念给模型的名字。对象形态（`{column, transform}`）带上粒度，
 *  但**列名仍逐字是源表头**（用户口径 2026-10-17：不要自己造 `订单日期月` 这类名字）。 */
function dimensionName(d: unknown): string | null {
  if (typeof d === 'string') return d || null
  if (d && typeof d === 'object') {
    const o = d as { column?: unknown; transform?: unknown }
    if (typeof o.column !== 'string' || !o.column) return null
    return typeof o.transform === 'string' && o.transform ? `${o.column}（${o.transform}）` : o.column
  }
  return null
}

/** 一份度量条目的输出列名 —— 与 `report-migrate.measureColumns` 同一条口径（这里只为少一次 import
 *  把两行逻辑摊平；两边漂了也不影响这里：读错了列名只会让摘要里少一列，不会改到定义）。 */
function measureName(m: unknown): string | null {
  if (typeof m === 'string') return m
  if (m && typeof m === 'object') {
    const o = m as { alias?: unknown; agg?: unknown; column?: unknown }
    if (typeof o.alias === 'string' && o.alias) return o.alias
    if (typeof o.agg === 'string' && o.agg) return `${o.agg}(${typeof o.column === 'string' && o.column ? o.column : '*'})`
  }
  return null
}

/** 最多列这么多张卡（再多也没人读，留一句「其余省略」） */
const MAX_CARDS = 40

export function reportAiContext(
  doc: ReportDoc,
  defName?: string,
  /** 各源已拉到的字段清单（`fieldsBySource`）。**有它就以它为准**：那是数据源的真实表头，
   *  而不是从现有查询里反推出来的名字。缺省/没拉到就退回「查询里出现过的列」。 */
  fieldsBySource?: Record<string, ReportFields>,
): string {
  const pages = doc?.pages ?? []
  const out: string[] = []
  out.push('【当前打开的这份报表（定义摘要；要改的就是它本身，不用另建文件）】')
  const name = doc?.report?.name ?? ''
  out.push(`报表：${name || '（未命名）'} · ${pages.length} 页 · 主题 ${doc?.report?.theme ?? '默认'}`)

  // 数据源与列：**优先用真实表头**（`fieldsBySource[源].columns`）；拿不到才退回去重现有查询。
  // 旧版这里只从 `query.dimensions/measures` 里凑，于是摘要里出现的是语义层造出来的名字
  // （`订单日期月` / `销售金额合计`）——模型照着写，定义里就多了一批数据里不存在的字段。
  const cols = new Map<string, Set<string>>()
  for (const p of pages) {
    for (const c of (p.components ?? []) as ReportComponent[]) {
      const q = c.data?.query
      if (!q) continue
      const src = c.data?.source ?? '（默认源）'
      const set = cols.get(src) ?? new Set<string>()
      for (const d of q.dimensions ?? []) {
        const nm = dimensionName(d)
        if (nm) set.add(nm)
      }
      for (const m of q.measures ?? []) {
        const nm = measureName(m)
        if (nm) set.add(nm)
      }
      cols.set(src, set)
    }
  }
  const real = new Map<string, string[]>()
  for (const s of doc.dataSources ?? []) {
    const headers = (fieldsBySource?.[s.id]?.columns ?? []).filter(Boolean)
    if (headers.length) real.set(s.id, headers)
  }
  if (real.size || cols.size) {
    out.push('数据源与列：')
    const listed = new Set<string>()
    for (const [src, headers] of real) {
      out.push(`- ${src}：${headers.join('、')}`)
      listed.add(src)
    }
    for (const [src, set] of cols) {
      if (listed.has(src)) continue
      out.push(`- ${src}：${[...set].join('、') || '（未取数列）'}`)
    }
    // **这一条是硬规矩**：模型最容易犯的错就是「照着示例自己起一个更像业务的名字」。
    out.push('⚠️ 维度与指标一律用上面这些**表头原名**，必须逐字照抄；不要自己起名、也不要加'
      + '「合计 / 平均 / 月 / 年」这类后缀。换粒度写成 `{column:"订单日期",transform:"month"}`，'
      + '换聚合写成 `{agg:"sum",column:"销售金额"}`——`column` 里始终是表头。')
  }

  out.push('卡片（按页）：')
  let n = 0
  for (const p of pages) {
    const title = p.title || p.id
    for (const c of (p.components ?? []) as ReportComponent[]) {
      if (n >= MAX_CARDS) break
      n += 1
      const q = c.data?.query
      const dims = (q?.dimensions ?? []).map(dimensionName).filter((d): d is string => !!d)
      const ms = (q?.measures ?? []).map(measureName).filter((m): m is string => !!m)
      const fmts = (c.numberFormats ?? [])
        .map((f) => `${f.col ?? '（全部列）'} ⇒ ${f.template ?? '（未写模板）'}`)
        .join('；')
      const bits = [
        `[${title}] ${c.id}（${c.type}${c.head?.title ? ` · 标题「${c.head.title}」` : ''}）`,
        dims.length ? `维度 ${dims.join('、')}` : '无维度',
        ms.length ? `指标 ${ms.join('、')}` : '无指标',
        fmts ? `数字格式 ${fmts}` : '',
      ].filter(Boolean)
      out.push(`- ${bits.join('；')}`)
    }
  }
  if (n >= MAX_CARDS) out.push(`（还有更多卡片未列出；需要时按页 id 问我）`)
  // **定义文件在哪**（闭环那一半）：它随这一轮被备料进 `inputs/`，改完会**原地写回**，
  // 不点名的话模型会另出一份新文件（真机 2026-10-17 就是这样：它改的是 `.irt` 快照）。
  if (defName) out.push(`定义文件：inputs/${defName} —— **就改这一份**（编辑器读的就是它；改完会自动重读）。`)
  out.push('改法：直接改这份报表的定义（不要另出一份新文件）；改完我这边会自动重新读入。')
  return out.join('\n')
}
