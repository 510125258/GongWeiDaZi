/**
 * 关键节点确认弹窗（单选 / 复选 / 报表主题画廊）。
 *
 * - 不给 `options` → 只是"看懂了就往下做"（一颗「开始执行」）；
 * - `mode: 'single' | 'multi'` + `options` → 单选 / 复选；
 * - `preset: 'report-theme'` → 内置主题画廊（候选由界面给，不走 options）。
 *
 * 回答交给 `req.accept` / `req.cancel`；调用方负责把回答回显到会话里并关闭弹窗。
 */
import { useEffect, useMemo, useState } from 'react'
import { Button, Checkbox, Input, Modal, Radio, Space, Tag, Typography } from 'antd'
import { PlusOutlined, RobotOutlined, StopOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { THEME_AUTO_LABEL } from '@gongweidazi/shared'
import { AI_DECIDES, type ConfirmAnswer, type ConfirmRequest } from '../../lib/confirm'
import { PlanView } from './plan-view'
import { ThemeGallery } from './theme-gallery'

/** 弹窗宽度与内容区高度都跟着视口收：小窗里自动缩，避免多层滚动条。 */
const CONFIRM_MODAL_WIDTH = 'min(640px, calc(100vw - 24px))'
const CONFIRM_SCROLL_MAX_H = '52vh'

export function ConfirmModal({
  req,
  onDone,
  onAnswered,
  onCancelRun,
}: {
  req: ConfirmRequest | null
  /** 用户回答完了（勾选/补充/取消都会走这里）——调用方负责回显并把 req 清掉。 */
  onAnswered?: (a: ConfirmAnswer) => void
  /** 弹窗处理完了（选完 / 取消）。调用方负责把自己的 confirmReq 清掉。 */
  onDone: () => void
  /** 真把这一轮终止掉（页脚「取消」）。 */
  onCancelRun: () => void
}) {
  const { t } = useTranslation()
  const isThemeGallery = req?.preset === 'report-theme'
  const [picks, setPicks] = useState<string[]>([])
  const [note, setNote] = useState('')
  const [added, setAdded] = useState<string[]>([])
  const [draft, setDraft] = useState('')

  // 换一次确认就清一次草稿（否则上一次的勾选会带进下一轮）
  const key = `${req?.runId ?? ''}|${req?.text ?? ''}`
  useEffect(() => {
    setPicks(req?.preset === 'report-theme' ? [THEME_AUTO_LABEL] : [])
    setNote('')
    setAdded([])
    setDraft('')
  }, [key, req?.preset])

  const options = useMemo(() => req?.options ?? [], [req])
  const multi = req?.mode === 'multi'
  const allLabels = useMemo(() => [...options.map((o) => o.label), ...added], [options, added])

  if (!req) return null

  const blocked = (options.length > 0 || isThemeGallery) && picks.length === 0 && !note.trim()
  const canDelegate = options.length > 0 && !isThemeGallery

  const addOption = () => {
    const v = draft.trim()
    if (!v) return
    if (!allLabels.includes(v)) {
      setAdded((a) => [...a, v])
      setPicks((p) => [...p, v])
    }
    setDraft('')
  }

  const removeOption = (label: string) => {
    setAdded((a) => a.filter((x) => x !== label))
    setPicks((p) => p.filter((x) => x !== label))
  }

  const submit = (delegate = false) => {
    const all = delegate ? [...picks, AI_DECIDES] : picks
    const answer: ConfirmAnswer = {
      ...(all.length ? { picks: all } : {}),
      ...(note.trim() ? { instructions: note.trim() } : {}),
    }
    req.accept(answer)
    onAnswered?.(answer)
    onDone()
  }

  /** 取消＝终止整轮：先结掉桥上这次确认，再真终止。 */
  const doCancel = () => {
    req.cancel()
    onAnswered?.({ cancelled: true })
    onCancelRun()
    onDone()
  }

  return (
    <Modal
      open
      title={t('dsh.confirm.title', { defaultValue: '需要你确认' })}
      width={CONFIRM_MODAL_WIDTH}
      centered
      maskClosable={false}
      closable={false}
      keyboard={false}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Button danger icon={<StopOutlined />} onClick={doCancel}>
            {t('dsh.confirm.cancel', { defaultValue: '取消' })}
          </Button>
          <span style={{ flex: 1 }} />
          {canDelegate && (
            <Button type="dashed" icon={<RobotOutlined />} onClick={() => submit(true)}>
              {t('dsh.confirm.aiDecides', { defaultValue: '交给 AI 自主决策' })}
            </Button>
          )}
          <Button type="primary" disabled={blocked} onClick={() => submit()}>
            {options.length || isThemeGallery
              ? t('dsh.confirm.submitPick', { defaultValue: '按选择继续' })
              : t('dsh.confirm.submitStart', { defaultValue: '开始执行' })}
          </Button>
        </div>
      }
    >
      <div style={{ maxHeight: CONFIRM_SCROLL_MAX_H, overflowY: 'auto', paddingRight: 4, marginBottom: 12 }}>
        <PlanView text={req.text} />

        {isThemeGallery && (
          <div style={{ marginTop: 8 }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('dsh.confirm.hintTheme', { defaultValue: '挑一套主题（不挑就让 AI 自己定）' })}
            </Typography.Text>
            <div style={{ marginTop: 6 }}>
              <ThemeGallery value={picks[0]} onChange={(label) => setPicks([label])} />
            </div>
          </div>
        )}

        {!isThemeGallery && options.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {multi
                ? t('dsh.confirm.hintMulti', { defaultValue: '可多选（不够就自己加一项）' })
                : t('dsh.confirm.hintSingle', { defaultValue: '选一个' })}
            </Typography.Text>
            <div style={{ marginTop: 6 }}>
              {multi ? (
                <Checkbox.Group value={picks} onChange={(v) => setPicks(v as string[])} style={{ display: 'block' }}>
                  <Space direction="vertical" size={4}>
                    {options.map((o) => (
                      <Checkbox key={o.label} value={o.label}>
                        {o.label}
                        {o.description && (
                          <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 6 }}>
                            {o.description}
                          </Typography.Text>
                        )}
                      </Checkbox>
                    ))}
                    {added.map((label) => (
                      <Checkbox key={`add:${label}`} value={label}>
                        {label}
                        <Typography.Text
                          type="secondary"
                          style={{ fontSize: 12, marginLeft: 6, cursor: 'pointer' }}
                          onClick={(e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            removeOption(label)
                          }}
                        >
                          {t('dsh.confirm.removeAdded', { defaultValue: '删掉' })}
                        </Typography.Text>
                        <Tag color="blue" style={{ marginLeft: 6, fontSize: 11, lineHeight: '16px' }}>
                          {t('dsh.confirm.addedTag', { defaultValue: '我加的' })}
                        </Tag>
                      </Checkbox>
                    ))}
                  </Space>
                </Checkbox.Group>
              ) : (
                <Radio.Group value={picks[0]} onChange={(e) => setPicks([e.target.value as string])} style={{ display: 'block' }}>
                  <Space direction="vertical" size={4}>
                    {options.map((o) => (
                      <Radio key={o.label} value={o.label}>
                        {o.label}
                        {o.description && (
                          <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 6 }}>
                            {o.description}
                          </Typography.Text>
                        )}
                      </Radio>
                    ))}
                  </Space>
                </Radio.Group>
              )}
            </div>

            {multi && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  marginTop: 8,
                  border: '1px dashed #d9d9d9',
                  borderRadius: 6,
                  padding: '2px 8px',
                }}
              >
                <PlusOutlined style={{ color: '#bfbfbf', fontSize: 12 }} />
                <Input
                  variant="borderless"
                  size="small"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onPressEnter={addOption}
                  placeholder={t('dsh.confirm.addPlaceholder', { defaultValue: '还想要别的？在这里加一项' })}
                  style={{ padding: 0 }}
                />
                <Button
                  type="link"
                  size="small"
                  disabled={!draft.trim()}
                  onClick={addOption}
                  style={{ padding: 0, height: 'auto', fontSize: 12, flexShrink: 0 }}
                >
                  {t('dsh.confirm.addBtn', { defaultValue: '加一项' })}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      <Input.TextArea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        autoSize={{ minRows: 1, maxRows: 3 }}
        placeholder={t('dsh.confirm.notePlaceholder', { defaultValue: '也可以直接说要求（可留空）' })}
      />
    </Modal>
  )
}
