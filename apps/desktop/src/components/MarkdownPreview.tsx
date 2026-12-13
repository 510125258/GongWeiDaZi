import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { readText } from '../lib/ipc-fs'
import { Empty } from 'antd'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { fetchProjectFileContentText, type ProjectFileItem } from '@gongweidazi/local-api'
import { useTranslation } from 'react-i18next'
import type { PreviewToolHandle, PreviewToolState } from './PreviewToolbar'
import { LogoLoading } from './ui/LogoLoading'

const safeUrl = (u: string): string | undefined => {
  const t = u.trim()
  // 只放行 http(s) 与相对路径/锚点，过滤 javascript:、data: 等危险协议
  if (/^(https?:)?\/\//i.test(t) || /^#/.test(t) || /^\/(?!\/)/.test(t) || !/^[a-z][a-z0-9+.-]*:/i.test(t)) {
    return t
  }
  return undefined
}

/** 渲染后清理 <a href> / <img src>：强制 http(s)/相对协议，移除危险协议 */
function sanitizeDom(root: HTMLElement) {
  root.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
    const h = safeUrl(a.getAttribute('href') ?? '')
    if (h === undefined) a.removeAttribute('href')
    else a.setAttribute('href', h)
    if (!h) a.remove()
  })
  root.querySelectorAll<HTMLImageElement>('img[src]').forEach((img) => {
    const s = safeUrl(img.getAttribute('src') ?? '')
    if (s === undefined) img.removeAttribute('src')
    else img.setAttribute('src', s)
  })
}

type FitMode = 'page' | 'width' | 'none'

interface MarkdownPreviewProps {
  projectId: string
  /** 工具箱那条路：任意绝对路径（不属于任何项目）——给了就按路径本地读，不看 projectId */
  externalPath?: string
  file: ProjectFileItem
  /** 上报缩放百分比与适应模式，供预览区标题卡片工具条展示 */
  onToolState?: (s: PreviewToolState) => void
}

/** Markdown 文件专用预览（只读，react-markdown + remark-gfm 渲染，无 CDN），
 *  适应/缩放工具按钮在预览区标题卡片，经 ref 调用。 */
export const MarkdownPreview = forwardRef<PreviewToolHandle, MarkdownPreviewProps>(function MarkdownPreview(
  { projectId, file, onToolState, externalPath },
  ref,
) {
  const { t } = useTranslation()
  const [text, setText] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<HTMLDivElement>(null)
  const [viewSize, setViewSize] = useState<{ w: number; h: number } | null>(null)
  const [fitMode, setFitMode] = useState<FitMode>('none')
  const [zoom, setZoom] = useState(1)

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

  useEffect(() => {
    if (text !== null && boxRef.current) sanitizeDom(boxRef.current)
  }, [text])

  // 监听滚动容器尺寸（窗口缩放 / AI 面板拉伸时 fit 实时跟随）
  useEffect(() => {
    const el = viewRef.current
    if (!el) return
    const measure = () => setViewSize({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 适应模式（page/width）下：以内容在 zoom=1 时的自然尺寸反推目标缩放
  useEffect(() => {
    const view = viewRef.current
    const box = boxRef.current
    if (!view || !box || text === null || fitMode === 'none') return
    const vw = view.clientWidth
    const vh = view.clientHeight
    if (!vw || !vh) return
    const nw = box.offsetWidth / zoom
    const nh = box.offsetHeight / zoom
    if (!nw || !nh) return
    let next = zoom
    if (fitMode === 'page') next = Math.min((vw - 32) / nw, (vh - 32) / nh)
    else next = (vw - 32) / nw
    setZoom(Math.max(0.2, Math.min(5, next)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewSize, text, fitMode])

  const zoomBy = (delta: number) => {
    setFitMode('none')
    setZoom((z) => Math.max(0.2, Math.min(5, +(z + delta).toFixed(2))))
  }

  useImperativeHandle(
    ref,
    () => ({
      fitPage: () => setFitMode('page'),
      fitWidth: () => setFitMode('width'),
      zoomIn: () => zoomBy(0.25),
      zoomOut: () => zoomBy(-0.25),
      resetZoom: () => {
        setFitMode('none')
        setZoom(1)
      },
    }),
    [zoomBy],
  )

  useEffect(() => {
    onToolState?.({ zoomPct: Math.round(zoom * 100), fit: fitMode })
  }, [zoom, fitMode, onToolState])

  if (failed) return <Empty description={t('preview.markdownReadFailed')} style={{ marginTop: 48 }} />
  if (text === null) {
    return <LogoLoading variant="fill" />
  }

  return (
    <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
      <div ref={viewRef} style={{ position: 'absolute', inset: 0, overflow: 'auto', background: '#fff' }}>
        <div
          ref={boxRef}
          className="markdown-preview"
          style={{
            maxWidth: 860,
            margin: '0 auto',
            padding: '24px 32px 64px',
            fontSize: 14,
            lineHeight: 1.7,
            color: '#24292f',
            zoom,
          }}
        >
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
        </div>
      </div>
    </div>
  )
})
