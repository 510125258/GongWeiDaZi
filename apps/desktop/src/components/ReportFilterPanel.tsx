/** 设计器右栏的「全局筛选」：报表级筛选器的**管理**入口（增删改）。
 *
 *  为什么从画布上方那条横条搬到这里：那条横条是**运行态**——它长什么样，读者打开导出件看到的就是
 *  什么样（见 `ReportFilterBar`）。管理与运行挤在一个组件里时，编辑弹窗里必然长出第二颗「值」下拉，
 *  而它编的是 `default`（下次打开预选什么），与用户刚在栏里拨的那个不是一回事——两颗控件长得一样、
 *  意思不同，是这块过去最容易被误解的地方。分开之后：栏里只有运行控件，这里只有定义，两者不同屏。
 *
 *  **每一笔改动同时写两个地方**（定义 + 运行态），全部经过下面这个 `write()` 一个出口；两个值由
 *  `lib/report-filters.ts` 里那几个纯函数算出来（`changeFilterField` / `changeFilterControl` /
 *  `removeFilter`）。从前这两笔是手写的、还得讲究顺序，漏一笔就是「界面上改了、文档里没改」，
 *  而那种错要到取数或导出时才看得出来。
 *
 *  「命中几份源」与「作用范围」**摆在同一处**：从前一个在横条上、一个在弹窗里，要判断范围对不对
 *  得开弹窗、改、关掉、再回去读数字。现在改完当场看到数字，还能看出勾中的源里有没有谁根本
 *  解析不出这个字段——那正是保存会被拒的原因（`FILTER_NOT_FILTERABLE`）。
 */
import { useState } from 'react'
import { Input, InputNumber, Radio, Segmented, Select, Tooltip } from 'antd'
import { useTranslation } from 'react-i18next'
import type { DimensionKind, HavingOp, ReportAlign, ReportFilter, ReportFilterStyle, ReportVAlign } from '../lib/office-client'
import type { ReportTheme } from '../lib/report-theme'
import {
  HAVING_OP_GLYPH,
  HAVING_OP_KEY,
  HAVING_OPS,
  MAX_REPORT_FILTERS,
  changeFilterControl,
  changeFilterField,
  coerceSelection,
  filterOpOf,
  isNoSelection,
  newReportFilter,
  removeFilter,
  type FilterSelection,
  type FilterState,
  type FilterValue,
} from '../lib/report-filters'
import { TEXT_ALIGN_ORDER, TEXT_VALIGN_ORDER } from '../lib/report-text'
import { unusedValues } from '../lib/report-design'
import { filterHits, knowsFilterField, type SourceFields } from '../lib/report-sources'
import { ValueControl } from './ReportFilterValueControl'
import { DragHandle, SortableItem, SortableList, moveItem } from './SortableList'
import {
  AddButton,
  Block,
  Field,
  FILL,
  GAP,
  HANDLE_COLOR,
  Hint,
  RemoveButton,
  RowStack,
  TEXT,
  WIDE,
} from './ReportPanelKit'

export interface ReportFilterPanelProps {
  filters: readonly ReportFilter[]
  state: FilterState
  /** 能让筛选器落在上面的字段 = 各源**真实物理列**的并集（按名去重）。**空数组 = 加不了筛选器**。 */
  dimensions: readonly string[]
  /** 各源**指标名**的并集（按名去重，§22.5）。`number` 那一档的字段下拉念的就是它——
   *  那时 `field` 是**指标名**，不是列名。空数组 = 这份报表还没有指标可用。 */
  measures?: readonly string[]
  /** 维度名 → 类型/日期轴单位（各源并集）。**只用来给存量的轴名定选择器粒度**：绑着
   *  `订单日期月` 的筛选器比的是月初那些值，给它一颗日选择器会让人以为「3 月 15 日」也在范围内。
   *  真实列没有这一项，走日粒度——与从前口径一致。 */
  dimensionKinds?: Record<string, DimensionKind>
  /** 字段名 → 该字段去重后的取值（各源并集）。「默认值」那颗控件用它当候选项。 */
  options: Record<string, FilterValue[]>
  theme: ReportTheme
  /** 每一份源 + 它已拉到的字段清单。**多源时**才给：单源没有范围可言，那一整块都不出。 */
  sourceFields?: readonly SourceFields[]
  /** 这一格里的控件怎么摆。调用方给的是 `filterAlignOf` / `filterValignOf` 补过缺省的确定值。 */
  align: ReportAlign
  valign: ReportVAlign
  /** 改**样式**那一棵（`filterStyle`）。与上面那条 `onChange` 分开：那个写的是文档级
   *  `doc.filters`（筛选器的**内容**），这个写的是 `components[].filterStyle`（这个格子的**摆放**），
   *  两处八竿子打不着，合成一个回调只会让调用方去猜该回填哪一半。 */
  onStyle: (patch: ReportFilterStyle) => void
  /** 预览态：管理全收走，只剩列表（与画布上那条栏一样，只是看）。 */
  readOnly?: boolean
  onChange: (next: ReportFilter[]) => void
  onState: (next: FilterState) => void
}

export function ReportFilterPanel({
  filters,
  state,
  dimensions,
  measures,
  dimensionKinds,
  options,
  theme,
  sourceFields,
  align,
  valign,
  onStyle,
  readOnly,
  onChange,
  onState,
}: ReportFilterPanelProps) {
  const { t, i18n } = useTranslation()
  const zh = (i18n.language || 'zh-CN').toLowerCase().startsWith('zh')
  /** 展开的那一条。**一次只开一条**——沿用从前那个弹窗「一次编一条」的节奏，只是不再遮住画布。 */
  const [openId, setOpenId] = useState<string | null>(null)
  /** 有没有哪一条真在展开着。**展开态下整列都不给拖**（道理见下面 `SortableItem` 那段）。
   *
   *  不写成 `openId != null`：删掉展开的那条之后 `openId` 还指着它，可已经没有哪一行是展开的了，
   *  那样会认成「展开着」而把整列永久锁死——用户再也拖不动，还看不出为什么。 */
  const anyExpanded = !readOnly && openId != null && filters.some((f) => f.id === openId)
  const multiSource = (sourceFields?.length ?? 0) > 1

  /** **唯一出口**：定义与运行态一起写。 */
  const write = (next: { filters: ReportFilter[]; state: FilterState }) => {
    onChange(next.filters)
    onState(next.state)
  }

  const patch = (id: string, next: Partial<ReportFilter>) =>
    write({ filters: filters.map((f) => (f.id === id ? { ...f, ...next } : f)), state })

  /** 改作用范围。空数组 = **删掉这个键**（回到「按字段名自动」）——留一个 `sources: []` 就成了
   *  「限定到零份源」，那是个谁也筛不着的控件（`filterHits` 会答空，协议也会拒）。 */
  const setScope = (id: string, sources: string[]) =>
    write({
      filters: filters.map((f) => {
        if (f.id !== id) return f
        if (sources.length) return { ...f, sources }
        const next = { ...f }
        delete next.sources
        return next
      }),
      state,
    })

  /** 改默认值。空了就**删键**：`default: undefined` 会以 `null` 落进 JSON，而「没有 default」
   *  与「default 是 null」在协议里是两种东西。 */
  const setDefault = (id: string, next: FilterSelection) =>
    write({
      filters: filters.map((f) => {
        if (f.id !== id) return f
        const copy: ReportFilter = { ...f }
        if (isNoSelection(next)) delete copy.default
        // 三族形状各一：下拉/日期是串或串数组，指标是**一个数**（`ReportFilter.default` 三种都收）
        else copy.default = next as string | string[] | number
        return copy
      }),
      state,
    })

  /** 这条筛选器现在筛着几份源、其中几份**真的认得出这个字段**。
   *  `null` = 字段清单还没到齐：那时 `filterHits` 一份都不认，任何数字都是假的，宁可不说
   *  （半个「命中 0/2」比不显示更糟）。 */
  const scopeOf = (f: ReportFilter): { hit: number; total: number; resolving: number } | null => {
    const list = sourceFields ?? []
    if (!list.length || !list.every((s) => s.fields)) return null
    const hits = filterHits(f, list)
    return {
      hit: hits.length,
      total: list.length,
      // 限定到一个认不出该字段的源时，`filterHits` 照样算它命中（那是用户明写的意图，
      // 该由协议在保存时报出来）；这里把「其实筛不动」提前摆到屏幕上。
      resolving: list.filter((s) => hits.includes(s.id) && knowsFilterField(f, s.fields)).length,
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.block }}>
      {/* 整张列表是一只 `Block`（与属性面板那三组同一个形体）：从前这里只有一行小字当组头，
          于是「筛选器列表」与下面那两排「对齐」在视觉上是同一层，读起来像三张并列的表。 */}
      <Block label={t('ai.report.filter.global')}>
        <RowStack>
        {/* 纵向拖拽排序。**落位只动 `filters` 这一份**：运行态 `state` 是按筛选器 id 存的，
            重排之后选择跟着走，不会串到别人的字段上（这也正是当初按 id 存而不是按下标存的原因）。 */}
        <SortableList
          ids={filters.map((f) => f.id)}
          onMove={(a, b) =>
            write({
              filters: moveItem(
                filters,
                filters.findIndex((f) => f.id === a),
                filters.findIndex((f) => f.id === b),
              ),
              state,
            })
          }
        >
        {filters.map((f, i) => {
          // 预览态**一律收起**。只挡住「点开」是不够的：从编辑态切过来时那一行本来就是展开的，
          // 展开体里的控件没有任何一条读 `readOnly`，于是「预览」下照样能把定义改掉，而且改的
          // 是同一份 draft（`update()` 不看 mode）——看上去只是看看，实则落了笔。
          const open = !readOnly && f.id === openId
          const scope = multiSource ? scopeOf(f) : null
          /** 这个字段的类型与日期轴单位。**只对存量轴名有用**（月份轴给月选择器）。 */
          const fieldKind = dimensionKinds?.[f.field]
          /** 限定到它就筛不动任何数的源——正在编的这一条按当前字段现算。**按控件类型问**
              （`knowsFilterField`）：`number` 那一档指的是指标名，拿 `knowsField` 问恒不认得，
              于是每一份源都会被标成「解析不出」。 */
          const badSources = new Set(
            (sourceFields ?? [])
              .filter((s) => !!s.fields && !knowsFilterField(f, s.fields))
              .map((s) => s.id),
          )
          return (
            /* **只要有哪一条展开着，整列都不给拖**——不只是展开的那一条。两条理由：
               ① 展开的那条有五百多像素高，而 dnd-kit 判「换到哪一行」比的是**被拖那一枚自己的矩形**
               （`closestCenter`）：拖一行高（33px）时它判成「落回自己」，实测要拖到 245px 才换位，
               摆着个手柄却拖不动，比压根没有手柄更糟；
               ② 让别的行从它身上跨过去也不行——让位算法会在这一列里把某条**矮行纵向拉伸去填满那条高的**
               （实测 `scaleY(20)`：27px 的行被拉成 540px，行里的字与右边那颗红色删除键一起糊成一条竖条）。
               于是这一列分两种状态：**收起态 = 排顺序**，**展开态 = 编某一条**，互不打扰。
               想排顺序先把展开的收起来（点行头）：收起的一条 27px，拖起来与别处一样正常。 */
            <SortableItem key={f.id} id={f.id} disabled={readOnly || anyExpanded}>
              {(handle) => (
            // 展开的那一条**边框换主色**：一次只开一条，可哪一条是开着的，光看内容得扫一眼才认得出；
            // 边框变色让它与其余几条在余光里就分得开。
            <div style={{ border: `1px solid ${open ? theme.ec.palette[0] : 'rgba(128, 128, 128, .25)'}`, borderRadius: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 2, padding: `3px ${GAP.row}px` }}>
                {/* 抓手在最左。**只有它可抓**——整行可抓的话，行里那几颗下拉按下去 4px 就变成拖拽。
                    `disabled` 与上面 `SortableItem` 那条规则同源（`anyExpanded` 一开，整列的抓手一起压淡），
                    只是这一处是画给人看的：抓不动的那几条得看出来抓不动。 */}
                {readOnly ? null : <DragHandle props={handle} disabled={anyExpanded} color={HANDLE_COLOR} />}
                {/* 整行可点 = 展开这一条。删除按钮在它**外面**：套在里面的话点删除会顺带把行收起，
                    而 Popconfirm 又要靠 clone 子元素挂 onClick，两层手势叠在一起就点不准了。 */}
                <div
                  onClick={readOnly ? undefined : () => setOpenId(open ? null : f.id)}
                  style={{
                    ...FILL,
                    display: 'flex',
                    alignItems: 'center',
                    gap: GAP.label,
                    cursor: readOnly ? 'default' : 'pointer',
                  }}
                >
                  <span style={{ ...TEXT.title, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {i + 1}. {f.label}
                  </span>
                  {/* 收起态就把三件事摆出来：名字、控件、命中几份源。从前这些要在横条与弹窗之间来回
                      看才凑得齐。 */}
                  <span style={{ ...TEXT.label, flexShrink: 0, whiteSpace: 'nowrap' }}>
                    {t(`ai.report.filter.${f.control}`)}
                    {scope ? ` · ${scope.hit}/${scope.total}` : ''}
                  </span>
                </div>
                {readOnly ? null : (
                  <RemoveButton
                    label={t('ai.report.filter.removeLabel', { defaultValue: zh ? '删除这条筛选' : 'Remove this filter' })}
                    confirm={t('ai.report.filter.remove')}
                    onClick={() => {
                      write(removeFilter(filters, f.id, state))
                      setOpenId(null)
                    }}
                  />
                )}
              </div>

              {open ? (
                <div style={{ padding: `0 ${GAP.row}px ${GAP.field}px`, display: 'flex', flexDirection: 'column', gap: GAP.field }}>
                  <Field label={t('ai.report.filter.label')}>
                    <Input size="small" value={f.label} onChange={(e) => patch(f.id, { label: e.target.value })} />
                  </Field>

                  <Field
                    label={t('ai.report.filter.field')}
                    hint={f.control === 'number' ? t('ai.report.filter.measureOnly') : t('ai.report.filter.dimensionOnly')}
                  >
                    {/* 候选 = 清单里**别的筛选器还没选走的**那几个（`unusedValues` 现算）。
                        两行绑同一列在栏里就是两个一模一样的下拉，拨哪个都改同一个字段的条件。
                        **孤儿**（当前字段不在清单里 = 存量报表写着 `订单日期月` 这类语义层造出来的轴名）
                        由它一并兜住：本行自己的值永远留在候选里，否则打开老文档时这颗下拉是空的，
                        用户一动它就把那条筛选器改到别的字段上去了。
                        **`number` 那一档念的是指标清单**（`measures`）：它比的是聚合之后的数，
                        维度名在那一档里根本不是一个能筛的东西（sidecar 会报 UNKNOWN_MEASURE）。 */}
                    <Select
                      size="small"
                      style={WIDE}
                      value={f.field}
                      // **列名一字不加**：候选就是数据里那几个真实列。像不像日期、该配什么控件，
                      // 全由你在下面那一栏自己定——这里不替你标注，更不替你筛。
                      options={unusedValues(
                        f.control === 'number' ? measures ?? [] : dimensions,
                        filters.filter((_, j) => j !== i).map((x) => x.field),
                        f.field,
                      ).map((d) => ({ label: d, value: d }))}
                      // 换字段会连**运行态与默认值**一起清掉（取值是跟着字段走的），见 `changeFilterField`。
                      // **控件类型不动**：用户选了什么就是什么，换列不该悄悄把它改掉。
                      onChange={(field: string) => write(changeFilterField(filters, f.id, field, state))}
                    />
                  </Field>

                  <Field label={t('ai.report.filter.control')}>
                    {/* **一行一个的单选**，不是横排的分段控件：几种模式的名字长短不一，横排挤在
                        216px 的面板里必然有一个被截成「日...」；竖排每行占满宽度，四个字也放得下。
                        顺带把「选中的是哪一条」写得更死——单选圆点比分段那层底色难认错。 */}
                    <Radio.Group
                      value={f.control}
                      // 换控件**留着选择**，只把它收成新控件该有的形状（见 `changeFilterControl`）。
                      // 跨族（下拉 ↔ 日期 ↔ 指标）时那条会连选择一起清掉——旧值在新族里没有意义。
                      onChange={(e) => write(changeFilterControl(filters, f.id, e.target.value as ReportFilter['control'], state))}
                      style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
                    >
                      {/* 几种模式**一律可选**，不按字段灰任何一项。
                          从前日期那两种只在画像说「这列像日期」时才放开，可那套判据是**猜的**：
                          `looks_like_date` 靠画像里的 min/max，列全是空值、或者写着 `24/3/5`/`20240305`
                          这类短紧写法时都认不出来——而名字更是从来就不能说明类型。用哪颗控件是**用户的
                          显式声明**，sidecar 那边也正等着这个声明（`query_dsl.filter_term`：文本列上配了
                          日期控件就按日期比，专门给 `looks_like_date` 认不出的写法留的口子）。
                          选得不合适时不在这里拦，交给保存那一刻报错——那才是能说清「为什么不行」的地方。
                          **指标那一档同理不灰**：没有指标可选的报表里选它，保存时会得到一句点名的话。 */}
                      <Radio value="select">{t('ai.report.filter.select')}</Radio>
                      <Radio value="multi">{t('ai.report.filter.multi')}</Radio>
                      <Radio value="date">{t('ai.report.filter.date')}</Radio>
                      <Radio value="dateRange">{t('ai.report.filter.dateRange')}</Radio>
                      <Radio value="number">{t('ai.report.filter.number')}</Radio>
                    </Radio.Group>
                  </Field>

                  {/* **只有指标那一档有的三格**（§22.5）：跟谁比、以及给读者那个输入框的上下界。
                      摆在这里而不是折进「默认值」那一格：它们是**作者对这个门槛的定义**，
                      与「打开时预选什么」是两件事——后者只是前者那个数的一个初值。
                      `=` / `!=` 也照给：口径与 `query.having` 是同一套六个算子，不另造。 */}
                  {f.control === 'number' ? (
                    <>
                      <Field label={t('ai.report.filter.op')} hint={t('ai.report.filter.opHint')}>
                        <Select
                          size="small"
                          style={WIDE}
                          value={filterOpOf(f)}
                          onChange={(op: HavingOp) => patch(f.id, { op })}
                          options={HAVING_OPS.map((o) => ({ label: `${HAVING_OP_GLYPH[o]}  ${t(`ai.report.filter.op_${HAVING_OP_KEY[o]}`)}`, value: o }))}
                        />
                      </Field>
                      <Field label={t('ai.report.filter.range')} hint={t('ai.report.filter.rangeHint')}>
                        {/* 两颗并排：它们是同一个数的两端（读者那个框的上下界），竖排会读成两件不相干的事。
                            一侧留空 = 那一端不设限（与 `ReportFilter.min`/`max` 缺省同义）。 */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: GAP.label }}>
                          <InputNumber
                            size="small"
                            style={FILL}
                            value={f.min ?? null}
                            placeholder={t('ai.report.filter.unbounded')}
                            onChange={(v) => patch(f.id, v === null ? { min: undefined } : { min: v })}
                          />
                          <span style={{ ...TEXT.label, flexShrink: 0 }}>~</span>
                          <InputNumber
                            size="small"
                            style={FILL}
                            value={f.max ?? null}
                            placeholder={t('ai.report.filter.unbounded')}
                            onChange={(v) => patch(f.id, v === null ? { max: undefined } : { max: v })}
                          />
                        </div>
                      </Field>
                    </>
                  ) : null}

                  {/* 作用范围**只在多源时出现**：一份源的报表里它恒等于「那一份」。留空 = 按字段名自动
                      （这是绝大多数情况该用的），所以 placeholder 写的是它的行为，而不是「请选择」。 */}
                  {multiSource ? (
                    /* 这一栏的两句话（「勾中的源解析不出这个字段」/「命中 N/M 份源」与那句作用范围
                       的说明）2026-09-25 一起撤下屏幕（用户：「配置面板中所有的提示文案全部删除掉，
                       鼠标 hover 的 tips 除外」）——它们进了这一格的 ⓘ，**含那条说「保存会被拒」的
                       警告**。判据（`scope` 那三样）一个没动，只是换了读法。 */
                    <Field
                      label={t('ai.report.filter.scope')}
                      hint={
                        <span style={{ whiteSpace: 'pre-line' }}>
                          {[
                            t('ai.report.filter.scopeHint'),
                            scope
                              ? scope.resolving
                                ? t('ai.report.filter.hit', { n: scope.hit, m: scope.total, defaultValue: `命中 ${scope.hit}/${scope.total} 份源` })
                                : t('ai.report.filter.notAnywhere', {
                                    field: f.field,
                                    defaultValue: `勾中的源里都解析不出「${f.field}」，保存会被拒`,
                                  })
                              : '',
                          ]
                            .filter(Boolean)
                            .join('\n')}
                        </span>
                      }
                    >
                      <Select
                        mode="multiple"
                        allowClear
                        size="small"
                        style={WIDE}
                        value={f.sources ?? []}
                        onChange={(ids: string[]) => setScope(f.id, ids)}
                        placeholder={t('ai.report.filter.scopeAuto')}
                        options={(sourceFields ?? []).map((s) => ({ label: s.id, value: s.id }))}
                        // 「认不出这个字段」只标在**下拉列表**里，不进 `label`：antd 拿 `label` 去画
                        // 选中的标签，写进 label 的话，限定完只看见「X · 认不出这个字段」——像是选错了，
                        // 其实那正是用户刚做的选择（他要的就是「这条只筛 X」，只是它筛不动任何数）。
                        optionRender={(opt) =>
                          badSources.has(String(opt.value)) ? (
                            <>
                              {opt.label}
                              <Hint tone="danger"> · {t('ai.report.filter.notResolve')}</Hint>
                            </>
                          ) : (
                            opt.label
                          )
                        }
                      />
                    </Field>
                  ) : null}

                  <Field label={t('ai.report.filter.default')} hint={t('ai.report.filter.defaultHint')}>
                    {/* 与上面那颗运行控件**同一个组件、同一种形状**，但它在**这里**、只在这里——
                        默认值是「这份报表打开时预选什么」，不是「现在选着什么」。两者同屏时，
                        用户没法知道弹窗里那颗到底动的是什么。 */}
                    <ValueControl
                      control={f.control}
                      values={options[f.field] ?? []}
                      value={coerceSelection(f.control, f.default)}
                      onChange={(next) => setDefault(f.id, next)}
                      placeholder={t('ai.report.filter.all')}
                      blank={t('ai.report.filter.blank')}
                      // 日期控件据它把选择器粒度定到轴上（月轴给月选择器、年轴给年选择器）
                      kind={fieldKind}
                      // 指标那一档：算子的符号印在框左边、上下界给两颗数字框当闸（都只约束输入）
                      op={filterOpOf(f)}
                      min={f.min}
                      max={f.max}
                      // 块里可用的宽度是算得出来的（238 减掉块的边框与内边距），而范围选择器默认
                      // 写死 240——不撑满就直接戳出面板外
                      block
                    />
                  </Field>
                </div>
              ) : null}
            </div>
              )}
            </SortableItem>
          )
        })}
        </SortableList>

        {/* 新增键摆在**列表之后、同一只块里**：它是这张列表的块尾动作，与别处的加号一样**通栏**
            （`AddButton` 自己就是整宽的，那条口径在 `ReportPanelKit` 里）。
            置灰的理由挂在 Tooltip 上：字段清单还没到时按钮是灰的，而那句话正是「为什么灰」。 */}
        {readOnly ? null : (
          <Tooltip title={dimensions.length ? undefined : t('ai.report.filter.noDimension')}>
            {/* 用 span 包着置灰的按钮：Tooltip 要的是一个能收事件的宿主，disabled 的按钮收不到。
                **这个 span 得是块级的**——行内 span 会缩成内容宽，里面那颗 `width: 100%` 的按钮
                就没得可撑，通栏落空。 */}
            <span style={{ display: 'block' }}>
              <AddButton
                disabled={!dimensions.length || filters.length >= MAX_REPORT_FILTERS}
                onClick={() => {
                  const init = newReportFilter(filters, dimensions)
                  if (!init) return
                  // 加完立刻展开它：新那条落在第一个维度上，要改的正是字段
                  write({ filters: [...filters, init], state })
                  setOpenId(init.id)
                }}
              >
                {t('ai.report.filter.add')}
              </AddButton>
            </span>
          </Tooltip>
        )}
        </RowStack>
      </Block>

      {readOnly ? null : (
        <>
          {/* 这一格里的控件怎么摆。**它是组件的属性、不是某条筛选器的属性**（一条筛选器都没有时
              照样可调），所以摆在列表之外、单起一段。到这一步右栏就是这个筛选器组件的全部可配项：
              内容是上面那只块里的列表，摆放是下面这两排。
              **不画分割线**：面板里所有分块一律靠间距分（根上那个 `gap`），线只会把本来就不宽的
              右栏切得更碎。 */}
          <Field label={t('ai.report.design.panel.align', { defaultValue: zh ? '水平对齐' : 'Horizontal' })}>
            <Segmented
              size="small"
              block
              value={align}
              onChange={(v) => onStyle({ align: v as ReportAlign })}
              // 选项文案与文本面板**共用同一张表**：那两串就是「左/中/右」「顶/中/底」，
              // 讲的是轴本身，与它长在哪种组件上无关。
              options={TEXT_ALIGN_ORDER.map((v) => ({ value: v, label: t(`ai.report.design.textAlign.${v}`) }))}
            />
          </Field>
          <Field label={t('ai.report.design.panel.valign', { defaultValue: zh ? '垂直对齐' : 'Vertical' })}>
            <Segmented
              size="small"
              block
              value={valign}
              onChange={(v) => onStyle({ valign: v as ReportVAlign })}
              options={TEXT_VALIGN_ORDER.map((v) => ({ value: v, label: t(`ai.report.design.textValign.${v}`) }))}
            />
          </Field>
        </>
      )}
    </div>
  )
}
