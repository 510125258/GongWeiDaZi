import { useEffect, useRef, useState } from 'react'
import { App as AntApp, Button, Empty, Input, Tooltip } from 'antd'
import { CloseOutlined, DeleteOutlined, PushpinOutlined, RobotOutlined, SendOutlined, StopOutlined } from '@ant-design/icons'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { useTranslation } from 'react-i18next'
import {
  cancelRun,
  getCompanionContext,
  hideCompanionWindow,
  notifyProjectFilesChanged,
  readOpenFileSnapshot,
  realExecOnOpenFile,
  registerGeneratedProjectFiles,
} from '../client-api'
import { getOrchestration } from '../orchestration'
import { getLlmRouting } from '../lib/llm-routing'
import { AiConfigMissingError } from '../lib/llm-routing'
import { listDir } from '../lib/ipc-fs'
import { basename, dirname } from '../lib/path'
import { IpcStore } from '../lib/store'
import { useStickToBottom } from '../lib/stick-to-bottom'
import { ChatMessageList, type ChatItem } from '../components/chat/ChatMessageList'
import { AgentTurnView } from '../components/chat/AgentTurnView'
import { ConfirmModal } from '../components/chat/ConfirmModal'
import { ApprovalModal } from '../components/chat/ApprovalModal'
import type { ConfirmAnswer, ConfirmRequest } from '../lib/confirm'
import type { ApprovalRequest } from '../lib/approval'
import type { AgentSessionState } from '../lib/agent-session'
import type { RunChoice } from '@gongweidazi/shared'
import { familyOfPath, type DeckSnapshot, type DocSnapshot, type OfficeEngine, type WorkbookSnapshot } from '../lib/office-client'
import { formatWorkbookSample } from '../lib/workbook-sample'
import { formatDeckSample, formatDocSample } from '../lib/office-sample'

interface Ctx {
  engine: string
  path: string
  projectId: string
  group: string
}

interface CompanionMsg {
  role: 'user' | 'assistant'
  content: string
  state?: AgentSessionState
  choices?: RunChoice[]
  failed?: boolean
}

interface PersistedMsg {
  role: 'user' | 'assistant'
  content: string
  choices?: RunChoice[]
  failed?: boolean
}

/** 伴随会话按文件路径关联（引擎切换共享同一份历史）。 */
const convStore = new IpcStore<{ id: string; messages: PersistedMsg[] }>('companion-conversations')

const APP_BADGE: Record<string, { tone: 'office' | 'wps'; label: string }> = {
  excel: { tone: 'office', label: 'Office' },
  word: { tone: 'office', label: 'Office' },
  ppt: { tone: 'office', label: 'Office' },
  wps: { tone: 'wps', label: 'WPS' },
}
const badgeOf = (engine: string) => APP_BADGE[engine] ?? { tone: 'office' as const, label: String(engine) }

export function CompanionPage() {
  const { t, i18n } = useTranslation()
  const { message } = AntApp.useApp()
  const win = (() => {
    try {
      return getCurrentWebviewWindow()
    } catch {
      return null
    }
  })()
  const [ctx, setCtx] = useState<Ctx | null>(null)
  const [messages, setMessages] = useState<CompanionMsg[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [pinned, setPinned] = useState(true)
  const [closing, setClosing] = useState(false)
  const [dshState, setDshState] = useState<AgentSessionState | null>(null)
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null)
  const [approvalReq, setApprovalReq] = useState<ApprovalRequest | null>(null)
  const [liveChoices, setLiveChoices] = useState<RunChoice[]>([])
  const [convKey, setConvKey] = useState('')
  const liveRunRef = useRef('')
  const lastStateRef = useRef<AgentSessionState | null>(null)
  const { setBox: setStickBox, stickNow: stickListNow } = useStickToBottom()

  const loadCtx = async () => {
    try {
      const c = await getCompanionContext()
      if (!c) return setCtx(null)
      setCtx({ engine: c.engine, path: c.path, projectId: c.projectId, group: c.group })
      setClosing(false)
      const key = `companion:${c.path}`
      setConvKey(key)
      const saved = await convStore.get(key).catch(() => undefined)
      if (saved) setMessages(saved.messages.map((m) => ({ ...m })))
    } catch {
      setCtx(null)
    }
  }

  useEffect(() => {
    void loadCtx()
    let unlisten: (() => void) | undefined
    import('@tauri-apps/api/event').then(({ listen }) =>
      listen('companion-context-changed', () => {
        void loadCtx()
      }).then((un) => {
        unlisten = un
      }),
    )
    return () => unlisten?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 默认置顶
  useEffect(() => {
    win?.setAlwaysOnTop(pinned).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [win])

  // 持久化（只存业务字段）
  useEffect(() => {
    if (!convKey) return
    const persisted: PersistedMsg[] = messages.map((m) => ({
      role: m.role,
      content: m.content,
      ...(m.choices?.length ? { choices: m.choices } : {}),
      ...(m.failed ? { failed: true } : {}),
    }))
    convStore
      .get(convKey)
      .then(async (existing) => {
        if (existing) await convStore.update({ id: convKey, messages: persisted })
        else await convStore.create({ id: convKey, messages: persisted })
      })
      .catch(() => {})
  }, [messages, convKey])

  // 文件关闭 → 隐藏并清空伴生窗（连续 2 次判假才动作）
  useEffect(() => {
    if (!ctx) return
    let stopped = false
    let fails = 0
    const timer = setInterval(async () => {
      try {
        const o = await getOrchestration()
        const alive = await o.office.engineAlive(ctx.engine)
        if (stopped) return
        if (!alive) {
          fails += 1
          if (fails >= 2) {
            clearInterval(timer)
            await hideCompanionWindow().catch(() => undefined)
          }
        } else {
          fails = 0
        }
      } catch {
        /* 轮询失败忽略 */
      }
    }, 1500)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [ctx])

  const togglePin = async () => {
    if (!win) return
    const next = !pinned
    setPinned(next)
    await win.setAlwaysOnTop(next).catch(() => undefined)
  }

  const newSession = async () => {
    setMessages([])
    if (convKey) await convStore.delete(convKey).catch(() => undefined)
  }

  const close = async () => {
    setClosing(true)
    await hideCompanionWindow().catch(() => setClosing(false))
  }

  const cancelTurn = () => {
    const runId = liveRunRef.current
    setConfirmReq(null)
    setApprovalReq(null)
    if (ctx && runId) void cancelRun(ctx.projectId, runId).catch(() => undefined)
  }

  const snapshotText = async (): Promise<string> => {
    if (!ctx) return ''
    const snap = await readOpenFileSnapshot(ctx.engine as OfficeEngine, ctx.path, 10)
    const family = familyOfPath(ctx.path)
    if (family === 'sheet') return formatWorkbookSample(snap as WorkbookSnapshot[])
    if (family === 'doc') return formatDocSample(snap as DocSnapshot)
    return formatDeckSample(snap as DeckSnapshot)
  }

  const sendText = async (raw: string) => {
    stickListNow()
    const text = raw.trim()
    if (!text || busy || !ctx) return
    setInput('')
    setMessages((m) => [...m, { role: 'user', content: text }])
    setBusy(true)
    setLiveChoices([])
    lastStateRef.current = null
    const dir = dirname(ctx.path)
    const beforeFiles = new Set((await listDir(dir).catch(() => [])).map((p) => basename(p)))
    try {
      const routing = await getLlmRouting()
      const snapshot = await snapshotText().catch(() => '')
      const o = await getOrchestration()
      const run = await o.runs.sendCompanionTurn({
        projectId: ctx.projectId,
        sessionId: `companion:${ctx.path}`,
        routing,
        text,
        path: ctx.path,
        snapshot,
        execute: (code) => realExecOnOpenFile(ctx.engine as OfficeEngine, ctx.path, code, 120),
        language: i18n.language || 'zh-CN',
        onRun: (r) => {
          liveRunRef.current = r.id
        },
        onState: (s) => {
          lastStateRef.current = s
          setDshState(s)
        },
        onConfirmRequest: setConfirmReq,
        onApprovalRequest: setApprovalReq,
      })
      const state = lastStateRef.current ?? undefined
      if (run.agentSummary) {
        setMessages((m) => [...m, { role: 'assistant', content: run.agentSummary as string, state, choices: run.turnChoices }])
      } else if (run.status !== 'done') {
        setMessages((m) => [
          ...m,
          { role: 'assistant', content: run.error ?? t('companion.execFailed', { defaultValue: '执行失败，请重试' }), failed: true },
        ])
      }
      // 打开文件的目录里新增的文件登记进项目树
      const afterFiles = new Set((await listDir(dir).catch(() => [])).map((p) => basename(p)))
      const newNames = [...afterFiles].filter((n) => !beforeFiles.has(n) && !n.startsWith('~$'))
      if (newNames.length) {
        await registerGeneratedProjectFiles(ctx.projectId, ctx.group, dir, newNames).catch(() => undefined)
        void notifyProjectFilesChanged(ctx.projectId).catch(() => undefined)
      }
    } catch (e) {
      if (e instanceof AiConfigMissingError) {
        message.warning(t('aiSettings.needConfig', { defaultValue: '请先在「AI 设置」配置远程 AI 接口' }))
        window.dispatchEvent(new Event('gongweidazi:open-ai-settings'))
      } else {
        message.error((e as Error).message)
      }
      setMessages((m) => [
        ...m,
        { role: 'assistant', content: (e as Error).message, failed: true },
      ])
    } finally {
      liveRunRef.current = ''
      setBusy(false)
      setDshState(null)
      setConfirmReq(null)
    }
  }

  const send = () => void sendText(input)

  const copyText = (text: string) => {
    navigator.clipboard.writeText(text).catch(() => {})
  }

  const items: ChatItem[] = [
    ...messages.map((m, i): ChatItem => {
      if (m.role === 'user') {
        return {
          key: `u${i}`,
          role: 'user',
          text: m.content,
          onCopy: () => copyText(m.content),
          onResend: () => void sendText(m.content),
        }
      }
      return {
        key: `a${i}`,
        role: 'assistant',
        frame: 'bubble',
        body: m.failed ? (
          <span style={{ color: '#cf1322' }}>{m.content}</span>
        ) : (
          <AgentTurnView state={m.state} summary={m.content} choices={m.choices} />
        ),
      }
    }),
    ...(busy
      ? [
          {
            key: '__live',
            role: 'assistant' as const,
            frame: 'bubble' as const,
            body: <AgentTurnView state={dshState} running choices={liveChoices} />,
            actions: (
              <Button size="small" type="text" icon={<StopOutlined />} onClick={cancelTurn} style={{ fontSize: 12, color: '#ff4d4f' }}>
                {t('ai.run.agentCancelBtn', { defaultValue: '取消' })}
              </Button>
            ),
          } as ChatItem,
        ]
      : []),
  ]

  const badge = ctx ? badgeOf(ctx.engine) : null
  const ctxFileName = ctx ? ctx.path.split(/[\\/]/).pop() : ''

  return (
    <div className="companion-page" style={closing ? { visibility: 'hidden' } : undefined}>
      <div className="companion-titlebar" data-tauri-drag-region>
        <span className="companion-title">
          {ctx && badge ? (
            <>
              <span className={`companion-app-badge ${badge.tone}`}>{badge.label}</span>
              <Tooltip title={ctx.path}>
                <span className="companion-file-name">{ctxFileName}</span>
              </Tooltip>
            </>
          ) : (
            <>
              <RobotOutlined /> {t('companion.openTitle', { defaultValue: 'AI 助手' })}
            </>
          )}
        </span>
        <div className="win-controls">
          <Tooltip title={t('companion.newSession', { defaultValue: '新建会话' })}>
            <button className="wc-btn" onClick={() => void newSession()}>
              <DeleteOutlined />
            </button>
          </Tooltip>
          <Tooltip title={pinned ? t('companion.unpin', { defaultValue: '取消置顶' }) : t('companion.pin', { defaultValue: '置顶' })}>
            <button className={`wc-btn ${pinned ? 'companion-pin-active' : 'companion-pin-flat'}`} onClick={() => void togglePin()}>
              <PushpinOutlined />
            </button>
          </Tooltip>
          <Tooltip title={t('companion.close', { defaultValue: '关闭' })}>
            <button className="wc-btn wc-close" onClick={() => void close()}>
              <CloseOutlined />
            </button>
          </Tooltip>
        </div>
      </div>

      <ConfirmModal
        req={confirmReq}
        onAnswered={(a: ConfirmAnswer) => setLiveChoices((prev) => [...prev, { ...a, step: dshState?.step, ts: new Date().toISOString() }])}
        onDone={() => setConfirmReq(null)}
        onCancelRun={cancelTurn}
      />
      <ApprovalModal req={approvalReq} onDone={() => setApprovalReq(null)} />

      <div className="companion-list" ref={setStickBox}>
        <ChatMessageList
          items={items}
          empty={
            !ctx ? (
              <div className="companion-empty">
                <Empty description={t('companion.noContext', { defaultValue: '请先从主窗口用 Excel/WPS 打开文件' })} />
              </div>
            ) : undefined
          }
        />
      </div>

      <div className="companion-inputbar">
        <Input.TextArea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPressEnter={(e) => {
            if (!e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
          placeholder={t('companion.inputPlaceholder', { defaultValue: '描述你要对这份文件做什么…' })}
          autoSize={{ minRows: 1, maxRows: 4 }}
          disabled={(busy && !confirmReq) || !ctx}
        />
        <Button type="primary" icon={<SendOutlined />} onClick={send} loading={busy} disabled={(busy && !confirmReq) || !ctx || !input.trim()}>
          {t('companion.send', { defaultValue: '发送' })}
        </Button>
      </div>
    </div>
  )
}
