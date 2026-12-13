/** **维度/指标互斥**（用户口径 2026-10-17）：

 *  > 「维度和指标要互斥，同一个只能在一处选择，直接在下拉中过滤掉」
 *
 *  新模型里指标名逐字就是表头，所以同一列在 `fields.columns`、`fields.dimensions`、
 *  `fields.measures` 里会同时出现（低基数数值列尤其如此）。判据在 `ReportPropertyPanel`：
 *  维度下拉排掉「指标行占掉的列」，指标下拉排掉「维度行占掉的列」，两边的 `+` 初值也互避。
 *
 *  ⚠️ 组件本身跑不了（本仓没有 jsdom），所以照既有做法**读源码钉片段**：这几条漏了都不会
 *  报错，只会在界面上多出一对会撞成「输出列名重复」的选项——保存时才红，错在很远的地方。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')

describe('维度与指标互斥：下拉里直接过滤', () => {
  it('维度下拉按**指标行占掉的列**排（含本行 own 兜底，老文档不丢值）', () => {
    expect(src).toContain('unusedValues(columnNames, [...others, ...measureDims], r.column)')
  })

  it('指标下拉按**维度行占掉的列**排（`ref` / 自定义聚合的操作数列都算）', () => {
    expect(src).toContain('filter((m) => !dims.has(m.column ?? m.name))')
    expect(src).toContain('unusedValues(columns, [], row.column)')
    expect(src).toContain('unusedValues(columns, [], r.column)')
  })

  it('「+ 加维度」「+ 加指标」的初值也互相避开（不然一点就加出一条会红的行）', () => {
    expect(src).toContain('firstFree(columnNames, [...dimRows.map((r) => r.column), ...measureDims])')
    expect(src).toContain('firstFree(addableMeasures, rows.map(measureLabel))')
  })

  it('指标行把维度列作为 `dimColumns` 传下去（判据只写一处）', () => {
    expect(src).toContain('dimColumns={[...dimensionCols]}')
    expect(src).toContain('const measureDims = new Set(rows.flatMap((r) => measureColumnsOf(r, fields)))')
  })
})
