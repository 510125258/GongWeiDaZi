/** **纸面上的两个状态**：hover（指着哪一页）与当前页（`.ice-paper-cur`）—— iCook 第一百零四轮（2026-10-12）。
 *
 *  用户口径（原话，这一轮唯一的一句）：「页面hover以及选中态要明显，当前不清晰」。
 *  改前那一档是 `.ice-paper-cur { outline: 1px solid #a8c5f0 }` —— 注释自己写着「别抢戏」，
 *  而 hover **一条规则都没有**（整份 CSS 里 `.ice-paper:hover` 出现 0 次）。
 *
 *  同 `icanvas-layer-floor.spec.ts` 那一族的写法：**读源码守形状**。
 *  这一族坏掉时**屏幕上不报错**，只是「看不出来」——
 *  · 闸写成 `[data-ice-drag]`（漏掉 `=''`）⇒ 那属性**一直都在**（`dragging` 的初值就是空串，
 *    React 照样把它写出来）⇒ 条件恒真 ⇒ 拖动中纸沿跟着指针一闪一闪，而静下来看着又是对的；
 *  · 反过来把 TSX 改成 `data-ice-drag={dragging || undefined}` ⇒ 属性只在手势里存在，
 *    `=''` 这条**永远不成立** ⇒ **hover 一辈子不出现**，一处都不报；
 *  · 当前页退回 1px 那一档 ⇒ 就是用户说「不清晰」的那一版；
 *  · 两档的 `outline-offset` 不一致 ⇒ 切换时纸**跳**一下（几何本该逐点相同，动的只有颜色与粗细）；
 *  · 有人为了「更明显」给 `.ice-paper` 补 `filter` / `transform` 画外晕 ⇒ 它**就不再是
 *    「有 position 没 z-index、因而不是层叠上下文」的那一层**，件与件谁压谁按纸被关起来
 *    （那一课见 `icanvas-layer-floor.spec.ts`）。 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const css = read('../index.css')
const editor = read('../components/ICanvasEditor.tsx')

/** 取一条规则的本体（从选择器那行到收尾的 `}`）。`.ice-paper` 在整份 CSS 里有三处 ——
 *  用 `\n选择器 {\n` 定位，取到的是**第一条**（`.ice-paper + .ice-paper` 那条不会误中）。 */
const rule = (sel: string) => {
  const at = css.indexOf(`\n${sel} {\n`)
  expect(at, `index.css 里找不到规则：${sel}`).toBeGreaterThan(-1)
  return css.slice(at + 1, css.indexOf('\n}\n', at) + 2)
}

const HOVER = ".ice-viewport[data-ice-drag='']:not([data-ice-pan]) .ice-paper:not(.ice-paper-cur):hover"

describe('🔴 纸面上的两个状态：hover（指着哪一页）与当前页', () => {
  it('hover 那条**在**，且闸判的是 `data-ice-drag` 的**值**（空串 ＝ 没有手势）', () => {
    // ① 那条规则真的存在，且是一个「只在没有手势时」才成立的复合选择器
    expect(css).toContain(`${HOVER} {`)
    // ⚠️ 不许出现**没有闸**的 `.ice-paper:hover`（拖动中整摞纸从指针底下过 ⇒ 边一闪一闪）
    expect(css).not.toContain('.ice-paper:hover')
    expect(css).not.toContain('.ice-paper-cur:hover')

    // ② 这道闸的**前提**在编辑器那一侧：属性一直写着，值是空串（不是「属性不在」）
    expect(editor).toContain('data-ice-drag={dragging}')
    expect(editor).toContain("useState<'' | 'move' | 'resize' | 'pan' | 'link'>('')")
    // 空格抓手那一档另有一个属性，而它是 `undefined` ⇒ 不在（与上面那条**刚好相反**，别写串）
    expect(editor).toContain("data-ice-pan={panReady ? '1' : undefined}")
  })

  it('当前页提到 **2px 主色**（1px `#a8c5f0` 那一版就是「不清晰」）', () => {
    expect(rule('.ice-paper-cur')).toBe('.ice-paper-cur {\n  outline: 2px solid #1677ff;\n  outline-offset: 2px;\n}')
    // 旧那一档**整份**都不许再出现（留着的话说明只改了 hover，当前页那一半没动）
    expect(css).not.toContain('outline: 1px solid #a8c5f0')
  })

  it('两档的几何**逐点相同**：同一条 `outline-offset`，差的是颜色与浓淡', () => {
    const hover = rule(HOVER)
    expect(hover).toContain('outline-offset: 2px;')
    expect(rule('.ice-paper-cur')).toContain('outline-offset: 2px;')
    // 同宽、同色系、**深浅不同** —— 两级一眼分得开，而纸不会「跳」
    expect(hover).toContain('outline: 2px solid #a8c5f0;')
    expect(rule('.ice-paper-cur')).toContain('outline: 2px solid #1677ff;')
  })

  it('不许为了「更明显」把 `.ice-paper` / `.ice-paper-cur` 变成层叠上下文', () => {
    for (const sel of ['.ice-paper', '.ice-paper-cur']) {
      const body = rule(sel)
      for (const bad of ['filter:', 'transform:', 'opacity:', 'will-change:', 'isolation:', 'z-index:'])
        expect(body, `${sel} 里不许出现 ${bad}`).not.toContain(bad)
    }
    // 当前页也**不许**用 `box-shadow` 画外晕：`.ice-paper` 自己那条投影会被整条盖掉（纸突然变「平」）
    expect(rule('.ice-paper-cur')).not.toContain('box-shadow')
  })
})
