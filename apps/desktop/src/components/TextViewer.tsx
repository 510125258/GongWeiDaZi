import { forwardRef, useEffect, useImperativeHandle, useState } from 'react'
import { readText } from '../lib/ipc-fs'
import { Empty } from 'antd'
import { fetchProjectFileContentText, type ProjectFileItem } from '@gongweidazi/local-api'
import { useTranslation } from 'react-i18next'
import type { PreviewToolHandle, PreviewToolState } from './PreviewToolbar'
import { LogoLoading } from './ui/LogoLoading'

/** txt/log 等纯文本只读预览：直接拉全量内容，左上对齐占满面板，长行自动换行（自适应宽度），超高面板滚动 */
export const TextViewer = forwardRef<
  PreviewToolHandle,
  { projectId: string; file: ProjectFileItem; onToolState?: (s: PreviewToolState) => void; externalPath?: string }
>(function TextViewer({ projectId, file, onToolState, externalPath }, ref) {
  const { t } = useTranslation()
  const [text, setText] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [fit, setFit] = useState<'page' | 'width' | 'none'>('none')
  const [zoom, setZoom] = useState(1)

  // 文本天然自适应宽度（pre-wrap 换行铺满面板）；fit 按钮与其它预览一致做状态控制
  const zoomBy = (d: number) => setZoom((z) => Math.min(3, Math.max(0.5, +(z + d).toFixed(2))))

  useImperativeHandle(
    ref,
    () => ({
      zoomIn: () => zoomBy(0.25),
      zoomOut: () => zoomBy(-0.25),
      resetZoom: () => setZoom(1),
      fitPage: () => setFit('page'),
      fitWidth: () => setFit('width'),
    }),
    [],
  )

  useEffect(() => {
    onToolState?.({ zoomPct: Math.round(zoom * 100), fit })
  }, [zoom, fit, onToolState])

  useEffect(() => {
    let cancelled = false
    setText(null)
    setFailed(false)
    // `externalPath`（工具箱那条路：任意绝对路径、不属于任何项目）走本地读；
    // 项目里的文件仍旧按 (projectId, fileId) 取。两处同一个用法，省得养两份查看器。
    const load = externalPath
      ? readText(externalPath)
      : fetchProjectFileContentText(projectId, file.id)
    load
      .then((t) => {
        if (!cancelled) setText(t)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [projectId, file.id, externalPath])

  if (failed) return <Empty description={t('preview.readFailed')} style={{ marginTop: 48 }} />
  if (text === null) {
    return <LogoLoading variant="fill" />
  }

  return (
    <div style={{ flex: 1, minHeight: 0, position: 'relative', background: '#fff' }}>
      <div style={{ position: 'absolute', inset: 0, overflow: 'auto' }}>
        <pre
          style={{
            margin: 0,
            padding: '12px 16px',
            fontSize: 13 * zoom,
            lineHeight: 1.6,
            fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            color: '#333',
          }}
        >
          {text}
        </pre>
      </div>
    </div>
  )
})
