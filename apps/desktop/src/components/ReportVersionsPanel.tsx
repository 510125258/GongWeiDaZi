import { App, Button, Empty, Modal, Space, Table, Tag, Tooltip, Typography } from 'antd'
import { EyeOutlined, RedoOutlined } from '@ant-design/icons'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { previewFileVersion } from '@gongweidazi/local-api'
import { loadReportTimeline, restoreReportTimeline } from '../lib/report-actions'
import type { ReportRow, ReportTimelineEntry } from '../lib/report-rows'
import { fmtBytes, fmtTime, provLabel, sourceMeta } from '../lib/version-display'
import { LogoLoading } from './ui/LogoLoading'

/** 我的报表页展开行里的版本时间线：一轮改动 = 一行，回滚按轮整批还原。
 *
 *  与项目页的 `FileVersionModal` 的分工：那边是**单个文件**的版本列表（点开哪份看哪份的），
 *  这里把报表三件套的版本**按轮并起来**——因为三件套是一起被覆盖的，分开看就答不出
 *  「这一版报表是什么时候、被什么换掉的」。回滚也因此是整批的：只还 `.json` 不还 `.xlsx`，
 *  报表会停在「定义换了、导出没换」。
 */
export function ReportVersionsPanel({ row, onRestored }: { row: ReportRow; onRestored?: () => void }) {
  const { t } = useTranslation()
  const { message } = App.useApp()
  const [entries, setEntries] = useState<ReportTimelineEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [restoreTarget, setRestoreTarget] = useState<ReportTimelineEntry | null>(null)
  const [restoring, setRestoring] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setEntries(await loadReportTimeline(row))
    } catch {
      message.error(t('reports.loadVersionsFailed'))
    } finally {
      setLoading(false)
    }
  }, [row, message, t])

  useEffect(() => {
    void load()
  }, [load])

  // 预览 URL 生命周期：换一份先 revoke 旧的，卸载时 revoke 当前
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  /** 这一轮里挑一件能出内容的来预览：快照（报表专用后缀，存量 `.html`）最像报表本来的样子，
   *  其次 `.json` 定义。一轮里同一角色至多一件（`buildTimeline` 按角色归并），所以这里
   *  挑「角色」就够，不必像树上那样在两种后缀之间再排一次。 */
  const pickRef = (entry: ReportTimelineEntry) =>
    entry.refs.find((r) => r.artifact.kind === 'html') ?? entry.refs.find((r) => r.artifact.kind === 'json') ?? entry.refs[0]

  const doPreview = async (entry: ReportTimelineEntry) => {
    const ref = pickRef(entry)
    if (!ref) return
    setPreviewing(true)
    try {
      const html = await previewFileVersion(row.projectId, ref.artifact.fileId, ref.version.id)
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev)
        return url
      })
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setPreviewing(false)
    }
  }

  const confirmRestore = async () => {
    if (!restoreTarget) return
    setRestoring(true)
    try {
      const r = await restoreReportTimeline(row, restoreTarget)
      if (r.failed) {
        const reason = r.failed.reason === 'FILE_LOCKED' ? t('preview.version.restoreLocked') : r.failed.reason
        message.error(t('reports.rollbackPartial', { done: r.restored.length, kind: r.failed.kind, reason }))
      } else {
        message.success(t('reports.rollbackOk', { n: r.restored.length }))
      }
      // 预览窗里是回滚前的内容，不关掉就成了假的「现在」
      setPreviewUrl(null)
      setRestoreTarget(null)
      await load()
      onRestored?.()
    } finally {
      setRestoring(false)
    }
  }

  const columns = [
    { title: t('reports.colVersionTime'), key: 'ts', width: 170, render: (_: unknown, e: ReportTimelineEntry) => fmtTime(e.ts) },
    {
      title: t('reports.colVersionArtifacts'),
      key: 'artifacts',
      width: 190,
      render: (_: unknown, e: ReportTimelineEntry) => (
        <Space size={4} wrap>
          {e.refs.map((r) => (
            <Tooltip key={r.artifact.kind} title={fmtBytes(r.version.size)}>
              <Tag style={{ fontSize: 10, margin: 0, lineHeight: '16px', padding: '0 5px' }}>{r.artifact.kind}</Tag>
            </Tooltip>
          ))}
        </Space>
      ),
    },
    {
      title: t('reports.colVersionSource'),
      key: 'source',
      ellipsis: true,
      render: (_: unknown, e: ReportTimelineEntry) => {
        // 有出处就写出处；没有就退回来源 Tag——这里同样不编「首次生成」那种话
        if (e.prov) return <Typography.Text style={{ fontSize: 12 }}>{provLabel(t, e.prov)}</Typography.Text>
        const meta = sourceMeta(e.refs[0].version.source)
        return (
          <Tag color={meta.color} style={{ fontSize: 10, margin: 0, lineHeight: '16px', padding: '0 5px' }}>
            {t(meta.key)}
          </Tag>
        )
      },
    },
    {
      title: t('reports.colAction'),
      key: 'action',
      width: 130,
      render: (_: unknown, e: ReportTimelineEntry) => (
        <Space size={0}>
          <Button size="small" type="link" icon={<EyeOutlined />} onClick={() => void doPreview(e)}>
            {t('reports.preview')}
          </Button>
          <Button size="small" type="link" danger icon={<RedoOutlined />} onClick={() => setRestoreTarget(e)}>
            {t('reports.rollback')}
          </Button>
        </Space>
      ),
    },
  ]

  return (
    <div style={{ paddingLeft: 8 }}>
      <Table
        rowKey="key"
        size="small"
        loading={{ spinning: loading, indicator: <LogoLoading /> }}
        dataSource={entries}
        columns={columns}
        pagination={false}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('reports.noVersions')} /> }}
      />
      {/* 历史版本预览（复盘用，只读；回滚入口在行上） */}
      <Modal
        title={t('preview.version.history')}
        open={!!previewUrl || previewing}
        onCancel={() => setPreviewUrl(null)}
        footer={null}
        width={880}
        centered
      >
        <div style={{ height: 520, display: 'flex' }}>
          {previewing ? (
            <LogoLoading variant="fill" />
          ) : (
            previewUrl && (
              <iframe
                title="report-version-preview"
                src={previewUrl}
                sandbox="allow-scripts"
                style={{ flex: 1, border: '1px solid #f0f0f0', borderRadius: 8, background: '#fff', width: '100%' }}
              />
            )
          )}
        </div>
      </Modal>
      {/* 整批回滚二次确认：正文列清「还原几个文件、是哪几件」 */}
      <Modal
        title={t('reports.rollbackConfirm')}
        open={!!restoreTarget}
        onCancel={() => setRestoreTarget(null)}
        onOk={() => void confirmRestore()}
        confirmLoading={restoring}
        okText={t('reports.rollback')}
        cancelText={t('ai.common.cancel')}
        okButtonProps={{ danger: true }}
        width={460}
        centered
      >
        <Typography.Text type="secondary">
          {t('reports.rollbackConfirmDetail', {
            n: restoreTarget?.refs.length ?? 0,
            kinds: restoreTarget?.refs.map((r) => r.artifact.kind).join(' / ') ?? '',
          })}
        </Typography.Text>
      </Modal>
    </div>
  )
}
