import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { PreviewToolHandle, PreviewToolState } from './PreviewToolbar'

const MIN = 0.5
const MAX = 3

interface HtmlPreviewProps {
  blobUrl: string
  title: string
  /** 上报缩放百分比，供预览区标题卡片工具条展示 */
  onToolState?: (s: PreviewToolState) => void
}

/** Office 引擎生成的 HTML 预览（excel/word/ppt）。
 *  sandbox 仅 allow-scripts（无 allow-same-origin）——引擎 HTML 仍不可信：脚本运行在
 *  opaque origin 沙箱内，读不到宿主 cookie/localStorage/DOM，无法带凭证请求应用域。
 *  开启脚本是为了让引擎原生能力可用：多 sheet 页签切换（switchSheet）、服务端注入的
 *  列宽/行高拖拽脚本、以及 word/ppt 文档的自适应页面/宽度。
 *  excel 网格缩放用 CSS zoom；word/ppt 文档的 fit 由父级 postMessage 指令 +
 *  office HTML 内 docFit 脚本对 .page-wrapper 做 zoom 缩放实现。 */
export const HtmlPreview = forwardRef<PreviewToolHandle, HtmlPreviewProps>(function HtmlPreview(
  { blobUrl, title, onToolState },
  ref,
) {
  const [zoom, setZoom] = useState(1)
  const [fit, setFit] = useState<'none' | 'page' | 'width'>('none')
  const wrapRef = useRef<HTMLDivElement>(null)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  /** office HTML 报告的内容高度（px）：iframe 高度设为内容高 → page 内部不滚动，滚动在父级窗口 */
  const [iframeHeight, setIframeHeight] = useState<number | null>(null)

  // 监听 office HTML 的高度报告（分页/缩放/懒加载后重报），自适应 iframe 高度
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data
      if (d?.source !== 'gongweidazi-oc' || d.type !== 'height' || typeof d.value !== 'number') return
      setIframeHeight(d.value)
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])

  // 切换文件（blobUrl 变化）时重置高度，等新文档报告后再自适应
  useEffect(() => {
    setIframeHeight(null)
  }, [blobUrl])

  // 缩放/自适应一律 postMessage 给 office HTML 内脚本做内容缩放（iframe CSS zoom 不缩放 iframe 内容）：
  // 网格(excel) → .sheet-slider zoom；word/ppt 文档 → docFit 内容 zoom/fit
  const sendZoom = (value: number) => {
    iframeRef.current?.contentWindow?.postMessage({ source: 'gongweidazi-oc', type: 'zoom', value }, '*')
  }
  const sendFit = (mode: 'none' | 'page' | 'width') => {
    iframeRef.current?.contentWindow?.postMessage({ source: 'gongweidazi-oc', type: 'fit', mode }, '*')
  }

  useImperativeHandle(
    ref,
    () => ({
      zoomIn: () =>
        setZoom((z) => {
          const n = Math.min(MAX, Math.max(MIN, +(z + 0.25).toFixed(2)))
          sendZoom(n)
          return n
        }),
      zoomOut: () =>
        setZoom((z) => {
          const n = Math.min(MAX, Math.max(MIN, +(z - 0.25).toFixed(2)))
          sendZoom(n)
          return n
        }),
      resetZoom: () => {
        setZoom(1)
        sendZoom(1)
        setFit('none')
        sendFit('none') // 复位也退出 doc 的 fit（word/ppt）
      },
      fitPage: () =>
        setFit((f) => {
          const next = f === 'page' ? 'none' : 'page'
          sendFit(next)
          return next
        }),
      fitWidth: () =>
        setFit((f) => {
          const next = f === 'width' ? 'none' : 'width'
          sendFit(next)
          return next
        }),
    }),
    [],
  )

  useEffect(() => {
    onToolState?.({ zoomPct: Math.round(zoom * 100), fit })
  }, [zoom, fit, onToolState])

  return (
    <div
      ref={wrapRef}
      style={{
        flex: 1,
        minHeight: 0,
        position: 'relative',
        // 滚动只在父级窗口：iframe 高度 = office HTML 内容高（page 内部不出现滚动条），
        // 超出可视区由本容器滚动
        overflow: 'auto',
        background: '#f5f6fa',
      }}
    >
      <iframe
        ref={iframeRef}
        title={title}
        src={blobUrl}
        sandbox="allow-scripts"
        style={{
          display: 'block',
          border: 'none',
          width: '100%',
          // 产物自己那颗全屏按钮全屏的是这个 iframe：内联的高度（= 文档内容高，为的是让外层滚
          // 而不是它内部滚）在全屏时让给屏幕高，见 index.css 的 `iframe:fullscreen`
          height: iframeHeight != null ? iframeHeight : '100%',
          background: '#fff',
        }}
      />
    </div>
  )
})
