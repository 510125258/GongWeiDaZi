/** 第一百三十一轮那七种组件的**判据**（`report-extra.ts`）的单测。
 *
 *  这个模块里每一件都是「形状」而不是「画法」——正因为如此，它错了不会有人看出来：各面的画法
 *  各自都对，只是拿到的数不一样。这里逐条钉的就是那些**屏幕上差一点点**的地方：
 *
 *  - 分母：进度条写 `max: 0` 时那条恒空，看着像坏了；写 137 的读数被夹成 100 更是把
 *    「超额完成」这件事抹掉；
 *  - 尺子：排行那条底色条按**最大绝对值**取长短，按原始最大值取的话全负数那一榜整榜是反的；
 *  - 关系：`chartTableResult` 必须保留 `rowCount`（分页条与「共 N 行」读它），截小了会印出
 *    一个不存在的数；
 *  - 登记：`EXTRA_FNS` 少一个名字，症状**不是报错**而是「拨一下筛选，那一格整片不画」
 *    ——生成期那份静态正文还在，所以首屏看着完全正常（末两条专门守这个）。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  EXTRA_FNS,
  chartTableResult,
  chartTableSpecOf,
  dividerSpecOf,
  headingSpecOf,
  metricGroupSpecOf,
  progressSpecOf,
  rankSpecOf,
} from './report-extra'
import { cellRuntimeSource } from './report-cell'
import type { CellValues } from './report-chart'
import type { ReportComponent } from './office-client'

/** 造一张最小卡片。这里只问判据，不问画法。 */
function comp(type: ReportComponent['type'], extra: Partial<ReportComponent> = {}): ReportComponent {
  return { id: 'c_1', type, layout: { x: 0, y: 0, w: 4, h: 4 }, ...extra }
}

/** 一条查询的取数结果。`role` 决定它是维度还是度量（`splitColumns` 只看这一位）。 */
function got(cols: [string, 'dimension' | 'measure'][], rows: unknown[][]): CellValues {
  return {
    ok: true,
    columns: cols.map(([name, role]) => ({ name, role })),
    rows,
    rowCount: rows.length,
  }
}

describe('分隔线', () => {
  it('缺省是一条横的实线、一像素（横向分隔是绝大多数用法）', () => {
    expect(dividerSpecOf(comp('divider'))).toEqual({ dir: 'h', line: 'solid', thick: 1 })
  })

  it('竖线、虚线、点线各认一次，粗细照写', () => {
    expect(dividerSpecOf(comp('divider', { divider: { dir: 'v' } })).dir).toBe('v')
    expect(dividerSpecOf(comp('divider', { divider: { line: 'dashed' } })).line).toBe('dashed')
    expect(dividerSpecOf(comp('divider', { divider: { line: 'dotted' } })).line).toBe('dotted')
    expect(dividerSpecOf(comp('divider', { divider: { thick: 6 } })).thick).toBe(6)
  })

  it('认不出的线型回落实线、粗细夹进 1–8（手改 JSON 写了个离谱的数）', () => {
    expect(dividerSpecOf(comp('divider', { divider: { line: 'wavy' as never } })).line).toBe('solid')
    expect(dividerSpecOf(comp('divider', { divider: { dir: 'x' as never } })).dir).toBe('h')
    expect(dividerSpecOf(comp('divider', { divider: { thick: 0 } })).thick).toBe(1)
    expect(dividerSpecOf(comp('divider', { divider: { thick: 99 } })).thick).toBe(8)
  })
})

describe('标题条', () => {
  it('缺省：有左侧竖条、不画下方横线、左对齐、文字为空', () => {
    expect(headingSpecOf(comp('heading'))).toEqual({ text: '', bar: true, rule: false, align: 'left' })
  })

  it('两个开关各拨一次、三种对齐各认一次', () => {
    expect(headingSpecOf(comp('heading', { heading: { bar: false } })).bar).toBe(false)
    expect(headingSpecOf(comp('heading', { heading: { rule: true } })).rule).toBe(true)
    expect(headingSpecOf(comp('heading', { heading: { align: 'center' } })).align).toBe('center')
    expect(headingSpecOf(comp('heading', { heading: { align: 'right' } })).align).toBe('right')
  })

  it('竖条**只认 `false` 才算关**（手改 JSON 写了个 `0` 之类的不该把它关掉）', () => {
    // 缺省是「画」。写了别的值一律当没写——与 `cellChromeOf` 那两条同一条口径：
    // 「只写 `false` 那一侧，不写 = 画」。
    expect(headingSpecOf(comp('heading', { heading: { bar: 'no' as never } })).bar).toBe(true)
    expect(headingSpecOf(comp('heading', { heading: { rule: 'yes' as never } })).rule).toBe(false)
    expect(headingSpecOf(comp('heading', { heading: { align: 'justify' as never } })).align).toBe('left')
  })

  it('文字照收（写法与文本块一样，插值在那一边做，这里只搬字）', () => {
    expect(headingSpecOf(comp('heading', { heading: { text: '华东 {{月份}}' } })).text).toBe('华东 {{月份}}')
  })
})

describe('进度', () => {
  const RESULT = got([['地区', 'dimension'], ['销售额', 'measure']], [['华东', 60], ['华南', 40]])
  const P = (extra: Partial<ReportComponent> = {}) => comp('progress', extra)

  it('一个维度 + 一个度量：标签取维度、读数按列格式印、ratio = 值 ÷ 满格', () => {
    const s = progressSpecOf(P(), RESULT)
    expect(s.item).toEqual({ label: '华东', value: 60, text: '60', ratio: 0.6 })
  })

  it('读数走的是**列上那份数字格式**（不是各面自己 `toFixed`）', () => {
    const s = progressSpecOf(P({ numberFormats: [{ col: '销售额', decimals: 2, unit: ' 万元' }] }), RESULT)
    expect(s.item?.text).toBe('60.00 万元')
  })

  it('**只读第一行**：多行时不是求和（三条各 40% 求和成 120% 是印不出来的）', () => {
    const s = progressSpecOf(P({ progress: { max: 200 } }), got(
      [['地区', 'dimension'], ['销售额', 'measure']],
      [['华东', 40], ['华南', 40], ['华北', 40]],
    ))
    expect(s.item?.value).toBe(40)
    expect(s.item?.ratio).toBe(0.2)
  })

  it('缺省满格 100；写 0 或负数**顶回 100**（分母 0 的条恒空，那是「看着坏了」）', () => {
    expect(progressSpecOf(P(), RESULT).max).toBe(100)
    expect(progressSpecOf(P({ progress: { max: 0 } }), RESULT).max).toBe(100)
    expect(progressSpecOf(P({ progress: { max: -5 } }), RESULT).max).toBe(100)
    expect(progressSpecOf(P({ progress: { max: 250 } }), RESULT).max).toBe(250)
  })

  it('**超过满格照实印读数、ratio 不夹**（「完成了 137%」不能被抹成 100%）', () => {
    const s = progressSpecOf(P({ progress: { max: 100 } }), got(
      [['地区', 'dimension'], ['销售额', 'measure']],
      [['华东', 137]],
    ))
    expect(s.item?.text).toBe('137')
    expect(s.item?.ratio).toBe(1.37)
  })

  it('目标值：不写就是 `null`（各面据此不画那条刻度），写了就是那个数', () => {
    expect(progressSpecOf(P(), RESULT).target).toBeNull()
    expect(progressSpecOf(P({ progress: { target: 80 } }), RESULT).target).toBe(80)
    // 认不出的（NaN / 无穷）一律当没写：画一条位置算不出来的刻度不如不画
    expect(progressSpecOf(P({ progress: { target: Number.NaN } }), RESULT).target).toBeNull()
  })

  it('一行都没有 ⇒ `item` 是 `null`（各面出「没有匹配的行」，不是画一条 0% 的条）', () => {
    const empty = got([['地区', 'dimension'], ['销售额', 'measure']], [])
    expect(progressSpecOf(P(), empty).item).toBeNull()
    // 连结果都没有时同一条路（没取到数 / 取数失败）
    expect(progressSpecOf(P(), undefined).item).toBeNull()
  })

  it('形状：只认 `ring` 才算环，别的都当条', () => {
    expect(progressSpecOf(P({ progress: { shape: 'ring' } }), RESULT).shape).toBe('ring')
    expect(progressSpecOf(P(), RESULT).shape).toBe('bar')
    expect(progressSpecOf(P({ progress: { shape: 'pie' as never } }), RESULT).shape).toBe('bar')
  })
})

describe('排行', () => {
  const RESULT = got([['门店', 'dimension'], ['销售额', 'measure']], [
    ['A 店', 30],
    ['B 店', 90],
    ['C 店', 60],
  ])
  const R = (extra: Partial<ReportComponent> = {}) => comp('rank', extra)

  it('按第一个度量**从大到小**排、名次从 1 起（不是数组下标）', () => {
    const s = rankSpecOf(R(), RESULT)
    expect(s.rows.map((r) => r.label)).toEqual(['B 店', 'C 店', 'A 店'])
    expect(s.rows.map((r) => r.rank)).toEqual([1, 2, 3])
    expect(s.rows[0]).toMatchObject({ value: 90, ratio: 1 })
    expect(s.rows[2].ratio).toBeCloseTo(30 / 90)
  })

  it('缺省取前 8 名；写 0 / 离谱的数一律夹进 1–50', () => {
    expect(rankSpecOf(R(), RESULT).top).toBe(8)
    expect(rankSpecOf(R({ rank: { top: 0 } }), RESULT).top).toBe(1)
    expect(rankSpecOf(R({ rank: { top: 999 } }), RESULT).top).toBe(50)
    // 50 条里只取前 2：截的是**排完之后**的那两条，不是原次序的头两条
    const many = got([['门店', 'dimension'], ['销售额', 'measure']],
      Array.from({ length: 50 }, (_, i) => [`店${i}`, i]))
    const s = rankSpecOf(R({ rank: { top: 2 } }), many)
    expect(s.rows.map((r) => r.value)).toEqual([49, 48])
  })

  it('条的尺子是**最大绝对值**：不是「整榜全满」，也不按原始最大值当分母', () => {
    // 全是负数那一榜：原始最大是 -3，拿它当分母的话 -100 算出来是 33 倍、夹到 1 ⇒ 整榜全满。
    // 换成绝对值之后条长表示**量的大小**，于是量最大的 -100（垫底那一行）条最长。
    // **两列各说各的话是有意的**：名次按值排、条按量画——这条把那个「代价」钉住，
    // 免得下一个人看着「第 1 名的条最短」以为是排错了，顺手把它改成「按名次画条」。
    const s = rankSpecOf(R(), got([['门店', 'dimension'], ['销售额', 'measure']], [
      ['A 店', -3],
      ['B 店', -100],
    ]))
    expect(s.rows.map((r) => r.value)).toEqual([-3, -100])
    expect(s.rows[0].ratio).toBeCloseTo(0.03)
    expect(s.rows[1].ratio).toBe(1)
  })

  it('一个维度都没配 ⇒ 标签退成**序号字串**（不是空一片）', () => {
    const s = rankSpecOf(R(), got([['销售额', 'measure']], [[90], [30]]))
    expect(s.rows.map((r) => r.label)).toEqual(['1', '2'])
  })

  it('读数走列格式；`bar` 缺省是画（只认 `false` 才算关）', () => {
    const s = rankSpecOf(R({ numberFormats: [{ col: '销售额', unit: ' 万元' }] }), RESULT)
    expect(s.rows[0].text).toBe('90 万元')
    expect(rankSpecOf(R(), RESULT).bar).toBe(true)
    expect(rankSpecOf(R({ rank: { bar: false } }), RESULT).bar).toBe(false)
  })

  it('一行都没有 ⇒ 空数组（各面据此出空态，不是画一条 0 的条）', () => {
    expect(rankSpecOf(R(), got([['门店', 'dimension'], ['销售额', 'measure']], [])).rows).toEqual([])
    expect(rankSpecOf(R(), undefined).rows).toEqual([])
  })
})

describe('指标组', () => {
  const RESULT = got(
    [['销售额', 'measure'], ['订单数', 'measure'], ['毛利率', 'measure']],
    [[1200, 48, 0.31]],
  )
  const M = (extra: Partial<ReportComponent> = {}) => comp('metric_group', extra)

  it('查询里有几个度量就摆几个（不是固定三个）', () => {
    expect(metricGroupSpecOf(M(), RESULT).items.map((i) => i.label)).toEqual(['销售额', '订单数', '毛利率'])
    const four = got([['销售额', 'measure'], ['a', 'measure'], ['b', 'measure'], ['c', 'measure']], [[1, 2, 3, 4]])
    expect(metricGroupSpecOf(M(), four).items).toHaveLength(4)
  })

  it('标签与读数逐度量取；读数走那一列自己的数字格式', () => {
    const s = metricGroupSpecOf(M({ numberFormats: [{ col: '毛利率', percent: true, decimals: 1 }] }), RESULT)
    expect(s.items[2]).toEqual({ label: '毛利率', text: '31.0%', value: 0.31 })
  })

  it('缺省一行三个（夹 1–4）；`label` 缺省是显示', () => {
    expect(metricGroupSpecOf(M(), RESULT).cols).toBe(3)
    expect(metricGroupSpecOf(M({ metricGroup: { cols: 0 } }), RESULT).cols).toBe(1)
    expect(metricGroupSpecOf(M({ metricGroup: { cols: 9 } }), RESULT).cols).toBe(4)
    expect(metricGroupSpecOf(M(), RESULT).label).toBe(true)
    expect(metricGroupSpecOf(M({ metricGroup: { label: false } }), RESULT).label).toBe(false)
  })

  it('一行都没有 ⇒ 每一格给空串与 0（格子还在，只是没数）', () => {
    const empty = got([['销售额', 'measure'], ['订单数', 'measure']], [])
    expect(metricGroupSpecOf(M(), empty).items).toEqual([
      { label: '销售额', text: '', value: 0 },
      { label: '订单数', text: '', value: 0 },
    ])
  })
})

describe('图表 + 明细表', () => {
  const T = (extra: Partial<ReportComponent> = {}) => comp('chart_table', extra)

  it('上下怎么分：缺省图占 55%，夹进 20–80', () => {
    expect(chartTableSpecOf(T()).split).toBe(55)
    expect(chartTableSpecOf(T({ chartTable: { split: 10 } })).split).toBe(20)
    expect(chartTableSpecOf(T({ chartTable: { split: 95 } })).split).toBe(80)
  })

  it('明细最多几行：缺省 5，夹进 1–20', () => {
    expect(chartTableSpecOf(T()).rows).toBe(5)
    expect(chartTableSpecOf(T({ chartTable: { rows: 0 } })).rows).toBe(1)
    expect(chartTableSpecOf(T({ chartTable: { rows: 99 } })).rows).toBe(20)
  })

  it('明细那半就是**同一份结果截前 n 行**（表头、数字格式、冻列那一整套一个字都不用改）', () => {
    const all = got([['地区', 'dimension'], ['销售额', 'measure']],
      Array.from({ length: 9 }, (_, i) => [`区${i}`, i]))
    const cut = chartTableResult(T({ chartTable: { rows: 3 } }), all)
    expect(cut?.rows).toEqual([['区0', 0], ['区1', 1], ['区2', 2]])
  })

  it('**`rowCount` 保留原值**（分页条与「共 N 行」读它，截小了会印出一个不存在的数）', () => {
    const all = got([['地区', 'dimension'], ['销售额', 'measure']],
      Array.from({ length: 9 }, (_, i) => [`区${i}`, i]))
    expect(chartTableResult(T({ chartTable: { rows: 3 } }), all)?.rowCount).toBe(9)
  })

  it('行数本来就不超 ⇒ **原样返回同一个对象**（不白造一份）', () => {
    const few = got([['地区', 'dimension'], ['销售额', 'measure']], [['华东', 1]])
    expect(chartTableResult(T({ chartTable: { rows: 5 } }), few)).toBe(few)
  })

  it('没有结果时直通 `undefined`（各面照旧走空态）', () => {
    expect(chartTableResult(T(), undefined)).toBeUndefined()
  })
})

describe('内联名单（`EXTRA_FNS`）', () => {
  const src = readFileSync(new URL('./report-extra.ts', import.meta.url), 'utf8')

  it('本模块**每一个**函数都在名单里（漏一个的症状是「拨一下筛选，那一格整片不画」）', () => {
    // 这条是**往紧了收**的方向：产物那段 runtime 只认得 `FNS` 里的名字，而块里的函数名打包后
    // 是压缩短名，外面根本写不出来。少登记一个的后果**不是报错**——`cellBodyHtml` 那一格抛
    // `ReferenceError` 被 `try` 吞掉，留下的是生成期画好的静态正文 ⇒ 首屏看着完全正常。
    const declared = [...src.matchAll(/^(?:export )?function ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1])
    expect(declared.length).toBeGreaterThan(0)
    expect(declared.sort()).toEqual(EXTRA_FNS.map((f) => f.name).sort())
  })

  it('每一个都真进了产物那段 runtime（`var 名字 = 函数体`）', () => {
    const rt = cellRuntimeSource()
    for (const f of EXTRA_FNS) expect(rt, f.name).toContain(`var ${f.name} = `)
  })

  it('**不许 import `report-cell`**（那会成环：那边的 `FNS` 要把这里内联进产物）', () => {
    // 成环在这个仓里炸过（`lib` 直 import 成环 ⇒ 整站不渲染，且控制台一个字都不报）。
    // 这一条读的是源码而不是「能不能跑起来」：环在 vitest 的 SSR 转换下往往照样跑得通。
    expect(src).not.toMatch(/from '\.\/report-cell'/)
  })
})

/** **四个面读的是同一份判据**（与 `compareToneAt` 那条同款）。
 *
 *  各面自己算一遍的话，「进度条的分母是谁」「排行取前几名」这种事就有四份实现，加一档缺省值
 *  要改四处，而漏掉的那一处**不报错**：屏幕上与产物里差一点点，谁也不会发现。HTML / PDF 两面
 *  共用 `report-cell` 那一份产物 runtime，所以这里三个文件就是四个面。 */
describe('三个面 + 产物运行时：没有一面自己算', () => {
  const FACES = ['components/ReportCanvas.tsx', 'lib/report-cell.ts', 'lib/report-image.ts']
  const CALLS = [
    'dividerSpecOf',
    'headingSpecOf',
    'progressSpecOf',
    'rankSpecOf',
    'metricGroupSpecOf',
    'chartTableSpecOf',
    'chartTableResult',
  ]

  for (const file of FACES) {
    it(file, () => {
      const face = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
      const missing = CALLS.filter((name) => !face.includes(`${name}(`))
      expect(missing, `${file} 里没调这几个判据，那一族就自己算了一份`).toEqual([])
    })
  }
})
