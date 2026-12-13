/**
 * 远程 AI API 配置（OpenAI 兼容）。
 *
 * 只保存在本机 localStorage；不联网校验、不上传。密钥是用户自己的，
 * 由用户在「AI 设置」页自行填写。
 */

export interface AiConfig {
  /** OpenAI 兼容基址，如 https://api.deepseek.com/v1（不含 /chat/completions） */
  baseUrl: string;
  /** API Key；自建网关可留空 */
  apiKey: string;
  /** 对话/工具模型名 */
  model: string;
  /** 识图模型名（可选；不填则不支持读图） */
  visionModel?: string;
}

const CONFIG_KEY = 'gongweidazi_ai_config';

/** 去掉首尾空白与末尾斜杠；用户只需填到 /v1 这一层 */
export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function readAiConfig(): AiConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AiConfig>;
    const baseUrl = normalizeBaseUrl(parsed.baseUrl ?? '');
    const model = (parsed.model ?? '').trim();
    if (!baseUrl || !model) return null;
    return {
      baseUrl,
      model,
      apiKey: (parsed.apiKey ?? '').trim(),
      visionModel: (parsed.visionModel ?? '').trim() || undefined,
    };
  } catch {
    return null;
  }
}

export function saveAiConfig(config: AiConfig): void {
  try {
    localStorage.setItem(
      CONFIG_KEY,
      JSON.stringify({
        baseUrl: normalizeBaseUrl(config.baseUrl),
        apiKey: config.apiKey.trim(),
        model: config.model.trim(),
        visionModel: config.visionModel?.trim() || undefined,
      }),
    );
  } catch {
    /* 写失败（隐私模式/配额）不阻断使用 */
  }
}

export function clearAiConfig(): void {
  try {
    localStorage.removeItem(CONFIG_KEY);
  } catch {
    /* ignore */
  }
}
