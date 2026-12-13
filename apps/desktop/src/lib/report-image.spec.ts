/** PNG 面（长图 / 分页）里**窗口那几笔**。
 *
 *  为什么单独立一份、而不是并进 `report-panels.spec.ts`：窗口的几何（`framePx` / `bandPx` /
 *  `panelTitleInset`）那边已经钉死了，这里钉的是**这一面怎么用它**——笔落在哪个坐标上。
 *  五个面里只有这一面（与 PPTX）把笔画进画布，而 canvas 在 node 里画不出来，所以用一支
 *  **只记账不画**的桩上下文：验「第几笔、什么坐标」，比截图便宜，也比「导出看一眼」可靠。
 *
 *  最值得钉的一处是**外框那一笔就等于 `outer` 那个矩形本身**：退役的组框是成员包围盒，
 *  非往外探一圈 `pad` 不可；窗口的框长在作者拉的矩形上（与 HTML 面「`.pnl` 上没有负外边距」
 *  是同一条）。这一处错了在图上只是「框压在邻卡的缝上」，其余四个面一点都看不出来。
 */
import { describe, expect, it, vi } from 'vitest'
import { GAP_PX, IMAGE_PAD, PAGE_NAME_H, PAGE_NAME_MB, TABLE_HEAD_H, TABLE_ROW_H, WM_ALPHA, WM_ANGLE_DEG, WM_CELL_H, WM_CELL_W, WM_SIZE_PX, cellHeight, cellWidth, panelInnerWidth, wmTile, type CellValues } from './report-chart'
import { geometryOfDoc } from './artifact-geometry'
import { ROW_PITCH } from './report-layout'
import {
  PANEL_PAD_DEFAULT,
  PANEL_PADX,
  PANEL_RADIUS_PX,
  PANEL_TITLE_LINE,
  PANEL_TITLE_PX,
  PANEL_TITLE_RADIUS_PX,
  bandPx,
  headerBandPx,
  framePx,
  rectPx,
  type PanelFrame,
  innerRowPitch,
} from './report-panels'
import { COMPARE_TITLE, compareTint } from './report-compare'
import { headPxOf } from './report-cell'
import { reportTheme } from './report-theme'
import { TEXT_PARA_GAP_EM, TEXT_TIERS } from './report-text'
import { cellBoxOf, drawFrame, drawWatermark, renderReportCards, renderReportImage } from './report-image'
import type { DatasetQueryResult, ReportCompareStyle, ReportComponent, ReportDoc, ReportLayout } from './office-client'

/** 一笔账。`setLineDash` / `fillStyle` 这类赋值不入账——只看**画出来的那几笔**。
 *  `fill` / `font` 除外：它们是**赋值**，事后读 `ctx` 只剩最后一笔留下的那个值，所以底色与字号
 *  在落笔的**那一刻**抄一份（对比卡那几档要判的正是「这一道带子什么色、这一行什么字号」）。 */
interface Call {
  op: string
  args: unknown[]
  fill?: string
  font?: string
}

/** 只记账的 2D 上下文。样式属性（`fillStyle` / `font` …）是普通赋值，落在一个对象上就够了；
 *  `roundRect` 的最后一个参数是圆角，一并入账——标签的圆角与框的圆角是两个数，混了看不出来。 */
function recorder(): { ctx: CanvasRenderingContext2D; ops: Call[] } {
  const ops: Call[] = []
  const rec =
    (op: string) =>
    (...args: unknown[]) => {
      ops.push({ op, args })
    }
  const ctx: Record<string, unknown> = {
    beginPath: rec('beginPath'),
    fill: rec('fill'),
    stroke: rec('stroke'),
    moveTo: rec('moveTo'),
    lineTo: rec('lineTo'),
    roundRect: rec('roundRect'),
    setLineDash: rec('setLineDash'),
    save: rec('save'),
    restore: rec('restore'),
    translate: rec('translate'),
    rotate: rec('rotate'),
    // 宽度取「字数 × 字号」，只为让标题条有个确定宽度（真字体量出来的值这里不需要）
    measureText: (s: string) => ({ width: s.length * PANEL_TITLE_PX }),
  }
  // 带样式的那两笔：底色与字号是**赋值**，入账时不抄一份的话事后只剩最后一个值
  ctx.fillRect = (...args: unknown[]) => ops.push({ op: 'fillRect', args, fill: ctx.fillStyle as string })
  ctx.fillText = (...args: unknown[]) =>
    ops.push({ op: 'fillText', args, fill: ctx.fillStyle as string, font: ctx.font as string })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, ops }
}

const THEME = reportTheme('business')
const AT = { x: 10, y: 20 }
const COL = 100

/** 一个窗口框：外框 4 列 5 行落在 (1,2)。`inner` 那一份这一面不读（子卡按页绝对坐标画），
 *  但 `PanelFrame` 上必须有，所以照实给。 */
const frame = (patch: Partial<PanelFrame> = {}): PanelFrame => ({
  id: 'p1',
  outer: { x: 1, y: 2, w: 4, h: 5 },
  inner: { x: 1, y: 3, w: 4, h: 4 },
  headerRows: 1,
  title: '',
  pad: 6,
  bordered: true,
  depth: 1,
  parent: null,
  ...patch,
})

const draw = (f: PanelFrame) => {
  const { ctx, ops } = recorder()
  // 盒由调用方算（D3.6）——从前这里是 `drawFrame(ctx, f, AT, COL, THEME)`，`framePx` 在函数里算
  drawFrame(ctx, f, framePx(f, AT, COL), THEME)
  return ops
}

const opsOf = (ops: Call[], op: string) => ops.filter((c) => c.op === op)

describe('PNG 面：外框那一笔就长在作者拉的矩形上（不往外探）', () => {
  it('外框圆角矩形的四个数 = `outer` 换算成像素，逐项对齐卡片的宽高式子', () => {
    const [box] = opsOf(draw(frame()), 'roundRect')
    // 宽高直接写式子，不走 `cellWidth`：那一对是按**真画布宽**算的（`report-panels.spec.ts` 已钉
    // `framePx` 与它们同值），这里的 `COL` 是随手给的一个列步进
    expect(box.args).toEqual([
      AT.x + 1 * COL,
      AT.y + 2 * ROW_PITCH,
      4 * COL - GAP_PX, // 与同一格上的卡片同一个宽（栅格单位 → 像素就这一条）
      5 * ROW_PITCH - GAP_PX,
      PANEL_RADIUS_PX,
    ])
    expect(5 * ROW_PITCH - GAP_PX).toBe(cellHeight(5))
  })

  it('**框永远不铺底色**（2026-09-26 用户：「窗口彻底不要底色」）；边框开关只管自己那一笔', () => {
    // 有边框：两条 stroke（框一圈 + 标题栏下沿那条线），**fill 一笔都没有**
    const both = draw(frame())
    expect(opsOf(both, 'fill')).toHaveLength(0)
    expect(opsOf(both, 'stroke')).toHaveLength(2)
    // 关边框：只剩标题栏下沿那一笔（那条线**不属于边框开关**——它分开的是标题栏与内容区）
    const noBorder = draw(frame({ bordered: false }))
    expect(opsOf(noBorder, 'stroke')).toHaveLength(1)
    expect(opsOf(noBorder, 'setLineDash')).toHaveLength(0)
    // 两个都不出：圆角矩形一笔都不画，只剩那条分开标题栏的线
    const neither = draw(frame({ bordered: false, pad: 0 }))
    expect(opsOf(neither, 'roundRect')).toHaveLength(0)
    expect(opsOf(neither, 'fill')).toHaveLength(0)
    expect(opsOf(neither, 'stroke')).toHaveLength(0)
  })

  it('外框是**实线**（2026-09-26 起，与另外三个面同一条）——canvas 上一笔 dash 都不设', () => {
    // 从前这里是虚线：`setLineDash([3,3])` 之后得**当场复位**（dash 挂在 ctx 上不会自己恢复，
    // 下一张卡片的实线边会跟着变虚）。四个面统一成实线之后，那个坑连同复位一起没了。
    expect(opsOf(draw(frame()), 'setLineDash')).toHaveLength(0)
  })
})

describe('PNG 面：标题栏与标题那枚', () => {
  it('栏下沿那条线整 1px 落在 `headerBandPx(headerRows)` 处，左右各收 1 让开外框那一笔', () => {
    const f = frame({ headerRows: 2, bordered: false })
    const headH = headerBandPx(2)
    const boxX = AT.x + 1 * COL
    const boxW = 4 * COL - GAP_PX
    expect(opsOf(draw(f), 'moveTo')[0].args).toEqual([boxX + 1, AT.y + 2 * ROW_PITCH + headH])
    expect(opsOf(draw(f), 'lineTo')[0].args).toEqual([boxX + boxW - 1, AT.y + 2 * ROW_PITCH + headH])
    // 行 1 与行 2 那条线不是同一个高度（不然「标题栏行数」这个旋钮看着没生效）。
    // **栏高是整行**（`headerBandPx`，含下面那道缝）：分隔线画在栏的**下沿**、内容区从那儿起，
    // 于是子卡距分隔线 = `pad`，与左右下三边齐（2026-09-25）。
    expect(headerBandPx(2)).toBe(2 * ROW_PITCH)
    expect(headerBandPx(2)).toBeGreaterThan(headerBandPx(1))
  })

  it('**内边距关掉时那条线不画**（`pad === 0`）：子卡上边这时贴着内容区上沿，线压在卡自己的边框上', () => {
    // 2026-09-26 用户：内边距关掉之后，分隔线与子卡的上边框并成两笔还看得见错位
    expect(opsOf(draw(frame({ headerRows: 1, bordered: false })), 'moveTo')).toHaveLength(1)
    expect(opsOf(draw(frame({ headerRows: 1, pad: 0, bordered: false })), 'moveTo')).toHaveLength(0)
  })

  it('标题栏顶满整个框（h=1、rows=1）时不画那条线——它已经和框的下沿重合了', () => {
    const f = frame({ outer: { x: 1, y: 2, w: 4, h: 1 }, headerRows: 1, bordered: false })
    expect(bandPx(1)).toBe(cellHeight(1))
    expect(draw(f)).toHaveLength(0)
  })

  it('标题那枚的左边距 = **本窗口的 `pad`**（与它下面那张卡左边缘对齐），在标题栏里居中', () => {
    // 2026-09-26 用户：「开启内边后，标题栏左右的内边保持一致，关闭后为 0」。
    // 从前是「按层数往右让」（8 / 22）——内层窗口本来就在外框的内容区里，两枚标题天然错开，
    // 那条错位规则随之退役。
    const one = frame({ title: '华东' }) // pad: 6
    const [bar1] = opsOf(draw(one), 'roundRect').slice(-1)
    const boxX = AT.x + 1 * COL
    const boxY = AT.y + 2 * ROW_PITCH
    const barY = boxY + (headerBandPx(1) - PANEL_TITLE_LINE) / 2
    expect(bar1.args).toEqual([
      boxX + 6, // = pad
      barY,
      2 * PANEL_TITLE_PX + PANEL_PADX * 2, // 两个字 + 左右各一圈内边距
      PANEL_TITLE_LINE,
      PANEL_TITLE_RADIUS_PX,
    ])
    // 字写在标题条里，垂直居中（那一笔是最后画的）
    expect(opsOf(draw(one), 'fillText')[0].args).toEqual(['华东', boxX + 6 + PANEL_PADX, barY + (PANEL_TITLE_LINE - PANEL_TITLE_PX) / 2])

    // 关闭内边距（pad = 0）→ 左边距 0，贴着框的左边
    const [bar0] = opsOf(draw(frame({ title: '华东', pad: 0 })), 'roundRect').slice(-1)
    expect(bar0.args[0]).toBe(boxX)
    expect(bar0.args[1]).toBe(barY)
  })

  it('标题空着 → 不铺标签底也不写字（框上就那几笔，没有一枚空标签）', () => {
    const ops = draw(frame())
    expect(opsOf(ops, 'fillText')).toHaveLength(0)
    // 只剩外框那一笔描边（加上标题栏下沿那条线），标签那一枚不见了
    expect(opsOf(ops, 'roundRect')).toHaveLength(1)
    expect(opsOf(ops, 'fill')).toHaveLength(0)
  })
})

/** PNG 面的水印层（§7 E1c.2）。与 HTML 面那层 CSS 是同一个观感，但这边是**真画上去的**：
 *  出界与否、转了多少度、用哪个颜色，都只在笔画上看得出来。 */
describe('PNG 面：水印那一层', () => {
  const WM = { text: '华东大区', id: 'SP-20260925-AB12CD34', line: '本件为 华东大区 于 2026-09-25 专阅 · SP-20260925-AB12CD34' }
  const TILE = wmTile(WM)
  const W = 1200
  const H = 900
  const COLOR = '#333'

  const draw = (w = W, h = H) => {
    const { ctx, ops } = recorder()
    drawWatermark(ctx, w, h, WM, COLOR)
    return ops
  }

  it('写的字全是同一个瓦片（名字 · 编号），不掺别的字', () => {
    const texts = opsOf(draw(), 'fillText').map((c) => c.args[0])
    expect(new Set(texts)).toEqual(new Set([TILE]))
    // 编号在瓦片里——页脚在长图上只在末尾出现一次，截图裁中段就只剩这一层了
    expect(TILE).toContain(WM.id)
  })

  /** 铺的范围按**对角线**给：转 28° 之后画布四角会转进来，只按画布矩形铺的话角上会留白，
   *  而留白的那一角正是「裁下来就没有水印」的那一块。 */
  it('铺到对角线之外（画布四角也盖得住）', () => {
    const xs = opsOf(draw(), 'fillText').map((c) => Number(c.args[1]))
    const ys = opsOf(draw(), 'fillText').map((c) => Number(c.args[2]))
    const diag = Math.hypot(W, H)
    expect(Math.min(...xs)).toBeLessThanOrEqual(-Math.floor(W / 2))
    expect(Math.max(...xs) - W).toBeGreaterThanOrEqual(Math.floor(W / 2))
    expect(Math.min(...ys)).toBeLessThanOrEqual(-Math.floor(H / 2))
    expect(Math.max(...ys) - H).toBeGreaterThanOrEqual(Math.floor(H / 2))
    // 网格本身也够大：格数 × 格距 ≥ 对角线，才谈得上「转到哪个角度都盖满」
    expect(Math.ceil(diag / WM_CELL_W) * WM_CELL_W).toBeGreaterThanOrEqual(diag)
    expect(Math.ceil(diag / WM_CELL_H) * WM_CELL_H).toBeGreaterThanOrEqual(diag)
  })

  it('浓淡与角度就是那三个常量，颜色用调用方给的（页面的正文色）', () => {
    const { ctx, ops } = recorder()
    drawWatermark(ctx, W, H, WM, COLOR)
    expect((ctx as unknown as { globalAlpha: number }).globalAlpha).toBe(WM_ALPHA)
    expect((ctx as unknown as { fillStyle: string }).fillStyle).toBe(COLOR)
    expect((ctx as unknown as { font: string }).font).toContain(`${WM_SIZE_PX}px`)
    expect(opsOf(ops, 'rotate')[0].args[0]).toBeCloseTo((WM_ANGLE_DEG * Math.PI) / 180, 10)
    // 转在**中心**：先平移到中点，转完再平移回来（直接在原点转的话整层会歪到画布外）
    expect(opsOf(ops, 'translate').map((c) => c.args)).toEqual([
      [W / 2, H / 2],
      [-W / 2, -H / 2],
    ])
  })

  /** `globalAlpha` 挂在 ctx 上、不会自己恢复：不复位的话**后面画的每一笔都是 6% 透明**
   *  （同一条纪律见上面 `setLineDash` 那条）。这一层是最后画的，但长图/分页是同一只 ctx 连着画。 */
  it('save / restore 成对（透明度与旋转都不留给下一张图）', () => {
    const ops = draw()
    expect(opsOf(ops, 'save')).toHaveLength(1)
    expect(opsOf(ops, 'restore')).toHaveLength(1)
    expect(ops[0].op).toBe('save')
    expect(ops.at(-1)?.op).toBe('restore')
  })

  it('画布大小换了，格数跟着换（不是按固定张数铺的）', () => {
    expect(opsOf(draw(), 'fillText').length).not.toBe(opsOf(draw(300, 200), 'fillText').length)
    expect(opsOf(draw(300, 200), 'fillText').length).toBeLessThan(opsOf(draw(), 'fillText').length)
  })
})

describe('PNG 面：子卡按**自己那一层**摆（D3.6）', () => {
  const card = (id: string, layout: ReportLayout): ReportComponent => ({ id, type: 'kpi', layout }) as ReportComponent
  const box = (id: string, layout: ReportLayout, extra: Partial<ReportComponent> = {}): ReportComponent =>
    ({ id, type: 'panel', layout, ...extra }) as ReportComponent
  /** 声明直接子卡（`children` 顶格在组件上——D3.1 的决定）。 */
  const kids = (c: ReportComponent, ids: string[]): ReportComponent => ({ ...c, children: ids }) as ReportComponent
  const doc = (...components: ReportComponent[]): ReportDoc =>
    ({ version: '1', report: { name: '报表' }, dataSources: [], pages: [{ id: 'p1', title: '第 1 页', components }] }) as ReportDoc

  const COL = cellWidth(1) + GAP_PX // 页的列步进
  const AT = { x: IMAGE_PAD, y: 40 }

  it('老定义：盒就是**页**那一套（页原点 + 页列步进），与 D3.6 之前逐位相同', () => {
    // 这一面从前是 `IMAGE_PAD + layout.x * col` 与 `cellWidth(layout.w)` 手写的。摆放改走
    // `placementOf` 之后，这一条钉的是「老定义一个像素都不动」——父链恒为空，链走完还是页自己。
    const d = doc(box('P', { x: 0, y: 0, w: 12, h: 10 }), card('k', { x: 3, y: 2, w: 4, h: 3 }))
    expect(cellBoxOf(d, 'p1', d.pages![0].components![1], AT)).toEqual({
      x: AT.x + 3 * COL,
      y: AT.y + 2 * ROW_PITCH,
      w: cellWidth(4),
      h: cellHeight(3),
    })
  })

  it('显式两层：子卡的盒按**父的内容区**算——宽也跟着换（漏一层就是宽还是页那一套）', () => {
    const outer = { x: 0, y: 0, w: 12, h: 10 }
    const d = doc(kids(box('P', outer), ['k']), card('k', { x: 1, y: 2, w: 3, h: 2 }))
    const pageBox = rectPx(outer, AT, COL) // 框自己仍在页上
    const innerCol = cellWidth(1, panelInnerWidth(pageBox.w, PANEL_PAD_DEFAULT)) + GAP_PX
    // **行距也是分层的**（2026-09-25）：框里那一层的行距 = 父层行距 − 2 × pad ÷ 内容区行数。
    // P 是 10 行、一行标题栏、pad 12 ⇒ 内容区 9 行。
    const innerRow = innerRowPitch(10, 1, PANEL_PAD_DEFAULT, ROW_PITCH)
    const g = cellBoxOf(d, 'p1', d.pages![0].components![1], AT)
    expect(g).toEqual({
      // 原点：框左上角 + 一圈内边距（x）、+ 标题栏那一整行（按**父层**行距）+ 内边距（y），
      // 再往下走子卡自己的 `y × 本层行距`
      x: pageBox.x + PANEL_PAD_DEFAULT + 1 * innerCol,
      y: pageBox.y + ROW_PITCH + PANEL_PAD_DEFAULT + 2 * innerRow,
      w: cellWidth(3, panelInnerWidth(pageBox.w, PANEL_PAD_DEFAULT)),
      h: cellHeight(2, innerRow),
    })
    // 最要紧的一条：**同一张 `w=3` 的卡，两层里的宽不是同一个数**——用页的宽建位图/画壳，
    // 症状就是长图上子卡比它在 HTML 面里宽（或压着邻卡）。
    expect(g.w).toBeLessThan(cellWidth(3))
    // 高也分层了：窗口里的行距比页的窄，同一张 2 行的卡在里面矮一点
    expect(innerRow).toBeLessThan(ROW_PITCH)
    expect(g.h).toBeLessThan(cellHeight(2))
  })

  it('框套框：内框也在**父的内容区**里（不是页原点），层级各按各的算', () => {
    const d = doc(
      kids(box('P0', { x: 1, y: 0, w: 10, h: 10 }), ['P1']),
      kids(box('P1', { x: 0, y: 1, w: 8, h: 6 }), []),
    )
    const comps = d.pages![0].components!
    const p0 = cellBoxOf(d, 'p1', comps[0], AT)
    const p1 = cellBoxOf(d, 'p1', comps[1], AT)
    // P0 在页上（x=1 列），P1 在 P0 的内容区上（x=0 → 就是 P0 左上角 + 一圈内边距）
    expect(p0.x).toBe(AT.x + 1 * COL)
    expect(p1.x).toBe(p0.x + PANEL_PAD_DEFAULT)
    // P0 10 行 ⇒ 它内容区那一层行距收成这个数；P1 自己的 `y=1` 落在那一层上
    const p0Row = innerRowPitch(10, 1, PANEL_PAD_DEFAULT, ROW_PITCH)
    expect(p1.y).toBe(p0.y + ROW_PITCH + PANEL_PAD_DEFAULT + 1 * p0Row)
    expect(p1.w).toBe(cellWidth(8, panelInnerWidth(p0.w, PANEL_PAD_DEFAULT)))
  })
})

// ---------------------------------------------------------------------------
// 富文本（§22.6）：这一面**自己折行、自己落笔**，与 HTML 那两面不共用画法
// ---------------------------------------------------------------------------

/** 整张图那一路要 `document.createElement('canvas')`（node 里没有 DOM）。塞一个只记账的
 *  canvas 进去，验的还是「第几笔、写的什么字、**当时挂的是哪副字面**」。
 *  `measureText` 按当前 `ctx.font` 给宽（`700` 那副更宽）：字面挂错时**不崩、只是画错**，
 *  不在坐标与字面上留痕就量不出来。 */
type StubCall = { op: string; args: unknown[]; font: string; fill: string }

function canvasStub() {
  const ops: StubCall[] = []
  const state: Record<string, unknown> = {
    font: '', textAlign: 'left', textBaseline: 'top', fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1,
  }
  const ctx = new Proxy(state, {
    get(t, k) {
      if (typeof k === 'symbol') return undefined
      const name = String(k)
      if (name in t) return t[name]
      if (name === 'measureText') {
        return (s: string) => ({ width: String(s).length * (String(t.font).startsWith('700') ? 11 : 7) })
      }
      return (...args: unknown[]) => {
        // `font` / `fillStyle` 是**赋值**，事后读 ctx 只剩最后一笔留下的那个值，所以在落笔的
        // 那一刻抄一份（对比卡那几档要判的正是「这一道带子什么色、这一行什么字号」）
        ops.push({
          op: name,
          args,
          font: name === 'fillText' ? String(t.font) : '',
          fill: name === 'fillText' || name === 'fillRect' ? String(t.fillStyle) : '',
        })
      }
    },
    set(t, k, v) {
      t[String(k)] = v
      return true
    },
  }) as unknown as CanvasRenderingContext2D
  return { cv: { width: 0, height: 0, getContext: () => ctx }, ops }
}

/** 画一张**只有这一个文本块**的图（页名关掉：那一行也是 `fillText`，会混进来），
 *  取回它落的每一笔。 */
async function fillTextsOf(text: string, textStyle?: ReportComponent['textStyle']) {
  const { cv, ops } = canvasStub()
  const report = {
    version: '1',
    report: { name: '报表' },
    dataSources: [],
    pages: [{ id: 'p1', title: '第 1 页', components: [{ id: 'x1', type: 'text', layout: { x: 0, y: 0, w: 9, h: 3 }, text, ...(textStyle ? { textStyle } : {}) }] }],
  } as unknown as ReportDoc
  vi.stubGlobal('document', { createElement: () => cv })
  try {
    await renderReportImage(report, {}, { showPageNames: false })
  } finally {
    vi.unstubAllGlobals()
  }
  return ops.filter((o) => o.op === 'fillText')
}

describe('PNG 面：富文本（§22.6）', () => {
  const LINE_H = Math.round(TEXT_TIERS.body.px * TEXT_TIERS.body.lineHeight)
  const GAP = Math.round(TEXT_TIERS.body.px * TEXT_PARA_GAP_EM)

  it('勾了富文本：换行分成两段，段间让出半行字（`\n` 不再是「下一行」而是「下一段」）', async () => {
    const ops = await fillTextsOf('第一段\n第二段', { rich: true })
    expect(ops.map((o) => o.args[0])).toEqual(['第一段', '第二段'])
    expect(ops[1].args[2]).toBe((ops[0].args[2] as number) + LINE_H + GAP)
    // 顶对齐时第一段**不动**：段距只挂在第二段起的那几行上，整块不会整体下沉
    expect(ops[0].args[2]).toBe((await fillTextsOf('第一段'))[0].args[2])
  })

  it('不勾（存量定义）：同一个 `\n` 只是一行挨一行，两个星号也原样印出来', async () => {
    const ops = await fillTextsOf('第一段\n第二段')
    expect(ops[1].args[2]).toBe((ops[0].args[2] as number) + LINE_H)
    const stars = await fillTextsOf('**粗**')
    expect(stars.map((o) => o.args[0])).toEqual(['**粗**'])
    expect(stars[0].font.startsWith('700')).toBe(false)
  })

  it('一行里夹着强调：**逐段换字面**，前后那两段仍是档位那一副', async () => {
    const ops = await fillTextsOf('本月 **华东** 最高', { rich: true })
    expect(ops.map((o) => o.args[0])).toEqual(['本月 ', '华东', ' 最高'])
    // 这一条是这一面最容易错的一处：宽是**量一段、画一段**交替来的，先画后量的话
    // 画的用的是**上一段**的字面——粗的那段变细、紧跟的细段反而变粗
    expect(ops.map((o) => o.font.startsWith('700'))).toEqual([false, true, false])
    // 逐段往后推：后一段的起点 = 前一段的起点 + 前一段自己量出来的宽
    expect(ops[1].args[1]).toBe((ops[0].args[1] as number) + 3 * 7)
    expect(ops[2].args[1]).toBe((ops[1].args[1] as number) + 2 * 11)
  })

  it('段距**算进整块高度**：底对齐时整块被顶上去那半行字', async () => {
    // 不算进 `totalH` 的话，「中/底」两档的整块会被顶下去半行——而那是**只有勾了富文本**
    // 才看得出来的偏移（不勾的报表一个像素都不动，所以别的判据都照不到它）
    const rich = await fillTextsOf('第一段\n第二段', { valign: 'bottom', rich: true })
    const plain = await fillTextsOf('第一段\n第二段', { valign: 'bottom' })
    expect(rich[0].args[2]).toBe((plain[0].args[2] as number) - GAP)
    expect(rich[1].args[2]).toBe((plain[1].args[2] as number) - GAP + GAP)
  })
})

describe('PNG 面：对比卡的版面五档（§22.10 S1–S3 + S5）', () => {
  // 这一面与 PPTX 是**自己算版面**的两面（不经过 DOM），所以行高、字号、带子各要量一遍。
  // 那一面判的是「计划里的数」，这一面判的是「笔落在哪个坐标、当时挂的是哪副字面、什么颜色」——
  // 两面的数同源（`compareBoxOf`），但落笔各写各的，谁哪天在自己那一面写一份私有的行高，
  // 症状是「屏幕上好好的、长图里行距不一样」，其余四个面一点异常都看不出来。
  const CMP_RESULT: DatasetQueryResult = {
    ok: true,
    columns: [
      { name: '区域', role: 'dimension' },
      { name: '营业额', role: 'measure' },
      { name: '营业额 上年', role: 'measure' },
    ],
    rows: [
      ['华东', 300, 100],
      ['华南', 100, 100],
    ],
    rowCount: 2,
  }
  const CMP_LABELS = { cur: '本期值', base: '基期', diff: '增减', pct: '增减幅', rate: '达成率', share: '占比' }

  /** 画一张**只有这一张对比卡**的图（页名关掉：那一行也是 `fillText`，会混进来）。 */
  async function cmpOps(style?: ReportCompareStyle) {
    const { cv, ops } = canvasStub()
    const report = {
      version: '1',
      report: { name: '报表' },
      dataSources: [],
      pages: [{
        id: 'p1',
        title: '第 1 页',
        components: [{
          id: 'c1',
          type: 'compare',
          layout: { x: 0, y: 0, w: 12, h: 6 },
          data: { query: {} },
          compare: { baseline: { kind: 'const', value: 100 }, ...(style ? { style } : {}) },
        }],
      }],
    } as unknown as ReportDoc
    vi.stubGlobal('document', { createElement: () => cv })
    try {
      await renderReportImage(report, { c1: CMP_RESULT }, { showPageNames: false, compare: CMP_LABELS })
    } finally {
      vi.unstubAllGlobals()
    }
    return ops
  }
  const rects = (ops: StubCall[]) => ops.filter((o) => o.op === 'fillRect')
  /** 表头那一层底：图底那次 `fillRect` 是整张图高，只有表头这一笔是表格那支常量高 */
  const headRect = (ops: StubCall[], h: number) => rects(ops).find((o) => o.args[3] === h)
  /** 某一行标签那一笔（取第一个参数是那个字的 `fillText`） */
  const labelAt = (ops: StubCall[], s: string) => ops.find((o) => o.op === 'fillText' && o.args[0] === s)
  /** 量出来的行距：两个标签那一笔的 y 之差 */
  const rowPitch = (ops: StubCall[]) =>
    (labelAt(ops, '华南')!.args[2] as number) - (labelAt(ops, '华东')!.args[2] as number)

  it('缺省档：表头底就是 `TABLE_HEAD_H`、行距就是 `TABLE_ROW_H`、正文 13px——加这个字段之前那张卡', async () => {
    const ops = await cmpOps()
    const head = headRect(ops, TABLE_HEAD_H)
    expect(head).toBeTruthy()
    expect(head!.fill).toBe(THEME.page.headBg)
    expect(rowPitch(ops)).toBe(TABLE_ROW_H)
    expect(labelAt(ops, '华东')!.font.startsWith('13px')).toBe(true)
    // 表头那副是同一号字、只是粗一点（这一档表头与正文同号）
    expect(ops.some((o) => o.op === 'fillText' && o.args[0] === '本期值' && o.font.startsWith('600 13px'))).toBe(true)
  })

  it('字号档与行距档：表头底那一层与行距都跟着走，正文那副字面也换', async () => {
    // 手算的锚：18px 那档的行盒 round(18×1.57)=28，紧凑档表头纵向内边距 4 → 表头 37、行距 35
    const ops = await cmpOps({ tier: 'title', density: 'compact' })
    expect(headRect(ops, 28 + 4 * 2 + 1)).toBeTruthy()
    expect(rowPitch(ops)).toBe(28 + 3 * 2 + 1)
    expect(labelAt(ops, '华东')!.font.startsWith('18px')).toBe(true)
    // 密 → 松：同档字号下只动内边距（13px 那档的行盒是 20）
    expect(rowPitch(await cmpOps({ density: 'loose' }))).toBe(20 + 8 * 2 + 1)
  })

  it('标题：画在表格上面那一条里，并把表格整体压低 `COMPARE_TITLE.box`', async () => {
    const ops = await cmpOps({ title: '各区域销售对比' })
    const ttl = labelAt(ops, '各区域销售对比')
    expect(ttl).toBeTruthy()
    expect(ttl!.font.startsWith('600 14px')).toBe(true)
    // 让高度：表格顶（表头那一笔的 y）比不带标题时低了正好那一条——不让的话卡片定高裁切，
    // 最后一行会被顶出去，而「少了一行」在这一面上看不出是裁切还是数据本来就少
    expect(headRect(ops, TABLE_HEAD_H)!.args[1]).toBe(
      (headRect(await cmpOps(), TABLE_HEAD_H)!.args[1] as number) + COMPARE_TITLE.box,
    )
    // 标题在表格上面（y 更小）
    expect(ttl!.args[2]).toBeLessThan(headRect(ops, TABLE_HEAD_H)!.args[1] as number)
  })

  it('隔行底色：偶数行垫一层，色取主题那条「字色压 5%」，高度就是那一行', async () => {
    const ops = await cmpOps({ zebra: true })
    const tint = compareTint(THEME)
    const bands = rects(ops).filter((o) => o.fill === tint.zebra)
    // 两行正文档 → 只铺第 2 行（与产物那条 `nth-child(even)` 同一条：那边从 1 数、这边从 0 数）
    expect(bands).toHaveLength(1)
    expect(bands[0].args[1]).toBe((headRect(ops, TABLE_HEAD_H)!.args[1] as number) + TABLE_HEAD_H + TABLE_ROW_H)
    expect(bands[0].args[3]).toBe(TABLE_ROW_H)
    // 画面上用的是**半透明**那一支（不透明那支是给 pptx 的：它只认 6 位 hex）
    expect(tint.zebra).not.toBe(tint.zebraSolid)
    expect(rects(await cmpOps()).some((o) => o.fill === tint.zebra)).toBe(false)
  })

  it('表头不画那一档：那层底不画，第一行直接顶到最上面（行距照旧）', async () => {
    const ops = await cmpOps({ head: 'none' })
    expect(headRect(ops, TABLE_HEAD_H)).toBeUndefined()
    const bare = await cmpOps()
    expect(labelAt(ops, '华东')!.args[2]).toBe((labelAt(bare, '华东')!.args[2] as number) - TABLE_HEAD_H)
    // 行距不受影响（`headH: 0` 只改表头那一截，正文那一档自己那一份内边距照旧）
    expect(rowPitch(ops)).toBe(TABLE_ROW_H)
  })
})

describe('PNG 面：对比卡的表尾合计行（§22.10 G3）', () => {
  // 这一面与 HTML 那一面判的是同一件事的两头：那边判「`<tfoot>` 里那几个字与它的位置」，
  // 这边判「笔落在哪个坐标、当时挂的是哪副字面、什么颜色」。合计那一格的字**只可能来自
  // 取数那一层多算的那一行**（`values.totals`：去掉分组维度再算一次），所以它在下面那份
  // 夹具里**故意不等于正文两行之和**——判据要认得出「他到底读了哪一行」，两个数就不能相等。
  const CMP_RESULT_T: CellValues = {
    ok: true,
    columns: [
      { name: '区域', role: 'dimension' },
      { name: '营业额', role: 'measure' },
      { name: '营业额 上年', role: 'measure' },
    ],
    rows: [
      ['华东', 300, 100],
      ['华南', 100, 150],
    ],
    rowCount: 2,
    // 正文本期是 300 + 100，合计那一格印的却是 480（合计行读的是 `totals`，两者没有算术关系）
    totals: [480, 260],
  }
  const CMP_LABELS_T = { cur: '本期值', base: '基期', diff: '增减', pct: '增减幅', rate: '达成率', share: '占比' }

  /** 画一张**只有这一张对比卡**的图（页名关掉：那一行也是 `fillText`，会混进来）。
   *  `totals` 那一项是这一面的**产物文案兜底**（`opts.totals ?? '合计'`）：不传也有字，
   *  所以「没文案」这条抑制在这一面上根本走不到——那一档由模型那条路自己守（见
   *  `report-compare.spec.ts`）。 */
  async function totOps(compare: ReportComponent['compare'] = { baseline: { kind: 'measure' }, totals: true }, result?: CellValues) {
    const { cv, ops } = canvasStub()
    const report = {
      version: '1',
      report: { name: '报表' },
      dataSources: [],
      pages: [{
        id: 'p1',
        title: '第 1 页',
        components: [{
          id: 'c1',
          type: 'compare',
          layout: { x: 0, y: 0, w: 12, h: 6 },
          data: { query: {} },
          compare,
        }],
      }],
    } as unknown as ReportDoc
    vi.stubGlobal('document', { createElement: () => cv })
    try {
      await renderReportImage(report, { c1: result ?? CMP_RESULT_T }, { showPageNames: false, compare: CMP_LABELS_T, totals: '合计' })
    } finally {
      vi.unstubAllGlobals()
    }
    return ops
  }
  const rectsOf = (ops: StubCall[]) => ops.filter((o) => o.op === 'fillRect')
  const at = (ops: StubCall[], s: string) => ops.find((o) => o.op === 'fillText' && o.args[0] === s)
  /** 表尾那一层底：表头底与正文的行高都不是卡片底色，全图只有这一笔是（卡片那圈壳走的是
   *  `fill()`，不入这一本账） */
  const footRect = (ops: StubCall[]) => rectsOf(ops).find((o) => o.fill === THEME.page.cardBg)
  const headTop = (ops: StubCall[]) => rectsOf(ops).find((o) => o.args[3] === TABLE_HEAD_H)!.args[1] as number

  it('开了开关就多一行：字来自取数那一层回来的合计，整行按表头那支字面（加粗）', async () => {
    const ops = await totOps()
    const foot = footRect(ops)
    expect(foot).toBeTruthy()
    expect(foot!.args[3]).toBe(TABLE_ROW_H)
    // 首格那一句与表格那张卡的表尾同一句；整行加粗（表头那支 600，正文那支没有 600）
    const lbl = at(ops, '合计')!
    expect(lbl.font.startsWith('600 13px')).toBe(true)
    expect(lbl.fill).toBe(THEME.page.text)
    // 本期 / 对照 / 差额 / 差额率：480 与 260 是 `totals` 那一行（不是正文两行之和）
    expect(at(ops, '480')!.fill).toBe(THEME.page.text)
    expect(at(ops, '260')).toBeTruthy()
    const dif = at(ops, '▲ +220')!
    expect(dif.fill).toBe(THEME.tone.good)
    expect(at(ops, '+84.6%')).toBeTruthy()
  })

  it('落在表格最下面，节奏与正文同一份；正文那两行一个像素都没动', async () => {
    const on = await totOps()
    const off = await totOps({ baseline: { kind: 'measure' } })
    // 表尾紧接最后一行正文：表头底 + 两行正文
    expect(footRect(on)!.args[1]).toBe(headTop(on) + TABLE_HEAD_H + TABLE_ROW_H * 2)
    // 正文那两行的落笔逐字与不开时相同（合计行**不占正文的下标**，所以行距、行数都不受影响）
    for (const s of ['华东', '300', '100', '华南', '▲ +200']) {
      expect(at(on, s)!.args[2]).toBe(at(off, s)!.args[2] as number)
    }
    // 首格那一笔的纵向偏移与正文行同一份（`bx.rowY + halfLead(bx.px)`）：合计行不是另起一套节奏
    const bodyLead = (at(off, '华东')!.args[2] as number) - (headTop(off) + TABLE_HEAD_H)
    expect((at(on, '合计')!.args[2] as number) - (footRect(on)!.args[1] as number)).toBe(bodyLead)
  })

  it('合计行不吃迷你条：那一行上没有杠（一行之和与单个分组比长短读不出东西）', async () => {
    const on = await totOps()
    const footY = footRect(on)!.args[1] as number
    // 表尾那一带只许有一笔（就是那层底）：迷你条一根是「零线 10px + 每段 4px」两笔起步，
    // 真画上去这里当场就不是 1 了
    expect(rectsOf(on).filter((o) => (o.args[1] as number) >= footY)).toHaveLength(1)
    // 阳性对照：正文那两行是有杠的（不然上面那条对一个「压根没开条」的卡也成立）
    expect(rectsOf(on).filter((o) => (o.args[1] as number) < footY).length).toBeGreaterThan(0)
  })

  it('开关没开、取数没回来那一行、或压根没有分组维度时都不画', async () => {
    // 开关没开（老定义就是这一档：这一面一个字节都不多）
    const off = await totOps({ baseline: { kind: 'measure' } })
    expect(at(off, '合计')).toBeUndefined()
    expect(footRect(off)).toBeUndefined()
    // 开关开了、取数那边没回来那一行（没查 / 手工改过的产物）
    const noRow = await totOps(undefined, { ...CMP_RESULT_T, totals: undefined })
    expect(at(noRow, '合计')).toBeUndefined()
    // 没有分组维度：这张卡本来就只有一行，表尾是重影
    const noDim = await totOps(undefined, {
      ...CMP_RESULT_T,
      columns: CMP_RESULT_T.columns!.slice(1),
      rows: [[480, 260]],
    })
    expect(at(noDim, '合计')).toBeUndefined()
  })

  it('文案走那一面的兜底：不传也有字（产物上那句不会空着）', async () => {
    const { cv, ops } = canvasStub()
    const report = {
      version: '1',
      report: { name: '报表' },
      dataSources: [],
      pages: [{
        id: 'p1',
        title: '第 1 页',
        components: [{
          id: 'c1',
          type: 'compare',
          layout: { x: 0, y: 0, w: 12, h: 6 },
          data: { query: {} },
          compare: { baseline: { kind: 'measure' }, totals: true },
        }],
      }],
    } as unknown as ReportDoc
    vi.stubGlobal('document', { createElement: () => cv })
    try {
      await renderReportImage(report, { c1: CMP_RESULT_T }, { showPageNames: false, compare: CMP_LABELS_T })
    } finally {
      vi.unstubAllGlobals()
    }
    expect(at(ops, '合计')).toBeTruthy()
  })
})

describe('PNG 面：对比卡的条件格式（§22.10 G4）', () => {
  // 与 HTML / PPTX 两面判的是同一件事——**那一格的字用了哪一支色**——只是这一面的落笔是
  // `fillText` 上抄下来的 `fill`。规则 / 它的 `else` / `goodWhen` 三档谁赢归
  // `report-compare.spec.ts`；这一面要咬的是「模型算完那个色档之后，这一面**确实查了表**」。
  const CMP_RESULT_F: DatasetQueryResult = {
    ok: true,
    columns: [
      { name: '区域', role: 'dimension' },
      { name: '营业额', role: 'measure' },
      { name: '营业额 上年', role: 'measure' },
    ],
    // 一涨一跌：涨的那行命中规则，跌的那行没命中（走 `else` 或走回落），两条路各一次
    rows: [['华东', 300, 100], ['华南', 100, 150]],
    rowCount: 2,
  }
  const CMP_LABELS_F = { cur: '本期值', base: '基期', diff: '增减', pct: '增减幅', rate: '达成率', share: '占比' }

  /** 画一张**只有这一张对比卡**的图，条件格式由入参给（页名关掉：那一行也是 `fillText`）。 */
  async function opsWith(format: ReportComponent['format']) {
    const { cv, ops } = canvasStub()
    const report = {
      version: '1',
      report: { name: '报表' },
      dataSources: [],
      pages: [{
        id: 'p1',
        title: '第 1 页',
        components: [{
          id: 'c1',
          type: 'compare',
          layout: { x: 0, y: 0, w: 12, h: 6 },
          data: { query: {} },
          compare: { baseline: { kind: 'measure' } },
          format,
        }],
      }],
    } as unknown as ReportDoc
    vi.stubGlobal('document', { createElement: () => cv })
    try {
      await renderReportImage(report, { c1: CMP_RESULT_F }, { showPageNames: false, compare: CMP_LABELS_F })
    } finally {
      vi.unstubAllGlobals()
    }
    return ops
  }
  const at = (ops: StubCall[], s: string) => ops.find((o) => o.op === 'fillText' && o.args[0] === s)

  it('命中的那一格按规则上色、没命中的那一格走 `else`——两档都压得住涨跌色', async () => {
    const ops = await opsWith([{ col: 'diff', kind: 'threshold', steps: [{ gte: 0, tone: 'warn' }], else: 'good' }])
    // 华东 +200 命中 ≥0 ⇒ warn（不配规则时它是 good）
    expect(at(ops, '▲ +200')!.fill).toBe(THEME.tone.warn)
    // 华南 -50 一档都不中 ⇒ `else` 的 good（按涨跌本该是 bad）
    expect(at(ops, '▼ -50')!.fill).toBe(THEME.tone.good)
  })

  it('规则里没有 `else` 时，没命中的那一格回落涨跌色（这一面照样读得到那个档）', async () => {
    const ops = await opsWith([{ col: 'diff', kind: 'threshold', steps: [{ gte: 0, tone: 'warn' }] }])
    expect(at(ops, '▼ -50')!.fill).toBe(THEME.tone.bad)
  })

  it('本期那一格也能上色（G4 之前这一面的三格一律是正文色）', async () => {
    const hit = await opsWith([{ col: 'cur', kind: 'threshold', steps: [{ gte: 200, tone: 'bad' }] }])
    expect(at(hit, '300')!.fill).toBe(THEME.tone.bad)
    // 阴性对照：不配规则的同一格是正文色（不然上面那条对一个「本来就染红」的卡也成立）
    const plain = await opsWith(undefined)
    expect(at(plain, '300')!.fill).toBe(THEME.page.text)
  })
})

/* ------------------------------ 卡片头（2026-10-14） ------------------------------ */

describe('PNG 面：卡片头（大标题 / 小标题）', () => {
  // 🔴 用户 2026-10-14 报的是**另一个面**（预览里加了标题不显示 —— HTML 面漏了 chart/text/image
  // 三型）；顺着查的时候发现**这一面整面都没画过头**（这一面是手绘的，不像 HTML 面共用
  // `cellBodyHtml`），于是「导出 PNG/PDF 标题没了」是同一个病。两处一起修的，两处各钉一条。
  async function opsOf(comp: ReportComponent, headAlign?: 'left' | 'center' | 'right') {
    const { cv, ops } = canvasStub()
    const report = {
      version: '1',
      report: { name: '报表', ...(headAlign ? { headAlign } : {}) },
      dataSources: [],
      pages: [{ id: 'p1', title: '第 1 页', components: [comp] }],
    } as unknown as ReportDoc
    vi.stubGlobal('document', { createElement: () => cv })
    try {
      await renderReportImage(report, {}, { showPageNames: false })
    } finally {
      vi.unstubAllGlobals()
    }
    return ops.filter((o) => o.op === 'fillText')
  }
  const at = (ops: StubCall[], s: string) => ops.find((o) => o.args[0] === s)
  const TEXT: ReportComponent = { id: 'x1', type: 'text', layout: { x: 0, y: 0, w: 12, h: 4 }, text: '正文那句话' }
  const HEADED: ReportComponent = { ...TEXT, head: { title: '大标题', subtitle: '小标题' } }

  it('🔴 两行都画出来了，字号与颜色走的是共用那一份（14/600 主色、12 次色）', async () => {
    const ops = await opsOf(HEADED)
    const title = at(ops, '大标题')
    const sub = at(ops, '小标题')
    expect(title, '大标题没画出来').toBeTruthy()
    expect(sub, '小标题没画出来').toBeTruthy()
    expect(title!.font.startsWith('600')).toBe(true)
    expect(title!.fill).toBe(THEME.page.text)
    expect(sub!.fill).toBe(THEME.page.muted)
  })

  it('🔴 正文整体下移**头的那个高**——下移量与 `report-cell.headPxOf` 是同一个数', async () => {
    // 这一条钉的是「四个面同一组数」：长图这一面自己算一套（还写错几个像素）的话，
    // 症状是「导出里标题把那行字压掉一点」，谁也不会为这个去查代码。
    const plain = at(await opsOf(TEXT), '正文那句话')
    const headed = at(await opsOf(HEADED), '正文那句话')
    expect(headed!.args[2]).toBe((plain!.args[2] as number) + headPxOf(HEADED))
  })

  it('没有头时**一笔都不多画**（存量定义的长图逐像素不变）', async () => {
    const plain = await opsOf(TEXT)
    expect(at(plain, '大标题')).toBeUndefined()
    // 有头只多**两笔**（两行各一笔），第三笔就是画到别处去了
    expect((await opsOf(HEADED)).length).toBe(plain.length + 2)
  })

  it('对齐落在头那一块上：单卡自己那档 + 整份那一档（`report.headAlign`）都走得通', async () => {
    const anchorOf = async (head: ReportComponent['head'], reportAlign?: 'left' | 'center' | 'right') =>
      Number(at(await opsOf({ ...TEXT, head }, reportAlign), '大标题')!.args[1])
    const [left, center, right] = [await anchorOf({ title: '大标题', align: 'left' }), await anchorOf({ title: '大标题', align: 'center' }), await anchorOf({ title: '大标题', align: 'right' })]
    expect(left).toBeLessThan(center)
    expect(center).toBeLessThan(right)
    // 单卡不写对齐 ⇒ 跟随整份那一档（与写了那档的落点**逐像素相同**）
    expect(await anchorOf({ title: '大标题' }, 'center')).toBe(center)
  })
})

describe('导出卡片：每张可导出的卡片各裁一张', () => {
  it('按 cellBoxOf 的盒子裁；占位件跳过，窗口与子卡各一张', async () => {
    const { cv, ops } = canvasStub()
    const doc = {
      version: '1',
      report: { name: 'R', view: 'flow' },
      dataSources: [],
      pages: [
        {
          id: 'p1',
          title: 'P1',
          components: [
            { id: 't1', type: 'text', layout: { x: 0, y: 0, w: 6, h: 2 }, text: '甲' },
            { id: 'sp', type: 'spacer', layout: { x: 0, y: 2, w: 3, h: 1 } },
            { id: 'pn', type: 'panel', layout: { x: 0, y: 3, w: 12, h: 4 }, panel: { title: '框' }, children: ['c1'] },
            { id: 'c1', type: 'text', layout: { x: 0, y: 0, w: 3, h: 1 }, text: '子' },
          ],
        },
      ],
    } as unknown as ReportDoc
    // 每次 createElement 给一只**新**的 canvas（页画布与每张卡画布要各留自己的宽高）；
    // 记账上下文仍是同一只，`drawImage` 的裁剪参数都进 ops。
    const ctx = cv.getContext()
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) })
    try {
      const cards = await renderReportCards(doc, {})
      // t1 / pn / c1（spacer 跳过；子卡虽然也在 page.components 里，但只应出现一次）
      expect(cards.map((c) => c.name)).toEqual(['text', 'panel', 'text'])
      expect(cards.every((c) => c.page === 1)).toBe(true)
      const g = geometryOfDoc(doc)
      const gridY = g.pad + PAGE_NAME_H + PAGE_NAME_MB
      const boxes = [doc.pages[0].components[0], doc.pages[0].components[2], doc.pages[0].components[3]].map((c) =>
        cellBoxOf(doc, 'p1', c, { x: g.pad, y: gridY }),
      )
      const crops = ops.filter((o) => o.op === 'drawImage').map((o) => o.args.slice(1, 5))
      expect(crops).toEqual(
        boxes.map((b) => [Math.round(b.x * g.scale), Math.round(b.y * g.scale), Math.round(b.w * g.scale), Math.round(b.h * g.scale)]),
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
