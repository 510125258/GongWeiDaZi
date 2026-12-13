/** 选中什么，右栏就停在哪一档（报表的「配置」/ iCook 的「设置」）——两个编辑器同一口径。
 *
 *  用户口径 2026-10-09：「切换画布的选中项要自动将右侧 tab 导航到配置页面」。
 *  没有组件测试基建（本仓只测 lib，见 CONTAINER-PLAN §8），所以同 `report-panel-tips.spec.ts`
 *  那条的写法：读源码守一件**屏幕上看得出来、坏掉时却不报任何错**的形状——判据一旦退回
 *  「先前有没有选中」，**选着 A 再点 B 这一跳就不切了**：两边都非空，右栏还停在上一档，
 *  看着跟点了没反应一样。两处各一行判据，两处都是同一个坑。
 *
 *  端点**一律取语法结构**，不取注释里的词——注释是散文、随时会改，`indexOf` 一落空就回 −1、
 *  切片成空串，下面每条 `not.toContain` 会一起变绿（本仓踩过两次的老坑）。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')
const panel = readFileSync(new URL('../components/IConfigPanel.tsx', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')

/** 报表：选择状态的唯一出口 `pick`（到 `clearSel` 为止）。 */
const atPick = designer.indexOf('const pick = (ids: readonly string[]) => {')
const atClear = designer.indexOf('const clearSel = () => pick([])')
const pick = designer.slice(atPick, atClear)

/** ick：那颗跟着首选走的 effect（从 `firstSel` 到它的依赖数组）。 */
const atSel = panel.indexOf('const firstSel = canvasEdit?.selected[0] ?? null')
const atEnd = panel.indexOf('}, [firstSel])', atSel)
const jump = panel.slice(atSel, atEnd)

describe('右栏跟着选中走：报表「配置」/ ick「设置」同一口径', () => {
  it('两个切片都切得出来（端点没落空——落空了下面全是假绿）', () => {
    expect(atPick).toBeGreaterThan(0)
    expect(atClear).toBeGreaterThan(atPick)
    expect(atSel).toBeGreaterThan(0)
    expect(atEnd).toBeGreaterThan(atSel)
  })

  it('报表：判据是**主选换了没有**，不是「先前有没有选中」', () => {
    expect(pick).toContain("if (ids.length && ids[0] !== selectedId) setRailTab('配置')")
    // 退回 `!selectedId` = 换选另一张不再跟（点 A 再点 B 那一跳静默失效）
    expect(pick).not.toContain('!selectedId) setRailTab')
  })

  it('报表：撤选中**不切回去**（`ids` 空时那一档显示的是「选一张卡片来改它」）', () => {
    // 那一跳只在**有选中**时才切：空手点一下画布不该把人从「组件」那一档拽走
    expect(pick).toContain("if (ids.length && ids[0] !== selectedId)")
  })

  it('ick：同一条判据，切的是第一档 `setup`', () => {
    expect(jump).toContain("if (firstSel && firstSel !== prevSelRef.current) setRailTab('setup')")
    expect(jump).not.toContain('!prevSelRef.current) setRailTab')
    // 同上：首选为空（撤选中）不切
    expect(jump).toContain('if (firstSel && firstSel !== prevSelRef.current)')
  })
})
