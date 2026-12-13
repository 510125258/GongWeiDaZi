/** 插件**接线**的测试：`apply()` 那两个订阅真的挂对了、真的按 `decide.ts` 的判据做决定。
 *
 *  `decide.spec.ts` 管"判得对不对"，这里管"判完有没有照做"——两边分开的理由是接线错起来
 *  特别安静：钩子名写错、`prepend` 忘了、facts 取不到时手滑切了档，都不会报错，
 *  只会在真机上表现成"图没走视觉那一档"（而那要跑一次真机才看得见）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply, type Config } from './index.js'

type Listener = (payload: unknown, next: () => unknown) => unknown

/** 最小 ctx：记订阅、记系统提示词那一段。 */
function fakeCtx() {
  const listeners = new Map<string, Listener[]>()
  const sections: { name: string; order: number; text: () => string; interpolate?: boolean }[] = []
  // ⚠️ 不能叫 `tools`：下面那个 `tools: { register }`（dsh 的服务）会把这个数组盖掉
  const registered: { name: string; parameters: Record<string, unknown>; execute(args: unknown, exec: unknown): Promise<unknown> }[] = []
  return {
    sections,
    registered,
    on(event: string, listener: Listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => undefined
    },
    systemPrompt: {
      section(s: { name: string; order: number; text: () => string; interpolate?: boolean }) {
        sections.push(s)
        return () => undefined
      },
    },
    tools: {
      register(d: { name: string; parameters: Record<string, unknown>; execute(args: unknown, exec: unknown): Promise<unknown> }) {
        registered.push(d)
        return () => undefined
      },
    },
    /** 触发某个事件（取最后一个注册的——`prepend` 的语义由 dsh 侧保证，这里只测我们的函数） */
    fire(event: string, payload: unknown, next: () => unknown) {
      const list = listeners.get(event)
      if (!list?.length) throw new Error(`没有订阅 ${event}`)
      return list[list.length - 1]!(payload, next)
    },
  }
}

/** 取某一段系统提示词（现在有一段档位事实 + 一段图片任务分工）。 */
function sectionOf(ctx: ReturnType<typeof fakeCtx>, name: string) {
  const s = ctx.sections.find((x) => x.name === name)
  if (!s) throw new Error(`没有系统提示词段 ${name}`)
  return s
}

const VISION: Config = {
  apiBase: 'http://localhost:3001',
  tokenEnv: 'SHEETPILOT_TOKEN',
  vision: { provider: 'sheetpilot-vision', model: 'sheetpilot-vision' },
}
const AGENT_CFG = { provider: 'sheetpilot', model: 'sheetpilot-agent', maxTokens: 32768, reasoningEffort: 'high' }
const IMAGE_MSG = { content: [{ type: 'image' }] }
const TEXT_MSG = { content: [{ type: 'text', text: 'hi' }] }

/** 假的 agent：`deriveMessages` 给什么就"上下文里有什么"。 */
const agentWith = (messages: unknown[]) => ({ session: { deriveMessages: () => messages } })

let fetchMock: ReturnType<typeof vi.fn>

/** 事实接口回答（缺省：三档里只有 vision 配着——正是授权模式最常见的形态）。 */
function stubFacts(body: unknown = { mode: 'license', tiers: { vision: true } }, ok = true) {
  fetchMock = vi.fn(async () => ({ ok, json: async () => body }) as unknown as Response)
  vi.stubGlobal('fetch', fetchMock)
}

beforeEach(() => {
  process.env.SHEETPILOT_TOKEN = 'jwt-1'
})
afterEach(() => {
  vi.unstubAllGlobals()
  delete process.env.SHEETPILOT_TOKEN
})

describe('apply：agent/request 上按内容换档', () => {
  it('上下文里有图 + 视觉识别档配着 → 换到那条路由（档位丢掉、maxTokens 留着）', async () => {
    stubFacts()
    const ctx = fakeCtx()
    apply(ctx, VISION)
    const out = (await ctx.fire('agent/request', { agent: agentWith([TEXT_MSG, IMAGE_MSG]) }, async () => AGENT_CFG)) as Record<string, unknown>

    expect(out.provider).toBe('sheetpilot-vision')
    expect(out.model).toBe('sheetpilot-vision')
    expect(out.maxTokens).toBe(32768)
    expect('reasoningEffort' in out).toBe(false)
  })

  it('没图 → **原样返回同一个对象**（不碰 dsh 的配置）', async () => {
    stubFacts()
    const ctx = fakeCtx()
    apply(ctx, VISION)
    const out = await ctx.fire('agent/request', { agent: agentWith([TEXT_MSG]) }, async () => AGENT_CFG)
    expect(out).toBe(AGENT_CFG)
  })

  it('这一档没配（事实接口说 false）→ 不动，让闸口按老规矩报错', async () => {
    stubFacts({ mode: 'license', tiers: { vision: false } })
    const ctx = fakeCtx()
    apply(ctx, VISION)
    const out = await ctx.fire('agent/request', { agent: agentWith([IMAGE_MSG]) }, async () => AGENT_CFG)
    expect(out).toBe(AGENT_CFG)
  })

  it('事实接口挂了 → **fail open**：不切档、不抛错', async () => {
    fetchMock = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })
    vi.stubGlobal('fetch', fetchMock)
    const ctx = fakeCtx()
    apply(ctx, VISION)
    const out = await ctx.fire('agent/request', { agent: agentWith([IMAGE_MSG]) }, async () => AGENT_CFG)
    expect(out).toBe(AGENT_CFG)
  })

  it('没配视觉落点 → 不换档（但事实照问：系统提示词那一段要用）', async () => {
    stubFacts()
    const ctx = fakeCtx()
    apply(ctx, { apiBase: VISION.apiBase, tokenEnv: VISION.tokenEnv })
    const out = await ctx.fire('agent/request', { agent: agentWith([IMAGE_MSG]) }, async () => AGENT_CFG)
    expect(out).toBe(AGENT_CFG)
    expect(fetchMock).toHaveBeenCalled()
  })

  it('拿不到上下文（dsh 换代没有 deriveMessages）→ 不动', async () => {
    stubFacts()
    const ctx = fakeCtx()
    apply(ctx, VISION)
    const out = await ctx.fire('agent/request', { agent: { session: {} } }, async () => AGENT_CFG)
    expect(out).toBe(AGENT_CFG)
  })

  it('启动时就问一次三档事实（第一句话往往正是带图那次，不能等它来了才问）', () => {
    stubFacts()
    apply(fakeCtx(), VISION)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/api/llm/tiers')
  })
})

describe('apply：档位事实进系统提示词（模型看得见、对话里看不见）', () => {
  it('注册一段现算的事实，且**不插值**（将来手滑写个 `{{` 也不该让整轮装配失败）', () => {
    stubFacts()
    const ctx = fakeCtx()
    apply(ctx, VISION)
    // 出图工具可用时还有一段「图片任务分工」；两段都在，顺序固定
    expect(ctx.sections.map((s) => s.name)).toEqual(['sheetpilot:model-tiers', 'sheetpilot:image-rules'])
    const tiers = sectionOf(ctx, 'sheetpilot:model-tiers')
    expect(tiers.interpolate).toBe(false)
    // 跟在本机路径/端点那一段之后
    expect(tiers.order).toBeGreaterThan(10000)
    const image = sectionOf(ctx, 'sheetpilot:image-rules')
    expect(image.interpolate).toBe(false)
    expect(image.order).toBeGreaterThan(tiers.order)
    expect(image.text()).toContain('generate_image')
  })

  it('三档齐全 → 空串（`renderPrompt` 会丢掉它，不为这件事多付 token）', async () => {
    stubFacts({ mode: 'points', tiers: { agent: true, vision: true, image: true } })
    const ctx = fakeCtx()
    apply(ctx, VISION)
    await ctx.fire('agent/request', { agent: agentWith([TEXT_MSG]) }, async () => AGENT_CFG)
    expect(sectionOf(ctx, 'sheetpilot:model-tiers').text()).toBe('')
  })

  it('缺档 → 说出缺的是哪一档，并给出口（不许绕道、用 confirm 说给用户）', async () => {
    stubFacts({ mode: 'license', tiers: { agent: true, vision: false, image: false } })
    const ctx = fakeCtx()
    apply(ctx, VISION)
    await ctx.fire('agent/request', { agent: agentWith([TEXT_MSG]) }, async () => AGENT_CFG)
    const text = sectionOf(ctx, 'sheetpilot:model-tiers').text()
    expect(text).toContain('视觉识别模型')
    expect(text).toContain('图片生成模型')
    expect(text).toContain('confirm')
    expect(text).not.toContain('智能处理模型（') // 配着的那一档不列进"尚未配置"
  })

  it('事实还没取到 → 空串（宁可不说，也不说错）', () => {
    fetchMock = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })
    vi.stubGlobal('fetch', fetchMock)
    const ctx = fakeCtx()
    apply(ctx, VISION)
    expect(sectionOf(ctx, 'sheetpilot:model-tiers').text()).toBe('')
  })
})

describe('apply：出图工具（图片生成那一档的消费者）', () => {
  it('给了平台地址与令牌才注册（注册一个注定失败的工具比没有更糟）', () => {
    stubFacts()
    const a = fakeCtx()
    apply(a, VISION)
    expect(a.registered.map((t) => t.name)).toContain('generate_image')
    const b = fakeCtx()
    apply(b, { vision: VISION.vision }) // 没有 apiBase / tokenEnv
    expect(b.registered).toHaveLength(0)
  })

  it('没给 prompt / 找不到工作区 → 回一句人话，不抛异常', async () => {
    stubFacts()
    const ctx = fakeCtx()
    apply(ctx, VISION)
    const tool = ctx.registered.find((t) => t.name === 'generate_image')!
    const noPrompt = (await tool.execute({}, { agent: { session: { header: { cwd: 'F:/tmp' } } } })) as { ok: boolean; markdown: string }
    expect(noPrompt.ok).toBe(false)
    expect(noPrompt.markdown).toContain('描述')
    const noCwd = (await tool.execute({ prompt: '一只猫' }, { agent: { session: {} } })) as { ok: boolean; markdown: string }
    expect(noCwd.ok).toBe(false)
    expect(noCwd.markdown).toContain('工作区')
  })
})

describe('apply：agent/pre-step 上摘掉换档通知', () => {
  it('model-selection 来源的那条不进对话', async () => {
    stubFacts()
    const ctx = fakeCtx()
    apply(ctx, VISION)
    const user = { content: [TEXT_MSG], source: { kind: 'user' } }
    const notice = { content: [TEXT_MSG], source: { kind: 'model-selection' } }
    const out = (await ctx.fire('agent/pre-step', {}, async () => ({ kind: 'enter', messages: [user, notice] }))) as {
      messages: unknown[]
    }
    expect(out.messages).toEqual([user])
  })
})

describe('apply：主模型能看图时不换档（真机教训：主模型收图却被切了 6 次）', () => {
  it('agentSeesImages=true → 原样返回，不切', async () => {
    stubFacts({ mode: 'license', tiers: { vision: true }, agentSeesImages: true })
    const ctx = fakeCtx()
    apply(ctx, VISION)
    const out = await ctx.fire('agent/request', { agent: agentWith([IMAGE_MSG]) }, async () => AGENT_CFG)
    expect(out).toBe(AGENT_CFG)
  })

  it('agentSeesImages=false → 照旧切到视觉档', async () => {
    stubFacts({ mode: 'license', tiers: { vision: true }, agentSeesImages: false })
    const ctx = fakeCtx()
    apply(ctx, VISION)
    const out = (await ctx.fire('agent/request', { agent: agentWith([IMAGE_MSG]) }, async () => AGENT_CFG)) as Record<string, unknown>
    expect(out.provider).toBe('sheetpilot-vision')
  })
})
