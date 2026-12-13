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
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string | unknown[]
}

interface Action {
  action: string
  args: Record<string, unknown>
}

const MAX_STEPS = 8
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i

function systemPrompt(workspace: string, files: { name: string; path: string }[], language?: string): string {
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
{"action":"present","args":{"files":["明细.xlsx"]}}
{"action":"final","args":{"text":"给用户看的最终答复"}}

规则：
- 输入在 inputs/，不要修改 inputs/ 里的文件；产出写到工作区根目录。
- **不要要求用户再添加/选择文件**：没有输入文件时也可以直接创建。
- 简单表格优先用 excel（CSV 文本会自动转成真正的 .xlsx）。
- 复杂 Excel/Word/PPT/PDF/图片处理用 python；可用 openpyxl、pandas、python-docx、python-pptx、pypdf、Pillow。
- 完成前先用 present 声明产出文件，再用 final 结束。
- 不确定时要先 read 或 list，不要凭空编造文件内容。
- 如果只是回答一个问题，直接 final。
- **只输出 JSON**，不要解释、不要 Markdown、不要代码围栏。
- 用${language && language.toLowerCase().startsWith('zh') ? '简体中文' : '用户的语言'}回答。`
}

/** 用户是不是在要求**新建**一份表格（没有输入文件时的快路径）。 */
function isExcelCreateRequest(text: string): boolean {
  const t = text.toLowerCase()
  return (
    /excel|xlsx|表格|明细|销售表|报表/.test(t) &&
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
      max_tokens: 2048,
      stream: false,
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
  const messages: ChatMessage[] = [
    { role: 'system', content: systemPrompt(opts.workspace, opts.files, opts.language) },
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

  for (let step = 1; step <= MAX_STEPS; step++) {
    if (opts.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
    emit({ step, draft: '正在思考…' })
    const raw = await chat(opts.endpoint, messages, opts.signal)
    const action = parseAction(raw)

    if (action.action === 'final') {
      const text = String(action.args.text ?? raw ?? '').trim()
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
    finishTool(callId, result)
    messages.push({ role: 'user', content: `TOOL_RESULT ${action.action}:\n${short(result.text)}` })
  }

  return finish(`这一轮已经执行了 ${MAX_STEPS} 步，先停在这里。你可以继续让我做下一步。`)
}
