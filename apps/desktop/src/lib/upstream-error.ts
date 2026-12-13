/**
 * **把上游的报错原文归成我们要给用户看的那几类**（方案 `docs/BYOK-DIRECT-LLM-PLAN.md` §3.7）。
 *
 * 直连之后，上游的错**不再经过平台**，所以没有平台那套本地化过的机器码了——
 * 客户端得自己认。认得出来的映回**既有的那几个 `BYOK.*` 码**，界面就能复用同一套文案
 * 与「去模型配置」那颗按钮；认不出的返回 `null`，界面落回那句通用的「这次没跑完」。
 *
 * ⚠️ **纯函数、不引 i18n**：它被 chat 组件用，而 i18n 一旦进了 lib 的依赖链就会成环
 * （本仓库为此白屏过一次）。文案的映射在组件层（`components/chat/error-action.ts`）。
 *
 * ⚠️ 判据**只认英文关键词**：上游（OpenAI / 方舟 / 各家兼容端点）回的都是英文。
 * 认不出就 `null`——**宁可说"没跑完"，也不要猜错**（猜错会指着一个不相干的配置项让用户去改）。
 */
export type UpstreamErrorCode =
  | 'BYOK.KEY_INVALID'
  | 'BYOK.QUOTA_EXHAUSTED'
  | 'BYOK.MODEL_LIMIT'
  | 'BYOK.MODEL_MISSING'
  | 'BYOK.UNREACHABLE'

/** 一句话 → 机器码（认不出给 null）。**顺序有意义**：先认"上限"再认"模型"——
 *  「max_tokens … model」这种两条都沾的，说成"超上限"比"模型不存在"更接近事实。 */
export function classifyUpstreamError(message: string | undefined): UpstreamErrorCode | null {
  const m = (message ?? '').toLowerCase()
  if (!m) return null
  if (/\b401\b|\b403\b|unauthoriz|unauthoris|invalid api key|incorrect api key|api key[^.]{0,20}(invalid|not valid)|authentication fail/.test(m)) {
    return 'BYOK.KEY_INVALID'
  }
  if (/\b429\b|rate limit|too many requests|insufficient_quota|quota exceeded|exceeded your current quota/.test(m)) {
    return 'BYOK.QUOTA_EXHAUSTED'
  }
  if (/context length|context_length|max_tokens|maximum context|token limit|too large|reduce the length|exceeds the maximum/.test(m)) {
    return 'BYOK.MODEL_LIMIT'
  }
  if (/model[^.]{0,40}(not found|does not exist|invalid|unsupported|unknown)|invalid model|unsupported model|unknown model|no such model|model_not_found/.test(m)) {
    return 'BYOK.MODEL_MISSING'
  }
  if (/econnrefused|enotfound|etimedout|eai_again|timed? ?out|timeout|network error|fetch failed|socket hang up|dns/.test(m)) {
    return 'BYOK.UNREACHABLE'
  }
  return null
}
