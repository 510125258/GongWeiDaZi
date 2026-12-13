/** 下钻的重写规则（`docs/REPORT-DRILLDOWN-PLAN.md` §3）。
 *
 *  这一份测的是**唯一一处实现**：cube 那条路（`{depth, values}`）与 DuckDB 那条路
 *  （`drillRewrite` 改写整份 spec）都从这里推导「现在走到哪一层、这一层叫什么」。
 *  规则写歪了不会崩，只会让「点一下之后画的不是那一格」——所以逐条钉在算出来的形状上。
 *
 *  另有一组是**跨语言同值**：`MAX_DRILL_LEVELS` / `DRILL_TYPES` / 过滤预算里的 `MAX_FILTERS`
 *  以及抽屉步的成员数预算（`MAX_DRAWER_MEMBERS`）
 *  在 sidecar 里各有一份（那边是闸，这边是界面与产物）。读 `.py` 源文件抽出来比，
 *  手法与 `report-chart-types.spec.ts` 钉 `CHART_NEEDS` 一致——**不抄成第二份字面量**：
 *  抄一份的话，改了一边测试仍然全绿，那正是要防的事。 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  DRILL_HOWS,
  DRILL_TYPES,
  MAX_DRAWER_MEMBERS,
  MAX_DRILL_LEVELS,
  STEP_ACTS,
  actAt,
  drillAxisName,
  drillBoxKind,
  drillCanDrill,
  drillDateChain,
  drillDimsFloor,
  drillFilterCount,
  drillHowAt,
  drillIsBoxHow,
  drillLevelsOf,
  drillLevelsOfSteps,
  drillMatchDepth,
  drillInPlaceDepth,
  drillMaxDepth,
  drillPathOf,
  drillPush,
  drillRewrite,
  drillStampChains,
  drillStepAt,
  drillStepOf,
  drillStepsForLevels,
  drillSyncPrefix,
  drillTailLive,
  drillTruncate,
  drillTitlesOf,
  isTailStep,
  normalizeDrill,
  reportViews,
  viewPages,
  viewUsers,
  visiblePages,
  jumpAt,
  type DrillState,
  type DrillStep,
} from './report-drill'
import { MAX_REPORT_FILTERS } from './report-filters'
import type { DatasetQuerySpec, DrillHow, ReportComponent, ReportDoc, ReportDrill, DrillStepSpec } from './office-client'

function comp(over: Partial<ReportComponent> = {}): ReportComponent {
  return { id: 'c_1', type: 'chart', layout: { x: 0, y: 0, w: 6, h: 6 }, ...over }
}

/** 一条阶梯（维度名数组）→ **步骤表**（真源形状，全 `原位`：缺省不写 `how`）。
 *  与 `drillStepsForLevels(undefined, levels)` 同一件事，写在这里是为了让断言读得出来。 */
const stepsOf = (...levels: string[]) => levels.slice(0, -1).map((from, i) => ({ from, to: levels[i + 1] }))

/** 一台上带阶梯的图：轴上一维（地区），阶梯 `地区 › 城市 › 门店`。 */
function laddered(levels: string[] = ['地区', '城市', '门店']): ReportComponent {
  return comp({ chart: { type: 'bar' }, data: { query: { dimensions: ['地区'] } }, drill: { steps: stepsOf(...levels) } })
}

/** 老定义那一份（`{levels}`，线上存量全是它）。**读侧永久支持**，所以每个读入口都该有一份
 *  走这条路的用例——升级写歪了不会崩，只会让「点了之后画的不是那一格」。 */
function legacy(levels: string[] = ['地区', '城市', '门店'], over: Partial<ReportComponent> = {}): ReportComponent {
  return comp({ chart: { type: 'bar' }, data: { query: { dimensions: ['地区'] } }, drill: { levels }, ...over })
}

const step = (dimension: string, value: DrillStep['value']): DrillStep => ({ dimension, value })

/** 语义层「维度名 → 真实列 + 粒度」的一小片（与 `ReportFields.dimensionKinds` 同形）。
 *  日期链那一组与「轴该写成什么名字」那一组共用。 */
const KINDS = {
  下单日期年: { column: '下单日期', transform: 'year' },
  下单日期季: { column: '下单日期', transform: 'quarter' },
  下单日期月: { column: '下单日期', transform: 'month' },
  下单日期日: { column: '下单日期', transform: 'day' },
  发货日期月: { column: '发货日期', transform: 'month' },
  地区: { column: '地区' },
  城市: { column: '城市' },
}


describe('阶梯的读法', () => {
  it('没声明 / 声明成空数组 → 空阶梯（不是 undefined，调用方少一处判空）', () => {
    expect(drillLevelsOf(comp())).toEqual([])
    expect(drillLevelsOf(comp({ drill: { steps: [] } }))).toEqual([])
    expect(drillLevelsOf(comp({ drill: { levels: [] } }))).toEqual([])
  })

  it('非字符串项滤掉：协议会拒，但产物/设计器各自读一份存量文档时不该跟着崩', () => {
    expect(drillLevelsOf(comp({ drill: { steps: [{ from: '地区', to: 3 as unknown as string }] } }))).toEqual([])
    expect(
      drillLevelsOf(comp({ drill: { steps: [{ from: '地区', to: '城市' }, null as unknown as { from: string; to: string }] } })),
    ).toEqual(['地区', '城市'])
    expect(drillLevelsOf({ ...laddered(), drill: { levels: ['地区', 3 as unknown as string, '门店'] } })).toEqual([
      '地区',
      '门店',
    ])
  })

  it('**只有一级的老阶梯读成空阶梯**（它本来就一次都钻不动：`maxDepth = 1 − 1 = 0`）', () => {
    // 升级规则里「末步消失」的直接后果：`levels = [顶层]` 一个维度步都摊不出来 = 没有阶梯。
    // 唯一看得见的变化是面包屑壳不再出——那一格今天也没有热区，所以行为上仍是「点了没反应」。
    expect(drillLevelsOf(legacy(['地区']))).toEqual([])
    expect(drillCanDrill(legacy(['地区']), [])).toBe(false)
    expect(drillCanDrill(legacy(['地区']), [step('地区', '华东')])).toBe(false)
  })

  it('维度下限 n：表与一维图是 1，六种二维图是 2', () => {
    expect(drillDimsFloor(comp({ type: 'table' }))).toBe(1)
    expect(drillDimsFloor(comp({ type: 'kpi' }))).toBe(1)
    expect(drillDimsFloor(comp({ chart: { type: 'bar' } }))).toBe(1)
    // 没写图型的图（老文档）：按 1 处理，与 sidecar 的 `.get(type) or 1` 同一条
    expect(drillDimsFloor(comp())).toBe(1)
    expect(drillDimsFloor(comp({ chart: { type: 'heatmap' } }))).toBe(2)
    expect(drillDimsFloor(comp({ chart: { type: 'theme_river' } }))).toBe(2)
  })

  it('j 是最长**前缀**：中间对不上就停，路径比阶梯长也只数到阶梯那么长', () => {
    const L = ['地区', '城市', '门店']
    expect(drillMatchDepth(L, [])).toBe(0)
    expect(drillMatchDepth(L, [step('地区', '华东')])).toBe(1)
    expect(drillMatchDepth(L, [step('地区', '华东'), step('城市', '上海')])).toBe(2)
    // 第一个就不同 → 0（**不是**「找得到就算」：路径是按源共享的，别的卡片阶梯未必同名）
    expect(drillMatchDepth(L, [step('城市', '上海')])).toBe(0)
    // 第二个不同 → 1，后面即使又对上也不数
    expect(drillMatchDepth(L, [step('地区', '华东'), step('产品', 'A'), step('门店', 'X')])).toBe(1)
    expect(drillMatchDepth(L, [step('地区', '华东'), step('城市', '上海'), step('门店', 'X'), step('多出来', 1)])).toBe(3)
  })

  it('最深能钻到 L.length − n：到底就不给热区', () => {
    const c = laddered()   // 3 级、n=1 → 能钻 2 次
    expect(drillMaxDepth(c)).toBe(2)
    expect(drillCanDrill(c, [])).toBe(true)
    expect(drillCanDrill(c, [step('地区', '华东')])).toBe(true)
    expect(drillCanDrill(c, [step('地区', '华东'), step('城市', '上海')])).toBe(false)
  })

  it('二维图留两层「只显示」：热力图 3 级只能钻 1 次', () => {
    const c = comp({
      chart: { type: 'heatmap' },
      data: { query: { dimensions: ['地区', '月份'] } },
      drill: { steps: stepsOf('地区', '月份', '城市') },
    })
    expect(drillMaxDepth(c)).toBe(1)
    expect(drillCanDrill(c, [step('地区', '华东')])).toBe(false)
  })

  it('老定义（`{levels}`）走同一条读法：升级之后再推导，逐位与今天相同', () => {
    // 判据 13 的第一条：`levels.length − 1 === 维度步数`，且降级回来逐位相同
    const c = legacy(['地区', '城市', '门店'])
    expect(drillLevelsOf(c)).toEqual(['地区', '城市', '门店'])
    expect(drillMaxDepth(c)).toBe(2)
    expect(normalizeDrill(c)).toEqual(stepsOf('地区', '城市', '门店'))
  })

  it('没阶梯的卡片一次都钻不了——但它照样吃面包屑（那是 drillRewrite 的事）', () => {
    expect(drillCanDrill(comp({ type: 'kpi' }), [])).toBe(false)
    expect(drillCanDrill(comp({ type: 'kpi' }), [step('地区', '华东')])).toBe(false)
  })
})

describe('三条重写规则', () => {
  const QUERY: DatasetQuerySpec = {
    sheet: '销售明细',
    dimensions: ['地区', '产品'],
    measures: ['销售额', { agg: 'sum', column: '订单数', alias: '订单数合计' }],
    filters: [{ field: '地区', op: 'contains', value: '华' }],
    sort: [{ field: '销售额', direction: 'desc' }, { field: '产品', direction: 'asc' }],
    limit: 100,
  }

  it('深度 0 原样返回**同一个引用**（没下钻的卡片不该在取数记账里换一个键）', () => {
    expect(drillRewrite(QUERY, ['地区', '城市'], [])).toBe(QUERY)
  })

  it('规则 1：面包屑追加在**后面**（AND），组件自己那条不动', () => {
    const out = drillRewrite(QUERY, [], [step('地区', '华东'), step('城市', '上海')])
    expect(out.filters).toEqual([
      { field: '地区', op: 'contains', value: '华' },
      { field: '地区', op: '=', value: '华东' },
      { field: '城市', op: '=', value: '上海' },
    ])
    // 原对象一个字段都没被改（入参不可变，取数记账那边拿着旧的那份比键）
    expect(QUERY.filters).toHaveLength(1)
  })

  it('规则 2：没阶梯的卡片（KPI）维度一字不改，只被过滤', () => {
    const out = drillRewrite(QUERY, [], [step('地区', '华东')])
    expect(out.dimensions).toEqual(['地区', '产品'])
  })

  it('规则 2：路径落在别的维度上（j=0）也不接管维度', () => {
    const out = drillRewrite(QUERY, ['城市', '门店'], [step('地区', '华东')])
    expect(out.dimensions).toEqual(['地区', '产品'])
  })

  it('规则 2：j≥1 时阶梯接管——`L.slice(j)` 把作者摆的多余维度换掉', () => {
    const out = drillRewrite(QUERY, ['地区', '城市', '门店'], [step('地区', '华东')])
    expect(out.dimensions).toEqual(['城市', '门店'])
  })

  it('规则 2：阶梯走到底时不把维度切空——保住**最细那一级**（`min(j, len − 1)`）', () => {
    // 单维阶梯（大多数表的默认样子）：钻一格之后 `j === len`，老写法 `L.slice(1)` 是空数组，
    // 卡片连一个维度都不剩——轴上没有名字，只剩一行「合计」。保住最细那一级就保住了「这是哪一格」。
    const one = drillRewrite({ dimensions: ['地区'], measures: ['销售额'] }, ['地区'], [step('地区', '华东')])
    expect(one.dimensions).toEqual(['地区'])
    // 三级阶梯走到底同理；而且**那一维的排序项留着**（它还在输出列里）
    const deep = drillRewrite(QUERY, ['地区', '城市', '门店'], [step('地区', '华东'), step('城市', '上海'), step('门店', '新街口')])
    expect(deep.dimensions).toEqual(['门店'])
    expect(deep.sort).toEqual([{ field: '销售额', direction: 'desc' }])
  })

  it('规则 2：`j < len` 那一档逐位等于老写法（`min` 只在走到底时才起作用）', () => {
    const path = [step('地区', '华东'), step('城市', '上海')]
    // j = 2 < 3：老写法 `L.slice(2)`
    expect(drillRewrite(QUERY, ['地区', '城市', '门店'], path).dimensions).toEqual(['门店'])
    // j = 2 === 2：走到底 → 保住最细那一级（老写法这里是空数组，同一份 walk 的两种收尾）
    expect(drillRewrite(QUERY, ['地区', '城市'], path).dimensions).toEqual(['城市'])
  })

  it('规则 3：去掉那些已经不在输出里的排序项，度量那条留着', () => {
    const out = drillRewrite(QUERY, ['地区', '城市', '门店'], [step('地区', '华东')])
    // 「产品」被阶梯换掉了 → 它的排序项必须去掉，否则 sidecar 报 UNKNOWN_FIELD
    expect(out.sort).toEqual([{ field: '销售额', direction: 'desc' }])
  })

  it('规则 3：排序项被删空时**整个键去掉**（不是留一个空数组）', () => {
    const q: DatasetQuerySpec = { dimensions: ['地区'], sort: [{ field: '地区', direction: 'asc' }] }
    const out = drillRewrite(q, ['地区', '城市'], [step('地区', '华东')])
    expect(out.sort).toBeUndefined()
    expect(JSON.parse(JSON.stringify(out))).not.toHaveProperty('sort')
  })

  it('limit / sheet / 度量一律不动（度量别名不随下钻变，这也是排序项留得下的根据）', () => {
    const out = drillRewrite(QUERY, ['地区', '城市', '门店'], [step('地区', '华东')])
    expect(out.limit).toBe(100)
    expect(out.sheet).toBe('销售明细')
    expect(out.measures).toBe(QUERY.measures)
  })

  it('深度 0 与「有路径但没匹配」的差别只在 filters：前者连引用都不换', () => {
    const kpi = drillRewrite(QUERY, [], [step('地区', '华东')])
    expect(kpi.dimensions).toBe(QUERY.dimensions)
  })

  it('值原样带过去（数字 / null 都不 String 化——这一路交给 query_dsl 去 CAST）', () => {
    const out = drillRewrite({ dimensions: ['地区'] }, ['地区', '月份'], [step('月份', 3), step('地区', null)])
    expect(out.filters).toEqual([
      { field: '月份', op: '=', value: 3 },
      { field: '地区', op: '=', value: null },
    ])
  })

  /** **§7 读法 A**（用户 2026-09-23 拍）：跳转不回写源图。
   *  `原位` = 同一张卡换维度（画布跟着走），容器（抽屉/弹窗/页面）= 开一屏（画布不动）。
   *  只看总深度分不开这两件事，于是「路径推进了就换维度」会把配了 `弹窗` 的那一步也推走一格。 */
  describe('§7 读法 A：规则 2 的深度按**开头连续的 `原位` 步数**取', () => {
    const LEVELS = ['地区', '城市', '门店']
    const PATH = [step('地区', '华东'), step('城市', '上海')]

    it('`drillInPlaceDepth`：只数开头那一段，第一个非原位步就是画布停下的地方', () => {
      expect(drillInPlaceDepth(['原位', '原位', '原位'], PATH)).toBe(2)
      // 藏在容器后面的 `原位` 不算：容器一开，画布早就停在前面了
      expect(drillInPlaceDepth(['抽屉', '原位'], PATH)).toBe(0)
      expect(drillInPlaceDepth(['原位', '弹窗'], PATH)).toBe(1)
      // 缺项当 `原位`（与 `howAt` 同一条退化口径）：空表 = 老定义摊出来的全原位链
      expect(drillInPlaceDepth([], PATH)).toBe(2)
      // 只看路径那一段：`hows` 比路径长时多出来的那几步不进账
      expect(drillInPlaceDepth(['原位', '原位', '原位'], [step('地区', '华东')])).toBe(1)
    })

    it('全容器链：画布**一个字都不改**，但路径整段照落成 filters', () => {
      const out = drillRewrite(QUERY, LEVELS, PATH, ['抽屉', '弹窗'])
      expect(out.dimensions).toBe(QUERY.dimensions)
      // 收窄照旧（容器那几步带过去的正是「当前的数据」），只是不换维度
      expect(out.filters).toEqual([
        ...(QUERY.filters ?? []),
        { field: '地区', op: '=', value: '华东' },
        { field: '城市', op: '=', value: '上海' },
      ])
      // 维度没换 ⇒ 一条排序项都不该掉
      expect(out.sort).toBe(QUERY.sort)
    })

    it('第一步 `原位`、第二步容器：画布停在第一级（`L.slice(1)`）', () => {
      expect(drillRewrite(QUERY, LEVELS, PATH, ['原位', '弹窗']).dimensions).toEqual(['城市', '门店'])
    })

    it('**省略 `hows` = 全按 `原位` 算**：存量调用点与从前的写法逐位相同', () => {
      expect(drillRewrite(QUERY, LEVELS, PATH)).toEqual(drillRewrite(QUERY, LEVELS, PATH, ['原位', '原位']))
      // 而且就是老判据本身（`j = 2` → `L.slice(2)`）
      expect(drillRewrite(QUERY, LEVELS, PATH).dimensions).toEqual(['门店'])
    })

    it('`原位` 那几步之外，阶梯走到底仍然保住最细那一级（P1-a 那条不受影响）', () => {
      const path = [step('地区', '华东'), step('城市', '上海'), step('门店', '新街口')]
      expect(drillRewrite(QUERY, LEVELS, path, ['原位', '原位', '抽屉']).dimensions).toEqual(['门店'])
      expect(drillRewrite(QUERY, LEVELS, path, ['抽屉', '原位', '原位']).dimensions).toBe(QUERY.dimensions)
    })
  })
})

describe('过滤预算', () => {
  it('算式 = 现有条数 + 阶梯级数 − 1（第一步不占：深度 0 时一条都没有）', () => {
    expect(drillFilterCount(undefined, [])).toBe(0)
    expect(drillFilterCount({ filters: [{ field: 'a', op: '=' }] }, [])).toBe(1)
    expect(drillFilterCount({ filters: [{ field: 'a', op: '=' }] }, ['地区', '城市'])).toBe(2)
    expect(drillFilterCount(undefined, ['地区', '城市', '门店'])).toBe(2)
  })

  it('边界：18 条 + 3 级 = 20 还行，19 条 + 3 级 = 21 就超了', () => {
    const n = (k: number): DatasetQuerySpec => ({ filters: Array.from({ length: k }, () => ({ field: 'a', op: '=' })) })
    expect(drillFilterCount(n(18), ['地区', '城市', '门店'])).toBeLessThanOrEqual(MAX_REPORT_FILTERS)
    expect(drillFilterCount(n(19), ['地区', '城市', '门店'])).toBeGreaterThan(MAX_REPORT_FILTERS)
  })
})

describe('日期链', () => {
  it('从当前级起连续三级，同一个 column 的那些级', () => {
    expect(drillDateChain(KINDS, '下单日期年')).toEqual(['下单日期年', '下单日期季', '下单日期月'])
    expect(drillDateChain(KINDS, '下单日期季')).toEqual(['下单日期季', '下单日期月', '下单日期日'])
  })

  it('链尾能凑几级算几级——**不默认钻到「日」**，末级也照样给按钮', () => {
    expect(drillDateChain(KINDS, '下单日期月')).toEqual(['下单日期月', '下单日期日'])
    expect(drillDateChain(KINDS, '下单日期日')).toEqual(['下单日期日'])
  })

  it('中间某一级语义层没有就跳过，不在名字上瞎拼', () => {
    const noQuarter = { ...KINDS }
    delete (noQuarter as Record<string, unknown>)['下单日期季']
    expect(drillDateChain(noQuarter, '下单日期年')).toEqual(['下单日期年', '下单日期月', '下单日期日'])
  })

  it('不跨 column：别张日期的同名级不会被拉进来', () => {
    expect(drillDateChain({ 发货日期月: KINDS.发货日期月 }, '发货日期月')).toEqual(['发货日期月'])
  })

  it('不是日期变换维度 / 「周」/ 认不出的名字 → 没有链（那颗一键按钮不出）', () => {
    expect(drillDateChain(KINDS, '地区')).toBeUndefined()
    expect(drillDateChain({ 下单日期周: { column: '下单日期', transform: 'week' } }, '下单日期周')).toBeUndefined()
    expect(drillDateChain(KINDS, '没有这列')).toBeUndefined()
    expect(drillDateChain(undefined, '下单日期年')).toBeUndefined()
  })
})

describe('面包屑路径', () => {
  const S = '数据'

  it('按源取，没这个源/没下钻过都是空数组（同一个引用）', () => {
    expect(drillPathOf(undefined, S)).toEqual([])
    expect(drillPathOf({}, S)).toEqual([])
    expect(drillPathOf({ 别的源: [step('地区', '华东')] }, S)).toEqual([])
    expect(drillPathOf(undefined, S)).toBe(drillPathOf({}, S))
  })

  it('压一步不原地改（React 依赖比较要看出变化，effect 里那趟取数才会重跑）', () => {
    const before: DrillState = { [S]: [step('地区', '华东')] }
    const after = drillPush(before, S, step('城市', '上海'))
    expect(after[S]).toEqual([step('地区', '华东'), step('城市', '上海')])
    expect(before[S]).toHaveLength(1)
    expect(drillPush({}, S, step('地区', '华东'))[S]).toEqual([step('地区', '华东')])
  })

  it('截断 = 点面包屑上某一节；「上一层」「清除」是它的两个特例', () => {
    const s: DrillState = { [S]: [step('地区', '华东'), step('城市', '上海'), step('门店', '南京西路')] }
    expect(drillTruncate(s, S, 1)[S]).toEqual([step('地区', '华东')])
    expect(drillTruncate(s, S, 2)[S]).toEqual([step('地区', '华东'), step('城市', '上海')])
    // 清除 → **删掉这个键**（留一条空路径会让「有没有下钻」有两处口径）
    expect(drillTruncate(s, S, 0)).toEqual({})
    expect('数据' in drillTruncate(s, S, 0)).toBe(false)
  })

  it('没变化时返回同一个引用（连点/拖拽里这步会重复发生，白标一次变化就是白查一遍数）', () => {
    const s: DrillState = { [S]: [step('地区', '华东')] }
    expect(drillTruncate(s, S, 1)).toBe(s)
    expect(drillTruncate(s, S, 99)).toBe(s)
    expect(drillTruncate(s, '没有这个源', 0)).toBe(s)
    expect(drillTruncate({}, S, 0)).toEqual({})
  })

  it('多源各一条：截断一个不动另一个', () => {
    const s: DrillState = { 数据: [step('地区', '华东')], 库存: [step('仓库', '北仓')] }
    const next = drillTruncate(s, '数据', 0)
    expect(next.库存).toEqual([step('仓库', '北仓')])
  })
})

// ---------------------------------------------------------------------------
// 轴的写法与盖章（§3.2）
// ---------------------------------------------------------------------------

describe('轴该写成什么名字', () => {
  it('字符串形态原样（老形状、以及已经在写语义名的）', () => {
    expect(drillAxisName('地区', KINDS)).toBe('地区')
    expect(drillAxisName('订单日期月', KINDS)).toBe('订单日期月')
  })

  it('**对象形态换成语义名**——写物理列名去锁「月」是一条永不命中的过滤条件', () => {
    expect(drillAxisName({ column: '下单日期', transform: 'month' }, KINDS)).toBe('下单日期月')
    expect(drillAxisName({ column: '下单日期', transform: 'year' }, KINDS)).toBe('下单日期年')
  })

  it('不按「列名 + 月」拼：语义层没造那根轴就退回列名，让 sidecar 去说话', () => {
    expect(drillAxisName({ column: '下单日期', transform: 'week' }, KINDS)).toBe('下单日期')
    expect(drillAxisName({ column: '没有这列', transform: 'month' }, KINDS)).toBe('没有这列')
    expect(drillAxisName({ column: '下单日期', transform: 'month' }, undefined)).toBe('下单日期')
  })

  it('没有粒度就是裸列（与字符串形态同一条）', () => {
    expect(drillAxisName({ column: '地区' }, KINDS)).toBe('地区')
  })
})

describe('阶梯开头跟着轴走', () => {
  it('n=1：换掉轴上那根，尾巴原样留着', () => {
    expect(drillSyncPrefix(1, ['产品'], ['地区', '城市', '门店'], KINDS)).toEqual(['产品', '城市', '门店'])
  })

  it('n=1 且轴是对象形态 → 开头写成语义名（不是物理列名）', () => {
    expect(drillSyncPrefix(1, [{ column: '下单日期', transform: 'month' }], ['下单日期月', '城市'], KINDS)).toEqual([
      '下单日期月',
      '城市',
    ])
  })

  it('n=2（二维图）两个开头都重盖', () => {
    expect(drillSyncPrefix(2, ['地区', '产品'], ['地区', '月份', '城市'], KINDS)).toEqual(['地区', '产品', '城市'])
  })

  it('轴比 n 短时按实际维数收：只摆了 1 维的热力图不硬塞第二个开头', () => {
    expect(drillSyncPrefix(2, ['地区'], ['地区', '城市'], KINDS)).toEqual(['地区', '城市'])
  })

  it('尾巴里与新轴重名的丢掉（被换下去那根轴的残迹，留着就是同一层钻两次）', () => {
    expect(drillSyncPrefix(1, ['城市'], ['地区', '城市', '门店'], KINDS)).toEqual(['城市', '门店'])
  })

  it('没阶梯 → 只回开头那几项（面板据此决定要不要真写 `drill`）', () => {
    expect(drillSyncPrefix(1, ['地区'], [], KINDS)).toEqual(['地区'])
  })

  it('`headMode: sticky`（表）：开头由**作者**挑，只要它还在维度里就不动', () => {
    // 2026-09-26 用户：「为什么下钻第一级选择的维度要自动成为表格的第一列？不可以不动表格吗？」
    // → 解耦。表把每一维都画着，所以起点可以是**任意一维**，改维度（换列、拖序、加删列）都不该
    // 把它掀掉；只有那一列真的不在了才退回 `dims[0]`。
    const dims = ['客户名称', '产品类别', '客户等级']
    // 起点是第三位那一维：**原样留着**（`axis` 模式会把它改成 客户名称 ✗）
    expect(drillSyncPrefix(1, dims, ['客户等级', '城市'], KINDS, 'sticky')).toEqual(['客户等级', '城市'])
    expect(drillSyncPrefix(1, dims, ['客户等级', '城市'], KINDS)).toEqual(['客户名称', '城市'])
    // 起点那一列被删掉了（不在 dims 里）→ 退回 `dims[0]`，不留一份指向不存在维度的定义
    expect(drillSyncPrefix(1, dims, ['已经删掉的列', '城市'], KINDS, 'sticky')).toEqual(['客户名称', '城市'])
    // 日期轴按**轴**比不按字面（起点写成对象形态、阶梯上是语义名）
    expect(drillSyncPrefix(1, [{ column: '下单日期', transform: 'month' }, '地区'], ['下单日期月', '城市'], KINDS, 'sticky')).toEqual([
      '下单日期月',
      '城市',
    ])
  })
})

describe('落盘前盖日期链', () => {
  const doc = (comps: ReportComponent[]): ReportDoc => ({
    version: '1',
    report: { name: 'r' },
    dataSources: [{ id: '源一', datasetId: 'd' }],
    pages: [{ id: 'p_1', title: '页', components: comps }],
  })
  /** 首维是「下单日期月」的一台图，字段清单里带整条日期链 */
  const dated = (over: Partial<ReportComponent> = {}): ReportComponent =>
    comp({ chart: { type: 'bar' }, data: { query: { dimensions: [{ column: '下单日期', transform: 'month' }] } }, ...over })

  it('首维是日期变换维度 → 从当前级起盖三级', () => {
    const out = drillStampChains(doc([dated()]), { 源一: KINDS })
    expect(out.pages[0].components[0].drill).toEqual({ steps: stepsOf('下单日期月', '下单日期日') })
  })

  it('从年级开始盖满三级（不默认到「日」）', () => {
    const c = dated({ data: { query: { dimensions: [{ column: '下单日期', transform: 'year' }] } } })
    expect(drillStampChains(doc([c]), { 源一: KINDS }).pages[0].components[0].drill).toEqual({
      steps: stepsOf('下单日期年', '下单日期季', '下单日期月'),
    })
  })

  it('**已经写了阶梯的一个字节都不动**（那是作者的策展；老形状也算写过）', () => {
    const d = doc([dated({ drill: { levels: ['下单日期月', '城市'] } })])
    const out = drillStampChains(d, { 源一: KINDS })
    expect(out.pages[0].components[0].drill).toEqual({ levels: ['下单日期月', '城市'] })
    expect(out).toBe(d)   // 没动 = 同一个引用
  })

  it('非日期轴 / 没有维度 / 别的组件类型 / 字段清单没到 → 一个都不盖', () => {
    const plain = comp({ chart: { type: 'bar' }, data: { query: { dimensions: ['地区'] } } })
    const kpi = comp({ type: 'kpi', data: { query: { dimensions: [{ column: '下单日期', transform: 'month' }] } } })
    const empty = comp({ chart: { type: 'bar' }, data: { query: {} } })
    for (const c of [plain, kpi, empty]) {
      const d = doc([c])
      expect(drillStampChains(d, { 源一: KINDS })).toBe(d)
    }
    const d = doc([dated()])
    expect(drillStampChains(d, {})).toBe(d)   // 清单没到（还没起手取数）
    expect(drillStampChains(d, { 别的源: KINDS })).toBe(d)
  })

  it('卡片绑着第二份源时按那一份的清单盖（不是第一份的）', () => {
    const two: ReportDoc = {
      ...doc([]),
      dataSources: [
        { id: '源一', datasetId: 'd' },
        { id: '源二', datasetId: 'd' },
      ],
      pages: [
        {
          id: 'p_1',
          title: '页',
          components: [dated({ data: { source: '源二', query: { dimensions: [{ column: '下单日期', transform: 'quarter' }] } } })],
        },
      ],
    }
    // 源一那份清单里**没有**日期轴：取错了源就一个都盖不出来
    const out = drillStampChains(two, { 源一: { 地区: KINDS.地区 }, 源二: KINDS })
    expect(out.pages[0].components[0].drill).toEqual({ steps: stepsOf('下单日期季', '下单日期月', '下单日期日') })
  })

  it('该查询自己的 filters 占掉预算时把链截短（盖出来的定义必须存得进去）', () => {
    const flt = (n: number) => Array.from({ length: n }, (_, i) => ({ field: '地区', op: '=' as const, value: `v${i}` }))
    // 19 条 → 剩 2 级（20 − 19 + 1）。截的是**尾**，留着的一定是靠近轴的那几级。
    const tight = dated({ data: { query: { dimensions: [{ column: '下单日期', transform: 'year' }], filters: flt(19) } } })
    expect(drillStampChains(doc([tight]), { 源一: KINDS }).pages[0].components[0].drill).toEqual({
      steps: stepsOf('下单日期年', '下单日期季'),
    })
    // 20 条（已经顶到上限）→ 一级都放不下 → 整条不盖。不盖只是没有下钻，盖了是**存不进去**。
    const full = dated({ data: { query: { dimensions: [{ column: '下单日期', transform: 'year' }], filters: flt(20) } } })
    const d = doc([full])
    expect(drillStampChains(d, { 源一: KINDS })).toBe(d)
  })
})

// ---------------------------------------------------------------------------
// 跨语言同值（读 sidecar 的源文件，不抄第二份字面量）
// ---------------------------------------------------------------------------

function pySource(rel: string): string {
  return readFileSync(new URL(`../../src-tauri/resources/office-service/office_service/${rel}`, import.meta.url), 'utf8')
}

describe('与 sidecar 同值', () => {
  it('阶梯级数上限', () => {
    const src = pySource('report_schema.py')
    const m = /^MAX_DRILL_LEVELS = (\d+)$/m.exec(src)
    expect(m, 'report_schema.py 里找不到 MAX_DRILL_LEVELS = <数>').not.toBeNull()
    expect(Number(m![1])).toBe(MAX_DRILL_LEVELS)
  })

  it('能下钻的组件类型', () => {
    const src = pySource('report_schema.py')
    const m = /^DRILL_TYPES = \{([^}]*)\}/m.exec(src)
    expect(m, 'report_schema.py 里找不到 DRILL_TYPES = {...}').not.toBeNull()
    const py = [...m![1].matchAll(/"([a-z_]+)"/g)].map((x) => x[1])
    expect(py.length, 'DRILL_TYPES 一个类型都没抽到（格式变了？）').toBeGreaterThan(0)
    expect([...DRILL_TYPES].sort()).toEqual(py.sort())
  })

  it('五种展开方式的名字（`how` 是**面值**，三处必须同集同序）', () => {
    const m = /^DRILL_HOWS = \(([^)]*)\)/m.exec(pySource('report_schema.py'))
    expect(m, 'report_schema.py 里找不到 DRILL_HOWS = (...)').not.toBeNull()
    const py = [...m![1].matchAll(/"([^"]+)"/g)].map((x) => x[1])
    expect(py.length, 'DRILL_HOWS 一个都没抽到（格式变了？）').toBeGreaterThan(0)
    // 与 `DrillHow` 联合类型逐字对齐：sidecar 拿它校验、client 拿它类型化、产物拿它烘 `DRILL_HOWS`。
    // 少一个就是「存得进去但画不出来」（或反过来），而两边各自都觉得自己是对的。
    // **次序也是判据**：右栏那颗下拉就是照这个次序列的，末尾那两枚（`页面` / `结束`）是
    // 2026-09-23 用户拍板补的——「页面」是第三种壳，「结束」不是壳而是「到此为止」。
    const src = readFileSync(new URL('./office-client.ts', import.meta.url), 'utf8')
    const t = /^export type DrillHow = ([^\n]+)$/m.exec(src)
    expect(t, 'office-client.ts 里找不到 DrillHow 联合类型').not.toBeNull()
    expect(py.slice().sort()).toEqual([...t![1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort())
    // 右栏那颗下拉的**次序**也照它来：同集还不够，同序才算镜像。
    expect([...DRILL_HOWS]).toEqual(py)
    expect([...DRILL_HOWS]).toEqual(['原位', '抽屉', '弹窗', '页面', '结束'])
    // 三份面值分家：三种壳 / 链尾认的那四个（`原位` 在链尾等于什么都不做，那一步不该存在）
    expect([...DRILL_HOWS].filter((h) => drillIsBoxHow(h))).toEqual(['抽屉', '弹窗', '页面'])
  })

  it('逐级点法的三个面值（`STEP_ACTS` 两侧同集同序，**不含 `drill`**）', () => {
    // 2026-09-25：`act` 从卡片级下放到每一级（`drill.steps[].act`）。与 `DRILL_HOWS` 同一条纪律
    // ——sidecar 拿它校验、client 拿它类型化、面板拿它列下拉，两边各自觉得自己对的时候最贵。
    const m = /^STEP_ACTS = \(([^)]*)\)/m.exec(pySource('report_schema.py'))
    expect(m, 'report_schema.py 里找不到 STEP_ACTS = (...)').not.toBeNull()
    const py = [...m![1].matchAll(/"([^"]+)"/g)].map((x) => x[1])
    expect(py.length, 'STEP_ACTS 一个都没抽到（格式变了？）').toBeGreaterThan(0)
    const src = readFileSync(new URL('./office-client.ts', import.meta.url), 'utf8')
    const t = /^export type DrillStepAct = ([^\n]+)$/m.exec(src)
    expect(t, 'office-client.ts 里找不到 DrillStepAct 联合类型').not.toBeNull()
    expect(py.slice().sort()).toEqual([...t![1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort())
    expect([...STEP_ACTS]).toEqual(py)
    expect([...STEP_ACTS]).toEqual(['narrow', 'select', 'jump'])
    // **`drill` 不在协议的面值里**：缺席就是它（写上只是给每一级多一个字节）。它活在 `ClickAct`
    // 那一侧——那是卡片级 `onClick` 的词，回落那半句要把它拼进来。
    expect([...STEP_ACTS]).not.toContain('drill' as never)
  })

  /** **链尾步**取代了从前的「`how: '明细'` + `container`」那一对键（2026-09-23，用户拍板：
   *  明细不是一种展开方式，而是链尾那个容器里的内容）。识别它的**唯一**判据是「没有 `to`」，
   *  所以这一组钉两件事：判据两边同形，以及旧面值/旧键**一处都不剩**。 */
  it('链尾步的判据只有一处（`to` 缺席），两侧同形', () => {
    const src = pySource('report_schema.py')
    const m = /^def _is_tail\(step: dict\) -> bool:[\s\S]*?\n    return (.+)$/m.exec(src)
    expect(m, 'report_schema.py 里找不到 _is_tail 的返回表达式').not.toBeNull()
    // 与 `report-drill.isTailStep`（`!!step && !step.to`）同一条判据的两种写法——`_is_name` 是
    // sidecar 里「这是个非空字符串吗」的那一处实现，两边都靠它把 `''` / `null` 当成缺席。
    expect(m![1].trim()).toBe('not _is_name(step.get("to"))')
    expect(isTailStep({ from: '门店' })).toBe(true)
    expect(isTailStep({ from: '门店', to: '区县' })).toBe(false)
    expect(isTailStep({ from: '门店', to: '' })).toBe(true)
    expect(isTailStep(undefined)).toBe(false)
  })

  it('旧面值与旧键一处不剩：`明细` / `container` / `withDetail` / 那三个 `DETAIL_*` 错码都退役了', () => {
    expect(DRILL_HOWS).not.toContain('明细' as never)
    const src = pySource('report_schema.py')
    expect(src, 'sidecar 里还留着 DRILL_CONTAINERS / DETAIL_STEP_LABEL').not.toMatch(/DRILL_CONTAINERS|DETAIL_STEP_LABEL/)
    // 步骤配置的形状白名单里也不该再有 `container`（散文里提到它是**历史注记**，键本身必须在白名单外）
    expect(/^\s*"container":/m.test(src), 'STEP_CONFIG_SHAPES 里还有 container').toBe(false)
    // 「明细」那一套（2026-09-23 退役）在两边都不该再有实现：预算常量、三个错码、步内配置的三个键。
    // **注记不算**：散文里提到它们是历史沿革（与 `container` 那条同款），所以只查非注释行。
    const codeOf = (text: string) =>
      text.split('\n').filter((ln) => !ln.trimStart().startsWith('#')).join('\n')
    expect(codeOf(src), 'report_schema.py 里还留着明细那一套').not.toMatch(
      /MAX_DETAIL_COLUMNS|PER_GROUP_MAX|DETAIL_UNKNOWN_COLUMN|DETAIL_BAD_PER_GROUP|DRAWER_DETAIL_WITHOUT_DETAIL/,
    )
    const cube = pySource('report_cube.py')
    expect(cube, 'report_cube.py 里还留着 _DETAIL_HOW').not.toMatch(/^_DETAIL_HOW\s*=/m)
    // 物化层那条：明细帧整个退役之后，`report_cube` 里不该再有任何 `detail` 实现
    // （`decode_cube` 到行块结束就是尾、`build_cube` 的返回里也没有第二个键了）
    expect(codeOf(cube), 'report_cube.py 里还留着明细帧').not.toMatch(
      /MAX_DETAIL_|_encode_detail|decode_detail|_detail_pass/,
    )
    // `DrillContainer` 那个联合类型也一并删了，`DrillStepSpec` 上不该再挂 `container` / 明细那三个键
    const ts = readFileSync(new URL('./office-client.ts', import.meta.url), 'utf8')
    expect(ts).not.toMatch(/DrillContainer/)
    const spec = /export interface DrillStepSpec \{([\s\S]*?)\n\}/.exec(ts)
    expect(spec, 'office-client.ts 里找不到 DrillStepSpec 接口').not.toBeNull()
    const keys = [...spec![1].matchAll(/^ {2}(\w+)\??:/gm)].map((x) => x[1])
    expect(keys).not.toContain('container')
    for (const gone of ['withDetail', 'columns', 'perGroup']) {
      expect(keys, `DrillStepSpec 上还挂着 ${gone}`).not.toContain(gone)
    }
    // 读侧容错还在：一份**手改坏**的定义里带 `container`，读出来该当没写（不是整步丢掉）
    const bad = comp({ drill: { steps: [{ from: '地区', to: '城市', how: '抽屉', container: '弹窗' }] } as never })
    expect(drillHowAt(bad, 0)).toBe('抽屉')
    expect(drillBoxKind(drillHowAt(bad, 0))).toBe('box')
  })

  it('逐卡下钻参数的三个键（与 sidecar 同集）', () => {
    const m = /^DRILL_PARAM_KEYS = \(([^)]*)\)/m.exec(pySource('report_schema.py'))
    expect(m, 'report_schema.py 里找不到 DRILL_PARAM_KEYS = (...)').not.toBeNull()
    const py = [...m![1].matchAll(/"([^"]+)"/g)].map((x) => x[1])
    expect(py.length, 'DRILL_PARAM_KEYS 一个都没抽到（格式变了？）').toBeGreaterThan(0)
    // 与 `ReportDrillParams` 的**字段名**对齐（模板字面量那句 `{点击值}` 走的是同一组键）。
    // 键名写错是静默失效的最典型一种：面板上那个开关照写、sidecar 认不出、那层收窄照旧生效。
    const src = readFileSync(new URL('./office-client.ts', import.meta.url), 'utf8')
    const body = /export interface ReportDrillParams \{([\s\S]*?)\n\}/.exec(src)
    expect(body, 'office-client.ts 里找不到 ReportDrillParams 接口').not.toBeNull()
    expect([...body![1].matchAll(/^ {2}(\w+)\?:/gm)].map((x) => x[1]).sort()).toEqual(py.slice().sort())
  })

  it('过滤条数上限（下钻的预算算式就建在它上面）', () => {
    const m = /^MAX_FILTERS = (\d+)$/m.exec(pySource('query_dsl.py'))
    expect(m, 'query_dsl.py 里找不到 MAX_FILTERS = <数>').not.toBeNull()
    expect(Number(m![1])).toBe(MAX_REPORT_FILTERS)
  })

  /** 抽屉步里能挂几张卡片。从前这一组是**三个**预算（还数着明细列数与每组行数），2026-09-23
   *  那两条随「明细」整个退役了——链尾步的容器里装的是作者自己排的视图，没有行配置可写，
   *  所以只剩下 `members` 这一条还跨着两种语言。 */
  it('抽屉步的成员数预算（`MAX_DRAWER_MEMBERS`）', () => {
    const src = pySource('report_schema.py')
    const m = /^MAX_DRAWER_MEMBERS = (\d+)$/m.exec(src)
    expect(m, 'report_schema.py 里找不到 MAX_DRAWER_MEMBERS = <数>').not.toBeNull()
    expect(Number(m![1]), 'MAX_DRAWER_MEMBERS 与 sidecar 不同值').toBe(MAX_DRAWER_MEMBERS)
  })
})

/** 判据 13：**步骤模型自身**的三条（§8）。与上面那些不同层——那些验功能，这一组验模型：
 *  升级无损、链与派生值的对齐、以及写侧不该丢配置。 */
describe('步骤模型（真源 `steps` / 派生 `levels`）', () => {
  const chainOk = (steps: readonly { from: string; to?: string }[]) =>
    steps.every((s, i) => i === 0 || s.from === steps[i - 1].to)

  it('升级等价：老定义升级再降级回 levels，与原来逐位相同（幂等、无损）', () => {
    for (const levels of [
      ['地区', '城市'],
      ['地区', '城市', '门店'],
      ['下单日期年', '下单日期季', '下单日期月', '下单日期日'],
    ]) {
      const c = legacy(levels)
      expect(drillLevelsOf(c)).toEqual(levels)
      expect(normalizeDrill(c)).toEqual(stepsOf(...levels))
      expect(chainOk(normalizeDrill(c)), '升出来的链必须是连着的').toBe(true)
    }
  })

  it('模型不变量：`levels.length − 1 = 维度步数`（链尾步不贡献 level）；`steps[i].to = steps[i+1].from`', () => {
    const plain = legacy(['地区', '城市', '门店'])
    const steps = normalizeDrill(plain)
    expect(steps.length).toBe(drillLevelsOf(plain).length - 1)
    expect(chainOk(steps)).toBe(true)

    // 有链尾步时：它没有 `to`，不进 levels，于是 steps.length = levels.length
    const detail = comp({
      chart: { type: 'bar' },
      data: { query: { dimensions: ['地区'] } },
      drill: { steps: [...stepsOf('地区', '城市', '门店'), { from: '门店', how: '抽屉', view: 'p_view' }] },
    })
    expect(drillLevelsOf(detail)).toEqual(['地区', '城市', '门店'])
    expect(normalizeDrill(detail).length).toBe(drillLevelsOf(detail).length)
    // 链尾步没有 `to`，但它的 `from` 接着上一步——**链在它这一环仍然连着**（只是不再往下指）
    expect(chainOk(normalizeDrill(detail))).toBe(true)
    expect(isTailStep(normalizeDrill(detail)[2])).toBe(true)
    // 链尾步不画在轴上，但**二维图上它永远走不到**：`j + floor < len` 在 floor=2 时够不着
    // `len − 1` 那个槽位。这正是 sidecar 那条 `TAIL_UNREACHABLE` 拒掉的定义，两边同判
    // ——钉的是**挂了视图也一样够不着**：不是「没配视图所以点不动」，是这个槽位在二维图上不存在。
    const twoDim = comp({
      chart: { type: 'heatmap' },
      data: { query: { dimensions: ['地区', '月份'] } },
      drill: { steps: [{ from: '地区', to: '月份' }, { from: '月份', how: '弹窗', view: 'p_view' }] },
    })
    expect(drillCanDrill(twoDim, [])).toBe(false)
    expect(drillCanDrill(twoDim, [step('地区', '华东'), step('月份', 3)])).toBe(false)
    // 同一张图**没有链尾步**时照旧：钻到 `len − n` 为止
    const plain2 = comp({
      chart: { type: 'heatmap' },
      data: { query: { dimensions: ['地区', '月份'] } },
      drill: { steps: [{ from: '地区', to: '月份' }, { from: '月份', to: '门店' }] },
    })
    expect(drillCanDrill(plain2, [])).toBe(true)
  })

  it('`how` 缺省是 `原位`：老定义升上来的每一步都不带 `how`，读出来也是 `原位`', () => {
    const c = legacy(['地区', '城市'])
    expect(normalizeDrill(c)[0].how).toBeUndefined()
    expect(drillHowAt(c, 0)).toBe('原位')
    expect(drillHowAt(c, 9), '没有那一步 = 原位（热点本来就不出现，不是「当成抽屉」）').toBe('原位')
    expect(drillStepOf(c, 1)).toBeUndefined()
  })

  it('初稿那版的组件级 `into` 照旧摊进每一步；`detail` 已退役，**不升级**', () => {
    const c = comp({
      chart: { type: 'bar' },
      data: { query: { dimensions: ['地区'] } },
      // 手改 JSON 的老定义：`detail` 这个键整个退役了（类型上已经没有它），所以硬喂进去。
      drill: { levels: ['地区', '城市'], into: '抽屉', detail: { columns: ['订单号'], perGroup: 3 } } as never,
    })
    expect(normalizeDrill(c)).toEqual([
      { from: '地区', to: '城市', how: '抽屉' },
    ])
    // 老定义里的 `detail` **不升级成链尾步**（2026-09-23）：那一套 `{columns, perGroup}` 是
    // 「系统给一张明细表」，链尾步现在装的是**作者自己排的视图**，两者没有可对应的形状——
    // 升级时它整个丢掉，于是这一组只剩维度步、levels 也照旧两级。
    expect(drillLevelsOf(c)).toEqual(['地区', '城市'])
    expect(normalizeDrill(c).some(isTailStep)).toBe(false)
    // 组件级的 `明细` 当没写：那个面值已经退役，摊到每一步上更会让链从第一步就「展开到行」。
    // 它**已经不在 `DrillHow` 里了**，可是手改 JSON 的老定义里还留着这个字面量——读侧照旧按
    // 「认不出的值当没写」处理（`_step_of` 的白名单那一条），所以这里用双重断言把它硬喂进去。
    const bad = { ...c, drill: { levels: ['地区', '城市'], into: '明细' as unknown as DrillHow } }
    expect(drillHowAt(bad, 0)).toBe('原位')
  })

  it('有 `steps` 就不再拿 `levels` 兜底（真源优先：删掉步骤不该让老阶梯回来）', () => {
    expect(drillLevelsOf(comp({ drill: { steps: [], levels: ['地区', '城市'] } }))).toEqual([])
  })

  it('**与 sidecar 同一份 fixture 对拍**：升级规则的每条分支两边得逐位一致（判据 13）', () => {
    // fixture 里 expected 是**照 §2.1 手写**的，两边各读同一份——跨语言做不到「只许有一处实现」
    // （§6.2 那条是同语言内的纪律），所以退一格用对拍代替单点。
    const fx = JSON.parse(
      readFileSync(
        new URL('../../src-tauri/resources/office-service/tests/fixtures/drill-normalize.json', import.meta.url),
        'utf8',
      ),
    ) as { cases: { why: string; input: ReportDrill; steps: unknown[]; levels: string[] }[] }
    expect(fx.cases.length, 'fixture 被削过？升级规则的每条分支都得有例子').toBeGreaterThanOrEqual(12)
    for (const [i, c] of fx.cases.entries()) {
      const where = `#${i} ${c.why}`
      const one = comp({ drill: c.input })
      expect(normalizeDrill(one), `${where}\n  升级后 steps 不符`).toEqual(c.steps)
      expect(drillLevelsOf(one), `${where}\n  派生 levels 不符`).toEqual(c.levels)
      if (c.steps.length) {
        // **链尾步不贡献 level**：levels.length − 1 = 维度步数（判据 13 第二条）。fixture 那份
        // 判据与这里同一件事的两种写法：那边看「有没有 `to`」，这边也看它，不看 `how`。
        const dims = (c.steps as { to?: string }[]).filter((s) => !!s.to)
        expect(c.levels.length - 1, `${where}\n  模型不变量破了`).toBe(dims.length)
      }
    }
  })

  it('写侧：同名那一步的方式与步内配置原样带过来（改路径不该抹掉抽屉/链尾配置）', () => {
    const prev = [
      { from: '地区', to: '城市', how: '抽屉' as const, members: ['c_9'] },
      { from: '城市', to: '门店' },
      { from: '门店', how: '抽屉' as const, view: 'p_view' },
    ]
    // 中间插一级：前两步的配置都还在，链尾步照样接在末级上
    expect(drillStepsForLevels(prev, ['地区', '城市', '区县', '门店'])).toEqual([
      { from: '地区', to: '城市', how: '抽屉', members: ['c_9'] },
      { from: '城市', to: '区县' },
      { from: '区县', to: '门店' },
      { from: '门店', how: '抽屉', view: 'p_view' },
    ])
    // 末级被换掉：链尾步**跟到新的末级**去（重指 `from`，配置一并留着）。原样带上会是一条
    // `from ≠ 上一步 to` 的断链，丢掉它则是「顺手换个末级就把作者挂的那份视图吃了」。
    expect(drillStepsForLevels(prev, ['地区', '城市', '产品'])).toEqual([
      { from: '地区', to: '城市', how: '抽屉', members: ['c_9'] },
      { from: '城市', to: '产品' },
      { from: '产品', how: '抽屉', view: 'p_view' },
    ])
    // 末尾**加一层**：同一个口子（也是 P3 走查里抓到的那次丢配置）
    expect(drillStepsForLevels(prev, ['地区', '城市', '门店', '省区'])).toEqual([
      { from: '地区', to: '城市', how: '抽屉', members: ['c_9'] },
      { from: '城市', to: '门店' },
      { from: '门店', to: '省区' },
      { from: '省区', how: '抽屉', view: 'p_view' },
    ])
    // 末尾**删一级**：链尾步退到新的末级上，不是消失
    expect(drillStepsForLevels(prev, ['地区', '城市'])).toEqual([
      { from: '地区', to: '城市', how: '抽屉', members: ['c_9'] },
      { from: '城市', how: '抽屉', view: 'p_view' },
    ])
    // **换轴**（第 0 级改名）：那一步的身份是「从轴往下钻」，改名不该把它的配置抹掉——它按
    // **位置**认（第 0 级永远不会被插进新的一级，只会被换一个维度）。
    expect(drillStepsForLevels(prev, ['产品类别', '城市', '门店'])).toEqual([
      { from: '产品类别', to: '城市', how: '抽屉', members: ['c_9'] },
      { from: '城市', to: '门店' },
      { from: '门店', how: '抽屉', view: 'p_view' },
    ])
    // 一条都没有 = 没阶梯（链没了，链尾步自然也留不住）
    expect(drillStepsForLevels(prev, [])).toEqual([])
    expect(drillStepsForLevels(undefined, ['地区', '城市'])).toEqual(stepsOf('地区', '城市'))
    // 链上的 `view` 也一并带过来：丢了不报错、链也还是合法的，只是作者配的**展示面**没了
    // （链尾步丢了 `view` 尤其安静：那一格看着一模一样，点下去什么都不发生）
    const opened = [
      { from: '地区', to: '城市', how: '弹窗' as const, view: 'p_view' },
      { from: '城市', how: '弹窗' as const, view: 'p_view_2' },
    ]
    expect(drillStepsForLevels(opened, ['地区', '城市', '门店'])).toEqual([
      { from: '地区', to: '城市', how: '弹窗', view: 'p_view' },
      { from: '城市', to: '门店' },
      { from: '门店', how: '弹窗', view: 'p_view_2' },
    ])
  })
})

/** **面板那一行配的是哪一步**（`drillStepAt`，2026-09-25 回到 1:1 的口径）。
 *
 *  09-23 那次「翻转」给的是 `steps[index − 1]`（「从上一级走到这一级」那一步）——它把「第 3 级
 *  销售渠道 + 弹窗」读成「钻到销售渠道用弹窗」这件事修对了，代价却是**面板比定义多绕一格**：
 *  第 1 级那块没有任何动作行（纯占位），末级那块挂着两行长得一样的控件（「钻进动作」= `steps[n−2]`、
 *  「点击动作」= `steps[n−1]`）。用户 2026-09-25「界面混乱、逻辑不清晰……门槛太高」之后取消翻转，
 *  歧义改由**行里的去向**消掉（行名「点它的格子」，取值「换到下一级」／「不打开」）。
 *
 *  定义 / 烘好的产物 / 运行时 / sidecar 一字未动，所以这一组钉的是**面板的取步映射**——也是这一轮
 *  唯一钉得住的判据：面板渲染本身在这个环境里没有组件测试的口子（见 CONTAINER-PLAN §8）。 */
describe('面板那一行配的是哪一步（`drillStepAt`）', () => {
  /** 用户撞的那一张：阶梯 `产品类别 › 品牌 › 销售渠道`，弹窗配在「品牌」那一级上——他要的是
   *  「点品牌那一格直接开弹窗」（09-23 原话：「进到品牌继续下钻应该是直接弹窗」）。 */
  const steps: DrillStepSpec[] = [
    { from: '产品类别', to: '品牌' },
    { from: '品牌', to: '销售渠道', how: '弹窗', view: 'p_v4' },
  ]

  it('一行 = 一级，拿到的是**这一级**那一步：品牌那一行拿到的就是带弹窗的那一步', () => {
    expect(drillLevelsOfSteps(steps)).toEqual(['产品类别', '品牌', '销售渠道'])
    expect(drillStepAt(steps, 1)).toEqual(steps[1])
    expect(drillStepAt(steps, 1)?.how).toBe('弹窗')
    // 第 1 级同样有自己那一行（链头那一步，没配过 = 原位）——**它不再是一块没有动作的占位空框**
    expect(drillStepAt(steps, 0)).toEqual(steps[0])
    expect(drillStepAt(steps, 0)?.how).toBeUndefined()
  })

  it('一一对应：每行拿到那一步的 `from` 就是这一级（不重不漏，没有看不见的死配置）', () => {
    const full: DrillStepSpec[] = [...steps, { from: '销售渠道', how: '抽屉', view: 'p_v' }]
    const levels = drillLevelsOfSteps(full)
    expect(levels).toEqual(['产品类别', '品牌', '销售渠道'])
    levels.forEach((name, i) => expect(drillStepAt(full, i)?.from).toBe(name))
  })

  it('链尾步（`to` 缺席）**就是末级那一行**，不再是任何一级都看不见的第二行', () => {
    const withTail: DrillStepSpec[] = [...steps, { from: '销售渠道', how: '抽屉', view: 'p_v' }]
    expect(isTailStep(withTail[2])).toBe(true)
    expect(drillStepAt(withTail, 2)).toEqual(withTail[2])
    expect(drillStepAt(withTail, 2)?.view).toBe('p_v')
  })

  it('末级**没配链尾步**时回 `undefined`：屏幕上就是「不打开」那一档，不是「少了一行」', () => {
    expect(drillLevelsOfSteps(steps)).toHaveLength(3)
    expect(drillStepAt(steps, 2)).toBeUndefined()
  })

  it('老定义（裸 `levels` 摊出来的链）每一行读出来都是缺省：取消翻转不改存量报表的行为', () => {
    const chain = normalizeDrill(legacy(['地区', '城市', '门店']))
    expect([0, 1, 2].map((i) => drillStepAt(chain, i)?.how)).toEqual([undefined, undefined, undefined])
    expect(drillStepAt(chain, 0)?.to).toBe('城市')
  })
})

/** **逐级的点法**读出来是什么（`actAt` / `jumpAt`，2026-09-25 从卡片级下放到每一级）。
 *
 *  这一组的重心是**回落那半句**：2026-09-25 之前「点一格」是卡片级的（`comp.onClick`），已发布的
 *  产物里嵌的就是那时的定义，而面板从那天起不再写它——所以 `steps[j]?.act ?? comp.onClick ?? 'drill'`
 *  这条读法是老定义的**唯一活路**，它错了就是「老报表打开来行为变了」。 */
describe('逐级点法：读侧（`actAt` / `jumpAt`）', () => {
  const chain = (steps: DrillStepSpec[], over: Partial<ReportComponent> = {}) =>
    comp({ type: 'table', drill: { steps }, ...over })

  it('那一级写了 `act` 就以它为准（卡片级那份管不着它）', () => {
    const c = chain([{ from: '地区', to: '城市', act: 'select' }], { onClick: 'narrow' })
    expect(actAt(c, 0)).toBe('select')
  })

  it('那一级没写 `act` → 回落卡片级 `onClick`（老定义的唯一活路）', () => {
    const c = chain([{ from: '地区', to: '城市' }], { onClick: 'narrow' })
    expect(actAt(c, 0)).toBe('narrow')
    // 一条老定义「onClick + 一条链」= **每一级**都收窄，与今天逐位相同
    expect(actAt(c, 1)).toBe('narrow')
  })

  it('没有阶梯的卡（老写法里「当筛选器不需要阶梯」那一类）落在卡片级那一份上', () => {
    expect(actAt(comp({ type: 'table', onClick: 'narrow' }), 0)).toBe('narrow')
    expect(actAt(comp({ type: 'table', onClick: 'select' }), 0)).toBe('select')
    // 两级都没有 → 往下钻（缺省那一档）
    expect(actAt(comp({ type: 'table' }), 0)).toBe('drill')
  })

  it('`jump` 同一条回落：逐级优先、卡片级兜底', () => {
    const both = chain([{ from: '地区', to: '城市', act: 'jump', jump: { to: 'p3' } }], { jump: { to: 'p2' } })
    expect(jumpAt(both, 0)).toEqual({ to: 'p3' })
    // 这一级没写 jump（act 也不是 jump）→ 读到的是卡片级那份；调用方按 `actAt` 决定要不要读它
    const fallback = chain([{ from: '地区', to: '城市' }], { jump: { to: 'p2' } })
    expect(jumpAt(fallback, 0)).toEqual({ to: 'p2' })
    expect(jumpAt(comp({ type: 'table' }), 0)).toBeUndefined()
  })

  it('末级那一步「没有 `to`、没有 `how`、只有一个 `act`」读得出来', () => {
    // 漏了它那一级会被**静默吃掉**（链短一级），而屏幕上只是「最后一级不见了」
    const c = chain([{ from: '地区', to: '城市' }, { from: '城市', act: 'narrow' }])
    expect(drillLevelsOf(c)).toEqual(['地区', '城市'])
    expect(actAt(c, 1)).toBe('narrow')
  })

  it('认不出的 `act` 当没写（`BAD_STEP_ACT` 是校验层的事，读侧只认形状）', () => {
    const c = chain([{ from: '地区', to: '城市', act: 'foo' as never }], { onClick: 'narrow' })
    expect(normalizeDrill(c)[0].act).toBeUndefined()
    expect(actAt(c, 0)).toBe('narrow')
  })
})

// ---------------------------------------------------------------------------
// 视图页：`visiblePages` 的补集
// ---------------------------------------------------------------------------

/** 面板那颗「在容器里展示哪份视图」的单选列的是 `reportViews`（VIEWS 方案 §7.2）。
 *  它与 `visiblePages` **必须互补**：两个口各判各的话，会出现「页签上没这一页、下拉里却有」
 *  （或者反过来：下拉里选不到作者刚建的视图）。 */
describe('视图页：`visiblePages` 的补集', () => {
  const page = (id: string, flag?: unknown, comps: ReportComponent[] = []): ReportDoc['pages'][number] =>
    ({ id, title: id, components: comps, ...(flag === undefined ? {} : { drillView: flag }) }) as ReportDoc['pages'][number]

  it('只认 `true`（`false` 是校验会拒的错形状，两个口都当普通页）', () => {
    const pages = [page('a'), page('b', true), page('c', false), page('d')]
    expect(reportViews(pages).map((v) => v.id)).toEqual(['b'])
    // 互补：两份加起来正好是原样，且没有重复（判据只有一处，两个口不会各说各的）
    expect([...visiblePages(pages).map((p) => p.id), ...reportViews(pages).map((v) => v.id)].sort()).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
    expect(reportViews(undefined)).toEqual([])
  })

  it('页那一级的口（`viewPages`）与它同源：工具条那两组页签按它分，不在组件里另写一遍 `filter`', () => {
    const pages = [page('a'), page('b', true), page('c', false), page('d', true)]
    // 次序是 `pages` 里的相对次序（分组只改「画在哪一组」，不改数组——`reorderPage` 照旧只认数组）
    expect(viewPages(pages).map((p) => p.id)).toEqual(['b', 'd'])
    // 与 `visiblePages` 是一对**划分**：不重、不漏，每一页必落在且只落在一侧
    expect([...visiblePages(pages).map((p) => p.id), ...viewPages(pages).map((p) => p.id)].sort()).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
    // `reportViews` 建在它上面，两个口永远同一个答案——「页签上算视图、下拉里不算」不可能出现
    expect(reportViews(pages).map((v) => v.id)).toEqual(viewPages(pages).map((p) => p.id))
    expect(viewPages(undefined)).toEqual([])
  })

  it('`wide` = 这一页里有没有宽过 3 列的卡片（设置弹窗里那枚「偏宽」徽标的判据）', () => {
    const card = (id: string, w: number): ReportComponent =>
      ({ id, type: 'table', layout: { x: 0, y: 0, w, h: 2 }, data: { query: {} } }) as ReportComponent
    // 3 列以内 = 不算宽（抽屉里一排本来就只有一列宽，一列的卡片照样看得清）
    expect(reportViews([page('narrow', true, [card('c_1', 3)])])[0].wide).toBe(false)
    // 4 列起算宽。**从前还有一句提示挂在这条线上**（`viewNarrow`「抽屉太窄会挤成一团」）——
    // 用户 2026-09-24 把那句删了，线本身（以及面板上那枚徽标）没动
    expect(reportViews([page('wide', true, [card('c_1', 3), card('c_2', 4)])])[0].wide).toBe(true)
    // 空页（视图刚建出来、占位组件还没落地那一瞬）不能崩，也不能说它宽
    expect(reportViews([page('empty', true)])[0].wide).toBe(false)
  })
})

describe('视图的用户：谁在引用它', () => {
  const page = (id: string, comps: ReportComponent[], title = id): ReportDoc['pages'][number] =>
    ({ id, title, components: comps }) as ReportDoc['pages'][number]
  /** 一台上指向某个视图的下钻卡：`view` 挂在哪一步都算（实际也常是中间那几步，不只是末步）。 */
  const uses = (id: string, view: string, how: DrillHow = '抽屉'): ReportComponent =>
    comp({ id, drill: { steps: [{ from: '地区', to: '城市', how, view }] } })

  it('列出每一台引用了它的卡片，并带上它住在**哪一页**（面板那句「N 张卡片在用」的判据）', () => {
    const pages = [
      page('p_1', [uses('c_1', 'v_1'), uses('c_2', 'v_2')], '概览'),
      page('p_2', [uses('c_3', 'v_1')], '明细'),
      page('p_3', [comp({ id: 'c_4' })]),
    ]
    const users = viewUsers(pages, 'v_1')
    // 一眼看得出「打断的是哪几张」：卡片 id 与它所在那一页的**标题**都要在手上，
    // 面板行上写的不是 `p_2` 而是「明细」。
    expect(users.map((u) => [u.pageId, u.pageTitle, u.comp.id])).toEqual([
      ['p_1', '概览', 'c_1'],
      ['p_2', '明细', 'c_3'],
    ])
    expect(viewUsers(pages, 'v_2').map((u) => u.comp.id)).toEqual(['c_2'])
  })

  it('没人引用 / 视图不存在 / 文档没有页：都是空清单（不是一个会说谎的长度）', () => {
    const pages = [page('p_1', [comp({ id: 'c_1' })])]
    expect(viewUsers(pages, 'v_1')).toEqual([])
    expect(viewUsers(undefined, 'v_1')).toEqual([])
    // 空页那一瞬：`components` 可能还没落地
    expect(viewUsers([{ id: 'p_1', title: 'x' } as ReportDoc['pages'][number]], 'v_1')).toEqual([])
  })

  it('**不看视图页是否存在**：`view` 只是「一个页 id」，指着正文页也照样算引用', () => {
    // 协议没规定它必须指着视图页（老定义/手写 json 都可能指着正文页），而删页时清引用的
    // 判据正是这个——按「它是不是视图页」筛，那些引用就会漏掉、变成点不动的下钻。
    const pages = [page('p_1', [uses('c_1', 'p_9')])]
    expect(viewUsers(pages, 'p_9').map((u) => u.comp.id)).toEqual(['c_1'])
  })
})

// ---------------------------------------------------------------------------
// 容器：同一步的两种壳
// ---------------------------------------------------------------------------

/** `drillBoxKind` 是「这一步开成哪种壳」的**唯一一处实现**：产物里那把 `BOX` 状态机
 *  （`report-export.ts` 的 `boxNow` / `paintBox`）按它分 `box` / `modal`，面板按它出
 *  「抽屉 / 弹窗」那一小节。**分错了不报错**——开出来的壳只是另一种，作者看得见、读者也看得见，
 *  但定义里写的意思没人再对得上。 */
describe('容器：同一步的三种壳', () => {
  it('`弹窗` → 弹窗、`页面` → 页面，其余一律抽屉（**只有 `how` 一个来源**）', () => {
    expect(drillBoxKind('弹窗')).toBe('modal')
    // `页面`（2026-09-23 用户拍板）：同一个壳的第三种几何——**铺满整个视口**，不是浮在画布上的一块。
    // 没有「全屏」开关：选它就是这个意思。
    expect(drillBoxKind('页面')).toBe('page')
    // 链尾步不再是特例：它的 `how` 就是它自己选的容器。从前那个「明细步多带一个 `container`」
    // 的第二个来源随 `container` 一起删了——留着它，一份**报着错**的定义还会在产物里画成弹窗。
    expect(drillBoxKind('抽屉')).toBe('box')
    // `原位` / `结束` 与缺 `how` 本来就不开容器，回抽屉是**惰性缺省**不是一种选择
    // （`结束` 尤其：它是「不再往下钻」，`canDrill` 第一句就把那一级挡住了）
    expect(drillBoxKind('原位')).toBe('box')
    expect(drillBoxKind('结束')).toBe('box')
    expect(drillBoxKind(undefined)).toBe('box')
  })

  it('读侧把 `how` 原样交到手上（它与 `boxStepsOf` 共同决定那把状态机的入参）', () => {
    const popup = comp({ drill: { steps: [{ from: '地区', to: '城市', how: '弹窗', view: 'p_view' }] } })
    expect(drillBoxKind(drillStepOf(popup, 0)?.how)).toBe('modal')
    const drawer = comp({ drill: { steps: [{ from: '地区', to: '城市', how: '抽屉', view: 'p_view' }] } })
    expect(drillBoxKind(drillStepOf(drawer, 0)?.how)).toBe('box')
    const full = comp({ drill: { steps: [{ from: '地区', to: '城市', how: '页面', view: 'p_view' }] } })
    expect(drillBoxKind(drillStepOf(full, 0)?.how)).toBe('page')
    // 链尾步同一条读法（它上面没有 `to`，`how` 照样是容器）
    const tail = comp({ drill: { steps: [{ from: '地区', how: '弹窗', view: 'p_view' }] } })
    expect(drillBoxKind(drillStepOf(tail, 0)?.how)).toBe('modal')
    // 老定义（裸 `levels`）摊出来的每一步都是 `原位`：一次容器都不开，与今天逐位相同
    const o = drillStepOf(legacy(['地区', '城市']), 0)
    expect(o?.how).toBeUndefined()
    expect(drillBoxKind(o?.how)).toBe('box')
  })
})

/** 「结束」= 每一级都配得出的一个值（用户 2026-09-23）：**第 1 级写了就是这张卡不下钻**，
 *  写在链中间就是从那一级起不再往下钻。读侧只认这一个词，不按级特判，也不截断阶梯。 */
describe('`结束` 读成什么', () => {
  it('每一级都收：第 1 级 / 链中间 / 链尾（链尾那一支算 `TAIL_HOWS` 里的一个）', () => {
    const mid = comp({
      drill: { steps: [{ from: '地区', to: '城市', how: '结束' }, { from: '城市', to: '区县' }] },
    })
    expect(drillHowAt(mid, 0)).toBe('结束')
    // **阶梯一个字不少**：更深的那几级照旧在定义里（作者要能改回来），挡住它的是运行时那一句
    expect(drillLevelsOf(mid)).toEqual(['地区', '城市', '区县'])
    // 链尾（没有 `to`）：`结束` 在 `TAIL_HOWS` 里，所以整步留得下——它正是「这张卡不下钻」的写法。
    // 收不下的话，作者写了 `结束` 反而会让那一步凭空消失，卡片的阶梯跟着少一级。
    const tail = comp({ drill: { steps: [{ from: '地区', how: '结束' }] } })
    expect(drillHowAt(tail, 0)).toBe('结束')
    expect(isTailStep(drillStepOf(tail, 0))).toBe(true)
    expect(drillLevelsOf(tail)).toEqual(['地区'])
    // 链尾配了视图也还是点不开（`结束` 先），与「没配视图」在屏幕上长得一样
    expect(drillTailLive(drillStepOf(comp({ drill: { steps: [{ from: '地区', how: '结束', view: 'p_v' }] } }), 0))).toBe(true)
  })

  it('链尾认不出的那几个词照旧整步丢掉（`原位` 在链尾等于什么都不做）', () => {
    // `原位` 不在 `TAIL_HOWS` 里：链尾写它那一步就不该存在（造出一条 `from` 指向虚空的残步更糟）。
    // 认不出的词（比如手改坏的定义）与它同一条路：`how` 读成缺省、没有 `to` → 整步丢。
    expect(normalizeDrill(comp({ drill: { steps: [{ from: '地区', how: '原位' }] } as never }))).toEqual([])
    expect(normalizeDrill(comp({ drill: { steps: [{ from: '地区', how: '明细' }] } as never }))).toEqual([])
    // 有 `to` 的那一步照样在（`how` 认不出就当没写，读成 `原位`）
    expect(drillHowAt(comp({ drill: { steps: [{ from: '地区', to: '城市', how: '明细' }] } as never }), 0)).toBe('原位')
  })
})

/** `drillTitlesOf` 只烘「真被用到」的那几处文案（41 个类型名整张表进每个产物是白背）。
 *  **收谁就等于给谁多写一份文案**，所以它是判据 9（老定义逐字节不变）的直接落点：
 *  多收一类步，存量产物的输出当场就变了。 */
describe('容器头那份小标题收哪几步', () => {
  const doc = (components: ReportComponent[]): ReportDoc => ({
    version: '1.0',
    report: { name: 't' },
    dataSources: [],
    pages: [{ id: 'p_1', title: '第 1 页', components }],
  })
  const titles = (components: ReportComponent[]) => drillTitlesOf(doc(components))

  it('`抽屉` 步：发起卡片自己 + 它引用的成员', () => {
    const host = comp({ id: 'c_1', drill: { steps: [{ from: '地区', to: '城市', how: '抽屉', members: ['c_9'] }] } })
    const member = comp({ id: 'c_9', type: 'table' })
    expect(Object.keys(titles([host, member])).sort()).toEqual(['c_1', 'c_9'])
  })

  it('`弹窗` 步也算（P2 起的第三种壳）——漏了它的症状是「弹窗开着、头是空的」', () => {
    const host = comp({ id: 'c_1', drill: { steps: [{ from: '地区', to: '城市', how: '弹窗' }] } })
    expect(Object.keys(titles([host]))).toEqual(['c_1'])
  })

  it('链尾步**不收**：它的容器头恒是它那份视图的标题，与这张表无关', () => {
    // 收了就会给发起卡片多写一份永远用不上的文案——存量产物里凡是带链尾步的都会跟着变。
    // 挂没挂视图都一样不收：视图页本来就在产物里，那份 `title` 直接在 `shellHtml` 那条路上命中，
    // `TITLES` 里烘第二份就是多一处会漂的真源。
    const host = comp({ id: 'c_1', drill: { steps: [{ from: '地区', how: '抽屉', view: 'p_view' }] } })
    expect(titles([host])).toEqual({})
    // 判据是**「开容器且不是链尾」**，不是「带 `to`」：同一条链上那个真开容器的步照收
    const both = comp({
      id: 'c_1',
      drill: { steps: [{ from: '地区', to: '城市', how: '抽屉' }, { from: '城市', how: '弹窗' }] },
    })
    expect(Object.keys(titles([both]))).toEqual(['c_1'])
  })

  it('全是 `原位` 的老定义：一个都不收（这条是判据 9 的地基）', () => {
    expect(titles([legacy()])).toEqual({})
  })
})
