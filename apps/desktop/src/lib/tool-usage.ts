/**
 * 工具箱的**「常用」**：本地记每支工具用过几次，列表页按次数取前 5 支。
 *
 * 三条口径（2026-10-04 用户拍板「按使用次数自动排」）：
 *  1. **只落本机**（localStorage）：它就是"这台机器上你常点哪几支"，不上云、不跟项目走、
 *     也不进任何接口——换个账号/换台机器就是另一份。
 *  2. **没数据不空着**：一支都没用过时回落一组内置的热门（见 `FALLBACK_COMMON`），
 *     免得新装用户看到一个空区块——那比没有这块还难看。
 *  3. **恒 5 支**：用过的排前面，不够 5 支用内置热门补齐（已在列的不重复）。
 *
 * ⚠️ 这是个**叶子模块**：只碰 localStorage，不引 client-api / i18n——`ToolPage` 要在
 * 点击那一刻调它，卷进别的东西会把 i18n 那条链又拖回来。
 */

/** localStorage 键。**别改名**：改了等于把用户攒的常用记录清零 */
const KEY = 'gongweidazi_tool_usage'

/** 常用区显示几支（用户口径：5） */
export const COMMON_LIMIT = 5

/** 没用过任何工具时的兜底热门——**跨组挑的**（pdf×2 / image×2 / sheet×1），
 *  顺带让用户一眼看到工具箱不止一个族。 */
export const FALLBACK_COMMON = ['pdf-merge', 'pdf-split', 'images-to-pdf', 'image-compress', 'xlsx-to-csv']

/** 读原始计数表；坏数据/不可用（隐私模式）一律当空表，绝不抛 */
function read(): Record<string, number> {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const n = Number(v)
      if (k && Number.isFinite(n) && n > 0) out[k] = n
    }
    return out
  } catch {
    return {}
  }
}

/** **记一次使用**。在"点了开始、真去跑"那一刻调（不是打开工具页就算）——
 *  打开看一眼不算常用，跑过才算。写失败（配额/隐私模式）静默吞：记不上不该拦住干活。 */
export function bumpToolUsage(id: string): void {
  if (!id) return
  try {
    const table = read()
    table[id] = (table[id] ?? 0) + 1
    localStorage.setItem(KEY, JSON.stringify(table))
  } catch {
    /* 记不上就记不上 */
  }
}

/**
 * 常用工具 id（最多 `limit` 支）。排序：**次数多的在前**；次数相同按首次出现的先后
 * （Object 的插入序＝第一次用它的顺序）——这样"今天刚开始用的"不会因为同分而乱跳。
 * 不足 `limit` 时用内置热门补齐（`valid` 里没有的 id 不补，比如工具被下架了）。
 */
export function commonToolIds(valid?: readonly string[], limit: number = COMMON_LIMIT): string[] {
  const ok = (id: string) => !valid || valid.includes(id)
  const table = read()
  const ranked = Object.entries(table)
    .filter(([id]) => ok(id))
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id)
  const out = ranked.slice(0, limit)
  for (const id of FALLBACK_COMMON) {
    if (out.length >= limit) break
    if (ok(id) && !out.includes(id)) out.push(id)
  }
  return out
}
