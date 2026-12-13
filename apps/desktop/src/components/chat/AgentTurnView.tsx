/**
 * **一轮 Agent 会话在界面上的样子**——主面板与伴随小窗**共用这一份**。
 *
 * 为什么要有它（用户口径 2026-10-02：「伴随小窗的对话要完全和主面板一致，一定要完全对齐」）：
 * 两个入口原来是各画各的——主面板留着过程区（工具步 + 助手文本 + 流式草稿），
 * 伴随窗跑完只剩一句总结；状态行、截断提示的位置也各写了一遍。
 * **分叉就是重蹈「一个入口一个编辑器」那次的覆辙**（2026-09-17），所以这一层只认三样输入：
 *
 *   - `state`：**活着那一轮**的事件流（内存态，刷新就没）；
 *   - `summary`：**落库的最终答复**（刷新/切回来只有它）；
 *   - `running` / `truncated` / `pendingConfirm`：落库那一轮的状态位。
 *
 * ⚠️ 三个状态位的用法要一致，别的入口别再自己判一遍：
 *   - 有 `state` 就画过程区，没有才退回 `summary`——**同一件事不画两遍**；
 *   - `running && !pendingConfirm` 才出「智能处理中…」（等确认时那颗按钮在弹窗里，
 *     再挂一条"处理中"会让人以为它自己在往下跑）；
 *   - `truncated` 出「这次没做完」+ 接着做（`onContinue` 由调用方给，组件不发命令）。
 *
 *   - `choices`：用户在这一轮的关键节点上做过的选择（勾选/自己加的项/补充/取消）。
 *     **画在气泡里面、自成一块**（用户口径 2026-10-02：「要回显到 AI 会话的气泡里面，
 *     要有连续性，不能单独起一个气泡，样式在气泡里面要单独成块」）。
 *     原先是作为一条**独立的用户消息**追加的——那会把一轮对话切成两段，用户看不出
 *     "这是在同一轮里做的决定"。
 *
 * 组件**不碰 Tauri、不碰 run、不碰工具实现**：取消/接着做都是回调，谁用谁给。
 */
import type { CSSProperties, ReactNode } from 'react'
import { Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import { AiInterruptedNotice, AiMarkdown, AiStatusLine, AiTruncatedNotice } from './ai-message'
import { AgentProcessArea, isProcessAreaEmpty } from './AgentProcessArea'
import { ChoiceBlocks } from './choice-block'
import type { RunChoice } from '@gongweidazi/shared'
import type { AgentSessionState } from '../../lib/agent-session'
import { classifyUpstreamError } from '../../lib/upstream-error'

export function AgentTurnView({
  state,
  summary,
  running = false,
  truncated = false,
  interrupted = false,
  interruptedError,
  pendingConfirm = false,
  onContinue,
  choices,
  style,
  footer,
}: {
  /** 活着那一轮的事件流（内存态）。没有就退回 `summary` */
  state?: AgentSessionState | null
  /** 落库的最终答复（模型写的 markdown，我们不加一个字） */
  summary?: string
  /** 落库状态：还在跑 */
  running?: boolean
  /** 本轮被截断（`run.turnEnd === 'max-tokens'` / 事件流的 `turnEnd`） */
  truncated?: boolean
  /** 这一轮**被上游打断**（`run.turnEnd === 'error'`）——另一种「没做完」，同样要说出来 */
  interrupted?: boolean
  /** 打断时上游的**原话**（方案 §3.7）。有它才认得出是"Key 不对"还是"超上限"；
   *  认不出就落回那句通用的「这次没跑完」。 */
  interruptedError?: string
  /** 还挂在桥上等用户确认 → 不出「智能处理中…」 */
  pendingConfirm?: boolean
  /** 截断后「接着做」（不给就不出那颗按钮，只留提示） */
  onContinue?: () => void
  /** 用户在这一轮里做过的选择（按先后）——**气泡内自成一块**，不是另起一条消息 */
  choices?: RunChoice[]
  style?: CSSProperties
  /** 该入口独有的东西（主面板的产出列表、分享等）。**这层不解释它**，原样摆在最后 */
  footer?: ReactNode
}) {
  const { t } = useTranslation()
  const text = (summary ?? '').trim()
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, ...style }}>
      {/* 有事件流 → 过程区，**选择按 step 插进信息流**（用户口径：放到信息流中，不要固定在底部）；
          没有事件流（刷新后只剩落库的总结）→ 总结 + 选择块兜底排在它下面。
          ⚠️ 两条路都画选择，但**只在一条路上画**：别在过程区之外再补一块。 */}
      {state && !isProcessAreaEmpty(state, choices) ? (
        <AgentProcessArea state={state} choices={choices} />
      ) : text ? (
        <>
          <AiMarkdown text={text} />
          {choices?.length ? <ChoiceBlocks choices={choices} /> : null}
        </>
      ) : null}
      {running && !pendingConfirm && <AiStatusLine text={t('ai.run.agentRunning', { defaultValue: '智能处理中…' })} />}
      {truncated && <AiTruncatedNotice onContinue={onContinue} />}
      {interrupted && <AiInterruptedNotice onRetry={onContinue} code={classifyUpstreamError(interruptedError)} />}
      {footer}
      {/* 兜底：什么都没有时给一句，免得气泡是空的（用户会以为坏了） */}
      {!state && !text && !running && !truncated && !interrupted && (
        <Typography.Text type="secondary" style={{ fontSize: 13 }}>
          {t('ai.run.emptyTurn', { defaultValue: '这一轮没有留下内容。' })}
        </Typography.Text>
      )}
    </div>
  )
}
