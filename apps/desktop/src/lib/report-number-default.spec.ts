/** **数值列的报表级默认格式**（`report.numberFormats`，2026-10-16 用户：「画布上的元件都只显示数据，
 *  没有单位的，这个如何解决？」→ 选定「报表级默认」那一档）。
 *
 *  钉三件：① 合并规则（**模板整条覆盖**、老三位逐位覆盖、`unit`/`percent` 互斥）；② `numberFormatOf`
 *  那条**两级查找**（「没写 col 的那条＝所有数值列的缺省」—— 报表级默认能落到每一列上全靠它）；
 *  ③ `withDefaultNumberFormat` 写回去的形状（**改空 = 删键**，与 `headAlign`/`cardStyle` 那两格
 *  同一条规矩：盘上逐字节同形）。⚠️ **2026-10-17 起「页面 → 版式 → 数字格式」那一块 UI 撤掉了**
 *  （用户：「删除页面 → 版式 → 数字格式」）—— `report.numberFormats` 这个**数据**仍在（老定义、
 *  AI 写的、迁移折出来的都可能带），渲染照样按它兜底；只是界面上不再有编辑入口，下面这几条
 *  判据守的是**合并与落盘的形状**，不再是某一颗框。
 *  外加两条**接线**的源码钉：四个渲染面各落一次（画布 / 产物那三面），少一面就是「预览有、导出没有」。 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { defaultNumberFormat, numberFormatOf, numberText, unitOfFormat, withDefaultNumberFormat } from './report-format'
import { formatsWithDefault, formatsWithDefaultAll } from './report-cell'
import { chartOption } from './report-chart'
import type { DatasetQueryResult, ReportComponent } from './office-client'

const comp = (o: Record<string, unknown>) => ({ id: 'c_1', type: 'table', layout: { x: 0, y: 0, w: 6, h: 4 }, ...o }) as unknown as ReportComponent

/** 与上面那张图卡的 query 对得上的一轮取数（列名就是度量名）。 */
const RESULT: DatasetQueryResult = {
  ok: true,
  columns: [
    { name: '月份', role: 'dimension' },
    { name: '数量合计', role: 'measure' },
    { name: '销售额(元)合计', role: 'measure' },
  ],
  rows: [['1', 152, 6885.4]],
  rowCount: 1,
}

describe('数值列的报表级默认', () => {
  it('没配 ⇒ 原样返回**同一个对象**（产物字节与从前逐字相同）', () => {
    const c = comp({ numberFormats: [{ col: '销售额', decimals: 1 }] })
    expect(formatsWithDefault(c, undefined)).toBe(c)
    expect(formatsWithDefault(c, [])).toBe(c)
  })

  it('🔴 逐位覆盖：单卡写了哪一位就压哪一位，其余从报表级补（不是整条覆盖）', () => {
    const c = comp({ numberFormats: [{ col: '销售额', decimals: 1 }] })
    const out = formatsWithDefault(c, [{ unit: '元', decimals: 2 }])
    // 单卡的 decimals=1 赢；unit 从报表级那条补上（整条覆盖的话这里会没有 unit）
    expect(numberFormatOf(out, '销售额')).toEqual({ col: '销售额', decimals: 1, unit: '元' })
    // 单卡一条都没提到的列：那一列没配过 ⇒ 落到**没写 col** 的那条（两级查找）
    expect(numberFormatOf(out, '订单数')).toEqual({ unit: '元', decimals: 2 })
    // 定义不动：原件一个字节没变
    expect(c.numberFormats).toEqual([{ col: '销售额', decimals: 1 }])
  })

  it('🔴 `unit` 与 `percent` 互斥：单卡写了其中一位，另一位的继承值丢掉（不许拼出 `123元%`）', () => {
    const pct = formatsWithDefault(comp({ numberFormats: [{ col: '占比', percent: true }] }), [{ unit: '元' }])
    expect(numberFormatOf(pct, '占比')).toEqual({ col: '占比', percent: true })
    const unit = formatsWithDefault(comp({ numberFormats: [{ col: '单价', unit: '元' }] }), [{ percent: true }])
    expect(numberFormatOf(unit, '单价')).toEqual({ col: '单价', unit: '元' })
  })

  it('单卡没提到的报表级规则照原样带上（那一列没配过的件靠它兜）', () => {
    const out = formatsWithDefault(comp({}), [{ col: '月份合计', unit: '万元' }, { unit: '元' }])
    expect(numberFormatOf(out, '月份合计')).toEqual({ col: '月份合计', unit: '万元' })
    expect(numberFormatOf(out, '别的列')).toEqual({ unit: '元' })
  })

  it('🔴 **模板是一整条口径**：卡片写了就以它为准，报表级默认一个字都不许盖', () => {
    // 用户 2026-10-17 报的「图表不生效」就是漏了这一句：`template` 当时不在这张逐位表里，
    // 卡片自己写的模板被**整条丢掉**、只剩一个空壳 `{col}` ⇒ 图上 hover 的 formatter 是靠
    // 卡片那一条发的，丢了就整条不画（表格那边则是报表级的 `0.00%` 盖住了卡片的 `#,##0 元`）。
    const card = comp({ numberFormats: [{ col: '销售额', template: '#,##0 元' }] })
    const out = formatsWithDefault(card, [{ template: '0.00%' }])
    expect(numberFormatOf(out, '销售额')).toEqual({ col: '销售额', template: '#,##0 元' })
    // 卡片没配过的列照旧落到报表级那一条（「全篇缺省」的用处正在这儿）
    expect(numberFormatOf(out, '订单数')).toEqual({ template: '0.00%' })
  })

  it('卡片没写模板 ⇒ 继承报表级的模板；**自己写了老键的那条不继承**（否则老键被静默吃掉）', () => {
    const inherit = formatsWithDefault(comp({ numberFormats: [{ col: '销售额' }] }), [{ template: '#,##0 万元' }])
    expect(numberFormatOf(inherit, '销售额')).toEqual({ col: '销售额', template: '#,##0 万元' })
    // 老键与继承来的模板同处一条时 `numberText` 模板优先 ⇒ `decimals:2` 等于没写。所以这一支
    // 刻意不继承模板，让卡片写的那一位说了算（与第 ③ 期之前逐字相同）
    const legacy = formatsWithDefault(comp({ numberFormats: [{ col: '销售额', decimals: 2 }] }), [{ template: '0.00%' }])
    expect(numberFormatOf(legacy, '销售额')).toEqual({ col: '销售额', decimals: 2 })
  })

  it('🔴 端到端：有报表级默认时，**图卡上仍按卡片自己那条模板**印（真机那一报的回归钉）', () => {
    const chart = comp({
      type: 'chart',
      chart: { type: 'bar' },
      data: { query: { dimensions: ['月份'], measures: ['数量合计', '销售额(元)合计'] } },
      numberFormats: [{ col: '数量合计', template: '0.0%' }, { col: '销售额(元)合计', template: '#,##0 元' }],
    })
    const doc = { report: { numberFormats: [{ template: '0.00%' }] }, pages: [{ components: [chart] }] }
    const one = formatsWithDefaultAll(doc).pages![0]!.components![0]!
    // ① 印出来的字：卡片的模板说了算
    expect(numberText(6885.4, numberFormatOf(one, '销售额(元)合计'))).toBe('6,885 元')
    // ② 轴名那个单位从模板末尾认回来（否则图上连「销售额(元)合计(元)」都叫不出来）
    expect(unitOfFormat(numberFormatOf(one, '销售额(元)合计'))).toBe('元')
    // ③ 图那条 hover：formatter 是**靠单位发出去的**，丢了这一句图上就整条不画
    const opt = chartOption(one, RESULT) as Record<string, unknown>
    expect(JSON.stringify(opt.tooltip)).toContain('元')
  })

  it('`numberFormatOf` 两级查找：先认同名那一条，认不到退到没写 `col` 的那条', () => {
    const c = comp({ numberFormats: [{ col: 'a', unit: 'A' }, { unit: 'D' }] })
    expect(numberFormatOf(c, 'a')).toEqual({ col: 'a', unit: 'A' })
    expect(numberFormatOf(c, 'b')).toEqual({ unit: 'D' })
    // kpi 那条路（没有 col）照旧：找到的就是没写 col 的那条
    expect(numberFormatOf(c)).toEqual({ unit: 'D' })
    expect(numberFormatOf(comp({}), 'b')).toBeUndefined()
  })

  it('`withDefaultNumberFormat`：改一位不动别的；**改空 = 删键**（存量与「配完又清空」在盘上同形）', () => {
    expect(withDefaultNumberFormat(undefined, { unit: '元' })).toEqual([{ unit: '元' }])
    expect(withDefaultNumberFormat([{ unit: '元' }], { decimals: 2 })).toEqual([{ unit: '元', decimals: 2 }])
    // 清空单位 ⇒ 只剩小数位；再清空小数位 ⇒ 整份空 ⇒ 返回 undefined（＝把键删掉）
    expect(withDefaultNumberFormat([{ unit: '元', decimals: 2 }], { unit: undefined })).toEqual([{ decimals: 2 }])
    expect(withDefaultNumberFormat([{ decimals: 2 }], { decimals: undefined })).toBeUndefined()
    // 按列的规则**留着**（面板那一格只管「全篇缺省」那一条）
    expect(withDefaultNumberFormat([{ unit: '元' }, { col: 'x', unit: 'X' }], { unit: undefined })).toEqual([{ col: 'x', unit: 'X' }])
    // 写 `unit` 就把 `percent` 删掉（协议那条互斥）
    expect(withDefaultNumberFormat([{ percent: true }], { unit: '元' })).toEqual([{ unit: '元' }])
    expect(defaultNumberFormat([{ col: 'x', unit: 'X' }, { unit: '元' }])).toEqual({ unit: '元' })
  })
})

describe('接线：四个渲染面各落一次', () => {
  const EXPORT = readFileSync(new URL('./report-export.ts', import.meta.url), 'utf8')
  const DESIGNER = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
  const CELL = readFileSync(new URL('./report-cell.ts', import.meta.url), 'utf8')
  const CHART = readFileSync(new URL('./report-chart.ts', import.meta.url), 'utf8')
  const CANVAS = readFileSync(new URL('../components/ReportCanvas.tsx', import.meta.url), 'utf8')

  it('产物那两面：生成期一处 `shown` ＋ 运行时一处 `renderCompExpr`（都是「留空就不注入」）', () => {
    expect(EXPORT).toContain('const shown = formatsWithDefault(headWithDefault(comp, opts.headAlign')
    expect(EXPORT).toContain('CELL.formatsWithDefault(')
    // 留空 = 不注入：那句 `var REPORT_NMF` 必须带 `?.length` 的判断（否则字节基线会变）
    expect(EXPORT).toContain('opt.numberFormats?.length ? `var REPORT_NMF =')
    // 载体：runtime 那份 `CELL` 上必须挂着这个函数（明列的那个 object，漏了就是未定义引用）
    expect(CELL).toContain('formatsWithDefault,')
    expect(CELL).toContain('formatsWithDefault: ${formatsWithDefault.name}')
  })

  it('🔴 图上 hover 也按格式走（函数版，2026-10-17）：小数位只有这一处能生效', () => {
    // tooltip 只活在**能写函数的那两面**（画布 + 交互式 HTML 的 runtime）；长图/PDF/PPTX 不画它
    expect(EXPORT).toContain('${hoverFormatJs()}')
    // 那个「配过才发」的开关**没有了**：配没配格式，hover 都是同一套样子
    expect(EXPORT).not.toContain('hasNumberFormat')
    // 🔴 **画布与产物共用同一份实现**（2026-10-17）：产物那一份由 `inlineFn` 把
    //    `report-chart.withHoverFmt` 的**源码**塞进来，不再手写一段 JS（手写那一份与画布必然漂，
    //    「图表不生效」正是这一族的头一个症状：画布那面压根没有函数版 hover）。
    expect(EXPORT).toContain("inlineFn(withHoverFmt, 'withHoverFmt')")
    expect(EXPORT).not.toContain('function withHoverFmt(option, comp) {')
    // 产物 runtime 里那两处建 option 的地方各包一层
    expect((EXPORT.match(/withHoverFmt\(/g) ?? []).length).toBe(2) // 两处建 option（定义在内联那一份里）
    // 画布那两面各传一次 `hoverFormat: true`（这是这一轮真正的修复落点）
    expect((CANVAS.match(/hoverFormat: true/g) ?? []).length).toBe(2)
    // `chartOption` 是**唯一的挂载点**，且只在 opts 里传了才挂（不传 ⇒ 与从前逐字节相同）
    expect(CHART).toContain('opts.hoverFormat === true ? withHoverFmt(out, comp, numberText, tipStyleOf(theme)) : out')
    const from = CHART.indexOf('export function withHoverFmt')
    const block = CHART.slice(from, CHART.indexOf('\n}', from))
    expect(block.length).toBeGreaterThan(200)
    // 🔴 **印数那一支从入参来**：这个函数要落在两个**作用域完全不同**的地方 ——
    //    画布（模块 import）与产物 runtime（那段与内联的 FNS **不在同一个作用域**，
    //    2026-10-17 真机逮到的 `numberText is not defined` 就是这一课，只能走 `CELL.numberText`）
    //    ⇒ 它既不裸调、也不写 `CELL.`，两处各把自己那一个传进来。
    expect(block).toContain('fmtText(')
    expect(block).not.toContain('CELL.')
    expect(EXPORT).toContain('CELL.numberText, tipStyleOf(THEME))')
    // hover 那一格的**样式**也随主题：`tipStyleOf` 一起内联，且**按运行时那份 THEME 现算**
    // （读者换主题后，hover 的底色/字色/间距要跟着换，不能是生成期烘死的字面量）
    expect(EXPORT).toContain("inlineFn(tipStyleOf, 'tipStyleOf')")
    expect(EXPORT).toContain('tipStyleOf(THEME)')
    // 🔴 **一个反引号都不许有**：它是被 `.toString()` 塞进**外层模板字面量**的，反引号会把那一层绕断
    expect(block).not.toContain('`')
    // 兜底：格式化出岔子退回原值，别把整条 tooltip 弄没了
    expect(block).toContain('退回原值')
    // 那个「印数」的入参在产物那面得挂得出来（`CELL.numberText` 由 report-cell 那个明列的 object 发）
    expect(CELL).toContain('numberText: ${numberText.name}')
  })

  it('画布那一面：`CardVisual` 进 `Cell` 之前落到这一件上（`Cell` 是四个面共用的纯渲染原语）', () => {
    expect(DESIGNER).toContain('() => formatsWithDefault(comp.layout.h === layout.h ? comp : { ...comp, layout }, reportFmts)')
    expect(DESIGNER).toContain('reportFmts={draft.report?.numberFormats}')
  })
})
