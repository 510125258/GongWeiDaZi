/** 占位块那圈虚线**只长在设计器那一面**（用户 2026-10-14：「占位块在编辑状态也看不到了，体验不好」）。
 *
 *  为什么值得一个钉子：占位块是**唯一**一个「在产物里必须空、在设计器里必须不空」的组件。
 *  另外三种版式件（分隔线 / 标题条）两面都画得出东西，四支的判据都在 `report-extra.ts` 里共享；
 *  占位块两面**故意不一样**，而这份「不一样」只要有人图省事把它挪进 `Cell`（那一层是四个渲染面
 *  共用的纯渲染原语），产物里就会跟着长出一圈虚线——那种错**不报错、屏幕上也不显眼**，
 *  只有导出的 PDF 上才看得见。所以这里两边都钉：
 *
 *  ① 设计器这一面：`DesignerCard` 里那一支在、画的确实是 `SpacerGhost`；
 *  ② 产物那三面：`Cell` 仍然 `return null`、HTML 那支仍返回空串、长图那支仍空 return。
 *
 *  **散文里别写这两支的源码字样**（注释也不行）：下面扫的是形状，写进去就成了一条假绿。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const DESIGNER = readFileSync(new URL('./ReportDesigner.tsx', import.meta.url), 'utf8')
const CANVAS = readFileSync(new URL('./ReportCanvas.tsx', import.meta.url), 'utf8')
const CELL = readFileSync(new URL('../lib/report-cell.ts', import.meta.url), 'utf8')
const IMAGE = readFileSync(new URL('../lib/report-image.ts', import.meta.url), 'utf8')

/** 抠一段，两头都取**代码**（`from` 取不到就当场红——这正是「假绿」最常见的来路）。 */
function slice(src: string, from: string, to: string, who: string): string {
  const a = src.indexOf(from)
  expect(a, `${who} 里找不到起点：${from}`).toBeGreaterThan(0)
  const b = src.indexOf(to, a)
  expect(b, `${who} 里找不到终点：${to}`).toBeGreaterThan(a)
  return src.slice(a, b)
}

/** `SpacerGhost` 的函数体：从声明起，到一个空行 + 下一段的注释为止。 */
function ghostBody(): string {
  const a = DESIGNER.indexOf('function SpacerGhost(')
  expect(a, 'ReportDesigner.tsx 里找不到 `SpacerGhost` 的声明').toBeGreaterThan(0)
  const b = DESIGNER.indexOf('ai.report.design.palette.spacer', a)
  expect(b, '`SpacerGhost` 里找不到那个名字键').toBeGreaterThan(a)
  return DESIGNER.slice(a, b + 40)
}

describe('占位块：设计器这一面看得见', () => {
  it('扫描本身是活的：三段都抠得出来', () => {
    const branch = slice(DESIGNER, 'comp.type === \'spacer\' ? (', ') : comp.type === \'filter\'', 'ReportDesigner.tsx')
    expect(branch).toContain('<SpacerGhost')
    expect(ghostBody()).toContain('dashed')
    expect(slice(CANVAS, 'comp.type === \'spacer\'', 'comp.type === \'progress\'', 'ReportCanvas.tsx')).toContain('return null')
  })

  it('那一支住在**设计器画卡片的那一层**里（`CardVisual`，不是 `Cell`、也不是别的地方）', () => {
    // ⚠️ 2026-10-15：那一支从 `DesignerCard` 搬到了 `CardVisual` —— 后者是「卡片长什么样」的唯一
    //    一份实现（网格里的卡与**拖动时的幽灵**共用它，见那边的注释）。判据跟着搬到同名函数上，
    //    **语义一个字没变**：它仍住在设计器这一层，`Cell` 里仍然一个字都没有（下面那组就是钉它的）。
    const card = DESIGNER.indexOf('function CardVisual(')
    expect(card, 'ReportDesigner.tsx 里找不到 `CardVisual`').toBeGreaterThan(0)
    const at = DESIGNER.indexOf('comp.type === \'spacer\' ? (')
    expect(at, '那一支被删了：占位块在画布上又成一片空白').toBeGreaterThan(card)
    // 别的组件一格都没被这一支牵连：紧挨着的仍然是筛选器那一支
    expect(DESIGNER.slice(at, at + 900)).toContain('comp.type === \'filter\'')
  })

  it('画的是虚线框 + 名字，颜色取「次级文字」那一档（不取卡片描边、更不取强调色）', () => {
    const g = ghostBody()
    expect(g, '虚线框没了：占位块的边界看不出来').toContain('dashed')
    expect(g).toContain('theme.page.muted')
    // 🔴 **别改回 `cardBorder`**：它跟页面底色几乎同色（浅色主题 #f0f0f0 vs #f5f5f5），占位块落在
    // 没有卡片壳的地方时那圈虚线根本看不见（用户 2026-10-14 第二趟报的正是这个）。
    expect(g, '`cardBorder` 跟页面底色几乎同色：那样这圈虚线等于没画').not.toContain('theme.page.cardBorder')
    expect(g, '名字没了：这一块是什么又得靠猜').toContain('ai.report.design.palette.spacer')
    // 强调色在这一面是「选中 / 落点」的意思，拿它画占位块会让没选中时看着像选中了
    expect(g).not.toContain('SELECT_ACCENT')
    expect(g).not.toContain('accentOf')
  })
})

describe('占位块：落点是**末尾**（2026-10-16 用户：「irt 占位块也自动插入到末尾」）', () => {
  it('那一颗磁贴走 `tail`，别的卡一档不动（缺省 = `free`）', () => {
    // 与 ick 组件库那一档（`ICanvasPalette` 的「追加到末尾」）同一份口径，算式在
    // `report-design.ts` 的 `tailSlot`（行为判据在 `report-design.spec.ts`）。
    const s = slice(DESIGNER, 'const add = (type: ReportComponentType', 'const addImage = async', 'ReportDesigner.tsx')
    expect(s, '占位块不再追加到末尾了').toContain("type === 'spacer' ? 'tail' : 'free'")
    // 反面：图片块那条（另一处 `addComponent`）不许跟着也搬去末尾 —— 它与别的卡片同档
    const img = slice(DESIGNER, 'const addImage = async', 'rebindComponent', 'ReportDesigner.tsx')
    expect(img, '图片块被顺手也搬去末尾了').not.toContain("'tail'")
  })
})

describe('占位块：产物那三面仍然一个字节都不画', () => {
  it('`Cell` 那一支还是 `return null`（不许多出任何一笔）', () => {
    const s = slice(CANVAS, 'comp.type === \'spacer\'', 'comp.type === \'progress\'', 'ReportCanvas.tsx')
    expect(s).toContain('return null')
    // 反面：把虚线圈挪进这一层，产物里就会跟着长出来
    expect(s, '虚线圈挪进 `Cell` 了：产物里会跟着长出一圈虚线').not.toContain('dashed')
    expect(s).not.toContain('SpacerGhost')
  })

  it('HTML 快照那一支返回空串', () => {
    const s = slice(CELL, 'comp.type === \'spacer\'', 'comp.type === \'progress\'', 'report-cell.ts')
    expect(s).toMatch(/comp\.type === 'spacer'\)\s*return ''/)
  })

  it('PNG 长图那一支仍然空 return，且两面都没见过 `SpacerGhost`', () => {
    const s = slice(IMAGE, 'comp.type === \'spacer\'', 'comp.type === \'progress\'', 'report-image.ts')
    expect(s).toMatch(/comp\.type === 'spacer'\)\s*return\b/)
    expect(s).not.toContain('SpacerGhost')
    expect(s).not.toContain('dashed')
    // 虚线是**设计器这一面**的东西，产物那两份源码里一次都不该出现它的名字
    expect(CELL).not.toContain('SpacerGhost')
    expect(IMAGE).not.toContain('SpacerGhost')
  })
})
