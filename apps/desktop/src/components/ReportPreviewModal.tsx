import { Empty, Modal } from 'antd'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { projectFileContentUrl } from '@gongweidazi/local-api'
import { fetchAuthed } from '../lib/scheme-fetch'
import { previewSourceOf, type ReportRow } from '../lib/report-rows'
import { LogoLoading } from './ui/LogoLoading'

/** 我的报表页的「预览」弹窗：只读渲染报表产物，不碰任何文件。
 *
 *  取哪一件由 `previewSourceOf` 定（快照优先，见那边的注释）。渲染分两条：
 *  快照是服务端直接给的 HTML，拉下来原样进沙箱 iframe；`.json` 定义不是 HTML，
 *  按 text/plain 塞进 iframe 让浏览器当纯文本显示——不能当 HTML 解析，那是拿报表内容当代码执行。
 */
export function ReportPreviewModal({ row, open, onClose }: { row: ReportRow | null; open: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const [url, setUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)

  const picked = row ? previewSourceOf(row) : undefined

  useEffect(() => {
    setUrl(null)
    setFailed(false)
    if (!open || !row || !picked) return
    let cancelled = false
    const ac = new AbortController()
    setLoading(true)
    const src = projectFileContentUrl(row.projectId, picked.artifact.fileId)
    fetchAuthed(src, { signal: ac.signal })
      .then((blob) => {
        if (cancelled) return
        const body = picked.source === 'source' ? new Blob([blob], { type: 'text/plain;charset=utf-8' }) : blob
        setUrl(URL.createObjectURL(body))
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      ac.abort()
    }
  }, [open, row, picked?.artifact.fileId, picked?.source])

  // 换内容/关闭时释放上一个 blob URL
  useEffect(() => {
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [url])

  return (
    <Modal
      title={row ? t('reports.previewTitle', { name: row.name }) : ''}
      open={open}
      onCancel={onClose}
      footer={null}
      width={960}
      centered
    >
      <div style={{ height: 560, display: 'flex' }}>
        {loading ? (
          <LogoLoading variant="fill" />
        ) : failed || !url ? (
          <Empty description={t('reports.previewFailed')} style={{ margin: 'auto' }} />
        ) : (
          <iframe
            title="report-preview"
            src={url}
            sandbox="allow-scripts"
            style={{ flex: 1, border: '1px solid #f0f0f0', borderRadius: 8, background: '#fff', width: '100%' }}
          />
        )}
      </div>
    </Modal>
  )
}
