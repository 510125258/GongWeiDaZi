import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { PreviewToolHandle, PreviewToolState } from './PreviewToolbar'

type FitMode = 'page' | 'width' | 'none'

interface ImageViewerProps {
  blobUrl: string
  name: string
  /** 上报缩放百分比与适应模式，供预览区标题卡片工具条展示 */
  onToolState?: (s: PreviewToolState) => void
}

/**
 * 图片查看器：适应页面/适应宽度 + 滚轮缩放（跟随光标、上限 8× 原图）+ 放大后拖动平移 + 双击复位。
 * 初始按适应页面铺满容器居中；工具按钮由预览区标题卡片经 ref 调用。 */
export const ImageViewer = forwardRef<PreviewToolHandle, ImageViewerProps>(function ImageViewer(
  { blobUrl, name, onToolState },
  ref,
) {
  const viewRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [viewSize, setViewSize] = useState<{ w: number; h: number } | null>(null)
  const [fitMode, setFitMode] = useState<FitMode>('page')
  const [scale, setScale] = useState(1)
  const [tx, setTx] = useState(0)
  const [ty, setTy] = useState(0)
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{ startX: number; startY: number; origTx: number; origTy: number } | null>(null)

  // 监听容器尺寸（窗口缩放 / AI 面板拉伸时 fit 实时跟随）
  useEffect(() => {
    const el = viewRef.current
    if (!el) return
    const measure = () => setViewSize({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 切换图片 → 复位到适应页面
  useEffect(() => {
    setNatural(null)
    setFitMode('page')
    setScale(1)
    setTx(0)
    setTy(0)
  }, [blobUrl])

  const pageFit = natural && viewSize && viewSize.w > 0 && viewSize.h > 0
    ? Math.min(viewSize.w / natural.w, viewSize.h / natural.h)
    : null
  const widthFit = natural && viewSize && viewSize.w > 0 ? viewSize.w / natural.w : null

  // 适应模式（page/width）下：容器或图片变化时重算缩放并居中
  useEffect(() => {
    if (!natural || fitMode === 'none') return
    const s = fitMode === 'width' && widthFit ? widthFit : pageFit
    if (!s) return
    setScale(s)
    setTx(-(natural.w * s) / 2)
    setTy(-(natural.h * s) / 2)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitMode, viewSize, natural])

  const onWheel = useCallback(
    (e: WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const view = viewRef.current
      const img = imgRef.current
      if (!view || !img || !pageFit) return
      const rect = view.getBoundingClientRect()
      // 光标相对容器中心的偏移（缩放锚点）
      const cx = e.clientX - rect.left - rect.width / 2
      const cy = e.clientY - rect.top - rect.height / 2
      const next = Math.min(8, Math.max(pageFit * 0.5, scale * Math.exp(-e.deltaY * 0.002)))
      const ratio = next / scale
      setFitMode('none')
      // 保持光标下的像素位置不变：tx' = cx - (cx - tx) * ratio
      setTx((tx) => cx - (cx - tx) * ratio)
      setTy((ty) => cy - (cy - ty) * ratio)
      setScale(next)
    },
    [pageFit, scale],
  )

  // 手动绑定 wheel 为 non-passive，确保 preventDefault 生效（React 合成事件默认 passive）
  useEffect(() => {
    const el = viewRef.current
    if (!el) return
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [onWheel])

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    const el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    dragRef.current = { startX: e.clientX, startY: e.clientY, origTx: tx, origTy: ty }
    setDragging(true)
  }, [tx, ty])

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current
    if (!d) return
    setTx(d.origTx + (e.clientX - d.startX))
    setTy(d.origTy + (e.clientY - d.startY))
  }, [])

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    dragRef.current = null
    setDragging(false)
    e.currentTarget.releasePointerCapture(e.pointerId)
  }, [])

  const onDblClick = useCallback(() => {
    if (!natural || !pageFit) return
    setFitMode('page')
    setScale(pageFit)
    setTx(-(natural.w * pageFit) / 2)
    setTy(-(natural.h * pageFit) / 2)
  }, [natural, pageFit])

  const zoomBy = useCallback(
    (delta: number) => {
      if (!natural) return
      const displayed = fitMode === 'none' ? scale : fitMode === 'width' && widthFit ? widthFit : pageFit
      if (!displayed) return
      const next = Math.min(8, Math.max(0.1, +(displayed + delta).toFixed(2)))
      const ratio = next / displayed
      setFitMode('none')
      setTx((t) => t * ratio)
      setTy((t) => t * ratio)
      setScale(next)
    },
    [natural, fitMode, scale, widthFit, pageFit],
  )

  const pct = pageFit ? Math.round((scale / pageFit) * 100) : 100

  useImperativeHandle(
    ref,
    () => ({
      fitPage: () => setFitMode('page'),
      fitWidth: () => setFitMode('width'),
      zoomIn: () => zoomBy(0.25),
      zoomOut: () => zoomBy(-0.25),
      resetZoom: () => setFitMode('page'),
    }),
    [zoomBy],
  )

  useEffect(() => {
    onToolState?.({ zoomPct: pct, fit: fitMode })
  }, [pct, fitMode, onToolState])

  return (
    <div
      ref={viewRef}
      className="file-preview-zoom"
      style={{
        flex: 1,
        minHeight: 0,
        position: 'relative',
        overflow: 'hidden',
        background: '#f5f6fa',
        cursor: dragging ? 'grabbing' : 'grab',
        touchAction: 'none',
        userSelect: 'none',
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDblClick}
    >
      <img
        ref={imgRef}
        src={blobUrl}
        alt={name}
        draggable={false}
        onLoad={(e) => {
          const el = e.currentTarget
          if (el.naturalWidth) setNatural({ w: el.naturalWidth, h: el.naturalHeight })
        }}
        style={{
          userSelect: 'none',
          display: 'block',
          position: 'absolute',
          left: '50%',
          top: '50%',
          transform: `translate(${tx}px, ${ty}px) scale(${scale})`,
          transformOrigin: '0 0',
          maxWidth: 'none',
          maxHeight: 'none',
          pointerEvents: 'none',
        }}
      />
    </div>
  )
})
