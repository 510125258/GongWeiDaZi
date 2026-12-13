/** 左栏磁贴与图型下拉上那枚小图标：**每种图型一个手绘字形**，一张 24×24 的网格。
 *
 *  为什么手绘而不是找一套图标库：这 45 种里绝大多数（百分比堆积条形、极坐标堆积、主题河流、
 *  和弦图、平行坐标……）在通用图标集里根本没有对应物，凑一套的结果是「柱状图与堆积柱状图
 *  长得一模一样」——而磁贴正是靠图标被认出来的。字形只求**一眼分得开**，不求形似。
 *
 *  颜色：**每族一个色相**（`FAMILY_COLOR`），所以左栏那 45 块不用读名字也能看出分组；组件用中性
 *  石板色——它不是图表，不该跟七族抢色相。置灰（`muted`）时退回 `currentColor`，由外层那圈
 *  disabled 态自己给灰。同一个字形里的深浅（`DIM`/`HALF`）仍只是「另一条系列」，不是第二种颜色。
 *
 *  `GLYPHS` 写成 `Record<ReportChartType | ComponentTile, …>`：协议新增一种图型而这里没表态，
 *  编译期当场报缺键——正是 `CHART_NEEDS` 用的那个手法。
 */
import type { ReactNode } from 'react'
import type { ReportChartType } from '../lib/office-client'
import { CHART_NEEDS, COMPONENT_TILES } from '../lib/report-chart-types'
import type { ChartFamily, ComponentTile } from '../lib/report-chart-types'

/** 磁贴图标能画的全部名字：45 种图型 + `COMPONENT_TILES` 那一档（第一百三十一轮起 14 块，
 *  版式件 / 数据展示件 / 组合卡各露过面）。`chart` 不在其中（它已摊成那 45 块）。
 *  **这一档的个数不在这里数**：`COMPONENT_TILES` 是唯一一份名单，抄一份数字过来只会
 *  在下一次加组件时变成一个说谎的注释。 */
export type ChartIconName = ReportChartType | ComponentTile

/** 族色取自报表默认主题（`business`）的系列配色——图标与它画出来的图是同一个色，认得出来。
 *  顺序上刻意把相邻族拉开：折线青、饼图琥珀、散点红、统计品红，四族不撞。 */
const FAMILY_COLOR: Record<ChartFamily, string> = {
  bar: '#1677ff',
  line: '#13c2c2',
  pie: '#faad14',
  xy: '#f5222d',
  polar: '#722ed1',
  flow: '#52c41a',
  stat: '#eb2f96',
}
/** 组件那一族的中性石板色。**导出**是因为左栏底边那行「数据源配置」也用它：那枚图标不是图型
 *  （不在 `GLYPHS` 里，走的是图标字体），可它在同一列里、同一份名单的末尾，颜色得同一条口径。 */
export const COMPONENT_COLOR = '#64748b'

const COMPONENT_SET = new Set<string>(COMPONENT_TILES)

/** 这枚图标该是什么颜色。图型按族取，组件走中性色。
 *
 *  **导出**是因为它同时是「这一格的颜色」那唯一一处口径（用户口径 2026-10-09：「多彩文字提示，
 * 颜色配置和图标一样」）—— 左栏磁贴的悬停提示（antd `Tooltip` 的 `color`）照着它上色，
 * 于是「提示的颜色 = 图标的颜色」由构造保证，而不是各写一张表再对齐。 */
export function iconColor(type: ChartIconName): string {
  return COMPONENT_SET.has(type) ? COMPONENT_COLOR : FAMILY_COLOR[CHART_NEEDS[type as ReportChartType].family]
}

/** 半透明那几档：同一块图标里区分「另一条系列 / 另一段」用，不是配色。 */
const DIM = 0.32
const HALF = 0.6
/** 填入色块时的公共属性——描边字形的属性在 `<svg>` 上统一给。 */
const SOLID = { fill: 'currentColor', stroke: 'none' } as const

const GLYPHS: Record<ChartIconName, ReactNode> = {
  // ---- 柱状 / 条形 ----
  bar: (
    <>
      <rect x="3.2" y="12" width="4.6" height="8.2" rx="1.1" {...SOLID} />
      <rect x="9.7" y="6.4" width="4.6" height="13.8" rx="1.1" {...SOLID} />
      <rect x="16.2" y="9.4" width="4.6" height="10.8" rx="1.1" {...SOLID} />
    </>
  ),
  h_bar: (
    <>
      <rect x="3.2" y="3.4" width="14.6" height="4.6" rx="1.1" {...SOLID} />
      <rect x="3.2" y="9.7" width="8.4" height="4.6" rx="1.1" {...SOLID} />
      <rect x="3.2" y="16" width="11.8" height="4.6" rx="1.1" {...SOLID} />
    </>
  ),
  stack_bar: (
    <>
      <rect x="3.6" y="13" width="6.6" height="7.2" rx="1.1" {...SOLID} />
      <rect x="3.6" y="4.6" width="6.6" height="6.8" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="13.8" y="10.4" width="6.6" height="9.8" rx="1.1" {...SOLID} />
      <rect x="13.8" y="4.6" width="6.6" height="4.2" rx="1.1" {...SOLID} opacity={DIM} />
    </>
  ),
  h_stack_bar: (
    <>
      <rect x="5.8" y="3.6" width="14.6" height="6.6" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="3.4" y="3.6" width="1.8" height="6.6" rx="0.9" {...SOLID} />
      <rect x="5.8" y="13.8" width="8.6" height="6.6" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="3.4" y="13.8" width="1.8" height="6.6" rx="0.9" {...SOLID} />
      <rect x="15.2" y="13.8" width="5.2" height="6.6" rx="1.1" {...SOLID} />
    </>
  ),
  percent_bar: (
    <>
      <path d="M3.2 4.2h17.6" strokeDasharray="2.6 2.4" opacity={HALF} />
      <rect x="3.6" y="8.6" width="6.6" height="11.6" rx="1.1" {...SOLID} />
      <rect x="3.6" y="4.6" width="6.6" height="3.4" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="13.8" y="12.2" width="6.6" height="8" rx="1.1" {...SOLID} />
      <rect x="13.8" y="4.6" width="6.6" height="7" rx="1.1" {...SOLID} opacity={DIM} />
    </>
  ),
  h_percent_bar: (
    <>
      <path d="M19.8 3.2v17.6" strokeDasharray="2.6 2.4" opacity={HALF} />
      <rect x="3.4" y="3.6" width="16.4" height="6.6" rx="1.1" {...SOLID} />
      <rect x="16.4" y="3.6" width="3.4" height="6.6" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="3.4" y="13.8" width="11.4" height="6.6" rx="1.1" {...SOLID} />
      <rect x="11.4" y="13.8" width="8.4" height="6.6" rx="1.1" {...SOLID} opacity={DIM} />
    </>
  ),
  pictorial_bar: (
    <>
      <path d="M6.6 3.6 10.3 11.4v9.4H2.9v-9.4Z" {...SOLID} />
      <path d="M17.4 7.2 21.1 14v6.8h-7.4V14Z" {...SOLID} />
    </>
  ),
  // 两个甘特共用「错落的两根横条」这个底，只差一处标注：至结束把**两端都标出来**
  // （起点与终点都是数据里的值），工期把**条长量出来**（长度本身是数据）。缺了这处
  // 标注两个图标就一模一样，而这两型的差别恰恰只在第二列怎么读。
  gantt_end: (
    <>
      <rect x="3.4" y="4" width="9.2" height="5.2" rx="1.1" {...SOLID} />
      <rect x="6.6" y="11.6" width="13.6" height="5.2" rx="1.1" {...SOLID} />
      <path d="M3.4 2.6v8M12.6 2.6v8M6.6 10.2v8M20.2 10.2v8" opacity={HALF} />
    </>
  ),
  gantt_duration: (
    <>
      <rect x="3.4" y="3.4" width="9.2" height="5.2" rx="1.1" {...SOLID} />
      <rect x="6.6" y="10.6" width="13.6" height="5.2" rx="1.1" {...SOLID} />
      <path d="M6.6 19.8h13.6" opacity={HALF} />
      <path d="M6.6 18.4v2.8M20.2 18.4v2.8" opacity={HALF} />
    </>
  ),

  // ---- 折线 / 面积 ----
  line: (
    <>
      <path d="M3.4 17.2 8.2 10.6l4.2 3.4 8.2-8.4" />
      <circle cx="3.4" cy="17.2" r="1.5" {...SOLID} />
      <circle cx="8.2" cy="10.6" r="1.5" {...SOLID} />
      <circle cx="12.4" cy="14" r="1.5" {...SOLID} />
      <circle cx="20.6" cy="5.6" r="1.5" {...SOLID} />
    </>
  ),
  step_line: (
    <>
      <path d="M3.4 18.6h4.4v-5.2h4.4V8h4.4V4.4h4" />
      <circle cx="3.4" cy="18.6" r="1.5" {...SOLID} />
      <circle cx="20.6" cy="4.4" r="1.5" {...SOLID} />
    </>
  ),
  stack_line: (
    <>
      <path d="M3.4 13.2 8.2 9.8l4.2 2 8.2-5" opacity={DIM} />
      <path d="M3.4 18.8 8.2 15.6l4.2 2 8.2-5.2" />
    </>
  ),
  area: (
    <>
      <path d="M3.4 15.6 8.2 9.6l4.2 3.4 8.2-6.6v14H3.4Z" {...SOLID} opacity={DIM} />
      <path d="M3.4 15.6 8.2 9.6l4.2 3.4 8.2-6.6" />
    </>
  ),
  stack_area: (
    <>
      <path d="M3.4 12.4 8.2 9.4l4.2 2.4 8.2-3.4v12.2H3.4Z" {...SOLID} opacity={0.2} />
      <path d="M3.4 12.4 8.2 9.4l4.2 2.4 8.2-3.4" opacity={HALF} />
      <path d="M3.4 17.8 8.2 16.2l4.2 1.2 8.2-2.4" />
      <path d="M3.4 20.6h17.6" />
    </>
  ),
  combo: (
    <>
      <rect x="4.4" y="13.6" width="4.2" height="7" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="15.4" y="10.6" width="4.2" height="10" rx="1.1" {...SOLID} opacity={DIM} />
      <path d="M3.4 15.2 9.8 8.6l4.2 4.4 6.6-7.6" />
    </>
  ),
  // ---- 柱族那六种的「显示折线」版（2026-09-26 用户：「加上各自保形」）----
  // 手法与上面那枚 `combo` 完全一样：**基型的形状压半档、上面压一条实线**。于是这六枚与各自的
  // 基型一眼分得开（多一条线），彼此之间也分得开（条的方向 / 堆叠 / 百分比刻度 / 三角形照旧）。
  h_combo: (
    <>
      <rect x="3.2" y="3.4" width="14.6" height="4.6" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="3.2" y="9.7" width="8.4" height="4.6" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="3.2" y="16" width="11.8" height="4.6" rx="1.1" {...SOLID} opacity={DIM} />
      <path d="M3.6 18.2 8.4 12l4.6 4.4 7-8.6" />
    </>
  ),
  stack_combo: (
    <>
      <rect x="3.6" y="13" width="6.6" height="7.2" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="3.6" y="4.6" width="6.6" height="6.8" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="13.8" y="10.4" width="6.6" height="9.8" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="13.8" y="4.6" width="6.6" height="4.2" rx="1.1" {...SOLID} opacity={DIM} />
      <path d="M3.4 15.6 9.6 9.2l4.4 4.6 6.6-7.4" />
    </>
  ),
  h_stack_combo: (
    <>
      <rect x="5.8" y="3.6" width="13" height="6.6" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="3.4" y="3.6" width="1.8" height="6.6" rx="0.9" {...SOLID} opacity={DIM} />
      <rect x="5.8" y="13.8" width="8.6" height="6.6" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="3.4" y="13.8" width="1.8" height="6.6" rx="0.9" {...SOLID} opacity={DIM} />
      <path d="M4.4 16.4 9.6 8.6l4.6 5.2 5.4-8" />
    </>
  ),
  percent_combo: (
    <>
      <path d="M3.2 4.2h17.6" strokeDasharray="2.6 2.4" opacity={HALF} />
      <rect x="3.6" y="8.6" width="6.6" height="11.6" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="3.6" y="4.6" width="6.6" height="3.4" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="13.8" y="12.2" width="6.6" height="8" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="13.8" y="4.6" width="6.6" height="7" rx="1.1" {...SOLID} opacity={DIM} />
      <path d="M3.4 16.8 9.6 11l4.4 3.6 6.6-9.2" />
    </>
  ),
  h_percent_combo: (
    <>
      <path d="M19.8 3.2v17.6" strokeDasharray="2.6 2.4" opacity={HALF} />
      <rect x="3.4" y="3.6" width="16.4" height="6.6" rx="1.1" {...SOLID} opacity={DIM} />
      <rect x="3.4" y="13.8" width="11.4" height="6.6" rx="1.1" {...SOLID} opacity={DIM} />
      <path d="M4.2 17.6 9.6 10.4l4.6 4.4 5-8.2" />
    </>
  ),
  pictorial_combo: (
    <>
      <path d="M6.6 5.4 9.4 11.6v7.6H3.8v-7.6Z" {...SOLID} opacity={DIM} />
      <path d="M16.6 9 19.4 15.2v4h-5.6v-4Z" {...SOLID} opacity={DIM} />
      <path d="M3.6 16.4 9.6 9.6l4.6 4.6 6.4-8.4" />
    </>
  ),

  // ---- 饼 / 占比 ----
  pie: (
    <>
      {/* 环形（donut）：粗描边的圆圈 + 一段更实的弧 */}
      <circle cx="12" cy="12" r="6.8" strokeWidth={5.6} opacity={DIM} />
      <path d="M12 5.2a6.8 6.8 0 0 1 6.8 6.8" strokeWidth={5.6} />
    </>
  ),
  pie_plain: (
    <>
      <circle cx="12" cy="12" r="8.4" {...SOLID} opacity={DIM} />
      <path d="M12 12V3.6A8.4 8.4 0 0 1 20.26 14.9Z" {...SOLID} />
    </>
  ),
  rose: (
    <>
      <ellipse cx="12" cy="7.4" rx="3.2" ry="4.6" {...SOLID} opacity={DIM} />
      <ellipse cx="16.6" cy="12" rx="4.6" ry="3.2" {...SOLID} opacity={DIM} />
      <ellipse cx="12" cy="16.6" rx="3.2" ry="4.6" {...SOLID} opacity={DIM} />
      <ellipse cx="7.4" cy="12" rx="4.6" ry="3.2" {...SOLID} />
      <circle cx="12" cy="12" r="1.9" {...SOLID} />
    </>
  ),
  funnel: (
    <>
      <path d="M3.4 4.4h17.2l-3.6 4.2H7Z" {...SOLID} />
      <path d="M7.6 10.6h8.8l-2.6 4h-3.6Z" {...SOLID} opacity={HALF} />
      <path d="M10.6 16.6h2.8l-1 4h-.8Z" {...SOLID} opacity={DIM} />
    </>
  ),
  gauge: (
    <>
      <path d="M3.6 17.4a8.4 8.4 0 1 1 16.8 0" />
      <path d="M12 17.4 16.6 10.8" />
      <circle cx="12" cy="17.4" r="1.6" {...SOLID} />
    </>
  ),

  // ---- 散点 / 分布 ----
  scatter: (
    <>
      <circle cx="6" cy="16.4" r="2" {...SOLID} />
      <circle cx="8.4" cy="8.4" r="2" {...SOLID} />
      <circle cx="12.4" cy="13.4" r="2" {...SOLID} />
      <circle cx="15" cy="5.6" r="2" {...SOLID} />
      <circle cx="18.6" cy="17.4" r="2" {...SOLID} />
    </>
  ),
  bubble: (
    <>
      <circle cx="8" cy="14.6" r="5.2" {...SOLID} opacity={DIM} />
      <circle cx="17.2" cy="8.4" r="3.4" {...SOLID} opacity={HALF} />
      <circle cx="17.6" cy="18" r="2.2" {...SOLID} />
    </>
  ),
  effect_scatter: (
    <>
      <circle cx="12" cy="12" r="3" {...SOLID} />
      <circle cx="12" cy="12" r="6.6" opacity={HALF} />
      <circle cx="12" cy="12" r="9.6" opacity={0.22} />
    </>
  ),
  heatmap: (
    <>
      {(
        [
          [2.6, 2.6, 0.22],
          [8.6, 2.6, 0.5],
          [14.6, 2.6, 0.85],
          [2.6, 8.6, 0.5],
          [8.6, 8.6, 1],
          [14.6, 8.6, 0.38],
          [2.6, 14.6, 0.85],
          [8.6, 14.6, 0.38],
          [14.6, 14.6, 0.66],
        ] as [number, number, number][]
      ).map(([x, y, o], i) => (
        <rect key={i} x={x} y={y} width="5.8" height="5.8" rx="1.1" {...SOLID} opacity={o} />
      ))}
    </>
  ),
  calendar: (
    <>
      {/* 两只挂环 + 顶上那条标题栏：日历字形靠这两样与「表格」分开 */}
      <path d="M7.6 3.4v3.2M16.4 3.4v3.2" opacity={0.55} />
      <rect x="2.8" y="5.6" width="18.4" height="14.8" rx="2.2" opacity={0.34} />
      <path d="M2.8 10.2h18.4" strokeWidth={2.2} opacity={0.7} />
      {/* 格子：深浅不一，正是「一格一个色阶值」 */}
      <rect x="5.6" y="12.4" width="3.4" height="3.2" rx="0.9" {...SOLID} opacity={DIM} />
      <rect x="10.2" y="12.4" width="3.4" height="3.2" rx="0.9" {...SOLID} />
      <rect x="14.8" y="12.4" width="3.4" height="3.2" rx="0.9" {...SOLID} opacity={DIM} />
      <rect x="5.6" y="17.2" width="3.4" height="1.8" rx="0.9" {...SOLID} opacity={HALF} />
      <rect x="10.2" y="17.2" width="3.4" height="1.8" rx="0.9" {...SOLID} opacity={DIM} />
      <rect x="14.8" y="17.2" width="3.4" height="1.8" rx="0.9" {...SOLID} opacity={HALF} />
    </>
  ),
  matrix: (
    <>
      {/* 顶上与左边那两排是**表头**（半透明）——矩阵与热力图的差别就在这儿，不画表头两个字形就一样了 */}
      <rect x="8" y="3" width="5.4" height="4" rx="0.9" {...SOLID} opacity={HALF} />
      <rect x="14.6" y="3" width="5.4" height="4" rx="0.9" {...SOLID} opacity={HALF} />
      <rect x="2.8" y="8.2" width="4" height="5.4" rx="0.9" {...SOLID} opacity={HALF} />
      <rect x="2.8" y="14.8" width="4" height="5.4" rx="0.9" {...SOLID} opacity={HALF} />
      <rect x="8" y="8.2" width="5.4" height="5.4" rx="0.9" {...SOLID} opacity={0.22} />
      <rect x="14.6" y="8.2" width="5.4" height="5.4" rx="0.9" {...SOLID} opacity={0.85} />
      <rect x="8" y="14.8" width="5.4" height="5.4" rx="0.9" {...SOLID} opacity={0.55} />
      <rect x="14.6" y="14.8" width="5.4" height="5.4" rx="0.9" {...SOLID} opacity={0.38} />
    </>
  ),

  // ---- 极坐标 / 雷达 ----
  polar_bar: (
    <>
      <circle cx="12" cy="12" r="3.6" opacity={DIM} />
      <path
        d="M12 8.4V3.6M15.12 10.2 19.36 7.76M15.12 13.8 19.36 16.24M12 15.6v4.8M8.88 13.8 4.64 16.24M8.88 10.2 4.64 7.76"
        strokeWidth={2.6}
      />
    </>
  ),
  polar_stack_bar: (
    <>
      <circle cx="12" cy="12" r="3.6" opacity={DIM} />
      {/* 每根柱子分两段（半透明那段是另一条系列），跟直角坐标那几种堆叠同一个约定 */}
      <path
        d="M12 8.4V6M15.12 10.2 17.2 9M15.12 13.8 17.2 15M12 15.6V18M8.88 13.8 6.8 15M8.88 10.2 6.8 9"
        strokeWidth={2.6}
      />
      <path
        d="M12 6V3.6M17.2 9 19.36 7.76M17.2 15 19.36 16.24M12 18v2.4M6.8 15 4.64 16.24M6.8 9 4.64 7.76"
        strokeWidth={2.6}
      />
    </>
  ),
  radar: (
    <>
      <path d="M12 3.6 19.36 7.8v8.4L12 20.4 4.64 16.2V7.8Z" opacity={DIM} />
      <path d="M12 3.6V12M19.36 7.8 12 12M19.36 16.2 12 12M12 20.4V12M4.64 16.2 12 12M4.64 7.8 12 12" opacity={0.22} />
      <path d="M12 5.4 17.6 9.6v6.2L12 18.8 6.6 15.4V9.4Z" {...SOLID} opacity={DIM} />
    </>
  ),

  // ---- 层级 / 流向 ----
  treemap: (
    <>
      <rect x="3.4" y="4" width="10" height="9.4" rx="1.1" {...SOLID} opacity={0.8} />
      <rect x="3.4" y="14.6" width="10" height="5.4" rx="1.1" {...SOLID} opacity={0.8} />
      <rect x="14.6" y="4" width="6" height="6.4" rx="1.1" {...SOLID} opacity={0.42} />
      <rect x="14.6" y="11.6" width="6" height="8.4" rx="1.1" {...SOLID} opacity={0.42} />
    </>
  ),
  sunburst: (
    <>
      <path d="M12 3.4a8.6 8.6 0 0 1 7.44 4.3" strokeWidth={2.6} />
      <path d="M12 3.4a8.6 8.6 0 0 0-8.6 8.6" strokeWidth={2.6} opacity={DIM} />
      <path d="M12 6.6a5.4 5.4 0 0 1 4.68 2.7" strokeWidth={2.6} opacity={0.72} />
      <path d="M12 6.6a5.4 5.4 0 0 0-5.4 5.4" strokeWidth={2.6} opacity={DIM} />
      <circle cx="12" cy="12" r="2.3" {...SOLID} />
    </>
  ),
  tree: (
    <>
      <path d="M6.6 12h2.6M9.2 6.4v11.2M9.2 6.4h3.6M9.2 12h3.6M9.2 17.6h3.6" opacity={HALF} />
      <circle cx="4.6" cy="12" r="2.2" {...SOLID} />
      <circle cx="14.8" cy="6.4" r="2.2" {...SOLID} />
      <circle cx="14.8" cy="12" r="2.2" {...SOLID} />
      <circle cx="14.8" cy="17.6" r="2.2" {...SOLID} />
    </>
  ),
  sankey: (
    <>
      <rect x="3.2" y="3.8" width="2.8" height="6.4" rx="1.1" {...SOLID} />
      <rect x="3.2" y="12.4" width="2.8" height="7.8" rx="1.1" {...SOLID} opacity={HALF} />
      <rect x="18" y="3.8" width="2.8" height="9.6" rx="1.1" {...SOLID} opacity={HALF} />
      <rect x="18" y="15.6" width="2.8" height="4.6" rx="1.1" {...SOLID} opacity={DIM} />
      <path d="M6 5.6c5.4 0 6.6 2.4 12 2.4M6 9.4c5.4 0 6.6 6.4 12 6.4M6 16c5.4 0 6.6 1.8 12 1.8" opacity={0.45} strokeWidth={1.5} />
    </>
  ),
  graph: (
    <>
      <path d="M7 7 12 12M17 6 12 12M12 12v6M12 12 5.4 17" opacity={0.45} />
      <circle cx="7" cy="7" r="2.3" {...SOLID} />
      <circle cx="17" cy="6" r="2.3" {...SOLID} />
      <circle cx="12" cy="12" r="2.8" {...SOLID} />
      <circle cx="12" cy="18" r="2.3" {...SOLID} />
      <circle cx="5.4" cy="17" r="2.3" {...SOLID} />
    </>
  ),
  chord: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M6.2 6.4c3.8 2.4 7.8 6.6 9.8 10.6M17.8 6.4c-3.8 2.4-7.8 6.6-9.8 10.6" opacity={HALF} />
    </>
  ),
  theme_river: (
    <>
      <path d="M3 7.6c3-2.2 6 2.2 9 0s6-2.2 9 0" />
      <path d="M3 12.4c3-2.2 6 2.2 9 0s6-2.2 9 0" opacity={HALF} />
      <path d="M3 17.2c3-2.2 6 2.2 9 0s6-2.2 9 0" opacity={DIM} />
    </>
  ),

  // ---- 统计 / 专业 ----
  candlestick: (
    <>
      <path d="M8 3.4v17.2M16.4 4.4v15.2" opacity={0.5} />
      <rect x="5.4" y="7.4" width="5.2" height="8.6" rx="0.9" {...SOLID} opacity={DIM} />
      <rect x="13.8" y="9.6" width="5.2" height="6.4" rx="0.9" {...SOLID} />
    </>
  ),
  boxplot: (
    <>
      <path d="M12 3.4v3.4M12 17.6v3M7 5.6h10M7 18.8h10" />
      <rect x="7" y="8" width="10" height="9.2" rx="1" {...SOLID} opacity={DIM} />
      <path d="M7 12.6h10" />
    </>
  ),
  parallel: (
    <>
      <path d="M5.4 3.6v16.8M12 3.6v16.8M18.6 3.6v16.8" opacity={0.4} />
      <path d="M5.4 9.2 12 6.4l6.6 4.6" />
      <path d="M5.4 15.6 12 12.2l6.6 8" opacity={HALF} />
    </>
  ),

  // ---- 组件 ----
  kpi: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2.6" opacity={0.3} />
      <path d="M7 11h7.4" strokeWidth={3} />
      <path d="M7 15.4h10.4" strokeWidth={1.4} opacity={HALF} />
    </>
  ),
  table: (
    <>
      <rect x="3" y="4.6" width="18" height="14.8" rx="2.2" opacity={0.34} />
      <path d="M3 9.6h18" strokeWidth={2.2} opacity={0.7} />
      <path d="M3 14.4h18M9.8 9.6v9.8M15 9.6v9.8" opacity={0.45} />
    </>
  ),
  compare: (
    <>
      {/* 一对柱子 = 一次对比：半透明那根是「对照」、实心那根是「本期」。**成对**是与 `bar`
         唯一一眼分得开的特征（那边是三根散开的柱子）。 */}
      <rect x="3.2" y="11.8" width="3.4" height="8.4" rx="1" {...SOLID} opacity={DIM} />
      <rect x="7.4" y="6.8" width="3.4" height="13.4" rx="1" {...SOLID} />
      <rect x="13.4" y="13.6" width="3.4" height="6.6" rx="1" {...SOLID} opacity={DIM} />
      <rect x="17.6" y="16.4" width="3.4" height="3.8" rx="1" {...SOLID} />
      {/* 顶上那两个小箭头是涨 / 跌——对比卡上最先被看见的东西，所以字形里也给它第一位 */}
      <path d="M6.3 4.6 9 2.2l2.7 2.4Z" {...SOLID} />
      <path d="M16.5 2.2h5.4l-2.7 2.4Z" {...SOLID} />
    </>
  ),
  text: (
    <>
      <path d="M4.6 6.4h14.8" strokeWidth={2.6} />
      <path d="M4.6 11.4h14.8M4.6 15.6h14.8M4.6 19.4h8.4" opacity={HALF} />
    </>
  ),
  image: (
    <>
      {/* 一只相框 + 里面那道山脊与太阳 = 「一张图」。**框线画实**（不半透明）：图片块的四条边
          就是画布上能被看见的那四条，而它与 `table` 那只网格框一眼要分得开——差别在框里的东西。 */}
      <rect x="3" y="4.6" width="18" height="14.8" rx="2.2" />
      <path d="M4.4 17.2 9 11.6l3.6 4.4 2.6-2.8 4.4 4.8" opacity={HALF} />
      <circle cx="15.6" cy="8.6" r="1.7" {...SOLID} />
    </>
  ),
  filter: (
    <>
      <path d="M3.6 7.4h16.8M3.6 12h16.8M3.6 16.6h16.8" opacity={0.45} />
      <circle cx="9" cy="7.4" r="2.3" {...SOLID} />
      <circle cx="15.4" cy="12" r="2.3" {...SOLID} />
      <circle cx="7.6" cy="16.6" r="2.3" {...SOLID} />
    </>
  ),
  panel: (
    <>
      {/* 一只外框 + 紧贴顶边那条**标题栏分隔线** + 内容区里两块小方块 = 「框里装着东西」。
          与 `table`（框里是网格）、`image`（框里是山与太阳）一眼分得开：这里框里是**别的卡片**，
          而且顶上那条线是窗口独有的（它把标题栏从内容区里划出来）。 */}
      <rect x="3" y="4.2" width="18" height="15.6" rx="2.2" />
      <path d="M3 8.8h18" opacity={0.7} />
      <rect x="5.8" y="11.6" width="5.4" height="5.8" rx="1" {...SOLID} opacity={DIM} />
      <rect x="12.8" y="11.6" width="5.4" height="5.8" rx="1" {...SOLID} opacity={DIM} />
    </>
  ),

  // ---- 版式件（2026-10-13，第一百三十一轮）----
  // 三个都是「不取数、只管版面」，所以字形里**一处数据都不画**（没有柱子、没有折线）——
  // 那是它们与前面那些卡片唯一一眼分得开的地方。
  divider: (
    <>
      {/* 一条实横线 ＋ 一条虚竖线：`divider.dir` 那两档都在字形里（横是缺省，画实）。
          与 `text`（四条等长的字行）分得开的正是「只有这一条线」。 */}
      <path d="M2.8 12h18.4" strokeWidth={2.4} />
      <path d="M12 3.4v17.2" strokeDasharray="2.4 2.4" opacity={HALF} />
    </>
  ),
  heading: (
    <>
      {/* 左边那道竖条（主色，实心）＋ 右边一行字：这正是标题条的长相，也把
          `text`（满宽的四条字行、没有竖条）一眼分开。底下那条细线就是 `rule` 那一档。 */}
      <rect x="3.2" y="5.4" width="2.2" height="5.6" rx="1.1" {...SOLID} />
      <path d="M7.8 8.2h13" strokeWidth={2.6} />
      <path d="M3.2 15.4h17.6" strokeWidth={1.2} opacity={HALF} />
    </>
  ),
  spacer: (
    <>
      {/* 一只**空**的虚框：占位这一档的全部意思就是「这儿留一块白」。
          虚线也把它与 `panel` 那只实框分开（那边框里还装着两块小卡片）。 */}
      <rect x="3.4" y="6.4" width="17.2" height="11.2" rx="2.2" strokeDasharray="3.2 2.6" opacity={HALF} />
    </>
  ),

  // ---- 数据展示件 ----
  progress: (
    <>
      {/* 一条槽 ＋ 里面一段填充 ＋ 末端一颗圆头：槽是满格、填充是当前值。**一根条**是它与
          `h_bar`（三根各自独立的横条）的差别。右边那条竖刻度就是 `target`。 */}
      <rect x="3" y="9" width="18" height="6" rx="3" opacity={0.3} />
      <rect x="3" y="9" width="10.4" height="6" rx="3" {...SOLID} />
      <path d="M16.6 6.2v11.6" strokeWidth={2} opacity={HALF} />
    </>
  ),
  rank: (
    <>
      {/* 三行，**每行最前面一个小方块**（那是名次那一列）＋ 后面一条越来越短的条。
          与 `h_bar` 分得开的正是这两列：那边每条都从同一条左缘起、前面没有名次格。 */}
      <rect x="3.2" y="4.4" width="2.8" height="2.8" rx="0.9" {...SOLID} />
      <rect x="7.4" y="4.4" width="13.4" height="2.8" rx="1.2" {...SOLID} />
      <rect x="3.2" y="10.6" width="2.8" height="2.8" rx="0.9" {...SOLID} opacity={HALF} />
      <rect x="7.4" y="10.6" width="9.6" height="2.8" rx="1.2" {...SOLID} opacity={HALF} />
      <rect x="3.2" y="16.8" width="2.8" height="2.8" rx="0.9" {...SOLID} opacity={HALF} />
      <rect x="7.4" y="16.8" width="5.8" height="2.8" rx="1.2" {...SOLID} opacity={HALF} />
    </>
  ),
  metric_group: (
    <>
      {/* 三只**各自独立**的小方块排一排，每只里面一粗一细两行（值 / 标签）。
          没有外框是它与 `panel` 的差别（那边是一整只框把里面的卡片圈起来）。 */}
      {[3, 9.4, 15.8].map((x) => (
        <g key={x}>
          <rect x={x} y="6" width="5.2" height="12" rx="1.6" opacity={0.3} />
          <path d={`M${x + 1.3} 10.4h2.6`} strokeWidth={2.4} />
          <path d={`M${x + 1.3} 14.2h2.6`} strokeWidth={1.2} opacity={HALF} />
        </g>
      ))}
    </>
  ),
  chart_table: (
    <>
      {/* 上半三根柱子、下半一个网格：这张卡就是「一条查询画两块」，所以字形也照那个分法画
          ——一分为二的横切面本身就是它的辨识度（别的卡片里没有第二种东西）。 */}
      <rect x="4.2" y="8.4" width="3.4" height="3.4" rx="1" {...SOLID} />
      <rect x="9.4" y="5.4" width="3.4" height="6.4" rx="1" {...SOLID} />
      <rect x="14.6" y="9.6" width="3.4" height="2.2" rx="1" {...SOLID} />
      <path d="M3.4 13.6h17.2" opacity={0.6} />
      <path d="M3.4 17.6h17.2M3.4 20.4h17.2M9 13.6v7.2M15 13.6v7.2" opacity={0.4} />
    </>
  ),
}

/** 左栏磁贴上那枚图标。`size` 按磁贴的排版给，字形本身不随尺寸变粗变细（描边是绝对值）。
 *  `muted` 给置灰磁贴用（卡片到顶、筛选器已有）：那时不表态，色由外层 disabled 态给。 */
export function ChartTypeIcon({ type, size = 22, muted }: { type: ChartIconName; size?: number; muted?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
      style={muted ? { display: 'block' } : { display: 'block', color: iconColor(type) }}
    >
      {GLYPHS[type]}
    </svg>
  )
}
