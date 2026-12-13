/**
 * 通用授权协议（移植自 SheetPilot）：模型申请执行一个需要用户授权的动作时，
 * 把请求挂起交给界面弹窗；用户选择 allowed-once / rejected / cancelled 后继续。
 *
 * 授权范围与老项目一致：**本次任务内有效**——同一个工具在本次 run 里再次申请时自动放行；
 * 重新发提示词 / 任务结束 / 取消时失效（grants 由 local-agent 每轮新建）。
 */
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled'

export interface ApprovalRequest {
  runId?: string
  /** 要放行的那次调用是哪个工具（如 python / office-com） */
  toolName?: string
  /** 审计用的结构化原因 */
  reason?: string
  /** 模型自己写的展示文案（{ zh, en, … }），界面原样端给用户 */
  displayReason?: Record<string, string>
  /** 用户选完调它。必须回一次，否则那次申请一直挂着。 */
  answer: (outcome: ApprovalOutcome) => void
}
