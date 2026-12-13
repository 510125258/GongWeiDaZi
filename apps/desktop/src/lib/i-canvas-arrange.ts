/** **一键排列**（用户口径 2026-10-18：「选中几个元件后，可以在配置中一键水平排列或一键垂直排列，
 *  如果是水平就均分宽度」＋ 同日追加「无论一键水平或垂直，图片大小要保持不动」）。
 *
 *  两档都是**改几何**，与「合并」那种换内容的操作不是一类：
 *  · 水平：同一页、同一行顶对齐，**非图片件的宽度均分**（最后一件吃掉除不尽的几个像素），
 *    宽度写死；**图片的 `w`/`h` 一个字节不动**，它占掉自己那份，剩下的宽再均分给别的件；
 *  · 垂直：**逐个换行 ＋ 两端撑满** —— 每件单独一行；文字 / 表格的宽落到「两端撑满」、
 *    高落到「适应内容」（与「一键整理」同一份口径），图片尺寸仍然一个字节不动。
 *    纵向由 `reflow` 的流排布接管，所以这里给的是**相邻的排序键**（见下面那段注释），
 *    不是最终坐标。
 *
 *  🔴 **图片必须钉成手工尺寸**（`autoW`/`autoH: 'manual'`，清掉百分比）：用户口径是
 *  「图片大小要保持不动」；不钉住的话，图片若开着「两端撑满 / 适应内容」，排版器下一趟就会
 *  按可用区把它重新拉宽/拉高 —— 点了排列等于把图改了。
 *
 *  写死的宽度顺手落 `autoW:'manual'`：不落的话下一次 `reflow` 会把「撑满 / 适应内容」
 *  重新算回去，屏幕上就是「点了没反应」（面板上那两颗手工尺寸按钮走的是同一条字段）。
 *
 *  **只排同一页的顶层件**：跨页没有共同的「那一块地」，格子里的件也不在 `model.elements`
 *  里（它们由格子排版器管）—— 遇到这些情况原样返回同一份模型。
 *  **没变就返回同一个对象**：上层据此不进撤销栈、不写盘。
 */
import { DEFAULT_FLOW_GAP, inFlow } from './i-canvas-flow'
import type { ICanvasDocModel, ICanvasEl, ICanvasTextEl } from './i-canvas-model'

export type ICanvasArrangeDirection = 'row' | 'column'

/** 按当前几何排：水平从左到右、垂直从上到下（同高/同列时按另一轴兜底，与阅读序一致）。 */
function inOrder(els: ICanvasEl[], direction: ICanvasArrangeDirection): ICanvasEl[] {
  return [...els].sort((a, b) => (direction === 'row' ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x))
}

/** 图片：**尺寸钉死**（用户口径「图片大小要保持不动」）—— 只改能改的那两个档位位，
 *  `w` / `h` 一个字节都不碰。别种件原样返回。 */
function pinImage(el: ICanvasEl): ICanvasEl {
  if (el.kind !== 'image') return el
  const pinned =
    el.autoW === 'manual' && el.autoH === 'manual' && el.wPct === undefined && el.hPct === undefined
  return pinned ? el : { ...el, autoW: 'manual' as const, autoH: 'manual' as const, wPct: undefined, hPct: undefined }
}

export function arrangeSelection(
  model: ICanvasDocModel,
  ids: readonly string[],
  direction: ICanvasArrangeDirection,
): ICanvasDocModel {
  const wanted = new Set(ids)
  const els = model.elements.filter((e) => wanted.has(e.id))
  if (els.length < 2) return model
  const page = els[0].page
  if (els.some((e) => e.page !== page)) return model

  const ordered = inOrder(els, direction)
  const top = Math.round(Math.min(...ordered.map((e) => e.y)))
  const left = Math.round(Math.min(...ordered.map((e) => e.x)))

  /** 按当前几何排好次序之后的新坐标；没变的件直接返回原对象。 */
  let next: ICanvasEl[]
  if (direction === 'row') {
    const right = Math.round(Math.max(...ordered.map((e) => e.x + e.w)))
    const images = ordered.filter((e) => e.kind === 'image')
    const flex = ordered.filter((e) => e.kind !== 'image')
    // **图片占掉自己那一份，剩下的宽均分给非图片件**；一件非图片都没有时
    // （全是图）就一件不缩，只把它们并排放好。
    const avail = right - left - images.reduce((s, e) => s + Math.max(0, e.w), 0)
    const widthOf = new Map<string, number>()
    if (flex.length > 0) {
      const splittable = avail >= flex.length
      const base = splittable ? Math.floor(avail / flex.length) : 0
      flex.forEach((e, i) => {
        widthOf.set(
          e.id,
          splittable ? (i === flex.length - 1 ? avail - base * (flex.length - 1) : base) : Math.round(e.w),
        )
      })
    }
    let cursor = left
    next = ordered.map((el) => {
      const width = el.kind === 'image' ? el.w : widthOf.get(el.id) ?? el.w
      const x = Math.round(cursor)
      cursor += width
      if (el.kind === 'image') {
        const pinned = pinImage(el)
        if (pinned.x === x && pinned.y === top) return pinned
        return { ...pinned, x, y: top }
      }
      if (el.x === x && el.y === top && el.w === width && el.autoW === 'manual' && el.wPct === undefined) {
        return el
      }
      return { ...el, x, y: top, w: width, autoW: 'manual' as const, wPct: undefined }
    })
  } else {
    // **垂直＝逐个换行**：宽高原样，只把次序与纵坐标定下来。纵向是排版器的主场，它按
    // `y` 的次序把每一行往下堆 —— 所以这里给的是**相邻的排序键**，不是最终坐标：
    //  · 选中的件都拿一个 `x`（互相横向压住 ⇒ 排版器把它们拆成各自一行）；
    //  · 排序键落在「本组顶」到「页面上下一件未选中的件」之间的那段里，于是它们在
    //    阅读序里是**紧挨着**的 —— 用「上一件的高 + 段间距」当 `y` 会落到别的件后面去
    //    （真机：选中的三件之间夹进了两件没选中的，看着就不是「逐个换行」）。
    const gap = Math.max(0, Number(model.setup?.gap ?? DEFAULT_FLOW_GAP) || 0)
    const others = model.elements.filter((e) => e.page === page && !wanted.has(e.id) && inFlow(e))
    const nextY = Math.min(...others.map((e) => e.y).filter((y) => y > top))
    const room = Number.isFinite(nextY) ? nextY - top : ordered.length + 2
    // 键从 `top` **稍微往后**起：并排那一行里没被选中的件可能也正好在 `top` 上，
    // 它们要排在选中这一组**前面**，不能夹进来。那段地够宽就用整数键（盘上中间态也好看），
    // 挤不下才用小数键（排版器落位后会写回整数）。
    const integerRoom = room > ordered.length + 1
    const step = integerRoom ? 1 : room / (ordered.length + 2)
    const start = integerRoom ? top + 1 : top + step
    let flowIndex = 0
    let fixedCursor = top
    next = ordered.map((el) => {
      const pinned = pinImage(el)
      // **文字 / 表格：宽「两端撑满」＋ 高「适应内容」**（用户口径：「同时撑满两端」，
      // 与「一键整理」同一份口径）；图片只钉尺寸，别的一个字节不动。钉住的件不碰。
      let sized = pinned
      if (!pinned.pinned && (pinned.kind === 'text' || pinned.kind === 'table')) {
        const autoH = pinned.kind === 'text' && (pinned as ICanvasTextEl).verticalText ? pinned.autoH : 'content'
        if (pinned.autoW !== 'span' || pinned.autoH !== autoH || pinned.wPct !== undefined || pinned.hPct !== undefined) {
          sized = { ...pinned, autoW: 'span' as const, autoH, wPct: undefined, hPct: undefined }
        }
      }
      // 「两端撑满」的件由排版器给 `x`，这里别去碰它（碰了下一趟又被写回去，来回改）
      const x = sized.autoW === 'span' ? sized.x : left
      if (inFlow(sized)) {
        const y = start + flowIndex * step
        flowIndex += 1
        return sized.x === x && sized.y === y ? sized : { ...sized, x, y }
      }
      // 钉住的 / 画不出东西的件不进流：它们的坐标就是我们放的那一份，按尺寸往下摞
      const y = Math.round(fixedCursor)
      fixedCursor += Math.max(1, sized.h) + gap
      return sized.x === x && sized.y === y ? sized : { ...sized, x, y }
    })
  }

  // **保持 `elements` 原次序**（叠放/渲染次序不因点了排列而变），只换这几件的字段
  const byId = new Map(next.map((e) => [e.id, e]))
  let changed = false
  const elements = model.elements.map((e) => {
    const n = byId.get(e.id)
    if (!n) return e
    if (n !== e) changed = true
    return n
  })
  return changed ? { ...model, elements } : model
}
