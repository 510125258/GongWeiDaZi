import { useEffect, useImperativeHandle, useRef, useState, type RefObject } from 'react'
import { i18n } from '../i18n'
import { LogoLoading } from './ui/LogoLoading'
import { previewErrorText, previewTooComplexText } from '../lib/preview-error'
import { DOCX_PARAGRAPH_LIMIT, XLSX_ROW_LIMIT, docxParagraphCount, maybeSliceForPreview, xlsxRowCount } from '../lib/ooxml-size-guard'
import type { PreviewToolHandle, PreviewToolState } from './PreviewToolbar'
import type { Worksheet, XlsxWorkbook } from '@silurus/ooxml/xlsx'
// ⚠️ **公式引擎是选装的**（用户口径 2026-10-06「预览 word 里面的公式丢失了」）：
//    `@silurus/ooxml` 的 OMML（Word 公式 `m:oMath`/`m:oMathPara`）要靠 MathJax + STIX Two Math 渲，
//    引擎约 3 MB，所以**不传就静默跳过公式**（不报错、不是坏文件——README 原话 "equations are simply skipped"）。
//    传进来之后那 3 MB 是**独立资产、按需拉取**：只有文档里**真出现公式**时才去取，
//    没有公式的文档一分不花。四个查看器共用这一个引擎实例。
import { math } from '@silurus/ooxml/math'

/**
 * Office 预览（**docx / xlsx / pptx / csv / tsv**）——`@silurus/ooxml`：Rust 解析成 WASM、
 * Canvas 2D 画出来，**全程在浏览器里**（没有服务端转换、没有原生应用、没有 iframe）。
 *
 * ⚠️ 它是**只读查看器**（上游明确把编辑/保存/往返排除了）——与我们的预览用途正好一致。
 *
 * **docx / pptx 走"连续滚动"那一档**（`DocxScrollViewer` / `PptxScrollViewer`，2026-10-01 用户口径）：
 * 整篇像 PDF 阅读器那样竖着滚、页/片之间留白，而不是一次一页。它们收的是**容器**（不是 canvas）——
 * 自己管滚动宿主、按可见窗口虚拟化挂载、**并按容器宽度自动适配**。这顺带修掉了单页档的两个毛病：
 * 幻灯片缩在左上角（canvas 没铺满、适配比例按 300x150 的默认值算）与文档底部被截
 * （单页档只画一页，容器既不像阅读器那样居中、也不给滚动余量）。
 */

export type OoxmlKind = 'docx' | 'xlsx' | 'pptx' | 'sheet-text'

/** 单次加载的看门狗上限。超限**抛出**并拆掉渲染器。
 *
 *  20 秒的依据：超长文档已经在 `maybeSliceForPreview` 那边被截到现在能渲染的体量
 *  （实测截完 7 页、正常渲染），所以走到这里的正常文档都是**秒级**的；
 *  真跑到 20 秒说明引擎这次不正常——那时候宁可给一句人话，也不要让它一直转下去。 */
const PREVIEW_LOAD_TIMEOUT_MS = 30_000

/** 后缀 → 用哪个查看器。`csv/tsv` 走表格面（`XlsxSheetViewer` 的定界文本挡），其余按 OOXML 分。 */
export function ooxmlKindOf(name: string): OoxmlKind | null {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'docx' || ext === 'docm') return 'docx'
  // `.xlsm` 也是同一套 OOXML 容器；能不能读由解析器说了算，读不了会走下面的 onError。
  if (ext === 'xlsx' || ext === 'xlsm') return 'xlsx'
  if (ext === 'pptx' || ext === 'pptm') return 'pptx'
  if (ext === 'csv' || ext === 'tsv') return 'sheet-text'
  return null
}

/** 四个查看器**共同的那一小块**（缩放/适配/翻页）——按需调用，没有的就不调。 */
interface OoxmlViewerLike {
  zoomIn?: () => unknown
  zoomOut?: () => unknown
  fitWidth?: () => unknown
  fitPage?: () => unknown
  getScale?: () => number
  /** 连续滚动档：按可见页/片定位 */
  scrollToPage?: (index: number) => unknown
  scrollToSlide?: (index: number) => unknown
  destroy?: () => void
}

/** 各档读"当前看到第几页"的属性名不一样（单页档 `currentPage`，滚动档 `topVisiblePage`）。 */
interface OoxmlViewerMetrics {
  pageCount?: number
  slideCount?: number
  currentPage?: number
  currentSlide?: number
  topVisiblePage?: number
  topVisibleSlide?: number
}

/**
 * **列宽自适应内容**。
 *
 * `@silurus/ooxml` 没有公开的自动列宽 API（0.88 / 0.89 都只有整表缩放的 `fitWidth`/`fitPage`
 * 和拖拽改列宽，没有 `setColumnWidth`/`autoFit`）。能走的是公开的 workbook 模型：
 * `XlsxWorkbook.load` → 按内容量出每列需要的像素 → 改 `worksheet.colWidths` →
 * `XlsxViewer.fromWorkbook`。只改内存里的预览模型，不动文件（与库的“拖拽只改视图”同口径）。
 */
async function autoFitColumnWidths(wb: XlsxWorkbook): Promise<void> {
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return
  // 单元格默认字号 11pt≈14.7px；CJK 实际渲染略宽，按 15px 量并再留 2% 余量，宁可宽也不截断
  ctx.font = '15px "Microsoft YaHei", "PingFang SC", Calibri, sans-serif'
  const DIGIT_WIDTH = 7 // 列宽单位 ≈ 一个数字宽（库内部同一套换算）
  for (let i = 0; i < wb.sheetCount; i += 1) {
    let ws: Worksheet
    try {
      ws = await wb.getWorksheet(i)
    } catch {
      continue
    }
    if (!ws?.rows?.length) continue
    if (ws.rows.length > XLSX_ROW_LIMIT) continue // 超大表逐格量文本太贵，保持原样
    const need = new Map<number, number>()
    let cells = 0
    for (const row of ws.rows) {
      for (const cell of row.cells ?? []) {
        cells += 1
        let text = ''
        try {
          text = wb.cellText(ws, cell)
        } catch {
          continue
        }
        if (!text) continue
        const sample = text.length > 120 ? text.slice(0, 120) : text
        need.set(cell.col, Math.max(need.get(cell.col) ?? 0, ctx.measureText(sample).width))
      }
      if (cells > 60_000) break
    }
    if (cells > 60_000) continue
    for (const [col, px] of need) {
      const existing = ws.colWidths[col]
      if (ws.colHidden?.[col] || existing === 0) continue // 0 = 隐藏列，别展开
      const base = existing ?? ws.defaultColWidth ?? 8.43
      // +12px 给单元格内边距/筛选箭头留位；*1.02 余量。上限 255（Excel 列宽上限），不再用 80
      // ——80 时“涉及科室”这种长列表仍会在列内被裁掉。
      const units = Math.min(255, Math.ceil(((px + 12) * 1.02) / DIGIT_WIDTH))
      ws.colWidths[col] = Math.max(base, units)
    }
  }
}

export function OoxmlView({
  bytes,
  name,
  handleRef,
  onToolState,
  onError,
}: {
  bytes: ArrayBuffer
  name: string
  /** 注意**不叫 `ref`**：React 18 里 `ref` 是特殊 prop，不会透传给普通函数组件
   *  （要透传就得 `forwardRef`）。这里只是个普通具名 prop，`useImperativeHandle` 照样认。 */
  handleRef?: RefObject<PreviewToolHandle | null>
  onToolState?: (s: PreviewToolState) => void
  onError?: (message: string) => void
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  /** fromWorkbook 用的工作簿由本组件持有，卸载时自己 destroy（查看器不会替我们销毁借来的工作簿） */
  const wbRef = useRef<XlsxWorkbook | null>(null)
  /** CSV/TSV 的 sheet 查看器不会跟着容器重排：进全屏/改面板宽度时手动 relayout，铺满整宽 */
  const resizeObsRef = useRef<ResizeObserver | null>(null)
  const resizeTimerRef = useRef<number | undefined>(undefined)
  /** 引擎画出第一页之前，预览区是**空白**的——重的文档能白好几秒（用户 2026-10-04「预览区会白屏一段时间」）。
   *  这里盖一层加载态，直到**拿到页数**（＝引擎已经把第一页排出来了）才撤。 */
  const [booting, setBooting] = useState(true)
  const viewerRef = useRef<OoxmlViewerLike | null>(null)

  const metrics = (): { page: number; total: number; zoomPct: number } => {
    const v = viewerRef.current as unknown as (OoxmlViewerLike & OoxmlViewerMetrics) | null
    if (!v) return { page: 1, total: 0, zoomPct: 100 }
    // 上游是 **0 基**（`scrollToPage(0)` 是第一页）——工具条按人读的 1 基显示，这里 +1
    const zeroBased = v.topVisiblePage ?? v.topVisibleSlide ?? v.currentPage ?? v.currentSlide ?? 0
    const total = v.pageCount ?? v.slideCount ?? 0
    return { page: zeroBased + 1, total, zoomPct: Math.round((v.getScale?.() ?? 1) * 100) }
  }

  const publish = () => {
    const m = metrics()
    // **有页数了＝引擎已经把第一页排出来**，这时候才撤加载态（而不是 `load()` 一返回就撤——
    // 有的格式 `load()` 返回时还什么都没画，撤早了照样白一下）。
    if (m.total > 0) setBooting(false)
    onToolState?.({ page: m.page, total: m.total, zoomPct: m.zoomPct, fit: 'page' })
  }

  useImperativeHandle(
    handleRef,
    (): PreviewToolHandle => ({
      zoomIn: () => void Promise.resolve(viewerRef.current?.zoomIn?.()).then(publish),
      zoomOut: () => void Promise.resolve(viewerRef.current?.zoomOut?.()).then(publish),
      resetZoom: () => void Promise.resolve(viewerRef.current?.fitPage?.()).then(publish),
      fitPage: () => void Promise.resolve(viewerRef.current?.fitPage?.()).then(publish),
      fitWidth: () => void Promise.resolve(viewerRef.current?.fitWidth?.()).then(publish),
      // 连续滚动档没有"上一页/下一页"这个动作——按**当前可见顶页**前后滚一页
      prevPage: () => {
        const v = viewerRef.current
        const cur = metrics().page - 1
        void Promise.resolve(v?.scrollToPage?.(Math.max(0, cur - 1)) ?? v?.scrollToSlide?.(Math.max(0, cur - 1))).then(publish)
      },
      nextPage: () => {
        const v = viewerRef.current
        const cur = metrics().page - 1
        void Promise.resolve(v?.scrollToPage?.(cur + 1) ?? v?.scrollToSlide?.(cur + 1)).then(publish)
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const kind = ooxmlKindOf(name)
    /** 这两族要过截取（实测会卡）；pptx / csv-tsv 不卡，不折腾 */
    const isSliceable = kind === 'docx' || kind === 'xlsx'
    if (!kind) {
      onError?.(i18n.t('ooxml.unknownExt', { defaultValue: '不认识这种后缀：' }) + name)
      return
    }
    let cancelled = false
    let created: OoxmlViewerLike | null = null
    let watchdog: number | undefined
    // 滚动过程中顶页一直在变，隔一会儿主动报一次（工具条那行读数才跟得上）
    let timer: number | undefined

    const boot = async () => {
      try {
        // **加载看门狗**。引擎的重活在 worker 里，但它会把「部分排版」不停推回主线程，
        // 重的文档上这条消息流足以把界面拖住。
        //
        // ⚠️ **超时必须“抛”，不能只是把渲染器拆掉就完事**——上一版就是那么写的：拆了却不让
        // `await v.load()` 结束，于是 `load` 永不返回、`catch` 永不执行、界面一直转圈，
        // 用户看到的就是「偶尔能预览，偶尔一直卡着」（2026-10-04）。
        // 现在用 `Promise.race`：超时抛 `PREVIEW_TIMEOUT` → 走下面那条 catch → 出人话。
        const loadGuarded = (fn: () => Promise<unknown>): Promise<unknown> =>
          Promise.race([
            fn(),
            new Promise<never>((_, reject) => {
              watchdog = window.setTimeout(() => reject(new Error('PREVIEW_TIMEOUT')), PREVIEW_LOAD_TIMEOUT_MS)
            }),
          ])
        // 按格式**分开动态 import**：看 docx 的人不该下载另外两个解析器（每个 ~1.8 MB 的 .wasm）。
        host.replaceChildren()
        setBooting(true)
        // **截取**：docx 与 xlsx 都要（两条路各自按段/按行截），放在这里是为了让所有入口共用。
        // 其余格式（pptx / csv-tsv）实测不会卡：引擎自带资源策略，超了当场干净拒绝。
        const preparedBytes = isSliceable ? (await maybeSliceForPreview(bytes, name)).bytes : bytes
        if (cancelled) return
        if (kind === 'docx') {
          // **截取 + 预检，都在这里做**——放在 `OoxmlView` 内部而不是各个调用方，
          // 是为了让**所有入口**共用同一条规矩（主预览、版本历史弹窗、以后新加的）。
          // 只挂在主预览上过一次事：同一个文件换个入口进来就绕过截取，表现正是
          // 「偶尔能预览、偶尔一直卡着」（用户 2026-10-04）。
          //
          // ① **截取**：太长就切出前面一段 + 末页一句提示（`docx_slice` 那套，原文件不动）。
          // ② **预检**：截完仍超限（或截取失败）才拒绝——量不出来（`null`）照常预览，
          //    预检只负责省一次卡顿，不负责挡文件。
          const paras = await docxParagraphCount(preparedBytes)
          if (cancelled) return
          if (paras !== null && paras > DOCX_PARAGRAPH_LIMIT) {
            onError?.(previewTooComplexText())
            return
          }
          const { DocxScrollViewer } = await import('@silurus/ooxml/docx')
          if (cancelled) return
          const v = new DocxScrollViewer(host, { math })
          created = v as unknown as OoxmlViewerLike
          await loadGuarded(() => v.load(preparedBytes))
        } else if (kind === 'pptx') {
          const { PptxScrollViewer } = await import('@silurus/ooxml/pptx')
          if (cancelled) return
          const v = new PptxScrollViewer(host, { math })
          created = v as unknown as OoxmlViewerLike
          await loadGuarded(() => v.load(bytes))
        } else if (kind === 'sheet-text') {
          const { XlsxSheetViewer, XlsxWorkbook } = await import('@silurus/ooxml/xlsx')
          if (cancelled) return
          const canvas = document.createElement('canvas')
          // 画布铺满宿主：查看器按 canvas 的 CSS 尺寸算适配比例（不给就是 300x150 的默认值）
          canvas.style.cssText = 'display:block;width:100%;height:100%'
          host.replaceChildren(canvas)
          const ext = name.split('.').pop()?.toLowerCase()
          const format = ext === 'tsv' ? 'tsv' : 'csv'
          // CSV/TSV 与工作簿同一口径：先载入 workbook 模型 → 按内容自适应列宽 → 交给查看器。
          // `loadDelimitedText` 在类型里是 private，但运行时是公开 static（XlsxSheetViewer.load 内部就走它）。
          const loader = XlsxWorkbook as unknown as {
            loadDelimitedText: (
              src: ArrayBuffer,
              opts: Record<string, unknown>,
              fmt: { format: string },
            ) => Promise<XlsxWorkbook>
          }
          const wb = (await loadGuarded(() =>
            loader.loadDelimitedText(bytes, { math }, { format }),
          )) as XlsxWorkbook
          if (cancelled) {
            wb.destroy()
            return
          }
          await autoFitColumnWidths(wb)
          if (cancelled) {
            wb.destroy()
            return
          }
          wbRef.current = wb
          const v = XlsxSheetViewer.fromWorkbook(canvas, wb)
          created = v as unknown as OoxmlViewerLike
          // fromWorkbook 的 sheet 档只装 workbook、不主动排版（composite 档才会自激活）；
          // 这里补一次 goToSheet + 把查看器从 canvas 到宿主的祖先链全部拉成 100% + relayout。
          // 库把 canvas 包进一层固定像素宽的 wrapper（建好后 1196px），容器（全屏 1894px）变宽它不跟；
          // 公开 API 没有改 wrapper 尺寸的入口，只能在 canvas 的祖先链上把 width/height 改回 100%。
          const sizeToHost = async () => {
            const canvas = v.canvasElement
            // canvas 自身也被库写成了像素宽（1196px 内联样式），只改祖先不够
            if (canvas) {
              canvas.style.width = '100%'
              canvas.style.height = '100%'
            }
            let el: HTMLElement | null = canvas?.parentElement ?? null
            while (el && el !== host) {
              el.style.width = '100%'
              el.style.height = '100%'
              el = el.parentElement
            }
            await v.relayout().catch(() => undefined)
          }
          await v.goToSheet(0).catch(() => undefined)
          await sizeToHost()
          // 进全屏 / 开关侧栏后容器会变宽：跟着容器重新铺满
          if (typeof ResizeObserver === 'function') {
            resizeObsRef.current?.disconnect()
            window.clearTimeout(resizeTimerRef.current)
            const ro = new ResizeObserver(() => {
              window.clearTimeout(resizeTimerRef.current)
              resizeTimerRef.current = window.setTimeout(() => {
                void sizeToHost()
              }, 150)
            })
            ro.observe(host)
            resizeObsRef.current = ro
          }
        } else {
          // 工作簿那条路自己管 canvas + 工作表 tab 条，直接接管宿主容器
          const { XlsxWorkbook, XlsxViewer } = await import('@silurus/ooxml/xlsx')
          if (cancelled) return
          const rows = await xlsxRowCount(preparedBytes)
          if (cancelled) return
          if (rows !== null && rows > XLSX_ROW_LIMIT) {
            onError?.(previewTooComplexText())
            return
          }
          // 先载入 workbook 模型、按内容自适应列宽，再交给查看器（见 autoFitColumnWidths 注释）
          const wb = (await loadGuarded(() => XlsxWorkbook.load(preparedBytes, { math }))) as XlsxWorkbook
          if (cancelled) {
            wb.destroy()
            return
          }
          await autoFitColumnWidths(wb)
          if (cancelled) {
            wb.destroy()
            return
          }
          wbRef.current = wb
          const v = XlsxViewer.fromWorkbook(host, wb)
          created = v as unknown as OoxmlViewerLike
        }
        if (watchdog !== undefined) window.clearTimeout(watchdog)
        if (cancelled) {
          created.destroy?.()
          return
        }
        viewerRef.current = created
        publish()
        // ⚠️ **兜底撤加载态**：上面 `publish()` 里"拿到页数才撤"那条是给 **docx** 设的——
        //    **工作表查看器压根不报页数**（`pageCount` 恒 0），只靠那条，xlsx 的加载态**永远不撤**
        //    （2026-10-04 实测：canvas 都画出来了，遮罩还盖在上面）。
        //    这里等两帧再撤，让第一屏先画出来；两条路谁先到算谁。
        requestAnimationFrame(() => requestAnimationFrame(() => setBooting(false)))
        // 有些格式 `load()` 返回时还没排出页数，那就不撤——等 publish 拿到 total 再撤（见下）

        timer = window.setInterval(publish, 600)
      } catch (e) {
        if (watchdog !== undefined) window.clearTimeout(watchdog)
        // 超时/失败都要**真的把引擎停掉**：`destroy()` 会 terminate 掉 worker，
        // 否则它在后台继续烧 CPU 推消息，界面照样被拖（而且下一次预览又要跟它抢）。
        // 注意 `load()` 本身在超时后仍在跑，我们**取消不了**它——只能拆渲染器，
        // 这也是唯一真正停得下来的办法。
        try {
          created?.destroy?.()
        } catch {
          /* 拆不掉也不算错：至少已经把错误报出去了 */
        }
        // 借来的工作簿也一起拆（fromWorkbook 不会替我们销毁它）
        try {
          wbRef.current?.destroy()
        } catch {
          /* ignore */
        }
        wbRef.current = null
        resizeObsRef.current?.disconnect()
        resizeObsRef.current = null
        window.clearTimeout(resizeTimerRef.current)
        created = null
        setBooting(false)
        // ⚠️ **不能把引擎原文弹出去**——那正是用户看到的那句 `NON_CONVERGENCE: paragraph
        // acquisition exceeded the operational miss budget 25000`。一律过一遍人话映射；
        // 认不出的退回兜底文案，也绝不漏内部串。
        if (!cancelled) onError?.(previewErrorText(e))
      }
    }
    void boot()

    return () => {
      cancelled = true
      if (watchdog !== undefined) window.clearTimeout(watchdog)
      if (timer !== undefined) window.clearInterval(timer)
      const v = viewerRef.current ?? created
      viewerRef.current = null
      try {
        v?.destroy?.()
      } catch {
        /* 卸载时尽力而为 */
      }
      // 借来的工作簿由本组件销毁（查看器的 destroy 不管它）
      try {
        wbRef.current?.destroy()
      } catch {
        /* ignore */
      }
      wbRef.current = null
      resizeObsRef.current?.disconnect()
      resizeObsRef.current = null
      window.clearTimeout(resizeTimerRef.current)
    }
    // bytes/name 变了就整块重挂（与旧的两条路同规矩）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bytes, name])

  return (
    <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex' }}>
      <div ref={hostRef} className="ooxml-host" style={{ flex: 1, minHeight: 0, overflow: 'hidden' }} />
      {/* ⚠️ 加载态必须是宿主的**兄弟**、不能塞进宿主里：引擎一挂载就 `host.replaceChildren()`，
          塞进去会被整批清掉。这里用绝对定位盖在上面，引擎画出来（拿到页数）就撤。 */}
      {booting && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            background: '#fff',
            color: '#86909c',
            fontSize: 12,
          }}
        >
          <LogoLoading />
          <span>{i18n.t('ooxml.loading', { defaultValue: '正在打开…' })}</span>
        </div>
      )}
    </div>
  )
}

/** 动态壳：真正的库在 `OoxmlView` 里静态 import，这一层只负责把它切进独立 chunk。 */
export function LazyOoxmlView(props: {
  bytes: ArrayBuffer
  name: string
  handleRef?: RefObject<PreviewToolHandle | null>
  onToolState?: (s: PreviewToolState) => void
  onError?: (message: string) => void
}) {
  const [Comp, setComp] = useState<typeof OoxmlView | null>(null)
  useEffect(() => {
    void import('./OoxmlView').then((m) => setComp(() => m.OoxmlView))
  }, [])
  return Comp ? <Comp {...props} /> : null
}
