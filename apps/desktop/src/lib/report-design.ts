/** 可视化设计器的**文档级**编辑（纯函数，能单测——本仓没有 jsdom，组件测不了、纯函数测得了）。
 *
 *  与 `report-layout.ts` 的分工：那边是栅格规则（越界/重叠/吸附），这边是「往文档里增删改」。
 *  设计态画布与属性面板都只调这里，组件本身不直接改 doc——这样每条改动都能被单测覆盖，
 *  也保证「AI 写的 JSON」与「手工点出来的 JSON」是同一套结构（用户的核心要求：两者互通）。
 *
 *  协议的真源仍是 sidecar 的 `office_service/report_schema.py`：这里镜像它的「一页至少一个
 *  组件、至少一页」，后者是**结构性**约束——所以 `removeComponent` / `removePage` 在会破约束时
 *  **原样返回**，由调用方把按钮置灰。（**「多少」这一类上限两条都撤了**：40 组件 2026-09-26、
 *  12 页 2026-10-09，各自的理由见 `addPage` 那段。）
 *  （`removePage` 还多挡一条**产品**约束——「正文至少留一页」，侧车管不着，见它自己的注释。）
 */
import { GAP_PX, GRID_COLS, MAX_COL_W, MIN_COL_W } from './report-chart'
import { DEFAULT_SHARED_THEME } from './report-theme'
import { pageSizeOf } from './report-cell'
import { CHART_NEEDS } from './report-chart-types'
import { defaultComponentSize, kindOf, takesData } from './report-component-types'
import {
  MAX_PANELS,
  MAX_PANEL_DEPTH,
  PANEL_HEADER_ROWS_DEFAULT,
  PANEL_PAD_DEFAULT,
  childrenOf,
  declaredOwnerOf,
  frameIdsOf,
  pageBoxOf,
  panelChildrenOf,
  panelDepth,
  panelOwnerOf,
  panelsOfPage,
  placementOf,
  renderLayerOf,
} from './report-panels'
import {
  MAX_LAYOUT_H,
  canPlace,
  contains,
  flowPack,
  flowPackPinned,
  inBounds,
  isPanelHolding,
  overlaps,
  panelHeaderRowsOf,
  type PlacedComp,
  panelInnerOf,
  sameLayout,
  wrapRect,
} from './report-layout'
import type { Box, GridPlacement } from './report-panels'
// **逐级点法**（2026-09-25）：面板那颗八档下拉的读写都过下面那几个纯函数，所以要 `DRILL_HOWS`
// 与 `STEP_ACTS` 两张表 + 读侧那条回落（`legacyActOf`）。**方向是 report-design → report-drill**：
// 反过来会让 `report-drill` 依赖写侧（那边的注释写着这条 import 方向）。
import { DRILL_HOWS, STEP_ACTS, legacyActOf } from './report-drill'
import type {
  DatasetQuerySpec,
  DimensionKind,
  DrillHow,
  DrillStepAct,
  DrillStepSpec,
  MeasureExpression,
  MeasureItem,
  ReportChart,
  ReportChartType,
  ReportComponent,
  ReportComponentType,
  ReportDoc,
  ReportFormatRule,
  ReportJump,
  ReportLayout,
  ReportPage,
  ReportPanel,
  ReportTableSpec,
} from './office-client'

/* **`MAX_PAGES` 2026-10-09 撤了**（用户：「正文页和视图都不要限制页数」）。
 *
 *  从前这里有一条 `MAX_PAGES = 12`（与 sidecar 的 `report_schema.MAX_PAGES` 同值：超了由
 *  `reportSave` 报 `TOO_MANY_PAGES`，客户端先挡一道），正文页与视图页**共用这一个池子**。
 *  它与上一轮（2026-09-26）撤掉的 `MAX_COMPONENTS = 40` / `MAX_LAYOUT_BOTTOM = 60` 是同一条
 *  口径——页与卡片的多少是作者自己的事，不是渲染能力的边界。
 *
 *  **三层要一起撤**（少撤一层就留下「改得动、存不了」）：这里、sidecar 的 `report_schema`
 *  （那条真的会把保存驳回）、以及两栏「新建」的置灰判据。撤掉之后 `addPage` **恒成功**，
 *  清单靠**框内滚动**限高（`ReportSettingsModal.LIST_BOX`：超过 10 行在框里滚）。 */

/** 筛选器格子**只有一行高**时的紧凑内边距（像素，上下那一档）。
 *
 *  一行的格子是 48px。扣掉常态那圈 `10px 12px` 的内边距与两条边框，内容盒只剩 **26px**，而一排
 *  控件本身就要 **27px**——**连装上都要靠挤**，更别说「垂直对齐」了：对齐得有富余才分配得出位置，
 *  那时是 −1px。把这一档的内边距收到 4px，内容盒就有 38px，控件行 27px，**留出 11px 的富余**
 *  （两行时是 59px）。
 *
 *  **只在这一档收**：两行及以上的筛选器格子照旧 `10px 12px`，与别的卡片一字不差——所以这个常量
 *  只管「一行」这唯一一种被挤扁的情形，不牵动任何存量报表的观感。左右也不动，保持 12 与邻卡对齐。 */
export const TIGHT_FILTER_PAD = '4px 12px'

/** 这一格是不是「一行高的筛选器格子」——只有它该吃上面那个紧凑内边距。
 *  **产物与设计器共用这一条判据**：两边各写一遍的话，迟早出现「画布上还挤着、导出件已经松开了」。 */
export function isTightFilter(comp: ReportComponent, layout: ReportLayout): boolean {
  return comp.type === 'filter' && layout.h === 1
}

/** 文本组件的兜底内容。协议要求 `text` 非空，而面板入口都会传本地化文案进来——
 *  这里只是直接调这些函数（测试、将来的其它入口）时的源语言缺省，同 report-chart.EMPTY_CELL。 */
const FALLBACK_TEXT = '文本'

/** 标题条的兜底那一句话（2026-10-13）。与 `FALLBACK_TEXT` 同一条口径：面板入口都会传本地化
 *  文案进来，这里只是直接调 `addComponent` 时的源语言缺省。**不能拿 `FALLBACK_TEXT` 顶**——
 *  「文本」摆在一张标题条上什么都没说明，而这块卡的全部内容就是那一句话。 */
const FALLBACK_HEADING = '小标题'

export interface ReportFields {
  dimensions: { name: string }[]
  /** 指标名 + 背后的物理列。**新模型的名字就是表头**（`column === name`）；带 `column` 是为了
   *  「维度/指标互斥」——同一列在一张卡上只能当其中一种，指标下拉要按它排掉已经选进维度的列。 */
  measures: { name: string; column?: string }[]
  /** 物理列名（`datasetInspect` 概览里的 `columns[]`）。**设计器里所有字段下拉都念这份清单**。
   *  2026-10-17 起语义层的 `dimensions` 也只交表头（`订单日期月` 这类轴名只留在模型内部，
   *  给存量定义与下钻用），但这份物理列清单仍是**唯一**的全集：分组、筛选、自定义聚合的
   *  `column` 都从它来。
   *
   *  「自定义聚合」也用它：裸名字与语义层度量名走 `ref`，而内联 `{agg, column}` 的 column
   *  必须是**物理**列。
   *
   *  **任何物理列都是合法的分组维度/筛选字段**：`query_dsl._resolve` 认不出语义名时回落到
   *  物理列，所以这份清单里的每一项都配得出、存得下去。 */
  columns?: string[]
  /** `columns` 里**能当日期用**的那些（`dateLike`，判据看值不看列名）。粒度控件只对它们出现
   *  ——列名叫「A列」但值全是 `2024-03-15` 的文本列同样在里面。
   *  缺省 = 拿不到（老 dataset 或老 sidecar），那时一律按「不是日期」处理。 */
  dateLikeColumns?: string[]
  /** `columns` 里**能分桶**的那些（数值列，与 `query_dsl._NUMERIC_TYPES` 同值）。「分档」那个
   *  入口只对它们出现——理由与 `dateLikeColumns` 那条一样：非数值列分桶会被 sidecar 报
   *  `BIN_NOT_NUMERIC`，而那是**存不下去**的选项。缺省 = 拿不到（老 dataset / 老 sidecar），
   *  那时整片不出现。
   *  **只收真实列名**：分桶比的是物理列的数值，语义层那些造出来的轴名（`订单日期月`）不在
   *  这份清单里，也就不给分档——它们本来也不该分桶。 */
  numericColumns?: string[]
  /** 维度名 → 类型/日期轴单位（见 `DimensionKind`）。**只给存量字段兜底用**：编辑一份老文档时
   *  选择器要能显示它当前那个 `订单日期月`，而那份清单里没有它。新填的字段一律从 `columns` 来。
   *  缺省 = 拿不到（老 dataset），那时筛选栏只给 select/multi 两种控件。 */
  dimensionKinds?: Record<string, DimensionKind>
}

/** 组件 id / 页面 id 的生成：取现有最大数字后缀 + 1。
 *
 *  不用 uuid 是刻意的——定义是用户会打开看的 JSON（也可能手改），`c_3` 比
 *  `9f8b1c2e-…` 好读得多；同前缀内不重复就够（协议只要求整份报表里 id 唯一）。 */
function nextId(prefix: string, taken: Iterable<string>): string {
  let max = 0
  const re = new RegExp(`^${prefix}(\\d+)$`)
  for (const id of taken) {
    const m = re.exec(id)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `${prefix}${max + 1}`
}

function allComponents(doc: ReportDoc): ReportComponent[] {
  return (doc.pages ?? []).flatMap((p) => p.components ?? [])
}

/** 找一份组件（跨页找）。**按 id 找而不是「哪一页的哪个」**：窗口那几个改动（改标题、改样子、
 *  删窗口）的调用方是属性面板，它手上只有选中的那个 id——再多要一个 `pageId` 参数，
 *  就等于让每个调用方自己维护一份「这个 id 在哪一页」的镜像，那是会漂的第二份真相。
 *  报表里 id 全局唯一（协议要求），所以跨页找不会歧义。 */
function findComponent(doc: ReportDoc, compId: string): ReportComponent | undefined {
  for (const p of doc.pages ?? []) {
    const c = (p.components ?? []).find((x) => x.id === compId)
    if (c) return c
  }
  return undefined
}

/** 原地换掉一份组件（跨页找）。**改不动就原样返回同一个 doc**——`update` 那边按引用比，
 *  白造一份新对象会让一次「什么都没改」也标成有改动（与 `reorderPage` 同一条规矩）。 */
function mapComponent(doc: ReportDoc, compId: string, fn: (c: ReportComponent) => ReportComponent): ReportDoc {
  let hit = false
  const pages = (doc.pages ?? []).map((p) => {
    if (hit || !(p.components ?? []).some((c) => c.id === compId)) return p
    hit = true
    return { ...p, components: (p.components ?? []).map((c) => (c.id === compId ? fn(c) : c)) }
  })
  return hit ? { ...doc, pages } : doc
}

/** 往一页的组件清单尾巴上接一个，返回**新的页面数组**。窗口是**最后落笔**的那一个
 *  （画序上框在卡片下面，而 `panelFrames` 自己会排层数），所以接在尾巴上不影响观感
 *  ——`addComponent` 也是这么接的。 */
function pagesWithComponent(doc: ReportDoc, pageId: string, comp: ReportComponent): ReportPage[] {
  return (doc.pages ?? []).map((p) => (p.id === pageId ? { ...p, components: [...(p.components ?? []), comp] } : p))
}

export function countComponents(doc: ReportDoc): number {
  return allComponents(doc).length
}

/** 找一块放得下的空地：从上往下、从左往右扫第一个不越界也不撞别人的位置。
 *
 *  **扫到「这一页现在有多高」为止就够**（2026-09-26，画布不再限制高度）：最下面那个组件的底边
 *  之下必然是空地，所以这个循环**既完备**（真有地方放就一定返回）**又必然收敛**。从前它扫到
 *  第 60 行、到顶就把卡片拒了——那条路现在只剩「横向排不下」一种可能，而 12 列栅格上排一张
 *  `w ≤ 12` 的卡总有 x 放得下；`null` 这个返回值留着，调用方「没地方放」的处理一个字不用改。 */
/** **在 `at` 附近找一个放得下 `w×h` 的空位**（粘贴用）：从 `at.y` 往下扫到页底，再从第 0 行扫到
 *  `at.y` —— 先近后远。同 `y` 上按「先原位、再右、再左」试。
 *
 *  🔴 与 `freeSlot` 的分工：那个是「往画布上放一张新卡」的口径（**从最上面开始**找，新卡就该落在
 *  版面的第一个空处）；粘贴不一样 —— 用户刚在**这一件**上按的复制，贴出来就该落在**它附近**
 *  （真机反馈 2026-10-16：「位置也不对，固定在了底部」，就是拿 `freeSlot` 当首选造成的）。 */
export function freeNear(page: ReportPage, at: ReportLayout, w: number, h: number): ReportLayout | null {
  const limit = (page?.components ?? []).reduce((m, c) => Math.max(m, c.layout.y + c.layout.h), 0)
  // **以原件那一行为中心、先近后远**：先 `at.y` 本身，再 ±1、±2……
  // ⚠️ 不能写成「先扫到页底、再从头扫上来」：空页上 `limit` 也是 0 ⇒ 第一段不跑、第二段从 0 起
  //    ⇒ 又落回「固定在顶部」（真机反馈那条「位置固定在底部」的反面，同一个毛病）。
  const ys: number[] = [at.y]
  for (let k = 1; k <= limit + 1; k += 1) {
    if (at.y + k <= limit) ys.push(at.y + k)
    if (at.y - k >= 0) ys.push(at.y - k)
  }
  for (const y of ys) {
    for (const x of [at.x, ...Array.from({ length: GRID_COLS }, (_, i) => i)]) {
      if (x < 0 || x + w > GRID_COLS) continue
      const cand: ReportLayout = { x, y, w, h }
      if (canPlace(page, null, cand)) return cand
    }
  }
  return null
}

export function freeSlot(page: ReportPage, w: number, h: number): ReportLayout | null {
  const limit = (page?.components ?? []).reduce((m, c) => Math.max(m, c.layout.y + c.layout.h), 0)
  for (let y = 0; y <= limit; y += 1) {
    for (let x = 0; x + w <= GRID_COLS; x += 1) {
      const cand: ReportLayout = { x, y, w, h }
      if (canPlace(page, null, cand)) return cand
    }
  }
  return null
}

/** **「末尾」那一格**：这一页现在排到哪一行，新卡就落在它**下面那一行**的最左边。
 *
 *  🔴 与 `freeSlot` 的分工（用户口径 2026-10-16：「**irt 占位块也自动插入到末尾**」）：
 *  `freeSlot` 是「从最上面开始找，落在版面的**第一个空处**」—— 那是**卡片**类的口径（落下来
 *  离视线近，随后由作者拖到想要的地方）；这一条是「**追加到末尾**」，与 ick 组件库那一档
 *  （`ICanvasPalette`：「追加到末尾：这一页阅读次序最后那一件的正下方」）**同一份口径**。
 *  占位块只走这一条：它要表达的是「**在这一页的最后留出一块地方**」，落在版面中段等于把读者
 *  已经读过的那一段整个往下推一格 —— 那不是「占位」，那是「插队」。
 *
 *  ⚠️ **那一行一定是空的**：`limit` 是各卡下沿的最大值 ⇒ 没有卡跨过它，`x = 0` 起头就放得下
 *  （`w ≤ GRID_COLS` 是尺寸表的保证）。真的放不下（页数、层里那几条约束）返回 `null`，
 *  由调用方照旧说一句「放不下」。
 *  ⚠️ **不许改成「从下往上找空档」**：占位块的意义是「末尾再来一块」，不是「钻回上面的缝里」。 */
export function tailSlot(page: ReportPage, w: number, h: number): ReportLayout | null {
  const limit = (page?.components ?? []).reduce((m, c) => Math.max(m, c.layout.y + c.layout.h), 0)
  const cand: ReportLayout = { x: 0, y: limit, w, h }
  return canPlace(page, null, cand) ? cand : null
}

/** 新组件的默认取数：维度取头几个、度量取前两个。
 *
 *  语义层一个度量都没有时退回 `{agg:'count'}`（记录数）——它是 DSL 里唯一不依赖列的度量，
 *  保证新卡片一放下去就是**合法**的（`reportSave` 对 kpi/table/chart 硬要求 data.query）。
 *  拿不到字段清单（inspect 还没回来）时同样走这个兜底，用户随后在属性面板里改。
 *
 *  `chartType` 给的是**这张图要几列**（`CHART_NEEDS`）：左栏磁贴点一下就出新卡片，若新卡片
 *  默认只带两个度量，那 45 种里十几张（热力图要两个维度、K 线恰好四列、气泡要三个度量……）
 *  一落下来就是红的——用户点的是「K 线图」，得到的是「先照着提示去补两列」。所以按需求取满，
 *  取不满（源里就没那么多列）时**能取多少取多少**，缺口由右栏与画布上的提示去说。 */
export function defaultQuery(type: ReportComponentType, fields?: ReportFields, chartType?: ReportChartType) {
  // 文本与筛选器都不取数（见 `COMPONENT_KINDS` 的 `data`）：文本没有 `data`，而筛选器筛的是
  // 一条条**文档级**的 `filters`（见 `ReportFilter`），它自己不带查询。
  if (!takesData(type)) return undefined
  // `chart_table` 与 `chart` 取同一套要求：它上半张图就是那张图（同一个 `chart` 键），
  // 所以「这条图型要几列」对它同样成立——否则点一块「K 线 + 明细」的磁贴，落下来的是一张
  // 列不够的图，右栏立刻提示去补两列。
  const needs = chartType && (type === 'chart' || type === 'chart_table') ? CHART_NEEDS[chartType] : undefined
  // 度量：柱/表这类默认带两条（就是「分了组的柱状图」），下限与 `CHART_NEEDS` 取大；
  // 「恰好几列」的（K 线 4、箱线 5）按那个数取——多给不是多一条系列，是把语义读错位
  const want = kindOf(type).want
  const wantM = needs?.exactMeasures ?? Math.max(needs?.measures ?? 0, want.measures)
  const wantD = Math.max(needs?.dims ?? 0, want.dims)
  const dimPicks = (fields?.dimensions ?? []).slice(0, wantD)
  /** **维度与指标互斥**（用户口径 2026-10-17）：同一列在一张卡上只能当其中一种。
   *  语义层会把低基数数值列同时列进两边（它确实既能分组又能聚合），默认查询必须自己排掉，
   *  否则一落卡就是「输出列名重复」——保存当场红。 */
  const dimCols = new Set(dimPicks.map((d) => d.name))
  // 日期列默认**按月分组**：维度写成对象形态，字段名仍是源表头（不造 `订单日期月`），
  // 粒度由 `transform` 表达。`dateLikeColumns` 判据看值不看列名（sidecar 的 `semantic.is_date_like`）。
  const dateCols = new Set(fields?.dateLikeColumns ?? [])
  const dims = dimPicks.map((d) =>
    dateCols.has(d.name) ? { column: d.name, transform: 'month' as const } : d.name,
  )
  const ms = (fields?.measures ?? [])
    .filter((m) => !dimCols.has(m.column ?? m.name))
    .map((m) => m.name)
  const measures: MeasureItem[] = ms.length ? ms.slice(0, wantM) : [{ agg: 'count' }]
  return {
    ...(dims.length ? { dimensions: dims } : {}),
    measures,
    limit: 100,
  }
}

/** 往页里加一个组件。返回新文档与新组件 id（供画布选中它）；没地方放返回 null。 */
export function addComponent(
  doc: ReportDoc,
  pageId: string,
  type: ReportComponentType,
  seed?: { fields?: ReportFields; text?: string; chart?: ReportChart['type']; source?: string; image?: string },
  /** **落在哪儿**：缺省 `'free'` ＝版面的第一个空处（卡片类的一贯口径，见 {@link freeSlot}）；
   *  `'tail'` ＝**追加到末尾**（占位块专用，见 {@link tailSlot}）。 */
  place: 'free' | 'tail' = 'free',
): { doc: ReportDoc; componentId: string } | null {
  // 图片块**必须带着图才落卡**（`seed.image` 就是那串 data URI）。没有图的图片块是个永远画不
  // 出来的空盒子，协议那一侧同样拒（`IMAGE_MISSING`）。所以面板那一步是「点磁贴 → 选文件 →
  // 才落这张卡」——对话框取消掉时这张卡根本不落，这里的 `null` 只是最后一道。
  if (type === 'image' && !seed?.image) return null
  const page = (doc.pages ?? []).find((p) => p.id === pageId)
  if (!page) return null
  const size = defaultComponentSize(type)
  const layout = (place === 'tail' ? tailSlot : freeSlot)(page, size.w, size.h)
  if (!layout) return null

  const id = nextId('c_', allComponents(doc).map((c) => c.id))
  const query = defaultQuery(type, seed?.fields, seed?.chart)
  const comp: ReportComponent = {
    id,
    type,
    layout,
    // `source` 只在多源报表里写（= `dataSources[].id`）。单源不写是**刻意**的：存量文档一个字都
    // 不用改，而且「缺省 = 第一份源」这条规则少一处显式取值就少一处能对不上的地方。
    ...(query ? { data: { query, ...(seed?.source ? { source: seed.source } : {}) } } : {}),
    // `chart_table` 也带这一棵：**它的上半张图就是一张图**，图型走同一个 `chart` 键，而 sidecar
    // 那边 `_validate_chart` 对它是硬要求（`chart` 不是对象就报 `BAD_CHART_TYPE`）——不写这一句，
    // 点一下磁贴就落下一张存不下去的卡。
    ...(type === 'chart' || type === 'chart_table' ? { chart: { type: seed?.chart ?? 'bar' } } : {}),
    ...(type === 'text' ? { text: seed?.text?.trim() ? seed.text : FALLBACK_TEXT } : {}),
    // 标题条同理：一句话空着就是一个只剩竖条的格子（渲染上合法，可作者看不出这张卡是干什么的）。
    // 面板入口传本地化那句进来，这里只是直接调这些函数时的源语言缺省。
    ...(type === 'heading' ? { heading: { text: seed?.text?.trim() ? seed.text : FALLBACK_HEADING } } : {}),
    // 图片块**只带 `data`**：`fit`/`alt` 缺省即「contain + 无替代文字」，与协议那两条缺省同义。
    // 先写一个空串进去再等面板填是不行的——那份中间态会被保存流程当场拒（见上面那条守卫）。
    ...(type === 'image' ? { image: { data: seed!.image! } } : {}),
  }
  return {
    doc: { ...doc, pages: (doc.pages ?? []).map((p) => (p.id === pageId ? { ...p, components: [...(p.components ?? []), comp] } : p)) },
    componentId: id,
  }
}

/** 改一个组件（浅合并）。`patch` 里显式给 `undefined` 表示**删掉这个键**——
 *  文本组件不该带 data、数据组件不该带 text，靠这个把另一支清干净。 */
export function patchComponent(
  doc: ReportDoc,
  pageId: string,
  compId: string,
  patch: Partial<ReportComponent>,
): ReportDoc {
  return {
    ...doc,
    pages: (doc.pages ?? []).map((p) =>
      p.id !== pageId
        ? p
        : {
            ...p,
            components: (p.components ?? []).map((c) => {
              if (c.id !== compId) return c
              const next = { ...c, ...patch } as Record<string, unknown>
              for (const k of Object.keys(patch)) if (next[k] === undefined) delete next[k]
              return next as unknown as ReportComponent
            }),
          },
    ),
  }
}

/** 换组件的查询（绑定/筛选/排序/上限都走它），并**整条替换** data 里的 query，
 *  保留 data.values（那是快照态，由导出写，设计器不碰）。 */
export function patchQuery(doc: ReportDoc, pageId: string, compId: string, query: DatasetQuerySpec): ReportDoc {
  const page = (doc.pages ?? []).find((p) => p.id === pageId)
  const comp = page?.components?.find((c) => c.id === compId)
  if (!comp) return doc
  const data: ReportComponent['data'] = { ...(comp.data ?? {}), query }
  return patchComponent(doc, pageId, compId, { data })
}

/** `query.mode` 的取值：`'detail'` = 明细表（不聚合，`dimensions` 改读作列清单）。
 *  设计见 `docs/REPORT-TASK-PLAN-V2.md` T5。 */
export const DETAIL_MODE = 'detail'

/** 这张卡是不是明细表。**判据只有这一处**——设计器、导出、cube 判定都调它，
 *  免得三处各写一遍 `=== 'detail'`，将来多一档形态时漏掉一处。 */
export function isDetail(comp: ReportComponent): boolean {
  return comp.data?.query?.mode === DETAIL_MODE
}

/** 切一张表的形态，返回**给 `patchComponent` 的补丁**（不是新组件）。
 *
 *  换到明细要**连带处理五样**，缺一样就是「存不下去」或「存下去是错的」：
 *  - `query.measures`：明细不聚合。留着的话 `SUM(金额)` 会配着一列原始行，表头写着「合计」
 *    底下是逐行数——数字对不上，而且 sidecar 两个方向都拒（`DETAIL_HAS_MEASURES`）→ **清掉**；
 *  - `totals` / `subtotals`：整张表就是原始行，没有「合计那一行」可加（sidecar 拒，`DETAIL_NO_TOTALS`）→ **清掉**；
 *  - `drill`：下钻走的是 cube 的 grain，而 cube 里没有原始行——这张卡根本进不了那份物化数据 → **清掉**；
 *  - `query.sort`：也按列写，明细态的输出列换成了 `dimensions` 那一批，按指标排的那几条必须走
 *    → **按列过滤**（留着的那几条在两种形态下都合法：排序列只要是输出列就行）；
 *  - `format` / `numberFormats`：作用列必须是**目标形态下的数值列**（sidecar 两个格式器与
 *    面板的候选择都只认这一条），而两种形态的数值列几乎不相交——汇总那边是聚合出来的指标名
 *    （`销售金额合计`），明细这边是原始列名（`销售金额`）；**两个方向都清掉**。
 *    切回汇总时尤其明显：指标在切进明细时就删空了，剩下的列全是维度，一条规则都留不住。
 *    留着的话定义当场存不下去（`FORMAT_COL_NOT_MEASURE`，保存按钮一直红着），而屏幕上只有
 *    右栏那两条规则看着还是好好的——最难查的一种。切回来要重设，这是这一档的代价。
 *  - `table.columns`：同样按列写，理由同 `query.sort` → **按列过滤**。这里只清 `columns`：
 *    `frozen` / `search` 与列名无关，作者调好的阅读姿势没理由因为换个形态就丢掉。
 *    `table.pivot`（A2）也清掉：明细表压根没有维度（见下面 `pruned` 那一段）。
 *
 *  清掉而不是留着：留着的话中间这段时间它一直是一份存不下去的定义（保存按钮一直红着），
 *  而切回去时它们又会以「当时的样子」复活——不如当场说清楚。`dimensions` **不清**：
 *  它在明细态就是那张表的列清单，切回汇总还是同一批分组维度。 */
export function setDetailMode(comp: ReportComponent, detail: boolean): Partial<ReportComponent> {
  const query: DatasetQuerySpec = { ...(comp.data?.query ?? {}) }
  const cleared = { format: undefined, numberFormats: undefined }
  if (!detail) {
    delete query.mode
    return { data: { ...(comp.data ?? {}), query }, ...cleared }
  }
  query.mode = DETAIL_MODE
  delete query.measures
  // 剩下的列按**还剩哪几列**过一遍：明细态的输出列就是 `dimensions`，所以按指标排的那几条必须走。
  // 对象形态的维度（`{column, transform}`）算不出输出列名（`订单日期月` 是语义层造的名字，
  // 在 TS 尊重推就得把命名规则镜像一份，`report-drill.dimNamesOf` 拒绝做同一件事），
  // 那种一律**不保**——它是少数，而留下的代价是一条存不下去的规则。
  const cols = (query.dimensions ?? []).filter((d): d is string => typeof d === 'string')
  const keptSort = (query.sort ?? []).filter((s) => cols.includes(s.field))
  if (keptSort.length) query.sort = keptSort
  else delete query.sort
  /** 明细态**没有维度**（输出列全是原始列，`plan` 给它们报的是 `measure`），所以这个键留着
   *  一定是一份存不下去的定义：sidecar 那条 `UNKNOWN_COLUMN` 挂在 `table.pivot` 上，保存按钮
   *  一直红着，而面板上那个下拉在明细态是空的——**用户没有地方把它清掉**。与上面 `format`
   *  / `query.sort` 同一条「留着就是存不下去」。切回汇总要重选，这是这一档的代价。 */
  const pruned = pruneTableColumns(comp.table, cols)
  const table = pruned?.pivot ? tidyTable({ ...pruned, pivot: undefined }) : pruned
  return {
    data: { ...(comp.data ?? {}), query },
    table,
    totals: undefined,
    subtotals: undefined,
    drill: undefined,
    ...cleared,
  }
}

/** 一级那颗下拉的**八个取值**（2026-09-25 逐级点一格）：协议上它分散在两个键上——`how` 五个
 *  （`原位` = 往下钻 / 三种容器 / `结束`）+ `act` 三个（`narrow` 当筛选器 / `select` 高亮 /
 *  `jump` 跳到某一页）——面板把它合成一颗，读写都经过下面这两个函数（**一处实现**）。
 *
 *  `原位` 在两个语境里读法不同：中间级 = 「换到下一级」，末级 = 「不打开」（删掉那一步）。
 *  那是**行**的事（`ReportPropertyPanel` 按 `isLast` 换标签与写回），不进这个类型。 */
export type StepChoice = DrillHow | DrillStepAct

/** 某一步**现在**读作哪一档。`act` 优先——它一在，`how` 那一套就不该有（sidecar 的
 *  `STEP_ACT_WITH_HOW`）；都没有就是 `原位`（缺省 = 往下钻）。**末级没有那一步**时也回 `原位`
 *  ——它在末级读作「不打开」。 */
export function stepChoiceOf(step: DrillStepSpec | undefined): StepChoice {
  if (!step) return '原位'
  return step.act ?? step.how ?? '原位'
}

/** 把某一步改成另一档（那颗八档下拉的写回）。**逐键重建**，键序恒是
 *  `from` / `to` / `how` / `act` / `view` / `jump` / `members`——与读侧 `report-drill.stepOf`
 *  同一份次序；定义序列化按插入序走，两处不一致 `docDirty` 就永远为真、保存键一直亮着。
 *
 *  **四个族各自清干净**（留一个「没有任何一处会读」的键在定义里，sidecar 那边是硬错——
 *  `STEP_ACT_WITH_HOW` / `STEP_JUMP_UNUSED`——而报错指着的那个键在屏幕上已经看不见了）：
 *  - 往下钻（`原位` / 抽屉 / 弹窗 / 页面）：`act` / `jump` 删掉；容器那两样按新壳留；
 *  - 不往下钻（`narrow` / `select` / `jump`）：`how` / `view` / `members` 删掉；`jump` 只在
 *    「跳到某一页」那一档留；
 *  - `结束`：除了 `from` / `to` 什么都不留。
 *
 *  `carried` 是**从卡片级那份带过来的**跳转目标（懒展开那一路，见 `adoptStepActs`）：只在
 *  这一步自己还没有 `jump` 时用它——有自己那一份的定义不该被卡片级那份盖掉。 */
export function withStepChoice(step: DrillStepSpec, choice: StepChoice, carried?: ReportJump): DrillStepSpec {
  const next: DrillStepSpec = { from: step.from }
  if (step.to !== undefined) next.to = step.to
  if (choice !== '原位' && DRILL_HOWS.includes(choice as DrillHow)) next.how = choice as DrillHow
  if (STEP_ACTS.includes(choice as DrillStepAct)) next.act = choice as DrillStepAct
  if (choice === '抽屉' || choice === '弹窗' || choice === '页面') {
    if (step.view) next.view = step.view
  }
  if (choice === 'jump' && (step.jump ?? carried)) next.jump = step.jump ?? carried
  if (choice === '抽屉' && step.members?.length) next.members = step.members
  return next
}

/** **懒展开**（面板第一次动某一级时调，与 D3.8 的 `adoptPlan` 同一套）：把每一级**此刻的有效**
 *  点法摊到它自己身上。调用方随后把卡片级那两个键（`onClick` / `jump`）删掉。
 *
 *  **为什么必须摊**：读侧那条回落是「这一级没写 `act` → 回落卡片级那一份」（`report-drill.actAt`），
 *  于是作者改了第 2 级之后，第 1/3 级读到的是**卡片级那个词**而不是它们原来显示的样子——屏幕上
 *  什么都没变、定义里却已经分家了。摊完之后每一级都是自己那一份，回落对这份文档再也不生效。
 *
 *  **行为逐位不变**：摊的正是每一级此刻的有效值。要摊成 `drill` 的那些级**不写键**（缺席就是它）
 *  ——那是「新定义里不会平白多出 `act: 'drill'`」的那半句；而卡片级那两个键一删，它们就真的是
 *  默认那一档了。**没得可摊时原样返回同一个引用**（绝大多数字典都是这一支：卡片级什么都没写）。 */
export function adoptStepActs(steps: readonly DrillStepSpec[], comp: ReportComponent): readonly DrillStepSpec[] {
  const legacy = legacyActOf(comp)
  if (legacy === 'drill') return steps
  return steps.map((s) => (s.act ? s : withStepChoice(s, legacy, comp.jump)))
}

/** 逐级跳转里那个**字段**（`steps[].jump.param.field`）。留空 = 用被点那一格自己的维度名
 *  ——那是缺省，所以清掉它只是把 `param.field` 删掉，**`param.sources` 原样留着**：面板今天不给
 *  `sources` 控件（AI 或手写的定义里会有），那不是这一颗控件的东西，不能顺手抹掉。
 *  `param` 整个空了才整棵删掉（与 `selectStyle`「只写非缺省那一侧」同款）。
 *
 *  与组件级那条（`setJumpParamField`，2026-09-25 随卡片级那一栏一起退役）同一条口径。 */
export function setStepJumpField(jump: ReportJump, field?: string): ReportJump {
  const param = { ...(jump.param ?? {}) }
  if (field) param.field = field
  else delete param.field
  const next: ReportJump = { to: jump.to }
  if (Object.keys(param).length) next.param = param
  return next
}

/** 落版式：一次可以写多张（拖动时的排斥会让好几张卡片一起挪），是版式的**唯一**出口。
 *  与 `sameLayout` 同口径——没动的项不写，免得整份草稿凭空多出一片改动。 */
export function setLayouts(doc: ReportDoc, pageId: string, updates: Record<string, ReportLayout>): ReportDoc {
  return {
    ...doc,
    pages: (doc.pages ?? []).map((p) =>
      p.id !== pageId
        ? p
        : {
            ...p,
            components: (p.components ?? []).map((c) => {
              const next = updates[c.id]
              return next && !sameLayout(next, c.layout) ? { ...c, layout: next } : c
            }),
          },
    ),
  }
}

/** 一个数夹在两头之间。取整之后夹范围这一步在下面出现了四次，写成一个名字读着像算式。 */
function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n))
}

/** 把一个**页像素盒**折回某一层的整数格（§3.2 的反向：像素 → 单位）。
 *
 *  取整是**保像素**、不是保格数：`w = round((px.w + GAP) / col)`。老定义的卡片坐标是页绝对的，
 *  挂进一个窄窗口时照搬 `w` 会把它压成原来的一半像素（§4.1 那条岔路里量到的 385 → 197），
 *  而作者看到的是「我刚把它拖进去，它就瘦了一圈」。按像素折回，落进去的样子与松手前一致。
 *
 *  折完**一律夹进本层的合法范围**——夹，不是拒：落点判据（`dropTargetsOf`）已经保证它整个
 *  落在这一层里了，折回来那半格误差不该让这次放下失败。 */
function toLayerGrid(box: Box, at: GridPlacement, rows: number): ReportLayout {
  // 窄到列宽算不出正数的窗口**不可能是落点**（落点判据的像素罩住先把它筛掉了），这里只是
  // 不让那个除法变成 NaN/Infinity 把整份文档带坏。这就是 §3.3 那条 ⚠️ 的拍板：**降级不拒**。
  const col = Math.max(at.col, 1)
  // **行距也取本层的**（2026-09-25）：窗口里的行距不再是页的 60，用页那份折回来会让
  // 「拖进去的那张卡比松手前高一截」。`Math.max(_, 1)` 同理，不让坏定义弄出负数行距。
  const row = Math.max(at.row, 1)
  const w = clamp(Math.round((box.w + GAP_PX) / col), 1, GRID_COLS)
  const h = clamp(Math.round((box.h + GAP_PX) / row), 1, Math.min(MAX_LAYOUT_H, rows))
  return {
    x: clamp(Math.round((box.x - at.x) / col), 0, GRID_COLS - w),
    y: clamp(Math.round((box.y - at.y) / row), 0, Math.max(0, rows - h)),
    w,
    h,
  }
}

/** 「整体切过来」的名单：从落点的窗口（和搬运工自己）起，把**还画在页上、又没写过 `children`**
 *  的窗口按外层到内层列出来，每个附上它这一层当下的**几何子卡**。
 *
 *  **为什么非切不可**：一个窗口要么全是几何子卡、要么全是声明的，不能一半一半。混着的后果不是
 *  「不好看」，是**同一个 `layout.x` 有两种解读**——`panelOwnerOf` 按几何说某张卡是它里面的，
 *  `renderLayerOf` 按树说那张卡画在页上（这个窗口没写过 `children`），一份文档两个答案；
 *  存盘时还会撞 sidecar 的反向校验（「摆在内容区里、却没写进 `children`」，§3.1）。所以第一次
 *  往老窗口里写关系时，把它这一层**整个**切过去。
 *
 *  **闸是「画在页上」**（`renderLayerOf === null`）：几何扫描（`panelOwnerOf`）用的是栅格单位的
 *  页坐标，只有画在页上的窗口才成立。已经被别人声明过的窗口（手改坏的文档里才会有）跳过——
 *  它的子卡归属归那个声明者管，这里再切一次会切出两个父。
 *
 *  **队列**：切完 P 之后，P 里那些**窗口**子卡自己也是容器，接着往里切（三层嵌套就是这么一层层
 *  下去的）。搬运工自己也在队首：它是窗口时同理——拖进来一个老框，它底下的卡也要跟着切，
 *  否则以后搬这个框又是「框飞了、卡还在」。 */
function adoptPlan(
  doc: ReportDoc,
  pageId: string,
  panelId: string | null,
  compId: string,
): { panel: ReportComponent; kids: string[] }[] {
  const page = (doc.pages ?? []).find((p) => p?.id === pageId)
  if (!page) return []
  const frameIds = frameIdsOf(page)
  const comps = page.components ?? []
  const byId = new Map(comps.map((c) => [c?.id as string, c]))
  const out: { panel: ReportComponent; kids: string[] }[] = []
  const done = new Set<string>()
  const queue: string[] = [...(panelId ? [panelId] : []), compId]
  while (queue.length) {
    const id = queue.shift() as string
    if (done.has(id)) continue
    done.add(id)
    const p = byId.get(id)
    if (!p || p.type !== 'panel' || renderLayerOf(page, id, frameIds) !== null) continue
    if (Array.isArray(p.children)) continue          // 已经声明过：它这一层不归这里切
    const kids = comps.filter((c) => c.id !== id && panelOwnerOf(page, c)?.id === id).map((c) => c.id)
    out.push({ panel: p, kids })
    for (const k of kids) queue.push(k)
  }
  return out
}

/** 一次改动里，某个窗口的 `children` 该写成什么。`plan` 里那一步 = 它这一层正在被切过来。 */
function childrenAfter(
  c: ReportComponent,
  compId: string,
  panelId: string | null,
  plan: readonly { panel: ReportComponent; kids: string[] }[],
): ReportComponent | null {
  const step = plan.find((s) => s.panel.id === c.id)
  if (c.id !== panelId && !step) {
    // 既不是新父、也不在这一轮切换的名单上：只做「摘」。
    if (c.type !== 'panel' || !Array.isArray(c.children)) return null
    const kids = childrenOf(c).filter((k) => k !== compId)
    return kids.length === (c.children as unknown[]).length ? null : { ...c, children: kids }
  }
  // 「摘」一遍再「挂」：坏定义里一个 id 可能同时写在几个窗口下（`PANEL_TWO_PARENTS`），
  // 凡是写着它的都得摘干净，不然关联完还是两个父。新父与切过来的那一层再把它接上。
  //
  // ⚠️ **新父自己那一层也要接上**（`step.kids`）：它俩是同一步的两半。新父是个老窗口时，
  // 它底下那几张**几何**子卡正由 `adoptPlan` 换过来——只把搬运工写进去、不把这批一起写，
  // 得到的是一份「新父声明了 c、而 a/b 还按几何落在它里面」的文档：**一个窗口两套规矩**，
  // 存盘时正是 sidecar 反向那条 `PANEL_CHILD_MISMATCH`（「摆在内容区里却没写进 children」）。
  const kids = childrenOf(c).filter((k) => k !== compId)
  const add = (step?.kids ?? []).filter((k) => k !== compId && !kids.includes(k))
  if (c.id === panelId) return { ...c, children: [...kids, ...add, compId] }
  return { ...c, children: [...kids, ...add] }
}

/** 把一张卡改挂到另一个窗口下（`panelId` 为 `null` = 挂回页面）。**「拖进 / 拖出窗口」那条路上
 *  唯一的写侧**（§3.1：关系进文档，几何只当拖放时的判据）。
 *
 *  三件事，顺序不能换：
 *  1. **写关系**：从每个写过 `children` 的窗口里摘掉它，再写进新父；
 *  2. **折坐标**：它（以及跟着一起切过来的那些）的 `layout` 从**页坐标**换成**新那一层**的
 *     整数格。换算的入口是它在页上的像素盒——**保住像素**，所以「拖进去」与「拖出来」在画面上
 *     几乎不跳（差半格以内），老定义的卡片也不因为挂进窄窗口就瘦一圈；
 *  3. 落点判据（`dropTargetsOf`）已经保证这一次放下是「整个进内容区」或「整个在外面」，
 *     这里不再判合法性——**写侧不猜**，判在拖动那一侧（回弹是那边的事）。
 *
 *  **父没变就原样返回同一个 doc**：拖动里每松一次手都调它一次，同层内挪一挪（最常见的那种）
 *  必须逐字节不动，否则每一拖都会重写 `children` 的顺序。 */
export function reparent(
  doc: ReportDoc,
  pageId: string,
  compId: string,
  panelId: string | null,
  pageContentWidth: number,
): ReportDoc {
  const page = (doc.pages ?? []).find((p) => p?.id === pageId)
  const comp = (page?.components ?? []).find((c) => c?.id === compId)
  if (!page || !comp) return doc
  if (renderLayerOf(page, compId, frameIdsOf(page)) === (panelId ?? null)) return doc
  if (panelId && !(page.components ?? []).some((c) => c.id === panelId && c.type === 'panel')) return doc

  const plan = adoptPlan(doc, pageId, panelId, compId)
  /** 坐标要重折的那些：搬运工自己 + 每一步切过来的（含那些窗口自己）。顺序**先外后内**——
   *  内层的换算要读父**折完之后**的列宽。搬运工排在最前是对的：它的父恒是落点那个窗口
   *  （落点判据挑的是**最内层**容器），而那个窗口这一轮不改版式。 */
  const affected: string[] = []
  const add = (id: string) => {
    if (!affected.includes(id)) affected.push(id)
  }
  add(compId)
  for (const step of plan) {
    if (step.panel.id !== panelId) add(step.panel.id)
    for (const k of step.kids) add(k)
  }
  // 像素盒全部在**写之前**量：那时每个人还在自己**原来**那一层里，量出来的正是它在页上的位置。
  // （搬运工量的是**落点**——它的新矩形已经由 `setLayouts` 写进这份文档了。）
  const books: Record<string, Box> = {}
  for (const id of affected) {
    const c = (page.components ?? []).find((x) => x.id === id)
    if (c) books[id] = pageBoxOf(doc, pageId, id, c.layout, pageContentWidth)
  }

  let out: ReportDoc = {
    ...doc,
    pages: (doc.pages ?? []).map((p) =>
      p.id !== pageId
        ? p
        : {
            ...p,
            components: (p.components ?? []).map((c) => childrenAfter(c, compId, panelId, plan) ?? c),
          },
    ),
  }

  for (const id of affected) {
    const box = books[id]
    const after = (out.pages ?? []).find((p) => p.id === pageId)
    const self = (after?.components ?? []).find((c) => c.id === id)
    if (!box || !after || !self) continue
    // 行数上限取自**新父**的内容区：子卡越出内容区行数是 sidecar 的 `PANEL_CHILD_OUTSIDE`，
    // 写侧不该产生它。**页级没有上限**（2026-09-26）：给 `Infinity`，于是 `toLayerGrid` 只按
    // `MAX_LAYOUT_H` 收 h、y 不设顶——搬出窗口的那张卡落在哪儿就是哪儿。
    const owner = declaredOwnerOf(after, self)
    const rows = owner ? panelInnerOf(owner).h : Infinity
    const at = placementOf(out, pageId, id, { x: 0, y: 0 }, pageContentWidth)
    out = setLayouts(out, pageId, { [id]: toLayerGrid(box, at, rows) })
  }
  return out
}

/** **粘贴**：把复制下来的那几件贴到 `pageId` 上 —— 每件**换新 id**，能原位就原位、撞了就找空位。
 *  返回新文档与「贴出来的那批 id」（调用方据此选中它们）。贴不了（页不在）返回 `null`。
 *
 *  🔴 这是**只走分页**之后跨页搬运的正路（用户口径 2026-10-16：「直接删除掉这个，只支持分页的，
 *  各页自己编辑各自的，不过你要添加复制和粘贴功能」）—— 连续视图那颗开关去掉之后，把一件从这页
 *  搬到那页就靠「这页复制 → 翻页 → 粘贴」。
 *
 *  ⚠️ **筛选器不复制**：一页只有一个筛选器格，贴过去就是两个打架的那一位（`insertFilterCell`
 *  本来也只认一个）。
 *  ⚠️ **窗口整棵走**：复制一只窗口时，它 `children` 里声明的子卡跟着一起贴，子卡 id 也全换新、
 *  并写回新窗口的 `children`（不换的话两份文档里同一个 id 会出现两次）。
 *  ⚠️ 重叠**不在这里解**：贴完照旧过改动漏斗（`separatePanels` 等），与别的入口同一条路。 */
export function pasteComponents(
  doc: ReportDoc,
  pageId: string,
  comps: readonly ReportComponent[],
): { doc: ReportDoc; ids: string[] } | null {
  const page = (doc.pages ?? []).find((p) => p?.id === pageId)
  if (!page || !comps.length) return null
  const taken = allComponents(doc).map((c) => c.id)
  const ids: string[] = []
  const fresh: ReportComponent[] = []
  let acc = page
  for (const src of comps) {
    // 筛选器不复制（见上）
    if (src.type === 'filter') continue
    const id = nextId('c_', taken)
    taken.push(id)
    ids.push(id)
    // 位置：**先原位**（同一页复制＝原地多一份，跨页粘贴通常本来就空），撞了再找空位
    // 位置：**先在原件附近找**（用户口径 2026-10-16：「位置也不对，固定在了底部」）——
    // 从原件那一行往下扫到页底，再从头扫到它上面；两轮都没有才退回原位（宁可叠着，也别扔到
    // 看不见的地方）。⚠️ `freeSlot` 是从第 0 行一路扫的，顶部一占满就落到最底下 ⇒ 不用它当首选。
    const same = src.layout
    const w0 = same?.w ?? 3
    const h0 = same?.h ?? 3
    const near = same ? (freeNear(acc, same, w0, h0) ?? null) : null
    const layout = near ?? freeSlot(acc, w0, h0) ?? (same ? { ...same } : { x: 0, y: 0, w: w0, h: h0 })
    const kids = src.type === 'panel' ? childrenOf(src) : []
    const kidIds = kids.map(() => { const k = nextId('c_', taken); taken.push(k); return k })
    const copied: ReportComponent = {
      ...src,
      id,
      layout,
      ...(src.type === 'panel' ? { children: kidIds } : {}),
    }
    fresh.push(copied)
    // 子卡：坐标是**相对父**的 ⇒ 原样带过去（父也跟着走）。
    // 🔴 **要在「这一件自己所在的页」里找**（`src.page`），**不是目标页** —— 跨页粘贴（这页复制、
    //    翻页粘贴）是这一档的主用例，而子卡留在他原来那一页上；拿目标页去找，一只都找不到
    //    ⇒ 贴出来的窗口**是空的**（真机反馈 2026-10-16：「贴出来是空窗口」）。
    // ⚠️ 子卡在模型上**不带页号**（`ReportComponent` 没有 `page`）⇒ 只能按 id 在**全文档**里找。
    //    id 全库唯一（`nextId` 就是照着这条造的），所以这样找是准的，跨页也对。
    const from = { components: (doc.pages ?? []).flatMap((p) => p.components ?? []) }
    for (let i = 0; i < kids.length; i += 1) {
      const k = (from.components ?? []).find((c) => c.id === kids[i])
      if (k) fresh.push({ ...k, id: kidIds[i] })
    }
    acc = { ...acc, components: [...(acc.components ?? []), copied] }
  }
  if (!fresh.length) return null
  return { doc: { ...doc, pages: (doc.pages ?? []).map((p) => (p.id === pageId ? { ...p, components: [...(p.components ?? []), ...fresh] } : p)) }, ids }
}
/** 删组件。**一页至少留一个**（协议硬约束），会删空就原样返回——调用方据此把按钮置灰。
 *
 *  **删窗口 = 连它里面的卡一起删**（W5）。这不是顺手，是几何决定的：窗口一走，那块地就不占格了，
 *  留在原地的子卡会被判成「在窗口的位置上」，也就是一叠压在一起的卡片。所以要删就一起删，
 *  **而调用方必须先弹确认**（会丢卡片，不能静默）：拿 `panelChildrenOf` 数一下要丢几张，
 *  `removeComponent` 只负责删得干净。
 *
 *  **还得把它们的 id 从父的 `children` 里摘掉**（D3.8）：声明过的关系不会自己消失——被删的卡
 *  还挂在父的名单上，存盘时就是 sidecar 的 `PANEL_UNKNOWN_CHILD`（「children 里有它，这一页上
 *  没有这个组件」），整页存不下去。删窗口时它自己也可能正写在**它父亲**的名单里，所以这一趟
 *  按 `gone` 整批摘，不区分删的是卡还是窗口。
 *
 *  「一页至少留一个」按**删完之后**数：删一个带三张子卡的窗口时，得保证这一页还剩东西。 */
export function removeComponent(doc: ReportDoc, pageId: string, compId: string): ReportDoc {
  const page = (doc.pages ?? []).find((p) => p.id === pageId)
  if (!page) return doc
  const comp = (page.components ?? []).find((c) => c.id === compId)
  if (!comp) return doc
  // 窗口要连子卡一起走；不是窗口就只有它自己
  const gone = new Set<string>([compId])
  if (comp.type === 'panel') for (const id of panelChildrenOf(doc, comp, pageId)) gone.add(id)
  if ((page.components ?? []).length - gone.size < 1) return doc
  const pages = (doc.pages ?? []).map((p) =>
    p.id !== pageId
      ? p
      : {
          ...p,
          components: (p.components ?? [])
            .filter((c) => !gone.has(c.id))
            .map((c) => {
              if (c.type !== 'panel' || !Array.isArray(c.children)) return c
              const kids = childrenOf(c).filter((k) => !gone.has(k))
              return kids.length === (c.children as unknown[]).length ? c : { ...c, children: kids }
            }),
        },
  )
  return normalizePanels({ ...doc, pages })
}

/** **把一件搬到另一页**（2026-10-15，用户口径「拖动元件滚动的时候也要和 ICK 那样」）。
 *
 *  · **只认顶层件**（`declaredOwnerOf` 为空）：子卡的坐标是**相对父**的，换页要连父一起搬，
 *    那是另一条路（这一版不做 —— 与 ick 那边「跨页只对顶层件开放」同一条边界）。
 *  · **窗口跨页 ⇒ 连它声明的子卡整棵搬**（子卡的相对坐标原样带走，它们跟着框走）。
 *  · `layout` 由画布给（落点＝指针在**目标页**栅格里的位置 − 抓握偏移，按目标页的刻度取整）。
 *  · 页序、页 id、别的页、那一件的其余字段（查询 / 样式 / 关系）**一字不动**。
 *  · 找不到件 / 目标页不存在 / 就是同一页 / **搬完源页会空** ⇒ 原样返回（不抛）。
 *    ⚠️ 最后那一条与 `removeComponent` 同一个理由：一页至少留一个组件。
 *
 *  ⚠️ 与 `reparent` 的分工：那一条管**同一页里换层**（进/出窗口），这一条管**换页**。
 *  画布上「拖到别的页」必须走这一条，**不能**走 `setLayouts` —— 那是拿目标页的格号去写
 *  **源页**那一份定义，松手就是「源页莫名多一张、目标页什么也没变」。 */
export function moveComponentToPage(
  doc: ReportDoc,
  fromPageId: string,
  toPageId: string,
  compId: string,
  layout: ReportLayout,
): ReportDoc {
  if (fromPageId === toPageId) return doc
  const from = (doc.pages ?? []).find((p) => p.id === fromPageId)
  const to = (doc.pages ?? []).find((p) => p.id === toPageId)
  if (!from || !to) return doc
  const comp = (from.components ?? []).find((c) => c.id === compId)
  if (!comp || declaredOwnerOf(from, comp)) return doc
  const moving = new Set<string>([compId])
  if (comp.type === 'panel') for (const id of panelChildrenOf(doc, comp, fromPageId)) moving.add(id)
  if ((from.components ?? []).length - moving.size < 1) return doc
  const moved = (from.components ?? [])
    .filter((c) => moving.has(c.id))
    .map((c) => (c.id === compId ? { ...c, layout } : c))
  const pages = (doc.pages ?? []).map((p) =>
    p.id === fromPageId
      ? { ...p, components: (p.components ?? []).filter((c) => !moving.has(c.id)) }
      : p.id === toPageId
        ? { ...p, components: [...(p.components ?? []), ...moved] }
        : p,
  )
  return normalizePanels({ ...doc, pages })
}

// ---- 窗口（`type:'panel'` 的组件，设计见 `docs/REPORT-CAPABILITY-GAPS-PLAN.md` §3）----
/** 建窗口失败的原因。返回**原因码**而不是一句人话：文案要跟着界面语言走，而且面板要按原因
 *  决定「是提示一句还是干脆别给这个入口」。
 *
 *  与退役的 `GroupIssue` 的差别是有意的：`NO_MEMBERS` / `CROSS_PAGE` 不再存在（窗口是矩形，
 *  没有成员表、也不会跨页），换来的是三种**几何**上的拒绝——它们是这一轮唯一的新约束。 */
export type PanelIssue = 'NO_ROOM' | 'TOO_MANY' | 'TOO_SHALLOW' | 'TOO_DEEP' | 'PARTIAL_OVERLAP' | 'DUPLICATE'

/** 建一个窗口。`rect` 是**外框**（栅格单位，含标题栏那几行）——作者拉的框就是它。
 *
 *  四条几何约束（每一条都对应一个 `PanelIssue`）：
 *  1. `rect` 得在栅格范围内（`inBounds`）；
 *  2. 内容区至少剩 1 行（`h > headerRows`）——否则标题栏吃完就什么都不剩；
 *  3. **要么整个装进去、要么整个在外面**：与已有组件不许**部分重叠**。完全罩住的那些
 *     **不改归属**（归属是现算的，盖上去它们就成了子卡）——这正是「先拉框、再往里放」与
 *     「圈住已有的卡」两条路都走得通的原因；
 *  4. 层数不超过 `MAX_PANEL_DEPTH`。 */
export function addPanel(
  doc: ReportDoc,
  pageId: string,
  rect: ReportLayout,
  title?: string,
): { doc: ReportDoc; panelId: string } | { issue: PanelIssue } {
  const page = (doc.pages ?? []).find((p) => p.id === pageId)
  if (!page) return { issue: 'NO_ROOM' }
  const panels = panelsOfPage(doc, pageId)
  // **只有「一页几个窗口」这一条**（`MAX_PANELS`）：窗口也是组件，从前这里还有一道「整份文档
  // 的组件总数到顶」的检查（`MAX_COMPONENTS = 40`），2026-09-26 随那条上限一起删了。
  if (panels.length >= MAX_PANELS) return { issue: 'TOO_MANY' }
  if (!inBounds(rect)) return { issue: 'NO_ROOM' }
  const rows = PANEL_HEADER_ROWS_DEFAULT
  if (rect.h <= rows) return { issue: 'TOO_SHALLOW' }
  // 一模一样的窗口（同一个矩形）→ 别叠两层框。**这条要排在重叠判前面**：同一个矩形当然
  // 与老框完全重叠，而「自己罩不住自己」——先走重叠判的话报出来的是 `PARTIAL_OVERLAP`，
  // 一句对不上病因的话。
  if (panels.some((c) => sameLayout(c.layout, rect))) return { issue: 'DUPLICATE' }

  // **窗口的 id 不能与页的 id 撞**（2026-09-25 修一个真 bug）：`p_` 这个前缀**页与窗口共用**
  // （`addPage` 也生 `p_`），而这里从前只收了「本页的组件 id」——一份新报表的第一页页 id 正是
  // `p_1`，于是在它上面建的**第一个**窗口拿到的也是 `p_1`，存盘被 sidecar 的 `DUPLICATE_ID`
  // 拒掉（页 id 与组件 id 是**同一个名字空间**，见 `report_schema` 的 `seen_ids`）。
  // 症状是「一建窗口就存不了」，而设计器这一路看着全对（`canPlace`/`addPanel` 的判据都过了）。
  // 现在按**整份文档**的 id 取名，与 sidecar 那条唯一性同一把尺子。
  const id = nextId('p_', [
    ...(doc.pages ?? []).flatMap((pg) => [pg.id, ...(pg.components ?? []).map((c) => c.id)]),
    ...panels.map((c) => c.id),
  ])
  const draft: ReportComponent = { id, type: 'panel', layout: rect, ...(title?.trim() ? { panel: { title: title.trim() } } : {}) }
  const inner = panelInnerOf(draft)

  for (const c of page.components ?? []) {
    if (!overlaps(c.layout, rect)) continue
    // 完全落在内容区里 = 它会成为子卡，不算撞车；否则就是半进半出
    if (contains(inner, c.layout)) continue
    // **已有的窗口罩得住新窗口**时也放行：那是「套一层」，归属判据本来就是
    // 「整个落在内容区里」（`isPanelHolding`），层数由 `MAX_PANEL_DEPTH` 单独管。
    // 少了这条，套窗口在写侧根本走不通——而 sidecar 的 `_validate_page_panels` 是**允许**的
    // （那边对 panel 型撞车算的是对方的内容区），两边对同一份文档给出两个答案。
    if (isPanelHolding(c, rect)) continue
    return { issue: 'PARTIAL_OVERLAP' }
  }
  if (panelDepth(page, draft) > MAX_PANEL_DEPTH) return { issue: 'TOO_DEEP' }
  return { doc: normalizePanels({ ...doc, pages: pagesWithComponent(doc, pageId, draft) }), panelId: id }
}

/** 把**选中的这几张卡**装进一个新窗口（「选中 ≥2 张卡 → 新建窗口」那条路）。
 *
 *  **为什么不能让调用方自己算矩形再调 `addPanel`**：新窗口的标题栏在上边，而卡片默认就摆在
 *  第 0 行（`starterReport` 一出来整页都在第 0 行）。外接矩形往上加标题栏那几行就是负的 y，
 *  `addPanel` 判 `NO_ROOM`——于是这条主入口在一份刚建好的报表上**永远失败**。这里把那件事
 *  接着办完：框钳在 0 以上，差的那几行（`wrapRect` 给的 `shift`）把这一批卡**整体下移**。
 *
 *  下移是这个位置唯一不发明版式的出路，但也不是随便挪——挪之前先问三件事，任一不成立就
 *  `NO_ROOM`（**宁可拒，不静默乱放**）：
 *  1. 挪完还在栅格内（`inBounds`）；
 *  2. 本来就被别的窗口装着的卡，挪完**还得在那个窗口的内容区里**。这条**先于**下面那条重叠判：
 *     整张挪到框外时它与框已经不重叠了，单靠重叠判不出来，而结果是一张卡静默地从「子卡」
 *     变成散在外面的卡（归属是现算的，没有任何提示）；
 *  3. 挪完不压到**没选中**的任何组件——不过**罩得住的窗口不算压**（`isPanelHolding`）：
 *     子卡与它自己的框本来就重叠，少了这条豁免，往窗口里挪一格都挪不动。
 *
 *  窗口型的选中项**不进这批**：整批按同一个格位移挪，而窗口的子卡跟着它走（相对坐标，D3.8）、
 *  它一挪子卡的位置就全变了。要套窗口有 `addPanel` 的往下嵌套那条路（层数由深度上限管）。
 *
 *  **建完框还要把这批卡写成它的子卡**（`reparent` 逐一收编，2026-09-25 改的）：
 *  从前只摆版式、不写 `children`（D3.8 的决定），那批卡因此**还是页级组件**——按**页**的格
 *  摆，窗口内容区那一套（原点 = 标题栏下沿 + `pad`、行距按内容区收过）对它们一点作用都没有。
 *  量出来是「左 0 / 上 0 / 右 0 / 下 0」：框只是恰好贴着它们那一圈，作者设的 `pad` 只管那只框。
 *  而**拖**进去的卡走 `reparent`、是正经子卡——同一个窗口里两种待遇，正是用户说的
 *  「四周边距还没有统一」。收编之后四边都是 `pad`：框是「这批卡的外接矩形 + 一行标题栏」，
 *  折进内层正好铺满内容区减两圈 `pad`。
 *
 *  **`pageContentWidth` 是折坐标要的**：与拖动会话（`layerColPitchOf`）同一个口径，
 *  设计器传画布栅格量出来的宽。 */
export function wrapPanel(
  doc: ReportDoc,
  pageId: string,
  ids: readonly string[],
  /** 页的内容宽（像素）：折坐标要用**页那一层**的列步进（见 `toLayerGrid`）。
   *  设计器传的是画布栅格量出来的宽——与拖动会话（`layerColPitchOf`）同一个口径。 */
  pageContentWidth: number,
): { doc: ReportDoc; panelId: string } | { issue: PanelIssue } {
  const page = (doc.pages ?? []).find((p) => p.id === pageId)
  if (!page) return { issue: 'NO_ROOM' }
  const comps = page.components ?? []
  const chosen = comps.filter((c) => ids.includes(c.id) && c.type !== 'panel')
  const wrapped = wrapRect(chosen.map((c) => c.layout), PANEL_HEADER_ROWS_DEFAULT)
  if (!wrapped) return { issue: 'NO_ROOM' }
  const { rect, shift } = wrapped
  if (!inBounds(rect)) return { issue: 'NO_ROOM' }

  /** 建完框**再把这批卡写成它的子卡**（`reparent`：写 `children` + 把坐标折进内层）。
   *
   *  **为什么非写不可**（2026-09-25 修，用户：「窗口内容区的四周边距还没有统一」）：只摆版式、
   *  不写关系的话，这批卡**还是页级组件**——它们按**页**的格摆，而窗口内容区那一套（原点 =
   *  标题栏下沿 + `pad`、行距按内容区收过）对它们一点作用都没有。量出来的就是
   *  「左 0 / 上 0 / 右 0 / 下 0」：框只是恰好贴着它们那一圈，作者设的 `pad`、`fill`、
   *  标题栏……全都只管那只框本身。而**拖**进去的卡走的是 `reparent`，于是同一个窗口里
   *  两种卡的待遇不一样——这正是「不统一」。
   *
   *  **折完四边就齐了**：框是「这批卡的外接矩形 + 一行标题栏」，所以它们折进内层之后正好
   *  铺满内容区减两圈 `pad`（左/上/右/下都是 `pad`）。 */
  // 下移那一路（`shift > 0`）的三条判据：挪完还在栅格内、本来被别的窗口装着的还得在它内容区里、
  // 挪完不压到**没选中**的任何组件（罩得住的窗口不算压）。任一不成立宁可拒，不静默乱放。
  const moved: Record<string, ReportLayout> = {}
  for (const c of chosen) moved[c.id] = { ...c.layout, y: c.layout.y + shift }
  if (shift) {
    const rest = comps.filter((c) => !(c.id in moved))
    for (const c of chosen) {
      const next = moved[c.id]
      if (!inBounds(next)) return { issue: 'NO_ROOM' }
      const host = comps.find((p) => p.type === 'panel' && !(p.id in moved) && isPanelHolding(p, c.layout))
      if (host && !contains(panelInnerOf(host), next)) return { issue: 'NO_ROOM' }
      if (rest.some((o) => overlaps(o.layout, next) && !isPanelHolding(o, next))) return { issue: 'NO_ROOM' }
    }
  }

  const created = addPanel(shift ? setLayouts(doc, pageId, moved) : doc, pageId, rect)
  if ('issue' in created) return created
  let out = created.doc
  for (const c of chosen) out = reparent(out, pageId, c.id, created.panelId, pageContentWidth)
  return { doc: out, panelId: created.panelId }
}

/** 面板磁贴那条路（左栏点「窗口」）：先找一块空地，再走 `addPanel`。
 *
 *  **为什么不直接复用 `addComponent`**：那边的空闲探测（`freeSlot`）只管「跟已有的卡不重叠」，
 *  而窗口还多两条自己的约束——内容区至少剩 1 行（`TOO_SHALLOW`）、同一个矩形不重复
 *  （`DUPLICATE`）——建完还得过 `normalizePanels`。绕过去的话，磁贴点出来的窗口就是**唯一**
 *  一条没走窗口校验的建窗路径：同一件事两个入口两个答案，正是 §3 要收的口。 */
export function addPanelAt(doc: ReportDoc, pageId: string): { doc: ReportDoc; panelId: string } | { issue: PanelIssue } {
  const page = (doc.pages ?? []).find((p) => p.id === pageId)
  if (!page) return { issue: 'NO_ROOM' }
  const size = defaultComponentSize('panel')
  const slot = freeSlot(page, size.w, size.h)
  if (!slot) return { issue: 'NO_ROOM' }
  return addPanel(doc, pageId, slot)
}

/** 改窗口（浅合并）。与 `patchComponent` 同款：`patch` 里显式给 `undefined` 表示**删掉这个键**。
 *
 *  改完一个键都不剩时**把 `panel` 整个删掉**（不是置 `undefined`）：`{...c, panel: undefined}`
 *  在内存里仍带着这个键，`JSON.stringify` 时才消失——于是「这份定义里有没有 `panel`」在
 *  内存态与落盘态是两个答案，而 `removeComponent` 那边正是按 `panel` 在不在判的。 */
export function patchPanel(doc: ReportDoc, panelId: string, patch: Partial<ReportPanel>): ReportDoc {
  return normalizePanels(mapComponent(doc, panelId, (c) => {
    const next = { ...(c.panel ?? {}), ...patch } as Record<string, unknown>
    for (const k of Object.keys(patch)) if (next[k] === undefined) delete next[k]
    const out = { ...c } as ReportComponent
    if (Object.keys(next).length) out.panel = next as ReportPanel
    else delete out.panel
    return out
  }))
}

/** 改窗口的样子（属性面板那几颗控件）。
 *
 *  **只写非缺省那一侧**——`fill` / `border` 开着不落键（缺省就是开着）、`pad` 等于缺省 6 也不落键、
 *  `headerRows` 等于缺省 1 也不落键。于是「点开又点关」回到的是一份**逐字节相同**的定义
 *  （用户看到的框一模一样，落盘的也是），而将来改缺省只是改 `report-panels` 里那一行。
 *  三样都回到缺省时**连 `panel` 这个键一起删掉**，不留一个空壳对象。
 *
 *  与 `patchPanel` 的分工：那边是「浅合并一层」（`panel` 整个盖掉），这边算的是**往里那一层**。 */
export function setPanelStyle(doc: ReportDoc, panelId: string, patch: Partial<ReportPanel>): ReportDoc {
  const c = findComponent(doc, panelId)
  if (!c) return doc
  const next: Record<string, unknown> = { ...(c.panel ?? {}) }
  for (const [k, v] of Object.entries(patch)) {
    const off = k === 'pad' ? v === undefined || v === PANEL_PAD_DEFAULT
      : k === 'headerRows' ? v === undefined || v === PANEL_HEADER_ROWS_DEFAULT
        // **`panel.filters` 是数组**，得单独认：下面那条兜底判的是 `v !== false`
        // （「只写 false 那一侧」，给 `fill` / `border` 那两颗开关用的），而数组恒不等于 false
        // ⇒ 一条都不写也得走「等于缺省」，否则「把标题栏上那几条全摘掉」会变成**永远摘不掉**
        // （每次写都当非缺省存进去）。空数组＝没写（与 sidecar 的 `PANEL_FILTER_EMPTY` 同一条）。
        : k === 'filters' ? v === undefined || (Array.isArray(v) && !v.length)
          // 标题是**串**：空串与全空白当没写（与 `addPanel` 的 `title?.trim()` 同一条）
          : typeof v === 'string' ? !v.trim()
            : v !== false
    if (off) delete next[k]
    else next[k] = v
  }
  // **整棵替换，不再走 `patchPanel` 的浅合并**：那份合并以文档里现有的 `panel` 为底，
  // 算出来是空对象时它什么也删不掉（「全拨回缺省 → `panel` 键消失」这条就落空了）。
  // 这个函数算的是**往里那一层**，本来就是「结果是什么」而不是「加几笔」。
  return normalizePanels(mapComponent(doc, panelId, (cur) => {
    const out = { ...cur } as ReportComponent
    if (Object.keys(next).length) out.panel = next as ReportPanel
    else delete out.panel
    return out
  }))
}

/** 删窗口：走 `removeComponent`（窗口是组件），所以**子卡一起走**、一页至少留一个那条也在。 */
export function removePanel(doc: ReportDoc, pageId: string, panelId: string): ReportDoc {
  return removeComponent(doc, pageId, panelId)
}

/** 写侧的**唯一收口**：每一条改动路径（建窗口 / 改窗口 / 删窗口 / 删卡 / 删页）都从这儿过一遍，
 *  把坏形状在落盘前收干净。
 *
 *  收三样，都是「不修就一定会画出一个坏框」的：
 *  1. **`panel` 键长在非 panel 类型的组件上**——那是个读不出来也画不出来的死键；
 *  2. **内容区一行都不剩**（`h <= headerRows`）——标题栏吃完就什么都不剩，框是个纯装饰条；
 *  3. **超过 `MAX_PANELS` 个窗口**——多出来的丢掉。
 *
 *  **不修几何**（部分重叠、层数超限）。与退役的 `normalizeGroups` 放着深度不修同一条理由：
 *  那是**结构性**的，修法只有「丢掉谁」一种，而丢谁都不对。所以写侧在 `addPanel` 里当场拒
 *  （`PARTIAL_OVERLAP` / `TOO_DEEP`），sidecar 在校验里报（`PANEL_PARTIAL_OVERLAP` /
 *  `PANEL_TOO_DEEP`），而渲染面照画——重叠的框画出来是两个套着的框，不难看，只是这份定义
 *  不该被存下来。
 *
 *  这与「校验」是两件事：sidecar 那边对坏形状**报错**，这里收的是设计器自己会写出来的形状
 *  ——它的每个动作本来就该产出合法的窗口，收口只是最后一道兜底。
 *
 *  没写 `panel` 的文档**不凭空多出这个键**：`same` 那一判保证一份没有窗口的报表过一遍
 *  逐字节不变。 */
export function normalizePanels(doc: ReportDoc): ReportDoc {
  let live = 0
  let changed = false
  const pages = (doc.pages ?? []).map((p) => {
    let pageChanged = false
    const components = (p.components ?? []).map((c) => {
      // 非 panel 类型上长着 panel 键 → 摘掉（`panelOf` 读侧本来也当没有，这里让落盘也对上）
      if (c.type !== 'panel' && c.panel !== undefined) {
        pageChanged = true
        const out = { ...c } as ReportComponent
        delete out.panel
        return out
      }
      if (c.type !== 'panel') return c
      if (++live > MAX_PANELS) {
        pageChanged = true
        return null
      }
      if (c.layout.h <= panelHeaderRowsOf(c)) {
        pageChanged = true
        return null
      }
      return c
    })
    if (!pageChanged) return p
    changed = true
    return { ...p, components: components.filter((c): c is ReportComponent => !!c) }
  })
  return changed ? { ...doc, pages } : doc
}


/** 新增一页。页面**带一个占位文本组件**——空页在协议里不合法（pages[].components 非空），
 *  与其存一份「保存时才报错」的草稿，不如给一块立刻可编辑的正文；加完真组件再删它。
 *
 *  `opts.drillView` 建的是**视图**（下钻容器里那一页，`docs/REPORT-DRILL-VIEWS-PLAN.md` §2）：
 *  与普通页**一模一样的一页加一个旗标**——照样能被整套设计器编辑（拖拽、布局、字段），
 *  只是不进正文（`report-drill.visiblePages` 那一处过滤）。
 *  不另开一条建页的路：多一条路就多一处会漂的默认值（栅格、占位文本、id 生成规则）。
 *
 *  **恒成功、没有「到顶了」这一支**（2026-10-09 用户：「正文页和视图都不要限制页数」）：从前
 *  这里顶到 `MAX_PAGES = 12` 就返回 `null`，两栏的「新建」据此置灰（`full`），点下去弹
 *  「最多 12 页」。那条门整个撤了——页数是作者自己的事，清单超过 10 行由框自己滚
 *  （`ReportSettingsModal.LIST_BOX`），不再拦在建页这一步。 */
export function addPage(
  doc: ReportDoc,
  title: string,
  placeholder = '',
  opts: { drillView?: true } = {},
): ReportDoc {
  const id = nextId('p_', (doc.pages ?? []).map((p) => p.id))
  const compId = nextId('c_', allComponents(doc).map((c) => c.id))
  const page: ReportPage = {
    id,
    title,
    components: [{ id: compId, type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: placeholder }],
    ...(opts.drillView ? { drillView: true } : {}),
  }
  return { ...doc, pages: [...(doc.pages ?? []), page] }
}

/** 删页。两条约束，破哪条都**原样返回**（调用方据此把按钮置灰）：
 *
 *  1. **至少留一页**（协议硬约束：`pages` 不能空）；
 *  2. **正文至少留一页**——视图页（`drillView`）不进正文，一份只剩视图的报表打开时一页都看不见。
 *     这条是**产品**约束（sidecar 只看 `pages` 非空），所以判据落在客户端这一头。从前只挡了第 1 条，
 *     一份「正文 + 视图」两页的报表于是能把唯一的正文页删掉、只剩那页视图挂着。
 *
 *  删掉一页时**顺手把它被引用的地方清干净**：卡片下钻步骤里 `steps[].view` 存的就是页 id，
 *  页没了那些引用就是死键——读者点上去没有反应，作者回到面板只看到「还没挑视图」，无从知道
 *  那一页去哪了。清的是**那一个键**，步本身（`from` / `to` / `how` / `members`）原样留着：整步删掉
 *  会把作者配好的阶梯一起吃掉，而阶梯跟视图在不在毫无关系。清完那一步就回到「容器但还没挑视图」
 *  这个常态，右栏本来就有那句话（`panel.viewNeeded`）。
 *
 *  **窗口不用清**（退役的 `slimGroups` 那一步没有了）：窗口是这一页上的一个组件，跟着这一页
 *  一起消失，没有第二份「成员表」需要跟着删。反过来也成立——这一页上的卡片被删掉几张，
 *  窗口还在原地、只是空了，那是窗口该有的样子。
 *
 *  **为什么这里自己写 `drillView !== true` 与 `comp.drill.steps`，而不 import `report-drill`**：
 *  `report-drill` → `report-filters` → 本模块 已经是一条回边，再连本模块 → `report-drill`
 *  就把模块图绕成一个环。两处判据各写一遍是**有意的取捨**：这里只有两个布尔表达式，两边的注释
 *  互相点名。顺带一提 `steps` 就是判据本身——老形状的 `levels` 装的是维度名，视图只可能出现在
 *  `steps` 里，而 `normalizeDrill` 在 `steps` 存在时也以它为准。
 *
 *  **正文页也走同一趟清理**（`clearViewRefs` 找不到引用就原样返回那个数组）：被手改坏的定义里
 *  正文页 id 也可能挂在某一步上，一起收掉比留个死键好。 */
export function removePage(doc: ReportDoc, pageId: string): ReportDoc {
  const pages = doc.pages ?? []
  const target = pages.find((p) => p.id === pageId)
  if (!target || pages.length <= 1) return doc
  const rest = pages.filter((p) => p.id !== pageId)
  if (target.drillView !== true && !rest.some((p) => p.drillView !== true)) return doc
  const pagesNext = rest.map((p) => pageWithoutViewRefs(p, pageId))
  return { ...doc, pages: pagesNext }
}

/** 这一页里不再引用 `viewId` 的那份组件清单。**没引用就原样返回同一个数组**——与 `reorderPage`
 *  那条「认不出就返回同一个引用」同一条规矩：`update` 那边按引用比，白造一份新数组会让一次
 *  「删了页却什么都没变」也标成有改动。 */
function clearViewRefs(components: ReportComponent[], viewId: string): ReportComponent[] {
  if (!components.some((c) => (c.drill?.steps ?? []).some((s) => s.view === viewId))) return components
  return components.map((c) => {
    const steps = c.drill?.steps ?? []
    if (!steps.some((s) => s.view === viewId)) return c
    return { ...c, drill: { ...c.drill, steps: steps.map((s) => (s.view === viewId ? stepWithoutView(s) : s)) } }
  })
}

function pageWithoutViewRefs(page: ReportPage, viewId: string): ReportPage {
  const comps = page.components
  if (!comps) return page
  const next = clearViewRefs(comps, viewId)
  return next === comps ? page : { ...page, components: next }
}

/** 一步去掉 `view` 的那一份。**逐键重建**而不是解构丢掉（`const { view, ...rest }`）：`DrillStepSpec`
 *  的键序是 `from` / `to` / `how` / `act` / `view` / `jump` / `members`，重建出来与「原本就没写过
 *  view」逐字节相同——定义序列化按插入序走，键序变了 `docDirty` 就永远为真、保存按钮一直亮着。
 *
 *  **`act` / `jump` 是 2026-09-25 补上的**（与 `report-drill.stepOf`、`withStepChoice` 逐键对齐）：
 *  少写这两个键，删掉一页视图会把引用它的那几步上的逐级点法**顺手抹掉**——那一级悄悄退回
 *  「往下钻」，而屏幕上只是「我明明配过这里」。 */
function stepWithoutView(step: DrillStepSpec): DrillStepSpec {
  const next: DrillStepSpec = { from: step.from }
  if (step.to !== undefined) next.to = step.to
  if (step.how !== undefined) next.how = step.how
  if (step.act !== undefined) next.act = step.act
  if (step.jump !== undefined) next.jump = step.jump
  if (step.members !== undefined) next.members = step.members
  return next
}

export function renamePage(doc: ReportDoc, pageId: string, title: string): ReportDoc {
  return { ...doc, pages: (doc.pages ?? []).map((p) => (p.id === pageId ? { ...p, title } : p)) }
}

/** 页序调整：把 `pageId` 挪到 `toId` 那一页当前所在的位置上。是**移动不是交换**——中间那几页
 *  顺次让开，与拖拽时看到的让位方向一致（交换在拖过两页以上时结果对不上眼睛）。 */
export function reorderPage(doc: ReportDoc, pageId: string, toId: string): ReportDoc {
  const pages = [...(doc.pages ?? [])]
  const from = pages.findIndex((p) => p.id === pageId)
  const to = pages.findIndex((p) => p.id === toId)
  if (from < 0 || to < 0 || from === to) return doc
  const [moved] = pages.splice(from, 1)
  pages.splice(to, 0, moved)
  return { ...doc, pages }
}

/** 草稿与基准是否不同。比 JSON 串即可——草稿是从基准一路 spread 出来的，键序不会乱。 */
export function docDirty(base: ReportDoc, draft: ReportDoc): boolean {
  return JSON.stringify(base) !== JSON.stringify(draft)
}

// ---------------------------------------------------------------------------
// 协议字段 → 设计器编辑面
// ---------------------------------------------------------------------------

/** 字段路径（`[n]` 归一成 `[]`）→ 设计器里怎么改它。
 *
 *  **新增协议字段必须在这里表态**，否则 `report-design.spec.ts` 会用覆盖全类型的 fixture
 *  当场报红——那条测试防的正是「AI 能写、设计器改不了」的字段悄悄长出来（那等于把手工路径
 *  又降级回「只能让 AI 重出一遍」）。真源是 sidecar 的 `report_schema.py`，它加了字段
 *  就同步更新这份表 + spec 的 fixture。
 *
 *  `readonly` 的那些各有去处，不是没人管：`version` 是协议常量；两个 `datasetId` 由 sidecar
 *  盖章（stamp_dataset）；`id` 由生成器管；`data.values`
 *  与 `refresh` 是快照态，写它们属导出/刷新流程。 */
export const FIELD_EDITOR: Record<string, 'editable' | 'readonly'> = {
  version: 'readonly',
  'report.name': 'readonly',
  // 主题与「打开时的形态」都**在设计器里可改**：它们既是产物的默认，也是画布上立刻看得见的东西
  // （主题一改整屏换色），所以归设计器管，不再由生成器 / 预览工具条独占。
  'report.theme': 'editable',
  'report.view': 'editable',
  // 产物里那两颗控件锁不锁（true = 不出那颗控件、读者改不了）。作者在设计时定，属定义的一部分。
  'report.lock.theme': 'editable',
  'report.lock.view': 'editable',
  // 整份报表的卡片样式一档（2026-10-13 第一百三十一轮）。**在设计器里可改**，与 `theme` 同一个
  // 理由：它一改画布上所有卡片当场换一副长相。**只有这一档**——逐卡那两颗 `fill`/`border` 开关
  // 2026-09-26 起退役（右栏没有它们），这一档落在报表元信息里，管的是这一份里所有卡片的同一副脸。
  'report.cardStyle': 'editable',
  'dataSources[].id': 'readonly',
  'dataSources[].datasetId': 'readonly',
  // `sheet` 是「源决定表」那件事的落点（`query.sheet` 的迁址）：由「添加源」那一步的选表框定下
  // （只在这份文件有多张 sheet 时才问），与 `id`/`datasetId` 同属「有人管但不是手改」。
  // 要换表就删掉这个源再加一个——留着两套「谁说了算」才是真的坏。
  'dataSources[].sheet': 'readonly',
  // 物化时由 sidecar 逐源回写：手改它只会让哈希对不上，从而白丢一次重算。
  'dataSources[].dataHash': 'readonly',
  // 这一份源**没能物化**（超行数上限、表不在了…）时记下理由：它的卡片退回保存前那份预印快照、
  // 不随筛选变化。同样是保存时回写的，成功那份会把旧的理由清掉。
  'dataSources[].frozen': 'readonly',
  // 筛选栏：五个字段都由设计器顶上的筛选栏改（见 report-filters.ts）。`id` 是生成出来的键，
  // 与组件 id 同理不给手改。`default` 两种形状各出现一次（单选是串、多选是串数组），
  // 归一化后是两条路径——这是 `collectFieldPaths` 的规则，不是笔误。
  'filters[].id': 'readonly',
  'filters[].label': 'editable',
  'filters[].field': 'editable',
  'filters[].control': 'editable',
  'filters[].default': 'editable',
  'filters[].default[]': 'editable',
  // 作用范围（= `dataSources[].id` 的子集）：缺省时键根本不存在（= 按字段名自动），
  // 给了值就是设计器筛选栏那个「指定源」控件写的。
  'filters[].sources[]': 'editable',
  // 生成 `.dataset` 时由 sidecar 算并回写：手改它只会让哈希对不上，从而白丢一次重算。
  dataHash: 'readonly',
  'pages[].id': 'readonly',
  'pages[].title': 'editable',
  // 视图旗标（`drillView: true`）：这一页只在容器里出现，不进正文/打印/导出（视图方案 §2.2）。
  // 写它的是设计器那颗「新建视图」（`addPage` 的 `opts.drillView`）——**只许写 `true`**（校验只认这一
  // 侧，`false` 是会被拒的错形状），「不是视图」= 这个键压根不存在，没有写 `false` 那一条路。
  'pages[].drillView': 'editable',
  'pages[].components[].id': 'readonly',
  'pages[].components[].type': 'editable',
  'pages[].components[].layout.x': 'editable',
  'pages[].components[].layout.y': 'editable',
  'pages[].components[].layout.w': 'editable',
  'pages[].components[].layout.h': 'editable',
  // 这张卡片打在哪份源上（= `dataSources[].id`）。属性面板的「数据源」下拉写它，
  // 且只在有第二份源时才出现；**缺省 = 第一份源**，所以存量文档一个字不改就还是老样子。
  // 它写在 `data` 下而不是 `query` 下：`DatasetQuerySpec` 被 sidecar 的 `dataset_query` 与
  // AI 工具 schema 逐字共用，塞个非 DSL 的键进去会被 `plan` 静默无视。
  'pages[].components[].data.source': 'editable',
  'pages[].components[].data.query.sheet': 'readonly',
  'pages[].components[].data.query.dimensions[]': 'editable',
  'pages[].components[].data.query.measures[]': 'editable',
  // 度量可以是裸列名，也可以是内联 `{agg, column, alias}`（记录数就是 `{agg:'count'}`）。
  // 属性面板按「一条度量一行」给三个控件，所以逐字段表态；三个都可缺省。
  'pages[].components[].data.query.measures[].agg': 'editable',
  'pages[].components[].data.query.measures[].column': 'editable',
  'pages[].components[].data.query.measures[].alias': 'editable',
  'pages[].components[].data.query.filters[].field': 'editable',
  'pages[].components[].data.query.filters[].op': 'editable',
  'pages[].components[].data.query.filters[].value': 'editable',
  'pages[].components[].data.query.sort[].field': 'editable',
  'pages[].components[].data.query.sort[].direction': 'editable',
  'pages[].components[].data.query.limit': 'editable',
  'pages[].components[].data.values': 'readonly',
  'pages[].components[].chart.type': 'editable',
  'pages[].components[].chart.series[].kind': 'editable',
  'pages[].components[].chart.series[].axis': 'editable',
  // `chart.style` 那六个可读性旋钮（形状归 `chart.type`，这些是与形状**正交**的偏好）。
  // 六个都可缺省，右栏按图型只画用得上的几个，sidecar 对「用在不生效图型上」的当场报
  // `CHART_STYLE_UNUSED`。`refLine` 拆成两条而不是一条：判别式 `kind` 与它带的那个数是
  // patch 里两个各自可寻址的字段（只写 `{kind:'value'}` 不给 value 会被 sidecar 拒），
  // 与 combo 的 `series[]` 是同一个理由。
  // **单位不在这里**（原有一个 `style.unit`，2026-09-22 删了）：它归下面的 `numberFormats[]`。
  'pages[].components[].chart.style.smooth': 'editable',
  'pages[].components[].chart.style.numbers': 'editable',
  'pages[].components[].chart.style.legend': 'editable',
  'pages[].components[].chart.style.radius': 'editable',
  'pages[].components[].chart.style.zoom': 'editable',
  'pages[].components[].chart.style.refLine.kind': 'editable',
  'pages[].components[].chart.style.refLine.value': 'editable',
  'pages[].components[].text': 'editable',
  // 文本块专有的几件（档位/水平对齐/垂直对齐/壳/富文本）。五个都可缺省，属性面板各给一个控件，
  // 所以与 `data.query.measures[]` 那三个一样逐字段表态。
  'pages[].components[].textStyle.tier': 'editable',
  'pages[].components[].textStyle.align': 'editable',
  'pages[].components[].textStyle.valign': 'editable',
  'pages[].components[].textStyle.boxed': 'editable',
  // `rich`（§22.6）与上面四条同一档：右栏「样式」里一颗复选框，**提示词不教这个键**
  // （它是一次协议决定，开不开只有作者知道），所以这一条说的是「这格归作者」，不是说模型会写。
  'pages[].components[].textStyle.rich': 'editable',
  // 指标卡专有的那一棵（`§22.9` D1，六项都可缺省，右栏「样式」里各给一个控件）。
  // **它这一列的读法是「人配还是机器算」**，而这一棵是纯人配的：提示词不教这个键
  // （方案 §22.9 落点那句「不教给模型 = 只有人会用得上」），所以六个 `editable` 说的是
  // 「这六格归作者」，不是说「模型今天会写它们」。`align`/`valign` 是复用文本块那两个词的
  // **同一个名字**，但落点是另一棵子树——`textStyle` 那四条管不到指标卡（长在指标卡上会被
  // sidecar 拒），所以这里六条一条都不能省。
  'pages[].components[].kpiStyle.align': 'editable',
  'pages[].components[].kpiStyle.valign': 'editable',
  'pages[].components[].kpiStyle.tier': 'editable',
  'pages[].components[].kpiStyle.arrange': 'editable',
  'pages[].components[].kpiStyle.title': 'editable',
  'pages[].components[].kpiStyle.progress': 'editable',
  // 筛选器格子专有的那一对（那排控件在格子里怎么摆）。只有 `type==='filter'` 有意义，
  // 而**缺省与文本那条不同**：文本缺省 `top`，筛选器缺省 `middle`（见 report-filters.ts 的
  // `FILTER_VALIGN_DEFAULT`）。两个都可缺省，右栏的筛选器面板各给一个控件。
  'pages[].components[].filterStyle.align': 'editable',
  'pages[].components[].filterStyle.valign': 'editable',
  // 图片块专有的那一棵（只有 `image` 有意义）。三个都可缺省**但 `data` 实际上不会缺**：
  // 面板那一步是「点磁贴 → 选文件 → 才落这张卡」（选文件取消掉就不落卡），所以由面板造出来的
  // 图片块恒带着图；手写/回滚来的空壳由 sidecar 拒（`IMAGE_MISSING`）。三个都 editable 的理由
  // 与 `textStyle` 那几条一样：右栏各给一个控件（换图 / 三档 fit / 替代文字），改的就是这三个键。
  'pages[].components[].image.data': 'editable',
  'pages[].components[].image.fit': 'editable',
  'pages[].components[].image.alt': 'editable',
  // 2026-10-13（第一百三十一轮）新加那七种组件的专属键。三个都可缺省的也要**全写出来**：
  // 面板上真能改，而缺省的键采集不到路径——少写一条会被下一条测试判成死键（与 `image.fit`
  // 那条同一个坑）。三个版式件的 `divider`/`heading`（`spacer` 一个专属键都没有）同理。
  'pages[].components[].divider.dir': 'editable',
  'pages[].components[].divider.line': 'editable',
  'pages[].components[].divider.thick': 'editable',
  // 标题条那一句话走与文本块同一个渲染器（`{{变量}}` 也认），所以它落在 `heading.text` 上
  // 而不是复用组件级那个 `text`——那个键是文本支专有的，长在别处是硬错（sidecar 两向都拒）。
  'pages[].components[].heading.text': 'editable',
  'pages[].components[].heading.bar': 'editable',
  'pages[].components[].heading.rule': 'editable',
  'pages[].components[].heading.align': 'editable',
  'pages[].components[].progress.shape': 'editable',
  'pages[].components[].progress.max': 'editable',
  'pages[].components[].progress.target': 'editable',
  'pages[].components[].rank.top': 'editable',
  'pages[].components[].rank.bar': 'editable',
  'pages[].components[].metricGroup.cols': 'editable',
  'pages[].components[].metricGroup.label': 'editable',
  'pages[].components[].chartTable.split': 'editable',
  'pages[].components[].chartTable.rows': 'editable',
  // 对比卡专有的那一棵（只有 `compare` 有意义）。`baseline` 是**判别式 + 各自的载荷**：
  // 三档里只有 `const` 认 `value`（`measure` 的对照值就是 `query.measures[1]`，不再带一份表达式
  // ——带一份就有「面板改的是哪一份」的第二个真源），`label` 两档都认（作者手填的列名，如「预算」）。
  // `none` 那档一个键都不多。三个都可缺省，缺省 = 只出「本期」一列。
  'pages[].components[].compare.baseline.kind': 'editable',
  'pages[].components[].compare.baseline.value': 'editable',
  'pages[].components[].compare.baseline.label': 'editable',
  // 四档列开关，**缺省全开**（与 `style` 那几个旋钮同款：写 false 才是关）。
  'pages[].components[].compare.show.base': 'editable',
  'pages[].components[].compare.show.diff': 'editable',
  'pages[].components[].compare.show.pct': 'editable',
  'pages[].components[].compare.show.bar': 'editable',
  // 涨是好还是坏（成本类指标要 `down`）。一个词同时决定差额配色与方向标，不设第二个旋钮。
  'pages[].components[].compare.goodWhen': 'editable',
  // 表尾合计行（只有 table 有意义）。**它同时是正确性开关与成本开关**：标了 true 才会为这张表
  // 多查一次「去掉分组维度」的口径，没标的一分钱不多花（见 report-sources 的 `totalsSpecOf`）。
  'pages[].components[].totals': 'editable',
  // 分组小计（只有 table 有意义，且要 ≥2 个维度才生效）。同样的成本开关性质：标了才会多查一次
  // 「只留头一个维度」的口径。**维度不足不硬拒**——让 AI 写一次就驳回整份报表，代价远大于一个
  // 不生效的开关（面板把它置灰并说明原因，人也就看得见）。
  'pages[].components[].subtotals': 'editable',
  // 下钻阶梯（只有 table/chart 有意义；kpi 是跟随者，sidecar 两边都拒）。
  // `levels` 是**派生视图**（`drillLevelsOf`）：写侧一律只写 `steps`，这一条留着是因为存量定义
  // 里全是 `levels`，而「AI 能写的字段、人也能改」这条规矩对它同样成立——面板读到老形状就在
  // 写回时升级成 `steps`（改一层即整条升级）。
  'pages[].components[].drill.levels[]': 'editable',
  // 步骤表（真源，`REPORT-DRILL-MODES-PLAN.md` §2）：一步一 `from`/`to`/`how`，`how` 缺省「原位」。
  // 五个取值（`原位` / `抽屉` / `弹窗` / `页面` / `结束`）在 `DrillHow` 那一份类型上，这里只是一条路径。
  // **`steps[]` 这个容器本身不表态**——`collectFieldPaths` 从不采集对象/数组容器（`format[]` /
  // `format[].steps[]` / `numberFormats[]` 三条同样没有），写它只会是一条被死键测试逮住的多余条目。
  // 步内配置按**是不是链尾步**分家：`members`/`view` 只属于带 `to` 的那些步，
  // 链尾步只有 `view`（`_validate_step_config` 对写错的那种是硬拒），
  // 所以几条各自表态、面板按那一行是哪一种只画用得上的那几条。
  'pages[].components[].drill.steps[].from': 'editable',
  // `to` 缺席 = **链尾步**（`isTailStep`）：链上最后那一站，容器里装的是**它自己挑的那份视图**。
  // 它不是「更进一步的那一级」，所以没有默认值可填，也没法被单独写出来——缺了就是缺了。
  'pages[].components[].drill.steps[].to': 'editable',
  'pages[].components[].drill.steps[].how': 'editable',
  // 容器里展的那份**视图**（页 id）：从面板写，所以是 editable。**链尾步只靠它**——
  // 没挑视图的链尾步照样存得下，只是那一格点不开（`drillTailLive`）。旧 `members[]` 留着是同一条
  // 口径——面板不再提供它（视图方案 §3.2 拍板 ④），但写着它的老定义照样读得出来、也照样能改。
  'pages[].components[].drill.steps[].view': 'editable',
  'pages[].components[].drill.steps[].members[]': 'editable',
  // 逐级的**点法**（2026-09-25，`REPORT-DRILL-CLICK-MODEL-PLAN.md`「逐级点一格」那一节）：
  // `act` 是三件「点了不往下钻」的事（narrow/select/jump），**缺省（不写）＝ 往下钻**——所以它是
  // 面板那一颗八档下拉里除「换到下一级」之外的三个出口，与 `how`/`view`/`members` 互斥
  // （sidecar 的 `STEP_ACT_WITH_HOW`：那一步不钻，容器那几样没有一处会读）。
  // `jump` 与组件级那个**同一个形状、同一处校验**（sidecar 的 `_validate_jump_obj`），
  // 只在 `act === 'jump'` 时有意义（`STEP_JUMP_UNUSED` 管写错的那一半）。
  // 四条一律 `editable`，理由同上：这一列说的是**「这一格是人配的还是机器算的」**，不是
  // 「今天有没有旋钮」。`param.sources` 照样没有控件（与组件级那条同款），但要一直是活键。
  'pages[].components[].drill.steps[].act': 'editable',
  'pages[].components[].drill.steps[].jump.to': 'editable',
  'pages[].components[].drill.steps[].jump.param.field': 'editable',
  'pages[].components[].drill.steps[].jump.param.sources[]': 'editable',
  // 逐卡的**下钻参数口径**（`REPORT-DRILL-VIEWS-PLAN.md` §5.4）：三样各表态、都可缺省
  // （不写 = 全吃）。容器本身不表态，理由同 `steps[]`——`collectFieldPaths` 不采集对象容器。
  'pages[].components[].drillParams.click': 'editable',
  'pages[].components[].drillParams.filters': 'editable',
  'pages[].components[].drillParams.path': 'editable',
  // 点一格干什么（T10 的 `onClick` + D1 的高亮 `selectStyle`）。
  // **`onClick` 是 D1 补上的**：T10 落地时这里与 fixture 两边都漏了它，于是那条「每个协议字段
  // 都得表态」的测试**测不到它**（它查的是「fixture 里出现的键表过态没有」，键压根不在 fixture 里
  // 就查不出来）。D1 加第三个取值时一并补上——顺带把这条纪律的缺口现身说法记在这儿。
  // 卡片那圈壳的两颗开关（2026-09-25）：`cellChromeOf` 是各个画法共用的那一份判据，
  // 两条都**只写 `false` 那一侧**（与 `panel.fill` / `panel.border` 同款）——不写就是画。
  'pages[].components[].fill': 'editable',
  'pages[].components[].border': 'editable',
  'pages[].components[].onClick': 'editable',
  // 高亮的样子：只写非缺省那一侧，所以「没写」＝ 缺省那一档。两个键都可缺省，而**缺省的键采集不到
  // 路径**——要它们一直是活键，fixture 里那份就得写全（与 `image.fit` / `panel.pad` 同款）。
  'pages[].components[].selectStyle.scope': 'editable',
  'pages[].components[].selectStyle.fade': 'editable',
  // 跳转（D2 的 `jump`）：读者点一格 → 跳到另一页，并把那一格的条件带过去。三个键都可缺省
  // （`param` 整棵、`param.field`、`param.sources`），而**缺省的键采集不到路径**——要它们一直是
  // 活键，fixture 里那份就得把三键写全（与 `selectStyle` / `image.fit` 同款）。
  //
  // `to` 与 `param.field` 从 D2.5 起有了控件（面板那一栏「点一格跳到哪儿」的两颗下拉，写回走
  // `setJumpTarget` / `setJumpParamField`）——**那一栏 2026-09-25 退役了**（逐级点一格：跳转成了
  // 每一级那颗八档下拉里的一档，写回走 `withStepChoice` / `setStepJumpField`），所以这两个键现在
  // 只有**逐级那一份**（`steps[].jump.*`，就写在下面）与手改的定义在写；`param.sources` **仍然
  // 没有**控件（缺省已经够用，不提供这一档）。三个键一律写 `editable`：这一列说的是**「这一格是
  // 人配的还是机器算的」**，不是「今天有没有旋钮」。`refresh` 那种才是 `readonly`——它由刷新流程
  // 算出来写进去，手改等于伪造对账结论。
  'pages[].components[].jump.to': 'editable',
  'pages[].components[].jump.param.field': 'editable',
  'pages[].components[].jump.param.sources[]': 'editable',
  'pages[].components[].format[].col': 'editable',
  'pages[].components[].format[].kind': 'editable',
  'pages[].components[].format[].steps[].gte': 'editable',
  'pages[].components[].format[].steps[].tone': 'editable',
  'pages[].components[].format[].else': 'editable',
  // 数字格式（一个数值列印成什么文本）。与 `format[]` **同形**（数组 + `col`）但正交：那个管颜色、
  // 这个管文本。逐字段表态的理由也一样——右栏按「一条一行」给控件，两个字段各自可寻址、都可缺省
  // （`kpi` 不写 `col`，由 sidecar 判）。
  // 🔴 **2026-10-17 起只剩这两位**：三档那几位（`decimals`/`unit`/`percent`）已从协议里删掉
  // （选定 B：数字格式只做模板），读入时由 `report-migrate.migrateNumberFormats` 折成 `template`。
  // 谁把老键写回来，`report-design.spec.ts` 那条「fixture 里出现的键都表过态」会当场变红。
  'pages[].components[].numberFormats[].col': 'editable',
  'pages[].components[].numberFormats[].template': 'editable',
  // 窗口（`type:'panel'`）专有的那一棵：**外框自己**的参数。五个都可缺省，右栏的窗口面板各给
  // 一个控件——标题（文本框）、标题栏行数（数字）、内边距（滑杆）、底色/边框（两个开关）。
  // 与 `textStyle` / `image` / `compare` 那几棵同一条规矩：容器本身不表态（`collectFieldPaths`
  // 不采集对象容器），只表态叶子。
  //
  // **`layout` 不在这儿**：窗口的外框就是它的 `layout`，已经在上面那四条里了——这是这一轮
  // 与退役的 `doc.groups[]` 最大的结构差别（那边框是「成员外接矩形」算出来的，没有自己的坐标；
  // 这边矩形就是定义本身，所以能被拖动、缩放，也所以 `clampPanelResize` 有用武之地）。
  'pages[].components[].panel.title': 'editable',
  'pages[].components[].panel.headerRows': 'editable',
  'pages[].components[].panel.pad': 'editable',
  'pages[].components[].panel.fill': 'editable',
  'pages[].components[].panel.border': 'editable',
  // 标题栏里摆哪几条筛选器（`panel.filters[]`，2026-09-25）：作用是**两件事一起定**
  // ——画在这个窗口的标题栏上，且只作用于这个窗口（含子树）。删筛选器时由
  // `clearPanelFilterRefs` 顺手清引用。
  'pages[].components[].panel.filters[]': 'editable',
  // 刷新记录整棵只读：它由刷新流程（预检 + 确认框）算出来写进去的，手改它等于伪造对账结论
  refresh: 'readonly',
}

/** 值不定的子树：`data.values` 的行是任意列名（列随查询变），`refresh` 整棵由上一条流程写。
 *  两边都不逐字段表态，整棵只给一条 readonly——`collectFieldPaths` 走到这里就不往下钻了。 */
export const OPAQUE_SUBTREES: readonly string[] = ['pages[].components[].data.values', 'refresh']

/** 具体路径 → 归一化路径（`pages[2].components[0].layout.x` → `pages[].components[].layout.x`） */
export function normalizeFieldPath(path: string): string {
  return path.replace(/\[\d+\]/g, '[]')
}

export function fieldEditorOf(path: string): 'editable' | 'readonly' | undefined {
  return FIELD_EDITOR[normalizeFieldPath(path)]
}

/** 走一遍文档，列出**覆盖面**上的路径：叶子，以及在 `opaque` 处整棵收口的子树根。
 *  测试用它比对 `FIELD_EDITOR`——多一个协议字段就多一条路径，没表态就当场红。 */
/** 改 `report` 那一块（主题 / 自定义主题 / 产物打开时的形态 / 那两颗控件锁不锁）。
 *
 *  **只动传进来的那几项**：设计器一次改一个，整块替换会把别处刚写下的值抹掉。
 *  空值一律**删键**——协议里「没写 view」＝ paged、「没写 lock」＝ 都不锁，而留一个
 *  `view: undefined` 会以 `null` 落进 JSON，那是另一个东西（与 `setFilters` 删空键同一条规矩）。 */
export function setReportMeta(
  doc: ReportDoc,
  patch: Partial<
    Pick<
      ReportDoc['report'],
      'theme' | 'customTheme' | 'view' | 'lock' | 'cardStyle' | 'headAlign' | 'legendAlign' | 'numberFormats'
    >
  >,
): ReportDoc {
  const next = { ...doc.report, ...patch }
  if (next.view === undefined) delete next.view
  // 自定义主题：挑回某套预置时把整个键删掉（不是写个空对象）。**「有没有 customTheme」正是
  // 渲染那条分岔**（`resolveTheme` 认它、`editorThemeName` 靠它决定作者停在哪儿），
  // 留一个 `{base:'business',overrides:{}}` 就是给一份**什么都没改过**的报表写上一段自定义配置
  // ——作者从没进过那个面板，定义里却记着它。
  // 面板里那个「恢复这一格」改的是 `overrides` 里的某一格，不走这条（见 `ReportSettingsModal`）。
  if (next.customTheme === undefined) delete next.customTheme
  if (next.lock === undefined) delete next.lock
  else if (!Object.keys(next.lock).length) delete next.lock
  // 卡片样式回到缺省（`plain`）时把键删掉：缺省就是「今天的样子」，留着键只会让定义里多一条
  // 与没写过同义的项（同上面页名、锁那两条）。调用方因此可以直接递 `undefined`。
  if (next.cardStyle === undefined) delete next.cardStyle
  return { ...doc, report: next }
}

/** 页名自 2026-10-17 起**恒出**：设计器里那颗「分页名称」设置已删（用户：「把分页名称删除掉，
 *  要一直显示，不需要切换」）。老定义里那个 `showPageNames` 键不再读——布尔或按形态分开的旧形状
 *  都当没写过；产物、预览与画布一律出页名。 */

export function collectFieldPaths(value: unknown, prefix = '', opaque: readonly string[] = []): string[] {
  if (prefix && opaque.includes(prefix)) return [prefix]
  if (Array.isArray(value)) {
    const key = `${prefix}[]`
    return value.flatMap((v) => (v !== null && typeof v === 'object' ? collectFieldPaths(v, key, opaque) : [key]))
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
      collectFieldPaths(v, prefix ? `${prefix}.${k}` : k, opaque),
    )
  }
  return [prefix]
}

// ---------------------------------------------------------------------------
// 起始报表
// ---------------------------------------------------------------------------

/** 「新建报表」的起始文档：一页一张明细表，绑到语义层的前一个维度 + 前两个度量。
 *
 *  为什么不是一个空壳：协议要求每页至少一个组件，空壳根本存不下去。给一张真能取数的表，
 *  用户一打开就有东西可改（拖版式、换图型、删掉重来），比对着空白画布强。
 *  取不到度量（语义层空）时退回一个占位文本组件，照样是合法文档。 */
export function starterReport(name: string, pageTitle: string, fields?: ReportFields): ReportDoc {
  const doc: ReportDoc = {
    version: '1.0',
    report: { name, theme: DEFAULT_SHARED_THEME },
    dataSources: [{ id: '数据' }],
    pages: [{ id: 'p_1', title: pageTitle, components: [] }],
  }
  const bindable = !!fields?.measures?.length || !!fields?.dimensions?.length
  const added = addComponent(doc, 'p_1', bindable ? 'table' : 'text', { fields })
  return added?.doc ?? doc
}

/** 文件夹上「新建报表」的起始文档：**没有数据源**，一页一块占位正文。
 *
 *  与 `starterReport` 的分工是入口的分工：那个从数据表出发，所以源和绑定在创建那一刻就定了；
 *  这个从文件夹出发，源要等进了设计器再选（见 report-sources 的换源重绑）。
 *  两块都不能复用：`starterReport` 的 text 支只走 `fields` 缺省路径，文案写死 `FALLBACK_TEXT`，
 *  没有把 `text` 透传进去的口子；而且它写死 `dataSources: [{ id: '数据' }]`。
 *  **占位文本不是可选的**——协议要求每页至少一个组件，空壳存不下去。 */
export function blankReport(name: string, pageTitle: string, text: string): ReportDoc {
  const doc: ReportDoc = {
    version: '1.0',
    report: { name, theme: DEFAULT_SHARED_THEME },
    dataSources: [],
    pages: [{ id: 'p_1', title: pageTitle, components: [] }],
  }
  const added = addComponent(doc, 'p_1', 'text', { text })
  return added?.doc ?? doc
}

/** 组件的可用输出列（属性面板的条件格式/数字格式要按列名选，故**只取数值列**）。
 *
 *  `role` 在这里是「这一列是不是数值列」这一个判据——明细表也照它走：明细的数值列在
 *  `query_dsl.plan` 里报的就是 `measure`（一个聚合都没有，报的纯粹是列形态），所以这张卡上
 *  金额列照样在候选里、订单号照样不在。别把它读成「聚合过的列」，也别为明细另开一条判据。
 *
 *  **只认取到数的那份结果**：列名是 `query` 的输出，没跑过就无从判断拼没拼错。 */
export function outputMeasureColumns(result?: { columns?: { name: string; role: 'dimension' | 'measure' }[] }): string[] {
  return (result?.columns ?? []).filter((c) => c.role === 'measure').map((c) => c.name)
}

/** 组件的**日期列**（A5 那排日期格式的候选）。
 *
 *  判据是结果里的 `dateLike`，而它是 `query_dsl.plan` 转抄的 `semantic.is_date_like`
 *  ——**看值不看列名**：一列叫「月份」但存的是 `"9月"` 就不是日期列，一列叫「区间」但存的是
 *  `"2026-09-01"` 就是。所以候选只可能来自取过数的结果，`query` 自己拼不出来。
 *
 *  **与 `_validate_date_formats` 是同一把尺**（sidecar 那边也读 `dateLike`）：面板给得出的列、
 *  sidecar 就收得下——「选得到却存不进去」与反过来的那种「存下去了屏幕上没反应」都从这里断掉。
 *  `dateLike` 只在为真时才写在结果里（见 `office-client` 的 `DatasetQueryResult`），所以判的是真值。
 *
 *  `role` 只为了容下整份 `DatasetQueryResult` 的列对象（与 `outputMeasureColumns` 那份签名对得上），
 *  **判据里不看它**——一个日期列的形态与它是不是维度无关（见上面那条）。 */
export function outputDateColumns(result?: { columns?: { name: string; dateLike?: boolean; role?: 'dimension' | 'measure' }[] }): string[] {
  return (result?.columns ?? []).filter((c) => c.dateLike === true).map((c) => c.name)
}

/** 表格的显示选项（`component.table`，T6）**落键前的整理**：三格里没内容的一律不写。
 *
 *  与 `newFormatRule` 同一个理由——`JSON.stringify` 会把 `undefined` 落成 `null`，而协议里
 *  「没有这个键」与「这个键是 null」是两种形状（sidecar 那边一棵树整个不认 `null`）。
 *  三格都空时连 `table` 本身都不写：作者在面板上把 `search` 打开又关掉，定义里不该留下一棵
 *  空树——那会让「AI 写的」与「点出来的」两份 JSON 从这一刻起对不上，而它们本该逐字相同。
 *
 *  `frozen: 0` 与 `subtotals: false` 一样是**同义的两种写法**，这里归一成「不写」：
 *  渲染侧读的都是 `> 0` / `=== true`，留着 0 只是让定义多一处没人读的差别。 */
export function tidyTable(spec: ReportTableSpec | undefined): ReportTableSpec | undefined {
  if (!spec) return undefined
  const columns: Record<string, { w?: number; hidden?: boolean }> = {}
  for (const [name, one] of Object.entries(spec.columns ?? {})) {
    // 列宽按像素取整、并夹在 `MIN_COL_W..MAX_COL_W` 里：拖动给的是小数，而 `w` 的判据
    // （sidecar 那条 `TABLE_COL_W_RANGE`、画布上的 grip）全是整数。夹住而不是原样留着，
    // 是为了让面板上任何一次编辑顺手把超界的值（AI 写的、手改 JSON 留下的）修回合法区间——
    // 否则用户会看到一份「保存按钮一直红着，而面板上那颗控件显示的就是 2000」的定义。
    const raw = typeof one?.w === 'number' && Number.isFinite(one.w) ? one.w : undefined
    const w = raw === undefined ? undefined : Math.min(MAX_COL_W, Math.max(MIN_COL_W, Math.round(raw)))
    // `hidden: false` 与「没配过」同义，一并归一（面板上「显示」那一档写回来的就是 false）
    const hidden = one?.hidden === true ? true : undefined
    if (w !== undefined || hidden !== undefined) {
      columns[name] = { ...(w !== undefined ? { w } : {}), ...(hidden !== undefined ? { hidden } : {}) }
    }
  }
  const next: ReportTableSpec = {
    ...(Object.keys(columns).length ? { columns } : {}),
    ...(typeof spec.frozen === 'number' && Number.isFinite(spec.frozen) && spec.frozen > 0
      ? { frozen: Math.trunc(spec.frozen) }
      : {}),
    // 右边那 n 列（`frozenRight`）：与 `frozen` 同一条收口——0 / 坏值一律落键为「没有」
    ...(typeof spec.frozenRight === 'number' && Number.isFinite(spec.frozenRight) && spec.frozenRight > 0
      ? { frozenRight: Math.trunc(spec.frozenRight) }
      : {}),
    ...(spec.search === true ? { search: true } : {}),
    // 每页条数（2026-09-26 用户：「右侧面板支持设置每页条数」）：与列宽同一条收口——夹在
    // `MIN_PAGE_SIZE..MAX_PAGE_SIZE` 里（式子只有 `pageSizeOf` 一处），面板上任何一次编辑
    // 顺手把越界值（AI 写的、手改 JSON 留下的）修回合法区间。**不像 `frozen: 0` 那样把
    // 「等于缺省」的那个值抹掉**：那是「不冻」这类空操作，而 `pageSize: 50` 是作者真写下的
    // 一个数——抹掉它，将来缺省一改，他原本要的 50 就悄悄变成了别的。
    ...(typeof spec.pageSize === 'number' && Number.isFinite(spec.pageSize)
      ? { pageSize: pageSizeOf(spec) }
      : {}),
    // 透视（A2）：**这一格必须在这里列出来**——`tidyTable` 是白名单，漏一个键的后果是
    // 「面板上选好了、一按别的开关它就没了」，而屏幕上只看得出「列又回去了」。
    ...(typeof spec.pivot === 'string' && spec.pivot ? { pivot: spec.pivot } : {}),
    // 高度（2026-10-17 用户：「固定高度和适应内容」）：`fixed` 是缺省，**不写键**——
    // 老定义逐字节不变；只有作者选了「适应内容」才写 `'content'`。
    ...(spec.height === 'content' ? { height: 'content' as const } : {}),
  }
  return Object.keys(next).length ? next : undefined
}


/** 改一列（列宽或显隐）。**整条落不落由 `tidyTable` 定**：取消隐藏之后这一列若没有列宽，
 *  整条就消失了——那正是「没配过」该有的样子，留一条 `{}` 在定义里下次打开谁都说不清。 */
export function setTableColumn(
  comp: ReportComponent,
  name: string,
  patch: { w?: number; hidden?: boolean },
): Partial<ReportComponent> {
  const cur = comp.table?.columns?.[name] ?? {}
  return { table: tidyTable({ ...comp.table, columns: { ...(comp.table?.columns ?? {}), [name]: { ...cur, ...patch } } }) }
}

/** 换表格形态时**按列过滤** `table.columns`（其余两格与列名无关，照旧留着）。
 *
 *  与 `query.sort` 同一条理由：明细态的输出列换成了 `dimensions` 那一批，按指标排的那几条必须走，
 *  留着的话 sidecar 报 `UNKNOWN_COLUMN`（保存按钮一直红着），而屏幕上什么都看不出来——
 *  那一格挂在没人读的列名下面。不过滤的话这还会是**面板上删不掉的一格**：列显隐那排开关只列
 *  当前输出列，看不见的列名也就没有开关可关。 */
function pruneTableColumns(spec: ReportTableSpec | undefined, keep: readonly string[]): ReportTableSpec | undefined {
  if (!spec?.columns) return spec
  const columns = Object.fromEntries(Object.entries(spec.columns).filter(([name]) => keep.includes(name)))
  return tidyTable({ ...spec, columns })
}

/** 空的条件格式规则（`+ 添加规则` 的初值）：色阶是最常用的一种，且不需要先知道列 */
export function newFormatRule(kind: ReportFormatRule['kind'] = 'scale', col?: string): ReportFormatRule {
  // **没给列就干脆不写这个键**（不是写 `undefined`——`JSON.stringify` 会把它落成 `null`，
  // 而协议里「没有 `col`」与「`col` 是 null」是两种形状）。KPI 那一路靠的就是「没有 col」：
  // `report_schema` 明文要求「kpi 只有一个度量，规则不写 col」，写了一个当场拒存。
  if (kind === 'threshold') return { ...(col ? { col } : {}), kind, steps: [{ gte: 0, tone: 'good' }] }
  // 图标集同理：**一条台阶都没有的图标集是一个图标都不画的**，面板上「选了图标集却什么都没变」
  // 就是这么来的。种子取「0 以上是上箭头」——错得显眼，用户下一步必然去改那个阈值。
  // 数据条不需要种子：它的规则除了 `col` 什么都不带，种上反而是多一个没人读的键。
  if (kind === 'icon') return { ...(col ? { col } : {}), kind, iconSteps: [{ at: 0, icon: 'up' }] }
  return { ...(col ? { col } : {}), kind }
}

/** 右栏**同一组**里每行那颗下拉的候选值：把别的行已经选走的去掉。
 *  （属性面板的六个组与「全局筛选」面板都用它——按列取值的那几处，规则只写这一份。）
 *
 *  「组内不重复」不是上限（上限是另一回事，见 sidecar 那几个 `MAX_*`），是这份列表本来就要表达
 *  的意义：两行取同一个值，轻的是两个一样的下拉（排序、筛选），重的是**存不进去**——维度、
 *  度量引用、数字格式都是按输出列名去重的，sidecar 会报「输出列名重复」/「写了两条」。
 *
 *  `own`（本行当前的值）**一定**留在结果里，哪怕它根本不在 `all` 里：存量文档绑着已删掉的列、
 *  或 AI 写进来的物理列名时，那一行会显示成空白，用户一动它就丢了——这就是各处分头写的
 *  「孤儿」，收在这一处。放最后，不打乱清单本身的顺序。 */
export function unusedValues(all: readonly string[], taken: readonly (string | undefined)[], own?: string): string[] {
  const used = new Set(taken.filter((v): v is string => !!v))
  if (own) used.delete(own)
  const rest = [...new Set(all)].filter((v) => !used.has(v))
  return own && !rest.includes(own) ? [...rest, own] : rest
}

/** `+` 加一行时的初值：**第一个还没被选走的**。仍取第一个的话，那颗 `+` 一点就加出一条重复的，
 *  正好是上面拦掉的那种。全都用过了才回落到空串——那一行是半成品，调用方那边只把它留在本地。 */
export function firstFree(all: readonly string[], taken: readonly (string | undefined)[]): string {
  return unusedValues(all, taken)[0] ?? ''
}

/** 自定义聚合那一档：**别的行在同一列上用过的聚合**（给 `unusedValues` 当 `taken` 用）。
 *
 *  「同列同聚合」等于把同一样东西要两遍——它的输出列名会撞（引擎按 `_default_alias` =
 *  `agg(column)` 去重，报「输出列名重复」）。
 *
 *  **本行有别名时一个都不挡**：那时输出列名由别名定，同列同聚合是合法的
 *  （`sum(金额)` 与 `avg(金额)` 本就并存，`{agg:'sum',column:'金额',alias:'销售总额'}` 也一样）。
 *  别行有别名时同理**不算占位**——它占的是那个名字，不是这一列。
 *
 *  本行当前选着的那个由 `unusedValues` 的 `own` 兜住（存量文档里已经撞上的两行不会因此被改值），
 *  这里只回答「哪些不能选」。 */
export function takenAggsOnSameColumn(
  own: { agg: string; column?: string; alias?: string },
  others: readonly { mode: string; agg: string; column?: string; alias?: string }[],
): string[] {
  if (own.alias) return []
  return others.filter((o) => o.mode === 'agg' && !o.alias && o.column === own.column).map((o) => o.agg)
}

// ---------------------------------------------------------------------------
// 度量行：面板态 ⇄ 协议里的 `MeasureItem`
// ---------------------------------------------------------------------------

/** 算式节点。`ratio` = 左 ÷ 右（除零得空）、`sub` = 左 − 右（缺一边得空）、
 *  `add` = 左 + 右、`mul` = 左 × 右（缺一边同样得空，**不兜 0**）、
 *  `pct` = **一元**：左占总计的比例（0..1 的小数，配 `numberFormats[].percent` 显示成百分数）。
 *
 *  **四则就是四个二元键**（A4 加的 `add` / `mul`）：`ratio` 是「除」的历史名字，不改——
 *  合并会让存量定义里的 `ratio` 需要迁移，而「老定义逐字节不变」比少一个名字值钱。
 *  顺序（`rowsOfMeasure` 的轮询、`_expand` 的 `if` 链、`_decompose` 的 `if` 链）三处必须一致：
 *  `ratio` → `sub` → `add` → `mul` → `pct`。同一个对象上写了两个节点键时，先命中的那个算数。 */
export type BinOp = 'ratio' | 'sub' | 'add' | 'mul' | 'pct'

/** 一个度量行的**面板态**。**操作数也是它**——同一套形态，只是操作数位置上不写 `alias`
 *  （别名只属于「输出列」，而操作数不产出列名）。四档写法：
 *
 *  - `ref`  语义层引用（顶层写成裸名字；**操作数位置上写成 `{ref: 名字}`**，两种都认）
 *  - `agg`  内联聚合（写成 `{agg, column}`）
 *  - `calc` 算式（写成 `{ratio:[左,右]}` / `{sub:[左,右]}` / `{add:[左,右]}` / `{mul:[左,右]}`，
 *           左右各是一个操作数；`pct` 是一元，只有 `left` 那一半有意义）
 *  - `raw`  **看不懂的表达式**：面板不解释它，只原样展示、原样存回
 *
 *  `raw` 这一档是**修缺陷修出来的**。从前 `rowsOfMeasure` 把「没有 `agg` 的对象」一律读成
 *  `{mode:'agg', agg: undefined}`，于是作者只要动一下这一栏，`setRows` 就把**每一行**重新
 *  序列化，那个对象变成 `{agg: undefined}`——保存时 sidecar 报 `BAD_OPERATOR`。
 *  **一份手写的 ratio 报表，在面板上碰一下就存不回去了。**
 *  今天认得出的（`ratio`/`sub`/`add`/`mul`/`pct`，加上 `{ref}`）走 `calc`/`ref`，认不出的落到
 *  这里。规矩是一条：**面板呈现不出来的东西，它就不许动**。
 *
 *  这套形态与它的四个转换函数放在 `lib/` 而不是组件里：它们是纯函数，而本仓没有 jsdom
 *  ——组件测不了、纯函数测得了（见文件头）。缺陷就出在这四个函数上，所以它们必须测得到。 */
export interface MeasureRow {
  mode: 'ref' | 'agg' | 'calc' | 'raw'
  name?: string
  agg: string
  column?: string
  alias?: string
  /** `calc`：节点 + 操作数（`pct` 只看 `left`）*/
  op?: BinOp
  left?: MeasureRow
  right?: MeasureRow
  /** `raw`：那份**原样**的表达式对象（连它自己带的 alias 一起） */
  expr?: Record<string, unknown>
}

/** 协议里的一个条目（面板那一行的来处）→ 面板态。 */
export function rowsOfMeasure(m: unknown): MeasureRow {
  if (typeof m === 'string') return { mode: 'ref', name: m, agg: 'sum' }
  if (m && typeof m === 'object') {
    const o = m as Record<string, unknown>
    for (const op of ['ratio', 'sub', 'add', 'mul'] as BinOp[]) {
      const parts = o[op]
      if (Array.isArray(parts) && parts.length === 2) {
        return {
          mode: 'calc', op, agg: 'sum',
          left: rowsOfMeasure(parts[0]), right: rowsOfMeasure(parts[1]),
          ...(typeof o.alias === 'string' ? { alias: o.alias } : {}),
        }
      }
    }
    // `pct` 在四个二元键之后判：一个对象上同时写了两个节点键时，`_expand` 那边是
    // ratio > sub > add > mul > pct 的先后（`if` 的顺序），面板必须认同一份，否则同一份
    // 表达式在两边变成两种意思。
    const pct = o.pct
    if (pct && typeof pct === 'object' && !Array.isArray(pct)) {
      return {
        mode: 'calc', op: 'pct', agg: 'sum',
        left: rowsOfMeasure(pct),
        ...(typeof o.alias === 'string' ? { alias: o.alias } : {}),
      }
    }
    // `ref` 在 `agg` 之前判，与 `_expand` 同一份先后（那边也是 `if "ref" in expr` 先于取 `agg`）。
    //
    // **这一支是 2026-09-25 真机验收 A4 时补的**：`operandOf` 把操作数写成 `{ref: 指标名}`
    // 而不是裸名字（协议要求，见那个函数的注释），可读回来时这里没有认出它——一个算式的两个
    // 操作数于是**当场落进 `raw`**，面板上显示成一段只读的 `{"ref":"…"}`、连选都没得选。
    // 症状：把一条指标切成「比值 ÷ / 差值 − / 求和 + / 乘积 ×」之后，右栏里那两个操作数
    // 立刻变成改不动的 JSON（`switchMode` 明明刚给它们各落了一个引用）。
    // **顶层条目**写 `{ref:X}` 是合法的（`_expand` 认），读回来会归一成裸名字 `X`
    // ——意思一样，也是面板这一档本来就产出的形状。
    if (typeof o.ref === 'string') return { mode: 'ref', name: o.ref, agg: 'sum' }
    if (typeof o.agg === 'string') {
      return {
        mode: 'agg', agg: o.agg,
        column: typeof o.column === 'string' ? o.column : undefined,
        alias: typeof o.alias === 'string' ? o.alias : undefined,
      }
    }
  }
  // 认不出来的一律原样留着（见上面 `raw` 那段）。`null`/数字这种彻底不成形的也给一个空对象，
  // 不能让它在面板里变成一个可编辑的行——编辑就是编造。
  return { mode: 'raw', agg: 'sum', expr: (m && typeof m === 'object' ? m : {}) as Record<string, unknown> }
}

/** 内联聚合那一档 → 协议节点。`agg` 是从面板那份字面量清单（`AGGS`）里选出来的，**运行时才知道
 *  是哪一个**，所以这一处必须有一次断言：协议类型把「哪些聚合可以不带列」写细了（`count` 可以，
 *  其余必须带），而字符串上的收窄 TS 做不了。
 *
 *  列没填时**不写这个键**（而不是写空串）：sidecar 那边报「聚合 X 必须指定 column」，
 *  比报「没有列『』」清楚得多。 */
export function aggNode(agg: string, column?: string): MeasureExpression {
  return { agg, ...(column ? { column } : {}) } as MeasureExpression
}

/** 面板态 → 协议里的**一个操作数**。
 *
 *  与 `measureOfRow` 有一处**必须不同**：引用这一档写成 `{ref: 指标名}` 而**不是裸名字**。
 *  `query_dsl._expand` 对操作数的第一条判断就是「非对象即报错」，裸名字只认在
 *  `query.measures` 的**条目位置**上（那里 `plan` 先按字符串查语义层再落 `_expand`）。
 *  写成裸串的话 `{ratio:["毛利","收入"]}` 会当场 `BAD_FIELD_SHAPE`——而且是在**取数时**才炸，
 *  面板上一点看不出来。
 *
 *  别名不写在这一层（操作数不产出输出列名）。`raw` 原样返回——它进得来就出得去。 */
export function operandOf(r?: MeasureRow): MeasureExpression {
  if (!r) return { ref: '' }
  if (r.mode === 'ref') return { ref: r.name ?? '' }
  if (r.mode === 'raw') return (r.expr ?? {}) as MeasureExpression
  if (r.mode === 'calc') {
    const left = operandOf(r.left)
    // 一元节点写成 `{pct: 子树}`（不是数组）——与协议一致；归并树那边的单元素数组是内部形状
    if (r.op === 'pct') return { pct: left } as MeasureExpression
    return { [r.op ?? 'ratio']: [left, operandOf(r.right)] } as MeasureExpression
  }
  return aggNode(r.agg, r.column)
}

/** 面板态 → 协议里的**一个条目**（可以带 `alias`）。 */
export function measureOfRow(r: MeasureRow): MeasureItem {
  if (r.mode === 'ref') return r.name ?? ''
  if (r.mode === 'raw') return (r.expr ?? {}) as MeasureItem
  if (r.mode === 'calc') {
    const left = operandOf(r.left)
    const node = r.op === 'pct' ? { pct: left } : { [r.op ?? 'ratio']: [left, operandOf(r.right)] }
    return (r.alias ? { ...node, alias: r.alias } : node) as MeasureItem
  }
  return { ...aggNode(r.agg, r.column), ...(r.alias ? { alias: r.alias } : {}) } as MeasureItem
}

/** 一行（或一个操作数）**能念出来的名字**：引用念指标名、内联聚合念 `agg(列)`、算式念
 *  「左 ÷/−/+/× 右」或「左占比」。它**只是种子与兜底**——算式行的真名是它自己的 `alias`（作者可改）；
 *  这条用来新建时给一个好名字，并在作者没改过时跟着操作数走（见 `setOperand`）。 */
export function exprLabel(r?: MeasureRow): string {
  if (!r) return ''
  if (r.mode === 'ref') return r.name ?? ''
  if (r.mode === 'agg') return r.alias || `${r.agg}(${r.column || '*'})`
  if (r.mode === 'calc') {
    if (r.op === 'pct') {
      const l = exprLabel(r.left)
      return l ? `${l}占比` : '占比'
    }
    return `${exprLabel(r.left)}${OP_GLYPH[r.op ?? 'ratio']}${exprLabel(r.right)}`
  }
  return typeof r.expr?.alias === 'string' ? r.expr.alias : ''
}

/** 算子画在名字里的那个符号（也是下拉里的那一枚）。**与 `BinOp` 一一对应**——
 *  `Record<BinOp, string>` 而不是 `Partial`：多一个算子却忘了给它配符号时，这一行编译不过。 */
const OP_GLYPH: Record<BinOp, string> = { ratio: '÷', sub: '−', add: '+', mul: '×', pct: '占比' }

/** 面板开得出几层算式。**两层**：毛利率（利润 ÷ 收入，而利润自己是 收入 − 成本）这类最常见的
 *  形态正好两层。「占总计多少」不算在这一层数里——它是 `pct` 那个一元节点，不套除法。
 *  更深的树交给 AI 写——协议支持任意深度（`_decompose` 的上限是 8），
 *  面板里不再往下递归，是因为 220px 那一栏容不下一棵看不清的树。
 *
 *  **只限制「开得出」，不限制「画得出」**：手写或 AI 写的三层算式照样原样画出来、原样存回去
 *  （不然打开一次属性面板就把它打坏了，正是这个文件顶上那条缺陷）。 */
export const MAX_CALC_LEVELS = 2

/** 换一档写法。**`raw` 不给换**——它的内容面板解释不了，换掉就是丢掉。
 *
 *  **不看原来那一行是什么**：四档各自从头造（引用那一档的指标名除外，它取第一个空着的）。
 *  这是从前那颗两档按钮就有的脾气——`ref` 与 `agg` 本来就不能互推（一个是语义层的名字、
 *  一个是物理列上的聚合），到了算式档更没有可继承的东西。
 *
 *  算式那一档的操作数各落一个**还没被用掉的**语义指标（与「+ 加度量」同一条口径：
 *  全用光了就空着让作者自己选），名字先按「左 算子 右」拼一个。`pct` 是一元，只落左边那一个。 */
export function switchMode(key: 'ref' | 'agg' | BinOp, names: string[], taken: string[]): MeasureRow {
  if (key === 'agg') return { mode: 'agg', agg: 'sum' }
  if (key === 'ref') return { mode: 'ref', name: firstFree(names, taken), agg: 'sum' }
  const a = firstFree(names, taken)
  const left: MeasureRow = { mode: 'ref', name: a, agg: 'sum' }
  if (key === 'pct') {
    const only: MeasureRow = { mode: 'calc', op: 'pct', agg: 'sum', left }
    return { ...only, alias: exprLabel(only) }
  }
  const b = firstFree(names, [...taken, a])
  const right: MeasureRow = { mode: 'ref', name: b, agg: 'sum' }
  return { mode: 'calc', op: key, agg: 'sum', left, right, alias: exprLabel({ mode: 'calc', op: key, agg: 'sum', left, right }) }
}

/** 改算式的一个操作数。**别名跟着走，但只在这条别名没被作者改过的时候**（它仍等于上一版推导出
 *  来的那个名字）——作者自己打的名字是他的，不跟着动。 */
export function setOperand(row: MeasureRow, side: 'left' | 'right', next: MeasureRow): MeasureRow {
  const before = exprLabel(row)
  const out: MeasureRow = { ...row, [side]: next }
  if ((row.alias ?? '') === before) out.alias = exprLabel(out)
  return out
}

// ---------------------------------------------------------------------------
// 分桶（A4）：维度行上那一个 `bin`
// ---------------------------------------------------------------------------

/** 把一个**数值列**切成几档，档名进维度轴。`edges` 升序且严格递增，n 个分界点 → n+1 个桶，
 *  所以 `labels.length` 必须等于 `edges.length + 1`（sidecar 那边 `BAD_BIN` 判的就是这两条）。
 *
 *  **它是维度而不是指标**：切分发生在 SQL 里（`CASE WHEN col < e …`），cube 的行轴上存的就是
 *  桶名。所以归并层一个字节都不用改——这是 A4 里最省的一条，写在这儿是为了让人别去动归并层。 */
export interface BinSpec {
  edges: number[]
  labels: string[]
}

/** 桶名的缺省拼法：`<200` / `200–500` / `≥500`。
 *
 *  **不带词**（不写「200 以下」「500 以上」）：它是客户端现拼的，带词就得知道语言，而桶名会**原样
 *  印在图上**——一份中英混排的图比一个纯数字区间难看得多。纯数字区间两种语言读起来一样，
 *  所以这条路上不必再添一组 i18n 模板（计划稿的 `{e0} 以下` 那一版落地时改成了这一版）。
 *
 *  末档写 `≥` 而不是 `>`：`CASE WHEN col < e` 的口径下，**值正好等于最后一个分界点的落在末档**
 *  （`500` 不在 `200–500` 里，它在末档），写成 `>500` 就是一句印在轴上的假话。
 *  中间那几档照惯例写成 `a–b`（半开区间 `[a, b)`），末档这一处是**唯一**会读错的地方，所以只
 *  在它身上较真。 */
export function defaultBinLabels(edges: number[]): string[] {
  // 空分界点在协议上不合法（`BAD_BIN`：至少要一个）。给一个「整个列一档」的名字兜住，
  // 面板那边加档时落的就是这一档，作者第一眼看到的是它而不是一个空白。
  if (!edges.length) return ['全部']
  return [...edges.map((e, i) => (i === 0 ? `<${e}` : `${edges[i - 1]}–${e}`)), `≥${edges[edges.length - 1]}`]
}

/** 分界点动过之后把桶名对齐到 `edges.length + 1` 个：**能留的按位置留下**（作者打的名字是他的），
 *  只在缺的位置补缺省。
 *
 *  不做「按新分界点整片重生成」——那会把作者改过的桶名全抹掉，而「加一个分界点」是最顺手的一件事。
 *  代价是**往中间插一个分界点时，右边那些名字会整体后移一格**（按位置对齐的必然结果）；
 *  界面上那一排桶名就在分界点旁边，改完一眼看得见。 */
export function padBinLabels(edges: number[], prev: readonly string[] | undefined): string[] {
  const base = defaultBinLabels(edges)
  return base.map((d, i) => prev?.[i] || d)
}

/** 这一行的分档写不写得下去：至少一个分界点，且桶名个数正好比分界点多一个。 */
export const binComplete = (bin?: BinSpec): boolean =>
  !!bin && bin.edges.length >= 1 && bin.labels.length === bin.edges.length + 1


/** **筛选器清单变了之后，把窗口里指向「已经不在了的筛选器」的那些 id 清掉**（2026-09-25，
 *  `panel.filters` 那一轮）。
 *
 *  先例是 `removePage` → `clearViewRefs` 清 `steps[].view`：**引用一断，写侧顺手收拾干净**，
 *  不留悬空引用（留下来的症状是「标题栏那一格画了个不存在的东西」或者「拨它什么都不发生」）。
 *
 *  **判据按「这份文档里现在有哪些筛选器」现算**，不按「作者删了哪一个」：面板两条写回路径
 *  （删一条 / 清空）都走到这儿，将来多第三条也不会漏。
 *
 *  没有任何窗口列着筛选器时**原样返回同一个引用**（`update` 那边按引用比，白造一份新对象
 *  会让一次「什么都没改」也标成有改动）。 */
export function clearPanelFilterRefs(doc: ReportDoc): ReportDoc {
  const live = new Set((doc.filters ?? []).map((f) => f.id))
  const stale = (raw: unknown): string[] => {
    const ids = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
    return ids.filter((id) => !live.has(id))
  }
  let touched = false
  const pages = (doc.pages ?? []).map((p) => {
    let pageTouched = false
    const components = (p.components ?? []).map((c) => {
      const drop = stale(c.panel?.filters)
      if (!drop.length) return c
      pageTouched = true
      const kept = (c.panel?.filters ?? []).filter((id) => !drop.includes(id))
      const panel: ReportPanel = { ...c.panel }
      if (kept.length) panel.filters = kept
      else delete panel.filters
      return { ...c, panel }
    })
    if (!pageTouched) return p
    touched = true
    return { ...p, components }
  })
  return touched ? { ...doc, pages } : doc
}

// ---- 报表级筛选器的**落脚点**（2026-09-27）----
//
// 一条报表级筛选器（`doc.filters[]`）是**文档级**的配置：值是文档里一份（按 id 一份选择），
// 而它得有个地方把控件画出来。宿主只有两种：**页面上的筛选器格子**（`type:'filter'`，
// **一页可以摆好几个**、摆哪儿由作者定），或**某个窗口的标题栏**（`panel.filters`）。
//
// **「一页最多一个」这条上限 2026-09-27 撤掉**（用户：「筛选器不要限制个数，一页中可以多个，
// 这样可以满足在不同地方放置方便使用」）。它当初的理由是「同页两个格子画的是同一排控件，
// 对用户是纯粹的重影」——**那个理由在主表里不成立**：一页很长时，读者在页尾拨条件得先滚回页首，
// 同一排控件在几个位置各放一份、且**取值只有一份**（运行时按 `[data-filter]` 的宿主逐个回写，
// 见 `report-export.syncBar`），是「就近可拨」而不是重影。撤掉之后：
//
//   - 加卡片时**不再看这一页有没有格子**（`insertFilterCell` 落到页顶的那条规矩不变）；
//   - 删掉其中一格时，`hostlessFilterIds` 是**现算**的：这一页还剩别的格子，那几条就还有家，
//     一条都不删（从前「一页一个」时这一条自然也是对的，只是没有第二格可删）；
//   - sidecar 那条 `DUPLICATE_FILTER` 一并撤掉（它拦的正是这条上限）。
//
// 从前还有第三种：产物正文上方那条**回落栏**（整份文档没有一个筛选器格子时就自动出现）。
// 它 2026-09-27 整条退役——用户的口径：「筛选器应当是**舞台内部**的、是**可编辑**的」，而那条栏
// 既不在栅格里（挪不动、选不中、删不掉），也不在设计器的舞台上。**它一走，「有筛选器却没有宿主」
// 就成了一个静默的坏状态**（读者看不见、作者也编辑不到），所以这一节把「必须有宿主」变成一条
// 写侧与读侧都守的不变量：
//
//   - **读入时补**（`report-migrate`）：存量报表（有 `filters`、没有格子）打开时补一格，
//     否则它们的筛选器会凭空消失；
//   - **加卡片时落顶**（设计器左栏那颗「筛选器」）：走 `insertFilterCell`，与补的那一格同一条路；
//   - **删格子时收尾**（`removeFilterCell`）：这一格一删，**从此没有宿主的筛选器一并删掉**——
//     不这么做的话它下次打开又会被补回来（「删了又回来」），或者就一直筛着而读者看不见。

/** 被**任一窗口的标题栏**列上的筛选器 id（`panel.filters`，2026-09-25）。挪来 `report-design`
 *  是从前它在 `report-export`：那是**文档**上的关系（谁被谁的标题栏列上了），只是渲染面要读它，
 *  而写侧这一节同样要读——留在渲染面就得反过来 import。
 *
 *  **这一把只回答「有没有家」**：被某个窗口列上 = 它有地方画、作者也编辑得到。
 *
 *  ⚠️ 它从前还回答「页面级那一格画不画」（方案 §3.2 判据 3：被窗口列上的就从格子里撤下来）。
 *  **2026-09-27 用户拍板撤掉那一刀**——「可以放多个全局筛选器…**一律都画**，仍然要分窗口级」：
 *  同一条筛选器**同时**住在页面级格子里和窗口标题栏上是合法的，两处**取值只有一份**（运行时按
 *  `[data-filter]` 的宿主逐个回写，见 `report-export` 的 `syncBar`），所以两处永远同步。
 *  作用域那一半**没动**（`report-export.panelScopesOf`）：被窗口列上的仍只收窄那个窗口的子树。 */
export function panelClaimedFilterIds(report: ReportDoc): Set<string> {
  const out = new Set<string>()
  for (const page of report?.pages ?? []) for (const id of pageClaimedFilterIds(page)) out.add(id)
  return out
}

/** 被**这一页上**的窗口标题栏列上的筛选器 id。**与 `panelClaimedFilterIds` 差一个作用域**，
 *  两把都要，别拿一把当两把用：
 *
 *  - **「有没有家」是文档级的**（`panelClaimedFilterIds`）：一条筛选器只要被**某个**窗口列上，
 *    它就有地方画、作者也就编辑得到。`hostlessFilterIds` / `unclaimedFilterIds` 与侧车那条
 *    `FILTER_NO_CELL` 判的都是这件事——跨页数才对（窗口在第 3 页也算它有个家）；
 *  - **「谁的作用域被收窄」是按页的**（这一把）：`report-export.panelScopesOf` 拿它在**这一页**
 *    烘排除表。收窄是**逐页**的——被第 1 页那个窗口列上的 f_1 只在第 1 页收窄成那个窗口的子树，
 *    在第 2 页它没被任何窗口列上 ⇒ 对第 2 页的卡就是**全局**的（第 2 页格子里那颗控件拨得动）。
 *
 *  **2026-09-27 起它不再管「格子画不画」**（那件事已经整条取消，格子一律画全部）：留下的唯一
 *  用途就是上面第二条。同一天真机报障「全局筛选器配置了不显示，只占了一个位置」修的就是
 *  **按页**这件事本身——从前提的是文档级那一把，`p_1` 上窗口列着 f_1 就把它从 `p_2` 的格子里
 *  也撤了，而 `p_2` 上根本没有那个窗口。 */
export function pageClaimedFilterIds(page?: ReportPage): Set<string> {
  const out = new Set<string>()
  for (const comp of page?.components ?? []) {
    for (const id of comp.panel?.filters ?? []) if (typeof id === 'string' && id) out.add(id)
  }
  return out
}

/** 这一页上的**第一个**筛选器格子。一页可以有多个（2026-09-27 撤掉上限），所以这把只当
 *  「从这一页随便挑一格」用（判据里都这么使），**别拿它回答「这一页有几格」或「某格在不在」**
 *  ——后者直接按 `id` 找。 */
export function filterCellOf(page?: ReportPage): ReportComponent | undefined {
  return (page?.components ?? []).find((c) => c.type === 'filter')
}

/** 整份文档里有没有筛选器格子。**任何一页有就算有**：那一格摆的是文档级那份清单的**全部**
 *  （2026-09-27 起不再减去被窗口列上的，见 `panelClaimedFilterIds`），所以「有一格」=
 *  那几条筛选器有地方显示。**一页几格与这条无关**（多一格不多一条命，少一格也不丢）。 */
export function hasFilterCell(doc: ReportDoc): boolean {
  return (doc.pages ?? []).some((p) => filterCellOf(p) !== undefined)
}

/** 文档级 `filters` 里**没被任何窗口列上**的那几条——它们**只能**靠筛选器格子显示（被列上的
 *  那几条至少有个标题栏）。用途是「这一格一删，谁就没家了」（`hostlessFilterIds`），
 *  **不是**「格子里画哪几条」：格子里画的是全部（2026-09-27，见 `panelClaimedFilterIds`）。 */
export function unclaimedFilterIds(doc: ReportDoc): string[] {
  const claimed = panelClaimedFilterIds(doc)
  return (doc.filters ?? []).map((f) => f.id).filter((id) => !claimed.has(id))
}

/** **眼下没有落脚点**的筛选器：整份文档一个筛选器格子都没有时，那些没被任何窗口列上的
 *  就哪儿都显示不出来（也没有任何界面能编辑它们——管理面板是选中那一格才出的）。
 *  空数组 = 这份文档的筛选器都有家。 */
export function hostlessFilterIds(doc: ReportDoc): string[] {
  return hasFilterCell(doc) ? [] : unclaimedFilterIds(doc)
}

/** 把筛选器格子插到这一页**顶部**（整行 × 默认高 2 行），其余组件整体往下让出这几行。
 *
 *  **为什么是「插到顶上 + 整体下移」而不是 `freeSlot` 找空位**：筛选栏是读者打开这份报表**从上往下
 *  读到的第一件东西**（先拨条件、再看数），落到页面中段去就与那个阅读顺序对不上了。整体下移
 *  **不改变任何两件东西的相对位置**，所以这一页上原有的几何关系（窗口罩着哪些卡、卡片互相不叠）
 *  原样成立。
 *
 *  **窗口的子卡不跟着移**（`page.components` 是一张**平表**，子卡也在里面，但它们的 `layout`
 *  是**相对父的内容区**的，D3.8 起如此，见 `report_schema._validate_page_panels` 那条
 *  `PANEL_CHILD_OUTSIDE`）：父往下走，子卡**自动**跟着走，一个字节都不用改。反过来「父子
 *  一起 +2」是把子卡在**窗口内部**又往下推了两行——窗口内容区被填满时（子卡顶到最底那一行，
 *  很常见）当场越界，存盘被判 `PANEL_CHILD_OUTSIDE`，而屏幕上什么都不报，症状就是
 *  **「无法保存」**。窗口自己（以及页级那些卡）照常移。
 *
 *  **一页可以有好几格**（2026-09-27 撤掉「一页一个」的上限，理由见文件那一节的说明）。第二格
 *  走**同一条规矩**：落页顶、其余（含已经在那儿的那几格）整体下移——不按「第一格下面」另开一条
 *  式子，因为作者要的是「随便放」，而落点由他随后拖。两条规矩会分叉的地方只有「新格落哪儿」，
 *  而那个位置本来就是临时的。
 *
 *  **返回 `null` 只有一种情形：这一页不在这份文档里**（`ensureFilterHosts` 逐页调它）。 */
export function insertFilterCell(doc: ReportDoc, pageId: string): { doc: ReportDoc; componentId: string } | null {
  const page = (doc.pages ?? []).find((p) => p.id === pageId)
  if (!page) return null
  const size = defaultComponentSize('filter')
  const id = nextId('c_', allComponents(doc).map((c) => c.id))
  // 移的是**页级**那些组件（窗口本身也在页上）；子卡按名字豁免——它们的坐标不在页这一层
  const kids = new Set((page.components ?? []).flatMap((c) => childrenOf(c)))
  const components: ReportComponent[] = (page.components ?? []).map((c) =>
    kids.has(c.id) ? c : { ...c, layout: { ...c.layout, y: c.layout.y + size.h } })
  const cell: ReportComponent = { id, type: 'filter', layout: { x: 0, y: 0, w: size.w, h: size.h } }
  return {
    doc: { ...doc, pages: (doc.pages ?? []).map((p) => (p.id === pageId ? { ...p, components: [...components, cell] } : p)) },
    componentId: id,
  }
}

/** 删掉这一页的筛选器格子，并把**从此没有落脚点**的筛选器一并删掉（顺带清掉窗口里指向它们的
 *  悬空引用）。**调用方必须先弹确认并把这件事说出来**（丢的是配置，不能静默）——张数由调用方
 *  拿 `hostlessFilterIds(删掉之后的那份)` 现算，或者直接从 `removeFilterCell` 的返回值里数。
 *
 *  **只删那几条「唯一宿主就是这一格」的**：**这一页还有另一格**、别的页还有格子、或者某个窗口的
 *  标题栏列着它，它就还有家，原样留着（作者把这一格从第 1 页挪去第 2 页是「先加后删」，中间
 *  那一步不该把筛选器一起带走；同页摆了两格、想撤掉其中一格时更是如此——撤一格不该连筛选器
 *  一起没）。删空之后 `filters` 这个键**整个去掉**（与 `setFilters` 同一条规矩：
 *  空数组会以 `[]` 落进 JSON，那是另一个形状）。 */
export function removeFilterCell(doc: ReportDoc, pageId: string, compId: string): ReportDoc {
  const page = (doc.pages ?? []).find((p) => p.id === pageId)
  const comp = (page?.components ?? []).find((c) => c.id === compId)
  if (comp?.type !== 'filter') return doc
  const removed = removeComponent(doc, pageId, compId)
  // 没删成（一页只剩这一格时 `removeComponent` 原样返回）：宿主还在，什么都不用收
  if (removed === doc) return doc
  const gone = hostlessFilterIds(removed)
  if (!gone.length) return removed
  const kept = (removed.filters ?? []).filter((f) => !gone.includes(f.id))
  const next: ReportDoc = { ...removed }
  if (kept.length) next.filters = kept
  else delete next.filters
  return clearPanelFilterRefs(next)
}

/** 删这一格会丢掉几条筛选器（确认框里要报的那个数）。**在删之前问**，所以按「删掉之后」的样子算。
 *
 *  **判的是「删掉之后还有没有家」，不是「删的是不是那一格」**——一页可以摆好几格之后（2026-09-27）
 *  这条是非有不可的：同页还剩一格、或别处还有宿主，答案就是 0，那一格删得干干净净、什么都别报。
 *  从前那句 `filterCellOf(page)?.id !== compId` 是「一页一格」时代的短路（只认第一格，其余一律
 *  报 0）。**两格并存时它给出的答案其实一样**（真会丢的那一格必然是数组里第一格），换掉它是为了
 *  把「判的是删掉之后的样子」写在明面上——不然读的人得先自己证一遍两者等价。 */
export function filterCellLossOf(doc: ReportDoc, pageId: string, compId: string): number {
  const page = (doc.pages ?? []).find((p) => p.id === pageId)
  const comp = (page?.components ?? []).find((c) => c.id === compId)
  // 不是筛选器格子（确认框那一支根本不会问它）：恒为 0——别去算那一趟 `hostlessFilterIds`，
  // 一份本来就没有格子的文档会因为「删了一张表」而报出「丢 2 条筛选器」
  if (comp?.type !== 'filter') return 0
  const rest: ReportDoc = { ...doc, pages: (doc.pages ?? []).map((p) => (p.id === pageId ? { ...p, components: (p.components ?? []).filter((c) => c.id !== compId) } : p)) }
  return hostlessFilterIds(rest).length
}

/** 一页里**某一层**跑一趟 `flowPack`：页那一层＝顶层件（**含窗口**），每个窗口那一层＝它的
 *  子卡；嵌套按 `declaredOwnerOf` 的链**自然分层**（子卡又当父的那几个自己组一层）。
 *  返回**被排过的那几层**合起来的位移表（没挪的不写）。
 *
 *  🔴 2026-10-15 第一百六十五轮（用户：「窗口改成一样的」三层全一样）之前，这里只排**页这一层
 *  的非窗口件**：窗口里的子卡从不收流（拖完留个空档）、窗口自己也不参与（被压住不动）。
 *  `flowPreview` **只调这一支**，所以「拖动预览＝松手那一份」那条诚实性按层一起成立。
 *
 *  🔴 **`layer` 是「只排这一层」**（2026-10-16）：拖动只该动**搬运工自己那一层**，别层一格都不许动。
 *  `''` = 页那一层（顶层件，含窗口），窗口 id = 它那一层。
 *  **为什么要它**（真机读数）：拖窗口里的一张子卡，这里把**整页每一层**都收了一遍流
 *  ⇒ 页上 c_49 75→86、c_2 69→80、p_23 69→80（框长高之后那一片重排）——「在窗口里挪一张卡，
 *  页上别的卡跟着跳」与「和主画布一样」直接冲突。 */
function packLayers(page: ReportPage, hidden: ReadonlySet<string> | undefined, layer: string): Record<string, ReportLayout> {
  const layers = new Map<string, PlacedComp[]>()
  for (const c of page.components ?? []) {
    if (hidden?.has(c.id)) continue // 这一件已经不属于这一层了（正被拖进窗口那一档）
    const key = declaredOwnerOf(page, c)?.id ?? ''
    const list = layers.get(key)
    if (list) list.push(c)
    else layers.set(key, [c])
  }
  const list = layers.get(layer)
  return list ? flowPack(list) : {}
}

/** **拖动中的预览**：把被拖的那几件按它当下的落点**插进这一层的流**，再把**搬运工那一层**
 *  排一遍（`flowPack` 的「最小 y 首次适配」）⇒ 每张只挪「刚好够」的那一段；最后按内容把**框**
 *  的高度收一遍（`fitPanelsInPage`，含页上在框下面的跟着让）。
 *
 *  🔴 **预览与落点用同一份算术**：用户 2026-10-15 两句话一起定下来的 ——「不要交换位置，而是要
 *  插入」（要有让位）＋「从上往下拖会把下方的挤下去一大段」（不能让位让得太狠）。让位狠的根子是
 *  「各挪到被拖那件的**下面**」：位移随被拖那件的高度放大（h=6 的图卡就是 6 行），而往下拖时指针
 *  依次压过每一张 ⇒ 每张都跳这么一大段。整页排完之后，下面那几张只让开「插进去需要的那几行」。
 *
 *  ⚠️ **按层**（第一百六十五轮）：窗口里的子卡坐标是相对父的，排的是**同层兄弟**；被拖的那几件
 *  按 `rects` 里的落点参与（它们自己也不特殊）。
 *  🔴 **只排 `layer` 那一层**（2026-10-16，见 `packLayers` 的 `only`）：`layer` 是搬运工所在的那
 *  一层（`null` = 页那一层）。拖动**只动自己这一层** —— 在窗口里挪子卡，页上那些卡一格不动；
 *  在页上挪卡，窗口里的子卡也一格不动。别层唯一会跟着动的是**框高**那一笔（子卡变了 ⇒ 框随
 *  内容长 ⇒ 页上在框下面的跟着让），那是 `fitPanelsInPage`，与松手那一次同一条。 */
export function flowPreview(
  page: ReportPage,
  rects: Readonly<Record<string, ReportLayout>>,
  /** **不参与收流**的那几件（它们已经不属于这一层了）：松手时 `reparent` 会把它们摘走，
   *  页那一层排出来的样子要与「摘走之后」一致。 */
  hidden?: ReadonlySet<string>,
  /** 搬运工所在的那一层（窗口 id；`null` / 不传 = 页那一层）。**只有它会被收流**。 */
  layer: string | null = null,
): Record<string, ReportLayout> {
  // ① 把这一页按 `rects` 摆好（**整页**：搬运工、让位的那几张、以及没碰过的一张不少 ——
  //    读回去的那份表要能直接喂渲染）。
  let here: ReportPage = { ...page, components: (page.components ?? []).map((c) => (rects[c.id] ? { ...c, layout: rects[c.id] } : c)) }
  // ② 再走一遍收流的算术（**逐条相同**：同一支 `packLayers`、同样跑到不动点）——
  //    🔴 这一条是**拖动预览诚实性的根**：槽的绝对行号会被收流改掉（空档收掉），预览不跑同一支
  //    ⇒ 屏幕上停在一处、松手落到另一处（第一百六十二轮之前就是这样：往下拖一格看着整列让开，
  //    松手一收流等于没动）。
  const only = layer ?? ''
  for (let pass = 0; pass < 4; pass += 1) {
    const moved = packLayers(here, hidden, only)
    if (!Object.keys(moved).length) break
    here = { ...here, components: (here.components ?? []).map((c) => (moved[c.id] ? { ...c, layout: moved[c.id] } : c)) }
  }
  // ③ **框随内容长**（与改动漏斗里那一趟同一个函数）：被拖的那几张一进框，框当场撑开、页上在它
  //    下面的跟着让 —— 松手那一次走的也是这一支（`update` 漏斗里的 `fitPanelHeights`），
  //    所以「看到的框高＝落下去的框高」。要离开这一层的那几件同样不算数（见 `fitPanelsInPage`）。
  // ⚠️ **拖动中不跑「框随内容长」**（2026-10-16 第二百一十三轮，用户选了「去掉 Ctrl、指针定归属」）：
  //    改由**松手那一次**长（改动漏斗里的 `fitPanelHeights`）。不撤这一趟的话，往下拖时框一直
  //    追着你长、指针**永远在框里** ⇒ 拖不出去 —— 这正是「按 Ctrl 才换层」那个时代留下的歧义。
  //    改尺寸那一档不走本函数（走 `fitPanelsOver`）⇒ 那一档照旧「看着它长」。
  const out: Record<string, ReportLayout> = {}
  for (const c of here.components ?? []) out[c.id] = c.layout
  return out
}

/** **把每一件的版式夹回模型允许的范围**（2026-10-16 第二百零三轮）。
 *
 *  病根：拖动那几支（让位、往外拖、框随内容长）都能把某一件推到模型边界之外 ——
 *  存盘时报「layout：纵向越界：要求 h 在 1..20 且 y ≥ 0」。
 *  **这里收口**（挂在改动漏斗上，与 `fitPanelHeights` 同一个地方）：
 *  `y ≥ 0`、`h ∈ 1..20`、`1 ≤ w ≤ 12`、`x ≥ 0` 且 `x + w ≤ 12`。
 *  ⚠️ `x` 是作者的（列），夹的是**越界**、不是取整；夹不动就退到 0（`y` 为负时）。
 *  ⚠️ 只碰真的越界那几件（没越界的原样返回，保持「同一个对象」那些判据）。
 *  ⚠️ **窗口不夹 `h`**（2026-10-16）：它的高由内容决定（见 `fitPanelsInPage`），模型那一侧也
 *     一起放行了（`report_schema._validate_layout` 对 `panel` 不封顶）。夹它 = 又把框压回 20 行
 *     ⇒ 子卡露到框外 ⇒ 存盘报 `PANEL_CHILD_OUTSIDE`（与「撑不开」同一个病）。 */
export function clampLayouts(doc: ReportDoc): ReportDoc {
  let touched = false
  const pages = (doc.pages ?? []).map((p) => {
    let changed = false
    const comps = (p.components ?? []).map((c) => {
      const l = c.layout
      if (!l || typeof l !== 'object') return c
      const w = Math.max(1, Math.min(GRID_COLS, l.w))
      const x = Math.max(0, Math.min(l.x, GRID_COLS - w))
      const y = Math.max(0, l.y)
      // **窗口**与**适应内容的表格**不夹 h：前者的高由内容决定；后者的高由数据行数决定
      // （2026-10-17），夹回 `MAX_LAYOUT_H` 等于让「不出现滚动条」重新出现一条。
      const freeH = c.type === 'panel' || c.table?.height === 'content'
      const h = freeH ? Math.max(1, l.h) : Math.max(1, Math.min(MAX_LAYOUT_H, l.h))
      if (x === l.x && y === l.y && w === l.w && h === l.h) return c
      changed = true
      return { ...c, layout: { ...l, x, y, w, h } }
    })
    if (!changed) return p
    touched = true
    return { ...p, components: comps }
  })
  return touched ? { ...doc, pages } : doc
}

/** **同层去重叠**（2026-10-16 第二百零四轮，用户：「窗口内也是流式，为什么撑不开」＋「加」）。
 *
 *  病根：前几轮实验把窗口里的子卡推成**全叠在同一行**（真机读数：p_22 里三张都 `行1 / span 8`）
 *  —— 在一个全叠着的版面上，「让位」无从下手。这一趟把它们**按次序摆开**：
 *  同一只框的子卡按 `(y, x)` 依次过一遍，**压着谁就跳到谁下面**（`y = 别的.y + 别的.h`，必要时反复跳），
 *  `x/w/h` 一个字节不动。**只碰互相压着的那几件** —— 没压着的原样返回。
 *  ⚠️ 只对**窗口里的子卡**做（页那一层本来就允许并排、也不该被这一趟搬动）。 */
export function separatePanels(doc: ReportDoc): ReportDoc {
  let touched = false
  const pages = (doc.pages ?? []).map((p) => {
    const next = separatePanelsInPage(p)
    if (next === p) return p
    touched = true
    return next
  })
  return touched ? { ...doc, pages } : doc
}

/** `separatePanels` 的**一页版**（改尺寸那一档的预览要用它，见 `fitPanelsOver`）。 */
function separatePanelsInPage(p: ReportPage): ReportPage {
  {
    const comps0 = p.components ?? []
    const panels = comps0.filter((c) => c.type === 'panel' && c.layout)
    if (!panels.length) return p
    const moved: Record<string, ReportLayout> = {}
    for (const panel of panels) {
      const kids = comps0
        .filter((c) => c.id !== panel.id && c.layout && panelOwnerOf(p, c)?.id === panel.id)
        .sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x)
      const placed: ReportLayout[] = []
      for (const k of kids) {
        const hit = (y: number) =>
          placed.find((r) => k.layout.x < r.x + r.w && r.x < k.layout.x + k.layout.w && y < r.y + r.h && r.y < y + k.layout.h)
        let y = k.layout.y
        for (let guard = 0; ; guard += 1) {
          if (guard > kids.length + 2) { y = k.layout.y; break }
          const o = hit(y)
          if (!o) break
          y = o.y + o.h
        }
        const at: ReportLayout = { ...k.layout, y }
        placed.push(at)
        if (y !== k.layout.y) moved[k.id] = at
      }
    }
    if (!Object.keys(moved).length) return p
    return { ...p, components: comps0.map((c) => (moved[c.id] ? { ...c, layout: moved[c.id] } : c)) }
  }
}

/** **一页的「框随内容长」那一趟**（`fitPanelHeights` 与拖动预览 `flowPreview` **共用这一支**）。
 *
 *  🔴 **只改窗口自己的 `h`**（下限＝标题栏 + 1 行），子卡一个字节不动；内容多了长、少了收回来。
 *  🔴 **框长高之后，页上在它下面的跟着下移 Δ**（用户：「窗口变化后其它外部元件都要跟随变化」）
 *  —— 不然框就长到人家身上去了。只动**页这一层**、只改 `y`（与让位同一条口径）。
 *
 *  🔴 **框高没有上限**（2026-10-16）：从前这里封顶在 `MAX_LAYOUT_H`（20 行）—— 那不是渲染能力的
 *  边界，是**单张卡**的行数预算（`report_schema` 那段注释：「一块文本一口气铺 60 行长文是排版
 *  事故」），而对一只**容器**来说，它的高本来就该由**内容**决定 —— 与「页有多高由内容决定」是
 *  同一条（页数、画布高度、组件总数三者早已撤掉上限，见 sidecar 那段）。封顶的后果是实打实的：
 *  三张 8 行的卡放进一只框（要 25 行）⇒ 框停在 20 行 ⇒ 第三张**露在框外** ⇒ 存盘报
 *  `PANEL_CHILD_OUTSIDE`；把 20 再夹回拖动里就是用户那句「窗口内也是流式，为什么撑不开」。
 *  所以两处一起放行：这里不封顶，`report_schema._validate_layout` 对 `panel` 也不封顶。
 *
 *  `hidden`＝**正在离开这一层的那几件**（Ctrl 换归属那一趟，见 `flowPreview`）：它们不该再把源
 *  框撑大 —— 不摘的话，把子卡往外拖时那只框会**跟着长**（真机读数：拖一张往外，p_22 从 14 行
 *  一路涨到 22 行），而你说的是「拿出来」。 */
/** **整页收流（每一层各跑一趟）但钉住这几件** —— 落版那一趟用（2026-10-16 第二百一十六轮，
 *  用户：「松手后要自动流动」）。
 *
 *  与从前的 `packFlow` 只差**钉住**：被钉的那几件（＝这次拖动的搬运工）**原地不动**，
 *  其余绕开它们往上码 ⇒ 「插入线在哪里松手可就在哪里」与「自动流动」同时成立
 *  （不钉的话，收流会把刚落在线上的那件提走 —— 那正是第二百零六轮那个「虚框与落点对不上」）。
 *
 *  ⚠️ 只跑**这一页**的每一层（调用方给的是整份文档，但页与页之间不收流）；一个字节没变就原样
 *  返回同一个对象（下游靠对象身份判「这一笔改没改」）。 */
export function packFlowPinned(doc: ReportDoc, pinned: ReadonlySet<string>, skip?: ReadonlySet<string>): ReportDoc {
  let touched = false
  const pages = (doc.pages ?? []).map((p) => {
    let comps = p.components ?? []
    let dirty = false
    for (let pass = 0; pass < 4; pass += 1) {
      const layers = new Map<string, PlacedComp[]>()
      for (const c of comps) {
        if (skip?.has(c.id)) continue
        const key = declaredOwnerOf(p, c)?.id ?? ""
        const list = layers.get(key)
        if (list) list.push(c)
        else layers.set(key, [c])
      }
      const moved: Record<string, ReportLayout> = {}
      for (const list of layers.values()) Object.assign(moved, flowPackPinned(list, pinned))
      if (!Object.keys(moved).length) break
      dirty = true
      comps = comps.map((c) => (moved[c.id] ? { ...c, layout: moved[c.id] } : c))
    }
    if (!dirty) return p
    touched = true
    return { ...p, components: comps }
  })
  return touched ? { ...doc, pages } : doc
}

/** 🔴 **按次序落位**（2026-10-16，用户：「画布中往下拖的卡片松手后原位置空出来了」→ 两条路里选了
 *  「线只认真的跨过邻居」＝ B）。
 *
 *  **病根**：拖动中版面一格不动，插入线给的是**绝对行号**；可松手那一下，搬运工原来占的那一截一
 *  空出来、线上方那些会**往上合**（自动流动）⇒ 「钉在线上」就成了「钉在一个上方还空着一截的
 *  位置上」。真机读数（第 3/8/13 行三张）：把第 3 行那张 3 栏的卡往下拖 150px 松手 —— 线落
 *  **第 13 行**、让上来的那张只铺到**第 8 行** ⇒ **第 9–12 行空着**，正是用户看到的那个洞。
 *
 *  **正身**：**线说的是次序，不是像素行号**。先把它摘出去、让其余人把空档合上（`skip`），再看线
 *  插在**谁的下边**（原版面里、同层、横轴相交、下沿不超过线的那张同列邻居），在**合过之后**的
 *  版面上摆到它正下方。次序不变、位置随流 —— 洞就没了。
 *
 *  ⚠️ **只有邻居真的挪了才动它**：邻居没挪 ⇒ `delta = 0` ⇒ 原样返回同一份。于是「线落在自己那条
 *  边上」＝**原地不动**（那本来就是「不动」的意思），真跨过邻居才落 —— 用户已知的代价是「往下拖
 *  同一段距离会先不动」。
 *  ⚠️ 多选整批按**同一个 `delta`** 平移（不补这一笔整批的形状就散了，与 `landsOf` 同一条）。
 *  ⚠️ **只管同层**：跨层那一趟的落点要折坐标（`reparent`），这里不掺和。 */
export function landMovingByOrder(
  doc: ReportDoc,
  pageId: string,
  movingIds: readonly string[],
  moving: ReadonlySet<string>,
): ReportDoc {
  const page = (doc.pages ?? []).find((p) => p?.id === pageId)
  const primary = (page?.components ?? []).find((c) => c.id === movingIds[0])
  if (!page || !primary?.layout) return doc
  const L = primary.layout
  const owner = declaredOwnerOf(page, primary)?.id ?? null
  /** 「线上方那张」：同层、不是搬运工、横轴相交、下沿 ≤ 搬运工的上沿，取最靠下的那张。 */
  let nb: ReportComponent | null = null
  for (const c of page.components ?? []) {
    if (moving.has(c.id) || !c.layout) continue
    if ((declaredOwnerOf(page, c)?.id ?? null) !== owner) continue
    const l = c.layout
    if (l.x >= L.x + L.w || L.x >= l.x + l.w) continue
    if (l.y + l.h > L.y) continue
    const cut = nb ? nb.layout.y + nb.layout.h : -1
    if (l.y + l.h > cut) nb = c
  }
  // 其余人先把空档合上（搬运工摘出去）—— 这一步给的是「邻居现在落在哪一行」
  const closed = packFlowPinned(doc, EMPTY_IDS, moving)
  const closedPage = (closed.pages ?? []).find((p) => p?.id === pageId)
  const nbAfter = nb ? (closedPage?.components ?? []).find((c) => c.id === nb?.id) : null
  const wantY = nb && nbAfter?.layout ? nbAfter.layout.y + nb.layout.h : 0
  const delta = wantY - L.y
  if (delta === 0) return doc
  const patch: Record<string, ReportLayout> = {}
  for (const id of movingIds) {
    const l = (page.components ?? []).find((c) => c.id === id)?.layout
    if (l) patch[id] = { ...l, y: Math.max(0, l.y + delta) }
  }
  return Object.keys(patch).length ? setLayouts(doc, pageId, patch) : doc
}

const EMPTY_IDS: ReadonlySet<string> = new Set<string>()

export function fitPanelsInPage(p: ReportPage, hidden?: ReadonlySet<string>): ReportPage {
  const was = p.components ?? []
  const needOf = (c: ReportComponent): number | null => {
    if (c.type !== 'panel' || !c.layout) return null
    const kids = was.filter((k) => k.id !== c.id && !hidden?.has(k.id) && declaredOwnerOf(p, k)?.id === c.id)
    if (!kids.length) return null
    const header = panelHeaderRowsOf(c)
    return Math.max(header + 1, header + Math.max(...kids.map((k) => k.layout.y + k.layout.h)))
  }
  const grown: { at: ReportLayout; delta: number }[] = []
  let comps = was.map((c) => {
    if (!c.layout) return c
    const need = needOf(c)
    if (need === null || need === c.layout.h) return c
    grown.push({ at: c.layout, delta: need - c.layout.h })
    return { ...c, layout: { ...c.layout, h: need } }
  })
  if (!grown.length) return p
  for (const g of grown) {
    comps = comps.map((c) => {
      if (!c.layout || g.delta === 0) return c
      // ⚠️ 只动**页这一层**（子卡的坐标是相对父的，拿页坐标去量它是错的）
      if (declaredOwnerOf(p, c) !== null) return c
      if (c.type === 'panel' && c.layout.x === g.at.x && c.layout.y === g.at.y) return c // 那只框自己
      const sameCol = c.layout.x < g.at.x + g.at.w && g.at.x < c.layout.x + c.layout.w
      if (!sameCol || c.layout.y < g.at.y + g.at.h) return c // 只看**原来那条下沿以下**的（含紧贴着的）
      return { ...c, layout: { ...c.layout, y: c.layout.y + g.delta } }
    })
  }
  return { ...p, components: comps }
}

export function fitPanelHeights(doc: ReportDoc): ReportDoc {
  let touched = false
  const pages = (doc.pages ?? []).map((p) => {
    const next = fitPanelsInPage(p)
    if (next === p) return p
    touched = true
    return next
  })
  return touched ? { ...doc, pages } : doc
}

/** **改尺寸那一档的预览**：把 `rects` 摆上，再跑一趟「框随内容长」（`fitPanelsInPage`），
 *  读回整页版式。
 *
 *  **为什么不走 `flowPreview`**：改尺寸是**原地**预览 —— 不插槽、不收流、别人一格不动
 *  （插槽那一套是「往哪儿放」，改尺寸问的是「这张多大」）。但**框要跟着长**：把窗口里那张图卡
 *  拉高两行，框当场就得撑开（松手那一次走的也是这一支见 `update` 漏斗里的 `fitPanelHeights`）。
 *  ⚠️ 2026-10-16 之前这一档是**设计器里那段内联循环**干的（它对 `move`/`resize` 一视同仁），
 *  搬进 `flowPreview` 时漏了这一档 —— 症状是「在窗口里把子卡拉高，框不跟着长、卡露在框外」。
 *  **同层去重叠也一起跑**（`separatePanelsInPage`，与改动漏斗里那一趟同一个顺序：先摆开、再按
 *  内容长）：把子卡拉高到压着兄弟时，松手那一下兄弟会被推下去 —— 预览不跑这一趟就会出现
 *  「屏幕上叠着、松手跳一下」。 */
export function fitPanelsOver(page: ReportPage, rects: Readonly<Record<string, ReportLayout>>): Record<string, ReportLayout> {
  const laid: ReportPage = { ...page, components: (page.components ?? []).map((c) => (rects[c.id] ? { ...c, layout: rects[c.id] } : c)) }
  const here = fitPanelsInPage(separatePanelsInPage(laid))
  const out: Record<string, ReportLayout> = {}
  for (const c of here.components ?? []) out[c.id] = c.layout
  return out
}

/* ⚠️ **`packFlow` 2026-10-16 退役**（连同它的两条用例）。它曾经是「整份文档的纵向自动排列」、
 * 挂在改动漏斗上（第一百五十三–一百八十四轮）。两处先后把它换掉了：
 *   ① 漏斗那一趟在**第一百八十五轮**换成了 `fitPanelHeights`（「窗口高度随内容长」）；
 *   ② 收流本身住进了 `flowPreview`（拖动预览里**只排搬运工那一层**，逐条见 `packLayers`），
 *      而它排出来的版式由 `finish` 经 `setLayouts` **整份提交** ⇒ 「预览＝松手那一份」照旧成立。
 * 留着一个没人调用、注释还写着「提交那一次走它」的函数，比删掉它危险得多（下一个人会照着它改）。 */
