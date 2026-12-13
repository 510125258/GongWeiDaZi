/** 筛选器那颗**值控件**（单选 / 多选 / 日期 / 日期范围 / 指标门槛），运行态与「默认值」两处共用同一个形状。
 *
 *  单独成一个文件是因为它现在有两个主顾：画布上方那条筛选栏（编运行态选择）与右栏「全局筛选」
 *  面板（编 `default`）。从前这两个主顾是同一个组件里的两块地方，于是用户看到两颗长得一样的
 *  下拉、却分不清哪颗是「现在选着什么」、哪颗是「下次打开预选什么」——分开之后控件仍要同形
 *  （值的键法、空值那句「（空）」、选中值不在候选里时的兜底都得一致），但各自只出现在该出现的地方。
 *
 *  「全部」在五种控件里都是**清空**（`undefined` / 空数组），所以谁都不需要一颗额外的「全部」选项。
 *  日期那两种的取值形状与下拉同构（单个串 / 长度 ≤ 2 的串数组），所以「清空」的表达也一致。
 *  `number`（§22.5）是**一个数**：清空 = 空框 = 全部，`0` 是一个真门槛。
 */
import { useMemo } from 'react'
import { DatePicker, InputNumber, Select } from 'antd'
import dayjs from 'dayjs'
import type { DimensionKind, HavingOp, ReportFilter } from '../lib/office-client'
import { plainText } from '../lib/report-format'
import { HAVING_OP_GLYPH, type FilterSelection, type FilterValue } from '../lib/report-filters'

/** 日期值落盘与比较**只有这一种形状**：`YYYY-MM-DD`。与 DuckDB 的 DATE 字面量同形，
 *  与产物里 `<input type="date">` 吐出来的也同形——三处同形，范围比较才谈得上是「纯字符串比」。 */
const DATE_FMT = 'YYYY-MM-DD'

/** 撑满那一行（右栏面板用）。写成一个常量：四处控件共用同一份，免得改了三处漏一处。 */
const FULL: React.CSSProperties = { width: '100%' }

/** 日期轴 → 选择器粒度。**只把「月」「年」两个轴换成更粗的选择器**：轴上真有的值是月初/年初，
 *  给一个日选择器会让人以为「3 月 15 日」也在范围内（其实不在）；粗粒度选择器配上 `fmtOf`
 *  的截断，选什么就落到轴上真有的那个值上。周/季**刻意留在日粒度**：它们的截断基准（周一 /
 *  季首日）要 dayjs 的周/季插件才拿得准，不值得为它引一个插件；留在日粒度时两边仍然一致，
 *  只是选得细——要命中就得选到轴上真有的那一天。 */
function pickerOf(kind?: DimensionKind): 'date' | 'month' | 'year' {
  if (kind?.transform === 'month') return 'month'
  if (kind?.transform === 'year') return 'year'
  return 'date'
}

/** 选中的那一刻 → 落盘 / 比较用的串。**粗粒度选择器一律取截断到期的第一天**：
 *  `date_trunc('month', col)` 给的是月初、`date_trunc('year', col)` 是年初，选择器若不落到同一天
 *  就对不上（拿 3 月 15 日去比月初的 `2024-03-01`，整个三月被排除，而屏幕上只显示「2024年3月」）。
 *  rc-picker 自己保留哪一天是实现细节，不指望它；`startOf` 不需要 dayjs 插件。 */
function fmtOf(d: { startOf(u: 'month' | 'year'): { format(f: string): string }; format(f: string): string },
               picker: 'date' | 'month' | 'year'): string {
  const day = picker === 'month' ? d.startOf('month') : picker === 'year' ? d.startOf('year') : d
  return day.format(DATE_FMT)
}


/** 文档里来的串 → dayjs；**认不出来就给 null**，别把 Invalid Date 递给 antd（它会印成一串警告）。 */
function toDay(v: FilterValue | undefined) {
  if (v === undefined || v === null || v === '') return null
  const d = dayjs(String(v))
  return d.isValid() ? d : null
}

/** 值 → 下拉项的键。`JSON.stringify` 是**无损**的：`7` 与 `"7"`、`null` 与 `"null"` 分得开，
 *  而「都转成字符串」那种做法会把它们并成一个选项，选中任何一边都悄悄筛出另一边。
 *  （产物那边的 `report-export.ts` 有同口径的一份：那是个自包含的单文件，不共享这份代码。） */
export const optionKey = (v: FilterValue) => JSON.stringify(v)

/** 给人看的值。空值单独说一句，不能渲染成一个空白的选项框——那看着像界面坏了。
 *
 *  日期列上**零点的时间不印**（`plainText`：`2026-09-01T00:00:00` → `2026-09-01`）——这一行行
 *  选项是给读者读的，而带时分秒的字典值读起来像乱码。**键仍是原值**（`optionKey` 那个
 *  `JSON.stringify`）：选中、收窄、归并全靠它，一个字都不能动。
 *  产物那边 `report-export.labelOf` 是同一条规则（那是个自包含的单文件，不共享这份代码）。 */
export function labelOf(v: FilterValue, blank: string): string {
  return v === null || v === '' ? blank : plainText(v)
}

export interface ValueControlProps {
  control: ReportFilter['control']
  /** 该字段的全部可选值（去重后的原始值）。**没取到时给空数组**：那时只剩当前选择可选
   *  （日期那两种控件用不着它——日期是选出来的，不是从字典里挑的） */
  values: readonly FilterValue[]
  value: FilterSelection
  onChange: (next: FilterSelection) => void
  placeholder: string
  blank: string
  /** 字段的类型与日期轴单位（见 `DimensionKind`）。**只有日期控件用得上**：据此把选择器的
   *  粒度定到轴上。缺省 = 拿不到 → 一律按日。 */
  kind?: DimensionKind
  /** 撑满所在的那一行（**右栏面板**用）。缺省 false = 用那套写死的宽度（160~280 / 150 / 240），
   *  那是**画布上那条运行的栏**的尺寸——它与导出的产物逐位对齐（见 `report-export` 的
   *  `.fbar-ctl` 那几条），所以不能跟着容器变。
   *
   *  右栏那边正相反：面板只有 216px 宽，而范围选择器写死 240 —— 直接**戳出面板外**。
   *  窄是面板的常态（宽度由 `RIGHT_W` 定死），所以那里的控件一律撑满。 */
  block?: boolean
  /** **只有 `number` 那一档用**：作者定的比较算子，印在框左边那一枚符号（`≥`）。
   *  缺省 = `>=`（`filterOpOf`）。 */
  op?: HavingOp
  /** **只有 `number` 那一档用**：作者给读者那个输入框的上下界（`ReportFilter.min`/`max`）。
   *  **只约束输入**，不参与取数口径——读者打不出去的数自然也不会成为门槛。
   *  界里的值是**合法**的，界外的被 UI 自己拦住（antd 的 `min`/`max` 会把手打的数收回来）。 */
  min?: number
  max?: number
}

/** 单选是多选去掉 `mode`，其余（allowClear、宽度、placeholder）都一样。 */
export function ValueControl({ control, values, value, onChange, placeholder, blank, kind, block, op, min, max }: ValueControlProps) {
  const { byKey, options } = useMemo(() => {
    const map = new Map<string, FilterValue>()
    const opts = values.map((v) => {
      map.set(optionKey(v), v)
      return { label: labelOf(v, blank), value: optionKey(v) }
    })
    return { byKey: map, options: opts }
  }, [values, blank])

  const toRaw = (key: string): FilterValue => (byKey.has(key) ? (byKey.get(key) as FilterValue) : JSON.parse(key))

  // 选中的值不在候选里（默认值指向一个已经没有的取值）时也要看得见：补一条同名选项，
  // 否则 antd 会把 `{"a":1}` 这种键原样印在框里，像一串乱码。
  const extra = (v: FilterValue) => (byKey.has(optionKey(v)) ? [] : [{ label: labelOf(v, blank), value: optionKey(v) }])

  if (control === 'number') {
    // 一个数。**`0` 是一个真门槛**（「只看不低于 0 的」），所以判「空」只认 `null`/`undefined`/
    // 空串/NaN ——写成 `!n` 的话门槛 0 会被当成「全部」而悄悄不筛。
    const one = Array.isArray(value) ? value[0] : value
    const n = one === undefined || one === null || one === '' ? NaN : Number(one)
    return (
      <InputNumber
        size="small"
        style={block ? FULL : { width: 150 }}
        placeholder={placeholder}
        // 上下界是**作者给的**（面板里那两颗 min/max）；只约束输入，不参与取数口径
        min={min}
        max={max}
        // **前缀是那个算子**，与产物里那枚字同一份（`HAVING_OP_GLYPH`）：两处各写一份的话，
        // 面板上印 `≥`、产物里筛 `>`，一个字的差别、看得见的错。
        prefix={HAVING_OP_GLYPH[op ?? '>=']}
        value={Number.isFinite(n) ? n : null}
        // 清空 → `undefined`：那与「没选」是同一个态（面板的 `setDefault` 据此删键）
        onChange={(next) => onChange(next === null || next === undefined ? undefined : (next as FilterValue))}
      />
    )
  }

  if (control === 'date' || control === 'dateRange') {
    const picker = pickerOf(kind)
    const vals = (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]) as FilterValue[]
    if (control === 'date') {
      return (
        <DatePicker
          size="small"
          style={block ? FULL : { width: 150 }}
          picker={picker}
          placeholder={placeholder}
          allowClear
          value={toDay(vals[0])}
          // 清空 → `undefined`：那与「没选」是同一个态（面板的 `setDefault` 据此删键）
          onChange={(d) => onChange(d ? (fmtOf(d, picker) as FilterValue) : undefined)}
        />
      )
    }
    return (
      <DatePicker.RangePicker
        size="small"
        style={block ? FULL : { width: 240 }}
        picker={picker}
        // 只填一端是常态（「2024 年起」「截至 6 月」），所以两端都允许留空
        allowEmpty={[true, true]}
        placeholder={[placeholder, placeholder]}
        value={[toDay(vals[0]), toDay(vals[1])]}
        onChange={(pair) => {
          const out = (pair ?? []).map((d) => (d ? fmtOf(d, picker) : ''))
          // 两端都空 → 给空数组（与 `undefined` 同为「没选」）。给 `['','']` 的话，面板的
          // `setDefault` 会认不出它是空的，于是往文档里写一个谁都筛不着的默认值。
          onChange(out.some(Boolean) ? (out as FilterValue[]) : [])
        }}
      />
    )
  }

  if (control === 'multi') {
    const sel = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]
    return (
      <Select
        mode="multiple"
        style={block ? FULL : { minWidth: 160, maxWidth: 280 }}
        size="small"
        placeholder={placeholder}
        maxTagCount="responsive"
        value={sel.map(optionKey)}
        onChange={(keys: string[]) => onChange(keys.map(toRaw))}
        options={[...options, ...sel.flatMap(extra)]}
      />
    )
  }
  const sel = Array.isArray(value) ? value[0] : value
  return (
    <Select
      allowClear
      style={block ? FULL : { minWidth: 160, maxWidth: 280 }}
      size="small"
      placeholder={placeholder}
      value={sel === undefined || sel === null ? undefined : optionKey(sel)}
      onChange={(key?: string) => onChange(key === undefined ? undefined : toRaw(key))}
      options={[...options, ...(sel === undefined || sel === null ? [] : extra(sel))]}
    />
  )
}
