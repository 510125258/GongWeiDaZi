/** 对比卡内核（`report-compare.ts`）的单测。
 *
 *  这一份测的是**五个渲染面共用的那一半**：配对、差额、差额率、方向、迷你条的几何，以及每一格印成
 *  什么字。各面画成什么样（画布的 `<span>`、长图的 `fillRect`、PPTX 的矩形）测在各面的 spec 里，
 *  但它们读的都是这里这几个数——所以这里钉死的正是「屏幕上是 ▲ +60，产物里也得是 ▲ +60」。
 *
 *  **数值一律挑小的**：`numberText` 走 `toLocaleString`，大于 999 时千分位跟着宿主的 locale 走
 *  （`1,000` 与 `1 000` 都合法）。挑小数字是为了让这份断言在谁的机器上都一样，不是因为这些值
 *  有什么特别。
 */
import { describe, expect, it } from 'vitest'
import {
  COMPARE_DENSITY,
  COMPARE_LABELS,
  COMPARE_TIERS,
  COMPARE_TOP_MAX,
  COMPARE_VALUE_KEYS,
  compareBoxOf,
  compareCellText,
  compareModel,
  compareOf,
  compareRulesOf,
  compareStyleOf,
  compareStyleWrite,
  compareTint,
  compareToneAt,
  diffText,
  dirMark,
  kpiBadge,
  kpiProgress,
  kpiShare,
  pctText,
  type CompareBarRect,
  type CompareBarRole,
  type CompareCol,
  type CompareLabels,
  type CompareSpec,
} from './report-compare'
import { TABLE_BODY_FONT, TABLE_BODY_PX, TABLE_HEAD_FONT, TABLE_HEAD_H, TABLE_PADX, TABLE_ROW_H, type CellValues } from './report-chart'
import { reportTheme } from './report-theme'
import type { DatasetQueryResult, ReportCompareBar, ReportCompareStyle, ReportComponent, ReportCompareTier } from './office-client'

/** 把 `fg` 按 `alpha` 压在 `bg` 上合成到**不透明**，回 6 位 hex。
 *
 *  **在这里重写一遍是有意的**：`compareTint` 的 `*Solid` 是给 PPTX 的（那边只收 6 位 hex），
 *  拿被测函数自己那套算法去验它等于什么都没验。这一份是**照着定义**写的第二实现——同一条
 *  「拿独立口径对拍」的纪律见 `report-export.spec` 那些字面量基线。 */
function overTintHex(fg: string, bg: string, alpha: number): string {
  const f = Number.parseInt(fg.slice(1), 16)
  const b = Number.parseInt(bg.slice(1), 16)
  const at = (shift: number) => Math.round(((f >> shift) & 255) * alpha + ((b >> shift) & 255) * (1 - alpha))
  return `#${[16, 8, 0].map((s) => at(s).toString(16).padStart(2, '0')).join('')}`
}

/** 产物里那份文案（生成期从 i18n 注进来）。**故意与源语言兜底不同**：两处都写「本期」的话，
 *  「文案确实是从入参来的」这件事就咬不住（跟 `report-cell.spec.ts` 拿自搓主题当第三份同一个理由）。 */
const LABELS: CompareLabels = { cur: '本期值', base: '基期', diff: '增减', pct: '增减幅', rate: '达成率', share: '占比' }

/** 按区域分组、两个指标：本期（`measures[0]`）与对照（`measures[1]`）。三行分别覆盖
 *  涨 / 跌 / 持平——方向标、配色、差额率的分支都挂在这三种上。 */
const RESULT: DatasetQueryResult = {
  ok: true,
  columns: [
    { name: '区域', role: 'dimension' },
    { name: '营业额', role: 'measure' },
    { name: '营业额 上年', role: 'measure' },
  ],
  rows: [
    ['华东', 300, 240],
    ['华南', 100, 150],
    ['华北', 80, 80],
  ],
  rowCount: 3,
}

/** 换一种对照来源只改这一处：`kind` 之外的字段各自测各自的。 */
const spec = (compare: ReportComponent['compare'], extra: Partial<ReportComponent> = {}): ReportComponent => ({
  id: 'c1',
  type: 'compare',
  layout: { x: 0, y: 0, w: 6, h: 4 },
  data: { query: {} },
  compare,
  ...extra,
})

const constOf = (value: number, extra: Partial<ReportComponent> = {}) =>
  compareModel(spec({ baseline: { kind: 'const', value } }, extra), RESULT, LABELS)

const measureOf = (extra: Partial<ReportComponent> = {}) =>
  compareModel(spec({ baseline: { kind: 'measure' } }, extra), RESULT, LABELS)

const col = (key: CompareCol['key']): CompareCol => ({ key, label: '', align: 'right' })

/** 取迷你条上某一路的那一段。`bar` 是「**要画哪几根**」的清单（§22.10 S4 三档的差别在模型这
 *  一层就落成了它），顺序、道与色由模型定，各面照单落笔——所以断言按 `role` 找，不按下标。 */
const 段 = (r: { bar: CompareBarRect[] | null }, role: CompareBarRole) => r.bar?.find((b) => b.role === role)

describe('compareOf：缺省与判别式收窄', () => {
  it('什么都没写 = 无对照、涨是好、四档全开', () => {
    expect(compareOf({})).toEqual({
      kind: 'none',
      goodWhen: 'up',
      show: { base: true, diff: true, pct: true, bar: true },
    })
  })

  it('`const` 带 value 与 label；`measure` **不带 value**（判别式两支撑的不是同一份载荷）', () => {
    expect(compareOf({ compare: { baseline: { kind: 'const', value: 500, label: '预算' } } })).toEqual({
      kind: 'const',
      value: 500,
      baseLabel: '预算',
      goodWhen: 'up',
      show: { base: true, diff: true, pct: true, bar: true },
    })
    const m = compareOf({ compare: { baseline: { kind: 'measure' } } })
    expect(m.kind).toBe('measure')
    expect('value' in m).toBe(false)
  })

  it('`period` 带 mode（缺省 `prev`）；与 `measure` 一样**不带 value**', () => {
    expect(compareOf({ compare: { baseline: { kind: 'period', mode: 'yoy', label: '去年同期' } } })).toEqual({
      kind: 'period',
      mode: 'yoy',
      baseLabel: '去年同期',
      goodWhen: 'up',
      show: { base: true, diff: true, pct: true, bar: true },
    })
    const d = compareOf({ compare: { baseline: { kind: 'period', mode: 'prev' } } })
    expect(d).toEqual({
      kind: 'period',
      mode: 'prev',
      goodWhen: 'up',
      show: { base: true, diff: true, pct: true, bar: true },
    })
    expect('value' in d).toBe(false)
  })

  it('`period` 少写了 `mode`（手改的文档）也当「上一期」，不抛', () => {
    // 类型上 `mode` 是必填的——面板照写；这里钉的是**读的那一侧**要容忍缺键，与认不出的 kind 同一条
    expect(compareOf({ compare: { baseline: { kind: 'period' } as never } }).mode).toBe('prev')
  })

  it('认不出的 mode 落回「上一期」——与认不出的 kind 同一条理由', () => {
    expect(compareOf({ compare: { baseline: { kind: 'period', mode: 'PREV' as never } } }).mode).toBe('prev')
    // `mode` 只属于 `period` 那一支：别的档上写着它也不该被搬进配置（判别式两支撑的不是同一份载荷）
    expect('mode' in compareOf({ compare: { baseline: { kind: 'measure' } } })).toBe(false)
  })

  it('认不出的 kind 当「没有对照」，不抛：文档是能手工改的，一个错字不该让整张卡炸掉', () => {
    const m = compareOf({ compare: { baseline: { kind: 'lastYear' } as never } })
    expect(m.kind).toBe('none')
    expect('value' in m).toBe(false)
  })

  it('`show` 只认 `false` 是关：别的值（手写的 `"no"` / 0）一律当开', () => {
    const m = compareOf({ compare: { show: { base: 'no' as never, diff: 0 as never } } })
    expect(m.show).toEqual({ base: true, diff: true, pct: true, bar: true })
  })

  it('`goodWhen` 只认 `down`：其余（含手写的错字）落回 `up`', () => {
    expect(compareOf({ compare: { goodWhen: 'down' } }).goodWhen).toBe('down')
    expect(compareOf({ compare: { goodWhen: 'DOWN' as never } }).goodWhen).toBe('up')
  })
})

describe('无对照：只有本期一列', () => {
  const m = compareModel(spec({}), RESULT, LABELS)

  it('列只剩「标签 + 本期」——差额、差额率、对比条都落空', () => {
    expect(m.cols.map((c) => c.key)).toEqual(['label', 'cur'])
    expect(m.cols[1].label).toBe('本期值')
  })

  it('差额与方向一律为空：没有对照值时它们不是 0，是「没得比」', () => {
    expect(m.rows.map((r) => r.curText)).toEqual(['300', '100', '80'])
    expect(m.rows.map((r) => r.diff)).toEqual([null, null, null])
    expect(m.rows.map((r) => r.dir)).toEqual(['unknown', 'unknown', 'unknown'])
    expect(m.rows.map((r) => r.tone)).toEqual([undefined, undefined, undefined])
    expect(m.rows.every((r) => r.bar === null)).toBe(true)
  })

  it('差额率那一格是空串，不是 `NaN%` 或 `0%`', () => {
    expect(m.rows.map((r) => r.pctText)).toEqual(['', '', ''])
  })
})

describe('固定值对照：差额、差额率、方向、配色', () => {
  // 对照恒 100：三行正好落成涨（300）/ 持平（100）/ 跌（80）三种，方向那几条分支一次走全。
  const m = constOf(100)

  it('六列齐出，表头取注进来的文案（含对照列）', () => {
    expect(m.cols.map((c) => c.key)).toEqual(['label', 'cur', 'base', 'diff', 'pct', 'bar'])
    expect(m.cols.map((c) => c.label)).toEqual(['', '本期值', '基期', '增减', '增减幅', ''])
  })

  it('涨：差额是 +200、差额率 +200.0%，方向朝上、配色是好', () => {
    const r = m.rows[0]
    expect([r.cur, r.base, r.diff]).toEqual([300, 100, 200])
    expect(r.pct).toBe(2)
    expect(r.dir).toBe('up')
    expect(r.tone).toBe('good')
    expect(r.diffText).toBe('+200')
    expect(r.pctText).toBe('+200.0%')
  })

  it('跌：负数不带多余的 `+`，方向朝下、配色是坏', () => {
    const r = m.rows[2]
    expect(r.diff).toBe(-20)
    expect(r.dir).toBe('down')
    expect(r.tone).toBe('bad')
    expect(r.diffText).toBe('-20')
    // -20/100 = -20%，一位小数照印
    expect(r.pctText).toBe('-20.0%')
  })

  it('持平：方向 `flat` 且**不上色**（0 既不正也不负，涂成绿的会让人以为涨了）', () => {
    const r = m.rows[1]
    expect(r.diff).toBe(0)
    expect(r.dir).toBe('flat')
    expect(r.tone).toBeUndefined()
    expect(r.diffText).toBe('0')
    expect(r.pctText).toBe('0.0%')
  })

  it('方向标拼在差额那一格里（关掉差额列就是「只要数字」，那时连箭头一起收掉）', () => {
    expect(m.rows.map((r) => compareCellText(r, col('diff')))).toEqual(['▲ +200', '— 0', '▼ -20'])
    expect(m.rows.map((r) => dirMark(r.dir))).toEqual(['▲', '—', '▼'])
  })

  it('对照列名换成作者写的那个（`label`）：表头与「显示哪几列」那颗开关说的是同一个词', () => {
    const withLabel = constOf(100, { compare: { baseline: { kind: 'const', value: 100, label: '预算' } } })
    expect(withLabel.cols[2].label).toBe('预算')
  })
})

describe('第二个指标当对照', () => {
  it('对照取的是查询里的第二个指标列', () => {
    const m = measureOf()
    expect(m.cols.map((c) => c.key)).toEqual(['label', 'cur', 'base', 'diff', 'pct', 'bar'])
    expect(m.rows.map((r) => r.base)).toEqual([240, 150, 80])
    expect(m.rows.map((r) => r.diffText)).toEqual(['+60', '-50', '0'])
  })

  it('`period` 在这一层与 `measure` 完全同形——两档读的都是第二个指标列', () => {
    const p = compareModel(spec({ baseline: { kind: 'period', mode: 'prev' } }), RESULT, LABELS)
    const m = measureOf()
    expect(p.cols).toEqual(m.cols)
    expect(p.rows.map((r) => [r.base, r.diff, r.pctText, r.dir])).toEqual(
      m.rows.map((r) => [r.base, r.diff, r.pctText, r.dir]),
    )
  })

  it('`period` 而查询里只有一个指标时同样退化成没有对照（那一列本该由引擎多算，没算出来就没有）', () => {
    const one: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '区域', role: 'dimension' },
        { name: '营业额', role: 'measure' },
      ],
      rows: [['华东', 300]],
      rowCount: 1,
    }
    const m = compareModel(spec({ baseline: { kind: 'period', mode: 'prev' } }), one, LABELS)
    expect(m.cols.map((c) => c.key)).toEqual(['label', 'cur'])
    expect(m.rows[0].diff).toBeNull()
  })

  it('查询里只有一个指标时**退化成没有对照**，不拿本期当对照（那会画出一张差额恒为 0 的卡）', () => {
    const one: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '区域', role: 'dimension' },
        { name: '营业额', role: 'measure' },
      ],
      rows: [['华东', 300]],
      rowCount: 1,
    }
    const m = compareModel(spec({ baseline: { kind: 'measure' } }), one, LABELS)
    expect(m.cols.map((c) => c.key)).toEqual(['label', 'cur'])
    expect(m.rows[0].base).toBeNull()
    expect(m.rows[0].diff).toBeNull()
  })

  it('对照为 0 时**不给差额率**（除零出 `∞` / `Infinity` 是把「没得比」画成一个巨大的数）', () => {
    const zero: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '区域', role: 'dimension' },
        { name: '营业额', role: 'measure' },
        { name: '营业额 上年', role: 'measure' },
      ],
      rows: [['华东', 300, 0]],
      rowCount: 1,
    }
    const m = compareModel(spec({ baseline: { kind: 'measure' } }), zero, LABELS)
    expect(m.rows[0].diff).toBe(300)
    expect(m.rows[0].pct).toBeNull()
    expect(m.rows[0].pctText).toBe('')
  })
})

describe('涨跌口径（goodWhen）', () => {
  it('`down` 时涨变坏、跌变好，但**方向标照旧**：它说的是「往哪边」，不是「好不好」', () => {
    const m = constOf(100, { compare: { baseline: { kind: 'const', value: 100 }, goodWhen: 'down' } })
    expect(m.rows[0].tone).toBe('bad')
    expect(m.rows[2].tone).toBe('good')
    expect(m.rows.map((r) => dirMark(r.dir))).toEqual(['▲', '—', '▼'])
  })
})

describe('出哪几列（show）', () => {
  it('关掉对照与差额率：那两列整个不出现（不是画一列空白）', () => {
    const m = compareModel(spec({ baseline: { kind: 'const', value: 240 }, show: { base: false, pct: false } }), RESULT, LABELS)
    expect(m.cols.map((c) => c.key)).toEqual(['label', 'cur', 'diff', 'bar'])
  })

  it('关掉对比条：那一列不出现，行上也不再算条（算出来的几何没人用）', () => {
    const m = compareModel(spec({ baseline: { kind: 'const', value: 240 }, show: { bar: false } }), RESULT, LABELS)
    expect(m.cols.map((c) => c.key)).toEqual(['label', 'cur', 'base', 'diff', 'pct'])
    expect(m.rows.every((r) => r.bar === null)).toBe(true)
  })

  it('「有对照」是关那三列的**前提**：没有对照值，开关开着也不出那几列', () => {
    const m = compareModel(spec({ show: { base: true, diff: true, pct: true } }), RESULT, LABELS)
    expect(m.cols.map((c) => c.key)).toEqual(['label', 'cur'])
  })
})

describe('对比条：一条轨、一处零线、行与行之间比得出来', () => {
  const m = constOf(100)

  it('零线在轨道上的位置按整张卡的极值定（不是逐行各算一次）', () => {
    // 值域：本期 300/100/80 与对照 100 全为正 → 零点在轨道最左端
    expect(m.zero).toBe(0)
  })

  it('区间是从零线往右量的一段，不是「长度」：各面因此不必自己再判一次方向', () => {
    // 对照在前、本期在后（`rail` 从第一天起就是这个次序），面按序落笔 ⇒ 存量产物逐字节不变
    expect(m.rows[0].bar).toEqual([{ role: 'base', from: 0, to: 1 / 3 }, { role: 'cur', from: 0, to: 1 }])
    expect(段(m.rows[2], 'cur')).toEqual({ role: 'cur', from: 0, to: 80 / 300 })
  })

  it('负值时零线在中间，条从零线往左长', () => {
    const neg: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '区域', role: 'dimension' },
        { name: '营业额', role: 'measure' },
      ],
      rows: [['华东', -60]],
      rowCount: 1,
    }
    const n = compareModel(spec({ baseline: { kind: 'const', value: 60 } }), neg, LABELS)
    expect(n.zero).toBe(0.5)
    expect(n.rows[0].bar).toEqual([{ role: 'base', from: 0.5, to: 1 }, { role: 'cur', from: 0, to: 0.5 }])
  })

  it('满轨道都是 0 时给一段零点，不给 `NaN`', () => {
    const zeros: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '区域', role: 'dimension' },
        { name: '营业额', role: 'measure' },
      ],
      rows: [['华东', 0]],
      rowCount: 1,
    }
    const z = compareModel(spec({ baseline: { kind: 'const', value: 0 } }), zeros, LABELS)
    expect(z.zero).toBe(0)
    expect(z.rows[0].bar).toEqual([{ role: 'base', from: 0, to: 0 }, { role: 'cur', from: 0, to: 0 }])
  })

  it('本期那一格没有值时**这一行不画条**（拿空值当 0 会画出一根不存在的柱子）', () => {
    const nul: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '区域', role: 'dimension' },
        { name: '营业额', role: 'measure' },
      ],
      rows: [
        ['华东', null],
        ['华南', 100],
      ],
      rowCount: 2,
    }
    const n = compareModel(spec({ baseline: { kind: 'const', value: 60 } }), nul, LABELS)
    expect(n.rows[0].cur).toBeNull()
    expect(n.rows[0].curText).toBe('')
    expect(n.rows[0].dir).toBe('unknown')
    expect(n.rows[0].bar).toBeNull()
    expect(n.rows[1].bar).not.toBeNull()
  })
})

describe('对比条三档（§22.10 S4）：换档只换画法，数一个都不动', () => {
  // 用一份「正负都有」的数据：区间、零线、镜像三件事只有在跨越零点时才看得出差别
  const MIX: DatasetQueryResult = {
    ok: true,
    columns: [
      { name: '区域', role: 'dimension' },
      { name: '营业额', role: 'measure' },
      { name: '营业额 上年', role: 'measure' },
    ],
    rows: [
      ['华东', 300, 240],
      ['华南', 100, 150],
      ['华北', -60, -80],
    ],
    rowCount: 3,
  }
  const at = (bar: ReportCompareBar, result: DatasetQueryResult = MIX) =>
    compareModel(spec({ baseline: { kind: 'measure' }, style: { bar } }), result, LABELS)

  it('`rail`（缺省）与不写 `bar` 时**逐值相同**——存量定义一个字节都不动', () => {
    const rail = at('rail')
    const none = compareModel(spec({ baseline: { kind: 'measure' } }), MIX, LABELS)
    expect(rail.zero).toBe(none.zero)
    expect(rail.rows.map((r) => r.bar)).toEqual(none.rows.map((r) => r.bar))
    expect(rail.rows.map((r) => r.curText)).toEqual(none.rows.map((r) => r.curText))
  })

  it('`delta` 只出一根：差额那一根，从零线长到差额', () => {
    const d = at('delta')
    // 差额 = 本期 − 对照：+60 / −50 / +20 ⇒ 区间 [−50, 60]、零线在 50/110
    expect(d.zero).toBeCloseTo(50 / 110, 10)
    expect(d.rows.map((r) => r.bar)).toEqual([
      [{ role: 'diff', from: 50 / 110, to: 1 }],
      [{ role: 'diff', from: 0, to: 50 / 110 }],
      [{ role: 'diff', from: 50 / 110, to: 70 / 110 }],
    ])
    // **一根都不多**：这条档位下没有对照/本期那两根（那正是它存在的理由）
    expect(d.rows.every((r) => r.bar?.every((b) => b.role === 'diff'))).toBe(true)
  })

  it('`delta` 的区间取**差额自己**那一份：变化小的行不会缩成看不见的一段', () => {
    // 本期 1000 / 对照 990：沿用本期那份区间的话这一根只占轨道的 1%
    const small: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '区域', role: 'dimension' },
        { name: '营业额', role: 'measure' },
        { name: '营业额 上年', role: 'measure' },
      ],
      rows: [['华东', 1000, 990], ['华南', 1010, 1000]],
      rowCount: 2,
    }
    const d = at('delta', small)
    // 两根差额都是 +10 ⇒ 区间 [0, 10]，两根都占满整条轨（而不是 1%）
    expect(d.rows.map((r) => 段(r, 'diff'))).toEqual([
      { role: 'diff', from: 0, to: 1 },
      { role: 'diff', from: 0, to: 1 },
    ])
    // 同一份数据在 `rail` 下确实是「缩成看不见的一段」——两种范围不是一回事
    const rail = at('rail', small)
    expect(段(rail.rows[0], 'cur')!.to).toBeCloseTo(1000 / 1010, 10)
  })

  it('`duo` 把零线摆到正中、把对照**镜像到左边**，本期留在右边', () => {
    const u = at('duo')
    // 对称区间 ⇒ 零线恒在 0.5（不对称的话，全是正数那类数据里零线贴在左端，左边一格空间都没有）
    expect(u.zero).toBe(0.5)
    // 极值 300 与 −80 ⇒ m = 300，轨道是 [−300, 300]
    expect(段(u.rows[0], 'cur')).toEqual({ role: 'cur', from: 0.5, to: 1 })
    // 对照 240 镜像到左边：长度还是 240/600，但起点落在零线左侧
    expect(段(u.rows[0], 'base')).toEqual({ role: 'base', from: 0.5 - 240 / 600, to: 0.5 })
    // 负值那一行：本期往**左**、对照镜像到**右**——镜像对每一行都成立，不是只对付正数
    expect(段(u.rows[2], 'cur')).toEqual({ role: 'cur', from: 0.5 - 60 / 600, to: 0.5 })
    expect(段(u.rows[2], 'base')).toEqual({ role: 'base', from: 0.5, to: 0.5 + 80 / 600 })
  })

  it('三档共用同一份**数**：每一行的本期 / 对照 / 差额 / 差额率一个都不变', () => {
    const vals = (t: ReportCompareBar) =>
      at(t).rows.map((r) => [r.ri, r.label, r.cur, r.base, r.diff, r.pct, r.curText, r.baseText, r.diffText, r.pctText, r.tone])
    expect(vals('delta')).toEqual(vals('rail'))
    expect(vals('duo')).toEqual(vals('rail'))
    // 列的构成也不动（条永远是最后一列，换档不多不少）
    expect(at('delta').cols.map((c) => c.key)).toEqual(at('rail').cols.map((c) => c.key))
  })

  it('没有对照时三档都不画条（`delta` 连差额都没有）', () => {
    for (const bar of ['rail', 'delta', 'duo'] as ReportCompareBar[]) {
      const m = compareModel(spec({ baseline: { kind: 'none' }, style: { bar } }), MIX, LABELS)
      expect(m.rows.every((r) => r.bar === null)).toBe(true)
      expect(m.cols.some((c) => c.key === 'bar')).toBe(false)
    }
  })
})

describe('行与列的形状', () => {
  it('不分组时**没有标签列**（那种卡只有一行、每行的标签都是空串，留着就是一整列空白）', () => {
    const flat: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '营业额', role: 'measure' },
        { name: '营业额 上年', role: 'measure' },
      ],
      rows: [[300, 240]],
      rowCount: 1,
    }
    const m = compareModel(spec({ baseline: { kind: 'measure' } }), flat, LABELS)
    expect(m.cols[0].key).toBe('cur')
    expect(m.rows[0].label).toBe('')
  })

  it('多个维度时行标签按 ` · ` 接起来（与表格那一列同一套读法）', () => {
    const two: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '区域', role: 'dimension' },
        { name: '年份', role: 'dimension' },
        { name: '营业额', role: 'measure' },
      ],
      rows: [['华东', 2025, 300]],
      rowCount: 1,
    }
    const m = compareModel(spec({ baseline: { kind: 'const', value: 240 } }), two, LABELS)
    expect(m.rows[0].label).toBe('华东 · 2025')
  })

  it('日期列（A5）：标签按该列的日期格式印，别的维度照旧', () => {
    // 对比卡按月份分组是常态——明细表印 `2026年9月` 而这张卡印 `2026-09`，是这功能最显眼的漏
    const byMonth: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '月份', role: 'dimension', dateLike: true },
        { name: '营业额', role: 'measure' },
      ],
      rows: [['2026-09-01', 300], ['2026-10-01', 420]],
      rowCount: 2,
    }
    const withFmt = spec({ baseline: { kind: 'const', value: 240 } }, {
      dateFormats: [{ col: '月份', pattern: 'YYYY年M月' }],
    })
    const m = compareModel(withFmt, byMonth, LABELS)
    expect(m.rows.map((r) => r.label)).toEqual(['2026年9月', '2026年10月'])
    // 没写 `dateFormats` 时逐字回到原样（这一轮对老报表零改动）
    expect(compareModel(spec({ baseline: { kind: 'const', value: 240 } }), byMonth, LABELS).rows[0].label)
      .toBe('2026-09-01')
  })

  it('多维时逐列各按自己的列名取格式：给第二列配日期格式，第一列不受影响', () => {
    const two: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '区域', role: 'dimension' },
        { name: '月份', role: 'dimension', dateLike: true },
        { name: '营业额', role: 'measure' },
      ],
      rows: [['华东', '2026-09-01', 300]],
      rowCount: 1,
    }
    const m = compareModel(
      spec({ baseline: { kind: 'const', value: 240 } }, { dateFormats: [{ col: '月份', pattern: 'M月D日' }] }),
      two, LABELS,
    )
    expect(m.rows[0].label).toBe('华东 · 9月1日')
  })

  it('一行数据都没有时列照旧、行是空的（不补一行 0：对比卡上那是最坏的一种编数）', () => {
    const empty: DatasetQueryResult = { ...RESULT, rows: [], rowCount: 0 }
    const m = compareModel(spec({ baseline: { kind: 'measure' } }), empty, LABELS)
    expect(m.rows).toEqual([])
    expect(m.cols.length).toBeGreaterThan(0)
  })

  it('取数结果都没有（没源 / 查不出来）时同样是空表，不抛', () => {
    const m = compareModel(spec({ baseline: { kind: 'measure' } }), undefined, LABELS)
    expect(m.rows).toEqual([])
    expect(m.cols.map((c) => c.key)).toEqual(['cur'])
  })
})

describe('数字格式：每条格式跟着**它自己那一列**走', () => {
  it('对照列有自己的格式条目时用它', () => {
    const m = measureOf({ numberFormats: [{ col: '营业额 上年', decimals: 2 }] })
    expect(m.rows[0].baseText).toBe('240.00')
    // 本期那一列没写格式 → 出厂口径，不受上面那条影响
    expect(m.rows[0].curText).toBe('300')
  })

  it('固定值那档没有「那一列」，跟着本期那条格式走（同一张卡上两个数不该两种口径）', () => {
    const m = constOf(100, { numberFormats: [{ col: '营业额', unit: '万' }] })
    expect(m.rows[0].curText).toBe('300万')
    expect(m.rows[0].baseText).toBe('100万')
  })

  it('差额率**不跟 `numberFormats` 走**：一律百分比一位小数（套上单位会印出「0.25万元」）', () => {
    const m = constOf(100, { numberFormats: [{ col: '营业额', decimals: 2, unit: '万元' }] })
    expect(m.rows[0].diffText).toBe('+200.00万元')
    expect(m.rows[0].pctText).toBe('+200.0%')
  })
})

describe('每一格印成什么字（五个面共用这一份）', () => {
  const m = constOf(100)
  const r = m.rows[0]

  it('逐列取该列的字；方向标只拼在差额那一格里', () => {
    expect(m.cols.map((c) => compareCellText(r, c))).toEqual(['华东', '300', '100', '▲ +200', '+200.0%', ' '.repeat(12)])
  })

  it('对比条那一列没有字，回一段空白给量宽用（否则那一格会按 0 宽去排）', () => {
    expect(compareCellText(r, col('bar')).trim()).toBe('')
  })

  it('差额为空时那一格是空串（不是「▲ 」这种只有箭头的半截字）', () => {
    const none = compareModel(spec({}), RESULT, LABELS)
    expect(compareCellText(none.rows[0], col('diff'))).toBe('')
  })
})

describe('两个小函数单独用（各面直接拿它拼字时）', () => {
  it('`diffText` 只给正数补 `+`；空值回空串', () => {
    expect(diffText(60)).toBe('+60')
    expect(diffText(-60)).toBe('-60')
    expect(diffText(0)).toBe('0')
    expect(diffText(null)).toBe('')
  })

  it('`pctText` 一位小数的百分比；空值回空串', () => {
    expect(pctText(0.25)).toBe('+25.0%')
    expect(pctText(-0.333)).toBe('-33.3%')
    expect(pctText(null)).toBe('')
  })

  it('`dirMark` 四个方向各一个字形；`unknown` **什么都不给**（空串，不是一个占位符）', () => {
    expect([dirMark('up'), dirMark('down'), dirMark('flat'), dirMark('unknown')]).toEqual(['▲', '▼', '—', ''])
  })
})

describe('没注文案时的源语言兜底', () => {
  it('`compareModel` 不传文案就用 `COMPARE_LABELS`（产物那条路一定传真的，这一份只是兜底）', () => {
    const m = compareModel(spec({ baseline: { kind: 'const', value: 240 } }), RESULT)
    expect(m.cols.map((c) => c.label)).toEqual(['', '本期', '对照', '差额', '差额率', ''])
    expect(COMPARE_LABELS).toEqual({ cur: '本期', base: '对照', diff: '差额', pct: '差额率', rate: '达成率', share: '占比' })
  })
})

describe('排序 + 只看前 N（§22.10 G2）', () => {
  /** 有一行缺对照那一侧：`diff` / `pct` 是 `null`（不是 0），空值沉底那一条靠它验。 */
  const HOLE: DatasetQueryResult = {
    ...RESULT,
    rows: [['华东', 300, 240], ['华南', 100, null], ['华北', 80, 80]],
  }
  /** 维度取值是空串的那一行——它的行标签就是空串（不分组时整张卡只有一行，也没标签列）。 */
  const BLANK: DatasetQueryResult = {
    ...RESULT,
    rows: [['华东', 300, 240], ['', 100, 240], ['华北', 80, 240]],
  }
  const labels = (m: { rows: { label: string }[] }) => m.rows.map((r) => r.label)

  it('`compareOf` 认 `sort` / `top`：`by` 五选一、`dir` 只认 `desc`、范围收进 1..上限', () => {
    expect(compareOf({ compare: { sort: { by: 'diff', dir: 'desc' } } }).sort).toEqual({ by: 'diff', dir: 'desc' })
    // 不写 `dir` = 升序；认不出的 `dir` 也落回升序（与 `kind` / `mode` 那两条同一个理由）
    expect(compareOf({ compare: { sort: { by: 'pct' } } }).sort).toEqual({ by: 'pct', dir: 'asc' })
    expect(compareOf({ compare: { sort: { by: 'pct', dir: 'DESC' as never } } }).sort).toEqual({ by: 'pct', dir: 'asc' })
  })

  it('认不出的 `by` 当「没配排序」：**整条 `sort` 都不进配置**（不悄悄按别的列排）', () => {
    // 与认不出的 `kind` 同一条：一个错字不该让整张卡炸掉，也不该排出作者没要的次序
    expect('sort' in compareOf({ compare: { sort: { by: 'delta' } as never } })).toBe(false)
    expect('sort' in compareOf({ compare: { sort: {} as never } })).toBe(false)
  })

  it('`top`：`0` / 负数 / `NaN` / 手写的字符串一律当**没配**（画 0 行是最坏的「看着像没数据」）', () => {
    for (const bad of [0, -3, NaN, Infinity, '3', null] as never[]) {
      expect('top' in compareOf({ compare: { top: bad } })).toBe(false)
    }
    // 小数截断、超上限收到上限（上限是导出面与面板共用的那一枚常量，不是随手写的数）
    expect(compareOf({ compare: { top: 2.7 } }).top).toBe(2)
    expect(compareOf({ compare: { top: 5000 } }).top).toBe(COMPARE_TOP_MAX)
  })

  it('不写这两样时**一个字节都不动**：行序就是取数结果本来的顺序，`ri` 就是行下标', () => {
    const m = measureOf()
    expect(labels(m)).toEqual(['华东', '华南', '华北'])
    expect(m.rows.map((r) => r.ri)).toEqual([0, 1, 2])
    // 排过序的那一份是**同一个模型**的另一种摆法：内容逐字段相同，只有次序与 `ri` 不同
    // （持平那一格的 `0` 不带 `+`，与 `diffText` 同一条）
    const sorted = compareModel(spec({ baseline: { kind: 'measure' }, sort: { by: 'diff', dir: 'desc' } }), RESULT, LABELS)
    expect(sorted.rows.map((r) => r.ri)).toEqual([0, 2, 1])
    expect(sorted.rows.map((r) => r.diffText)).toEqual(['+60', '0', '-50'])
    expect(new Set(sorted.rows.map((r) => r.label))).toEqual(new Set(labels(m)))
  })

  it('按差额排：降序从大到小、升序反过来；**空值一律沉底，`dir` 翻了也不跟着翻**', () => {
    // 空值排在最后是**两侧都不翻**：它既不是「最大」也不是「最小」，随 `dir` 换头的话
    // 「变化最大的几行」在最常见的降序里会被一行没有对照的行顶掉
    const desc = compareModel(spec({ baseline: { kind: 'measure' }, sort: { by: 'diff', dir: 'desc' } }), HOLE, LABELS)
    expect(labels(desc)).toEqual(['华东', '华北', '华南'])
    const asc = compareModel(spec({ baseline: { kind: 'measure' }, sort: { by: 'diff', dir: 'asc' } }), HOLE, LABELS)
    expect(labels(asc)).toEqual(['华北', '华东', '华南'])
    expect(asc.rows[2].diff).toBeNull()
  })

  it('标签按**码位序**排：不用 `localeCompare`（node 与浏览器默认地区不同，五面会排出五种顺序）', () => {
    // 东 U+4E1C < 北 U+5317 < 南 U+5357
    const asc = compareModel(spec({ baseline: { kind: 'measure' }, sort: { by: 'label' } }), RESULT, LABELS)
    expect(labels(asc)).toEqual(['华东', '华北', '华南'])
    const desc = compareModel(spec({ baseline: { kind: 'measure' }, sort: { by: 'label', dir: 'desc' } }), RESULT, LABELS)
    expect(labels(desc)).toEqual(['华南', '华北', '华东'])
    // 标签是空串的那一行**也沉底**（不分组时它是唯一一行，那是另一回事；分组时空标签就是没名字）
    const blank = compareModel(spec({ baseline: { kind: 'const', value: 240 }, sort: { by: 'label' } }), BLANK, LABELS)
    expect(labels(blank)).toEqual(['华东', '华北', ''])
  })

  it('排序只换次序：`ri` **跟着行走**（高亮命中与取值点靠它回原始行）', () => {
    const m = compareModel(spec({ baseline: { kind: 'measure' }, sort: { by: 'diff', dir: 'desc' } }), RESULT, LABELS)
    expect(m.rows.map((r) => [r.label, r.ri])).toEqual([['华东', 0], ['华北', 2], ['华南', 1]])
  })

  it('`top` 截断**画出来的**行；截断之后迷你条按留下来的那几行归一化', () => {
    // 按本期升序取第一行 = 最小的那一行（华北 80）。整张卡只有它一根条 ⇒ 它占满整条轨道；
    // 要是按截断前的三行（最大 300）定范围，这根条只剩 80/300，而屏幕上**没有第二根**可比
    const one = compareModel(spec({ baseline: { kind: 'measure' }, sort: { by: 'cur' }, top: 1 }), RESULT, LABELS)
    expect(labels(one)).toEqual(['华北'])
    expect(段(one.rows[0], 'cur')).toEqual({ role: 'cur', from: 0, to: 1 })
    expect(one.zero).toBe(0)
    // 不截断时同一行是 80/300（钉住「两种范围确实不是一回事」，否则上面那条断言证明不了什么）
    const all = compareModel(spec({ baseline: { kind: 'measure' }, sort: { by: 'cur' } }), RESULT, LABELS)
    expect(labels(all)).toEqual(['华北', '华南', '华东'])
    expect(段(all.rows[0], 'cur')).toEqual({ role: 'cur', from: 0, to: 80 / 300 })
  })

  it('只截断、不排序时按**本来的顺序**取前 N（作者只写 `top` 的那一半）', () => {
    const m = compareModel(spec({ baseline: { kind: 'measure' }, top: 2 }), RESULT, LABELS)
    expect(labels(m)).toEqual(['华东', '华南'])
    expect(m.rows.map((r) => r.ri)).toEqual([0, 1])
  })
})

describe('表尾合计行（§22.10 G3）', () => {
  /** 取数那一层多算的那一行（把分组维度清空再算一遍）：本期 480 = 300+100+80、对照 470。 */
  const TOTALS: CellValues = { ...RESULT, totals: [480, 470] }
  /** 与 `RESULT` 同一张卡，只是取数结果里多了表尾那一行。 */
  const withTotals = (
    compare: ReportComponent['compare'],
    result: CellValues = TOTALS,
    label?: string,
  ) => compareModel(spec(compare), result, LABELS, label ?? '合计')

  it('`compareOf` **只认字面 `true`**：`"yes"` / `1` / `false` 都当没配（与 `sort`/`top` 同一条）', () => {
    expect(compareOf({ compare: { totals: true } }).totals).toBe(true)
    for (const bad of ['yes', 1, false, null, {}] as never[]) {
      expect('totals' in compareOf({ compare: { totals: bad } })).toBe(false)
    }
  })

  it('开关 + 文案 + 取数回来那一行 + 有分组维度，四样齐了才画；缺一样整条 `footer` 不写', () => {
    expect(withTotals({ baseline: { kind: 'measure' }, totals: true }).footer?.label).toBe('合计')
    // 没开开关（`totals` 不写）
    expect(withTotals({ baseline: { kind: 'measure' } }).footer).toBeUndefined()
    // 没给文案：那一行唯一的字就是它，空着是一行没头没尾的数
    expect(compareModel(spec({ baseline: { kind: 'measure' }, totals: true }), TOTALS, LABELS).footer)
      .toBeUndefined()
    // 取数那边没回来那一行（没查 / 手工改过的产物）
    expect(withTotals({ baseline: { kind: 'measure' }, totals: true }, RESULT).footer).toBeUndefined()
    // 没有分组维度：这张卡本来就只有一行，表尾是重影（与 `totalsRow` 同一条判据）
    const noDim: CellValues = {
      ...RESULT,
      columns: RESULT.columns!.slice(1),
      rows: RESULT.rows!.map((r) => r.slice(1)),
      totals: [480, 470],
    }
    expect(withTotals({ baseline: { kind: 'measure' }, totals: true }, noDim).footer).toBeUndefined()
  })

  it('走的是**数据行同一个 `build`**：差额 / 差额率 / 方向 / 配色一处不差', () => {
    const f = withTotals({ baseline: { kind: 'measure' }, totals: true }).footer
    expect([f?.cur, f?.base, f?.diff, f?.pct]).toEqual([480, 470, 10, 10 / 470])
    expect([f?.curText, f?.baseText, f?.diffText, f?.pctText]).toEqual(['480', '470', '+10', '+2.1%'])
    expect([f?.dir, f?.tone]).toEqual(['up', 'good'])
    // 跌那一档换个说法：合计 400 vs 470 ⇒ 差额 -70、跌了、按 `up` 是 bad
    const down = withTotals({ baseline: { kind: 'measure' }, totals: true }, { ...RESULT, totals: [400, 470] }).footer
    expect([down?.diffText, down?.dir, down?.tone]).toEqual(['-70', 'down', 'bad'])
  })

  it('**按度量顺序取，不是按列下标**：维度在前的常态里本期是第 0 个度量（不是隔壁那一格）', () => {
    // 这张卡的列是 [区域, 营业额, 营业额 上年]，度量下标是 1 / 2；紧凑数组只有两格。
    // 拿列下标去取的话，本期会读到**对照**那个数（480 变成 470），差额跟着算成 -470
    const f = withTotals({ baseline: { kind: 'measure' }, totals: true }).footer
    expect(f?.cur).toBe(480)
    expect(f?.curText).toBe('480')
  })

  it('`ri` 是 `-1`：它不是取数结果里的任何一行（高亮命中与取值点都认不出它）', () => {
    const m = withTotals({ baseline: { kind: 'measure' }, totals: true })
    expect(m.footer?.ri).toBe(-1)
    expect(m.rows.map((r) => r.ri)).toEqual([0, 1, 2])
  })

  it('**它不在 `rows` 里**：行数、排序、前 N 都看不见它（它是「一行之和」，比名次没有意义）', () => {
    const plain = withTotals({ baseline: { kind: 'measure' }, totals: true })
    expect(plain.rows).toHaveLength(RESULT.rows!.length)
    const sorted = withTotals({ baseline: { kind: 'measure' }, totals: true, sort: { by: 'diff', dir: 'desc' }, top: 2 })
    expect(sorted.rows.map((r) => r.label)).toEqual(['华东', '华北'])
    expect(sorted.rows).toHaveLength(2)
    // 截到只剩一行时表尾照样在（它是另挂的一行，不是被截的那几行之一）
    expect(sorted.footer?.label).toBe('合计')
  })

  it('合计行**没有迷你条**：把一行之和的条长与单个分组比，读不出任何东西', () => {
    const f = withTotals({ baseline: { kind: 'measure' }, totals: true }).footer
    expect(f?.bar).toBeNull()
    // （数据行同一个档位下是有条的——否则上面那条断言证明不了什么）
    expect(withTotals({ baseline: { kind: 'measure' }, totals: true }).rows[0].bar).not.toBeNull()
  })

  it('`const` 对照：合计那一行的对照也是那个固定值，不受行影响', () => {
    const f = withTotals({ baseline: { kind: 'const', value: 500 }, totals: true }).footer
    expect([f?.cur, f?.base, f?.diff]).toEqual([480, 500, -20])
    expect(f?.tone).toBe('bad')
  })

  it('不写 `totalsLabel` 那条路（产物 runtime 只传三个实参）**一行都不多**', () => {
    // 那一段重算模型只为拿 `rows` 的 `ri`，合计行在 HTML 那一面已经画过了
    const m = compareModel(spec({ baseline: { kind: 'measure' }, totals: true }), TOTALS, LABELS)
    expect('footer' in m).toBe(false)
    expect(m.rows).toHaveLength(3)
  })
})

describe('条件格式：保留列键 + 三档的顺序（§22.10 G4）', () => {
  /** 与 `RESULT` 同一张卡，只多配了条件格式。行分别是华东（涨 +60）、华南（跌 −50）、
   *  华北（持平 0）——三种方向正好把 C4 那三档各走一遍。 */
  const withFormat = (format: unknown, extra: Partial<ReportComponent> = {}) =>
    compareModel(spec({ baseline: { kind: 'measure' } }, { format: format as ReportComponent['format'], ...extra }), RESULT, LABELS)

  it('只认四个保留列键：按**度量名**写的那条在这张卡上一条都不收（那是别的组件的规则）', () => {
    // 「营业额」是这张卡的输入列，不是它的输出列——对比卡的四个值列是现算的，没有列名可写
    expect(compareRulesOf({ format: [{ col: '营业额', kind: 'threshold', steps: [{ gte: 0, tone: 'good' }] }] }))
      .toEqual({})
  })

  it('只认 `threshold`：另外四档在这张卡上各自讲不通（色阶与数据条要一整列的分布）', () => {
    const rules = compareRulesOf({
      format: (['sign', 'scale', 'bar', 'icon'] as const).map((kind) => ({ col: 'diff', kind })),
    })
    expect(rules).toEqual({})
    // 四条一起写在文档里也**不报错**（`formatRules` 认得出这四个 kind，只是这张卡不收）
    const m = withFormat((['sign', 'scale', 'bar', 'icon'] as const).map((kind) => ({ col: 'diff', kind })))
    expect(m.rows.map((r) => r.tone)).toEqual(['good', 'bad', undefined])
  })

  it('认不出的东西整条丢掉，不把整张卡换样：`col` 不写 / 不在那四个里 / 压根不是对象', () => {
    const rules = compareRulesOf({
      format: [
        { kind: 'threshold', steps: [{ gte: 0, tone: 'good' }] }, // 没写 col
        { col: 'diff', kind: 'threshold', steps: [{ gte: 0, tone: 'good' }] },
        'nonsense',
        null,
      ] as never,
    })
    expect(Object.keys(rules)).toEqual(['diff'])
    expect(rules.diff).toHaveLength(1)
  })

  it('C4-①：规则命中就用规则的色，**压得住 `goodWhen`**（涨的那一行按规则是坏就是坏）', () => {
    const m = withFormat([{ col: 'diff', kind: 'threshold', steps: [{ gte: 50, tone: 'warn' }] }])
    // 华东 +60 命中 warn——不配规则时它按 `goodWhen` 是 good
    expect(m.rows[0].tone).toBe('warn')
    expect(measureOf().rows[0].tone).toBe('good')
    // 华南 −50 没命中（规则里没有 ≤0 的台阶），**又没有 `else`** ⇒ 回落 `goodWhen`：跌 = bad
    expect(m.rows[1].tone).toBe('bad')
    // 华北 持平原本来就不上色，规则也没命中 ⇒ 仍是「无色」
    expect(m.rows[2].tone).toBeUndefined()
  })

  it('C4-②：`else` 就是「一档都不中」那一格（与表格那一列同一条读法，见 `thresholdTone`）', () => {
    const m = withFormat([{ col: 'diff', kind: 'threshold', steps: [{ gte: 50, tone: 'warn' }], else: 'good' }])
    expect(m.rows.map((r) => r.tone)).toEqual(['warn', 'good', 'good'])
  })

  it('C4-③：没配规则 = 今天——流水线上那三档一个都不动，行上也**不长出 `tones` 这个键**', () => {
    const plain = measureOf()
    const m = withFormat(undefined)
    expect(m.rows.map((r) => r.tone)).toEqual(plain.rows.map((r) => r.tone))
    expect(m.rows.map((r) => r.tones)).toEqual([undefined, undefined, undefined])
    expect(m.rows.map((r) => r.tone)).toEqual(['good', 'bad', undefined])
  })

  it('规则出不了色（台阶空 / 认不出的 `else`）时：差额回落 `goodWhen`，另外三格真的不上色', () => {
    const m = withFormat([
      { col: 'diff', kind: 'threshold', steps: [], else: 'nonsense' },
      { col: 'cur', kind: 'threshold', steps: [] },
    ] as never)
    // 差额本来就有一档回落（涨跌），所以它照旧有颜色；`cur` 没有回落，也就一个色都不给
    expect(m.rows.map((r) => r.tone)).toEqual(['good', 'bad', undefined])
    expect(m.rows.map((r) => r.tones)).toEqual([undefined, undefined, undefined])
  })

  it('另外三格各上各的色，与差额那一格分开存：`tones` 里**没有 `diff`**', () => {
    const m = withFormat([
      { col: 'cur', kind: 'threshold', steps: [{ gte: 200, tone: 'good' }] },
      { col: 'base', kind: 'threshold', steps: [{ gte: 200, tone: 'warn' }] },
      { col: 'pct', kind: 'threshold', steps: [{ gte: 0.2, tone: 'bad' }] },
    ])
    // 华东 300 / 240 / +25.0% 三个都中；华南与华北一个都不中
    expect(m.rows[0].tones).toEqual({ cur: 'good', base: 'warn', pct: 'bad' })
    expect(m.rows[1].tones).toBeUndefined()
    expect(m.rows[2].tones).toBeUndefined()
    // 差额那一格不在这份表里：它走 `tone`（迷你条上那一段也读它，两个字色不能各说各的）
    expect(m.rows[0].tones).not.toHaveProperty('diff')
    expect(compareToneAt(m.rows[0], 'diff')).toBe(m.rows[0].tone)
  })

  it('`pct` 那一列的阈值是**比值**：写 0.05 命中 +25%，写 5 一格都不中', () => {
    expect(withFormat([{ col: 'pct', kind: 'threshold', steps: [{ gte: 0.05, tone: 'good' }] }]).rows[0].tones)
      .toEqual({ pct: 'good' })
    // 这半句是给写提示词/写 JSON 的人看的：两列单位不同（`diff` 是钱、`pct` 是比例）
    expect(withFormat([{ col: 'pct', kind: 'threshold', steps: [{ gte: 5, tone: 'good' }] }]).rows[0].tones)
      .toBeUndefined()
  })

  it('同一个键上两条规则：**后一条真命中的才覆盖**前一条（与 `tableStyles` 同一套叠法）', () => {
    const both = withFormat([
      { col: 'diff', kind: 'threshold', steps: [{ gte: 0, tone: 'good' }] },
      { col: 'diff', kind: 'threshold', steps: [{ gte: 0, tone: 'warn' }] },
    ])
    expect(both.rows[0].tone).toBe('warn')
    // 后一条一格都命中不了时，前一条的颜色**还在**（一条空规则不该把它抹掉）
    const layered = withFormat([
      { col: 'diff', kind: 'threshold', steps: [{ gte: 0, tone: 'good' }] },
      { col: 'diff', kind: 'threshold', steps: [{ gte: 999, tone: 'bad' }] },
    ])
    expect(layered.rows.map((r) => r.tone)).toEqual(['good', 'bad', 'good'])
  })

  it('表尾合计行吃的是同一套规则（它走的是数据行同一个 `build`）', () => {
    const m = compareModel(
      spec({ baseline: { kind: 'measure' }, totals: true }, { format: [{ col: 'diff', kind: 'threshold', steps: [{ gte: 0, tone: 'bad' }] }] }),
      { ...RESULT, totals: [480, 470] },
      LABELS,
      '合计',
    )
    // 合计 +10 命中 ≥0 ⇒ bad；同一张卡上华东 +60 也是 bad（两处一处口径）
    expect(m.footer?.tone).toBe('bad')
    expect(m.rows[0].tone).toBe('bad')
  })

  it('`compareToneAt` 是**唯一读数处**：值列之外的键（标签、迷你条）恒无色', () => {
    const m = withFormat([{ col: 'diff', kind: 'threshold', steps: [{ gte: 0, tone: 'good' }] }])
    expect(compareToneAt(m.rows[0], 'label')).toBeUndefined()
    expect(compareToneAt(m.rows[0], 'bar')).toBeUndefined()
    expect(compareToneAt(m.rows[1], 'diff')).toBe('bad')
  })

  it('`COMPARE_VALUE_KEYS` 是这四个键**唯一一处**定义：排序的 `by` 与规则的 `col` 认的是同一份', () => {
    expect(COMPARE_VALUE_KEYS).toEqual(['cur', 'base', 'diff', 'pct'])
    for (const k of COMPARE_VALUE_KEYS) {
      expect(compareOf({ compare: { sort: { by: k } } }).sort?.by).toBe(k)
      expect(Object.keys(compareRulesOf({ format: [{ col: k, kind: 'threshold', steps: [] }] }))).toEqual([k])
    }
  })
})

describe('协议形状', () => {
  it('`CompareSpec` 的四个显示开关一个不少（面板与渲染面都按这四个键写）', () => {
    const keys: (keyof CompareSpec['show'])[] = ['base', 'diff', 'pct', 'bar']
    const m = compareOf({})
    expect(Object.keys(m.show).sort()).toEqual([...keys].sort())
  })
})

/** 版面那五档（§22.10 S1–S3 + S5）。这一组钉的是**「数从哪儿来」**，不是画成什么样：
 *
 *  ① `compareBoxOf` 的 `body` + `cozy` **必须**等于表格那两支常量（`TABLE_HEAD_H` / `TABLE_ROW_H`）
 *  ——那正是「加这个字段之前」对比卡的行高。它要是松了，存量报表的行距会当场变，
 *  而屏幕上只是「看着密了一点」，没人会想到是版面这一层算错了。**这条是本组的锚**：三处
 *  （这里、长图、PPTX）读的是同一份数，所以「谁算错了」永远在这里先红。
 *  ② 归一化：认不出的取值一律退回缺省（文档能手工改、AI 也会写它，一个错字不该让整张卡换样）。
 *  ③ `compareStyleWrite` 是面板的写出口：**等于缺省的那几档一个都不写**，
 *     而「不写」与「写了缺省值」在文档里必须是同一份（往返一趟逐字相同）。 */
describe('对比卡版面五档（§22.10 S1–S3 + S5）', () => {
  const cmp = (style?: ReportCompareStyle) => ({ compare: style ? { style } : {} })

  it('缺省档 = 今天：`body` + `cozy` 出来的行高与表格那两支常量**逐数相同**', () => {
    const bx = compareBoxOf(compareStyleOf(cmp()))
    expect(bx.px).toBe(TABLE_BODY_PX)
    expect(bx.headH).toBe(TABLE_HEAD_H)
    expect(bx.rowH).toBe(TABLE_ROW_H)
    expect(bx.headX).toBe(TABLE_PADX)
    expect(bx.rowX).toBe(TABLE_PADX)
    expect(bx.headFont).toBe(TABLE_HEAD_FONT)
    expect(bx.bodyFont).toBe(TABLE_BODY_FONT)
  })

  it('四档字号各出自己的数，行高按**同一条式子**跟着走（与表格那条式子同一个）', () => {
    for (const [tier, px] of Object.entries(COMPARE_TIERS)) {
      const bx = compareBoxOf({ ...compareStyleOf(cmp()), tier: tier as ReportCompareTier })
      expect(bx.px, tier).toBe(px)
      const d = COMPARE_DENSITY.cozy
      expect(bx.headH, tier).toBe(Math.round(px * 1.57) + d.headY * 2 + 1)
      expect(bx.rowH, tier).toBe(Math.round(px * 1.57) + d.rowY * 2 + 1)
    }
  })

  it('三档行距只动内边距：字号不动，纵向内边距按表收', () => {
    const bx = { compact: compareBoxOf({ ...compareStyleOf(cmp()), density: 'compact' }), cozy: compareBoxOf(compareStyleOf(cmp())), loose: compareBoxOf({ ...compareStyleOf(cmp()), density: 'loose' }) }
    expect([bx.compact.px, bx.cozy.px, bx.loose.px]).toEqual([13, 13, 13])
    expect([bx.compact.headY, bx.cozy.headY, bx.loose.headY]).toEqual([4, 6, 8])
    expect([bx.compact.rowY, bx.cozy.rowY, bx.loose.rowY]).toEqual([3, 5, 8])
    // 三档的行高是**真的分了档**（不是只改了个内边距而总高被别处补回去）
    expect(bx.compact.rowH).toBeLessThan(bx.cozy.rowH)
    expect(bx.cozy.rowH).toBeLessThan(bx.loose.rowH)
  })

  it('认不出的取值一律退回缺省：`tier:"huge"` 的后果是「还是 13px」，不是整张卡换样', () => {
    const junk = compareStyleOf({ compare: { style: { tier: 'huge', density: 'dense', head: 'fancy', zebra: 'yes', bar: 'sparkline' } } } as never)
    expect(junk).toEqual({ tier: 'body', density: 'cozy', zebra: false, head: 'plain', bar: 'rail' })
    // 空串与纯空白**都不算标题**（画出来是一条空带子，看着像卡片坏了）
    expect(compareStyleOf(cmp({ title: '' })).title).toBeUndefined()
    expect(compareStyleOf(cmp({ title: '   ' })).title).toBeUndefined()
  })

  it('写回只写非缺省的那几档：全缺省 ⇒ 这个键整个不写（= 与新卡逐字相同）', () => {
    expect(compareStyleWrite(compareStyleOf(cmp()))).toBeUndefined()
    expect(compareStyleWrite(compareStyleOf(cmp({ zebra: false, head: 'plain', bar: 'rail' })))).toBeUndefined()
    expect(compareStyleWrite(compareStyleOf(cmp({ zebra: true })))).toEqual({ zebra: true })
    expect(compareStyleWrite(compareStyleOf(cmp({ bar: 'duo' })))).toEqual({ bar: 'duo' })
    expect(compareStyleWrite(compareStyleOf(cmp({ tier: 'title', density: 'compact', head: 'none', title: '各区域' }))))
      .toEqual({ tier: 'title', density: 'compact', head: 'none', title: '各区域' })
  })

  it('往返一趟逐字相同：面板改一格不会把别的档写成显式值（也不会丢）', () => {
    const style = compareStyleOf(cmp({ tier: 'subhead', zebra: true, bar: 'delta', title: '各区域销售对比' }))
    const back = compareStyleOf({ compare: { style: compareStyleWrite(style) } })
    expect(back).toEqual(style)
    expect(compareStyleWrite(back)).toEqual(compareStyleWrite(style))
  })

  it('两层色**一处定义**：屏幕那份是半透明 rgba，PPTX 那份是合成后的 6 位 hex', () => {
    const theme = reportTheme()
    const tint = compareTint(theme)
    expect(tint.zebra).toMatch(/^rgba\(/)
    expect(tint.head).toMatch(/^rgba\(/)
    // pptx 的 `_hex6` 只收 6 位 hex，收下 rgba 会当场抛错——所以这两支必须是 hex
    expect(tint.zebraSolid).toMatch(/^#[0-9a-f]{6}$/)
    expect(tint.headSolid).toMatch(/^#[0-9a-f]{6}$/)
    // 合成色 = 把同一个色按同一个 alpha 压在**卡片底**上（不是页面底：这两层垫在卡片上）
    expect(tint.zebraSolid).toBe(overTintHex(theme.page.text, theme.page.cardBg, 0.05))
    expect(tint.headSolid).toBe(overTintHex(theme.ec.palette[0], theme.page.cardBg, 0.1))
    // 深色主题上斑马纹取的是「字色那一路」= 比卡片底**亮**一档（浅色主题上是**暗**一档）。
    // 同一个 5% 两头自动对——这正是「取 text 而不是取主色」那条选的用处。
    const chan = (hex: string): number => Number.parseInt(hex.slice(1, 3), 16)
    const dark = compareTint(reportTheme('midnight'))
    expect(dark.zebraSolid).not.toBe(tint.zebraSolid)
    expect(chan(dark.zebraSolid)).toBeGreaterThan(chan(reportTheme('midnight').page.cardBg))
    expect(chan(tint.zebraSolid)).toBeLessThan(chan(theme.page.cardBg))
  })
})

describe('kpiBadge：指标卡上那枚涨跌徽标（T8）', () => {
  /** 指标卡的取数结果：**没有维度**、只有一行。对照那一列（`period` 那档由引擎多算）与本期
   *  **同名**——cube 插的那棵树照抄第一个指标的名字（见 `report_cube._grain_pass` 第 3b 步），
   *  所以这里也照那个形状摆一份。 */
  const KPI_RESULT: DatasetQueryResult = {
    ok: true,
    columns: [
      { name: '营业额', role: 'measure' },
      { name: '营业额', role: 'measure' },
    ],
    rows: [[300, 240]],
    rowCount: 1,
  }

  const kpi = (compare: ReportComponent['compare'], extra: Partial<ReportComponent> = {}): ReportComponent => ({
    id: 'k1',
    type: 'kpi',
    layout: { x: 0, y: 0, w: 3, h: 2 },
    data: { query: {} },
    compare,
    ...extra,
  })

  it('没配对照（`kind:none` 与整个键都不写）**一枚徽标都不出**', () => {
    expect(kpiBadge(kpi(undefined), KPI_RESULT)).toBeNull()
    expect(kpiBadge(kpi({ baseline: { kind: 'none' } }), KPI_RESULT)).toBeNull()
  })

  it('`const`：拿手填的目标比，徽标优先给**率**（率比差额先被看见）', () => {
    expect(kpiBadge(kpi({ baseline: { kind: 'const', value: 100 } }), KPI_RESULT))
      .toEqual({ dir: 'up', tone: 'good', text: '▲ +200.0%' })
  })

  it('对照是 0 时**没有率**（除零不给 ∞），退成差额', () => {
    expect(kpiBadge(kpi({ baseline: { kind: 'const', value: 0 } }), KPI_RESULT))
      .toEqual({ dir: 'up', tone: 'good', text: '▲ +300' })
  })

  it('`period` / `measure`：对照就是取数结果里的**第二个指标列**（与对比卡同一处判据）', () => {
    expect(kpiBadge(kpi({ baseline: { kind: 'period', mode: 'prev' } }), KPI_RESULT))
      .toEqual({ dir: 'up', tone: 'good', text: '▲ +25.0%' })
  })

  it('对照那一侧没数（窗没开 / 同期算不出来）时**什么都不挂**——不是挂一个 0%', () => {
    const noBase: DatasetQueryResult = {
      ok: true,
      columns: [{ name: '营业额', role: 'measure' }, { name: '营业额', role: 'measure' }],
      rows: [[300, null]],
      rowCount: 1,
    }
    expect(kpiBadge(kpi({ baseline: { kind: 'period', mode: 'prev' } }), noBase)).toBeNull()
    // 结果整个没回来（没源 / 查不出来）也一样
    expect(kpiBadge(kpi({ baseline: { kind: 'period', mode: 'prev' } }), undefined)).toBeNull()
  })

  it('持平出一枚 `— 0.0%`（**不上色**：0 既不正也不负），`goodWhen` 反过来只改配色', () => {
    const flat: DatasetQueryResult = { ...KPI_RESULT, rows: [[240, 240]] }
    expect(kpiBadge(kpi({ baseline: { kind: 'period', mode: 'prev' } }), flat))
      .toEqual({ dir: 'flat', text: '— 0.0%' })
    // 成本类的指标写 `down`：同一个数、同方向，配色与差额那一格反着来（与对比卡同一处判据）
    expect(kpiBadge(kpi({ baseline: { kind: 'const', value: 100 }, goodWhen: 'down' }), KPI_RESULT))
      .toEqual({ dir: 'up', tone: 'bad', text: '▲ +200.0%' })
  })

  it('徽标那串字走的是**本期那条数字格式**（率不跟格式走，见 `pctText`）', () => {
    const b = kpiBadge(kpi({ baseline: { kind: 'const', value: 100 } }, {
      numberFormats: [{ unit: '万', decimals: 1 }],
    }), KPI_RESULT)
    expect(b?.text).toBe('▲ +200.0%')
    // 对照为 0 的那条退成差额时才看得见格式
    const d = kpiBadge(kpi({ baseline: { kind: 'const', value: 0 } }, {
      numberFormats: [{ unit: '万', decimals: 1 }],
    }), KPI_RESULT)
    expect(d?.text).toBe('▲ +300.0万')
  })
})

describe('kpiProgress：达成率那一行（§22.9 G3）', () => {
  /** 与上面那条同形：指标卡的结果**没有维度、只有一行**，第二列是引擎为对照多算的那一列
   *  （这一档用不上它，摆着是为了与真结果同形）。 */
  const KPI_RESULT: DatasetQueryResult = {
    ok: true,
    columns: [
      { name: '营业额', role: 'measure' },
      { name: '营业额', role: 'measure' },
    ],
    rows: [[300, 240]],
    rowCount: 1,
  }
  const 本期 = (v: number | null): DatasetQueryResult => ({ ...KPI_RESULT, rows: [[v, 240]] })

  const kpi = (compare: ReportComponent['compare'], extra: Partial<ReportComponent> = {}): ReportComponent => ({
    id: 'k1',
    type: 'kpi',
    layout: { x: 0, y: 0, w: 3, h: 2 },
    data: { query: {} },
    compare,
    ...extra,
  })

  it('`const` 目标：达成率 = 本期 / 目标，读数与条长都由这一处给', () => {
    expect(kpiProgress(kpi({ baseline: { kind: 'const', value: 100 } }), KPI_RESULT, LABELS))
      .toEqual({ ratio: 3, text: '达成率 300.0%', tone: 'good' })
  })

  it('**读数不 clamp**：超额的 128% 照实印（各面画条时自己夹 `ratio`）', () => {
    expect(kpiProgress(kpi({ baseline: { kind: 'const', value: 100 } }), 本期(128), LABELS))
      .toEqual({ ratio: 1.28, text: '达成率 128.0%', tone: 'good' })
    // 没达成的照样给比值（0.8 不是 0）：配色交给 `tone` 说，别在字上再编码一次
    expect(kpiProgress(kpi({ baseline: { kind: 'const', value: 100 } }), 本期(80), LABELS))
      .toEqual({ ratio: 0.8, text: '达成率 80.0%', tone: 'bad' })
  })

  it('**分母必须 > 0**：目标 0 与负目标都**整行不画**（`t = 0` 无意义、`t < 0` 会让方向翻过来）', () => {
    for (const t of [0, -100]) {
      expect(kpiProgress(kpi({ baseline: { kind: 'const', value: t } }), KPI_RESULT, LABELS), `目标 ${t}`)
        .toBeNull()
    }
  })

  it('`goodWhen: down`（成本类）时**分母是本期**：目标 100 花了 80 ⇒ 125%（花得少 = 超额达成）', () => {
    expect(kpiProgress(kpi({ baseline: { kind: 'const', value: 100 }, goodWhen: 'down' }), 本期(80), LABELS))
      .toEqual({ ratio: 1.25, text: '达成率 125.0%', tone: 'good' })
    // 花超了：分母（本期）还是正数，比出来 < 1 ⇒ 没达成
    expect(kpiProgress(kpi({ baseline: { kind: 'const', value: 100 }, goodWhen: 'down' }), 本期(200), LABELS))
      .toEqual({ ratio: 0.5, text: '达成率 50.0%', tone: 'bad' })
  })

  it('`down` 档下**本期 ≤ 0 也整行不画**（那时分母没了，比出来的是一个方向反的数）', () => {
    expect(kpiProgress(kpi({ baseline: { kind: 'const', value: 100 }, goodWhen: 'down' }), 本期(0), LABELS))
      .toBeNull()
    expect(kpiProgress(kpi({ baseline: { kind: 'const', value: 100 }, goodWhen: 'down' }), 本期(-5), LABELS))
      .toBeNull()
  })

  it('**只有手填的固定目标才有「达成」**：`none` / `period` / `measure` 三档一律整行不画', () => {
    // 动态对照比的是「跟上期比怎么样」，不是「有没有做到那个数」——两件事，别混成一个读数
    for (const baseline of [
      { kind: 'none' } as const,
      { kind: 'period', mode: 'prev' } as const,
      { kind: 'measure' } as const,
    ]) {
      expect(kpiProgress(kpi({ baseline }), KPI_RESULT, LABELS), baseline.kind).toBeNull()
    }
    // 整个 `compare` 键都不写也一样
    expect(kpiProgress(kpi(undefined), KPI_RESULT, LABELS)).toBeNull()
  })

  it('本期不是有限数（空集 / 非数）⇒ 整行不画，不印一个 `NaN%`', () => {
    for (const v of [null, NaN, Infinity]) {
      expect(kpiProgress(kpi({ baseline: { kind: 'const', value: 100 } }), 本期(v), LABELS), String(v))
        .toBeNull()
    }
    expect(kpiProgress(kpi({ baseline: { kind: 'const', value: 100 } }), undefined, LABELS)).toBeNull()
  })

  it('目标那一侧也得是有限数（手改的文档里写了 `null` 时不画）', () => {
    const bad = { baseline: { kind: 'const', value: null } } as unknown as ReportComponent['compare']
    expect(kpiProgress(kpi(bad), KPI_RESULT, LABELS)).toBeNull()
  })

  it('那句文案走**注进来的**那一条（`CompareLabels.rate`）——四个导出面与产物重画都拿得到它', () => {
    const r = kpiProgress(kpi({ baseline: { kind: 'const', value: 100 } }), KPI_RESULT,
      { ...LABELS, rate: '达成度', share: '占比' })
    expect(r?.text).toBe('达成度 300.0%')
    // 不带 `+`：加号是「涨跌」的意思，达成率没有涨跌（与 `pctText` 的分工就在这一个字符上）
    expect(r?.text).not.toContain('+')
    // 不传文案时退回源语言兜底（与 `compareModel` 同一条）
    expect(kpiProgress(kpi({ baseline: { kind: 'const', value: 100 } }), KPI_RESULT)?.text)
      .toBe('达成率 300.0%')
  })
})

describe('kpiShare：占比那一行（§22.9 G4）', () => {
  /** 指标卡的结果是**一个分组维度都不留**的那一行；分母另放一处（`share`），与 `totals` 同形
   *  —— 按度量顺序、只有度量列。两者分开放是这套协议的老规矩：行是行、合计是合计。 */
  const withShare = (cur: number | null, total: number | null): DatasetQueryResult => ({
    ok: true,
    columns: [{ name: '营业额', role: 'measure' }],
    rows: [[cur]],
    rowCount: 1,
    share: [total],
  } as DatasetQueryResult)

  it('占比 = 这一个数 ÷ 同一筛选范围下的全量；读数与比值都由这一处给', () => {
    expect(kpiShare(withShare(300, 1200), LABELS)).toEqual({ ratio: 0.25, text: '占比 25.0%' })
  })

  it('比值**不 clamp**：非可加度量（平均 / 去重数）的分母不是各份之和，比值本来就可能 > 1', () => {
    // 这一层不判语义——各面要拿它画条的话，条长自己夹到轨道里；读数照印，
    // 别在这里悄悄改成 100%（那是编数）
    expect(kpiShare(withShare(150, 100), LABELS)?.ratio).toBe(1.5)
    expect(kpiShare(withShare(150, 100), LABELS)?.text).toBe('占比 150.0%')
  })

  it('**分母必须是有限正数**：0 与负数都整行不画（除零出 `∞`；负的全量下这句话本就不成立）', () => {
    expect(kpiShare(withShare(300, 0), LABELS)).toBeNull()
    expect(kpiShare(withShare(300, -1200), LABELS)).toBeNull()
  })

  it('**没有全量就不画**：这条查询没要分母（`share` 那一格不在）时是空，不是「100%」', () => {
    // 「没算出来」与「算出来是 0」是两件事：前者是这一行不画，后者见上一条
    const noShare: DatasetQueryResult = {
      ok: true,
      columns: [{ name: '营业额', role: 'measure' }],
      rows: [[300]],
      rowCount: 1,
    }
    expect(kpiShare(noShare, LABELS)).toBeNull()
    expect(kpiShare(undefined, LABELS)).toBeNull()
  })

  it('本期不是有限数（空集 / 非数）⇒ 整行不画，不印一个 `NaN%`', () => {
    for (const v of [null, NaN, Infinity]) {
      expect(kpiShare(withShare(v, 1200), LABELS), String(v)).toBeNull()
    }
    for (const t of [null, NaN, Infinity]) {
      expect(kpiShare(withShare(300, t), LABELS), String(t)).toBeNull()
    }
  })

  it('**没有指标列就没有占比**（与 `kpiProgress` 同一条：读数说的就是那一个指标）', () => {
    const noMeasure: DatasetQueryResult = {
      ok: true,
      columns: [{ name: '区域', role: 'dimension' }],
      rows: [['华东']],
      rowCount: 1,
      share: [1200],
    } as DatasetQueryResult
    expect(kpiShare(noMeasure, LABELS)).toBeNull()
  })

  it('那句文案走**注进来的**那一条（`CompareLabels.share`），不传时退回源语言兜底', () => {
    expect(kpiShare(withShare(300, 1200), { ...LABELS, share: '占总计' })?.text).toBe('占总计 25.0%')
    expect(kpiShare(withShare(300, 1200))?.text).toBe('占比 25.0%')
  })

  it('**一位小数的百分比**：与达成率同一个读法，不是整数、也不带单位', () => {
    // 与差额率（`pctText`）不同：这里**不补 `+`**——占比没有涨跌
    const r = kpiShare(withShare(1, 3), LABELS)
    expect(r?.text).toBe('占比 33.3%')
    expect(r?.text).not.toContain('+')
  })
})
