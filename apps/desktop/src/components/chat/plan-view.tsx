/** 方案/待执行计划 markdown 渲染（主 AI 面板 + 伴生小窗 共用）：
 *  PlanView 整段 Markdown 一体（**编号步骤** + 其余内容都走同一 ReactMarkdown）。
 */
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { i18n } from '../../i18n'

/** 待办复选框行正则：GFM task list（- [ ] / - [x] / - [X]），缩进 ≤4，捕获组1=列表符号 组2=项内容 */
export const CHECKBOX_LINE_RE = /^(\s*[-*+]\s+)\[[ xX]\](.*)$/

/** AI 回复内容清洗（主面板/伴生窗统一）：去掉代码块、业务说明标记、开头寒暄/复述、✅ 前缀，只留核心内容 */
export function cleanAiContent(content: string): string {
  return content
    .replace(/```[\s\S]*?(?:```|$)/, '')
    // 兼容模型偶发的非标准代码围栏（====python / ----python 同款闭合；围栏后必须有语言词避免误配分隔线）
    .replace(/(?:={3,}|-{3,})[A-Za-z_]\w*[^\n]*\n[\s\S]*?(?:\n(?:={3,}|-{3,})[^\n]*|$)/, '')
    .replace(/<\/?业务说明>/g, '')
    .replace(/【业务说明】/g, '')
    .replace(/^好的，我先给您一个方案。?\s*/g, '')
    .replace(/^好的，?\s*/g, '')
    .replace(/^(我来帮您|我帮您|我来)\s*/g, '')
    .replace(/【方案】/g, '')
    .replace(/【待执行】/g, '')
    // 模型爱加的段落标签（提示词里已禁止，仍会漏出来）：方案说明 / 方案内容 / 执行步骤清单 ——
    // 连同冒号一起剥掉，否则完成气泡会变成「已完成：方案内容：… 执行步骤清单：」这种自说自话的标题串
    .replace(/(?:方案说明|方案内容|执行步骤清单|步骤清单|执行步骤)[：:]\s*/g, '')
    // 主面板 agent 常见冗余：确认寒暄、重复引导句
    .replace(/^(好的，)?(我先向您展示方案并等待确认|我需要先向您展示方案并等待确认|我先向您展示方案|先向您展示方案)[。.]?\s*/g, '')
    .replace(/^✅\s*/, '')
    .trim()
}

/** 统计 markdown 中待办复选框步骤数（执行规划步骤清单，供执行进度封顶/全勾选） */
export function countCheckboxSteps(text: string): number {
  if (!text) return 0
  let n = 0
  for (const line of text.split('\n')) if (CHECKBOX_LINE_RE.test(line)) n += 1
  return n
}

/** 去掉待办步骤清单行，只留方案正文（伴生窗完成气泡用）：主窗完成气泡是一句 markdown 总结、不带步骤清单，
 *  步骤的勾选状态由上面那张方案卡体现——完成气泡里再画一遍未勾选的复选格会和「已完成」自相矛盾。
 *  调用前字符串应已过 cleanAiContent（段落标签那时已被剥掉）。 */
export function stripChecklist(text: string): string {
  if (!text) return ''
  return text
    .split('\n')
    .filter((line) => !CHECKBOX_LINE_RE.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 待执行步骤 → **编号步骤**（用户口径 2026-10-02：「确认弹窗中的步骤不要使用复选框，应该使用步骤数字」）。
 *
 * `- [ ] 甲` → `1. 甲`，frontier 那一步**加粗**（那是"正在做这一步"）。
 *
 * 只换**渲染**：模型与 skill 那边照旧按 GFM 待办清单写（解析那一侧一个字没动）。
 * 那些方框从来就点不动（`disabled`），画出来只会让人以为"是不是要我勾"。
 */
export function withStepNumbers(text: string, frontier?: number): string {
  let n = 0
  return text
    .split('\n')
    .map((line) => {
      const m = line.match(CHECKBOX_LINE_RE)
      if (!m) return line
      const idx = n
      n += 1
      const body = m[2].trim()
      return `${idx + 1}. ${idx === frontier ? `**${body}**` : body}`
    })
    .join('\n')
}

/** 列表行正则：无序（- * +）或有序（1. 1) 1、）列表项，缩进 ≤4 空格（避免误伤深层嵌套）。
 *  排除待办复选框行（- [ ] 步骤）——步骤清单是计划主体不折叠，只折叠长文件列表。 */
const MD_LIST_LINE_RE = /^ {0,4}(?:[-*+]|\d+[.)、])\s+(?!\[[ xX]\])/
/** 列表项超过该数才折叠 */
const MD_LIST_COLLAPSE_AT = 12
/** 折叠后保留的列表项数 */
const MD_LIST_MAX_KEEP = 8

/** Markdown 长列表折叠：连续列表行超过 12 项时保留前 8 项 + 「…共 N 项」。
 *  防止 AI 生成的方案/总结文本把海量产出文件名逐个列出来；代码围栏（```/~~~）内不处理。 */
export function collapseLongLists(text: string): string {
  if (!text) return text
  const lines = text.split('\n')
  const out: string[] = []
  let inFence = false
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      out.push(line)
      i += 1
      continue
    }
    if (!inFence && MD_LIST_LINE_RE.test(line)) {
      let j = i
      while (j < lines.length && MD_LIST_LINE_RE.test(lines[j])) j += 1
      const run = lines.slice(i, j)
      if (run.length > MD_LIST_COLLAPSE_AT) {
        out.push(...run.slice(0, MD_LIST_MAX_KEEP))
        out.push(`*${i18n.t('ai.md.listCollapsed', { count: run.length })}*`)
      } else {
        out.push(...run)
      }
      i = j
      continue
    }
    out.push(line)
    i += 1
  }
  return out.join('\n')
}

/** 确认卡渲染：整段 Markdown 一体（**编号步骤** + 其余内容都走同一 ReactMarkdown）。
 *  `frontier` 是执行到第几步（0 基），当前那一步加粗。
 *
 *  ⚠️ **不再覆盖 `input`**：原先把 GFM 待办清单渲成 ✅ / 空复选框，而那个复选框是 `disabled` 的
 *  ——点不动、却摆出一副"等你勾"的样子。现在步骤在 `withStepNumbers` 里就变成有序列表了。 */
export function PlanView({ text, frontier }: { text: string; frontier?: number }) {
  return (
    <div className="ai-msg-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{collapseLongLists(withStepNumbers(text, frontier))}</ReactMarkdown>
    </div>
  )
}
