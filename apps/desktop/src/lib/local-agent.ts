/**
 * **工位搭子 本地 Agent**（独立运行）。
 *
 * 一轮任务 = 一个很小的循环：
 *   模型输出**一个 JSON 动作** → 客户端执行 → 结果回填 → 下一步 → `final`。
 *
 * 为什么不用 OpenAI tool_calls：本地 3B 在 `tool_calls` 上不稳定，实测会把调用写成
 * 文本/代码块。这里用固定 JSON 协议 + 容错解析，模型只需要输出一个对象。
 */
import { readFileB64 } from './ipc-fs'
import { fetch } from './fetch'
import { createAgentSessionState, type AgentSessionState, type AgentToolCard } from './agent-session'
import type { AiEndpoint } from './llm-types'
import { chatTuning } from './llm-routing'
import { themeByName } from '@gongweidazi/shared'
import { AI_DECIDES, type ConfirmAnswer, type ConfirmOption, type ConfirmPreset } from './confirm'
import type { ApprovalOutcome } from './approval'
import reportSkillRaw from './skills/sheetpilot-report/SKILL.md?raw'

export interface AgentToolResult {
  ok: boolean
  text: string
}

export interface LocalAgentTools {
  list(): Promise<string[]>
  read(path: string): Promise<string>
  write(path: string, content: string): Promise<void>
  runPython(code: string): Promise<{ ok: boolean; code?: number | null; stdout?: string; stderr?: string; message?: string }>
  makeExcel(fileName: string, csv: string): Promise<void>
}

export interface LocalAgentOptions {
  sessionId: string
  endpoint: AiEndpoint
  vision?: AiEndpoint
  workspace: string
  files: { name: string; path: string }[]
  text: string
  language?: string
  signal?: AbortSignal
  onState: (s: AgentSessionState) => void
  tools: LocalAgentTools
  /** 模型调用 `confirm` 时挂起，等界面弹窗给出回答。没有入口时按"没确认"处理。 */
  onConfirm?: (req: {
    text: string
    mode?: 'single' | 'multi'
    options?: ConfirmOption[]
    preset?: ConfirmPreset
  }) => Promise<ConfirmAnswer>
  /** 数据已就绪但模型迟迟产不出文件时的确定性兜底渲染（目前实现 HTML）。返回工作区相对文件名。 */
  renderReport?: (opts: { formats: string[]; themeName?: string; dataJson?: string }) => Promise<string[]>
  /** 模型申请授权时交给界面弹窗；返回用户的选择（allowed-once 本次任务内有效）。 */
  onApproval?: (req: {
    toolName?: string
    reason?: string
    displayReason?: Record<string, string>
  }) => Promise<ApprovalOutcome>
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | unknown[]
}

interface Action {
  action: string
  args: Record<string, unknown>
}

const MAX_STEPS = 40
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i

function systemPrompt(workspace: string, files: { name: string; path: string }[], language?: string, reportSkill?: string): string {
  const manifest = files.length ? files.map((f) => `- ${f.name}`).join('\n') : '（没有选输入文件）'
  return `你是 工位搭子，一个办公文档助手。工作区：${workspace}
输入文件（在工作区里，从 inputs/ 开始）：
${manifest}

你每次只能输出**一个 JSON 对象**，不要输出 Markdown、解释或代码围栏。可用动作：
{"action":"list","args":{}}
{"action":"read","args":{"path":"inputs/a.txt"}}
{"action":"write","args":{"path":"out.txt","content":"..."}}
{"action":"excel","args":{"file_name":"明细.xlsx","csv":"列1,列2\\n值,值"}}
{"action":"python","args":{"code":"import openpyxl\\n..."}}
{"action":"confirm","args":{"text":"向用户确认的方案/进度","mode":"single","options":[{"label":"选项","description":"说明"}]}}
{"action":"confirm","args":{"text":"挑一套报表配色","preset":"report-theme"}}
{"action":"approval","args":{"tool":"python","reason":"为什么需要授权","displayReason":{"zh":"给用户看的一句话","en":"..."}}}
{"action":"present","args":{"files":["明细.xlsx"]}}
{"action":"final","args":{"text":"给用户看的最终答复"}}

规则：
- 输入在 inputs/，不要修改 inputs/ 里的文件；产出写到工作区根目录。
- **不要要求用户再添加/选择文件**：没有输入文件时也可以直接创建。
- 简单表格优先用 excel（CSV 文本会自动转成真正的 .xlsx）。
- 复杂 Excel/Word/PPT/PDF/图片处理用 python；可用 openpyxl、pandas、python-docx、python-pptx、pypdf、Pillow。
- **生成报表、覆盖已有文件等有明显副作用的操作前，必须先 confirm 让用户确认**，不要一条龙静默跑完。
- 需要用户**授权**才能做的动作（调用本机应用/COM、提权等）先发 approval；用户拒绝就不要执行那一步。
- 做报表时：按用户确认过的**报表类型、输出格式（HTML/PPT/Word/Excel）和主题配色**生成，不要自己改格式；用户选中的主题会以完整色号回传，必须照它渲染。
- 完成前先用 present 声明产出文件，再用 final 结束。
- 不确定时要先 read 或 list，不要凭空编造文件内容。
- 如果只是回答一个问题，直接 final。
- **只输出 JSON**，不要解释、不要 Markdown、不要代码围栏。
- 用${language && language.toLowerCase().startsWith('zh') ? '简体中文' : '用户的语言'}回答。${
    reportSkill
      ? `

# 报表产出技能（必须照此执行）
本客户端用 JSON 动作，不是工具调用：下文 skill 里的 \`confirm({...})\` 请写成
{"action":"confirm","args":{ ... }}（mode / options / preset 原样放进 args）。
ECharts 已在工作区 \`assets/echarts.min.js\`；文件很大，**不要整份读进上下文**，用 Python 读取并拼进 HTML。
本客户端没有 web_snapshot / read_image：HTML 自查改为用 Python 确认文件非空、并且文档里没有 http(s) 外链。

执行规程（优先于 skill 里的展开步骤）：
1. **先 confirm 报表内容（mode=multi）**：options 由你按这份数据给出（如 汇总概览 / 月度趋势 / 商品排行 / 省份分布 / 订单状态），
   让用户多选或自己加；不要先跑分析。
2. 再 confirm 格式（mode=multi）→ confirm 主题（preset=report-theme）。
3. 数据只算一次：用一个 Python 步骤读取源、算完所有指标、写到 \`_work/report_data.json\`。
   源里 商品金额/实付金额/净销售额 为空时，按 数量×单价、商品金额-优惠金额、实付金额-退款金额 推算。
   **不要重复重算**，也不要再写第二份数据 JSON。
4. 直接用 Python 生成所选格式的最终文件（写到工作区根目录）：HTML 读 \`assets/echarts.min.js\` 内联；
   Excel/Word/PPT 分别用 openpyxl / python-docx / python-pptx。
   ⚠️ HTML 里的 JS 字符串**不能出现裸换行**：需要换行一律写 \\n（例如 formatter:'{b}\\n{d}%'），
   否则整段脚本会语法错误，页面看起来就是"数据是空的"。
5. present 只列最终报表文件（每种格式一条），不要 present \`_work/\` 或 .json 中间文件；然后 final。

${reportSkill}`
      : ''
  }`
}

/** 用户是不是在要求**新建**一份表格（没有输入文件时的快路径）。 */
function isExcelCreateRequest(text: string): boolean {
  const t = text.toLowerCase()
  return (
    /excel|xlsx|表格|明细|销售表/.test(t) &&
    /生成|创建|新建|造|做一?个|写一?份|帮我做/.test(text)
  )
}

function csvFromModel(raw: string): string {
  const fenced = raw.match(/```(?:csv)?\s*([\s\S]*?)```/i)
  const text = (fenced ? fenced[1] : raw).replace(/\r\n/g, '\n').trim()
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const start = lines.findIndex((l) => l.includes(',') && !/^[\[{]/.test(l))
  if (start < 0) return ''
  const rows = lines.slice(start).filter((l) => l.includes(','))
  return rows.length >= 2 ? rows.join('\n') : ''
}

async function chat(endpoint: AiEndpoint, messages: ChatMessage[], signal?: AbortSignal): Promise<string> {
  const res = await fetch(`${endpoint.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: endpoint.model,
      messages,
      temperature: 0.2,
      stream: false,
      ...chatTuning(endpoint.baseUrl),
    }),
    signal,
    timeoutMs: 300_000,
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`AI 接口返回 ${res.status}: ${text.slice(-500)}`)
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`AI 接口返回的不是 JSON: ${text.slice(-500)}`)
  }
  const choices = (json as { choices?: { message?: { content?: unknown } }[] }).choices
  const content = choices?.[0]?.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((b) => (typeof b === 'string' ? b : String((b as { text?: string })?.text ?? '')))
      .join('')
  }
  return ''
}

/** 从模型输出里抠出第一个 JSON 对象（容忍代码围栏、前后解释、双大括号）。 */
function extractJson(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const text = (fenced ? fenced[1] : raw).trim()
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

function parseAction(raw: string): Action {
  const obj = extractJson(raw)
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    const rec = obj as Record<string, unknown>
    const action = String(rec.action ?? rec.name ?? rec.tool ?? '').trim()
    const args = (rec.args ?? rec.arguments ?? rec.input ?? {}) as unknown
    if (action) return { action, args: args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {} }
  }
  // 模型没按协议走：把整段话当最终答复（总比卡住强）
  return { action: 'final', args: { text: raw.trim() } }
}

function short(value: unknown, max = 4000): string {
  const s = typeof value === 'string' ? value : JSON.stringify(value)
  return s.length > max ? `${s.slice(0, max)}\n…（截断）` : s
}

async function describeImages(vision: AiEndpoint | undefined, files: { name: string; path: string }[], signal?: AbortSignal): Promise<string> {
  if (!vision) return ''
  const notes: string[] = []
  for (const f of files.filter((x) => IMAGE_EXT.test(x.name) || IMAGE_EXT.test(x.path)).slice(0, 4)) {
    try {
      const b64 = await readFileB64(f.path)
      const ext = (f.name.match(/\.([a-z0-9]+)$/i)?.[1] ?? 'png').toLowerCase()
      const mime = ext === 'jpg' ? 'jpeg' : ext
      const text = await chat(
        vision,
        [
          {
            role: 'user',
            content: [
              { type: 'text', text: '请用简体中文详细描述这张图片的内容；如果是表格/票据，尽量按行列读出文字。' },
              { type: 'image_url', image_url: { url: `data:image/${mime};base64,${b64}` } },
            ],
          },
        ],
        signal,
      )
      if (text.trim()) notes.push(`图片 ${f.name} 的识别结果：\n${text.trim()}`)
    } catch (e) {
      notes.push(`图片 ${f.name} 读取失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return notes.join('\n\n')
}

/**
 * 跑一轮本地 Agent。返回最终答复、present 的文件与最终状态。
 * 工具失败会作为结果回填给模型（最多重试到 MAX_STEPS），不会直接中断整轮。
 */
export async function runLocalAgent(opts: LocalAgentOptions): Promise<{ summary: string; presented: string[]; state: AgentSessionState }> {
  let state = createAgentSessionState(opts.sessionId)
  state = { ...state, running: true, turn: 1 }
  const emit = (patch: Partial<AgentSessionState>) => {
    state = { ...state, ...patch }
    opts.onState(state)
  }
  emit({})

  const media = await describeImages(opts.vision, opts.files, opts.signal)
  const userText = media ? `${media}\n\n用户需求：${opts.text}` : opts.text
  const wantsReport = /报表|报告|看板|分析/.test(opts.text)
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: systemPrompt(opts.workspace, opts.files, opts.language, wantsReport ? reportSkillRaw : undefined),
    },
    { role: 'user', content: userText },
  ]

  const finish = (text: string): { summary: string; presented: string[]; state: AgentSessionState } => {
    const clean = text.trim()
    const messagesDone = state.messages.map((m) => (m.step === state.step ? { ...m, text: clean } : m))
    emit({
      running: false,
      draft: '',
      messages: clean ? [...messagesDone.filter((m) => m.step !== state.step), { step: state.step, text: clean }] : messagesDone,
      turnEnd: 'completed',
    })
    return { summary: clean, presented: state.presented, state }
  }

  const addTool = (name: string, args: unknown): string => {
    const callId = crypto.randomUUID()
    const card: AgentToolCard = { callId, name, args: short(args, 1000), status: 'running' }
    emit({ tools: [...state.tools, card], draft: '' })
    return callId
  }

  const finishTool = (callId: string, result: AgentToolResult) => {
    emit({
      tools: state.tools.map((t) =>
        t.callId === callId ? { ...t, status: result.ok ? 'ok' : 'error', result: short(result.text) } : t,
      ),
      ...(result.ok ? {} : { lastError: result.text }),
    })
  }

  // 简单表格的**确定性快路径**：本地 3B 很容易把"造 Excel"答成"请先添加文件"，
  // 这里直接让它只产 CSV，再由客户端转成真正的 xlsx。复杂任务仍走下面的 Agent 循环。
  if (!opts.files.length && isExcelCreateRequest(opts.text)) {
    const fileName = /淘宝/.test(opts.text) ? '淘宝销售明细.xlsx' : '销售明细.xlsx'
    const callId = addTool('excel', { file_name: fileName })
    emit({ step: 1, draft: '正在生成表格…' })
    try {
      const raw = await chat(
        opts.endpoint,
        [
          {
            role: 'system',
            content:
              '你是办公数据助手。只输出 CSV 文本：第一行是列名，至少 10 行数据，逗号分隔，金额用数字。' +
              '不要解释、不要 Markdown、不要代码块。',
          },
          { role: 'user', content: `生成：${opts.text}` },
        ],
        opts.signal,
      )
      const csv = csvFromModel(raw)
      if (!csv) {
        finishTool(callId, { ok: false, text: '模型没有返回可用的 CSV。' })
        return finish('表格没有生成成功，请再说一次，或告诉我要哪些列。')
      }
      await opts.tools.makeExcel(fileName, csv)
      finishTool(callId, { ok: true, text: `已生成 ${fileName}` })
      emit({ presented: [fileName] })
      return finish(`已生成「${fileName}」，可以直接预览或下载。`)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      finishTool(callId, { ok: false, text: msg })
      return finish(`表格没有生成成功：${msg}`)
    }
  }

  let lastActionSig = ''
  /** 本次任务内已授权的工具（allowed-once 有效到任务结束） */
  const approvalGrants = new Set<string>()
  /** 报表数据是否已经算好并回传给模型：之后禁止再重复分析，只允许生成最终文件 */
  let reportDataReady = false
  let reportDataJson: string | undefined
  let reportFormats: string[] = []
  let reportThemeName: string | undefined

  /**
   * 报表收工：补齐勾选格式 + 收集工作区里已存在但模型忘了 present 的文件，统一交付。
   * 所有收工路径（final / 防循环闸门 / 步数上限）都走这一处，避免"只落了一种格式"。
   */
  const finishReport = async (prefix?: string) => {
    if (!wantsReport || !reportFormats.length) return null
    const generated = opts.renderReport
      ? await opts
          .renderReport({ formats: reportFormats, themeName: reportThemeName, dataJson: reportDataJson })
          .catch(() => [])
      : []
    const exts = new Set<string>()
    for (const f of reportFormats) {
      if (/html/i.test(f)) exts.add('.html')
      if (/excel/i.test(f)) {
        exts.add('.xlsx')
        exts.add('.xlsm')
      }
      if (/word/i.test(f)) exts.add('.docx')
      if (/ppt/i.test(f)) exts.add('.pptx')
      if (/pdf/i.test(f)) exts.add('.pdf')
    }
    const listed = await opts.tools.list().catch(() => [] as string[])
    const existing = listed.filter((n) => !n.includes('/') && [...exts].some((e) => n.toLowerCase().endsWith(e)))
    const all = [...new Set([...generated, ...existing])]
    if (!all.length) return null
    emit({ presented: [...new Set([...state.presented, ...all])] })
    return finish(`${prefix || '报表已生成。'}\n\n已生成报表：${all.join('、')}`)
  }

  for (let step = 1; step <= MAX_STEPS; step++) {
    if (opts.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
    // 只更新步数：不再每步刷一句「正在思考…」——那一行会随步骤出现/消失，看着一直跳动
    emit({ step })
    const raw = await chat(opts.endpoint, messages, opts.signal)
    const action = parseAction(raw)

    if (action.action === 'final') {
      const text = String(action.args.text ?? raw ?? '').trim()
      const done = await finishReport(text)
      if (done) return done
      return finish(text || '（模型没有返回内容）')
    }

    if (action.action === 'present') {
      const files = Array.isArray(action.args.files) ? action.args.files : []
      const paths = files
        .map((f) => (typeof f === 'string' ? f : String((f as { path?: string })?.path ?? '')))
        .filter(Boolean)
      emit({ presented: [...new Set([...state.presented, ...paths])] })
      messages.push({ role: 'user', content: `TOOL_RESULT present: ${short(paths)}` })
      continue
    }

    // 关键节点确认：挂起等用户弹窗作答（模型在同一个回合里等）
    if (action.action === 'confirm') {
      const text = String(action.args.text ?? '').trim()
      const options: ConfirmOption[] = (Array.isArray(action.args.options) ? action.args.options : [])
        .map((o) => {
          if (typeof o === 'string') return { label: o.trim(), description: undefined }
          const rec = (o ?? {}) as { label?: unknown; description?: unknown }
          return {
            label: String(rec.label ?? '').trim(),
            description: rec.description ? String(rec.description).trim() : undefined,
          }
        })
        .filter((o) => o.label)
      const preset: ConfirmPreset | undefined = action.args.preset === 'report-theme' ? 'report-theme' : undefined
      const mode = preset ? 'single' : options.length ? (action.args.mode === 'multi' ? 'multi' : 'single') : undefined
      emit({ draft: text })
      const answer: ConfirmAnswer = opts.onConfirm
        ? await opts.onConfirm({ text, mode, options, preset })
        : { cancelled: true }
      if (answer.cancelled) return finish('已取消。')
      const delegated = (answer.picks ?? []).includes(AI_DECIDES)
      const chosen = (answer.picks ?? []).filter((p) => p !== AI_DECIDES)
      if (preset === 'report-theme') reportThemeName = chosen[0]
      else if (options.some((o) => /(html|excel|word|ppt|pdf)/i.test(o.label))) reportFormats = chosen
      const parts: string[] = []
      if (chosen.length) parts.push(`用户选择：${chosen.join('、')}`)
      if (delegated) parts.push('用户把选择交给你自己决定，不要再问一遍。')
      if (preset === 'report-theme') {
        const theme = chosen[0] ? themeByName(chosen[0]) : undefined
        parts.push(
          theme
            ? `本报表主题配色（照它渲染，不要另配色）：${JSON.stringify({ bg: theme.bg, card: theme.card, border: theme.border, text: theme.text, muted: theme.muted, accent: theme.accent, chart: theme.chart })}`
            : '用户没有指定主题，由你自己定一套协调的配色（不要再问一遍）。',
        )
      }
      if (answer.instructions?.trim()) parts.push(`用户补充了要求：${answer.instructions.trim()}`)
      messages.push({
        role: 'user',
        content: `TOOL_RESULT confirm:\n${parts.join('\n') || '用户已确认，请按方案继续。'}`,
      })
      continue
    }

    // 防死循环：完全相同的动作不重复执行（模型在数据分析阶段很容易原地打转）
    const sig = `${action.action}|${JSON.stringify(action.args)}`
    if (sig === lastActionSig) {
      messages.push({
        role: 'user',
        content: `TOOL_RESULT ${action.action}: 你刚刚已经执行过完全相同的动作，结果没有变化。不要重复；数据齐备就直接生成最终报表文件，否则换一种做法。`,
      })
      continue
    }
    lastActionSig = sig

    // 数据已经算好：再跑只读/打印的数据分析只会原地打转，直接要求生成最终文件
    if (wantsReport && reportDataReady && action.action === 'python') {
      const code = String(action.args.code ?? '')
      if (!/\.(html|xlsx|xlsm|docx|pptx|pdf)\b/i.test(code)) {
        // 模型不肯落最终文件时，直接收工：补齐勾选格式 + 收集已有产物（不再陪它空转）
        const done = await finishReport()
        if (done) return done
        messages.push({
          role: 'user',
          content:
            'TOOL_RESULT python: 报表数据已经算好并回传（见上一条 [report_data.json]）。不要再分析或检查数据，请直接用 Python 生成最终报表文件（HTML/Excel/Word/PPT），用完 present 交付。',
        })
        continue
      }
    }

    // 通用授权：模型申请放行一个需要用户点头的动作（本次任务内有效）
    if (action.action === 'approval') {
      const tool = String(action.args.tool ?? '').trim()
      const reason = String(action.args.reason ?? '').trim()
      const displayReason =
        action.args.displayReason && typeof action.args.displayReason === 'object'
          ? (action.args.displayReason as Record<string, string>)
          : undefined
      let outcome: ApprovalOutcome = 'cancelled'
      if (tool && approvalGrants.has(tool)) {
        outcome = 'allowed-once'
      } else if (opts.onApproval) {
        outcome = await opts.onApproval({ toolName: tool || undefined, reason: reason || undefined, displayReason })
        if (outcome === 'allowed-once' && tool) approvalGrants.add(tool)
      }
      messages.push({
        role: 'user',
        content: `TOOL_RESULT approval:\n${
          outcome === 'allowed-once'
            ? `用户已授权「${tool || '该动作'}」，本次任务内有效，继续执行。`
            : outcome === 'rejected'
              ? '用户不允许这一步，不要执行它。'
              : '用户没有授权，这一步不要做。'
        }`,
      })
      continue
    }

    const callId = addTool(action.action, action.args)
    let result: AgentToolResult
    try {
      switch (action.action) {
        case 'list': {
          const names = await opts.tools.list()
          result = { ok: true, text: names.length ? names.join('\n') : '（工作区为空）' }
          break
        }
        case 'read': {
          const p = String(action.args.path ?? action.args.file_path ?? '')
          result = { ok: true, text: await opts.tools.read(p) }
          break
        }
        case 'write': {
          const p = String(action.args.path ?? action.args.file_path ?? '')
          const content = String(action.args.content ?? '')
          await opts.tools.write(p, content)
          result = { ok: true, text: `已写入 ${p}（${content.length} 字符）` }
          break
        }
        case 'excel': {
          const fileName = String(action.args.file_name ?? action.args.file_path ?? action.args.path ?? '明细.xlsx')
          const csv = String(action.args.csv ?? action.args.content ?? '')
          await opts.tools.makeExcel(fileName, csv)
          result = { ok: true, text: `已生成 ${fileName}` }
          break
        }
        case 'python': {
          const code = String(action.args.code ?? '')
          const r = await opts.tools.runPython(code)
          result = {
            ok: r.ok,
            text: [r.stdout, r.stderr, r.message].filter(Boolean).join('\n') || (r.ok ? '（无输出）' : 'Python 执行失败'),
          }
          break
        }
        default:
          result = { ok: false, text: `不支持的动作：${action.action}` }
      }
    } catch (e) {
      result = { ok: false, text: e instanceof Error ? e.message : String(e) }
    }
    // 数据分析写好后直接把内容带回给模型：省掉"再读一遍/再打印一遍"的循环步骤
    if (action.action === 'python' && result.ok) {
      try {
        const data = await opts.tools.read('_work/report_data.json')
        if (data) {
          reportDataReady = true
          reportDataJson = data
          result = { ok: true, text: `${result.text}\n\n[report_data.json]\n${data.slice(0, 30000)}` }
        }
      } catch {
        // 模型只把 JSON 打印到了 stdout：自动落一份中间数据，并把内容带回
        if (wantsReport) {
          const obj = extractJson(result.text)
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            const json = JSON.stringify(obj)
            if (json.length > 50) {
              await opts.tools.write('_work/report_data.json', json).catch(() => undefined)
              reportDataReady = true
              reportDataJson = json
              result = { ok: true, text: `${result.text}\n\n[report_data.json]\n${json.slice(0, 30000)}` }
            }
          }
        }
      }
    }
    finishTool(callId, result)
    messages.push({ role: 'user', content: `TOOL_RESULT ${action.action}:\n${short(result.text)}` })
  }

  // 步数耗尽前：报表请求统一走收工（补齐勾选格式 + 收集已有产物）
  const doneAtMax = await finishReport()
  if (doneAtMax) return doneAtMax
  return finish(`这一轮已经执行了 ${MAX_STEPS} 步，先停在这里。你可以继续让我做下一步。`)
}
