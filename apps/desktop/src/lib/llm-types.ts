/**
 * AI 端点（OpenAI 兼容 /chat/completions）。
 *
 * 端点由用户配置；`apiKey` 只在内存里随路由传递，
 * 不写进日志，也不落任何持久化结构。
 */
export interface AiEndpoint {
  /** 形如 https://api.deepseek.com/v1（不含 /chat/completions） */
  baseUrl: string;
  model: string;
  /** 远程服务通常需要；自建网关可留空 */
  apiKey?: string;
  /** 上下文窗口（仅用于展示/会话指纹，不传给接口） */
  context: number;
  /** 这一档是否能看图 */
  inputImage: boolean;
}
