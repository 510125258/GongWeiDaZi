import { forwardRef, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { App, Button, Empty, Tooltip } from 'antd'
import { FileExcelOutlined, FilePptOutlined, FileWordOutlined, RobotOutlined } from '@ant-design/icons'
import {
  projectFileContentUrl,
  type ProjectFileItem,
  type ProjectGroup,
} from '@gongweidazi/local-api'
import { isHtmlDocKind, isHtmlDocName, isICanvasKind, isICanvasName } from '@gongweidazi/shared'
import {
  b64ToArrayBuffer,
  convertLegacyBytes,
  detectOfficeApps,
  hideCompanionWindow,
  legacyTargetOf,
  openCompanionWindow,
  realOpenOfficeFile,
} from '../client-api'
import { lazyUnlisten } from '../lib/tauri-listen'
import { getOrchestration } from '../orchestration'
import type { OfficeEngine, OfficeEngines } from '../lib/office-client'
import { TextViewer } from './TextViewer'
import { FileVersionModal } from './FileVersionModal'
import type { CodeEditorHandle } from './CodeEditorPreview'
import { MarkdownPreview } from './MarkdownPreview'
import { HtmlPreview } from './HtmlPreview'
import { htmlForPreview } from '../lib/html-preview'
import { ICanvasView } from './ICanvasView'
import { ICanvasEditor } from './ICanvasEditor'
import type { ICanvasEdit } from '../lib/use-i-canvas-doc'
import { ImageViewer } from './ImageViewer'
import { PreviewToolbar, type PreviewEditorHandle, type PreviewToolHandle, type PreviewToolMode, type PreviewToolState } from './PreviewToolbar'
import { FileKindIcon } from './FileKindIcon'
import { isCodeExt } from '../lib/lang'
import type { RunRecord } from '@gongweidazi/local-api'
// 报表设计器（2026-10-09 随报表编辑器一起恢复；doc/deck 那两套**没有**捞回来）
import { ReportDesigner, type DesignerMode } from './ReportDesigner'
import { loadReportLayout, type ReportLayoutSource } from '../lib/report-actions'
import { useTranslation } from 'react-i18next'
import { fetchAuthed } from '../lib/scheme-fetch'
import { LogoLoading } from './ui/LogoLoading'

const PreviewLoading = () => <LogoLoading variant="overlay" />

type CodeEditorComp = (typeof import('./CodeEditorPreview'))['CodeEditorPreview']
type PdfPreviewComp = (typeof import('./PdfPreview'))['PdfPreview']

/**
 * 代码编辑器(CodeMirror)/pdfjs(0.4MB) 只有真预览代码/PDF 文件时才用得到，但 ProjectPage 是静态 import 的，
 * 直接 import 会把这两个整包拖进启动包（实测主包 7.78MB 里 5.5MB 就是它们），而启动画面要等整张
 * 依赖图执行完才出得来——等于每次开客户端都先解析一遍代码编辑器。改成挂载后再动态 import：
 * 没打开过代码/PDF 预览就永远不下载这部分。
 * 不用 React.lazy：React 18 下 lazy 元素不把 ref 透传给解析出来的组件，而这两个都靠 ref 调命令式方法。
 */
const LazyCodeEditorPreview = forwardRef<CodeEditorHandle, Omit<React.ComponentProps<CodeEditorComp>, 'ref'>>(
  function LazyCodeEditorPreview(props, ref) {
    const [Comp, setComp] = useState<CodeEditorComp | null>(null)
    useEffect(() => {
      void import('./CodeEditorPreview').then((m) => setComp(() => m.CodeEditorPreview))
    }, [])
    return Comp ? <Comp {...props} ref={ref} /> : <PreviewLoading />
  },
)

/**
 * Office 查看器（docx / xlsx / pptx / csv / tsv）——`@silurus/ooxml`。
 * 动态 import 的写法与 `LazyPdfPreview` 同款：**静态 import 留在那个模块内部**才切得出独立 chunk
 * （不然三个格式的解析器 WASM 会跟着主包一起下来）。
 */
const LazyOoxmlView = (props: React.ComponentProps<typeof import('./OoxmlView').OoxmlView>) => {
  const [Comp, setComp] = useState<typeof import('./OoxmlView').OoxmlView | null>(null)
  useEffect(() => {
    void import('./OoxmlView').then((m) => setComp(() => m.OoxmlView))
  }, [])
  return Comp ? <Comp {...props} /> : <PreviewLoading />
}

const LazyPdfPreview = forwardRef<PreviewToolHandle, Omit<React.ComponentProps<PdfPreviewComp>, 'ref'>>(
  function LazyPdfPreview(props, ref) {
    const [Comp, setComp] = useState<PdfPreviewComp | null>(null)
    useEffect(() => {
      void import('./PdfPreview').then((m) => setComp(() => m.PdfPreview))
    }, [])
    return Comp ? <Comp {...props} ref={ref} /> : <PreviewLoading />
  },
)

/** 内容区：标题独立卡片（左侧图标+文件名，右侧通用工具条），所有预览控制都在标题栏，
 *  无右下角浮动工具条。
 *  office 分流：excel/csv/tsv/word/ppt 全部 → 引擎 HTML 预览（后端按 mtime 缓存）；
 *  图片/pdf/zip/other 拉原始内容；JSON/代码/Markdown/纯文本 各自预览组件自行拉全量内容。 */export function FilePreviewPanel({
  projectId,
  file,
  onClose,
  reloadToken,
  canvasEdit,
  reportRun,
  designToken,
  onReportRunChanged,
  onDesigningChange,
  reportPanelEl,
  projectFiles,
  projectGroups,
  onFilesChanged,
  onOpenFile,
}: {
  projectId: string
  file: ProjectFileItem
  onClose: () => void
  /** **外部**要求重读盘上字节的信号（数字一变就重拉）。
   *  与下面那个 `reloadKey`（版本回滚后自增）是两条路：那个由本组件自己发起，
   *  这个给宿主用——i 族画布的「开始转换」把文件整份重写了，宿主得让预览跟着刷新，
   *  而文件 id/名字都没变，不加这个信号预览区会一直显示转换前那一版。 */
  reloadToken?: number
  /** 画布文档的**编辑态**（宿主 `useICanvasDoc` 那一份）。
   *  `mode === 'edit'` 且读得到模型时，左区换成 `ICanvasEditor`（**不进 iframe** ——
   *  预览那个 iframe 是沙箱的，父级碰不到里面的 DOM，做不了选中/拖动）；否则走今天的 iframe。 */
  canvasEdit?: ICanvasEdit
  /** 这份产物对应的 run（宿主按 `reportRuns` 索引给）。**报表产物的三件套靠它认**：
   *  定义本体在树里那份 `.json`，但「导出 / 设计」都要回到 run（重渲染落在
   *  `<shareDir>/<runId>/out/`）。`undefined` = 这份文件不是任何报表产物的三件套。 */
  reportRun?: RunRecord
  /** 宿主递增 = 进设计器（树上的「设计报表」/「新建报表」）。用计数器不用布尔：连点两次也要能重进。 */
  designToken?: number
  /** 设计器保存后把新 run 交回宿主（产物索引随之更新，不然这一份 `reportRun` 还是旧的）。 */
  onReportRunChanged?: (run: RunRecord) => void
  /** 设计器开着 / 关了报给宿主（数字不变时不该触发）。
   *  宿主据此把右边那张**主 AI 面板收起来** —— 用户口径 2026-10-09：
   *  「配置面板要和 ick 一样替换掉主 AI 面板」（iCook 是同一栏换内容，见 `ProjectPage` 那一段）。 */
  onDesigningChange?: (designing: boolean) => void
  /** 右栏那个挂点：设计器把它的配置面板 portal 进去（见 `ReportDesigner` 那段注释） */
  reportPanelEl?: HTMLDivElement | null
  /** 右栏那张 AI 小卡片要的清单（**宿主**给，与 iCook 的 `CanvasAiCard` 同一份来源）。
   *  `projectFiles` 递的是**树里看得见的那一份**（宿主传 `visibleFiles`），不是 `project.files`。 */
  projectFiles?: ProjectFileItem[]
  projectGroups?: ProjectGroup[]
  onFilesChanged?: () => void
  onOpenFile?: (file: ProjectFileItem) => void
}) {
  const { t, i18n } = useTranslation()
  const { message } = App.useApp()
  const kind = file.kind
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const toolRef = useRef<PreviewToolHandle>(null)
  /** office 查看器（docx/xlsx/pptx/csv/tsv）吃的是**原始字节** */
  const [officeBytes, setOfficeBytes] = useState<ArrayBuffer | null>(null)
  /** legacy 转换后的**文件名**（`.doc` → `.docx`）：渲染器按后缀挑查看器，所以名字要跟着换 */
  const [officeName, setOfficeName] = useState<string | null>(null)
  const areaRef = useRef<HTMLDivElement>(null)
  const [toolState, setToolState] = useState<PreviewToolState>({})
  /** 本机 Office/WPS 安装状态（COM 探测；未知期间按钮置灰） */
  const [officeApps, setOfficeApps] = useState<OfficeEngines>()
  const [detecting, setDetecting] = useState(false)
  /** 正在打开中的引擎（点击即置位，立即禁用按钮防双击/防冲突） */
  const [pendingOpen, setPendingOpen] = useState<OfficeEngine | null>(null)
  /** 当前文件已真实打开的引擎（打开成功才置位；引擎关闭/切文件复位） */
  const [openedEngine, setOpenedEngine] = useState<OfficeEngine | null>(null)
  /** 伴生 AI 小窗是否可见（主窗/伴生窗独立 webview，经 Tauri 事件同步） */
  const [companionVisible, setCompanionVisible] = useState(false)
  /** 版本历史弹窗开关 */
  const [versionOpen, setVersionOpen] = useState(false)
  /** 回滚后重载计数：进加载 useEffect 依赖，强制重新拉取内容 */
  const [reloadKey, setReloadKey] = useState(0)
  /** **报表设计器的编辑态**（2026-10-09 随报表编辑器恢复）。
   *  读到了就顶掉预览体——与 i 族画布那条编辑态同一个姿势（预览那个 iframe 是沙箱的，
   *  父级碰不到里面的 DOM，拖动/选中/改属性都做不了）。`null` = 不在设计器里。 */
  const [layoutSource, setLayoutSource] = useState<ReportLayoutSource | null>(null)
  /** **报表设计器的撤销栈**（它住在设计器里）：设计器每帧把自己那份填进这个 ref，
   *  标志位一变就 tick 一下让这里重画 —— 那两枚按钮长在 `.preview-head` 这条标题栏里
   *  （用户口径 2026-10-09：「撤销/重做放到顶部标题栏中」，与 iCook 同一格）。 */
  const reportHistoryRef = useRef<PreviewEditorHandle | null>(null)
  const [reportHistoryTick, setReportHistoryTick] = useState(0)
  /** 设计器填完 ref 之后叫的这一声。**必须是稳定身份**（`useCallback([])`）：内联箭头每次渲染
   *  都是新的，而它在设计器那头是 effect 的依赖 —— 两个组件会互相催着渲染，跑到 25 帧/秒
   *  （2026-10-09 真机量到：静置 3 秒 DOM 被改 76 次、卡到滚动条都拖不动）。
   *  ⚠️ 设计器那头**另外**还加了 ref 兜底（见 `notifyHistoryRef`）：两边都稳，任一处漏了都不会复发。 */
  const bumpReportHistory = useCallback(() => setReportHistoryTick((n) => n + 1), [])

  /** 打开设计器：读树里那份定义 + 它挂着的源与数据集。
   *  读不到就只弹提示、**不进入编辑态**——进去也是一屏空白，不如在门口说清楚。 */
  const openDesigner = useCallback(async () => {
    if (!reportRun) return
    try {
      setLayoutSource(await loadReportLayout(reportRun))
    } catch (e) {
      message.error(`${t('ai.report.layout.loadFailed')}：${(e as Error).message}`)
    }
  }, [reportRun, t, message])

  /** 保存后把设计器的「源」换成**刚写下去的那一份**：重算过的 cube、回写的 `dataHash` 都在里面，
   *  「已保存」才名副其实。用的是交回来的新 run——首次保存会多出一份 `.dataset`，旧 run 的
   *  `outputFiles` 里还没有它，照旧那份读只会得到 cube=null + 「数据需要重算」，刚存完就报这个
   *  等于自己打自己的脸。换不回来就退回预览：留在设计器里就是对着旧 base 改，
   *  屏幕上那份数与盘上那份已经不是一回事。
   *
   *  🔴 **`keepOnFail`**（2026-10-17 用户：「又跳到了 AI 主面板中」——真机复现：AI 那一轮改的是
   *  `.irt` 快照、定义根本没动 ⇒ 这里读不到布局 ⇒ 旧行为把设计器整个关掉、右栏换回主 AI 面板）。
   *  **AI 那一轮**（`onOutputs`）读不到新定义是**常态**（它没产出报表，或只改了快照），这时
   *  **保留现在这份源**：设计器不动、文件也没被写坏，只是这一轮没有可读的新定义。
   *  设计器自己保存（`onSaved`）仍照旧退回预览 —— 那一趟文件是真写下去了，留着旧源才危险。 */
  const reloadDesignerSource = async (next: RunRecord, keepOnFail = false) => {
    try {
      setLayoutSource(await loadReportLayout(next))
    } catch (e) {
      if (!keepOnFail) setLayoutSource(null)
      message.error(`${t('ai.report.layout.loadFailed')}：${(e as Error).message}`)
    }
  }

  /** 宿主说「进设计器」（树上的「设计报表」/「新建报表」）：与工具条那颗同一件事，只是要等令牌。
   *  刚产出的文件得等一次树刷新才在本地出现，所以令牌先记着。 */
  const designTokenRef = useRef(0)
  /** **这一趟进设计器，先停在哪个模式**。两条入口的答案不一样，见下面两条 effect：
   *  自动进（点开一份 `.irt`）停**预览**——那是「先看看它长什么样」，与 iCook 打开 `.ick`
   *  同一个起步姿势（`IConfigPanel` 那边是 `canvasEdit.mode ?? 'preview'`）；
   *  点名进（树上「设计报表」）停**编辑**——那是「我要改它」，停下来才要多点一次。 */
  const [designerIntent, setDesignerIntent] = useState<DesignerMode>('edit')
  /** 自动进过的那一份（按文件 id 记）。见下面那条 effect 为什么要记。 */
  const autoOpenedRef = useRef('')

  /** 🔴 **换了一份预览文件 ⇒ 退出设计器**（用户口径 2026-10-09：「切换预览文件，右侧配置面板
   *  没有跟随切换」）。
   *
   *  少了这一条会同时坏两处，而且都很难看出来：
   *  ① `layoutSource` 是**上一份**报表读出来的，换了文件它还在 ⇒ 下面那句
   *     `onDesigningChange(!!layoutSource)` 永远收不回去，宿主一直把右栏摆在「设计器挂点」
   *     那一支上，而设计器本体因为 `reportRun` 已是 `undefined` 早卸载了 —— **右栏一片空白**；
   *  ② 换到**另一份报表**时更糟：设计器还在（`reportRun` 有值），于是它拿着 A 的源、
   *     顶着 B 的名字在画 —— 屏幕上说不通，日志里也留不下痕迹。
   *
   *  判据用**文件 id**：`file` 对象父级每渲染都是新的，拿它当依赖等于每帧清一次。
   *  位置在下面两条 effect **之前**：同一个批次里点「设计报表」时（`handlePreview` 换了文件
   *  且令牌 +1），先清再开，次序反了会把刚读进来的源清掉。 */
  useEffect(() => {
    setLayoutSource(null)
    reportHistoryRef.current = null
    autoOpenedRef.current = ''
  }, [file.id])

  /** **点开一份报表产物就进设计器**（用户口径 2026-10-09：「切到 irt 右侧还是 AI 主面板」）。
   *
   *  与 iCook 同一个姿势：右栏长什么，看**现在开着的是哪份文件** —— 开着 `.ick` 就出画布
   *  配置面板，开着 `.irt` 就该出这份报表的面板。原来只有「树上点设计报表」一条路，
   *  于是切到 `.irt` 时右栏还是 AI 主面板。
   *
   *  `reportRun` 有值 = 这是一份**有出处**的报表产物（树里那份快照，三件套找得到它的 run）。
   *  找不到 run 的老快照**不进**（进去了也读不出定义，只会在门口弹一句「读不到」）——
   *  右栏照旧是 AI 面板。
   *
   *  两条 guard：
   *  - `autoOpenedRef`：`reportRun` 是**异步**到位的（产物索引那一步），所以依赖里有它 ——
   *    不记一笔的话，它一到就再开一次。换文件时上面那条 effect 会把这一笔清掉。
   *  - `designToken` 还没认领时**让路**：同一个批次里点了「设计报表」，那条路要停在**编辑**；
   *    两条都开就是白读一遍 1.4MB 的定义与数据集。 */
  useEffect(() => {
    if (!reportRun) return
    if (autoOpenedRef.current === file.id) return
    if (designToken !== designTokenRef.current) return
    autoOpenedRef.current = file.id
    setDesignerIntent('preview')
    void openDesigner()
  }, [file.id, reportRun, openDesigner, designToken])

  useEffect(() => {
    if (!designToken || designToken === designTokenRef.current) return
    // reportRun 还没到（刚打开的文件、产物索引那一步还没渲染）就先记账不动：依赖里有 reportRun，
    // 它一到这个 effect 会再跑一次，那时才认这个 token
    if (!reportRun) return
    designTokenRef.current = designToken
    setDesignerIntent('edit')
    void openDesigner()
  }, [designToken, reportRun, openDesigner])

  /** 报给宿主的通道走 **ref**（与上面 `bumpReportHistory` 那条 `useCallback` 是同一族的理由：
   *  「宿主每渲染递进来一只新函数」不该变成这一栏的事）。
   *  这条尤其要紧 —— 卸载那条 effect 要是把 `onDesigningChange` 挂进依赖，它就会**每渲染清一次**，
   *  右栏跟着一帧一帧地在两面之间闪，见下一段。 */
  const notifyDesigningRef = useRef(onDesigningChange)
  notifyDesigningRef.current = onDesigningChange

  /** 设计器开着 = 右栏那张主 AI 面板要让位（见 `onDesigningChange` 的注释）。
   *  `layoutSource` 是这件事的唯一真源：读到源 = 人在设计器里，退回预览 = 让回去。 */
  useEffect(() => {
    notifyDesigningRef.current?.(!!layoutSource)
  }, [layoutSource])

  /** 🔴 **这一栏没了，也得把那面旗子收回去**（用户口径 2026-10-09：「关闭预览要恢复右侧AI主面板」）。
   *
   *  上面那条 effect 只在**活着**的时候说话 —— **卸载不重跑任何 effect**。于是关掉预览之后，
   *  宿主手里那面「设计器开着」一直举着，右栏照旧摆在「设计器挂点」那一支上，而挂点里什么都没有
   *  （设计器随这一支一起卸载了）——**右栏整片空白**，AI 面板也回不来。
   *  这正是上面「换了一份预览文件」那条注释里 ① 说的同一个坑，只是那次是换文件、这次是关门。
   *
   *  关掉预览走的就是这条路：`ProjectPage.handleClosePreview` 清空 `openFiles` ⇒ 没有 activeFile
   *  ⇒ 本组件卸载（预览那一档开关收起预览区也是同一个卸载）。所以这不是边角路径。
   *
   *  ⚠️ 依赖写 `[]`（配合上面的 ref）：挂 `onDesigningChange` 的话，宿主哪天递进来一个内联箭头，
   *  这条 cleanup 就会**每渲染跑一次**，右栏跟着一帧一帧地在两面之间闪 —— 而它防的是静默失效，
   *  自己变成静默失效就太亏了。 */
  useEffect(() => () => notifyDesigningRef.current?.(false), [])
  // 报表设计器的**编辑态**在上面（2026-10-09 恢复）；导出面板与导出下拉仍在宿主那一层
  // （ProjectPage 的树右键与预览工具条），这一页只管「在设计器里 / 在看预览」这两种形态。

  // HTML：走 iframe 渲染而非源码。按扩展名兜底——kind 是落库时算好并存下来的，
  // 这次新增 html kind 之前入库的老文件仍是 text，不兜底它们还会落到代码编辑器。
  // 判据在 shared 的后缀表里（`isHtmlDocKind` / `isHtmlDocName`）：**普通网页 + 报表那一族的
  // 产物快照**（`.irt`，更早那版是 `.html`）+ i 族画布（`.ick`）都算「一份完整 HTML 文档」，
  // ⚠️ 2026-10-09 删掉的 `.rptw`/`.rpt`/`.docw`/`.pptw` **不在里面**（那批文件落到「其他」，
  //    预览不再当网页渲染——这是那次删除的预期效果，不是漏配）。
  // 两条判据一个都不能少（kind 与名字可能不同步）。漏一个后缀 = 这里走错分支 = 预览空白。
  const isHTML = isHtmlDocKind(kind) || isHtmlDocName(file.name)
  // iCook 画布文档（`.ick`）：与普通网页一样是自包含 HTML，但它们**自带控制脚本**
  // （缩放 / 上报页面尺寸，见 `ocr-html.ts` 的 `CANVAS_SCRIPT`），所以另换一个预览体与工具条档位——
  // 普通网页那几个没有脚本，给它们同一条工具条只会得到两颗按了没反应的按钮。
  const isICanvas = isICanvasKind(kind) || isICanvasName(file.name)
  // JSON/代码/Markdown/纯文本：CodeEditorPreview / MarkdownPreview / TextViewer 自行拉全量内容，不走快照
  const isCodeEditor = !isHTML && (kind === 'json' || (kind === 'text' && isCodeExt(file.name)))
  const isTextPreview = kind === 'text' && !isCodeExt(file.name)
  // 旧版二进制（.xls/.doc/.ppt）：**2026-10-02 起可以收、也可以看**——预览前先转成带 X 的版本
  // （随包 LibreOffice，见下面那个 effect）。上传层那道"拒收"闸同日撤掉，两者是一件事的两半。
  const isLegacy = /\.(xls|doc|ppt)$/i.test(file.name)
  // csv/tsv 扩展名兜底：下线期间 agent 产出的 csv/tsv kind 可能仍是 other，按扩展名也走 office 预览
  const isCsvTsv = /\.(csv|tsv)$/i.test(file.name)
  // office 文件：全部走引擎预览（Excel/CSV/TSV/Word/PPT）——**legacy 也在内**（先转成带 X 的版本再看）
  const isOfficeView = kind === 'excel' || kind === 'csv' || kind === 'tsv' || kind === 'word' || kind === 'ppt' || isCsvTsv

  // 工具条模式：office 表格(excel/csv/tsv)=缩放；**word/ppt = pdf**；pdf=适配/缩放/翻页；
  // image=适配/缩放（图片+Markdown）；text=适配/缩放（txt/code）；binary=仅全屏/下载/关闭
  //
  // ⚠️ **word/ppt 归 `pdf`**：它们由 ooxml 的 `DocxScrollViewer` / `PptxScrollViewer` 连续滚动渲染，
  //    但工具条要的仍是**适配/缩放/翻页**（滚动档照样报 `topVisiblePage`/`pageCount`，
  //    「上/下一页」＝滚到相邻页）。表格那档才是 `office`（只给缩放）。
  //    （那三颗 Excel/WPS/AI 悬浮按钮仍只给表格：见下面 `toolMode === 'office'` 那个条件，
  //     伴随窗服务的本来就是工作簿，不是文档与演示。）
  const toolMode: PreviewToolMode = isOfficeView
    ? kind === 'word' || kind === 'ppt'
      ? 'pdf'
      : 'office'
    : kind === 'pdf'
      ? 'pdf'
      : kind === 'image' || kind === 'markdown'
        ? 'image'
        : isICanvas
          ? 'canvas'
          : isCodeEditor || isTextPreview
            ? 'text'
            : 'binary'

  useEffect(() => {
    let cancelled = false
    const ac = new AbortController()
    setBlobUrl(null)
    setFailed(false)
    setLoading(false)
    setToolState({})
    // 换文件时先把上一份的字节清掉：不然查看器会拿着**上一个文件**的字节重挂一次
    setOfficeBytes(null)
    setOfficeName(null)

    // office（docx / xlsx / pptx / csv / tsv）→ **原始字节**，交给 `@silurus/ooxml`。
    // 它在浏览器里自己解析（Rust/WASM）并画到 canvas：不经宿主、不落临时文件、不生成中间 PDF。
    if (isOfficeView) {
      setLoading(true)
      // legacy（`.doc/.xls/.ppt`，97–2003 二进制）：**先转成带 X 的版本**再交给同一个渲染器
      // （`@silurus/ooxml` 只认 OOXML）。转换在随包 LibreOffice 里跑，约 1~2 秒；
      // 原件一个字不动，转出来的字节只用于这一次预览。
      const legacyTarget = legacyTargetOf(file.name)
      if (legacyTarget) {
        convertLegacyBytes(file, legacyTarget)
          .then((r) => {
            if (cancelled) return
            setOfficeName(r.name)
            setOfficeBytes(b64ToArrayBuffer(r.dataB64))
          })
          .catch((e) => {
            if (cancelled) return
            setFailed(true)
            message.error(`${t('preview.readFileFailed', { name: file.name })}：${e instanceof Error ? e.message : String(e)}`)
          })
          .finally(() => {
            if (!cancelled) setLoading(false)
          })
        return () => {
          cancelled = true
          ac.abort()
        }
      }
      fetchAuthed(projectFileContentUrl(projectId, file.id), { signal: ac.signal })
        .then(async (blob) => {
          const buf = await blob.arrayBuffer()
          if (!cancelled) setOfficeBytes(buf)
        })
        .catch((e) => {
          if (!cancelled) {
            setFailed(true)
            message.error(`${t('preview.readFileFailed', { name: file.name })}：${e instanceof Error ? e.message : String(e)}`)
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }

    // 图片/pdf/html：拉原始内容供预览
    if (kind === 'image' || kind === 'pdf' || isHTML) {
      // 🔴 **i 族画布在编辑态不拉**：那份字节在编辑态根本没人看，而每次自动存盘都会把 blob 换一遍。
      //    换 blob 会让上面那份 `body` 短暂变成 null（那段 `if (!blobUrl) return null` 的早退），
      //    **编辑器整块被卸载重挂** —— 正在编辑的公式 chip、光标、撤销栈全没了
      //    （真机实测：改一个字，1.7 秒后编辑态自己消失，且**一个 blur 事件都没有** ⇒ 是重挂不是失焦）。
      //    切回预览时 `mode` 这个依赖会把它拉起来，而 `changeMode` 已经保证「先存完再切」——
      //    所以预览那份字节照样是新的（那条老 bug 的判据在 `canvasEdit.mode` 上，不在 `savedAt` 上）。
      // ⚠️ 早退**必须把 loading 收掉**：不收的话面板永远停在「加载中」，预览区整块不渲染 ——
      //    症状是「编辑器不见了」（这一版真机走查逮到的自伤）。
      if (isICanvas && canvasEdit?.mode === 'edit') {
        setLoading(false);
        return;
      }
      // 🔴 **报表设计器开着时也不拉**（与上面 iCook 那条同一个理由）：设计器读的是内存里那份
      //    `source`（预览体这一栏此刻渲染的是它，不是 `body`），而这份快照有 1.4MB ——
      //    每次保存都会整份换一遍：白拉，而且会在**文件正被改写的那一瞬间**偶发读失败，
      //    弹一句「读取 xxx 失败」（用户报的就是它，而他根本没在看预览）。
      //    ⚠️ 与 iCook 那条一样：早退**必须把 loading 收掉**，否则面板永远停在「加载中」。
      if (layoutSource && reportRun) {
        setLoading(false);
        return;
      }
      setLoading(true)
      fetchAuthed(projectFileContentUrl(projectId, file.id), { signal: ac.signal })
        .then(async (blob) => {
          if (cancelled) return
          // HTML 预览先补一只内存版 localStorage（沙箱 iframe 没有 allow-same-origin，
          // 页面读 localStorage 会抛 SecurityError 并中断整段渲染 —— 素材因此全不加载）。
          const out = isHTML ? await htmlForPreview(blob) : blob
          if (!cancelled) setBlobUrl(URL.createObjectURL(out))
        })
        .catch(() => {
          if (!cancelled) {
            setFailed(true)
            message.error(t('preview.readFileFailed', { name: file.name }))
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }

    return () => {
      cancelled = true
      ac.abort() // 取消在途请求：StrictMode 双跑/快速切文件时只让最后一次 effect 生效，避免双 blob 竞态
      setBlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev)
        return null
      })
    }
  }, [projectId, file.id, file.kind, file.name, isOfficeView, isLegacy, isHTML, kind, t, message, reloadKey, reloadToken,
      // **i 族画布**：盘上的字节被编辑态改过之后，预览这份 blob 得重拉 —— 靠 `mode` 那一格
      //（切到预览时拉一次）。⚠️ **别把 `savedAt` 也放进来**：那样每次自动存盘都会换一次 blob，
      //    而换 blob 会把编辑态整块卸载重挂（正在编辑的公式 chip 与光标当场没了）。
      isICanvas ? canvasEdit?.mode : null])

  const body = useMemo(() => {
    if (failed) return <Empty description={t('preview.failed')} style={{ marginTop: 48 }} />
    // office（excel / csv / tsv / word / ppt）→ **`@silurus/ooxml`**（Rust/WASM + Canvas，只读）。
    // 工具条那几个悬浮按钮（Excel/WPS/AI）不受影响：它们是伴随窗 COM 的入口，与预览引擎无关。
    if (isOfficeView) {
      // ⚠️ `key={file.id}`：切文件时整块卸载再重建。查看器是**命令式接管 DOM/canvas** 的库，
      //    就地 reconcile 会让 React 按自己的记账去删已经被它换掉的节点
      //    （踩过 `removeChild ... not a child of this node`）。
      if (!officeBytes) return null
      return (
        <div key={file.id} style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex' }}>
          <LazyOoxmlView
            handleRef={toolRef}
            bytes={officeBytes}
            name={officeName ?? file.name}
            onToolState={setToolState}
            onError={(m) => {
              setFailed(true)
              message.error(m)
            }}
          />
        </div>
      )
    }
    // HTML（AI 报表快照等）：自包含单文件，直接进沙箱 iframe 渲染（与 office HTML 预览同一姿态）
    if (isHTML) {
      // 🔴 **i 族画布的编辑态要先判**：它根本不看 blob（编辑态不拉字节，见上面那条早退），
      //    排在 `if (!blobUrl) return null` 后面的话，编辑态会因为「没有 blob」而整块返回 null
      //    —— 症状是**编辑器当场不见**（这一版真机走查逮到的自伤，两半都是）。
      // **编辑态不走 iframe**：预览那个 iframe 是 `sandbox="allow-scripts"`，父级读不到它的 DOM，
      // 选中/拖动/改尺寸都做不了。编辑态由 React 直接渲染（元素本体仍用落盘那份渲染
      // `elementHtml`，所以画布上看到的与存下去的一致）。
      if (isICanvas && canvasEdit?.mode === 'edit' && canvasEdit.model) {
        return (
          <ICanvasEditor
            model={canvasEdit.model}
            page={canvasEdit.page}
            selected={canvasEdit.selected}
            onSelect={canvasEdit.select}
            cellSel={canvasEdit.cellSel}
            onCellSel={canvasEdit.setCellSel}
            onEdit={canvasEdit.edit}
            onPage={canvasEdit.setPage}
            title={file.name}
            onUndo={canvasEdit.undo}
            onRedo={canvasEdit.redo}
            onTextSel={canvasEdit.setTextSel}
            zoom={canvasEdit.zoom}
          />
        )
      }
      if (!blobUrl) return null
      // i 族画布另走一个预览体：它要的是**有边界的视口**（iframe 铺满、内部滚），
      // 适配整页才算得出来；`HtmlPreview` 把高度让给文档本身，那种模式下适配恒等于 100%。
      if (isICanvas) {
        return <ICanvasView ref={toolRef} blobUrl={blobUrl} title={file.name} onToolState={setToolState} />
      }
      return (
        <HtmlPreview
          ref={toolRef}
          blobUrl={blobUrl}
          title={file.name}
          onToolState={setToolState}
        />
      )
    }
    if (isCodeEditor) {
      return (
        <LazyCodeEditorPreview
          ref={toolRef as unknown as React.Ref<CodeEditorHandle>}
          projectId={projectId}
          file={file}
          onToolState={setToolState}
        />
      )
    }
    if (isTextPreview) {
      return <TextViewer ref={toolRef} projectId={projectId} file={file} onToolState={setToolState} />
    }
    if (kind === 'markdown') {
      return <MarkdownPreview ref={toolRef} projectId={projectId} file={file} onToolState={setToolState} />
    }
    if (kind === 'image') {
      if (!blobUrl) return null
      return <ImageViewer ref={toolRef} blobUrl={blobUrl} name={file.name} onToolState={setToolState} />
    }
    if (kind === 'pdf') {
      if (!blobUrl) return null
      return <LazyPdfPreview ref={toolRef} blobUrl={blobUrl} onToolState={setToolState} />
    }
    if (kind === 'zip' || kind === 'other') {
      // 不支持类型：不拉内容（大文件白费带宽且 fetch 超限会盖掉提示），直接落"不支持+下载"块。
      // ⚠️ legacy（.xls/.doc/.ppt）**不在这里**——2026-10-02 起它们走 office 那条路（先转成带 X 的版本再看）
      return (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Empty description={file.kind === 'zip' ? t('preview.zipUnsupported') : t('preview.otherUnsupported')} />
        </div>
      )
    }
    return null
  }, [failed, isOfficeView, officeBytes, officeName, isLegacy, isCodeEditor, isTextPreview, isHTML, isICanvas, kind, blobUrl, file.name, projectId, file, t, i18n.language, canvasEdit])

  // 真实预览：检测本机 Office/WPS（COM），供悬浮按钮高亮/置灰
  useEffect(() => {
    if (!isOfficeView) return
    let alive = true
    setDetecting(true)
    detectOfficeApps()
      .then((apps) => {
        if (alive) setOfficeApps(apps)
      })
      .catch(() => {
        if (alive) setOfficeApps({ excel: false, word: false, ppt: false, wps: false, wps_word: false, wps_ppt: false })
      })
      .finally(() => {
        if (alive) setDetecting(false)
      })
    return () => {
      alive = false
    }
  }, [isOfficeView, file.id])

  // 伴生窗显示/隐藏事件（Rust open / hide / blank 广播；主窗与伴生窗是独立 webview）
  useEffect(
    () =>
      lazyUnlisten(() =>
        import('@tauri-apps/api/event').then(({ listen }) =>
          listen<boolean>('companion-visible-changed', (e) => setCompanionVisible(e.payload === true)),
        ),
      ),
    [],
  )

  // 引擎存活轮询：用户关掉 Excel/WPS 后复位按钮（连续两次判假才复位，避免瞬时 COM 忙误判）
  useEffect(() => {
    if (!openedEngine) return
    let alive = true
    let fails = 0
    const poll = async () => {
      try {
        const o = await getOrchestration()
        const ok = await o.office.engineAlive(openedEngine)
        if (!alive) return
        if (ok) {
          fails = 0
          return
        }
        fails += 1
        if (fails >= 2) {
          setOpenedEngine(null)
          setCompanionVisible(false)
          void hideCompanionWindow().catch(() => undefined)
        }
      } catch {
        /* 轮询失败忽略 */
      }
    }
    const iv = setInterval(poll, 1500)
    return () => {
      alive = false
      clearInterval(iv)
    }
  }, [openedEngine])

  // 切换文件：复位打开状态
  useEffect(() => {
    setOpenedEngine(null)
    setPendingOpen(null)
  }, [file.id])

  /** 用本机 Excel/WPS 打开文件（真实预览，COM），成功后打开伴生 AI 小窗。 */
  const realOpen = (app: OfficeEngine) => {
    setPendingOpen(app)
    realOpenOfficeFile(file, app)
      .then(() => {
        setOpenedEngine(app)
        setCompanionVisible(true)
        openCompanionWindow(app, file.path, projectId, file.group ?? '').catch(() => {
          setCompanionVisible(false)
          message.error(t('companion.openFailed', { defaultValue: '打开 AI 助手失败' }))
        })
      })
      .catch(() => message.error(t('preview.realOpenFailed', { name: file.name })))
      .finally(() => setPendingOpen(null))
  }

  /** 打开伴生 AI 小窗（当前文件已在 Excel/WPS 打开且窗口未显示时可开） */
  const openAiCompanion = () => {
    if (!openedEngine) {
      message.info(t('companion.openFirst', { defaultValue: '请先用 Excel/WPS 打开文件' }))
      return
    }
    setCompanionVisible(true)
    openCompanionWindow(openedEngine, file.path, projectId, file.group ?? '').catch(() => {
      setCompanionVisible(false)
      message.error(t('companion.openFailed', { defaultValue: '打开 AI 助手失败' }))
    })
  }

  /** 这份文件属于办公三族的哪一族（决定"用哪个应用打开"）；不是 office 就是 null。 */
  const officeFamily: 'sheet' | 'doc' | 'deck' | null =
    kind === 'excel' || kind === 'csv' || kind === 'tsv'
      ? 'sheet'
      : kind === 'word'
        ? 'doc'
        : kind === 'ppt'
          ? 'deck'
          : null
  /** 本族两颗按钮各自代表谁：MS 侧按族换应用，WPS 侧一律 `wps`（哪一族由 sidecar 按后缀分派）。 */
  const APP_OF: Record<
    'sheet' | 'doc' | 'deck',
    {
      ms: OfficeEngine
      msName: string
      msIcon: ReactNode
      msAvail: keyof OfficeEngines
      wpsName: string
      wpsAvail: keyof OfficeEngines
      msTitleKey: string
      wpsTitleKey: string
    }
  > = {
    sheet: { ms: 'excel', msName: 'Excel', msIcon: <FileExcelOutlined />, msAvail: 'excel', wpsName: t('preview.wpsSheet', { defaultValue: 'WPS 表格' }), wpsAvail: 'wps', msTitleKey: 'preview.realOpenExcel', wpsTitleKey: 'preview.realOpenWps' },
    doc: { ms: 'word', msName: 'Word', msIcon: <FileWordOutlined />, msAvail: 'word', wpsName: t('preview.wpsWriter', { defaultValue: 'WPS 文字' }), wpsAvail: 'wps_word', msTitleKey: 'preview.realOpenWord', wpsTitleKey: 'preview.realOpenWpsDoc' },
    deck: { ms: 'ppt', msName: 'PowerPoint', msIcon: <FilePptOutlined />, msAvail: 'ppt', wpsName: t('preview.wpsPresentation', { defaultValue: 'WPS 演示' }), wpsAvail: 'wps_ppt', msTitleKey: 'preview.realOpenPpt', wpsTitleKey: 'preview.realOpenWpsPpt' },
  }
  const engineBusy = pendingOpen != null || openedEngine != null
  const appInfo = officeFamily ? APP_OF[officeFamily] : null
  /** 「正在打开 / 已打开 / 没装 / 用它打开」四态 */
  const openTitle = (name: string, avail: boolean, key: string): string =>
    detecting
      ? t('preview.officeDetecting', { defaultValue: '正在检测本机 Office/WPS…' })
      : pendingOpen
        ? t('preview.opening', { defaultValue: '正在打开文件…' })
        : openedEngine
          ? t('preview.alreadyOpened', { defaultValue: '文件已打开，防止冲突' })
          : !avail
            ? t('preview.officeNotInstalled', { app: name })
            : t(key, { app: name, defaultValue: '用 {{app}} 打开' })
  const msTitle = appInfo ? openTitle(appInfo.msName, officeApps?.[appInfo.msAvail] === true, appInfo.msTitleKey) : ''
  const wpsTitle = appInfo ? openTitle(appInfo.wpsName, officeApps?.[appInfo.wpsAvail] === true, appInfo.wpsTitleKey) : ''
  const aiTitle = companionVisible
    ? t('preview.aiOpened', { defaultValue: 'AI 伴随窗已打开' })
    : openedEngine
      ? t('preview.aiOpen', { defaultValue: '打开 AI 伴随窗' })
      : t('preview.aiOpenFirst', {
          app: appInfo?.msName ?? 'Excel',
          defaultValue: '请先用 {{app}}/WPS 打开文件',
        })

  return (
    <div ref={areaRef} className="preview-area">
      <div className="preview-head">
        <div className="preview-title">
          <FileKindIcon kind={kind} size={16} />
          <span className="preview-title-text">{file.name}</span>
        </div>
        <PreviewToolbar
          // 设计态随三族一起去掉了，工具条恒按当前模式
          // （原先"设计时退成 binary 以收掉缩放与翻页"那条不再需要）
          mode={toolMode}
          handle={toolRef}
          state={toolState}
          // **i 族画布的编辑态**：撤销/重做走编辑器自己的历史栈，缩放也走它自己那份
          // （预留给 iframe 的 `toolRef` 在编辑态是空的，接了也没人应答 —— 见 PreviewToolbar 的 editor 注释）
          editor={
            isICanvas && canvasEdit?.mode === 'edit' && canvasEdit.model
              ? {
                  canUndo: canvasEdit.canUndo,
                  canRedo: canvasEdit.canRedo,
                  undo: canvasEdit.undo,
                  redo: canvasEdit.redo,
                  /* **一键整理**（用户口径 2026-10-17）：整份文档的批量手工操作，
                     见 `useICanvasDoc.tidy` / `lib/i-canvas-tidy.ts`。预览态没有 `editor`
                     这一份，所以那颗按钮只在编辑态出现。 */
                  tidy: canvasEdit.tidy,
                  cleanup: canvasEdit.cleanup,
                  restoreFonts: canvasEdit.restoreFonts,
                  mergeLines: canvasEdit.mergeLines,
                  zoomPct: Math.round(canvasEdit.zoom * 100),
                  zoomIn: canvasEdit.zoomIn,
                  zoomOut: canvasEdit.zoomOut,
                  resetZoom: canvasEdit.resetZoom,
                  /* 自适应页面 / 宽度也走编辑器自己那份（算的是 `.ice-viewport`）——
                     见 `useICanvasDoc.fitPage` 那段 */
                  fitPage: canvasEdit.fitPage,
                  fitWidth: canvasEdit.fitWidth,
                  fit: canvasEdit.fit,
                }
              : layoutSource && reportRun && reportHistoryTick >= 0 && reportHistoryRef.current
                ? { ...reportHistoryRef.current }
                : undefined
          }
          fullscreenTarget={areaRef}
          onClose={onClose}
          onVersionHistory={() => setVersionOpen(true)}
          // ⚠️ 2026-10-01 第 5 期三族删除：这里原来还有进设计器的入口、三族导出那颗下拉、
          //    以及设计态开关。三族设计器与导出链路随第 5 期删掉，工具条只剩预览自己的动作。
        />
      </div>
      {/* 真实预览：MS Office / WPS 悬浮按钮（预览加载完成后显示；表格/文档/演示三族都有）。
          检测未归时按钮置灰：`officeApps?.[…] !== true` 在未知期间为真。 */}
      {officeFamily && appInfo && !loading && (
        <div className="preview-real-open">
          <Tooltip placement="left" title={msTitle}>
            <span>
              <Button
                className={`preview-real-open-btn-${appInfo.ms}`}
                icon={appInfo.msIcon}
                loading={detecting}
                disabled={engineBusy || officeApps?.[appInfo.msAvail] !== true}
                onClick={() => realOpen(appInfo.ms)}
              >
                Office
              </Button>
            </span>
          </Tooltip>
          <Tooltip placement="left" title={wpsTitle}>
            <span>
              <Button
                className="preview-real-open-btn-wps"
                icon={appInfo.msIcon}
                loading={detecting}
                disabled={engineBusy || officeApps?.[appInfo.wpsAvail] !== true}
                onClick={() => realOpen('wps')}
              >
                WPS
              </Button>
            </span>
          </Tooltip>
          <Tooltip placement="left" title={aiTitle}>
            <span>
              <Button
                className="preview-real-open-btn-ai"
                icon={<RobotOutlined />}
                disabled={companionVisible}
                onClick={openAiCompanion}
              >
                AI
              </Button>
            </span>
          </Tooltip>
        </div>
      )}
      <div className="preview-body">
        {loading && <PreviewLoading />}
        {/* **报表设计器顶掉预览体**（2026-10-09 随报表编辑器恢复）：`layoutSource` 读到了 = 人正在
            改这份报表。保存**不跳走**：留在原地把「源」换成刚写下去的那一份（见 `reloadDesignerSource`），
            同时让预览体重挂一次——产物是同名同 id 覆盖写，不重拉就是旧内容还挂在 iframe 里。
            ⚠️ doc/deck 那两个设计器**没有**跟着回来（那两族已删）。 */}
        {layoutSource && reportRun ? (
          <ReportDesigner
            panelEl={reportPanelEl ?? null}
            initialMode={designerIntent}
            historyRef={reportHistoryRef}
            onHistoryChange={bumpReportHistory}
            // **这一份报表的身份**：只用来读写「这台机器上的」界面偏好 —— 上次看的是哪一页
            // （用户口径 2026-10-16：「报表编辑态选择了页面，再次打开还是原来的」）。用**文件 id**
            // 而不是路径：文件改名之后偏好还跟着它走。见 `lib/report-view-prefs.ts`。
            fileKey={`${projectId}:${file.id}`}
            ai={{
              projectId: reportRun.projectId,
              file,
              projectFiles: projectFiles ?? [],
              projectGroups: projectGroups ?? [],
              onOutputs: (next) => {
                onReportRunChanged?.(next)
                // AI 那一轮读不到新定义是常态（它改的是 `.irt` 快照时就是如此）⇒ 别关设计器
                void reloadDesignerSource(next, true)
              },
              onOpenFile: onOpenFile ?? (() => undefined),
              onFilesChanged: onFilesChanged ?? (() => undefined),
            }}
            run={reportRun}
            source={layoutSource}
            onSaved={async (next) => {
              setReloadKey((k) => k + 1)
              onReportRunChanged?.(next)
              await reloadDesignerSource(next)
            }}
          />
        ) : (
          body
        )}
      </div>
      {/* 版本历史弹窗（Modal portal 到 body）；回滚后关闭并强制重载当前预览 */}
      <FileVersionModal
        open={versionOpen}
        projectId={projectId}
        file={file}
        onClose={() => setVersionOpen(false)}
        onRestored={() => {
          setVersionOpen(false)
          setReloadKey((k) => k + 1)
        }}
      />
      {/* 分享弹窗（共用组件：查已有链接 / 选有效期生成 / 复制 / 取消） */}      {/* ⚠️ 2026-10-01 第 5 期三族删除：这里原来是 `ArtifactExportModal`（三族共用的导出面板，
          工具条那颗导出下拉与树右键的「导出 …」都开它）。三族导出链路随第 5 期删掉，面板一并去了。 */}
    </div>
  )
}
