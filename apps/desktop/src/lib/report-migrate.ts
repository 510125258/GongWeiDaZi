/** 报表文档的**读入时迁移**：把已经不认得的旧写法改写成今天这一份协议。
 *
 *  为什么非有不可：`chart.style.unit` 2026-09-22 从协议里删掉了（它的活由
 *  `component.numberFormats[].unit` 接手，见 `office-client.ReportNumberFormat`），而 sidecar 的
 *  `CHART_STYLE_KEYS` 是**白名单**——旧文档哪怕一个字没改、只是再存一次，也会被
 *  `BAD_CHART_STYLE` 当场拒。迁移放**读入**这一侧、而不是在校验里给旧键开口子：放行等于两个
 *  写法并存，于是「两个都写了听谁的」成了一个没人说得清的问题（用户已明确否掉 coexist）。
 *
 *  只在内存里发生：编辑过再保存，落盘的就是新格式；没被编辑过的旧文档原样躺着（迁移幂等，
 *  跑第二遍没有任何变化）。所以这是一次**改写**、不是版本升级——`version` 仍是 `1.0`。
 *
 *  **唯一入口**：整份 `ReportDoc` 只从这里解析（`readReportDoc`）。全仓另有一处读
 *  `report.name`（`project-service.ts` 的树标题），它不需要迁移、也不该走这条路——那条守卫由
 *  `report-migrate.spec.ts` 读源码钉着（照 `report-chart-types.spec.ts` 镜像断言的体例）。
 */
import { readText } from './ipc-fs'
import { hostlessFilterIds, insertFilterCell } from './report-design'
import { withLegacyTemplate } from './report-format'
import type { DatasetQuerySpec, ReportComponent, ReportDoc, ReportNumberFormat } from './office-client'

/** 一个组件 query 的**度量输出列名**，顺序与 `measures` 一致。
 *
 *  这就是 `query_dsl._default_alias` 的镜像（那边的注释：「仅用于展示，不参与任何 SQL 拼接」）：
 *  字符串条目 = 语义度量名本身；对象条目 = `alias`，没写就是 `agg(column)`（无 column 的
 *  `count` 写成 `count(*)`）。**镜像得有理由**：迁移要在**没跑过这条查询**的时候就写出列名
 *  （`outputMeasureColumns` 要一份取数结果，这里没有），而写错列名会被 sidecar 判成
 *  `UNKNOWN_COLUMN`、把一份好报表判死。所以 `report-migrate.spec.ts` 里那组夹具与 Python 侧
 *  同一批形状逐个对齐。
 *
 *  有一处**故意不镜像**：Python 那条 `f"col{idx+1}"`（条目里既没 `agg` 也没 `alias` 时）。
 *  `idx` 数的是 `select` 里的**全部**列（维度也算在内），所以那是「维度个数 + 前面几个度量」——
 *  镜像它就得先知道这张卡有几个维度，而 `measureColumns` 拿到的只有 query（它确实拿得到，
 *  但那个名字本身毫无用处：`col2` 不是给人念的）。于是这一侧返回**空**。
 *
 *  从前这里写着「手写这种 json，sidecar 也会先报 `BAD_OPERATOR` 判死，轮不到列名」——**那句是
 *  错的，2026-09-24 改掉**：`{ratio:[…]}` 一直是合法写法（`query_dsl._expand` 认它），
 *  今天还多了 `{sub:[…]}`。所以「没有 `agg` 的表达式条目」是真会出现的东西（手写、或 AI 写的
 *  `{ratio:[…]}` 没带 alias）。**代价写在明处**：这种条目在面板上念不出名字，因而进不了排序候选、
 *  也不参与重名判据。面板自己造的行**一律带 alias**（`switchMode` 里给的那句「左 算子 右」），
 *  所以这条只对手写/AI 写的定义生效。 */
export function measureColumns(query: DatasetQuerySpec | undefined): string[] {
  const out: string[] = []
  for (const m of query?.measures ?? []) {
    if (typeof m === 'string') {
      out.push(m)
    } else if (m && typeof m === 'object') {
      // 联合类型下 `agg`/`column` 只在其中一支上，认形状这件事只能按值判（`in` 也行，但
      // 老写法就是读属性，保持原样最小改动）
      const o = m as { alias?: string; agg?: string; column?: string }
      if (o.alias) out.push(o.alias)
      else if (o.agg) out.push(`${o.agg}(${o.column || '*'})`)
    }
  }
  return out
}

/** 旧文档 → 今天这份协议。**幂等**：跑两遍与跑一遍的结果逐字相同。
 *
 *  眼下三条迁移：
 *  1. `chart.style.unit` → 每个度量列一条 `numberFormats[].unit`。所有度量共享同一个单位 →
 *     图表轴名那条规则（`report-chart.ts`：全部度量一致才把单位写进轴名）给出与迁移前**逐字
 *     相同**的轴名，所以旧文档的观感不变；而每个系列的数据标签还各自拿到了单位，比从前那个
 *     只能给轴名的写法还多一步。
 *  2. **筛选器的落脚点**（2026-09-27）：有报表级 `filters`、整份文档却没有筛选器格子
 *     （`type:'filter'`）的，在每一页正文页顶部补一格。见 `ensureFilterHosts`。
 *  3. **数字格式的老三位折成模板**（2026-10-17，第 ③ 期第 2 步）：`decimals` / `unit` / `percent`
 *     → `template`。见 `migrateNumberFormats`。 */
export function migrateReportDoc(doc: ReportDoc): ReportDoc {
  for (const page of doc?.pages ?? []) {
    for (const comp of page?.components ?? []) {
      migrateChartUnit(comp)
      comp.numberFormats = migrateNumberFormats(comp.numberFormats)
    }
  }
  // 报表级那一份（`report.numberFormats`，2026-10-16 加的）：形状与单卡那条**逐位相同**，
  // 老键也一样得折 —— 漏了这一处，整份报表只要有一条「全篇缺省」用了老三位就存不回去
  if (doc?.report) doc.report.numberFormats = migrateNumberFormats(doc.report.numberFormats)
  return ensureFilterHosts(doc)
}

/** **老三位 ⇒ 模板**（第 ③ 期第 2 步，2026-10-17）。折法与渲染那一处**是同一份**
 *  （`withLegacyTemplate`）—— 两处各写一套的话，用户屏幕上的数与存下去的数会悄悄分家。
 *
 *  **为什么非删不可**（而不是像渲染那样「折出来接着用就行」）：sidecar 的 `NUMBER_FORMAT_KEYS`
 *  是**白名单**——那三位一从名单里删掉，任何还写着它们的定义**只是被打开再存一次**就会被
 *  `BAD_NUMBER_FORMAT` 当场拒。这与 `chart.style.unit` 当年那一刀是同一条理由（见文件头）：
 *  放行等于两个写法并存，「两个都写了听谁的」就没有答案。所以迁移是删白名单的**前置条件**，
 *  不是可选项。
 *
 *  三条边界：
 *  - **模板已经写了的**（新文档、或手改过一半）：**模板赢**，老三位照删 —— 与 `numberText`
 *    同一条口径（它也是模板优先）；
 *  - 一个老键都没有的条目**原对象返回**（不复制）：跑第二遍、以及新文档整份，都一个字节不动；
 *  - 其余键一律保留（只在折过的那一条上动），免得把别的东西顺手抹掉。 */
function migrateNumberFormats(list: ReportNumberFormat[] | undefined): ReportNumberFormat[] | undefined {
  if (!Array.isArray(list)) return list
  let changed = false
  const out = list.map((raw) => {
    if (!raw || typeof raw !== 'object') return raw
    const f = raw as ReportNumberFormat
    if (f.decimals === undefined && f.unit === undefined && f.percent === undefined) return f
    changed = true
    const next = { ...(f as Record<string, unknown>) }
    delete next.decimals
    delete next.unit
    delete next.percent
    // 折出来的模板恒非空（`withLegacyTemplate` 的整数段就是 `#,##0`）；模板本来就写了的，
    // 它原样返回 ⇒ 那一句等于「保持原值」
    next.template = withLegacyTemplate(f).template
    return next as ReportNumberFormat
  })
  return changed ? out : list
}

/** 有报表级 `filters`、整份文档却**一个筛选器格子都没有** → 给每一页**正文页**顶部补一格。
 *
 *  为什么补：筛选栏只长在舞台上（2026-09-27 撤掉正文上方那条回落栏），格子既是它的落脚点、
 *  也是**唯一**能选中它、进而打开右栏「筛选器」面板改定义的地方。不补的话，2026-09-27 之前
 *  产出的报表会**静默丢**整条筛选栏、筛选器再也没法编辑——迁移是删回落栏的前置条件，不是可
 *  选项。
 *
 *  三条边界：
 *  - **视图页（`drillView`）不放**：sidecar 的 `VIEW_HAS_FILTER` 直接拒；
 *  - 只在 **`hostlessFilterIds` 非空**时补：文档压根没有报表级筛选器、或它们**全**被某个窗口的
 *    标题栏（`panel.filters`）认领了，都不该凭空长出一格；
 *  - **幂等**：补完之后 `hostlessFilterIds` 就是空的（第一页那一格已经落位），跑第二遍不动。
 *    所以刻意**不**"每页各补一格"式地重复判定——判据只取一次。 */
function ensureFilterHosts(doc: ReportDoc): ReportDoc {
  if (!hostlessFilterIds(doc).length) return doc
  let out = doc
  for (const page of doc?.pages ?? []) {
    if (page?.drillView === true) continue
    out = insertFilterCell(out, page.id)?.doc ?? out
  }
  return out
}

function migrateChartUnit(comp: ReportComponent): void {
  const style = comp.chart?.style as { unit?: unknown } | undefined
  if (!style || style.unit === undefined) return
  const unit = typeof style.unit === 'string' ? style.unit.trim() : ''
  // 已经写了 `numberFormats` 的（新文档、或手改过一半的）：**不覆盖**它，但仍然要把 `unit` 删掉
  // ——留着这个键，下一次保存就会被白名单拒，而「两个都写了听谁的」是没有答案的问题
  if (unit && comp.numberFormats === undefined) {
    const cols = measureColumns(comp.data?.query)
    // 一个度量都没有的 chart 本身就是半成品（sidecar 会报 BAD_CHART）：这里只把旧键清掉，
    // 不塞一个空数组进去——空数组与「没写」在协议上是两种形状
    if (cols.length) {
      const fmts: ReportNumberFormat[] = cols.map((col) => ({ col, unit }))
      comp.numberFormats = fmts
    }
  }
  delete style.unit
}

/** 读一份报表定义：`readText` + 迁移。**整份 `ReportDoc` 的唯一入口**（见文件头）。
 *
 *  不吞异常：读不到就抛，由调用方决定怎么说（`report-actions.ts` 那处要把它翻成
 *  「定义读不出来」那句人话）。 */
export async function readReportDoc(path: string): Promise<ReportDoc> {
  return migrateReportDoc(JSON.parse(await readText(path)) as ReportDoc)
}
