/**
 * **预览引擎的报错 → 人话**。
 *
 * 为什么要专门一层：`@silurus/ooxml` 抛的是**给开发者看的**内部错误，直接弹到界面上就是
 * 用户 2026-10-04 截图里那句
 * `NON_CONVERGENCE: paragraph acquisition exceeded the operational miss budget 25000`
 * ——既看不懂、又违反本仓「提示里不出现内部实现名」的口径。
 *
 * 各条的来历（读引擎源码确认过，不是猜）：
 * - `NON_CONVERGENCE`：引擎给"取段落"配的缓存**每个对象只留 2 条**，未命中全局计数，
 *   累计超过 25000 次就抛。**段落多的文档（我们那份报告约 1.2 万段）必然撞上**——
 *   这是引擎的容量限制，不是文档坏了（同一份文件 WPS/Word 打开完全正常）。
 * - `worker layout produced no progress for Nms`：引擎自带的看门狗（worker 长时间没进展）。
 * - `ooxml-resource-limit` / `OoxmlError.code`：引擎的资源策略与容器类错误。
 * - `PREVIEW_TIMEOUT`：**我们自己的**看门狗（见 `OoxmlView`）——超时就拆掉渲染器、
 *   终止 worker，不让它把界面拖住。
 *
 * ⚠️ 匹配一律用小写子串，别锚定完整句子——引擎换版本时措辞会变，
 * 但我们**宁可退回兜底文案，也不要因为匹配不到就把内部原文弹出去**。
 */
import { i18n } from '../i18n'

/** 认得出的引擎错误类型 */
export type PreviewErrorKind =
  | 'too-complex'
  | 'resource-limit'
  | 'timeout'
  | 'not-ooxml'
  | 'legacy-binary'
  | 'encrypted'
  | 'password'
  | 'out-of-memory'
  | 'unknown'

/** 从错误对象/字符串里认出是哪一类（**导出只为单测**）。 */
export function classifyPreviewError(e: unknown): PreviewErrorKind {
  const msg = (e instanceof Error ? e.message : String(e ?? '')).toLowerCase()
  const code = (e as { code?: unknown } | null)?.code
  const codeStr = typeof code === 'string' ? code.toLowerCase() : ''

  if (msg.includes('preview_timeout')) return 'timeout'
  if (msg.includes('non_convergence') || msg.includes('miss budget') || msg.includes('no progress for')) return 'too-complex'
  if (msg.includes('resource-limit') || codeStr.includes('resource-limit') || msg.includes('resource limit')) return 'resource-limit'
  if (msg.includes('out of memory') || msg.includes('oom') || msg.includes('allocation failed')) return 'out-of-memory'
  if (codeStr.includes('not-ooxml') || msg.includes('not a valid ooxml') || msg.includes('not-ooxml')) return 'not-ooxml'
  if (codeStr.includes('legacy-binary') || msg.includes('legacy binary')) return 'legacy-binary'
  if (codeStr.includes('invalid-password') || msg.includes('invalid password')) return 'password'
  if (codeStr.includes('encrypted') || msg.includes('encrypted')) return 'encrypted'
  return 'unknown'
}

/** 取文案，**永远给得出字符串**。
 *
 *  `i18n.t()` 在语言包没拉到（首屏、离线、测试环境）时可能给 `undefined` 或把 key 原样返回——
 *  那时候**宁可给中文兜底**，也绝不能把 `undefined` 印到界面上（那比弹引擎原文还糟）。 */
function tr(key: string, fallback: string): string {
  try {
    const s = i18n.t(key, { defaultValue: fallback })
    return typeof s === 'string' && s && s !== key ? s : fallback
  } catch {
    return fallback
  }
}

/** 「这份太大」那句。**预检也要用**（`ooxml-size-guard` 在送去渲染之前就拦下来），
 *  所以单独导出——两处各写一遍迟早措辞不一致。 */
export function previewTooComplexText(): string {
  return tr('ooxml.tooComplex', '这份文档内容太多，页面里的预览处理不了。可以用 WPS / Word 打开，或先导出成 PDF 再预览。')
}

/** 给用户看的那句话（**只说人话 + 他能做什么**，不出现引擎名/错误码/预算数字）。 */
export function previewErrorText(e: unknown): string {
  switch (classifyPreviewError(e)) {
    case 'too-complex':
      return previewTooComplexText()
    case 'resource-limit':
      return tr('ooxml.tooLarge', '这份文档超出了页面预览能处理的大小。可以用 WPS / Word 打开，或先导出成 PDF 再预览。')
    case 'timeout':
      return tr('ooxml.timeout', '预览这份文档花的时间太长了，已经停下。可以用 WPS / Word 打开，或先导出成 PDF 再预览。')
    case 'out-of-memory':
      return tr('ooxml.oom', '预览这份文档时内存不够。关掉几个预览标签再试，或直接用 WPS / Word 打开。')
    case 'not-ooxml':
      return tr('ooxml.notOoxml', '这个文件不是有效的 Office 文档（后缀与实际内容不符）。')
    case 'legacy-binary':
      return tr('ooxml.legacyBinary', '这是旧版二进制格式，预览前需要先转换一次。')
    case 'encrypted':
      return tr('ooxml.encrypted', '这份文档加了密，预览需要口令。')
    case 'password':
      return tr('ooxml.badPassword', '口令不对，打不开这份文档。')
    default:
      return tr('ooxml.openFailed', '这份文件打不开')
  }
}