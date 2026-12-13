/**
 * **这一轮用哪个远程模型**：读取本机「AI 设置」里的 OpenAI 兼容配置。
 *
 * - 未配置（缺 baseUrl 或 model）→ 抛 `AiConfigMissingError`，由界面引导去配置；
 * - 对话、工具、识图共用一个模型名，不再区分模型类型；
 * - 没有本地模型、没有平台代理、没有授权通行证；只打用户配置的远程接口。
 */
import { readAiConfig } from './ai-config'
import type { AiEndpoint } from './llm-types'
import { fnv1a } from './agent-path'

export type { AiEndpoint }

export class AiConfigMissingError extends Error {
  constructor() {
    super('尚未配置 AI 接口')
    this.name = 'AiConfigMissingError'
  }
}

export interface LlmRouting {
  kind: 'remote'
  agent: AiEndpoint
  vision?: AiEndpoint
  fingerprint: string
}

/** 路由指纹：配置变化时让 agent-runner 换一个新会话。密钥不进指纹（只影响鉴权，不影响会话身份）。 */
export function remoteFingerprint(baseUrl: string, model: string): string {
  return `remote-${fnv1a(`${baseUrl}|${model}`)}`
}

/**
 * 请求体调优：DeepSeek 关闭思考模式，并使用服务端允许的最大输出额度；
 * 其他 OpenAI 兼容服务不带这些扩展字段（避免不认识 `thinking` 的服务直接 400）。
 */
export function chatTuning(baseUrl: string): Record<string, unknown> {
  if (/deepseek\./i.test(baseUrl)) {
    return { max_tokens: 393216, thinking: { type: 'disabled' } }
  }
  return {}
}

/** 取这一轮的路由；未配置时抛 `AiConfigMissingError`。 */
export async function getLlmRouting(opts?: { vision?: boolean }): Promise<LlmRouting> {
  const cfg = readAiConfig()
  if (!cfg) throw new AiConfigMissingError()

  const endpoint: AiEndpoint = {
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    apiKey: cfg.apiKey || undefined,
    context: 32768,
    inputImage: true,
  }

  return {
    kind: 'remote',
    agent: endpoint,
    vision: opts?.vision ? endpoint : undefined,
    fingerprint: remoteFingerprint(cfg.baseUrl, cfg.model),
  }
}
