/** 设计器左栏：**加卡片**那一片（7 个组件 + 45 种图型）——报表这一族的**名单适配器**。
 *
 *  **机械不在这里**：一格一行的清单、顶上那只搜索框、那条不画的宽度尺（以及三个尺寸常量）都在
 *  `TilePalette` 里，三族共用一份（理由是那一份里写不出一个 `if (family === …)`，见它的文件头）。
 *  这一份只剩**报表那一层**：名单从哪儿来（`COMPONENT_TILES` / `CHART_FAMILIES`）、名字怎么翻
 *  （`ai.report.design.*`）、点一下回调谁（`onAdd(type, chartType?)`）、以及置灰的那一档。
 *
 *  **拆出来的那一刀是这么落的**（`docs/DOC-DECK-CANVAS-PLAN.md` §1）：报告这一族在这里只多出
 *  「族名要翻、图型要带 `chartType`、图片到顶要灰」三件事——都是报表自己的事；而排版、搜索、
 *  尺子是**看见的东西**，三族一个字都不该不一样。
 *
 *  **一行即新建**：点哪行就加哪种图型，没有「先选类型再放」那一步，也没有通用的「图表」按钮
 *  ——那会是同一件事的第二个入口（见 `report-chart-types.ts` 里 `COMPONENT_TILES` 那段）。
 *
 *  **这一片里没有「不是加」的那一行**：从前最底下钉着一行「数据源配置」（虚线大按钮），
 *  用户 2026-09-23 又把它**挪到右栏（配置面板）底部**去了——它本来也不在这条「往下放东西」的
 *  清单里，住在右栏更顺（见 `ReportDesigner` 里那一颗与它上面那段注释）。
 *
 *  **2026-09-26：这一片的字与图标加大了一档**（用户：「左侧组件面板字号和图标都加大」）——
 *  三个数（图标 18 / 字号 14 / 行高 26）现在住在 `TilePalette`，**不在 `ReportPanelKit.TEXT`
 *  或图标组件的默认值上**：那一套是右栏的刻度，改它等于顺手把右栏一起放大。 */
import { useMemo, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { ChartTypeIcon, iconColor } from './ChartTypeIcon'
import { ICON_W, TilePalette, type TileGroup } from './TilePalette'
import { CHART_FAMILIES, COMPONENT_TILES } from '../lib/report-chart-types'
import type { ReportChartType, ReportComponentType } from '../lib/office-client'

/** 左栏那一片。`onAdd` 收组件类型；图型那些行多带一个 `chartType`——45 行各自说清了自己是
 *  哪一种，点下去就该得到**那一种**，而不是一张默认柱状图再让用户去右栏找。 */
export function ReportPalette({
  imagesFull,
  onAdd,
  style,
}: {
  /** 整份文档的图片数到顶（`MAX_IMAGES`，T7）：图片块那一行置灰。**按整份数、不按这一页**
   *  ——那条上限管的是版本快照的体积（定义会被逐版复制），与图摆在哪一页无关。 */
  imagesFull?: boolean
  onAdd: (type: ReportComponentType, chartType?: ReportChartType) => void
  style?: CSSProperties
}) {
  const { t, i18n } = useTranslation()

  // 名字 → 那一行。两处各写一次是因为**两族的图标调用点得分开**（组件与图型各一处 `size={ICON_W}`，
  // `report-palette.spec.ts` 数着这两处：图标那一格的宽与字形拿到的尺寸必须是同一个数）。
  const groups: TileGroup[] = [
    {
      id: 'components',
      title: t('ai.report.design.palette.components'),
      rows: COMPONENT_TILES.map((type) => {
        // 图片块：整份报表的图数到顶时（`MAX_IMAGES`）这一行灰掉，理由得说出来（灰行本身不说话，
        // 置灰时挂一句 Tooltip）。**筛选器那一档置灰没有了**（2026-09-27）：一页可以摆好几格
        // （用户：「筛选器不要限制个数，一页中可以多个，这样可以满足在不同地方放置方便使用」），
        // 于是左栏再没有「这一种为什么不能再来一个」的第二处。
        // **「卡片数到顶」那一档更早就没有了**（2026-09-26）：组件总数不再封顶。
        const dup = !!imagesFull && type === 'image'
        return {
          id: type,
          label: t(`ai.report.design.palette.${type}`),
          icon: <ChartTypeIcon type={type} size={ICON_W} muted={dup} />,
          onPick: () => onAdd(type),
          disabled: dup,
          title: dup ? t('ai.report.design.palette.imageFull') : undefined,
          // 悬停提示的底色 = 这枚图标自己的颜色（用户口径 2026-10-09：「多彩文字提示，颜色配置和
          // 图标一样」）。**同一个 `iconColor`**，不另立一张表：两处各写一份，改族色时必漏一处。
          tipColor: iconColor(type),
        }
      }),
    },
    // 组件排在最前：指标卡/明细表/文本是**最常用的起始块**（报表多半是「先摆一张表再看要不要
    // 加图」），而图型有 45 行、占满一屏还多，把组件压在最底下等于每次都要先滚到底。
    ...CHART_FAMILIES.map(({ key, types }) => ({
      id: key,
      title: t(`ai.report.design.chartGroup.${key}`),
      rows: types.map((type) => ({
        id: type,
        label: t(`ai.report.design.chart.${type}`),
        icon: <ChartTypeIcon type={type} size={ICON_W} />,
        onPick: () => onAdd('chart', type),
        tipColor: iconColor(type),
      })),
    })),
  ]

  // 尺子上的名字：**全量**（不筛），语言一换跟着换。`useMemo` 只为打字时不重算——它只与语言有关，
  // 敲一个字不该把 52 个名字重算一遍（`t` 自己的身份不一定跟着语言变，所以两个都挂上）。
  const allNames = useMemo(
    () => [
      ...COMPONENT_TILES.map((type) => t(`ai.report.design.palette.${type}`)),
      ...CHART_FAMILIES.flatMap(({ types }) => types.map((type) => t(`ai.report.design.chart.${type}`))),
    ],
    [t, i18n.language],
  )

  return (
    <TilePalette
      groups={groups}
      names={allNames}
      searchPlaceholder={t('ai.report.design.palette.search')}
      emptyText={t('ai.report.design.palette.searchEmpty')}
      style={style}
    />
  )
}
