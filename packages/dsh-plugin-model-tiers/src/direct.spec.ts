/**
 * 直连那两件事的测试：**事实由声明推出**、**探活的三态**（收图 / 不收 / 拿不准）。
 *
 * 探活的判据是照抄服务端的（`visionProbeUnsupported`），所以这里的用例也照着服务端那两条
 * 真实响应写——两边判据漂了，这两个用例会有一边红。
 */
import { describe, expect, it } from 'vitest'
import { directFacts, probeAgentSeesImages, probeKey, TINY_PNG_DATA_URL, visionProbeUnsupported } from './direct.js'

describe('directFacts：事实由「声明了哪几档」直接推出，不问平台', () => {
  const agent = { baseUrl: 'https://api.mine.com/v1', model: 'my-agent' }

  it('只有 agent 档 → 另两档就是不可用', () => {
    const f = directFacts({ agent }, false)
    expect(f.mode).toBe('direct')
    expect(f.tiers).toEqual({ agent: true, vision: false, image: false })
  })

  it('配了哪一档就是哪一档（agent 恒 true）；**视觉档看顶层那条 Route**', () => {
    const f = directFacts({ agent, image: { baseUrl: 'https://img.mine.com/v1', model: 'my-image' } }, true)
    expect(f.tiers).toEqual({ agent: true, vision: true, image: true })
    // 顶层 Route 没给 → 视觉档就是不可用（direct 里塞了 vision 也不算数——patch 根本不那么写）
    expect(directFacts({ agent, vision: { baseUrl: 'x', model: 'y' } }, false).tiers?.vision).toBe(false)
  })

  it('探活结果原样带上（undefined = 还没探 / 拿不准）', () => {
    expect(directFacts({ agent }, true, true).agentSeesImages).toBe(true)
    expect(directFacts({ agent }, true, false).agentSeesImages).toBe(false)
    expect(directFacts({ agent }, false).agentSeesImages).toBeUndefined()
  })
})

describe('probeAgentSeesImages：三态，判错的方向不对称', () => {
  const opts = { baseUrl: 'https://api.mine.com/v1', model: 'my-agent' }

  it('2xx → 收图', async () => {
    const fetchImpl = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch
    expect(await probeAgentSeesImages({ ...opts, fetchImpl })).toBe(true)
  })

  it('4xx 且骂的是图 → **明确不收图**（OpenAI 那句真实措辞）', async () => {
    const body = 'Invalid content type. image_url is only supported by certain models.'
    const fetchImpl = (async () => new Response(body, { status: 400 })) as unknown as typeof fetch
    expect(await probeAgentSeesImages({ ...opts, fetchImpl })).toBe(false)
  })

  it('4xx 但骂的不是图（如密钥不对）→ **拿不准**，不是"不收图"', async () => {
    const fetchImpl = (async () => new Response('{"error":{"message":"Invalid API key"}}', { status: 401 })) as unknown as typeof fetch
    expect(await probeAgentSeesImages({ ...opts, fetchImpl })).toBeUndefined()
  })

  it('5xx / 连不上 → 拿不准（别把一次抖动记成永久结论）', async () => {
    const s500 = (async () => new Response('boom', { status: 500 })) as unknown as typeof fetch
    expect(await probeAgentSeesImages({ ...opts, fetchImpl: s500 })).toBeUndefined()
    const boom = (async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    expect(await probeAgentSeesImages({ ...opts, fetchImpl: boom })).toBeUndefined()
  })

  it('探活发的是**带一张小图的最小请求**（32×32 那张，不是 1×1——方舟会拒 1×1）', async () => {
    let seen = ''
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seen = String(init.body)
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    await probeAgentSeesImages({ ...opts, fetchImpl })
    expect(seen).toContain(TINY_PNG_DATA_URL)
    expect(seen).toContain('"max_tokens":1')
    expect(seen).toContain('my-agent')
  })
})

describe('判据与服务端同款', () => {
  it('认 image / vision / multimodal 这几个词 + 4xx', () => {
    expect(visionProbeUnsupported('HTTP 400: Image input is not supported')).toBe(true)
    expect(visionProbeUnsupported('HTTP 422: multimodal not enabled')).toBe(true)
    expect(visionProbeUnsupported('HTTP 400: invalid api key')).toBe(false)
    expect(visionProbeUnsupported('HTTP 500: image pipeline down')).toBe(false)
  })

  it('缓存键**不含密钥**（模型的模态跟哪把 Key 无关）', () => {
    expect(probeKey({ baseUrl: 'https://a/v1', model: 'm' })).toBe('https://a/v1|m')
  })
})
