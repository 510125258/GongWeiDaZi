/**
 * **出图工具**：把 prompt 交给平台的「图片生成模型」，拿回来的图落成工作区里的一个图片文件。
 *
 * 为什么由插件自己实现（而不是像另 15 个自研工具那样转发给客户端执行）：
 * 那 15 个的活都在**用户界面上**（确认框、Office 面板、预览），必须有客户端在场；
 * 出图是**一次 HTTP + 一次落盘**，插件自己就能干完——而且只有它手里有平台地址与桌面令牌
 * （见 `index.ts` 里那份 `config`）。这也正是「dsh 一切皆插件」想要的形状。
 *
 * ⚠️ 现在只做**生成**，不做**改图**（`images/edits` 要 multipart 上传原图，又是另一套上游形状）。
 * 工具描述里写清楚了，别让模型以为丢一张图进去就能改。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'

/** 一次出图/改图的结果（成功给文件名与落点，失败给一句能转述给用户的人话）。 */
export type GenImageResult = { ok: true; file: string; model: string } | { ok: false; markdown: string }

/** 底图路径**必须落在这次会话的工作区里**。
 *
 *  路径是模型自己写的：万一写成 `../../某文件`，我们就会把工作区外的文件读出来发给上游。
 *  越界一律给 null（调用方据此回一句人话），**不做静默的"就地取相对路径"**。
 *  （绝对路径允许——只要它确实在工作区内。） */
export function resolveInWorkspace(cwd: string, p: string): string | null {
  const root = resolve(cwd)
  const abs = resolve(root, p)
  if (abs === root || !abs.startsWith(root + sep)) return null
  return abs
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
}

/** 图片文件 → data URL（上游的 `image` 参数收这个形状）。认不出的后缀按 jpeg 报。 */
export function dataUrlOf(absPath: string): string {
  const mime = MIME_BY_EXT[extname(absPath).toLowerCase()] ?? 'image/jpeg'
  return `data:${mime};base64,${readFileSync(absPath).toString('base64')}`
}

/** 按**魔术字节**认返回图的真实格式——**别信我们给它起的名字**：
 *  上游（方舟）默认回的是 JPEG，而我们原先一律存成 `.png`，于是"后缀说 png、内容却是 jpeg"
 *  （预览/其它程序按后缀解析就会出问题）。认不出就退回 png。 */
export function sniffExt(buf: Buffer): string {
  // 长度判断按**实际要读的字节数**给（各平台回的都是完整文件，这里只是别越界读）
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg'
  if (buf.length >= 4 && buf[0] === 0x89 && buf.subarray(1, 4).toString('latin1') === 'PNG') return '.png'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return '.webp'
  if (buf.length >= 2 && buf.subarray(0, 2).toString('latin1') === 'BM') return '.bmp'
  if (buf.length >= 3 && buf.subarray(0, 3).toString('latin1') === 'GIF') return '.gif'
  return '.png'
}

/** 文件名：优先用模型给的名字，但**必须洗成安全的**（模型偶尔会带路径或奇怪字符回来）；
 *  扩展名一律由**真实字节**决定（见 `sniffExt`），模型说的后缀不算数。
 *  洗不出东西（比如给了一串符号）就退回时间戳名——宁可名字难看，也不能把文件写飞。 */
export function imageFileName(raw: unknown, now = Date.now(), ext = '.png'): string {
  const suggested = typeof raw === 'string' ? raw.trim() : ''
  const base = suggested
    .replace(/^.*[\\/]/, '') // 去掉可能带的路径
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 48)
  const stem = base.replace(/\.[A-Za-z0-9]{1,5}$/, '') || `image-${now}`
  return `${stem || `image-${now}`}${ext}`
}

/** 把上游的失败翻成**能转述给用户的一句话**。
 *  平台给的 `message` 本来就是本地化好的人话（如「你的 Key 还没配「图片生成模型」…」），
 *  优先用它；实在没有就给一句通用的——**绝不能把上游原文丢给模型**（它会照抄给用户看）。 */
export function failureText(status: number, body: unknown): string {
  const b = body as { message?: unknown; code?: unknown } | null
  if (b && typeof b.message === 'string' && b.message.trim()) return b.message.trim()
  return `出图没有成功（服务返回 ${status}）`
}

/** 调平台出图/改图并把结果落盘。`cwd` 是这次会话的工作区（工具运行上下文里的 `agent.session.header.cwd`）。
 *  `imagePath` 给了就是**改图**（把它读成 data URL 当底图传给上游）。 */
export async function generateImageToWorkspace(opts: {
  apiBase: string
  token: string
  prompt: string
  size?: string
  n?: number
  fileName?: unknown
  /** 底图（工作区内的相对或绝对路径）；不给＝出图 */
  imagePath?: string
  cwd: string
  fetchImpl?: typeof fetch
}): Promise<GenImageResult> {
  const doFetch = opts.fetchImpl ?? fetch

  // 底图：先做越界检查再读——这段路径是模型写的，不能直接信
  let baseImage: string | undefined
  if (opts.imagePath) {
    const abs = resolveInWorkspace(opts.cwd, opts.imagePath)
    if (!abs) return { ok: false, markdown: `底图路径必须在这次会话的工作区里（${opts.imagePath} 不在）。` }
    try {
      baseImage = dataUrlOf(abs)
    } catch (e) {
      return { ok: false, markdown: `读不到底图：${(e as Error).message}` }
    }
  }

  let res: Response
  try {
    res = await doFetch(`${opts.apiBase.replace(/\/+$/, '')}/api/llm/image/v1/images/generations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${opts.token}` },
      body: JSON.stringify({
        prompt: opts.prompt,
        ...(opts.size ? { size: opts.size } : {}),
        ...(opts.n ? { n: opts.n } : {}),
        ...(baseImage ? { image: baseImage } : {}),
      }),
    })
  } catch (e) {
    return { ok: false, markdown: `连不上出图服务：${(e as Error).message}` }
  }

  const body = (await res.json().catch(() => null)) as
    | { ok?: boolean; data?: { images?: { b64?: string; url?: string }[]; model?: string } }
    | null
  if (!res.ok || !body?.ok) return { ok: false, markdown: failureText(res.status, body) }

  const images = body.data?.images ?? []
  const first = images.find((i) => i.b64)
  if (!first?.b64) {
    // 上游只回了链接（有的供应商不支持 b64）：如实说，别假装存下来了
    return { ok: false, markdown: '出图服务只返回了图片链接、没有图片数据，这一版还不能直接存成文件。' }
  }

  // 扩展名按**真实字节**定（上游默认回 JPEG，而我们不能照着自己的命名习惯写成 .png）
  const buf = Buffer.from(first.b64, 'base64')
  const file = imageFileName(opts.fileName, Date.now(), sniffExt(buf))
  try {
    writeFileSync(join(opts.cwd, file), buf)
  } catch (e) {
    return { ok: false, markdown: `图片存不下来：${(e as Error).message}` }
  }
  return { ok: true, file, model: body.data?.model ?? '' }
}

// ─────────────────────────── 直连那条路（BYOK 自带 Key，方案 §3.5） ───────────────────────────
//
// 与平台那条的差别只有三处：**打到用户自己的端点**、**body 里要自己带 `model`**
// （平台是服务端按档位填的）、**错误文案没有平台那套本地化**（上游回的是英文/给开发者看的，
// 不能像平台那样照抄给用户，否则会经模型之口进界面——见 §3.7 同一套口径）。

/** 从上游响应里取图：**两种形状都认**。
 *  - 平台那条：`{ ok, data: { images: [{ b64, url }], model } }`
 *  - OpenAI 形状（直连上游）：`{ data: [{ b64_json }] }` 或 `{ data: [{ url }] }`
 *  ⚠️ 只给 `url` 是常态（OpenAI 默认就回链接）——调用方要能把它下载下来，不能像早先那样
 *  直接放弃（那条老路是平台特有的：平台一律回 b64）。 */
export function extractImages(body: unknown): { list: { b64?: string; url?: string }[]; model: string } {
  const b = body as { data?: unknown; model?: unknown } | null | undefined
  if (!b) return { list: [], model: '' }
  const d = b.data
  if (d && !Array.isArray(d) && typeof d === 'object' && Array.isArray((d as { images?: unknown }).images)) {
    const dd = d as { images: unknown[]; model?: unknown }
    return {
      list: dd.images.map((i) => {
        const o = i as { b64?: unknown; url?: unknown } | null
        return {
          ...(typeof o?.b64 === 'string' ? { b64: o.b64 } : {}),
          ...(typeof o?.url === 'string' ? { url: o.url } : {}),
        }
      }),
      model: typeof dd.model === 'string' ? dd.model : '',
    }
  }
  if (Array.isArray(d)) {
    return {
      list: d.map((i) => {
        const o = i as { b64_json?: unknown; b64?: unknown; url?: unknown } | null
        const b64 = typeof o?.b64_json === 'string' ? o.b64_json : typeof o?.b64 === 'string' ? o.b64 : undefined
        return { ...(b64 ? { b64 } : {}), ...(typeof o?.url === 'string' ? { url: o.url } : {}) }
      }),
      model: typeof b.model === 'string' ? b.model : '',
    }
  }
  return { list: [], model: '' }
}

/** 取这一张图的字节：优先 `b64`（省一次往返，也不依赖那个链接还能打开），没有就下载 `url`。 */
async function bytesOf(
  img: { b64?: string; url?: string },
  doFetch: typeof fetch,
): Promise<{ buf: Buffer } | { err: string }> {
  if (img.b64) {
    try {
      return { buf: Buffer.from(img.b64, 'base64') }
    } catch {
      return { err: '出图返回的图片数据读不出来。' }
    }
  }
  if (img.url) {
    try {
      const r = await doFetch(img.url)
      if (!r.ok) return { err: `图片下载失败（服务返回 ${r.status}）。` }
      return { buf: Buffer.from(await r.arrayBuffer()) }
    } catch (e) {
      return { err: `图片下载失败：${(e as Error).message}` }
    }
  }
  return { err: '出图没有返回图片数据。' }
}

/** 直连时的失败文案：**上游的话不能照抄**（英文、给开发者看、可能带内部信息），
 *  按状态码给一句中文人话。与 §3.7 的 `classifyUpstreamError` 同一套口径。 */
export function directFailureText(status: number): string {
  if (status === 401 || status === 403) return '出图没有成功：密钥或权限不对，去「模型」页检查图片生成那一档。'
  if (status === 404) return '出图没有成功：这个地址上没有出图接口，去「模型」页检查图片生成那一档的地址。'
  if (status === 429) return '出图没有成功：调用太频繁或额度用完了，过一会儿再试。'
  if (status >= 500) return '出图没有成功：对方的服务出错了，过一会儿再试。'
  return `出图没有成功（服务返回 ${status}）。`
}

/** **直连**出图/改图：打到用户自己的 `<baseUrl>/images/generations`，结果落进会话工作区。 */
export async function generateImageDirectToWorkspace(opts: {
  baseUrl: string
  model: string
  /** 密钥明文（从环境变量取，见 index.ts） */
  apiKey?: string
  prompt: string
  size?: string
  n?: number
  fileName?: unknown
  imagePath?: string
  cwd: string
  fetchImpl?: typeof fetch
}): Promise<GenImageResult> {
  const doFetch = opts.fetchImpl ?? fetch

  // 底图：越界检查与平台那条同一条规矩（路径是模型写的，不能直接信）
  let baseImage: string | undefined
  if (opts.imagePath) {
    const abs = resolveInWorkspace(opts.cwd, opts.imagePath)
    if (!abs) return { ok: false, markdown: `底图路径必须在这次会话的工作区里（${opts.imagePath} 不在）。` }
    try {
      baseImage = dataUrlOf(abs)
    } catch (e) {
      return { ok: false, markdown: `读不到底图：${(e as Error).message}` }
    }
  }

  let res: Response
  try {
    res = await doFetch(`${opts.baseUrl.replace(/\/+$/, '')}/images/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}),
      },
      body: JSON.stringify({
        // ⚠️ 直连必须**自己带 model**：平台那条是服务端按档位填的，这里没人替你填
        model: opts.model,
        prompt: opts.prompt,
        n: opts.n ?? 1,
        // 要 b64 而不是链接（OpenAI 形状默认回 url，那样还得多一次下载）
        response_format: 'b64_json',
        ...(opts.size ? { size: opts.size } : {}),
        ...(baseImage ? { image: baseImage } : {}),
      }),
    })
  } catch (e) {
    return { ok: false, markdown: `连不上出图服务：${(e as Error).message}` }
  }

  const body = await res.json().catch(() => null)
  if (!res.ok) return { ok: false, markdown: directFailureText(res.status) }

  const { list, model } = extractImages(body)
  const got = list.length ? await bytesOf(list[0]!, doFetch) : { err: '出图没有返回图片数据。' }
  if ('err' in got) return { ok: false, markdown: got.err }

  // 扩展名按**真实字节**定（上游默认回 JPEG / WebP，不能照着自己的命名习惯写死 .png）
  const file = imageFileName(opts.fileName, Date.now(), sniffExt(got.buf))
  try {
    writeFileSync(join(opts.cwd, file), got.buf)
  } catch (e) {
    return { ok: false, markdown: `图片存不下来：${(e as Error).message}` }
  }
  return { ok: true, file, model: model || opts.model }
}
