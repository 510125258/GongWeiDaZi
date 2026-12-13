/**
 * 概况类读数 → 一份 txt（用户口径：「概述类统一生成 txt 文件后走预览」）。
 *
 * **为什么落成文件而不是直接上屏**：右侧那块卡**只放预览**——读数直接铺在那儿，既踩
 * 「预览区不显示非预览内容」，铺出来的还是一屏英文键名（`size` / `bytes_kb` / `has_text`）。
 * 落成 txt 之后它一样能预览、能「另存为」、能进「已生成」，而且**跟着界面语言走**。
 *
 * ⚠️ **标签与措辞全在语言包**（`tools.info.<字段名>`，五种语言同源）；引擎给的是**中性值**
 *    （布尔 / 数字 / 字符串），中文之类一律在这儿拼——起因见 `fileops.image_info` 那条注释
 *    （它原来直接吐 "有" / "未标注"，界面一换语言就漏成中文）。
 */
import type { TFunction } from 'i18next'

/** 「这份文件自己是谁」不进读数：用户手上就拿着它。 */
const SKIP_KEYS = /^(file|file_?name|path|名称|路径)$/i

/** 字段名 → 标签（`tools.info.<字段名>`；缺键退回字段名本身，不至于空着）。 */
const label = (t: TFunction, key: string): string =>
  String(t(`tools.info.${key}`, { defaultValue: key }))

/** 值 → 一行文字。布尔给「有 / 没有」；数组给「N 项」；嵌套对象内联成「甲 乙 · 丙 丁」。 */
function valueOf(t: TFunction, key: string, v: unknown): string {
  // 「没有文本层」这一句自带解释（多半是扫描件），比光一个「没有」有用——
  // ⚠️ 必须排在下面那条布尔分支**前面**，否则永远轮不到它
  if (key === 'has_text' && v === false) {
    return String(t('tools.info.noText', { defaultValue: '没有（多半是扫描件）' }))
  }
  // 布尔：措辞在语言包（`yes` / `no`）——别在引擎里写字面量
  if (typeof v === 'boolean') {
    return String(t(v ? 'tools.info.yes' : 'tools.info.no', { defaultValue: v ? '有' : '没有' }))
  }
  if (Array.isArray(v)) {
    // 页尺寸这种「[[宽, 高], …]」：报第一页的实数，比「N 项」有用得多（单据类各页通常一样）
    const first = v[0]
    if (Array.isArray(first) && first.length === 2 && first.every((x) => typeof x === 'number')) {
      return `${first[0]} × ${first[1]} pt`
    }
    return String(t('tools.info.items', { defaultValue: '%d 项' }).replace('%d', String(v.length)))
  }
  if (v && typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x != null && x !== '')
      .map(([a, b]) => `${label(t, a)} ${String(b)}`)
      .join(' · ')
  }
  return String(v)
}

/** 读数的正文行（标签 / 值），顺序照引擎给的来。 */
export function readoutRows(t: TFunction, r: Record<string, unknown>): [string, string][] {
  const rows: [string, string][] = []
  for (const [k, v] of Object.entries(r)) {
    if (SKIP_KEYS.test(k)) continue
    if (v == null || v === '') {
      // 「分辨率没标注」这件事本身也是读数（真要印刷时就得知道）——别悄悄少一行。
      // 其余空值一律不摆：读数里摆一串「—」不如不摆。
      if (k === 'dpi') rows.push([label(t, k), String(t('tools.info.unset', { defaultValue: '未标注' }))])
      continue
    }
    rows.push([label(t, k), valueOf(t, k, v)])
  }
  return rows
}

/** 一整份 txt：标题（就是这支工具的名字）+ 若干「标签：值」。

 *  ⚠️ 头上一行写工具名而不是文件名：文件名就写在文件本身的名字上（`票据_概况.txt`），
 *     正文再来一遍是重复。 */
export function readoutText(t: TFunction, toolId: string, r: Record<string, unknown>): string {
  const title = String(t(`tools.tool.${toolId}.name`, { defaultValue: toolId }))
  const body = readoutRows(t, r).map(([k, v]) => `${k}：${v}`)
  return [title, ...body].join('\n') + '\n'
}
