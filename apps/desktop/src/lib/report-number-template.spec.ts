/** 数字模板（用户口径 2026-10-17：数字格式改成模板；施工图 `docs/REPORT-NUMBER-TEMPLATE-PLAN.md`）。
 *
 *  🔴 **这张表是「口径」本身，不是「实现的快照」**：期望值全部照 §2 那条语法**手算**出来的
 *  （Excel 那一小撮 + 文档里写死的三条边界）。第 ③ 期侧车 python 那一份要读**同一批用例**
 *  （`number-format-vectors.json`）⇒ 两边输出必须逐字相同。
 *
 *  ⚠️ **浮点边界刻意避开**（`2.345` 乘 100 在二进制里是 234.49999… ⇒ 有的实现给 2.34、有的给 2.35）。
 *  这类值不在用例里；换成 `x.25` / `x.5` 这种二进制里精确的。要治本得走定点/十进制，
 *  那是另一笔（计划里记着）。 */
import { describe, expect, it } from 'vitest'
import { numberText, templateText, unitOfFormat, withLegacyTemplate } from './report-format'

/** [模板, 值, 期望] —— 期望按语法手算 */
const CASES: [string, number, string][] = [
  // 千分位 + 取整（**四舍五入、远离零**：1234.5 ⇒ 1,235；-1234.5 ⇒ -1,235）
  ['#,##0', 1234.5, '1,235'],
  ['#,##0', 1234.4, '1,234'],
  ['#,##0', -1234.5, '-1,235'],
  ['#,##0', 1000000, '1,000,000'],
  ['#,##0', 0, '0'],
  ['#', 1234, '1234'], // 不写 `,` ⇒ 不分位
  // 小数位：`0` 是下限、`#` 是上限
  ['#,##0.00', 1234.5, '1,234.50'],
  ['0.00', 1234, '1234.00'],
  ['0.00', 0, '0.00'],
  ['0.00', 1.25, '1.25'],
  ['#.##', 1.5, '1.5'],
  ['#.##', 1, '1'],
  ['#.##', 1.25, '1.25'],
  ['0.0#', 1.2, '1.2'],
  ['0.0#', 1.25, '1.25'],
  // 字面量：前后缀写在哪就印在哪（这就是「单位放到数字后面」那句话）
  ['0 元', 5, '5 元'],
  ['#,##0.00 元', 1234.5, '1,234.50 元'],
  ['¥#,##0', 1234, '¥1,234'],
  ['¥#,##0', -5, '-¥5'], // 只写一段 ⇒ 负号自动加，且加在段首字面量**之前**
  // 百分号：值 ×100，`%` 按它在模板里的位置原样印
  ['0.0%', 0.125, '12.5%'],
  ['0%', 0.5, '50%'],
  ['#,##0.0%', 12.345, '1,234.5%'], // 12.345 × 100 = 1234.5（二进制里精确）
  // `;` 两段：负数段照它自己印（不再自动加负号）
  ['#,##0;(#,##0)', -1234, '(1,234)'],
  ['#,##0;(#,##0)', 1234, '1,234'],
  // 整段没有数字段 ⇒ 就是字面量（照印；极端但可预期）
  ['元', 5, '元'],
]

describe('数字模板：口径用例（第 ① 期，TS 侧）', () => {
  it.each(CASES)('%s 收 %s ⇒ %s', (tpl, v, want) => {
    expect(templateText(v, tpl)).toBe(want)
  })

  it('`numberText` 走模板优先：写了 template 就以它为准', () => {
    // 同一份格式里老键与模板都给：**模板赢**（老键只在没写模板时才折出来，见下面那条）
    expect(numberText(1234.5, { decimals: 4, unit: '块', template: '#,##0.00 元' })).toBe('1,234.50 元')
    // 没写 template ⇒ 折出来的模板顶上（`decimals:1, unit:'块'` ⇒ `#,##0.0块`）
    expect(numberText(1234.5, { decimals: 1, unit: '块' })).toBe('1,234.5块')
    // 空模板 ＝ 没写
    expect(numberText(1234.5, { template: '   ' })).toBe('1,234.5')
  })

  it('非数字照旧走 `plainText`（模板只管数字）', () => {
    expect(numberText('甲', { template: '#,##0' })).toBe('甲')
    expect(numberText(null, { template: '#,##0' })).toBe('')
  })

  it('🔴 **轴名那个单位**（`unitOfFormat`）：`unit` 没了之后，只写模板的也得认出「万元」', () => {
    // 显式写了 `unit` 的（存量定义、读入迁移之前）以它为准
    expect(unitOfFormat({ col: '销售额', unit: '万元' })).toBe('万元')
    expect(unitOfFormat({ unit: '  元  ' })).toBe('元')
    // 只写模板的：取**数字段之后**那几笔字面量（单位就是「数字后面跟着的那几个字」）
    expect(unitOfFormat({ template: '#,##0 万元' })).toBe('万元')
    expect(unitOfFormat({ template: '#,##0.00元' })).toBe('元')
    expect(unitOfFormat({ template: '#,##0.###万元' })).toBe('万元')
    // 两段式只看**正数段**（负数段那几笔字不是单位）
    expect(unitOfFormat({ template: '#,##0 元;(#,##0) 元' })).toBe('元')
    // 前缀不算（`¥`/`$` 是币种符号，写进轴名会变成「销售额(¥)」）
    expect(unitOfFormat({ template: '¥#,##0' })).toBeUndefined()
    // `%` 不算单位：它自己就说明这是比例
    expect(unitOfFormat({ template: '0.0%' })).toBeUndefined()
    expect(unitOfFormat({ template: '#,##0.0%' })).toBeUndefined()
    // 一列都没有 / 一个数字段都没有 / 整条格式缺失
    expect(unitOfFormat({ template: '#,##0' })).toBeUndefined()
    expect(unitOfFormat({ template: '元' })).toBeUndefined()
    expect(unitOfFormat({ template: '   ' })).toBeUndefined()
    expect(unitOfFormat({})).toBeUndefined()
    expect(unitOfFormat(undefined)).toBeUndefined()
    // 与折出来的老键**同款**：`{unit:'万元'}` 折成 `#,##0.###万元` ⇒ 认回来还是「万元」
    expect(unitOfFormat(withLegacyTemplate({ unit: '万元' }))).toBe('万元')
    expect(unitOfFormat(withLegacyTemplate({ percent: true }))).toBeUndefined()
  })

  it('🔴 **老键 ⇒ 模板**（第 ③ 期第 1 步）：`decimals`/`unit`/`percent` 折成模板，读数与当年逐字一致', () => {
    // 折在 `numberText` 那一处（唯一的印数出口）⇒ 画布、快照、PNG、tooltip 全都跟着折；
    // 而读**规则**的地方（轴名要 `.unit`）看见的仍是原样 —— 折早了，老图表卡的轴名上会多出
    // 一个从模板里反解出来的单位（同一条理由写在 `withLegacyTemplate` 那段）。
    const tpl = (f: Record<string, unknown>) => withLegacyTemplate(f as never).template
    expect(tpl({ decimals: 2 })).toBe('#,##0.00')
    expect(tpl({ decimals: 0 })).toBe('#,##0')
    expect(tpl({ unit: '元' })).toBe('#,##0.###元')
    expect(tpl({ decimals: 1, unit: '万元' })).toBe('#,##0.0万元')
    expect(tpl({ percent: true })).toBe('#,##0.###%')
    expect(tpl({ percent: true, decimals: 1 })).toBe('#,##0.0%')
    // 三位都没写 ⇒ **一个字节不动**（照旧「没格式」）；写了 template 的以它为准
    expect(tpl({})).toBeUndefined()
    expect(tpl({ decimals: 2, template: '#,##0' })).toBe('#,##0')
    // 折出来的读数与当年那几位**同款**（`1234.5` 收 `decimals:1, unit:'块'` ⇒ `1,234.5块`）
    expect(numberText(1234.5, { decimals: 1, unit: '块' })).toBe('1,234.5块')
    expect(numberText(12.345, { percent: true, decimals: 1 })).toBe('1,234.5%')
    // 越界/非有限与当年同一条口径（夹到 0..6、截断、非有限当没写）——
    // `report-format.spec.ts` 里那几条老钉原样还在，正是它们给这件事作证
    expect(numberText(1.23456, { decimals: 99 })).toBe('1.234560')
    expect(numberText(1.5, { decimals: -3 })).toBe('2')
    expect(numberText(1234.5678, { decimals: NaN })).toBe('1,234.568')
  })
})
