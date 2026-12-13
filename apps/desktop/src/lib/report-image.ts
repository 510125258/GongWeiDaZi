/** 报表 → PNG 长图（设计稿 §13.3 第三层：内部/敏感资料的「发群里看」）。
 *
 *  为什么不把已有的 HTML 快照截图：SVG `<foreignObject>` 那条路在 Chromium 上根本走不通 ——
 *  foreignObject 里的子资源（含 data: URI 的 `<img>`）一律不加载，整张 SVG 直接 onerror；
 *  而且带 foreignObject 的 SVG 画进 canvas 会污染画布，`toDataURL` 必抛异常。
 *  加 html2canvas 之类的依赖能绕开，但为了一个按钮不值得。
 *
 *  所以这里按屏幕端那套布局常量重画一遍。图本身不是重画的：echarts 用**同一份**
 *  `chartOption` 离屏渲染后把位图贴进来，与屏幕上、与 HTML 快照同源。
 *
 *  版面与 report-export.ts 的快照 CSS 一一对应（逐条注释标了出处），改动要两边一起改。
 */
import echarts from './echarts-runtime'
import { REPORT_G, geometryOfDoc, type PageGeometry } from './artifact-geometry'
import {
  EMPTY_CELL,
  FOOT_MT,
  FOOTER_LINE_H,
  FOOTER_PAD,
  PAGE_NAME_H,
  PAGE_NAME_MB,
  TABLE_BODY_FONT,
  TABLE_HEAD_FONT,
  TABLE_HEAD_H,
  TABLE_PADX,
  SUBTOTAL_LABEL_CELL,
  TOTALS_LABEL_CELL,
  WM_ALPHA,
  WM_ANGLE_DEG,
  WM_CELL_H,
  WM_CELL_W,
  WM_SIZE_PX,
  chartOption,
  footerBlockH,
  gridRows,
  pageImageHeight,
  reportImageHeight,
  splitColumns,
  tableMetrics,
  wmTile,
  type CellValues,
  type ReportWatermark,
  type TableRenderRow,
} from './report-chart'
import { COMPARE_LABELS, COMPARE_TITLE, compareBoxOf, compareCellText, compareModel, compareOf, compareStyleOf, compareTint, compareToneAt, kpiBadge, kpiProgress, kpiShare, type CompareBarRect, type CompareBarRole, type CompareLabels, type CompareRow } from './report-compare'
import { DEFAULT_LANG } from '@gongweidazi/shared'
import { formatsWithDefaultAll, HEAD_GAP, HEAD_SUB_GAP, HEAD_SUB_H, HEAD_TITLE_H, KPI_BADGE_LIFT, KPI_BAR, KPI_GAP, KPI_TEXT, KPI_TIERS, SPARK, headPxOf, headSpecOf, kpiLabelOf, kpiSpecOf, pivotValues, sparkDot, sparkPoints, tableRenderRows, visibleTableValues } from './report-cell'
import { fitTableHeights } from './report-auto-height'
import { assertExhaustive, cardLookOf, hasCardShell } from './report-component-types'
import { visiblePages } from './report-drill'
import type { SnapshotValues } from './report-export'
import { themeOfDoc, type ReportTheme } from './report-theme'
import { imageFitOf, imagePlacement, imageSrcOf } from './report-picture'
import { BAR_ALPHA, ICON_BOX, ICON_GAP, ICON_PATHS, ICON_W, accentOf, cellText, iconColor, kpiStyle, rgbaOf, shadowColorOf, tableStyles, type FormatIcon } from './report-format'
// 新版式件 / 数据展示件 / 组合卡（2026-10-13）的**判据**住在 `report-extra.ts`，
// 与 HTML 面共用同一份——这一面只把它翻成 canvas 的落笔。
import { chartTableResult, chartTableSpecOf, dividerSpecOf, headingSpecOf, metricGroupSpecOf, progressSpecOf, rankSpecOf } from './report-extra'
// `canvasFont as font`：本文件里几十处 `font(spec)` 是「字号串 + 字体栈」那个拼法，
// 算法搬去了共用的文字层（文档的长图那一面也要用同一份断行与量宽），这里只留个本地名。
import { TEXT_TIERS, alignOf, canvasFont as font, ellipsis, halfLeadOf, isBareText, renderTextVars, textRichOf, textVarsOf, tierOf, valignOf, wrapText, wrapTextRich, TEXT_PARA_GAP_EM, type ReportTextVars, type RichLine } from './report-text'
import { PANEL_PADX, PANEL_RADIUS_PX, PANEL_TITLE_LINE, PANEL_TITLE_PX, PANEL_TITLE_RADIUS_PX, framePx, headerBandPx, panelFrames, placementOf, rectPx, type PanelFrame } from './report-panels'
import { ROW_PITCH } from './report-layout'
import type { DatasetQueryResult, ReportAlign, ReportCardStyle, ReportComponent, ReportDoc, ReportPage } from './office-client'

/** 卡片与页面的颜色全部来自报表主题（`report-theme.ts`）——与快照 CSS（report-export.ts）、
 *  屏幕（`ReportCanvas.tsx` 的 `Cell`）同一份取值。**字号行高一律不走主题**：下面那些 `Math.round(13*1.57)` /
 *  `28px` / `headH` / `rowH` 是按今天这套尺寸量出来的，动了它长图高度与裁剪就跟着漂。
 *  文本块那四种档位的字号在 `report-text.ts` 的表里（也不是主题的一部分）。 */

const LINE = 1.57

/** 半截行距。算式在共用的文字层（`report-text.halfLeadOf`），这里只补上**报表**的缺省行高
 *  ——文档那一族给的是 1.6，所以那个缺省不能长在共用层里。 */
const halfLead = (fontSize: number, lineHeight = LINE) => halfLeadOf(fontSize, lineHeight)

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image()
    img.onload = () => res(img)
    img.onerror = () => rej(new Error('chart image load failed'))
    img.src = src
  })
}

/** 图表位图：离屏建一个同尺寸实例，取完位图立刻销毁。
 *  `animation:false` 是必须的 —— 否则 getDataURL 抓到的是动画中间帧。
 *  `lang` 一路透传给 `chartOption`（图型里那些内置文字的语言，见那里的注释）：位图与屏幕上
 *  那张必须是同一种语言，否则同一份报表换个出口就换一批星期名。
 *
 *  **尺寸由调用方给**（D3.6）：离屏那一格的宽是**本层**的（窗口里的子卡要按父的内容区算），
 *  自己拿 `cellWidth(comp.layout.w)` 会按页的宽建一张再缩着贴进小格子——图里的字跟着缩小，
 *  与 HTML 面同格的字不一样大。 */
async function chartBitmap(
  comp: ReportComponent,
  result: DatasetQueryResult,
  theme: ReportTheme,
  lang: string,
  cellW: number,
  cellH: number,
  /** 这一族的倍图（`PageGeometry.scale`）。位图这一面唯一的读者，缺省是报表那档。 */
  scale: number = REPORT_G.scale,
  /** 图例水平对齐的**报表级**那一档（`report.legendAlign`，2026-10-16）：与 `headAlign` 同一条来路。 */
  legendAlign?: ReportAlign,
): Promise<HTMLImageElement> {
  const w = Math.round(cellW) - 24 // .cell 的左右内边距 12px
  // 与 `Cell` 里 EChart 的 height 同式（`report-export.chartBoxPx`），**还要扣掉卡片头那一截**：
  // 图是定高的，头占的那几行只能从它这儿出，不扣就是头把图顶出卡片、底下那行刻度被裁。
  const h = cellH - 40 - headPxOf(comp)
  const host = document.createElement('div')
  host.style.cssText = `position:fixed;left:-20000px;top:0;width:${w}px;height:${h}px`
  document.body.appendChild(host)
  try {
    const chart = echarts.init(host, undefined, { width: w, height: h, renderer: 'canvas' })
    chart.setOption({ ...chartOption(comp, result, theme, lang, { legendAlign }), animation: false })
    // 让出两帧等它画完（echarts 的渲染是排队的，setOption 返回时位图还没上屏）
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
    const url = chart.getDataURL({ type: 'png', pixelRatio: scale, backgroundColor: theme.page.cardBg })
    chart.dispose()
    return await loadImage(url)
  } finally {
    host.remove()
  }
}

/** 落一行字。`fontSpec` 是「字重 + 字号」那半截，字体栈由共用的 `font`（`report-text.canvasFont`）
 *  补上——量宽与画上去必须是同一串。给了 `maxWidth` 就走省略号那一档（**单行**的场合）。 */
function text(
  ctx: CanvasRenderingContext2D,
  s: string,
  x: number,
  y: number,
  fontSpec: string,
  color: string,
  maxWidth?: number,
) {
  ctx.font = font(fontSpec)
  ctx.fillStyle = color
  ctx.fillText(maxWidth == null ? s : ellipsis(ctx, s, maxWidth), x, y)
}

/** **卡片头**（大标题 / 小标题）画在画布上，返回**它占掉的高**（px）——调用方拿这个数把自己的
 *  内容区往下挪、把自己的高减掉。它与 `report-cell.headPxOf` **算的是同一个数**（那一份给
 *  定高的正文用：图的容器、打印页那张位图）。
 *
 *  这一面是**手绘**的（不是把 HTML 转成像素），所以头的落笔得自己写一份；字号/行盒/两道缝
 *  取的是 `report-cell` 里 `HEAD_*` 那一组常量——与 HTML 面、设计器面**同一组数**。
 *  各写一份的症状是「导出里标题比屏幕上矮一像素、图底下那行刻度被裁」。
 *
 *  🔴 **2026-10-14 补的**：用户报的是**另一个面**（预览里加了标题不显示 —— HTML 面漏了
 *  `chart`/`text`/`image` 三型），顺着查的时候发现**这一面整面都没画过头**（连 kpi/表格也没有），
 *  于是「导出 PNG/PDF，标题没了」是同一个病。两处一起修。
 *
 *  ⚠️ 落笔前后 `save`/`restore`：它会把 `ctx.textAlign` 设成头自己的那一档，而下面那些画法
 *  大多按缺省的左对齐落笔——不还原的话，「居中标题 + 紧跟着一张表」那张表的正文会整体跑偏。 */
function headOnCanvas(
  ctx: CanvasRenderingContext2D,
  comp: ReportComponent,
  x: number,
  y: number,
  w: number,
  theme: ReportTheme,
  fallbackAlign: ReportAlign = 'left',
): number {
  const head = headSpecOf(comp, fallbackAlign)
  if (!head) return 0
  // 与指标卡那一支同款：先定锚点，再逐行落笔（`text` 的 x 在有 `textAlign` 时就是那个锚点）
  const anchor = head.align === 'center' ? x + w / 2 : head.align === 'right' ? x + w : x
  const line = (s: string, top: number, fontSpec: string, px: number, lh: number, color: string) => {
    ctx.textAlign = head.align
    // 行盒顶 → 基线那一截由共用的 `halfLead` 算（与文本块那一支同一个算式）
    text(ctx, s, anchor, top + halfLead(px, lh), fontSpec, color, w)
  }
  ctx.save()
  let ty = y
  if (head.title) {
    line(head.title, ty, '600 14px', 14, HEAD_TITLE_H / 14, theme.page.text)
    ty += HEAD_TITLE_H
  }
  if (head.subtitle) {
    ty += HEAD_SUB_GAP
    line(head.subtitle, ty, '12px', 12, HEAD_SUB_H / 12, theme.page.muted)
    ty += HEAD_SUB_H
  }
  ctx.restore()
  return ty - y + HEAD_GAP
}

/** 指标卡（画布版）。这一面**一个字都不判**「该不该有」——文本全来自那几处共用的模型
 *  （`kpiLabelOf` 的标题 / `cellText` 的数值 / `kpiBadge` 的徽标 / `kpiProgress` 的达成率），
 *  版面那几个数全来自同一批常量（`KPI_TIERS` / `KPI_TEXT` / `KPI_GAP` / `KPI_BAR` /
 *  `SPARK`，HTML 那一面的 CSS 读的也是它们）。四个面各判一次的话，症状是「屏幕上有达成率、
 *  长图上没有」，而那种差没人会当成 bug 去查——只会当成「导出不完整」。
 *
 *  **整块（含达成率那条与迷你趋势）一起参与垂直对齐**：`valign` 摆的是这一整块，
 *  与 HTML 那条 `justify-content` 同一条。 */
function kpiCell(
  ctx: CanvasRenderingContext2D,
  comp: ReportComponent,
  result: CellValues | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  theme: ReportTheme,
  labels: CompareLabels,
) {
  const c = theme.page
  const spec = kpiSpecOf(comp)
  const { measures, rows } = splitColumns(result)
  const mi = measures[0]
  const label = kpiLabelOf(comp, result)
  const value = mi === undefined ? '' : rows[0]?.[mi]
  // 显示文本走**同一个入口**（`cellText`）：kpi 的格式不写 `col`，日期与数字在这里分派一次，
  // 与屏幕、快照、PPT 那几个面用的是同一份实现——不然同一张卡在导出的长图上是库里的原样
  const valueText = cellText(value, comp)
  const t = KPI_TIERS[spec.tier]
  const box = KPI_TEXT[spec.tier]
  const lift = KPI_BADGE_LIFT[spec.tier]
  const anchor = spec.align === 'center' ? x + w / 2 : spec.align === 'right' ? x + w : x
  /** 单独一行的那几段（堆叠下的标签、达成率那句）落笔：`top` 是它那一行的行盒顶，
   *  `halfLead` 把行盒顶推回 `textBaseline:'top'` 该落笔的地方。给 `maxWidth` 就是省略号那一档。 */
  const line = (s: string, top: number, fontSpec: string, px: number, lh: number, color: string, maxWidth = w) => {
    ctx.textAlign = spec.align
    text(ctx, s, anchor, top + halfLead(px, lh), fontSpec, color, maxWidth)
  }
  // 涨跌徽标（T8）：配了对照（含 `const` 那种手填目标）才有——`kpiBadge` 不给就是 null
  const badge = kpiBadge(comp, result)
  // 对照说明（G2）：`baseline.label`（「较上月」）。**只在徽标在的时候出**——一句话孤零零挂着，
  // 读者会以为这是一个还没填完的槽位。字号跟徽标、颜色走辅助色（见 `kpiHtml` 同一条注释）。
  const vs = badge ? compareOf(comp).baseLabel : undefined
  const inline = spec.arrange === 'inline'
  /** 数值那一行 = **一串段**（（标签）+ 数值 +（对照说明）+（徽标））。
   *
   *  按一串摆而不是逐枚贴边定位：居中和右对齐下徽标得跟着数值走，各自按边摆会跑到卡片外面。
   *  `dy` 是相对数值那一枚 em 盒顶的位移：徽标与对照说明按 `KPI_BADGE_LIFT` 往上抬
   *  （T8 量出来的那个数，与 HTML 的 `vertical-align` 同一条），标签按两枚 em 盒**互相居中**
   *  （同排那一行里两个字号差一大截，按顶对齐会让小的那颗看着往下坠）。 */
  const segs: { s: string; fontSpec: string; color: string; dy: number; gap: number; shrink?: boolean }[] = []
  if (inline && spec.arrange !== 'valueOnly') {
    segs.push({ s: label, fontSpec: `${t.label}px`, color: c.muted, dy: (t.value - t.label) / 2, gap: 0 })
  }
  segs.push({
    s: valueText,
    fontSpec: `600 ${t.value}px`,
    color: kpiStyle(comp, result, theme)?.color ?? c.text,
    dy: 0,
    gap: inline && segs.length ? 8 : 0,
    shrink: true,
  })
  if (vs) segs.push({ s: vs, fontSpec: `${t.label}px`, color: c.muted, dy: -lift, gap: 8 })
  if (badge) {
    segs.push({
      s: badge.text,
      fontSpec: `600 ${t.label}px`,
      color: badge.tone ? theme.tone[badge.tone] : c.muted,
      dy: -lift,
      gap: 8,
    })
  }
  const segW = (sg: (typeof segs)[number]) => {
    ctx.font = font(sg.fontSpec)
    return ctx.measureText(sg.s).width
  }
  const totalW = () => segs.reduce((s, sg) => s + sg.gap + segW(sg), 0)
  // 装不下时**只从数值那一枚里扣**（省略号）：徽标被挤掉的话「比上期怎么样」这件事就没了，
  // 而那正是作者配对照的理由。其余几段照原样留着。
  let total = totalW()
  if (total > w) {
    const vi = segs.findIndex((sg) => sg.shrink)
    const rest = total - segW(segs[vi])
    ctx.font = font(segs[vi].fontSpec)
    segs[vi].s = ellipsis(ctx, segs[vi].s, Math.max(0, w - rest))
    total = totalW()
  }
  const from = spec.align === 'center' ? x + (w - total) / 2 : spec.align === 'right' ? x + w - total : x
  const drawValue = (top: number) => {
    // 数值那一枚的 **em 盒顶**：其余几段按各自的 `dy` 从它挪
    const emTop = top + halfLead(t.value, 1.2)
    let cx = from
    ctx.textAlign = 'left'
    for (const sg of segs) {
      cx += sg.gap
      text(ctx, sg.s, cx, emTop + sg.dy, sg.fontSpec, sg.color)
      cx += segW(sg)
    }
  }
  const blocks: { h: number; draw: (top: number) => void }[] = []
  if (inline) {
    // 同排：两枚同属一个行块，块高就是数值那一枚的行盒高
    blocks.push({ h: box.value, draw: drawValue })
  } else {
    if (spec.arrange !== 'valueOnly') {
      blocks.push({ h: box.label, draw: (top) => line(label, top, `${t.label}px`, t.label, LINE, c.muted) })
    }
    blocks.push({ h: box.value, draw: drawValue })
  }
  // 达成率（G3）：口径全在 `kpiProgress` 里（四个渲染面都读它），`null` 就是**整行不画**。
  // **这一行不随 align 走**：它是一条尺子加一个读数，尺子铺满卡片宽度才读得出「80% 有多长」
  // （与 HTML 那面 `.kpi-bar { flex: 1 1 auto }` 同一条），所以它永远从左端起。
  const rate = spec.progress ? kpiProgress(comp, result, labels) : null
  if (rate) {
    blocks.push({
      h: box.rate,
      draw: (top) => {
        const fontSpec = `600 ${t.label}px`
        ctx.font = font(fontSpec)
        const tw = ctx.measureText(ellipsis(ctx, rate.text, w)).width
        ctx.textAlign = 'left'
        text(ctx, rate.text, x, top + halfLead(t.label, LINE), fontSpec, theme.tone[rate.tone], w)
        const bx = x + tw + KPI_BAR.gap
        const bw = Math.max(0, x + w - bx)
        const by = top + (box.rate - KPI_BAR.h) / 2
        ctx.save()
        // 底槽：页面辅助色的一层淡版（与 HTML 那面 `rgbaOf(theme.page.muted, 0.18)` 同一个数）。
        // 它只是尺子，不是读数——所以不是主题的一部分，也不给任意色值。
        ctx.beginPath()
        ctx.roundRect(bx, by, bw, KPI_BAR.h, KPI_BAR.h / 2)
        ctx.fillStyle = c.muted
        ctx.globalAlpha = 0.18
        ctx.fill()
        ctx.globalAlpha = 1
        // **条长夹在 0..1、读数不夹**（见 `KpiRate.ratio`）：128% 印在字上、条画满就够了
        ctx.beginPath()
        ctx.roundRect(bx, by, bw * Math.min(1, Math.max(0, rate.ratio)), KPI_BAR.h, KPI_BAR.h / 2)
        ctx.fillStyle = theme.tone[rate.tone]
        ctx.fill()
        ctx.restore()
      },
    })
  }
  // 占比（G4）：口径全在 `kpiShare` 里（四个渲染面都读它），`null` 就是**整行不画**。
  // 与上面那条达成率不同，它**只有一句读数、没有尺子**，所以**跟着 align 走**（`line` 那一处
  // 已经把 `spec.align` 吃进去了）——一条半宽的尺子读不出「80% 有多长」，而一句「占比 32.5%」
  // 摆在中间就是它该在的地方。
  const share = spec.share ? kpiShare(result, labels) : null
  if (share) {
    blocks.push({ h: box.share, draw: (top) => line(share.text, top, `${t.label}px`, t.label, LINE, c.muted) })
  }
  // 迷你趋势（T9 + G5）：坐标就是 `sparkPoints` 那一份归一化点，这里只映射到自己的盒子。
  // 面积与折线**共用同一份点**，所以两层永远贴着；断开处（`null`）两层一起断。
  const pts = result?.spark?.values.length ? sparkPoints(result.spark.values) : []
  if (pts.length) {
    const dot = sparkDot(pts)
    blocks.push({
      h: SPARK.gap + SPARK.h,
      draw: (top) => {
        const by = top + SPARK.gap
        const px = (p: readonly [number, number]) => x + p[0] * w
        const py = (p: readonly [number, number]) => by + p[1] * SPARK.h
        ctx.save()
        ctx.strokeStyle = c.muted
        ctx.fillStyle = c.muted
        ctx.lineWidth = 2 // SVG 那一面写的是 stroke-width="2"
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        // 面积：一段连续的点各闭合一次（收到盒子底边）。连起来画会把「那一期没有数」
        // 涂成「跌到底再弹回来」——本仓最贵的那类错。
        ctx.globalAlpha = SPARK.alpha // 与 SVG 那个 fill-opacity 同一个数
        ctx.beginPath()
        let run: [number, number][] = []
        const flush = () => {
          if (run.length >= 2) {
            ctx.moveTo(px(run[0]), by + SPARK.h)
            for (const p of run) ctx.lineTo(px(p), py(p))
            ctx.lineTo(px(run[run.length - 1]), by + SPARK.h)
            ctx.closePath()
          }
          run = []
        }
        for (const p of pts) {
          if (!p) {
            flush()
            continue
          }
          run.push(p)
        }
        flush()
        ctx.fill()
        ctx.globalAlpha = 1
        ctx.beginPath()
        let open = false
        for (const p of pts) {
          if (!p) {
            open = false
            continue
          }
          if (open) ctx.lineTo(px(p), py(p))
          else ctx.moveTo(px(p), py(p))
          open = true
        }
        ctx.stroke()
        // 末点那枚圆点（G5）。SVG 那一面是「零长度路径 + round 端帽」（那边横向拉伸会把
        // 一枚圆拉成椭圆，所以不能直接画 circle），这里就是一枚实心圆——半径同一个 `SPARK.dot`。
        if (dot) {
          ctx.beginPath()
          ctx.arc(px(dot), py(dot), SPARK.dot, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.restore()
      },
    })
  }
  // 整块（含条与趋势）在 `h` 里摆上/中/下：`.kpi` 的 `justify-content` 摆的也是整块
  const bodyH = blocks.reduce((s, b) => s + b.h, 0) + KPI_GAP * Math.max(0, blocks.length - 1)
  let top = spec.valign === 'top' ? y : spec.valign === 'bottom' ? y + h - bodyH : y + (h - bodyH) / 2
  for (const b of blocks) {
    b.draw(top)
    top += b.h + KPI_GAP
  }
  // 这一面别处都假定文字是左对齐的（每个函数收尾都归位），改过就归位
  ctx.textAlign = 'left'
}

/** 图标集那五个（C2）在画布上的落笔：**同一串 `d`**（`ICON_PATHS`），按 `ICON_W/ICON_BOX`
 *  缩放到格子里的那一格大小。用 `Path2D` 而不是自己 `moveTo/lineTo`：形状只有一处定义，
 *  HTML 那一面拼 `<path d="…">`、这一面喂同一串给 `Path2D`，两面画出来的必然是同一个形状。 */
function drawIcon(ctx: CanvasRenderingContext2D, icon: FormatIcon, dx: number, dy: number, theme: ReportTheme): void {
  const d = ICON_PATHS[icon]
  if (!d) return
  ctx.save()
  ctx.translate(dx, dy)
  ctx.scale(ICON_W / ICON_BOX, ICON_W / ICON_BOX)
  ctx.fillStyle = iconColor(icon, theme)
  ctx.fill(new Path2D(d))
  ctx.restore()
}

function tableCell(
  ctx: CanvasRenderingContext2D,
  comp: ReportComponent,
  result: DatasetQueryResult | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  empty: string,
  totalsLabel: string,
  subtotalLabel: string,
  theme: ReportTheme,
) {
  const c = theme.page
  // 列显隐在**这一层之前**就摘掉（`visibleTableValues`）：`tableRenderRows` / `tableMetrics` /
  // `tableStyles` 三处都按下标对齐 `columns`，各面各摘一次的话长图里的列宽与色阶会整片错位。
  // 透视紧接着折一次（`pivotValues`）——它改的是列清单本身，所以必须排在这三处之前。
  const { values, groups } = pivotValues(comp, visibleTableValues(comp, result), totalsLabel)
  const cols = values?.columns ?? []
  if (!cols.length) {
    text(ctx, empty, x, y + halfLead(12), '12px', c.muted)
    return
  }
  // 行序与格子里的文本全交给 `tableRenderRows`（**四个面共用那一份**），这里只负责落笔。
  // 合计那一行**占一行高、也占列宽**（比所有数据格都宽的合计值要被省略号吃掉的话，读者会以为
  // 合计算错了）。零行时那条函数本来就不排合计，与另外几个面同一条。
  const entries = tableRenderRows(values, comp, subtotalLabel, totalsLabel)
  // 条件格式按**整列**算再按下标取：卡片只画得下前几行，但色阶的定义域不是「看得见的那几行」，
  // 否则长图里这一列的色与屏幕、与快照都会不一样。
  // **排在最前面**（C2）：下面那个 `tableMetrics` 要按它判「这一列带不带图标」（图标占宽，
  // 见那一处），而列宽又是在 `tableMetrics` 里定的——顺序反过来就得先量一次再重排。
  const styles = tableStyles(comp, values, theme)
  // 「排得下几行、每列多宽」不在这一层决定：`tableMetrics` 是画布与 PPTX 计划共用的判据，
  // 测量器把 ctx 借给它（它会顺手改 ctx.font，下面每处落笔前都自己重设，不受影响）。
  // 数字格式在 `tableRenderRows` 里就落进文本了 —— 列宽按那个文本量，
  // 所以「2 位小数」既改显示也改宽度，不会出现「按 4 位留的宽、印出来只有 2 位」。
  // 开了小计的表还会在**整组**上停（`groupCut`）：从组中间切下去会给出「有明细、没小计」的假象。
  const m = tableMetrics(entries, cols, w, h, (s, spec) => {
    ctx.font = font(spec)
    return ctx.measureText(s).width
  }, groups,
  // 带图标的那几列要多占一格（C2）：图标在文字前面，是行内的一块——HTML 那一面由浏览器的
  // auto 布局自己让出来，这一面得自己加（同一个常数，理由见 `tableMetrics` 那段）。
  // 判据是**这一列有没有任何一格带图标**（不是「看得见的那几行」）：这一列的宽度只算一次，
  // 按可见行判会随卡片高度忽宽忽窄，而列宽在读者眼里是这张表的样子。
  (j) => ((styles[j] ?? []).some((s) => s?.icon) ? ICON_W + ICON_GAP : 0))
  const PADX = TABLE_PADX
  const headH = m.headH
  const rowH = m.rowH
  const widths = m.colWidths
  const xs: number[] = []
  widths.reduce((acc, cw, i) => {
    xs[i] = acc
    return acc + cw
  }, 0)

  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h) // .scroll { overflow: auto } —— 超长表格按卡片裁切
  ctx.clip()

  ctx.fillStyle = c.headBg
  ctx.fillRect(x, y, w, headH)
  ctx.strokeStyle = c.cardBorder
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(x, y + headH - 0.5)
  ctx.lineTo(x + w, y + headH - 0.5)
  ctx.stroke()
  ctx.font = font(TABLE_HEAD_FONT)
  ctx.fillStyle = c.text
  /** 表头一行文字的基线：两行表头时第二行整体下移一个表头行高 */
  const hy = (line: number) => y + line * TABLE_HEAD_H + 6 + halfLead(13)
  if (groups) {
    // 透视表的表头两行（见 `tableMetrics`）：**行轴那几格垂直居中贯穿两行**（就是 HTML 里
    // `rowspan="2"` 的样子），列轴每组印**一次**组名、居中骑在它那几列上（`colspan` 的样子）。
    const rowDims = cols.length - groups.reduce((s, g) => s + g.span, 0)
    ctx.textAlign = 'left'
    for (let j = 0; j < rowDims; j += 1) {
      ctx.fillText(ellipsis(ctx, m.head[j], widths[j] - PADX * 2), x + xs[j] + PADX, (hy(0) + hy(1)) / 2)
    }
    ctx.textAlign = 'center'
    let j = rowDims
    for (const g of groups) {
      const x0 = xs[j] ?? w
      const x1 = j + g.span < widths.length ? xs[j + g.span] : w
      ctx.fillText(ellipsis(ctx, g.text, x1 - x0 - PADX * 2), x + (x0 + x1) / 2, hy(0))
      j += g.span
    }
    // 第二行：逐列的度量名。行轴那几格没有第二行（它们挂在上面那一行的居中位置）
    ctx.textAlign = 'right'
    for (let k = rowDims; k < cols.length; k += 1) {
      ctx.fillText(ellipsis(ctx, m.headSub?.[k] ?? '', widths[k] - PADX * 2), x + xs[k] + widths[k] - PADX, hy(1))
    }
  } else {
    cols.forEach((c2, j) => {
      const right = c2.role !== 'dimension'
      ctx.textAlign = right ? 'right' : 'left'
      ctx.fillText(ellipsis(ctx, m.head[j], widths[j] - PADX * 2), x + xs[j] + (right ? widths[j] - PADX : PADX), hy(0))
    })
  }
  ctx.textAlign = 'left'

  let ty = y + headH
  // 有列、一行不剩（筛选器把这张表筛空了）：表头底下补一句。**与产物那一面是同一件事**
  // （`report-cell.tableHtml` 零行时印的那一行 `colspan` 的格）。
  //
  // 用的是 `empty` 而不是 `noMatch`：长图是**静态交付物**，读者手上没有筛选栏可以拨回来，
  // 「你拨出来的」与「这张卡片没有数」在这里说的是同一件事——与打印页（`report-export` 的
  // `reportBodyParts`）同一条口径。横线照画：这一格在产物那面也带着 `td` 的下边框，不画的话
  // 这句话看着像溢出在表头底下，而不是表的一行。
  if (!m.rows.length) {
    ctx.strokeStyle = c.rowBorder
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(x, ty + rowH - 0.5)
    ctx.lineTo(x + w, ty + rowH - 0.5)
    ctx.stroke()
    text(ctx, empty, x + PADX, ty + 5 + halfLead(12), '12px', c.muted)
  }
  for (let i = 0; i < m.rows.length; i += 1) {
    const r = m.rows[i]
    // 小计行整行加粗 + 2px 上边框 + 卡片底色，与表尾那一行同一套画法（与快照的 `.subtotal-row`
    // 也是同一套）。它**不取色阶**：那是「这一列的总数」，不是第 N 行数据（`indexes` 给的是 -1）。
    const sub = m.kinds[i] === 'subtotal'
    // 样式取的是**原行下标**（色阶的定义域是整个数据集，裁切不该改变某一格的颜色）
    const ri = m.indexes[i]
    // 底色先铺满整格再画线，否则色阶的背景会盖住行分隔线
    if (sub) {
      ctx.fillStyle = c.cardBg
      ctx.fillRect(x, ty, w, rowH)
    } else {
      cols.forEach((_col, j) => {
        const bg = styles[j]?.[ri]?.bg
        if (!bg) return
        ctx.fillStyle = bg
        ctx.fillRect(x + xs[j], ty, widths[j], rowH)
      })
    }
    // 数据行的分隔线画在下沿，小计行的分组线画在上沿（它与上面那一组分开）
    ctx.strokeStyle = sub ? c.cardBorder : c.rowBorder
    ctx.lineWidth = sub ? 2 : 1
    ctx.beginPath()
    ctx.moveTo(x, ty + (sub ? 1 : rowH - 0.5))
    ctx.lineTo(x + w, ty + (sub ? 1 : rowH - 0.5))
    ctx.stroke()
    ctx.lineWidth = 1
    cols.forEach((col, j) => {
      const right = col.role !== 'dimension'
      // 小计行整行加粗、不取色阶（那是「这一列的总数」，不是第 N 行数据）——它也不带条与图标
      const st = sub ? undefined : styles[j]?.[ri]
      // 数据条（C2）：**先铺这一层再写字**（条在字底下）。不参与列宽——它是格子里的一层底，
      // 与 HTML 那一面 `position:absolute` 的那条是同一件事。
      if (st?.bar !== undefined && st.barColor) {
        ctx.save()
        ctx.globalAlpha = BAR_ALPHA
        ctx.fillStyle = st.barColor
        ctx.fillRect(x + xs[j], ty + 1, widths[j] * st.bar, rowH - 2)
        ctx.restore()
      }
      ctx.font = font(sub ? TABLE_HEAD_FONT : TABLE_BODY_FONT)
      ctx.fillStyle = sub ? c.text : (st?.color ?? c.text)
      ctx.textAlign = right ? 'right' : 'left'
      // 图标占的那一格从**可用宽度**里扣掉：这一列虽然多要了一格宽（`tableMetrics` 的
      // `colExtra`），但那一格是给图标的，文字并不住在里面——不扣的话省略号的判据会比
      // HTML 那一面宽 15px，同一句话在一面被截、在另一面没被截。
      const gutter = st?.icon ? ICON_W + ICON_GAP : 0
      const baseY = ty + 5 + halfLead(13)
      ctx.fillText(ellipsis(ctx, r[j], widths[j] - PADX * 2 - gutter), x + xs[j] + (right ? widths[j] - PADX : PADX + gutter), baseY)
      // 图标（C2）：在数字左边（Excel 的位置感），与字一条中线。中线取的是**数字那一截的
      // 视觉中心**（13px 的字，基线往上约 4.5px），不是行盒中心——按行盒中心摆会看着偏下。
      if (st?.icon) drawIcon(ctx, st.icon, x + xs[j] + PADX, baseY - ICON_W / 2 - 4.5, theme)
    })
    ctx.textAlign = 'left'
    ty += rowH
  }
  // 合计那一行：整行加粗（表头那支 600）+ 2px 上边框，与快照的 `tfoot td` 同一条画法。
  // 行高与数据行同（`tableMetrics` 就是按一行给它留的位置，量宽时也是按这个字号量的）。
  if (m.footer) {
    ctx.fillStyle = c.cardBg
    ctx.fillRect(x, ty, w, rowH)
    ctx.strokeStyle = c.cardBorder
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(x, ty + 1)
    ctx.lineTo(x + w, ty + 1)
    ctx.stroke()
    ctx.lineWidth = 1
    ctx.font = font(TABLE_HEAD_FONT)
    m.footer.forEach((txt, j) => {
      const right = cols[j].role !== 'dimension'
      ctx.fillStyle = c.text
      ctx.textAlign = right ? 'right' : 'left'
      ctx.fillText(ellipsis(ctx, txt, widths[j] - PADX * 2), x + xs[j] + (right ? widths[j] - PADX : PADX), ty + 5 + halfLead(13))
    })
    ctx.textAlign = 'left'
  }
  ctx.restore()
}

/** 迷你条（画布版）。**几何与快照的 `barHtml` 是同一份**：一条轨、一根零线、两根横杠
 *  （对照在上、本期在下），横坐标直接是 `compareModel` 给的 0..1 比例。
 *
 *  零线画出来，是因为负值那些行是从它**往左**长的——没有它，那根杠看着像画错了方向。
 *  两条横杠**上下分道**而不是叠着画：叠着时短的那根会被长的整个盖住，「本期比对照短」
 *  这件事在图上就消失了。 */
function barOnCanvas(
  ctx: CanvasRenderingContext2D,
  bar: CompareBarRect[],
  zero: number,
  x: number,
  y: number,
  w: number,
  theme: ReportTheme,
  tone?: CompareRow['tone'],
) {
  const px = (v: number) => x + v * w
  // 轨道高 10（与快照 `.cmp-track` 同量级）：y 是轨道中线，三档各占 4px——
  // 道的位置与颜色跟 HTML 那一面同一份（对照 0 / 差额 3 / 本期 6）。
  const LANE: Record<CompareBarRole, number> = { base: 0, diff: 3, cur: 6 }
  const COLOR: Record<CompareBarRole, string> = {
    base: theme.page.muted,
    diff: tone ? theme.tone[tone] : theme.page.text,
    cur: theme.page.text,
  }
  ctx.fillStyle = theme.page.cardBorder
  ctx.fillRect(px(zero) - 0.5, y - 5, 1, 10)
  for (const s of bar) {
    ctx.fillStyle = COLOR[s.role]
    // 最窄 1px：值小到不足一像素时也要看得见「有这么一根」，与 `min-width:1px` 同一条
    ctx.fillRect(px(s.from), y - 5 + LANE[s.role], Math.max(1, (s.to - s.from) * w), 4)
  }
}

/** 对比卡的正文（画布版）：一只普通表格 + 最后一列迷你条。
 *
 *  **字与列全来自 `compareModel`/`compareCellText`**（五个面同一份），行数、列宽、裁切全走
 *  `tableMetrics`（与 `tableCell` 同一个判据）——这里只负责落笔，一个判断都不多做：
 *  「排得下几行」「每列多宽」在两面各写一遍的话，同一份报表在长图与 PPTX 里会长得不一样。
 *
 *  差额那一格按 `tone` 上色（涨跌的配色由模型判过，这里不重判）；**没有条件格式**：
 *  对比卡的色是「涨了还是跌了」，与「这一列的取值分布」是两件事，套上去只会互相打架。
 *
 *  **有列但零行只出表头**，与这一面上的表格同一条（`tableCell` 也是这样，长图这一面没有
 *  「无匹配数据」那句）。两个字面在这一面保持一致，比让对比卡单独多一句话要紧。
 */
function compareCell(
  ctx: CanvasRenderingContext2D,
  comp: ReportComponent,
  result: DatasetQueryResult | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  empty: string,
  labels: CompareLabels,
  theme: ReportTheme,
  /** 表尾合计那一行首格的字（§22.10 G3）。与表格那一面**同一句**（同一个 i18n 键）——
   *  传空串就是不画合计行，与「作者没开这个开关」走同一条路（见 `compareModel`）。 */
  totalsLabel: string,
) {
  const c = theme.page
  if (!(result?.columns ?? []).length) {
    text(ctx, empty, x, y + halfLead(12), '12px', c.muted)
    return
  }
  const m = compareModel(comp, result, labels, totalsLabel)
  if (!m.cols.length) return
  // 版面（§22.10 S1–S3 + S5）。**行高与列宽都问 `tableMetrics`**（把这一张卡的节奏当第 8 个
  // 入参传进去）——这一面自己再算一遍的话，同一份报表在长图与 PPTX 里行距会不一样。
  const st = compareStyleOf(comp)
  const bx = compareBoxOf(st)
  const tint = compareTint(theme)
  // 标题占掉表格上面那一条（`COMPARE_TITLE.box`）：卡片是定高裁切的，不让出来的话最后一行会被
  // 顶出去——而「少了一行」在这一面上看不出是裁切还是数据本来就少。
  if (st.title) {
    ctx.textAlign = 'left'
    text(ctx, st.title, x, y + halfLead(COMPARE_TITLE.px), `${COMPARE_TITLE.weight} ${COMPARE_TITLE.px}px`, c.text, w)
    y += COMPARE_TITLE.box
    h -= COMPARE_TITLE.box
  }
  // 逐格先拼成文本再交给 `tableMetrics`：列宽是按**要印出来的字**量的，迷你条那一格靠
  // `compareCellText` 给的那段空白顶住宽度。`index` 记原行下标——下面要靠它取回那一行的迷你条。
  const rows: TableRenderRow[] = m.rows.map((r, i) => ({
    cells: m.cols.map((cc) => compareCellText(r, cc)),
    kind: 'data',
    index: i,
  }))
  // 表尾合计（§22.10 G3）**照表格那一面的做法塞进同一个行数组**（`kind: 'totals'`）：
  // `tableMetrics` 把它单独摘进 `footer`——量列宽时**算上它**（合计值比任何一行都宽，不算就会
  // 被省略号吃掉，而那是这张卡最该看清的数），但它**不占正文那些行的下标**，所以裁切、斑马纹、
  // 迷你条归一化都够不着它（与模型那边「它不在 rows 里」是同一条纪律的两处落地）。
  const foot = m.footer
  if (foot) rows.push({ cells: m.cols.map((cc) => compareCellText(foot, cc)), kind: 'totals' })
  // 表头「不画」那一档：整行不占高度（`headH: 0`），所以下面连那层底和那条线都不画。
  const headOn = st.head !== 'none'
  const tm = tableMetrics(
    rows,
    m.cols.map((cc) => ({ name: cc.label, role: cc.align === 'right' ? 'measure' : 'dimension' })),
    w,
    h,
    (s, spec) => {
      ctx.font = font(spec)
      return ctx.measureText(s).width
    },
    undefined,
    undefined,
    { headH: headOn ? bx.headH : 0, rowH: bx.rowH, padX: bx.headX, headFont: bx.headFont },
  )
  const PADX = bx.headX
  const widths = tm.colWidths
  const xs: number[] = []
  widths.reduce((acc, cw, i) => {
    xs[i] = acc
    return acc + cw
  }, 0)

  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h) // 超长的对比表按卡片裁切，与 `tableCell` 的 `.scroll` 同一条
  ctx.clip()

  if (headOn) {
    ctx.fillStyle = st.head === 'tinted' ? tint.head : c.headBg
    ctx.fillRect(x, y, w, tm.headH)
    ctx.strokeStyle = c.cardBorder
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(x, y + tm.headH - 0.5)
    ctx.lineTo(x + w, y + tm.headH - 0.5)
    ctx.stroke()
    m.cols.forEach((cc, j) => {
      const right = cc.align === 'right'
      ctx.font = font(bx.headFont)
      ctx.fillStyle = c.text
      ctx.textAlign = right ? 'right' : 'left'
      ctx.fillText(ellipsis(ctx, cc.label, widths[j] - PADX * 2), x + xs[j] + (right ? widths[j] - PADX : PADX), y + bx.headY + halfLead(bx.px))
    })
    ctx.textAlign = 'left'
  }

  let ty = y + tm.headH
  for (let i = 0; i < tm.rows.length; i += 1) {
    const r = m.rows[tm.indexes[i]]
    // 斑马纹：偶数行垫一层（与产物那条 `nth-child(even)` 同一条——那边从 1 数、这边从 0 数）。
    // 画在分隔线之前、字之后，所以它只是底，不盖任何字色（差额那一格的字色是 `tone`）。
    if (st.zebra && i % 2 === 1) {
      ctx.fillStyle = tint.zebra
      ctx.fillRect(x, ty, w, tm.rowH)
    }
    ctx.strokeStyle = c.rowBorder
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(x, ty + tm.rowH - 0.5)
    ctx.lineTo(x + w, ty + tm.rowH - 0.5)
    ctx.stroke()
    m.cols.forEach((cc, j) => {
      if (cc.key === 'bar') {
        if (r?.bar) barOnCanvas(ctx, r.bar, m.zero, x + xs[j] + bx.rowX, ty + tm.rowH / 2, widths[j] - bx.rowX * 2, theme, r.tone)
        return
      }
      if (!r) return
      const right = cc.align === 'right'
      ctx.font = font(bx.bodyFont)
      // 颜色档（§22.10 G4）：条件格式与 `goodWhen` 谁赢在模型里结算过，这一面只查表
      const tone = compareToneAt(r, cc.key)
      ctx.fillStyle = tone ? theme.tone[tone] : c.text
      ctx.textAlign = right ? 'right' : 'left'
      ctx.fillText(
        ellipsis(ctx, compareCellText(r, cc), widths[j] - bx.rowX * 2),
        x + xs[j] + (right ? widths[j] - bx.rowX : bx.rowX),
        ty + bx.rowY + halfLead(bx.px),
      )
    })
    ctx.textAlign = 'left'
    ty += tm.rowH
  }
  // 表尾合计那一行：整行加粗（表头那支 600）+ 2px 上边框，与表格那一面**逐笔相同**——只是节奏
  // 取本卡自己的（字号档与行密度是对比卡的旋钮）。行高与数据行同（`tableMetrics` 就是按一行
  // 给它留的位置）。迷你条那一格**不画**：合计是「一行之和」，与单个分组比长短没有意义
  // （见 `CompareModel.footer`）。
  if (foot && tm.footer) {
    ctx.fillStyle = c.cardBg
    ctx.fillRect(x, ty, w, tm.rowH)
    ctx.strokeStyle = c.cardBorder
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(x, ty + 1)
    ctx.lineTo(x + w, ty + 1)
    ctx.stroke()
    ctx.lineWidth = 1
    ctx.font = font(bx.headFont)
    m.cols.forEach((cc, j) => {
      if (cc.key === 'bar') return
      const right = cc.align === 'right'
      const tone = compareToneAt(foot, cc.key)
      ctx.fillStyle = tone ? theme.tone[tone] : c.text
      ctx.textAlign = right ? 'right' : 'left'
      ctx.fillText(
        ellipsis(ctx, compareCellText(foot, cc), widths[j] - bx.rowX * 2),
        x + xs[j] + (right ? widths[j] - bx.rowX : bx.rowX),
        ty + bx.rowY + halfLead(bx.px),
      )
    })
    ctx.textAlign = 'left'
  }
  ctx.restore()
}

function textCell(
  ctx: CanvasRenderingContext2D,
  comp: ReportComponent,
  vars: ReportTextVars,
  x: number,
  y: number,
  w: number,
  h: number,
  theme: ReportTheme,
) {
  const c = theme.page
  const spec = TEXT_TIERS[tierOf(comp)]
  const align = alignOf(comp)
  const rich = textRichOf(comp)
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h)
  ctx.clip()
  // 字重写死进 font 短写（400 那档与从前那句 `14px …` 等价，只是把默认值写明白了）
  const plainFont = font(`${spec.weight} ${spec.px}px`)
  // 强调那几段用**粗体字面**（`§22.6`）：字重写 700，不是把档位那个 weight 乘一个系数——
  // 档位里 600 的（小标题/大标题）本来就偏粗，再乘就与 700 看不出差别了。
  const boldFont = font(`700 ${spec.px}px`)
  ctx.font = plainFont
  ctx.fillStyle = spec.tone === 'muted' ? c.muted : c.text
  // 对齐靠 `textAlign` + 把锚点挪到那条边：左=x、中=x+w/2、右=x+w。
  // **折行仍然按 w 算**——换在哪儿与对齐无关，先折好再决定每行的锚点。
  ctx.textAlign = align
  const tx = align === 'center' ? x + w / 2 : align === 'right' ? x + w : x
  const lineH = Math.round(spec.px * spec.lineHeight)
  const text = renderTextVars(comp.text ?? '', vars)
  // 纯文本那一路**走的是原来那个 `wrapText`**：它是「一行一段、没有 gap」的一份 `RichLine`，
  // 于是下面只剩一个画法（见 `RichLine`）。富文本那一路多出来的只有段落与逐段字面。
  const lines: RichLine[] = rich
    ? wrapTextRich(ctx, text, w, plainFont, boldFont)
    : wrapText(ctx, text, w).map((line) => ({ segs: line ? [{ t: line, bold: false }] : [], gap: false }))
  // 段距（`§22.6`）：`gap` 那几行各自在上面多让出半行字。**要算进总高**——不算的话
  // 「中/底」两档的整块会被顶下去半行，而那是只有勾了富文本才看得出来的偏移。
  const gapPx = Math.round(spec.px * TEXT_PARA_GAP_EM)
  const totalH = lines.length * lineH + lines.filter((l) => l.gap).length * gapPx
  // 垂直对齐：把整块文字的**行盒总高**在 `h` 里摆上/中/下。`halfLead` 负责把
  // 「行盒顶」推回 `textBaseline:'top'` 真正该落笔的地方（见它自己的注释）。顶那档的位移是 0，
  // 与加这个字段之前 `y + halfLead(...)` 逐像素相同。
  const valign = valignOf(comp)
  const shift = valign === 'middle' ? Math.round((h - totalH) / 2) : valign === 'bottom' ? h - totalH : 0
  let ty = y + halfLead(spec.px, spec.lineHeight) + shift
  /** 一枚 run 的宽（**先把它自己那副字面挂上再量**）。 */
  const segWidth = (seg: { t: string; bold: boolean }) => {
    ctx.font = seg.bold ? boldFont : plainFont
    return ctx.measureText(seg.t).width
  }
  for (const line of lines) {
    if (line.gap) ty += gapPx
    if (ty > y + h) break
    if (line.segs.length > 1) {
      // 一行多段：整行的宽先量出来，再按对齐定起点、逐段往后推。**这一段临时把 `textAlign`
      // 切成 `left`**——`center`/`right` 那两档是「以锚点为中心/右」，逐段用它会每段各自居中，
      // 一整行会散开。单段那一路不走这里，所以纯文本那档一个字都没动。
      ctx.textAlign = 'left'
      const lw = line.segs.reduce((acc, s) => acc + segWidth(s), 0)
      let sx = align === 'center' ? x + (w - lw) / 2 : align === 'right' ? x + w - lw : x
      for (const seg of line.segs) {
        // **先量宽再落笔**：`segWidth` 顺手把 `ctx.font` 挂成这一段自己那副字面，反过来写
        // （先画后量）画出来的是**上一段**的字面——一行里夹着强调时，粗的那一段被画成细的、
        // 紧跟其后的细的那一段反而变粗，而那只有真的量过一笔才看得出来。
        const sw = segWidth(seg)
        if (seg.t) ctx.fillText(seg.t, sx, ty)
        sx += sw
      }
      ctx.textAlign = align
    } else {
      const seg = line.segs[0]
      if (seg && seg.t) {
        ctx.font = seg.bold ? boldFont : plainFont
        ctx.fillText(seg.t, tx, ty)
      }
    }
    ty += lineH
  }
  ctx.restore()
}

async function drawCell(
  ctx: CanvasRenderingContext2D,
  comp: ReportComponent,
  /** `CellValues` 而不是 `DatasetQueryResult`：指标卡要读 `.spark`（T9 的迷你趋势），
   *  它和 `.totals` 一样是取数结果之外**跟着一起来的那一段**，不在扁平表的列里。 */
  result: CellValues | undefined,
  vars: ReportTextVars,
  /** 这一格在画布上的像素盒（D3.6）：**宽必须由它给**，不能自己拿 `cellWidth(comp.layout.w)`
   *  算——那用的是**页**的内容宽，而窗口里的子卡在**父的内容区**那张栅格上，同一张 `w=3` 的卡
   *  两层里差着几十像素（§3.2「12 这个数不变、变的是单位」）。高不分层（§3.3），但一并由盒给，
   *  一个组件在这一面只有一个盒子。 */
  cell: { x: number; y: number; w: number; h: number },
  empty: string,
  totals: string,
  subtotal: string,
  theme: ReportTheme,
  lang: string,
  compare: CompareLabels,
  /** 这一族的倍图（`PageGeometry.scale`）：只有图表的离屏位图读它，透传给 `chartBitmap`。 */
  scale: number = REPORT_G.scale,
  /** 整份报表那一档卡片样式（`report.cardStyle`，2026-10-13）。与逐卡那两颗开关的合成在
   *  `cardLookOf` 里做，这一面只把档位传下来——**逐卡那两颗在这一面没有类可挂**，
   *  所以走的是合成过的那一支（HTML 面靠 `.cell.nofill` / `.cell.noborder` 管那两颗）。 */
  cardStyle?: ReportCardStyle,
  /** 整份报表那一档**卡片头对齐默认**（`report.headAlign`，2026-10-14）。与 `cardStyle` 同一个
   *  来路（`drawPage` 从 `doc.report` 上取），单卡写了自己的 `head.align` 就听它的。 */
  headAlign?: ReportAlign,
  /** 🔴 图例水平对齐的报表级那一档（`report.legendAlign`，2026-10-16）——与 `headAlign` 同一条来路。 */
  legendAlign?: ReportAlign,
) {
  // 筛选器是**交互件**：长图/预览是一张静态画布，一排拨不动的下拉在这儿没有意义。整格不出——
  // 连那只空壳也不画（画了就是一只看着像坏了的空盒子），与快照按格摆放的坐标系无关。
  if (comp.type === 'filter') return
  // 图片块同理**整格不出壳**（图自己就是这一格的边）：快照那支 `.cell.icell` 把底色/边/内边距
  // 全清零、PPT 那一面根本不摆卡片，所以它也得排在卡片之前——`isBareText` 判的是「文本块有没有
  // 框」，`shell:'never'` 的图片块在它眼里是带壳的，排到后面就会多画一只白盒子。
  // ⚠️ 但**卡片头在它上面照画**（2026-10-14）：头像别处一样贴齐格子（与 HTML 面 `.cell.icell`
  //    那格 `padding: 0` 同款），图从它下面开始、高相应减掉。
  if (comp.type === 'image') {
    const used = headOnCanvas(ctx, comp, cell.x, cell.y, cell.w, theme, headAlign)
    return imageCell(ctx, comp, cell.x, cell.y + used, cell.w, cell.h - used)
  }
  // 窗口**整格不出**：框由 `drawFrame` 单独画（`drawPage` 把框排在卡片前面），这里再来一只
  // `.cell` 白盒子就把框糊掉了。它和筛选器/图片不同——**自己有 layout**，没有「没坐标」可依。
  if (comp.type === 'panel') return
  const c = theme.page
  const x = cell.x
  const y = cell.y
  const w = cell.w
  const h = cell.h
  // 画不画卡片壳、内边距走哪一档，全由两个判据定（与快照那几条类同源）：`isBareText` 管
  // 「文本块有没有框」，`hasCardShell` 管「这一支有没有壳」（版式件是 `never`）。
  // 带壳的文本块与指标卡/表格/图表一样是只普通卡片。
  const bare = isBareText(comp)
  const shelled = hasCardShell(comp)
  if (shelled && !bare) {
    // 卡片那圈壳的**形状**：底色画不画、描边多粗多长、圆角几像素、投影多重，全由 `cardLookOf`
    // 一处定（整份那一档 `report.cardStyle` 与逐卡那两颗开关的合成，见那边），
    // 与画布、HTML 两面共用同一份判据。缺省「扁平」那一档算出来与从前逐像素相同。
    const look = cardLookOf(comp, cardStyle)
    ctx.save()
    if (look.shadow) {
      // 投影颜色由 `shadowColorOf` 定（深浅两档反过来），alpha 由 `CardLook` 给
      ctx.shadowColor = shadowColorOf(theme, look.shadow.alpha)
      ctx.shadowOffsetY = look.shadow.y
      ctx.shadowBlur = look.shadow.blur
    }
    ctx.beginPath()
    ctx.roundRect(x, y, w, h, look.radius)
    if (look.fill) {
      ctx.fillStyle = c.cardBg
      ctx.fill()
    }
    if (look.border) {
      ctx.strokeStyle = look.stroke === 'accent' ? accentOf(theme) : c.cardBorder
      ctx.lineWidth = look.weight
      ctx.stroke()
    }
    ctx.restore()
  }
  // .cell { padding: 10px 12px } / .cell.text { padding: 0 2px } / .cell.ncell { padding: 0 }
  const padX = shelled ? (bare ? 2 : 12) : 0
  const padY = shelled && !bare ? 10 : 0
  const px = x + padX
  const py = y + padY
  const pw = w - padX * 2
  const ph = h - padY * 2
  // 🔴 **卡片头**（2026-10-14）：画在内容区顶上，**占掉的高从内容区里扣**（内容跟着下移，
  //    与另外三个面同一条口径：宁可内容挤，也不缩字号）。它画在壳里面、内边距之内——
  //    与 HTML 面 `.cell` 里那段头同一个位置。
  const used = headOnCanvas(ctx, comp, px, py, pw, theme, headAlign)
  // 图那一支**不吃这一套**：它的容器是定高的（高由 `chartBoxPx` / `chartBitmap` 自己扣头），
  // 所以这里只把落点往下挪，高仍从整格那笔账里算——见下。
  const cy = py + used

  if (comp.type === 'text') return textCell(ctx, comp, vars, px, cy, pw, ph - used, theme)
  if (comp.type === 'kpi') return kpiCell(ctx, comp, result, px, cy, pw, ph - used, theme, compare)
  if (comp.type === 'table') return tableCell(ctx, comp, result, px, cy, pw, ph - used, empty, totals, subtotal, theme)
  if (comp.type === 'compare') return compareCell(ctx, comp, result, px, cy, pw, ph - used, empty, compare, theme, totals)
  if (comp.type === 'chart') {
    if (!result?.rows?.length) return text(ctx, empty, px, cy + halfLead(12), '12px', c.muted)
    const bmp = await chartBitmap(comp, result, theme, lang, w, h, scale, legendAlign)
    ctx.drawImage(bmp, px, cy, pw, h - 40 - headPxOf(comp))
    return
  }
  // 版式件 / 数据展示件 / 组合卡（2026-10-13）：四种画法都在上面那一节里，判据全取自
  // `report-extra.ts`（与 HTML 面同一份）。
  if (comp.type === 'divider') return dividerCell(ctx, comp, px, cy, pw, ph - used, theme)
  if (comp.type === 'heading') return headingCell(ctx, comp, px, cy, pw, ph - used, theme)
  // 空白占位**什么都没有**——它的全部本事就是占住这几个格子（与 HTML 面返回空串同义）
  if (comp.type === 'spacer') return
  if (comp.type === 'progress') return progressCell(ctx, comp, result, px, cy, pw, ph - used, theme, empty)
  if (comp.type === 'rank') return rankCell(ctx, comp, result, px, cy, pw, ph - used, theme, empty)
  if (comp.type === 'metric_group') return metricGroupCell(ctx, comp, result, px, cy, pw, ph - used, theme, empty)
  if (comp.type === 'chart_table') {
    return chartTableCell(ctx, comp, result, px, cy, pw, ph - used, theme, lang, empty, totals, subtotal, scale, legendAlign)
  }
  // 穷尽守卫：新增组件类型时这里当场编译不过（见 `report-component-types.ts` 的说明）。
  // 传的是 `comp.type` 而不是 `comp`：`ReportComponent` 是**一个** interface（不是接口联合），
  // 所以只有那个判别属性本身会被削到 `never`，对象整棵不会。
  assertExhaustive(comp.type)
}

/** 图片块：**整格就是那张图**（没有卡片壳、没有内边距，与筛选器同一档的「不摆壳」）。
 *
 *  `fit` 的三档全交给 `report-picture.imagePlacement` 算落点：快照那一面走 CSS 的 `object-fit`、
 *  PPTX 那一面走**同一个对象**里那两组数换算出来的盒子与裁剪比例，PDF 面是这张长图切出来的。
 *  所以「屏幕上怎么铺」与「导出去怎么铺」只有一份实现。
 *
 *  解码失败（data URI 坏了）→ **整格不出**。与快照那边 `imageSrcOf` 给空串时同一个结果：
 *  一格空白好过一格画歪的图——而且解码失败这件事在定义被写坏时就该由面板/协议拦掉了
 *  （`report-picture.isImageDataUri` 是落盘那道），这里只是最后一道「画不出来就别画」。 */
async function imageCell(
  ctx: CanvasRenderingContext2D,
  comp: ReportComponent,
  x: number,
  y: number,
  w: number,
  h: number,
): Promise<void> {
  const src = imageSrcOf(comp)
  if (!src) return
  let bmp: HTMLImageElement
  try {
    bmp = await loadImage(src)
  } catch {
    return
  }
  const p = imagePlacement(bmp.naturalWidth, bmp.naturalHeight, w, h, imageFitOf(comp))
  // 九参那一支：前四项是**源图上取哪一块**（只有 `cover` 不是整张），后四项是落进格子的哪里
  ctx.drawImage(bmp, p.sx, p.sy, p.sw, p.sh, x + p.dx, y + p.dy, p.dw, p.dh)
}

/* ── 版式件 / 数据展示件 / 组合卡（2026-10-13，第一百三十一轮）──────────────────────────
 *
 *  四种画法都读 `report-extra.ts` 那一族的判据（与 HTML 面同一份），字号那一头读的是
 *  `report-export.extraCss` 里同名的 CSS 规则取的**同一批常量**（`TEXT_TIERS` / `KPI_TIERS`）。
 *  两边各写一个数字的话，屏幕上与长图上同一个读数差一号，而那种差只会被当成「导出不完整」。
 *
 *  **`empty` 那一句在这一面不区分「没数据源」与「筛完不剩」**：这一面的入参本来就只有
 *  `empty` 一个词（表/指标卡/图那三支都是这么用的）。新加的这几种照旧——
 *  要分开是这一面整体的另一件事，不该只在这几个类型上单独走一套。 */

/** 分隔线：一条**居中**的线（与 `dividerHtml` 的外壳同一层意思）。
 *  `thick` 是线的粗细，颜色取主题的卡片描边色——与 HTML 面那一句同一个色。 */
function dividerCell(ctx: CanvasRenderingContext2D, comp: ReportComponent, x: number, y: number, w: number, h: number, theme: ReportTheme) {
  const s = dividerSpecOf(comp)
  ctx.save()
  ctx.strokeStyle = theme.page.cardBorder
  ctx.lineWidth = s.thick
  ctx.setLineDash(s.line === 'dashed' ? [6, 4] : s.line === 'dotted' ? [1, 3] : [])
  ctx.beginPath()
  if (s.dir === 'v') {
    const cx = x + w / 2
    ctx.moveTo(cx, y)
    ctx.lineTo(cx, y + h)
  } else {
    const cy = y + h / 2
    ctx.moveTo(x, cy)
    ctx.lineTo(x + w, cy)
  }
  ctx.stroke()
  ctx.restore()
}

/** 标题条：左边一道强调色竖条 + 一行字，底下可选一条通栏细线。字号取 `TEXT_TIERS.subhead`
 *  （与 `.hd-t` 那条规则同源）；竖条高 `1.1em`、宽 3、圆角 2，与 HTML 面逐项对应。 */
function headingCell(ctx: CanvasRenderingContext2D, comp: ReportComponent, x: number, y: number, w: number, h: number, theme: ReportTheme) {
  const s = headingSpecOf(comp)
  const tier = TEXT_TIERS.subhead
  const f = font(`${tier.weight} ${tier.px}px`)
  ctx.save()
  ctx.font = f
  const em = tier.px * tier.lineHeight
  const barW = 3
  const gap = 8
  const tw = ctx.measureText(s.text).width
  const rowW = (s.bar ? barW + gap : 0) + tw
  const rowX = s.align === 'center' ? x + (w - rowW) / 2 : s.align === 'right' ? x + w - rowW : x
  const rowY = y + (h - em) / 2
  if (s.bar) {
    ctx.fillStyle = accentOf(theme)
    ctx.beginPath()
    ctx.roundRect(rowX, rowY + (em - tier.px * 1.1) / 2, barW, tier.px * 1.1, 2)
    ctx.fill()
  }
  ctx.fillStyle = theme.page.text
  ctx.fillText(s.text, rowX + (s.bar ? barW + gap : 0), rowY + (em - tier.px) / 2, Math.max(0, w - (rowX - x)))
  if (s.rule) {
    // 通栏细线画在整块的下沿（HTML 面那条 `margin-top: 4px` 就在文字块之后）
    ctx.fillStyle = theme.page.cardBorder
    ctx.fillRect(x, y + h - 1, w, 1)
  }
  ctx.restore()
}

/** 进度：**横条**或**环**，右边（环是下面）跟着读数。两档的百分比都取 `ProgressSpec.item.ratio`，
 *  夹 0..1 之后再画——读数不夹（那是原始值），与 HTML 面同一条口径。 */
function progressCell(
  ctx: CanvasRenderingContext2D,
  comp: ReportComponent,
  result: CellValues | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  theme: ReportTheme,
  empty: string,
) {
  const spec = progressSpecOf(comp, result)
  const item = spec.item
  if (!item) return text(ctx, empty, x, y + halfLead(12), '12px', theme.page.muted)
  const c = theme.page
  const accent = accentOf(theme)
  const pct = Math.max(0, Math.min(1, item.ratio))
  const labelH = item.label ? Math.round(12 * LINE) : 0
  const vSize = KPI_TIERS.note.value
  const vLead = halfLead(vSize)
  if (spec.shape === 'ring') {
    const d = Math.min(64, w, h - labelH)
    const cx = x + w / 2
    const cy = y + labelH + (h - labelH - d) / 2
    const r = (d - 8) / 2
    ctx.save()
    ctx.lineWidth = 8
    ctx.lineCap = 'round'
    ctx.strokeStyle = c.cardBorder
    ctx.beginPath()
    ctx.arc(cx, cy + d / 2, r, 0, Math.PI * 2)
    ctx.stroke()
    ctx.strokeStyle = accent
    ctx.beginPath()
    ctx.arc(cx, cy + d / 2, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct)
    ctx.stroke()
    ctx.restore()
    text(ctx, item.label, x, y + halfLead(12), '12px', c.muted, w)
    ctx.save()
    ctx.font = font(`${vSize}px`)
    const vw = ctx.measureText(item.text).width
    ctx.restore()
    text(ctx, item.text, x + (w - vw) / 2, cy + d + 4, `${vSize}px`, c.text)
    return
  }
  // 横条那一档：标签一行、条一行、读数在条的右边
  if (item.label) text(ctx, item.label, x, y + halfLead(12), '12px', c.muted, w)
  const barH = 10
  const barY = y + labelH + (h - labelH - barH) / 2
  ctx.save()
  ctx.font = font(`${vSize}px`)
  const vw = ctx.measureText(item.text).width
  ctx.restore()
  const barW = Math.max(0, w - vw - 10)
  ctx.fillStyle = c.cardBorder
  ctx.beginPath()
  ctx.roundRect(x, barY, barW, barH, barH / 2)
  ctx.fill()
  if (pct > 0) {
    ctx.fillStyle = accent
    ctx.beginPath()
    ctx.roundRect(x, barY, barW * pct, barH, barH / 2)
    ctx.fill()
  }
  // 目标线：夹在 0..1 之内（目标的绝对值可能大于满格），画成一条竖杠
  if (spec.target !== null) {
    const t = Math.max(0, Math.min(1, spec.target / spec.max))
    ctx.fillStyle = c.text
    ctx.fillRect(x + barW * t, barY - 2, 2, barH + 4)
  }
  text(ctx, item.text, x + barW + 10, barY + barH / 2 - vLead, `${vSize}px`, c.text)
}

/** 排行：名次 / 标签 / 条 / 读数 四列。列宽比与 `.rk-*` 那几条规则逐项对应
 *  （名次 `1.4em` 右对齐、标签吃剩下的、条 34%、读数按量宽）。 */
function rankCell(
  ctx: CanvasRenderingContext2D,
  comp: ReportComponent,
  result: CellValues | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  theme: ReportTheme,
  empty: string,
) {
  const spec = rankSpecOf(comp, result)
  if (!spec.rows.length) return text(ctx, empty, x, y + halfLead(12), '12px', theme.page.muted)
  const c = theme.page
  const size = KPI_TIERS.body.label
  const lead = Math.round(size * LINE)
  const gap = 4
  const n = spec.rows.length
  const blockH = n * lead + (n - 1) * gap
  let ry = y + Math.max(0, (h - blockH) / 2)
  const numW = Math.max(ctx.measureText('0').width, size) * 1.4
  ctx.save()
  ctx.font = font(`${size}px`)
  // 条那一列 34%、读数列按最长那个读数——先量一遍再摆，不然每行的条起点都不一样
  const barW = Math.max(0, w * 0.34)
  let vw = 0
  for (const r of spec.rows) vw = Math.max(vw, ctx.measureText(r.text).width)
  const midW = Math.max(0, w - numW - 8 - barW - 8 - vw - 8)
  for (const r of spec.rows) {
    const cy = ry + lead / 2
    // 名次（muted、右对齐）
    ctx.font = font(`${size}px`)
    ctx.fillStyle = c.muted
    ctx.textAlign = 'right'
    ctx.fillText(String(r.rank), x + numW, cy - halfLead(size))
    ctx.textAlign = 'left'
    // 标签（占满中间那一列，放不下就省略号）
    ctx.fillStyle = c.text
    const lx = x + numW + 8
    ctx.fillText(ellipsis(ctx, r.label, midW), lx, cy - halfLead(size))
    // 条：轨 + 填充（填充是强调色 16% 那一层，与 HTML 面 `rgbaOf(accent,0.16)` 同色）
    const bx = lx + midW + 8
    const bh = 6
    ctx.fillStyle = c.rowBorder
    ctx.beginPath()
    ctx.roundRect(bx, cy - bh / 2, barW, bh, bh / 2)
    ctx.fill()
    if (spec.bar && r.ratio > 0) {
      ctx.fillStyle = rgbaOf(accentOf(theme), 0.16)
      ctx.beginPath()
      ctx.roundRect(bx, cy - bh / 2, barW * Math.min(1, r.ratio), bh, bh / 2)
      ctx.fill()
    }
    // 读数（右对齐到格子右沿）
    ctx.fillStyle = c.text
    ctx.font = font(`600 ${size}px`)
    ctx.textAlign = 'right'
    ctx.fillText(r.text, x + w, cy - halfLead(size))
    ctx.textAlign = 'left'
    ry += lead + gap
  }
  ctx.restore()
}

/** 指标组：一条查询的每个度量一格，按 `cols` 折行。`cols` 那三档与 HTML 面的
 *  `grid-template-columns: repeat(cols,1fr)` 同一套摆法（等分、不按内容撑）。 */
function metricGroupCell(
  ctx: CanvasRenderingContext2D,
  comp: ReportComponent,
  result: CellValues | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  theme: ReportTheme,
  empty: string,
) {
  const spec = metricGroupSpecOf(comp, result)
  if (!spec.items.length) return text(ctx, empty, x, y + halfLead(12), '12px', theme.page.muted)
  const c = theme.page
  const k = KPI_TIERS.note
  const gap = 8
  const cols = spec.cols
  const rows = Math.ceil(spec.items.length / cols)
  const cw = (w - (cols - 1) * gap) / cols
  const blockH = rows * (k.label * LINE + k.value * LINE) + (rows - 1) * gap
  let cy = y + Math.max(0, (h - blockH) / 2)
  spec.items.forEach((m, i) => {
    const col = i % cols
    if (col === 0 && i > 0) cy += k.label * LINE + k.value * LINE + gap
    const cx = x + col * (cw + gap)
    if (spec.label && m.label) text(ctx, m.label, cx, cy, `${k.label}px`, c.muted, cw)
    text(ctx, m.text, cx, cy + (spec.label && m.label ? k.label * LINE : 0), `600 ${k.value}px`, c.text, cw)
  })
}

/** 图表 + 明细表：**上半张图 + 下半张表**，两块共用同一次取数（`chartTableResult` 就是那份结果
 *  截前 n 行）。图那半走 `chartBitmap`——与单独的图表卡同一支（同一份 `chartOption`）；
 *  表那半走 `tableCell`，一个字都不另写。分界按 `split`（图占几成高）。 */
async function chartTableCell(
  ctx: CanvasRenderingContext2D,
  comp: ReportComponent,
  result: CellValues | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  theme: ReportTheme,
  lang: string,
  empty: string,
  totals: string,
  subtotal: string,
  scale: number,
  /** 图例水平对齐的报表级那一档（同 `drawCell`）。 */
  legendAlign?: ReportAlign,
) {
  const spec = chartTableSpecOf(comp)
  const gap = 8
  const chartH = Math.max(0, ((h - gap) * spec.split) / 100)
  const rows = result?.rows ?? []
  if (rows.length) {
    // `chartBitmap` 是按**整格**那套内边距自己缩的（`- 24` / `- 40`，见它那两行），而这里
    // 拿到的盒子已经缩过一遍（`drawCell` 给的 `px/pw`），所以先把那两笔加回去——
    // 加回去的正是 `.cell` 的左右各 12 与上下各 20，两边同源，不是随手凑的数。
    const bmp = await chartBitmap(comp, result as DatasetQueryResult, theme, lang, w + 24, chartH + 40 + headPxOf(comp), scale, legendAlign)
    ctx.drawImage(bmp, x, y, w, chartH)
  } else {
    text(ctx, empty, x, y + halfLead(12), '12px', theme.page.muted)
  }
  const ty = y + chartH + gap
  // 表那半交给 `tableCell`（与单独那张表卡同一支）；合计/小计那两句照传，
  // 不然行排出来了、首格空着（见 `chartTableHtml` 那条）。
  tableCell(ctx, comp, chartTableResult(comp, result) as DatasetQueryResult | undefined, x, ty, w, Math.max(0, h - chartH - gap), empty, totals, subtotal, theme)
}

/** 每张图片块那张图的**原始像素尺寸**（`comp.id` → 宽高）。给 PPTX 那一面用
 *  （`report-pptx.ts` 的 `opts.sizes`）：`fit` 三档都要按它算落点，而这个尺寸只有把图解码一次
 *  才知道，解码是异步的、进不了那个纯函数，只能在导出前先探一遍。
 *
 *  **与 `imageCell` 共用同一支解码器**（`loadImage`）——于是「长图上量到的尺寸」与「PPT 里那个
 *  盒子」是同一份。解不出来的（定义是空的、那串不是 data:、格式坏了）不进结果：那边的缺省
 *  就是「整格铺满」，一格拉满的图好过一格空白。 */
export async function imageSizesOf(doc: ReportDoc): Promise<Record<string, { w: number; h: number }>> {
  // 报表级那档**数值格式**先落到每一件上（与画布/产物同一条口径，**定义不动**）：
  // 尺寸是按**显示文本**量的，不先套上，量出来的高会少一个单位的宽。
  doc = formatsWithDefaultAll(doc) as ReportDoc
  const out: Record<string, { w: number; h: number }> = {}
  const jobs: Promise<void>[] = []
  for (const p of doc.pages ?? []) {
    for (const comp of p.components ?? []) {
      if (comp.type !== 'image') continue
      const src = imageSrcOf(comp)
      if (!src) continue
      jobs.push(
        loadImage(src)
          .then((img) => {
            out[comp.id] = { w: img.naturalWidth, h: img.naturalHeight }
          })
          .catch(() => undefined),
      )
    }
  }
  await Promise.all(jobs)
  return out
}

export interface ReportImageOpts {
  /** 页脚那一行的**前半段**（后面接刷新注解）。生产调用点不传——页脚现在只剩刷新注解一句，
   *  多数报表没有它，长图底部就干净收尾。留着是因为它是渲染面的入参，单测靠它验拼接 */
  footer?: string
  /** 取不到数的卡片里那句占位文案（走 i18n 传入；缺省回源语言） */
  empty?: string
  /** 表尾合计那一行首格的文案（走 i18n 传入；与 `empty` 同一条路数——都是「产物上的字」）。
   *  只在标了 `totals` 的表格上真的画出来（见 `totalsRow`）。 */
  totals?: string
  /** 分组小计那一行首格的文案**模板**（`{name}` 换成组值），同上。只在标了 `subtotals` 的
   *  表格上真的画出来（见 `tableRenderRows`）。 */
  subtotal?: string
  /** 对比卡那四个表头（`CompareLabels`）。与 `empty`/`totals` 同一条路数——都是「产物上的字」，
   *  都由调用方按当前语言传进来；缺省回源语言。**四个词一起传**：单传一个的话，屏幕上写「对照」
   *  而长图上写「基期」，同一份报表两个说法。 */
  compare?: CompareLabels
  /** 图型里那些**内置文字**的语言（眼下只有日历的星期/月份名，见 `chartOption` 第 4 个入参）。
   *  与 `empty` 同路数：都是「产物上的字」，都从调用方传进来，缺省回 `DEFAULT_LANG`。 */
  lang?: string
  /** 每页顶上那句页名出不出（导出面板的「页名 · 显示/隐藏」）。不传 = 出，与从前一样 */
  showPageNames?: boolean
  /** **水印 / 追溯**（§7 E1c.2）。不写 = 这一面一个像素都不变。
   *
   *  两处一起（与 HTML/PDF 同一套语义）：一层极淡的斜向平铺盖满整张画布（`drawWatermark`），
   *  外加页脚里那第二行。**分页形态下每一张图都带**——每张图都是能单独发出去的一份，
   *  只画在最后一张上等于前面几张流出去追溯不回来（PPTX 是每一张幻灯片，同一条理由）。 */
  watermark?: ReportWatermark
}

/** 水印那一层：斜 28° 的平铺词，盖满整张画布。**最后画**（压在正文之上），与自己那点淡
 *  透明度一起（`WM_ALPHA`）——这是「截图也认得出来」与「不影响读数」之间那一格。
 *
 *  铺的范围要**按对角线给**：转完 28° 之后画布的四角会转进来，只铺画布矩形的话边上会留白。
 *  导出只为那一份单测（与 `drawFrame` 同一条：canvas 在 node 里画不出来，用只记账的桩上下文
 *  验「第几笔、什么坐标」）。 */
export function drawWatermark(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  wm: ReportWatermark,
  color: string,
): void {
  const tile = wmTile(wm)
  const diag = Math.hypot(w, h)
  const nx = Math.ceil(diag / WM_CELL_W) + 1
  const ny = Math.ceil(diag / WM_CELL_H) + 1
  ctx.save()
  ctx.globalAlpha = WM_ALPHA
  ctx.fillStyle = color
  ctx.font = font(`600 ${WM_SIZE_PX}px`)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.translate(w / 2, h / 2)
  ctx.rotate((WM_ANGLE_DEG * Math.PI) / 180)
  ctx.translate(-w / 2, -h / 2)
  for (let i = -nx; i <= nx; i += 1) {
    for (let j = -ny; j <= ny; j += 1) ctx.fillText(tile, w / 2 + i * WM_CELL_W, h / 2 + j * WM_CELL_H)
  }
  ctx.restore()
}

/** 文本测量器：报表里凡是要「按内容定尺寸」的地方都靠它（今天只有表格列宽）。
 *
 *  画布那条路借自己那个 ctx 量（`tableCell` 里的注入），PPTX 计划那条路自己起一个离屏 ctx
 *  —— **两边必须量出同样的宽度**，所以字体串只从这一处出（`font` = 共用文字层的 `canvasFont`）。
 *  量出来的是 CSS px，与画布同一套单位。 */
export function textMeasurer(): (text: string, fontSpec: string) => number {
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) throw new Error('canvas 2d context unavailable')
  return (s, spec) => {
    ctx.font = font(spec)
    return ctx.measureText(s).width
  }
}

/** 一个窗口框（`report-panels` 的 `PanelFrame` + 调用方算好的像素盒）。**几何只算一次**：外框矩形
 *  换算成像素就是它自己，**没有那一圈往外探的 pad**——退役的组框矩形是成员包围盒，非往外长不可；
 *  窗口的矩形是作者拉的，框就长在它身上（与 HTML 面「`.pnl` 上没有负外边距」是同一条）。
 *
 *  边框是**实线**（2026-09-26 起，与另外三个面同一条）。从前这里是虚线、得在 canvas 上
 *  `setLineDash([3,3])` 再**当场复位**（`ctx` 上的 dash 不会自己恢复，下一张卡片的实线边会
 *  跟着变虚）——现在四个面都是实线，那条坑随之消失。
 *
 *  框里两笔：标题栏下沿那条分隔线（`bandPx(headerRows)`，与 HTML 面 `.pnl-h` 的
 *  `border-bottom`、与磁贴字形里那道线是同一根），以及标题那枚。标题**在栏里居中**——不再是
 *  组框那种「骑在上边线上」（那招只对一行有效，而这一栏是 1..3 行可调的）。
 *  标题那枚**底是页面底色**（与 HTML 面 `--page-bg` 同一个道理）：先铺底再写字，于是它把底下
 *  那条分隔线截断，看着是「贴在框里的一枚标签」。
 *
 *  **导出只为单测**（`report-image.spec.ts`）：这一面没有别的东西可验——它不产字符串也不产计划，
 *  直接把笔画进 canvas，而 canvas 在 node 里画不出来。桩上下文记账比截图便宜，也比「导出看一眼」
 *  可靠：pad 方向搞反（沿用退役组框那条往外探的）在其它四个面上一丁点都看不出来。 */
export function drawFrame(
  ctx: CanvasRenderingContext2D,
  f: PanelFrame,
  /** 这个框在画布上的像素盒（`framePx(f, placementOf(...), .col, .row)` 给出来的那一个，D3.6）。
   *  **框落在哪一层由调用方算**（老定义全在页级、新定义按父链），这一面只管照盒子画。 */
  box: { x: number; y: number; w: number; h: number },
  theme: ReportTheme,
  /** **这个框所在那一层**的行距（含 gap）——标题栏那条分隔线的位置由它定。窗口里的行距
   *  不再是页的 60（`report-panels.innerRowPitch`），用页那份这条线会画到框外去。 */
  row: number = ROW_PITCH,
) {
  const c = theme.page
  // **框不带底色**（2026-09-26 用户：「窗口彻底不要底色」）——从前那一笔 `headBg` 整块退役。
  if (f.bordered) {
    ctx.beginPath()
    ctx.roundRect(box.x, box.y, box.w, box.h, PANEL_RADIUS_PX)
    // 边框取**卡片那一档**的色（与标题栏下沿那条分隔线同一个 `cardBorder`，2026-09-26 用户：
    // 「边框颜色要和标题栏底边框颜色和样式保持一样」）
    ctx.strokeStyle = c.cardBorder
    ctx.lineWidth = 1
    ctx.stroke()
  }
  // 标题栏下沿：整 1px 在 bandPx 处，左右各收 1 让开外框那一笔（与 `.pnl` 的 border 同一像素）。
  // **`pad === 0` 时不画**（2026-09-26）：子卡上边这时贴着内容区上沿，线压在卡自己的边框上。
  const headH = headerBandPx(f.headerRows, row)
  if (f.pad > 0 && headH > 0 && headH < box.h) {
    ctx.beginPath()
    ctx.strokeStyle = c.cardBorder
    ctx.lineWidth = 1
    ctx.moveTo(box.x + 1, box.y + headH)
    ctx.lineTo(box.x + box.w - 1, box.y + headH)
    ctx.stroke()
  }
  const title = f.title
  if (!title) return
  ctx.font = font(`${PANEL_TITLE_PX}px`)
  const tw = ctx.measureText(title).width
  // 标题条：左右各留 PANEL_PADX，**在标题栏里居中**（栏高 headH）
  const x = box.x + f.pad
  const y = box.y + (headH - PANEL_TITLE_LINE) / 2
  ctx.fillStyle = c.bg
  ctx.beginPath()
  ctx.roundRect(x, y, tw + PANEL_PADX * 2, PANEL_TITLE_LINE, PANEL_TITLE_RADIUS_PX)
  ctx.fill()
  text(ctx, title, x + PANEL_PADX, y + (PANEL_TITLE_LINE - PANEL_TITLE_PX) / 2, `${PANEL_TITLE_PX}px`, c.muted)
}

/** 一个组件**本层**的像素盒（D3.6）：`placementOf` 给出它那一层的原点与列步进，`rectPx` 换成像素。
 *
 *  `at` 是页内容区的左上角；只想**量宽高**的地方（图表位图）给 `{0, 0}` 就行——宽由本层列步进定，
 *  高与层无关（§3.3：行距是绝对像素）。
 *
 *  这是这一面**唯一**算摆放的地方：老定义（一条 `children` 都没有）父链恒为空，它就是
 *  「页原点 + 页列步进」，与从前那一套逐位相同。
 *
 *  **导出只为单测**（与 `drawFrame` 同一条）：这一面不产字符串也不产计划，盒算得对不对在
 *  node 里只有把它抽出来才量得到；真几何由 D3.9 的 PNG 面探针在真画布上量。 */
export function cellBoxOf(
  doc: ReportDoc,
  pageId: string,
  comp: ReportComponent,
  at = { x: 0, y: 0 },
): { x: number; y: number; w: number; h: number } {
  const place = placementOf(doc, pageId, comp.id, at)
  return rectPx(comp.layout, { x: place.x, y: place.y }, place.col, place.row, place.gap)
}

/** 一页的底色 + 卡片网格 + 页名那句，从 `y` 起往下画，**返回这页内容到哪儿结束**。
 *
 *  长图与分页两张形态共用这一个函数：长图不过是在同一张画布上连着调它，
 *  分页是每张画布各调一次。**两边的像素必须一模一样**，所以这里一行特判都不能有——
 *  页与页之间那一格属于「页与页的关系」，也就归调用方：它才知道后面还有没有下一页。 */
async function drawPage(
  ctx: CanvasRenderingContext2D,
  page: ReportPage,
  /** 整份文档：`placementOf` 要沿**渲染树**那条链推摆放（D3.6），链是跨组件的，只有页不够。 */
  doc: ReportDoc,
  values: SnapshotValues,
  vars: ReportTextVars,
  y: number,
  empty: string,
  totals: string,
  subtotal: string,
  theme: ReportTheme,
  showTitle: boolean,
  lang: string,
  compare: CompareLabels,
  /** 这一页上的窗口框（`panelFrames`），**从外到内**。缺省空数组：没有窗口的报表一像素不变。 */
  frames: readonly PanelFrame[] = [],
): Promise<number> {
  // 这一族的页几何（第 1 期）：doc 就在手上，从它推——渲染链上因此没有「忘了传」这个状态。
  // 报表推出来就是今天那一套，逐位不变。
  const g = geometryOfDoc(doc)
  // 页名在**页顶**（设计态画布那栏也是页名在格子上方）：12px、muted、左对齐，下面 12 ——
  // 逐条对齐快照的 .ptitle。关掉开关就是整段不画（高度那截由调用方按 showTitle 决定，同一个布尔）
  if (showTitle) {
    text(ctx, page.title, g.pad, y + halfLead(12), '12px', theme.page.muted)
    y += PAGE_NAME_H + PAGE_NAME_MB
  }
  const rows = gridRows(page)
  if (rows > 0) {
    // 一个组件**自己那一层**的摆放（D3.6）：老定义（一条 `children` 都没有）父链恒为空 ⇒
    // 就是页原点 + 页列步进，与从前逐位相同；`children` 写着的子卡按**父的内容区**算。
    // 宽高一定从盒子里取（见 `drawCell` 的 `cell`），这一面因此与 HTML 面同源——那边交给
    // CSS 栅格嵌套，这边交给 `placementOf`。
    const boxOf = (comp: ReportComponent) => cellBoxOf(doc, page.id, comp, { x: g.pad, y })
    // **先框后卡**（设计稿 §1 固定两趟，不引入 z 字段）：后画的卡片盖住框伸进格子里的那一圈，
    // 只有内边距那 6px 露在外面 —— 与 HTML 面「框排在格子前面」是同一条规矩的两种落笔方式。
    // 框本身也各按自己那一层摆（`frames` 是外→内，框套框时内框才压在它父的内容区上）。
    for (const f of frames) {
      const at = placementOf(doc, page.id, f.id, { x: g.pad, y }, g.contentW)
      drawFrame(ctx, f, framePx(f, { x: at.x, y: at.y }, at.col, at.row, at.gap), theme, at.row)
    }
    for (const comp of page.components) {
      await drawCell(ctx, comp, values[comp.id], vars, boxOf(comp), empty, totals, subtotal, theme, lang, compare, g.scale, doc.report?.cardStyle, doc.report?.headAlign, doc.report?.legendAlign)
    }
    y += rows * g.rowPx + (rows - 1) * g.gapPx
  }
  return y
}

/** 页与页之间那一格，返回**后一页的起点**。
 *
 *  从前这里还画一条 1px 的分割线（快照 `.flow .page` 的下边框）；那条线已经删了 —— 打印页
 *  上本就没有它，只有屏幕这一面画着。现在这一格就是纯留白：页名显示时 24（页名**上面**那段，
 *  下方那 12 归 `PAGE_NAME_MB`），不出页名时退回栅格 gap 12 —— 整份看起来是连续的一页。 */
function pageGap(showNames: boolean, g: PageGeometry): number {
  return showNames ? g.pageGap : g.gapPx
}

/** 报表 → 一张 PNG 长图（所有页竖着排下来）。
 *
 *  **不画报表名**：与快照一致 —— 名字在文件名 / 工具条左端，正文里再来一遍是重复。
 *  每页叫什么由**页顶**那句 `.ptitle` 报（快照瀑布态那一句）。 */
export async function renderReportImage(
  report: ReportDoc,
  values: SnapshotValues,
  opts: ReportImageOpts = {},
): Promise<HTMLCanvasElement> {
  // 报表级那档**数值格式**先落到每一件上（与另外三个渲染面同一条口径：**定义不动**，只派发副本）。
  report = formatsWithDefaultAll(report) as ReportDoc
  const theme = themeOfDoc(report)
  const c = theme.page
  const g = geometryOfDoc(report)
  const w = g.contentW + g.pad * 2
  // 页脚**先拼好再定高**：`reportImageHeight` 是按「这一行要不要占位」算的，
  // 两处各拼一遍的话，刷新过的报表会在画布外多画一行字——画出来正好被裁掉，白算。
  const footer = String(opts.footer ?? '').trim()
  const showNames = opts.showPageNames !== false
  // **视图页不进这一面**（§8）：只在容器里出现的页不该在长图上占一段。
  // 这里必须先做一份「只有可见页」的 doc 再算高度——`reportImageHeight` 在 `report-chart.ts`，
  // 它自己也会遍历 `pages`；一处滤一处不滤的话，画布底下会多出一整页的空白（图没坏，但像是坏了）。
  // 逐页绘制与高度都只认这一份，两处天然同源。
  const doc: ReportDoc = fitTableHeights(
    { ...report, pages: visiblePages(report?.pages) },
    values,
    {
      interactive: false,
      totalsLabel: opts.totals ?? TOTALS_LABEL_CELL,
      subtotalLabel: opts.subtotal ?? SUBTOTAL_LABEL_CELL,
    },
  )
  const wm = opts.watermark
  const h = reportImageHeight(doc, { footer, showPageNames: showNames, watermark: !!wm, g })
  const cv = document.createElement('canvas')
  cv.width = w * g.scale
  cv.height = h * g.scale
  const ctx = cv.getContext('2d')
  if (!ctx) throw new Error('canvas 2d context unavailable')
  ctx.scale(g.scale, g.scale)
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  ctx.fillStyle = c.bg
  ctx.fillRect(0, 0, w, h)

  let y = g.pad
  const empty = opts.empty ?? EMPTY_CELL
  const totals = opts.totals ?? TOTALS_LABEL_CELL
  const subtotal = opts.subtotal ?? SUBTOTAL_LABEL_CELL
  const lang = opts.lang ?? DEFAULT_LANG
  const compare = opts.compare ?? COMPARE_LABELS
  // 插值上下文逐页建，但**时钟只取一次**：跨零点的那次导出否则会出现同一张图里两个日期
  const now = new Date()
  const pages = doc.pages
  for (const [i, page] of pages.entries()) {
    y = await drawPage(ctx, page, doc, values, textVarsOf(doc, page, now), y, empty, totals, subtotal, theme, showNames, lang, compare, panelFrames(doc, page.id))
    // 后面还有一页才有那一格；末页底下不再留（高度表同一个判据）
    if (i < pages.length - 1) y += pageGap(showNames, g)
  }
  // 页脚整块上面就拼好了（高度也是照它算的）。页脚前面那一格是 `FOOT_MT`（不是页间距）：
  // 页脚不是「页」，快照里它没有分割线、也不吃「后一页」的位置；`FOOTER_PAD` 那圈上下留白
  // 是照着快照 `footer{padding:12px 0}` 给的。水印那行是**同一块里的第二行**（与 HTML 面
  // `footerHtml` 里那只 `.wml` 同一条口径），位置与 `footerBlockH` 那个式子逐项对应。
  if (footer || wm) {
    const top = y + FOOT_MT + FOOTER_PAD
    if (footer) text(ctx, footer, g.pad, top + halfLead(12), '12px', c.muted)
    if (wm) text(ctx, wm.line, g.pad, top + (footer ? FOOTER_LINE_H : 0) + halfLead(12), '12px', c.muted)
  }
  // **水印层最后画**：压在页脚与正文之上（与 HTML 面 `z-index:80` 同一个次序）
  if (wm) drawWatermark(ctx, w, h, wm, c.text)

  return cv
}

/** 报表 → **每页一张** PNG（导出面板选「分页」）。
 *
 *  与长图的唯一几何差别：每张图自带上下两圈 12px，是一张能单独发出去的图 —— 所以高度走
 *  `pageImageHeight` 而不是从 `reportImageHeight` 里切。**页脚那句刷新注解只画在最后一张**，
 *  与快照「页脚只在整份文档末尾」同一个口径。 */
export async function renderReportPages(
  report: ReportDoc,
  values: SnapshotValues,
  opts: ReportImageOpts = {},
): Promise<HTMLCanvasElement[]> {
  const theme = themeOfDoc(report)
  const c = theme.page
  const g = geometryOfDoc(report)
  const w = g.contentW + g.pad * 2
  // 视图页不进这一面（§8）：视图只在容器里出现，多出一张图就是白画一份。
  // 这一条路的高度是**逐页**算的（`pageImageHeight`），没有长图那种「高度表与绘制两处对账」
  // 的问题，所以就地滤一次即可。
  const empty = opts.empty ?? EMPTY_CELL
  const totals = opts.totals ?? TOTALS_LABEL_CELL
  const subtotal = opts.subtotal ?? SUBTOTAL_LABEL_CELL
  const lang = opts.lang ?? DEFAULT_LANG
  const compare = opts.compare ?? COMPARE_LABELS
  const showNames = opts.showPageNames !== false
  const footer = String(opts.footer ?? '').trim()
  const wm = opts.watermark
  // 「适应内容」的表格先按当前结果撑高（`layout.h` 改完再按页切）——这一面是**静态**的，
  // 没有筛选可拨，所以按全部行算（`interactive:false`）。
  const fitted = fitTableHeights(report, values, {
    interactive: false,
    totalsLabel: totals,
    subtotalLabel: subtotal,
  })
  const pages = visiblePages(fitted.pages)
  const out: HTMLCanvasElement[] = []
  // 同上：一次导出一个时钟（分页这条路上更明显——每张图是同一次导出的产物）
  const now = new Date()
  for (const [i, page] of pages.entries()) {
    const last = i === pages.length - 1
    const foot = last ? footer : ''
    // 水印那行**每一张都有**（`foot` 只有最后一张有）——每张图都是能单独发出去的一份。
    // 行数与 `footerBlockH` 同一个式子：两行不是两个页脚块，上下那两圈只各算一次。
    const lines = (foot ? 1 : 0) + (wm ? 1 : 0)
    const h = pageImageHeight(page, { showTitle: showNames, g }) + footerBlockH(lines)
    const cv = document.createElement('canvas')
    cv.width = w * g.scale
    cv.height = h * g.scale
    const ctx = cv.getContext('2d')
    if (!ctx) throw new Error('canvas 2d context unavailable')
    ctx.scale(g.scale, g.scale)
    ctx.textBaseline = 'top'
    ctx.textAlign = 'left'
    ctx.fillStyle = c.bg
    ctx.fillRect(0, 0, w, h)
    let y = await drawPage(ctx, page, fitted, values, textVarsOf(fitted, page, now), g.pad, empty, totals, subtotal, theme, showNames, lang, compare, panelFrames(fitted, page.id))
    // 页脚前面那一格是 `FOOT_MT`，与长图同一处判据（页脚不是「页」，没有那道分割线）
    if (lines) {
      const top = y + FOOT_MT + FOOTER_PAD
      if (foot) text(ctx, foot, g.pad, top + halfLead(12), '12px', c.muted)
      if (wm) text(ctx, wm.line, g.pad, top + (foot ? FOOTER_LINE_H : 0) + halfLead(12), '12px', c.muted)
    }
    if (wm) drawWatermark(ctx, w, h, wm, c.text)
    out.push(cv)
  }
  return out
}

/** 报表 → **每张卡片一张** PNG（2026-10-18：导出卡片）。
 *
 *  做法是**复用每页那张 PNG 再裁**，不另写一套卡片渲染：卡片头、条件格式、图表位图、
 *  窗口框与嵌套子卡的摆放全在 `drawPage` 里，另画一遍就是第二份真源。裁的坐标走
 *  `cellBoxOf`（与真正落笔同一把尺），所以裁出来的就是页面上那一张。
 *
 *  只裁**看得懂的卡片**：`filter` 是交互件（静态图上拨不动）、`spacer` / `divider` 是版式
 *  占位/分隔线，单张图没有意义。窗口（`panel`）连同它的子卡一起裁一张；子卡**另外再各裁一张**
 *  （`children` 递归），方便单独拿去用。
 *
 *  页名那一行**不裁进去**（`cellBoxOf` 的页原点已经让过它）；页脚与水印也不传给
 *  `renderReportPages`——那是整份产物的东西，不属于某一张卡。 */
export interface ReportCardImage {
  /** 1 基页码（文件名用） */
  page: number
  /** 这一页里的第几张（1 基） */
  index: number
  /** 卡片抬头（没有就退回类型名） */
  name: string
  canvas: HTMLCanvasElement
}

const CARD_SKIP_TYPES = new Set(['filter', 'spacer', 'divider'])

export async function renderReportCards(
  report: ReportDoc,
  values: SnapshotValues,
  opts: ReportImageOpts = {},
): Promise<ReportCardImage[]> {
  const g = geometryOfDoc(report)
  const totals = opts.totals ?? TOTALS_LABEL_CELL
  const subtotal = opts.subtotal ?? SUBTOTAL_LABEL_CELL
  // 「适应内容」的表格先撑高：与 `renderReportPages` 同一条口径，裁的坐标才是落笔后的坐标
  const fitted = fitTableHeights(report, values, { interactive: false, totalsLabel: totals, subtotalLabel: subtotal })
  const pages = visiblePages(fitted.pages)
  // 不传 footer / watermark：卡片图是单张素材，不是整份产物
  const pageCanvases = await renderReportPages(fitted, values, { ...opts, showPageNames: true, footer: '', watermark: undefined })
  const out: ReportCardImage[] = []
  const gridY = g.pad + PAGE_NAME_H + PAGE_NAME_MB

  const visit = (pageIdx: number, pageId: string, comp: ReportComponent, index: number, canvas: HTMLCanvasElement) => {
    if (!CARD_SKIP_TYPES.has(comp.type)) {
      const box = cellBoxOf(fitted, pageId, comp, { x: g.pad, y: gridY })
      const sx = Math.max(0, Math.round(box.x * g.scale))
      const sy = Math.max(0, Math.round(box.y * g.scale))
      const sw = Math.min(canvas.width - sx, Math.round(box.w * g.scale))
      const sh = Math.min(canvas.height - sy, Math.round(box.h * g.scale))
      if (sw > 0 && sh > 0) {
        const cv = document.createElement('canvas')
        cv.width = sw
        cv.height = sh
        const ctx = cv.getContext('2d')
        if (!ctx) throw new Error('canvas 2d context unavailable')
        ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh)
        const title = String(comp.head?.title ?? '').trim()
        out.push({ page: pageIdx + 1, index, name: title || comp.type, canvas: cv })
      }
    }
  }

  for (const [pageIdx, page] of pages.entries()) {
    const canvas = pageCanvases[pageIdx]
    if (!canvas) continue
    // `components` 是**平的**（窗口的子卡也在里面，归属写在 `children: string[]`）——
    // 逐件访一遍就同时拿到顶层卡与子卡；子卡的坐标由 `cellBoxOf` 沿父链推，仍是整页坐标。
    page.components.forEach((comp, i) => visit(pageIdx, page.id, comp, i + 1, canvas))
  }
  return out
}

/** 打印页（PDF）用的图表位图：与 PNG 长图**同一份像素** —— 同一个 `chartOption`、同一个 2×
 *  `pixelRatio`、同一个离屏渲染。差别只在取的东西：长图要 `HTMLImageElement` 贴进 canvas，
 *  打印页要 data URL 字符串塞进 `<img src>`。
 *
 *  判据与 report-export 的 `componentHtml` 严格一致（type 为 chart **且有数据行**才出图），
 *  否则打印页会多出一张图、或者该占位的格子留空。 */
export async function renderChartDataUrls(
  report: ReportDoc,
  values: SnapshotValues,
  lang: string = DEFAULT_LANG,
): Promise<Record<string, string>> {
  const theme = themeOfDoc(report)
  const g = geometryOfDoc(report)
  const out: Record<string, string> = {}
  // 视图页不进这一面（§8）：这份位图表是给打印页/PPTX 的，而那两处都没有视图的格子
  // （正文那条路已经把它们滤掉了）。不滤的话就是离屏渲染一整页的图，然后一次都不贴。
  for (const page of visiblePages(report?.pages)) {
    for (const comp of page.components ?? []) {
      const result = values[comp.id]
      if (comp.type !== 'chart' || !result?.rows?.length) continue
      // 位图按**本层**的格子尺寸建（D3.6）：打印页那边子卡也是嵌在框里的（D3.5 起），
      // 按页的宽建一张再缩着贴，图里的字会比旁边那个面上小一号。
      const box = cellBoxOf(report, page.id, comp)
      out[comp.id] = (await chartBitmap(comp, result, theme, lang, box.w, box.h, g.scale, report.report?.legendAlign)).src
    }
  }
  return out
}

/** PNG 的 base64（不带 data: 前缀，直接喂 fs_write_b64） */
export function canvasToBase64(cv: HTMLCanvasElement): string {
  return cv.toDataURL('image/png').split(',')[1] ?? ''
}
