/** 设计器的**撤销 / 重做**（2026-09-25 盘点后新增的一条能力：此前整个设计器没有撤销，
 *  误操作只能手动改回去）。
 *
 *  **一条状态原子**（`EditState` = 草稿 + 落点 + 两个栈 + 合并判据那两个数）：每一项改动都是
 *  `(上一份状态, 新文档) → 新状态` 的**纯函数**，调用方一个 `setState` 就完事。分开存
 *  「草稿」与「栈」的话，同一次事件里连着两次改动会读到**还没提交的那份草稿**——栈里那份
 *  与屏幕那份分家，而那是很难查的一类错（`update` 是设计器所有改动的唯一出口，见它的注释）。
 *
 *  **一步 = 一次改动**，只有一个例外（见 `mergeKey`）：连续在**同一个叶子**上打字合成一步。
 *
 *  **栈里存的是文档本身**，不是深拷贝：整棵树是不可变替换的（没改动的子树还是同一个对象），
 *  所以一步的代价只有真正改过的那几个对象。上限 `HISTORY_MAX` 步，超了丢最旧的。
 *
 *  **落点跟着走**（`pageId` / `compId`）：那是「这一步发生在哪儿」，不是「文档的一部分」。
 *  撤销时不把它带回去的话，撤掉一处改动之后屏幕上什么都没动，人会以为没生效——所以它进状态、
 *  也跟着栈走；而**它自己变了不算一步**（翻页、选卡走的是设计器自己那两个 `useState`，
 *  这里那份只在记步与撤销时对齐）。 */
import type { ReportDoc } from './office-client'

/** 一步：那一刻的文档 + 那一刻的落点（哪一页、选中哪张卡）。 */
export interface ReportStep {
  doc: ReportDoc
  pageId: string
  compId: string | null
}

export interface EditState {
  /** 屏幕上那份草稿（`ReportDesigner` 的 `draft` 就是它） */
  doc: ReportDoc
  pageId: string
  compId: string | null
  /** 撤销栈：**每一项是「那一步之前」的样子**，最后一项 = 上一步之前的模样 */
  past: ReportStep[]
  /** 重做栈：撤销时把当前这一步推进来 */
  future: ReportStep[]
  /** 上一次记录的时刻（毫秒），给 `mergeKey` 那个时间窗用 */
  at: number
  /** 上一次那一步改的是哪个叶子（空串 = 那次改动不可合并） */
  key: string
}

/** 最多记多少步。**不是礼仪性上限**：一步的代价随「这一次改了多少对象」走，而报表定义
 *  最大也就 12 页 × 40 组件，100 步的实际占用远小于一份载荷。 */
export const HISTORY_MAX = 100

/** 两次改动隔多久之内还算「同一次打字」。800ms 与系统那套双击间隔同量级：连着敲时每个字
 *  都落在这窗口里，而停顿一下再改就是新的一步。 */
export const MERGE_MS = 800

export function emptyEdit(doc: ReportDoc, pageId = '', compId: string | null = null): EditState {
  return { doc, pageId, compId, past: [], future: [], at: 0, key: '' }
}

export const canUndo = (s: EditState): boolean => s.past.length > 0
export const canRedo = (s: EditState): boolean => s.future.length > 0

/** 这一处改动**能不能与上一步合成一步**：返回可合并的叶子路径，不能合并时回空串。
 *
 *  判据两条，缺一不可：
 *  1. **只动了一个叶子**（两处以上 = 一次结构性改动：加删卡片、拖序、改源……各算一步）；
 *  2. **不是 `layout.*`**：拖动与缩放改的正是 `layout.x/y/w/h`——两个快速拖动合成一步会让人
 *     莫名其妙（「我拖了两次，怎么撤一下全回去了」）。打字改不到那几条路径，所以这一条
 *     **恰好**把「手感型操作」与「输入型操作」分开；时间窗那半条在 `recordEdit` 里判。
 *
 *  **为什么靠路径而不是靠「谁调的」**：`update` 的调用点有几十处（面板、画布、工具栏、
 *  运行时回来的改动……），逐个传「我这是打字」既改不完也会漏；而**改了哪条路径**是现成的、
 *  与调用方无关的事实。 */
export function mergeKey(prev: ReportDoc, next: ReportDoc): string {
  const paths = changedLeafPaths(prev, next, 2)
  if (paths.length !== 1) return ''
  const p = paths[0]
  return p.includes('.layout.') ? '' : p
}

/** 记一步：把**改之前**那份推进撤销栈，并清空重做栈（新的分支让「未来」作废）。
 *  **与上一步可合并时不推**——栈里那一项已经是「这一次打字之前」的模样了，只刷新时刻与叶子。
 *  文档没变（`next === s.doc`）时**原样返回同一个状态**：调用方那边 `setState` 会跳过重渲染。 */
export function recordEdit(
  s: EditState,
  next: ReportDoc,
  sel: { pageId: string; compId: string | null },
  now: number,
): EditState {
  if (next === s.doc) return s
  const key = mergeKey(s.doc, next)
  const merge = key !== '' && key === s.key && now - s.at < MERGE_MS
  const past = merge ? s.past : [before(s), ...s.past].slice(0, HISTORY_MAX)
  return { doc: next, pageId: sel.pageId, compId: sel.compId, past, future: merge ? s.future : [], at: now, key }
}

/** 撤销：把当前这一步推进重做栈，退回栈顶那一份（**连落点一起**）。
 *  **`at` 归零**：撤销之后的第一次改动绝不能与撤销前那一步合并（那是两步）。 */
export function undoEdit(s: EditState): EditState {
  if (!s.past.length) return s
  const [prev, ...rest] = s.past
  return {
    doc: prev.doc,
    pageId: prev.pageId,
    compId: prev.compId,
    past: rest,
    future: [before(s), ...s.future].slice(0, HISTORY_MAX),
    at: 0,
    key: '',
  }
}

export function redoEdit(s: EditState): EditState {
  if (!s.future.length) return s
  const [next, ...rest] = s.future
  return {
    doc: next.doc,
    pageId: next.pageId,
    compId: next.compId,
    past: [before(s), ...s.past].slice(0, HISTORY_MAX),
    future: rest,
    at: 0,
    key: '',
  }
}

function before(s: EditState): ReportStep {
  return { doc: s.doc, pageId: s.pageId, compId: s.compId }
}

/** 两份文档**改动了哪几个叶子**（最多收 `limit` 个就停）。
 *
 *  路径形态与 `report-design.collectFieldPaths` 一致（`pages[0].components[2].layout.x`）。
 *  数组按**下标**比：设计器里的增删本来就发生在数组中间（加卡、删页、拖序），按下标比对
 *  「一处增删」会报成一串改动——那正好是我们要的（结构性改动各算一步）。
 *
 *  **提前收手**：只关心「是不是恰好一个」，所以数到 `limit` 就返回（`mergeKey` 传 2）。
 *  `$` 是兜底路径（整棵树换了个类型这种情形），它不含 `.layout.`、也不会等于任何真实路径，
 *  所以照常走「不可合并」那一支。 */
export function changedLeafPaths(a: unknown, b: unknown, limit = 2): string[] {
  const out: string[] = []
  walk(a, b, '', out, limit)
  return out
}

function walk(a: unknown, b: unknown, path: string, out: string[], limit: number): void {
  if (out.length >= limit || a === b) return
  const aObj = isObj(a)
  const bObj = isObj(b)
  // 一边是叶子一边不是（或两个不同的叶子）都算**这一个**路径变了
  if (!aObj || !bObj) {
    out.push(path || '$')
    return
  }
  const aArr = Array.isArray(a)
  const bArr = Array.isArray(b)
  if (aArr || bArr) {
    if (!aArr || !bArr || a.length !== b.length) {
      out.push(path || '$')
      return
    }
    for (let i = 0; i < a.length && out.length < limit; i += 1) walk(a[i], b[i], `${path}[${i}]`, out, limit)
    return
  }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (out.length >= limit) return
    const has = Object.prototype.hasOwnProperty.call(a, k) && Object.prototype.hasOwnProperty.call(b, k)
    const p = path ? `${path}.${k}` : k
    if (!has) {
      out.push(p)
      continue
    }
    walk(a[k], b[k], p, out, limit)
  }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}
