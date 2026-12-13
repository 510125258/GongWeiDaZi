/** 保存被拒时那些 `ReportSaveIssue` **贴回界面上该贴的地方**——这一份管的是「往哪贴」，
 *  不是「怎么判错」（判错全在 sidecar 的 `report_schema.py`）。
 *
 *  为什么要单开一份：`errors[].path` 是一个**JSON 指针**（`dataSources[0].join[1].with.sheet`、
 *  `pages[0].components[3].query.measures[0]`），而设计器要把它变成「哪一行上挂一枚标」。
 *  两处落点各有一个前缀要剥：
 *    - `pages[i].components[j]` → 第几张卡片（`ReportDesigner.issuesOf`，前缀剥完交给属性面板）
 *    - `dataSources[i]`        → 第几份数据源（本文件的 `sourceIssuesOf`）
 *  两个前缀都是**按下标**定位的，而文档一改下标就不成立——所以调用方在每次改动时清空
 *  `issues`（见 `ReportDesigner.update` 那段）。这一份不持有状态，也就没有「什么时候失效」的问题。 */
import type { ReportSaveIssue } from './office-client'

/** 校验错按**指着的那一格**归并：`path` 的最后一段去掉数组下标就是「哪个字段」
 *  （`format[0].col` → `col`、`query.dimensions[1]` → `dimensions`）。
 *
 *  为什么要归并：协议里那些约束是**逐条独立判的**，同一个字段常一次报好几条（`filters[0]` 的
 *  `field` 与 `value` 各报一条），从前每条各印一行字段名，三行同一个词开头，读起来像三件事。
 *  归并成一行之后「这一格错在哪」是**一句连读的话**。
 *
 *  下标要去掉而不是留着：`dimensions[0]` 与 `dimensions[1]` 是**同一条**「维度」设置的两处错，
 *  没理由因为你摆了两层就分成两组。
 *
 *  `path` 空串（那条错落在整份文档上，sidecar 那边是 `_err_at("")`）时归到 `''` 那一组：
 *  卡片面板与数据源那枚标的 `path` 都已剥过前缀，剥到空就说明错落在这个东西**本身**上，
 *  那一组只印消息、不印「：」。 */
export function issueGroups(issues: ReportSaveIssue[]): [string, string[]][] {
  const by = new Map<string, string[]>()
  for (const it of issues) {
    const field = it.path.split('.').pop()?.replace(/\[\d+\]$/, '') || it.path
    by.set(field, [...(by.get(field) ?? []), it.message])
  }
  return [...by]
}

/** `dataSources` 那一层的指针：`dataSources` / `dataSources[3]` / `dataSources[3].join[1].with`。
 *  第 1 组是下标（整数组那条没有），第 2 组是它底下的相对路径（可能没有）。 */
const SOURCE_POINTER = /^dataSources(?:\[(\d+)\])?(?:\.([\s\S]*))?$/

/** 把落在**数据源这一层**的错误按源归好：`{源 id: 那几条}`，每条 `path` 已剥掉 `dataSources[i]`
 *  前缀（于是右栏那枚标与卡片面板说的是同一套相对路径，`issueGroups` 两边通用）。
 *
 *  **两条丢掉的情形，都是「指不到任何一行」**：
 *    - `dataSources` 整数组那条（`dataSources` 不是数组）——那时一份源都画不出来，没有行可标；
 *    - 下标越界——文档已经变了。调用方本来就会在改动时清 `issues`，这里再挡一次是因为
 *      「标错了行」比「什么都没标」难查得多。
 *
 *  一份源底下几条错误**不在这里归并**（那是 `issueGroups` 的活）：这一层只管「归到哪一份源」，
 *  与卡片那半的分工逐字相同。 */
export function sourceIssuesOf(
  issues: ReportSaveIssue[],
  sources: { id: string }[],
): Map<string, ReportSaveIssue[]> {
  const by = new Map<string, ReportSaveIssue[]>()
  for (const it of issues) {
    const m = SOURCE_POINTER.exec(it.path ?? '')
    if (!m || m[1] === undefined) continue
    const src = sources[Number(m[1])]
    if (!src) continue
    by.set(src.id, [...(by.get(src.id) ?? []), { ...it, path: m[2] ?? '' }])
  }
  return by
}
