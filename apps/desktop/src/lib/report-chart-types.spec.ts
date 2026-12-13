/** 图型名单的跨语言镜像。
 *
 *  同一份名单有两处落点，各自服务一面：
 *   - client 的 `report-chart-types.ts` —— 左栏磁贴、右栏下拉、界面上那句「还差几列」
 *   - sidecar 的 `report_schema.CHART_NEEDS` —— 落盘时把关（不合规就存不进去）
 *
 *  两边**没有共用代码**（一个是 TS、一个是 Python，中间隔着 HTTP），所以只能靠这份测试钉住。
 *  漏钉的后果很具体：界面上给得出的图型不在落盘名单里，用户点一下就是 `BAD_CHART_TYPE`；
 *  或者界面提示「要 2 个度量」而落盘要 3 个，用户照着提示改完还是存不进去
 *  —— 这种「按提示改了却更糟」比不给提示更难查。
 *
 *  **第二份镜像的是样式旋钮的适用性**（`CHART_STYLE_APPLIES` ↔ `report_schema.CHART_STYLE_APPLIES`）。
 *  那份漂了的症状同上：右栏不给某个开关、保存时却被判 `CHART_STYLE_UNUSED`，用户既改不了也看不懂。
 *
 *  **第三份镜像的是「哪些图型印得出单位」**（`CHART_UNIT_TYPES` ↔ `report_schema.CHART_UNIT_TYPES`）。
 *  它从样式旋钮里搬出来单列，是因为 `unit` 已经不是旋钮了（归 `numberFormats[]`，见 `report-migrate.ts`），
 *  但两边仍需要同一份名单决定「unit 落不落得下去」。
 *
 *  与 `report-theme.spec.ts` 钉 `report_schema.THEMES` 是同一个手法：读 `.py` 源文件、
 *  从中抽名字。**不 import**（跨语言 import 不了），也**不把名单抄成第二份字面量**
 *  （抄一份的话，改了一边测试仍然全绿，那正是要防的事）。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CHART_FAMILIES,
  CHART_FAMILY_ORDER,
  CHART_LEGEND_POSITIONS,
  CHART_NEEDS,
  CHART_REF_LINE_KINDS,
  CHART_STYLE_APPLIES,
  CHART_STYLE_KNOBS,
  CHART_TYPES,
  CHART_UNIT_TYPES,
  COMPONENT_TILES,
  chartNeedsText,
  chartStyleKnobs,
  pruneChartStyle,
} from './report-chart-types'
import type { ReportChartStyle, ReportChartType } from './office-client'

/** sidecar 那份源文件。从**本文件**起算，不从 cwd：换谁跑（包内、还是仓库根一次性跑全部）都指得到 */
function pySource(): string {
  return readFileSync(
    new URL('../../src-tauri/resources/office-service/office_service/report_schema.py', import.meta.url),
    'utf8',
  )
}

/** sidecar 那份名单：`CHART_NEEDS = { "bar": {}, "scatter": {"measures": 2}, … }`
 *
 *  按行抽（每个图型一行），所以**顺序也一起抽到了**——那份 dict 的插入序就是 client 左栏的
 *  磁贴顺序，两边顺序不同会让同一份名单在界面上是另一个排列（不影响对错，但看着像两份东西）。 */
function pyNeeds(src: string): { order: string[]; needs: Record<string, Record<string, number>> } {
  const at = src.indexOf('CHART_NEEDS = {')
  expect(at, 'report_schema.py 里找不到 CHART_NEEDS').toBeGreaterThan(0)
  const body = src.slice(src.indexOf('{', at) + 1, src.indexOf('\n}', at))
  const order: string[] = []
  const needs: Record<string, Record<string, number>> = {}
  for (const line of body.split('\n')) {
    const m = /^\s*"([a-z_]+)":\s*\{([^}]*)\}/.exec(line)
    if (!m) continue
    order.push(m[1])
    // 键在 Python 源码里是带引号的（`"measures": 2`），那个收尾引号必须吃掉
    needs[m[1]] = Object.fromEntries([...m[2].matchAll(/(\w+)"?\s*:\s*(\d+)/g)].map((k) => [k[1], Number(k[2])]))
  }
  // 抽空或抽漏了就是文件格式变了（那时下面的断言会「通过」，因为两边都空）——当场拦下
  expect(order.length, 'CHART_NEEDS 一行都没抽到（格式变了？）').toBeGreaterThan(10)
  // 单看上面那条不够：**键名抽不到**时每个图型都解析成 `{}`，而 `{}` 正是绝大多数图型的
  // 合法需求（缺省就是 1/1），于是整张表看起来「两边一致」。所以再数一遍需求条数。
  // 只在**这个块内**数：整份文件里别处也有 `"dims"`（`_chart_needs_issue` 读的就是它们）
  const declared = (body.match(/"(measures|exact_measures|dims)"/g) ?? []).length
  const parsed = Object.values(needs).reduce((n, o) => n + Object.keys(o).length, 0)
  expect(parsed, `源码里声明了 ${declared} 条需求，只抽到 ${parsed} 条（值的那条正则漏了？）`).toBe(declared)
  return { order, needs }
}

/** sidecar 那份样式适用性：`CHART_STYLE_APPLIES = { "smooth": ("line", …), "numbers": (
 *  "bar", … ), … }` —— 值是元组，长的会折成多行，所以逐个旋钮抓到配对的 `)` 为止。 */
function pyStyleApplies(src: string): Record<string, string[]> {
  const at = src.indexOf('CHART_STYLE_APPLIES = {')
  expect(at, 'report_schema.py 里找不到 CHART_STYLE_APPLIES').toBeGreaterThan(0)
  const body = src.slice(src.indexOf('{', at) + 1, src.indexOf('\n}', at))
  const out: Record<string, string[]> = {}
  for (const m of body.matchAll(/"(\w+)":\s*\(([\s\S]*?)\)/g)) {
    out[m[1]] = [...m[2].matchAll(/"([a-z_]+)"/g)].map((n) => n[1])
  }
  // 抽空了下面的断言会两边都空而「通过」，所以当场拦一道
  expect(Object.keys(out).length, 'CHART_STYLE_APPLIES 一个旋钮都没抽到（格式变了？）').toBe(CHART_STYLE_KNOBS.length)
  for (const [knob, types] of Object.entries(out)) expect(types.length, `旋钮 ${knob} 的名单是空的`).toBeGreaterThan(0)
  return out
}

const SRC = pySource()
const PY = pyNeeds(SRC)
const PY_STYLE = pyStyleApplies(SRC)

/** sidecar 里那些一行写完的字符串集合：`LEGEND_POSITIONS = {"auto", "none", …}`。
 *  **按名字抓那一行**再抽引号里的值，不靠下标——文件里这种常量会越加越多。 */
function pyStrSet(src: string, name: string): Set<string> {
  const line = new RegExp(`^${name} = \\{([^}]*)\\}`, 'm').exec(src)
  expect(line, `report_schema.py 里找不到 ${name}`).toBeTruthy()
  const vals = [...line![1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1])
  expect(vals.length, `${name} 一个值都没抽到（格式变了？）`).toBeGreaterThan(0)
  return new Set(vals)
}

/** sidecar 里那个**多行**的图型元组：`CHART_UNIT_TYPES = (\n "bar", "h_bar", …\n)`。
 *  与 `pyStrSet` 分开写是因为两处形状不同：那个是一行的集合，这个是折了行的元组。 */
function pyTuple(src: string, name: string): string[] {
  const at = src.indexOf(`${name} = (`)
  expect(at, `report_schema.py 里找不到 ${name}`).toBeGreaterThan(0)
  const body = src.slice(src.indexOf('(', at) + 1, src.indexOf('\n)', at))
  const vals = [...body.matchAll(/"([a-z_]+)"/g)].map((m) => m[1])
  expect(vals.length, `${name} 一个值都没抽到（格式变了？）`).toBeGreaterThan(0)
  return vals
}

describe('图型名单：client 与 sidecar 逐项一致', () => {
  it('名字集合与顺序都一样', () => {
    expect(PY.order).toEqual(CHART_TYPES)
  })

  it('每一档需求（维度 / 恰好度量 / 至少度量）都一样', () => {
    for (const type of CHART_TYPES) {
      const mine = CHART_NEEDS[type]
      expect(PY.needs[type], `sidecar 少一个图型：${type}`).toBeTruthy()
      expect(
        {
          measures: mine.measures ?? 1,
          exact_measures: mine.exactMeasures ?? 1,
          dims: mine.dims ?? 1,
        },
        `${type} 的需求两边对不上`,
      ).toEqual({
        measures: PY.needs[type].measures ?? 1,
        exact_measures: PY.needs[type].exact_measures ?? 1,
        dims: PY.needs[type].dims ?? 1,
      })
    }
  })

  it('sidecar 里没有 client 不认识的图型（反向也要对得上）', () => {
    expect(Object.keys(PY.needs).sort()).toEqual([...CHART_TYPES].sort())
  })
})

describe('样式旋钮的适用性：client 与 sidecar 逐项一致', () => {
  it('旋钮名单一样，每个旋钮能用的图型也一样（连顺序）', () => {
    expect(Object.keys(PY_STYLE).sort()).toEqual([...CHART_STYLE_KNOBS].sort())
    for (const knob of CHART_STYLE_KNOBS) {
      expect(PY_STYLE[knob], `${knob} 两边能用的图型对不上`).toEqual(CHART_STYLE_APPLIES[knob])
    }
  })

  it('两边名单里的名字都得是真图型（拼错一个 = 那个旋钮在那型上静默失效）', () => {
    const known = new Set<string>(CHART_TYPES)
    for (const [knob, types] of Object.entries(CHART_STYLE_APPLIES)) {
      for (const t of types) expect(known.has(t), `client 的 ${knob} 里有个不存在的图型：${t}`).toBe(true)
    }
    for (const [knob, types] of Object.entries(PY_STYLE)) {
      for (const t of types) expect(known.has(t), `sidecar 的 ${knob} 里有个不存在的图型：${t}`).toBe(true)
    }
  })

  it('每个旋钮至少对一种图型有效（空名单 = 右栏永远不显示这个开关）', () => {
    for (const knob of CHART_STYLE_KNOBS) {
      expect(CHART_STYLE_APPLIES[knob].length, `旋钮 ${knob} 谁都用不上`).toBeGreaterThan(0)
    }
  })

  it('chartStyleKnobs 是那张表的反查，不是第二份名单', () => {
    for (const type of CHART_TYPES) {
      const implied = CHART_STYLE_KNOBS.filter((k) => CHART_STYLE_APPLIES[k].includes(type))
      expect([...chartStyleKnobs(type)].sort(), `${type} 的反查与表对不上`).toEqual(implied.sort())
    }
  })

  it('图例位置与参考线形态的取值集合两边一致（面板给得出、落盘却拒是最难查的一类错）', () => {
    // 两边写法不同：client 是**有序数组**（顺序就是右栏那排按钮的顺序），sidecar 是 set（校验用）。
    // 所以只比集合。参考线那一档要拿掉 `none` —— 它是**只有界面才有**的那一档，
    // 协议里对应「不写 refLine」（见常量上的注释）
    expect(new Set(CHART_LEGEND_POSITIONS)).toEqual(pyStrSet(SRC, 'LEGEND_POSITIONS'))
    expect(new Set(CHART_REF_LINE_KINDS.filter((k) => k !== 'none'))).toEqual(pyStrSet(SRC, 'REFLINE_KINDS'))
  })
})

describe('单位名单：client 与 sidecar 逐项一致', () => {
  it('印得出单位的图型两边一样（`numberFormats[].unit` 的准入名单）', () => {
    // 这份名单是**第二处白名单**的闸门：unit 只在这些图型上落得下去（轴名 / 系列标签 / 表头后缀），
    // 别的图型上写了就是 `NUMBER_FORMAT_ON_CHART`。而面板靠同一份名单决定「数字格式那一栏显不显示」
    // ——两边漂了就是「面板给得出、保存却拒」，或者反过来「拒得掉却一直在面板上摆着」。
    expect(pyTuple(SRC, 'CHART_UNIT_TYPES')).toEqual(CHART_UNIT_TYPES)
  })

  it('名单里的名字都是真图型、不重样、也不是全部图型（是全部就等于没闸）', () => {
    const known = new Set<string>(CHART_TYPES)
    for (const t of CHART_UNIT_TYPES) expect(known.has(t), `CHART_UNIT_TYPES 里有个不存在的图型：${t}`).toBe(true)
    expect(new Set(CHART_UNIT_TYPES).size, 'CHART_UNIT_TYPES 里有重样的').toBe(CHART_UNIT_TYPES.length)
    expect(CHART_UNIT_TYPES.length, '一个图型都不给单位？').toBeGreaterThan(10)
    expect(CHART_UNIT_TYPES.length, '全都给单位？那这道闸等于没有').toBeLessThan(CHART_TYPES.length)
  })
})

describe('pruneChartStyle：切图型时摘掉用不上的旋钮', () => {
  /** 一次写满六个键（不看适用性，专挑 prune 下手）。**单位不在这里**：它归 `numberFormats[]`，
   *  切图型时由面板按 `CHART_UNIT_TYPES` 整段摘掉，不是 pruneChartStyle 的活。 */
  const ALL: ReportChartStyle = {
    smooth: false,
    numbers: true,
    legend: 'none',
    legendAlign: 'right',
    radius: 6,
    zoom: true,
    refLine: { kind: 'avg' },
  }

  it('该留的一个都不许丢（漏写一条 if 就在这里红，而不是等用户丢设置）', () => {
    for (const type of CHART_TYPES) {
      const on = chartStyleKnobs(type)
      const kept = pruneChartStyle(ALL, type) ?? {}
      expect(Object.keys(kept).sort(), `${type} 摘多了或摘少了`).toEqual([...on].sort())
    }
  })

  it('留下的值原样不动（不是重置成默认）', () => {
    // 折线只摘掉「圆角」这一条（它是柱族专有的）
    expect(pruneChartStyle(ALL, 'line')).toEqual({
      smooth: false,
      numbers: true,
      legend: 'none',
      legendAlign: 'right',
      zoom: true,
      refLine: { kind: 'avg' },
    })
    expect(pruneChartStyle(ALL, 'pie')).toEqual({ numbers: true, legend: 'none', legendAlign: 'right' })
    // 平行坐标一个旋钮都不收 → 摘成 undefined，不是空对象
    expect(pruneChartStyle(ALL, 'parallel')).toBeUndefined()
  })

  it('本来就没写 / 本来就空 → undefined（空对象在文件里与「没配过」长得不一样）', () => {
    expect(pruneChartStyle(undefined, 'bar')).toBeUndefined()
    expect(pruneChartStyle({}, 'bar')).toBeUndefined()
  })

  it('不该摘的不摘：同一型上的键一个不差地穿过去', () => {
    const style: ReportChartStyle = { radius: 0, numbers: false }
    expect(pruneChartStyle(style, 'bar')).toEqual(style)
  })
})

describe('图型名单：client 自己的一致性', () => {
  it('每个图型正好属于一个族，族名都在展示顺序里', () => {
    const seen = CHART_FAMILIES.flatMap((f) => f.types)
    expect(seen.sort()).toEqual([...CHART_TYPES].sort())
    expect(CHART_FAMILIES.map((f) => f.key)).toEqual(CHART_FAMILY_ORDER)
    // 没有空族：空的那一段在左栏是一块只有小标题的空白
    for (const f of CHART_FAMILIES) expect(f.types.length, `族 ${f.key} 是空的`).toBeGreaterThan(0)
  })

  it('组件磁贴里没有 chart —— 它已经摊成那 39 块磁贴了', () => {
    // 「一个入口一个编辑器」：再来一颗通用的「图表」按钮就是同一件事的第二个入口，
    // 点下去只会得到一张默认柱状图，用户还得再去右栏找他要的那种
    expect(COMPONENT_TILES as readonly string[]).not.toContain('chart')
  })
})

describe('「显示折线」那一颗：不再按指标数灰掉', () => {
  it('面板源码里没有 `disabled={rows.length < 2}`（用户 2026-10-17：「不能有这个限制」）', () => {
    const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')
    expect(panel).not.toContain('disabled={rows.length < 2}')
  })
})

describe('chartNeedsText：够不够的判据与 sidecar 同序', () => {
  const need = (type: ReportChartType) => CHART_NEEDS[type]

  it('够了就是 null', () => {
    expect(chartNeedsText('bar', 1, 1)).toBeNull()
    // 🔴 组合型一个指标就够（2026-10-17 用户：「一个指标照样可以绘制曲线」，照参考报表）：
    // 渲染侧那时把它画成折线，所以「线 = 第 2 条系列」不再是前提。
    for (const t of ['combo', 'h_combo', 'stack_combo', 'h_stack_combo', 'percent_combo', 'h_percent_combo', 'pictorial_combo'] as const) {
      expect(chartNeedsText(t, 1, 1), t).toBeNull()
    }
    expect(chartNeedsText('candlestick', 1, 4)).toBeNull()
    expect(chartNeedsText('boxplot', 1, 5)).toBeNull()
    expect(chartNeedsText('heatmap', 2, 1)).toBeNull()
  })

  it('维度不够时先报维度（哪怕度量也不够，也只说第一件要改的事）', () => {
    // 判序与 sidecar 的 `_chart_needs_issue` 必须一致，否则界面上提示的与保存时被拒的
    // 不是同一条，用户会以为改了没用
    expect(chartNeedsText('sankey', 1, 1)).toEqual({ key: 'dims', n: 2 })
  })

  it('恰好几列时多给也报（按位读的图型多一列是把语义读错位）', () => {
    expect(chartNeedsText('candlestick', 1, 3)).toEqual({ key: 'exact', n: 4 })
    expect(chartNeedsText('candlestick', 1, 5)).toEqual({ key: 'exact', n: 4 })
    expect(chartNeedsText('boxplot', 1, 6)).toEqual({ key: 'exact', n: 5 })
  })

  it('至少要几列时多给没关系', () => {
    expect(chartNeedsText('scatter', 1, 3)).toBeNull()
    expect(chartNeedsText('scatter', 1, 1)).toEqual({ key: 'measures', n: 2 })
    expect(chartNeedsText('radar', 1, 2)).toEqual({ key: 'measures', n: 3 })
  })

  it('没写 needs 的图型只要一列就够（缺省是 1/1）', () => {
    for (const type of CHART_TYPES) {
      const n = need(type)
      if (n.measures || n.exactMeasures || n.dims) continue
      expect(chartNeedsText(type, 1, 1), `${type} 缺省档却被判不够`).toBeNull()
    }
  })
})
