import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useParams } from 'react-router-dom'
import { App, Button, Checkbox, ConfigProvider, Dropdown, Empty, Form, Input, Modal, Space, Tooltip, Tree, Typography } from 'antd'
import type { MenuProps, TreeDataNode, InputRef } from 'antd'
import {
  ArrowLeftOutlined,
  CalendarOutlined,
  CheckOutlined,
  DragOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  EyeOutlined,
  FileExcelOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  HomeOutlined,
  ImportOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MoreOutlined,
  PlusOutlined,
  RobotOutlined,
  SearchOutlined,
  SettingOutlined,
  SnippetsOutlined,
  UploadOutlined,
} from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import {
  ApiError,
  clearFileVersions,
  convertToSibling,
  createProjectGroup,
  deleteProject,
  deleteProjectFile,
  deleteProjectGroup,
  getProject,
  listProjectFiles,
  listProjects,
  moveProjectFile,
  moveProjectGroup,
  reorderSiblings,
  renameProject,
  renameProjectFile,
  renameProjectGroup,
  saveAiSelectedFileIds,
  uploadProjectFile,
  type AiSelectedFiles,
  type ProjectFileItem,
  type ProjectGroup,
  type ProjectRecord,
  type RunRecord,
} from '@gongweidazi/local-api'
import { isICanvasKind } from '@gongweidazi/shared'
import { FileKindIcon, fileKindLabel } from '../components/FileKindIcon'
import { FilePreviewPanel } from '../components/FilePreviewPanel'
import { AIEditorPanel } from '../components/AIEditorPanel'
import { IConfigPanel } from '../components/IConfigPanel'
import { HoverTips } from '../components/ReportPanelKit'
import { panelOverlayContainer } from '../lib/overlay-container'
import { useICanvasDoc } from '../lib/use-i-canvas-doc'
import { LogoLoading } from '../components/ui/LogoLoading'
import { Group, Panel, Separator, useDefaultLayout, useGroupRef } from 'react-resizable-panels'
import type { Layout } from 'react-resizable-panels'
import { downloadProjectFile, downloadProjectFileBatch } from '../lib/fileDownload'
import { buildFileTree, sortedChildren, type FileTreeNode } from '../lib/fileTree'
import { isAssistantSessionName } from '../lib/ai-session-name'
import { extname, stem } from '../lib/path'
// 报表产物索引（2026-10-09 随报表编辑器恢复）：fileId → 产出它的 run。
// 「设计报表」要回到 run（重渲染落在 `<shareDir>/<runId>/out/`），所以树上每一份产物先在这里
// 找到自己那个 run，才谈得上编辑。
// ⚠️ **`pairReportTreeArtifacts`（把三件套收成一行）这次没接**：它要改 `visibleFiles`，
//    而今天树上是三行并排显示的（`.json` / `.irt` / `.dataset`）。那是一条独立的 UI 变更，
//    等编辑器本身能用了再说——先别一次动两处。
import { indexReportRuns, loadReportRuns, type ReportRunIndex } from '../lib/report-actions'
import { pairReportTreeArtifacts } from '../lib/report-rows'
import { lazyUnlisten } from '../lib/tauri-listen'
import { writeFileDragPayload, filesFromSystemDrop, isSystemFileDrop } from '../lib/file-drag'
import { localMessage, normalizeError } from '../lib/error'

/** 「这份文件已经不在了」——**删除时不该当成错误**。
 *
 *  列表可能是上一拍的快照，而配对的隐藏 json 又常常先一步没了（删 html 会连带删它、
 *  分组递归删除也会）。一个 id 找不到就让整次删除失败，用户看到的是"删不掉"；
 *  更要紧的是 2026-10-02 那次：这个异常没人接，被全局 `unhandledrejection` 接住、
 *  **把整页换成了红字**。其余的错（磁盘/配额）照旧抛，让调用方报出来。 */
/** **(x, y) 这一点落在目录树的哪一行上** —— 返回节点 key（`f:` / `g:` / `ph:`），没落在树上返回 `''`。
 *
 *  为什么用坐标反查：rc-tree 的虚拟滚动**不往 DOM 上挂节点 key**，行里也读不到节点数据，
 *  落点只能靠"指针下面那一行"推。行上盖了 `data-sp-key`（见 `titleRender`）。
 *  ⚠️ **两级找**：`data-sp-key` 只包住标题那一段，行左边的**展开箭头和缩进**是它的兄弟节点，
 *  正好落在那儿（缩进是最容易顺手拖到的地方）`closest` 就落空了 —— 得先退到整行再取。 */
function keyAtPoint(x: number, y: number): string {
  const el = document.elementFromPoint(x, y)
  if (!el) return ''
  const direct = el.closest('[data-sp-key]')
  if (direct) return direct.getAttribute('data-sp-key') ?? ''
  const row = el.closest('.ant-tree-treenode')
  return row?.querySelector('[data-sp-key]')?.getAttribute('data-sp-key') ?? ''
}

function isMissingFileError(e: unknown): boolean {
  return (e as { code?: string } | null | undefined)?.code === 'FILE.NOT_FOUND'
}

function fmtSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

type ConvertTarget = 'csv' | 'tsv' | 'xlsx' | 'xlsm' | 'docx' | 'pptx' | 'doc' | 'xls' | 'ppt'

/** 文件可手动转换的目标格式。
 *  表格那一家：xlsx→csv/tsv/xlsm/xls；xlsm→csv/tsv/xlsx；csv→tsv/xlsx/xlsm；tsv→csv/xlsx/xlsm。
 *  legacy 那一家（97–2003 二进制）：旧→新走随包 LibreOffice；新→旧走本机 Office/WPS 的 COM。 */
function convertTargets(name: string): ConvertTarget[] {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  const map: Record<string, ConvertTarget[]> = {
    xlsx: ['csv', 'tsv', 'xlsm', 'xls'],
    xlsm: ['csv', 'tsv', 'xlsx'],
    csv: ['tsv', 'xlsx', 'xlsm'],
    tsv: ['csv', 'xlsx', 'xlsm'],
    // 旧格式 ↔ 带 X：**双向**（旧→新走随包引擎；新→旧走本机 Office/WPS——引擎矩阵不允许输出旧格式）
    doc: ['docx'],
    xls: ['xlsx'],
    ppt: ['pptx'],
    docx: ['doc'],
    pptx: ['ppt'],
  }
  return map[ext] ?? []
}

/** 转换菜单 label 键（project.convertToXlsm / convertToCsv / convertToTsv / convertToXlsx） */
const CONVERT_LABEL_KEY: Record<ConvertTarget, string> = {
  csv: 'convertToCsv',
  tsv: 'convertToTsv',
  xlsx: 'convertToXlsx',
  xlsm: 'convertToXlsm',
  docx: 'convertToDocx',
  pptx: 'convertToPptx',
  doc: 'convertToDoc',
  xls: 'convertToXls',
  ppt: 'convertToPpt',
}

function normalizeGroups(p: ProjectRecord): ProjectGroup[] {
  return p.groups ?? []
}

interface GroupNode {
  g: ProjectGroup
  children: GroupNode[]
}

/** 分组 → 树（根级在前；同级按 order 排序，无 order 按数组顺序；防脏数据成环） */
function buildTree(groups: ProjectGroup[]): GroupNode[] {
  const byId = new Map<string, GroupNode>()
  for (const g of groups) byId.set(g.id, { g, children: [] })
  const sortByOrder = (ns: GroupNode[]) =>
    ns.sort((a, b) => (a.g.order ?? Number.MAX_SAFE_INTEGER) - (b.g.order ?? Number.MAX_SAFE_INTEGER))
  const roots: GroupNode[] = []
  const visited = new Set<string>()
  const attach = (node: GroupNode) => {
    if (visited.has(node.g.id)) return
    visited.add(node.g.id)
    const parent = node.g.parentId ? byId.get(node.g.parentId) : undefined
    if (parent && parent.g.id !== node.g.id) {
      attach(parent)
      parent.children.push(node)
    } else {
      roots.push(node)
    }
  }
  for (const g of groups) attach(byId.get(g.id)!)
  sortByOrder(roots)
  for (const g of groups) sortByOrder(byId.get(g.id)!.children)
  return roots
}

/** g 是否为 maybeAncestorId 的后代（含自身）——用于禁止把分组拖进自身子树 */
function isStrictDescendant(g: ProjectGroup, maybeAncestorId: string, groups: ProjectGroup[]): boolean {
  const byId = new Map(groups.map((x) => [x.id, x]))
  let cur: ProjectGroup | undefined = g
  const seen = new Set<string>()
  while (cur && !seen.has(cur.id)) {
    if (cur.id === maybeAncestorId) return true
    seen.add(cur.id)
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return false
}

/** 移动弹窗 Tree 数据：分组树 → TreeDataNode；disabledSet 内的分组（移动分组时禁止目标=自身/子孙）不可选 */
function toTreeNode(n: GroupNode, disabledSet?: Set<string>): TreeDataNode {
  return {
    key: n.g.id,
    title: n.g.name,
    icon: <FolderOutlined style={{ color: '#86909c' }} />,
    disabled: disabledSet?.has(n.g.id) ?? false,
    children: n.children.map((c) => toTreeNode(c, disabledSet)),
  }
}


/** 由 Tree 节点 key 反解原始实体 */
function fromTreeKey(key: string, groups: ProjectGroup[], files: ProjectFileItem[]): { kind: 'file' | 'group'; id: string; parentId: string | undefined } {
  const [prefix, id] = key.split(':')
  if (prefix === 'f') {
    const f = files.find((x) => x.id === id)
    return { kind: 'file', id, parentId: f?.group || undefined }
  }
  const g = groups.find((x) => x.id === id)
  return { kind: 'group', id, parentId: g?.parentId || undefined }
}

/** 父级内子项列表（供拖拽排序）：复用 sortParentOf 域，返回该父级的直系项引用 */
function mixedSiblingsOf(
  parentId: string | undefined,
  groups: ProjectGroup[],
  files: ProjectFileItem[],
): { kind: 'file' | 'group'; id: string }[] {
  return sortedChildren(parentId, groups, files).map(({ kind, ref }) => ({ kind, id: ref.id }))
}


/** **分栏宽度取整**（用户口径 2026-10-09：「右侧所有面板…显示的宽度取整就行」）。
 *
 *  分栏是按**百分比**算的（`react-resizable-panels` 的 layout 就是「谁占百分之几」），
 *  1920 宽下右栏正好落在 **419.719px** 这种小数上：面板的边、里面的卡片与文字全跟着落在半像素上，
 *  屏幕上就是「有点糊、边上有 1px 的缝」。这里按容器的**像素宽**把每一格算成整数、再换算回百分比。
 *
 *  **最后一格吃差额**：几格各自取整之后，和未必正好等于容器宽 —— 差的那一两像素全记在最后一格
 *  （它右边就是窗口边，看不出来），于是总和严格等于容器宽，余数不会甩给谁。
 *
 *  ⚠️ **幂等**：取过整的再取一次还是那些数 —— 所以写回去触发的那一轮 `onLayoutChanged` 到此为止，
 *  不会来回抖（调用处另有一道「真变了才写」的闸）。 */
function snapLayoutToPixels(layout: Layout, width: number): Layout {
  const ids = Object.keys(layout)
  if (!ids.length || !(width > 0)) return layout
  const out: Layout = {}
  let used = 0
  ids.forEach((id, i) => {
    const last = i === ids.length - 1
    const px = last ? Math.max(0, Math.round(width) - used) : Math.max(0, Math.round((layout[id] / 100) * width))
    used += px
    out[id] = (px / width) * 100
  })
  return out
}

/** 盯住一条分栏，把它每一格的宽度**始终取整**（见 `snapLayoutToPixels` 那段口径）。
 *
 *  **为什么盯 DOM 而不是挂库的 `onLayoutChanged`**：那一版（先写的）真机没生效 ——
 *  拖完 `getLayout()` 给的是 `{content: 72.974, ai-editor: 27.026}` 这种数，说明回调**根本没被叫到**
 *  （而分栏确实动了、落库那份也没变）。盯 DOM 没有这层不确定性：拖完、窗口变了、面板折叠了，
 *  只要某一格宽度变了就整一次。
 *
 *  ⚠️ 取整只挪 **< 1px**，所以哪怕落在拖的过程中也看不出来（不会跟鼠标抢）；
 *  而它是**幂等**的，第二轮不会再改，不会来回抖。``when`` 是「这几条分栏重渲了吗」的信号：
 *  面板挂上来/撤下去时重挂一次观察者。 */
function useIntegerPanelWidth(groupId: string, groupRef: ReturnType<typeof useGroupRef>, when: unknown) {
  useEffect(() => {
    const el = document.getElementById(groupId)
    const handle = groupRef.current
    if (!el || !handle) return
    let raf = 0
    const snap = () => {
      raf = 0
      const width = el.getBoundingClientRect().width
      const layout = handle.getLayout()
      const ids = Object.keys(layout)
      if (!(width > 0) || !ids.length) return
      const snapped = snapLayoutToPixels(layout, width)
      if (ids.some((k) => Math.abs(snapped[k] - layout[k]) > 0.001)) handle.setLayout(snapped)
    }
    const ob = new ResizeObserver(() => {
      if (!raf) raf = requestAnimationFrame(snap)
    })
    ob.observe(el)
    for (const child of Array.from(el.children)) ob.observe(child)
    snap()
    return () => {
      if (raf) cancelAnimationFrame(raf)
      ob.disconnect()
    }
    // `when` 是刻意的依赖：分栏的**内容**换了（面板显/隐）就得重挂观察者，而它不是一个值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, when])
}

/** 目录树里那一格名字（**文件行与文件夹行共用**）：**只在真被省略号截了的时候**才给一句 tips
 *  （用户口径 2026-10-09：「左侧目录树 tooltips 判断是否需要显示，当前没有超出都提示了，使用主色系」）。
 *
 *  🔴 **文件夹行也走它**（用户口径 2026-10-09：「左侧目录树中文件夹类型要和文件类型一样的，只在被裁的
 *  时候才能出 tooltips」）：从前文件夹那格是无条件的 `<Tooltip title={g.name}>`，名字放得下也弹一句，
 *  于是同一棵树里两种行两种脾气——文件行要截了才弹、文件夹行划过就弹。判据本来就与「是文件还是文件夹」
 *  无关（只问这一格宽度够不够），所以这里只有一个实现，两行各自调用。
 *
 *  `.file-tree-name` 本来就是 `overflow: hidden + text-overflow: ellipsis`，
 *  所以「截没截」量得出来：`scrollWidth > clientWidth`。判据就按它来 —— 名字放得下时划过什么都不弹，
 *  放不下才弹一句完整名。
 *
 *  **两条触发**：名字换了之后量一次；这一格自己的宽度变了（拖分栏、拉窗口）由 `ResizeObserver` 再量
 *  —— 「截没截」是**宽度**的函数，只在渲染后量一次的话，用户把文件栏拖窄就再也没有提示了。
 *
 *  颜色走 **antd 的缺省**（用户口径 2026-10-09 当天先要「主色系」、随后又改口「左侧刚刚的
 *  tooltip 颜色恢复默认」）：不传 `color` 就是它那条深灰底 + 白字，与别处的 tips 一致。 */
function TreeFileName({ name }: { name: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const check = () => setClipped(el.scrollWidth > el.clientWidth + 1)
    check()
    const ob = new ResizeObserver(check)
    ob.observe(el)
    return () => ob.disconnect()
  }, [name])
  return (
    <Tooltip title={clipped ? name : undefined}>
      <span ref={ref} className="file-tree-name">
        {name}
      </span>
    </Tooltip>
  )
}

/** 菜单项图标：统一补上「图标 ↔ 文案」之间的间距。
 *
 *  ⚠️ 这一段本该由 antd 给（它的菜单项样式里图标自带 `margin-inline-end`）。但这个版本的
 *  rc-menu 把 `icon` 当**兄弟节点直接渲染**、不套它自己那个 `.ant-dropdown-menu-item-icon` 壳
 *  ——实测菜单项的直接子元素就是「图标 span + `.ant-dropdown-menu-title-content`」，
 *  于是那条规则没地方落，图标与文案贴在一起（用户口径 2026-10-07：「文案和图标要有间距」）。
 *  所以两处都自己补：文件夹那枚、`FileKindIcon` 那三枚。
 *
 *  8px 取的是 antd 菜单里图标间距的同一个值——这里只是把那件本该它做的事补上，不是另立一套刻度。 */
function MenuIcon({ children }: { children: React.ReactNode }) {
  return <span style={{ display: 'inline-flex', marginInlineEnd: 8 }}>{children}</span>
}

/** **工作区**：中间那张卡（画布 / 各种预览）+ 右栏（画布配置面板 / AI 面板）。
 *
 *  🔴 **单独拆出这一层只为一件事**：画布文档的编辑态（`useICanvasDoc`）住在这里，
 *  **不住在 `ProjectPage` 上**。从前它挂在页面顶层 ⇒ 「在页眉页脚里打一个字」＝模型变了
 *  ⇒ **整个 `ProjectPage` 重渲染** —— 左边那棵目录树（19~几十行，每行一个 Tooltip +
 *  复选框 + 云图标 + 下拉）、顶部那条栏……全跟着重画一遍，而它们跟这一个字毫无关系。
 *  真机量出来的（dev 构建）：**每次按键 365ms，其中页眉页脚那套算术只占 0.5ms** ——
 *  时间全花在「白重画」上（对照：单是重画那棵树就要 209ms）。拆完之后同一套动作 **93ms**。
 *
 *  ⚠️ **AI 面板是当 `children` 传进来的**，不在这里 import 出来渲染：
 *  父组件那一次渲染造出来的元素**引用不变**，本组件因自己的 state 重渲染时
 *  （模型一变、拖分隔条…），React 直接跳过 `children` 这棵子树。
 *  ⚠️ 目录树同理，而且更彻底 —— 它在 `ProjectPage` 里，**压根不是这一层的子孙**。
 *  当前打开的是画布文件时右栏换岗成 `IConfigPanel`，AI 面板本来就不挂载；这条约定是给
 *  「右栏是 AI 面板」那种情形与以后留的：别把与模型无关的东西渲染进这一层。
 *
 *  ⚠️ 别把 `ProjectPage` 的其他 state 顺手挪进来：这一层里的每一次重渲染都跟着模型走，
 *  放进来一件跟模型无关的东西，就是让它陪着画。 */
function CanvasWorkbench({
  projectId,
  openedFile,
  openFiles,
  activeFileId,
  visibleFiles,
  groups,
  showTree,
  showPreview,
  showAI,
  innerGroupRef,
  aiLayout,
  onAiLayoutChanged,
  aiDragging,
  setAiDragging,
  canvasReload,
  companionReload,
  onConverted,
  onOpenFile,
  onFilesChanged,
  onClosePreview,
  reportRuns,
  designToken,
  onReportRunChanged,
  onDesigningChange,
  reportDesigning,
  reportPanelEl,
  setReportPanelEl,
  children,
}: {
  projectId: string
  /** 当前打开的那份 i 族文件（不是画布文件时右栏还是 AI 面板） */
  openedFile: ProjectFileItem | undefined
  openFiles: ProjectFileItem[]
  activeFileId: string | null
  visibleFiles: ProjectFileItem[]
  groups: ProjectGroup[]
  showTree: boolean
  showPreview: boolean
  showAI: boolean
  innerGroupRef: ReturnType<typeof useGroupRef>
  aiLayout: Layout | undefined
  /** 与 `useDefaultLayout` 给的那一个同型（它带 meta 参数，别自己简化成一个参数） */
  onAiLayoutChanged: ReturnType<typeof useDefaultLayout>['onLayoutChanged']
  aiDragging: boolean
  setAiDragging: React.Dispatch<React.SetStateAction<boolean>>
  /** 画布被整份重写之后 +1：预览区据此重读盘上的字节 */
  canvasReload: number
  /** 伴生窗就地改了当前打开的这份文件之后 +1：预览区同样要重读 */
  companionReload: number
  onConverted: () => void
  onOpenFile: (file: ProjectFileItem) => void
  onFilesChanged: () => void
  onClosePreview: () => void
  /** 报表产物索引（fileId → 产出它的 run）与进设计器的令牌，见 `ProjectPage` 里那两处注释 */
  reportRuns: ReportRunIndex
  designToken: number
  onReportRunChanged: (run: RunRecord) => void
  /** **报表设计器开着**：右栏换岗（AI 面板 → 报表配置面板），用户口径 2026-10-09「画布/面板要与 ick 一样」 */
  reportDesigning: boolean
  /** 右栏那个**挂点**（设计器把配置面板 portal 进来）与它的设置器 */
  reportPanelEl: HTMLDivElement | null
  setReportPanelEl: (el: HTMLDivElement | null) => void
  /** 设计器开着 → 右边那张主 AI 面板收起来（见 `ProjectPage` 那一段） */
  onDesigningChange: (designing: boolean) => void
  /** 右栏那份 AI 面板（**当 children 传**，见文件头那条） */
  children: React.ReactNode
}) {
  const { t } = useTranslation()
  /** 画布文档的**编辑态**（模型/历史/选中/模式/存盘）。
   *  ⚠️ hook 必须**无条件**调（React 的规矩），所以「当前打开的不是画布文件」时传 null，
   *  它整支空转 —— 见 `useICanvasDoc` 的注释。 */
  const canvasEdit = useICanvasDoc(projectId, openedFile && isICanvasKind(openedFile.kind) ? openedFile : null, canvasReload)

  /** 主工作区内容：文件预览 / 空态（AI 面板打开时作为分栏左栏渲染） */
  const contentNode = (() => {
    const activeFile = openFiles.find((f) => f.id === activeFileId)
    if (!activeFile) {
      return (
        <div className="preview-empty">
          <img src="/logo.png" className="preview-empty-logo" alt="" draggable={false} />
          <span className="preview-empty-hint">{t('project.empty.previewHint', { defaultValue: '从左侧选择文件预览' })}</span>

          {/* **说明写在这块空页上**（用户口径 2026-10-04：「把说明移到预览区没有预览文件的页面中」）。
              这是整页**最空的地方**，也正是新用户发愣时盯着的地方——放在这里才叫直观。
              ⚠️ 四条口径都是用户逐轮定的，别丢：
                ① 每行第一个词必须是**界面上那个原字**（「添加文件」「粘贴数据」「拖过去」）——
                   同一个东西在两个界面里叫法不一致，用户照着找就找不着；
                   ⚠️ **「加入对话」那一行 2026-10-17 撤了**（用户：「加入对话功能已经删除了」）：
                   树行 ⋯ 菜单里那条 2026-10-08 就删了，这张说明卡跟着删——留着就是教用户
                   去找一个不存在的菜单项；
                ② 方位按**这块空页的视角**说（右边是 AI 面板、左边是目录树）；
                ③ **"电脑里的文件拖拽加入左侧目录树"排在前面**（用户口径 2026-10-04：先把它挪到
                   上面、再改的标题）——先有文件、再挑要处理的，这个顺序才是读得通的；
                ④ 那两件事结果不同（一个进项目、一个进 AI 列表），所以**各是各的一段、各有各的标题**，
                   并在一起会让人以为"拖进目录树＝加进了 AI 文件列表"。
              两段的标题都是**一行**（用户口径：「不要两行」）；第二段说「…的几种方法」——
              这里**故意不写数字**（用户口径 2026-10-04：「四种改成几种」）：写死个数就得
              跟着条数改，早晚对不上。 */}
          {/* 第一段：文件先进项目 */}
          <div className="add-ways">
            <div className="add-ways-title">
              <span>{t('project.empty.addProjTitle', { defaultValue: '电脑里的文件拖拽加入左侧目录树' })}</span>
            </div>
            <div className="add-way-col">
              <div className="add-way-row">
                {/* 图标换掉（用户口径：「拖入电脑文件换个图片和标题，当前很有歧义」）：
                    原来那个 `CloudUploadOutlined` 是**云朵 + 上箭头**，读起来像"上传到云"，
                    和旁边那个云备份徽标撞脸；换成"从外面进来"的箭头（Import）。
                    标题也从「拖进来」改成「拖到目录树上」—— 原来那句没说**往哪儿**拖，
                    和下面那栏里的"拖过去"（拖进 AI 面板）分不清。 */}
                <ImportOutlined className="add-way-ico" />
                <span className="add-way-text">
                  <span className="add-way-name">{t('project.empty.addProjName', { defaultValue: '拖到目录树上' })}</span>
                  <span className="add-way-desc">
                    {t('project.empty.addProjDesc', {
                      defaultValue: '从资源管理器拖过来；落在某个文件夹上就进那个文件夹',
                    })}
                  </span>
                </span>
              </div>
            </div>
          </div>

          {/* 第二段：再把项目里的文件加进 AI 面板的文件列表 */}
          <div className="add-ways">
            <div className="add-ways-title">
              <span>{t('project.empty.addTitle', { defaultValue: '添加文件到 AI 面板文件列表的几种方法' })}</span>
            </div>
            {/* 🔴 **两栏改成一张卡**（2026-10-17：「加入对话」没了之后左边那栏只剩一条，
                两栏等高撑开就是一整片留白）。三条方法同住一张卡，与上面那张「拖到目录树上」
                同一个皮（`add-way-col` 不带栏头的那一档）。方位不再靠栏头说：段标题已经写明
                「到 AI 面板文件列表」，三条都是围绕那一栏的动作。 */}
            <div className="add-way-col">
              <div className="add-way-row">
                <DragOutlined className="add-way-ico" />
                <span className="add-way-text">
                  <span className="add-way-name">{t('project.empty.addDrag', { defaultValue: '拖过去' })}</span>
                  <span className="add-way-desc">
                    {t('project.empty.addDragDesc', {
                      // ⚠️ 这句**跟着语言包**（键已存在），改这里只影响「键缺失时」——
                      //    要换文案得走 seed + 容器卷那套同步（见 `i18n-runtime-sync`）
                      defaultValue: '拖到文件列表上，文件夹连子级一起加',
                    })}
                  </span>
                </span>
              </div>
              <div className="add-way-row">
                <PlusOutlined className="add-way-ico" />
                <span className="add-way-text">
                  <span className="add-way-name">{t('project.empty.addPick', { defaultValue: '添加文件' })}</span>
                  <span className="add-way-desc">{t('project.empty.addPickDesc', { defaultValue: '从项目里挑文件加进来' })}</span>
                </span>
              </div>
              <div className="add-way-row">
                <SnippetsOutlined className="add-way-ico" />
                <span className="add-way-text">
                  <span className="add-way-name">{t('project.empty.addPaste', { defaultValue: '粘贴数据' })}</span>
                  <span className="add-way-desc">
                    {t('project.empty.addPasteDesc', { defaultValue: '表格数据直接贴进去' })}
                  </span>
                </span>
              </div>
            </div>
          </div>
        </div>
      )
    }
    return (
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <FilePreviewPanel
          projectId={projectId!}
          file={activeFile}
          onClose={onClosePreview}
          reloadToken={canvasReload + companionReload}
          canvasEdit={canvasEdit}
          reportRun={reportRuns.get(activeFile.id)}
          designToken={designToken}
          onReportRunChanged={onReportRunChanged}
          onDesigningChange={onDesigningChange}
          reportPanelEl={reportPanelEl}
          /* 右栏那张 AI 小卡片要的：清单给**树里看得见的那一份**，与 AI 面板同一个来源 */
          projectFiles={visibleFiles}
          projectGroups={groups}
          onFilesChanged={onFilesChanged}
          onOpenFile={onOpenFile}
        />
      </div>
    )
  })()

  /* 这一条分栏的每一格宽度**取整**（用户口径 2026-10-09：「右侧所有面板…显示的宽度取整就行」；
     见 `useIntegerPanelWidth`/`snapLayoutToPixels`）。依赖里那串是「面板显/隐」的信号：
     换了内容就重挂一次观察者。 */
  useIntegerPanelWidth('ai-editor-split', innerGroupRef, `${showPreview}-${showAI}-${showTree}-${openedFile?.id ?? ''}-${reportDesigning}`)

  return (
    <Group
      id="ai-editor-split"
      groupRef={innerGroupRef}
      defaultLayout={aiLayout}
      onLayoutChanged={onAiLayoutChanged}
      className={aiDragging ? 'panel-dragging' : undefined}
      style={{ flex: 1, minHeight: 0, minWidth: 0 }}
    >
      <Panel
        id="content"
        /* **中间那一格是唯一让位的**（用户 2026-10-17）：左右两栏固定像素，窗口/邻栏变化
           只该动它。原下限 480 太高——在 1283 宽的窗口里，左栏只拖 82px 就会把右栏挤瘦；
           300 是「中间预览仍可用」的下限，也正好让 1024（窗口最小宽）能容下
           300（文件栏）+ 420（右栏）+ 300（预览）+ 两条缝。 */
        minSize={showPreview ? 300 : 0}
        // 预览卡片侧边距已归 0（间距由相邻面板卡片 margin 承担）：
        // 邻面板隐藏时由本面板 padding 补 12px，避免并列时边距叠加成双倍
        style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, padding: `0 ${showAI ? 0 : 12}px 0 ${showTree ? 0 : 12}px`, background: '#e9edf4' }}
      >
        {showPreview ? (
          <div className="preview-card">{contentNode}</div>
        ) : !showAI ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Empty description={t('project.empty.hiddenPanels')} />
          </div>
        ) : null}
      </Panel>
      {showPreview && showAI && (
        <Separator
          className="split-resize-handle"
          onPointerDown={() => setAiDragging(true)}
          onPointerUp={() => setAiDragging(false)}
          onPointerCancel={() => setAiDragging(false)}
        />
      )}
      <Panel
        id="ai-editor"
        /* **最小宽度 420**（用户口径 2026-10-09：「限的最小宽度」）。原来是 320 —— 拖到那儿
           右栏只剩三百出头：报表那一栏的三列磁贴每格不到 100px，中文里长一点的名字全被省略号收掉
           （换语言更糟），AI 面板那张卡也窄得放不下一句话。420 是「三列磁贴每格仍放得下最长那个
           名字」的下限；再窄就该改列数，而不是让用户拖进一个看着就坏了的宽度。 */
        minSize={showAI ? 420 : 0}
        defaultSize={680}
        // **拖左边那条分隔条 / 整窗缩放时，右栏保持像素宽度**（用户 2026-10-17：「左右两个
        // 面板宽度分别拖动调整的时候，不应该影响另外一个，应该只调整中间预览区的大小」）。
        // 不写这一条就是 `preserve-relative-size`：左边一拖、工作区变窄，右栏跟着按百分比缩，
        // 看起来就像「拖左边把右边也拖了」。预览区那一格保持默认的相对行为，吃掉剩下的宽度。
        groupResizeBehavior="preserve-pixel-size"
        // 仅预览区可见时限制 AI 最大宽度；预览区隐藏时去掉上限让其铺满剩余宽度
        maxSize={showPreview ? 960 : undefined}
        // 右侧恒 12px；左侧视左邻而定：预览开着→12、预览关了但文件栏开着→0（间距由文件卡承担）、仅剩 AI→12
        style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: '#e9edf4', paddingRight: 12, paddingLeft: showPreview ? 12 : showTree ? 0 : 12 }}
      >
        {/* 🔴 **这一列里的悬停提示一律走 tips，而且只在没显示全时才出**（用户口径 2026-10-09：
            「把右侧面板中 tooltip 都要改成被裁时才弹了，去掉所有的 title」）。
            从前这层只包在设计器「数据」那一档里（`ReportDesigner` 自己那只 `HoverTips`），
            于是右栏另外两块（iCook 的配置面板、AI 面板）上仍是**浏览器的**灰框 ——
            antd 给「下拉的选中项」「分段标签」自动挂的那枚 `title`，说的正是屏幕上已经看得见的
            那个值（「预览」「A3」「分页」…），悬停弹一下只是把同一句话再说一遍。
            现在整列包一层：两侧面板**一个原生 `title` 都不留**，tips 的判据见 `shouldTip`。
            ⚠️ `display: contents`：这一层**不生成盒子**，孩子仍是这一格直接的 flex 项
            （右栏那些宽度与行高都是量出来的，多一层就多一处要重量）。 */}
        <HoverTips style={{ display: 'contents' }}>
        {/* 右栏这一列开的弹层一律挂进**右栏那一族的容器**（`panelOverlayContainer`）：只有挂在那儿，
            上面那层 `HoverTips` 才够得着它们 —— 弹层挂 body 是躲这一列那串 `overflow: hidden` 去了
            （见 `lib/overlay-container.ts`）。⚠️ 这一层**不生成盒子**，只换一处 context：
            右栏那些宽度与行高都是量出来的，一个字不动。 */}
        <ConfigProvider getPopupContainer={panelOverlayContainer}>
        {/* 选文件的候选给**树里看得见的那一份**（`visibleFiles`），不是 `project.files`：
            报表那两件套（定义 `.json` / 物化数据 `.dataset`）在树里本来就不单独成行，
            选择器照原样列出来就是凭空多出几行谁也认不出的文件——而这个框问的是
            「要处理哪些文件」，答案只能是他在树里看见过的那些。 */}
        {reportDesigning ? (
          /* **设计报表时右栏换岗**（用户口径 2026-10-09「画布/面板要与 ick 一样」）：AI 面板让位给
             这份报表的配置面板 —— 与下一支 IConfigPanel 是同一条规矩（同一个位置换内容）。
             ⚠️ 面板本体**不在这里**：它的状态长在设计器里（4000 多行），从这里再长一份就是第二份
             真源。所以这里只留一个**挂点**，设计器把那段 createPortal 进来。 */
          <div ref={setReportPanelEl} style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex' }} />
        ) : openedFile && isICanvasKind(openedFile.kind) ? (
          /* 画布文档打开时，右栏**换岗**：AI 面板让位给这份文件的配置面板。
             两件事共用一栏是用户口径（「AI 面板换成配置面板，左侧预览区就是画布」），
             所以不是并排两个面板，是同一个位置换内容。 */
          <IConfigPanel
            projectId={projectId!}
            file={openedFile}
            projectFiles={visibleFiles}
            projectGroups={groups}
            onConverted={onConverted}
            onFilesChanged={onFilesChanged}
            onOpenFile={onOpenFile}
            canvasEdit={canvasEdit}
          />
        ) : children}
        </ConfigProvider>
        </HoverTips>
      </Panel>
    </Group>
  )
}

export function ProjectPage() {
  const { message, modal } = App.useApp()
  const { t } = useTranslation()
  const { projectId } = useParams<{ projectId: string }>()
  const navigate = useNavigate()
  const [project, setProject] = useState<ProjectRecord | null>(null)
  const [groups, setGroups] = useState<ProjectGroup[]>([])
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set())
  // 已渲染过的分组 id 集：refreshProject 只自动展开「新出现」的分组，避免运行失败等触发的
  // 整树刷新把用户已折叠的分组全部重新展开
  const knownGroupIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    knownGroupIdsRef.current = new Set(groups.map((g) => g.id))
  }, [groups])
  const [loading, setLoading] = useState(true)
  const [keyword, setKeyword] = useState('')
  // 分页状态：外部化项目 files 超阈值只留计数，首屏分页拉取后滚动到底自动加载更多
  const [fileTotal, setFileTotal] = useState(0)
  const [fileOffset, setFileOffset] = useState(0)
  // 防重入守卫（避免闭包值滞后导致重复加载）
  const loadingMoreRef = useRef(false)
  // 已选文件：按 AI 会话隔离存库，切换会话/刷新/重开面板都能恢复各自勾选。
  // 当前会话的已选 id 集；会话切换时由 onSessionChange 恢复，变更时防抖写库
  const [selectedFileIds, setSelectedFileIds] = useState<Set<string>>(new Set())
  // AI 面板处理文件 id（文件 tab 弹窗选择，与左侧树勾选解耦；按会话存库为 processIds）
  const [aiProcessIds, setAiProcessIds] = useState<Set<string>>(new Set())
  // 模板文件 id（目标格式参考，0-1 个）
  const [selectedTemplateIds, setSelectedTemplateIds] = useState<Set<string>>(new Set())
  // 显式勾选的文件夹（仅前端本地态，不存库）：区分「勾了文件夹」与「勾了文件」，
  // 底部删除时文件夹走递归删除（连带子文件），文件逐个删
  const [selectedGroupIds, setSelectedGroupIds] = useState<Set<string>>(new Set())
  // 当前已恢复完成的会话 id（null=尚未打开过 AI 面板）
  const selectedSessionRef = useRef<string | null>(null)
  // 待落库的防抖保存（切换会话时先把旧会话的勾选刷掉，避免 400ms 内切换丢数据）
  const pendingSaveRef = useRef<{ sid: string; files: AiSelectedFiles } | null>(null)
  // project 最新引用（handleSessionChange 保持稳定用，避免触发 drawer 会话重载）
  const projectRef = useRef(project)
  useEffect(() => {
    projectRef.current = project
  }, [project])

  /** AI 会话切换：恢复该会话上次勾选的输入文件（只保留仍存在的），并先刷掉旧会话的待存勾选 */
  const handleSessionChange = useCallback(
    (sessionId: string, stored: AiSelectedFiles) => {
      if (!projectId) return
      const pending = pendingSaveRef.current
      if (pending && pending.sid !== sessionId) {
        void saveAiSelectedFileIds(projectId, pending.sid, pending.files).catch(() => {})
      }
      pendingSaveRef.current = null
      selectedSessionRef.current = sessionId
      const alive = new Set((projectRef.current?.files ?? []).map((f) => f.id))
      const processIds = stored.processIds.filter((id) => alive.has(id))
      const templateIds = stored.templateIds.filter((id) => alive.has(id)).slice(0, 1)
      setAiProcessIds(new Set(processIds))
      setSelectedTemplateIds(new Set(templateIds))
    },
    [projectId],
  )
  const [uploading, setUploading] = useState(false)
  /** AI 面板与表格分栏布局持久化（react-resizable-panels 自动存 localStorage，重开恢复上次宽度） */
  const { defaultLayout: aiLayout, onLayoutChanged: onAiLayoutChanged } = useDefaultLayout({
    id: 'ai-editor-layout',
    onlySaveAfterUserInteractions: true,
  })
  /** 左文件栏与主工作区分栏布局持久化（react-resizable-panels 自动存 localStorage，重开恢复上次宽度） */
  const { defaultLayout: fileLayout, onLayoutChanged: onFileLayoutChanged } = useDefaultLayout({
    id: 'project-split',
    onlySaveAfterUserInteractions: true,
  })
  /** 拖拽分栏中：给面板区域内 iframe 设 pointer-events:none，避免预览 iframe 吞鼠标事件导致拖拽中断 */
  const [aiDragging, setAiDragging] = useState(false)
  const [fileDragging, setFileDragging] = useState(false)
  // 兜底复位：pointerup 落在任意位置（含 iframe 上）都结束拖拽态，防止 .panel-dragging 卡死
  useEffect(() => {
    if (!aiDragging && !fileDragging) return
    const end = () => {
      setAiDragging(false)
      setFileDragging(false)
    }
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    return () => {
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
    }
  }, [aiDragging, fileDragging])
  /** 三区显示/隐藏（目录树 / 预览区 / AI）：隐藏折叠为 0 宽度，flex-grow 过渡动画 */
  const [showTree, setShowTree] = useState(true)
  const [showPreview, setShowPreview] = useState(true)
  const [showAI, setShowAI] = useState(true)
  /** 折叠前记住的展开布局，重新显示时恢复原宽度 */
  const outerOpenLayoutRef = useRef<Layout | null>(null)
  const innerOpenLayoutRef = useRef<Layout | null>(null)
  const outerGroupRef = useGroupRef()
  const innerGroupRef = useGroupRef()
  /* 外层那条分栏（文件栏 | 工作区）的每一格宽度也取整：右栏的**左沿**由它决定，
     只整内层的话右栏自己宽是整数、起点还落在小数上，一样有半像素的糊。
     依赖给 `project`：那两条分栏是项目加载出来之后才挂上的。 */
  useIntegerPanelWidth('project-split', outerGroupRef, project)
  // 目录树折叠/展开：隐藏时把当前布局存为展开布局、折叠到 0；显示时恢复。
  // setLayout 延迟一帧执行：Panel 的 minSize 约束随 prop 变更的刷新可能晚于父组件 effect，
  // 立即 setLayout 会按旧 minSize 钳制，导致折叠只能到最小宽度而不到 0。
  /** **报表设计器开着**（预览面板报上来的）：这一刻右栏**换内容** ——
   *  AI 面板让位给这份报表的配置面板。iCook 是同一栏换内容
   *  （`isICanvasKind` 那一支：`IConfigPanel` 顶掉 `AIEditorPanel`）；报表这个配置面板的状态
   *  长在设计器里（4000 多行），搬不进这一栏，所以宿主在这里留一个**挂点**、
   *  设计器把它那段 `createPortal` 进来 —— 位置/宽度/拖拽全走这一栏。
   *  用户口径 2026-10-09：「画布/面板要与 ick 一样」。 */
  const [reportDesigning, setReportDesigning] = useState(false)
  /** 右栏那个挂点的 DOM（设计器 portal 的目标）。用**回调 ref**：挂点是在 `reportDesigning`
   *  变真之后才渲染的，回调 ref 一挂上就 setState，设计器那边于是会再渲一次并找到它。 */
  const [reportPanelEl, setReportPanelEl] = useState<HTMLDivElement | null>(null)

  useEffect(() => {
    const g = outerGroupRef.current
    if (!g) return
    const current = g.getLayout()
    if (Object.keys(current).length === 0) return
    const timer = setTimeout(() => {
      const cur = g.getLayout()
      if (Object.keys(cur).length === 0) return
      if (showTree) {
        const restore = outerOpenLayoutRef.current
        outerOpenLayoutRef.current = null
        g.setLayout(restore ?? cur)
      } else {
        outerOpenLayoutRef.current = cur
        g.setLayout({ 'file-panel': 0, 'work-panel': 100 })
      }
    }, 0)
    return () => clearTimeout(timer)
  }, [showTree])
  // 预览区 / AI 折叠展开：隐藏方折叠到 0，可见方铺满剩余宽度

  useEffect(() => {
    const g = innerGroupRef.current
    if (!g) return
    const current = g.getLayout()
    if (Object.keys(current).length === 0) return
    const timer = setTimeout(() => {
      const cur = g.getLayout()
      if (Object.keys(cur).length === 0) return
      if (showPreview && showAI) {
        const restore = innerOpenLayoutRef.current
        innerOpenLayoutRef.current = null
        g.setLayout(restore ?? cur)
      } else {
        if (innerOpenLayoutRef.current == null) innerOpenLayoutRef.current = cur
        // AI 隐藏：预览铺满（两者都隐藏时 content 渲染空态）；仅预览隐藏：AI 铺满
        if (!showAI) g.setLayout({ content: 100, 'ai-editor': 0 })
        else g.setLayout({ content: 0, 'ai-editor': 100 })
      }
    }, 0)
    return () => clearTimeout(timer)
  }, [showPreview, showAI])
  const [openFiles, setOpenFiles] = useState<ProjectFileItem[]>([])
  const [activeFileId, setActiveFileId] = useState<string | null>(null)
  /** 左侧树高亮节点 key（受控 selectedKeys；打开文件时高亮，与鼠标点击一致） */
  const [treeSelectedKey, setTreeSelectedKey] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const pendingGroupId = useRef<string>('')
  const treeRef = useRef<React.ElementRef<typeof Tree>>(null)
  // antd Tree 虚拟滚动视口高度（面板内可用高度）
  const [panelHeight, setPanelHeight] = useState(400)
  const fileListRef = useRef<HTMLDivElement | null>(null)
  const [movePicker, setMovePicker] = useState<
    | { kind: 'file'; files: ProjectFileItem[] }
    | { kind: 'group'; group: ProjectGroup }
    | null
  >(null)
  const [moveTarget, setMoveTarget] = useState<string | null>(null)
  /** 移动弹窗目标树展开集（key=分组 id，无 g: 前缀）；默认只展开根级分组 */
  const [moveExpanded, setMoveExpanded] = useState<Set<string>>(new Set())

  /** 分组子树索引：groupId → 含自身与所有子孙的 Set（一次构建，O(1) 查询） */
  const subtreeMap = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const g of groups) {
      const set = new Set<string>([g.id])
      let changed = true
      while (changed) {
        changed = false
        for (const c of groups) {
          if (c.parentId && set.has(c.parentId) && !set.has(c.id)) {
            set.add(c.id)
            changed = true
          }
        }
      }
      map.set(g.id, set)
    }
    return map
  }, [groups])


  /** 树、计数、选中一律看这份（`visibleFiles` 在下面定义：它要把报表三件套里那两件滤掉）。 */

  /** 当前预览区里打开的那份文件（顶层一份）。
   *  内容区那个同名局部变量是同一件事，但它生在 IIFE 里、出不来；而右侧面板要按它决定
   *  「显示 AI 面板还是画布配置面板」。两处各算一次会漂：改一处忘另一处，症状是
   *  「画布开着、右边却是 AI 面板」，谁也不报错。 */
  const openedFile = useMemo(() => openFiles.find((f) => f.id === activeFileId), [openFiles, activeFileId])

  /** i 族画布被「开始转换」整份重写后，靠它让预览区重读盘上的字节（文件 id/名字都没变） */
  const [canvasReload, setCanvasReload] = useState(0)
  /** 伴生窗就地改了当前预览的这份文件后 +1：预览区同样要重读 */
  const [companionReload, setCompanionReload] = useState(0)

  /** **报表产物索引**：fileId → 产出它的 run（2026-10-09 随报表编辑器恢复）。
   *  树上「设计报表」这一项要有它才出得来——三件套里的定义 `.json` 与物化数据 `.dataset`
   *  都不自带族信息，是 run 的 `reportPath` + `outputFiles` 把它们认成一份产物的。 */
  const [reportRuns, setReportRuns] = useState<ReportRunIndex>(() => new Map())
  /** 递增 = 让预览面板进报表设计器。用计数器不用布尔：连续点两次「设计报表」也要能重新进入。 */
  const [designToken, setDesignToken] = useState(0)

  /** 建产物索引（打开项目时一次）。索引建不起来只是没有「设计报表」入口，
   *  不该影响项目页其它功能，所以失败静默。 */
  useEffect(() => {
    if (!projectId) return
    let alive = true
    loadReportRuns(projectId)
      .then((idx) => { if (alive) setReportRuns(idx) })
      .catch(() => undefined)
    return () => { alive = false }
  }, [projectId])

  /** **三件套收成一行**（用户口径 2026-10-09：「左侧目录树中不要显示关联的 json 文件」）：
   *  定义 `.json` 与物化数据 `.dataset` 在树里都不单独成行 —— 它们都不自带族信息，
   *  是 run 的 `reportPath` + `outputFiles` 把它们与快照认成**同一份产物**的
   *  （`artifactRefOf` 那一套的分工）。
   *  树里那一行是**快照**（`.irt`）—— 人看见的、双击打开的就是它。
   *  ⚠️ 收进来的那两份仍**在项目里**（预览、导出、AI 都按 fileId 找得到），只是不单独成行了。 */
  const reportPairing = useMemo(() => pairReportTreeArtifacts(project?.files ?? [], reportRuns), [project, reportRuns])
  const visibleFiles = useMemo(
    () => (project?.files ?? []).filter((f) => !reportPairing.hiddenIds.has(f.id)),
    [project, reportPairing],
  )
  /** 文件按 groupId 索引（一次构建，O(1) 查询分组直系文件） */
  const filesByGroup = useMemo(() => {
    const map = new Map<string, ProjectFileItem[]>()
    for (const f of visibleFiles) {
      if (!f.group) continue
      const list = map.get(f.group)
      if (list) list.push(f)
      else map.set(f.group, [f])
    }
    return map
  }, [visibleFiles])

  /** 某个文件夹（含子分组）里的**可见文件** id。
   *
   *  文件夹没法直接进 AI 面板（那边只收文件），所以"把文件夹加进对话"＝**把里面这些文件加进去**；
   *  口径与删除一致：只算看得见的（藏起来的行不算）。 */
  const fileIdsUnderGroup = useCallback(
    (groupId: string): string[] => {
      const ids: string[] = [];
      const seen = new Set<string>();
      const walk = (gid: string): void => {
        if (seen.has(gid)) return;
        seen.add(gid);
        for (const f of filesByGroup.get(gid) ?? []) ids.push(f.id);
        for (const g of groups) if ((g.parentId ?? undefined) === gid) walk(g.id);
      };
      walk(groupId);
      return ids;
    },
    [filesByGroup, groups],
  );

  /** 同上，但**含**树里藏起来的定义 json：成对删除/恢复要够得到它们 */
  const allFilesByGroup = useMemo(() => {
    const map = new Map<string, ProjectFileItem[]>()
    for (const f of project?.files ?? []) {
      if (!f.group) continue
      const list = map.get(f.group)
      if (list) list.push(f)
      else map.set(f.group, [f])
    }
    return map
  }, [project])

  /** 分组子树内的文件（用索引，避免 O(groups×files) 全扫） */
  const subtreeFilesOf = (byGroup: Map<string, ProjectFileItem[]>, g: ProjectGroup): ProjectFileItem[] => {
    const ids = subtreeMap.get(g.id)
    if (!ids) return []
    const out: ProjectFileItem[] = []
    for (const id of ids) {
      const list = byGroup.get(id)
      if (list) out.push(...list)
    }
    return out
  }

  /** 子树内**可见**文件：计数/勾选/整组上传都用它，跟眼睛看到的一致 */
  const filesInSubtreeIdx = (g: ProjectGroup): ProjectFileItem[] => subtreeFilesOf(filesByGroup, g)

  /** 子树内**全部**文件（含藏起来的定义 json）：分组递归删除后的版本清理要靠它 */
  const allFilesInSubtreeIdx = (g: ProjectGroup): ProjectFileItem[] => subtreeFilesOf(allFilesByGroup, g)

  /** 分组子树文件总数（用索引） */
  const countTotalIdx = (g: ProjectGroup): number => {
    const ids = subtreeMap.get(g.id)
    if (!ids) return 0
    let n = 0
    for (const id of ids) n += filesByGroup.get(id)?.length ?? 0
    return n
  }

  /** 空文件夹 id（子树内无任何文件）：其勾选态没有文件可依托，只能显式记录进 selectedGroupIds，
   *  故底部全选/删除都要单独带上它们。搜索时树里不显示空文件夹（buildFileTree 会裁掉），
   *  不计入——全选只作用于当前可见项。 */
  const emptyGroupIds = keyword ? [] : groups.filter((g) => countTotalIdx(g) === 0).map((g) => g.id)

  /** 目录树里**不显示**的分组：画布底部那张小卡片留下的空文件夹。
   *
   *  用户口径 2026-10-08：「目录树也不要显示小面板相关的内容」。它从哪来：一轮 AI 会话
   *  会**按会话名**在项目里建一个产出分组（「<文件名> · 画布助手」），而这一步从前在**开跑时**
   *  就做了 —— 小卡片每开一份画布聊一句，树上就多一个空文件夹（根因已在 `agent-runner` 的
   *  `ensureGroup` 那侧改成"真要落文件才建"，这里再兜一层**显示**）。
   *
   *  ⚠️ **只藏空的**：里面真有产出文件的话，藏起来就是"文件凭空消失"（那比多一个文件夹糟得多）。
   *  ⚠️ 只作用在**树**这一处渲染：`groups` 原件一个字不动 —— 选中、拖拽、移动弹窗、删除
   *     照旧看全量，免得"树上没有、别处却能选中"这种两套账。 */
  const hiddenAssistantGroups = useMemo(() => {
    const suffix = t('icanvas.ai.sessionName', { defaultValue: '{{name}} · 画布助手' })
    // 报表小窗那几条也算（2026-10-17）：判据与主面板**同一份**，见 `ai-session-name` 那一段
    const reportSuffix = t('ai.report.design.aiSession', { defaultValue: '报表助手' })
    return new Set(
      groups
        .filter((g) => isAssistantSessionName(g.name, suffix, reportSuffix))
        .filter((g) => {
          const ids = subtreeMap.get(g.id)
          if (!ids) return true
          for (const id of ids) if ((filesByGroup.get(id)?.length ?? 0) > 0) return false
          return true
        })
        .map((g) => g.id),
    )
  }, [groups, subtreeMap, filesByGroup, t])
  const treeGroups = useMemo(
    () => (hiddenAssistantGroups.size ? groups.filter((g) => !hiddenAssistantGroups.has(g.id)) : groups),
    [groups, hiddenAssistantGroups],
  )

  /** 重新拉取项目并同步渲染态（拖拽/移动后保持归属与 order 新鲜） */
  const refreshProject = useCallback(async () => {
    if (!projectId) return
    const p = await getProject(projectId)
    // 外部化项目 getProject 只回 fileCount（files 空）：全量补拉。
    // 全局分页会漏组（新文件挤占其他组旧文件），全量才能让所有组都有文件。
    // 元数据仅 ~1MB/3000 文件，可接受；fileTotal=total 标记已加载完
    if (p.files.length === 0 && p.fileCount && p.fileCount > 0) {
      try {
        const { files: all, total } = await listProjectFiles(projectId, { offset: 0, limit: 100000 })
        setProject((prev) => (prev ? { ...p, files: all } : p))
        setFileTotal(total)
        setFileOffset(total)
      } catch {
        // 补拉失败保持旧快照
        setProject((prev) => (prev ? { ...p, files: prev.files } : p))
      }
    } else {
      setProject(p)
    }
    const gs = normalizeGroups(p)
    setGroups(gs)
    // 保持现有展开状态（拖拽/移动后不重排）；仅把新出现的分组并入展开集，
    // 已存在的分组维持原折叠/展开状态（失败/回滚触发的刷新不再全树展开）
    const prevKnown = knownGroupIdsRef.current
    const freshKeys = gs.filter((g) => !prevKnown.has(g.id)).map((g) => `g:${g.id}`)
    if (freshKeys.length > 0) {
      setExpandedKeys((keys) => new Set([...keys, ...freshKeys]))
    }
  }, [projectId])

  /** AI 产出增量并入文件树（run 完成时调用）：轻量拉一次项目拿权威 groups（外部化项目 files 为空数组，
   *  不会触发全量分页重拉），产出文件按 id 去重并入本地 files，避免整树重载。 */
  const mergeRunOutputs = useCallback(
    (run: RunRecord) => {
      const outs = run.outputFiles ?? []
      if (outs.length === 0 || !projectId) return
      // 顶部存储配额胶囊即时刷新（不用等 30s 轮询）
      window.dispatchEvent(new Event('storage-usage-updated'))
      const newGroupIds = new Set(outs.map((f) => f.group).filter((g): g is string => !!g))
      getProject(projectId)
        .then((p) => {
          const gs = normalizeGroups(p)
          setGroups(gs)
          setProject((prev) => {
            if (!prev) return { ...p, files: outs }
            const known = new Set(prev.files.map((f) => f.id))
            const files = [...prev.files, ...outs.filter((f) => !known.has(f.id))]
            return { ...prev, groups: p.groups ?? prev.groups ?? [], files, fileCount: p.fileCount ?? prev.fileCount }
          })
          setExpandedKeys((keys) => new Set([...keys, ...[...newGroupIds].map((g) => `g:${g}`)]))
        })
        .catch(() => {
          // 网络失败回退整树刷新，保证树最终正确
          refreshProject()
        })
    },
    [projectId, refreshProject],
  )

  // 伴生 AI 窗新增 .xlsm 平级文件 → 刷新项目文件树（跨窗口事件）
  useEffect(() => {
    if (!projectId) return
    return lazyUnlisten(() =>
      import('@tauri-apps/api/event').then(({ listen }) =>
        listen('project-files-changed', (e) => {
          if (e.payload === projectId) refreshProject()
        }),
      ),
    )
  }, [projectId, refreshProject])

  // 伴生窗**就地改动了当前打开的文件**（删工作表等）→ 让预览区重读盘上的字节；
  // 同时刷新文件树（大小/时间变了）。路径不匹配（改的是别的文件）只刷树。
  useEffect(() => {
    if (!projectId) return
    return lazyUnlisten(() =>
      import('@tauri-apps/api/event').then(({ listen }) =>
        listen<{ path?: string; projectId?: string }>('companion-file-changed', (e) => {
          const p = e.payload
          if (!p || p.projectId !== projectId) return
          if (openedFile?.path && p.path && p.path.toLowerCase() === openedFile.path.toLowerCase()) {
            setCompanionReload((n) => n + 1)
          }
          refreshProject()
        }),
      ),
    )
  }, [projectId, openedFile?.path, refreshProject])

  // ===== antd Tree 拖拽：统一「先移动归属、再排序」 =====
  // 所有落点都走 applyMixedReorder（跨父时先 move 再 reorder），避免 rc-tree 把
  // 「拖到某子项上方」判定成 inside 时只触发移动不动顺序。
  // dropToGap=false = 拖入分组内部 → 移入该组并排到末尾；
  // dropToGap=true = 拖到间隙 → 先移到目标父级，再排到锚点前/后。
  const handleTreeDrop = useCallback(
    async (info: { dragNode: { key: React.Key }; node: { key: React.Key; pos: string }; dropPosition: number; dropToGap: boolean }) => {
      if (!projectId) return
      const dragged = fromTreeKey(String(info.dragNode.key), groups, project!.files)
      const target = fromTreeKey(String(info.node.key), groups, project!.files)
      try {
        if (!info.dropToGap) {
          // 拖入分组内部：仅分组有意义（文件不可作为移入目标）
          if (target.kind !== 'group') return
          // 拖进自身子树禁止
          if (dragged.kind === 'group' && isStrictDescendant(groups.find((g) => g.id === target.id)!, dragged.id, groups)) return
          // 移入该分组并排到顶部：rc-tree 把「拖到目标组第一个子项上方」归类为 inside，
          // 用户期望排到该组最前；统一按「移到目标组顶部」处理。
          const firstChild = mixedSiblingsOf(target.id, groups, project!.files)[0]
          if (firstChild) {
            await applyMixedReorder(target.id, dragged.id, firstChild, 'before', { groupId: target.id })
          } else {
            await applyMixedReorder(target.id, dragged.id, null, 'end', { groupId: target.id })
          }
          message.success(t('project.move.success'))
          // applyMixedReorder 已本地乐观更新，无需整树刷新
          return
        }
        // 同级/跨级排序：相对落点 -1=插到目标前，否则插到目标后
        const posArr = info.node.pos.split('-')
        const relativeDrop = info.dropPosition - Number(posArr[posArr.length - 1])
        const parentId = target.parentId
        const anchor: { kind: 'file' | 'group'; id: string } = { kind: target.kind, id: target.id }
        // 跨父排序：先把拖拽项移到目标父级，再排序
        const draggedParent = dragged.kind === 'file'
          ? dragged.parentId
          : (groups.find((g) => g.id === dragged.id)?.parentId ?? undefined)
        const moveTo = draggedParent === parentId ? null : { groupId: parentId }
        await applyMixedReorder(parentId, dragged.id, anchor, relativeDrop === -1 ? 'before' : 'after', moveTo)
        // applyMixedReorder 已本地乐观更新，无需整树刷新
      } catch (e) {
        message.error(t('project.move.failed', { msg: (e as Error).message }))
      }
    },
    [projectId, groups, project, refreshProject],
  )

  const load = useCallback(() => {
    if (!projectId) return
    getProject(projectId)
      .then(async (p) => {
        // 外部化：项目 files 可能被后端瘦身（超阈值只留 fileCount），需分页补拉。
        // 一次全量拉取（树按分组组织，全局分页会让新文件挤占其他组的旧文件，导致部分组无文件）。
        // 元数据仅 ~1MB/3000 文件，全量加载可接受；fileTotal=total 标记已加载完，滚动不再追加
        let files = p.files
        if (p.files.length === 0 && p.fileCount && p.fileCount > 0) {
          try {
            const { files: page, total } = await listProjectFiles(projectId, { offset: 0, limit: 100000 })
            files = page
            p.files = page
            setFileTotal(total)
            setFileOffset(total)
          } catch {
            // 分页拉取失败时保持空（树显示空，搜索可继续用分页）
          }
        }
        setProject({ ...p, files })
        const gs = normalizeGroups(p)
        setGroups(gs)
        // 默认全部折叠（首次加载空展开集；用户手动展开/一键展开后保持）
        setExpandedKeys((keys) => (keys.size > 0 ? keys : new Set()))
        // 清理已删除文件的选中态（会话切换恢复时也会过滤；这里兜底同步）
        const alive = new Set(files.map((f) => f.id))
        // 已打开标签用最新文件对象（快照缓存可能已更新）
        setOpenFiles((prev) =>
          prev
            .map((f) => files.find((x) => x.id === f.id) ?? f)
            .filter((f) => alive.has(f.id)),
        )
      })
      .catch(() => message.error(t('project.loadFailed')))
      .finally(() => {
        setLoading(false)
      })
  }, [projectId])

  // ⚠️ 2026-10-01 第 5 期三族删除：这里原来有一个 `useEffect` 建"报表产物索引"
  //    （`loadReportRuns`，导出与修订都要回到产出它的那个 run）。三族导出链路随第 5 期删掉之后，
  //    树里不再有需要索引的产物，这个 effect 一并删了。

  /** 项目改名：受控弹窗（与列表页一致，查重内联红字；不走 modal.confirm+throw，避免未处理 rejection 触发全局整页报错） */
  const [renameOpen, setRenameOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [renameForm] = Form.useForm()
  /** 改名查重池：打开弹窗时拉取一次全部项目；查重排除自身 */
  const [renameDupPool, setRenameDupPool] = useState<ProjectRecord[]>([])

  /** 滚动到底部且未加载完 → 追加拉取下一页（虚拟滚动容器 onScroll） */
  const loadMoreFiles = useCallback(async () => {
    if (!projectId || loadingMoreRef.current || fileOffset >= fileTotal) return
    loadingMoreRef.current = true
    try {
      const { files: page } = await listProjectFiles(projectId, { offset: fileOffset, limit: 500, sort: 'latest' })
      if (page.length === 0) return
      setProject((prev) => {
        if (!prev) return prev
        // 按 id 去重合并（refresh 后可能已有部分新文件）
        const seen = new Set(prev.files.map((f) => f.id))
        const fresh = [...prev.files, ...page.filter((f) => !seen.has(f.id))]
        return { ...prev, files: fresh }
      })
      setFileOffset((off) => off + page.length)
    } catch {
      // 静默失败：下次滚动再试
    } finally {
      loadingMoreRef.current = false
    }
  }, [projectId, fileOffset, fileTotal])

  const handleFileScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const el = e.currentTarget
      // 距底 < 100px 视为到底；loadingMoreRef 防重入
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 100) void loadMoreFiles()
    },
    [loadMoreFiles],
  )

  useEffect(() => {
    load()  }, [load])

  // 搜索时全部分组展开，保证命中文件可见
  useEffect(() => {
    if (keyword.trim() === '') return
    setExpandedKeys(new Set(groups.map((g) => `g:${g.id}`)))
  }, [keyword, groups])

  // 测量文件面板可用高度，供 antd Tree 虚拟滚动
  useEffect(() => {
    const el = fileListRef.current
    if (!el) return
    const measure = () => setPanelHeight(el.clientHeight)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [project])

  // 已选文件变更 → 防抖写库（当前会话尚未恢复完成前不写，避免覆盖已存值）
  useEffect(() => {
    const sid = selectedSessionRef.current
    if (!projectId || !sid) return
    const files: AiSelectedFiles = {
      processIds: [...aiProcessIds],
      sampleIds: [],
      templateIds: [...selectedTemplateIds].slice(0, 1),
    }
    pendingSaveRef.current = { sid, files }
    const t = setTimeout(() => {
      pendingSaveRef.current = null
      void saveAiSelectedFileIds(projectId, sid, files).catch(() => {
        // 静默失败：下次变更再试
      })
    }, 400)
    return () => clearTimeout(t)
  }, [projectId, aiProcessIds, selectedTemplateIds])
  const filteredFiles = useMemo(() => {
    if (!project) return []
    const kw = keyword.toLowerCase()
    return visibleFiles.filter((f) => !kw || f.name.toLowerCase().includes(kw))
  }, [visibleFiles, keyword])

  /** 底部全选态（受搜索过滤影响）：可见文件 + 空文件夹都计入，供全选复选框驱动 */
  const visibleSelectedCount = filteredFiles.filter((f) => selectedFileIds.has(f.id)).length
  const visibleEmptySelectedCount = emptyGroupIds.filter((id) => selectedGroupIds.has(id)).length
  const visibleTotal = filteredFiles.length + emptyGroupIds.length
  const visibleSelectedTotal = visibleSelectedCount + visibleEmptySelectedCount
  const allVisibleSelected = visibleTotal > 0 && visibleSelectedTotal === visibleTotal
  const someVisibleSelected = visibleSelectedTotal > 0 && !allVisibleSelected

  const toggleFile = (fileId: string) => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev)
      if (next.has(fileId)) next.delete(fileId)
      else next.add(fileId)
      return next
    })
  }

  /** 切换分组子树内全部文件的选中（整组全选 / 取消全选） */
  const handleToggleGroup = (g: ProjectGroup) => {
    const subtreeIds = filesInSubtreeIdx(g).map((f) => f.id)
    // 空文件夹：无文件可勾选，直接切换文件夹选中态（供底部删除）
    if (subtreeIds.length === 0) {
      setSelectedGroupIds((prev) => {
        const next = new Set(prev)
        if (next.has(g.id)) next.delete(g.id)
        else next.add(g.id)
        return next
      })
      return
    }
    // 基于当前勾选状态计算：整组全选则取消（并移除文件夹勾选），否则全选（并勾上文件夹）
    const allSelected = subtreeIds.every((id) => selectedFileIds.has(id))
    setSelectedFileIds((prev) => {
      const next = new Set(prev)
      for (const id of subtreeIds) {
        if (allSelected) next.delete(id)
        else next.add(id)
      }
      return next
    })
    // 记录显式勾选的文件夹：整组取消则移除，整组选中则加入
    setSelectedGroupIds((prev) => {
      const next = new Set(prev)
      if (allSelected) next.delete(g.id)
      else next.add(g.id)
      return next
    })
  }

  /** 全选/取消全选当前可见项（受搜索过滤影响）。
   *  空文件夹必须一并勾选/取消：非空文件夹的勾选态由「子树文件全选」自动推出，空文件夹没有文件
   *  可依托 → 只勾文件的话，全选后删除会把文件删净却留下一堆空文件夹。 */
  const handleSelectAll = () => {
    const select = !allVisibleSelected
    const visibleIds = filteredFiles.map((f) => f.id)
    setSelectedFileIds((prev) => {
      const next = new Set(prev)
      for (const id of visibleIds) {
        if (select) next.add(id)
        else next.delete(id)
      }
      return next
    })
    setSelectedGroupIds((prev) => {
      const next = new Set(prev)
      for (const id of emptyGroupIds) {
        if (select) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  /** 上传文件到指定分组（默认分组 / 某个分组） */
  /** **一次选多个文件的上传**。
   *
   *  🔴 **逐个上传、逐个记账**（用户口径 2026-10-09：「只要一个失败其它的就会失败了」）：
   *  原来整个循环套在**一个** `try` 里 —— 第一个抛出去，后面的**连试都不试**：选十个、第三个
   *  撞上同名（`PROJECT.DUP_FILE`），后面七个白选，而屏幕上只有「上传失败: 该位置已存在同名文件」
   *  一句，看不出另外七个根本没传。现在每个文件自己 try/catch：成功的照样进树，失败的攒起来
   *  一起报（名字 + 原因）。
   *
   *  ⚠️ **配额那条广播仍在**（单文件超大时给顶部胶囊标红），只是挪进了每个文件自己的 catch ——
   *  它本来就是**逐文件**的事。 */
  const handleUpload = async (files: File[] | null, groupId: string) => {
    if (!files || files.length === 0 || !projectId) return
    const list = Array.from(files)
    setUploading(true)
    const uploaded: ProjectFileItem[] = []
    const failed: { name: string; msg: string }[] = []
    for (const file of list) {
      try {
        const res = await uploadProjectFile(projectId, file, groupId || undefined)
        uploaded.push(res.file)
      } catch (e) {
        if (e instanceof ApiError && e.code === 'QUOTA.SINGLE_FILE_TOO_LARGE') window.dispatchEvent(new Event('storage-single-file-over'))
        failed.push({ name: file.name, msg: (e as Error).message })
      }
    }
    const targetName = groupId ? groups.find((g) => g.id === groupId)?.name ?? '' : t('project.rootDirectory')
    if (uploaded.length) {
      // 本地追加（新文件带后端 order/group 真实值），树即时显示，不整树刷新
      setProject((prev) => (prev ? { ...prev, files: [...prev.files, ...uploaded] } : prev))
      // 顶部存储配额胶囊即时刷新（不用等 30s 轮询）
      window.dispatchEvent(new Event('storage-usage-updated'))
    }
    if (!failed.length) {
      message.success(t('project.upload.success', { count: uploaded.length, target: targetName }))
    } else {
      /* **只说个数**（用户口径 2026-10-09：「这个提示太长了，只需提示成功几个，失败几个就行」）。
         从前这里还把前三个失败文件的名字与原因列出来 —— 一次撞八个名时那是一条小作文，
         而「哪个没传上去」在树里一眼就看得出来（没出现的那几个）。 */
      message.error({
        duration: 6,
        content: t('project.upload.partial', { ok: uploaded.length, fail: failed.length, target: targetName }),
      })
    }
    setUploading(false)
  }

  const triggerFileInput = (groupId: string) => {
    pendingGroupId.current = groupId
    fileInputRef.current?.click()
  }

  const handleCreateGroup = (parentId?: string) => {
    if (!projectId) return
    const parent = parentId ? groups.find((g) => g.id === parentId) : undefined
    // ref 精确取当前弹窗输入值（避免 querySelector 误取其它弹窗的 Input，如系统设置里的数据路径）
    const nameRef = React.createRef<InputRef>()
    modal.confirm({
      title: parent ? t('project.group.createChildTitle', { name: parent.name }) : t('project.group.create'),
      content: <Input ref={nameRef} placeholder={t('project.group.namePlaceholder')} autoFocus />,
      onOk: () => {
        const input = nameRef.current?.input?.value?.trim()
        if (!input) {
          message.warning(t('project.group.nameRequired'))
          return Promise.reject()
        }
        return createProjectGroup(projectId, input, parentId)
          .then((p) => {
            message.success(t('project.group.created'))
            // 只把后端新增的分组追加进本地 groups（按 id 去重），不做整体替换——
            // 整体替换会让后端数组顺序覆盖本地，整棵树重排像重载。
            // 外部化项目 p.files 为空数组，绝不能覆盖本地已全量拉取的 files
            const gs = normalizeGroups(p)
            setGroups((prev) => {
              const fresh = gs.filter((g) => !prev.some((x) => x.id === g.id))
              if (fresh.length > 0) {
                setExpandedKeys((keys) => new Set([...keys, ...fresh.map((g) => `g:${g.id}`)]))
                setProject((sp) => (sp ? { ...sp, groups: [...(sp.groups ?? []), ...fresh] } : sp))
              }
              return [...prev, ...fresh]
            })
          })
          .catch((e) => {
            message.error(t('project.group.createFailed', { msg: (e as Error).message }))
            throw e
          })
      },
    })
  }

  const handleRenameGroup = (group: ProjectGroup) => {
    if (!projectId) return
    const nameRef = React.createRef<InputRef>()
    modal.confirm({
      title: t('project.group.renameTitle'),
      content: <Input ref={nameRef} placeholder={t('project.group.namePlaceholder')} defaultValue={group.name} autoFocus />,
      onOk: () => {
        const name = nameRef.current?.input?.value?.trim()
        if (!name) {
          message.warning(t('project.group.nameRequired'))
          return Promise.reject()
        }
        return renameProjectGroup(projectId, group.id, name)
          .then((p) => {
            message.success(t('project.group.renamed'))
            // 只更新本地目标分组的名字，不做整体替换（避免整棵树重排）
            const gs = normalizeGroups(p)
            const renamed = gs.find((g) => g.id === group.id)
            if (renamed) {
              setGroups((prev) => prev.map((x) => (x.id === renamed.id ? renamed : x)))
              setProject((sp) => (sp ? { ...sp, groups: (sp.groups ?? []).map((x) => (x.id === renamed.id ? renamed : x)) } : sp))
            }
          })
          .catch((e) => {
            message.error(t('project.renameFailed', { msg: (e as Error).message }))
            throw e
          })
      },
    })
  }

  /** 文件改名。**扩展名固定**（`addonAfter` 里显示、不给改）：文件类型由它推出来，换了扩展名
   *  这份文件在树里仍是旧类型，而界面上看不出哪里不对。
   *
   *  报表产物改名不止一行：同组的三件套（定义 / 快照 / 物化数据）与定义里那句 `report.name`
   *  一起走，run 上的 `reportPath`/`outputFiles`/`reportArtifacts` 也跟着改写——这些都在
   *  `ProjectsService.renameFile` 里，这里只负责问名字与就地更新界面。 */
  const handleRenameFile = (f: ProjectFileItem) => {
    if (!projectId) return
    const ext = extname(f.name)
    const nameRef = React.createRef<InputRef>()
    modal.confirm({
      title: t('project.file.renameTitle'),
      content: (
        <Input
          ref={nameRef}
          addonAfter={ext}
          defaultValue={stem(f.name)}
          placeholder={t('project.file.namePlaceholder')}
          autoFocus
        />
      ),
      onOk: () => {
        const base = nameRef.current?.input?.value?.trim()
        if (!base) {
          message.warning(t('project.file.nameRequired'))
          return Promise.reject()
        }
        const next = `${base}${ext}`
        if (next === f.name) return Promise.resolve()
        return renameProjectFile(projectId, f.id, next)
          .then((p) => {
            message.success(t('project.file.renamed'))
            // 就地换掉被改过名的那几份（可能连三件套一起），不整树重拉
            const byId = new Map((p.files ?? []).map((x) => [x.id, x]))
            setProject((sp) => (sp ? { ...sp, files: (sp.files ?? []).map((x) => byId.get(x.id) ?? x) } : sp))
          })
          .catch((e) => {
            message.error(normalizeError(e).message)
            throw e
          })
      },
    })
  }

  const handleDeleteGroup = (group: ProjectGroup) => {
    if (!projectId) return
    modal.confirm({
      title: t('project.group.deleteTitle', { name: group.name }),
      content: t('project.group.deleteContent'),
      okText: t('project.delete'),
      okType: 'danger',
      onOk: async () => {
        try {
          const res = await deleteProjectGroup(projectId, group.id)
          // 清理被删文件的历史版本（磁盘 + 元数据）
          for (const f of filesInSubtreeIdx(group)) void clearFileVersions(projectId, f.id).catch(() => {})
          setExpandedKeys((keys) => {
            const next = new Set(keys)
            next.delete(group.id)
            return next
          })
          message.success(
            res.groupsRemoved > 1
              ? t('project.deleteFoldersSuccess', { groups: res.groupsRemoved, files: res.filesRemoved })
              : t('project.deleteFolderSuccess', { files: res.filesRemoved }),
          )
          // 本地移除该组及其全部子组 + 组内文件，树即时反映；不整树刷新
          const removedGroupIds = new Set(
            (() => {
              const ids = new Set<string>([group.id])
              const stack = [group.id]
              while (stack.length) {
                const gid = stack.pop()!
                for (const g of groups) {
                  if ((g.parentId ?? undefined) === gid && !ids.has(g.id)) {
                    ids.add(g.id)
                    stack.push(g.id)
                  }
                }
              }
              return [...ids]
            })(),
          )
          setGroups((prev) => prev.filter((g) => !removedGroupIds.has(g.id)))
          setProject((prev) =>
            prev ? { ...prev, files: prev.files.filter((f) => !removedGroupIds.has(f.group ?? '')) } : prev,
          )
        } catch (e) {
          message.error(t('project.deleteFailed', { msg: (e as Error).message }))
        }
      },
    })
  }

  /** 删除已选（底部按钮）：显式勾选的文件夹递归删（连带子文件），其余勾选文件逐个删 */
  const handleDeleteSelected = () => {
    if (!projectId) return
    // 待删文件夹 = 显式勾选（文件夹复选框 / 空文件夹）+「子树文件已全部勾选」的文件夹。
    // 文件夹勾选态显示 checked = 子树文件全选；删除语义与显示一致——全选/逐文件勾满某个文件夹时，
    // 也连同文件夹一起删，而不是只删内部文件留下空文件夹。
    const groupIds = Array.from(
      new Set([
        ...[...selectedGroupIds].filter((id) => groups.some((g) => g.id === id)),
        ...groups
          .filter((g) => {
            const files = filesInSubtreeIdx(g)
            return files.length > 0 && files.every((f) => selectedFileIds.has(f.id))
          })
          .map((g) => g.id),
      ]),
    )
    // 已选文件夹子树内的文件 id（递归删除会连带，不必重复逐个删）。
    // 这里要**含**藏起来的定义 json：分组递归删除时它们也随组消失，版本得一起清。
    const inGroupTree = new Set<string>()
    for (const gid of groupIds) {
      for (const f of allFilesInSubtreeIdx(groups.find((g) => g.id === gid)!)) inGroupTree.add(f.id)
    }
    const fileIds = [...selectedFileIds].filter((id) => !inGroupTree.has(id))
    // 真正落删的集合：可见文件 + 它们藏起来的定义 json（json 在树里没有自己的行，勾不到它）。
    // 提示里的 count 仍用可见的 fileIds.length——用户确认的数目要跟看得见的行对得上。
    const deleteIds = new Set(fileIds)
    const total = groupIds.length + fileIds.length
    if (total === 0) return
    modal.confirm({
      title: t('project.deleteSelectedTitle', { count: total }),
      content:
        groupIds.length > 0
          ? t('project.deleteSelectedContent.withFolders', { groups: groupIds.length, files: fileIds.length })
          : t('project.deleteSelectedContent.filesOnly', { files: fileIds.length }),
      okText: t('project.delete'),
      okType: 'danger',
      onOk: async () => {
        try {
          // 先删文件再删文件夹（文件夹里的文件已随文件夹删，这里只删不在文件夹里的）
          for (const id of deleteIds) {
            try {
              await deleteProjectFile(projectId, id)
              /* **报表收起来的那两件一起删**（定义 `.json` / 物化数据 `.dataset`）：它们在树里
                 没有自己的行，只删快照的话下一帧它们就会自己冒出来（用户口径 2026-10-09：
                 「删除后显示了 json」）——与 `handleRemoveFile` 同一条。 */
              for (const rel of [reportPairing.jsonByHtmlId.get(id), reportPairing.datasetByHtmlId.get(id)]) {
                if (rel) await deleteProjectFile(projectId, rel.id).catch(() => undefined)
              }
            } catch (e) {
              // 已经不在项目里的 id 跳过（列表可能是上一拍的快照）；其余错误照旧抛给下面的 catch
              if (!isMissingFileError(e)) throw e
            }
          }
          // 清理被删文件的版本（含分组递归删除连带删除的文件）
          for (const id of new Set([...deleteIds, ...inGroupTree])) {
            void clearFileVersions(projectId, id).catch(() => {})
          }
          let groupsRemoved = 0
          let filesRemoved = 0
          for (const gid of groupIds) {
            const res = await deleteProjectGroup(projectId, gid)
            groupsRemoved += res.groupsRemoved
            filesRemoved += res.filesRemoved
          }
          message.success(
            groupsRemoved > 0
              ? t('project.deleteFoldersSuccess', { groups: groupsRemoved, files: fileIds.length + filesRemoved })
              : t('project.deleteFilesSuccess', { files: fileIds.length }),
          )
          // 本地移除 + 清空选中
          const removedGroupIds = new Set<string>()
          for (const gid of groupIds) {
            removedGroupIds.add(gid)
            const stack = [gid]
            while (stack.length) {
              const cur = stack.pop()!
              for (const g of groups) {
                if ((g.parentId ?? undefined) === cur && !removedGroupIds.has(g.id)) {
                  removedGroupIds.add(g.id)
                  stack.push(g.id)
                }
              }
            }
          }
          setGroups((prev) => prev.filter((g) => !removedGroupIds.has(g.id)))
          setProject((prev) => {
            if (!prev) return prev
            const removedFileIds = new Set(deleteIds)
            return {
              ...prev,
              files: prev.files.filter((f) => !removedGroupIds.has(f.group ?? '') && !removedFileIds.has(f.id)),
            }
          })
          setSelectedFileIds((prev) => {
            const next = new Set(prev)
            for (const id of deleteIds) next.delete(id)
            for (const f of [...inGroupTree]) next.delete(f)
            return next
          })
          // 同步清理被删文件：AI 面板处理/模板两 Tab
          const removed = new Set([...deleteIds, ...inGroupTree])
          setAiProcessIds((prev) => new Set([...prev].filter((id) => !removed.has(id))))
          setSelectedTemplateIds((prev) => new Set([...prev].filter((id) => !removed.has(id))))
          setSelectedGroupIds(new Set())
          setOpenFiles((files) => {
            const next = files.filter((f) => !deleteIds.has(f.id))
            if (activeFileId && !next.some((f) => f.id === activeFileId)) {
              setActiveFileId(next.length > 0 ? next[next.length - 1].id : null)
            }
            return next
          })
          // 云端残留角标即时更新（批量删文件 → 云端副本成为残留）
            } catch (e) {
          message.error(t('project.deleteFailed', { msg: (e as Error).message }))
        }
      },
    })
  }

  /** 本地乐观应用一次混合排序（含跨父移动）：直接改本地 files/groups 的 order（与归属），树立即反映；
   *  后端成功后即已同步；失败由调用方 refreshProject 回滚。 */
  const applyLocalOrder = useCallback(
    (refs: { kind: 'file' | 'group'; id: string }[], moveTo?: { groupId: string | undefined }) => {
      const idx = new Map(refs.map((r, i) => [`${r.kind}:${r.id}`, i]))
      setProject((prev) => {
        if (!prev) return prev
        return {
          ...prev,
          files: prev.files.map((f) => {
            const i = idx.get(`file:${f.id}`)
            if (i === undefined) return f
            return { ...f, order: i, ...(moveTo ? { group: moveTo.groupId } : {}) }
          }),
        }
      })
      setGroups((prev) =>
        prev.map((g) => {
          const i = idx.get(`group:${g.id}`)
          if (i === undefined) return g
          return { ...g, order: i, ...(moveTo ? { parentId: moveTo.groupId } : {}) }
        }),
      )
    },
    [],
  )

  /**
   * 混合排序统一入口：把 draggedId（文件或分组）在 parentId 组内定位到 anchor 前/后（anchor=null 追加末尾）。
   * moveTo 传入时先移动归属（跨组文件/分组拖入；groupId 缺省=移到根级）。内部拼出完整子项列表调 reorderSiblings 收敛 order。
   * 本地先应用顺序（applyLocalOrder）树即时反馈；后端请求失败才整树刷新回滚。
   */
  const applyMixedReorder = async (
    parentId: string | undefined,
    draggedId: string,
    anchor: { kind: 'file' | 'group'; id: string } | null,
    pos: 'before' | 'after' | 'end',
    moveTo?: { groupId: string | undefined } | null,
  ) => {
    if (!projectId) return
    const draggedFile = project!.files.find((x) => x.id === draggedId)
    const kind: 'file' | 'group' = draggedFile ? 'file' : 'group'
    try {
      const list = mixedSiblingsOf(parentId, groups, project!.files)
      const others = list.filter((x) => x.id !== draggedId)
      let insertAt = others.length
      if (anchor) {
        const anchorIdx = others.findIndex((x) => x.kind === anchor.kind && x.id === anchor.id)
        if (anchorIdx >= 0) insertAt = pos === 'before' ? anchorIdx : anchorIdx + 1
      }
      others.splice(insertAt, 0, { kind, id: draggedId })
      // 先本地应用顺序（含跨父移动），树立即反映
      applyLocalOrder(others, moveTo ?? undefined)
      if (moveTo) {
        if (kind === 'file') {
          await moveProjectFile(projectId, draggedId, moveTo.groupId)
        } else await moveProjectGroup(projectId, draggedId, moveTo.groupId)
      }
      await reorderSiblings(projectId, parentId, others)
      // 结构变更（排序/移动）→ 通知云同步（App 侧防抖 + 仅自动同步开启时上传，见 App.tsx）
      window.dispatchEvent(new Event('gongweidazi:project-structure-changed'))
    } catch (e) {
      message.error(t('project.move.failed', { msg: (e as Error).message }))
      await refreshProject() // 回滚到服务端真实顺序
    }
  }

  /** 打开移动分组对话框（单个/批量文件，或单个分组共用） */
  const openMovePicker = (files: ProjectFileItem[] | ProjectGroup) => {
    setMoveTarget(null)
    // 弹窗目标树默认只展开根级分组（与主树「默认折叠」一致，子级可展开）
    setMoveExpanded(new Set(groups.filter((g) => !g.parentId).map((g) => g.id)))
    if (Array.isArray(files)) setMovePicker({ kind: 'file', files })
    else setMovePicker({ kind: 'group', group: files })
  }

  /** 对话框确认：把所选文件/分组移动到目标分组（__root__=根级） */
  const handleMoveFiles = async () => {
    if (!projectId || !movePicker || !moveTarget) return
    const gid = moveTarget === '__root__' ? '' : moveTarget
    try {
      if (movePicker.kind === 'file') {
        // 报表的定义 json 在树里没有自己的行，够不到，所以跟着它那一行 html 一起移
        const moveIds = movePicker.files.map((f) => f.id)
        for (const f of movePicker.files) {
          await moveProjectFile(projectId, f.id, gid || undefined)
        }
        // 本地更新归属，树即时反映
        setProject((prev) =>
          prev ? { ...prev, files: prev.files.map((x) => (moveIds.includes(x.id) ? { ...x, group: gid || undefined } : x)) } : prev,
        )
      } else {
        await moveProjectGroup(projectId, movePicker.group.id, gid || undefined)
        // 本地更新归属，树即时反映
        setGroups((prev) => prev.map((x) => (x.id === movePicker.group.id ? { ...x, parentId: gid || undefined } : x)))
      }
      const targetName = gid ? groups.find((g) => g.id === gid)?.name ?? '' : t('project.rootDirectory')
      message.success(
        movePicker.kind === 'file'
          ? t('project.move.successFiles', { count: movePicker.files.length, target: targetName })
          : t('project.move.successFolder', { target: targetName }),
      )
      // 结构变更（移动）→ 通知云同步（App 侧防抖 + 仅自动同步开启时上传，见 App.tsx）
      window.dispatchEvent(new Event('gongweidazi:project-structure-changed'))
      setMovePicker(null)
    } catch (e) {
      message.error(t('project.move.failed', { msg: (e as Error).message }))
    }
  }

  const handleDownloadFile = async (f: ProjectFileItem) => {
    try {
      await downloadProjectFile(projectId!, f)
    } catch (e) {
      message.error(t('project.download.failed', { msg: (e as Error).message }))
    }
  }

  /** 打包下载分组子树全部文件（目录结构由后端按分组层级组织） */
  const handleDownloadGroup = async (g: ProjectGroup) => {
    try {
      await downloadProjectFileBatch(projectId!, { groupId: g.id })
    } catch (e) {
      message.error(t('project.download.batchFailed', { msg: (e as Error).message }))
    }
  }

  /** 打包下载项目全部文件（根级放 zip 根，分组按目录层级；空项目禁用） */
  /** 打包下载**勾选的那些**。
   *
   *  用户口径 2026-10-07：「添加打包下载功能，就是把顶部搜索栏的下载功能移到此处，但是只下载勾选的」。
   *  所以顶部那颗「下载全部」撤了，下载统一从这条勾选动作栏走——勾了哪些就下哪些。
   *
   *  勾了**文件夹**也算：把里面（含子分组）的文件一起打进去，与「加入对话」同一判据
   *  （只取勾选里的文件而忽略文件夹，会让「我明明勾了这个文件夹」变成一个说不通的空包）。 */
  const handleDownloadSelected = async () => {
    const ids = [...selectedFileIdList, ...selectedGroupIdList.flatMap(fileIdsUnderGroup)]
    if (!ids.length) return
    try {
      await downloadProjectFileBatch(projectId!, { ids })
    } catch (e) {
      message.error(t('project.download.batchFailed', { msg: (e as Error).message }))
    }
  }

  /** 删除单个文件。**报表的定义 json 与物化数据 dataset 在树里没有自己的行**
   *  （收在快照那一行后面，见 `reportPairing`），所以删快照时**一并删掉它们** ——
   *  否则会留下一个谁也够不到的隐形文件，而且**下一帧它还会自己冒出来**：
   *  参与配对的那份快照没了，这两件就再也认不出是「谁的定义」，于是各自成了树上的一行
   *  （用户口径 2026-10-09：「删除后显示了 json」）。
   *  只认 `jsonByHtmlId` / `datasetByHtmlId`：删的是别的行时这两张表里没有它，那就只删它自己。 */
  const handleRemoveFile = (f: ProjectFileItem) => {
    if (!projectId) return
    const json = reportPairing.jsonByHtmlId.get(f.id)
    const dataset = reportPairing.datasetByHtmlId.get(f.id)
    const ids = [f.id, ...(json ? [json.id] : []), ...(dataset ? [dataset.id] : [])]
    modal.confirm({
      title: t('project.file.deleteTitle'),
      content: t('project.file.deleteContent'),
      okType: 'danger',
      onOk: async () => {
        try {
          for (const id of ids) {
            try {
              await deleteProjectFile(projectId, id)
              // 连带删掉它的历史版本与元数据
              void clearFileVersions(projectId, id).catch(() => {})
            } catch (e) {
              // 配对的隐藏 json 可能已经不在项目里了——**一个 id 找不到不算错误**（见 isMissingFileError）
              if (!isMissingFileError(e)) throw e
            }
          }
        setSelectedFileIds((prev) => {
          const next = new Set(prev)
          for (const id of ids) next.delete(id)
          return next
        })
        // 同步从 AI 面板处理/模板两 Tab 剔除
        setAiProcessIds((prev) => new Set([...prev].filter((id) => !ids.includes(id))))
        setSelectedTemplateIds((prev) => new Set([...prev].filter((id) => !ids.includes(id))))
        // 更新打开标签，并保证 activeFileId 始终指向仍存在的文件
        setOpenFiles((files) => {
          const next = files.filter((x) => !ids.includes(x.id))
          if (activeFileId && ids.includes(activeFileId)) {
            const fallback = next.length > 0 ? next[next.length - 1] : null
            setActiveFileId(fallback ? fallback.id : null)
          }
          return next
        })
        message.success(t('project.file.deleted'))
        // 本地移除，树即时反映；不整树重载
        setProject((prev) => (prev ? { ...prev, files: prev.files.filter((x) => !ids.includes(x.id)) } : prev))
        // 云端残留角标即时更新（本地删文件 → 云端副本成为残留）
          } catch (e) {
          // 真错了（磁盘/配额）：报一句、把列表拉回真实状态，**别把异常丢出去**
          // （丢出去会被全局 unhandledrejection 接住，整页换成红字）
          message.error(t('project.deleteFailed', { msg: (e as Error).message }))
          await refreshProject()
        }
      },
    })
  }

  /** 手动转换：源文件 → 平级目标格式（xlsm/csv/tsv/xlsx；写盘+注册，不自动打开，用户按需再打开） */
  const handleConvertTo = async (f: ProjectFileItem, dstExt: ConvertTarget) => {
    if (!projectId) return
    try {
      const res = await convertToSibling(f, projectId, dstExt)
      await refreshProject()
      message.success(t('project.convertOk', { name: res.name, defaultValue: '已转为 {name}，可在预览中打开' }))
    } catch (e) {
      message.error(t('project.convertFailed', { name: f.name, msg: (e as Error).message, defaultValue: '转换 {name} 失败：{msg}' }))
    }
  }

  /** 点击左侧文件行：打开预览（每次只保留一个打开的文件，新文件直接替换） */
  const handlePreview = (f: ProjectFileItem) => {
    setOpenFiles([f])
    setActiveFileId(f.id)
    // 打开文件时在左侧树中定位并滚动到该文件；并高亮该节点（受控选中，同鼠标点击效果）
    setTreeSelectedKey(`f:${f.id}`)
    revealFileInTree(f.id)
  }


  /** 预览区标题卡片「关闭」：关闭当前预览文件（回到空态，不切换 showPreview 面板开关） */
  const handleClosePreview = () => {
    setOpenFiles([])
    setActiveFileId(null)
  }

  /** 把树上某一行滚进视野。
   *  ⚠️ **两条路都要**：虚拟滚动那份走 `treeRef.scrollTo`（它只认自己渲染出来的那一窗），
   *  而这一版树是**关掉虚拟滚动**的（每种行各自高），那时 `scrollTo` 是空操作 ——
   *  靠 DOM 找到那一行自己滚。两边都做一遍，谁在跑谁生效，另一条是空转。
   *
   *  🔴 **要滚的是壳里那颗真盒子，不是挂 `data-sp-key` 的壳本身**：壳是 `display:contents`
   *  （见 `titleRender`，它只是为了不破坏布局而透传），**这种元素不生成盒子** ——
   *  实测在它身上 `getBoundingClientRect()` 恒为 `{0,0,0,0}`、`scrollIntoView` 一个像素都不动
   *  （滚前滚后 `scrollTop` 都是 0，阳性对照拿里面那颗 `.file-tree-node` 滚是 282）。
   *  所以这里必须再往里挑一层。 */
  const scrollToTreeKey = (key: string) => {
    treeRef.current?.scrollTo({ key, align: 'auto' })
    const row = document.querySelector<HTMLElement>(`[data-sp-key="${key}"] .file-tree-node, [data-sp-key="${key}"] .file-tree-empty`)
    row?.scrollIntoView({ block: 'nearest' })
  }

  /** 在左侧树中定位文件：先展开其祖先分组（若待展开集变化会先触发重渲染，
   *  再在下一帧把它滚进视野，见 `scrollToTreeKey`） */
  const revealFileInTree = (fileId: string) => {
    if (!projectId || !fileId) return
    const ancestors: string[] = []
    const f = project?.files.find((x) => x.id === fileId)
    if (f?.group) {
      let g = groups.find((x) => x.id === f.group)
      while (g) {
        ancestors.unshift(`g:${g.id}`)
        const parentId = g.parentId
        g = parentId ? groups.find((x) => x.id === parentId) : undefined
      }
    }
    // 已展开的不动；有需要新展开的分组 → 先更新展开集（触发 flattenNodes 重建），下一帧再滚动
    const needExpand = ancestors.filter((k) => !expandedKeys.has(k))
    if (needExpand.length > 0) {
      setExpandedKeys((keys) => new Set([...keys, ...needExpand]))
      requestAnimationFrame(() => scrollToTreeKey(`f:${fileId}`))
    } else {
      scrollToTreeKey(`f:${fileId}`)
    }
  }


  // ⚠️ 2026-10-01 第 5 期三族删除：这里原来有一个 effect，等「新建/设计」的产物文件真进了

  //    本地 files 再开预览并把设计令牌推给面板（`pendingDesignRun` → `artifactJsonPathOf`）。

  //    三族设计器随第 5 期删掉，这条落点也一并去了。


  const handleRenameProject = () => {
    if (!projectId || !project) return
    renameForm.setFieldsValue({ name: project.name })
    listProjects()
      .then(setRenameDupPool)
      .catch(() => setRenameDupPool([]))
    setRenameOpen(true)
  }

  const handleRenameProjectSubmit = async () => {
    if (!projectId) return
    let name: string
    try {
      ;({ name } = await renameForm.validateFields())
    } catch {
      return // 校验失败（必填/查重红字已内联展示）：不发请求，弹窗保持打开
    }
    setRenaming(true)
    try {
      await renameProject(projectId, name.trim())
      message.success(t('project.renamed'))
      setRenameOpen(false)
      await refreshProject()
    } catch (e) {
      message.error(t('project.renameFailed', { msg: (e as Error).message }))
    } finally {
      setRenaming(false)
    }
  }

  const handleDeleteProject = () => {
    if (!projectId) return
    modal.confirm({
      title: t('project.deleteTitle'),
      content: t('project.deleteContent'),
      okText: t('project.delete'),
      okType: 'danger',
      onOk: async () => {
        // 删除项目前清理全部文件的历史版本
        for (const f of project?.files ?? []) {
          void clearFileVersions(projectId, f.id).catch(() => {})
        }
        await deleteProject(projectId)
        message.success(t('project.deleted'))
        navigate('/projects')
      },
    })
  }


  // ⚠️ 2026-10-01 第 5 期三族删除：这里原来有**六个**三族入口——

  //    `exportArtifact` / `doExportArtifact`（树右键那四个「导出 …」，分文档/演示/报表三支）、

  //    以及 `createBlankReport` / `createBlankDoc` / `createBlankDeck`（文件夹右键那三个「新建」）。

  //    它们服务的是三族定义格式与导出链路，随三族一起删了。

  /** 把项目文件**加进右侧 AI 面板的处理列表**（追加合并，不动已有的）。
   *
   *  为什么要有这条快捷路：从树里加一个文件原本要「添加文件 → 弹窗 → 翻/搜 → 勾 → 确认」五步，
   *  而那个文件就在眼前。两个入口共用它：树行 ⋯ 菜单的「加入对话」、底部「已选 N 项」栏的批量那颗（四字：菜单宽度按最长那条算，
   *  多一个"AI"整张菜单都会跟着变宽）。
   *  ⚠️ 面板自己那个弹窗走的是**整体替换**（`onProcessFilesChange`），这里是**合并**，两者语义不同。 */
  const addToAiChat = (ids: string[]) => {
    const add = ids.filter((id) => !aiProcessIds.has(id))
    if (add.length === 0) {
      message.info(t('project.inAiChat', { defaultValue: '已在对话' }))
      return
    }
    setAiProcessIds(new Set([...aiProcessIds, ...add]))
    message.success(t('project.addedToAiChat', { defaultValue: '已加入对话' }))
  }

  /**
   * **拖入落点**（**只有左侧目录树**这一个去处）：`rowKey` 是要点亮的那一行的节点 key
   * （`''`＝根目录，没有对应行），`label` 是给用户看的目录名，`groupId` 是真正要传下去的分组。
   * 三个字段**由同一个函数一次算出来**，所以"屏幕上标的"和"文件实际去的"不可能对不上
   * ——这正是用户 2026-10-04 提的「拖入到哪个目录或者位置没有标识」要根治的东西。
   * `null` ＝ 当前没有系统文件在树上拖。
   */
  const [osDrop, setOsDrop] = useState<{ rowKey: string; label: string; groupId: string } | null>(null)
  /** 落点标签（"添加到「某目录」"）。位置**命令式**写，不走 state（进 state 就是每次 dragover
   *  重渲染整棵树）。它**钉在树上沿正中**、不跟指针 —— 理由见 `osChipRef` 处那段注释。 */
  const osChipRef = useRef<HTMLDivElement | null>(null)
  /** 上一次的落点签名：只有**真的换行了**才 setState（dragover 一秒能来 60 次） */
  const osDropSigRef = useRef('')

  /** 落点解析：从指针坐标算出「哪一行亮 / 叫什么 / 文件去哪个分组」。
   *  ⚠️ **右侧预览区不是落点**（用户口径 2026-10-04：「预览区不支持拖入文件，我只是让你添加说明」）。
   *  预览区那块空页上写的是**说明**，不是"能放这儿"的凭据——所以它不该有落点高亮，
   *  从资源管理器拖到它上面也不该有任何反应。 */
  const resolveOsDrop = (x: number, y: number): { rowKey: string; label: string; groupId: string } => {
    const rootLabel = t('project.rootDirectory')
    const key = keyAtPoint(x, y)
    const gid = key.startsWith('g:') ? key.slice(2) : key.startsWith('ph:') ? key.slice(3) : ''
    if (gid) return { rowKey: key, label: groups.find((g) => g.id === gid)?.name ?? rootLabel, groupId: gid }
    if (key.startsWith('f:')) {
      // 落在**文件行**上 → 进它所在的那个文件夹（用户心里"放到这份文件旁边"就是这个意思）。
      // 点亮的是**那个文件夹的行**（父分组），因为那才是真正会接到文件的地方。
      const fg = project?.files.find((f) => f.id === key.slice(2))?.group
      if (fg) return { rowKey: `g:${fg}`, label: groups.find((g) => g.id === fg)?.name ?? rootLabel, groupId: fg }
    }
    return { rowKey: '', label: rootLabel, groupId: '' } // 落在空白处 = 根目录
  }

  /**
   * 两个 ref 都是给下面那个**只装一次**的原生监听用的：它拿不到后面的新闭包，
   * 只能每次渲染把"当下这一份"塞进来。放 effect 里赋值而不是渲染中赋值——
   * 渲染中途可能被丢弃，那次赋值会把旧闭包留在 ref 上。
   */
  const osDropRef = useRef<(dt: DataTransfer | null, groupId: string) => void>(() => {}) // 落下时真正去上传的那个
  const resolveRef = useRef(resolveOsDrop) // 落点解析（它闭包了 project / groups / t）
  useEffect(() => {
    osDropRef.current = handleOsFileDrop
    resolveRef.current = resolveOsDrop
  })

  /**
   * **系统文件拖入的监听必须走原生 DOM，不能挂 React 的 `onDrop`。**
   * 原因是实测出来的（2026-10-04 真机 CDP）：antd `Tree` 底下的 rc-tree 给**每个节点行**
   * 都挂了 React 的 `onDragOver`/`onDrop`，且里面**各自调了 `e.stopPropagation()`**
   * （见 rc-tree `TreeNode.js`）。React 的 `stopPropagation` 会掐断它自己那套模拟冒泡，
   * 于是落在**行**上的 `drop` 根本传不到外层容器的 `onDrop` —— 表现就是"高亮亮了、松手没反应"，
   * 而且**不报错**。原生监听不受这套模拟冒泡影响（实测同一事件在容器上原生能收到）。
   * 挂在 `document` 的**捕获**阶段、再用"是否落在树里"过滤，这样容器自己晚挂载也不影响。
   */
  useEffect(() => {
    const inList = (t: EventTarget | null) => !!fileListRef.current && !!t && fileListRef.current.contains(t as Node)
    /** 熄灯（幂等：没在拖的时候调它是空操作，不会白白重渲染） */
    const clear = () => {
      if (osDropSigRef.current === '') return
      osDropSigRef.current = ''
      setOsDrop(null)
    }
    const onOver = (e: DragEvent) => {
      if (!isSystemFileDrop(e.dataTransfer) || !inList(e.target)) return
      e.preventDefault() // 不 preventDefault 浏览器就不认这里是落点，drop 永远不会来
      try {
        e.dataTransfer!.dropEffect = 'copy'
      } catch {
        /* 某些环境下 dropEffect 只读，不影响落点 */
      }
      const next = resolveRef.current(e.clientX, e.clientY)
      // 标签钉在**树上沿正中、骑在边框上**（横向居中交给 CSS 的 translateX(-50%)）。
      // 高度按 26px 估：12px 落在树外那段空隙里，剩下十几像素落进树里，正好是首行上方
      // 那段 15px 的空白（`.file-tree-list-holder-inner > :first-child` 的 margin-top），
      // 所以**一行内容都压不到**。容器位置会随布局变，所以每次 dragover 都重算一遍。
      const chip = osChipRef.current
      const box = fileListRef.current?.getBoundingClientRect()
      if (chip && box) {
        chip.style.left = `${Math.round(box.left + box.width / 2)}px`
        chip.style.top = `${Math.round(box.top - 13)}px`
      }
      const sig = `${next.rowKey}\u0000${next.label}\u0000${next.groupId}`
      if (sig === osDropSigRef.current) return
      osDropSigRef.current = sig
      setOsDrop(next)
    }
    const onLeave = (e: DragEvent) => {
      // 行与行之间挪动会连续 leave/enter，只有**真的离开整棵树**才熄灯（否则高亮一直闪）。
      if (inList(e.relatedTarget)) return
      clear()
    }
    const onDrop = (e: DragEvent) => {
      // 先熄灯：drop 落在树外（比如预览区上）也得把标识收掉，否则留着一条假的落点
      clear()
      if (!isSystemFileDrop(e.dataTransfer) || !inList(e.target)) return
      e.preventDefault()
      // 落点**在落下这一刻重算**：和最后一次 dragover 之间指针可能已经挪了。
      // 用同一个解析函数，所以文件去的地方和刚才亮着的那一行永远是一致的。
      osDropRef.current(e.dataTransfer, resolveRef.current(e.clientX, e.clientY).groupId)
    }
    document.addEventListener('dragover', onOver, true)
    document.addEventListener('dragleave', onLeave, true)
    document.addEventListener('drop', onDrop, true)
    return () => {
      document.removeEventListener('dragover', onOver, true)
      document.removeEventListener('dragleave', onLeave, true)
      document.removeEventListener('drop', onDrop, true)
    }
  }, [])


  /** **资源管理器拖文件进来** → 落到指针下面那一行所在的分组（空白处落根目录）。
   *  复用「上传」那条路（`handleUpload` 收的正是 `File[]`），不另造导入逻辑。
   *  文件夹由 `filesFromSystemDrop` 展开成它下面所有文件（口径同"拖目录树里的文件夹"）。 */
  const handleOsFileDrop = async (dt: DataTransfer | null, groupId: string) => {
    // ⚠️ 这一句要**同步**执行（`filesFromSystemDrop` 里第一件事就是抓 entry），别挪到 await 之后
    const files = await filesFromSystemDrop(dt)
    if (files.length === 0) {
      message.warning(t('project.upload.dropEmpty', { defaultValue: '这里没有可以添加的文件' }))
      return
    }
    await handleUpload(files, groupId)
  }


  /** 拖拽那一行能带出哪些文件：文件是自己；**文件夹是它下面所有子级文件**（递归）。
   *  分组节点在树里带 `children`，所以不用回查文件表。空文件夹占位符 `__empty__` 跳过。 */
  const collectDragFileIds = (n: { data?: { id?: string; kind?: string }; children?: unknown[] } | undefined): string[] => {
    const data = n?.data
    if (!data) return []
    if (data.kind === 'file') return data.id && data.id !== '__empty__' ? [data.id] : []
    return ((n?.children ?? []) as (typeof n)[]).flatMap(collectDragFileIds)
  }

  /** 树上「设计报表」（2026-10-09 随报表编辑器恢复）：把产物打开到预览区，再让预览面板进设计器。   *  **两件事都要**——`designToken` 只是「进去」那个信号，面板得先有文件。
   *  打开的是**快照那一份**（三件套里人看得见的就是它；点定义或 `.dataset` 那两行也进同一个设计器）：
   *  回落顺序 = 快照 → 点的那一份。设计器读的是 run 里那份定义，与打开哪一件无关。 */
  const openArtifactDesigner = (run: RunRecord, file: ProjectFileItem) => {
    const snapshot = (run.outputFiles ?? []).find((f) => f.name.toLowerCase().endsWith('.irt'))
    handlePreview(snapshot ?? file)
    setDesignToken((n) => n + 1)
  }

  /** 设计器保存后把新 run 并进索引：**首次保存会多出一份 `.dataset`**，旧 run 的 `outputFiles`
   *  里还没有它，不并的话那一行找不到自己的 run、「设计报表」当场消失（而文件就在眼前）。 */
  const onReportRunChanged = (run: RunRecord) => {
    setReportRuns((prev) => new Map([...prev, ...indexReportRuns([run])]))
  }

  const fileMenu = (f: ProjectFileItem): MenuProps['items'] => {
    /** 这份文件是不是某份报表产物的三件套之一（定义 / 快照 / 物化数据都算）。 */
    const reportRun = reportRuns.get(f.id)
    return [
      // 全部文件仅预览（不支持在线编辑）
      { key: 'preview', label: t('project.preview.label'), icon: <EyeOutlined />, onClick: () => handlePreview(f) },
      // 设计报表（2026-10-09 随报表编辑器恢复）：手工改这份产物。
      ...(reportRun
        ? [{
            key: 'design',
            label: t('ai.report.design.menu', { defaultValue: '设计报表' }),
            icon: <EditOutlined />,
            onClick: () => openArtifactDesigner(reportRun, f),
          }]
        : []),
      { key: 'move', label: t('project.move.label'), icon: <FolderOutlined />, onClick: () => openMovePicker([f]) },
      { key: 'download', label: t('project.download.label'), icon: <DownloadOutlined />, onClick: () => handleDownloadFile(f) },
      // 改名：与文件夹行那一项同一句文案、同一套「问名字 → 就地更新」的节奏。扩展名固定不改
      { key: 'rename', label: t('project.rename'), icon: <EditOutlined />, onClick: () => handleRenameFile(f) },
      ...(convertTargets(f.name).map((dst) => {
        // 新→旧（.doc/.xls/.ppt）只能借本机 Office/WPS 走 COM；不隐藏这一项，加后缀说清前提。
        const needsOffice = dst === 'doc' || dst === 'xls' || dst === 'ppt'
        const label = t(`project.${CONVERT_LABEL_KEY[dst]}`, { defaultValue: `转为 ${dst}` })
        return {
          key: `to-${dst}`,
          label: needsOffice ? (
            <span>
              {label}{' '}
              <span style={{ color: '#8c8c8c', fontSize: 12, marginLeft: 4 }}>
                {t('project.convertNeedsOffice', { defaultValue: '处理需本机装 Word/WPS' })}
              </span>
            </span>
          ) : (
            label
          ),
          icon: <FileExcelOutlined />,
          onClick: () => handleConvertTo(f, dst),
        }
      })),
      { type: 'divider' },
      { key: 'delete', label: t('sync.deleteLocal'), danger: true, icon: <DeleteOutlined />, onClick: () => handleRemoveFile(f) },
    ]
  }
  const groupMenu = (g: ProjectGroup): MenuProps['items'] => [
    { key: 'move', label: t('project.move.label'), icon: <FolderOutlined />, onClick: () => openMovePicker(g) },
    { key: 'download', label: t('project.download.batch'), icon: <DownloadOutlined />, onClick: () => handleDownloadGroup(g) },
    { key: 'rename', label: t('project.rename'), icon: <EditOutlined />, onClick: () => handleRenameGroup(g) },
    { type: 'divider' },
    { key: 'new-child', label: t('project.group.createGroupTitle'), icon: <PlusOutlined />, onClick: () => handleCreateGroup(g.id) },
    { key: 'upload', label: t('project.upload.toRoot'), icon: <UploadOutlined />, onClick: () => triggerFileInput(g.id) },
    { type: 'divider' },
    { key: 'delete', label: t('sync.deleteLocal'), danger: true, icon: <DeleteOutlined />, onClick: () => handleDeleteGroup(g) },
  ]

  /** **只认还在项目里的那些 id**。
   *
   *  为什么不能直接读 Set 的 size：勾选是按 AI 会话**持久化**的（切会话/刷新会恢复），
   *  而集合里的 id 可能对应一个**已经不在项目里的文件**（删了、移走了、或来自另一份项目快照）。
   *  那些"阴魂 id"会让界面上出现**看不见的勾选**——用户报的原话：
   *  「取消勾选，三个按钮都要消失」，而真机现象是**一个勾都没有了，底栏还写着「已选 1 项」、
   *  动作行还杵着「删除/上传」**（19 个复选框全未勾、计数却是 1，实测）。
   *  ⇒ 计数与动作的判据一律走下面这两个**派生**列表（派生而不是"发现脏了再去清 state"：
   *  不会多一次渲染，也不会因为清理时机和 project 加载打架）。 */
  const liveGroupIds = useMemo(() => new Set(groups.map((g) => g.id)), [groups]);
  /** **看得见的勾选**：复选框真的渲染出来的那些。
   *
   *  为什么还要这一层（在"活着"之外）：文件待在**折叠的分组**里、或者被搜索过滤掉时，
   *  它的复选框根本不在屏幕上——用户"把能看见的都取消了"，底栏却还写着「已选 1 项」、
   *  动作行还杵着（2026-10-02 用户报的「还是没隐藏」，真机实测：19 个可见复选框全未勾、
   *  计数却是 1，因为那一个躲在一个折叠分组里）。
   *  口径与「全选」那颗复选框一致——它本来也只数可见的。
   *
   *  ⚠️ **动作也只用这一份**：删/传一个自己没看见的文件，比不删更糟。
   *  ⚠️ 折叠与搜索只是**视图**：state 一个字不动，展开回来勾选照样在。 */
  const selectedFileIdList = useMemo(() => {
    const kw = keyword.toLowerCase();
    const groupById = new Map(groups.map((g) => [g.id, g]));
    const visibleRow = (groupId?: string): boolean => {
      let gid = groupId;
      const seen = new Set<string>();
      while (gid && !seen.has(gid)) {
        seen.add(gid);
        if (!expandedKeys.has(`g:${gid}`)) return false;
        gid = groupById.get(gid)?.parentId;
      }
      return true;
    };
    // ⚠️ 基准是 `visibleFiles`（它已经把**藏起来的定义 json** 摘掉了）——不是 `project.files`：
    //    用后者的话，那个隐藏文件会被当成"看得见"，于是"一个勾都没有、计数还是 1"（真机 2026-10-02）。
    return visibleFiles
      .filter((f) => selectedFileIds.has(f.id))
      .filter((f) => !kw || f.name.toLowerCase().includes(kw))
      .filter((f) => visibleRow(f.group || undefined))
      .map((f) => f.id);
  }, [visibleFiles, groups, selectedFileIds, keyword, expandedKeys]);
  /** 分组同理：自己的行在（分组头永远渲染），但**祖先折叠起来**时它也不在屏幕上 */
  const selectedGroupIdList = useMemo(() => {
    const groupById = new Map(groups.map((g) => [g.id, g]));
    const ancestorsExpanded = (groupId: string): boolean => {
      let gid = groupById.get(groupId)?.parentId;
      const seen = new Set<string>();
      while (gid && !seen.has(gid)) {
        seen.add(gid);
        if (!expandedKeys.has(`g:${gid}`)) return false;
        gid = groupById.get(gid)?.parentId;
      }
      return true;
    };
    return groups.filter((g) => liveGroupIds.has(g.id) && selectedGroupIds.has(g.id) && ancestorsExpanded(g.id)).map((g) => g.id);
  }, [groups, liveGroupIds, selectedGroupIds, expandedKeys]);
  // 已选数量 = 文件 + 显式勾选的文件夹（含空文件夹），驱动底栏与动作行的显隐
  const selectedCount = selectedFileIdList.length + selectedGroupIdList.length
  const treeRoots = buildTree(groups)
  const fileTree = project ? buildFileTree(treeGroups, visibleFiles, keyword) : []

  /** 一键展开/折叠全部：按钮文案跟随实际展开状态 */
  const groupKeys = useMemo(() => groups.map((g) => `g:${g.id}`), [groups])
  const allGroupsExpanded = groupKeys.length > 0 && groupKeys.every((k) => expandedKeys.has(k))
  const handleToggleAllGroups = () => {
    if (allGroupsExpanded) setExpandedKeys(new Set())
    else setExpandedKeys(new Set(groupKeys))
  }

  /** 分组三态勾选状态 */
  const groupCheckState = (g: ProjectGroup): { checked: boolean; indeterminate: boolean } => {
    const subtreeFiles = filesInSubtreeIdx(g)
    // 空文件夹没有文件可勾选，勾选态直接跟随 selectedGroupIds（供底部批量删除）
    if (subtreeFiles.length === 0) {
      return { checked: selectedGroupIds.has(g.id), indeterminate: false }
    }
    const sel = subtreeFiles.filter((f) => selectedFileIds.has(f.id)).length
    const checked = sel === subtreeFiles.length
    return { checked, indeterminate: sel > 0 && !checked }
  }

  /** antd Tree 自定义节点：文件行 / 文件夹头（单行等高） */
  const titleRender = (node: FileTreeNode): React.ReactNode => {
    const d = node.data
    // 空文件夹占位符：提示可拖入
    if (d.kind === 'file' && d.id === '__empty__') {
      return <div className="file-tree-empty">{t('project.tree.emptyFolder')}</div>
    }
    if (d.kind === 'file' && d.file) {
      const f = d.file
      const selected = selectedFileIds.has(f.id)
      return (
        <div
          /* 两行行：`.file-tree-node-file` 让它**顶对齐**（图标与第一行同一个 top），
             分组行仍居中——它们是一行内容，居中才不出上吊的怪相。见 index.css 那段。 */
          className="file-tree-node file-tree-node-file"
          onClick={(e) => {
            // 整行可点开预览；stopPropagation 阻止冒泡到 rc-tree 触发 onSelect，
            // 否则重选同一节点会发 []（取消选中→预览被关），表现为「切换文件没反应」
            e.stopPropagation()
            handlePreview(f)
          }}
        >
          <Checkbox
            checked={selected}
            onClick={(e) => e.stopPropagation()}
            onChange={() => toggleFile(f.id)}
          />
          <FileKindIcon kind={f.kind} />
          {/* 名字与基本信息**上下两行**（用户口径 2026-10-07：「文件类型把基本信息放第二行」）。
              从前三样并排在 24px 的一行里，名字被挤到只剩十来个字；现在第一行只有**文件名**，
              基本信息整行退到第二行当副标题。虚拟滚动已关掉（`<Tree virtual={false}>`），
              每种行各用各的高度：文件行 44、文件夹行 30，见 `index.css` 的 `.file-tree-node`。 */}
          <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            {/* 第一行：**只有文件名**，名字独占一整行。 */}
            <TreeFileName name={f.name} />
            {/* 第二行：基本信息。 */}
            <span className="file-tree-sub">
              <span className="file-tree-meta">{fileKindLabel(f.kind)} · {fmtSize(f.size)}</span>
            </span>
          </span>          <Dropdown
            menu={{ items: fileMenu(f), onClick: ({ domEvent }) => domEvent.stopPropagation() }}
            trigger={['click']}
            placement="bottomRight"
            getPopupContainer={() => document.body}
          >
            <Button
              size="small"
              type="text"
              className="file-del"
              icon={<MoreOutlined />}
              onClick={(e) => e.stopPropagation()}
            />
          </Dropdown>
        </div>
      )
    }
    if (d.kind === 'group' && d.group) {
      const g = d.group
      const { checked, indeterminate } = groupCheckState(g)
      const groupExpanded = expandedKeys.has(node.key)
      return (
        <div className="file-tree-node">
          <Checkbox
            checked={checked}
            indeterminate={indeterminate}
            onClick={(e) => e.stopPropagation()}
            onChange={() => handleToggleGroup(g)}
          />
          {/* 文件夹图标随展开/折叠两态变化 + 变色：展开=开文件夹(蓝) / 折叠=关文件夹(灰) */}
          {groupExpanded ? (
            <FolderOpenOutlined style={{ color: '#1677ff', fontSize: 14 }} />
          ) : (
            <FolderOutlined style={{ color: '#86909c', fontSize: 14 }} />
          )}
          <span
            style={{ flex: 1, minWidth: 0, overflow: 'hidden', display: 'flex', alignItems: 'center' }}
            onClick={(e) => {
              e.stopPropagation()
              setExpandedKeys((keys) => {
                const next = new Set(keys)
                if (next.has(node.key)) next.delete(node.key)
                else next.add(node.key)
                return next
              })
            }}
          >
            <TreeFileName name={g.name} />
          </span>
          <span className="file-tree-count">{countTotalIdx(g)}</span>
          <Dropdown
            menu={{ items: groupMenu(g), onClick: ({ domEvent }) => domEvent.stopPropagation() }}
            trigger={['click']}
            placement="bottomRight"
            getPopupContainer={() => document.body}
          >
            <Button
              size="small"
              type="text"
              className="file-group-more"
              icon={<MoreOutlined />}
              onClick={(e) => e.stopPropagation()}
            />
          </Dropdown>
        </div>
      )
    }
    return null
  }



  return (
    <div className="result-page">
      {/* 顶部深蓝工具条 */}
      <div className="project-nav-card">
        <Space align="center" size={8}>
          <Button type="text" size="small" icon={<ArrowLeftOutlined />} onClick={() => navigate('/projects')} />
          <div className="project-nav-title">
            <Typography.Title level={4} style={{ margin: 0, fontSize: 18, lineHeight: 1.3 }}>
              {project?.name ?? t('project.loading')}
            </Typography.Title>
            <Dropdown
              menu={{
                items: [
                  {
                    key: 'rename',
                    icon: <EditOutlined />,
                    label: t('projects.card.rename', { defaultValue: '重命名' }),
                    onClick: () => handleRenameProject(),
                  },
                  { type: 'divider' },
                  {
                    key: 'delete',
                    icon: <DeleteOutlined />,
                    label: t('sync.deleteLocal'),
                    danger: true,
                    onClick: () => handleDeleteProject(),
                  },
                ],
              }}
              trigger={['click']}
            >
              <Button type="text" size="small" icon={<MoreOutlined />} />
            </Dropdown>
            {project && (
              <div className="project-nav-meta">
                <span>
                  <FolderOpenOutlined /> {project.fileCount ?? project.files.length}
                </span>
                <span className="project-nav-meta-dot">·</span>
                <span>
                  <CalendarOutlined /> {new Date(project.createdAt).toLocaleDateString('zh-CN')}
                </span>
              </div>
            )}
          </div>
        </Space>
        <div className="panel-toggle-group">
          <button
            type="button"
            className={`panel-toggle-btn${showTree ? ' active' : ''}`}
            onClick={() => setShowTree((v) => !v)}
          >
            <FolderOpenOutlined /> {t('project.toggle.tree')}
          </button>
          <button
            type="button"
            className={`panel-toggle-btn${showPreview ? ' active' : ''}`}
            onClick={() => setShowPreview((v) => !v)}
          >
            <EyeOutlined /> {t('project.toggle.preview')}
          </button>
          <button
            type="button"
            className={`panel-toggle-btn${showAI ? ' active' : ''}`}
            onClick={() => setShowAI((v) => !v)}
          >
            {/* 画布文档打开时右栏是配置面板，按钮还写「AI」就名不副实了——
                这颗开关控的是**右栏那一格**，所以字跟着那一格里装的东西走。 */}
            {openedFile && isICanvasKind(openedFile.kind) ? (
              <>
                <SettingOutlined /> {t('icanvas.panelToggle', { defaultValue: '配置' })}
              </>
            ) : (
              <>
                <RobotOutlined /> AI
              </>
            )}
          </button>
        </div>
      </div>

      {/* 加载遮罩**不卸载**子树：左边文件树与右侧面板的展开态、滚动位置都要留住，
          所以是盖一层而不是条件渲染（旧写法 <Spin spinning> 同理，换成统一视觉） */}
      <div className="result-spin">
        {loading && <LogoLoading variant="overlay" />}
        {project && (
          <div className="workbench">
            <Group
              id="project-split"
              groupRef={outerGroupRef}
              defaultLayout={fileLayout}
              onLayoutChanged={onFileLayoutChanged}
              className={fileDragging ? 'panel-dragging' : undefined}
              style={{ flex: 1, minHeight: 0, minWidth: 0 }}
            >
              {/* 左文件栏（拖分隔条调宽，宽度持久化；可折叠隐藏）
                  最小宽度 **300**：勾选动作栏那三条带字的按钮（删除 / 上传云端 / 打包下载）实测合计
                  254px + 间隙 8px + 栏左右内边距 24px = 286px，再留一点余量给字体与语言差异。
                  以前是 280 —— 差 6px，于是「打包下载」被折到第二行（用户口径 2026-10-07：
                  「最小宽度改大点，这样不会换行」）。**别再往下调**，调下去就是那个折行又回来。
                  （换行本身在这段 CSS 里是既定行为，见 `.file-panel-foot` 的注释；这里只是让它
                   在正常宽度下压根用不上换行。） */}
              <Panel
                id="file-panel"
                minSize={showTree ? 300 : 0}
                defaultSize={360}
                maxSize={600}
                /* **整窗缩放时它保持像素宽度**（用户 2026-10-17：「应用窗口变化大小，左右两侧的
                   面板应该固定，只能变化中间预览区的」）。不写这一条就是 `preserve-relative-size`
                   —— 窗口一变，文件栏跟着按百分比缩/胀，中间预览区反而没吃满。 */
                groupResizeBehavior="preserve-pixel-size"
                className="file-panel"
                style={{ height: '100%', minWidth: 0 }}
              >
                <div className="file-panel-head">
                  <Input
                    placeholder={t('project.searchPlaceholder')}
                    allowClear
                    size="small"
                    prefix={<SearchOutlined />}
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    style={{ flex: 1 }}
                  />
                  {/* 「新建」菜单（用户口径 2026-10-07）：
                      · 触发按钮**只要一个图标**——它排在一列图标里，带文案太占地方；
                        但**保留主色 + 加 hover 提示**：这两样是它没被埋掉的依据
                        （「新能力的入口必须带字」那条口径的精神在这里靠颜色与提示兑现，
                          不是靠把那两个字塞进按钮）。
                      · 菜单里**每一项都自带动词与图标**：光写「iCook」看不出这是「新建」还是「打开」。
                      · **凡是「往项目里加东西」的动作都收进这一个菜单**——「新建分组」「上传文件」
                        从前是旁边两颗裸图标，与「新建」同属一类却分在三处（用户口径：
                        「把新建分组也移到新建菜单中去」「把新建右侧的上传按钮也移到新建菜单里面」）。
                        分隔线之上是「不产出画布文档」的两件，之下是三型画布。 */}
                  <Dropdown
                    menu={{
                      items: [
                        {
                          key: 'group',
                          // 与目录树里那枚文件夹图标**逐字相同**（同一枚、同一颜色、同一字号）。
                          // 树里展开态是蓝色的另一枚；菜单是「还没建出来」的状态，取折叠态那枚。
                          icon: <MenuIcon><FolderOutlined style={{ color: '#86909c', fontSize: 14 }} /></MenuIcon>,
                          label: t('project.group.createGroupTitle'),
                          onClick: () => handleCreateGroup(),
                        },
                        {
                          key: 'upload',
                          icon: <MenuIcon><UploadOutlined /></MenuIcon>,
                          label: t('project.upload.toRoot'),
                          // 上传进行中就禁掉：那颗裸按钮原来靠 `loading` 表示在途，菜单项没有那个态，
                          // 用 disabled 顶上——否则连点两下会开两次系统文件框。
                          disabled: uploading,
                          onClick: () => triggerFileInput(''),
                        },
                      ],
                    }}
                    trigger={['click']}
                  >
                    {/* 提示**朝上**（不写 `placement` 就是 antd 的默认 `top`），与右邻那颗
                        「折叠/展开」一致——用户口径 2026-10-07：「新建按钮的 tooltip 要和折叠一样
                        飘在上面」。原先我写的是 `bottom`，同一排两颗按钮一个朝上一个朝下。 */}
                    <Tooltip title={t('icanvas.newButton', { defaultValue: '新建' })}>
                      {/* **换个样式**（用户口径 2026-10-17：「搜索后边的新建按钮换个样式」）：
                          原来是**实心主色**的小方块 —— 一排图标里就它一块蓝底，比搜索框还抢眼。
                          改成 `ghost`：白底 + 主色描边与图标，仍是这一排里唯一带主色的那颗
                          （「新能力的入口必须带字」那条口径靠颜色与 hover 提示兑现，不是靠蓝底）；
                          相邻的云端备份 / 折叠都是 `text`，所以它依旧是这一排的视觉起点。 */}
                      <Button size="small" type="primary" ghost icon={<PlusOutlined />} disabled={!projectId} aria-label={t('icanvas.newButton', { defaultValue: '新建' })} />
                    </Tooltip>
                  </Dropdown>
                  {/* ⚠️ 顶部原来有一颗「打包下载全部」——用户口径 2026-10-07 把它**移到勾选动作栏**去，
                      且只下勾选的（见 `handleDownloadSelected`）。要下全部：底部那颗「全选」勾上再下。
                      连同 `handleDownloadAll` 一并删了，不留一个没人调的旧入口。 */}
                  {/* 云端备份入口（用户口径 2026-10-07：把它从**页脚**挪到**折叠按钮左侧**）：
                      纯图标无边框按钮，点击进云端备份管理；有本地已删时红色角标计数。
                      挪上来的理由：它与「折叠/展开」都作用在**整棵树**上，而页脚那一排是
                      「已选 N 项 / 全选」——那是**针对勾选**的一组，塞在里头名不副实。 */}
                  {/* 折叠/展开全部：最右侧；两态样式 + 变色（展开=蓝 / 折叠=橙）+ 图标随状态切换 */}
                  <Tooltip title={allGroupsExpanded ? t('project.toggle.collapseAllTitle') : t('project.toggle.expandAllTitle')}>
                    <Button
                      size="small"
                      type="text"
                      icon={allGroupsExpanded ? <MenuFoldOutlined /> : <MenuUnfoldOutlined />}
                      onClick={handleToggleAllGroups}
                      style={allGroupsExpanded ? { background: '#e6f4ff', color: '#1677ff' } : undefined}
                    />
                  </Tooltip>
                </div>


                {/* **落点标签**（"添加到「某目录」"）：跟着指针走。
                    为什么非要它：光把**某一行**点亮，用户仍要自己把"亮的那行"翻译成"文件会进哪个目录"
                    —— 落在一个**文件行**上时更是隔着两层（进的是它所在的文件夹）。这行字直接把答案说出来。
                    挂到 body 上（portal）而不是留在面板里：`.file-list` 有 overflow:hidden，
                    面板本身也可能带 transform，就地定位会被裁掉。 */}
                {createPortal(
                  <div
                    ref={osChipRef}
                    className="os-drop-chip"
                    style={{ display: osDrop ? 'block' : 'none' }}
                  >
                    {osDrop ? t('project.upload.dropTarget', { target: osDrop.label, defaultValue: '添加到「{{target}}」' }) : ''}
                  </div>,
                  document.body,
                )}

                {/* **从资源管理器把文件拖进来**（用户口径 2026-10-04：「可以在资源管理器中拖拽文件到目录树中」）。
                    与树内部那套 antd 拖拽是**两回事**：那个走 rc-tree 的 dataTransfer（搬已有文件），
                    这个走 DOM 原生的 `dataTransfer.files`（送新文件进来）。
                    `onDragOver` 里必须 preventDefault 才算法定落点；但**只认真的带文件的那种**——
                    树内部拖动也带 text/plain，不加这个判断，拖一行文件树就会整片高亮。
                    落点＝**指针下面那一行**（行上盖了 `data-sp-key`，见 titleRender）：分组就是它本身，
                    文件行取它所在的分组，落在空白处就是根目录。 */}
                <div
                  className="file-list"
                  ref={fileListRef}
                  style={osDrop ? { outline: '1px dashed #91caff', outlineOffset: -2, background: '#f7fbff' } : undefined}
                >
                  <Tree
                    ref={treeRef}
                    treeData={fileTree}
                    /* 🔴 **关掉虚拟滚动**（用户口径：「文件夹之间的间距太大了，要全盘考虑各种状态」）：
                       虚拟列表**只认一个 `itemHeight` 数字**（这一版 rc-tree 的 API 不接受函数）⇒
                       文件行（两行、44px）与文件夹行（一行）**被迫一样高**，文件夹之间就空出一大截。
                       项目树是几十到几百行的事，全渲染没问题；换来的是**每种行各自的高度**
                       （见 index.css 的 `.file-tree-node` / `-file` / `.file-tree-empty`）。
                       ⚠️ 代价一条：`treeRef.scrollTo`（走的是虚拟列表那套）在这儿是空操作 ⇒
                       `revealFileInTree` 补了一条 DOM 兜底（见那边）。 */
                    virtual={false}
                    /* 🔴 **比可用高度多给 12px**（用户口径 2026-10-09：「高度其实还不够出现滚动条，
                       但折叠展开文件夹的时候会闪现几次」）。
                       rc-tree 把这个数写成滚动层的 `max-height`：**折叠/展开的那几帧里，内容会
                       短暂地比稳态高出一点点**（真机抓到过：恰好 2px），于是滚动条亮一下又灭 ——
                       树明明还没到需要滚的高度。多给 12px 之后这种小抖动不再顶到上限，滚动条不闪。
                       ⚠️ **为什么给 12 是安全的**：树的末行自带 `margin-bottom: 13px`（见 `index.css`），
                       多出来的那 12px 只吃掉这段空白，**最后一行本身一个像素都不会被裁**。
                       ⚠️ 别再加码：真正需要滚动时，多给的高度也会把末行的下边距吃掉（13px 是上限）。 */
                    height={panelHeight + 12}
                    blockNode
                    onScroll={handleFileScroll}
                    draggable={{ nodeDraggable: () => true }}
                    // 只有分组（含空文件夹占位符 ph:）可作为「插入」目标；
                    // 文件节点仅参与排序（before/after），拖到文件行时 rc-tree 回退为排序，不插入。
                    allowDrop={({ dropNode, dropPosition }) => {
                      if (dropPosition !== 0) return true
                      const data = (dropNode as FileTreeNode).data
                      if (data && data.kind === 'group') return true
                      // 空文件夹占位符：落入即移入其父分组
                      if (data && data.kind === 'file' && data.id === '__empty__') return true
                      return false
                    }}
                    // **拖到右侧 AI 面板的「文件列表」上 = 加入对话**（用户口径 2026-10-04）。
                    // 拖的是文件就给它的 id；**拖的是文件夹就把它下面所有子级文件都收进来**
                    // （递归，且跳过空文件夹占位符 `__empty__`——那不是真文件）。
                    onDragStart={(info) => {
                      writeFileDragPayload(info.event.dataTransfer, collectDragFileIds(info.node))
                    }}
                    onDrop={handleTreeDrop}
                    // 行上盖一个 `data-sp-key`（`display:contents` 的壳不影响布局）：系统文件拖进来时，
                    // 靠它把**指针位置**反查成"落在哪个分组上"。nic 之外没有别的办法——rc-tree 的虚拟滚动
                    // 不往 DOM 上挂 key，行里也读不到节点数据。
                    titleRender={(node) => (
                      // `file-drop-row` 就是"这一行会接到拖进来的文件"：挂在 `display:contents` 的壳上，
                      // 由 CSS 后代选择器点亮行里那层 `.file-tree-node` —— 这样三个分支（文件/分组/空文件夹）
                      // 都不用各改一遍，加分支也不会漏。
                      <span
                        data-sp-key={(node as FileTreeNode).key}
                        className={osDrop?.rowKey === (node as FileTreeNode).key ? 'file-drop-row' : undefined}
                        style={{ display: 'contents' }}
                      >
                        {titleRender(node as FileTreeNode)}
                      </span>
                    )}
                    expandedKeys={Array.from(expandedKeys)}
                    onExpand={(keys) => setExpandedKeys(new Set(keys.map(String)))}
                    selectedKeys={treeSelectedKey ? [treeSelectedKey] : []}
                    onSelect={(keys) => setTreeSelectedKey(keys.length > 0 ? String(keys[0]) : null)}
                    showIcon={false}
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    hidden
                    onChange={(e) => {
                      // 先把 FileList 拷成数组再清空 input，否则 e.target.value='' 会清掉同一个引用，导致后续 files.length 变 0
                      const picked = e.target.files ? Array.from(e.target.files) : []
                      e.target.value = ''
                      handleUpload(picked, pendingGroupId.current)
                    }}
                  />
                </div>

                {/* **选中后的动作区**（用户口径 2026-10-02）：放在**目录树下方**、底栏之上，
                    顺序固定「删除 / 上传 / 加入对话」。**没有勾选时整行消失**。 */}
                {selectedCount > 0 && (
                  <div className="file-panel-selection">
                    <Tooltip title={t('project.deleteSelectedHint')}>
                      <Button size="small" danger type="text" icon={<DeleteOutlined />} onClick={handleDeleteSelected}>
                        {t('project.delete')}
                      </Button>
                    </Tooltip>
                    {/* 打包下载：**只下勾选的**（顶部那颗「下载全部」已按用户口径搬到这里）。
                        排在「删除 / 上传云端」后面——前两颗是往云端/回收站动，这一颗是把字节取回本地。 */}
                    <Tooltip title={t('project.download.selectedHint')}>
                      <Button
                        size="small"
                        type="text"
                        icon={<DownloadOutlined />}
                        onClick={handleDownloadSelected}
                        disabled={selectedCount === 0}
                      >
                        {t('project.download.selected')}
                      </Button>
                    </Tooltip>
                  </div>
                )}
                <div className="file-panel-foot">
                  {selectedCount > 0 ? (
                    <span className="file-selected-chip">
                      {t('project.selectedCount', { count: selectedCount })}
                    </span>
                  ) : (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t('project.selectedCount', { count: 0 })}
                    </Typography.Text>
                  )}
                  <div className="file-panel-foot-side">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 2, whiteSpace: 'nowrap' }}>
                    <Tooltip title={allVisibleSelected ? t('project.select.invert') : t('project.select.all')}>
                      <Checkbox
                        checked={allVisibleSelected}
                        indeterminate={someVisibleSelected}
                        onChange={handleSelectAll}
                        disabled={visibleTotal === 0}
                      />
                    </Tooltip>
                  </span>
                  </div>
                </div>
              </Panel>
              {showTree && (
                <Separator
                  className="split-resize-handle"
                  onPointerDown={() => setFileDragging(true)}
                  onPointerUp={() => setFileDragging(false)}
                  onPointerCancel={() => setFileDragging(false)}
                />
              )}
              {/* 主工作区：AI 面板常驻右栏，拖分隔条调整宽度、中间表格自适应 */}
              <Panel
                id="work-panel"
                className="work-panel"
                style={{ height: '100%', minWidth: 0 }}
              >
                <CanvasWorkbench
                  projectId={projectId!}
                  openedFile={openedFile}
                  openFiles={openFiles}
                  activeFileId={activeFileId}
                  visibleFiles={visibleFiles}
                  groups={groups}
                  showTree={showTree}
                  showPreview={showPreview}
                  showAI={showAI}
                  innerGroupRef={innerGroupRef}
                  aiLayout={aiLayout}
                  onAiLayoutChanged={onAiLayoutChanged}
                  aiDragging={aiDragging}
                  setAiDragging={setAiDragging}
                  canvasReload={canvasReload}
                  companionReload={companionReload}
                  onConverted={() => setCanvasReload((n) => n + 1)}
                  onOpenFile={handlePreview}
                  onFilesChanged={refreshProject}
                  onClosePreview={handleClosePreview}
                            reportRuns={reportRuns}
                  designToken={designToken}
                  onReportRunChanged={onReportRunChanged}
                  onDesigningChange={setReportDesigning}
                  reportDesigning={reportDesigning}
                  reportPanelEl={reportPanelEl}
                  setReportPanelEl={setReportPanelEl}
                >
                  {/* ⚠️ 右栏这份面板**当 children 传**（理由见 `CanvasWorkbench` 头注释）：
                      模型一变这个元素引用不变，React 跳过它整棵子树 */}
                  <AIEditorPanel
                    projectId={projectId!}
                    selectedFiles={(project.files ?? []).filter((f) => aiProcessIds.has(f.id))}
                    selectedTemplateFiles={(project.files ?? []).filter((f) => selectedTemplateIds.has(f.id))}
                    projectFiles={visibleFiles}
                    projectGroups={groups}
                    onProcessFilesChange={(ids) => setAiProcessIds(new Set(ids))}
                    // 拖进文件列表的那条路：**合并**语义（与树行菜单「加入对话」同一个动作、同一句提示）
                    onAddFiles={addToAiChat}
                    onRemoveProcessFile={(id) => setAiProcessIds((prev) => new Set([...prev].filter((x) => x !== id)))}
                    onTemplateFilesChange={(ids) => setSelectedTemplateIds(new Set(ids.slice(0, 1)))}
                    onSessionChange={handleSessionChange}
                    onOpenFile={handlePreview}
                    onFilesChanged={refreshProject}
                    onRunOutputs={mergeRunOutputs}
                  />
                </CanvasWorkbench>
              </Panel>
            </Group>
          </div>
        )}
      </div>


      {/* 移动分组对话框（单个/批量文件，或单个分组共用） */}
      <Modal
        title={
          movePicker?.kind === 'group'
            ? t('project.move.folderTitle', { name: movePicker.group.name })
            : t('project.move.filesTitle', { count: movePicker?.files.length ?? 0 })
        }
        open={!!movePicker}
        onCancel={() => setMovePicker(null)}
        okText={t('project.move.action')}
        width={460}
        okButtonProps={{ disabled: !moveTarget }}
        styles={{
          // 通栏分隔线：横向负 margin 抵消容器左右 padding 至边线，再补回内边距
          header: { margin: '0 -24px 0', padding: '0 24px 16px', borderBottom: '1px solid #f0f0f0' },
          footer: { margin: '0 -24px', padding: '12px 24px 0', borderTop: '1px solid #f0f0f0' },
        }}
        footer={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {/* footer 左侧：移入根目录（再次点击取消选择；已全在根目录时禁用） */}
            <div
              className={`move-target-item move-root-in-footer${moveTarget === '__root__' ? ' selected' : ''}${
                movePicker?.kind === 'group' && !movePicker.group.parentId
                  ? ' disabled'
                  : movePicker?.kind === 'file' && movePicker.files.every((f) => !f.group)
                    ? ' disabled'
                    : ''
              }`}
              onClick={() => {
                if (movePicker?.kind === 'group' && !movePicker.group.parentId) return
                if (movePicker?.kind === 'file' && movePicker.files.every((f) => !f.group)) return
                // 再次点击已选中的根目录 → 取消选择
                setMoveTarget((prev) => (prev === '__root__' ? null : '__root__'))
              }}
            >
              <HomeOutlined style={{ color: '#86909c', fontSize: 14 }} />
              <span>{t('project.rootDirectory')}</span>
              {moveTarget === '__root__' && <CheckOutlined style={{ color: '#1677ff' }} />}
            </div>
            <span style={{ flex: 1 }} />
            {/* footer 右侧：取消 / 移动 */}
            <Button onClick={() => setMovePicker(null)}>{t('project.cancel')}</Button>
            <Button type="primary" onClick={handleMoveFiles} disabled={!moveTarget}>
              {t('project.move.action')}
            </Button>
          </div>
        }
      >
        <div style={{ maxHeight: 480, overflow: 'auto' }}>
          <Tree
            treeData={treeRoots.map((n) => toTreeNode(n, movePicker?.kind === 'group' ? subtreeMap.get(movePicker.group.id) : undefined))}
            blockNode
            showIcon
            expandedKeys={Array.from(moveExpanded)}
            onExpand={(keys) => setMoveExpanded(new Set(keys.map(String)))}
            selectedKeys={moveTarget && moveTarget !== '__root__' ? [moveTarget] : []}
            onSelect={(keys, info) => {
              const key = info.node.key as string
              if (info.node.disabled) {
                setMoveTarget(null)
                return
              }
              if (!keys.includes(key)) {
                // 点击已选中节点 → 取消（保持可单选）
                setMoveTarget(null)
                return
              }
              setMoveTarget(key)
            }}
          />
        </div>
      </Modal>
      {/* 项目改名（受控表单：查重内联红字；服务端仍是最终校验，极端竞态冲突时 toast 且弹窗保持打开） */}
      <Modal
        title={t('project.renameTitle')}
        open={renameOpen}
        onOk={handleRenameProjectSubmit}
        onCancel={() => setRenameOpen(false)}
        confirmLoading={renaming}
        destroyOnHidden
      >
        <Form form={renameForm} layout="vertical" style={{ marginTop: 8 }}>
          <Form.Item
            name="name"
            label={t('project.namePlaceholder')}
            rules={[
              { required: true, message: t('project.nameRequired') },
              {
                validator: (_: unknown, value?: string) => {
                  const nm = value?.trim() ?? ''
                  const dup = renameDupPool.some((p) => p.name === nm && p.id !== project?.id)
                  return dup ? Promise.reject(new Error(localMessage('PROJECT.DUP_NAME'))) : Promise.resolve()
                },
              },
            ]}
          >
            <Input autoFocus maxLength={60} />
          </Form.Item>
        </Form>
      </Modal>

      {/* ⚠️ 2026-10-01 第 5 期三族删除：这里原来挂着两个弹窗——

          `ReportDatasetModal`（查看物化数据 `.dataset`）与 `ArtifactExportModal`（导出面板）。

          三族定义格式、物化数据与导出链路随第 5 期删掉，两个弹窗一并去了。 */}

    </div>
  )
}
