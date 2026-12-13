/** 图片块（`type: 'image'`）的纯计算部分：那串 data URI 的合法形状、几张硬上限、
 *  以及**一张图怎么落进这一格**那套算法（`fit`）。
 *
 *  单独成模块的理由与 `report-text` / `report-compare` 一样：**三个面要算同一件事**
 *  （HTML 写 `<img>`、PNG 走 canvas `drawImage`、面板算预览），各算一份的结果是「屏幕上留了白、
 *  导出里被拉扁了」——而那种错在两边都看着挺正常。所以落点那套几何只有这一份实现。
 *  （2026-09-29 第 5 期 A 块：这一段原先还列着 PPTX 那一面——「计划带着算好的盒子与裁剪比例
 *  过去，sidecar 照单摆」。报表那一版退役了，见 `docs/DECK-PPTX-PLAN.md` §3 A 块；
 *  `fitCropOf` 仍留着，交给演示族那一面用。）
 *
 *  **图片以 data URI 进定义**（`REPORT-COMPONENTS-AND-CAPABILITIES-PLAN.md` §2.4）：产物是一份
 *  自足的单文件 HTML，相对路径在分享页里 404、外链被 `report-export.spec.ts` 那几条钉子直接毙掉。
 *  也不在项目树里另存一份文件——那样产物一离开这台机器就断图，「一个文件」这条当场破。
 *
 *  代价落在**版本快照**上：定义会被 `file-versions/<fileId>/` 每一次快照复制一份，图片进定义
 *  就是进每一次历史。所以下面那两条上限不是审美问题，是成本问题（面板超限当场拒并说明）。
 */
import type { ReportComponent, ReportImage, ReportImageFit } from './office-client'

/** 认的四种图片格式。**只收位图**：SVG 是一个能带脚本的文档（`<script>`/`onload` 都能写进去），
 *  而产物是要发给别人打开的——把一份可执行的 XML 嵌进去等于让分享页替作者执行一段代码。
 *  真要矢量图，导出前自己转成 PNG。 */
export const IMAGE_MIMES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

/** 扩展名 → MIME。**只按扩展名认**：从字节里嗅格式要给四种格式各写一段魔数判断，
 *  而多认出来的那点收益（一个改错了扩展名的文件）不值得再养一段解析。 */
const EXT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

/** 单张图的上限（**base64 之后的字节数**）。与 `report_schema.MAX_IMAGE_B64` 同值：这边超限
 *  当场拒（面板里就能看见那句话），那边是落盘前最后一道。
 *
 *  **2026-09-24 定的 256 KB，2026-09-27 用户抬到 2 MB**（`REPORT-ENHANCEMENTS-PLAN.md` §22.7）。
 *  抬的理由是 256 KB 在真机上太紧——手机拍一张就超；代价那一栏**没变、只是变大了**：图片进定义
 *  就是进每一次版本快照，2 MB × 8 张 = **16 MB / 份定义**，用户明确接受这笔账、且不加总量上限、
 *  张数照旧 8。**真正的风险不在存储，在长图那一面的同步解码**（八张 2 MB 一起进渲染路径）——
 *  所以只抬字节、**不加像素尺寸这道闸**是量过之后才定的（同一轮里量了 PNG 产物）。 */
export const MAX_IMAGE_B64 = 2 * 1024 * 1024

/** 上限那句话里那个数。**整 MB 就报 MB**：2 MB 写成「2048KB」读者要先做一次除法才知道那有多大，
 *  而用户下的那条指示本身就是「单张 2 MB」——文案跟指示用同一把尺。 */
export function imageLimitLabel(limit: number = MAX_IMAGE_B64): string {
  const mb = limit / (1024 * 1024)
  return Number.isInteger(mb) ? `${mb} MB` : `${Math.round(limit / 1024)} KB`
}

/** 一份报表最多几张图。理由同上——进版本历史的东西按张数算成本。 */
export const MAX_IMAGES = 8

/** 替代文字的长度上限。与 `report_schema.MAX_IMAGE_ALT` 同值。**它是一句替代说明，不是第二个
 *  标题**——所以面板那颗输入框卡在这个长度上，而不是让它长到把整张卡撑变形。 */
export const MAX_IMAGE_ALT = 120

/** `fit` 的三档，顺序即面板下拉的顺序：`contain` 排头（= 缺省档）。 */
export const IMAGE_FIT_ORDER: readonly ReportImageFit[] = ['contain', 'cover', 'fill']
export const DEFAULT_IMAGE_FIT: ReportImageFit = 'contain'

/** 某个 `fit` 值是否认。定义是手写/回滚来的，读的时候一律过这一道。 */
export function isImageFit(v: unknown): v is ReportImageFit {
  return v === 'contain' || v === 'cover' || v === 'fill'
}

/** 一张图摆在格子里的落点：**源图取哪一块** + **落进格子的哪一块**。
 *
 *  一次算全（而不是只给目标矩形），是因为 `cover` 那一档两边都要裁：不给源矩形的话，
 *  canvas 那一面就得自己再算一遍 `sx/sy`，而 PPTX 那一面要的是**同一组比例**（`crop_left` 那几项）。
 *  于是三个面读的是同一个对象里同两个数，不可能各算各的。 */
export interface ImagePlacement {
  /** 源图里取的那一块（图片自己的像素坐标）。`contain`/`fill` 恒为整张 */
  sx: number
  sy: number
  sw: number
  sh: number
  /** 落进格子的那一块（相对格子左上角，px）。`cover`/`fill` 恒为整格 */
  dx: number
  dy: number
  dw: number
  dh: number
}

/** 把一张 `imgW × imgH` 的图画进 `boxW × boxH` 的格子（`fit` 三档）。
 *
 *  尺寸里有 0（图片没解码出来、格子高为 0）时**原样铺满**：那种输入下任何比例都没有意义，
 *  而铺满至少是一张能看见的图，比抛错或者画一格空白强（调用方那边真没有尺寸时走的就是这一支）。 */
export function imagePlacement(
  imgW: number,
  imgH: number,
  boxW: number,
  boxH: number,
  fit: ReportImageFit,
): ImagePlacement {
  const whole = { sx: 0, sy: 0, sw: imgW, sh: imgH, dx: 0, dy: 0, dw: boxW, dh: boxH }
  if (!(imgW > 0) || !(imgH > 0) || !(boxW > 0) || !(boxH > 0)) return whole
  if (fit === 'fill') return whole
  if (fit === 'contain') {
    const k = Math.min(boxW / imgW, boxH / imgH)
    const dw = imgW * k
    const dh = imgH * k
    return { sx: 0, sy: 0, sw: imgW, sh: imgH, dx: (boxW - dw) / 2, dy: (boxH - dh) / 2, dw, dh }
  }
  // `cover`：目标恒为整格，多出来的那部分**从源图上裁**（等比、居中裁，两边各让一半）
  const k = Math.max(boxW / imgW, boxH / imgH)
  const sw = boxW / k
  const sh = boxH / k
  return { sx: (imgW - sw) / 2, sy: (imgH - sh) / 2, sw, sh, dx: 0, dy: 0, dw: boxW, dh: boxH }
}

/** 落点 → PPTX 那几项裁掉的**比例**（0..0.5，`crop_left` 那一族要的就是这个）。
 *  `contain`/`fill` 恒为 0——那两档在源图上不裁。
 *
 *  **夹进 0..0.5 不是保险，是这条契约本身**：`cover` 那一档里 `sh = boxH / k` 而 `k` 就是
 *  `boxH / imgH`，两步除法相消后 `(imgH - sh)` 留下 1e-16 级的尾巴——正好是「这一边没裁」的
 *  那种情形，本该是 0，却成了**负数**。它一路漏进 OOXML 的 `crop_top`，侧车照设不误
 *  （python-pptx 不校验这个区间），而读的人会以为这里真裁了一点。 */
export function imageCrop(p: ImagePlacement, imgW: number, imgH: number): { l: number; r: number; t: number; b: number } {
  if (!(imgW > 0) || !(imgH > 0)) return { l: 0, r: 0, t: 0, b: 0 }
  const at = (v: number) => (v > 0 ? Math.min(v, 0.5) : 0)
  return {
    l: at(p.sx / imgW),
    r: at((imgW - p.sx - p.sw) / imgW),
    t: at(p.sy / imgH),
    b: at((imgH - p.sy - p.sh) / imgH),
  }
}

/** 扩展名 → 这一张图的 MIME。认不出回 null（调用方据此拒绝并说明「只认 png/jpg/gif/webp」）。 */
export function imageMimeOf(path: string): string | null {
  const name = String(path ?? '').split(/[\\/]/).pop() ?? ''
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
  return EXT_MIME[ext] ?? null
}

/** 这串东西是不是一张**能进定义**的图：`data:image/<认得的格式>;base64,<非空>`。
 *
 *  判据写在客户端与 sidecar 两处（两边没有共用代码），两边都只认这一种形状——
 *  写了相对路径（`logo.png`）或外链（`https://…`）的定义一律拒，否则产物会在别人机器上断图，
 *  而那正是「一个文件、断网可开」这条要防的事。 */
export function isImageDataUri(s: unknown): boolean {
  if (typeof s !== 'string') return false
  const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(s)
  return !!m && IMAGE_MIMES.includes(m[1]) && m[2].length > 0
}

/** 读到的字节（base64）→ 定义里那串 data URI。 */
export function makeImageDataUri(mime: string, b64: string): string {
  return `data:${mime};base64,${b64}`
}

/** 这张卡片的那张图（缺省给一个空的，调用方不必各自 `?? {}`）。 */
export function imageOf(comp: ReportComponent): ReportImage {
  return comp.image ?? { data: '' }
}

/** 渲染面上这一格该写的 `src`（**不认得的一律给空串 = 整格不出**）。
 *
 *  与上面 `isImageDataUri` 那条严格的形状判据**刻意不同**：那条是**落盘**用的（写进来的必须是
 *  规规整整的一串 base64），这条是**读**用的——存量定义里可能带着换行、空白（别的工具编码出来的
 *  data URI 就是那样），浏览器照样画得出来，为了几条空白把图丢掉才是真的坏。
 *  两条判据的**公共底线只有一句**：必须是 `data:image/` 开头。搜遍四个面都用这一句，
 *  「产物里凡 `<img>` 的 `src` 都是 data:」于是**构造上**成立，不靠各面自觉。 */
export function imageSrcOf(comp: ReportComponent): string {
  const uri = imageOf(comp).data
  return /^data:image\//i.test(uri) ? uri : ''
}
/** 这张卡片的 `fit`（缺省 `contain`）。 */
export function imageFitOf(comp: ReportComponent): ReportImageFit {
  return isImageFit(comp.image?.fit) ? comp.image!.fit! : DEFAULT_IMAGE_FIT
}
/** 这张卡片的替代文字。恒是字符串（定义里可能是回滚来的数字之类）。 */
export function imageAltOf(comp: ReportComponent): string {
  return typeof comp.image?.alt === 'string' ? comp.image.alt : ''
}

/** 整份文档里有几张图（面板据此置灰 / 说明，sidecar 据此驳回）。 */
export function countImages(doc: { pages?: { components?: ReportComponent[] }[] }): number {
  let n = 0
  for (const p of doc?.pages ?? []) for (const c of p.components ?? []) if (c.type === 'image') n += 1
  return n
}

/** 选文件那一步的结果。**判据留在这里、文案留在面板**：这一层不认识 i18n，
 *  它只说得清「为什么不行」，说不清「那句话怎么讲」。 */
export type ImagePickResult =
  | { ok: true; data: string }
  | { ok: false; reason: 'mime' }
  | { ok: false; reason: 'size'; limit: number }

/** 读到的字节 → 定义里那串 data URI，顺带判两道（认不出的格式 / 太大）。
 *
 *  **上限判的是 base64 之后的长度**（`b64.length`，就是进定义那一串的字节数）——
 *  定义会被每一次版本快照复制一份，判小了等于白判。 */
export function imagePickResult(path: string, b64: string): ImagePickResult {
  const mime = imageMimeOf(path)
  if (!mime) return { ok: false, reason: 'mime' }
  if (b64.length > MAX_IMAGE_B64) return { ok: false, reason: 'size', limit: MAX_IMAGE_B64 }
  return { ok: true, data: makeImageDataUri(mime, b64) }
}
