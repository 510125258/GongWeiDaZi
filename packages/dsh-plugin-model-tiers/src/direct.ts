/**
 * **直连**（授权模式自带 Key）下，插件自己得出「三档配没配」与「主模型收不收图」。
 *
 * 为什么要自己算：直连时平台不再中转，`GET /api/llm/tiers` 那条**已经不该再问了**
 * （问的是平台的档位解析结果，而那一刻真正生效的是 patch 里声明的那几条路由）。
 * 于是事实改为**由声明了哪几档直接推出**——「插件以为能用、实际那条路由这次没声明」
 * 在构造上就不可能发生（方案 `docs/BYOK-DIRECT-LLM-PLAN.md` §3.5）。
 *
 * ⚠️ 这里的两段判据是**照抄服务端**的（`ark-llm.service.ts` 的 `TINY_PNG_DATA_URL` 与
 * `visionProbeUnsupported`、`llm-access.service.ts` 的 `agentSeesImages`）：同一件事不能有两套标准。
 * 改一边记得改另一边。
 */
import type { TierFacts } from './decide.js'

/** 直连里的一档（与 patch 里 `models[].id` / `baseURL` / `apiKeyEnv` 同源）。 */
export interface DirectTierConfig {
  baseUrl: string
  model: string
  /** 密钥所在的环境变量名；本地 / 自建网关可以没有 */
  apiKeyEnv?: string
}

export interface DirectConfig {
  agent: DirectTierConfig
  vision?: DirectTierConfig
  image?: DirectTierConfig
}

/** 直连的事实：**由声明了哪几档直接推出**（agent 恒可用；另两档看有没有配）。
 *
 *  ⚠️ **视觉档的判据是"顶层那条 `vision` Route 在不在"**，不是 `direct.vision`——
 *  patch 里 `direct` 只有 `agent` / `image`（另两档的**落点**），视觉档的落点是顶层那条
 *  `vision: { provider, model }`（方案 §3.5 的 yaml 形状）。2026-10-04 真机走查逮到：
 *  照 `direct.vision` 判会让视觉档**恒为不可用**，带图那一步永远不切档（而这是静默的）。
 *  `image` 则在 `direct.image` 里——出图那条是插件**自己发请求**，需要 baseUrl / keyEnv。
 *  `agentSeesImages` 由调用方传（要么没探，要么探出来的三态结果）。 */
export function directFacts(d: DirectConfig, hasVision: boolean, agentSeesImages?: boolean): TierFacts {
  return {
    mode: 'direct',
    tiers: { agent: true, vision: hasVision, image: !!d.image },
    agentSeesImages,
  }
}

/** **32×32 的纯色 PNG**（约 130 字节）——探活时塞进请求的那张图。
 *  为什么不是 1×1：方舟会直接拒（`Minimum allowed dimension: 14 pixels.`），
 *  于是"真能看图的模型"反而被判成不能用（2026-10-02 实测踩过）。与服务端同一张。 */
export const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR42mMI6LlDU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAE1S4Fsxgm8CAAAAAElFTkSuQmCC'

/** 视觉探活被 4xx 拒时，**是不是在说"这个模型收不了图"**。
 *
 *  判据故意写松（认 image / vision / multimodal 这几个词），因为**判错两个方向的代价不对称**：
 *    - 说成"能看图"而它其实看不见 → 图走主模型，**当场报错**（用户看得见、能改）
 *    - 说成"看不见"而它其实能看 → 白白切到视觉档，**静默地换了模型**（看不出来，还多花钱）
 *  所以拿不准时**宁可说"看不见"**。与服务端 `visionProbeUnsupported` **逐字一致**。 */
export function visionProbeUnsupported(error: string): boolean {
  return /HTTP\s*4\d\d/.test(error) && /image|vision|multimodal/i.test(error)
}

/** 探活结论的缓存键：**不含密钥**——模型的模态跟哪把 Key 无关（与服务端同口径）。 */
export const probeKey = (t: { baseUrl: string; model: string }): string => `${t.baseUrl}|${t.model}`

/** 拿这一档的配置发一次**带一张 32×32 图的最小请求**（几十 token），看它收不收图。
 *
 *  三种结果：`true` 收图 / `false` 明确不收（4xx 且骂的是图）/ `undefined` **拿不准**
 *  （网络、限流、5xx）。调用方把"不知道"当"看不见"办——"该切没切"会当场报错，
 *  而"不该切却切了"是静默的。**拿不准不进缓存**，别把一次抖动记成永久结论。 */
export async function probeAgentSeesImages(opts: {
  baseUrl: string
  model: string
  apiKey?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<boolean | undefined> {
  const doFetch = opts.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 15_000)
  try {
    const res = await doFetch(`${opts.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: opts.model,
        max_tokens: 1,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'ping' },
              { type: 'image_url', image_url: { url: TINY_PNG_DATA_URL } },
            ],
          },
        ],
      }),
      signal: controller.signal,
    })
    if (res.ok) return true
    // 判据吃的是 `HTTP 4xx` + 正文里那几个词——所以要把状态码拼进那段文字里，
    // 与服务端 `LlmError` 的 error 串同形（`visionProbeUnsupported` 就是照它写的）。
    const text = await res.text().catch(() => '')
    const asError = `HTTP ${res.status}: ${text.slice(0, 600)}`
    if (res.status >= 400 && res.status < 500) return visionProbeUnsupported(asError) ? false : undefined
    return undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}
