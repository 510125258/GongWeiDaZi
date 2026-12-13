/** 设计器画布那一面：**开了对照的指标卡**，数值那一行怎么排（`§22.9`）。
 *
 *  为什么值得单独立一份：这一面是 `ReportCanvas.KpiCell` 的**内联样式**，与产物那一面的
 *  `.kpi-value.has-tail`（CSS）是**两份实现**——两边各写一份的下场见 `report-cell.ts` 那段
 *  注释：长数值把「较上月」和涨跌徽标顶出卡片，再被外壳的 `overflow:hidden` 无声吃掉，
 *  屏幕上两位都没了、长图上却还在。所以这几条要有个只读源码的钉子。
 *
 *  钉的是三件（都在 `KpiCell` 那一段里）：
 *  ① 有尾巴时那一行是 **flex 行**，且 `justifyContent` 跟着 `spec.align` 走
 *     ——对齐是作者配的，这一面不许自己定；
 *  ② 只有**数值那一枚**允许收缩（`minWidth: 0` + `clip`），尾巴两枚照原样画出来；
 *  ③ 那一行自己挂 **`whiteSpace: 'nowrap'`**。这条最不显眼，也真栽过一次：产物那一面的
 *     `.kpi-value` 一直挂着 `white-space: nowrap`，尾巴是从它**继承**的；画布这一面改成 flex
 *     行以后不再走 `clip`，不补这一句，「较上月」竖着折成三行、徽标折成两行（真机截图见
 *     `F:/tmp/k5-canvas-tail.mjs` 那一轮的 `k5-canvas.png`）。
 *
 *  **散文里别写这几条的源码字样**（注释也不行）：下面扫的是形状，写进去就成了一条假绿。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const SRC = readFileSync(new URL('./ReportCanvas.tsx', import.meta.url), 'utf8')

/** 抠出 `KpiCell` 里「有尾巴那一行」那一段：从 `tail` 那个开关起，到函数自己的 `return` 为止
 *  （`tailStyle` / `clip` / `labelEl` / `valueEl` 都在这一段里）。按形状抠而不是按行号，
 *  换行、挪位置都不影响——**顺序别猜**：`valueEl` 排在 `labelEl` 后面。 */
function tailSlice(): string {
  const at = SRC.indexOf('const tail = !!badge')
  expect(at, 'ReportCanvas.tsx 里找不到 `const tail = !!badge`').toBeGreaterThan(0)
  const end = SRC.indexOf('\n  return (', at)
  expect(end, '找不到那一段的末尾（KpiCell 自己的 `return (`）').toBeGreaterThan(at)
  return SRC.slice(at, end)
}

describe('画布这一面：开了对照的指标卡', () => {
  it('扫描本身是活的：抠得出那一段，且里面真有 `tailStyle` 与 `clip`', () => {
    const s = tailSlice()
    expect(s).toContain('tailStyle')
    expect(s).toContain('clip')
    expect(s.length).toBeGreaterThan(200)
  })

  it('有尾巴时那一行是 flex 行，缝是 8（与产物 `.kpi-value.has-tail` 同一个数）', () => {
    const s = tailSlice()
    expect(s).toContain("display: 'flex'")
    expect(s).toContain('gap: 8')
  })

  it('对齐跟着作者的 `spec.align` 走（三档都要有）', () => {
    const s = tailSlice()
    expect(s).toContain("spec.align === 'center' ? 'center'")
    expect(s).toContain("spec.align === 'right' ? 'flex-end'")
    expect(s).toContain(": 'flex-start'")
  })

  it('那一行自己挂 `whiteSpace` 的 nowrap（不补这一句，尾巴会折行）', () => {
    const s = tailSlice()
    // 只认**这一行**上的那条声明；散文里那个带反引号的词不匹配这个形状
    expect(s).toMatch(/whiteSpace:\s*'nowrap'/)
  })

  it('只有数值那一枚收缩：`minWidth: 0` 与那一套截断样式挂在包的这一层上', () => {
    const s = tailSlice()
    expect(s).toMatch(/<span style=\{\{ \.\.\.clip, minWidth: 0 \}\}>/)
  })

  it('没有尾巴时一个样式都不多写：走的是原来的 `clip` 那一支', () => {
    const s = tailSlice()
    expect(s).toContain(': clip)')
  })
})
