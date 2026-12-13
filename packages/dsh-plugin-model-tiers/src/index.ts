/**
 * `dsh-plugin-model-tiers` —— **按内容选模型档位**。
 *
 * dsh 的模型是"按会话/按 agent"选的，**不按内容**；我们有三档（智能处理 / 视觉识别 / 图片生成），
 * 而"这一步要不要看图"是内容的属性。所以这个插件在 `agent/request` 那条 waterfall 上
 * **按需改写 provider/model**：上下文里有图、且视觉识别那一档确实配着 → 这一步走它。
 *
 * 判断全在 `./decide.ts`（可单测）；这里只做订阅、取事实、搬运。
 *
 * ## 它从哪儿知道"三档配没配"
 *
 * 问平台：`GET <apiBase>/api/llm/tiers`（判据与网关闸口同一份，见 `LlmAccessService.tierStatus`）。
 * 为什么要问而不是自己猜：授权模式下"配没配"是**用户自己那份 Key** 的事，
 * 而缺档时该报什么错、该给哪颗按钮，只有平台那边知道——插件不自己造文案（见 decide.ts 边界 2）。
 *
 * ⚠️ **失败一律 fail open**：取不到事实、拿不到上下文、没有路由配置 → 什么都不改，
 * 图还是走主模型那条路（＝今天的行为）。宁可少切一档，也不能把本来能跑的会话弄挂。
 *
 * 同一份事实还有第二个用处：**让模型自己知道哪一档没配**（写进系统提示词，不进对话）。
 * 不告诉它的话，它的反应是"自己绕道"——真机上就出过"图看不见就退 OCR"那一串事故。
 */
import { generateImageDirectToWorkspace, generateImageToWorkspace, type GenImageResult } from './image-tool.js'
import { directFacts, probeAgentSeesImages, probeKey, type DirectConfig } from './direct.js'
import {
  contextHasImage,
  shouldUseVisionRoute,
  stripModelNotices,
  switchTo,
  tierFactsText,
  type CallConfig,
  type MessageLike,
  type Route,
  type TierFacts,
} from './decide.js'

/** Cordis 插件身份（与 patch 里 insert 那一行的 `id` 一致）。 */
export const name = 'model-tiers'

/** 要往系统提示词里写一段档位事实（那是唯一既让模型看见、又不进用户对话的地方），
 *  还要注册**出图工具**（图片生成那一档的消费者）。 */
export const inject = ['systemPrompt', 'tools']

/** patch 里 `config:` 那一块。三个都给才起作用（少一个就整条不生效，fail open）。 */
export interface Config {
  /** 平台根（如 `http://localhost:3001`）；三档事实从这个地址问。 */
  apiBase?: string
  /** 桌面 JWT 所在的环境变量名（与 patch 里 `apiKeyEnv` 同一个）。 */
  tokenEnv?: string
  /** 视觉识别那一档的落点（provider 与 model id 必须与 patch 里声明的**逐字一致**）。 */
  vision?: Route
  /** **直连**（授权模式自带 Key，方案 §3.5）：有它就不再问平台——三档事实由**声明了哪几档**
   *  直接推出，「插件以为能用、实际那条路由这次没声明」在构造上就不可能出现。
   *  没有它就保持现状（问 `GET /api/llm/tiers`）。 */
  direct?: DirectConfig
}

/** 本插件依赖的 dsh 表面——**故意用本地结构类型，不从 dsh 的包引**：
 *  那些包不在本仓库的依赖图里（只在 dsh 运行时由它的模块解析提供），引了就没法在本仓库做类型检查。 */
interface AgentLike {
  session?: {
    /** 这一步将要发出去的那份消息（含工具结果）。**dsh 换代时可能没有** → 拿不到就不动。 */
    deriveMessages?: () => MessageLike[]
  }
}
/** 工具运行上下文（dsh 的 `ToolRunContext` 里我们用得上的那两样）。
 *  `cwd` 从**会话**上取——出图的产物必须落进这次会话的工作区，不能落到 dsh 进程的 cwd。 */
interface ToolRunContext {
  signal?: AbortSignal
  agent?: { session?: { header?: { cwd?: string } } }
}

interface PluginContext {
  /** 事件订阅。waterfall（`agent/request` / `agent/pre-step`）形如 `(payload, next) => 结果`。 */
  on(event: string, listener: (payload: unknown, next: () => unknown) => unknown, options?: { prepend?: boolean }): unknown
  /** 系统提示词注册表：`text` 传函数就是**每次装配现算**（事实会随用户改配置而变）。 */
  systemPrompt: {
    section(section: { name: string; order: number; text: () => string; interpolate?: boolean }): unknown
  }
  /** 工具注册表（出图工具用；定义形状与 `dsh-plugin-host-bridge` 里那份一致）。 */
  tools: {
    register(definition: {
      name: string
      description: string
      parameters: Record<string, unknown>
      output: { schema: Record<string, unknown>; render(args: unknown, value: unknown): { type: 'text'; text: string }[] }
      execute(args: unknown, exec: ToolRunContext): Promise<unknown>
    }): unknown
  }
}

/** 工具结果 → 给模型看的文字。失败时说清**为什么**（那句话本身就是让模型转述给用户的）。 */
function renderGen(value: unknown, args?: unknown): string {
  const r = value as GenImageResult | undefined
  if (!r) return '出图没有返回结果。'
  if (!r.ok) return r.markdown
  // 带底图的是"改"，不带的才是"生成"——工具结果里用对词，模型转述给用户时也就不会说错
  const verb = (args as { image_path?: unknown } | undefined)?.image_path ? '已改好图片' : '已生成图片'
  return `${verb}：${r.file}（模型 ${r.model}）。需要交付给用户就用 present 声明它。`
}

/** 事实的保鲜期：三档配置是用户在设置页里改的，分钟级刷新足够，不必每步都问。 */
const FACTS_TTL_MS = 60_000

export function apply(ctx: PluginContext, config: Config = {}): void {
  const vision = config.vision
  const direct = config.direct
  const apiBase = config.apiBase?.replace(/\/+$/, '')
  const tokenEnv = config.tokenEnv

  /** 主模型**收不收图**的探活缓存：按 `baseUrl|model` 缓存，**探不出结论的不进缓存**
   *  （别把一次抖动记成永久结论）。与服务端 `agentSeesImages` 同口径。 */
  const seesCache = new Map<string, Promise<boolean | undefined>>()
  function probeAgentSees(): Promise<boolean | undefined> {
    const agent = direct?.agent
    if (!agent) return Promise.resolve(undefined)
    const key = probeKey(agent)
    const hit = seesCache.get(key)
    if (hit) return hit
    const apiKey = agent.apiKeyEnv ? process.env[agent.apiKeyEnv] : undefined
    const p = probeAgentSeesImages({ baseUrl: agent.baseUrl, model: agent.model, apiKey })
    seesCache.set(key, p)
    void p.then((v) => {
      if (v === undefined) seesCache.delete(key)
    })
    return p
  }

  let facts: TierFacts | undefined
  let fetchedAt = 0
  let inflight: Promise<void> | undefined
  /** 直连那条路上一行 stderr 的"上次内容"（只在变化时打，免得每步都刷屏） */
  let lastFactsLine = ''

  /** 去平台问一次三档事实。失败**不抛**：facts 保持原值（拿不到就一直按"没配"办）。 */
  function refresh(): void {
    if (inflight) return
    const token = tokenEnv ? process.env[tokenEnv] : undefined
    if (!apiBase || !token) return
    inflight = fetch(`${apiBase}/api/llm/tiers`, { headers: { authorization: `Bearer ${token}` } })
      .then(async (r) => {
        if (!r.ok) return
        facts = (await r.json()) as TierFacts
        fetchedAt = Date.now()
        // 一行 stderr 交代事实（**stdout 是 SDK 协议线，一个字都不能写**）。
        // 留它的理由：这个插件做错事是**安静**的（少切一档＝图走了主模型），
        // 出事时"到底问到了什么"必须有地方能看。
        console.error(`[model-tiers] 档位可用性（${facts.mode ?? '?'}）：${JSON.stringify(facts.tiers ?? {})}`)
      })
      .catch(() => undefined)
      .finally(() => {
        inflight = undefined
      })
  }

  /** 要事实：**第一次等一手**（不然"带着图的那一步"会因为还不知道而不切），之后后台刷、不挡路。 */
  async function factsFor(): Promise<TierFacts | undefined> {
    if (direct) {
      // 直连：**不问平台**——事实由声明了哪几档直接推出（方案 §3.5）。
      // 「主模型收不收图」只有**上下文真的有图、且视觉档配着**时才探（调用点已保证前者）：
      // 探活本身是一次真实的上游请求，比平台每 60 秒问一次还省。没有视觉档就根本不会切，不必探。
      // ⚠️ 视觉档的判据是**顶层那条 Route**（`config.vision`），不是 `direct.vision`——
      //    patch 里 `direct` 只放 agent / image 的落点，见 `direct.ts` 那段注释。
      const sees = vision ? await probeAgentSees() : undefined
      const f = directFacts(direct, !!vision, sees)
      // 一行 stderr 交代事实（**stdout 是 SDK 协议线，一个字都不能写**）。直连这条**没有**
      // 「每分钟问一次平台」那处日志，不带这一行就完全没有痕迹——而这个插件做错事天生是安静的。
      // 只在事实**变化时**打（探活每次调用都算，不变就别刷屏）。
      const line = `直连档位：${JSON.stringify(f.tiers ?? {})}${sees === undefined ? '' : `，主模型${sees ? '能' : '不能'}收图`}`
      if (line !== lastFactsLine) {
        lastFactsLine = line
        console.error(`[model-tiers] ${line}`)
      }
      return f
    }
    if (facts === undefined) {
      refresh()
      await inflight
    } else if (Date.now() - fetchedAt > FACTS_TTL_MS) {
      refresh()
    }
    return facts
  }

  // 起进程就先问一次：等第一次请求来了再问，第一句话就慢一下（而它往往正是带图的那次）。
  // 直连不问平台，没有这一步。
  if (!direct && apiBase && tokenEnv) refresh()

  // **出图工具**（图片生成那一档的消费者）。**两种来源**：直连用用户自己那一档的端点；
  // 否则走平台。**哪种来源缺配置就不注册**——注册一个注定失败的工具，比没有这个工具更糟
  // （模型会一遍遍去试）。
  const imageDirect = direct?.image
  const imageReady = !!imageDirect || !!(apiBase && tokenEnv)
  if (imageReady) {
    ctx.tools.register({
      name: 'generate_image',
      description:
        '让「图片生成模型」出图或改图，并把结果存成工作区里的图片文件。\n' +
        '- **出图**（文字 → 图）：只给 prompt。\n' +
        '- **改图**（底图 → 图）：prompt 说清要改成什么样，同时给 `image_path` 指向那张底图。' +
        '要改的是**画面内容**（改数字、换背景、按描述重绘）时必须走这里，**不要自己写脚本在图上涂**——' +
        '按目视估的像素坐标涂一块，字体/底色/边缘一定对不上。\n' +
        '- **几何加工**（裁剪、旋转、缩放、转格式、加水印、拼图）**不要用这个工具**：那是精确活，' +
        '自己写脚本/用本地库做（免费、可复现），交给图像模型反而会改掉画面内容。\n' +
        '- 🔴 返回的图片文件**就是最终交付物**：不要再用本地脚本做提白、锐化、对比、格式转换或“逐像素核对”；' +
        '需要特定格式/底色/尺寸就写进 prompt，一次让图片模型做对。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '要生成或改成什么样的图片（主体、风格、要改动的部分，越具体越好）' },
          image_path: { type: 'string', description: '改图时的底图路径（工作区内的相对路径）；出图时不要给' },
          size: { type: 'string', description: '可选，如 1024x1024；不给就用供应商默认' },
          file_name: { type: 'string', description: '可选，存成什么文件名；不给就自动起一个' },
        },
        required: ['prompt'],
      },
      output: { schema: { type: 'object' }, render: (args, value) => [{ type: 'text', text: renderGen(value, args) }] },
      execute: async (args, exec) => {
        const a = (args ?? {}) as { prompt?: string; size?: string; file_name?: string; image_path?: string }
        const prompt = (a.prompt ?? '').trim()
        if (!prompt) return { ok: false, markdown: '要生成或改成什么？请把画面描述补上。' } satisfies GenImageResult
        const cwd = exec?.agent?.session?.header?.cwd
        if (!cwd) return { ok: false, markdown: '找不到这次会话的工作区，图片没地方存。' } satisfies GenImageResult
        if (imageDirect) {
          return generateImageDirectToWorkspace({
            baseUrl: imageDirect.baseUrl,
            model: imageDirect.model,
            apiKey: imageDirect.apiKeyEnv ? process.env[imageDirect.apiKeyEnv] : undefined,
            prompt,
            size: a.size,
            fileName: a.file_name,
            imagePath: a.image_path,
            cwd,
          })
        }
        const token = tokenEnv ? process.env[tokenEnv] : undefined
        if (!token) return { ok: false, markdown: '这次的登录凭据不在，出图先搁下。' } satisfies GenImageResult
        return generateImageToWorkspace({
          apiBase: apiBase!,
          token,
          prompt,
          size: a.size,
          fileName: a.file_name,
          imagePath: a.image_path,
          cwd,
        })
      },
    })
  }

  // **档位事实进系统提示词**（不进对话，所以用户看不到这段话本身）。
  // 空串时 `renderPrompt` 会把它丢掉 → 三档齐全的用户一分 token 都不多付。
  // `interpolate: false`：这段话是我们自己写的、没有变量，别让将来手滑写个 `{{` 就整轮装配失败。
  ctx.systemPrompt.section({
    name: 'sheetpilot:model-tiers',
    // 位置紧跟在"本机路径与端点"（10000）之后：同属"这台机器上有什么"这类事实
    order: 10050,
    interpolate: false,
    text: () => tierFactsText(facts),
  })

  // **图片任务的分工**（用户口径 2026-10-18：「提示词修改图片的时候，应该直接调用图片处理大模型」）。
  // 写进**系统提示词**而不是只写进 skill：真机上出现过模型**先** read_image / 写 cv2 脚本分析、
  // 整轮都没碰 `generate_image`，也出现过调完模型后又用 cv2 提白/对比——skill 要等它主动加载，
  // 这段从第一步就摆在眼前。只在出图工具真的可用时写（没有那一档就别指挥它去撞墙）。
  if (imageReady) {
    ctx.systemPrompt.section({
      name: 'sheetpilot:image-rules',
      // 紧跟档位事实（10050）之后
      order: 10060,
      interpolate: false,
      text: () =>
        '图片任务的分工（硬规矩）：\n' +
        '- 用户要**改画面内容**（改字、换背景、去污、按描述重绘、扶正）时，**第一步就调用 `generate_image`**' +
        '（带 `image_path` 指向底图）；不要先跑 OCR、分析脚本或任何本地图像处理。\n' +
        '- `generate_image` 返回的图片文件**就是交付物**：不要再写脚本做提白、锐化、对比、格式转换或“逐像素核对”。' +
        '需要特定格式/底色/尺寸就写进 prompt，让图片模型一次做对。\n' +
        '- 只有**几何加工**（裁剪、旋转、缩放、转格式、加水印、拼图）才用本地脚本；这类活才允许写代码。\n' +
        '- 结果用 `present` 交付；用户没要求就不要额外生成对比图。',
    })
  }

  ctx.on(
    'agent/request',
    async (payload, next) => {
      const cfg = (await next()) as CallConfig
      if (!vision) return cfg
      const agent = (payload as { agent?: AgentLike } | undefined)?.agent
      const messages = agent?.session?.deriveMessages?.()
      if (!messages) return cfg
      // 快路：上下文里没图就一个字都不多问（绝大多数步骤走这里）
      if (!contextHasImage(messages)) return cfg
      const f = await factsFor()
      if (!shouldUseVisionRoute({ messages, facts: f, vision })) {
        // 有图却没切：**这行必须留**。不写下来，事后只剩"图走了主模型"这个结果，
        // 分不清是"主模型自己能看图"（正常）、"这一档没配"（该由网关报缺档）还是"事实取不到"
        // ——而这插件做错事天生是安静的。
        const why = f?.agentSeesImages === true ? '主模型自己收图' : f?.tiers?.vision === true ? '视觉识别档配着但事实缺失' : '视觉识别档未配或取不到事实'
        console.error(`[model-tiers] 上下文有图但没切（${why}）`)
        return cfg
      }
      console.error(`[model-tiers] 上下文有图且主模型看不了 → 这一步走视觉识别档（${vision.provider}/${vision.model}）`)
      return switchTo(cfg, vision)
    },
    { prepend: true },
  )

  // dsh 自己加的换档通知（`[model changed: …]`）不进对话：那是给模型看的，而且带内部路由名。
  // **与"切不切"无关，恒生效**——会话里换过模型时它照样会加。
  ctx.on('agent/pre-step', async (_payload, next) => stripModelNotices((await next()) as { messages?: MessageLike[] }), {
    prepend: true,
  })
}
