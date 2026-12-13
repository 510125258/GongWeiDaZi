/** 共享对话面板：主 AI 面板 + 伴生小窗 共用的纯展示消息列表。
 *
 *  本组件是「零业务逻辑」的展示层——不理解 RunRecord / ChatMessage / CompanionMsg /
 *  phase 等任何领域概念，只把归一化的 `ChatItem` 翻译成视觉。每个面板各自把消息
 *  映射成 ChatItem（执行逻辑留在各自面板的 mapper 里），共享组件不做任何
 *  「该显示什么 / 按钮点了干什么」的决策。
 */
import type { ReactNode } from 'react'
import { Button, Tag } from 'antd'
import { CopyOutlined, RedoOutlined, RobotOutlined, UserOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { PlanView } from './plan-view'
import { LogoLoading } from '../ui/LogoLoading'

/** 结果状态（仅作标签透传，不读取任何 run 状态） */
export type ChatResultStatus = 'done' | 'failed' | 'cancelled' | 'paused'

/** 用户消息项 */
export interface ChatUserItem {
  key: string
  role: 'user'
  /** 气泡文本 */
  text: string
  /** 复制 / 重新发送 操作条 */
  copyDisabled?: boolean
  resendDisabled?: boolean
  resendLoading?: boolean
  onCopy?: () => void
  onResend?: () => void
}

/** 助手消息项 */
export interface ChatAssistantItem {
  key: string
  role: 'assistant'
  /** 容器样式：card=白卡(带头部行)；bubble=浅蓝气泡(无头部)；plain=无容器。缺省不渲染容器 */
  frame?: 'card' | 'bubble' | 'plain'
  /** card 头部标题（mapper 显式传，如「业务目标」「处理结果」） */
  cardTitle?: ReactNode
  /** card 头部右侧（产出计数 / 查看全部 等） */
  cardRight?: ReactNode
  /** 容器主体一：PlanView markdown 文本 */
  planText?: string
  /** PlanView 执行进度（待办复选框勾选到第几步） */
  planFrontier?: number
  /** 容器主体二：自定义富内容（结构化方案卡 / 结果卡 / agent 摘要 / 媒体进度 / 配额告警） */
  body?: ReactNode
  /** 容器外状态行 */
  statusLoading?: boolean
  statusIcon?: ReactNode
  statusText?: ReactNode
  /** 结果标签（只在 card 帧头部渲染）+ 失败详情 */
  resultStatus?: ChatResultStatus
  resultDetail?: string
  /** 容器外独立块（脚本运行状态 / 已取消 / 产出文件卡 / 配额告警） */
  trailing?: ReactNode
  /** 底部操作条（小字按钮组，各面板 mapper 传入流程按钮） */
  actions?: ReactNode
}

export type ChatItem = ChatUserItem | ChatAssistantItem

interface ChatMessageListProps {
  items: ChatItem[]
  /** 整体 loading（显示 loadingContent 或居中 logo 加载环） */
  loading?: boolean
  loadingContent?: ReactNode
  /** 空态（无消息时显示） */
  empty?: ReactNode
  /** 底部锚点（滚动到底） */
  bottomSlot?: ReactNode
}

/** 结果状态 → antd Tag 颜色 + 文案 */
const RESULT_TAG: Record<ChatResultStatus, { color: string; labelKey: string }> = {
  done: { color: 'green', labelKey: 'ai.status.done' },
  failed: { color: 'red', labelKey: 'ai.status.failed' },
  cancelled: { color: 'default', labelKey: 'ai.status.cancelled' },
  paused: { color: 'orange', labelKey: 'ai.status.paused' },
}

function AssistantBody({ item }: { item: ChatAssistantItem }) {
  const body: ReactNode[] = []
  if (item.planText) body.push(<PlanView key="plan" text={item.planText} frontier={item.planFrontier} />)
  if (item.body) body.push(<div key="body">{item.body}</div>)
  return <>{body}</>
}

export function ChatMessageList({ items, loading = false, loadingContent, empty, bottomSlot }: ChatMessageListProps) {
  const { t } = useTranslation()
  return (
    <>
      {loading ? (
        <div className="chat-loading">{loadingContent ?? <LogoLoading />}</div>
      ) : items.length === 0 ? (
        empty
      ) : null}
      {items.map((item) =>
        item.role === 'user' ? (
          <div key={item.key} className="chat-row chat-row-user">
            <div className="chat-user-col">
              <div className="chat-user-bubble">{item.text}</div>
              {item.text && (
                <div className="chat-user-actions">
                  <Button
                    size="small"
                    type="text"
                    icon={<CopyOutlined />}
                    disabled={item.copyDisabled}
                    onClick={item.onCopy}
                    style={{ fontSize: 12, color: '#86909c' }}
                  >
                    {t('ai.copy.copy')}
                  </Button>
                  <Button
                    size="small"
                    type="text"
                    icon={<RedoOutlined />}
                    disabled={item.resendDisabled}
                    loading={item.resendLoading}
                    onClick={item.onResend}
                    style={{ fontSize: 12, color: '#86909c' }}
                  >
                    {t('ai.send.resend')}
                  </Button>
                </div>
              )}
            </div>
            <div className="chat-avatar">
              <UserOutlined />
            </div>
          </div>
        ) : (
          <div key={item.key} className="chat-row">
            <div className="chat-avatar">
              <RobotOutlined />
            </div>
            <div className="chat-ai-col">
              {item.frame === 'card' && (
                <div className="chat-card">
                  {(item.cardTitle != null || item.cardRight != null || item.resultStatus != null) && (
                    <div className="chat-card-header">
                      <div className="chat-card-title">
                        {item.cardTitle != null && <span style={{ fontSize: 14, fontWeight: 600 }}>{item.cardTitle}</span>}
                        {item.resultStatus && (
                          <Tag color={RESULT_TAG[item.resultStatus].color} style={{ margin: 0 }}>
                            {t(RESULT_TAG[item.resultStatus].labelKey)}
                          </Tag>
                        )}
                      </div>
                      {item.cardRight != null && <div className="chat-card-right">{item.cardRight}</div>}
                    </div>
                  )}
                  <AssistantBody item={item} />
                </div>
              )}
              {item.frame === 'bubble' && (
                <div className="chat-bubble">
                  <AssistantBody item={item} />
                </div>
              )}
              {item.frame === 'plain' && <AssistantBody item={item} />}
              {(item.statusLoading || item.statusIcon != null || item.statusText != null) && (
                <div className="chat-status">
                  {item.statusLoading && <LogoLoading size="tiny" variant="inline" />}
                  {item.statusIcon}
                  {item.statusText}
                </div>
              )}
              {item.resultDetail != null && <div className="chat-detail">{item.resultDetail}</div>}
              {item.trailing}
              {item.actions && <div className="chat-actions">{item.actions}</div>}
            </div>
          </div>
        ),
      )}
      {bottomSlot}
    </>
  )
}
