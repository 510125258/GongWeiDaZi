/**
 * `dsh-plugin-host-bridge` —— dsh 进程里的**宿主桥**：把 dsh 的三样能力接到桌面客户端上。
 *
 * 只做三件事（见 `docs/DSH-HARNESS-PLAN.md` §2.5）：
 *   1. **注册工具**：从宿主写的启动描述文件里读工具目录（单一真源在客户端，插件里不手抄），
 *      每个工具的 `execute` 转发给宿主去执行（工具实现在客户端，一行不改）；
 *   2. **转发 token 级流**：订阅 `agent/assistant-stream`，把 chunk 送宿主——**SDK 协议线上没有这个**，
 *      只有进程内的插件拿得到；
 *   3. **暴露取消**：收宿主的 `cancel` 命令调 `agent.cancel({kind:'user'})`——**SDK 协议线上也没有**，
 *      否则「停止」只能是关进程。
 *
 * 启动描述文件（路径由宿主经环境变量 `SHEETPILOT_BRIDGE` 传入）：
 * ```json
 * {
 *   "bridge": { "host": "127.0.0.1", "port": 51234, "token": "…", "sessionId": "…", "entry": "main" },
 *   "tools": [ { "name": "confirm", "description": "…", "parameters": { "type": "object", … } } ]
 * }
 * ```
 * 目录走**文件**而不是走网线，是为了让注册在 `apply()` 里**同步**完成——
 * SDK server 在回 `initialize` 之前会等插件树 settle，异步注册会赶不上第一轮工具表。
 *
 * ⚠️ 本插件按**全局**注册（不是 agent 作用域）：作用域注册需要一个 agent ctx，而 agent 是首次 prompt
 *    才创建的。当前设计是"一个活跃会话一个 dsh 进程"，所以全局即正确；若将来一个进程要服务多个入口，
 *    这里必须改成作用域注册（见方案 §2.4）。
 */
import { readFileSync } from 'node:fs'
import { Bridge, type BridgeEndpoint } from './bridge.js'

export const name = 'host-bridge'

/** 注册工具要 `tools`；取消要 `agents`。 */
export const inject = ['tools', 'agents']

/**
 * 本插件依赖的 dsh 表面——**故意用本地结构类型，不从 `@deepseek-ai/cordis` / `dsh-tools` 引类型**：
 * 那两个包不在本仓库的依赖图里（只在 dsh 运行时由它的模块解析提供），引了就没法在本仓库做类型检查。
 * 这里写下来的就是我们的**真实契约**（`ctx.tools.register` / `ctx.agents` / `ctx.on`），
 * 版本耦合由 package.json 的 `peerDependencies` 兜（不匹配 dsh 会拒绝加载该行）。
 */
interface PluginContext {
  tools: {
    register(definition: {
      name: string
      description: string
      parameters: Record<string, unknown>
      output: {
        schema: Record<string, unknown>
        render(args: unknown, value: unknown): { type: 'text'; text: string }[]
      }
      execute(args: unknown, exec: { signal: AbortSignal }): Promise<unknown>
    }): unknown
    /** 裁剪该作用域能看见的**全局**工具（只增不减地加我们自己的工具之外，还得能减自带的）。 */
    restrict(filter: { allow?: string[]; deny?: string[] }): unknown
  }
  agents: {
    get(id: unknown): { session?: { id?: unknown }; cancel(cause: { kind: 'user' }): void } | undefined
    list(): { session?: { id?: unknown }; cancel(cause: { kind: 'user' }): void }[]
  }
  /**
   * 事件订阅。**两种形状**：
   * - 普通事件（`agent/assistant-stream`）：`(payload) => void`，返回值没人看；
   * - **waterfall**（`approval/request`）：`(payload, next) => unknown`，**第一个返回结果的说了算**，
   *   接不住就调 `next()` 让后面的应答者接（都不接 → 上游 fail closed 成 `'unavailable'`）。
   */
  on(event: string, listener: (payload: never, next: () => unknown) => unknown): unknown
}

/** 启动描述文件形状。 */
interface LaunchDescriptor {
  bridge: BridgeEndpoint
  tools: { name: string; description: string; parameters: Record<string, unknown> }[]
  /**
   * 裁剪 dsh **自带**的工具（方案 §2.4 / §6）。
   *
   * 为什么由我们裁而不是配置行：`ctx.tools.restrict` 是**编程 API**，而我们的插件本就在进程里，
   * 且**一个进程一个入口**——所以"这个入口该看见哪些自带工具"是它顺手能办的事。
   *
   * ⚠️ 走 `restrict` 的**名字必须真实存在**（未知名字会整条失败）；`allow` 是"只留这些"，
   *    `deny` 是"去掉这些"，两者可同时给。
   */
  builtin?: { allow?: string[]; deny?: string[] }
}

/**
 * 审批请求（`approval/request` 的 payload）——**只写我们真实用到的字段**，
 * 与文件顶部那段"故意用本地结构类型"的理由同款。
 *
 * `displayReason` 是**模型自己写的**展示文案（en + 各语言，我们的 `justification` 原样在里面），
 * 所以弹窗上那句话是模型说的，不是我们编的。
 */
interface ApprovalAsk {
  agent?: { session?: { id?: unknown } }
  toolName?: string
  callId?: string
  reason?: string
  displayReason?: Record<string, string>
}

/** 工具转发回的结果：客户端 `executeAgentTool` 的原样产物。 */
interface ToolReply {
  ok?: boolean
  markdown?: string
}

/** 从环境变量指到的文件里读启动描述。缺了就让插件报清楚——不要静默半死不活。 */
function readDescriptor(): LaunchDescriptor {
  const path = process.env.SHEETPILOT_BRIDGE
  if (!path) throw new Error('缺少 SHEETPILOT_BRIDGE 环境变量（启动描述文件的绝对路径）')
  const raw = readFileSync(path, 'utf8')
  const parsed = JSON.parse(raw) as Partial<LaunchDescriptor>
  if (!parsed.bridge || !Array.isArray(parsed.tools)) {
    throw new Error(`启动描述文件不完整（需要 bridge 与 tools）: ${path}`)
  }
  return parsed as LaunchDescriptor
}

export function apply(ctx: PluginContext): void {
  const descriptor = readDescriptor()

  const bridge = new Bridge(descriptor.bridge, {
    onCommand(cmd) {
      if (cmd.c !== 'cancel') {
        process.stderr.write(`[host-bridge] 收到未知命令: ${cmd.c}\n`)
        return
      }
      // 「停止」走这里：SDK 协议线上没有取消方法，只有进程内能调。
      //
      // ⚠️ 会话 id **不能只信启动描述**——描述里那个是我们起的名字，而 dsh 侧的会话 id 是宿主
      //    在 `session/prompt` 时给的，两者本来就可能不同（实测踩过：描述写 `plg-…`、prompt 用
      //    `spike-…`，于是"cancel 收到但会话不在"）。判定规则三条：
      //      ① 命令带了 id 且命中 → 取消它；
      //      ② 命令带了 id 但没命中，且本进程只有一个活跃会话 → 取消那一个（记一条回退日志）；
      //      ③ 其余情况（没带 id 且不止一个活跃）→ 明确拒绝，不猜。
      //    当前设计是"一个活跃会话一个 dsh 进程"，所以 ① 是常规路径、② 是兜底、③ 是护栏。
      const wanted = typeof cmd.sessionId === 'string' ? cmd.sessionId : undefined
      const live = ctx.agents.list()
      let agent = wanted ? ctx.agents.get(wanted as never) : undefined
      if (!agent && live.length === 1) {
        agent = live[0]
        process.stderr.write(`[host-bridge] cancel 的 id 未命中（wanted=${wanted ?? '<未指定>'}），回退到本进程唯一的会话\n`)
      }
      if (!agent) {
        process.stderr.write(`[host-bridge] cancel 收到但无法定位会话（wanted=${wanted ?? '<未指定>'}，本进程活跃 ${live.length} 个）\n`)
        return
      }
      agent.cancel({ kind: 'user' })
      process.stderr.write(`[host-bridge] cancel 已下发: ${String(agent.session?.id ?? wanted ?? '<唯一 agent>')}\n`)
    },
  })
  bridge.connect()

  // ---- 1. 注册工具（同步，赶在 initialize 之前） ----
  for (const tool of descriptor.tools) {
    ctx.tools.register({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      output: {
        schema: { type: 'string' },
        render: (_args: unknown, value: unknown) => [{ type: 'text', text: String(value) }],
      },
      // ⚠️ **不要声明 `timeoutMs`**：`confirm` 是挂起不返回的（用户可能几分钟后才点「开始执行」），
      //    声明了它就会自己超时（dsh 文档：Omit for no deadline）。
      async execute(args: unknown) {
        const reply = await bridge.request({
          m: 'tool',
          name: tool.name,
          args,
        }) as ToolReply | undefined
        if (!reply) throw new Error(`工具 ${tool.name} 没有返回值`)
        if (reply.ok === false) throw new Error(reply.markdown ?? `工具 ${tool.name} 执行失败`)
        return reply.markdown ?? ''
      },
    })
  }
  process.stderr.write(`[host-bridge] 已注册 ${descriptor.tools.length} 个工具: ${descriptor.tools.map((t) => t.name).join(', ')}\n`)

  // ---- 1b. 裁剪 dsh 自带的工具（按入口） ----
  // ⚠️ **必须在 agent 作用域里裁**：全局调会被拒——
  //    `tools.restrict() requires a scoped context (agent.ctx): a context-global restriction
  //     would mask every agent — deny the tool for the intended agent instead`（实测原话）。
  //    所以我们不在 apply() 里调，而是挂 `agent/created`——它**被 await**（串行、在 agent 干活之前），
  //    正好是"这个 agent 该看见什么"能生效的最早时刻。
  const builtin = descriptor.builtin;
  const filter: { allow?: string[]; deny?: string[] } = {};
  if (builtin?.allow?.length) filter.allow = builtin.allow;
  if (builtin?.deny?.length) filter.deny = builtin.deny;
  if (filter.allow || filter.deny) {
    ctx.on('agent/created', (payload: unknown) => {
      const agent = (payload as { agent?: { ctx?: { tools?: { restrict?: (f: unknown) => unknown } } } })?.agent;
      const scoped = agent?.ctx?.tools;
      if (!scoped?.restrict) {
        process.stderr.write('[host-bridge] agent/created 里拿不到作用域工具表，裁剪未生效\n');
        return;
      }
      try {
        scoped.restrict(filter);
        process.stderr.write(
          `[host-bridge] 已按作用域裁剪自带工具: allow=${filter.allow?.length ?? 0} deny=${filter.deny?.length ?? 0}\n`,
        );
      } catch (e) {
        // 裁不动不该让 agent 起不来——但必须留痕，否则"裁剪失效"是静默的（工具表比预期宽）
        process.stderr.write(`[host-bridge] 裁剪自带工具失败（工具表会比预期宽）: ${(e as Error).message}\n`);
      }
    });
  }

  // ---- 1c. 当审批应答者（沙箱提权、以及任何走审批的动作） ----
  //
  // dsh 的审批是一棵 **waterfall**：谁先返回结果谁说了算，没人接就 fail closed（`'unavailable'`）。
  // 我们接住它、甩给宿主**弹一个通用确认窗**，把用户的选择原样回给 dsh——**由模型主动发起**
  // （它带着 `sandbox_permissions` + `justification` 重试那次调用时才会走到这里），
  // 我们这边不认识"这是哪一类处理"，只负责把问题原样端给用户。
  //
  // ⚠️ 只答**本进程自己的 agent**：设计上"一个进程一个入口"，认不出的就 `next()`。
  //    回话只认词表里那四个，认不出/转发失败一律 `next()` —— **fail closed，绝不静默放行**。
  ctx.on('approval/request', (request: ApprovalAsk, next: () => unknown): unknown => {
    const sessionId = request?.agent?.session?.id
    if (sessionId === undefined) return next()
    return bridge
      .request({
        m: 'approval',
        sessionId: String(sessionId),
        toolName: request.toolName,
        callId: request.callId,
        reason: request.reason,
        displayReason: request.displayReason,
      })
      .then((reply) => {
        const outcome = (reply as { outcome?: string } | undefined)?.outcome
        return outcome === 'allowed-once' || outcome === 'rejected' || outcome === 'cancelled'
          ? outcome
          : next()
      })
      .catch((e: unknown) => {
        process.stderr.write(`[host-bridge] 审批转发失败（fail closed）: ${(e as Error).message}
`)
        return next()
      })
  })

  // ---- 2. 转发 token 级流 ----
  ctx.on('agent/assistant-stream', (payload: { agent?: { id?: string }; frame?: unknown }) => {
    bridge.emit('stream', {
      sessionId: descriptor.bridge.sessionId,
      agentId: payload?.agent?.id,
      frame: payload?.frame,
    })
  })

  ctx.on('dispose', () => bridge.close())
}
