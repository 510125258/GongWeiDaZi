/** **整份报表那一档卡片样式**在设计器画布上出没出得来（`§21.38`）。
 *
 *  为什么值得一个钉子：这一档的四个渲染面里，**只有画布这一面会被调用方压掉**。
 *  HTML 那一面（`report-export.extraCss`）把它写成一条 CSS 规则 `.cell { … box-shadow }`，
 *  同优先级里没有第二条跟它抢；长图那一面（`report-image`）是 `ctx.shadowColor` 直接画进
 *  canvas；画布这一面走的是 React 内联样式，而设计器还要往上叠一圈「选中的是哪张卡」。
 *
 *  🔴 2026-10-14 真机走查逮到的那一条：**整份报表挑「投影」，画布上一张卡都没有阴影**。
 *  机制不是投影算错了（`cardLookOf` 给的是 `{y:2, blur:10, alpha:0.1}`，算得没错），
 *  而是**两句 `boxShadow` 撞在一起、后一句把前一句按掉了**——`ReportCard` 里那句算好的
 *  排在前面，设计器那坨 `...style` 排在后面，而它在**没选中**的时候照样把这一位写了出来
 *  （值是个 `undefined`）。「投影」这一档的全部意思就是那层阴影，于是它在设计器里恒等于「扁平」，
 *  屏幕上不报错、产物里却是对的 —— 正是那一类只在画布上现形的错。
 *
 *  **散文里别写这两条的源码字样**（注释也不行）：下面扫的是形状，写进去就成了一条假绿。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const CANVAS = readFileSync(new URL('./ReportCanvas.tsx', import.meta.url), 'utf8')
const DESIGNER = readFileSync(new URL('./ReportDesigner.tsx', import.meta.url), 'utf8')

/** `ReportCard` 里算壳的那一段：从取 `look` 起，到 `overflow: 'hidden'` 那条为止。 */
function cardLookSlice(): string {
  const at = CANVAS.indexOf('const look = cardLookOf(comp, cardStyle)')
  expect(at, 'ReportCanvas.tsx 里找不到那一句取 `look` 的').toBeGreaterThan(0)
  const end = CANVAS.indexOf("overflow: 'hidden'", at)
  expect(end, '找不到那一段的末尾（`overflow: hidden` 那条）').toBeGreaterThan(at)
  return CANVAS.slice(at, end)
}

/** 设计器递给 `ReportCard` 的那一坨 `style`（`<ReportCard` 之后的第一处 `style={{`）。 */
function shellStyleSlice(): string {
  const at = DESIGNER.indexOf('<ReportCard')
  expect(at, 'ReportDesigner.tsx 里找不到 `<ReportCard` 那一处调用').toBeGreaterThan(0)
  const s = DESIGNER.indexOf('style={{', at)
  expect(s, '那一处调用后面找不到 `style={{`').toBeGreaterThan(at)
  const e = DESIGNER.indexOf('}}', s)
  expect(e, '找不到那一坨的末尾').toBeGreaterThan(s)
  return DESIGNER.slice(s, e)
}

describe('整份报表那一档卡片样式：画布这一面', () => {
  it('扫描本身是活的：两段都抠得出来', () => {
    expect(cardLookSlice()).toContain('look.shadow')
    const s = shellStyleSlice()
    expect(s).toContain('cursor')
    expect(s.length).toBeGreaterThan(60)
  })

  it('外壳自己算过投影：`look.shadow` 为真才挂，值为假就整条不写', () => {
    const s = cardLookSlice()
    expect(s, '投影那一支被删了：这一档在画布上就彻底没有出处').toContain('look.shadow')
    // 值的形状：`0 <y>px <blur>px <色>`，四个数都取自那一档（一处算、三面共用）
    expect(s).toMatch(/boxShadow:[\s\S]{0,80}look\.shadow\.y/)
    expect(s).toMatch(/look\.shadow\.blur/)
    expect(s).toMatch(/shadowColorOf\(theme, look\.shadow\.alpha\)/)
  })

  it('🔴 没选中时设计器**不许**把这一位写出来（写个 undefined 就是把投影抹掉）', () => {
    const s = shellStyleSlice()
    // 反面：把它当成常驻的一位、没环时给 `undefined`
    expect(s, '这一位又变回常驻的了：没选中时它会把外壳算好的投影按掉').not.toMatch(/boxShadow:\s*ring/)
    // 正面：有环才添这一位（`inset` 的环照旧压得住投影 —— 环要说清「选的是哪一张」）
    expect(s, '环那一支不在了：选中时那圈 inset 环画不出来').toContain('boxShadow: `inset 0 0 0 2px ${ring}`')
  })
})
