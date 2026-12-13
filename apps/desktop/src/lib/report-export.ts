/** 自包含 HTML 快照（设计稿 §13.4「按需构建、内联 ECharts」）。
 *
 *  快照 = 定义 + 已算出的值（§13.1）。这份 HTML 双击就开、不要账号、不要客户端，也不连网：
 *  运行时（ECharts / Pico / Alpine / Tablesort）、样式、数据、图表 option 全部内联在一个文件里。
 *  要「上传换免登录链接」时，直接把这个字符串发上去就是一份完整的 ReportSnapshot。
 *
 *  **它是报表唯一的渲染器**：应用内预览（ReportPreviewFrame 的 iframe）、导出的 .html、
 *  免登录分享页吃的都是它 —— 三处同源，不再有第二份实现可漂。屏幕上的**设计态**画布还是 React
 *  （为了拖拽/选中/属性面板），那是编辑面不是交付物；两者靠共享 `chartOption` 与主题 token 保持
 *  一致，靠 `report-parity.spec.ts` 守住覆盖。
 *
 *  为什么在 client 侧拼而不是让 sidecar 生成：sidecar 没有 echarts，而报表的图必须与屏幕上
 *  看到的一模一样 —— 所以复用 report-chart.ts 的 chartOption，两边同一份配置算出来。
 *
 *  `runtime` 由调用方 `loadReportRuntime()` 传进来（四个 `?raw` 懒加载 chunk，不进主包）。
 *  这里不做 import，纯函数才能在 node 环境下被测。
 */
import { EMPTY_CELL, PAGE_SIZE_CELL, ROWS_TOTAL_CELL, SEARCH_LABEL_CELL, SEARCH_NONE_LABEL_CELL, SUBTOTAL_LABEL_CELL, TOTALS_LABEL_CELL, WM_ALPHA, WM_ANGLE_DEG, cellHeight, chartDrillMap, chartOption, dayOf, legendAlignOf, tipStyleOf, wmTile, withHoverFmt, type CellValues, type ReportWatermark } from './report-chart'
import {
  CUSTOM_THEME_NAME,
  REPORT_THEMES,
  REPORT_THEME_NAMES,
  extraThemeOfDoc,
  artifactThemeName,
  themeOfDoc,
  type ReportTheme,
} from './report-theme'
import { KPI_BADGE_LIFT, KPI_BAR, KPI_GAP, KPI_TIERS, KPI_TIER_ORDER, SPARK, TABLE_PAGE_SIZE, applyFrozenOffsets, cellBodyHtml, cellRuntimeSource, esc, fillColWidths, headCellDecl, headHtml, headPxOf, headSpecOf, headWithDefault, headWrapHtml, formatsWithDefault } from './report-cell'
import { datasetRuntimeSource, allowMask, bytesToBase64, cubeColumns, cubeDimGrain, cubeDimNames, cubePivotTotalsFor, cubeSubtotalsFor, cubeTotalsFor, detailRows, havingHolds, measureHavingOf, periodShiftMonths, reduceComponent, shiftMonths, sparkSeries, withMeasureFilters, type CubeHeader } from './report-dataset'
import { assertExhaustive, cardStyleOf, cellChromeOf, hasCardShell, styleLookOf } from './report-component-types'
import { COMPARE_LABELS, type CompareLabels } from './report-compare'
import { drillBoxKind, drillDimsFloor, drillIsBoxHow, drillMatchDepth, drillLevelsOf, drillTitlesOf, hasAct, isTailStep, normalizeDrill, visiblePages } from './report-drill'
import { HAVING_OP_GLYPH, MAX_IN_VALUES, filterAlignOf, filterOpOf, filterValignOf, initialFilterState, type FilterValue } from './report-filters'
import { alignOf, boldSegments, isBareText, renderTextVars, textInnerHtml, textRichOf, textVarsInlineSource, textVarsOf, tierOf, valignOf, TEXT_TIERS, TEXT_TIER_ORDER, type ReportTextVars } from './report-text'
import { filterInSource, sourceIdOfComponent } from './report-sources'
import { TIGHT_FILTER_PAD, isDetail, isTightFilter, pageClaimedFilterIds } from './report-design'
import { fitTableHeights } from './report-auto-height'
import { frameIdsOf, headerBandPx, innerRowPitch, panelFrames, renderChainOf, renderLayerOf, PANEL_PADX, PANEL_RADIUS_PX, PANEL_TITLE_LINE, PANEL_TITLE_PX, PANEL_TITLE_RADIUS_PX, type PanelFrame } from './report-panels'
import { ROW_PITCH } from './report-layout'
import { plainText, shadowColorOf } from './report-format'
import { imageAltOf, imageFitOf, imageSrcOf } from './report-picture'
import { ARTIFACT_KINDS, REPORT_THEMES as SHARED_THEMES, type ArtifactFamily } from '@gongweidazi/shared'
import { geometryOfDoc, rowPitchOf, REPORT_G, type PageGeometry } from './artifact-geometry'
import type { DatasetQueryResult, DrillHow, DrillStepAct, HavingOp, ReportAlign, ReportComponent, ReportDoc, ReportFilter, ReportNumberFormat, ReportPage } from './office-client'

/** 文件名清洗：Windows 文件名禁用字符 + 首尾点空格 */
export function sanitizeFileName(name: string, fallback = 'report'): string {
  const out = (name ?? '').replace(/[\\/:*?"<>|]/g, '_').trim().replace(/^[.\s]+|[.\s]+$/g, '')
  return out || fallback
}

/** 产物三件套的文件名（共用一个 stem）：定义 json / 快照 / 物化数据 dataset。
 *
 *  必须按**作者起的名字**命名，不能落成固定的 report.json —— 产物落进同一个会话分组时，
 *  `land()` 对同分组同名走的是「覆盖本体 + 旧版进版本历史」，一个会话里的第二份产物
 *  会把第一份直接覆盖掉。
 *  stem 走 sanitizeFileName，这样导出那条链落到用户挑的位置时与树里这几份同一个 stem。
 *
 *  快照那一件用**这一族专用后缀**（`.rptw` / `.docw` / `.pptw`；报表改后缀之前存下的是
 *  `.rpt` 与更早的 `.html`），后缀取自 shared 的后缀表（`artifact-kinds` 的 `ARTIFACT_KINDS`）
 *  ——**写的那一处**与认的那十几处共用同一个来源，改后缀不会再漏掉谁。键名仍叫 html ——
 *  那是它在三件套里的**角色**，与 `ArtifactKind` 同一个词，不是后缀。用户在自己项目里该看到
 *  「一份报表 / 一份文档」，不是一个网页文件。
 *  **导出的那一份不在此列**：`report-actions.runReportExport` 里那个保存框仍存 `.html`，
 *  发出去、双击就用浏览器打开，这条不能丢。
 *
 *  **family 是必填的、没有缺省**：报表定义不写 `kind` 这个事实，与「这个函数该按报表取名」
 *  是两件事。给了缺省就会有「文档保存时忘了传 → 落成 `.rptw`」这种静默错，
 *  而它的症状（树上多一份同名报表）离出错点很远。调用方手上一定有那份 doc，问 `familyOfDoc`。 */
export function artifactNames(
  family: ArtifactFamily,
  name: string,
  fallback?: string,
): { json: string; html: string; dataset: string } {
  const stem = sanitizeFileName(name, fallback)
  return { json: `${stem}.json`, html: `${stem}.${ARTIFACT_KINDS[family].ext}`, dataset: `${stem}.dataset` }
}

/** JSON → 可安全塞进 <script> 的字面量：把所有 `<` 转义，`</script>` 就不可能提前闭合标签。 */
function jsLiteral(obj: unknown): string {
  return JSON.stringify(obj).replace(/</g, '\\u003c')
}

/** 快照内联的四块运行时资源。
 *
 *  ECharts 1.07MB / Pico 83KB / Alpine 56KB / Tablesort 3KB —— 全是 `?raw` 懒加载后传进来，
 *  **不引 CDN**：快照要断网双击可开，分享页也没有 CSP 可依赖（见 report-export.spec 的自包含断言）。
 *  Pico 只活在这份产物里（它全局吃裸标签，进应用主文档会和 antd 打架）。 */
export interface ReportRuntime {
  echarts: string
  pico: string
  alpine: string
  tablesort: string
}

/** 懒加载四块运行时资源（各自成 chunk，不进启动包）。导出与预览都走这里，只有一处口径。 */
export async function loadReportRuntime(): Promise<ReportRuntime> {
  const [echarts, pico, alpine, tablesort] = await Promise.all([
    import('echarts/dist/echarts.min.js?raw'),
    import('../assets/pico.min.css?raw'),
    import('alpinejs/dist/cdn.min.js?raw'),
    import('tablesort/dist/tablesort.min.js?raw'),
  ])
  return {
    echarts: echarts.default,
    pico: pico.default,
    alpine: alpine.default,
    tablesort: tablesort.default,
  }
}

/** 图表单元格的画法由调用方注入：快照给「空 div + 内联 echarts 现场画」，打印页给「data: 位图」。
 *  其余分支（text/kpi/table/无数据降级）两条路径共用，保证打印页与快照排版同源。
 *  `result` **可选**：两个实现都不读它（屏幕那份只造容器、位图那份按组件 id 查图），而容器里的
 *  视图壳是**拿空值渲染**的（§6.1 的延迟预算）——那一趟没有 result 可给。
 *  `row` 是**这一格所在那一层**的行距：只有造容器那一支读它（高度写死在容器上），
 *  缺省是页那根 `ROW_PITCH`。 */
type ChartRenderer = (comp: ReportComponent, result?: DatasetQueryResult, row?: number) => string

/** 画**一格**要带的东西。位置参数已经排到十个，再加就没法读了，所以在 `componentHtml` 这一层
 *  收成一个对象——`pageHtml` 只是原样往下传。 */
interface CardOpts {
  renderChart: ChartRenderer
  /** 连列都没有时那句（这张卡片没数据源 / 查不出来） */
  empty: string
  /** 有列、但一行不剩时那句（见 `ReportFilterLabels.noMatch`） */
  noMatch: string
  /** 合计行首格那句（见 `ReportFilterLabels.totals`）。只有 table 读它 */
  totalsLabel: string
  /** 分组小计行首格那句**模板**（见 `ReportFilterLabels.subtotal`）。只有 table 读它 */
  subtotalLabel: string
  /** 对比卡那四个表头（见 `ReportFilterLabels.compare`）。只有 compare 读它 */
  compareLabels: CompareLabels
  /** 表内搜索框的占位文案（见 `ReportFilterLabels.search`）。只有开了 `table.search` 的表读它 */
  searchLabel: string
  /** 表内搜索零匹配时那句（见 `ReportFilterLabels.searchNone`）。同一批表读它 */
  searchNoneLabel: string
  /** **整份报表的卡片头对齐默认**（`report.headAlign`，2026-10-14）。缺省 `left`。
   *  单卡写了自己的 `head.align` 就听它的 —— 见 `headWithDefault` 与 `report.headAlign` 那段。 */
  headAlign?: ReportAlign
  /** **数值列的报表级默认格式**（`report.numberFormats`，2026-10-16）。单卡那条写了哪一位就压哪一位，
   *  其余从这一份补 —— 见 `formatsWithDefault`。留空 = 一个字节都不动。 */
  numberFormats?: ReportNumberFormat[]

  /** 分页条上那句条数的**模板**（见 `ReportFilterLabels.rowsTotal`）。只有长到要分页的表读它 */
  rowsTotalLabel: string
  /** 分页条上「每页几行」那句的模板（见 `ReportFilterLabels.pageSize`）。只有长到要分页的表读它 */
  pageSizeLabel: string
  theme: ReportTheme
  interactive: boolean
  vars: ReportTextVars
  /** 这一格所属的源没能物化时，角上那句话（`label` 显字、`note` 悬停给理由）。 */
  frozenOf?: (comp: ReportComponent) => { label: string; note: string } | undefined
  /** 筛选器格子要的东西：文档级那份 `filters`（组件只管摆在哪儿，配置是文档级的）、
   *  各份 cube（选项表的来源）、以及那几个词。**只有 `filter` 这一个类型读它**，
   *  而 `ReportFilterBar` 在 React 那边拿的正是同一个三元组——两面同源的那一处。
   *  没有筛选器的文档这一格不出（见 `componentHtml`），所以缺省不给也不影响别的类型。
   *
   *  **`filters` 是整份文档的那一份**，两个落点都从它出发（2026-09-25 窗口标题栏筛选器）：
   *  - **窗口标题栏**按 `panel.filters` 里的 id 在这份清单上取（见 `panelHeadBarHtml`）；
   *  - **页面级的筛选器格子**画**全部**（见 `componentHtml` 的 `'filter'` 那一支）。
   *
   *  **格子不再把「被窗口列上的」撤下来**（2026-09-27 用户拍板：「一律都画，仍然要分窗口级」）。
   *  从前那一刀是判据 3（「同一颗控件在页面顶上和窗口标题栏上各来一份，读者会以为它们管两件事」），
   *  撤掉之后两处**都画、值共用一份**（运行时按 `[data-filter]` 的宿主逐个回写，见 `syncBar`），
   *  而**作用域不变**：被窗口列上的仍然只作用于那个窗口的子树（`panelScopesOf` 那张表一个字没改）。
   *  ⇒ **两处都摆着时，页面顶上那颗控件只拨得动那个窗口里的卡**——这是这条口径的已知代价，
   *  作者要的就是它（「仍然要分窗口级」）。 */
  filter?: {
    /** 整份文档的 `filters`（两个落点共用这一份，各自再按需要取子集）。 */
    filters: readonly ReportFilter[]
    cubes: readonly ReportCubeEmbed[]
    labels: ReportFilterLabels
  }
}

/** 容器那个落点的后缀（`docs/REPORT-DRILL-VIEWS-PLAN.md` §6.1）。两处同值：这里是生成期那一位
 *  （视图壳按它写 `data-cell`），内联段里是 `DSLOT`（运行时按它查 DOM、charts / options / MAPS /
 *  COMPS 四张表）。**改一处就得改另一处**，所以内联段那边是插值进来的，不是各写各的字面量。 */
export const BOX_SLOT = '@box'

/** **图那一格容器的高**（px）：格子高扣掉卡片内边距（那 40），再扣掉**卡片头**占掉的那一截。
 *
 *  🔴 **头那一截非在这儿扣不可**：图容器是**定高**的（别的正文靠 `height:100%` 跟着 `.cbody`
 *  走，它不行）——不扣就是头把图顶出卡片，底下那行刻度被 `.cell{overflow:hidden}` 裁掉一截，
 *  而「差了几像素」这种账没人会去代码里查。三个出口（快照正文 / 视图壳 / 打印页那张位图）
 *  都从这一处取数，各写一份必然漂。
 *  没有头 ⇒ `headPxOf` 给 0，这个式子与从前的 `cellHeight(h) - 40` **逐字相同**（基线判据钉着）。 */
function chartBoxPx(comp: ReportComponent, row?: number): number {
  return cellHeight(comp.layout.h, row) - 40 - headPxOf(comp)
}

function componentHtml(
  comp: ReportComponent,
  result: CellValues | undefined,
  opts: CardOpts,
  /** 落点后缀（画布 `''` / 容器 `BOX_SLOT`）。**缺省 `''` 时输出与从前逐字节相同**——
   *  这条有判据 3′ 那套基线钉着（`report-export.spec.ts`）。 */
  slot = '',
  /** **这一格所在那一层**的行距（含 gap）：页那一层是 `ROW_PITCH`，窗口里是
   *  `report-panels.panelInnerRowPitch` 算出来的那个数。只有**图那一支**读它（那是生成期
   *  唯一按行数算出来的高度）；卡片自己的高矮由 CSS 栅格的行刻度给，不用这儿算。 */
  row: number = ROW_PITCH,
  /** **窄屏单列堆叠时这一格的阅读序**（§22.8）。缺省 `undefined` 时一个字节都不多写
   *  ——视图壳那条路（下钻容器里那份）不传它，那儿的卡按 DOM 序流。见 `narrowOrderOf`。 */
  order?: number,
): string {
  const { renderChart, empty, noMatch, totalsLabel, subtotalLabel, compareLabels, searchLabel, searchNoneLabel, rowsTotalLabel, pageSizeLabel, theme, interactive, vars } = opts
  // 🔴 **卡片头那一档也会改这一格自己**（2026-10-14）：有头时它得变成一只 flex 列，
  //    正文那一层（`headWrapHtml` 给的 `.cbody`）才吃得到「头下面剩下的高」——详见那边。
  //    没有头 ⇒ `headCellDecl` 给空串，这一句与从前的字面量**逐字节相同**。
  // 「适应内容」的卡片**填满整格**（格数已按内容+内边距算好）：盒子不写 height，交给栅格
  // 拉伸；表格自己 `height:100%` 把取整多出来的几像素摊进行高——上下内边距与别的卡一样。
  const style = `grid-column:${comp.layout.x + 1}/span ${comp.layout.w};grid-row:${comp.layout.y + 1}/span ${comp.layout.h}${narrowOrderDecl(order)}${headCellDecl(comp)}`
  // 文本支的类名里带上档位与对齐，样式全在 `baseCss` 的 `.cell.t-*` / `.cell.a-*` 那几条里。
  // **不新造一个 `bare` 类**：只有裸文本才挂现成的 `text`（`.cell.text` 那条正管着透明无边框），
  // 带壳的那支就是一只普通 `.cell`，一条老规则都不用动。
  // 筛选器格子多一个 `fcell`：它里面装的就是那条 `.fbar`（自带一套一模一样的壳），外面那层
  // `.cell` 的壳要去掉，否则双描边 + 多一圈内边距（见 `baseCss` 那条 `.cell.fcell`）。
  const cls =
    comp.type === 'text'
      ? `cell${isBareText(comp) ? ' text' : ''} t-${tierOf(comp)} a-${alignOf(comp)} v-${valignOf(comp)}`
      : comp.type === 'filter'
        ? // 筛选器格子：`a-*` / `v-*` 与文本支同一套类名，只是这边那两个类在 CSS 里管的是
          // `justify-content` / `align-content`（排版那排控件），不是 `text-align`。见 `baseCss`。
          // `tight` 只在**一行高**时挂：那一档格子被挤扁到装不下一排控件，内边距要收窄（见
          // `report-design.TIGHT_FILTER_PAD`）。判据与设计器共用，免得两面各挤各的。
          `cell fcell a-${filterAlignOf(comp)} v-${filterValignOf(comp)}${isTightFilter(comp, comp.layout) ? ' tight' : ''}`
        : comp.type === 'image'
          ? // 图片格子：`icell` 把 `.cell` 那圈白底/描边/内边距全抹平（图自己就是这一格的边，
            // 与筛选器格子同样的理由，见 `baseCss` 那条）。`fit` 不写进类名——它是**style**，
            // 写死在 `<img>` 上，见下面那一支。
            'cell icell'
          : // 版式件（分隔线 / 标题条 / 空白占位，2026-10-13）：`ncell` 同样把壳抹平。判据读的是
            // 登记表那一格 `shell`（`hasCardShell`），**不是在这里再列一遍类型名**——列一遍就是
            // 第四份「谁是版式件」，加第四种版式件时必漏一处。
            // 图片、筛选器、裸文本都在上面几支里分派掉了，所以落到这里还能是 `false` 的只剩版式件。
            hasCardShell(comp) ? 'cell' : 'cell ncell'
  // 卡片那圈壳的两颗开关（`component.fill` / `component.border`，2026-09-25）：**类挂上就是不画**
  // ——与窗口那条（`.pnl.noborder`）同一套做法。四个画法共用 `cellChromeOf`
  // 这一份判据（见它那段注释）。
  const chrome = cellChromeOf(comp)
  const cellCls = `${cls}${chrome.border ? '' : ' noborder'}${chrome.fill ? '' : ' nofill'}`
  let inner: string
  // 🔴 **卡片头的那两段**（2026-10-14）：**走 `cellBodyHtml` 的那些型**（kpi/table/compare ＋ 那七种）
  //    由它自己拼头；而 **`text` / `image` / `chart` 三型压根不进 `cellBodyHtml`**（一个走插值、
  //    一个走 `<img>`、一个的容器由调用方给）——它们从前**一个头都没画**，用户 2026-10-14 报的
  //    「添加了标题，预览不显示」就是这一格（面板上写着大标题、画布上有、预览里没有）。
  //    这三支现在各自调同一个 `headWrapHtml`，于是头的字形/对齐/占高四个面只有一份。
  //    `headWithDefault` 照旧先跑：报表级那档对齐要落到这一件上（单卡自己写了就听它的）。
  /** **渲染时那一份**：报表级那两档默认落到这一件上 ——**卡片头对齐**（`report.headAlign`，2026-10-14）
   *  与**数值列格式**（`report.numberFormats`，2026-10-16 用户：「画布上的元件都只显示数据，
   *  没有单位的」）。两个派生都是**落到副本上、定义不动**，没配就原样返回同一个对象
   *  （于是没配这一档的文档，产物字节与从前逐字相同）。
   *  ⚠️ 下面 **`renderChart` 也要吃这一份**：图的轴名是「名称(单位)」拼出来的，单位正来自
   *  `numberFormats` —— 只把 `cellBodyHtml` 那一支换掉，症状是「卡片上有单位、图轴上没有」。 */
  const shown = formatsWithDefault(headWithDefault(comp, opts.headAlign ?? 'left'), opts.numberFormats)
  const withHead = (body: string) => headWrapHtml(shown, body)
  switch (comp.type) {
    case 'text':
      // 整格正文（插值 → 转义 → 换行/段落）与产物运行时那次重画**同一句实现**：见 `textInnerHtml`。
      // `rich` 那一档（§22.6）由 `textRichOf` 一处判：三个面各写一遍 `textStyle?.rich` 的话，
      // 「面板上勾了、这里有面没跟上」只会出现在其中一面上。
      inner = withHead(textInnerHtml(comp.text ?? '', vars, textRichOf(comp)))
      break
    case 'kpi':
    case 'table':
    case 'compare':
      // 卡片头那一档：**先把报表级默认落到这一件上**再渲染（`headWithDefault` 返回派生副本，定义不动）
      inner = cellBodyHtml(shown, result, empty, noMatch, theme, interactive, totalsLabel, subtotalLabel, compareLabels, searchLabel, searchNoneLabel, undefined, rowsTotalLabel, pageSizeLabel)
      break
    // 2026-10-13 那七种（第一百三十一轮）：正文**全在 `cellBodyHtml` 那一处**。
    // 摆到这一支而不是在这儿各写一段，是因为产物运行时那次重画走的正是 `cellBodyHtml`
    // （`paintInto`）——在这里另写一份就是「生成期画一份、重画时画另一份」，
    // 而两份漂了的症状是**拨一下筛选那一格变了个样子**，最难认的一种。
    // `chart_table` 图那半的容器也由 `cellBodyHtml` 给（`data-chart` 就在那儿），
    // 所以这里连 `slot` 都不用管——它自己拼的是 `comp.id`，与下面 `case 'chart'` 那条同源。
    case 'divider':
    case 'heading':
    case 'spacer':
    case 'progress':
    case 'rank':
    case 'metric_group':
    case 'chart_table':
      // 末位那个 `slot` 只有 `chart_table` 读（容器上那个键要带落点后缀），见它的说明。
      inner = cellBodyHtml(shown, result, empty, noMatch, theme, interactive, totalsLabel, subtotalLabel, compareLabels, searchLabel, searchNoneLabel, undefined, rowsTotalLabel, pageSizeLabel, slot)
      break
    case 'chart':
      // 带 `slot` = 这一格是**运行时的落点**（容器里的视图，§6.1）：图容器必须在壳里就造好——
      // 运行时按 `[data-chart="键"]` 找它，找不到就整张不画（第二拍算出来的 option 没地方落）。
      // 缺省那两支（画布 / 打印）一个字不改：没有行就画占位文案，不画空图。
      // ⚠️ 图容器的**高**要按 `headPxOf` 扣掉头那一截（见 `chartBoxHeight`），否则头把它顶出卡片。
      inner = withHead(result?.rows?.length || slot
        ? renderChart(shown, result, row)
        : `<div class="muted">${esc(result?.columns?.length ? noMatch : empty)}</div>`)
      break
    case 'image': {
      // 图片块：`src` 是定义里那串 data URI。**认不出的（路径 / 外链 / 空）整格不出**——
      // 判据在 `report-picture.imageSrcOf` 一处，于是「产物里凡 `<img>` 的 `src` 都是 `data:`」
      // 是构造上成立的（`report-export.spec.ts` 那条钉子照它钉）。
      // `fit` 交给 CSS 的 `object-fit`（与长图 canvas 那套 `imagePlacement` 逐档同义）。
      const src = imageSrcOf(comp)
      if (!src) return ''
      // `alt` 恒写（哪怕是空串）：读屏与分享页靠它，而 `<img>` 少写 alt 是「未知」，与「没有替代
      // 文字」在两处语义里不一样（后者才该是空的）。**不写 `loading="lazy"`**：产物是拿来打印/转
      // PDF 的，懒加载会让打印那一趟抓不到图。
      // ⚠️ **图片块是 `headWrapHtml` 的例外**：那张 `img` 必须留在这一格的**直接子代**上
      //    （`.cell.icell > .img` 是直接子代选择器，而 baseCss 那一条**改不得** —— 它是产物字节的
      //    一部分，老定义的基线判据钉着整份字节）。所以这里走「头照画、图自己顶上去」：
      //    那一格照旧是 flex 列（`headCellDecl`），`flex:1 1 auto` 让图吃掉头下面剩下的高，
      //    `height:auto` 把类里那条 `height:100%` 顶掉（不顶的话图仍是整格高、底下被裁）。
      //    没有头 ⇒ 一个字节都不多写（还是从前的 `style="object-fit:…"`）。
      inner = headSpecOf(shown)
        ? headHtml(shown) + `<img class="img" src="${src}" alt="${esc(imageAltOf(comp))}" style="object-fit:${imageFitOf(comp)};flex:1 1 auto;min-height:0;height:auto">`
        : `<img class="img" src="${src}" alt="${esc(imageAltOf(comp))}" style="object-fit:${imageFitOf(comp)}">`
      break
    }
    case 'filter': {
      // 筛选器格子：**筛选栏在产物里两条落点之一**（另一条是窗口标题栏，见 `panel.filters`）。
      // 它长在栅格里、位置由作者摆，控的是**文档级**的 `filters`，所以多页各放一个时每格画的是
      // 同一排控件、绑的也是同一份选择（runtime 按 `[data-filter]` 找宿主，与位置无关）。
      // **画的是整份清单**：被窗口标题栏列上的那几条**照画不误**（2026-09-27 用户拍板
      // 「一律都画，仍然要分窗口级」），只是拨它时只拨得动那个窗口的子树（作用域见 `panelScopesOf`）。
      const bar = opts.filter
        ? filterBarHtml(opts.filter.filters, opts.filter.cubes, opts.filter.labels)
        : ''
      // 一条筛选器都没有、或一条都解析不出 → **整格不出**。产物是给读者的：一只空盒子看起来像坏了，
      // 而「去右栏加一条」这句话对读者没有意义（那句只长在设计器的格子里，见 ReportFilterBar）。
      if (!bar) return ''
      inner = bar
      break
    }
    case 'panel':
      // 窗口**不是一个格子**：它由 `panelHtml` 单独画（`pageHtml` 把框排在格子前面），这里整格
      // 不出。不返回 '' 的话，窗口上会再叠一只空 `.cell` 盒子（有底、有边），把刚画好的框糊掉
      // ——而它与筛选器/图片那两支不同，**它自己是有 `layout` 的**，走不到任何「没坐标就不画」的豁免。
      return ''
    default:
      // 穷尽守卫：新增组件类型时这里当场编译不过（见 `report-component-types.ts` 的说明）。
      // 运行时真碰上一个不认识的类型（将来的 / 回滚后的定义）仍按从前的样子画一格空地。
      assertExhaustive(comp.type)
      inner = ''
  }
  // 这一份源没能物化，所以这张卡片**不随筛选变化**。挂一句角标说清楚：不挂的话，读者拨完筛选
  // 看见这一格纹丝不动，会当成筛选器坏了（设计器左栏那条源上挂的是同一句话）。
  // 配色只用主题里现成的两格，不新造颜色——「主题只换颜色」那条约束照样守着。
  const frozen = opts.frozenOf?.(comp)
  const tag = frozen
    ? `<div class="cfrozen" title="${esc(frozen.note)}" style="margin-bottom:6px;padding:2px 6px;border-radius:4px;font-size:11px;background:${theme.page.headBg};color:${theme.page.muted}">${esc(frozen.label)}</div>`
    : ''
  // `data-cell` 是产物 runtime 换筛选后**就地重画这一格**的把手（见 `runtimeJs` 的 `redraw`）：
  // 只有卡片正文会变，页名、栅格位、文本块的插值都不随筛选动，所以不必整段重建正文。
  // **后缀分落点**（§6.1）：容器里那份是 `<id>@box`，于是「画布上的同一张卡」与「容器里的它」
  // 在 DOM 与四张表里都分得开——两个落点共用一张表，键就必须分得开。
  return `<div class="${cellCls}" data-cell="${esc(comp.id + slot)}" style="${style}">${tag}${inner}</div>`
}

/** 产物顶部工具条上的几个词。产物不发 i18n，所以在生成时注进来——与 `footer` / `empty` 同一条口径。 */
export interface ReportToolbarLabels {
  /** 工具条上各套主题的名字（顺序即展示顺序，见 `REPORT_THEME_NAMES`）。读者在产物里换的就是它。
   *  **多出来的那一项 `custom`（C4）只在真有自定义主题时才进产物**——这份表是原样烘进去的
   *  （见 `themeLabelsOf`），无条件带着它等于每个产物都多几十字节，而哪一份都读不到它。 */
  themes: Record<string, string>
  /** 那颗主题按钮的悬停/无障碍名（按钮上印的是当前这套的名字） */
  themeMenu: string
  /** 全屏按钮的常态文案 */
  fullscreen: string
  /** 全屏之后按钮切成它 */
  exitFullscreen: string
  /** 「一次一页」那一格 */
  paged: string
  /** 「全篇连排」那一格 */
  flow: string
  /** **那颗「打印」键**（C1a）。按下去就是 `window.print()`。
   *
   *  🔴 **2026-10-18 起产物这条路不再传它**（用户口径：「irt 产物中不要有打印按钮」）——
   *  产物打开后读者要打印就自己 Ctrl+P。这个字段与 `barHtml` 那一支**只作为能力留着**，
   *  将来哪个面明确要这颗键时才传；`reportArtifactLabels()` 现在不注它。
   *
   *  预览 iframe 里本来就不能给：那边是 `sandbox="allow-scripts"`，不含 `allow-modals`，
   *  而规范把 `print()` 归在那一族里（沙箱挡模态对话框时它**静默不做**）。给了就是一个按下去
   *  什么都没有的键：比没有更像坏了。
   *
   *  纸上不会有它：打印页（`printHtml`）根本不渲染这条工具条，而快照被 Ctrl+P 直接打印时
   *  整条 `.bar` 被 `baseCss` 那条 `@media print` 收掉（见 `barHtml` 那一处的注释）。 */
  print?: string
  /** **类型名 → 已本地化的名字**（`ai.report.design.palette.*` / `ai.report.design.chart.*`，
   *  左右两份 i18n 都活在设计器里）。产物里这一份只有一个用途：抽屉里成员块的小标题（§4）——
   *  组件没有标题字段，那几块靠「类型名 + 维度 → 指标」认人，而 41 个类型名整张表不该进每一个产物，
   *  所以运行时只烘**真被 `members` 引用到**的那几个（`drillTitlesOf`）。
   *
   *  **放在工具条文案这一族里**：它是同一种东西（产物不发 i18n，生成时注进去），
   *  而且四个调用点已经人手一份 `reportToolbarLabels()`——放这儿就一处都不用改。
   *  缺省（老调用方没给）时那几块**不画小标题**，而不是画一个类型标识符上去。 */
  types?: Record<string, string>
}

/** 调用方没注文案时兜底的几个词（快照里其余硬编码文案同语言：分页条的 `‹ ›`、`1 / 1`）。
 *  `types` **刻意不给兜底表**：它是 52 个名字的一整张表，而这一份只在「调用方一个字都没注」
 *  的路径上生效（node 下直接调用）——那里本来也没有抽屉可看。给了反而让「没注」与「注了」
 *  看起来一样。
 *  `print` 同样**刻意不给**，理由却是另一条：它不是「没注时的兜底」，而是「这个面该不该有
 *  那颗键」（见 `ReportToolbarLabels.print`）。兜底表里有它就成了「没注也有」——恰恰是要避免的
 *  那一头（预览 iframe 里按不动）。
 *
 *  `themes.custom` 这一项（C4）**在这一份里、但不进产物**：它是 node 下直接调用时的兜底词，
 *  真正烘进 `THEME_LABELS` 的那一份由 `themeLabelsOf` 现拼——**没有自定义主题时那一个键不出现**。 */
const TOOLBAR_LABELS: ReportToolbarLabels = {
  // 名字与顺序都跟着 `report-theme.ts` 的 `REPORT_THEME_NAMES`（一行 = 一族）。**这份是产物
  //  那条路**：产物不发 i18n 运行时，中文环境下这一份漏了谁，产物工具条上就印出 `fresh`
  //  这样的键名——而面板上一切正常，所以 `report-theme.spec.ts` 那一条是按**文本**扫这里的。
  themes: {
    business: '商务', vivid: '鲜明', muted: '素雅', pastel: '粉彩',
    paper: '纸白', inkwash: '写意', ink: '墨玉',
    glacier: '冰蓝', sky: '天青', lake: '湖蓝', sea: '海蓝',
    azure: '蔚蓝', indigo: '靛青', navy: '藏青',
    celadon: '青瓷', billow: '碧波',
    mint: '薄荷', fresh: '清新', peacock: '孔雀', deepgreen: '墨绿',
    bamboo: '竹青', olive: '橄榄', sage: '艾绿', lime: '柠檬',
    turmeric: '姜黄', champagne: '香槟', khaki: '卡其',
    apricot: '杏黄', warm: '暖阳', oat: '燕麦', camel: '驼色',
    latte: '奶咖', cocoa: '可可',
    dousha: '豆沙', pomegranate: '石榴', wine: '酒红', rose: '绯樱',
    rosegold: '玫瑰', coral: '珊瑚', peach: '蜜桃', magenta: '梅红', rouge: '胭脂',
    violetblue: '青莲', violet: '紫藤', grape: '葡萄', lilac: '丁香',
    mulberry: '绛紫', lotus: '藕荷',
    forest: '松林', abyss: '深海', screen: '夜幕', midnight: '午夜', starry: '星空',
    nocturne: '夜紫', ember: '余烬', ingot: '暗金',
    graphite: '石墨', obsidian: '玄墨', dusk: '暮色',
    // 2026-10-17：irt 的主题与 AI 画廊同一份（96 套），兜底词同样从共享表现取
    ...Object.fromEntries(SHARED_THEMES.map((t) => [t.id, t.name])),
    custom: '自定义',
  },
  themeMenu: '主题',
  fullscreen: '全屏',
  exitFullscreen: '退出全屏',
  paged: '分页',
  flow: '瀑布',
}

/** 调用方没注 `noMatch` 时的兜底（「有列、但筛完一行不剩」，见 `ReportFilterLabels.noMatch`）。
 *  与 `EMPTY_CELL` 那条口径相同：正常路径由调用方传 i18n 译文，这里只管 node 下直接调用。 */
export const NO_MATCH_CELL = '无匹配数据'

/** 多页报表的页签栏。Pico 没有页签组件，**不为它再引第二个库**：状态交给 Alpine
 *  （见 `snapshotHtml` 的 x-data），选中态就是我们自己的 `[aria-selected]` 规则。
 *  单页报表不出这个栏——没有选择的地方不该有控件。
 *
 *  **两种形态都出**：瀑布态下这排按钮改成「翻到那一页」——点了滚过去（`go`），
 *  与设计态画布那颗页签同一个行为（见 ReportDesigner 的 `scrollIntoView`）。
 *  从前瀑布态把它整个藏掉，理由是「全篇连排，没有当前页可选」；可读者正在一条长滚动里
 *  翻，恰恰最需要一根能直接跳过去的目录。
 *  不加 `x-cloak` 兜底——接管前那一帧本来就长成「只显示第一页」的分页样子（其余页正被
 *  x-cloak 藏着），页签跟着一起露反而是自洽的；藏起来倒会闪一下「没页签的分页报表」。 */
function tabsHtml(pages: ReportDoc['pages']): string {
  const btns = pages
    .map(
      (p) =>
        `<button type="button" class="tab" data-tab="${esc(p.id)}" role="tab"` +
        ` @click="go('${esc(p.id)}')" :aria-selected="tab==='${esc(p.id)}' ? 'true' : 'false'"` +
        `>${esc(p.title || p.id)}</button>`,
    )
    .join('')
  return `<nav class="tabs" role="tablist">${btns}</nav>`
}

/** 产物自带的顶部工具条：左起报表名 → 页签轨道 →（右）显示模式、全屏。
 *
 *  它长在 `#report-inner` **里面**——页签是从 pages 推出来的，页增删改名后必须跟着换一份，
 *  放进外层那个稳定的父节点（见 `snapshotHtml`）会当场发霉。身份（`tab` / `flow`）却归外层持有，
 *  所以这里只写「点了给谁赋值」，自己不存任何状态。
 *
 *  单页报表不出页签也不出显示模式（无从选起），工具条只剩报表名与全屏——那份产物单独打开时
 *  也仍然有全屏可按。 */
function barHtml(
  title: string,
  pages: ReportDoc['pages'],
  tabbed: boolean,
  ui: ReportToolbarLabels,
  /** 产物里读者能拨的那两颗。**缺省整排不出**——打印页没有运行时，一排点了没反应的按钮
   *  比没有更像坏了；作者把它们锁上时同理（lock = 不出那颗控件，读者改不了）。 */
  reader?: { themeName: string; theme: boolean; view: boolean },
): string {
  // 静态那个 aria-pressed 是给 Alpine 接管前那一帧兜底的：接管后由 :aria-pressed 覆盖。
  // **不给这只壳挂 role="group"**：Pico 把 `[role=group]` 当成表单按钮组接管（`width:100%` +
  // 子项 `flex:1 1 auto`），两格会被撑到 83px 一颗，把右端那颗全屏挤出工具条。
  // 两格的组语义由相邻 + aria-pressed 表达，不值得为它跟 Pico 的样式打架。
  const seg = tabbed && reader?.view !== false
    ? `<div class="seg">` +
      `<button type="button" aria-pressed="true" @click="flow = false" :aria-pressed="flow ? 'false' : 'true'">${esc(ui.paged)}</button>` +
      `<button type="button" aria-pressed="false" @click="flow = true" :aria-pressed="flow ? 'true' : 'false'">${esc(ui.flow)}</button>` +
      `</div>`
    : ''
  // 主题那一排：四颗按钮，当前那套带 aria-pressed。**运行时在旁边那段脚本里换**（换个属性 +
  // 重画一遍就够，见 `themeRuntimeJs`），这里只管把四颗和它们当前的状态画出来。
  // 与「分页 / 瀑布」同一只 `.seg` 壳：都是「一组里选一个」，长成一样才读得出是同一类控件。
  const themeBtn = reader?.theme && reader.themeName
    ? `<button type="button" class="fs" data-theme-pick-open aria-haspopup="listbox" title="${esc(ui.themeMenu ?? '主题')}">` +
      // 图标照搬 antd 的 `BgColorsOutlined`（设计器那颗主题下拉用的正是它）——**原始 path 内联**，
      // 不照着印象重画：产物不能引图标库，但「两边是同一颗按钮」这件事值得照抄。
      // 填色走 currentColor（深色主题自动变浅）；viewBox 用它自己的，显示尺寸交给 width/height。
      `<svg viewBox="64 64 896 896" width="13" height="13" aria-hidden="true" focusable="false">` +
      `<path fill="currentColor" d="M766.4 744.3c43.7 0 79.4-36.2 79.4-80.5 0-53.5-79.4-140.8-79.4-140.8S687 610.3 687 663.8c0 44.3 35.7 80.5 79.4 80.5zm-377.1-44.1c7.1 7.1 18.6 7.1 25.6 0l256.1-256c7.1-7.1 7.1-18.6 0-25.6l-256-256c-.6-.6-1.3-1.2-2-1.7l-78.2-78.2a9.11 9.11 0 00-12.8 0l-48 48a9.11 9.11 0 000 12.8l67.2 67.2-207.8 207.9c-7.1 7.1-7.1 18.6 0 25.6l255.9 256zm12.9-448.6l178.9 178.9H223.4l178.8-178.9zM904 816H120c-4.4 0-8 3.6-8 8v80c0 4.4 3.6 8 8 8h784c4.4 0 8-3.6 8-8v-80c0-4.4-3.6-8-8-8z"/>` +
      `</svg><span data-theme-label>${esc(ui.themes?.[reader.themeName] ?? reader.themeName)}</span></button>`
    : ''
  // 两层：外面那只 `.bar` 是**吸顶的衬底**（上下留白与页面底色都是它自己的，见 baseCss），
  // 里面这只才是卡片本身。留白必须在卡片外沿之外，才可能在吸顶时还看得见。
  //
  // 第三层是**面包屑栏**（§6.1）：它只有一行、且在「深度 > 0」时才出现，所以这里只放一只
  // 空壳（`hidden`），内容整段由 runtime 填。**没有阶梯的报表连壳都不出**——判据就在正文里，
  // 不必再多一个入参；壳留着也不用（没有任何一次点击能让它露出来）。
  // 走 `drillLevelsOf` 而不是直接读 `drill.levels`：真源是步骤表，老定义（`levels`）只是读侧
  // 兼容的一种形状，直接读它会让「步骤表的报表不出面包屑」这种错漏在产物里。
  const drillable = pages.some((p) => (p.components ?? []).some((c) => drillLevelsOf(c).length > 0))
  // **联动收窄条**（T10）与它同款：只要这份报表里有**一张卡**声明了「当筛选器用」，就出一只空壳
  // （`hidden`），内容由 runtime 填。判据读的是「哪一档配成了当筛选器」而**不是**「有没有阶梯」
  // ——一张没有阶梯的表照样能当筛选器，而一张有阶梯的卡也可能仍是下钻的发起者（`'drill'` 那一档）。
  // **2026-09-25 起逐级那份也算**（`hasAct`）：配在某一级上的 `act: 'narrow'` 与卡片级那个
  // `onClick` 出的是同一只壳——漏了它，读者压着的那条条件就没有地方显示、也没有地方清掉。
  const narrowable = pages.some((p) => (p.components ?? []).some((c) => hasAct(c, 'narrow')))
  // **跳转参数条**（D2.4）与它共用那一只壳：一条跳转参数也是「读者压着的条件」，而读者该在
  // **一个**地方看见它们全部——两条栏并排摆着，读者要先猜「我这一下算哪一种」才能去找，
  // 而那个猜法没有任何东西教过他。壳里填什么由 runtime 逐行决定（见 `updateNarrowBar`）。
  // 逐级那份同样要算（`hasAct` 里 `'jump'` 那一支照看卡片级的 `jump`）。
  const jumpable = pages.some((p) => (p.components ?? []).some((c) => hasAct(c, 'jump')))
  return (
    `<header class="bar"><div class="bar-in">` +
    (title ? `<span class="doc-title" title="${esc(title)}">${esc(title)}</span>` : '') +
    // 页签**只列可见页**：视图不进正文，页签上多一枚点过去就是一片空白（§8 第 2 条）。
    // 而上面那句 `drillable` 照旧看**全部**页——它是「要不要出面包屑那条空壳」，
    // 视图里的卡片照样会下钻，那一条也得在。
    (tabbed ? tabsHtml(visiblePages(pages)) : '') +
    `<div class="bar-right">${seg}${themeBtn}` +
    // **那颗打印键**（C1a）：`window.print()`。
    // 只有调用方明确传了这个词才出（见 `ReportToolbarLabels.print`）；**产物与预览都不传**
    // （2026-10-18 用户口径：「irt 产物中不要有打印按钮」）。
    //
    // **纸上不会有它**，两条路都查过：①打印页（`printHtml`）根本不渲染这条工具条；
    //  ②快照被 Ctrl+P 直接打印时，`baseCss` 那条 `@media print { .bar { display: none } }`
    //   收的是**整条** `.bar`（不是逐颗按钮），所以这颗键跟着一起收，不必为它单写一条规则。
    //   ——对照着看：**写进表体标记里**的键没有 `.bar` 这个祖先可依，那种就得单补一条
    //   `@media print` 去藏它；工具条上这几颗不必。
    // 图标与全屏那颗同款内联 SVG（产物不引图标库）：一台打印机的轮廓，笔画参数照抄上面那颗，
    // 两颗挨着才像一家。
    (ui.print
      ? `<button type="button" class="fs" data-print aria-label="${esc(ui.print)}" title="${esc(ui.print)}"` +
        ` @click="window.print()">` +
        `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false">` +
        `<path d="M4 6V2h8v4M4 12H2.5V6.5h11V12H12M4 10h8v4H4z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>` +
        `</svg><span>${esc(ui.print)}</span></button>`
      : '') +
    // 图标内联：产物要能断网双击打开，不引字体也不引图标库
    `<button type="button" class="fs" data-fullscreen aria-label="${esc(ui.fullscreen)}" title="${esc(ui.fullscreen)}">` +
    `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false">` +
    `<path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>` +
    `</svg><span data-fs-label>${esc(ui.fullscreen)}</span></button>` +
    `</div></div>` +
    (drillable ? `<div class="dbar" data-drill-bar hidden></div>` : '') +
    (narrowable || jumpable ? `<div class="nbar" data-narrow-bar hidden></div>` : '') +
    `</header>`
  )
}

/** 正文里那几样**由定义决定**的东西：工具条上读者能拨的主题与分页-瀑布两颗。
 *
 *  **两个调用方必须给出同一份**：首帧的 `snapshotHtml`，与每次正文增量推送（`ReportPreviewFrame`）。
 *  漏给推的那一次，重画出来的工具条就退回默认值——而**进全屏恰好会触发一次重推**，症状因此看着
 *  像是「全屏弄掉的」（`reader` 与 `showPageNames` 各栽过一次，2026-09-20 后一次就是页名）。
 *  页名自 2026-10-17 起恒出（用户：「把分页名称删除掉，要一直显示，不需要切换」），
 *  不再从定义里读。 */
export function docBodyOpts(report: ReportDoc): { reader: ReportBodyOpts['reader'] } {
  const lock = report?.report?.lock ?? {}
  return {
    reader: { themeName: artifactThemeName(report), theme: !lock.theme, view: !lock.view },
  }
}

/** 每张卡片取好的数（键是组件 id）。用 `CellValues` 而不是 `DatasetQueryResult`：合计行是
 *  **跟着取数结果一起来的一行**（多一个可选的 `totals`），不另开一张表——两份数据迟早会出现
 *  「换了明细没换合计」，而那个错不报错。 */
export type SnapshotValues = Record<string, CellValues | undefined>

/** 一页的 HTML。多页时每页都挂 `x-show`——**页面的显隐由 Alpine 管**，Tab 键/`aria-selected`
 *  都只是它的一层皮。首页不加 `x-cloak`：Alpine 要等四大块运行时都解析完才接管，先把它藏起来
 *  会白屏一大跳；其余页加 `x-cloak`，否则接管前几页会叠着闪一下。 */
/** 产物里那条筛选栏要注进去的几个词（产物不发 i18n，与 `empty` / `ui` 同一条口径）。 */
export interface ReportFilterLabels {
  title: string
  /** 单选的「全部」。它就是「选空串」，所以钉在选项表头、不需要额外一条「全部」项 */
  all: string
  /** 字典里真有 `null` / `''` 时那个取值显示成什么（空白的选项框看着像界面坏了） */
  blank: string
  /** 日期范围那两颗按钮各自的 `aria-label`。按钮上显示的是「日期」本身，屏幕阅读器里两颗
   *  就都是「2026-03-15」，读不出哪个是起哪个是止。 */
  dateStart: string
  dateEnd: string
  /** 日历弹层**底部那一行**左边那颗：一键落「今天」（2026-09-26 用户：「html产物中的日期筛选器
   *  底部左侧今天，右侧清空」）。它落的是**正在编的那一端**，与点日历格完全同一条路
   *  （见 `filterRuntimeJs` 里的 `pickDay`）——两处若各写一套，区间下「今天」会把两头点成倒的。 */
  today: string
  /** 同一行右边那颗：一键清空（范围下两端一起清）。 */
  clear: string
  /** 多选按钮上的「已选 N 项」（`{n}` 是占位）。没选时显示的是 `all`。 */
  selected: string
  /** 自绘日历给 `Intl.DateTimeFormat` 的语言标识（`zh-CN` / `en-US`）。月份名与星期名由它现算，
   *  **不往产物里塞 24 条翻译**——产物本来就只发那几个词。 */
  locale: string
  /** 一周从哪天起（0 = 周日，1 = 周一）。`Intl` 不提供这个，而中文习惯周一、英文习惯周日，
   *  所以由调用方按语言给。 */
  weekStart: number
  /** 读者浏览器没有 `DecompressionStream` 时的显式告知（方案第八节：绝不静默） */
  disabled: string
  /** 有列、但筛完一行不剩时卡片里那句。与 `blank` 分开：那个说的是「这个值是空的」，
   *  这句说的是「你刚拨的那个筛选器把这一格筛空了」——跨源筛选下它是最常见的一种结果。 */
  noMatch: string
  /** 某份源没能物化、它的卡片因此不随筛选变化时，卡片角上那句（鼠标悬停给出理由）。 */
  frozen: string
  /** **作者主动弃权**时角上那句（`component.drillParams.filters === false`，§5.4）。
   *  与 `frozen` **复用同一条通道、同一个渲染处**，但必须是**另一句话**：那句说的是
   *  「这一份源没能物化」（读者从这句话里读出的是「坏了」），而这张卡是作者故意定死的口径
   *  ——拿错的那句去解释，读者会去找一个并不存在的故障。 */
  frozenParams: string
  /** 上面那句的悬停理由（把「谁定的、怎么改」说清）。空串 = 不出提示框。 */
  frozenParamsNote: string
  /** **明细表**在带筛选栏的产物里不跟着动时，卡片角上那句（T5）。与 `frozenParams` 同一条通道、
   *  同一个渲染处，同样必须是**另一句话**：那句说的是「作者关掉了跟随」，这句说的是
   *  「这张表出的就是导出那一刻的原始行」——两件事的理由不同，读者能做的事也不同。 */
  detail: string
  /** 上面那句的悬停理由。 */
  detailNote: string
  /** 表尾合计行首格那句（「合计」）。**是 i18n 而不是协议字段**：写进 `ReportComponent` 的话，
   *  AI 会拿它猜的语言把界面文案写进文档，而文档是五台渲染器共用的。 */
  totals: string
  /** 分组小计行首格那句，**模板**（`{name}` 换成组值）。同理不进协议；写成模板是因为语序
   *  随语言变（「华东 小计」/「East subtotal」）。 */
  subtotal: string
  /** 对比卡那四个表头（本期 / 对照 / 差额 / 差额率）。与上面三句同一条：**i18n 而不是协议字段**
   *  ——写进 `ReportComponent` 的话，AI 会拿它猜的语言把界面文案写进文档，而文档是五台渲染器
   *  共用的。作者要改「对照」那一列的名字，走的是 `compare.baseline.label`（那是**数据**，
   *  说的是这一列比的是什么），不是这里。 */
  compare: CompareLabels
  /** 表内搜索框的占位文案（T6 的 `component.table.search`）。与上面几句同一条：**i18n 而不是
   *  协议字段**——写进 `ReportComponent` 的话，AI 会拿它猜的语言把界面文案写进文档。 */
  search: string
  /** 表内搜索一行都没匹配上时那句。**必须有**：一张只剩表头的表与「这张卡片坏了」长得一样，
   *  而读者刚刚亲手做了一件事（搜了一个词），他需要知道那件事的结果是「没有」。 */
  searchNone: string
  /** 分页条上那句条数（2026-09-26 用户：「底部分页中还要显示当前多少条/共多少条」）。与上面两句
   *  同一条通道、同一个理由（i18n 而不是协议字段）。是**模板**，`{n}` 换成行数。
   *
   *  **可选**：缺席的后果与 `noMatch`/`totals` 不是一条——那一族缺席是「换个说法」，这一句缺席是
   *  「分页条上少一格」（`pagerHtml` 里那一格整格不出），而少掉的正是读者用来判断「这张表要不要
   *  翻」的那个数。正常路径必须注它；可选只是不想逼着每一个构造 `ReportFilterLabels` 的地方
   *  （含各测试的夹具）补一个用不上的键。 */
  rowsTotal?: string
  /** 分页条上「每页几行」那句（2026-09-26 用户：「表格底部要显示每页多少条」）。同 `rowsTotal`：
   *  **模板**、`{n}` 换成每页条数、可选（缺席 = 那一格不出）。 */
  pageSize?: string
  /** 面包屑栏上那几个词（§6.1）。**产物里这条栏是自绘的**：不加图标字体、不引库，所以
   *  「回上一层」与「清除」都得有一个词，「没有可下钻的数据」那句同理（见 `drillNoData`）。 */
  drill: DrillLabels
  /** **联动收窄条**（T10）上那几个词。与 `drill` 分开一块，理由相同：那几个词只在这份产物
   *  里真有「拿某张卡当筛选器」的卡片时才用得上。
   *
   *  **可选**（`drill` 那一条是必填）：这一族的缺席是一条**说得出后果**的退化——收窄条照旧
   *  出现（收窄本身在 `header.pins` 上，与文案无关），只是少掉那两句说明；而它是个**只有
   *  T10 之后才存在**的东西，老产物、手拼的 labels 本来就没有。必填只会逼着每一个构造
   *  `ReportFilterLabels` 的地方（含各测试的夹具）补一个用不上的键。 */
  narrow?: NarrowLabels
  /** **跳转参数条**（D2.4）上那两个词。与 `narrow` 同一族、同一条通道（生成期注进产物），
   *  说的也是同一类东西——「读者压着的条件」——所以两族共用工具条里那一只壳（见 `updateNarrowBar`）。
   *
   *  **可选**（`narrow` 那一条同款）：缺席是一条**说得出后果**的退化——那条参数照旧生效
   *  （收窄在 `header.param` 上，与文案无关），只是读者看不见它在、也按不掉那颗 ✕。
   *  必填只会逼着每一个构造 `ReportFilterLabels` 的地方（含各测试的夹具）补一个用不上的键。 */
  jump?: JumpLabels
}

/** 跳转参数条那两个词（D2.4）。这条栏说的是**读者跳过来时带的那一条条件**——与联动收窄那条
 *  是两回事：收窄是「我在这页点了一格，别的卡跟着窄了」，跳转是「我从**那一页**跳过来的，
 *  这一页被它筛着」。所以它必得多一句「从哪儿来」：读者回到原页时，屏幕上没有别的东西
 *  说得清这页为什么少了几行（筛选栏里也没有它，它是**页级**参数、不是 `doc.filters[]`）。
 *
 *  **它同时是唯一的显式撤除出口**：那颗 ✕ 就是 `clear`。 */
export interface JumpLabels {
  /** 那一条前面那句话，**页名在 `{page}` 那一处**（如「从『概览』带过来的」）。
   *  写成模板而不是两截拼接：语序随语言变（英文是 `From “Overview”`），与 `subtotal` 同一条理由。
   *
   *  **认不出「从哪一页来」时整句不出现**（见 `jumpFromTitle`）：`{page}` 填不上就把半句话
   *  摆上去，比不写更坏。那一截是说明，不是出口——出口是右边那颗 ✕。 */
  from: string
  /** 那条条件末尾那颗 ✕ 的悬停提示与无障碍名字（「撤掉这条跳转条件」）。 */
  clear: string
}

/** 联动收窄条那几个词（T10）。这条栏说的是**读者自己点出来的**那几条收窄（点一格 → 别的卡
 *  跟着收窄），与面包屑那条栏是两回事：面包屑记的是「走到第几层」，它记的是「拿哪一格当条件」。
 *  所以它必得比面包屑多一句「这是什么」——`label` 就是那一句。
 *
 *  **三个词的分工**（C3，2026-09-25 多值之后）：`label` 说明这几枚标签是什么、顺带说怎么多选；
 *  `removeOne` 是每枚标签上那颗 ×（摘这一个取值）；`clear` 是整行末尾那颗（一次撤光）。
 *  在那之前只有两个词，因为一条标签只有一个取值，`clear` 一个人兼了两件事。 */
export interface NarrowLabels {
  /** 这一行开头那句，说明这几枚标签是什么（如「联动收窄」）。
   *  **顺带承担「怎么多选」那句说明**（C3，2026-09-25）：多选那条路是**按住 Ctrl/⌘ 才有**的，
   *  不说，读者点第二格只会看到「换掉了」——那与坏了长得一样。放在这里而不是另起一行：
   *  这一行本来就是「这几枚标签是什么」的位置，而按住 Ctrl 那一下点的正是**卡片上的格子**，
   *  产物里没有第二处能挂这句话的地方。 */
  label: string
  /** **整行的清除键**（「清除全部收窄」）：把那几枚标签一次撤光。
   *  2026-09-25 之前它是**每枚标签**的提示词，语义是「取消这条收窄」——一条标签一个一个取值，
   *  两件事那时是一回事；多值之后分家了，逐条摘归 `removeOne`。 */
  clear: string
  /** 每枚标签的 × 的悬停提示与无障碍名字（「取消这一个取值」）。**只摘这一个值**，
   *  不是摘掉整条标签——一条标签上的另外几个值照旧压着。 */
  removeOne: string
}

/** 面包屑栏那几个词。与 `ReportFilterLabels` 分开一块：那几个词**只在有阶梯的产物里**
 *  才被用到（`filterRuntimeJs` 是整段内联的），而它们是同一份 i18n 里的一族。 */
export interface DrillLabels {
  /** **首页**：面包屑最前面那一节，回到深度 0（用户 2026-09-23）。
   *  加它是因为深度 1 时整条栏原本**一颗可点的都没有**（末级是 `aria-current` 文本），
   *  没有明确的顶端出口——容器里那行小面包屑同理。 */
  home: string
  /** 回上一层 */
  back: string
  /** 清除整条路径 */
  clear: string
  /** 这一份源的 cube 没带下钻列时挂在那几张卡片上的那句（复用 `frozen` 那条通道） */
  noData: string
  /** 一次重画实测超过了预算时，挂在那份源那一行上的那句（见 `SLOW_MS` 那段注释）。
   *  量出来才说——**不按行数猜**：同一个行数在快机器上够快、在慢机器上就不够。 */
  slow: string
  /** 抽屉右上角那颗关闭键（`aria-label` 与 `title` 都用它）。 */
  close: string
}

/** 内嵌进产物的**一份** cube：`data` 是那一份 cube 自己的字节（base64），`header` 是它的头部。
 *
 *  多源报表里 N 份各内嵌一条，每条的 `data` 仍然是**裸 cube**（不是装了帧的那份 `.dataset` 容器）
 *  ——产物 runtime 一次解一份，与单源时走的是同一条解码路径。`sourceId` 就是卡片派活的依据
 *  （`dataSources[].id`，与 `component.data.source` 同一套 id）。 */
export interface ReportCubeEmbed {
  sourceId: string
  data: string
  header: CubeHeader
}

/** 值 → 下拉项的键。与 `ReportFilterBar` 的 `optionKey` 同一条口径（`JSON.stringify` 无损，
 *  `7` 与 `"7"` 分得开）；两处不一致的话，同一个值在产物里会筛出另一批行。 */
const optionKey = (v: FilterValue) => JSON.stringify(v)

/** 值 → **给人看的那串字**。日期列上零点的时间不印（`plainText`，与表格/图表那一格同一条
 *  规则）——这一处是筛选下拉里那一行行选项，字是谁都得读得懂的人话。
 *  **键不受影响**：`optionKey` 仍是原值的 `JSON.stringify`，选中/收窄/归并全靠它。 */
function labelOf(v: FilterValue, blank: string): string {
  return v === null || v === '' ? blank : plainText(v)
}

/** 文档里的缺省选择 → runtime 那份 `selection`（筛选器 id → 选中值**数组**）。
 *  一律用数组：`reduceComponent` 那边「空数组 = 全部」与单选的「没选」是同一条口径，
 *  收成一种形状就不必在产物里再分一次支。 */
export function selectionOf(filters: readonly ReportFilter[] | undefined): Record<string, FilterValue[]> {
  const state = initialFilterState(filters)
  const out: Record<string, FilterValue[]> = {}
  for (const f of filters ?? []) {
    const v = state[f.id]
    if (v === undefined || v === null) continue
    out[f.id] = Array.isArray(v) ? v : [v]
  }
  return out
}

/** 一条筛选器在**产物里**能选到的取值 = 各份 cube 里它那张字典的**并集**。
 *
 *  多源下取交集是错的：筛选按字段名自动命中能解析它的源，A 有的取值 B 未必有，取交集等于
 *  把「只属于 A 的值」从控件里抹掉——而「两种来源的数据各看各的」正是这份报表的用法。
 *
 *  去重按 `optionKey`（与控件、runtime 同一把尺子：`7` 与 `"7"` 是两回事），顺序仍是各份 cube
 *  字典里的**首次出现序**（源次序即 `cubes` 的次序），单源时与从前逐字相同。 */
function filterOptionsOf(cubes: readonly ReportCubeEmbed[], fid: string): FilterValue[] {
  const seen = new Set<string>()
  const out: FilterValue[] = []
  for (const c of cubes) {
    const gi = c.header.filterGrain[fid]
    if (gi === undefined) continue
    for (const v of (c.header.grain[gi]?.dict ?? []) as FilterValue[]) {
      const k = optionKey(v)
      if (seen.has(k)) continue
      seen.add(k)
      out.push(v)
    }
  }
  return out.slice(0, MAX_IN_VALUES)
}

/** 产物里那条筛选栏的**静态** HTML。选项来自各份 cube 的字典（`header.grain[gi].dict`）——
 *  正是设计器下拉用的同一份取值表（方案 5.3「一次算、两处用」）。
 *
 *  当前选择**不进** HTML：它是运行态，由 runtime 的 `selection` 从文档里的 `default` 起手。
 *  `class="fbar-note"` 那句是给「读者浏览器解不开 gzip」那条路留的（默认藏起来，见 `runtimeJs`）。
 *
 *  **控件一律自绘**：每颗筛选器是「**一只盒子**」——就是 antd 那颗 small 控件的外形（27px 高、
 *  1px 边框、右端钉一枚后缀图标）。下拉那只是 `<button>`，范围那只是一只 `<div>` 装着两段 +
 *  中间一枚箭头（antd 的 RangePicker 也是**一只盒子装两段**，不是两个各自带边框的小盒子）。
 *  值经 `data-opts`（下拉）/ `data-bound`（日期）带着，弹层由 runtime 按需画进那只 body 级的
 *  浮层（见 `filterRuntimeJs`）。原生 `<select>` 与 `<input type=date>` 那条路撤了——它们的弹层
 *  由浏览器/系统画，阴影圆角够不着，日期的显示格式更是由浏览器语言定的（实测加 `lang` 也没用），
 *  与设计器那边对不上。
 *
 *  图标是**内联 SVG**：产物要能断网双击打开，不引字体也不引图标库（与工具条那颗全屏同一手法）。
 *
 *  **一个内联样式都没有**：样式全在 `baseCss` 的 `.fbar-*` 那一段。观感的真源只能有一处，
 *  而它跟着主题走。 */
function filterBarHtml(
  filters: readonly ReportFilter[],
  cubes: readonly ReportCubeEmbed[],
  labels: ReportFilterLabels,
): string {
  const items = filterItemsHtml(filters, cubes, labels)
  if (!items) return ''
  return (
    `<div class="fbar">` +
    `<span class="fbar-title">${esc(labels.title)}</span>${items}` +
    `<div class="fbar-note">${esc(labels.disabled)}</div>` +
    '</div>'
  )
}

/** 一条筛选栏里那**一排控件**（不含栏自己的壳、题目与那句降级告知）。
 *
 *  **两个落点共用这一份标记**：筛选器格子那条 `.fbar`（`filterBarHtml`），与窗口**标题栏**上
 *  那一条（`panelFilterBarHtml`）。运行时不认落点——它按 `[data-filter]` 找宿主、与位置无关
 *  （见 `runtimeJs` 的 `syncBar`），所以控件「搬个位置」接线一个字都不用改。
 *
 *  解析不出 cube 的那几条**整条不出**（拨了没反应）；一条都不剩回空串，由调用方决定
 *  「整格不出」还是「整段不出」。 */
function filterItemsHtml(
  filters: readonly ReportFilter[],
  cubes: readonly ReportCubeEmbed[],
  labels: ReportFilterLabels,
): string {
  // 后缀图标。尺寸照 antd 量：选择框的折角 12px、日期的日历 14px。`currentColor` 让颜色跟着
  // 主题走（`.fbar-ico` 给的是次要色，与 antd 的 rgba(0,0,0,.25) 同一档）。
  const ICON_CARET =
    '<svg class="fbar-ico" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false">' +
    '<path d="M1.8 4.2 6 8.4l4.2-4.2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  const ICON_CAL =
    '<svg class="fbar-ico" viewBox="0 0 14 14" width="14" height="14" aria-hidden="true" focusable="false">' +
    '<path d="M3.4 1.6v1.8M10.6 1.6v1.8M1.9 5.4h10.2M2.9 3.4h8.2c.6 0 1 .4 1 1v7.2c0 .6-.4 1-1 1H2.9c-.6 0-1-.4-1-1V4.4c0-.6.4-1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  // 范围中间那枚箭头（antd 用的是 swap-right，长得就是这个）
  const ICON_ARROW =
    '<svg class="fbar-ico" viewBox="0 0 14 14" width="14" height="14" aria-hidden="true" focusable="false">' +
    '<path d="M2 7h9.4M8.4 3.9 11.5 7l-3.1 3.1" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>'

  const items = filters
    .map((f) => {
      // 指标筛选器（§22.5）：它**没有 `filterGrain`**——阈值比的是聚合之后的数，sidecar 那一步
      // 整条跳过它（`report_cube` 第 5 步）。所以「拨了有反应」这条判据换一个写法：**这份报表里
      // 至少有一张卡在算这个指标**。与接线那一头逐字同一条（`withMeasureFilters` 只把门槛并进
      // 真在算这个指标的视图，别的视图上它是死的），所以不会出现「控件在、拨了不动」。
      //
      // **这一支必须排在那道 `inGrain` 前面**：那道闸问的是「这份 cube 认不认得这条筛选器」，
      // 而指标筛选器按设计就不在 `filterGrain` 里。排在后面的话每一条指标筛选器都会在产物上
      // 静默消失（栏里连标签带控件整条不出），而设计器画布那一面走的是另一份实现
      // （`ReportFilterBar`，真 antd 控件），照样画得出来——「作者看得见、读者看不见」，
      // 2026-09-27 真机走查第一面抓到的就是这一条。
      if (f.control === 'number') {
        const used = cubes.some((c) =>
          Object.keys(c.header.components).some((cid) => (c.header.components[cid]?.measures ?? []).indexOf(f.field) >= 0))
        if (!used) return ''
        const bound = (k: 'min' | 'max') => (typeof f[k] === 'number' ? ` ${k}="${f[k]}" data-${k}="${f[k]}"` : '')
        const ctl =
          `<span class="fbar-ctl fbar-num" data-filter="${esc(f.id)}" data-kind="number">` +
          `<span class="fbar-box">` +
          `<span class="fbar-op" aria-hidden="true">${esc(HAVING_OP_GLYPH[filterOpOf(f)])}</span>` +
          // 上下界**两处都写**：属性那份管浏览器自己的校验，`data-` 那份是提交时真正读的
          // ——键盘打进去的超界数浏览器不管（见 runtime 的 `numCommit`）。
          `<input class="fbar-num-in" type="number" step="any" inputmode="decimal"${bound('min')}${bound('max')}` +
          ` aria-label="${esc(f.label)}" placeholder="${esc(labels.all)}"></span></span>`
        return `<span class="fbar-item"><span>${esc(f.label)}</span>${ctl}</span>`
      }
      // 哪一份 cube 都解析不出这条筛选器 → 这条控件在产物里拨了没反应，整条不出。
      // （sidecar 那边会因此拒存，所以这一支是兜底：存量报表里的定义可能先落在产物前面。）
      const inGrain = cubes.some((c) => c.header.filterGrain[f.id] !== undefined)
      if (!inGrain) return ''
      // 日期那两种**不看选项表**：它们是选出来的，不是从字典里挑的（字典里可能几千个日期，
      // 铺成选项既撑爆 HTML 又没法用）。所以「在 filterGrain 里」就是它们该出的条件。
      const date = f.control === 'date'
      const range = f.control === 'dateRange'
      // 空值那格先写上「全部」并标 `data-empty`：runtime 一上来 syncBar 就会按真实选择盖掉，
      // 这一帧只是给「脚本还没起来」时一个说得通的初始样子。
      // `aria-expanded` 挂在真正会展开浮层的那颗上，`closePop` / `openFor` 按它收放。
      const seg = (bound: string, label: string, cls: string) =>
        `<button type="button" class="${cls}" data-bound="${bound}" aria-haspopup="dialog"` +
        ` aria-expanded="false" data-empty="1" aria-label="${esc(label)}">` +
        `<span class="fbar-btn-text">${esc(labels.all)}</span></button>`
      if (date || range) {
        // `data-filter` 必须是**第一个**属性（禁用分支与 runtime 都按它找宿主）。
        const inner = range
          ? `<div class="fbar-box">` +
            `${seg('start', labels.dateStart, 'fbar-dbox fbar-seg')}` +
            `<span class="fbar-sep" aria-hidden="true">${ICON_ARROW}</span>` +
            `${seg('end', labels.dateEnd, 'fbar-dbox fbar-seg')}${ICON_CAL}</div>`
          : `<button type="button" class="fbar-box fbar-dbox" aria-haspopup="dialog" aria-expanded="false"` +
            ` data-empty="1" aria-label="${esc(f.label)}">` +
            `<span class="fbar-btn-text">${esc(labels.all)}</span>${ICON_CAL}</button>`
        const ctl =
          `<span class="fbar-ctl fbar-date${range ? ' fbar-range' : ''}" data-filter="${esc(f.id)}"` +
          ` data-kind="${range ? 'dateRange' : 'date'}">${inner}</span>`
        return `<span class="fbar-item"><span>${esc(f.label)}</span>${ctl}</span>`
      }
      const dict = filterOptionsOf(cubes, f.id)
      if (!dict.length) return ''
      const multi = f.control === 'multi'
      // 选项表以 `[键, 显示文字]` 的成对数组挂在宿主上，runtime 开浮层时照它铺。键仍是
      // `optionKey`（`JSON.stringify` 无损，`7` 与 `"7"` 分得开），与选择、归并同一把尺子。
      const opts = esc(JSON.stringify(dict.map((v) => [optionKey(v), labelOf(v, labels.blank)])))
      const ctl =
        `<span class="fbar-ctl fbar-sel" data-filter="${esc(f.id)}" data-kind="${multi ? 'multi' : 'single'}"` +
        ` data-opts="${opts}">` +
        `<button type="button" class="fbar-box" aria-haspopup="listbox" aria-expanded="false" data-empty="1"` +
        ` aria-label="${esc(f.label)}"><span class="fbar-btn-text">${esc(labels.all)}</span>${ICON_CARET}</button></span>`
      return `<span class="fbar-item"><span>${esc(f.label)}</span>${ctl}</span>`
    })
    .join('')
  return items
}

/** **窗口标题栏**上那一排（`panel.filters`，`docs/REPORT-FILTER-SCOPE-PLAN.md` §3.2）。
 *
 *  与筛选器格子那条**同一份控件标记**（`filterItemsHtml`），差别只在外围：
 *  - **不出题目**：窗口自己那枚标题就在左边（`.pnl-t`），再来一句「筛选」是重复；
 *  - **壳照给**（`.fbar`，样式真源只此一处），由 `baseCss` 的 `.pnl-h > .fbar` 抹平
 *    ——与筛选器格子那条 `.cell.fcell > .fbar` 同一个手法；
 *  - **降级告知（`.fbar-note`）摆在栏外**：那是一整句话，装不进标题栏那一行；它作为
 *    `.pnl-h` 的**兄弟**跟着这条栏一起出，由 CSS 浮在内容区上沿（见 `baseCss`）。
 *    **有栏才有它**，所以「读者浏览器解不开 gzip」那条路（`runtimeJs` 找第一个 `.fbar-note`）
 *    在只有窗口级筛选器的文档上照样说得出话——那里没有别的宿主。 */
function panelFilterBarHtml(
  filters: readonly ReportFilter[],
  cubes: readonly ReportCubeEmbed[],
  labels: ReportFilterLabels,
  /** 右端那一圈内边距 = 这个窗口的 `pad`（与标题那一枚的左边距**同数**，2026-09-26 用户：
   *  「开启内边后，标题栏左右的内边保持一致，关闭后为 0」）。内联给而不是写进 CSS：它是
   *  逐个窗口的数。 */
  pad: number,
): string {
  const items = filterItemsHtml(filters, cubes, labels)
  if (!items) return ''
  const style = pad > 0 ? ` style="padding-right:${pad}px"` : ''
  return `<div class="fbar"${style}>${items}</div><div class="fbar-note">${esc(labels.disabled)}</div>`
}

/** 每页顶上那句页名怎么出：`none` 不出、`flow` 只在瀑布态出（快照，`x-show`）、
 *  `always` 恒出（打印页，那边没有 Alpine，只能在生成时定死）。 */
type FootTitle = 'none' | 'flow' | 'always'

function pageHtml(
  page: ReportDoc['pages'][number],
  values: SnapshotValues,
  cards: CardOpts,
  tabbed: boolean,
  footTitle: FootTitle,
  first: boolean,
  /** 落点后缀（§6.1）：容器里那份视图壳按 `BOX_SLOT` 走，画布与打印是缺省的 `''`。 */
  slot = '',
  /** 这一页上的窗口框（`report-panels.panelFrames`）。缺省空数组——没有窗口的报表输出与
   *  **加这个参数之前逐字节相同**，判据 3′ 那套基线因此一行都不用改。 */
  frames: readonly PanelFrame[] = [],
  /** 这一族的页几何（第 1 期）。一路透传给 `levelHtml` → `panelHtml`。 */
  g: PageGeometry = REPORT_G,
): string {
  const cells = levelHtml(page, values, cards, slot, frames, new Set(frames.map((f) => f.id)), null, new Set(), rowPitchOf(g), g)
  // `id` 是给页签跳转用的：瀑布态全篇都在屏幕上，点页签换 `tab` 换不动任何东西，只能滚过去
  // （`go()` 要拿 `getElementById`）。分页态用不着它，但挂着也无妨——两态共用一个 section。
  // `x-transition.opacity`：瀑布 ↔ 分页、以及点页签切页时，页与页**淡进淡出**，不再一刀切。
  // 用 Alpine 自带的过渡（它自己挂/摘那组类），不手写 CSS 动画；打印页那条路 `tabbed` 为假、
  // 整段不出——那边没有 Alpine，过渡属性留着也没人读。
  const attrs = tabbed
    ? ` id="page-${esc(page.id)}" x-show="flow || tab === '${esc(page.id)}'" x-transition.opacity.duration.200ms${first ? '' : ' x-cloak'}`
    : ''
  // 页名挂在页**顶**（左对齐、12px 灰）：与设计态画布那一栏逐像素对齐——那边也是页名在格子上方，
  // 两处一个在头一个在尾的话，「所见即所得」就无从谈起。正文里**没有**报表名——它在工具条左端 /
  // 文件名 / 分享页页眉上，正文再写一遍是重复。
  // 打印页没有 Alpine：`x-show` 永远不会求值，而 `[x-cloak]` 会把它永久藏掉，所以那条路出的是
  // 不带 Alpine 属性的裸 div（`always`），而不是塞个 `x-show="true"` 之类的假状态。
  // `flow` 那一支管的是「只在瀑布态露出来」：分页态下「哪一页叫什么」已经在页签栏里，
  // 正文再来一遍是重复。至于**这一份产物里到底带不带页名**，导出时就定死了（footTitle 'none'
  // 那支整段不写）——工具条上那颗「分页名称」勾选框已经删掉，这里不再留运行时拨回来的路。
  const name =
    footTitle === 'none'
      ? ''
      : footTitle === 'always'
        ? `<div class="ptitle">${esc(page.title)}</div>`
        : `<div class="ptitle" x-show="flow" x-cloak>${esc(page.title)}</div>`
  return `<section class="page"${attrs}>${name}<div class="grid">${cells}</div></section>`
}

/** 一个窗口**标题栏右端**那一段（`panel.filters`，方案 §3.2）。
 *
 *  **得回这一页的组件里把那个窗口找回来**：`PanelFrame` 是几何与外观算出来的（见
 *  `report-panels`），它身上没有 `filters`——那几条 id 只能从窗口组件自己读。
 *
 *  两道「不出」的判据，各自堵着一个「看着像坏了」的口子：
 *  ①**这一份产物没有筛选栏**（打印页 / 快照 / PPTX 都不给 `opts.filterBar`，于是
 *    `cards.filter` 缺省）——静态面上不出现筛选器是**刻意的**（方案 §3.3：一排拨不动的
 *    控件比不出一条更像坏了）；
 *  ②**那几条 id 一条都解析不出**（悬空引用）——这一条由 `panelFilterBarHtml` 自己认（回空串）。
 *  清引用那条路（`clearPanelFilterRefs`）挡的是最常见的入口，这里只是兜底。
 *
 *  **没有第三道「这个窗口没有标题栏」**：方案 §3.2 按 `headerRows: 0` 写的，而落地时
 *  `headerRows` 被 `report-layout.panelHeaderRowsOf` 钳在 **1..3**（侧车那道 `BAD_PANEL`
 *  同一条），所以**每一个窗口都有标题栏**，那一支在产物里根本走不到——真写一条 `<= 0`
 *  的守卫就是一段谁也没见过的死代码。 */
function panelHeadBarHtml(page: ReportPage, f: PanelFrame, cards: CardOpts): string {
  const world = cards.filter
  if (!world) return ''
  const ids = (page.components ?? []).find((c) => c.id === f.id)?.panel?.filters ?? []
  if (!ids.length) return ''
  const want = new Set(ids)
  return panelFilterBarHtml(world.filters.filter((x) => want.has(x.id)), world.cubes, world.labels, f.pad)
}

/** 窄屏单列堆叠时要用的那个名次，**写成一条自定义属性而不是直接写 `order`**（§22.8）。
 *
 *  为什么不直接写 `order: n`：`order` 在桌面那张 12 列栅格里也生效。栅格项带着确定的行列时
 *  它不影响**落位**（行列是作者摆死的），但它影响**落笔次序**——两张卡真有重叠时谁压谁就变了。
 *  自定义属性本身零渲染效果，全篇只有断点里那句 `order: var(--sp-o, 0)` 读它 ⇒ **桌面一个
 *  像素不动**，窄屏才有堆叠序。缺省 `undefined` 时连这个字节都不写（视图壳那条路）。 */
function narrowOrderDecl(order?: number): string {
  return order === undefined ? '' : `;--sp-o:${order}`
}

/** 一层里每个孩子**在窄屏单列里的阅读序**（§22.8，2026-09-27 换掉 D4.1 的「钉住版面 + 横滑」）。
 *
 *  为什么非得算出来、不能靠 DOM 序：**DOM 序不是阅读序**。页那一层先落笔的是框
 *  （`levelHtml` 里那一趟 `frames`），卡片再按 `page.components` 的数组序跟上——实测同一份
 *  产物的 DOM 序是 `pnl, c_3, c_4, c_5, c_32`，而 `(y, x)` 序是
 *  `c_3 → c_4 → c_5 → c_32 → pnl`：框明明在最下面，DOM 里却排第一。单列之后 DOM 序**就是**
 *  竖着读的次序，于是那张窗口会顶到最前——作者摆的版面读起来是乱的，而屏幕上只有「顺序不对」
 *  这一种症状，看不出是哪儿算错了。
 *
 *  `y` 先 `x` 后（同一横行里从左往右）；窗口与卡片同一个全序，因为它们在产物里是**同一张栅格**
 *  的孩子。（同 id 出现两次是手改坏的文档，按先出现的那个记一次。）
 *
 *  **名次是「这一层声明了几个成员」里的序号，不是「印在屏幕上第几个」**：名单里还带着
 *  `type:'filter'` 的筛选器格子，而产物那一面上筛选栏长在舞台上（页级那条栏、或窗口的标题栏
 *  里），那个格子**根本不落进栅格**——它白占一个名次，卡片们印出来的名次于是从 1 起。这**不
 *  影响读序**：名次只是用来定相对次序的，而「按阅读序编号」这个映射是单调的，抽掉谁都不改变
 *  剩下那几个的先后。反过来做（按渲染结果编号）就得在这儿复刻一遍「哪些成员会落进栅格」，而
 *  各面还不一样——静态那几面传进来的 doc 已经被 `withoutFilterCells` 摘干净了。宁可在这头多算
 *  一个不渲染的，也不要在那头漏算一个真渲染的。
 *
 *  **DOM 序已经就是阅读序时返回空表、一个字节都不写**：窄屏那句 `order: var(--sp-o, 0)` 对
 *  没带这个属性的格子取 0，于是它们照 DOM 序流——正是这一层现在的样子。多数产物的顶层本来
 *  就按阅读序声明（卡片按 `page.components` 的数组序），这一条让它们**逐字节不变**；只有真
 *  读错的那种（页上有框、或作者把卡摆回上面又加在后面）才背上这几个字节。 */
function narrowOrderOf(members: readonly { id: string; y: number; x: number }[]): Map<string, number> {
  const dom: string[] = []
  const where = new Map<string, { y: number; x: number }>()
  for (const m of members) {
    if (where.has(m.id)) continue
    where.set(m.id, { y: m.y, x: m.x })
    dom.push(m.id)
  }
  const read = [...dom].sort((a, b) => {
    const p = where.get(a)!
    const q = where.get(b)!
    return p.y - q.y || p.x - q.x
  })
  if (read.every((id, i) => id === dom[i])) return new Map()
  return new Map(read.map((id, i) => [id, i]))
}

/** 一层栅格的标记（D3.5）：**页那一层**与**窗口内容区那一层**走的是同一段。
 *
 *  与画布那边的 `renderLevel` 逐条同构，这不是巧合——**两个面画出两棵树**就是 D3 最贵的错法
 *  （「设计器里在框里、产物里在页上」）。所以归属用同一个 `renderLayerOf`、画序也照抄：
 *  **框先落笔**（框在卡片下面；`frames` 已是「外框先落笔」的序，递归本身也保内层压在外层上）、
 *  同一层里窗口排在卡片前面。
 *
 *  `ownerId` 是「这一层是谁的内容区」（页级是 `null`）。`seen` 只对手改坏的文档起作用：
 *  ①环上那几个退回页级；②框画不出来的退回页级——与 `renderLayerOf` 里那两道保险同一件事，
 *  这里再拿一份是为了「整页每个组件只画一次」。
 *
 *  返回的是**这一层的孩子串**：页那一层直接进 `.page > .grid`，窗口那一层进它自己的
 *  `.pnl-i > .grid`（见 `panelHtml`）。
 *
 *  **`row` 是这一层的行距**（含 gap）：页那一层是 `ROW_PITCH`，往下进一个窗口就换成
 *  `innerRowPitch` 算出来的那个数。它往下传两处——卡片（图那一支按行数算高度）与**再往下一层**
 *  的窗口（嵌套时行距再收一次）。 */
function levelHtml(
  page: ReportPage,
  values: SnapshotValues,
  cards: CardOpts,
  slot: string,
  frames: readonly PanelFrame[],
  frameIds: ReadonlySet<string>,
  ownerId: string | null,
  seen: ReadonlySet<string>,
  row: number = ROW_PITCH,
  /** 这一族的页几何（第 1 期）。只有窗口内容区那张栅格的 gap 读它（见 `panelHtml`）。 */
  g: PageGeometry = REPORT_G,
): string {
  const here = new Set(seen)
  const out: string[] = []
  // 窄屏那一档的名次（§22.8）**在这一层上一次算完**：两个循环里落笔的两串（框、卡片）在产物里
  // 是同一张栅格的孩子，得合成一个全序才读得对——见 `narrowOrderOf`。
  const order = narrowOrderOf([
    ...frames
      .filter((f) => !seen.has(f.id) && renderLayerOf(page, f.id, frameIds) === ownerId)
      .map((f) => ({ id: f.id, y: f.outer.y, x: f.outer.x })),
    ...(page.components ?? [])
      .filter((c) => c.type !== 'panel' && !seen.has(c.id) && renderLayerOf(page, c.id, frameIds) === ownerId)
      .map((c) => ({ id: c.id, y: c.layout.y, x: c.layout.x })),
  ])
  for (const f of frames) {
    if (here.has(f.id) || renderLayerOf(page, f.id, frameIds) !== ownerId) continue
    here.add(f.id)
    // 进这个框的内容区：行距按它的 pad 与内容区行数收一次（与 `report-panels.descendInto`
    // 同一处式子——那一条服务像素面与拖动，这一条服务 CSS 栅格，两条必须同值）
    const inner = innerRowPitch(f.outer.h, f.headerRows, f.pad, row)
    out.push(
      panelHtml(
        f,
        levelHtml(page, values, cards, slot, frames, frameIds, f.id, here, inner, g),
        panelHeadBarHtml(page, f, cards),
        row,
        inner,
        order.get(f.id),
        g,
      ),
    )
  }
  for (const comp of page.components ?? []) {
    // 窗口**不是一个格子**：它由上面那一趟画（见 `componentHtml` 里 `case 'panel'`）
    if (comp.type === 'panel' || here.has(comp.id) || renderLayerOf(page, comp.id, frameIds) !== ownerId) continue
    here.add(comp.id)
    out.push(componentHtml(comp, values[comp.id], cards, slot, row, order.get(comp.id)))
  }
  return out.join('')
}

/** 一个窗口框：一块**跨 w 列 h 行**的栅格项，画在它自己那块矩形上。
 *
 *  **与退役的组框只差一件事：内边距的方向。** 组框的矩形是成员包围盒，「那一圈 6px」只能靠
 *  `margin:-6px` **往外探**才画得出来；窗口的矩形是作者自己拉的、还要真的占住那块地，再往外探
 *  就压到邻卡身上了。所以这里**没有负外边距**：框就长在 `outer` 上，内边距改成**框里**的那一圈
 *  （`.pnl-i` 的 `padding`），含义是「内容区 = 矩形 − 标题栏 − pad」——与
 *  `report-panels.framePx` / `innerPx` 是同一份几何，改一处就得改两处。
 *
 *  框里分两档，用 flex 竖排 + `gap:` 页几何的 `gapPx`（报表是 12）：标题栏 `headerRows` 行、内容区剩下那几行。
 *  两块的高度都取 `bandPx(rows)`，于是「标题栏 + 缝 + 内容区」逐像素等于整块矩形
 *  ——不是凑出来的，是栅格本身：跨 n 行 = n*60-12，中间那 12 就是 `.pnl` 自己的 gap。
 *  **标题栏那几行是作者可调的**（1..3），所以不能再像组框那样把一枚标题用负外边距压在边线上：
 *  压在边线上只对「一行」成立，两行三行时那枚就该在栏里居中。
 *
 *  排在格子**前面**：栅格项都不定位，于是按文档序落笔，框自然在卡片下面——固定两趟，
 *  不写 `z-index`（§1 明说了不要 z 字段）。
 *
 *  **`kids` 是声明的子卡那一串（D3.5）**：非空时内容区里再放一张 12 列栅格，子卡进那一张。
 *  嵌套几何因此一行像素都不用算——`padding: pad` + 内层栅格给出来的位置与 `placementOf`
 *  给三个像素面的那套同源，正是 §3.2 的「容器内宽 = 外框宽 − 2 × pad」在盒模型里的样子。
 *  **内层那一张的行刻度是 `row`**（2026-09-25）：窗口里的行距不再是页那根 60，得显式写在
 *  `grid-auto-rows` 上——`.grid` 那条 CSS 给的是页的值。两条式子必须同值（`innerRowPitch`
 *  一处算、两处用），差一点点就是「设计器里摆好了、产物里压着下一张」。
 *
 *  空串时**一个字节都不多写**：内容区还是那只空的 `.pnl-i`。老定义（一条 `children` 都没有）
 *  因此逐字节与从前相同——「读侧容错：老定义渲染一像素不变」那条约束在产物这一面也照旧。
 *
 *  **`head` 是标题栏右端那一段**（`panel.filters`，方案 §3.2）：没配筛选器的窗口传空串，
 *  `.pnl-h` 里就只有那枚标题，与从前逐字节相同。
 *
 *  **两个行距不是一个数**：标题栏那条带属于**这个框自己那一层**（`row`，页级就是 60），
 *  内容区那张栅格才是**框里那一层**（`inner`）。传错一个的症状很具体——标题栏高矮不对
 *  （页级窗口只差在有没有内边距上，肉眼容易放过）。 */
function panelHtml(f: PanelFrame, kids = '', head = '', row: number = ROW_PITCH, inner: number = row, order?: number, g: PageGeometry = REPORT_G): string {
  const r = f.outer
  const style = `grid-column:${r.x + 1}/span ${r.w};grid-row:${r.y + 1}/span ${r.h}${narrowOrderDecl(order)}`
  const cls = `pnl${f.bordered ? '' : ' noborder'}`
  const title = f.title
    ? `<span class="pnl-t" style="margin-left:${f.pad}px">${esc(f.title)}</span>`
    : ''
  // 标题栏那几行也按**本层**行距（它是这个框里的一条带，不是页上的一条带）。
  // **内边距关掉时（`pad === 0`）那条下框线不画**（2026-09-26，用户）：子卡的上边这时正好贴着
  // 内容区上沿，线就压在卡自己的边框上——两笔并成一笔还看得见错位。**写成内联覆盖而不是
  // 加一条 CSS 类**：`baseCss` 是无条件整段烘进产物的，加一条规则会动判据 3′ 那份基线；
  // 内联只在「真有这样的窗口」的产物里出现。 */
  const bar = `<div class="pnl-h" style="height:${headerBandPx(f.headerRows, row)}px${f.pad === 0 ? ';border-bottom:0' : ''}">${title}${head}</div>`
  const body = kids
    ? `<div class="pnl-i" style="padding:${f.pad}px"><div class="grid" style="grid-auto-rows:${inner - g.gapPx}px">${kids}</div></div>`
    : `<div class="pnl-i" style="padding:${f.pad}px"></div>`
  return `<div class="${cls}" style="${style}">${bar}${body}</div>`
}

/** 一份**视图壳**（`docs/REPORT-DRILL-VIEWS-PLAN.md` §6.1）：容器里那份必须与画布**同源**，
 *  于是只能由这一段渲染器产出——运行时那条路不认识栅格，另写一份正是「两处实现各自漂移」的起点。
 *
 *  **值一律给空**：壳只画骨架（表格走「无匹配数据」那一格、图造一只带后缀的空容器），真数据由
 *  第二拍 `paintCard` 按当前路径重算。这条是延迟预算：「壳 50ms 内可见」是读者看得见的那一下，
 *  而预渲染一整页的表格是几百毫秒的量级（三态方案 §12 第 80 条）。
 *
 *  几个实参都是**照着坑挑的**，不是随手写的：
 *  - `tabbed = false`：容器是 `#report-app` 的**兄弟节点、在 Alpine 作用域之外**——`x-show` 没人
 *    求值，而 `[x-cloak]` **没人摘 → 整份视图被永久藏住**（打印页那条路走的是同一个豁免）。
 *  - `footTitle = 'none'`：页名由容器头在说（§6.4），壳里再来一遍是重复。
 *  - 副产品：不带 `tabbed` 就不带 `id` 锚点，于是容器里那份视图**不会与正文撞 id**。
 *
 *  **写成 `<template>`**：模板内容是惰性的——不渲染、不进文档树，`document.querySelectorAll`
 *  也看不见它。于是它既不会被 `paintCharts` / `initTables` 当成真落点扫到，也不会被打印或
 *  大屏翻页算进去；而 `innerHTML` 取出来就是一个字符串，正好喂给 `shell.innerHTML`。
 *  它挂在 `#report-inner` **里面**：正文整段被 `__reportUpdate` 换掉时，壳跟着一起换——
 *  预览里改尺寸、挪卡片，容器里那份不用重载就跟着走。 */
function viewShellHtml(page: ReportDoc['pages'][number], cards: CardOpts, doc: ReportDoc): string {
  // 图那一支的容器由**这里**给渲染器：调用方（正文）那条给的是不带后缀的空容器，
  // 容器这份必须带 `BOX_SLOT`（键分不开，两个落点就会互相顶掉）。
  const renderChart: ChartRenderer = (comp, _result, row) =>
    `<div class="chart" data-chart="${esc(comp.id + BOX_SLOT)}" style="height:${chartBoxPx(comp, row)}px"></div>`
  // 组框跟着一起进壳：它是**静态装饰**（不重算、不重画），落在壳里既不用运行时补一遍，
  // 也不怕第二拍 `paintCard` 把它冲掉——它没有 `data-cell` 属性，谁也不认领。
  const body = pageHtml(page, {}, { ...cards, renderChart }, false, 'none', true, BOX_SLOT, panelFrames(doc, page.id), geometryOfDoc(doc))
  return `<template data-view-shell="${esc(page.id)}">${body}</template>`
}

/** 报表正文（标题与页脚之外的全部内容），既是快照的正文，也是**增量更新推的那一份**
 *  （`window.__reportUpdate({ body, charts })`）。
 *
 *  正文整段由 TS 生成、整段替换：渲染器只有这一份。让 iframe 里的脚本拿 values 自己重画
 *  才是真漂移（表格取色、数字格式、页签标记全得再写一遍 JS），也正是上一版「屏幕一套、
 *  导出另一套」的病根。 */
export interface ReportBodyOpts {
  empty?: string
  interactive?: boolean
  chartRenderer?: ChartRenderer
  /** 工具条上那几个词。不注就用快照自带的中文（与分页条那句 `1 / 1` 同语言）。 */
  ui?: ReportToolbarLabels
  /** 产物工具条上读者能拨的那两颗（主题那排、分页/瀑布那排）。**只有带运行时的快照给**——
   *  打印页没有脚本，一排点了不动的按钮比不出一条更糟，与 `filterBar` 同一条纪律。
   *  `theme` / `view` 为 false = 作者把它们锁上了：那颗控件不出，读者改不了。 */
  reader?: { themeName: string; theme: boolean; view: boolean }
  /** 页名出不出，**按形态分开**——两者说的其实不是同一样东西：
   *  分页态那是**顶部那排页签**（它既是页名、也是分页态唯一的页面切换，关掉就整排不出）；
   *  瀑布态那是每页顶上那句 `.ptitle`（打印页没有页签，它那几句归 `flow` 管）。**单页报表**
   *  两样都没有可比的两页，都不出。缺省 = 都出，与从前一样。 */
  showPageNames?: { paged?: boolean; flow?: boolean }
  /** 筛选栏那一块：给了才出（**只有内嵌了 cube 的产物才给**）。预览与应用内那些面不给——
   *  那里没有 cube，出一排点了不动的控件比不出一条更糟。选项是这些 cube 里各条筛选器字典的并集。 */
  filterBar?: { cubes: readonly ReportCubeEmbed[]; labels: ReportFilterLabels }
  /** 有列、但一行不剩时卡片里那句（见 `ReportFilterLabels.noMatch`）。不传 = 沿用 `empty`。 */
  noMatch?: string
  /** 表尾合计行首格那句（见 `ReportFilterLabels.totals`）。不传 = 中文缺省。
   *  与 `noMatch` 分开一个字段而不是共用：两句在同一个格子里出现的位置不同（一个占整行、
   *  一个占首格），混用会在「合计」那一格印出「无匹配数据」。 */
  totalsLabel?: string
  /** 分组小计行首格那句**模板**（见 `ReportFilterLabels.subtotal`）。不传 = 中文缺省。
   *  与 `totalsLabel` 分开一个字段而不是共用：两句都印在表格的**第一格**上。 */
  subtotalLabel?: string
  /** 对比卡那四个表头（见 `ReportFilterLabels.compare`）。不传 = 中文缺省。 */
  compareLabels?: CompareLabels
  /** 表内搜索的两句 + 分页条那句条数（见 `ReportFilterLabels.search` / `searchNone` / `rowsTotal`）。
   *  不传 = 中文缺省。**一起给**：它们是同一件事的几半（表长到要翻页时的三处字），只给一半会让
   *  另一半悄悄退回中文。 */
  searchLabels?: { search: string; searchNone: string; rowsTotal: string; pageSize: string }
  /** 没能物化的那几份源（键 = `dataSources[].id`，值 = 理由）：它们的卡片要挂一句角标。
   *  不传 = 一份都没有，不挂任何角标。 */
  frozen?: { label: string; reasons: Readonly<Record<string, string>> }
  /** 「现在」——`{日期}` 插的是哪一天。**同一次导出里只该有一个**（见那段注释），而正文与
   *  产物的插值底稿（`RuntimeFilter.textVars`）是两份上下文：不注就各取一次时钟。 */
  now?: Date
}

/** 正文的两半：`inner` 就是 `#report-inner` 那一段（`window.__reportUpdate` 推的正是它），
 *  `tabbed` 说明这份正文带没带页签——带页签时外面还要包一层持有 `tab` / `flow` 的父节点。
 *
 *  为什么状态不能就近挂在 `inner` 上：推送走的是 `cur.outerHTML = payload.body`，**整段换掉**，
 *  挂在被换节点上的状态每推一次就被抹一次（预览里改个筛选就跳回第一页）。所以身份归外层的
 *  `#report-app`（见 `snapshotHtml`），这一层只写「点了给谁赋值」。 */
function reportBodyParts(
  reportIn: ReportDoc,
  values: SnapshotValues,
  opts: ReportBodyOpts,
): { inner: string; tabbed: boolean; named: boolean } {
  const empty = opts.empty ?? EMPTY_CELL
  // 「有列但零行」这句只在**有筛选可拨的面**上才与 `empty` 分家：读者能把筛选拨回来，所以
  // 得告诉他「这是你拨出来的」，而不是「这张卡片没有数」。打印页没有筛选栏，两句说的是同一件事，
  // 就用 `empty`（也顺带保住了打印页逐字不变的输出）。
  //
  // **2026-09-27 把这条口径在五个面上对齐了一次**（`REPORT-ENHANCEMENTS-PLAN.md` §22.1）。
  // 量到的现状是：画布 / 长图 / PPTX 三面零行时**表头底下什么都没有**（只有这一面印了一句话），
  // 于是那一轮补的是那三面。补的时候按上面这条既有口径分两族，**不是**让五面说同一句：
  //   · **能拨回来**的两面 —— 产物正文（`cellBodyHtml`，有筛选栏）、设计器画布
  //     （`ReportDesigner` 的 `filterState` 就是它的上游）→ `noMatch`「无匹配数据」；
  //   · **静态交付物**那三面 —— PDF（本函数）、长图（`report-image.tableCell`）、
  //     PPTX（`report-pptx` 的 `spanRow` 那一行）→ `empty`「（无数据）」。
  const noMatch = opts.noMatch ?? empty
  // 合计行那句同样跟着调用方注入的文案走；没注就中文缺省（与 `noMatch`/`empty` 同一条路）
  const totalsLabel = opts.totalsLabel ?? TOTALS_LABEL_CELL
  const subtotalLabel = opts.subtotalLabel ?? SUBTOTAL_LABEL_CELL
  // 表内搜索那两句同一个路数（`component.table.search` 的表才读得到，没注就是源语言缺省）
  const searchLabels = {
    search: opts.searchLabels?.search ?? SEARCH_LABEL_CELL,
    searchNone: opts.searchLabels?.searchNone ?? SEARCH_NONE_LABEL_CELL,
    // 分页条那句条数（2026-09-26）也归这一族：三样都是「表长到要分页才用得上」的词，
    // 走同一个入口进来（`snapshotHtml` 递的是 `opts.filters` 那一份）。
    rowsTotal: opts.searchLabels?.rowsTotal ?? ROWS_TOTAL_CELL,
    // 「每页几行」也是这一族（同一条「表长到要翻页才用得上」的判据），走同一个入口进来
    pageSize: opts.searchLabels?.pageSize ?? PAGE_SIZE_CELL,
  }
  // 对比卡那四个词同样跟着调用方注入的文案走；没注就源语言缺省（与上面两句同一条路）
  const compareLabels = opts.compareLabels ?? COMPARE_LABELS
  const interactive = opts.interactive !== false
  /** **高度「适应内容」的表格**在这里撑高（2026-10-17）：四个渲染面同一条路——HTML/预览/PDF
   *  都从这一个正文生成器出，`layout.h` 一改，下面的卡片由 `packFlowPinned` 顶下去。
   *  没有这种卡片时它原样返回同一个对象，产物逐字节不变。 */
  const report = fitTableHeights(reportIn, values, { interactive, totalsLabel, subtotalLabel })
  const theme = themeOfDoc(report)
  // `pages` 是**全部**页：数据与配置那几趟（`drillMissing` 的角标、逐卡的筛选作用域）
  // 都要看得见视图里的卡片——它们在容器里照样渲染、照样可能缺下钻数据（§8 的反例清单）。
  const pages = report?.pages ?? []
  // 而**显示面**一律走 `vpages`：正文、页签、页数、插值上下文（视图页的 `textVarsOf` 白算一份）。
  const vpages = visiblePages(pages)
  // 屏幕这条路的图表格子留空、由内联的 echarts 现场画（option 另走 `reportCharts`）；
  // 打印页换成 2× 位图，因为打印窗口里跑不了脚本。高度扣掉卡片内边距，与网页版 cellHeight(h) - 40 一致。
  const renderChart: ChartRenderer =
    opts.chartRenderer ??
    ((comp, _result, row) =>
      `<div class="chart" data-chart="${esc(comp.id)}" style="height:${chartBoxPx(comp, row)}px"></div>`)

  // 有页签才有「当前是哪一页」这回事：单页报表的每页都常显，也就不必为此挂一个 Alpine 组件。
  // **按可见页数判**：1 页正文 + 1 页视图的报表，读者手上只有一页，页签与「分页/瀑布」都无从选起
  // （若按全部页判，页签会出、里面只有一枚，还多出一排点了没用的显示态开关）。
  const tabbed = interactive && vpages.length > 1
  const showFlow = opts.showPageNames?.flow !== false
  // 屏幕（含快照）：分页态页名在页签栏里，瀑布态才由每页自己顶一句（`flow`）。带不带这一句
  // **导出时就定死**——产物工具条上那颗「分页名称」勾选框已经删了，屏幕与打印两条路在这里合流。
  // 单页报表两种形态没得比，整段不出。
  const footTitle: FootTitle = !showFlow
    ? 'none'
    : interactive
      ? tabbed
        ? 'flow'
        : 'none'
      : 'always'
  // 分页态那排页签既是页名、也是那一态下**唯一**的页面切换：名字关掉就整排不出（用户要的）。
  // 注意这里只改「画不画那排」，`tabbed` 本身不动——它还得管 Alpine 那套按页显隐与页间距。
  const bar = interactive
    // 页签栏照旧「多页就画」——**显隐改由 body 上那两个类按形态给**（见 `nonameClass`）：
    // 读者会在产物里切形态，哪一态该不该出那排，生成时定不了。
    ? barHtml(report?.report?.name ?? '', pages, tabbed, opts.ui ?? TOOLBAR_LABELS, opts.reader)
    : ''
  // **筛选栏只长在舞台上**（2026-09-27）：它是文档里的一个**筛选器格子**（`type:'filter'`，
  // 位置由作者摆），与别的卡片同一条栅格、同一个渲染路径（见 `componentHtml` 的 `filter` 那一支）。
  // 正文上方原本还有一条**回落栏**（整份文档没有筛选器格子时才出，给存量报表用），**整条退役**：
  // 用户的口径是「筛选器应当是舞台内部的、是可编辑的」，而那条栏在栅格之外——挪不动、选不中、
  // 删不掉，与产物正文里那一条还是两处控件绑同一份选择（拨一处另一处不动）。
  // 存量报表靠**读入时的迁移**补上那一格（`report-migrate.ensureFilterHosts`），所以这里不需要
  // 任何兜底：一份读进来的报表要么本来就有格子，要么已经被补好了。
  //
  // **格子画整份清单，与它长在哪一页无关**（2026-09-27 用户拍板「一律都画，仍然要分窗口级」）：
  // 从前那一刀（被本页窗口列上的就从本页格子里撤下来，判据 3）已撤，所以多页各一个格子时
  // **每格画的是同一排控件**（同一份 `filters`、同一份取值）。作用域那半边**没动**：被窗口列上的
  // 仍然只作用于那个窗口的子树（`panelScopesOf`），所以页面顶上那颗控件拨的是「它自己那份值 +
  // 只喂给那个窗口」——作者要的就是这个（见 `CardOpts.filter` 的说明）。

  // 文本块的插值上下文。**时钟只取一次**：每页各取一次的话，跨零点那次导出会出现同一份产物里
  // 两个「数据截至」日期，而读者无从判断哪个对。所以逐页建 `CardOpts` 时只换 `vars` 那一格，
  // 其余的（渲染器、主题、两句占位、角标解析）整份正文共用。
  // 调用方给了 `now` 就用它：产物里那份底稿（`RuntimeFilter.textVars`）与这份正文必须同一天。
  const now = opts.now ?? new Date()
  /** 声明了阶梯、但内嵌的那份 cube 里**没有**下钻列的那几台卡片。
   *
   *  阶梯会在生成期逐级回退（超限就少一级、连一级都放不下就整个不带），而卡片上看不出来——
   *  读者点了没反应只会以为坏了。复用 `frozen` 那条通道挂一句角标（方案 §5）。
   *  **而「这份产物根本没内嵌 cube」不算降级**：那是「不带筛选栏的产物」或「源没物化出来」，
   *  后者已经由 `frozen` 那句说了，两件事不该拿同一句话说。 */
  const drillMissing = new Set<string>()
  if (opts.filterBar?.cubes.length) {
    for (const p of pages) {
      for (const c of p.components ?? []) {
        if (!drillLevelsOf(c).length) continue
        const embed = opts.filterBar.cubes.find((e) => e.sourceId === sourceIdOfComponent(report, c))
        if (embed && !embed.header.components[c.id]?.drill) drillMissing.add(c.id)
      }
    }
  }
  const frozenOf = (comp: ReportComponent): { label: string; note: string } | undefined => {
    // 这一格所属的源没能物化 → 挂角标。解不出源（`sourceIdOfComponent` 只在源被删时才为空）
    // 就不挂：那时卡片本来就没有数，再叠一句「不随筛选变化」是拿一个错盖另一个错。
    const id = sourceIdOfComponent(report, comp)
    const note = id ? opts.frozen?.reasons[id] : undefined
    if (note) return { label: opts.frozen?.label ?? '', note }
    // 阶梯没物化出来：这句没有第二个理由可讲，所以不给悬停说明（空 title 不出提示框）
    if (drillMissing.has(comp.id)) return { label: opts.filterBar?.labels.drill?.noData ?? '', note: '' }
    // **明细表那颗「明细」角标 2026-09-26 整条退役**（用户：「标题栏上方的内容整体删除掉」，
    // 并指明只删这一颗）。它从前长在表头**上方**（在流里、占 28px）：除了多一层噪音，还把
    // `.cell-body`（`height: 100%`）整块顶出卡片 28px —— 明细表的分页条因此被裁在卡片外面。
    // 它本来要说的那句话（「这几行是导出那一刻的原始行、不随筛选动」）由面板那一栏的 ⓘ 承担。
    // 作者**主动**关掉了「跟随筛选条件」（`drillParams.filters`，§5.4）：同一枚角标、同一格渲染，
    // 换一句文案。**排在源与阶梯之后**：那两条说的是「这一格为什么动不了」，比作者的取舍更靠前。
    if (comp.drillParams?.filters === false) {
      return {
        label: opts.filterBar?.labels.frozenParams ?? '',
        note: opts.filterBar?.labels.frozenParamsNote ?? '',
      }
    }
    return undefined
  }
  const cardsOf = (p: ReportDoc['pages'][number]): CardOpts => ({
    renderChart,
    empty,
    noMatch,
    totalsLabel,
    subtotalLabel,
    compareLabels,
    searchLabel: searchLabels.search,
    searchNoneLabel: searchLabels.searchNone,
    rowsTotalLabel: searchLabels.rowsTotal,
    pageSizeLabel: searchLabels.pageSize,
    headAlign: report.report?.headAlign,
    numberFormats: report.report?.numberFormats,
    theme,
    interactive,
    vars: textVarsOf(report, p, now),
    frozenOf,
    // 筛选器格子要的那三元组。**全是整份共用的**（筛选器是文档级的）：`filters` 是文档那一份，
    // 格子画它全部（2026-09-27 起不再按页撤下），窗口标题栏那一段按 `panel.filters` 里的 id
    // 在同一份上取子集（见 `panelHeadBarHtml`）。
    // 没有 filterBar（打印页、或没配筛选器的调用方）时不给，那一格自己会整格不出、窗口标题栏
    // 那一段也不出（见 `panelHeadBarHtml`）。
    filter: opts.filterBar
      ? {
          filters: report.filters ?? [],
          cubes: opts.filterBar.cubes,
          labels: opts.filterBar.labels,
        }
      : undefined,
  })
  const body = vpages
    .map((p, i) => pageHtml(p, values, cardsOf(p), tabbed, footTitle, i === 0, '', panelFrames(report, p.id), geometryOfDoc(report)))
    .join('')

  // 视图的壳（§6.1）：**每个视图页一份**，摆在这儿是因为正文与它是同一份产物、同一次推送——
  // 容器里那几格要的 `data-cell="<id>@box"` 只有生成期这段渲染器产得出。
  // 只给**会动的面**（`interactive`）：打印页没有运行时，那份壳一个读者都没有（判据 3 那套
  // 基线也就不用管它——那张纸上本来就不许出现容器）。
  const shells = interactive
    ? pages
        .filter((p) => p.drillView === true)
        .map((p) => viewShellHtml(p, cardsOf(p), report))
        .join('')
    : ''

  // 打印页（interactive=false）连 id 都不挂：它没有运行时，也没有谁来推它
  return { inner: `<div${interactive ? ' id="report-inner"' : ''}>${bar}${body}${shells}</div>`, tabbed, named: footTitle !== 'none' }
}

/** 报表正文（标题与页脚之外的全部内容），既是快照的正文，也是**增量更新推的那一份**
 *  （`window.__reportUpdate({ body, charts })`）。
 *
 *  正文整段由 TS 生成、整段替换：渲染器只有这一份。让 iframe 里的脚本拿 values 自己重画
 *  才是真漂移（表格取色、数字格式、页签标记全得再写一遍 JS），也正是上一版「屏幕一套、
 *  导出另一套」的病根。 */
export function reportBodyHtml(report: ReportDoc, values: SnapshotValues, opts: ReportBodyOpts = {}): string {
  return reportBodyParts(report, values, opts).inner
}

/** 逐组件的**维度下限** `n`（`RuntimeFilter.dimsFloor`）。**只收声明了阶梯的图与表**：没阶梯的
 *  卡片在这个功能里是跟随者（KPI、文本块、跨维度的卡片），运行时对它们只做收窄、不问 `n`。
 *  表恒是 1，六种要两维的图是 2——`drillDimsFloor` 是唯一判据，与 sidecar 的 `_drill_dims_floor`
 *  同值（那边拿它拦不合法的定义，这边拿它判可点性，两边不一致会出现「存得进去但画不出来」）。 */
function dimsFloorOf(report: ReportDoc): Record<string, number> {
  const out: Record<string, number> = {}
  for (const page of report?.pages ?? []) {
    for (const comp of page.components ?? []) {
      if (!drillLevelsOf(comp).length) continue
      out[comp.id] = drillDimsFloor(comp)
    }
  }
  return out
}

/** 逐组件的**每一步怎么展开**（`RuntimeFilter.drillHows`，§6.6）。**与 `dimsFloorOf` 同一条门槛**
 *  ——只有声明了阶梯的卡片在里面，而两者同源于同一份 `steps`，所以「有 `dimsFloor` 没 `hows`」
 *  这种半截状态造不出来。
 *
 *  **为什么走产物期字面量、不进 cube 表头**：`hows` 是纯定义的函数、不需要数据，而塞进表头
 *  就动了产物格式（§5.1 的字节布局与 `header.components[]` 的形状）。烘成字面量之后**表头一个字
 *  不动**，老 cube 也能配新 `hows`（两者本来就从同一份 `steps` 派生）。
 *
 *  长度关系：`hows.length === steps.length`；**链尾步**（没有 `to` 的那一步）不贡献 level，所以
 *  有链尾步时 `hows` 比 `levels` 长一级——**别拿 `names` 反推 `hows`**，两边同源不同形。
 *  缺省步是 `原位`。 */
function drillHowsOf(report: ReportDoc): Record<string, DrillHow[]> {
  const out: Record<string, DrillHow[]> = {}
  for (const page of report?.pages ?? []) {
    for (const comp of page.components ?? []) {
      if (!drillLevelsOf(comp).length) continue
      out[comp.id] = normalizeDrill(comp).map((s) => s.how ?? '原位')
    }
  }
  return out
}

/** 产物里**一步的容器配置**（`BOX_STEPS[cid][j]`）。四个键都**只在非缺省那一侧写**：
 *  `members` 空 = 容器里只有发起卡片自己、`view` 缺席 = 容器里展成员集合而不是一份视图、
 *  `kind` 缺席 = 抽屉、`tail` 缺席 = 不是链尾步。 */
export interface BoxStepCfg {
  members?: string[]
  /** 容器里展的那份**视图**（页 id，`docs/REPORT-DRILL-VIEWS-PLAN.md` §6.1）。两个都在时
   *  **`view` 赢过 `members`**（§3.2 拍板 ④）——运行时的读侧就按这个次序认。 */
  view?: string
  /** 开哪种壳（`drillBoxKind` 烘进来的结果）。缺省 `'box'`（抽屉）= 这个键出现之前的行为；
   *  `'modal'` = 弹窗、`'page'` = 页面（铺满视口）。 */
  kind?: 'modal' | 'page'
  /** **链尾步**（定义里没有 `to` 的那一步）。运行时只有一处读它：那个槽位还钻不钻得动
   *  （`canDrill`）。**`how` 自己说不出这件事**——链尾步的 `how` 也是 `抽屉`/`弹窗`，
   *  而**非**链尾步在同一个下标上也可能是容器步（二维图上那一步就不许钻）。
   *
   *  **链尾步能不能点还得看它有没有 `view`**（用户 2026-09-23：「配置了视图就能打开，
   *  没配置点击不做处理」）——那一半读的是同一个对象上的 `view`，不另立一位。 */
  tail?: true
}

/** 逐组件的**容器步配置**（`RuntimeFilter.boxSteps`，§4）：视图、成员集合、以及**开哪种壳**。
 *
 *  **为什么不是 `DRILL_HOWS` 那一份数组**：`hows` 只装「怎么展开」，是 `原位`/`抽屉`/`弹窗`
 *  三个词；视图 id 与成员集合是**另一件事**（作者挑的页/组件），而它们只对容器步有意义——
 *  摊进同一个数组就得给每个 `原位` 步也塞一个空对象，每个产物白背一份。所以单开一条链、
 *  同样的门槛（`drillLevelsOf(c).length`）。
 *
 *  键是**步下标**（`{ "c1": { "1": { view: "v1" } } }`）而不是数组：
 *  步下标在运行时要与 `hows` 的同一个下标对齐（`howAt` 已经那样查表了），数组还得先补洞。
 *  缺省 = 成员为空 = 容器里只有发起卡片自己（§4 的初稿行为）。
 *
 *  **收哪几步**：
 *  - `抽屉` / `弹窗` / `页面` 步恒收（`drillIsBoxHow`）；不是缺省那种壳（`抽屉`）的还多带一个
 *    `kind`（`弹窗`/`页面` 的 `members` 恒空，于是那一条常常只剩一个 `kind`）；
 *  - **容器的链尾步恒收，且带 `tail: true`**——链尾步的身份不是某个键的值，只认这一位；
 *  - `原位` 步与 `结束` 步**一个都不收**：两个都不开容器。`结束` 在链尾时也是（面板写得出来
 *    「这张卡不下钻」，而那道闸是 `canDrill` 的第一句，不靠这张表）。
 *
 *  `kind` **只在非缺省那一侧写**（与 `members` / `view` / `drillView` 同一条纪律）：
 *  于是所有老定义烘出来的 `BOX_STEPS` 与新产物逐字节相同，运行时那边 `|| 'box'` 兜底。 */
function boxStepsOf(report: ReportDoc): Record<string, Record<string, BoxStepCfg>> {
  const out: Record<string, Record<string, BoxStepCfg>> = {}
  for (const page of report?.pages ?? []) {
    for (const comp of page.components ?? []) {
      if (!drillLevelsOf(comp).length) continue
      const steps: Record<string, BoxStepCfg> = {}
      normalizeDrill(comp).forEach((s, j) => {
        const tail = isTailStep(s)
        if (!tail && !drillIsBoxHow(s.how)) return
        // **`结束` 的链尾步也不收**（2026-09-23）：它不是容器——不开、也开不了。进了这张表就只是
        // 多烘一条谁都读不到的 \`{ tail: true }\`（\`canDrill\` 第一句就把它挡住了，那句 \`howAt\`）。
        if (tail && s.how === '结束') return
        const one: BoxStepCfg = {}
        if (tail) one.tail = true
        else if (s.how === '抽屉' && s.members?.length) one.members = [...s.members]
        // 视图（§3.2）：三种容器步都认它，**链尾步尤其**——那一格点开之后容器里装的
        // 就是这份视图，没配它就点不开（`canDrill` 的右半句）。**只在非缺省那一侧写**，
        // 于是老定义烘出来的 `BOX_STEPS` 与新产物逐字节相同。
        if (s.view) one.view = s.view
        const kind = drillBoxKind(s.how)
        if (kind !== 'box') one.kind = kind
        steps[String(j)] = one
      })
      if (Object.keys(steps).length) out[comp.id] = steps
    }
  }
  return out
}

/** 逐卡：**哪几条筛选器不作用于它**（窗口标题栏筛选器的作用域，2026-09-25）。
 *
 *  被窗口的标题栏列上的筛选器（`panel.filters`），只作用于那个窗口的**子树**（`children`
 *  一路往下）。生成期把这件事算成一张**排除表**烘进产物：`{ "c3": ["f_1"] }` = 「f_1 不作用于
 *  c3」。
 *
 *  **为什么烘排除、不烘「谁在谁的链上」**：运行时只需要一句话——把 `sel` 里这几个 id 拿掉；
 *  不必在产物里重现整棵父子树（那棵树在产物里只以渲染壳的形式存在，运行时读不到）。
 *
 *  **没被任何窗口列上的筛选器不产生任何条目**（那就是全局的，今天的行为）⇒ 老产物里这张表
 *  是空的 ⇒ 逐字节不变。
 *
 *  ⚠️ **2026-09-26 修了一次方向**（用户：「窗口中的筛选怎么不起作用了」）。判据的真源是方案
 *  §3.1 ③ 那句话：**「它没被任何窗口列上，或 C 的祖先窗口链里有一个列着它」**——也就是
 *  「被列上的筛选器**作用于那个窗口的子树**」（§2.2）。而这里从前写的是**反过来**：把窗口的
 *  `children` 子树逐个塞进排除表，等于说「这几条筛选器**不**作用于自己的子树」
 *  ——窗口里那几张卡反而吃不到自己窗口的筛选。
 *
 *  **为什么一直没露**：`wrapPanel` 从前**不写 `children`**（D3.8 的决定），于是「圈出来」的窗口
 *  一个子树都没有 ⇒ 这张表恒空 ⇒ 谁也没被排除 ⇒ 看着「筛选是生效的」（它作用到了**所有**卡）。
 *  2026-09-26 建框那条路改成写关系之后，表里第一次真有条目，方向反了这件事当场显形。
 *
 *  现在按方案那条式子算：**逐卡**取它祖先链上所有窗口列着的筛选器（那是它吃得到的），
 *  整份文档被列上的那些里**减去**这一份，就是要给它拿掉的。
 *
 *  ⚠️ **2026-09-27 起「整份文档被列上的」收成「这一页被列上的」**（真机报障：全局筛选器
 *  配置了不显示，只占了一个位置）。收窄是**逐页**的：被第 1 页的窗口列上的 f_1 只在第 1 页
 *  收窄成那个窗口的子树，**在第 2 页它没被任何窗口列上 ⇒ 对第 2 页的卡就是全局的**（第 2 页
 *  格子里那颗控件拨得动）。这条正是「一律都画」之后每个落点都不是死手柄的原因：画在别的页上
 *  的那一份仍然有事可做。（同页上格子与标题栏并存时，格子那一份只拨得动那个窗口——作者在
 *  2026-09-27 认下了这个代价，见 `CardOpts.filter`。） */
export function panelScopesOf(report: ReportDoc): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const page of report?.pages ?? []) {
    // 这一页一个窗口都没列筛选器 ⇒ 这一页的卡一张都不用排除（老产物里这张表是空的，
    // 这一支就是它逐字节不变的理由）。
    const claimed = pageClaimedFilterIds(page)
    if (!claimed.size) continue
    const all = [...claimed]
    const frameIds = frameIdsOf(page)
    for (const c of page.components ?? []) {
      // 这张卡**吃得到**的 = 祖先窗口链（`children` 那条，一路到页）上列过的那些
      const eaten = new Set<string>()
      for (const p of renderChainOf(page, c.id, frameIds)) {
        for (const fid of p.panel?.filters ?? []) if (typeof fid === 'string' && fid) eaten.add(fid)
      }
      const drop = all.filter((fid) => !eaten.has(fid))
      if (drop.length) out[c.id] = drop
    }
  }
  return out
}

/** 这份报表里**明细卡**的组件 id（§22.4）。判据走 `isDetail`（那条 `query.mode` 的唯一一处），
 *  这样运行时不必在产物里再抄一遍那个字符串比较。 */
export function detailIdsOf(report: ReportDoc): string[] {
  const out: string[] = []
  for (const page of report?.pages ?? []) {
    for (const c of page.components ?? []) if (isDetail(c)) out.push(c.id)
  }
  return out
}

/** 这份报表里那几条**指标筛选器**（§22.5）的**定义**，**按源分好**（`RuntimeFilter.mFilters`）。
 *
 *  烘的是定义（`field` 是**指标名**、`op` 是作者定的算子），**不是值**——值是读者状态，
 *  运行时那份 `selection` 里本来就有（键就是这里的 `id`）。少了 `op` 的话产物只能按缺省 `>=`
 *  比，而面板上印的是作者挑的那个符号：一个字的差别、看得见的错。
 *
 *  **按源分**的理由见 `RuntimeFilter.mFilters` 那段：作用范围（`f.sources`）在维度那几档由
 *  sidecar 的 `filterGrain` 把守，这一档没有那道闸，只能在这里分。判据只取「明写的那一份」，
 *  缺省（按字段名自动）不分——那时**卡片自己认不认得这个指标**（视图的 `measures`）才是判据，
 *  而那一层在 `measureHavingOf` 里，逐卡判得比按源判更准。
 *
 *  没有筛选器、或一条 `number` 都没有时回**空对象**（`cubes` 也是空的），老产物因此只多一个
 *  `{}` 常量。 */
export function measureFilterDefsOf(
  report: ReportDoc,
  cubes: readonly ReportCubeEmbed[],
): Record<string, { id: string; field: string; op: HavingOp }[]> {
  const out: Record<string, { id: string; field: string; op: HavingOp }[]> = {}
  const nums = (report?.filters ?? []).filter((f) => f.control === 'number')
  if (!nums.length) return out
  for (const c of cubes) {
    const mine = nums.filter((f) => filterInSource(f, c.sourceId))
    if (mine.length) out[c.sourceId] = mine.map((f) => ({ id: f.id, field: f.field, op: filterOpOf(f) }))
  }
  return out
}

/** 生成期那一份选择里，把这张卡**不该吃**的那几条拿掉——与运行时那段 `scopeSel` **同一张表、
 *  同一条判据**（两处各写一遍就会出现「首屏没作用域、一拨筛选就有了」）。
 *  没有要拿掉的时**原样返回同一个引用**：绝大多数卡片走的都是这一支。 */
export function scopedSelection<T extends Record<string, unknown>>(
  scopes: Record<string, string[]>,
  cid: string,
  sel: T,
): T {
  const drop = scopes[cid]
  if (!drop?.length) return sel
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(sel)) if (!drop.includes(k)) out[k] = v
  return out as T
}

/** 产物里**逐级的点法**（`STEP_ACTS[cid][j]`，2026-09-25「每级都能配那四项」）。
 *
 *  **只收真有 `act` 的步**（与 `boxStepsOf` 同门槛、同写法）：缺省那一档是「往下钻」，写出来只是
 *  给每一级多一个字节；于是**老产物里这张表整个是空的**，而运行时那半句回落照旧把
 *  `comp.onClick` 读出来——老定义逐位不变就是这么来的。
 *
 *  跳转那一档把目标**摊平**进同一条（`to`/`field`/`sources`）：运行时读的是「这一下跳到哪儿」，
 *  不是「这一步的 `jump` 对象长什么样」——与 `BOX_STEPS` 把 `kind`/`view` 摊平同一个理由。 */
function stepActsOf(report: ReportDoc): Record<string, Record<string, StepActCfg>> {
  const out: Record<string, Record<string, StepActCfg>> = {}
  for (const page of report?.pages ?? []) {
    for (const comp of page.components ?? []) {
      if (!drillLevelsOf(comp).length) continue
      const steps: Record<string, StepActCfg> = {}
      normalizeDrill(comp).forEach((s, j) => {
        if (!s.act) return
        const one: StepActCfg = { act: s.act }
        if (s.act === 'jump' && s.jump?.to) {
          one.to = s.jump.to
          if (s.jump.param?.field) one.field = s.jump.param.field
          if (s.jump.param?.sources?.length) one.sources = [...s.jump.param.sources]
        }
        steps[String(j)] = one
      })
      if (Object.keys(steps).length) out[comp.id] = steps
    }
  }
  return out
}

/** 产物里一步的点法（`stepActsOf` 的产物）。`act` 必给——**没有 `act` 的步根本不进这张表**；
 *  `to`/`field`/`sources` 只在 `act === 'jump'` 时出现（缺省那半由运行时现算，见 `jumpInto`）。 */
export interface StepActCfg {
  act: DrillStepAct
  /** 跳转的目标页 id（与 `component.jump.to` 同一个词、同一份校验）。 */
  to?: string
  field?: string
  sources?: string[]
}

/** 每个图形组件的 ECharts option（键是组件 id）。取不到数的组件不在里面——
 *  与 `componentHtml` 的降级是同一条判据（没有行就画占位文案，不画空图）。
 *  `lang` 只喂给图型的内置文字（日历的星期/月份名，见 `chartOption`）。
 *
 *  **这一份是给「会动的那两个面」的**（预览 iframe 与产物）：`{ drill: true }` 让层级图的节点
 *  带上自己的行号，点击才认得出手上这一项是哪一行。静态那三面（PNG / PDF / PPTX）不走这里，
 *  它们直接调 `chartOption` 且不传这一位——所以导出的像素与今天逐字节相同。
 *  可交互的那两个面里，**具体能不能点**由运行时按阶梯与当前深度判（`canDrill`），
 *  不在这里判：那份阶梯是 cube 解出来之后才知道的。
 *
 *  **视图页不在此列**（§8 第 8 条）：这份表是**首屏**要用的 option，而首屏没有容器的格子，
 *  白背一份永远挂不上去的 option。容器里那几张图的 option 由运行时 `paintCard` 按当前
 *  深度现场算（`options[id@box]`），与这里无关。 */
export function reportCharts(report: ReportDoc, values: SnapshotValues, lang?: string): Record<string, unknown> {
  const theme = themeOfDoc(report)
  const out: Record<string, unknown> = {}
  for (const page of visiblePages(report?.pages)) {
    for (const comp of page.components ?? []) {
      const result = values[comp.id]
      // `chart_table` 也在这儿（2026-10-13）：它正文里那个 `data-chart` 容器与图表卡片
      // **逐字同一套**，只是旁边多挂了一张表。不在这儿补一句，产物里那张卡的上半张**永远空着**
      // （容器在、option 没人给，`paintCharts` 扫不到那个键），而下半张表照常画出来
      // ——症状是「一条查询两块，下面有数、上面是白的」。
      if (result?.rows?.length && (comp.type === 'chart' || comp.type === 'chart_table')) {
        // 图例水平对齐：件上没写就吃**报表级**那一档（`report.legendAlign`）—— 与 `headSpecOf(comp, report.headAlign)` 同一条
        out[comp.id] = chartOption(comp, result, theme, lang, { drill: true, legendAlign: legendAlignOf(comp, report?.report?.legendAlign) })
      }
    }
  }
  return out
}

/** 把主题里的 6 位 hex 摊成带透明度的 rgba。悬停那层淡底与光晕用它，设计器里页按钮的悬停底也用它。 */
export function tint(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

/** 把 `fg` 按 `alpha` 压在 `bg` 上，得到**不透明**的合成色。
 *
 *  只在「这一格必须盖住底下滚过去的内容」时才用它——冻结列与合计/小计行各自钉着一层不透明的
 *  卡片底色，而 `--accent-hover` 是**半透明**的：悬停那条规则优先级更高，一 hover 就把那层盖布
 *  换成了纱窗，横向滚动时底下的字于是从冻住的那一列里透出来（2026-09-26 用户：「有冻结列的
 *  时候，hover 行会露出下面被遮盖的内容」）。同一格上的两种底色**只能都是不透明的**。 */
export function overTint(fg: string, bg: string, alpha: number): string {
  const f = Number.parseInt(fg.slice(1), 16)
  const b = Number.parseInt(bg.slice(1), 16)
  const ch = (shift: number) =>
    Math.round(((f >> shift) & 255) * alpha + ((b >> shift) & 255) * (1 - alpha))
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`
}

/** 屏幕快照与打印页共用的样式骨架。缩进保持原样，这样 snapshotHtml 的输出逐字不变。
 *  「两边一起改」的约定就落在这里：任何排版常量改动会同时影响 HTML 导出与 PDF 导出。
 *
 *  颜色全部来自报表主题（`report-theme.ts`）——是**插值**不是字面量，但 business 主题的取值
 *  与改造前逐个相同，所以默认主题下这份 CSS 的输出与从前一字不差（有单测钉着）。
 *  排版常量（字号 14px/1.57、间距 12px、48px 行高）**不进主题**。
 *
 *  **不设 max-width**：屏幕上的两个载体（预览 iframe、分享页）宽度由窗口给，卡在 1180 会让大屏
 *  右侧空一大条。1180 仍活在 `report-chart.ts` 的 `IMAGE_CONTENT_W` 里——那是 PNG 长图与 PDF 的
 *  内容宽度，由它们自己定，不从这里读。
 *
 *  Pico 的变量也在这里接管：149 个 `--pico-*` 全挂在 `:root` 上，喂它们就能让 Pico 自己画的
 *  东西（页签按钮、分页按钮）跟着我们的三套主题走，**不改 Pico 源码**。
 *  但**版面几何仍归我们**：PNG 长图的方向/宽度/行高就是从 report-chart 那几个数字推出来的
 *  （IMAGE_PAD / IMAGE_CONTENT_W / ROW_PX），让 Pico 去定 body 的 padding，五张渲染面里的两张
 *  （PNG / PDF）会当场错位。 */
/** **每一套主题的取色各出一块 CSS 变量**，产物因此自带全部主题——读者在工具条上一拨，只换
 *  `<html data-report-theme>` 这一个属性，整篇的颜色跟着走（连 Pico 的浅/深壳一起）。
 *
 *  块数是**预置那几套（`REPORT_THEME_NAMES` 一条一块），外加作者那一套（C4，只在真有自定义主题
 *  时才多出那一块）**。它用的是同一份实现（`themeVarsBlock`），属性值 `custom`——运行时那边它就是
 *  `THEMES` 这张表里多出来的那个键，拨法与预置那几套一个样，所以「读者能不能切到作者的自定义
 *  配色」这件事上没有第二条路径。
 *
 *  为什么走变量、不逐套生成 CSS：规则本身与主题无关，只有**值**不同。抄几份 style 既是成倍体积，
 *  也让以后每加一条规则都得记得写四遍——总有一遍会漏，而那正是「换个地方看颜色就不一样」。
 *
 *  `color-scheme` 也在这一块里：它是**深色主题唯一碰得到的地方**（Pico 的表单控件按它选浅壳还是
 *  深壳，不带它的话深底产物里的下拉会按浅色画，字色与底色当场反过来）。
 *
 *  值一律从 `REPORT_THEMES` 现取（那里是颜色的唯一真源），此处**不另抄一份色板**；
 *  `--accent-hover` 只能现算——主题表里只存实色，而悬停那层是「同色、降透明度」，每套各一色。
 *  不用 `color-mix`：产物是一份能离线双击打开的 .html，不该指望打开它的浏览器都认新函数。 */
/** 一套主题那一块变量（`themeVarsCss` 与 `customTheme` 那一路共用一份实现）。
 *  抄成两份的话，「自定义」那块的 `color-scheme` / `--accent-hover` 总有一天会漏一处。 */
function themeVarsBlock(name: string, t: ReportTheme): string {
  const c = t.page
  const accent = t.ec.palette[0]
  return `  :root[data-report-theme="${name}"] { color-scheme: ${t.dark ? 'dark' : 'light'};
    --accent: ${accent};
    --accent-hover: ${tint(accent, 0.1)};
    --accent-hover-solid: ${overTint(accent, c.cardBg, 0.1)};
    --page-bg: ${c.bg};
    --page-text: ${c.text};
    --page-title: ${c.title ?? c.text};
    --page-muted: ${c.muted};
    --card-bg: ${c.cardBg};
    --card-border: ${c.cardBorder};
    --row-border: ${c.rowBorder};
    --head-bg: ${c.headBg};
    --tone-bad: ${t.tone.bad}; }`
}

export function themeVarsCss(custom?: ReportTheme, active?: string): string {
  // 铺的仍是「选择器上那一批」（共享 96 套）；**当前用的是老主题时也给它一块**，否则产物里
  // 那个 `data-report-theme="老名字"` 指不到任何变量、整篇静默回落 `:root` 缺省。
  const names = [...REPORT_THEME_NAMES]
  if (active && active !== CUSTOM_THEME_NAME && !names.includes(active) && REPORT_THEMES[active]) names.push(active)
  const blocks = names.map((name) => themeVarsBlock(name, REPORT_THEMES[name]))
  // 作者那一套（C4）**排在最后、且只在真有的时候出现**：预置那几块的次序与内容因此只随
  // `REPORT_THEME_NAMES` 动（判据 3′ 那条基线钉的就是这件事——**加减主题会让它变长，
  // 那是要重取基线的，不是回归**）。读者拨到它时属性值是 `custom`，它指的就是这一块。
  if (custom) blocks.push(themeVarsBlock(CUSTOM_THEME_NAME, custom))
  return blocks.join('\n')
}

/** 产物运行时那份主题表（`THEME_LABELS` 的邻居，见 `themeRuntimeJs`）。
 *
 *  **没有自定义主题时返回的就是 `REPORT_THEMES` 本身**——不是一份拷贝。产物里
 *  `var THEMES = <字面量>` 的字面量因此逐字节不变（多一个键就是 sha256 变），
 *  读者工具条上那几项的顺序也仍是 `REPORT_THEME_NAMES` 那个顺序。
 *
 *  有自定义时才多一项 `custom`，值就是**这个文档解析完的那一套**——它已经把基础主题与
 *  逐格覆盖合过了（`resolveTheme`），所以运行时那边一个字都不用改：
 *  `applyTheme` / `themePickInto` / `redraw` 全是按 `THEMES` 这张表干活的。 */
/** 产物运行时那份主题表（`THEME_LABELS` 的邻居，见 `themeRuntimeJs`）。
 *
 *  **只装选择器上那一批（共享 96 套）**，外加：当前用的老主题（老报表还在用，得能渲染与回切）、
 *  作者那一套（C4）。不把整张表都塞进去——老 59 套已经不在选择器上，装进去只是白背体积。 */
function runtimeThemesOf(custom?: ReportTheme, active?: string): Record<string, ReportTheme> {
  const out: Record<string, ReportTheme> = {}
  for (const name of REPORT_THEME_NAMES) out[name] = REPORT_THEMES[name]
  if (active && active !== CUSTOM_THEME_NAME && !out[active] && REPORT_THEMES[active]) out[active] = REPORT_THEMES[active]
  if (custom) out[CUSTOM_THEME_NAME] = custom
  return out
}

/** 与 `runtimeThemesOf` **配对**的那份名字表。两处的判据必须同源（同一个 `custom` 值）：
 *  多一份主题却少一个名字，读者工具条上那一项印的就是键名 `custom`。
 *
 *  缺省词走调用方注进来的那一份（`ReportToolbarLabels.themes.custom`，设计器与分享页都从
 *  i18n 取），没注时回落 `TOOLBAR_LABELS` 里那个词——**它只在这一条路上生效**，不进产物。
 *
 *  **没有自定义主题时，那一个键要现摘掉**：调用方多半是把整张 `ui.themes` 注进来的，而
 *  `TOOLBAR_LABELS.themes` 里就有 `custom`（它只该在真要带第五块变量时才出现）。不摘的话
 *  每一份产物都多带一句没有主题可指的话——`var THEME_LABELS` 多一个键就是 sha256 变，
 *  判据 3′ 那四条基线当场全红。 */
function themeLabelsOf(ui: ReportToolbarLabels, custom?: ReportTheme): Record<string, string> {
  const { custom: word, ...named } = ui.themes
  return custom ? { ...named, [CUSTOM_THEME_NAME]: word ?? TOOLBAR_LABELS.themes.custom } : named
}

/** 窄屏那一档**曾经**有个栅格下限（`docs/REPORT-D4-RESPONSIVE-PLAN.md` §3.2 甲的约束 2，
 *  `Math.ceil(IMAGE_CONTENT_W * 0.6)` = 708px）。**2026-09-27 随甲一起删掉了**（换成乙＝单列
 *  堆叠，见 `baseCss` 里窄屏那一档的注释）：乙根本不钉宽度，下限没有落脚点。
 *
 *  删掉而不是留着不管：留着就是一个**没有读者**的常量，而它恰恰是最容易被误当成「窄屏的
 *  规矩」的那一个——谁在别处再引一次，甲就悄悄复活了。 */

/** 触屏上「点得中」的下限（px）——`docs/REPORT-D4-RESPONSIVE-PLAN.md` §3.3 那个 44。
 *
 *  按手指的接触面取：成人指尖大约 9mm，在 1x 的 CSS 像素上落到 34px 上下，各家可用性
 *  下限往上取一档（Apple HIG 44pt / Material 48dp）——44 是这一面通行的那个数，
 *  **不是这一仓量出来的**（产物没有真机读数，见 §1）。
 *
 *  用途只有一处：图上那支「整列可点」兜底的**窗口下限**（`bandAt`）。表那一头不需要它
 *  ——`<tr>` 整行早就可点，而行的**高度**（实测 31.41px）改不得：那是作者的版面
 *  （§3.3「而不是把格子画大」）。 */
const COARSE_HIT_MIN = 44

/** 快照那份基础样式。**页几何进那几个数**（第 1 期）：栅格三件套（列数/行高/gap）与页间距
 *  两档都从 `g` 取，报表取出来逐字不变（12 / 48 / 12 / 24），所以判据 3′ 那份基线一个字节不动。
 *
 *  **这个函数是无条件整段烘进产物的**（见 `panelHtml` 那条注释）：改它等于改所有产物的字节，
 *  别在这里加「只在某些产物里出现」的规则——那种要写成内联样式。 */
function baseCss(g: PageGeometry): string {
  return `  :root { color-scheme: light;
    /* 容器壳与遮罩的开合时长。**运行时那边有一个同值的 \`BOX_ANIM_MS\`**（paintBox 里推迟清
       内容用的）——两边必须一致，对不上就是「壳滑到一半内容先没了」。
       280ms 是**给页面壳那一下整屏位移定的**（2026-09-24：\`translateY(100%)\` 要走一整屏，
       220ms 冲得太急）；抽屉与弹窗跟着一起放宽——三者同一个时长比「各调各的」好记，
       280 也还在各家抽屉/弹窗的常规区间里（200~300ms）。 */
    --sp-box-ms: 280ms; }
  /* 🔴 **Pico 那批变量必须挂在 \`:root[data-report-theme]\` 上，不能光写 \`:root\`。**
     Pico 自己的浅色变量长在 \`:root:not([data-theme=dark]), [data-theme=light]\` 上——\`:root\` 加一个
     \`:not([…])\` ＝ **(0,2,0)**，而光秃秃的 \`:root\` 只有 (0,1,0) ⇒ **亮主题下这二十来条覆盖一条都
     没生效**：页签与「分页 / 瀑布」那两颗实心丸一直是最初那支 Pico 蓝 \`#0172ad\`，换哪套浅色主题
     都纹丝不动；**深色主题下我们反倒赢**（Pico 那条 \`[data-theme=dark]\` 也是 (0,1,0)，且在产物里
     排在我们前面 ⇒ 同分看先后）。用户 2026-10-14 报的「亮主题没有跟随变化，深色主题有变化」正是
     这条不对称（判据＝截图里「概览」那颗 \`#0172AD\` 的丸，而 violet 的 accent 是 \`#7c3aed\`）。
     \`[data-report-theme]\` 也是 (0,2,0)、与 Pico 那条同分，而我们排在它后面 ⇒ 两档都赢。
     ⚠️ \`color-scheme\` **不搬进来**：那一位得听**每条主题自己那一块**（\`themeVarsBlock\`，同样
     (0,2,0) 但排得更靠前）的，搬进来会把深色主题压成浅色。
     ⚠️ 产物 \`<html>\` 上 \`data-report-theme\` 是必写的（两处文档生成器都写了），这条选择器落不空。 */
  :root[data-report-theme] {
    --pico-font-family: -apple-system, "Segoe UI", "Microsoft YaHei", Roboto, Arial, sans-serif;
    --pico-line-height: 1.57;
    --pico-border-radius: 8px;
    --pico-primary: var(--accent);
    --pico-primary-background: var(--accent);
    --pico-primary-border: var(--accent);
    --pico-primary-hover: var(--accent);
    --pico-primary-hover-background: var(--accent);
    --pico-primary-hover-border: var(--accent);
    --pico-color: var(--page-text);
    --pico-background-color: var(--page-bg);
    --pico-muted-color: var(--page-muted);
    --pico-muted-border-color: var(--card-border);
    --pico-card-background-color: var(--card-bg);
    --pico-card-border-color: var(--card-border);
    --pico-form-element-color: var(--page-text);
    --pico-form-element-background-color: var(--card-bg);
    --pico-form-element-border-color: var(--card-border); }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  [x-cloak] { display: none !important; }
  /* 🔴 **底色要铺满整幅画布**（用户口径 2026-10-09：「预览时候的背景要铺满，当前只显示了有内容
     的高度」）。这条本来该由 Pico 那句 \`:where(:root){background-color:var(--pico-background-color)}\`
     负责，而它的变量又被 Pico 自己那句 \`:root:not([data-theme=dark])\` 盖回 \`#fff\`（两个伪类的
     特异度，压得住我们那条只有 \`:root\` 的覆盖）—— 于是 \`html\` 是白的，下面那句 body 的底色
     也就**不再往画布上传**（html 自己有底色时 body 的不传播），只在 body 那个盒子里画：
     短报表下面于是留下一大片白，而设计态画布与打印页两边都是铺满的（那两处 html 没有底色）。
     直接给 \`html\` 一条自己的：\`(0,0,1)\` 压得住 Pico 的 \`:where()\`（0,0,0），
     浅色深色两套都跟着 \`--page-bg\` 走。 */
  html { background: var(--page-bg); }
  /* 12px 是一份节奏，不是一个随手数：外框、工具条到正文、页与页、末页到页脚，全是它。
     这个数来自**设计态画布**那栏的 padding:12 —— 产品上要的是「所见即所得」，两边同一个数
     才不会一切到预览就整篇平移 8px（栅格 gap 12 本来就是两边共用的）。 */
  body { margin: 0; padding: 12px; background: var(--page-bg); color: var(--page-text);
         font: 14px/1.57 -apple-system, "Segoe UI", "Microsoft YaHei", Roboto, Arial, sans-serif; }
  /* 顶部工具条：报表名 → 页签轨道 →（右）显示模式、全屏。做成一张**吸顶卡片**：
     页数一多就得滚很久，而工具条是回到「另一页 / 另一种看法」的唯一入口，跟着滚走就找不回来了。
     卡片底要实心——正文从它下面穿过去（z-index 保证压在上面）。
     卡片上下那两截留白归**吸顶这只盒子**自己的 padding，不归 margin：margin 是盒子外面的东西，
     吸顶时并不跟着盒子走——滚起来之后卡片直接贴住视口顶边、正文紧贴卡片下沿钻出来，上下两截
     留白一起没了。做成 padding 就是盒子的一部分，跟到哪儿都在；底色取页面底色，正文才不会从
     那两条缝里露出来。负的上外边距抵掉 body 那 12px：这份留白改由工具条自己出，不滚时与从前
     逐像素一致。 */
  .bar { position: sticky; top: 0; z-index: 5; margin: -12px 0 0; padding: 12px 0; background: var(--page-bg); }
  .bar-in { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 8px 12px;
            background: var(--card-bg); border: 1px solid var(--card-border); border-radius: 8px; }
  .doc-title { min-width: 0; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
               font-size: 15px; font-weight: 600; }
  /* 右组不参与收缩：让出去的该是报表名（它可以省略号收口），不是按钮——按钮一被挤窄，
     「全屏」两个字就折成两行。窄到一行放不下时靠 .bar 的 flex-wrap 整组掉到第二行。 */
  .bar-right { display: flex; align-items: center; gap: 8px; margin-left: auto; flex: none; }
  /* 下钻面包屑栏（设计见 docs/REPORT-DRILLDOWN-PLAN.md §6.1）：工具条卡片**底下的第二行卡片**。
     深度为 0 时整条不出现；一旦有源被下钻，它就贴着工具条长出来，写明「现在是哪条路」，
     并给出回退的两颗键。**一份源一行**：左边是源的逻辑名，中间是逐级的面包屑，右边是两颗回退键。
     单独一张卡片（而不是塞进 .bar-in）是因为它随时会多行：源一多，两者挤在同一行会把工具条撑得很高，
     而工具条是吸顶的，每一像素都常驻视野。 */
  .dbar { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; padding: 8px 12px;
          background: var(--card-bg); border: 1px solid var(--card-border); border-radius: 8px; }
  .dbar[hidden] { display: none; }
  /* 行要能换行：窄屏上一条长路径 + 两颗键放不下时，回退键整块掉到下一行，而不是把药丸压扁 */
  .dbar-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  /* 源的逻辑名：与页面标签同一档灰——读起来是「这一行说的是谁」，不是一枚可点的东西。
     「源名：」的那个冒号由运行时拼在文本里，不写在 CSS 里：产物是双语的，标点也得跟着走。 */
  .dbar-src { flex: none; font-size: 12px; color: var(--page-muted); }
  /* 「这一份重画得慢」那句话：**先说出来再让人等**。它跟源名同一档灰、同一档字号——它说的是
     这条路的路况，不是一条要读的告警；跟在源名后面，读者点完抬眼就看见「慢」是哪一份的慢 */
  .dbar-note { flex: none; font-size: 12px; color: var(--page-muted); }
  /* 面包屑每一级：一颗**可点的药丸**（点它 = 退到这一级之前，等于把右边那枚「上一层」多按几次）。
     底走轨道灰、字走正文色，与工具条那排页签同一个观感。末一级是**当前级**，用 span 画、不出指针——
     退到「当前级之前」是无事发生，给它一个像是能点的样子只会骗人多点一下。 */
  .dbar-crumb, .dbar-act { width: auto; margin: 0; padding: 2px 8px; font-size: 12px; line-height: 1.6;
         white-space: nowrap; border: 0; border-radius: 6px;
         --pico-background-color: var(--head-bg);
         --pico-border-color: transparent; --pico-color: var(--page-text); }
  .dbar-crumb { background: var(--head-bg); }
  .dbar-crumb[aria-current="true"] { --pico-color: var(--pico-primary); font-weight: 600; }
  .dbar-crumb:hover, .dbar-act:hover { --pico-background-color: var(--accent-hover); --pico-color: var(--page-text); }
  /* 级与级之间那枚箭头：只作分隔符，不做按钮——路径里「哪几段能点」必须一眼看清，
     给分隔符加上悬停反馈就等于把每一段都变成疑似的落点 */
  .dbar-sep { flex: none; font-size: 12px; color: var(--page-muted); }
  /* 两颗回退键捆在一起推到行尾：它们动的是**整条路**，与左边那串逐级的药丸不是一回事，
     中间留出的一段空档就是这道分界 */
  .dbar-acts { display: flex; align-items: center; gap: 4px; margin-left: auto; flex: none; }
  /* 联动收窄条（T10）：工具条下**第三行卡片**，与面包屑栏同一个观感、同一个位置纪律，但说的是
     另一件事——面包屑记「走到第几层」，它记「拿哪一格当条件」。有收窄时才出现（生成期按「有没有
     当筛选器的卡片」决定出不出现这只壳），**一份源一行**：源名 + 压在这一份源上的几枚条件。
     它必得存在：收窄不进面包屑，没有这一条，读者没有任何地方看得见「这几个数是被谁筛过的」。 */
  .nbar { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; padding: 8px 12px;
          background: var(--card-bg); border: 1px solid var(--card-border); border-radius: 8px; }
  .nbar[hidden] { display: none; }
  .nbar-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  /* 「这几枚是什么」那句：与 .dbar-note 同一档灰，但它是**常驻**的说明（面粉屑那条只在慢的时候
     才出），所以不跟源名抢位——它是这一行的开头，不是旁注 */
  .nbar-note { flex: none; font-size: 12px; font-weight: 600; color: var(--page-muted); }
  .nbar-src { flex: none; font-size: 12px; color: var(--page-muted); }
  /* 一枚条件 = 一颗**带 ✕ 的按钮**（点它撤掉这一条）：收窄条同时也是唯一的显式撤除出口。
     观感与面包屑那几颗同款（底走轨道灰、字走正文色），免得同一处出现两种药丸 */
  .nbar-chip { width: auto; margin: 0; padding: 2px 8px; font-size: 12px; line-height: 1.6;
         white-space: nowrap; border: 0; border-radius: 6px;
         --pico-background-color: var(--head-bg);
         --pico-border-color: transparent; --pico-color: var(--page-text); }
  .nbar-chip:hover { --pico-background-color: var(--accent-hover); --pico-color: var(--page-text); }
  /* 整行末尾那颗「清除全部收窄」（C3）：**它不是一枚标签**，所以不长成胶囊——与前面那几枚
     分得开，读者一眼看得出「这几颗是条件，那颗是动作」。底色透明、字走轨道灰，悬停才亮。 */
  .nbar-clear { width: auto; margin: 0; padding: 2px 8px; font-size: 12px; line-height: 1.6;
         white-space: nowrap; border: 0; border-radius: 6px;
         --pico-background-color: transparent; --pico-border-color: transparent;
         --pico-color: var(--page-muted); }
  .nbar-clear:hover { --pico-background-color: var(--accent-hover); --pico-color: var(--pico-primary); }
  /* 容器（设计见 docs/REPORT-DRILL-MODES-PLAN.md §4、下钻视图方案 §4.2、下钻容器方案）：产物里
     **第二块固定壳**，**一种状态机、三种壳**——data-kind="box" 从右侧滑上来、data-kind="modal"
     居中弹出来、data-kind="page" 铺满整个视口。壳由**被点那一步**决定（作者定，读者不选），
     三种壳的关闭路径、状态机、重画纪律逐字相同，所以这里只分流**几何**：
     其余（背景、层级、滚动方式）三条规则共用。
     z-index 70 压在浮层（60）与遮罩（69）之上：容器开着时拨面包屑、改筛选，落点都该落在容器上。
     它挂在 **body 那一层**（不进 #report-inner）：大屏态那块画布带着 transform（缩放铺满），
     fixed 壳落进那个子树里会跟着一起被缩放，位置与字号同时跑偏。
     长内容的滚动交给 .sbox-body，容器自己不出滚动条（出了就是两层滚动条）——弹窗那一支靠
     max-height + height: fit-content 做到同一件事。 */
  /* 遮罩：三种壳共用（**模态**，用户 2026-09-23 拍板，推翻 §4.2 那三条「不做遮罩」的理由）。
     点它 = 关（委托最后一支认的就是「没点到任何控件的那一下」）；它**不带 data-box**——
     那是壳的身份（选择器与 closest 全靠它），带上就互相认错。
     滚轮与触摸在它上面**吃掉**：不然一滚就把底下的画布滚走了，而模态的语义是「这一屏归容器」。

     **样式取一个定值**（用户 2026-09-24：「改成比较通用的，就是大部分使用的样式」→ 同日
     「遮罩还是加上磨砂，不要计算，固定」→ 同日「透明度改为 0.7」→ 同日「0.8」→ 同日「0.95」
     → 同日「把 blur 移除掉」→ 同日「0.65」→ 同日「改成 0.8 就行」→ 同日「再加磨砂效果」
     → 同日「透明度改成 0.6」→ 同日「磨砂 0.8、透明度 0.5」→ 同日「磨砂 0.5」→ 同日
     「帮我设计一个效果比较好的磨砂和透明度」→ 同日「背景太模糊了，效果不好」→ 同日
     「磨砂变成 5」→ 同日「去掉磨砂，透明度改成 0.7」→ 同日「0.85」→ 同日「0.9」）：
     **一块纯色** rgba(0, 0, 0, .9)，**没有磨砂**——第十一条删过的那两条声明，这一条又删了一次。
     **深浅不跟主题走**——中间短暂挂过一条 :root[data-theme="dark"] 的换档规则（暗底抬到 .75，
     按相对亮度比与浅底对齐），用户看过之后要的是「固定」，于是撤掉：**一种遮罩，换哪套主题都一样**。
     **这一档回到了「只压暗」那条路**，也就是第五条那一版的形状（一块纯色、不磨砂），
     只是数从 .5 换成了 .7。那条路的脾气如实记在这儿，免得下轮当成新发现：
     按 ①′ 那套相对亮度比，**.9 时浅底掉到 1/94、暗底 1/10.8（差 8.7 倍）**——深底那边
     **同一个数压下去的效果明显弱**（深底本来就没什么余量可压，这正是 ①′ 那条规则想治的病）；
     **而且这条落差是跟着 alpha 一起放大的**：.7 时 3.2 倍、.85 时 7.2 倍、.9 时 8.7 倍、
     .95 时 13 倍——第十轮就是顺着这条路一路加到 .95 收场的。这一条比各家默认那一条窄带
     （.32~.5）高了四五档，深底那一套主题上要注意「压下去还剩多少」。
     **第十八到第二十条试过「底色 .45 + 磨砂 16 / 10 / 5px」那一版，用户看完实物的顺序是
     「背景太模糊了」→「磨砂变成 5」→「去掉磨砂」，整层撤掉**。那一版按「磨砂挑大梁、底色
     只托底」推出来的口径**作废了，但里头两条事实仍然成立，留档**：
     （一）**这两个数分工不同**，alpha 管压暗、磨砂管失焦——真正让人认出「这层现在是死的」
     的是后者，**跟底色配多黑无关**；只压暗不糊，底下的字就还读得出来（第十轮那几档就是，
     用户原话「背景的内容还是清晰可见」）。
     （二）**糊度那条线的观感跟着底色走，不是个定数**：同样的半径，底色越浅越显眼
     （所以 .45 那一档上 16px 就「太模糊」了）。**跨底色套用旧读数会得出跟实物相反的结论。**
     **第八到第十条那条路是「一路加大 alpha」走到的**（.5 → .7 → .8 → .95，不是算出来的），
     .95 那一档遮罩基本就是纯黑、底下什么都不剩；第十一条正是拿这一点撤的磨砂——95% 的黑
     盖上去，那 10px 的模糊能透上来的只剩 5%、肉眼分不出。**那句只在 .95 那一档成立**，
     第十四条把它加回来是对的；第十八到第二十条又是另一回事（那时底色只有 .45，模糊是看得见的，
     用户嫌的是「太模糊」，不是「看不见」）。
     **现在这一层没有任何滤镜合成**：第十一条之后那笔开销结清过一次，第十四到第二十条又付了
     一遍，这一条再结清。**值仍旧写死成不计算的定值**，不为它加任何按主题或按性能的分支。
     前面那几轮（.34 → .55 → .38 → .55+blur16 → +blur10 → 纯 .5 → .5+blur10 → .7+blur10
     → .8+blur10 → .95+blur10 → .95 → .65 → 无磨砂的 .8 → .8+blur10 → .6+blur10 → .5+blur8
     → .5+blur5 → .45+blur16 → .45+blur10 → .45+blur5 → 无磨砂的 .7 → .85）连同「减小透明度」
     那次读反，都留在 git 与计划文档里。 */
  .sbox-mask { position: fixed; inset: 0; z-index: 69; background: rgba(0, 0, 0, .9);
               transition: opacity var(--sp-box-ms) ease, display var(--sp-box-ms) allow-discrete; }
  /* 遮罩也跟着淡（与壳同一个时长）：壳在滑、它一下子冒出来，两件事就读成两件事了 */
  .sbox-mask[hidden] { opacity: 0; }
  /* **一次只有一根滚动条**（2026-09-24 用户：「主页窗口有滚动条，抽屉 /页面 里面的视图超高
     也出滚动条，这个体验很差」）。容器一开就把主文档冻住，不冻的话两处同时难看：
     ① 抽屉贴的正是右边缘，外面那根滚动条紧挨着它自己那根——**两根并排、一死一活**；
     ② 页面壳铺满整个视口（inset: 0），可视口右边却还露着主文档那根，读起来像「没铺满」。
     冻住之后滚动只发生在壳里，滚轮在壳里滚到头也不会漏到底下的画布上（与遮罩吃滚轮是一件事，
     只是这一层连键盘、滚动条拖拽一起管了）。

     **冻之前先量、再垫一层等宽的补白**：overflow: hidden 一挂，视口不再让出滚动条那一条，
     正文会**当场横向铺开 15px**——底下每一张图都挂着 ResizeObserver，这一铺就是全场重画。
     补白把正文按回原来的宽度（--sp-sbw 由运行时在**挂类之前**量好；没有滚动条时是 0，
     补白也就等于没有）。\`.sbox\` 是 fixed、按视口定位，**不在正文那一层**，不受这层补白影响：
     壳照旧贴到真正的边——页面壳因此是真的铺满。

     放回来的时机不在这儿，在运行时（见那句 lockScroll(false)）：早一步放，视口当场窄 15px，
     正在滑出去的那只 fixed 抽屉会跟着往左跳一下。 */
  html.sbox-lock { overflow: hidden; }
  html.sbox-lock body { padding-right: calc(12px + var(--sp-sbw, 0px)); }
  /* 壳与遮罩的**开合动画**（2026-09-23 用户：「页面 / 抽屉 / 弹窗需要动画效果」）。
     做法是**纯 CSS 的离散过渡**：display 挂上 allow-discrete 之后，hidden 一到，浏览器会先把
     元素留在屏幕上跑完 opacity / transform，再真正 display:none——**退场因此不需要 JS 配合**
     （入场起点由 @starting-style 给）。代价只有一条：**清内容要等动画走完**，不然滑出去的
     是一只空壳，所以运行时那句 shell.innerHTML = '' 推迟了 BOX_ANIM_MS（paintBox 那处）。

     **换箱不重放动画**——这是对的，也是白拿的：paintBox 换箱时 hidden 一直是假，而
     @starting-style 只在「从 display:none 变可见」那一下生效，屏幕上是「内容换了」。
     data-kind 会跟着换，但三种壳的**静息值相同**（opacity 1 / transform none），换档不会
     插值出怪动作，只有几何（宽、inset）照旧瞬间到位。

     认不得 @starting-style / allow-discrete 的内核（老 Safari）**退回今天的样子**：
     开关是瞬时的，谁也不缺一块。 */
  .sbox { position: fixed; z-index: 70; display: flex; flex-direction: column;
             background: var(--card-bg);
             transition: opacity var(--sp-box-ms) ease,
                         transform var(--sp-box-ms) cubic-bezier(.22, .61, .36, 1),
                         display var(--sp-box-ms) allow-discrete; }
  /* 焦点圈：壳是**程序化聚焦**的（tabindex="-1"，为的是让壳里那几颗键从这一屏开始算），
     浏览器就老老实实给它画一圈 outline——用户看到的那句「四周好像有 focus 样式」就是它。
     壳不是一件可点的东西，这一圈既不该有、也挡不住任何操作，收掉。 */
  .sbox:focus, .sbox:focus-visible { outline: none; }
  /* 退场：hidden 一挂就走到这里，三种壳各自退回自己的入场位（与下面 @starting-style 对称） */
  .sbox[hidden] { opacity: 0; }
  .sbox[data-kind="box"][hidden] { transform: translateX(100%); }
  .sbox[data-kind="modal"][hidden] { transform: scale(.965); }
  .sbox[data-kind="page"][hidden] { transform: translateY(100%); }
  /* 入场起点。只写这三条——静息值由上面 .sbox 给，这里不重复声明 */
  @starting-style {
    .sbox[data-kind="box"] { transform: translateX(100%); }
    .sbox[data-kind="modal"] { opacity: 0; transform: scale(.965); }
    .sbox[data-kind="page"] { opacity: 0; transform: translateY(100%); }
  }
  /* 系统里关了动效就别动：壳的进出是**装饰**，不是信息（这一屏是什么，靠位置与标题认）。
     那两条 **animation** 也一并归零——它们在同一个开关下（\`animation-duration: 0s\` 会让
     它跑完但看不见，\`none\` 更干脆：连帧都不排）。 */
  @media (prefers-reduced-motion: reduce) {
    .sbox, .sbox-mask { transition-duration: 0s; }
    .sbox-body { animation: none; }
  }
  /* 抽屉：宽 min(560px, 46vw)、上下贴边，**只盖右半边、不推挤主画布**——推挤会让整页重排，
     而重排的成本与「下钻秒回」直接冲突。
     **不描边、只投影**（用户 2026-09-23：「四周不要有边框……应该加阴影效果」）：遮罩调浅之后，
     把壳从画布上「抬起来」的是影子，不是一道边——描边读起来像一块贴上来的补丁，影子才是层高。
     原来那道 1px 的 border-inline-start 因此撤掉，影子加宽加实接它的班（三种壳同一档）。 */
  .sbox[data-kind="box"] { inset-block: 0; inset-inline-end: 0; width: min(560px, 46vw);
             box-shadow: -22px 0 56px rgba(0, 0, 0, .34); }
  /* 弹窗：居中、比抽屉宽一倍（视图是一整页 12 栏的卡片，抽屉那 560 装不下）。
     高度靠 max-height + fit-content，长内容交给 .sbox-body 自己滚。 */
  .sbox[data-kind="modal"] { inset: 0; margin: auto; width: min(960px, 88vw);
             max-height: 84vh; height: fit-content; border-radius: 10px;
             box-shadow: 0 28px 72px rgba(0, 0, 0, .38); }
  /* 页面：**铺满整个视口**（用户 2026-09-23：不给「全屏」开关，直接是一种壳）。没有边框、
     没有圆角、**也没有投影**——四周就是视口边，影子没地方落，画了也看不见。
     动画走**整屏从下方升起**（\`translateY(100%)\`，退场沉回下沿）。这一支换过三次：
     最初**只淡**（理由是「它就是把这一屏换掉了」）→ 2026-09-24 补 14px 上浮（纯淡入在一整屏上
     读起来像没动画）→ 同日用户说「**把页面换个动画**」，从三个候选里挑了这一个
     （另两个是「从右侧推入」与「放大落定」）。**它也是三种壳里唯一走满一整屏的那一个**，
     所以 \`--sp-box-ms\` 跟着从 220 提到 280：整屏位移在 220ms 里冲得太急。
     遮罩在它底下看不见（它自己就盖住了整个视口），但照旧同进同出：那一位管的是「点外面 = 关」，
     而这一支没有「外面」，出口只有 ✕ 与 Esc 两颗。 */
  .sbox[data-kind="page"] { inset: 0; width: auto; max-width: none; max-height: none;
             border: 0; border-radius: 0; box-shadow: none; }
  /* 铺满之后成员块那张图不能还按抽屉那 220px 高：那一档是给 min(560px,46vw) 那点宽度配的，
     在一整屏里就是一条缝。视图那一支不用管——它走的是正文那套 12 栅格，行高自带。 */
  .sbox[data-kind="page"] .sbox-chart { height: min(60vh, 520px); }
  @media print { .sbox, .sbox-mask { display: none !important; } }
  .sbox-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px;
                  border-bottom: 1px solid var(--card-border); }
  .sbox-title { font-size: 14px; font-weight: 600; }
  /* 关闭键推到行尾：它退的是整块屏，与标题不是一件事（同 .dbar-acts 那条理由） */
  .sbox-x { width: auto; margin: 0 0 0 auto; padding: 2px 8px; font-size: 13px; line-height: 1.6;
               border: 0; border-radius: 6px; --pico-background-color: var(--head-bg);
               --pico-border-color: transparent; --pico-color: var(--page-text); }
  .sbox-x:hover { --pico-background-color: var(--accent-hover); --pico-color: var(--page-text); }
  .sbox-body { flex: 1; min-height: 0; overflow: auto; padding: 10px 12px;
                  display: flex; flex-direction: column; gap: 8px;
                  animation: sp-sbox-in var(--sp-box-ms) cubic-bezier(.22, .61, .36, 1); }
  /* **换内容也动一下**（用户 2026-09-24：「当前只有第一层级有动画，后面层级弹出的都没有动画」）。
     上面 .sbox 那套只认「从关到开」（@starting-style 只在 display:none 变可见那一下生效），
     而在**已经开着的容器里再点一层**走的是换箱（paintBox 里那句 shell.innerHTML = shellHtml(…)）：
     hidden 一直是假，壳的几何也没变，于是屏幕上是「内容瞬间换掉了」。
     这里用**动画**而不是过渡来管它：每一次重画都把 .sbox-body 连同整棵子树重建，
     而**新建的元素会自己跑一遍 animation**——因此不需要 JS 记账、不需要比对路径深度，
     换箱、容器里下一层、退回上一层，三种情形一起覆盖。
     动作比壳那一下**轻**（8px + 淡）：壳的进出是「这一屏换了」，这里只是「这一屏里的内容换了」，
     同一个幅度会让读者以为又开了一个窗。**只动 opacity / translateY**：两个都不改布局，
     所以 fillBox 那一趟量容器尺寸（ECharts 那几处）拿到的是真实值——
     用 scale 就要小心，那会让图表的命中区与画出来的大小对不上。 */
  @keyframes sp-sbox-in { from { opacity: 0; transform: translateY(8px); } }
  /* 「现在是哪一格」：与面包屑栏同一档灰、同一档字号——它说的是这一格在哪，不是一条要读的话。
     2026-09-23 起它**可点**（最前面那颗是「首页」），所以排法与 \`.dbar-row\` 同款：
     一行胶囊 + 分隔符，窄了换行。它是容器里唯一看得见的「我在哪」——模态遮罩一上，
     主栏那一条被挡在容器后面了。 */
  .sbox-crumbs { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 4px;
                 font-size: 12px; color: var(--page-muted); }
  /* 覆盖范围那句（抽样 / 丢帧）：沿用 \`.dbar-note\` 的旁注位置与语气，**不新造道歉口径**（§6.4） */
  .sbox-note { flex: none; font-size: 12px; color: var(--page-muted); }
  /* 抽屉里的成员块（§4）：**自上而下逐块**，每块一个小标题 + 那张卡片在这层深度上的正常渲面。
     小标题与面包屑同一档灰——它说的是「这块是谁」，不是一条要读的话。
     块与块之间那点留白由 \`.sbox-body\` 的 gap 给，这里只画块内标题与正文的间距。 */
  .sbox-block { flex: none; }
  .sbox-block-title { font-size: 12px; color: var(--page-muted); margin-bottom: 4px; }
  .sbox-cell { min-width: 0; }
  /* 视图那一屏（§6.1）：里面就是**正文那套栅格**（\`.page\` + \`.grid\`，宽度由容器给）。
     \`flex: none\` 是必须的——\`.sbox-body\` 是列向 flex，不给它的话这一屏会被压扁成容器的
     可视高度（栅格的行是定高的，压扁就成了几行叠在一起）。 */
  .sbox-view { flex: none; min-width: 0; }
  /* 成员图的高度由 CSS 给：这张格子不是栅格，生成期那套「按卡片行高算」的算法在这里没有意义
     （抽屉宽是 min(560px,46vw)，与画布那 12 栏无关）。**不给内联高度**，也就没有
     \`cellHeight\` 要跟着内联进产物——见 §6.7 第 6 条。 */
  .sbox-chart { height: 220px; }
  /* 同一组互斥选择收进一只壳里才看得出是「一组」——一排散按钮读起来像一串各干各的开关 */
  .tabs, .seg { display: inline-flex; flex-wrap: wrap; gap: 2px; padding: 3px; margin: 0;
                border-radius: 8px; background: var(--head-bg); }
  /* 页签可以收窄——它自己会按**整颗**按钮换行（每颗内部的字是 nowrap）；分段控件只有两格，不缩 */
  .tabs { min-width: 0; }
  /* 页名关掉的那一态里，**那排页签也跟着不出**——它就是页面导航，而上面写的就是页名，两处说的
     是一件事（用户 2026-09-20 定的）。两态分开配（body 上那两个类），所以**读者在产物里切形态
     也照样对得上**：分页态关的只在分页态不出，瀑布态关的只在瀑布态不出。\.flow 挂在 #report-app
     上（Alpine 的 :class），所以选择器带上它；文档不是多页时压根没有 #report-app，也没有页签。 */
  body.noname-paged #report-app:not(.flow) .tabs { display: none; }
  body.noname-flow #report-app.flow .tabs { display: none; }
  .seg { flex: none; }
  /* 未选中态是**默认**、选中态是覆盖：Pico 把裸 <button> 画成主色钮，若把主色写在
     [aria-selected="false"] 上，Alpine 接管前那几十毫秒里所有按钮都是主色，闪一下。
     工具条从第一帧就在 DOM 里，而 Alpine 是四大块运行时里最后解析的，这一帧一定会被看见。 */
  .tab, .seg button, .fs { width: auto; margin: 0; padding: 3px 10px; font-size: 13px; line-height: 1.5;
         white-space: nowrap; border: 0; border-radius: 6px;
         --pico-background-color: transparent;
         --pico-border-color: transparent; --pico-color: var(--page-text); }
  /* 悬停一律给一层**主色淡底**。原来那套是「坐在轨道上的换成卡片白、坐在卡片上的换成轨道白」——
     两者的底色差只有 5/255，配上 13px 的小字，用户两次报「hover 看不出来」。淡底是这条路上
     唯一既看得见、又不跟选中态抢戏的：选中是实心主色，淡底正好是「将选未选」的半格信号。
     **底色得把 --pico-color 一并钉住**：Pico 自带的 button:hover（元素 + 伪类）特异性高过
     光秃秃的 .fs，会在那一刻把文字刷成 --pico-primary-inverse（白），只改底色就成了白字压浅底。 */
  .tab:hover, .seg button:hover, .fs:hover { --pico-background-color: var(--accent-hover); --pico-color: var(--page-text); }
  .tab[aria-selected="true"], .seg button[aria-pressed="true"] {
       --pico-background-color: var(--pico-primary-background);
       --pico-border-color: var(--pico-primary-border); --pico-color: var(--pico-primary-inverse); }
  .tab[aria-selected="true"]:hover, .seg button[aria-pressed="true"]:hover {
       --pico-background-color: var(--pico-primary-hover-background);
       --pico-border-color: var(--pico-primary-hover-border); }
  /* 全屏是**独立**按钮（不与谁互斥），不在轨道里，给条细边才看得出按得动 */
  .fs { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--card-border); flex: none; }
  .fs svg { flex: none; }
  /* 瀑布态每页**顶上**那句页名。2026-10-17 用户口径：「移到水平居中且加胶囊，颜色跟随主题」
     （从 A/B/C 三档里选了 A：主题色 10% 淡底 + 主题色文字）——所以现在是居中的小胶囊，
     宽度跟着字走、不撑满整行；底色与文字都取主题变量（--accent-hover / --accent），
     换一套主题自动跟着变。分页态由 Alpine 的 x-show 收着（页签轨道已经报了页名，
     正文再来一遍是重复）。 */
  .ptitle { width: fit-content; margin: 0 auto 12px; padding: 3px 14px; border-radius: 999px;
            font-size: 12px; font-weight: 600; color: var(--accent); background: var(--accent-hover); }
  /* 先把 Pico 给 section 自带的那圈 block 下边距抹掉：它是个跟着字号走的数（实测 19px），
     不参与我们的节奏，留着末页底下就还会白出一格、分页态那唯一露出来的一页底下也是。
     抹平之后页间距另给，见下两条。 */
  .page { margin: 0; }
  /* 页与页之间那一格，挂在**后一页的顶边**上；那条 1px 分割线已删（纸/xlsx 上本就没有它，
     只有屏幕这一面画着，是历史包袱）。**头尾都不留**：+ .page 只在「前面还有一页」时命中，
     末页底下因此干干净净，也顺带绕开「页脚是 footer、不是 section」那个 :last-of-type 的坑。
     12 那一格是**页内间距的数**（栅格 gap）——页名整段不出时它就是全部，整份看起来就是
     连续的一页；页名出时再叠上面那 24（= 12 + 页名行盒 19 + 12）。见下一条与设计态画布那栏。
     只有瀑布态才会同时露出两页以上（分页态一次只露一页，页间距无从谈起），所以这两条由
     .flow 守着，那个类跟着「分页/瀑布」走，见 snapshotHtml。 */
  .flow .page + .page { margin-top: ${g.gapPx}px; }
  /* 出页名时：页名**上面留 24**（下方那 12 归 .ptitle 自己的 margin-bottom）。这两条各自
     成一条规则、由 .named 分流，而不是让 .ptitle 自带 margin-top 去凑——页名那段整段不渲染
     时（showPageNames:false）页间距必须还是 12，两套值只能由「这份产物出不出页名」这一个
     布尔分开给。那个类与各渲染面的 showPageNames 是同一个事实，见 reportBodyParts。 */
  .flow.named .page + .page { margin-top: ${g.pageGap}px; }
  .grid { display: grid; grid-template-columns: repeat(${g.cols}, minmax(0, 1fr)); grid-auto-rows: ${g.rowPx}px; gap: ${g.gapPx}px; }
  /* 窗口框（\`docs/REPORT-CAPABILITY-GAPS-PLAN.md\` §3）。**一块跨 w 列 h 行的栅格项，就长在它
     自己那块矩形上**——没有负外边距（退役的组框靠 \`margin:-pad\` 往外探，那是因为它的矩形是
     成员包围盒；窗口的矩形是作者拉的、还要真的占住那块地，再往外探就压到邻卡了）。
     不定位、不带 z：框与卡片都是**静态**栅格项，于是按文档序落笔（框在前 → 框在卡片下面），
     固定两趟就是全部的图层次序。
     框里竖排两档（标题栏 + 内容区），\`gap: 0\`——标题栏那条带取**整行**（\`headerBandPx\`，
     \`rows × 行距\`，含它下面那道缝），内容区紧跟着它、\`flex:1\`。于是「带 + 内容区」逐像素等于
     整块矩形（跨 n 行 = n\` × 行距 − 12），而**分隔线正好落在内容区上沿**——子卡距分隔线 = \`pad\`，
     与左右下三边齐（2026-09-25 之前带高少一个 gap、框里再留一道缝，于是上边距是别处的两倍）。
     **内容区的位置没变**：带从 \`rows×行距−12\` 长到 \`rows×行距\`、缝从 12 归零，两者恰好相抵。
     **边框走实线**（2026-09-26 用户：「打开内边距，窗口四周要有实线边框」）。颜色仍是
     \`--page-muted\`（比卡片的 \`--card-border\` 深一档）——那是它与「一只盒子」的分界，
     形状从虚改实之后，区分就落在这个色差上。
     **那圈虚线是 \`outline\` 不是 \`border\`（D3.5 改，与画布面同一笔账）**：§3.2 给的内容区是
     「外框宽 − 2 × pad」，而一个真 \`border: 1px\` 会**再从四边各啃掉 1px**——内层栅格的列宽
     跟着缩，偏差**逐层累加**（画布面实测 1/2/3px，最内层那张 8 列的卡宽度差 2.45px）。
     全局那条 \`* { box-sizing: border-box }\` **挡不住**它（内容盒仍然是边框盒减 border 减
     padding）。outline 不占布局、画在边框盒最里面那一圈，看上去与 border 一模一样
     （圆角也跟着走），几何却一点不动。 */
  .pnl { display: flex; flex-direction: column; gap: 0; overflow: hidden;
         outline: 1px solid var(--card-border); outline-offset: -1px;
         border-radius: ${PANEL_RADIUS_PX}px; }
  /* 只画框不出底那一档退役了（2026-09-26 用户：「窗口彻底不要底色」）——框**永远不带底色**，
     所以这里没有 \`background\` 声明，\`.nofill\` 那条也一并删了。
     边框仍只有 \`panel.border\` 一个开关（缺省＝有）。 */
  .pnl.noborder { outline-color: transparent; }
  /* 卡片那圈壳的两颗开关（\`component.fill\` / \`component.border\`，2026-09-25）：与上面窗口那两条
     同一套做法（类挂上就是不画）。**文本 / 图片 / 筛选器那三支本来就把壳抹平了**
     （\`.cell.text\` / \`.cell.icell\` / \`.cell.fcell\` 那几条），它们的优先级更高——所以这三类卡片上
     这两颗开关不生效（面板也不给它们出这两颗，见 \`ReportPropertyPanel\` 那一节）。 */
  .cell.nofill { background: transparent; }
  .cell.noborder { border: 0; }
  /* 标题栏：**整行**的几行高（内联给 \`bandPx(headerRows)\`，1..3），标题在栏里**居中**。
     组框那套「负外边距把标题压在框的上边线上」在这里不成立——那招只对一行有效，而这一栏的行数
     是作者可调的（两行三行时那枚就该在栏里，而不是继续骑在边线上）。
     底下那条细线是它的下沿：与磁贴字形里那道分隔线、与三个像素面画的是同一根线。 */
  .pnl-h { flex: none; position: relative; display: flex; align-items: center; box-sizing: border-box;
           border-bottom: 1px solid var(--card-border); }
  /* 内容区：**内边距就在这儿**（内联给 \`panel.pad\`，缺省 6），方向是**往内收**——这是与组框
     唯一的几何差别（那边往外探）。**D3.5 起子卡真的住在这里**：声明过的子卡进内容区里那张
     12 列栅格（\`.grid\` 那一条原样复用），于是「内容区 = 矩形 − 标题栏 − pad」这条式子由盒模型
     自己兑现，与 \`report-panels.innerPx\` / \`placementOf\` 的像素面同源——子卡在框里缩进的那
     一圈，正是这里这个 \`padding\`。
     没有声明过子卡的框里还是空的（那时比从前一个字节都不多），所以这一块不带底色：全框一层
     淡底已经说明了范围，内容区再垫一层就是两种深浅。 */
  .pnl-i { flex: 1; min-height: 0; }
  /* 标题那一枚。**留在普通流里**，用 \`position:absolute\` + \`translateY\` 会把它提到「定位/变换」
     那一档去画，于是反过来压在卡片**上面**——组框当年就是为这个留在流里的。
     左边距由内联给 = **\`panel.pad\`**（2026-09-26 用户：「开启内边后标题栏左右的内边保持一致，
     关闭后为 0」）——于是标题与它下面那张卡**左边缘对齐**；从前的「按层数往右让」一并退役
     （内层窗口本来就在外框的内容区里，两枚标题天然错开）。
     底色取**页面**底色：与图例文字落在纸面同一个道理，看着像「贴在这一块上的一枚标签」，
     而不是框里的一行字（顺带把底下那条分隔线截断，正是图例那个观感）。
     **放不下时省略号**（2026-09-25 标题栏筛选器那一轮加的 \`min-width/overflow/text-overflow\`）：
     右端从这一轮起可能站着那排控件，两者抢一行时先让的是名字。 */
  .pnl-t { display: block; width: fit-content; min-width: 0; overflow: hidden; text-overflow: ellipsis;
           padding: 0 ${PANEL_PADX}px; border-radius: ${PANEL_TITLE_RADIUS_PX}px; background: var(--page-bg);
           font-size: ${PANEL_TITLE_PX}px; line-height: ${PANEL_TITLE_LINE}px; color: var(--page-muted); white-space: nowrap; }
  /* **标题栏右端那一排筛选器**（\`panel.filters\`，方案 §3.2）：标题右边、右对齐。
     \`.fbar\` 自带那套壳（底/边/圆角/内边距/下边距）在这儿抹平——那套壳是这条栏**独立成一条**
     时的样子，而今天的两个落点（筛选器格子、这张标题栏）都长在别人已经画好的框里，
     套进去就是双重描边加一圈多余的内边距（与下面那条
     \`.cell.fcell > .fbar\` 同一个手法）。
     **不换行**：标题栏是定高的整行（\`headerRows × 48\`），换行出来的那一截会被 \`.pnl\` 的
     \`overflow: hidden\` 吃掉，不如横着一排数得清。挤不下时**先省标题、不缩控件**——靠的正是
     上面 \`.pnl-t\` 那两条省略号规则：它是 flex item、\`overflow\` 又不是 visible，最小宽度因此
     按 0 算，控件那边一个字不用写。 */
  .pnl-h > .fbar { margin: 0 0 0 auto; padding: 0;
                   background: transparent; border: 0; border-radius: 0; flex-wrap: nowrap; }
  /* 降级告知那一句（读者浏览器解不开 gzip）：**它是一整句话，装不进定高的标题栏**，
     所以让它浮在内容区上沿——不出则已，出就必须看得见（方案第八节那条「绝不静默」）。
     横跨整栏（左右都贴到 0）才够宽让那句话自己折行，而不是从右往左捅出框外。 */
  .pnl-h > .fbar-note { position: absolute; top: 100%; left: 0; right: 0; z-index: 1;
                        margin: 0; padding: 4px 8px; background: var(--card-bg);
                        border-bottom: 1px solid var(--card-border); }
  .cell { background: var(--card-bg); border: 1px solid var(--card-border); border-radius: 8px; padding: 10px 12px; overflow: hidden; }
  .cell.text { background: transparent; border: 0; padding: 0 2px; }
  /* 图片格子：与文本块同一档——**整格就是那张图**，不垫白底、不描边、不留内边距。
     垫了会怎样：一张透明底的 logo 变成白卡上的一张小图，而作者摆的尺寸（这一格 4×4）与
     图上真正看得见的那块对不上，观感是「图被莫名其妙挤小了」。
     \`width/height: 100%\` + \`object-fit\`（内联给，三档见 \`report-picture.IMAGE_FIT_ORDER\`）：
     盒子恒等于这一格，怎么铺由 \`fit\` 定。\`display: block\` 是必须的——\`img\` 默认是行内元素，
     行盒底下那几像素的基线空隙会让「铺满整格」差一点。 */
  .cell.icell { background: transparent; border: 0; padding: 0; }
  .cell.icell > .img { display: block; width: 100%; height: 100%; }
  /* 筛选器格子：壳**还是**普通卡片那只壳（读者看到的就该是一张卡片里装着一排控件，与设计器一致），
     只是里面那条栏自己的壳要抹平——\`.fbar\` 自带一套底/边/圆角/内边距，那是它**独立成一条**
     时的样子（今天的两个落点都长在别人的框里），套进格子就是双重描边加多一圈内边距。
     同时把 \`.cell\` 的 \`overflow: hidden\` 放开成 auto：控件各占各的宽度，一行摆不下时裁掉就点不着了。
     **只动这两处**，字号/行高/列宽一概不碰（主题只换颜色那条硬约束照旧）。 */
  .cell.fcell { display: flex; flex-direction: column; overflow: auto; }
  /* **一行高**的筛选器格子：常态那圈 \`10px 12px\` 会把 48px 的格子挤到只剩 26px 内容盒，
     比一排控件（27px）还少 1px——连装上都要靠挤，更别说垂直对齐了（要 11px 才有反应）。
     这一档收成 4px，两行及以上照旧，所以只有被挤扁的那一种情形变了样子。 */
  .cell.fcell.tight { padding: ${TIGHT_FILTER_PAD}; }
  .cell.fcell > .fbar { padding: 0; margin: 0; background: transparent; border: 0; border-radius: 0; }
  /* 摆放（\`component.filterStyle\`，缺省左/中——没有这个字段的报表命中的就是 \`v-middle\` 那条，
     与加这个字段之前逐字相同）。**同一对类名在文本支上管的是别的属性**：那边 \`.cell.a-*\` 是
     \`text-align\`（文字在块里的位置）、\`.cell.v-*\` 是 \`justify-content\`（整块贴着上/中/下），
     这边 \`a-*\` 是 \`justify-content\`（一排控件在行里的位置）、\`v-*\` 是**外边距**。
     筛选器格子里 \`text-align\` 对 flex items 根本没有作用，所以这两组规则不冲突、也不该互相影响。

     **垂直为什么用 auto 外边距、不用 \`align-content\` / \`justify-content\`**：后两者在「内容比格子高」
     时会把上面那一截推到起点之外，而 \`overflow: auto\` **滚不回来**（经典的 flexbox 坑）——
     一行摆不下的筛选器遇到「底」，看上去反而像贴了顶。auto 外边距在有富余时一样把内容推到位，
     溢出时按规范退化成 0，内容照旧从顶上开始、能滚。 */
  .cell.fcell.v-top, .cell.fcell.v-middle, .cell.fcell.v-bottom { justify-content: flex-start; }
  .cell.fcell.v-top > .fbar { margin-bottom: auto; }
  .cell.fcell.v-middle > .fbar { margin-block: auto; }
  .cell.fcell.v-bottom > .fbar { margin-top: auto; }
  .cell.fcell.a-left > .fbar { justify-content: flex-start; }
  .cell.fcell.a-center > .fbar { justify-content: center; }
  .cell.fcell.a-right > .fbar { justify-content: flex-end; }
  /* 文本块的档位与对齐。**档位这几条是从 report-text 那张表算出来的，不是抄一遍**：抄一遍就等于
     多出一份尺寸真源，改表时画布/长图/xlsx 都跟着走、只有快照静静留在旧字号上——而快照正是
     交付物。四条规则互不重叠（各管一个档位名），与上面 .cell.text 也不冲突（那条只管
     底/边/内边距，不碰字号），所以顺序无所谓。 */
${TEXT_TIER_ORDER.map((tier) => {
    const s = TEXT_TIERS[tier]
    const color = s.tone === 'muted' ? ` color: var(--page-muted);` : ''
    return `  .cell.t-${tier} { font-size: ${s.px}px; font-weight: ${s.weight}; line-height: ${s.lineHeight};${color} }`
  }).join('\n')}
  /* 对齐在三面各有各的说法：这里 text-align、长图 canvas 的 textAlign、xlsx 的 alignment.horizontal */
  .cell.a-left { text-align: left; }
  .cell.a-center { text-align: center; }
  .cell.a-right { text-align: right; }
  /* 垂直对齐：只有文本块会被摆进一只 flex 纵列（.v-* 只出现在文本支的类名里），
     指标卡/表格/图表各有各的内部布局，一条都不受这里影响。
     **v-top 那一档是 flex-start，与从前「块级容器里文字从内容框上沿排起」逐像素相同**——
     所以默认档不必绕开 flex，三档一条形式写下来。水平对齐那套照旧：text-align 是继承属性，
     匿名 flex 项会继承到，不受影响。 */
  .cell.v-top { display: flex; flex-direction: column; justify-content: flex-start; }
  .cell.v-middle { display: flex; flex-direction: column; justify-content: center; }
  .cell.v-bottom { display: flex; flex-direction: column; justify-content: flex-end; }
  /* 指标卡（§22.9）：三档版面走类名（a- / v- / t- / arr-），字号与徽标抬高那几像素
     一律从 \`KPI_TIERS\` / \`KPI_BADGE_LIFT\` 来 —— 这一块一个数都不手写。PNG 与 PPTX 两个面
     是按同一张表**自己算版面**的（它们没有 CSS），手写一份就等于让 HTML 这一面单独走一套数，
     而三套数漂了的症状是「导出里比屏幕上大一号」，没人会为此去查代码。 */
  .kpi { display: flex; flex-direction: column; height: 100%; gap: ${KPI_GAP}px; }
  .kpi.v-top { justify-content: flex-start; }
  .kpi.v-middle { justify-content: center; }
  .kpi.v-bottom { justify-content: flex-end; }
  /* 水平对齐是**继承**属性：文字那两层的 text-align 由它来。行排布（arr-inline）下两枚是
     flex 项，text-align 管不到它们的主轴位置，所以那三档另写一条 justify-content。 */
  .kpi.a-left { text-align: left; }
  .kpi.a-center { text-align: center; }
  .kpi.a-right { text-align: right; }
  .kpi.a-center > .kpi-row { justify-content: center; }
  .kpi.a-right > .kpi-row { justify-content: flex-end; }
${KPI_TIER_ORDER.map((t) => `  .kpi.t-${t} { --kpi-l: ${KPI_TIERS[t].label}px; --kpi-v: ${KPI_TIERS[t].value}px; --kpi-lift: ${KPI_BADGE_LIFT[t]}px; }`).join('\n')}
  /* 装不下 ⇒ 省略号，绝不无声裁字（§22.9 D3）。产物那一面还内联着 Pico，它把
     overflow-wrap: break-word 挂在 :where(:root) 上（长数值于是在数字中间折成两行）；
     这三条比它更具体，所以那一面也从「折两行」变成「一行 + 省略号」。打印页不含 Pico，
     这里是它唯一的规矩——**从前它在这一条上是无声裁字**（裁在 .cell 的 overflow:hidden 上）。
     不给「自动缩字号」（那是本仓最贵的一类无声变化）：装不下就换小一档，那是作者的事。 */
  .kpi-label, .kpi-value { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .kpi-label { color: var(--page-muted); font-size: var(--kpi-l); }
  .kpi-value { font-size: var(--kpi-v); font-weight: 600; line-height: 1.2; }
  /* 配了对照（涨跌徽标 +「较上月」）时，这一行**只有数值允许截**（§22.9 D3 + G2）：尾巴被
     长数值顶出卡片等于把作者配对照的理由删掉，而另外两面都保得住（长图只给数值那一段
     shrink、PPTX 的 fitText 先把尾巴那段的宽留出来）。所以有尾巴时这一行是一条 flex 行、
     \`.kpi-num\` 单拎出来收缩 —— **没有尾巴的存量定义连标记都不带 has-tail**，下面这几条
     一条都不命中。三档水平对齐仍由 \`.kpi.a-*\` 来（text-align 管不到 flex 项的主轴位置）。
     两枚尾巴的抬高从 vertical-align 换成 top：**flex 项不吃 vertical-align**，而
     position: relative 的位移与 vertical-align 的长度值在单行盒里是同一个效果
     （KPI_BADGE_LIFT 那几个数一个字没动，量过：改造前后徽标中心都落在同一个像素上）。
     行首那 8px 的间距改由 gap 出、margin-left 归零，不然会叠成 16px。 */
  .kpi-value.has-tail { display: flex; align-items: baseline; gap: 8px; }
  .kpi-value.has-tail > .kpi-num { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kpi-value.has-tail > .kpi-vs,
  .kpi-value.has-tail > .kpi-badge { margin-left: 0; position: relative; top: calc(-1 * var(--kpi-lift)); }
  .kpi.a-left .kpi-value.has-tail { justify-content: flex-start; }
  .kpi.a-center .kpi-value.has-tail { justify-content: center; }
  .kpi.a-right .kpi-value.has-tail { justify-content: flex-end; }
  /* 标签与数值同排（arr-inline）：两枚各占一端，都允许收缩（min-width:0）——不写这一条的话
     flex 项的最小宽度是内容宽，两个都装不下时整行会顶出卡片而不是各自省略。
     **两枚的行盒互相居中**（不是基线对齐）：长图那一面没有字体度量可用，它按「两个行盒居中」
     落笔，CSS 这边改基线就会让两面差几像素——那种差没人会去查代码。 */
  .kpi-row { display: flex; align-items: center; gap: 8px; }
  .kpi-row > * { min-width: 0; }
  /* 对照说明（G2）：徽标左边那句「较上月」。**字号与抬高都跟徽标一样**——两枚并排，
     一枚抬一枚不抬会看着像没对齐。颜色走辅助色：它说的是「在跟什么比」（上下文），
     而徽标说的「变了多少」才是有方向、有颜色的那件事；合成一串会把上下文一起染成红绿。 */
  .kpi-vs { font-size: var(--kpi-l); color: var(--page-muted); margin-left: 8px; vertical-align: var(--kpi-lift); }
  /* 涨跌徽标（T8）：跟数值同一行、小一号、抬一点基线。颜色由行内 style 给（涨跌各一色），
     没有对照时这一段根本不出现——所以这里不必有「不上色」那一档。抬高那几像素按档位走
     （\`KPI_BADGE_LIFT\`）：数值越大，同一条基线上挂着的小字越显得往下坠。 */
  .kpi-badge { font-size: var(--kpi-l); font-weight: 600; margin-left: 8px; vertical-align: var(--kpi-lift); }
  /* 达成率那一行（G3）：一句读数 + 一条 0..100% 的尺子，两者**并排**（所以行盒高取高的那个，
     见 \`report-cell\` 的 \`kpiTextBox\`）。条长由行内 style 给（那是读数），颜色也由行内给
     （两档，取 tone 那两色）——这里只管排。底槽那层淡色同样是行内给的（辅助色的一层淡版），
     它是「尺子」而不是主题的一部分。**这一行不随 a- 那三档走**：尺子铺满卡片宽度才读得出
     「80% 有多长」，半宽的尺子读不出——所以它永远从卡片左端起。 */
  .kpi-rate { display: flex; align-items: center; gap: ${KPI_BAR.gap}px; font-size: var(--kpi-l); }
  .kpi-rate-t { font-weight: 600; white-space: nowrap; }
  .kpi-bar { flex: 1 1 auto; min-width: 0; height: ${KPI_BAR.h}px; border-radius: ${KPI_BAR.h / 2}px; overflow: hidden; }
  .kpi-bar i { display: block; height: 100%; border-radius: ${KPI_BAR.h / 2}px; }
  /* 占比那一行（G4）：一句读数，**没有尺子**——所以它不像上面那行要并排，就是一行字，
     跟着 a- 那三档走（画布/长图/PPT 三面也按 align 落笔）。字号与标签同档、颜色走辅助色：
     它说的是「这个数占多大一份」，没有好坏之分，不该染上涨跌那两色。
     nowrap + 省略号与 .kpi-label 同一条：装不下就截、绝不折成两行（折了就把迷你趋势顶出卡片）。 */
  .kpi-share { font-size: var(--kpi-l); color: var(--page-muted);
       white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* 迷你趋势那条小折线（T9）+ 面积与末点（§22.9 G5）。**高度就是 \`SPARK.h\`，与画布/PNG/PPTX
     三面同一个数**——各写一个数的话，屏幕上 24px、导出里 20px，那种差没人会去查代码。
     上边那点间距取 \`SPARK.gap\` 减掉 \`.kpi\` 自己的 flex gap（上面那行那个 4px，就是
     \`KPI_GAP\`）：不减的话两条间距会叠起来，HTML 这一面就比其他三面低 4px。
     \`svg\` 铺满这一档：横轴由 \`preserveAspectRatio="none"\` 拉宽到卡片实际宽度（宽度是流动的，
     产物里算不出确定值），竖轴 1:1——所以描边必须带 \`vector-effect="non-scaling-stroke"\`
     （写在那段 SVG 上，见 \`report-cell.kpiHtml\`）：不写的话横向拉伸会把竖线摊粗，
     末点那枚圆点也会被拉成椭圆（它是靠零长度路径 + round 端帽画出来的）。 */
  .kpi-spark { margin-top: ${SPARK.gap - KPI_GAP}px; height: ${SPARK.h}px; }
  .kpi-spark svg { display: block; width: 100%; height: 100%; }
  .muted { color: var(--page-muted); font-size: 12px; }
  .cell-body { display: flex; flex-direction: column; height: 100%; gap: 6px; }
  .scroll { flex: 1; min-height: 0; overflow: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  /* 表头的字色**必须自己钉住**（--page-text，与另外四面同一个来源）。不写这一句，Pico 自带的
     th 规则里那句 color: var(--pico-color) 就生效——而 --pico-color 在我们这套里**只有被显式
     覆盖过的那些构件**才有值（工具条、筛选栏…），表格这一支没有，于是它落到 Pico 自己的缺省
     #373c44。后果分两档：浅色表头底（business/vivid/muted）只是略深一点，没人看得出来；
     **大屏那一套（表头底 #17233a、页字 #e6edf3）就变成深底压深字**——页面上最该先读到的一行
     反而最看不清。长图 / PPTX / 设计器画布三面本来就是拿 theme.page.text 画的
     （report-pptx.ts 的 headColor: c.text），只有这一面漏了，于是同一份报表的表头在五个面上
     字色不一致。（这段注释跟着进产物，所以里面不写反引号，也不写尖括号的标签名。） */
  th { position: sticky; top: 0; background: var(--head-bg); color: var(--page-text);
       padding: 6px 10px; border-bottom: 1px solid var(--card-border);
       font-weight: 600; white-space: nowrap; }
  td { padding: 5px 10px; border-bottom: 1px solid var(--row-border); white-space: nowrap; }
  /* **行的悬停态**（2026-09-26 用户：「鼠标 hover 行需要有状态」）：整行提一档底色
     （\`--accent-hover\` = 主题主色降透明度那一层，与下拉浮层里选项行的悬停同一档）。
     **冻结列 / 合计行 / 小计行都要一起盖**——那三类格子各自钉着 \`--card-bg\`，不显式盖一层的话
     它们悬停时原地不动，一行看着断成三截。末尾那个子选择器同时把嵌套表挡在外面。 */
  tbody tr:hover > td, tfoot tr:hover > td { background: var(--accent-hover); }
  /* **冻住的那些格子悬停时要用不透明的那一档**（2026-09-26 用户：「有冻结列的时候，hover 行会
     露出下面被遮盖的内容」）：它们各自钉着 \`--card-bg\` 这层盖布来挡住横向滚过去的内容，而上面
     那条是**半透明**的、优先级还更高——一 hover 就等于把盖布换成纱窗，底下的字当场透出来。
     合计行与小计行的格子只在**冻住时**才需要这一条：它们没冻的时候下面就是卡片底，
     半透明合成出来与不透明是同一个观感。 */
  tbody tr:hover > td.fz, tbody tr:hover > td.fzr,
  tfoot tr:hover > td.fz, tfoot tr:hover > td.fzr { background: var(--accent-hover-solid); }
  th.r, td.r { text-align: right; }
  th.l, td.l { text-align: left; }
  /* 对比卡自己的版面（§22.10 S1–S3 + S5）。**这几条只在卡上带着那些类/变量时才生效**：
     缺省档一个变量都不写，var() 的兜底值就是今天那两个数——所以存量报表的渲染一个像素不动。
     变量写在 table 的行内（report-cell.compareHtml 那一段）：内边距没法从 table 上继承下去，
     只能由 th/td 这两条规则来读。字号那一条写在小表上就够（th/td 继承它）。 */
  .cmp { font-size: var(--cmp-px, 13px); }
  .cmp th { padding: var(--cmp-hy, 6px) var(--cmp-hx, 10px); }
  .cmp td { padding: var(--cmp-ry, 5px) var(--cmp-rx, 10px); }
  /* 斑马纹：隔行一层垫在字底下（色与透明度由 report-compare 的 compareTint 出，五面一份）。
     悬停那条**要再写一遍**：上面那条 .cmp.zebra 比 tbody tr:hover > td 更具体，不写的话
     带条纹的行 hover 时原地不动——一张卡里几行有反应、几行没有，读起来像卡坏了。 */
  .cmp.zebra tbody tr:nth-child(even) > td { background: var(--cmp-zebra); }
  .cmp.zebra tbody tr:hover > td { background: var(--accent-hover); }
  /* 表头「带底色」那一档：在主题那层之上再压一层主色浅底（今天的 default 就是主题的 --head-bg）。 */
  .cmp.tinted th { background: var(--cmp-head); }
  /* 表头「不画」那一档：整行不画（列宽因此按正文重排——那一档本来就该是这个样子）。 */
  .cmp.nohead thead { display: none; }
  /* 卡片标题那一行（§22.10 S5）：作者写在卡上的字，排在表格上面。.cell-body 本来就是竖排
     flex（gap 6px），所以这里只管字——一条 margin 都不用加。字号与 COMPARE_TITLE.px 同值。 */
  .cmp-title { flex: none; font-size: 14px; font-weight: 600; color: var(--page-text);
               white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* 排序标记。**一行 JS 都不用**：那个排序脚本初始化时给每个可排序的表头加 role=columnheader、
     点击后在被点的那一格上写 aria-sort。所以「能不能排、现在排没排」是它自己的属性说了算，
     我们只负责画。

     **缺省态常驻**（2026-09-26 用户第二轮：「图标改成长驻」）：每个可排序的表头都有一枚灰的
     双向箭头，读者一眼就知道这一列能点。上一条「没排过不画图标」只活了一轮——去掉之后
     「表头能点」这件事没有任何提示，用户当场就要求加回来。

     **排过那两枚是实心三角，不是细箭头**（同一轮：「排序图标细条看不清楚」）：箭头字形本身就是
     细笔画，压到 .6em 上下只剩一条线。实心三角在同字号下重得多，一眼能看出「这一列正按它排、
     朝哪边」，所以又换回来了（尺寸比最初那版还大半档）。

     **静态面因此天然没有箭头**：打印页/PDF 与长图 PNG 里没有那个排序脚本（前者是同一份 CSS
     但没人写 aria-sort，后者是我们自己在 canvas 上画的表头），而它们本来就不能点——画一个假的
     可点暗示比不画更糟。设计器画布那两枚由 ReportCanvas 自己画。

     **始终跟在标题文本后边**（2026-09-26 用户第二轮：「图标要始终跟在标题文本后边」）：它是一枚
     **行内**盒子，那 14.4px（一个全角字形的推进 + 4px 间距）算在标题这一行里——「标题有多宽」
     就是字 + 箭头，列宽得按这个整体给。所以「标题被截掉」这件事修的是**量宽那一头**
     （\`report-cell\` 的 \`fillColWidths\`：整列量出来之后向上取整，钉过宽的列也至少放得下自己的标题）。

     **根子是列宽被量窄了，不是这枚盒子在行内**（用户第一轮报的「表格列标题栏有时候默认会展示
     不全」）：从前的 \`fillColWidths\` 把量到的列宽 \`Math.round\` 了一下，86.41 落到 86，表头那行盒
     就超出内容盒 0.4px——而这一面上的 \`overflow: hidden; text-overflow: ellipsis\`（见 \`.tfixed\`
     那条）判的正是**行盒**溢出，差这 0.4px 就把**整条标题**变成「客户地区…」、箭头自己也一并被裁
     掉。实测那份 16 列的报表（1280px 窗口）：8 个标题如此，量出来全是 86.41，而账上要 86.40。
     第一轮曾把它改成绝对定位（贴单元格右边缘）——现象是好了，代价却是这枚图标不再跟在标题后边；
     两件事都要，所以退回行内、去修量宽那一头。

     这些注释也跟着进产物，所以**不写那个库的名字**：打印页那条「纸上没有排序钩子」的断言
     就是按这个名字守的（它同时兜住「别把库整个内联进纸里」）。 */
  th[role=columnheader]::after { content: '⇅'; margin-left: 4px; font-size: .8em; opacity: .35; }
  th[aria-sort]::after { margin-left: 4px; font-size: .7em;
                         color: var(--pico-primary); vertical-align: 1px; }
  th[aria-sort=ascending]::after { content: '▲'; }
  th[aria-sort=descending]::after { content: '▼'; }
  /* 表尾合计行（用户定的画法：整行加粗 + 上边框；「合计」两个字写在首格，由 TS 那边给）。
     它长在 tfoot 里，所以排序脚本遍历 tbody 时看不见它、分页只藏 tbody 的行——**每一页都在、
     永远在最后、点列头也排不动它**，这三件事全是白拿的，一行 JS 都不用加。
     上边框给 2px 而不是 1px：它与每行底下那根 1px 的 row-border 挨着，同粗的话分不出是「另一行」
     还是「这一行的下边线」。卡片底色（--card-bg）让它在半透明卡片上也压得住底下滚过去的内容。
     （这段注释跟着进产物，所以里面**不写尖括号的标签名**：按字符串找正文的断言会先撞上注释里
     那一个，「第 0 行」于是成了表头。同理这里也不写反引号——它会把这段模板串当场掐断。） */
  tfoot td { font-weight: 600; border-top: 2px solid var(--card-border); background: var(--card-bg); }
  /* 分组小计行：画法与合计行同一套（整行加粗 + 2px 上边框 + 卡片底色），区别是它在 tbody 里
     —— 它**是**数据的一部分（每组末尾那一行），只是排法特殊。这张表因此是**汇总模式**：
     不输出 data-sortable、不出分页条（见 report-cell.tableHtml 那段取舍），否则排序脚本会把
     小计行当数据一起排（组被打散、小计跑到别的组底下）、按行号切的分页会从组中间切断。
     它也**不取条件格式的色**：那是「这一列的总数」，不是第 N 行数据。 */
  tr.subtotal-row td { font-weight: 600; border-top: 2px solid var(--card-border); background: var(--card-bg); }
  /* 表头的层级要显式给：它是粘性的，而冻结列的正文格带着 z-index（见下面），
     不给的话往下滚时正文会盖在表头上——那看起来像整张表的表头丢了半行。 */
  thead th { z-index: 3; }
  /* 冻结列（T6 的 table.frozen）：前 n 列粘在左边。**偏移一律由 JS 量了再写**（「前几列加起来
     多宽」在 auto 布局里算不出来，写死 px 就等于把列宽扯成两套真源），这里只管粘性、层级，
     以及**一层不透明底色**——少了底色，正文会从冻住的那一列底下透出来，看着像重影。
     表头那一档层级更高：它同时粘着上边与左边，压在正文的冻结列之上。
     冻住的格子带条件格式底色时，那层内联颜色会盖过这里的底色（色阶就是这一格要说的事）。 */
  th.fz, td.fz, th.fzr, td.fzr { position: sticky; }
  th.fz { z-index: 4; }
  td.fz { z-index: 2; background: var(--card-bg); }
  /* **右边那一头**（\`table.frozenRight\`，2026-09-26）：与左边同一套，只是粘的方向相反
     （偏移由 JS 写成 \`style.right\`）。表头那档层级同样更高。 */
  th.fzr { z-index: 4; }
  td.fzr { z-index: 2; background: var(--card-bg); }
  /* 表内搜索（T6 的 table.search）：框只在**作者开着**的表上出（report-cell 那边就不画）。
     零匹配那句跟框一起出、默认收起来（那个 hidden 属性），由运行时段按命中数开合。
     颜色全走主题：深色主题下白底输入框会亮得像一只灯箱。

     **选择器必须比 Pico 那几条更具体**（2026-09-26 用户：「生成后的产物搜索栏太高了」）：
     Pico 给每个非勾选类的 input 写了 \`height: calc(1rem*行高 + spacing*2 + border*2)\` 与
     \`padding: var(--pico-form-element-spacing-*)\`，选择器是 \`input:not([type=checkbox], …)\`
     ——它是 (0,1,1)，而单独的 \`.tsearch\` 只有 (0,1,0)，**输给 Pico**，于是这个框实测 **67px 高**
     （padding 15.75/21 那一圈）。\`[type=search]\` 那条更狠（(0,2,1)）：还塞了个放大镜背景图与
     \`padding-inline-start: spacing + 1.75rem\`，所以左边的字被推得很远。
     抬到 \`.cell-body input.tsearch\`（(0,2,1)）之后**与它打平**，而我们的 baseCss 在 Pico 之后
     （产物里 Pico 在最前、这一段在后），于是我们赢。**不用 \`!important\`**：这套 CSS 一直靠
     「选择器写够 + 顺序在后」赢，加一个就等于给后面每个人开了先例。
     \`height: auto\` 与那两句 \`padding-inline-*\` 是**显式**写的：前者把 Pico 那个算出来的高度收回
     来，后者盖住 Pico 给搜索框留的图标位（我们不放图标，画布那颗也没有）。 */
  .cell-body input.tsearch { width: 100%; box-sizing: border-box; margin: 0 0 6px; height: auto;
             padding: 3px 8px; padding-inline-start: 8px; padding-inline-end: 8px; font-size: 12px;
             line-height: 1.5; background-image: none;
             color: var(--page-text); background-color: var(--card-bg);
             border: 1px solid var(--card-border); border-radius: 4px; }
  .tnone { font-size: 12px; color: var(--page-muted); padding-bottom: 4px; }
  /* 列宽拖拽（T6）：把手是表头右缘那条 7px 的透明条（悬停才显出来，不然每个表头右边都有一条杠）。
     拖出来的是**只在本会话有效**的列宽——不写回定义，那是作者排版的一部分（见 report-cell 的
     table.columns 那段）。静态面（打印页、长图）本来就没有鼠标，那边不输出把手。 */
  .grip { position: absolute; top: 0; right: -3px; width: 7px; height: 100%; cursor: col-resize; z-index: 5; }
  .grip:hover, .grip:active { background: var(--card-border); }
  /* 拖过列宽之后这张表切成**固定布局**：auto 布局下写死的列宽只是「建议」，浏览器仍按内容重算，
     拖了看不出变化。切的时候运行时段会先把**当下量到的每一列**都写进 colgroup，所以别的列不会
     跟着跳。固定布局下内容不再撑宽格子，得配一条省略号。

     **\`min-width\` 那一句是这张表的命门**（2026-09-26 从窄屏那一卡搬上来，对所有宽度都成立）。
     固定布局下表宽 = max(容器的 100%, 作者量过的那些列之和)。作者往往只量了一部分列（很常见：
     量三五列、其余交给浏览器），于是**没量过的那些只能分剩余宽度**——容器不够宽时它们被压成
     一条、内容靠省略号截掉，而表**永远不会**超出容器，横向滚动条于是永远不出现。症状正是用户
     报的那句「怎么不出现横向滚动条了，而且列内容挤了」（实测：16 列、只量了一列 84px 的表，
     1576px 窗口下另外 15 列各 94px、每格都带省略号；窄屏那一档更狠，同一份 fixture 在 708px
     卡片下后 8 列的份额是 **0**——不是被截掉，是根本画不出来）。

     **为什么是 \`min-width\`，不是把布局按回 \`auto\`**：D4.2 原写的形态是「窄屏下不挂 tfixed」，
     实测下来那是**错的一步**——\`auto\` 布局里 \`col\` 的宽只是「建议」，浏览器按内容重摊，作者
     量出来的 120/120/160/88/180/88/110/110 变成 99.78/140.97/163/87.06/87.06/74.06/81.7/67.69，
     **那是把版面丢了**（\`report-cell\` 那边 \`colgroup\` 那段说的就是这件事：切成固定布局正是
     为了两端同一套算法）。顺带一条容易踩的：\`table-layout: fixed\` **只在表宽不是 \`auto\` 时
     才生效**（CSS 2.1 §17.5.2）——把 \`width\` 交回去，类名看着还是 fixed，其实已经不是了。

     所以留下固定布局、只加一条下限：表至少要有**它内容需要的宽度**（\`max-content\`）。量过的
     列仍是作者那个像素数，没量过的那些拿到均分出来的余额（实测 74.06px 一列、16 格一个不截），
     多余的部分交给 \`.scroll\` 横滑——**钉住版面，让外层滚动**，与 \`.page > .grid\` 同一个做法。 */
  .tfixed { table-layout: fixed; min-width: max-content; }
  .tfixed td, .tfixed th { overflow: hidden; text-overflow: ellipsis; }
  /* 高亮（D1.4）：读者点中的那一格被标出来，**其余的在容器上淡化**——一个类管整张卡，逐格
     写一遍是几百个行内样式（产物体积白涨）。系数由运行时段写在容器上（--sp-pick-fade，
     缺省 0.45），**规则本身在 CSS 里、颜色一律取主题变量**：行内样式与主题变量打架，深色
     主题下会淡出一个黑框。

     三条各管一件事：
     ① 容器上带 pick-fade 时，卡里每个格子（含表尾合计、含小计行）都淡下去；
     ② **命中那一行整行不淡**——只有被标的那一格亮着、同一行的别的数都灰着的话，读者
        会以为那一行的其余数字出了问题（它们在数据上没有任何分别）；
     ③ 命中的那一格（表格的首维格 / KPI 的大数字）**画一道框**。

     框用 **inset 阴影而不是 border**：border 会改这一格的盒子尺寸，整张表的列宽当场重排，
     读者点一格、表跟着抖一下。**用 calc 而不是 color-mix**：后者在旧内核里整条规则作废，
     症状是「淡得不彻底」，没人会往 CSS 兼容性上想。（这一段跟着进产物，所以里面不写
     尖括号的标签名，也不写反引号。） */
  .pick-fade td, .pick-fade .kpi-label, .pick-fade .kpi-value, .pick-fade .kpi-rate, .pick-fade .kpi-share, .pick-fade .kpi-spark {
    opacity: calc(1 - var(--sp-pick-fade, 0.45)); }
  .pick-fade tr[data-pick] > td { opacity: 1; }
  .pick-fade td[data-pick], .pick-fade .kpi-value[data-pick] {
    opacity: 1; border-radius: 2px; box-shadow: inset 0 0 0 1.5px var(--page-text); }
  /* 分页条（2026-09-26 调过样式）。两颗键做成**方形图标键**（22×22、与页码同一行居中），
     悬停才给一圈主色边框——从前用的是 Pico 的默认按钮（灰底 + 1px 边、按文字撑宽），
     一页两枚「‹ ›」看着像两粒小药片。禁用态压到 .4（运行时的 \`pagerSync\` 写 \`disabled\`）。 */
  .pager { display: flex; align-items: center; justify-content: flex-end; gap: 8px;
           flex: none; font-size: 12px; color: var(--page-muted); }
  .pager button { width: 22px; height: 22px; margin: 0; padding: 0; font-size: 14px; line-height: 1;
                  display: inline-flex; align-items: center; justify-content: center;
                  border: 1px solid var(--card-border); border-radius: 4px; background: var(--card-bg);
                  color: var(--page-muted); cursor: pointer;
                  --pico-background-color: var(--card-bg); --pico-border-color: var(--card-border);
                  --pico-color: var(--page-muted); }
  .pager button:hover:not(:disabled) { border-color: var(--pico-primary); color: var(--page-text); }
  .pager button:disabled { opacity: .4; cursor: default; }
  /* 筛选栏。**控件一律自绘**（一只盒子 + 一只浮层），不再用原生 \`<select>\` / \`<input type=date>\`：
     那两颗的弹层由浏览器/系统画，页面 CSS 完全够不着——阴影与圆角改不了，日期的显示格式更是
     由**浏览器语言**定的（实测加 \`lang\` 也没用，一律渲染成 \`2026/03/15\`）。

     **形全部照 antd 量**（这一版的重点）：设计器里那颗控件就是 antd，预览跑的是这份产物，
     两处对不上等于「所见即所得」是假的。下面是实测值——small 档的盒子 27px 高、14px 字、
     22px 行高、1px 边框、右端钉一枚后缀图标（下拉是折角 12px、日期是日历 14px），
     下拉圆角 6px 而日期圆角 8px（antd 自己就是这么分的，照搬不为它抹平）；范围**是一只盒子
     装两段**、中间一枚箭头，不是两个各自带边框的小盒子。浮层 10px 圆角 + 三层阴影，
     选项一行 7px 12px 内边距、选中加粗，日历面板 320 宽、格子 39px 高、日期块 27×27。

     **颜色仍跟报表主题**：底色/边框/文字/后缀图标都取自 \`ReportTheme\`，所以深色主题下不会
     白一块；悬停按 antd 的做法走**边框变主色**（主色即主题强调色），不是换底色。
     **值仍是一个形状**：日期是 \`YYYY-MM-DD\` 串、下拉是原始值数组，「没选 = 全部」一个字没动。 */
  .fbar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
          padding: 8px 12px; margin-bottom: 12px;
          background: var(--card-bg); border: 1px solid var(--card-border); border-radius: 8px; }
  .fbar-title { font-size: 12px; color: var(--page-muted); white-space: nowrap; }
  /* label 那两条 display / margin 得盖掉：Pico 把它当块级、还带一圈下边距 */
  .fbar-item { display: inline-flex; align-items: center; gap: 6px; margin: 0;
               font-size: 12px; color: var(--page-text); }
  .fbar-item > span { color: var(--page-muted); white-space: nowrap; }
  /* 一只盒子 = 控件的全部外形。按钮与范围那只 div 共用同一条，所以两处的边框/圆角/高度
     只有一个真源。Pico 给 button 的 width / margin / padding 与那套 \`--pico-*\` 变量都要压掉，
     与工具条那几颗（\`.tab\` / \`.fs\`）同一个写法。 */
  .fbar-ctl { position: relative; display: inline-flex; align-items: center; }
  .fbar-box { display: inline-flex; align-items: center; gap: 0;
    width: auto; margin: 0; padding: 0 7px; height: 27px;
    font-size: 14px; font-weight: 400; line-height: 22px; white-space: nowrap; text-align: left;
    border: 1px solid var(--card-border); border-radius: 6px; background: var(--card-bg); color: var(--page-text);
    --pico-background-color: var(--card-bg); --pico-border-color: var(--card-border); --pico-color: var(--page-text); }
  button.fbar-box { border-radius: 6px; }
  /* 悬停 / 展开：antd 是**边框**变色，不换底色（底色那条留给下拉里的选项行） */
  .fbar-box:hover, .fbar-box[aria-expanded="true"] { border-color: var(--pico-primary); }
  /* 空值（= 全部）走灰字：antd 的 placeholder 就是这个灰，与「真选了一个空串」那种取值区分开。
     syncBar 往控件上写 \`data-empty\`，所以这里只有一条。 */
  .fbar-box[data-empty="1"], .fbar-seg[data-empty="1"] { --pico-color: var(--page-muted); }
  .fbar-btn-text { overflow: hidden; text-overflow: ellipsis; }
  /* 后缀图标：折角 12px、日历 14px，颜色跟主题的次要色（antd 用的是 rgba(0,0,0,.25)）。
     下拉那枚钉到右端（antd 的 \`.ant-select-arrow\` 就是绝对定位在右边），所以盒子要有最小宽度。 */
  .fbar-ico { flex: none; color: var(--page-muted); }
  /* 宽度也照设计器里那几颗给（ReportFilterValueControl 的内联 style 就是这几个数）：
     下拉 160~280、单日期 150、范围 240。不写的话产物是内容撑的，同一颗控件在预览与画布上
     会差出一截——「所见即所得」差的就是这一截。 */
  .fbar-ctl.fbar-sel > .fbar-box { min-width: 160px; max-width: 280px; }
  .fbar-ctl.fbar-sel > .fbar-box > .fbar-btn-text { flex: 1 1 auto; }
  .fbar-ctl.fbar-sel > .fbar-box > .fbar-ico { margin-left: auto; }
  /* 日期盒子：圆角按 antd 的 8px（选择框是 6px，两处不一样是 antd 自己的口径），宽度同设计器 */
  .fbar-ctl.fbar-date > button.fbar-box { border-radius: 8px; width: 150px; }
  .fbar-ctl.fbar-date > button.fbar-box > .fbar-btn-text { flex: 1 1 auto; }
  .fbar-ctl.fbar-date > button.fbar-box > .fbar-ico { margin-left: auto; }
  /* 范围：一只盒子两段 + 中间一枚箭头 + 右端日历。两段各占一半，min-width: 0 让长日期能省略号。 */
  .fbar-ctl.fbar-range > .fbar-box { border-radius: 8px; width: 240px; }
  .fbar-seg { display: inline-flex; align-items: center; flex: 1 1 0; min-width: 0;
    width: auto; margin: 0; padding: 0; height: 25px;
    font-size: 14px; font-weight: 400; line-height: 22px; text-align: left;
    border: 0; border-radius: 0; background: transparent; color: var(--page-text);
    --pico-background-color: transparent; --pico-border-color: transparent; --pico-color: var(--page-text); }
  .fbar-seg:hover { --pico-background-color: transparent; --pico-border-color: transparent; }
  .fbar-sep { display: inline-flex; align-items: center; justify-content: center;
              flex: none; width: 32px; color: var(--page-text); }
  .fbar-ctl.fbar-range > .fbar-box > .fbar-ico { margin-left: 4px; }
  /* 指标筛选器（§22.5）：一只盒子装「算子 + 数字框」。**算子是框里的一枚字，不是 input 的值**
     ——值那一格只放读者敲的数，于是 \`input.value\` 与 \`selection\` 那一份永远同形（收窄、比较、
     插值三处读的都是它）。宽度同设计器那颗（\`ReportFilterValueControl\` 的内联 style）。
     数字框那几条是把 Pico 给 input 的一整套（内边距、边框、底色、聚焦光晕）压平——它与
     \`.fbar-seg\` 是同一件事的两种元素，收法照抄那一段。
     **原生转盘按钮收掉**（\`appearance: textfield\`）：它是浏览器画的一对灰箭头，颜色不跟主题走，
     而且是这条栏里唯一一处「长在控件里面的系统 UI」。上界下界仍在（\`numCommit\` 收），
     读者照旧打得出、也照样越不了界。 */
  .fbar-ctl.fbar-num > .fbar-box { border-radius: 6px; width: 150px; }
  .fbar-ctl.fbar-num > .fbar-box:focus-within { border-color: var(--pico-primary); }
  .fbar-op { flex: none; padding-right: 2px; font-size: 14px; line-height: 22px; color: var(--page-muted); }
  .fbar-num-in { flex: 1 1 auto; min-width: 0; width: auto; height: 25px; margin: 0; padding: 0;
    font-size: 14px; font-weight: 400; line-height: 22px; text-align: left;
    border: 0; border-radius: 0; background: transparent; color: var(--page-text);
    --pico-background-color: transparent; --pico-border-color: transparent; --pico-color: var(--page-text);
    --pico-form-element-spacing-horizontal: 0; --pico-form-element-spacing-vertical: 0;
    appearance: textfield; -moz-appearance: textfield; }
  .fbar-num-in::-webkit-outer-spin-button, .fbar-num-in::-webkit-inner-spin-button {
    -webkit-appearance: none; margin: 0; }
  .fbar-num-in:focus, .fbar-num-in:focus-visible { outline: none; box-shadow: none; }
  /* 浮层：产物里**唯一**一个，日期用的日历与下拉用的选项表都往它里面画。
     挂 body 级 + \`position: fixed\`，为的是两件现成的事：格子有 \`overflow: auto\`
     （一行摆不下时要能滚），浮层留在里面会被裁掉、阴影也露不全；而全屏按钮走的是
     \`document.documentElement.requestFullscreen()\`，\`body\` 是它的后代，不会被 top layer 盖住
     ——正是应用里 \`lib/overlay-container.ts\` 那段注释记下的同一个坑。
     10px 圆角与那三层阴影是 antd 弹层的实测值（下拉与日期面板共用同一套），边框**不画**
     （antd 的弹层没有边框，靠阴影托起来）。内边距交给各自的内容：下拉是 4px、日历是 0。 */
  .fbar-pop { position: fixed; z-index: 60; padding: 0; background: var(--card-bg);
              border-radius: 10px;
              box-shadow: 0 6px 16px 0 rgba(0, 0, 0, .08), 0 3px 6px -4px rgba(0, 0, 0, .12), 0 9px 28px 8px rgba(0, 0, 0, .05); }
  @media print { .fbar-pop { display: none !important; } }
  .fbar-list { display: flex; flex-direction: column; padding: 4px; min-width: 152px; max-height: 264px; overflow: auto; }
  .fbar-opt { display: flex; align-items: center; gap: 8px;
              width: 100%; margin: 0; padding: 7px 12px; font-size: 14px; font-weight: 400; line-height: 22px;
              text-align: left; border: 0; border-radius: 6px;
              --pico-background-color: transparent; --pico-border-color: transparent; --pico-color: var(--page-text); }
  .fbar-opt:hover { --pico-background-color: var(--accent-hover); --pico-color: var(--page-text); }
  /* 选中：底给一层淡底、字走主色、再加粗——antd 的选中项就是这么三重 */
  .fbar-opt[aria-selected="true"] { --pico-background-color: var(--accent-hover); --pico-color: var(--pico-primary); font-weight: 600; }
  /* 多选那枚勾**钉在行尾**（antd 的选中标记在右边，不是左边的复选框） */
  .fbar-opt .fbar-check { flex: none; margin-left: auto; color: var(--pico-primary); visibility: hidden; }
  .fbar-opt[aria-selected="true"] .fbar-check { visibility: visible; }
  /* 日历：面板 320 宽、头 46 高（标题半粗、两边各一枚 22×45 的翻页键）、身 8px 18px，
     格子 39 高、日期块 27×27 / 6px 圆角——全是 antd 日期面板的实测值。
     月份名与星期名由 \`Intl.DateTimeFormat\` 现算（见 filterRuntimeJs），所以这里没有语言相关的字。 */
  .fbar-cal { width: 320px; }
  .fbar-cal-head { display: flex; align-items: center; height: 46px; padding: 0 8px; }
  .fbar-cal-title { flex: 1; text-align: center; font-size: 14px; font-weight: 600; color: var(--page-text); white-space: nowrap; }
  .fbar-nav { width: 22px; height: 45px; margin: 0; padding: 0; font-size: 14px; font-weight: 400; line-height: 45px;
              border: 0; border-radius: 0;
              --pico-background-color: transparent; --pico-border-color: transparent; --pico-color: var(--page-muted); }
  .fbar-nav:hover { --pico-background-color: transparent; --pico-color: var(--page-text); }
  .fbar-cal-grid { display: grid; grid-template-columns: repeat(7, 1fr); grid-auto-rows: 39px;
                   width: 284px; margin: 0 18px 8px; justify-items: center; align-items: center; }
  .fbar-wd { display: flex; align-items: center; justify-content: center; width: 100%; height: 39px;
             font-size: 14px; color: var(--page-text); }
  .fbar-day { width: 27px; height: 27px; margin: 0; padding: 0; font-size: 14px; font-weight: 400;
              line-height: 1; border: 0; border-radius: 6px;
              --pico-background-color: transparent; --pico-border-color: transparent; --pico-color: var(--page-text); }
  .fbar-day:hover { --pico-background-color: var(--accent-hover); --pico-color: var(--page-text); }
  .fbar-day[aria-selected="true"] { --pico-background-color: var(--pico-primary); --pico-color: var(--pico-primary-inverse); }
  /* 范围中间那几天给一层淡底，读者才看得出「选的是这一段」 */
  .fbar-day.fbar-range { --pico-background-color: var(--accent-hover); }
  .fbar-day.fbar-blank { visibility: hidden; }
  /* 面板底部那一条（antd 的 today / 预设那一栏）：带上边框、**两头各一颗**——
     左「今天」右「清空」（2026-09-26 用户：「底部左侧今天，右侧清空」）。 */
  .fbar-cal-foot { display: flex; justify-content: space-between; border-top: 1px solid var(--card-border); }
  .fbar-today, .fbar-clear { width: auto; margin: 0; padding: 0 12px; height: 38px; font-size: 14px; font-weight: 400;
                line-height: 38px; border: 0; border-radius: 0;
                --pico-background-color: transparent; --pico-border-color: transparent; --pico-color: var(--pico-primary); }
  .fbar-today:hover, .fbar-clear:hover { --pico-background-color: var(--accent-hover); --pico-color: var(--pico-primary); }
  /* 常态下不出；读者浏览器解不开 gzip 时由 runtime 置成 block（见 filterRuntimeJs）。
     自己占满一行：.fbar 是 flex，不写 flex-basis 它会挤到最后一个控件的右边。 */
  .fbar-note { display: none; flex-basis: 100%; margin-top: 6px; font-size: 12px; color: var(--tone-bad); }
  /* 上下各 12px 与页边那圈留白同数（长图的 FOOTER_PAD 镜像的就是这个数）。上边 12px 单独写：
     末页底下没有页间距那一格，页脚也不是「页」，所以它与末页之间就只隔这 12。
     **选择器必须写成 body > footer**：Pico 有一条 body>footer{padding-block:…}（0,0,2），
     光写 footer（0,0,1）会被它压住——页脚上下就成了 Pico 那个跟字号走的数（实测 19px），
     版面到此为止全白算（快照比长图高出 13.5px，实测过）。带上 body > 与它同分，而 baseCss
     是拼在 Pico **之后**的那一份样式表，同分即胜。打印页不带 Pico，这一条在那里照常生效。 */
  body > footer { margin: 12px 0 0; padding: 12px 0; color: var(--page-muted); font-size: 12px; }
  /* 导出物被 Ctrl+P 直接打印时工具条不该印上去。页名（.ptitle）**要**印：快照的瀑布态里它
     是「这页叫什么」的唯一出处，而打印本来就是瀑布（纸没有页签栏）。分页态的 .ptitle 由 Alpine
     的 x-show="flow" 收着，本来就不在纸上。 */
  /* 产物里的控件**一律不要聚焦装饰**。Pico 给按钮的焦点态加一圈主色光晕（实测
     \`rgba(2,154,232,.5) 0 0 0 2.375px\`），读者点一下就闪一圈蓝——产物是交付物，这一圈是噪音。
     顶栏那几颗（页签 / 分页-瀑布 / 全屏）、大屏那只页码，以及筛选栏里的按钮、选项行、日历格，
     全在这里收口：**一处真源**，免得哪天新加一颗控件又漏掉。
     与「选中 / 展开」分开：那些是状态标记（\`[aria-selected]\` / \`[aria-pressed]\` /
     \`[aria-expanded]\`），照旧有各自的底色或边框，别一起收拾掉。 */
  .tab:focus, .tab:focus-visible,
  .seg button:focus, .seg button:focus-visible,
  .fs:focus, .fs:focus-visible,
  .fbar-box:focus, .fbar-box:focus-visible,
  .fbar-seg:focus, .fbar-seg:focus-visible,
  .fbar-nav:focus, .fbar-nav:focus-visible,
  .fbar-today:focus, .fbar-today:focus-visible,
  .fbar-clear:focus, .fbar-clear:focus-visible,
  .fbar-opt:focus, .fbar-opt:focus-visible,
  .fbar-day:focus, .fbar-day:focus-visible,
  .dbar-crumb:focus, .dbar-crumb:focus-visible,
  .dbar-act:focus, .dbar-act:focus-visible,
  .nbar-chip:focus, .nbar-chip:focus-visible,
  .nbar-clear:focus, .nbar-clear:focus-visible,
  .sbox-x:focus, .sbox-x:focus-visible {
    outline: none; box-shadow: none; }
  /* 焦点态还得把**底色**也收回来。Pico 把 :focus 与 :hover 一视同仁——
     button:is(:hover,:active,:focus) 那条把底色换成 --pico-primary-hover-background，
     实测就是那片蓝；而按钮**点过一下就一直带着焦点**，于是常年蓝底（2026-09-20 用户报的
     「全屏 / 退出全屏按钮有蓝底」就是它）。上面那条只收了 outline 与 box-shadow，管不到变量；
     Pico 那条 (0,1,1) 又压得过我们这些类选择器 (0,1,0)，所以只能补一条同等特异、写在它后面的
     规则，把变量钉回**静息值**。
     :not(...) 是给**选中态**让路：实心主色 / 淡底那几条写在 (0,1,1) 上，多一条不带 :not 的
     .tab:focus（0,2,0）会把它们一起按平——顺带也保住 .fbar-day.fbar-range 那层范围淡底。 */
  .tab:focus:not([aria-selected="true"]), .tab:focus-visible:not([aria-selected="true"]),
  .seg button:focus:not([aria-pressed="true"]), .seg button:focus-visible:not([aria-pressed="true"]),
  .fs:focus, .fs:focus-visible,
  .fbar-opt:focus:not([aria-selected="true"]), .fbar-opt:focus-visible:not([aria-selected="true"]),
  .fbar-day:focus:not([aria-selected="true"]):not(.fbar-range), .fbar-day:focus-visible:not([aria-selected="true"]):not(.fbar-range) {
    --pico-background-color: transparent; --pico-border-color: transparent; --pico-color: var(--page-text); }
  /* 筛选栏那几件的静息底色各不相同，逐条钉回原值（fbar-box 是卡片白、日期两段透明） */
  button.fbar-box:focus, button.fbar-box:focus-visible {
    --pico-background-color: var(--card-bg); --pico-border-color: var(--card-border); --pico-color: var(--page-text); }
  .fbar-seg:focus, .fbar-seg:focus-visible { --pico-background-color: transparent; --pico-color: var(--page-text); }
  .fbar-seg[data-empty="1"]:focus, .fbar-seg[data-empty="1"]:focus-visible { --pico-color: var(--page-muted); }
  .fbar-nav:focus, .fbar-nav:focus-visible { --pico-background-color: transparent; --pico-color: var(--page-muted); }
  .fbar-today:focus, .fbar-today:focus-visible,
  .fbar-clear:focus, .fbar-clear:focus-visible { --pico-background-color: transparent; --pico-color: var(--pico-primary); }
  /* 收窄条那颗「清除全部收窄」的静息底色也是透明，字走轨道灰（与上面那颗主色字的不同） */
  .nbar-clear:focus, .nbar-clear:focus-visible { --pico-background-color: transparent; --pico-color: var(--page-muted); }
  /* 面包屑那两件的静息底色是轨道灰（不是透明），所以钉回的是它；容器里的 ✕ 与收窄条那几枚同款 */
  .dbar-crumb:focus, .dbar-crumb:focus-visible,
  .dbar-act:focus, .dbar-act:focus-visible,
  .nbar-chip:focus, .nbar-chip:focus-visible,
  .sbox-x:focus, .sbox-x:focus-visible {
    --pico-background-color: var(--head-bg); --pico-color: var(--page-text); }
  /* ── 窄屏那一档（D4，2026-09-27 换成乙）────────────────────────────────────────────
     这一档之前产物里**一个宽度断点都没有**（只有 @media print 与 prefers-reduced-motion）
     ——不是「改坏了要修」，是第一次给窄屏做决定（\`docs/REPORT-D4-RESPONSIVE-PLAN.md\` §3）。

     不做的话，360px 上每列只有 (360 − 24 − 11×12) / 12 = **17px**、\`w=6\` 的卡 162px 宽：
     图被压成竖条、表格两行字吃掉一整格、**一格 17px 手指点不中**（下钻／收窄／高亮／跳转
     在这档下全废）。坏法的根子在「列宽是 \`1fr\`、行高是绝对的 48px」——窄下去只压列不压行，
     卡片越窄越高，而 \`layout.h\` 还是老样子。

     **D4.1 当初做的是甲**（把页那一层栅格钉在 708px、让 body 出横向滚动条），理由是「三种策略
     里唯一不重新解释作者版面的一种」。2026-09-27 用户拍板换成**乙（单列堆叠）**，换的依据是
     真机读数：甲在 360px 上 \`scrollWidth\` **720** / 视口 **360** ⇒ **整页正好一半在屏外**，
     而分享页在手机上最常见的动作是**竖着读**——甲把「读」变成了「左右找」。甲还连累了窗口
     那一层：整页被钉住时窗口内容区里那张 12 列栅格一次都没被压过，一撤下限立刻塌成
     **12 × 15px**（\`F:/tmp/d6-probe.mjs\` 量），所以那笔账在甲下是**藏着的**、不是没有。

     做法是**三件一起**，缺一件都不成立：
     ① 两张栅格都改成单列（\`.page > .grid\` 与窗口内容区那张 \`.pnl-i > .grid\`）——只改页那
        一层的话，窗口内层会照旧 12 列塌成 15px 一条，而窗口现在整宽了、看得见；
     ② 每一格 \`grid-column: 1 / -1\` / \`grid-row: auto\`／高度交回内容——**这三个都得带
        \`!important\`**：落位是**内联**写的（\`componentHtml\` 与 \`panelHtml\` 各写一句），内联
        压得住外部规则，窗口内层那张的 \`grid-auto-rows\` 也是内联；
     ③ 名次用 \`order: var(--sp-o, 0)\`，值由**生成期**算好写进每一格（\`narrowOrderOf\`）——
        DOM 序不是阅读序，见那个函数的注释。

     \`layout.h\` 在窄屏下**失去意义**（行高改由内容定），这是乙的已知代价：交付物那三面
     （PNG / PDF / PPTX）与桌面都不受影响，只有 640px 以下不按行数排。

     断点为什么只有一档、为什么是 640：分享页在手机上是 360–430，而平板 768 上每列还有
     51px、12 列版面仍然看得清 ⇒ 640 落在两者之间。多档（手机／平板／小桌面）意味着三套
     版面，而这一面**没有设计输入**（没人给过手机版的版面稿）。

     **PNG / PDF / PPTX 是定宽交付物、不响应**——它们的宽由 \`IMAGE_CONTENT_W\` 定死，与窗口宽
     无关（PDF 出纸宽也是 \`IMAGE_W\` > 640，落不进这一档），所以这一段只长在 HTML 产物这一面
     （谁把响应式做进那三面，就是让交付物随「导出时窗口多大」而变）。 */
  @media (max-width: 640px) {
    /* 两张栅格都塌成一列。窗口内容区那张（\`.pnl-i > .grid\`）现在**必须一起改**：它的列宽是
       「父的内容宽 ÷ 12」这条公式，页宽钉 708 时它没被压过；页放开了、窗口整宽了，再让它保持
       12 列就是每列 15px——子卡被 \`.pnl\` 的 \`overflow: hidden\` 裁成一条缝。 */
    .page > .grid, .pnl-i > .grid { grid-template-columns: minmax(0, 1fr); grid-auto-rows: auto !important; }
    /* 每一格整宽、高矮由内容定、按生成期算好的名次流下去。
       三个 \`!important\` 是**必需**的（不是防御性写法）：\`grid-column\`/\`grid-row\` 是内联在卡片与
       窗口上的，样式表这几点压不住内联。\`order\` 只在**这一档**里生效——这正是名次走
       \`--sp-o\` 而不是直接写 \`order\` 的原因（见 \`narrowOrderDecl\`）。 */
    .page > .grid > *, .pnl-i > .grid > * {
      grid-column: 1 / -1 !important; grid-row: auto !important; height: auto !important;
      order: var(--sp-o, 0); }
    /* 量过列宽的表（\`.tfixed\`）的那条 \`min-width\` 已经搬到无条件那一处（2026-09-26）——
       它的道理与宽度无关，窄屏只是**最狠**的那一档（那边的实测：708px 卡片下后 8 列的份额是
       0px，不是被省略号截掉、是根本画不出来）。别再在两边各写一遍。 */
    /* 筛选栏（D4.4）：**控件不缩，缩的是标签**。

       先记一条量出来的事实：方案 §2 ④ 把症状写成「两个控件就 320px+，360px 上必换行/溢出」，
       而「必换行」是**设计如此**——\`.fbar\` 本来就是 \`flex-wrap: wrap\`（下面无条件那条）。
       实测四个宽度 × 两条载体（\`F:/tmp/d4-fbar.mjs\`）：四字标签下**一次溢出、一次重叠都没有**，
       360 与 430 上栏自己折成两行、零枚控件出界。所以这一卡要修的不是「没折行」。

       真正会溢出的那一种是**标签长**：\`.fbar-item\` 是 \`inline-flex\`、里面那句标签是
       \`white-space: nowrap\`，于是这一项的**最小宽度 = 标签整句 + 6 + 控件的 160**，
       比栏的内容盒还宽——\`flex-wrap\` 对它无能为力（换行是把**整项**挪到下一行；
       项本身比栏宽时，挪到哪一行都放不下）。实测（360、栏内容盒 310px、
       标签「客户地区（大区/省区/城市三级）」）：两项各 **343.36px**，双双向右**溢出 33.36px**，
       越过栏自己的边框画在页面上，而 360 的视口装不下 ⇒ 方案 D4.4 那条「每一枚控件都在
       视口内」当场不成立。430 起就不复现了（栏内容盒 406px），所以这是窄屏独有的。

       修法为什么是「让标签缩」而不是「把控件改窄」：那几个宽度（下拉 160~280 / 日期 150 /
       范围 240）是照设计器里那颗 antd 控件量出来的，改了就破「所见即所得」——与上面
       \`.tfixed\` 那条「量过的列宽必须还是量过的那个数」同一条理由。
       \`overflow: hidden\` 那一句不是装饰：flex 项的自动最小尺寸**只在 \`overflow: visible\`
       时才取内容宽度**，给了 \`hidden\` 它才真的缩得下去，\`text-overflow\` 才有东西可省略。 */
    .fbar-item { min-width: 0; max-width: 100%; }
    .fbar-item > span { overflow: hidden; text-overflow: ellipsis; }
  }
  /* ── 手指那一档（D4.3）────────────────────────────────────────────────────────────
     与上面那条**分开写**（§3.3）：窄屏手机是触屏，但触屏笔记本不窄（1440px 宽、没有鼠标）。
     合成一条的两种后果——「触屏笔记本上版面被降级」与「窄屏鼠标上热区过大」——都没人要。

     **表格那一头不需要任何规则**，先记一条量出来的事实（原稿以为问题在这儿）：\`<tr>\` 整行
     跨满卡片（360 上 682px、1440 上 1390px），委托认的是 \`closest('tr')\`，一行里**任意位置**
     点下去都命中那一行——实测两宽度 × 两档横滑 × 逐位置 **60/60**（\`F:/tmp/d4-hit-tap.mjs\`）。
     原稿那条「CSS 放大命中区、\`hitCell\` 仍按列号算」的风险**不存在**：表那一支根本没有列号
     运算，\`stampRows\` 给每个 \`<tr>\` 盖的是**一个**值。行高 31.41px 也改不得：那是作者的版面
     （§3.3「而不是把格子画大」——同一句也挡住了「把行撑到 44px」那条路）。

     **图上那一支也不在这里**：它改的是命中盒而不是样式，落在 runtime（\`bandAt\`，§3.3 的
     「整列可点」）。CSS 在这一档唯一能定的是下面这一句。

     \`-webkit-tap-highlight-color\` 关掉的是**浏览器自己**盖在受击元素上的那层灰闪。热点那几行
     本来就会被盖上选中态（\`pick-fade\`），两层高亮叠着看，读者读到的是「点了两下」；而它只在
     触屏上存在，所以只能长在这一档里。挑 \`*\` 而不是某几个选择器：这个属性**不是继承的**，
     逐个点名会漏掉下一张新加的卡。 */
  @media (pointer: coarse) {
    * { -webkit-tap-highlight-color: transparent; }
  }
  @media print { .bar { display: none; } }`
}

/** 打印页额外要的**流式**规则。
 *  纸张、方向、边距、缩放**刻意不写在这里** —— 那些由 WebView2 的打印设置给；
 *  同一件事两处定义，早晚会漂。这里只管「怎么断页」。
 *
 *  **不覆盖 body 底色**：页面底色就是主题的 `page.bg`，由 `baseCss` 那一句给（它紧挨着拼在前面）。
 *  从前这里写死 `background:#fff`，把卡片版式赖以成立的那层底色抹掉了——白底上摆白卡片，只剩
 *  一圈极浅的边框。Rust 侧 `print_pdf.rs` 的 `SetShouldPrintBackgrounds(true)` 就是为它开的。
 *
 *  **卡片的外边距 = 那圈灰边**：与快照的 `body{padding:12px}`、长图的 `IMAGE_PAD` 是同一个数。
 *  它**不能**指望纸的留白顶替：纸的留白是**白**的（可印区之外不画底色，把 `html` 也铺上底色
 *  一样不画），于是卡片会顶着一圈白边——正是「导出比纸张窄」那个观感的来源。所以 Rust 侧
 *  `print_pdf.rs` 的 `MARGIN_IN` 现在是 **0**，纸边到纸边全是这层底色，留白全归这里给。
 *  代价是视图宽度要按「灰边 + 1180 栅格」算，见 `report-actions.ts` 传进 `printReportPdf` 的宽度。
 *
 *  纵向那 12px 写在 `.page` 上而不是 `body` 上，是为了**跨页**：body 的内边距是整份文档一个盒子
 *  的，上下只有头尾各吃一次，第二张纸起就贴边了。`.page` 会被分片（内容比纸高时从里面断开），
 *  `box-decoration-break: clone` 让**每一片**都当成独立的盒子重画一遍内边距——于是每一张纸顶上
 *  都有那 12px，纸从哪儿断开都一样。左右仍归 body（`.page` 跟着 body 的内容盒对齐，不重复）。
 *
 *  底下那 16px 这里**自己写一遍**（快照那份挂的是 `.flow` 里那两条）：打印页没有 `.flow` 这个类。
 *  瀑布态另有一组（`PRINT_CSS_FLOW`，见下）把这两条换掉——见那里。 */
/** 导出面板那个「版式」：`paged` = 分页（快照带页签、PDF 每页换纸、xlsx 一页一张表、
 *  PNG 每页一张图），`flow` = 瀑布（全部串成一条）。四个渲染面共用这一个名字。 */
export type ReportLayoutMode = 'paged' | 'flow'

const PRINT_CSS_BASE = (g: PageGeometry) => `  body { padding: 0 ${g.pad}px; }
  .page { padding-top: ${g.pad}px; padding-bottom: 16px; margin-bottom: 16px;
          box-decoration-break: clone; -webkit-box-decoration-break: clone; }
  .cell { break-inside: avoid; }
  th { position: static; }
  .chart-img { display: block; }`

/** 分页与瀑布在打印上的**唯一**差别：报表页之间要不要换纸。其余规则两边逐字相同，
 *  所以差别只留这一条，别的照旧写在 `PRINT_CSS_BASE` 里。 */
const PRINT_CSS_PAGED = `  .page + .page { break-before: page; }`

/** 瀑布态打印页：不换纸、连排。`PRINT_CSS_BASE` 那 16 下内距 + 16 外距归零，「页名上面那 24」
 *  改由 `padding-top` 给 —— 打印页没有 `.flow` 这个类，而纵向留白本来就写在 `.page` 上
 *  （靠 `box-decoration-break: clone` 每张纸各吃一遍）。页名**下方**那 12 由 `baseCss` 的
 *  `.ptitle` 给，两个态共用。
 *
 *  **不出页名时退回 12**：那时它就是页与页之间唯一的一格，与栅格 gap 同数 —— 整份看起来是
 *  连续的一页，与另外三个面同一个口径。这也是这里必须分流、不能让页名自带 margin 的原因。 */
const PRINT_CSS_FLOW = (showNames: boolean, g: PageGeometry) =>
  `  .page { padding-top: ${showNames ? g.pageGap : g.gapPx}px; padding-bottom: 0; margin-bottom: 0; }`

function printCss(layout: ReportLayoutMode, showNames: boolean, g: PageGeometry): string {
  return layout === 'flow' ? `${PRINT_CSS_BASE(g)}\n${PRINT_CSS_FLOW(showNames, g)}` : `${PRINT_CSS_BASE(g)}\n${PRINT_CSS_PAGED}`
}

/** 打印页就绪哨兵：页面 load 后把 document.title 置成它，Rust 侧靠轮询窗口标题等这个值。
 *  打印页没有任何异步内容（图是 data: URL，随文档一起解码），所以 load 就等于「整页画好了」。
 *  Rust 侧（print_pdf.rs）持有同一个字面量 —— 改这里要一起改。 */
export const PRINT_READY_TITLE = 'SP_PRINT_READY'

/** 产物里那段筛选 runtime 要的东西。**一份 cube 都没有就整段不生成**——一份没有物化数据的产物
 *  不该背着一台归并机（省下的约 10KB 是卡片渲染器与 cube 解码器那份源码）。
 *
 *  多源报表里带的是**一串** cube（每条自带 `sourceId`），归并时按卡片所属源各查各的那份。 */
interface RuntimeFilter {
  cubes: readonly ReportCubeEmbed[]
  empty: string
  noMatch: string
  /** 合计行首格那句（`ReportFilterLabels.totals`）。与 `noMatch` 一样是**生成时注进去的那个串**，
   *  不是运行时算的：产物不发 i18n。 */
  totals: string
  /** 分组小计行首格那句**模板**（`ReportFilterLabels.subtotal`），同 `totals` 由生成期注进来。 */
  subtotal: string
  /** 卡片头的对齐默认（`report.headAlign`，2026-10-14）。**留空 = 不注入** ——
   *  那样产物的字节与从前**逐字相同**（基线判据钉着），配了才多一句 `var HEAD_ALIGN`。 */
  /** 🔴 **图例水平对齐**的报表级那一档（`report.legendAlign`，2026-10-16）。与 `headAlign` 同一条：
   *  **留空 = 不注入** —— 那样产物的字节与从前逐字相同（基线判据钉着），配了才多一句 `var LEGEND_ALIGN`。
   *  ⚠️ 这一段是**生成期内联出去的源码**：报表级那一档在这里烘成字面量，运行时读不到 `report`。 */
  legendAlign?: ReportAlign
  headAlign?: ReportAlign
  /** **数值列的报表级默认格式**（`report.numberFormats`，2026-10-16）。与上面两条同一条规矩：
   *  **留空 = 不注入** —— 那样产物字节与从前逐字相同，配了才多一句 `var REPORT_NMF`，
   *  重画那一趟走 `CELL.formatsWithDefault(comp, REPORT_NMF)`。
   *  ⚠️ 这一段是**生成期内联出去的源码**：那份默认在这里烘成字面量，运行时读不到 `report`。 */
  numberFormats?: ReportNumberFormat[]
  /* 🔴 **`hoverFormatted` 这个开关没有了**（2026-10-17 用户：「模板自定义的样式没有和普通的一样」）：
     从前只给「配过数字格式」的卡换函数版 hover，没配的仍是 ECharts 自己那套行结构 ⇒ 同一份
     报表里两张图的 tooltip 长得不一样。现在**每张图都走同一套**（`withHoverFmt` 恒发），
     没配格式的那一格按「不格式化」印 —— 与表格里同一格**同一条口径**。
     tooltip 只活在交互式 HTML 这一面（长图 / PDF / PPTX 不画它），所以这里写函数没有副作用。 */
  /** 对比卡那四个表头（`ReportFilterLabels.compare`），同上。 */
  compare: CompareLabels
  /** 表内搜索的两句（`ReportFilterLabels.search` / `searchNone`），同上——**重画那一趟要用**：
   *  它换的是整格的 innerHTML，搜索框与「零匹配」那句都是那一格里长出来的。 */
  search: string
  searchNone: string
  selection: Record<string, FilterValue[]>
  /** 自绘控件要的那几个词与语言（见 `ReportFilterLabels`）：产物不发 i18n，生成时注进去 */
  labels: ReportFilterLabels
  /** 逐组件的**维度下限** `n`（`drillDimsFloor`，只有声明了阶梯的图/表在里面）。
   *
   *  **烘的是这个数而不是「最深能钻到第几层」**：那个数还差一步——阶梯**实际物化到了几级**
   *  由 cube 决定（超限逐级回退发生在生成期，§7.3），而 cube 在产物里要到解码之后才拿得到
   *  （`view.drill.names`）。于是运行时那句判据是 `j + n < view.drill.names.length`：
   *  `n` 从定义来（这里烘）、级数从数据来（解码后读），两件事各归各的真源。
   *
   *  **为什么不内联 `CHART_NEEDS` 那张表**：它是 45 行的一张表，而判据只用得上一个数；
   *  烘进去既省一整个表的内联，也让运行时只剩一句减法。 */
  dimsFloor: Record<string, number>
  /** 逐组件的**每一步的展开方式**（`drillHowsOf`，§6.6）：`{ "c1": ["原位","抽屉","弹窗"] }`。
   *  五个面值里只有三种壳 + `结束` 会被 `howAt` 读出来判断（`原位` 是缺省的那一档）。
   *
   *  **与 `dimsFloor` 同一条链、同一个门槛**（都是纯定义、都由 `steps` 派生），所以一起烘。
   *  运行时那两处读它：`howAt()`（点下去该走哪条路，§6.6 那张表）与 `canDrill` 的右半句
   *  （「轴画满了但链尾步挑着视图」也要给热区，§1.3——那半句另读 `boxSteps` 的 `tail`）。 */
  drillHows: Record<string, DrillHow[]>
  /** 逐组件的**容器步配置**（`boxStepsOf`，§4）：`{ "c1": { "1": { members: ["c3"], view: "p_2" } } }`。
   *  与 `drillHows` 同一条链、同一个门槛；`kind` 只在弹窗步上出现、`view` 只在作者给这一步配了
   *  视图时出现（两个都在时 **`view` 赢**）、`tail` 只出现在链尾步上（见 `BoxStepCfg`）。 */
  boxSteps: Record<string, Record<string, BoxStepCfg>>
  /** 逐组件的**逐级点法**（`stepActsOf`，2026-09-25 逐级点一格）：
   *  `{ "c1": { "0": { act: "narrow" }, "2": { act: "jump", to: "p3", field: "地区" } } }`。
   *
   *  **只收真有 `act` 的步**（缺省那一档是「往下钻」，写出来只是给每一级多一个字节），所以
   *  **老产物里这一整张表是空的**——那正是回落那半句的用武之地（`STEP_ACTS[cid][j]?.act ??
   *  comp.onClick`），老定义逐位不变靠的就是它。与 `drillHows` 同一条链、同一个门槛。 */
  stepActs: Record<string, Record<string, StepActCfg>>
  /** 逐卡：**哪几条筛选器不作用于它**（`panelScopesOf`，2026-09-25 窗口标题栏筛选器）。
   *  空表 = 这份报表没有窗口级筛选器（今天与老产物的样子）。 */
  panelScopes: Record<string, string[]>
  /** **明细卡**（`mode:'detail'`）的组件 id（§22.4）。`redraw` 那一趟因为「cube 里没有它的视图」
   *  本来会整格跳过，而明细表恰恰是这一条要动的唯一一族卡片——所以这份名单要让运行时拿得到。
   *
   *  **烘 id 而不是让运行时自己比 `query.mode === 'detail'`**：那条判据在 `report-design.isDetail`
   *  里只写了一次（设计器、导出、cube 判定三处共用），在产物里再抄一遍就是第四处——将来多一档
   *  形态时漏掉的正是抄出来的那几份。 */
  detailIds: string[]
  /** 那几条**指标筛选器**的定义（`measureFilterDefsOf`，§22.5），**按源分好**：
   *  `{ "订单": [{id, field, op}] }`。`field` 是**指标名**、`op` 是作者定的算子。运行时拿它 +
   *  `selection` 现算门槛（`measureHavingOf`），并进正在归并的那个视图。
   *
   *  **为什么要按源分**：筛选器可以限定作用范围（`f.sources`）。维度那几档进不了别的源的
   *  cube 是因为 sidecar 按源建 `filterGrain`，指标这一档没有那样一道闸——不分源的话，
   *  限定到 A 的阈值会**顺带筛掉 B 上那张同名指标卡**（两份源都有「金额合计」是常事），
   *  而屏幕上完全看不出区别。分完之后两边同一条口径：这一源这一条的名单里没有它。
   *
   *  **空对象 = 这份报表没有这条通道**（老产物逐字节同款：多一个 `{}` 常量而已，正文一个
   *  字节都不变）。 */
  mFilters: Record<string, { id: string; field: string; op: HavingOp }[]>
  /** 逐组件的**成员块小标题**（`drillTitlesOf`，§4/§6.6）：`{ "c3": "柱状图 · 地区 → 城市" }`。
   *  **只装真被 `members` 引用到**的几个——41 个类型名整张表进每一个产物是白背。 */
  titles: Record<string, string>
  /** 逐页的**插值上下文底稿**（`textVarsOf`，§5.3）：`{ "p1": { reportName: …, … } }`。
   *
   *  烘的是**同一个函数**的返回值——`{}` 那一半由它给，读者点出来的那一半由运行时覆盖
   *  （`textVarsAt`）。**不烘「文档那三样 + 日期」的另一个形状**：那样运行时就得多知道一份
   *  「哪个字段从哪儿来」，`textVarsOf` 以后加一样，产物里的文本块会静默拿不到。
   *  页数通常是个位数，四条短串一页，代价可以忽略。 */
  textVars: Record<string, ReportTextVars>
}

/** 读者在工具条上换主题那一段。**它不藏在 `filterRuntimeJs` 里**：一份没有内嵌 cube 的产物
 *  照样有工具条与底色，那上面的主题也该拨得动。
 *
 *  换主题只动两处：`<html>` 上那两个属性（用哪一套 CSS 变量、Pico 走浅壳还是深壳），以及这个
 *  `THEME`。其余全交给 `redraw()`——卡片正文、条件格式、色阶、图表 option **本来就都是按 `THEME`
 *  现算的**（`CELL.cellBodyHtml` / `CELL.chartOption` 都收它），所以「实时」不需要任何新的渲染路径，
 *  也就不存在「切了主题但某一块没跟上」的第二种实现。
 *
 *  各套的**值**在生成时就全带在产物里（`themeVarsCss` 出 CSS 那份、这里出运行时这份），
 *  产物照旧断网双击可开。 */
function themeRuntimeJs(
  themes: Record<string, ReportTheme>,
  name: string,
  /** 各套的中文名。**与筛选器那套标签分开传**：那边是「全部/清空/已选 N 项」，这边是主题名，
   *  两个对象各归各的（早先这里误读过 `L.themes`，而 `L` 是筛选器那套——真实产物里必然 undefined）。 */
  labels: Record<string, string>,
): string {
  return `
  /* ---- 主题：每一套的变量都在产物里，读者拨的就是 <html> 上那个属性 ---- */
  var THEMES = ${jsLiteral(themes)};
  var THEME_NAME = ${jsLiteral(name)};
  var THEME_LABELS = ${jsLiteral(labels)};
  var THEME = THEMES[THEME_NAME] || THEMES.business;
  var THEME_KEY = 'sp-report-theme';
  function escAttr(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  /* ---- 弹层 ---- */

  var pop = null, openCtl = null, off = false;

  /** 每次开都**要一只干净的节点**（见 \`closePop\` 里那段：旧节点的监听会被带下去）。
   *  挂 body 级：格子有 overflow:auto，浮层留在里面会被裁掉、阴影也露不全；而全屏按钮走的是
   *  document.documentElement.requestFullscreen()，body 是它的后代，不会被 top layer 盖住
   *  ——应用里 lib/overlay-container.ts 那段注释记的是同一个坑。 */
  function popEl() {
    pop = document.createElement('div');
    pop.className = 'fbar-pop';
    // 先藏着，等 \`placePop\` 定了位再露——不然会在左上角闪一下（那里 \`p.hidden = false\` 在前，
    // 量尺寸在后，所以藏着不影响测量）。
    pop.hidden = true;
    document.body.appendChild(pop);
    return pop;
  }

  function closePop() {
    // **把节点整个摘掉，不能只清空它。** \`optionsInto\` / \`calendarInto\` 都是往传进来的宿主上挂
    // 一个 click，而这一只浮层是共用的：只清 innerHTML 的话，那颗旧的 click 还挂在这个节点上，
    // 下一次开别颗控件、再挂一个——于是**按一下选项，前面开过的每一个筛选器的 selection 都被
    // 写成同一个值**（开第二次写两个、第三次写三个）。症状是「改一个，其余全变成一样了」，
    // 而且不只是显示：正文的取数也跟着那份被写坏的选择走。
    // 监听随节点走，换一只新的就是最省事的解（\`popEl\` 每次都新建）。
    if (pop) { pop.hidden = true; pop.innerHTML = ''; pop.remove(); pop = null; }
    if (openCtl) {
      // 范围那只是**一只盒子两段**，展开态两段一起收（只收一段会留下半截按下的样子）
      Array.prototype.forEach.call(openCtl.querySelectorAll('[aria-expanded]'), function (b) {
        b.setAttribute('aria-expanded', 'false');
      });
    }
    openCtl = null;
  }

  /** 贴着宿主下沿居中；下面放不下就翻到上方，最后再按视口夹一次。
   *
   *  **用现在这一只 \`pop\`，不再要一只新的**：\`popEl()\` 现在是「每叫一次造一只」，这里再叫一次
   *  就会把 \`build()\` 刚填满的那只丢掉、把一只**空**节点摆出去——症状是点了下拉什么也不出。
   *  （从前 \`popEl()\` 有 \`if (pop && pop.parentNode) return pop\` 兜着，才一直是这一句没事。） */
  function placePop(ctl) {
    var p = pop || popEl();
    p.hidden = false;
    var r = ctl.getBoundingClientRect();
    var pw = p.offsetWidth, ph = p.offsetHeight;
    var left = Math.max(8, Math.min(r.left + (r.width - pw) / 2, window.innerWidth - pw - 8));
    var top = r.bottom + 6;
    if (top + ph > window.innerHeight - 8) {
      var above = r.top - ph - 6;
      top = above >= 8 ? above : Math.max(8, window.innerHeight - ph - 8);
    }
    p.style.left = Math.round(left) + 'px';
    p.style.top = Math.round(top) + 'px';
  }

  function openFor(ctl, build) {
    if (off) return;
    // 再点一次同一颗 = 收起（与原生下拉同一个手势）
    if (openCtl === ctl && pop && !pop.hidden) { closePop(); return; }
    closePop();
    openCtl = ctl;
    var p = popEl();
    p.innerHTML = '';
    build(p, ctl);
    placePop(ctl);
    /* 浮层里若有「当前这一项」，滚到看得见的地方（只有主题那支挂了 \`data-center-picked\`）。
       位置在这儿而不在 \`build\` 里：\`build\` 那会儿浮层还 \`hidden\`，量不到高度。 */
    centerPicked(p);
    Array.prototype.forEach.call(ctl.querySelectorAll('[aria-expanded]'), function (b) {
      b.setAttribute('aria-expanded', 'true');
    });
  }


  /** **打开的浮层里若有「当前这一项」，把它滚到看得见的地方。** 只有主题那支挂了
   *  \`data-center-picked\`——主题有五十多套、列表高只有 264px，不滚的话每次打开都停在开头
   *  那几套，「我现在是哪套」得自己往下翻。筛选器那支不动（它的取值一屏多半放得下，且当前值
   *  滚出去要有很长的字典；真要动，往它那只 \`.fbar-list\` 上挂同一个属性就行）。
   *
   *  🔴 **必须等 \`placePop\` 之后调**：\`build\` 那会儿浮层还 \`hidden\`（\`display: none\`），
   *  \`clientHeight\` 量出来是 0，照那个数居中会滚到一个歪的地方。
   *  🔴 **量位置用 rect 相减、不用 \`offsetTop\`**：\`.fbar-pop\` 是 \`position: fixed\`、
   *  \`.fbar-list\` 自己不定位 ⇒ 行的 \`offsetParent\` 是那只浮层，\`offsetTop\` 是相对浮层的，
   *  不是相对滚动区的。
   *  🔴 **夹在 \`0 ~ scrollHeight - clientHeight\` 之间**：不夹的话最后那几套会被滚到列表外
   *  面去（浏览器自己也会夹，但各家的夹法不一样，这里显式说清楚要什么）。 */
  function centerPicked(p) {
    var list = p.querySelector('.fbar-list[data-center-picked]');
    if (!list || list.scrollHeight <= list.clientHeight) return;
    var cur = list.querySelector('[aria-selected="true"]');
    if (!cur) return;
    var lr = list.getBoundingClientRect(), cr = cur.getBoundingClientRect();
    var want = cr.top - lr.top + list.scrollTop - (list.clientHeight - cr.height) / 2;
    list.scrollTop = Math.max(0, Math.min(want, list.scrollHeight - list.clientHeight));
  }

  var THEME_CHECK =
    '<svg class="fbar-check" viewBox="0 0 14 14" width="12" height="12" aria-hidden="true" focusable="false">' +
    '<path d="M2.2 7.4 5.4 10.6 11.8 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  /** 工具条上那颗主题下拉：**与筛选器那颗同一只浮层、同一套选项行**（\`.fbar-list\` / \`.fbar-opt\`
   *  就是筛选器那套类名），只是数据源不同——那边是某一列的字典取值，这里是各套主题的名字。
   *  **不复用 optionsInto**：那个绑着 data-opts / selection[fid] / 多选三件事，主题一样都不占，
   *  硬塞进去要给它加三种判据，比各写二十行难读。浮层那套（popEl / openFor / placePop）是共用的，
   *  开与关仍走 filterRuntimeJs 里那一段委托——它是唯一管着 pop / openCtl 的地方。 */
  function themePickInto(root, ctl) {
    var names = Object.keys(THEMES);
    // \`data-center-picked\`：打开时把当前那套滚到中间（见 \`centerPicked\`）。
    var html = '<div class="fbar-list" role="listbox" data-center-picked>';
    for (var i = 0; i < names.length; i += 1) {
      var n = names[i];
      html += '<button type="button" class="fbar-opt" data-theme-key="' + n + '" role="option" aria-selected="' +
        (n === THEME_NAME ? 'true' : 'false') + '">' +
        '<span class="fbar-opt-text">' + escAttr(THEME_LABELS[n] || n) + '</span>' + THEME_CHECK + '</button>';
    }
    root.innerHTML = html + '</div>';
    root.addEventListener('click', function (e) {
      var t = e.target;
      var opt = t && t.closest && t.closest('[data-theme-key]');
      if (!opt) return;
      applyTheme(opt.getAttribute('data-theme-key'));
      closePop();
    });
  }

  /** 工具条那颗按钮上印着当前这套的名字。启动时也扫一遍：读者上次挑的可能不是作者这套。 */
  function syncThemePick() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-theme-label]'), function (el) {
      el.textContent = THEME_LABELS[THEME_NAME] || THEME_NAME;
    });
  }

  /** 换主题。\`redraw\` 只在有数据（内嵌了 cube）的产物里才有，没有就只换 CSS 那一层。 */
  function applyTheme(next) {
    if (!THEMES[next]) return;
    THEME_NAME = next;
    THEME = THEMES[next];
    var root = document.documentElement;
    root.setAttribute('data-report-theme', next);
    root.setAttribute('data-theme', THEMES[next].dark ? 'dark' : 'light');
    if (typeof redraw === 'function') redraw();
    syncThemePick();
    // 写不进去（无痕模式、file:// 下禁用存储）不影响这一次切换，只是记不住
    try { window.localStorage.setItem(THEME_KEY, next); } catch (e) {}
  }

  /* 委托挂在 document 上：\`__reportUpdate\` 会把工具条连同正文一起换掉，挂在按钮上的监听
     活不过那一次（与筛选器那段同一个理由）。 */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var pick = t.closest('[data-theme-pick]');
    if (pick) applyTheme(pick.getAttribute('data-theme-pick'));
  });

  /* 读者上次挑的那套：只看**这个浏览器**。产物是分享物——作者定的那套是默认，但读者翻过一次
     主题、刷新一下又跳回去的话，这个开关就等于没做。存 localStorage，**不写进文件**。 */
  try {
    var keptTheme = window.localStorage.getItem(THEME_KEY);
    if (keptTheme && THEMES[keptTheme] && keptTheme !== THEME_NAME) applyTheme(keptTheme);
  } catch (e) {}`
}

/** 产物里那段筛选逻辑（方案第七节的 reducer）。**它不是第二套 DSL**：筛选在编译期就已经成了
 *  「这一列允许哪些字典下标」，这里只做扁平 cube 上的加法与取极值——不解析条件、不生成 SQL、
 *  不复制 `query_dsl` 的任何校验。一旦这里长出第二条编译路径，就退化成本方案明确否掉的
 *  「把查询引擎塞进 HTML」了。
 *
 *  `reduceComponent` 与卡片渲染器都是**把现成的源码内联进来**（`Function.prototype.toString`，
 *  见 `report-cell.ts` / `report-dataset.ts`），所以产物重画的每一格与屏幕上那份是同一份实现。
 *
 *  **控件是自绘的**：一颗按钮 + 一只 body 级的浮层，日历与选项表都往那里面画。原生 `<select>` 与
 *  `<input type=date>` 撤了——它们的弹层由浏览器/系统画，阴影圆角够不着，日期的显示格式更是由
 *  浏览器语言定的（实测加 `lang` 也没用）。
 *
 *  自绘之后状态**只有 `selection` 一处**，DOM 是它的纯视图：不再像原生控件那样需要从页面上反读
 *  （从前的 `readHost` / `readSelection` 因此整段撤掉）。 */

/** 内联一个模块函数进产物：**声明名取打包后的真名**，再把这段 runtime 用的字面名字指过去。
 *
 *  为什么不直接写 `var reduceComponent = ${reduceComponent.toString()}`：发布那份是 minify 过的，
 *  内联体里对别的函数的引用已经压成短名（`ht(...)`、`u0(...)`），而字面声明只认 `cubeDimNames`、
 *  `reduceComponent`——产物里于是 `ReferenceError: ht is not defined`。**首屏看不出来**（那份正文是
 *  生成期画好的），一拨筛选或一点下钻就整段哑掉，而 dev 那条路不压缩、两边同名，所以在开发机上
 *  永远复现不了。名字相同时不重复声明，dev 的产物逐字不变。
 *
 *  `report-cell` 里那份（`FNS`/`CONSTS`）用的是同一招：靠 `Function.prototype.name` 与探针取真名。 */
function inlineFn(f: (...args: never[]) => unknown, literal: string): string {
  const real = f.name
  return real && real !== literal
    ? `var ${real} = ${f.toString()};\n  var ${literal} = ${real};`
    : `var ${literal} = ${f.toString()};`
}

/** **运行时重画时那一份 `comp` 的表达式**：报表级那几档默认按需套上去 ——
 *  「数值列格式」与「卡片头对齐」两档，**不配就一个字都不多**（产物字节与从前逐字相同）。
 *  与生成期那条链（`componentHtml` 里的 `shown`）**同一个顺序、同一批函数**：
 *  两处各写一份的话，症状是「拨一下筛选，卡片上的单位/对齐跳回原样」。 */
function renderCompExpr(opt: RuntimeFilter): string {
  let e = 'comp'
  if (opt.numberFormats?.length) e = `CELL.formatsWithDefault(${e}, REPORT_NMF)`
  if (opt.headAlign) e = `CELL.headWithDefault(${e}, HEAD_ALIGN)`
  return e
}

/** **产物 runtime 里那段「hover 也按数字格式走」**（用户口径 2026-10-16：「数字格式要支持配置单位
 *  和**小数点后的位数**」—— 那串字符串模板只拼得出单位，小数位拼不出来）。
 *
 *  🔴 **2026-10-17 起那份实现不再手写在这里**：它就是 `report-chart.withHoverFmt` 本体
 *  （`inlineFn` 把源码塞进来）。从前这一处是**手写的一段 JS**、画布那边干脆没有 ⇒ 同一张图，
 *  屏幕上 hover 一种读数、产物里另一种（用户报的「图表不生效」正是这一族的头一个症状）。
 *  内联细节见那个函数上的注释：**自足 + 一个反引号都不许写**。
 *
 *  ⚠️ **恒发**（2026-10-17 起）：配了格式的卡与没配的卡 hover 必须是同一套样子 —— 从前那个
 *  「配过才发」的开关正是「模板自定义的样式没有和普通的一样」的来源。 */
function hoverFormatJs(): string {
  // `tipStyleOf` 也要跟着进来：tooltip 的字号/间距/弱化那一档由它给（样式与主题关联），
  // 而**主题在运行时会换**（读者那颗主题开关）⇒ 这里传的是 `tipStyleOf(THEME)` 现算，
  // 不是生成期烘死的字面量（烘死的话换个主题 hover 还是旧配色）。
  return inlineFn(withHoverFmt, 'withHoverFmt') + '\n  ' + inlineFn(tipStyleOf, 'tipStyleOf')
}

function filterRuntimeJs(opt: RuntimeFilter): string {
  return `
  /* ---- 筛选：在**内嵌的 cube** 上归并重画 ---- */
  var CELL = globalThis.__spCell;
  var EMPTY = ${jsLiteral(opt.empty)};
  var NO_MATCH = ${jsLiteral(opt.noMatch)};
  /* 卡片头的对齐默认：**配了才注入**（不配时产物与从前逐字节相同）。 */
  ${opt.headAlign ? `var HEAD_ALIGN = ${jsLiteral(opt.headAlign)};` : ''}
  ${opt.legendAlign ? `var LEGEND_ALIGN = ${jsLiteral(opt.legendAlign)};` : ''}
  /* 数值列的报表级默认（2026-10-16）：同样**配了才注入**。 */
  ${opt.numberFormats?.length ? `var REPORT_NMF = ${jsLiteral(opt.numberFormats)};` : ''}
  ${hoverFormatJs()}
  var TOTALS = ${jsLiteral(opt.totals)};
  var SUBTOTAL = ${jsLiteral(opt.subtotal)};
  var CMP = ${jsLiteral(opt.compare)};
  var SEARCH = ${jsLiteral(opt.search)};
  var SEARCH_NONE = ${jsLiteral(opt.searchNone)};
  var CUBES = ${jsLiteral(opt.cubes.map((c) => ({ sourceId: c.sourceId, data: c.data })))};
  var selection = ${jsLiteral(opt.selection)};
  /** **导出那一刻的筛选状态**（§22.4）：明细卡嵌进来的那批行就是**按它**取的（组产物那一处
      把同一份默认值并进了每张卡的查询）。它只当**参照**——读者拨动筛选器之后，一张明细卡
      吃不吃某一条，判据是「此刻的选择是不是这一份的收窄」（见 \`detailRows\`）。
      **深拷一份**：下一句起 \`selection\` 就是运行态，读者一拨就变。 */
  var BAKED = JSON.parse(JSON.stringify(selection));
  /** **明细卡**的组件 id（§22.4）：\`redraw\` 那一趟因为「cube 里没有它的视图」本来会整格跳过，
      而明细表恰恰是 §22.4 要动的唯一一族卡片。名单从生成期烘进来（判据只有 \`isDetail\` 一处）。 */
  var DETAILS = ${jsLiteral(opt.detailIds)};
  /** 那几条**指标筛选器**的定义（§22.5）：\`[{id, field, op}]\`。与 \`selection\` 一配就是
      读者此刻拨的门槛（\`measureHavingOf\`），\`paintCard\` 把它并进正在归并的那个视图上。
      **烘定义不烘值**：值是读者状态，\`selection\` 那份才是它的家（拨一下两处一起变，不会分家）。 */
  var MFILTERS = ${jsLiteral(opt.mFilters)};
  var L = ${jsLiteral(opt.labels)};
  var ALL = L.all;
  var WEEK_START = L.weekStart | 0;
  /** 触屏热区的下限（D4.3）——**从模块常量插进来**，与上面那条 \`COARSE_HIT_MIN\` 是同一个数。
      写死在产物里等于把「44」抄成两份，改一处漏一处（上面 \`NARROW_GRID_MIN_W\` 同款做法）。 */
  var COARSE_HIT_MIN = ${COARSE_HIT_MIN};
  /** 逐页的插值底稿（§5.3）：**生成期那一份的同一个形状**（\`textVarsOf\` 的返回值），
      四个「读者点出来的」在这里恒为空串，由 \`textVarsAt\` 按当下的路径与筛选覆盖掉。 */
  var TVARS = ${jsLiteral(opt.textVars)};
  var cubes = {};
  var ready = false;
  /** 收窄（静态过滤 ∩ 筛选器选择 ∩ 面包屑 ∩ 联动收窄）**只有这一处实现**（§6.2）：归并调它。
      必须先于 reduceComponent 内联——内联体里对它的引用是打包后的短名。 */
  ${inlineFn(allowMask, 'allowMask')}
  /** 六个比较算子（\`=\`/\`!=\`/\`>\`/\`>=\`/\`<\`/\`<=\`）**只有这一处实现**：\`reduceComponent\` 执行
      \`having\`（作者的 + §22.5 读者拨的那条本卡指标门槛）时调它。与上面同一条规矩——先于它内联。 */
  ${inlineFn(havingHolds, 'havingHolds')}
  ${inlineFn(reduceComponent, 'reduceComponent')}
  /** 读者拨的那几条**指标门槛**并进视图（§22.5）。两个都内联：\`withMeasureFilters\` 的函数体里
      引用的正是 \`measureHavingOf\`（**先于它内联**，与上面 \`allowMask\`/\`havingHolds\` 同一条规矩）。
      门槛本身不走 \`filterGrain\` 那条掩码路——它比的是聚合之后的数，只能挂在视图的 \`having\` 上，
      由 \`reduceComponent\` 在**取前 N 之前**执行（那一段的位置就是为这件事定的）。 */
  ${inlineFn(measureHavingOf, 'measureHavingOf')}
  ${inlineFn(withMeasureFilters, 'withMeasureFilters')}
  /** 明细卡那一批行的**筛选谓词**（§22.4）。**整段内联**（与 \`allowMask\` 同款）：谓词与
      \`allowMask\` 的筛选那一段必须是同一套比较口径，而它自足（只认四个入参 + JS 内建），
      于是两份口径可以逐字对着读。**漏了这一句**的症状不是报错：\`paintDetail\` 整格抛
      \`ReferenceError\`，那张明细留在生成期那份正文上——既不筛也不动，看着像「这次没有筛选」。 */
  ${inlineFn(detailRows, 'detailRows')}
  /** 对照期（T8）那两处日期算式。**它们是上面两个函数的内联体唯一引用到的模块级函数**：
      \`allowMask\` 拿 \`shiftMonths\` 把那条窗整体往前挪一期、\`reduceComponent\` 拿
      \`periodShiftMonths\` 算「一期有多长」。漏一个的表现**不是**「对照列空着」——是
      \`paintCard\` 整格抛 \`ReferenceError\`、这一格留着**生成期那份静态表**：它既不筛也不带
      对照列，屏幕上于是是一张「数字对不上当前筛选、还少两列」的卡，看着像数据缺了。
      而生成期那份正文是画好的，**首屏不炸**，所以只有「真造一张同期对照卡再打开产物」才看得见
      （与 \`report-cell\` 那条 \`escHtml\` 别名、以及 \`inlineFn\` 那段说明同一条坑）。 */
  ${inlineFn(shiftMonths, 'shiftMonths')}
  ${inlineFn(periodShiftMonths, 'periodShiftMonths')}
  /** 表尾合计那一次归并。**整段内联**（与 \`reduceComponent\` 同款），所以它自己不能引用模块里的
      别的名字——那份归并器是从入参传进去的，见 \`report-dataset.cubeTotalsFor\` 那段说明。 */
  ${inlineFn(cubeTotalsFor, 'cubeTotalsFor')}
  /** 分组小计那一次归并（只留头一个维度）。同样**整段内联**，理由同上。 */
  ${inlineFn(cubeSubtotalsFor, 'cubeSubtotalsFor')}
  /** 透视列合计那一次归并（§22.2：把一个维度从分组里摘掉）。**整段内联**，理由同上。
      它自己一个模块名字都不引用（轴那一对由调用方切好传进来，见 \`report-dataset\` 那段），
      而下面 \`paintCard\` 里那个调用点用的 \`cubeDimNames\`/\`cubeDimGrain\` 就在上面两行。 */
  ${inlineFn(cubePivotTotalsFor, 'cubePivotTotalsFor')}
  /** 迷你趋势那一次归并（T9：换套日期维度、末 N 期）。**整段内联**，理由同上面两条；
      它引用的默认期数在函数体里就是字面量（\`12\`），所以不必再内联一个常量。 */
  ${inlineFn(sparkSeries, 'sparkSeries')}
  /** 下钻后轴上摆哪几维、以及由它派生的列名与键列号。**内联的是同一处切法**：屏幕上的画布、
      产物里这一段重画、以及 \`reduceComponent\` 自己，用的都是这两个函数——各切一次的话，
      「表头写着月、格子里是日」这种错位只会出现在其中一面上。
      \`cubeDimGrain\` 多一个去处：点一格之后要把取值锁回**行轴上的哪一列**（T10 的联动收窄），
      而列名在这件事上不可靠（同一列的两种粒度名字相同），所以那一处也走它。 */
  ${inlineFn(cubeDimNames, 'cubeDimNames')}
  ${inlineFn(cubeDimGrain, 'cubeDimGrain')}
  ${inlineFn(cubeColumns, 'cubeColumns')}
  /** 文本块的插值（§5.3）。转义器（\`esc\`）与 \`renderTextVars\` 一起内联——**常量那几行不能省**，
      函数体里引用的已经是压缩后的短名（见 \`report-text\` 那段说明）。
      \`textInnerHtml\` 是**整格正文那一句**：生成期与这里同一个函数，连换行转 \`<br>\` 都是同一处。
      \`boldSegments\`（§22.6 的 \`**强调**\`切法）与 \`textRichOf\`（那一档的判据）**同属这一句的实现**，
      所以一并内联：它们是本模块的名字、内联体里引用得到，产物里却没人声明过——漏了就是
      \`ReferenceError\`，而且**只在勾了富文本的报表上炸**（生成期那一份正文是画好的）。

      **\`esc\` 那边还有一层**：\`textInnerHtml\` 引用的是 \`report-text\` 里那份别名 \`escHtml\`
      （跨模块名字会被转换器改写，见那边的说明），而压缩器把别名与它指向的原函数当成**两个
      binding、各给一个短名**：这一行只声明得出原函数那个名字，别名那个名字要由
      \`textVarsInlineSource()\` 里那条探针补上（实测漏了就是 \`ReferenceError: uP is not defined\`，
      一拨筛选整段哑掉，而首屏看不出来）。段距那个数（\`TEXT_PARA_GAP_EM\`）同理，探针在同一个地方。 */
  ${inlineFn(esc, 'escHtml')}
  ${inlineFn(renderTextVars, 'renderTextVars')}
  ${inlineFn(boldSegments, 'boldSegments')}
  ${inlineFn(textRichOf, 'textRichOf')}
  ${inlineFn(textInnerHtml, 'textInnerHtml')}
  /** 零点的时间抹掉（\`report-format.plainText\`）：运行时那几处**手写**的取值 → 文本
      （面包屑、\`{点击值}\`、单选那颗按钮上的字）直接调它。手写的这一段不是 \`inlineFn\` 带进来的，
      所以这个声明**不能省**——少了的症状是 \`ReferenceError\`，一拨筛选整段哑掉。
      自足（只用 \`String\` + 函数体内那个正则），所以内联得出去。 */
  ${inlineFn(plainText, 'plainText')}
  ${textVarsInlineSource()}

  /** 这一格打在哪份源上。**缺省 = 第一份源**——与 sourceIdOfComponent 逐字同一条口径：
   *  存量的单源产物里卡片上根本没有 source，靠这条缺省落回它唯一的那份 cube。 */
  function sourceOf(comp, report) {
    var ds = report.dataSources || [];
    return (comp.data && comp.data.source) || (ds[0] && ds[0].id);
  }

  /* ---- 值 / 时间的小工具 ---- */

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function ymdOf(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  /** 'YYYY-MM-DD' 到 Date（**本地零点**）。不走 new Date(串)：那条按 UTC 解，东八区会整体差一天。 */
  function parseYmd(s) {
    var t = String(s == null ? '' : s).slice(0, 10).split('-');
    if (t.length !== 3) return null;
    var y = parseInt(t[0], 10), m = parseInt(t[1], 10), d = parseInt(t[2], 10);
    return y && m && d ? new Date(y, m - 1, d) : null;
  }


  // 月份名与星期名**现算**，不往产物里塞 24 条翻译：Intl 是浏览器自带的，产物不必为此变胖。
  var MONTH_FMT = null, WD_FMT = null;
  try {
    MONTH_FMT = new Intl.DateTimeFormat(L.locale || 'zh-CN', { year: 'numeric', month: 'long' });
    WD_FMT = new Intl.DateTimeFormat(L.locale || 'zh-CN', { weekday: 'narrow' });
  } catch (e) { /* 语言标识不认就退回纯数字那套兜底 */ }
  /** 2024-01-07 是周日，从它往后推 WEEK_START 天就是这一周的第一格。 */
  var WEEKDAYS = [];
  for (var wj = 0; wj < 7; wj += 1) {
    var wd = new Date(2024, 0, 7 + ((WEEK_START + wj) % 7));
    WEEKDAYS.push(WD_FMT ? WD_FMT.format(wd) : String((WEEK_START + wj) % 7));
  }

  /** 任何一次写完之后**永远是这一串**：值 → 控件 → 数字。多页各放一个格子时，syncBar 顺手把
      同一颗筛选器的其余宿主也刷到同一个值——它们是同一份选择的几个视图，不是几份状态。 */
  function commitSel() { syncBar(); redraw(); }

  /* ---- 指标筛选器那颗数字框（§22.5）---- */

  /** 这条栏里**第一个能自由打字的控件**（其余四档都是「选」出来的），所以提交时机得自己定。
      三条口径写在一处：
      - 敲一下**不立刻重画整篇**（一张大表重画一次很贵），停下来 \`NUM_MS\` 再提交；
      - **失焦 / 回车（\`change\`）立刻提交**，并取消那次等待；
      - 作者给的上下界**在这里收**：浏览器的 \`min\`/\`max\` 属性只管那对转盘按钮，
        **管不住键盘**（打一个 99999999 进去它就那么躺着）。超界时**把框里那个数也改掉**
        ——不改的话屏幕上写着一个被拒的数、而报表按另一个数在筛。
        **四个属性都长在那枚 \`input\` 上**（\`min\`/\`max\` 给浏览器校验、\`data-min\`/\`data-max\`
        给这里读），所以下面读的是 \`inp\` 不是 \`ctl\`——从前读的 \`ctl\` 上根本没有这两个
        \`data-\`，\`parseFloat(null)\` 是 \`NaN\`、两道界都判成「没有界」，收窄那一支恒不执行
        （2026-09-27 真机走查第三面：敲 9999999 进去，框里就留着 9999999）。
      挂在 \`document\` 上（不是挂控件）：\`redraw\` 跳过筛选器格子、栏本来就是静态标记，
      但 \`__reportUpdate\` 会把整段正文换掉，挂控件上的监听会跟着旧节点一起走（§22.5 核实点 6）。 */
  var NUM_MS = 250, numTimer = null;
  function numCommit(ctl) {
    if (numTimer) { clearTimeout(numTimer); numTimer = null; }
    var inp = ctl.querySelector('input');
    if (!inp) return;
    var raw = inp.value;
    var n = raw === '' ? NaN : Number(raw);
    if (raw !== '' && isFinite(n)) {
      var lo = parseFloat(inp.getAttribute('data-min'));
      var hi = parseFloat(inp.getAttribute('data-max'));
      if (isFinite(lo) && n < lo) n = lo;
      if (isFinite(hi) && n > hi) n = hi;
      if (String(n) !== raw) inp.value = String(n);
    }
    // 空框 / 敲成一个不是数的东西 = **全部**（与 \`report-filters.coerceSelection\` 同一句话）
    selection[ctl.getAttribute('data-filter')] = (raw === '' || !isFinite(n)) ? [] : [n];
    commitSel();
  }
  document.addEventListener('input', function (e) {
    var t = e.target;
    var ctl = t && t.closest ? t.closest('[data-kind="number"][data-filter]') : null;
    if (!ctl || !t.classList || !t.classList.contains('fbar-num-in')) return;
    // \`change\` 紧接着也会来（失焦/回车），那一下立刻提交；这一颗只是「停下来」的那条
    if (numTimer) clearTimeout(numTimer);
    numTimer = setTimeout(function () { numTimer = null; numCommit(ctl); }, NUM_MS);
  });
  document.addEventListener('change', function (e) {
    var t = e.target;
    var ctl = t && t.closest ? t.closest('[data-kind="number"][data-filter]') : null;
    if (!ctl || !t.classList || !t.classList.contains('fbar-num-in')) return;
    numCommit(ctl);
  });

  /* ---- 视图：把 selection 拨回控件上 ---- */

  function setBox(btn, text, empty) {
    if (!btn) return;
    var tx = btn.querySelector('.fbar-btn-text');
    if (tx) tx.textContent = text || ALL;
    btn.setAttribute('data-empty', empty ? '1' : '0');
  }

  function optsOf(ctl) {
    try { return JSON.parse(ctl.getAttribute('data-opts') || '[]'); } catch (e) { return []; }
  }

  /** \`__reportUpdate\` 换掉整段正文之后，栏是新的、selection 还是旧的，所以推完必须再调一次。
      **顺手算出 \`FTEXT\`**（§5.3）：\`{筛选条件}\` 要的就是这排控件当下印着的文本，而全篇算这句话的
      只有这里——另写一份格式化迟早出现「栏上写 2026、文本块里写 2026-01-01」那种漂移。
      同一颗筛选器可能有**几个宿主**（栏上一个格子、栅格里又摆了一格），按 id 去重只记头一个。 */
  function syncBar() {
    var parts = [];
    var seen = {};
    Array.prototype.forEach.call(document.querySelectorAll('[data-filter]'), function (ctl) {
      var fid = ctl.getAttribute('data-filter');
      var vals = selection[fid] || [];
      var kind = ctl.getAttribute('data-kind');
      var text = '';
      if (kind === 'date' || kind === 'dateRange') {
        // 日期：值本身就是 YYYY-MM-DD 那个串，不需要 JSON.parse（落盘、比较、控件三处同形）。
        var ends = [];
        Array.prototype.forEach.call(ctl.querySelectorAll('.fbar-dbox'), function (box, i) {
          setBox(box, vals[i] || '', !vals[i]);
          if (vals[i]) ends.push(vals[i]);
        });
        // 范围本来就画成两颗格子（中间隔一枚箭头图标），并成一句话时用 \`~\` 连：这是**唯一**一处
        // 由这里新定的格式（记在 modes 方案 §12）。
        text = ends.join(' ~ ');
      } else if (kind === 'number') {
        // 指标门槛（§22.5）：框里那个数就是值（\`[''] \`/ \`[]\` 都是「全部」）。**读者正打字时
        // 不回写**——\`input.value = …\` 会把光标甩到末尾，读到一半再敲一个字就跳到后面去。
        // 于是「敲完到失焦之前，框里是他敲的那串原文、selection 里是收好的数」是常态，
        // 两边真正对齐的时机是 \`change\`（失焦 / 回车）那一下，见 \`numCommit\`。
        var inp = ctl.querySelector('input');
        var one = vals.length ? vals[0] : '';
        var blank = one === '' || one === null || one === undefined;
        if (inp && document.activeElement !== inp) inp.value = blank ? '' : String(one);
        // 印给 \`{筛选条件}\` 的那句**带算子**（\`≥ 1000000\`）：只印一个数的话，「销售额：1000000」
        // 读不出是大于还是小于，而那个符号就在旁边那只框里摆着。
        text = blank ? '' : (ctl.querySelector('.fbar-op') ? ctl.querySelector('.fbar-op').textContent + ' ' : '') + plainText(one);
      } else {
        var keys = vals.map(function (v) { return JSON.stringify(v); });
        if (kind === 'multi') {
          // 多选那颗按钮印的是「已选 N 项」——一串取值装不进一行字，文本块里就照抄这句（同一个词）。
          text = keys.length ? L.selected.replace('{n}', String(keys.length)) : '';
          setBox(ctl.querySelector('button'), text, !keys.length);
        } else {
          // 单选：按钮上显示的是**取值本身的人话**（表里查不到就退回原值），不是它的 JSON 键
          // 退回的那一支也走 \`plainText\`：日期列上零点的时间不印，与下拉里那一行同一个规则
          text = keys.length ? plainText(vals[0]) : '';
          if (keys.length) {
            var pairs = optsOf(ctl);
            for (var i = 0; i < pairs.length; i += 1) if (pairs[i][0] === keys[0]) { text = pairs[i][1]; break; }
          }
          setBox(ctl.querySelector('button'), text, !keys.length);
        }
      }
      if (seen[fid]) return;
      seen[fid] = 1;
      if (!text) return;
      // 字段名从**这一格的标题**上读（\`.fbar-item\` 的第一个孩子）：它就是读者在这一行看见的那个词。
      // 读不到（手改过的产物）就只留取值——总比印一句「：2026」强。
      var item = ctl.closest ? ctl.closest('.fbar-item') : null;
      var name = item && item.firstElementChild ? item.firstElementChild.textContent : '';
      parts.push(name ? name + COLON + text : text);
    });
    FTEXT = parts.join('、');
  }

  /* ---- 日历 ---- */

  /** 一个月历。选中某天 → 写进 selection 的第 idx 端。范围下先选起点、自动切到终点那格，
   *  读者一趟把范围选完；只给一端是常态，点外面关掉即可。 */
  function calendarInto(root, ctl, startIdx) {
    var fid = ctl.getAttribute('data-filter');
    var range = ctl.getAttribute('data-kind') === 'dateRange';
    var idx = startIdx;
    var cur = (selection[fid] || []).slice();
    var seed = parseYmd(cur[idx]) || parseYmd(cur[0]) || new Date();
    var y = seed.getFullYear(), m = seed.getMonth();

    function navBtn(step, glyph, label) {
      return '<button type="button" class="fbar-nav" data-nav="' + step + '" aria-label="' + escAttr(label) + '">' + glyph + '</button>';
    }

    function render() {
      var vs = selection[fid] || [];
      var first = new Date(y, m, 1);
      var lead = (first.getDay() - WEEK_START + 7) % 7;
      var days = new Date(y, m + 1, 0).getDate();
      var html = '<div class="fbar-cal-head">' +
        navBtn(-12, '«', '-1y') + navBtn(-1, '‹', '-1m') +
        '<span class="fbar-cal-title">' + escAttr(MONTH_FMT ? MONTH_FMT.format(first) : (y + '-' + pad2(m + 1))) + '</span>' +
        navBtn(1, '›', '+1m') + navBtn(12, '»', '+1y') + '</div>' +
        '<div class="fbar-cal-grid">';
      for (var w = 0; w < 7; w += 1) html += '<span class="fbar-wd">' + escAttr(WEEKDAYS[w]) + '</span>';
      for (var b = 0; b < lead; b += 1) html += '<span class="fbar-day fbar-blank"></span>';
      for (var d = 1; d <= days; d += 1) {
        var key = ymdOf(new Date(y, m, d));
        var on = vs[idx] === key || vs[0] === key || vs[1] === key;
        // 范围中间那几天给一层淡底，读者才看得出「选的是这一段」
        var mid = vs[0] && vs[1] && key > vs[0] && key < vs[1];
        html += '<button type="button" class="fbar-day' + (mid ? ' fbar-range' : '') + '" data-day="' + key + '"' +
          ' aria-selected="' + (on ? 'true' : 'false') + '">' + d + '</button>';
      }
      html += '</div><div class="fbar-cal-foot">' +
        // 左「今天」右「清空」是**版面的两端**（用户 2026-09-26），不是「谁先谁后」——
        // 那一条 space-between 长在这只容器上（见 baseCss 里的 .fbar-cal-foot），不在这两个孩子的先后。
        // 两颗共用一段 CSS（.fbar-today, .fbar-clear）：改一颗的样子另一颗跟着动，不会分家。
        '<button type="button" class="fbar-today">' + escAttr(L.today) + '</button>' +
        '<button type="button" class="fbar-clear">' + escAttr(L.clear) + '</button></div>';
      // 外面那只 .fbar-cal 定的是面板宽度（320，antd 日期面板的实测值），浮层本身不带内边距
      root.innerHTML = '<div class="fbar-cal">' + html + '</div>';
    }

    /** 把某一天落进**正在编的那一端**（idx）。两条路都走它：点日历格、点底部那颗「今天」
     *  ——这是**唯一**一处写 selection 的日期路，两处各写一套的话区间下「今天」会把两头点成倒的。
     *  返回 true = 读者这一趟选完了（面板该关）；false = 还在选（范围下刚落下起点，已切到终点那格）。 */
    function pickDay(key) {
      var next = (selection[fid] || []).slice();
      next[idx] = key;
      // 区间：**两头都有值就把顺序理正**。点终点点得比起点早（或者回头去改起点、改到了终点之后），
      // 存下去就是一个**倒过来的区间**——编译出去是 \`>= 首 AND <= 尾\`，恒假，报表当场筛空，
      // 而界面上只看见两个日期，看不出哪儿不对；日历上那段淡底也一格都不亮。
      // 标准区间选择器（antd 的 RangePicker）遇到这种就是**交换两端**，这里照同一个动作：
      // 点的是哪天就还是哪天，只是由它去当哪一端（'YYYY-MM-DD' 的字典序就是时间序）。
      if (range && next[0] && next[1] && next[1] < next[0]) {
        var sw = next[0]; next[0] = next[1]; next[1] = sw;
      }
      selection[fid] = next;
      if (range && idx === 0) { idx = 1; return false; }
      return true;
    }

    root.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var nav = t.closest('[data-nav]');
      if (nav) {
        var nm = m + parseInt(nav.getAttribute('data-nav'), 10);
        y += Math.floor(nm / 12);
        m = ((nm % 12) + 12) % 12;
        render();
        // 换个月份行数可能从 6 行掉到 4 行，高度变了位置就得重算（否则会留一截空档，或者翻到下方去）
        placePop(ctl);
        return;
      }
      if (t.closest('.fbar-today')) {
        var now = new Date();
        // 读者可能早就翻到别的月份去了：**先把月历拨回今天那一月**。区间下这条路只落下起点、
        // 面板要留着接着选终点，而留在一个看不见今天的月份上，读者会以为这一下没反应
        // （值其实已经落了）。单选的路径接着就关面板，拨不拨都一样，一起拨省得两处各判一次。
        y = now.getFullYear();
        m = now.getMonth();
        if (pickDay(ymdOf(now))) { closePop(); commitSel(); return; }
        render();
        placePop(ctl);
        commitSel();
        return;
      }
      if (t.closest('.fbar-clear')) {
        // 范围下两端一起清（只清一端多半不是读者想要的）。值形状照旧：[] 与 ['',''] 都是「全部」
        selection[fid] = range ? ['', ''] : [];
        closePop();
        commitSel();
        return;
      }
      var day = t.closest('[data-day]');
      if (!day) return;
      if (pickDay(day.getAttribute('data-day'))) { closePop(); commitSel(); return; }
      render();
      commitSel();
    });

    render();
  }

  /* ---- 选项表 ---- */

  function optionsInto(root, ctl) {
    var fid = ctl.getAttribute('data-filter');
    var multi = ctl.getAttribute('data-kind') === 'multi';
    var pairs = optsOf(ctl);

    function keysNow() {
      return (selection[fid] || []).map(function (v) { return JSON.stringify(v); });
    }
    // 选中标记钉在**行尾**（antd 的下拉就是这样，不是左边的复选框）。单选与多选都出——
    // 单选的当前值在 antd 里也带这一枚勾。没选中时 \`visibility: hidden\` 占着位，行不会跳。
    var CHECK =
      '<svg class="fbar-check" viewBox="0 0 14 14" width="12" height="12" aria-hidden="true" focusable="false">' +
      '<path d="M2.2 7.4 5.4 10.6 11.8 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    function row(key, label, on) {
      return '<button type="button" class="fbar-opt" data-key="' + escAttr(key) + '" role="option"' +
        ' aria-selected="' + (on ? 'true' : 'false') + '">' +
        '<span class="fbar-opt-text">' + escAttr(label) + '</span>' + CHECK + '</button>';
    }
    function render() {
      var keys = keysNow();
      var html = '<div class="fbar-list" role="listbox" aria-multiselectable="' + (multi ? 'true' : 'false') + '">';
      // 表头那条**不是一个取值**（它的 data-key 是空串，而取值不可能长成空串）：单选 = 清空，
      // 多选 = 全不选。与从前那颗 value="" 的哨兵项同一个意思。
      html += row('', ALL, keys.length === 0);
      for (var i = 0; i < pairs.length; i += 1) html += row(pairs[i][0], pairs[i][1], keys.indexOf(pairs[i][0]) >= 0);
      root.innerHTML = html + '</div>';
    }

    root.addEventListener('click', function (e) {
      var opt = e.target && e.target.closest && e.target.closest('[data-key]');
      if (!opt) return;
      var key = opt.getAttribute('data-key');
      var keys = keysNow();
      var next;
      if (key === '') next = [];
      else if (!multi) next = [JSON.parse(key)];
      else {
        var keep = keys.indexOf(key) >= 0
          ? keys.filter(function (k) { return k !== key; })
          : keys.concat([key]);
        next = keep.map(function (k) { return JSON.parse(k); });
      }
      selection[fid] = next;
      // 多选不关浮层（读者多半还要接着勾），单选选完就走
      if (multi) { render(); commitSel(); return; }
      closePop();
      commitSel();
    });

    render();
  }

  /* ---- 下钻：在**已解出的 cube** 上换维度、收窄、重画（设计见 docs/REPORT-DRILLDOWN-PLAN.md） ----

     这一段是产物里**唯一**的下钻实现：图上的点击、表上的点击、面包屑上那几颗键，最后都落回
     \`redraw()\`。走的正是筛选器那条路——cube 已经在内存里，这里只是换一个切法，**不取数、不问
     模型**，所以点一次是零轮对话的。

     路径**按源共享**：点了华东，那一份源的**每一张**卡片都收窄到华东（KPI 因此变成小计），而
     「换到下一层维度」只落在阶梯对得上的卡片上。按报表存会让多源报表里两个维度空间互相污染，
     按卡片存则丢掉「整页都看华东」这个最核心的诉求——所以只能按源。 */

  /** 逐组件的**维度下限** \`n\`：画在轴上的那几维是「已经走到的层」，要一直留在画上。
      烘的是这个数、不是「最深能钻到第几层」：阶梯**实际物化到了几级**由 cube 决定（超限会逐级
      回退），而 cube 要到解码之后才拿得到。于是判据是 \`j + n < 阶梯长度\`，两边各归各的真源。 */
  var DIMS_FLOOR = ${jsLiteral(opt.dimsFloor)};
  /** 逐组件的**每一步怎么展开**（\`{ "c1": ["原位","抽屉","弹窗"] }\`，§6.6）。与 DIMS_FLOOR 同一条
      链烘进来，**不进 cube 表头**——它是纯定义的函数、不需要数据，放表头里就动了产物格式。
      长度是**步数**不是级数：有链尾步时比 \`names\` 长一级（链尾步不贡献 level），所以别拿
      \`names\` 反推它。缺 DRILL_HOWS 或读不到 \`[j]\` 时一律按 \`原位\`（防御分支，不是主要路径）。
      **链尾步在这里认不出来**（它的 \`how\` 也是 \`抽屉\`/\`弹窗\`）——认它要看 BOX_STEPS 的 \`tail\`。 */
  var DRILL_HOWS = ${jsLiteral(opt.drillHows)};
  /** 逐组件的**容器步配置**（§4）：\`{ "c1": { "1": { view: "v1", kind: "modal" } } }\`。
      与 DRILL_HOWS 同源同门槛；收哪几步、\`kind\` 怎么来，都见 \`boxStepsOf\`。 */
  var BOX_STEPS = ${jsLiteral(opt.boxSteps)};
  /** 逐组件的**逐级点法**（2026-09-25）：\`{ "c1": { "0": { act: "narrow" } } }\`。
      与 DRILL_HOWS 同源同门槛，**只收真有 \`act\` 的步**——所以老产物里它是空的，
      而那正是回落那半句的用武之地（\`actAt\`：读不到就回落 \`comp.onClick\`）。 */
  var STEP_ACTS = ${jsLiteral(opt.stepActs)};
  /** 逐卡：哪几条筛选器**不作用于它**（窗口标题栏筛选器的作用域）。空表 = 这份报表没有窗口级
      筛选器；这张卡不在表里 = 它不受任何窗口限制。老产物里它恒为空。 */
  var PANEL_SCOPES = ${jsLiteral(opt.panelScopes)};
  /** 逐组件的**成员块小标题**（§4）：\`{ "c3": "柱状图 · 地区 → 城市" }\`。只装真被 \`members\`
      引用到的几个。认不出（缺席）时那一块**不画小标题**，不是画一个 \`undefined\`——与
      DRILL_HOWS 缺席同款待遇，是防御分支：新产物里被引用到的成员总是齐的。 */
  var TITLES = ${jsLiteral(opt.titles)};
  /** 抽屉里那个落点的**后缀**（§6.5）：成员的 DOM 选择器与 charts / options / MAPS / COMPS 四张表
      的键都带它。**确定性后缀而不是计数器**——重画两次拿到的是同一批键，既不累积也不会错认；
      不带后缀的话画布那份会先被 \`querySelector\` 拿到，症状是「抽屉里那张图的尺寸像画布上的」。
      **值由生成期插值进来**（\`BOX_SLOT\`）：视图壳那道生成期渲染按同一个后缀写 \`data-cell\`，
      各写各的字面量迟早会分叉——分叉的症状是「容器里那几格一个都不亮」（选择器命不中）。 */
  var DSLOT = '${BOX_SLOT}';
  /** 「下一帧」：抽屉的第二拍排在它后面。**壳先画出来**（同步那一段只做便宜的 DOM），内容下一帧
      再填——一次造 6 个 ECharts 实例是几十到几百毫秒的量级（6 个成员的**真产物实测**：冷启动
      93ms / 热态 47~53ms），而「抽屉立刻
      出来了」正是读者看得见的那一下（§6.5）。没有 requestAnimationFrame 的内核（很老）退回
      setTimeout，行为一样。
      **\`typeof\` 那半句不是防御内核，是给单测的**：这一段源码会被抠进 \`new Function\` 里在 node 下
      求值（那边没有 \`window\`），直接写 \`window.requestAnimationFrame\` 会当场 ReferenceError。
      那一支只会被**调用**时碰 window（函数体不在此刻求值），所以求值这一关过得去。 */
  var RAF = typeof window !== 'undefined' && window.requestAnimationFrame
    ? function (f) { window.requestAnimationFrame(f); }
    : function (f) { setTimeout(f, 16); };
  /** 抽屉内容的**轮次**：一次下钻就是一次 \`redraw\`，而重画里 \`paintBox\` 会被反复调到。
      排队的那一拍回来时若已经不是最新那一轮（序号对不上），它什么都不做——不然后面几拍
      会拿旧成员集合去填新壳。 */
  var BOX_SEQ = 0;
  /** 壳与遮罩的开合时长，**必须与 CSS 里那个 \`--sp-box-ms\` 同值**（\`:root\` 那段）。
      用途只有一个：关掉之后**推迟**清内容（\`paintBox\` 里那句 \`innerHTML = ''\`）——
      退场动画是纯 CSS 的（\`display\` 的 \`allow-discrete\` 过渡），浏览器在这段时间里
      还把壳留在屏幕上，所以内容得留到它滑完，否则读者看到的是一只**空壳**滑出去。
      早一点清 = 空壳，晚一点清 = 那一屏多留在内存里几十毫秒，两边都不致命，
      但两个数字漂开就是**偶发**的空壳——最难查的那种。
      2026-09-24：随着页面壳改成整屏位移，两处一起由 220 提到 **280**（改一个就得改另一个）。 */
  var BOX_ANIM_MS = 280;
  /** 面包屑栏上那几个词（回上一层 / 清除 / 这句降级提示）。 */
  var DRILL = L.drill || {};
  /** **联动收窄条**（T10）上那两个词。与 \`DRILL\` 同款缺省成空对象：老产物、手拼的 labels
      都不带这一族，缺了就当空串（那几枚标签仍然画得出来，只是没有说明文字）。 */
  var NARROW = L.narrow || {};
  /** **跳转参数条**（D2.4）上那两个词。与 \`NARROW\` 同款缺省成空对象（老产物、手拼的 labels
      都不带这一族）。**它不是另一条栏**：两条族的行都填进同一只壳（\`[data-narrow-bar]\`），
      理由与那半只壳的判据同一段——「读者压着的条件」该在同一个地方看得见。 */
  var JUMP_L = L.jump || {};
  /** 源 id → 面包屑（一步 = 一个语义维度名 + 一个原值）。**没有这个键 = 那个源没下钻**：
      截断到 0 步时就把键删掉，与筛选器那套「删空即删键」同款。 */
  var PATH = {};
  /** 读者此刻站在**哪个源**的栈顶（§4.3.1）：栈顶那一层开着容器就是那个源，\`null\` = 站在画布上。
      **它不是箱子本身**——箱子（谁开的、第几级开的、哪种壳）一律由 \`boxNow\` 从箱链现算，
      这里只留「看哪一个源」这一位：多个源各有各的路径，而读者此刻只在其中一条栈上。
      开容器的那一下站过去；**画布上的 \`原位\` 那一下**回画布；容器里那一下（\`inBox\`）不动它
      ——箱还在栈上没退，内容按新深度重算（§6.6 第 5 行）。 */
  var BOXSRC = null;
  /** **箱链**（§4.3.1）：\`BOXCHAIN[sid][k] = { c: 卡片 id, j: 那一下点在第几级 }\`，
      **与 \`PATH[sid]\` 逐位对齐**——第 k 位说的是「点出第 k 步的是哪张卡、它当时走到第几级」。

      逐级进 / 逐级出要的就是这一句：读者点的是「哪份视图里的哪张卡」，**那一步从路径反推不出来**
      （路径上只有维度名与值），所以栈上每一层是谁开的必须记着。有了它，**箱子完全由它现算**
      （\`boxNow\`），不留第二份真源；\`kind\` / \`view\` / \`members\` 仍是查 \`BOX_STEPS\` 查出来的。

      与 \`PATH\` 同命：\`drillTo\` 截路径时一起截掉（第 k 位被覆盖或作废），下标 ≥ 路径长度的位
      一律不参与计算——**这就是「退到某一层之后上面那几层不算数」的全部机制**。
      **不进产物、不进 payload**：它是纯运行时状态，产物里照旧只有烘好的 \`DRILL_HOWS\` / \`BOX_STEPS\`。 */
  var BOXCHAIN = {};
  /** 「这一下点击已经由**图**那条路消化掉了」——\`bindDrillClick\` 里那个 \`chart.on('click')\`
      与 document 上这条委托看的是**同一个原生点击**：图上点的柱子既走 ECharts 那条路
      （该开的抽屉在那儿开），也照常冒到这条委托上，落进最末那支「点了抽屉外面」被**顺手关掉**。
      这个旗标就是那两条路之间的**握手**：图那边真钻了才置上，委托读到它就把那一支跳过。
      **只有那一种点击置旗**：落在画布上但没点中项的那一下 ECharts 不触发 click，「点画布空白处
      就把抽屉收掉」这条既有行为一个字节没变；「点哪儿都收浮层」也一样（旗标只挡关抽屉那一支）。 */
  var CHART_DRILL = false;
  /** **联动收窄**（T10）：\`PINS[sid] = [{ gi, values, from, name }]\`——读者点某一格锁住的那个取值。
      与 \`PATH\` / \`BOXCHAIN\` 同一种东西（纯运行时状态，不进产物、不进 payload），但**不住在
      PATH 里**：面包屑不留步，所以它开不出容器、也不换维度，只收窄。

      **一份源一条路**（按 \`sid\`）：卡片是按源取数的，收窄也只有同源的卡吃得到（跨源联动不在此列，
      见 §9）。**同一张卡、同一条行轴列上再点一次是换掉**；点的是同一个取值则整条撤掉——于是
      「再点一下取消」不必另做一颗按钮，而收窄条上那枚 ✕ 是它的显式出口。

      **挂到表头上再收窄**（\`redraw\` 里那一句）：收窄只有一个实现（\`allowMask\` 读
      \`header.pins\`），挂在表头上，合计 / 小计 / 迷你趋势 / 容器那几处**不用各传一次参数**
      就都吃得到——那几处各自调归并，参数传不到那么深（正是「口径只在一个面上生效」那类错）。 */
  var PINS = {};
  /** **高亮选中态**（D1）：\`PICK[sid] = { gi, value, from, name }\`——读者点某一格标出来的那一个取值。
      **一条**（不是 \`PINS\` 那样的列表）：高亮是**单选**的（§4.1 第 2 条），再点同一格就撤掉。

      **它与 \`PINS\` 是两件不同层的事，绝不能合并**：\`PINS\` 进 \`allowMask\`、经 \`reduceComponent\`
      重算，数**会变**；\`PICK\` 一个归并都不跑，只决定「哪些格子被标出来」，数**一个都不变**。
      红线写在这里也写成了断言（\`report-export.spec.ts\` 那两条）：
      ① \`pick\` **不得进入 \`reduceComponent\` 的任何入参**（\`reduceComponent(header, cols, compId, sel, drill)\`
      签名一行不改）；② 高亮**不得复用 \`allowMask\`**——那条链回答的是「哪些行算数」，
      而高亮回答的是「哪些格子被标出来」。谁把 \`PICK\` 掺进那两处，就是把「高亮」做成了「联动」，
      症状是**读者点一下数字就变了**。

      \`gi\` 与 \`PINS\` 同一条：锁的是**行轴列号**（\`cubeDimGrain\` 现算），不是列名——同一物理列的
      两种粒度在行轴上是两列而名字相同，按名字锁会锁到另一种粒度上，那一格于是**静默地标不出来**。 */
  var PICK = {};
  /** **跳转参数**（D2）：\`JUMP = { page, field, values, sources, from }\`——读者点某一格**跳过来**
      时带过来的那条条件。**一条**（不是 \`PINS\` 那样的列表）：跳转是「这一次访问的落点」，
      再跳一次是**换掉**。

      **不落盘**（方案 §2.2）：它是「这一次访问的落点」，不是报表的定义。落盘的话，第二次打开
      产物会带着上一次点过的那条筛选——而那条筛选的作者是上一位读者，谁也解释不了它为什么在。

      **\`gi\` 不在这一条里**（方案 §4 那张表里写了 \`gi\`，落地时挪走了）：跳转是**跨页**的，
      目标页那份 cube 与发起页那份未必是同一份、下标更对不上——所以这里存**字段名**，由
      \`attachJump\` 逐源现算成行轴列号（与 \`drillGrain\` 那把尺子同一把，见 \`CubeParam\`）。

      写它的是一条：\`hitCell\` 的第四档（\`canJump\` → \`jumpInto\`，D2.2）。读它的有两条：
      \`attachJump\`（挂上表头，再往下就是 \`allowMask\` 的第五层）与目标页那枚参数条（D2.4）。
      **切页要清掉它**（方案红线 2：跟「切页」这个动作绑、不跟「跳转」绑）——不然读者跳到
      别的页再回来，会发现它还筛着，而屏幕上没有任何东西说明这件事（筛选栏里也看不到它，
      因为它是页级参数、不是 \`doc.filters[]\`）。 */
  var JUMP = null;
  /** comp id → 卡片定义 / 它那份源 / 解出来的 cube 视图 / 图的小表。都在 \`redraw\` 里填：
      点击是**异步**发生的（图上的事件、表上的代理），到那时这几样得还在手上。 */
  var COMPS = {}, SIDS = {}, VIEWS = {}, MAPS = {};
  /** 内联同一处实现：\`drillMatchDepth\` 是「这一层叫什么」的唯一判据，\`chartDrillMap\` 是
      「点到的那一项要锁哪个值」的唯一判据。图上那张小表按**数据项序**给值，日历那一族的投影
      也在里面——照 \`dataIndex\` 直接查归并结果会锁成**另一天**的取值。 */
  ${inlineFn(drillMatchDepth, 'drillMatchDepth')}
  ${inlineFn(chartDrillMap, 'chartDrillMap')}
  ${inlineFn(dayOf, 'dayOf')}
  /** 维度与取值之间那枚冒号。**不是文案**（没有词义、不进 i18n），但与栏上那几颗键同一种语言
      之下才对得上眼。 */
  var COLON = /^(zh|ja)/.test(L.locale || '') ? '：' : ': ';
  /** 路径两节之间那枚分隔符。面包屑、容器里那行小面包屑、以及文本块的 \`{下钻路径}\` **共用这一个**
      （§5.3 那句「与面包屑同一个分隔符」）——三处各写一个字符，迟早有一处换掉。 */
  var SEP = '›';
  /** 栏上那排筛选器的**一句话**（\`字段：值\` 用 \`、\` 连，§5.3 的 \`{筛选条件}\`）。
      算它的是 \`syncBar\`（唯一算那排控件显示文字的地方），读它的只有 \`textVarsAt\`。
      **整体赋值、不是逐条累积**：某一条被清空之后留着旧项的话，文本块会继续说读者已经擦掉的条件。 */
  var FTEXT = '';

  function reportNow() { return (window.__REPORT_SNAPSHOT__ || {}).report || {}; }

  /** 这**一张卡**吃哪几样下钻参数（§5.4）：**缺省全吃**——不写 \`drillParams\` 的定义逐位走
      加这个功能之前那条路，一个字节都不用改。

      三样各自对应一处现成的入参，**不新增任何状态**：\`path\` 关掉 = 路径不入参（连热区也不给，
      见 \`layerOf\` 第一句）、\`click\` 关掉 = 路径去掉末一步、\`filters\` 关掉 = 归并收一个空选择。
      值永远是读者点出来的，这里定的只是口径（§5.5）。 */
  /** 这份选择里，**这张卡不该吃**的那几条拿掉（引的是烘好的 PANEL_SCOPES）。
      没有任何要拿掉的时候**原样返回同一个对象**——绝大多数卡片与所有老产物走的都是这一支。 */
  function scopeSel(cid, sel) {
    var table = PANEL_SCOPES && PANEL_SCOPES[cid];
    var drop = table;
    if (!table) return sel;
    if (!drop || !drop.length) return sel;
    var out = {};
    for (var k in sel) if (drop.indexOf(k) < 0) out[k] = sel[k];
    return out;
  }

  function paramsOf(comp) {
    var p = comp && comp.drillParams;
    return {
      click: !p || p.click !== false,
      filters: !p || p.filters !== false,
      path: !p || p.path !== false,
    };
  }

  /** 一台卡片在这一层上的全部判断依据：源、走到第几级 \`j\`、这一级叫什么、还有几级可走。
   *
   *  **层名永远取阶梯第 j 级**，不取归并结果第一列的名字：对象形态的维度（界面上那句「按月」）
   *  在深度 0 时输出列名是**物理列名**，拿它去查 cube 的 \`drillGrain\` 一个都命中不了——
   *  收窄静默失效，画面上只表现为「点了没反应」。
   *
   *  没阶梯（那份源没物化下钻列）或 cube 还没解出来 → 回 null：那台卡片不下钻，只跟随面包屑。
   *  **\`path: false\` 的卡也回 null**（§5.4）：不收窄、不换维度、不给热区——「不收窄」与
   *  「不给热区」本来就是「有没有层」这一个判据的两个后果，所以只在这一处判一次。
   *  认不出这张卡（\`undefined\`）也回 null：调用方手里的卡片定义可能取自 \`COMPS\` 那张**运行时**
   *  表，表里没有它时该退成「不跟下钻」，而不是当场抛出去把整次重画带走。 */
  function layerOf(comp) {
    if (!comp || !paramsOf(comp).path) return null;
    var v = VIEWS[comp.id];
    var sid = SIDS[comp.id];
    if (!v || !v.drill || !v.drill.names || !v.drill.names.length || sid === undefined) return null;
    var j = drillMatchDepth(v.drill.names, PATH[sid] || []);
    return { sid: sid, j: j, name: v.drill.names[j], len: v.drill.names.length, floor: DIMS_FLOOR[comp.id] || 1 };
  }

  /** 一台卡片这一帧的**全部入参**（§5.4 的口径只在这里落地一次）：收窄用哪一段路径、换不换维度、
      归并收哪个选择。**画布与容器两个落点共用**——两处各算一遍就是「口径只在一个面上生效」的起点。

      \`frozen\`：发起卡片停在开启深度（§1.2，只有画布那一支给得出 \`>= 0\`），\`-1\` = 不冻。

      三样参数各管一处**现成的**入参，一个都不新增：
      - \`path: false\` → 整段路径都不进（\`layerOf\` 已经因此回 null，于是深度恒 0）：不随下钻收窄、
        也不换维度。**与「不给热区」是同一件事的两面**，所以那面在 \`layerOf\` 判一次、这一面在这里清一次。
      - \`click: false\` → \`steps\` 去掉**末一步**（\`depth\` 不动）：不锁当前这一格，只按祖先级收窄。
      - \`filters: false\` → 归并收一个空选择。**只关读者拨的那排**：作者写死的静态过滤不走
        \`selection\`（它在 \`allowMask\` 里是另一路），照旧生效——§5.4 那张表说的就是这件事。

      \`pick\`（D1）是**第四个**：读者此刻标着的那一格，渲染面据此加 \`data-pick\` / 淡化其余项。
      **它不进任何归并入参**（红线见 \`PICK\` 那段）——只是随这一帧的入参一路带到画法上，
      与 \`drill\` / \`sel\` 同一条路、同一处算，于是画布与容器两个落点不可能各有一份高亮口径。 */
  /** 这一帧这台卡片的**路径前缀**（\`drill\`）：\`contextOf\` 与 \`pickFor\` 共用这一处算法。

      **为什么抽出来**：\`pickFor\` 认「同源同列」要拿 \`cubeDimGrain(view, drill)\` 比列号，而它自己
      被 \`contextOf\` 调着——就地再算一遍是两份口径，回头调 \`contextOf\` 取这一份就是当场递归
      （\`contextOf\` → \`pickFor\` → \`contextOf\`）。所以让它当参数进来，算法只留这一处。 */
  function drillOf(comp, sid, frozen) {
    var pm = paramsOf(comp);
    var path = PATH[sid] || [];
    if (!pm.path || !path.length) return undefined;
    var full = frozen < 0 ? path : path.slice(0, frozen);
    return {
      depth: inPlaceDepth(comp, sid, frozen),
      steps: pm.click ? full : full.slice(0, Math.max(0, full.length - 1)),
    };
  }

  function contextOf(comp, sid, frozen) {
    var pm = paramsOf(comp);
    var drill = drillOf(comp, sid, frozen);
    return {
      pm: pm,
      drill: drill,
      sel: pm.filters ? scopeSel(comp.id, selection) : {},
      pick: pickFor(comp, sid, undefined, drill),
    };
  }

  /** 画布停在第几级（§7 读法 A：**跳转不回写源图**）：路径**开头连续几步是** \`原位\`。
      两种动作对画布做的是两件事——\`原位\` 换维度（画布跟着走）、容器开一屏（画布不动）；
      只看总深度就分不开它们，于是配了 \`弹窗\` 的那一步会把画布也推走一格。
      **容器一开，后面那几步都在箱子背后**，所以第一个非 \`原位\` 步就是画布停下的地方
      （藏在容器后面的 \`原位\` 不该把画布拽过去）。

      \`frozen\` 是发起卡片那一位（\`-1\` = 不冻）：它算的是**自己开箱那一刻**的那段前缀。
      上界取 \`at.j\`（匹配前缀长）与老写法对齐——\`原位\` 步只可能落在匹配上的前缀里；
      没有阶梯的跟随卡片 \`j\` 恒 0，于是这一位也恒 0，与从前逐位相同。 */
  function inPlaceDepth(comp, sid, frozen) {
    var path = PATH[sid] || [];
    var at = layerOf(comp);
    var j = at ? at.j : 0;
    var stop = frozen < 0 ? path.length : Math.min(frozen, path.length);
    var k = 0;
    while (k < stop && k < j && howAt(comp, k) === '原位') k += 1;
    return k;
  }

  /* ---- 文本块的运行时插值（§5.3） ---- */

  /** 这份组件长在**哪一页**（插值底稿 \`TVARS\` 按页 id 索引）。扫一遍页表：只有容器里的文本块用得上
      （画布那一支在循环里现成拿着页对象），一次重画里最多几回，为它建一张反向索引不值当。 */
  function pageIdOf(compId) {
    var pages = reportNow().pages || [];
    for (var p = 0; p < pages.length; p += 1) {
      var comps = pages[p].components || [];
      for (var i = 0; i < comps.length; i += 1) if (comps[i].id === compId) return pages[p].id;
    }
    return '';
  }

  /** 文本块**这一帧**的插值上下文（§5.3）：底稿那四样（报表名/页名/数据源/日期）从 \`TVARS\` 来，
      读者点出来的四样按**这张卡自己的口径**现算——于是同一页上两张文本块可以一张跟着钻、一张不跟。

      底稿**读出来再补、绝不就地改**：\`TVARS\` 是整篇共用的一张表，往里写「此刻」就是把运行时状态
      存进了交付物——沿面包屑退回去那一次重画读到的会是上一轮的残留。

      \`path: false\` 读不到路径（§5.4：连「曾经钻到哪」都不给它看），\`click: false\` 看得到路径但
      没有「当前这一格」；\`filters: false\` 读到空串——三样各判各的，与数据那面的口径同一个来源。 */
  function textVarsAt(comp, pageId, sid) {
    var base = TVARS[pageId] || {};
    var v = {
      reportName: base.reportName || '', pageTitle: base.pageTitle || '',
      dataSource: base.dataSource || '', date: base.date || '',
      clickValue: '', clickDimension: '', drillPath: '', filters: '',
    };
    var pm = paramsOf(comp);
    var path = pm.path ? (PATH[sid] || []) : [];
    var bits = [];
    for (var k = 0; k < path.length; k += 1) {
      var st = path[k];
      bits.push(st.dimension + COLON + (st.value === null || st.value === undefined ? '' : plainText(st.value)));
    }
    v.drillPath = bits.join(' ' + SEP + ' ');
    if (pm.click && path.length) {
      var last = path[path.length - 1];
      v.clickValue = last.value === null || last.value === undefined ? '' : plainText(last.value);
      v.clickDimension = String(last.dimension == null ? '' : last.dimension);
    }
    if (pm.filters) v.filters = FTEXT;
    return v;
  }

  /** 文本块这一格的正文：按当下的参数重新插值，**整格换掉**（与 \`paintCard\` 同一个手法）。

      **角标照样得先摘后挂**：这一支最初写的是「文本块没有角标节点」，那是 §5.4 之前的话——
      现在 \`filters:false\` 的角标挂在**任何类型**的格子上（含文本块），而下面那一句换的是
      整格 innerHTML。不摘就丢，丢了读者手上只剩「拨了筛选而这块没动」。做法与 \`paintCard\`
      里那三行逐字同源。

      **为什么不并进 \`paintCard\`**：那一位开头就是 \`var cube = cubes[sid]; if (!cube) return\`
      ——文本块不取数、在 cube 表头里也没有它的视图，那两句一句都过不去。所以这一支独立出来，
      由 \`redraw\`（排在 cube 判据**之前**，§5.3）与容器那两拍调；两处共用这一段，
      画布上的 \`{点击值}\` 与容器里的跟着下钻变。 */
  function paintText(comp, pageId, sid, slot) {
    var el = document.querySelector('[data-cell="' + comp.id + slot + '"]');
    if (!el) return;
    var tag = el.firstElementChild;
    if (tag && !tag.classList.contains('cfrozen')) tag = null;
    el.innerHTML = textInnerHtml(comp.text || '', textVarsAt(comp, pageId, sid), textRichOf(comp));
    if (tag) el.insertBefore(tag, el.firstChild);
  }

  /** 这张卡片第 \`j\` 步怎么展开（\`原位\` / \`抽屉\` / \`弹窗\` / \`页面\` / \`结束\`）。**与 \`j\` 同源**：
      \`j\` 由 \`layerOf\` 从「阶梯 ∧ 路径」算出来，这里只是拿同一个 \`j\` 查表，所以不存在第二套深度计算。
      读不到就是 \`原位\`——老产物（自带老 runtime，不走这一段）与新产物里恒齐的那几种情形之外，
      只剩「payload 比 runtime 老」这条预览路径，而它的退化结果恰好就是老行为。
      **\`弹窗\` 是 P2 起放行的第三个词**：它与 \`抽屉\` 走**同一支**（开容器），差别只在壳（\`kind\`）；
      \`页面\` 同理（第三种壳，铺满视口）。**\`结束\` 不是壳**：它说的是这条链到此为止（\`canDrill\`）。
      **链尾步不在这几个词之外**：它的 \`how\` 也是它们之一，认它靠 \`boxStep(...).tail\`。 */
  function howAt(comp, j) {
    var t = DRILL_HOWS[comp.id];
    var h = t && t[j];
    return h === '抽屉' || h === '弹窗' || h === '页面' || h === '结束' ? h : '原位';
  }

  /** 这一步**开不开容器**（三种壳都算）。**词表只在这一处**：\`drillInto\` 与 \`canDrill\` 共用——
     两边各写一串 \`||\` 就是「加了一种壳、只改了其中一处」的起点。 */
  function isBoxHow(how) {
    return how === '抽屉' || how === '弹窗' || how === '页面';
  }

  /** 这张卡此刻**走在第几级**（逐级点法按它取值）。没阶梯 / 不跟路径（\`path: false\`）/ cube 还没
      到手时一律 0——那几种情形它都只可能是第一级的点法（而 \`canNarrow\` 那几条本来还要求 \`VIEWS\`
      在手，所以读得到一个「第一级」已经够了）。 */
  function jAt(comp) {
    var at = layerOf(comp);
    return at ? at.j : 0;
  }

  /** **这一点（这一级）点一格干什么**：\`'narrow'\` = 当筛选器用（点一格收窄别的卡，自己不动），
      \`'select'\` = 高亮（点一格标出那一格，**数一个都不变**），\`'jump'\` = 跳到某一页，
      \`'drill'\`（缺省）= 今天这套（开容器、走路径）。

      **四级回落，2026-09-25 起逐级优先**（\`docs/REPORT-DRILL-CLICK-MODEL-PLAN.md\` 逐级点一格那一节）：
      ① 这一级自己的 \`act\`；② 卡片级 \`onClick\`（老定义里「点一格」只有它一份，而面板从那天起
      不再写它）；③ 卡片级 \`jump\`（老定义的跳转是**独立一个键**，不靠 \`onClick\`——\`JUMP_WITH_ON_CLICK\`
      就是它们的互斥条）；④ \`'drill'\`。②③ 的次序照的是点击分派从前的次序（\`jump\` 赢 \`onClick\`，
      手改的同时写着两者的定义按今天的行为走）。

      只认那四个字面量：读不出来的（老产物、别的词、拼错的）一律按 \`'drill'\`——它就是加这些功能
      之前的行为，与「缺省 = 现状」同一条。 */
  function actAt(comp) {
    var t = STEP_ACTS[comp.id];
    var a = t && t[jAt(comp)] ? t[jAt(comp)].act : null;
    if (a === 'narrow' || a === 'select' || a === 'jump') return a;
    var m = comp && comp.onClick;
    var j = comp && comp.jump;
    if (j && j.to) return 'jump';
    return m === 'narrow' || m === 'select' ? m : 'drill';
  }

  /** **这一点那一跳的目标**：逐级优先、卡片级兜底（与 \`actAt\` 同一条回落），**两种来源摊平成
      同一个形状** \`{ to, field, sources }\`——\`jumpInto\` 只认这一份，不必知道它是谁写的
      （逐级那份在产物里就是摊平的，组件级那份还套着 \`param\`）。 */
  function jumpOf(comp) {
    var t = STEP_ACTS[comp.id];
    var s = t && t[jAt(comp)];
    if (s && s.act === 'jump' && s.to) return { to: s.to, field: s.field, sources: s.sources };
    var c = comp && comp.jump;
    if (!c || !c.to) return null;
    var p = c.param || {};
    return { to: c.to, field: p.field, sources: p.sources };
  }

  /** 这张卡此刻能不能**当筛选器点**：① 这一点就是这么配的；② 它的 cube 视图已经在手上
      （\`VIEWS\`——点下去要拿它算「锁哪一列」，副产物是 cube 还没解完时热点天然不出现）。
      **不判「有没有阶梯」**：一张没有阶梯的表照样能当筛选器，这正是它与 \`canDrill\` 最大的分别，
      所以这一条不能并进 \`canDrill\` 里。 */
  function canNarrow(comp) {
    return actAt(comp) === 'narrow' && !!VIEWS[comp.id];
  }

  /** 这张卡此刻能不能**点一格高亮**（D1）：判据与 \`canNarrow\` 逐字同款——这一点配了这一档，
      且视图在手（\`gi\` 要从 \`cubeDimGrain\` 现算，视图没到就算不出来）。**同样不判阶梯**。
      四档是**互斥**的（\`actAt\` 只回一个值），所以这四个 \`can*\` 不会同时为真。 */
  function canSelect(comp) {
    return actAt(comp) === 'select' && !!VIEWS[comp.id];
  }

  /** 这张卡此刻能不能**点一格跳走**（D2）：判据与上面两个 \`can*\` 逐字同款——这一点配了跳转且
      有个目标页，且它的 cube 视图已经在手上（\`field\` 缺省那半要从 \`cubeDimNames\` 现算，
      见 \`jumpInto\`）。**同样不判阶梯、不判类型**：类型那一半是 sidecar 的事（\`BAD_JUMP\`，
      只有 table / chart 认这一格）——运行期照 \`onClick\` 那一族的规矩，手拼的 payload 一律当没有。

      **四档互斥由 \`actAt\` 保证**（它只回一个值）。手改的定义里 \`jump\` 与 \`onClick\` 同时写着时，
      \`actAt\` 回 \`'jump'\`——「写了 \`jump\` 的卡 \`onClick\` 一律不生效」那句公告就落在那一行上。 */
  function canJump(comp) {
    return actAt(comp) === 'jump' && !!jumpOf(comp) && !!VIEWS[comp.id];
  }

  /** **这一格要不要标出来**（D1）：\`entry\` 不给就取当下这一份源的选中态（\`PICK[sid]\`）。
      带 \`entry\` 那一路是**撤掉 / 换掉**那一下要用的——它得问「按**上一份**选中态算，哪些卡是标着的」，
      只问当下那份的话，那些卡会留在标着的样子上（而它们此刻已经不该标了）。

      **手上有谁的选中态是这一句的全部判据**——它不认识 \`comp.onClick\`：跟着标的那些卡可以是
      \`drill\` 档的（它们只是**同源同列**，不是发起者）。

      **两档走两条路**（D1.5）：
      - \`scope:'card'\`（缺省）只认发起卡自己（\`from\`）；
      - \`scope:'source'\` 认**同源 + 行轴含同一列**的每一张：比对的是**列号**（\`p.gi\` 与
        \`cubeDimGrain(view, drill)\` 的头一位），不是列名——同一物理列的两种粒度名字相同
        （\`cubeDimGrain\` 那段注释），按名字认会认到另一种粒度上，那一格于是**静默地标不出来**。
        值那一侧不必再比：同一份源上同一列的取值就是同一批（各卡的行是同一份 cube 切出来的），
        递下去的 \`p\` 里那个 \`value\` 由各渲染面自己去认——**它认不到就整张卡不标**（见下）。

      \`drill\` 由调用方递进来（\`drillOf\`）：认列号要用它，而**不能就地调 \`contextOf\`**
      （那是当场递归，见 \`drillOf\` 那段）。

      **值不在这一面上 = 这一面对整条选中态不作数**（不是「全都淡化」）：读者标着「华东」，
      后来拨了一个筛选把华东筛没了——那时**整张卡一个标记都没有**，若还照着淡化，读者看到的
      是「全都灰了、什么都没标」，比不标更让人以为坏了。判据落在**各个渲染面里**（它们才知道
      自己那张表 / 那张图上有没有这个值），所以这里只负责把选中态递下去。 */
  function pickFor(comp, sid, entry, drill) {
    var p = entry === undefined ? PICK[sid] : entry;
    if (!p || !comp) return undefined;
    if (p.from === comp.id) return p;
    // 跨源不吃：\`PICK\` 按源存，另一份源的卡连这个 \`gi\` 都解释不了（§5 末那条）。
    if (!comp.selectStyle || comp.selectStyle.scope !== 'source') return undefined;
    var view = VIEWS[comp.id];
    if (!view) return undefined;
    var dims = cubeDimGrain(view, drill);
    return dims.length && dims[0] === p.gi ? p : undefined;
  }

  /** 这张卡此刻**给不给热点**（下钻、收窄、高亮、跳转是同一枚光标的四个出口）。图与表的光标、
      以及点击那几处都问这一句——各写各的判据，就是「改了一处、另一处还竖着光标」的起点。
      **高亮那一档也要算进来**（D1）：漏了它，配了高亮的卡鼠标不变手型，读者以为它不能点。
      **跳转那一档同理**（D2）：它连阶梯都不需要，漏了它一张只有 \`jump\` 的表点了没反应、
      鼠标也不变手型，两处症状叠在一起。
      \`inBox\` 是落点：画布上**冻结中的发起卡片**不给热点（\`frozenHere\`），容器里照旧给。 */
  function hotAt(comp, inBox) {
    if (canNarrow(comp) || canSelect(comp) || canJump(comp)) return true;
    return canDrill(comp) && !frozenHere(comp, inBox);
  }

  /** 现在能不能往下钻：\`j + n < 阶梯长度\`，**或者这一步是配了视图的链尾步**。**到底就不给热区**——
      最后 n 层是「只显示、不再可点」的：一维的图钻到最后一层就没有更深的层可去，二维的图要留两根轴
      同时在画上。

      \`||\` 右半句说的就是链尾步那一格：**它不画在轴上**，所以二维图上 \`j\` 永远到不了
      \`len − 1\`，但「轴已经画满、再点一下开容器」是合法的。左半句一个字不改，老行为逐位保持。

      **右半句是两个条件**（用户 2026-09-23）：「配置了视图就能打开，没配置点击不做处理。
      \`tail\` 认的是身份（那一步没有 \`to\`），\`view\` 认的是内容——缺了内容就没有热区，
      点了什么都不发生，与「这张卡没声明阶梯」在屏幕上长得一样。

      **\`结束\` 在这一句的第一行就把它挡住**（用户 2026-09-23）：作者在那个位置写了「不再往下钻」，
      于是这一级之后没有更细的一级可言——不管是第 1 级（= 这张卡不下钻）还是链中间某一级。
      **只认烘好的那一个词，不按级特判、也不看链**：阶梯里更深的那几级照旧在定义里（作者要能改回来）。 */
  function canDrill(comp) {
    // \`'narrow'\` / \`'select'\` / \`'jump'\` 那三档**一个下钻热点都不给**（T10 / D1 / D2）：它们各自
    // 去干别的（筛别的卡 / 标一格 / 跳走），既不开容器也不换维度。判在这一句的第一行，于是
    // 「有没有可钻的层」那套判据连跑都不用跑——也免得一张**又有阶梯又当筛选器/高亮/跳转**的卡
    // 在产物里两套行为同时活着（**逐级之后这条是逐级判的**：第 1 级当筛选器、第 2 级接着钻是
    // 合法配置，走的正是这一句）。
    if (actAt(comp) !== 'drill') return false;
    var at = layerOf(comp);
    if (!at || at.name === undefined) return false;
    if (howAt(comp, at.j) === '结束') return false;
    if (at.j + at.floor < at.len) return true;
    var tail = boxStep(comp.id, at.j);
    return !!(tail && tail.tail && tail.view);
  }

  /** 这张卡片**还开着箱**吗？在 = 它冻在那一层（返回值是它自己那一步的下标），没开回 \`-1\`。
      **同一张卡可以开好几层**（§4.3.1），取栈上**最高**那一次——那是它此刻还挂着的那一屏。
      判据只能来自箱链：\`PATH\` 里只有维度名与值，看不出哪一步是谁点的。 */
  function frozenAt(comp) {
    var sid = SIDS[comp.id];
    var path = PATH[sid] || [];
    var chain = BOXCHAIN[sid] || [];
    for (var k = path.length - 1; k >= 0; k -= 1) {
      var e = chain[k];
      if (e && e.c === comp.id && isBoxHow(howAt(comp, e.j))) return e.j;
    }
    return -1;
  }

  /** 这张卡片此刻是不是**冻结中的发起卡片**（见 \`drillInto\` 那段）：它停在开启深度那一屏，
      画布上再点它自己既不前进也不开合——光标给了就是骗人点一下。**判据要带落点**：同一个组件
      在容器里的热点照旧工作（那一下走的是「路径 +1、容器不动」那一行），所以这里收的是落点。 */
  function frozenHere(comp, inBox) {
    return !inBox && frozenAt(comp) >= 0;
  }

  /** **读者此刻看的那一屏**（§4.3.1）：栈上**最高的那一层容器**的落点；\`null\` = 在画布上
      （栈空，或栈顶那几层都是 \`原位\`——那些层不展开任何东西）。

      返回 \`{ src, compId, openDepth, kind }\`——与从前那个 \`BOX\` 逐位同形，只是它**是算出来的**：
      开合只有这一条路径（「结果一律由重画算出来」），点击那边只写 \`PATH\` 与 \`BOXCHAIN\`。
      于是「返回上一层级」只是一次路径截断——**上一层那一箱自己就浮出来了**，不需要人记着它是谁。
      \`openDepth\` 仍是**开箱那一下点在第几级**，一身两职：发起卡片的显示深度（§1.2）与
      「✕ 退到哪一层」（\`closeBox\` 截到它）。 */
  function boxNow() {
    if (BOXSRC === null) return null;
    var path = PATH[BOXSRC] || [];
    var chain = BOXCHAIN[BOXSRC] || [];
    for (var k = path.length - 1; k >= 0; k -= 1) {
      var e = chain[k];
      if (!e) continue;
      if (!isBoxHow(howAt({ id: e.c }, e.j))) continue;
      var cfg = boxStep(e.c, e.j);
      return { src: BOXSRC, compId: e.c, openDepth: e.j, kind: (cfg && cfg.kind) || 'box' };
    }
    return null;
  }

  /** 这张卡片第 \`j\` 步的**容器配置**（视图、成员集合、开哪种壳、是不是链尾步，§4）。读不到就回 \`null\`。
      **它不再是「这一步开不开容器」的判据**（P2 起）：开不开容器看 \`howAt\`，这里只补壳与内容
      ——外加一个例外，\`tail\` 那一位是 \`canDrill\` 在「轴已经画满」那一档的唯一凭据。 */
  function boxStep(compId, j) {
    var t = BOX_STEPS[compId];
    return (t && t[j]) || null;
  }

  /** 抽屉里那几张（§4）。**空 = 只有发起卡片自己**——这条保的是「拍板只把常量换成配置」：
      初稿那个「抽屉里放发起卡片自己」的行为，在成员集合进来之后走的是**同一段**成员渲染
      （于是画布上会看到两份：发起卡片冻结在开启深度、抽屉里一份按真实深度）。 */
  function boxMembers(bx) {
    var step = boxStep(bx.compId, bx.openDepth);
    var ids = step && step.members;
    return ids && ids.length ? ids : [bx.compId];
  }

  /** 这一步展的那份**视图页**（§6.1 / §3.2）：\`view\` 在就认它，**赢过 \`members\`**。
      认不出（没配 / 那页被删了 / 读到的 payload 比 runtime 老）回 \`null\`——§3.3 那条降级：
      退回成员集合，再退回「只有发起卡片自己」，**不许白屏**。
      **页对象从 \`reportNow().pages\` 里现查**，不新烘 \`viewTitle\` 之类的字段：视图定义本来就在
      产物里（标题、卡片、栅格都在），烘第二份就是多一处会漂的真源。 */
  function boxView(bx) {
    var step = boxStep(bx.compId, bx.openDepth);
    var id = step && step.view;
    if (!id) return null;
    var pages = reportNow().pages || [];
    for (var i = 0; i < pages.length; i += 1) if (pages[i].id === id) return pages[i];
    return null;
  }

  /** 视图壳那份标记（§6.1）：从生成期烘好的 \`<template>\` 里取 \`innerHTML\`。
      **按属性比对而不是拼选择器**：页 id 是定义里的字符串，拼进选择器就得处理引号与转义。
      取不到（老产物、手改过的文档）回空串——那时容器里只剩头与面包屑，不会白屏。 */
  function viewShell(id) {
    var all = document.querySelectorAll('template[data-view-shell]');
    for (var i = 0; i < all.length; i += 1) {
      if (all[i].getAttribute('data-view-shell') === id) return all[i].innerHTML;
    }
    return '';
  }

  /** 认下一个取值：往那个源的面包屑上压一步，然后重画整篇。
   *  值**原样存**（不 \`String()\`）：cube 那侧的字典下标查找自己会按 \`String()\` 对齐，而这里一
   *  转换，数字维度上就有了两种形态的同一个值——两边各按各的比，命不中时看着像没接上事件。
   *
   *  **这一下压的是屏幕还是更深的维度，由这张卡片自己的第 j 步决定**（§3 那张表），
   *  而且**画布上、容器里是同一个分支**（§4.3.1：三种壳共用一套进 / 出 / 跳）：
   *  \`抽屉\` / \`弹窗\` / \`页面\` → 路径照常前进，并把这**一屏**记到箱链上（谁开的、第几级开的）
   *  ——于是发起卡片冻结在开启深度、容器里换成那一步配的视图（三种壳走的是同一支，只有 \`kind\`
   *  不同；**链尾步也走这一支**，它的视图挂在同一个 \`view\` 键上）；\`原位\` → 路径前进、不开箱。
   *  \`结束\` 到不了这里（\`canDrill\` 已经挡住）。
   *
   *  **容器里那一下也认 \`how\`**（用户 2026-09-23：「支持页面 / 弹窗 / 抽屉内部也可以下钻，
   *  这个逻辑是通用的」）：那一步是容器就**换箱**（新的那一屏压在栈上，旧的在箱链里留着，
   *  ✕ 一下退回它），是 \`原位\` 就只推路径、箱子一个字节不动（内容按新深度重算，§6.6 第 5 行）。
   *  这一段从前整段包在 \`if (!inBox)\` 里——**于是第二层之后的容器永远不开，且不报错**。
   *
   *  **冻结中的发起卡片，画布上那一下不做事**（用户 2026-09-23，修一个真缺陷）：它显示在
   *  \`openDepth\`，而 \`layerOf\` 按**真实路径**算 \`j\`——于是再点它自己就是拿当前一级的值去锁
   *  下一级的维度名。**判据只能由落点给**（与 \`inBox\` 同一个道理）：画布上来的那一下（\`!inBox\`）
   *  才拦，容器里它的热点照旧工作（那正是第 5 行）。
   *
   *  \`inBox\`：这一下是从**容器里**来的（成员热点）。**这一位必须由落点给**：同一张卡片在画布上
   *  点与在容器里点，走的正是表里不同的两行。 */
  function drillInto(comp, value, inBox) {
    if (!comp || value === undefined) return;
    // 冻结中的发起卡片：画布上那一下不做事（见上）。
    if (frozenHere(comp, inBox)) return;
    var at = layerOf(comp);
    if (!at || !canDrill(comp)) return;
    var how = howAt(comp, at.j);
    var depth = (PATH[at.sid] || []).length;
    PATH[at.sid] = (PATH[at.sid] || []).concat([{ dimension: at.name, value: value }]);
    // 箱链（§4.3.1）：这一层是谁点开的、他当时走到第几级。**与路径逐位对齐**——退路径时一起退，
    // 所以「✕ 退一层之后上一屏是谁开的」是查出来的，不靠谁记着。
    var chain = BOXCHAIN[at.sid] || (BOXCHAIN[at.sid] = []);
    chain[depth] = { c: comp.id, j: at.j };
    // 读者站到哪个源的栈顶（§4.3.1）：这一下开容器就站过去；**画布上那一下不开箱**就回画布
    // ——那正是老行为「\`原位\` 顺手把容器让出去」，由被点的那张卡片自己定，别的卡片说了不算。
    // 容器里那一下（\`inBox\`）**不动它**：箱还在栈上没退，内容按新深度重算（§6.6 第 5 行）。
    if (isBoxHow(how)) BOXSRC = at.sid;
    else if (!inBox) BOXSRC = null;
    redraw();
  }

  /** **点一格 → 把它当条件**（T10）：往这一份源的收窄表上写一条，然后重画整篇。
      与 \`drillInto\` 是**同一件事的另一个出口**（收窄都走 \`allowMask\`），差别只有三条：
      不推 \`PATH\`（面包屑不留步、容器不开、维度不换）、不写箱链、**发起卡片自己不吃那一条**
      （\`from\`，见 \`allowMask\` 的 \`cid\`）。

      **锁哪一列由 \`cubeDimGrain\` 现算**（点是这一层行轴的头一列）——不按列名锁：同一列的两种
      粒度在行轴上是两列、名字却是同一个物理列名，按名字锁会锁到另一种粒度上，那个取值在新
      粒度里一个都命中不了，卡片于是**静默变空**（看着像「这几天真的没有数据」）。

      值**原样存**（不 \`String()\`），与 \`drillInto\` 同一条：cube 那侧自己按 \`String()\` 对齐，
      这里一转换，数字维度上就有了两种形态的同一个值。

      **\`add\` 是那位修饰键（C3）：按住 Ctrl/⌘ 点 = 往这一条上再加一个取值。**
      不按 = 换掉，与加这个参数之前**逐位相同**——所以「老产物里读者按不按都是换掉」这条
      不需要任何兼容代码：产物自带它出厂那一刻的运行时，这段分支在它里面压根不存在。
      带 \`add\` 的两支都落在**同一个 (卡片, 行轴列) 的那一条**上（多值只在这条内累加，
      不会长出第二条），于是 \`PINS\` 的形状一个字节没变，\`allowMask\` 那边不用动。 */
  function pinInto(comp, value, add) {
    if (!comp || value === undefined) return;
    var sid = SIDS[comp.id];
    var view = VIEWS[comp.id];
    if (sid === undefined || !view) return;
    var drill = drillOf(comp, sid, frozenAt(comp));
    var dims = cubeDimGrain(view, drill);
    if (!dims.length) return;
    var gi = dims[0];
    var list = PINS[sid] || (PINS[sid] = []);
    var at = -1;
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].from === comp.id && list[i].gi === gi) at = i;
    }
    /** 名字取**这一列的表头**（\`cubeDimNames\` 算出来的那个），收窄条上写它——不写列名的话
        那几枚标签就只剩几个值，读者认不出它锁的是哪一维。 */
    function entryOf() {
      return { gi: gi, values: [value], from: comp.id, name: cubeDimNames(view, drill)[0] };
    }
    if (add) {
      // Ctrl/⌘ + 点：同一条上已经有这个取值 = **摘掉那一个**（与「再点一下就回去」同一条手感，
      // 只是作用在一个取值上而不是整条），没有 = 加进去。
      if (at < 0) {
        list.push(entryOf());
        redraw();
        return;
      }
      var vs = list[at].values;
      var hit = -1;
      for (var j = 0; j < vs.length; j += 1) if (String(vs[j]) === String(value)) hit = j;
      if (hit >= 0) vs.splice(hit, 1);
      else vs.push(value);
      // 摘空了 = 这一条不存在了（收窄条上那几枚标签连同行一起消失），与不按键摘掉最后一条同一结果
      if (!vs.length) list.splice(at, 1);
      if (!list.length) delete PINS[sid];
      redraw();
      return;
    }
    // 同一个取值再点一次 = **撤掉**那一条（于是「点错了再点一下就回去」，不必去找那枚 ✕）；
    // 另一个取值 = 换掉。两条都是同一张卡、同一条行轴列上的事，别的卡压的那几条不动。
    // **「同一个取值」这一支只在\`这一条只有这一个值\`时才走**：Ctrl 累出来的一条带着好几个值时，
    // 不按键的一下是「换成这一个」——那是这句话的字面意思，也与「不按键 = 换掉」这条口径一致。
    if (at >= 0 && list[at].values.length === 1 && String(list[at].values[0]) === String(value)) {
      list.splice(at, 1);
      if (!list.length) delete PINS[sid];
    } else if (at >= 0) {
      list[at] = entryOf();
    } else {
      list.push(entryOf());
    }
    redraw();
  }

  /** **点一格 → 把那一格标出来**（D1）。与 \`pinInto\` 只差三条，而三条都是要紧的：
      ① **不推 \`PATH\`**、不写箱链、不开容器（高亮不是下钻，读者走的还是原来那一条路）；
      ② **不动 \`PINS\`**、不进 \`allowMask\`、**一次归并都不跑**（红线，见 \`PICK\` 那段）；
      ③ **重画的只有这一份源上该变的那些卡**（\`repaintPick\`），不是整篇 \`redraw\`。

      三条交互与 \`pinInto\` 同款（§4.1）：**再点同一格 = 撤掉**（读者点错了要能自己回去，
      高亮不该多出一枚 ✕）、**点另一格 = 换掉**（单值选中态，不是多选）、
      **锁哪一列由 \`cubeDimGrain\` 现算**（不按列名锁，理由与 \`pinInto\` 逐字同源）。

      值**原样存**（不 \`String()\`），与 \`drillInto\` / \`pinInto\` 同一条：比相等时才 \`String()\`，
      存进去的一律是原值，否则数字维度上就有了两种形态的同一个值。 */
  function selectInto(comp, value) {
    if (!comp || value === undefined) return;
    var sid = SIDS[comp.id];
    var view = VIEWS[comp.id];
    if (sid === undefined || !view) return;
    var drill = drillOf(comp, sid, frozenAt(comp));
    var dims = cubeDimGrain(view, drill);
    if (!dims.length) return;
    var gi = dims[0];
    var old = PICK[sid] || null;
    /** 同一个 \`(哪张卡, 哪一列, 哪个值)\` 再点一次 = 撤掉。**三样都得对上**：同一张卡在两条列上
        各点一个值是两个不同的选中态，只比值的写法会把「点另一列上的同一个值」误判成「再点一下」。 */
    var same = !!old && old.from === comp.id && old.gi === gi && String(old.value) === String(value);
    /** 名字取**这一列的表头**（与 \`pinInto\` 同一条）：\`data-pick\` 只画那一格，名字今天用不上，
        存着是为了与 \`PINS\` 的条目同形——跨卡那条路（\`scope:'source'\`）要按 \`gi\` 认人，
        名字是将来收窄条/提示语认得出「锁的是哪一维」的唯一凭据。 */
    var next = same ? null : { gi: gi, value: value, from: comp.id, name: cubeDimNames(view, drill)[0] };
    if (next) PICK[sid] = next;
    else delete PICK[sid];
    repaintPick(sid, old, next);
  }

  /** **点一格 → 跳到另一页，并把那一格带过去**（D2）。与 \`pinInto\` / \`selectInto\` 是同一件事的
      第三个出口，差别在**落点**：前两个改的是这一页的画面，它改的是**读者在哪一页**。

      **目标从 \`jumpOf\` 取**（2026-09-25 逐级之后）：逐级那份优先、卡片级兜底，两种来源摊平成
      同一个形状——老定义的 \`jump\` 挂在组件上，新面板写的是某一级那一步上的那一份。

      写进 \`JUMP\` 的是**字段名**，不是行轴列号（方案 §4 那张表里写的是 \`gi\`，落地时挪走了）：
      跳转是跨页的，目标页那份 cube 与发起页那份未必是同一份、下标更对不上——由 \`attachJump\`
      逐源现算成列号（见 \`jumpParamFor\`）。

      **\`param.field\` 缺省那半**取**被点那一格的维度名**：与 \`pinInto\` 认列用的是同一句
      （\`cubeDimGrain\` 的头一位 + \`cubeDimNames\` 的头一个名字），而值就是那一格自己的值——
      两者配对。**算不出来就不跳**（没有视图 / 轴上一列都没有）：宁可这一下不动，也不要带一条
      「在目标页上筛不着任何东西」的参数过去——那种跳法在屏幕上与没跳一模一样，而读者会以为
      「跳转本来就这样」。

      切页**复用 \`go(id)\`**（分页态切页签、瀑布态滚过去，两条路它今天都会），不另写一套滚动。
      顺序是**先重画、后切页**：重画那一刻目标页已经按新参数画好了（\`attachJump\` 在 \`redraw\`
      最前面），切过去看到的就是筛过的样子；反过来的话，瀑布态那次 \`scrollTo\` 量的还是旧版面。

      \`JUMP\` 写的是**原值**（不 \`String()\`），与 \`pinInto\` / \`drillInto\` 同一条：比相等时才
      \`String()\`，否则数字维度上就有了两种形态的同一个值（见 \`allowMask\` 第五层）。 */
  function jumpInto(comp, value) {
    if (!comp || value === undefined) return;
    // 目标取 \`jumpOf\`（逐级优先、卡片级兜底，两种来源摊平成同一个形状）。
    var j = jumpOf(comp);
    if (!j || !j.to) return;
    var field = typeof j.field === 'string' ? j.field : '';
    if (!field) {
      var sid = SIDS[comp.id];
      var view = VIEWS[comp.id];
      if (sid === undefined || !view) return;
      var drill = drillOf(comp, sid, frozenAt(comp));
      if (!cubeDimGrain(view, drill).length) return;
      field = String(cubeDimNames(view, drill)[0]);
      if (!field) return;
    }
    JUMP = { page: j.to, field: field, values: [value], sources: j.sources, from: comp.id };
    redraw();
    // 切页那一下是 Alpine 的事（\`GO_METHOD\` 认 \`report-app\` 这个节点上的 \`tab\`）。
    // 拿不到就只当参数生效、页不切——这一刻读者已经点得着格子了，Alpine 早起来了
    // （与 \`autoTick\` 那段同一个理由：它得等 Alpine，而这一下是人点的，等不到才怪）。
    var app = document.getElementById('report-app');
    var d = app && window.Alpine && window.Alpine.$data ? window.Alpine.$data(app) : null;
    if (d && d.go) d.go(j.to);
  }

  /** **只重画高亮会变的那些卡**（D1）。**不整篇 \`redraw()\`**：整篇重画会把**别的卡**的滚动位置、
      表的当前页、表内搜索词全推回初始态——读者在图上点一格，屏幕却整篇跳了一下。

      重画集合取**新旧两份选中态的并集**：撤掉 / 换掉那一下要重画的正是「刚才标着的那些卡」，
      只问新的那份会把它们留在标着的样子上（而它们此刻已经不该标了）。

      重画本身与任何一次重画同一条路（\`paintCard\` 那一段）：**不另写一份「带高亮的画法」**——
      另写一份就是「两处实现各自漂移」的起点，而这里漂的会是「点之前」与「点之后」两张画面。
      所以下面那三句也与 \`redraw\` 收尾那三句同款：换过 innerHTML 的表要重挂排序 / 分页 / 冻列。 */
  function repaintPick(sid, before, after) {
    var report = reportNow(), pages = report.pages || [];
    var set = {};
    /** 按 \`entry\` 这一份选中态，把这一份源上「会标出东西」的卡收进集合。
        \`drill\` 与 \`contextOf\` 同一处算法（\`drillOf\`）——跨卡那一档认列号要靠它，
        两处各算一遍就会漂成「画布上标了、重画集合里没有这张卡」。 */
    function collect(entry) {
      if (!entry) return;
      for (var p = 0; p < pages.length; p += 1) {
        var comps = pages[p].components || [];
        for (var i = 0; i < comps.length; i += 1) {
          var comp = comps[i];
          if (SIDS[comp.id] !== sid || !VIEWS[comp.id]) continue;
          if (pickFor(comp, sid, entry, drillOf(comp, sid, frozenAt(comp)))) set[comp.id] = comp;
        }
      }
    }
    collect(before);
    collect(after);
    Object.keys(set).forEach(function (id) {
      var comp = set[id];
      // 落点恒取画布那一份：容器里那一块**整块**在下面重排一次，不走这里逐卡那一路
      var cx = contextOf(comp, sid, frozenAt(comp));
      paintCard(comp, sid, '', VIEWS[id], cx.drill, cx.sel, cx.pick);
    });
    initTables();
    initExtras();
    // 容器那一块：读者可能正开着抽屉点成员那一格。整块重排一次——与任何一次重画收尾那一句同款
    var bx = boxNow();
    if (bx) paintBox(bx, boxMembers(bx));
  }

  /** **点空白 = 撤掉高亮**（D1 §4）：撤的是**每一份源**上那一条（读者未必记得自己点的是哪一份源的卡）。
      一份都没标着时**直接返回**：那一下不带任何重画，读者点屏幕空白处不会白算一遍。 */
  function clearPick() {
    var ids = Object.keys(PICK);
    for (var i = 0; i < ids.length; i += 1) {
      var old = PICK[ids[i]];
      delete PICK[ids[i]];
      repaintPick(ids[i], old, null);
    }
  }

  /** **这一下按着修饰键吗**（C3）：按住 Ctrl/⌘ 点格子 = 往收窄上再加一个取值。
      **只认这两个**：Shift 在本仓另有含义（表里选一段那类），Alt 在浏览器里是菜单键
      （按下去窗口焦点就跑了，那一下点击到不了这里）。\`metaKey\` 是 Mac 上的 ⌘——
      与设计器里那一处（\`ReportDesigner\` 判 \`ctrlKey || metaKey\`）同一个口径。

      拿不到事件对象就是假（老产物、手拼的调用）：**默认回到不按修饰键**，也就是今天那条路。 */
  function addKey(ev) {
    return !!(ev && (ev.ctrlKey || ev.metaKey));
  }

  /** **一格被点了**——按这张卡的档位走四个出口之一（\`'narrow'\` 收窄别的卡 / \`'select'\` 标出这一格 /
      \`'drill'\` 开容器 / **\`jump\` 跳到另一页**）。**四档互斥**（\`onClick\` 只有一个值，而 \`jump\`
      与它互斥），判据是「这张卡自己配了哪一档」，不是「页面上有没有别的档」——同一页上一张配
      \`select\`、一张配 \`narrow\` 是常态（§4.2）。
      **画布与容器共用这一支**：同一张卡片的行为不该随它此刻画在哪里而变（§4.3.1 那张表说的是
      容器怎么开，不是卡片换了人格）。图与表两条热点路都收在这一句上，\`inBox\` 照旧是落点。
      \`add\`（C3）只对收窄那一支有意义——下钻与高亮那两条路上它**没用**：\`PATH\` 本来就是一条链，
      压两步与压一步是两回事；而高亮是**单选**的（§4.1 第 2 条），多选在「只有一格被强调」的
      画面上表达不出来。**跳转也不吃它**：跳过去带的是**一个**取值，多带先要多选，那是 D1 的
      「不做」那一栏（见方案 §7 D2.7）。

      **\`jump\` 排在最前**：它与其余三档本该互斥，真同时写下来了（手改的定义）就以它为准——
      那句公告（「写了 \`jump\` 的卡 \`onClick\` 一律不生效」）只有排在这里才落得下来。 */
  function hitCell(comp, value, inBox, add) {
    if (!comp || value === undefined) return;
    if (canJump(comp)) jumpInto(comp, value);
    else if (canNarrow(comp)) pinInto(comp, value, add);
    else if (canSelect(comp)) selectInto(comp, value);
    else if (canDrill(comp)) drillInto(comp, value, inBox);
  }

  /** 截断那个源的面包屑到前 \`depth\` 步：点某一节 = 回到那一层、「上一层」= 长度减一、
      「清除」= 0。三颗键都是这一句。没变就**不重画**——连点这几颗键时白重画一次是白算一遍归并。 */
  function drillTo(sid, depth) {
    var cur = PATH[sid] || [];
    var kept = cur.slice(0, Math.max(0, depth));
    if (kept.length === cur.length) return;
    // 箱链与路径**同命**（§4.3.1）：截掉的那几层连同「谁开的」一起作废。留着它们算不出错
    // （读的时候一律按路径长度封口），可留着上一轮分支的残骸只会让下一次读的人多一分不确定。
    if (BOXCHAIN[sid]) BOXCHAIN[sid].length = kept.length;
    if (kept.length) PATH[sid] = kept;
    else delete PATH[sid];
    redraw();
  }

  /** 关掉容器（§5）：✕ / \`Esc\` / 点遮罩三个**显式**出口都走这一句（自动关与「原位接力」不走）。

      **语义 = 返回上一层级**（用户 2026-09-23 拍板）：**弹一层栈**——上一层那一箱自己就浮出来
      （\`boxNow\` 从箱链现算），一路退到栈空就是回画布。所以这一句与面包屑是同一条路
      （\`drillTo\`），只是深度差一位：✕ 与「上一层」那颗键在屏幕上就是同一个动作的两种叫法。

      判据取**路径本身的长度**而不是 \`openDepth\`：一按退一层，与那颗键逐位同款。两者在被点的
      卡片阶梯与路径不同长时会分家（\`at.j ≤ 路径长\`，那张卡追不到路径最上面那几层），
      那时按 \`openDepth\` 退会**一次性退掉好几级**，与「返回上一层级」对不上。

      从前那句是「停在我点开的那个格子」（\`keep = openDepth + 1\`）——一次退干净：读者在容器里
      钻了两层之后按 ✕ 会**直接跳回画布**，与他刚看的那一屏对不上。 */
  function closeBox() {
    var bx = boxNow();
    if (!bx) return;
    drillTo(bx.src, (PATH[bx.src] || []).length - 1);
  }

  /** 面包屑栏：**深度 > 0 时才出现**。整条栏重画（源一多就是几行），内容只由 PATH 决定。
      栏的宿主在工具条里、由生成期按「这份报表有没有阶梯」决定出不出现（没有就压根没这个节点）。 */
  function updateDrillBar() {
    var bar = document.querySelector('[data-drill-bar]');
    if (!bar) return;
    var ds = reportNow().dataSources || [];
    var html = '';
    Object.keys(PATH).forEach(function (sid) {
      var steps = PATH[sid] || [];
      if (!steps.length) return;
      var name = sid;
      for (var i = 0; i < ds.length; i += 1) if (ds[i].id === sid && ds[i].name) name = ds[i].name;
      html += '<div class="dbar-row"><span class="dbar-src">' + escAttr(name + COLON) + '</span>';
      // 「这一份重画得慢」：**说在源名后面、面包屑前面**——它是这一行的路况，不是某一级的事。
      // 只在实测过线时才出现（见 SLOW_MS 那段）；缺了这个词就整句不出现，不留一个空标签
      if (SLOW && DRILL.slow) html += '<span class="dbar-note">' + escAttr(DRILL.slow) + '</span>';
      // 头一格是**首页**（深度 0 = 一条路都没走）：点它退回未下钻的样子，整条栏随之消失。
      // 分隔符挂在**每一节前面**，于是「有头」这一版不用另写一套——首页后面那份照旧
      html += '<button type="button" class="dbar-crumb dbar-home" data-drill-src="' + escAttr(sid) +
        '" data-drill-depth="0">' + escAttr(DRILL.home || '') + '</button>';
      for (var k = 0; k < steps.length; k += 1) {
        var s = steps[k];
        var text = s.dimension + COLON + (s.value === null || s.value === undefined ? '' : plainText(s.value));
        html += '<span class="dbar-sep">' + SEP + '</span>';
        // 末一级是**当前级**：退到「当前级之前」是无事发生，给它一个能点的样子只会骗人多点一下
        html += k === steps.length - 1
          ? '<span class="dbar-crumb" aria-current="true">' + escAttr(text) + '</span>'
          : '<button type="button" class="dbar-crumb" data-drill-src="' + escAttr(sid) +
            '" data-drill-depth="' + (k + 1) + '">' + escAttr(text) + '</button>';
      }
      // 两颗回退键动的是**整条路**（不是某一节），所以单独成组、推到行尾
      html += '<span class="dbar-acts">' +
        '<button type="button" class="dbar-act" data-drill-src="' + escAttr(sid) + '" data-drill-act="back">↩ ' +
        escAttr(DRILL.back || '') + '</button>' +
        '<button type="button" class="dbar-act" data-drill-src="' + escAttr(sid) + '" data-drill-act="clear">✕ ' +
        escAttr(DRILL.clear || '') + '</button></span></div>';
    });
    if (!html) { bar.innerHTML = ''; bar.hidden = true; return }
    bar.innerHTML = html;
    bar.hidden = false;
  }

  /** **把读者压的每一条挂到 cube 头上**（T10）：收窄只有一个实现（\`allowMask\` 读
      \`header.pins\`），挂在这一层，合计 / 小计 / 迷你趋势 / 容器那几处**不用各传一次参数**就都
      吃得到——它们各自调归并，参数传不到那么深（那正是「口径只在一个面上生效」那类错）。

      **每轮整体重挂（含清空）**：读者撤掉一条之后残留的表头会继续收窄，而屏幕上没有任何东西
      说得清为什么——那种「少了一行」查不出来。清空那一半靠 \`= undefined\`（不是 \`delete\`）：
      \`allowMask\` 读的是 \`header.pins ?? []\`，两种写法都算数，而这里要的是**同一个键**被写回去。

      单独成函数、而不是写在 \`redraw\` 里：单测那一侧把 \`redraw\` 整段桩掉了（它要的是一屏真
      DOM），写在它里面这条规矩就只能靠源码文本钉——而它恰恰是「跑起来才看得见」的那一类。 */
  function attachPins() {
    Object.keys(cubes).forEach(function (sid) {
      if (cubes[sid]) cubes[sid].header.pins = PINS[sid];
    });
  }

  /** 目标页上**打在这份源上**的卡片 id（\`CubeParam.ids\` 的算法）。目标页上这份源没有卡
      → 空数组。筛选器格子不算：它不取数，\`allowMask\` 里也没有它那一趟。

      范围**只按「页 + 源」划**，所以跳转落在**同一页**时发起卡片自己也在里面（方案 §4.1
      红线 1 就是「只认目标页的卡」这一句）——那时它跟着一起收窄，读者要退出来就按页顶那枚
      参数条上的 ✕（D2.4）。要给发起卡片留一条 \`from\` 那样的口子，就得再引一个「谁点的」
      维度，而它与红线 1 是两件相反的事，不能混着判。 */
  function pageCardIds(pageId, sid) {
    var report = reportNow();
    var pages = report.pages || [];
    var out = [];
    for (var p = 0; p < pages.length; p += 1) {
      if (pages[p].id !== pageId) continue;
      var comps = pages[p].components || [];
      for (var i = 0; i < comps.length; i += 1) {
        if (comps[i].type === 'filter') continue;
        if (sourceOf(comps[i], report) === sid) out.push(comps[i].id);
      }
    }
    return out;
  }

  /** 读者跳过来的那条参数 → **这一份源**该收窄成什么（\`attachJump\` 的逐源那一半）。
      \`undefined\` = 这份源上一条都不加，四种情形都是它：没有 \`JUMP\`、\`JUMP.sources\` 里
      没有这份源、目标页上这份源没有卡、这份源的行轴上认不出 \`JUMP.field\` 那一列。

      **认列用的是与 \`drillGrain\` 同一把尺子**（轴上的 \`name\`）：\`param.field\` 念的是设计器
      那份字段清单，而字符串形态的维度在轴上就是那个语义名（对象形态是物理列名，见 \`drillGrain\`
      那段）。**认不出来就不挂**——按一个别的列去收窄是**静默筛错**（数字看着完全合理），
      比不筛坏得多，而「跳到这一页什么都没变」至少是看得出的一格。 */
  function jumpParamFor(sid) {
    if (!JUMP) return undefined;
    if (JUMP.sources && JUMP.sources.indexOf(sid) < 0) return undefined;
    var cube = cubes[sid];
    if (!cube) return undefined;
    var grain = cube.header.grain || [];
    var gi = -1;
    for (var i = 0; i < grain.length; i += 1) {
      if (String(grain[i].name) === String(JUMP.field)) { gi = i; break }
    }
    if (gi < 0) return undefined;
    var ids = pageCardIds(JUMP.page, sid);
    if (!ids.length) return undefined;
    return { gi: gi, values: JUMP.values, ids: ids, name: JUMP.field };
  }

  /** **把读者跳过来的那条参数挂到 cube 头上**（D2 的第五层）：与 \`attachPins\` 同一处、同一个
      时机，理由也是同一段——收窄只有一个实现（\`allowMask\` 读 \`header.param\`），挂在表头上，
      合计 / 小计 / 迷你趋势 / 容器那几处**不用各传一次参数**就都吃得到。

      **与 \`pins\` 分开成两个函数**（而不是塞进 \`attachPins\` 里）：\`pins\` 那一段的规矩
      （「发起卡片自己跳过」）与这里那条（「只认目标页」）是**相反的**，写在一个函数里迟早有人
      把两边的判据抄串一行。挂载时机则必须一致——都排在 \`redraw\` 最前面，下面每一处归并都要
      读到这一轮的掩码。

      **每轮整体重挂（含清空）**：读者撤掉那条参数之后残留的表头会继续收窄，而屏幕上没有
      任何东西说得清为什么。清空那一半同 \`pins\`：\`= undefined\`（不是 \`delete\`）。 */
  function attachJump() {
    Object.keys(cubes).forEach(function (sid) {
      if (cubes[sid]) cubes[sid].header.param = jumpParamFor(sid);
    });
  }

  /** 发起那次跳转的卡片在哪一页 → 那一页的**名字**（跳转条上「从『概览』带过来的」那半句）。

      **认不出就回空串**，调用方据此整句不写：\`{page}\` 填不上时把那半句话摆上去，比不写更坏
      （「从『』带过来的」）。那一截是**说明**不是出口——出口是右边那颗 ✕，所以少它可以，
      少那颗键不行。

      逐页逐卡扫而不是查一张 id→页 的表：那份表今天不存在，而这条路径一次跳转只走一遍
      （只在重画时走，且 \`JUMP\` 非空才有）。 */
  function jumpFromTitle() {
    if (!JUMP) return '';
    var pgs = reportNow().pages || [];
    for (var i = 0; i < pgs.length; i += 1) {
      var cs = pgs[i].components || [];
      for (var j = 0; j < cs.length; j += 1) {
        if (cs[j].id === JUMP.from) return String(pgs[i].title || '');
      }
    }
    return '';
  }

  /** **读者压着的条件栏**（T10 的联动收窄 + D2.4 的跳转参数）：两条族都填进这一只壳
      （\`[data-narrow-bar]\`），\`redraw\` 每轮整段重写。与面包屑栏同款——宿主在工具条里、
      由生成期按「这份报表有没有当筛选器的卡片 / 配了跳转的卡片」决定出不出现
      （两个都没有就压根没这个节点）。

      **为什么它必得存在**：这两类条件都不进面包屑、也不进筛选栏，所以除了这一条，读者
      没有任何地方看得见「这几个数是被什么筛过的」——一张被筛过的卡看上去只像「数字小了些」，
      那正是本仓最贵的那类静默状态。**它同时是唯一的显式撤除出口**：收窄每枚标签就是一颗 ✕
      （再点同一格也能撤，但那要读者自己记得点过哪一格），跳转那一整条末尾那颗 ✕ 同理。

      **两族共用一栏而不是并排两条**（D2.4）：读者不该先猜「我这一下算哪一种」才能去找——
      那个猜法没有任何东西教过他。代价是两族的行**必须各自带说明**：收窄那行开头是
      \`NARROW.label\`，跳转那行开头是 \`JUMP_L.from\`（带页名）。少了任一句，那一行就退化成
      一排认不出来的标签。**函数名与 \`data-narrow-bar\` 这个名字留在 \`narrow\` 上**：它们是产物里的
      稳定钩子（CSS、无障碍、打印规则、快照断言都引它），而「这条栏现在装两族」这件事写在
      这里比写在名字里更说得清。

      **一枚标签 = 一个取值**（C3，收窄那一族）：一条收窄可以压着好几个取值（Ctrl/⌘ 点出来的），
      每个取值各是一颗独立的 ✕（\`NARROW.removeOne\`）——「把华东摘掉、华南留着」是读者
      真会想要的那一下，而整行末尾那颗 \`NARROW.clear\`（「清除全部收窄」）一次撤光**这一份源**
      压着的全部收窄。两者都在：逐条摘是常用动作，清全部是「我点乱了重来」的出口。

      **跳转那一族的 ✕ 语义不同**（要写下来免得两边抄串）：\`JUMP\` 是**一条**条件
      （一个字段 + 它现在取的值），不是一组，所以**每一枚都清整条**——\`data-jump-clear\` 只有一个
      属性、认不出「第几个取值」。取值今天也恒只有一个（\`jumpInto\` 写的就是 \`[value]\`；
      多值跳转在方案 D2.7 的不做清单里）。循环写出来是为了与收窄条同一形状，**真要做多值时
      这一处必须一起改**——那时 ✕ 该问的才是「摘哪一个」。 */
  function updateNarrowBar() {
    var bar = document.querySelector('[data-narrow-bar]');
    if (!bar) return;
    var ds = reportNow().dataSources || [];
    var html = '';
    // **跳转那一行排在最前**：它是「我从别的页跳过来时带的那一条」，读者第一眼要认的正是
    // 「这一页为什么不是原样」——而收窄那几行是他在**这一页**上自己点出来的，后一步的事。
    if (JUMP) {
      html += '<div class="nbar-row">';
      var fromTitle = jumpFromTitle();
      if (fromTitle && JUMP_L.from) {
        html += '<span class="nbar-note">' + escAttr(JUMP_L.from.replace('{page}', function () { return fromTitle })) + '</span>';
      }
      for (var q = 0; q < JUMP.values.length; q += 1) {
        var qv = JUMP.values[q];
        // 印出来的取值走 \`plainText\`（零点的时间不印）：这是一条**给人读**的标签，与收窄那一行、
        // 与面包屑同一条规则。这一处只用来拼字——跳转认的是 \`JUMP\` 自己身上那个值，不是这串文本。
        var qs = qv === null || qv === undefined ? '' : plainText(qv);
        html += '<button type="button" class="nbar-chip" data-jump-clear="1"' +
          ' aria-label="' + escAttr(JUMP_L.clear || '') +
          '" title="' + escAttr(JUMP_L.clear || '') +
          '">' + escAttr(String(JUMP.field) + COLON + qs) + ' ✕</button>';
      }
      html += '</div>';
    }
    Object.keys(PINS).forEach(function (sid) {
      var list = PINS[sid] || [];
      if (!list.length) return;
      var name = sid;
      for (var i = 0; i < ds.length; i += 1) if (ds[i].id === sid && ds[i].name) name = ds[i].name;
      html += '<div class="nbar-row">';
      if (NARROW.label) html += '<span class="nbar-note">' + escAttr(NARROW.label) + '</span>';
      html += '<span class="nbar-src">' + escAttr(name + COLON) + '</span>';
      for (var k = 0; k < list.length; k += 1) {
        var pin = list[k];
        for (var j = 0; j < pin.values.length; j += 1) {
          var v = pin.values[j];
          // \`sv\` 是**身份**（\`data-narrow-val\` 上要拿它去认那一个取值，照旧原样 \`String()\`）；
          // 按钮上印的那串字是给人读的，走 \`plainText\`——日期列上零点的时间不印，与面包屑同一条规则。
          var sv = String(v === null || v === undefined ? '' : v);
          var text = (pin.name === undefined ? '' : String(pin.name)) + COLON + plainText(v);
          // 四样身份都写进属性：撤的时候要认到**那一个取值**（同一张卡可以在两条行轴列上各压
          // 一条，而两条列的下标不同——只按卡片认会把另一条一起撤掉；同一张卡同一条列上还可能
          // 压着好几个取值——只按那一条认会把整条一起撤掉）。取值照旧按 \`String()\` 认，
          // 与 \`pinInto\` 里那处比法是同一个口径。
          html += '<button type="button" class="nbar-chip" data-narrow-src="' + escAttr(sid) +
            '" data-narrow-gi="' + pin.gi + '" data-narrow-from="' + escAttr(pin.from) +
            '" data-narrow-val="' + escAttr(sv) +
            '" aria-label="' + escAttr(NARROW.removeOne || '') +
            '" title="' + escAttr(NARROW.removeOne || '') +
            '">' + escAttr(text) + ' ✕</button>';
        }
      }
      // 整行末尾那颗：撤光这一份源的收窄。**逐行而不是逐篇**——一行就是一份源，读者看着
      // 「这一行不对」时按的那颗键不该顺手把他另一份源上压着的几条也带走。
      if (NARROW.clear) {
        html += '<button type="button" class="nbar-clear" data-narrow-clear="' + escAttr(sid) +
          '" aria-label="' + escAttr(NARROW.clear) + '" title="' + escAttr(NARROW.clear) + '">' +
          escAttr(NARROW.clear) + '</button>';
      }
      html += '</div>';
    });
    if (!html) { bar.innerHTML = ''; bar.hidden = true; return }
    bar.innerHTML = html;
    bar.hidden = false;
  }

  /** 图上的一次点击 → 要锁的那个取值。
   *
   *  **只认 series**：图例、坐标轴、色阶、缩放滑块都会发 click（雷达的图例还是拿数据项名字推出来
   *  的），不滤掉就是「点色阶条也能下钻」。\`trigger:'axis'\` 的那几族给的可能是数组，统一取头一个。
   *  逐族的「点到的那一项是第几行」：层级图认节点上盖的行号、流向族只认连线、仪表盘恒第 0 行、
   *  其余一律 \`dataIndex\`（它就是数据项序）。 */
  function chartHit(id, params) {
    var comp = COMPS[id];
    var map = MAPS[id];
    var p = Array.isArray(params) ? params[0] : params;
    if (!comp || !map || !p || p.componentType !== 'series') return undefined;
    var t = comp.chart && comp.chart.type;
    if (map.node) {
      // 层级图：节点自己盖着行号（\`hierarchyOption\`，只在会动的那两个面盖），dataIndex 对节点没意义
      if (!p.data || !p.data.sp || typeof p.data.sp.i !== 'number') return undefined;
      return map.values[p.data.sp.i];
    }
    // 流向族只认连线：一个名字常常既是别人的源又是靶，点节点「锁哪一层」没有确定答案
    if (t === 'sankey' || t === 'graph' || t === 'chord') {
      if (p.dataType !== 'edge') return undefined;
    }
    var at = t === 'gauge' ? 0 : p.dataIndex;
    return typeof at === 'number' && at >= 0 ? map.values[at] : undefined;
  }

  /** 图上那一支「整列可点」管不管这一族（D4.3）。**按实测裁的，不是照图型清单抄的**：
   *  这一卡量到的是**符号**那一类（折线／面积／散点／涟漪散点）——离数据点 **3~5px** 就点不中了
   *  （\`F:/tmp/d4-hit-tap.mjs\`，360 与 1440 两档同值，约 8px 的方盒）；而柱子的命中盒是
   *  **柱子自己**（实测上 0 / 下 54~80 / 左右 29~65px），本来就够手指。所以这里只补符号那一类：
   *  改的是**测出来坏的那一处**，柱子那几族一行不动。 */
  function bandFamilies(comp) {
    var t = comp.chart && comp.chart.type;
    return t === 'line' || t === 'area' || t === 'scatter' || t === 'effectScatter';
  }

  /** 这一根指针是不是「手指」（方案 §3.3）。**与窄屏那一档各问各的**：窄屏手机是触屏，
   *  但触屏笔记本不窄（1440px 宽、没有鼠标）——合成一条就是「触屏笔记本上版面被降级」。
   *  每次问一遍、不缓存：插上鼠标或拔掉键盘会实时改变它，而产物是长开着的一页。 */
  function coarsePointer() {
    return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  }

  /** 落点 → **那一列的下标**（粗指针那支兜底用）。返回 −1 表示「这一下不该算」。
   *
   *  判据与悬停那条 \`tooltip.trigger: 'axis'\` **同源**：类目轴上最近的那一列。折线／面积／
   *  散点那几族的悬停本来就是整档高亮、指针也是那时才变手型，所以粗指针下让**点击**跟上悬停，
   *  是让两件事对齐，不是新造一套语义。
   *
   *  **窗口下限**：类目密的时候半档比 44px 窄（\`COARSE_HIT_MIN\`），把窗口补到 44 —— 这一句
   *  就是 §3.3 那个「最小尺寸 44px」的落点。半档从**相邻两列的中心差**量出来，比问 axis 的
   *  内部 model 稳（跨 ECharts 版本不动）。
   *
   *  返回 −1 的两种：这张图**没有类目轴**（散点可以画在两根数值轴上，那时没有「列」可言），
   *  以及落点离最近那一列的中心比窗口还远 —— 即「点的是图上真正空的地方」，那一下照旧不该中。 */
  function bandAt(chart, hitX, hitY, n) {
    var o = chart.getOption && chart.getOption();
    if (!o || !n) return -1;
    var catOnY = null;
    var pairs = [[o.xAxis, false], [o.yAxis, true]];
    for (var a = 0; a < pairs.length && catOnY === null; a += 1) {
      var list = pairs[a][0];
      for (var b = 0; list && b < list.length; b += 1) {
        if (list[b] && list[b].type === 'category') { catOnY = pairs[a][1]; break }
      }
    }
    if (catOnY === null) return -1;
    var px = chart.convertFromPixel({ seriesIndex: 0 }, [hitX, hitY]);
    if (!px || !isFinite(px[0]) || !isFinite(px[1])) return -1;
    var at = Math.round(catOnY ? px[1] : px[0]);
    if (!(at >= 0) || at >= n) return -1;
    // 相邻那一列：末列没有右邻就往左取（差值的绝对值一样，量出来的半档一样宽）
    var nb = at + 1 < n ? at + 1 : at - 1;
    var i = catOnY ? 1 : 0;
    var c0 = chart.convertToPixel({ seriesIndex: 0 }, catOnY ? [0, at] : [at, 0]);
    var c1 = nb >= 0 ? chart.convertToPixel({ seriesIndex: 0 }, catOnY ? [0, nb] : [nb, 0]) : null;
    if (!c0 || !isFinite(c0[i])) return -1;
    var half = c1 && isFinite(c1[i]) ? Math.abs(c1[i] - c0[i]) / 2 : 0;
    return Math.abs(c0[i] - (catOnY ? hitY : hitX)) <= Math.max(half, COARSE_HIT_MIN / 2) ? at : -1;
  }

  /** 给图实例挂一次点击与热区反馈。**实例新建时才挂**（\`paintCharts\` 里那处钩子），随实例一起
      销毁；同一个容器上已有的实例只 resize，不会重复挂。
   *
   *  热区反馈**不写进 option**：ECharts 没有「逐项 cursor」这一档，硬塞就得逐族改数据项形状。
   *  按同一条判据在 mousemove 时改指针即可——同一个值不重复写，mousemove 是最高频的事件。 */
  function bindDrillClick(chart, id) {
    var cur = '';
    function setCur(c) { if (c !== cur) { cur = c; chart.getZr().setCursorStyle(c) } }
    /** 这一下是不是从**抽屉里**来的（§6.6 那张表的第 5 行）。
     *  **判据只能取落点**：同一张卡片在画布上点与在抽屉里点走的是表里不同的两行，
     *  而 ECharts 的事件里没有 DOM 路径可看——它挂在 canvas 上，那只容器在谁里面是可以问的。
     *  这里问一次而不是把「抽屉里那几台图」记在别处：多一个真源就多一处能对不上的地方。 */
    function fromBox() {
      var el = chart.getDom && chart.getDom();
      return !!(el && el.closest && el.closest('[data-box]'));
    }
    /** 取到值之后走的那一段——**精确那一下与粗指针那一下共用**（D4.3）。分两份就会漂：
     *  四个出口的判据、下面那面握手旗标、落点（\`fromBox()\`）三件事各写一遍，改一处漏一处。 */
    var lastRaw = null;
    function takeHit(comp, value, raw) {
      if (value === undefined) return;
      // **同一下点击只认一次**（D4.3）：图上那两条路——ECharts 自己的命中、粗指针那支整列兜底
      // ——跑在**同一个 DOM 事件**上（\`raw\` 就是它，实测同一性见 \`F:/tmp/d4-line-eat.mjs\`），
      // 而 \`selectInto\` 是 toggle ⇒ 两条路都走完 = 选中又立刻取消，屏幕上与「点了没反应」一样。
      // 判据取**事件对象本身**、不取先后顺序：ECharts 那条派发排在这一条的**后面**（实测
      // \`zr(path) → ec(...)\`），所以在这里读任何「上一拍留下的旗标」读到的都是上一拍的值
      // ——那样同一个位置会「一下没反应、再一下又好了」。**旗标只在真认下来之后置**：
      // 没热点的那一下（下面那行 early return）不算，两条路都会照常走到那一行。
      if (raw && raw === lastRaw) return;
      // 与 document 上那条委托打个招呼：这一下归我（见 \`CHART_DRILL\`）。不打招呼的话，**同一个**
      // 点击冒到那边会落进「点了抽屉外面」，把这里刚开的抽屉关掉——图上那两步（\`抽屉\` / 链尾那一下）
      // 于是永远打不开。**置旗只在真走了三个出口之一之后**（没有热点的那一下不算）。
      // **高亮那一档也算**（D1）：它不开抽屉，但同样是「这一下归我」——不置旗的话，这一下接着冒到
      // 委托末尾那一支，会顺手把读者刚标出来的高亮当成「点了空白」清掉（点一下闪一下，等于没有）。
      // **跳转那一档更要算**（D2）：它是四档里唯一**换页**的，不置旗的话那一下冒到委托末尾会
      // 把抽屉关掉、把高亮清掉——而读者只是跳了一页。
      if (!canNarrow(comp) && !canSelect(comp) && !canJump(comp) && !canDrill(comp)) return;
      lastRaw = raw;
      CHART_DRILL = true;
      hitCell(comp, value, fromBox(), addKey(raw));
    }
    /** **精确**那一下：走 ECharts 自己的命中测试（符号／柱子／扇区／节点）。粗指针那支的
     *  让路不在这里判——两条路共用的 \`takeHit\` 上那句「同一下只认一次」就是干这个的。 */
    chart.on('click', function (params) {
      var comp = COMPS[id];
      var value = comp ? chartHit(id, params) : undefined;
      // 修饰键取的是**原生事件**（C3）：ECharts 把原生那一个裹在 \`params.event.event\` 里
      // （\`params.event\` 自己是它的包装，上面挂的是 seriesIndex / dataIndex 那几个）。
      // 两级都兜一下：取不到就当没按——回到今天那条路，不会因为找不到键名而点不动。
      var raw = params.event && (params.event.event || params.event);
      takeHit(comp, value, raw);
    });
    /** ── 粗指针下图上那一支「整列可点」（D4.3）────────────────────────────────────
        手指的接触面比符号大一个量级：实测折线／面积／散点离数据点 **3~5px** 就点不中，而手指
        大约 44px（\`COARSE_HIT_MIN\`）。方案 §3.3 给的做法是**整列可点**——不是把符号画大
        （画大就改版面了，而且 44px 的圆点会糊住整条线）。所以这一支补的是**命中盒**：
        option 一个字节不改，PNG／PDF／PPTX 那三面连这段代码都摸不到（它们不挂点击）。

        **两道闸**：
        ① **同一下只认一次**——在两条路共用的 \`takeHit\` 那一句上。判据是**点击事件对象本身**，
           不是「谁先谁后」：ECharts 那条派发排在这一条的**后面**（实测 \`zr(path) → ec(...)\`），
           在这一条里读任何旗标读到的都是**上一拍**的值。
        ② **只认绘图区里那一下**（\`containPixel\`）。图例、坐标轴那一行标签、dataZoom 那根滑条
           都画在绘图区**外面**，各自有自己的点击语义（图例是开关系列、滑条是缩放），不该顺手再
           选一列；而**绘图区里**整条都是这一列的（§3.3 那句「整列可点」说的就是它）。

           这一道原来写的是「落点是不是图形元素」（\`e.target\`），**实测是错的**：zrender 的
           折线自己就可命中，手指压在**线上**时 \`e.target\` 非空——而那正是手指最自然的落点。
           \`F:/tmp/d4-band-target.mjs\` 拿 \`zr.handler.findHover\` 逐点问过：贴着线那一段
           横着几十上百像素一路返回 \`ec-polyline\`，轴标签那一行返回 \`tspan\`——都是「图形
           元素」。原样放着的症状是「贴着线的那一片点不中」（半径量出来还是 3~5px，与补丁前一模一样）。 */
    chart.getZr().on('click', function (e) {
      if (!coarsePointer()) return;
      var comp = COMPS[id];
      var map = MAPS[id];
      if (!comp || !map || !bandFamilies(comp)) return;
      // 没有 grid 的图（极坐标那几族）\`containPixel\` 恒 false，也就永远走不到下面——
      // 那几族本来也没有「列」可言（\`bandAt\` 那一句是同一件事的另一半）。
      if (!chart.containPixel || !chart.containPixel({ gridIndex: 0 }, [e.offsetX, e.offsetY])) return;
      var at = bandAt(chart, e.offsetX, e.offsetY, map.values.length);
      if (at < 0) return;
      // 值仍走 \`chartHit\` 那一支（伪造一个它认的 params）：取值判据只有那一处实现
      takeHit(comp, chartHit(id, { componentType: 'series', seriesIndex: 0, dataIndex: at, dataType: 'main' }), e.event);
    });
    chart.on('mousemove', function (params) {
      var comp = COMPS[id];
      setCur(comp && hotAt(comp, fromBox()) && chartHit(id, params) !== undefined ? 'pointer' : 'default');
    });
    chart.on('mouseout', function () { setCur('default') });
  }
  bindChartClick = bindDrillClick;

  /** 给表里每一行盖上「点它要锁的值」。
   *
   *  **绝不能从格子里那串文本反推**：行模型里的 \`cells\` 是**画出来的成品**（带千分位与数字格式），
   *  拿 \`'1,234.00'\` 去比 cube 的字典下标一个都命中不了——那种「点了没反应」看起来像没接上事件。
   *  值的来源与小计/合计同一处（\`tableRenderRows\`）：数据行锁它自己那一行的首维取值，小计行锁
   *  **它那一组**的（小计按第一个维度分组、组内连续，所以它就是紧邻在上面那几行的那同一个值）。
   *
   *  **挂在节点属性上而不是写进标记里**：\`<tr>\` 上多一个属性要改四处逐字比对的断言；而排序
   *  （Tablesort 是**搬节点**，不是重建）本来就会把行序打乱——挂在节点上反而正确：值跟着它那行走。
   *  合计行不可下钻，不给值。
   *
   *  \`slot\` 是落点（画布 \`''\` / 容器 \`DSLOT\`）：只服务指针那一句——画布上那张**冻结中的发起
   *  卡片**不给指针（\`frozenHere\`），容器里同一个组件的表照旧给。
   *
   *  **对比卡与 KPI 也走这一句**（D1.4 补）：这件事与卡片类型无关，问的始终是「读者点得着的
   *  那几个节点，各自代表原始行里的哪个取值」。分三条支线是因为**行模型不同**（表要折透视与
   *  小计，对比卡一行对一行，KPI 根本没有行），不是三份判据。 */
  function stampRows(box, comp, result, slot) {
    // 名字仍叫 \`stampRows\`：方案与前面几张卡的注释都按这个名字指过来，改名只会让读的人
    // 多找一轮（真正该说的是它的语义——「把读者点得着的节点盖上它代表的值」）。
    if (comp.type === 'compare') { stampCompareRows(box, comp, result, slot); return }
    if (comp.type === 'kpi') { stampKpiRow(box, comp, result, slot); return }
    var table = box.querySelector('table');
    if (!table || !table.tBodies[0]) return;
    /** **行模型必须与画出来的那张表同源**：列显隐与透视都在 \`cellBodyHtml\` 里面折过了
        （\`visibleTableValues\` → \`pivotValues\`，两处顺序不能换），这里拿原始 \`result\` 去算
        行就是另一份行模型。透视表上两边的行数根本对不上，\`<tr>\` 被错着位配对——点了这一行
        锁住的是**别人那一行的值**，而屏幕上一点异常都看不出来，等发现「下钻的结果不对」时
        已经没人会想到是这里。（藏列那一版早就是同一个错，只是列数还对得上时看不出来。）
        折完取 \`.values\`：没配透视时 \`pivotValues\` 原样返回入参，两条路一份口径。 */
    var values = (CELL.pivotValues(comp, CELL.visibleTableValues(comp, result), TOTALS) || {}).values || result;
    /** 行上盖哪一列的值。**先按「当前这一级」找**（2026-09-26 解耦）：下钻的起点由作者挑，
        可以不是第一个维度列——盖错列的后果是「点一行」锁的是 A 列的值、而过滤条件写的是 B 列，
        屏幕上一点异常都看不出来（数字照样出）。\`layerOf\` 给的就是当前级的维度名。
        找不到（非 cube 的产物：\`VIEWS\` 里没有这台卡）就回退到第一个维度列——那是解耦之前的
        行为，也是没有阶梯时唯一说得通的那一列。 */
    var first = -1;
    var at = layerOf(comp);
    if (at && at.name) {
      for (var k = 0; k < values.columns.length; k += 1) {
        if (values.columns[k].role === 'dimension' && values.columns[k].name === at.name) { first = k; break }
      }
    }
    if (first < 0) {
      for (var c = 0; c < values.columns.length; c += 1) {
        if (values.columns[c].role === 'dimension') { first = c; break }
      }
    }
    if (first < 0) return;
    var rows = CELL.tableRenderRows(values, comp, SUBTOTAL, TOTALS);
    var trs = table.tBodies[0].rows;
    // 整张表一个指针样式：它**只在还能往下钻（或当筛选器点）时才给**，到底了就收回——那一排行
    // 这时按下去没有反应，光标却还竖着，比不给更糟。（表头）排序那颗的指针本来就该有，两件事
    // 互不冲突。**冻结中的发起卡片也一样不给**（\`frozenHere\`）：这一屏它停在开启深度，
    // 画布上点它已经没反应了。
    table.style.cursor = hotAt(comp, !!slot) ? 'pointer' : '';
    var last = null;
    for (var i = 0, k = 0; i < rows.length && k < trs.length; i += 1) {
      var r = rows[i];
      // 合计行在 \`<tfoot>\` 里，不占 \`tBodies[0].rows\` 的位置
      if (r.kind === 'totals') continue;
      var tr = trs[k];
      k += 1;
      // 值从**折叠后那份行**里取（上面 \`values\`）：透视表的一行是折出来的，只有它才认得出
      // 自己原来是谁。\`first\` 也取自它——行轴那一列在透视后仍排在最前，所以下标是同一个。
      if (r.kind === 'data') last = (values.rows[r.index] || [])[first];
      tr.__spDrill = { v: last };
    }
  }

  /** 对比卡的那几行：一行一个 \`<tr>\`（\`compareHtml\` 就是一行一个），值取**原始行**的首维。
   *
   *  **取值点只盖在「标签那一格」上**（§22.10 G1）：它是维度取值，也就是「点一根柱子」在表格上
   *  的对应物；数值那几格点了不做事，所以光标也只给那几格。盖 \`<td>\` 而不是 \`<tr>\` 就是这件事
   *  的落地——表那张卡整行都能点（那条路在 \`stampRows\` 里，判据是 \`tr.__spDrill\`），
   *  两族各有各的读法，委托那一支也分成两支认它们。
   *  **哪一格是标签格按 column 键认**（不是写死第 0 格）：\`compareModel\` 的列是按 \`show\` 拼的，
   *  写死序号的话哪天列序变一动，盖的就是别的格。没有标签列（卡没配维度、不分组）**一个都不盖**
   *  ——那时它整张卡没有可点的东西，正是对的。
   *
   *  **按 \`ri\` 查原始行**（§22.10 G2）：作者配了排序或前 N 之后，「模型第 i 行」不再等于
   *  「原始第 i 行」，而表上第 i 个 \`<tr>\` 画的正是模型第 i 行——所以这里把模型重算一遍、读每一行
   *  的 \`ri\`。**重算一份而不是往标记里写 \`data-ri\`**：写属性等于改每一张对比卡的 HTML，而重算
   *  只落在 \`<script>\` 里（标记逐字节不变）。
   *
   *  **\`ri\` 越界就不盖**：那说明两边的行模型对不上，错位盖上去的是**别行**的值，而屏幕上一点
   *  异常都看不出来（与 \`compareHtml\` 里那条闸同款——盖的是「将来有人给模型加了过滤」那一类）。 */
  function stampCompareRows(box, comp, result, slot) {
    var table = box.querySelector('table');
    if (!table || !table.tBodies[0]) return;
    var raw = CELL.splitColumns(result);
    var first = raw.dims.length ? raw.dims[0] : -1;
    if (first < 0) return;
    /** **盖哪一列与表那一支同源**：先问当前这一级（\`layerOf\` 给的维度名——表 2026-09-26 解耦
        之后「下钻从哪一维起步」由作者挑，可以不等于第一个维度列），找不到（没有阶梯、或这张卡
        关掉了「跟随下钻路径」）再回退到第一个维度列。两处各取一列的话，读者点的那一格与真的
        锁进去的条件会错开一维——数字照样出，屏幕上一点异常都看不出来。 */
    var at = layerOf(comp);
    if (at && at.name) {
      for (var c = 0; c < raw.cols.length; c += 1) {
        if (raw.cols[c].role === 'dimension' && raw.cols[c].name === at.name) { first = c; break }
      }
    }
    var cm = CELL.compareModel(comp, result, CMP);
    var li = -1;
    for (var k = 0; k < cm.cols.length; k += 1) if (cm.cols[k].key === 'label') li = k;
    if (li < 0) return;
    // **行数对不上就一个都不盖**（与从前那条闸同款）：错位盖上去的是**别行**的值，而屏幕上一点
    // 异常都看不出来。空表那一行 \`colspan\` 的占位 \`<tr>\` 也走这一条（0 ≠ 1）。
    var rows = cm.rows;
    var trs = table.tBodies[0].rows;
    if (trs.length !== rows.length) return;
    var hot = hotAt(comp, !!slot);
    for (var i = 0; i < trs.length; i += 1) {
      var ri = rows[i].ri;
      if (ri < 0 || ri >= raw.rows.length) continue;
      var td = trs[i].cells[li];
      if (!td) continue;
      td.__spDrill = { v: raw.rows[ri][first] };
      td.style.cursor = hot ? 'pointer' : '';
    }
  }

  /** KPI 卡**没有行**：整张卡就是那一格（它只印首行的那个取值）。所以值盖在**卡片格自己**身上，
   *  委托那一支据此认它——表与对比卡走的是 \`tr\`，这张卡里根本没有 \`tr\`，那条路它一辈子走不到。
   *
   *  首维取法与 \`kpiHtml\` 认命中格那一句**同源**（同一个「第一个维度列」）。**没有维度列就没有
   *  可标的取值**：那时不盖，于是这张卡点了没反应——与它上面那个数本来就没有「哪一行的取值」
   *  可言是同一件事（单指标、无维度的汇总卡就是这一档）。 */
  function stampKpiRow(box, comp, result, slot) {
    var raw = CELL.splitColumns(result);
    var first = raw.dims.length ? raw.dims[0] : -1;
    if (first < 0 || !raw.rows.length) return;
    box.__spDrill = { v: raw.rows[0][first] };
    box.style.cursor = hotAt(comp, !!slot) ? 'pointer' : '';
  }

  /** 用当前选择把每张卡片重画一遍。**只换卡片正文**：页名、栅格位、文本块都不随筛选动，
   *  整段重建正文等于连挂在它上面的东西一起抹了。
   *
   *  查表查不到这一格的源 → **跳过**：那说明这份源没能物化（dataSources[].frozen），它的卡片
   *  退回预印快照、本来就不该随筛选变。跳过正是「不随筛选变化」的落地方式，不是漏了一种情况。 */
  /** 一次重画花掉多少才算「慢」：这就是方案 §9 判据 4 的那个数（点一次下钻 redraw 完成 < 200ms）。
   *
   *  **量出来的，不是按行数猜的**：cube 的 grain 行数只是成本的一个因子（还有卡片数、阶梯深度、
   *  表要不要算小计与合计），而同一份产物在不同机器上差得也远——写死一个行数门槛，快机器上误报、
   *  慢机器上漏报。首屏那次重画（解码之后紧接着跑的那一次）跑完就把它定下来，所以读者点第一下
   *  之前这句话已经在栏上了。
   *
   *  **慢的那一下本身还是等不到这句话**：重画是同步的，没法在自己跑到一半时再画一句。它只让
   *  后面那一下开始挂着——所以能事先说的那一次（首屏）才是最要紧的那次。
   *
   *  阈值是**整次重画**而不是逐台卡片：读者等的是整篇重画完（每一台卡片都要重算重画），
   *  而柱图那部分的耗时是画上去的，逐台量只能量到归并那一小半。 */
  var SLOW_MS = 200;
  var SLOW = false;

  /** 一张卡片的**正文**：\`redraw\` 逐卡循环里的那一段，抽出来给**两个落点**共用（§6.5）。
      画布与抽屉里的成员块渲染的是**同一段代码**——另写一份「抽屉版渲染」正是「两处实现各自
      漂移」的起点（旧方案 §3 的纪律）。

      \`slot\` 是落点后缀（画布 \`''\` / 抽屉 \`DSLOT\`）：**凡是按组件 id 索引的地方都加它**
      （DOM 选择器、charts / options / MAPS / COMPS 四张表）。**卡片定义与视图不带后缀**：
      cube 表头按组件 id 组织、VIEWS / PATH 也按组件 id 查，两个落点共用同一份数据。

      \`drill\` 由调用方算好**从外面进来**——那是两个落点**唯一**的差别：画布那份可能被 \`frozen\`
      截断（发起卡片停在开启深度），抽屉那份一律真实深度。于是收窄口径（allowMask）、合计与
      小计那两条判据天然只有一份实现：判据 12 那句「成员的值与把它放到画布上算出来的一致」
      就是这一句的直接结果。

      \`sel\` 与 \`drill\` 同源：都从 \`contextOf\` 来（§5.4 的口径只有那一处实现），\`filters: false\`
      的卡片收到的是空选择。**不在这里再判一次 \`drillParams\`**——两处各判一次就是口径分叉。

      \`pick\`（D1）是那第四个入参：读者此刻标着的那一格（\`undefined\` = 这一格不标）。
      **它只往画法那两处递**（\`chartOption\` 的 items 样式、\`cellBodyHtml\` 的 \`data-pick\`），
      **一个字节都不进上面那几处归并**——红线见 \`PICK\` 那段。
      （图那一处 D1.3 已接上；表 / KPI / 对比卡那一处见 D1.4。） */
  function paintCard(comp, sid, slot, view, drill, sel, pick) {
    var cube = cubes[sid];
    if (!cube) return;
    var key = comp.id + slot;
    /** 读者拨的**指标门槛**（§22.5）并进视图再归并——**只在这一处**（主归并）。下面那四个
        派生量（合计 / 小计 / 迷你趋势 / 透视列合计 / 占比）一律拿**原来的 header**，
        也就是「相对全量」：一张开了占比的指标卡，分母被读者那道门槛动过就不再是占比了。
        没有门槛时 \`withMeasureFilters\` 原样回传那个对象（不拷贝）。 */
    var rows = reduceComponent(withMeasureFilters(cube.header, comp.id, MFILTERS[sid], sel), cube.cols, comp.id, sel, drill);
    var cols = cubeColumns(view, drill);
    /** 合计：**与首屏同一条判据**（标了 totals 才画）。没有这一段的话，拨一下筛选器合计行
        就没了——首屏那份正文是生成期按同一条判据画好的。维度/度量够不够由 cubeTotalsFor
        自己判（与查库那条路的 totalsSpecOf 同一条），这里不重复一遍免得两边漂。 */
    var totals = undefined;
    /** 判据里那句「表上有列轴就不算平面表」与 \`wantsTotals\` 逐字同源：透视表上这颗开关的另一副
        形状是下面那组「列合计」，两条一起算等于白算一次（况且 \`pivotValues\` 折的时候本来就会
        把平面表那份 \`totals\` 摘掉）。 */
    if (comp.totals === true && comp.type === 'table' && !(comp.table && comp.table.pivot)) {
      totals = cubeTotalsFor(reduceComponent, cube.header, cube.cols, comp.id, sel, drill);
    }
    /** 分组小计：与首屏同一条判据（标了 subtotals 才画），维度够不够由 cubeSubtotalsFor 自己判。 */
    var subtotals = undefined;
    if (comp.subtotals === true && comp.type === 'table') {
      subtotals = cubeSubtotalsFor(reduceComponent, cube.header, cube.cols, comp.id, sel, drill);
    }
    /** 迷你趋势（T9）：**与首屏同一条判据**（配了 spark 才画），是第三次归并、不是第三条查询。
        不在这儿补这一句的话，拨一下筛选器那条小折线就没了——首屏那份正文是生成期画好的。 */
    var spark = undefined;
    if (comp.type === 'kpi' && comp.spark && comp.spark.dimension) {
      spark = sparkSeries(reduceComponent, cube.header, cube.cols, comp.id, sel, drill);
    }
    /** 占比（G4）：**与首屏同一条判据**（标了 kpiStyle.share 才画），是第四次归并、不是第四条
        查询——它要的分母与上面那条合计是同一个「清空维度取一行」，只是这张卡读 result.share。
        不在这儿补这一句的话，拨一下筛选器那行占比就没了（首屏那份正文是生成期画好的）。
        维度够不够由 cubeTotalsFor 自己判（与查库那条路的 totalsSpecOf 同一条），这里不重复。 */
    var share = undefined;
    if (comp.type === 'kpi' && comp.kpiStyle && comp.kpiStyle.share === true) {
      share = cubeTotalsFor(reduceComponent, cube.header, cube.cols, comp.id, sel, drill);
    }
    /** 透视列合计（§22.2）：**与首屏同一条判据**（标了 totals 且这张表有列轴），是又一次归并。
        轴那一对在外面切（同 \`report-actions\` 那一处），传进去的是**行轴**那几维——函数自己
        只负责把列轴那一维摘掉。不在这儿补这一句的话，拨一下筛选器最右那一组合计就没了
        ——首屏那份正文是生成期按同一条判据画好的。 */
    var pivotTotals = undefined;
    if (comp.totals === true && comp.type === 'table' && comp.table && comp.table.pivot) {
      pivotTotals = cubePivotTotalsFor(reduceComponent, cube.header, cube.cols, comp.id, { dimNames: cubeDimNames(view, drill), dims: cubeDimGrain(view, drill) }, comp.table.pivot, sel, drill);
    }
    var result = { ok: true, columns: cols, rows: rows, rowCount: rows.length, totals: totals, subtotals: subtotals, spark: spark, share: share, pivotTotals: pivotTotals };
    if (comp.type === 'chart') {
      // 语言取 L.locale（就是筛选栏自绘日历用的那个）：这一段只在这份产物**带筛选栏**时
      // 才存在，而静态首屏那份 option 是生成期用 opts.lang 算好的——两处同一个值，
      // 拨一下筛选不会把日历的星期名换成另一种语言。（这段是内联出去的 JS 源码，注释里别出现反引号）
      // \`{ drill: true }\` 与 \`reportCharts\` 那一份同一个口径：会动的面上层级图的节点带行号。
      // \`pick\` 只在这一条路上传（D1.3）：PNG/PDF/PPTX 那几面不传，输出与从前逐字节相同。
      options[key] = withHoverFmt(CELL.chartOption(${renderCompExpr(opt)}, result, THEME, L.locale, { drill: true, pick: pick${opt.legendAlign ? ', legendAlign: LEGEND_ALIGN' : ''} }), comp, CELL.numberText, tipStyleOf(THEME));
      // 小表认的就是**这一份** result 的列与行（日历那一族的投影也在里面），所以在这儿填。
      MAPS[key] = chartDrillMap(comp, cols, rows);
      // 图本身由 \`paintCharts\` 建/改实例：它按 \`[data-chart="键"]\` 找容器，于是抽屉那个落点
      // （\`data-chart="成员id@box"\`）**不需要任何新代码**就跟着走同一条路。
      if (charts[key]) charts[key].setOption(options[key], true);
      return;
    }
    // 图表 + 明细表（2026-10-13）：**两半都要**——图那半与图表卡走同一条路（option 存进
    // options 表、图实例由 paintCharts 按 [data-chart] 建），表那半与表格卡走同一条路
    // （paintInto 换正文）。两边都不做的话症状不一样：只漏图那半是「拨一下筛选，图停在原地
    // 而表变了」，只漏表那半是反的。
    if (comp.type === 'chart_table') {
      options[key] = withHoverFmt(CELL.chartOption(${renderCompExpr(opt)}, result, THEME, L.locale, { drill: true, pick: pick }), comp, CELL.numberText, tipStyleOf(THEME));
      MAPS[key] = chartDrillMap(comp, cols, rows);
      paintInto(comp, slot, result, !!view.drill, pick);
      return;
    }
    // 版式件（divider / heading / spacer）不取数、也没有视图，本来就到不了这里；
    // 显式列出来是为了让「哪几种会被重画」这一句在一处读完。
    if (comp.type !== 'table' && comp.type !== 'kpi' && comp.type !== 'compare'
      && comp.type !== 'progress' && comp.type !== 'rank' && comp.type !== 'metric_group') return;
    paintInto(comp, slot, result, !!view.drill, pick);
  }

  /** 把一份 \`result\` 画进那一格（选择器是 \`data-cell="id+slot"\`）。**两个落点共用**（画布 / 抽屉），
      从 §22.4 起还**两族卡片共用**：cube 归并出来的那份走 \`paintCard\`、明细那份（嵌进快照里的行）
      走 \`paintDetail\`。这两处各写一遍 DOM 这一段的话，明细卡会漏掉角标保护与行上那几个值
      ——而漏掉的症状是「点了没反应」，最难认的一种。

      \`drillable\` 由调用方给、不在这里读视图：明细卡**没有视图**（明细不进 cube），就地读
      \`view.drill\` 等于给明细加一个它不存在的判据。 */
  function paintInto(comp, slot, result, drillable, pick) {
    var key = comp.id + slot;
    var el = document.querySelector('[data-cell="' + key + '"]');
    if (!el) return;
    // 角标（「不随筛选变化」/「未包含下钻数据」）是生成期挂在这一格**正文之外**的第一个子节点，
    // 而下面那一句换的是整格的 innerHTML——不先摘下来就会连它一起抹掉。抹掉的时机偏偏是
    // 读者一进页面（cube 解完那次重画），而那句话正是用来解释「这台为什么点了没反应」的：
    // 丢了它，读者手上只剩「点了没反应」。（源没物化那一支在这里会 continue，所以从前
    // 只在「阶梯没物化出来」这一支上露出来。）
    var tag = el.firstElementChild;
    if (tag && !tag.classList.contains('cfrozen')) tag = null;
    el.innerHTML = CELL.cellBodyHtml(${renderCompExpr(opt)}, result, EMPTY, NO_MATCH, THEME, true, TOTALS, SUBTOTAL, CMP,
      SEARCH, SEARCH_NONE, pick, L.rowsTotal, L.pageSize, slot);
    if (tag) el.insertBefore(tag, el.firstChild);
    // 行上的值：**下钻**要它，**当筛选器**也要它（T10），**高亮**更要它（D1），**跳转**同样要它（D2）。
    // 后三者的判据与阶梯无关——一张没有阶梯的表照样能当筛选器 / 能高亮 / 能跳走，漏了这一句
    // 它的行就一个值都没盖，症状是「点了没反应」。
    if (comp.type === 'table' && (drillable || canNarrow(comp) || canSelect(comp) || canJump(comp))) stampRows(el, comp, result, slot);
    /** **对比卡四档全开**（§22.10 G1）：可点的取值点那天起也盖在它身上。四档与表同款——
        阶梯那一档（\`canDrill\`）与另外三档（当筛选器 / 高亮 / 跳转）各管一种点法。
        **KPI 仍旧只认 \`select\` 这一档**：它没有行，取值点盖的是整张卡自己那一格，
        点它收窄等于把整份源锁成一个值（sidecar 那条形状校验也是这么挡的）。
        三支分开写而不是并成一句：三族的**行模型**不一样（表要折透视与小计、对比卡一行对一行、
        KPI 根本没有行），见 \`stampRows\` 那三支。 */
    else if (comp.type === 'compare' && (canDrill(comp) || canNarrow(comp) || canSelect(comp) || canJump(comp))) stampRows(el, comp, result, slot);
    else if (comp.type === 'kpi' && canSelect(comp)) stampRows(el, comp, result, slot);
  }

  /* ---- 明细卡（§22.4）：cube 里没有它，那几行是导出时嵌进快照的 ---- */

  /** 明细卡**这一帧**的正文。明细不进 cube，所以归并那几样（合计 / 小计 / 迷你趋势 / 下钻 /
      高亮）在这里一样都没有——它也没有视图可依。**那几档也就自然都关着**：\`canNarrow\` /
      \`canSelect\` / \`canJump\` 三条判据里都有 \`!!VIEWS[comp.id]\`，明细卡一个视图都没有，
      于是 \`paintInto\` 不会给它盖行上的值——与今天逐字相同，这一次没有顺手开出新的可点面。 */
  function paintDetail(comp, slot, sel) {
    var res = ((window.__REPORT_SNAPSHOT__ || {}).values || {})[comp.id];
    // 快照里没有这一格（取数失败置了 undefined、或老产物）：一格都不动，生成期那份正文还在
    if (!res || !res.ok || !res.rows) return;
    // 哪几行该留下由 \`detailRows\` 判（§22.4 的三条边界都在那儿：字段不在列里、不是收窄、快照截断）
    var rows = detailRows(res, reportNow().filters, sel, BAKED);
    // 一条都吃不了 → **整格不动**：重画一次只是把同一批行重新排一遍，顺手还会清掉读者在这张表上
    // 排的序与翻到的页。这也是「作者没配筛选器时明细卡与从前逐字相同」的落点。
    if (!rows) return;
    paintInto(comp, slot, { ok: true, columns: res.columns, rows: rows, rowCount: rows.length }, false, undefined);
  }

  function redraw() {
    var td0 = performance.now();
    // **联动收窄挂到表头上**（T10）：见 \`attachPins\`。放在**最前面**——下面每一处归并（正文、
    // 合计、小计、迷你趋势、容器）都要读到这一轮的掩码，晚一步挂就是「这一帧按上一条收窄画」。
    // 跳转参数（D2）紧随其后：同一个理由、同一个时机（见 \`attachJump\`）。
    attachPins();
    attachJump();
    /** **抹掉表当前页的记号**（D1.4）：这一篇重画是「行集换了」的那一类（筛选、下钻、换主题、
        清收窄），表照旧回第一页——第 3 页早已不是读者看着的那几行（同 \`initTables\` 里那条）。
        **高亮那条重画路不走这里**（\`repaintPick\` 直接调 \`paintCard\`），记号于是活过那一次重画，
        读者点一格、旁边那张表停在第几页还是第几页。 */
    Array.prototype.forEach.call(document.querySelectorAll('[data-cell]'), function (el) { delete el.__spPage; });
    // 读者此刻看的那一屏：**算出来的**（§4.3.1 的箱链 + 当前路径）。于是所有入口（点击、面包屑、
    // 清除、Esc、关闭键）都只管改 \`PATH\` / \`BOXCHAIN\` / \`BOXSRC\`，开合统一在这里落地。
    var bx = boxNow();
    var report = reportNow();
    var pages = report.pages || [];
    /** 成员集合：**先摘出来**。它是纯配置（那一屏的下标 + BOX_STEPS），与上面那一趟循环
        无关——放在这里只是给 \`paintBox\` 省一次重算。 */
    var memberIds = bx ? boxMembers(bx) : null;
    for (var p = 0; p < pages.length; p += 1) {
      var comps = pages[p].components || [];
      for (var i = 0; i < comps.length; i += 1) {
        var comp = comps[i];
        // 筛选器格子**整格跳过**：它不是数据卡片，重建这一格的 innerHTML 就是拿读者正在拨的那排
        // 控件换掉（浮层会失去宿主、控件上刚拨开的状态会丢）。它本来也不随筛选变化——它*就是*筛选器。
        if (comp.type === 'filter') continue;
        var sid = sourceOf(comp, report);
        /** 发起卡片**停在开启深度**（§1.2）：抽屉开着时，被点的那张卡片按「打开那一刻的路径长」
            渲染——**这是个定值，不是「路径长 − 1」每帧重算**。在抽屉里再往下点两级，主画布那张
            一动不动；换成每帧重算的话，它会跟着抽屉一路往下换维度，而读者点进来时看的那张图
            已经不在了。
            \`steps\` 也跟着截成**同一段前缀**：收窄只由前缀决定（与 \`allowMask\` 的 \`upto\` 等价），
            于是这里不需要第二个参数、也不可能出现「深度冻住了但收窄没冻住」。
            **只冻**在栈上开着箱的那张卡（\`frozenAt\`，同一张卡开着几层就取最高的那次）：同源别的
            卡片照旧按真实深度跟随。 */
        var frozen = frozenAt(comp);
        // 文本块**排在 cube 判据之前**（§5.3）：它不取数、cube 表头里也没有它的视图，摆在下面那串
        // \`continue\` 之后就永远轮不到它——而画布上的 \`{点击值}\` 要跟着下钻变，走的就是这一句。
        // **它也要登记 COMPS/SIDS**：容器里那份文本块由 \`fillCard\` 认这两张表（\`VIEWS\` 不需要）。
        if (comp.type === 'text') {
          COMPS[comp.id] = comp;
          SIDS[comp.id] = sid;
          paintText(comp, pages[p].id, sid, '');
          continue;
        }
        // 明细卡**排在 cube 判据之前**（§22.4）：明细不进 cube（\`report_cube._is_detail\`），
        // 摆在下面那串 continue 之后就永远轮不到它——而它正是这一条要动的唯一一族卡片。
        // \`sel\` 与别的卡同一处算：\`drillParams.filters === false\` 的明细卡收到空选择，
        // 于是它一条筛选都不吃（与 §5.4 那张表逐字相同，不新增判据）。
        if (DETAILS.indexOf(comp.id) >= 0) {
          paintDetail(comp, '', contextOf(comp, sid, -1).sel);
          continue;
        }
        var cube = cubes[sid];
        if (!cube) continue;
        var view = cube.header.components[comp.id];
        if (!view) continue;
        // 点击是**异步**发生的（图上的事件、表上的代理），到那时这里算好的一切得还在手上：
        // 卡片定义、它那份源、解出来的视图、以及图上那张「数据项序 → 原值」的小表。
        COMPS[comp.id] = comp;
        SIDS[comp.id] = sid;
        VIEWS[comp.id] = view;
        /** 归并与下钻那两个入参**只有一处算法**（\`contextOf\`，§5.4）：逐卡口径、冻结深度、
            路径截断都在那里落地；这里只负责把结果递给 \`paintCard\`。 */
        var cx = contextOf(comp, sid, frozen);
        // 画布这个落点（\`''\`）：正文整段交给 \`paintCard\`——抽屉里那几块走的是同一个函数。
        paintCard(comp, sid, '', view, cx.drill, cx.sel, cx.pick);
      }
    }
    updateDrillBar();
    updateNarrowBar();
    // 换过的表格要重挂排序与分页；图按新 option 重画（隐藏页的那几张等它露出来再补）
    initTables();
    // 冻结列／表内搜索／列宽把手也是**长在 DOM 上**的（重画换的是整格 innerHTML），一起重挂
    initExtras();
    paintCharts();
    // 一次过了线就一直算慢：这一句不是「现在这一下慢了」，是「这份产物点一下要等」，
    // 后面偶尔一次快回来并不改变读者的预期——并且它挂在栏上，来回闪比一直挂着更烦人
    if (performance.now() - td0 > SLOW_MS) SLOW = true;
    // 抽屉内容**排在预算之外**（§6.4）：容器里那几格是下一帧才画的（\`RAF\`），而上面那 200ms
    // 说的是「点一下主画布多久回来」——把容器算进去，那句话就从「路况」变成「拖累」。
    paintBox(bx, memberIds);
  }

  /** 抽屉里那一块**小标题**（§4）。认不出就**不画**（不是画一个 \`undefined\`）：新产物里被
      \`members\` 引用到的组件总是齐的，这一支是防御——读到的 payload 比 runtime 老。 */
  function blockTitle(id) {
    var t = TITLES[id];
    return t ? '<div class="sbox-block-title">' + escAttr(t) + '</div>' : '';
  }

  /** 抽屉的**壳**（§6.5：打开分两拍，这是第一拍）。
      它只做便宜的事：头、面包屑、每块的小标题与**空落点**。内容（卡片正文）留给 \`fillBox\`
      —— 一次造 6 个 ECharts 实例是几十到几百毫秒的量级（6 个成员的真产物实测：
      冷启动 93ms / 热态 53ms 以内），而「抽屉立刻出来了」是读者看得见的那一下，两者必须分开。

      **落点在壳里就已经在了**（\`data-cell="id@box"\`，图还多一只 \`data-chart\`）：这样第二拍
      只是往已经排好版的格子里填内容，不会因为「先填内容再加标题」把高度抖一下。 */
  function shellHtml(bx, ids) {
    var path = PATH[bx.src] || [];
    var view = boxView(bx);
    /** 头那句（§4）：有视图时是**视图页的页名**（容器里那一屏就是这一页，页名最认得出；
        不新烘字段，页对象从 \`reportNow().pages\` 现查，\`boxView\`），没有视图时是
        **发起卡片自己的小标题**（认人比分类有用）。 */
    var head = view ? view.title || '' : TITLES[bx.compId];
    // 视图页没写页名（校验不强制）时才退回发起卡片的小标题；再认不出就空着——**不编一个词**：
    // 从前这里兜底的是「明细」，而明细已经不是这个产品里的任何东西了（2026-09-23）。
    if (!head) head = (view && TITLES[bx.compId]) || '';
    var html = '<div class="sbox-head"><span class="sbox-title" id="sp-box-title">' + escAttr(head) +
      '</span><button type="button" class="sbox-x" data-box-act="close" title="' + escAttr(DRILL.close || '') +
      '" aria-label="' + escAttr(DRILL.close || '') + '">✕</button></div><div class="sbox-body">';
    // 「现在是哪一格」：路径**全长**（容器里那一屏恒按真实深度，§6.2 那条 \`upto\` 只服务发起卡片）
    // **这一行就是容器内部的面包屑**：可点，头一格是首页（深度 0 = 退回未下钻）。容器里再开容器
    // 是**可以的**（§4.3.1：逐级进 / 逐级出），所以这一行说的是**读者从头走到现在**的整条路，
    // 点哪一节都回到那一层——退回去之后上面那一屏自己就浮出来了（\`boxNow\` 从箱链现算）。
    var crumbs = '<button type="button" class="dbar-crumb dbar-home" data-drill-src="' + escAttr(bx.src) +
      '" data-drill-depth="0">' + escAttr(DRILL.home || '') + '</button>';
    for (var k = 0; k < path.length; k += 1) {
      var v = path[k].value;
      var text = path[k].dimension + COLON + (v === null || v === undefined ? '' : plainText(v));
      crumbs += '<span class="dbar-sep">' + SEP + '</span>';
      crumbs += k === path.length - 1
        ? '<span class="dbar-crumb" aria-current="true">' + escAttr(text) + '</span>'
        : '<button type="button" class="dbar-crumb" data-drill-src="' + escAttr(bx.src) +
          '" data-drill-depth="' + (k + 1) + '">' + escAttr(text) + '</button>';
    }
    html += '<div class="sbox-crumbs">' + crumbs + '</div>';
    // 视图那一支（§6.1）：壳是**生成期**按 12 栅格排好的（与画布同一段渲染器），这里只是把它
    // 从 \`<template>\` 里取出来——运行时那条路不认识栅格，另写一份就是「两处实现各自漂移」。
    // 取不到时（老产物、手改过的文档）**不画空壳**：那一支退回下面的成员块。
    if (view) {
      var markup = viewShell(view.id);
      if (markup) return html + '<div class="sbox-view">' + markup + '</div></div>';
    }
    for (var i = 0; i < ids.length; i += 1) {
      var one = COMPS[ids[i]];
      html += '<div class="sbox-block">' + blockTitle(ids[i]) +
        '<div class="sbox-cell" data-cell="' + escAttr(ids[i] + DSLOT) + '">';
      // 图那一支：容器在壳里就造好（\`paintCharts\` 按 \`[data-chart]\` 找它，尺寸由 CSS 给——
      // 产物里那张图的高度是生成期按卡片行高算的，抽屉这块格子不是栅格，算出来没有意义）
      if (one && one.type === 'chart') {
        html += '<div class="chart sbox-chart" data-chart="' + escAttr(ids[i] + DSLOT) + '"></div>';
      }
      html += '</div></div>';
    }
    return html + '</div>';
  }

  /** 把容器里**一格**的正文填进去（§6.2）。两个落点共用这一句：

      - **成员块**（老 \`members\` 那条路）：\`id\` 就是成员自己；
      - **视图**：\`id\` 是视图页里的某个组件——它在画布上**不存在**，格子是 \`<id>@box\`。

      \`id\` 一律是**不带后缀**的组件 id，落点由 \`slot\` 给（两个落点今天都是 \`DSLOT\`，但这一位
      留着是因为四张表与 DOM 选择器全按「id + 后缀」索引——把后缀写进参数，下一处落点加进来时
      就不必再来改这一句）。

      **认不出的那一格**（那一页被删了、或那一份源没物化）：**壳照旧留着**（小标题与空格子），
      留一个空格子比整块消失更容易被当成「这一块没数据」而不是「布局塌了」。 */
  function fillCard(id, slot) {
    var m = COMPS[id];
    var sid = SIDS[id];
    if (!m || sid === undefined) return;
    // 点击那一侧认的是**带后缀的键**：图走 \`chartHit\` / \`bindDrillClick\`（\`COMPS[id]\`），
    // 表走委托里那支（\`[data-cell]\` 的取值 → \`COMPS[键]\`）。不带后缀的话，画布上同一个组件
    // 会把抽屉这份顶掉——两个落点共用一张表，键就必须分得开。
    COMPS[id + slot] = m;
    /** 文本块**没有视图**（它不取数，cube 表头里也没有它的视图），所以它排在 \`VIEWS\` 那道判据
        之前——与画布那一支同一个次序（\`redraw\` 里那段注释就是这条）。视图页里放一条横幅是很
        自然的写法，而它上面照样可能有 \`{点击值}\`：容器里那份也得跟着钻，而壳里那一份
        （生成期画的）四个读者字段恒是空串。 */
    if (m.type === 'text') {
      paintText(m, pageIdOf(id), sid, slot);
      return;
    }
    /** 明细卡**同理排在 VIEWS 那道判据之前**（§22.4）：cube 里没有它的视图，摆在后面就永远
        轮不到它。容器里放一张明细表是很自然的写法（一张汇总 + 一张原始行），漏了这一支的话，
        抽屉里那张明细会停在**生成期**那份正文上——连读者进抽屉之前拨过的筛选都跟不上。 */
    if (DETAILS.indexOf(id) >= 0) {
      paintDetail(m, slot, contextOf(m, sid, -1).sel);
      return;
    }
    var v = VIEWS[id];
    if (!v) return;
    // \`frozen\` 恒 \`-1\`（不冻）：容器里那些卡片**一律真实深度**（§6.5），冻结只服务画布上的
    // 发起卡片。口径那一层（\`drillParams\`）不在这里重判——它就在 \`contextOf\` 里，与画布同一句。
    var cx = contextOf(m, sid, -1);
    paintCard(m, sid, slot, v, cx.drill, cx.sel, cx.pick);
  }

  /** 第二拍：把成员的正文填进去，然后重建这一趟需要的东西。

      **成员一律真实深度**（§6.5）：它们就是跟随者，与画布上别的卡片同款——所以 \`drill\` 的算法
      与画布那一支逐字相同，只是**没有 \`frozen\` 那一步**（冻结只服务发起卡片，见 §1.2）。
      **视图那一支同理**（§6.2）：视图里的卡片也是跟随者，口径那一层（\`drillParams\`）由
      \`paintCard\` 的入参算，不新开第二条渲染路径。 */
  function fillBox(bx, ids) {
    var view = boxView(bx);
    if (view) {
      var comps = view.components || [];
      for (var j = 0; j < comps.length; j += 1) fillCard(comps[j].id, DSLOT);
    } else {
      for (var i = 0; i < ids.length; i += 1) fillCard(ids[i], DSLOT);
    }
    // 图与表都由**同一处**建：\`paintCharts\` 认 \`options\` 里的键去找容器，抽屉那几个键
    // （\`id@box\`）就在里面；\`initTables\` 只认 \`table[data-sortable]\`，\`__spInit\` 保证不重复挂。
    paintCharts();
    initTables();
    initExtras();
  }

  /** 抽屉那一批 DOM 与实例的**撤场**：图实例 \`dispose\`、元素上的 ResizeObserver 摘掉、
      四张表里带后缀的键删掉。**只在关与重开时调**——它是「不留第二个真源」的另一半：
      留着的话，反复开关会按 6 个实例一次地累积（§6.5 末段），而且下次打开会撞上同名旧实例。
      **开抽屉时也走这一句**（在 \`fillBox\` 之前）。 */
  function dropSlot(shell) {
    Array.prototype.forEach.call(shell.querySelectorAll('[data-chart]'), function (el) {
      if (el.__spRo) { el.__spRo.disconnect(); el.__spRo = null; }
    });
    function purge(t) {
      Object.keys(t).forEach(function (k) {
        if (k.slice(-DSLOT.length) !== DSLOT) return;
        if (t === charts) drop(k);
        else delete t[k];
      });
    }
    purge(options); purge(charts); purge(MAPS); purge(COMPS);
  }

  /** 抽屉：**唯一**写那棵 DOM 的地方（§6.6「开合只走重画」）。
      开 → 清上一轮 → 出壳（同步，便宜）→ 下一帧填内容；关 → 撤场。
      **两拍之间只隔一帧**（\`requestAnimationFrame\`）：读者看到的是「抽屉立刻出来了」，
      而不是一次造 6 个实例那几十到几百毫秒的白屏（§6.5 / 判据 10b；实测数见 \`shellHtml\` 那段）。
      重画期间重复调用是常态（点一下 = 一次 redraw），所以每一拍都认一个**序号**：
      排队的那一拍回来时若已经不是最新那一轮（\`seq\` 对不上），它什么都不做。 */
  /** 主文档那一根滚动条：**开壳时冻住、壳退干净了再放回**（§4.2「一次只有一根滚动条」）。
      量宽必须在**挂类之前**——挂上之后视口就不让那一条了，量出来恒是 0，补白会被当成「不需要」清掉。
      放回不放这儿：壳这会儿还在屏幕上滑，视口一窄 15px，那只 fixed 的抽屉会跟着往左跳一下，
      所以放回的时机与清内容同一处（\`BOX_ANIM_MS\` 之后）。 */
  function lockScroll(on) {
    var root = document.documentElement;
    if (on) {
      if (root.classList.contains('sbox-lock')) return;
      var sbw = window.innerWidth - root.clientWidth;
      if (sbw > 0) root.style.setProperty('--sp-sbw', sbw + 'px');
      else root.style.removeProperty('--sp-sbw');
      root.classList.add('sbox-lock');
    } else {
      root.classList.remove('sbox-lock');
      root.style.removeProperty('--sp-sbw');
    }
  }

  function paintBox(bx, memberIds) {
    var shell = document.querySelector('[data-box]');
    if (!shell) return;
    var mask = document.querySelector('[data-box-mask]');
    if (!bx) {
      // 关掉就把内容**整段清掉**：一张两万行的表留在 DOM 里，白占内存，而再打开时反正要重算。
      // 但清的**时机**要等退场动画走完（\`BOX_ANIM_MS\`）：壳这会儿还在屏幕上滑出去，
      // 先清就是一只空壳在滑。迟到的这一下自己认门——这期间若又开了（\`hidden\` 已经假），
      // 作废，交给下一次 \`paintBox\` 开头那句 \`dropSlot\`（它本来就先撤再建，漏不了）。
      if (!shell.hidden) {
        shell.hidden = true;
        var dying = shell;
        setTimeout(function () {
          if (!dying.hidden) return;
          dropSlot(dying);
          dying.innerHTML = '';
          // 壳整个退出屏幕之后才把主文档那一根放回来（理由见 lockScroll）
          lockScroll(false);
        }, BOX_ANIM_MS);
      } else {
        lockScroll(false);
      }
      if (mask) mask.hidden = true;
      return;
    }
    var cube = cubes[bx.src];
    // cube 还没解出来 / 这张卡片没有视图：这一刻什么都不画，也不动状态——下一次重画照样会来
    // （\`drillInto\` 走的是 \`layerOf\`，那已经要求视图在手，所以这一支是防御，不是路径）
    if (!cube || !VIEWS[bx.compId]) return;
    // 这一趟走哪一只壳（§4.2）：坏值一律当 \`'box'\`——几何错了总比不画好
    var kind = bx.kind === 'modal' ? 'modal' : bx.kind === 'page' ? 'page' : 'box';
    // 「早就开着」= 壳还在、档位也没换。只有**从关到开**那一下才把焦点交给壳（\`tabindex="-1"\`）：
    // 重画是常态（点一下 = 一次 redraw），每次都抢焦点会把读者刚点的那颗键和他的滚动位置一起弹掉。
    // **换箱（§4.3.1）也走这一支**：壳还在、档位可能也没换，于是不抢焦点——读者在弹窗里点开
    // 下一层时，屏幕是「内容换了」，不是「又弹了一个窗」。
    var opened = shell.hidden || shell.getAttribute('data-kind') !== kind;
    var ids = memberIds || boxMembers(bx);
    BOX_SEQ += 1;
    // 上一轮那一批先撤掉：这一轮要重建同一批键（后缀是确定性的），不撤就是「旧实例还挂在
    // 已经不在文档里的容器上」——paintCharts 那处 drop 只认容器不匹配的那一半
    dropSlot(shell);
    shell.innerHTML = shellHtml(bx, ids);
    // 壳**在露面之前**就带上这一趟的 \`kind\`（§4.2）：三种壳的几何由 CSS 按它分流，
    // 晚一帧就是「先在右边闪一下再跳回中间」。缺省 \`'box'\` 是兜底（老产物那条路用不上它）。
    shell.setAttribute('data-kind', kind);
    // 主文档冻在壳露面**之前**（同一帧里，所以看不出一前一后）：一次只有一根滚动条
    lockScroll(true);
    shell.hidden = false;
    // 遮罩（§5）：三种壳共用一块，**页面壳不铺**——它自己就是全屏，后面没有可点的东西。
    // 滚轮与触摸在遮罩上要**拦下**：它盖住的正是底下那些卡片，放行就是「点着弹窗把后面的报表滚走了」。
    // 拦一次就够，挂在这一只节点上（壳会随 \`__reportUpdate\` 换掉，遮罩不会——它由生成期出一次）；
    // \`{passive:false}\` 是必须的，默认那条路上 \`preventDefault\` 不生效。
    if (mask) {
      if (!mask.__spSealed) {
        mask.__spSealed = true;
        ['wheel', 'touchmove'].forEach(function (ev) {
          mask.addEventListener(ev, function (e) { e.preventDefault(); }, { passive: false });
        });
      }
      mask.hidden = kind === 'page';
    }
    if (opened) { try { shell.focus(); } catch (e) { /* 焦点抢不到也照常开：\`Esc\` 不看焦点在哪 */ } }
    var seq = BOX_SEQ;
    RAF(function () {
      if (seq !== BOX_SEQ || !boxNow()) return;
      var box = document.querySelector('[data-box]');
      if (box && !box.hidden) fillBox(bx, ids);
    });
  }

  // 读者浏览器没有 DecompressionStream（老 iOS 的 WKWebView 随系统版本）时**显式告知**：
  // 默认视图照常显示，控件禁用掉并说明原因——一排点了没反应的筛选器比不出一条更像坏了。
  if (typeof DecompressionStream !== 'function') {
    off = true;
    var note = document.querySelector('.fbar-note');
    if (note) note.style.display = 'block';
    // 控件现在是自绘的按钮，禁用就落在它身上（从前那颗原生 input 没有可挂的地方了）
    Array.prototype.forEach.call(document.querySelectorAll('.fbar-ctl button'), function (b) { b.disabled = true; });
  } else {
    // **逐份各解各的**，一份失败不牵连同行的别份（多源下这很要紧：降级发生在生成期，
    // 生成出来的产物里每一份都该是好的；真解不开时保住的也是剩下那几份，不是全体归零）。
    var jobs = CUBES.map(function (c) {
      return globalThis.__spCube.decode(c.data).then(function (got) {
        cubes[c.sourceId] = got;
        ready = true;
      }, function () { /* 解不开就当没有：那一份的卡片留在静态正文上 */ });
    });
    Promise.all(jobs).then(function () {
      if (!ready) return;
      syncBar();
      redraw();
    });
  }

  // **只有这一段委托挂在 document 上**：浮层要挂 body（见 popEl），控件又会随 __reportUpdate 整段
  // 换掉，挂在具体节点上的监听都活不过那一次。
  document.addEventListener('click', function (e) {
    var t = e.target;
    // 先把「图已消化」那面旗**取走并清掉**：图那边的处理函数在同一个点击里先跑（见 \`CHART_DRILL\`）。
    // 清在**最前面**——无论这一趟从哪一支返回（哪怕上面那个 \`!t.closest\` 的早退），
    // 下一趟都不会读到上一次留下的值。
    var byChart = CHART_DRILL;
    CHART_DRILL = false;
    if (!t || !t.closest) return;
    // 浮层内部的点击由浮层自己的监听先处理掉（它在冒泡链上更近），这里只管开与关。
    // **判据取 \`e.composedPath()\` 而不是 \`pop.contains(t)\`**：浮层里那几下（翻月、勾选项）会把
    // \`innerHTML\` 整段换掉，等事件冒到这里时 \`t\` 已经是个脱离文档的节点了——\`contains\` 当场为假，
    // 于是每点一下浮层就自己关掉。路径是**派发时**算好的，换 DOM 也不改它。
    // **判据里不许带「浮层还开着」，也不许认变量 pop**：单选那条路是「选完就收」（\`optionsInto\` 里先
    // \`closePop\`），而 \`closePop\` 是把那只节点整个摘掉、顺带把 pop 这个变量清成 null 的——等这一次
    // 点击冒到这儿，拿 pop 去比已经比不着了，于是「刚拨完筛选器」被误判成「点在没控件的地方」，
    // 顺手把抽屉也关掉（判据 11 的场景）。「这一下点在浮层里」是**事件路径**的性质，与浮层此刻还挂不
    // 挂在文档上无关——路径是**派发时**算好的，翻转月份那种整段换 innerHTML 的点击也算得准。
    // 所以沿着路径找那只节点：既不看它还在不在文档里，也不看变量指向谁。
    var epath = e.composedPath ? e.composedPath() : null;
    if (epath) {
      for (var pi = 0; pi < epath.length; pi += 1) {
        var pn = epath[pi];
        if (pn && pn.nodeType === 1 && pn.classList && pn.classList.contains('fbar-pop')) return;
      }
    }
    // **面包屑排在最前**（§5）：容器头那行也是面包屑，而它在抽屉**里面**——先判「点在抽屉里」
    // 那一支的话，它会被当成抽屉内部的一次普通点击 return 掉，于是那一行永远是死的。
    // 整条路径的三个动作都在这一处：栏本身会随 __reportUpdate 整段换掉，挂在它上面的监听活不过
    // 那一次。\`data-drill-depth\` 是「回到第几层」（0 = 首页，末一级不出这颗键，所以永远小于当前
    // 深度），\`back\`/\`clear\` 是整条路的两个动作。**退到开启深度之前，容器自己就关了**（\`boxNow\`）。
    var crumb = t.closest('[data-drill-src]');
    if (crumb) {
      var dsid = crumb.getAttribute('data-drill-src');
      var act = crumb.getAttribute('data-drill-act');
      drillTo(dsid, act === 'clear' ? 0
        : act === 'back' ? (PATH[dsid] || []).length - 1
        : Number(crumb.getAttribute('data-drill-depth')));
      return;
    }
    // **收窄条上那枚 ✕**（T10 / C3）：摘掉**那一个取值**。与面包屑同处一个位置（两条栏都在
    // 工具条里、都随 \`__reportUpdate\` 整段换掉，挂在节点上的监听活不过那一次），各认各的属性、
    // 互不重叠。认的是**那一个取值**（源 + 行轴列下标 + 谁压的 + 值）：同一张卡在两条列上可以
    // 各压一条、同一条上还可以压着好几个取值，少认一样都会多摘。
    // 摘空了那一条就跟着摘掉（于是收窄条上那一行连标签一起消失），与不按键摘最后一条同一结果。
    var chip = t.closest('[data-narrow-src]');
    if (chip) {
      var nsrc = chip.getAttribute('data-narrow-src');
      var ngi = Number(chip.getAttribute('data-narrow-gi'));
      var nfrom = chip.getAttribute('data-narrow-from');
      var nval = chip.getAttribute('data-narrow-val');
      var nlist = PINS[nsrc] || [];
      for (var ni = nlist.length - 1; ni >= 0; ni -= 1) {
        if (nlist[ni].gi !== ngi || nlist[ni].from !== nfrom) continue;
        var nvs = nlist[ni].values;
        for (var nj = 0; nj < nvs.length; nj += 1) {
          if (String(nvs[nj] === null || nvs[nj] === undefined ? '' : nvs[nj]) === nval) {
            nvs.splice(nj, 1);
            break;
          }
        }
        if (!nvs.length) nlist.splice(ni, 1);
      }
      if (!nlist.length) delete PINS[nsrc];
      redraw();
      return;
    }
    // **收窄条整行末尾那颗「清除全部收窄」**（C3）：撤光**这一份源**压着的全部收窄。
    // 它是 C3 之前「每枚标签那颗 ✕」的后继——那时一条标签只有一个取值，逐条摘与清全部
    // 是同一件事；多值之后两件事分家，逐条摘归上面那一支，这一颗只做「这一行清空」。
    // **不带 \`data-narrow-src\`**（它是那一行末尾的兄弟节点，不是那一枚标签），所以上面
    // 那一支永远拦不到它——两支各认各的属性。
    var nclear = t.closest('[data-narrow-clear]');
    if (nclear) {
      delete PINS[nclear.getAttribute('data-narrow-clear')];
      redraw();
      return;
    }
    // **跳转条上那枚 ✕**（D2.4）：撤掉那一条跳转参数。与上面两颗同一处、同一形状——都在
    // 「读者压着的条件」那条栏里、都随 \`__reportUpdate\` 整段换掉，各认各的属性、互不重叠。
    // **清 \`JUMP\` 之后重画就够**：目标页的卡回到未筛状态（表头那一层由 \`attachJump\` 每帧重挂），
    // 这一行也跟着消失（\`updateNarrowBar\` 在那一次重画里跑）。**不切页**——读者按下的是
    // 「这一条不要了」，不是「我要回原页」；回原页是页签的事。
    var jclear = t.closest('[data-jump-clear]');
    if (jclear) {
      JUMP = null;
      redraw();
      return;
    }
    // 抽屉：**先判「点在抽屉里」**，理由与浮层那一支一模一样——里面有排序表头、分页键、关闭键，
    // 逐个 return 一定会漏，而漏掉的那一个就顺手把抽屉关了。判据同样取 \`composedPath\`：
    // 排序与翻页会把抽屉的 innerHTML 整段换掉，等事件冒到这里时 \`t\` 已经脱离文档了。
    var boxEl = document.querySelector('[data-box]');
    if (boxEl && !boxEl.hidden && e.composedPath && e.composedPath().indexOf(boxEl) >= 0) {
      // 抽屉里今天只有两类热点：关闭键，以及**成员自己**的表行（图那一支走 ECharts 的
      // click，到不了这里——见 \`bindDrillClick\` 里那个 \`fromBox\`）。头那行面包屑已在上面收掉。
      // 成员那一下是表里那一行的第 5 行（「点抽屉里的成员」）：**路径 +1、抽屉不动**，
      // 内容按新深度重算——所以第三位传 true，与画布上那支分开。
      if (t.closest('[data-box-act]')) { closeBox(); return; }
      var dtr = t.closest('tr');
      var dbox = t.closest('[data-cell]');
      if (dtr && dbox && dtr.__spDrill !== undefined) {
        hitCell(COMPS[dbox.getAttribute('data-cell')], dtr.__spDrill.v, true, addKey(e));
        return;
      }
      /** **对比卡盖的是标签那一格**（§22.10 G1）：它的取值点在 \`td\` 上、行上没有——上面那一支
          认的是行，拦不到它。四个出口与表同款（都在 \`hitCell\` 里）。**只有标签格盖了值**：
          数值那几格点了不做事，所以「点数字没反应」是判据的一部分，不是漏盖。
          容器与画布**两个落点各写一条**（同一句），只补一处就是「容器里那张对比卡点了没反应」。 */
      var dtd = t.closest('td');
      if (dtd && dbox && dtd.__spDrill !== undefined) {
        hitCell(COMPS[dbox.getAttribute('data-cell')], dtd.__spDrill.v, true, addKey(e));
        return;
      }
      /** **KPI 卡没有行**（D1.4 补）：值盖在卡片格自己身上，上面那两支靠 \`tr\` / \`td\`，它走不到。
          \`!dtr\` 是判据的一部分：表走行那一支、对比卡走标签格那一支，**都在上面收掉了**
          （点表头、分页键、数值格不该当点击）。 */
      if (!dtr && dbox && dbox.__spDrill !== undefined) {
        hitCell(COMPS[dbox.getAttribute('data-cell')], dbox.__spDrill.v, true, addKey(e));
      }
      return;
    }
    // **下钻那三处**（面包屑栏、表里的行、图上的项）里，面包屑与图那两路已经收在上面了
    // （面包屑在最前、图走 \`bindDrillClick\` 与最末那一支的 \`byChart\` 让道），这里只剩表格。
    // 表格：行上的值是 \`stampRows\` 盖的（节点属性，不是标记——见那一处）。判据是 \`!== undefined\`：
    // 合计行与「无匹配数据」那一行没盖过值。**两个出口都在 \`hitCell\` 里**（T10）：这张表也可能
    // 被作者配成「当筛选器用」，那一档点行是去收窄别的卡。
    var tr = t.closest('tr');
    var cellBox = t.closest('[data-cell]');
    if (tr && cellBox && tr.__spDrill !== undefined) {
      hitCell(COMPS[cellBox.getAttribute('data-cell')], tr.__spDrill.v, false, addKey(e));
      return;
    }
    /** **对比卡盖的是标签那一格**（§22.10 G1）：取值点在 \`td\` 上，见容器那一支的长注。 */
    var ctd = t.closest('td');
    if (ctd && cellBox && ctd.__spDrill !== undefined) {
      hitCell(COMPS[cellBox.getAttribute('data-cell')], ctd.__spDrill.v, false, addKey(e));
      return;
    }
    /** **KPI 卡没有行**（D1.4 补）：整张卡就是那一格，值盖在卡片格自己身上。见容器那一支。 */
    if (!tr && cellBox && cellBox.__spDrill !== undefined) {
      hitCell(COMPS[cellBox.getAttribute('data-cell')], cellBox.__spDrill.v, false, addKey(e));
      return;
    }
    // 主题那颗下拉：浮层与开关都归这一段（它是唯一管着 pop / openCtl 的地方）
    var themeOpen = t.closest('[data-theme-pick-open]');
    if (themeOpen) {
      openFor(themeOpen, function (p, ctl2) { themePickInto(p, ctl2); });
      return;
    }
    var ctl = t.closest('[data-filter]');
    if (ctl && ctl.querySelector('button')) {
      var kind = ctl.getAttribute('data-kind');
      if (kind === 'date' || kind === 'dateRange') {
        var box = t.closest('.fbar-dbox');
        // 范围下点哪一格就编哪一端；单选那格没有 data-bound，恒是 0
        var idx = kind === 'dateRange' && box && box.getAttribute('data-bound') === 'end' ? 1 : 0;
        openFor(ctl, function (p) { calendarInto(p, ctl, idx); });
      } else {
        openFor(ctl, function (p) { optionsInto(p, ctl); });
      }
      return;
    }
    if (openCtl) closePop();
    // 点了抽屉外面 → 关（§4）。**排在最后一支**：上面每一支（面包屑、表、筛选器、主题）都是
    // 抽屉外面的控件，各自都 return 了——「点抽屉外」说的正是「没点到任何控件」的那一下。
    // **拨筛选器不关抽屉**：那是判据 11 的场景（改完筛选器，抽屉里的行跟着变），关了就没得看。
    // **图上的项是唯一的例外**（\`byChart\`）：它在这一趟里已经被图那条路消化过了，刚开的抽屉
    // 不能在这儿被顺手关掉。少了这一让，图上那两步（\`抽屉\` / 链尾那一下）**永远打不开**——真产物
    // 实测：开与关只隔一次事件派发，壳活了 33ms（P1/P2 那次验收的卡片全是表，所以没照到）。
    // 让的只有这一支：**点画布空白处仍然关抽屉**（那一下 ECharts 不触发 click，不置旗），
    // 浮层那一支也照旧。
    if (byChart) return;
    // **点空白 = 撤掉高亮**（D1 §4）：上面每一支（格子、面包屑、收窄条、抽屉、筛选器、主题）都
    // 各自 return 了，走到这里就是「没点到任何有动作的东西」。**排在关抽屉之前**：两件事互不相干，
    // 先清高亮的话，读者点一下空白就同时回到「没标着、抽屉也关了」这一个干净状态。
    // **工具条上那几下不算空白**（切页签、切分页/瀑布、全屏、打印）：它们一个一个 return 下来会
    // 顺手把高亮清掉，而读者只是换了一页看——那一格还标着才是他要的。
    if (!(t.closest && t.closest('header.bar'))) clearPick();
    closeBox();
  });

  /** Esc：浮层与抽屉一起收。两处都是「按一下退出去」的东西，要分两次按才退干净更烦人。
      **两处的「退」都是同一句 \`closeBox\`**（§4.3 的「出」）：退一层，不是退光。 */
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    closePop();
    closeBox();
  });
  // 滚动就把浮层收掉：它是 position:fixed 的，跟着宿主一路重定位要监听所有滚动容器，而读者一滚
  // 多半已经不看那颗控件了——收掉更省事，也不会留下一个飘在原地的框。
  window.addEventListener('scroll', function (e) {
    // **浮层自己里面滚不算**：选项表比浮层高时它自己就会滚，一滚就把自己关掉是明显的 bug。
    if (pop && !pop.hidden && e.target && e.target.nodeType === 1 && pop.contains(e.target)) return;
    closePop();
  }, true);
  // 尺寸一变就**重新摆一次**，不要收掉：换「分页 / 瀑布」会让整篇高度变、滚动条随之出现或消失，
  // 那一下就够把正开着的浮层关掉——读者看到的是「刚点开就没了」，而且是**偶发**的（取决于当时
  // 有没有滚动条）。重摆既不会留一个飘在原地的框，也不会把读者的操作打断。
  window.addEventListener('resize', function () {
    if (pop && !pop.hidden && openCtl) placePop(openCtl);
    else closePop();
  });

  /** **读者切页了**（D2 红线 2）：跳转带过来的那条参数是「这一次访问的落点」，读者换一页看
      就该走。不走的话他回到目标页会发现它还筛着，而屏幕上没有任何东西说明这件事——筛选栏里
      也看不到它（它是页级参数、不是 \`doc.filters[]\`）。

      **判据是「去的那一页是不是它的落点」**，不是「有没有切页」：跳转自己那一下也走 \`go\`
      （\`jumpInto\` 写完 \`JUMP\` 之后才切），那一次当然不能清——否则刚带过去的参数当场就没用了。

      挂在这里、由 \`GO_METHOD\` 那一句叫：\`go\` 是**唯一的切页入口**（页签 \`@click\`、大屏
      \`pv\` / \`nx\`、自动翻页全走它），而「为什么切这一页」只有它知道——挂到 \`$watch('tab')\` 上
      分不清这一跳是跳转自己那次还是读者点的（两份状态都是 \`tab\`）。

      **每轮重画**：不清的话那张页面上的卡片已经按参数画过了，读者再回来看到的是陈的那一屏。
      **没有内嵌 cube 的产物里整段 runtime 都不在**，\`go\` 里那一句是空过的（带 \`&&\`）。 */
  window.__reportPageLeave = function (id) {
    if (!JUMP || JUMP.page === id) return;
    JUMP = null;
    redraw();
  };
`}

/** 快照里的那一小段运行时（在 ECharts / Tablesort 之后、Alpine 之前执行）。
 *
 *  **它不生成任何 HTML**：表格、卡片、页签的标记全由上面的纯函数拼好，这里只做四件事——
 *  把图画出来、给表格挂排序与分页、接住宿主推来的增量更新、把就绪信号发回去。
 *  在浏览器里再写一遍渲染才是漂移的真正来源。
 *
 *  `filter` 给了才多一段（内嵌 cube 的产物）：那段同样是**把 TS 侧的源码整段内联**，
 *  不是这里另写一遍。
 *
 *  **`window.__reportSyncCharts = paintCharts;` 底下那两个空行是故意的**（不是排版失误）：
 *  大屏那段脚本从前正好拼在这个位置（一个 `${stageJs}` 占了一行），2026-09-27 撤掉它之后
 *  要把它占的那一行留着，产物才与撤之前**逐字节相同**。顺手删掉一个空行不会改变任何行为，
 *  但会让「这一笔没动产物」这句话不再能直接对着字节说——那正是每次撤东西都要重取基线的由来。 */
function runtimeJs(
  charts: Record<string, unknown>,
  ui: ReportToolbarLabels,
  filter?: RuntimeFilter,
  themePick?: { themes: Record<string, ReportTheme>; name: string; labels: Record<string, string> },
): string {
  const themeJs = themePick ? themeRuntimeJs(themePick.themes, themePick.name, themePick.labels) : ''
  const filterJs = filter ? filterRuntimeJs(filter) : ''
  return `(function () {
  var PAGE = ${TABLE_PAGE_SIZE};
  /** 补全量过列宽那张表的 colgroup（作者只量了一部分列时，没量过的那几列在固定布局下会被
      压成一样宽——见 report-cell 里那个函数的注释）。**内联的是同一段源码**，不是另写一遍。 */
  ${inlineFn(fillColWidths, 'fillColWidths')}
  var options = ${jsLiteral(charts)};
  var charts = {};
  /** 图实例建好之后要补挂的一次点击（下钻那一段，见 \`filterRuntimeJs\`）。
   *
   *  **先声明成空**：只有内嵌 cube 的产物里才有下钻，那一段源码根本不在没有 cube 的产物里，
   *  这里直接喊它的名字就是 \`ReferenceError\`。那张图实例建一次只挂一次（\`paintCharts\` 认
   *  「同一个容器上已有实例」就只 resize），所以这个钩子挂上去之后不会被漏掉。 */
  var bindChartClick = null;

  /** 冻结列的粘性偏移：**整段源码来自 report-cell**（设计器画布调的是同一份，所以两个面上
      「冻在哪儿」不会各算各的）。**不能借带筛选那支内联的 CELL**：它只在**带筛选**的产物里出现，
      而冻结列与筛选无关——没有筛选栏的产物照样要能冻列。这一段自带全部依赖（只读 DOM），
      所以直接内联函数体是安全的。
      **位置要在最前面**：它是 var 赋值，而下面几处（redraw / 抽屉那套）在收尾之前就可能被喊到。 */
  ${inlineFn(applyFrozenOffsets, 'applyFrozenOffsets')}

  /** 按 DOM 顺序重新分页。排序会重排 <tr>，所以页码窗口必须每次**按当前位置**重算：
   *  照渲染时写死的行号分页，排完序的「第 2 页」会变成原来的第 51-100 行。
   *
   *  **只数表内搜索命中的那些行**（T6）：搜完还剩 12 行时，分页条该说「1 / 1」而不是「1 / 2」
   *  ——后者翻到第 2 页是一屏空白，读者会当成数据没了。没命中的行一律藏起来（它们不在窗口里，
   *  也不该被上面的循环重新点亮）。 */
  function paginate(table, page) {
    var st = table.__spPager;
    if (!st) return;
    /** 每页几行：**逐表不同**（\`table.pageSize\`），所以从标记上读，而不是用那个模块级缺省。
        读不到（旧的产物、手写的表）就退回缺省——那正是这个常量一直以来的值。 */
    var size = st.size || PAGE;
    var all = Array.prototype.slice.call(table.tBodies[0].rows);
    var rows = all.filter(function (tr) { return tr.__spHit !== false; });
    all.forEach(function (tr) { if (tr.__spHit === false) tr.hidden = true; });
    var total = Math.max(1, Math.ceil(rows.length / size));
    var cur = Math.min(Math.max(page || 1, 1), total);
    st.page = cur;
    /** 读者翻到第几页**记在卡片格上**（不是表上）：下面那几种重画换的是这一格的 innerHTML，
        表节点整个换掉，挂在它上面的 \`st\` 随之消失。卡片格本身活得比表长，是唯一还记得住的
        地方（读它的是 \`initTables\`，抹它的是 \`redraw\`）。 */
    var host = table.closest('[data-cell]');
    if (host) host.__spPage = cur;
    var from = (cur - 1) * size, to = from + size;
    rows.forEach(function (tr, i) { tr.hidden = !(i >= from && i < to); });
    st.label.textContent = cur + ' / ' + total;
    /** 条数按**筛完之后**的行数走（与页码同一个口径：搜索把行筛掉时，读者看到的表就只有那么几条，
        「共 300 条」留在这儿会与眼前的十几行打架）。\`{n}\` 是单花括号，与标记里那份模板同一口径。 */
    if (st.total) st.total.textContent = (st.total.getAttribute('data-tpl') || '').replace('{n}', String(rows.length));
    st.prev.disabled = cur <= 1;
    st.next.disabled = cur >= total;
  }

  /** 数值排序器。Tablesort 的 dist 只带字符串比较器，number 在另一个文件里
   *  （dist/sorts/tablesort.number.min.js）。为 5 行逻辑再内联一个文件不值当，照它的语义写在这里：
   *  剥掉千分位/货币/单位，取不出数就当 0。 */
  if (window.Tablesort) {
    Tablesort.extend('number', function (v) {
      return /^[-+]?(\\d)*[-.,]?(\\d)+([Ee][-+]?\\d+)?%?$/.test(String(v).trim());
    }, function (a, b) {
      function num(v) {
        var t = String(v).replace(/[^\\-0-9.]/g, '');
        var n = parseFloat(t);
        return isNaN(n) ? 0 : n;
      }
      return num(b) - num(a);
    });
  }

  function initTables() {
    Array.prototype.forEach.call(document.querySelectorAll('table[data-sortable]'), function (table) {
      if (table.__spInit) return;
      table.__spInit = true;
      var box = table.closest('.cell-body');
      var pager = box && box.querySelector('[data-pager]');
      if (pager) {
        table.__spPager = {
          page: 1,
          label: pager.querySelector('[data-page-label]'),
          /** 条数那一格（2026-09-26）。**模板跟着它一起从标记里读**（\`data-tpl\`），不在
              这里拼串：这句话是有语言的，而这段运行时手里一个翻译都没有（没有内嵌 cube 的
              产物根本不生成 \`filterRuntimeJs\`，那一支才带 labels）。 */
          total: pager.querySelector('[data-page-total]'),
          /** 每页几行。**逐表不同**（作者可以在面板上按表改），所以它随标记一起来
              （\`data-page-size\`）；读不到就退回上面那个缺省常量。 */
          size: Number(pager.getAttribute('data-page-size')) || PAGE,
          prev: pager.querySelector('button[data-page="-1"]'),
          next: pager.querySelector('button[data-page="1"]')
        };
        pager.addEventListener('click', function (e) {
          var b = e.target.closest('button[data-page]');
          if (b) paginate(table, table.__spPager.page + Number(b.getAttribute('data-page')));
        });
        // 排完序回到第一页：第 3 页的内容在排序后已经不是用户看着的那几行了
        table.addEventListener('afterSort', function () { paginate(table, 1); });
        /** 起始页取**卡片格上记着的那个**（缺省 1，D1.4）：换过 innerHTML 的表是新节点，
            页数只剩卡片格那一层还留着。**高亮那条重画路（\`repaintPick\`）走的就是这里**——
            读者在表里点一格，那张表不该被推回第一页（点之前他在第几页，点完还在第几页）。
            换筛选器 / 下钻 / 换主题那几条路照旧回第一页：它们在 \`redraw\` 开头把这个记号抹了，
            那时行集整个换了，第 3 页早已不是读者看着的那几行。 */
        paginate(table, (table.closest('[data-cell]') || {}).__spPage || 1);
      }
      new Tablesort(table);
      // 表头可点排序 ⇒ 手形光标（用户 2026-10-17：「预览和产物的表头排序鼠标要变成手形」）。
      // 写在**运行时**而不是 baseCss：打印页没有脚本、光标也无意义，而静态产物字节不变。
      if (table.tHead) {
        for (var ri = 0; ri < table.tHead.rows.length; ri += 1) {
          for (var ci = 0; ci < table.tHead.rows[ri].cells.length; ci += 1) {
            table.tHead.rows[ri].cells[ci].style.cursor = 'pointer';
          }
        }
      }
    });
  }

  /** 按表格上那两个 data-frozen* 重新量一次。拖完列宽、窗口改尺寸都要重喊：偏移是「那几列的
      宽度加起来」，列宽一变它就过时了（过时的表现是冻住的列叠在一起）。**两头各一根**
      （左 = data-frozen / 右 = data-frozen-right）。 */
  function refreeze(table) {
    var n = Number(table.getAttribute('data-frozen') || 0);
    var m = Number(table.getAttribute('data-frozen-right') || 0);
    if (n || m) applyFrozenOffsets(table, n, m);
  }

  /** 表内搜索：**先筛行、再分页**。命中与否记在行上（__spHit），分页只数命中的那些行——
      不这么做的话「第 2 页」会是一屏空白（那一页的行恰好都没命中），而读者会当成数据没了。
      逐格文本比对、不分词：小计行首格写着「小计：华东」，搜「华东」时它与它那几行一起留下。 */
  function applySearch(table, q) {
    var body = table.tBodies[0];
    if (!body) return 0;
    var needle = String(q || '').trim().toLowerCase();
    var hits = 0;
    Array.prototype.forEach.call(body.rows, function (tr) {
      var hit = !needle;
      for (var i = 0; !hit && i < tr.cells.length; i++) {
        if (String(tr.cells[i].textContent).toLowerCase().indexOf(needle) >= 0) hit = true;
      }
      tr.__spHit = hit;
      if (hit) hits += 1;
    });
    var box = table.closest('.cell-body');
    var none = box && box.querySelector('[data-tnone]');
    if (none) none.hidden = !(needle && !hits);
    if (table.__spPager) paginate(table, 1);
    else Array.prototype.forEach.call(body.rows, function (tr) { tr.hidden = !tr.__spHit; });
    return hits;
  }

  /** 表头有几行。真 DOM 下 \`tHead.rows\` 就是它；**拿不到时当一行**——平表本来就一行，而那
      正是这份代码从前唯一认得的形态（测试里那种没有 \`rows\` 的桩表也走这一支，不这么写
      它就整段抛在 \`undefined.length\` 上）。\`<thead>\` 都没有时是 0：那种表没有表头可谈。 */
  function headRowCount(table) {
    if (!table.tHead) return 0;
    return table.tHead.rows ? table.tHead.rows.length : 1;
  }

  /** 表头格 → **列下标**（一条稠密数组，每一列恰好一个格子）。
      透视表（A2）的表头是**两行**：第一行是行轴那几列（\`rowspan="2"\`）与列轴各组的组名
      （\`colspan="span"\`），第二行才是度量名。于是 \`table.rows[0].cells\` 的**下标不再是列下标**
      ——第一行只有「行轴列数 + 组数」个格子，\`cells[3]\` 这种取法会落到组名上。这里按
      \`rowspan\`/\`colspan\` 走一遍栅格，把每一格还原到它真正起始的那一列。

      拿到的格子是**挂把手的那一格**：行轴那几列取跨两行的那格，其余列取第二行（度量那行）
      的格——组名那格盖着一整组，挂上去拖动只会改到组里第一列。平表（一行表头）逐格相等，
      与从前一模一样。 */
  function headCells(table) {
    var heads = [];
    var occ = [];
    var rows = table.rows;
    var last = headRowCount(table) - 1;
    for (var r = 0; r <= last; r += 1) {
      var j = 0;
      Array.prototype.forEach.call(rows[r].cells, function (th) {
        while (occ[j] > 0) j += 1;
        var cs = th.colSpan || 1;
        var rs = th.rowSpan || 1;
        if (r + rs - 1 >= last) heads[j] = th;
        for (var k = 0; k < cs; k += 1) occ[j + k] = rs;
        j += cs;
      });
      for (var c = 0; c < occ.length; c += 1) if (occ[c] > 0) occ[c] -= 1;
    }
    return heads;
  }

  /** 表头下的列宽基线：**先把当下量到的每一列都写进 colgroup**，再切成固定布局。
      顺序反了的话（先固定再量）量到的就是「平均分」那一份宽度，一拖别的列全跳。

      没量过列宽的产物里本来不出 \`colgroup\`，这里现造一只——列得按 \`headCells\` 那份
      **逐列**来（两行表头下 \`table.rows[0].cells\` 数不出列数，见那一处）。 */
  function colgroupOf(table, heads) {
    var cg = table.querySelector('colgroup');
    if (!cg) {
      cg = document.createElement('colgroup');
      heads.forEach(function (th) {
        var col = document.createElement('col');
        if (th) col.style.width = Math.round(th.getBoundingClientRect().width) + 'px';
        cg.appendChild(col);
      });
      table.insertBefore(cg, table.firstChild);
    }
    return cg.children;
  }

  /** 列宽拖拽（**只在本会话有效**：不写回定义、也不进本地存储——那是作者排版的一部分）。
      把手是**运行时加**的，不进生成期的标记：生成期那份 HTML 的字节被「判据 3′」的基线钉着，
      而且静态面（打印页、长图）本来就没有鼠标可拖。

      拖动时这张表要切成固定布局：auto 布局下写死的列宽只是「建议」，浏览器仍按内容重算——
      拖了看不出变化，而列一多那种「没反应」很容易被当成把手没做对。 */
  function bindGrips(table) {
    if (table.__spGrip || !table.tHead || !table.rows.length) return;
    table.__spGrip = true;
    var heads = headCells(table);
    // 最后一列的下标（跨列会让尾部留空档，所以从尾往前找第一个真格子）。
    var lastCol = heads.length - 1;
    while (lastCol >= 0 && !heads[lastCol]) lastCol--;
    heads.forEach(function (th, j) {
      if (!th) return;
      var grip = document.createElement('i');
      grip.className = 'grip';
      /* 🔴 **最后一列那只不压出去**（就地写 0，不改 CSS——那条规则是打印页字节基线的一部分）。
         半宽压出去是为了两边都好抓，而最后一列右边没有下一列：那 3px 落到表右缘之外，成了外层
         .scroll 那层容器的可滚溢出 ⇒ **卡片恒挂一条横向滚动条**，表里全是短内容、卡片宽得能再放两列
         也照样在（用户 2026-09-26 报的那句「表格始终显示着横向滚动条」）。画布那一面同钳。 */
      if (j === lastCol) grip.style.right = '0px';
      // 点把手不能顺带排序：这两下落在同一个格子上，而把手就压在表头右缘
      grip.addEventListener('click', function (e) { e.stopPropagation(); });
      grip.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var x0 = e.clientX, w0 = th.getBoundingClientRect().width;
        var cols = colgroupOf(table, heads);
        table.classList.add('tfixed');
        // **读者把它拖宽之后同样不能塌**：\`fitWidths\` 那只钳子管的是生成期，而这里量过的列之和
        // 可以现场超过卡片宽——那时没量过的那几列会塌成 0px（同一个毛病，只是入口不同）。
        // 让表按内容撑开，多余的交给 \`.scroll\` 横滑：**交互面能滚**，而打印/PNG 那两面走不到
        // 这条（那里没有拖列宽这回事）。
        table.style.minWidth = 'max-content';
        if (grip.setPointerCapture) { try { grip.setPointerCapture(e.pointerId); } catch (err) {} }
        function move(ev) {
          if (!cols[j]) return;
          cols[j].style.width = Math.max(48, Math.round(w0 + ev.clientX - x0)) + 'px';
          refreeze(table);
        }
        function up() {
          grip.removeEventListener('pointermove', move);
          grip.removeEventListener('pointerup', up);
          grip.removeEventListener('pointercancel', up);
          refreeze(table);
        }
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', up);
        grip.addEventListener('pointercancel', up);
      });
      th.appendChild(grip);
    });
  }

  /** 表格的**显示选项**（T6 的三样）一次挂齐。它扫的是**所有**正文表格——不是
      table[data-sortable] 那一批：汇总模式那张表没有 data-sortable，但它照样能冻列、能搜。
      对比卡那只表要排除（.cmp）：它的列是模型算出来的，没有「列宽」这回事。 */
  function initExtras() {
    Array.prototype.forEach.call(document.querySelectorAll('.cell-body > .scroll > table:not(.cmp)'), function (table) {
      if (table.__spExtra) return;
      table.__spExtra = true;
      // **先补全 colgroup，再量冻列偏移**：补全会改列宽，顺序反了量到的是「压扁之后」的宽度，
      // 冻住的那几列会对不齐（同 \`refreeze\` 里那条「列宽一变偏移就过时」）。
      fillColWidths(table);
      refreeze(table);
      var box = table.closest('.cell-body');
      var input = box && box.querySelector('[data-tsearch]');
      if (input) {
        input.addEventListener('input', function () { applySearch(table, input.value); });
        // 重画之后进来时框是新的、里面是空的：把命中状态按空串重置一次（上一次搜的词已经不在了）
        applySearch(table, '');
      }
      bindGrips(table);
    });
  }
  window.addEventListener('resize', function () {
    Array.prototype.forEach.call(document.querySelectorAll('table[data-frozen],table[data-frozen-right]'), refreeze);
  });

  function drop(id) {
    var c = charts[id];
    if (!c) return;
    c.dispose();
    delete charts[id];
  }

  /** 按需初始化 + 校正尺寸。隐藏容器**必须跳过**：在 display:none 里 init 出来的是 0×0 空白，
   *  而 resize() 更狠——它按容器的 clientWidth/Height 走，对着隐藏容器调一次就把已经画好的画布
   *  缩成 0×0（切走再切回来才会恢复，中间那一下是空的）。所以这里统一的规矩是：
   *  **容器没有宽度就什么都不做**，等它重新有宽度时 RO 会再响一次。
   *
   *  什么时候回头补画，是这里最容易出错的一处。**不能**指望「切页签时调一下」：x-show 与
   *  x-init 里那个 $watch 是两个并列的响应式 effect，谁先跑取决于注册顺序，抢在 x-show 前面跑就白跑一趟。
   *  所以每个容器自己挂一个 ResizeObserver —— 容器由 0 变宽是**布局层**的事实，
   *  与谁先谁后无关，RO 一定会响；顺带也管了侧栏收起这类「只动容器、不动窗口」的尺寸变化。
   *
   *  **图与图之间不联动**：ECharts 的 connect 会把 tooltip / 轴指示线 / 图例一起串起来，
   *  而同一页上的图各用各的维度（「部门」与「月份」不相干），串出来的提示框是**按下标硬对**的，
   *  悬停「华东」会在旁边那张图上弹出「二月」——值是错的，读者还以为两张图同源。各画各的。 */
  function paintCharts() {
    Object.keys(options).forEach(function (id) {
      var el = document.querySelector('[data-chart="' + id + '"]');
      if (!el) return;
      if (window.ResizeObserver && !el.__spRo) {
        el.__spRo = new ResizeObserver(function () { paintCharts(); });
        el.__spRo.observe(el);
      }
      if (!el.offsetWidth) return;
      var cur = charts[id];
      if (cur && cur.getDom() === el) { cur.resize(); return; }
      drop(id);
      var next = echarts.init(el);
      next.setOption(options[id]);
      if (bindChartClick) bindChartClick(next, id);
      charts[id] = next;
    });
  }

  window.__reportSyncCharts = paintCharts;


  /** 全屏。产物只有原生全屏这一条路可走，而桌面端把它关在 sandbox iframe 里、**刻意不给**
   *  allow="fullscreen"（绕开宿主那条路会把任务栏黑带带回来，见 lib/fullscreen.ts），
   *  那里 document.fullscreenEnabled 是 false —— 于是把请求交给宿主，由它按既有的那条路全屏，
   *  全屏态再推回来。单独打开这份文件时 fullscreenEnabled 为真，走原生全屏，不惊动谁。
   *
   *  监听挂在 document 上而不是按钮上：工具条整块会被 __reportUpdate 换掉，挂在按钮上的监听跟着死。 */
  var FS_ON = ${jsLiteral(ui.fullscreen)}, FS_OFF = ${jsLiteral(ui.exitFullscreen)};
  var fsOn = false;
  function markFullscreen(on) {
    fsOn = on;
    Array.prototype.forEach.call(document.querySelectorAll('[data-fullscreen]'), function (b) {
      b.setAttribute('aria-label', on ? FS_OFF : FS_ON);
      b.setAttribute('title', on ? FS_OFF : FS_ON);
      var lab = b.querySelector('[data-fs-label]');
      if (lab) lab.textContent = on ? FS_OFF : FS_ON;
    });
  }
  document.addEventListener('click', function (e) {
    if (!e.target.closest || !e.target.closest('[data-fullscreen]')) return;
    if (document.fullscreenEnabled) {
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen();
    } else if (window.parent !== window) {
      window.parent.postMessage({ type: 'sp:report-fullscreen' }, '*');
    }
  });
  // 原生那条路由这里跟；宿主代劳的那条由它推状态回来（见下面的 message 监听）
  document.addEventListener('fullscreenchange', function () { markFullscreen(!!document.fullscreenElement); });

  /** 增量更新入口。宿主（预览面板）改完绑定/版式后推的就是这个：
   *  **重画的是 DOM，不是 iframe** —— 1.07MB 的 ECharts 源码只解析一次。
   *  body 整段换掉后旧图实例的容器已经不在文档里，必须 dispose 再用新 option 重建。 */
  window.__reportUpdate = function (payload) {
    if (!payload) return;
    if (payload.charts) options = payload.charts;
    if (payload.body) {
      var cur = document.getElementById('report-inner');
      Object.keys(charts).forEach(drop);
      charts = {};
      // 容器 RO 认的是 DOM 节点，节点马上要被换掉：不摘的话它把旧节点吊着不放（泄漏，且会对着死节点 resize）
      Array.prototype.forEach.call(document.querySelectorAll('[data-chart]'), function (el) {
        if (el.__spRo) { el.__spRo.disconnect(); el.__spRo = null; }
      });
      if (cur) cur.outerHTML = payload.body;
      var next = document.getElementById('report-inner');
      // 新 DOM 不是 Alpine 初始化时扫过的那批节点，得手动补一次（x-data / x-show / @click）
      if (next && window.Alpine && window.Alpine.initTree) window.Alpine.initTree(next);
    }
    // **工具条是换过的新节点**，那颗全屏按钮得按回去：宿主推一次正文（预览里改绑定/版式）之后，
    // 它本该还是「退出全屏」，不按回去就退回「全屏」——而画面明明还在全屏里。
    markFullscreen(fsOn);
    initTables();
    initExtras();
    paintCharts();
${filter ? '    // 正文整段换过 = 那条栏也是新的：先把浮层收掉（它的宿主已经不在文档里了），\n    // 再把 selection 拨回新控件上、按当前选择重画一次。\n    // 判据是 ready 而不是「有没有 cube」——cube 还没解出来时 syncBar/redraw 无从谈起。\n    if (ready) { closePop(); syncBar(); redraw(); }' : ''}
  };

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (d && d.type === 'sp:report-update') window.__reportUpdate(d.payload);
    if (d && d.type === 'sp:report-fullscreen-state') markFullscreen(!!d.on);
  });

  // 窗口尺寸变了走同一条路：隐藏页的表图会被跳过（不能对着 0 宽的容器 resize）
  window.addEventListener('resize', function () { paintCharts(); });
${themeJs}
${filterJs}
  initTables();
  initExtras();
  paintCharts();
  // 告诉宿主「可以推了」。iframe 是 sandbox 的 opaque origin，只能 targetOrigin:'*'
  if (window.parent !== window) window.parent.postMessage({ type: 'sp:report-ready' }, '*');
})();`
}

/** 产物里的页签/形态状态（挂在 `#report-app` 上，见 `snapshotHtml`）。
 *
 *  两种「看得见的东西变了」都要补画图：切页签、切浏览形态。**必须等 $nextTick**——
 *  x-show 与 $watch 是两个并列的响应式 effect，谁先跑看谁先注册，不保证顺序；抢在 x-show
 *  前面跑的话容器还是 display:none，paintCharts 按「隐藏容器跳过」的规矩把它跳过去，
 *  切过去就是一片空白。 */
const WATCH_STATE = `$watch('tab', function () { $nextTick(function () { window.__reportSyncCharts && window.__reportSyncCharts() }) }); $watch('flow', function () { $nextTick(function () { window.__reportSyncCharts && window.__reportSyncCharts() }) })`

/** 点页签时干什么（见 `tabsHtml`）。「分页」态换 `tab` 就够——Alpine 的 x-show 自己换页。
 *  「瀑布」态全篇都在屏幕上，换 `tab` 换不动任何东西，得滚过去。
 *
 *  位移要**减掉吸顶工具条那一截**：`scrollIntoView` 把页顶顶到视口最上沿，正好塞在 `.bar`
 *  底下看不见。高度现量（窄屏折行时它会变高），再加 12 的呼吸。此刻不必等 `$nextTick`：
 *  瀑布态下所有页本来就在 DOM 且可见，改 `tab` 只动那颗页签的选中色，页面位置不会挪。
 *
 *  **开头那一句是 D2 的切页钩子**（红线 2）：跳转带过来的那条参数**跟着「切页」这个动作走**，
 *  不跟着「跳转」走——读者跳到目标页之后随便点个别的页签，那条参数就该走。挂在 `go` 上是因为
 *  它是**唯一的切页入口**（页签 `@click`、大屏 `pv` / `nx`、自动翻页全走它），而「为什么切这一页」
 *  只有它知道（跳转自己那次也走这条路，`__reportPageLeave` 里按落点放行）。
 *  那枚全局由内嵌 cube 的那一段运行时装上（`filterRuntimeJs` 末尾）；没有它的产物里这一句空过。 */
const GO_METHOD = `go(id) { if (window.__reportPageLeave) window.__reportPageLeave(id); this.tab = id; if (!this.flow) return; const el = document.getElementById('page-' + id); if (!el) return; const bar = document.querySelector('.bar'); const off = (bar ? bar.getBoundingClientRect().height : 0) + 12; window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - off, behavior: 'smooth' }) }`

/** 文档页脚那一块（快照与打印页共用）。**两行都空就整块不出**——`footer` 自带
 *  `margin:12px 0 0; padding:12px 0`，空着一份就是一个 36px 的空白尾巴吊在每份产物底部。
 *
 *  内容由调用方给：原先那句「数据快照 · …」是固定的套话、后面的刷新注解也随刷新功能一并退役，
 *  现在这里只是「有就画一行」。
 *
 *  **水印那一行（§7 E1c）是第二行，不是第二个页脚**：另起一只 `<footer>` 的话上下那两圈
 *  `padding:12px 0` 会各算一次（两份产物之间凭空多出 24px），而且 `body > footer` 那条规则
 *  会把两行排得像两段互不相干的话。缩进一格 `.wml`，只有它自带 4px 的上间距。 */
function footerHtml(base: string | undefined, wm?: ReportWatermark): string {
  const foot = String(base ?? '').trim()
  const line = String(wm?.line ?? '').trim()
  if (!foot && !line) return ''
  return `<footer>${foot ? esc(foot) : ''}${line ? `<div class="wml">${esc(line)}</div>` : ''}</footer>`
}

/** 水印那一层（§7 E1c.2）：极淡的斜向平铺，压在正文之上。**纯 CSS，零依赖、零脚本**——
 *  一格一个 `<span>`，靠 flex 排开再整体转 28°，与 PNG 面那套（`WM_*` 那几个常量）是同一个
 *  观感。行数给足（14 行 × 25% 宽），`inset:-30%` 把这块撑到视口之外，转到 28° 也盖得满。
 *
 *  `z-index: 80` 压在浮层（60）与遮罩/容器（69/70）**之上**：追溯的意义就是「截图流出去还认得出
 *  是谁的」——读者开着下钻容器截一张，水印要是被那层 90% 黑遮罩盖掉了，这张截图就白流了。
 *  `pointer-events:none` 保证它不抢任何点击。
 *
 *  **`position:fixed` 还管打印**：Chromium 打印时固定定位的元素会在**每一页**上重画一遍，
 *  所以 PDF 的每一页都有水印（页脚那行只在末尾）——这两件事凑齐了，纸面上才裁不掉追溯。 */
function watermarkHtml(wm: ReportWatermark): string {
  const tile = esc(wmTile(wm))
  const cell = `<span>${tile}</span>`
  return `<div class="sp-wm" aria-hidden="true">${cell.repeat(4 * 14)}</div>`
}

/** 水印那一层要的那几行 CSS。**与 `report-chart.ts` 的 `WM_ALPHA` / `WM_ANGLE_DEG` 是同一个观感**
 *  （那边是画布上的数，这里是 CSS 里的数，两处改要一起改）。 */
function watermarkCss(): string {
  return `/* 水印（§7 E1c）：透明度与角度见 report-chart.ts 的 WM_ALPHA / WM_ANGLE_DEG */
  .sp-wm { position: fixed; inset: -30%; z-index: 80; pointer-events: none; user-select: none;
           display: flex; flex-wrap: wrap; align-content: center; justify-content: center;
           transform: rotate(${WM_ANGLE_DEG}deg); color: var(--page-text); opacity: ${WM_ALPHA};
           font-size: 14px; font-weight: 600; letter-spacing: 1px; line-height: 1.4;
           overflow: hidden; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .sp-wm > span { display: block; width: 25%; padding: 28px 0; text-align: center; white-space: nowrap; }
  footer .wml { margin-top: 4px; }`
}

/** 这一轮的两种新东西要的那几行 CSS：**版式件 / 数据展示件那几种的排法** 与
 *  **卡片样式那一档（`report.cardStyle`）**。
 *
 *  与 `watermarkCss` 同一个手法：**只在这份报表真用得着的时候才烘进产物**。
 *  `baseCss` 顶上那条注释说得明白——那个函数无条件进每一份产物，所以「只在某些产物里出现」
 *  的规则**不许写在它里面**。放这儿还有个现成的好处：一份既没有新版式件、卡片样式又是缺省
 *  「扁平」的报表，产物**一个字节都不多**，判据 3′ 那四条基线因此不必重取。
 *
 *  ⚠️ **这一块里的字号都从别处的表里算出来，不手抄**（`.hd-t` 取 `TEXT_TIERS.subhead`、
 *  `.mg-*` 取 `KPI_TIERS.note`）：那几个数是「提示 / 读数」这两件事的尺寸真源，
 *  抄一遍就是第二份，改表时屏幕上一个样、产物里另一个样。
 *  **也不能改成写在行内样式里**——拼那几个串的函数在 `report-cell.ts` 的 `FNS` 名单里，
 *  内联进产物运行时之后**读不到模块级常量**（见 `EXTRA_FNS` 那段）。所以字号只能落在 CSS 上。 */
function extraCss(report: ReportDoc, theme: ReportTheme): string {
  const used = new Set<string>()
  for (const p of report?.pages ?? []) for (const c of p.components ?? []) used.add(c.type)
  const out: string[] = []
  // 一、版式件（分隔线 / 标题条 / 空白占位）：`ncell` 把 `.cell` 那圈壳抹平，与 `.cell.icell`
  // 同一条（图那一支还多一条 `img` 规则，这边没有图）。挂类的判据在 `componentHtml` 里读
  // 登记表的 `shell`，不是在这儿再列一遍类型名。
  if (used.has('divider') || used.has('heading') || used.has('spacer')) {
    out.push(`  /* 版式件（2026-10-13）：整格就是那条线 / 那行字，不垫底、不描边、不留内边距。 */
  .cell.ncell { background: transparent; border: 0; padding: 0; }`)
  }
  // 二、标题条那一枚字：取「小标题」那一档（`subhead` = 15/600），与文本块的下拉同一张表。
  if (used.has('heading')) {
    const s = TEXT_TIERS.subhead
    out.push(`  /* 标题条的字（档位取自 \`TEXT_TIERS.subhead\`） */
  .hd-t { font-size: ${s.px}px; font-weight: ${s.weight}; line-height: ${s.lineHeight}; }`)
  }
  // 三、排行：四列。条那一列给个定宽（`flex: 0 0 34%`）而不是 `flex: 1`——标签长短不一时，
  // `flex: 1` 会让每行的条起点各不相同，看上去像一堆参差的条；读数与名次走 `tabular-nums`，
  // 否则 1..9 与 10..12 那两段对不齐（比例字体里数字不等宽）。
  if (used.has('rank')) {
    const k = KPI_TIERS.body.label
    out.push(`  /* 排行（\`.rk\`）：名次 / 标签 / 条 / 读数 四列（字号取自 \`KPI_TIERS.body.label\`） */
  .rk { display: flex; flex-direction: column; gap: 4px; height: 100%; justify-content: center;
        font-size: ${k}px; }
  .rk-r { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .rk-n { flex: 0 0 auto; min-width: 1.4em; text-align: right; color: var(--page-muted);
          font-variant-numeric: tabular-nums; }
  .rk-l { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rk-b { flex: 0 0 34%; }
  .rk-v { flex: 0 0 auto; font-weight: 600; font-variant-numeric: tabular-nums; }`)
  }
  // 三点五、进度条右边那个读数（取指标卡读数那一档）。
  if (used.has('progress')) {
    out.push(`  /* 进度条的读数（档位取自 \`KPI_TIERS.note.value\`） */
  .pg-v { font-size: ${KPI_TIERS.note.value}px; font-weight: 600; font-variant-numeric: tabular-nums; }`)
  }
  // 四、指标组那两行字：取指标卡的**最小那一档**（`KPI_TIERS.note` = 12/22）。
  // 不复用指标卡的正文档位：一格摆好几个数时，`body` 档（28px）四个连着排就顶出格子了。
  if (used.has('metric_group')) {
    const k = KPI_TIERS.note
    out.push(`  /* 指标组的两行字（档位取自 \`KPI_TIERS.note\`） */
  .mg-l { font-size: ${k.label}px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mg-v { font-size: ${k.value}px; font-weight: 600; font-variant-numeric: tabular-nums;
          overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`)
  }
  // 五、卡片样式（整份一档）。**覆写 `.cell` 那一条**（`baseCss` 里那条排在前面、同优先级，
  // 所以后写的赢），四条属性一次写全、不写「只有某一档要改的那两条」——那种写法在加第五档时
  // 必然漏一条。逐卡那两颗开关（`.cell.nofill` / `.cell.noborder`）与文本 / 图片 / 版式件
  // 那三支都是**两个类**的选择器，优先级更高，所以它们照旧压得住这一条。
  const look = styleLookOf(report?.report?.cardStyle)
  if (cardStyleOf(report?.report?.cardStyle) !== 'plain') {
    const fill = look.fill ? 'var(--card-bg)' : 'transparent'
    const edge = look.border ? `${look.weight}px solid var(--${look.stroke === 'accent' ? 'accent' : 'card-border'})` : '0'
    const shadow = look.shadow
      ? ` box-shadow: 0 ${look.shadow.y}px ${look.shadow.blur}px ${shadowColorOf(theme, look.shadow.alpha)};`
      : ''
    out.push(`  /* 卡片样式：整份报表这一档（\`report.cardStyle\` = ${cardStyleOf(report?.report?.cardStyle)}） */
  .cell { background: ${fill}; border: ${edge}; border-radius: ${look.radius}px;${shadow} }`)
  }
  return out.length ? '\n' + out.join('\n') : ''
}

/** 水印那份「不可见但可查」（§7 E1c.1）：编号 + 生成时间写在注释里，右键看源码搜得到。
 *
 *  **注释里不许出现 `--`**（HTML 注释的定界符）：作者填的那个词是自由文本，`张三--李四`
 *  会让整条注释提前收尾，后面半句跑到正文里去。折成一个连字符最省事，也没人会因此认不出来。 */
function watermarkComment(wm: ReportWatermark, now: Date): string {
  const safe = (s: string) => esc(String(s).replace(/-{2,}/g, '-'))
  return `<!-- 水印 ${safe(wm.id)} · ${safe(wm.text)} · 生成 ${now.toISOString()} -->`
}

/** 报表 → 单个 HTML 文件（含内联运行时）。`runtime` 见 `loadReportRuntime`。
 *
 *  `view` / `tab` 都只给**首次**渲染：多页报表的页签与浏览形态自此归产物自己的工具条管，
 *  宿主再推正文也不会把它们改回去（推送载荷里没有这两样）。
 *
 *  `cubes` 给了才出筛选栏、并把「归并 + 重画」那段 runtime 内联进去（方案第七节）。它们是
 *  **已经物化好的 `.dataset`** 里逐份取出来的裸 cube，不是现算的——导出不计算、只内嵌，
 *  所以没有失败模式。 */
export function snapshotHtml(
  report: ReportDoc,
  values: SnapshotValues,
  runtime: ReportRuntime,
  opts: {
    footer?: string
    empty?: string
    view?: 'paged' | 'flow'
    tab?: string
    ui?: ReportToolbarLabels
    showPageNames?: boolean
    cubes?: readonly ReportCubeEmbed[]
    filters?: ReportFilterLabels
    /** 图型里那些**内置文字**的语言（眼下只有日历的星期/月份名）。与 `filters.locale` 同值同源，
     *  但**不从那里面取**：那份标签是筛选栏的，报表没有筛选栏时照样要有语言。 */
    lang?: string
    /** 没能物化的那几份源（键 = `dataSources[].id`，值 = 理由）：它们的卡片挂一句角标。
     *  判据与 `filterBar` 同源——「读者拨筛选时这一格为什么不动」必须写在那一格上。 */
    frozen?: { label: string; reasons: Readonly<Record<string, string>> }
    /** **水印 / 追溯**（§7 E1c.1）。不写 = 这份产物上没有任何水印，与加这一轮之前逐字节相同。
     *  给了就是三处一起：页脚第二行、一层极淡的斜向平铺、一段注释（见 `watermarkHtml`）。 */
    watermark?: ReportWatermark
  } = {},
): string {
  const title = report?.report?.name || '工位搭子'
  const theme = themeOfDoc(report)
  /** 作者那一套（C4）：没写、或进了自定义模式却一格都没改时是 `undefined`。
   *  **算一次、用三处**——变量块、运行时那张表、工具条上第五个名字。三处各问一遍的话，
   *  总有一天会出现「表里多了一套、CSS 里少一块」，那颜色就是当场错的（变量落到 `:root` 缺省）。 */
  const customTheme = extraThemeOfDoc(report)
  /** 这套产物的页几何（第 1 期）。与 `printHtml` 同一个取法——两个面共用 `baseCss`，
   *  几何必须同源，否则快照与打印件会排成两种版面。 */
  const g = geometryOfDoc(report)
  /** 这一次导出的「现在」。**正文与产物里那份插值底稿共用它**：各取一次时钟的话，
   *  跨零点那一次会出现同一份产物里两个 `{日期}`（见 `reportBodyParts` 那段注释）。 */
  const now = new Date()
  /** 这份报表自己那套主题的名字。它写在 `<html data-report-theme>` 上——**各套的颜色都在产物里**
   *  （见 `themeVarsCss`），这一个属性说是哪一套在用；读者在工具条上一拨换的就是它。
   *  **C4 起它可能是 `custom`**（作者逐格改过颜色时），那时产物里多出作者那一块变量。 */
  const themeName = artifactThemeName(report)
  /** 打开时的形态：**定义里的那条优先于调用方给的**——它在设计器里是作者明写的，
   *  而 `opts.view` 是导出面板的临时选择。都没有 = paged，与加这个字段之前逐字一致。 */
  const view = report?.report?.view ?? opts.view ?? 'paged'
  /** 正文里那几样由定义决定的东西（读者能拨的两颗、页名两项）——**与增量推送共用同一份**
   *  （`docBodyOpts`），否则推一次就退回默认值。 */
  const docOpts = docBodyOpts(report)
  /** 页名自 2026-10-17 起**恒出**（用户：「把分页名称删除掉，要一直显示，不需要切换」）：
   *  定义里那个旧键不再读；导出面板也不再问（页名恒出）。`opts.showPageNames` 只为内部/测试保留，
   *  不传 = 出。 */
  const showPageNames = { paged: opts.showPageNames, flow: opts.showPageNames }
  const empty = opts.empty ?? EMPTY_CELL
  // 有 cube 才出栏：控件与它的数据源必须同生共死（没 cube 的产物里一排拨不动的控件就是坏的）
  const cubes = opts.cubes ?? []
  const filter = cubes.length && opts.filters ? { cubes, labels: opts.filters } : undefined
  // 0 行那句跟着**产物里那几个词**走（`ReportFilterLabels` 是唯一一处）：没注标签的产物
  // 退回中文缺省，与分页条那句 `1 / 1`、工具条那几个词同一条口径。
  const noMatch = opts.filters?.noMatch ?? NO_MATCH_CELL
  // 合计行那句同一条口径：没注标签就退回中文缺省。**首屏正文与重画那段 runtime 必须拿到同一个串**
  // （一个走 `parts`、一个走 `filterRt`），所以在这里解一次、两处都用它。
  const totalsLabel = opts.filters?.totals ?? TOTALS_LABEL_CELL
  // 小计那句同一条口径，**也是模板**（`{name}` 换成组值）
  const subtotalLabel = opts.filters?.subtotal ?? SUBTOTAL_LABEL_CELL
  // 对比卡那四个表头同一条口径。**首屏正文与重画那段 runtime 必须拿到同一份**（与上面两句同理），
  // 所以在这里解一次、两处都用它——两处各解一次的话，拨一下筛选那几个表头会换一种说法。
  const compareLabel = opts.filters?.compare ?? COMPARE_LABELS
  // 表内搜索那两句同一条口径（`component.table.search` 的表才读得到）
  const searchLabel = opts.filters?.search ?? SEARCH_LABEL_CELL
  const searchNoneLabel = opts.filters?.searchNone ?? SEARCH_NONE_LABEL_CELL
  /** 「哪一态的页名关着」写在 body 上，交给 CSS 去收那排页签（它就是页面导航、上面写的也是页名）。
   *  不能在生成时决定：读者会在产物里切形态，而两态是分开配的。 */
  const nonameClass = [
    showPageNames.paged === false ? 'noname-paged' : '',
    showPageNames.flow === false ? 'noname-flow' : '',
  ].filter(Boolean).join(' ')

  const parts = reportBodyParts(report, values, {
    empty: opts.empty,
    noMatch,
    totalsLabel,
    subtotalLabel,
    compareLabels: compareLabel,
    searchLabels: {
      search: searchLabel,
      searchNone: searchNoneLabel,
      rowsTotal: opts.filters?.rowsTotal ?? ROWS_TOTAL_CELL,
      pageSize: opts.filters?.pageSize ?? PAGE_SIZE_CELL,
    },
    interactive: true,
    ui: opts.ui,
    // 工具条上读者能拨的两颗（主题那排、分页/瀑布那排）。锁上的那几颗**整排不出**——
    // 不出 = 读者改不了，比出一颗点了没反应的按钮强。
    // **不再挂 cube 的脸色**：浮层那套机器（popEl / openFor / placePop）已经搬进上面那段
    // 「主题运行时」——它是无条件内联的。早先它长在筛选运行时里，于是这颗按钮的存亡取决于
    // 「这一帧 cube 到了没有」：预览里 cube 是异步取回来的，任何一次重渲染（切形态、切页、
    // 进全屏）落在数据还没到的那一帧，按钮就**没被画出来**——看着就是「偶现消失」。
    reader: docOpts.reader,
    showPageNames,
    filterBar: filter,
    frozen: opts.frozen,
    now,
  })
  const charts = reportCharts(report, values, opts.lang)
  /** 逐组件的展开方式（烘进 runtime 的那一份，§6.6）。**这里也算一遍**：容器壳出不出现由它
   *  自己说——真配了「抽屉 / 弹窗 / 页面」步才摆壳。两处同源，所以不会出现「壳在、永远不开」或反过来。
   *  **`弹窗` 与 `页面` 也在名单上**（P2 / 2026-09-23 起）：它们不是「另一种东西」，只是同一个
   *  壳的另外两种几何——漏一个的症状是「面板里选得到、点下去什么都不出」。
   *  **链尾步不用另算**：它的 `how` 就是这三个词之一，所以点到底那一下也在这一支里。 */
  const hows = drillHowsOf(report)
  const boxed = Object.keys(hows).some((id) => hows[id].some((h) => drillIsBoxHow(h)))
  const filterRt: RuntimeFilter | undefined = filter
    ? {
        cubes,
        empty,
        noMatch,
        totals: totalsLabel,
        subtotal: subtotalLabel,
        headAlign: report.report?.headAlign,
    numberFormats: report.report?.numberFormats,
    // hover 那套（格式化 + 主题样式）现在是**每张图都用**的，没有开关了（见 `hoverFormatJs`）
        legendAlign: report.report?.legendAlign,
        compare: compareLabel,
        search: searchLabel,
        searchNone: searchNoneLabel,
        selection: selectionOf(report.filters),
        labels: filter.labels,
        dimsFloor: dimsFloorOf(report),
        drillHows: hows,
        boxSteps: boxStepsOf(report),
        stepActs: stepActsOf(report),
        panelScopes: panelScopesOf(report),
        detailIds: detailIdsOf(report),
        mFilters: measureFilterDefsOf(report, cubes),
        // 类型名从调用方注进来的那份拿（`ui.types`，见 `ReportToolbarLabels.types`）。
        // **用 `opts.ui ?? TOOLBAR_LABELS`**：与工具条、主题那几处同一个出处——
        // 四个调用点只要照旧各取一次 `reportToolbarLabels()`，这里就自动齐了。
        titles: drillTitlesOf(report, { types: (opts.ui ?? TOOLBAR_LABELS).types }),
        // 插值底稿**逐页**给，连**视图页**一起：容器里的文本块也要跟着钻（§5.3）。
        // `vpages` 是显示面，视图页不在里面，所以这里走 `report.pages` 全量。
        textVars: Object.fromEntries((report?.pages ?? []).map((p) => [p.id, textVarsOf(report, p, now)])),
      }
    : undefined

  // 状态挂**外面这一层**：`__reportUpdate` 换掉的是里面那块 `#report-inner`，挂在被换节点上的
  // 状态每推一次就被抹一次（预览里改一次筛选，页签就跳回第一页）。工具条本身仍在 inner 里——
  // 它的页签是从 pages 推出来的，页增删改名后必须跟着换一份。
  // `class="flow"` 是**首屏**那一份（页间距那两条 CSS 认它，见 baseCss）：产物本来就以瀑布态交到
  // 读者手上时，静态这一份从头就在，不必等 Alpine 启动那一刻才补上；之后在工具条上拨
  // 「分页 / 瀑布」全归 `:class` 管，静态那个类它会自己摘。
  // `named` 同理必须静态：页间距 12 还是 24 由「这份产物出不出页名」定，而 `:class` 要等
  // Alpine 启动——晚一帧就是页与页先贴一下。
  // 它**与初始 view 无关**，两个态都要写：`named` 说的是「这份产物出不出页名」，那是构建期
  // 就定死的事实，而读者随时能在工具条上拨分页/瀑布。分页起手的产物拨到瀑布时页名会露出来，
  // 那一格就必须是 24——只挂在瀑布首帧上的话，拨过去的产物顶着 4 句页名却只留 12，挤成一团。
  // `:class` 只认它列出的键（Alpine 的 `setClassesFromObject` 只增删对象里的类，不动别的静态
  // 类），所以 `named` 拨来拨去也不会被摘掉，「分页」那一下它照样在，只是没有 `.flow` 去命中它。
  // 首帧那个 `flow` 跟着**同一个 `view`** 走（定义里的那条也算数）——只认 `opts.view` 的话，
  // 作者把打开时的形态定成瀑布的产物会「先按分页闪一帧、Alpine 启动才跳过去」。
  const cls = [view === 'flow' ? 'flow' : '', parts.named ? 'named' : ''].filter(Boolean).join(' ')
  const flowAttr = cls ? ` class="${cls}"` : ''
  // 首帧那个页 id 必须是**可见页**（§8 第 3、4 条）：
  // 视图页在正文里根本没有格子，`tab` 指向它 = 每一页都不满足 `x-show`，**首屏一片空白**
  // （这条最阴：症状看起来像产物坏了）；而「第一页是视图」是作者很自然会摆出来的顺序。
  // 调用方给的 `opts.tab`（设计器预览传的是**当前正在编辑的那一页**）不在可见页里就退回首页：
  // 作者在编辑一个视图时，预览该给他看读者会看到的那一页，而不是一份空产物。
  const vpages = visiblePages(report?.pages)
  const tab0 = opts.tab && vpages.some((p) => p.id === opts.tab) ? opts.tab : vpages[0]?.id || ''
  // 页脚与正文同在一个容器里（水印那行是**第二行**，同一个 `<footer>`，见 `footerHtml`）。
  const inner = `${parts.inner}\n${footerHtml(opts.footer, opts.watermark)}`
  const body = parts.tabbed
    ? `<div id="report-app" x-data="{ tab: '${esc(tab0)}', flow: ${
        view === 'flow'
      }, ${GO_METHOD} }"${flowAttr} :class="{ flow }" x-init="${WATCH_STATE}">${inner}</div>`
    : inner

  // data-theme="light"：报表观感不能随收件人的系统主题漂（Pico 的深色是媒体查询触发的）。
  // 唯独深色主题（夜幕 / 松林）要写 dark——那条属性管的是 Pico 自带的控件底色，而那两套产物里
  // 正好有筛选栏那几个 <select>：浅壳 + 深底，字色与底色当场反过来。
  // `data-report-theme` 是**我们自己的**那一份：各套的变量都在下面那块 style 里，它只说是哪一套。
  // 两个属性分开是因为管的东西不同——Pico 只有 light/dark 两档，而主题有十套。
  return `<!doctype html>
<html lang="zh-CN" data-theme="${theme.dark ? 'dark' : 'light'}" data-report-theme="${themeName}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
${runtime.pico}
</style>
<style>
${themeVarsCss(customTheme, themeName)}
${baseCss(g)}${extraCss(report, theme)}${opts.watermark ? `\n${watermarkCss()}` : ''}
</style>
</head>
<body${nonameClass ? ` class="${nonameClass}"` : ''}>
${opts.watermark ? `${watermarkComment(opts.watermark, now)}\n` : ''}${body}${boxed ? `\n<div class="sbox-mask" data-box-mask hidden></div>\n<div class="sbox" data-box data-kind="box" role="dialog" aria-modal="true" aria-labelledby="sp-box-title" tabindex="-1" hidden></div>` : ''}${opts.watermark ? `\n${watermarkHtml(opts.watermark)}` : ''}
<script>window.__REPORT_SNAPSHOT__ = ${jsLiteral({ report, values })}</script>
<script>${runtime.echarts}</script>
<script>${runtime.tablesort}</script>
${filterRt ? `<script>${datasetRuntimeSource()}</script>\n<script>${cellRuntimeSource(g)}</script>\n` : ''}<script>${runtimeJs(charts, opts.ui ?? TOOLBAR_LABELS, filterRt, { themes: runtimeThemesOf(customTheme, themeName), name: themeName, labels: themeLabelsOf(opts.ui ?? TOOLBAR_LABELS, customTheme) })}</script>
<script>${runtime.alpine}</script>
</body>
</html>
`
}

/* ---------------- 口令（§7 E1b） ---------------- */

/** 加密产物那一页引导页上的几个词。产物不发 i18n，生成时注进来——与 `ReportFilterLabels` /
 *  `ReportToolbarLabels` 同一条口径。 */
export interface ReportSealLabels {
  /** 标签页与引导页顶上那句（如「加密报表」）。**不含报表名**：这份文件的意义就是「没有口令的人
   *  看不了」，名字也不必白给（文件名是调用方挑的，那一路不归这里管）。 */
  title: string
  /** 那一行小字（「这份报表已加密，请输入打开口令」），同时是输入框的无障碍名字。 */
  prompt: string
  /** 那颗按钮（「打开」）。 */
  open: string
  /** 口令不对（AES-GCM 的认证标签对不上）。**是唯一能给出的诊断**——见 `sealRuntimeSource`。 */
  wrong: string
  /** 密文那一段本身不全 / 被改坏（结构都不完整，谈不上口令对不对）。 */
  broken: string
  /** 宿主没有 `crypto.subtle`：说清是什么坏了、该怎么办。 */
  unsupported: string
  /** 引导页的 `<html lang>`：决定系统字体的回退与断行（与 `ReportFilterLabels.locale` 同一条用意）。 */
  locale: string
}

/** 一份加密产物的信封：口令 !== 密钥，所以 salt / 轮数必须跟着文件走；iv 每次生成都新取。 */
interface SealEnvelope {
  /** 信封自己的版本。以后换算法时靠它分流（**不做**「静默按新算法解不开旧文件」那种事）。 */
  v: 1
  /** PBKDF2 的轮数。**跟着文件走**，所以以后调它不会让已经发出去的文件打不开。 */
  iter: number
  salt: string
  iv: string
  ct: string
}

/** PBKDF2 的轮数。**只有这一处**（生成期写进信封，引导页读信封里的那个数）。 */
const SEAL_ITER = 200000

/** `crypto.subtle` 在不在。缺了就是**整个宿主不对**（WebView2 / 现代浏览器里恒在），
 *  报错要能看出是这个——一个只写着 `undefined is not an object` 的错误帮不上任何忙。 */
function sealSubtle(labels: ReportSealLabels): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error(labels.unsupported)
  return subtle
}

/** 口令 + salt → AES-GCM 256 的密钥（PBKDF2-SHA256，轮数由调用方给）。
 *
 *  引导页那一段里**另有一份逐字同义的**（它是 `toString()` 内联的，必须自包含）：两边的参数
 *  差一个字，症状就是「口令明明是对的却打不开」。钉住它的是 spec 的往返那条——拿产物里那段
 *  脚本去解产物里那段密文。 */
async function sealKey(passphrase: string, salt: Uint8Array, iter: number, labels: ReportSealLabels): Promise<CryptoKey> {
  const subtle = sealSubtle(labels)
  const base = await subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey'])
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: iter, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt', 'encrypt'],
  )
}

/** 把一份**拼好的产物**封成「打开要口令」的那一页（§7 E1b.1）。留空 / 不写 = 不加密（调用方那
 *  一层判，见 `runReportExport`）。
 *
 *  加密的是**整份产物字符串**：正文、内嵌的 cube、运行时全在里面，所以密文之外**一个字都不留**
 *  ——「哪些数据在文件里」这件事从此不需要一份清单（原稿那条「正文 + cube 的 base64 拼一个 JSON」
 *  是把它们当成两处存放的，实际上 cube 就内嵌在那份 HTML 里，分开装等于同一份数据存两遍、
 *  还多一处会漏的地方）。
 *
 *  **每次生成都新取 salt 与 iv**：固定 salt 会让同一个口令的两份产物产生同一把密钥（破了一份
 *  等于破了两份）；固定 iv 在 GCM 下更严重（同密钥同 iv 的两份密文异或一下就抵消掉密钥流）。
 *
 *  **这一步在最后**：先按版式/裁份那几个选项把产物拼好，再整份封进去——所以「裁过 + 加密」
 *  天然是叠着的（密文里那份就是裁过的那份，源码里两页都不在）。 */
export async function sealHtml(html: string, passphrase: string, labels: ReportSealLabels): Promise<string> {
  const subtle = sealSubtle(labels)
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16))
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const key = await sealKey(passphrase, salt, SEAL_ITER, labels)
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, new TextEncoder().encode(html))
  return sealShellHtml(
    { v: 1, iter: SEAL_ITER, salt: bytesToBase64(salt), iv: bytesToBase64(iv), ct: bytesToBase64(new Uint8Array(ct)) },
    labels,
  )
}

/** 引导页那点自带的样式。**不是 `baseCss`**（§7 E1b.2）：那一大套在密文里，而这一页要在解密
 *  **之前**就能看。系统字体、居中一张卡，深浅色各一套，没有任何要下载的东西。 */
function sealShellCss(): string {
  return `:root{color-scheme:light dark;--fg:#1f2329;--bg:#f5f6f7;--card:#fff;--line:#e5e6eb;--muted:#86909c}
@media (prefers-color-scheme:dark){:root{--fg:#e5e6eb;--bg:#17171a;--card:#232324;--line:#333;--muted:#8a8a8a}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--fg);
font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei","PingFang SC",sans-serif;padding:24px}
main{width:100%;max-width:360px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:24px}
h1{margin:0 0 8px;font-size:16px}
p{margin:0 0 16px;color:var(--muted)}
form{display:flex;gap:8px}
input{flex:1;min-width:0;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit}
input:focus{outline:2px solid #4080ff;outline-offset:-1px;border-color:#4080ff}
button{padding:8px 16px;border:0;border-radius:8px;background:#4080ff;color:#fff;font:inherit;cursor:pointer}
.msg{margin:12px 0 0;color:#f53f3f}
[hidden]{display:none}`
}

/** 引导页（§7 E1b.2）：一个输入框 + 一颗按钮 + 一行小字。零外部依赖、零网络请求。 */
function sealShellHtml(sealed: SealEnvelope, labels: ReportSealLabels): string {
  return `<!doctype html>
<html lang="${esc(labels.locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(labels.title)}</title>
<style>${sealShellCss()}</style>
</head>
<body>
<main>
<h1>${esc(labels.title)}</h1>
<p>${esc(labels.prompt)}</p>
<form id="sp-seal-form">
<input id="sp-seal-pass" type="password" autocomplete="current-password" aria-label="${esc(labels.prompt)}" autofocus>
<button type="submit">${esc(labels.open)}</button>
</form>
<p class="msg" id="sp-seal-msg" role="alert" hidden></p>
</main>
<script>${sealRuntimeSource(sealed, labels)}</script>
</body>
</html>
`
}

/** 引导页那几行脚本（§7 E1b.2）。**自包含**：只用 `crypto.subtle` 与核心 DOM（`document` /
 *  `atob` / `TextDecoder`），不引任何库、不借产物那套表单样式，也**不发一个网络请求**。
 *
 *  写成 `toString()` 内联（与 `datasetRuntimeSource` / `cellRuntimeSource` 同一个用意）：这一段
 *  **只有一份实现**，改了这里就是改了产物；数据（信封与那几个词）按那份 runtime 的惯例摆在
 *  同一个 `<script>` 前面，靠同一段脚本作用域里的名字接上。
 *
 *  解出来的那份 HTML 用 `document.write` 换上——**不跳转、不换 URL**，标签页与 `file://` 的
 *  那些假设（相对路径、打印、书签）都不受影响。
 *
 *  挂在 `globalThis.__spSealOpen` 上：按钮走它，`report-export.spec.ts` 也走它（这一页没法在
 *  单测里「点一下」，往返那条判据就是把这个函数拿出来直接喂口令）。
 *
 *  **口令错为什么只能给出「口令不对」这一种答案**：密文里没有任何可以「先比一下」的东西——
 *  AES-GCM 的认证标签要么过要么不过，这正是它安全的原因。而**不做次数限制**：本地文件上的
 *  次数限制改一下 JS 就绕过了，只会给用户一个「有防护」的错觉（§7 E1b.2）。 */
function sealRuntimeSource(sealed: SealEnvelope, labels: ReportSealLabels): string {
  /** 信封与那几个词**当参数传进来**（`(${fn})(…)` 那种写法，与 `datasetRuntimeSource` 把常量
   *  单独摆成 `var` 行同一个用意）：这一段必须自包含，名字只能从自己这一层拿。 */
  function sealBoot(SEAL: SealEnvelope, L: { wrong: string; broken: string; unsupported: string }): void {
    const g = globalThis as unknown as { __spSealOpen?: (pass: string) => Promise<string> }
    const doc = document as Document
    const msg = doc.getElementById('sp-seal-msg')
    const form = doc.getElementById('sp-seal-form')
    const input = doc.getElementById('sp-seal-pass') as HTMLInputElement | null

    const show = (text: string): void => {
      if (!msg) return
      msg.textContent = text
      msg.hidden = false
    }
    /** base64 → 字节。`atob` 是 HTML 标准里就有的东西（不是要去下载的库），与 `crypto.subtle`
     *  一样属于「宿主一定有」的那一小撮。给的是 `ArrayBuffer`（`BufferSource` 认它，
     *  少一次 `Uint8Array<ArrayBufferLike>` 与 `BufferSource` 之间的类型拉扯）。 */
    const b64 = (s: string): ArrayBuffer => {
      const bin = atob(s)
      const out = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
      return out.buffer as ArrayBuffer
    }
    const fail = (kind: string): Error => Object.assign(new Error(kind), { spSeal: kind })

    /** 口令 → 那份产物（口令不对 / 文件坏了 / 宿主不支持都从这里抛）。 */
    const open = (pass: string): Promise<string> => {
      if (!SEAL || !SEAL.ct || !SEAL.salt || !SEAL.iv || !(SEAL.iter > 0)) return Promise.reject(fail('broken'))
      const subtle = globalThis.crypto?.subtle
      if (!subtle) return Promise.reject(fail('unsupported'))
      return subtle
        .importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey'])
        .then((base) =>
          subtle.deriveKey(
            { name: 'PBKDF2', salt: b64(SEAL.salt), iterations: SEAL.iter, hash: 'SHA-256' },
            base,
            { name: 'AES-GCM', length: 256 },
            false,
            ['decrypt'],
          ),
        )
        .then((key) => subtle.decrypt({ name: 'AES-GCM', iv: b64(SEAL.iv) }, key, b64(SEAL.ct)))
        .then((buf) => new TextDecoder().decode(buf))
    }
    g.__spSealOpen = open

    if (form && input) {
      form.addEventListener('submit', (e) => {
        e.preventDefault()
        if (msg) {
          msg.hidden = true
          msg.textContent = ''
        }
        open(input.value).then(
          (html) => {
            doc.open()
            doc.write(html)
            doc.close()
          },
          (err: { spSeal?: string }) => {
            const kind = err && err.spSeal
            show(kind === 'broken' ? L.broken : kind === 'unsupported' ? L.unsupported : L.wrong)
          },
        )
      })
    }
  }
  return `(${sealBoot.toString()})(${jsLiteral(sealed)}, ${jsLiteral({ wrong: labels.wrong, broken: labels.broken, unsupported: labels.unsupported })});`
}

/** 打印页 HTML：与 HTML 快照**同源同排版**（共用 baseCss 与同一组局部渲染器），差别只有三处：
 *  1) 图表换成 2× 位图（`chartImages`，由 `renderChartDataUrls` 出，与 PNG 长图**同一份像素**）。
 *     打印页因此是**纯静态的**：没有 echarts、没有 Alpine、不分页 —— 打印窗口可以真隐藏。
 *  2) 多一块打印流式规则（断页），并在 load 后把 document.title 置成哨兵，供 Rust 侧等就绪。
 *  3) 不做交互（interactive=false）：多页全展开，页签栏与分页条都不出。
 *
 *  正文里**没有报表名**——和快照一样：名字在工具条左端（纸上的对应物是文件名与 `<title>`）。
 *  每页叫什么由**页顶**那句 `.ptitle` 报（快照瀑布态那句，见 `pageHtml`）。
 *
 *  非图表内容（KPI / 表格 / 正文）在 PDF 里仍是**矢量文字**：可选中、可搜索、缩放不糊。 */
/** 长图与打印页**不该有筛选器**：那是交互件，一排拨不动的控件在静态画布上没有意义——两个渲染器
 *  本来就不画它（见 `report-image.drawCell` 与下面 `filter` 那一支）。可**格子还占着版面**：
 *  栅格按 `layout` 定位，卡片照旧待在原处，于是那一片空着，看着像渲染坏了。
 *
 *  这里把筛选器格子整个摘掉，并把因此**整行都没人占**的行收掉（新 y = 它上面还被人占着的行数）。
 *  只收纵向：筛选器与别的卡片并排时，那一行的其余卡片照旧、只在横向留白——横向重排会动到用户
 *  摆好的版式，不做。
 *
 *  返回的是**副本**，调用方那份 doc 不动（同一次导出里它还要给别的面用；快照那一面更要原样带上
 *  筛选器，产物里那条栏就是它的命根子）。 */
export function withoutFilterCells(doc: ReportDoc): ReportDoc {
  const pages = (doc.pages ?? []).map((page) => {
    const all = page.components ?? []
    const kept = all.filter((c) => c.type !== 'filter')
    if (kept.length === all.length) return page
    const rows = new Set<number>()
    for (const c of kept) for (let r = c.layout.y; r < c.layout.y + c.layout.h; r += 1) rows.add(r)
    const index = new Map([...rows].sort((a, b) => a - b).map((r, i) => [r, i]))
    return {
      ...page,
      components: kept.map((c) => ({ ...c, layout: { ...c.layout, y: index.get(c.layout.y) ?? c.layout.y } })),
    }
  })
  return { ...doc, pages }
}

export function printHtml(
  report: ReportDoc,
  values: SnapshotValues,
  chartImages: Record<string, string>,
  opts: {
    footer?: string
    empty?: string
    totals?: string
    subtotal?: string
    compare?: CompareLabels
    layout?: ReportLayoutMode
    showPageNames?: boolean
    /** **水印 / 追溯**（§7 E1c.2）：与快照**同一处**（`footerHtml` / `watermarkHtml`）——
     *  PDF 是打印页存出来的，所以这一处改完 PDF 跟着就好。 */
    watermark?: ReportWatermark
  } = {},
): string {
  const title = report?.report?.name || '工位搭子'
  const empty = opts.empty ?? EMPTY_CELL
  const theme = themeOfDoc(report)
  const customTheme = extraThemeOfDoc(report)
  /** 这一份打印页当前用的是哪套（`data-report-theme` 与 `themeVarsCss` 都读它）。 */
  const themeName = artifactThemeName(report)
  // 这套产物的页几何（第 1 期）：打印页与快照**共用同一个 `baseCss`**，所以两边的几何必须
  // 从同一处来——各算各的就会出「快照上是 A4、打印出来是报表版面」那种两边都说得通的坏法。
  const g = geometryOfDoc(report)
  const body = reportBodyHtml(report, values, {
    empty,
    // 打印页与快照共用一个渲染器：合计那句也得跟着调用方注入的语言走，不然英文界面上
    // PDF 里印的是「合计」而屏幕上写 Total（`empty` 那条同源）
    totalsLabel: opts.totals,
    subtotalLabel: opts.subtotal,
    compareLabels: opts.compare ?? COMPARE_LABELS,
    interactive: false,
    // 打印页是**连排**的（纸没有页签栏），所以它那一份只认 `flow`；`paged` 在这一面无从谈起
    // （bar 根本不渲染）。
    showPageNames: { flow: opts.showPageNames },
    // **不给 `filterBar`**：打印页没有运行时，一排拨不动的控件比不出一条更像坏了——与「今天 PDF
    // 里没有筛选栏」逐字一致。没有它，画布上那个筛选器格子也整格不出（见 `componentHtml`）。
    // 位图缺失就退回占位文案：宁可少一张图，也不能让格子空着。
    // 位图本来就是按卡片内宽 × (cellHeight(h) - 40) 渲染的，按同尺寸摆进去不会变形。
    // `row` 是本层行距：窗口里的图矮一点，容器也得跟着矮，不然会把位图拉变形。
    chartRenderer: (comp, _result, row) => {
      const src = chartImages[comp.id]
      if (!src) return `<div class="muted">${esc(empty)}</div>`
      return `<img class="chart-img" style="width:100%;height:${chartBoxPx(comp, row)}px" src="${src}" alt="">`
    },
  })

  return `<!doctype html>
<html lang="zh-CN" data-theme="${theme.dark ? 'dark' : 'light'}" data-report-theme="${themeName}">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>
${themeVarsCss(customTheme, themeName)}
${baseCss(g)}${extraCss(report, theme)}${opts.watermark ? `\n${watermarkCss()}` : ''}
${printCss(opts.layout ?? 'paged', opts.showPageNames !== false, g)}
</style>
</head>
<body>
${opts.watermark ? `${watermarkComment(opts.watermark, new Date())}\n` : ''}${body}
${footerHtml(opts.footer, opts.watermark)}${opts.watermark ? `\n${watermarkHtml(opts.watermark)}` : ''}
<script>window.addEventListener('load',function(){document.title='${PRINT_READY_TITLE}'})</script>
</body>
</html>
`
}
