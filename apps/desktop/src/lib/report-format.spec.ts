/** 数字格式（`numberFormats`）那两个纯函数：`numberText` 与 `numberFormatOf`。
 *
 *  为什么单开一份：`numberText` 是本轮新增的**唯一**一个「数值 → 文本」实现（画布、快照、
 *  打印页、PNG、PPTX 五个面全从它取），而它此前**没有任何直接测试**。`report-cell.spec.ts`
 *  那种「内联源码 vs TS 侧逐字一致」是两个同源实现的比对，对**行为**恒真——两处一起错
 *  （比如 `tableHtml` 根本没把格式传下去）它照样绿。所以那一层归那份，这一层归这份。
 *
 *  第一条是本轮「不回归」的**根据**：把旧实现（HEAD 里 `report-cell.ts` 的 `fmt`）原样抄进
 *  测试当判据，逐输入比对。默认路径一旦多出一层收窄就当场红——`Number.isFinite` 这种
 *  「看起来更严谨」的收窄会把 `Infinity` 从 `∞` 改成 `Infinity`，而那是本轮之前不存在的行为。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  BAR_ALPHA,
  DATE_PATTERNS,
  ICON_NAMES,
  ICON_PATHS,
  ICON_W,
  KINDS,
  MAX_DECIMALS,
  MAX_ICON_STEPS,
  MAX_NUMBER_FORMATS,
  barColor,
  cellText,
  columnStyles,
  dateFormatList,
  dateFormatOf,
  dateText,
  iconColor,
  numberFormatList,
  numberFormatOf,
  numberText,
  plainText,
  rgbaOf,
  tableStyles,
} from './report-format'
import { REPORT_THEMES } from './report-theme'
import type { ReportComponent, ReportFormatRule } from './office-client'

/** 旧实现：HEAD 的 `report-cell.ts` 里那个 `fmt`，**原样抄下来当判据**。
 *  去 import 一份共享实现就变成「拿新实现验新实现」，这条就白写了。 */
function legacyFmt(v: unknown): string {
  if (typeof v === 'number') return v.toLocaleString()
  return String(v ?? '')
}

describe('numberText：没写格式时必须与旧实现逐字相同', () => {
  /** 值域铺开：维度/日期列会走到的那几支（串、null、undefined）+ 数字的各种形态
   *  （零、负、小数、极大、极小的科学计数、非有限）+ 几种「本不该出现但传进来也不该炸」的形状。 */
  const VALUES: unknown[] = [
    0, 1, -1, 1234, -1234, 1234.5678, 0.5, -0.5,
    1e21, 1e-7, Number.MAX_SAFE_INTEGER, NaN, Infinity, -Infinity,
    '华东', '', '1,234', null, undefined, true, false, {}, [], [1, 2],
  ]

  it('逐输入比对（含非有限数：数字这一支刻意不做收窄）', () => {
    for (const v of VALUES) {
      expect(numberText(v), `输入 ${String(v)}`).toBe(legacyFmt(v))
    }
  })

  it('**阳性对照**：这条判据量得出「给数字那支多加一层 `Number.isFinite`」这种改动', () => {
    // 就是本轮差点落进去的那个写法。它只在非有限数上与旧实现不同——所以上面那条对它是瞎的，
    // 除非 VALUES 里真的有 Infinity（这条断言同时钉住「别把这两个值从值域里删掉」）
    const narrowed = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString() : String(v ?? '')
    expect(VALUES.filter((v) => narrowed(v) !== legacyFmt(v))).toEqual([Infinity, -Infinity])
  })
})

describe('numberText：decimals', () => {
  it('固定小数位（补零与进位都由 toLocaleString 做）', () => {
    expect(numberText(1234.5678, { decimals: 2 })).toBe('1,234.57')
    expect(numberText(1200, { decimals: 2 })).toBe('1,200.00')
    expect(numberText(0, { decimals: 3 })).toBe('0.000')
    expect(numberText(1.5, { decimals: 0 })).toBe('2')
  })

  it('越界夹到 0..MAX_DECIMALS、非整数截断（渲染侧只管不炸，越界该由 sidecar 在落盘时拒）', () => {
    expect(numberText(1.23456, { decimals: 99 })).toBe('1.234560')
    expect(numberText(1.5, { decimals: -3 })).toBe('2')
    expect(numberText(1.239, { decimals: 2.9 })).toBe('1.24')
    expect(MAX_DECIMALS).toBe(6)
  })

  it('decimals 不是有限数字 = 没写（回落缺省，而不是当成 0 位）', () => {
    for (const d of ['2', null, undefined, true, {}, NaN, Infinity]) {
      expect(numberText(1234.5678, { decimals: d } as never), String(d)).toBe(legacyFmt(1234.5678))
    }
  })
})

describe('numberText：percent 与 unit', () => {
  it('percent 把 0..1 的值 ×100 再补 %', () => {
    expect(numberText(0.1234, { percent: true })).toBe('12.34%')
    expect(numberText(0.5, { percent: true, decimals: 1 })).toBe('50.0%')
    expect(numberText(0, { percent: true })).toBe('0%')
  })

  it('percent 不是 `true` 就当没写（`false`/`"yes"` 与整键不写同一条路）', () => {
    expect(numberText(0.5, { percent: false })).toBe('0.5')
    expect(numberText(0.5, { percent: 'yes' } as never)).toBe('0.5')
  })

  it('unit 接在数值后面（连小数位一起）', () => {
    expect(numberText(1234.5, { unit: '万元', decimals: 1 })).toBe('1,234.5万元')
    expect(numberText(1200, { unit: '元' })).toBe('1,200元')
  })

  it('percent 与 unit 同写时 percent 赢（两个单位是模型写错了；sidecar 已拒，渲染侧不给半个缝）', () => {
    expect(numberText(0.5, { percent: true, unit: '万元' })).toBe('50%')
  })

  it('非数字不吃 unit/percent：维度、日期、空值原样出来', () => {
    expect(numberText('华东', { unit: '万元', percent: true })).toBe('华东')
    expect(numberText('2026-01-01', { decimals: 2 })).toBe('2026-01-01')
    expect(numberText(null, { unit: '万元' })).toBe('')
    expect(numberText(undefined, { decimals: 2 })).toBe('')
  })
})

const comp = (extra: Partial<ReportComponent>): ReportComponent =>
  ({ id: 'c1', type: 'table', layout: { x: 0, y: 0, w: 6, h: 3 }, data: { query: {} }, ...extra })

describe('numberFormatOf：按列取那一条', () => {
  it('table/chart 按 `col` 取', () => {
    const c = comp({ numberFormats: [{ col: '销售额', decimals: 2 }, { col: '订单数', percent: true }] })
    expect(numberFormatOf(c, '销售额')).toEqual({ col: '销售额', decimals: 2 })
    expect(numberFormatOf(c, '订单数')).toEqual({ col: '订单数', percent: true })
  })

  it('kpi 那条不写 `col`，用**不传 col** 的那次调用取（与 `format` 同一条规矩）', () => {
    const k = comp({ type: 'kpi', numberFormats: [{ decimals: 1, unit: '万元' }] })
    expect(numberFormatOf(k)).toEqual({ decimals: 1, unit: '万元' })
  })

  it('找不到就是 undefined（列名对不上时静默回落缺省，不是抛也不是借用别人的格式）', () => {
    const c = comp({ numberFormats: [{ col: '销售额', decimals: 2 }] })
    expect(numberFormatOf(c, '订单数')).toBeUndefined()
    // 一条都没写 `col` 时，带 `col` 的查询取不到——否则一张表的「第一列」会吃 kpi 那条格式
    expect(numberFormatOf(c)).toBeUndefined()
    expect(numberFormatOf(comp({}))).toBeUndefined()
  })
})

describe('numberFormatList：认不出的整条丢', () => {
  it('非数组 → 空；不是对象的条目 → 丢（形状的严判在 sidecar，这里只管渲染不炸）', () => {
    expect(numberFormatList({})).toEqual([])
    expect(numberFormatList({ numberFormats: 'x' })).toEqual([])
    expect(numberFormatList({ numberFormats: { decimals: 2 } })).toEqual([])
    expect(numberFormatList({ numberFormats: [null, 1, 'x', true, { col: '销售额' }] })).toEqual([
      { col: '销售额' },
    ])
  })

  it('超过 MAX_NUMBER_FORMATS 截断（与下面的值同一件事的两个面）', () => {
    const many = Array.from({ length: MAX_NUMBER_FORMATS + 4 }, () => ({ decimals: 1 }))
    expect(numberFormatList({ numberFormats: many })).toHaveLength(MAX_NUMBER_FORMATS)
  })

  it('两个上限与 `report_schema.py` 同值（漂了就是「面板上能加、存不进去」）', () => {
    expect(MAX_NUMBER_FORMATS).toBe(8)
    expect(MAX_DECIMALS).toBe(6)
  })
})

describe('dateText：五个闭集档位各一条', () => {
  const AT = '2026-09-24'
  it('五个 pattern 各自那个形状', () => {
    expect(dateText(AT, 'YYYY-MM-DD')).toBe('2026-09-24')
    expect(dateText(AT, 'YYYY-MM')).toBe('2026-09')
    expect(dateText(AT, 'YYYY年M月')).toBe('2026年9月')
    expect(dateText(AT, 'M月D日')).toBe('9月24日')
    expect(dateText(AT, 'MM-DD')).toBe('09-24')
  })

  it('没写 pattern 与 `YYYY-MM-DD` 同一条路（顺手把 `2026/9/1` 归一成 `2026-09-01`）', () => {
    expect(dateText(AT, undefined)).toBe('2026-09-24')
    expect(dateText('2026/9/1', undefined)).toBe('2026-09-01')
  })

  it('不补零的日期照样算（库里的值不保证补零）', () => {
    expect(dateText('2026-9-1', 'YYYY-MM')).toBe('2026-09')
    expect(dateText('2026-9-1', 'MM-DD')).toBe('09-01')
  })

  it('分隔符 `-` `/` `.` 都收（库里三种都见过），月份/日子各自补零', () => {
    expect(dateText('2026/09/24', 'YYYY年M月')).toBe('2026年9月')
    expect(dateText('2026.09.24', 'YYYY-MM')).toBe('2026-09')
    expect(dateText('2026.9.4', 'M月D日')).toBe('9月4日')
  })

  it('只认前 10 个字符：`2026-09-01 00:00:00` 与 `2026-09-01` 一视同仁', () => {
    expect(dateText('2026-09-01 00:00:00', 'YYYY-MM')).toBe('2026-09')
    expect(dateText('2026-09-01T00:00:00Z', 'M月D日')).toBe('9月1日')
  })

  it('认不出来就**原样**返回（不是空串：显示成空比显示成原文更难查）', () => {
    for (const v of ['华东', '', '2026', '2026-09', '20260901', '2026-09-', 'a2026-09-01', null, undefined]) {
      expect(dateText(v, 'YYYY-MM'), `输入 ${String(v)}`).toBe(String(v ?? ''))
    }
    // 数字那一支也原样：`20260901` 是个数字不是日期串，转成 `2026-09-01` 是替它猜
    expect(dateText(20260901, 'YYYY-MM')).toBe('20260901')
  })

  it('`M月D日` / `MM-DD` 不带年，跨年对比里是歧义的——但那是作者选的，不拦也不炸', () => {
    expect(dateText('2025-12-31', 'M月D日')).toBe('12月31日')
    expect(dateText('2026-01-01', 'M月D日')).toBe('1月1日')
  })
})

describe('dateFormatOf / cellText：一条声明决定一格印什么', () => {
  it('`dateFormatOf` 与 `numberFormatOf` 同一条查找规则（含 kpi 那条不写 `col` 的）', () => {
    const c = comp({ dateFormats: [{ col: '月份', pattern: 'YYYY年M月' }] })
    expect(dateFormatOf(c, '月份')).toEqual({ col: '月份', pattern: 'YYYY年M月' })
    expect(dateFormatOf(c, '日期')).toBeUndefined()
    const k = comp({ type: 'kpi', dateFormats: [{ pattern: 'YYYY-MM' }] })
    expect(dateFormatOf(k)).toEqual({ pattern: 'YYYY-MM' })
  })

  it('声明了日期格式的列走日期那一支', () => {
    const c = comp({ dateFormats: [{ col: '月份', pattern: 'YYYY年M月' }] })
    expect(cellText('2026-09-01', c, '月份')).toBe('2026年9月')
  })

  it('没声明的列一个字节都不变：仍走 `numberText`（含它的每列数字格式）', () => {
    const c = comp({ numberFormats: [{ col: '销售额', decimals: 2 }] })
    expect(cellText(1234.5678, c, '销售额')).toBe('1,234.57')
    expect(cellText('2026-09-01', c, '月份')).toBe('2026-09-01')
    expect(cellText(null, c, '月份')).toBe('')
  })

  it('**按声明分派、不按值猜**：一列长得像日期的串，没声明就仍按原样印', () => {
    // 这条钉住的正是 A5 的设计：判据只有「作者有没有给这一列写日期格式」。
    // 渲染面若自作主张按字符串形状猜，就会出现「面板上没这一列、显示却变了」的鬼影。
    const c = comp({})
    expect(cellText('2026-09-01', c, '月份')).toBe('2026-09-01')
    expect(cellText(2026, c, '年份')).toBe('2,026')
    // **这里唯一的例外是「零点的时间不印」**（`plainText`，2026-09-26）：它不是「猜这列是日期
    // 再换一种印法」（那才会出现上面说的鬼影），只是**砍掉一串不携带信息的后缀**
    // `T00:00:00`——`2026-09-01` 与 `2026-09-01T00:00:00` 说的是同一个日期，印哪一个都不算改口径。
    // 真有时间的值一个字节都不动，见下面 `plainText` 那一组。
    expect(cellText('2026-09-01T00:00:00', c, '月份')).toBe('2026-09-01')
    expect(cellText('2026-09-01T08:30:00', c, '月份')).toBe('2026-09-01T08:30:00')
  })
})

describe('plainText：零点的时间不印', () => {
  it('零点那几种写法都收（ISO 的 T、pandas 的空格、`.000`、`Z`、`+00:00`）', () => {
    expect(plainText('2026-09-01T00:00:00')).toBe('2026-09-01')
    expect(plainText('2026-09-01 00:00:00')).toBe('2026-09-01')
    expect(plainText('2026-09-01T00:00:00.000')).toBe('2026-09-01')
    expect(plainText('2026-09-01T00:00:00Z')).toBe('2026-09-01')
    expect(plainText('2026-09-01T00:00:00+00:00')).toBe('2026-09-01')
    // 分隔符照 `dateText` 那三种都认（库里三种都见过），只砍时间、不做归一
    expect(plainText('2026/9/1 00:00:00')).toBe('2026/9/1')
  })

  it('真有时间的一个字节都不动（抹掉的只是「不携带信息」的那一截）', () => {
    expect(plainText('2026-09-01T08:30:00')).toBe('2026-09-01T08:30:00')
    expect(plainText('2026-09-01T00:00:01')).toBe('2026-09-01T00:00:01')
    expect(plainText('2026-09-01T00:00:00.5')).toBe('2026-09-01T00:00:00.5')
    expect(plainText('08:30:00')).toBe('08:30:00')
  })

  it('非日期串、日期本身、空值都原样（空 → 空串，与 `String(v ?? \'\')` 同一条）', () => {
    expect(plainText('2026-09-01')).toBe('2026-09-01')
    expect(plainText('华东')).toBe('华东')
    expect(plainText('2026-09')).toBe('2026-09')
    expect(plainText(null)).toBe('')
    expect(plainText(undefined)).toBe('')
    // 数字走的是 `numberText` 的另一支，这里只是别把它变成 `NaN` 之类
    expect(plainText(2026)).toBe('2026')
  })

  it('`numberText` 的非数字那一支走它（日期列不声明格式时的唯一出口）', () => {
    expect(numberText('2026-09-01T00:00:00')).toBe('2026-09-01')
    expect(numberText('2026-09-01T00:00:00', { unit: '万元' })).toBe('2026-09-01')
    // 数字那一支**不受影响**：`2,026` 仍是 `2,026`（没被当成年份砍掉什么）
    expect(numberText(2026)).toBe('2,026')
  })
})

describe('DATE_PATTERNS：与 sidecar 的闭集同值同序（面板那个下拉直接吃它）', () => {
  /** sidecar 那一份的真源。**去读文件而不是再抄一遍**：抄一遍的话两边一起改错照样绿，
   *  而这条判据要抓的恰恰是「只有一边改了」——症状是「面板上选得到、存下去报 BAD_DATE_PATTERN」。 */
  const sidecar = (() => {
    const m = /^DATE_PATTERNS\s*=\s*\(([^)]*)\)/m.exec(
      readFileSync(new URL('../../src-tauri/resources/office-service/office_service/report_schema.py', import.meta.url), 'utf8'),
    )
    expect(m, 'report_schema.py 里找不到 DATE_PATTERNS 那个元组').toBeTruthy()
    return [...m![1].matchAll(/(['"])(.+?)\1/g)].map((x) => x[2])
  })()

  it('两处的五个档位逐字一致（含顺序）', () => {
    expect(sidecar.length, 'sidecar 那份没解析出来（正则没配上）').toBe(5)
    expect(DATE_PATTERNS).toEqual(sidecar)
  })

  it('每条都真被 `dateText` 认出来（没认出的分支原样返回，所以拿一个「原样就一定不等于结果」的输入当判据）', () => {
    for (const p of DATE_PATTERNS) expect(dateText('2026/9/4', p), `pattern ${p}`).not.toBe('2026/9/4')
  })
})

describe('dateFormatList：与 `numberFormatList` 逐条对应（同一个上限、同一条「认不出就丢」）', () => {
  it('非数组 → 空；不是对象的条目 → 丢', () => {
    expect(dateFormatList({})).toEqual([])
    expect(dateFormatList({ dateFormats: 'x' })).toEqual([])
    expect(dateFormatList({ dateFormats: [null, 1, { col: '月份', pattern: 'YYYY-MM' }] })).toEqual([
      { col: '月份', pattern: 'YYYY-MM' },
    ])
  })

  it('复用 `MAX_NUMBER_FORMATS` 那一个上限（不新造一个数）', () => {
    const many = Array.from({ length: MAX_NUMBER_FORMATS + 4 }, () => ({ pattern: 'YYYY-MM' }))
    expect(dateFormatList({ dateFormats: many })).toHaveLength(MAX_NUMBER_FORMATS)
  })
})

/** C2 那两档（数据条 / 图标集）的算法。`columnStyles` 是**唯一**求值器——画布、快照、打印页、
 *  PNG、PPTX 五个面全从它取——所以它自己的行为归这份；「真落到了产物上」那几层在
 *  `report-cell.spec.ts` / `report-export.spec.ts` 里。（`report-pptx.spec.ts` 那份随报表 PPTX
 *  出口退役一并删了，2026-09-29 第 5 期 A 块。）
 *
 *  这一组盯的是三条**容易两边不一样**的口径：①定义域是**整列**（不是「这一面画得出的那几行」，
 *  否则同一格在屏幕、产物、长图里三个样）；②常量列与单格列不炸（`max - min === 0` 时 `t` 取 0.5
 *  而不是 NaN——NaN 会让整条条消失）；③认不出的档整档丢掉（渲染侧不抛异常，校验归 sidecar）。 */
describe('数据条（bar）：列内最值归一', () => {
  const theme = REPORT_THEMES.business
  const rule: ReportFormatRule = { col: '销售金额合计', kind: 'bar' }
  const bars = (values: unknown[], r: ReportFormatRule = rule) => columnStyles(r, values, theme).map((s) => s?.bar)

  it('最小 → 0、最大 → 1、中间按比例（**不是零基线**：负值照样排在最小那一头）', () => {
    expect(bars([0, 5, 10])).toEqual([0, 0.5, 1])
    expect(bars([-10, 0, 10])).toEqual([0, 0.5, 1])
    expect(bars([100, 100, 50])).toEqual([1, 1, 0])
  })

  it('定义域是**传进来的整个数组**：同一个值在长数组里量出的条更短', () => {
    expect(bars([0, 10])[1]).toBe(1)
    expect(bars([0, 10, 20])[1]).toBe(0.5)
  })

  it('常量列与单格列取 0.5（不是 NaN——NaN 会让整条条消失）', () => {
    expect(bars([7, 7, 7])).toEqual([0.5, 0.5, 0.5])
    expect(bars([7])).toEqual([0.5])
  })

  it('非数（空值、文本、日期）不着条；整列都不是数时一个条都不出', () => {
    expect(bars([10, null, '华东', undefined, 20])).toEqual([0, undefined, undefined, undefined, 1])
    expect(bars([null, '华东'])).toEqual([undefined, undefined])
  })

  it('认不出的规则（没写 col / 别的 kind）整条丢', () => {
    expect(columnStyles({ kind: 'bar' }, [1, 2], theme)).toHaveLength(2)
    expect(columnStyles({ col: '销售金额合计', kind: 'scale' }, [1, 2], theme).every((s) => s?.bar === undefined)).toBe(true)
  })

  it('颜色：默认取本主题图表主色，规则写了就用它，写了认不出的回落主色', () => {
    const v = [1, 2]
    expect(columnStyles(rule, v, theme)[0]?.barColor).toBe(theme.ec.palette[0])
    expect(columnStyles({ ...rule, color: '#e11d48' }, v, theme)[0]?.barColor).toBe('#e11d48')
    // 三位简写 / rgb() / 颜色名都不认（与 sidecar 的 BAR_COLOR_RE 同一口径，`parseHex` 是那条尺子）
    expect(columnStyles({ ...rule, color: '#abc' }, v, theme)[0]?.barColor).toBe(theme.ec.palette[0])
    expect(barColor({ kind: 'bar', color: 'red' }, theme)).toBe(theme.ec.palette[0])
  })

  it('rgbaOf：解析得了就给 rgba，解析不了返回**原色**（不是 transparent——那会让条整条消失）', () => {
    expect(rgbaOf('#1677ff', BAR_ALPHA)).toBe('rgba(22,119,255,0.3)')
    expect(rgbaOf('nope', BAR_ALPHA)).toBe('nope')
  })
})

describe('图标集（icon）：取「at 不超过本格数值」的最高那档', () => {
  const theme = REPORT_THEMES.business
  const steps = [
    { at: 0, icon: 'down' as const },
    { at: 60, icon: 'flat' as const },
    { at: 90, icon: 'up' as const },
  ]
  const icons = (values: unknown[], s = steps) =>
    columnStyles({ col: '完成率', kind: 'icon', iconSteps: s }, values, theme).map((x) => x?.icon)

  it('三档各命中一次，且**升序乱序都一样**（顺序由求值器排，面板不强制重排）', () => {
    expect(icons([95, 80, 60, 10])).toEqual(['up', 'flat', 'flat', 'down'])
    expect(icons([95, 80], [...steps].reverse())).toEqual(['up', 'flat'])
  })

  it('一档都不满足（值比最小那一档还小）时不着图标；台阶里认不出的整档丢掉', () => {
    expect(icons([-5], steps.slice(1))).toEqual([undefined]) // 只剩 60/90 两档
    expect(icons([95], [{ at: 0, icon: 'star' as never }, { at: 0, icon: 'up' }])).toEqual(['up'])
    expect(icons([95], [{ at: 'x' as never, icon: 'up' }])).toEqual([undefined])
    expect(icons([95], [])).toEqual([undefined])
  })

  it('非数与空值不着图标', () => {
    expect(icons([null, '', 95])).toEqual([undefined, undefined, 'up'])
  })

  it('颜色按**图标语义**取（不是跟着字色）：上→好、下→差、感叹号→注意、横杠/圆点→中性', () => {
    expect(iconColor('up', theme)).toBe(theme.tone.good)
    expect(iconColor('down', theme)).toBe(theme.tone.bad)
    expect(iconColor('warn', theme)).toBe(theme.tone.warn)
    expect(iconColor('flat', theme)).toBe(theme.page.muted)
    expect(iconColor('dot', theme)).toBe(theme.page.muted)
  })

  it('五个图标各有一条路径，且路径坐标系就是 `ICON_W` 缩放前的那个盒子', () => {
    expect(ICON_NAMES).toHaveLength(5)
    expect(Object.keys(ICON_PATHS)).toEqual(ICON_NAMES)
    // 以 M 起、以 z 闭（`Path2D` 与 `<path d>` 两面吃的是同一串，认不出的串两边一起画不出来）
    for (const n of ICON_NAMES) expect(ICON_PATHS[n], n).toMatch(/^M[\dA-Za-z\s.,-]+z$/)
    expect(ICON_W).toBeLessThanOrEqual(16) // 画在 11px 宽的位置上，路径不能超出 16 的盒子
  })
})

describe('两档新规则与 sidecar 的名单/上限同值（漂了就是「面板上能选、存不进去」）', () => {
  const py = () => readFileSync(
    new URL('../../src-tauri/resources/office-service/office_service/report_schema.py', import.meta.url), 'utf8')
  const pyWords = (name: string, re: RegExp): string[] => {
    const m = re.exec(py())
    expect(m, `report_schema.py 里找不到 ${name}`).toBeTruthy()
    return [...m![1].matchAll(/(['"])(.+?)\1/g)].map((x) => x[2])
  }

  it('KINDS 与 FORMAT_KINDS 是同一集（顺序只在 client 这侧有意义：那是下拉的顺序）', () => {
    expect([...KINDS].sort()).toEqual(pyWords('FORMAT_KINDS', /^FORMAT_KINDS\s*=\s*\{([^}]*)\}/m).sort())
  })

  it('ICON_NAMES 与 FORMAT_ICONS 是同一集，MAX_ICON_STEPS 同值', () => {
    expect([...ICON_NAMES].sort()).toEqual(pyWords('FORMAT_ICONS', /^FORMAT_ICONS\s*=\s*\{([^}]*)\}/m).sort())
    const m = /^MAX_ICON_STEPS\s*=\s*(\d+)/m.exec(py())
    expect(m, 'report_schema.py 里找不到 MAX_ICON_STEPS').toBeTruthy()
    expect(MAX_ICON_STEPS).toBe(Number(m![1]))
  })
})

/** `tableStyles` 那一层：一条规则作用于一列，`bar`/`icon` 与色阶同一条路（都是「列内相对」），
 *  而两者**互不覆盖**——同列两条规则时字色、底色、条、图标可以同时出现在一格上。 */
describe('tableStyles：两档新规则与既有几档并存', () => {
  const theme = REPORT_THEMES.business
  const comp: ReportComponent = {
    id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} },
    format: [
      { col: '完成率', kind: 'bar' },
      { col: '完成率', kind: 'icon', iconSteps: [{ at: 90, icon: 'up' }] },
      { col: '环比增长', kind: 'sign' },
    ],
  }
  const values = {
    ok: true as const,
    columns: [
      { name: '区域', role: 'dimension' as const },
      { name: '环比增长', role: 'measure' as const },
      { name: '完成率', role: 'measure' as const },
    ],
    rows: [['华东', 12, 95], ['华南', -5, 60]],
  }

  it('同一列上的条与图标同时算出来（谁也不清谁）', () => {
    const s = tableStyles(comp, values, theme)
    expect(s[2][0]?.bar).toBe(1)
    expect(s[2][0]?.icon).toBe('up')
    expect(s[2][1]?.bar).toBe(0)
    expect(s[2][1]?.icon).toBeUndefined() // 60 比唯一的 90 那档低
    expect(s[1][0]?.color).toBe(theme.tone.good) // 另一列的正负色不受影响
  })
})
