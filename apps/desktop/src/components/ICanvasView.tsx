import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { PreviewToolHandle, PreviewToolState } from './PreviewToolbar'

/** 缩放档位的上下限（与 `HtmlPreview` 同一套）。 */
const MIN = 0.25
const MAX = 3
/** 算适配时从可视区里扣掉的留白（画布四周那圈灰底） */
const PAD = 32
/** 与文档里那段控制脚本约定的消息来源标识（见 `ocr-html.ts` 的 `CANVAS_SCRIPT`） */
const SRC = 'gongweidazi-canvas'

type Fit = 'none' | 'page' | 'width'

const clamp = (v: number) => Math.min(MAX, Math.max(MIN, +v.toFixed(3)))

interface ICanvasViewProps {
  blobUrl: string
  title: string
  /** 上报缩放百分比与适配态，供预览区标题卡片工具条展示 */
  onToolState?: (s: PreviewToolState) => void
}

/**
 * iCook 画布文档（`.ick`）的预览体。
 *
 *  **为什么不复用 `HtmlPreview`**：那一个把「滚动」交给父级——它让 iframe 的高度等于文档内容高，
 *  于是 iframe 里没有可视区可言，「适配整页」算出来恒等于 100%。画布这里要的是**有边界的视口**
 *  （iframe 铺满容器、内部自己滚），适配与缩窄才有意义。
 *
 *  缩放做在**文档里**（`CANVAS_SCRIPT` 给 `body` 设 `zoom`）：预览 iframe 是
 *  `sandbox="allow-scripts"`，父级读不到它的 DOM，只能靠 postMessage 下指令。
 */
export const ICanvasView = forwardRef<PreviewToolHandle, ICanvasViewProps>(function ICanvasView(
  { blobUrl, title, onToolState },
  ref,
) {
  const [zoom, setZoom] = useState(1)
  const [fit, setFit] = useState<Fit>('none')
  /** 文档报上来的**最大页**几何；没有它算不了适配 */
  const [docSize, setDocSize] = useState<{ w: number; h: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)
  /** 当前档位的**权威值**。
   *
   *  ⚠️ 为什么不直接读 state：`zoomIn/zoomOut` 要「以当前值为基准 ±0.25」，而它是在
   *  `useImperativeHandle` 的回调里跑的——那个回调的闭包可能是上一帧的。踩过一次：
   *  把 `send()` 塞进 `setZoom` 的 updater 里、靠 updater 的参数拿当前值，结果 StrictMode
   *  下 updater 会跑两遍、且数字乱跳（实测「复位」显示 223%、「放大」两次反而变小）。
   *  现在所有改档位的路都走 `applyZoom()` 一个口子，基准一律取这个 ref。 */
  const zoomRef = useRef(1)

  const send = useCallback((value: number) => {
    frameRef.current?.contentWindow?.postMessage({ source: SRC, type: 'zoom', value }, '*')
  }, [])

  /** **改档位的唯一入口**：写 ref、写 state、通知文档，三件事一起做，不许分头做。 */
  const applyZoom = useCallback(
    (v: number) => {
      const n = clamp(v)
      zoomRef.current = n
      setZoom(n)
      send(n)
    },
    [send],
  )

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { source?: string; type?: string; width?: unknown; height?: unknown } | null
      if (d?.source !== SRC || d.type !== 'size') return
      // ⚠️ **只认自己那个帧**：同一页里可能还有别的画布预览（切文件时新旧帧会短暂并存），
      // 不看 `e.source` 就会拿别人家的页面尺寸去算适配——缩放档位于是跳到一个说不通的数上。
      if (e.source !== frameRef.current?.contentWindow) return
      const w = Number(d.width)
      const h = Number(d.height)
      if (w > 0 && h > 0) setDocSize({ w, h })
      // 文档刚报尺寸 = 它加载完了：把当前档位补发一次（iframe 每换一次 blob 都会重载，
      // 而 state 里的 zoom 不会跟着变；不补发就是「工具条写着 150%、画布却是 100%」）
      send(zoomRef.current)
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [send])

  // 换文件：尺寸作废，等新文档报上来
  useEffect(() => {
    setDocSize(null)
  }, [blobUrl])

  /** 容器可视区 / 页面几何 → 缩放系数 */
  const fitScale = useCallback(
    (mode: Fit): number => {
      const box = wrapRef.current
      if (!box || !docSize) return 1
      const kx = (box.clientWidth - PAD) / docSize.w
      if (mode === 'width') return kx
      const ky = (box.clientHeight - PAD) / docSize.h
      return Math.min(kx, ky)
    },
    [docSize],
  )

  // 适配态下容器尺寸变了（拖分隔条、开全屏）要跟着重算
  useEffect(() => {
    if (fit === 'none') return
    const box = wrapRef.current
    if (!box || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => applyZoom(fitScale(fit)))
    ro.observe(box)
    return () => ro.disconnect()
  }, [fit, fitScale, applyZoom])

  /** 适配的进出。**退出适配 = 回到原始大小（100%）**，不是「停在当前档位」——
   *  与 pdf/office 那几支同一手感（那边退出适配时内容也回到自然尺寸），
   *  而且「按了一下什么都没变」会被当成按钮坏了。 */
  const toggleFit = useCallback(
    (mode: 'page' | 'width') => {
      const next: Fit = fit === mode ? 'none' : mode
      setFit(next)
      applyZoom(next === 'none' ? 1 : fitScale(next))
    },
    [fit, applyZoom, fitScale],
  )

  useImperativeHandle(
    ref,
    () => ({
      zoomIn: () => {
        setFit('none')
        applyZoom(zoomRef.current + 0.25)
      },
      zoomOut: () => {
        setFit('none')
        applyZoom(zoomRef.current - 0.25)
      },
      resetZoom: () => {
        setFit('none')
        applyZoom(1)
      },
      fitPage: () => toggleFit('page'),
      fitWidth: () => toggleFit('width'),
    }),
    [toggleFit, applyZoom],
  )

  useEffect(() => {
    onToolState?.({ zoomPct: Math.round(zoom * 100), fit })
  }, [zoom, fit, onToolState])

  return (
    <div
      ref={wrapRef}
      style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'auto', background: '#f5f6fa' }}
    >
      <iframe
        ref={frameRef}
        title={title}
        src={blobUrl}
        // 与 `HtmlPreview` 同一姿态：只给脚本，不给 same-origin。文档里有我们自己的控制脚本，
        // 但表格那段是接口给的原始 HTML——放开 same-origin 等于两样一起放进来。
        sandbox="allow-scripts"
        style={{ display: 'block', border: 'none', width: '100%', height: '100%', background: 'transparent' }}
      />
    </div>
  )
})
