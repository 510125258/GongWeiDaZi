import { beforeEach, describe, expect, it, vi } from 'vitest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const { fetch: rustFetch } = await import('./fetch')

/** rustFetch 回的是 [status, headers, text]；这里按状态码造一条。 */
function reply(status: number, text: string, headers: Record<string, string> = {}) {
  invoke.mockResolvedValue([status, headers, text])
}

describe('rustFetch：无 body 状态码', () => {
  beforeEach(() => invoke.mockReset())

  // 曾经直接 new Response('', {status:304}) 抛 TypeError——空串也是非 null body，
  // 于是语言包 ETag 条件请求的「304 就用本地副本」那条分支根本走不到。
  it('304 回空串不抛，且 status 原样带出', async () => {
    reply(304, '')
    const res = await rustFetch('http://x/i18n/locales/zh-CN')
    expect(res.status).toBe(304)
    expect(await res.text()).toBe('')
  })

  it('204 同理', async () => {
    reply(204, '')
    const res = await rustFetch('http://x/thing', { method: 'DELETE' })
    expect(res.status).toBe(204)
  })

  it('带 abort signal 的那条路径也一样（resolve 前先过构造）', async () => {
    reply(304, '')
    const res = await rustFetch('http://x/i18n/locales/zh-CN', { signal: new AbortController().signal })
    expect(res.status).toBe(304)
  })
})

describe('rustFetch：正常响应不受影响', () => {
  beforeEach(() => invoke.mockReset())

  it('200 带正文与响应头', async () => {
    reply(200, '{"hello":"世界"}', { 'content-type': 'application/json', etag: 'W/"abc"' })
    const res = await rustFetch('http://x/i18n/locales/zh-CN')
    expect(res.status).toBe(200)
    expect(res.headers.get('etag')).toBe('W/"abc"')
    expect(await res.json()).toEqual({ hello: '世界' })
  })

  it('4xx 正文与状态照旧透出（错误分支靠这两样报错）', async () => {
    reply(402, '{"message":"积分不足"}', { 'content-type': 'application/json' })
    const res = await rustFetch('http://x/pay')
    expect(res.ok).toBe(false)
    expect(res.status).toBe(402)
    expect(await res.text()).toBe('{"message":"积分不足"}')
  })
})
