/** 报表的数据源：挂着哪几份、加一份/删一份之后文档长什么样、某张卡片归谁。
 *
 *  与 `report-design.ts` 的分工：那边管页与组件的增删改，这边只回答一个问题——「源」。
 *  一份**源 = （文件, sheet）**：独立文件与同一工作簿的多 sheet 是同一条机制，这里不区分。
 *
 *  重绑不是改一个指针就完事：旧源的列名在新源里几乎必然不存在，所以**卡片的查询要一起重绑**，
 *  那是一次文档级改写，放在纯函数里才测得了（见 `rebindComponent` 的四处刀口）。
 */
import { defaultQuery, type ReportFields } from './report-design'
import { drillAxisName, drillRewrite, drillTitleOf, type DrillStep } from './report-drill'
import { compileFilters, initialFilterState } from './report-filters'
import type { DatasetInspectResult, DatasetQuerySpec, DimensionKind, DrillHow, PlanDimension, ReportComponent, ReportDoc, ReportFilter, ReportPage, ReportSource, ReportSourceJoin, ReportSpark } from './office-client'

/** 这个入口能选的文件类型。**比 sidecar 认的窄**：那边还认 .xlsm/.tsv，但文件夹里这几类少见、
 *  选了又常带宏或分隔符怪癖，列出来只会让人多一次失败的尝试。 */
export const SOURCE_EXTS = ['.xlsx', '.csv']

/** 能当数据源的文件（按名过滤，与 agent-runner / client-api 里那两份 `TABLE_EXTS` 是两套口径，别合并）。 */
export function pickableSources<T extends { name: string }>(files: readonly T[]): T[] {
  return files.filter((f) => SOURCE_EXTS.some((e) => f.name.toLowerCase().endsWith(e)))
}

/** 文本型的源（csv/tsv）。它们**没有 sheet 名**——sidecar 的 `_read_source` 拿文件名主名当那唯一一张
 *  表的名字（见 `datasets.py`）。所以挂它们时源名里那个「表名」是个固定的词，由调用方按当前语言给
 *  （见 `sourceNameOf` 的调用点：id 是落盘的，创建时定一次，不能事后翻译）。 */
export function isTextSource(fileName: string): boolean {
  const name = fileName.toLowerCase()
  return name.endsWith('.csv') || name.endsWith('.tsv')
}

/** 数据源在协议里的**逻辑名**（`dataSources[].id`）。它不只是个键——`{数据源}` 那个文字变量
 *  就是把它印给读者的（变量插值在 `report-text.ts`），所以取**源文件的主名**：
 *  「订单」比一个恒定的「数据」有用得多。 */
export function sourceIdOf(fileName: string): string {
  const at = fileName.lastIndexOf('.')
  return (at > 0 ? fileName.slice(0, at) : fileName).trim()
}

/** 加一份源时给它取的逻辑名：`文件主名·表名`，**一种形状到底**。
 *
 *  从前只在多 sheet 工作簿才拼表名（单表文件就叫「订单」，多 sheet 才有「订单·数据」），于是同一个
 *  项目里两种形状并存；现在挂一个文件就是把它**每张表各挂一条**，带上表名才分得清谁是谁。CSV 没有
 *  表名，调用方传进来的是一句固定的「默认」（见 `isTextSource`）——所以这里只负责拼，不判断类型。
 *
 *  这也与 `ReportSource.sheet` 对齐：**它有值 ⟺ 这条源取的是某一张具体的表**，而设计器新加的源
 *  一律显式写 sheet。 */
export function sourceNameOf(fileName: string, sheet?: string): string {
  const stem = sourceIdOf(fileName)
  return sheet ? `${stem}·${sheet}` : stem
}

/** 源 → 可能是从哪些候选文件挂上来的（源 id → 文件 id 列表）。**认不出来的源不进这张表。**
 *
 *  协议里源上**没有 fileId**：`dataSources[]` 只有 `id`（就是那个 `文件主名·表名` 的逻辑名）、
 *  `datasetId`、`sheet`，所以「这份文件加过没有」只能拿源名回头认。认法是拿候选文件的主名去比
 *  源名的开头——认 `主名·表名`、认存量那种光一个主名、也认撞名后缀（`订单·数据 2`、`订单 2`）。
 *
 *  **只收主名最长的那些候选**。为了 `订单.xlsx` 与 `订单·加急.xlsx` 并存时不误判：源
 *  `订单·加急·数据` 对两个主名都前缀得上，但只有长的是它真正的出处。短的那个要是也收，用户就会
 *  在弹窗里看见一份从没加过的文件被勾着。
 *
 *  同名文件（两个文件夹各一份 `订单.xlsx`）**分不出来，所以给的是列表**：它们的源名只差一个撞名
 *  后缀，界面上无从分辨哪条属于谁。调用方对这种事一律往「别删」那边倒（见设计器 `applySourcePick`：
 *  一条源要它**所有**可能的文件都没被勾着才算摘），宁可留着让人自己发现，也不能凭空摘掉一份。
 *
 *  用一个 `stem + ' '` 的前缀而不是查撞名后缀的正则：那后缀只有 `uniqueSourceId` 会写，形状是
 *  `want + ' ' + i`，前缀判得动，也不会把名字里带空格的表（`订单 A`）认漏。 */
export function sourceFileMap(
  doc: ReportDoc,
  files: readonly { id: string; name: string }[],
): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  const candidates = files.map((f) => ({ id: f.id, stem: sourceIdOf(f.name) })).filter((c) => c.stem)
  if (!candidates.length) return out
  for (const s of doc.dataSources ?? []) {
    let longest = 0
    let hits: string[] = []
    for (const c of candidates) {
      if (s.id !== c.stem && !s.id.startsWith(`${c.stem}·`) && !s.id.startsWith(`${c.stem} `)) continue
      if (c.stem.length > longest) {
        longest = c.stem.length
        hits = []
      }
      if (c.stem.length === longest) hits.push(c.id)
    }
    if (hits.length) out[s.id] = hits
  }
  return out
}

/** 这份报表现在指着哪个数据集（没选源的空报表返回 undefined）。
 *  **多源时它只回答「第一份源」**：单源时代的调用点（起手的属性面板、取数字段清单）问的都是
 *  这一个问题。要问「这张卡片归谁」用 `sourceIdOfComponent`。 */
export function datasetOf(doc: ReportDoc): string | undefined {
  return doc.dataSources?.[0]?.datasetId
}

/** 某张取数卡片打在哪份源上。**缺省 = 第一份源**——存量文档里没有这个键，于是逐字保持老行为。 */
export function sourceIdOfComponent(doc: ReportDoc, comp: ReportComponent): string | undefined {
  return comp.data?.source ?? doc.dataSources?.[0]?.id
}

/** 「全报表组件清单」里的一行（下钻面板挑抽屉成员用，`REPORT-DRILL-MODES-PLAN.md` §7.1 末段）。
 *
 *  **这一侧目前没有界面消费者**（两处都退役了）：抽屉成员多选在视图那一轮撤掉（写侧只剩 `view`），
 *  面板那句「同一维度在别的卡片上是另一种展开方式」用户 2026-09-24 让删了。判据与它的测试留着
 *  ——它们是「全报表清单」这件事唯一的实现，下一个要这份清单的地方（比如把候选摆回面板）不该重写一遍。
 *
 *  **为什么整份报表都要列出来**：成员集合最有用的用法就是「挑别页的组件」——只看本页的话，
 *  抽屉里只能放已经同时画在屏幕上的东西，那等于没用。所以这一行带着**页码**与**源**。
 *
 *  **`title` 是现算好的**（`drillTitleOf`：类型名 + `维度 → 指标`）：`ReportComponent` 没有标题
 *  字段（有 `title` 的是**页**），而用户在图里给自己的卡片起的名字就是调色板那个词。把这份文案
 *  的产生放在这里而不是面板里，是为了让**候选那几行**与**抽屉里那几块的小标题**逐字相同
 *  ——两边各算一遍的话，「第 2 页那张柱状图」迟早会变成两个说法。
 *
 *  **`comp` 也带上**：读它的人可以直接读那份 `drill` 与 `layout`，不必回文档里再找一趟。 */
export interface ReportCardRef {
  id: string
  /** 第几页（**0 起**，与 `pages` 的下标一致）。面板上念的时候 +1。 */
  page: number
  /** 这份卡片打在哪份源上（`sourceIdOfComponent` 的口径）。抽屉成员必须同源
   *  （`DRAWER_CROSS_SOURCE`），面板按它过滤候选。 */
  source: string | undefined
  title: string
  comp: ReportComponent
}

/** 走一遍文档，列出每张卡片（按页、按页内次序）。 */
export function reportCards(
  doc: ReportDoc,
  opts: {
    /** 类型名 → 已本地化的名字（`reportToolbarLabels().types`）。缺省退回类型标识符本身。 */
    types?: Record<string, string>
    /** 某个源那份语义层（拿它把对象形态的维度念成语义名）。缺省退回物理列名。 */
    kindsOf?: (sourceId: string | undefined) => Record<string, DimensionKind> | undefined
  } = {},
): ReportCardRef[] {
  return (doc.pages ?? []).flatMap((page, i) =>
    (page.components ?? []).map((comp) => {
      const source = sourceIdOfComponent(doc, comp)
      const kinds = opts.kindsOf?.(source)
      return {
        id: comp.id,
        page: i,
        source,
        title: drillTitleOf(comp, { types: opts.types, dimName: (dim) => drillAxisName(dim, kinds) }),
        comp,
      }
    }),
  )
}

/** 某份源自己的内容哈希。读它要认旧的**单源形状**：那时没有 `dataSources[].dataHash`，
 *  整份文件只有一个顶层 `dataHash`（它描述的就是那唯一一份源）。 */
export function hashOfSource(doc: ReportDoc, sourceId: string): string | undefined {
  const i = (doc.dataSources ?? []).findIndex((s) => s.id === sourceId)
  if (i < 0) return undefined
  return doc.dataSources[i].dataHash ?? (i === 0 ? doc.dataHash : undefined)
}

/** 某张取数卡片打在哪份**数据集**上。**找不到就是 undefined**（那份源被删了，或卡片写着个空 id）
 *  ——别在这里回落到第一份源：那正是「删源之后数字悄悄换了口径」的来源，调用方该把它当错误呈现。 */
export function datasetIdOfComponent(doc: ReportDoc, comp: ReportComponent): string | undefined {
  const id = sourceIdOfComponent(doc, comp)
  return (doc.dataSources ?? []).find((s) => s.id === id)?.datasetId
}

/** 这张卡片该按**哪一张表**取数：它那份源写明的 `sheet`。
 *
 *  两条路要分清：源上有 `sheet` ⟺ 这份表要从工作簿里挑一张，取数必须收窄到它；源上没有
 *  （单表文件、以及所有存量文档）时返回 undefined，那时**整份数据集的模型照旧交给 plan**，
 *  卡片自己的 `query.sheet` 说了算——正是这条让老报表一个字都不变。
 *
 *  少了它，设计器的 DuckDB 那条路会拿着按「汇总」表拼的查询去打整份工作簿，
 *  落到第一张表上，当场报 UNKNOWN_FIELD；而字段清单那条路（`loadFields`）是**收窄过的**，
 *  于是用户会看到「字段能选、选完查不出数」——错在很远的地方才炸，看起来还像协议的问题。 */
export function sheetOfComponent(doc: ReportDoc, comp: ReportComponent): string | undefined {
  const id = sourceIdOfComponent(doc, comp)
  return (doc.dataSources ?? []).find((s) => s.id === id)?.sheet
}

/** 一张卡片的查询按**它所属的那份源**拼出来：源上的 `sheet` 决定查哪张表（源决定表；卡片自己
 *  那条 `query.sheet` 是存量字段，新代码不再写），报表级筛选按源编译出来的条件并进去（AND，
 *  作用范围见 `filterHits`），最后**下钻路径**也在这里落成查询（`drillRewrite`）。
 *
 *  筛选**并进**组件自己的条件、而不是替换它：组件上那条是 AI 写进 query 的（「只看某些行」），
 *  筛选栏那条是给人当场拨的，两件事都得成立。源上没有 `sheet` 时一个字都不改——老报表照旧。
 *  入参一个都不改（`raw` 原样留着）。
 *
 *  **下钻排最后**（§3.3 的三条重写规则）：它要看到的是「并了报表级筛选之后」的那份查询——
 *  规则 3 得摘掉**所有**失去意义的排序项（含被阶梯换掉的那几维），漏一个 sidecar 就报
 *  UNKNOWN_FIELD。`drill` 不传、或路径是空的时，`drillRewrite` 原样返回**同一个引用**，
 *  于是没下钻的那些卡片在这条路上与从前逐字节相同。 */
export function queryForSource(
  raw: DatasetQuerySpec,
  sheet?: string,
  extra?: DatasetQuerySpec['filters'],
  drill?: DrillAsk,
): DatasetQuerySpec {
  const narrowed = sheet ? { ...raw, sheet } : raw
  const filtered = extra?.length ? { ...narrowed, filters: [...(narrowed.filters ?? []), ...extra] } : narrowed
  return drill ? drillRewrite(filtered, drill.levels, drill.path, drill.hows) : filtered
}

/** 下钻要问的那两样：这台卡片声明的阶梯、以及**这个源**当前走到哪一层。
 *  打包成一个入参是因为它们必须一起用——只给路径就不知道「这一层叫什么」（§3.3），
 *  只给阶梯就不知道「现在走到哪」。 */
export interface DrillAsk {
  levels: readonly string[]
  path: readonly DrillStep[]
  /** 这条阶梯上每一步的**动作**（`原位` / 抽屉 / 弹窗 / 页面 / 结束）。
   *
   *  规则 2 的深度按「路径开头连续的 `原位` 步数」取（§7 读法 A：跳转不回写源图）——
   *  少了这一位就分不开「换维度」与「开一屏」，容器那一步会把画布也推走一格。
   *  缺省 = 全按 `原位` 算（`drillRewrite` 里那条短路），于是老调用点不必跟着改。 */
  hows?: readonly (DrillHow | undefined)[]
}

/** 这张表是不是**透视表**，是的话列轴取哪一维（回 `undefined` = 没配）。
 *
 *  判据只有这一处。渲染面那一份（`report-cell.pivotValues`）判不了这个函数——它要整段内联进
 *  产物、连模块里的名字都碰不得——但那边判的是「这个名字在结果列里找不找得到」（找得到就折），
 *  与本函数是「取不取得到名字」同一件事的两步，不是两套口径。
 *
 *  **空白当没配**（与 sidecar 那条 `BAD_PIVOT` 的 `pivot.strip()` 同一条）：一份手改过、写着
 *  空白的定义不该让「列合计」那一组长出来——它谁都对不上。返回的是**原样的名字**（不 trim）：
 *  真带着空格的名字照样交给下游去对，对不上就退化成「没这一组」，与别的错名字一样。 */
export function pivotDim(comp: ReportComponent): string | undefined {
  if (comp.type !== 'table') return undefined
  const name = comp.table?.pivot
  return typeof name === 'string' && name.trim() ? name : undefined
}

/** 这张卡要不要**表尾合计那一行**（§22.2 的平面表形状 + §22.10 G3 的对比卡）。判据只此一处，
 *  三处用：两条取数路径各据它发第二条查询 / 多归并一次，设计器的取数记账据它算键——不进去的话，
 *  拨一下那个开关会被当成「这条查询查过了」跳过，屏幕上就是**开关坏了**的样子（正是 `queryKeyOf`
 *  那段注释讲的那类静默失败）。
 *
 *  **两种卡片共用这一条通道**（`totalsSpecOf` 那个形状：把分组维度清空再查一次，回一行），
 *  因为两边的表尾是**同一件事**：都在底部多一行「一行之和」，而这个和必须是**重算**出来的
 *  （`avg` / 去重计数不可加）。
 *
 *  **键不是一个**：平面表读组件顶层的 `totals`，对比卡读 `compare.totals`（那张卡的每一个旋钮
 *  都住在 `compare` 下面，见 `compareOf`）。两处都只认真正的 `true`。
 *
 *  **透视表不算**（`§22.2`）：那时顶层那个开关指的是**最右那一组列合计**（见 `wantsPivotTotals`），
 *  而这一条发出去的查询把维度**全**丢了（`dimensions: []`、回一行总计），那一行摆不进任何一个
 *  列轴取值那一格——发了也是白发（`pivotValues` 折完就把它摘掉）。两个形状互斥，所以这里一次判清。
 *  对比卡没有透视这一说（它不分组轴），所以那一支不受这条影响。 */
export function wantsTotals(comp: ReportComponent): boolean {
  if (comp.type === 'compare') return comp.compare?.totals === true
  return comp.totals === true && comp.type === 'table' && !pivotDim(comp)
}

/** 这张表要不要**列合计那一组**（**透视**形状，`§22.2`）。判据只此一处，三处用：两条取数路径
 *  各据它做第二次归并/查询（`cubePivotTotalsFor` / `pivotTotalsSpecOf`），设计器的取数记账据它
 *  算键（理由同 `wantsTotals`——不进去的话，拨一下那个开关屏幕不动）。
 *
 *  与 `wantsTotals` **共用同一个开关**（`component.totals`）：平面表上是表尾一行、透视表上是最右
 *  那一组——形状不同、落点不同，而作者看到的始终是同一颗「合计」。所以面板上不给它补第二颗同键
 *  的开关（见 `§22.2` 核实点 5）。
 *
 *  与 `wantsTotals` 一样**只判开关，不判维度够不够**：那种判据落在 `pivotValues` 与
 *  `cubePivotTotalsFor` / `pivotTotalsSpecOf` 里（与表尾合计同一条），两处各写一遍迟早分家。 */
export function wantsPivotTotals(comp: ReportComponent): boolean {
  return comp.totals === true && comp.type === 'table' && !!pivotDim(comp)
}

/** 这张表要不要**分组小计行**（按第一个维度分组、每组末尾一行）。判据只此一处，三处用：
 *  两条取数路径各据它发第二条查询，设计器的取数记账据它算键（理由同 `wantsTotals`）。 */
export function wantsSubtotals(comp: ReportComponent): boolean {
  return comp.subtotals === true && comp.type === 'table'
}

/** 这张卡要不要**迷你趋势**（T9）。判据只此一处，三处用：两条取数路径各据它产出那条小折线
 *  （cube 那条再归并一遍、查库那条再发一条查询，见 `sparkSpecOf`），设计器的取数记账据它算键
 *  （理由同 `wantsTotals`——不进去的话，拨一下迷你趋势那根折线要等下次别的东西变了才出来）。 */
export function wantsSpark(comp: ReportComponent): boolean {
  return comp.type === 'kpi' && !!comp.spark?.dimension
}

/** 这张卡要不要**占比**那一行读数（`§22.9` G4）。判据只此一处，三处用：两条取数路径各据它要
 *  一份「不带任何维度的合计」（见 `totalsSpecOf`——**两条路共用那一个形状**），设计器的取数
 *  记账据它算键（理由同 `wantsTotals`——不进去的话，拨一下那个开关屏幕不动）。
 *
 *  **只判开关，不判维度够不够**：没有分组维度的卡占比恒 100%、不该画，但那条判据落在
 *  `totalsSpecOf` 与 `cubeTotalsFor` 里（与表尾合计同一条），两处各写一遍迟早分家。
 *  所以这里与 `wantsTotals` 一样是「作者标了没有」。 */
export function wantsShare(comp: ReportComponent): boolean {
  return comp.type === 'kpi' && comp.kpiStyle?.share === true
}

/** 迷你趋势那条**额外查询**的 query（不需要时回 undefined）。口径 = 「换这条日期轴再查一次」：
 *  维度换成 `axis`、只留头一个度量、按轴升序。
 *
 *  **轴不在 `query` 里**（它是 `component.spark` 上的，见 `ReportSpark`），所以这一条与合计/
 *  小计那两条的入参不同：那两个从 `query` 自己推得出来（清空维度 / 截到第一个维度），这一条
 *  必须把轴单独传进来。
 *
 *  **升序、不写 `limit`**：末 N 期只能在**排完序之后**切（`limit` 切的是排序后的那一端，写上去
 *  得到的是「最早 N 期」，正是「最末 N 期」的反面），所以这里与 `sparkSeries` 逐字同一条——
 *  升序排完由 `withSpark` 取末几期。不写 `limit` 会多取回整条轴（按月十几年也就百余行），
 *  换的是两条路**同一个结果**：各切各的那一端迟早会分家。
 *
 *  `sort` 的字段名按轴的写法取（字符串轴 = 那个语义维度名，对象轴 = 里面的 `column`）——
 *  与 `_dim_ref`「别名就是列名」同一把尺子，也是 cube 那条路 `dimNames[0]` 的那个名字，
 *  所以直接走 `dimRefName`（与透视那条共用一处，见它那段）。
 *  `topN`/`having` 一并去掉：它们在归并层执行，这条查询问的是引擎（多出来的键静默丢掉）。
 *
 *  `wanted` 由调用方按 `wantsSpark` 判好传进来（理由同 `totalsSpecOf`：两条取数路径手里那份
 *  东西不同，设计器的记账里过的是序列化过的元组）。 */
export function sparkSpecOf(
  wanted: boolean,
  axis: string | PlanDimension | undefined,
  query: DatasetQuerySpec,
  spec: DatasetQuerySpec,
): DatasetQuerySpec | undefined {
  if (!wanted || axis === undefined) return undefined
  if (!query.measures?.length) return undefined
  const name = dimRefName(axis)
  if (!name) return undefined
  return {
    ...spec,
    dimensions: [axis],
    measures: query.measures.slice(0, 1),
    sort: [{ field: name, direction: 'asc' }],
    limit: undefined,
    topN: undefined,
    having: undefined,
  }
}

/** 这张卡要发几条**额外**查询、或要额外归并几次，按位记：位 1 = 表尾合计、位 2 = 分组小计、
 *  位 4 = 迷你趋势、位 8 = 指标卡占比、位 16 = 透视列合计。
 *
 *  取数记账（`queryKeyOf`）需要一个**值**而不是几个布尔：那几个开关改的都是「这张卡片还要多做
 *  点什么」，不进键就是「拨了开关屏幕没动」。位掩码让各处各差一位，也让将来再多一条额外取数时
 *  只改这里。
 *
 *  位 1 与位 16 **互斥**（同一个 `totals` 开关的两个形状，见 `wantsTotals` / `wantsPivotTotals`）
 *  ——互斥的值各记一位仍然是对的：换形状时那一位跟着翻，记账照样变，而查什么东西由 `*SpecOf`
 *  那一族各自决定。 */
export function extraQueries(comp: ReportComponent): number {
  return (wantsTotals(comp) ? 1 : 0) | (wantsSubtotals(comp) ? 2 : 0)
    | (wantsSpark(comp) ? 4 : 0) | (wantsShare(comp) ? 8 : 0) | (wantsPivotTotals(comp) ? 16 : 0)
}

/** 合计那条**额外查询**的 query（不需要时回 undefined）。
 *
 *  口径 = 把分组维度**清空**再查一次，不是把看得见的那些行加起来：`avg` 与比率的加法不等于
 *  整体口径（各组的平均再平均 ≠ 总平均），所以「拿 rows 求和」这条路在本模块是明确错的。
 *  `sort`/`limit` 一并去掉：排序字段去维度后很可能已不在输出列里（sidecar 会因此报
 *  UNKNOWN_FIELD），而只取一行也没有顺序可言。filters（含报表级筛选器的默认值）**原样保留**
 *  ——筛选栏拨成什么样，合计就是那个范围的总数。
 *
 *  `totals` 这个开关因此同时是**正确性开关**与**成本开关**：没标的表一分钱不多花。
 *  维度 0 个（这张表本来就只有一行，表尾是重影）或度量 0 个（没东西可加）时也都不查，
 *  与渲染面 `totalsRow`、cube 那条路 `cubeTotalsFor` 的抑制条件是同一条。
 *
 *  **指标卡的占比（G4）共用这一条**：它要的分母就是同一个「不带任何维度的合计」，只是落在
 *  `CellValues.share` 而不是 `.totals` 上（两条卡片的取值各读各的）。调用方按 `wantsShare`
 *  再调一次这个函数即可——**不另写一个 `shareSpecOf`**：两个函数逐字相同，分家之后「拨一下
 *  占比那个开关」与「拨一下合计那个开关」查出来的东西就会不一样，而那种差没人看得出来。
 *
 *  `wanted` 由调用方按 `wantsTotals` 判好传进来（不传组件：两条取数路径手里那份东西不同，
 *  设计器的记账里过的是序列化过的元组）。 */
export function totalsSpecOf(
  wanted: boolean,
  query: DatasetQuerySpec,
  spec: DatasetQuerySpec,
): DatasetQuerySpec | undefined {
  if (!wanted) return undefined
  if (!query.dimensions?.length || !query.measures?.length) return undefined
  // 两个键置 undefined = 从请求里去掉了（IPC 走 JSON，值为 undefined 的键根本不会出现）
  return { ...spec, dimensions: [], sort: undefined, limit: undefined }
}

/** 一个维度条目**出现在输出列里的名字**。
 *
 *  字符串形态就是它自己；对象形态（`{column, transform}` / `{column, bin}`）取里面的 `column`
 *  ——**别名就是列名**（`query_dsl._dim_ref` 那一句），`transform` / `bin` 只改这一列在 SQL 里
 *  怎么算、不改它叫什么。所以这不是「猜语义层的命名规则」（那种事 TS 侧拒绝做，见
 *  `report-drill.dimNamesOf` 那段），而是把 sidecar 定下的那一条照抄过来。
 *
 *  单列一个函数是因为有两处要按它认列（透视要摘掉列轴那一维、迷你趋势要按它排序），
 *  两处各写一遍 `typeof d === 'string' ? d : d.column` 迟早会有一处漏掉对象形态。 */
function dimRefName(d: string | PlanDimension): string {
  return typeof d === 'string' ? d : d.column
}

/** 透视表的**列合计**那条**额外查询**的 query（不需要时回 undefined，`§22.2`）。
 *
 *  口径 = **只把列轴那一维从分组里去掉**再查一次，其余维度一个不动——与上面 `totalsSpecOf`
 *  （清空全部维度）是同一个思路的两个形状：那边要「一行总计」，这边要「每一个行轴取值一行」。
 *
 *  **为什么不拿看得见的各列加起来**：`avg` / 去重计数不是可加的（各格的平均再平均 ≠ 整体平均），
 *  加起来会给出一个像模像样的错数。所以与合计那条一样是**重算**。
 *
 *  四个「怎么摆这些分组行」的键一并去掉：`sort` 的字段可能正是摘掉的那一维（sidecar 会报
 *  `UNKNOWN_FIELD`）；`limit` 与 `topN` 会把某些行轴取值的合计整片截掉——那些格子于是留空，
 *  看起来像「这一组真的没有数据」；`having` 同理（它按**这个粒度**的度量值筛组，而分组已经
 *  换了）。filters 原样保留——筛选栏拨成什么样，合计就是那个范围的总数。
 *
 *  维度 < 2（摘掉一维就什么都不剩）、度量 0 个、或**那个名字压根不在 `dimensions` 里**时回
 *  undefined。判据与渲染面 `pivotValues` 的「折不动就当没配」、cube 那条路的
 *  `cubePivotTotalsFor` 是同一条。 */
export function pivotTotalsSpecOf(
  wanted: boolean,
  pivot: string | undefined,
  query: DatasetQuerySpec,
  spec: DatasetQuerySpec,
): DatasetQuerySpec | undefined {
  if (!wanted || !pivot) return undefined
  const dims = query.dimensions ?? []
  if (!query.measures?.length) return undefined
  const rest = dims.filter((d) => dimRefName(d) !== pivot)
  if (!rest.length || rest.length === dims.length) return undefined
  return { ...spec, dimensions: rest, sort: undefined, limit: undefined, topN: undefined, having: undefined }
}

/** 分组小计那条**额外查询**的 query（不需要时回 undefined）。口径与 `totalsSpecOf` 同一句：
 *  **按组重算**，不是把组里的行加起来（avg/比率加起来是错的），所以只把维度截到第一个。
 *
 *  维度 < 2 个时不查也不画：那种表的每一组就是一行本身，小计是重影。这条与渲染面
 *  `tableRenderRows`、cube 那条路 `cubeSubtotalsFor` 是同一条——手写 JSON 也一致。
 *  （AI 写了开关而维度不够时**不硬拒**：驳回整份报表的代价远大于一个不生效的开关。） */
export function subtotalsSpecOf(
  wanted: boolean,
  query: DatasetQuerySpec,
  spec: DatasetQuerySpec,
): DatasetQuerySpec | undefined {
  if (!wanted) return undefined
  const d0 = query.dimensions?.[0]
  if (d0 === undefined || (query.dimensions?.length ?? 0) < 2) return undefined
  if (!query.measures?.length) return undefined
  return { ...spec, dimensions: [d0], sort: undefined, limit: undefined }
}

/** 「这条查询」的键——取数记账与 effect 依赖比较都用它（见设计器那段取数注释）。
 *
 *  **只许有这一个出处。** 设计器打开时那份记账（屏幕上的数正是这些键换来的）与取数 effect 里
 *  那处一旦各写一份，形状稍有出入就是「每打开一次都把每一张卡片重查一遍」。多源那次改动往
 *  effect 那边加 `sheet` 时没加进初值，于是源上一律显式带 sheet 的新报表每次打开都全量重查
 *  ——重查的那一次结果又被记账判丢，屏幕上只剩一排转圈。
 *
 *  `wanted`（`extraQueries` 那个位掩码）也得进来：它不改 query，改的是**要发几条查询**。差这一位
 *  的话，拨开关那一趟 effect 会因为「这条查询我查过了」直接跳过。`| 0` 归一一下，让 undefined
 *  与 0 是同一个键——初值那处就是这么调的；也正因为归一，老调用点传的 `true`/`false`
 *  （`true | 0 === 1`）至今仍是同一个键，不必逐处去改。
 *
 *  下钻那条**路径**也要进来，而且是**显式**进来的：路径的值其实已经体现在改写后的 filters 里，
 *  但那是一条「同一条路径必然给出同一份查询」的**推理**，不是白纸黑字的判据——将来重写规则一变
 *  （比如某一步不再落成 filter），少查一次数的后果是「点了没反应」，而且只在第 2 层以后才出现。
 *  深度 0 时**一律归成 `null`**：不传 `drill`、传了空路径，两处必须是同一个键——否则设计器初值
 *  （拿的是没下钻的那份）与实际取数那趟（永远是空路径）对不上，**每打开一次报表就把每张卡片重查
 *  一遍**，正是这段注释上面讲的那种病。
 *
 *  `join` 同理得进来（关联源那份）：它**不在 query 里**（是 `dataset_query` 的兄弟入参），
 *  所以 `queryForSource` 一个字都不会因为它而变。不给它留位置的话，「给这份源新配了一条关联」
 *  在记账看来与从前逐字相同，那几张卡片就**停在旧数字上**——而这正是最坏的一种：屏幕上看着
 *  很正常，只是数字是关联之前的。链也一样：顺序换了、多接了一条，都是另一个键。
 *
 *  `spark`（迷你趋势那条轴）**同样非进来不可**，而且理由比上面几条更硬：它既不在 `query` 里，
 *  也不在 `extraQueries` 那位里——那一位只说「这张卡配了迷你趋势」，**配的是哪条轴、取几期**
 *  一概不体现。轴从「按月」改成「按年」时键不变，effect 就当「这条查询查过了」跳过，
 *  屏幕上那根折线**还是旧轴的**；`points` 更微妙：它压根不改发出去的查询（末几期是回来之后
 *  切的那一刀，见 `sparkSpecOf`），所以不把它放进来，改几期这个动作永远不会重算。
 *
 *  `pivot`（列轴那一维）**与 `spark` 同一条**，而且是这一族里最刺眼的一个：`extraQueries` 位 16
 *  只说「这张表要列合计」，**去掉的是哪一维**一个字都不体现。列轴从「地区」改成「月份」时那一组
 *  要重算（去地区算与前一次去月份算不是同一份数），而键不变 ⇒ effect 跳过 ⇒ 屏幕上那一列合计
 *  **还是上一个列轴的数**。它比 `spark` 那条更坏的一点是：折线画错了看得出来，一列数字错了
 *  看不出来（同一批行轴、同一个量纲，数值还都很合理）。
 *
 *  （`joinsOf` 归一之后的那一串——空的那份由调用方转成 `undefined`，与「没有这个入参」同一个键。）
 *
 *  `mfilter`（§22.5 读者拨的**指标门槛**）是**唯一一位不在 query 里的**：那一档只能等行回来再
 *  在客户端过一遍（`query_dsl.plan` 不认识 `having`），于是它变的时候这条查询看着与前一次**逐字
 *  相同**——不进键，设计器就会把它记成「问过了」直接 `continue`，屏幕上纹丝不动。与 `spark` /
 *  `pivot` 两条同一种毛病（都是「不在 query 里、却改数字」），只是这一位连 SQL 都不发。
 *  **由调用方算好四元组丢进来**（`ReportDesigner.mFilterValuesOf`）：这里不该反过来去读运行态。
 *  空数组归一成「没有」——这份报表没有指标筛选器时，那个键不该因为「传的是 `[]` 还是没传」而分家。 */
export function queryKeyOf(
  dsId: string,
  raw: DatasetQuerySpec,
  sheet?: string,
  extra?: DatasetQuerySpec['filters'],
  wanted?: number,
  drill?: DrillAsk,
  join?: ReportSourceJoin[],
  spark?: ReportSpark,
  pivot?: string,
  mfilter?: readonly unknown[],
): string {
  return JSON.stringify([
    dsId,
    queryForSource(raw, sheet, extra, drill),
    (wanted ?? 0) | 0,
    drill?.path?.length ? drill.path : null,
    join ?? null,
    spark ?? null,
    pivot ?? null,
    mfilter?.length ? mfilter : null,
  ])
}

/** 一份源 + 它认得的字段（`fieldsOfInspect` 的结果；还没拉回来时是 undefined）。 */
export interface SourceFields {
  id: string
  fields?: ReportFields
}

/** `reportSave` 的逐源句柄：`[{sourceId, datasetId}]`，只含**已经盖过 `datasetId`** 的那些。
 *
 *  多源时**非给不可**：sidecar 的 `_source_requests` 把「没有 `sources` 的请求」理解成
 *  「整份报表只有一份源」，于是每份源都拿第一个句柄去解析数据集——别的源的卡片会按第一份源的
 * 表报一串 UNKNOWN_FIELD，落盘时还把第一份的 datasetId 盖到别人头上。
 *  一份都没盖过（新建的空壳报表）时给空数组，调用方退回只给顶层句柄的旧形状。 */
export function sourceRefsOf(doc: ReportDoc): { sourceId: string; datasetId: string }[] {
  return (doc.dataSources ?? [])
    .filter((s): s is ReportSource & { datasetId: string } => !!s.datasetId)
    .map((s) => ({ sourceId: s.id, datasetId: s.datasetId }))
}

/** 这个字段名在这份源的清单里解析得出来吗。**与 sidecar 的 `_fields_resolve` 是同一件判断**
 *  （那边直接问 `plan_query({"dimensions": [field]})`，无错即算）：两边分家的话，设计器里
 *  「这条筛选器筛着谁」与产物里「它进了哪几份 cube」就会对不上——控件点得下去、导出后是哑的。
 *
 *  只认维度与物理列，**同名度量不算**：度量当维度探测在 `plan` 那边是明确报错的
 *  （`_validate_filter_field` 那句「是度量，筛选器只能建在维度上」就是这么来的）。物理列要收，
 *  是因为那边同样的报错话说的是「没有维度**或列**」——两样都当可筛的列，唯独度量不是。
 *
 *  导出给面板用：定了作用范围之后，得说得清「勾的这份源认不认这个字段」——那正是
 *  「为什么限定到 A 之后 B 的数字没动」的答案。 */
export function knowsField(fields: ReportFields | undefined, field: string): boolean {
  if (!fields) return false
  if (fields.dimensions.some((d) => d.name === field)) return true
  return (fields.columns ?? []).includes(field) && !fields.measures.some((m) => m.name === field)
}

/** 这个字段名是不是这份源的一个**指标**（§22.5 的指标筛选器筛的就是它）。
 *
 *  **与 `knowsField` 正好互补**：那个明确把同名度量排除在外（度量当维度探测在 `plan` 那边是
 *  报错的），而指标筛选器恰恰只要度量。两者都是「这份源认不认这个字段」这一个判断，只是
 *  问的是两种字段——所以由 `knowsFilterField` 按控件类型选一个，调用方不各自判一遍。 */
export function knowsMeasure(fields: ReportFields | undefined, field: string): boolean {
  if (!fields) return false
  return (fields.measures ?? []).some((m) => m.name === field)
}

/** 这一条筛选器**问的是哪种字段**：`number` 那一档问指标（比的是聚合之后的数），其余四档问
 *  维度/物理列。**这是 `knowsField` 与 `knowsMeasure` 之间唯一的分歧点**，写在一处——
 *  `filterHits`（这条筛得着哪几份源）与面板那句「勾中的源解析不出它」两处共用，各写一份的话
 *  「命中几份」与「哪几份真认得出」会对不上。 */
export function knowsFilterField(f: ReportFilter, fields: ReportFields | undefined): boolean {
  return f.control === 'number' ? knowsMeasure(fields, f.field) : knowsField(fields, f.field)
}

/** 这条筛选器筛得着哪几份源（返回源 id）。设计器的取数、筛选栏那句「命中几份」、以及
 *  「这份源有没有可筛的列」三处共用同一件事——照的是 sidecar 逐源编译 `filterGrain` 的口径。
 *
 *  - 写了 `sources` 的：按它限定，**认得与否都算**。那是用户明写的意图，认不出该由协议在保存时
 *    报出来（`FILTER_NOT_FILTERABLE`），这里悄悄跳过等于把一条错的控件当成好的放过去。
 *  - 没写的：**单源报表里照旧全吃**。这不是为了省一次查询——sidecar 单源时也是全吃
 *    （`_validate_filters` 只在字段解析不出来时报错，从不静默跳过），设计器这边少喂一条，
 *    预览的数字就与导出件分家了。
 *  - 多源时**按字段名自动**：这份源认得的才吃。字段清单还没拉回来（`fields` 为空）时一份都不吃，
 *    等清单到了再重查——短暂地多算一次，好过发一条必然报 UNKNOWN_FIELD 的查询出去。
 *
 *  「认得」由 `knowsFilterField` 按控件类型分（维度/物理列 vs 指标）：一条 `number` 筛选器指的
 *  是**指标名**，拿 `knowsField` 去问它永远是否——那份源一条都吃不到，控件当场变哑。 */
export function filterHits(f: ReportFilter, sources: readonly SourceFields[]): string[] {
  const auto = (s: SourceFields) => sources.length <= 1 || knowsFilterField(f, s.fields)
  return sources.filter((s) => (f.sources ? f.sources.includes(s.id) : auto(s))).map((s) => s.id)
}

/** 这条筛选器**明写**的那份作用范围里有没有这份源。**与 `filterHits` 是同一条规则的前半截**：
 *  写了 `sources` 就按它限定，没写的一律为真（「自动」那一半要字段清单，`filterHits` 才判得了）。
 *
 *  为什么单拎出来：`filterHits` 要一份份源的字段清单，而有三处调用点手上只有**一个**源 id
 *  ——`valuesOfCube`（画布预览按份取数）、产物里那几张 `MFILTERS[sid]`（烘的时候按源分桶）、
 *  以及设计器 DuckDB 那条回落路。为了一个 `includes` 去凑一份字段清单，只会让那三处各写一遍
 *  同一个判断，而**写漏的那一处就是「限定到 A 的阈值顺带筛掉了 B」**——屏幕上看得见的分家。
 *
 *  「自动」那一档这里回 `true` 是**故意放行**：指标那一档到了执行点还有一道闸
 *  （`measureHavingOf` 看的是这张卡视图的 `measures`，逐卡判），比按源判更准；
 *  没有那道闸的维度档压根不走这里。 */
export function filterInSource(f: ReportFilter, sourceId: string): boolean {
  return !f.sources || f.sources.includes(sourceId)
}

/** 概览里那些**能分桶**的列的类型名。**与 `query_dsl._NUMERIC_TYPES` 同值**——分桶那个
 *  `CASE WHEN col < e` 比的是数值大小，非数值列比出来的是字符串序（「100 在 9 前面」），
 *  所以那一边报 `BIN_NOT_NUMERIC`。这里只是**别把配得上、存不下去的选项摆出来**
 *  （与 `dateLikeColumns` 同一条规矩：判据在 sidecar，客户端照抄一份用来决定控件出不出现）。 */
const NUMERIC_TYPES = ['number', 'currency', 'percentage']

/** `datasetInspect` 的概览 → 设计器要的字段清单。`sheet` 给了就取那一张，不给就取第一张
 *  ——与建报表时（`reportFieldsOf`）同一口径：不带 sheet 的 query 打在第一张有数据的表上，
 *  用别的 sheet 的列名拼默认查询过不了校验。
 *
 *  **给了 `sheet` 而那张表不在时返回 undefined，不回落到第一张**：回落等于把 B 那列的清单
 *  印在 A 的卡片上，用户照着选完，保存时才报 UNKNOWN_FIELD——错在很远的地方才炸。
 *
 *  `ok:false` 是**返回值**不是抛错（sidecar 的 `_err` 给的是 `{ok:false, category, markdown}`），
 *  两条路径在这里一视同仁地当作「没拿到」。 */
export function fieldsOfInspect(ins: DatasetInspectResult, sheet?: string): ReportFields | undefined {
  const sheets = ins.ok ? ins.sheets ?? [] : []
  const pick = sheet ? sheets.find((s) => s.name === sheet) : sheets[0]
  if (!pick) return undefined
  return {
    dimensions: pick.dimensions.map((name) => ({ name })),
    // **指标名背后的物理列**也带着：维度/指标互斥要按列判（同一列只能待在一处）。
    // 新模型的名字就是表头，这时不重复写 `column`（老形状逐字不变）；只有名字与列不同
    // （老模型的 `数量合计`、关联源的前缀名）才带上，互斥判据才不会把两个名字当成两列。
    measures: pick.measures.map((name) => {
      const col = pick.measureColumns?.[name]
      return col && col !== name ? { name, column: col } : { name }
    }),
    // 物理列名单独带着：设计器的字段下拉念的是它，属性面板的「自定义聚合」写的是
    // `{agg, column}`，那里的 column 也必须命中物理列，语义层的度量名在那儿是无效取值。
    columns: pick.columns.map((c) => c.name),
    // 哪些列能当日期用（看值不看列名，判据在 sidecar）。粒度控件只对它们出现——
    // `2024-03-15` 这种文本列同样在里面，这正是「表头不一定叫日期」的落点。
    dateLikeColumns: pick.columns.filter((c) => c.dateLike).map((c) => c.name),
    // 哪些列能分桶（A4）。与上一行同一条规矩：判据在 sidecar，这里照抄一份决定「分档」控件
    // 出不出现。**缺省 = 拿不到**（老 sidecar 的概览里没有 `type`）→ 那份清单是空的，
    // 于是分档入口整片不出现：与「粒度控件对认不出的列不出现」同一个取向。
    numericColumns: pick.columns.filter((c) => NUMERIC_TYPES.includes(c.type)).map((c) => c.name),
    // 维度名 → 类型/日期轴单位。**只给存量字段兜底**：老文档里写的 `订单日期月` 不在上面的
    // 真实列清单里，选择器得能把它显示出来（见 ReportFilterPanel 的孤儿选项）。
    // 缺省就**整个键不给**（老 dataset 没有这一项）。
    ...(pick.dimensionKinds ? { dimensionKinds: pick.dimensionKinds } : {}),
  }
}

/** `datasetInspect` 的**详情形** → 设计器要的字段清单。**关联源专用**。
 *
 *  带 `join` 的那次 `inspectDatasetById` 回的是详情形——`columns` / `dimensions` / `measures`
 *  三个平铺键，没有 `sheets`（见 sidecar 的 `_inspect_joined`）。那个形状 **`fieldsOfInspect`
 *  读不出来**（它读的是概览那份 `sheets[]`），于是关联源的字段清单得走这一支。
 *
 *  两种形状的差别不止在层数：概览那边 `dimensions` / `measures` 是**名字数组**、维度类型由
 *  `dimensionKinds` 单独给；详情这边它们是**对象数组**（`SemanticDimension` / `SemanticMeasure`），
 *  而 `dimensionKinds` 压根没有。所以这里把 sidecar 的 `_dimension_kinds` 那条算式照抄一遍：
 *  维度类型取**物理列**的类型（`d.column` 去 `columns` 里查），不是模型里那个——日期轴在模型里
 *  一律写 `"date"`，而文本存的日期（`2024-03-15` 那种）物理上是 `string`，`query_dsl` 判范围
 *  算子用的正是物理类型。照模型抄，界面上会给出一个「配得上、存不下去」的日期控件。
 *
 *  **拿不到就不给**（`ok:false`、或一个键都没有）：调用方按「还没拉到」处理，与 `fieldsOfInspect`
 *  同一口径。 */
export function fieldsOfJoined(ins: DatasetInspectResult): ReportFields | undefined {
  if (!ins.ok) return undefined
  const columns = ins.columns ?? []
  if (!columns.length) return undefined
  const dimensions = (ins.dimensions ?? []).filter((d) => d && d.name)
  const phys: Record<string, string> = {}
  for (const c of columns) phys[c.name] = c.type
  /** 兜底：详情形里没有 `dimensionKinds` 时，按交出来的维度自己拼一份（老 sidecar）。
   *  有它就用它——**轴名只在那份额外清单里**（`dimensions` 只交表头），日期链与存量轴名的
   *  选择器粒度都靠它；少了它就等于关联源上的日期钻取悄悄消失。 */
  const fromDims: Record<string, DimensionKind> = {}
  for (const d of dimensions) {
    fromDims[d.name] = { type: phys[d.column] ?? d.type ?? 'string', transform: d.transform, column: d.column }
  }
  const kinds = ins.dimensionKinds ?? fromDims
  return {
    dimensions: dimensions.map((d) => ({ name: d.name })),
    // 详情形本来就是对象数组，直接带出 `sourceColumn`（与 `fieldsOfInspect` 的口径一致）。
    measures: (ins.measures ?? []).filter((m) => m && m.name)
      .map((m) => ({ name: m.name, column: m.sourceColumn ?? m.name })),
    columns: columns.map((c) => c.name),
    dateLikeColumns: columns.filter((c) => c.dateLike).map((c) => c.name),
    numericColumns: columns.filter((c) => NUMERIC_TYPES.includes(c.type)).map((c) => c.name),
    ...(Object.keys(kinds).length ? { dimensionKinds: kinds } : {}),
  }
}

/** 关联键的一对（`ReportSource.join.on[]` 里的一项）。 */
export interface JoinKey {
  /** 主表（左）的**物理列名** */
  left: string
  /** 关联表（右）的**物理列名**，**不带前缀**（前缀只加在视图的列名上，见 `ReportJoinModal`） */
  right: string
}

/** 界面上**正在配**的那条关联。它与 `ReportSourceJoin` 逐字段同名，差的只是**允许半成品**：
 *  配的过程中「关联表还没选」「键只填了一边」都是常态，而落到文档里的那个形状一个都不许有
 *  （`with.datasetId` 空串、`on` 里一条半空的都存不下去——`_validate_join` 当场拒）。
 *  所以草稿单独一个形状，落地那一刻由 `joinOfDraft` 收口。 */
export interface JoinDraft {
  /** 关联表所在的**数据集**。还没选文件时是 `undefined`——那一步之前它无从谈起。 */
  datasetId?: string
  /** 关联表的表名。 */
  sheet?: string
  /** 关联键，**可加多组**。只填了一边的行留在草稿里（界面上那一行还在），落地时丢掉。 */
  on: JoinKey[]
  type: 'left' | 'inner'
}

/** 文档里那条 `join` → 界面上的草稿。**没有关联时给一条空白的**（一行键、左连接）——
 *  「改」与「新建」两条路因此共用同一个初值口径，不会出现「新建时有一行空键、改时一行都没有」。 */
export function joinDraftOf(join?: ReportSourceJoin): JoinDraft {
  if (!join) return { on: [{ left: '', right: '' }], type: 'left' }
  return {
    datasetId: join.with.datasetId,
    sheet: join.with.sheet,
    on: join.on.map((p) => ({ left: p.left, right: p.right })),
    type: join.type,
  }
}

/** 草稿 → 文档里那条 `join`。**还差东西就返回 `undefined`**（关联表没定、或一组完整的键都没有），
 *  调用方据此决定「确定」那颗灰不灰。
 *
 *  空白一律 `trim` 掉再判：下拉里选出来的名字不会有空格，而**手写进文档的那份**（AI 写的、
 *  上一版界面写的）可能有——两边判据一致，用户才不会遇到「界面上看着填好了、确定却灰着」。
 *  只填了一边的键行丢掉（不是报错）：那是「加了第三组但还没选完」，不是一条错的关联。 */
export function joinOfDraft(draft: JoinDraft): ReportSourceJoin | undefined {
  const datasetId = (draft.datasetId ?? '').trim()
  const sheet = (draft.sheet ?? '').trim()
  if (!datasetId || !sheet) return undefined
  const on = draft.on
    .map((p) => ({ left: (p.left ?? '').trim(), right: (p.right ?? '').trim() }))
    .filter((p) => p.left && p.right)
  if (!on.length) return undefined
  // `type` 只在两档里取：草稿来自界面上那颗单选，写侧不该造出第三档（`full` / `right` 由
  // `report_schema` 的 BAD_JOIN_TYPE 拒，见 A1.5）。
  return { with: { datasetId, sheet }, on, type: draft.type === 'inner' ? 'inner' : 'left' }
}

/** 「关联后 / 主表」到几倍以上就用 warn 色（A1.6）。
 *
 *  **这只是上色，不改任何行为**：真闸在 sidecar 的 `MAX_JOIN_ROWS`（20 万行），而这条线是
 *  「多半配错了」的经验线——一个客户对多张订单是正常的（放大两三倍），一个订单对一个客户也对，
 *  但五倍以上多半是关联键选错了列。判错了代价只是一处颜色，判据因此可以糙。 */
export const JOIN_ROW_WARN_RATIO = 5

/** 这份源声明的**那一串**关联（0 条 / 1 条 / 任意多条）。
 *
 *  **读侧只有这一个归一入口**（写侧恒写数组，见 `ReportSource.join`）：文档里那个键可能是数组
 *  （面板写的），也可能是**一个对象**（A1 时期的面板写的、AI 写的、手改的存量定义）——两者在
 *  sidecar 里是同一件事（`report_join.joins_of`），在界面上也该是同一件事。少了这一步，凡是
 *  「拿 `s.join` 当一条来读」的地方（右栏那张卡、预览弹窗、取数那几处）都会在存量报表上静默
 *  少掉那条关联，而屏幕上一切正常。 */
export function joinsOf(source: { join?: ReportSourceJoin | ReportSourceJoin[] } | undefined): ReportSourceJoin[] {
  const j = source?.join
  if (!j) return []
  const list = Array.isArray(j) ? j : [j]
  return list.filter((x): x is ReportSourceJoin => !!x && typeof x === 'object' && !Array.isArray(x))
}

/** 喂给 sidecar 与记账的那个 `join` 入参：某份源声明的那一串关联，**空的那一份给 `undefined`**。
 *  源 id 是文档里的键，所以要这份文档一起进来——与 `joinOfComponent` 那种「顺着卡片找源」的写法
 *  不同，取数那边手上本来就有源 id。
 *
 *  **空的一律是 `undefined` 而不是 `[]`**：这不是风格，是协议——`dataset-inspect` 那边「带了
 *  `join`」就要求同时写 `sheet`（否则 `ARG_INVALID`），一个空数组会被它读成「带了 join」，
 *  于是没配关联的源在**不带 sheet** 的那条路上（存量源那条老路径）当场报错。 */
export function joinOfSource(doc: ReportDoc, sourceId: string | undefined): ReportSourceJoin[] | undefined {
  const joins = joinsOf((doc.dataSources ?? []).find((s) => s.id === sourceId))
  return joins.length ? joins : undefined
}

/** 报表里**同一张表**那份源的 id（`commitJoin` 用它决定「就在这份源上落关联」还是「新加一份」）。
 *  `sheet` 两边都缺省才算同一张：整份模型交给 plan 那种存量源（没写 sheet）与点名某张表的源
 *  不是一回事，认错了就是把关联落在了一份「本来查的是别的表」的源上。 */
export function sourceIdOfTable(doc: ReportDoc, datasetId: string, sheet?: string): string | undefined {
  return (doc.dataSources ?? []).find((s) => s.datasetId === datasetId && (s.sheet ?? undefined) === (sheet ?? undefined))?.id
}

/** 一条链上那几张表，**按连接顺序**：链头是主表，然后每一条的右表（段数 = 前面几条 + 2）。
 *
 *  **链上第 k 条的左边不是主表本身**、而是前 k−1 条之后那张视图，所以前面那几段也在里面：
 *  只写「客户 ⇄ 区域」等于说它是一次两表关联（§21.4）。名字缺一个（存量源没写 `sheet`、
 *  或那条关联没写 `with.sheet`）就**少一段**，不猜、也不留空位。
 *
 *  两个窗都读它、且都**逐段摆**（`JoinChainLine`）：只读的「查看关联」窗与「编辑关联」弹窗的
 *  内容区顶上那一条。2026-09-26 深夜之前还有一个 `joinChainNames`（`join(' ⇄ ')` 成一整句）给
 *  编辑窗的**标题**用——标题改成固定四个字之后那个用法一个读者都没有了，**整只删掉**（§21.20）：
 *  留着它就等于给「把整串表名拼成一句话」留了一条随时会被人再捡起来的路。 */
export function joinChainTables(
  left: string,
  prior: readonly ReportSourceJoin[],
  join?: ReportSourceJoin,
): string[] {
  return [left, ...prior.map((j) => j.with?.sheet ?? ''), join?.with?.sheet ?? ''].filter(Boolean)
}

/** 给某份源落一串关联 / 摘掉它的关联。**只动这一个字段**，卡片、筛选器、别的源一个字不改。
 *
 *  传进来的就是**这一串的全部**（改一条、删一条、加一条都由调用方先算好新数组）：写侧只有一个
 *  入口，「第 i 条」这种下标就不会在四个调用点各算一遍。空数组 = 摘掉（`setSourceJoin(doc, id)`）。
 *
 *  摘的时候是**删键**不是写 `[]` / `undefined`：文档要过 `docDirty` 的 JSON 串比对与 sidecar
 *  那边的键白名单，「存在但为空」与「压根没有」在两边都不是一回事（同 `removeSource` 那条纪律）。
 *  源 id 找不到就原样返回**同一个引用**——调用方那边才不白标一次脏。 */
export function setSourceJoin(doc: ReportDoc, sourceId: string, joins?: readonly ReportSourceJoin[]): ReportDoc {
  const sources = doc.dataSources ?? []
  if (!sources.some((s) => s.id === sourceId)) return doc
  const next = (joins ?? []).filter(Boolean)
  return {
    ...doc,
    dataSources: sources.map((s) => {
      if (s.id !== sourceId) return s
      if (next.length) return { ...s, join: [...next] }
      const { join: _dropped, ...rest } = s
      return rest as ReportSource
    }),
  }
}

/** 报表级筛选器的**默认值**编译出来、按源分好：每份源该并进它组件查询里的那几条条件。
 *
 *  **这是「屏幕上」与「导出件」之间最后一道缝**：画布预览（`valuesOfCube(…,
 *  initialFilterState(filters))`）与 HTML 产物里的 runtime（`selectionOf(report.filters)`）
 *  起手都是这份默认值，而导出的取数原先根本不并它——于是「报表里写着默认值、导出件却是全部
 *  数据」。sidecar 那边合的是同一件事（`report_cube._compiled_filters` + `_slice_for_source`），
 *  两边各写一遍必然分家，所以规则照抄 `filterHits` 那一份，一个字都不新发明。
 *
 *  `fieldsBySource` 只给**多源**用：单源那条规则是「全吃」，与字段无关；多源的「按字段名自动」
 *  要清单，缺一份就一份都不吃（宁可少并，也不发一条必然报 UNKNOWN_FIELD 的查询出去）。 */
export function filterExtrasBySource(
  doc: ReportDoc,
  fieldsBySource: readonly SourceFields[] = [],
): Record<string, NonNullable<DatasetQuerySpec['filters']>> {
  const out: Record<string, NonNullable<DatasetQuerySpec['filters']>> = {}
  const filters = doc.filters ?? []
  if (!filters.length) return out
  const sources: SourceFields[] = (doc.dataSources ?? []).map((s) => ({
    id: s.id,
    fields: fieldsBySource.find((f) => f.id === s.id)?.fields,
  }))
  const state = initialFilterState(filters)
  for (const s of sources) {
    const mine = filters.filter((f) => filterHits(f, sources).includes(s.id))
    const extra = compileFilters(mine, state)
    if (extra.length) out[s.id] = extra
  }
  return out
}

/** 把**一张卡片**按给定字段清单重绑：查询按新字段重拼，另有两处要随之清干净，否则保存会被协议
 *  **拒掉**（那不是「没生效」，是存不下去）：
 *  - `format`（条件格式）：规则的 `col` 写的是旧源的输出列名 → `UNKNOWN_COLUMN`；
 *  - `chart.series`：组合图的系列要与度量列一一对应，重绑后度量变少时多出来的项无从对应
 *    → `BAD_CHART_SERIES`。**只在真会超的时候删**——比度量少的 series 是合法的（其余走缺省），
 *    删掉等于凭空改了外观。
 *
 *  版式、图型、文本样式、`data.values` 都不动：它们说的是「长什么样」与「上次查到什么」，
 *  与数据源是谁无关。`data.source` 也不动——调用方（换源那条路）自己覆盖，因为「重绑到哪份源」
 *  是它的决定，不是这里能猜的。
 *
 *  拿不到字段清单（inspect 失败）时落回 DSL 的兜底查询：留一坨旧列名只会炸一串 UNKNOWN_FIELD。 */
export function rebindComponent(c: ReportComponent, fields?: ReportFields): ReportComponent {
  const query = defaultQuery(c.type, fields, c.chart?.type)
  if (!query) return c // 文本组件没有 data，压根不取数
  const next: ReportComponent = { ...c, data: { ...(c.data ?? {}), query } }
  // 删键而不是置 undefined：`docDirty` 比的是 JSON 串，`undefined` 本来就会被 stringify 丢掉，
  // 但设计器里别的地方会读到这个对象本身
  delete next.format
  const chart = c.chart
  if (chart?.series && chart.series.length > query.measures.length) {
    const trimmed = { ...chart }
    delete trimmed.series
    next.chart = trimmed
  }
  return next
}

/** 换源：把 `dataSources` 换成**唯一**这一份新源，并把每个组件的查询按新源的字段重绑。
 *
 *  连查询一起换掉是刻意的：留着旧列名只会炸一串 UNKNOWN_FIELD，而换源本来就意味着重新绑定。 */
export function rebindSource(
  doc: ReportDoc,
  sourceId: string,
  datasetId: string,
  fields?: ReportFields,
): ReportDoc {
  const dataSources = [{ id: sourceId, datasetId }]
  const next: ReportDoc = {
    ...doc,
    dataSources,
    pages: (doc.pages ?? []).map((p) => ({
      ...p,
      components: (p.components ?? []).map((c) => {
        const rebound = rebindComponent(c, fields)
        // 只剩这一份源了，所以那张卡片显式写着的那份（可能正是刚被换掉的那份）要一起改过来，
        // 不能靠 `rebindComponent`——它按契约不碰 `data.source`。
        return rebound.data ? { ...rebound, data: { ...rebound.data, source: sourceId } } : rebound
      }),
    })),
  }
  // **筛选器整块丢掉**，不是「留着让用户改」：它的 `field` 指着旧源的列名，留着会被
  // `_validate_filter_field` 判成 FILTER_NOT_FILTERABLE——那是**存不下去**，不是「没生效」。
  // 而保留一部分（新源里碰巧还叫这个名字的那些）更坏：用户看到筛选栏还在，以为没动过，
  // 数字却换了口径。换源的语义本来就是「重新绑定整张报表」，筛选器与组件查询一样在重绑范围里。
  delete next.filters
  // **旧哈希也丢掉**：它描述的是上一份数据。留着的话，打开时「哈希对得上 → 读 dataset」那条路
  // 会把磁盘上那份**上一版**的物化数据当成新的用——数字全是旧的，界面上却没有任何异常。
  // 丢掉只是让下一次保存重算一遍（本来就要重算），代价为零。
  delete next.dataHash
  return next
}

/** 「加一份源」要的东西：`importDataset` + `inspectDataset` 拉回来的那几件。 */
export interface NewSource {
  /** 逻辑名，由 `sourceNameOf(fileName, sheet)` 算出来交给这里。撞名时这里会往后编号。 */
  id: string
  datasetId: string
  /** 这条源取的是哪张表。**设计器新加的源一律给**（挂一个文件 = 把它每张表各挂一条）。 */
  sheet?: string
  /** 新源的字段清单（`fieldsOfInspect` 的结果）。 */
  fields?: ReportFields
  /** 这一串关联一起落进新源（`ReportJoinModal` 那条路）。**加一份带关联的源 = 多一张表**，
   *  它自己的字段清单由设计器随后那次 join 版 `datasetInspect` 拉回来。 */
  join?: ReportSourceJoin[]
}

/** 加一份源。**组件一个字不改，只认领「现在没有归属」的那些卡片**——
 *  有主的卡片绑的是别的源，动了它就等于偷偷换了口径。
 *
 *  「没有归属」= `data.source` 指着一份不存在的源（上一份源被删了），或者压根没写而文档里
 *  本来就没有源。第二种正是「解绑之后重选一份源」那条路：卡片全都没主，于是整张报表重绑回来，
 *  与旧的 `rebindSource` 行为一致。 */
export function addSource(doc: ReportDoc, src: NewSource): ReportDoc {
  const existing = doc.dataSources ?? []
  const id = uniqueSourceId(existing.map((s) => s.id), src.id)
  const source: ReportSource = { id, datasetId: src.datasetId }
  // 线上一定会带上（设计器挂一个文件就是把每张表各挂一条）；缺省那条是给存量文档留的——
  // 「整份模型交给 plan」是它们的老路径（见 `ReportSource.sheet`）。
  if (src.sheet) source.sheet = src.sheet
  // 关联跟着源一起落：它描述的就是**这份源**（一条链，条数不限；真正的闸是关联后的行数），
  // 不是卡片上的东西。
  if (src.join?.length) source.join = [...src.join]
  return {
    ...doc,
    dataSources: [...existing, source],
    pages: (doc.pages ?? []).map((p) => ({
      ...p,
      components: (p.components ?? []).map((c) => {
        const owner = c.data?.source
        const orphan = owner ? !existing.some((s) => s.id === owner) : existing.length === 0
        if (!orphan) return c
        const rebound = rebindComponent(c, src.fields)
        if (!rebound.data) return rebound
        return { ...rebound, data: { ...rebound.data, source: id } }
      }),
    })),
  }
}

/** 删一份源。**卡片留着**，绑过它的那些连 `data.source` 一起留着（指向一个已经不存在的 id）——
 *  那不是遗漏，是刻意的：摘掉这个键会让它悄悄落到第一份源上，而它的 `query` 里全是被删那份源的
 *  列名，于是「存不下去」变成「存下去了但数字不对」。指向空 id 时保存会被拒（`UNKNOWN_SOURCE`）
 *  并**指出是哪几张卡片**，那正是该发生的事。
 *
 *  筛选器按**作用范围**裁：范围里还有别的源就只把这一份摘掉，一份都不剩了就整条丢掉——它要么
 *  筛不出东西，要么 `field` 指着旧源的列名（`FILTER_NOT_FILTERABLE`），留着都是存不下去。
 *  顶层 `dataHash` 只在**一份源都不剩**时丢：它描述的是第一份源，源没了它便无所指。 */
export function removeSource(doc: ReportDoc, sourceId: string): ReportDoc {
  const sources = doc.dataSources ?? []
  if (!sources.some((s) => s.id === sourceId)) return doc // 同一个引用：调用方那边才不白标一次脏
  const dataSources = sources.filter((s) => s.id !== sourceId)
  const next: ReportDoc = { ...doc, dataSources }
  // 判「这条筛选器还筛得着东西吗」要比**活着的那些源**，不能只比「范围里有没有别人」：
  // 范围指着「库存」而库存正是刚被删的那份时，`some(id => id !== 删掉的)` 会说是——留下一条
  // 谁都不认的控件。
  const aliveIds = dataSources.map((s) => s.id)
  const hasTaker = (f: ReportFilter) => (f.sources ?? aliveIds).some((id) => aliveIds.includes(id))
  const filters = (doc.filters ?? []).filter(hasTaker)
  if (filters.length) {
    next.filters = filters.map((f) => {
      if (!f.sources) return f
      const kept = f.sources.filter((id) => id !== sourceId)
      return kept.length === f.sources.length ? f : { ...f, sources: kept }
    })
  } else {
    delete next.filters
  }
  if (!dataSources.length) delete next.dataHash
  return next
}

/** 拖拽排序：把某份源在 `dataSources` 里挪到另一份的位置上（右栏那一列可拖，见 `SortableList`）。
 *
 *  **排序之前先把「缺省源」钉死**——这是这个函数唯一有分量的地方。
 *  `sourceIdOfComponent` 的口径是「卡片没写 `data.source` 时 = **第一份源**」，而 `addComponent`
 *  在单源报表上**刻意不写**那个键（见它的注释）。于是「先建卡片、后加第二份源」的报表里躺着一批
 *  没有归属的卡片，它们的归属是**由数组顺序暗指的**：把别的源拖到第 0 位那一刻，那批卡片当场换
 *  口径——列名对不上，保存被拒（UNKNOWN_FIELD），而症状出现在**别处**（人在拖列表，报错说的是
 *  某张卡片字段不存在）。所以这里先按**老的第一份源**给它们补上显式的 `data.source`，再动数组：
 *  拖完之后每张卡片都写着自己是哪份源的，顺序爱怎么变怎么变。
 *
 *  补的是**取值不变的那一个**（原先暗指 A，现在明写 A），文档在语义上一字未改，只是那批卡片从此
 *  多一个键。**不给文本组件补**（它压根没有 `data`）：那类组件不取数，凭空多一层 `data` 只会让
 *  「缺省 = 第一份」这条暗规则多一个莫名其妙的持有者。
 *
 *  挪法是**搬家不是换位**（与 `reorderPage` 同一条）：`[A,B,C]` 把 C 拖到 A 的位置得 `[C,A,B]`，
 *  不是 `[C,B,A]`。越界与「拖回原位」一律返回**同一个引用**——调用方那边的 `update` 才不会白标
 *  一次脏、白记一步撤销。 */
export function reorderSource(doc: ReportDoc, sourceId: string, toId: string): ReportDoc {
  const sources = doc.dataSources ?? []
  const from = sources.findIndex((s) => s.id === sourceId)
  const to = sources.findIndex((s) => s.id === toId)
  if (from < 0 || to < 0 || from === to) return doc
  // 那些没写 `data.source` 的卡片暗指的是**老的第一份**，不是新顺序里的第一份——这里取的是动
  // 数组**之前**的 `sources[0]`，顺序错了就是「钉死的那一刻顺便把它们改绑了」。
  const carried = sources[0].id
  const moved = [...sources]
  const [one] = moved.splice(from, 1)
  moved.splice(to, 0, one)
  const pages = pinDefaultSource(doc, carried)
  return pages ? { ...doc, dataSources: moved, pages } : { ...doc, dataSources: moved }
}

/** 给「没写 `data.source` 的卡片」补上它这一刻暗指着的那份源。一处都没补上时返回 `null`——
 *  调用方据此保住 `pages` 那个引用（没动过的东西不该换一个身份）。 */
function pinDefaultSource(doc: ReportDoc, sourceId: string): ReportPage[] | null {
  let any = false
  const pages = (doc.pages ?? []).map((p) => {
    let touched = false
    const components = (p.components ?? []).map((c) => {
      if (!c.data || c.data.source) return c
      touched = true
      return { ...c, data: { ...c.data, source: sourceId } }
    })
    if (!touched) return p
    any = true
    return { ...p, components }
  })
  return any ? pages : null
}

/** 撞名的第二份源往后编号：`订单` → `订单 2` → `订单 3`。项目里两个文件夹各有一份同名表是常事
 *  （`sourceNameOf` 只看文件名，看不见文件夹），而 id 是文档里的键，重不得。 */
function uniqueSourceId(taken: readonly string[], want: string): string {
  if (!taken.includes(want)) return want
  for (let i = 2; ; i += 1) {
    const candidate = `${want} ${i}`
    if (!taken.includes(candidate)) return candidate
  }
}
