/** 报表级筛选栏的**纯函数**部分：编译、初值、增删。
 *
 *  与 `report-design.ts` 的分工：那边管页与组件（文档的结构），这边只管 `doc.filters` 那一块，
 *  以及它到 Query DSL 条件的翻译。翻译放进纯函数才测得了——而「选中的值有没有真的变成条件」
 *  正是这个功能唯一会静默出错的地方（错一个字段名就是一张永远筛不出东西的报表）。
 *
 *  **只编译不做解析**：这里不判断 `field` 是不是合法维度（那是 sidecar `_validate_filter_field`
 *  的事，也只有它拿得到语义层），也不拼 SQL。写出去的就是 `data.query.filters` 那套形状。
 */
import type { DatasetQuerySpec, HavingOp, ReportAlign, ReportComponent, ReportDoc, ReportFilter, ReportVAlign } from './office-client'
import { firstFree } from './report-design'

/** 筛选器能取的原始值。字典里的值就是这么几类（sidecar 的 `_jsonable` 之后）。 */
export type FilterValue = string | number | boolean | null

/** 一条筛选器在运行态的当前选择。`undefined` = 没选 = **全部**（不筛），
 *  也就是「不往 query 里加条件」。多选恰好用空数组表达同一件事——两种控件在这里对齐了。 */
export type FilterSelection = FilterValue | FilterValue[] | undefined

/** 筛选栏的整个运行态：筛选器 id → 当前选择。**按 id 存而不是按下标**——
 *  设计器里删掉中间一条，下标会整体前移，选择就会串到别人的字段上去。 */
export type FilterState = Record<string, FilterSelection>

/** 与 `report_schema.MAX_REPORT_FILTERS` 同值（超了由 reportSave 报 TOO_MANY_FILTERS，这里先挡一道）。 */
export const MAX_REPORT_FILTERS = 20

/** `number` 那一档缺省的比较算子（「只看不低于这个数的」）。**与 `measureHavingOf` 里那个
 *  兜底是同一个值**——那一份要能整段内联进产物、引不了这个常量，两处各写一份，改一处要连
 *  那一处一起改（写错的表现是「面板上印着 ≥、产物里按 > 筛」，一个字的差别、看得见的错）。 */
export const DEFAULT_FILTER_OP: HavingOp = '>='

/** 这一条筛选器此刻按哪个算子比（`number` 那一档用；其余档没有这个概念，回缺省值不影响谁）。 */
export const filterOpOf = (f: ReportFilter): HavingOp => f.op ?? DEFAULT_FILTER_OP

/** 六个算子的**符号**（`>=` → `≥`）。三处共用同一份：设计器那排 radio 的文字、产物控件框里
 *  那一枚前缀、以及 `{筛选条件}` 那句插值。符号是语言无关的，所以它**不进 i18n**——但那三处
 *  各写一份的话，面板上印 `≥`、产物里筛 `>`，一个字的差别、看得见的错。
 *
 *  `!=` 用 `≠`（而不是 `!=`）：它是**印在框里的一个字符**，两个 ASCII 字符挤在里面会被当成
 *  输入框自己的文本看。 */
export const HAVING_OP_GLYPH: Record<HavingOp, string> = {
  '=': '=',
  '!=': '≠',
  '>': '>',
  '>=': '≥',
  '<': '<',
  '<=': '≤',
}

/** 六个算子的**站队顺序**（作者那排 radio 就照这个次序摆）：等 → 不等 → 大 → 小。
 *  **与 `report_schema.HAVING_OPS` 同序同集**（那边只校验、不看次序，这条次序只为给人读）。 */
export const HAVING_OPS: readonly HavingOp[] = ['=', '!=', '>', '>=', '<', '<=']

/** 算子 → **i18n 键尾**（`ai.report.filter.op_eq` 这种）。符号本身进不了键名（`>=` 里有 `=`），
 *  而六个算子的**人话**（「大于等于」/ "greater or equal"）是要翻译的——所以键尾另起一套短名，
 *  与 `report_schema.HAVING_OPS` 一一对应。漏一个的表现是面板上那一行印出裸键。 */
export const HAVING_OP_KEY: Record<HavingOp, string> = {
  '=': 'eq',
  '!=': 'ne',
  '>': 'gt',
  '>=': 'ge',
  '<': 'lt',
  '<=': 'le',
}

/** 与 `query_dsl.MAX_IN_VALUES` 同值：多选编译出去的 `in` 最多带这么多值。
 *  两处用途：去重取候选值时的查询上限，以及多选超过它时该提示的阈值。 */
export const MAX_IN_VALUES = 1000

/** 新筛选器的 id：`f_1` 起，取现有最大数字后缀 + 1（与 `report-design.nextId` 同一套规则，
 *  但那是组件 id 的，前缀不同，不共用函数）。 */
export function nextFilterId(filters: readonly ReportFilter[] | undefined): string {
  let max = 0
  const re = /^f_(\d+)$/
  for (const f of filters ?? []) {
    const m = re.exec(f.id)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `f_${max + 1}`
}

/** 新加的筛选器：落在**第一个还没被别的筛选器用掉的**维度上，标签就用那个维度的名字。
 *
 *  给个真字段而不是留空：留空的话 sidecar 会报 `FILTER_NOT_FILTERABLE`（field 不是串或解析不到），
 *  用户加的当下就存不下去。默认单选——它是最不容易理解错的控件，「全部」也只要清一下。
 *  一个维度都没有（没选源、或语义层没识别出维度）时返回 null，调用方据此把入口置灰。
 *
 *  与右栏那颗列下拉同一条规则（那边是 `unusedValues`）：两行筛选器绑同一列，在栏里就是两个**一模一样
 *  的下拉**，拨哪个都改同一个字段的条件。维度写满了（筛选器比维度还多）就退回第一个维度——此时没有
 *  「不重复」的选择可给，而**拦着不让加**比加一条要改字段的更糟：加了当场就能改。 */
export function newReportFilter(filters: readonly ReportFilter[] | undefined, dimensions: readonly string[]): ReportFilter | null {
  const field = firstFree(dimensions, (filters ?? []).map((f) => f.field)) || dimensions[0]
  if (!field) return null
  return { id: nextFilterId(filters), label: field, field, control: 'select' }
}

/** 改筛选栏那串定义（增删改都走它，是它的**唯一**出口）。
 *
 *  **删空就删键**，不留一个 `[]`：`[]` 在协议里是合法值，但存量报表本来就没有这个键，
 *  删键能让「加一条筛选器又删掉」之后回到与原来**逐字节相同**的 JSON——`docDirty` 也就
 *  不会因为一次「加了又删」把报表标成有改动。 */
export function setFilters(doc: ReportDoc, filters: ReportFilter[]): ReportDoc {
  if (filters.length) return { ...doc, filters }
  const next = { ...doc }
  delete next.filters
  return next
}

/** 把任意形状的选择收成这个控件该有的那一种：多选收到裸值就包成单元素数组，单选收到数组就取第一个。
 *
 *  这不是「宽容」，是因为**控件类型在筛选栏里是能改的**（select ↔ multi ↔ date ↔ dateRange）。
 *  改的那一刻 state 里还留着旧形状的值，收一下就是「你原来选的那个值现在成了唯一选中项」；
 *  直接丢掉则等于改一个控件顺手把筛选悄悄清了——正是这个模块要防的那种静默。
 *  `default`（文档里来的）与 state（界面上来的）都走这里，两处的收法就不会分家。
 *
 *  日期那两种与下拉同构（`date` 收成单个、`dateRange` 收成长度 ≤ 2 的数组），**不需要另立一支**
 *  ——范围是「最多两个值」的多选，`["2024-03-01"]` 就是「只设了下界」，那是常态。
 *
 *  `number` 收成**一个数**（不是数组）：读者在输入框里敲出来的那个数。空串 / 空数组 / 非数
 *  一律收成 `undefined`（= 全部 = 不筛）——「框里空着」与「没选」是同一个态，产物那边
 *  `syncBar` 据此把框擦空、`measureHavingOf` 据此不发那条 `having`。
 *  **`0` 是一个真取值**（「只看不低于 0 的」），不许被当成空——判空那条 `isNoSelection` 只认
 *  `undefined`/`null`/空串，正是为了这一条。 */
export function coerceSelection(control: ReportFilter['control'], raw: unknown): FilterSelection {
  if (control === 'multi') {
    if (raw === undefined || raw === null) return []
    return (Array.isArray(raw) ? raw : [raw]) as FilterValue[]
  }
  if (control === 'dateRange') {
    if (raw === undefined || raw === null) return []
    const vals = (Array.isArray(raw) ? raw : [raw]) as FilterValue[]
    return vals.slice(0, 2)
  }
  if (control === 'number') {
    const v = Array.isArray(raw) ? raw[0] : raw
    if (v === undefined || v === null || v === '') return undefined
    const n = typeof v === 'number' ? v : Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  if (Array.isArray(raw)) return (raw.length ? raw[0] : undefined) as FilterValue
  return raw as FilterSelection
}

/** 这个选择算「没选」吗。`undefined` / `null` / 空串 / 空数组都是——也就是**全部**，不往 query 里
 *  加条件。`compileFilters` 那条判空、面板里「默认值空了就把键删掉」那条，用的是同一件事；
 *  分两处各写一遍的话，界面上显示「全部」而 query 里挂着条件（或反过来）迟早会发生。
 *
 *  **只认空数组，不认 `['']`**：空串在字典里可能是个**真取值**（某列真有若干空单元格），
 *  把它一并算成「全部」会让「筛出这一列的空值」变成「什么都不筛」。日期范围那两种全空的情形
 *  （`['','']`）由 `compileFilters` 与产物 runtime 各自按控件类型处理——它们的空值语义是
 *  「这一端不设限」，那是范围独有的，不该反过来改写所有控件共用的这条判据。 */
export function isNoSelection(sel: FilterSelection): boolean {
  if (sel === undefined || sel === null || sel === '') return true
  return Array.isArray(sel) && !sel.length
}

/** 从运行态里摘掉一条。**删键而不是写 `undefined`**：`initialFilterState` 的规矩就是「没有选择
 *  的项不写进 state」，两处保持同一形状，`JSON.stringify` 之后也干净。 */
function forgetSelection(state: FilterState, id: string): FilterState {
  if (!(id in state)) return state
  const next = { ...state }
  delete next[id]
  return next
}

/** 改一条筛选器的**字段**。运行态选择与 `default` **都要清掉**。
 *
 *  取值是跟着字段走的——留着等于拿「地区=华东」去筛品类，数字会莫名其妙地变成空，而界面上
 *  看不出任何异常。`default` 与运行态是同一件事的两个时刻（打开这份报表时 vs 现在），只清一个，
 *  下次打开又会拿一个属于旧字段的值去预选。
 *
 *  标签若还等于旧字段（`newReportFilter` 建出来的就是这样，用户往往不另起名），一并跟着换——
 *  不然屏幕上会出现「筛选器写着『区域』、筛的却是『月份』」这种看不出错的错。
 *
 *  清除一律走**删键**：`default: undefined` 会以 `null` 落进 JSON，而「没有 `default`」与
 *  「`default` 是 null」在协议里是两种东西。 */
export function changeFilterField(
  filters: readonly ReportFilter[],
  id: string,
  field: string,
  state: FilterState,
): { filters: ReportFilter[]; state: FilterState } {
  return {
    filters: filters.map((f) => {
      if (f.id !== id) return f
      const next: ReportFilter = { ...f, field }
      if (f.label === f.field) next.label = field
      delete next.default
      return next
    }),
    state: forgetSelection(state, id),
  }
}

/** 控件分**三族**：**下拉类**（`select`/`multi`）比的是字典里的取值，**日期类**（`date`/
 *  `dateRange`）比的是日期串，**指标类**（`number`）比的是**聚合之后的数**。同族内换控件只是
 *  形状变了，跨族则是「这个值是另一套东西」——前两族之间如此，与第三族之间更是：一个数是
 *  维度取值表里根本不存在的东西。 */
function familyOf(control: ReportFilter['control']): 'dict' | 'date' | 'num' {
  if (control === 'number') return 'num'
  return control === 'date' || control === 'dateRange' ? 'date' : 'dict'
}

/** 改**控件类型**。同族换（单选 ↔ 多选 ↔ 日期 ↔ 范围）时选择**留着**，由 `coerceSelection` 收成
 *  新控件该有的形状——改的那一刻 state 里还留着旧形状的值，收一下就是「你原来选的那个值现在成了
 *  唯一选中项」；直接丢掉等于改一个控件顺手把筛选悄悄清了，那是用户没做的决定。
 *
 *  **跨族换（下拉 ↔ 日期）一律清掉**，`default` 与运行态都清。留着的旧值在新族里不是「形状不对」
 *  而是「根本不是那个东西」：`'华东'` 收进 `dateRange` 成 `['华东']`，编译出来是
 *  `>= '华东'`，sidecar 拿 `_RANGE_OPS` 一查就报（`OP_TYPE_MISMATCH`）——**整份报表存不下去**，
 *  而屏幕上看不出任何异常（面板里那颗日期控件只是空着）。`_validate_filter_default` 拦不住它
 *  （它只看形状，`['华东']` 是合法形状）。
 *
 *  `default` 走**同一遍**收法：它在界面上渲染时本来就会被 `coerceSelection` 收，但存下去的仍是
 *  旧形状（单选那个串落在多选上），下次打开这份报表就从一颗不合形状的值起手。 */
export function changeFilterControl(
  filters: readonly ReportFilter[],
  id: string,
  control: ReportFilter['control'],
  state: FilterState,
): { filters: ReportFilter[]; state: FilterState } {
  const prev = filters.find((f) => f.id === id)
  const crossFamily = !!prev && familyOf(prev.control) !== familyOf(control)
  return {
    filters: filters.map((f) => {
      if (f.id !== id) return f
      const next: ReportFilter = { ...f, control }
      if (crossFamily || next.default === undefined) {
        delete next.default
        return next
      }
      const coerced = coerceSelection(control, next.default)
      if (isNoSelection(coerced)) delete next.default
      else next.default = coerced as string | string[] | number
      return next
    }),
    state:
      crossFamily || !(id in state)
        ? forgetSelection(state, id)
        : { ...state, [id]: coerceSelection(control, state[id]) },
  }
}

/** 删一条筛选器：定义与运行态**一起摘**。
 *
 *  只摘定义的话，运行态里那个键会一直留着。按定义遍历的 `compileFilters` 眼下不会算错，
 *  但 id 是「现有最大后缀 + 1」——删掉 `f_3` 再加一条又生出一个 `f_3`，它会拿上一条的旧选择起手。 */
export function removeFilter(
  filters: readonly ReportFilter[],
  id: string,
  state: FilterState,
): { filters: ReportFilter[]; state: FilterState } {
  return { filters: filters.filter((f) => f.id !== id), state: forgetSelection(state, id) }
}

/** 从文档里的 `default` 铺出运行态初值。缺省项**不写进 state**（那与「用户清了它」是同一态），
 *  于是「打开就是全部」不需要额外分支。 */
export function initialFilterState(filters: readonly ReportFilter[] | undefined): FilterState {
  const state: FilterState = {}
  for (const f of filters ?? []) {
    if (f.default === undefined) continue
    state[f.id] = coerceSelection(f.control, f.default)
  }
  return state
}

/** 把当前选择编译成 query 条件。**「全部」= 不加条件**，不是「加一条匹配所有的条件」——
 *  后者在 SQL 里能过，但会让 cube 的筛选列在导出后多一次无意义的扫描。
 *
 *  算子按控件走，三种：单选 `=`、多选 `in`（`MAX_IN_VALUES = 1000` 条上限由 sidecar 把守）、
 *  日期两种 `between` / `>=` / `<=`（按开口情况选一个，只填一端是常态；单日期就是两端同一个值）。
 *  日期那支**不再要求字段是原生日期列**：`filter_term` 现在认「值长得像日期」的文本列（看值
 *  不看列名），也认控件类型这个显式声明，两条都比从前松（从前配到字符串列上会在保存时被拒）。
 *  数值列上范围照样可用——那边走的是 DuckDB 的数值比，与日期这条没关系。
 *
 *  **与 `report_cube._compiled_filters` 逐字同规则**：那份要拿默认值跑一遍真 SQL 与 cube 的
 *  归并结果对账，对不上就拒绝保存，所以两边编出来的条件必须一样。
 *
 *  **`number` 那一档一律不在这里编**：它比的是**聚合之后**的数（`query.having`），而这一份
 *  编出来的是 `WHERE`（聚合之前筛行）——两件事，放一起就是把「销售额 > 100 万」翻译成
 *  「订单金额 > 100 万」。指标那条走 `measureHavingOf`（`report-dataset`），它在归并层执行。
 *  两支分开还有一条好处：`_compiled_filters` 那条对账路仍然只认维度条件，指标阈值**天然
 *  进不去**，所以它一个字节都不影响物化、对账与 cube 的既有口径。 */
export function compileFilters(
  filters: readonly ReportFilter[] | undefined,
  state: FilterState,
): NonNullable<DatasetQuerySpec['filters']> {
  const out: NonNullable<DatasetQuerySpec['filters']> = []
  for (const f of filters ?? []) {
    if (f.control === 'number') continue
    const sel = coerceSelection(f.control, state[f.id])
    // 空串也算「全部」：单选的「全部」在界面上是清空（`undefined`），但存成 `''` 的默认值
    // 在语义上同样是「没选」，两面各认一次比让它去匹配一个空串强。多选那支的空数组同理。
    if (isNoSelection(sel)) continue
    // **控件类型跟着条件一起走**。`filter_term` 靠它判「这一列按不按日期比」——`date` 控件明确
    // 声明了「这列是日期」，于是一列值长得不像日期的文本（`24/3/5`、`20240305`）也能按日期比；
    // 不带上它，同一条筛选器在预览（发这条查询）与 cube（`_compiled_filters` 带 control）里
    // 就是两种比法，而两边各自看都像对的。与 sidecar 那份**逐字同规则**。
    const base = { field: f.field, control: f.control }
    if (f.control === 'dateRange') {
      const vals = sel as FilterValue[]
      const lo = vals[0] ? String(vals[0]) : null
      const hi = vals[1] ? String(vals[1]) : null
      // 两端都空（产物里两颗 input 都被清空读出来的 `['','']`）= 全部
      if (!lo && !hi) continue
      if (lo && hi) out.push({ ...base, op: 'between', value: [lo, hi] })
      else if (lo) out.push({ ...base, op: '>=', value: lo })
      else out.push({ ...base, op: '<=', value: hi })
      continue
    }
    if (f.control === 'multi') {
      out.push({ ...base, op: 'in', value: sel as FilterValue[] })
      continue
    }
    // 单个日期编成 `between [v, v]`——**不是 `=`**。轴上那一列是 `date_trunc('day', col)`
    // （这个 DuckDB 版本对 DATE 列也返回 TIMESTAMP），字典里的值是 `2024-03-15T00:00:00`，
    // 而选择器给的是 10 个字符的 `2024-03-15`：DuckDB 会把它 CAST 上去、两边相等，而 runtime 的
    // 字典查找是**逐字符**比，一个都命中不了——同一个界面状态，预览有数、导出没有。编成范围之后
    // 两边走的就是同一条比较规则了（见 `report-dataset.reduceComponent` 里那一支）。
    if (f.control === 'date') {
      out.push({ ...base, op: 'between', value: [sel as FilterValue, sel as FilterValue] })
      continue
    }
    out.push({ ...base, op: '=', value: sel })
  }
  return out
}

// ---------------------------------------------------------------------------
// 筛选器组件的对齐（`component.filterStyle`）
// ---------------------------------------------------------------------------

/** 缺省水平对齐：**靠左**——那排控件一直是从左排的。 */
export const FILTER_ALIGN_DEFAULT: ReportAlign = 'left'
/** 缺省垂直对齐：**居中**——格子里的内容本来就居中（上一轮由用户定下的观感）。
 *  **与文本块那条不同**（文本缺省 `top`）：两条轴共用取值，缺省各自成对。 */
export const FILTER_VALIGN_DEFAULT: ReportVAlign = 'middle'

/** 筛选器格子的实际对齐（缺省补齐）。与 `report-text.ts` 的 `alignOf` / `valignOf` 同一个路子：
 *  调用方永远拿得到确定值，不必各自 `?? 'left'`。 */
export const filterAlignOf = (comp: ReportComponent): ReportAlign =>
  comp.filterStyle?.align ?? FILTER_ALIGN_DEFAULT
export const filterValignOf = (comp: ReportComponent): ReportVAlign =>
  comp.filterStyle?.valign ?? FILTER_VALIGN_DEFAULT
