/**
 * **通用授权弹窗**——主面板与伴随小窗共用（移植自 SheetPilot 的 DshApprovalModal）。
 *
 * 它不认识"这是哪一类处理"：谁要授权、为什么要，全由模型自己在 `displayReason` 里说，
 * 这里原样端给用户。允许 = 本次任务内有效；用户重新发提示词 / 任务结束 / 取消时失效。
 */
import { useEffect, useState } from 'react'
import { Button, Modal, Space, Typography } from 'antd'
import { CheckCircleFilled, StopFilled } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import type { ApprovalOutcome, ApprovalRequest } from '../../lib/approval'

function pickReason(display: Record<string, string> | undefined, lang: string): string {
  if (!display) return ''
  const exact = display[lang] ?? display[lang.split('-')[0] ?? '']
  return (exact ?? display.en ?? Object.values(display)[0] ?? '').trim()
}

function ChoiceCard({
  active,
  tone,
  icon,
  title,
  note,
  onClick,
}: {
  active: boolean
  tone: 'allow' | 'deny'
  icon: React.ReactNode
  title: string
  note: string
  onClick: () => void
}) {
  const accent = tone === 'allow' ? '#52c41a' : '#ff4d4f'
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        flex: 1,
        textAlign: 'left',
        padding: '10px 12px',
        borderRadius: 10,
        cursor: 'pointer',
        background: active ? (tone === 'allow' ? '#f6ffed' : '#fff1f0') : '#fafafa',
        border: `1px solid ${active ? accent : '#f0f0f0'}`,
        boxShadow: active ? `0 0 0 2px ${tone === 'allow' ? '#d9f7be' : '#ffccc7'}` : 'none',
        transition: 'all .15s',
      }}
    >
      <Space direction="vertical" size={2} style={{ width: '100%' }}>
        <Space size={6}>
          <span style={{ color: accent, fontSize: 14 }}>{icon}</span>
          <span style={{ fontWeight: 600 }}>{title}</span>
        </Space>
        <span style={{ color: '#8c8c8c', fontSize: 12 }}>{note}</span>
      </Space>
    </button>
  )
}

export function ApprovalModal({ req, onDone }: { req: ApprovalRequest | null; onDone: () => void }) {
  const { t, i18n } = useTranslation()
  const [choice, setChoice] = useState<ApprovalOutcome | null>(null)

  // 换一次请求就清一次选择：否则上一次的"允许"会带进下一次
  const key = `${req?.runId ?? ''}|${req?.toolName ?? ''}`
  useEffect(() => setChoice(null), [key])

  if (!req) return null

  const reason = pickReason(req.displayReason, i18n.language)

  const submit = () => {
    if (!choice) return
    req.answer(choice)
    onDone()
  }

  return (
    <Modal
      open
      title={t('dsh.approval.title', { defaultValue: '需要你的授权' })}
      width="min(580px, calc(100vw - 24px))"
      centered
      maskClosable={false}
      closable={false}
      footer={[
        <Button
          key="cancel"
          onClick={() => {
            req.answer('cancelled')
            onDone()
          }}
        >
          {t('dsh.approval.cancel', { defaultValue: '先不做' })}
        </Button>,
        <Button key="ok" type="primary" disabled={!choice} onClick={submit}>
          {t('dsh.approval.confirm', { defaultValue: '确认' })}
        </Button>,
      ]}
    >
      <Space direction="vertical" size={12} style={{ width: '100%' }}>
        <Typography.Paragraph style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>
          {reason || t('dsh.approval.noReason', { defaultValue: '助手申请执行一个需要你授权的动作。' })}
        </Typography.Paragraph>

        <div style={{ display: 'flex', gap: 10 }}>
          <ChoiceCard
            active={choice === 'allowed-once'}
            tone="allow"
            icon={<CheckCircleFilled />}
            title={t('dsh.approval.allow', { defaultValue: '允许' })}
            note={t('dsh.approval.allowNote', { defaultValue: '本次任务内有效' })}
            onClick={() => setChoice('allowed-once')}
          />
          <ChoiceCard
            active={choice === 'rejected'}
            tone="deny"
            icon={<StopFilled />}
            title={t('dsh.approval.reject', { defaultValue: '不允许' })}
            note={t('dsh.approval.rejectNote', { defaultValue: '这一步不做' })}
            onClick={() => setChoice('rejected')}
          />
        </div>

        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('dsh.approval.scope', {
            defaultValue:
              '授权的范围：有效到本次任务结束——你重新发提示词、任务结束或取消时自动失效，关闭应用也不留。',
          })}
        </Typography.Text>
      </Space>
    </Modal>
  )
}
