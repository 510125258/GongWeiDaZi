import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
// pdf.js 的光杆配置画不了中文 PDF：字体若挂着预定义 CMap（中文 PDF 大多如此），缺了那两张表
// 它不报错、只是把整页画成空白。那两份数据由 vite.config.ts 里的 pdfjs-data 插件提供
// （dev 从 node_modules 直接服务、build 拷进 dist），选项本身在 lib/pdf-assets.ts。
import { PDF_DOC_OPTIONS } from '../lib/pdf-assets'
import type { PreviewToolHandle, PreviewToolState } from './PreviewToolbar'

// Vite `?url` 引入 worker 资产；react-pdf 默认 workerSrc 在 Vite 下解析不到有效路径会报
// "Failed to load PDF.js worker"，必须显式指定。
pdfjs.GlobalWorkerOptions.workerSrc = workerSrc

/** 一页的原始尺寸（pt，pdf.js 的 scale=1 viewport） */
interface PageSize {
  w: number
  h: number
}

type FitMode = 'page' | 'width' | 'none'

/** 渲染窗口：可见页前后各多渲一页，滚动时不留白 */
const OVERSCAN = 1
/** 页间距（视觉上把两页分开，与 ooxml 那套阅读器的"桌面 + 纸张"观感一致） */
const GAP = 14
const PAD = 12

interface PdfPreviewProps {
  blobUrl: string
  /** 上报缩放/页码/适应模式，供预览区标题卡片工具条展示 */
  onToolState?: (s: PreviewToolState) => void
}

/**
 * PDF 预览：pdf.js 渲染 + **连续滚动**（2026-10-02 用户口径，与 docx/pptx 那套一致）。
 *
 * 与"一次一页"那版的区别，逐个说清（都是必须的，不是换了个写法）：
 * - **轮子归滚动**：连续滚动下滚轮必须是原生滚动，所以缩放改成 **Ctrl/⌘ + 滚轮**（阅读器惯例）；
 * - **缩放改的是"每页渲多宽"**，不再是 CSS transform —— 这样滚动条长度、页间距、文字选中
 *   都跟原生阅读器一致；放大后横向溢出由容器自己滚，不再需要拖拽平移那套代码；
 * - **占位块先按每页原始尺寸撑好**：滚动条一上来就是对的（不会边滚边变长），
 *   只有可视窗口附近的页才真去渲染 —— 500 页的 PDF 也不会一次挂 500 个 canvas。
 */
export const PdfPreview = forwardRef<PreviewToolHandle, PdfPreviewProps>(function PdfPreview(
  { blobUrl, onToolState },
  ref,
) {
  const [numPages, setNumPages] = useState(0)
  /** 每页原始尺寸（拿到之后才排得出占位块） */
  const [sizes, setSizes] = useState<PageSize[]>([])
  const [scale, setScale] = useState(1)
  const [fit, setFit] = useState<FitMode>('width')
  const [topPage, setTopPage] = useState(1)
  const [viewSize, setViewSize] = useState<{ w: number; h: number } | null>(null)
  /** 当前该真渲染的页号区间（1 基，闭区间） */
  const [window_, setWindow] = useState<[number, number]>([1, 2])

  const viewRef = useRef<HTMLDivElement>(null)
  const pageRefs = useRef<Array<HTMLDivElement | null>>([])

  // 换 PDF → 全部复位
  useEffect(() => {
    setNumPages(0)
    setSizes([])
    setScale(1)
    setFit('width')
    setTopPage(1)
    setWindow([1, 2])
    pageRefs.current = []
  }, [blobUrl])

  // 容器尺寸（窗口缩放 / AI 面板拉伸时 fit 实时跟随）
  useEffect(() => {
    const el = viewRef.current
    if (!el) return
    const measure = () => setViewSize({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [blobUrl])

  /** 目录页尺寸：拿第一页的宽高比做基准也行，但滚动条要一开始就对，所以整本量一遍（分批并发）。 */
  const measurePages = useCallback(async (pdf: { numPages: number; getPage: (n: number) => Promise<{ getViewport: (o: { scale: number }) => { width: number; height: number } }> }) => {
    const out: PageSize[] = []
    const BATCH = 24
    for (let i = 1; i <= pdf.numPages; i += BATCH) {
      const batch = []
      for (let k = i; k < Math.min(i + BATCH, pdf.numPages + 1); k++) {
        batch.push(
          pdf
            .getPage(k)
            .then((p) => {
              const vp = p.getViewport({ scale: 1 })
              out[k - 1] = { w: vp.width, h: vp.height }
            })
            .catch(() => {
              out[k - 1] = { w: 595, h: 842 } // 量不到就按 A4 撑个位
            }),
        )
      }
      await Promise.all(batch)
    }
    return out
  }, [])

  /**
   * 适应模式的倍率——**逐页算**（`fit === 'none'` 时大家共用用户手动那个 `scale`）。
   *
   * ⚠️ 这里原来按**第 1 页**算一个统一倍率，理由是「别让一张折页把整本缩小」。可那样一来
   * **比第一页宽的页就会横向溢出**——真机上合并出来的 PDF（各页宽度不一：1415 vs 1547）
   * 就在右侧预览里冒出一条横向滚动条。逐页各自按宽/按页铺：宽的那页自己缩，其余页不动，
   * 两个毛病一起没有。
   */
  const scaleOf = useCallback(
    (i: number) => {
      const s = sizes[i]
      if (!s || !viewSize || fit === 'none') return scale
      const clamp = (v: number) => Math.max(0.1, Math.min(5, v))
      const wFit = viewSize.w > PAD * 2 ? (viewSize.w - PAD * 2) / s.w : 1
      if (fit === 'width') return clamp(wFit)
      const hFit = viewSize.h > PAD * 2 ? (viewSize.h - PAD * 2) / s.h : 1
      return clamp(Math.min(wFit, hFit))
    },
    [sizes, viewSize, fit, scale],
  )

  /**
   * 滚动 → 算「顶页」与「渲染窗口」。
   *
   * ⚠️ 这里**故意不用 IntersectionObserver**：实测它会连"视口上方 240px 以内"的页也算成可见
   * （`rootMargin` 上下都吃），于是翻到第 3 页时顶页仍报 2。
   * 版式是**我们自己排的**（PAD + 每页 h*scale + GAP），那就算得出来，不必问 DOM：
   *   pageTop(i) = PAD + Σ_{k<i}(h_k + GAP)
   * 顶页 = 第一个"底边越过视口顶"的页；渲染窗口 = 顶页 ~ 最后一个"顶边还在视口内"的页，前后各多渲 OVERSCAN 页。
   */
  const recompute = useCallback(() => {
    const root = viewRef.current
    if (!root || !sizes.length) return
    const top = root.scrollTop
    const viewH = root.clientHeight
    const h = sizes.map((_, i) => sizes[i].h * scaleOf(i))
    let y = PAD
    let firstVisible = sizes.length
    let lastVisible = 1
    for (let i = 0; i < sizes.length; i++) {
      const bottom = y + h[i]
      if (bottom > top + PAD && firstVisible === sizes.length) firstVisible = i + 1
      if (y < top + viewH && bottom > top + PAD) lastVisible = i + 1
      y = bottom + GAP
    }
    if (firstVisible === sizes.length) firstVisible = sizes.length
    setTopPage(firstVisible)
    setWindow([
      Math.max(1, firstVisible - OVERSCAN),
      Math.min(sizes.length, lastVisible + OVERSCAN),
    ])
  }, [sizes, scaleOf])

  useEffect(() => {
    const root = viewRef.current
    if (!root) return
    let raf = 0
    const onScroll = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        recompute()
      })
    }
    root.addEventListener('scroll', onScroll, { passive: true })
    recompute() // 初次进来 / 换页尺寸后先算一次
    return () => {
      root.removeEventListener('scroll', onScroll)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [recompute])

  const scrollToPage = useCallback(
    (n: number) => {
      const clamped = Math.max(1, Math.min(numPages || 1, n))
      const el = pageRefs.current[clamped - 1]
      const root = viewRef.current
      if (el && root) {
        // 顶到页首（留 PAD 的呼吸感），别用 scrollIntoView——那会把整页居中，翻页看着跳
        root.scrollTop = el.offsetTop - PAD
      }
      setTopPage(clamped)
    },
    [numPages],
  )

  const zoomTo = useCallback((next: number) => {
    setFit('none')
    setScale(Math.max(0.1, Math.min(5, +next.toFixed(2))))
  }, [])

  // Ctrl/⌘ + 滚轮缩放（**普通滚轮留给滚动**——连续滚动下那是主操作）
  useEffect(() => {
    const el = viewRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      setScale((s) => {
        const next = Math.max(0.1, Math.min(5, +(s * Math.exp(-e.deltaY * 0.002)).toFixed(2)))
        setFit('none')
        return next
      })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      fitPage: () => setFit('page'),
      fitWidth: () => setFit('width'),
      zoomIn: () => zoomTo(scaleOf(0) + 0.25),
      zoomOut: () => zoomTo(scaleOf(0) - 0.25),
      resetZoom: () => setFit('page'),
      prevPage: () => scrollToPage(topPage - 1),
      nextPage: () => scrollToPage(topPage + 1),
    }),
    [scale, scaleOf, zoomTo, topPage, scrollToPage],
  )

  useEffect(() => {
    onToolState?.({ zoomPct: Math.round(scaleOf(0) * 100), page: numPages ? topPage : 1, total: numPages, fit })
  }, [scaleOf, topPage, numPages, fit, onToolState])

  return (
    <div
      ref={viewRef}
      className="pdf-preview-scroll"
      style={{
        flex: 1,
        minHeight: 0,
        overflow: 'auto',
        background: '#f5f6fa',
        padding: PAD,
        // ⚠️ 下边距**不能只写在滚动容器上**：滚到底时它不算进可滚动区
        //    （实测 滚动区有 padding-bottom:12px，滚到底最后一页却仍与容器底**贴死 0px**）。
        //    所以底部那一份挪到内层内容上（见下面那个 flex 列的 paddingBottom）——
        //    内容的 padding 一定算数。
        paddingBottom: 0,
      }}
      onDoubleClick={() => setFit('page')}
    >
      <Document
        className="pdf-preview-doc"
        options={PDF_DOC_OPTIONS}
        file={blobUrl}
        onLoadSuccess={(pdf) => {
          setNumPages(pdf.numPages)
          setTopPage(1)
          void measurePages(pdf).then((s) => setSizes(s))
        }}
        loading={null}
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: GAP, paddingBottom: PAD }}>
          {sizes.map((s, i) => {
            const n = i + 1
            const sc = scaleOf(i)
            const w = s.w * sc
            const h = s.h * sc
            const inWindow = n >= window_[0] && n <= window_[1]
            return (
              <div
                key={n}
                data-page={n}
                ref={(el) => {
                  pageRefs.current[i] = el
                }}
                style={{
                  width: w,
                  height: h,
                  background: '#fff',
                  boxShadow: '0 1px 4px rgba(0,0,0,.14)',
                  flex: '0 0 auto',
                }}
              >
                {inWindow && (
                  <Page
                    pageNumber={n}
                    width={w}
                    renderTextLayer={false}
                    renderAnnotationLayer={false}
                    canvasBackground="#fff"
                  />
                )}
              </div>
            )
          })}
        </div>
      </Document>
    </div>
  )
})
