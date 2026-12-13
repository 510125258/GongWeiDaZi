/**
 * 关键节点确认协议：本地 Agent 在同一个回合里挂起，等用户选完再继续。
 *
 * 由模型通过 `confirm` 动作发起；界面弹出确认窗（单选/复选/主题画廊），
 * 回答作为 TOOL_RESULT 回给模型。
 */

/** 客户端内建的确认呈现（模型只说"用哪个"，候选由客户端给）。 */
export type ConfirmPreset = 'report-theme'

export interface ConfirmOption {
  /** 用户看到并选择的那一行 */
  label: string
  /** 这个选项意味着什么（一句话，可省略） */
  description?: string
}

/** 用户在确认窗里的回答。 */
export interface ConfirmAnswer {
  picks?: string[]
  instructions?: string
  /** 用户点了取消——也是一次回答，同样留痕 */
  cancelled?: boolean
}

/** 交给界面的一次确认请求（`accept` / `cancel` 必须最终调用，否则那一回合永远停着）。 */
export interface ConfirmRequest {
  runId?: string
  /** 模型给的方案/进度原文（Markdown） */
  text: string
  mode?: 'single' | 'multi'
  options?: ConfirmOption[]
  preset?: ConfirmPreset
  accept: (payload?: { picks?: string[]; instructions?: string }) => void
  cancel: () => void
}

/** 「交给 AI 自主决策」——页脚那颗键塞进 picks 的哨兵值；回给模型前会换成一句话。 */
export const AI_DECIDES = '__ai_decides__'
