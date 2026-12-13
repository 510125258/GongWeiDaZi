/** 设计器的属性面板：选中一张卡片后，这里改它的**每一个**协议字段。
 *
 *  为什么是「每一个」：设计器存在的意义就是拆掉「AI 能写、人只能重出一遍」这条落差。
 *  `lib/report-design.ts` 的 `FIELD_EDITOR` 是本面板的清单，`report-design.spec.ts` 守着它
 *  与 sidecar 的 `report_schema.py` 对得上——协议加了字段而这里没表态，那条测试当场报红。
 *
 *  改法一律是**写穿**：`onQueryChange` / `onChange` 直接把新值交给上面那份 draft，
 *  面板自己不存草稿态。于是「面板显示的就是将要保存的 JSON」，不会出现存下去才发现少的字段。
 *  唯一的例外是筛选/排序行——半成品（字段没选、值没填）只活在面板本地，见 `usePendingRows`。
 *
 *  度量的两种形状对应 DSL 的两种写法，不能混：裸名字（`"销售额求和"`）走语义层的 `ref`，
 *  由 sidecar 用它自己的聚合展开；`{agg, column}` 里的 column 必须是**物理列名**。
 *  所以「自定义聚合」那一档列的是概览里的 `columns[]`，不是语义层的度量名。 */
import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { AutoComplete, Button, Dropdown, Input, InputNumber, Popover, Segmented, Select, Tooltip, type GetRef } from 'antd'
import { CaretDownOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import type {
  DatasetQuerySpec,
  DatePattern,
  DrillHow,
  DrillStepSpec,
  HavingOp,
  ReportChart,
  ReportChartSeries,
  ReportChartStyle,
  ReportChartTable,
  ReportCompare,
  ReportCompareBar,
  ReportCompareDensity,
  ReportCompareHead,
  ReportCompareTier,
  ReportComponent,
  ReportDateFormat,
  ReportDivider,
  ReportFilter,
  ReportFormatIcon,
  ReportFormatRule,
  ReportFormatTone,
  ReportHeading,
  ReportImageFit,
  ReportKpiArrange,
  ReportKpiStyle,
  ReportKpiTier,
  ReportHead,
  ReportLayout,
  ReportLegendPos,
  ReportMetricGroup,
  ReportNumberFormat,
  ReportPage,
  ReportPanel,
  ReportProgress,
  ReportRank,
  ReportSaveIssue,
  ReportAlign,
  ReportTextStyle,
  ReportVAlign,
} from '../lib/office-client'

import type { PlanDimension } from '../lib/office-client'
import {
  CHART_FAMILIES,
  CHART_LEGEND_POSITIONS,
  CHART_REF_LINE_KINDS,
  CHART_UNIT_TYPES,
  chartNeedsText,
  MIXED_BASE,
  MIXED_PAIRS,
  chartStyleKnobs,
  pruneChartStyle,
  type ChartRefLineKind,
  type ChartStyleKnob,
} from '../lib/report-chart-types'
import { NUMBER_TEMPLATE_PRESETS, templateText, DATE_PATTERNS, ICON_NAMES, MAX_ICON_STEPS, MAX_NUMBER_FORMATS, dateFormatList, numberFormatList } from '../lib/report-format'
import { MAX_REPORT_FILTERS } from '../lib/report-filters'
import { issueGroups } from '../lib/report-issues'
import { MAX_IMAGE_ALT, IMAGE_FIT_ORDER, imageAltOf, imageFitOf, imageOf, imageSrcOf } from '../lib/report-picture'
import { pickImageData } from '../lib/report-image-pick'
import { COMPARE_TITLE_MAX, COMPARE_TOP_MAX, COMPARE_VALUE_KEYS, compareOf, compareStyleOf, compareStyleWrite, type CompareBaselineKind, type CompareGoodWhen, type ComparePeriodMode, type CompareSortBy, type CompareSpec, type CompareStyleSpec } from '../lib/report-compare'
import { hasHead, takesData } from '../lib/report-component-types'
import {
  chartTableSpecOf,
  dividerSpecOf,
  headingSpecOf,
  metricGroupSpecOf,
  progressSpecOf,
  rankSpecOf,
} from '../lib/report-extra'
import {
  DRILL_TYPES,
  MAX_DRILL_LEVELS,
  drillAxisName,
  drillDateChain,
  drillDimsFloor,
  drillFilterCount,
  drillIsBoxHow,
  drillLevelsOf,
  drillLevelsOfSteps,
  drillStepsForLevels,
  drillStepAt,
  drillSyncPrefix,
  normalizeDrill,
  type ReportViewRef,
} from '../lib/report-drill'
import {
  MAX_CALC_LEVELS,
  binComplete,
  defaultBinLabels,
  exprLabel,
  firstFree,
  isDetail,
  measureOfRow,
  newFormatRule,
  outputDateColumns,
  outputMeasureColumns,
  padBinLabels,
  rowsOfMeasure,
  adoptStepActs,
  setDetailMode,
  setStepJumpField,
  setOperand,
  setTableColumn,
  stepChoiceOf,
  switchMode,
  takenAggsOnSameColumn,
  tidyTable,
  withStepChoice,
  type StepChoice,
  unusedValues,
  type BinOp,
  type BinSpec,
  type MeasureRow,
  type ReportFields,
} from '../lib/report-design'
import { measureColumns } from '../lib/report-migrate'
import { MAX_PAGE_SIZE, MIN_PAGE_SIZE, TABLE_PAGE_SIZE, KPI_ARRANGE_ORDER, KPI_TIER_ORDER, kpiSpecOf } from '../lib/report-cell'
import {
  MAX_PANEL_FILTERS,
  PANEL_PAD_DEFAULT,
  PANEL_HEADER_ROWS_MAX,
  panelPadOf,
} from '../lib/report-panels'
import { panelHeaderRowsOf } from '../lib/report-layout'
import { MAX_SPARK_POINTS, SPARK_POINTS } from '../lib/report-dataset'
import { TEXT_ALIGN_ORDER, TEXT_TIER_ORDER, TEXT_VALIGN_ORDER, TEXT_VAR_TOKENS, alignOf, tierOf, valignOf } from '../lib/report-text'
import type { CompState } from './ReportCanvas'
import {
  AddButton,
  Block,
  BOX,
  RowWide,
  FILL,
  Field,
  GAP,
  HANDLE_COLOR,
  HeadButton,
  HeadSwitch,
  Hint,
  RemoveButton,
  Row,
  RowStack,
  SegRows,
  StatusChip,
  SwitchPill,
  SwitchRow,
  TEXT,
  W,
  WIDE,
  side,
  sideTight,
} from './ReportPanelKit'
import { DragHandle, DragHandleSlot, SortableItem, SortableList, moveItem, rowIds, useSortableRow } from './SortableList'

/** sidecar query_dsl.py 的 _AGGS / _CMP_OPS + _LIKE_OPS + _NULL_OPS。
 *  写成字面量而不是译名：它们是 DSL 的取值，译了就不是那个值了（JSON 里存的也是这个）。 */
const AGGS = ['sum', 'avg', 'min', 'max', 'count', 'count_distinct']
const FILTER_OPS = ['=', '!=', '>', '>=', '<', '<=', 'contains', 'starts_with', 'ends_with', 'is_null', 'is_not_null', 'in', 'not_in', 'between']
const NO_VALUE_OPS = new Set(['is_null', 'is_not_null'])
/** 取值是**一串**而不是一个的算子（query_dsl 的 `in`/`not_in`/`between`）。写成表而不是散在渲染里：
 *  「这颗控件该不该渲染成标签框」与「它的值是数组吗」必须用同一个判断，分两处就会漂移。 */
const LIST_OPS = new Set(['in', 'not_in', 'between'])
const TONES: ReportFormatTone[] = ['good', 'warn', 'bad']

/** **聚合之后**比大小的六个算子（A3 的 `having`，`report_schema.HAVING_OPS` 的镜像）。就是上面
 *  那六个比较算子——`in` / `contains` / `is_null` 那几个不在其中：它们比的是**行**，而度量筛选
 *  比的是**归并之后的数**（一条 `between` 摆在聚合之后没有可解释的意思）。 */
const CMP_OPS = ['=', '!=', '>', '>=', '<', '<=']

/** 「只看前 N」的 N 上限（`report_schema.MAX_TOPN` 的镜像）。面板自己夹一道，理由与「行数上限」
 *  那颗同款：夹住之后手输 9999 是「停在上限」，不夹就是保存时一条红字。 */
const TOPN_MAX = 500

/** 新版式/展示件那几个数各自的上限（`report_schema` 里同名常量的镜像）：`MAX_RANK_TOP`、
 *  `MAX_METRIC_COLS`、`MAX_DIVIDER_THICK`、`CHART_TABLE_SPLIT`、`MAX_CHART_TABLE_ROWS`。
 *  面板自己夹一道，理由与 `TOPN_MAX` 那颗一字不差：夹住之后手输 999 是「停在上限」，
 *  不夹就是保存时一条红字——而 `clampInt` 在渲染那一侧也是这么夹的，两边同一个数才不会
 *  出现「面板显示 50、盘上存着 80」这种静默的两套账。 */
const RANK_TOP_MIN = 1
const RANK_TOP_MAX = 50
const METRIC_COLS_MIN = 1
const METRIC_COLS_MAX = 4
const DIVIDER_THICK_MIN = 1
const DIVIDER_THICK_MAX = 8
const CHART_TABLE_SPLIT_MIN = 20
const CHART_TABLE_SPLIT_MAX = 80
const CHART_TABLE_ROWS_MIN = 1
const CHART_TABLE_ROWS_MAX = 20

/** 互斥开关的置灰理由：**自己开着就永远可动**（关得掉才走得出来），否则被谁挡着就报谁的理由。
 *
 *  三对互斥（`report_schema` 的 `TOPN_WITH_TOTALS` / `HAVING_WITH_TOTALS` / `HAVING_WITH_SUBTOTALS`）
 *  都走这一句。面板**不静默关掉另一个**——A2 的透视那么做（`setPivot` 顺手清掉小计），是因为
 *  那颗下拉住在「样式」块里、离小计那颗隔着半屏；这三颗同屏挨着，悄悄关掉的话屏幕上只剩
 *  「合计忽然没了」，没人会想到是上面那一栏干的。 */
function blockedHint(own: boolean, ...others: [boolean, string | undefined][]): string | undefined {
  if (own) return undefined
  return others.find(([on]) => on)?.[1]
}

/** 界面语言是不是中文。**只给 i18n 的兜底文案用**——真源是 API 的语言包，这里只是没拉到时的
 *  那一份（`t()` 的 `defaultValue`）。子组件里也要用，所以是模块级的。 */
function isZh(lang?: string): boolean {
  return (lang || 'zh-CN').toLowerCase().startsWith('zh')
}

/** 面板里一个维度行的态：**真实列 + 可选粒度**。
 *
 *  粒度以前只能靠语义层造出来的轴名表达（`订单日期月`），而那个名字数据里并不存在——界面上
 *  于是摆着四条假字段让人挑。写成 `{column, transform}` 之后，「按哪一列分组」与「按什么粒度」
 *  是两件分得开的事，`query_dsl._dim_sql` 那边**已经**认这个形状（它本来就同时挑 date_trunc
 *  与 TRY_CAST 两条路），这里只是把入口开出来。
 *
 *  不写 `transform` 的行**仍存成裸字符串**（不是 `{column}`）：老文档一个字不改，`dimensions`
 *  里那些存量字符串也不会因为「打开一次属性面板」就整片换成对象。 */
interface DimRow {
  column: string
  transform?: string
  /** 分档（A4）。**与 `transform` 互斥**（同一个位置上两件事：换分段 vs 换粒度，sidecar 那边
   *  同时写会报 `BIN_WITH_TRANSFORM`），所以这一行只可能有一个。 */
  bin?: BinSpec
}

/** 粒度下拉的取值。**与语义层造轴用的 `_DATE_TRANSFORMS` 同一组**（月/年/季/日）——多一个
 *  「不分组」表示取原始列。空串而不是 `undefined`：antd 的 Select 拿空串当「有值但选的是空项」，
 *  `undefined` 会让它显示 placeholder。 */
/** 维度粒度那几档。`zh` / `en` 是**非 zh 语言的兜底**：这一组键在别的语言包里还没有
 *  （翻译 job 没跑），不给 defaultValue 的话那边看到的是一枚 `ai.report...` 键名。 */
const GRANULARITY: { value: string; key: string; zh: string; en: string }[] = [
  { value: '', key: 'raw', zh: '不分组', en: 'No grouping' },
  { value: 'day', key: 'day', zh: '按日', en: 'By day' },
  { value: 'month', key: 'month', zh: '按月', en: 'By month' },
  { value: 'quarter', key: 'quarter', zh: '按季', en: 'By quarter' },
  { value: 'year', key: 'year', zh: '按年', en: 'By year' },
]

function rowsOfDim(d: string | PlanDimension): DimRow {
  if (typeof d === 'string') return { column: d }
  return {
    column: d.column,
    ...(d.transform ? { transform: d.transform } : {}),
    // `bin` 原样搬过来（它是协议上的形状，面板不改写、不补缺省）：标签个数对不上的存量定义
    // 照样显示得出来，作者在那一排桶名里改一下就能存回去。
    ...(d.bin ? { bin: { edges: [...d.bin.edges], labels: [...d.bin.labels] } } : {}),
  }
}

/** 行 → 协议。**没分档、没变换就存成裸字符串**（不是 `{column}`）——老文档一个字不改，
 *  `dimensions` 里那些存量字符串也不会因为「打开一次属性面板」就整片换成对象。 */
function dimOfRow(r: DimRow): string | PlanDimension {
  if (r.bin && binComplete(r.bin)) return { column: r.column, bin: r.bin }
  return r.transform ? { column: r.column, transform: r.transform } : r.column
}

/** 没选列的维度行不提交——`dimensions: ['']` 会在 sidecar 报 `UNKNOWN_FIELD`，
 *  用户在编辑途中看到的是「取数失败」。与筛选/排序那两处同一条规矩。 */
const dimComplete = (r: DimRow) => !!r.column

/** 面板里筛选项的取值类型（协议是 `unknown`）：`1` 该是数字，`"007"` 得是字符串。 */
type FilterValue = string | number

type FilterRow = NonNullable<DatasetQuerySpec['filters']>[number]
type SortRow = NonNullable<DatasetQuerySpec['sort']>[number]

/** 筛选项填完整了吗：没选字段，或者要值却还空着，都算半成品。
 *  一串取值的算子（`in`/`not_in`/`between`）**空数组也是空**——`[]` 在 JS 里既不是 `''` 也不是
 *  `null`，不单独认一下，刚切到 `in` 还没填值的这一行就会被当成完整项写进 query，
 *  存下去报 BAD_VALUE_ARITY。 */
const filterComplete = (f: FilterRow) => {
  if (!f.field) return false
  if (NO_VALUE_OPS.has(f.op)) return true
  if (LIST_OPS.has(f.op)) return Array.isArray(f.value) && f.value.length > 0
  return f.value !== '' && f.value != null
}
/** 排序项填完整了吗：没选字段就排不了（`ORDER BY ''` 是错的）。 */
const sortComplete = (s: SortRow) => !!s.field

/** 筛选/排序的「半成品行」缓冲区。
 *
 *  面板别的地方一律写穿，只有这两处例外——因为**空值进了 query 会当场炸**：
 *  拿日期列比空串，DuckDB 直接抛类型转换失败，用户在编辑途中看到的是「取数失败」。
 *  那不是他的错，是半成品被当成成品发下去了。所以：本地留着整份行（含没填完的），
 *  只把填完整的提交进协议；draft 里那份被外部换掉（切了组件）就整体回灌。 */
function usePendingRows<T>(docRows: T[], complete: (row: T) => boolean, onCommit: (kept: T[]) => void) {
  const docKey = JSON.stringify(docRows)
  const [rows, setRows] = useState<T[]>(docRows)
  const sent = useRef(docKey)
  useEffect(() => {
    if (docKey === sent.current) return
    sent.current = docKey
    setRows(JSON.parse(docKey) as T[])
  }, [docKey])
  return [
    rows,
    (next: T[]) => {
      setRows(next)
      const kept = next.filter(complete)
      sent.current = JSON.stringify(kept)
      onCommit(kept)
    },
  ] as const
}

/** 字段清单的拉取状态。`inspectDatasetById` 会 reject（sidecar 重启中）也会回 `ok:false`
 *  （数据集被刷新挪走），两条路径过去都被静默吞掉，用户只看到几个点不开的空下拉。
 *  `none` 是第四种：**这份报表还没有数据源**（文件夹上新建的空报表）——没有可重试的东西，
 *  该说的是「先去左边选一份源」。
 *  `orphan` 是第五种：报表有源，但**这张卡片绑的那一份被删了**——字段清单不是没拉到，是没有
 *  可拉的对象；该给的是「改绑一份」，不是重试。 */
export type FieldStatus = 'loading' | 'ready' | 'failed' | 'none' | 'orphan'

export interface ReportPropertyPanelProps {
  comp: ReportComponent
  /** 语义层字段（概览形态：名字 + 物理列）。取不到时只留版式与文本两档可改。 */
  fields?: ReportFields
  fieldsStatus?: FieldStatus
  /** 重新拉一次字段清单（面板上那颗「重试」） */
  onRetryFields?: () => void
  /** 这份报表挂着的每一份源的 id（`dataSources[].id`）。多源时面板顶上多一支「数据源」下拉，
   *  换它 = 把这张卡片按新源的字段**重绑**（见 `rebindComponent`）。单源传了也不会显示。 */
  sources?: readonly string[]
  /** 改绑这张卡片到另一份源 */
  onSourceChange?: (sourceId: string) => void
  /** 这份组件已算出的取数结果（条件格式的列名与预览都靠它） */
  state?: CompState
  /** 校验器打回给**这个组件**的错误（`path` 已归一到组件内） */
  issues: ReportSaveIssue[]
  /** 本报表的**视图页**（`drillView: true` 的那几页，`docs/REPORT-DRILL-VIEWS-PLAN.md` §7.2）。
   *  容器那一节那颗「在容器里展示哪份视图」的单选就列它。缺省空表 = 一句「先在页签那排新建一个」。 */
  views?: readonly ReportViewRef[]
  /** 本报表的**正文页**（D2 跳转那一栏的目标页候选）。判据不在面板里再写一遍：上层传的就是
   *  `visiblePages` 那一份（视图页**不在内**——跳过去会被 sidecar 判成 `JUMP_TO_VIEW`：
   *  视图是某张卡的投影，不在正文里）。缺省空表 = 一句「这份报表没有别的页可跳」。
   *  **自己那一页照样在候选里**：「点一格跳到本页另一张卡」是正经用法（方案 §1 第②类）。 */
  pages?: readonly ReportPage[]
  /** 本报表的筛选器（`report.filters`）。**对比卡那档「同期」靠它判能不能选**：同期对照是把
   *  那条日期窗平移一个周期再归并一次，没有窗就没有「上一期」（见 `ReportBaseline` 的 `period`）。
   *  这里只读它的 `control`，所以传的是原样那一份、不做拷贝。 */
  filters?: readonly ReportFilter[]
  /** 选中的是个**窗口**时：它现在的**外框**（栅格单位）。面板要拿它报尺寸，也要用它算
   *  「在这个框里还剩几行」——「标题栏行数」那几个档位是**按框高**判可不可选的。
   *  缺省（不是窗口）不传。 */
  panelLayout?: ReportLayout
  /** 这个窗口底下有几张**卡片**（`report-panels.panelChildrenOf`，嵌套窗口与子卡都在内）。
   *  只报数：它决定了删窗口那句确认里写「连同 N 张卡片一起删」。 */
  panelCards?: number
  /** 改窗口的**样子**（标题 / 标题栏行数 / 内边距 / 底色 / 边框）。走 `report-design.setPanelStyle`：
   *  那是「只写非缺省那一侧」的唯一实现（点开又点关要回到逐字节相同的定义）。
   *  **不复用 `onChange`**：那条路是 `patchComponent` 的浅合并，写不出「等于缺省就把键删掉」这条规矩。 */
  onPanelStyle?: (patch: Partial<ReportPanel>) => void
  onChange: (patch: Partial<ReportComponent>) => void
  onQueryChange: (query: DatasetQuerySpec) => void
}

export function ReportPropertyPanel(props: ReportPropertyPanelProps) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const { comp, fields, state, issues } = props
  /** **写卡片头**（大标题 / 小标题 / 对齐）——用户口径 2026-10-14。
   *  🔴 **清除 = 删键**（本仓口径）：某一项写成空串就把它从 `head` 上删掉；三项都没了
   *  **连 `head` 整棵一起删** —— 那正是「整棵不写 = 今天的样子」（存量定义零风险）。 */
  const setHead = (patch: Partial<ReportHead>) => {
    const next: ReportHead = { ...comp.head }
    for (const [k, v] of Object.entries(patch)) {
      if (v) (next as Record<string, unknown>)[k] = v
      else delete (next as Record<string, unknown>)[k]
    }
    props.onChange({ head: Object.keys(next).length ? next : undefined })
  }
  const q = comp.data?.query
  const outCols = outputMeasureColumns(state?.result)
  /** 条件格式的候选列（§22.10 G4）。**对比卡走的是另一套取址**：规则平时按输出列名写，而这张
   *  卡上的差额与差额率是现算的、没有输出列名，本期/对照那两列又随对照那一档换来源
   *  ——所以那张卡一律按**保留列键**解（`report-compare.COMPARE_VALUE_KEYS`），印出来的是
   *  那四档的中文列名（与表头同一批键，不是新文案）。**其余各型两半相同**（印列名本身），
   *  所以只有对比卡这一支是特例。 */
  const formatCols =
    comp.type === 'compare'
      ? COMPARE_VALUE_KEYS.map((k) => ({ value: k as string, label: t(`ai.report.compare.${k}`) }))
      : outCols.map((c) => ({ value: c, label: c }))
  /** 日期格式（A5）的候选列 = 结果里的**日期列**（`dateLike`，判据在 sidecar 的
   *  `semantic.is_date_like`，看值不看列名）。与 `outCols` 并列：那一份是数值列，这一份是日期列，
   *  两节格式器各念各的。 */
  const dateCols = outputDateColumns(state?.result)
  /** 表格的**输出列全清单**（T6 那排显隐开关念的）：维度在前、指标在后，与表里印的顺序一致
   *  ——所以直接取结果里的 `columns`，而不是拿 `query` 自己拼一遍（对象的维度会造出
   *  `订单日期月` 这种语义层名字，拼法只有 sidecar 的 `_dim_sql` 一处）。
   *
   *  定义里**已配过但这次没取到的**列名一并接在后面：那一格的开关得有个地方能关回去
   *  （见 `TableFields` 的注释）。放最后是为了不打乱输出列本身的顺序。 */
  const tableCols = [
    ...new Set([
      ...(state?.result?.columns ?? []).map((c) => c.name),
      ...Object.keys(comp.table?.columns ?? {}),
    ]),
  ]
  /** 透视（A2）列轴的候选 = 结果里的**维度列**。只取结果里那些（理由与 `tableCols` 同一条：
   *  对象形态的维度会造出 `订单日期月` 这种语义层名字，拼法只有 sidecar 的 `_dim_sql` 一处）。
   *  **定义里那个已配过的列轴名不在这里补**：它在 `TableFields` 里补——那一处才知道要不要补
   *  （名字若还在 `dims` 里就不该重复），而且那是它唯一能被清掉的地方。 */
  const dimCols = (state?.result?.columns ?? []).filter((c) => c.role === 'dimension').map((c) => c.name)
  /** 这张表是不是**明细态**（`query.mode:'detail'`）。整张面板都跟着它变：指标那一节整块不见
   *  （明细没有指标），合计/小计/下钻三样收起（各有一条存不下去的理由，见
   *  `report-design.setDetailMode`），维度那一节从「分组轴」变成「这张表要哪几列」。
   *  **只有 table 有用**：别的型上写着 mode 是存不下去的（sidecar 报 `MODE_NOT_TABLE`）。 */
  const detail = comp.type === 'table' && isDetail(comp)
  /** 受字段清单驱动的下拉挂上转圈：等 sidecar 首次全表扫描那几秒里，点开至少知道是在等 */
  const fieldsLoading = props.fieldsStatus === 'loading'
  /** 「插入变量」要拿到底层 textarea 才能把 token 插在光标处（不是追加到末尾） */
  const textRef = useRef<GetRef<typeof Input.TextArea>>(null)

  /** 这张卡片现在绑的是哪一份源。**缺省 = 第一份源**（存量文档里没有这个键）。 */
  const boundSource = props.sources?.length ? comp.data?.source ?? props.sources[0] : undefined
  /** 「数据源」下拉的候选。**只要这份报表还留着一份源就给**。
   *
   *  🔴 **2026-10-09 用户：「组件数据源无论几个都要始终显示」** —— 从前这里是
   *  `if (ids.length < 2 && !孤儿) return null`：**单源报表里这一项整行不画**，理由是「只有一份
   *  源，没得挑」。可它同时也是**这一行的状态**：这张卡片绑的是哪一份源、绑的那份还在不在，都
   *  写在它上面。藏起来之后，同一张卡的「数据」那一块在单源与多源报表里长得不一样——作者加进
   *  第二份源的那一刻，会看见一个从没见过的字段冒出来。
   *  一份源都没有时仍然不画（那一列没有东西可显示，右栏这时说的是「先选一份数据源」）。
   *  单源时下拉只有一个选项、点了也换不了什么，但**选项上写着那份源的名字**——它读作读数。
   *
   *  **单源但卡片绑着一份已经删掉的源**（绑了个空 id）照旧给：那正是它唯一能被救回来的地方，
   *  藏起来就等于让人只能删掉这张卡片。 */
  const sourceOptions = (() => {
    const ids = props.sources ?? []
    if (!ids.length) return null
    return [
      ...ids.map((id) => ({ value: id, label: id })),
      // 绑着的那份已经不在了：**把它自己列出来**（灰着），下拉框里才不会只剩一个光秃秃的 id
      ...(boundSource && !ids.includes(boundSource)
        ? [{ value: boundSource, label: `${boundSource}${zh ? '（已删除）' : ' (deleted)'}`, disabled: true }]
        : []),
    ]
  })()

  /** 「数据源」那一行的 ⓘ 里说哪几句。**可能一句都没有**（单源、也没绑丢）——那时连 ⓘ 都不画：
   *  `Field` 认的是 `hint` 的真假，塞一个空的 `<span>` 进去它会画出一颗点开没内容的 ⓘ。 */
  const sourceHintLines = [
    // 「换源会重绑」只在**真能换**的时候说：单源时这一列只有一个选项，那句解释的是做不到的事
    (sourceOptions?.length ?? 0) > 1
      ? t('ai.report.design.panel.sourceHint', {
          defaultValue: zh ? '换源会按新表的字段重绑这张卡片的查询。' : 'Switching re-binds this card’s query to the new source.',
        })
      : '',
    // **绑的源被删了**（`orphan`）也在这颗 ⓘ 里（2026-09-25：屏幕上不放提示文案）：
    // 那句说的是「保存会被拒」，是这一颗下拉的现状，悬停仍看得到。
    props.fieldsStatus === 'orphan'
      ? t('ai.report.design.panel.sourceGone', {
          defaultValue: zh
            ? '这张卡片绑的数据源已被删除，保存会被拒。请在上面选一份源，或到左边添加一份。'
            : 'The data source this card was bound to has been removed; saving will be rejected. Pick one above, or add a source on the left.',
        })
      : '',
  ].filter(Boolean)

  const patchQuery = (patch: Partial<DatasetQuerySpec>) => props.onQueryChange({ ...(q ?? {}), ...patch })

  /** 这张卡的**下钻参数口径**（`docs/REPORT-DRILL-VIEWS-PLAN.md` §5.4）。缺省 = 三样全吃；
   *  三样全真时把整个键删掉——不写这个键的定义与加这个功能之前**逐位相同**，
   *  而不是留一个三个 true 的空对象在 JSON 里（`patchComponent` 见 undefined 删键）。 */
  const drillParams = {
    click: comp.drillParams?.click !== false,
    filters: comp.drillParams?.filters !== false,
    path: comp.drillParams?.path !== false,
  }
  const setDrillParams = (patch: Partial<typeof drillParams>) => {
    const next = { ...drillParams, ...patch }
    props.onChange({
      drillParams: next.click && next.filters && next.path ? undefined : next,
    })
  }
  /** **跟随者那几张卡**（指标卡 / 文本块）的下钻开关（用户 2026-09-25：「指标卡和对比卡
   *  的下钻没有开关」）。它们**不发起**下钻（`COMPONENT_KINDS` 里 `drill: false`：查询没有维度、
   *  没有可点的格子），所以这一颗管的是**跟不跟随**——与表/图那颗「启用下钻」是同一颗控件、
   *  不同的判据。
   *
   *  **对比卡 2026-09-28 从这一组搬走**（§22.10 G1）：它行标签那一格就是取值点、能发起下钻了，
   *  所以跟着表/图走 `DrillFields`。但用户点名要的那颗开关**没丢**——阶梯没铺时（`drillOn` 假）
   *  块身里放的就是它，取的是同一把键、同一个 `followOn` / `setFollow`（见那一处）。
   *  换句话说：`followOn` 这一条判据今天有三家用（KPI / 文本块 / 阶梯还没铺的对比卡）。
   *
   *  **开/关各自写什么**：关 = 写一份三样全 false 的 `drillParams`（这张卡固定成一张基线卡，
   *  读者怎么钻它都不动，sidecar 认这个形状）；开 = 把**关之前**那一份原样写回（本会话缓冲里存着，
   *  存的是 `undefined` 就是「三样全跟随」= 删键）。缓冲**按卡片 id 认人**：面板不随选中卡片重新
   *  挂载，光存一份的话，A 卡存下的会被写进 B 卡。 */
  const [followBack, setFollowBack] = useState<{ id: string; params: ReportComponent['drillParams'] } | null>(null)
  const followOn = drillParams.click || drillParams.filters || drillParams.path
  const setFollow = (on: boolean) => {
    if (on) {
      props.onChange({ drillParams: followBack && followBack.id === comp.id ? followBack.params : undefined })
      setFollowBack(null)
      return
    }
    setFollowBack({ id: comp.id, params: comp.drillParams })
    props.onChange({ drillParams: { click: false, filters: false, path: false } })
  }
  /** 这张卡**现在钻不钻**（`levels.length > 0`，与 `DrillFields` 里那颗开关同一个判据）。
   *  「下钻参数」那一节跟着它显示/隐藏——用户 2026-09-23 的口径。**只对真有那颗开关的卡片**
   *  （表格 / 图表 / 对比卡）生效；跟随者那两张（指标卡 / 文本块）用的是 `followOn` 那一条判据
   *  （见 `setFollow`——它们不发起下钻，开关管的是「跟不跟随」）。对比卡**两条判据都用**：
   *  铺了阶梯看这一条，没铺时看 `followOn`（见 `DrillFields` 的块身）。 */
  const drillOn = drillLevelsOf(comp).length > 0

  /** 文本块的样式写穿。**只留非默认值**，五个都回默认就把整棵删掉（`patchComponent` 见 undefined
   *  删键）—— 否则每张文本块都挂着一个空对象，存下去的 JSON 里全是噪音。 */
  const setTextStyle = (patch: ReportTextStyle) => {
    const cur = { ...(comp.textStyle ?? {}), ...patch }
    const next: ReportTextStyle = {}
    if (cur.tier && cur.tier !== 'body') next.tier = cur.tier
    if (cur.align && cur.align !== 'left') next.align = cur.align
    if (cur.valign && cur.valign !== 'top') next.valign = cur.valign
    if (cur.boxed) next.boxed = true
    // `rich`（§22.6）同理：**开着才写**。关掉那一刻整棵里若只剩它，`cur.rich` 是 false、不进
    // `next`，键就跟着整棵一起没了——正是我们要的（`false` 与「没写」在渲染上同义）。
    if (cur.rich) next.rich = true
    props.onChange({ textStyle: Object.keys(next).length ? next : undefined })
  }

  /** 在光标处插入一个占位符。拿不到 ref（还没挂上）就退化成追加到末尾——总比点了没反应强。 */
  const insertVar = (token: string) => {
    const el = textRef.current?.resizableTextArea?.textArea
    const s = comp.text ?? ''
    const at = el?.selectionStart ?? s.length
    const end = el?.selectionEnd ?? at
    props.onChange({ text: s.slice(0, at) + token + s.slice(end) })
    // 这一帧 DOM 里的 value 还是旧的（React 还没重渲），光标得等下一帧再摆
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      el.setSelectionRange(at + token.length, at + token.length)
    })
  }

  const rows = (q?.measures ?? []).map(rowsOfMeasure)
  /** **指标行占掉的物理列**（互斥用）：维度下拉要把这些列排掉。
   *  `ref` 的名字在新模型里就是表头；老模型/算式由 `measureColumnsOf` 逐个认。 */
  const measureDims = new Set(rows.flatMap((r) => measureColumnsOf(r, fields)))
  /** 拖拽用的两组键（纯函数，几行，每帧算一次不贵） */
  const measureIds = rowIds(rows)
  const setRows = (next: MeasureRow[]) => patchQuery({ measures: next.map(measureOfRow) })

  /** 维度下拉念的是**真实物理列**。2026-10-17 起语义层的维度清单也只交表头；缺省（老
   *  sidecar 拿不到 `columns`）时退回那份语义维度名：比空清单强，至少存量能接着编。 */
  const columnNames = fields?.columns ?? (fields?.dimensions ?? []).map((d) => d.name)
  /** 哪些列能当日期用。粒度控件只对它们出现（判据看值不看列名，来自 sidecar 的画像）。 */
  const dateLike = new Set(fields?.dateLikeColumns ?? [])
  /** 哪些列能分桶（数值列）。**与粒度控件抢同一个位置、但两者不会同时出现**：日期轴分不了桶，
   *  数值列也换不了粒度——这一行的第二格于是只有一颗控件，正好也对应 sidecar 那条
   *  `BIN_WITH_TRANSFORM`（同一个维度不能既分桶又换粒度）。 */
  const numeric = new Set(fields?.numericColumns ?? [])
  /** 排序候选。整块排序共用一份（每行各算一遍没意义），组内不重复见 `unusedValues`。
   *  **明细态只给列**：那张表的输出列就是 `dimensions` 那一批，而 `sortCandidates` 里那串
   *  语义层指标名在明细态**一条都不是输出列**（选了就是 `UNKNOWN_FIELD`，保存当场红）。
   *  列表本行的现有值不在候选里也照样显示（`unusedValues` 兜着），切过来时被过滤掉的那几条
   *  已经不在 `query.sort` 里了（见 `report-design.setDetailMode`）。 */
  const sortCand = detail
    ? (q?.dimensions ?? []).map((d) => (typeof d === 'string' ? d : d.column))
    : sortCandidates(q, rows, fields)

  const [dimRows, commitDims] = usePendingRows<DimRow>((q?.dimensions ?? []).map(rowsOfDim), dimComplete, (kept) => {
    const dims = kept.length ? kept.map(dimOfRow) : undefined
    const levels = drillLevelsOf(comp)
    // 阶梯的前 n 层**就是轴**（§3.2）：在轴上换了一列，存着的 `levels[0]` 还写着旧列，那份定义
    // 当场作废（sidecar 的 `DRILL_LEVEL_MISMATCH`）。跟着重盖开头、只留作者策展的那截尾巴。
    // **没声明过阶梯的卡片不因为改了维度就长出一条来**——盖不盖是作者（或 AI）的决定。
    // 写回的是**步骤表**（真源，`REPORT-DRILL-MODES-PLAN.md` §2）：逐步保留同名那一步的方式与
    // 步内配置，否则在轴上换个列就会把作者配的抽屉成员/链尾视图一起抹掉。
    const drill = levels.length
      ? {
          drill: {
            steps: drillStepsForLevels(normalizeDrill(comp), drillSyncPrefix(drillDimsFloor(comp), dims, levels, fields?.dimensionKinds, headModeOf(comp))),
          },
        }
      : null
    // **一次调用落两处**：`onChange` 与 `onQueryChange` 各自拿 props 里那份 `draft` 造新文档
    // （`ReportDesigner.update` 不是函数式更新），连调两次的话后一次会拿旧的 draft 覆掉前一次，
    // 表现就是「改了维度、阶梯没跟上」。
    props.onChange({ data: { ...(comp.data ?? {}), query: { ...(q ?? {}), dimensions: dims } }, ...(drill ?? {}) })
  })
  // 维度这一列的拖拽键。**行本身没有 id**（协议里维度就是按位置存的），键由 `rowIds` 从内容推——
  // **不能用下标**：那会让 dnd-kit 拖完把行动画送回原位（见 `rowIds` 那段注释）。
  const dimIds = rowIds(dimRows)
  /** **维度行占掉的物理列**（互斥的另一半）：指标下拉要按它排掉已经当维度用的列。 */
  const dimensionCols = new Set(dimRows.map((r) => r.column).filter((c): c is string => !!c))
  /** 「+ 加指标」的候选：排掉维度用掉的列（`firstFree` 再排掉已经用掉的指标名）。 */
  const addableMeasures = (fields?.measures ?? [])
    .filter((m) => !dimensionCols.has(m.column ?? m.name))
    .map((m) => m.name)
  const [filterRows, commitFilters] = usePendingRows<FilterRow>(q?.filters ?? [], filterComplete, (kept) => patchQuery({ filters: kept }))
  const [sortRows, commitSorts] = usePendingRows<SortRow>(q?.sort ?? [], sortComplete, (kept) => patchQuery({ sort: kept }))

  /** A3 那两个算子（「只看前 N」/「指标筛选」）现在配着吗，以及它们与**表尾那两颗开关**的互斥。
   *
   *  「配着没有」的判据是**键在不在**（面板只写有值的键，关掉时整个键删掉），与 sidecar 那边
   *  同一把尺子（`report_schema._validate_measure_filter` 的 `is not None`）。`having` 空数组
   *  单独判一下：`[]` 在 schema 那边是错（`BAD_HAVING`），面板从不写它、但手改的 JSON 里可能有。
   *
   *  三颗开关散在本块两处（「只看前 N」在我这儿、合计/小计在下面），所以「谁挡着谁」在这一处
   *  算清，底下各处读一次即可。 */
  const topN = q?.topN
  const having = q?.having ?? []
  const topNOn = !!topN
  const havingOn = having.length > 0
  const totalsOn = comp.totals === true
  const subtotalsOn = comp.subtotals === true

  /** 本卡的指标**输出列名**。`topN.measure` / `having[].measure` 必须是其中之一——sidecar 按
   *  `plan` 的输出列判（不是「这个名字在语义层里存在」：语义层有、但这张卡没取，归并层就算不出
   *  它，那个算子会**静默退化**成「这张表没排序」）。用 `measureLabel` 推而不是读结果里的列：
   *  数还没取回来时也得有得选。 */
  const measureOpts = rows.map(measureLabel).filter(Boolean)
  /** 这一条下拉**值不值得画**：卡片只有一个指标、而配的就是它——点开只有当前这一项，用户只会
   *  觉得「这个下拉选不动」（2026-09-27 报的「只看 N 行打开后，左侧下拉无法选择」，现场是
   *  一张单指标的图表：`measureOpts` 恰好一项，与 `topN.measure` 又是同一个名字）。
   *  与数字格式/日期格式那两处同款处置（指标卡没有「哪一列」可配时整颗下拉不画）。
   *  配的那个值**已经不在指标里**（空、或那条指标被删了）时照画——那时下拉是唯一的修法。 */
  const noPick = (cur?: string) => measureOpts.length === 1 && cur === measureOpts[0]
  /** 整组出不出：取数的型 + 非明细（明细没有指标，schema 也拒）+ **有指标可选**（一个都没有就
   *  没得配）。**已经配着的照样出**——存量文档里那个值得有个地方能删掉。 */
  const measureFilterOn = takesData(comp.type) && !detail && (measureOpts.length > 0 || topNOn || havingOn)

  const setTopN = (next?: NonNullable<DatasetQuerySpec['topN']>) => patchQuery({ topN: next })
  const setHaving = (next: NonNullable<DatasetQuerySpec['having']>) =>
    // 最后一条删掉时**整个键删掉**（不是写 `[]`）：空数组在 schema 那边是错
    patchQuery({ having: next.length ? next : undefined })
  const patchHaving = (i: number, patch: Partial<NonNullable<DatasetQuerySpec['having']>[number]>) =>
    setHaving(having.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  /** 三对互斥在这一处的结论：**关着的那颗**报出「谁挡着它」（开着的那颗永远可动）。 */
  const hintHavingWithTotals = t('ai.report.design.panel.havingWithTotals', {
    defaultValue: zh
      ? '「指标筛选」筛掉的行不进表尾合计，底下那行就成了筛后的数——两个口径同屏，读者分不出它是谁的和。两个只能留一个。'
      : 'Rows dropped by a measure filter do not enter the totals row, so that row becomes a post-filter number. Keep only one of the two.',
  })
  const hintHavingWithSubtotals = t('ai.report.design.panel.havingWithSubtotals', {
    defaultValue: zh
      ? '分组小计是按当前筛选结果重算的，它不知道「指标筛选」——同一张表上会出现「上面几行的和与下面那行的和不相等」。两个只能留一个。'
      : 'Subtotals are recomputed over the filtered rows and know nothing about the measure filter — the rows above and the subtotal below would disagree. Keep only one.',
  })
  const hintTopNWithTotals = t('ai.report.design.panel.topNWithTotals', {
    defaultValue: zh
      ? '「只看前 N」截掉的那些组不进表尾合计：明细只有 N 行，底下那行却是全表的数。两个只能留一个。'
      : 'Groups cut by Top N do not enter the totals row: the body has N rows while the bottom line sums everything. Keep only one.',
  })
  /** 「前 N 组」得先有**组**。没有分组维度时整份取数就一行，取前 N 组与不取是同一个结果
   *  （`report-dataset` 的 `reduceComponent` 按 `dims` 分组，零维度只有一组）——与表尾合计那条
   *  「标了也不会多出任何东西」同一条口径：**置灰并说明**，比让人拨一下看不见变化强。
   *  指标卡天然落在这一档（它的查询没有维度），用户 2026-09-27 正是在上面拨的这颗开关。 */
  const hintTopNNeedsDim = t('ai.report.design.panel.topNNeedsDim', {
    defaultValue: zh
      ? '**「前 N 组」要先有「组」**：这张卡没有分组维度，取前 N 组与不取是同一个结果。先去上面「维度」里加一个。'
      : '**Top N needs groups**: this card has no grouping dimension, so taking the top N returns exactly the same rows. Add a dimension under Dimensions above first.',
  })
  const blockedTopN = blockedHint(topNOn, [dimRows.length === 0, hintTopNNeedsDim], [totalsOn, hintTopNWithTotals])
  const blockedHaving = blockedHint(havingOn, [totalsOn, hintHavingWithTotals], [subtotalsOn, hintHavingWithSubtotals])
  const blockedTotals = blockedHint(totalsOn, [topNOn, hintTopNWithTotals], [havingOn, hintHavingWithTotals])
  const blockedSubtotals = blockedHint(subtotalsOn, [havingOn, hintHavingWithSubtotals])

  const setFilter = (i: number, patch: Partial<FilterRow>) =>
    commitFilters(filterRows.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const setSort = (i: number, patch: Partial<SortRow>) => commitSorts(sortRows.map((x, j) => (j === i ? { ...x, ...patch } : x)))

  /** 那张卡的名字。「下钻」一词分两处用（表/图那张卡的标题栏、KPI/文本块那张卡）——它是**一个
   *  名字**，所以只取一次词（两处各取一次，改文案时就得记得改两处）。 */
  const drillCardTitle = t('ai.report.design.panel.drill', { defaultValue: zh ? '下钻' : 'Drill-down' })

  /** 「参数」这一节：这张卡吃哪几样下钻参数。**表与图开着下钻时**挂在路径那几行下方
   *  （由 `DrillFields` 收进块身）；**KPI 与文本块没有那颗开关**，这一节就是它们那张「下钻」卡的
   *  全部——文本块的 `{点击值}` 正是它管的那一样，藏起来就等于把「让这段文字跟着下钻走」从界面上
   *  抹掉。所以它是**一个节点、两处挂载**，不是两套写法（挂载点与显隐判据见下面那张卡）。
   *
   *  **三样各一条胶囊、开关贴右端**（用户 2026-09-23 的口径，「多选换成开关放在右侧」）：从前它们
   *  是三个 `Checkbox` 竖着摞，勾选框与它管的那个词挤在同一行左端，三条读下来是「打了勾的一列字」；
   *  开关把「开/关」摆到右端**对齐成一列**，扫一眼就知道哪几样吃着。形体在 kit 的 `SwitchPill` 里。 */
  const drillParamsField = (
    <Field
      label={t('ai.report.design.panel.params', { defaultValue: zh ? '参数' : 'Parameters' })}
      hint={t('ai.report.design.panel.paramsHint', {
        defaultValue: zh
          ? '这张卡吃哪几样下钻参数；全开 = 与画布上的卡片一样跟着走'
          : 'Which drill parameters this card follows; all on = it follows along like any other card',
      })}
    >
      <RowStack>
        <SwitchPill
          label={t('ai.report.design.panel.paramClick', { defaultValue: zh ? '跟随点击值' : 'Follow the clicked value' })}
          checked={drillParams.click}
          onChange={(v) => setDrillParams({ click: v })}
        />
        <SwitchPill
          label={t('ai.report.design.panel.paramFilters', { defaultValue: zh ? '跟随筛选条件' : 'Follow the filters' })}
          checked={drillParams.filters}
          onChange={(v) => setDrillParams({ filters: v })}
        />
        <SwitchPill
          label={t('ai.report.design.panel.paramPath', { defaultValue: zh ? '跟随下钻路径' : 'Follow the drill path' })}
          checked={drillParams.path}
          onChange={(v) => setDrillParams({ path: v })}
        />
      </RowStack>
    </Field>
  )

  /** 校验器打回给这张卡的错误。**按字段归并**（`lib/report-issues.issueGroups`：同一个字段常
   *  一次报好几条，协议里那些约束是逐条独立判的），从前每条各印一遍字段名，三条错就是三行
   *  同一个词开头。右栏数据源那一行上那枚标念的也是这一套（同一份实现）。
   *
   *  **提到了早返回之前**：`panel` 与版式件那三个也走早返回，而它们同样会被校验器打回
   *  （「分隔线粗细要 1–8」这类），错误要是只长在下面那一支里，那几种卡片就是**改不动也
   *  看不见为什么**。 */
  const issuesBlock = issues.length ? (
    <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.label }}>
      {issueGroups(issues).map(([field, msgs]) => (
        <Hint key={field} tone="danger">
          {field}：{msgs.join('；')}
        </Hint>
      ))}
    </div>
  ) : null

  // 选中的是**窗口**（`type:'panel'`）：整张面板只有窗框那一节。
  // **早返回而不是塞一支进下面那一大串**：窗口不取数、没有 query、没有图型/文本/表格那些节，
  // 那些分支对它全是死的——留在同一串里只会让人以为它们也适用于窗口（`one-entry-one-editor`：
  // 一个东西一个编辑器，别让人在两处找同一件事）。早返回落在所有 hook 之后，调用顺序不受影响。
  if (comp.type === 'panel') {
    return (
      <PanelSection
        comp={comp}
        rect={props.panelLayout}
        cards={props.panelCards ?? 0}
        filters={props.filters}
        onStyle={props.onPanelStyle}
        issues={issuesBlock}
      />
    )
  }

  // 版式件那三个（分隔线 / 标题条 / 占位）：**不取数**，与窗口同一档走早返回。
  // 判据与窗口那条一模一样：数据/筛选/下钻三张卡对它们全是死的，sidecar 那边
  // `_reject_layout_keys` 也会把这十七个键当场拒掉——面板上就不该给出按下会红的控件。
  // 三个之间**只有「型上那几个字段」不同**，所以是同一支里再分三路，不各开一个早返回。
  if (comp.type === 'divider' || comp.type === 'heading' || comp.type === 'spacer') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.block }}>
        {issuesBlock}
        <LayoutFields comp={comp} onChange={props.onChange} />
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.block }}>
      {issuesBlock}

      {comp.type === 'text' ? (
        <>
          {/* 正文那颗「插入变量」挂在**标注行右侧**（从前它是自己一个 `Field`，夹在字号与对齐之间
              读起来像一项设置）。它是一颗**动作**不是取值——点一下就插，没有「当前选中哪个」，
              所以不控值。

              **它是一颗 16px 的文字键，不是下拉**（用户 2026-09-27：「文本组件输入框距离上方间距
              要统一」）：标注行的高度是 16（12px 的字正好一行），挂在它右边的动作撑高这一行，
              下面那颗控件就跟着往下掉——从前这里是一枚 antd 小号 Select（24 高），正文那格因此比
              同一栏的「字号」「对齐」低 8px（实测：标注行 24 vs 16，标注底到控件顶两处都是 4）。
              改成 `link` 键并把高度钉回 16 之后，那一行与别的字段一样高。
              **另一条路是把标注行钉成 16、让 24 的控件上下各溢出 4**——几何上等价，但溢出来的
              4px 正好把下拉的下边框压在正文框的上边框上，两个框共了一条边（那颗只有 90px 宽，
              于是那条边一截双一截单）；`RowWide` 那段注释里已经否过一次「两个控件共用一条边」。
              所以改的是**动作的形状**，不是那一行的算法。 */}
          <Field
            label={t('ai.report.design.panel.text')}
            action={
              <Dropdown
                trigger={['click']}
                /* 🔴 **右锚定**（2026-10-11 补）：这一颗与导出那一颗同一个病 —— 默认的 `bottomLeft`
                   让浮层掉进「零宽容器 + 左偏移」那条算不出可用宽度的路，菜单被挤成 **67 宽、780 高**，
                   八个名字全部折成两行。真机读数与根因见 `artifact-export.tsx` 的 `RailExportMenu`。 */
                placement="bottomRight"
                menu={{
                  items: TEXT_VAR_TOKENS.map(({ key, token }) => ({
                    key: token,
                    // **兜底用 token 自己那两个字**（`{点击值}` → `点击值`），不是另写一份词表：
                    // 这个标签与插进正文的那两个字**必须是同一个词**，两处各写一份的话，翻译
                    // 改一处就漂了。后四个占位符是**运行时变量**（读者点一下才填得上），语言包
                    // 里长期只有前四个 ⇒ 那一半在下拉里印出来的是一枚键名（用户 2026-09-27 报的
                    // 正是这个，见 `report-text.ts` 那张词表）。键已经补进两份语言包，兜底留着
                    // 是因为翻译没跟上的语言那边，一枚英文名对不上正文里的 `{点击值}`。
                    label: `${t(`ai.report.design.textVar.${key}`, { defaultValue: token.slice(1, -1) })} ${token}`,
                  })),
                  onClick: ({ key }) => insertVar(key),
                }}
              >
                <Button type="link" size="small" style={{ height: 16, padding: 0, fontSize: 12, flex: 'none' }}>
                  {t('ai.report.design.panel.insertVar')}
                  <CaretDownOutlined style={{ fontSize: 9 }} />
                </Button>
              </Dropdown>
            }
          >
            <Input.TextArea
              ref={textRef}
              rows={5}
              value={comp.text ?? ''}
              onChange={(e) => props.onChange({ text: e.target.value })}
            />
          </Field>
          {/* 富文本（`§22.6`）**紧跟在正文下面**：它改的是**正文那串字怎么读**（`**` 是强调、
              `\n` 是分段），不是这块文字长什么样——摆到档位/对齐那几项中间会被读成又一条样式。
              开关**独独占一行**（`SwitchRow` 是这个面板里开关的唯一形状），label 就是它的名字。 */}
          <SwitchRow
            label={t('ai.report.design.panel.textRich', { defaultValue: zh ? '段落与强调' : 'Paragraphs & emphasis' })}
            checked={comp.textStyle?.rich === true}
            hint={t('ai.report.design.panel.textRichHint', {
              defaultValue: zh
                ? '开：换行分成段落、段间留空，**两个星号**之间的字加粗。关：整串字原样印出来——存量报表里写过的 ** 会当场变粗，所以默认关着。'
                : 'On: line breaks become paragraphs with spacing, and text between **double asterisks** is bold. Off: the text prints as-is — any ** already in existing reports would turn bold, hence off by default.',
            })}
            onChange={(rich) => setTextStyle({ rich })}
          />
          <Field label={t('ai.report.design.panel.textTier')}>
            <Select
              size="small"
              style={WIDE}
              value={tierOf(comp)}
              onChange={(tier) => setTextStyle({ tier })}
              options={TEXT_TIER_ORDER.map((v) => ({ value: v, label: t(`ai.report.design.textTier.${v}`) }))}
            />
          </Field>
          <Field label={t('ai.report.design.panel.textAlign')}>
            <Segmented
              size="small"
              block
              value={alignOf(comp)}
              onChange={(v) => setTextStyle({ align: v as ReportAlign })}
              options={TEXT_ALIGN_ORDER.map((v) => ({ value: v, label: t(`ai.report.design.textAlign.${v}`) }))}
            />
          </Field>
          <Field label={t('ai.report.design.panel.textValign')}>
            <Segmented
              size="small"
              block
              value={valignOf(comp)}
              onChange={(v) => setTextStyle({ valign: v as ReportVAlign })}
              options={TEXT_VALIGN_ORDER.map((v) => ({ value: v, label: t(`ai.report.design.textValign.${v}`) }))}
            />
          </Field>
          <SwitchRow
            label={t('ai.report.design.panel.textBoxed')}
            checked={comp.textStyle?.boxed === true}
            onChange={(boxed) => setTextStyle({ boxed })}
          />
        </>
      ) : comp.type === 'image' ? (
        /* 图片块（T7）**不画那四个块**：数据/筛选/下钻对一张图都不成立（它不取数、不筛、不钻），
           而样式块里能改的只有「怎么铺」与「替代文字」两条——为两条字段支起四张卡，读起来像
           这里缺了东西。它是一支**自己的面板**，与文本块同一档：型上有什么字段就摆什么。 */
        <ImageFields comp={comp} onChange={props.onChange} />
      ) : (
        <>
          {/* 四个块（§7.1）：**数据**＝这张卡自己算出来的东西，**样式**＝只改它长什么样，
              **筛选**＝什么能进来，**下钻**＝读者点下去会发生什么。块头是一条标题栏 + 右侧动作位，
              底下一整条分割线，不折叠；边界由 `Block` 那张卡片给（从前的组头只是一行粗体字，
              与字段标注分不开）。
              后两块**从前同住一只叫「交互」的块**，2026-09-23 按用户口径拆成两张卡（理由与
              跟着去掉的那两处重复标注写在下面各自的位置上）——于是这里从三块变四块。
              块内字段的相对顺序、出现条件、写回路径与搬运前**一字不改**；跟着块挪位置的只有四处：
              `totals` / `subtotals` 从「数字格式」下面挪到「数据」块末尾（它们是**成本开关**，
              摆在样式块里会被读成免费的显示选项），`format` / `numberFormats` 挪进「样式」块。
              哪个块在这张卡的型上一个字段都没有就不画这一块——今天进这一支的只有 table / chart / kpi，
              四块都至少有一个字段，所以没有条件判断；将来真出现空块，在块头那行加判据。 */}
          <Block label={t('ai.report.design.group.data', { defaultValue: zh ? '数据' : 'Data' })}>
          {/* 数据源：**放第一项**——它决定下面整张面板里的下拉都列些什么，摆在字段后面等于让
              用户先在一堆别的源的列名里挑完，再往下发现挑错了源。 */}
          {sourceOptions ? (
            /* 那几句解释（换源会**按新源的字段重绑这条查询**，以及「绑的源被删了」）进的是标题旁
               那颗 ⓘ：它们是**解释 + 现状**，不是要人动手的事，常驻在屏幕上就是每看一次面板读一遍。
               说哪几句由 `sourceHintLines` 定——单源时那句「换源会重绑」自动退场（没得换）。 */
            <Field
              label={t('ai.report.design.panel.source', { defaultValue: zh ? '数据源' : 'Source' })}
              hint={
                sourceHintLines.length ? (
                  <span style={{ whiteSpace: 'pre-line' }}>{sourceHintLines.join('\n')}</span>
                ) : undefined
              }
            >
              <Select
                size="small"
                style={WIDE}
                value={boundSource}
                onChange={props.onSourceChange}
                options={sourceOptions}
              />
            </Field>
          ) : null}

          {/* 三个**状态**（绑的源被删了 / 一个源都没有 / 取数失败）原来各是一句常驻小字，2026-09-25
              全部撤下屏幕（用户：「配置面板中所有的提示文案全部删除掉，鼠标 hover 的 tips 除外」）：
              前两条进了上面那颗「数据源」的 ⓘ；第三条是**取数失败**那一支，它带一个动作（重试），
              动作留着，那句话挂在按钮自己的 hover 上——**屏幕上没有文案，信息一条没少**。 */}
          {props.fieldsStatus === 'failed' ? (
            <div
              style={{
                ...BOX,
                display: 'flex',
                flexDirection: 'column',
                gap: GAP.row,
                border: '1px solid #ffccc7',
                background: '#fff2f0',
              }}
            >
              <Tooltip title={t('ai.report.design.panel.fieldFailed')}>
                <Button size="small" onClick={props.onRetryFields} style={{ alignSelf: 'flex-start' }}>
                  {t('ai.report.design.panel.retry')}
                </Button>
              </Tooltip>
            </div>
          ) : null}

          {/* 表的形态。**摆在最前面**：它决定下面三节分别是什么（维度是分组轴还是列清单、有没有
              指标、合计/下钻这一整排还在不在），放在末尾等于让人先按汇总配一遍再翻过来。
              只给 table 出——别的型写 `mode` 存不下去（sidecar 报 `MODE_NOT_TABLE`），
              面板上就不该给一颗按下去会红的开关。 */}
          {comp.type === 'table' ? (
            /* 切到明细会清掉四样东西（透视 / 合计 / 小计 / 下钻），这句话原先是分段器下面的一句常驻
               小字，2026-09-25 进了这一格的 ⓘ（用户：「配置面板中所有的提示文案全部删除掉，鼠标
               hover 的 tips 除外」）——**悬停仍看得到**，屏幕上不再占一行。 */
            <Field
              label={t('ai.report.design.panel.tableMode', { defaultValue: zh ? '形态' : 'Shape' })}
              hint={detail ? t('ai.report.design.panel.detailHint') : undefined}
            >
              <Segmented
                size="small"
                block
                value={detail ? 'detail' : 'summary'}
                onChange={(v) => props.onChange(setDetailMode(comp, v === 'detail'))}
                options={[
                  { value: 'summary', label: t('ai.report.design.panel.modeSummary', { defaultValue: zh ? '汇总' : 'Summary' }) },
                  { value: 'detail', label: t('ai.report.design.panel.modeDetail', { defaultValue: zh ? '明细' : 'Detail' }) },
                ]}
              />
            </Field>
          ) : null}

          <Field
            label={
              detail
                ? t('ai.report.design.panel.detailCols', { defaultValue: zh ? '列' : 'Columns' })
                : t('ai.report.design.panel.dims')
            }
          >
            {/* 一条维度一行：**字段选真实列，右边一颗粒度**。
                从前是个多选框，选项来自语义层的 `dimensions`——那里每个日期列都被摊成
                「订单日期月 / 订单日期年 / 订单日期季 / 订单日期日」四条**数据里并不存在的名字**，
                用户只能在这四条里挑一条才能按月看。现在挑的是那一列本身，粒度是它右边一颗控件。

                粒度**只在该列 `dateLike` 时才出**（看值不看列名，判据在 sidecar）：非日期列上
                `_dim_sql` 会报 `TRANSFORM_NOT_ALLOWED`，给了也是个保存不下去的选项。

                候选里的**孤儿**（当前值不在真实列清单里）= 存量文档写着 `订单日期月` 这类造出来的
                轴名。补进选项这件事收在 `unusedValues` 里（本行自己的值一定留着）：不补的话打开
                老文档，现有的那一条显示成空白，用户一动它就丢了；下面那个 `orphan` 只管提示文案。 */}
            <RowStack>
              <SortableList
                ids={dimIds}
                onMove={(a, b) => commitDims(moveItem(dimRows, dimIds.indexOf(a), dimIds.indexOf(b)))}
              >
              {dimRows.map((r, i) => {
                const raw = !!r.transform
                // 别的行选走的列不再出现在这一行的候选里（见 `unusedValues`）。孤儿（下面那条）
                // 不动：它不是候选里的一员，是本行自己的值，两行都绑着同一个孤儿列时都得显示出来。
                const others = dimRows.filter((_, j) => j !== i).map((x) => x.column)
                const orphan = !!r.column && !columnNames.includes(r.column)
                return (
                  <SortableItem key={dimIds[i]} id={dimIds[i]}>
                    {(handle) => (
                  <Row>
                    <DragHandle props={handle} color={HANDLE_COLOR} />
                    {/* **这一行不用 `RowWide`**（2026-09-26 用户：「维度和指标的下拉右侧和左侧
                        一样要圆角」）：`Space.Compact` 会把这一串控件拼成**一只**——第一项（那个列名
                        下拉）的右边两角被抹成 0、好跟下一个键接上。而这里的邻居是**粒度/分档**与
                        **删除**，不是同一个控件的两半，被抹平的那只角看起来像「右边缘坏了」。
                        去掉那层壳之后每个控件各吃各的圆角（`ReportPanelKit` 那条「合并边框」的规矩
                        照旧管着别的行）。 */}
                    <Select
                      size="small"
                      style={FILL}
                      loading={fieldsLoading}
                      placeholder={t('ai.report.design.panel.pick')}
                      value={r.column || undefined}
                      onChange={(v: string) => commitDims(dimRows.map((x, j) => (j === i ? { column: v } : x)))}
                      showSearch
                      options={[
                        // **互斥**：别的维度行 + 指标行已经占掉的列都不在候选里（用户口径 2026-10-17）。
                        // 本行当前那一列由 `unusedValues` 的 `own` 留住，打开老文档不会当场丢值。
                        ...unusedValues(columnNames, [...others, ...measureDims], r.column).map((n) => ({ value: n, label: n })),
                      ]}
                    />
                    {/* 第二格：**换粒度**（日期列）或**换分段**（数值列）——同一个位置上的两件事，
                        两者不会同时出现（sidecar 那边同时写会报 `BIN_WITH_TRANSFORM`）。
                        `bin` 已经定义了也照给：真源那份清单没拿到时（老 dataset）照样改得动
                        存量定义，不然那一格会凭空消失。 */}
                    {dateLike.has(r.column) ? (
                      <Select
                        size="small"
                        // 两颗都是正文（列名与粒度名），于是**平分**这一行——定宽那套会让列名被
                        // 省略号吃掉（见 `ReportPanelKit` 文件头第 2 条）。
                        style={FILL}
                        value={r.transform ?? ''}
                        // 选回「不分组」= 删掉 `transform`，那一行重新变回裸字符串（见 `dimOfRow`）
                        onChange={(v: string) =>
                          commitDims(dimRows.map((x, j) => (j === i ? (v ? { ...x, transform: v } : { column: x.column }) : x)))
                        }
                        options={GRANULARITY.map((g) => ({
                          value: g.value,
                          label: t(`ai.report.design.panel.grain.${g.key}`, {
                            defaultValue: zh ? g.zh : g.en,
                          }),
                        }))}
                      />
                    ) : numeric.has(r.column) || r.bin ? (
                      <BinControl
                        bin={r.bin}
                        onChange={(next) =>
                          commitDims(dimRows.map((x, j) => (j === i ? { column: x.column, ...(next ? { bin: next } : {}) } : x)))
                        }
                      />
                    ) : null}
                    {/* 删除那颗从一枚文字 `−` 换成图标（`RemoveButton`）。当初留下的理由是「图标要新引
                        一套 antd icons，为一行删除键不划算」——那个理由已经不成立：这个文件现在为了
                        标注旁的 ⓘ 就得引 icons，而同一栏的另两个面（数据源行、筛选器面板）本来就是
                        图标，只有属性面板这边是文字，一行三种尺寸。 */}
                    <RemoveButton
                      label={t('ai.report.design.panel.removeDim', { defaultValue: zh ? '删除这个维度' : 'Remove this dimension' })}
                      onClick={() => commitDims(dimRows.filter((_, j) => j !== i))}
                    />
                    {/* 老文档里那条按粒度分组、但列已不在清单里的（孤儿且带 transform）：
                        粒度控件不出现（`dateLike` 认不出它），所以在这儿说一句，别让人以为它没了。 */}
                    {orphan && raw ? (
                      <Tooltip
                        title={t('ai.report.design.panel.grainOrphan', {
                          defaultValue: zh
                            ? '这一条绑的列已经不在字段清单里了——在旁边改选一列即可'
                            : 'The column this row is bound to is no longer in the field list — pick another one beside it',
                        })}
                      >
                        {/* 这枚小字是**这一行自己的值**（孤儿列上那颗粒度），不是状态提示：
                            它的透明度从前是 0.6（面板里第四种灰），现在跟别的标注同一档。 */}
                        <span style={{ ...TEXT.label, whiteSpace: 'nowrap' }}>{r.transform}</span>
                      </Tooltip>
                    ) : null}
                  </Row>
                    )}
                  </SortableItem>
                )
              })}
              </SortableList>
              <AddButton
                onClick={() => commitDims([...dimRows, { column: firstFree(columnNames, [...dimRows.map((r) => r.column), ...measureDims]) }])}
              >
                {t('ai.report.design.panel.addDim', { defaultValue: zh ? '加维度' : 'Add dimension' })}
              </AddButton>
            </RowStack>
          </Field>

          {/* 明细态整块不见，**也不再补一句说明**（`detailNoMeasures`：「明细表没有指标」——
              那是形态本来的样子）。2026-09-25 用户口径：屏幕上不放提示文案。键留在语言包里。 */}
          {detail ? null : (
          <Field label={t('ai.report.design.panel.measures')}>
            <RowStack>
              <SortableList
                ids={measureIds}
                onMove={(a, b) => setRows(moveItem(rows, measureIds.indexOf(a), measureIds.indexOf(b)))}
              >
              {rows.map((r, i) => (
                <MeasureRowEditor
                  key={measureIds[i]}
                  sortId={measureIds[i]}
                  handleColor={HANDLE_COLOR}
                  row={r}
                  fields={fields}
                  loading={fieldsLoading}
                  // 同组里**别的行**整个交进去：引用那档要它们的名字、自定义那档要它们的（聚合,列）
                  // ——重名与「同列同聚合」都是「输出列名重复」，两条判据都得看别的行
                  others={rows.filter((_, j) => j !== i)}
                  // **互斥的另一半**：维度用掉的列不再出现在指标下拉里（用户口径 2026-10-17）。
                  dimColumns={[...dimensionCols]}
                  onChange={(next) => setRows(rows.map((x, j) => (j === i ? next : x)))}
                  onRemove={() => setRows(rows.filter((_, j) => j !== i))}
                />
              ))}
              </SortableList>
              {/* 初值取**第一个还没被用掉的**度量名（同维度、排序那两颗）。全被用光了就是一条空行
                  ——那颗下拉空着，一眼看得出还得填；`fx` 仍能把它改成自定义聚合，所以这里不置灰。 */}
              <AddButton
                onClick={() =>
                  setRows([...rows, { mode: 'ref', name: firstFree(addableMeasures, rows.map(measureLabel)), agg: 'sum' }])
                }
              >
                {t('ai.report.design.panel.addMeasure')}
              </AddButton>
            </RowStack>
          </Field>
          )}

          {/* 对比卡的配置**紧跟「指标」**：那三档里最常用的一档（第二个指标）说的就是上面刚配好的
              第二条指标，摆到排序/限额后面去，读的人得先跳过两节与本卡无关的东西才知道「对照」指谁。
              指标卡（T8）也认这棵子树——它挂的是**一枚涨跌徽标**，配置项是同一套里少两样的那几样
              （见 `CompareFields` 的 `variant`），所以两处同一个组件、同一个位置。 */}
          {comp.type === 'compare' || comp.type === 'kpi' ? (
            <CompareFields
              comp={comp}
              cols={outCols}
              filters={props.filters}
              variant={comp.type}
              onChange={props.onChange}
            />
          ) : null}

          {comp.type === 'kpi' ? (
            <SparkFields
              comp={comp}
              fields={fields}
              loading={fieldsLoading}
              onChange={props.onChange}
            />
          ) : null}

          <Field label={t('ai.report.design.panel.sort')}>
            <RowStack>
              {sortRows.map((s, i) => (
                <RowWide key={i}>
                  <Select
                    size="small"
                    style={FILL}
                    value={s.field || undefined}
                    placeholder={t('ai.report.design.panel.pick')}
                    onChange={(v: string) => setSort(i, { field: v })}
                    options={unusedValues(sortCand, sortRows.filter((_, j) => j !== i).map((x) => x.field), s.field)
                      .map((n) => ({ value: n, label: n }))}
                  />
                  {/* 方向那颗与「排哪一列」**平分**这一行：两颗都是正文，谁定宽谁就把另一颗挤成
                      「count...」（从前方向吃 112，列名只剩 57px，实测）。 */}
                  <Select
                    size="small"
                    style={FILL}
                    value={s.direction ?? 'asc'}
                    onChange={(v: 'asc' | 'desc') => setSort(i, { direction: v })}
                    options={[
                      { value: 'asc', label: t('ai.report.design.panel.asc') },
                      { value: 'desc', label: t('ai.report.design.panel.desc') },
                    ]}
                  />
                  <RemoveButton
                    label={t('ai.report.design.panel.removeSort', { defaultValue: zh ? '删除这个排序' : 'Remove this sort' })}
                    onClick={() => commitSorts(sortRows.filter((_, j) => j !== i))}
                  />
                </RowWide>
              ))}
              <AddButton
                onClick={() => commitSorts([...sortRows, { field: firstFree(sortCand, sortRows.map((x) => x.field)), direction: 'desc' }])}
              >
                {t('ai.report.design.panel.addSort')}
              </AddButton>
            </RowStack>
          </Field>

          <Field label={t('ai.report.design.panel.limit')}>
            <InputNumber
              size="small"
              style={WIDE}
              min={1}
              max={5000}
              value={q?.limit ?? 100}
              onChange={(v) => patchQuery({ limit: v ?? undefined })}
            />
          </Field>

          {/* 「只看前 N」与「指标筛选」（A3）：两个**归并之后**才算的算子。
              **不跟排序/行数上限排在一起**——那两个是 SQL 的 `ORDER BY` / `LIMIT`，在**全量**上
              截；这两个截的是**当前筛选结果**（归并层是客户端那份 `reduceComponent`，也就是产物
              里那段 runtime 本身，所以画布与四个渲染面白拿）。摆成一列读起来像一件事，而读者
              拨一下筛选器就看出差别了（在 SQL 里做 Top-N，「筛了还是那 N 组」）。

              下面这两段与表尾那两颗开关**三对互斥**（`report_schema` 逐对拒）：开着的那个不动、
              关着的那个置灰并把理由说出来（见 `blockedHint`）。 */}
          {measureFilterOn ? (
            <SwitchRow
              label={t('ai.report.design.panel.topN', { defaultValue: zh ? '只看前 N' : 'Top N groups' })}
              checked={topNOn}
              disabled={!!blockedTopN}
              // 置灰时那句话**顶掉**常驻的解释：这一刻要读的是「为什么点不动」
              hint={
                blockedTopN ??
                t('ai.report.design.panel.topNHint', {
                  defaultValue: zh
                    ? '在**筛选结果**上取前 N 组，不是在全部数据上取——读者拨一下筛选器，前 N 组跟着变。按本卡的某个指标排，`n` 是组数。'
                    : 'Takes the top N groups of the current result, not of all the data — move a filter and the N groups follow. Ranked by one of this card’s measures; n is how many groups.',
                })
              }
              onChange={(v) =>
                setTopN(v ? { measure: firstFree(measureOpts, []), n: 10, order: 'desc' } : undefined)
              }
            />
          ) : null}

          {measureFilterOn && topNOn ? (
            /* 开着才出这三颗。行内宽度按「谁是正文」分：指标名是正文（`FILL`），方向是短枚举
               （`side`）；组数单独占一行——它没有可配的兄弟，挤在同一行里只会把指标名压成省略号。 */
            <RowStack>
              <RowWide>
                {/* 卡片只有一个指标时这颗不画（`noPick`）——点开只有当前这一项；那时方向那颗
                    吃满整行，读起来是「降序（取最大的 N 组）」，指标是谁上面「指标」那一行写着。 */}
                {noPick(topN?.measure) ? null : (
                  <Select
                    size="small"
                    style={FILL}
                    value={topN?.measure}
                    placeholder={t('ai.report.design.panel.pick')}
                    onChange={(v: string) => setTopN({ measure: v, n: topN?.n ?? 10, order: topN?.order })}
                    options={measureOpts.map((n) => ({ value: n, label: n }))}
                  />
                )}
                <Select
                  size="small"
                  style={noPick(topN?.measure) ? FILL : side()}
                  value={topN?.order ?? 'desc'}
                  onChange={(v: 'asc' | 'desc') => setTopN({ measure: topN?.measure ?? '', n: topN?.n ?? 10, order: v })}
                  options={[
                    { value: 'desc', label: t('ai.report.design.panel.topNOrder') },
                    { value: 'asc', label: t('ai.report.design.panel.topNOrderAsc') },
                  ]}
                />
              </RowWide>
              <InputNumber
                size="small"
                style={WIDE}
                min={1}
                max={TOPN_MAX}
                step={1}
                precision={0}
                value={topN?.n ?? 10}
                placeholder={t('ai.report.design.panel.topNCount')}
                // 夹一道再写回：antd 只在失焦时按 min/max 收，中途手输 9999 会先落进文档里
                onChange={(v) =>
                  setTopN({
                    measure: topN?.measure ?? '',
                    n: Math.min(TOPN_MAX, Math.max(1, Math.round(v ?? 10))),
                    order: topN?.order,
                  })
                }
              />
            </RowStack>
          ) : null}

          {measureFilterOn ? (
            <Field
              label={t('ai.report.design.panel.having', { defaultValue: zh ? '指标筛选' : 'Measure filter' })}
              hint={
                blockedHaving ??
                t('ai.report.design.panel.havingHint', {
                  defaultValue: zh
                    ? '**逐组算完再筛**（与「筛选」那一栏的「先筛行再算」是两件事）：留下满足条件的那些组，其余连图表里也不出现。'
                    : 'Filters after aggregation — keep the groups that pass, and the rest never reach the chart. (The Filters section filters rows before aggregation.)',
                })
              }
            >
              <RowStack>
                {having.map((rule, i) => (
                  <div key={i} style={{ ...BOX, display: 'flex', flexDirection: 'column', gap: GAP.label }}>
                    {/* 两行一条规则（条件格式那一套同款）：指标名占满一行，算子与值配对在下一行。
                        三颗挤一行的话，指标名在那个宽度里只剩「销售…」。 */}
                    <RowWide>
                      {/* 同 `noPick`：只有一个指标时这颗不画，整行只剩那颗删除（贴右端） */}
                      {noPick(rule.measure) ? null : (
                        <Select
                          size="small"
                          style={FILL}
                          value={rule.measure}
                          placeholder={t('ai.report.design.panel.pick')}
                          onChange={(v: string) => patchHaving(i, { measure: v })}
                          options={measureOpts.map((n) => ({ value: n, label: n }))}
                        />
                      )}
                      <RemoveButton
                        label={t('ai.report.design.panel.removeHaving', { defaultValue: zh ? '删除这条度量筛选' : 'Remove this rule' })}
                        onClick={() => setHaving(having.filter((_, j) => j !== i))}
                      />
                    </RowWide>
                    <RowWide>
                      <Select
                        size="small"
                        style={side()}
                        value={rule.op}
                        onChange={(v: HavingOp) => patchHaving(i, { op: v })}
                        options={CMP_OPS.map((op) => ({ value: op, label: op }))}
                      />
                      <InputNumber
                        size="small"
                        style={FILL}
                        value={rule.value}
                        onChange={(v) => patchHaving(i, { value: v ?? 0 })}
                      />
                    </RowWide>
                  </div>
                ))}
                <AddButton
                  disabled={!measureOpts.length || !!blockedHaving}
                  onClick={() =>
                    setHaving([...having, { measure: firstFree(measureOpts, having.map((r) => r.measure)), op: '=', value: 0 }])
                  }
                >
                  {t('ai.report.design.panel.addHaving', { defaultValue: zh ? '加一条' : 'Add a rule' })}
                </AddButton>
              </RowStack>
            </Field>
          ) : null}

          {/* 表尾合计行（只有 table 有）。这颗开关**同时是正确性开关与成本开关**：标了才会为这张表
              多查一次「去掉分组维度」的口径（见 `report-sources` 的 `totalsSpecOf`）。
              没有分组维度的表**整张就是一行合计**，标了也不会多出任何东西——置灰并说明，
              比让人拨一下看不见变化强（同一条口径也在数据侧与五个渲染面上抑制，手写 JSON 一致）。
              归「数据」不归「样式」：它是**成本开关**，摆在样式组里会被读成免费的显示选项。
              置灰时那句话走 `hint`（`SwitchRow` 把 Tooltip 挂在包着开关的框上——置灰的开关
              自己收不到鼠标事件）。**A3 之后还有第二个置灰的来路**：上面那两个算子与它互斥
              （筛掉/截掉的行不进表尾），理由同样是走 `hint`。 */}
          {comp.type === 'table' && !detail ? (
            <SwitchRow
              label={t('ai.report.design.panel.totals')}
              disabled={!dimRows.length || !!blockedTotals}
              hint={dimRows.length ? blockedTotals : t('ai.report.design.panel.totalsNeedsDim')}
              checked={comp.totals === true}
              onChange={(v) => props.onChange({ totals: v || undefined })}
            />
          ) : null}

          {/* 分组小计（只有 table 有）：按**第一个维度**分组、每组末尾一行小计。**要两个维度**
              ——只有一个维度时每一组就是一行本身，小计是重影（数据侧与五个渲染面同一条口径抑制，
              手写 JSON 也一致）。这颗开关会让这张表变成**汇总模式：不排序、不分页**，所以置灰的
              理由与合计那颗不同：这里不是「没东西可加」，是「不够成组」。归「数据」的理由同上。
              A3 的「指标筛选」也与它互斥（小计是按掩码重归并的，它不知道那个算子）。 */}
          {comp.type === 'table' && !detail ? (
            <SwitchRow
              label={t('ai.report.design.panel.subtotals')}
              disabled={dimRows.length < 2 || !!blockedSubtotals}
              hint={
                dimRows.length >= 2
                  ? (blockedSubtotals ?? t('ai.report.design.panel.subtotalsSummary'))
                  : t('ai.report.design.panel.subtotalsNeedsDim')
              }
              checked={comp.subtotals === true}
              onChange={(v) => props.onChange({ subtotals: v || undefined })}
            />
          ) : null}
          </Block>

          {/* **卡片头**（大标题 / 小标题 / 对齐）——用户口径 2026-10-14：「irt 所有组件都要支持
              添加大标题小标题，而且还可以统一设置对齐方式」。它是**通用键**（与 `fill`/`border`
              同档），所以判据取自类型表（`hasHead` ＝ `keys` 里认领了 `head` 的那些型），
              这里**不逐型写条件** —— 有自己分支的那五型（panel/divider/heading/spacer/filter）
              本来就到不了这一段。
              ⚠️ 对齐那三个字的文案**复用 `textAlign.*`**（与文本块那一格同一批键）；
              第 2 期接「报表级默认」时，这格的「跟随默认」也写在这里。 */}
          {hasHead(comp.type) ? (
            <Block label={t('ai.report.design.group.head', { defaultValue: zh ? '标题' : 'Title' })}>
              <Field label={t('ai.report.design.panel.headTitle', { defaultValue: zh ? '大标题' : 'Title' })}>
                <Input
                  value={comp.head?.title ?? ''}
                  onChange={(e) => setHead({ title: e.target.value })}
                  placeholder={t('ai.report.design.panel.headTitleHint', { defaultValue: zh ? '卡片顶上那一行，留空不显示' : 'Shown above the card' })}
                />
              </Field>
              <Field label={t('ai.report.design.panel.headSubtitle', { defaultValue: zh ? '小标题' : 'Subtitle' })}>
                <Input
                  value={comp.head?.subtitle ?? ''}
                  onChange={(e) => setHead({ subtitle: e.target.value })}
                  placeholder={t('ai.report.design.panel.headSubtitleHint', { defaultValue: zh ? '第二行小字，留空不显示' : 'Second line' })}
                />
              </Field>
              <Field label={t('ai.report.design.panel.align', { defaultValue: zh ? '水平对齐' : 'Align' })}>
                {/* 🔴 **四档，头一档是「自动」**（用户口径 2026-10-14：「组件自己的标题对齐方式要
                    添加一项自动，这是默认项而且是跟随报表级别的」）——「自动」= 不写 `head.align`，
                    也就是**跟随报表设置里那一档**（`report.headAlign`），所以它落到模型上就是**删键**
                    （本仓口径：清除就是把字段删空）。
                    ⚠️ 缺省值必须是 `'auto'` 而不是 `'left'`：写成 left 的话，一份**没配过**的报表里
                    这一格会假装作者选过「左」，而报表级默认那时根本不生效 —— 两边都说得出理。 */}
                <Segmented
                  size="small"
                  block
                  value={comp.head?.align ?? 'auto'}
                  onChange={(v) => setHead({ align: v === 'auto' ? undefined : (v as ReportAlign) })}
                  options={(['auto', 'left', 'center', 'right'] as const).map((v) => ({
                    value: v,
                    label: t(`ai.report.design.textAlign.${v}`),
                  }))}
                />
              </Field>
            </Block>
          ) : null}

          <Block label={t('ai.report.design.group.style', { defaultValue: zh ? '样式' : 'Style' })}>
            {/* **「卡片样式」那一项退役了**（2026-09-26 深夜，用户：「删除右侧配置面板中的卡片样式，
                所有组件都不用配置这个」）。撤的是**控件**，不是字段：那两颗开关写的是卡片自己的
                `fill` / `border`，而两个字段仍在协议里、各个画法也照旧读 `cellChromeOf` —— 存量
                定义逐字节不变，只是**再也没有人从界面上写它们**（要改回来只有让 AI 写、或手改 JSON，
                那正是本仓「两条路同一套结构」那条口径）。
                **不留按钮、不留空槽位**：原来那条 hint 里承诺的「窗口那一节有一颗『统一去掉』」
                全仓**本来就不存在**（只有两处注释提过它），连同那句空头承诺一起没了。 */}
            {/* 表格的阅读选项（T6）**排在最前**：它改的是「这张表怎么读」（哪几列、冻不冻、能不能
                搜），比底下那两条按列写规则的格式器更靠前——先定看什么，再定怎么标。 */}
            {comp.type === 'table' ? (
              <TableFields comp={comp} cols={tableCols} dims={dimCols} onChange={props.onChange} />
            ) : null}

            {/* **组合卡也走这一支**（第一百三十一轮，2026-10-13）：`chart_table` 上面那半就是
                一张普通的图，图型 / 图例 / 坐标轴 / 参考线这几样与图表卡是**同一套键**（定义里
                也只写一份 `chart`，见 `ReportComponent.chart` 那段）。所以这里是「同一个组件、
                两处挂载」，不是又抄一遍——`ChartFields` 里那处会清 `numberFormats` 的地方
                按 `comp.type === 'chart'` 单独守着，理由写在那儿。 */}
            {comp.type === 'chart' || comp.type === 'chart_table' ? (
              <ChartFields comp={comp} rows={rows} dims={dimRows.length} onChange={props.onChange} />
            ) : null}

            {/* 数据展示件三个：**它们取的数与别处一模一样**（上面「数据」那块配的维度与度量），
                这里改的全是「取回来的这几个数怎么摆」。与指标卡的版面同一档，所以同住这一块。 */}
            {comp.type === 'progress' ? <ProgressFields comp={comp} onChange={props.onChange} /> : null}
            {comp.type === 'rank' ? <RankFields comp={comp} onChange={props.onChange} /> : null}
            {comp.type === 'metric_group' ? <MetricGroupFields comp={comp} onChange={props.onChange} /> : null}
            {comp.type === 'chart_table' ? <ChartTableFields comp={comp} onChange={props.onChange} /> : null}

            {/* 指标卡的版面（`§22.9` S1–S3 + 标题 + 达成率）与上面那几种同住「样式」这一块：
                它一行数据都不动，改的全是「这张卡长什么样」。**由人来配**——AI 提示词不教这个键
                （方案 §22.9 落点那句），所以这一块是作者够得着字号档与排布的唯一入口。 */}
            {comp.type === 'kpi' ? <KpiFields comp={comp} onChange={props.onChange} /> : null}

            {/* 条件格式按列写规则。**明细态照样给**：明细表的每一列都是原始值，恰恰是最想按
                阈值/色阶标出来的东西——而金额列在候选里、订单号不在，靠的仍是角色那一个判据
                （明细的数值列报 `measure`），sidecar 那边也是同一条，两处没有例外。 */}
            <Field label={t('ai.report.design.panel.format')}>
              <FormatFields comp={comp} cols={formatCols} onChange={props.onChange} />
            </Field>

            {/* 图表里那几个「没地方显示单位」的图型（雷达/树图/桑基…）整块不画：它们的数值读数
                只在 tooltip 里，而 tooltip 的数字是 ECharts 自己格式化的。sidecar 对写在这种图型上的
                `unit` 当场报 `NUMBER_FORMAT_ON_CHART`，所以这里不画＝不会写进去。
                ⚠️ **只对纯图表卡收**（`comp.type === 'chart'`）：那两条闸在 sidecar 里判的是
                `ctype == "chart"`，而组合卡**下半截就是一张明细表**，列上的数字格式它照印——
                把组合卡也收掉等于让它的表印不出格式化过的数。 */}
            {comp.type === 'chart' && !CHART_UNIT_TYPES.includes(comp.chart?.type ?? 'bar') ? null : (
              <Field label={t('ai.report.design.panel.numberFormat')}>
                <NumberFormatFields
                  rules={numberFormatList(comp)}
                  cols={outCols}
                  noCol={comp.type === 'kpi'}
                  chart={comp.type === 'chart'}
                  onChange={(next) => props.onChange({ numberFormats: next.length ? next : undefined })}
                />
              </Field>
            )}

            {/* 日期格式（A5）**整节只对纯图表卡隐藏**：那边一格都印不出来（横轴由 ECharts 自己
                格式化），写上去必被 `DATE_FORMAT_ON_CHART` 拒。组合卡不受这条管——理由同上，
                它下半截那张表的日期列要按这里配的档印。 */}
            {comp.type === 'chart' ? null : (
              <Field label={t('ai.report.design.panel.dateFormat', { defaultValue: zh ? '日期格式' : 'Date format' })}>
                <DateFormatFields comp={comp} cols={dateCols} onChange={props.onChange} />
              </Field>
            )}
          </Block>

          {/* 一条缝，两块卡片（用户 2026-09-23：「把筛选和下钻分成独立的卡片，不要交互这一层，
              标题就叫筛选和下钻，不要多余的文本」）。从前这两件事同住一只叫「交互」的块——
              那个词是**归类**（进来的约束与读者的动作同一个心智模型），可它在屏幕上只是一层
              多出来的框：读者要找的是「筛选」和「下钻」这两个词，而不是他为什么归在一类。
              拆开之后块里那两处**重复的标注**一并去掉：里面的「本卡筛选」与卡标题说的是同一件事。
              （`ai.report.design.group.interaction`＝交互、`ai.report.design.panel.filters`＝本卡筛选
              随之成了死键，照例留着不动；卡标题那两把键都是**既有**的——
              `ai.report.filter.title` 就是筛选器面板那颗「筛选」，`ai.report.design.panel.drill`
              正是上一轮删掉那一行标注留下的「下钻」，本轮它回来了，只是换了地方。） */}
          <Block
            label={t('ai.report.filter.title', { defaultValue: zh ? '筛选' : 'Filter' })}
            /* 说清这一块的作用域：没选中卡片时右栏只有「数据源」那一块（`ReportDesigner` 那一支），
               整份报表的筛选在**筛选器卡片**上（选中它走 `ReportFilterPanel`）。所以这句话既不能
               指着「上方」，也不能说「点空白处回去」——回不去，那儿没有筛选项。块头叫「筛选」之后
               这句话更得留着：卡上的筛选与整份报表的筛选**同名**，不点一句区分，读者会以为这是全局的。
               它从前是里面那层 `Field` 的 ⓘ，随标注一起搬到了卡标题旁（`Block` 的 `hint`）——
               两处位置一模一样，都是紧跟标题、都在分割线以上。 */
            hint={t('ai.report.design.panel.filtersHint')}
          >
            <RowStack>
              {/* **一行两件事，不是一行四件**。块里可用宽 225（右栏 280 − 边框 2 − 系统滚动条
                  15 − 面板内边距 20 − 卡片边框 2 − 块身内边距 16）：字段＋算子＋值＋删除挤一行时，
                  四件各分到五十来像素，选中的名字全被省略号吃掉。所以上面一行「选什么」（字段 +
                  算子，两件平分），下面一行「填什么」（值 + 删除）。两次加宽（各 20）给的都是
                  **平分的那两件**——四件挤一行的账，40px 也补不平。 */}
              {filterRows.map((f, i) => (
                <RowStack key={i} gap={GAP.label}>
                  <RowWide>
                    <Select
                      size="small"
                      style={FILL}
                      loading={fieldsLoading}
                      value={f.field || undefined}
                      placeholder={t('ai.report.design.panel.pick')}
                      onChange={(v: string) => setFilter(i, { field: v })}
                      // 同组里别的行筛过的字段不再出现。**同一列要两个条件**（如 `金额 >= 100`
                      // 加 `金额 <= 500`）在面板上就走不出来了——那种写法用 `between`/`in`
                      // 表达，或者直接问 AI 写 JSON。
                      options={unusedValues(
                        (fields?.dimensions ?? []).map((d) => d.name),
                        filterRows.filter((_, j) => j !== i).map((x) => x.field),
                        f.field,
                      ).map((n) => ({ value: n, label: n }))}
                    />
                    <Select
                      size="small"
                      // 字段与算子**平分**这一行：两颗都是正文，而定宽那颗白占的宽度正是
                      // 另一颗被省略号吃掉的那截（从前算子吃 112 的定宽，字段只剩四十来像素）。
                      style={FILL}
                      value={f.op}
                      onChange={(v: string) => setFilter(i, { op: v })}
                      options={FILTER_OPS.map((o) => ({ value: o, label: o }))}
                    />
                  </RowWide>
                  <RowWide style={{ justifyContent: 'flex-end' }}>
                    {NO_VALUE_OPS.has(f.op) ? null : LIST_OPS.has(f.op) ? (
                      /* 取值是一串的算子（in / not_in / between）：**必须给一个能存数组的控件**。
                         这里若还用单值输入框，写出去的是个字符串，sidecar 会报 BAD_VALUE_ARITY
                         ——「in 需要一个非空数组」，而用户看到的是一个填了字的框，无从知道差在哪。
                         between 要恰好两个值，多一个少一个同样报 BAD_VALUE_ARITY（这里不预判，让它报）。 */
                      <Select
                        mode="tags"
                        size="small"
                        style={FILL}
                        value={Array.isArray(f.value) ? f.value.map(String) : []}
                        placeholder={t('ai.report.design.panel.listValue')}
                        onChange={(vals: string[]) => setFilter(i, { value: vals.map(coerce) })}
                      />
                    ) : (
                      <Input
                        size="small"
                        style={FILL}
                        value={f.value == null ? '' : String(f.value)}
                        onChange={(e) => setFilter(i, { value: coerce(e.target.value) })}
                      />
                    )}
                    <RemoveButton
                      label={t('ai.report.design.panel.removeFilter', { defaultValue: zh ? '删除这条筛选' : 'Remove this filter' })}
                      onClick={() => commitFilters(filterRows.filter((_, j) => j !== i))}
                    />
                  </RowWide>
                </RowStack>
              ))}
              <AddButton
                disabled={filterRows.length >= 20}
                onClick={() => commitFilters([...filterRows, {
                  field: firstFree((fields?.dimensions ?? []).map((d) => d.name), filterRows.map((x) => x.field)),
                  op: '=', value: '',
                }])}
              >
                {t('ai.report.design.panel.addFilter')}
              </AddButton>
            </RowStack>
          </Block>

          {/* 下钻。**四张卡里这张卡的内容不一样，卡片是同一张**（用户 2026-09-23 的口径：
              「下钻开关移到卡栏右侧，说明图标移到标题右侧」）。表与图那颗开关搬进了**卡标题栏右侧**
              （`Block` 的 `action`）、标题旁那颗 ⓘ 就是同一只 `Block` 的 `hint`，于是这张卡由
              `DrillFields` 自己画——开关看着是搬得动的一件事，可它的状态（`levels.length > 0` 那份
              派生 + 本会话缓冲）与块身那几行走的是同一个 `writeSteps`，交给块外这一层就得把那套
              派生逻辑再抄一遍、或者整包抬上来。**是卡片跟着这一节走，不是这一节拆开去够卡片。**
              跟随者那两张（指标卡 / 文本块）**也有同一颗开关**，只是判据不同：它们不发起下钻
              （`DRILL_TYPES` 不含它们，`COMPONENT_KINDS` 里就是 `drill: false`），那颗管的是
              **跟不跟随**（见 `setFollow`）；开着时块身就是「参数」那一节，关着一律不画
              （与表格/图表同款：`Block` 的 `hasContent` 连块身一起收起来）。 */}
          {/* **对比卡 2026-09-28 从「跟随者」那一支搬进了这一支**（§22.10 G1）：它的行标签那一格
              就是可点的取值点，于是它与表/图同档。那颗「跟随下钻」开关跟着搬进块身，见里面。 */}
          {DRILL_TYPES.includes(comp.type) && !detail ? (
            <DrillFields
              title={drillCardTitle}
              comp={comp}
              query={q}
              fields={fields}
              loading={fieldsLoading}
              onChange={props.onChange}
              views={props.views ?? []}
              pages={props.pages ?? []}
              // 对比卡关着时块身里是那颗「跟随下钻」开关，别按缺省把它收掉（见那个 prop 的长注）。
              keepWhenOff={comp.type === 'compare'}
            >
              {/* **与那颗开关同步显示/隐藏**（用户 2026-09-23：「下钻参数要和开关同步显示隐藏」）
                  ——关掉下钻时这一节收起来：那一屏剩下的控件讲的全是「这张卡自己怎么钻」，
                  而它已经不钻了。**一个已知的角落**（口径本身的代价，写在这儿免得下次当 bug 查）：
                  关掉时若这张卡原本写着非默认的 `drillParams`（比如关掉了「跟随点击值」），
                  那条设置**照旧生效、只是这一刻看不见**；把开关打开就又能看见、能改回来。
                  要改成「有非默认值就照样显示」是一句话的事，等口径。

                  **对比卡在这儿有个例外**（§22.10 G1，2026-09-28）：它从「跟随者那几张」搬进了
                  这一支（行标签那一格成了取值点，它能自己发起下钻了），可用户 2026-09-25 点名要的
                  那颗「跟随下钻」开关**不能因此丢掉**——阶梯还没铺时，块身里放的就是它；铺了阶梯
                  之后块身换成参数那一节（与表/图同款：那三样讲的才是「这张卡自己怎么钻」）。
                  它**不新取文案**：与跟随者那张卡用的是同一把键、同一个 `followOn` / `setFollow`。 */}
              {drillOn ? (
                drillParamsField
              ) : comp.type === 'compare' ? (
                <RowStack>
                  <SwitchPill
                    label={t('ai.report.design.panel.drillFollow', { defaultValue: zh ? '跟随下钻' : 'Follow the drill' })}
                    checked={followOn}
                    onChange={setFollow}
                  />
                </RowStack>
              ) : null}
            </DrillFields>
          ) : comp.type === 'filter' || detail ? null : (
            <Block
              label={drillCardTitle}
              hint={t('ai.report.design.panel.drillFollowHint', {
                defaultValue: zh
                  ? '这张卡自己不发起下钻（它没有可点的格子），只跟着别的卡的下钻走。关掉 = 它不再跟随，固定成一张基线卡。'
                  : 'This card does not start a drill-down itself (it has no cells to click) — it follows the drill others started. Off = it stops following and stays a fixed baseline card.',
              })}
              action={
                <HeadSwitch
                  label={t('ai.report.design.panel.drillFollow', { defaultValue: zh ? '跟随下钻' : 'Follow the drill' })}
                  checked={followOn}
                  onChange={setFollow}
                />
              }
            >
              {followOn ? drillParamsField : null}
            </Block>
          )}
        </>
      )}

    </div>
  )
}

/** 四个块（数据 / 样式 / 筛选 / 下钻）的块头现在是 `ReportPanelKit` 的 `Block`——**一张常卡片**
 *  （标题栏 + 分割线 + 块身）。从前这里只是一个 `div` + 一行粗体字，而组间距与字段间距都是 12：
 *  块的边界与字段的边界长得一模一样，屏幕上根本读不出「这几条是一块」。分块、间距、字、行宽、
 *  动作那五件事的定义都在那个文件里，本文件不再自己定样式。 */

/** 一条维度行上那颗「分档」（A4）：**开一个小弹层，不把编辑嵌进列表里**——分界点是一串、
 *  档名又是一串，220px 那一栏横着放不下（计划稿 A4.6 定的形态）。
 *
 *  两条口径写在这儿：
 *  1. **没有分界点 = 没分档**。第一次点开是空的，加了第一个分界点才写进定义（`dimOfRow` 那边
 *     也按 `binComplete` 再兜一道）——光点一下就往查询里塞一个 `<0 / ≥0` 的分段是在替作者做决定。
 *  2. **分界点不做自动排序**。作者填了 `200` 又填 `100` 时不悄悄重排（桶名是按位置对的，重排等于
 *     把名字换到别的桶上），而是原样存下去，让 sidecar 报 `BAD_BIN`「分界点要严格升序」——
 *     那条消息指着 `bin.edges[i]`，在哪儿改一目了然。 */
function BinControl({ bin, onChange }: { bin?: BinSpec; onChange: (next?: BinSpec) => void }) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const on = binComplete(bin)
  const [open, setOpen] = useState(false)
  const edges = bin?.edges ?? []
  const labels = bin?.labels ?? defaultBinLabels(edges)
  /** 分界点动过之后桶名按位置尽量留着（见 `padBinLabels`）。 */
  const setEdges = (next: number[]) => onChange({ edges: next, labels: padBinLabels(next, bin?.labels) })
  const label = t('ai.report.design.panel.binLabels', { defaultValue: zh ? '档名' : 'Bucket labels' })
  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={setOpen}
      placement="left"
      content={
        <div style={{ width: 240, display: 'flex', flexDirection: 'column', gap: GAP.field }}>
          <Hint>{t('ai.report.design.panel.binHint')}</Hint>
          <div>
            <div style={{ ...TEXT.label, marginBottom: GAP.label }}>
              {t('ai.report.design.panel.binEdges', { defaultValue: zh ? '分界点' : 'Cut points' })}
            </div>
            <RowStack>
              {edges.map((e, i) => (
                <RowWide key={i}>
                  <InputNumber
                    size="small"
                    style={FILL}
                    value={e}
                    onChange={(v) => setEdges(edges.map((x, j) => (j === i ? (typeof v === 'number' ? v : 0) : x)))}
                  />
                  <RemoveButton
                    label={t('ai.report.design.panel.binRemoveEdge', { defaultValue: zh ? '删掉这个分界点' : 'Remove this cut point' })}
                    onClick={() => setEdges(edges.filter((_, j) => j !== i))}
                  />
                </RowWide>
              ))}
              <AddButton
                onClick={() => setEdges([...edges, edges.length ? edges[edges.length - 1] + 1 : 0])}
              >
                {t('ai.report.design.panel.binAddEdge', { defaultValue: zh ? '加分界点' : 'Add a cut point' })}
              </AddButton>
            </RowStack>
          </div>
          {/* 档名与分界点一一对应（n 个分界点 → n+1 个档），所以它**跟着分界点渲染**：
              没有分界点时这一格不出现，免得给一个「整个列一档」的空壳名字让人改。 */}
          {edges.length ? (
            <div>
              <div style={{ ...TEXT.label, marginBottom: GAP.label }}>{label}</div>
              <RowStack>
                {labels.map((s, i) => (
                  <Input
                    key={i}
                    size="small"
                    value={s}
                    onChange={(ev) =>
                      onChange({ edges, labels: labels.map((y, j) => (j === i ? ev.target.value : y)) })
                    }
                  />
                ))}
              </RowStack>
            </div>
          ) : (
            <Hint>{t('ai.report.design.panel.binEmpty')}</Hint>
          )}
          {on ? (
            <Button size="small" onClick={() => onChange(undefined)}>
              {t('ai.report.design.panel.binOff', { defaultValue: zh ? '取消分档' : 'Remove binning' })}
            </Button>
          ) : null}
        </div>
      }
    >
      {/* **按内容宽，不跟列名框平分**（2026-09-26 用户：「分档按钮太宽」）：这个键上的字只有
          「分档」或「3 档」两三个字，而平分之下它实测 102px、比旁边那个列名下拉（86px）还宽——
          一个两字键压着一列列名，读起来像个假输入框。`flex: 'none'` 之后它贴着自己的字，
          列名框（`FILL`）拿走剩下的整行。 */}
      <Button size="small" type={on ? 'primary' : 'default'} style={{ flex: 'none' }}>
        {on
          ? t('ai.report.design.panel.binCount', { n: labels.length, defaultValue: zh ? '{{n}} 档' : '{{n}} bins' })
          : t('ai.report.design.panel.bin', { defaultValue: zh ? '分档' : 'Bins' })}
      </Button>
    </Popover>
  )
}

/** 一条指标行占到的**物理列**（可能不止一个：算式左右各一列）。
 *
 *  **维度/指标互斥**（用户口径 2026-10-17：「同一个只能在一处选择，直接在下拉中过滤掉」）：
 *  维度下拉按这份清单排掉已经当指标用的列，指标下拉按维度行的列排掉已经当维度用的列。
 *  `ref` 档的名字在新模型里**就是表头**（`column === name`）；老模型带着 `column` 字段，
 *  所以先查 `fields.measures` 再退回名字。认不出的（`raw`）不挡——面板呈现不出来的东西
 *  不该被它悄悄限制候选。 */
function measureColumnsOf(r: MeasureRow | undefined, fields?: ReportFields): string[] {
  if (!r) return []
  if (r.mode === 'ref') {
    const hit = (fields?.measures ?? []).find((m) => m.name === r.name)
    const col = hit?.column ?? r.name
    // **老定义的带后缀名字**（`销售金额合计`）：新清单里没有它，但它的底层列就是表头。
    // 不认出来，打开老报表后同一列会同时出现在两边——正是用户要排掉的那种。
    if (!hit && col && fields?.columns?.length) {
      for (const suffix of ['合计', '平均', '去重数']) {
        if (!col.endsWith(suffix) || col.length <= suffix.length) continue
        const base = col.slice(0, -suffix.length)
        if (fields.columns.includes(base)) return [base]
      }
    }
    return col ? [col] : []
  }
  if (r.mode === 'agg') return r.column ? [r.column] : []
  if (r.mode === 'calc') {
    return [...measureColumnsOf(r.left, fields), ...measureColumnsOf(r.right, fields)]
  }
  return []
}

function MeasureRowEditor({
  row,
  fields,
  loading,
  others,
  dimColumns,
  onChange,
  onRemove,
  sortId,
  handleColor,
}: {
  row: MeasureRow
  fields?: ReportFields
  loading?: boolean
  /** 同组里**别的行**（这一行的候选要从它们身上算）。 */
  others: MeasureRow[]
  /** 这张卡上**维度行**占掉的物理列。维度/指标互斥：这些列不再出现在指标下拉里
   *  （本行当前那一个仍由 `unusedValues` 的 `own` 留着，打开老文档不会当场丢值）。 */
  dimColumns: readonly string[]
  onChange: (r: MeasureRow) => void
  onRemove: () => void
  /** 这一行在度量列表里的键（下标字符串，见 `SortableList`） */
  sortId: string
  handleColor: string
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const sortable = useSortableRow(sortId)
  /** **维度/指标互斥**：已经当维度用的列，指标下拉里直接不出现。 */
  const dims = new Set(dimColumns)
  const names = (fields?.measures ?? [])
    .filter((m) => !dims.has(m.column ?? m.name))
    .map((m) => m.name)
  const columns = (fields?.columns ?? []).filter((c) => !dims.has(c))
  /** 别的行已经占掉的名字（自定义那一档算的是 `measureLabel`，与引擎的 `_default_alias` 同形）。 */
  const taken = others.map(measureLabel)
  const label = measureLabel(row)
  /** 本行输出的列名与别的行撞了：**保存会被拒**（sidecar 报「输出列名重复」）。
   *  下拉那三处排重之后，撞上只剩两条路——**自由文本的别名**（手打成和别行一样），
   *  以及存量/AI 写进来的怪文档。前者只能提示，排不掉：别名是输进去的，不是选出来的。
   *  空名字不算撞：那是「+ 加度量」在全被用光时落下的半成品行，两行都空着不该报两次。 */
  const dup = !!label && taken.includes(label)
  /** 别的行在**同一列**上用过的聚合。判据只看「没别名」的行：给了 alias，输出列名由别名定，
   *  同一列同一聚合再来一条是**合法**的（引擎那边正是按 `_default_alias` = `agg(column)` 去重的）。
   *  所以这一条也不是上限，是「输出列名重复」那条校验在这里的投影——挡的是存不进去的写法。 */
  const sameColumn = takenAggsOnSameColumn(row, others)
  /** 「这一行写成什么」——四档：语义指标 / 自定义聚合 / 比值 ÷ / 差值 −。
   *
   *  **从一颗两档来回切的按钮改成了菜单**：只有两档时「按一下换过去」是最短的路径，今天算式是
   *  第三、第四档，一颗按钮轮着切容易切过头（想回语义指标要按两次），而且看不出还有哪几档。
   *
   *  `raw`（认不出的写法）**不给这一档**：面板解释不了它的内容，换掉就是把它丢掉。 */
  const fx = row.mode === 'raw' ? null : (
    <Tooltip
      title={
        row.mode === 'calc'
          ? t('ai.report.design.panel.measureHint', { defaultValue: zh ? '换成别的写法' : 'Write it another way' })
          : row.mode === 'ref'
            ? t('ai.report.design.panel.customAggHint')
            : t('ai.report.design.panel.refHint')
      }
    >
      <Dropdown
        trigger={['click']}
        /* 🔴 **右锚定**（2026-10-11 补）：**同一个病**，而且这里最重 —— 默认的 `bottomLeft`
           把这一张挤成 **46 宽、643 高**，七档每一档都折成 2~4 行（「自定义聚合」那档 124 高）。
           真机读数与根因（零宽容器 + 左偏移 ⇒ 可用宽度算成负的 ⇒ 收缩到 min-content）
           见 `artifact-export.tsx` 的 `RailExportMenu`。 */
        placement="bottomRight"
        menu={{
          selectable: true,
          selectedKeys: [row.mode === 'calc' ? (row.op ?? 'ratio') : row.mode],
          onClick: ({ key }) => onChange(switchMode(key as 'ref' | 'agg' | BinOp, names, taken)),
          items: [
            { key: 'ref', label: t('ai.report.design.panel.measureRef', { defaultValue: zh ? '语义指标' : 'Semantic metric' }) },
            { key: 'agg', label: t('ai.report.design.panel.measureAgg', { defaultValue: zh ? '自定义聚合' : 'Custom aggregate' }) },
            { type: 'divider' },
            { key: 'ratio', label: t('ai.report.design.panel.measureRatio', { defaultValue: zh ? '比值 ÷' : 'Ratio ÷' }) },
            { key: 'sub', label: t('ai.report.design.panel.measureSub', { defaultValue: zh ? '差值 −' : 'Difference −' }) },
            { key: 'add', label: t('ai.report.design.panel.measureAdd', { defaultValue: zh ? '求和 +' : 'Sum +' }) },
            { key: 'mul', label: t('ai.report.design.panel.measureMul', { defaultValue: zh ? '乘积 ×' : 'Product ×' }) },
            { key: 'pct', label: t('ai.report.design.panel.measurePct', { defaultValue: zh ? '占比 %' : 'Share of total %' }) },
          ],
        }}
      >
        <Button size="small">fx</Button>
      </Dropdown>
    </Tooltip>
  )
  const del = (
    <RemoveButton
      label={t('ai.report.design.panel.removeMeasure', { defaultValue: zh ? '删除这个指标' : 'Remove this measure' })}
      onClick={onRemove}
    />
  )
  /** 操作数共用的那几样（两处写法一样，只是写回的位置不同）。
   *  `columns` 已经排掉维度用的列——互斥对算式里的操作数同样成立（它也是一条指标）。 */
  const opProps = { names, columns, loading }
  return (
    <div ref={sortable.setNodeRef} style={{ ...sortable.style, display: 'flex', alignItems: 'center', gap: GAP.label }}>
      <DragHandle props={sortable.handleProps} color={handleColor} />
      <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.label, ...FILL }}>
      {row.mode === 'ref' ? (
        <Row>
          <Select
            size="small"
            style={FILL}
            showSearch
            loading={loading}
            value={row.name}
            placeholder={t('ai.report.design.panel.pick')}
            onChange={(v: string) => onChange({ ...row, name: v })}
            options={unusedValues(names, taken, row.name).map((n) => ({ value: n, label: n }))}
          />
          {fx}
          {del}
        </Row>
      ) : row.mode === 'agg' ? (
        /* 自定义聚合四项（聚合/物理列/别名/fx/删除）在 220 内排不下：上行定「怎么算」，
           下行定「叫什么、怎么切回别档」 */
        <>
          <Row>
            <Select
              size="small"
              // 聚合名与列名都是正文（`count_distinct` 不短），两颗**平分**这一行。
              style={FILL}
              value={row.agg}
              onChange={(v: string) => onChange({ ...row, agg: v })}
              // 同一列同一个聚合只能来一次（本行给别名时不受限，见上面 `sameColumn`）。
              // `own` 照旧留住：存量文档里已经重复的那两行仍然显示得出自己那个聚合，
              // 不会因为这一条把用户的值悄悄换成另一个。
              options={unusedValues(AGGS, sameColumn, row.agg).map((a) => ({ value: a, label: a }))}
            />
            <Select
              size="small"
              style={FILL}
              showSearch
              allowClear
              loading={loading}
              value={row.column}
              placeholder={t('ai.report.design.panel.column')}
              onChange={(v?: string) => onChange({ ...row, column: v })}
              // **列不排重**：同一列挂两种聚合（`sum(金额)` + `avg(金额)`）是这张表最常见的写法。
              // 「同列同聚合」那条约束由上面那颗聚合下拉承担——挡的正是会撞成同一个输出列名的那一半。
              // 但**要把维度用的列排掉**（互斥，用户口径 2026-10-17）；本行当前那一个由 `own` 留住。
              options={unusedValues(columns, [], row.column).map((c) => ({ value: c, label: c }))}
            />
          </Row>
          <Row>
            <Input
              size="small"
              style={FILL}
              value={row.alias ?? ''}
              placeholder={t('ai.report.design.panel.alias')}
              onChange={(e) => onChange({ ...row, alias: e.target.value || undefined })}
            />
            {fx}
            {del}
          </Row>
        </>
      ) : row.mode === 'calc' ? (
        /* 算式：上行定「怎么算」，中间两段是左右操作数，末行定「这一列叫什么」。
           别名**真的会写进定义**（引擎按它出列名）——不写就落到 `col{下标}` 那种没人念得出的
           名字上（`query_dsl._default_alias`），所以新建时先替作者拼一个（`switchMode`）。 */
        <>
          <Row>
            <Select
              size="small"
              style={FILL}
              value={row.op ?? 'ratio'}
              onChange={(v: BinOp) => onChange(setOperand({ ...row, op: v }, 'left', row.left ?? { mode: 'ref', agg: 'sum' }))}
              options={[
                { value: 'ratio', label: t('ai.report.design.panel.measureRatio', { defaultValue: zh ? '比值 ÷' : 'Ratio ÷' }) },
                { value: 'sub', label: t('ai.report.design.panel.measureSub', { defaultValue: zh ? '差值 −' : 'Difference −' }) },
                { value: 'add', label: t('ai.report.design.panel.measureAdd', { defaultValue: zh ? '求和 +' : 'Sum +' }) },
                { value: 'mul', label: t('ai.report.design.panel.measureMul', { defaultValue: zh ? '乘积 ×' : 'Product ×' }) },
                { value: 'pct', label: t('ai.report.design.panel.measurePct', { defaultValue: zh ? '占比 %' : 'Share of total %' }) },
              ]}
            />
            {fx}
            {del}
          </Row>
          <OperandEditor
            {...opProps}
            row={row.left}
            level={1}
            side="left"
            onChange={(next) => onChange(setOperand(row, 'left', next))}
          />
          {/* 占比是一元：右边那一半不画（`right` 留在状态里不删——换回比值/差值时原来那个
              操作数还在，作者不必重选）。`operandOf` 对它也只写左边那一半。 */}
          {row.op === 'pct' ? null : (
            <OperandEditor
              {...opProps}
              row={row.right}
              level={1}
              side="right"
              onChange={(next) => onChange(setOperand(row, 'right', next))}
            />
          )}
          <Row>
            {/* **重名警告挂在这颗别名框的 hover 上**（2026-09-25）：输出列名撞了别的指标是
                「保存会被拒」，原来在这张卡下面另起一行黄字——现在只在**真撞了**的时候随悬停出来。
                两档（算式那档与认不出的只读那档）都在，话术一样。 */}
            <Tooltip
              title={
                dup
                  ? t('ai.report.design.panel.dupMeasure', {
                      name: label,
                      defaultValue: zh ? `输出列名「${label}」和其它指标重名，保存会被拒` : `Output column "${label}" duplicates another measure — saving will be rejected`,
                    })
                  : ''
              }
            >
              <Input
                size="small"
                style={FILL}
                value={row.alias ?? ''}
                // 空着时**念出它会被叫什么**：作者一眼看出不填就是那个自动名，填了就是自己那个
                placeholder={exprLabel(row) || t('ai.report.design.panel.alias')}
                onChange={(e) => onChange({ ...row, alias: e.target.value || undefined })}
              />
            </Tooltip>
          </Row>
        </>
      ) : (
        /* 认不出的写法：**只读**。这一支存在的理由就是「不许把它打坏」——不动它，保存时原样
           写回去（见 `MeasureRow` 顶上那段）。所以这里连 fx 都没有，只留一颗删除。 */
        <Row>
          <Tooltip
            title={[
              t('ai.report.design.panel.rawMeasureHint', {
                defaultValue: zh
                  ? '这种写法面板认不出来，只能原样保留——改动它的唯一方式是删掉重配'
                  : 'This expression is not editable here and is kept as-is; delete it to start over',
              }),
              dup
                ? t('ai.report.design.panel.dupMeasure', {
                    name: label,
                    defaultValue: zh ? `输出列名「${label}」和其它指标重名，保存会被拒` : `Output column "${label}" duplicates another measure — saving will be rejected`,
                  })
                : '',
            ]
              .filter(Boolean)
              .join('\n')}
          >
            <span style={{ ...TEXT.label, ...FILL, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {JSON.stringify(row.expr)}
            </span>
          </Tooltip>
          {del}
        </Row>
      )}
      </div>
    </div>
  )
}

/** 一个**操作数**：语义指标 / 自定义聚合 / （还开得动的时候）再套一层算式。
 *
 *  `level` 是**这个操作数自己所在的层**（顶层算式的左右是第 1 层）。到了 `MAX_CALC_LEVELS`
 *  就不再给「算式」那一档——面板只开两层。
 *
 *  **渲染不设限，只限制「开得出」**：手写或 AI 写的三层算式照样一层层画出来、原样存回去
 *  （不然打开一次属性面板就把它打坏了——正是 `MeasureRow` 顶上那条缺陷）。 */
function OperandEditor({
  row,
  level,
  side,
  names,
  columns,
  loading,
  onChange,
}: {
  row?: MeasureRow
  level: number
  side: 'left' | 'right'
  names: string[]
  columns: string[]
  loading?: boolean
  onChange: (next: MeasureRow) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const r: MeasureRow = row ?? { mode: 'ref', agg: 'sum' }
  /** 那一档的哨兵值。语义层的指标名是一列一列派出来的，撞上 `__` 这种名字实际上不可能；
   *  真撞上了也只是这一颗下拉选错档，一眼看得见。 */
  const AGG = '__agg__'
  const value = r.mode === 'ref' ? (r.name ?? '') : r.mode === 'agg' ? AGG : `__${r.op}__`
  const pick = (v: string) => {
    if (v === AGG) return onChange({ mode: 'agg', agg: 'sum', column: r.column })
    if (v.startsWith('__')) {
      const a = names[0] ?? ''
      const b = names[1] ?? a
      return onChange({
        mode: 'calc',
        op: v === '__sub__' ? 'sub' : 'ratio',
        agg: 'sum',
        left: { mode: 'ref', name: a, agg: 'sum' },
        right: { mode: 'ref', name: b, agg: 'sum' },
      })
    }
    return onChange({ mode: 'ref', name: v, agg: 'sum' })
  }
  const nest = (s: 'left' | 'right', next: MeasureRow) => onChange(setOperand(r, s, next))
  return (
    <Row gap={GAP.label} align="flex-start">
      {/* 左/右 那两个字：**只是个路牌**，不是控件 —— 算式行里两段长得一模一样，
          不标出来就读不出哪一段是分子 */}
      <span style={{ ...TEXT.label, flex: 'none', lineHeight: '24px' }}>
        {side === 'left'
          ? t('ai.report.design.panel.opLeft', { defaultValue: zh ? '左' : 'Left' })
          : t('ai.report.design.panel.opRight', { defaultValue: zh ? '右' : 'Right' })}
      </span>
      <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.label, ...FILL }}>
        <RowWide>
          <Select
            size="small"
            style={FILL}
            showSearch
            loading={loading}
            value={value}
            placeholder={t('ai.report.design.panel.pick')}
            onChange={pick}
            // 操作数**不排重**：它不产出输出列名，`收入 − 收入` 没有意义但不违反任何协议
            options={[
              {
                label: t('ai.report.design.panel.measureRef', { defaultValue: zh ? '语义指标' : 'Semantic metric' }),
                // 已当维度用的列不在候选里；本操作数当前那个由 `own` 留住（老文档打开不丢值）。
                options: unusedValues(names, [], r.mode === 'ref' ? r.name : undefined).map((n) => ({ value: n, label: n })),
              },
              {
                label: t('ai.report.design.panel.measureOther', { defaultValue: zh ? '其他写法' : 'Other' }),
                options: [
                  { value: AGG, label: t('ai.report.design.panel.measureAgg', { defaultValue: zh ? '自定义聚合' : 'Custom aggregate' }) },
                  ...(level < MAX_CALC_LEVELS
                    ? [
                        { value: '__ratio__', label: t('ai.report.design.panel.measureRatio', { defaultValue: zh ? '比值 ÷' : 'Ratio ÷' }) },
                        { value: '__sub__', label: t('ai.report.design.panel.measureSub', { defaultValue: zh ? '差值 −' : 'Difference −' }) },
                      ]
                    : []),
                ],
              },
            ]}
          />
        </RowWide>
        {r.mode === 'agg' ? (
          <RowWide>
            <Select
              size="small"
              style={FILL}
              value={r.agg}
              onChange={(v: string) => onChange({ ...r, agg: v })}
              options={AGGS.map((a) => ({ value: a, label: a }))}
            />
            <Select
              size="small"
              style={FILL}
              showSearch
              allowClear
              loading={loading}
              value={r.column}
              placeholder={t('ai.report.design.panel.column')}
              onChange={(v?: string) => onChange({ ...r, column: v })}
              // 与上面那一档同一条互斥；本操作数当前列由 `own` 留住。
              options={unusedValues(columns, [], r.column).map((c) => ({ value: c, label: c }))}
            />
          </RowWide>
        ) : null}
        {r.mode === 'raw' ? (
          <span style={{ ...TEXT.label, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {JSON.stringify(r.expr)}
          </span>
        ) : null}
        {r.mode === 'calc' ? (
          <>
            <OperandEditor row={r.left} level={level + 1} side="left" names={names} columns={columns} loading={loading} onChange={(n) => nest('left', n)} />
            <OperandEditor row={r.right} level={level + 1} side="right" names={names} columns={columns} loading={loading} onChange={(n) => nest('right', n)} />
          </>
        ) : null}
      </div>
    </Row>
  )
}

/** 五种展开方式的 i18n 键尾（`原位` → `howInplace`）。**只是键名映射**，屏幕上那几个字在文案里。
 *
 *  `页面` 与 `抽屉`/`弹窗` 是**同一件事的第三种几何**（内容都是作者挑的那份视图，只是铺满视口），
 *  `结束` 是**唯一那个不是容器的取值**：它的意思就是「从这一级起不再往下钻」。 */
const HOW_KEY: Record<DrillHow, string> = {
  原位: 'Inplace',
  抽屉: 'Drawer',
  弹窗: 'Modal',
  页面: 'Page',
  结束: 'End',
}


/** 「下钻」**那张卡**（设计见 `docs/REPORT-DRILL-MODES-PLAN.md` §7.1）：标题栏是「下钻」+ 标题右边
 *  那颗 ⓘ + 标题栏最右那颗**开关**（用户 2026-09-23：「下钻开关移到卡栏右侧，说明图标移到标题
 *  右侧」），块身是这条路径。它自己画这张卡——开关的状态与块身那几行走的是同一个 `writeSteps`。
 *  控件语言与「筛选」那一节同一套：拖排 + 每行一颗 `−` + 底下那颗加号。
 *
 *  **面板上这一段是「路径」**：前 n 项必须逐位等于 `query.dimensions` 的前 n 项（协议也这么验），
 *  而作者能改的只有轴之后那截。所以轴那几层从 `query.dimensions` **推导**着显示（`drillAxisName`
 *  把对象形态换成语义名），可编辑的只有尾巴——两边合成一条写回去。
 *
 *  **块身是「一级一块」**（用户 2026-09-23：「下钻卡片内容样式需要优化，当前逻辑不清」；2026-09-25
 *  又因为「界面混乱，逻辑不清晰……使用起来门槛太高了」收了一版）：一级一块，块里第一行是**这一级的
 *  名字**（`第 N 级` + 名字），下面挂**点这一级的格子会怎样**（`Field` 标注「点它的格子」，控件是
 *  一颗**八档下拉**：换到下一级 / 抽屉 / 弹窗 / 页面 / 当筛选器 / 高亮 / 跳到某一页 / 不打开）。
 *
 *  **八档是 2026-09-25 把卡片级那四项下放下来的**（用户：「点一格的四项只能在顶级，优化一下，
 *  让每一级都可以支持这些选项」）：前三档之外，「当筛选器 / 高亮 / 跳到某一页」也逐级各一份——
 *  协议上是两个键（`how` 五个 + `act` 三个，在「往下钻」那一档重叠），读写都过 `report-design` 里
 *  那两个纯函数（`stepChoiceOf` / `withStepChoice`），**面板自己不拼协议键**。第三颗按档出现：
 *  三种容器并一颗「展示哪份视图」、跳页把「目标页 + 字段」铺在下一行、高亮下面出「高亮谁」。
 *
 *  **一行 = 一级 = `steps[index]`**（2026-09-25 **取消**了 09-23 那次「翻转」）。翻转当年要解决的
 *  事是真的——一行写着「第 3 级 销售渠道」+「弹窗」，读者会读成「钻到销售渠道用弹窗」，而
 *  `steps[2]` 管的是「站在销售渠道上再点一格」（用户原话：「进到品牌继续下钻应该是直接弹窗，
 *  但当前还是原地下钻了」）。但翻转的代价是**面板比定义多绕一格**，绕出来的两处正是「逻辑不清」
 *  的来源：第 1 级那块**没有任何动作行**（纯占位的空框），末级那块**同时挂两行长一样的控件**
 *  （「钻进动作」= `steps[n−2]`、「点击动作」= `steps[n−1]`，两行还分属不同的级）。歧义现在由
 *  **行里的去向**消掉（行名说「点它的格子」，取值说「换到下一级」／「不打开」），于是映射回到
 *  1:1：**面板、定义、运行时（`report-export` 的 `howAt(comp, at.j)`，`at.j` 就是这一级）三处
 *  同一条读法**，谁也不比谁多绕一格。来回两次都只动「哪一行画哪个控件」，定义 / 产物 / 运行时 /
 *  sidecar 校验**一个字节没动**。
 *
 *  为什么是这个形状：这件事在数据层本来就是一一对应的——`levels[i]` 恒等于 `steps[i].from`
 *  （链尾步的 `from` 就是末级），而 `steps[i]` 管的就是「在 `levels[i]` 上点一下」。所以**一级
 *  一行、名字只说一遍**，读者不可能把两处配错。从前是「路径」一张列表 + 「动作」另一张表：同一批
 *  名字出现两遍，读者得自己把 `部门` 与 `部门 → ——` 配对，而「性别」在上面是主角、在下面只是
 *  箭头的左边。
 *
 *  改阶梯（换维度 / 拖序 / 删一层）→ 那一块跟着变，而每块配好的方式与步内配置**按 `from`
 *  记住**（`drillStepsForLevels`），所以删掉中间一级不会把作者的抽屉成员挪给下一级。两个框各
 *  配一份的话，「路径说 城市→门店、动作说 城市→区县」那种自相矛盾是必然出现的。
 *
 *  **末级那一行没有「下一级」可换**，因为它配的正是**链尾步**（`steps[].to` 缺席，`isTailStep`）：
 *  `不打开` = 这条链到此为止（不写链尾步）、`抽屉`/`弹窗`/`页面` = 在那一格挂一个容器。容器里装的
 *  就是**作者给它挑的那份视图**——没挑视图的链尾步是份合法的定义（存得下、读得出），只是那一格
 *  **点不开**（`drillTailLive`）。「下钻到行级明细」因此不再是系统提供的一种内容：想要就自己建
 *  一份视图挂上去（用户 2026-09-23 拍板）。
 *
 *  **两个行名成了死键**（`stepDrillIn`「钻进动作」、`stepAgain`「点击动作」）：它们描述的是翻转
 *  之后那两行，取消翻转后两行并成一行「点它的格子」（`stepClick`）。**键照既有条法留在语言包里
 *  不删**（见面板套件文档 §6 ⑤）。
 *
 *  **写出口只有一个**（`writeSteps`）：每次写**整条 `steps`**（链是整体的），空链 = 删键。 */
function DrillFields({
  title,
  comp,
  query,
  fields,
  loading,
  onChange,
  views,
  pages,
  children,
  keepWhenOff,
}: {
  /** 这张卡的标题（「下钻」）。**由上面那一层给**：这个标题两个分支共用（表/图这张卡、KPI 与
   *  文本块那张只有参数的卡），取词只取一次。 */
  title: string
  comp: ReportComponent
  query?: DatasetQuerySpec
  fields?: ReportFields
  loading: boolean
  onChange: (patch: Partial<ReportComponent>) => void
  /** 本报表的视图页（容器那一节的单选候选）。空表 = 一句「先在页签那排新建一个」 */
  views: readonly ReportViewRef[]
  /** 本报表的**正文页**（跳转那一栏的目标页候选，`ReportPropertyPanelProps.pages` 那份）。
   *  空表 = 一句「这份报表没有别的正文页」。 */
  pages: readonly ReportPage[]
  /** 块身末尾接的那一节（「下钻参数」）。**由上面那一层给、由上面那一层决定显不显示**：
   *  它是这张卡的一部分，却不是这一节自己的配置。 */
  children?: ReactNode
  /** **关着的时候块身还要不要画**（缺省 false = 不画）。对比卡是唯一一个传 true 的：它
   *  「不发起下钻」与「不跟随下钻」是**两件事**（前者看阶梯、后者看 `drillParams`），而
   *  阶梯没铺时那颗「跟随下钻」开关就是块身里唯一的东西——按缺省那条收掉它，等于把开关
   *  从屏幕上抹掉（这块的块身**是**那一颗，不是它的装饰）。表/图/跟随者那几族不吃这一档：
   *  它们关着时块身里本来就没有东西（用户 2026-09-25：「下钻关闭状态不要显示任何内容」）。 */
  keepWhenOff?: boolean
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const kinds = fields?.dimensionKinds
  /** 图与表在这一节里**只有这一处**要分家：图的起点就是它画着的那根轴，没得挑（见 `headModeOf`
   *  与 `drillSyncPrefix` 的 `headMode`）；表把每一维都画着，起点由作者挑。 */
  const isChart = comp.type === 'chart'

  /** 真源那一份。**不在这里顺手重盖开头**：改维度时 `commitDims` 已经盖过，而「打开一份老定义
   *  看一眼就把它改了」是另一件不该发生的事。 */
  const steps = normalizeDrill(comp)
  /** 阶梯（派生值，链尾步不贡献一级）。动作行与它一一对应。 */
  const levels = drillLevelsOf(comp)
  /** 已经画在轴上的那几层 = **阶梯的开头**。
   *
   *  **开着阶梯时以阶梯为准**（2026-09-26 解耦，用户：「为什么下钻第一级选择的维度要自动成为表格
   *  的第一列？不可以不动表格吗？」）：表把每一维都画着，「下钻从哪一列开始」由作者挑
   *  （`levels[0]`），与 `dimensions[0]` 是两件事了。图仍然只有一种可能——它只画一个维度，
   *  所以那两层恒等（`drillSyncPrefix` 的 `headMode` 管着这条）。
   *  **没声明阶梯的卡片读维度**：那时没有「起点」可言，这一节只是在告诉作者「你现在画着哪一维、
   *  开着下钻就从它起步」——所以显示维度，与「开得动的条件」那条判据也对得上。 */
  const axis = levels.length
    ? levels.slice(0, Math.max(1, drillDimsFloor(comp)))
    : (query?.dimensions ?? []).slice(0, drillDimsFloor(comp)).map((d) => drillAxisName(d, kinds))
  /** 可编辑的那截路径。**不是独立的一份状态**——它就是派生出来的阶梯去掉开头。 */
  const tail = levels.slice(axis.length)
  const tailIds = rowIds(tail)
  /** 候选 = 该源的语义维度全集（与筛选栏那排下拉同一个来源）。 */
  const names = (fields?.dimensions ?? []).map((d) => d.name)
  /** 下一层还加不加得动：候选被占光了就加不动（`firstFree` 回空串）。 */
  const freeDim = firstFree(names, [...axis, ...tail])
  /** **起点那一格换维度时的候选** = 这张卡自己的维度（**任意位置**——2026-09-26 解耦之后起点与
   *  列序无关了），只排掉**阶梯尾巴**那几级（同一层钻两次是份错的定义；想这么干先把那一级删掉
   *  更说得明白）。**不排别的维度行**：表往往把每一列都用上，排掉它们这一格就只剩它自己。
   *
   *  读 `query.dimensions` 而不是 `columnNames`：起点得是**能当钻取键的维度**——`columnNames` 里
   *  还有度量列，拿一列度量当起点，读者点一行锁的是个数值，没有意义。 */
  const axisOptions = (cur: string) =>
    unusedValues(
      (query?.dimensions ?? []).map((d) => drillAxisName(d, kinds)),
      tail,
      cur,
    ).map((n) => ({ value: n, label: n }))

  /** **唯一的写出口**：每次写整条链，空链 = 删键（与「删空字段 + 保存即清除」同款）。 */
  const writeSteps = (next: DrillStepSpec[]) => {
    onChange({ drill: next.length ? { steps: next } : undefined })
  }
  /** 写回路径（拖序 / 换维度 / 删一层）。**永远带上轴那几层**：只写尾巴的话 `levels[0]` 就不是轴
   *  了，那份定义当场被 sidecar 拒（`DRILL_LEVEL_MISMATCH`）。 */
  const writeLevels = (nextTail: string[]) => writeSteps(drillStepsForLevels(steps, [...axis, ...nextTail]))

  /** 一行步内配置的写回。**按 `from` 找行**（不按下标）：换维度 / 拖序之后下标就换了，而 `from`
   *  才是这一行在链上的身份。空值一律**删键**——清空成员、清掉视图，都该是「这个键不存在」，
   *  而不是留一个 `[]` 在定义里。 */
  const patchStep = (from: string, patch: Partial<DrillStepSpec>) =>
    writeSteps(
      steps.map((s) => {
        if (s.from !== from) return s
        const out: DrillStepSpec = { ...s, ...patch }
        if (out.how === '原位') delete out.how
        if (!out.members?.length) delete out.members
        if (!out.view) delete out.view
        return out
      }),
    )

  /** 「启用下钻」是**派生**的（`levels.length > 0`），不新增 `enabled` 键：那会是第二个真源
   *  （`enabled: true` + 空 `steps` 该怎么办？），还要一路带进产物、带进每个运行时读点、在校验里
   *  多一个状态，而它买到的只是「同一次编辑会话内可撤销」。所以撤销靠下面这份**本会话缓冲**：
   *  取消勾选时把当前那条链存下来，勾回来原样恢复；**落盘后重开就是真没了**。
   *
   *  **开得动的条件里不再有「还有下一维」**（用户 2026-09-23：「下钻为什么要选择字段？……每一层
   *  只需要选择容器和关联的视图」）：这条链的主路是「点这一格 → 开一层容器装一份视图」，它
   *  **一个字段都不问**——那一层就是画在轴上的最细一级。所以画得出一层的卡（`axis.length > 0`）
   *  且不吃链尾步（`floor === 1`，二维图的链尾够不着）就开得动，视图以后再挑。
   *  二维图那一条仍要「还有下一维」：它不吃链尾步，唯一的起步是**多一层**。 */
  const [buffer, setBuffer] = useState<DrillStepSpec[] | null>(null)
  const enabled = levels.length > 0
  const canEnable = !!buffer?.length || !!freeDim || (axis.length > 0 && drillDimsFloor(comp) === 1)

  /** 高亮谁（`selectStyle.scope`）：`'card'`（缺省）= 只强调本卡这一格；`'source'` = **同源、
   *  且行轴含同一列**的卡一起标（点一格，几张卡各自标出自己那一格）。
   *  **它是那条跨卡能力的唯一入口**：不给这一颗，「同源的卡一起标」在面板上没有任何地方配得出来。 */
  const selectScope: 'card' | 'source' = comp.selectStyle?.scope === 'source' ? 'source' : 'card'

  /** 每一级那颗下拉的**八个取值**（2026-09-25 逐级点一格）：四个族——往下钻（`原位` = 换到下一级 /
   *  抽屉 / 弹窗 / 页面）、当筛选器、高亮、跳到某一页，外加「不往下钻」（`结束`）。
   *
   *  **取值就是协议上那两个键的并集**（`how` 五个 + `act` 三个，两边在「往下钻」那一档重叠）；
   *  真正读写的判据在 `report-design` 那两个纯函数里（`stepChoiceOf` / `withStepChoice`），
   *  面板只负责摆出来。**末级少一档**（没有「下一级」可换，那一档读作「不打开」= 删掉那一步）。 */
  const choiceLabel = (v: StepChoice, isLast: boolean) =>
    v === '原位'
      ? isLast
        ? t('ai.report.design.panel.howNothing', { defaultValue: zh ? '不打开' : 'Open nothing' })
        : howLabel('原位')
      : v === 'narrow' || v === 'select' || v === 'jump'
        ? t(`ai.report.design.panel.clickModes.${v}`, {
            defaultValue:
              v === 'narrow' ? (zh ? '当筛选器' : 'Filter others') : v === 'select' ? (zh ? '高亮' : 'Highlight') : zh ? '跳到某一页' : 'Jump to a page',
          })
        : howLabel(v)
  const choiceOptions = (isLast: boolean, tailBlocked: boolean) =>
    (['原位', '抽屉', '弹窗', '页面', 'narrow', 'select', 'jump', '结束'] as StepChoice[]).map((v) => ({
      value: v,
      // 八档**两级都是同一份**，只有 `原位` 的读法不同（中间级 = 换到下一级、末级 = 不打开）
      // ——所以末级也要留着这一档（它就是一个合法的当前值：末级什么都没配时读出来的就是它）。
      label: choiceLabel(v, isLast),
      // 二维图上**末级的容器够不着**（后两层是只显示的轴，那个「可点状态」到不了）：三档容器
      // 当场就是点不动的，不是等保存被驳回（sidecar 那边叫 `TAIL_UNREACHABLE`，是保存时的硬错）。
      // 另外五档不受这条约束——它们不是容器，sidecar 也没有对应的拒法。
      // 没有别的正文页时「跳到某一页」那一档是灰的：这一档的语义就是挑一个目标页，而
      // `act: 'jump'` 没有 `to` 是一份**存不下去**的定义（sidecar 的 `BAD_JUMP`）。
      disabled: (isLast && tailBlocked && drillIsBoxHow(v as DrillHow)) || (v === 'jump' && !pages.length),
    }))
  /** 某一级跳转的目标页候选（与卡片级那一栏同一套读法：**视图页不在内**，指过去是 `JUMP_TO_VIEW`）。
   *  目标页**已经不在了**（页被删掉）时把它自己灰着列出来——悬空引用得有个地方能看见、也才能清掉，
   *  否则面板上是一片空白而定义里挂着一个死 id。 */
  const stepPageOptions = (to: string) => [
    ...pages.map((p) => ({ value: p.id, label: p.title || p.id })),
    ...(to && !pages.some((p) => p.id === to)
      ? [{ value: to, label: `${to}${zh ? '（已删除）' : ' (deleted)'}`, disabled: true }]
      : []),
  ]

  /** 改某一级的点法（那颗八档下拉的写回）。**三件事，顺序不能换**：
   *  ① **懒展开**（`adoptStepActs`，同 D3.8 那个 `adoptPlan`）：把每一级**此刻的有效**点法摊到它
   *     自己身上——不然作者改了第 2 级之后，第 1/3 级读到的是**卡片级那个词**而不是它们原来显示
   *     的样子，屏幕上什么都没变、定义里却已经分家了；
   *  ② 写这一级（`withStepChoice`）；
   *  ③ 卡片级那两个键（`onClick` / `jump`）**一并删掉**：摊完它们就没有读者了，留着只是两份真源。
   *
   *  末级选「不打开」（`原位`）那一支 = **删掉链尾步**（与从前那颗的读法一致）。 */
  const writeChoice = (index: number, choice: StepChoice) => {
    const adopted = adoptStepActs(steps, comp)
    const isLast = index === levels.length - 1
    // 头一次选「跳到某一页」时**当场挑一个目标页**（老定义里那一份在卡片级，摊的时候带过来）——
    // 留一个没有 `to` 的 `jump` 就是一份存不下去的定义，而屏幕上那一档已经选好了。
    const carried = comp.jump ?? (pages[0] ? { to: pages[0].id } : undefined)
    const next =
      isLast && choice === '原位'
        ? adopted.filter((_, i) => i !== index)
        : adopted.map((s, i) => (i === index ? withStepChoice(s, choice, carried) : s))
    onChange({ drill: next.length ? { steps: next } : undefined, onClick: undefined, jump: undefined })
  }

  const noDimText = t('ai.report.design.panel.drillNoDim', {
    defaultValue: zh
      ? '这份源里没有可以当下钻下一级的维度了——先在语义层里加一个，或在「维度」里换一换'
      : 'No dimension left to drill into — add one to the semantic layer, or change the dimensions',
  })

  const setEnabled = (on: boolean) => {
    if (!on) {
      setBuffer(steps.length ? [...steps] : null)
      writeSteps([])
      return
    }
    // 恢复：缓冲那截尾巴接回**当前**的轴（`drillSyncPrefix`，与改维度那条同一个口径）——中途改过
    // 维度的话，原样搬回来会造出一条 `levels[0] ≠ axis[0]` 的断链。
    const back = buffer?.length
      ? drillSyncPrefix(drillDimsFloor(comp), query?.dimensions, drillLevelsOfSteps(buffer), kinds, headModeOf(comp))
      : []
    if (back.length) {
      writeSteps(drillStepsForLevels(buffer ?? undefined, back))
      return
    }
    // 起步那一条（§3.1）：**主路是「点这一格 → 容器 + 视图」**，所以起步就是**最细那一级的链尾步**
    // ——一个 `from`、一个 `how`，字段一个都不问。视图还没挑是**合法态**（存得下、读得出），
    // 只是那一格暂时点不开（视图那颗下拉的空态里写着）。
    //
    // `抽屉` 作缺省：它是最常见的那只壳，而且换起来只是一颗下拉。
    //
    // 二维图（`floor = 2`）不吃链尾步（sidecar 那边叫 `TAIL_UNREACHABLE`，是保存时的硬错），
    // 那一条仍写「轴 + 下一个维度」——它要的是**多一层**，而链尾步给不了。
    const lastAxis = axis[axis.length - 1]
    if (drillDimsFloor(comp) === 1 && lastAxis) {
      writeSteps([{ from: lastAxis, how: '抽屉' }])
      return
    }
    writeSteps(drillStepsForLevels(buffer ?? undefined, [...axis, freeDim]))
  }

  /** 这一节那颗 ⓘ 里装的话：**读者点一下会发生什么**（`drillHint`）。它是解释，正常态不必占地方
   *  ——用户 2026-09-23 的两道口径合起来是：先「放到 tips 中去」，再「『下钻路径 / 已配置 N 级
   *  （上限 5）』改成说明样式，放到启用下钻下一行」。于是：**讲解进 ⓘ，事实留在面板上**
   *  （就在块身第一行那枚胶囊里，见下面的 `StatusChip`）。
   *
   *  ⓘ 与开关**本轮一起搬到了卡标题栏**（用户 2026-09-23：「下钻开关移到卡栏右侧，说明图标移到
   *  标题右侧」）：ⓘ 跟在标题右侧（`Block` 的 `hint`）、开关钉在标题栏最右（`Block` 的 `action`），
   *  两个位置与 `Field` 里那一对逐个对得上。ⓘ **恒在**（口径：「说明图标要一直显示」）：它说的是
   *  「这一颗是干什么的」，正是**开之前**要看的东西；而底下那枚胶囊是**现状**——关着时它只会说
   *  「已配置 0 级」，那是句废话，所以只在开着时画。
   *
   *  用到的都是既有的键，**没有新增任何文案**，两个语言包一个字没动。 */
  const drillWhat = t('ai.report.design.panel.drillHint')

  /** 这张卡的壳。**两条出口共用它**：块身空了它自己退化成「标题栏 + 右侧那颗开关」一条
   *  （`Block` 的 `hasContent`）——「还没有轴」那条与「下钻关着」那条都是这个样子：块身里
   *  **一个字符都没有**（用户 2026-09-25：「下钻关闭状态不要显示任何内容」）。 */
  const card = (body: ReactNode) => (
    <Block
      label={title}
      hint={cardHint}
      action={
        <HeadSwitch
          // 屏幕上不出现（卡标题就是它的名字），只给读屏用。
          label={t('ai.report.design.panel.drillEnable', { defaultValue: zh ? '启用下钻' : 'Enable drill-down' })}
          checked={enabled}
          disabled={!enabled && !canEnable}
          hint={canEnable ? undefined : noDimText}
          onChange={setEnabled}
        />
      }
    >
      {body}
    </Block>
  )

  /** 链尾步能不能存在：**只允许挂在表与一维图上**（§1.3 推出的硬约束）。二维图的两根轴都只作显示，
   *  链尾步要求的那个「可点状态」够不着——sidecar 那边叫 `TAIL_UNREACHABLE`，是保存时的硬错。 */
  const tailBlocked = drillDimsFloor(comp) !== 1

  /** 同一维度在别的卡片上是另一种展开方式（§3 末段）。**用户 2026-09-24 让删了这句提示**
   *  （`inconsistentHow`「「某维」在别的卡片上是另一种展开方式——点不同的卡片会走出不同的路」）：
   *  「不强制统一」这条口径本身没变，只是不再在面板上念一遍。**判据整条随之成了死代码**
   *  （`howConflicts` 与它要的 `cards` 一路从 `ReportDesigner` 传进来），一并摘掉。 */

  /** 这一级**走不到**：**它前面某一级的格子点了不做事**（那一档选了「不往下钻」= `结束`），
   *  从那一级起就不再往下钻了。
   *
   *  **后面那几级照旧留在定义里**——作者要能改回来，所以不替他们删、也不把控件禁掉，只在这块
   *  下面说一句。判据是 `steps.slice(0, index)`：第 `i` 级那一行配的就是 `steps[i]`（一行 = 一级，
   *  见 `drillStepAt`），所以「前面某一级选了不往下钻」= 严格在前的那几步里有一个 `结束`。
   *  **本行自己写的那一步不在判据里**：本行选「不往下钻」时那句话说的是「**更深**的那几级进不去」，
   *  由下面那几行自己去说；本行自己那句由控件本身表达，不必再补一句。
   *  （翻转那一版这里是 `index > 1 && slice(0, index − 1)`——同一个事实按「本行显示的是上一步」
   *  算的偏移量，改回 1:1 之后那两个补偿都不需要了。） */
  const unreachableFrom = (index: number) => steps.slice(0, index).some((s) => (s.how ?? '原位') === '结束')

  /** 容器里能挑的那份**视图**（候选 = 本报表的视图页）。空表的症状见 `viewNone` 那句提示。
   *
   *  旧 `members`（抽屉成员多选）在这一节**不再提供**（视图方案 §3.2 拍板 ④）：它读侧永久兼容、
   *  写着它的老定义照旧画得出来，但写侧只有 `view` 一条路——两个都在时 `view` 赢，面板再让作者
   *  配一个永远读不到的 `members` 就是给自己造死配置。所以这一节没有第二个多选。 */
  const viewOptions = views.map((v) => ({ value: v.id, label: v.title }))

  /** 日期链一键填充。**只在首维是日期时出**，且链要比轴长（链的第一项就是轴上那一层，所以只有
   *  它的后半段才是新加的层）。 */
  const chain = axis.length === 1 ? drillDateChain(kinds, axis[0]) : undefined
  const tooDeep = levels.length > MAX_DRILL_LEVELS
  const budget = drillFilterCount(query, levels)
  const overBudget = budget > MAX_REPORT_FILTERS

  /** 卡标题那颗 ⓘ 里装的话：**这张卡在讲什么**，外加两种硬错的警告。
   *
   *  **两条警告挂进 ⓘ 是 2026-09-25 的搬法**（用户：「配置面板中所有的提示文案全部删除掉，鼠标
   *  hover 的 tips 除外」）：它们说的是「这份定义**存不下去**」（超层数 / 钻到底的过滤条件超预算），
   *  从前是块身里的两条红字。撤掉可见文案之后**不能就这么丢了**——那两条是保存被驳回之前唯一的
   *  预警，丢掉的代价是「配到第 6 层才发现存不上」。放进 ⓘ 之后**信息一条没少，只是要悬停**，
   *  而 ⓘ 正是这一节本来就有的那个口（`Field` 那颗同款）。
   *  没超时拼出来的就是 `drillWhat` 本身，一个字节不多。换行靠 `whiteSpace: 'pre-line'`。 */
  const cardHint = (
    <span style={{ whiteSpace: 'pre-line' }}>
      {[
        drillWhat,
        tooDeep
          ? zh
            ? `最多 ${MAX_DRILL_LEVELS} 层，保存会被拒`
            : `At most ${MAX_DRILL_LEVELS} levels — saving will be rejected`
          : '',
        overBudget
          ? zh
            ? `下钻到底会占 ${budget} 条过滤条件（上限 ${MAX_REPORT_FILTERS}），保存会被拒`
            : `Drilling to the bottom needs ${budget} filters (limit ${MAX_REPORT_FILTERS}) — saving will be rejected`
          : '',
      ]
        .filter(Boolean)
        .join('\n')}
    </span>
  )

  /** 每种展开方式**认哪些步内配置**（`report_schema.py` 那张 `allowed` 表在这一侧的副本）。
   *  这一轮（2026-09-25 逐级点一格）它只剩一个用处：**一级那一行要不要并排第二颗**
   *  （`choiceRow` 的 `twoUp` —— 三种容器认 `view`，其余五档不认）。「换档时把不认的键摘掉」
   *  那件事整个搬进了 `report-design.withStepChoice`（读写一处实现）。
   *
   *  `页面` 与 `弹窗` 一样只认 `view`；`结束` **一个键都不认**——它不是容器，什么都不展开。
   *  三个 `act` 档（`narrow`/`select`/`jump`）不在这张表里：它们不是 `how`，`?.` 落空即「没有第二颗」。 */
  const HOW_KEYS: Record<DrillHow, readonly (keyof DrillStepSpec)[]> = {
    原位: [],
    抽屉: ['view', 'members'],
    弹窗: ['view'],
    页面: ['view'],
    结束: [],
  }

  // 没有维度就没有「已经走到的层」，下钻没有起点。这个不画控件——画了也写不出一份合法的路径。
  // **卡还是这张卡**（`card` 那条出口）：开关该在、且是灰的（这一份源一个维度都没有，`freeDim` 空）。
  // 它灰着的理由与出路在那颗开关自己的 hover 提示里（`noDimText`）——**块身一个字符都没有**
  // （2026-09-25 用户：「配置卡片中所有的提示文案全部删除掉，鼠标 hover 的 tips 除外」）。
  if (!axis.length) return card(children)

  /** 三种容器（`抽屉` / `弹窗` / `页面`）共用的那一套：壳是同一样东西的三种几何，里面的内容也是
   *  同一套——**一份作者挑的视图**。阶梯中间那些步与末级那一行因此共用这一段（「一个入口一个
   *  编辑器」，两处各写一遍必然漂）。`原位` 与 `结束` 步不出：它们的允许键里没有 `view`
   *  （`report_schema.py` 的 `allowed` 表）。
   *
   *  **只剩控件这一半**：另一半（「还没有视图」「这一格还没挑视图」那几句提示）2026-09-25 撤掉了
   *  ——屏幕上不放提示文案（用户口径），那两句挪进了这一颗自己的空态（`notFoundContent`，点开
   *  下拉才看得到）。`wide` 那个判据留着：设置弹窗里那枚「偏宽」徽标用的还是它（见
   *  `ReportSettingsModal`）。 */
  const viewSelect = (step: DrillStepSpec) => (
    <Select
      size="small"
      allowClear
      // **自适应**：与左边那颗定宽的「动作」同行，加宽面板时变宽的是它（用户口径）。
      style={FILL}
      placeholder={t('ai.report.design.panel.viewPick', {
        defaultValue: zh ? '在容器里展示哪份视图' : 'Which view to show in the container',
      })}
      value={step.view}
      // 清空 = **删掉这个键**（`patchStep` 按空值删），于是退回「容器里空着」。
      // `members` 一并删：两个都在时读侧 `view` 赢，留一个永远读不到的旧键
      // 就是死配置（视图方案 §3.2 拍板 ④）。
      onChange={(v?: string) => patchStep(step.from, { view: v, members: undefined })}
      options={viewOptions}
      notFoundContent={
        <span style={TEXT.hint}>
          {t('ai.report.design.panel.viewNone', { defaultValue: zh ? '还没有可选的视图' : 'No view to pick yet' })}
        </span>
      }
    />
  )

  /** 一级那一行的**主控件**：那颗八档下拉，**宽窄随「这一档还有没有第二件」走**
   *  （用户口径：两件时左边那颗定宽、右边自适应；只有一件时那颗自己吃满整行）。
   *
   *  八档里**只有两种情形有第二件**：
   *  - 三种容器（抽屉/弹窗/页面）→ 右边并一颗「在容器里展示哪份视图」；
   *  - 跳到某一页 → **目标页与字段铺在下一行**（`stepJumpRow`）——一行里塞不下三颗，
   *    而那一行本来就比其他档多一层要问的东西。
   *  其余五档（换到下一级 / 当筛选器 / 高亮 / 不打开）那一行就只有这一颗。
   *
   *  第九轮起这一行走在**一级一块的小框里**（内宽 211，比块身的 225 窄 14），所以定宽那颗取的是
   *  短线那一档（`sideTight()` = 88）：112 配下去右边那颗视图只剩 100，把它自己都压过了。 */
  const choiceRow = (
    value: StepChoice,
    onPick: (v: StepChoice) => void,
    options: { value: StepChoice; label: string; disabled?: boolean }[],
    step?: DrillStepSpec,
  ) => {
    // **判据 = 这一档认不认 `view`**（`HOW_KEYS` 那张表，与 sidecar 的允许键表同源）：
    // 三种容器认，其余五档不认。不认的那几档得与「换到下一级」长得一模一样（一颗吃满整行的
    // 下拉）——多出一个空选择框就是「这里还能挑点什么」的假承诺。
    const twoUp = !!step && HOW_KEYS[value as DrillHow]?.includes('view')
    return (
      <RowWide>
        <Select size="small" style={twoUp ? sideTight() : FILL} value={value} onChange={onPick} options={options} />
        {twoUp ? viewSelect(step) : null}
      </RowWide>
    )
  }

  /** 一种展开方式在屏幕上念什么。**只有这一处**：所有级共用同一份取值表，两边各念一遍必然漂。
   *  `原位` 的键值 2026-09-25 从「原位」改成了「换到下一级」（行话改成人话，屏幕上还要与末级那个
   *  「不打开」分得开——它俩用的是同一个键位、读法不同，见 `choiceLabel` 里那个 `isLast` 分支）。
   *  三个 `act` 档（当筛选器 / 高亮 / 跳到某一页）不走这张表：它们在语言包里另有三把键
   *  （`clickModes.*`），由 `choiceLabel` 直接取。 */
  const howLabel = (h: DrillHow) => t(`ai.report.design.panel.how${HOW_KEY[h]}`)

  /** **一级一块**：块里第一行是这一级的名字（`第 N 级` + 名字），下面挂**点这一级的格子会怎样**
   *  ——**那一步的点法**（`choiceRow` 那颗八档下拉）与按档出现的第二/第三颗（视图 / 目标页 + 字段 /
   *  高亮谁）。
   *
   *  **一行 = 一级 = `steps[index]`**（2026-09-25 取消翻转；口径、代价与那三条理由见
   *  `report-drill.drillStepAt` 那段与 `DrillFields` 头那段）。于是：**每一级都有且只有一行**
   *  ——第 1 级不再是一块没有动作的占位空框，末级也不再挂两行（从前的「钻进动作」+「点击动作」
   *  其实是 `steps[n−2]` 与 `steps[n−1]`，分属不同的级）。
   *
   *  这里**按下标取步**，**不按 `from` 去找**：按 `from` 找的话，一份 `from` 对不上任何一级的
   *  定义会让那一步在屏幕上**消失**，而它还在定义里、还存得进去——看不见的死配置比配错更难查。
   *  末级回 `undefined` 是**正常态**（没配链尾步），它读作「不打开」。
   *
   *  轴那几层**只读**（它们是 `query.dimensions` 的倒影）：手柄与删除键两样都不给，名字装在一个
   *  **只读框**里（`AXIS_FIELD`）、框里还挂着一枚「来自维度」，悬停说「要改先去『维度』」。
   *  那两样占位**照旧占宽**（空着不画）：轴那层与作者那层的行骨架因此一模一样，只是中间那一格
   *  一个能改一个不能。从前只靠一个 `·` 与一根抓手区分两种行——屏幕上读不出那是两种东西，
   *  正是用户说的「逻辑不清」里的一半。
   *  **只读的是名字，不是那一行的动作**：二维图的两层轴里，第二层正是第一次下钻走到的那一级，
   *  所以每一行（含轴那几层）的动作都照样能配（「不往下钻」也一样能配）。
   *
   *  （用户 2026-09-23 第二轮：「第一级右侧内容也使用圆角框起来，并且保持手柄和删除按钮的占位，
   *  这样风格和后面层级类似」。）
   *
   *  **末级那一行的动作就是链尾步的入口**（`原位`/屏幕上那个「不打开」= 链到此为止、`抽屉`/
   *  `弹窗`/`页面` = 在最细那一格挂一个容器）。二维图上链尾够不着（后两层是只显示的轴），那几颗
   *  当场就是点不动的，理由说在它下面那句里。
   *
   *  **容器里再点开一层是通的**（用户 2026-09-23：「支持页面 / 弹窗 / 抽屉内部也可以下钻，
   *  这个逻辑是通用的」）：视图里的每张卡片各自带自己的下钻声明，点它就往层级栈上再压一层，
   *  关掉返回上一层级。所以这里**不再提醒**「最细这一级的容器没出口」——那是运行时单槽 `BOX`
   *  时代的限制，逐级进 / 逐级出落地之后，那句话连同它那条提示键一起去掉了。 */
  const levelChunk = ({
    rowKey,
    index,
    name,
    handle,
    tip,
    disabled,
    options,
    onRename,
    onRemove,
  }: {
    rowKey: string
    index: number
    name: string
    /** 有抓手 = **作者加的那一层**（可拖可删）；没有 = **轴那一层**（名字能选，但不能删也不能拖）。 */
    handle?: HTMLAttributes<HTMLElement>
    /** 名字框上的悬停说明。**起点那一格要给**：换它改的是「从哪一列开始钻」，与表格怎么排是
     *  两件事（不写清楚的话，作者会以为它又要动列序）。 */
    tip?: ReactNode
    /** 这一格的名字**现在能不能选**。起点那格在**没开阶梯**时是灰的——那时没有「起点」可言。 */
    disabled?: boolean
    options: { value: string; label: string }[]
    onRename: (v: string) => void
    onRemove?: () => void
  }) => {
    const isLast = index === levels.length - 1
    /** 这一行那一步：**就是 `steps[index]`**——一行 = 一级，指哪打哪（2026-09-25 取消了「翻转」，
     *  口径与那三条理由见 `report-drill.drillStepAt` 那段）。末级没配链尾步时回 `undefined`，
     *  屏幕上就是「不打开」那一档，写回去 = 删掉那一步。 */
    const step: DrillStepSpec | undefined = drillStepAt(steps, index)
    /** 这一行**现在读作哪一档**（八档之一）。末级**没有链尾步**时读出来是 `原位`——那一档在末级
     *  就是「不打开」（写回去 = 删掉那一步，见 `writeChoice`）；链尾手写的 `结束` 也显示成
     *  「不打开」（两个都不开容器、都不给热区，是同一件事），改一下那一档才归到规范形态——
     *  **不迁移老定义**：只读一眼的定义一个字节都不动。
     *
     *  读法只有一处（`stepChoiceOf`），写回也只有一处（`withStepChoice`）：这个面板这一轮就是
     *  把「卡片级那一颗四档」下放到每一级，读写都过那两个纯函数，面板自己不拼协议键。 */
    const choice = stepChoiceOf(step)
    return (
      <div key={rowKey} style={BOX}>
        {/* 块内 6（`GAP.row`）比块间（块身的 8）紧一档：「第 N 级」那一行与它自己那行动作
            是一件事的两行，而与下一级是两件事。 */}
        <RowStack gap={GAP.row}>
          <Row gap={GAP.label}>
            <span style={{ ...TEXT.label, flex: 'none' }}>
              {t('ai.report.design.panel.stepLevel', {
                n: index + 1,
                defaultValue: zh ? `第 ${index + 1} 级` : `Level ${index + 1}`,
              })}
            </span>
            {handle ? <DragHandle props={handle} color={HANDLE_COLOR} /> : <DragHandleSlot />}
            <Tooltip title={tip}>
              <Select
                size="small"
                style={FILL}
                loading={loading}
                disabled={disabled}
                placeholder={t('ai.report.design.panel.drillPick')}
                value={name || undefined}
                showSearch
                onChange={onRename}
                options={options}
              />
            </Tooltip>
            {/* 删除键**轴那层空着不画**（占住那一格宽）：轴是这张卡本身画着的东西，删不掉。
                画一个灰键是另一条路（`RemoveButton` 的 `disabled` 本来就支持），用户 2026-09-23
                否掉了：屏幕上会多出一个点不动的键。 */}
            {handle ? (
              <RemoveButton label={t('ai.report.design.panel.drillRemove')} onClick={() => onRemove?.()} />
            ) : (
              <span style={{ width: W.icon, flex: 'none' }} aria-hidden />
            )}
          </Row>
          {/* **每一级都有这一行**（取消翻转之后才成立，见 `levelChunk` 头那段）：一行 = 一级，问的
              就是「点这一级的格子会怎样」——与定义（`steps[index]`）、运行时（`howAt(comp, j)`）
              三处同一条读法。从前行里写的是「钻进动作」= `steps[index − 1]`，于是第 1 级那块没有
              任何动作行（`steps[-1]` 取不到，屏幕上是一块纯占位的空框），末级那块反倒挂着两行
              长得一样的控件。 */}
          <Field
            label={t('ai.report.design.panel.stepClick', { defaultValue: zh ? '点它的格子' : 'Clicking a cell' })}
            /** 这一行那颗 ⓘ：**规则 + 这一行的两种状态**。规则是 `stepClickHint`；两种状态
             *  （「上面某级选了不往下钻，这一级点不到」与「二维图上末级容器够不着」）从前是块身里
             *  的两句灰字，2026-09-25 撤掉可见文案之后挂到这里——**悬停仍看得到**，判据
             *  `unreachableFrom` / `tailBlocked` 一个没少。换行靠 `whiteSpace: 'pre-line'`。 */
            hint={
              <span style={{ whiteSpace: 'pre-line' }}>
                {[
                  t('ai.report.design.panel.stepClickHint', {
                    defaultValue: zh
                      ? '点这一级的格子会怎样：换到下一级 = 在画布上换成更深的那一维；抽屉／弹窗／页面 = 开一层容器装一份视图（视图里的卡片可以自己再配下钻，一层层进去）；当筛选器 = 只收窄同源的别的卡；高亮 = 只把那一格标出来；跳到某一页 = 跳到那一页并把这一格的取值带过去；不打开 = 这一格点了不做事。最后四种都不再往下钻——后面那几级要靠同源的别的卡推进路径才到得了'
                      : 'What clicking a cell of this level does: “next level” switches the canvas to the deeper dimension; drawer / modal / page open a container holding a view (its cards can drill further, one level at a time); “filter others” narrows the other cards on the same source; “highlight” just marks that cell; “jump to a page” takes that cell’s value to another page; “open nothing” does nothing. The last four do not drill further — deeper levels are only reached if another card on the same source advances the path.',
                  }),
                  unreachableFrom(index)
                    ? t('ai.report.design.panel.stepUnreachable', {
                        defaultValue: zh
                          ? '上面某一级选了「不往下钻」，这一级点不到——从那一级起就不再往下钻了'
                          : 'An earlier level is set to “stop here”, so this level is never reached',
                      })
                    : '',
                  isLast && tailBlocked && drillIsBoxHow(choice as DrillHow)
                    ? t('ai.report.design.panel.tailUnreachable', {
                        defaultValue: zh
                          ? '二维图上的末级容器走不到（最后两层是只显示的轴）。要挂容器就换成表格或一维图型'
                          : 'A tail container is unreachable on a 2-D chart (its last two levels are display-only axes) — use a table or a 1-D chart',
                      })
                    : '',
                ]
                  .filter(Boolean)
                  .join('\n')}
              </span>
            }
          >
            <RowStack gap={GAP.row}>
              {choiceRow(choice, (v) => writeChoice(index, v), choiceOptions(isLast, tailBlocked), step)}
              {/* **跳到某一页**：目标页与「带哪个字段过去」铺在下一行——一行里塞不下三颗，
                  而这一档本来就比别人多一层要问的东西。目标页**不许清空**（`allowClear` 关掉）：
                  `act: 'jump'` 没有 `to` 是一份存不下去的定义，要停止跳转就换上面那一档。 */}
              {choice === 'jump' && step?.jump?.to ? (
                <>
                  <Select
                    size="small"
                    style={FILL}
                    value={step.jump.to}
                    onChange={(v: string) => patchStep(step.from, { jump: { ...step.jump, to: v } })}
                    options={stepPageOptions(step.jump.to)}
                    notFoundContent={
                      <span style={TEXT.hint}>
                        {t('ai.report.design.panel.jumpNoPage', {
                          defaultValue: zh ? '这份报表没有别的正文页' : 'This report has no other body page',
                        })}
                      </span>
                    }
                  />
                  <Select
                    size="small"
                    allowClear
                    style={FILL}
                    loading={loading}
                    value={step.jump.param?.field || undefined}
                    placeholder={t('ai.report.design.panel.jumpFieldPick', {
                      defaultValue: zh ? '带哪个字段过去（不选 = 那格自己的维度）' : 'Which field (none = the cell’s own dimension)',
                    })}
                    onChange={(v?: string) => patchStep(step.from, { jump: setStepJumpField(step.jump!, v) })}
                    options={(fields?.dimensions ?? []).map((d) => ({ value: d.name, label: d.name }))}
                  />
                </>
              ) : null}
              {/* **高亮**：谁跟着一起标。它仍是**卡片级**的键（`selectStyle`）——它管的是「标谁」，
                  与「在哪一级高亮」是两件事；两块都选了高亮时这一颗是同一个键，两边同步。
                  缺省那一侧写回 `undefined`（删键）：`scope:'card'` 就是缺省，写出来只是白涨字节。
                  `fade` 不在面板上（本期不做）：它只是一个淡化系数、缺省 0.45 已经合用。 */}
              {choice === 'select' ? (
                <Segmented
                  size="small"
                  block
                  value={selectScope}
                  onChange={(v) => {
                    const st = comp.selectStyle ?? {}
                    const next = { ...st, scope: v === 'source' ? ('source' as const) : undefined }
                    onChange({ selectStyle: next.scope === undefined && next.fade === undefined ? undefined : next })
                  }}
                  options={(['card', 'source'] as const).map((v) => ({
                    value: v,
                    label: t(`ai.report.design.panel.selectScopes.${v}`, {
                      defaultValue:
                        v === 'source' ? (zh ? '同源的卡一起标' : 'Same source too') : zh ? '只标这一格' : 'Only this cell',
                    }),
                  }))}
                />
              ) : null}
            </RowStack>
          </Field>
          {/* 这一行的状态与「还没挑视图」那几句**从块身撤掉了**（2026-09-25 用户：「配置面板中
              所有的提示文案全部删除掉，鼠标 hover 的 tips 除外」）：两种状态挂进本行那颗动作控件
              的 ⓘ（见上面 `hint`），「还没挑视图」在视图那颗下拉的空态里（点开才看得到）。
              判据一个没少：`unreachableFrom` / `tailBlocked` 照旧算着。 */}
        </RowStack>
      </div>
    )
  }

  return card(
    // 这一层**是 fragment、不是 div**：块身自己就是「列 + 同一个 8 的间距」，再套一个同款 div 是白套；
    // 更要紧的是 `Block` 按「块身里有没有东西」决定画不画块身，套一层 div 就**永远算有东西**——
    // 关掉下钻时卡片底下会多出一条 16px 谁也说不清是什么的空白。空就得让它真的空。
    // （fragment 能被数准靠的是 kit 里的 `hasContent`：`Children.toArray` **不展开 fragment**，
    // 早先直接数长度时，这一句「空」它是读不出来的。）
    <>
      {/* **关着就什么都不画**（用户 2026-09-25：「下钻关闭状态不要显示任何内容」）：块身里
          **一个字符都没有**，`Block` 于是连块身一起收起来，这张卡退化成「标题 + ⓘ + 右侧开关」
          一条。ⓘ 里那句仍然说着这一颗是干什么的（**开之前**要看的东西）。
          「点一格」这一栏从前**恒在**（理由：当筛选器/高亮不需要任何阶梯）——现在它跟着开关走：
          这两种形态要先打开下钻才配得到。这是用户点名要的那条（屏幕上不留东西），
          代价写在 `docs/REPORT-DRILL-MODES-PLAN.md` §12 第 113 条。 */}
      {enabled ? (
        <>
          {/* 再往下是这条路径的名字与级数。**说明样式**（`Hint`：12px 次要色）改成了一条
              **现状读数**（`StatusChip`：胶囊 + 读数加粗）——用户 2026-09-23：「样式优化」。
              级数写在这儿而不是进 ⓘ，是因为它是**当下的事实**（配到第几级、还差几级到上限），
              扫一眼就要能看到；ⓘ 里那句说的是「点一下会怎样」，规则而非现状。
              「下钻路径」四个字留在这儿（它是这一行在说什么），没有跟着开关一起搬走。 */}
          <StatusChip
            label={t('ai.report.design.panel.drillPath', { defaultValue: zh ? '下钻路径' : 'Drill path' })}
            value={t('ai.report.design.panel.stepCount', { n: levels.length, max: MAX_DRILL_LEVELS })}
          />

          {/* 一级一块。轴那几层在前（只读）、作者加的那截在后（可拖可删），**加号回到最底下**：
              它在前几轮被放在「路径」与「动作」之间，正好把该连读的两段切开，而且看着像路径的块尾。 */}
          {axis.map((name, i) =>
            levelChunk({
              rowKey: `axis-${i}`,
              index: i,
              name,
              // **起点那一格也能选维度了**（2026-09-26 解耦）：换它写回的是**阶梯的开头**
              // （`levels[0]`），**不动 `query.dimensions`**——表把每一维都画着，「从哪一列开始钻」
              // 与「表怎么排」是两件事。协议上只有图仍要求 `levels[0]` 等于画着的那根轴
              // （`drillSyncPrefix` 的 `headMode` 管着这条），表那边 sidecar 只要求它是某一维。
              // **三档各用各的键**（不是同一个键三份 defaultValue）：catalog 里有值就会盖掉
              // `defaultValue`，同一个键三份写法最后只会显示出其中一句。
              tip: isChart
                ? t('ai.report.design.panel.drillAxisTipChart', {
                    defaultValue: zh
                      ? '图只画一根轴，下钻就从它起步——这一格改不了（要换先改「维度」里那一根）'
                      : 'A chart draws a single axis — that is where the drill starts, and this cell cannot change it (change the axis in Dimensions first)',
                  })
                : levels.length
                  ? t('ai.report.design.panel.drillAxisTip', {
                      defaultValue: zh
                        ? '这一格是下钻的起点（第一个能点的维度）——换它只改「从哪一列开始钻」，表格怎么排不变'
                        : 'Where the drill starts (the first clickable dimension) — changing it does not reorder the table',
                    })
                  : t('ai.report.design.panel.drillAxisTipIdle', {
                      defaultValue: zh
                        ? '还没开下钻：开着之后这一格就是起点（换它只改从哪一列开始钻，表格怎么排不受影响）'
                        : 'Drill is off: once it is on, this cell is where the drill starts (changing it does not reorder the table)',
                    }),
              // **两种时候这一格是灰的**：① 没开阶梯——那时没有「起点」可言，这一行只是在说
              // 「你现在画着哪一维」；② **图**——它只画一根轴（二维图两根），协议要求起点逐位就是
              // 那几根，列出来让它选反而会造出一份存不进去的定义（sidecar 的 `DRILL_LEVEL_MISMATCH`）。
              disabled: !levels.length || isChart,
              options: axisOptions(name),
              onRename: (v: string) => writeSteps(drillStepsForLevels(steps, [v, ...levels.slice(1)])),
            }),
          )}

          <SortableList ids={tailIds} onMove={(a, b) => writeLevels(moveItem(tail, tailIds.indexOf(a), tailIds.indexOf(b)))}>
            {tail.map((name, i) => (
              <SortableItem key={tailIds[i]} id={tailIds[i]}>
                {(handle) =>
                  levelChunk({
                    rowKey: tailIds[i],
                    index: axis.length + i,
                    name,
                    handle,
                    // 别的层（含轴那几层）已占的名字不再出现在候选里：同一层钻两次是份错的定义
                    options: unusedValues(names, [...axis, ...tail.filter((_, j) => j !== i)], name).map((n) => ({
                      value: n,
                      label: n,
                    })),
                    onRename: (v: string) => writeLevels(tail.map((x, j) => (j === i ? v : x))),
                    onRemove: () => writeLevels(tail.filter((_, j) => j !== i)),
                  })
                }
              </SortableItem>
            ))}
          </SortableList>

          {/* 日期链一键填充这颗**按内容宽**（`flex: 'none'`），加号那颗吃掉剩下的整行——它是
              这一节的块尾动作，通栏与别处的加号一个样。 */}
          <Row gap={GAP.row}>
            <span style={FILL}>
              <AddButton
                disabled={levels.length >= MAX_DRILL_LEVELS || !freeDim}
                onClick={() => writeLevels([...tail, freeDim])}
              >
                {t('ai.report.design.panel.drillAdd')}
              </AddButton>
            </span>
            {chain && chain.length > axis.length ? (
              <Button
                size="small"
                style={{ flex: 'none' }}
                onClick={() => writeLevels(chain.slice(axis.length))}
              >
                {t('ai.report.design.panel.drillDateFill')}
              </Button>
            ) : null}
          </Row>


          {/* 这里原本有两条**行内红字**（`drillTooDeep` / `drillOverBudget`：超层数、钻到底的过滤
              条件超预算——「不能等用户钻到第 3 层才炸」，§6.2）。**2026-09-25 撤掉可见文案**
              （用户：「配置面板中所有的提示文案全部删除掉，鼠标 hover 的 tips 除外」）之后，
              两条**没丢**：它们挂在卡标题那颗 ⓘ 里（`cardHint`，悬停才看得到），判据
              `tooDeep` / `overBudget` 照旧算着。再往前还有一条黄字（`drillSlow`）与一条
              「已物化到第 N 级」（`drillDepth`），**用户 2026-09-23 就让删了**——那是
              「理论上会更慢/更深」那类话。三把键都留在语言包里（§6 ⑤）；`drillDepth` 那条链
              （`cubeHead` → `head` → `drilled`）随之整条成了死代码，一并摘掉——将来真要显示
              物化深度，从 `ReportDesigner` 那处取头的地方重新接。 */}

        </>
      ) : null}

      {/* 块身末尾那一节（「下钻参数」）。**显不显示由上面那一层定**（`drillOn ? … : null`）——
          它不是这一节的配置，只是同住一张卡。这里再按 `enabled` 收一道，是「关着就什么都不画」
          那句话的同一条：两处判据本来就同源（`drillOn` = `drillLevelsOf(comp).length > 0`）。
          **`keepWhenOff` 那一档是给对比卡的**（见那个 prop 的长注）：它关着时块身里放着那颗
          「跟随下钻」开关，收掉就等于把这颗开关从屏幕上抹掉。 */}
      {enabled || keepWhenOff ? children : null}
    </>,
  )
}

/** 图片块专有的那一节（`component.image`，只有 `type==='image'` 有，T7）。
 *
 *  **只有三样东西**：换图、怎么铺、替代文字。为什么没有第四个块——数据/筛选/下钻对一张图都不
 *  成立（它不取数、不筛、不钻），sidecar 那一头也是这么判的（`IMAGE_HAS_DATA`：图片块带 `data`
 *  就是硬错）。所以这一节不套 `Block`，它是**整张面板**，与文本块同一档。
 *
 *  **没有「移除图片」**：清掉 `data` 会在定义里留下一个 `image` 块而没有图，那份定义**存不下去**
 *  （`IMAGE_MISSING`）——面板给出一个存不下去的动作，比不给更坏。要去掉这张图就是去掉这张卡片
 *  （画布上那支删除），那一支本来就在。
 *
 *  **换图按钮排在第一个**：它改的是这一格**是什么**，而 `fit`/`alt` 改的是它**怎么看**。图都没
 *  选对的时候，下面两条调了也白调。
 *
 *  替代文字那颗输入框的 `maxLength` 取自 `MAX_IMAGE_ALT`（与 `report_schema.MAX_IMAGE_ALT` 同值）：
 *  超长在 sidecar 那头是 `BAD_IMAGE`，与其存的时候被驳回，不如打字的时候就打不进去。 */
function ImageFields({ comp, onChange }: { comp: ReportComponent; onChange: (patch: Partial<ReportComponent>) => void }) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  /** 正在换图（选文件框开着的时候）。**只挡连点**：那颗按钮点一下会开一个系统模态窗，它自己就
   *  把后面的点击挡在外面了；这里防的是「上一张还没读完又点一次」——异步回来晚的那一张会盖掉早的。 */
  const [busy, setBusy] = useState(false)
  const src = imageSrcOf(comp)
  const fit = imageFitOf(comp)

  const repick = async () => {
    setBusy(true)
    try {
      const data = await pickImageData()
      // 取消（`null`）什么都不做：图还是原来那张。**不写 `fit`/`alt`**——换图换的是那张图，
      //  怎么铺与替代说明是作者对这个位置的要求，换一张图不该把它们悄悄重置。
      if (data) onChange({ image: { ...imageOf(comp), data } })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Field
        label={t('ai.report.design.panel.image', { defaultValue: zh ? '图片' : 'Image' })}
        /* 还没选图（`IMAGE_MISSING`：这一格空着保存会被拒）原先缩略图那个位置是一句红字，
           2026-09-25 进 ⓘ（用户：「配置面板中所有的提示文案全部删除掉，鼠标 hover 的 tips 除外」）
           ——**位置上只剩空**，警告在悬停里，一条没少。 */
        hint={
          src
            ? undefined
            : t('ai.report.design.image.missing', { defaultValue: zh ? '这一格还没有图' : 'No picture yet' })
        }
        action={
          <HeadButton style={side()} loading={busy} onClick={() => void repick()}>
            {t('ai.report.design.panel.imageRepick', { defaultValue: zh ? '换一张' : 'Replace' })}
          </HeadButton>
        }
      >
        {/* 缩略图只是**给作者看的那一眼**（确认换对了没有），不是渲染面：它不需要按 `fit` 摆，
            整张铺进这一格反而看得更清楚——`fit` 的效果在画布上那张卡里。高度钉住，换图时面板
            不跟着跳。`objectFit: 'contain'` 是给非等比图的：整张都得看见，不能裁。 */}
        {src ? (
          <img
            src={src}
            alt={imageAltOf(comp)}
            style={{ display: 'block', width: '100%', height: 84, objectFit: 'contain', background: '#f4f6fa', borderRadius: 4 }}
          />
        ) : null}
      </Field>
      <Field
        label={t('ai.report.design.panel.imageFit', { defaultValue: zh ? '铺法' : 'Fit' })}
        /* 三种铺法各是什么意思：原来是分段器下面那句随选择变的小字，2026-09-25 进 ⓘ。 */
        hint={t(
          fit === 'contain'
            ? zh ? '整张放进这一格，短的那边留白' : 'Fit the whole picture inside; the shorter side is padded'
            : fit === 'cover'
              ? zh ? '铺满这一格，多出来的边裁掉' : 'Fill the cell and crop the overflow'
              : zh ? '拉满这一格，比例会变形' : 'Stretch to the cell; the aspect ratio changes',
        )}
      >
        <Segmented
          size="small"
          block
          value={fit}
          onChange={(v) => onChange({ image: { ...imageOf(comp), fit: v as ReportImageFit } })}
          options={IMAGE_FIT_ORDER.map((v) => ({ value: v, label: t(`ai.report.design.imageFit.${v}`) }))}
        />
      </Field>
      <Field label={t('ai.report.design.panel.imageAlt', { defaultValue: zh ? '替代文字' : 'Alt text' })}>
        <Input
          size="small"
          value={imageAltOf(comp)}
          maxLength={MAX_IMAGE_ALT}
          placeholder={t('ai.report.design.panel.imageAltHint', { defaultValue: zh ? '一句话说明这张图' : 'One line describing it' })}
          onChange={(e) => {
            const alt = e.target.value
            // 空串**删键**（与「没有替代文字」是同一件事）：文档里因此只有一种写法，也不会因为
            //  点开面板看一眼、打字又删掉就多出一个空字符串把 `docDirty` 点亮。
            const next = { ...imageOf(comp) }
            if (alt) next.alt = alt
            else delete next.alt
            onChange({ image: next })
          }}
        />
      </Field>
    </>
  )
}

/** 对照的配置（`component.compare`）——**对比卡与指标卡共用这一节**。
 *
 *  **四档对照值合在一颗控件里**（无对照 / 固定值 / 第二个指标 / 同期），与 `baseline` 那个判别式
 *  一一对应。拆成「有没有对照」与「对照从哪来」两颗，就会出现「关着、可还选着第二个指标」这种写不进
 *  协议的中间态，面板得自己编一条规则去消解它。
 *
 *  `measure` 那档**不带表达式**：对照就是 `query.measures[1]`（见 `ReportBaseline`），所以这一档
 *  报出的是**取数结果里那一列的真名**（拿不到结果时退回一句泛称）。查询里只有一个指标时改说一句
 *  「先再加一条指标」——渲染侧遇到这种情况会**静默**退化成「没有对照」（屏幕上是一张只有「本期」
 *  一列的卡，看着像数据缺了），sidecar 那边也拒（`COMPARE_NEEDS_MEASURE`）。
 *
 *  `period`（同期）那档与前两档**不是一件事**：它的对照列是引擎多算出来的，而「多算的那一列」要
 *  一条日期窗才存在（把窗平移一个周期再归并一次）。所以这一档的开关状态由**报表的筛选器**决定，
 *  不是由这张卡自己：恰好一条 `dateRange` 时才可选，否则置灰 + 一句为什么——与 `measure` 那档
 *  「只有一个指标」同款处置（**选得了 ≠ 画得出来**，所以选得了的那两档另有一句现状提示）。
 *
 *  `variant`（T8）：指标卡上挂的是**一枚涨跌徽标**（`▲ +24.0%`），算的是同一份 `compareModel`，
 *  但它没有对照列——所以比对比卡少两样：`measure`（指标卡只画一个指标，没有第二个可当对照）、
 *  `show`（没有列可显隐）。这两样在 sidecar 上也被拒
 *  （`report_schema._validate_compare` 里那段 `if ctype == "kpi"`）——**面板给得出的配置必须
 *  恰好是那边认得的配置**，多给一样就是「面板配了、保存被拒」。
 *  **第三样（对照列名）2026-09-27 起两边都收**（`§22.9` G2/D5）：指标卡上它印成徽标左边那句
 *  「较上月」，sidecar 那条拒也同期去掉了——**两处一起动**，只动一边的症状与上面那句正相反
 *  （面板给得出、保存被拒）。
 *
 *  **没有对照时，那四档列开关与涨跌口径一律置灰**：对照值都没有，「差额」是一列不存在的数、方向标
 *  也没有可指的方向。置灰的理由走 `hint`——那颗开关自己收不到鼠标事件（同「合计行」那颗）。
 *
 *  写回**一律删键**：四档全开不写 `show`、`up` 不写 `goodWhen`、`none` 不写 `baseline`，三样都没有
 *  就是 `compare: undefined`。一份「什么都没配」的对比卡与一张新卡因此在文档里逐字相同，不会因为
 *  点开面板看一眼就多出一个空对象把 `docDirty` 点亮。
 *
 *  `period` 那档的 `mode` **照写**（`prev` 也写进去）：`ReportBaseline` 把这一支的 `mode` 声明成
 *  必填，与 `const` 必带 `value` 同理——判别式的每一支各自带全自己的载荷，别处就不必再补缺省。 */
function CompareFields({
  comp,
  cols,
  filters,
  variant = 'compare',
  onChange,
}: {
  comp: ReportComponent
  /** 本卡取数结果里的指标列名（`outputMeasureColumns`）：只用来把 `measure` 那档的对照报出真名 */
  cols: readonly string[]
  /** 本报表的筛选器：只用来数「有几条日期区间」——`period` 那档可不可选全看它（两档共用） */
  filters?: readonly ReportFilter[]
  /** 哪一类卡片在用这一节。指标卡少两样（见上面那段），默认是对比卡 */
  variant?: 'compare' | 'kpi'
  onChange: (patch: Partial<ReportComponent>) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const isKpi = variant === 'kpi'
  const spec = compareOf(comp)
  /** 版面那六档（§22.10 S1–S4 + S5）。**`compareOf` 里没有它**：它是纯版面，一行数据都不读，
   *  与 `compareModel` 那条链无关——两个归一化各归各的。 */
  const style = compareStyleOf(comp)
  /** 查询里配了几个指标（**不是**取数结果里几个）：口径与 sidecar 的 `_validate_compare_measure`
   *  同源——那边数的是 plan 的列、这里数的是 query 的条目，问的是同一个「第二个指标在不在」。
   *  用 query 而不用结果，是因为结果还没回来时它会是空表，那句提示就会在每一次打开面板时闪一下。 */
  const measureCount = (comp.data?.query?.measures ?? []).length
  /** 查询里配了几个分组维度。**合计那一行是「把维度清空再算一遍」**，一个维度都没有的卡整张就是
   *  一行合计，标了也不会多出任何东西——那颗开关因此置灰并说明（与表格那颗同一条判据：
   *  面板问的是 query，抑制问的是取数结果的维度列，同源）。 */
  const dimCount = (comp.data?.query?.dimensions ?? []).length
  const baseName = cols[1] || t('ai.report.design.panel.compareMeasure', { defaultValue: zh ? '第二个指标' : '2nd metric' })
  /** 这份报表的日期区间筛选器。**数的是「恰好一条」而不是「有没有」**：同期对照要拿一条窗去平移，
   *  两条的时候引擎不知道该信哪一条（`report_cube.py` 那条视图只带一个 `filter` id），所以两条与
   *  零条一样是「选不了」——但两句提示说的不是一回事，得分开说。 */
  const rangeFilters = (filters ?? []).filter((f) => f.control === 'dateRange')
  const canPeriod = rangeFilters.length === 1

  /** 唯一的写出口。`patch` 里给哪样就改哪样，没给的沿用当前归一化后的值（`compareOf` 的缺省）。 */
  const write = (patch: {
    kind?: CompareBaselineKind
    value?: number
    mode?: ComparePeriodMode
    label?: string
    show?: CompareSpec['show']
    goodWhen?: CompareGoodWhen
    /** 排序（§22.10 G2）。**键在 `patch` 里而值是 `undefined` = 关掉排序**——「不改它」是不给
     *  这个键，两件事得分开（所以下面判的是 `in`，不是 `??`）。 */
    sort?: CompareSpec['sort']
    /** 「只看前 N 行」。同上：键在 `patch` 里而值是 `undefined` = 全画。 */
    top?: number
    /** 表尾合计行（§22.10 G3）。同上：键在 `patch` 里而值是 `undefined` = 关掉。 */
    totals?: boolean
    /** 版面那六档（§22.10）。给的是**整份归一化结果**（面板那边改一格就是 `{...style, tier: v}`）——
     *  与上面几个「值就是文档值」的键不同，这个要再序列化一道（只写非缺省的档）。 */
    style?: CompareStyleSpec
  }) => {
    const kind = patch.kind ?? spec.kind
    const label = (patch.label ?? spec.baseLabel ?? '').trim()
    const show = patch.show ?? spec.show
    // 切到「固定值」时给它个 0，不留空：协议要求 `const` 必须带 `value`（空着是一份存不下去的定义），
    // 而 0 是个正当的对照值——差额就等于本期，差额率本来就不给（对照为 0 时除零不给「∞」）。
    const value = kind === 'const' ? patch.value ?? spec.value ?? 0 : 0
    const next: ReportCompare = {}
    if (kind === 'const') next.baseline = { kind: 'const', value, ...(label ? { label } : {}) }
    else if (kind === 'measure') next.baseline = { kind: 'measure', ...(label ? { label } : {}) }
    // `mode` 照写（含 `prev`）：`ReportBaseline` 把这一支的 `mode` 声明成必填，判别式的每一支各自
    // 带全自己的载荷（同 `const` 必带 `value`），别处就不必再补一次缺省。
    else if (kind === 'period') {
      next.baseline = { kind: 'period', mode: patch.mode ?? spec.mode ?? 'prev', ...(label ? { label } : {}) }
    }
    // 只写**关掉的那几档**：四档全开时这个键整个不写（协议里「不写」与「逐个写 true」是一回事，
    // 文档里因此只有一种写法）。指标卡**一概不写**：它那一节里根本没有列可显隐，写进去就是
    // sidecar 会拒的死键（见 `variant` 那段）。
    if (!isKpi && !(show.base && show.diff && show.pct && show.bar)) {
      const out: NonNullable<ReportCompare['show']> = {}
      if (!show.base) out.base = false
      if (!show.diff) out.diff = false
      if (!show.pct) out.pct = false
      if (!show.bar) out.bar = false
      next.show = out
    }
    if ((patch.goodWhen ?? spec.goodWhen) === 'down') next.goodWhen = 'down'
    // 排序与前 N（§22.10 G2）：**键在 `patch` 里才动它**（见上面那段）。指标卡上一概不写——
    // 它只有一行，`sort`/`top` 是 sidecar 会拒的死键（与 `show` 同一条）。
    const sort = !isKpi && 'sort' in patch ? patch.sort : spec.sort
    const top = !isKpi && 'top' in patch ? patch.top : spec.top
    if (sort?.by) next.sort = { by: sort.by, dir: sort.dir }
    if (top !== undefined) next.top = top
    // 表尾合计（§22.10 G3）：**只写字面 `true`**——关掉就是不写这个键（`compareOf` 那面也只认
    // 字面 `true`）。指标卡上一概不写：那张卡只有一行，没有表尾（同 `sort`/`top` 那条）。
    const totals = !isKpi && 'totals' in patch ? patch.totals : spec.totals
    if (totals) next.totals = true
    // 版面（§22.10 S1–S3 + S5）。**每次写都要带上它**：`next` 是从零搭的，漏掉这一行就会
    // 「改一下对照值，标题没了」——所以不给 `patch.style` 时沿用当前那份（与 `show` 同款）。
    // **指标卡上一概不写**（与 `show`/`sort`/`top` 同一条）：那张卡没有表格，六档都没有落点，
    // sidecar 也会拒。所以一份从别处混进 `style` 的指标卡定义，在这里改一下对照值就自愈了。
    const st = isKpi ? undefined : ('style' in patch ? patch.style : style)
    const styleOut = st ? compareStyleWrite(st) : undefined
    if (styleOut) next.style = styleOut
    onChange({ compare: Object.keys(next).length ? next : undefined })
  }

  /** `period` 那档**还要再多一个条件**：有个能平移的窗。没有的话「对照」那一列根本不会出现
   *  （引擎算不出来），四档开关因此与「没有对照」时一样置灰。 */
  const hasBase = spec.kind === 'period' ? canPeriod : spec.kind !== 'none'
  /** 这一档的**现状**（「对照取的是哪一列」「同期缺一条日期窗」这类）。
   *
   *  **它随配置变，本不该藏起来**——原先是块身里的一句灰字/黄字，2026-09-25 用户口径
   *  （「配置面板中所有的提示文案全部删除掉，鼠标 hover 的 tips 除外」）之后挂进这张卡自己的
   *  ⓘ：信息一条没少（**含两条警告**：第二个指标不存在、同期没有/多于一条日期窗——那两条说的是
   *  「这一档现在算不出对照列」），只是要悬停。拼在 `compareHint` 下面，换行走 `pre-line`。 */
  const stateNote = spec.kind === 'measure'
    ? measureCount < 2
      ? t('ai.report.design.panel.compareNeedMeasure', {
          defaultValue: zh
            ? '对照取的是**第二个指标**，但这条查询只有一个——先在上面「指标」里再加一条'
            : 'The baseline is the second metric, but this query has only one — add another under Metrics above',
        })
      : t('ai.report.design.panel.compareBaseIs', {
          name: baseName,
          defaultValue: zh ? '对照取的是「{{name}}」这一列' : 'The baseline is the “{{name}}” column',
        })
    : spec.kind === 'period'
      ? rangeFilters.length === 0
        ? t('ai.report.design.panel.compareNeedRange', {
            defaultValue: zh
              ? '同期对照是把日期窗往前挪一个周期再算一遍，所以报表里得先有**一条日期区间筛选器**——去左边筛选器那一栏加一条'
              : 'A period baseline re-runs the query over the date window shifted back one period, so the report needs one date-range filter first — add one in the Filters tab',
          })
        : rangeFilters.length > 1
          ? t('ai.report.design.panel.compareTooManyRanges', {
              count: rangeFilters.length,
              defaultValue: zh
                ? '报表里有**{{count}} 条**日期区间筛选器，同期对照不知道该拿哪一条当时间轴——只留一条'
                : 'The report has **{{count}}** date-range filters; a period baseline needs exactly one to use as the timeline',
            })
          : t('ai.report.design.panel.comparePeriodHint', {
              name: rangeFilters[0].label || rangeFilters[0].field,
              mode:
                (spec.mode ?? 'prev') === 'yoy'
                  ? t('ai.report.design.panel.compareYoy', { defaultValue: zh ? '去年同期' : 'Last year' })
                  : t('ai.report.design.panel.comparePrev', { defaultValue: zh ? '上一期' : 'Previous' }),
              defaultValue: zh
                ? '按「{{name}}」当前选的那段窗，往前挪「{{mode}}」那么长再算一遍；窗没选（或只选了一端）时对照列是空的'
                : 'Shifts the window currently selected in “{{name}}” back by “{{mode}}” and re-runs; with no window (or only one end) the baseline column stays empty',
            })
      : ''
  const offHint = t('ai.report.design.panel.compareNoBase', { defaultValue: zh ? '先选一个对照值' : 'Pick a baseline first' })
  /** 「跟什么比」那一格的候选词（见那颗 `AutoComplete` 的长注释）：**词是这几个，前缀看卡片**
   *  ——指标卡印「较X」（徽标左边），对比卡印「X」（列名）。五个词取自最常见的几种对照，
   *  而这个字段永远允许自己写。 */
  const comparePresets = [
    t('ai.report.design.panel.comparePresetBudget', { defaultValue: zh ? '预算' : 'budget' }),
    t('ai.report.design.panel.comparePresetTarget', { defaultValue: zh ? '目标' : 'target' }),
    t('ai.report.design.panel.comparePresetPlan', { defaultValue: zh ? '计划' : 'plan' }),
    t('ai.report.design.panel.comparePresetLastMonth', { defaultValue: zh ? '上月' : 'last month' }),
    t('ai.report.design.panel.comparePresetLastYear', { defaultValue: zh ? '去年同期' : 'last year' }),
  ]
  /** 四档列开关。`show` 传**整份**（不是只给这一档）：`write` 那边就不必再合并一次两份 `show`。 */
  const showPill = (key: keyof CompareSpec['show'], label: string) => (
    <SwitchPill
      key={key}
      label={label}
      checked={spec.show[key]}
      disabled={!hasBase}
      hint={hasBase ? undefined : offHint}
      onChange={(v) => write({ show: { ...spec.show, [key]: v } })}
    />
  )

  return (
    <>
      <Field
        label={t('ai.report.design.panel.compare', { defaultValue: zh ? '对比' : 'Comparison' })}
        hint={
          <span style={{ whiteSpace: 'pre-line' }}>
            {[
              isKpi
                ? t('ai.report.design.panel.compareKpiHint', {
                  defaultValue: zh
                    ? '指标卡上挂的是一枚涨跌徽标（▲ +24.0%）：拿一个手填的固定值（预算 / 目标）或同一段窗往前挪一期的同期数与这个数比。差额、差额率、方向都由取数结果现算，只有同期那一档要多算一遍。下面那个名字印在徽标**左边**（「较预算 ▲ +24.0%」）——不填就是一枚光秃秃的徽标。'
                    : 'The KPI carries one delta badge (▲ +24.0%): compare this number against a fixed value (budget, target) or the same window shifted back one period. Diff, rate and direction come from the result; only the period one re-runs the query. The name below is printed to the **left** of the badge (“vs budget ▲ +24.0%”); leave it empty for a bare badge.',
                })
                : t('ai.report.design.panel.compareHint', {
                  defaultValue: zh
                    ? '对照值可以是手填的一个固定值、查询里的第二个指标，或同一段窗往前挪一期的同期数。前两档的差额、差额率、方向都由取数结果现算，不额外查库；同期那一档要多算一遍。'
                    : 'The baseline is a fixed number, the query’s second metric, or the same window shifted back one period. The first two need no extra query; the period one re-runs it.',
                }),
              stateNote,
            ]
              .filter(Boolean)
              .join('\n')}
          </span>
        }
      >
        <RowStack>
          {/* 四档（指标卡上是三档）**一排摆不下**：`SegRows` 折成 2+2 那两排，
              「第二个指标」才不会被省略号吃掉——见那颗组件的长注释。 */}
          <SegRows
            value={spec.kind}
            onChange={(v) => write({ kind: v as CompareBaselineKind })}
            options={[
              { value: 'none', label: t('ai.report.design.panel.compareNone', { defaultValue: zh ? '无对照' : 'None' }) },
              { value: 'const', label: t('ai.report.design.panel.compareConst', { defaultValue: zh ? '固定值' : 'Fixed' }) },
              // 「第二个指标」那一档**指标卡上不出现**：它只画一个指标，没有第二个（见 `variant`）
              ...(isKpi ? [] : [{
                value: 'measure',
                label: t('ai.report.design.panel.compareMeasure', { defaultValue: zh ? '第二个指标' : '2nd metric' }),
              }]),
              // **选不了时置灰**（antd 的选项级 `disabled`）：没有那条日期窗，这一档写进文档也画不出
              // 对照列——见上面 `canPeriod`。理由在下面那段 `Hint` 里说，不在按钮上挂 tooltip：
              // 灰掉的选项收不到悬停，说了也读不到（同「合计行」那颗的做法）。
              { value: 'period', label: t('ai.report.design.panel.comparePeriod', { defaultValue: zh ? '同期' : 'Period' }), disabled: !canPeriod },
            ]}
          />
          {/* 「上一期 / 去年同期」：**判别式里那一支的载荷**，与固定值那档的填数框同一个位置。
              两种模式一问就懂，所以是分段器不是下拉（同「涨跌口径」那颗）。 */}
          {spec.kind === 'period' ? (
            <Segmented
              size="small"
              block
              value={spec.mode ?? 'prev'}
              onChange={(v) => write({ mode: v as ComparePeriodMode })}
              options={[
                { value: 'prev', label: t('ai.report.design.panel.comparePrev', { defaultValue: zh ? '上一期' : 'Previous' }) },
                { value: 'yoy', label: t('ai.report.design.panel.compareYoy', { defaultValue: zh ? '去年同期' : 'Last year' }) },
              ]}
            />
          ) : null}
          {/* 对照列名（表头）：**各档都认**（固定值那档也要有名字，不然「预算」这类对照在表头里
              一律写「对照」）。固定值那档左边多一个填数的框，与它平分这一行。
              **指标卡上这一格 2026-09-27 起也放出来了**（`§22.9` G2/D5，sidecar 那条 `BAD_COMPARE`
              同期解禁）：它的落点是数值那一行**徽标左侧**那句「较上月」——读者不知道在跟什么比，
              光一枚 `▲ +24.0%` 是个没头没尾的数。所以两个 `variant` 共用同一行控件，
              只有提示语不一样（指标卡印的是 `vs` 不是表头）。 */}
          {spec.kind === 'none' ? null : (
            <RowWide>
              {spec.kind === 'const' ? (
                <InputNumber size="small" style={FILL} value={spec.value ?? 0} onChange={(v) => write({ value: v ?? 0 })} />
              ) : null}
              {/* **一格填的是名字，另一格才是数**（用户 2026-09-27：「固定值右侧跟什么比填写什么？」
                  ——固定值那一档左边那颗是数值，右边这颗是**读者看到的那几个字**：指标卡上它印在
                  徽标左边（「较预算 ▲ +24.0%」），对比卡上它是那一列的表头。空着就印「对照」/
                  一枚光秃秃的徽标，都还能看，所以它不是必填。

                  **能选，但不能只给选**（同一条追问的后半句「能否使用选择器？」）：这个名字是作者
                  自己造的词（预算 / 目标 / 计划 / 去年 Q4），**数据里没有它**——没有哪一列、哪一个
                  参数能当它的源，所以纯选择器会当场把「写一个自己的词」这条路堵死。`AutoComplete`
                  正是这个形状：点开有一列常填的候选，也能自己写。候选词是**两种前缀**（指标卡
                  「较X」，对比卡是列名「X」），词本身同一个。 */}
              <AutoComplete
                size="small"
                style={FILL}
                value={spec.baseLabel ?? ''}
                options={comparePresets.map((w) => ({ value: isKpi ? (zh ? `较${w}` : `vs ${w}`) : w }))}
                placeholder={
                  isKpi
                    ? t('ai.report.design.panel.compareVs', {
                      defaultValue: zh ? '跟什么比，如「较预算」' : 'Compared with what, e.g. “vs budget”',
                    })
                    : t('ai.report.design.panel.compareLabel', {
                      defaultValue: zh ? '这一列的列名，如「预算」' : 'That column’s name, e.g. Budget',
                    })
                }
                onChange={(v: string) => write({ label: v })}
              />
            </RowWide>
          )}
          {/* 这一档的**现状**（对照取的是哪一列 / 同期缺窗、多窗）**从块身撤掉了**（2026-09-25
              用户：「配置面板中所有的提示文案全部删除掉，鼠标 hover 的 tips 除外」）——它挂在这张卡
              自己的 ⓘ 里（`stateNote`，见上面那段），**含两条警告**。原来那句「在屏幕上（不进 ⓘ）」
              的理由（它随配置变）没有变，只是口径换了：屏幕上不放文案。 */}
        </RowStack>
      </Field>

      {/* 出哪几列——**指标卡上没有这一节**：它一格列都不画，徽标就一枚（`variant` 那段）。 */}
      {isKpi ? null : (
        <Field label={t('ai.report.design.panel.compareShow', { defaultValue: zh ? '显示哪几列' : 'Columns' })}>
          <RowStack>
            {showPill('base', spec.baseLabel || t('ai.report.compare.base', { defaultValue: zh ? '对照' : 'Baseline' }))}
            {showPill('diff', t('ai.report.compare.diff', { defaultValue: zh ? '差额' : 'Diff' }))}
            {showPill('pct', t('ai.report.compare.pct', { defaultValue: zh ? '差额率' : 'Diff %' }))}
            {showPill('bar', t('ai.report.compare.bar', { defaultValue: zh ? '对比条' : 'Bar' }))}
          </RowStack>
        </Field>
      )}

      <Field
        label={t('ai.report.design.panel.compareGood', { defaultValue: zh ? '涨跌口径' : 'Good direction' })}
        hint={
          isKpi
            ? t('ai.report.design.panel.compareGoodHintKpi', {
              defaultValue: zh
                ? '涨是好还是跌是好。这一个词同时决定徽标的颜色与方向标'
                : 'Whether up or down is good — it drives both the badge’s colour and its arrow',
            })
            : t('ai.report.design.panel.compareGoodHint', {
              defaultValue: zh
                ? '涨是好还是跌是好。这一个词同时决定差额那一格的颜色与方向标'
                : 'Whether up or down is good — it drives both the diff cell’s colour and the arrow',
            })
        }
      >
        <Segmented
          size="small"
          block
          disabled={!hasBase}
          value={spec.goodWhen}
          onChange={(v) => write({ goodWhen: v as CompareGoodWhen })}
          options={[
            { value: 'up', label: t('ai.report.design.panel.compareUp', { defaultValue: zh ? '涨是好' : 'Up is good' }) },
            { value: 'down', label: t('ai.report.design.panel.compareDown', { defaultValue: zh ? '跌是好' : 'Down is good' }) },
          ]}
        />
      </Field>

      {/* 排序与前 N（§22.10 G2）。**指标卡上没有这两节**：那张卡不分组、只有一行，没有「怎么摆
          这些行」这回事（sidecar 也会拒那两个键，见 `_validate_compare` 的 kpi 那一支）。 */}
      {!isKpi && (
        <>
          <Field
            label={t('ai.report.design.panel.compareSort', { defaultValue: zh ? '排序' : 'Sort' })}
            hint={t('ai.report.design.panel.compareSortHint', {
              defaultValue: zh
                ? '按哪一列摆这些行。排序是在**画的时候**做的——差额与差额率是现算出来的，所以「变化最大的几行排在最前」是这张卡答得出、而查询排不出来的问题。不排就是取数结果本来的顺序；某一列没数的那几行一律沉在最后。'
                : 'Which column orders the rows. Sorting happens at paint time — diff and diff% are computed here, so “biggest movers first” is a question this card can answer and a query cannot. Leave it unsorted for the query’s own order; rows with no value sink to the bottom.',
            })}
          >
            <RowStack>
              {/* 六档一排每项只分到 37px，六个词全被吃掉 ⇒ `SegRows` 折成 3+3（见那颗组件的注释）。 */}
              <SegRows
                value={spec.sort?.by ?? ''}
                onChange={(v) => {
                  const by = String(v)
                  if (!by) { write({ sort: undefined }); return }
                  // 头一次挑一列时给个**说得通的方向**：数值列看的是「变化最大的排前面」（降序）、
                  // 标签看的是「从前往后」（升序）。之后由作者自己拨，不再自动翻。
                  const dir = spec.sort?.by === by ? spec.sort.dir : (by === 'label' ? 'asc' : 'desc')
                  write({ sort: { by: by as CompareSortBy, dir } })
                }}
                options={[
                  { value: '', label: t('ai.report.design.panel.compareSortNone', { defaultValue: zh ? '不排' : 'Original' }) },
                  { value: 'label', label: t('ai.report.design.panel.compareSortLabel', { defaultValue: zh ? '标签' : 'Label' }) },
                  { value: 'cur', label: t('ai.report.compare.cur', { defaultValue: zh ? '本期' : 'This' }) },
                  { value: 'base', label: t('ai.report.compare.base', { defaultValue: zh ? '对照' : 'Base' }) },
                  { value: 'diff', label: t('ai.report.compare.diff', { defaultValue: zh ? '差额' : 'Diff' }) },
                  { value: 'pct', label: t('ai.report.compare.pct', { defaultValue: zh ? '差额率' : 'Diff %' }) },
                ]}
              />
              {/* 方向那一颗**只在排着的时候出现**：没排的时候它没有主语，摆在那儿是一颗按了没反应的控件 */}
              {spec.sort && (
                <Segmented
                  size="small"
                  block
                  value={spec.sort.dir}
                  onChange={(v) => write({ sort: { by: spec.sort?.by ?? 'diff', dir: v === 'desc' ? 'desc' : 'asc' } })}
                  options={[
                    { value: 'asc', label: t('ai.report.design.panel.compareSortAsc', { defaultValue: zh ? '升序' : 'Ascending' }) },
                    { value: 'desc', label: t('ai.report.design.panel.compareSortDesc', { defaultValue: zh ? '降序' : 'Descending' }) },
                  ]}
                />
              )}
            </RowStack>
          </Field>

          <Field
            label={t('ai.report.design.panel.compareTop', { defaultValue: zh ? '只看前 N 行' : 'Top N rows' })}
            hint={t('ai.report.design.panel.compareTopHint', {
              defaultValue: zh
                ? '排完序之后只画前 N 行（配着上面的排序用，就是「只看变化最大的 5 行」）。留空 = 全画——清掉这一项就是把它删空。'
                : 'After sorting, draw only the first N rows (pair it with Sort above for “the 5 biggest movers”). Leave it empty to draw them all — clearing this field is how you remove it.',
            })}
          >
            <InputNumber
              size="small"
              style={WIDE}
              min={1}
              max={COMPARE_TOP_MAX}
              value={spec.top}
              placeholder={t('ai.report.design.panel.compareTopPlaceholder', { defaultValue: zh ? '空 = 全画' : 'empty = all rows' })}
              onChange={(v) => write({ top: v == null ? undefined : Math.min(COMPARE_TOP_MAX, Math.max(1, Math.trunc(v))) })}
            />
          </Field>

          {/* 表尾合计行（§22.10 G3）。与表格那颗同名同义，**也同样是成本开关**：标了才会为这张卡
              多要一趟「去掉分组维度再算一遍」的口径（`report-sources` 的 `wantsTotals`，两族共用
              同一条通道）。判据也与表格同一条：没有分组维度的卡整张就是一行合计，标了不会多出
              任何东西——置灰并说明，比让人拨一下看不见变化强。 */}
          <SwitchRow
            label={t('ai.report.design.panel.totals')}
            disabled={!dimCount}
            hint={dimCount ? t('ai.report.design.panel.compareTotalsHint') : t('ai.report.design.panel.totalsNeedsDim')}
            checked={spec.totals === true}
            onChange={(v) => write({ totals: v || undefined })}
          />

          {/* 版面那六档（§22.10 S1–S4 + S5）。**全是纯外观**：不动取数、不动模型，所以它们排在
              最后——上面那几节回答「这张卡说什么」，这一节回答「长什么样」。

              改一格就是 `{...style, 某一档}`：`style` 是本卡当前**归一化之后**的整份设置，
              写回时由 `compareStyleWrite` 掐掉等于缺省的那几档（只改一格不会把别的档写成显式值）。 */}
          <Field
            label={t('ai.report.design.panel.compareTitle', { defaultValue: zh ? '标题' : 'Title' })}
            hint={t('ai.report.design.panel.compareTitleHint', {
              defaultValue: zh
                ? '卡片顶上那一行字（如「各区域销售对比」）。空着不画——清掉这一项就是把它删空。它不参与取数，只是给这张卡一个名字。'
                : 'One line above the table (e.g. “Sales by region”). Leave it empty to draw none — clearing the field is how you remove it. It takes no part in the query.',
            })}
          >
            <Input
              size="small"
              style={FILL}
              value={style.title ?? ''}
              maxLength={COMPARE_TITLE_MAX}
              placeholder={t('ai.report.design.panel.compareTitlePlaceholder', { defaultValue: zh ? '这张卡的名字' : 'A name for this card' })}
              onChange={(e) => write({ style: { ...style, title: e.target.value } })}
            />
          </Field>

          <Field
            label={t('ai.report.design.panel.compareTier', { defaultValue: zh ? '字号' : 'Text size' })}
            hint={t('ai.report.design.panel.compareTierHint', {
              defaultValue: zh
                ? '整张卡的字号（表头与正文同步）。行高跟着字号走——调大之后每行占的位置也一起变大，卡片装不下时会像普通表格那样裁掉末尾几行。'
                : 'Text size for the whole card (header and body together). Row height follows it, so a bigger size means taller rows — when the card runs out of room the last rows are clipped, same as a plain table.',
            })}
          >
            <Segmented
              size="small"
              block
              value={style.tier}
              onChange={(v) => write({ style: { ...style, tier: v as ReportCompareTier } })}
              options={[
                { value: 'note', label: t('ai.report.design.panel.compareTierNote', { defaultValue: zh ? '小' : 'Small' }) },
                { value: 'body', label: t('ai.report.design.panel.compareTierBody', { defaultValue: zh ? '正常' : 'Normal' }) },
                { value: 'subhead', label: t('ai.report.design.panel.compareTierSub', { defaultValue: zh ? '中' : 'Medium' }) },
                { value: 'title', label: t('ai.report.design.panel.compareTierTitle', { defaultValue: zh ? '大' : 'Large' }) },
              ]}
            />
          </Field>

          <Field
            label={t('ai.report.design.panel.compareDensity', { defaultValue: zh ? '行距' : 'Row spacing' })}
            hint={t('ai.report.design.panel.compareDensityHint', {
              defaultValue: zh
                ? '每行上下留多少空。同一张卡装得下几行由它定：紧一档多塞几行，松一档更好读。'
                : 'How much air each row gets — this is what decides how many rows fit. Tighter fits more, looser reads better.',
            })}
          >
            <Segmented
              size="small"
              block
              value={style.density}
              onChange={(v) => write({ style: { ...style, density: v as ReportCompareDensity } })}
              options={[
                { value: 'compact', label: t('ai.report.design.panel.compareDensityCompact', { defaultValue: zh ? '紧凑' : 'Compact' }) },
                { value: 'cozy', label: t('ai.report.design.panel.compareDensityCozy', { defaultValue: zh ? '适中' : 'Cozy' }) },
                { value: 'loose', label: t('ai.report.design.panel.compareDensityLoose', { defaultValue: zh ? '宽松' : 'Loose' }) },
              ]}
            />
          </Field>

          <Field
            label={t('ai.report.design.panel.compareZebra', { defaultValue: zh ? '隔行底色' : 'Zebra rows' })}
            hint={t('ai.report.design.panel.compareZebraHint', {
              defaultValue: zh
                ? '隔一行铺一层很淡的底，横着读数时不容易串行。颜色跟着主题走（浅色主题上是淡灰、深色主题上是淡白），不用挑。'
                : 'A faint band on every other row so the eye keeps its place across a wide table. The colour follows the theme (a light grey on light themes, a light wash on dark ones).',
            })}
          >
            <Segmented
              size="small"
              block
              value={style.zebra ? 'on' : 'off'}
              onChange={(v) => write({ style: { ...style, zebra: v === 'on' } })}
              options={[
                { value: 'off', label: t('ai.report.design.panel.compareZebraOff', { defaultValue: zh ? '不铺' : 'Off' }) },
                { value: 'on', label: t('ai.report.design.panel.compareZebraOn', { defaultValue: zh ? '隔行铺' : 'On' }) },
              ]}
            />
          </Field>

          <Field
            label={t('ai.report.design.panel.compareHead', { defaultValue: zh ? '表头' : 'Header row' })}
            hint={t('ai.report.design.panel.compareHeadHint', {
              defaultValue: zh
                ? '表头那一行的样子。「带底色」再压一层主色浅底，卡片多的时候一眼能认出哪一行是头；「不画」整行都不出现，正文直接顶到最上面——只有一行、或者标题里已经说清了列名时才这么用。'
                : 'How the header row looks. “Tinted” lays a wash of the theme’s accent under it, which helps when a page carries several cards; “None” drops the row entirely so the body starts at the top — worth it when there is a single row, or when the title already names the columns.',
            })}
          >
            <Segmented
              size="small"
              block
              value={style.head}
              onChange={(v) => write({ style: { ...style, head: v as ReportCompareHead } })}
              options={[
                { value: 'plain', label: t('ai.report.design.panel.compareHeadPlain', { defaultValue: zh ? '素' : 'Plain' }) },
                { value: 'tinted', label: t('ai.report.design.panel.compareHeadTinted', { defaultValue: zh ? '带底色' : 'Tinted' }) },
                { value: 'none', label: t('ai.report.design.panel.compareHeadNone', { defaultValue: zh ? '不画' : 'None' }) },
              ]}
            />
          </Field>

          {/* 条那三档（§22.10 S4）。**字段名不叫「对比条」**：上面「显示哪几列」里已经有一枚
              「对比条」是开关（出不出这一列），再挂一个同名的分档控件，读者分不出哪颗管哪件事。 */}
          <Field
            label={t('ai.report.design.panel.compareBarStyle', { defaultValue: zh ? '条样式' : 'Bar style' })}
            hint={t('ai.report.design.panel.compareBarStyleHint', {
              defaultValue: zh
                ? '这一列怎么画。「两根」是对照在上、本期在下的两根（今天的画法）；「差额」只画差额那一根，变化小的行也看得清；「背靠背」把对照翻到零线左边、本期留在右边，两根朝相反方向长。三档用的是同一批数（区间按档各配一份，卡里所有行共用）。'
                : 'How the column is drawn. “Two bars” stacks the baseline above the current value; “Diff only” draws just the difference, which stays readable when the change is small; “Back-to-back” mirrors the baseline to the left of the zero line and keeps the current value on the right. All three read the same numbers (one scale per tier, shared by every row on the card).',
            })}
          >
            <Segmented
              size="small"
              block
              value={style.bar}
              onChange={(v) => write({ style: { ...style, bar: v as ReportCompareBar } })}
              options={[
                { value: 'rail', label: t('ai.report.design.panel.compareBarStyleRail', { defaultValue: zh ? '两根' : 'Two bars' }) },
                { value: 'delta', label: t('ai.report.design.panel.compareBarStyleDelta', { defaultValue: zh ? '差额' : 'Diff only' }) },
                { value: 'duo', label: t('ai.report.design.panel.compareBarStyleDuo', { defaultValue: zh ? '背靠背' : 'Back-to-back' }) },
              ]}
            />
          </Field>
        </>
      )}
    </>
  )
}

/** 指标卡的**迷你趋势**（T9，`comp.spark`）：给这张卡再指一条日期轴，取末 N 期画一条小折线。
 *
 *  它**不进 `query.dimensions`**——那是这张卡的取值口径，动一下这张卡就变成另一张了。迷你趋势是
 *  这张卡的**另一条轴**：cube 那条路上换套维度把已归并好的那几行再算一遍（`report_cube` 的
 *  step 3c、`sparkSeries`），查库那条路上换条轴再查一次（`sparkSpecOf`、`withSpark`）——两条路
 *  同一个口径（升序排完取末 N 期）。所以这里选「订单日期 + 按月」而查询里按「地区」分组，
 *  正是最常见的用法。产物里筛选器一拨它跟着重算，与别的卡片同款。
 *
 *  **两条取数路径都给得出它**（2026-09-27 补上查库那条）：从前只有 cube 那条有，于是这一块
 *  在源上没物化数据的报表里配好了却不出现，看着像坏了。
 *
 *  日期那一关**按画像判**：判据在侧车、要看值（同 `dateLikeColumns` 那条），面板照抄同一面旗
 *  决定候选，并给选中的列默认补一个「按月」。**候选只列像日期的列**——别处的列没有第二种结局
 *  （查询期 `TRANSFORM_NOT_ALLOWED`、保存期 `SPARK_NOT_DATE`），列出来只是给作者一条走到头才
 *  知道不通的路：**给得出的配置必须能存下去**靠这一条守；一条都没有时那颗下拉置灰、ⓘ 里说清原因。
 *
 *  写回**一律删键**：列被清空就是 `spark: undefined`，届数与缺省相同时也把 `points` 删掉——
 *  一份「什么都没配」的卡与一张新卡在文档里逐字相同（同 `CompareFields` 那段）。 */
function SparkFields({
  comp,
  fields,
  loading,
  onChange,
}: {
  comp: ReportComponent
  /** 这张卡那份源的字段（含 `dateLikeColumns`）：粒度控件出不出现全看它 */
  fields?: ReportFields
  loading?: boolean
  onChange: (patch: Partial<ReportComponent>) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const cfg = comp.spark
  const row = cfg?.dimension ? rowsOfDim(cfg.dimension) : undefined
  const dateLike = new Set(fields?.dateLikeColumns ?? [])
  /** 候选**只有像日期的列**：画像那面旗与侧车判「能不能套 `date_trunc`」「该不该给日期控件」是
   *  **同一条判据**（`semantic.is_date_like`，看值不看列名），所以列在别处的列没有第二种结局——
   *  查询期 `TRANSFORM_NOT_ALLOWED`、保存期 `SPARK_NOT_DATE`，两头都拒。
   *  从前这里「其余照样给」，说是怕两边判据不同源：那个理由站不住（同源），代价却是
   *  **画布上画得出来、产物里永远没有**（见 `sparkSpecOf` 那条：查库那条路不看日期）。 */
  const options = [...dateLike].map((n) => ({ value: n, label: n }))
  // 存量/别处写进来的轴不在候选里时也照样显示：不显示的话这颗下拉看着像空的，
  // 作者连「清掉它」都点不到（清空仍走 `allowClear`）。
  if (row?.column && !dateLike.has(row.column)) options.unshift({ value: row.column, label: row.column })
  const write = (next: DimRow | undefined, points?: number) => {
    if (!next?.column) {
      onChange({ spark: undefined })
      return
    }
    const pts = points ?? cfg?.points
    onChange({
      spark: {
        dimension: dimOfRow(next),
        ...(pts != null && pts !== SPARK_POINTS ? { points: pts } : {}),
      },
    })
  }
  return (
    <Field
      label={t('ai.report.design.panel.spark', { defaultValue: zh ? '迷你趋势' : 'Sparkline' })}
      hint={
        <span style={{ whiteSpace: 'pre-line' }}>
          {[
            t('ai.report.design.panel.sparkHint', {
              defaultValue: zh
                ? '在这张卡下面再画一条小折线：把同一个数按一条日期轴（按月/季/年）重算一遍，取末几期。它不改这张卡的口径，筛选器和下钻一动它跟着变。'
                : 'Draws a small line under the number: the same metric regrouped along a date axis (by month/quarter/year), last N periods. It does not change this card’s grain; filters and drill-down move it too.',
            }),
            // 「末几期（缺省 12）」原是那颗数字框下面的一句小字（2026-09-25 撤下屏幕，进 ⓘ）
            t('ai.report.design.panel.sparkPoints', { defaultValue: zh ? '末几期（缺省 12）' : 'Last N periods (default 12)' }),
            // 一条日期列都没有时（AI 生成的中间表最常见）把话说在前面：这颗下拉是空的，
            // 不是坏了——不写这一句，作者只会看到一颗点开没东西的下拉。
            fields && dateLike.size === 0
              ? t('ai.report.design.panel.sparkNoDate', {
                  defaultValue: zh
                    ? '这条源里没有日期列（判据看值不看列名），迷你趋势用不了。'
                    : 'This source has no date column (judged by values, not names), so a sparkline is not available.',
                })
              : '',
          ]
            .filter(Boolean)
            .join('\n')}
        </span>
      }
    >
      <RowStack>
        <RowWide>
          <Select
            size="small"
            style={FILL}
            allowClear
            loading={loading}
            placeholder={t('ai.report.design.panel.pickDate', { defaultValue: zh ? '选一条日期轴' : 'Pick a date axis' })}
            value={row?.column || undefined}
            showSearch
            // 一条候选都没有（这条源里没有日期列）时置灰：点开一片空白的下拉比禁用更费解
            disabled={!options.length}
            onChange={(v?: string) =>
              // 初值直接给「按月」：一条逐日的轴画出来是一片锯齿，而日粒度在这里几乎不会是作者想要的
              // （真要逐日，右边那颗选回「按日」或「不分组」即可）
              write(v ? { column: v, ...(dateLike.has(v) ? { transform: 'month' } : {}) } : undefined)
            }
            options={options}
          />
          {row && dateLike.has(row.column) ? (
            <Select
              size="small"
              style={FILL}
              value={row.transform ?? ''}
              onChange={(v: string) => write(v ? { column: row.column, transform: v } : { column: row.column })}
              options={GRANULARITY.map((g) => ({
                value: g.value,
                label: t(`ai.report.design.panel.grain.${g.key}`, { defaultValue: zh ? g.zh : g.en }),
              }))}
            />
          ) : null}
          <InputNumber
            size="small"
            style={{ width: 76 }}
            min={1}
            max={MAX_SPARK_POINTS}
            placeholder={String(SPARK_POINTS)}
            value={cfg?.points ?? SPARK_POINTS}
            disabled={!row}
            onChange={(v) => write(row, typeof v === 'number' ? v : undefined)}
          />
        </RowWide>
        {/* 「末几期（缺省 12）」进上面那颗 ⓘ。 */}
      </RowStack>
    </Field>
  )
}

/** 指标卡的**版面**（`§22.9` S1–S3 + G1/G3/G4 那一半的控件，`comp.kpiStyle`）。
 *
 *  **它是这一项里唯一由人来配的一块**：AI 提示词不教这个键（方案 §22.9 落点那句），所以模型
 *  照旧只写它认得的那几样，面板是作者够得着三档字号与三种排布的唯一入口。
 *
 *  缺省那一列就是**加这个字段之前那张卡**（左 / 垂直居中 / `body` 13+28 / 堆叠 / 算出来的标签 /
 *  不画达成率 / 不画占比）——所以写回**只留非默认值**，七项全回默认就把整棵删掉（同 `setTextStyle`）：
 *  一份「什么都没配」的卡与一张新卡在文档里逐字相同。
 *
 *  **下面那两颗开关都不是自己能成立的**：「达成率」读的是「对比」里那个手填目标（D4），
 *  「占比」要这张卡有分组维度（G4）——所以各有一条不成立时**置灰**，并把**是哪一条不成立**
 *  写进 `hint`（`SwitchRow` 把 tooltip 挂在开关外面的框上，置灰的开关自己收不到鼠标事件
 *  ——同「合计行」那颗的做法）。达成率还有第四条（本期取不到数 / 本期 ≤ 0，`goodWhen` 为
 *  「跌是好」时分母是本期）**要看取数结果**，面板手上没有，只能在那句常驻解释里说清
 *  ——分开说的理由是「置灰的理由」与「可能不画的理由」在读者眼里是两件事：前者是他能改的，
 *  后者要拨一下筛选器才知道。占比没有这一档：它的分母是同一份结果里的另一条合计，
 *  要么这一趟就取回来了，要么这一格本来就没数。 */
function KpiFields({
  comp,
  onChange,
}: {
  comp: ReportComponent
  onChange: (patch: Partial<ReportComponent>) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const spec = kpiSpecOf(comp)

  /** 六项一起写穿。`patch` 里给哪样就改哪样，没给的沿用 `kpiSpecOf` 归一化后的值。 */
  const write = (patch: Partial<ReturnType<typeof kpiSpecOf>>) => {
    const next = { ...spec, ...patch }
    const out: ReportKpiStyle = {}
    if (next.align !== 'left') out.align = next.align
    if (next.valign !== 'middle') out.valign = next.valign
    if (next.tier !== 'body') out.tier = next.tier
    if (next.arrange !== 'stack') out.arrange = next.arrange
    const title = (next.title ?? '').trim()
    if (title) out.title = title
    if (next.progress) out.progress = true
    if (next.share) out.share = true
    onChange({ kpiStyle: Object.keys(out).length ? out : undefined })
  }

  /** 「对比」那一节配的是不是**手填的固定目标**。只有这一档算得出达成率（D4 第一条）。 */
  const cmp = compareOf(comp)
  const notConst = cmp.kind !== 'const'
  const badTarget = !notConst && !((cmp.value ?? 0) > 0)
  /** `progress` 开着却画不出来时那句话；开着且判得了就 `undefined`（不占位置）。 */
  const progressHint = !spec.progress
    ? undefined
    : notConst
      ? t('ai.report.design.panel.kpiProgressNeedsConst', {
          defaultValue: zh
            ? '达成率比的是**手填的固定目标**：去上面「对比」里选「固定值」并填一个数（同期 / 第二个指标的对照是动态的，「达成」无从谈起）'
            : 'Achievement compares against a **fixed target**: pick “Fixed” under Comparison above and enter a number (period / 2nd-metric baselines are dynamic — there is nothing to achieve against)',
        })
      : badTarget
        ? t('ai.report.design.panel.kpiProgressNeedsPositive', {
            defaultValue: zh
              ? '目标是 0 或负数时没有达成率可言——上面那个固定值填一个正数'
              : 'With a target of 0 or less there is no achievement rate — enter a positive number above',
          })
        : undefined
  /** 这张卡**有没有分组维度**。占比的分母是「一个分组维度都不留的那一行」，没有维度时那个数
   *  就是这一格本身、占比恒 100%（两条取数路的抑制条件也是这一条，见 `wantsShare`）。 */
  const noDims = !comp.data?.query?.dimensions?.length

  return (
    <>
      <Field
        /* 🔴 **它叫「指标名」不叫「标题」**（2026-10-14，第 3 期）：这一行字是**印在数旁边**的
           ——指标自己叫什么；而「标题」那一节（大标题 / 小标题）是**卡片顶上那两行**。
           两者从前都叫「标题」，卡片头加进来之后当场撞名（一个卡上两处「标题」）。
           ⚠️ 模型/协议那一侧一个字没改：键还是 `kpiStyle.title`。 */
        label={t('ai.report.design.panel.kpiTitle', { defaultValue: zh ? '指标名' : 'Metric name' })}
        hint={t('ai.report.design.panel.kpiTitleHint', {
          defaultValue: zh
            ? '印在数旁边那一行（卡片顶上那两行是「标题」那一节）。留空就用**算**出来的那个：第一个维度的取值（没有维度时是度量名）——给度量改名是另一条路，这条是给这一张卡单独写一个。'
            : 'The line next to the number (the two lines above the card are the “Title” section). Leave it empty to use the computed one: the first dimension’s value (the metric name when there is no dimension).',
        })}
      >
        <Input
          size="small"
          value={spec.title ?? ''}
          placeholder={t('ai.report.design.panel.kpiTitlePlaceholder', {
            defaultValue: zh ? '留空 = 用第一个维度的取值' : 'Empty = the first dimension’s value',
          })}
          onChange={(e) => write({ title: e.target.value })}
        />
      </Field>

      <Field label={t('ai.report.design.panel.kpiTier', { defaultValue: zh ? '字号' : 'Size' })}>
        <Select
          size="small"
          style={WIDE}
          value={spec.tier}
          onChange={(tier) => write({ tier: tier as ReportKpiTier })}
          options={KPI_TIER_ORDER.map((v) => ({ value: v, label: t(`ai.report.design.textTier.${v}`) }))}
        />
      </Field>

      <Field
        label={t('ai.report.design.panel.kpiArrange', { defaultValue: zh ? '排布' : 'Arrangement' })}
        hint={t('ai.report.design.panel.kpiArrangeHint', {
          defaultValue: zh
            ? '标签与数值怎么摆：上下两行、挤在同一行、或只印数值（标题那行也就不印了）。窄卡上装不下长数值时换小一档字号，是有意为之的手动挡——不会自动缩。'
            : 'How the label and the number sit: two lines, one line, or the number only (which drops the title too). On a narrow card, drop a size instead of letting it shrink.',
        })}
      >
        <Segmented
          size="small"
          block
          value={spec.arrange}
          onChange={(v) => write({ arrange: v as ReportKpiArrange })}
          // 键名是 `ai.report.**design**.kpiArrange.*`，与上面那几排选项（`textTier` / `textAlign` /
          // `textValign`）同住 `design` 那一层。**这三档没有 `defaultValue` 兜底**，写错一个前缀的
          // 症状不是缺文案而是**屏幕上直接印出键名**（真机走查拍到的就是 `ai.report.kpiArrange.inline`
          // 那一串）——其余几件都有 `defaultValue: zh ? …`，所以只有这一排会露馅。
          options={KPI_ARRANGE_ORDER.map((v) => ({ value: v, label: t(`ai.report.design.kpiArrange.${v}`) }))}
        />
      </Field>

      {/* **对齐与垂直对齐各占一行**（用户 2026-09-27：「指标卡右侧配置的对齐方式布局改成和文本组件
          一样」）。从前这两颗挤在一只 `RowWide` 里，理由是「两颗都是三选一、都只有三个字，各占一行
          会白吃两条高度」——**那条理由不成立**：`Field` 自己不是 `flex: 1`，而 `RowWide` 的两个孩子
          也不 `flex-grow`，于是行里剩下的空间没人要。量过（同构复现，右栏那一行的可用宽 225）：
          **改之前两颗各 86 宽**（贴着内容、右边空出 53），**各占一行之后各 225**（吃满整栏，与同一
          栏里别的控件一套）。文本组件那两颗（`textAlign` / `textValign`）一直是后者——同一个东西
          在两处不该长两个样（`one-entry-one-editor` 那条纪律的排版版）。多出来的一条高度是明码
          标价：这一节现在与文本组件那一节逐行同高。 */}
      {/* 叫「水平对齐」不叫「对齐」（用户 2026-09-27）：它下面还有一颗「垂直对齐」，同一个词在两张
          卡上指两件事，读者得先猜是哪一件。屏幕上印的字来自语言包，这里的 `defaultValue` 只在那个
          键缺失时才用得上，所以两处要一起改。 */}
      <Field label={t('ai.report.design.panel.kpiAlign', { defaultValue: zh ? '水平对齐' : 'Horizontal' })}>
        <Segmented
          size="small"
          block
          value={spec.align}
          onChange={(v) => write({ align: v as ReportAlign })}
          options={TEXT_ALIGN_ORDER.map((v) => ({ value: v, label: t(`ai.report.design.textAlign.${v}`) }))}
        />
      </Field>
      <Field label={t('ai.report.design.panel.kpiValign', { defaultValue: zh ? '垂直对齐' : 'Vertical' })}>
        <Segmented
          size="small"
          block
          value={spec.valign}
          onChange={(v) => write({ valign: v as ReportVAlign })}
          options={TEXT_VALIGN_ORDER.map((v) => ({ value: v, label: t(`ai.report.design.textValign.${v}`) }))}
        />
      </Field>

      <SwitchRow
        label={t('ai.report.design.panel.kpiProgress', { defaultValue: zh ? '达成率' : 'Achievement' })}
        checked={spec.progress}
        disabled={notConst || badTarget}
        // 置灰时那句话**顶掉**常驻的解释：这一刻要读的是「为什么点不动」
        hint={
          progressHint ??
          t('ai.report.design.panel.kpiProgressHint', {
            defaultValue: zh
              ? '在数值下面加一行「达成率 + 一条横条」：本期 ÷ 手填目标（涨是好那一档），≥ 100% 就是达成。跌是好那一档倒过来（目标 ÷ 本期），于是 80% 就是**没达成**。本期取不到数、或分母不是正数，这一行整个不画。'
              : 'Adds an achievement line and bar under the number: current ÷ fixed target (when up is good); 100% or more means achieved. With down-is-good it flips (target ÷ current), so 80% means **not** achieved. With no current value, or a non-positive denominator, the line is not drawn at all.',
          })
        }
        onChange={(v) => write({ progress: v })}
      />

      <SwitchRow
        label={t('ai.report.design.panel.kpiShare', { defaultValue: zh ? '占比' : 'Share of total' })}
        checked={spec.share}
        disabled={noDims}
        // 置灰时那句话**顶掉**常驻的解释：这一刻要读的是「为什么点不动」（同上面那颗达成率）。
        hint={
          noDims
            ? t('ai.report.design.panel.kpiShareNeedsDims', {
                defaultValue: zh
                  ? '占比的分母是「一个分组维度都不留的那一行」——这张卡没有分组维度，它显示的本来就是全量，占比恒 100%。给这张卡加一个分组维度才有意义。'
                  : 'The denominator is the row with no grouping dimension at all. This card has none, so it already shows the total and the share would always be 100%. Add a grouping dimension to this card to make it useful.',
              })
            : t('ai.report.design.panel.kpiShareHint', {
                defaultValue: zh
                  ? '在数值下面加一行「占比」：这个数 ÷ 同一筛选范围下的**全量**（一个分组维度都不留的那一行，不是把看得见的行加起来——平均与比率的加法是错的）。拨筛选器它跟着变，拨分组它不变。'
                  : 'Adds a share line under the number: this value ÷ the **total** over the same filters (the row with no grouping dimension at all, not the sum of the visible rows — adding averages and ratios is wrong). It follows the filter bar, not the grouping.',
              })
        }
        onChange={(v) => write({ share: v })}
      />
    </>
  )
}

/** **版式件那三个**（分隔线 / 标题条 / 占位）的整张面板——它们不取数，所以就这么几格。
 *
 *  与 `ImageFields` 同一个形状：型上有什么字段就摆什么，不支起「数据 / 筛选 / 下钻」那几张
 *  空卡。三个之间只有「型上那几个字段」不同，所以是**同一支里分三路**而不是各写一个组件。
 *
 *  **写回一律「只写非缺省那几项」**（`KpiFields` 的 `write` 同款）：空对象写成 `undefined`，
 *  定义里因此不会留下一个 `divider: {}`。这一条在版式件上尤其要紧——它们的缺省值全在
 *  渲染那一侧（`dividerSpecOf` 那几支），写一个显式的缺省值进去等于把「跟随缺省」钉死，
 *  哪天改缺省这些卡就不跟了。 */
function LayoutFields({
  comp,
  onChange,
}: {
  comp: ReportComponent
  onChange: (patch: Partial<ReportComponent>) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)

  if (comp.type === 'spacer') {
    /* 占位这一档**一个协议字段都没有**（`spacer` 在 `COMPONENT_KINDS.keys` 里只有共同那两件）：
     *  它要表达的就是「这儿留一块白」，大小靠画布上拖右下角改。所以这一节只有一句实话——
     *  比一个空白面板强：什么都不画时作者会以为这一支坏了。 */
    return (
      <Hint>
        {t('ai.report.design.panel.spacerHint', {
          defaultValue: zh
            ? '占位块在产物里什么都不画，只占住这一块地方。在画布上拖它右下角改大小；要它撑起版面就把旁边的卡片让开。'
            : 'A spacer draws nothing in the product — it only holds this space. Drag its bottom-right corner on the canvas to resize it, and move neighbouring cards aside to make room.',
        })}
      </Hint>
    )
  }

  if (comp.type === 'divider') {
    const spec = dividerSpecOf(comp)
    const write = (patch: Partial<typeof spec>) => {
      const next = { ...spec, ...patch }
      const out: ReportDivider = {}
      if (next.dir !== 'h') out.dir = next.dir
      if (next.line !== 'solid') out.line = next.line
      if (next.thick !== 1) out.thick = next.thick
      onChange({ divider: Object.keys(out).length ? out : undefined })
    }
    return (
      <>
        <Field label={t('ai.report.design.panel.dividerDir', { defaultValue: zh ? '方向' : 'Direction' })}>
          <Segmented
            size="small"
            block
            value={spec.dir}
            onChange={(v) => write({ dir: v as 'h' | 'v' })}
            options={[
              { value: 'h', label: t('ai.report.design.panel.dividerDirH', { defaultValue: zh ? '横' : 'Horizontal' }) },
              { value: 'v', label: t('ai.report.design.panel.dividerDirV', { defaultValue: zh ? '竖' : 'Vertical' }) },
            ]}
          />
        </Field>
        {/* 线型与粗细**各占一行**（照指标卡「水平对齐 / 垂直对齐」那条）：两颗都是三选一 /
            一格数字，挤一行时两个标注先占掉一截，剩下的控件就只剩一个词那么宽。
            「粗细」那一档的用法与别处不同：**横线靠它当间距用**——一条 8px 的横线就是
            一条实心的分隔带，比拖一块占位块省事。上限 8 正是为这一档留的。 */}
        <Field label={t('ai.report.design.panel.dividerLine', { defaultValue: zh ? '线型' : 'Line' })}>
          <Segmented
            size="small"
            block
            value={spec.line}
            onChange={(v) => write({ line: v as 'solid' | 'dashed' | 'dotted' })}
            options={[
              { value: 'solid', label: t('ai.report.design.panel.dividerLineSolid', { defaultValue: zh ? '实线' : 'Solid' }) },
              { value: 'dashed', label: t('ai.report.design.panel.dividerLineDashed', { defaultValue: zh ? '虚线' : 'Dashed' }) },
              { value: 'dotted', label: t('ai.report.design.panel.dividerLineDotted', { defaultValue: zh ? '点线' : 'Dotted' }) },
            ]}
          />
        </Field>
        <Field
          label={t('ai.report.design.panel.dividerThick', { defaultValue: zh ? '粗细' : 'Thickness' })}
          hint={t('ai.report.design.panel.dividerThickHint', {
            defaultValue: zh
              ? `线条画多粗（${DIVIDER_THICK_MIN}–${DIVIDER_THICK_MAX} 像素）。横线调粗之后它同时是一条间距——想要一段纯色的分隔带就调到 8。`
              : `How thick the line is (${DIVIDER_THICK_MIN}–${DIVIDER_THICK_MAX}px). A thick horizontal line doubles as spacing — go to 8 for a solid band.`,
          })}
        >
          <InputNumber
            size="small"
            style={WIDE}
            min={DIVIDER_THICK_MIN}
            max={DIVIDER_THICK_MAX}
            value={spec.thick}
            onChange={(v) => write({ thick: Math.round(Number(v) || DIVIDER_THICK_MIN) })}
          />
        </Field>
      </>
    )
  }

  const spec = headingSpecOf(comp)
  const write = (patch: Partial<typeof spec>) => {
    const next = { ...spec, ...patch }
    const out: ReportHeading = {}
    if (next.bar !== true) out.bar = false
    if (next.rule) out.rule = true
    if (next.align !== 'left') out.align = next.align
    const text = next.text.trim()
    if (text) out.text = text
    onChange({ heading: Object.keys(out).length ? out : undefined })
  }
  return (
    <>
      <Field
        label={t('ai.report.design.panel.headingText', { defaultValue: zh ? '文字' : 'Text' })}
        hint={t('ai.report.design.panel.headingTextHint', {
          defaultValue: zh
            ? '标题条上那句话。写法与文本块**完全一样**：`{{月份}}` 这种变量照样能插（跟着下钻与筛选走）。清空这一格标题条就只剩一道竖条。'
            : 'The line on the heading bar. Same syntax as a text block — `{{month}}`-style variables still interpolate (they follow drill-down and filters). Clear it and only the bar is left.',
        })}
      >
        <Input
          size="small"
          value={spec.text}
          onChange={(e) => write({ text: e.target.value })}
          placeholder={t('ai.report.design.panel.headingTextPlaceholder', {
            defaultValue: zh ? '小标题' : 'Section title',
          })}
        />
      </Field>
      <Field label={t('ai.report.design.panel.headingAlign', { defaultValue: zh ? '对齐' : 'Align' })}>
        <Segmented
          size="small"
          block
          value={spec.align}
          onChange={(v) => write({ align: v as ReportAlign })}
          options={TEXT_ALIGN_ORDER.map((v) => ({ value: v, label: t(`ai.report.design.textAlign.${v}`) }))}
        />
      </Field>
      {/* 两颗开关都只有一档缺省，所以都写成 `SwitchRow`（面板里开关的唯一形状）。
          缺省是**左边出竖条、底下不出线**：竖条是「小标题」在报表里最常见的长相，
          而底下那条通栏线一画，标题条读起来就像换页了。 */}
      <SwitchRow
        label={t('ai.report.design.panel.headingBar', { defaultValue: zh ? '左侧竖条' : 'Left bar' })}
        hint={t('ai.report.design.panel.headingBarHint', {
          defaultValue: zh
            ? '文字左边那道短竖条，颜色是主题主色。关掉之后标题条就只是一行加粗的字。'
            : 'The short bar left of the text, in the theme’s main colour. Off leaves just a bold line of text.',
        })}
        checked={spec.bar}
        onChange={(v) => write({ bar: v })}
      />
      <SwitchRow
        label={t('ai.report.design.panel.headingRule', { defaultValue: zh ? '下方横线' : 'Rule below' })}
        hint={t('ai.report.design.panel.headingRuleHint', {
          defaultValue: zh
            ? '标题条底下一条通栏细线，把这之后的内容与上面划开。'
            : 'A thin full-width line under the heading, separating what follows from what came before.',
        })}
        checked={spec.rule}
        onChange={(v) => write({ rule: v })}
      />
    </>
  )
}

/** **进度**卡：一条（或一圈）走到哪儿了。上面「数据」那块配的那条查询决定值与标签，这里只改样子。
 *
 *  ⚠️ **它只读结果的第一行**（`progressSpecOf` 那段有账）：进度是「一个数走到哪儿了」，
 *  多行时求和会把「三条各 40%」画成 120%。所以面板上那句 ⓘ 得把这条说出来——作者配了
 *  一个分组维度时会看到「只有一条」，不点明就是一条查不出来的怪事。 */
function ProgressFields({
  comp,
  onChange,
}: {
  comp: ReportComponent
  onChange: (patch: Partial<ReportComponent>) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const spec = progressSpecOf(comp, undefined)
  const write = (patch: Partial<typeof spec>) => {
    const next = { ...spec, ...patch }
    const out: ReportProgress = {}
    if (next.shape !== 'bar') out.shape = next.shape
    if (next.max !== 100) out.max = next.max
    if (next.target !== null) out.target = next.target
    onChange({ progress: Object.keys(out).length ? out : undefined })
  }
  return (
    <>
      <Field
        label={t('ai.report.design.panel.progressShape', { defaultValue: zh ? '形状' : 'Shape' })}
        hint={t('ai.report.design.panel.progressShapeHint', {
          defaultValue: zh
            ? '条：一行一个，可以有好几个（一个维度一行的写法）。环：**只画第一行**——一圈环已经占满这一格的方寸，再来第二个只能并排缩一半，读数就没地方了。'
            : 'Bar: one per row, so several fit. Ring: **first row only** — a ring already fills the card, a second one would have to halve and the number would have nowhere to go.',
        })}
      >
        <Segmented
          size="small"
          block
          value={spec.shape}
          onChange={(v) => write({ shape: v as 'bar' | 'ring' })}
          options={[
            { value: 'bar', label: t('ai.report.design.panel.progressBar', { defaultValue: zh ? '条' : 'Bar' }) },
            { value: 'ring', label: t('ai.report.design.panel.progressRing', { defaultValue: zh ? '环' : 'Ring' }) },
          ]}
        />
      </Field>
      <Field
        label={t('ai.report.design.panel.progressMax', { defaultValue: zh ? '满格值' : 'Full scale' })}
        hint={t('ai.report.design.panel.progressMaxHint', {
          defaultValue: zh
            ? '条画满代表多少。缺省 100（百分比）。**超过满格的照实印读数**（完成了 137% 就写 137），只是条画满——把它夹到 100 等于把「超额完成」这件事抹掉。'
            : 'What a full bar means. 100 by default (percent). A value above it still prints as-is (137% reads 137) and only the bar caps — clamping the number would erase the over-achievement.',
        })}
      >
        <InputNumber
          size="small"
          style={WIDE}
          min={1}
          value={spec.max}
          /* 0 或负数**归一化回 100**（不分大小写地照 `progressSpecOf` 那一条）：分母 0 的条
             恒空，看着像坏了；让它停在 100 是「面板拦住了」而不是「保存时一条红字」。 */
          onChange={(v) => write({ max: Number(v) > 0 ? Number(v) : 100 })}
        />
      </Field>
      <Field
        label={t('ai.report.design.panel.progressTarget', { defaultValue: zh ? '目标值' : 'Target' })}
        hint={t('ai.report.design.panel.progressTargetHint', {
          defaultValue: zh
            ? '达标线：条上画一条竖刻度、旁边一个小读数。留空就不画。它与「满格值」是两件事——满格值定条有多长，目标值只标一个刻度。'
            : 'A goal marker: a tick on the bar with a small label. Leave it empty for none. It differs from the full scale — that sets the bar’s length, this only marks a point.',
        })}
      >
        <InputNumber
          size="small"
          style={WIDE}
          value={spec.target ?? undefined}
          onChange={(v) => write({ target: v == null ? null : Number(v) })}
        />
      </Field>
    </>
  )
}

/** **排行**卡：按第一个度量倒序取前几名。 */
function RankFields({
  comp,
  onChange,
}: {
  comp: ReportComponent
  onChange: (patch: Partial<ReportComponent>) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const spec = rankSpecOf(comp, undefined)
  const write = (patch: Partial<typeof spec>) => {
    const next = { ...spec, ...patch }
    const out: ReportRank = {}
    if (next.top !== 8) out.top = next.top
    if (next.bar !== true) out.bar = false
    onChange({ rank: Object.keys(out).length ? out : undefined })
  }
  return (
    <>
      <Field
        label={t('ai.report.design.panel.rankTop', { defaultValue: zh ? '取前几名' : 'Top N' })}
        hint={t('ai.report.design.panel.rankTopHint', {
          defaultValue: zh
            ? `最多画几行（${RANK_TOP_MIN}–${RANK_TOP_MAX}）。排序**不看上面「排序」那一节**：这张卡的定义就是「最大的那几个」，跟着查询的排序走的话，作者在别处改一下排序，这一格的名次就跟着变——而它叫「排行」。`
            : `How many rows to draw (${RANK_TOP_MIN}–${RANK_TOP_MAX}). The ranking **ignores the Sort section above**: this card means “the biggest few”, and following the query’s sort would renumber it whenever the sort changed elsewhere.`,
        })}
      >
        <InputNumber
          size="small"
          style={WIDE}
          min={RANK_TOP_MIN}
          max={RANK_TOP_MAX}
          value={spec.top}
          onChange={(v) => write({ top: Math.round(Number(v) || RANK_TOP_MIN) })}
        />
      </Field>
      <SwitchRow
        label={t('ai.report.design.panel.rankBar', { defaultValue: zh ? '底色条' : 'Bar' })}
        hint={t('ai.report.design.panel.rankBarHint', {
          defaultValue: zh
            ? '每一行后面那条按大小的底色条。关掉就是一张纯名单——一格里行数多、或者数值相差不大（条都差不多长，反而看不出名次）时这么用。'
            : 'The size-scaled bar behind each row. Off leaves a plain list — useful with many rows, or when the values are close enough that the bars all look alike.',
        })}
        checked={spec.bar}
        onChange={(v) => write({ bar: v })}
      />
    </>
  )
}

/** **指标组**卡：一条查询、好几个度量，一格里摆好几个数（每个数一张小卡）。 */
function MetricGroupFields({
  comp,
  onChange,
}: {
  comp: ReportComponent
  onChange: (patch: Partial<ReportComponent>) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const spec = metricGroupSpecOf(comp, undefined)
  const write = (patch: Partial<typeof spec>) => {
    const next = { ...spec, ...patch }
    const out: ReportMetricGroup = {}
    if (next.cols !== 3) out.cols = next.cols
    if (next.label !== true) out.label = false
    onChange({ metricGroup: Object.keys(out).length ? out : undefined })
  }
  return (
    <>
      <Field
        label={t('ai.report.design.panel.metricCols', { defaultValue: zh ? '一行几个' : 'Per row' })}
        hint={t('ai.report.design.panel.metricColsHint', {
          defaultValue: zh
            ? `一格摆几个数（${METRIC_COLS_MIN}–${METRIC_COLS_MAX}），多出来的换行。**摆几个由上面「指标」那几栏决定**：配了四个度量就摆四个，这一格只管一行放得下几个。`
            : `How many numbers per row (${METRIC_COLS_MIN}–${METRIC_COLS_MAX}); the rest wrap. **How many there are comes from the metrics above** — four metrics draw four cells; this only sets how many fit in a row.`,
        })}
      >
        <Segmented
          size="small"
          block
          value={String(spec.cols)}
          onChange={(v) => write({ cols: Number(v) })}
          options={Array.from({ length: METRIC_COLS_MAX - METRIC_COLS_MIN + 1 }, (_, i) => ({
            value: String(METRIC_COLS_MIN + i),
            label: String(METRIC_COLS_MIN + i),
          }))}
        />
      </Field>
      <SwitchRow
        label={t('ai.report.design.panel.metricLabel', { defaultValue: zh ? '显示标签' : 'Show labels' })}
        hint={t('ai.report.design.panel.metricLabelHint', {
          defaultValue: zh
            ? '每个数上面那行标签（就是度量名）。关掉只剩几个数并排——卡片窄、或者标签长到要折行时这么用。'
            : 'The label above each number (the metric name). Off leaves just the numbers — useful on a narrow card or with long metric names.',
        })}
        checked={spec.label}
        onChange={(v) => write({ label: v })}
      />
    </>
  )
}

/** **组合卡**（图表 + 明细表）：一条查询画两块，这里只配「上下怎么分、下面留几行」。
 *
 *  图那半的样子**不在这里**——图型 / 图例 / 坐标轴走上面 `ChartFields` 那一节（同一套键）。
 *  两半共用同一次取数、同一套筛选，所以这里没有第二个数据源、也没有第二份排序。 */
function ChartTableFields({
  comp,
  onChange,
}: {
  comp: ReportComponent
  onChange: (patch: Partial<ReportComponent>) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const spec = chartTableSpecOf(comp)
  const write = (patch: Partial<typeof spec>) => {
    const next = { ...spec, ...patch }
    const out: ReportChartTable = {}
    if (next.split !== 55) out.split = next.split
    if (next.rows !== 5) out.rows = next.rows
    onChange({ chartTable: Object.keys(out).length ? out : undefined })
  }
  return (
    <>
      {/* **下半张表的高度**（2026-10-17）：与「明细表」那一颗同一个键（`component.table.height`）。
          固定 = 图与表按设计格高分成两半；适应内容 = 图那半保持设计高，表那半按行数撑高。 */}
      <Field
        label={t('ai.report.design.panel.tableHeight', { defaultValue: zh ? '高度' : 'Height' })}
        hint={t('ai.report.design.panel.chartTableHeightHint', {
          defaultValue: zh
            ? '固定高度：图表与明细按设计时那一格分成两半。适应内容：上半图表保持设计高度，下半明细按行数撑高（不再裁掉/滚动）。'
            : 'Fixed splits the designed card height between chart and table. Fit content keeps the chart at its designed height and grows the table to its rows.',
        })}
      >
        <Segmented
          size="small"
          block
          value={comp.table?.height === 'content' ? 'content' : 'fixed'}
          onChange={(v) => onChange({ table: tidyTable({ ...comp.table, height: v === 'content' ? 'content' : undefined }) })}
          options={[
            { value: 'fixed', label: t('ai.report.design.panel.tableHeightFixed', { defaultValue: zh ? '固定高度' : 'Fixed' }) },
            { value: 'content', label: t('ai.report.design.panel.tableHeightContent', { defaultValue: zh ? '适应内容' : 'Fit content' }) },
          ]}
        />
      </Field>
      <Field
        label={t('ai.report.design.panel.chartTableSplit', { defaultValue: zh ? '图占几成高' : 'Chart height' })}
        hint={t('ai.report.design.panel.chartTableSplitHint', {
          defaultValue: zh
            ? `上面那张图占整格高度的百分之几（${CHART_TABLE_SPLIT_MIN}–${CHART_TABLE_SPLIT_MAX}），剩下的是明细表。缺省 55——图略微多一点，因为读者第一眼看的是趋势。`
            : `What share of the card’s height goes to the chart (${CHART_TABLE_SPLIT_MIN}–${CHART_TABLE_SPLIT_MAX}); the rest is the table. 55 by default — the chart gets a little more, since the trend is what gets read first.`,
        })}
      >
        <InputNumber
          size="small"
          style={WIDE}
          min={CHART_TABLE_SPLIT_MIN}
          max={CHART_TABLE_SPLIT_MAX}
          value={spec.split}
          onChange={(v) => write({ split: Math.round(Number(v) || CHART_TABLE_SPLIT_MIN) })}
        />
      </Field>
      <Field
        label={t('ai.report.design.panel.chartTableRows', { defaultValue: zh ? '明细最多几行' : 'Table rows' })}
        hint={t('ai.report.design.panel.chartTableRowsHint', {
          defaultValue: zh
            ? `下半截最多画几行（${CHART_TABLE_ROWS_MIN}–${CHART_TABLE_ROWS_MAX}）。一格里两块共用，表那半只能是**摘要**；要完整明细请另摆一张明细表（两条查询各写各的，但那样也就不联动了）。`
            : `How many rows the lower half draws at most (${CHART_TABLE_ROWS_MIN}–${CHART_TABLE_ROWS_MAX}). The two halves share one card, so the table is a **summary** only — place a separate detail table for the full list (that would be a second query, and the two would no longer move together).`,
        })}
      >
        <InputNumber
          size="small"
          style={WIDE}
          min={CHART_TABLE_ROWS_MIN}
          max={CHART_TABLE_ROWS_MAX}
          value={spec.rows}
          onChange={(v) => write({ rows: Math.round(Number(v) || CHART_TABLE_ROWS_MIN) })}
        />
      </Field>
    </>
  )
}

function ChartFields({
  comp,
  rows,
  dims,
  onChange,
}: {
  comp: ReportComponent
  rows: MeasureRow[]
  dims: number
  onChange: (patch: Partial<ReportComponent>) => void
}) {
  const { t } = useTranslation()
  const { i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const chart = comp.chart ?? { type: 'bar' as const }
  const setChart = (next: ReportChart) => onChange({ chart: next })
  // combo 的 series 与度量**按位对应**（sidecar 校验长度 ≤ 度量数），所以这里按度量行数铺满
  const series: ReportChartSeries[] = rows.map((_, i) => chart.series?.[i] ?? {})
  const patchSeries = (i: number, patch: Partial<ReportChartSeries>) => {
    setChart({ ...chart, series: series.map((s, j) => (j === i ? { ...s, ...patch } : s)) })
  }
  /** 「这张图还差几列」。判据与 sidecar 落盘时那条**同源**（`report-chart-types.ts` 的
   *  `CHART_NEEDS`，跨语言镜像测试钉着），所以这里提示什么、保存时就被什么拒。
   *  从前只对散点图写死了一句「要两个度量」，现在 45 种里要几列的各说各的。 */
  const lack = chartNeedsText(chart.type, dims, rows.length)
  /** **「显示折线」那一对的另一头**：柱型给它的组合型、组合型给它的基型；`null` = 这个图型
   *  没有组合版（甘特那两种），那颗开关压根不出。配对表只有一处（`MIXED_PAIRS`）。 */
  const mixedTarget = MIXED_PAIRS[chart.type] ?? MIXED_BASE[chart.type] ?? null
  const isMixed = MIXED_BASE[chart.type] !== undefined
  /** 右栏这一块要画哪几个旋钮。**与 sidecar 落盘时那条 `CHART_STYLE_UNUSED` 同一条判据**
   *  （`chartStyleKnobs` 是 `CHART_STYLE_APPLIES` 的反查，跨语言镜像测试钉着）——面板不显示的
   *  开关，落盘也不会拒；反过来说，这里漏画一个，用户就再也删不掉它、保存永远被拒。 */
  const styleKnobs = chartStyleKnobs(chart.type)

  return (
    <>
      {/* 「这张图还差几列」原先是这一块下面的一句黄字（2026-09-25 撤下屏幕，进 ⓘ——用户：
          「配置面板中所有的提示文案全部删除掉，鼠标 hover 的 tips 除外」）。它随图型与当前
          维度/指标数变，悬停在「图表类型」那颗上仍读得到；判据 `lack` 与 sidecar 那条同源。 */}
      <Field
        label={t('ai.report.design.panel.chartType')}
        hint={lack ? t(`ai.report.design.panel.chartNeeds.${lack.key}`, { n: lack.n }) : undefined}
      >
        <Select
          size="small"
          style={WIDE}
          value={chart.type}
          // 按族分组：35 项平铺成一长条，找「堆积面积」要滚着扫；分了组至少知道往哪一段找
          options={CHART_FAMILIES.map((f) => ({
            label: t(`ai.report.design.chartGroup.${f.key}`),
            options: f.types.map((v) => ({ value: v, label: t(`ai.report.design.chart.${v}`) })),
          }))}
          onChange={(v: ReportChart['type']) =>
            onChange({
              chart: {
                type: v,
                // 换形状时把新图型用不上的旋钮摘掉：留着会存不进去，而那时右栏已经不显示那个开关了
                style: pruneChartStyle(chart.style, v),
                ...(v === 'combo' ? { series: series.length ? series : undefined } : {}),
              },
              // 数字格式也在这条线上：`unit` 只有 `CHART_UNIT_TYPES` 里的图型印得出来（雷达/树图
              // 那些的数值只在 tooltip 里，而 tooltip 是 ECharts 自己格式化的）。不摘的话，
              // 换成这种图型后那颗输入框就不画了，用户**再也没有地方能删掉它**、保存永远被拒。
              //
              // 🔴 **这一摘只对纯图表卡**（第一百三十一轮，2026-10-13）：sidecar 那两条闸
              // （`NUMBER_FORMAT_ON_CHART` / `DATE_FORMAT_ON_CHART`）判的是 `ctype == "chart"`，
              // 组合卡不在其列——它下半截就是一张明细表，那几列的数字格式**是要印出来的**。
              // 少了这个判据，组合卡的作者换一次图型（比如换成雷达）就会把表上配好的单位、
              // 小数位一起静默清掉，而右栏那两颗控件**还在原位**、看着像没动过。
              ...(comp.type === 'chart' && !CHART_UNIT_TYPES.includes(v) ? { numberFormats: undefined } : {}),
            })
          }
        />
      </Field>
      {/* **「显示折线」**（2026-09-26 用户：「柱状图添加一个开关：同时显示折线」→「加上各自保形」，
          随后把标签里的「同时」去掉）。**不新造字段**：组合型（`combo` 那一族）的缺省本来就是
          「第 1 个度量画柱、其余画线」（见 `report-chart` 里那一段），所以这颗开关就是**一对图型
          之间的快捷方式**，写的是 `type`——造一个 `style.mixed` 的话，同一件事就有了两个真源，
          而渲染器只认其中一个。**柱族六种各配一个组合型**，配对表只有一处（`MIXED_PAIRS`）。
          关掉时把 `series` 一起清掉：那是 combo 专有的配置，留在 `bar` 上是一份**存不进去**的定义
          （sidecar 那族 `*_UNUSED` 的校验）。两个方向都过一遍 `pruneChartStyle`，理由与换图型那一处
          逐字相同。 */}
      {mixedTarget ? (
        <SwitchRow
          label={t('ai.report.design.panel.chartMixed', { defaultValue: zh ? '显示折线' : 'Show a line' })}
          hint={t('ai.report.design.panel.chartMixedHint', {
            defaultValue: zh
              ? '第 1 个指标画柱、其余画线；只有一个指标时画成曲线'
              : 'First measure as bars, the rest as lines; a single measure becomes a curve',
          })}
          checked={isMixed}
          onChange={(v) => {
            const next = v ? mixedTarget : (MIXED_BASE[chart.type] ?? chart.type)
            onChange({
              chart: {
                ...chart,
                type: next,
                // 关掉时把 `series` 一起清掉：那是组合型专有的配置，留在柱型上是一份存不进去的定义
                ...(v ? {} : { series: undefined }),
                style: pruneChartStyle(chart.style, next),
              },
            })
          }}
        />
      ) : null}
      {/* **有折线的那七种**（`combo` + 它六个兄弟）才出系列编辑器：`kind` / `axis` 只有
          「一条柱 + 一条线」这种形状里才有得挑（判据与渲染侧那个 `specs` 同一处口径）。
          写死 `chart.type === 'combo'` 的话，六个新组合型读得到 `series` 却没地方改它——
          用户能看到图变了、却找不到那两颗选择器。 */}
      {isMixed ? (
        <Field label={t('ai.report.design.panel.series')}>
          <RowStack>
            {series.map((s, i) => (
              /* 列名（只读）独占一行：它是按位对上第 i 条度量的，与下面两个选择器不是一回事 */
              <RowStack key={i} gap={GAP.label}>
                <Input size="small" value={measureLabel(rows[i])} disabled />
                <RowWide>
                  <Select
                    size="small"
                    style={FILL}
                    value={s.kind ?? (i === 0 ? 'bar' : 'line')}
                    onChange={(v: 'bar' | 'line' | 'area') => patchSeries(i, { kind: v })}
                    options={['bar', 'line', 'area'].map((k) => ({ value: k, label: k }))}
                  />
                  <Select
                    size="small"
                    // 图型名与轴名都不长，两颗**平分**这一行。
                    style={FILL}
                    value={s.axis ?? (i === 0 ? 'left' : 'right')}
                    onChange={(v: 'left' | 'right') => patchSeries(i, { axis: v })}
                    options={[
                      { value: 'left', label: t('ai.report.design.panel.axisLeft') },
                      { value: 'right', label: t('ai.report.design.panel.axisRight') },
                    ]}
                  />
                </RowWide>
              </RowStack>
            ))}
          </RowStack>
        </Field>
      ) : null}
      {/* 顺序＝形状（图表类型）→ 形态（系列）→ 样式（可读性旋钮）。一个旋钮都收不了的图型
          （平行坐标、树图…）整块不画：留一片空白只会让人以为面板坏了。
          **同日删掉了这一节的小标题「样式」**（用户原话：「删除内部样式小标题」）——它跟卡标题
          `ai.report.design.group.style` 是同一个词，同一张卡里说两遍；而它原来只是**换个行距**
          （`Field` 的标注行 + `gap: 4`），并没有把这一节与上面那些行分开多少。留下的两把键
          （`panel.chartStyle`＝样式）成了死键，照例留着不动（§6 ⑤）：
          `panel.chartType`（＝图表类型）是同一天按用户口径从「图型」改的名，那把键还活着。 */}
      {styleKnobs.size ? <StyleFields chart={chart} knobs={styleKnobs} setChart={setChart} /> : null}
    </>
  )
}

/** `chart.style` 那七个可读性旋钮的编辑器。**只画 `knobs` 里的那几个**（判据同 sidecar）。
 *
 *  沿用 `ChartFields` 的写穿式：改一下就把整棵 `style` 交上去。清空即删键——走
 *  `pruneChartStyle`，它顺手也把「不生效图型上的旋钮」摘掉，所以这里不写第二套删除逻辑。
 *
 *  一行一个 `Field`：可用宽约 220（`ReportDesigner` 的右栏），两个控件并排会互相挤没。 */
function StyleFields({
  chart,
  knobs,
  setChart,
}: {
  chart: ReportChart
  knobs: Set<ChartStyleKnob>
  setChart: (next: ReportChart) => void
}) {
  const { t } = useTranslation()
  const style = chart.style ?? {}
  const patch = (p: ReportChartStyle) =>
    setChart({ ...chart, style: pruneChartStyle({ ...style, ...p }, chart.type) })
  const refKind: ChartRefLineKind = style.refLine ? style.refLine.kind : 'none'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.field }}>
      {knobs.has('smooth') ? (
        /* 折线/面积**缺省就是平滑的**，所以这一档的「开」写的是 undefined（回到缺省），
           而不是往文件里写一个多余的 true —— 「不写 = 沿用原来的样子」这条口径要贯彻到每个键 */
        <SwitchRow
          label={t('ai.report.design.panel.chartSmooth')}
          checked={style.smooth !== false}
          onChange={(v) => patch({ smooth: v ? undefined : false })}
        />
      ) : null}
      {knobs.has('numbers') ? (
        <SwitchRow
          label={t('ai.report.design.panel.chartNumbers')}
          checked={style.numbers === true}
          onChange={(v) => patch({ numbers: v || undefined })}
        />
      ) : null}
      {knobs.has('legend') ? (
        <Field label={t('ai.report.design.panel.chartLegend')}>
          <Segmented
            size="small"
            block
            value={style.legend ?? 'auto'}
            onChange={(v) => patch({ legend: v as ReportLegendPos })}
            options={CHART_LEGEND_POSITIONS.map((v) => ({ value: v, label: t(`ai.report.design.chartLegend.${v}`) }))}
          />
        </Field>
      ) : null}
      {/* 🔴 **图例的水平对齐**（2026-10-16 用户：「图例要支持设置水平对齐方式，和标题同样的四项」）：
          与上面那一格（图例位置）同一套词、同一档 —— 位置管纵向、对齐管横向，互不干涉。
          「自动」＝不写这个键 ＝ **跟随报表级** `report.legendAlign`（与卡片头那一格同一条规矩：
          清除就是删键）。文案复用 `textAlign.*`，与标题那一格同一批键。 */}
      {knobs.has('legendAlign') ? (
        <Field label={t('ai.report.design.panel.chartLegendAlign')}>
          <Segmented
            size="small"
            block
            value={style.legendAlign ?? 'auto'}
            onChange={(v) => patch({ legendAlign: v === 'auto' ? undefined : (v as ReportAlign) })}
            options={(['auto', 'left', 'center', 'right'] as const).map((v) => ({
              value: v,
              label: t(`ai.report.design.textAlign.${v}`),
            }))}
          />
        </Field>
      ) : null}
      {knobs.has('radius') ? (
        <Field label={t('ai.report.design.panel.chartRadius')}>
          <InputNumber
            size="small"
            style={WIDE}
            min={0}
            max={20}
            value={style.radius ?? 0}
            onChange={(v) => patch({ radius: v ?? undefined })}
          />
        </Field>
      ) : null}
      {knobs.has('zoom') ? (
        <SwitchRow
          label={t('ai.report.design.panel.chartZoom')}
          checked={style.zoom === true}
          onChange={(v) => patch({ zoom: v || undefined })}
        />
      ) : null}
      {knobs.has('refLine') ? (
        <Field label={t('ai.report.design.panel.chartRefLine')}>
          <Segmented
            size="small"
            block
            value={refKind}
            onChange={(v) => patch({ refLine: refLineOf(v as ChartRefLineKind, style.refLine) })}
            options={CHART_REF_LINE_KINDS.map((v) => ({ value: v, label: t(`ai.report.design.chartRefLine.${v}`) }))}
          />
          {/* 选了「目标值」才多出一格：那个数是必填的（少写落盘就拒，见 sidecar 的 refLine 那一段） */}
          {refKind === 'value' ? (
            <InputNumber
              size="small"
              style={WIDE}
              value={style.refLine?.kind === 'value' ? style.refLine.value : 0}
              onChange={(v) => patch({ refLine: { kind: 'value', value: v ?? 0 } })}
            />
          ) : null}
        </Field>
      ) : null}
    </div>
  )
}

/** 参考线三种形态的取舍。**「不画」对应不写这个键**（协议里没有 `kind:'none'`，写了反而被拒）；
 *  切到「目标值」时沿用上一次那个数——在两个形态之间来回点不该把数丢掉。 */
function refLineOf(kind: ChartRefLineKind, cur: ReportChartStyle['refLine']): ReportChartStyle['refLine'] {
  if (kind === 'none') return undefined
  if (kind === 'avg') return { kind: 'avg' }
  return { kind: 'value', value: cur?.kind === 'value' ? cur.value : 0 }
}

/** 冻结列那一对框里的**一颗**：小标题（左 / 右）+ 一只数字框，两列平分（`FILL`）。
 *  上限**各是各的**（左边 `maxFrozen`、右边 `maxFrozenRight`，两边加起来至少留一列可滚，
 *  见 `TableFields` 里那两句），所以它只收算好的 `max`，不在这里重算。 */
function FrozenInput({
  label,
  value,
  max,
  onChange,
}: {
  label: string
  value: number
  max: number
  onChange: (v: number | null) => void
}) {
  return (
    <div style={{ ...FILL, display: 'flex', flexDirection: 'column', gap: GAP.label }}>
      <span style={TEXT.label}>{label}</span>
      <InputNumber size="small" style={WIDE} min={0} max={max} disabled={max === 0} value={value} onChange={onChange} />
    </div>
  )
}

/** 阶梯开头那几层**跟着谁走**：图跟着轴（只画一个维度，不画的维度没有格子可点），
 *  表跟着作者（每一维都画着，「从哪一列开始钻」与「表怎么排」是两件事）。
 *  见 `report-drill.drillSyncPrefix` 的 `headMode`。 */
function headModeOf(comp: ReportComponent): 'axis' | 'sticky' {
  return comp.type === 'chart' ? 'axis' : 'sticky'
}

/** 表格的阅读选项（T6，`component.table`）：列显隐 / 冻结列 / 表内搜索。三样都只对 table 出——
 *  别的型写这一棵存不下去（sidecar 报 `BAD_TABLE`），面板上就不该给一颗按下去会红的开关。
 *
 *  **列宽不在这里**：它由作者在画布上拖列边写回（`ReportCanvas` 里那枚 grip）。面板上再摆一排
 *  像素输入框，等于给同一个数开两个入口，还要各自解释「量的是哪一段」。
 *
 *  归「样式」不归「数据」：三样都**不改变任何取数**（不像 `totals` 要第二条查询），只改它怎么摆
 *  ——与 `totals`/`subtotals` 搬进「数据」是同一条判据，方向相反。
 *
 *  `cols` 是**输出列**（结果里的列名 + 定义里已配过的名字，与 `NumberFormatFields` 同一个口径）：
 *  已配过但这次没取到的那些列名照样列出来，否则用户**没有地方**把它的开关关回去——那一格挂在
 *  没人读的名字下面，屏幕上看不出任何异常，而 sidecar 会在保存时报 `UNKNOWN_COLUMN`。 */
function TableFields({
  comp,
  cols,
  dims,
  onChange,
}: {
  comp: ReportComponent
  cols: string[]
  /** **这一张表的维度列**（`role === 'dimension'` 的输出列）——透视的列轴只能取其中之一。
   *  与 `cols` 分开：`cols` 是「表头印哪些列」（含指标），这一份是「哪些能折成列轴」。 */
  dims: string[]
  onChange: (patch: Partial<ReportComponent>) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  /** 「显示列」那排开关摊开没有。**默认折起来**——一张表动辄十几列，全摊开时下面那几节
   *  （透视 / 冻结列 / 表内搜索 / 条件格式）得滚好久才够得着。 */
  const [colsOpen, setColsOpen] = useState(false)
  const spec = comp.table
  const hiddenOf = (n: string) => spec?.columns?.[n]?.hidden === true
  /** 列轴那一列**永远显示**（`visibleTableValues` 忽略它的 `hidden`：折成列之后那一列就不在
   *  行轴上，藏它等于让整张表消失）。所以它一律算「显示」——下面那颗开关据此置灰、`shown`
   *  也据此计数（按定义里的 `hidden` 数会少算一列，冻结列的上限跟着差一格）。 */
  const axis = spec?.pivot
  const shown = cols.filter((n) => n === axis || !hiddenOf(n))
  // 冻结列的上限：**留至少一列可滚**。全冻住等于没冻（横向压根没有可滚的余量），而渲染侧那三面
  // 对超界的值一律夹一下（`min(frozen, 列数)`），所以这里卡住输入只是不让人写一个没意义的值。
  // **透视时上限是「行轴那几列」**：列轴那些组本来就在右边的滚动区里，渲染侧夹的就是这个数
  // （`tableHtml` 里 `rowDims`），拿「显示列数 - 1」当上限会让作者填一个当场被夹掉的值。
  const maxFrozen = axis
    ? Math.max(0, dims.filter((n) => n !== axis).length)
    : Math.max(0, shown.length - 1)
  /** **右边**那 root 的上限：两边加起来不许吃光可滚的列（渲染侧夹的是同一个数）。 */
  const maxFrozenRight = Math.max(0, maxFrozen - Math.min(Math.trunc(spec?.frozen ?? 0) || 0, maxFrozen))
  /** 下拉的候选 = 维度列 + **定义里那个已经失效的名字**。
   *
   *  后一半是必须的：作者把当列轴的那一维从「分组维度」里删掉之后，那个名字就不在候选里了，
   *  而**这里是唯一能把它清掉的地方**（sidecar 会报 `UNKNOWN_COLUMN`，保存按钮一直红着）。
   *  同一个道理让下面那颗下拉在这种情况下**不置灰**——否则一个「已失效、又点不动」的下拉
   *  会把保存永久卡住。 */
  const pivotCols = axis && !dims.includes(axis) ? [axis, ...dims] : dims
  /** 只有一维时列轴无从谈起（折出来只剩一行），置灰；但已经写着一个失效名字时例外（见上）。 */
  const pivotOff = pivotCols.length < 2
  /** 选/清列轴。**顺手做三件收尾**：
   *  ① 那一列的 `hidden` 去掉：轴那一列永远是显示的（见 `axis`），留着一个「藏起来」的键就是让
   *     定义与屏幕说两套话——而且 `TABLE_ALL_HIDDEN` 那条校验还会拿它一起算「是不是全藏了」；
   *  ② `subtotals` 清掉：小计只按第一个维度聚合，那个数摆不进「某个列轴取值下」那一格，sidecar
   *     明文拒（`PIVOT_WITH_SUBTOTALS`）。在这儿清掉，作者看到的是那颗开关自己关上；不清就是
   *     「选完列轴就存不进去、报的还是一句看不懂的话」。
   *     **`totals` 不清了**（§22.2）：同一颗开关在透视形状下指的就是最右那一组列合计，摆得进去
   *     （`PIVOT_WITH_TOTALS` 那条硬错误已删）。从前清掉它是因为那个形状（清空全部维度）确实
   *     摆不进任何一列——现在那个形状在有列轴时根本不生成（见 `wantsTotals`）；
   *  ③ `frozen` 按**行轴那几列**收窄（见 `maxFrozen`）。 */
  const setPivot = (v?: string) => {
    const base = tidyTable({ ...spec, pivot: v || undefined })
    if (!v) return onChange({ table: base })
    const rowAxes = Math.max(0, dims.filter((n) => n !== v).length)
    const capped = tidyTable({ ...base, frozen: Math.min(spec?.frozen ?? 0, rowAxes) })
    return onChange(
      setTableColumn({ ...comp, table: capped, subtotals: undefined }, v, { hidden: false }),
    )
  }
  /** 关掉这一列之后，这张表还画得出来吗？
   *
   *  平表：至少留一列（一张只剩表头的空表看起来与「这份数据一行都没有」一模一样，sidecar 也拒
   *  `TABLE_ALL_HIDDEN`）。
   *
   *  **透视下，承重的是「行轴一维 + 一个度量」**：少了任何一半，折法就退回平表
   *  （`pivotValues` 对「折不动」当没配），而屏幕上只看得出「表头忽然变回一行」——看不出是自己
   *  刚关掉的那一列干的。轴那一列本来就有自己的开关（见 `axis`）。 */
  const isMeasure = (n: string) => !dims.includes(n)
  const shownMeasures = shown.filter(isMeasure).length
  const shownRows = shown.filter((n) => n !== axis && !isMeasure(n)).length
  const structural = (n: string) =>
    axis ? (isMeasure(n) ? shownMeasures <= 1 : shownRows <= 1) : shown.length <= 1
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.field }}>
      {/* **高度怎么定**（2026-10-17 用户：「固定高度和适应内容」＋「编辑态同理」）：固定 =
          设计画布上摆多高就多高（老行为）；适应内容 = 编辑画布、预览、产物都按当前行数撑高，
          **表格不出现滚动条**，下面的卡片跟着下移。编辑态会把结果写回草稿（同一条
          `fitTableHeights`），所以设计画布上看到的就是最终高度。 */}
      <Field
        label={t('ai.report.design.panel.tableHeight', { defaultValue: zh ? '高度' : 'Height' })}
        hint={t('ai.report.design.panel.tableHeightHint', {
          defaultValue: zh
            ? '固定高度：设计时摆多高就多高。适应内容：编辑画布、预览与产物里都按数据行数自动撑高，表格不出现滚动条（下面的卡片跟着下移）。'
            : 'Fixed keeps the height you set on the canvas. Fit content grows the card to the rows in the editor, preview and artifacts so the table never scrolls; cards below move down.',
        })}
      >
        <Segmented
          size="small"
          block
          value={spec?.height === 'content' ? 'content' : 'fixed'}
          onChange={(v) =>
            onChange({ table: tidyTable({ ...spec, height: v === 'content' ? 'content' : undefined }) })
          }
          options={[
            { value: 'fixed', label: t('ai.report.design.panel.tableHeightFixed', { defaultValue: zh ? '固定高度' : 'Fixed' }) },
            { value: 'content', label: t('ai.report.design.panel.tableHeightContent', { defaultValue: zh ? '适应内容' : 'Fit content' }) },
          ]}
        />
      </Field>
      {/* 列显隐：每个输出列一颗开关（开着＝这一列显示）。**最后那一列关不掉**（判据见
          `structural`：平表是「至少留一列」，透视下是「行轴一维 + 一个度量」）。

          **默认折起来**（2026-09-26 用户：「右侧面板显示列默认折叠起来」）：一张表动辄十几列，
          这排开关全摊开时，它下面那几节（透视 / 冻结列 / 表内搜索 / 条件格式）得滚好久才够得着。
          折起来也**不是把信息藏了**——那一行读数写着「现在显示几列 / 一共几列」，看它就知道
          有没有被关掉的列。

          **读数与折叠键在标题的下一行**（用户第二轮：「在下一行显示条数和折叠，这样整体风格
          统一」）：面板里其余每一节都是「标题一行、控件一行」，把这颗塞进标题右端那个动作位
          就它一处破了规矩。现在它是一颗**整宽**的小键（与「加规则」那颗同一副形体）。 */}
      <Field label={t('ai.report.design.panel.tableColumns', { defaultValue: zh ? '显示列' : 'Columns shown' })}>
        <RowStack>
          <Button
            size="small"
            block
            onClick={() => setColsOpen((v) => !v)}
            aria-expanded={colsOpen}
            aria-label={t('ai.report.design.panel.tableColumnsToggle', {
              defaultValue: zh ? '展开或收起显示列' : 'Expand or collapse the column list',
            })}
          >
            <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
              <span>
                {shown.length} / {cols.length}
              </span>
              <CaretDownOutlined
                style={{ fontSize: 10, opacity: 0.65, transform: colsOpen ? 'rotate(180deg)' : undefined, transition: 'transform .15s' }}
              />
            </span>
          </Button>
          {colsOpen && cols.length ? (
            <RowStack>
            {cols.map((n) => {
              const isAxis = axis === n
              const on = isAxis || !hiddenOf(n)
              const last = on && structural(n)
              return (
                <SwitchPill
                  key={n}
                  label={n}
                  checked={on}
                  disabled={last || isAxis}
                  hint={
                    isAxis
                      ? t('ai.report.design.panel.tableColumnsAxis', {
                          defaultValue: zh
                            ? '这一列是透视的列轴，它折成了表头，藏不了'
                            : 'This column is the pivot axis — it becomes the header, so it cannot be hidden',
                        })
                      : last
                        ? axis
                          ? t('ai.report.design.panel.tableColumnsPivotMin', {
                              defaultValue: zh
                                ? '透视要留一维当行、留一个度量当值——关掉它，透视就退回一张平表了'
                                : 'A pivot needs one dimension on the rows and one measure for the values — hiding this one would flatten it',
                            })
                          : t('ai.report.design.panel.tableColumnsLast', {
                              defaultValue: zh ? '至少要留一列显示' : 'At least one column must stay visible',
                            })
                        : undefined
                  }
                  onChange={(v) => onChange(setTableColumn(comp, n, { hidden: !v }))}
                />
              )
            })}
            </RowStack>
          ) : null}
        </RowStack>
      </Field>

      {/* 透视（A2）：把**一个维度**从行轴挪到列轴去（地区 × 月份）。候选是**结果里的维度列**
          ——与 sidecar 校验、与五个渲染面认名用的是同一把尺子（`columns[].name` 里
          `role === 'dimension'` 的那些）。不拿 `query.dimensions` 自己拼一遍：对象形态的维度
          会造出 `订单日期月` 这种语义层名字，拼法只有 sidecar 的 `_dim_sql` 一处
          （与上面 `tableCols` 同一条理由）。 */}
      <Field
        label={t('ai.report.design.panel.pivot', { defaultValue: zh ? '列轴（透视）' : 'Column axis (pivot)' })}
        hint={
          pivotOff
            ? t('ai.report.design.panel.pivotHint', {
                defaultValue: zh
                  ? '透视要至少两个维度：一个留作行、一个折成列。这张表现在只有一个分组维度。'
                  : 'A pivot needs two dimensions — one stays on the rows, one becomes columns. This table has only one.',
              })
            : t('ai.report.design.panel.pivotOn', {
                defaultValue: zh
                  ? '选中的维度折成表头里的列，其余维度当行。列跟着筛选结果现算——筛掉的值不会留下一排空列。透视表上那颗「合计」是最右边多出来的一组：它按行轴重算一遍（不是把各列加起来），换成平均值、去重计数也对；「分维度小计」摆不进来，会被顺手关掉。'
                  : 'The chosen dimension becomes the header columns; the rest stay on the rows. Columns are recomputed from the current result, so filtered-out values leave no empty columns. On a pivot, the “Totals” switch becomes one extra group on the right: it is recomputed over the row axis rather than summing the columns, so averages and distinct counts work too; subtotals are cleared, having nowhere to sit.',
              })
        }
      >
        <Select
          size="small"
          style={WIDE}
          allowClear
          disabled={pivotOff}
          value={axis}
          placeholder={t('ai.report.design.panel.pivotNone', { defaultValue: zh ? '不透视' : 'No pivot' })}
          onChange={(v?: string) => setPivot(v)}
          options={pivotCols.map((n) => ({ value: n, label: n }))}
        />
      </Field>

      {/* 冻结列：**左右两边各冻几列**（2026-09-26 用户：「右侧配置冻结列（左）和 冻结列（右）统一」）。
          从前是两块 `Field`、各自抄了同一句提示，读起来像两件不相干的事；现在一块标题 + 左右两个框。
          **屏幕与 HTML 专有**——PNG/PPTX/PDF 是静态图，没有滚动可冻，所以这句提示必须留着：
          不说的话作者会以为导出来也冻着，然后来找「为什么导出没冻」。 */}
      <Field
        label={t('ai.report.design.panel.frozenCols', { defaultValue: zh ? '冻结列' : 'Frozen columns' })}
        hint={t('ai.report.design.panel.frozenColsHint', {
          defaultValue: zh
            ? '左右各 n 列在横向滚动时钉住不动。只对屏幕与 HTML 有意义——导出成图片/PDF/PPT 是静态的，冻不了。'
            : 'The n columns on each side stay pinned when scrolling sideways. Screen and HTML only — PNG/PDF/PPTX are static, nothing to freeze.',
        })}
      >
        <Row gap={GAP.row}>
          <FrozenInput
            label={t('ai.report.design.panel.frozenLeft', { defaultValue: zh ? '左' : 'Left' })}
            value={spec?.frozen ?? 0}
            max={maxFrozen}
            onChange={(v) => onChange({ table: tidyTable({ ...spec, frozen: v ?? undefined }) })}
          />
          <FrozenInput
            label={t('ai.report.design.panel.frozenRight', { defaultValue: zh ? '右' : 'Right' })}
            value={spec?.frozenRight ?? 0}
            max={maxFrozenRight}
            onChange={(v) => onChange({ table: tidyTable({ ...spec, frozenRight: v ?? undefined }) })}
          />
        </Row>
      </Field>

      {/* 表内搜索：产物里给读者一只输入框（先筛行再分页，与画布同一口径）。不做服务端搜索——
          产物里没有服务端。三行的表上挂一只搜索框纯属噪音，所以做成作者决定。 */}
      <SwitchRow
        label={t('ai.report.design.panel.tableSearch', { defaultValue: zh ? '表内搜索' : 'Search in table' })}
        hint={t('ai.report.design.panel.tableSearchHint', {
          defaultValue: zh
            ? '产物里给读者一只搜索框，按格里的文字筛行（先筛行再分页）'
            : 'Gives readers a search box in the artifact; rows are filtered by cell text before paging',
        })}
        checked={spec?.search === true}
        onChange={(v) => onChange({ table: tidyTable({ ...spec, search: v || undefined }) })}
      />

      {/* 每页条数（2026-09-26 用户：「右侧面板支持设置每页条数」）。**空着 = 用缺省 50**：
          与「清除」那条口径一致——删空字段即清除，不为它再配一颗专用按钮。上下限夹在
          `pageSizeOf` 一处（5..200），这里只把 `max` 递过去让面板当场拦住。 */}
      <Field
        label={t('ai.report.design.panel.tablePageSize', { defaultValue: zh ? '每页条数' : 'Rows per page' })}
        hint={t('ai.report.design.panel.tablePageSizeHint', {
          defaultValue: zh
            ? `超过这个行数就出分页条（缺省 ${TABLE_PAGE_SIZE}，可填 ${MIN_PAGE_SIZE}–${MAX_PAGE_SIZE}）。只对屏幕与 HTML 有意义——导出成图片/PDF/PPT 是静态的，没有下一页。`
            : `Rows beyond this get a pager (default ${TABLE_PAGE_SIZE}, ${MIN_PAGE_SIZE}–${MAX_PAGE_SIZE}). Screen and HTML only — PNG/PDF/PPTX are static, there is no next page.`,
        })}
      >
        <InputNumber
          size="small"
          style={WIDE}
          min={MIN_PAGE_SIZE}
          max={MAX_PAGE_SIZE}
          placeholder={String(TABLE_PAGE_SIZE)}
          value={spec?.pageSize ?? null}
          onChange={(v) => onChange({ table: tidyTable({ ...spec, pageSize: v ?? undefined }) })}
        />
      </Field>
    </div>
  )
}

/** 条件格式：一条规则一只小框（`BOX`），框里**一行一颗控件，两件以上的表单平分那一行**，行尾
 *  那颗删除收在最后。
 *
 *  这里曾经有三种宽度常数（`RULE_LEAD_W = 100` 与两个按内容定宽的变体），各自为了让「另一半」
 *  多分一点而存在，改一次要挨个找。现在只剩一条规则：**行里的表单一律 `FILL`**——基准都是 0，
 *  于是两件平分、行宽恒等于容器宽，面板再加宽时两件一起变宽（见 `ReportPanelKit` 文件头）。 */
function FormatFields({
  comp,
  cols,
  onChange,
}: {
  comp: ReportComponent
  /** 能挂规则的列。**是「值 → 屏幕上印的字」而不是一串列名**：对比卡上那四个取址是保留列键
   *  （`cur`/`base`/`diff`/`pct`，见 `report-compare.COMPARE_VALUE_KEYS`），直接印键名就是一处
   *  语言泄漏（其余各型两半相同，印的还是列名本身）。 */
  cols: { value: string; label: string }[]
  onChange: (patch: Partial<ReportComponent>) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const rules = comp.format ?? []
  const setRules = (next: ReportFormatRule[]) => onChange({ format: next.length ? next : undefined })
  /** 改一条规则。**KPI 上永远不留 `col`** —— 它只有一个度量，`report_schema` 明文要求不写
   *  （写了当场拒存：「kpi 只有一个度量，规则不写 col」），而这条规则里的 `col` 可能是 AI 写的、
   *  也可能早先从别的组件带过来的：界面上那一栏对 KPI 本来就不显示，用户**没有地方能清掉它**，
   *  于是那条规则怎么都存不下去。在这里统一删（删键，不是写 `undefined`——那是另一种形状）。 */
  const patchRule = (i: number, patch: Partial<ReportFormatRule>) => setRules(rules.map((r, j) => {
    if (j !== i) return r
    const next = { ...r, ...patch }
    if (comp.type === 'kpi') delete next.col
    return next
  }))
  const colOptions = [...new Set([...cols.map((c) => c.value), ...rules.map((r) => r.col).filter((c): c is string => !!c)])]
  /** 候选那一格的显示名。**认不出来的原样印键名**（与 `unusedValues` 兜「孤儿」同一条）：
   *  存量定义里按度量名写的那条规则在这张卡上不生效（`compareRulesOf` 只认保留列键），
   *  但它照旧列得出来、删得掉——抹掉它等于用户没地方改。 */
  const colLabel = (v: string) => cols.find((c) => c.value === v)?.label ?? v
  /** **这一型能挂哪几种规则**（C2 之后按类型分得更细）。
   *
   *  不是「做不了」而是「做出来是一句假话」：图表里没有格子（条与图标画在哪儿？）、
   *  KPI 只有一格（列内最值归一在一格上恒等于半条，与色阶退化是同一件事）。sidecar 那边
   *  同一条判据、写进去会被拒——这里不出选项只是**少一次报错**，两处口径一致。
   *
   *  **对比卡只有阈值一档**（§22.10 G4）：色阶与数据条要一整列的定义域，而这张卡的四个值列
   *  是一格一个数现算出来的；符号档只看正负，而差额的正负已经有「涨跌口径」那颗旋钮在说了
   *  （两个入口说同一件事，迟早互相矛盾）；图标集要往格子里塞形状。 */
  const kinds: ReportFormatRule['kind'][] =
    comp.type === 'kpi'
      ? ['sign', 'threshold']
      : comp.type === 'table'
        ? ['sign', 'threshold', 'scale', 'bar', 'icon']
        : comp.type === 'compare'
          ? ['threshold']
          : ['sign', 'threshold', 'scale']

  /** **换一种规则类型**：上一档的档位与键一并清掉（`steps`/`iconSteps`/`else`/`color` 各归各的
   *  kind，留着不读的键只会让定义里多一处没人看的东西），新那一档要什么键在这儿种上——
   *  **种不出东西的那一档在屏幕上就是「选了没反应」**（图标集没有台阶，一个图标都不画）。
   *  `newFormatRule` 是「一条新规则长什么样」的唯一一处，种子从它取，不在这里另写一份。 */
  const switchKind = (i: number, r: ReportFormatRule, v: ReportFormatRule['kind']) => {
    const fresh = newFormatRule(v, r.col)
    patchRule(i, {
      kind: v,
      steps: v === 'threshold' ? (r.steps ?? fresh.steps) : undefined,
      iconSteps: v === 'icon' ? (r.iconSteps ?? fresh.iconSteps) : undefined,
      else: undefined,
      color: undefined,
    })
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.field }}>
      {rules.map((r, i) => (
        <div key={i} style={{ ...BOX, display: 'flex', flexDirection: 'column', gap: GAP.label }}>
          <RowWide>
            {/* **这里原先挂着「导出 PPTX 时这一档不生效」那句悬停提示**（2026-09-25 加的）：
                报表那一档 PPTX 是 python-pptx 画的，画数据条要在单元格里自绘形状（还要跟文字
                对齐、跟行高联动），成本与收益不成比例，于是那一面静默降级成了纯文本。
                **2026-09-29 报表 PPTX 出口退役（`docs/DECK-PPTX-PLAN.md` §3 A 块），那句话
                跟着一起撤**——今天报表只剩 HTML / PDF / PNG 三面，而那三面**都画**数据条与
                图标集（PNG 那一面就是 `report-image.ts` 的 `drawIcon` 与 `barOnCanvas`），
                再留着它就是一句假话。同日撤掉的还有「数据条是什么意思」那句（`formatBarHint`）：
                选项名自己说清了。 */}
            <Select
              size="small"
              // KPI 没有「哪一列」可选（只有一个度量，`report_schema` 也明文要求 KPI 的规则
              // 不写 `col`），那一栏整块不出 —— 类型下拉自然吃掉整行（两颗都 `FILL`）。
              style={FILL}
              value={r.kind}
              onChange={(v: ReportFormatRule['kind']) => switchKind(i, r, v)}
              // **KPI 不给「色阶」**：色阶要的是「这一列里的相对高低」，而 KPI 只有一格 ——
              // 定义域退化成一个点，t 恒等于 0.5，于是无论值是多少都取中点色（读者看到的就是
              // 「加了色阶但没变化」）。KPI 该用的是「阈值」（threshold）：按数值落到哪一档取色。
              // **C2 的数据条同理**（列内最值归一在一格上恒等于半条），而图标集只画在格子里，
              // 于是两样都只在 table 上给（见上面 `kinds`）。
              options={kinds.map((k) => ({
                value: k,
                label: t(`ai.report.design.format.${k}`),
              }))}
            />
            {comp.type === 'kpi' ? null : (
              // **差额率那一档的阈值是比值**：这一列的值是「差 ÷ 对照」（0.05 = 5%），
              // 而同一张卡上的差额那一列是钱的数——两个单位不同的列共用一套「值 ≥」的输入框，
              // 写 `5` 想要 5% 的那条规则会**一条都不命中**（屏幕上看着像规则没生效）。
              // 这句话只在真选了那一列时随悬停出来，与上面那颗类型下拉上那句同一条路子。
              <Tooltip title={r.col === 'pct' ? t('ai.report.design.panel.formatPctHint') : ''}>
              <Select
                size="small"
                style={FILL}
                allowClear
                value={r.col}
                placeholder={t('ai.report.design.panel.column')}
                onChange={(v?: string) => patchRule(i, { col: v })}
                // 一列只挂一条条件格式：两条同时命中时「哪条算数」取决于遍历顺序，而各渲染面的
                // 遍历方式并不一致（同一列要多种颜色，该合成一条带 steps 的规则）
                options={unusedValues(colOptions, rules.filter((_, j) => j !== i).map((x) => x.col), r.col)
                  .map((c) => ({ value: c, label: colLabel(c) }))}
              />
              </Tooltip>
            )}
            <RemoveButton
              label={t('ai.report.design.panel.removeFormat', { defaultValue: zh ? '删除这条规则' : 'Remove this rule' })}
              onClick={() => setRules(rules.filter((_, j) => j !== i))}
            />
          </RowWide>
          {r.kind === 'threshold' ? (
            <>
              {(r.steps ?? []).map((s, k) => (
                <RowWide key={k}>
                  <InputNumber
                    size="small"
                    style={FILL}
                    value={s.gte}
                    placeholder="gte"
                    onChange={(v) => patchRule(i, { steps: (r.steps ?? []).map((x, y) => (y === k ? { ...x, gte: v ?? 0 } : x)) })}
                  />
                  <Select
                    size="small"
                    style={FILL}
                    value={s.tone}
                    onChange={(v: ReportFormatTone) => patchRule(i, { steps: (r.steps ?? []).map((x, y) => (y === k ? { ...x, tone: v } : x)) })}
                    options={TONES.map((v) => ({ value: v, label: t(`ai.report.design.tone.${v}`) }))}
                  />
                  <RemoveButton
                    label={t('ai.report.design.panel.removeStep', { defaultValue: zh ? '删除这一档' : 'Remove this step' })}
                    onClick={() => patchRule(i, { steps: (r.steps ?? []).filter((_, y) => y !== k) })}
                  />
                </RowWide>
              ))}
              {/* 之前这里与「+ 加一档」并排（那颗按钮从前是按内容宽的）。按钮改成通栏之后，
                  「否则」这颗下拉得让出那一行——它本来就在 110px 里挤着，独占一行读起来才像
                  「这一列**没命中任何一档**时显示成什么」。 */}
              <Select
                size="small"
                style={WIDE}
                allowClear
                value={r.else}
                placeholder={t('ai.report.design.format.else')}
                onChange={(v?: ReportFormatTone) => patchRule(i, { else: v })}
                options={TONES.map((v) => ({ value: v, label: t(`ai.report.design.tone.${v}`) }))}
              />
              <AddButton onClick={() => patchRule(i, { steps: [...(r.steps ?? []), { gte: 0, tone: 'good' }] })}>
                {t('ai.report.design.panel.addStep')}
              </AddButton>
            </>
          ) : null}
          {r.kind === 'scale' ? (
            <>
              {/* 各档改成一行一档：一行里放两件以上就已经到极限，三档并排谁也读不全 */}
              {(r.steps ?? []).map((s, k) => (
                <RowWide key={k}>
                  <InputNumber
                    size="small"
                    style={FILL}
                    value={s.gte}
                    placeholder="gte"
                    onChange={(v) => patchRule(i, { steps: (r.steps ?? []).map((x, y) => (y === k ? { ...x, gte: v ?? 0 } : x)) })}
                  />
                  <Select
                    size="small"
                    style={FILL}
                    value={s.tone}
                    onChange={(v: ReportFormatTone) => patchRule(i, { steps: (r.steps ?? []).map((x, y) => (y === k ? { ...x, tone: v } : x)) })}
                    options={TONES.map((v) => ({ value: v, label: t(`ai.report.design.tone.${v}`) }))}
                  />
                  <RemoveButton
                    label={t('ai.report.design.panel.removeStep', { defaultValue: zh ? '删除这一档' : 'Remove this step' })}
                    onClick={() => patchRule(i, { steps: (r.steps ?? []).filter((_, y) => y !== k) })}
                  />
                </RowWide>
              ))}
              <AddButton onClick={() => patchRule(i, { steps: [...(r.steps ?? []), { gte: 0, tone: 'warn' }] })}>
                {t('ai.report.design.panel.addStep')}
              </AddButton>
            </>
          ) : null}
          {r.kind === 'icon' ? (
            <>
              {/* 图标台阶：一行一档（`at` + 图标），与 threshold 那一支同款——两件控件塞一行
                  已经是极限，再加一颗删除键就得各自缩到读不全。**升序**由这里保证：新加的一档
                  取「现有最大 + 1」，读者改完 `at` 之后顺序由各面自己排（见 `columnStyles`），
                  面板不强制重排——拖动重排那种手感在这样一个小框里不值当。 */}
              {(r.iconSteps ?? []).map((s, k) => (
                <RowWide key={k}>
                  <InputNumber
                    size="small"
                    style={FILL}
                    value={s.at}
                    placeholder="at"
                    onChange={(v) => patchRule(i, { iconSteps: (r.iconSteps ?? []).map((x, y) => (y === k ? { ...x, at: v ?? 0 } : x)) })}
                  />
                  <Select
                    size="small"
                    style={FILL}
                    value={s.icon}
                    onChange={(v: ReportFormatIcon) => patchRule(i, { iconSteps: (r.iconSteps ?? []).map((x, y) => (y === k ? { ...x, icon: v } : x)) })}
                    options={ICON_NAMES.map((v) => ({ value: v, label: t(`ai.report.design.icon.${v}`) }))}
                  />
                  <RemoveButton
                    label={t('ai.report.design.panel.removeStep', { defaultValue: zh ? '删除这一档' : 'Remove this step' })}
                    onClick={() => patchRule(i, { iconSteps: (r.iconSteps ?? []).filter((_, y) => y !== k) })}
                  />
                </RowWide>
              ))}
              {/* 上限是**排版取舍**（一格里的图标分不出五档以上），与 sidecar 的
                  `MAX_ICON_STEPS` 同一个数；到顶就把那颗按钮收走，而不是让它点了没反应 */}
              {(r.iconSteps ?? []).length < MAX_ICON_STEPS ? (
                <AddButton onClick={() => {
                  const cur = r.iconSteps ?? []
                  patchRule(i, { iconSteps: [...cur, { at: cur.length ? Math.max(...cur.map((x) => x.at)) + 1 : 0, icon: 'up' }] })
                }}>
                  {t('ai.report.design.panel.addStep')}
                </AddButton>
              ) : null}
            </>
          ) : null}
          {/* 两句常驻小字（「数据条是什么意思」与「PPTX 里会降级」）2026-09-25 一起撤下屏幕：
              前者的信息在选项名里，后者进了上面那颗类型下拉的 hover。 */}
        </div>
      ))}
      <AddButton onClick={() => setRules([...rules, comp.type === 'kpi'
              // KPI 上**建的就是「正负号」**：色阶要的是一列的相对高低，一格没有相对可言
              // （只把 `scale` 从选项里拿掉不够 —— 建出来的那条规则本身是 scale，
              //  下拉照样会把它显示出来）。
              ? newFormatRule('sign')
              // 对比卡建的是**阈值**（那是它唯一认的一档，见上面 `kinds`）——建成色阶的话
              // 那条规则自己就是「面板上选不出来的档」，屏幕上只剩一个改不回去的下拉。
              : comp.type === 'compare'
                ? newFormatRule('threshold', firstFree(colOptions, rules.map((x) => x.col)))
                : newFormatRule('scale', firstFree(colOptions, rules.map((x) => x.col)))])}>
        {t('ai.report.design.panel.addFormat')}
      </AddButton>
    </div>
  )
}

/** 数字格式（`component.numberFormats`）：一个数值列印成什么文本。与条件格式**同形但正交**
 *  ——那个管颜色、这个管文本，可以同时挂在一列上。
 *
 *  **表格/KPI 给全套（小数位 + 单位 + 百分比），图表只给单位**：数值轴的刻度是 ECharts 按数值
 *  范围自己算的，我们的字符串模板四舍五入不了它，而 `formatter` 函数会被 `JSON.stringify` 丢掉
 *  （图表 option 是纯数据，见 `report-parity.spec.ts`）。所以图表上写 `decimals`/`percent` 会被
 *  sidecar 判 `NUMBER_FORMAT_ON_CHART` 拒——面板索性不给这两颗控件。
 *
 *  这里只保证「存得进去」（条数上限、单位与百分比的互斥、列名必须是度量列）；「这个数本来就该是
 *  百分比」是语义层的事，不该靠在显示面板上补一个 `%`。 */
export function NumberFormatFields({
  rules,
  cols,
  noCol,
  chart,
  scope,
  onChange,
}: {
  /** **规则表**（不是 `comp` —— 这一份两端共用：卡片级给 `component.numberFormats`、
   *  报表级给 `report.numberFormats`。泛化它正是为了让「两处一个样」有一个**唯一实现**：
   *  2026-10-17 那个「图卡/非图卡两支顺序反了」的坑，就是各写各的写出来的）。 */
  rules: ReportNumberFormat[]
  /** 可选的列（表格/图表给输出列；**报表级给空数组** —— 那一层还没有「按列」的界面）。 */
  cols: string[]
  /** **不画「列」那一行**：KPI（只有一个度量）与**报表级**（没有「这一件的输出列」）都用它。 */
  noCol?: boolean
  /** 图表那一支：目前只影响 `patchRule` 里那条「图上不留 percent」。 */
  chart?: boolean
  /** **这是哪一层**：`'card'`（缺省）＝卡片级（右栏「样式」）；`'report'` ＝**报表级**
   *  （「页面 → 版式」那一份）。报表级只有「全篇缺省」那一条 ⇒ **不画那颗删除键**（删它＝清空全篇
   *  缺省，🖑 读着像「删掉这一节」✗）也**不画「加一行」**（这一层还没有「按列」的界面 ✗）。 */
  scope?: 'card' | 'report'
  onChange: (next: ReportNumberFormat[]) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  /** **报表级那一份**（只有「全篇缺省」那一条）：不画删除键、也不画「加一行」（见 `scope` 那段）。 */
  const reportLevel = scope === 'report'
  const setRules = (next: ReportNumberFormat[]) => onChange(next)
  /** 改一条。**只删键、不写 `undefined`**——`JSON.stringify` 会把后者落成 `null`，
   *  而「没有这个键」与「键是 null」在协议上是两种形状（见 `newFormatRule` 那段）。
   *  两处删键：
   *  - 不画「列」那一行的那两种（KPI / 报表级）永远不留 `col`；
   *  - 老三位（`decimals`/`unit`/`percent`）**已经从协议里删了**（第 ③ 期，读入时由
   *    `report-migrate` 折成模板），所以面板这一侧不再有它们的位置——万一从别处混进来
   *    （手改的定义还没被迁移走），也在这里顺手删掉：留着它们存下去会被侧车白名单当场拒。 */
  const patchRule = (i: number, patch: Partial<ReportNumberFormat>) => setRules(rules.map((r, j) => {
    if (j !== i) return r
    const next = { ...r, ...patch }
    if (noCol) delete next.col
    delete next.decimals
    delete next.unit
    delete next.percent
    return next
  }))
  const colOptions = [...new Set([...cols, ...rules.map((r) => r.col).filter((c): c is string => !!c)])]
  /** 这一条规则的删除键。它在**两个落点**上出现（表格/图表在头一行、KPI 在控件那一行，
   *  见下面那两段注释），所以只做一份。 */
  const removeOf = (i: number) => (
    <RemoveButton
      label={t('ai.report.design.panel.removeNumberFormat', { defaultValue: zh ? '删除这条数字格式' : 'Remove this format' })}
      onClick={() => setRules(rules.filter((_, j) => j !== i))}
    />
  )
  /** **这一条模板长什么样**（一条一例：前后缀 / 千分位 / 负号当场看见）。与 `removeOf` 同一条规矩 ——
   *  它在**两个落点**上出现（非图卡的 `RowWide` 里、图卡的列向壳里），所以只做一份。
   *  写法与「页面 → 版式」那一块**逐字同款**（用户口径 2026-10-17：「配置中把示例放到模板下方，
   *  和页面中的保持一致」）。 */
  const exampleOf = (r: ReportNumberFormat) => (
    <span style={{ fontSize: 12, lineHeight: '18px', color: '#8a94a6' }}>
      {t('ai.report.design.numberFormat.example', { defaultValue: '示例' })}：
      {r.template
        ? `${templateText(1234.5, r.template)} ／ ${templateText(-1234.5, r.template)}`
        : t('ai.report.design.numberFormat.exampleNone', { defaultValue: '不格式化（按本地默认）' })}
    </span>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.field }}>
      {rules.map((r, i) => (
        <div key={i} style={{ ...BOX, display: 'flex', flexDirection: 'column', gap: GAP.label }}>
          {/* KPI 没有「哪一列」可选（只有一个度量），这一行就只剩那颗删除——**这一行干脆不留**
              （用户 2026-09-27：「指标卡数字格式/日期格式的删除按钮位置不对」）。一颗 24px 的图标
              独占一行、上下还各隔着 4px，读着不像「删这一条」而像「删掉这一节」；现在它跟下面那行
              控件走（行尾，与表格卡上「列 + 删除」同一个读法）——同一件事的两个落点不许长得不一样。
              🔴 泛化之后这一句认的是 `noCol`：KPI 与**报表级**（没有「这一件的输出列」）都不画这一行。 */}
          {noCol ? null : (
            <RowWide>
              <Select
                size="small"
                style={FILL}
                value={r.col}
                placeholder={t('ai.report.design.panel.column')}
                onChange={(v?: string) => patchRule(i, { col: v })}
                // 一列只能有一条数字格式（两条都生效的话结果看遍历顺序，而各面遍历方式不同，
                // sidecar 也明文拒：BAD_NUMBER_FORMAT「写了不止一条」）
                options={unusedValues(colOptions, rules.filter((_, j) => j !== i).map((x) => x.col), r.col)
                  .map((c) => ({ value: c, label: c }))}
              />
              {removeOf(i)}
            </RowWide>
          )}
          {chart ? null : (
            <RowWide>
              {/* 🔴 **三颗（小数位／单位／数值-百分比）换成一颗模板框**（第 ② 期下半）：那句
                  「单位放到数字后面」「保留小数位」现在都写在模板里（`#,##0.00 元`）。 */}
              {/* 🔴 **这一组吃满剩余宽**（用户口径 2026-10-17：「数字格式的输入框要自适应宽度，
                  后边的删除按钮左边间距太大，要和右边保持一样」）：不写 `flex: 1` 时这一组的宽
                  是内容的固有宽 ⇒ 模板框只用掉一小截，中间空出一大块把删除键推到最右。
                  吃满之后：模板框自己长到剩余宽、删除键紧挨着它（左间距＝`RowWide` 的 6px，
                  与 `BOX` 右边 6px 的 padding 对称）。图卡那一支同一份宽。 */}
              <span style={{ display: 'flex', gap: GAP.label, alignItems: 'center', flex: 1, minWidth: 0 }}>
                <Input
                  size="small"
                  style={{ flex: 1, minWidth: 0 }}
                  value={r.template ?? ''}
                  placeholder={t('ai.report.design.numberFormat.templateHint', { defaultValue: '如 #,##0.00 元' })}
                  onChange={(e) => patchRule(i, { template: e.target.value || undefined })}
                />
                <Select
                  size="small"
                  style={{ width: 96, flex: 'none' }}
                  value={undefined}
                  placeholder={t('ai.report.design.numberFormat.presets', { defaultValue: '常用' })}
                  options={NUMBER_TEMPLATE_PRESETS.map((p) => ({ value: p, label: p }))}
                  onChange={(v) => patchRule(i, { template: String(v) })}
                />
              </span>
              {/* KPI 那一支的删除键落在这儿（它没有「列」那一行 ⇒ 头一行整行不渲染，见那条用例）；
                  **报表级不画它**（见 `scope`）：那一层只有一条「全篇缺省」，删它＝清空 ✗ */}
              {noCol && !reportLevel ? removeOf(i) : null}
            </RowWide>
          )}
          {/* 示例挪进两支里、落在**模板框下面**（用户口径 2026-10-17：「示例移到模板文本框下方」）：
              原来它夹在「非图卡」与「图卡」两支中间 ⇒ 图卡那条路渲染出来就跑到了框**上面** ✗。 */}
          {/* **示例另起一行**（2026-10-17 真机截图逮到的）：它原来塞在 `RowWide` **里面** ⇒ 那一格是
              **行**方向的 ⇒ 示例跑到了框**右面** ✗。规则那张卡是列方向 ⇒ 让它当 RowWide 的**兄弟**。 */}
          {chart ? null : exampleOf(r)}
          {chart ? (
            /* 图上也是**一颗模板框**（第 ② 期下半，用户口径 2026-10-17：数字格式只做模板）：
               前后缀与小数位都写在模板里，hover 那一行照它印（数值轴刻度仍是 ECharts 自己算的）。 */
            <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.label }}>
              <span style={{ display: 'flex', gap: GAP.label, alignItems: 'center', flex: 1, minWidth: 0 }}>
                <Input
                  size="small"
                  style={{ flex: 1, minWidth: 0 }}
                  value={r.template ?? ''}
                  placeholder={t('ai.report.design.numberFormat.templateHint', { defaultValue: '如 #,##0.00 元' })}
                  onChange={(e) => patchRule(i, { template: e.target.value || undefined })}
                />
                <Select
                  size="small"
                  style={{ width: 96, flex: 'none' }}
                  value={undefined}
                  placeholder={t('ai.report.design.numberFormat.presets', { defaultValue: '常用' })}
                  options={NUMBER_TEMPLATE_PRESETS.map((p) => ({ value: p, label: p }))}
                  onChange={(v) => patchRule(i, { template: String(v) })}
                />
              </span>
              {exampleOf(r)}
            </div>
          ) : (
            /* 🔴 **这里原本是「数值 / 百分比」那颗 `Segmented`**（三档时代的老控件）—— 2026-10-17
               选定 B（数字格式只做模板）之后它作废了：百分比现在写在模板里（`0.0%`），
               再摆一颗就是**两处口径**。删掉之后这一支只剩「图上那颗模板框」，非图卡走上面那支。 */
            null
          )}
        </div>
      ))}
      {reportLevel ? null : (
      <AddButton
        disabled={rules.length >= MAX_NUMBER_FORMATS || (!noCol && !colOptions.length)}
        onClick={() => {
          // 列名得先有（表格/图表必须带 `col`，写了列不存在 sidecar 报 UNKNOWN_COLUMN）；
          // 一列都还没有时这颗按钮是灰的。挑**还没被写过的**那一列，挑不到就只建一条「半成品」
          // （没有 col，界面上那格空着等人选）
          const col = noCol ? undefined : firstFree(colOptions, rules.map((x) => x.col)) || undefined
          setRules([...rules, col ? { col } : {}])
        }}
      >
        {t('ai.report.design.panel.addNumberFormat')}
      </AddButton>
      )}
    </div>
  )
}

/** 日期格式（`component.dateFormats`，A5）：把一列日期印成 `2026-09` / `2026年9月`。
 *
 *  **与 `NumberFormatFields` 同款而不是合并成一个「格式器」**：两个键各管一种列（那边是度量列、
 *  这边是日期列），能选的值域、互斥规则、失败码全不一样；合并之后每一处都要先问「这一条是哪一种」，
 *  而面板上这两节本来就是分开的两行。形状照抄是为了让读代码的人一眼认出来：同一种交互。
 *
 *  **只在非图表上出现**：图表的横轴标签由 ECharts 自己格式化，写上去必被 `DATE_FORMAT_ON_CHART`
 *  拒（与 `numberFormats` 在图上只认 `unit` 同一条）。不像数字格式那样「图表只给一半」，日期这里
 *  是**一格都给不出**，所以整节隐藏。
 *
 *  候选列只来自 `dateCols`（取数结果里 `dateLike` 的那些），**外加定义里已经配过的列名**——
 *  否则换一次维度、那次取数还没回来时，作者就没地方把旧条目删掉（与 `NumberFormatFields.colOptions`
 *  同一条）。 */
function DateFormatFields({
  comp,
  cols,
  onChange,
}: {
  comp: ReportComponent
  cols: string[]
  onChange: (patch: Partial<ReportComponent>) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const rules = dateFormatList(comp)
  // 删键而不是写 `undefined`（`JSON.stringify` 会把它落成 `null`，与「没有这个键」是两种形状）；
  // 一条都不剩时连 `dateFormats` 本身也不写（与 `numberFormats` 同一条）
  const setRules = (next: ReportDateFormat[]) => onChange({ dateFormats: next.length ? next : undefined })
  /** 改一条。KPI 上永远不留 `col`（它只有一个值，`report_schema` 明文要求不写；写了也照样生效，
   *  所以这不是错，只是面板不留脏东西——见 `patchRule` 那条的同款理由）。 */
  const patchRule = (i: number, patch: Partial<ReportDateFormat>) => setRules(rules.map((r, j) => {
    if (j !== i) return r
    const next = { ...r, ...patch }
    if (comp.type === 'kpi') delete next.col
    return next
  }))
  const colOptions = [...new Set([...cols, ...rules.map((r) => r.col).filter((c): c is string => !!c)])]
  /** 同 `NumberFormatFields.removeOf`：一条规则的删除键只做一份，两个落点共用。 */
  const removeOf = (i: number) => (
    <RemoveButton
      label={t('ai.report.design.panel.removeDateFormat', { defaultValue: zh ? '删除这条日期格式' : 'Remove this date format' })}
      onClick={() => setRules(rules.filter((_, j) => j !== i))}
    />
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.field }}>
      {rules.map((r, i) => (
        <div key={i} style={{ ...BOX, display: 'flex', flexDirection: 'column', gap: GAP.label }}>
          {/* 同 `NumberFormatFields`：KPI 上「哪一列」那颗不出现（只有一个值），整行只剩删除
              ⇒ 这一行不留，它跟档位那颗走（用户 2026-09-27 报的那一处） */}
          {comp.type === 'kpi' ? null : (
            <RowWide>
              <Select
                size="small"
                style={FILL}
                value={r.col}
                placeholder={t('ai.report.design.panel.column')}
                onChange={(v?: string) => patchRule(i, { col: v })}
                // 一列只能有一条日期格式：两条都生效的话结果看遍历顺序，各面遍历方式还不同
                // （sidecar 也明文拒：`FORMAT_COL_CONFLICT` 那一族）
                options={unusedValues(colOptions, rules.filter((_, j) => j !== i).map((x) => x.col), r.col)
                  .map((c) => ({ value: c, label: c }))}
              />
              {removeOf(i)}
            </RowWide>
          )}
          {/* 五档写在一个下拉里，**选项就是 `DATE_PATTERNS` 那个数组本身**（不是手抄的字符串）：
              它必须逐字等于 sidecar 的 `report_schema.DATE_PATTERNS`，手抄一份就总有一天会拼错，
              而拼错的表现是「存不进去」而不是「显示不对」。每档的标签是 i18n（`YYYY年M月` 这种
              写法本身是中文的，英文界面下要另给一个说法），`M月D日` 那两档在中文下带「月/日」二字，
              英文下退成 `M/D` 类的写法——**只有标签不同，存进去的 `pattern` 仍是那五个之一**。
              这一颗包在 `RowWide` 里只为 KPI 那颗删除有个行尾可落——单独一颗 `FILL` 在行里
              与它在列里占的宽度相同（表格/图表那两档的观感一字未动）。 */}
          <RowWide>
            <Select
              size="small"
              style={FILL}
              value={r.pattern}
              onChange={(v?: string) => patchRule(i, { pattern: v as DatePattern })}
              options={DATE_PATTERNS.map((p) => ({
                value: p,
                label: t(`ai.report.design.dateFormat.${p}`, { defaultValue: zh ? DATE_PATTERN_LABELS[p].zh : DATE_PATTERN_LABELS[p].en }),
              }))}
            />
            {comp.type === 'kpi' ? removeOf(i) : null}
          </RowWide>
        </div>
      ))}
      <AddButton
        disabled={rules.length >= MAX_NUMBER_FORMATS || (comp.type !== 'kpi' && !colOptions.length)}
        onClick={() => {
          // 挑还没被写过的那一列；挑不到就只建一条半成品（没有 col，界面上那格空着等人选）。
          // 缺省档取**最全的那一档**（`YYYY-MM-DD`，也是 `dateText` 的 default 分支）：新增一条
          // 格式却在屏幕上什么都没变，会让人以为这功能坏了——而「显示得跟原来一样」恰好是它。
          const col = comp.type === 'kpi' ? undefined : firstFree(colOptions, rules.map((x) => x.col)) || undefined
          setRules([...rules, { ...(col ? { col } : {}), pattern: DATE_PATTERNS[0] }])
        }}
      >
        {t('ai.report.design.panel.addDateFormat', { defaultValue: zh ? '加一条日期格式' : 'Add a date format' })}
      </AddButton>
    </div>
  )
}

/** 日期格式那五档在面板上印什么。**与 `dateText` 的实现无关**，两回事：那个决定值怎么变，
 *  这个只是让「`MM-DD` 到底长什么样」在选之前就看得见（所以中文档还标了「不含日 / 不含年」：
 *  五档里有两对是包含关系，光看 `2026-09` 与 `2026-09-24` 分不出哪一档才是作者要的）。
 *  语言包里缺哪一档就退到这份兜底（`defaultValue` 的常规姿态）。 */
const DATE_PATTERN_LABELS: Record<DatePattern, { zh: string; en: string }> = {
  'YYYY-MM-DD': { zh: '2026-09-24', en: '2026-09-24' },
  'YYYY-MM': { zh: '2026-09（不含日）', en: '2026-09' },
  'YYYY年M月': { zh: '2026年9月', en: 'Sep 2026' },
  'M月D日': { zh: '9月24日', en: 'Sep 24' },
  'MM-DD': { zh: '09-24（不含年）', en: '09-24' },
}

/** 排序候选 = 这份几何的**输出列**：维度 + 度量。列名对不上时校验器会报 UNKNOWN_COLUMN。
 *  对象的维度取它的 `column`——那正是 `query_dsl._dim_ref` 给它的别名（同一个查询里
 *  同一个列只出现一次，所以不需要 `as` 覆盖）。 */
function sortCandidates(q: DatasetQuerySpec | undefined, rows: MeasureRow[], fields?: ReportFields): string[] {
  const dims = (q?.dimensions ?? []).map((d) => (typeof d === 'string' ? d : d.column))
  const labels = rows.map(measureLabel)
  const semantic = (fields?.measures ?? []).map((m) => m.name)
  return [...new Set([...dims, ...labels, ...semantic])]
}

/** 这一行在查询结果里的**输出列名**（也是它在表头、排序候选、数字格式里被念到的名字）。
 *
 *  **不自己拼**：`measureColumns` 是 `query_dsl._default_alias` 的镜像、有一套夹具逐个对齐
 *  （`report-migrate.spec.ts`），这里再写一份就会漂——从前就是这样，无列的 count 在这边念
 *  `count`、引擎那边叫 `count(*)`，于是「按它排序」永远排不上（引擎按输出列名认）。 */
function measureLabel(r?: MeasureRow): string {
  if (!r) return ''
  return measureColumns({ measures: [measureOfRow(r)] })[0] ?? ''
}

/** 筛选值：`1` 该是数字而不是字符串（数值列的 `=` 拿字符串比会全不中），但 `"007"` 得原样留着。 */
function coerce(raw: string): FilterValue {
  const s = raw.trim()
  if (s && !Number.isNaN(Number(s)) && String(Number(s)) === s) return Number(s)
  return raw
}

/** 右栏的**窗口**那一节（选中一个窗口时整张面板就这一节，见 `ReportPropertyPanel` 顶上那段）。
 *
 *  只管**样子**：标题 / 标题栏行数 / 内边距 / 底色 / 边框。**没有位置与尺寸控件**——框的矩形是
 *  用鼠标在画布上拖的（拖动 = 搬，四角 = 改大小），面板再给一套数字输入就是第二个真源，
 *  两处还能对不上。要改大小就去拖那个角，那句话写在 `hint` 里。
 *
 *  「删窗口」不在这儿：那是**删除类**动作，与「删除组件」同一颗按钮、同一个位置（右栏底边那块，
 *  见 `ReportDesigner` 里那段注释）——同一件事两个入口，正是这一栏最该避免的。
 *
 *  「内边距」这一节必须说清**方向**：它让**内容区往内收**，子卡会被挤（与它取代的组框相反，
 *  那个 pad 是往外探的、压不进任何人）。不说的话，作者会以为拖大它能把框撑开。
 */
function PanelSection({
  comp,
  rect,
  cards,
  filters,
  onStyle,
  issues,
}: {
  comp: ReportComponent
  /** 现在的**外框**（栅格单位）。`标题栏行数` 那几个档位要按框高判可选。
   *  拖动中不传——那几档在拖动过程中闪来闪去反而更花眼，等落了手再算。 */
  rect?: ReportLayout
  cards: number
  /** 本报表的筛选器（`report.filters`）：标题栏那一栏的**候选**。与「对比卡那档同期」读的是
   *  同一份（`props.filters`），这里连 `label` 一起用——多选里显示的就是它。 */
  filters?: readonly ReportFilter[]
  onStyle?: (patch: Partial<ReportPanel>) => void
  /** 校验器打回给这个窗口的那几条（**已归并好的节点**）：窗口也走早返回，这一节是它
   *  唯一能长错误的地方。由 `ReportPropertyPanel` 造好了递进来，不在这里再算一遍
   *  ——同一份 `issueGroups`，两处各写一份就会漂。 */
  issues?: ReactNode
}) {
  const { t, i18n } = useTranslation()
  const zh = isZh(i18n.language)
  const set = onStyle ?? (() => undefined)
  const rows = panelHeaderRowsOf(comp)
  // 标题栏吃完内容区就什么都不剩（`report_schema` 那边也是一条错），所以「最多几行」是按**框高**算的：
  // 至少给内容区留 1 行。框本身最多 20 行，所以正常框这一档恒等于 3。
  const maxRows = rect ? Math.max(1, Math.min(PANEL_HEADER_ROWS_MAX, rect.h - 1)) : PANEL_HEADER_ROWS_MAX

  /** 标题栏上那几条（`panel.filters`）。**读的是定义本身，不是「解析得出」的那一份**：
   *  悬空的 id 必须留在这儿——作者得看得见它，而这张多选正是清掉它的唯一入口
   *  （设计器画布与产物都不画它，见 `ReportDesigner.panelHeadFiltersOf`）。 */
  const headIds = comp.panel?.filters ?? []
  const live = filters ?? []
  const liveIds = new Set(live.map((f) => f.id))
  const dangling = headIds.filter((id) => !liveIds.has(id))
  /** 到上限了（`MAX_PANEL_FILTERS`）：**还没选上的**那些置灰——这是「面板上拦」那一道，
   *  另一道是 sidecar 的 `PANEL_FILTER_TOO_MANY`（拦手写 / AI 写进来的）。
   *  **已选中的一律不置灰**：悬空那几条唯一的用处就是被摘掉，置灰等于让它永远清不掉。 */
  const atCap = headIds.length >= MAX_PANEL_FILTERS
  const filterOptions = [
    ...live.map((f) => ({ value: f.id, label: f.label })),
    ...dangling.map((id) => ({ value: id, label: `${id}${zh ? '（已删除）' : ' (deleted)'}` })),
  ].map((o) => ({ ...o, disabled: atCap && !headIds.includes(o.value) }))

  return (
    <>
      {issues}
      <Block
        label={t('ai.report.design.panels.block')}
        hint={t('ai.report.design.panels.hint')}
        action={<span style={TEXT.hint}>{t('ai.report.design.panels.cards', { n: cards })}</span>}
      >
        <Field label={t('ai.report.design.panels.title')}>
        <Input
          size="small"
          style={WIDE}
          value={comp.panel?.title ?? ''}
          placeholder={t('ai.report.design.panels.titlePlaceholder')}
          // 空串写成 `undefined`：`setPanelStyle` 按「值等于缺省就删掉这个键」收口，而标题的缺省
          // 是**没有这个键**（不是空串）——不留神就把一只空标签写进了定义里。
          onChange={(e) => set({ title: e.target.value || undefined })}
        />
      </Field>
      {/* 标题栏占几条**整行**（栅格行，不是像素）。整数行是刻意的：子卡的行坐标因此永远是整数，
          那几个像素面才不用为半行做舍入。 */}
      <Field label={t('ai.report.design.panels.headerRows')} hint={t('ai.report.design.panels.headerRowsHint')}>
        <InputNumber
          size="small"
          style={WIDE}
          min={1}
          max={maxRows}
          value={rows}
          onChange={(v) => set({ headerRows: v ?? undefined })}
        />
      </Field>
      {/* 标题栏上摆哪几条筛选器（`panel.filters`，2026-09-25，`docs/REPORT-FILTER-SCOPE-PLAN.md` §4.4）。
          它定的是**两件事**：画在这个窗口的标题栏上，且**只作用于这个窗口**（含子树）——
          所以 ⓘ 里那半句得说清「这不是多了一个全局面板」，以及那条静态判不了的代价
          （范围里没有卡认得出这个字段时，拨它什么都不变）。
          **上限 3 条**在 `MAX_PANEL_FILTERS`（与「筛选器格子一行摆得下几个」同一个取舍），
          到了就把还没选上的置灰——作者当场看得见，而不是画出来点不着。 */}
      <Field label={t('ai.report.design.panels.headFilters')} hint={t('ai.report.design.panels.headFiltersHint')}>
        {filterOptions.length ? (
          <Select
            size="small"
            mode="multiple"
            style={WIDE}
            // 按**名字**搜（默认是按 `value`＝筛选器 id，那串东西作者没见过）
            optionFilterProp="label"
            value={headIds}
            placeholder={t('ai.report.design.panels.headFiltersPlaceholder')}
            // 空数组写成 `undefined`：与标题那条同一条规矩（缺省是**没有这个键**）
            onChange={(ids: string[]) => set({ filters: ids.length ? ids : undefined })}
            options={filterOptions}
          />
        ) : (
          // 一条候选都没有（这份报表还没有筛选器）：给一句实话，别给一只空下拉
          <span style={TEXT.hint}>{t('ai.report.design.panels.headFiltersNone')}</span>
        )}
      </Field>
      {/* **内边距 / 边框是同一颗开关**（2026-09-26 用户：「打开内边距，窗口四周要有实线边框，
          关闭内边距删除四周的边框；删除边框和底色这两项」）。
          从前三颗（底色 / 边框 / 内边距）里，作者实际上只会整体地选「有框」或「没框」——
          分开给的三颗既答不出「我到底要不要框」，也留下了「有边距但没框」这种半吊子组合。
          现在一开一关就是那两套样子：

          - **开**：`pad = PANEL_PAD_DEFAULT`（12，全仓那一圈间隔都是它）+ **四周实线框**
            （把 `border` 那侧的 `false` 删掉 ⇒ 回到缺省＝有框）；
          - **关**：`pad = 0`（子卡贴着框的内壁）+ **没有框**（写 `border: false`）。

          存量定义里手写过 24 这类不在两档上的数时这一颗按「有」显示，拨一下归到 12。
          **方向那一句在 ⓘ 里**（`padHint`）：`pad` 让**内容区往内收**、子卡被挤，与它取代的
          组框正好相反。 */}
      <SwitchRow
        label={t('ai.report.design.panels.pad')}
        hint={t('ai.report.design.panels.padHint')}
        checked={panelPadOf(comp) > 0}
        onChange={(on) => set({ pad: on ? PANEL_PAD_DEFAULT : 0, border: on ? undefined : false })}
      />
      </Block>
    </>
  )
}
