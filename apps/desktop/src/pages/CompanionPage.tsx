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
import { dshSessionIdOf, launchSpecFor } from '../lib/dsh'
import { dshClientTools } from '../lib/dsh-client-tools'
import { listDir, stat } from '../lib/ipc-fs'
import { basename, dirname } from '../lib/path'
import { finalizeSnapshot, snapshotBeforeExec } from '../lib/file-versions'
import { emit } from '@tauri-apps/api/event'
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

/** 构建 COM 就地注入 VBA 的 python 脚本（对已打开的 .xlsm 写/覆盖标准模块或 ThisWorkbook）。
 *  JSON.stringify 产出的字符串字面量是合法 python 字符串；剥离可能误带的 Attribute VB_Name 头。 */
function buildVbaInjectScript(moduleName: string, vba: string): string {
  const nameLit = JSON.stringify(moduleName)
  const vbaLit = JSON.stringify(vba)
  return [
    `try:`,
    `    proj = wb.VBProject`,
    `except Exception as e:`,
    `    raise RuntimeError("无法访问 VBA 工程（Excel/WPS 需开启「信任对 VBA 工程对象模型的访问」），可改用主窗 AI 的宏功能。详情: " + str(e))`,
    `comp = None`,
    `try:`,
    `    comp = proj.VBComponents.Item(${nameLit})`,
    `except Exception:`,
    `    pass`,
    `if comp is None:`,
    `    comp = proj.VBComponents.Add(1)  # vbext_ct_StdModule`,
    `    comp.Name = ${nameLit}`,
    `cm = comp.CodeModule`,
    `vba = ${vbaLit}`,
    `if vba.lstrip().lower().startswith("attribute vb_name"):`,
    `    _, _, vba = vba.partition(chr(10))`,
    `n = cm.CountOfLines`,
    `if n > 0:`,
    `    cm.DeleteLines(1, n)`,
    `cm.AddFromString(vba)`,
    `try:`,
    `    app.DisplayAlerts = False`,
    `except Exception:`,
    `    pass`,
    `wb.Save()`,
    `print("已写入 VBA 模块: " + ${nameLit})`,
  ].join('\n')
}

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
        const alive = await o.office.engineAlive(ctx.engine as OfficeEngine)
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

  const sendText = async (raw: string) => {
    stickListNow()
    const text = raw.trim()
    if (!text || !ctx) return
    // 模型正在桥上等确认：这一句话就是**对方案的修改要求**，交回桥上让同一个 turn 继续。
    //
    // ⚠️ **只有那一轮还活着才算数**（`busy` 是它还在跑的判据）。死引用就丢掉，照常开新的一轮。
    if (confirmReq && busy) {
      const req = confirmReq
      setInput('')
      setMessages((m) => [...m, { role: 'user', content: text }])
      setConfirmReq(null)
      // 等确认时说的这句话 = **对方案的补充要求**（选择本身在弹窗里做）
      req.accept({ instructions: text })
      return
    }
    if (confirmReq) setConfirmReq(null)
    if (busy) return
    setInput('')
    setMessages((m) => [...m, { role: 'user', content: text }])
    setBusy(true)
    setLiveChoices([])
    lastStateRef.current = null
    const dir = dirname(ctx.path)
    const beforeFiles = new Set((await listDir(dir).catch(() => [])).map((p) => basename(p)))
    try {
      const routing = await getLlmRouting()
      const o = await getOrchestration()
      /** 每次就地执行：先拍快照，执行后按是否有变化收尾（留版本历史），并通知主窗刷新预览。 */
      const execute = async (code: string) => {
        const before = await stat(ctx.path).catch(() => null)
        const snap = await snapshotBeforeExec(o.dataDir, ctx.path).catch(() => null)
        let snapDone = false
        try {
          const res = await realExecOnOpenFile(ctx.engine as OfficeEngine, ctx.path, code, 120)
          if (!res.ok) throw new Error(res.message ?? '执行失败')
          let after = await stat(ctx.path).catch(() => null)
          // 模型改了打开的文件却没调 Save()：补一次保存，否则磁盘不变、预览与历史都没有
          const looksMutating = /\.(Delete|Add|Insert|Move|Copy|Clear|Value|Formula|NumberFormat|Font|Interior|Merge|Unmerge|Text|Shapes)\b/i.test(code)
          const alreadySaved = /\.Save\s*\(/i.test(code)
          if (before && after && before[0] === after[0] && before[1] === after[1] && looksMutating && !alreadySaved) {
            const saveCode = ctx.engine === 'word' ? 'doc.Save()' : ctx.engine === 'ppt' ? 'prs.Save()' : 'wb.Save()'
            await realExecOnOpenFile(ctx.engine as OfficeEngine, ctx.path, saveCode, 60).catch(() => undefined)
            after = await stat(ctx.path).catch(() => null)
          }
          const changed = !!(before && after && (before[0] !== after[0] || before[1] !== after[1]))
          await finalizeSnapshot(o.dataDir, snap, changed, 'ai-companion')
          snapDone = true
          if (changed) {
            void emit('companion-file-changed', { path: ctx.path, projectId: ctx.projectId }).catch(() => undefined)
            void notifyProjectFilesChanged(ctx.projectId).catch(() => undefined)
          }
          return res
        } catch (e) {
          if (!snapDone) await finalizeSnapshot(o.dataDir, snap, false, 'ai-companion').catch(() => undefined)
          throw e
        }
      }
      /**
       * **伴随小窗的工具执行口**（交给 dsh 的三个工具在这一层落地）。
       *
       * ⚠️ 三族共用这一段（不按族分三份）：差别只有两处，都按 `family` 分派——
       * **读回来的形状**（表格是数组、文档/演示是对象）与**工具的变量名**（`wb`/`doc`/`prs`
       * 由 sidecar 注入，这里不用管）。
       */
      const companionExec = async (name: string, args: unknown): Promise<{ ok: boolean; markdown: string }> => {
        const family = familyOfPath(ctx.path)
        // ---- 读：用户此刻开着的那一份（未保存的改动也在里面）----
        if (name.startsWith('read_open_')) {
          const a = (args ?? {}) as { maxRows?: number; sheets?: string[] }
          const wantRows = Number(a.maxRows)
          const maxRows = Number.isFinite(wantRows) && wantRows > 0 ? Math.min(Math.floor(wantRows), 1000) : undefined
          const snap = await readOpenFileSnapshot(ctx.engine as OfficeEngine, ctx.path, maxRows ?? 10).catch(() => null)
          if (!snap) return { ok: true, markdown: '（读不到内容：文件可能已被移动/删除，或 Office/WPS 窗口已关闭）' }
          if (family === 'doc') return { ok: true, markdown: formatDocSample(snap as DocSnapshot, { maxParagraphs: maxRows }) }
          if (family === 'deck') return { ok: true, markdown: formatDeckSample(snap as DeckSnapshot) }
          const snaps = (Array.isArray(snap) ? snap : []) as WorkbookSnapshot[]
          if (!snaps.length) return { ok: true, markdown: '（读不到工作簿内容：文件可能已被移动/删除，或 Excel/WPS 窗口已关闭）' }
          return { ok: true, markdown: formatWorkbookSample(snaps, { maxRows, focusSheets: a.sheets }) }
        }
        // ---- 写：在用户**此刻打开着的**那个实例上就地执行 ----
        if (name.startsWith('exec_on_open_')) {
          const a = (args ?? {}) as { code?: string; lang?: string; moduleName?: string }
          const code = String(a.code ?? '').trim()
          if (!code) return { ok: false, markdown: '没有给代码。' }
          const isVba = family === 'sheet' && String(a.lang ?? 'python').toLowerCase() === 'vba'
          // 宏写不进非 .xlsm 的工程（只对表格族有意义）
          if (isVba && !/\.xlsm$/i.test(ctx.path)) {
            return {
              ok: false,
              markdown:
                '当前文件不是 .xlsm，宏写不进文件工程。请让用户先对它执行「转为 xlsm」（目录树右键或预览区按钮），转换后再写宏。',
            }
          }
          const script = isVba ? buildVbaInjectScript(a.moduleName || 'Module1', code) : code
          try {
            const res = await execute(script)
            const bits: string[] = []
            if (res.stdout?.trim()) bits.push(`stdout:\n${res.stdout.trim()}`)
            bits.push('已在打开的实例上就地执行（有改动会留一版快照）')
            return { ok: true, markdown: bits.join('\n') }
          } catch (e) {
            return { ok: false, markdown: `执行失败：${e instanceof Error ? e.message : String(e)}` }
          }
        }
        return { ok: false, markdown: `这个入口没有名为 ${name} 的工具。` }
      }

      // **dsh 那一轮**（与 SheetPilot 同一套）：启动参数只有一个来源 `launchSpecFor`。
      const launch = launchSpecFor({ dataDir: o.dataDir, endpoint: routing.agent })
      const run = await o.runs.sendDshTurn({
        launch,
        projectId: ctx.projectId,
        sessionId: dshSessionIdOf(`companion:${ctx.path}`),
        text,
        // **没有备料**：伴随窗的输入就是"用户此刻开着的那份文件"
        fileIds: [],
        entry: 'companion',
        // 工具表**按当前文件族给**：docx 的伴随窗拿到的就是 doc 那套
        tools: dshClientTools('companion', familyOfPath(ctx.path)),
        language: i18n.language || 'zh-CN',
        executeTool: companionExec,
        onRun: (r) => {
          liveRunRef.current = r.id
        },
        onState: (s) => {
          lastStateRef.current = s
          setDshState(s)
        },
        onConfirmRequest: setConfirmReq,
        onApproval: setApprovalReq,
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
        onAnswered={(a: ConfirmAnswer) =>
          setLiveChoices((prev) => [
            ...prev,
            { ...a, question: confirmReq?.text, step: dshState?.step, ts: new Date().toISOString() },
          ])
        }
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
