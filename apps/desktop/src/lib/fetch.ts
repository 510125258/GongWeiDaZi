import { invoke } from '@tauri-apps/api/core';

/**
 * 用 Rust `http_fetch` 命令（reqwest 直连）模拟 fetch——绕开 tauri-plugin-http 的 scope 配置。
 * office-client / llm-client 无需改动（它们只 import 这里的 fetch）。
 *
 * AbortSignal 支持：abort 立即 reject（底层 Rust 请求继续跑、结果丢弃）。
 * 此前 signal 被忽略——sidecar/LLM 卡住时客户端无法中断，只能等 Rust 120s 硬超时，
 * 表现为「正在执行」一直 loading。现在 abort 立即生效，调用方的超时/取消真正可用。
 * timeoutMs：非标准扩展，转发给 Rust 作请求超时（缺省 Rust 120s）。
 */
/**
 * 101/103/204/205/304 是「无 body」状态码，给 Response 传非 null body 会直接抛 TypeError。
 * C 端最常撞的是 304：语言包走 ETag 条件请求，Express 回的就是 304 + 空串——空串也是非 null body，
 * 于是 `pullCatalog` 那条「304 就用本地副本」的分支根本走不到，请求在构造 Response 时就炸了。
 */
const NULL_BODY_STATUS = new Set([101, 103, 204, 205, 304])

function toResponse(status: number, headers: Record<string, string>, text: string): Response {
  return new Response(NULL_BODY_STATUS.has(status) ? null : text, { status, headers })
}

export async function fetch(input: string | URL | Request, init?: RequestInit & { timeoutMs?: number }): Promise<Response> {
  const url = String(input);
  const headers: Record<string, string> = {};
  if (init?.headers) {
    const h = init.headers as Record<string, string>;
    for (const k of Object.keys(h)) headers[k] = h[k];
  }
  const request = invoke<[number, Record<string, string>, string]>('http_fetch', {
    method: init?.method ?? 'GET',
    url,
    headers,
    body: init?.body ? String(init.body) : null,
    timeout_ms: init?.timeoutMs ?? null,
  });
  const signal = init?.signal;
  if (!signal) {
    const [status, respHeaders, text] = await request;
    return toResponse(status, respHeaders, text);
  }
  return new Promise<Response>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    request.then(
      ([status, respHeaders, text]) => {
        signal.removeEventListener('abort', onAbort);
        resolve(toResponse(status, respHeaders, text));
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

export const Headers = globalThis.Headers;
