/** 报表修订（V2「组件级 AI 编辑」）的纯计算部分：把 LLM 给的**补丁**合并进基准 Report JSON。
 *
 *  为什么是补丁而不是「让模型重发整份报表」：设计稿 §18 把「字段重映射静默改错」列为这类系统
 *  最难也最危险的一类 bug——整份重发时，用户没提到的那二十个组件全靠提示词约束「别动」，
 *  模型抄错一个列名，屏幕上的数字就悄悄变了，没人看得出来。补丁式把这件事从「靠提示词约束」
 *  变成「结构上不可能」：合并只碰 patches 里点名的组件，其余对象**按引用原样带过去**。
 *  顺带还便宜——输出是一个组件而不是一整份报表。
 *
 *  单独成模块是为了能被 vitest 直接测（本仓没有 jsdom，组件测不了、纯函数测得了）。
 *
 *  边界（与 sidecar 的分工，别在这里长第二套）：这里只做**引用完整性**——未知 id / 未知页 /
 *  id 重名 / 形状不对。范围、类型枚举、query 字段、行数上限、页数一律仍由
 *  `report_schema.validate` 报（它一次报全部错，见 §7 校验器）——**组件总数那条上限 2026-09-26
 *  删了**（画布不限制高度、也不限制组件数，见 `REPORT-DRILL-MODES-PLAN.md` 第 142 条）。
 *  重复实现第二套只会两边打架。
 */
import type { ReportComponent, ReportDoc, ReportFilter, ReportPage } from './office-client'

/** 补丁只作用于「页 / 组件」粒度，不做通用 JSON Patch（无 move/copy/test，也不做数组元素级补丁） */
export type ReportPatch =
  /** 顶层键浅合并；`null` 值表示删掉那个键。改 layout 要给全 x/y/w/h（对象整体替换） */
  | { op: 'set'; id: string; fields: Record<string, unknown> }
  /** 往该页末尾加一个**完整**组件 */
  | { op: 'add'; page: string; component: unknown }
  | { op: 'remove'; id: string }

export interface ReportPatchResult {
  doc: ReportDoc
  /** 实际做了什么，短标签形式（进工具结果回传 LLM，让它知道补丁生效了） */
  applied: string[]
}

/** 取值失败一律返回它；**有错就不做任何改动**——半改一半比不改更难排查，也让模型的重试没有清晰起点 */
export interface ReportPatchErrors {
  errors: string[]
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** id 清单：**页 id 与组件 id 共用一个命名空间**（report_schema 的 seen_ids 也是这么去重的） */
function idInventory(pages: ReportPage[]): { components: string[]; pages: string[] } {
  return {
    components: pages.flatMap((p) => (p.components ?? []).map((c) => c.id)),
    pages: pages.map((p) => p.id),
  }
}

/** `doc.filters` 里 `control === 'dateRange'` 那几条的 id。
 *
 *  判据与 `$SC/report_schema.py` 的 `_date_range_filters`(:1658) **逐字同形**——那边是 Python、
 *  跑在另一个进程里，只能各写一份；但「几条算够」这个数**只有一处判**（下面那个 `=== 1`），
 *  别在这里也长出第二种说法。 */
function dateRangeFilterIds(filters: ReportFilter[] | undefined): string[] {
  return (filters ?? []).filter((f) => f && f.control === 'dateRange').map((f) => f.id)
}

/** 点名一张卡片：id 是补丁里的地址，括号里给一眼能认出的东西（类型 + 指标名）。 */
function cardName(c: ReportComponent): string {
  const q = c.data?.query as { dimensions?: unknown[]; measures?: unknown[] } | undefined
  const strs = (v: unknown[] | undefined) => (v ?? []).filter((x): x is string => typeof x === 'string')
  const bits = [...strs(q?.measures).slice(0, 2), ...strs(q?.dimensions).slice(0, 1)]
  return bits.length ? `${c.id}（${c.type}·${bits.join('/')}）` : `${c.id}（${c.type}）`
}

/** 用的是**同期对照**（`compare.baseline.kind === 'period'`）却拿不到时间轴的那几张卡。
 *
 *  同一条判据套在补丁**前后**两份文档上：前一份命中 = 这份报表本来就不合法（不归补丁层管，
 *  见下面那段注释）；后一份命中、前一份没命中 = **这次编辑把它弄成非法态了**，那才是要拒的。 */
function periodCompareNeedsRange(pages: ReportPage[], filters: ReportFilter[] | undefined): string[] {
  if (dateRangeFilterIds(filters).length === 1) return []
  const out: string[] = []
  for (const p of pages) {
    for (const c of p.components ?? []) {
      if (c.compare?.baseline?.kind === 'period') out.push(cardName(c))
    }
  }
  return out
}

/** 补丁**写不动 `children`**（D3.8）：谁是谁的子卡只由设计器按拖放定，`set.fields` 与
 *  `add.component` 里的 `children` 一律**忽略**（不是拒），并回一条「忽略」让模型知道。
 *
 *  **为什么只能在写侧堵死**：`children` 一出现，那几个组件的 `layout` 就从**页坐标**变成
 *  **相对父内容区**的坐标（D3 的 §3.2）。模型手里那份基准若已经带着 `children`，它照抄回来的
 *  相对坐标是对的；可它**算**出来的坐标是按提示词里那套 12 列页栅格算的页坐标——两种写法在屏幕上
 *  差着一整个窗口的偏移，而 §5 的双向校验**判不出来**（子卡确实落在内容区里，正反两条同时成立，
 *  见 D3.3 落地块第 6 条）。也就是说这是一类**没有报错兜底**的静默错位，提示词劝不住的时候就只剩
 *  这一处能拦。
 *
 *  **为什么是忽略而不是拒**：模型把基准里的 `children` 原样抄回来是最常见的形态（提示词里说了
 *  「别自己增删」，它照做），拒掉会把这一笔本来合法的编辑（改个标题、换个图型）整批作废；而真想
 *  「把这张卡放进那个窗口」的补丁，忽略之后那张卡落在页上、几何归属照旧成立——返工一次的成本，
 *  比写错坐标（没人看得出来）和整笔作废（白烧一轮）都低。 */
const CHILDREN_KEY = 'children'

/** 合并补丁。返回新 doc（不改入参）；任何一处不合法就把**全部**错误一次还给调用方。 */
export function applyReportPatches(
  base: ReportDoc,
  patches: unknown,
  meta?: { name?: unknown } | null,
): ReportPatchResult | ReportPatchErrors {
  if (!Array.isArray(patches) || !patches.length) {
    return { errors: ['patches：至少要给一个补丁（set 改组件 / add 加组件 / remove 删组件）'] }
  }

  const errors: string[] = []
  const applied: string[] = []
  /** 补丁里写了、被忽略掉的 `children`（组件 id）：只在末尾回一句，不打断这一笔 */
  const droppedChildren: string[] = []
  const pages: ReportPage[] = [...(base.pages ?? [])]
  // 已被复制过的页下标：copy-on-write——没碰过的页（含其 components 数组）保持原引用原样带过去
  const cloned = new Set<number>()
  const mutablePage = (i: number): ReportPage => {
    if (!cloned.has(i)) {
      pages[i] = { ...pages[i], components: [...(pages[i].components ?? [])] }
      cloned.add(i)
    }
    return pages[i]
  }
  const pageIndexOf = (id: string) => pages.findIndex((p) => p.id === id)
  const findComponent = (id: string): { page: number; index: number } | undefined => {
    for (let i = 0; i < pages.length; i += 1) {
      const j = (pages[i].components ?? []).findIndex((c) => c.id === id)
      if (j >= 0) return { page: i, index: j }
    }
    return undefined
  }
  const taken = (): Set<string> =>
    new Set([...idInventory(pages).pages, ...idInventory(pages).components])

  patches.forEach((raw, n) => {
    const at = `patches[${n}]`
    if (!isObj(raw)) {
      errors.push(`${at}：补丁要写对象`)
      return
    }
    const op = raw.op
    if (op === 'set') {
      const id = typeof raw.id === 'string' ? raw.id.trim() : ''
      if (!id) {
        errors.push(`${at}.id：要写组件 id`)
        return
      }
      const hit = findComponent(id)
      if (!hit) {
        const inv = idInventory(pages)
        errors.push(`${at}.id：找不到组件「${id}」（现有组件：${inv.components.join('/') || '（无）'}）`)
        return
      }
      if (!isObj(raw.fields)) {
        errors.push(`${at}.fields：要写对象（如 {"chart":{"type":"pie"}}；值为 null 表示删掉那个键）`)
        return
      }
      const fields = raw.fields
      if (fields.id !== undefined && fields.id !== id) {
        errors.push(`${at}.fields.id：组件 id 不能改（要「${id}」，给了「${JSON.stringify(fields.id)}」）`)
        return
      }
      const before = pages[hit.page].components[hit.index] as unknown as Record<string, unknown>
      const next: Record<string, unknown> = { ...before }
      let changed = false
      for (const [k, v] of Object.entries(fields)) {
        // `children` 由拖放定，补丁写不动（见 `CHILDREN_KEY` 上面那段）：忽略，但要回一句
        if (k === CHILDREN_KEY) {
          droppedChildren.push(id)
          continue
        }
        // null = 删键：换组件类型时会留下上一种类型才有的键（如 text 上的 chart），得让模型能清掉
        if (v === null) {
          if (k in next) {
            delete next[k]
            changed = true
          }
        } else if (!Object.is(next[k], v)) {
          next[k] = v
          changed = true
        }
      }
      // 写了等于没写就不算一笔：否则模型给个空 fields 也能骗到「已生效」，白烧一轮还不知道
      if (changed) {
        mutablePage(hit.page).components[hit.index] = next as unknown as ReportComponent
        applied.push(`set ${id}`)
      }
      return
    }
    if (op === 'add') {
      const pageId = typeof raw.page === 'string' ? raw.page.trim() : ''
      const pi = pageId ? pageIndexOf(pageId) : -1
      if (pi < 0) {
        errors.push(`${at}.page：找不到页「${pageId}」（现有页：${idInventory(pages).pages.join('/') || '（无）'}）`)
        return
      }
      if (!isObj(raw.component)) {
        errors.push(`${at}.component：要写一个完整的组件对象（含非空 id）`)
        return
      }
      const cid = typeof raw.component.id === 'string' ? raw.component.id.trim() : ''
      if (!cid) {
        errors.push(`${at}.component.id：组件要写非空 id`)
        return
      }
      if (taken().has(cid)) {
        errors.push(`${at}.component.id：id「${cid}」已被占用（页 id 与组件 id 共用一个命名空间，一个报表内不许重名）`)
        return
      }
      const added = { ...raw.component } as Record<string, unknown>
      if (CHILDREN_KEY in added) {
        delete added[CHILDREN_KEY]
        droppedChildren.push(cid)
      }
      mutablePage(pi).components.push(added as unknown as ReportComponent)
      applied.push(`add ${cid} → ${pageId}`)
      return
    }
    if (op === 'remove') {
      const id = typeof raw.id === 'string' ? raw.id.trim() : ''
      if (!id) {
        errors.push(`${at}.id：要写组件 id`)
        return
      }
      const hit = findComponent(id)
      if (!hit) {
        const inv = idInventory(pages)
        errors.push(`${at}.id：找不到组件「${id}」（现有组件：${inv.components.join('/') || '（无）'}）`)
        return
      }
      mutablePage(hit.page).components.splice(hit.index, 1)
      applied.push(`remove ${id}`)
      return
    }
    errors.push(`${at}.op：不支持的补丁类型「${String(op)}」（只有 set / add / remove）`)
  })

  // 补丁里写了 `children` 的那些：忽略掉之后**回一句**，否则模型会以为自己真的重挂上了
  if (droppedChildren.length) {
    applied.push(`${CHILDREN_KEY} 忽略（${droppedChildren.join('/')}）：子卡只由设计器按拖放定`)
  }

  // 报表改名（可选）。不加也不动——改名会让 land() 落成新文件名，旧文件留在树里，是非必要副作用。
  let report = base.report
  const newName = meta && typeof meta.name === 'string' ? meta.name.trim() : ''
  if (newName && newName !== report?.name) {
    report = { ...report, name: newName }
    applied.push(`name → ${newName}`)
  }

  // 跨卡片规则：**同期对照要一条日期区间筛选器当时间轴**（`ReportBaseline` 的 `period` 那一段、
  // sidecar 的 `COMPARE_NEEDS_RANGE`(:1817) 说的是同一件事）。
  //
  // 与 sidecar 那条是**同一条判据、两个问题**：那边问「这份定义非法吗」（终局，落盘那一关），
  // 这里问「**你这次编辑**把它弄成非法态了吗」（中间态）。所以只在「前合法 → 后非法」时拦：
  // 本来就不合法的基准文档（手工改坏的）交给 schema 报——补丁层再拦一次的话，模型连改个标题
  // 都做不了，而它手里**没有**能把这份文档改回合法的工具（下一条）。
  //
  // 为什么这条必须长在补丁层：步骤是**原子**的，读者看到的只有「改完」或「没改」两态。补丁层
  // 不拦的话这一笔会落盘成一份非法定义（`reportSave` 再拒），而模型在修订轮里**只能**用
  // `update_report`——`doc.filters` 它够不着（三种 op 全都只认组件，见文件头那句边界）。
  // 于是它拿着 `COMPARE_NEEDS_RANGE` 反复重试同一份补丁，把一轮预算烧在一件做不到的事上。
  // 所以报错里要**连出路一起给**：改回 const/measure，或者让用户去设计器加那条筛选栏。
  //
  // `errors` 非空时不查：那种补丁压根不会生效（见文件头「有错就不做任何改动」），而 `pages`
  // 此刻是**半应用**的状态——照它报出来的问题描述的是一份永远不会存在的文档。
  if (!errors.length) {
    const had = periodCompareNeedsRange(base.pages ?? [], base.filters)
    const has = periodCompareNeedsRange(pages, base.filters)
    if (!had.length && has.length) {
      const ids = dateRangeFilterIds(base.filters)
      errors.push(
        `patches：${has.join('、')} 用的是同期对照（compare.baseline.kind:"period"），` +
          '它要拿报表级 filters 里**恰好一条** control:"dateRange" 的筛选器当时间轴，' +
          `而这份报表里有 ${ids.length} 条${ids.length ? `（${ids.join('/')}）` : '（一条都没有）'}。` +
          '补丁改不了报表级的 filters——set/add/remove 三种操作全都只认组件，' +
          '所以别想着「下一步再补一条筛选器」：要么把那几张卡改回 kind 为 const 或 measure，' +
          '要么整份补丁作废，并在回复里告诉用户「筛选栏只能在设计器里加」。',
      )
    }
  }

  if (errors.length) return { errors }
  if (!applied.length) {
    return { errors: ['patches：没有任何一处生效（补丁内容与现状一致），请说明要改成什么'] }
  }
  return { doc: { ...base, report, pages }, applied }
}
