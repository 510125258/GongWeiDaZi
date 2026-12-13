/** **层级的下限是「件那一层」** —— iCook 第八十六轮（2026-10-12）。
 *
 *  用户口径：「组件层级：下移或置底后组件会消失」。
 *
 *  **真因**（真机 CDP 走查，草稿在临时项目里）：右栏那两颗按钮**第一次按就写出负数** ——
 *  「下移」＝`(el.z ?? 0) - 1`（没设过 z 的件 `0-1 = -1`）、「置底」＝`min(0, …) - 1`；
 *  而 `elementHtml` 那时把它原样写成 `z-index:-1`。装件的那两层 `.ice-body` / `.ice-paper`
 *  都是「`position` 有、`z-index` 没写」＝**不是层叠上下文** ⇒ 负 z 的件一路窜到更外面那个
 *  层叠上下文里，在**这张纸的白底之前**就画完 ⇒ 纸把它盖住 ⇒ 屏幕上**凭空消失**。
 *  导出件是同一个形状（`.page` 也是这么一层），连整页底图都能把它盖掉。
 *
 *  🔴 **修法是「不写」而不是「新建层叠上下文」**：`z` 在这个模型里是**排序键**，
 *  谁压谁由 {@link byZ} 排出来的**树序**说了算（编辑档 `bodyPartsByPage`、落盘 `renderModel`、
 *  三个导出出口**都排** —— 那两处的注释写着「别一处排一处不排」），
 *  `z-index` 只补树序说不了话的那些情形。⇒ 负的与「没设过」**同档**：**回到树序**。
 *  负 z 的件于是落在**件那一层的最底下**：纸白底 / 整页底图 / 页眉页脚**之上**、
 *  没写 z 的件**之下** —— 既看得见，也点得中。
 *
 *  ⚠️ **试过、撤掉的那条路**（真机读数留在这儿，别再走一遍）：给 `.ice-paper`（导出件里 `.page`）
 *  加 `isolation: isolate`，让负 z 有个落脚点。元素确实**看得见**了，但装件的那一层 `.ice-body`
 *  是个**透明却吃指针**的盒子、画在它**上面** ⇒ 真鼠标点它自己的自留地，落到的是 `.ice-body`，
 *  `closest('[data-el-id]')` 拿到 `null` ⇒ **静默取消选中**（实测：点完 `.ice-sel` 是空的）。
 *  何况底图就画在 `.ice-body` 里面 —— 那样修，有底图的页上负 z 的件照样看不见。
 *
 *  ⚠️ 这一族守的是「`paintZ` 是唯一那处判据」：它坏掉时屏幕上的症状就是「置底之后那件没了」，
 *  而控制台一句话都没有。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { byZ, elementHtml, paintZ } from './i-canvas-html'
import { newElement } from './i-canvas-doc'
import type { ICanvasEl } from './i-canvas-model'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const html = read('./i-canvas-html.ts')
const editor = read('../components/ICanvasEditor.tsx')

/** 一件有字的文字件（**真跑**用的样本；`z` 由每个用例自己给）。 */
const txt = (z?: number): ICanvasEl => {
  const el = newElement('text', 0, 100, 100, { text: '甲' } as never);
  if (z !== undefined) el.z = z;
  return el;
}

describe('paintZ：真正落进 CSS 的那个 z-index', () => {
  it('没设 / 0 / NaN ⇒ 一个字节都不写（老规矩照旧）', () => {
    expect(paintZ(undefined)).toBeUndefined()
    expect(paintZ(0)).toBeUndefined()
    expect(paintZ(Number.NaN)).toBeUndefined()
  })

  it('正数 ⇒ 四舍五入之后写出去（阳性对照：不夹、不丢）', () => {
    expect(paintZ(1)).toBe(1)
    expect(paintZ(4)).toBe(4)
    expect(paintZ(2.4)).toBe(2)
    expect(paintZ(0.6)).toBe(1) // 够一格就算一格 —— 与从前 `Math.round` 那一下同一把尺子
  })

  it('🔴 负数 ⇒ 不写（这一轮报上来的那一条）', () => {
    // 右栏「下移」/「置底」第一次按下去写出来的就是这两个数
    expect(paintZ(-1)).toBeUndefined()
    expect(paintZ(-9)).toBeUndefined()
    expect(paintZ(-0.4)).toBeUndefined() // 四舍五入到 -0 也算 0 那一档
  })
})

describe('elementHtml：负 z 的件**不写 z-index**（真跑那一段 HTML）', () => {
  const boxOf = (z?: number) => elementHtml(txt(z)) // 只取那段 style，下面的断言全在它上面

  it('z 是 0 / 没设 / **负数** ⇒ 吐出来的那段里一个 `z-index` 都没有', () => {
    for (const z of [undefined, 0, -1, -9]) expect(boxOf(z)).not.toContain('z-index')
  })

  it('正数 ⇒ 照旧写出去（阳性对照：修法没把「置顶」那一半也削掉）', () => {
    expect(boxOf(4)).toContain('z-index:4;')
    expect(boxOf(2.4)).toContain('z-index:2;')
  })

  it('🔴 阴性对照：`byZ` 仍把负 z 排在最前 —— 修法靠的就是这条树序', () => {
    // 「不写 z-index」之所以还能表达「在最底下」，全靠**发 HTML 的那一处按 z 排过**
    const order = byZ([{ z: 0 } as ICanvasEl, { z: -9 } as ICanvasEl, { z: 4 } as ICanvasEl])
    expect(order.map((e) => e.z)).toEqual([-9, 0, 4])
  })
})

describe('两处同一把尺子（`paintZ` 是唯一那处判据）', () => {
  it('🔴 元素那一份与就地编辑层那一份都走 `paintZ`', () => {
    expect(html).toContain('const zi = paintZ(el.z)')
    expect(html).toContain("const z = zi === undefined ? '' : `z-index:${zi};`")
    expect(editor).toContain('z={paintZ(editingEl.z)}')
  })

  it('🔴 阴性对照：旧的两种写法都不许回来', () => {
    // ① `el.z ? …` 那一版：**负的也照写** ⇒ 件沉到纸白底之下、凭空消失
    expect(html).not.toContain('el.z ? `z-index:')
    // ② `editingEl.z || undefined` 那一版：编辑「置底」过的件时**编辑框自己先消失**
    expect(editor).not.toContain('editingEl.z || undefined')
  })

  it('🔴 修法不许走回「新建层叠上下文」那条路（判据在真机：那样修点不中）', () => {
    // 这两层的注释就是给下一个人的路标：`.ice-body` **不是**层叠上下文是承重的
    // （没写 z 的件按树序画、就地编辑层与元素同层都指着它）
    expect(html).not.toContain('isolation: isolate')
  })
})

describe('两个出口都按 `byZ` 排（树序是层级唯一的落脚点）', () => {
  it('🔴 编辑档与落盘那份**都排** —— 一处排一处不排，负 z 的件就跑到别处去了', () => {
    expect(html).toContain('byZ(model.elements.filter((e) => e.page === p))')
    expect(editor).toContain('byZ(model.elements.filter((e) => e.page === p))')
  })
})
