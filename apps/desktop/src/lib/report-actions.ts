/** 报表产物的导出入口（树右键菜单与预览工具条共用）。
 *
 *  为什么必须反查回 run：产物落树时会走 land()，把 ProjectFileItem 推进 run.outputFiles，
 *  而 run.reportPath 标记着「这个 run 产出过报表」，按 file.id 就对得上，不必另存映射。
 *
 *  这三个动作原来长在聊天里的报表卡上（那张卡是只读渲染器 `ReportCanvas`，2026-09-20 随刷新/
 *  修订两条链一起退役）。挪出来的原因见
 *  docs/Excel_AI_报表系统技术架构方案-修订版.md §13.3：报表产物已经落进项目树，
 *  用户找报表走的是树 / 预览区，而卡片会随会话消失。
 *
 *  与同目录的 report-export.ts / report-image.ts 同款：文案由调用方以字符串注入，
 *  本模块不碰 i18n、不弹 antd message，失败一律抛错交给调用方决定怎么提示。
 */
import { open, save } from '@tauri-apps/plugin-dialog'
import {
  inspectDatasetById,
  listFileVersions,
  listProjects,
  listRuns,
  queryDatasetById,
  restoreFileVersion,
  type RunRecord,
} from '@gongweidazi/local-api'
import { printReportPdf } from '../client-api'
import { readFileB64, writeFileB64, writeText } from './ipc-fs'
import { join } from './path'
import { base64ToBytes, bytesToBase64, cubeDimGrain, cubeDimNames, cubePivotTotalsFor, cubeSubtotalsFor, cubeTotalsFor, cubeValuesFor, datasetPathOf, openDataset, readDataset, reduceComponent, sparkSeries, type CubeCols, type CubeHeader, type CubeSelection } from './report-dataset'
import { initialFilterState } from './report-filters'
import { readReportDoc } from './report-migrate'
import { scopeArtifact, scopeReportDoc, type ReportScope } from './report-scope'
import { withPivotTotals, withShare, withSpark, withSubtotals, withTotals, type ReportWatermark } from './report-chart'
import { geometryOfDoc } from './artifact-geometry'
// 「定义那份 `.json` 在哪」是三族共用的 run 层小工具（2026-09-29 从本文件搬去 `artifact-run`）：
// 文档那一族要用同一个口径，留在这里它就得从 `report-actions` 里 import。
import { artifactJsonPathOf } from './artifact-run'
import { loadReportRuntime, panelScopesOf, printHtml, sanitizeFileName, scopedSelection, sealHtml, snapshotHtml, withoutFilterCells, type ReportCubeEmbed, type ReportFilterLabels, type ReportSealLabels, type ReportToolbarLabels, type SnapshotValues } from './report-export'
import { canvasToBase64, renderChartDataUrls, renderReportCards, renderReportImage, renderReportPages } from './report-image'
import { todayIso } from './report-text'
import {
  buildTimeline,
  collectReportRows,
  type ArtifactKind,
  type ReportRow,
  type ReportTimelineEntry,
} from './report-rows'
import type { DatasetQuerySpec, ReportDoc } from './office-client'
import { datasetIdOfComponent, fieldsOfInspect, fieldsOfJoined, filterExtrasBySource, filterInSource, hashOfSource, joinOfSource, joinsOf, pivotDim, pivotTotalsSpecOf, queryForSource, sheetOfComponent, sourceIdOfComponent, sparkSpecOf, subtotalsSpecOf, totalsSpecOf, wantsPivotTotals, wantsShare, wantsSpark, wantsSubtotals, wantsTotals, type SourceFields } from './report-sources'

export type ReportExportKind = 'html' | 'png' | 'pdf' | 'cards'

/** 导出菜单**有哪些 kind**，一份表。`ReportExportKind` 那个联合是给类型系统看的，这一份是给
 *  **运行期**看的（`reportExportKindOfKey` 靠它认人）。
 *
 *  🔴 **它是「解得出来」的唯一判据**，所以两处要一起改：联合里多出一种而这张表没跟上，
 *  解码那一侧就会把它判成「不认识」（返回 `null`、菜单点了没反应）。下面那行 `_Exhaustive`
 *  就是钉这件事的——联合多一位而表没跟上，**编译不过**（不是运行期才发现）。 */
export const REPORT_EXPORT_KINDS = ['html', 'png', 'pdf', 'cards'] as const
type _Exhaustive = Exclude<ReportExportKind, (typeof REPORT_EXPORT_KINDS)[number]> extends never ? 0 : never
const _exhaustive: _Exhaustive = 0
void _exhaustive

/** 导出菜单项 key 的前缀（`export-html`）。**要有一个前缀**：这张菜单与「预览 / 移动 / 下载 /
 *  改名 / 分享 / 设计…」同住一个 `Dropdown`，裸用 `html` / `pdf` 这种 key 是在赌以后不会
 *  有同名项。**不带族名**——同一张菜单里不可能同时出现两族的项（一份文件只属一族）。
 *
 *  ⚠️ 前缀住在 `lib/` 而不是画菜单的那个组件里：**拼与解必须同一处**，而解的那一头
 *  （`reportExportKindOfKey`）要被单测钉住。住在组件里的话，那条链只能靠「扫源码」看着。
 *  菜单表本身（`REPORT_EXPORT_ITEMS`，带图标）照旧住组件里，它 import 这两个。 */
export const EXPORT_KEY_PREFIX = 'export-'

/** 菜单项 key（`export-png`）→ kind。**认不出来给 `null`**，绝不给一个「最像的那个」。
 *
 *  🔴 这个函数存在的唯一理由是 2026-10-14 那个缺陷：`ReportDesigner` 那一头把 antd 菜单发回来的
 *  **key 原样当成 kind** 传了下来（`setExportKind(key as ReportExportKind)`，`export-` 前缀
 *  从没剥过），而 `runReportExport` 里既没有 `'html'` 也没有 `'png'` 命中，于是**一路滑到末尾
 *  那条 PDF 分支**——菜单上点「导出长图」和「导出 HTML」，**吐出来的都是 PDF**，
 *  屏幕上没有一句异常。那条注释当年就写着「解码那一侧也要用它」，但那一侧从来没写出来
 *  （`EXPORT_KEY_PREFIX` 在全仓一个消费者都没有）。 */
export function reportExportKindOfKey(key: string): ReportExportKind | null {
  if (!key.startsWith(EXPORT_KEY_PREFIX)) return null
  const bare = key.slice(EXPORT_KEY_PREFIX.length)
  return (REPORT_EXPORT_KINDS as readonly string[]).includes(bare) ? (bare as ReportExportKind) : null
}

/** 导出面板那几个选择。**页面相关的形态（分页/瀑布、页名）不在这里**：它们直接取「页面」
 *  tab 上那份定义（`report.view`；页名 2026-10-18 起恒出）。面板只问三样一次性的东西。 */
export interface ReportExportOptions {
  /** **生成期裁份**（§7 E1a.1）：这一次只导出这几页 / 这几张卡，其余**不进那个文件**。
   *  缺省 / 给空对象 = 整份导出（与加这一项之前逐字节相同）。
   *
   *  **只有 HTML 这一面认它**（`runReportExport` 里那个 `kind === 'html'` 闸）：另外两面是给作者
   *  自己看的，裁份在那儿没有意义，面板也就不问。
   *
   *  **不落任何存储**：裁份是**针对某个人**的一次性动作（§7 E1a.2），记下来会让
   *  下一次导出静默地少几页——「静默改口径」那一类里最贵的一种。口令（E1b）同一条理由。 */
  scope?: ReportScope
  /** **打开要口令**（§7 E1b.1）：这一份产物的正文与数据**整体加密**，文件里只剩一页引导页，
   *  输对口令才看得见。留空 / 不写 = 不加密（与 memory `no-dedicated-clear-button` 的惯例一致：
   *  删空字段即清除）。
   *
   *  **只有 HTML 这一面认它**（与 `scope` 同一个闸）：PDF / PNG 是给作者自己看的，
   *  那两样要加密得另做一套（这一轮不做）。（2026-09-29 第 5 期 A 块：原先这里还列着 PPTX，
   *  那一面随报表 PPTX 出口退役。）
   *
   *  **绝不落任何存储**——面板只发一次性选择，
   *  口令与裁份都进不去；这是这一条里唯一一处「宁可每次重输」的取舍（§7 E1b.3）。 */
  passphrase?: string
  /** **水印 / 追溯**（§7 E1c.1）：这里只装作者填的那个词（姓名 / 单位）。编号与日期由
   *  `runReportExport` 现取，页脚那一整句也在那里拼好——三个面共用同一句，见 `ReportWatermark`。
   *
   *  **三个面都认它**（HTML / PDF / PNG；PPTX 那一面 2026-09-29 随报表出口退役），画布上不认：水印是**产物**的属性，
   *  不是报表定义的属性（作者在画布上看不到水印是对的，否则他没法排版）。
   *
   *  留空 / 不写 = 不加（与 `passphrase` 同一条惯例：删空即清除）。
   *  **也不落任何存储**：这是给某一次交付盖的章，下次导出多半是给别人的。 */
  watermark?: string
}

/* 2026-10-18：导出面板不再问「版式 / 页名」——它们直接取「页面」tab 上的定义
 *  （`report.view`；页名恒出）。所以那一套「按导出类型记一份」的存取也随面板行一起撤了。 */

/** 报表产物文件 id → 产出它的 run */
export type ReportRunIndex = Map<string, RunRecord>

/** run 列表 → 产物索引。ProjectPage 在 run 收尾时手上就有现成的 run，走这个不必再查一遍库。 */
export function indexReportRuns(runs: RunRecord[]): ReportRunIndex {
  const index: ReportRunIndex = new Map()
  for (const run of runs) {
    if (!run.reportPath) continue
    for (const f of run.outputFiles ?? []) {
      // 同一 file.id 会被历次 run 反复引用：报表三件套同名同组，land() 对「同分组同名」的语义是
      // 覆盖本体 + 旧版进版本历史，所以每次修订后产出的还是同一个 ProjectFileItem。必须让**最新**
      // 的 run 赢——否则重载后（listRuns 按 createdAt 降序，顺序 set 正好让最旧的胜出）导出与修订
      // 会绑到最旧那个 run，而它的 reportPath 多半已被启动清扫删掉。
      const prev = index.get(f.id)
      if (!prev || prev.createdAt <= run.createdAt) index.set(f.id, run)
    }
  }
  return index
}

/** 拉一次该项目的 run 建索引（打开项目时用） */
export async function loadReportRuns(projectId: string): Promise<ReportRunIndex> {
  return indexReportRuns(await listRuns(projectId))
}

export async function findReportRun(projectId: string, fileId: string): Promise<RunRecord | undefined> {
  return (await loadReportRuns(projectId)).get(fileId)
}

/** 我的报表页的全量行：项目 → run 索引 → 报表行。全部走本地 SQLite，不发 HTTP。
 *  单个项目读不出来不该让整页空白（照 SharesPage 对 getSiteConfig 的先例）。 */
export async function loadReportRows(): Promise<ReportRow[]> {
  const projects = await listProjects()
  const scanned = await Promise.all(
    projects.map(async (project) => ({
      project,
      runIndex: indexReportRuns(await listRuns(project.id).catch(() => [])),
    })),
  )
  return collectReportRows(scanned)
}

/** 一行报表的版本时间线：三件套各自的版本合并成一条条「那一轮改了什么」。
 *  单件读不出来不该让整条时间线空掉——其余两件照常显示。 */
export async function loadReportTimeline(row: ReportRow): Promise<ReportTimelineEntry[]> {
  const buckets = await Promise.all(
    row.artifacts.map(async (artifact) => ({
      artifact,
      versions: await listFileVersions(row.projectId, artifact.fileId).catch(() => []),
    })),
  )
  return buildTimeline(buckets)
}

export interface RestoreTimelineResult {
  /** 已还原的产物 */
  restored: ArtifactKind[]
  /** 第一个失败的产物（它之后的都不再尝试）与原因（'FILE_LOCKED' 或其它） */
  failed?: { kind: ArtifactKind; reason: string }
}

/**
 * 整批回滚：把这条时间线上**有版本的那几件**一起还原，不是「固定几件套」。
 * 某次快照失败时这条里本来就只有两件，硬凑第三件会拿别的轮次的版本盖上去。
 *
 * 顺序 **html → dataset → json**：`.json` 是权威定义、另两件都由它派生，所以它排最后——
 * 中途被占用（`FILE_LOCKED`）而中止时，停在「导出没换、定义也还没换」，而不是定义换了、导出留在旧版。
 * 中途失败**不回退**已还原的（已知取舍），由调用方把 `restored` 如实报给用户。
 */
export async function restoreReportTimeline(row: ReportRow, entry: ReportTimelineEntry): Promise<RestoreTimelineResult> {
  const order: ArtifactKind[] = ['html', 'dataset', 'json']
  const targets = [...entry.refs].sort((a, b) => order.indexOf(a.artifact.kind) - order.indexOf(b.artifact.kind))
  // 整批共用一个批次号：三份「回滚前留存」在版本历史里并成一条，一看就知道是一起换的
  const batchId = crypto.randomUUID()
  const restored: ArtifactKind[] = []
  for (const ref of targets) {
    try {
      await restoreFileVersion(row.projectId, ref.artifact.fileId, ref.version.id, batchId)
      restored.push(ref.artifact.kind)
    } catch (e) {
      return { restored, failed: { kind: ref.artifact.kind, reason: (e as Error).message } }
    }
  }
  return { restored }
}


/** 物化数据（`<名>.dataset`）在树里的路径。**不回落 run 目录**：那份文件与定义不同，
 *  只由发布时落树一次，run 目录里没有它。读不到不是数据丢失（可重算），回落 DuckDB 就是，
 *  只是慢一点。 */
export function reportDatasetPathOf(run: RunRecord): string | undefined {
  return (run.outputFiles ?? []).find((f) => f.name.toLowerCase().endsWith('.dataset'))?.path
}

/** 一份物化数据：**按源各一份**（键 = `dataSources[].id`）。一份报表挂 N 份源时，
 *  `.dataset` 里就是 N 份 cube，每张卡片从它自己那份里归并。 */
export type ReportCubes = Map<string, { header: CubeHeader; cols: CubeCols }>

export interface ReportLayoutSource {
  /** 树里那份定义（编辑器改的就是它；应用时按同一条路径再读一遍做并发校验） */
  doc: ReportDoc
  /** 每个组件取好的数（键是组件 id）。编辑器一次性取完，拖动过程中不再查库 */
  values: SnapshotValues
  /** 物化数据，**按源各一份**。有它时设计器在**没有未保存改动**的情况下直接归并它取数，不再查
   *  DuckDB——与导出走同一个 `reduceComponent`，两处数字必然同源。`null` = 这份报表没有、
   *  或那份文件读不出来。**某一份源不在表里** = 它的卡片退回查库：那份源物化时降级了
   *  （`dataSources[].frozen` 记着理由），或文件被换过、哈希对不上。 */
  cubes: ReportCubes | null
  /** 同一次读的**另一面**：产物要内嵌的那份 cube（`{sourceId, data(base64), header}`）。
   *  设计器把它交给 `ReportPreviewFrame` —— 预览跑的就是导出的同一份 `snapshotHtml`，
   *  而那条筛选栏**必须有 cube 才出**（`snapshotHtml`：`cubes.length && opts.filters`），
   *  少了它预览就只剩静态正文，筛选器格子整格不见。没有物化数据时是空数组。
   *
   *  与 `cubes` 出自同一次文件读（同一趟遍历的两面），不为预览多解一遍 gzip。
   *  导出的 `loadReportCubes` 不并进这里：那条路有自己的哈希判据与「绝不内嵌对不上的数据」的纪律。 */
  embeds: ReportCubeEmbed[]
  /** 定义里写了 `dataHash` 却没能用上物化数据（文件没了 / 哈希对不上 / 某份源降级了）。
   *  界面上要**说出来**：静默给一份旧数据比报个错更糟。 */
  stale: boolean
}

/** 打开布局编辑器前的准备：读**树里那份** `.json`（与重出、导出同一个口径 `artifactJsonPathOf`），
 *  并按组件取一次数。
 *
 *  取数两条路，**按组件各选各的**，都必须与用户看到的数字一致：
 *  - 这份卡片所属的那份源有 cube → **归并物化数据**。与导出走同一个 `reduceComponent`，
 *    所以「打开时 / 导出后」两处的数必然相同。
 *  - 其余（存量报表、那份源降级了、文件丢了、哈希对不上）→ 落回 `queryDatasetById`（DuckDB），
 *    与今天的行为一致，只是慢一点，并把 `stale` 报出去让调用方决定怎么讲。
 *
 *  取数一次性做掉，正是编辑器与只读预览的关键差别：取数若跟着整份 doc 的 JSON 串走，
 *  拖一下就会重查一遍库；而拖动只改 layout，数字根本不会变。
 *
 *  按本模块的纪律不碰 i18n、不编错误文案：读不到就抛，由调用方决定怎么说。 */
export async function loadReportLayout(run: RunRecord): Promise<ReportLayoutSource> {
  const reportPath = artifactJsonPathOf(run)
  if (!reportPath) throw new Error('report json path missing')
  const doc = await readReportDoc(reportPath)
  const { cubes, embeds } = await openReportCube(run, doc)
  const declared = (doc.dataSources ?? []).filter((s) => hashOfSource(doc, s.id)).length
  if (cubes) {
    const { values, missing } = valuesOfCube(doc, cubes, initialFilterState(doc.filters))
    if (missing.length) Object.assign(values, await collectValues(run.projectId, doc, new Set(missing)))
    // 「定义说有物化数据、却没能整份用上」才算 stale；降级的那一份正好是这种情况
    return { doc, values, cubes, embeds, stale: declared > cubes.size }
  }
  return {
    doc,
    values: await collectValues(run.projectId, doc),
    cubes: null,
    embeds,
    // 没写 `dataHash` 的存量报表**不是**「数据需要重算」——它本来就走 DuckDB，与今天完全一样
    stale: declared > 0,
  }
}

/** 读那份 `.dataset`，并**逐份源**确认它就是这份定义的那一份。任何一步不对的源就不进表。
 *
 *  两趟读**同一次遍历的两面**：`readDataset` 给那份**没动过的字节**（产物要原样内嵌），
 *  `openDataset` 给解出来的头部与内容哈希（要拿它跟定义对）。次序一致，按下标对齐。
 *
 *  返回 `cubes` 给编辑器归并取数、`embeds` 给预览内嵌，同一次读产出两份——预览因此不必再解一遍
 *  gzip。哪一边都可能是空的：没有物化数据的报表两边都没有。 */
async function openReportCube(
  run: RunRecord,
  doc: ReportDoc,
): Promise<{ cubes: ReportCubes | null; embeds: ReportCubeEmbed[] }> {
  const declared = (doc.dataSources ?? []).filter((s) => hashOfSource(doc, s.id))
  if (!declared.length) return { cubes: null, embeds: [] }
  const path = reportDatasetPathOf(run)
  if (!path) return { cubes: null, embeds: [] }
  try {
    const first = (doc.dataSources ?? [])[0]?.id ?? ''
    const bytes = base64ToBytes(await readFileB64(path))
    const frames = readDataset(bytes, first)
    const parts = await openDataset(bytes, first)
    const cubes: ReportCubes = new Map()
    const embeds: ReportCubeEmbed[] = []
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i]
      // 哈希绑的是**内容**：文件被复制 / 恢复 / 覆盖过，时间戳会骗人，它不会。
      // 对不上的那一份**只丢它自己**（它的卡片回落查库），不牵连别的源——多源下「一份源过期」
      // 与「整份文件没了」是两件事，后者的表现是 `parts` 整个解不开。
      if (hashOfSource(doc, p.sourceId) !== p.hash) continue
      cubes.set(p.sourceId, { header: p.header, cols: p.cols })
      embeds.push({ sourceId: p.sourceId, data: bytesToBase64(frames[i].bytes), header: p.header })
    }
    return { cubes: cubes.size ? cubes : null, embeds }
  } catch {
    return { cubes: null, embeds: [] }
  }
}

/** 按一次筛选选择，把每个组件的数从**它自己那份** cube 里归并出来。取得到就写进 `values`、
 *  取不到就把组件 id 记进 `missing`（交调用方回落查库）——**不把「没有视图」当成「这个组件
 *  没有数据」**，那是静默给错数字。 */
function valuesOfCube(
  doc: ReportDoc,
  cubes: ReportCubes,
  selection: CubeSelection,
): { values: SnapshotValues; missing: string[] } {
  const values: SnapshotValues = {}
  // 窗口标题栏筛选器的作用域：**逐卡**把不该吃的那几条从选择里拿掉（只算一次，下面四支共用
  // 同一份 sel——正文、合计、小计、迷你趋势必须同一把尺子）。
  const scopes = panelScopesOf(doc)
  const missing: string[] = []
  for (const comp of (doc.pages ?? []).flatMap((p) => p.components ?? [])) {
    if (!comp.data?.query) continue
    const id = sourceIdOfComponent(doc, comp)
    const cube = id ? cubes.get(id) : undefined
    const sel = scopedSelection(scopes, comp.id, selection)
    // 报表级筛选**按源过一道**再喂进去（`filterInSource`）：写了作用范围的那几条只该筛它点名的那几份源。
    // 维度那几档即使全喂也不会串源（sidecar 按源建的 `filterGrain` 已经在 cube 里定死了它进哪几份），
    // 但**指标那一档没有那道闸**——阈值是在归并层现算的，喂错了源就是「限定到 A 的门槛顺带筛掉了 B」。
    // 与产物里 `MFILTERS[sid]` 那一份分桶、`ReportDesigner` 那一处是**同一条规则的三处落地**。
    const mineFilters = id ? (doc.filters ?? []).filter((f) => filterInSource(f, id)) : []
    const got = cube ? cubeValuesFor(cube.header, cube.cols, comp.id, sel, undefined, mineFilters) : null
    if (!got) {
      missing.push(comp.id)
      continue
    }
    // 合计**顺手就出来了**：把维度清空再归并一次，与查库那条路（`totalsSpecOf`）同一个口径，
    // 只是这里不需要第二条查询。开关没开、或这张表本来就不该有表尾时，`cubeTotalsFor` 回
    // undefined，于是这一趟也不算。
    const totals =
      cube && wantsTotals(comp)
        ? cubeTotalsFor(reduceComponent, cube.header, cube.cols, comp.id, sel)
        : undefined
    // 小计同理（只把头一个维度留下再归并）。两个开关各判各的：只开小计的表不多算一次合计。
    const subtotals =
      cube && wantsSubtotals(comp)
        ? cubeSubtotalsFor(reduceComponent, cube.header, cube.cols, comp.id, sel)
        : undefined
    // 迷你趋势（T9）：**再归并一遍**，不是再查一次。它与合计/小计那一族不同——那两条要发出
    // 第二条查询，这一条只是把手上这份 cube 换套维度（`spark` 段里那对）重算，不联网。
    // 判据 `wantsSpark` 只管「这张卡配了没有」，日期那关早在生成期判过（`SPARK_NOT_DATE`）。
    const spark =
      cube && wantsSpark(comp)
        ? sparkSeries(reduceComponent, cube.header, cube.cols, comp.id, sel)
        : undefined
    // 占比（G4）：与上面那条合计**同一个归并**（都清空维度取一行），只是这张卡读的是
    // `result.share` 而不是 `result.totals`。`cubeTotalsFor` 自己判维度/度量够不够，
    // 所以没有分组维度的卡在这里回 undefined、那一行就不画（口径见 `wantsShare`）。
    const share =
      cube && wantsShare(comp)
        ? cubeTotalsFor(reduceComponent, cube.header, cube.cols, comp.id, sel)
        : undefined
    // 透视列合计（§22.2）：**把列轴那一维从分组里摘掉**再归并一次——与查库那条路的
    // `pivotTotalsSpecOf` 同一条口径，也是「重算」而不是把各列加起来（avg / 去重计数不是
    // 可加的）。判据走 `wantsPivotTotals`（同一个 `totals` 开关的透视形状）。
    //
    // `axes` 那一对**必须在外面切**（`cubeDimNames` × `cubeDimGrain`）：`cubePivotTotalsFor`
    // 要整段内联进产物，函数体里连这两个名字都碰不得（见它那段说明）。这一路不传 drill，
    // 所以那一刀切出来就是 `view.dims`/`view.dimNames` 本身——仍然走那两个函数：切法只有一处。
    const pivot = wantsPivotTotals(comp) ? pivotDim(comp) : undefined
    const view = cube?.header.components[comp.id]
    const pivotTotals =
      cube && view && pivot
        ? cubePivotTotalsFor(reduceComponent, cube.header, cube.cols, comp.id,
            { dimNames: cubeDimNames(view, undefined), dims: cubeDimGrain(view, undefined) }, pivot, sel)
        : undefined
    values[comp.id] = {
      ...got,
      ...(totals ? { totals } : {}),
      ...(subtotals ? { subtotals } : {}),
      ...(spark ? { spark } : {}),
      ...(share ? { share } : {}),
      ...(pivotTotals ? { pivotTotals } : {}),
    }
  }
  return { values, missing }
}

/** 一次报表修订请求（树右键 / 预览工具条 → AI 面板）。跨组件只传这一个对象。 */
export interface RevisionRequest {
  /** 本次请求的标识，供父组件去重（React 严格模式会把 effect 跑两遍 = 双倍计费） */
  token: string
  /** 产出该报表的**原会话**：分组名、产出覆盖本体、版本历史全靠它 */
  sessionId: string
  /** 原 run 的输入文件 id（源数据表要在里面，否则修订时既拿不到数据也读不到字段） */
  fileIds: string[]
  /** 基准 Report JSON 的持久路径（见 `artifactJsonPathOf`） */
  baseReportPath: string
  requirement: string
}

export interface ReportExportLabels {
  /** 报表没名字时的兜底（传 i18n 的 ai.report.title） */
  title: string
  empty: string
  /** 定义文件读不出来时的那句（传 i18n 的 ai.report.editNoBase，与 `openReportRevision` 同一句）。
   *  定义在树里被删/改名、或者老 run 指着已被启动清扫删掉的 run 目录副本时都会走到这里——
   *  此时没有任何可导出的东西，只能把原因说清楚。 */
  noBase: string
  /** 裁过的产物页脚上那一句（传 i18n 的 ai.report.scoped，§7 E1a.3）。**没裁就不进产物**。 */
  scoped: string
  /** 要口令的那份产物，引导页上的几个词（`reportSealLabels()`，§7 E1b.2）。
   *  **不给口令就不进产物**。 */
  seal: ReportSealLabels
  /** 水印页脚那一行（§7 E1c.1）的**模板**：`{name}` / `{date}` / `{id}` 三个占位符。
   *  整句由 `runReportExport` 在生成期一处拼好（**四个面共用同一句**，各拼一次就会跨零点出现
   *  两个日期）。名字是作者填的、日期是导出当天、编号是这一份的唯一编号。
   *  **不给水印就不进产物**。 */
  wmLine: string
  /** html 快照自带那条工具条上的四个词（见 `report-export.ts` 的 `ReportToolbarLabels`）。
   *  它与 PNG / PDF 无关——那两样没有工具条，但标签仍由同一个调用点一次性凑齐。 */
  ui: ReportToolbarLabels
  /** 产物里那条筛选栏上的几个词（`ReportFilterLabels`），同上：产物不发 i18n，生成时注进去。 */
  filters: ReportFilterLabels
}

/** 每份源认得的字段清单。**只有多源才真要**：单源那条规则是「全吃」，与字段无关，而多源的
 *  「按字段名自动」要清单（见 `filterHits`）—— 不查这一次，那些源一条筛选器都吃不到。
 *  查不到就当「不认得」（`filterHits` 的原话来着：宁可少并，也不发一条必然报 UNKNOWN_FIELD
 *  的查询出去）。
 *
 *  **两条路各走各的形状**（2026-09-24 修）：不带 `join` 的源问的是**概览**（不点 sheet），
 *  字段从 `sheets[]` 里按 `sheet` 挑（`fieldsOfInspect`）；带 `join` 的源**只有详情形**这一条路
 *  （`_inspect_joined`，概览那份压根反映不了关联之后的列），字段走 `fieldsOfJoined`。
 *  从前这里一律「点着 sheet 问」——那回的是详情形，而 `fieldsOfInspect` 读的是概览的 `sheets[]`，
 *  于是**多源报表里每一份源都被当成「不认得任何字段」**，筛选器的默认值一条都并不进去
 *  （屏幕上印着默认值、导出件却是全部数据）。单源时这条路不跑（上面那句 `length <= 1`），
 *  所以它一直没被看见；关联源一进来，它就变成了「右表的列在导出件里筛不动」。 */
async function fieldsBySourceOf(projectId: string, doc: ReportDoc): Promise<SourceFields[]> {
  const sources = doc.dataSources ?? []
  if (sources.length <= 1) return sources.map((s) => ({ id: s.id }))
  const out: SourceFields[] = []
  for (const s of sources) {
    let fields: ReturnType<typeof fieldsOfInspect>
    if (s.datasetId) {
      try {
        const joins = joinsOf(s)
        fields = joins.length && s.sheet
          ? fieldsOfJoined(await inspectDatasetById(projectId, s.datasetId, s.sheet, joins))
          : fieldsOfInspect(await inspectDatasetById(projectId, s.datasetId), s.sheet)
      } catch {
        fields = undefined
      }
    }
    out.push({ id: s.id, fields })
  }
  return out
}

/** 取全组件的数据。单个组件取失败就置 undefined——导出器会画占位文案，不能因为一张
 *  卡片取不到数就把整份导出废掉（预览端也是这个口径）。
 *
 *  数据源**按卡片各取各的**（`data.source` 缺省 = 第一份源）：多源报表里每张卡片打在不同的
 *  数据集上，一律用第一份就等于把 B 的卡片按 A 的表查，报一串 UNKNOWN_FIELD。
 *  这份源的 `sheet` 一并收窄——源上有值（那份表要从工作簿里挑一张）时不收窄，
 *  查询会落到第一张表上，正是同一个错。
 *
 *  `only` 给了就只取这几张卡片——多源下有一部分卡片已经由物化数据归并好了，只补剩下的那几张
 *  （见 `loadReportLayout`）。省下的是整表查询，不是完整性问题：两条路同一个 `queryDatasetById`。 */
async function collectValues(
  projectId: string,
  report: ReportDoc,
  only?: ReadonlySet<string>,
): Promise<SnapshotValues> {
  const values: SnapshotValues = {}
  // **报表级筛选器的默认值要并进去**：画布预览与 HTML 产物的 runtime 起手都是这份默认值，
  // 取数这边不并的话，「屏幕上印着默认值、导出件却是全部数据」——而产物里的筛选栏正是照着
  // 这份默认值起手的，不跟上就是两个导出件互相打架。
  const extras = filterExtrasBySource(report, await fieldsBySourceOf(projectId, report))
  for (const comp of (report.pages ?? []).flatMap((p) => p.components ?? [])) {
    const query: DatasetQuerySpec | undefined = comp.data?.query
    if (!query) continue
    if (only && !only.has(comp.id)) continue
    const datasetId = datasetIdOfComponent(report, comp)
    // 源被删了（或这份报表一份源都没有）：置 undefined 让导出器画占位，不是「没有这张卡片」
    if (!datasetId) {
      values[comp.id] = undefined
      continue
    }
    const sheet = sheetOfComponent(report, comp)
    const sid = sourceIdOfComponent(report, comp)
    // 这份源配了关联就把 join 一并喂下去（`dataset_query` 的兄弟入参）：不给它，这条查询打在
    // **主表**上，右表那几列报 UNKNOWN_FIELD、左表的指标是没关联过的那一份——导出件与画布上
    // 的数字分家，而两边看着都很正常。
    const join = joinOfSource(report, sid)
    // **「前 N」/「指标筛选」在这一条路上不生效**（A3）：那两个算子在归并层，而这里问的是
    // 引擎（`plan` 只认它自己那几个键，多出来的静默丢掉），于是这张卡会画出**全部**组。
    // 这条回落路只在「这份源没有 cube」时才走，而那种报表**存不下去**：sidecar 建物化数据时
    // 发现降级的那一份源上带着这样的卡片就整份拒掉（`MEASURE_FILTER_FROZEN`）。所以这里看到
    // 的是**保存之前的画布**——数照旧显示，落盘那一步会说清为什么。
    const spec = queryForSource(query, sheet, sid ? extras[sid] : undefined)
    try {
      const got = await queryDatasetById(projectId, datasetId, spec, join)
      // 主查询没成（`ok` 假）就不发那几条额外查询：那种结果在界面上是一句报错，配一行合计只会
      // 更费解。三条**先后发**（不是并排发）：单张卡片本来就是串行的，抢跑只是把「一条查询在跑」
      // 变成「三条同时在跑」，而这里的代价在 sidecar 的进程数上，不在延迟上。
      let out = got
      if (got.ok) {
        const sumSpec = totalsSpecOf(wantsTotals(comp), query, spec)
        // 各自失败**不连累这张表**（见 `withTotals` / `withSubtotals`）
        if (sumSpec) out = withTotals(out, await queryDatasetById(projectId, datasetId, sumSpec, join))
        const subSpec = subtotalsSpecOf(wantsSubtotals(comp), query, spec)
        if (subSpec) out = withSubtotals(out, await queryDatasetById(projectId, datasetId, subSpec, join))
        // 迷你趋势：与 cube 那条路同一条口径（换那条日期轴再查一次，回来取末 N 期）。**它原先
        // 只走 cube**，于是这份源没有物化数据时（保存之前的画布、或降级的那一份源）导出件里
        // 那张 KPI 少一根线，而同一个 KPI 保存之后又有了——同一条判据两个答案。
        const sparkSpec = sparkSpecOf(wantsSpark(comp), comp.spark?.dimension, query, spec)
        if (sparkSpec) {
          out = withSpark(out, await queryDatasetById(projectId, datasetId, sparkSpec, join), comp.spark?.points)
        }
        // 占比（G4）：**复用合计那一条**（同一个形状：清空维度、去掉 sort/limit），只是并进
        // `share` 而不是 `totals`——两个开关各记各的账（`extraQueries` 位 1 与位 8），
        // 一张卡同时要两样时就是先后两条查询，与上面那三条同一条规矩。
        const shareSpec = totalsSpecOf(wantsShare(comp), query, spec)
        if (shareSpec) out = withShare(out, await queryDatasetById(projectId, datasetId, shareSpec, join))
        // 透视列合计（§22.2）：与上面几条同一条规矩——同一个 `totals` 开关在透视形状下指的是
        // 「最右那一组」，问的是「只把列轴那一维去掉」的那条查询（`pivotTotalsSpecOf`）。
        // 与位 1 那条互斥，所以一张表最多只会发其中一条。
        const pivotSpec = pivotTotalsSpecOf(wantsPivotTotals(comp), pivotDim(comp), query, spec)
        if (pivotSpec) out = withPivotTotals(out, await queryDatasetById(projectId, datasetId, pivotSpec, join))
      }
      values[comp.id] = out
    } catch {
      values[comp.id] = undefined
    }
  }
  return values
}

/** 导出要内嵌的那几份 cube：读 `<名>.dataset`，**逐源把内容哈希与定义里的对一遍才算数**。
 *
 *  对不上（源文件被换过、报表改过还没保存、文件被删）的那一份就当没有——产物退回今天那份
 *  「预先算好的静态快照」，与设计器 4.2 的同一条口径（哈希对不上就走 DuckDB 并提示「数据需要重算」）。
 *  **绝不内嵌一份与定义对不上的数据**：那等于把错数字发出去，而且看不出错。
 *
 *  多源时逐份回报、一份失配不牵连同行的别份；`data` 是那一份**裸 cube 的 gzip 字节**（不是装了帧的
 *  整份容器）——产物 runtime 一份一份各解各的，与单源那条路走的是同一个解码器。 */
async function loadReportCubes(reportPath: string, report: ReportDoc): Promise<ReportCubeEmbed[]> {
  const declared = (report.dataSources ?? []).filter((s) => hashOfSource(report, s.id))
  if (!declared.length) return []
  try {
    const bytes = base64ToBytes(await readFileB64(datasetPathOf(reportPath)))
    // 单份旧格式该算在谁头上：`dataSources[0].id`（那时整份文件确实只有它一份源）
    const fallback = (report.dataSources ?? [])[0]?.id ?? ''
    // 两趟读同一次遍历的两面：`readDataset` 给那份**没动过的字节**（要原样内嵌），
    // `openDataset` 给解出来的 header 与内容哈希（要拿它跟定义对）。次序一致，按下标对齐。
    const frames = readDataset(bytes, fallback)
    const parts = await openDataset(bytes, fallback)
    const out: ReportCubeEmbed[] = []
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i]
      if (hashOfSource(report, p.sourceId) !== p.hash) continue
      out.push({ sourceId: p.sourceId, data: bytesToBase64(frames[i].bytes), header: p.header })
    }
    return out
  } catch {
    return []
  }
}

/** 8 位随机数（编号那两个字节能用上就够）。
 *
 *  `crypto.getRandomValues` 不在时退回 `Math.random`：编号要的是**区分**（同一份报表同一天
 *  导出十份给十个人，十份的号必须互不相同），不是防伪——它是给人对账用的，不是密钥。 */
function rand8(): number {
  const b = new Uint8Array(1)
  const c = globalThis.crypto
  if (c?.getRandomValues) {
    c.getRandomValues(b)
    return b[0]
  }
  return Math.floor(Math.random() * 256)
}

/** 这一份水印的编号（§7 E1c.1）：`SP-<年月日>-<4 位十六进制>`。**每次导出新取**——
 *  「与生成期一一对应」说的就是这件事：截图流出去之后，靠这个号能对上是谁的那一份。 */
function watermarkId(now: Date): string {
  const hex = (n: number) => n.toString(16).padStart(2, '0')
  return `SP-${todayIso(now).replace(/-/g, '')}-${hex(rand8())}${hex(rand8())}`.toUpperCase()
}

/** 作者填的那个词 → 一份四个面共用的水印（§7 E1c.1）。**这一处拼好、四个面照用**：
 *  页脚那句里有日期，四个面各取一次时钟就会出现同一份导出里两个日期（跨零点那一次）。
 *
 *  导出给单测（`report-actions.spec`）：编号那几件（格式、每份都不同、句子里那个号就是
 *  `id`）是**纯函数**能钉住的，而 `runReportExport` 一路牵到 Tauri 与画布，没法在单测里跑。 */
export function buildWatermark(name: string, tpl: string, now: Date): ReportWatermark {
  const id = watermarkId(now)
  const date = todayIso(now)
  // **一遍替换，不是三遍**：名字是作者自由填的，名字里写了 `{date}` 的话，三遍替换会把
  // 刚填进去的那四个字再当成占位符换一次（页脚上印出「本件为 2026-09-25组 于 {date} 专阅」，
  // 且不报错）。一遍过就不会回头去看刚填进去的东西。
  const line = tpl.replace(/\{(name|date|id)\}/g, (_, k: string) => (k === 'name' ? name : k === 'date' ? date : id))
  return { text: name, id, line }
}

/** 导出一份报表产物到用户选的位置。
 *  返回 false = 用户在保存对话框里取消了；失败直接抛（调用方决定怎么提示）。
 *
 *  `options` 不给就用空选项（面板只发裁份 / 口令 / 水印三样一次性的东西）。 */
export async function runReportExport(
  kind: ReportExportKind,
  target: { projectId: string; reportPath: string },
  labels: ReportExportLabels,
  options?: ReportExportOptions,
): Promise<boolean> {
  // 🔴 **第一句就验 kind**（在任何 I/O 之前）：
  // 2026-10-14 那个缺陷里，调用方传下来的压根不是联合里的值（antd 菜单发回来的 key
  // `export-png`，`export-` 前缀从没剥过），两个 `===` 都不成立 ⇒ 一路滑进末尾那条 PDF 分支，
  // 菜单上点「导出长图」「导出 HTML」吐出来的**都是 PDF**，而屏幕上没有一句异常。
  // 类型断言骗得过编译期，骗不过这一句。末尾那一支 PDF 另有一道「类型上到不了」的兜底。
  if (!(REPORT_EXPORT_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`未知的导出格式：${String(kind)}`)
  }
  const opts = options ?? {}
  // 定义读不出来（树里那份被删/改名、老 run 的 run 目录副本被清扫）时**换成人话**再抛：
  // ipc-fs 走 Tauri 的 `Result<String, String>`，拒绝值是**裸字符串**——原样抛出去，
  // 调用方的 `(e as Error).message` 会得到 undefined，用户只看到「导出失败：undefined」。
  const report = await readReportDoc(target.reportPath).catch(() => undefined)
  if (report === undefined) throw new Error(labels.noBase)
  /** **页面形态直接取「页面」tab 上那份定义**（用户 2026-10-18：「导出的页面相关设置直接来自
   *  页面 tab」）——`report.view` 就是那一格；没写过 = paged（与预览/产物同一条口径）。
   *  页面名称同理恒出（`showPageNames` 已不再是选项）。 */
  const layout: 'paged' | 'flow' = report.report?.view === 'flow' ? 'flow' : 'paged'
  const base = sanitizeFileName(report.report?.name ?? '', labels.title)
  // 水印（§7 E1c.1）：**一处拼好、四个面共用**（`ReportWatermark` 那段注释）。留空 = 不加，
  // 于是四个面收到的都是 `undefined`，产物与加这一轮之前逐字节相同。
  const wmName = String(opts.watermark ?? '').trim()
  const watermark = wmName ? buildWatermark(wmName, labels.wmLine, new Date()) : undefined

  // 裁份（§7 E1a.1）：**只有 HTML 这一面认它**——另外三面是给作者自己看的，裁份在那儿没有意义
  // （与面板只问一次性的东西同一条纪律：问了也没意义的选择不该出现），面板也就不问。
  // 先算出「谁活下来了」，下面取数就只取那几张：被裁掉的卡片连一次查询都不该发。
  // 同一个纯函数在 `scopeArtifact` 里还会再跑一次（那里要的是切完的文档本身），
  // 所以「谁活下来」只有一处判据，不存在第二套口径。
  const cut = kind === 'html' ? scopeReportDoc(report, opts.scope) : undefined
  const values = await collectValues(target.projectId, report, cut?.scoped ? cut.kept : undefined)

  if (kind === 'html') {
    // 懒加载：四块运行时合计约 1.2MB（echarts 独占 1.07MB），动态 import 让它们各自成 chunk，
    // 不进主包；预览那边走同一个 loadReportRuntime，只有一处口径
    const runtime = await loadReportRuntime()
    // cube 只在这一面内嵌：它是「发出去的这一份还能筛」的**唯一**根据（方案第六节）
    const cubes = await loadReportCubes(target.reportPath, report)
    // 文档 → 值 → cube 一次切完（**切在生成 HTML 之前**：渲染时过滤会把数据留在文件里）。
    // 没给 `scope`、或给了但一件都没裁掉时，下面这三样就是上面那三样本身，产物逐字节不变。
    const artifact = await scopeArtifact({ doc: report, values, cubes }, opts.scope)
    // 没物化出来的那几份源：它们的卡片在产物里不随筛选变化，这一句就挂在那几张卡片上。
    // 理由由保存时的 sidecar 写在 `dataSources[].frozen` 上，这里只负责把它翻出来。
    const reasons: Record<string, string> = {}
    for (const s of report.dataSources ?? []) if (s.frozen) reasons[s.id] = s.frozen
    let html = snapshotHtml(artifact.doc, artifact.values, runtime, {
      empty: labels.empty,
      ui: labels.ui,
      filters: labels.filters,
      cubes: artifact.cubes,
      frozen: Object.keys(reasons).length ? { label: labels.filters.frozen, reasons } : undefined,
      view: layout,
      // 图型的内置文字（日历的星期/月份名）跟筛选栏那份标签同一个语言——产物上就一处语言来源
      lang: labels.filters.locale,
      // 裁过的产物在页脚留一句「本件为节选」（§7 E1a.3）：收到件的人看到一个只有两页的报表，
      // 会以为自己拿到的就是全部——「他不知道自己少了什么」比「他不知道有权限这回事」更该说。
      // 没裁就不给（`footerHtml` 没内容整块不出），产物与今天逐字节相同。
      footer: artifact.scoped ? labels.scoped : undefined,
      // 水印（§7 E1c.2）：页脚第二行 + 一层平铺 + 一段注释，三处一起（见 `snapshotHtml`）。
      // **与裁份那句共存**：两句都在同一个 `<footer>` 里，头上那句说「这是节选」，
      // 底下那句说「这是给谁的那一份」，谁也不顶谁。
      watermark,
    })
    // 口令（§7 E1b.1）：**最后一步**——把上面拼好的整份产物（正文 + 内嵌 cube + 运行时）加密，
    // 文件里只剩一页引导页，密文之外一个字都不留。裁份与它天然叠着：密文里那份就是裁过的那份，
    // 所以「右键看源码」两样都搜不到。留空 = 不加密（`snapshotHtml` 的产物原样落盘）。
    if (opts.passphrase) html = await sealHtml(html, opts.passphrase, labels.seal)
    // 存出去的是 `.html`，与**项目里那份快照**的后缀是两回事：这份要发给别人、要双击就用浏览器
    // 打开，后缀一换那条就没了。项目里那份快照才是这一族专用后缀（见 `artifactNames`）。
    const dest = await save({ defaultPath: `${base}.html` })
    if (!dest) return false
    await writeText(dest, html)
    return true
  }

  // 长图与打印页上没有筛选器——那是交互件，静态画布上拨不动，两个渲染器本来就不画它。
  // 但它的**格子还占着版面**（卡片按 layout 定位，那一片会空着、看着像坏了），所以两条链
  // 传下去的都是「摘掉筛选器格子并把空行收掉」的那份 doc；HTML 快照不在此列，产物里那条栏
  // 就是它的命根子。doc 原样留着，同一次导出里还要给别的面用。
  const visual = withoutFilterCells(report)

  if (kind === 'png') {
    // 瀑布 = 今天那条路，一张长图；分页 = 每页一张，先选目录再一次性写一套。
    // **单页报表 + 分页也走目录**（出 `<名>-1.png`），不偷偷退回保存框——两种形态两个行为。
    if (layout === 'paged') {
      const canvases = await renderReportPages(visual, values, {
        empty: labels.empty,
        totals: labels.filters.totals,
        subtotal: labels.filters.subtotal,
        compare: labels.filters.compare,
        lang: labels.filters.locale,
        // 水印（§7 E1c.2）：**每一张图都有**——分页出来的每一张都是能单独发出去的一份
        watermark,
      })
      const dir = await open({ directory: true, multiple: false, title: base })
      if (!dir || typeof dir !== 'string') return false
      for (const [i, cv] of canvases.entries()) {
        await writeFileB64(await join(dir, `${base}-${i + 1}.png`), canvasToBase64(cv))
      }
      return true
    }
    const canvas = await renderReportImage(visual, values, {
      empty: labels.empty,
      totals: labels.filters.totals,
      subtotal: labels.filters.subtotal,
      compare: labels.filters.compare,
      lang: labels.filters.locale,
      watermark,
    })
    const dest = await save({ defaultPath: `${base}.png` })
    if (!dest) return false
    await writeFileB64(dest, canvasToBase64(canvas))
    return true
  }

  // 🔴 **PDF 这一支写成显式的 `if`，而不是「上面两支都没命中就都算 PDF」。**
  //
  // 2026-10-14 的缺陷正出在「剩下的都算 PDF」这个形状上：`ReportDesigner` 把 antd 菜单发回来的
  // **key** 原样当成 kind 传了下来（`export-png`，`export-` 前缀从没剥过），上面两个 `===` 都不
  // 成立 ⇒ **任何** kind 都顺着流进 PDF —— 菜单上点「导出长图」和「导出 HTML」，吐出来的都是
  // PDF，而屏幕上没有一句异常（用户是从「长图怎么是 PDF」倒推回来的）。
  // 写成显式分支后这件事在**类型上**也不可能了：下面末尾那句 `const unknown: never` 逼着
  // 每一种 kind 都得有一支，谁新加一种而忘了补，**编译不过**；运行期混进来的非法值则掉到那句
  // `throw` 上，而不是被 PDF 接住。
  // **卡片导出**（2026-10-18）：所有页的卡片各一张 PNG，放进用户选的目录。
  // 不做版本形态选择——卡片图是素材，分页/瀑布与它无关；页脚、水印也不带（不属于某张卡）。
  if (kind === 'cards') {
    const cards = await renderReportCards(visual, values, {
      empty: labels.empty,
      totals: labels.filters.totals,
      subtotal: labels.filters.subtotal,
      compare: labels.filters.compare,
      lang: labels.filters.locale,
    })
    if (!cards.length) return false
    const dir = await open({ directory: true, multiple: false, title: base })
    if (!dir || typeof dir !== 'string') return false
    let n = 0
    for (const card of cards) {
      n += 1
      const name = `${base}-p${card.page}-${String(n).padStart(2, '0')}-${sanitizeFileName(card.name)}.png`
      await writeFileB64(await join(dir, name), canvasToBase64(card.canvas))
    }
    return true
  }

  if (kind === 'pdf') {
    // 图表位图：PDF 要（离屏渲染一次，`printHtml` 把每个图表格换成这张位图）。
    // PNG 那条路在自己内部取图（它要的是 HTMLImageElement 而不是 data URL），上一支已经返回了。
    const chartImages = await renderChartDataUrls(visual, values, labels.filters.locale)

    // PDF：版式与 HTML 快照同源，只把图换成位图；PDF 本身由 WebView2 原生打印生成
    // （矢量文字、可选中、按打印设置自动分页），见 src-tauri/src/print_pdf.rs。
    // 传的是**整张纸的宽**（`contentW + 2×pad`）而不是栅格宽：打印页的 body 带着那圈灰边
    // （= 长图的 `pad`），缩放比要按「灰边 + 内容宽」算，栅格才落回快照的宽度。
    // 第 1 期起这个数从**这份文档那一族**的几何里现算（报表推出来还是 1204，逐位不变）。
    const g = geometryOfDoc(visual)
    const html = printHtml(visual, values, chartImages, {
      empty: labels.empty,
      totals: labels.filters.totals,
      subtotal: labels.filters.subtotal,
      compare: labels.filters.compare,
      layout,
      // 水印（§7 E1c.2）：与快照同一处（`printHtml` 与 `snapshotHtml` 共用 `footerHtml` /
      // `watermarkHtml`），所以 PDF 是跟着好的——PDF 本来就是打印页存出来的
      watermark,
    })
    const dest = await save({ defaultPath: `${base}.pdf` })
    if (!dest) return false
    await printReportPdf(html, dest, g.contentW + g.pad * 2)
    return true
  }

  // 类型上到不了（上面三支把 `ReportExportKind` 收窄成了 `never`）；**运行期到得了** ——
  // 上面那个缺陷就是（传下来的不是联合里的值，类型断言管不着运行期那个字符串）。
  // 宁可炸一句人话，也不要拿一份 PDF 去顶。
  const unknown: never = kind
  throw new Error(`未知的导出格式：${String(unknown)}`)
}