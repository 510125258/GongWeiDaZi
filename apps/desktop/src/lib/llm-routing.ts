/**
 * **这一轮用哪个远程模型**：读取本机「AI 设置」里的 OpenAI 兼容配置。
 *
 * - 未配置（缺 baseUrl 或 model）→ 抛 `AiConfigMissingError`，由界面引导去配置；
 * - 识图任务需要单独填了 visionModel，否则同样报缺配置；
 * - 没有本地模型、没有平台代理、没有授权通行证；只打用户配置的远程接口。
 */
import { readAiConfig } from './ai-config'
import type { AiEndpoint } from './llm-types'
import { fnv1a } from './agent-path'

export type { AiEndpoint }

export class AiConfigMissingError extends Error {
  constructor(readonly role: 'agent' | 'vision' = 'agent') {
    super(role === 'vision' ? '尚未配置识图模型' : '尚未配置 AI 接口')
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
export function remoteFingerprint(baseUrl: string, model: string, visionModel?: string): string {
  return `remote-${fnv1a(`${baseUrl}|${model}|${visionModel ?? ''}`)}`
}

/** 取这一轮的路由；未配置或缺少识图模型时抛 `AiConfigMissingError`。 */
export async function getLlmRouting(opts?: { vision?: boolean }): Promise<LlmRouting> {
  const cfg = readAiConfig()
  if (!cfg) throw new AiConfigMissingError('agent')

  const agent: AiEndpoint = {
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    apiKey: cfg.apiKey || undefined,
    context: 32768,
    inputImage: false,
  }

  let vision: AiEndpoint | undefined
  if (opts?.vision) {
    if (!cfg.visionModel) throw new AiConfigMissingError('vision')
    vision = {
      baseUrl: cfg.baseUrl,
      model: cfg.visionModel,
      apiKey: cfg.apiKey || undefined,
      context: 32768,
      inputImage: true,
    }
  }

  return { kind: 'remote', agent, vision, fingerprint: remoteFingerprint(cfg.baseUrl, cfg.model, cfg.visionModel) }
}
