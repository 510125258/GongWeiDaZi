import { describe, expect, it } from 'vitest'
import { arrangeSelection } from './i-canvas-arrange'
import { addEl, blankModel, newElement } from './i-canvas-doc'
import { reflow } from './i-canvas-flow'
import type { ICanvasEl } from './i-canvas-model'

const SRC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const at = (
  m: ReturnType<typeof blankModel>,
  kind: 'text' | 'image',
  page: number,
  x: number,
  y: number,
  w: number,
  h: number,
) =>
  addEl(
    m,
    newElement(kind, page, x, y, {
      w,
      h,
      ...(kind === 'text' ? { text: 'x' } : { src: SRC }),
    } as never),
  )

/** 按几何排过序的那份视图（`elements` 原次序不变，断言要自己排一下）。 */
const sortedByX = (els: ICanvasEl[]) => [...els].sort((a, b) => a.x - b.x || a.y - b.y)
const sortedByY = (els: ICanvasEl[]) => [...els].sort((a, b) => a.y - b.y || a.x - b.x)

describe('一键排列：水平均分宽度 / 垂直逐个换行＋两端撑满', () => {
  it('水平：非图片件均分宽度（除不尽的给最后一件），图片尺寸原样', () => {
    let m = blankModel({ paper: 'A4' })
    m = at(m, 'image', 0, 100, 100, 300, 180)
    m = at(m, 'text', 0, 500, 200, 100, 40)
    m = at(m, 'text', 0, 700, 300, 200, 60)
    const ids = m.elements.map((e) => e.id)
    const out = arrangeSelection(m, ids, 'row')
    const els = sortedByX(out.elements)
    // 并集 100..900（总宽 800），图占 300，剩下 500 均分给两件文字 ⇒ 250 / 250
    expect(els.map((e) => e.x)).toEqual([100, 400, 650])
    expect(els.map((e) => e.w)).toEqual([300, 250, 250])
    expect(new Set(els.map((e) => e.y))).toEqual(new Set([100]))
    // 图片：宽高一个像素不动，只把尺寸档钉成手工
    expect([els[0].w, els[0].h]).toEqual([300, 180])
    expect(els[0].autoW).toBe('manual')
    expect(els[0].autoH).toBe('manual')
    // 文字：高原样
    expect(els.map((e) => e.h)).toEqual([180, 40, 60])
    for (const e of els) expect(e.autoW).toBe('manual')
    // 原模型没被就地改
    expect(m.elements[0].w).toBe(300)
    expect(m.elements[1].x).toBe(500)
  })

  it('水平：没有图片时就是这一组的总宽均分', () => {
    let m = blankModel({ paper: 'A4' })
    m = at(m, 'text', 0, 100, 300, 240, 40)
    m = at(m, 'text', 0, 100, 100, 320, 60)
    m = at(m, 'text', 0, 700, 200, 400, 30)
    const out = arrangeSelection(m, m.elements.map((e) => e.id), 'row')
    const els = sortedByX(out.elements)
    expect(els.map((e) => e.x)).toEqual([100, 433, 766])
    expect(els.map((e) => e.w)).toEqual([333, 333, 334])
    expect(els.reduce((s, e) => s + e.w, 0)).toBe(1000)
  })

  it('水平：全是图片时一件都不缩，只并排（图片尺寸原样）', () => {
    let m = blankModel({ paper: 'A4' })
    m = at(m, 'image', 0, 100, 100, 200, 120)
    m = at(m, 'image', 0, 500, 100, 300, 90)
    const out = arrangeSelection(m, m.elements.map((e) => e.id), 'row')
    const els = sortedByX(out.elements)
    expect(els.map((e) => e.x)).toEqual([100, 300])
    expect(els.map((e) => e.w)).toEqual([200, 300])
    expect(els.map((e) => e.h)).toEqual([120, 90])
  })

  it('垂直：逐个换行＋文字两端撑满，图片尺寸尤其不动', () => {
    let m = blankModel({ paper: 'A4', flow: true })
    m = at(m, 'text', 0, 300, 50, 200, 100)
    m = at(m, 'image', 0, 100, 300, 120, 200)
    m = at(m, 'text', 0, 500, 800, 80, 50)
    const out = reflow(arrangeSelection(m, m.elements.map((e) => e.id), 'column'))
    const els = sortedByY(out.elements)
    // 文字撑到版心的两端（x=56、宽 682）；图片保持自己的尺寸与原 x
    expect(els.map((e) => e.x)).toEqual([56, 100, 56])
    expect(els.map((e) => e.y)).toEqual([56, 164, 372])
    // 文字：宽两端撑满、高适应内容；图片：120×200 一个字节不动
    expect(els.map((e) => [e.w, e.h])).toEqual([
      [682, 100],
      [120, 200],
      [682, 50],
    ])
    // 图片被钉成手工尺寸（否则排版器下一趟会按可用区把它重新拉宽/拉高）
    expect(els[1].autoW).toBe('manual')
    expect(els[1].autoH).toBe('manual')
    // 文字：宽＝两端撑满、高＝适应内容
    expect(els[0].autoW).toBe('span')
    expect(els[0].autoH).toBe('content')
    expect(els[2].autoW).toBe('span')
    expect(els[2].autoH).toBe('content')
  })

  it('垂直：选中的几件在流里紧挨着（中间不夹没选中的件）', () => {
    let m = blankModel({ paper: 'A4', flow: true })
    m = at(m, 'text', 0, 56, 56, 726, 20) // 没选中：在顶上
    m = at(m, 'text', 0, 100, 200, 200, 20) // 选中：同一行
    m = at(m, 'text', 0, 300, 200, 200, 20) // 选中：同一行
    m = at(m, 'text', 0, 56, 250, 726, 20) // 没选中：在下面
    const ids = [m.elements[1].id, m.elements[2].id]
    const out = reflow(arrangeSelection(m, ids, 'column'))
    const seq = sortedByY(out.elements).map((e) => ({ id: e.id, y: e.y, h: e.h, w: e.w }))
    const ia = seq.findIndex((e) => e.id === ids[0])
    const ib = seq.findIndex((e) => e.id === ids[1])
    expect(Math.abs(ia - ib)).toBe(1) // 两件紧挨着，中间没有别人
    expect(seq[ia].y + seq[ia].h + 8).toBe(seq[ib].y) // 就是下一行
    // 文字宽两端撑满（682），高仍是原值
    expect(seq[ia].w).toBe(682)
    expect(seq[ib].w).toBe(682)
    expect(seq[ia].h).toBe(20)
    expect(seq[ib].h).toBe(20)
  })

  it('图片的「两端撑满 / 适应内容」被钉成手工尺寸，尺寸本身不变', () => {
    let m = blankModel({ paper: 'A4' })
    m = at(m, 'image', 0, 100, 100, 320, 200)
    m = at(m, 'text', 0, 600, 100, 100, 40)
    const imgId = m.elements[0].id
    m = { ...m, elements: m.elements.map((e) => (e.id === imgId ? { ...e, autoW: 'span', autoH: 'content' } : e)) }
    const out = arrangeSelection(m, m.elements.map((e) => e.id), 'row')
    const img = out.elements.find((e) => e.id === imgId)!
    expect([img.w, img.h]).toEqual([320, 200])
    expect(img.autoW).toBe('manual')
    expect(img.autoH).toBe('manual')
  })

  it('按当前几何排序，且再点一次是同一个对象（幂等）', () => {
    let m = blankModel({ paper: 'A4' })
    m = at(m, 'text', 0, 500, 10, 100, 20)
    m = at(m, 'text', 0, 100, 10, 100, 20)
    m = at(m, 'text', 0, 300, 10, 100, 20)
    const ids = m.elements.map((e) => e.id).reverse()
    const out = arrangeSelection(m, ids, 'row')
    expect(sortedByX(out.elements).map((e) => e.x)).toEqual([100, 266, 432])
    expect(arrangeSelection(out, ids, 'row')).toBe(out)
  })

  it('跨页 / 少于两件：原样返回同一份模型', () => {
    let m = { ...blankModel({ paper: 'A4' }), pages: 2 }
    m = at(m, 'text', 0, 10, 10, 100, 20)
    m = at(m, 'text', 1, 100, 10, 100, 20)
    expect(arrangeSelection(m, m.elements.map((e) => e.id), 'row')).toBe(m)
    expect(arrangeSelection(m, [m.elements[0].id], 'row')).toBe(m)
  })
})
