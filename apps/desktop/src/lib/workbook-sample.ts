import type { WorkbookSnapshot } from './office-client'

/** 默认每表取样行数（主窗/伴随统一）：每次发送提示词实时重取样，取每张表「表名 + 前 N 行原始数据」，列结构由 AI 自行识别 */
export const DEFAULT_SAMPLE_ROWS = 10

/** 取样提示：用户提示词里明确指定后优先于默认 */
export interface SampleHints {
  /** 聚焦的工作表（其余表只给首行结构提示）；缺省 = 全部表都取样 */
  focusSheets?: string[]
  /** 每表取样行数（缺省 DEFAULT_SAMPLE_ROWS） */
  maxRows?: number
}

/** 从用户提示词解析取样意图（启发式）：
 *  - 提到表名（匹配已知工作表名）→ 聚焦这些表
 *  - 「前N行/看N行/取N行/每表前N行」→ 每表行数
 *  没匹配 → 返回空对象（走默认：全部表 + DEFAULT_SAMPLE_ROWS）。 */
export function parseSampleHints(text: string, knownSheets: string[]): SampleHints {
  const hints: SampleHints = {}
  const m = text.match(/前\s*(\d+)\s*(?:行|条)|看\s*(\d+)\s*行|取\s*(\d+)\s*行|每(?:张|个)?表[^0-9]{0,4}?(\d+)\s*行/i)
  const n = Number(m?.[1] ?? m?.[2] ?? m?.[3] ?? m?.[4])
  if (Number.isFinite(n) && n > 0) hints.maxRows = Math.min(Math.floor(n), 100)
  const mentioned = knownSheets.filter((s) => s && s.length >= 1 && text.includes(s))
  if (mentioned.length > 0) hints.focusSheets = mentioned
  return hints
}

/** 生成喂给 LLM 的工作簿样本文本（主窗/伴随统一格式）。
 *  默认每表给【表名 + 前 N 行原始数据】：行1 即潜在表头、列名/列结构由 AI 从行数据自行识别，
 *  系统不预先抽取「表头」行——数据无表头/表头不在首行时不会误判。
 *  focusSheets 之外的表只给首行结构提示；maxRows 控制每表展示行数（配合 sidecar 已取样的 rows 截断展示）。 */
export function formatWorkbookSample(snaps: WorkbookSnapshot[], hints?: SampleHints): string {
  const focus = new Set(hints?.focusSheets)
  // 展示行数默认对齐 DEFAULT_SAMPLE_ROWS（sidecar 取的是「表头+数据行」，不截断会多出一行）
  const maxRows = hints?.maxRows ?? DEFAULT_SAMPLE_ROWS
  const lines: string[] = []
  for (const s of snaps) {
    if (s.error) {
      lines.push(`工作表「${s.name}」: ${s.error}`)
      continue
    }
    const focused = focus.size === 0 || focus.has(s.name)
    lines.push(`工作表「${s.name}」共 ${s.rowCount} 行`)
    if (focused) {
      // 原始前 maxRows 行：行1（潜在表头）+ 后续数据行（sidecar columns=行1、rows=行2 起）
      const raw: unknown[][] = s.columns?.length ? [s.columns] : []
      raw.push(...(s.rows ?? []))
      const shown = raw.slice(0, maxRows)
      for (let i = 0; i < shown.length; i++) {
        const vals = (shown[i] ?? []).map((v) => (v === null || v === undefined || v === '' ? '' : String(v)))
        lines.push(`  行${i + 1}: [${vals.join(', ')}]`)
      }
      // rowCount 含表头行、shown 含行1（表头候选），口径一致：还有行未显示才提示省略
      if (s.rowCount > shown.length) lines.push('  （更多行已省略）')
    } else {
      // 未聚焦表：仅给首行（表头候选）作结构提示
      if (s.columns?.length) {
        const vals = s.columns.map((v) => (v === null || v === undefined || v === '' ? '' : String(v)))
        lines.push(`  行1: [${vals.join(', ')}]`)
      }
      lines.push(`  （未取样：你聚焦了其他表；需要本表时按表名读取）`)
    }
  }
  return lines.join('\n')
}
