/** 报表渲染的共用件（设计稿 §11）：只读预览的 `ReportCanvas` 退役后，这个文件剩下的都是
 *  **设计器与产物共用**的那几样 —— `Cell`（按类型分发 kpi/table/compare/chart/text/filter）、
 *  `ReportGrid`（12 列栅格几何）、`ReportCard`（卡片外壳）、`CARD_RADIUS`、`CompState`。
 *
 *  report.json 里只有**定义**（每个组件的 data.query），没有数字——数字由 DuckDB 算（§14），
 *  取数结果由调用方（设计器 / 导出链）算好经 `state` 传进来。
 *
 *  chart 只声明图型：类目轴取 dimensions[0]、每个 measure 一条系列（见 ReportComponent 注释）。
 *
 *  导出（Excel / HTML 快照 / 长图）不在这里——报表产物会落进项目目录树，入口挂在产物文件
 *  自己身上（树右键菜单 + 预览工具条），见 lib/report-actions.ts。
 */
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Empty, Spin, Typography } from 'antd'
import { DEFAULT_LANG } from '@gongweidazi/shared'
import { EChart } from './EChart'
import { GAP_PX, MAX_COL_W, MIN_COL_W, ROW_PX, TABLE_HEAD_H, cellHeight, chartOption, splitColumns, type CellValues, type TableRenderRow } from '../lib/report-chart'
import type { ReportTheme } from '../lib/report-theme'
import { BAR_ALPHA, ICON_BOX, ICON_GAP, ICON_PATHS, ICON_W, accentOf, cellText, iconColor, kpiStyle, rgbaOf, shadowColorOf, tableStyles, type FormatIcon } from '../lib/report-format'
import { HEAD_GAP, HEAD_SUB_GAP, HEAD_SUB_H, HEAD_TITLE_H, KPI_BADGE_LIFT, KPI_BAR, KPI_GAP, KPI_TIERS, SPARK, applyFrozenOffsets, fillColWidths, headPxOf, headSpecOf, kpiLabelOf, kpiSpecOf, pageSizeOf, pivotValues, sparkAreaD, sparkDot, sparkPathD, sparkPoints, tableRenderRows, visibleTableValues } from '../lib/report-cell'
import {
  COMPARE_TITLE,
  compareBoxOf,
  compareCellText,
  compareModel,
  compareOf,
  compareStyleOf,
  compareTint,
  compareToneAt,
  kpiBadge,
  kpiProgress,
  kpiShare,
  type CompareBarRect,
  type CompareBarRole,
  type CompareCol,
  type CompareLabels,
  type CompareRow,
} from '../lib/report-compare'
import { assertExhaustive, cardLookOf, hasCardShell } from '../lib/report-component-types'
import { imageAltOf, imageFitOf, imageSrcOf } from '../lib/report-picture'
import { TEXT_TIERS, alignOf, isBareText, renderTextVars, textInnerHtml, textRichOf, tierOf, valignOf, type ReportTextVars } from '../lib/report-text'
import { TIGHT_FILTER_PAD, isTightFilter } from '../lib/report-design'
import { reportFilterLabels } from '../i18n'
// 新版式件 / 数据展示件 / 组合卡（2026-10-13）的**判据**住在 `report-extra.ts`，
// 与 HTML 产物、PNG 长图共用同一份——这一面只把它翻成 React 元素。
import { chartTableResult, chartTableSpecOf, dividerSpecOf, headingSpecOf, metricGroupSpecOf, progressSpecOf, rankSpecOf } from '../lib/report-extra'
import type { ReportAlign, ReportCardStyle, ReportComponent, ReportLayout } from '../lib/office-client'

/** 设计器左栏/画布那一格的状态。`result` 用 `CellValues`（多一个可选的 `totals`）：
 *  合计行是**跟着取数结果一起来的一行**，不另开一个字段——两个字段迟早会出现「换了数据没换合计」。 */
export type CompState = { loading: boolean; result?: CellValues; error?: string }

/** KPI：取 measures[0] 首行的值，标签**算**出来（作者填了标题就用标题，见 `kpiLabelOf`）。
 *
 *  **版面不许在这一面自己算**（`§22.9` S1–S3）：字号按档位查 `KPI_TIERS`、徽标抬高查
 *  `KPI_BADGE_LIFT`、达成率那行的条高与缝查 `KPI_BAR`——与快照的 `.kpi-*` CSS、长图的
 *  `kpiCell`、PPTX 的 `_add_kpi` 读的是同一批常量。各写一份的下场是「导出里比屏幕上大一号」，
 *  那种差没人会去查代码。
 *
 *  字色显式取自主题而非 `Typography.Text type="secondary"` —— 后者的灰是 antd 的，
 *  屏幕上的标签灰就会与导出（快照 CSS / PNG 画布）里的主题灰对不上。 */
function KpiCell({ comp, result, theme }: { comp: ReportComponent; result?: CellValues; theme: ReportTheme }) {
  const c = theme.page
  const { measures, rows } = splitColumns(result)
  const mi = measures[0]
  const value = mi == null ? '' : (rows[0]?.[mi] ?? '')
  const st = kpiStyle(comp, result, theme)
  const spec = kpiSpecOf(comp)
  const tier = KPI_TIERS[spec.tier]
  // 徽标相对数值基线抬起来的那几像素（按档位查表）：数值越大，13px 上下的小字挂在同一条基线上
  // 越显得往下坠，所以要抬得更多。各面各写一个数必然漂。
  const lift = KPI_BADGE_LIFT[spec.tier]
  // 标签与 `report-cell.kpiHtml` 那一份**同源**（`kpiLabelOf`：作者填了标题就用标题，否则是第一个
  // 维度的取值、没维度时才退回度量名；零点的时间不印）——两处各写一份的话，屏幕上的卡与导出里的
  // 卡会在同一个日期上印出两种字。
  const label = kpiLabelOf(comp, result)
  // 涨跌徽标（T8）：与快照 / 长图 / PPTX 同一份模型（`kpiBadge`），颜色取主题那一档。
  // **不上色的档不画色**：持平与没数都不该有颜色（见 `KpiBadge.tone`）。
  const badge = kpiBadge(comp, result)
  // 对照说明（G2）：`baseline.label`（作者填的「较上月」）落在徽标**左侧**，**只跟着徽标一起出**
  // ——与产物那边同一条（没有徽标时那句话孤零零挂着，读者会以为这是个没填完的槽位）。
  const vs = badge ? compareOf(comp).baseLabel : undefined
  // 达成率（G3）：口径全在 `kpiProgress` 里，四个渲染面都读它、各面不重算；`null` = 整行不画。
  const rate = spec.progress ? kpiProgress(comp, result, reportFilterLabels().compare) : null
  // 占比（G4）：口径全在 `kpiShare` 里（四个面都读它），`null` = 整行不画（没有分组维度、
  // 那一格没数、或者这条额外取数没回数）。与达成率那条不同，它**只有一句读数、没有尺子**
  // ——所以跟着 `align` 走，颜色走辅助色（它没有好坏之分，不该染上涨跌那两色）。
  const share = spec.share ? kpiShare(result, reportFilterLabels().compare) : null
  // 迷你趋势（T9）：外壳高度、上下留白、那几条 `d` 全与另外三个面**同一份实现**。这里只把归一化
  // 坐标交给 `viewBox`，不自己算像素——宽度是流动的（12 列栅格里一格多宽由窗口定），算不出确定值。
  // 横轴由 `preserveAspectRatio="none"` 拉满、竖轴 1:1，所以描边必须 `nonScalingStroke`：
  // 不写的话横向拉伸会把竖线摊粗（产物那一面同一个写法）。
  const spark = result?.spark
  const pts = spark && spark.values.length ? sparkPoints(spark.values) : null
  const sparkD = pts ? sparkPathD(pts) : ''
  // G5：折线下面一层面积 + 末点一枚圆点，两层与折线共用同一份归一化点，所以永远贴着。
  const areaD = pts ? sparkAreaD(pts) : ''
  const dot = pts ? sparkDot(pts) : null
  const q = (x: number) => Math.round(x * 1000) / 1000
  // 挤不下就省略号（D3）：三行都是 `nowrap + hidden + ellipsis`，**不自动缩字号**——
  // 同一张卡上标签忽然比数值还大，比少看两位数字更难解释。
  //
  // **有尾巴（徽标 /「较上月」）时只有数值允许截**（`§22.9` D3 + G2，与产物那条 `.kpi-value.has-tail`
  // 同一个口径）：数值一长就把这两枚顶出卡片，等于把作者配对照的理由删掉——长图那一面只给数值
  // 那一段 `shrink`、PPTX 的 `fitText` 也先把尾巴那段的宽留出来，只有画布与产物两面会丢。
  // 所以有尾巴时这一行改成 flex 行、数值单独包一层收缩。**没有尾巴时一个样式都不多写**，
  // 存量卡在这一面逐像素不变。
  const clip: CSSProperties = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
  const tail = !!badge
  const tailStyle: CSSProperties = { fontSize: tier.label, position: 'relative', top: -lift }
  const labelEl = spec.arrange === 'valueOnly' ? null : (
    <div style={{ fontSize: tier.label, color: c.muted, ...clip }}>{label}</div>
  )
  const valueEl = (
    <div style={{
      fontSize: tier.value, lineHeight: 1.2, fontWeight: 600, color: st?.color ?? c.text,
      ...(tail
        ? {
          display: 'flex', alignItems: 'baseline', gap: 8,
          // **`nowrap` 得由这一行给**：产物那一面 `.kpi-value` 一直挂着 `white-space: nowrap`，
          // 尾巴那两枚是从它**继承**的；这一面改成 flex 行以后不再走 `clip`，不补这一句，
          // 「较上月」会竖着折成三行、徽标折成两行（真机上量的，见 `k5-canvas-tail.mjs`）。
          whiteSpace: 'nowrap',
          justifyContent: spec.align === 'center' ? 'center' : spec.align === 'right' ? 'flex-end' : 'flex-start',
        }
        : clip),
    }}>
      {tail ? <span style={{ ...clip, minWidth: 0 }}>{cellText(value, comp)}</span> : cellText(value, comp)}
      {vs ? (
        <span style={{ ...tailStyle, color: c.muted }}>{vs}</span>
      ) : null}
      {badge ? (
        <span style={{
          ...tailStyle, fontWeight: 600,
          color: badge.tone ? theme.tone[badge.tone] : undefined,
        }}>{badge.text}</span>
      ) : null}
    </div>
  )
  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      justifyContent: spec.valign === 'top' ? 'flex-start' : spec.valign === 'bottom' ? 'flex-end' : 'center',
      textAlign: spec.align,
      height: '100%',
      gap: KPI_GAP,
    }}>
      {/* 标签与数值同排（S3 的 `inline`）：两枚各占一端，由这一行的 `justifyContent` 摆 */}
      {spec.arrange === 'inline' ? (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          justifyContent: spec.align === 'center' ? 'center' : spec.align === 'right' ? 'flex-end' : 'flex-start',
        }}>
          {labelEl}
          {valueEl}
        </div>
      ) : (
        <>
          {labelEl}
          {valueEl}
        </>
      )}
      {/* 达成率那一行**不跟 `align` 走**：尺子铺满整卡宽，读数永远从左边起——半宽的尺子读不出
          「80% 有多长」。条长夹在 0..1（读数不夹，见 `KpiRate.ratio`），底槽是辅助色的一层淡版。 */}
      {rate ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: KPI_BAR.gap, fontSize: tier.label }}>
          <span style={{ fontWeight: 600, whiteSpace: 'nowrap', color: theme.tone[rate.tone] }}>{rate.text}</span>
          <span style={{
            flex: '1 1 auto', minWidth: 0, height: KPI_BAR.h, borderRadius: KPI_BAR.h / 2,
            overflow: 'hidden', background: rgbaOf(c.muted, 0.18),
          }}>
            <i style={{
              display: 'block', height: '100%', borderRadius: KPI_BAR.h / 2,
              width: `${Math.round(Math.min(1, Math.max(0, rate.ratio)) * 1000) / 10}%`,
              background: theme.tone[rate.tone],
            }} />
          </span>
        </div>
      ) : null}
      {/* 占比那一行（G4）：一行读数、没有尺子，所以跟着 `align` 走（与标签同一条 read）。
          颜色走辅助色——它说的是「这个数占多大一份」，与上面那条有向好坏的达成率不同。 */}
      {share ? (
        <div style={{ fontSize: tier.label, color: c.muted, ...clip }}>{share.text}</div>
      ) : null}
      {sparkD ? (
        <div style={{ marginTop: SPARK.gap - KPI_GAP, height: SPARK.h }}>
          <svg viewBox={`0 0 ${SPARK.w} ${SPARK.h}`} preserveAspectRatio="none" aria-hidden="true"
            style={{ display: 'block', width: '100%', height: '100%' }}>
            {areaD ? <path d={areaD} fill={c.muted} fillOpacity={SPARK.alpha} stroke="none" /> : null}
            <path d={sparkD} fill="none" stroke={c.muted} strokeWidth={2} vectorEffect="non-scaling-stroke"
              strokeLinecap="round" strokeLinejoin="round" />
            {/* 末点那枚圆点：`viewBox` 被横向拉伸（`preserveAspectRatio="none"`），一枚 circle
                会被拉成椭圆——所以画的是**一段零长度的路径**，靠 `strokeLinecap="round"` 收成圆。
                零长度子路径在 SVG 规范里是要按 round 端帽画出来的，不是「什么都不画」。 */}
            {dot ? (
              <path d={`M${q(dot[0] * SPARK.w)},${q(dot[1] * SPARK.h)} l0,0`} fill="none" stroke={c.muted}
                strokeWidth={SPARK.dot * 2} vectorEffect="non-scaling-stroke" strokeLinecap="round" />
            ) : null}
          </svg>
        </div>
      ) : null}
    </div>
  )
}

/** 数值列的排序键：**与产物那份手写的 number 排序器同一条语义**（剥掉千分位/货币/单位再取数，
 *  取不出来当 0）。两处各写一份是没办法的事（那边是 DOM 排序器的回调、这边是数组比较器），
 *  但语义必须同一套——不然同一列在画布里与产物里排出来的次序不一样。 */
function numText(s: string): number {
  const n = Number.parseFloat(s.replace(/[^\-0-9.]/g, ''))
  return Number.isNaN(n) ? 0 : n
}

/** 维度列的排序键：同样是产物那一条（去空白 + 转小写后按字典序比）。**故意不做自然数序**：
 *  产物那边用的就是这一条，两面排出来得是同一个次序；要改就两处一起改。 */
function compareText(a: string, b: string): number {
  const x = a.trim().toLowerCase()
  const y = b.trim().toLowerCase()
  return x === y ? 0 : x < y ? -1 : 1
}

/** 表头右端那枚排序标记。**字形与尺寸照产物那份 CSS 量**——缺省是一枚灰的双向箭头（常驻，
 *  读者一眼知道这一列能点），排过之后换成主题主色的实心三角（比细箭头重得多，小字号下也看得清）。
 *  同一张表在两处长得不一样，「所见即所得」就是假的。
 *
 *  **始终跟在标题文本后边，是行内盒子**（2026-09-26 用户第二轮：「图标要始终跟在标题文本后边」）：
 *  那 14.4px（一个全角字形的推进 + 4px 间距）算在标题这一行里——「标题有多宽」＝字 + 箭头，
 *  列宽得按这个整体给。所以「列标题被截掉」修的是**量宽那一头**（`fillColWidths`：整列量出来
 *  之后向上取整，钉过宽的列也至少放得下自己的标题），不是把这枚图标挪出行内流。
 *
 *  **根子是列宽被量窄了**（用户第一轮报的「表格列标题栏有时候默认会展示不全」）：从前的
 *  `fillColWidths` 把量到的列宽 `Math.round` 了一下，86.41 落到 86，表头那行盒就超出内容盒
 *  0.4px。产物那一面有 `text-overflow: ellipsis`，整条标题变成「客户地区…」；这一面没有省略号，
 *  症状是标题**压到隔壁列的字上**——同一件事的两个样子。第一轮曾把它改成绝对定位（贴单元格
 *  右边缘）来绕开，代价是图标不再跟在标题后边；两件事都要，于是退回行内、去修量宽。 */
function SortMark({ state, color }: { state: 'none' | 'asc' | 'desc'; color: string }) {
  const active = state !== 'none'
  return (
    <span
      aria-hidden
      style={{
        marginLeft: 4,
        fontSize: active ? '.7em' : '.8em',
        color: active ? color : undefined,
        opacity: active ? 1 : 0.35,
        ...(active ? { verticalAlign: '1px' } : {}),
      }}
    >
      {state === 'none' ? '⇅' : state === 'asc' ? '▲' : '▼'}
    </span>
  )
}

/** 明细表：**与产物同一套分页**——每页 `TABLE_PAGE_SIZE` 行，底下一支分页条（条数就写在它上面）。
 *  条件格式的样式按**整列**算（`tableStyles` 读的是完整 result），这里只按行号取用——
 *  分页切掉的只是画出来的行，不是色阶的定义域，否则屏幕上这 50 行的色与快照里对不上。
 *
 *  行序（分组、小计插在哪儿）与格子里的文本全交给 `tableRenderRows`——**四个面共用那一份**，
 *  这里只负责包标记。合计行走 `<tfoot>`（与快照同一个家），小计行留在 `<tbody>` 里（它**是**
 *  数据的一部分，只是排法特殊）。两者都不吃条件格式的色——**它们是「这一列的总数」，不是第 51
 *  行数据**。
 *
 *  **2026-09-26 起不再截断、也不再按整组截**（用户：「设计状态的表格标题栏上方内容该删除」+
 *  「底部分页中还要显示当前多少条/共多少条」）：从前画布是「只画前 50 行 + 表**上方**一行
 *  『仅显示前 50 行（共 100 行）』」，那句删了，行数挪到**底下的分页条**上。`groupCut` 那层
 *  「别从组中间切」也一并撤了：产物那边的 `paginate` 就是按行号切的，画布再自己让一让，
 *  同一张表在两边会翻出不同的页——**同一个东西一个口径**。 */
function TableCell({
  comp,
  result,
  theme,
  onColResize,
}: {
  comp: ReportComponent
  result?: CellValues
  theme: ReportTheme
  /** 作者拖列宽的回调。**只有设计器画布传它**——产物里读者拖的是 runtime 里另一套（只在本
   *  会话有效，绝不写回定义）。传了才长手柄；没传（只读面）连 `<colgroup>` 都不为它出。 */
  onColResize?: (name: string, w: number) => void
}) {
  const { t } = useTranslation()
  const c = theme.page
  // **列显隐先摘**（`visibleTableValues`）：下面三个按下标对齐的消费者（`tableRenderRows` /
  // `tableStyles` / 表头）拿的必须是同一份 `values`，各摘一次会让色阶与列宽整片错开。
  // 透视紧接着折一次（`pivotValues`）——它改的是列清单本身，所以更要排在它们之前。
  const { values, groups } = pivotValues(comp, visibleTableValues(comp, result), t('ai.report.totals'))
  const cols = values?.columns ?? []
  const rows = values?.rows ?? []
  const spec = comp.table
  /** 行轴那几列的下标（没有透视时就是全部）。冻结列与表头第一行都只认它 */
  const rowDims = groups ? cols.filter((c2) => c2.role === 'dimension').length : cols.length
  const frozen = Math.max(0, Math.min(Math.trunc(spec?.frozen ?? 0) || 0, rowDims))
  // 右边那 m 列（`table.frozenRight`）：与产物那一面同一条式子（上限 `rowDims − frozen`）
  const frozenRight = Math.max(0, Math.min(Math.trunc(spec?.frozenRight ?? 0) || 0, rowDims - frozen))
  const [q, setQ] = useState('')
  /** 停在第几页。**只在画布上存在**——产物那一份页码记在卡片格上（`__spPage`），跨重画活下来；
   *  这里是 React 状态，换筛选/改显隐会重挂这一格，页码自然回到 1（与产物那条口径一致：
   *  行集整个换了，第 3 页早已不是读者看着的那几行）。 */
  const [page, setPage] = useState(1)
  /** 现在按哪一列排、朝哪边（`null` = 没排过）。**按列名记、不按下标**：换筛选、改列显隐都会
   *  让列清单动，下标记的是「第几个」而不是「哪一列」——那一格的名字换了，排的还是旧列。
   *  与产物同一套语义：点同一列换方向，点另一列从升序起（Tablesort 也是这个次序）。 */
  const [sort, setSort] = useState<{ name: string; dir: 1 | -1 } | null>(null)
  /** 悬停在哪一列的分隔缝上（只影响那条缝染不染色，见下面 `<i>` 的注释） */
  const [gripHi, setGripHi] = useState(-1)
  const box = useRef<HTMLTableElement>(null)
  // 冻结列的粘性偏移**量了再写**——「前几列加起来多宽」CSS 算不出来（列宽是 auto 布局按内容比
  // 分的）。算法与产物 runtime 共用一处（`applyFrozenOffsets`），这里只负责在**每次重画之后**
  // 调一次：换筛选、改显隐、拖列宽都会改列宽，少了这一步冻住的列就会叠在一起。
  // 故意不给依赖数组：它幂等、而且恰恰是「每次渲染后都要重算」。
  useEffect(() => {
    if (!box.current) return
    // **先补全 colgroup，再量冻列偏移**（2026-09-26）：作者只量了一部分列时，固定布局下没量过的
    // 那几列只能平分剩余宽度、内容被压扁，而表宽恒等于卡片宽 ⇒ 横向滚动条永远不出现。补全之后
    // 表宽等于各列内容需要的宽度之和，装不下就交给外面那层横滑——同一条也在产物里做
    // （`report-export` 的 `initExtras`，内联的是同一个函数）。顺序反了量到的偏移是「压扁之后」
    // 的列宽，冻住的那几列会对不齐。
    // **列宽里含表头整行**（标题 + 那枚排序标记，见 `SortMark` 那段）：量出来的小数只往上取整，
    // 钉住的列也至少放得下自己的标题——用户报的「列标题展示不全」就是缺了这一步。
    fillColWidths(box.current)
    applyFrozenOffsets(box.current, frozen, frozenRight)
  })
  const entries = tableRenderRows(values, comp, t('ai.report.subtotal'), t('ai.report.totals'))
  // 合计行**不参与分页**（它挂在 `<tfoot>` 上，永远在最底下），所以先摘出来再切正文
  const footer = rows.length ? entries.find((e) => e.kind === 'totals') : undefined
  const full = entries.filter((e) => e.kind !== 'totals')
  // 表内搜索：**先筛行再分页**（与产物 runtime 同一条口径）。
  // 逐格文本比对、不分词：小计行首格写着「小计：华东」，所以搜「华东」时它与它那几行一起留下，
  // 这是想要的（把组留下却把它的合计藏起来，读者会以为那一组没有合计）。
  const needle = q.trim().toLowerCase()
  const hit = needle ? full.filter((e) => e.cells.some((s) => s.toLowerCase().includes(needle))) : full
  /** 这张表能不能点着排。**与产物同一条判据**（那边是 `data-sortable` 挂不挂）：有合计行
   *  （汇总模式）与透视表都不排。汇总模式是因为小计行混在正文里——排序脚本会把它当数据一起排，
   *  组被拆散、小计跑到别的组底下；透视表是因为表头有两行、还带 `rowspan`/`colspan`，
   *  按表头认列会认错（两边各自的取舍在 `report-cell.tableHtml` 那段注释里）。 */
  const sortable = !entries.some((e) => e.kind === 'subtotal') && !groups
  const sortAt = sort ? cols.findIndex((c2) => c2.name === sort.name) : -1
  /** 排完序的行。比较器**按列的角色选**（与产物 `data-sort-method` 那条口径同源）：度量列比值
   *  （显示的是 `toLocaleString`，按字符串比会得到「1,000 < 900」），维度列比字。
   *  **条件格式的色不跟着动**：色是按每行自己的 `index` 取的（见 `barOf`），排序只是换顺序。 */
  const ordered =
    sortAt < 0
      ? hit
      : [...hit].sort((a, b) => {
          const measure = cols[sortAt].role === 'measure'
          const av = a.cells[sortAt] ?? ''
          const bv = b.cells[sortAt] ?? ''
          const r = measure ? numText(av) - numText(bv) : compareText(av, bv)
          return r * sort!.dir
        })
  /** 分页。页数与页码都按**筛完之后**的行数算（与产物 `paginate` 同一个式子）；`cur` 夹在有效
   *  区间里，于是「搜索把行筛少了、页码还停在第 6 页」这种状态不会渲染出一张空表。
   *  每页几行**作者可以按表改**（`table.pageSize`）——式子与产物共用 `pageSizeOf` 那一处。 */
  const per = pageSizeOf(spec)
  const pages = Math.max(1, Math.ceil(hit.length / per))
  const cur = Math.min(Math.max(page, 1), pages)
  const body = ordered.slice((cur - 1) * per, cur * per)
  /** 有列、一行不剩（筛选器把这张表筛空了）时要补的那一行说明。
   *
   *  **与产物那一面是同一件事**：`report-cell.tableHtml` 在 `rows` 为空时印一行
   *  `colspan` 的格。从前画布这一面没有它，只剩一行表头——作者拨筛选拨到空，看到的是
   *  一张「像是坏了」的空壳，而同一份定义导出成产物却有一句话。
   *
   *  用的是 `noMatch` 而不是 `empty`：**设计器里筛选是能拨回来的**（本文件的 `filterState`
   *  是这一格的直接上游），所以要说清「这是你拨出来的」而不是「这张卡片没有数」。
   *  长图 / PPTX / PDF 那三个静态面没有筛选栏可拨回，用的是 `empty`——两条口径的分界
   *  在 `report-export` 的 `reportBodyParts` 那段注释里。
   *
   *  `cols.length > 0` 那一半不能省：没有列是**另一个状态**（这张卡没数据源 / 查不出来），
   *  那时连表头都没有，与 `tableHtml` 开头那条 `if (!cols.length)` 同一个判断。
   *
   *  判据取 `full.length`（**没被搜索筛过的行数**）而不是 `body.length`：搜索把行筛光时
   *  `body` 也空，但那是「当前显示被过滤」、不是「数据本身没有」——那种情况由上面那句
   *  「没有匹配的行」去说。两者同时成立时（数据本来就没有 + 读者还打了搜索词）以零行为准：
   *  表都空了，说「没有匹配的行」是把责任推给读者的搜索词，而真相是这张表本来就没行。 */
  const noMatchRow = cols.length > 0 && full.length === 0
  /** 分页条出不出：与产物同一条判据——**按没筛过的行数**（`full.length`）。按 `hit.length` 判的话，
   *  读者一搜索那支条就整条消失，连「共几条」都跟着没了，而那个数正是搜索时最想看的。 */
  const paged = full.length > per
  const rowsTotalTpl = t('ai.report.rowsTotal', { defaultValue: '共 {n} 条' })
  /** 「每页几行」（2026-09-26 用户：「表格底部要显示每页多少条」）。与上面那句同一条通道
   *  （`{n}` 单花括号、自己 replace）；**不必跟着翻页变**——每页几行是这条分页条的成因。 */
  const pageSizeTpl = t('ai.report.pageSize', { defaultValue: '每页 {n} 条' })
  /** 点一下表头：同一列换方向，另一列从升序起（与产物那个排序脚本同一个次序）。**回第 1 页**——
   *  排完序第 3 页已经不是读者看着的那几行了（产物那边也是 `afterSort` 里 `paginate(table, 1)`）。 */
  const toggleSort = (name: string) => {
    setSort((cur) => (cur && cur.name === name ? { name, dir: cur.dir === 1 ? -1 : 1 } : { name, dir: 1 }))
    setPage(1)
  }
  /** 可排序表头那一层的属性（只有 `sortable` 的表挂得上）。**`aria-sort` 与产物同一处口径**：
   *  排过的那一列写 ascending/descending、其余不写——产物那边这两个值由排序脚本写在 DOM 上，
   *  这里由 React 写在 props 上，两边于是长得一样，判据也能用同一句话读。
   *  键盘也认（Enter / 空格），与产物那颗 `tabIndex=0` 的表头同一条。 */
  const sortProps = (name: string) =>
    sortable
      ? {
          tabIndex: 0,
          'aria-sort': (sort?.name === name ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined) as
            | 'ascending'
            | 'descending'
            | undefined,
          onClick: (e: ReactMouseEvent<HTMLTableCellElement>) => {
            // 拖列宽那只手柄长在这一格里：松手后浏览器还会补一个 click，不拦住就是「拖完列宽顺手排了个序」
            if ((e.target as HTMLElement).closest('[role="separator"]')) return
            toggleSort(name)
          },
          onKeyDown: (e: ReactKeyboardEvent<HTMLTableCellElement>) => {
            if (e.key !== 'Enter' && e.key !== ' ') return
            e.preventDefault()
            toggleSort(name)
          },
        }
      : {}
  const styles = tableStyles(comp, values, theme)
  // 冻结列的壳：`position: sticky` + 层级；**偏移不写在这里**（由上面那个 effect 量了再写）。
  // 需要不透明底色——否则滚动时正文会从这一列底下透出来（表头那档本来就有底色）。
  const fzStyle = (j: number, bg: string): CSSProperties | undefined =>
    j < frozen || j >= cols.length - frozenRight ? { position: 'sticky', zIndex: 2, background: bg } : undefined
  const footStyle = (j: number): CSSProperties => ({
    textAlign: cols[j].role === 'measure' ? 'right' : 'left',
    padding: '5px 10px',
    borderTop: `2px solid ${c.cardBorder}`,
    fontWeight: 600,
    whiteSpace: 'nowrap',
    background: c.cardBg,
    ...fzStyle(j, c.cardBg),
  })
  // 数据格：条件格式的色按**原行下标**取（色阶的定义域是整列，截断与筛行都不该改某一格的颜色）。
  // 冻结列那层不透明底色**只在这一格没有条件格式底色时才铺**：色阶就是这一格要说的事，
  // 盖掉它等于把最该看见的一列变成一片卡片底色。
  //
  // **数据条与图标集（C2）**：条与图标都由这一格的样式决定，两样都没有时下面渲染出来的
  // 就是一个纯文本节点——与加它们之前**逐元素相同**（`report-cell` 那一面同样是「没有就
  // 一个字节都不多」）。两面的落笔各写一遍是没办法的事（一个是字符串、一个是 React 元素），
  // 但**几何与颜色只有一个来源**：条长来自 `tableStyles`，图标路径与颜色来自
  // `ICON_PATHS`/`iconColor`，条色来自同一处算好的 `barColor`。
  const barOf = (e: TableRenderRow, j: number) => {
    const st = styles[j]?.[e.index ?? -1]
    return st?.bar !== undefined && st.barColor ? { t: st.bar, c: st.barColor } : undefined
  }
  /** 图标那一段内联 SVG。**与 HTML 面同一串 `d`、同一个盒子、同一对宽高**——
   *  两面各写一个形状才是漂移的真来源（见 report-cell 的 `iconSvg`）。 */
  const iconEl = (icon: FormatIcon) => (
    <svg width={ICON_W} height={ICON_W} viewBox={`0 0 ${ICON_BOX} ${ICON_BOX}`} aria-hidden style={{ verticalAlign: -1, marginRight: ICON_GAP }}>
      <path d={ICON_PATHS[icon]} fill={iconColor(icon, theme)} />
    </svg>
  )
  const cellBody = (e: TableRenderRow, j: number) => {
    const bar = barOf(e, j)
    const st = styles[j]?.[e.index ?? -1]
    const inner = (
      <>
        {st?.icon ? iconEl(st.icon) : null}
        {e.cells[j]}
      </>
    )
    return (
      <>
        {bar ? (
          <i
            style={{
              position: 'absolute',
              left: 0,
              top: 1,
              bottom: 1,
              borderRadius: 2,
              width: `${(bar.t * 100).toFixed(2)}%`,
              background: rgbaOf(bar.c, BAR_ALPHA),
            }}
          />
        ) : null}
        {/* 有条才套这一层：条是绝对定位的，同一层里它画在行内内容之上 */}
        {bar ? <span style={{ position: 'relative' }}>{inner}</span> : inner}
      </>
    )
  }
  const bodyStyle = (e: TableRenderRow, j: number): CSSProperties => {
    const st = styles[j]?.[e.index ?? -1]
    return {
      textAlign: cols[j].role === 'measure' ? 'right' : 'left',
      padding: '5px 10px',
      borderBottom: `1px solid ${c.rowBorder}`,
      whiteSpace: 'nowrap',
      color: st?.color,
      background: st?.bg,
      ...(barOf(e, j) ? { position: 'relative' as const } : {}),
      ...fzStyle(j, st?.bg ?? c.cardBg),
    }
  }
  /** 表头那一格。**行高只在透视表里写死**（`TABLE_HEAD_H`）：第二行要粘在第一行底下，而 CSS 的
   *  `top` 得是个确定的数——`position: sticky` 不吃 `100%`，auto 高度也量不出来。平表照旧随内容
   *  （与加透视之前逐像素相同）。 */
  const headStyle = (j: number, right: boolean, row = 0): CSSProperties => ({
    position: 'sticky',
    top: row ? TABLE_HEAD_H : 0,
    zIndex: 3,
    background: c.headBg,
    textAlign: right ? 'right' : 'left',
    ...(groups ? { height: TABLE_HEAD_H, padding: '0 10px' } : { padding: '6px 10px' }),
    borderBottom: `1px solid ${c.cardBorder}`,
    fontWeight: 600,
    whiteSpace: 'nowrap',
    // **不要在这里再写一条 `position`**（2026-09-26 修）：从前这里是
    // `onColResize ? { position: 'relative' } : {}`，本意是「手柄要骑到列的右边线上、
    // 得有个定位的祖先」——可它把上面那句 `position: 'sticky'` **整条顶掉了**，而
    // `onColResize` **只有设计器画布会传**：于是产物里表头粘住、画布里（横向纵向都）不粘，
    // 读者看到的正是「锁定列后标题还是跟着滚」。`sticky` 本身就是定位元素、已经能当祖先，
    // 那句是多余的（产物那一面的 `.grip` 就长在 `th { position: sticky }` 上，一直没事）。
    ...(j < frozen || j >= cols.length - frozenRight ? { zIndex: 4 } : {}),
  })
  /** 作者拖列宽的那道缝。**贴在列的右边界上**（半宽压过去），与产物里读者那只长得一样；
   *  表头的 `position: sticky` 与它不冲突——手柄跟着这一格走。
   *
   *  🔴 **最后一列那只不压出去**（`right: 0`，用户 2026-10-13：「表格始终显示着横向滚动条」）。
   *  半宽压出去是为了两边都好抓，而**最后一列的右边没有下一列**：那 3px 压到表右缘之外，
   *  成了整张卡的**可滚溢出**，于是外面那层 `overflow: auto` 常驻一条横向滚动条——表里全是
   *  短内容、卡片宽得能再放两列，它也照样在。表宽恒等于卡片宽（`width: 100%`）时那条滚动条
   *  **一格也滚不动**，纯粹是白占一行。产物的运行时段 `bindGrips` 里有同样的一钳。 */
  const grip = (j: number) => (
    <i
      role="separator"
      aria-orientation="vertical"
      onPointerDown={gripDown(j)}
      onPointerEnter={() => setGripHi(j)}
      onPointerLeave={() => setGripHi((k) => (k === j ? -1 : k))}
      style={{
        position: 'absolute',
        top: 0,
        right: j === cols.length - 1 ? 0 : -3,
        width: 7,
        height: '100%',
        cursor: 'col-resize',
        zIndex: 5,
        // 悬停时染上卡片描边色（与产物里 `.grip:hover` 同一副样子）：不染的话
        // 这根缝在表头上完全看不见，作者不会知道那里能拖
        background: gripHi === j ? c.cardBorder : undefined,
      }}
    />
  )
  // 列宽：只给作者量过的那几列写 `<col>`（与快照那条口径逐字相同——不然屏幕上一套、产物里一套）。
  // 量过列宽就**同时切成 `table-layout: fixed`**（同 `tableHtml` 那段：auto 布局里 `<col>` 的
  // width 只是建议，两个面各摊一次会摊出两个结果）；设计器里只要有手柄就先出 colgroup，
  // 拖动期间才往那几个 `<col>` 上写宽度。
  //
  // **透视表里同一个度量在每一组下都有一列**，它们读的是**同一条列宽**（`spec.columns` 是按
  // 度量名存的）：一列一个宽度在透视表里本来就说不通——「金额」在 1 月那一格与 2 月那一格
  // 是同一个度量的两次出现。所以拖其中任何一列，几组一起变。
  const widths = cols.map((c2) => spec?.columns?.[c2.name]?.w)
  const hasW = widths.some((w) => typeof w === 'number' && w > 0)
  const colgroup = hasW || onColResize ? (
    <colgroup>
      {widths.map((w, j) => (typeof w === 'number' && w > 0 ? <col key={`${cols[j].name}#${j}`} style={{ width: Math.round(w) }} /> : <col key={`${cols[j].name}#${j}`} />))}
    </colgroup>
  ) : null
  /** 拖列宽。**每一帧只改 DOM，松手才写一次定义**：写文档是 React 状态更新，一秒钟几十次
   *  会把草稿历史与整页重渲都拖进来，而拖动要的是「跟手」。
   *
   *  `table-layout: fixed` 也在这时点上：不点的话 auto 布局会把刚写的宽度重新摊一遍，
   *  表现是「拖了半天列宽纹丝不动」（产物里读者那一套是同一个做法）。 */
  const gripDown = (j: number) => (e: ReactPointerEvent<HTMLElement>) => {
    const table = box.current
    const th = e.currentTarget.parentElement
    if (!onColResize || !table || !th) return
    // 拦下这一下：画布那层把 pointerdown 当成「选中/拖动这张卡」，不拦就是拖列宽顺手把卡片拖走
    e.preventDefault()
    e.stopPropagation()
    const startX = e.clientX
    const startW = th.getBoundingClientRect().width
    const target = Array.from(table.querySelectorAll('col'))[j] as HTMLElement | undefined
    let w = Math.round(startW)
    table.style.tableLayout = 'fixed'
    const move = (ev: PointerEvent) => {
      w = Math.round(Math.min(MAX_COL_W, Math.max(MIN_COL_W, startW + ev.clientX - startX)))
      if (target) target.style.width = `${w}px`
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      table.style.tableLayout = ''
      onColResize(cols[j].name, w)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  return (
    // 与产物那一格同一个骨架（`.cell-body`）：**一列 flex，滚的是中间那块**——分页条因此永远
    // 钉在卡片下沿，不会跟着表格一起滚走（D1 那一轮删掉角标之前，分页条正是被「在流里的角标」
    // 顶出卡片裁掉的，见三态方案 §12 第 125 条）。
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', gap: 6 }}>
      {/* 表内搜索（`component.table.search`）：作者开着才出。与产物里那只是同一副样子 */}
      {spec?.search === true ? (
        <input
          type="search"
          value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1) }}
          placeholder={t('ai.report.search')}
          style={{ width: '100%', boxSizing: 'border-box', padding: '3px 8px', fontSize: 12, lineHeight: 1.5, borderRadius: 4, border: `1px solid ${c.cardBorder}`, background: 'transparent', color: c.text }}
        />
      ) : null}
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        {/* 一行都没匹配上：说清楚是**搜没了**而不是这张表没数据——与「无匹配数据」同一条纪律。
            表里**本来就没有行**时不摆这一句（`full.length > 0`）：那时该说的是零行那句，
            说「没有匹配的行」等于把责任推给读者刚打的搜索词。 */}
        {needle && !hit.length && full.length > 0 ? (
          <div style={{ fontSize: 12, color: c.muted, paddingBottom: 4 }}>{t('ai.report.searchNone')}</div>
        ) : null}
        <table
          ref={box}
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontSize: 13,
            // `minWidth` 那一句与产物那条 `.tfixed { min-width: max-content }` **同一条命门**
            // （2026-09-26）：量过列宽之后表宽 = max(容器的 100%, 量过的列之和)，没量过的那几列
            // 只能分剩余宽度——不给下限的话，容器一不够宽它们就被压成一条、内容全被省略号截掉，
            // 而表永远不会超出卡片 ⇒ 横向滚动条永远不出现。两处各写一份是没办法的事（这边是
            // 行内样式、那边是一条类规则），但**语义必须同一套**，理由与量出来的数见那边的注释。
            ...(hasW ? { tableLayout: 'fixed' as const, minWidth: 'max-content' } : {}),
            // 适应内容：表格吃满滚动区的高（行高把栅格取整多出来的几像素摊掉），
            // 卡片上下内边距仍与别的卡一样是 10px。
            ...(spec?.height === 'content' ? { height: '100%' } : {}),
          }}
        >
        {colgroup}
        <thead>
          {/* 透视表（`groups`）的表头是**两行**：第一行是行轴维度（`rowspan="2"` 贯穿两行）+
              列轴各组的组名（`colspan` = 组里的度量数），第二行是逐列的度量名。平表一行。
              两行都粘在顶上（`position: sticky` 是逐格的，不写就会在滚动时各走各的）。 */}
          <tr>
            {cols.slice(0, rowDims).map((c2, j) => (
              <th
                key={`${c2.name}#${j}`}
                {...(groups ? { rowSpan: 2 } : {})}
                {...sortProps(c2.name)}
                style={{ ...headStyle(j, c2.role === 'measure'), ...(sortable ? { cursor: 'pointer' } : {}) }}
              >
                {c2.name}
                {sortable ? <SortMark state={sort?.name === c2.name ? (sort.dir === 1 ? 'asc' : 'desc') : 'none'} color={theme.ec.palette[0]} /> : null}
                {onColResize ? grip(j) : null}
              </th>
            ))}
            {groups
              ? groups.map((g, gi) => {
                  const j = rowDims + groups.slice(0, gi).reduce((s, x) => s + x.span, 0)
                  return (
                    <th key={`g${gi}`} colSpan={g.span} style={{ ...headStyle(j, true), textAlign: 'center' }}>{g.text}</th>
                  )
                })
              : cols.slice(rowDims).map((c2, k) => (
                  <th
                    key={`${c2.name}#${rowDims + k}`}
                    {...sortProps(c2.name)}
                    style={{ ...headStyle(rowDims + k, c2.role === 'measure'), ...(sortable ? { cursor: 'pointer' } : {}) }}
                  >
                    {c2.name}
                    {sortable ? <SortMark state={sort?.name === c2.name ? (sort.dir === 1 ? 'asc' : 'desc') : 'none'} color={theme.ec.palette[0]} /> : null}
                    {onColResize ? grip(rowDims + k) : null}
                  </th>
                ))}
          </tr>
          {groups ? (
            <tr>
              {cols.slice(rowDims).map((c2, k) => (
                <th key={`${c2.name}#${rowDims + k}`} style={headStyle(rowDims + k, c2.role === 'measure')}>
                  {c2.name}
                  {onColResize ? grip(rowDims + k) : null}
                </th>
              ))}
            </tr>
          ) : null}
        </thead>
        <tbody>
          {body.map((e, i) => (
            <tr key={i}>
              {cols.map((c2, j) => (
                <td key={c2.name} style={e.kind === 'subtotal' ? { ...footStyle(j), borderBottom: `1px solid ${c.rowBorder}` } : bodyStyle(e, j)}>
                  {e.kind === 'subtotal' ? e.cells[j] : cellBody(e, j)}
                </td>
              ))}
            </tr>
          ))}
          {/* 零行那一句（见 `noMatchRow`）。样式逐条对着产物那面来：那边的这一格是普通的
              `td`（`padding: 5px 10px` + 下边框）里套一个 `.muted`（12px、页灰），所以这里
              也写那四个数——**不借 `bodyStyle`**：它按列取条件格式的字色与底色，而这一格
              不属于任何一列（它横跨整张表）。 */}
          {noMatchRow ? (
            <tr>
              <td colSpan={cols.length} style={{ padding: '5px 10px', textAlign: 'left', fontSize: 12, color: c.muted, borderBottom: `1px solid ${c.rowBorder}` }}>
                {reportFilterLabels().noMatch}
              </td>
            </tr>
          ) : null}
        </tbody>
        {footer ? (
          <tfoot>
            <tr>
              {footer.cells.map((txt, j) => (
                <td key={cols[j].name} style={footStyle(j)}>
                  {txt}
                </td>
              ))}
            </tr>
          </tfoot>
        ) : null}
        </table>
      </div>
      {/* 分页条（2026-09-26）。与产物那一支**同一副形状**：条数在左、页码与两颗方键在右。
          **光标与按键都跟产物同款**（22×22 方形图标键、禁用态压到 .4）——同一张表在两处
          长得不一样的话，「所见即所得」就是假的。 */}
      {paged ? (
        <div style={{ flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, fontSize: 12, color: c.muted }}>
          <span>{rowsTotalTpl.replace('{n}', String(hit.length))}</span>
          <span>{pageSizeTpl.replace('{n}', String(per))}</span>
          <PagerKey label="‹" disabled={cur <= 1} border={c.cardBorder} onClick={() => setPage(cur - 1)} />
          <span>{cur} / {pages}</span>
          <PagerKey label="›" disabled={cur >= pages} border={c.cardBorder} onClick={() => setPage(cur + 1)} />
        </div>
      ) : null}
    </div>
  )
}

/** 分页条上那颗方形图标键。样式照着产物那份 `.pager button` 量（22×22、1px 卡片色边、
 *  `border-radius: 4`、禁用态压到 .4）——同一颗键在两处长得不一样，「所见即所得」就是假的。
 *  字色与悬停那档不在这里：它继承分页条那一层的 `color`（主题的 `muted`）。 */
function PagerKey({
  label,
  disabled,
  border,
  onClick,
}: {
  label: string
  disabled: boolean
  border: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      style={{
        width: 22,
        height: 22,
        margin: 0,
        padding: 0,
        fontSize: 14,
        lineHeight: 1,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: `1px solid ${border}`,
        borderRadius: 4,
        background: 'transparent',
        color: 'inherit',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.4 : 1,
      }}
    >
      {label}
    </button>
  )
}

/** 对比卡（T3）：一只普通表格 + 最后一列迷你条。
 *
 *  列与**每一格的字**全来自 `compareModel`/`compareCellText`（五个面共用那一份），这里只负责
 *  落笔——与 `TableCell` 的分工一模一样。差额那一格按涨跌上色（配色由模型判过，这里不重判；
 *  同样地**没有条件格式**：对比卡的色说的是「涨了还是跌了」，与「这一列的取值分布」是两件事）。
 *
 *  迷你条的几何与快照的 `barHtml`、长图的 `barOnCanvas` 是同一套：一条轨、一根零线、两根
 *  横杠（对照在上、本期在下），横坐标 = 模型给的 0..1 比例 × 轨道宽。两根**上下分道**而不是
 *  叠着画：叠着时短的那根会被长的整个盖住，「本期比对照短」这件事在图上就消失了。
 *
 *  预览**不截断行**：卡片本身就裁着（外层的 `overflow:hidden`），而一张对比卡通常只有几行。
 *  真长起来该有个「只画前 N 行」的规矩，那是明细表那件事（T4），不是这一张卡的事。 */
function CompareCell({ comp, result, theme }: { comp: ReportComponent; result?: CellValues; theme: ReportTheme }) {
  const { t } = useTranslation()
  const c = theme.page
  // 四个词与产物那边同一批 key（`reportFilterLabels` 取的也是它们），所以屏幕上与导出物里
  // 的表头是同一个说法。`rate`/`share` 是对比卡用不上的那两个（它们只在指标卡那两行读数里
  // 出现），但这份字面量与产物共用同一个类型，缺一个键就编译不过——照给。
  const labels: CompareLabels = useMemo(
    () => ({
      cur: t('ai.report.compare.cur'),
      base: t('ai.report.compare.base'),
      diff: t('ai.report.compare.diff'),
      pct: t('ai.report.compare.pct'),
      rate: t('ai.report.compare.rate'),
      share: t('ai.report.compare.share'),
    }),
    [t],
  )
  const cols = result?.columns ?? []
  // 有列就不挡：一行都没有时照出表头（与表格那一支同一条），空的是数据不是这张卡
  if (!cols.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('ai.report.empty')} />
  const m = compareModel(comp, result, labels, t('ai.report.totals'))
  const foot = m.footer
  // 版面（§22.10 S1–S3 + S5）。**这一面没有 `.cmp` 那几条 CSS**（它是行内样式），所以每个旋钮
  // 要在这一面各落一遍——数值全取自那一份共用的表，别在这里写死任何一个字号或内边距。
  const st = compareStyleOf(comp)
  const bx = compareBoxOf(st)
  const tint = compareTint(theme)
  const th = (col: CompareCol): CSSProperties => ({
    position: 'sticky',
    top: 0,
    background: st.head === 'tinted' ? tint.head : c.headBg,
    textAlign: col.align,
    padding: `${bx.headY}px ${bx.headX}px`,
    borderBottom: `1px solid ${c.cardBorder}`,
    fontWeight: 600,
    whiteSpace: 'nowrap',
  })
  const table = (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: bx.px }}>
      {st.head === 'none' ? null : (
        <thead>
          <tr>
            {m.cols.map((col, j) => (
              <th key={j} style={th(col)}>
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
      )}
      <tbody>
        {m.rows.map((r, i) => (
          <tr key={i}>
            {m.cols.map((col, j) => {
              // 颜色档（§22.10 G4）：条件格式与 `goodWhen` 谁赢在模型里结算过，这一面只查表
              const tone = compareToneAt(r, col.key)
              return (
              <td
                key={j}
                style={{
                  textAlign: col.align,
                  padding: `${bx.rowY}px ${bx.rowX}px`,
                  borderBottom: `1px solid ${c.rowBorder}`,
                  whiteSpace: 'nowrap',
                  // 斑马纹落在**偶数行**上（与产物那条 `nth-child(even)` 同一条：那边是从 1 数、
                  // 这边从 0 数，所以是奇数下标）。垫在字底下，不盖差额那一格的颜色（那是字色）。
                  ...(st.zebra && i % 2 === 1 ? { background: tint.zebra } : {}),
                  ...(tone ? { color: theme.tone[tone] } : {}),
                }}
              >
                {col.key === 'bar' ? <CompareBar bar={r.bar} zero={m.zero} tone={r.tone} theme={theme} /> : compareCellText(r, col)}
              </td>
              )
            })}
          </tr>
        ))}
      </tbody>
      {/* 表尾合计（§22.10 G3）：与产物那一面的 `<tfoot class="totals-row">` 同款（那条 2px 上边框
          与加粗在产物里是烘好的 CSS，这一面没有那些类，所以两样都写进行内样式）。它**不在
          `<tbody>` 里**——高亮、斑马纹、迷你条归一化都够不着它（见 `CompareModel.footer`）。 */}
      {foot ? (
        <tfoot>
          <tr>
            {m.cols.map((col, j) => {
              const tone = compareToneAt(foot, col.key)
              return (
              <td
                key={j}
                style={{
                  textAlign: col.align,
                  padding: `${bx.rowY}px ${bx.rowX}px`,
                  borderBottom: `1px solid ${c.rowBorder}`,
                  borderTop: `2px solid ${c.cardBorder}`,
                  whiteSpace: 'nowrap',
                  fontWeight: 600,
                  ...(tone ? { color: theme.tone[tone] } : {}),
                }}
              >
                {col.key === 'bar' ? null : compareCellText(foot, col)}
              </td>
              )
            })}
          </tr>
        </tfoot>
      ) : null}
    </table>
  )
  // 标题在**滚动区之外**（与产物那一面同一条：`.cmp-title` 是 `.cell-body` 竖排 flex 的第一格）
  // ——写进滚动区里的话，行一多它会被滚走，而它是这张卡的题。
  if (!st.title) return <div style={{ height: '100%', overflow: 'auto' }}>{table}</div>
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div
        style={{
          flex: 'none',
          marginBottom: COMPARE_TITLE.gap,
          fontSize: COMPARE_TITLE.px,
          fontWeight: COMPARE_TITLE.weight,
          color: c.text,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {st.title}
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>{table}</div>
    </div>
  )
}

/* ── 版式件 / 数据展示件 / 组合卡（2026-10-13，第一百三十一轮）──────────────────────────
 *
 *  四种画法都读 `report-extra.ts` 那一族的判据（与 HTML 产物、PNG 长图同一份），字号那一头
 *  读的是 `report-export.extraCss` 里同名 CSS 规则取的**同一批常量**（`TEXT_TIERS` /
 *  `KPI_TIERS`）——这一面没有那些类，只好自己把数取出来写成行内样式，但取的是同一张表。
 *  各写一个数字的话，屏幕上与产物里同一个读数差一号，而那种差没人会去查代码。 */

/** 「这一格为什么空」那一句。**两句不同的话，判据与产物那边逐字同一条**
 *  （`result?.columns?.length ? noMatch : empty`，见 `report-export` 里那个三元）：
 *  「有列、只是筛完一行不剩」与「连列都没有」合成一句的话，读者读到「暂无数据」会去查数据源，
 *  而真正的原因是他刚拨的那个筛选器——设计器里那个筛选是**能拨回来的**。
 *  `noMatch` 取 `reportFilterLabels()`（与表格那一支同源），不是另开一个 i18n 键。 */
function emptyCellWording(result: CellValues | undefined, t: (k: string) => string): string {
  return result?.columns?.length ? reportFilterLabels().noMatch : t('ai.report.empty')
}

/** 分隔线：一条**居中**的线（与 `dividerHtml` 的外壳同一层意思、与 `dividerCell` 同一支画笔）。 */
function DividerCell({ comp, theme }: { comp: ReportComponent; theme: ReportTheme }) {
  const s = dividerSpecOf(comp)
  const line: CSSProperties =
    s.dir === 'v'
      ? { borderLeft: `${s.thick}px ${s.line} ${theme.page.cardBorder}`, height: '100%' }
      : { borderTop: `${s.thick}px ${s.line} ${theme.page.cardBorder}`, width: '100%' }
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%' }}>
      <i style={{ display: 'block', ...line }} />
    </div>
  )
}

/** 标题条：左边一道强调色竖条 + 一行字，底下可选一条通栏细线。字号取 `TEXT_TIERS.subhead`
 *  （与产物那条 `.hd-t` 同源）。 */
function HeadingCell({ comp, theme }: { comp: ReportComponent; theme: ReportTheme }) {
  const s = headingSpecOf(comp)
  const tier = TEXT_TIERS.subhead
  const justify = s.align === 'center' ? 'center' : s.align === 'right' ? 'flex-end' : 'flex-start'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', width: '100%', height: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: justify }}>
        {s.bar ? (
          <i
            style={{
              display: 'block',
              flex: '0 0 auto',
              width: 3,
              height: '1.1em',
              borderRadius: 2,
              background: accentOf(theme),
            }}
          />
        ) : null}
        <span
          style={{
            fontSize: tier.px,
            fontWeight: tier.weight,
            lineHeight: tier.lineHeight,
            color: theme.page.text,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {s.text}
        </span>
      </div>
      {s.rule ? <div style={{ height: 1, background: theme.page.cardBorder, marginTop: 4 }} /> : null}
    </div>
  )
}

/** 进度：横条或环，右边（环是下面）跟着读数。两档的百分比都取 `item.ratio` 再夹 0..1
 *  ——读数不夹，与另外两面同一条口径。 */
function ProgressCell({ comp, result, theme }: { comp: ReportComponent; result?: CellValues; theme: ReportTheme }) {
  const { t } = useTranslation()
  const spec = progressSpecOf(comp, result)
  const item = spec.item
  if (!item) return <div style={{ fontSize: 12, color: theme.page.muted }}>{emptyCellWording(result, t)}</div>
  const c = theme.page
  const accent = accentOf(theme)
  const pct = Math.max(0, Math.min(1, item.ratio)) * 100
  const vSize = KPI_TIERS.note.value
  const label = item.label ? (
    <div style={{ fontSize: 12, color: c.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
      {item.label}
    </div>
  ) : null
  const value = (
    <span style={{ fontSize: vSize, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: c.text }}>
      {item.text}
    </span>
  )
  if (spec.shape === 'ring') {
    const r = 26
    const circ = 2 * Math.PI * r
    return (
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
        {label}
        <svg viewBox="0 0 64 64" width={64} height={64} aria-hidden>
          <circle cx={32} cy={32} r={r} fill="none" stroke={c.cardBorder} strokeWidth={8} />
          <circle
            cx={32}
            cy={32}
            r={r}
            fill="none"
            stroke={accent}
            strokeWidth={8}
            strokeLinecap="round"
            strokeDasharray={`${((pct / 100) * circ).toFixed(2)} ${circ.toFixed(2)}`}
            transform="rotate(-90 32 32)"
          />
        </svg>
        {value}
      </div>
    )
  }
  // 目标线（只在条上画，见 `progressHtml` 那条）
  const targetPct = spec.target === null ? null : Math.max(0, Math.min(1, spec.target / spec.max)) * 100
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 6 }}>
      {label}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ position: 'relative', flex: 1, height: 10, borderRadius: 5, background: c.cardBorder }}>
          <i style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${pct.toFixed(2)}%`, borderRadius: 5, background: accent }} />
          {targetPct === null ? null : (
            <i style={{ position: 'absolute', top: -2, bottom: -2, width: 2, left: `${targetPct}%`, background: c.text }} />
          )}
        </div>
        {value}
      </div>
    </div>
  )
}

/** 排行：名次 / 标签 / 条 / 读数 四列（列宽比与 `.rk-*` 那几条规则同一套）。 */
function RankCell({ comp, result, theme }: { comp: ReportComponent; result?: CellValues; theme: ReportTheme }) {
  const { t } = useTranslation()
  const spec = rankSpecOf(comp, result)
  if (!spec.rows.length) return <div style={{ fontSize: 12, color: theme.page.muted }}>{emptyCellWording(result, t)}</div>
  const c = theme.page
  const accent = accentOf(theme)
  return (
    <div
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: 4,
        fontSize: KPI_TIERS.body.label,
      }}
    >
      {spec.rows.map((r) => (
        <div key={r.rank} style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <span style={{ flex: '0 0 auto', minWidth: '1.4em', textAlign: 'right', color: c.muted, fontVariantNumeric: 'tabular-nums' }}>
            {r.rank}
          </span>
          <span style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.label}>
            {r.label}
          </span>
          <span style={{ flex: '0 0 34%' }}>
            <i style={{ position: 'relative', display: 'block', height: 6, borderRadius: 3, background: c.rowBorder }}>
              {spec.bar ? (
                <i
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    bottom: 0,
                    width: `${(r.ratio * 100).toFixed(2)}%`,
                    borderRadius: 3,
                    background: rgbaOf(accent, 0.16),
                  }}
                />
              ) : null}
            </i>
          </span>
          <span style={{ flex: '0 0 auto', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{r.text}</span>
        </div>
      ))}
    </div>
  )
}

/** 指标组：一条查询的每个度量一格，按 `cols` 折行（等分，与产物那句
 *  `grid-template-columns: repeat(cols,1fr)` 同一套摆法）。 */
function MetricGroupCell({ comp, result, theme }: { comp: ReportComponent; result?: CellValues; theme: ReportTheme }) {
  const { t } = useTranslation()
  const spec = metricGroupSpecOf(comp, result)
  if (!spec.items.length) return <div style={{ fontSize: 12, color: theme.page.muted }}>{emptyCellWording(result, t)}</div>
  const k = KPI_TIERS.note
  return (
    <div
      style={{
        height: '100%',
        display: 'grid',
        gridTemplateColumns: `repeat(${spec.cols}, minmax(0, 1fr))`,
        gap: 8,
        alignContent: 'center',
      }}
    >
      {spec.items.map((m, i) => (
        <div key={i} style={{ minWidth: 0 }}>
          {spec.label && m.label ? (
            <div style={{ fontSize: k.label, color: theme.page.muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {m.label}
            </div>
          ) : null}
          <div
            style={{
              fontSize: k.value,
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
              color: theme.page.text,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {m.text}
          </div>
        </div>
      ))}
    </div>
  )
}

/** 图表 + 明细表：**上半张图 + 下半张表**，两块共用同一次取数（明细那半就是 `chartTableResult`
 *  截前 n 行的那份结果）。图那半走现成的 `EChart`、表那半走现成的 `TableCell`——一个字都不另写。 */
function ChartTableCell({
  legendAlign,
  comp,
  result,
  theme,
  row,
  onChartSplit,
}: {
  comp: ReportComponent
  result?: CellValues
  theme: ReportTheme
  row?: number
  /** 🔴 **图例水平对齐的报表级那一档**（2026-10-16）：卡片级没写 `chart.style.legendAlign` 时用它。
   *  与 `headAlign` 同一个来路（`ReportDesigner` 传 `draft.report?.legendAlign`）。 */
  legendAlign?: ReportAlign
  /** **拖中间那条分界线**改「图占几成高」。只有设计器传（预览/冻结页没有）。 */
  onChartSplit?: (split: number) => void
}) {
  const { t, i18n } = useTranslation()
  const zh = (i18n.language || 'zh').toLowerCase().startsWith('zh')
  const spec = chartTableSpecOf(comp)
  const rows = result?.rows ?? []
  /** 拖动中的临时 split：只在本地画，松手才写回定义（否则每一帧都记一步撤销）。 */
  const [dragSplit, setDragSplit] = useState<number | null>(null)
  const [hoverSplit, setHoverSplit] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const split = dragSplit ?? spec.split
  // ⚠️ 有卡片头时要从可用高里**先扣掉头那一截**（`headPxOf`）：整格的高没变，头占的那几行
  //    只能从图这半出——不扣的话图比盒子高，底下那截被卡片裁掉（`overflow:hidden`）。
  const chartH = Math.max(0, (cellHeight(comp.layout.h, row) - 20 - headPxOf(comp)) * (split / 100))
  const startDrag = (e: React.PointerEvent) => {
    if (!onChartSplit || !box.current) return
    // 这一下属于分界线，不属于卡片：不拦的话卡片拖动会把整张卡拎起来。
    e.stopPropagation()
    e.preventDefault()
    const rect = box.current.getBoundingClientRect()
    const at = (clientY: number) => Math.min(80, Math.max(20, Math.round(((clientY - rect.top) / rect.height) * 100)))
    const move = (ev: PointerEvent) => setDragSplit(at(ev.clientY))
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setDragSplit(null)
      onChartSplit(at(ev.clientY))
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  return (
    <div ref={box} style={{ position: 'relative', height: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ flex: `0 0 ${split}%`, minHeight: 0 }}>
        {rows.length ? (
          <EChart option={chartOption(comp, result, theme, i18n.language || DEFAULT_LANG, { legendAlign, hoverFormat: true })} height={chartH} />
        ) : (
          <div style={{ fontSize: 12, color: theme.page.muted }}>{t('ai.report.empty')}</div>
        )}
      </div>
      <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'hidden' }}>
        <TableCell comp={comp} result={chartTableResult(comp, result)} theme={theme} />
      </div>
      {/* 分界线：**中间一颗上下箭头的胶囊** + 一条虚线贯穿——一眼看得出「这里是上下两块的分界，
          可以拖」。只有设计器有（`onChartSplit`）；悬停/拖动时变主题色并展开一句说明。 */}
      {onChartSplit ? (() => {
        const hot = hoverSplit || dragSplit !== null
        const line = hot ? accentOf(theme) : rgbaOf(theme.page.cardBorder, 0.9)
        return (
          <div
            role="separator"
            aria-orientation="horizontal"
            onPointerDown={startDrag}
            onMouseEnter={() => setHoverSplit(true)}
            onMouseLeave={() => setHoverSplit(false)}
            style={{ position: 'absolute', left: 0, right: 0, top: `calc(${split}% - 11px)`, height: 22, cursor: 'row-resize', zIndex: 6 }}
          >
            <i style={{ position: 'absolute', left: 0, right: 0, top: 10.5, borderTop: `1px dashed ${line}` }} />
            <span
              style={{
                position: 'absolute', left: '50%', top: 0, transform: 'translateX(-50%)',
                boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', gap: 6,
                height: 22, padding: '0 12px', borderRadius: 11,
                // 半透明底：底下的图/表还能透一点出来，提示本身不抢画面。
                background: rgbaOf(theme.page.cardBg, hot ? 0.94 : 0.86),
                border: `1px solid ${line}`,
                boxShadow: '0 2px 6px rgba(0,0,0,.12)',
                backdropFilter: 'blur(2px)',
                color: hot ? accentOf(theme) : theme.page.muted,
                fontSize: 12, lineHeight: 1, whiteSpace: 'nowrap', userSelect: 'none',
                transition: 'color .15s, border-color .15s, background .15s',
              }}
            >
              <svg width="10" height="14" viewBox="0 0 9 12" aria-hidden>
                <path d="M4.5 1 2 3.5M4.5 1 7 3.5M4.5 11 2 8.5M4.5 11 7 8.5"
                  stroke="currentColor" strokeWidth="1.2" fill="none" strokeLinecap="round" />
              </svg>
              {hot ? (
                <span>{t('ai.report.design.panel.chartTableDragHint', {
                  defaultValue: zh ? '拖动调整图 / 表高度' : 'Drag to resize chart / table',
                })}</span>
              ) : (
                <span>{t('ai.report.design.panel.chartTableDragShort', {
                  defaultValue: zh ? '调整高度' : 'Resize',
                })}</span>
              )}
            </span>
          </div>
        )
      })() : null}
    </div>
  )
}

/** 迷你条那根轨。宽度交给列（`width:100%` + `minWidth:48`，与快照 `.cmp-track` 同一个量级），
 *  条长由比例定——列宽是「排得下多少字」算出来的，与数据无关，拿它当刻度就错了。
 *
 *  **哪几根、各在哪一段全来自模型**（`§22.10` S4 的三档在 `compareModel` 里就落成了
 *  「要画哪几根」）：这一面只把 `role` 翻成道与色——与 HTML / PNG / PPTX 那三面同一份
 *  （对照 0 / 差额 3 / 本期 6，道高 4、轨道 10）。 */
function CompareBar({ bar, zero, tone, theme }: { bar: CompareRow['bar']; zero: number; tone?: CompareRow['tone']; theme: ReportTheme }) {
  const LANE: Record<CompareBarRole, number> = { base: 0, diff: 3, cur: 6 }
  const COLOR: Record<CompareBarRole, string> = {
    base: theme.page.muted,
    diff: tone ? theme.tone[tone] : theme.page.text,
    cur: theme.page.text,
  }
  const seg = (s: CompareBarRect): CSSProperties => ({
    position: 'absolute',
    top: LANE[s.role],
    height: 4,
    minWidth: 1,
    borderRadius: 2,
    left: `${s.from * 100}%`,
    width: `${(s.to - s.from) * 100}%`,
    background: COLOR[s.role],
  })
  return (
    <span style={{ position: 'relative', display: 'inline-block', width: '100%', minWidth: 48, height: 10 }}>
      {/* 零线：负值那些行是从它往左长的，没有它那根杠看着像画错了方向 */}
      <i style={{ position: 'absolute', top: 0, bottom: 0, width: 1, left: `${zero * 100}%`, background: theme.page.cardBorder }} />
      {bar?.map((s, i) => <i key={i} style={seg(s)} />)}
    </span>
  )
}

/** 12 列栅格容器。只读预览与布局编辑器**共用这一份**——几何（列数、行高、gap）写两遍的话，
 *  编辑器里摆出来的版式就会与导出（快照/长图各算一遍像素）悄悄错开。
 *
 *  不写死行数：gridAutoRows + 隐式行，卡片放到第 40 行容器自然就那么高，不必先知道这一页有多高。
 *  **自己不带外边距**：留白归各自的容器（编辑画布是 `padding: 12`），栅格只画几何。 */
export function ReportGrid({ children, rowPx = ROW_PX }: { children: ReactNode; rowPx?: number }) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(12, minmax(0, 1fr))',
        // **本层的行刻度**（缺省是页那根 48）：窗口里的行距从 2026-09-25 起不再是页的 60
        // （见 `report-panels.innerRowPitch`），画布这一面得跟着，否则「设计器里摆好了、
        // 产物里压着下一张」。`gap` 不分层——它恒是 `GAP_PX`。
        gridAutoRows: `${rowPx}px`,
        gap: GAP_PX,
      }}
    >
      {children}
    </div>
  )
}

/** 卡片圆角。编辑器要靠它算四角手柄的落点（圆角把尖角削掉了，看得见的角在弧上），
 *  所以得是同一个数——别在两边各写一个 8。 */
export const CARD_RADIUS = 8

/** 一张卡片的外壳：网格定位 + 底色/描边/圆角/内边距。text 是无壳的正文块，其余都带壳。
 *  `style` 由调用方叠加（编辑器用它挂选中框与拖动光标）。
 *
 *  `cardStyle` 是**整份报表**那一档（`report.cardStyle`，2026-10-13）。缺省「扁平」算出来与
 *  加这一档之前逐像素相同（白底 + 1px 描边 + 8px 圆角），所以存量定义一份都不用改。
 *  形状**由 `cardLookOf` 一处定**——逐卡那两颗开关与整份那一档怎么合成写在那边，
 *  这一面只把它翻成 CSS，与长图那一面（翻成 canvas）读同一份。 */
export function ReportCard({
  comp,
  layout,
  theme,
  style,
  cardStyle,
  children,
}: {
  comp: ReportComponent
  layout: ReportLayout
  theme: ReportTheme
  style?: CSSProperties
  cardStyle?: ReportCardStyle
  children: ReactNode
}) {
  const c = theme.page
  // 两档「不摆壳」：裸文本（`textStyle.boxed` 没写）与图片块。**`isBareText` 不动**——那条判据的
  // 语义是「文本块有没有框」，四个渲染面都照它走（`report-component-types.spec.ts` 钉着它等于
  // 从前那句 `type==='text' && !boxed`）；图片这一档只在这只外壳与四个面的分派里多一支。
  const bare = isBareText(comp)
  const img = comp.type === 'image'
  // 第三档「不摆壳」：版式件（分隔线 / 标题条 / 空白占位）。判据读登记表的 `shell` 那一格
  // （`hasCardShell`），**不在这里再列一遍类型名**——列一遍就是又一份「谁是版式件」。
  const shelled = hasCardShell(comp)
  // 卡片那圈壳的形状：整份那一档 与 逐卡那两颗开关（`component.fill` / `component.border`）
  // 的合成在 `cardLookOf` 里做——与产物、长图两面共用这一份判据，两边各写一遍就是
  // 「画布上有框、导出里没有」。
  const look = cardLookOf(comp, cardStyle)
  const noShell = bare || img || !shelled
  return (
    <div
      style={{
        gridColumn: `${layout.x + 1} / span ${layout.w}`,
        gridRow: `${layout.y + 1} / span ${layout.h}`,
        background: noShell || !look.fill ? 'transparent' : c.cardBg,
        border: noShell || !look.border
          ? 'none'
          : `${look.weight}px solid ${look.stroke === 'accent' ? accentOf(theme) : c.cardBorder}`,
        // 投影那一层：颜色由 `shadowColorOf` 定（深浅两档反过来），alpha 由 `CardLook` 给。
        // **调用方的 `...style` 排在后面**，所以编辑器那圈选中环（`inset` 的 boxShadow）压得住它。
        boxShadow: !noShell && look.shadow
          ? `0 ${look.shadow.y}px ${look.shadow.blur}px ${shadowColorOf(theme, look.shadow.alpha)}`
          : undefined,
        // **字色也得由主题给**：不写这一句，卡里的文字一路继承到应用的 antd（近黑），
        // 深色主题下就是「黑字压深底」——一点都看不见。快照那边由 `body{color}` 兜着，
        // 设计器这边没有那一层，所以必须落在这里。表格的表头、正文、KPI 的字都吃它。
        color: c.text,
        borderRadius: look.radius,
        // 一行高的筛选器格子吃紧凑内边距：常态那圈会把 48px 的格子挤到装不下一排控件。
        // 图片块的 0 与快照那支 `.cell.icell { padding: 0 }` 同值——垫了内边距，作者摆的格子
        // 与图上看得见的那块就对不上，观感是「图被莫名挤小了」。版式件的 0 与 `.cell.ncell`
        // （`padding: 0`）同值。**圆角那一档不参与内边距的判断**——那会让「换个卡片样式、
        // 内容跟着缩一圈」，而这一档只管壳的长相。
        padding: isTightFilter(comp, layout) ? TIGHT_FILTER_PAD : noShell ? (bare ? '0 2px' : 0) : '10px 12px',
        overflow: 'hidden',
        ...style,
      }}
    >
      {children}
    </div>
  )
}

export interface CellProps {
  comp: ReportComponent
  state?: CompState
  theme: ReportTheme
  /** 文本块的插值上下文。**必须是稳定的引用**（调用方 `useMemo` 出来）——
   *  理由见 `Cell` 的注释与 `textVarsKey`。 */
  vars: ReportTextVars
  /** 作者拖列宽的回调（T6）。**只有设计器画布传**——传了表格那一条才长手柄，
   *  只读的渲染面根本不认识这件事（见 `TableCell`）。 */
  onColResize?: (name: string, w: number) => void
  /** 拖「图表 + 明细表」中间那条分界线（改 `chartTable.split`）。**只有设计器传**——
   *  预览/冻结页没有编辑手势。 */
  onChartSplit?: (split: number) => void
  /** **这一格所在那一层**的行距（含 gap）。只有图那一支读它（`EChart` 的高按行数算），
   *  缺省是页那根 `ROW_PITCH`——只读那些面（预览、分享）全是页级，不传就是对的。 */
  row?: number
  /** 🔴 **图例水平对齐的报表级那一档**（2026-10-16）：卡片级没写 `chart.style.legendAlign` 时用它。
   *  与 `headAlign` 同一个来路（`ReportDesigner` 传 `draft.report?.legendAlign`）。 */
  legendAlign?: ReportAlign
}

/** 文本块：纯文本 + 档位 + 对齐 + 变量。
 *
 *  **这里从前走 `AiMarkdown`**，于是同一份报表在编辑器里 `# 标题` 会变大变粗，而快照/PNG/xlsx
 *  三面一直是纯文本、原样出井号——五面里只有一面在解释标记。既然字号现在由「档位」定，
 *  这一面也得退成纯文本：一个文本块一套字号/颜色/行高，不该被 `h1/h2` 自己的规则抢走。
 *  换行靠 `pre-wrap`，与另外三面 `esc(text).replace(/\n/g,'<br>')` 是同一个语义。
 *
 *  **`rich` 那一档（`§22.6`）改挂 `textInnerHtml` 造出来的那一份 HTML**（段落 + `<strong>`）：
 *  这里再自己切一遍 `**` 就是第二个真源，而「屏幕上粗、产物里不粗」正是这一片最防的那类错位。
 *  安全性与产物那面同源——`textInnerHtml` 是**先转义、后包标签**，标签是我们自己造的。
 *  `pre-wrap` 与 `<p>` 并存也不冲突：`\n` 已经被切成了段落，容器里再没有真的换行符。 */
function TextCell({ comp, vars, theme }: { comp: ReportComponent; vars: ReportTextVars; theme: ReportTheme }) {
  const spec = TEXT_TIERS[tierOf(comp)]
  const valign = valignOf(comp)
  const style: CSSProperties = {
    height: '100%',
    overflow: 'hidden',
    // 垂直对齐靠 flex 摆这一格文字。**默认那档就是 `flex-start`**，与加这个字段之前
    // 「块级容器里文字从内容框上沿排起」逐像素相同——所以这里不做条件判断，三档都走 flex。
    display: 'flex',
    flexDirection: 'column',
    justifyContent: valign === 'middle' ? 'center' : valign === 'bottom' ? 'flex-end' : 'flex-start',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    fontSize: spec.px,
    fontWeight: spec.weight,
    lineHeight: spec.lineHeight,
    textAlign: alignOf(comp),
    color: spec.tone === 'muted' ? theme.page.muted : theme.page.text,
  }
  return textRichOf(comp)
    ? <div style={style} dangerouslySetInnerHTML={{ __html: textInnerHtml(comp.text ?? '', vars, true) }} />
    : <div style={style}>{renderTextVars(comp.text ?? '', vars)}</div>
}

/** 图片块：**整格就是那张图**（`ReportCard` 那支已经把这格的底色/描边/内边距清零了）。
 *
 *  `fit` 三档直接落到 CSS 的 `object-fit` 上——与快照 `.cell.icell .img` 那条同一句，
 *  PNG 面那支 canvas `drawImage` 与 PPTX 那支算盒子/裁剪比例读的也是同一份几何
 *  （`report-picture.imagePlacement` 逐档同义）。
 *
 *  `src` 认不出来（定义被回滚成空壳、或那串不是 `data:`）→ **整格不出**，与另外三面一致。 */
function ImageCell({ comp }: { comp: ReportComponent }) {
  const src = imageSrcOf(comp)
  if (!src) return null
  return (
    <img
      src={src}
      alt={imageAltOf(comp)}
      style={{ display: 'block', width: '100%', height: '100%', objectFit: imageFitOf(comp) }}
    />
  )
}

/** **卡片头**（大标题 / 小标题 / 对齐）——设计器这一面。
 *
 *  🔴 **读数与口径来自 `report-cell.headSpecOf`**（四个面共用那一份：`head` 整棵不写 ⇒ null，
 *  `align` 缺省跟随报表级默认）。这里只负责**画**：字号/行高/颜色与产物那份 `headHtml`
 *  **同一组数**（14/20 主色 ＋ 12/16 次色），改了要两边一起改——各写一份的症状是
 *  「屏幕上和导出的不一样大」（`docs/REPORT-HEAD-PLAN.md` §4 那张表）。
 *  两行都**一行到底**（超了省略号）：卡片的头不该把内容挤没。 */
export function CardHead({ comp, theme, headAlign }: { comp: ReportComponent; theme: ReportTheme; headAlign?: ReportAlign }) {
  // 对齐的缺省来自**整份报表那一档**（`report.headAlign`，用户口径「统一设置对齐方式」）
  const head = headSpecOf(comp, headAlign ?? 'left')
  if (!head) return null
  const line = (text: string, style: CSSProperties) =>
    text ? <div style={{ ...style, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{text}</div> : null
  return (
    // 🔴 **撑满**（用户口径 2026-10-14：「组件中的整体样式要撑满」）：宽度必须显式 100% ——
    //    卡片的正文那一层在几个型里是 flex（kpi/表格…），不写这一句这块头会被**缩成内容宽**，
    //    于是 `text-align` 相对的是一个比卡片窄得多的盒子（居中看着没居中）。
    //    ⚠️ 行高/字号/那道缝取的是 `report-cell` 里那四个常量（与 HTML 面、长图面同一组数）——
    //    这一面自己写一套的话，「屏幕上 20px、导出去 18px」迟早会发生。
    <div style={{ flex: '0 0 auto', width: '100%', boxSizing: 'border-box', textAlign: head.align, marginBottom: HEAD_GAP }}>
      {/* 🔴 **大标题走主题的主色**（2026-10-16 用户：「走主色比较好看」）：`accentOf` ＝ 主题那套
          配色的第一色（KPI 的圈、进度条、标记条用的都是它）—— 于是标题跟着主题走，而且是**主色**那份。
          ⚠️ 小标题仍旧走 `page.muted`（它是标题下面的那行解释，不该跟主色抢）。 */}
      {line(head.title, { fontSize: 14, fontWeight: 600, lineHeight: `${HEAD_TITLE_H}px`, color: accentOf(theme) })}
      {line(head.subtitle, { fontSize: 12, lineHeight: `${HEAD_SUB_H}px`, color: theme.page.muted, marginTop: HEAD_SUB_GAP })}
    </div>
  )
}

/** 按类型分发到 kpi/table/compare/chart/text。**只读预览与布局编辑器共用**（编辑面上看到的就是导出的样子）。
 *
 *  包 memo 是给编辑器用的：拖动时整页跟着重渲，不 memo 的话每挪一格全场 ECharts 重画一遍。
 *  `comp`（来自那份 doc）、`state`（编辑器取一次数后不再换引用）、`theme`（模块级常量表里取的
 *  同一份对象）、`vars`（调用方按 `textVarsKey` 记忆出来的）四者在拖动中都稳定，所以 memo 真挡得住。 */
export const Cell = memo(function Cell({ comp, state, theme, vars, onColResize, onChartSplit, row, legendAlign }: CellProps) {
  const { t, i18n } = useTranslation()
  if (state?.loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
        <Spin size="small" />
      </div>
    )
  }
  if (state?.error) {
    return (
      <Typography.Text type="danger" style={{ fontSize: 12 }}>
        {t('ai.report.error')}：{state.error}
      </Typography.Text>
    )
  }
  const result = state?.result
  if (result && !result.ok) {
    return (
      <Typography.Text type="danger" style={{ fontSize: 12 }}>
        {t('ai.report.error')}：{result.markdown ?? result.message ?? result.category ?? ''}
      </Typography.Text>
    )
  }
  if (comp.type === 'text') return <TextCell comp={comp} vars={vars} theme={theme} />
  if (comp.type === 'image') return <ImageCell comp={comp} />
  if (comp.type === 'kpi') return <KpiCell comp={comp} result={result} theme={theme} />
  if (comp.type === 'table') return <TableCell comp={comp} result={result} theme={theme} onColResize={onColResize} />
  if (comp.type === 'compare') return <CompareCell comp={comp} result={result} theme={theme} />
  if (comp.type === 'chart') {
    const rows = result?.rows ?? []
    if (!rows.length) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('ai.report.empty')} />;
    // 第 4 个入参是图型**内置文字**的语言（日历的星期/月份名）：屏幕上这一面照当前界面语言走，
    // 与导出时那几面（都取筛选栏那份 locale）同值同源 —— 写 i18n.language 的兜底与 `reportFilterLabels` 同一句
    // ⚠️ 同上：有卡片头时先扣掉那一截（图是**定高**的，不像别的正文跟着盒子走）
    return <EChart option={chartOption(comp, result, theme, i18n.language || DEFAULT_LANG, { legendAlign, hoverFormat: true })} height={Math.max(0, cellHeight(comp.layout.h, row) - 40 - headPxOf(comp))} />
  }
  // 筛选器**不在这里画**：它那一格装的是真的 antd 控件（`ReportFilterBar`），由设计器那一层分派
  // （见 `ReportDesigner` 里 `comp.type === 'filter' && filter ? <ConfigProvider>…`）——那份分派要
  // 套一层跟着**报表主题**走的 antd 主题，而这一格只管报表自己的 DOM。
  // 所以这一支是**明确的空**，不是漏掉：真走到这里说明有人把筛选器交给了 `Cell`（下钻视图那条路）。
  if (comp.type === 'filter') return null
  // 窗口同理**不在这里画**：它是画布上的一层框（`PanelFrames`），排在所有格子下面——
  // 交给 `Cell` 只会得到一只空盒子，而那正是「窗口看着像一张空卡片」这个 bug 的来源。
  if (comp.type === 'panel') return null
  // 版式件 / 数据展示件 / 组合卡（2026-10-13）。四支的画法与 HTML 产物、PNG 长图同源
  // （判据都取自 `report-extra.ts`）。
  if (comp.type === 'divider') return <DividerCell comp={comp} theme={theme} />
  if (comp.type === 'heading') return <HeadingCell comp={comp} theme={theme} />
  // 空白占位**在这一层什么都没有**——它的全部本事就是占住这几个格子（与产物那边返回空串同义）。
  // 作者在画布上仍要看得见它：那一圈虚线 + 名字由**设计器那一层**补（`ReportDesigner` 里的
  // `SpacerGhost`），**不进 `Cell`**——那一层是四个渲染面共用的「编辑面上看到的就是导出的样子」，
  // 在这儿画一笔就是「产物里也长出一圈虚线」。
  if (comp.type === 'spacer') return null
  if (comp.type === 'progress') return <ProgressCell comp={comp} result={result} theme={theme} />
  if (comp.type === 'rank') return <RankCell comp={comp} result={result} theme={theme} />
  if (comp.type === 'metric_group') return <MetricGroupCell comp={comp} result={result} theme={theme} />
  if (comp.type === 'chart_table') return <ChartTableCell comp={comp} result={result} theme={theme} row={row} legendAlign={legendAlign} onChartSplit={onChartSplit} />
  // 穷尽守卫：新增组件类型时这里当场编译不过（见 `report-component-types.ts` 的说明）。
  assertExhaustive(comp.type)
  return null
})
