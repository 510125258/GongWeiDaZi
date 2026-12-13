/** 出图工具的两件事：**文件名洗得安全**、**失败说人话**；以及整条路（假 fetch + 真落盘）。 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  directFailureText,
  extractImages,
  failureText,
  generateImageDirectToWorkspace,
  generateImageToWorkspace,
  imageFileName,
  resolveInWorkspace,
  sniffExt,
} from './image-tool.js'

describe('imageFileName：模型给的名字只是建议，落盘前必须洗干净', () => {
  it('普通名字补 .png', () => {
    expect(imageFileName('sunset')).toBe('sunset.png')
    expect(imageFileName('sunset.png')).toBe('sunset.png')
  })

  it('带路径 / 怪字符 → 只留安全字符（模型偶尔会回一个绝对路径或带空格的名字）', () => {
    expect(imageFileName('C:\\Users\\me\\cat.png')).toBe('cat.png')
    expect(imageFileName('猫 图 v2')).toBe('猫-图-v2.png')
    expect(imageFileName('../../etc/passwd')).toBe('passwd.png')
  })

  it('洗不出东西 → 时间戳兜底（宁可名字难看，也不能把文件写飞）', () => {
    expect(imageFileName('///', 1700000000000)).toBe('image-1700000000000.png')
    expect(imageFileName(undefined, 1700000000000)).toBe('image-1700000000000.png')
  })
})

describe('failureText：把上游的失败翻成能转述给用户的一句话', () => {
  it('平台给的 message 就是人话，优先用它（本地化好的）', () => {
    expect(failureText(403, { code: 'BYOK.NO_IMAGE_MODEL', message: '你的 Key 还没配「图片生成模型」，请到「模型」页里补上' })).toContain('图片生成模型')
  })

  it('没有 message 时给一句通用的——**绝不把上游原文丢给模型**', () => {
    expect(failureText(500, { raw: 'upstream exploded at /v1/images' })).toBe('出图没有成功（服务返回 500）')
    expect(failureText(502, null)).toBe('出图没有成功（服务返回 502）')
  })
})

describe('generateImageToWorkspace：拿 base64 落盘', () => {
  let dir: string | undefined
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
    vi.unstubAllGlobals()
  })

  const okFetch = (b64: string) =>
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { images: [{ b64 }], model: 'doubao-seedream' } }) }) as unknown as Response)

  it('成功：写进工作区并把文件名交回去', async () => {
    dir = mkdtempSync(join(tmpdir(), 'gen-image-'))
    const png = Buffer.from('fake-png-bytes').toString('base64')
    const r = await generateImageToWorkspace({
      apiBase: 'http://localhost:3001',
      token: 'jwt',
      prompt: '一只在雪地里的猫',
      fileName: 'snow-cat',
      cwd: dir,
      fetchImpl: okFetch(png),
    })
    expect(r).toEqual({ ok: true, file: 'snow-cat.png', model: 'doubao-seedream' })
    expect(readFileSync(join(dir, 'snow-cat.png'), 'utf8')).toBe('fake-png-bytes')
  })

  it('上游只给链接（有的供应商不回 b64）→ 如实说，不假装存下来了', async () => {
    dir = mkdtempSync(join(tmpdir(), 'gen-image-'))
    const r = await generateImageToWorkspace({
      apiBase: 'http://localhost:3001',
      token: 'jwt',
      prompt: 'x',
      cwd: dir,
      fetchImpl: vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { images: [{ url: 'https://x/y.png' }], model: 'm' } }) }) as unknown as Response),
    })
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.markdown).toContain('只返回了图片链接')
  })

  it('连不上 → 一句人话，不抛异常（抛出去模型只会看到一串栈）', async () => {
    dir = mkdtempSync(join(tmpdir(), 'gen-image-'))
    const r = await generateImageToWorkspace({
      apiBase: 'http://localhost:3001',
      token: 'jwt',
      prompt: 'x',
      cwd: dir,
      fetchImpl: vi.fn(async () => {
        throw new Error('ECONNREFUSED')
      }),
    })
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.markdown).toContain('连不上出图服务')
  })
})


describe('extractImages：两种形状都认（平台那条 / OpenAI 形状）', () => {
  it('平台形状 { ok, data: { images: [{b64,url}], model } }', () => {
    const r = extractImages({ ok: true, data: { images: [{ b64: 'AA', url: 'http://x/a.png' }], model: 'doubao' } })
    expect(r.list).toEqual([{ b64: 'AA', url: 'http://x/a.png' }])
    expect(r.model).toBe('doubao')
  })

  it('OpenAI 形状 { data: [{ b64_json }] } / { data: [{ url }] }', () => {
    expect(extractImages({ data: [{ b64_json: 'BB' }] }).list).toEqual([{ b64: 'BB' }])
    expect(extractImages({ data: [{ url: 'http://x/b.png' }] }).list).toEqual([{ url: 'http://x/b.png' }])
    expect(extractImages({ data: [{ url: 'http://x/b.png' }], model: 'gpt-image-1' }).model).toBe('gpt-image-1')
  })

  it('什么都没有 → 空表（调用方据此回一句人话，不许假装存下来了）', () => {
    expect(extractImages(null).list).toEqual([])
    expect(extractImages({ data: {} }).list).toEqual([])
  })
})

describe('directFailureText：上游的话**不能照抄**（英文、给开发者看），按状态码给人话', () => {
  it('401/403 指到"去模型页检查"；429/5xx 说清是暂时性；其余带状态码', () => {
    expect(directFailureText(401)).toContain('模型')
    expect(directFailureText(403)).toContain('密钥')
    expect(directFailureText(429)).toContain('过一会儿')
    expect(directFailureText(503)).toContain('对方的服务')
    expect(directFailureText(418)).toContain('418')
  })
})

describe('generateImageDirectToWorkspace：打到用户自己的端点', () => {
  let dir: string | undefined
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
    vi.unstubAllGlobals()
  })

  it('请求体自带 model + 要 b64；OpenAI 形状的 b64_json 落成文件（后缀按真实字节）', async () => {
    dir = mkdtempSync(join(tmpdir(), 'gen-direct-'))
    const pngB64 = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG'), Buffer.from([0x0d, 0x0a, 0x1a, 0x0a])]).toString('base64')
    const calls: { url: string; body?: string; auth?: string }[] = []
    const r = await generateImageDirectToWorkspace({
      baseUrl: 'https://api.mine.com/v1',
      model: 'my-image',
      apiKey: 'sk-user',
      prompt: '一只猫',
      size: '1024x1024',
      fileName: '猫.png',
      cwd: dir,
      fetchImpl: vi.fn(async (u: unknown, init: { body?: string; headers?: Record<string, string> }) => {
        calls.push({ url: String(u), body: init.body, auth: init.headers?.authorization })
        return { ok: true, status: 200, json: async () => ({ data: [{ b64_json: pngB64 }] }) } as unknown as Response
      }),
    })
    expect(r.ok).toBe(true)
    expect(r.ok === true && r.file).toBe('猫.png')
    expect(calls[0]!.url).toBe('https://api.mine.com/v1/images/generations')
    expect(calls[0]!.auth).toBe('Bearer sk-user')
    const sent = JSON.parse(calls[0]!.body ?? '{}') as { model?: string; response_format?: string; size?: string }
    expect(sent.model).toBe('my-image') // ⚠️ 直连必须自己带 model（平台那条是服务端填的）
    expect(sent.response_format).toBe('b64_json')
    expect(sent.size).toBe('1024x1024')
    expect(readFileSync(join(dir, '猫.png')).length).toBeGreaterThan(0)
  })

  it('只回 url（OpenAI 默认）→ **把它下载下来**，不再像老路那样放弃', async () => {
    dir = mkdtempSync(join(tmpdir(), 'gen-direct-'))
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('bytes')])
    const r = await generateImageDirectToWorkspace({
      baseUrl: 'https://api.mine.com/v1',
      model: 'my-image',
      prompt: '一只狗',
      fileName: '狗',
      cwd: dir,
      fetchImpl: vi.fn(async (u: unknown) => {
        if (String(u).endsWith('/images/generations')) {
          return { ok: true, status: 200, json: async () => ({ data: [{ url: 'https://cdn.mine.com/dog.jpg' }] }) } as unknown as Response
        }
        return { ok: true, status: 200, arrayBuffer: async () => jpeg } as unknown as Response
      }),
    })
    expect(r.ok).toBe(true)
    expect(r.ok === true && r.file).toBe('狗.jpg') // 字节是 JPEG
    expect(readFileSync(join(dir, '狗.jpg')).length).toBe(jpeg.length)
  })

  it('上游 401 → 一句中文人话（**不含上游原文**），且不发第二次请求', async () => {
    dir = mkdtempSync(join(tmpdir(), 'gen-direct-'))
    const fetchMock = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'Incorrect API key provided: sk-xxx' } }) }) as unknown as Response)
    const r = await generateImageDirectToWorkspace({
      baseUrl: 'https://api.mine.com/v1',
      model: 'my-image',
      prompt: 'x',
      cwd: dir,
      fetchImpl: fetchMock,
    })
    expect(r.ok).toBe(false)
    const msg = r.ok === false ? r.markdown : ''
    expect(msg).toContain('密钥')
    expect(msg).not.toContain('sk-xxx') // 上游原文不许经模型之口进界面
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
describe('resolveInWorkspace：底图路径不能跑出工作区', () => {
  it('工作区内的相对/绝对路径都收', () => {
    expect(resolveInWorkspace('F:/ws', 'inputs/a.jpg')).toBe(join('F:/ws', 'inputs', 'a.jpg'))
    expect(resolveInWorkspace('F:/ws', 'F:/ws/inputs/a.jpg')).toBe(join('F:/ws', 'inputs', 'a.jpg'))
  })

  it('越界一律 null（`../`、绝对路径跑到外面、指到工作区自己）', () => {
    expect(resolveInWorkspace('F:/ws', '../secret.jpg')).toBeNull()
    expect(resolveInWorkspace('F:/ws', 'inputs/../../secret.jpg')).toBeNull()
    expect(resolveInWorkspace('F:/ws', 'F:/other/a.jpg')).toBeNull()
    expect(resolveInWorkspace('F:/ws', '.')).toBeNull()
  })
})

describe('sniffExt：扩展名按真实字节定，不信我们给它起的名字', () => {
  it('认得出 jpeg / png / webp / gif', () => {
    expect(sniffExt(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('.jpg')
    const pngMagic = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG'), Buffer.from([0x0d, 0x0a, 0x1a, 0x0a])])
    expect(sniffExt(pngMagic)).toBe('.png')
    expect(sniffExt(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]))).toBe('.webp')
    expect(sniffExt(Buffer.from('GIF89a'))).toBe('.gif')
  })

  it('认不出退回 .png（不猜）', () => {
    expect(sniffExt(Buffer.from('hello'))).toBe('.png')
  })
})

describe('generateImageToWorkspace：带底图就是改图', () => {
  let dir: string | undefined
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = undefined
    vi.unstubAllGlobals()
  })

  it('给了 image_path → 请求体里带上底图（data URL），并存成**真实字节**的后缀', async () => {
    dir = mkdtempSync(join(tmpdir(), 'gen-image-'))
    mkdirSync(join(dir, 'inputs'), { recursive: true })
    writeFileSync(join(dir, 'inputs', 'src.jpg'), Buffer.from('fake-jpeg'))
    // 上游回的是 JPEG 字节，而模型给的文件名说 .png —— 落盘的后缀要按字节走
    const jpegB64 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('rest')]).toString('base64')
    const calls: { body?: string }[] = []
    const r = await generateImageToWorkspace({
      apiBase: 'http://localhost:3001',
      token: 'jwt',
      prompt: '把 -1.50 改成 99',
      imagePath: 'inputs/src.jpg',
      fileName: '改好的.png',
      cwd: dir,
      fetchImpl: vi.fn(async (_u: unknown, init: { body?: string }) => {
        calls.push({ body: init.body })
        return { ok: true, status: 200, json: async () => ({ ok: true, data: { images: [{ b64: jpegB64 }], model: 'doubao-seedream' } }) } as unknown as Response
      }),
    })
    expect(r.ok).toBe(true)
    expect(r.ok === true && r.file).toBe('改好的.jpg') // 模型说 .png，字节是 JPEG → 以后者为准
    const sent = JSON.parse(calls[0]!.body ?? '{}') as { image?: string; prompt?: string }
    expect(sent.image?.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(sent.prompt).toContain('99')
    expect(readFileSync(join(dir, '改好的.jpg')).length).toBeGreaterThan(0)
  })

  it('底图路径越界 → 直接回一句人话，**连请求都不发**', async () => {
    dir = mkdtempSync(join(tmpdir(), 'gen-image-'))
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: { images: [] } }) }) as unknown as Response)
    const r = await generateImageToWorkspace({
      apiBase: 'http://localhost:3001',
      token: 'jwt',
      prompt: 'x',
      imagePath: '../外面的图.jpg',
      cwd: dir,
      fetchImpl: fetchMock,
    })
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.markdown).toContain('工作区')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
