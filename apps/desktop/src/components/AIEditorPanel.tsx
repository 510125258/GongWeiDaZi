import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { DragEvent, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  App,
  Button,
  Checkbox,
  Empty,
  Input,
  Modal,
  Pagination,
  Popconfirm,
  Select,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import type { MessageInstance } from 'antd/es/message/interface'
import { CloseOutlined, CopyOutlined, DeleteOutlined, DownOutlined, DownloadOutlined, EditOutlined, PauseOutlined, PlusOutlined, RobotOutlined, SearchOutlined, SendOutlined, SnippetsOutlined, StarFilled, StarOutlined, StopOutlined, UnorderedListOutlined, UpOutlined } from '@ant-design/icons'
import {
  cancelRun,
  createSession,
  deleteSession,
  getRun,
  getSession,
  importPastedCsv,
  listSessions,
  renameSession,
  saveSession,
  type AiSelectedFiles,
  type AiSessionSummary,
  type AgentTraceEntry,
  type ChatMessage,
  type ProjectFileItem,
  type ProjectGroup,
  type RunRecord,
} from '@gongweidazi/local-api'
import { FileKindIcon, fileKindLabel } from './FileKindIcon'
import { downloadProjectFile, downloadProjectFileBatch } from '../lib/fileDownload'
import { parseToCsv } from '../lib/paste-import'
import { i18n } from '../i18n'
import { AiConfigMissingError, getLlmRouting } from '../lib/llm-routing'
import { dshSessionIdOf, launchSpecFor } from '../lib/dsh'
import { dshClientTools } from '../lib/dsh-client-tools'
import type { DshConfirmRequest } from '../lib/dsh'
import type { ApprovalRequest } from '../lib/approval'
import { ConfirmModal } from './chat/ConfirmModal'
import { ApprovalModal } from './chat/ApprovalModal'
import { useStickToBottom } from '../lib/stick-to-bottom'
import { TREE_DRAG_MIME, fileIdsFromDrop } from '../lib/file-drag'
import { assistantSessionSuffixes } from '../lib/ai-session-name'
import { FilePickerModal } from './FilePickerModal'
import { panelOverlayContainer } from '../lib/overlay-container'
import { ChatMessageList, type ChatItem, type ChatAssistantItem, type ChatResultStatus } from './chat/ChatMessageList'
import { AgentTurnView } from './chat/AgentTurnView'
import { PlanView, countCheckboxSteps, cleanAiContent } from './chat/plan-view'
import { AiCancelledBubble, AiErrorAlert, TRUNCATED_PROMPT_DEFAULT, TRUNCATED_PROMPT_KEY } from './chat/ai-message'
import { LogoLoading } from './ui/LogoLoading'
import { getOrchestration } from '../orchestration'
import type { AgentSessionState } from '../lib/agent-session'

/** 字节数格式化：B/KB/MB */
function fmtBytes(bytes?: number): string {
  if (bytes == null) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 粘贴数据默认文件名：粘贴数据-<MMdd-HHmm>.csv */
function defaultPasteName(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${i18n.t('ai.paste.fileName', { defaultValue: '粘贴数据' })}-${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.csv`
}

const LEGACY_DISCARD_TEXT = '已取消该方案，请重新描述需求。'
function isDiscarded(m: { discarded?: boolean; content?: string }): boolean {
  return m.discarded === true || m.content === LEGACY_DISCARD_TEXT
}

/** 单文件超大错误：优先按持久化错误码识别（新 run）；老 run 无 errorCode 回退中文前缀（DB 存量行为不变） */
function isSingleFileOverError(r: { errorCode?: string; error?: string }): boolean {
  return r.errorCode === 'QUOTA.SINGLE_FILE_TOO_LARGE' || (r.error ?? '').includes('单个文件过大')
}

/** **授权模式**下服务端网关（llm-access）归类的 AI 错误码：自带 Key 的问题 + 授权到期。
 *  **只有这些码能给出差异化指引**——`source:'platform'` 时上游 401 报的是 LLM.CONFIG_INVALID
 *  （平台自身故障），不能渲染成「你的 Key 失效」。 */

/** 该错误码对应的修复动作：去模型配置页改 Key/模型 / 去充值页续费 / null（不给指引） */
// `errorAction` 搬去 `components/chat/error-action.ts` 了：AI 气泡里那个「这次没跑完」
// 也要用同一套（同一个上游错在两处出现，出路不能不一样）。

/** 说明与标题撞车时剥掉重复前缀：服务端原文常以本地化标题开头（「还没配置 API Key，请先到「模型」里配置」），
 *  与卡片标题同屏出现就是同一句话说两遍。只在前缀**逐字相同**时才剥，剥完连带吃掉一个分隔标点。 */
function dropTitlePrefix(title: string, detail: string): string {
  if (!title || !detail.startsWith(title)) return detail
  return detail.slice(title.length).replace(/^[\s，。：:、,.!！?？-]+/, '')
}

/** 复制文本到剪贴板（成功后提示；clipboard API 不可用时回退 textarea 选中复制） */
async function copyText(text: string, msg: MessageInstance, label?: string) {
  try {
    await navigator.clipboard.writeText(text)
    msg.success(label ? i18n.t('ai.copy.doneLabel', { label }) : i18n.t('ai.copy.done'))
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    try {
      document.execCommand('copy')
      msg.success(label ? i18n.t('ai.copy.doneLabel', { label }) : i18n.t('ai.copy.done'))
    } catch {
      msg.error(i18n.t('ai.copy.failed'))
    } finally {
      document.body.removeChild(ta)
    }
  }
}

/** 复制完整文件名到剪贴板 */
async function copyFileName(name: string, msg: MessageInstance) {
  await copyText(name, msg, name)
}

/** 解析文件所属文件夹路径（如 A/B；根级文件返回空串），供同名文件按文件夹区分/复制完整路径 */
function folderPathOf(groupId: string | undefined, groups: ProjectGroup[]): string {
  if (!groupId) return ''
  const byId = new Map(groups.map((g) => [g.id, g]))
  const parts: string[] = []
  let cur: ProjectGroup | undefined = groupId ? byId.get(groupId) : undefined
  while (cur) {
    parts.unshift(cur.name)
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return parts.join('/')
}

/** 是否媒体文件（图片/PDF）：混合文件检测用（处理输入不支持普通文件+图片混选，模板除外） */
function isMediaFile(f: ProjectFileItem): boolean {
  return /\.(png|jpe?g|gif|webp|bmp|pdf)$/i.test(f.name)
}

/** 方案卡片处理步骤：自定义序号列表（不用 antd Steps，避免纵向布局平分高度的空白） */
function PlanSteps({ steps }: { steps: string[] }) {
  return (
    <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column' }}>
      {steps.map((s, si) => (
        <div
          key={si}
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 10,
            paddingBottom: si === steps.length - 1 ? 0 : 8,
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 18,
              height: 18,
              borderRadius: '50%',
              background: '#1677ff',
              color: '#fff',
              fontSize: 12,
              lineHeight: 1,
              flexShrink: 0,
              // 首行文字行高 13*1.6≈20.8，圆点高 18 → marginTop=(20.8-18)/2≈1.4，圆点中心对齐首行文字中心
              marginTop: 1.4,
            }}
          >
            {si + 1}
          </span>
          <span style={{ fontSize: 13, lineHeight: 1.6, color: '#1f2329', minWidth: 0, wordBreak: 'break-word' }}>
            {s}
          </span>
        </div>
      ))}
    </div>
  )
}

/** 产出文件分页列表（上万文件时只渲染当前页）。
 *  `updatedIds` = 这一轮**就地更新**（覆盖了原有文件本体）的那几份：它们也在产出清单里，
 *  但对用户是「我那份被改了」而不是「又多了一份」——同一张列表上得看得出这个分别。 */
function OutputFilesList({
  files,
  updatedIds,
  onOpen,
}: {
  files: ProjectFileItem[]
  updatedIds?: Set<string>
  onOpen: (f: ProjectFileItem) => void
}) {
  const { t } = useTranslation()
  const [page, setPage] = useState(1)
  const pageSize = 50
  const start = (page - 1) * pageSize
  const slice = files.slice(start, start + pageSize)
  return (
    <div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minHeight: 240, maxHeight: 420, overflow: 'auto' }}>
        {slice.map((f) => (
          <div
            key={f.id}
            onClick={() => onOpen(f)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 12px',
              borderRadius: 8,
              background: '#fafafa',
              border: '1px solid #f0f0f0',
              cursor: 'pointer',
              transition: 'background 0.15s',
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = '#f0f5ff')}
            onMouseLeave={(e) => (e.currentTarget.style.background = '#fafafa')}
          >
            <FileKindIcon kind={f.kind} size={16} />
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', display: 'flex', alignItems: 'center' }}>
              <Tooltip title={f.name}>
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13, color: '#1f2329' }}>
                  {f.name}
                </span>
              </Tooltip>
              {updatedIds?.has(f.id) ? (
                <Tag color="blue" style={{ flex: 'none', marginLeft: 6, marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}>
                  {t('ai.files.updated')}
                </Tag>
              ) : null}
            </span>
            <span style={{ fontSize: 12, color: '#86909c', whiteSpace: 'nowrap' }}>{fileKindLabel(f.kind)}</span>
            <span style={{ fontSize: 12, color: '#b0b6bf', whiteSpace: 'nowrap' }}>{fmtBytes(f.size)}</span>
          </div>
        ))}
      </div>
      {files.length > pageSize && (
        <div style={{ marginTop: 10, textAlign: 'right' }}>
          <Pagination
            size="small"
            current={page}
            pageSize={pageSize}
            total={files.length}
            showSizeChanger={false}
            showTotal={(total) => t('ai.files.total', { count: total })}
            onChange={setPage}
          />
        </div>
      )}
    </div>
  )
}

/** 已选文件行（处理/样本/模板三 Tab 共用）：点击在右侧打开、复制文件名、尾部可挂样本模式/移除操作 */
function SelectedFileChip({
  f,
  onOpen,
  onCopy,
  leading,
  trailing,
  folderPath,
  isTemplate,
  onToggleTemplate,
  canBeTemplate,
}: {
  f: ProjectFileItem
  onOpen: (f: ProjectFileItem) => void
  onCopy: (name: string) => void
  /** 行首插槽（多选 Checkbox 等） */
  leading?: ReactNode
  trailing?: ReactNode
  /** 文件所属文件夹路径（如 A/B；根级为空）。同名文件来自不同文件夹时用于区分，复制携带完整路径 */
  folderPath?: string
  /** 是否标记为目标格式模板（0-1，单选） */
  isTemplate?: boolean
  /** 标记/取消模板 */
  onToggleTemplate?: () => void
  /** 是否可设为模板（图片/PDF 不可，灰显） */
  canBeTemplate?: boolean
}) {
  const full = folderPath ? `${folderPath}/${f.name}` : f.name
  const { t } = useTranslation()
  return (
    <div
      key={f.id}
      onClick={() => onOpen(f)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '8px 12px',
        borderRadius: 8,
        background: isTemplate ? '#fffbe6' : '#fafafa',
        border: isTemplate ? '1px solid #f5d463' : '1px solid #f0f0f0',
        cursor: 'pointer',
        transition: 'background 0.15s',
      }}
      onMouseEnter={(e) => (e.currentTarget.style.background = isTemplate ? '#fff7d6' : '#f0f5ff')}
      onMouseLeave={(e) => (e.currentTarget.style.background = isTemplate ? '#fffbe6' : '#fafafa')}
    >
      {leading}
      <FileKindIcon kind={f.kind} size={16} />
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', display: 'flex', alignItems: 'center' }}>
        <Tooltip title={full}>
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13, color: '#1f2329' }}>
            {folderPath ? (
              <>
                <span style={{ color: '#86909c' }}>{folderPath}/</span>
                {f.name}
              </>
            ) : (
              f.name
            )}
            {isTemplate && (
              <span style={{ marginLeft: 6, fontSize: 11, color: '#b8860b', border: '1px solid #f5d463', borderRadius: 4, padding: '0 4px', background: '#fffbe6' }}>
                {t('ai.files.templateBadge')}
              </span>
            )}
          </span>
        </Tooltip>
      </span>
      <span style={{ fontSize: 12, color: '#86909c', whiteSpace: 'nowrap' }}>{fileKindLabel(f.kind)}</span>
      <span style={{ fontSize: 12, color: '#b0b6bf', whiteSpace: 'nowrap' }}>{fmtBytes(f.size)}</span>
      <CopyOutlined
        onClick={(e) => {
          e.stopPropagation()
          onCopy(full)
        }}
        style={{ fontSize: 14, color: '#86909c', cursor: 'pointer', flexShrink: 0 }}
      />
      {canBeTemplate === false && !isTemplate ? (
        <Tooltip title={t('ai.files.templateNoMedia')}>
          <span
            style={{ fontSize: 14, color: '#d9d9d9', cursor: 'not-allowed', flexShrink: 0, display: 'inline-flex', alignItems: 'center', padding: '0 6px' }}
          >
            <StarOutlined />
          </span>
        </Tooltip>
      ) : (
        <Tooltip title={isTemplate ? t('ai.files.unsetTemplate') : t('ai.files.setTemplate')}>
          <Button
            type="text"
            size="small"
            icon={isTemplate ? <StarFilled style={{ color: '#f5a623' }} /> : <StarOutlined />}
            onClick={(e) => {
              e.stopPropagation()
              onToggleTemplate?.()
            }}
            style={{ flexShrink: 0 }}
          />
        </Tooltip>
      )}
      {trailing}
    </div>
  )
}

interface AIEditorPanelProps {
  projectId: string
  /** 当前勾选的输入文件（对象数组，可空——AI 可从 0 创建） */
  selectedFiles: ProjectFileItem[]
  /** 模板文件（目标格式参考，0-1 个） */
  selectedTemplateFiles: ProjectFileItem[]
  /** **追加**若干文件进处理列表（**合并**语义，不动已选的）。
   *  目录树把文件拖到「文件列表」卡片上就走它——与树行菜单「加入对话」是同一条路。 */
  onAddFiles?: (ids: string[]) => void
  /** 选文件的候选：**树里看得见的那一份**（报表那两件套——定义 `.json` / 物化数据 `.dataset`
   *  ——不在里面，它们在树里本就不单独成行）。只有「添加文件」那个框列它，别处一律不看。 */
  projectFiles: ProjectFileItem[]
  /** 项目分组（供模板选择器渲染与左侧一致的分组树） */
  projectGroups: ProjectGroup[]
  /** 处理文件变更（文件 tab 弹窗确认时整体替换） */
  onProcessFilesChange: (ids: string[]) => void
  /** 移除单个处理文件（文件 tab 内 X 按钮） */
  onRemoveProcessFile: (fileId: string) => void
  /** 模板文件变更（0-1） */
  onTemplateFilesChange: (ids: string[]) => void
  /** AI 会话切换：恢复该会话上次勾选的输入文件（含存库恢复 + 刷新待存勾选） */
  onSessionChange: (sessionId: string, stored: AiSelectedFiles, storedModes?: Record<string, 'sample' | 'full'>) => void
  /** 点击产出文件：在主工作区打开（等价于点击左侧文件行）；面板保持打开，便于边对照边继续编辑 */
  onOpenFile: (file: ProjectFileItem) => void
  /** 运行完成时触发：刷新左侧列表以呈现 AI 产出的新分组/文件 */
  onFilesChanged: () => void
  /** 运行成功完成时触发：把 run 的产出文件（含分组）增量并入项目文件树，不整树重拉 */
  onRunOutputs?: (run: RunRecord) => void
  /** 🔴 **底部小卡片模式**（画布右栏那一张，用户口径：「底部和 AI 面板那样添加一个小卡片，
   *  支持通过 AI 对话来创建或修改内容」）：**同一套会话与 run 机制**，只是不摆会话栏与文件卡 ——
   *  输入文件由调用方钉死成「当前这份画布」。
   *  ⚠️ 是**同一个组件**、不是抄一份：抄一份就等于两份 run 逻辑各自漂（审批弹窗、取消、
   *     计费闸、轮询各有一套），而那正是这个仓反复吃亏的地方。 */
  mini?: boolean
  /** **mini 模式那两句文案**（可选）：默认是 iCook 那几句（`icanvas.ai.*`）。
   *  报表设计器挂的是同一个组件，但它说的不是「画布/加题/换纸」——那几句得能换。 */
  miniEmpty?: string
  miniPlaceholder?: string
  /** 钉住会话（按**名字**找，找不到就建一个）。给了它就不走「挑最近那个会话」那条路 ——
   *  底部小卡片要的是**跟这份文件绑定的那条对话**：混进用户那场主对话里的话，
   *  小卡片上那几行迷你记录全是别的事，而用户的主对话里又混进一堆画布改稿的指令。 */
  sessionName?: string
  /** 开跑**之前**走一趟（mini 模式给「先把画布没落盘的改动冲下去」用，见 `ICanvasEdit.flush`）。
   *  抛错就**不开跑**（宁可什么都不发生，也别让模型读到半份文件）。 */
  beforeSend?: () => Promise<void> | void
  /** **每一轮附加给模型的上下文**（不进聊天气泡，只进发给模型的 text）。
   *  底部小卡片用它：报表那边贴一段**定义摘要**（数据源与列、每张卡取了哪几列）——
   *  输入文件只有 `.irt` 快照、里面没有列名，模型会回头要数据源（见 `report-ai-context`）。 */
  contextOf?: () => string | Promise<string>
  /** **工作区附加文件**（不进项目树，但备料进 `inputs/`、收工时变了就**原地写回**）。
   *  报表定义 `.json` 走这条：树里只有 `.irt` 快照，而 AI 要改的是定义本身。 */
  extraInputs?: { name: string; path: string }[]
}

type RunMap = Record<string, RunRecord>

/** mini 模式只看最近这几条（小卡片那点高度装不下整场对话；要看全的去 AI 面板）。 */
const MINI_MESSAGE_WINDOW = 6

/** 会话式 AI Editor：多会话（新建/切换/重命名/删除）→ 描述需求 → AI 复述方案 → 确认 → 后台生成+执行 → 产出文件链接 */
/** 面板对外的**句柄**：目前只有「清空聊天记录」（画布底部那张小卡片的标题栏要用）。
 *
 *  ⚠️ 逻辑必须住在这里：会话状态、落库、过程区（runs/agentStates）都在这儿 ——
 *  在外面另写一份「清空」必然与这里漂（这个仓吃过两套逻辑各自漂的老账）。 */
export interface AIEditorPanelHandle {
  /** 清空**当前会话**的聊天记录。返回 `false` = 正在生成、没清（调用方去提示）。 */
  clearHistory: () => boolean;
}

export const AIEditorPanel = forwardRef<AIEditorPanelHandle, AIEditorPanelProps>(function AIEditorPanel({
  projectId,
  selectedFiles,
  onAddFiles,
  selectedTemplateFiles,
  projectFiles,
  projectGroups,
  onProcessFilesChange,
  onRemoveProcessFile,
  onTemplateFilesChange,
  onSessionChange,
  onOpenFile,
  onFilesChanged,
  onRunOutputs,
  mini = false,
  miniEmpty,
  miniPlaceholder,
  sessionName,
  beforeSend,
  contextOf,
  extraInputs,
}: AIEditorPanelProps, ref: React.ForwardedRef<AIEditorPanelHandle>) {
  const { t, i18n } = useTranslation()
  /** 中文界面把计数做成「全部」内嵌小胶囊；其它语言沿用文案里的 ({{count}}) 占位、由 i18next 插值成文本 */
  const zhUi = (i18n.language || 'zh-CN').toLowerCase().startsWith('zh')
  const { message } = App.useApp()
  const [sessions, setSessions] = useState<AiSessionSummary[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const activeIdRef = useRef<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [loading, setLoading] = useState(false)
  const [input, setInput] = useState('')
  const [planning] = useState(false)
  const [running, setRunning] = useState(false)
  /** 媒体续跑在途的 runId（continue 按钮 loading 只跟自己的 run） */
  // 「方案修订在途」那个 state 随 `handleRevise` 一起没了（第 3 期换源：确认在桥上挂起，
  // 补充的那句话直接交回同一个 turn，不再有"另起一个 run 重放"这件事）。
  const [runs, setRuns] = useState<RunMap>({})
  /**
   * 每个 本地 Agent run 的**实时会话状态**（过程区的数据源）。
   *
   * 为什么不复用 `runs`：`runs` 是**落库的审计行**（靠轮询/落库才更新），而这一份是**事件流**
   * ——工具卡、流式草稿、权限三件套都在里面，刷新率完全不同。本地 Agent 的那一轮在**进程内**跑，
   * 所以它**不需要轮询**（方案 §2.7 的边界就挂在 `turn/end` + `session.status: idle` 上）。
   */
  const [agentStates, setAgentStates] = useState<Record<string, AgentSessionState>>({})
  /** 模型请求关键节点确认时的弹窗请求（非空 = 展示确认窗） */
  const [confirmReq, setConfirmReq] = useState<DshConfirmRequest | null>(null)
  /** 模型申请授权时的弹窗请求（非空 = 展示授权窗） */
  const [approvalReq, setApprovalReq] = useState<ApprovalRequest | null>(null)
  /** 当前会话引用的 runId 集合（会话隔离：其它会话的 run 不参与本会话的待确认判定/修订重定向，
   *  避免「旧会话的 pendingConfirm run」把新会话输入的新需求误判成对旧 run 的方案修订、消息串到新会话） */
  const sessionRunIds = useMemo(() => new Set(messages.map((m) => m.runId).filter(Boolean) as string[]), [messages])
  /** 是否存在当前会话的待确认 agent run（确认卡出现时输入框不禁用——用户可直接输入新提示词作修改指令） */
  const hasPendingConfirm = Object.values(runs).some((r) => r.status === 'running' && !!r.pendingConfirm && sessionRunIds.has(r.id))
  // running 派生：只要有任何活跃 run（pending/running/paused）即为 true——
  // 并发下多个 run 时，一个结束不会让全局 running 变 false（避免输入框提前解锁、误发新 run 撞并发上限）
  useEffect(() => {
    setRunning(Object.values(runs).some((r) => r.status === 'pending' || r.status === 'running' || r.status === 'paused'))
  }, [runs])
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameTargetId, setRenameTargetId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renaming, setRenaming] = useState(false)
  /** 会话下拉批量勾选：复选框选中的会话 id 集合（底部全选/删除用） */
  const [checkedSessionIds, setCheckedSessionIds] = useState<string[]>([])
  const [showAllFiles, setShowAllFiles] = useState(false)
  /** 处理文件完整列表对话框：搜索关键字 */
  const [allFilesKeyword, setAllFilesKeyword] = useState('')
  /** 处理文件完整列表对话框：多选删除勾选的 id */
  const [deleteSelected, setDeleteSelected] = useState<Set<string>>(new Set())
  /** 已选文件区（三 Tab）收起/展开：收起仅留一行摘要，节省面板空间 */
  const [filesCollapsed, setFilesCollapsed] = useState(false)
  /** 目录树拖到「文件列表」上时高亮一下，让人知道"松手就是加进来" */
  const [filesDropActive, setFilesDropActive] = useState(false)
  /** 对话产出文件分页查看弹窗：当前查看的产出文件列表 */
  const [viewOutputs, setViewOutputs] = useState<{ runId: string; files: ProjectFileItem[] } | null>(null)
  /** 粘贴数据导入弹窗：表格文本 + 可选文件名 */
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [pasteName, setPasteName] = useState('')
  const [pasting, setPasting] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const bottomRef = useRef<HTMLDivElement | null>(null)
  /** 贴底跟随（`lib/stick-to-bottom.ts`）：运行中流式文字/新步骤都会跟到底，
   *  但**用户往上翻历史时停住不拉他**（用户 2026-10-04 口径）。 */
  const { setBox: setStickBox, stickNow } = useStickToBottom()
  // 消息持久化串行队列：连续 persist 合并成按序保存，避免 patchMsg/appendMsg 并发覆盖丢数据。
  // **按会话分槽**（Map）：早先是单槽，后一次 persist 会把整格覆盖掉；两次 persist 属于不同会话
  // 时（报表修订跑在原会话、而用户已切到别的会话），先排队的那条就凭空消失，且被写的会话恰好
  // 拿到另一会话的数组。bubble 一丢，会话里再没有 runId 指向那条 run——确认卡永远回不来。
  const persistPendingRef = useRef(new Map<string, ChatMessage[]>())
  const persistSavingRef = useRef(false)

  /** 保存消息到当前会话，并把该会话的摘要实时重排（按最近更新降序）。
   *  串行化：同一会话的多次持久化排队按序发送，后一次总是带上最新的完整消息数组，
   *  避免 patchMsg/appendMsg 连续触发并发请求、旧数组后到覆盖新数组导致丢消息。 */
  const persist = useCallback(
    (msgs: ChatMessage[]) => {
      const id = activeIdRef.current
      if (!id) return
      const flush = async () => {
        while (persistPendingRef.current.size > 0) {
          const head = persistPendingRef.current.entries().next()
          if (head.done) break
          const [sid, next] = head.value
          persistPendingRef.current.delete(sid)
          try {
            const s = await saveSession(projectId, sid, next)
            setSessions((prev) =>
              prev
                .map((x) =>
                  x.id === s.id ? { ...x, updatedAt: s.updatedAt, messageCount: s.messages.length } : x,
                )
                .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
            )
          } catch {
            // 网络失败不重试，等下次 persist 覆盖
          }
        }
        persistSavingRef.current = false
      }
      if (persistSavingRef.current) {
        // 已有请求在飞：缓存最新数据，飞完立即续传（同会话覆盖旧值，取最新）
        persistPendingRef.current.set(id, msgs)
      } else {
        persistSavingRef.current = true
        persistPendingRef.current.set(id, msgs)
        void flush()
      }
    },
    [projectId],
  )

  /* **清空当前会话的聊天记录**（用户口径 2026-10-09：「右侧 AI 小面板标题栏右侧添加清空按钮，
     可以清空聊天记录，要添加二次确认」）。
     · **会话留着**（小卡片那条是**按名字钉住**的，删了下次还得重建），只把消息清空并落库；
     · 屏上的过程区与结果卡一并收掉（`runs`/`agentStates` 只清**本会话**那几个 run，
       别的会话的状态照旧 —— 它们是按 runId 存的）；
     · ⚠️ **正在生成时不清**：那一轮的结果/状态回调还会把消息写回来，清了个寂寞。
       这种情况返回 false，让调用方去说一句（提示语在调用方，因为它有 message 上下文）。 */
  const clearHistory = useCallback((): boolean => {
    if (running) return false
    setMessages([])
    setRuns((prev) => {
      const next = { ...prev }
      for (const id of sessionRunIds) delete next[id]
      return next
    })
    setAgentStates((prev) => {
      const next = { ...prev }
      for (const id of sessionRunIds) delete next[id]
      return next
    })
    persist([])
    return true
  }, [running, sessionRunIds, persist])
  useImperativeHandle(ref, () => ({ clearHistory }), [clearHistory])

  const appendMsg = useCallback(
    (msg: ChatMessage) => {
      setMessages((prev) => {
        const next = [...prev, msg]
        persist(next)
        return next
      })
    },
    [persist],
  )

  const patchMsg = useCallback(
    (id: string, patch: Partial<ChatMessage>) => {
      setMessages((prev) => {
        const next = prev.map((m) => (m.id === id ? { ...m, ...patch } : m))
        persist(next)
        return next
      })
    },
    [persist],
  )

  const startPolling = useCallback(
    (runId: string) => {
      // 上次已并入左侧树的产出数：running/paused 期间只在文件数增长时并入，避免每 2s 拉一次项目
      let lastMergedCount = 0
      const tick = async () => {
        try {
          const r = await getRun(runId)
          // 会话隔离：run 属于其它会话（用户已切走）→ 停止该 run 的轮询，
          // 避免旧会话 run 的 pendingConfirm/状态污染新会话的 runs 与待确认判定。
          //
          const mine = r.sessionId === activeIdRef.current
          if (r.sessionId && !mine) return
          setRuns((prev) => ({ ...prev, [runId]: r }))
          if (r.status === 'done' || r.status === 'failed' || r.status === 'cancelled') {
            setRunning(false)
            if (r.status === 'done') {
              onRunOutputs?.(r)
            } else if (r.status === 'failed') {
              // 失败可能有半成品产出，刷新树同步；取消不产出文件，不刷新（避免误展开全树）
              onFilesChanged()
            }
            return
          }
          // 逐页识别中：已落库的产出文件增量并入左侧树（后端每页 addFile，前端随之显示）
          const n = r.outputFiles?.length ?? 0
          if (n > lastMergedCount) {
            lastMergedCount = n
            onRunOutputs?.(r)
          }
          timerRef.current = setTimeout(tick, 2000)
        } catch {
          timerRef.current = setTimeout(tick, 3000)
        }
      }
      tick()
    },
    [onFilesChanged, onRunOutputs],
  )

  /** 加载某会话的消息 + 恢复历史 run 状态。竞态守卫：响应迟到且已切换到别的会话则丢弃 */
  const loadSession = useCallback(
    async (id: string) => {
      const leaving = activeIdRef.current
      if (leaving && leaving !== id) {
        // **一个进程一个会话**：先把旧 dsh 进程停掉，否则下一轮会撞「dsh 已在运行」，
        // 或者拿旧会话的上下文继续答。只有**真的换了**才停：同一会话重复加载不该杀掉活着的进程。
        void getOrchestration()
          .then((o) => o.runs.endDshSession(dshSessionIdOf(leaving)))
          .catch(() => undefined)
      }
      activeIdRef.current = id
      setActiveId(id)
      setMessages([])
      setRuns({})
      try {
        const s = await getSession(projectId, id)
        if (activeIdRef.current !== id) return
        setMessages(s.messages)
        // 换会话＝换了一整屏新内容：**强制到底**（这时"到底"是用户明确的意图，
        // 不该被"他刚在上一屏翻过历史"挡住）
        stickNow()
        // 恢复该会话上次勾选的输入文件（处理/模板两 Tab + 模式，含存库恢复）
        onSessionChange(
          id,
          {
            processIds: s.aiSelectedFileIds ?? [],
            sampleIds: [],
            templateIds: s.aiSelectedTemplateFileIds ?? [],
          },
          s.aiSelectedFileModes,
        )
        const ids = s.messages.map((m) => m.runId).filter(Boolean) as string[]
        if (ids.length > 0) {
          Promise.all(ids.map((rid) => getRun(rid).catch(() => null))).then((rs) => {
            if (activeIdRef.current !== id) return
            const map: RunMap = {}
            rs.forEach((r) => {
              if (r) map[r.id] = r
            })
            // **不是** setRuns(map)：这次 getRun 扇出通常比 runScript 慢回来，直接覆盖会把刚发起的
            // 修订 run 挤出去（确认卡随之不出现，靠 2 秒轮询才自愈）。保留已有条目、库里那份更新。
            setRuns((prev) => ({ ...prev, ...map }))
            // 未完成的 run 继续轮询（paused 也要轮询：等继续/取消状态变化）
            for (const r of rs) {
              if (r && (r.status === 'pending' || r.status === 'running' || r.status === 'paused')) startPolling(r.id)
            }          })
        }
      } catch {
        if (activeIdRef.current === id) message.error(t('ai.sess.loadFailed'))
      }
    },
    [projectId, startPolling, onSessionChange],
  )

  // 挂载时（即面板打开时）：加载会话列表，选最近会话；无会话则自动新建一个
  /** **`loadSession` 的最新一份**（放 ref 里给「挑会话」那个 effect 用）。
   *  🔴 为什么不让 effect 直接依赖它：它的身份**跟着 props 里的回调变**，而画布那边随便改点什么
   *  （每敲一个字、每次存盘、每 5 秒一次的外围刷新）都会让整页重渲染 ⇒ effect **每帧重跑**
   *  ⇒ `listSessions` + `loadSession`（里面先 `setMessages([])`）⇒ 底部小卡片的对话一闪一闪、
   *  进度圈一冒一收（用户口径：「不要一直刷新」／「好像总在刷新一样」）。
   *  放进 ref 之后，这个 effect 只认**真正该重挑的那几件事**：换了项目 / 换了那份文件 / 换了语言。
   *  ⚠️ 另：**别再用「按 key 记一下跑过没」那种 ref 守卫** —— 清理时清记号会被自己的重跑打穿、
   *  不清记号又会被 React 18 StrictMode 的「挂载→卸载→再挂载」挡在门外（一个会话都载不进来）。 */
  const loadSessionRef = useRef(loadSession)
  loadSessionRef.current = loadSession
  /** **底部小卡片那条会话的名字末尾**（「<文件名> · 画布助手」里 `{{name}}` 之后那截）。
   *  用它把「画布助手」那几条认出来 —— 主面板挑会话时要**跳过**它们（见下面那个 effect）。
   *  ⚠️ 判据与目录树**同一份**（`isAssistantSessionName`）—— 那边用它不显示这些会话留下的空文件夹。 */
  const assistantSuffixes = useMemo(
    () =>
      assistantSessionSuffixes(
        t('icanvas.ai.sessionName', { defaultValue: '{{name}} · 画布助手' }),
        // 报表设计器底部那张小卡片的会话（2026-10-17：漏了它，主面板会把小窗那一场当成自己的）
        t('ai.report.design.aiSession', { defaultValue: '报表助手' }),
      ),
    [t],
  )
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoading(true)
      try {
        let list = await listSessions(projectId)
        // **钉住名字的那条**（底部小卡片）：按名字找，找不到就**先不建** ——
        // 只是打开一份画布看一眼，不该在会话列表里留下一条空对话（那是用户没做过的事）。
        // 真要发第一句时再建（见 `handleSend` 里那一段），建完这条记录就跨次打开了。
        let pick: string
        /** 会话列表里**显示**哪几条（主面板要滤掉小卡片那几条，见下） */
        let shown = list
        if (sessionName) {
          pick = list.find((s) => s.name === sessionName)?.id ?? ''
        } else {
          /* 🔴 **主面板不许落到底部小卡片那条会话上**（用户口径 2026-10-08：「小卡片中的聊天记录
             不要显示在主 AI 窗口中，当前串门了」）：小卡片每说一句都会把它那条会话顶到
             「最近更新」第一位，而主面板挑的正是**最近那一条** ⇒ 一开主面板，满屏都是画布改稿。
             跳过「… · 画布助手」那几条，挑最近的一条**真正属于主面板的**。 */
          const mine = list.filter((s) => !assistantSuffixes.some((suf) => s.name.endsWith(suf)))
          if (mine.length === 0) {
            const created = await createSession(projectId)
            const row = { id: created.id, name: created.name, updatedAt: created.updatedAt, messageCount: 0 }
            list = [row, ...list]
            mine.unshift(row)
          }
          pick = mine[0].id
          /* 🔴 **主面板的会话列表里也不显示那几条**（用户口径：「主面板会话列表中也不要显示」）：
             它们是底部小卡片自己的记录（每次开一份画布就一条），列在主面板里只会让人以为
             「我什么时候聊过这个」。⚠️ 只是**这一处不列** —— 小卡片那边照样按名字找得到（它用的是
             `list` 那份全量），用户想找也能从画布那边进去看。 */
          shown = mine
        }
        if (cancelled) return
        setSessions(shown)
        if (pick) await loadSessionRef.current(pick)
        else {
          // 🔴 **没找到那条 = 这份文件还没聊过 ⇒ 把面板清空**（切文件时这条最要紧）：
          //    不清的话屏幕上留着**上一份文件**的对话，而下一次发送会落进 `activeIdRef` 里
          //    那个**旧会话** —— 文件是新的、会话是旧的、用户看到的是别人的记录，两边都不报错。
          const leaving = activeIdRef.current
          if (leaving) {
            void getOrchestration()
              .then((o) => o.runs.endDshSession(dshSessionIdOf(leaving)))
              .catch(() => undefined)
          }
          activeIdRef.current = null
          setActiveId(null)
          setMessages([])
          setRuns({})
        }
      } catch {
        if (!cancelled) message.error(t('ai.sess.loadFailed'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [projectId, sessionName, message, t, assistantSuffixes])

  // 清理定时器
  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  // 单文件超大标红：按「最近一次结果」算——最近的单文件超大失败比最近一次成功(done)更晚才红。
  // 数据库 run 记录终态均带 finishedAt，刷新后重载即可正确判定，不依赖刷新前广播；
  // 判定翻转时广播（变红→storage-single-file-over / 变蓝→storage-usage-updated 恢复）
  const singleOverRed = useRef<boolean | null>(null)
  useEffect(() => {
    let lastFail: string | undefined
    let lastSuccess: string | undefined
    for (const r of Object.values(runs)) {
      if (!r.finishedAt) continue
      if (r.status === 'done') {
        if (!lastSuccess || r.finishedAt > lastSuccess) lastSuccess = r.finishedAt
      } else if (r.status === 'failed' && isSingleFileOverError(r)) {
        if (!lastFail || r.finishedAt > lastFail) lastFail = r.finishedAt
      }
    }
    const shouldRed = !!lastFail && (!lastSuccess || lastFail > lastSuccess)
    const prev = singleOverRed.current
    if (prev !== shouldRed) {
      singleOverRed.current = shouldRed
      window.dispatchEvent(new Event(shouldRed ? 'storage-single-file-over' : 'storage-usage-updated'))
    }
  }, [runs])

  // ⚠️ 这里**不再**按 `messages` 变化滚动：那条规则让运行中的流式输出停在半空
  //    （内容一直在长，却没有一次"新消息"）。改成贴底跟随（见 `useStickToBottom`）——
  //    滚动由"内容真的变了"驱动，用户翻历史时自动让位。
  //    真正要"强制到底"的两处（换会话、用户发消息）在下面各自显式调 `stickNow()`。

  const handleNewSession = async () => {
    try {
      const s = await createSession(projectId)
      setSessions((prev) => [{ id: s.id, name: s.name, updatedAt: s.updatedAt, messageCount: 0 }, ...prev])
      message.success(t('ai.sess.created'))
      await loadSession(s.id)
    } catch {
      message.error(t('ai.sess.createFailed'))
    }
  }

  /** 打开重命名：针对指定会话（默认当前会话），dropdown 编辑按钮传该会话 id */
  const openRename = (targetId?: string) => {
    const id = targetId ?? activeIdRef.current
    if (!id) return
    const cur = sessions.find((s) => s.id === id)
    setRenameTargetId(id)
    setRenameValue(cur?.name ?? '')
    setRenameOpen(true)
  }

  const handleRename = async () => {
    const id = renameTargetId
    const name = renameValue.trim()
    if (!id || !name) return
    setRenaming(true)
    try {
      const s = await renameSession(projectId, id, name)
      setSessions((prev) =>
        prev.map((x) => (x.id === s.id ? { ...x, name: s.name, updatedAt: s.updatedAt } : x)),
      )
      setRenameOpen(false)
      message.success(t('ai.sess.renamed'))
      onFilesChanged() // 会话改名 → 后端已同步同名分组名，刷新左侧文件树
    } catch (e) {
      message.error(t('ai.sess.renameFailed', { error: (e as Error).message }))
    } finally {
      setRenaming(false)
    }
  }

  const handleDeleteSession = async (targetId?: string) => {
    const id = targetId ?? activeIdRef.current
    if (!id) return
    try {
      await deleteSession(projectId, id)
      const next = sessions.filter((s) => s.id !== id)
      if (next.length === 0) {
        const created = await createSession(projectId)
        setSessions([{ id: created.id, name: created.name, updatedAt: created.updatedAt, messageCount: 0 }])
        await loadSession(created.id)
      } else {
        setSessions(next)
        // 删除的是当前会话 → 自动切到剩余最新会话
        if (id === activeIdRef.current) await loadSession(next[0].id)
      }
      message.success(t('ai.sess.deleted'))
    } catch (e) {
      message.error(t('ai.sess.deleteFailed', { error: (e as Error).message }))
    }
  }

  /** 会话下拉复选框：切换某会话的勾选状态（不触达选项点击，不切换会话） */
  const toggleCheckedSession = (id: string) => {
    setCheckedSessionIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }
  const allChecked = sessions.length > 0 && checkedSessionIds.length === sessions.length
  const partialChecked = checkedSessionIds.length > 0 && !allChecked
  const toggleCheckAll = () => {
    setCheckedSessionIds(allChecked ? [] : sessions.map((s) => s.id))
  }
  /** 勾选集合里已被删/不存在的会话 id 自动剔除，避免批量删除带上脏 id */
  useEffect(() => {
    setCheckedSessionIds((prev) => {
      const valid = new Set(sessions.map((s) => s.id))
      const next = prev.filter((id) => valid.has(id))
      return next.length === prev.length ? prev : next
    })
  }, [sessions])

  /** 批量删除勾选的会话：全部删空则新建一个，删到当前会话则切到剩余最新 */
  const handleDeleteSessions = async (ids: string[]) => {
    if (ids.length === 0) return
    const idSet = new Set(ids)
    try {
      await Promise.all(ids.map((id) => deleteSession(projectId, id)))
      const next = sessions.filter((s) => !idSet.has(s.id))
      if (next.length === 0) {
        const created = await createSession(projectId)
        setSessions([{ id: created.id, name: created.name, updatedAt: created.updatedAt, messageCount: 0 }])
        await loadSession(created.id)
      } else {
        setSessions(next)
        // 勾选里含当前会话 → 自动切到剩余最新会话
        if (activeIdRef.current && idSet.has(activeIdRef.current)) await loadSession(next[0].id)
      }
      message.success(t('ai.sess.deletedCount', { count: ids.length }))
    } catch (e) {
      message.error(t('ai.sess.deleteFailed', { error: (e as Error).message }))
    }
  }

  /** 打开处理文件完整列表（重置搜索/多选）；按关键字过滤后的可见列表 */
  const openAllFiles = () => {
    setAllFilesKeyword('')
    setDeleteSelected(new Set())
    setShowAllFiles(true)
  }
  const allFilesVisible = useMemo(() => {
    const kw = allFilesKeyword.trim().toLowerCase()
    return selectedFiles.filter((f) => !kw || f.name.toLowerCase().includes(kw))
  }, [selectedFiles, allFilesKeyword])

  /** 多选删除：勾选/取消文件；确认后从处理文件列表中移除勾选项 */
  const toggleDeleteSelect = (id: string) => {
    setDeleteSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const confirmDeleteSelected = () => {
    if (deleteSelected.size === 0) return
    const remaining = selectedFiles.filter((f) => !deleteSelected.has(f.id)).map((f) => f.id)
    // 模板必须是被选文件之一：批量删除把模板删掉则清模板
    if (templateFile?.id && !remaining.includes(templateFile.id)) onTemplateFilesChange([])
    onProcessFilesChange(remaining)
    setDeleteSelected(new Set())
  }

  /** 全选/反选：勾选/取消当前可见文件（受搜索过滤影响） */
  const visibleIds = useMemo(() => allFilesVisible.map((f) => f.id), [allFilesVisible])
  const allFilesChecked = visibleIds.length > 0 && visibleIds.every((id) => deleteSelected.has(id))
  const someFilesChecked = deleteSelected.size > 0 && !allFilesChecked
  const toggleSelectAll = () => {
    if (allFilesChecked) setDeleteSelected(new Set())
    else setDeleteSelected(new Set(visibleIds))
  }

  /** 文件选择器弹窗（多选）：确定后整体替换处理文件 */
  const [processPickerOpen, setProcessPickerOpen] = useState(false)

  const confirmProcessPick = (ids: string[]) => {
    // 模板必须是被选文件之一：换选后模板不在新列表则清模板
    if (templateFile?.id && !ids.includes(templateFile.id)) onTemplateFilesChange([])
    onProcessFilesChange(ids)
    setProcessPickerOpen(false)
  }

  /** 模板 = 处理文件中的一个（单选标记，0-1）：标记为「目标格式参考」，不参与处理（媒体路径依赖 input/template 分离） */
  const templateFile = selectedTemplateFiles[0]
  /** 处理输入 = 全部选中文件减去模板 */
  const processFiles = selectedFiles.filter((f) => f.id !== templateFile?.id)
  const processFileIds = processFiles.map((f) => f.id)
  // 「普通文件与图片不能混着发」那条限制随第 3 期换源一起没了（`isMixedFiles` 已删）：
  // 今天只有一条路——全部交给 本地 Agent，它自己会看图；那条限制的全部理由就是旧的两条路走不通同一个 run。
  /** 这一轮**就地更新**（覆盖了原有文件本体、旧版进了版本历史）的那几份的 id。
   *  产出清单里它们与「本轮新增」混在一起，用户分不清「我那份被改了」和「又多了一份」——
   *  由 `ai.files.updated` 那一枚标出来。老 run 没这个字段 = 全部按新增展示。 */
  const updatedIdsOf = (runId: string) => new Set(runs[runId]?.updatedFileIds ?? [])
  /** 显示列表 = 全部选中文件（模板是被选之一，带星标徽标） */
  const displayFiles = selectedFiles

  /** 标记/取消模板（单选；图片/PDF 不支持设为模板，仅当前模板本身可取消） */
  const toggleTemplate = (f: ProjectFileItem) => {
    if (isMediaFile(f) && templateFile?.id !== f.id) {
      message.error(t('ai.files.templateNoMedia'))
      return
    }
    onTemplateFilesChange(templateFile?.id === f.id ? [] : [f.id])
  }
  /** 移除文件：若移除的是模板则同时清模板 */
  const removeFile = (id: string) => {
    if (id === templateFile?.id) onTemplateFilesChange([])
    onRemoveProcessFile(id)
  }

  /**
   * 发送需求 → 起一轮 本地 Agent 会话（第 3 期换源）。
   *
   * ⚠️ **媒体链与自研 agent 已经不在发送路径上了**：所有输入（含图片/PDF）都交给 本地 Agent
   * ——它自己会看图（方案 §3.2），所以"普通文件与图片不能混着发"那条老限制也一并没了
   * （那条限制的全部理由就是旧的两条路走不通同一个 run）。`runScript` / 逐页识别 /
   * 暂停继续 那几条实现还在仓库里但**不可达**，第 5 期随 §1.3 一起删。
   */
  const handleSend = async (textArg?: string) => {
    // 按下发送＝明确的"我要看这一轮"：强制回到底部并恢复跟随
    stickNow()
    const text = (textArg ?? input).trim()
    if (!text || running) return
    // 🔴 **开跑前走一趟调用方那道闸**（mini 卡片用它把画布没落盘的改动冲下去）：
    //    模型读的是**盘上**的字节，而画布那边是 600ms 防抖存盘 —— 不等的话模型看到的是旧版，
    //    改完再写回来，用户刚敲的那几个字就没了，而且两边都不报错。抛错就不开跑。
    try {
      await beforeSend?.()
    } catch (e) {
      message.error(String((e as Error)?.message ?? e))
      return
    }
    setInput('')
    // 钉住名字的那种（底部小卡片）：会话是**发第一句时才建**的（挂载时只找不建，
    // 免得「只是打开看一眼」就在会话列表里留下一条空对话）。
    let sessionId = activeIdRef.current
    if (!sessionId && sessionName) {
      const created = await createSession(projectId, sessionName)
      activeIdRef.current = created.id
      setActiveId(created.id)
      setSessions((prev) => [{ id: created.id, name: created.name, updatedAt: created.updatedAt, messageCount: 0 }, ...prev])
      sessionId = created.id
    }
    if (!sessionId) {
      message.error(t('ai.run.startFailed', { error: '没有活跃会话' }))
      return
    }
    appendMsg({
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    })
    /** 发给模型的正文 = 上下文（可选）＋ 用户那句话。**气泡里只留用户那句**（上面刚 append 过）。 */
    let sentText = text
    try {
      const ctx = contextOf ? await contextOf() : ''
      if (ctx) sentText = ctx + '\n\n' + text
    } catch {
      // 上下文拼不出来**不挡开跑**：少一段上下文最多让模型多问一句，比这一轮发不出去好
    }
    setRunning(true)
    // run 行在第 2 步才建出来，而这一轮要到收工才 resolve——所以 runId 从 `onRun` 里接，
    // `onState`（事件流）拿到它才能把状态按 run 存下来。
    let runId = ''
    try {
      const o = await getOrchestration()
      // 远程接口：这一轮带图片/PDF 时也需要识图（本产品对话/识图共用一个端点）
      const wantsVision = processFiles.some(isMediaFile)
      let routing
      try {
        routing = await getLlmRouting({ vision: wantsVision })
      } catch (e) {
        if (e instanceof AiConfigMissingError) {
          message.error(t('aiSettings.needConfig', { defaultValue: '请先在「AI 设置」配置远程 AI 接口' }))
          window.dispatchEvent(new Event('gongweidazi:open-ai-settings'))
          return
        }
        throw e
      }
      // **dsh 那一轮**（与 SheetPilot 同一套）：启动参数只有一个来源 `launchSpecFor`。
      const launch = launchSpecFor({ dataDir: o.dataDir, endpoint: routing.agent })
      const finalRun = await o.runs.sendDshTurn({
        launch,
        projectId,
        // dsh 的会话 id 必须洗成 ASCII，且缀上"本次启动"标记
        sessionId: dshSessionIdOf(sessionId),
        aiSessionId: sessionId,
        text: sentText,
        fileIds: processFileIds,
        templateFileIds: selectedTemplateFiles.map((f) => f.id),
        ...(extraInputs?.length ? { extraInputs } : {}),
        language: i18n.language || 'zh-CN',
        // 主面板只注册 confirm + 内嵌浏览器三件；其余工具用 dsh 自带那批
        tools: dshClientTools('main'),
        onConfirmRequest: setConfirmReq,
        onApproval: setApprovalReq,
        onRun: (run) => {
          runId = run.id
          appendMsg({
            id: crypto.randomUUID(),
            role: 'assistant',
            content: '',
            runId: run.id,
            createdAt: new Date().toISOString(),
          })
          setRuns((prev) => ({ ...prev, [run.id]: run }))
        },
        onState: (s) => setAgentStates((prev) => ({ ...prev, [runId]: s })),
      })
      setRuns((prev) => ({ ...prev, [finalRun.id]: finalRun }))
      // 产出进左侧树：收工那一刻才知道有哪些（不像旧链那样边跑边加文件）
      onRunOutputs?.(finalRun)
      if (finalRun.status !== 'done') {
        message.error(t('ai.run.startFailed', { error: finalRun.error ?? finalRun.status }))
      }
    } catch (e) {
      message.error(t('ai.run.startFailed', { error: (e as Error).message }))
      // **起会话就失败时本地那条 run 还停在 running**（`onRun` 那一步已经把它塞进 runs 了），
      // 而 `running` 是从 runs 派生的——不刷新的话输入框会被**永久锁住**，用户只能重启客户端。
      // 从库里取那份（`sendAgentTurn` 抛之前已经落过 `failed`）覆盖掉。
      if (runId) {
        const r = await getRun(runId).catch(() => null)
        if (r) setRuns((prev) => ({ ...prev, [runId]: r }))
      }
    } finally {
      setRunning(false)
    }
  }

  /** 报表修订（V2 组件级 AI 编辑）：请求来自树右键 / 预览工具条，不是面板里敲的。
   *
   *  **不复用 handleSend**：它按 `activeIdRef` + 面板当前勾选发 run，而修订必须落在**产出该报表的
   *  原会话**与原 run 的输入文件上——分组名、覆盖本体、版本历史全靠 `sessionId`；源数据表在 `fileIds`
   *  里（确认后 agent 要用它查数）。`startPolling` 的会话隔离也会按 `run.sessionId` 过滤，会话传错
   *  连轮询都会被丢弃。
   *
   *  去重靠 token（不是 effect 的 cleanup）：React 严格模式会把 effect 跑两遍，而每一遍都会真发一次
   *  run = 双倍计费；token 记在 ref 里，重跑直接跳过。 */

  /** 粘贴数据导入：解析表格 → 落盘 csv → 注册进项目 → 勾选为新处理文件 → 刷新树 */
  const handlePasteImport = async () => {
    if (!pasteText.trim()) {
      message.error(t('ai.paste.empty'))
      return
    }
    setPasting(true)
    try {
      const { csv, rows, cols } = parseToCsv(pasteText)
      if (rows === 0) {
        message.error(t('ai.paste.empty'))
        return
      }
      const raw = pasteName.trim() || defaultPasteName()
      const name = raw.toLowerCase().endsWith('.csv') ? raw : `${raw}.csv`
      const { file } = await importPastedCsv(projectId, undefined, name, csv)
      // 保持既有模板/处理选择，追加新文件为处理文件
      onProcessFilesChange([...selectedFiles.map((f) => f.id), file.id])
      setPasteOpen(false)
      setPasteText('')
      setPasteName('')
      onFilesChanged()
      message.success(t('ai.paste.success', { rows, cols, name: file.name }))
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setPasting(false)
    }
  }

  // ⚠️ 2026-10-01 第 5 期：这里原来是 `handleContinue`（配额失败的媒体 run 清理后断点续跑）。

  //    逐页识别那条链已经不可达，随第 5 期删掉。


  /** 取消进行中的 run（pending 生成脚本 / running 沙箱执行），落为 cancelled 终态。
   *
   *  `planText`：**从确认弹窗里取消**时，弹窗把它手里那份方案原文直接递进来。
   *  为什么要这个参数：下面那份 `runs[runId].pendingConfirm` 是 **2s 轮询**（`startPolling`）
   *  从库里捞的，弹窗刚弹出来时大概率还没轮到——只认它的话，从弹窗里取消常常取不到方案原文，
   *  取消后气泡里那张方案卡就没了（口径 2026-10-04「取消后的消息要保留」）。
   *  面板自己那颗停键**不传**它，行为一个字不改。 */
  const handleCancelRun = useCallback(
    async (runId: string, planText?: string) => {
      // 记录取消前是否处于确认点（取消成功后 run 会清 pendingConfirm，方案内容需固化成快照，避免气泡空白）
      const hadConfirm =
        runs[runId]?.pendingConfirm ?? (planText ? { text: planText, ts: new Date().toISOString() } : undefined)
      try {
        const r = await cancelRun(projectId, runId)
        setRuns((prev) => ({ ...prev, [runId]: r }))
        setRunning(false)
        setConfirmReq((cur) => (cur?.runId === runId ? null : cur))
        if (hadConfirm) {
          const curMsg = messages.filter((m) => m.runId === runId && !m.confirmSnapshot).slice(-1)[0]
          if (curMsg) {
            patchMsg(curMsg.id, { confirmSnapshot: { text: hadConfirm.text, ts: new Date().toISOString() } })
          }
        }
      } catch (e) {
        message.error(t('ai.run.cancelFailed', { error: (e as Error).message }))
      }
    },
    [projectId, messages, patchMsg, runs],
  )

  // ⚠️ 2026-10-01 第 5 期：这里原来是「暂停 / 继续」两颗（媒体逐页识别那条链的断路器）。
  //    图片/PDF 也交给 本地 Agent 之后那条链**已经不可达**，`pauseRun` / `resumeRun` 两个 API 一并删了。

  const runOf = (m: ChatMessage): RunRecord | undefined => (m.runId ? runs[m.runId] : undefined)

  /** 打包下载某次 AI 运行的产出文件。传 runId，后台从 run 记录自取产出列表，前端不传大 id 数组 */
  const handleBatchDownload = useCallback(
    async (runId: string) => {
      try {
        await downloadProjectFileBatch(projectId, { runId })
      } catch (e) {
        message.error(t('ai.download.batchFailed', { error: (e as Error).message }))
      }
    },
    [projectId],
  )

  /** 下载单个产出文件（带错误提示，避免静默失败） */
  const handleDownloadFile = useCallback(
    async (f: ProjectFileItem) => {
      try {
        await downloadProjectFile(projectId, f)
      } catch (e) {
        message.error(t('ai.download.failed', { error: (e as Error).message }))
      }
    },
    [projectId],
  )

  /** 消息 → 共享对话项（ChatItem）。全部 run 编排/派生值逻辑都在这里，共享组件只做视觉翻译。 */
  const toChatItem = (m: ChatMessage, idx: number): ChatItem => {
    const run = runOf(m)
    // 同一 runId 可能有多条结果消息（修订/再次执行复用同一 run）：只有【最新一条】反映当前 run 状态，
    // 历史消息不显示当前状态（否则 run 失败时前面所有回复都冒「处理失败」卡）
    const isLastForRun = !!m.runId && !messages.some((x, j) => j > idx && x.runId === m.runId)
    const isUser = m.role === 'user'
    const plan = m.planJson
    // 处理结果消息：独立一条（content 空 + runId），渲染成结果卡片
    const isResult = m.content === '' && !!m.runId
    const hasPlanJson = !!m.planJson
    // 该方案是否已跟随独立的结果消息（新样式：方案卡片只留步骤，状态移到结果卡片）
    const next = messages[idx + 1]
    const planHasResult = !!next && next.content === '' && !!next.runId
    // 内联结果卡片：方案消息直接带 runId 且无独立结果消息（含 planJson 的历史数据）
    const legacyInline = !isResult && !!m.runId && !planHasResult && !isDiscarded(m)
    // 正在生成方案的 assistant 消息（planning 期间最后一条无 planJson/runId 的消息）：
    // 按结果卡片样式渲染——标题栏 + 状态区（spinner + 取消按钮），隐藏「确认并开始处理」「重新描述」
    const isPlanningMsg = planning && m.role === 'assistant' && !m.planJson && !m.runId && idx === messages.length - 1
    // agent 消息不显示标题栏（直接回复内容，MD 总结 + 工具轨迹），仅保留气泡样式
    const showPlanHeader = (isResult && run?.mode !== 'agent') || hasPlanJson || isPlanningMsg
    // 旧式内联卡片（无 planJson）：保留状态行；结果卡片状态已在标题栏，不重复
    const showStatusLine = legacyInline
    // 结果类 UI（产出列表/再次执行/失败重试）只在结果卡片或旧式内联卡片渲染，方案卡片不带结果数据
    const showRunResult = isResult || legacyInline
    /** 这是不是**最后一条**消息。「接着做」这类动作只挂在最后一轮上——
     *  历史轮次留着提示（那是真发生过的事），但不该再给一颗还能点的按钮。 */
    const isLastMsg = idx === messages.length - 1
    // 主气泡是否有实际内容：取消的 run 不渲染主气泡（agent/媒体都是），只留独立「已取消」气泡，避免内容+已取消两行堆叠。
    // 仅「当前结果消息」（无 confirmSnapshot）显示取消；历史确认轮（方案/待执行快照）保留原内容——取消的是 run 的执行，
    // 已确认过的方案轮次不该也变「已取消」。
    // ⚠️ **取消的那一轮，有内容就要把内容留着**（用户口径 2026-10-04：「取消后的消息要保留，
    //    当前直接消失了」）。原来这里对"取消"是**一律**不渲染主气泡、只留一个独立「已取消」小气泡，
    //    于是过程区、流式文字、方案**全被藏掉**——用户看到的就是"消息直接消失"。
    //    现在只在那轮**真的什么都没产出**时才这么收着（一按就取消的情况），有内容就照常渲染；
    //    「已取消」那个小气泡两边都照出，用户仍然知道这一轮是被停掉的。
    const cancelledRun = isResult && !m.confirmSnapshot && run?.status === 'cancelled'
    const hasVisibleContent =
      !!plan || isPlanningMsg || showPlanHeader || !!m.content || !!agentStates[run?.id ?? ''] || run?.turnEnd === 'max-tokens'
    const showBubble =
      !(cancelledRun && !hasVisibleContent) &&
      (!!plan ||
        isPlanningMsg ||
        showPlanHeader ||
        !!m.content ||
        showStatusLine ||
        // 本地 Agent 那一轮的可见内容**不在 `m.content` 里**（过程区才是主体，收工后答复落在
        // `run.agentSummary`）。少了这两项，跑完的轮次会整个气泡不渲染——内容全丢。
        !!agentStates[run?.id ?? ''] ||
        // ⚠️ **被截断那一轮必须单独放行**（`turnEnd === 'max-tokens'`）：最坏的情况正是
        //    "模型一个字都没写出来就被截断"（推理吃光了输出预算），那时既没有 `agentSummary`
        //    也没有过程区——按下面那条判据气泡根本不画，用户看到的就是**什么都没有**，
        //    比"停在一句话上"更难解释。提示卡就是这一轮唯一的内容。
        run?.turnEnd === 'max-tokens' ||
        (isResult && run?.mode === 'agent' && (!!m.confirmSnapshot || !!run?.pendingConfirm || run?.status === 'running' || ((run?.status === 'done' || run?.status === 'failed') && !!(m.agentSummary || run?.agentSummary)))))
    // 媒体转换结果（非 agent、无脚本）：与 agent 回复同款蓝色气泡 + 内联状态
    const isMediaResult = isResult && run?.mode !== 'agent' && !run?.scriptCode
    /** 该 run 的最后一次确认快照（开工确认卡：方案 + 待办步骤清单；更早的修订轮快照是历史） */
    const snapMsgs = messages.filter((x) => x.runId === run?.id && x.confirmSnapshot)
    const lastSnapMsg = snapMsgs[snapMsgs.length - 1]
    const isLastSnap = !!m.confirmSnapshot && !!lastSnapMsg && m.id === lastSnapMsg.id
    /** 执行轮已完成的工具步数：当前轮 trace 里的执行工具步（llm/confirm/finalize 是流程簿记，不算计划步骤）。
     *  trace 每轮续跑前重置，此处只反映本轮真实执行进度。 */
    const execDoneCount = groupAgentTrace(
      (run?.agentTrace ?? []).filter((e) => e.tool !== 'llm' && e.tool !== 'confirm' && e.tool !== 'finalize'),
    ).length
    /** 确认卡的执行进度：已确认（confirmCount>=1）后按工具步勾选；done 全勾选，running 实时勾选，failed 停在失败点。
     *  媒体没有工具轨迹（按页识别，进度由状态行体现）→ 仅 done 时全勾选。 */
    const checkboxCount = lastSnapMsg ? countCheckboxSteps(lastSnapMsg.confirmSnapshot?.text ?? '') : 0
    const execFrontier = !isLastSnap
      ? undefined
      : run?.mode === 'media'
        ? run?.status === 'done'
          ? checkboxCount
          : undefined
        : (run?.agentConfirmCount ?? 0) >= 1
          ? run?.status === 'done'
            ? checkboxCount
            : Math.min(checkboxCount, execDoneCount)
          : undefined

    // 用户消息：蓝泡 + 复制/重发
    if (isUser) {
      const disabled = (running && !hasPendingConfirm) || planning
      return {
        key: m.id,
        role: 'user',
        text: m.content || (planning ? t('ai.plan.analyzing') : ''),
        copyDisabled: disabled,
        resendDisabled: disabled,
        resendLoading: planning,
        onCopy: () => void copyText(m.content, message),
        onResend: () => handleSend(m.content),
      }
    }

    // 容器内主体 / 容器外独立块 / 底部操作条
    const body: ReactNode[] = []
    const trailing: ReactNode[] = []
    const actions: ReactNode[] = []

    // —— agent 智能处理：**过程区**（第 3 期换源）——
    // 旧的三态（confirmSnapshot / pendingConfirm / 完成总结）由过程区一件事全替掉：
    // 工具卡、流式文字、落定的助手文本都在里面；确认是过程区里的一张卡（方案 §2.6）。
    if (isResult && run?.mode === 'agent') {
      // 等确认的卡只画在**它自己那一轮**的气泡里；本地 Agent 目前不主动挂起确认。
      const cf = run.pendingConfirm ? { text: run.pendingConfirm.text, busy: true } : undefined
      // ⚠️ 这一轮的样子**交给共用组件**（`AgentTurnView`）：伴随小窗画的是同一份，
      //    两边只差"谁给取消口/接着做"（用户口径：两个入口的对话要完全对齐）。
      const liveState = agentStates[run.id]
      const truncated = run.status !== 'running' && (liveState?.turnEnd === 'max-tokens' || run.turnEnd === 'max-tokens')
      body.push(
        <div key="agent" style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
          <AgentTurnView
            state={liveState}
            summary={run.agentSummary || m.agentSummary}
            // 用户在关键节点上做过的选择：**画在这一轮的气泡里**（不是另起一条用户消息）
            choices={run.turnChoices}
            running={run.status === 'running'}
            pendingConfirm={!!cf}
            truncated={truncated}
            interrupted={run.turnEnd === 'error'}
            // 上游原话（§3.7）：认得出是哪一类就换标题/正文 + 给「去模型配置」
            interruptedError={liveState?.turnEndError}
            onContinue={
              isLastMsg ? () => void handleSend(t(TRUNCATED_PROMPT_KEY, { defaultValue: TRUNCATED_PROMPT_DEFAULT })) : undefined
            }
          />
          {/* 关键节点确认：与 SheetPilot 一致，**画在它自己那一轮的气泡里**（只认本 run 的那一次） */}
          <ConfirmModal
            req={run.id === confirmReq?.runId ? confirmReq : null}
            onDone={() => setConfirmReq(null)}
            onCancelRun={() => {
              const req = confirmReq
              if (req) void handleCancelRun(req.runId, req.text)
            }}
          />
          {/* 通用授权窗：与 SheetPilot 一致，不按 run 过滤（一个入口同时只可能挂一个审批） */}
          <ApprovalModal req={approvalReq} onDone={() => setApprovalReq(null)} />
        </div>,
      )
    }

    // —— 媒体转换结果：与 agent 回复同款样式，状态内联展示（识别进度/暂停/完成数） ——
    if (isMediaResult && run) {
      body.push(
        <div key="media" style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
          {m.confirmSnapshot ? (
            /* 历史确认轮：快照气泡保持方案不变；被修订的显示「已修订」状态 */
            <>
              {m.superseded && (
                <Tag color="orange" style={{ alignSelf: 'flex-start', margin: 0, marginBottom: 4 }}>{t('ai.plan.superseded')}</Tag>
              )}
              <PlanView text={cleanAiContent(m.confirmSnapshot.text)} frontier={execFrontier} />
            </>
          ) : run.pendingConfirm ? (
            /* 媒体方案确认：显示方案文字，等用户确认后开始识别转换 */
            <PlanView text={cleanAiContent(run.pendingConfirm.text)} />
          ) : (
            <>
              {run.status === 'pending' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0 2px' }}>
                  <LogoLoading size="tiny" variant="inline" />
                  <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                    {t('ai.plan.generating')}
                  </Typography.Text>
                </div>
              )}
              {isLastForRun && run.status === 'running' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '2px 0' }}>
                  <LogoLoading size="tiny" variant="inline" />
                  <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                    {run.progress
                      ? t('ai.run.identifyingPage', { done: run.progress.done, total: run.progress.total })
                      : t('ai.run.converting')}
                  </Typography.Text>
                </div>
              )}
              {isLastForRun && run.status === 'paused' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '2px 0' }}>
                  <PauseOutlined style={{ color: '#86909c' }} />
                  <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                    {t('ai.run.pausedIdentified', { done: run.progress?.done ?? 0, total: run.progress?.total ?? '?' })}
                  </Typography.Text>
                </div>
              )}
              {isLastForRun && run.status === 'done' && (
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                  {t('ai.run.outputCount', { count: run.outputFiles?.length ?? 0 })}
                </Typography.Text>
              )}
              {isLastForRun && run.status === 'failed' && (
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                  {t('ai.run.failed')}
                </Typography.Text>
              )}
            </>
          )}
        </div>,
      )
    }

    // —— 方案卡片（结构化 planJson） / 方案生成中 / 普通文本 ——
    if (plan) {
      body.push(
        <div key="plan" style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 260 }}>
          {!isResult && plan.goal && (
            <div
              style={{
                background: '#f0f7ff',
                border: '1px solid #d6e4ff',
                borderRadius: 8,
                padding: '8px 12px',
              }}
            >
              <Typography.Text strong style={{ fontSize: 14, lineHeight: 1.6 }}>
                {plan.goal}
              </Typography.Text>
            </div>
          )}
          {/* 处理步骤 */}
          <div>
            <Typography.Text strong style={{ fontSize: 13 }}>
              {t('ai.plan.steps')}
            </Typography.Text>
            <PlanSteps steps={plan.steps} />
          </div>
          {/* 预期产出 */}
          <div>
            <Typography.Text strong style={{ fontSize: 13 }}>
              {t('ai.plan.output')}
            </Typography.Text>
            <div style={{ marginTop: 2 }}>
              <Tag
                color="blue"
                style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', height: 'auto', margin: 0 }}
              >
                {plan.output}
              </Tag>
            </div>
          </div>
          {/* 补充说明 */}
          {plan.notes && (
            <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 0, marginTop: 0 }}>
              {plan.notes}
            </Typography.Paragraph>
          )}
        </div>,
      )
    } else if (isPlanningMsg) {
      // 方案生成中：与结果卡片 pending 状态一致的样式（spinner + 文案）
      body.push(
        <div key="planning" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0 2px' }}>
          <LogoLoading size="tiny" variant="inline" />
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {t('ai.plan.generating')}
          </Typography.Text>
        </div>,
      )
    } else if (m.content || (planning ? t('ai.plan.analyzing') : '')) {
      body.push(<span key="text">{cleanAiContent(m.content) || (planning ? t('ai.plan.analyzing') : '')}</span>)
    }

    // —— 旧式内联卡片：无结构化方案，状态行照旧显示 ——
    if (showStatusLine && run) {
      body.push(
        <div key="statusline" style={{ marginTop: 12 }}>
          <RunStatusLine run={run} />
        </div>,
      )
    }

    // —— 独立气泡：旧脚本 run 运行/暂停状态（媒体转换已内联到主气泡，不走独立气泡） ——
    if (isResult && run?.scriptCode && (run?.status === 'pending' || run?.status === 'running' || run?.status === 'paused')) {
      trailing.push(
        <div key="script-status" style={{ maxWidth: '85%', background: '#eef2f8', borderRadius: '12px 12px 12px 4px', padding: '10px 14px', boxShadow: '0 1px 2px rgba(0,0,0,0.04)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {run?.status !== 'paused' && <LogoLoading size="tiny" variant="inline" />}
            <Typography.Text type="secondary" style={{ fontSize: 13 }}>
              {run?.status === 'paused'
                ? run?.scriptCode
                  ? t('ai.run.pausedProduced', { count: run?.outputFiles?.length ?? 0 })
                  : t('ai.run.pausedPages', { done: run?.progress?.done ?? 0, total: run?.progress?.total ?? '?' })
                : run?.status === 'pending'
                  ? t('ai.run.generatingScript')
                  : run?.scriptCode
                    ? (run?.outputFiles?.length ?? 0) > 0
                      ? t('ai.files.producedEllipsis', { count: run?.outputFiles?.length ?? 0 })
                      : t('ai.run.executing')
                    : run?.progress
                      ? t('ai.run.identifyingPage', { done: run.progress.done, total: run.progress.total })
                      : t('ai.run.converting')}
            </Typography.Text>
            {run?.status !== 'paused' && (
              <Button size="small" type="text" icon={<StopOutlined />} onClick={() => void handleCancelRun(run!.id)} style={{ fontSize: 12, color: '#ff4d4f', flexShrink: 0 }}>
                {t('ai.run.agentCancelBtn')}
              </Button>
            )}
          </div>
        </div>,
      )
    }

    // —— 独立气泡：已取消状态（agent 取消后主气泡不渲染，已取消独立成紧凑状态小气泡；历史确认轮保留原内容不显示取消） ——
    if (isResult && !m.confirmSnapshot && run?.status === 'cancelled') {
      trailing.push(<AiCancelledBubble key="cancelled" />)
    }

    // —— 产出文件列表 + 下载/再次执行按钮（仅结果卡片/旧式内联卡片展示；done 全部展示，running/paused 展示已识别落库的逐步产出） ——
    if (showRunResult && !m.confirmSnapshot && (run?.status === 'done' || ((run?.status === 'running' || run?.status === 'paused') && (run.outputFiles?.length ?? 0) > 0))) {
      const outputs = run.outputFiles ?? []
      const updated = updatedIdsOf(run.id)
      if (outputs.length > 0) {
        trailing.push(
          <div key="outputs" style={{ minWidth: 280, maxWidth: '85%', background: '#eef2f8', borderRadius: '12px 12px 12px 4px', padding: '10px 14px', boxShadow: '0 1px 2px rgba(0,0,0,0.04)' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {outputs.slice(0, 3).map((f) => (
                <div
                  key={f.id}
                  onClick={() => onOpenFile(f)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '8px 12px',
                    borderRadius: 8,
                    background: '#fafafa',
                    border: '1px solid #f0f0f0',
                    cursor: 'pointer',
                    transition: 'background 0.15s',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = '#f0f5ff')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = '#fafafa')}
                >
                  <FileKindIcon kind={f.kind} size={18} />
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', display: 'flex', alignItems: 'center' }}>
                    <Tooltip title={f.name}>
                      <span
                        style={{
                          minWidth: 0,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          fontSize: 13,
                          color: '#1f2329',
                        }}
                      >
                        {f.name}
                      </span>
                    </Tooltip>
                    {updated.has(f.id) ? (
                      <Tag color="blue" style={{ flex: 'none', marginLeft: 6, marginInlineEnd: 0, fontSize: 11, lineHeight: '16px' }}>
                        {t('ai.files.updated')}
                      </Tag>
                    ) : null}
                  </span>
                  <span style={{ fontSize: 12, color: '#86909c', whiteSpace: 'nowrap' }}>
                    {fileKindLabel(f.kind)}
                  </span>
                  <span style={{ fontSize: 12, color: '#b0b6bf', whiteSpace: 'nowrap' }}>
                    {fmtBytes(f.size)}
                  </span>
                </div>
              ))}
            </div>
            {(run.status === 'done' && outputs.length > 0) || outputs.length > 3 ? (
              (() => {
                const hasMoreBtn = outputs.length > 3
                return (
                  <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                    {run.status === 'done' && outputs.length > 0 && (
                      <Button
                        size="small"
                        icon={<DownloadOutlined />}
                        onClick={() => (outputs.length === 1 ? void handleDownloadFile(outputs[0]) : void handleBatchDownload(run.id))}
                        style={{ flex: hasMoreBtn ? undefined : 1 }}
                      >
                        {outputs.length === 1 ? t('ai.download.file') : t('ai.download.batch')}
                      </Button>
                    )}
                    {hasMoreBtn && (
                      <Button size="small" icon={<UnorderedListOutlined />} onClick={() => setViewOutputs({ runId: run.id, files: outputs })} style={{ flex: 1 }}>
                        {t('ai.files.viewAll', { count: outputs.length })}
                      </Button>
                    )}
                  </div>
                )
              })()
            ) : null}
          </div>,
        )
      }
    }

    // —— 失败：配额 Alert / 重试按钮（仅该 runId 的最新一条结果消息显示，历史消息不重复冒失败卡） ——
    if (showRunResult && run?.status === 'failed' && isLastForRun) {
      const err = run?.error ?? ''
      const code = run?.errorCode
      // 纯本地产品：失败卡片只给一句人话；不再按计费轨道/机器码分流。
      const quotaHit =
        code === 'QUOTA.SINGLE_FILE_TOO_LARGE' ||
        code === 'QUOTA.TOO_MANY_FILES' ||
        code === 'QUOTA.STORAGE_FULL' ||
        code === 'QUOTA.RUN_ABORTED' ||
        err.includes('存储空间已满') ||
        err.includes('单个文件过大')
      const p = run?.errorParams ?? {}
      const quotaTitle =
        code === 'QUOTA.SINGLE_FILE_TOO_LARGE' || err.includes('单个文件过大')
          ? t('ai.quota.singleFileTooLarge')
          : code === 'QUOTA.TOO_MANY_FILES' || err.includes('个文件')
            ? t('ai.quota.tooManyFiles')
            : t('ai.quota.storageFull')
      const quotaDesc =
        code === 'QUOTA.SINGLE_FILE_TOO_LARGE'
          ? t('ai.quota.singleFileTooLargeDesc', p)
          : code === 'QUOTA.TOO_MANY_FILES'
            ? t('ai.quota.tooManyFilesDesc', p)
            : code === 'QUOTA.STORAGE_FULL'
              ? t('ai.quota.storageFullDesc', p)
              : err.replace(/^存储空间已满：/, '').replace(/^单个文件过大：/, '')
      const errTitle = t('ai.run.failed')
      const errDesc = dropTitlePrefix(
        errTitle,
        t('ai.run.failedHuman', { defaultValue: '这次没做成。可以再说一次，或者换个说法试试。' }),
      )
      const failedAction = undefined
      trailing.push(
        <AiErrorAlert
          key="failed"
          title={quotaHit ? quotaTitle : errTitle}
          description={quotaHit ? quotaDesc : errDesc}
          hint={quotaHit ? (run.scriptCode ? t('ai.quota.scriptHint') : t('ai.quota.mediaHint')) : undefined}
          action={failedAction}
        />,
      )
    }

    // —— 底部操作条：复制/重发 由共享组件内置渲染，这里只放流程按钮 ——
    // ⚠️ 这里原来有一条「等确认」时的 `ai.run.agentExecBtn` 按钮（走 `doConfirm` → `confirmRun`
    //    在服务端续跑旧 agent）。第 3 期换源后**删掉了**：确认已经变成**桥上挂起的那次工具调用**
    //    （方案 §2.6），按钮在过程区的确认卡里，走的是 `本地确认.accept()`。
    //    留着它就成了第二颗「开始执行」——点了会去续一个根本不存在的服务端挂起。
    // ⚠️ 第 5 期：这里原来有两颗旧入口——「确认并开始处理」（`handleConfirm` → `runScript`）与
    //    「重新描述」。换源后**方案确认走弹窗**（`确认弹窗`，模型调 `confirm` 时自己弹），
    //    不再有"存下来的方案等着被确认"这回事，所以整块删掉。
    // ⚠️ 第 5 期：这里原来是媒体的「暂停 / 继续 / 取消」三颗——逐页识别那条链已经不可达
    //    （图片/PDF 也交给 本地 Agent 了），它们依赖的 `pauseRun` / `resumeRun` 一并删掉。
    // 智能处理中：可取消中止（落为 cancelled 终态）。
    // ⚠️ **等确认时也要给这颗**（原来这里排除了 `pendingConfirm`）。理由很实在：确认卡可能在
    //    刷新/重挂之后变成"只能看不能点"（活着的那次确认请求是内存态），那一刻用户就**彻底没有出口**
    //    ——既点不了「开始执行」，也没有「取消」。本地 Agent 那一轮还挂在桥上等，界面必须留一条退路。
    if (isResult && run?.mode === 'agent' && !m.confirmSnapshot && run.status === 'running') {
      actions.push(
        <Button key="cancel" size="small" type="text" icon={<StopOutlined />} onClick={() => void handleCancelRun(run.id)} style={{ fontSize: 12, color: '#ff4d4f' }}>{t('ai.run.agentCancelBtn')}</Button>,
      )
    }
    // ⚠️ 第 5 期：产出卡上的「再次执行」（`handleReRun` → `runScript`）也删了——它同样依赖
    //    "把上一次的输入原样再跑一遍"，而换源后每一轮都是模型自己决定的，没有可重放的脚本。

    // —— 容器帧：媒体结果/agent 回复 → 蓝泡；方案/结果卡 → 白卡 ——
    let frame: ChatAssistantItem['frame']
    let cardTitle: ReactNode
    let cardRight: ReactNode
    let resultStatus: ChatResultStatus | undefined
    if (showBubble) {
      frame = isMediaResult || !showPlanHeader ? 'bubble' : 'card'
      if (frame === 'card') {
        cardTitle = isResult ? t('ai.result.title') : t('ai.plan.goalTitle')
        if (isResult && isLastForRun && (run?.status === 'done' || run?.status === 'failed' || run?.status === 'cancelled' || run?.status === 'paused')) {
          resultStatus = run.status
        }
        if (isResult) {
          if (isLastForRun && run?.status === 'done') {
            const total = run.outputFiles?.length ?? 0
            cardRight =
              total > 3 ? (
                <Typography.Link onClick={() => setViewOutputs({ runId: run.id, files: run.outputFiles ?? [] })} style={{ fontSize: 13 }}>
                  {t('ai.files.viewAll', { count: total })}
                </Typography.Link>
              ) : (
                <Typography.Text style={{ fontSize: 13 }}>
                  {t('ai.files.total', { count: total })}
                </Typography.Text>
              )
          } else if (isLastForRun && (run?.status === 'running' || run?.status === 'paused') && (run.outputFiles?.length ?? 0) > 0) {
            cardRight = (
              <Typography.Text style={{ fontSize: 13 }}>
                {t('ai.files.produced', { count: run.outputFiles?.length ?? 0 })}
              </Typography.Text>
            )
          }
        }
      }
    }

    return {
      key: m.id,
      role: 'assistant',
      frame,
      cardTitle,
      cardRight,
      resultStatus,
      body: body.length ? <>{body}</> : undefined,
      trailing: trailing.length ? <>{trailing}</> : undefined,
      actions: actions.length ? <>{actions}</> : undefined,
    }
  }

  return (
    <div className={mini ? 'ai-panel ai-panel-mini' : 'ai-panel'}>
      <div className="ai-panel-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <RobotOutlined style={{ color: '#1677ff' }} />
          <span style={{ fontSize: 14, fontWeight: 600, color: '#1e3a8a' }}>AI</span>
        </div>
        <Space size={6}>
          <Select
            size="small"
            style={{ width: 220 }}
            value={activeId ?? undefined}
            onChange={(v) => loadSession(v)}
            placeholder={t('ai.sess.placeholder')}
            popupMatchSelectWidth={false}
            options={sessions.map((s) => ({
              value: s.id,
              label: s.name,
            }))}
            optionRender={(option) => {
              const sid = option.value as string
              return (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
                    <span
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Checkbox
                        checked={checkedSessionIds.includes(sid)}
                        onChange={() => toggleCheckedSession(sid)}
                      />
                    </span>
                    <span
                      style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {option.label}
                    </span>
                  </span>
                  <span
                    style={{ display: 'flex', alignItems: 'center' }}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Tooltip title={t('ai.sess.rename')}>
                      <Button
                        type="text"
                        size="small"
                        icon={<EditOutlined />}
                        onClick={() => openRename(sid)}
                      />
                    </Tooltip>
                    <Popconfirm
                      title={t('ai.sess.deleteConfirm')}
                      onConfirm={() => handleDeleteSession(sid)}
                      okText={t('ai.common.delete')}
                      cancelText={t('ai.common.cancel')}
                    >
                      <Tooltip title={t('ai.common.delete')}>
                        <Button type="text" size="small" danger icon={<DeleteOutlined />} />
                      </Tooltip>
                    </Popconfirm>
                  </span>
                </div>
              )
            }}
            popupRender={(menu) => (
              <>
                {menu}
                {/* 底部那一条：**左「全选」框、右「已选 N 项 + 删除」**（用户口径 2026-10-09：
                    「不要全选文本，把右侧的（按钮）靠近，删除按钮只要一个图标、和列表中的对齐」）。
                    三处都是照列表里那两行**对位**来的：
                    · 全选那颗**不带文案** —— 它正对着每一行那颗复选框，位置自己会说话，
                      写成「全选」反而把那一列撑宽、与上面的框错开；
                    · 删除改成**纯图标**（`type="text" size="small"`，与行里那颗同一档）——
                      带文案的按钮宽出一截，图标就跑到行里那颗的左边去了；
                    · 右边距**与行内一致**（12，行的选项内边距也是这个数），图标因此正对着行里那颗。 */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '6px 12px',
                    borderTop: '1px solid #f0f0f0',
                  }}
                >
                  {/* 左：全选框 + **它右边那句「已选 N 项」**（用户口径 2026-10-09：「已选 x 项放到
                      复选框右侧」）—— 两者说的本来就是同一件事（勾了几个），分开摆两头等于让人
                      横着读一整行才拼出「勾了 0 个」。 */}
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Checkbox
                      checked={allChecked}
                      indeterminate={partialChecked}
                      onChange={toggleCheckAll}
                      aria-label={allChecked ? t('ai.sess.deselectAll') : t('ai.sess.selectAll')}
                    />
                    <span style={{ color: '#86909c', fontSize: 12 }}>{t('ai.sess.selectedCount', { count: checkedSessionIds.length })}</span>
                  </span>
                  <Popconfirm
                    title={t('ai.sess.deleteBatchConfirm', { count: checkedSessionIds.length })}
                    onConfirm={() => handleDeleteSessions(checkedSessionIds)}
                    okText={t('ai.common.delete')}
                    cancelText={t('ai.common.cancel')}
                  >
                    <Button type="text" size="small" danger icon={<DeleteOutlined />} disabled={checkedSessionIds.length === 0} aria-label={t('ai.common.delete')} />
                  </Popconfirm>
                </div>
              </>
            )}
          />
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={handleNewSession}>
            {t('ai.sess.new')}
          </Button>
        </Space>
      </div>
      <div className="ai-panel-body">
        {/* 消息流：独立白卡片 */}
        <div className="ai-msg-card">
        <div ref={setStickBox} /* ⚠️ 竖直内边距在这一层（不是外面那张 `.ai-msg-card`）：滚动条画在**滚动容器的 padding 盒**里，
            外面给竖直内边距会把滚动条的两端收进去（用户口径：「AI 小面板和主面板都有同类问题」）。 */
          /* 🔴 mini（底部小卡片）里这一层**按内容长**（`0 1 auto`）并封顶 240 ——
             用户口径 2026-10-08：「AI 小卡片高度减小，会话列表和底部不要有间距」：
             原来它 `flex: 1`，卡片多高它就多高，卡片于是被撑到 408 高、输入那一行被挤出卡片外。
             现在列表自己长到内容那么高（最多 240，再多内部滚），卡片高度跟着内容走。
             ⚠️ 底部也不留内边距（mini 下），会话最后一条紧接输入行。 */
          style={{
            flex: mini ? '0 1 auto' : 1,
            minHeight: 0,
            maxHeight: mini ? 240 : undefined,
            overflow: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            padding: mini ? '12px 12px 0 0' : '12px 12px 12px 0',
          }}>
          <ChatMessageList
            /* mini（底部小卡片）：只画最近几条。⚠️ **下标要换算回整场的**——
               `toChatItem` 用 `idx === messages.length - 1` 判「这是不是最后一条」（重发按钮、
               「正在思考」占位都挂在它上面），切片后直接传 `i` 会让**最新那条看起来不是最后一条**。 */
            items={(mini ? messages.slice(-MINI_MESSAGE_WINDOW) : messages).map((m, i, arr) =>
              toChatItem(m, i + messages.length - arr.length),
            )}
            loading={loading}
            empty={
              <div style={{ textAlign: 'center', marginTop: mini ? 16 : 40, color: '#86909c' }}>
                <RobotOutlined style={{ fontSize: mini ? 26 : 40, color: '#bfc9d6' }} />
                <p style={{ marginTop: 12, fontSize: mini ? 12 : undefined }}>
                  {mini
                    ? miniEmpty ?? t('icanvas.ai.empty', {
                        defaultValue: '跟我说要改什么 —— 加题、改字号、分栏、换纸都行。改的就是左边这份画布，改动前会自动留一份版本，可回退。',
                      })
                    : t('ai.empty.tip')}
                </p>
              </div>
            }
            bottomSlot={<div ref={bottomRef} />}
          />
        </div>
        </div>

        {/* 已选输入文件（单文件区）：处理文件 + 星标标记目标格式模板。模板不参与处理；折叠按钮始终可用（收起成一行摘要）。 */}
        {/* ⚠️ 上外边距在 mini 下去掉（用户口径：「会话列表和底部不要有间距」）—— 这一层就是那道 12px 的缝（真机量过：会话卡底 971 → 输入卡顶 983）。 */}
        <div style={{ flexShrink: 0, marginTop: mini ? 0 : 12 }}>
          <div
            className="ai-compose-card"
            // **目录树里的文件可以直接拖进这个列表**，等价于「添加文件」（用户口径 2026-10-04）。
            // 落点用项目页那条 `addToAiChat`（合并语义 + 提示），与树行菜单「加入对话」同一个动作。
            onDragOver={(e: DragEvent) => {
              if (e.dataTransfer.types.includes(TREE_DRAG_MIME) || e.dataTransfer.types.includes('text/plain')) {
                e.preventDefault() // 不 preventDefault 就不算合法落点，浏览器不给 drop
                e.dataTransfer.dropEffect = 'copy'
                setFilesDropActive(true)
              }
            }}
            onDragLeave={() => setFilesDropActive(false)}
            onDrop={(e: DragEvent) => {
              e.preventDefault()
              setFilesDropActive(false)
              const ids = fileIdsFromDrop(e.dataTransfer)
              if (ids.length) onAddFiles?.(ids)
            }}
            style={filesDropActive ? { outline: '2px dashed #1677ff', outlineOffset: 2, background: '#f5faff' } : undefined}
          >
            {/* mini（底部小卡片）里**整段收起来**：那一张卡只做「跟这份画布说话」，
                输入文件由调用方钉死成当前这一份（用户口径：「支持通过 AI 对话来创建或修改内容」）。 */}
            <div className={mini ? 'ai-files-region ai-files-region-hidden' : 'ai-files-region'}>
            {/* 标题栏（折叠/展开相同）：文件列表 + 星标提示；右侧「全部」蓝 tint 胶囊(内嵌数字小胶囊)，折叠开关灰 tint 胶囊(文案已删只留上/下箭头) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: filesCollapsed ? 0 : 8 }}>
              <span style={{ fontSize: 14, fontWeight: 600, color: '#1e3a8a', whiteSpace: 'nowrap' }}>{t('ai.files.title')}</span>
              <span
                style={{
                  fontSize: 14,
                  color: '#86909c',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  flex: '1 1 auto',
                  minWidth: 0,
                  overflow: 'hidden',
                }}
              >
                <StarOutlined style={{ fontSize: 14, flexShrink: 0 }} />
                <Tooltip title={t('ai.files.chooseHint')} placement="top">
                  <span style={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {t('ai.files.chooseHint')}
                  </span>
                </Tooltip>
              </span>
              <Button
                className="ai-files-all-pill"
                type="text"
                size="small"
                onClick={openAllFiles}
                disabled={displayFiles.length === 0}
              >
                {zhUi ? (
                  <>
                    {t('ai.files.showAll')}
                    <span className={`ai-files-count-chip${displayFiles.length === 0 ? ' is-empty' : ''}`}>{displayFiles.length}</span>
                  </>
                ) : (
                  t('ai.files.showAll', { count: displayFiles.length })
                )}
              </Button>
              <Button
                className="ai-files-fold-pill"
                type="text"
                size="small"
                icon={filesCollapsed ? <UpOutlined /> : <DownOutlined />}
                onClick={() => setFilesCollapsed(!filesCollapsed)}
                aria-label={filesCollapsed ? t('ai.files.expand') : t('ai.files.collapse')}
              />
            </div>
            {!filesCollapsed && (
            <>
              {/* 文件列表：处理文件 + 星标标记目标格式模板（标记的文件不参与处理，仅作格式参考） */}
              {displayFiles.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  styles={{ image: { height: 36, marginBottom: 0 } }}
                  description={<span style={{ fontSize: 12, color: '#86909c' }}>{t('ai.files.chooseEmpty', { defaultValue: '添加需要处理的文件到此处' })}</span>}
                  style={{ padding: '8px 0', margin: 0 }}
                />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {displayFiles.slice(0, 3).map((f) => {
                    const isTpl = templateFile?.id === f.id
                    return (
                      <SelectedFileChip
                        key={f.id}
                        f={f}
                        folderPath={folderPathOf(f.group, projectGroups)}
                        isTemplate={isTpl}
                        canBeTemplate={!isMediaFile(f)}
                        onToggleTemplate={() => toggleTemplate(f)}
                        onOpen={onOpenFile}
                        onCopy={(n) => void copyFileName(n, message)}
                        trailing={
                          <Space size={4} style={{ flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                            <Tooltip title={t('ai.files.remove')}><Button type="text" size="small" icon={<CloseOutlined />} onClick={() => removeFile(f.id)} /></Tooltip>
                          </Space>
                        }
                      />
                    )
                  })}
                </div>
              )}
              {/* 「普通文件与图片不能混着发」那条限制随第 3 期换源一起没了：今天只有一条路
                  （全部交给 本地 Agent，它自己会看图），那条限制的全部理由就是旧的两条路走不通同一个 run。 */}
            </>
            )}
            </div>
          <div className="ai-compose-divider" />
          <Input.TextArea
            autoSize={{ minRows: 1, maxRows: 5 }}
            placeholder={mini ? miniPlaceholder ?? t('icanvas.ai.placeholder', { defaultValue: '想要怎么改这份画布？' }) : t('ai.input.placeholder')}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPressEnter={(e) => {
              if (!e.shiftKey) {
                e.preventDefault()
                handleSend()
              }
            }}
            disabled={planning || (running && !hasPendingConfirm)}
            variant="borderless"
          />
          {/* ⚠️ 对齐**写在行内**（不在 CSS 里）：mini 下左边那组是 `display:none`，
              而 `space-between` 只剩一个孩子时会把它摆到**左边** —— 得按模式换 `flex-end`
              （用户口径：「发送按钮放右侧」）。 */}
          <div
            className="ai-compose-actions"
            style={{ display: 'flex', alignItems: 'center', justifyContent: mini ? 'flex-end' : 'space-between', marginTop: mini ? 0 : 8 }}
          >
            {/* 「添加文件 / 粘贴数据」在 mini（底部小卡片）里收起来：那张卡的输入文件是
                **钉死**的（当前这份画布），摆着两颗按钮等于让用户去改一个改不动的东西。 */}
            <Space size={8} className={mini ? 'ai-files-region-hidden' : undefined}>
              <Button className="ai-files-add-pill" size="small" icon={<PlusOutlined />} onClick={() => setProcessPickerOpen(true)} style={{ fontSize: 12 }}>{t('ai.files.choose')}</Button>
              <Button className="ai-files-paste-pill" size="small" icon={<SnippetsOutlined />} onClick={() => setPasteOpen(true)} style={{ fontSize: 12 }}>{t('ai.paste.title')}</Button>
            </Space>
            <Space size={8}>
              <Button
                className="ai-send-pill"
                type="primary"
                size="small"
                icon={<SendOutlined />}
                loading={planning}
                disabled={!input.trim() || running}
                onClick={() => handleSend()}
              >
                {t('ai.send.button')}
              </Button>
            </Space>
          </div>
          </div>
        </div>
      </div>

      {/* 已选文件完整列表对话框（处理文件）：搜索 + 行内移除 + 底部计数/删除/全选 */}
      <Modal
        title={t('ai.modal.processFiles', { count: selectedFiles.length })}
        open={showAllFiles}
        onCancel={() => setShowAllFiles(false)}
        width={560}
        footer={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('ai.files.selectedCount', { count: deleteSelected.size })}
            </Typography.Text>
            {deleteSelected.size > 0 && (
              <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={confirmDeleteSelected}>
                {t('ai.common.delete')}
              </Button>
            )}
            <span style={{ flex: 1 }} />
            <Checkbox
              checked={allFilesChecked}
              indeterminate={someFilesChecked}
              onChange={toggleSelectAll}
              disabled={visibleIds.length === 0}
            >
              {allFilesChecked ? t('ai.sess.deselectAll') : t('ai.sess.selectAll')}
            </Checkbox>
          </div>
        }
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <Input
            placeholder={t('ai.files.search')}
            allowClear
            size="small"
            prefix={<SearchOutlined />}
            value={allFilesKeyword}
            onChange={(e) => setAllFilesKeyword(e.target.value)}
            style={{ flex: 1 }}
          />
        </div>
        {allFilesVisible.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={allFilesKeyword ? t('ai.files.noMatch', { keyword: allFilesKeyword }) : t('ai.files.none')}
            style={{ padding: '16px 0' }}
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 420, overflow: 'auto' }}>
            {allFilesVisible.map((f) => (
              <SelectedFileChip
                key={f.id}
                f={f}
                folderPath={folderPathOf(f.group, projectGroups)}
                isTemplate={templateFile?.id === f.id}
                canBeTemplate={!isMediaFile(f)}
                onToggleTemplate={() => toggleTemplate(f)}
                onOpen={(file) => {
                  setShowAllFiles(false)
                  onOpenFile(file)
                }}
                onCopy={(n) => void copyFileName(n, message)}
                leading={
                  <Checkbox
                    checked={deleteSelected.has(f.id)}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleDeleteSelect(f.id)}
                  />
                }
                trailing={
                  <Space size={4} style={{ flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                    <Tooltip title={t('ai.files.remove')}><Button type="text" size="small" icon={<CloseOutlined />} onClick={() => removeFile(f.id)} /></Tooltip>
                  </Space>
                }
              />
            ))}
          </div>
        )}
      </Modal>

      {/* 文件选择器：多选（整目录级联），确认整体替换处理文件 */}
      <FilePickerModal
        open={processPickerOpen}
        title={t('ai.picker.processTitle')}
        mode="multiple"
        candidates={projectFiles}
        groups={projectGroups}
        pickedIds={selectedFiles.map((f) => f.id)}
        searchPlaceholder={t('ai.files.search')}
        emptyText={t('ai.picker.noProcessFiles')}
        onConfirm={confirmProcessPick}
        getContainer={panelOverlayContainer}
        onCancel={() => setProcessPickerOpen(false)}
      />

      {/* 粘贴数据导入：表格文本 + 可选文件名（默认根级 csv，撞名加序号） */}
      <Modal
        title={t('ai.paste.title')}
        open={pasteOpen}
        onCancel={() => setPasteOpen(false)}
        onOk={handlePasteImport}
        confirmLoading={pasting}
        okText={t('ai.paste.import')}
        cancelText={t('ai.common.cancel')}
        okButtonProps={{ disabled: !pasteText.trim() }}
        width={720}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t('ai.paste.hint')}
          </Typography.Text>
          <Input.TextArea
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder={t('ai.paste.placeholder')}
            autoSize={{ minRows: 14, maxRows: 24 }}
            autoFocus
          />
          <Input
            value={pasteName}
            onChange={(e) => setPasteName(e.target.value)}
            placeholder={defaultPasteName()}
            maxLength={60}
            allowClear
          />
        </div>
      </Modal>

      {/* 对话产出文件全部分页查看 */}
      <Modal
        title={t('ai.modal.outputs', { count: viewOutputs?.files.length ?? 0 })}
        open={viewOutputs !== null}
        onCancel={() => setViewOutputs(null)}
        footer={[
          (viewOutputs?.files.length ?? 0) > 1 && (
            <Button key="batch" icon={<DownloadOutlined />} onClick={() => handleBatchDownload(viewOutputs!.runId)}>
              {t('ai.download.batchAll')}
            </Button>
          ),
          <Button key="close" onClick={() => setViewOutputs(null)}>
            {t('ai.common.close')}
          </Button>,
        ].filter(Boolean)}
        width={620}
      >
        <OutputFilesList
          files={viewOutputs?.files ?? []}
          updatedIds={viewOutputs ? updatedIdsOf(viewOutputs.runId) : undefined}
          onOpen={(f) => {
            setViewOutputs(null)
            onOpenFile(f)
          }}
        />
      </Modal>

      {/* 重命名会话对话框 */}
      <Modal
        title={t('ai.sess.renameTitle')}
        open={renameOpen}
        onOk={handleRename}
        onCancel={() => setRenameOpen(false)}
        confirmLoading={renaming}
        okText={t('ai.common.save')}
        cancelText={t('ai.common.cancel')}
      >
        <Input
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onPressEnter={handleRename}
          placeholder={t('ai.sess.namePlaceholder')}
          maxLength={50}
          autoFocus
        />
      </Modal>

    </div>
  )
})

/** agent 工具名 → 用户友好步骤文案（实时进度时间线用；不暴露技术术语）。
 *  这张表同时是中文兜底：i18n 键由工具名推导（data_exec → ai.step.dataExec），
 *  语言包里没有对应键时回落这里的原文。 */
const AGENT_STEP_LABELS: Record<string, string> = {
  data_exec: '正在分析数据',
  create_workbook: '正在生成表格',
  write_cells: '正在写入数据',
  style_range: '正在设置格式',
  set_column_widths: '正在调整列宽',
  set_row_heights: '正在调整行高',
  merge_cells: '正在合并单元格',
  add_chart: '正在添加图表',
  add_pivot_table: '正在添加透视表',
  add_table: '正在添加表格',
  add_comment: '正在添加批注',
  add_picture: '正在插入图片',
  open_workbook: '正在读取文件',
  list_sheets: '正在读取文件',
  read_rows: '正在读取数据',
  create_docx: '正在生成 Word 文档',
  create_pptx: '正在生成 PPT 演示',
  create_xlsm: '正在生成宏工作簿',
  inject_vba: '正在处理宏功能',
  read_vba: '正在读取宏',
  scan_vba: '正在检查宏',
  delete_vba_module: '正在整理宏',
  rename_vba_module: '正在整理宏',
  vision_extract: '正在识别图片/PDF',
  pdf_pages: '正在读取 PDF',
  inspect_dataset: '正在查看数据字段',
  query_data: '正在统计汇总',
  create_report: '正在生成报表',
  append_file: '正在写入文件',
  confirm: '正在准备方案',
  web_snapshot: '正在截图预览',
  web_pdf: '正在生成 PDF',
  open_in_app: '正在应用内打开',
  finalize: '正在完成',
}

/** 工具名 → i18n 步骤文案：data_exec → ai.step.dataExec；未知工具回落「正在处理」 */
function agentStepLabel(tool: string): string {
  const zh = AGENT_STEP_LABELS[tool]
  if (!zh) return i18n.t('ai.step.other', { defaultValue: '正在处理' })
  const camel = tool.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
  return i18n.t(`ai.step.${camel}`, { defaultValue: zh })
}

/** 步骤的关联文件名/目标名（写表格/图表类取 sheet，其余取 file/name），没有则空 */
function agentStepDetail(tool: string, args: unknown): string {
  if (!args || typeof args !== 'object') return ''
  const a = args as Record<string, unknown>
  const v =
    tool === 'add_chart' || tool === 'add_pivot_table' || tool === 'add_table' || tool === 'add_comment' || tool === 'write_cells' || tool === 'style_range'
      ? a.sheet
      : typeof a.file === 'string'
        ? a.file
        : typeof a.name === 'string'
          ? a.name
          : undefined
  return typeof v === 'string' && v ? v : ''
}

/** 配对 running+结果 为同一步、跳过 llm 纯思考步；返回执行步骤序列（供时间线/执行计划共用） */
function groupAgentTrace(trace?: AgentTraceEntry[]): { label: string; detail: string; status: 'running' | 'ok' | 'error' }[] {
  const steps: { label: string; detail: string; status: 'running' | 'ok' | 'error' }[] = []
  const arr = trace ?? []
  for (let i = 0; i < arr.length; i++) {
    const t = arr[i]
    if (t.tool === 'llm') continue
    const label = agentStepLabel(t.tool)
    const detail = agentStepDetail(t.tool, t.args)
    if (t.status === 'running') {
      const nxt = arr[i + 1]
      const status = nxt && nxt.tool === t.tool && nxt.status !== 'running' ? nxt.status : 'running'
      steps.push({ label, detail, status })
      if (status !== 'running') i += 1
    } else {
      steps.push({ label, detail, status: t.status })
    }
  }
  return steps
}

/** 运行状态行：生成中 → 执行中 → 完成/失败 */
function RunStatusLine({ run }: { run: RunRecord }) {
  const { t } = useTranslation()
  const { Text } = Typography
  if (run.status === 'pending') {
    return (
      <Space>
        <LogoLoading size="tiny" variant="inline" />
        <Text type="secondary" style={{ fontSize: 13 }}>
          {t('ai.run.generatingScript')}
        </Text>
      </Space>
    )
  }
  if (run.status === 'running') {
    return (
      <Space>
        <LogoLoading size="tiny" variant="inline" />
        <Text type="secondary" style={{ fontSize: 13 }}>
          {run.scriptCode && (run.outputFiles?.length ?? 0) > 0
            ? t('ai.files.producedEllipsis', { count: run.outputFiles?.length ?? 0 })
            : run.progress
              ? t('ai.run.identifyingPage', { done: run.progress.done, total: run.progress.total })
              : t('ai.run.executing')}
        </Text>
      </Space>
    )
  }
  if (run.status === 'paused') {
    return (
      <Space>
        <Tag color="orange">{t('ai.status.paused')}</Tag>
        <Text type="secondary" style={{ fontSize: 13 }}>
          {run.scriptCode
            ? t('ai.run.pausedProduced', { count: run.outputFiles?.length ?? 0 })
            : t('ai.run.pausedIdentified', { done: run.progress?.done ?? 0, total: run.progress?.total ?? '?' })}
        </Text>
      </Space>
    )
  }
  if (run.status === 'done') {
    return (
      <Space>
        <Tag color="green">{t('ai.status.done')}</Tag>
        <Text style={{ fontSize: 13 }}>{t('ai.run.outputCount', { count: run.outputFiles?.length ?? 0 })}</Text>
      </Space>
    )
  }
  if (run.status === 'cancelled') {
    return (
      <Space>
        <Tag color="default">{t('ai.status.cancelled')}</Tag>
        <Text type="secondary" style={{ fontSize: 13, whiteSpace: 'nowrap' }}>
          {t('ai.run.cancelled')}
        </Text>
      </Space>
    )
  }
  return (
    <Space>
      <Tag color="red">{t('ai.status.failed')}</Tag>
      <Text type="secondary" style={{ fontSize: 13 }}>
        {t('ai.run.failed')}
      </Text>
    </Space>
  )
}
