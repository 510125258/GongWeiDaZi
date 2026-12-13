/** 筛选栏的编译规则。
 *
 *  这一组钉的是「选中的值有没有真的变成条件」——筛选器唯一会**静默**出错的地方：
 *  字段名错一个字母、或者「全部」被编译成一条匹配所有的条件，界面上都照样正常，
 *  只是数字永远不动（或者永远全算）。所以每种控件、每种「没选」的写法都要有一条。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ReportFilter } from './office-client'
import { changeFilterControl, changeFilterField, coerceSelection, compileFilters, DEFAULT_FILTER_OP, filterOpOf, HAVING_OP_GLYPH, HAVING_OP_KEY, HAVING_OPS, initialFilterState, isNoSelection, newReportFilter, nextFilterId, removeFilter } from './report-filters'

const SELECT: ReportFilter = { id: 'f_1', label: '地区', field: '地区', control: 'select' }
const MULTI: ReportFilter = { id: 'f_2', label: '品类', field: '品类', control: 'multi' }
const BOTH = [SELECT, MULTI]

describe('compileFilters', () => {
  it('单选选中值 → {op: "="}', () => {
    expect(compileFilters([SELECT], { f_1: '华东' })).toEqual([{ field: '地区', control: 'select', op: '=', value: '华东' }])
  })

  it('单选没选 → 不加条件（这就是「全部」）', () => {
    expect(compileFilters([SELECT], {})).toEqual([])
    expect(compileFilters([SELECT], { f_1: undefined })).toEqual([])
    expect(compileFilters([SELECT], { f_1: '' })).toEqual([])
    expect(compileFilters([SELECT], { f_1: null })).toEqual([])
  })

  it('多选选中集合 → {op: "in"}，值原样带上（数字不被转成字符串）', () => {
    expect(compileFilters([MULTI], { f_2: ['华东', '华南'] })).toEqual([{ field: '品类', control: 'multi', op: 'in', value: ['华东', '华南'] }])
    expect(compileFilters([MULTI], { f_2: [2024, 2025] })).toEqual([{ field: '品类', control: 'multi', op: 'in', value: [2024, 2025] }])
  })

  it('多选空集合 / 没选 → 不加条件', () => {
    expect(compileFilters([MULTI], { f_2: [] })).toEqual([])
    expect(compileFilters([MULTI], {})).toEqual([])
  })

  it('多选只有一个值也走 in（不退化成一个 `=` 的「优化」）', () => {
    // 退化会让「切换控件类型时条件形状跟着变」这种事变得不可预期，
    // 而两者在 SQL 里结果一样，没有换的必要。
    expect(compileFilters([MULTI], { f_2: ['华东'] })).toEqual([{ field: '品类', control: 'multi', op: 'in', value: ['华东'] }])
  })

  it('多条筛选器按文档顺序拼接；没选的那些被跳过而不是占位', () => {
    expect(compileFilters(BOTH, { f_1: '华东', f_2: ['A'] })).toEqual([
      { field: '地区', control: 'select', op: '=', value: '华东' },
      { field: '品类', control: 'multi', op: 'in', value: ['A'] },
    ])
    expect(compileFilters(BOTH, { f_2: ['A'] })).toEqual([{ field: '品类', control: 'multi', op: 'in', value: ['A'] }])
    expect(compileFilters(BOTH, { f_1: '华东' })).toEqual([{ field: '地区', control: 'select', op: '=', value: '华东' }])
  })

  it('没有筛选栏（存量报表）→ 空数组，不是 undefined', () => {
    expect(compileFilters(undefined, { f_1: '华东' })).toEqual([])
  })

  it('控件类型对不上选择形状时按控件口径收：多选收到裸值 = 一个值', () => {
    expect(compileFilters([MULTI], { f_2: '华东' })).toEqual([{ field: '品类', control: 'multi', op: 'in', value: ['华东'] }])
  })

  it('反过来也一样：单选收到集合 = 集合里的第一个', () => {
    expect(compileFilters([SELECT], { f_1: ['华东', '华南'] })).toEqual([{ field: '地区', control: 'select', op: '=', value: '华东' }])
    expect(compileFilters([SELECT], { f_1: [] })).toEqual([])
  })
})

/** 控件类型**跟着条件一起走**：`filter_term` 靠它判「这一列按不按日期比」（`date` 控件明确
 *  声明了「这列是日期」，于是 `24/3/5` 这种值也按日期比）。不带上它，同一条筛选器在设计器预览
 *  （发这条查询）与 cube（`_compiled_filters` 带 control）里就是两种比法，两边各自看都像对的。 */
describe('compileFilters · control 随条件走', () => {
  it('每种控件编出来的条件都带自己的 control', () => {
    expect(compileFilters([SELECT], { f_1: '华东' })[0].control).toBe('select')
    expect(compileFilters([MULTI], { f_2: ['A'] })[0].control).toBe('multi')
    expect(compileFilters([DATE], { f_3: '2024-03-15' })[0].control).toBe('date')
    expect(compileFilters([RANGE], { f_4: ['2024-03-01'] })[0].control).toBe('dateRange')
  })
})

describe('initialFilterState', () => {
  it('从 default 铺初值', () => {
    expect(initialFilterState([{ ...SELECT, default: '华东' }, { ...MULTI, default: ['A', 'B'] }])).toEqual({
      f_1: '华东',
      f_2: ['A', 'B'],
    })
  })

  it('没有 default 的条目不进 state（「打开就是全部」与「用户清了它」是同一态）', () => {
    expect(initialFilterState([SELECT])).toEqual({})
  })

  it('default 写歪了（单选给数组、多选给裸值）按控件口径收，不让 UI 收到意外形状', () => {
    expect(initialFilterState([{ ...SELECT, default: ['华东'] }])).toEqual({ f_1: '华东' })
    expect(initialFilterState([{ ...MULTI, default: '华东' }])).toEqual({ f_2: ['华东'] })
  })

  it('初值再编译回去，与 default 表达的是同一件事', () => {
    const filters = [{ ...SELECT, default: '华东' }, { ...MULTI, default: ['A'] }]
    expect(compileFilters(filters, initialFilterState(filters))).toEqual([
      { field: '地区', control: 'select', op: '=', value: '华东' },
      { field: '品类', control: 'multi', op: 'in', value: ['A'] },
    ])
  })
})

describe('nextFilterId / newReportFilter', () => {
  it('id 取现有最大数字后缀 + 1（删掉中间那条也不会撞）', () => {
    expect(nextFilterId(undefined)).toBe('f_1')
    expect(nextFilterId([])).toBe('f_1')
    expect(nextFilterId([{ ...SELECT, id: 'f_3' }])).toBe('f_4')
    // 删掉 f_1 之后新加的那条仍叫 f_4：id 只需要不撞，不需要补空洞
    expect(nextFilterId([{ ...SELECT, id: 'f_3' }, { ...MULTI, id: 'f_4' }])).toBe('f_5')
  })

  it('新筛选器落在第一个维度上，默认单选', () => {
    expect(newReportFilter(undefined, ['地区', '品类'])).toEqual({ id: 'f_1', label: '地区', field: '地区', control: 'select' })
  })

  it('已有筛选器用掉的维度不再给——两行绑同一列就是两个一模一样的下拉', () => {
    expect(newReportFilter([{ ...SELECT, id: 'f_9' }], ['地区', '品类'])).toEqual({ id: 'f_10', label: '品类', field: '品类', control: 'select' })
  })

  it('维度写满了退回第一个维度：这里没有「不重复」的选择可给，拦着不让加更糟', () => {
    // BOTH 已经把两个维度都占了 → 仍旧给一条，加完当场能改字段
    expect(newReportFilter(BOTH, ['地区', '品类'])).toEqual({ id: 'f_3', label: '地区', field: '地区', control: 'select' })
  })

  it('一个维度都没有时返回 null（调用方据此把入口置灰）', () => {
    expect(newReportFilter(undefined, [])).toBeNull()
  })

  it('新加的那条接在已有 id 后面', () => {
    expect(newReportFilter([{ ...SELECT, id: 'f_2' }], ['品类'])?.id).toBe('f_3')
  })
})

/** 定义改了，运行态必须跟着改。这三条钉的是**面板里每一笔改动都同时写两个地方**——
 *  过去这两笔是手写的、还得讲究顺序，漏一笔就是「界面上改了、文档里没改」，
 *  而那种错要到取数或导出时才看得出来。 */
describe('改定义时运行态跟着走', () => {
  it('改字段：**默认值也清掉**，不只是运行态', () => {
    // 这正是从前的 bug：`default` 留着，于是下次打开这份报表，会拿一个属于旧字段的值去预选。
    const got = changeFilterField([{ ...SELECT, default: '华东' }], 'f_1', '品类', { f_1: '华东' })
    expect('default' in got.filters[0]).toBe(false)
    expect(got.state).toEqual({})
  })

  it('改字段：标签还等于旧字段时跟着换，改过名的不动', () => {
    const auto = changeFilterField([SELECT], 'f_1', '品类', {})
    expect(auto.filters[0].label).toBe('品类')
    // 「地区销量」是用户自己起的名，与字段名不同 —— 不能被顺手改掉
    const named = changeFilterField([{ ...SELECT, label: '地区销量' }], 'f_1', '品类', {})
    expect(named.filters[0].label).toBe('地区销量')
  })

  it('改字段：别的筛选器一个字不动', () => {
    const got = changeFilterField(BOTH, 'f_1', '品类', { f_1: '华东', f_2: ['A'] })
    expect(got.filters[1]).toEqual(MULTI)
    expect(got.state).toEqual({ f_2: ['A'] })
  })

  it('改控件：选择留着，收成新控件该有的形状（不是丢掉重来）', () => {
    const toMulti = changeFilterControl([SELECT], 'f_1', 'multi', { f_1: '华东' })
    expect(toMulti.state).toEqual({ f_1: ['华东'] })
    const toSelect = changeFilterControl([MULTI], 'f_2', 'select', { f_2: ['华东', '华南'] })
    expect(toSelect.state).toEqual({ f_2: '华东' })
  })

  it('改控件：**默认值也收**，收了之后为空就删键', () => {
    expect(changeFilterControl([{ ...SELECT, default: '华东' }], 'f_1', 'multi', {}).filters[0].default).toEqual(['华东'])
    expect('default' in changeFilterControl([{ ...MULTI, default: [] }], 'f_2', 'multi', {}).filters[0]).toBe(false)
  })

  it('改控件：运行态本来就没有这一条时不凭空造一个键', () => {
    expect(changeFilterControl([SELECT], 'f_1', 'multi', {}).state).toEqual({})
  })

  it('删一条：定义与运行态一起摘，别的条不受影响', () => {
    const got = removeFilter(BOTH, 'f_1', { f_1: '华东', f_2: ['A'] })
    expect(got.filters).toEqual([MULTI])
    expect(got.state).toEqual({ f_2: ['A'] })
  })

  it('删一条：运行态里本来就没有它时，不凭空造键', () => {
    expect(removeFilter(BOTH, 'f_1', {}).state).toEqual({})
  })
})

describe('isNoSelection', () => {
  it('四种「没选」都算「全部」', () => {
    // 这四种在协议里是同一件事（不加条件），而它们各自的来源不同：
    // undefined/null 来自清空控件，'' 来自存歪了的默认值，[] 来自多选清空。
    expect(isNoSelection(undefined)).toBe(true)
    expect(isNoSelection(null)).toBe(true)
    expect(isNoSelection('')).toBe(true)
    expect(isNoSelection([])).toBe(true)
  })

  it('选中的值一律不算 —— 连着 `0` 与 `false` 这两个会被真值判断吃掉的', () => {
    expect(isNoSelection('华东')).toBe(false)
    expect(isNoSelection(['A'])).toBe(false)
    expect(isNoSelection(0)).toBe(false)
    expect(isNoSelection(false)).toBe(false)
  })
})

/** 日期那两种控件。**与 `report_cube._compiled_filters` 逐字同规则**——那份要拿默认值跑一遍
 *  真 SQL 与 cube 的归并结果对账，对不上就拒绝保存，所以两边编出来的条件必须一模一样。 */
const DATE: ReportFilter = { id: 'f_3', label: '下单日', field: '下单日', control: 'date' }
const RANGE: ReportFilter = { id: 'f_4', label: '下单日', field: '下单日', control: 'dateRange' }

describe('compileFilters · 日期', () => {
  it('单日期编成 `between [v, v]`——**不是 `=`**', () => {
    // `=` 在 DuckDB 那边靠 CAST 能命中，而 cube 的字典查找是**逐字符**比、一个都命中不了
    // （轴上是 `date_trunc` 出来的 `2024-03-15T00:00:00`，选择器给的是 `2024-03-15`）：
    // 同一份报表预览有数、导出没有。两端编同一个值，两边才走同一条比较规则。
    expect(compileFilters([DATE], { f_3: '2024-03-15' })).toEqual([
      { field: '下单日', control: 'date', op: 'between', value: ['2024-03-15', '2024-03-15'] },
    ])
  })

  it('日期范围：两端都在 → between；只填一端 → >= / <=', () => {
    expect(compileFilters([RANGE], { f_4: ['2024-03-01', '2024-03-15'] })).toEqual([
      { field: '下单日', control: 'dateRange', op: 'between', value: ['2024-03-01', '2024-03-15'] },
    ])
    expect(compileFilters([RANGE], { f_4: ['2024-03-01'] })).toEqual([
      { field: '下单日', control: 'dateRange', op: '>=', value: '2024-03-01' },
    ])
    expect(compileFilters([RANGE], { f_4: ['', '2024-03-15'] })).toEqual([
      { field: '下单日', control: 'dateRange', op: '<=', value: '2024-03-15' },
    ])
  })

  it('日期「没选」：清空 / 两端都空 → 不加条件', () => {
    expect(compileFilters([DATE], {})).toEqual([])
    expect(compileFilters([DATE], { f_3: '' })).toEqual([])
    expect(compileFilters([RANGE], { f_4: [] })).toEqual([])
    expect(compileFilters([RANGE], { f_4: ['', ''] })).toEqual([])
  })

  it('初值再编译回去，与 default 表达的是同一件事', () => {
    const filters = [{ ...DATE, default: '2024-03-15' }, { ...RANGE, default: ['2024-03-01', '2024-03-15'] }]
    expect(compileFilters(filters, initialFilterState(filters))).toEqual([
      { field: '下单日', control: 'date', op: 'between', value: ['2024-03-15', '2024-03-15'] },
      { field: '下单日', control: 'dateRange', op: 'between', value: ['2024-03-01', '2024-03-15'] },
    ])
  })
})

describe('changeFilterControl · 跨族', () => {
  it('下拉 → 日期：选择与默认值**一起清掉**（旧值在新族里不是「形状不对」）', () => {
    // `'华东'` 收进 dateRange 成 `['华东']`，编译出来是 `>= '华东'`，sidecar 拿 `_RANGE_OPS`
    // 一查就报（OP_TYPE_MISMATCH）——**整份报表存不下去**，而屏幕上看不出任何异常
    // （面板里那颗日期控件只是空着）。`_validate_filter_default` 拦不住它（只看形状）。
    const got = changeFilterControl([{ ...SELECT, default: '华东' }], 'f_1', 'dateRange', { f_1: '华东' })
    expect('default' in got.filters[0]).toBe(false)
    expect(got.state).toEqual({})
  })

  it('日期 → 日期范围：**同族**，选择留着、收成数组', () => {
    expect(changeFilterControl([DATE], 'f_3', 'dateRange', { f_3: '2024-03-15' }).state)
      .toEqual({ f_3: ['2024-03-15'] })
  })
})

/** 日期列上写**哪一条轴**。
 *
 *  语义层上一条 `ctype=='date'` 的列**不给原列、只给四条派生轴**，名字是「列名+月/年/季/日」且
 *  **没有分隔符**（`semantic._date_axes`；`$SCT/test_dataset_query.py:151` 那份逐字清单钉着它）。
 *  文本日期列才连原列一起给。
 *
 *  这一层（筛选栏）**不解析字段**：`field` 一个字都不加工地进条件，落哪条列由 cube 那一侧解。
 *  所以「写 `订单日期月` 还是 `订单日期`」在这里是**两条不同的条件**，不是同一件事的两种写法——
 *  前者按 `date_trunc('month', …)` 归到月轴上，后者筛的是**天**（一整年的天有上千个取值，
 *  控件里挑不动）。两种都编得出来，谁也没在客户端拦你；名字真不存在的话由 sidecar 的
 *  `FILTER_NOT_FILTERABLE`（`_validate_filter_field`）在保存时拒。
 *
 *  这一条是提示词里那句「别自己拼『列名+月』」在客户端的对照面：**拼接不在这层发生**，
 *  所以歪名字不会在这里被拦住——只能靠提示词教对。 */
describe('compileFilters · 日期列上写哪条轴', () => {
  it('`订单日期月` 与 `订单日期` 编出两条不同的条件（照抄字段名，不认轴）', () => {
    const byMonth: ReportFilter = { id: 'f_5', label: '月份', field: '订单日期月', control: 'dateRange' }
    const byDay: ReportFilter = { id: 'f_6', label: '日期', field: '订单日期', control: 'dateRange' }
    const picked = ['2024-03-01', '2024-03-31']
    const month = compileFilters([byMonth], { f_5: picked })
    const day = compileFilters([byDay], { f_6: picked })
    expect(month[0].field).toBe('订单日期月')
    expect(day[0].field).toBe('订单日期')
    // 除了字段名一个字不差 —— 值、control、op 全同，差别只落在**哪一列**上
    expect(month).not.toEqual(day)
  })

  it('字段名一个字都不加工（歪名字照样编得出条件——所以要靠提示词教对）', () => {
    const bogus: ReportFilter = { id: 'f_7', label: '月', field: '订单日期_月', control: 'dateRange' }
    expect(compileFilters([bogus], { f_7: '2024-03-01' })).toEqual([
      { field: '订单日期_月', control: 'dateRange', op: '>=', value: '2024-03-01' },
    ])
  })
})

// ---------------------------------------------------------------------------
// 指标筛选器（§22.5）
// ---------------------------------------------------------------------------

/** 这一档（`control: 'number'`）比的是**聚合之后的数**，编出来的是 `having` 而不是 `WHERE`。
 *  这一组钉的是它与其余五档之间唯一会静默出错的那条缝：**编错地方**。
 *  「销售额大于 100 万」若被编成 `WHERE 订单金额 > 1000000`，条件看着完全合理、SQL 也跑得动，
 *  只是筛的是**行**而不是**聚合值**——两张表的数字都会变，而且都变得像模像样。 */
const NUM: ReportFilter = { id: 'f_8', label: '销售额', field: '销售额', control: 'number' }

describe('指标筛选器 · 不进 WHERE', () => {
  it('**有值也不编条件**——它走 `having`，由归并层执行（`measureHavingOf`）', () => {
    // 编进 WHERE 就是把「销售额 > 100 万」翻译成「订单金额 > 100 万」：聚合前筛行。
    expect(compileFilters([NUM], { f_8: 1000000 })).toEqual([])
    expect(compileFilters([{ ...NUM, default: 1000000 }], initialFilterState([{ ...NUM, default: 1000000 }]))).toEqual([])
  })

  it('与别的档并排时只跳过它自己，别的照编', () => {
    expect(compileFilters([SELECT, NUM], { f_1: '华东', f_8: 1000000 })).toEqual([
      { field: '地区', control: 'select', op: '=', value: '华东' },
    ])
  })

  it('没拨值的照样是空数组（「不编」与「编成空」在这里看不出区别，但下游两处看得出）', () => {
    // 它一处值都没有时，设计器的依赖键与产物的 `MFILTERS` 仍要各自去记它——
    // 那两处读的是**定义 + 运行态**，不是这一份编译结果。所以这里要的就是字面上的空数组。
    expect(compileFilters([NUM], {})).toEqual([])
  })
})

describe('coerceSelection · number', () => {
  it('收成**一个数**（不是数组）：读者在输入框里敲出来的那个', () => {
    expect(coerceSelection('number', 100)).toBe(100)
    expect(coerceSelection('number', '100')).toBe(100)
    // 数组也收（state 里可能还留着改控件前那个形状的值）
    expect(coerceSelection('number', [100])).toBe(100)
  })

  it('`0` 是一个真取值（「只看不低于 0 的」），不许被当成空', () => {
    // 这条与 `isNoSelection` 只认 undefined/null/'' 是同一条纪律的两面：真值判断会在这里
    // 把 0 吃掉，而「筛了 0」与「什么都没筛」在屏幕上是两幅不同的数字。
    expect(coerceSelection('number', 0)).toBe(0)
    expect(isNoSelection(coerceSelection('number', 0))).toBe(false)
  })

  it('空串 / 空数组 / null / undefined / 非数 → undefined（= 全部 = 不筛）', () => {
    // 「框里空着」与「没选」必须是同一个态：产物那边 `syncBar` 据此把框擦空、
    // `measureHavingOf` 据此不发那条 `having`。两处按不同的判据分家就是「框里空着、数还是筛过的」。
    for (const raw of ['', [], null, undefined, 'abc', { a: 1 }]) {
      expect(coerceSelection('number', raw)).toBeUndefined()
    }
  })
})

/** 六个算子的两张表。**漏一个的表现是面板上那一行印出裸键**（`ai.report.filter.op_xx`）——
 *  屏幕上看得出来，但只有真去拨那个下拉才看得见，所以在这里钉死。 */
describe('算子表', () => {
  it('`HAVING_OPS` 与 `HAVING_OP_KEY` 一一对应（六个，不多不少）', () => {
    expect(HAVING_OPS.length).toBe(6)
    expect(HAVING_OP_KEY[HAVING_OPS[0]]).toBeDefined()
    for (const op of HAVING_OPS) {
      expect(typeof HAVING_OP_KEY[op]).toBe('string')
      expect(typeof HAVING_OP_GLYPH[op]).toBe('string')
      // 键尾进得了 i18n 键名：字母开头、只有小写字母（`>=` 里有 `=`，所以符号本身不能当键尾）
      expect(HAVING_OP_KEY[op]).toMatch(/^[a-z]+$/)
    }
    // 六个键尾互不相同（撞了就是两行印同一个词）
    expect(new Set(Object.values(HAVING_OP_KEY)).size).toBe(6)
  })

  it('`filterOpOf` 缺省 `>=`（「只看不低于这个数的」），写了的照读', () => {
    expect(filterOpOf(NUM)).toBe(DEFAULT_FILTER_OP)
    expect(filterOpOf({ ...NUM, op: '<' })).toBe('<')
    // 其余五档没有这个概念，回缺省值不影响谁（它们压根不读它）
    expect(filterOpOf(SELECT)).toBe(DEFAULT_FILTER_OP)
  })
})

describe('changeFilterControl · 指标那一族', () => {
  it('下拉 → 指标：选择与默认值**一起清掉**（旧值在指标族里根本不是那个东西）', () => {
    // `'华东'` 收进 number 会变成 `Number('华东')` = NaN → undefined，看着「像是清掉了」，
    // 但 `default` 那一份若留着，下次打开就会拿一个属于旧字段的值去预选。
    const got = changeFilterControl([{ ...SELECT, default: '华东' }], 'f_1', 'number', { f_1: '华东' })
    expect('default' in got.filters[0]).toBe(false)
    expect(got.state).toEqual({})
  })

  it('日期 → 指标：同样跨族，一起清掉', () => {
    const got = changeFilterControl([{ ...DATE, default: '2024-03-15' }], 'f_3', 'number', { f_3: '2024-03-15' })
    expect('default' in got.filters[0]).toBe(false)
    expect(got.state).toEqual({})
  })

  it('指标 → 多选：反向也跨族，一起清掉', () => {
    const got = changeFilterControl([{ ...NUM, default: 100 }], 'f_8', 'multi', { f_8: 100 })
    expect('default' in got.filters[0]).toBe(false)
    expect(got.state).toEqual({})
  })

  it('改字段：`min`/`max`/`op` **留着**（它们是作者对这个门槛的定义，与字段名无关）', () => {
    // 与 `default` 正相反：那个是「旧字段的一个取值」，留着会拿错的值去预选；
    // 而 `op`/`min`/`max` 说的是「怎么比」和「读者能填多大」，换指标之后照样成立。
    const got = changeFilterField([{ ...NUM, op: '<', min: 0, max: 999, default: 100 }], 'f_8', '利润', { f_8: 100 })
    expect(got.filters[0].op).toBe('<')
    expect(got.filters[0].min).toBe(0)
    expect(got.filters[0].max).toBe(999)
    expect('default' in got.filters[0]).toBe(false)
  })
})

/** 那颗数字控件的**两个落脚点必须同形**（§22.5）。
 *
 *  这条判据是**真机走查 E 面抓到的缺陷**的回填（2026-09-27）：`ValueControl` 的 `number` 档要三样
 *  入参——`op`（印在框左边那枚符号）、`min`/`max`（作者给读者的闸）。**右栏面板传了、画布上那条栏
 *  没传**，于是同一份定义在画布上印 `≥`、在产物里按 `>` 筛（`HAVING_OP_GLYPH[op ?? '>=']` 那个
 *  缺省兜的底），上下界在画布上更是完全没有——作者在画布上拨得出一个产物里拨不出的数。
 *
 *  为什么用**扫源码**而不是渲染：这两个组件本仓库没有组件级测试（`src/components/*.spec.ts` 只有
 *  三个，都不是这一族），而起一个 DOM 环境只为了问「三个 prop 传没传」不成比例。扫的是**接线**
 *  ——`ValueControl` 自己那一支由 `report-export.spec.ts` 的产物判据钉着，两头合起来才是完整那条链。 */
describe('筛选栏那颗数字控件的两个落脚点（§22.5）', () => {
  const 读 = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

  it('右栏面板与画布上那条栏**传同样那三样**（`op` / `min` / `max`）', () => {
    for (const [名字, 文件] of [
      ['ReportFilterPanel（右栏）', '../components/ReportFilterPanel.tsx'],
      ['ReportFilterBar（画布与标题栏）', '../components/ReportFilterBar.tsx'],
    ] as const) {
      const src = 读(文件)
      const at = src.indexOf('<ValueControl')
      expect(at, `${名字} 里没有 \`<ValueControl\``).toBeGreaterThan(0)
      const 那一段 = src.slice(at, src.indexOf('/>', at))
      expect(那一段, `${名字} 没传 op——那条门槛会印成缺省那个 ≥，而产物里按作者定的算子筛`).toContain('op={filterOpOf(f)}')
      expect(那一段, `${名字} 没传 min`).toContain('min={f.min}')
      expect(那一段, `${名字} 没传 max`).toContain('max={f.max}')
      // 传了还得引进来：漏 import 时**上面三条照样绿**（文本判据看不见符号表），要 `tsc` 才抓得住
      expect(src, `${名字} 用了 filterOpOf 却没引进来`).toMatch(/import \{[^}]*filterOpOf[^}]*\} from '\.\.\/lib\/report-filters'/)
    }
  })
})

