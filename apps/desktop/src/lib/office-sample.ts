/**
 * 把 sidecar 读回来的**文档 / 演示**样本摊成给模型看的 Markdown（表格那份在 `workbook-sample.ts`）。
 *
 * 为什么单独一份而不是塞进 `workbook-sample.ts`：那一份的口径是"表头 + 数据行 + 列名截断"，
 * 与文档的"段落 + 样式"、演示的"页 + 文字"没有一处共用。硬凑成一个函数只会让三族的分支互相绊。
 *
 * ⚠️ **每条都要带真实序号**（段落的 `index`、页的 `index`）：模型下一步是写
 * `doc.Paragraphs(i)` / `prs.Slides(i)`，序号错了它就改到别的地方去——而且是静默改错。
 * 空段落被 sidecar 跳过了，所以**列表位置 ≠ 对象模型里的序号**，这一点必须显式给出来。
 */
import type { DeckSnapshot, DocSnapshot } from './office-client'

/** 一行摘要：`共 N 段 / M 张表` 这类，给模型一个规模感（要不要再取多些）。 */
const countText = (n: number, unit: string): string => `${n} ${unit}`

/** 文档样本 → Markdown：`[序号] 样式名 | 正文`，后接表格规模与左上角样本。 */
export function formatDocSample(
  snap: DocSnapshot,
  opts: { maxParagraphs?: number; focusStyles?: string[] } = {},
): string {
  const paras = snap.paragraphs ?? []
  const want = opts.focusStyles?.length
    ? paras.filter((p) => opts.focusStyles!.some((s) => p.style.includes(s)))
    : paras
  const head = `文档「${snap.name ?? ''}」：共 ${countText(snap.paragraphCount, '段')}，${countText(
    (snap.tables ?? []).length,
    '张表',
  )}`
  const lines: string[] = [head]
  if (snap.truncated) {
    lines.push(
      `（下面只列了前 ${paras.length} 个**非空**段落；要把 maxRows 调大再看，或按你看到的位置直接改）`,
    )
  }
  if (want.length) {
    lines.push('')
    for (const p of want) {
      // 样式名单独一列：模型靠它判断哪几段是标题（读出来的是用户在界面上看到的那个名字）
      lines.push(`[${p.index}]${p.style ? ` ${p.style}` : ''} | ${p.text.replace(/\n/g, ' ⏎ ')}`)
    }
  } else {
    lines.push('（这篇文档里没有段落文字）')
  }
  for (const t of snap.tables ?? []) {
    lines.push('', `表格 ${t.index}：${t.rows} 行 × ${t.cols} 列（下面只给了左上角样本）`)
    for (const row of t.sample ?? []) {
      lines.push(`| ${row.map((c) => String(c).replace(/\n/g, ' ')).join(' | ')} |`)
    }
  }
  return lines.join('\n')
}

/** 演示样本 → Markdown：逐页列出文字串（页号是 `Slides(i)` 的真实序号）。 */
export function formatDeckSample(snap: DeckSnapshot): string {
  const slides = snap.slides ?? []
  const lines: string[] = [`演示稿「${snap.name ?? ''}」：共 ${countText(snap.slideCount, '页')}`]
  if (snap.truncated) lines.push(`（下面只列了前 ${slides.length} 页；要把 maxRows 调大再看）`)
  for (const s of slides) {
    lines.push('', `第 ${s.index} 页：`)
    if (!s.texts?.length) {
      lines.push('  （这一页没有文字——可能是图片/图表）')
      continue
    }
    for (const t of s.texts) lines.push(`  - ${t.replace(/\n/g, ' ⏎ ')}`)
  }
  return lines.join('\n')
}
