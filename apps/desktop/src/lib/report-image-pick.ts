/** 图片块那一步「选一张图」：开系统选文件框 → 读字节 → 认格式 / 判大小 → 那串 data URI。
 *
 *  **两个入口共用这一支**：设计器左栏「加一张图片块」与右栏「换图」。两处各写一遍的代价不是多几行，
 *  而是「左栏认 webp、右栏不认」这类只在一边才有的怪毛病——而用户看不出那两边本该是同一件事。
 *
 *  2026-09-30 起多了**第二条来路**：拖进 / 粘进文档表格的那一格（`imageFromFile`）。
 *  两条路**共用同一个判据与同一批话**（`imagePickResult` 两处都调），差别只在「字节从哪儿来」：
 *  一条从盘上的路径读，一条从浏览器的 `File` 读。
 *
 *  它落在 `lib` 而不是某个组件里，理由与 `report-picture.ts` 分成两层是同一条：**判据（认不认、
 *  超没超）在 `report-picture`，这一步只负责「把它跑到」「把那三种不行翻译成人话」**。它认识
 *  Tauri 的对话框与 antd 的提示，所以不进单测（单测钉的是 `imagePickResult` 那一层）。
 */
import { open } from '@tauri-apps/plugin-dialog'
import { message } from 'antd'
import { i18n } from '../i18n'
import { readFileB64 } from './ipc-fs'
import { IMAGE_MIMES, imageLimitLabel, imageMimeOf, imagePickResult, type ImagePickResult } from './report-picture'

/** 选文件框里那行格式过滤。**四种位图逐条列出来**（不是 `image/*`）：列表里能看见「只收这四种」
 *  这件事，比事后弹一句「不支持这种格式」早一步——而 SVG 那种能带脚本的文档本就不在这份名单里
 *  （理由见 `IMAGE_MIMES`）。 */
const EXTENSIONS = IMAGE_MIMES.map((m) => m.slice('image/'.length)).map((x) => (x === 'jpeg' ? 'jpg' : x))

/** MIME → 扩展名（与 `EXTENSIONS` 同一批名字，只是反着查）。 */
const EXT_OF_MIME = new Map(IMAGE_MIMES.map((m, i) => [m, EXTENSIONS[i]!]))

/** **那三种「不行」说成人话**（选文件框与拖 / 粘两处共用一份）。
 *  各写一遍的代价不是多两行，而是同一件事在屏幕上出现两种说法。 */
function 说不行(picked: Exclude<ImagePickResult, { ok: true }>): null {
  const t = i18n.t.bind(i18n)
  message.error(
    picked.reason === 'mime'
      ? t('ai.report.design.image.badType')
      : t('ai.report.design.image.tooLarge', { size: imageLimitLabel(picked.limit) }),
  )
  return null
}

/** 开选文件框，把挑中的那张读成 data URI。**取消 / 读失败 / 认不出 / 太大**一律回 `null`，
 *  且后三种都已经把理由说给用户了（这一层返回的 `null` 与「取消」在调用方是同一个动作：
 *  什么都不做）。 */
export async function pickImageData(): Promise<string | null> {
  const t = i18n.t.bind(i18n)
  const path = await open({
    multiple: false,
    filters: [{ name: t('ai.report.design.image.filter'), extensions: EXTENSIONS }],
  })
  if (!path || typeof path !== 'string') return null
  let b64: string
  try {
    b64 = await readFileB64(path)
  } catch {
    // 读不出来（权限 / 文件被删 / 不是普通文件）：这句话得说出来——静默返回就是「点了没反应」
    message.error(t('ai.report.design.image.readFail'))
    return null
  }
  const picked = imagePickResult(path, b64)
  return picked.ok ? picked.data : 说不行(picked)
}

/** `File` → 那串 base64（`readFileB64` 那一支读的是盘上的路径，这一支读的是浏览器给的 `File`）。 */
function b64OfFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onerror = () => reject(new Error('read'))
    r.onload = () => {
      const s = String(r.result ?? '')
      // `readAsDataURL` 给的是 `data:<mime>;base64,<…>`——判据要的是逗号后面那一段
      resolve(s.slice(s.indexOf(',') + 1))
    }
    r.readAsDataURL(file)
  })
}

/** **拖进来 / 粘进来那一张**（`File`）→ 那串 data URI。判据与选文件那条**逐字相同**
 *  （`imagePickResult`）：拖进来的图与从文件框里挑的图没有理由宽一档或严一档。
 *
 *  **名字那一格**：判据认的是扩展名，而剪贴板来的图常常没有名字（`File.name` 是 `blob` 或空串）。
 *  但 `File.type` 是浏览器给的权威 MIME——按它补一个后缀再喂给**同一个**判据，于是「粘贴的 PNG」
 *  不必另走一条只认 MIME 的路（两条路迟早分家，而症状是「拖进来的能认、粘进来的不能」）。 */
export async function imageFromFile(file: File): Promise<string | null> {
  const t = i18n.t.bind(i18n)
  let b64: string
  try {
    b64 = await b64OfFile(file)
  } catch {
    message.error(t('ai.report.design.image.readFail'))
    return null
  }
  const chosen = imageMimeOf(file.name) ? file.name : `图.${EXT_OF_MIME.get(file.type) ?? ''}`
  const picked = imagePickResult(chosen, b64)
  return picked.ok ? picked.data : 说不行(picked)
}
