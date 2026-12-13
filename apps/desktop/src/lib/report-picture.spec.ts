/** 图片块（`report-picture.ts`）的单测。
 *
 *  **这一份钉的是四个面共用的那半**：那串 data URI 认不认、三档 `fit` 怎么算落点、裁掉多少。
 *  四个面画成什么样（HTML 的 `<img>`、长图 canvas 的 `drawImage`、PPTX 的 `add_picture` + 裁剪比例、
 *  画布那张卡）测在各自的 spec 里——但它们读的都是这里这几个数，所以这里钉死的正是
 *  「屏幕上留了多少白，PPT 里就留多少白」。
 *
 *  **另外三组钉子**：
 *  ① 四条上限/名单与 sidecar 的 `report_schema.py` **逐字同值**（两边没有共用代码，中间隔着 HTTP，
 *     只能读 `.py` 源抽常量——与 `report-chart-types.spec.ts` 同款）。漂了的症状很具体：
 *     面板放进来的图落盘被判 `IMAGE_TOO_LARGE`，或者面板认 webp 而引擎不认。
 *  ② 那张图**必须**是 `data:` —— 相对路径在分享页里 404、外链被这条当场毙掉，而「一个文件、断网
 *     可开」这条不变量就靠它。
 *  ③ `imageSrcOf`（读，宽）与 `isImageDataUri`（写，严）是**两条判据不是一条**：写进来的必须规整，
 *     读出去的容忍别人的编码。这一条分开写，免得下次有人「顺手合并」把存量定义读丢。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_IMAGE_FIT,
  IMAGE_FIT_ORDER,
  IMAGE_MIMES,
  MAX_IMAGE_ALT,
  MAX_IMAGE_B64,
  MAX_IMAGES,
  countImages,
  imageAltOf,
  imageCrop,
  imageFitOf,
  imageMimeOf,
  imageLimitLabel,
  imageOf,
  imagePickResult,
  imagePlacement,
  imageSrcOf,
  isImageDataUri,
  isImageFit,
  makeImageDataUri,
} from './report-picture'
import type { ReportComponent, ReportDoc } from './office-client'

/** sidecar 那份源文件。从**本文件**起算，不从 cwd。 */
function pySource(): string {
  return readFileSync(
    new URL('../../src-tauri/resources/office-service/office_service/report_schema.py', import.meta.url),
    'utf8',
  )
}

/** 抽一个单行字符串元组：`NAME = ("a", "b")` → `['a','b']`（保序）。 */
function pyTuple(src: string, name: string): string[] {
  const m = new RegExp(`^${name} = \\(([^)]*)\\)`, 'm').exec(src)
  expect(m, `report_schema.py 里找不到 ${name} = (...)`).not.toBeNull()
  return [...m![1].matchAll(/"([^"]+)"/g)].map((x) => x[1])
}

/** 抽一个单行整数常量：`NAME = 256 * 1024` → `262144`。行尾的注释不算。 */
function pyInt(src: string, name: string): number {
  const m = new RegExp(`^${name} = ([0-9* ]+?)(?:\\s*#.*)?$`, 'm').exec(src)
  expect(m, `report_schema.py 里找不到 ${name} = <数>`).not.toBeNull()
  return m![1].split('*').reduce((a, s) => a * Number(s.trim()), 1)
}

function comp(image?: ReportComponent['image']): ReportComponent {
  return { id: 'c_1', type: 'image', layout: { x: 0, y: 0, w: 4, h: 4 }, ...(image ? { image } : {}) }
}

const PNG = 'data:image/png;base64,AAAA'

describe('与 sidecar 的镜像', () => {
  it('认的四种格式逐字一致', () => {
    expect([...IMAGE_MIMES]).toEqual(pyTuple(pySource(), 'IMAGE_MIMES'))
  })

  it('三档 fit 与顺序逐字一致', () => {
    expect([...IMAGE_FIT_ORDER]).toEqual(pyTuple(pySource(), 'IMAGE_FITS'))
  })

  it('单张体积上限与张数上限同值', () => {
    const src = pySource()
    expect(MAX_IMAGE_B64).toBe(pyInt(src, 'MAX_IMAGE_B64'))
    expect(MAX_IMAGES).toBe(pyInt(src, 'MAX_IMAGES'))
    expect(MAX_IMAGE_ALT).toBe(pyInt(src, 'MAX_IMAGE_ALT'))
  })
})

describe('那串 data URI', () => {
  it('四种位图都认', () => {
    for (const mime of IMAGE_MIMES) {
      expect(isImageDataUri(makeImageDataUri(mime, 'AAAB')), mime).toBe(true)
    }
  })

  it('路径、外链、空串、SVG 一律不认', () => {
    // SVG 是一个能带脚本的文档，产物是发给别人打开的——不在这份名单里（见 IMAGE_MIMES）
    for (const bad of ['logo.png', './a/b.jpg', 'https://x/a.png', 'data:image/svg+xml;base64,AAA', '', 'data:image/png,AAA', 'data:image/png;base64,']) {
      expect(isImageDataUri(bad), bad).toBe(false)
    }
    expect(isImageDataUri(undefined)).toBe(false)
    expect(isImageDataUri(123)).toBe(false)
  })

  it('扩展名 → MIME，含大写与 jpeg 那两种写法', () => {
    expect(imageMimeOf('C:\\a\\b\\logo.PNG')).toBe('image/png')
    expect(imageMimeOf('/tmp/x.jpeg')).toBe('image/jpeg')
    expect(imageMimeOf('a.jpg')).toBe('image/jpeg')
    expect(imageMimeOf('a.webp')).toBe('image/webp')
    expect(imageMimeOf('a.gif')).toBe('image/gif')
    // 认不出回 null（调用方据此拒并说明「只认这四种」）
    expect(imageMimeOf('a.bmp')).toBeNull()
    expect(imageMimeOf('a.tiff')).toBeNull()
    expect(imageMimeOf('没有扩展名')).toBeNull()
    // 点在目录名里不算扩展名：`a.b/logo` 是没扩展名的
    expect(imageMimeOf('/x.y/logo')).toBeNull()
  })
})

describe('选文件那一步的判据', () => {
  it('认得格式、不超限 → 那串 data URI', () => {
    expect(imagePickResult('a.png', 'AAAB')).toEqual({ ok: true, data: makeImageDataUri('image/png', 'AAAB') })
  })

  it('认不出的格式先于体积判（格式错时那句提示才指得准）', () => {
    const big = 'A'.repeat(MAX_IMAGE_B64 + 1)
    expect(imagePickResult('a.bmp', big)).toEqual({ ok: false, reason: 'mime' })
  })

  it('**上限判的是 base64 之后的长度**（就是进定义那一串的字节数）', () => {
    const at = 'A'.repeat(MAX_IMAGE_B64)
    expect(imagePickResult('a.png', at).ok).toBe(true)
    expect(imagePickResult('a.png', `${at}A`)).toEqual({ ok: false, reason: 'size', limit: MAX_IMAGE_B64 })
  })

  it('拒的时候那句话里那个数：**整 MB 就报 MB**（用户下的指示就是「单张 2 MB」）', () => {
    expect(imageLimitLabel()).toBe('2 MB')
    expect(imageLimitLabel(1024 * 1024)).toBe('1 MB')
    // 不是整 MB 才退回 KB——不能四舍五入成「2 MB」，那会让上限看着比实际宽
    expect(imageLimitLabel(256 * 1024)).toBe('256 KB')
    expect(imageLimitLabel(1.5 * 1024 * 1024)).toBe('1536 KB')
  })
})

describe('怎么铺进这一格（`fit` 三档）', () => {
  /** 一张 200×100 的图进 100×100 的格子：横图。三档的差别在这一组里全露出来。 */
  const P = (fit: 'contain' | 'cover' | 'fill') => imagePlacement(200, 100, 100, 100, fit)

  it('contain：整张放得下，短的那边留白（源图不裁）', () => {
    const p = P('contain')
    expect([p.sx, p.sy, p.sw, p.sh]).toEqual([0, 0, 200, 100])
    expect(p.dw).toBe(100)
    expect(p.dh).toBe(50)
    // 上下各留 25：垂直居中
    expect(p.dx).toBe(0)
    expect(p.dy).toBe(25)
    expect(imageCrop(p, 200, 100)).toEqual({ l: 0, r: 0, t: 0, b: 0 })
  })

  it('cover：铺满整格，多出来的从源图两边等量裁掉', () => {
    const p = P('cover')
    // 目标 100×100 比源图「更方」，等比放大到高 100 → 宽 200 的那张图被裁到 100 宽
    expect([p.dx, p.dy, p.dw, p.dh]).toEqual([0, 0, 100, 100])
    expect(p.sw).toBe(100)
    expect(p.sh).toBe(100)
    expect(p.sx).toBe(50)   // (200 - 100) / 2：左右各让一半
    expect(p.sy).toBe(0)
    expect(imageCrop(p, 200, 100)).toEqual({ l: 0.25, r: 0.25, t: 0, b: 0 })
  })

  it('fill：源图整张、目标整格，两边都不裁（比例会变形）', () => {
    const p = P('fill')
    expect([p.sx, p.sy, p.sw, p.sh]).toEqual([0, 0, 200, 100])
    expect([p.dx, p.dy, p.dw, p.dh]).toEqual([0, 0, 100, 100])
    expect(imageCrop(p, 200, 100)).toEqual({ l: 0, r: 0, t: 0, b: 0 })
  })

  it('等比时三档同解（没有留白、也没有可裁的）', () => {
    for (const fit of IMAGE_FIT_ORDER) {
      const p = imagePlacement(100, 100, 100, 100, fit)
      expect([p.dx, p.dy, p.dw, p.dh], fit).toEqual([0, 0, 100, 100])
      expect(imageCrop(p, 100, 100), fit).toEqual({ l: 0, r: 0, t: 0, b: 0 })
    }
  })

  it('尺寸里有 0 时原样铺满（任何比例都没有意义，铺满至少是一张能看见的图）', () => {
    for (const args of [[0, 100, 100, 100], [100, 0, 100, 100], [100, 100, 0, 100], [100, 100, 100, 0]] as const) {
      const p = imagePlacement(args[0], args[1], args[2], args[3], 'contain')
      expect([p.dx, p.dy, p.dw, p.dh]).toEqual([0, 0, args[2], args[3]])
    }
    // 源图没有尺寸时也没得裁
    expect(imageCrop(imagePlacement(0, 0, 10, 10, 'cover'), 0, 0)).toEqual({ l: 0, r: 0, t: 0, b: 0 })
  })

  it('裁掉的比例恒在 0..0.5（python-pptx 那四项只收这个区间）', () => {
    // 极端反差：1×1000 的竖图进 100×10 的扁格子
    const p = imagePlacement(1, 1000, 100, 10, 'cover')
    const c = imageCrop(p, 1, 1000)
    for (const v of [c.l, c.r, c.t, c.b]) {
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(0.5)
    }
    // 两边的裁量之和 = 1 - 留下的那一份
    expect(c.l + c.r + p.sw / 1).toBeCloseTo(1, 10)
    expect(c.t + c.b + p.sh / 1000).toBeCloseTo(1, 10)
  })

  it('「这一边没裁」恒给**正**的 0：`cover` 里相消的两步除法会留下 1e-16 的负尾巴', () => {
    // 真实那一组数（报表里一格 4×4 = 385.33×228px，塞一张 200×100 的图）：
    // k = boxH/imgH = 2.28，sh = boxH/k 回来时差了一个 ulp，(imgH - sh)/2 于是是**负的**
    const p = imagePlacement(200, 100, 385.3333333333333, 228, 'cover')
    expect(p.sh).not.toBe(100) // 先证明这一组数真的踩到了那个尾巴，否则这条测试等于没验
    expect(imageCrop(p, 200, 100)).toMatchObject({ t: 0, b: 0 })
    // 裁的那一边照旧（左右各让一半，和不为 0）
    expect(p.sx).toBeGreaterThan(0)
  })
})

describe('从定义里读出来那三样', () => {
  it('缺省：没图 / 没 fit / 没 alt', () => {
    const c = comp()
    expect(imageOf(c)).toEqual({ data: '' })
    expect(imageSrcOf(c)).toBe('')
    expect(imageFitOf(c)).toBe(DEFAULT_IMAGE_FIT)
    expect(imageAltOf(c)).toBe('')
  })

  it('认不出的 fit 回落到 contain（定义是手写/回滚来的）', () => {
    expect(imageFitOf(comp({ data: PNG, fit: 'stretch' as never }))).toBe(DEFAULT_IMAGE_FIT)
    expect(isImageFit('cover')).toBe(true)
    expect(isImageFit('STRETCH')).toBe(false)
    expect(isImageFit(undefined)).toBe(false)
  })

  it('**读**容忍空白（别的工具编码出来的 data URI 就是那样），**写**不容忍', () => {
    const wrapped = 'data:image/png;base64,AA\nBB'
    expect(imageSrcOf(comp({ data: wrapped }))).toBe(wrapped)
    expect(isImageDataUri(wrapped)).toBe(false)
  })

  it('相对路径 / 外链读出来是空串 = 整格不出（宁可空白，不可断图）', () => {
    for (const bad of ['logo.png', 'https://x/a.png', '', 'javascript:alert(1)']) {
      expect(imageSrcOf(comp({ data: bad })), bad).toBe('')
    }
  })

  it('alt 是回滚来的数字时恒给字符串', () => {
    expect(imageAltOf(comp({ data: PNG, alt: 42 as never }))).toBe('')
    expect(imageAltOf(comp({ data: PNG, alt: '销量趋势' }))).toBe('销量趋势')
  })
})

describe('整份文档里有几张图', () => {
  it('跨页数，只数图片块', () => {
    const doc = {
      pages: [
        { components: [comp({ data: PNG }), { id: 'a', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 } }] },
        { components: [comp({ data: PNG })] },
        {},
      ],
    } as unknown as ReportDoc
    expect(countImages(doc)).toBe(2)
    expect(countImages({} as ReportDoc)).toBe(0)
  })
})
