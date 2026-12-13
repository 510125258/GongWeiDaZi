/** AI 消息视觉原子（主 AI 面板 + 伴生小窗共用）：运行中状态行 / 总结正文 / 已取消气泡 / 失败 Alert。
 *
 *  两边必须走同一份 JSX——主窗与伴随窗是两套独立实现，样式和文案各写一遍必然漂移
 *  （曾出现：同一句「处理已取消」一个用 Typography 一个用 span、失败按钮一个走 antd
 *  action 槽一个排在说明下方）。凡两窗都有的状态，一律从这里取。
 */
import type { ReactNode } from 'react'
import { Alert, Button, Typography } from 'antd'
import { StopOutlined } from '@ant-design/icons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useTranslation } from 'react-i18next'
import { collapseLongLists, cleanAiContent } from './plan-view'
import { LogoLoading } from '../ui/LogoLoading'

/** 运行中状态行：气泡内的 logo 加载环 + 次级文案（主面板 agent/媒体、伴随窗执行中共用） */
export function AiStatusLine({ text, loading = true }: { text: ReactNode; loading?: boolean }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '2px 0' }}>
      {loading && <LogoLoading size="tiny" variant="inline" />}
      <Typography.Text type="secondary" style={{ fontSize: 13 }}>
        {text}
      </Typography.Text>
    </div>
  )
}

/** AI 总结正文：Markdown 渲染（white-space 归一化，修复气泡 pre-wrap 导致的稀松双倍行距）。
 *  clean 缺省对文本做一次 cleanAiContent（剥代码块/标记/寒暄）；已清洗过的正文（如伴随窗完成气泡自带脚本输出）传 false。 */
export function AiMarkdown({ text, clean = true }: { text: string; clean?: boolean }) {
  return (
    <div className="ai-msg-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{collapseLongLists(clean ? cleanAiContent(text) : text)}</ReactMarkdown>
    </div>
  )
}

/** 已取消：紧凑灰底小气泡（StopOutlined + 处理已取消），独立于主气泡渲染 */
export function AiCancelledBubble() {
  const { t } = useTranslation()
  return (
    <div style={{ display: 'inline-flex', background: '#eef2f8', borderRadius: '12px 12px 12px 4px', padding: '6px 12px', boxShadow: '0 1px 2px rgba(0,0,0,0.04)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <StopOutlined style={{ fontSize: 13, color: '#86909c', flexShrink: 0 }} />
        <Typography.Text type="secondary" style={{ fontSize: 13, whiteSpace: 'nowrap', lineHeight: 1.4 }}>
          {t('ai.run.cancelled')}
        </Typography.Text>
      </div>
    </div>
  )
}

/** 失败：Alert（标题 + 说明 + 可选提示行 + 可选动作按钮）。
 *  按钮排在说明**下方**，不放进 antd Alert 的 action 槽：action 是同一行的 flex 兄弟，按钮 nowrap 压不动，
 *  而 .ant-alert-content 是 flex:1 / min-width:0——面板一窄（伴随窗尤其）按钮就把标题和说明挤成一条竖排细条。
 *  竖排 + flex-wrap 后多窄都能读。
 *  `type` 缺省 `error`（红）；**「本轮被截断」那种不是失败、只是没做完**，用 `warning`（琥珀）。 */
export function AiErrorAlert({
  type = 'error',
  title,
  description,
  hint,
  action,
}: {
  type?: 'error' | 'warning'
  title: ReactNode
  description: ReactNode
  hint?: ReactNode
  action?: ReactNode
}) {
  return (
    <div style={{ maxWidth: '100%', borderRadius: '12px 12px 12px 4px', boxShadow: '0 1px 2px rgba(0,0,0,0.04)' }}>
      <Alert
        type={type}
        showIcon
        message={title}
        description={
          <>
            <div>{description}</div>
            {hint != null && <div style={{ marginTop: 4 }}>{hint}</div>}
            {action != null && <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>{action}</div>}
          </>
        }
      />
    </div>
  )
}

/** 「接着做」点下去**替用户说的那句话**（主窗与伴随窗共用同一句）。
 *
 *  为什么让用户"说"这句话而不是发一个空 prompt：一轮必须有一句人话，
 *  而这句也会**显示在对话里**——它得读起来像用户自己说的，同时把"上次被截断了"告诉模型
 *  （不说的话，模型看到上下文里一段半截话，很可能从头再来一遍）。
 *  ⚠️ **不出现产品内部的技术词**（提示中不出现内部技术栈名称）——
 *  界面上任何一处都只该讲用户看得懂的事。
 *  ⚠️ 两个入口各写一份必然漂移，所以从**这里** export，别在调用点内联字符串。 */
export const TRUNCATED_PROMPT_KEY = 'agent.truncated.prompt'
export const TRUNCATED_PROMPT_DEFAULT =
  '接着做（上次的回答好像写到一半就被截断了，从断掉的地方继续，已经做好的别重做）'

/** **本轮被截断了**（模型单步输出被 max-tokens 截断）——两个入口共用这一份。
 *
 *  为什么必须说出来：模型**单步输出打满上限**被截断时，一步被截断就结束整轮，
 *  于是可能出现"它刚说『现在开始生成』就没了下文"，而 run 照样落 `done`。
 *  用户的原话是「**怎么自己停了**」——不提示的话，这一轮在界面上就是"话说了一半、然后什么都没有"。
 *
 *  ⚠️ 措辞的边界：**说"截断"，别说"失败"**。这一轮确实干了活（工具调用、已写好的内容都在），
 *  只是没干完；说成失败会让人以为前面的东西白做了。
 *  已经写好的内容都保留着，接着说一句就能续——`onContinue` 由**调用方**给（组件不发命令，
 *  与 `AgentProcessArea` 同一条纪律）；调用方没有"接着做"的口子时就只提示、不给按钮。 */
/** **这一轮被打断了**（`turn/end` 的 `reason.kind === 'error'`：上游 5xx / 协议错）。
 *
 *  与「这次没做完」（输出打满）是**同一族**：都不是正常收工，而 run 照样会落 `done`
 *  —— 不提示的话，用户看到的就是「话说了一半、然后没了」（2026-10-02 真机：上游 500 静默收场）。
 *  措辞只讲用户能懂的：不是你的错、也不是它做完了，可以再来一次。 */
export function AiInterruptedNotice({ onRetry, code }: { onRetry?: () => void; code?: string | null }) {
  const { t } = useTranslation()
  // **认得出是哪一类上游错** → 换标题/正文；纯本地产品没有续费/充值出路。
  if (code) {
    return (
      <AiErrorAlert
        type="warning"
        title={t(`ai.err.${code}`, { defaultValue: t('agent.interrupted.title', { defaultValue: '这次没跑完' }) })}
        description={t(`ai.err.${code}.desc`, {
          defaultValue: t('agent.interrupted.upstreamBody', {
            defaultValue: '稍后再试一次；已经做好的部分都还在。',
          }),
        })}
        action={
          onRetry && (
            <Button size="small" onClick={onRetry}>
              {t('agent.interrupted.retry', { defaultValue: '再来一次' })}
            </Button>
          )
        }
      />
    )
  }
  return (
    <AiErrorAlert
      type="warning"
      title={t('agent.interrupted.title', { defaultValue: '这次没跑完' })}
      description={t('agent.interrupted.body', {
        defaultValue: '服务中途出了点问题，这一轮就停在这里了。已经做好的部分都还在，可以再来一次。',
      })}
      action={
        onRetry && (
          <Button size="small" type="primary" onClick={onRetry}>
            {t('agent.interrupted.retry', { defaultValue: '再来一次' })}
          </Button>
        )
      }
    />
  )
}

export function AiTruncatedNotice({
  onContinue,
  busy,
}: {
  onContinue?: () => void
  busy?: boolean
}) {
  const { t } = useTranslation()
  return (
    <AiErrorAlert
      type="warning"
      title={t('agent.truncated.title', { defaultValue: '这次没做完' })}
      description={t('agent.truncated.body', {
        defaultValue: '助手的回答写得过长，到了上限就被截断了，所以停在这里。已经做好的部分都还在，让它接着做就行。',
      })}
      action={
        onContinue && (
          <Button size="small" type="primary" loading={busy} onClick={onContinue}>
            {t('agent.truncated.continue', { defaultValue: '接着做' })}
          </Button>
        )
      }
    />
  )
}
