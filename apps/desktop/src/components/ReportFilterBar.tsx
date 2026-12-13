/** 报表级筛选栏：题目 + 每条筛选器一颗控件，**与导出件里那条同形**。
 *
 *  两个落点，同一份标记，**都在舞台上**（2026-09-27 起）：
 *  - **页面上的筛选器格子**（`type:'filter'` 那一块，缺省那一档）：壳由外面那层卡片给；
 *  - **窗口的标题栏**（`panel.filters` 列上的那几条）：传 `head`，位置由 `.pnl-h` 那一圈定。
 *
 *  从前还有第三个落点——**画布/正文上方那条回落栏**（整份文档没有筛选器格子时自动出，给存量
 *  报表用），自带卡片外壳。2026-09-27 用户判它「应该是老代码遗留，彻底清除」，连同 `bare` 那条
 *  自带壳的分支一起没了：**文档级 `filters` 没有落脚点就存不下去**（sidecar 的 `FILTER_NO_CELL`），
 *  所以「没格子又要画一条」这件事从此不存在。
 *
 *  「所见即所得」在这里落成一句实话：设计器里看到的这条，就是读者打开产物时看到的那条。取数那头
 *  不同（设计器走 DuckDB 逐组件重查，产物走内嵌的 cube 归并），控件这一层是同一个形状、同一套
 *  `lib/report-filters.ts` 的编译规则。
 *
 *  **这条栏只做运行态**：增删改全在右栏的 `ReportFilterPanel` 里。从前管理与运行挤在这一个组件
 *  里，于是编辑弹窗里长出第二颗「值」下拉——栏里那颗编的是「现在选着什么」，弹窗里那颗编的是
 *  「下次打开预选什么」，两颗长得一模一样而意思完全不同。分开之后这条栏不再知道「源」与
 *  「字段候选」这回事，也就没有可混的地方。
 *
 *  它因此**编辑态与预览态一模一样**（从前预览态要传 `readOnly` 把编辑入口收走），也就没有
 *  两个模式各渲染一份、改一处忘一处的余地。
 */
import { Space } from 'antd'
import { useTranslation } from 'react-i18next'
import type { DimensionKind, ReportAlign, ReportFilter, ReportVAlign } from '../lib/office-client'
import type { ReportTheme } from '../lib/report-theme'
import type { FilterState, FilterValue } from '../lib/report-filters'
import { filterOpOf } from '../lib/report-filters'
import { ValueControl } from './ReportFilterValueControl'

export interface ReportFilterBarProps {
  /** **整份文档的 `filters`**（两个落点共用这一份清单，各自再按需要取子集：格子画全部，
   *  窗口标题栏按 `panel.filters` 取）。空 ⟺ 文档里一条筛选器都没有。 */
  filters: readonly ReportFilter[]
  state: FilterState
  /** 字段名 → 该字段去重后的取值（各份源的并集）。缺的字段就是还没取到，控件退化成只显示当前选择。 */
  options: Record<string, FilterValue[]>
  /** 字段名 → 类型/日期轴单位。**只用来定日期选择器的粒度**（月轴月选择器、年轴年选择器）；
   *  缺省 = 一律按日，与右栏面板那边的口径一致。 */
  dimensionKinds?: Record<string, DimensionKind>
  /** 长在**窗口标题栏**上那一条（`panel.filters`，2026-09-25，方案 §3.2）；不传就是**页面上的
   *  筛选器格子**（`type:'filter'` 那一块，缺省那一档）。
   *
   *  两档**都不画外圈**：两个落点都长在舞台上、背后都有别人画好的框——格子那层壳是
   *  `ReportCard`（它还得管选中环与四角手柄，壳必须留在外面），标题栏那层是 `.pnl-h`。
   *  这一支只管**内容**：一行、可换行、撑满。
   *  （从前还有第三档：画布/正文上方那条**回落栏**，自带卡片外壳。2026-09-27 用户判它
   *  「老代码遗留，彻底清除」，那条分支连同 `bare` 这个开关一起删了——现在「要壳」这件事
   *  在组件里不存在，**两个落点就是全部**。）
   *
   *  标题栏这一档另有三处不同，每一处都对着产物那份 `panelFilterBarHtml`：
   *  - **不出题目**：窗口自己那枚标题就在左边，再来一句「筛选」是重复；
   *  - **不出空态那句**：`panel.filters` 空着时设计器根本不画这条（见 `PanelBox`），
   *    所以走到这里必然至少有一条——真到了空的那一步，「去右栏加一条」也不是这一栏的出路；
   *  - **不换行**：产物那边 `.pnl-h > .fbar` 是 `nowrap`（标题栏定高，换行出来的那截会被吃掉），
   *    设计器要跟着不换行，否则「所见即所得」在这儿就断了。 */
  head?: boolean
  /** 那排控件在格子里怎么摆（画布与产物两处同一套取值，见 `filterStyle`）。
   *  **只在格子那一档有意义**：标题栏那一档的位置由 `.pnl-h` 定，没有可摆的余地。
   *  缺省时就是「靠左 + 居中」——加这两个字段之前的样子。 */
  align?: ReportAlign
  valign?: ReportVAlign
  theme: ReportTheme
  onState: (next: FilterState) => void
}

export function ReportFilterBar({ filters, state, options, dimensionKinds, head, align, valign, theme, onState }: ReportFilterBarProps) {
  const { t, i18n } = useTranslation()
  // 这次新加的那句在非 zh 语言包里还没有（翻译 job 没跑），拉不到会显示成键名
  const zh = (i18n.language || 'zh-CN').toLowerCase().startsWith('zh')
  /** 垂直摆放：**auto 外边距**，与产物那边 `.cell.fcell.v-*` 用的是同一招。
   *
   *  为什么不是 `alignContent`：内容比格子高时（一行摆不下、控件换行）它会把上面那一截推到
   *  起点之外，而容器的 `overflow: auto` **滚不回来**——经典的 flexbox 坑。症状是选了「底」
   *  反而看着像贴了顶。auto 外边距在有富余时一样把内容推到位，溢出时按规范退化成 0，
   *  内容照旧从顶上开始、能滚。 */
  const push =
    valign === 'top' ? { marginBottom: 'auto' } : valign === 'bottom' ? { marginTop: 'auto' } : { marginBlock: 'auto' }
  const bar = (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: head ? 'nowrap' : 'wrap',
        gap: 10,
        // 一行里的 items 归 `justifyContent`；垂直位置归 `push`（见上）。
        // 三档缺省都落在今天那一支上（靠左 / 居中），所以没写过 `filterStyle` 的报表
        // 与加这个字段之前逐像素相同。
        justifyContent: align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'flex-start',
        // **自己不垫内边距**：格子那圈 inset 由卡片给（与产物 `.cell.fcell > .fbar { padding: 0 }`
        // 同一个算法）——两面各垫一层的话，紧凑档（1 行）的余量就对不上，一边能动一边不能。
        // 标题栏那一档同理：那一圈由 `.pnl-h` 那边给（产物是 `.pnl-h > .fbar` 的 `padding-right`）。
        padding: 0,
        ...push,
      }}
    >
      {head ? null : <span style={{ fontSize: 12, color: theme.page.muted, whiteSpace: 'nowrap' }}>{t('ai.report.filter.title')}</span>}

      {/* 一条筛选器都没有时格子不能塌成一条空栏——那时说的不是「这里什么都没有」，而是
          「怎么让它有东西」：入口在右栏（选中这个格子就出）。
          **空只有一种**（2026-09-27）：格子一律画整份清单（被窗口标题栏列上的也画），所以
          「空」⟺ 文档里一条筛选器都没有。昨天那一档「筛选器都摆在本页窗口的标题栏上」那句
          提示随「一律都画」一起作废——那句话现在永远是假话（键也从两份语言包里删了）。
          **标题栏那一档不适用**（见 `head`）：那里空着就不画这条栏。 */}
      {head || filters.length ? null : (
        <span style={{ fontSize: 12, color: theme.page.muted }}>
          {t('ai.report.filter.empty', { defaultValue: zh ? '还没有筛选器，在右栏添加' : 'No filters yet — add one in the right panel' })}
        </span>
      )}

      {filters.map((f) => (
        <Space key={f.id} size={6}>
          <span style={{ fontSize: 12, color: theme.page.text, whiteSpace: 'nowrap' }}>{f.label}</span>
          <ValueControl
            control={f.control}
            values={options[f.field] ?? []}
            value={state[f.id]}
            onChange={(next) => onState({ ...state, [f.id]: next })}
            placeholder={t('ai.report.filter.all')}
            blank={t('ai.report.filter.blank')}
            kind={dimensionKinds?.[f.field]}
            // 指标那一档的三样**必须一路传到底**（右栏 `ReportFilterPanel` 也是这么传的）：
            // 少传 `op` 的表现是这条栏印着缺省那个 `≥`、而产物里按作者定的 `>` 在筛——
            // 同一个字、两份实现，正是 `ValueControl` 那段注释警告过的那种错；少传
            // `min`/`max` 的表现是画布上拨得出超界的数、产物里拨不出（那两颗是作者给的闸）。
            // 2026-09-27 真机走查 E 面抓到的就是这两条：`>` 那条门槛在画布上印成 `≥`、
            // 两个界根本没到框上。缺省那两档（`op` 不写）照旧落到 `≥`，与从前逐字相同。
            op={filterOpOf(f)}
            min={f.min}
            max={f.max}
          />
        </Space>
      ))}
    </div>
  )
  // 标题栏那一档到此为止：它的位置由 `.pnl-h` 那边定，没有可摆的余地。
  if (head) return bar
  // 格子那一档：外面再套一层纵列，条子才成为 flex item、`align`/`valign` 的 auto 外边距才生效
  // （块级盒子上的 auto 上下外边距恒等于 0，写在上面那层等于没写）。
  return <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>{bar}</div>
}
