/** 手工可视化设计器（BI 这一轮的 P3）。
 *
 *  存在的理由就一条：**AI 能写的字段，人也能改**。上一版只有 `ReportLayoutEditor`（拖拽/缩放版式），
 *  新建报表、加组件、换图型、改数据绑定全都得让 AI 重出一遍——那不叫 BI。这里把三栏补齐：
 *  左组件面板 / 中 12 列画布 / 右属性面板，改的仍是**同一份 report JSON**（`data.query` 那套 DSL
 *  一字不动），所以手工点出来的与 AI 写出来的可以互相接手（用户的三条约束之一）。
 *
 *  三处有意的分工，别在这里重写：
 *  - 栅格规则（越界/重叠/吸附）在 `lib/report-layout.ts`；文档级增删改在 `lib/report-design.ts`；
 *    本文件只负责「把指针位移与控件事件喂给那些纯函数」+ 画出来。
 *  - 协议字段 → 编辑面的清单在 `report-design.FIELD_EDITOR`，由 spec 守着与 sidecar 对得上。
 *  - 预览态直接跑 `ReportPreviewFrame`（即导出那份 `snapshotHtml` 产物），不另做一套预览渲染；
 *    它只顶掉**画布那一栏**——右栏两种模式下都在，切一次模式不该让人重新找控件。
 *  - 屏幕上是**两栏**（画布 | 右栏）。原来上面还有一条通栏工具条，2026-10-09 拆了：
 *    模式与「导出 ⌄」进了头卡片、撤销/重做进了标题栏（`PreviewToolbar` 的 `editor` 口）、
 *    保存改成自动（改完 600ms 防抖；走之前冲一次，与 iCook 那条写回同一套规矩），其余
 *    （页面 / 视图 / 版式 / 主题）进了右栏「页面」tab（原「设置」，2026-10-09 改名）。
 *
 *  三块区域（组件 / 画布 / 属性）共用 `PANE` 那套外壳与同一个 12px 间距：改间距只改 `PANE`。
 *  画布那块落的是 `theme.page.bg`，与导出件的页面底色同色——所以屏幕上的卡片边界在导出里也在。
 *
 *  **保存链路**复用 `saveReportDraft` → reportSave → 重出三件套 + 落树，与 AI 报表同一条路，
 *  所以手工报表一样有版本历史、一样能回退、一样能分享。零模型调用 ⇒ 零计费。
 *  校验失败是**返回值**不是抛错（`errors[].path` 要带回来贴到具体字段上），这是设计器与校验器
 *  之间唯一的接口——所以这里不能想当然地 try/catch 掉。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { reportArtifactLabels, reportFilterLabels, reportSealLabels, reportToolbarLabels } from '../i18n'
import { Button, ConfigProvider, Empty, Modal, Popconfirm, Segmented, Tabs, Tooltip, message, theme as antdTheme } from 'antd'
import { CloseCircleOutlined, CloseOutlined, EditOutlined, ExclamationCircleOutlined, PlusOutlined, } from '@ant-design/icons'
import { DndContext, PointerSensor, useDraggable, useSensor, useSensors } from '@dnd-kit/core'
import { getProject, importDataset, inspectDatasetById, queryDatasetById, saveReportDraft } from '../client-api'
import { MAX_IMAGES, countImages } from '../lib/report-picture'
import { pickImageData } from '../lib/report-image-pick'
import {
  clampPanelResize,
  colPitchOf,
  flowInsert,
  inBounds,
  MAX_LAYOUT_H,
  moveRect,
  resizeRect,
  RESIZE_CORNERS,
  ROW_PITCH,
  sameLayout,
  type ResizeCorner,
} from '../lib/report-layout'
import { type ReportEditView } from '../lib/report-edit-view'
import { EDGE_MAX, EDGE_MIN, EDGE_SCROLL } from './ICanvasEditor'
import {
  addComponent,
  addPanelAt,
  docDirty,
  filterCellLossOf,
  fitPanelHeights,
  fitPanelsOver,
  insertFilterCell,
  moveComponentToPage,
  landMovingByOrder,
  packFlowPinned,
  pasteComponents,
  outputMeasureColumns,
  patchComponent,
  clampLayouts,
  clearPanelFilterRefs,
  patchQuery,
  removeComponent,
  removeFilterCell,
  removePanel,
  reparent,
  separatePanels,
  setLayouts,
  setTableColumn,
  setPanelStyle,
  wrapPanel,
  type ReportFields,
  setReportMeta,
} from '../lib/report-design'
// 撤销 / 重做：草稿与两个栈是同一条状态原子（见那个模块的注释），这里只做接线。
import { canRedo, canUndo, emptyEdit, recordEdit, redoEdit, undoEdit, type EditState } from '../lib/report-history'
import { lastSeenPage, rememberReportPage } from '../lib/report-view-prefs'
import { issueGroups, sourceIssuesOf } from '../lib/report-issues'
import {
  headerBandPx,
  declaredOwnerOf,
  innerRowPitch,
  layerColPitchOf,
  layerPlacementOf,
  layerRowPitchOf,
  pageBoxOf,
  panelChildrenOf,
  panelFrames,
  PANEL_PADX,
  PANEL_RADIUS_PX,
  PANEL_TITLE_LINE,
  PANEL_TITLE_PX,
  PANEL_TITLE_RADIUS_PX,
  placementOf,
  rectPx,
  renderLayerOf,
  type PanelFrame,
} from '../lib/report-panels'
import {
  addSource,
  datasetIdOfComponent,
  extraQueries,
  fieldsOfInspect,
  fieldsOfJoined,
  filterHits,
  isTextSource,
  JOIN_ROW_WARN_RATIO,
  joinOfSource,
  joinsOf,
  pickableSources,
  queryForSource,
  queryKeyOf,
  pivotDim,
  pivotTotalsSpecOf,
  rebindComponent,
  removeSource,
  reorderSource,
  setSourceJoin,
  sheetOfComponent,
  sourceIdOfComponent,
  sourceIdOfTable,
  sourceFileMap,
  sourceNameOf,
  sparkSpecOf,
  subtotalsSpecOf,
  totalsSpecOf,
  type SourceFields,
} from '../lib/report-sources'
import {
  compileFilters,
  filterAlignOf,
  filterOpOf,
  filterValignOf,
  initialFilterState,
  MAX_IN_VALUES,
  setFilters,
  type FilterState,
  type FilterValue,
} from '../lib/report-filters'
import { drillStampChains, reportViews, visiblePages } from '../lib/report-drill'
import { ReportFilterBar } from './ReportFilterBar'
import { ReportFilterPanel } from './ReportFilterPanel'
import { applyMeasureHaving, cubeDimGrain, cubeDimNames, cubePivotTotalsFor, cubeSubtotalsFor, cubeTotalsFor, cubeValuesFor, measureHavingOf, reduceComponent, sparkSeries } from '../lib/report-dataset'
import { withPivotTotals, withShare, withSpark, withSubtotals, withTotals, GAP_PX, GRID_COLS, SUBTOTAL_LABEL_CELL, TOTALS_LABEL_CELL, type CellValues } from '../lib/report-chart'
import { CUSTOM_THEME_NAME, REPORT_THEMES, artifactThemeName, editorThemeName, themeNameOf, themeOfDoc, type ReportTheme } from '../lib/report-theme'
import { textVarsKey, textVarsOf, type ReportTextVars } from '../lib/report-text'
import { overlayContainer, panelOverlayContainer } from '../lib/overlay-container'
import { onScrollbar } from '../lib/scrollbar-hit'
import { isTyping } from '../lib/typing-guard'
import type { ReportLayoutSource } from '../lib/report-actions'
import { panelScopesOf, scopedSelection, type SnapshotValues } from '../lib/report-export'
import { stem, basename } from '../lib/path'
import type {
  DatasetInspectResult,
  DatasetQuerySpec,
  DimensionKind,
  ReportCardStyle,
  ReportComponent,
  ReportComponentType,
  ReportChartType,
  ReportDoc,
  ReportAlign,
  ReportNumberFormat,
  ReportFilter,
  ReportLayout,
  ReportPage,
  ReportPanel,
  ReportSaveIssue,
  ReportSource,
  ReportSourceJoin,
  ReportSpark,
  ReportVAlign,
} from '../lib/office-client'
import type { RunRecord } from '@gongweidazi/shared'
import type { ProjectFileItem, ProjectGroup } from '@gongweidazi/local-api'
import { FilePickerModal } from './FilePickerModal'
import { formatsWithDefault, headSpecOf } from '../lib/report-cell'
import { fitTableHeights } from '../lib/report-auto-height'
import { chartTableSpecOf } from '../lib/report-extra'
import { CARD_RADIUS, CardHead, Cell, ReportCard, ReportGrid, type CompState } from './ReportCanvas'
import { cardStyleOf, styleLookOf } from '../lib/report-component-types'
import { ReportPreviewFrame } from './ReportPreviewFrame'
import { ReportPropertyPanel, type FieldStatus } from './ReportPropertyPanel'
/* 右栏那三个面共用的构件与刻度（`Block` / `BOX` / `Text` 三档 / `RemoveButton`…）。
 *  **这一栏里不许再写裸的 flex 宽度与字号**：数据源那几行从前是第三份手写样式，
 *  同一个「删除」在三个文件里三个尺寸。 */
import { AddButton, Block, BOX, FILL, GAP, HANDLE_COLOR, RemoveButton, TEXT } from './ReportPanelKit'
/* 选中环与**八颗手柄**那一套**皮**（主色 / 手柄边长 / 八颗落点）：与试卷画布（`.ick`）共用一份。
 *  这一份里没有族分支，两边各挂各的事件（报表走 dnd-kit、画布自己处理指针）。 */
import { HANDLE_STYLE, SELECT_ACCENT, cornerStyle } from './SelectionChrome'
/* 三块区域的**外壳刻度**（分栏宽度 / 面板外框 / 两条侧栏的标题栏）与文档那份设计器共用一份：
 *  那里面同样写不出一个 `if (family === …)`，见 `DesignerChrome` 的文件头。 */
import { PANE, RIGHT_W } from './DesignerChrome'
/** 页签那一排（点一下切页、拖一下改序）**三个设计器共用一份**：这一份里没有族分支，
 *  两个设计器各挂各的页与提示语（见那个文件的头注释）。 */
import { REPORT_EXPORT_ITEMS, RailExportMenu, exportMenuItems } from './artifact-export'
import { ArtifactExportModal } from './ArtifactExportModal'
import { ReportSettingsPanes, type ReportOutputSettings } from './ReportSettingsModal'
import { reportExportKindOfKey, runReportExport, type ReportExportKind, type ReportExportOptions } from '../lib/report-actions'
import { artifactJsonPathOf } from '../lib/artifact-run'
import { FileKindIcon } from './FileKindIcon'
import type { PreviewEditorHandle } from './PreviewToolbar'
import { CanvasAiCard } from './CanvasAiCard'
import { reportAiContext } from '../lib/report-ai-context'
import { createPortal } from 'react-dom'
import { ReportPalette } from './ReportPalette'
/* 右栏那几列行的**纵向拖拽排序**（筛选器 / 维度 / 度量三处共用，这里是第四处：数据源那一列）。
 *  不自己写一套：让位策略、手柄长相、拖起来那一枚的样子只要有一处不同，用户就会读成
 *  「这两块不是一回事」。 */
import { DragHandle, DragHandleSlot, SortableItem, SortableList } from './SortableList'
import { ReportJoinModal, type ReportJoinInit, type ReportJoinPick } from './ReportJoinModal'
import { ReportJoinViewModal, type JoinViewTarget } from './ReportJoinViewModal'
import { ReportSourcePreviewModal, type SourcePreviewTarget } from './ReportSourcePreviewModal'

export type DesignerMode = 'edit' | 'preview'
/** **画布**怎么摊开：`paged` 一次一页（切页走右栏「页面 → 页面管理」，工具条那排页签 2026-10-09 拆了）；
 *  `flow` 全篇连排，一条滚动条拉到底。
 *  产物工具条上那颗同名控件管的是**产物**那一栏，与此处互不影响——见 ReportPreviewFrame 顶上那段。
 *  **导出**面板也画同一颗分段控件（`ReportOutputSettings`）。 */
export type DesignerView = 'paged' | 'flow'

/** 一次拖拽是**哪只手**开始的。整窗口拖动与多选拖动走的是同一条路（见 `movingIds`），
 *  所以这里只比卡片多出 `panel` 一种。
 *
 *  **缩放窗口不另立一种**：拖的是窗口还是卡片，`resize` 那条路自己从 `page.components` 里
 *  查得出来（`clampPanelResize` 只在查出来是窗口时才套），多一种 kind 就是同一件事两个分支。 */
type DragData =
  | { kind: 'move'; compId: string }
  | { kind: 'resize'; compId: string; corner: ResizeCorner }
  | { kind: 'panel'; panelId: string }

/** 幽灵浮层里的一件（2026-10-15）。尺寸与相对偏移都是**按下那一刻从 DOM 量的**（屏幕像素）：
 *  网格的 gap/行高那笔账只该有一份，另算一套公式迟早差几个像素（而幽灵与真卡片差几个像素，
 *  屏幕上就是「拎起来那张和放着那张不一样大」）。 */
interface DragGhostItem {
  comp: ReportComponent
  /** 这一件当时的**像素**盒子（宽高） */
  w: number
  h: number
  /** 它相对**主拖那一件**左上角的偏移（多选/窗口时几件一起浮） */
  dx: number
  dy: number
}

interface DragState {
  compId: string
  /** 这一批**一起走**的全部卡片（整窗口拖动 = 窗口自己 + 它底下的全部卡片；拖多选里的一张 =
   *  整个多选）。渲染时按这张表判定「谁在动」，与 `rects` 一起决定画哪儿、要不要抬到最上层。 */
  movingIds: string[]
  /** 整窗口拖动时是哪一个窗口在走（单张/缩放没有）。框据此跟着高亮、也据 `valid` 变红。 */
  panelId?: string
  /** **搬运工此刻跟指针在同一层吗**（第一百七十四轮）：不同层就是「要进框 / 要出框」那两下 ——
   *  这时**不画落点虚框**：虚框画在本层的栅格里，出框时它会缩在框内、尺寸换算还是本层的
   *  （用户 2026-10-15 截图：拖出来时框里出现一条又窄又长的虚线）。换层那两下以浮层跟手为准。 */
  sameLayer: boolean
  /** **落点虚框画在哪一层**（第一百七十八轮）：同层＝搬运工那一层；跳出到页＝`null`（画在页上）。 */
  slotLayer: string | null
  /** 虚框那一格（**在 `slotLayer` 那一层的单位里**）。 */
  slotRect: ReportLayout | null
  /** **Ctrl 那一趟要放进去的那只窗口**（第一百八十一轮）：渲染时把它的**内容区**框一下 ——
   *  归属会变，但没有提示的话作者不知道会落到哪儿。 */
  ctrlTarget?: string | null
  /** **搬运工住在哪一层**（2026-10-15 第一百六十五轮，用户：「窗口改成一样的」三层全一样）：
   *  `null` = 页那一层（顶层件），否则是**直接父窗口**的 id。
   *  🔴 让位、收流、落点虚框、原位占位**都按它分层** —— 子卡的坐标是相对父的，摆到页那一层的
   *  栅格里去就是「整页乱跳 + 子卡飞出框外」。 */
  layer: string | null
  /** 被拖的那几张 + 被它们推开的那几张：拖动过程中整批一起动，渲染时按这张表取版式 */
  rects: Record<string, ReportLayout>
  /** false = 这次真的放不下（越界，让位腾不出地方，或压住了窗口的边）——红框 + 松手弹回 */
  valid: boolean
  /** **幽灵浮层里画哪几件**（2026-10-15，用户口径「拖动的元件要置顶」）。有它＝这几件**不在
   *  网格里画**（`renderLevel` 跳过），改画在一只 `position:fixed` 的浮层上跟指针走、
   *  永远在最上层、也不会被任何容器的 `overflow:hidden` 裁掉；网格里原位只留一只**落点虚框**。
   *  ⚠️ 只有 `move`/`panel` 两档有；**`resize` 那一档没有** —— 改尺寸时你要看着它长，
   *  不是拎着它（见 `onDragStart` 里那一处分支）。 */
  ghost?: DragGhostItem[]
  /** **这一件此刻被「寄放」在哪一页上**（只在跨页拖动中出现，2026-10-15）。没有它时＝还在
   *  会话自己那一页（`DragSession.page`）。
   *
   *  🔴 连续视图里把卡拖到**另一页的栅格**上时要换宿主：模型在松手前不动，所以这一笔是**纯渲染**
   *  用的 —— 渲染那一趟按它把这几件从源页的树里摘掉、插进目标页的树（版式仍取 `rects`），
   *  于是「拖过去」看得见，而取消（Esc）什么都不用回滚。松手时才真写模型（`moveComponentToPage`）。
   *  ⚠️ 名单里可能是好几件（窗口跨页时＝框 + 它声明的子卡，它们跟着框走）。
   *  ⚠️ 装的是**组件对象本身**（不是 id）：渲染那一趟要拿它插进目标页的树，而**渲染里不许读 ref**
   *  （`sessionRef` 是 ref）——所以在这里就把该带的带上。 */
  host?: { pageId: string; comps: ReportComponent[] }
}

interface DragSession extends DragState {
  kind: 'move' | 'resize' | 'panel'
  /** 只有 `kind === 'resize'` 有：拖的是哪一角，决定动哪两条边（见 `resizeRect`） */
  corner?: ResizeCorner
  /** 主拖那一张的起点：吸附与格位移都按它算 */
  base: ReportLayout
  /** 每一张搬运工**各自的**起点。新矩形 = 各自起点 + 主拖那张吸附后的**格位移**——
   *  各算各的吸附会让整批之间的相对位置一格一格地漂，几趟下来就不再是原来那个版式了。
   *
   *  ⚠️ **D3.4 起这一条只管同一层的多选**：各层列宽不同（`layerColPitchOf`），跨层的搬运工
   *  按**各自那一层**的列宽吸附（见 `pitches`）——同层的解与从前逐位相同。 */
  bases: Record<string, ReportLayout>
  /** **页**那一层的列步进（像素，含 gap）。它管的是**看得见的行**那一套的外层容器（`visibleRows`
   *  自己的换算），以及「本层列宽查不到时」的兜底——让位的代价度量改用 `pitches[compId]`（D3.8：
   *  邻居如今保证同层，度量就该用那一层的列宽）。 */
  colPitch: number
  /** 每一张搬运工**自己那一层**的列步进（`layerColPitchOf`）。指针位移要除以**本层**的列宽：
   *  拿页的列宽去除窗口里那张卡的位移，症状是「在窗口里拖卡，卡跑得比鼠标快/慢」。 */
  pitches: Record<string, number>
  /** **页**那一层的行距（= `ROW_PITCH`）：本层行距查不到时的兜底。 */
  rowPitch: number
  /** 每一张搬运工**自己那一层**的行距（`layerRowPitchOf`）。与 `pitches` 是同一件事的两半：
   *  竖轴的指针位移要除以**本层**行距。窗口里的行距从 2026-09-25 起是
   *  `父层行距 − 2 × pad ÷ 内容区行数`，写死 60 的症状是「在窗口里上下拖，卡跑得比鼠标慢一点」。 */
  rowPitches: Record<string, number>
  /** 搬运工所在那一层的**成员 id 集**（含搬运工自己）。**让位**读的是它——相对坐标那一批不在
   *  这一层里，混进去比会算错、还会把页级格号写进相对字段。
   *
   *  **形式是 id 集而不是「一页」**（D3.8）：判据本身在 `report-layout` 里收口（`repelLayout*`
   *  的 `peers`），那边才能被单测钉住；调用方只回答「谁跟我一层」——层是哪一层只有
   *  `renderLayerOf` 判得出来，而 `report-layout` import 不到它（会成环）。
   *
   *  **「压着窗口」那条不看它了**（D3.8）：那件事要拿落点去和页上**每一个**窗口比（父就在别的
   *  层里），归 `dropTargetsOf` 在页坐标上判；这一份只管让位。 */
  layerPeers: Set<string>
  /** 那一层的**父窗口 id**（页级是 `null`）。只用来把「看得见的行」换算到本层的行号上
   *  （`visibleRowsIn`）——本层行号与页行号差着「父在页面里的第几行」那么多。 */
  layer: string | null
  page: ReportPage
  /** 起手那一刻量的**页栅格内容宽**。落点换算（`dropTargetsOf` / `reparent`）用它——拖动途中
   *  再量一次就是另一个数，而格位移全是用起手那一份算的。 */
  width: number
  /** 每个搬运工这一帧的**落点**：落在哪个窗口的内容区里（`null` = 落在页上）。`dropTargetsOf`
   *  顺手给出来的，`finish` 拿它去写关系（`reparent`）——**整批一起写**：多选拖进窗口时只写主拖
   *  那一张，另外几张就成了「画在窗口里、文档说在页上」，那正是 sidecar 反向校验要报的。 */
  drops: Record<string, string | null>
  /** **这一帧算出来的插入**（槽 ＋ 让位）：拖动中不再进 `drag.rects`（别人一格不动），
   *  松手那一下 `finish` 拿它落版 —— 「插入线在哪里，松手就落在哪里」。 */
  ins?: { slot: ReportLayout; shifted: Record<string, ReportLayout> } | null
  /** **松手那一刻每一件落在哪**（**源层**坐标；跨层那几件已经折回源层了，松手 `reparent` 再折出去）
   *  —— 主拖那件＝**线**，其余几件＝各自落点＋同一个吸附修正（不然主拖吸到线上、其余留在原地）。 */
  land?: Record<string, ReportLayout> | null
  /** 上一次算过的候选矩形：指针在同一格里挪时它不变，解也一模一样，不必重算 */
  lastRect?: ReportLayout
}

/** 「关联另一张表」那只弹窗现在在办哪件事（A1.4 / 2026-09-26 加「改」，同日加链）。
 *
 *  `add` 是**新配一条**（弹窗里主表、关联表都得挑）；`edit` 是**改某份源上那一条**——它得知道
 *  改的是谁（`sourceId`）与改**第几条**（`index`），所以把那条源的身份、下标与现成的那条关联
 *  一并带上（`ReportJoinInit`），弹窗拿它预填。两条路落进 `commitJoin` 时分的也是这一支。
 *
 *  **`index` 只在链上有用**：改第 k 条时，弹窗左边那列的候选列是**第 k−1 条之后那张视图**的
 *  （`prior`，见 `ReportJoinModal`）——不然第 2 条的左键根本选不出 `客户·区域` 这种名字，
 *  而它正是链上唯一写得通的写法。
 *
 *  **`add` 也可以带 `initial`**（2026-09-26，链上「再加一条」）：那是**已经配过关联的那份源上
 *  再接一条**——主表照旧是它、锁死，只是右表与键空着。它与 `edit` 的差别正是落笔处那一支：
 *  `edit` 换掉第 `index` 条，这一支**接在链尾**（`commitJoin` 的 add 那一支本来就按「同一张表
 *  已经有源就接在它上面」算，所以那儿一个字都不用改）。 */
type JoinFlow =
  | { kind: 'add'; initial?: ReportJoinInit }
  | ({ kind: 'edit'; index: number } & ReportJoinInit)

interface ReportDesignerProps {
  run: RunRecord
  source: ReportLayoutSource
  /** 保存成功：把**刚落盘的那个 run** 交出去（`reportPath`/`outputFiles` 都是新的，首次保存还会
   *  多出一份 `<名>.dataset`），父组件据此换掉本设计器的源、重挂预览，宿主据此更新产物索引。
   *  是异步的：**等它做完才置「已保存」**，否则中间那一帧会拿着旧 cube 归并数字。 */
  onSaved: (run: RunRecord) => void | Promise<void>
  /** **右栏底部那张 AI 小卡片**要的那一包（2026-10-09，iCook 同款）。`undefined` = 不挂 ——
   *  单测/单独用这个组件时不传它。
   *
   *  `beforeSend` 由**设计器自己给**（就是本文件的 `save`）：开跑前先把草稿落盘，否则模型读到的
   *  是上一次存的那份（屏上改了、盘上没有），改完写回来等于把刚敲的抹掉——与 iCook 那条同一个坑。 */
  /** **撤销栈的出口**（宿主给的 ref）：设计器每帧把自己那份填进去 —— 那两枚按钮从此长在
   *  预览面板的**顶部标题栏**里（用户口径 2026-10-09）。`undefined` = 不交出去。 */
  historyRef?: { current: PreviewEditorHandle | null }
  /** 撤销栈标志位变了叫一声，宿主据此重画那条标题栏（填 ref 本身不触发重画） */
  onHistoryChange?: () => void
  /** **右栏挂点**：给了就把配置面板 portal 进那一栏（宿主在 `ai-editor` 里留的 div）。
   *  没给 = 就地渲染（单测/单独用），布局与从前一样。 */
  panelEl?: HTMLElement | null
  /** 上来先停在哪个模式（缺省 `edit`）。两条入口的答案不一样，理由在宿主那边那条
   *  `designerIntent` 上：**自动进**（点开一份 `.irt`）停预览、**点名进**（「设计报表」）停编辑。
   *  ⚠️ 只在**挂载那一帧**读一次（`useState` 初值）——换文件时设计器会先卸载再挂载
   *  （见宿主的 `layoutSource` 清零），所以每一份都拿得到自己那个初值。 */
  initialMode?: DesignerMode
  ai?: {
    projectId: string
    file: ProjectFileItem
    projectFiles: ProjectFileItem[]
    projectGroups: ProjectGroup[]
    onOutputs: (run: RunRecord) => void
    onOpenFile: (file: ProjectFileItem) => void
    onFilesChanged: () => void
  }
  /** **这一份报表的身份**（`项目 id:文件 id`），只用来读写**这台机器上的**界面偏好
   *  —— 今天只有一件：上次看的是哪一页（`lib/report-view-prefs.ts`）。
   *  ⚠️ 不给 = 不记（单测、别的调用方照旧，行为与从前逐位相同）。 */
  fileKey?: string
}

/** 右栏「数据源」块尾那两颗按钮**各占一行、整宽**（见那一段的注释）。
 *
 *  `whiteSpace: 'normal'` + `height: 'auto'`：日韩那几档译名比中文长，整宽也未必排得下一行
 *  （块身内宽 240）；放开断行让它在词间断成两行，而不是把字戳出按钮。 */
const FULL_BTN: CSSProperties = {
  whiteSpace: 'normal',
  height: 'auto',
  minHeight: 24,
  lineHeight: '16px',
}

/** 没有数据源时那份 `dataSources`。**同一个数组反复用**：几个 effect 的依赖里有它，
 *  写成 `draft.dataSources ?? []` 每帧都是新引用，那些 effect 就每帧空转一遍。 */
const NO_SOURCES: ReportSource[] = []

/** 关联键那一枚胶囊（`左 = 右`）。**一条那条路与链上每一条都用它**——同一个读数长在两处，
 *  样式抄两遍迟早会不一样（链上那条还要它 `wordBreak` 兜住 `客户·区域` 这种长名字）。 */
const JOIN_KEY_PILL: CSSProperties = {
  maxWidth: '100%',
  padding: '0 8px',
  borderRadius: 999,
  background: '#fff',
  border: '1px solid #e8eef7',
  ...TEXT.label,
  lineHeight: '18px',
  textAlign: 'center',
  wordBreak: 'break-all',
}

/** 连法那一枚**一字标识**的皮（`左` / `内`，字由 `joinTag` 给）。
 *
 *  取的是这一栏里「附属在别的东西上的一小段字」那副皮（与源那一行的表名胶囊同款：灰底、
 *  无边框、随字色走），**不是**关联键那副（白底淡蓝边）——两者在链上那一行里**并排出现**，
 *  长得一样就分不清哪枚是键、哪枚是连法，而那两件事差得很远（键配错了是报错，连法配错了
 *  只是数字不对）。
 *
 *  `lineHeight: 16` 而不是键那副的 18：它是标识，不该把逐条那一行撑高（那一行的高度是
 *  键说了算）。 */
const JOIN_TYPE_TAG: CSSProperties = {
  flex: 'none',
  padding: '0 5px',
  borderRadius: 999,
  background: 'rgba(0, 0, 0, .06)',
  ...TEXT.label,
  lineHeight: '16px',
  whiteSpace: 'nowrap',
}

/** 筛选候选值的记账键 =（源, 字段）。**同一个字段名在两份源里是两列不同的东西**，混成一个键
 *  会让 A 的取值出现在 B 的候选里。用 `\u0000` 分隔：它不可能出现在字段名或源名里，而
 *  `${id}:${field}` 这种拼法在「源名带冒号」时就会撞。 */
const optKey = (sourceId: string, field: string) => `${sourceId}\u0000${field}`

/** 「版式」那一行里**两半**共用的骨架、那两颗控件的高（`CTL_H`）——这两样连同它们量出来的
 *  那套数（`ROW_GAP` / `HALF_ROW` / `CTL_H`）都**搬去了 `ReportSettingsModal`**：
 *  版式那一行现在只住在**那四段**里（今天长在右栏「页面」tab），这里再没有第二处。
 *  留在这儿只会是一组没人读的常量。 */

/** **报表定义那份 `.json`** —— 底部 AI 小卡片的「附加输入」（2026-10-17 闭环）：
 *  它不是项目树里的一行（树里只有 `.irt` 快照），所以不能走 `fileIds`；走 `extraInputs`
 *  那条**不进项目树**的通道：备料进工作区、AI 改完**原地写回**，再由 `onOutputs` 重新读入。
 *  取法复用 `artifactJsonPathOf`（读定义 / 重出 / 导出三处共用的那一份口径）。 */
function defInputsOf(run: RunRecord): { name: string; path: string }[] | undefined {
  const p = artifactJsonPathOf(run)
  return p ? [{ name: basename(p), path: p }] : undefined
}
/** 同一份路径的**文件名**（拼进「定义摘要」里，让模型知道该改 `inputs/` 里的哪一份）。 */
function defNameOf(run: RunRecord): string | undefined {
  const p = artifactJsonPathOf(run)
  return p ? basename(p) : undefined
}

export function ReportDesigner({ run, source, onSaved, ai, panelEl, initialMode, historyRef, onHistoryChange, fileKey }: ReportDesignerProps) {
  const { t, i18n } = useTranslation()
  // 本轮新加的 `ai.report.source.*` 只在 API 的 seed 里，本地兜底 json 里没有（见 i18n 那条：
  // C 端文案运行时从 API 拉）。**每条都带 defaultValue**，拉不到时至少是一句中文，而不是键名。
  const zh = (i18n.language || 'zh-CN').toLowerCase().startsWith('zh')
  const base = source.doc
  // **草稿与撤销栈是同一条状态原子**（`lib/report-history.ts`）：所有改动都是
  // `(上一份状态, 新文档) → 新状态` 的纯函数，`update` 是唯一入口。分开存的话，同一次事件里
  // 连着两次改动会读到**还没提交的那份草稿**——栈里那份与屏幕那份分家。
  const [edit, setEdit] = useState<EditState>(() => emptyEdit(base))
  const draft = edit.doc
  // **两份主题，各管一段。**
  //
  //  `canvasTheme` 跟草稿走：分页栏那颗下拉改的就是 `report.theme`，拨一下画布（卡片、底色、
  //  页名、那一格筛选栏）立刻换色——这就是「设计时看效果」，也是这个功能唯一要变的。
  //
  //  `theme` 管**应用的外围**（右栏那两块面板、页签、头卡片里那颗「导出 ⌄」），它**不跟报表
  //  走**：那圈界面是应用自己的，报表主题是**交付物**的属性。跟着报表变的话，作者把主题选成
  //  「大屏」之后连编辑器自己都变深——面板上那些浅字压在白底上当场读不出来。
  //  所以固定取这份浅色的（＝设计器一直以来的默认观感），与盘上、草稿里那份都无关。
  const theme = REPORT_THEMES.business
  const canvasTheme = themeOfDoc(draft)
  /** antd 那套 token——注意它**不是**上面那两份报表主题，是这个**应用自己**的配色（`theme.tsx`
   *  的 brand）。右栏标题栏那颗「设置」要用**主题色**（用户 2026-09-23：「使用主题色」）。
   *  取 token 而不是写死 `#1677ff`：主题色只在 `theme.tsx` 那一处定义，写死的话改主题时这颗会
   *  悄悄留在旧色上。`PackageCardShell` 取 `controlHeight` 是同一条道理。 */
  /** 「已保存」的基准 = 上一次成功落盘的那份草稿。**不能拿 `base` 当基准**：sidecar 保存时会往
   *  定义里回写两个字段（`dataHash` 与数据源上的 `datasetId`），父组件刷新回来的 `base` 于是
   *  永远和草稿差着它们——比 `base` 的话，保存成功那一刻当场判成「有未保存改动」：标记一直亮着、
   *  保存按钮一直可点，而且下面「没有未保存改动就走物化数据」那条快路再也回不去。 */
  const [saved, setSaved] = useState<ReportDoc>(base)
  /** 🔴 **外部把定义改了（AI 写回 / 宿主重新读入）⇒ 没有未保存改动时**接受它**（2026-10-17 闭环的
   *  最后一里）。草稿只在挂载时初始化一次，`source` 换了新对象也不会重来 —— 真机上就是这么
   *  「AI 说改了、屏幕上没变」的（定义已经在盘上更新，画布还是旧草稿）。
   *  **不能无条件接受**：用户可能正在改，抢过来就是丢他的编辑（`report-draft-not-clobbered`）。
   *  判据：草稿 === 已保存基准 ⇔ 没有本地改动。挂载时那一份记成「已采纳」，避免一进来就重置。
   *  ⚠️ 依赖只挂 `source.doc` 的**对象身份**（宿主重新读入才会换）：挂 `edit` 的话每次敲字都要
   *  序列化一份 1.4MB 的定义来比，太贵。 */
  const adoptedRef = useRef<ReportDoc>(base)
  /** **刚刚自己存过一次**的时刻（毫秒）。见下面那条采纳 effect：父组件保存后换回来的
   *  `source.doc` 会在定义里多出 sidecar 回写的 `datasetId`/`dataHash`，那**不是外部改动**。
   *  认成外部改动就会 `emptyEdit`：选中被清掉、撤销栈被清空——用户看到的就是
   *  「选完维度/指标，卡片自己取消了选中」。 */
  const saveEchoRef = useRef(0)
  const editRef = useRef(edit)
  editRef.current = edit
  const savedRef = useRef(saved)
  savedRef.current = saved
  // 取数全看**草稿**里的 `dataSources`，不是 `base` 里的：加/删源是设计器里的一个动作，做完
  // 立刻要按新的那几份源重查（下面几个 effect 的依赖都是它）。读 `base` 的话得等保存落盘才生效，
  // 等于「选完没反应」。
  const [pageId, setPageId] = useState(() => lastSeenPage(base, fileKey))
  /** 🔴 **重开这份报表要回到上次那一页**（用户口径 2026-10-16：「报表编辑态选择了页面，再次打开
   *  还是原来的，并不是上次选择的」）。两条 effect 一读一写，偏好住本机 `localStorage`
   *  （`lib/report-view-prefs.ts`，**不进文档**）。
   *
   *  ⚠️ **扣回来的时机认的是「换了一份文档」**（依赖 `base` 那个对象）：换文件时 `layoutSource`
   *  会先短暂留着上一份（`FilePreviewPanel` 那条注释），只认 `fileKey` 的话会拿着**旧文档的页表**
   *  去校验新文件记下的页 id ⇒ 回回落回第一页 ✗。而打字 / 换页都不换 `base`（它是 props 里那份
   *  源文档），所以「在本文件里翻页」不会被当场扣回去 ✓。
   *  ⚠️ 保存成功后父组件会换一份新的 `source` ⇒ 这条会再跑一次，读到的正是刚刚写下去的那个 id
   *  （等于原地不动）✓。 */
  useEffect(() => {
    setPageId(lastSeenPage(base, fileKey))
  }, [base, fileKey])
  /** 换页就记下来（写的是**页 id**：页会被删会重排，序号靠不住）。 */
  useEffect(() => {
    if (fileKey && pageId) rememberReportPage(fileKey, pageId)
  }, [fileKey, pageId])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  /** 多选里**除主选之外**的那些（Ctrl/⌘ 点加一个、或在空白处拉框圈一片）。
   *  主选仍在 `selectedId` 上——右栏那块属性面板认的就是一张卡，多选只多出「新建窗口」这一个动作。
   *  两个真源不并存：`selectedId` 空时 `extraIds` 必然也空（都从 `pick` 走）。
   *
   *  **窗口也走这一份**（它是一个组件）：选中窗口＝`selectedId` 是那个窗口的 id，右栏因此
   *  照「选中什么给什么」那条老规矩出窗口那一节。从前那个单开的 `selectedGroupId` 就是这么
   *  退役的——同一块地方答两个问题，正是 `one-entry-one-editor` 那条教训的成因。 */
  const [extraIds, setExtraIds] = useState<string[]>([])
  /** 拉框选卡片（在画布空白处按下再拖）。两个角存的是**相对栅格左上角的像素**，渲染时直接用；
   *  指针位置本身存 client 坐标（见 `onCanvasDown`），滚动与否都换得准。 */
  const [marquee, setMarquee] = useState<{ ax: number; ay: number; bx: number; by: number } | null>(null)
  /** 采纳 effect 要读「此刻选着谁」，但依赖不能带上它（选一下卡片就重跑）。
   *  用 ref 镜像，effect 只在 `source.doc` 换对象时跑。当前页那一份是下面拖拽用的 `pageIdRef`。 */
  const selectedIdRef = useRef(selectedId)
  selectedIdRef.current = selectedId
  useEffect(() => {
    if (source.doc === adoptedRef.current) return
    adoptedRef.current = source.doc
    if (JSON.stringify(editRef.current.doc) !== JSON.stringify(savedRef.current)) return
    // **自己刚存完**换回来的那份：里面多的只是 sidecar 回写的 `datasetId`/`dataHash`，
    // 不是外部改动。保留草稿（撤销栈、选中都还在），只把「已保存」基准换过去。
    if (Date.now() - saveEchoRef.current < 5000) {
      saveEchoRef.current = 0
      setEdit((s) => ({ ...s, doc: source.doc }))
      setSaved(source.doc)
      return
    }
    // **真·外部改动**（AI 写回 / 另一处重新读入）：换草稿；但选中与当前页**能留就留**——
    // 同一个 id 还在新文档里就继续选着（「选了维度/指标，卡片自己取消选中」正是这里漏了它们）。
    const pages = source.doc.pages ?? []
    const keepPage = pages.some((p) => p.id === pageIdRef.current) ? pageIdRef.current : (pages[0]?.id ?? '')
    const keepComp = selectedIdRef.current
      && pages.some((p) => (p.components ?? []).some((c) => c.id === selectedIdRef.current))
      ? selectedIdRef.current
      : null
    setEdit(emptyEdit(source.doc, keepPage, keepComp))
    setSaved(source.doc)
  }, [source.doc])
  const [mode, setMode] = useState<DesignerMode>(initialMode ?? 'edit')
  /** **宿主换了「这一趟进来是干嘛」的时候跟着走**（见 `initialMode` 的注释）。
   *
   *  同一份报表上先「点开」（自动进，停预览）再点「设计报表」（点名进，要编辑）时，
   *  设计器**没有卸载过** —— 只有初值那一处改不动它。少了这一条，用户点「设计报表」
   *  落到的还是预览，得自己再点一次那颗分段控件。
   *
   *  ⚠️ 只看**值变没变**：用户自己拨到预览又被别的重画带着跑一趟，这一条不该把他拨回去。 */
  useEffect(() => {
    if (initialMode) setMode(initialMode)
  }, [initialMode])
  /** **产物形态**：`report.view` —— 读者打开时怎么翻（分页页签 / 瀑布一条滚到底）。
   *  它**只喂预览那一栏**（`ReportPreviewFrame`）与设置弹窗那一格；编辑画布看的是下面那条
   *  `editView`（用户口径 2026-10-15：「编辑的时候要和 ick 一样的流式，其余保持不动」）。
   *
   *  ⚠️ 从前**画布读的就是这一条**（那一版的理由是「所见即所得：你编的时候怎么看，与产物交到读者
   *  手上时怎么看是同一件事」）。代价是分页报表在编辑态一次只给一页 —— 翻页得去设置弹窗里
   *  「打开某一页」，而 ick 那边整篇连排、拖到页沿顺着滚过去就能换页。拆开之后产物一个字没变。 */
  const view = draft.report?.view ?? 'paged'

  /** **编辑视角**：连续视图（缺省，＝ ick 那个手感）还是分页视图。住这台机器的 localStorage，
   *  **不进文档**——见 `lib/report-edit-view.ts` 那一段（与 `report.view` 为什么是两件事）。 */
  // 🔴 **只走分页**（用户口径 2026-10-16：「直接删除掉这个，只支持分页的，各页自己编辑自己的」）：
  //    那颗「编辑视角」开关与它的本地偏好一起去掉了 —— 画布从此一屏一页，跨页搬运走**复制/粘贴**。
  //    ⚠️ 两个分支的代码先原样留着（恒走 `'paged'` 那一支），下一轮连同 `lib/report-edit-view.ts`
  //    与它的单测一起清掉；先留是为了这一刀**编译安全**，不把一次改动摊成两次风险。
  const [editView] = useState<ReportEditView>('paged')

  const [drag, setDrag] = useState<DragState | null>(null)
  const [saving, setSaving] = useState(false)
  const [issues, setIssues] = useState<ReportSaveIssue[]>([])
  /** 头卡片那颗「导出 ⌄」选中的是哪一样（`null` = 面板没开）。**只决定面板里那几个选项的初始值**，
   *  真导出在 `doExportReport` 里。 */
  const [exportKind, setExportKind] = useState<ReportExportKind | null>(null)

  /** 右栏那四个 tab（iCook 式：配置 / 页面 / 组件 / 数据）。**默认「组件」**——作者打开一份报表最常做的是往画布上放东西。 */
  const [railTab, setRailTab] = useState<RailTab>('组件')

  // ---- 筛选栏的**运行态** -------------------------------------------------------
  // 选择**不进文档**：它随人拨动而变，进了文档就等于把「我现在正筛着华东」存成报表的一部分。
  // 文档里只有 `filters` 那串定义（有哪些筛选器、各自的默认值），选择活在内存里。
  const [filterState, setFilterState] = useState<FilterState>(() => initialFilterState(base.filters))

  // ---- 数据源（一份报表 N 份源）-------------------------------------------------
  // 一份**源 = （文件, sheet）**：独立文件与同一工作簿的多 sheet 是同一条机制，这里不区分。
  // 每份源认得的列各不相同，所以字段清单、取数、筛选器作用范围**一律按源各算一份**。
  // 空数组取一个**共享的常量**而不是每次 `?? []`：那几个 effect 的依赖里有它，每帧换个新数组
  // 会让它们空转（真跑起来是白跑一遍，不是死循环——但没有理由让它跑）。
  const dataSources = draft.dataSources ?? NO_SOURCES
  /** 期望的字段清单，按 `dataSources[].id` 记。混成一份的话，A 的列名会出现在 B 的卡片上。 */
  const [fieldsBySource, setFieldsBySource] = useState<Record<string, ReportFields>>({})
  const [statusBySource, setStatusBySource] = useState<Record<string, FieldStatus>>({})
  /** 关联源的两行行数（源 id → `{rows, leftRows}`，A1.6）。**与字段清单同一次 `dataset_inspect`
   *  拿回来的**（带 `join` 的那次详情形里才有 `leftRowCount`），所以不为它单开一条取数路。
   *  没有关联、或那次没带回来，就不在这张表里——面板那一行跟着不出。 */
  const [joinRows, setJoinRows] = useState<Record<string, { rows: number; leftRows: number }>>({})
  const [picking, setPicking] = useState(false)
  /** 「关联另一张表」那条路现在走到哪儿了（A1.4）。**一个状态两个模式**：`add` 是新配一条、
   *  `edit` 是改某份源上那一条（预填见 `ReportJoinInit`）；`null` = 弹窗关着。
   *  与加源那个选择器**是两条路**：那条加一份单表源，这条配一条关联、加出来的是**多一张能查的表**。
   *  同名的一份源已经在报表里时，关联落在那一份上而不新加（见 `commitJoin`）。 */
  const [joinFlow, setJoinFlow] = useState<JoinFlow | null>(null)
  /** 右栏那张关联卡里点**一条关联** → 只读的「查看关联」窗口（2026-09-26 用户：
   *  「点击下方关联列表添加查看窗口」；`null` = 没开）。
   *
   *  **与 `joinFlow` 那条「改」是两件事**：这一只是看（一个控件都没有），那一只是改。
   *  它之所以非有不可：同一天起卡上**不再印表名与连法**（那一行表名 + 连法撤了，见下面那段注释），
   *  于是「这份源连的是哪张表、怎么连的」在右栏里只剩点开这一处看得见。 */
  const [joinView, setJoinView] = useState<JoinViewTarget | null>(null)
  /** 右栏点一行 → 这一份的预览弹窗（`null` = 没开）。 */
  const [previewSrc, setPreviewSrc] = useState<SourcePreviewTarget | null>(null)
  /** `null` = 还没拉到（选择器转圈）。只拉一次：项目文件清单在选择期间变动的可能性很小，
   *  真变动了重开一次这个框就有新的。**候选在这里就过滤好**——选择器那份是通用的，不认表格式。 */
  const [sourcePick, setSourcePick] = useState<{ files: ProjectFileItem[]; groups: ProjectGroup[] } | null>(null)
  /** 正在导入。一批（可能好几份文件、每份好几张表）导完才落笔，所以是个布尔。 */
  const [switching, setSwitching] = useState(false)
  /** 弹窗里预勾的那几份**文件** = 已经挂成源的那些。源上没存 fileId（见 `report-sources.sourceFileMap`），
   *  只能拿源名回头认；一份文件底下通常有好几条源（每张有数据的表一条），这里只要文件那一层。 */
  const sourceFileIds = useMemo(
    () => [...new Set(Object.values(sourceFileMap(draft, sourcePick?.files ?? [])).flat())],
    [draft, sourcePick],
  )

  /** 项目文件清单（**常驻**一份，与选源弹窗那份懒加载的分开）。
   *
   *  只为了右栏那几行数据源能显示**真实的文件名**（`订单.xlsx`），而不是逻辑名里那段主名
   *  （`订单`）——用户在上面看到的那一行得能对上左边目录树里的文件。文件被删/读不到时回落主名。
   *
   *  同一份清单兼作**关联那只弹窗的候选**（它要按分组搭树，所以得是真文件项而不是只留名与 id），
   *  于是 `groups` 也跟着一起收着——两次 `getProject` 会拿到两个可能不一样的快照。 */
  const [srcFiles, setSrcFiles] = useState<ProjectFileItem[]>([])
  const [srcGroups, setSrcGroups] = useState<ProjectGroup[]>([])
  /** 上面那一份到了没有。没到之前关联那只弹窗转圈——「这个项目里没有表」会当场被打脸。 */
  const [srcReady, setSrcReady] = useState(false)
  useEffect(() => {
    let alive = true
    void getProject(run.projectId)
      .then((p) => {
        if (!alive) return
        setSrcFiles(pickableSources(p.files ?? []))
        setSrcGroups(p.groups ?? [])
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setSrcReady(true)
      })
    return () => {
      alive = false
    }
  }, [run.projectId])

  /** 源 → 真实文件名（认不出来就没有这一项，调用方回落主名）。 */
  const sourceFileNames = useMemo(() => {
    const out: Record<string, string> = {}
    for (const [sid, ids] of Object.entries(sourceFileMap(draft, srcFiles))) {
      const f = srcFiles.find((x) => x.id === ids[0])
      if (f) out[sid] = f.name
    }
    return out
  }, [draft, srcFiles])

  const openSourcePicker = () => {
    setPicking(true)
    if (sourcePick) return
    void getProject(run.projectId)
      .then((p) => setSourcePick({ files: pickableSources(p.files ?? []), groups: p.groups ?? [] }))
      .catch((e: Error) => {
        setPicking(false)
        message.error(`${t('ai.report.source.loadFailed')}：${e.message}`)
      })
  }

  /** 挂文件 = 把它**每一张有数据的表**各挂一条源（见 `report-sources.addSource`：有主的卡片一份都不
   *  动，那是别人绑的，动了就等于偷偷换了口径；没有归属的那些被**第一条**认领，后面几条自然找不到
   *  孤儿）。一次可以挂好几份文件——选择器是多选的。
   *
   *  导入/取字段任何一步失败都**不动文档**：半加的源（`dataSources` 里有了、字段清单没有）比没加更
   *  糟——那份文档存不下去（UNKNOWN_FIELD），而且用户看不出是哪一步断的。多选之后这条更要紧：一批
   *  里第三份文件读不出来，前面两份也不该先落下去。
   *
   *  全程只有**最后那一次** `update()`：它吃的是闭包里那份 `draft`，逐张表各 update 一次只有最后
   *  一次活下来。折叠成一份 doc 还顺带让 `addSource` 的撞名编号看得见本轮刚加的那些。
   *
   *  `drop` 那串**加完之后**才摘，但仍是同一个 `update()`：顺序反过来的话，刚被摘掉的源底下那些
   *  卡片当场成了孤儿，而 `addSource` 的孤儿规则会把它们认领给新加的第一份源、连查询一起重绑——
   *  「取消勾 A、勾上 B」于是悄悄把 A 的卡片改成读 B。摘源**从不**替用户重绑（见 `removeSource`），
   *  这里也不破例。 */
  const commitSources = async (files: ProjectFileItem[], base: ReportDoc, drop: readonly string[] = []) => {
    if (files.length) setSwitching(true)
    try {
      const plan: { name: string; datasetId: string; ins: DatasetInspectResult; sheets: string[] }[] = []
      // 整本都是空表的文件：一个源都加不出来，点名说一声，别静默吞掉
      const barren: string[] = []
      for (const file of files) {
        const imp = await importDataset(run.projectId, file.id)
        const dsId = imp.datasetId
        if (!imp.ok || !dsId) throw new Error(`${file.name}：${imp.message ?? imp.category ?? ''}`)
        const ins = await inspectDatasetById(run.projectId, dsId)
        // 一行数据都没有的表（封面页、说明页）不加成源：加了也只是在源列表里多一条永远空着的，
        // 而它下面迟早要挂一张空卡片。
        const sheets = (ins.sheets ?? []).filter((s) => s.rowCount > 0).map((s) => s.name)
        if (!sheets.length) barren.push(file.name)
        else plan.push({ name: file.name, datasetId: dsId, ins, sheets })
      }

      let next = base
      for (const p of plan) {
        for (const sheet of p.sheets) {
          // CSV/TSV 没有表名（sidecar 拿文件主名当那唯一一张表的名字），源名里统一写「默认」；
          // `sheet` 字段本身照旧写真实那个名字。词由这里给、不写死在 `sourceNameOf` 里：id 是落盘
          // 的（也是 `{数据源}` 印给读者的那个词），按创建时的语言定一次。
          const id = sourceNameOf(
            p.name,
            isTextSource(p.name)
              ? t('ai.report.source.defaultSheet', { defaultValue: zh ? '默认' : 'Default' })
              : sheet,
          )
          next = addSource(next, { id, datasetId: p.datasetId, sheet, fields: fieldsOfInspect(p.ins, sheet) })
        }
      }
      for (const sid of drop) next = removeSource(next, sid)

      // 报名字要读**折完之后**的那些：`addSource` 撞名时会往后编号，`sourceNameOf` 算出来的那个
      // 未必是最终落在文档里的键。
      const from = base.dataSources?.length ?? 0
      const added = (next.dataSources ?? []).slice(from).map((s) => s.id)
      update(next)
      setPicking(false)
      if (added.length) {
        message.success(
          t('ai.report.source.added', {
            n: added.length,
            names: added.slice(0, 3).join('、'),
            defaultValue: zh
              ? `已加 ${added.length} 份数据源：${added.slice(0, 3).join('、')}${added.length > 3 ? ' 等' : ''}`
              : `Added ${added.length} source(s): ${added.slice(0, 3).join(', ')}${added.length > 3 ? ' …' : ''}`,
          }),
        )
      }
      if (drop.length) {
        message.success(
          t('ai.report.source.pickDropped', {
            n: drop.length,
            defaultValue: zh ? `已摘掉 ${drop.length} 份数据源` : `Removed ${drop.length} source(s)`,
          }),
        )
      }
      if (barren.length) {
        message.warning(
          t('ai.report.source.barren', {
            names: barren.join('、'),
            defaultValue: zh
              ? `${barren.join('、')} 里没有一张表是有数据的，没有加成数据源`
              : `${barren.join(', ')} has no sheet with data; nothing was added from it`,
          }),
        )
      }
    } catch (e) {
      message.error(
        `${t('ai.report.source.addFailed', { defaultValue: zh ? '加数据源失败' : 'Could not add the source' })}：${(e as Error).message}`,
      )
    } finally {
      setSwitching(false)
    }
  }

  /** 「这张表要接着配一条时，链上前面已经有哪几条」——弹窗那个 `priorOf` 的出处（**唯一**一处：
   *  弹窗按 `initial.index` 截到这一条之前，两条路上的左表口径因此是同一个算法）。
   *
   *  **同一张表已经有源**时回那一份的整条链：新配的那一条接在**链尾**（`commitJoin` 的 add 那一支
   *  就是按「同一张表已经有源就接在它上面」算的），所以「前面那几条」就是它的全部。没有源的那张
   *  表回空的——它在链上还没有来路。判据与 `sourceIdOfTable` 同一句（`datasetId` + `sheet`，
   *  两边都缺省才算同一张），不然弹窗看见的链与实际落笔的那份源会不是同一份。
   *
   *  `useCallback` 挂着 `dataSources`：弹窗把它放进 effect 的依赖里（重算左列候选），而每帧现造
   *  一个新函数会让那个 effect 每帧重跑一次 inspect。 */
  const priorOfTable = useCallback(
    (datasetId: string, sheet?: string): ReportSourceJoin[] =>
      joinsOf(dataSources.find((s) => s.datasetId === datasetId && (s.sheet ?? undefined) === (sheet ?? undefined))),
    [dataSources],
  )

  /** 「关联另一张表」那只弹窗的落地点（A1.4）。**这里不导入任何东西**：两侧的文件是弹窗里选的，
   *  `datasetId` 是它当场导入之后带回来的，所以这一步是纯同步的文档改写。
   *
   *  **改**（`joinFlow.kind === 'edit'`）单独一条：就地换掉那一串里的**第 `index` 条**，源 id、
   *  卡片、别的源、链上别的关联一个字不动（`setSourceJoin` 只动这一个字段）。主表在弹窗里是
   *  锁死的，所以这里不必再问「关联该落在哪份源上」——落点就是被改的那一份、那个位置。
   *
   *  新建那条路两条分支，按顺序：
   *
   *  1. 主表那份（`datasetId`, `sheet`）**报表里已经有源**时，关联落在**那一份**上、不新加一份
   *     同样的表——否则列表里会出现两行一模一样的「订单 / 订单」，而卡片该绑哪一行全凭运气。
   *     （方案里那张图是「加源那条路」，这一步是它的收口：作者选的是同一张表，就该是同一份源。）
   *     那一份已经有关联时**接着往下接**（链上再加一环）——加一环不会动到已有那几列，
   *     所以这里不必像从前那样拦一句「先取消再配新的」。**条数不设上限**（2026-09-26 用户拍
   *     「不限制关联数」），所以这里没有任何「到顶了」的分支：接不接得下去是**行数**说了算
   *     （sidecar 的 `MAX_JOIN_ROWS`，逐步判），那件事由弹窗的预览当场说出来。
   *  2. 其余按加一份新源走（`addSource` 会认领「没有归属」的卡片，与加源那条路同款）。 */
  const commitJoin = (pick: ReportJoinPick) => {
    const flow = joinFlow
    if (flow?.kind === 'edit') {
      const joins = joinsOf(dataSources.find((s) => s.id === flow.sourceId))
      update(setSourceJoin(draft, flow.sourceId, joins.map((j, k) => (k === flow.index ? pick.join : j))))
      setJoinFlow(null)
      message.success(
        t('ai.report.source.joinUpdated', {
          name: flow.sourceId,
          defaultValue: zh ? `已更新「${flow.sourceId}」上的关联` : `Join updated on “${flow.sourceId}”`,
        }),
      )
      return
    }
    const existingId = sourceIdOfTable(draft, pick.left.datasetId, pick.left.sheet)
    const existing = dataSources.find((s) => s.id === existingId)
    const prior = joinsOf(existing)
    const next = existing
      ? setSourceJoin(draft, existing.id, [...prior, pick.join])
      : addSource(draft, {
          // 逻辑名照旧是「文件主名·表名」（`sourceNameOf`）；**关联的那张表不进名字**：
          // 它换掉是改一行配置的事，而 id 是落盘的、还被 `{数据源}` 印给读者看。
          id: sourceNameOf(pick.left.name, pick.left.sheet),
          datasetId: pick.left.datasetId,
          sheet: pick.left.sheet,
          // 给的是**主表**那份字段清单：`addSource` 拿它重绑孤儿卡片的查询，而那些卡片的列名
          // 只可能是左表的（右表的列带着 `·` 前缀，存量卡片里不会有）。
          fields: pick.left.fields,
          join: [pick.join],
        })
    update(next)
    setJoinFlow(null)
    const name = existing?.id ?? next.dataSources?.[next.dataSources.length - 1]?.id ?? ''
    message.success(
      t('ai.report.source.joinDone', {
        left: name,
        right: pick.right.sheet,
        defaultValue: zh ? `已配好关联：${name} × ${pick.right.sheet}` : `Joined: ${name} × ${pick.right.sheet}`,
      }),
    )
  }

  /** 选择器那颗「确定」：**以勾的这批为准**——新勾的导进来加，取消勾的连着它底下的源一起摘掉
   *  （一份文件 = 它每张有数据的表各一条源，所以取消一份可能摘掉好几条）。
   *
   *  摘之前先问一次：卡片不跟着删，会变成「没有可用的数据源」，在重新选源之前**保存会被拒**——
   *  与右栏那一行的删除按钮同一个后果。那边一次只摘一条、问得具体；这里一次能摘好几份，所以按
   *  份数与卡片数汇总着说。 */
  const applySourcePick = (ids: string[]) => {
    const files = sourcePick?.files ?? []
    const map = sourceFileMap(draft, files)
    const picked = new Set(sourceFileIds)
    const addFiles = files.filter((f) => ids.includes(f.id) && !picked.has(f.id))
    // 摘哪些源：**它所有可能的文件都没被勾着**才算。同名文件（两个文件夹各一份 `订单.xlsx`）从源名上
    // 分不出谁是谁，那就宁可留着——留着是列表里多一行、用户自己能看见，摘错了是卡片凭空没了源。
    const drop = Object.entries(map)
      .filter(([, fids]) => fids.every((fid) => !ids.includes(fid)))
      .map(([sid]) => sid)

    if (!drop.length) {
      void commitSources(addFiles, draft)
      return
    }
    const n = drop.reduce((sum, sid) => sum + cardsOf(sid), 0)
    Modal.confirm({
      title: t('ai.report.source.pickDropTitle', {
        n: drop.length,
        defaultValue: zh ? `摘掉这 ${drop.length} 份数据源？` : `Remove these ${drop.length} source(s)?`,
      }),
      content: n
        ? t('ai.report.source.pickDropContent', {
            n,
            defaultValue: zh
              ? `有 ${n} 张卡片绑在它们上面。卡片会留着、显示为「没有可用的数据源」，要重新选一份源才能保存。`
              : `${n} card(s) are bound to them. They stay, marked as “no data source”, and must be re-bound before the report can be saved.`,
          })
        : undefined,
      okText: t('ai.common.delete'),
      cancelText: t('ai.common.cancel'),
      okButtonProps: { danger: true },
      getContainer: overlayContainer,
      onOk: () => commitSources(addFiles, draft, drop),
    })
  }

  /** 删一份源。绑过它的卡片**留着**、只是变成「没有可用的数据源」——保存会被协议拒并**指出是哪几张**
   *  （见 `report-sources.removeSource`），那不是这里替用户删卡片的理由。 */
  const dropSource = (id: string, n: number) => {
    update(removeSource(draft, id))
    // 说出来**后果**：删源不删卡片，而那几张卡片在改绑之前是存不下去的
    message.success(
      t('ai.report.source.removed', {
        name: id,
        n,
        defaultValue: n
          ? zh
            ? `已删数据源：${id}。${n} 张卡片还留着，重选一份源就能绑回来。`
            : `Source removed: ${id}. ${n} card(s) remain — re-bind them to a source before saving.`
          : zh
            ? `已删数据源：${id}`
            : `Source removed: ${id}`,
      }),
    )
  }

  /** 每一份源 + 它已拉到的字段清单。筛选器作用范围与「按哪份源加卡片」都按这个算。 */
  const sourcesWithFields = useMemo<SourceFields[]>(
    () => dataSources.map((s) => ({ id: s.id, fields: fieldsBySource[s.id] })),
    [dataSources, fieldsBySource],
  )
  /** 这一份源吃哪几条筛选器（按名自动那条路要看字段清单，见 `filterHits`）。 */
  const filtersFor = (sourceId: string) => (draft.filters ?? []).filter((f) => filterHits(f, sourcesWithFields).includes(sourceId))

  /** 这份源上挂着几张**取数**卡片。文本卡片不算——它没有源，也就不会被删源连累。 */
  const cardsOf = (sourceId: string) =>
    (draft.pages ?? [])
      .flatMap((p) => p.components ?? [])
      .filter((c) => c.data?.query && sourceIdOfComponent(draft, c) === sourceId).length

  /** 这一列能不能拖（只有一份源时不能）。**判据一处**，两处用：`SortableItem` 那个 `disabled`
   *  与手柄画不画。两份要一起给——只给一处就是「看着能抓其实拖不动」，或反过来。 */
  const canReorder = dataSources.length > 1

  /** 连法的**一字标识**（`左` / `内`）——右栏那张关联卡上唯一说得出「这条是哪种连法」的地方。
   *
   *  用户 2026-09-26：「右侧卡片关联列表中添加左/内 标识」。卡上原来那行 `订单 ⇄ 客户〔左连接〕`
   *  撤掉之后（那一天早些时候的事，见那张卡开头那段），连法在右栏里**彻底看不见了**，而
   *  「这条是左还是内」是读那张卡时经常要问的一件事：行数那句读数为什么比主表**少**，只有内连接
   *  说得清（左连接只会持平或变多）；而卡上别处一个字都不提它。
   *
   *  **缩成首字**：`左连接` / `内连接` 三个字在链上逐条那一行里放不下——那一行还要放序号、
   *  关联键胶囊、两颗按钮，可用宽只有 208。`左` / `内` 正是编辑弹窗「关联方式」那两项
   *  （`joinLeft` / `joinInner`）的首字，全称在那只弹窗与「查看关联」那只只读窗里都写全着。
   *
   *  **不带 Tooltip**（虽然这一栏里别的图标都带）：一条那条路上这一块**整块**挂着一只 antd
   *  Tooltip（点开看那条关联的说明），标识就长在它里面——再挂一只就是指针停上去时**两只
   *  Tooltip 叠在一起**（同一副坑，见那几枚键胶囊上原生 `title` 为什么摘了）。链上逐条那条路
   *  里它确实在可点区块外面（本可以单挂一只），但**两处必须同一副**：一处悬停出字、一处不出，
   *  用户会以为其中一处是可点的。
   *
   *  两处都念这一句，所以它在这里只算一次——同一个字长在两处，各写一遍 ternary 迟早会漂。 */
  const joinTag = (j: ReportSourceJoin) =>
    j.type === 'inner'
      ? t('ai.report.source.joinTagInner', { defaultValue: zh ? '内' : 'inner' })
      : t('ai.report.source.joinTagLeft', { defaultValue: zh ? '左' : 'left' })

  /** 画布上那排筛选器的字段候选 = **各源真实物理列的并集**（按名去重，保持源的先后）。
   *
   *  从前这里读的是语义层的 `dimensions`——那里每个日期列都被摊成
   *  「订单日期月 / 年 / 季 / 日」四条**数据里并不存在**的名字（`semantic._date_axes`），
   *  于是筛选器的字段下拉里一半是假字段。真实列清单（概览里的 `columns[]`）才是「表里有什么」。
   *
   *  **任何物理列都能当筛选字段**：`query_dsl._resolve` 认不出语义名时回落到物理列，所以这份
   *  清单里挑得出的每一项都配得出、存得下去。语义层的维度名只在**拿不到真实清单**时兜底
   *  （老 dataset / 老 sidecar），那时行为与从前一致。 */
  const allDimensions = useMemo(() => {
    const seen = new Set<string>()
    for (const s of dataSources) {
      const f = fieldsBySource[s.id]
      const names = f?.columns ?? (f?.dimensions ?? []).map((d) => d.name)
      for (const n of names) seen.add(n)
    }
    return [...seen]
  }, [dataSources, fieldsBySource])

  /** 各源**指标名**的并集（按名去重，§22.5）——筛选器面板里 `number` 那一档的字段下拉念的就是它。
   *
   *  **与 `allDimensions` 是两个集合、不能互相顶替**：指标筛选器比的是聚合之后的数，给它一串
   *  维度名就是一条永远报 `UNKNOWN_MEASURE` 的筛选器；反过来维度那一档拿指标名去问也会被拒
   *  （`MEASURE_IN_FILTER`）。所以这里只收 `measures`，`columns` 里那些物理列一概不进——
   *  它们已经躺在 `allDimensions` 里了。 */
  const allMeasures = useMemo(() => {
    const seen = new Set<string>()
    for (const s of dataSources) for (const m of fieldsBySource[s.id]?.measures ?? []) seen.add(m.name)
    return [...seen]
  }, [dataSources, fieldsBySource])


  /** 字段名 → 类型与日期轴单位（各源并集）。筛选器面板据此决定给不给「日期 / 日期范围」两个选项。
   *
   *  同一个字段名在两份源里类型不同是可能的（`dimensionKinds` 是按源给的），那时按**最严的那一份**
   *  算、标成 `mixed`：只要有一份源不把它当日期，日期控件就不给——不限范围的筛选器会落在**每一份**
   *  认得这个字段的源上，范围算子编到字符串列上会被 sidecar 拒（`OP_TYPE_MISMATCH`），而屏幕上
   *  看不出任何异常。宁可少给一个选项，也不要给出一个保存不下去的。
   *
   *  字段清单还没到齐的源**不参与判断**（`dimensionKinds` 缺席 = 还不知道，不是「它是字符串」）。 */
  const dimensionKinds = useMemo(() => {
    const out: Record<string, DimensionKind> = {}
    const mixed = new Set<string>()
    for (const s of dataSources) {
      const kinds = fieldsBySource[s.id]?.dimensionKinds
      if (!kinds) continue
      for (const [name, kind] of Object.entries(kinds)) {
        const prev = out[name]
        if (!prev) out[name] = kind
        else if (prev.type !== kind.type || prev.transform !== kind.transform) mixed.add(name)
      }
    }
    for (const name of mixed) out[name] = { type: 'mixed' }
    return out
  }, [dataSources, fieldsBySource])

  const gridRef = useRef<HTMLDivElement>(null)
  /** 预览那栏的外壳：产物工具条里那颗全屏按钮推上来的请求全屏的就是它（与文件预览那颗按钮同一个口径） */
  const previewRef = useRef<HTMLDivElement>(null)
  /** 画布那块滚动容器：量「现在看得见哪几行」用（让位不许把卡片挪出这一屏） */
  const scrollerRef = useRef<HTMLDivElement>(null)
  const sessionRef = useRef<DragSession | null>(null)
  const draftRef = useRef(draft)
  draftRef.current = draft

  const pages = draft.pages ?? []
  const page = pages.find((p) => p.id === pageId) ?? pages[0]
  /** 本报表的**视图页**（右栏容器那一节的单选候选，`reportViews` 是判据的唯一实现）。
   *  与页签那枚徽标同一个判据：`drillView === true`。 */
  const viewList = useMemo(() => reportViews(draft.pages), [draft.pages])
  const dirty = docDirty(saved, draft)
  /** **画布上的页名**：连续视图下**恒显**（2026-10-15，用户口径「编辑的时候要和 ick 一样的流式」）。
   *
   *  ⚠️ 此前它跟着产物那一条口径走（作者在「页面」里关掉瀑布页名，画布也跟着不出）。
   *  拆开之后**编辑态不再跟它走**：一屏连排好几页、页与页之间没有任何分隔标记，作者分不清哪张是哪张
   *  ——而那颗开关说的是**产物**里那一行出不出，与「我此刻在编哪一页」无关。**那颗开关
   *  2026-10-17 已整个删掉、产物也恒出页名了**，这条拆分的口径照旧。
   *  页间距照旧同源：`.flow.named .page + .page` 24 / 否则 12。 */
  const ptitleShown = pages.length > 1

  const selected = page?.components?.find((c) => c.id === selectedId)
  /** 选中的**全部**卡片：主选在前。整批拖动、拉框、新建窗口都读这一份。 */
  const selectedIds = selectedId ? [selectedId, ...extraIds] : []
  /** 选择状态的**唯一出口**：`selectedId` 与 `extraIds` 一起动，免得出现两个真源打架的画面。 */
  const pick = (ids: readonly string[]) => {
    /* 选中一件东西 = 要改它 ⇒ 右栏切到「配置」那一档（用户口径 2026-10-09：「报表选中元件后
       右侧配置要单独 tab」）。切这一下是**非有不可**的：配置从「数据」里搬走之后，选中一张卡
       而右栏还停在别处，等于「点了没反应」。
       🔴 判据是**主选换了没有**（`ids[0] !== selectedId`）。原先写的是 `!selectedId`——只有
       「从没选到有选」那一跳才切，于是**选着 A 再点 B** 这一跳不切：两边都非空，可人明明换了
       一件东西要改，右栏却还停在上一档，看着跟点了没反应一样（2026-10-09 用户报的正是这一条，
       口径：「切换画布的选中项要自动将右侧 tab 导航到配置页面」）。
       比**主选**、不比整组：ctrl 点着**加选**（`ids[0]` 不动）不切——那是攒一组一起改，人可能
       还在「组件」那一档一件件挑，每加一件都被拽走才是打扰（`IConfigPanel` 同一口径）。
       撤选中（`ids` 为空）**不切回去**：那时候这一档显示的是「选一张卡片来改它」，人自己也
       看得见；把他从「组件」那一档拽走才是打扰。 */
    if (ids.length && ids[0] !== selectedId) setRailTab('配置')
    setSelectedId(ids[0] ?? null)
    setExtraIds([...ids.slice(1)])
  }
  const clearSel = () => pick([])
  /** 🔴 **复制/粘贴的剪贴板**（用户口径 2026-10-16：「只支持分页的，各页自己编辑各自的，不过你要
   *  添加复制和粘贴功能」——连续视图那颗开关去掉之后，跨页搬运就靠「这页复制 → 翻页 → 粘贴」）。
   *  ⚠️ **住在内存里**（不是系统剪贴板）：跨页/跨报表都够用，也不用求 Tauri 的剪贴板插件。
   *  ⚠️ 存的是**深拷贝前的那份组件对象**（`pasteComponents` 会换新 id、另起一份）⇒ 源件删了也不影响。 */
  const [clip, setClip] = useState<ReportComponent[]>([])
  /** Ctrl/⌘ 点：这一张在选中里就摘掉，不在就加上（加进来的排到最后，主选因此不动） */
  const togglePick = (id: string) => {
    const has = selectedIds.includes(id)
    pick(has ? selectedIds.filter((x) => x !== id) : [...selectedIds, id])
  }
  /** **画布上那几处筛选器**（筛选器格子）摆的筛选器：**整份文档的清单，一条不落**。
   *  2026-09-27 起格子不再把「被本页窗口列上的」撤下来（用户：「可以放多个全局筛选器…
   *  **一律都画**，仍然要分窗口级」）：同一条同时住在格子与窗口标题栏上是合法的，两处**取值
   *  只有一份**（同一个 `filterState[fid]`），所以两处永远同步。作用域那一半没动——被窗口
   *  列上的仍只收窄那个窗口的子树（`panelScopesOf`，产物那一面读的是同一张表）。 */
  const pageFilters = draft.filters ?? []
  /** 选中的是筛选器格子时，删掉它会让**几条筛选器无处可放**（`filterCellLossOf`）——跟着一起删，
   *  所以确认句里得把这个数报出来（没选中筛选器格子时恒为 0）。 */
  const filterCellLoss = selected?.type === 'filter' && page ? filterCellLossOf(draft, page.id, selected.id) : 0
  /** 右栏与「加卡片」按哪一份源的字段清单来：**跟着选中的那张卡走**（它才是正在改的东西），
   *  没选就第一份源。文本卡片问出来仍是第一份源——它不取数，面板那支也不看字段清单。 */
  const activeSourceId = selected ? sourceIdOfComponent(draft, selected) : dataSources[0]?.id
  const activeSource = dataSources.find((s) => s.id === activeSourceId)
  const fields = activeSource ? fieldsBySource[activeSource.id] : undefined
  /** 四种状态见 `FieldStatus`，第五种 `orphan` 是「这份报表有源，但**这张卡片的源不在了**」——
   *  它的下拉里连候选都没有，得说清是去上面选一份、还是去左边加一份。 */
  const fieldsStatus: FieldStatus = !dataSources.length
    ? 'none'
    : activeSource
      ? statusBySource[activeSource.id] ?? 'loading'
      : 'orphan'

  // 文本块的插值上下文：按 `textVarsKey` 记忆（只有报表名/数据源/页名，**不含版式**）——
  // 拖动时每帧都是新的 `vars` 引用会把 `Cell` 的 memo 打穿，整页 ECharts 跟着重画。理由见那个函数。
  const varsKey = textVarsKey(draft, pages)
  const varsOf = useMemo(() => new Map(pages.map((p) => [p.id, textVarsOf(draft, p)])), [varsKey])

  /** 把某一页滚进视野（连续视图用）：切页或切到连续视图时那一页可能已在屏幕外，不滚等于没反应 */
  const scrollToPage = useCallback((id: string) => {
    scrollerRef.current?.querySelector(`[data-page="${id}"]`)?.scrollIntoView({ block: 'start' })
  }, [])
  const selectPage = (id: string) => {
    setPageId(id)
    if (editView === 'flow') scrollToPage(id)
  }
  // 切到连续视图：把当前页顶上来（否则停在第一篇开头，看着像「页丢了」）
  useEffect(() => {
    if (editView === 'flow' && page) scrollToPage(page.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editView])

  // ---- 取数：只重查**查询真变了**的组件 -------------------------------------
  // 取数若跟着「整份 doc 的 JSON 串」走，拖一次版式就会把每个组件重查一遍 DuckDB。
  // 这里按「组件 id → 上次查过的 query JSON」记账，只补差价。
  const [states, setStates] = useState<Record<string, CompState>>(() =>
    Object.fromEntries(Object.entries(source.values).map(([id, result]) => [id, { loading: false, result }])),
  )
  /** 两张记账，键是组件 id、值是「这条查询」的键（形状由 `queryKeyOf` 一处产出）。
   *  `inflightRef` = 正在路上的，`landedRef` = 结果已经落进 `states` 的。
   *
   *  **两张必须分开。** 只记一张的话「问出去过」与「结果在手上」就分不开：查询还在路上时 effect
   *  重跑一次（React 严格模式挂载跑两遍、或筛选器在中间被拨动），第二遍凭记账跳过、第一遍的结果
   *  又被判丢，那张卡片就**永远停在「加载中」**——这正是「配置好的报表再进编辑页，所有元件一直
   *  loading」的成因。记账因此只在真收到结果时才写（见下面 `.then` 里那处）。
   *
   *  初值 = 打开时那份预取快照（`loadReportLayout` 取好的 `source.values`）：屏幕上这几个数就是
   *  它们（源, sheet, query）该有的数，按当前键直接认下来，不再问一遍 DuckDB。
   *  **只认真的有数的那几张**（`source.values[id]` 为空的说明那次预取失败了、源被删了的另算）——
   *  没认下来的卡片下一趟 effect 照旧去查，失败因此仍是「报错」而不是「一张空卡片」。 */
  const landedRef = useRef<Map<string, string>>(
    new Map(
      (base.pages ?? [])
        .flatMap((p) => p.components ?? [])
        .filter((c) => c.data?.query && datasetIdOfComponent(base, c) && source.values[c.id])
        .map((c) => [
          c.id,
          queryKeyOf(
            datasetIdOfComponent(base, c)!,
            c.data!.query!,
            sheetOfComponent(base, c),
            undefined,
            extraQueries(c),
            undefined,
            joinOfSource(base, sourceIdOfComponent(base, c)),
            c.spark,
            pivotDim(c),
          ),
        ]),
    ),
  )
  const inflightRef = useRef<Map<string, string>>(new Map())
  /** 依赖只认「每个组件的查询 + **它自己那份源**」，不认版式：拖一下不该进这个 effect。
   *  源也得进这个依赖——两份同结构的表拼出来的查询可以逐字相同，那时只有靠源才看得出「换了」。
   *  `sheet` 一并在里头：它是**发出去的那份查询的一部分**（见下面那个 effect）。
   *  `totals`/`subtotals` 也在里头（`extraQueries` 那个位掩码）：它们不改 query，改的是**要多发
   *  一条查询**（见 `totalsSpecOf`/`subtotalsSpecOf`）——不进这个依赖，拨一下那两个开关屏幕上
   *  什么都不会发生。
   *  **`join` 也在里头**（关联源那份）：它不改 query（是 `dataset_query` 的兄弟入参），所以离了
   *  这一项，「给这份源新配了一条关联」在这条 effect 看来与从前逐字相同，那几张卡片会**停在
   *  关联之前的数字上**——屏幕上看着很正常，只有数字是旧的。
   *  **`spark` 也在里头**（迷你趋势那条轴）：与 `join` 同一种东西——不在 query 里，`extraQueries`
   *  那一位也带不出来「哪条轴、取几期」。理由见 `queryKeyOf` 那段。 */
  const queriesKey = useMemo(
    () =>
      JSON.stringify(
        (draft.pages ?? [])
          .flatMap((p) => p.components ?? [])
          .map(
            (c) =>
              [
                c.id,
                sourceIdOfComponent(draft, c),
                datasetIdOfComponent(draft, c),
                sheetOfComponent(draft, c),
                c.data?.query,
                extraQueries(c),
                joinOfSource(draft, sourceIdOfComponent(draft, c)) ?? null,
                c.spark ?? null,
                pivotDim(c) ?? null,
              ] as const,
          ),
      ),
    [draft],
  )
  /** 这一份源上那几条**指标筛选器**（§22.5）此刻拨的门槛，摊成 `[id, field, op, 值]` 四元组。
   *
   *  两处用：下面那条依赖键（拨一下阈值得让 effect 重跑），以及查库那条回落路要拿它过一遍行。
   *
   *  **不能拿 `measureHavingOf` 代劳**：那个函数还要「这张卡认不认这个指标」（视图的 `measures`），
   *  而这里是**按源**算的、手上没有卡片。多带一条不误事——键变大只让 effect 多跑一次，行上那条
   *  在本卡没有对应列时 `applyMeasureHaving` 原样放过（与它跳过不存在度量的口径同一条）。
   *  少带了才是真错：读者拨一下阈值什么都判定成「没变」，cube 那一整块 effect 不重跑。 */
  const mFilterValuesOf = (sourceId: string) =>
    filtersFor(sourceId)
      .filter((f) => f.control === 'number')
      .map((f) => [f.id, f.field, filterOpOf(f), filterState[f.id] ?? null] as const)

  /** 筛选栏当前选择编译出来的条件，**按源各编一份**：每条筛选器只进它筛得着的那几份源
   *  （见 `filterHits`）。**与 `queriesKey` 分开记**：它变的时候组件查询没变，但发出去的查询变了
   *  ——两条依赖都得进 effect，缺一条就是「拨了筛选器数字不动」。
   *
   *  **指标那一档要单独记一份**：`compileFilters` 明确跳过它（它比的是聚合之后的数，编不进
   *  `WHERE`），于是只拨阈值时这一段与上一个字相同——effect 不重跑，屏幕上什么都不动。 */
  const filterKey = useMemo(
    () =>
      JSON.stringify(
        dataSources.map((s) => [s.id, compileFilters(filtersFor(s.id), filterState), mFilterValuesOf(s.id)]),
      ),
    // `filtersFor` 读的就是这两样，别的一律不进（不然拖一次版式就把每张卡片重查一遍）
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draft.filters, filterState, sourcesWithFields],
  )
  useEffect(() => {
    const targets = JSON.parse(queriesKey) as [
      string,
      string | undefined,
      string | undefined,
      string | undefined,
      DatasetQuerySpec | undefined,
      number,
      ReportSourceJoin[] | null,
      ReportSpark | null,
      string | null,
   ][]
    const perSource = new Map(JSON.parse(filterKey) as [string, NonNullable<DatasetQuerySpec['filters']>][])
    // **没有未保存改动**、且这份报表带着物化数据 → 直接在本地归并 cube，不查库（见
    // `loadReportLayout`）。走到这里就说明「屏幕上这份文档 == 树里那份 == cube 那一份」，
    // 而归并用的 `reduceComponent` 与导出是同一段代码，所以打开时看到的数与导出后必然一致。
    // 拨筛选器只改 `filterState`，于是这里也跟着重归并一次——纯内存，不用等 DuckDB。
    // **按卡片各取它自己那份源**：一份 `.dataset` 里装着 N 份 cube（键 = 源 id）。那一份不在表里
    // 说明它物化时降级了（`dataSources[].frozen`），或这一份的定义改过而 cube 没跟上——
    // 两种都只让**这几张卡片**退回下面的查库，不牵连别的源。
    const fromCube = new Map<string, CompState>()
    if (!dirty && source.cubes) {
      // 窗口标题栏筛选器的作用域：逐卡把不该吃的那几条拿掉（下面四支共用同一份 sel）
      const scopes = panelScopesOf(draft)
      for (const [id, srcId, , , , extra, , , pivot] of targets) {
        const cube = srcId ? source.cubes.get(srcId) : undefined
        if (!cube) continue
        const sel = scopedSelection(scopes, id, filterState)
        // 报表级筛选**按源过一道**再喂进去（`filtersFor`）：指标那一档比的是聚合之后的数、
        // 在归并层执行，没有 sidecar 的 `filterGrain` 那样一道「这条进哪几份 cube」的闸，
        // 全喂就会让「限定到 A 的阈值顺带筛掉 B 上那张同名指标卡」（两份源都有「金额合计」是常事）。
        // 与 `valuesOfCube`（画布预览）与产物里 `MFILTERS[sid]` 那一份分桶是同一条规则。
        const got = cubeValuesFor(cube.header, cube.cols, id, sel, undefined, filtersFor(srcId ?? ''))
        if (!got) continue
        // 合计/小计**顺手就出来了**（清空维度、或只留头一个维度再归并一次），与查库那条路同一个
        // 口径，不用第二条查询。两个开关各判各的（位掩码的两位），只开一个时不白算另一个
        const totals =
          extra & 1 ? cubeTotalsFor(reduceComponent, cube.header, cube.cols, id, sel) : undefined
        const subtotals =
          extra & 2 ? cubeSubtotalsFor(reduceComponent, cube.header, cube.cols, id, sel) : undefined
        // 迷你趋势（T9）是**第三次归并**（换套维度），不是第三条查询——查库那条路给不出它，
        // 所以它只在这个分支里出现（与「同期对照」同一条边界）。
        const spark =
          extra & 4 ? sparkSeries(reduceComponent, cube.header, cube.cols, id, sel) : undefined
        // 占比（位 8，G4）：与合计**同一次归并**（都清空维度取一行），落点不同——这张卡读
        // `result.share`。`cubeTotalsFor` 自己判维度/度量够不够，所以没有分组维度的卡在这里
        // 回 undefined、那一行就不画（口径见 `wantsShare`）。
        const share =
          extra & 8 ? cubeTotalsFor(reduceComponent, cube.header, cube.cols, id, sel) : undefined
        // 透视列合计（位 16，§22.2）：把一个维度**从分组里摘掉**再归并一次——与查库那条路
        // `pivotTotalsSpecOf` 是同一条口径，也是「重算」而不是把各列加起来。`axes` 那一对在
        // 外面切（理由见 `report-actions` 同一处与 `cubePivotTotalsFor` 那段）；这一路不传
        // drill，所以切出来就是 `view.dims`/`view.dimNames` 本身。
        const box = cube.header.components[id]
        const pivotTotals =
          box && extra & 16 && pivot
            ? cubePivotTotalsFor(reduceComponent, cube.header, cube.cols, id,
                { dimNames: cubeDimNames(box, undefined), dims: cubeDimGrain(box, undefined) }, pivot, sel)
            : undefined
        fromCube.set(id, {
          loading: false,
          result: {
            ...got,
            ...(totals ? { totals } : {}),
            ...(subtotals ? { subtotals } : {}),
            ...(spark ? { spark } : {}),
            ...(share ? { share } : {}),
            ...(pivotTotals ? { pivotTotals } : {}),
          },
        })
      }
    }
    for (const [id, srcId, dsId, sheet, raw, extra, join, spark, pivot] of targets) {
      const cached = fromCube.get(id)
      if (cached) { setStates((s) => ({ ...s, [id]: cached })); continue }
      if (!raw) continue
      // 这张卡片没有可用的源（源被删了、或它指着一个空 id）：**明说**，并把上一次的数字清掉
      // ——留着不动，屏幕上就是一份看着很正常的报表，那是最坏的一种错。
      // 记账也要撤掉：不撤的话源重选回来后，同一个 query 会被当成「查过了」而跳过，
      // 那张卡片就永远停在这条错误上。
      if (!dsId) {
        landedRef.current.delete(id)
        inflightRef.current.delete(id)
        setStates((s) => ({
          ...s,
          [id]: {
            loading: false,
            error: t('ai.report.source.orphan', {
              defaultValue: zh ? '这张卡片的数据源已被删除' : 'The data source of this card has been removed',
            }),
          },
        }))
        continue
      }
      // 报表级筛选**并进**组件自己的条件（AND），而不是替换它：组件上那条是 AI 写进 query 的
      // （「只看某些行」），筛选栏这条是给人当场拨的，两件事都得成立。那份源的 `sheet` 也在这里
      // 并进来（见 `queryForSource`）。**键连源一起算**：两份同结构的表可以拼出逐字相同的 query，
      // 只记 query 就会把「换了源」当成「查过了」跳过，数字一直停在旧源上。
      const targetFilters = perSource.get(srcId ?? '')
      // 读者拨的**指标门槛**也进键（见 `queryKeyOf` 末位那个入参）：它不在 query 里（`query_dsl`
      // 不认 `having`，传过去是被静默忽略的），只能在回来的行上过一遍，所以对这条查询本身而言
      // 它看着「没变」——不进键的话这张卡会被记成「问过了」，读者拨一下阈值屏幕上纹丝不动。
      const measureKey = mFilterValuesOf(srcId ?? '')
      const key = queryKeyOf(dsId, raw, sheet, targetFilters, extra, undefined, join ?? undefined, spark ?? undefined, pivot ?? undefined, measureKey)
      // 结果已经在屏幕上、或者同一条查询还在路上：都不用再问一遍。
      if (landedRef.current.get(id) === key || inflightRef.current.get(id) === key) continue
      inflightRef.current.set(id, key)
      setStates((s) => ({ ...s, [id]: { loading: true } }))
      const spec = queryForSource(raw, sheet, targetFilters)
      // **关联是 `dataset_query` 的兄弟入参**（不在 query 里）：喂给它，这条查询才打在关联之后那张
      // 视图上。不喂的话左表的列照样查得动，数字看着很正常——只是右表那几列永远报 UNKNOWN_FIELD，
      // 而左表的指标是**没关联过**的那一份（一对多时偏小）。这正是最难发现的一种错。
      void queryDatasetById(run.projectId, dsId, spec, join ?? undefined)
        .then(async (r) => {
          // 这次响应还代表当前该显示的东西吗？不是就把位置让给后来那条（它的键已经写进表里了）
          if (inflightRef.current.get(id) !== key) return
          // 合计/小计/迷你趋势那三条**额外查询**（见 `totalsSpecOf`/`subtotalsSpecOf`/`sparkSpecOf`）：
          // 标了开关的表才发，没标的一分钱不多花；主查询没成就更不发了——那种结果在界面上是一句
          // 报错，配一行合计只会更费解。三条**先后发**：单张卡片本来就是串行的，抢跑只是把
          // 「一条在跑」变成「三条同时在跑」。
          let out = r
          if (r.ok) {
            const sumSpec = extra & 1 ? totalsSpecOf(true, raw, spec) : undefined
            if (sumSpec) out = withTotals(out, await queryDatasetById(run.projectId, dsId, sumSpec, join ?? undefined))
            const subSpec = extra & 2 ? subtotalsSpecOf(true, raw, spec) : undefined
            if (subSpec) out = withSubtotals(out, await queryDatasetById(run.projectId, dsId, subSpec, join ?? undefined))
            // 迷你趋势（位 4）：**这条路上也要有一条查询**。早先它只走 cube（「换个维度再归并一遍」
            // ——不联网、不多花钱），于是设计器里刚配好那条轴时屏幕上什么都没有：这份文档一有
            // 未保存的改动，整块画布就落到这条路上了（见上面 `!dirty` 那段），而那根线要等**保存
            // 之后**才出现。用户看到的就是「这个开关没生效」（2026-09-27 反馈）。
            // 现在两条路同一条口径：换那条轴再查一次，回来取末 N 期（`withSpark`）。
            const sparkSpec = sparkSpecOf(Boolean(extra & 4), spark?.dimension, raw, spec)
            if (sparkSpec) {
              out = withSpark(out, await queryDatasetById(run.projectId, dsId, sparkSpec, join ?? undefined), spark?.points)
            }
            // 占比（位 8，G4）：**复用合计那一条**（同一个形状：清空维度、去掉 sort/limit），
            // 只是并进 `share` 而不是 `totals`——两个开关各记各的账，同时在用就是先后两条查询。
            const shareSpec = extra & 8 ? totalsSpecOf(true, raw, spec) : undefined
            if (shareSpec) out = withShare(out, await queryDatasetById(run.projectId, dsId, shareSpec, join ?? undefined))
            // 透视列合计（位 16，§22.2）：**去掉列轴那一维再查一次**，回来把那一组填进最右。
            // 与 `totalsSpecOf` 的关系是「同一个开关的另一种形状」：那颗「合计」在平面表上清空
            // 全部维度取一行、在透视表上只摘掉列维——谁上屏由 `pivotValues` 按形状分。
            const pvSpec = pivotTotalsSpecOf(Boolean(extra & 16), pivot ?? undefined, raw, spec)
            if (pvSpec) out = withPivotTotals(out, await queryDatasetById(run.projectId, dsId, pvSpec, join ?? undefined))
          }
          // 每条额外查询都是单独一次往返，回来时这条响应可能已经作废了，**得再判一次**
          if (inflightRef.current.get(id) !== key) return
          inflightRef.current.delete(id)
          landedRef.current.set(id, key)
          // 读者拨的**指标门槛**（§22.5）在这条回落路上只能**在行上过一遍**：`query_dsl.plan`
          // 不认识 `having`，那条 SQL 里压根没有 `HAVING`（传过去会被静默忽略）。**只动主结果的
          // `rows`**——合计/小计/迷你趋势/占比/透视列合计那五份是各自查回来的，`with*` 那几个函数
          // 只往结果上加键、不碰 `rows`，所以过了这一道它们照旧是「相对全量」（与 cube 那条路
          // 上「四个派生量拿原来的 header」是同一条口径：一张开了占比的卡，分母被门槛动过就不再是占比）。
          // 这条路的边界（`limit` 截断后先取前 N 再筛）记在 `applyMeasureHaving` 那段里。
          const withM = applyMeasureHaving(out, measureHavingOf(filtersFor(srcId ?? ''), filterState, outputMeasureColumns(out)))
          setStates((s) => ({ ...s, [id]: { loading: false, result: withM } }))
        })
        .catch((e: Error) => {
          if (inflightRef.current.get(id) !== key) return
          // 查失败就把记账撤掉：用户改回来时那一次改动还要能重试
          inflightRef.current.delete(id)
          setStates((s) => ({ ...s, [id]: { loading: false, error: e.message } }))
        })
    }
    // **故意没有**「卸载时把在路上的那几条作废」的清理：作废靠的是上面两张记账表（它们跨 effect
    // 重跑活下来），不是「哪一次 effect 跑的」。用后者就会退回到「记账说问过了、结果被判丢」那条
    // 死路。真卸载后回来的响应落到已卸载的组件上，React 18 是空操作。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queriesKey, filterKey, run.projectId, dirty, source.cubes])

  /** 筛选栏的候选值：**按（源, 字段）两份记账**，取的时候按作用范围并起来。同一个字段名在两份源里
   *  是两列不同的东西，混成一个键会让 A 的取值出现在 B 的候选里。 */
  const [optionsBySource, setOptionsBySource] = useState<Record<string, FilterValue[]>>({})
  /** 并集与产物里 `filterBarHtml` 那条并集是同一口径：给筛选器切分时，作用范围之外的源不进
   *  这张表；选中一个只属于 A 的值，B 那边的卡片会**变空**——与导出后一模一样。 */
  const filterOptions = useMemo(() => {
    const out: Record<string, FilterValue[]> = {}
    for (const f of draft.filters ?? []) {
      const seen = new Set<FilterValue>()
      for (const id of filterHits(f, sourcesWithFields)) for (const v of optionsBySource[optKey(id, f.field)] ?? []) seen.add(v)
      if (seen.size) out[f.field] = [...seen]
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.filters, sourcesWithFields, optionsBySource])

  /** 预览那条路要的「哪几份源没能物化」：与 `runReportExport` 里那条式子同源——理由由保存时的
   *  sidecar 写在 `dataSources[].frozen` 上，这里只负责翻出来挂到那几张卡片的角上。
   *  它是「预览 = 导出」的一部分：少了它，预览里那几张卡片会看着纹丝不动而没人解释。 */
  const previewFrozen = useMemo(() => {
    const reasons: Record<string, string> = {}
    for (const s of draft.dataSources ?? []) if (s.frozen) reasons[s.id] = s.frozen
    return Object.keys(reasons).length
      ? { label: reportFilterLabels().frozen, reasons }
      : undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.dataSources, i18n.language])

  /** 筛选器 id → 字段。cube 那条路按 **id** 找列（`header.filterGrain` 就是这么建的），
   *  与按字段名找是两回事——这里单列一条依赖，好让 cube 分支只在定义真变了时才重走。 */
  const filterDefsKey = useMemo(() => JSON.stringify((draft.filters ?? []).map((f) => [f.id, f.field])), [draft])
  /** 字段 → 该去问哪几份源。筛选候选是**各源的并集**（与产物同口径），所以这里问的是
   *  「这条筛选器筛得着、且真有这份字段的源」。 */
  const ownersKey = useMemo(() => {
    const perField = new Map<string, string[]>()
    for (const f of draft.filters ?? []) {
      if (!f.field) continue
      const ids = perField.get(f.field) ?? []
      for (const id of filterHits(f, sourcesWithFields)) if (!ids.includes(id)) ids.push(id)
      perField.set(f.field, ids)
    }
    return JSON.stringify([...perField])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.filters, sourcesWithFields])
  useEffect(() => {
    // cube 那份字典就是导出后筛选下拉的选项表——**同一个集合**。这里直接读它，不再为拿选项
    // 去查一遍库：同一份数据、同一列，两条路给的是同一组去重值（也是 5.3 说的「一算两用」）。
    //
    // **只算有 cube 的那几份源**，也是有意的：产物里那条筛选栏能给的选项，正是内嵌 cube 的
    // 并集（`filterBarHtml`）。降级的那份源没有 cube、它的取值也就进不了产物的选项表——
    // 这里跟着一样，用户看到的候选与导出后的一致，不会出现「设计器里选得到、导出后选不到」。
    if (!dirty && source.cubes) {
      const next: Record<string, FilterValue[]> = {}
      for (const f of draft.filters ?? []) {
        for (const [sid, cube] of source.cubes) {
          const gi = cube.header.filterGrain[f.id]
          if (gi === undefined) continue
          // 与多选编译出去的 `in` 同一条上限：选项比它多也没用，选不满
          next[optKey(sid, f.field)] = cube.header.grain[gi].dict.slice(0, MAX_IN_VALUES) as FilterValue[]
        }
      }
      setOptionsBySource(next)
      return
    }
    let alive = true
    const srcOf = new Map(dataSources.map((s) => [s.id, s]))
    for (const [field, ids] of JSON.parse(ownersKey) as [string, string[]][]) {
      for (const id of ids) {
        const src = srcOf.get(id)
        const dsId = src?.datasetId
        if (!dsId) continue
        // 收窄到这份源的 `sheet`，理由与上面组件取数那处逐字相同：不问的话，「汇总」的字段
        // 会拿去打第一张表，取不到就当没选项——用户只会看到一排空下拉。
        // **关联也一并带上**：不筛的话，右表那几列（`客户·城市` 这种名字只存在于关联之后的视图里）
        // 在这条路上一样取不到，筛选器的候选值就会缺掉它们——而卡片那边是查得出来的。
        void queryDatasetById(
          run.projectId,
          dsId,
          { dimensions: [field], limit: MAX_IN_VALUES, ...(src?.sheet ? { sheet: src.sheet } : {}) },
          // 链上每一环一并带上（`undefined` = 没有关联，见 `joinOfSource`）——不筛的话，右表那几列
          // （`客户·城市` 这种名字只存在于关联之后的视图里）在这条路上一样取不到，筛选器的候选值
          // 就会缺掉它们——而卡片那边是查得出来的。
          joinOfSource(draft, id),
        )
          .then((r) => {
            if (!alive || !r.ok) return
            const vals = (r.rows ?? []).map((row) => row[0] as FilterValue)
            setOptionsBySource((o) => ({ ...o, [optKey(id, field)]: vals }))
          })
          // 取不到就退化成「只有当前选择可选」——不挡别的、也不假装有选项。真取不到的原因
          // （列名拼错、源被挪走）会在保存或卡片报错那里说出来，这里再报一次是重复。
          .catch(() => undefined)
      }
    }
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownersKey, filterDefsKey, run.projectId, dirty, source.cubes, dataSources])

  // 字段清单：**按源各拉一份**（`datasetInspect` 内部会 ensure_dataset + ensure_model）。
  // 它不止「有/没有」：`dataset_profile` 首次是全表扫描，大文件要跑几秒；接口在 sidecar 正启动/
  // 重启时会直接抛（office-client 的「office 服务不可用」），数据集被刷新挪走过也会回 `ok:false`。
  // 原先这些都悄悄吞掉，字段就永远是 undefined——右栏那几个下拉一个选项都没有，点开只看到灰的
  // 「无数据」，用户只会觉得「坏了」。现在把「在等」和「没拉到」说出来，并给一颗重试。
  // `none` 是**这份报表还没有数据源**（文件夹上新建的空报表）：那时没有可重试的东西，
  // 该说的是「先去左边加一份源」，而不是把加载失败的话术摆出来骗人点重试。
  const fieldsTokenRef = useRef<Map<string, number>>(new Map())
  const loadFields = useCallback(
    (sourceId: string, dsId: string, sheet?: string, join?: ReportSourceJoin[]) => {
      const token = (fieldsTokenRef.current.get(sourceId) ?? 0) + 1
      fieldsTokenRef.current.set(sourceId, token)
      // 只认最后一次请求的结果：重试连点、或这份源已换了数据集时，先到的旧结果不许回填
      const mine = () => fieldsTokenRef.current.get(sourceId) === token
      setStatusBySource((s) => ({ ...s, [sourceId]: 'loading' }))
      // **带关联的源走详情形**（`inspectDatasetById` 的 `join` 入参 → `datasets._inspect_joined`）：
      // 它的字段清单是**关联之后那张视图的**（右表的列带着 `客户·` 前缀在里面），而不带 join 的
      // 那次只回概览（`sheets[]`）——`fieldsOfJoined` 与 `fieldsOfInspect` 就是这两种形状各自的读法。
      // A1.6 那两行行数也从**这一次**回来（`leftRowCount` 只有带 join 时才有），不为面板再开一条取数路。
      const ask = join
        ? inspectDatasetById(run.projectId, dsId, sheet, join)
        : inspectDatasetById(run.projectId, dsId)
      void ask
        .then((ins) => {
          if (!mine()) return
          // 不带 join 时：这份源写明了 sheet 就取那一张，取不到（表被改名/删了）算失败——**不回落到第一张**
          const got = join ? fieldsOfJoined(ins) : fieldsOfInspect(ins, sheet)
          setJoinRows((m) => {
            if (!join || ins.leftRowCount === undefined || ins.rowCount === undefined) {
              if (!(sourceId in m)) return m
              const { [sourceId]: _gone, ...rest } = m
              return rest
            }
            return { ...m, [sourceId]: { rows: ins.rowCount, leftRows: ins.leftRowCount } }
          })
          if (!got) {
            setStatusBySource((s) => ({ ...s, [sourceId]: 'failed' }))
            return
          }
          setFieldsBySource((f) => ({ ...f, [sourceId]: got }))
          setStatusBySource((s) => ({ ...s, [sourceId]: 'ready' }))
        })
        .catch(() => {
          if (mine()) setStatusBySource((s) => ({ ...s, [sourceId]: 'failed' }))
        })
    },
    [run.projectId],
  )
  /** 已经拉过的那几份（源 id → `datasetId|sheet|join`）。**拉过就不再拉**：`sourcesKey` 会随着
   *  加/删源、改卡片归属而变，每次都对所有源重跑一遍 inspect，大文件就是白等几秒的全表扫描。
   *  关联那一段也进键（见下）——**换了关联就得重拉**：字段清单与那两行行数都跟着它变。
   *  关联一律过一遍 `joinsOf`：存量报表里那个键是**一个对象**（A1 时期写的），`loadFields` 与
   *  `dataset_inspect` 那两处要的是**一串**——直接拿 `s.join` 出去，存量报表那一份源的字段清单
   *  当场拉不回来（而屏幕上只是「下拉空了」）。 */
  const loadedRef = useRef<Map<string, string>>(new Map())
  const sourcesKey = useMemo(
    () =>
      JSON.stringify(
        dataSources.map((s) => {
          const joins = joinsOf(s)
          return [s.id, s.datasetId, s.sheet, joins.length ? joins : null]
        }),
      ),
    [dataSources],
  )
  useEffect(() => {
    const srcs = JSON.parse(sourcesKey) as [string, string | undefined, string | undefined, ReportSourceJoin[] | null][]
    for (const [id, dsId, sheet, join] of srcs) {
      if (!dsId) {
        setStatusBySource((m) => ({ ...m, [id]: 'none' }))
        continue
      }
      const want = `${dsId}|${sheet ?? ''}|${join ? JSON.stringify(join) : ''}`
      if (loadedRef.current.get(id) === want) continue
      loadedRef.current.set(id, want)
      loadFields(id, dsId, sheet, join ?? undefined)
    }
    // 删掉的源把记录也丢掉，重加一份同名时才会真的重拉
    for (const id of [...loadedRef.current.keys()]) if (!srcs.some(([x]) => x === id)) loadedRef.current.delete(id)
  }, [sourcesKey, loadFields])
  /* 这里**故意没有**「卸载时清空 token 表」那条清理。它和上面 `loadedRef` 是死锁的：
     StrictMode 下 effect 跑第二遍时，`loadedRef` 已经把那几份源记成「拉过了」，于是 `continue`
     不再发请求；而第一遍那次请求的结果回来时 `mine()` 查一个被清空的表，判假丢掉。两份合起来
     ——**字段永远停在 `loading`**：筛选器一个候选项都没有、命中份数不显示、右栏下拉全空。 */


  /** 右栏那颗「重试」：只重拉**这张卡片那份源**的清单。 */
  const retryFields = () => {
    if (activeSource?.datasetId) loadFields(activeSource.id, activeSource.datasetId, activeSource.sheet, joinOfSource(draft, activeSource.id))
  }

  /** 撤销 / 重做那两个栈（见 `lib/report-history.ts`）。
   *
   *  **落点用 ref 读**：`update` 是一个稳定的 `useCallback`（几十个调用点都攥着它的引用），
   *  闭包里读 `page` / `selectedId` 会读到**挂载那一刻**的值，而记一步要的落点必须是最新的那一份。 */
  const selRef = useRef<{ pageId: string; compId: string | null }>({ pageId: '', compId: null })
  useEffect(() => {
    selRef.current = { pageId: page?.id ?? '', compId: selectedId }
  })

  /** 所有文档改动的唯一出口：**记一步**（`recordEdit`）再换草稿，顺手把上一次的校验错误清掉
   *  （那些路径按下标定位，改了就不成立了）。
   *
   *  **一步是什么**由 `report-history.mergeKey` 定：一次改动一步，只有「在同一个叶子上连着
   *  打字」合成一步（拖动/缩放那几样永远各算一步）。判据靠**改的是哪条路径**，不靠调用方
   *  自报——`update` 的调用点有几十处，逐个传「我这是打字」既改不完也会漏。 */
  const update = useCallback((next: ReportDoc) => {
    // **纵向自动排列**（2026-10-15，用户口径「没有纵向自动排列」「每次改动都重排，最像 ick」）：
    // 每一次改动都把这页按「行」从 0 起往下码一遍（空档合上、并排的仍并排）。挂在**这个漏斗**上
    // 与 ick 把 `reflow` 挂在它每次 `onEdit` 上是同一处；⚠️ 拖动途中不走这里（那一趟只 `setDrag`），
    // 所以不会每帧重排 —— 与 ick「拖动每一帧不撑」同一条。
    // 🔴 **窗口随内容长高**（第一百八十五轮，用户：「窗口高度可以根据内容自动变化」）：
    //    挂在改动漏斗这一处（与从前 `packFlow` 挂的是同一个地方），只长不缩。
    const packed = clampLayouts(fitPanelHeights(separatePanels(next)))
    const now = Date.now()
    // 草稿镜像**当场就跟着走**，不等下一次渲染：`save()` 落地时拿它与「发起那一刻」比（见那条
    // 守卫），慢半拍就会认错人——存盘途中建/删的那一页正是这样被写回抹掉的。
    draftRef.current = packed
    setEdit((s) => recordEdit(s, packed, selRef.current, now))
    setIssues([])
  }, [])
  /** **编辑态同样跟随内容**（用户口径 2026-10-17：「编辑态同理」）：取数结果一到，就把
   *  `table.height === 'content'` 的卡片按行数撑高（与预览/产物同一个 `fitTableHeights`），
   *  然后走 `update` 进草稿——画布上看到的高度就是产物里的高度，下面的卡片一起下移。
   *  `fixed`（不写这个键）的卡片永远不会被这里碰到。
   *
   *  ⚠️ 只在高度真的变了时才 `update`（`fitTableHeights` 没变就返回同一个对象）：
   *  否则每次取数完成都会白记一步撤销、白存一次盘。 */
  const fitValues = useMemo(() => {
    const out: Record<string, CellValues | undefined> = {}
    for (const [id, s] of Object.entries(states)) out[id] = s.result
    return out
  }, [states])
  /** 只在「哪些卡片是适应内容 / 它们现在多高 / 分页与搜索怎么配」变了时才重算：
   *  否则每敲一个字都要把每张表按几千行重排一遍（`tableRenderRows` 不便宜）。 */
  const fitKey = useMemo(
    () =>
      (draft.pages ?? [])
        .flatMap((p) =>
          (p.components ?? [])
            .filter((c) => c.table?.height === 'content')
            .map((c) => `${p.id}:${c.id}:${c.layout.h}:${c.table?.pageSize ?? ''}:${c.table?.search ? 1 : 0}:${c.chartTable?.split ?? ''}`),
        )
        .join('|'),
    [draft],
  )
  useEffect(() => {
    const fitted = fitTableHeights(draft, fitValues, {
      interactive: true,
      totalsLabel: TOTALS_LABEL_CELL,
      subtotalLabel: SUBTOTAL_LABEL_CELL,
    })
    if (fitted !== draft) update(fitted)
  }, [fitKey, fitValues, update])
  const undo = useCallback(() => {
    setEdit(undoEdit)
    // 多选那一串跟着作废：撤回去之后那些 id 未必还在（同 `update` 清错误那一条的理由）
    setExtraIds([])
    setIssues([])
  }, [])
  const redo = useCallback(() => {
    setEdit(redoEdit)
    setExtraIds([])
    setIssues([])
  }, [])

  /** **把选中的整批删掉**——键盘 `Delete` / `Backspace` 走这一条（用户口径 2026-10-13：
   *  「irt 画布同理支持键盘删除元件」，照 iCook 画布那一套）。按类型分三支，与右栏那颗删除
   *  按钮**同源**：窗口连子卡一起走、筛选器格子连无处可放的筛选器一起走、其余就是它自己。
   *
   *  与右栏那颗**唯一的有意差别**：这里不弹确认。键盘删除是直接操作，中间插一只 `Popconfirm`
   *  会把手感毁掉；而它撤得回来——`update` 记一步，`Ctrl+Z` 原样还给你。
   *
   *  ⚠️ 一串 id 必须**挨个接着上一份结果删**：`removeComponent` 是纯函数，拿同一份 `draft` 删
   *  第二件等于删在一份「第一件还在」的文档上（窗口的子卡也还挂在上面）——件数一多就删错。
   *  ⚠️ **一页只剩一件时删不动**（`removeComponent` 原样返回、右栏那颗按钮也置灰）：键盘不该
   *  是绕开这条规矩的后门，所以这里不特判，让同一条规矩在两边都成立。
   *  ⚠️ 声明位置**必须排在 `update` 之后**（它与 `undo`/`redo` 同住这一段）：`update` 是个
   *  `const`，函数体在它上面就等于「用了还没赋值的变量」——`useCallback` 的依赖数组当场编译不过
   *  （TS2448/TDZ），运行时也是 `ReferenceError`。 */
  const removeSelected = useCallback(() => {
    if (!page || !selectedIds.length) return
    let next = draft
    for (const id of selectedIds) {
      const pg = next.pages.find((p) => p.id === page.id)
      const c = (pg?.components ?? []).find((x) => x.id === id)
      if (!c) continue
      next =
        c.type === 'panel'
          ? removePanel(next, page.id, id)
          : c.type === 'filter'
            ? removeFilterCell(next, page.id, id)
            : removeComponent(next, page.id, id)
    }
    if (next === draft) return
    // 🔴 **删完要收流**（用户 2026-10-16：「报表删除替换后没有自动流动」）：删掉一件会在版面上留一个
    //    洞，而收流（`packFlowPinned`）从前**只挂在松手那一下**（第二百一十六轮那条），删除走的是
    //    通用漏斗（`clampLayouts(fitPanelHeights(separatePanels(…)))`）—— 它只去重叠、不收空档。
    //    **什么都不钉**（空集）＝全线自动流动，与「松手之后自动流动」是同一条口径的另一种入口。
    update(packFlowPinned(next, new Set<string>()))
    clearSel()
  }, [page, selectedIds, draft, update])

  /** **复制选中的那几件**（不删原件，与「剪切」分开）。窗口整棵走：`pasteComponents` 认得 `children`。 */
  const copySelected = useCallback(() => {
    if (!page || !selectedIds.length) return
    const picked = (page.components ?? []).filter((c) => selectedIds.includes(c.id))
    if (picked.length) setClip(picked)
  }, [page, selectedIds])

  /** **粘贴到当前页**：换新 id、落在空位上（原件还在时不压原件），贴完**选中贴出来的那一批**。 */
  const pasteClip = useCallback(() => {
    if (!page || !clip.length) return
    const out = pasteComponents(draft, page.id, clip)
    if (!out) return
    // 🔴 **贴完要收流**（用户 2026-10-16：「粘贴到新页面，好像坐标固定成原来的了，应该要自动流动」）：
    //    与「松手」「删除」两条入口**同形** —— `packFlowPinned(…, 空集)` ＝ 什么都不钉 ＝ 全线自动流动。
    //    不收流的话，贴进来的那几件就**停在原来那套坐标**上（新页上它可能落在半空、或者把别人压住）。
    //    ⚠️ 空集是**故意**的：粘贴不像拖动，没有「我就要它待在这一格」这层意思 —— 它是「把这几件搬过来」。
    update(packFlowPinned(out.doc, new Set<string>()))
    pick(out.ids)
  }, [page, clip, draft, update])

  /** 撤销 / 重做把**落点**带回来：当前页与选中跟着走。
   *  **只在这两个值变的时候跑**——用户自己翻页、选卡不进这里（`edit.*` 只在记步与撤销时写），
   *  所以不会与那两个 `useState` 打转。 */
  useEffect(() => {
    if (edit.pageId && edit.pageId !== (page?.id ?? '')) setPageId(edit.pageId)
    if (edit.compId !== selectedId) setSelectedId(edit.compId)
    // 依赖刻意只放这两个值（放 `page`/`selectedId` 会让它每帧都跑，且会与上面那句互相触发）
  }, [edit.pageId, edit.compId])

  /** 换了一份**报表** → **撤销栈清空**：拿新报表的草稿去撤旧报表的改动，撤出来是一份谁都没见过
   *  的文档。
   *
   *  🔴 **判据是报表身份（`run.id`），不是内容**（2026-10-09 修）。原来比的是内容
   *  （`JSON.stringify(s.doc) === JSON.stringify(base)`），那条式子背后压着一个**不成立的假设**：
   *  「保存之后父组件换回来的源是同一份内容」。**保存是异步的**——人在这期间又建/删了一页的话，
   *  回来的 `base` 是**发起保存那一刻**的快照，与新草稿必然不同 ⇒ 那一下改动当场被判成
   *  「换了一份报表」，连同撤销栈一起抹掉。用户口径：「**新建会自动多出来，删除后又可能恢复**」
   *  （真机复现：建完第一页、存盘途中再建一页，落定后第二页消失，行数 11 → 10）。
   *
   *  同一次报表的源被换掉（保存后 `reloadDesignerSource` 那一趟）**不清栈**——那正是
   *  「存一下，撤销就没了」要挡的事。换文件时宿主会先把 `layoutSource` 清零（见它那条 effect），
   *  设计器多半是先卸载再挂载、本来就走不到这里；这一条挡的是「两次 setState 被合并成一次渲染」
   *  那条路。 */
  const runIdRef = useRef(run.id)
  useEffect(() => {
    if (runIdRef.current === run.id) return
    runIdRef.current = run.id
    // `base` / `pageId` / `selectedId` 只给「换报表」那一刻当初值用，判据只看 `run.id`
    setEdit(emptyEdit(base, pageId, selectedId))
  }, [run.id, base, pageId, selectedId])

  /** 设计器那一套键盘：**删除元件**（`Delete` / `Backspace`）＋**撤销 / 重做**（`Ctrl/⌘+Z`、
   *  `Ctrl/⌘+Shift+Z`、`Ctrl+Y`）。
   *
   *  **焦点在能打字的地方就交还给浏览器**（输入框 / 文本域 / contenteditable）：那里的退格是
   *  「删掉我刚敲的那个字」、`Ctrl+Z` 是「撤掉我刚敲的那几个字」，抢过来会变成「打错一个字，
   *  一撤撤掉整块版面」。
   *  ⚠️ 判据用共用的 `isTyping`（`lib/typing-guard`）而**不是** `tagName === 'INPUT'`：这台
   *  设计器顶上那颗 `Segmented`（编辑 / 预览）底下垫的是一排 `<input type="radio">`，点一下
   *  它就**一直攥着焦点** ⇒ 老写法会把 `Ctrl+Z` 从那一刻起一路哑掉（不报错、只是不动）。
   *  同一个坑 iCook 画布上早就踩过并修好了，两边从此共用同一份判据。
   *  ⚠️ 删除那一支排在下面那条 `ctrl/meta` 早退**之前**：删除键本来就不带修饰键。 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 正在就地打字时键盘归输入框（否则打退格就删掉整张卡）。
      if (isTyping(e.target) || isTyping(document.activeElement)) return
      if (e.key === 'Delete' || e.key === 'Backspace') {
        // 预览档不许改文档（与 `onCanvasDown` 那道闸同一条）；没选中就没有可删的
        if (mode !== 'edit' || !selectedIds.length) return
        e.preventDefault()
        removeSelected()
        return
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const k = e.key.toLowerCase()
      // 复制 / 粘贴（同一条 `ctrl/meta` 分支：都不带 shift/alt）
      if (k === 'c' && !e.shiftKey) {
        if (mode !== 'edit') return
        e.preventDefault()
        copySelected()
        return
      }
      if (k === 'v' && !e.shiftKey) {
        if (mode !== 'edit') return
        e.preventDefault()
        pasteClip()
        return
      }
      const isUndo = k === 'z' && !e.shiftKey
      const isRedo = (k === 'z' && e.shiftKey) || k === 'y'
      if (!isUndo && !isRedo) return
      e.preventDefault()
      if (isUndo) undo()
      else redo()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo, mode, selectedIds, removeSelected, copySelected, pasteClip])

  // ---- 拖拽/缩放（与 ReportLayoutEditor 同一套：位移自己量，不读 dnd-kit 的 delta）----
  // 撞上别人时**让邻居就近让位**（repelLayout），不再像早先那样一票否决：那种手感是
  // 「这张卡放不下」，而用户想说的往往是「把这儿腾出来」。让位失败（越界 / 腾不出地方）
  // 才退回红框 + 弹回。
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  const pointerRef = useRef({ x: 0, y: 0 })
  /** 按下那一刻、指针**相对这一页栅格原点**的位置（内容坐标，px）。
   *
   *  🔴 2026-10-15 起是**内容坐标**（此前存的是屏幕坐标）。差别只在「视图滚了会怎样」：
   *  栅格盒跟着滚上去，而指针的屏幕坐标一动不动 —— 拿屏幕坐标算 delta 的话，被拖的卡会**从手底下
   *  滑出去**（ick 那边为此要两头补 `scrollFix`；报表这边的预览是**格内版式**，每次现读栅格盒
   *  就自动跟手，一笔补偿都不用记）。
   *  ⚠️ 拉框那一段（`onCanvasDown` 里的 `box()`）本来就是这么算的 —— 两处同一套写法。 */
  const originRef = useRef({ x: 0, y: 0 })
  /** 按下那一刻，指针在**被拖那一件自己的盒子**里的位置（px）。跨页拖动用它反推落点
   *  （`指针在目标页栅格里的位置 − 它` ⇒ 该落在哪一格），与 ick 的 `movedBox` 同一个式子。 */
  const grabRef = useRef({ x: 0, y: 0 })
  /** 按下那一刻源页栅格有多高（内容 px）。跨页判据②用它当那条「底」（见 `hostPageAt`）。 */
  const srcBoxRef = useRef(0)
  /** 幽灵浮层那只盒子（拖动中才有）。 */
  const ghostRef = useRef<HTMLDivElement | null>(null)
  /** **把浮层挪到「指针 − 抓握偏移」**（2026-10-15）。
   *
   *  🔴 **手上这一件跟着指针走**（用户 2026-10-15 定的口径：「`这种提示方式不清晰`，不能在自己身上
   *  标识」—— 提示要落在**版面里**，见 `renderTree` 里那圈虚线；卡自己只管「被拎着」）。
   *  ⚠️ 直接写 `transform`、**不经 React**：它每一帧都要动，而「每帧 setState」正是拖动变顿的
   *  来源（量到帧率被压到 ~35）。与 ick 的 `--ice-ghost-*` 同一条路。
   *  ⚠️ 视图滚动时**不重摆**：指针没动，它就是没动（内容是**在它底下**滚过去的）。 */
  /** **插入线那一层**的盒子（拖动中才有）。
   *
   *  🔴 它从前画在**那一层的栅格里**（一个栅格项），而手里那张卡正好压在同一片地方 ⇒ 线的“身子”
   *  全被卡盖住，只剩两个端点的小圆点（用户 2026-10-16：「手中的卡和线都看不见」）。
   *  现在画在**浮层之上**（`GHOST_Z + 1`，同样 `fixed` + `pointerEvents: none`）⇒ 线与卡永远同时可见。 */
  const lineRef = useRef<HTMLDivElement | null>(null)
  /** 插入线该摆在哪（屏幕坐标）：与 `ghostAnchorOf` **同一份算术**（只差不减抓握偏移）。
   *  返回 `null` 表示这一帧没有线（没在拖 / 改尺寸那一档）。 */
  const slotScreenOf = (d: DragState | null): { x: number; y: number; w: number } | null => {
    if (!d?.slotRect) return null
    const r = scrollerRef.current?.querySelector(`[data-grid="${pageIdRef.current}"]`)?.getBoundingClientRect()
    if (!r) return null
    const at = layerPlacementOf(draftRef.current, pageIdRef.current, d.slotLayer ?? null, r.width)
    return { x: r.left + at.x + d.slotRect.x * at.col, y: r.top + at.y + d.slotRect.y * at.row, w: d.slotRect.w * at.col }
  }
  const lineTo = () => {
    const el = lineRef.current
    if (!el) return
    const at = slotScreenOf(dragRef.current)
    if (!at) { el.style.opacity = "0"; return }
    el.style.opacity = "1"
    el.style.width = `${Math.round(at.w)}px`
    el.style.transform = `translate3d(${Math.round(at.x)}px, ${Math.round(at.y)}px, 0)`
  }
  const ghostTo = (at: { x: number; y: number }) => {
    const el = ghostRef.current
    if (el) el.style.transform = `translate3d(${Math.round(at.x - grabRef.current.x)}px, ${Math.round(at.y - grabRef.current.y)}px, 0)`
    lineTo()
  }
  /** 🔴 **浮层的第一次定位必须在浏览器画之前**（用户 2026-10-15 报：「拖动元件为什么在整个应用
   *  左上角会闪一下」）。
   *
   *  病根：浮层是**同一批 React 更新**里才挂上的，`onDragStart` 里那句 `ghostTo()` 跑的时候
   *  `ghostRef.current` 还是 `null` ⇒ 它先以 `left:0; top:0`（＝整个视口的左上角）画了**一帧**，
   *  等第一次 `pointermove`（`onDragMove`）才被挪到位 —— 那一帧就是那道闪。
   *  修法：布局效果在**提交之后、绘制之前**跑，那一刻节点已经在，写完整合位置再让浏览器画。
   *  ⚠️ 依赖是 `drag`（每帧都是新对象）：每次重渲都重摆一次 —— 有意的（落点可能刚变），
   *  而且只是一次 `transform` 赋值。 */
  /** **浮层摆在哪儿**（屏幕坐标）：平时**跟指针**；**换层那一趟**（Ctrl，`slotLayer !== layer`）
   *  摆在**落点**上 —— 与那圈浅蓝虚框同一格。
   *
   *  🔴 用户 2026-10-16：「拖出的时候浅框与手中的卡错位了」。病根是两件事用了两个坐标：浮层跟**指针**，
   *  虚框吸**目标层的缝**；平时两者差不了多少（同一层、刻度一样），可一旦换层，两层连**刻度**都不同
   *  （窗口里的行距 57、页上 60，列宽也不同），再叠上吸附那半格 —— 真机量到手里那张与虚框差出
   *  150px（半张卡）。摆到落点上，两者永远重合（这也是 ick 的做法：幽灵停在「会落下去的那一格」）。
   *  ⚠️ 只对**换层**那一趟这么做：同层拖动仍跟指针（用户一直用的那一档，别顺手改了）。 */
  const ghostAnchorOf = (
    slotLayer: string | null | undefined,
    slotRect: ReportLayout | null | undefined,
    layer: string | null,
    pageId: string,
    pointer: { x: number; y: number },
  ): { x: number; y: number } => {
    // ⚠️ 比的是**两个层 id 本身**：目标是**页**时 `slotLayer` 就是 `null`，写 `slotLayer ?? layer`
    //    会被 `??` 折成 `layer`、当场判成「没换层」（这一处我自己又踩了一次同形的坑）。
    if (!slotRect || slotLayer === layer) return pointer
    const r = scrollerRef.current?.querySelector(`[data-grid="${pageId}"]`)?.getBoundingClientRect()
    if (!r) return pointer
    const at = layerPlacementOf(draftRef.current, pageId, slotLayer ?? null, r.width)
    // ⚠️ 加回**抓握偏移**：`ghostTo(at)` 收的是「**指针**该在哪」，它自己会减掉 `grab` ——
    //    直接喂落点左上角的话，手里那张会整块偏出去一个抓握偏移（真机量到 -180 / -111）。
    const out = {
      x: r.left + at.x + slotRect.x * at.col + grabRef.current.x,
      y: r.top + at.y + slotRect.y * at.row + grabRef.current.y,
    }
    return out
  }
  useLayoutEffect(() => {
    if (drag?.ghost?.length) ghostTo(ghostAnchorOf(drag.slotLayer, drag.slotRect, drag.layer, page.id, pointerRef.current))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag])

  /** **视图滚动时把浮层重新摆一次**（拖动贴边自动滚那一档）。
   *
   *  🔴 虚框是**栅格项**，视图一滚它就跟着走（CSS 布局给的）；浮层写的是 `transform`（**屏幕**坐标）
   *  ⇒ 不重摆就**落在后面**：真机读数（指针贴着上沿自动滚、指针本身不动）—— 虚框跟着滚走了，浮层
   *  还停在两行之前（差 120px），也就是用户那句「浅框与手中的卡错位」。同层那一档 `ghostAnchorOf`
   *  原样返回指针 ⇒ 这一趟是空操作（浮层就该跟着指针）。
   *  ⚠️ 用 ref 读最新那一份 `drag`：这个监听**整场只挂一次**（每帧重挂会把滚动链打断）。 */
  const dragRef = useRef<DragState | null>(null)
  dragRef.current = drag
  const pageIdRef = useRef("")
  pageIdRef.current = page?.id ?? ""
  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const onScroll = () => {
      const d = dragRef.current
      if (d?.ghost?.length) ghostTo(ghostAnchorOf(d.slotLayer, d.slotRect, d.layer, pageIdRef.current, pointerRef.current))
    }
    el.addEventListener("scroll", onScroll, { passive: true })
    return () => el.removeEventListener("scroll", onScroll)
  }, [])

  /** 某一页那张栅格的**此刻**屏幕盒（`data-grid` 是 2026-10-15 挂上的）。
   *  ⚠️ 每次现读、不缓存：缓存下来的那一份在滚动之后就过期了（这正是上面那条注释的病根）。 */
  const gridRectOf = (pageId: string): DOMRect | null =>
    scrollerRef.current?.querySelector(`[data-grid="${pageId}"]`)?.getBoundingClientRect() ?? null
  /** 指针**此刻该算在哪一页上**（`null` = 不在任何一页上）。跨页拖动用它换宿主。两级判据：
   *
   *  ①**指针真压在某一页的栅格上**（元素命中，且**绕开被拖的那几件** —— 它们正跟着指针走、
   *    就压在指针底下）⇒ 拖到**上面那些页**、或者侧着挪到别的页上，都走这一条。
   *  ②**指针落到「源页按下那一刻的底」下面** ⇒ 算作**下一页**。
   *    🔴 这一条非有不可：报表的页是**随内容长**的（`pageRowsOf` 对报表这一族返回 `undefined`），
   *    被拖的卡一往下走，源页就跟着长、把下一页**一直往下顶** ⇒ 只靠①永远够不到下一页
   *    （实测：卡拖到第 59 行，下一页被顶到视口外面去了）。
   *    ⚠️ 那个「底」是**按下那一刻量的一次**（`srcBoxRef`），不是现读：现读的话底线跟着卡走，
   *    又是同一个死循环。这是本仓自己的一笔，ick 那边没有 —— 它的纸是**定高**的。
   *  ⚠️ 与 ick 同一条口径：**灰底不算**（那边 `pointAt` 给 `null`）。 */
  const hostPageAt = (at: { x: number; y: number }): string | null => {
    const s = sessionRef.current
    if (s) {
      const r = gridRectOf(s.page.id)
      const bottom = srcBoxRef.current
      if (r && bottom && at.y > r.top + bottom) {
        const secs = [...(scrollerRef.current?.querySelectorAll('[data-page]') ?? [])]
        const i = secs.findIndex((el) => el.getAttribute('data-page') === s.page.id)
        const next = i >= 0 ? secs[i + 1]?.getAttribute('data-page') : null
        if (next) return next
      }
    }
    const dragged = new Set(s?.movingIds ?? [])
    for (const el of document.elementsFromPoint(at.x, at.y)) {
      const card = el.closest('[data-card],[data-report-frame]') as HTMLElement | null
      const id = card?.getAttribute('data-card') ?? card?.getAttribute('data-report-frame') ?? ''
      if (card && dragged.has(id)) continue
      const grid = el.closest('[data-grid]')
      return grid ? grid.getAttribute('data-grid') : null
    }
    return null
  }
  /** 🔴 **指针的每一帧位置**（拖动会话靠它算位移与落点）。
   *  ⚠️ 从**指针事件**上读：拖动途中没有键盘监听，而指针每一帧都带着位置。
   *  （2026-10-16 第二百一十三轮起，这里**不再记 `ctrlKey`** —— 归属改由指针给，不看按键。） */
  const trackPointer = useCallback((e: PointerEvent) => {
    pointerRef.current = { x: e.clientX, y: e.clientY }
  }, [])
  useEffect(() => () => window.removeEventListener('pointermove', trackPointer, true), [trackPointer])

  const onDragStart = (e: { active: { data: { current?: unknown } }; activatorEvent: Event }) => {
    const data = e.active.data.current as DragData | undefined
    if (!data) return
    // 🔴 **这一次拖的是哪一页上的东西**（2026-10-15，用户口径「编辑的时候要和 ick 一样的流式」）：
    //    从前这一步读的是**当前页**（`page`）—— 因为卡片只在当前页那一张栅格上可拖（`frozen`）。
    //    连续视图里既然能直接抓任何一页的卡，会话就得按**被拖那一件自己所在的那一页**建，
    //    并顺手把那一页设成当前页（一次手势完成「换当前页 + 起拖」，与 ick 同）。
    const dragId = data.kind === 'panel' ? data.panelId : data.compId
    const pg = (draftRef.current.pages ?? []).find((p) => (p.components ?? []).some((c) => c.id === dragId)) ?? page
    if (!pg) return
    if (pg.id !== page?.id) setPageId(pg.id)
    const down = e.activatorEvent as PointerEvent
    // 🔴 **拖动期间别让浏览器把画布上的字选一遍**（2026-10-15）——与拉框那一段同一条。
    //    不只是一点观感：**选区一开，浏览器自己会贴边连续滚**（原生「拖选到边上」那条），
    //    于是拖动时**两个滚法一起推**同一个滚动条（实测：1.6s 里我们自己写进去 798px，
    //    滚动条却走了 4678px），而且它不听我们的、速度还随拖越远越快 —— 卡片当场从手底下跑掉。
    //    松手 / 取消时在 `finish` 里还原。
    document.body.style.userSelect = 'none'
    // 基准记成**内容坐标**（见 `originRef` 的注释）：指针相对这一页栅格原点的位置
    const at0 = gridRectOf(pg.id)
    originRef.current = at0 ? { x: down.clientX - at0.left, y: down.clientY - at0.top } : { x: down.clientX, y: down.clientY }
    // 源页「按下那一刻的底」：跨页判据②那条线（现读的话卡一动线就跟着动，永远跨不过去）
    srcBoxRef.current = at0?.height ?? 0
    pointerRef.current = { x: down.clientX, y: down.clientY }
    // **抓握偏移**（2026-10-15）：按下那一刻指针在**这一件自己的盒子**里的位置（px）。
    // 跨页那一路要用它反推落点（`指针在目标页栅格里的位置 − 它` ⇒ 件该落在哪格），
    // 与 ick 的 `movedBox`（`指针页内 − grab`）同一个式子。
    const cardEl = scrollerRef.current?.querySelector(`[data-card="${dragId}"],[data-report-frame="${dragId}"]`)
    const cr = cardEl?.getBoundingClientRect()
    grabRef.current = cr ? { x: down.clientX - cr.left, y: down.clientY - cr.top } : { x: 0, y: 0 }
    window.addEventListener('pointermove', trackPointer, true)
    // 这一批搬哪些：整窗口拖动 = **窗口自己 + 它底下的全部卡片**（嵌套窗口一路展开，见
    // `panelChildrenOf`）；拖一张已在多选里的卡 = 整个多选一起走；其余 = 就这一张。
    // 窗口自己必须在名单里：它的矩形是作者定的，不是子卡的包围盒——只算子卡的话，框留在原地
    // 而卡全走了，松手后「框里的卡」就换了一批。
    //
    // **D3.4 起要摘掉「声明过的」子卡**（`declaredOwnerOf` 非空的那一批）：它们的坐标是**相对父**
    // 的，父一动它们跟着动——再按格位移挪一次就成了挪两倍（框走到哪儿，子卡跑得比框还远）。
    // 老定义（一条 `children` 都没有）里没人有声明的父 ⇒ 这一条一个都不摘，与从前逐位相同。
    const wanted = data.kind === 'panel'
      ? [
          data.panelId,
          ...panelChildrenOf(
            draftRef.current,
            (pg.components ?? []).find((c) => c.id === data.panelId) ?? ({ id: data.panelId } as ReportComponent),
            pg.id,
          ).filter((id) => !declaredOwnerOf(pg, (pg.components ?? []).find((c) => c.id === id) ?? ({ id } as ReportComponent))),
        ]
      : data.kind === 'move' && selectedIds.includes(data.compId) && selectedIds.length > 1
        ? selectedIds
        : [data.compId]
    // 只在**这一页上**的才是搬运工（多选可能横跨两页；另一页上的那几张这一次不跟着走）
    const onPage = new Set((pg.components ?? []).map((c) => c.id))
    const movingIds = wanted.filter((id) => onPage.has(id))
    const bases: Record<string, ReportLayout> = {}
    for (const c of pg.components ?? []) if (movingIds.includes(c.id)) bases[c.id] = c.layout
    if (!movingIds.length) return
    // 主拖那一张：窗口拖动锚在**窗口**上（吸附与格位移按框算），缩放锚在被缩的那一张上。
    const compId = data.kind === 'resize' ? data.compId : data.kind === 'panel' ? data.panelId : movingIds[0]
    const width = gridRef.current?.getBoundingClientRect().width ?? 0
    // **让位、压窗口、缩窗口的下限都只在同一层之内判**（D3.4）。这些判据读的是 `c.layout`，而
    // 相对坐标那一批的 `layout` 不在页这一层里——混着比两个方向都错：页级的卡会去「让开」窗口里
    // 那张卡的 `(0,0)`（看着像凭空撞了一下），更糟的是让位算出来的**页级格号会被写进那张卡的相对
    // 字段**（松手就把文档改坏了）。递归到同一层之内的完整语义见 D3.8。
    //
    // **名单的形态是 id 集**（D3.8）：判据收在 `report-layout` 的 `peers` 参数上（文件头有理由），
    // 这里只回答「谁跟我一层」。读数全在整页上取——面板自己的子卡在**别的**层里，拿这一层去查
    // 它一个都查不到（`clampPanelResize` 的地板就是这么丢的）。
    const frameIds = new Set(panelFrames(draftRef.current, pg.id).map((f) => f.id))
    const layer = ownerOfIn(pg, frameIds, compId)
    const layerPeers = new Set(
      (pg.components ?? []).filter((c) => ownerOfIn(pg, frameIds, c.id) === layer).map((c) => c.id),
    )
    const session: DragSession = {
    sameLayer: true, // 起手按同层；每帧由 `hostAt()` 的真值覆盖
    slotLayer: null,
    slotRect: null,
      kind: data.kind,
      ...(data.kind === 'resize' ? { corner: data.corner } : {}),
      ...(data.kind === 'panel' ? { panelId: data.panelId } : {}),
      compId,
      movingIds,
      base: bases[compId] ?? { x: 0, y: 0, w: 1, h: 1 },
      bases,
      colPitch: colPitchOf(width),
      // 各张搬运工**自己那一层**的列宽（D3.4）：页级的与 `colPitch` 同值，窗口里的子卡是父内容区
      // 算出来的那个（更窄）。量的是**当下这一版**版面——拖动途中文档不变，起步时算一次就够。
      pitches: Object.fromEntries(movingIds.map((id) => [id, layerColPitchOf(draftRef.current, pg.id, id, width)])),
      rowPitch: ROW_PITCH,
      rowPitches: Object.fromEntries(movingIds.map((id) => [id, layerRowPitchOf(draftRef.current, pg.id, id, width)])),
      layerPeers,
      layer,
      page: pg,
      width,
      drops: { [compId]: layer },
      rects: { ...bases },
      lastRect: bases[compId],
      valid: true,
    }
    sessionRef.current = session
    if (data.kind === 'panel') pick([data.panelId])
    else if (data.kind === 'move' && !selectedIds.includes(data.compId)) pick([data.compId])
    // 剩下两种（拖多选里的一张、缩放某一张）**不动选择**：那本来就是「在已选中的这一批上接着
    // 做动作」，重选一次会把多选拆散。
    // **幽灵浮层要的那几份量**（2026-10-15）：每张搬运工此刻的**屏幕盒子**。⚠️ 尺寸与偏移都从
    // DOM 现量 —— 网格的 gap/行高那笔账只该有一份（另算公式迟早与真卡片差几个像素）。
    // ⚠️ **`resize` 那一档不浮**：改尺寸时你要看着它长，不是把它拎起来。
    const ghost: DragGhostItem[] | undefined =
      data.kind === 'resize'
        ? undefined
        : (() => {
            const host = scrollerRef.current
            const boxOf = (id: string) =>
              (host?.querySelector(`[data-card="${id}"],[data-report-frame="${id}"]`) as HTMLElement | null)?.getBoundingClientRect()
            const primary = boxOf(compId)
            if (!primary) return undefined
            const out: DragGhostItem[] = []
            for (const id of movingIds) {
              const r = boxOf(id)
              const c = (pg.components ?? []).find((x) => x.id === id)
              if (r && c) out.push({ comp: c, w: Math.round(r.width), h: Math.round(r.height), dx: Math.round(r.left - primary.left), dy: Math.round(r.top - primary.top) })
            }
            return out.length ? out : undefined
          })()
    // ⚠️ **挂到会话上**：`onDragMove` 每一帧都要 `setDrag` 一次，不带上就被那一发抹掉了
    //    （症状：拖起来一帧之后幽灵和落点框全没了，卡片又回到网格里）。
    if (ghost) session.ghost = ghost
    setDrag({ compId, movingIds, layer: session.layer,
      sameLayer: true, slotLayer: session.slotLayer ?? null, slotRect: session.slotRect ?? null, ...(session.panelId ? { panelId: session.panelId } : {}), rects: session.rects, valid: true, ...(session.ghost ? { ghost: session.ghost } : {}) })
    // ⚠️ 浮层的**首次定位不在这儿**：这一刻它还没挂上（`ghostRef.current` 是空的），写不进去 ——
    //    交给 `ghostTo` 下面那个 `useLayoutEffect`（它在绘制之前跑，所以不会有「左上角闪一下」）。
  }

  const onDragMove = () => {
    const s = sessionRef.current
    if (!s) return
    // 浮层每一帧重摆一次（**直接写 transform**，见 `ghostTo`）。⚠️ 写在所有早退**之前**：
    // 下面几条 `return`（判重、跨页那一支）正是「落点没变」的时候，而浮层摆的就是落点 ——
    // 少了这一句，它在那些帧里就停在上一处了。
    //
    // 🔴 **摆哪儿要问 `ghostAnchorOf`，不能直接写指针**（2026-10-16，用户：「窗口内的元件向下
    //    拖到外部时，蓝色浅框错位了」）：同层那一档它返回指针（每帧跟手，不变）；**换层那一档
    //    返回的是上一格落点** —— 而下面那几条早退（判重、节流）会跳过重算落点那一趟 ⇒ 直接写
    //    指针的话，**被节流掉的那些帧里浮层跑到指针上、虚框还停在落点上**，两者差出一段（真机
    //    读数：68px，正好是最后一次移动的步长）。
    ghostTo(ghostAnchorOf(s.slotLayer, s.slotRect, s.layer, s.page.id, pointerRef.current))
    // 位移＝**内容坐标**之差：指针当下在这一页栅格里的位置 − 按下那一刻的位置（两个端都现读，
    // 见 `originRef` 的注释）。视图滚了、栅格盒跟着走，这一笔差值自动把滚动补进去。
    const r = gridRectOf(s.page.id)
    const now = r ? { x: pointerRef.current.x - r.left, y: pointerRef.current.y - r.top } : pointerRef.current
    const delta = { dx: now.x - originRef.current.x, dy: now.y - originRef.current.y }
    // **本层**的列宽与行距（D3.4 / 2026-09-25）：主拖那一张的位移除的是它自己那一层的刻度。
    // 行距也从这一轮起分层了（窗口里不再是 60，见 `layerRowPitchOf`）——两个轴各查各的。
    const pitchOf = (id: string) => s.pitches[id] ?? s.colPitch
    const rowOf = (id: string) => s.rowPitches[id] ?? s.rowPitch
    // ---- 跨页那一支（2026-10-15，用户口径「拖动元件滚动的时候也要和 ICK 那样」）----
    // 指针压在**另一页的栅格**上 ⇒ 换宿主（与 ick 同：整套换页 —— 当前页、`live`、吸附刻度一起走）。
    // 三条边界缺一不可，与 ick 那三条逐条对应：
    //  ①**单选**（多选横跨两页的语义这一版不做）②**顶层件**（`s.layer === null`，不在窗口里：
    //  子卡的坐标是相对父的，换页得连父一起动，那是另一条路）③**指针真压在那一页的栅格上**（灰底不算）。
    const targetPage = hostPageAt(pointerRef.current)
    const canHost = s.kind === 'move' && s.movingIds.length === 1 && s.layer === null && !!targetPage && targetPage !== s.page.id
    if (s.host && (!canHost || s.host.pageId !== targetPage)) {
      // 又回到源页（或边界不再成立）⇒ 把寄放撤掉，当前页也退回去
      delete s.host
      setPageId(s.page.id)
    }
    if (canHost) {
      const r = gridRectOf(targetPage!)
      if (r) {
        const mover = (s.page.components ?? []).find((c) => c.id === s.compId)
        const raw: ReportLayout = {
          ...s.base,
          // 落点＝（指针在**目标页栅格**里的位置 − 抓握偏移）÷ 该页刻度 —— 与 ick 的 `movedBox` 同式
          x: Math.max(0, Math.round((pointerRef.current.x - r.left - grabRef.current.x) / pitchOf(s.compId))),
          y: Math.max(0, Math.round((pointerRef.current.y - r.top - grabRef.current.y) / rowOf(s.compId))),
        }
        // 横向夹在栅格里（页那一层是 12 列）：跨页这一路没有「让位」那套校验，不夹就会把
        // `x + w > 12` 的版式直接写进目标页（存盘时 sidecar 才报）。纵向由 `inBounds` 兜。
        const l: ReportLayout = { ...raw, x: Math.max(0, Math.min(raw.x, GRID_COLS - raw.w)) }
        if (s.lastRect && sameLayout(s.lastRect, l)) return
        s.lastRect = l
        s.rects = { [s.compId]: l }
        // 落点那一页是**页这一层**（顶层件才允许跨页）⇒ `drops` 记成 null（页级）
        s.drops = { [s.compId]: null }
        s.valid = inBounds(l)
        s.host = { pageId: targetPage!, comps: mover ? [mover] : [] }
        if (page?.id !== targetPage) setPageId(targetPage!)
        setDrag({ compId: s.compId, movingIds: s.movingIds, layer: s.layer, sameLayer: s.sameLayer ?? true, ctrlTarget: s.ctrlTarget ?? null, slotLayer: s.slotLayer, slotRect: s.slotRect, rects: s.rects, valid: true, host: s.host, ...(s.ghost ? { ghost: s.ghost } : {}) })
        return
      }
    }
    const rect = s.kind === 'resize'
      ? resizeRect(s.base, delta, pitchOf(s.compId), s.corner, rowOf(s.compId))
      : moveRect(s.base, delta, pitchOf(s.compId), rowOf(s.compId))
    // 吸附是按格取整的：指针在同一格里挪时 rect 一模一样，解也一模一样。**判重放在钳制之前**：
    // 钳制只跟子卡有关、跟指针无关，两种顺序下钳完的结果一样，而放前面省下一次逐子卡的扫描。
    if (s.lastRect && sameLayout(s.lastRect, rect)) return
    s.lastRect = rect
    // 缩窗口有**下限**：子卡是地板（一条真钳制，见 `clampPanelResize`）。钳制只对窗口生效——
    // 卡片自己怎么缩都不该被子卡挡住（窗口才装东西）。查的是**这一页上**那一份定义：
    // 拖动会话绑的就是它。**传整页、不是这一层**（D3.8）：声明的子卡在**下一层**里，拿本层那份
    // 名单去查一个都查不到，地板等于没装——面板能被缩到把子卡压扁。
    const mover = (s.page.components ?? []).find((c) => c.id === s.compId)
    const owned = s.kind === 'resize' && mover?.type === 'panel'
      ? clampPanelResize(s.page, mover, rect, s.corner)
      : rect
    // 整批的新位置：**各按自己那一层的列宽**吸附（D3.4）。同层的搬运工列宽相同 ⇒ 解与从前
    // 「整批只加同一份格位移」逐位相同；跨层的（多选选中了窗口里外各一张）各跟各的栅格走，
    // 这比拿一层的主拖位移去挪另一层的卡要诚实——那种挪法在窗口里会一格一格地漂。
    const nexts: Record<string, ReportLayout> = {}
    for (const id of s.movingIds) {
      const b = s.bases[id] ?? owned
      nexts[id] = s.kind === 'resize' ? owned : moveRect(b, delta, pitchOf(id), rowOf(id))
    }
    // 越界的候选不进 solver（它本身就是无效的）；撞车则交给让位算法让邻居让开
    // 🔴 **必须写成箭头**：`every` 会把**下标**当第二个实参递给回调，而 `inBounds` 的第二个形参
    //    是 `maxRows`（缺省 20）—— 直接传函数引用时第一件的下标是 0，`h <= 0` 当场为假，
    //    `fits` 于是**恒为 false**、每一次拖动都被判无效、松手弹回（用户口径 2026-10-09：
    //    「报表画布无法编辑」）。这个坑在 8e1028a^ 那份老代码里就有，逐字搬过来时一并继承。 */
    // 🔴 **插入槽**（用户 2026-10-15 选定「文档流（最像 ick）」）：落点吸附到**流里的一行**，
    // 从那一行往下（同列）整体下移**恰好一件的高** —— 不累积、不横扫、两个方向对称。
    // 版面里那段空档 + 它那一圈虚线就是「会插在这儿」的提示（不在被拖那件身上）。
    // `home`（按下那一刻那一格）只用来判「从哪边来」：压盖超 3/4 时越过被压那张（往下⇒落它下沿、
    // 往上⇒落它上沿），双向同一把尺子 —— 用户 2026-10-15：「无论从哪个方向拖，只要压盖超三分之三
    // 就要立即变换」。
    // 🔴 **`flowInsert` 无条件算**（用户 2026-10-15：「当前拖元件到顶部一直红」）：早先它挂在
    //    `fits` 后面，而 `fits` 判的是被拖那件**自己那个自由位置** —— 拖到页顶时它的 `y` 是负的、
    //    当场判无效 ⇒ 槽根本没算、屏幕上一直红。槽自己**夹在页内**（`flowInsert` 里 `y ≥ 0`），
    //    所以「算出来的这一份」才是该判的那个东西。改尺寸那一档不插槽（原地预览）。
    // 🔴 **按层**（第一百六十五轮，用户：「窗口改成一样的」三层全一样）：让位只跟**同一层的兄弟**
    //    算 —— 页那一层＝顶层件（**含窗口**），窗口那一层＝它的子卡。子卡的坐标是相对父的，
    //    摆到页那一层的格号里去就是「整页乱跳 + 子卡飞出框外」（从前 `flowInsert` 自己筛「页级
    //    非窗口件」，于是子卡拖动时那一份 `shifted` 全是页级卡片的错格号）。
    const layerComps = (s.page.components ?? []).filter((c) => s.layerPeers.has(c.id))
    // 🔴 **层高不再是判据**（2026-10-16）：从前这里有一条「落点还在本层范围里吗」（窗口那一层＝
    //    12 栏 × **内容区行数**），越出去就判 `escape` —— 那是「拖出去换层」那个时代的东西
    //    （归属改由 Ctrl 给之后，不带 Ctrl 拖到哪儿都还在本层）。而现在**框随内容长**（无上限，
    //    见 `fitPanelsInPage`）⇒ 纵向根本没有「出界」这回事：往下拖，框就跟着长。
    //    ⚠️ 留着它的症状是实打实的：子卡一拖到当前框高之下就判 `escape` ⇒ 不吸附、不让位、
    //    还被排除在收流之外 —— 与主画布上把一张卡往下拖的手感完全不同。
    // 🔴 **归属怎么定**（两个阶段，读的时候别只看一半）：
    //   · 第二百一十三轮**去掉了 Ctrl**（用户：「ctrl 窗口拖入拖出不正常，现在比较乱，你整体梳理，
    //     或者换种交互」→ 三选一里选了「去掉 Ctrl，指针定归属」）。理由：从前是**两套模式**，
    //     跨层那两下只发生在其中一套里 ⇒ 坐标折算 / 让位补偿 / 合法性判据一圈圈加上去
    //     （`toTarget`/`fromTarget`/`srcPanelShift`/`crossRects`/`hostedIds` 都是它的并发症）。
    //     现在只有**一套几何**，「进框 / 出框」不是特殊模式，只是落点正好落在另一层里。
    //     ⚠️ 配套：`flowPreview` 里那趟「框随内容长」撤了（不然往下拖时框追着你长、永远出不去）。
    //   · 第二百一十四轮之二把判据从「**指针**在不在内容区里」换成「**手上那件压进去多少**」
    //     （用户：「现在的是推走和拖入拖出无法区分，有什么建议」→ 选了「按压进去多少分」）——
    //     见下面 `pressedInto` 那段：擦边＝推走、过半＝放进去。
    /** 把一件在**它自己那一层**里的版式，折成 `target` 那一层的整数格（走页像素盒那一条）。
     *  ⚠️ 收 `id`：多选时每一件的父链不同（`pageBoxOf` 按那一件自己的链算像素盒）。 */
    const toTarget = (id: string, l: ReportLayout, target: string | null): ReportLayout => {
      const box = pageBoxOf(draftRef.current, s.page.id, id, l, s.width)
      const at = layerPlacementOf(draftRef.current, s.page.id, target, s.width)
      const col = Math.max(at.col, 1)
      const row = Math.max(at.row, 1)
      // 🔴 **先减掉目标层自己的原点**（2026-10-16 第二百一十七轮，用户：「往里拖的卡看不到了」）：
      //    `pageBoxOf` 给的是**页**坐标，而 `col/row` 是**目标那一层**的步进 —— 不减 `at.x/at.y`
      //    等于拿目标层的尺子去量页坐标。页那一层 `at = (0,0)`，所以「**拖出框**」那一趟一直是对的
      //    （这也是它藏了这么久的原因）；**进框**那一趟整份偏 `at.y / row` 行。
      //    真机读数（空框 p_23，内容区在页上第 40 行）：槽算出来在**第 40 行**（≈2450px ÷ 行距 55），
      //    线画到框外 2300px 处，而跨层时浮层钉在线上 ⇒ 手里那张卡整个跑到视口外（截图里就是
      //    「卡看不到了」）。`fromTarget` 那一头本来就是按「相对目标层原点」写的（它 `rectPx` 时
      //    把 `atT.x/atT.y` 加回去）—— 两头现在就一致了。
      return {
        x: Math.max(0, Math.round((box.x - at.x) / col)),
        y: Math.max(0, Math.round((box.y - at.y) / row)),
        w: Math.max(1, Math.round((box.w + GAP_PX) / col)),
        h: Math.max(1, Math.round((box.h + GAP_PX) / row)),
      }
    }
    /** **松手那一刻每一件落在哪**（**源层**坐标；跨层的已经折回源层了，松手 `reparent` 再折出去）。
     *
     *  主拖那件＝**线**（同层 `ins.slot`；跨层把槽折回源层）；多选的其余几件＝各自落点**＋同一个吸附
     *  修正**（不补那一笔的话，主拖吸到线上、其余留在原地，**整批的形状就散了**）。
     *
     *  ⚠️ 这份表**只在松手那一刻用**（拖动中别人一格不动）—— 见 `finish`。 */
    const landsOf = (): Record<string, ReportLayout> => {
      if (!ins) return { ...nexts }
      const out: Record<string, ReportLayout> = {}
      const wantT = sameLayer ? null : toTarget(s.compId, nexts[s.compId] ?? s.base, ctrlTarget)
      for (const id of s.movingIds) {
        const base = nexts[id] ?? s.base
        const isPrimary = id === s.compId
        if (sameLayer) {
          out[id] = isPrimary ? ins.slot : base
          continue
        }
        const t = isPrimary ? (wantT as ReportLayout) : toTarget(id, base, ctrlTarget)
        const slot = isPrimary
          ? ins.slot
          : { ...t, x: Math.max(0, t.x + (ins.slot.x - (wantT as ReportLayout).x)), y: Math.max(0, t.y + (ins.slot.y - (wantT as ReportLayout).y)) }
        out[id] = fromTarget(id, ctrlTarget, slot)
      }
      return out
    }

    /** 源窗口这一趟**被让位挪了几行**（目标层单位）。
     *
     *  🔴 **往上拖出**时源框就在落点下面 ⇒ 它自己会被 `+h` 推走；而搬运工的坐标是**相对父**的 ⇒
     *  折算必须按「挪完之后」那只框的位置算。不补这一笔，松手那一步（`reparent` 从**写进去的**
     *  文档折）会再叠上那一笔 —— 真机读数：落点比虚框**整整低一张卡**（8 行），正好压在源框上。
     *  往下拖出时源框在落点上面、不让位 ⇒ 这一笔是 0（所以只有「向上拖出」露出来）。 */
    const srcPanelShift = (): number => {
      if (!s.layer || !ins) return 0
      const moved = ins.shifted[s.layer]
      if (!moved) return 0
      const now = (s.page.components ?? []).find((c) => c.id === s.layer)?.layout?.y
      return typeof now === 'number' ? moved.y - now : 0
    }

    const fromTarget = (id: string, target: string | null, slot: ReportLayout): ReportLayout => {
      const atT = layerPlacementOf(draftRef.current, s.page.id, target, s.width)
      const box = rectPx(slot, { x: atT.x, y: atT.y }, atT.col, atT.row, atT.gap)
      const atS = placementOf(draftRef.current, s.page.id, id, { x: 0, y: 0 }, s.width)
      const col = Math.max(atS.col, 1)
      const row = Math.max(atS.row, 1)
      // 源框挪走的那一段（像素）：让位是按**目标层**的行距算的 ⇒ 用它换算
      const shiftPx = srcPanelShift() * atT.row
      return {
        x: Math.round((box.x - atS.x) / col),
        y: Math.round((box.y - (atS.y + shiftPx)) / row),
        w: Math.max(1, Math.round((box.w + GAP_PX) / col)),
        h: Math.max(1, Math.round((box.h + GAP_PX) / row)),
      }
    }
    /** **压进哪只框多少**（2026-10-16 第二百一十四轮之二，用户：「现在的是推走和拖入拖出无法区分，
     *  有什么建议」→ 选定「按**压进去多少**分」）。
     *
     *  「推走」与「放进去」从前用的是**同一个动作**（压到框上），判据又只看**指针一点** ⇒ 分不清。
     *  现在按**量**分：手上那件（折成**页坐标**）与某只框**内容区**的交集面积 ÷ **自己**的面积 ——
     *  **过半**才算「要放进去」（那只框站住 + 内容区高亮 + 虚框画进去）；**擦着边**一律「推走」
     *  （框照旧是流里的一个块、被压就让位，虚框画在页上）。
     *
     *  🔴 **判据用模型里那只框的矩形**（`panelFrames` 给的就是模型那一份），不用预览里让位之后的
     *  —— 否则框一让开、卡片就跑到框外，归属跟着翻回去，来回震荡（真机上看着就是「抖」）。
     *  ⚠️ 与卡片大小相关、与指针抖动无关 ⇒ 边界稳定（这是它比「指针在不在内容区里」强的地方）。 */
    const pressedInto = (): string | null => {
      if (s.kind === 'resize') return s.layer
      const me = toTarget(s.compId, nexts[s.compId] ?? s.base, null)
      const area = Math.max(1, me.w * me.h)
      let best: string | null = null
      let bestShare = 0
      for (const fr of panelFrames(draftRef.current, s.page.id)) {
        // 🔴 **上沿没进内容区 ⇒ 这只框不接管**（2026-10-16 第二百一十九轮，把 §7.18 那条**推广到
        //    两个方向**）：用户先报「卡和线会卡在窗口上沿拖不动」（**从框里往外拽**，那一轮把判据
        //    挂在「源框」上），后又报「本来想拖到窗口的上面，但此时会吸附卡在窗口内部这边边上拖不动」
        //    （**从页上越过框顶**）—— 同一个根：插入线的候选位只能是**那一层的缝**（从第 0 行起）
        //    ⇒ 只要还判在框里，线就被钉在框的上沿、拖不出去；而「过半压进去」要卡**一半出了内容区**
        //    才翻面 ⇒ 在那之前一路卡住。
        //    ⇒ 判据挂在**每一只候选框**上：**卡的上沿必须落在这只框内容区的上沿或之下**。
        //    ⚠️ 只提前**往上**这一侧：往下拖是「在本层里往下排」（框随内容长，松手那一次才长），
        //    判早了会把「在框里往下挪」误判成出框。
        if (me.y < fr.inner.y) continue
        const ow = Math.min(me.x + me.w, fr.inner.x + fr.inner.w) - Math.max(me.x, fr.inner.x)
        const oh = Math.min(me.y + me.h, fr.inner.y + fr.inner.h) - Math.max(me.y, fr.inner.y)
        if (ow <= 0 || oh <= 0) continue
        const share = (ow * oh) / area
        if (share > bestShare) { bestShare = share; best = fr.id }
      }
      return bestShare > 0.5 ? best : null
    }
    const hostId = pressedInto()
    s.ctrlTarget = hostId !== s.layer && hostId ? hostId : null
    const sameLayer = hostId === s.layer
    s.sameLayer = sameLayer
    // 🔴 **换层那一趟：把插入放到「目标那一层」去做**（第一百七十八轮定的口径，第二百零八轮补齐）。
    //    用户 2026-10-16：「窗口中的拖出来不正常，浅蓝色框也没有，而且还有拖不出来的，拖出来放
    //    哪里就固定在哪里了」——三条同一个根：Ctrl 那一趟当时**整套跳过了流**
    //    （`if (s.kind !== 'resize' && !ctrl)`）⇒ ①不画落点虚框 ②不吸附（放哪固定哪）。
    //    现在：换层时把搬运工的落点**折到目标那一层**（`toTarget`），用**那一层的成员**跑
    //    `flowInsert` ⇒ 虚框画在那一层的栅格里、那一层的人让位、松手落在虚框那一格。
    //    ⚠️ 搬运工自己仍按**源层**的坐标进 `s.rects`（松手 `reparent` 靠它的**像素盒**折算，
    //    换成目标层的格号就折错 —— 第一百七十八轮那条注释记着）。
    //    ⚠️ **换没换层要单独一个布尔**：目标是**页**时 `ctrlTarget` 就是 `null`，与「没换层」同形
    //    （第二百零八轮自己踩的：拿 `ctrlTarget !== null` 当「换层了」⇒ 拖出框那一趟判合法性时
    //    仍按源层量那个**负数**的相对 `y` ⇒ 整笔判非法、松手弹回，正好是用户那句「拖不出来」）。
    const crossLayer = !sameLayer
    const ctrlTarget = crossLayer ? hostId : null
    s.slotLayer = crossLayer ? ctrlTarget : s.layer
    // ⚠️ **不夹了**（第二百零二轮，用户：「要和主画布同理就行」）：主画布上被拖那张可以
    //    随意越出/贴着边，窗口里也该一样 —— 让位与「框随内容长」会把它收拾干净。
    let ins: { slot: ReportLayout; shifted: Record<string, ReportLayout> } | null = null
    if (s.kind !== 'resize') {
      if (sameLayer) {
        ins = flowInsert(layerComps, s.movingIds, nexts[s.compId] ?? s.base, s.base) // 与主画布同理：跨几列让几列
      } else {
        // 目标那一层的成员：页那一层＝顶层件（含窗口），窗口那一层＝它的子卡
        // （`frameIds` 只在换层这一趟要，按需算一次 —— 它每帧都要解一遍每个框的层数）
        const frames = new Set(panelFrames(draftRef.current, s.page.id).map((f) => f.id))
        const tgtComps = (s.page.components ?? []).filter((c) => ownerOfIn(s.page, frames, c.id) === ctrlTarget)
        ins = flowInsert(tgtComps, s.movingIds, toTarget(s.compId, nexts[s.compId] ?? s.base, ctrlTarget), toTarget(s.compId, s.base, ctrlTarget))
      }
    }
    // 🔴 **表里只放搬运工自己**（第二百一十五轮）：让位/收流/框长都不进预览 ——
    //    它们搬到松手那一下（`finish`）。别人一格不动，屏幕上只多一条插入线。
    const placed: Record<string, ReportLayout> = { ...nexts }
    // 🔴 **预览走的就是松手那一份算术**（第一百六十三轮）：`finish` 提交的是这一份，改动漏斗
    //    再在它上面跑 `separatePanels` / `fitPanelHeights` / `clampLayouts`（三支在预览出来的
    //    版面上都是**幂等**的）。预览不跑同一支，屏幕上就停在一处、松手落到另一处（往下拖一格
    //    看着整列让开，松手一收流等于没动 —— 那是用户「还是不行」的根）。
    //    🔴 **`flowPreview` 内部**（2026-10-16）：①把 `placed` 摆进这一页 ②**只收搬运工那一层**
    //    的流（`packLayers(…, only)`，跑到不动点）③**框随内容长**（`fitPanelsInPage`，含页上在
    //    框下面的跟着让）。②那条是这一轮的正身：从前它把**每一层**都收一遍 ⇒ 在窗口里挪一张子卡，
    //    页上 c_49/c_2/p_23 都跟着跳（真机读数 75→86、69→80）——「窗口内和主画布一样」直接冲突。
    //    改尺寸那一档不排（原地预览）。
    const shown: Record<string, ReportLayout> = s.kind === 'resize' ? fitPanelsOver(s.page, placed) : { ...nexts }
    // 插入线画在**槽**上（`ins.slot`；跨层时它已经在目标层的单位里）—— 与松手落版读的是同一份。
    s.slotRect = ins ? ins.slot : null
    // 松手那一下要用的「插入」：档在会话上（拖动中不再进 `rects`，`finish` 自己拼）。
    s.ins = ins
    s.land = landsOf()
    // 换层那一趟把浮层也摆到线上（与线重合）—— 见 `ghostAnchorOf`。
    if (s.slotRect && s.slotLayer !== s.layer) ghostTo(ghostAnchorOf(s.slotLayer, s.slotRect, s.layer, s.page.id, pointerRef.current))
    // 合法性：**不看层高**（第一百六十七轮改的）。窗口那一层从来没有「行数上限」这回事 ——
    // 框的高由内容决定（`fitPanelsInPage`），子卡只要在 12 栏里、`y ≥ 0` 就合法。
    // ⚠️ 判的是**预览那一份（`shown`）**：屏幕上停在哪一格，就按那一格判红蓝。
    // ⚠️ **窗口自己不按 20 行判**（2026-10-16）：它的高随内容长（不封顶），拿 `MAX_LAYOUT_H`
    //    去量它，三张 8 行的卡一进框就「越界」⇒ 整笔变红、松手弹回（这正是「撑不开」的现场）。
    const panelIds = new Set((s.page.components ?? []).filter((c) => c.type === 'panel').map((c) => c.id))
    // 🔴 **换层那一趟搬运工不按「源层」判**（2026-10-16，用户：「还有拖不出来的」）：往**上**拖出框时
    //    它在源层里的相对 `y` 是**负数**（按住往上走么），拿源层那条「y ≥ 0」一量 ⇒ 整笔判非法
    //    ⇒ 松手弹回，正是「拖不出来」。它已经折到目标层了，就按折过去那一份判。
    const fits = Object.entries(shown).every(([id, l]) => {
      const inTarget = crossLayer && s.movingIds.includes(id)
      const rect = inTarget ? toTarget(id, l, ctrlTarget) : l
      const owner = inTarget ? ctrlTarget : id
      const max = owner !== null && panelIds.has(owner) ? Infinity : MAX_LAYOUT_H
      return inBounds(rect, max)
    })
    // 🔴 **归属＝指针那一层**：进框 / 出框是「指针在谁的框里就归谁」（没按 Ctrl 就是本层不动）。
    // 🔴 **多选也要一视同仁**（2026-10-16 逐项核对时发现）：这一格从前只记主拖那一张 ⇒ 多选一起
    //    换层时**只有被抓住的那张会动**，其余几张留在原层（还被当成「已挪位」写下去，位置很怪）。
    //    `finish` 那一趟本来就是按 `s.drops` 逐件 `reparent` 的，这里把整批都记上即可。
    s.drops = Object.fromEntries(s.movingIds.map((id) => [id, hostId]))
    // 被拖的那几张**无条件**在表里（判无效时它们也得跟着指针走，不能退回原位）
    s.rects = shown
    s.valid = fits
    setDrag({
      compId: s.compId,
      movingIds: s.movingIds,
      layer: s.layer,
      sameLayer: s.sameLayer,
      slotLayer: s.slotLayer,
      slotRect: s.slotRect,
      ctrlTarget: s.ctrlTarget ?? null,
      ...(s.panelId ? { panelId: s.panelId } : {}),
      rects: s.rects,
      valid: s.valid,
      ...(s.ghost ? { ghost: s.ghost } : {}),
    })
  }

  const finish = (commit: boolean) => {
    window.removeEventListener('pointermove', trackPointer, true)
    // 拖动期间按下的「别选字」在这里还原（见 `onDragStart` 那条注释）——成功与取消都要还原，
    // 所以它排在下面那个 `return` **之前**。
    document.body.style.userSelect = ''
    const s = sessionRef.current
    sessionRef.current = null
    setDrag(null)
    if (!commit || !s?.valid) return
    // 🔴 **跨页那一路走另一条**（2026-10-15）：这一件（窗口时连它声明的子卡）整棵换到目标页，
    //    版式按落点写进**目标页**。⚠️ 不能走下面那条：`setLayouts` 写的是**源页**，
    //    把目标页的格号写进源页那一份定义里，松手就是「源页上莫名多出一张卡、目标页什么也没变」。
    const host = s.host
    if (host && host.pageId !== s.page.id) {
      update(moveComponentToPage(draftRef.current, s.page.id, host.pageId, s.compId, s.rects[s.compId]))
      return
    }
    // 🔴 **插入发生在松手这一下**（2026-10-15，照着 ick 定的口径 —— 见 `onDragMove` 那条注释）：
    //    把被压住的、以及落点以下同列的那些卡片往下推一段，**和搬运工一起提交**。
    //    拖动全程它们一格都没动过；到这儿才整体让开。
    // ⚠️ 推不动（窗口里那一层推出框的内容区）⇒ **整笔不落**（红框 + 弹回原位），与从前同一条。
    // 🔴 **落点就是预览那一份**（同一个槽、同一次下移）：不再另算一遍 —— 另算就会出现
    //    「看到的空档与落下去的不一样」。改动漏斗（`separatePanels` → `fitPanelHeights` →
    //    `clampLayouts`）在预览出来的版面上是**幂等**的 ⇒ 提交之后与屏幕上停的那一份逐字节相同。
    // **版式与关系一起落地**（D3.8）：`setLayouts` 写的是格位移（各按各那一层的单位），`reparent`
    // 再把改了层的那几张折算到它们落进去的那一层，并把关系写进 `children`（拖出窗口就是摘干净）。
    // 父没变的那几张在 `reparent` 里当场原样返回，所以「同层里挪一挪」这条路一个字节都不多改。
    // 🔴 **落版就在这一下**（第二百一十五轮，用户口径：「只在松手才变化页面……插入线在哪里松手可就
    //    在哪里」）：拖动中别人一格没动，所以这一趟要把**两笔**一起写下去 ——
    //    ①**插入的让位**（`s.ins.shifted`：线以下、同层、横轴相交的整体下移恰好它的高）；
    //    ②**搬运工落在线上**（`s.land`：同层＝槽；跨层＝把槽折回源层，下面 `reparent` 再折出去）。
    //    ⚠️ **收流（`flowPack`）不跑** —— 它就是「线在哪、落不在哪」的根（它按 y 重排会把插入位挪走）。
    //    要收空档就用工具条那颗「整理」。
    //    然后改动漏斗照旧：`separatePanels` → `fitPanelHeights` → `clampLayouts`（幂等）。
    let next = setLayouts(draftRef.current, s.page.id, { ...s.rects, ...(s.ins?.shifted ?? {}), ...(s.land ?? {}) })

    for (const [id, target] of Object.entries(s.drops)) next = reparent(next, s.page.id, id, target, s.width)
    // 🔴 **同层：先「按次序落位」再收流**（2026-10-16，用户：「画布中往下拖的卡片松手后原位置空
    //    出来了」）：插入线给的是**绝对行号**，而它自己原来那一截一空出来、线上方那些会往上合 ⇒
    //    钉在线上就留下一个「上方空着一截」的洞。这一笔把落点改成「线插在谁的下边，就摆到那张
    //    在**合过空档**之后的版面上的正下方」——邻居没挪就一个字节不动（`landMovingByOrder` 顶上那段）。
    //    ⚠️ **只走同层**：跨层那一趟的落点要折坐标（`reparent` 刚做过），次序那一套不掺和。
    // 🔴 **松手之后自动流动**（2026-10-16 第二百一十六轮，用户：「松手后要自动流动」）：收流
    //    （`flowPackPinned`，每一层各跑一趟）**钉住这次搬运的那几件** ⇒ 它们留在线上的那一格，
    //    别人绕开它们往上码（空档合上、能提的提上去）。不钉的话收流会把刚落下的那件提走
    //    （那正是第二百零六轮「虚框与落点对不上」）。
    const pinned = new Set(s.movingIds)
    const sameLayerDrop = Object.values(s.drops).every((t) => (t ?? null) === (s.layer ?? null))
    if (sameLayerDrop) next = landMovingByOrder(next, s.page.id, s.movingIds, pinned)
    update(packFlowPinned(next, pinned))
  }

  /** `onDragMove` 的**最新一份**（经 ref 递给贴边滚那一趟）。
   *  🔴 **不把它写进 effect 的依赖**：它的身份每次都变（闭包着这一帧的模型），进依赖 = 拖动中模型
   *  一动就把 rAF 掐掉重排 —— 而贴边滚恰恰要靠那条链一帧一帧续下去。与 ick 那边同一套做法。 */
  const onDragMoveRef = useRef<(() => void) | null>(null)
  onDragMoveRef.current = onDragMove

  /** **拖动时贴边连续滚**（用户口径 2026-10-15：「拖动元件滚动的时候也要和 ICK 那样」）。
   *
   *  指针进上/下沿那 `EDGE_SCROLL` 像素，视图就往那一侧滚，越靠边越快；停在哪就是哪。
   *  页面比视口高时（分页视图下 100% 的 A4 恒如此）这是唯一够得到页内任意位置的办法 ——
   *  整页翻屏会**跳过页内下半截的全部位置**，那是 ick 那边撤掉翻页器的同一个理由。
   *
   *  🔴 **必须 `requestAnimationFrame`**：指针贴住边缘不动时**一个 `pointermove` 都不会再来**，
   *  事件驱动的滚法滚一帧就停在那儿。自续那一句写在所有早退**之前**（否则指针一离开边缘就再也不续），
   *  起手那一帧也不能省。
   *  🔴 滚完**当场把这一趟重算一遍**（`onDragMoveRef`）：位移按**内容坐标**算（见 `originRef`），
   *  而重算读的是栅格盒**当下**的位置 —— 指针一动不动、内容相对它挪了，落格/让位/合法与否
   *  全得跟着变。顺序不能反：先写 `scrollTop`，再重算（拿滚过之后的栅格盒当基准）。
   *  ⚠️ 可滚上限夹在**按下那一刻**：拖动全程内容不变 ⇒ 那一刻量到的就是准的（幽灵盒撑大可滚区
   *  那条老账在 ick 那边有；报表这边预览是格内版式、本来不撑，夹着是白夹不亏）。
   *  ⚠️ `DndContext` 上挂了 `autoScroll={false}`：dnd-kit 那套关掉了，滚动全靠这一趟。
   *  ⚠️ 依赖是**一个布尔**（`dragging`）而不是 `drag` 那个对象：后者每帧都是新的（`setDrag` 每移动
   *  一次就来一发）⇒ 写成依赖等于每帧重启一次 rAF。 */
  const dragging = drag !== null
  useEffect(() => {
    if (!dragging) return
    const host = scrollerRef.current
    if (!host) return
    const maxTop = host.scrollHeight - host.clientHeight
    const maxLeft = host.scrollWidth - host.clientWidth
    let raf = 0
    /** 上一帧的时刻（`performance.now()`）。第一帧按 60fps 那一格算。 */
    let last = 0
    /** 上次重算之后累计滚了多少像素（见下面那条「够半格才重算」）。 */
    let pending = 0
    const tick = () => {
      raf = window.requestAnimationFrame(tick)
      const s = sessionRef.current
      if (!s) return
      const now = performance.now()
      // 这一帧有多长。**夹在 50ms**：切标签页回来或卡一下的那一帧别一口气跳一屏。
      const dt = last ? Math.min(50, now - last) : 16.7
      last = now
      // 🔴 ick 那三个数是**每帧**的量（在 60fps 的 canvas 上量的），而报表画布重得多
      //   （拖动时一帧几十毫秒：实测 ~13–24fps）—— 照搬就成了「比 ick 慢一半多」，
      //   而用户要的是**手感一样**。所以按这一帧实际时长折一下（16.7ms 为基准 = 1×），
      //   再夹在 4× 以内：13fps 那一档也能落到 ick 那个 ~1300px/秒 上，
      //   而一帧最多 88px（≈1.5 行），仍是「连续的小步」不是整页跳。
      const k = Math.min(4, dt / 16.7)
      const at = pointerRef.current
      const hr = host.getBoundingClientRect()
      // 线性斜坡：刚进带 ⇒ `EDGE_MIN`，贴到边或出了视口 ⇒ `EDGE_MAX`
      const speed = (depth: number) => EDGE_MIN + (EDGE_MAX - EDGE_MIN) * Math.min(1, depth / EDGE_SCROLL)
      const dy =
        at.y > hr.bottom - EDGE_SCROLL
          ? speed(at.y - (hr.bottom - EDGE_SCROLL)) * k
          : at.y < hr.top + EDGE_SCROLL
            ? -speed(hr.top + EDGE_SCROLL - at.y) * k
            : 0
      const dx =
        at.x > hr.right - EDGE_SCROLL
          ? speed(at.x - (hr.right - EDGE_SCROLL)) * k
          : at.x < hr.left + EDGE_SCROLL
            ? -speed(hr.left + EDGE_SCROLL - at.x) * k
            : 0
      if (!dx && !dy) return
      const top0 = host.scrollTop
      const left0 = host.scrollLeft
      host.scrollTop = Math.max(0, Math.min(maxTop, top0 + dy))
      host.scrollLeft = Math.max(0, Math.min(maxLeft, left0 + dx))
      const scrolled = Math.abs(host.scrollTop - top0) + Math.abs(host.scrollLeft - left0)
      if (!scrolled) return
      // ⚠️ 浮层**不用**在这儿重摆：它跟的是指针，而滚动时指针没动（内容是从它底下滚过去的）
      // 🔴 **够半格才重算那一次**（2026-10-15 实测加的）：落格是按格取整的，而重算一次 = 整块画布
      //   跟着重渲染（`setDrag`）——每帧都重算会把帧率从 ~300 压到 ~35（那正是「滚起来又慢又顿」的
      //   来源：一帧 28ms，滚得越多帧越少）。改成累计够半格（行的半格，≈18px）才重算：
      //   滚这一趟回到高帧率、速度才是 ick 那个 ~1300px/秒，而卡片最多落后一格、下一帧就贴齐。
      pending += scrolled
      // ⚠️ **按搬运工自己那一层的刻度**折半（第一百九十二轮，用户：「窗口内拖动元件有时候让位
      //    不实时」）：框里的行距/列距比页小得多，拿页的折半去等，在窗口里就等于等好几格。
      const layerPitch = Math.min(s.rowPitches[s.compId] ?? s.rowPitch, s.pitches[s.compId] ?? s.colPitch)
      if (pending < layerPitch / 2) return
      pending = 0
      onDragMoveRef.current?.()
    }
    raf = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(raf)
  }, [dragging])

  // ---- 拉框选卡片 ---------------------------------------------------------
  /** 画布**空白处**按下：可能是「点一下这一页 / 取消选中」，也可能是**拉框选卡片**——走完才知道
   *  是哪一种，指针一动（超过 4px）就当成拉框（与 dnd-kit 那 6px 的激活距离同一档手感）。
   *
   *  卡片与窗口框都自己 `stopPropagation`（外加 `data-card` / `data-report-frame` 两道 `closest`
   *  拦着），所以落在这儿的必定是空白处。**与拖拽各管各的**：那一套绑在组件节点上（dnd-kit），
   *  这一套绑在背景上——两件事本来就没有共同的状态。
   *
   *  🔴 **窗口框那道标记不能叫 `data-panel`**：工作台分栏用的 `react-resizable-panels` 会给**每一块
   *  分栏面板**盖上 `data-panel="true"`（它内部就是按这个属性数面板的），而那几块是画布的**祖先**。
   *  叫 `data-panel` 的话下面这道 `closest` 在画布上**恒为真**——点空白不清选中、拉框也拉不出来，
   *  而且一个错都不报（2026-10-09 用户报的就是「点击画布空白要取消选中」）。改成自有名字即可。
   *
   *  `targetPageId` 是按下那一处**属于哪一页**：瀑布流里整篇连排，点到别的页只该「换当前页 +
   *  取消选中」（那一页的栅格才吃拖拽、新组件也才加在它上面），拉框与拖动都不在那儿起步
   *  ——`gridRef` / 拖动会话 / 下面那个 `page` 认的都是当前页那一份。
   *
   *  两个角存**相对栅格左上角的像素**（指针位置本身存 client 坐标，事件里现取 rect 现换算）：
   *  拉框途中滚一下页面，框也跟得上。 */
  const onCanvasDown = (e: ReactPointerEvent<HTMLElement>, targetPageId: string) => {
    if (mode !== 'edit') return
    // ⓪ **按在滚动条上不算**：滚动条画在滚动容器**里面**，命中的却是容器本身，不拦的话「抓滚动条」
    //    会被当成「点了一下空白」——松手那下就把选中清掉（拖得远一点还会拉出一个框）。
    //    与 iCook 编辑器那记同一个判据，helper 见 `lib/scrollbar-hit`。
    const host = scrollerRef.current
    if (host && onScrollbar(host, e.clientX, e.clientY)) return
    if ((e.target as HTMLElement).closest('[data-card],[data-report-frame]')) return
    if (targetPageId !== page?.id) {
      // 点到别的页：换当前页 + 清选择（从前挂在那一页 section 的 click 上，逐位相同）
      setPageId(targetPageId)
      clearSel()
      return
    }
    const grid = gridRef.current
    if (!grid) return
    const add = e.ctrlKey || e.metaKey
    const start = { x: e.clientX, y: e.clientY }
    let last = start
    let moved = false
    const box = () => {
      const r = grid.getBoundingClientRect()
      return { ax: start.x - r.left, ay: start.y - r.top, bx: last.x - r.left, by: last.y - r.top }
    }
    const onMove = (ev: PointerEvent) => {
      last = { x: ev.clientX, y: ev.clientY }
      if (!moved) {
        if (Math.abs(last.x - start.x) + Math.abs(last.y - start.y) < 4) return
        moved = true
        // 拉框期间别让浏览器把画布上的字选一遍（松手 / 卸载时还原）
        document.body.style.userSelect = 'none'
      }
      setMarquee(box())
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      document.body.style.userSelect = ''
      setMarquee(null)
      if (!moved) {
        clearSel()   // 点一下空白 = 取消选中（老行为原样保留）
        return
      }
      const r = grid.getBoundingClientRect()
      const b = box()
      const ax1 = Math.min(b.ax, b.bx)
      const ax2 = Math.max(b.ax, b.bx)
      const ay1 = Math.min(b.ay, b.by)
      const ay2 = Math.max(b.ay, b.by)
      // **碰到就算选中**（与图形软件一致）：只看相交，不要求整张被框住——要「整张都在框里」
      // 的话，横着扫过一排卡片就会一个都不选中，那手感是坏的。
      //
      // **比的是页面像素，不是格号**（D3.4）：窗口里的子卡坐标是**相对父**的，拿 `layout` 当页格号比
      // 会选中些风马牛不相及的卡。`placementOf` 沿父链给出那一层的原点与列步进，`rectPx` 再算成
      // 页像素——与三个像素面走的是同一条链。老定义父链恒为空 ⇒ 逐位退化成从前那个格号比较。
      const hit = (page?.components ?? [])
        .filter((c) => {
          const at = placementOf(liveDoc, page!.id, c.id, { x: 0, y: 0 }, r.width)
          const px = rectPx(c.layout, { x: at.x, y: at.y }, at.col)
          return px.x < ax2 && ax1 < px.x + px.w && px.y < ay2 && ay1 < px.y + px.h
        })
        .map((c) => c.id)
      if (!hit.length) clearSel()
      else pick(add ? [...new Set([...selectedIds, ...hit])] : hit)
    }
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
  }

  /** 拉框的那只矩形（**只在拖动中出现**）。`pointerEvents:'none'` 是必须的——它盖在卡片上，
   *  收事件的话松手那一刻就选不到东西了。 */
  const marqueeBox = marquee ? (
    <div
      style={{
        position: 'absolute',
        left: Math.min(marquee.ax, marquee.bx),
        top: Math.min(marquee.ay, marquee.by),
        width: Math.abs(marquee.bx - marquee.ax),
        height: Math.abs(marquee.by - marquee.ay),
        border: `1px solid ${SELECT_ACCENT}`,
        background: 'rgba(22, 119, 255, .12)',
        borderRadius: 2,
        pointerEvents: 'none',
      }}
    />
  ) : null

  // ---- 组件与页面 ---------------------------------------------------------
  /** 加一张卡片。`chartType` 只在图型磁贴上给：那 37 块磁贴各自说清了自己是哪一种，
   *  点下去就该得到**那一种**，而不是一张默认柱状图再让用户去右栏找。组件磁贴（指标卡/明细表/
   *  文本/筛选器）不传它。 */
  const add = (type: ReportComponentType, chartType?: ReportChartType) => {
    if (!page) return
    if (type === 'image') {
      // 图片块比别的多一步「选文件」，所以整条路是异步的（其余类型仍是同步落卡）
      void addImage()
      return
    }
    // 窗口走自己那条：它多两条几何约束（内容区至少剩 1 行、同矩形不重复），失败原因是
    // 具体的 `PanelIssue`，说得出「哪里放不下」——比一句笼统的 `noRoom` 有用。
    if (type === 'panel') {
      const p = addPanelAt(draft, page.id)
      if ('issue' in p) {
        message.warning(t(`ai.report.design.panels.issue.${p.issue}`))
        return
      }
      update(p.doc)
      pick([p.panelId])
      return
    }
    // 筛选器格子也走自己那条：它**落在页顶**，并把这一页其余的卡片整体下移一格（`insertFilterCell`）。
    // 走通用的 `addComponent` 只会把它塞进某处空位——筛选栏是这一页的抬头，不是一块随手挪的卡；
    // 而且塞在中间的话，作者把它拖到顶上时又要与谁撞上。**一页可以摆好几格**（2026-09-27 撤掉
    // 「一页一个」的上限：一页很长时，页尾要拨条件的人得先滚回页首——同一条筛选器在几个位置
    // 各放一份、取值只有一份，是就近可拨而不是重影）。第二格走同一条规矩（落页顶、其余整体下移），
    // 落点随后由作者拖。返回 `null` 只剩「这一页不在这份文档里」一种情形，静默收场。
    if (type === 'filter') {
      const f = insertFilterCell(draft, page.id)
      if (!f) return
      update(f.doc)
      pick([f.componentId])
      return
    }
    // 新卡片落在**选中的那张卡所在的那份源**上：`defaultQuery` 是按这份源的字段拼的，卡片却绑在
    // 别份源上的话，当场就是一条对不上的查询（保存报 UNKNOWN_FIELD）。单源报表**不写 `source`**
    // ——存量文档那套「缺省 = 第一份源」照旧，新建的也不给自己多造一个键。
    const owner = dataSources.length > 1 ? activeSourceId : undefined
    const r = addComponent(
      draft,
      page.id,
      type,
      {
        fields,
        ...(owner ? { source: owner } : {}),
        ...(chartType ? { chart: chartType } : {}),
        ...(type === 'text' ? { text: t('ai.report.design.textDefault') } : {}),
        // 标题条那句话说在 `heading.text` 上（不是组件级那个 `text`——那是文本支专有的键），
        // 所以它有自己的缺省文案：卡片一落下来就写着「小标题」，作者点一下就能改成真标题。
        ...(type === 'heading' ? { text: t('ai.report.design.headingDefault') } : {}),
      },
      // 🔴 **占位块追加到「末尾」**（用户口径 2026-10-16：「irt 占位块也自动插入到末尾」）：
      //    别的卡落「版面的第一个空处」（离视线近，随后由作者拖到想要的地方），占位块不一样 ——
      //    它要表达的是「**在这一页的最后留出一块地方**」，落在中段等于把读者读过的那一段
      //    整个往下推一格。与 ick 组件库那一档（`ICanvasPalette` 的「追加到末尾」）同一份口径，
      //    见 `report-design.ts` 的 `tailSlot`。
      type === 'spacer' ? 'tail' : 'free',
    )
    if (!r) {
      message.warning(t('ai.report.design.noRoom'))
      return
    }
    update(r.doc)
    pick([r.componentId])
  }

  /** 图片块那一条：**先选文件，再落卡**。选文件与它的三种失败提示全在 `pickImageData` 里
   *  （两个入口共用一支，见那个模块）。这里只剩两件本地的事：整份报表的图片数到顶没有，
   *  以及拿到图之后按哪一页哪份源落卡。
   *
   *  **取消选文件 = 这张卡根本不落**，与「点了没反应」是同一个观感：留着「先落一张空白卡再等
   *  作者补图」那种中间态，这条路中间每一次自动保存都会撞 `IMAGE_MISSING`（协议那一侧图片块
   *  必须带图），用户会看到一句自己没做错什么的报错。 */
  const addImage = async () => {
    if (!page) return
    if (countImages(draftRef.current) >= MAX_IMAGES) {
      message.warning(t('ai.report.design.image.full', { n: MAX_IMAGES }))
      return
    }
    const data = await pickImageData()
    if (!data) return
    // 对话框那几秒里这份稿子可能已经变了（切页、撤销、另一个异步回调落地），所以**读的是
    // `draftRef.current`**（本文件里所有跨 `await` 的读都走它）而不是点下磁贴那一刻捕获的那份。
    // 页 id 照旧用捕获的那个：页是按 id 找的，找不到就是 null（这句稿子已经没这一页了）。
    const r = addComponent(draftRef.current, page.id, 'image', { fields, image: data })
    if (!r) {
      message.warning(t('ai.report.design.noRoom'))
      return
    }
    update(r.doc)
    pick([r.componentId])
  }

  /** 把选中的那张卡片改绑到另一份源上。**连查询一起换**：旧源的列名在新源里几乎必然不存在，
   *  留着就是保存被拒（UNKNOWN_FIELD），而换源本来就意味着重新绑定。那些刀口全在
   *  `rebindComponent` 里（重拼 query、删 `format`、删超额的 `chart.series`）。 */
  const changeComponentSource = (sourceId: string) => {
    if (!page || !selected) return
    const rebound = rebindComponent(selected, fieldsBySource[sourceId])
    update(
      patchComponent(draft, page.id, selected.id, {
        ...rebound,
        ...(rebound.data ? { data: { ...rebound.data, source: sourceId } } : {}),
        // **显式写出来**：`rebindComponent` 是「删掉 `format` 这个键」，`patchComponent` 按 patch
        // 里**出现过的键**去删——这一行不写，旧规则原样活下来，保存时按旧列名报 UNKNOWN_COLUMN。
        format: undefined,
      }),
    )
  }

  /** 校验错误按 `pages[i].components[j]` 前缀归到具体卡片，面板只拿得到组件内的后缀 */
  const issuesOf = useCallback(
    (compId: string) => {
      const idx = (draft.pages ?? []).findIndex((p) => (p.components ?? []).some((c) => c.id === compId))
      if (idx < 0) return []
      const ci = (draft.pages[idx].components ?? []).findIndex((c) => c.id === compId)
      const prefix = `pages[${idx}].components[${ci}]`
      return issues
        .filter((i) => i.path === prefix || i.path.startsWith(`${prefix}.`))
        .map((i) => ({ ...i, path: i.path.slice(prefix.length).replace(/^\./, '') }))
    },
    [issues, draft.pages],
  )
  /** 红框按**全篇**算：瀑布流里别的页上的错也得画出来，而 `issuesOf` 本来就跨页找得到 */
  const erroredIds = new Set(
    (draft.pages ?? [])
      .flatMap((p) => p.components ?? [])
      .filter((c) => issuesOf(c.id).length)
      .map((c) => c.id),
  )
  /** 落在**数据源这一层**的错误（`dataSources[i]…`），按源 id 归好——右栏那一行上挂一枚标。
   *
   *  `issuesOf` 那半管卡片（前缀是 `pages[i].components[j]`），这半管源（前缀是 `dataSources[i]`），
   *  两半**互不相干**：关联建不出来时 sidecar 把那份源往下判卡片的模型置空，于是只报这一条、
   *  不叠一串假的「字段不存在」——那种错在**任何一张卡片上都没有落脚处**，从前只有一句 toast
   *  （而那句话说的还是「已标在对应卡片上」）。
   *
   *  `path` 已剥成相对路径（`join` / `sheet`），所以下面念它与属性面板念卡片那套是同一个
   *  `issueGroups`。`dataSources` 整数组那条与下标越界的都归不到行上，见 `sourceIssuesOf`。 */
  const sourceIssues = sourceIssuesOf(issues, dataSources)

  /** 拖动中的文档：把这次会话里每一张的新位置盖进去，好让**框跟着成员走**。
   *  不这样做，整组拖动时框会钉在原地不动——看着像「卡片跑了、框还留着」。 */
  const liveDoc = useMemo<ReportDoc>(() => {
    if (!drag || !page) return draft
    const rects = drag.rects
    return {
      ...draft,
      pages: (draft.pages ?? []).map((p) =>
        p.id !== page.id
          ? p
          : { ...p, components: (p.components ?? []).map((c) => (rects[c.id] ? { ...c, layout: rects[c.id] } : c)) },
      ),
    }
  }, [draft, drag, page])

  /** 一个组件**实际**画在哪一层（D3.4）：步进 `renderLayerOf`——那是**画布与 HTML 面共读的那
   *  一处**（D3.5 起）。渲染那棵树（`renderLevel`）与拖动这几条判据读的是同一个函数，两边判得
   *  不一样就会出现「画在框里，让位时却按页级算」这种自相矛盾；面与面各写一遍则是「设计器里
   *  在框里、产物里在页上」。 */
  const ownerOfIn = (p: ReportPage, frameIds: Set<string>, id: string): string | null =>
    renderLayerOf(p, id, frameIds)

  /** 一个窗口标题栏上列着的那几条筛选器（`panel.filters` → `draft.filters` 里的定义）。
   *
   *  **悬空的 id 在这里被滤掉**（筛选器删了、引用还没清干净）：于是「标题栏里画着一个不存在
   *  的东西」这条症状不会出现在设计器里，与产物那边 `panelFilterBarHtml` 解析不出就整条不出
   *  是同一条判据。deleted 的那些**留在文档里**（写侧 `clearPanelFilterRefs` 管这件事），
   *  这里只负责画的时候不画。 */
  const panelHeadFiltersOf = (comp: ReportComponent | undefined): ReportFilter[] => {
    const ids = comp?.panel?.filters ?? []
    if (!ids.length) return []
    const byId = new Map((draft.filters ?? []).map((x) => [x.id, x]))
    const out: ReportFilter[] = []
    for (const id of ids) {
      const f = byId.get(id)
      if (f) out.push(f)
    }
    return out
  }

  /** 一页的节点，**按树画**（D3.4）。页面级的组件进页栅格；窗口**声明过的**子卡
   *  （`children`，D3.1 起）进框里那张 12 列栅格——`PanelBox` 的内容区（CSS 的 `padding: pad`
   *  正好就是 §3.2 那一圈内边距）。**嵌套几何因此一行像素都不用算**：盒模型给出来的位置，
   *  与 `placementOf` 给三个像素面的那套同源。
   *
   *  **归属用 `declaredOwnerOf`，不是 `panelOwnerOf`**：后者第 2 步是几何回落，会把老定义里
   *  「几何上落在框里」的卡片也算成子卡——老定义一条 `children` 都没有，拿它当树，老报表一打开
   *  就整页重排（与「老定义渲染一像素不变」冲突）。走声明这条路，老定义全在页级，逐条与从前相同。
   *
   *  **每个组件只画一次**（按最内层的声明者）；`seen` 加两道保险，都只对手改坏的文档起作用：
   *  ①声明者链上（自己往上任何一处）有环 ⇒ 那个组件退回页级（不然谁也不画，整页像丢了东西）；
   *  ②声明者的框画不出来（id 不在这一页、layout 是坏的）⇒ 子卡也退回页级（与从前一样）。 */
  const ghostIds = useMemo(() => new Set((drag?.ghost ?? []).map((g) => g.comp.id)), [drag])
  const renderLevel = (
    p: ReportPage,
    frames: PanelFrame[],
    frameIds: Set<string>,
    ownerId: string | null,
    live: boolean,
    seen: Set<string>,    /** **这一层**的行距（含 gap）：页那一层是 `ROW_PITCH`，进窗口换成 `innerRowPitch`。
     *  往下传三处——卡片（图的高按行数算）、框自己的标题栏那条带、以及**再往下一层**
     *  的窗口。与产物那一面 `levelHtml` 的 `row` 是同一个东西、同一条式子。 */
    row: number = ROW_PITCH,
  ): ReactNode[] => {
    const comps = p.components ?? []
    const ownerOf = (id: string) => ownerOfIn(p, frameIds, id)
    const here = new Set<string>(seen)
    const nodes: ReactNode[] = []
    // **框先落笔**（框在卡片下面）。`frames` 已经是「外框先落笔」的序（见 `panelFrames`），
    // 递归本身也保序：内层的框是外层的孩子，DOM 上就压在它上面。
    for (const f of frames) {
      if (here.has(f.id) || ownerOf(f.id) !== ownerId) continue
      here.add(f.id)
      // 标题栏那一排要的东西：**得回 `comps` 里把窗口那个组件找回来**——`PanelFrame` 是几何与
      // 外观算出来的，身上没有 `filters`。**一条都没有时不传 `head`**：`PanelBox` 那边就不画
      // 那一段（与产物 `panelHeadBarHtml` 回空串同一件事）。
      const headFilters = panelHeadFiltersOf(comps.find((c) => c.id === f.id))
      // 进这个框的内容区：行距按它的 pad 与内容区行数收一次（与 `report-panels.descendInto`
      // 是同一处式子——`innerRowPitch` 两边共用）
      const rowInner = innerRowPitch(f.outer.h, f.headerRows, f.pad, row)
      nodes.push(
        <PanelBox
          key={`panel:${f.id}`}
          frame={f}
          theme={canvasTheme}
          row={row}
          rowInner={rowInner}
          // 框在拖动中跟着**指针**走（`drag.rects`），不在拖动中就按文档里那一份
          layout={drag?.rects[f.id] ?? f.outer}
          selected={f.id === selectedId}
          dragging={drag?.panelId === f.id}
          invalid={drag?.panelId === f.id && !drag.valid}
          frozen={!live}
          head={
            headFilters.length
              ? {
                  filters: headFilters,
                  state: filterState,
                  options: filterOptions,
                  dimensionKinds,
                  onState: setFilterState,
                }
              : undefined
          }
          onSelect={() => {
            // 瀑布流里别的页上的框也能点：点一下那一页就成了当前页（与点卡片同一个手势）
            setPageId(p.id)
            pick([f.id])
          }}
        >
          {renderLevel(p, frames, frameIds, f.id, live, here, rowInner)}
        </PanelBox>,
      )
    }
    for (const comp of comps) {
      // 窗口**不是一张卡**：它没有格子内容，框由上面那一趟画。这里再出一个 `DesignerCard`
      // 就会在框上叠一只空卡片壳（连着选中环与手柄都多一副）。
      if (comp.type === 'panel' || here.has(comp.id) || ownerOf(comp.id) !== ownerId) continue
      // 🔴 **搬运工不在网格里画**（2026-10-15）：它们此刻在**幽灵浮层**上（跟指针、压在最上层、
      // 不被任何容器裁），网格里原位只留一只落点虚框（见 `renderTree` 尾巴那一趟）。
      if (ghostIds.has(comp.id)) continue
      here.add(comp.id)
      const active = drag?.movingIds.includes(comp.id) ? drag : null
      const layout = drag?.rects[comp.id] ?? comp.layout
      nodes.push(
        <DesignerCard
          key={comp.id}
          comp={comp}
          layout={layout}
          state={states[comp.id]}
          theme={canvasTheme}
          cardStyle={draft.report?.cardStyle}
          headAlign={draft.report?.headAlign}
          legendAlign={draft.report?.legendAlign}
          reportFmts={draft.report?.numberFormats}
          vars={varsOf.get(p.id)!}
          // 筛选器格子里的那条栏要的东西（一份构造见 `filterPropsOf`）。**独立成一个 prop 而不是
          // 塞进 `Cell`**：`Cell` 是设计器与只读预览共用的纯渲染原语，它不认识筛选状态，
          // 也别让它认识（见 `DesignerCard` 注释）。
          filter={filterPropsOf(comp)}
          dragging={!!active}
          invalid={!!active && !active.valid}
          frozen={!live}
          row={row}
          selected={comp.id === selectedId}
          multi={extraIds.includes(comp.id)}
          errored={erroredIds.has(comp.id)}
          // 拖列宽（T6）：与右栏那排显隐开关**同一个出口**（`setTableColumn` → 同一份定义里
          // 同一个键），所以两处不会各写各的。冻结的页不给——那一页这时不可编辑。
          onColResize={
            live && comp.type === 'table'
              ? (name, w) => update(patchComponent(draft, p.id, comp.id, setTableColumn(comp, name, { w })))
              : undefined
          }
          // 拖「图表 + 明细表」中间那条分界线：改 `chartTable.split`，与右栏「图占几成高」
          // 同一个键（只松手时写一次，别让每一帧都记一步撤销）。
          onChartSplit={
            live && comp.type === 'chart_table'
              ? (split) =>
                  update(patchComponent(draft, p.id, comp.id, { chartTable: { ...chartTableSpecOf(comp), split } }))
              : undefined
          }
          onSelect={(additive) => {
            setPageId(p.id)
            // Ctrl/⌘ 点是「加一个/摘一个」，普通点是「就选这一张」
            if (additive) togglePick(comp.id)
            else pick([comp.id])
          }}
        />,
      )
    }
    // 🔴 **落点虚框 + 原位占位画在「搬运工那一层」的栅格里**（2026-10-15 第一百六十五轮）：
    //    子卡的格号是相对父的，画到页那一层上去会跑到框外面去 —— 按 `ownerId` 认层就对了。
    //    落点虚框：用户口径「要有插入位置提示」＋「不能在自己身上标识」⇒ 它落在**版面里**那一格，
    //    那一刻它已经被让空了，所以一定看得见；无效时红（与卡片那圈环同一套色）。
    //    原位占位：被拖的那几件此刻在**幽灵浮层**上（网格里被 `ghostIds` 跳过了），
    //    原位那几行得有东西撑着 —— 否则那一层会在拖动中缩一下、下面整片跟着跳上来。
    //    ⚠️ 占位摆在**模型里的位置**（不是落点）；摆在**源页/源层**（跨页时不摆目标页那一边）。
    if (drag?.slotRect && drag.slotLayer === ownerId && (drag.host?.pageId ?? page.id) === p.id) {
      const holdHere = !drag.host || drag.host.pageId === p.id
      if (holdHere) {
        for (const g of drag.ghost ?? []) {
          nodes.push(
            <div
              key={`hold:${g.comp.id}`}
              style={{
                gridColumn: `${g.comp.layout.x + 1} / span ${g.comp.layout.w}`,
                gridRow: `${g.comp.layout.y + 1} / span ${g.comp.layout.h}`,
                pointerEvents: 'none',
              }}
            />,
          )
        }
      }
    }
    return nodes
  }

  /** 一格的**筛选器 props**（网格里那张卡与浮层上那张共用这一份构造，2026-10-15）。
   *
   *  - **画的是整份清单**（`pageFilters`）：被某个窗口标题栏列上的（`panel.filters`）**照画不误**
   *    （2026-09-27 用户拍板「一律都画，仍然要分窗口级」）——产物那一面就是这么画的，两面得同一份
   *    判据（方案 §4.3「画布与产物同源」）。两处是**同一份取值**：拨画布这一颗，那个窗口标题栏上
   *    那一颗跟着变。
   *  - 摆放是**这一格**的属性（`filterAlignOf` / `filterValignOf` 一处分派）：多页各放一个是各摆
   *    各的，**同一页摆两格也是各摆各的**（2026-09-27 起一页可以好几格，见 `insertFilterCell`）；
   *    而 `state` 是所有这些格子**共用**的那一份，所以拨哪一格别的格子跟着走。 */
  const filterPropsOf = (comp: ReportComponent): CardFilterProps => ({
    filters: pageFilters,
    state: filterState,
    options: filterOptions,
    dimensionKinds,
    align: filterAlignOf(comp),
    valign: filterValignOf(comp),
    onState: setFilterState,
  })

  /** 一页整棵树。`live`：连续视图里非当前页那些是「冻结」的——照样画、照样能点选（点一下那一页就   *  成为当前页，接着就能拖），但不接拖拽（拖动会话绑的是当前页那张栅格的 `gridRef`）。
   *  ⚠️ 读的是**编辑视角**（`editView`），不是产物形态（`report.view`）—— 见那一处的注释。 */
  const renderTree = (p: ReportPage) => {
    const live = editView === 'paged' || p.id === page.id
    // 🔴 **跨页拖动那一笔寄放**（2026-10-15）：被拖的那几件此刻「住」在 `drag.host.pageId` 那一页上
    //    —— 源页把它们摘掉、目标页把它们接上（版式仍由 `drag.rects` 给，渲染那一层本来就这么取）。
    //    模型一动不动 ⇒ 手势取消（Esc）什么都不用回滚，只有松手才真写文档。
    const host = drag?.host
    const ids = host ? new Set(host.comps.map((c) => c.id)) : null
    const page0 =
      !host || !ids
        ? p
        : host.pageId === p.id
          ? { ...p, components: [...(p.components ?? []).filter((c) => !ids.has(c.id)), ...host.comps] }
          : ids.size && (p.components ?? []).some((c) => ids.has(c.id))
            ? { ...p, components: (p.components ?? []).filter((c) => !ids.has(c.id)) }
            : p
    const frames = panelFrames(liveDoc, p.id)
    const nodes = renderLevel(page0, frames, new Set(frames.map((f) => f.id)), null, live, new Set(), ROW_PITCH)
    // 🔴 **Ctrl 那一趟：把「要放进去的那只窗口」的内容区框一下**（第一百八十一轮）——
    //    归属会变，没有提示的话作者不知道会落到哪儿。
    const tgt = drag?.ctrlTarget ? frames.find((f2) => f2.id === drag.ctrlTarget) : undefined
    if (tgt) {
      nodes.push(
        <div
          key="ctrl-target"
          style={{
            gridColumn: `${tgt.inner.x + 1} / span ${tgt.inner.w}`,
            gridRow: `${tgt.inner.y + 1} / span ${tgt.inner.h}`,
            border: `2px dashed ${SELECT_ACCENT}`,
            borderRadius: CARD_RADIUS,
            background: 'rgba(22, 119, 255, .08)',
            pointerEvents: 'none',
          }}
        />,
      )
    }
    return nodes
  }

  /** 新建窗口（画布上那排浮动动作里唯一的一颗）：把选中的那几张**圈起来**——外接矩形顶上再加
   *  一行标题栏就是框。失败原因是**返回值**不是抛错（`report-design.PanelIssue`），
   *  这里按原因翻一句人话——那几句在语言包里，不在这个文件里。
   *
   *  **不给默认标题**：空标题的框在产物里就是一只能装东西的框，想写名字去右栏写。
   *
   *  几何那点事全在 `wrapPanel` 里（框钳在 0 以上、差的行把这批卡整体下移、挪不动就拒），
   *  这里只负责报错和选中新框——**别在这儿自己算矩形**，那份算术是有单测的纯函数。
   *
   *  **D3.8：跨层的多选不能圈**。`wrapPanel` 算的是**某一层**的包围盒、整批按同一个格位移挪——
   *  窗口**声明过**的子卡坐标是相对父的（§3.2），混进来会把页级的格号写进它们的相对字段
   *  （松手就改坏了）。规矩因此是**同父才能圈在一起**：这一批里只有页级的那几张进框
   *  （`ownerOfIn === null`，也就是「父是页」），窗口里的那几张给一句提示。
   *
   *  （**「在窗口里再圈一个窗口」这一版没做**：那要按**那一层**的边界校验、新建的框还得写进父的
   *  `children` 并把这批卡的坐标再折一层，是另一条建框路。见 D3.8 落地块的「没做」。） */
  const makePanel = () => {
    if (!page) return
    const frameIds = new Set(panelFrames(liveDoc, page.id).map((f) => f.id))
    const sameLayer = selectedIds.filter((id) => ownerOfIn(page, frameIds, id) === null)
    const dropped = selectedIds.length - sameLayer.length
    const r = wrapPanel(draft, page.id, sameLayer, gridRef.current?.getBoundingClientRect().width ?? 0)
    if ('issue' in r) {
      message.warning(t(`ai.report.design.panels.issue.${r.issue}`))
      return
    }
    if (dropped) {
      message.info(t('ai.report.design.panels.nestedSkipped', { n: dropped, defaultValue: zh ? `只有同一个父（同一层）下的卡片才能圈在一起：窗口里那 ${dropped} 张不跟着圈` : `Only cards under the same parent can be wrapped together — ${dropped} inside a panel were left out` }))
    }
    update(r.doc)
    pick([r.panelId])
  }

  /** **导出这一份报表**（头卡片那颗下拉 → 面板 → 这里）。
   *  与老页面 `doExportReportArtifact` 逐条同构：定义从**树里那份**读（`artifactJsonPathOf`），
   *  文案由四个 label helper 拼（产物里那几处随语言变的字就靠它们）。 */
  const doExportReport = (kind: ReportExportKind, options: ReportExportOptions) => {
    const reportPath = artifactJsonPathOf(run)
    if (!reportPath) return
    const key = `report-export-${kind}`
    void message.loading({ key, content: t('ai.report.exporting'), duration: 0 })
    void runReportExport(
      kind,
      { projectId: run.projectId, reportPath },
      {
        title: t('ai.report.title'),
        empty: t('ai.report.cellEmpty'),
        noBase: t('ai.report.editNoBase'),
        scoped: t('ai.report.scoped'),
        wmLine: t('ai.report.watermarkLine'),
        ui: reportArtifactLabels(),
        filters: reportFilterLabels(),
        seal: reportSealLabels(),
      },
      options,
    )
      .then((written) => {
        // 取消保存框 / 取消目录选择时返回 false：把那条 duration:0 的「正在导出」收掉，
        // 否则它会一直挂在屏幕上（卡片导出的目录选择尤其容易走到这一支）。
        if (written) message.success({ key, content: t('ai.report.exportDone') })
        else message.destroy(key)
      })
      .catch((e: Error) => {
        // 留一条控制台线索：截图/汇报里只看得见那句「导出失败：…」，而堆栈与 kind 只有这里有
        console.error(`report export failed (${kind})`, e)
        message.error({ key, content: `${t('ai.report.exportFailed')}：${e.message}` })
      })
  }

  /** 把那两枚按钮交出去（见 `historyRef` 的注释）：**填 ref 不触发重画**，所以还要叫一声。
   *
   *  🔴 **叫的那一声要经 ref 递，不能直接进依赖表**（2026-10-09 真机：右栏卡成 25 帧/秒的
   *  无限重画，量到静置 3 秒里 DOM 被改 76 次、全是 `.ant-tabs-tabpane-hidden` 的子节点
   *  拆了又装）。链条是：宿主给的是内联箭头（`() => setTick(n => n + 1)`，每次渲染都是新
   *  身份）→ 进依赖表 ⇒ 每次渲染都判「变了」→ 跑 effect → 叫那一声 → 宿主 setState →
   *  两边一起再渲染 → 又一个新的箭头……**永远追不上**。递 ref 之后身份再不进依赖表，
   *  effect 只在 `edit` / `undo` / `redo` 真变时才跑。 */
  const notifyHistoryRef = useRef(onHistoryChange)
  notifyHistoryRef.current = onHistoryChange
  useEffect(() => {
    if (!historyRef) return
    historyRef.current = { canUndo: canUndo(edit), canRedo: canRedo(edit), undo, redo }
    notifyHistoryRef.current?.()
  }, [edit, historyRef, undo, redo])

  const save = async (opts?: { silent?: boolean }) => {
    setSaving(true)
    const key = `report-design-${run.id}`
    if (!opts?.silent) message.loading({ key, content: t('ai.report.design.saving'), duration: 0 })
    try {
      // 日期链在这里**盖上**（§3.2）：首维是日期变换维度的卡片，存下去时带一条「当前级 + 两级」的
      // 阶梯。盖在 client 而不是让 sidecar 推导，是为了让这份推导只有一份实现（`report-drill.ts`）；
      // 已经在定义里写了阶梯的卡片一个字节都不动。**没变化时它是同一个引用**，于是下面那一句
      // 「把盖过的写回草稿」对绝大多数存盘来说是个空操作。
      const kindsBySource = Object.fromEntries(dataSources.map((s) => [s.id, fieldsBySource[s.id]?.dimensionKinds]))
      const stamped = drillStampChains(draft, kindsBySource)
      /** 发起这一趟保存时手上的那份草稿。**下面写回时要拿它认人**：存盘是异步的，这期间人可能
       *  又改了一页，那时 `stamped` 已经是一份旧快照，写回去等于把那一改动抹掉——与
       *  「换了一份报表就清栈」那条 effect 是同一类毛病（那一处的账写在它自己的注释里）。 */
      const draftAtSave = draft
      const r = await saveReportDraft(run.projectId, { runId: run.id, report: stamped })
      if (r.errors?.length) {
        setIssues(r.errors)
        message.error({ key, content: t('ai.report.design.saveIssues', { n: r.errors.length }) })
        // 有错就把预览切回设计态：错误描在卡片上，用户在预览里看不到
        setMode('edit')
        // 落在数据源这一层的错**标在右栏数据源那一行**上，而那一块只在**没选中卡片**时才画
        // （选着卡片报下来，右栏是属性面板，那枚标一个字都露不出来）。这与上面那句把预览切回来
        // 是同一条理由：**错误标在哪儿，就把哪儿摆到人眼前**。
        // 卡片级的错**不动选中**——那时属性面板正是显示它的地方，清掉等于把刚说出口的话收回去。
        // 两类同时中时偏向清（卡片那头还有画布上的红框接着，源的这枚标是它唯一的落脚处）。
        if (r.errors.some((e) => sourceIssuesOf([e], dataSources).size)) setSelectedId(null)
        return
      }
      if (r.message) {
        message.error({ key, content: r.message })
        return
      }
      setIssues([])
      if (!opts?.silent) message.success({ key, content: t('ai.report.design.saved') })
      // 顺序是有讲究的：先让父组件把「源」换成刚落盘那一份（重算过的 cube 在里面），
      // 回来之后再置 `saved`——反过来的话，中间那一帧会拿着**旧的** cube 去归并数字。
      // 打上「自己刚存过」的戳：父组件换回来的 `source.doc` 是**回写过的**那份，
      // 采纳 effect 不能把它当外部改动（否则选中被清、撤销栈被清空）。
      saveEchoRef.current = Date.now()
      await onSaved(r.run)
      setSaved(stamped)
      // 屏幕要与存下去的那份一致：盖出来的阶梯回到草稿里，右栏当场能看见它、也能删它。
      // ⚠️ **只在草稿没动过时才写回**：`stamped` 是发起这一刻的快照，草稿要是已经往前走了
      //    （存盘途中又建/删了一页），写回等于把那一改动抹掉。那一版仍在草稿里、也仍然 `dirty`
      //    （`saved` 是旧的 `stamped`），上面那颗自动保存会把它再存一次，阶梯下一趟照样盖得上。
      if (stamped !== draftAtSave && draftRef.current === draftAtSave) update(stamped)
    } catch (e) {
      message.error({ key, content: (e as Error).message })
    } finally {
      setSaving(false)
    }
  }

  /** `save` 的 ref：自动保存那颗 effect **不能**把 `save` 放进依赖 —— 它每帧都是新函数，
   *  依赖里带上它等于每帧清一次定时器，防抖永远等不到点火（症状是「自动保存从来不动」）。 */
  const saveRef = useRef(save)
  saveRef.current = save

  /** `dirty` 的 ref 镜像：下面那记「走之前冲一次」跑在**卸载**那一刻，那时闭包读 state 拿到的是
   *  这一帧的旧值，而它读错一格的代价是「最后一版静默丢掉」（iCook 那边为同一件事也留了一面
   *  `dirtyRef`）。 */
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty

  /** **已经试过落盘的那一版草稿**（按**引用**认：草稿是 spread 出来的，改一次就是一个新对象）。
   *
   *  🔴 它挡的是**反复重试**：存盘失败时（比如「有 3 处需要改」那种校验错）`dirty` 会一直是 true，
   *  而 `saving` 一落回 false 这颗 effect 就会再排一次 —— 少了这一道，那声报错会每 600ms 弹一次、
   *  sidecar 也跟着被敲一次，直到人真去改下一处为止。iCook 那条路也是「**下一次改动才再试**」。
   *  成功那条路用不上它（`setSaved` 一落，`dirty` 就是 false 了）。 */
  const attemptedRef = useRef<ReportDoc | null>(null)

  /** **自动保存**（用户口径 2026-10-09：「改为自动保存，删除按钮」，同日又一条：「要和 ick 一样
   *  自动保存」）：草稿一变就防抖存一次。
   *
   *  600ms 与 iCook 那条写回**用的是同一个数**（够长，打字期间不会一直存；够短，松手到落盘之间
   *  没有可感知的等待）。
   *  ⚠️ `!saving` 是防重入：上一次还在飞就先不排下一次 —— 它落回 false 时这颗会再跑一趟，
   *  那时才轮到这一版。 */
  useEffect(() => {
    if (!dirty || saving) return
    if (attemptedRef.current === draft) return
    const timer = setTimeout(() => {
      attemptedRef.current = draft
      void saveRef.current({ silent: true })
    }, 600)
    return () => clearTimeout(timer)
  }, [dirty, draft, saving])

  /** **走之前冲一次**（iCook 的 `flush` 同一条规矩）：关掉预览面板、换一份文件、退出设计器时，
   *  还压在防抖里那 600ms 内的改动照样落盘 —— 少了它，最后敲的那几个字会**静默**丢掉。
   *
   *  只有**预览↔编辑**这一处不冲：那一栏跑的是**内存里这份 `draft`**
   *  （`ReportPreviewFrame report={draft}`），与 iCook 那条「预览读盘上那份字节、不冲就是旧样子」
   *  不是一回事，冲它只会白写一次。
   *
   *  ⚠️ 卸载之后 `save` 里那几个 `setState` / `message` 都落在已经走了的组件上：React 18 不再为此
   *  报警，而**失败时那一句提示要留着** —— 它是「你刚改的东西没存上」唯一的出口。
   *  ⚠️ 上一次还在飞时这一冲不等它（等不了，组件已经没了）：两笔会同时在途。宁可多写一次
   *  （两边都是整份文档，后落的那份赢），也不要为了整齐把这最后一版丢掉。 */
  useEffect(() => () => {
    if (dirtyRef.current) void saveRef.current({ silent: true })
  }, [])

  if (!page) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('ai.report.layout.emptyPage')} />
  }

  /** 预览那一栏拿的值表。**必须按 `states` 记忆**：这里每渲染一次现造一个对象的话，
   *  `ReportPreviewFrame` 的增量推送判据（按引用比 `values`）每次渲染都判「变了」——
   *  于是随便一次重渲染（自动保存翻状态、悬停、拖拽）都会把整份图表的 option 重推一遍，
   *  读者看到的就是**图表隔一会儿闪一下**。 */
  const values: SnapshotValues = useMemo(
    () => Object.fromEntries(Object.entries(states).map(([id, s]) => [id, s.result])),
    [states],
  )

  /** 预览那一栏的主题签名（见 `ReportPreviewFrame.themeKey`）：**生效的名字 + 自定义那套的原文**。
   *  名字管「预置之间换」，原文管「自定义里改了哪一格」——只比名字的话，逐格改颜色那一路
   *  （名字恒是 `custom`）签不出变化，预览那一栏就不会重建。 */
  const previewThemeKey = `${artifactThemeName(draft)}:${JSON.stringify(draft.report?.customTheme ?? null)}`

  /** 挑主题那一下的**唯一写入方**（头卡片那颗「导出 ⌄」面板里的版式项与「设置 → 主题管理」
   *  都递到这儿）。
   *
   *  两条判据：
   *  - **挑预置 = 落 `theme` 并把 `customTheme` 删掉**：留着的话 `customTheme.base` 会盖住
   *    刚挑的那一套（读者看到的仍是自定义那套），症状是「换了没反应」。
   *  - **挑「自定义」= 长出 `customTheme`**（已经在里面就什么都不做）：起点是**当前生效的那套
   *    预置**，作者接着逐格改。`overrides` 从空开始——空的与 base 逐格相同，产物那边连第五个
   *    主题都不发（见 `extraThemeOfDoc`），所以「点进去又点出来」在产物上不留痕迹。 */
  const pickTheme = (name: string) => {
    if (name === CUSTOM_THEME_NAME) {
      if (!draft.report?.customTheme) {
        update(setReportMeta(draft, { customTheme: { base: themeNameOf(draft.report?.theme), overrides: {} } }))
      }
      return
    }
    update(setReportMeta(draft, { theme: name, customTheme: undefined }))
  }

  /** **产物那一面**的可改项：导出面板（头卡片「导出 ⌄」那一条）与右栏「页面」tab 里的
   *  「版式管理 / 主题管理」收的是**同一个对象**——同一个写入方，所以两边永远一致。 */
  const outputSettings: ReportOutputSettings = {
    // `view` 缺省 = paged（与 sidecar 那边、与产物那条 `?? 'paged'` 同一条口径）；
    // 页名恒显（2026-10-17 用户：「把分页名称删除掉，要一直显示，不需要切换」）——
    // 这里不再往产物那一面递任何页名开关。
    view: draft.report?.view ?? 'paged',
    // 名字可能是第五个：`custom`（定义里有 `customTheme` 时）——导出面板与「页面」里
    // 那颗控件印的都是它，而**写入方只有下面这一个**（`pickTheme`），两处不会各说各话。
    // 用的是**编辑器**那个名字（不是产物那个）：刚点进自定义模式、一格还没改时也该显示「自定义」。
    theme: editorThemeName(draft),
    // 卡片样式（`report.cardStyle`，第一百三十一轮）。**归一化后再给面板**（`cardStyleOf`：
    // 认不出的名字与没写过一样读成 `plain`）——面板那一排分段控件只能停在四档之一上，
    // 直接递 `draft.report?.cardStyle` 的话，手写 JSON 里一个怪名字会让那一排**四格全不选中**。
    cardStyle: cardStyleOf(draft.report?.cardStyle),
    lock: draft.report?.lock ?? {},
    onView: (v) => update(setReportMeta(draft, { view: v })),
    onTheme: pickTheme,
    // 选 `plain` 就**把键删掉**（缺省不在定义里留一份多余的副本）。这样存量报表「没选过」
    // 与「选回无样式」在盘上逐字节同形，`noslot-golden`
    // 那条字节基线也就不用为「点了一圈又回到原样」重钉一次。
    onCardStyle: (style) =>
      update(setReportMeta(draft, { cardStyle: style === 'plain' ? undefined : style })),
    // 卡片头对齐默认（`report.headAlign`，2026-10-14）。与上一格同一条规矩：选回 `left`
    // （= 缺省）就**把键删掉**，存量报表「没选过」与「选回左边」在盘上逐字节同形。
    headAlign: draft.report?.headAlign ?? 'left',
    onHeadAlign: (align) =>
      update(setReportMeta(draft, { headAlign: align === 'left' ? undefined : align })),
    // 图例水平对齐默认（`report.legendAlign`，2026-10-16）。与上一格同一条规矩：选回 `left`
    // （= 缺省）就把键删掉，存量报表「没选过」与「选回左边」在盘上逐字节同形。
    legendAlign: draft.report?.legendAlign ?? 'left',
    onLegendAlign: (align) =>
      update(setReportMeta(draft, { legendAlign: align === 'left' ? undefined : align })),
    // 一次只翻一颗，另一颗原样带过去（`setReportMeta` 只合并传进去的那几项）
    onLock: (patch) => update(setReportMeta(draft, { lock: { ...draft.report?.lock, ...patch } })),
  }

  /** 右栏 tab 条里那四档（次序就是屏幕上的次序，「配置」第一） */
  type RailTab = '配置' | '页面' | '组件' | '数据'

  /** 「组件」tab：组件库。**整片就是那个滚动区**（2026-10-09）。
   *
   *  两处改动都照用户口径：
   *  - 「组件中的第一行删除」——原来这上面钉着一条 `Head`（「组件」+ 右端那个数）；
   *  - 「把组件个数放到搜索框右侧」——那个数现在画在搜索框右边（`TilePalette` 的 `COUNT`），
   *    于是 `paletteCount` / `onCount` 这条管子整条退休（数只有那一片自己数得出来）。
   *
   *  `overflowY: 'auto'` 加在**根**上：滚动条要顶两头，与另外两档一样；原来滚的是里面那层
   *  清单，上下两头都被根的内边距截住（真机量到 325…762 对面板的 248…772）。
   *  `padding` 右边 12、**左边 0**、上 12、下 12：右是「内容↔滚动条」那道缝（滚动条本身贴在面板
   *  内缘，见 `index.css` 的 `:has(.side-tabs)`）；上是第一行离标签条那道缝（与另外两档同一个数）；
   *  **下也是 12**（用户口径 2026-10-09：「底部也要保留间距」）——原来写的是 0，最后一行磁贴
   *  的下沿正好压在卡片下沿上，看着像被削掉一条。
   *  🔴 **左 10 → 0**（2026-10-09）：`railScroll` 那天从 10 改成 0 时漏了这一处，于是「组件」
   *  这一档的四档里唯一整体右移 10px 的——同一栏里换个 tab 内容就横跳一下。左边那 12 由卡片
   *  自己给（`.side-panel-card-fill`），这里再给一份就是加倍的。左 0 之后与另外三档（以及 ick 的
   *  四档，见 `IConfigPanel` 那一档）逐像素对齐。 */
  const railPalette = (
    <ReportPalette
      imagesFull={countImages(draft) >= MAX_IMAGES}
      onAdd={add}
      style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '12px 12px 12px 0' }}
    />
  )

  /** 「页面」tab = **设置那四段**（页面 / 视图 / 版式 / 主题管理）。
   *  用户口径 2026-10-09：「图 2 的内容拆解到右侧设置面板中」—— 它们原来住在一个弹窗里
   *  （`ReportSettingsModal`），现在直接长在这一栏（`ReportSettingsPanes` 就是那个弹窗
   *  **除壳以外**的全部：四个 pane 与它们的 state / handler）。
   *  ⚠️ `onOpenPage` 递 `selectPage`：原来那一趟还顺手关弹窗，现在这一栏本来就在屏幕上。
   *  🔴 这一档原来叫「设置」，2026-10-09 用户口径：「把设置 tab 改成页面」——四段里第一段就是
   *  页面，而「设置」那个词与这一栏里别的东西（属性、数据源）不成一对；词条另起一个
   *  （`design.tab.page`），不复用 `palette.global`——那一句还是那只退掉的设置弹窗的标题。 */
  const railSetup = (
    <ReportSettingsPanes
      doc={draft}
      pageId={page.id}
      theme={theme}
      onOpenPage={selectPage}
      onUpdate={update}
      output={outputSettings}
    />
  )

  /* ⚠️ 上面这两个、以及下面 `railConfig` 都是**元素值**，不是 `() => <…/>` 那种就地定义的组件。
     就地定义的话每一渲染都是一个新的函数标识 = 一个新的组件类型，React 认不出来就会把那一整片
     **卸载重挂**（搜索框的焦点、滚动位置全丢）。原来那两档正是那种写法，换掉是顺手的事。 */

  /** 那几档的**滚动壳**（原来只有「数据」那一档有，现在两档共用一副）。
   *  它自己滚、里面那层管排版，两层各管一件事：属性面板**不能被压扁**——滚动容器要是同时当
   *  flex 列，它那些孩子默认 `flex-shrink:1`，内容一长就会被压扁而不是撑出滚动条。
   *  `overflowX:'hidden'` 是**兜底，不是手段**：右栏是定宽（`RIGHT_W`），行宽靠
   *  `ReportPanelKit` 里那两个宽度角色（`FILL` / `side()`）算出来，算对了就永远用不上这一条。
   *  留着它是因为**漏算的代价不对称**：漏一处而没兜底，症状是整块面板横向滚动（用户报的就是
   *  这个），而兜底之后最多是那一行被裁掉半颗控件——一样要修，但不至于「哪儿出问题了」变成
   *  「整个面板怎么歪了」。**不加进 `PANE`**：那是画布那一栏的外壳，加在它上面会把该探出去的
   *  下拉裁掉。验收判据量的也不是它，而是**每一行的** `scrollWidth <= clientWidth`。 */
  const railScroll = (body: React.ReactNode) => (
    /* ⚠️ **左内边距是 0，不是 10**（2026-10-09 改）：这一栏外面那层 `.side-panel-card-fill`
       自己带着 `padding-left:12; padding-right:0`（左那 12 由卡片给、右那 12 由**壳**给，
       两栏分工的由来见 `.pf-scroll` 那段注释）。原来这里写 10，于是左右加起来
       **左 22 / 右 12**，这一档的全部内容（连空态那句）整体偏卡片正中 **5px**。
       改成 0 之后左右都是 12+1(边框)，内容精确落在卡片正中 —— 与 ick 那一栏一致
       （用户口径 2026-10-09：「irt 配置同理」）。真机量（`F:\tmp\probe-rail-centers.mjs`）：
       改前「内容 − 卡片」= +5，改后 0。
       ⚠️ 别想着改卡片那层的内边距去凑：`.side-panel-card-fill` 有 ick 那栏一起在用，
       动它等于把两栏一起挪（而且 `.pf-scroll` 的 12 是配套的）。 */
    <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: '12px 12px 12px 0' }}>
      {/* 撑满右栏的一列：**「配置」那一档的删除键要始终贴着面板底边**，靠的就是这层
          `minHeight:100%` 加上那颗自己的 `marginTop:auto`（见 `railRemoveBlock`）。内容高过一屏时
          这一层跟着长高、上面那层照旧滚，于是「贴底」与「跟着滚」是同一件事的两面，不是二选一。
          写 `minHeight` 而不是 `height`：前者允许长高（面板滚），后者压死成固定一屏。
          「数据」那一档借这一层只是因为**同一副壳**（它里面没有贴底的东西，这一层就等于一个
          flex 列——白拿的，不额外花什么）。 */}
      <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100%' }}>{body}</div>
    </div>
  )

  /** 「配置」那一档底边那颗：**直接占位**（`marginTop:auto` 把它顶到这一列的最下面），不用
   *  `fixed` 也不用 `sticky`——它自己占着高度，上面那些块不会从它底下穿过去。
   *  内容短时它落在面板底边，内容长时它落在整段内容的末尾、跟着滚下去。
   *  `paddingTop:12` 是它与上面那块的最小间距（面板里不画分割线，分块一律靠间距；
   *  只在它真被顶到底边、间距被拉大时才看得出这一层）。
   *
   *  **两件事同住一块**：选中的是**窗口**就「删除窗口」，是卡片就「删除组件」。两条分支共用
   *  这一颗，同一个动作只有一个入口、一个位置（那一颗**不放进属性面板里**：同一件事两个入口，
   *  正是这一栏最该避免的那种）；只剩一个组件时不给删（协议要求每页非空），灰着并说明原因。
   *
   *  **删窗口必须问一声**：窗口底下那些卡片是**几何包含**算出来的（没有成员表），框没了它们的
   *  行坐标就露了出来——留在原地会被判成「压在别人的位置上」。所以删窗口＝连子卡一起删，
   *  确认句里报出张数（`panelChildrenOf`）。它从前与那颗全局配置按钮
   *  （那会儿叫「全局配置」、后来收成「设置」）并排住在这儿，2026-09-23 那一颗挪去了**标题栏
   *  右侧**（见上面那条 `Head`）——它要一直看得见，而这一块内容一长就滚到视口外了。
   *  2026-10-09 它跟着「选中什么给什么」那一支一起从「数据」搬进「配置」。 */
  /* 什么都没选 ⇒ **整块不渲染**（不是渲染一个空壳）：这颗按钮本来就只在有选中时有意义，
     而那只空壳虽然一个孩子都没有，却仍带着 `marginTop:auto` + `paddingTop:12` 占住列尾 12px
     —— 「配置」档的空态要**垂直居中**（用户口径 2026-10-09：「irt 配置同理」），有它在那儿
     顶着，居中就会高 6px。删掉它，两条约束同时成立。 */
  const railRemoveBlock = !selected ? null : (
    <div style={{ marginTop: 'auto', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
      {selected?.type === 'panel' ? (
        <Popconfirm
          title={t('ai.report.design.panels.removeConfirm', {
            n: panelChildrenOf(draft, selected, page?.id).length,
          })}
          onConfirm={() => {
            update(removePanel(draft, page.id, selected.id))
            clearSel()
          }}
        >
          <Button size="small" danger block>
            {t('ai.report.design.panels.remove')}
          </Button>
        </Popconfirm>
      ) : selected?.type === 'filter' ? (
        /* 删筛选器格子**必须问一声**（`filterCellLoss` > 0 时）：这一格是筛选栏在舞台上的
           唯一落脚点，撤掉它之后那些筛选器就**没有任何地方画得出来**、也没法选中、进不了
           右栏面板（见 `removeFilterCell`）。所以确认句里报出条数——与删窗口那颗同一套写法。
           条数为 0（筛选器全被某个窗口标题栏认领了）时不报数：
           `ai.report.design.filterCell.removeConfirm` 带 `{{n}}`，写 0 条反而像出了什么事。 */
        <Popconfirm
          title={
            filterCellLoss
              ? t('ai.report.design.filterCell.removeConfirm', {
                  n: filterCellLoss,
                  defaultValue: zh
                    ? `删掉这一格？这上面还有 ${filterCellLoss} 条筛选器没有别处可放，会一起删掉。`
                    : `Remove this cell? ${filterCellLoss} filter(s) have nowhere else to live and will be removed too.`,
                })
              : t('ai.report.design.panel.removeConfirm')
          }
          onConfirm={() => {
            update(removeFilterCell(draft, page.id, selected.id))
            clearSel()
          }}
        >
          <Button size="small" danger block>
            {t('ai.report.design.panel.remove')}
          </Button>
        </Popconfirm>
      ) : selected ? (
        (page.components ?? []).length > 1 ? (
          <Popconfirm
            title={t('ai.report.design.panel.removeConfirm')}
            onConfirm={() => {
              update(packFlowPinned(removeComponent(draft, page.id, selected.id), new Set<string>()))
              clearSel()
            }}
          >
            <Button size="small" danger block>
              {t('ai.report.design.panel.remove')}
            </Button>
          </Popconfirm>
        ) : (
          <Tooltip title={t('ai.report.design.panel.removeBlocked')}>
            <Button size="small" danger disabled block>
              {t('ai.report.design.panel.remove')}
            </Button>
          </Tooltip>
        )
      ) : null}
    </div>
  )

  /** 「配置」tab = **选中什么给什么**，三支互斥、不同屏。这一段原来借住在「数据」那一档里，
   *  于是「选中一张卡」的代价是数据源整块被顶掉（用户口径 2026-10-09：「报表选中元件后右侧
   *  配置要单独 tab，不要污染数据 tab，并且这个 tab 放第一个」）。
   *  什么都没选时不给空屏：一句 `panel.none`（「选一张卡片来改它」，五个语言里本来就有这句
   *  ——它当年就是为这一档写的，只是那一档后来收进了「数据」）。
   *  底下那颗删除也归这一档：删除是「这一件东西」的动作，与上面那份配置同生共死。 */
  const railConfig = (
    <>
      {selected?.type === 'filter' ? (
        /* 选中的是**筛选器组件**：右栏就是那条配置面板，原样复用（**只此一个编辑器**——
           上次「两入口两编辑器」害用户连报两次「面板不见了」，这个教训值一条分支）。
           它不取数、没有 query，`ReportPropertyPanel` 那一整套字段对它无从下手，所以单列一支。
           底下那颗删组件是从属性面板那张「删掉这张卡片」借来的同一句话与同一个动作。 */
        <>
          <ReportFilterPanel
            filters={draft.filters ?? []}
            state={filterState}
            dimensions={allDimensions}
            measures={allMeasures}
            dimensionKinds={dimensionKinds}
            options={filterOptions}
            theme={theme}
            // 多源才给：这份报表只有一份源时，「命中几份」「限定到哪几份」都是废话
            sourceFields={dataSources.length > 1 ? sourcesWithFields : undefined}
            // 摆放是**这个格子**的属性，与上面那一整份筛选器列表分开写回
            align={filterAlignOf(selected)}
            valign={filterValignOf(selected)}
            onStyle={(patch) =>
              update(
                patchComponent(draft, page.id, selected.id, {
                  filterStyle: { ...selected.filterStyle, ...patch },
                }),
              )
            }
            readOnly={mode !== 'edit'}
            // 筛选器清单变了 → **顺手清掉窗口里指向已删筛选器的 id**（`clearPanelFilterRefs`，
            // 先例见 `removePage` 清 `steps[].view`）：引用一断，写侧收拾干净，不留悬空的。
            onChange={(next) => update(clearPanelFilterRefs(setFilters(draft, next)))}
            onState={setFilterState}
          />
        </>
      ) : selected ? (
        <ReportPropertyPanel
          comp={selected}
          fields={fields}
          fieldsStatus={fieldsStatus}
          onRetryFields={retryFields}
          sources={dataSources.map((s) => s.id)}
          onSourceChange={changeComponentSource}
          state={states[selected.id]}
          issues={issuesOf(selected.id)}
          // 下钻那一节的上下文：本报表的视图页（容器那一节的单选候选）。从前这一行还递过
          // 两样**已经摘掉**的东西——全报表组件清单（报「同一维度在别处是另一种方式」，
          // 用户 2026-09-24 让删了那句提示）与这份源**已物化**的头部（念物化到第几级，
          // 那句话更早就删了）。见面板里那两段注释。
          views={viewList}
          // 跳转那一栏的目标页候选（D2）：**正文页**那一份，判据用同一个 `visiblePages`
          // ——视图页跳过去是 `JUMP_TO_VIEW`（它是某张卡的投影，不在正文里）。
          pages={visiblePages(draft.pages)}
          // 对比卡那档「同期」要看报表里有没有日期区间筛选器（`ReportFilter.control==='dateRange'`）：
          // 同期对照就是把那条窗平移一个周期，没有窗就没有「上一期」。**传的是整份筛选器**，
          // 由面板自己数——数几条、要不要分开说两句，是面板那一段的事（见 `CompareFields`）。
          filters={draft.filters ?? []}
          // 选中的是个**窗口**时那三样（窗口那一节专用）。**一次全给**：面板按 `comp.type`
          // 判要不要读，这里不再替它分支——「谁被选中就给谁配置」是面板自己那一支的事。
          // 卡片数在这里数（面板看不到整份文档），理由同上面 `filters` 那句。
          panelLayout={selected.type === 'panel' ? selected.layout : undefined}
          panelCards={selected.type === 'panel' ? panelChildrenOf(draft, selected, page.id).length : undefined}
          onPanelStyle={
            selected.type === 'panel'
              ? (patch: Partial<ReportPanel>) => update(setPanelStyle(draft, selected.id, patch))
              : undefined
          }
          onChange={(patch: Partial<ReportComponent>) => update(patchComponent(draft, page.id, selected.id, patch))}
          onQueryChange={(query: DatasetQuerySpec) => update(patchQuery(draft, page.id, selected.id, query))}
        />
      ) : (
        /* **空态整块居中**（用户口径 2026-10-09：「irt 配置同理」—— 与 ick 那一档看齐）。
           原来是贴着顶的一行小字（`padding: '2px 0 2px'`），看着像「加载失败」而不像「还没选」。
           居中那一组在 `.pf-empty`（两条尺寸各有各的活：irt 这层列靠 `flex:1`、ick 那边靠
           `min-height:100%`，注释在 index.css 那一块）。 */
        <div className="pf-empty">
          <div style={TEXT.hint}>{t('ai.report.design.panel.none')}</div>
        </div>
      )}

      {railRemoveBlock}
    </>
  )

  return (
    /* **画布 | 右栏** 两栏（原来上面还有一条工具条横跨两栏，2026-10-09 拆掉了——
       模式去了头卡片、撤销/重做去了标题栏、保存改成自动、其余进了右栏「页面」tab，
       整行没有内容了；网格因此只剩一行）。
       🔴 **右栏被 portal 到宿主那一栏时（`panelEl`），这里就只剩一列**（2026-10-09 用户口径：
       「左侧画布宽高要自适应」）：那一格网格还是留着 `RIGHT_W` 的宽度，而里面**什么都没有**
       ——486px 白扣在画布上（真机量到：设计器 1042 宽、画布只分到 726）。
       🔴 **这一层不留内边距、画布那张卡也不留边框**（用户口径 2026-10-09：「画布与父级不要有
       边距，当前有两层不好看」）：原来是「设计器 12 + 卡片 12」两道边，中间还夹着卡片那圈
       `#e5eaf3` 的边与圆角。现在画布**通铺**到预览区，那圈边只剩「多出来的一层框」。
       ⚠️ 卡片自己那 12 的内边距**留着**：那是画布内部的呼吸（卡片到栏边），不是与父级的间距。 */
    <div
      className="report-designer"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: panelEl ? 'minmax(0, 1fr)' : `minmax(0, 1fr) ${RIGHT_W}px`,
        gridTemplateRows: 'minmax(0, 1fr)',
        gap: 12,
        /* 🔴 **0**（用户口径 2026-10-09：「画布与父级不要有边距」）：原来这 12 与画布卡自己
           那 12 叠成两层。右栏那一格另有它自己的间距（那由宿主那一栏管），与这一层无关。 */
        padding: 0,
        /* 画布那栏直接落在报表自己的页面底色上——设计态与导出件同底，卡片才看得出边界 */
        background: theme.page.bg,
      }}
    >

      {/* 三栏这一行也摊进同一张网格（`display: contents`：这个 div 自己不占格） */}
      <div style={{ display: 'contents' }}>
        {/* 左：**只放「加卡片」**。数据源那一**块**在右栏（2026-10-09 起是「数据」那一档，
            每条源一行、按宽度排版）——它是这张报表的**前提**、不是「往画布上放东西」那一类
            动作，所以不跟这几十行挤在一条清单里（用户 2026-09-23 先把它放在左栏底边，随后挪去
            右栏底边，再挪进右栏的标签条：先借住标题栏右侧那颗「设置」，那一格 2026-10-09 让给了
            「导出 ⌄」，如今是「数据」那一档）。
            一行一个、按族分段、点哪行就是哪种（一行即新建）——见 `ReportPalette`，那一片
            与画布、与这份 draft 都不发生关系，所以单独一个文件。
            内边距由 `RAIL_PANE` + `style` 两处拼出来（框上 0、标题栏以下 10），所以
            `ReportPalette` 那层收到的是 `RAIL_PAD`——**行宽因此与从前逐像素相同**。
            不写宽度——网格本身就是它的宽度，写死反而不跟着上面那格长。 */}
        {/* 中：画布 */}
        <section style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* 🔴 **复制 / 粘贴只走键盘**（用户口径 2026-10-16：「不要上面的粘贴/删除按钮，只支持键盘就行」）：`Ctrl/⌘+C` / `Ctrl/⌘+V`，删除是 `Delete`/`Backspace`，撤销重做是 `Ctrl/⌘+Z` / `Ctrl/⌘+Shift+Z` —— 四个都在下面那条键盘链里，界面上一颗按钮都不摆。 */}
          {mode === 'preview' ? (
            /* 预览只换画布这一栏，三块面板的框不动：切一下模式就把左右收走，等于把「在哪儿改」从屏幕上
               抹掉，切回来还得重新找。预览要的本来也只是「画布那块换成和导出一样的东西」。
               这块 PANE 去掉内边距——iframe 自带白底，再垫一圈灰边就成了画框。 */
              <div ref={previewRef} style={{ ...PANE, flex: 1, minHeight: 0, padding: 0, border: 'none', borderRadius: 0, overflow: 'hidden' }}>
                <ReportPreviewFrame
                  report={draft}
                  values={values}
                  view={view}
                  tab={page.id}
                  // 预览这一栏**用不带打印键的那一份**（`reportToolbarLabels`，不是
                  // `reportArtifactLabels`）：这一帧跑在 `sandbox="allow-scripts"` 的 iframe 里，
                  // 沙箱挡模态时 `print()` 是静默不做的——给了就是一个按下去没反应的键。
                  // 落盘的产物才带它（见 `i18n` 里那两个函数的注释）。
                  ui={reportToolbarLabels()}
                  // 内嵌的 cube 与那几个词：预览跑的就是导出的同一份 `snapshotHtml`，
                  // 而那条筛选栏**必须有 cube 才出**（`snapshotHtml`：`cubes.length && opts.filters`）。
                  // 少了它预览里筛选器整格不见——而导出件里好好的，两处差的只是喂进去的东西。
                  cubes={source.embeds}
                  filters={reportFilterLabels()}
                  frozen={previewFrozen}
                  // 主题那一份**变了就重建首帧**（产物里的主题是烘进去的，推送带不动它）——
                  // 签名是「生效的那个名字 + 自定义那套的内容」，见 `ReportPreviewFrame.themeKey`。
                  themeKey={previewThemeKey}
                />
              </div>
          ) : (
            /* 滚动条挂在外层：gridRef 那层要用来量列宽，被滚动条占掉十几像素会让栅格对不齐。
               四边都是 12（栅格自己不带外边距），末页也不再额外垫——这样「卡片到页边」与
               「卡片到卡片」（栅格 gap 12）是同一个数。
               外面再套一层 `position:relative` 只为托住那排浮动动作（`.bulk`）——它是**浮**的，
               不占位、不挤压画布（挤进去会让画布在选中几张卡时整体下移一截，正是要避免的跳动）。 */
            <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex' }}>
            <div
              ref={scrollerRef}
              /* 🔴 「点画布空白 = 取消选中」的落点在**这一层**（滚动容器），不在里面那层 `gridRef`：
                 外层这圈灰底也是画布空白（用户口径 2026-10-09）。**与 ick 同一个口径**——那边把这
                 一步挂在视口 `.ice-viewport` 上（`ICanvasEditor.onPointerDown` 第 ③ 支）。
                 挂在这儿是安全的：它在 `gridRef` 的**祖先**上，栅格里的按下照样冒泡上来，只挂一处。
                 ⚠️ **连续视图那一支不挂**：那边每一页的 `section` 各带一个（页名那块也要能点），
                 这里再挂就是同一页里跑两遍——第二遍拿的还是当前页，会把刚选上的又清掉。 */
              onPointerDown={editView === 'flow' ? undefined : (e) => onCanvasDown(e, page.id)}
              /* 🔴 **关掉滚动锚定**（`overflow-anchor`，2026-10-15）：本仓的拖动画布会**边滚边重排**
                 （卡片每挪一格，内容就变一次），而浏览器的「滚动锚定」会在内容变化时**自己改 scrollTop**
                 去把锚点节点钉住 —— 于是拖动时**两个东西一起推**同一个滚动条：我们自己那趟 rAF 写 +21px/帧，
                 锚定再补一大截（实测按住 1.4s：我们写进去 798px，滚动条走了 4678px，中间还夹着
                 -452px 的「纠正」）。它不听我们的、也不走 `scrollTo`/`scrollBy`/`scrollTop` 任何一条路，
                 查起来像是「有个鬼在滚」（对照：把我们那趟关掉，同一手势**一个像素都不滚**）。
                 关掉之后滚动条只由我们那一趟推，卡片跟手才是准的。 */
              style={{ ...PANE, flex: 1, minHeight: 0, padding: 12, border: 'none', borderRadius: 0, background: canvasTheme.page.bg, overflowAnchor: 'none' }}
            >
              <DndContext
                sensors={sensors}
                /* 🔴 **关掉 dnd-kit 自带那套滚动**（2026-10-15）：贴边连续滚改由我们自己那一趟
                   rAF 干（见 `EDGE_SCROLL` 那一段），两套一起滚会互相叠加、速度还不可预期。
                   代价是滚动条不再由它代劳 ⇒ 拖到视口边上的滚动**全靠那一趟**，所以它必须一直在。 */
                autoScroll={false}
                onDragStart={onDragStart}
                onDragMove={onDragMove}
                onDragEnd={() => finish(true)}
                onDragCancel={() => finish(false)}
              >
                {editView === 'flow' ? (
                  /* 连续视图（缺省）：整篇连排，一条滚动条拉到底。页头**不是标题**（标题页名已经不在页里了），
                     它是「把这一页设为当前页」的落点——当前页才吃拖拽、新组件才加在它上面 */
                  pages.map((p, pi) => (
                    <section
                      key={p.id}
                      data-page={p.id}
                      /* **「点一下这一页」走指针按下，不走 click**。理由是拉框：那一下按下与松开
                         落在同一页里，浏览器照样会补发一个 click，挂在 click 上的「换当前页 +
                         取消选中」会把刚圈好的选择当场清空。而指针这一路本来就知道自己干了什么
                         （见 `onCanvasDown`），两件事合成一条路就没有「后跑的那只手擦掉前一只」。 */
                      onPointerDown={(e) => onCanvasDown(e, p.id)}
                      style={pi > 0 ? { marginTop: ptitleShown ? 24 : 12 } : undefined}
                    >
                      {/* 页名这一块的高度是**导出件那边的常量**：快照 `.ptitle` 继承 `body{font:14px/1.57}`
                          —— 12px 的字、行盒 18.84，加下边距 12 = 30.84（PNG / xlsx 各按 19 + 12 = 31 记）。
                          这里不写死行高就吃浏览器给 12px 的 `normal`（实测 16px），整块只有 22 ——
                          编辑时看到的比导出的矮 3px，正是「所见非所得」。写上同一个 1.57 就对齐了。
                          上面那 24 是 section 的 marginTop（页与页之间那格），快照那边是
                          `.flow.named .page + .page` 的同一个数；作者把瀑布页名关掉时两边一起退回 12。
                          **整块与产物同一条口径**（`ptitleShown`）：页名关掉时连「当前页」那枚标记一起不出
                          ——产物里那一行整个没有，画布上留一枚孤零零的标记反而对不上。换当前页照旧点
                          这一段任意位置（`section` 自己的指针按下），左栏的页列表也标着当前页。 */}
                      {ptitleShown && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                          <span style={{ fontSize: 12, lineHeight: 1.57, color: canvasTheme.page.muted }}>{p.title}</span>
                          {p.id === page.id ? (
                            <span style={{ fontSize: 11, color: canvasTheme.ec.palette[0] }}>{t('ai.report.design.view.current')}</span>
                          ) : null}
                        </div>
                      )}
                      {/* 拉框只在**当前页**那张栅格上起步：拖动会话、`page`、`gridRef` 都是当前页那一份
                          （别的页按下只换当前页，见 `onCanvasDown`）。
                          `data-grid`（2026-10-15）：拖动的位移按「指针 − 该页栅格原点」算，
                          而**每一页**都可能当那个原点（跨页拖动时是目标页）⇒ 按页 id 现取得到。 */}
                      <div data-grid={p.id} ref={p.id === page.id ? gridRef : undefined} style={{ position: 'relative' }}>
                        <ReportGrid>{renderTree(p)}</ReportGrid>
                        {p.id === page.id ? marqueeBox : null}
                      </div>
                    </section>
                  ))
                ) : (
                  /* 指针按下**不挂在这一层**——上面那层滚动容器（`scrollerRef`）已经挂了，
                     它是这一层的祖先。这里只管量列宽（`gridRef`）与托住拉框那只矩形。
                     `data-grid` 同上（分页视图里只有这一页，它也是那个原点）。 */
                  <div data-grid={page.id} ref={gridRef} style={{ position: 'relative' }}>
                    <ReportGrid>{renderTree(page)}</ReportGrid>
                    {marqueeBox}
                  </div>
                )}
              </DndContext>
            </div>
            {/* **幽灵浮层**（2026-10-15，用户口径「拖动的元件要置顶」）：拖动中的那几件**不在网格里
                画**了（`renderLevel` 按 `ghostIds` 跳过，原位只留一只落点虚框），改画在这一层上。
                · `position: fixed` —— 跳出**所有**容器的 `overflow: hidden`（窗口框、滚动容器都裁不到它）；
                · `pointer-events: none` —— 底下的网格照常收指针（拖动会话听的是 window 上的 pointermove）；
                · `zIndex` 压得住一切（含那条 z=10 的浮动动作条）。
                位置由 `ghostTo` **逐帧直接写 transform**（不经 React）——见那个函数的注释。
                ⚠️ 尺寸与相对偏移是**按下那一刻从 DOM 量的**（`DragGhostItem` 那段）：网格那笔
                gap/行高的账只该有一份，另算公式迟早差几个像素，而「拎起来那张和放着那张不一样大」
                一眼就看得出来。 */}
            {/* **插入线**（2026-10-16 第二百一十六轮之二）：画在**浮层之上**（`GHOST_Z + 1`）——
                线从前画在那一层的栅格里，而手里那张卡正好压在同一片地方 ⇒ 只剩两个端点露出来。
                位置由 `lineTo()` 逐帧写 `transform`（与 `ghostTo` 同一趟），不占 React 渲染。 */}
            {drag?.slotRect ? (
              <div
                ref={lineRef}
                style={{ position: "fixed", left: 0, top: 0, zIndex: GHOST_Z + 1, pointerEvents: "none", willChange: "transform", opacity: 0 }}
              >
                <div style={{ position: "absolute", left: -10, right: -10, top: -1.5, height: 3, borderRadius: 2, background: drag.valid ? SELECT_ACCENT : "#ff4d4f" }} />
                <div style={{ position: "absolute", left: -16, top: -6, width: 12, height: 12, borderRadius: "50%", background: drag.valid ? SELECT_ACCENT : "#ff4d4f" }} />
                <div style={{ position: "absolute", right: -16, top: -6, width: 12, height: 12, borderRadius: "50%", background: drag.valid ? SELECT_ACCENT : "#ff4d4f" }} />
              </div>
            ) : null}
            {drag?.ghost?.length ? (
              <div
                ref={ghostRef}
                style={{ position: 'fixed', left: 0, top: 0, zIndex: GHOST_Z, pointerEvents: 'none', willChange: 'transform' }}
              >
                {drag.ghost.map((g) => (
                  <div key={g.comp.id} style={{ position: 'absolute', left: g.dx, top: g.dy, width: g.w, height: g.h }}>
                    {/* ⚠️ **提示不长在这一件身上**（用户 2026-10-15：「不能在自己身上标识」）：
                        插入位置由**版面里那段空档 + 它那一圈虚线**说明（见 `renderTree`），
                        这里只管「被拎在手上」——一层轻阴影就够。 */}
                    <div style={{ width: '100%', height: '100%', boxShadow: '0 10px 24px rgba(15, 23, 42, .18)' }}>
                      <CardVisual
                        comp={g.comp}
                        layout={g.comp.layout}
                        theme={canvasTheme}
                        cardStyle={draft.report?.cardStyle}
                        headAlign={draft.report?.headAlign}
          legendAlign={draft.report?.legendAlign}
          reportFmts={draft.report?.numberFormats}
                      vars={varsOf.get(page.id)!}
                      state={states[g.comp.id]}
                      row={ROW_PITCH}
                      filter={g.comp.type === 'filter' ? filterPropsOf(g.comp) : undefined}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
            {selectedIds.length > 1 ? (
              /* 画布上的浮动动作：选中两张以上才有（一张卡没什么可装的，「新建窗口」的判据就是 ≥2）。
                 位置浮在画布底边中间——正下方那块通常是空的，压着内容的概率最小。 */
              <div style={BULK_BAR}>
                <span style={{ fontSize: 12, color: '#5b6478' }}>{t('ai.report.design.panels.picked', { n: selectedIds.length })}</span>
                <Button size="small" type="primary" onClick={makePanel}>
                  {t('ai.report.design.panels.new')}
                </Button>
                <Button size="small" type="text" onClick={clearSel}>
                  {t('ai.report.design.panels.clear')}
                </Button>
              </div>
            ) : null}
            </div>
          )}
        </section>

        {/* 右：**选中什么给什么，三支互斥、不同屏**。同左栏，宽度交给网格。
            没选中 = 这份报表的**数据源**那块；选中**筛选器组件** = 筛选器的配置（那是它唯一可配的东西）；
            选中别的卡片 = **只有那张卡自己的**属性，连数据源那块也收走。
            筛选器的配置从前挂在「没选中」那一支里，于是要改筛选器得先把画布点空——现在它是画布上的
            一个普通组件，选中它就出，与选一张卡片同一个手势。
            数据源放在「没选中」那一支、且在上面：它是这张报表的前提，筛选器的字段候选本来就是从源里
            拉的，源在上、筛选在下读着是顺着因果的。它按宽度排版（逻辑名、卡片数、删除），左栏那条
            窄轨道装不下。
            这一层**不是**滚动层：滚动在标题栏底下那一层（`overflowY:auto`），它只管「标题栏钉在
            顶上、底下吃满剩下的高度」——从前上下是一层，标题栏也就跟着内容一起滚没了。 */}
        {/* `overflowX:'hidden'` 是**兜底，不是手段**。右栏是定宽（`RIGHT_W`），行宽靠
           `ReportPanelKit` 里那两个宽度角色（`FILL` / `side()`）算出来，算对了就永远
           用不上这一条。留着它是因为**漏算的代价不对称**：漏一处而没兜底，症状是整块面板横向
           滚动（用户报的就是这个），而兜底之后最多是那一行被裁掉半颗控件——一样要修，但不至于
           「哪儿出问题了」变成「整个面板怎么歪了」。它现在挂在**标题栏底下那一层**（真正会滚的
           是那一层）。**不加进 `PANE`**：那是画布那一栏的外壳，加在它上面会把该探出去的下拉
           裁掉。验收判据量的也不是它，而是**每一行的** `scrollWidth <= clientWidth`。 */}
        {(() => {
          /* **右栏这一段**（tab 条 + 面板 + 底部 AI 卡）就是「配置面板」。
             宿主给了挂点（设计报表时那一栏换岗）就 portal 过去，没给就地渲染。 */
          const rail = (
        <aside style={{ display: 'flex', flexDirection: 'column', width: '100%', minWidth: 0, height: '100%' }}>
          {/* **照 iCook 那张卡**（用户 2026-10-09 发截图「这是 ick 右侧布局」）：
              面板用 `IConfigPanel` 那套类（`side-panel` / `side-panel-head` / `side-panel-body` /
              `side-panel-card`），tab 用 `side-tabs`（**文字 + 下划线**，不是圆角分段）。
              头卡片三格：左=图标 + **这一族的名字**、中=预览/编辑（与 iCook 同一个位置）、右=「导出 ⌄」。
              🔴 2026-10-09：左格从**报表名**改成**族名**（用户口径：「右侧顶部栏新建报表改成报表」）——
              与 iCook 那一栏逐字对齐（那边左格印的是「文档」）。印名字时，一份默认名叫「新建报表」的
              报表看上去就像一句没写完的标签；而它叫什么，上面标题栏那行（`新建报表.irt`）已经说了。
              取的是**与树上那一行同一个键**（`preview.kind.report`），不另立一个「报表」字面量。 */}
          <div className="side-panel report-rail">
            <div className="side-panel-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <FileKindIcon kind="report" />
                <span style={{ fontSize: 14, fontWeight: 600, color: '#1e3a8a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {t('preview.kind.report')}
                </span>
              </div>
              {/* **编辑 | 预览**摆在头卡片正中间（iCook 同款）——它是「这一栏现在在看什么」。
                  2026-10-09 工具条拆掉后，这颗从那儿搬过来（整条工具条本来就是按三栏排的）。
                  🔴 **长相与 iCook 那颗逐项对齐**（用户口径 2026-10-09：「预览/编辑样式改成和 ick
                  一样」）：**光一颗 `size="small"`** —— 不套 `ConfigProvider`、不写 `shape="round"`。
                  真机量到的是：高 27、轨道圆角 6、轨道底色 `#f5f6fa`、选中格圆角 2 —— 就是 antd 的
                  **缺省**长相（此前这里加过 `shape="round"` + `segTheme`，那套蓝色药丸是另一版，撤了）。
                  ⚠️ 那条只管长相；**颜色**后一条改了：`seg-primary` 让选中那一格染主色
                  （用户口径 2026-10-09：「预览/编辑这两选中态要主色」）——样式在 `index.css`，
                  iCook 那颗挂的是同一个类，两处要一起改。 */}
              <Segmented
                className="seg-primary"
                size="small"
                value={mode}
                onChange={(v) => setMode(v as DesignerMode)}
                options={[
                  { value: 'preview', label: t('ai.report.layout.modePreview') },
                  { value: 'edit', label: t('ai.report.layout.modeEdit') },
                ]}
              />
              {/* **导出 ⌄**：菜单里三样来自 `REPORT_EXPORT_ITEMS`；点了**先开导出面板**
                  （版式 / 页名 / 水印那几档），确定后才真导出 —— 与老页面那条链同构
                  （`exportArtifact` → 面板 → `runReportExport`）。
                  ⚠️ 原来这一格是「设置」（撤选中）；撤掉它是因为右栏已经有「数据」那一档说同一件事，
                  而这个位置照截图就该是导出。
                  🔴 **2026-10-11 起这一颗不再是本文件自己画的**：与 iCook 那份合成一颗
                  （`RailExportMenu`）—— 用户当天报「ick 中的导出下拉要和 irt 中的导出下拉同样式」，
                  两边各画一遍正是漂的来源。**右锚定**那一条为什么非它不可，见那个组件的注释。
                  ⚠️ `onPick` 交给那一颗发出（**不要**再传 `exportMenuItems` 的第三个参数：
                  菜单级与项级两个 `onClick` 会各响一次，等于导两遍，见 `artifact-export.tsx`）。 */}
              <RailExportMenu
                label={t('ai.report.exportMenu', { defaultValue: '导出' })}
                items={exportMenuItems(REPORT_EXPORT_ITEMS, t)}
                // 🔴 **先把 key 解回 kind，解不出来什么都不做**——这里原来是
                // `setExportKind(key as ReportExportKind)`，`export-` 前缀从来没剥过：
                // `exportKind` 于是成了 `'export-png'` 这种**根本不在联合里**的值，
                // 面板照开、`runReportExport` 里两个 `===` 都不成立、一路流出 PDF，
                // **菜单上点「导出长图」和「导出 HTML」，吐出来的都是 PDF**（2026-10-14 用户报的）。
                // 那句 `as` 是整件事的入口：断言能骗过类型，骗不过运行期那两个 `===`。
                onPick={(key) => {
                  const k = reportExportKindOfKey(key)
                  if (!k) return
                  // 卡片导出没有可问的（所有页、所有卡片、落进一个目录）：直接走，
                  // 不为了「确定一下」再弹一层空面板。
                  if (k === 'cards') {
                    doExportReport(k, {})
                    return
                  }
                  setExportKind(k)
                }}
              />
            </div>
            <div className="side-panel-body">
              {/* 🔴 **预览态把这一栏置为不可用**（用户口径 2026-10-09：「预览状态要和 ick 同理」）：
                  与 `IConfigPanel` 那栏逐条对齐 —— `ConfigProvider componentDisabled` 管住里面那批
                  antd 控件，再盖一层「正在预览」说清「它们为什么点不动」。
                  ⚠️ **只包住标签条，不包头卡片**：头卡片上那颗「预览/编辑」正是**回到编辑态的唯一出口**，
                  把它一起禁掉就是把用户锁死在预览里（ick 那头也是这么分的，`ConfigProvider` 只圈 `Tabs`）。
                  ⚠️ 遮罩用**不带 `.is-block`** 的那一支：它是 `pointer-events:none` 的**提示**，不是挡板
                  —— 真正的禁用在另外两处（`componentDisabled` 管控件、`index.css` 里
                  `:has(.pf-preview-mask) .side-tabs > .ant-tabs-nav` 把标签条也按住）。
                  于是预览态的读法是：**标签条看得见、点不动**（哪几档还在，一眼看得清；但预览就是
                  只看不改，tab 也一样 —— 用户口径见 `index.css` 那条注释），正文则被盖住。
                  `position:'relative'` 是给这层绝对定位的遮罩当参照物。 */}
              <div className="side-panel-card side-panel-card-fill" style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column', position: 'relative' }}>
          {/* 标题栏底下那一层：**它自己滚**——标题栏因此钉在顶上不动（都在 `aside` 里滚的那一版，
              面板一长，标题与那颗「导出 ⌄」就一起滚没了）。`flex:1 1 auto` + `minHeight:0`
              让它吃满剩下的高度。
              **这一层就是 `HoverTips`**（2026-09-26）：右栏里那层**浏览器的**原生 `title`（antd 给
              下拉的选中项与分段标签自动挂的灰框）由它摘掉、改由 antd 的 tips 说同一句话——为什么
              写在这一层、为什么不是挨个控件包一层，见 `ReportPanelKit` 里那段。
              **它不是 flex 列**：那一列是它里面那层（见下）。滚动容器要是同时当 flex 列，它那些
              孩子默认 `flex-shrink:1`，内容一长就会被**压扁**（而不是撑出滚动条）——属性面板正是
              会被压扁的那一个。所以滚动归这一层、排版归里面那层，两层各管一件事。 */}
              <ConfigProvider componentDisabled={mode !== 'edit'}>
              <Tabs
                className="side-tabs"
                size="small"
                /* **标签居中**（用户口径 2026-10-09：「ick/irt 两个 tabs 都居中」）：这一栏与 ick
                   那一栏（`IConfigPanel`）共用 `.side-tabs`，两处同一个口径——改一处别忘另一处。
                   用 antd 自己的 `centered`（落成 `nav-list { margin: auto }`，带
                   `:not(…-nav-wrap-ping)` 守卫）而不是给 `.ant-tabs-nav-wrap` 手写
                   `justify-content: center`：标签多到溢出时前者让位给滚动，后者会把最左边那一格
                   推到滚不回去的地方（flex 居中是从两边一起溢出的）。 */
                centered
                activeKey={railTab}
                onChange={(k) => setRailTab(k as RailTab)}
                items={[
                  /* 四档的**次序就是屏幕上的次序**（用户口径 2026-10-09：「这个 tab 放第一个」，
                     随后又一条：「页面移到最后一个」）：配置 / 组件 / 数据 / 页面。
                     前两档与后两档的排法不一样，不是随手写的：**「配置」「页面」两档的内容在渲染前
                     就求好了值**（`railConfig` / `railSetup`，都是元素值），所以进 `railScroll`
                     一行就够；「数据」那一档那一大片的 JSX 长在下面、没法提前取出来，只好就地把
                     `railScroll(...)` 当壳套上去。两处**同一个壳**，别再各写一份样式。

                     **「配置」常驻**，哪怕什么都没选：它指着「你选中的那件东西」，选中会自己跳过来
                     （见 `pick`）；要是它平时不在、只有选中时才冒出来，标签条就会在眼前**多一格少一格**
                     地跳，而人正盯着这一栏找出口。没选中时它里面是一句「选一张卡片来改它」。
                     **「页面」垫底**：那一档是「这份报表整体怎么排」（页面 / 视图 / 版式 / 主题），
                     与上面那些「此刻正在动的那一件东西」不是一类，越少在那条路上经过越好。 */
                  {
                    key: '配置',
                    label: t('ai.report.design.panel.title'),
                    children: railScroll(railConfig),
                  },
                  { key: '组件', label: t('ai.report.design.palette.title'), children: railPalette },
                  {
                    key: '数据',
                    label: t('ai.report.design.group.data'),
                    children: railScroll(
            <>
              {/* 数据源：这份报表挂着的**每一份**（文件, sheet）。每行只认**逻辑名**
                  （`dataSources[].id`，也正是 `{数据源}` 印给读者的那个词），被几张卡片用着挂 Tooltip。
                  绿色那颗「换源」按钮撤了：加一份是下面那颗按钮，删一份在对应那一行上——一个动作一个入口。
                  块本身走 `ReportPanelKit` 的 `Block`（与属性面板那三块同一副边框与同一个标题字），
                  行走 `BOX`：这一栏三个面本来就是**一列**，读者眼里是同一块地方，只有边框各自为政时
                  才看得出是三份代码拼的。

                  **2026-09-26 起这一列可拖排序**（用户：「列表支持 dnd 拖拽排序，要手柄」）。壳走
                  `SortableList`（右栏那三列行共用的那一套），手柄长在最左边——**只有手柄能抓**：
                  这一行整行可点（弹预览，见下），整行可抓的话按下去 4px 就变成拖拽，预览入口就废了。
                  顺序是有用的：属性面板那个「数据源」下拉、以及「缺省 = 第一份」这条规则读的都是
                  这个数组的次序，所以把它摆在最前 = 让它成为缺省的那一份（补缺省源那件事见
                  `report-sources.reorderSource`——**拖之前它先把没写源的卡片钉死**，不然这一拖
                  会顺手改掉那批卡片的口径）。 */}
              <Block label={t('ai.report.source.title', { defaultValue: zh ? '数据源' : 'Data' })}>
              <SortableList
                ids={dataSources.map((s) => s.id)}
                onMove={(from, to) => update(reorderSource(draft, from, to))}
              >
              {dataSources.map((s) => {
                const n = cardsOf(s.id)
                // 逻辑名是「文件主名·表名」（`report-sources.sourceNameOf`）。一行里两种分量：
                // **文件名是主**，占满剩下的宽度（超了走省略号）；**表名是次**，收成一只胶囊缀在后面。
                // 拆的时候**以协议里的 `sheet` 为准**，不按 `·` 去切：文件名里带 `·` 的
                // （`订单·加急.xlsx`）一按 `·` 切就错位。文件名认不出来（文件被删）时退回主名。
                const sheet = s.sheet
                /** 逻辑名里那段主名——真文件名认不出来时拿它顶上（它本来就不带扩展名） */
                const fromId = sheet && s.id.endsWith(`·${sheet}`) ? s.id.slice(0, -(sheet.length + 1)) : s.id
                /** 真文件名：**带扩展名**，就是 hover 时 Tooltip 要说的那个「完整名称」 */
                const file = sourceFileNames[s.id] ?? fromId
                /** 行里印的那个：**不带扩展名**（`销售表.xlsx` → `销售表`）。扩展名在这一行是废信息
                    ——右边那只胶囊已经说清是哪张表了，`.xlsx` 只是白占一截宽度、把文件名挤短。 */
                const label = stem(file)
                /** 关联那几行（A1.6；§21 起是**一条链**）。**行数与字段清单同一次 `dataset_inspect`
                    回来**（`loadFields` 的 join 版），不为面板再开一条取数路——链上回的是**整条链之后**
                    的行数（`rowCount`）与**主表自己**的行数（`leftRowCount`），链上每一步各自的放大在
                    面板上看不见、也不该看见：这一段读的是「这份源有多少行」。 */
                const joins = joinsOf(s)
                const jr = joinRows[s.id]
                /** 保存被拒时**落在这一份源上**的那几条（2026-09-26）。`path` 已剥成相对路径，
                    所以下面念它的那一段与属性面板念卡片的是同一个 `issueGroups`。 */
                const srcIssues = sourceIssues.get(s.id) ?? []
                /** 放大到 `JOIN_ROW_WARN_RATIO` 倍以上就用 warn 色——**只是上色**，
                    判据与理由见 `report-sources.JOIN_ROW_WARN_RATIO`。 */
                const blown = !!jr && jr.leftRows > 0 && jr.rows / jr.leftRows > JOIN_ROW_WARN_RATIO
                /** 行数那一句：**放大到 warn 倍以上才上色**（`blown`），其余时候它只是灰字。 */
                const jrows = jr
                  ? t('ai.report.source.joinRows', {
                      left: jr.leftRows.toLocaleString(),
                      rows: jr.rows.toLocaleString(),
                      defaultValue: zh
                        ? `主表 ${jr.leftRows.toLocaleString()} 行 → 关联后 ${jr.rows.toLocaleString()} 行`
                        : `${jr.leftRows.toLocaleString()} rows → ${jr.rows.toLocaleString()} rows after the join`,
                    })
                  : ''
                return (
                  <SortableItem key={s.id} id={s.id} disabled={!canReorder}>
                  {(handle) => (
                  <div
                    style={{ ...BOX, display: 'flex', flexDirection: 'column', gap: GAP.label, minWidth: 0 }}
                  >
                    {/* 点这一行 → 弹出这份源的预览（2026-09-26）。**整行可点**：这一行里除了
                        文件名的 Tooltip 与那几枚图标，没有别的东西可读，把它做成一个按钮比多摆
                        一枚「预览」图标省地方（右栏只有 280px）。唯一的例外是行尾那颗删除——它
                        外面包了一层 `stopPropagation`，否则删源会顺手把预览也弹出来。
                        光标改成手型：可点这件事得看得出来，不然这个入口等于不存在。
                        **存量源（没有 `datasetId` 的那种）点不动**：画像要按数据集 id 去问，没有它就是
                        一份读不出来的东西——弹一个只有标题的空框比不弹更糟，所以光标也不变手型，
                        这一行读起来就是一行普通文字。 */}
                    <div
                      onClick={() => {
                        if (!s.datasetId) return
                        setPreviewSrc({
                          id: s.id,
                          datasetId: s.datasetId,
                          sheet: s.sheet,
                          // 预览弹窗读的那一份**归一之后**的链（存量那份对象形状也认，见 `joinsOf`）。
                          joins: joinsOf(s),
                          fileName: file,
                          frozen: s.frozen,
                        })
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: GAP.label,
                        minWidth: 0,
                        cursor: s.datasetId ? 'pointer' : undefined,
                      }}
                    >
                      {/* 拖拽手柄：**在最左边**，与行的其余部分隔开一点（`GAP.label` 那一档）。
                          只有它能抓（见上面那段）；`stopPropagation` 是**非有不可**的——它长在
                          「整行可点弹预览」的那一行里面，而拖拽起手那 4px 位移之后浏览器照样会补一发
                          `click`：不掐断的话，拖完一份源会顺手弹出它的预览。
                          **只有一份源时换成空位**（`DragHandleSlot`）：那一列没有第二行可以换位置，
                          画一个抓不动的抓手是骗人的；空位留着是为了加第二份源时文件名不左右跳。 */}
                      {canReorder ? (
                        <DragHandle
                          props={{ ...handle, onClick: (e) => e.stopPropagation() }}
                          color={HANDLE_COLOR}
                        />
                      ) : (
                        <DragHandleSlot />
                      )}
                      {/* 文件名：**这一行里唯一会被压缩的东西**——超宽时省略号只出在它身上。
                          Tooltip 说的是**带扩展名的完整文件名**（行里印的是去了扩展名的那个），顺手
                          把丢掉的那截补上，并说明点一下会出什么（点整行弹预览这件事在屏幕上没有字
                          说它，光标的手型在触屏/触控板上也看不见）。
                          从前这里挂的是「被 N 张卡片用着」，那条挪走了：同一只 Tooltip 只能说一件事，
                          而截断了的名字没有第二个地方可看（卡片数在右边印着）。
                          字色从前取的是**报表主题**的 `page.text`：面板底是白的，而「大屏」主题那个字色
                          是 `#e6edf3`——在大屏主题下这一行是白底白字。这里改用 kit 的 `TEXT.label`
                          （面板是应用这套 UI，不是报表那一页，只有画布才跟着报表主题走）。 */}
                      <Tooltip
                        title={
                          <>
                            {file}
                            {s.datasetId ? (
                              <div style={{ ...TEXT.hint, fontWeight: 400 }}>
                                {t('ai.report.source.previewHint', {
                                  defaultValue: zh ? '点击这一行预览数据' : 'Click this row to preview the data',
                                })}
                              </div>
                            ) : null}
                          </>
                        }
                      >
                        <span
                          style={{
                            // `flex:1` 配 `minWidth:0`：基准是 0，所以它只吃**剩下的**宽度——胶囊按
                            // 自己的宽度先占好，余下的归文件名，吃不下就在它身上省略。
                            ...FILL,
                            ...TEXT.label,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {label}
                        </span>
                      </Tooltip>
                      {/* 表名：没有 `sheet` 的是存量源（整份模型交给 plan 那条老路径），那一格不出。
                          **不设上限、也不省略**：它是这一行里区分两份源的那一段（同一个文件的两张表，
                          文件名一模一样），截了就看不出是哪一份了。挤不下时让文件名去省略。
                          底色取字色的淡 tint 而不是写死灰，随字色走——与上面那颗同源。 */}
                      {sheet ? (
                        <span
                          style={{
                            flex: 'none',
                            padding: '0 6px',
                            borderRadius: 999,
                            ...TEXT.label,
                            lineHeight: '16px',
                            background: 'rgba(0, 0, 0, .06)',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {sheet}
                        </span>
                      ) : null}
                      {/* 这一份源**没能物化**（超行数上限、表不在了…）：保存时由 sidecar 记进
                          `dataSources[].frozen`。它的卡片退回导出前那份预印快照、**不随筛选变化**——
                          不标出来的话，用户会以为拨了筛选而数字没动是筛选器坏了。 */}
                      {s.frozen ? (
                        <Tooltip
                          title={t('ai.report.source.frozen', {
                            reason: s.frozen,
                            defaultValue: zh
                              ? `这份数据源没能生成物化数据（${s.frozen}）。它的卡片仍会显示数据，但不随筛选变化。`
                              : `This source could not be materialized (${s.frozen}). Its cards still show data, but they do not follow the filters.`,
                          })}
                        >
                          <ExclamationCircleOutlined style={{ ...TEXT.hint, color: '#d48806' }} />
                        </Tooltip>
                      ) : null}
                      {/* 保存被拒、而错**落在这一份源上**（2026-09-26）：挂一枚标，悬停念出那几条。
                          为什么非有不可：这类错在**任何一张卡片上都没有落脚处**（关联建不出来时
                          sidecar 把这份源往下判卡片的模型置空了，所以只报这一条、不叠一串假的
                          「字段不存在」），从前面板里一个字都不显示，只有一句 toast——而那句话
                          说的还是「已标在对应卡片上」。作者于是**反复点保存、反复被同一句话拒**。

                          图标与左边那枚**不是同一枚**：`ExclamationCircleOutlined` 已经被
                          「没能物化」占了（那是 warn，`#d48806`），而这份源可以**同时**两样都中
                          ——同一行上两枚一模一样的图标就没法说清谁是谁。红色 `#ff4d4f` 与画布上
                          那张出错卡片的描边同一个色：同一件事（保存被拒）在这两处的读法要一致。 */}
                      {srcIssues.length ? (
                        <Tooltip
                          title={
                            <>
                              <div>
                                {t('ai.report.source.issue', {
                                  defaultValue: zh ? '这份数据源存不下去：' : 'This source cannot be saved:',
                                })}
                              </div>
                              {issueGroups(srcIssues).map(([field, msgs]) => (
                                <div key={field} style={{ ...TEXT.hint, fontWeight: 400 }}>
                                  {field ? `${field}：` : ''}
                                  {msgs.join('；')}
                                </div>
                              ))}
                            </>
                          }
                        >
                          <CloseCircleOutlined style={{ ...TEXT.hint, color: '#ff4d4f' }} />
                        </Tooltip>
                      ) : null}
                      <span style={{ ...TEXT.label, flex: 'none' }}>{n}</span>
                      {/* 删除键**掐断冒泡**：它挂在这一行里面，而这一行整行可点（弹预览）。
                          不掐的话「删源」的确认框会叠在预览弹窗上，而预览弹窗读的正是刚被删掉的
                          那份源（读完是一场报错）。 */}
                      <span style={{ display: 'flex', flex: 'none' }} onClick={(e) => e.stopPropagation()}>
                        <RemoveButton
                          label={t('ai.report.source.remove', { defaultValue: zh ? '删除这份数据源' : 'Remove this source' })}
                          onClick={() => dropSource(s.id, n)}
                          // 删源**不删卡片**：绑过它的那些会变成「没有可用的数据源」，保存被拒并指出是哪几张
                          // ——那正是该发生的事，而不是这里替用户把卡片抹掉（见 report-sources.removeSource）。
                          confirm={
                            <>
                              <div>
                                {t('ai.report.source.removeConfirm', { name: s.id, defaultValue: zh ? `删掉数据源「${s.id}」？` : `Remove source “${s.id}”?` })}
                              </div>
                              {n ? (
                                <div style={{ marginTop: 4, ...TEXT.hint, fontWeight: 400 }}>
                                  {t('ai.report.source.removeCards', {
                                    n,
                                    defaultValue: zh
                                      ? `有 ${n} 张卡片绑在它上面，卡片会留着、显示为「没有可用的数据源」，要重新选一份源才能保存。`
                                      : `${n} card(s) are bound to it. They stay, marked as “no data source”, and must be re-bound before the report can be saved.`,
                                  })}
                                </div>
                              ) : null}
                            </>
                          }
                        />
                      </span>
                    </div>
                    {/* 关联那一段（A1.6；2026-09-26 从两行灰字重排成一张子卡片，同日改成**居中**）。
                        **配了关联的源才多出来**，位置在这一行的名字底下。

                        为什么值得单独一张卡片：这是整块面板里唯一一处「两份数据被焊在一起」的地方，
                        而它的后果（多对多放大、右表的列多出来一批）是在**别处**显现的——挤成一行灰字
                        时，作者扫过去只会看到一句看不懂的话。

                        **为什么整卡居中**（用户 2026-09-26：「内容和按钮都居中」）：卡里每一行都是
                        一个**短读数**（一句行数、几组键、两颗按钮），左对齐时右侧恒空着一大片，读起来
                        像没排完；而左栏那些控件行左对齐是有理由的——它们要与上下的下拉框对齐。这一段
                        没有需要对齐的邻居，居中的是一条对称的信息（左表 ⇄ 右表）。

                        **顺序是「连出来什么 → 按什么连 → 能拿它怎么办」**（三段，中间一条淡分割线
                        把「读数」与「配置」分开）：① 放大到几行；② 关联键**一行一组**（从前挤在一句话
                        里用顿号连排，两组以上就成了一串分不出边界的字）；③ 两颗动作（改 / 摘）。
                        多对多放大必须在**作者眼前**，而不是等到导出时以一句报错出现。

                        **2026-09-26 晚：卡上那一行表名 + 连法（`A ⇄ B〔左连接〕`）撤掉了**（用户：
                        「右侧卡片中关联关系的标题不需要展示，点击下方关联列表添加查看窗口」）。
                        它前一天刚从两处合成一处（§21.16）、这天又被整行撤掉——**不是推翻**：合成的
                        那一步做对了（表名与连法确实是一件事），撤的是「这件事要不要占着卡里一行」。
                        结果是这一张卡里**一个表名都不印**：留下的全是**读数与动作**（连出来多少行、
                        按哪几列对上、改 / 摘 / 再接一条），而「连的是哪张表、按什么方式连」挪进
                        点开的那只只读窗口（`ReportJoinViewModal`）——那份信息是**要的时候才要**的，
                        不该在右栏 280px 里恒占一行（链上那行尤其长：三个表名一起挤成 `订… ⇄ 客…`）。
                        撤掉之后**表名在右栏里一个都不剩**（读数那一行只说行数），所以「点得开」
                        这件事必须成立，且点开那一格要把表名与连法都说全。
                        **连法没有跟着走**：同一天用户又提「右侧卡片关联列表中添加左/内 标识」——
                        表名是要的时候才要的，而「这条是左还是内」是读这张卡时经常要问的（行数那句
                        读数为什么比主表少，只有内连接说得清），所以它缩成一枚一字标识留在列表里
                        （`joinTag` / `JOIN_TYPE_TAG`），全称仍在弹窗与那只窗里。

                        **2026-09-26 起支持「改」**：从前的注释写着「不做改——取消再配一次点击次数相当」，
                        那条算错了：取消会**把右表那几列从这份源的字段清单里撤走**，用到它们的卡片当场
                        变成 `UNKNOWN_FIELD`（取消那颗的确认框里正是这么写的），于是「取消再配」中间那
                        一步是要挨一次报错的，而「改」是原地换一个字段（`setSourceJoin` 只动这一个）。
                        「改」只在 `datasetId`/`sheet` 都在时给（存量源那种整份模型交给 plan 的老路径上
                        没有表名，`ReportJoinInit` 拼不出来）。

                        **§21 起这份源上可以有两条，2026-09-26 起**条数不限**（用户拍「不限制关联数」，
                        原先那个上限常量（= 2）连同它那两句提示一并删了）：一条时这张卡
                        多出**一颗只有图标的 `+`**（那条动作行本来就居中，加了它原先那两颗各左移 16px
                        ——真机量过，见 §21.10），两条以上换成链卡——**一条一张卡就排不进 280 的右栏**
                        （那是两倍的高度、两倍的名字行），所以链上那些条**同住这一张卡**：整链一行读数、
                        然后**一条一行**（序号 + 键 + 那颗「编辑」/「摘掉」）。逐条那一行的两颗图标按钮
                        与源那一行的图标同一副（这一栏里位置只够图标）。**那行动作一条与多条都出**：
                        一条时它是 `[✎] [×] [＋ 再加一条关联]`（两颗图标各管这一条 / 整个链），两条以上
                        只留那颗**带字的加号**——「改第 k 条 / 摘第 k 条」长在上面每一条自带的那一行里，
                        这里再来一份是同一件事说两遍。从前两条以上时**整行不出**，那正是「接不了第三条」
                        的样子；条数一放开，这颗加号就必须一直在（它是接第 N+1 条唯一的路）。 */}
                    {joins.length ? (
                      <div
                        style={{
                          ...BOX,
                          padding: GAP.field,
                          // 淡蓝底：与面板里那些「一条现状」的胶囊同一个色系，一眼把它与上面那行源分开
                          background: '#f5f8fd',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: GAP.row,
                          minWidth: 0,
                        }}
                      >
                        {/* ① 连出来多少。**算不出来时整行不出**：留一个空的 div 就是一条凭空的空行
                            （半截数字比没有数字更糟，空行更糟）。
                            链上那句是**整条链**的（`jr` 回的就是整链之后的行数，见上面那段变量注释），
                            所以链上这儿照旧只有这一句。
                            多对多放大仍在这里上色（`blown`）——那件事非在作者眼前出现不可。
                            **它上面那一行表名 + 连法 2026-09-26 晚撤了**（见本卡开头那段）：撤掉之后
                            这一句成了卡里**唯一一处读数**，也是唯一一处会警告放大的地方——所以它不能
                            再被别的东西挤着（从前它与连接方式共处一行）。 */}
                        {jrows ? (
                          <div style={{ ...TEXT.hint, color: blown ? '#d48806' : '#8c94a8', textAlign: 'center' }}>
                            {jrows}
                          </div>
                        ) : null}
                        {/* 那条淡分割线：上面是「这份数据长什么样」（读数），下面是「怎么配的」（配置）。 */}
                        <div style={{ height: 1, alignSelf: 'stretch', background: 'rgba(0, 0, 0, .06)' }} />
                        {/* ② 关联键（**这就是用户说的那张「关联列表」**）：**一行一组**。`左 = 右` 的
                            顺序是**主表在前**（左 = 主表），两列名隔着同一层意思。
                            链上（两条以上）这一块换成**一条一行**：序号 + 键 + 那两颗动作。
                            一件东西一行是这里唯一排得下的排法（右栏 280），而**逐条那颗「编辑」正需要
                            这个序号**——弹窗标题上那句「改关联：<两张表>」在链上分不出改的是哪一条，
                            序号把它接上。

                            **2026-09-26 晚：这一块整块可点，点开只读的「关联关系」**（用户：
                            「点击下方关联列表添加查看窗口」）。卡上 2026-09-26 晚起不再印表名与连法
                            （见本卡开头那段），这里是**唯一**能点开它们的地方，所以两条路都得点得动：
                            一条时点的是**整块**（「关联键」那三个字与底下的键一起——它本来就是一个
                            整体，只让胶囊可点就成了「有的地方点得动、有的点不动」），链上点的是
                            **每一条自己那一行里的那一段键**（它本来就是「一条一行」）。
                            点的范围**不含**两边那两颗图标按钮：`✎` / `×` 各是一件真动作，垫一层
                            「查看」在底下会让人点错东西。
                            做法沿用源那一行的惯例（手型 + 不另加可见的字）：这一栏里「点一下看细节」
                            是既有的读法，不必再花一行字或一枚图标去说（右栏 280px 里每个字都要挣来）。
                            **连 hover 那句也不要**（用户 2026-09-26 深夜：「关联关系列表中查看详情
                            hover 不需要」）——手型已经把「这里点得动」说完了，而那只框恰好盖在指针
                            底下那几枚键上。 */}
                        {joins.length === 1 ? (
                          /* **不带 Tooltip**（用户 2026-09-26 深夜：「关联关系列表中查看详情 hover
                             不需要」）：这一块的可点性由**光标的手型**说就够了——「点一行看细节」在这一栏里
                             是既有读法（源那一行本来就是整行可点弹预览），而 hover 出来的那只框在这一小块
                             上反而把指针底下那几枚胶囊盖住。 */
                          <div
                            onClick={() =>
                              setJoinView({ left: sheet ?? label, prior: [], join: joins[0], chain: 1, rows: jr })
                            }
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'center',
                              gap: GAP.label,
                              maxWidth: '100%',
                              minWidth: 0,
                              cursor: 'pointer',
                            }}
                          >
                            {/* 「关联键」这三个字与那枚连法标识**同一行**：标识是这一段的一个属性
                                （这条是左还是内），不是新的一段读数——单独给它一行就是把卡片撑高
                                一条，而这一行本来就只有三个字、右边空着一大片（`layout-no-lone-row`）。 */}
                            <span style={{ display: 'flex', alignItems: 'center', gap: GAP.label }}>
                              <span style={TEXT.label}>
                                {t('ai.report.source.joinKeysLabel', { defaultValue: zh ? '关联键' : 'Keys' })}
                              </span>
                              <span style={JOIN_TYPE_TAG}>{joinTag(joins[0])}</span>
                            </span>
                            {/* 胶囊上**不挂原生 `title`**：这一整块是「点开看」的入口，指针停在上面本就是在
                                按它，再冒出一只框只是挡着底下的键（原生那句「主表 X = 关联表 Y」留在
                                预览弹窗里，那边不点得动）。**注释里不许写那个键名**——判据是按文本扫的，
                                写一句「某某已删」照样匹配（`report-join-chain.spec.ts` 那份说明同款）。 */}
                            {joins[0].on.map((p, i) => (
                              <span key={i} style={JOIN_KEY_PILL}>
                                {p.left} = {p.right}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.row, alignSelf: 'stretch', minWidth: 0 }}>
                            {joins.map((j, i) => (
                              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: GAP.label, minWidth: 0 }}>
                                {/* 序号：改哪一条、摘哪一条都要它。灰字（它是坐标，不是内容）。 */}
                                <span style={{ ...TEXT.label, color: '#8c94a8', flex: 'none', width: 8 }}>{i + 1}</span>
                                {/* 这一条是左还是内（见 `joinTag`）。**在可点区块外面**：它挨着序号那一侧
                                    ——那侧本来就是「这一条是谁」（序号、两颗按钮），键那一侧是「怎么连的」。
                                    放进去还会把可点范围弄得没有边界（点标识也弹查看窗，而它看起来不像键）。 */}
                                <span style={JOIN_TYPE_TAG}>{joinTag(j)}</span>
                                {/* 键这一段**整段可点**（点开「关联关系」那只窗），与一条那条路同一副：
                                    手型 + 没有 hover 框。 */}
                                <span
                                  onClick={() =>
                                    setJoinView({
                                      left: sheet ?? label,
                                      prior: joins.slice(0, i),
                                      join: j,
                                      chain: joins.length,
                                      rows: jr,
                                    })
                                  }
                                  style={{
                                    flex: '1 1 0',
                                    minWidth: 0,
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    justifyContent: 'center',
                                    gap: GAP.label,
                                    cursor: 'pointer',
                                  }}
                                >
                                  {j.on.map((p, k) => (
                                    <span key={k} style={JOIN_KEY_PILL}>
                                      {p.left} = {p.right}
                                    </span>
                                  ))}
                                </span>
                                {/* 逐条那颗「编辑」：与下面「取消关联」那颗的差别在**范围**——
                                    它换掉这一条（`index`），那颗把整条链摘掉。所以那颗在链上收进
                                    每一条里面（见下面那段注释），这一颗成了图标（位置不够）。 */}
                                <span style={{ display: 'flex', flex: 'none' }}>
                                  {s.datasetId && s.sheet ? (
                                    <Tooltip
                                      title={t('ai.report.source.joinEditOne', {
                                        n: i + 1,
                                        defaultValue: zh ? `改第 ${i + 1} 条` : `Edit link ${i + 1}`,
                                      })}
                                    >
                                      <Button
                                        type="text"
                                        size="small"
                                        icon={<EditOutlined />}
                                        onClick={() =>
                                          setJoinFlow({
                                            kind: 'edit',
                                            index: i,
                                            sourceId: s.id,
                                            datasetId: s.datasetId as string,
                                            sheet: s.sheet as string,
                                            name: label,
                                            join: j,
                                          })
                                        }
                                      />
                                    </Tooltip>
                                  ) : null}
                                  {/* 摘掉链上的**一条**（与「取消关联」摘掉整条链是两件事）。
                                      摘第 1 条会让第 2 条的左键（`客户·区域`）当场不存在——那句话
                                      在链上只说得出一次，所以确认框按「是不是最后一条」分两句。 */}
                                  <Popconfirm
                                    title={t('ai.report.source.joinRemoveOne', {
                                      n: i + 1,
                                      defaultValue: zh ? `摘掉第 ${i + 1} 条关联？` : `Remove link ${i + 1}?`,
                                    })}
                                    description={
                                      i < joins.length - 1
                                        ? t('ai.report.source.joinRemoveOneMid', {
                                            defaultValue: zh
                                              ? '后面那条关联键写的就是它带进来的列，摘掉之后那条会当场配不出来（保存时被拒并指出是第几条）。'
                                              : 'The next link keys on columns this one brought in, so it will stop resolving (saving will be rejected and will name it).',
                                          })
                                        : t('ai.report.source.joinClearHint', {
                                            defaultValue: zh
                                              ? '用到关联表那几列的卡片会取不到数，保存时会被拒并指出是哪几张。'
                                              : 'Cards using the joined table’s columns will fail to load; saving will be rejected and will name them.',
                                          })
                                    }
                                    okText={t('ai.common.delete')}
                                    cancelText={t('ai.common.cancel')}
                                    onConfirm={() => update(setSourceJoin(draft, s.id, joins.filter((_, k) => k !== i)))}
                                  >
                                    <Tooltip title={t('ai.report.source.joinRemoveOneTip', { n: i + 1, defaultValue: zh ? `摘掉第 ${i + 1} 条关联` : `Remove link ${i + 1}` })}>
                                      <Button type="text" size="small" icon={<CloseOutlined />} />
                                    </Tooltip>
                                  </Popconfirm>
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        {/* ③ 动作：居中。`取消关联` 留着——它比「改」更彻底（把右表整个摘掉），
                            而这两件事的差别正是那个人要知道的。
                            行尾那颗「+」是**再接一条**（弹窗里主表锁死、右表与键空着），不是「配一条
                            新的」（那是块尾那个入口）——**条数不设上限**（2026-09-26 用户拍）之后它是
                            接第 N+1 条**唯一**的路，所以这一行一条与多条都出：一条时三颗齐（左两颗各管
                            这一条 / 整个链），多条时**只剩这颗带字的加号**（链上那两颗长在每一条自带的
                            那一行里，这里再来一份是同一件事说两遍）。

                            **2026-09-26：这一行里只有那颗「+」带字，另外两颗换成图标**
                            （用户当天报的「关联数据源没有看到多个关联入口」）。从前那颗加号
                            **只有图标**：真机上它就是「编辑关联 / 取消关联」后面一枚 27px 的加号，
                            悬停才出那句话——而「一份源可以接两张表」正是这一版**新有**的能力，
                            知道它存在的人只有写它的人。三颗带字的这一行放不下：这一行的可用宽是
                            **208**（卡片 `clientWidth` 224 减去 `padding: 8` 两侧），而那两颗带字时
                            真机上是 94 + 72，再加带字那颗 122 与两条 `gap: 6` ＝ 300。所以让位的是
                            那两颗**已经被人看见过**的：铅笔与叉号正是上面链卡逐条那两行的同一副
                            图标（位置同样只够图标），话挪进各自的 Tooltip；新能力那颗改成带字的
                            按钮，位置不动（还在右端）。改完这一行真机量到中文 188（27 + 27 + 122
                            + 两条 gap）。英文那颗带字的**没在真机上见过**（界面语言跟着账号走），
                            是借真窗口里那副 font/letter-spacing 量文字宽、再贴回那颗的中文宽推的：
                            约 141 → 整行 207，只剩 1px。1px 在别人的机器上（字体回退、缩放）守不住，
                            而 `flex: none` 的三颗挤出去是**从卡片两侧对称溢出来**，所以这行留着
                            `flexWrap` 兜底：真挤了就把带字那颗换到第二行，字还在，还是读得出。 */}
                        {joins.length ? (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: GAP.row,
                              // 兜底：中文实测 188、那一行的可用宽 208，够；英文那颗带字的按真窗口里的
                              // 字推出来约 207，只剩 1px——真挤出去的话三颗是从卡片两侧**溢出来**
                              // （居中容器里的溢出是对称的），换行至少还留着那颗的字（见上面 ③ 那段）
                              flexWrap: 'wrap',
                              rowGap: GAP.row,
                              alignSelf: 'stretch',
                              minWidth: 0,
                            }}
                          >
                            {/* 这一条 / 整个链那两颗**只在一条时出**：两条以上时它们长在上面每一条
                                自带的那一行里，这里再来一份就是同一件事说两遍（见 ③ 那段）。 */}
                            {joins.length === 1 ? (
                              <>
                                {s.datasetId && s.sheet ? (
                                  <Tooltip
                                    title={t('ai.report.source.joinEditBtn', { defaultValue: zh ? '编辑关联' : 'Edit join' })}
                                  >
                                    <Button
                                      type="text"
                                      size="small"
                                      icon={<EditOutlined />}
                                      style={{ flex: 'none' }}
                                      onClick={() =>
                                        setJoinFlow({
                                          kind: 'edit',
                                          index: 0,
                                          sourceId: s.id,
                                          datasetId: s.datasetId as string,
                                          sheet: s.sheet as string,
                                          name: label,
                                          join: joins[0],
                                        })
                                      }
                                    />
                                  </Tooltip>
                                ) : null}
                                <Popconfirm
                                  title={t('ai.report.source.joinClear', { defaultValue: zh ? '取消关联' : 'Remove join' })}
                                  description={t('ai.report.source.joinClearHint', {
                                    defaultValue: zh
                                      ? '用到关联表那几列的卡片会取不到数，保存时会被拒并指出是哪几张。'
                                      : 'Cards using the joined table’s columns will fail to load; saving will be rejected and will name them.',
                                  })}
                                  okText={t('ai.common.delete')}
                                  cancelText={t('ai.common.cancel')}
                                  onConfirm={() => update(setSourceJoin(draft, s.id))}
                                >
                                  {/* `type="text" size="small"`：与这一栏里别的次级动作同一副（见上面那颗
                                      「清空选中」）。**不用 `RemoveButton`**：那颗是图标 + danger（删除），
                                      而这一颗是「把关联摘掉、源还留着」——两件事。
                                      图标这一副与上面链卡里「摘掉第 k 条」那颗**同一个** `CloseOutlined`
                                      （一条时这两件事本来就是同一件），而字挪进了 Tooltip——理由是这一行
                                      的宽度预算，见 ③ 那段。 */}
                                  <Tooltip
                                    title={t('ai.report.source.joinClear', { defaultValue: zh ? '取消关联' : 'Remove join' })}
                                  >
                                    <Button type="text" size="small" icon={<CloseOutlined />} style={{ flex: 'none' }} />
                                  </Tooltip>
                                </Popconfirm>
                              </>
                            ) : null}
                            {/* **带字**（2026-09-26 起）：这一行里唯一一颗说的是**这一版新有的
                                能力**（一份源可以再接一张表），而它从前只有一枚裸加号——真机上
                                跟「取消关联」挤在一起，看不出是入口。带字的排不下三颗，所以
                                让位的是那两颗见过世面的图标，见 ③ 那段。
                                **条数不设上限**（同一天晚些时候）：这颗没有灰的那一路了，也不再
                                需要 Tooltip——它一直点得动，接不接得下去由**行数**说话（弹窗的预览
                                当场给读数），所以「点了没反应」或「点了才被拒」这两种都不会发生。 */}
                            <Button
                              type="text"
                              size="small"
                              icon={<PlusOutlined />}
                              style={{ flex: 'none' }}
                              onClick={() =>
                                setJoinFlow({
                                  kind: 'add',
                                  initial: {
                                    sourceId: s.id,
                                    datasetId: s.datasetId as string,
                                    sheet: s.sheet as string,
                                    name: label,
                                  },
                                })
                              }
                            >
                              {t('ai.report.source.joinMoreBtn', { defaultValue: zh ? '再加一条关联' : 'Add another link' })}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  )}
                  </SortableItem>
                )
              })}
              </SortableList>
              {/* 块尾那两颗**各占一行、整宽**，一主一次（`type`）：
                  加一份单表源是这一栏里最常做的一件事，给它主色；配关联是第二步，留给次色。
                  从前它们是上下两行整宽、**长得一模一样**——两颗一样的药丸竖着摞，读起来像
                  同一件事的两种说法，而其实是**两件事**：一个是多一张表，一个是把两张表连起来。
                  中间试过并排平分，但 117 的槽装不下「新建单个数据源」（得缩到 12px 才勉强一行），
                  于是回到两行——**这一次由主次分色把「两件事」说出来**。

                  文案里的「单个 / 关联」照旧留着：主色并不说明白新加的是哪一种源。
                  **2026-09-26 用户：「新建标题改成新建单个数据源和新建关联数据源」**——两颗的动词
                  从「添加」改成「新建」（这两颗在这一栏里就是那两个**新建**入口），两只弹窗的标题
                  跟着改成同一对名字（按钮与它开出来的那只窗同名，点之前点之后读到的是一句话）。
                  用的是**另外两个词条**，不复用 `source.add` / `source.join`——那两个是弹窗标题的
                  词条，混用的话改这里会顺手改掉那两只窗的标题。 */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.field, minWidth: 0 }}>
                <AddButton type="primary" onClick={openSourcePicker} style={FULL_BTN}>
                  {t('ai.report.source.addOne', { defaultValue: zh ? '新建单个数据源' : 'New single source' })}
                </AddButton>
                {/* 加一份单表源 / 配一条关联**是两件事**（一个是多一张表，一个是把两张表连起来），
                    所以两颗按钮，不是一个入口里的两个分支——选择器那个框是「勾文件」的形状，
                    塞不进「选关联键」那五步（A1.4）。 */}
                <AddButton onClick={() => setJoinFlow({ kind: 'add' })} style={FULL_BTN}>
                  {t('ai.report.source.addJoin', { defaultValue: zh ? '新建关联数据源' : 'New joined source' })}
                </AddButton>
              </div>
              </Block>
            </>
                  ) },
                  {
                    key: '页面',
                    label: t('ai.report.design.tab.page', { defaultValue: zh ? '页面' : 'Page' }),
                    children: railSetup,
                  },
                ]}
              />
              </ConfigProvider>
              {/* 预览态那层遮罩：**与 `IConfigPanel` 同一条**（用户口径 2026-10-09：
                  「预览状态要和 ick 同理」，随后又补「把正在预览改成进入编辑，点击后切到编辑状态」）。
                  文案复用 ick 那句键 —— 两处说的本来就是同一件事，另起一个键只会让同一句话有两个来源。 */}
              {mode !== 'edit' ? (
                <div className="pf-preview-mask">
                  <button type="button" className="pf-preview-tag" onClick={() => setMode('edit')}>
                    <EditOutlined />
                    {t('icanvas.mode.enterEdit', { defaultValue: '进入编辑' })}
                  </button>
                </div>
              ) : null}
              </div>
            </div>
          {/* **底部 AI 小卡片**（2026-10-09，iCook 同款）：就这一份报表跟 AI 说话。
              复用 `CanvasAiCard`（= `AIEditorPanel mini`），**不抄第二份**。
              🔴 `beforeSend` 递的是本设计器的 `save`：开跑前先落盘。 */}
          {ai ? (
              <CanvasAiCard
                labels={{
                  sessionSuffix: t('ai.report.design.aiSession', { defaultValue: '报表助手' }),
                  empty: t('ai.report.design.aiEmpty', { defaultValue: '跟我说要怎么改这份报表 —— 加卡片、换图型、改配色、调版式都行。改的就是左边这份报表，改动前会自动留一份版本，可回退。' }),
                  placeholder: t('ai.report.design.aiPlaceholder', { defaultValue: '想要怎么改这份报表？' }),
                }}
                projectId={ai.projectId}
                file={ai.file}
                projectFiles={ai.projectFiles}
                projectGroups={ai.projectGroups}
                beforeSend={save}
                /* **底部 AI 小卡片同理**（用户口径 2026-10-09：「预览状态要和 ick 同理」）：
                   预览态盖一层不挡不行的遮罩 —— 卡里那堆控件不是 antd 的「置灰」那套，
                   不挡的话会在看不见的地方被点到、被输入（`CanvasAiCard` 那条注释里写的同一件事）。 */
                preview={mode !== 'edit'}
                /* 预览态那颗牌子也是「进入编辑」——与上面右栏那颗**并排站着、得一个样** */
                onEnterEdit={() => setMode('edit')}
                onOutputs={ai.onOutputs}
                onOpenFile={ai.onOpenFile}
                onFilesChanged={ai.onFilesChanged}
                /* **每一轮带上这份报表的定义摘要**（数据源与列、每张卡取了哪几列）：
                   输入文件只有 `.irt` 快照、里面没有列名，模型会回头要数据源
                   —— 用户 2026-10-17 撞到的正是这一下。见 `report-ai-context`。
                   **字段清单也递进去**：摘要里的「数据源与列」要用真实表头，而不是从查询里
                   反推出来的语义名（用户同日口径：「维度和指标都应该来自数据源的标题」）。 */
                contextOf={() => reportAiContext(source.doc, defNameOf(run), fieldsBySource)}
                /* 🔴 **定义 `.json` 随这一轮进工作区、收工原地写回**（闭环那另一半）：
                   它不是项目树里的一行（树里只有 `.irt` 快照），所以走 `extraInputs` 这条
                   不进项目树的通道 —— AI 改定义 → 写回同一个文件 → `run.reportPath` 指过去
                   → `onOutputs` 重新读入，屏幕跟着变。 */
                extraInputs={defInputsOf(run)}
              />
          ) : null}
          </div>
        </aside>
          )
          /** 这一栏开的弹层一律挂进**右栏那一族的容器**（`panelOverlayContainer`）——只有挂在那儿，
              宿主那一列上的 `HoverTips` 才够得着它们，把里面的原生 `title` 一并管起来（见
              `lib/overlay-container.ts`）。⚠️ `ConfigProvider` **不生成盒子**，只换一处 context：
              右栏那些宽度与行高都是量出来的，一个字不动。 */
          const scoped = <ConfigProvider getPopupContainer={panelOverlayContainer}>{rail}</ConfigProvider>
          return panelEl ? createPortal(scoped, panelEl) : scoped
        })()}
      </div>
      {/* 加数据源。用 AI 面板那个通用文件选择器（同一棵树、同一套搜索、同一个左下角「全选/反选」），
          **多选**——挂一个文件就是把它每张有数据的表各挂一条源，所以一次勾好几份是常态。
          要弹窗不是为了宽度（那块现在有 260px）：候选得从**整个项目**的文件树里挑、还要能搜，
          嵌进右栏那一小块是塞不下的；候选在 `openSourcePicker` 里就按 .xlsx/.csv 滤过了。 */}
      <FilePickerModal
        open={picking}
        // 标题与开它的那颗按钮同名（`addOne`）：用户点的是「新建单个数据源」，窗一开还写着
        // 「添加数据源」的话，同一件事在两处读成两个词（2026-09-26 用户：「新建标题改成…」）。
        title={t('ai.report.source.add', { defaultValue: zh ? '新建单个数据源' : 'New single source' })}
        mode="multiple"
        candidates={sourcePick?.files ?? []}
        groups={sourcePick?.groups ?? []}
        loading={sourcePick === null}
        confirmLoading={switching}
        searchPlaceholder={t('ai.files.search')}
        emptyText={t('ai.report.source.empty')}
        // **回填已经加过的那几份**（按源名回头认文件，见 `sourceFileMap`）：勾着的是「报表里现在
        // 有它」，取消勾就是摘掉它底下的源。空着不填的话，用户没法知道哪几份已经在里面了，第二
        // 次挂同一个文件才发现在列表里出现了两条。
        pickedIds={sourceFileIds}
        getContainer={panelOverlayContainer}
        onConfirm={applySourcePick}
        onCancel={() => setPicking(false)}
      />
      {/* 关联另一张表（A1.4；**2026-09-26 起兼办「改」**）。**与上面那只不是一个入口的两个分支**：
          那一只是「勾文件」（多选、一次挂好几份），这一只是「配一条关联」（主表 / 关联表 / 关联键 /
          关联方式 / 预览五步，每一步都要在 sidecar 那边问一次）。两只都收进一个弹窗里，第二个分支
          就要给第一个分支让位——`FilePickerModal` 那个框是通用件（AI 面板也在用），塞不进关联键那几行。
          候选文件与上面同一份（`srcFiles`：项目里全部 .xlsx / .csv），不是第二份过滤——`groups` 也一样，
          弹窗里那两只**树状**选择器要拿它搭分组。`initial` 只有「改」那条路给：预填主表 / 关联表 /
          关联键 / 关联方式（见 `ReportJoinInit`）。 */}
      <ReportJoinModal
        open={!!joinFlow}
        projectId={run.projectId}
        candidates={srcFiles}
        groups={srcGroups}
        loading={!srcReady}
        initial={joinFlow?.kind === 'edit' ? joinFlow : joinFlow?.initial}
        // 「这张表现在链上已经有哪几条」——弹窗按 `initial.index` 截到这一条之前（见 `priorOf`）。
        // 没有源的那张表就是空数组：`sourceIdOfTable` 认的正是同一件事（`datasetId` + `sheet`，
        // `sheet` 两边都缺省才算同一张），所以弹窗看见的链与 `commitJoin` 落笔的那份源同一个判据。
        priorOf={priorOfTable}
        onOk={commitJoin}
        onCancel={() => setJoinFlow(null)}
      />
      {/* 只看不改的那一只：右栏关联卡里点**一条关联**（那块「关联列表」）就弹它（2026-09-26）。
          与上面那只**不是一个入口的两个分支**——上面那只的「改」也是一个入口，而这一只里一个
          控件都没有（只看）。挂在这儿而不是那一行里面：同一份理由（见下面预览弹窗那段）。 */}
      <ReportJoinViewModal open={!!joinView} target={joinView} onClose={() => setJoinView(null)} />
      {/* 数据源预览：右栏「数据源」那一块里点一行就弹它（2026-09-26）。挂在这儿而不是那一行里面：
          弹窗读的是**这一刻的文档**（画像 + 详情形），而那一行是列表里的一格——挂在里面的话每次
          列表重渲染都会把弹窗重挂一次（`getContainer` 那层还会跟着抖）。 */}
      <ReportSourcePreviewModal
        open={!!previewSrc}
        projectId={run.projectId}
        source={previewSrc}
        onCancel={() => setPreviewSrc(null)}
      />
      {/* 导出面板（头卡片那颗下拉开它）：版式 / 页名 / 水印那几档在这里选，确定后走 `doExportReport`。
          ⚠️ 2026-10-09：原来这上面还挂着「设置」弹窗（`ReportSettingsModal`，由工具条最末那颗齿轮开）
          —— 工具条拆掉、那四段搬进右栏「页面」tab 之后，这里只剩导出这一个面板。 */}
      <ArtifactExportModal
        open={exportKind !== null}
        kind={exportKind}
        layout={draft.report?.view === 'flow' ? 'flow' : 'paged'}
        reportPath={artifactJsonPathOf(run)}
        onClose={() => setExportKind(null)}
        onConfirm={(options) => {
          const k = exportKind
          setExportKind(null)
          if (k) doExportReport(k, options)
        }}
      />
    </div>
  )
}

/** **幽灵浮层**那只盒子的层级（2026-10-15）。取 30：要压得住**所有**容器 —— 卡片自己最高到 5
 *  （表头冻列那几档）、浮动动作条 10、手柄那一层 3。拖动中那几件是「拎在手上」的东西，
 *  被任何一格盖住都是 bug。 */
const GHOST_Z = 30

/** 画布上那排**浮动**动作（选中两张以上才出）。浮着不占位：挤进流里会让画布在选几张卡时
 *  整体下移一截，正是要避免的那种跳动。 */
const BULK_BAR: CSSProperties = {
  position: 'absolute',
  left: '50%',
  bottom: 16,
  transform: 'translateX(-50%)',
  zIndex: 10,
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '6px 10px',
  background: '#fff',
  border: '1px solid #e5eaf3',
  borderRadius: 8,
  boxShadow: '0 6px 16px rgba(0, 0, 0, .12)',
}

/** 一只**窗口框**（设计见 `docs/REPORT-CAPABILITY-GAPS-PLAN.md` §3）。五个渲染面里唯一一个
 *  **可编辑**的那一面；与 `report-export.panelHtml` 是同一套几何、同一套规矩，差的只是
 *  「栅格单位 / 像素」那一步——CSS 栅格替我们做了，所以这里一个换算都没有。
 *
 *  - 它是**一个真的栅格项**（跨 `w` 列 `h` 行），不是成员包围盒。所以框能拉大拉小、能真的
 *    占住那块地——**拖动/缩放直接改 `comp.layout`**，与卡片走的是同一条路。
 *  - 上/下两段：标题栏（`bandPx(headerRows)` 高，下沿一条分隔线）+ 内容区（`flex:1`）。
 *    两段之间那 12px 缝是**页面的栅格 gap**，与「子卡与框之间」的缝是同一个数——于是
 *    标题栏占的那几行，在子卡的行坐标里就是实实在在的那几行。
 *  - 子卡**是**它的 DOM 孩子（D3.4 起）：内容区那只 div 里再放一张 12 列 `ReportGrid`，
 *    子卡挂在那一张上。`overflow:hidden` 于是裁得到它们，`pad` 也就是子卡相对父那一圈的
 *    起点——「框往内收」不再只是画出来的，是**真的**。
 *  - **一不定位、二不给 z-index**（除了那八颗手柄，见下）。留在静态层里，卡片（定位的栅格项）
 *    才盖得住它；写上任一样，带底色的框就会被提到卡片同一层里按 DOM 序比 z，那层底色会把
 *    框里的卡片整片盖住。夹在中间的那条分隔线因此也得**先铺框底再画**——所以标题那枚的底是
 *    页面底色（与产物 `.pnl-t` 同一个做法）。
 *  - 边框**恒为 1px solid**（2026-09-26 起，与另外三个面同一条），关掉时只把颜色换成透明：
 *    改宽度会让框跳一下（几何一致优先）。
 *    **画它的那支笔是 outline 而不是 border**——理由见下面 `outline` 那一处的注。
 *
 *  框自己**可拖**：抓住标题栏（或框内没卡片的任何一处）就把整个窗口连同子卡搬走。八颗手柄
 *  只在**选中的**那只上出——与卡片同一套语言。 */
function PanelBox({
  frame,
  layout,
  theme,
  selected,
  dragging,
  invalid,
  frozen,
  head,
  row,
  rowInner,
  onSelect,
  children,
}: {
  frame: PanelFrame
  /** 框现在的矩形：不在拖动中就是 `frame.outer`，拖动中跟指针走（`drag.rects`）。
   *  **与 `frame.outer` 分开传**：`PanelFrame` 是从文档算出来的（拖动途中文档没变），
   *  再算一份帧就等于每帧重扫一遍整页。 */
  layout: ReportLayout
  theme: ReportTheme
  selected: boolean
  dragging: boolean
  invalid: boolean
  frozen: boolean
  /** **这个框所在那一层**的行距（含 gap）——标题栏那条带的高度按它算（`bandPx(headerRows, row)`）。
   *  窗口里的行距从 2026-09-25 起不再是页的 60（见 `report-panels.innerRowPitch`）。 */
  row?: number
  /** **这个框的内容区**的行距（含 gap）：里面那张 `ReportGrid` 的行刻度按它。 */
  rowInner?: number
  /** 标题栏右端那一排筛选器（`panel.filters`，2026-09-25，方案 §3.2）。
   *  **一条都没有时不给**（`PanelBox` 里也按长度再判一次）——与产物那边 `panelFilterBarHtml`
   *  回空串同一条判据，两边都不画那条不存在的栏。
   *
   *  形状照 `DesignerCard.filter` 那几样来（同一份筛选状态、同一份选项表），少两样：
   *  没有 `align` / `valign`——标题栏那一排的位置是**构造上定死的**（右对齐、不换行），
   *  作者没得挑，与产物那边 `.pnl-h > .fbar` 一字不差。 */
  head?: {
    filters: readonly ReportFilter[]
    state: FilterState
    options: Record<string, FilterValue[]>
    dimensionKinds?: Record<string, DimensionKind>
    onState: (next: FilterState) => void
  }
  onSelect: () => void
  /** 框里的子卡（D3.4 起）。**空数组与「没有」在几何上是同一件事**——都退回那只只带内边距的
   *  空内容区，所以判据取「有没有孩子」而不是「children 是不是传了」。 */
  children?: ReactNode
}) {
  // ⚠️ **不再按 `frozen` 关掉拖拽**（2026-10-15，用户口径「编辑的时候要和 ick 一样的流式」）：
  //    连续视图里**任何一页**的卡都该能直接抓（按下即起拖，会话按那一件自己所在的那一页建，
  //    见 `onDragStart`）。`frozen` 仍管着缩放角与鼠标形状。
  const move = useDraggable({ id: `panel:${frame.id}`, data: { kind: 'panel', panelId: frame.id } })
  const accent = invalid ? '#ff4d4f' : SELECT_ACCENT
  const title = frame.title
  const hasKids = Array.isArray(children) ? children.length > 0 : !!children
  return (
    // **两层**（2026-09-26 用户：「窗口组件 选中后的线框以及四角的控制条要和其它组件保持一样」）：
    // 外壳只管栅格位置与「选中了」那一套（环 + 八颗手柄），里面那层才是框本身。**与 `DesignerCard`
    // 同一副构造**（它也是外壳 + `ReportCard`），理由是同一个：框自己带 `overflow: hidden`
    // （标题栏那条带、子卡都要被圆角裁），手柄长在它身上就会被连着圆角一起削掉——贴角那几颗
    // 方块只剩缩在弧里的疙瘩，而卡片那八颗是**骑在边上/角上**的。环同理：画在框自己身上，
    // 会被框那道 1px 的 `outline`（`outlineOffset: -1`）盖掉最外面那一圈，2px 的环看着只剩 1px。
    <div
      /* ⚠️ **这个标记不能叫 `data-panel`**（工作台分栏的 `react-resizable-panels` 会往每一块分栏面板上
         盖同名属性，而画布就住在里面 ⇒ 画布那道 `closest('[data-panel]')` 恒为真）。详见
         `onCanvasDown` 顶上那段。 */
      data-report-frame={frame.id}
      style={{
        position: 'relative',
        gridColumn: `${layout.x + 1} / span ${layout.w}`,
        gridRow: `${layout.y + 1} / span ${layout.h}`,
      }}
    >
      <div
        ref={move.setNodeRef}
        {...move.listeners}
        onPointerDown={(e) => {
          // 拦住冒泡：画布外层的拉框/取消选中在冒泡链上，这一下不该被当成「点了空白」
          e.stopPropagation()
          move.listeners?.onPointerDown?.(e)
        }}
        onClick={(e) => {
          // 同 `DesignerCard`：不拦的话外层那句「点空白取消选中」后跑后赢，刚选中又被清掉
          e.stopPropagation()
          onSelect()
        }}
        style={{
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          // **`gap: 0`**（2026-09-25，与产物 `.pnl` 那条对齐）：标题栏那条带取**整行**
          // （`headerBandPx` = `rows × row`，含它下面那道缝），内容区紧跟着它 ⇒ 分隔线正好落在
          // 内容区上沿、子卡距分隔线 = `pad`，四边齐。留着 `GAP_PX` 的话画布上那条缝还在，
          // 上边距就成了别处的两倍——**两面就差这一个数**。
          gap: 0,
          overflow: 'hidden',
          // **虚线那一圈用 outline 画，不用 border**——这是 D3.4 挨过一记的地方。
          //
          // §3.2 给的内容区是「外框宽 − 2 × pad」（`panelInnerWidth`），三个像素面照这条式子画。
          // 而一个真 `border` 会**再从四边各啃掉 1px**：内容区原点朝里挪 1px、宽度少 2px。它还是
          // **逐层累加**的——三层嵌套就是原点差 3px，内容宽一层窄 2px（列宽跟着缩，最内层那张
          // 8 列的卡实测窄 2.45px）。D3.9 的画布面探针把这笔账量了出来：三层的偏差正好 1/2/3px。
          //
          // outline **不占布局**：边框盒 = 栅格区，内容区 = 栅格区 − 2 × pad，与式子逐位对上。
          // `outlineOffset: -1` 让它画在边框盒最里面那一圈，看上去与 border 一样（圆角也跟着走）。
          // `bordered: false` 时只把颜色换成透明（沿用「改宽度会让框跳一下」那条纪律）。
          //
          // ⚠️ 快照那一面（`report-export.ts` 的 `.pnl`）**今天是真 border**，D3.5 做嵌套时会撞上
          // 同一笔账——那时要一起换成 outline，否则 HTML 面会比画布面窄 2px/层。
          // 边框颜色取**卡片那一档**（与标题栏下沿那条分隔线同一个 `cardBorder`，2026-09-26 用户：
          // 「边框颜色要和标题栏底边框颜色和样式保持一样」）
          // 🔴 **编辑态更亮＋虚线**（第一百九十二轮，用户：「窗口编辑态显示比较亮的虚框，不然
          //    看不清楚」）：`cardBorder` 是给产物「卡片压在白底上」用的，跟页面底色几乎同色。
          outline: frame.bordered
            ? invalid
              ? '2px dashed #ff4d4f'
              : `1.5px dashed ${SELECT_ACCENT}`
            : 'transparent',
          outlineOffset: -1,
          // **框不带底色**（2026-09-26 用户：「窗口彻底不要底色」）
          background: 'transparent',
          borderRadius: PANEL_RADIUS_PX,
          // ⚠️ 非当前页的卡也能拖了（2026-10-15）⇒ 光标一律 grab，不再按 frozen 退回 pointer
          cursor: dragging ? 'grabbing' : 'grab',
        }}
      >
        <div
          style={{
            flex: 'none',
            display: 'flex',
            alignItems: 'center',
            boxSizing: 'border-box',
            height: headerBandPx(frame.headerRows, row),
            // 分隔线**与框同宽**（HTML 面是 `.pnl-h` 的 `border-bottom`，PNG/PPTX 两面画的是同一根）。
            // **`pad === 0` 时不画**（2026-09-26）：子卡上边这时贴着内容区上沿，线压在卡自己的
            // 边框上——两笔并成一笔还看得见错位。
            borderBottom: frame.pad === 0 ? undefined : `1px solid ${theme.page.cardBorder}`,
          }}
        >
          {title ? (
            <span
              style={{
                display: 'block',
                width: 'fit-content',
                // **放不下时省略号**：标题栏右端从这一轮起可能站着那排控件，两者抢一行时
                // 先让的是名字。三条与产物 `.pnl-t` 那份逐条对应（`overflow` 不是 visible
                // ⇒ flex item 的最小宽度按 0 算，于是真的缩得下去）。
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                // 左边距 = 这个窗口的 `pad`（与下面那张卡左边缘对齐；关闭内边距时为 0）
                marginLeft: frame.pad,
                padding: `0 ${PANEL_PADX}px`,
                borderRadius: PANEL_TITLE_RADIUS_PX,
                // 页面底色：**先铺底再写字**，于是标题那枚把底下那条分隔线截断，看着是贴在框里的一枚标签
                background: theme.page.bg,
                fontSize: PANEL_TITLE_PX,
                lineHeight: `${PANEL_TITLE_LINE}px`,
                color: theme.page.muted,
                whiteSpace: 'nowrap',
              }}
            >
              {title}
            </span>
          ) : null}
          {head && head.filters.length ? (
            /* **标题栏右端那一排控件**：右对齐、不换行（与产物 `.pnl-h > .fbar` 同一套）。
               外面这层 `overflow: hidden` 是给「控件比这一栏还宽」兜底的——那一下两面裁在
               同一个位置，作者在设计器里当场看得见，不必等导出。**裁不到浮层**：antd 的下拉
               挂在 body 上（portal），与产物那条自绘浮层同一个道理。 */
            <div
              style={{
                marginLeft: 'auto',
                minWidth: 0,
                overflow: 'hidden',
                display: 'flex',
                // 右端那一圈与 `.pnl-t` 的左端**同数**（都是这个窗口的 `pad`）
                paddingRight: frame.pad,
              }}
            >
              <FilterTheme theme={theme}>
                <ReportFilterBar
                  head
                  filters={head.filters}
                  state={head.state}
                  options={head.options}
                  dimensionKinds={head.dimensionKinds}
                  theme={theme}
                  onState={head.onState}
                />
              </FilterTheme>
            </div>
          ) : null}
        </div>
        {/* 内容区。**D3.4 起它是「框里那张 12 列栅格」的容器**：子卡（`children` 里声明过的那些）
            挂在里面那张 `ReportGrid` 上，位置由盒模型给——`padding: pad` 就是 §3.2 那一圈内边距、
            `gap: GAP_PX` 与 `gridAutoRows: ROW_PX` 就是行距，于是「子卡相对父的内容区」这件事
            一行像素算术都不用写（与 `placementOf` 给三个像素面的那套同源）。
            **没有子卡时与从前逐字节相同**：还是这只空的、只带内边距的 div——老定义（一条
            `children` 都没有）走的就是这一支，`pad` 在那边只是画出来的。 */}
        <div style={{ flex: 1, minHeight: 0, padding: frame.pad }}>
          {hasKids ? <ReportGrid rowPx={(rowInner ?? ROW_PITCH) - GAP_PX}>{children}</ReportGrid> : null}
        </div>
      </div>
      {/* **选中环与八颗手柄画在外壳上，不在框身上**（理由见这一层开头那段）。
          环落在**框线里面那一圈**：`inset: 1` 正好让开框那道 1px 的 `outline`，于是读到的是
          「外面一道框线、里面一圈 2px 蓝」——与卡片逐像素同一种读法（卡片也是 1px 边框 + 2px 环）。
          圆角跟着往里收一格（同心），`pointerEvents: 'none'`：它是画上去的，别去抢框那一层的点击。
          **不跟 `bordered` 走**：作者开关框线时环不挪位置（同「改宽度会让框跳一下」那条纪律）。 */}
      {selected || invalid ? (
        <div
          style={{
            position: 'absolute',
            inset: 1,
            border: `2px solid ${accent}`,
            borderRadius: PANEL_RADIUS_PX - 1,
            pointerEvents: 'none',
          }}
        />
      ) : null}
      {frozen || !selected
        ? null
        : RESIZE_CORNERS.map((corner) => (
            // 手柄要**压在子卡之上**：框在卡片下面，不给个 z 序就会被贴着框底的子卡盖住。
            // `3` 压得过拖动中那张卡的 `2`——手柄是正在操作的那一件，理应最上层。
            <ResizeHandle key={corner} compId={frame.id} corner={corner} radius={PANEL_RADIUS_PX} zi={3} />
          ))}
    </div>
  )
}

/** 占位块**只在设计器这一面**画的那一圈虚线（用户 2026-10-14：「占位块在编辑状态也看不到了，
 *  体验不好」）。
 *
 *  它在产物那两面（HTML 快照 / PNG 长图）一个像素都不画，这是对的——「占位块」的全部本事就是
 *  那块空。可画布上也照此办理，作者看到的就是「这块地方什么都没有」：选不中、拖不动，它到底
 *  压着哪几格都得靠数坐标猜。所以只在**这一面**补一圈虚线 + 一行名字：虚线框是给作者的尺子
 *  （看得见它占了几格、右下角那八颗手柄往哪儿拖），名字回答「这一块是什么」。
 *
 *  ⚠️ 产物那两面**逐字节不动**（`report-export` / `report-image` 里那两支仍然返回空）——
 *  这一圈虚线是设计器自己的事，**不许**从 `Cell` 那一层长出去（那一层是「编辑面上看到的就是
 *  导出的样子」，四个渲染面共用）。判据在 `src/components/report-spacer-ghost.spec.ts`。
 *
 *  虚线取 `theme.page.muted`（**次级文字那一档**），**不取 `cardBorder`、更不取强调色**：
 *  `cardBorder` 是给「卡片压在白底上」用的，它跟页面底色（`page.bg`）几乎同色（浅色主题下
 *  `#f0f0f0` vs `#f5f5f5`）⇒ 占位块落在没有卡片壳的地方时那圈虚线**根本看不见**（用户
 *  2026-10-14 报的第二趟：「这样的底色就看不见边框」）。强调色同理不能取：它在设计器这一面是
 *  「选中 / 落点」的意思（`SELECT_ACCENT`），拿它画占位块，没选中时看着像选中了。 */
function SpacerGhost({ theme }: { theme: ReportTheme }) {
  const { t } = useTranslation()
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: `1px dashed ${theme.page.muted}`,
        borderRadius: CARD_RADIUS,
        color: theme.page.muted,
        fontSize: 12,
        lineHeight: 1.2,
        // 行高只有一格时（占位块的默认尺寸是 3 列 × 1 行）名字不能把格子撑破：
        // 壳那一层本来就 `overflow: hidden`，这里再收一道，免得量尺寸时多出几个像素。
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        userSelect: 'none',
      }}
    >
      {t('ai.report.design.palette.spacer')}
    </div>
  )
}

/** 一张可拖可选的卡片。与 `ReportLayoutEditor` 的 EditorCard 同一套（位移自己量的那套），
 *  多的只是「点一下选中」——dnd-kit 的 PointerSensor 有 6px 激活距离，纯点击不会开拖，onClick 照常。
 *  `frozen`（瀑布流里非当前页那几张）只摘掉拖拽与缩放角，点选照旧——点一下那一页就成了当前页。 */
/** 筛选器格子要的那几件（定义、选择、候选值、字段类型、改选择的回调）。
 *
 *  **为什么在这儿分支、不塞进 `Cell`**：`Cell`（`ReportCanvas.tsx`）是各渲染面共用的
 *  纯渲染原语，它只认「一份 comp + 一份取值」。筛选器的选择活在**文档级**的 `filters` 上、
 *  不在 comp 里，`Cell` 拿不到也管不着；把交互状态灌进去，等于让每个调用方也跟着背一份
 *  它用不到的东西。 */
/** **卡片长什么样**：壳（`ReportCard`）+ 卡片头 + 正文那一串分派 —— 网格里的卡与**拖动时的幽灵**
 *  共用这一份（2026-10-15）。各画一份的症状是「拎起来那张和放着那张差一截」（壳、头、正文
 *  任何一处改动都会只落在其中一边），而那种差没人会当成 bug 去查。
 *
 *  ⚠️ **拖拽的接线是可选的一档**（`grab`）：网格里的卡要 `useDraggable` 的 ref/listeners 与点选，
 *  幽灵**不能要** —— 幽灵再注册一个同 id 的 draggable 会让 dnd-kit 当场翻脸，而且它本来也不该
 *  吃事件（浮层自己就 `pointer-events: none`）。 */
function CardVisual({
  comp,
  layout,
  theme,
  cardStyle,
  headAlign,
  legendAlign,
  reportFmts,
  vars,
  state,
  row,
  filter,
  onColResize,
  onChartSplit,
  ring,
  grab,
}: {
  comp: ReportComponent
  layout: ReportLayout
  theme: ReportTheme
  cardStyle?: ReportCardStyle
  headAlign?: ReportAlign
  /** 🔴 图例水平对齐的**报表级**那一档（2026-10-16）——与 `headAlign` 同一条来路。 */
  legendAlign?: ReportAlign
  /** **数值列的报表级默认格式**（`report.numberFormats`，2026-10-16）—— 与上两位同一条来路：
   *  渲染前用 `formatsWithDefault` 落到这一件上（**定义不动**），四个面各落一次。 */
  reportFmts?: ReportNumberFormat[]
  vars: ReportTextVars
  state?: CompState
  row?: number
  filter?: CardFilterProps
  onColResize?: (name: string, w: number) => void
  /** 拖「图表 + 明细表」中间那条分界线（只有设计器给）。 */
  onChartSplit?: (split: number) => void
  /** 选中/无效那圈 `inset` 环（只有网格里那张要） */
  ring?: string
  /** 点选那一笔（只有网格里那张要）。**拖拽接线不在这里** —— 抓握区是整张卡，
   *  接在 `DesignerCard` 的外壳上（见那一处的注释）。 */
  grab?: { onClick: (e: ReactMouseEvent<HTMLElement>) => void }
}) {
  const viewComp = useMemo(
    // 报表级那档**数值格式**要在**进 `Cell` 之前**落到这一件上（`Cell` 是四个渲染面共用的
    // 纯渲染原语，它不认「报表级默认」这回事，只认手上这一件怎么写）——与 `headAlign`
    // 由 `CardHead` 那一路吃进去是同一条口径。没配 ⇒ `formatsWithDefault` 原样返回同一个对象。
    () => formatsWithDefault(comp.layout.h === layout.h ? comp : { ...comp, layout }, reportFmts),
    [comp, layout.h, reportFmts],
  )
  const body = comp.type === 'spacer' ? (
    /* 空白占位：**设计器这一面**画一圈虚线 + 名字（`SpacerGhost` 上面那段注释）。
       与筛选器同一处道理——`Cell` 是四个渲染面共用的纯渲染原语，只画「产物长什么样」，
       而这一圈虚线是**只有作者需要**的东西，所以由设计器这一层分派，不进 `Cell`。 */
    <SpacerGhost theme={theme} />
  ) : comp.type === 'filter' && filter ? (
    /* 这一排是**真 antd 控件**（设计器里就它还是真的，产物那份是自绘的），主题映射见
       `FilterTheme`——两个落点（筛选器格子、窗口标题栏）共用那一处。 */
    <FilterTheme theme={theme}>
      <ReportFilterBar
        filters={filter.filters}
        state={filter.state}
        options={filter.options}
        dimensionKinds={filter.dimensionKinds}
        align={filter.align}
        valign={filter.valign}
        theme={theme}
        onState={filter.onState}
      />
    </FilterTheme>
  ) : headSpecOf(viewComp) ? (
    /* 🔴 **卡片头**（通用键，每一型都认）：头在上、正文在下，头**占卡片内部的高**。
       ⚠️ 只有真有头才包这一层 —— 没有头的卡**一个字节都不变**（老定义零风险）。
       读数是四个面共用的 `headSpecOf`，画法见 `CardHead`。 */
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <CardHead comp={viewComp} theme={theme} headAlign={headAlign} />
      <div style={{ flex: 1, minHeight: 0 }}>
        <Cell comp={viewComp} state={state} theme={theme} vars={vars} onColResize={onColResize} onChartSplit={onChartSplit} row={row} legendAlign={legendAlign} />
      </div>
    </div>
  ) : (
    <Cell comp={viewComp} state={state} theme={theme} vars={vars} onColResize={onColResize} onChartSplit={onChartSplit} row={row} />
  )
  // 适应内容的卡片**填满整格**（格数已按内容+内边距算好），上下内边距与其他卡片一致；
  // 表格自己 `height:100%` 把取整多出来的几像素摊进行高（见 `ReportCanvas.TableCell`）。
  return (
    <ReportCard
      comp={comp}
      layout={layout}
      theme={theme}
      cardStyle={cardStyle}
      style={{
        position: 'relative',
        // 「适应内容」的卡片也走整格（`layout.h` 已按内容+内边距算好），上下内边距与别的卡一样；
        // 表格在 `TableCell` 里 `height:100%`，把取整多出来的几像素摊进行高。
        height: '100%',
        cursor: grab ? 'grab' : undefined,
        // 🔴 **没选中时这一位整条都别写**（2026-10-14 走查逮到：整份报表挑「投影」那一档，
        // 画布上一张卡都没有阴影）。`ReportCard` 里那句 `boxShadow: look.shadow ? … : undefined`
        // 在前、这坨 `...style` 在后，**写一个 `undefined` 等于把它算好的投影抹掉**——
        // 而「投影」这一档的全部意思就是那层阴影，于是它在设计器里恒等于「扁平」。
        // 选中时那圈 `inset` 环照旧压得住投影（这是有意的：环要说清「选的是哪一张」）。
        ...(ring ? { boxShadow: `inset 0 0 0 2px ${ring}` } : null),
      }}
    >
      {grab ? (
        <div onClick={grab.onClick} style={{ height: '100%' }}>
          {body}
        </div>
      ) : (
        <div style={{ height: '100%' }}>{body}</div>
      )}
    </ReportCard>
  )
}

interface CardFilterProps {
  /** **整份文档的 `filters`**（不是「本页能摆的那几条」）：格子一律画全部，
   *  被窗口标题栏列上的也在里面（见调用处那段注释）。空 ⟺ 文档里一条筛选器都没有。 */
  filters: readonly ReportFilter[]
  state: FilterState
  options: Record<string, FilterValue[]>
  dimensionKinds?: Record<string, DimensionKind>
  /** 这一格的摆放（缺省由 filterAlignOf / filterValignOf 补齐） */
  align: ReportAlign
  valign: ReportVAlign
  onState: (next: FilterState) => void
}

function DesignerCard({
  comp,
  layout,
  state,
  theme,
  vars,
  filter,
  dragging,
  invalid,
  frozen,
  selected,
  multi,
  errored,
  row,
  cardStyle,
  headAlign,
  legendAlign,
  reportFmts,
  onColResize,
  onChartSplit,
  onSelect,
}: {
  comp: ReportComponent
  layout: ReportLayout
  state?: CompState
  theme: ReportTheme
  /** **整份报表**那一档卡片样式（`report.cardStyle`，2026-10-13）。画布上的卡片必须长得与
   *  产物一样，否则作者挑完「圆角」在设计器里看不出任何变化——那是「这个开关没做」的观感。 */
  cardStyle?: ReportCardStyle
  /** **整份报表**那一档卡片头对齐默认（`report.headAlign`，2026-10-14）。与上一格同一条：
   *  画布上的卡片必须与产物长得一样，否则「统一设置」在编辑器里看不出任何变化。 */
  headAlign?: ReportAlign
  /** 🔴 **整份报表**那一档图例水平对齐（`report.legendAlign`，2026-10-16）：同一条理由 ——
   *  画布上的卡片必须与产物长得一样，「统一设置」在编辑器里才看得出变化。 */
  legendAlign?: ReportAlign
  /** 与 `CardVisual` 那一位同源（见它的注释）：往下递给是它画的那张卡。 */
  reportFmts?: ReportNumberFormat[]
  /** 文本块的插值上下文，调用方按页记忆好（见 `ReportDesigner` 里那张 `varsOf`） */
  vars: ReportTextVars
  filter?: CardFilterProps
  dragging: boolean
  invalid: boolean
  frozen: boolean
  /** **这一格所在那一层**的行距（含 gap）：只有图那一支读它（见 `Cell.row`） */
  row?: number
  /** **主选**那一张（右栏那块属性面板认的就是它，手柄也只长在它身上） */
  selected: boolean
  /** 多选里**除主选之外**的那几张：只有选中环，没有手柄——手柄是「改这张卡的大小」，
   *  一屏挂四副会让「正在改哪张」这件事反而看不清。 */
  multi: boolean
  errored: boolean
  /** 作者拖列宽（T6）：写出 `component.table.columns[列名].w`。**冻结的页不传**——
   *  那一页这时是不可编辑的（不是 live），能拖就等于绕过了「这张卡现在动不了」。 */
  onColResize?: (name: string, w: number) => void
  /** 拖「图表 + 明细表」中间那条分界线（改 `chartTable.split`）。 */
  onChartSplit?: (split: number) => void
  /** `additive` = Ctrl/⌘ 点（加进选择里 / 从选择里摘掉），普通点是「就选这一张」 */
  onSelect: (additive: boolean) => void
}) {
  // ⚠️ 同上：`frozen` 不再管拖拽（非当前页的卡也能直接抓）
  const move = useDraggable({ id: `move:${comp.id}`, data: { kind: 'move', compId: comp.id } })
  // 优先级：拖拽中撞位（红）> 校验不通过（红）> 选中（蓝）> 拖拽中（蓝）
  const ring = invalid || errored ? '#ff4d4f' : dragging || selected || multi ? SELECT_ACCENT : undefined

  return (
    // 栅格位置与 z 序都挂在这一层，ReportCard 退成纯内容壳：
    // 它自带 `overflow: hidden`（预览/分享也靠它裁内容），手柄要**骑到卡片外面去**就没法
    // 再长在它身上——贴边的方块会被裁掉一半，只剩个内缩在环里的小方块，环与方块之间那道缝
    // 就是「两层蓝」的来源。ReportCard 里那对 `gridColumn/gridRow` 在非栅格的父元素上是惰性的。
    //
    // 🔴 **抓握区＝整张卡**（2026-10-16）：接线挂在**这一层**（外壳），不是 `ReportCard` 里面
    // 那圈内容盒。里面那圈被 `ReportCard` 的 padding 往里收了 12px ⇒ 卡片最外那一圈（真机上
    // 量到的 12px 边框带）**不属于任何一个 draggable**，而在窗口里它落在**框那一层**的抓握区里
    // ⇒ 「按着卡片边儿一拖，整只窗口跟着走」（真机读数：按 c_9 左边缘 5px 处，浮层里拎起来的是
    // 1127×1188 的**框**）。挂到外壳上，卡片的每一点都属于这张卡（手柄自己 `stopPropagation`，
    // 不受影响）；窗口仍由**标题栏**与框内那圈 padding 拖得动。
    <div
      data-card={comp.id}
      ref={move.setNodeRef}
      {...move.listeners}
      onPointerDown={(e) => {
        // 拦住冒泡：窗口框那一层也挂着 `useDraggable`（整只框都是抓握区），而画布外层还挂着
        // 「点空白取消选中」。写法与 `PanelBox` / `ResizeHandle` 那两处逐字相同。
        e.stopPropagation()
        move.listeners?.onPointerDown?.(e)
      }}
      style={{
        position: 'relative',
        gridColumn: `${layout.x + 1} / span ${layout.w}`,
        gridRow: `${layout.y + 1} / span ${layout.h}`,
        // 拖动中的那张必须**压在所有卡片之上**：网格子元素是按 DOM 顺序画的，被拖的这张
        // 在数组里排在后面时会被邻居盖住，看着像「拖到了人家底下」。
        // ⚠️ 2026-10-15 起拖动中的那几张**不在网格里画了**（它们在幽灵浮层上，见 `CardGhostLayer`）
        // —— 这一句留给别的用法（比如同一次拖动里被推开的邻居）。
        zIndex: dragging ? 2 : undefined,
        // 抓握区＝整张卡（含最外那一圈 padding）⇒ 光标也跟着整张卡走
        cursor: 'grab',
      }}
    >
      {/* 卡片长什么样只有一份实现（`CardVisual`）：网格里这张与浮层上那张共用它，见那段注释。
          这里多给两样只有网格要的：选中/无效那圈环（`ring`）、以及点选（`grab`）。 */}
      <CardVisual
        comp={comp}
        layout={layout}
        theme={theme}
        cardStyle={cardStyle}
        headAlign={headAlign}
        legendAlign={legendAlign}
        reportFmts={reportFmts}
        vars={vars}
        state={state}
        row={row}
        filter={filter}
        onColResize={onColResize}
        onChartSplit={onChartSplit}
        ring={ring}
        grab={{
          onClick: (e) => {
            // 必须拦住冒泡：画布外层挂着「点空白取消选中」，它在冒泡链上后跑，后跑的赢——
            // 不拦就是「刚选中又被清掉」，表格/KPI/文本卡全都选不中（图表卡侥幸能选，
            // 只是因为 ECharts 的 canvas 自己吞了事件）。
            e.stopPropagation()
            onSelect(e.ctrlKey || e.metaKey)
          },
        }}
      />
      {/* 八颗手柄的落点按**卡片自己那个圆角**算（`cornerStyle` 把它们摆在弧上）——写死
          `CARD_RADIUS` 的话，「圆角」那一档下四角手柄会飘到卡片外面去。 */}
      {frozen || !selected
        ? null
        : RESIZE_CORNERS.map((corner) => (
            <ResizeHandle key={corner} compId={comp.id} corner={corner} radius={styleLookOf(cardStyle).radius} />
          ))}
    </div>
  )
}

/** 报表画布上那排 antd 控件（筛选器）要的主题。
 *
 *  antd 默认白底深字——画布切到深色主题时，就它一格还是白的。套一层跟着**报表主题**走的 antd
 *  主题：`algorithm` 只负责「浅/深」那一档基准，**颜色还得逐项映射过去**——只给 darkAlgorithm
 *  的话它给的是 antd 自己那套中性黑，压在报表的深蓝画布上像另一个主题。把容器底/边框/字色/
 *  主色四项对齐到 `theme.page` / `theme.ec.palette[0]` 才同进退。
 *
 *  **两个落点共用这一处**（2026-09-25，`panel.filters` 那一轮）：画布上的筛选器格子，与
 *  **窗口标题栏**上那一排。各写一份的话，同一排控件在框里框外会是两套深浅——那种漂移没有
 *  任何判据拦得住。右栏那两块面板属于应用外围，仍用应用自己那套，所以这层只包这两处。 */
function FilterTheme({ theme, children }: { theme: ReportTheme; children: ReactNode }) {
  return (
    <ConfigProvider
      theme={{
        algorithm: theme.dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        token: {
          colorBgContainer: theme.page.cardBg,
          colorBorder: theme.page.cardBorder,
          colorText: theme.page.text,
          colorTextPlaceholder: theme.page.muted,
          colorPrimary: theme.ec.palette[0],
          borderRadius: 6,
        },
      }}
    >
      {children}
    </ConfigProvider>
  )
}

/** 卡片（或窗口）边角上的缩放把手。**只画在选中的那张上**（调用处判 `selected`）——每张都画的话
 *  一屏四十多个标记，比选中环还抢眼，反而看不出正在改哪张。**八颗**各是一个 draggable，
 *  `data.corner` 一路带到 `resizeRect`——那边按名字里的字母决定被拖的是哪几条边、哪几条钉住
 *  （四角两条一起动，四边中点只动一个方向）。
 *  长相与落点取自 `SelectionChrome`（与 `.ick` 画布那八颗**同一份**，用户口径 2026-10-12）：
 *  实心、无描边——描边会和选中环凑成两道蓝线，而实心块读作环上的节点，同一条语言。
 *
 *  `compId` 对窗口就是那个窗口的 id：缩放窗口与缩放卡片**是同一条路**（`kind:'resize'`），
 *  差别只在 `onDragMove` 里查出来是窗口、于是多套一道下限钳制。 */
function ResizeHandle({
  compId,
  corner,
  radius = CARD_RADIUS,
  zi,
}: {
  compId: string
  corner: ResizeCorner
  /** 被挂那件东西的圆角（见 `cornerStyle`） */
  radius?: number
  /** 要压过谁就给个 z 序（窗口那八颗得压在子卡之上）。缺省不写。 */
  zi?: number
}) {
  const { setNodeRef, listeners } = useDraggable({ id: `resize:${corner}:${compId}`, data: { kind: 'resize', compId, corner } })
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      onPointerDown={(e) => {
        // 拦住冒泡：画布外层挂着「点空白取消选中」，手柄虽已不在卡片的移动拖拽节点里，
        // 这一下仍然不该被当成取消选中的那一下。
        e.stopPropagation()
        listeners?.onPointerDown?.(e)
      }}
      style={{ ...HANDLE_STYLE, ...cornerStyle(corner, radius, zi) }}
    />
  )
}
