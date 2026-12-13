/**
 * 上游报错归类：**认得出才给码，认不出给 null**。
 *
 * 判据全是各家上游真实的英文措辞（OpenAI / 方舟 / 兼容端点）。这里同时钉住两个方向：
 *   - 真该认出来的（否则用户看到的是"这次没跑完"这种没法行动的话）；
 *   - **不该乱认的**（把一句无关的错认成"Key 无效"，会指着不相干的配置让用户去改）。
 */
import { describe, expect, it } from 'vitest'
import { classifyUpstreamError } from './upstream-error'

describe('classifyUpstreamError：上游原文 → 机器码', () => {
  it('Key 不对：401/403 与那几句真实措辞', () => {
    expect(classifyUpstreamError('HTTP 401: Incorrect API key provided: sk-xxx')).toBe('BYOK.KEY_INVALID')
    expect(classifyUpstreamError('{"error":{"message":"Authentication Fails, Your api key is invalid"}}')).toBe('BYOK.KEY_INVALID')
    expect(classifyUpstreamError('HTTP 403 Forbidden')).toBe('BYOK.KEY_INVALID')
  })

  it('额度用完：429 与 quota 那几句', () => {
    expect(classifyUpstreamError('HTTP 429: Rate limit reached for requests')).toBe('BYOK.QUOTA_EXHAUSTED')
    expect(classifyUpstreamError('You exceeded your current quota, please check your plan')).toBe('BYOK.QUOTA_EXHAUSTED')
  })

  it('超出模型上限：context / max_tokens 那几句（新增的那一条）', () => {
    expect(classifyUpstreamError("This model's maximum context length is 8192 tokens")).toBe('BYOK.MODEL_LIMIT')
    expect(classifyUpstreamError('max_tokens is too large: 200000')).toBe('BYOK.MODEL_LIMIT')
    expect(classifyUpstreamError('Request too large for this model')).toBe('BYOK.MODEL_LIMIT')
  })

  it('模型不存在', () => {
    expect(classifyUpstreamError('The model `gpt-9` does not exist')).toBe('BYOK.MODEL_MISSING')
    expect(classifyUpstreamError('model_not_found')).toBe('BYOK.MODEL_MISSING')
    expect(classifyUpstreamError('invalid model name')).toBe('BYOK.MODEL_MISSING')
  })

  it('连不上：网络那几种', () => {
    expect(classifyUpstreamError('fetch failed: ECONNREFUSED 127.0.0.1:11434')).toBe('BYOK.UNREACHABLE')
    expect(classifyUpstreamError('request timed out after 30000ms')).toBe('BYOK.UNREACHABLE')
    expect(classifyUpstreamError('getaddrinfo ENOTFOUND api.mine.com')).toBe('BYOK.UNREACHABLE')
  })

  it('**认不出就给 null**（宁可说"没跑完"，也不猜错）', () => {
    expect(classifyUpstreamError(undefined)).toBeNull()
    expect(classifyUpstreamError('')).toBeNull()
    expect(classifyUpstreamError('Internal server error')).toBeNull()
    expect(classifyUpstreamError('工具调用格式不对')).toBeNull()
  })

  it('顺序：既沾"上限"又沾"模型名"的句子按上限算（更接近事实）', () => {
    expect(classifyUpstreamError('max_tokens is invalid for model X')).toBe('BYOK.MODEL_LIMIT')
  })
})
