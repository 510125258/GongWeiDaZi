/** 报表条件格式（设计稿 §17 V2「条件格式」）与**数字格式**。**纯函数**，四个渲染面
 *  （屏幕 ReportCanvas.tsx 的 `Cell`、HTML 快照/PDF report-export、PNG 长图 report-image）
 *  都从这一个模块取规则，
 *  否则同一列在屏幕上是绿的、导出来是黑的；或者明细显示两位、合计显示四位。
 *
 *  **规则由 LLM 声明、写进 Report JSON**（`component.format` / `component.numberFormats`）：
 *  哪一列是「环比增长」只有它知道，而观感归用户（主题）。语义与观感的边界就落在这里——本模块只管
 *  「这条规则给这一列上什么颜色」与「这一个数印成什么文本」，
 *  颜色本身来自 `report-theme.ts` 的 `tone` / `scale`。
 *
 *  【硬约束】条件格式**只动颜色与格子里那一层（条 / 图标）**，不动版面 —— 与主题同一条纪律
 *  （见 report-theme.ts 的文件头）。**C2（2026-09-25）之前这一条写的是「只改颜色，不做单元格里
 *  的数据条」**，理由是「那要按数值改宽度，几何立刻在几个面各漂一次」。数据条落地的做法绕开了
 *  那个理由：条是**绝对定位/自绘在格子内部**的（HTML 是 `position:absolute`、画布是 `fillRect`），
 *  **不参与任何一面的宽度计算**——列宽仍只由文本决定，所以 `tableMetrics` 与浏览器的 auto 布局
 *  不会因为多了一条而各算出一个宽度。**唯一真的占宽的是图标**（它在文字前面，是行内的一块），
 *  于是它有一份**单一来源的宽度常数**（`ICON_W`/`ICON_GAP`），HTML 面由行内样式落、PNG 面把
 *  同一个数加进 `tableMetrics` 的 `natural` —— 两处引用同一个常数，不是两处各写一个数。
 *
 *  数字格式同理：它只产出**文本**，宽度由各面自己的排版判据（`tableMetrics`）去量，
 *  所以「2 位小数」会顺带把列宽算对，而不是把列宽算错。
 */
import type { ReportTheme } from './report-theme'
import type {
  DatasetQueryResult,
  DatePattern,
  ReportComponent,
  ReportDateFormat,
  ReportFormatIcon,
  ReportFormatRule,
  ReportFormatStep,
  ReportFormatTone,
  ReportNumberFormat,
} from './office-client'

/** 协议类型住在 office-client（那是 Report JSON 的声明处），这里只是给渲染面用的短名字 */
export type FormatTone = ReportFormatTone
export type FormatStep = ReportFormatStep
export type FormatIcon = ReportFormatIcon
export type FormatRule = ReportFormatRule
export type NumberFormat = ReportNumberFormat
export type DateFormat = ReportDateFormat

/** 一个格子上要叠的东西：颜色（`color`/`bg`）、数据条（`bar`，0..1 的长度比例）、图标集
 *  （`icon`，闭集五个）。三者可以同时来（同一列只挂一条规则，但一条规则只出一种；
 *  真叠上时条在底色之上、字之上、图标随字一起）。
 *
 *  `scale` 只给 bg，`sign`/`threshold` 只给 color，`bar` 只给 bar，`icon` 只给 icon
 *  —— 五支各出各的，谁也不覆盖谁。 */
export interface CellStyle {
  color?: string
  bg?: string
  /** 数据条：条长占格子内容宽的比例 0..1（列内最值归一，见 `columnStyles`） */
  bar?: number
  /** 数据条的颜色。**由 `columnStyles` 一并算好**（它手里才有规则与主题），三面直接用；
   *  与 `bar` 同生同灭——有 `bar` 就一定有它。 */
  barColor?: string
  /** 图标集命中哪一个（画什么、什么颜色见 `ICON_PATHS` / `iconColor`） */
  icon?: FormatIcon
}

/** 与 `report_schema.MAX_FORMAT_RULES` 同一个值（那边是权威，一次报全时按它判） */
export const MAX_FORMAT_RULES = 8

/** 与 `report_schema.MAX_NUMBER_FORMATS` 同一个值（同上）。**这是排版取舍不是安全边界**：
 *  一份报表里超过 8 个列各有各的显示格式，人已经读不动了。 */
export const MAX_NUMBER_FORMATS = 8

/** 小数位上限。与 `report_schema.MAX_DECIMALS` 同一个值。 */
export const MAX_DECIMALS = 6

/** 下面这几个「私有」的东西必须 export：产物里那段卡片渲染器是把这里的函数**源码**
 *  内联出去的（见 `report-cell.ts`），源码里引用的是它们的名字，所以名字得拿得到。 */
export const TONES: FormatTone[] = ['good', 'warn', 'bad']
export const KINDS: FormatRule['kind'][] = ['sign', 'threshold', 'scale', 'bar', 'icon']

/** 图标集的闭集五个（C2）。**顺序即面板上那个下拉的顺序**，也是 sidecar
 *  `report_schema.FORMAT_ICONS` 的那一份——两处必须逐字一致（与 `DATE_PATTERNS` 同一条）。 */
export const ICON_NAMES: FormatIcon[] = ['up', 'flat', 'down', 'dot', 'warn']

/** 图标台阶的上限（与 `report_schema.MAX_ICON_STEPS` 同一个值）。**排版取舍不是安全边界**：
 *  一格里的图标分不出五档以上，而 5 档已经要读者去对照图例了。 */
export const MAX_ICON_STEPS = 5

/** 五个图标的路径，坐标系 `0 0 ICON_BOX ICON_BOX`。
 *
 *  **一份数据三处落笔**：HTML/画布两面由 `report-cell.jsSvg` 拼成 `<svg>`、PNG 那一面
 *  `new Path2D(d)` 后按比例缩放（同一串 `d`），所以五个形状只在这里写一遍。
 *  尺寸取 16 这个「刚好够画一个箭头」的数：产物里那串 `d` 是要写进 HTML 的字符串。
 *  形状与 `ICON_NAMES` 一一对应（`up` 三角朝上、`down` 三角朝下、`flat` 一道横杠、
 *  `dot` 一个圆点、`warn` 一个感叹号），**顺序也照它排**（两列并排读时一眼看得出谁是谁）。 */
export const ICON_PATHS: Record<FormatIcon, string> = {
  up: 'M8 3l5 6H3z',
  flat: 'M3 7h10v2H3z',
  down: 'M8 13l5-6H3z',
  dot: 'M8 4a4 4 0 100 8 4 4 0 000-8z',
  warn: 'M7 2h2v7H7zM7 11h2v3H7z',
}

/** 图标盒的边长（`ICON_PATHS` 的坐标系那一格）。 */
export const ICON_BOX = 16
/** 落在格子里时图标的**显示宽度**（px）与它右边那一格空隙。
 *
 *  **这是唯一一处「因为图标而多占的宽」**：条是绝对定位/自绘的、不占宽，图标在文字前面、
 *  占。所以两个会算宽的面必须拿同一个数——HTML 面把它写进行内样式（浏览器 auto 布局跟着让出
 *  这一格），PNG 面（`report-image` 走 `tableMetrics`）把它加进那一列的 `natural` 宽。
 *  PPTX 那一面**不加**（它不出图标，也就不该为图标留位置）——那一面 2026-09-29 随报表 PPTX 出口
 *  退役，可编辑的演示稿改由演示族出，见 `docs/DECK-PPTX-PLAN.md` §3 A 块。 */
export const ICON_W = 11
export const ICON_GAP = 4

/** 数据条的透明度。**条是垫在字底下的一层底色**，不是一根实心柱子：不透明的话深色主题下
 *  白字压在主色上直接读不出来。30% 是「一眼看出长短、字还看得清」的那一档（Excel 的渐变
 *  数据条也在这一段）。 */
export const BAR_ALPHA = 0.3

/** 日期格式的五个档位。**顺序即面板上那个下拉的顺序**（从「最全」到「最省」），
 *  也是 sidecar `report_schema.DATE_PATTERNS` 的那一份——两处必须逐字一致
 *  （拼错的表现是「存不进去」，所以面板上给的是这个数组，不是手写的字符串）。 */
export const DATE_PATTERNS: DatePattern[] = ['YYYY-MM-DD', 'YYYY-MM', 'YYYY年M月', 'M月D日', 'MM-DD']

/** 手写的 json / 老报表 / 模型少写一个字段，都不该让渲染炸掉：认不出的规则**整条丢掉**，
 *  认得出几条就上几条（名字与形状合不合法由 report_schema 在落盘时把关）。 */
export function formatRules(comp: { format?: unknown }): FormatRule[] {
  const raw = comp?.format
  if (!Array.isArray(raw)) return []
  return raw
    .filter((r): r is FormatRule => !!r && typeof r === 'object' && KINDS.includes((r as FormatRule).kind))
    .slice(0, MAX_FORMAT_RULES)
}

/** 同样「认不出就丢」的一套，给数字格式。**这里没有判别式可查**（一条格式没有 `kind`），
 *  所以只丢掉「不是一个对象」的条目——字段本身可不可用交给 `numberText` 逐项兜（它只认
 *  有限数字与字符串，多一个 `decimals: '2'` 也只是当成没写）。 */
export function numberFormatList(comp: { numberFormats?: unknown }): NumberFormat[] {
  const raw = comp?.numberFormats
  if (!Array.isArray(raw)) return []
  return raw.filter((r): r is NumberFormat => !!r && typeof r === 'object').slice(0, MAX_NUMBER_FORMATS)
}

/** 日期格式那一套，与 `numberFormatList` 逐条对应（含**同一个上限**：两者都是「一列一条显示
 *  口径」，多到读不动是同一个阈值，所以不新造数字）。 */
export function dateFormatList(comp: { dateFormats?: unknown }): DateFormat[] {
  const raw = comp?.dateFormats
  if (!Array.isArray(raw)) return []
  return raw.filter((r): r is DateFormat => !!r && typeof r === 'object').slice(0, MAX_NUMBER_FORMATS)
}

/** 某组件里**某一列**的格式。`col` 不传 = 那一件只有一条规矩（kpi：它只有一个度量，所以不写
 *  `col`，与 `format` 同一条）。
 *
 *  🔴 **两级查找**（2026-10-16）：先找 `col` 完全对上的那一条；没有就退到**没写 `col`** 的那一条
 *  —— 后者从此是「**所有数值列的缺省**」。这一档正是报表级默认能表达出来的原因：
 *  `formatsWithDefault` 把报表级那一条并进来之后，一列没单独配过也能落到它身上。
 *  （从前那句只认「完全相等」，于是没写 `col` 的规则**只对 kpi 这一类 col 为空的件生效**。）
 *
 *  一张卡片一种口径是刻意的：同一个「销售额」，明细表显示万元、KPI 显示元，各写各的条目。 */
export function numberFormatOf(comp: ReportComponent, col?: string): NumberFormat | undefined {
  const list = numberFormatList(comp)
  return list.find((f) => f.col === col) ?? list.find((f) => f.col === undefined)
}

/** **老键 ⇒ 模板**（第 ③ 期第 1 步，2026-10-17）。选定 B（数字格式只做模板）之后，`decimals` /
 *  `unit` / `percent` 这三位就没有自己的打印实现了；可**老定义里还在用它们**（本机那份就有）
 *  ⇒ 在**印文本的那一处**（`numberText`）折一次，让老件照样显示对。
 *
 *  **两处调用，一个折法**：`numberText`（渲染）与 `report-migrate`（读入时改写并把这三位删掉）
 *  —— 迁移与显示各写一套的话，用户看到的数与落盘存下的数会在某一天悄悄分家。
 *
 *  折法**逐位对齐老三档当年的行为**（不是另定一套）：
 *  · `decimals: d` ⇒ 小数段 `d` 个 `0`（当年 `minimum=max=d` ⇒ **恰好 d 位**）；没写 ⇒ `###`
 *    （当年是 `toLocaleString()` 的缺省：最多 3 位、只在需要时印 —— 只能逼近，见下）；
 *  · `unit: u` ⇒ **原样后缀**（当年直接拼在数字后面，没有空格：`1234元`）；
 *  · `percent: true` ⇒ 值 ×100 ＋ `%`（`templateText` 里那个 `%` 正是干这个的）。与 `unit` 互斥；
 *  · 整数段恒 `#,##0`（当年就是 `toLocaleString()`：千分位、至少一位）。
 *
 *  ⚠️ **三位都没写 ⇒ 一个字节都不动**（照旧「不格式化」）；写了 `template` 的以它为准。
 *  ⚠️ `toLocaleString()` 那条缺省**折不成逐字节相同**（它按宿主语言印小数、四舍五入规则也不同）——
 *  这里取 `###`（最多 3 位、不补零），是**逼近**；要逐字节相同只能连老实现一起留着，而那正是 B 要删的。
 *  ⚠️ **它会被内联进产物**（`numberText` 调它）⇒ 名字必须在 `report-cell.ts` 的 FNS 名单里
 *  （漏了的症状：产物里 `vr is not defined` —— 构建期变过名的名字，那套「内联一致」的 spec 逮得到）。 */
export function withLegacyTemplate(f: NumberFormat): NumberFormat {
  if (typeof f.template === 'string' && f.template.trim() !== '') return f
  if (f.decimals === undefined && f.unit === undefined && f.percent === undefined) return f
  const d =
    typeof f.decimals === 'number' && Number.isFinite(f.decimals)
      ? Math.max(0, Math.min(MAX_DECIMALS, Math.trunc(f.decimals)))
      : undefined
  const frac = d === undefined ? '###' : '0'.repeat(d)
  const body = `#,##0${frac ? '.' + frac : ''}`
  const tpl = f.percent === true ? `${body}%` : `${body}${f.unit ?? ''}`
  return { ...f, template: tpl }
}

/** 一条数字格式里的**单位** —— 只给「一个名字管一片区域」的地方用（图表轴名 / 极坐标轴名）。
 *
 *  显式写了 `unit` 就是它；**只写了模板的，从模板末尾那几笔字面量里认**：单位就是「数字后面
 *  跟着的那几个字」（用户 2026-10-17 那句话）。所以只取**数字段之后**的那一段 —— `#,##0 元` ⇒ `元`，
 *  而 `¥#,##0`（前缀是币种符号）⇒ 没有。`%` 不算单位：它自己就说明这是比例，写进轴名等于在
 *  「销售额」后面套一层 `(%)`，而当年 `percent` 与 `unit` 互斥时轴名上一个字都没有。
 *
 *  **为什么非有不可**：第 ③ 期把 `unit` 从协议里删掉之后，轴名那个单位只能从模板认回来 ——
 *  认不回来，存量图表卡的「销售额(万元)」会在某一次保存后**静默变成「销售额」**。
 *  与 `report-chart-types.CHART_UNIT_TYPES` 那道闸是同一件事的两半：闸说「这个图型有没有地方
 *  放单位」，它说「这条格式的单位是什么」（sidecar 的 `_unit_of_format` 是它的镜像）。
 *
 *  ⚠️ 自足（只用 `String`/循环）：`report-chart` 那一族调它 ⇒ 会被内联进产物，名字要在 FNS 名单里。 */
export function unitOfFormat(fmt?: NumberFormat): string | undefined {
  if (!fmt) return undefined
  if (typeof fmt.unit === 'string' && fmt.unit.trim() !== '') return fmt.unit.trim()
  const tpl = typeof fmt.template === 'string' ? fmt.template : ''
  if (tpl.trim() === '') return undefined
  // 数字段 = 段内**第一到最后一个** `0`/`#`/`,`/`.` 之间那一段（与 `templateText` 同一条判据，
  // 那边连字面量一起印，这边只看它**后面**剩了什么）
  const sec = tpl.split(';')[0] ?? ''
  const marks = '0#,.'
  let hi = -1
  for (let i = 0; i < sec.length; i += 1) if (marks.indexOf(sec.charAt(i)) >= 0) hi = i
  if (hi < 0) return undefined
  const tail = sec.slice(hi + 1).replace(/%/g, '').trim()
  return tail === '' ? undefined : tail
}

/** 与 `numberFormatOf` 同一条查找规则（含 kpi 那条「不写 col」）。 */
export function dateFormatOf(comp: ReportComponent, col?: string): DateFormat | undefined {
  return dateFormatList(comp).find((f) => f.col === col)
}

/** **报表级那一份里的「全篇缺省」那一条** —— 没写 `col` 的那条（`report.numberFormats`）。
 *  「整份一个单位」写的就是它：`[{unit:'元'}]` ⇒ 所有数值列都带上（见 `numberFormatOf` 的两级查找）。 */
export function defaultNumberFormat(fmts?: readonly NumberFormat[]): NumberFormat | undefined {
  return (Array.isArray(fmts) ? fmts : []).find((f) => !!f && typeof f === 'object' && f.col === undefined)
}

/** **改「全篇缺省」那一条的某几位**（其余几位与按列的规则照原样留着）。
 *  改空了（一个字段都不剩）⇒ 把那条删掉；整份空了 ⇒ 返回 `undefined`（＝**把键删掉**）。
 *
 *  ⚠️ **删键而不是写 `undefined`**：与 `report.headAlign`/`cardStyle` 那两格同一条规矩 ——
 *  存量报表「没配过」与「配完又清空」在盘上逐字节同形（字节基线判据钉着）。
 *  ⚠️ 传 `undefined` 表示**清掉那一位**（不是「不动」）：面板那两颗输入框清空走的就是它。 */
export function withDefaultNumberFormat(
  fmts: readonly NumberFormat[] | undefined,
  patch: Partial<NumberFormat>,
): NumberFormat[] | undefined {
  const list = (Array.isArray(fmts) ? fmts : []).filter((f): f is NumberFormat => !!f && typeof f === 'object')
  const cur = defaultNumberFormat(list) ?? {}
  const next: NumberFormat = { ...cur, ...patch }
  // `unit` 与 `percent` 互斥（协议那一条）：写了一位就把另一位删掉
  if (next.unit !== undefined) delete next.percent
  else if (next.percent === true) delete next.unit
  for (const k of Object.keys(next) as (keyof NumberFormat)[]) {
    if (next[k] === undefined || next[k] === '') delete next[k]
  }
  const rest = list.filter((f) => f.col !== undefined)
  if (Object.keys(next).length === 0) return rest.length ? rest : undefined
  return [next, ...rest]
}

/** 值 → 文本时把**零点的时间**抹掉：`2024-03-15T00:00:00`（`.000`、`Z`、`+00:00` 那几种写法
 *  一起收）印成 `2024-03-15`；带真实时分秒的一字不动。
 *
 *  **为什么有这一条**（2026-09-26 用户报「原数据中只有日期，为何表格/图表中的日期后面有时间」）：
 *  Excel 里只有日期，进了库却是 TIMESTAMP —— 导入侧现在会把「整列都是零点」的列落成 DATE
 *  （`datasets.py`，见 `REPORT-DRILL-MODES-PLAN.md` 第 143 条），可**存量数据集**、以及
 *  `date_trunc('month', …)` 这类**派生轴**（DuckDB 对它照样返回 TIMESTAMP）都还是 `…T00:00:00`。
 *  规则与 `allowMask` 里那条「日期一律按天」、`dateText` 那句「只认前 10 个字符」同源：
 *  时分秒全为零时不携带任何信息，印出来只是噪音。
 *
 *  **只改显示文本，不改值**（与 `numberText` 那条纪律同一句）：格子里、拾取值、下钻路径上留的
 *  仍是原值——那条链路的比法是**逐字符**的（`report-dataset.allowMask` 拿 `String(step.value)`
 *  去字典里查下标），把值本身截短会让「点一根柱子」静默收不到任何行。所以这个函数只许出现在
 *  **产出文本**的地方（`numberText` 的非数字那一支，以及各渲染面拼标签的那几处）。
 *
 *  自足：只用 `String` + 正则，**正则写在函数体内**——它会被内联进产物
 *  （`report-cell.ts` 的 `FNS`、`report-export.ts` 的 `filterRuntimeJs`），模块级的常量在那里
 *  是个未定义的名字。 */
export function plainText(v: unknown): string {
  const s = String(v ?? '')
  const m = /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})[T ]00:00:00(?:\.0+)?(?:Z|[+-]00:?00)?$/.exec(s)
  return m ? m[1] : s
}

/** **数字模板的常用预设**（2026-10-17 用户：「把常用的模板做成下拉放到文本框右侧，两处改成一样的」）
 *  —— 两处（报表级 · 页面→版式 / 卡片级 · 右栏样式）共用这一份，别各写各的。 */
export const NUMBER_TEMPLATE_PRESETS = ['#,##0', '0.00', '0.0%', '#,##0 元', '¥#,##0']

/** **号码模板**（用户口径 2026-10-17：「把数字格式改成模板的方式，这样就比较灵活」→ 选定 B：只做
 *  模板；施工图 `docs/REPORT-NUMBER-TEMPLATE-PLAN.md`）。
 *
 *  记号**只认 Excel 那一小撮**：`0`（必须有位）／`#`（有位才占位）／`,`（**整数段里出现即千分位**）／
 *  `.`（小数点）／`%`（值 ×100，并按它在模板里的位置原样印一个）／`;`（`正数;负数` 两段）／
 *  **其它字符一律字面量**（前后缀就这么写：`¥#,##0`、`#,##0.00 元`）。
 *
 *  三条取整/边界口径（与 python 那一侧**必须同名同义**，见 §4 的对照用例）：
 *  · **四舍五入、远离零**（`0.5 ⇒ 1`、`-0.5 ⇒ -1`）—— 别用各语言的默认取整（`Math.round` 对负数是
 *    朝 +∞、python 的 `round()` 是 banker's ✗）；
 *  · **整数段至少一位**（`#` 单独的模板收 0 也印 `0`，不比 Excel 更"省")：可预测优先；
 *  · 小数位：`0` 的个数是**下限**、`#` 的个数是**上限**（`0.0#` ⇒ `1.25` / `1.20`；`#.##` ⇒ `1.5` / `1`）。
 *
 *  ⚠️ **自足**（只用 `String`/`Number`/循环/`Math`）：它会被内联进产物
 *  （`report-cell.ts` 的 FNS 名单），那里没有 `report-format` 的其它函数可用。 */
export function templateText(v: number, template: string): string {
  const parts = String(template).split(';')
  const neg = v < 0
  const sec = (neg && parts.length > 1 ? parts[1] : parts[0]) || ''
  const pct = sec.indexOf('%') >= 0
  const n = Math.abs(v) * (pct ? 100 : 1)
  // 数字段 = 段内**第一到最后一个** `0`/`#`/`,`/`.` 之间那一段（段内的字面量罕见，一并含进去）
  let lo = -1
  let hi = -1
  for (let i = 0; i < sec.length; i += 1) {
    if ('0#,.'.indexOf(sec.charAt(i)) >= 0) {
      if (lo < 0) lo = i
      hi = i
    }
  }
  if (lo < 0) return sec // 整段没有数字段 ⇒ 它就是字面量（照印）
  const pat = sec.slice(lo, hi + 1).replace(/[^0#.,]/g, '')
  const dot = pat.indexOf('.')
  const intPat = dot < 0 ? pat : pat.slice(0, dot)
  const fracPat = dot < 0 ? '' : pat.slice(dot + 1)
  const group = intPat.indexOf(',') >= 0
  const minInt = Math.max(1, (intPat.match(/0/g) || []).length) // 至少一位（见上面第 2 条）
  const minFrac = (fracPat.match(/0/g) || []).length
  const maxFrac = fracPat.length
  // **四舍五入、远离零**：先抬成整数再数位，避免浮点 `toFixed` 的口径差
  const scaled = Math.round(n * Math.pow(10, maxFrac))
  const digits = String(scaled)
  const fracAll = maxFrac > 0 ? digits.slice(Math.max(0, digits.length - maxFrac)).padStart(maxFrac, '0') : ''
  let frac = fracAll
  while (frac.length > minFrac && frac.charAt(frac.length - 1) === '0') frac = frac.slice(0, -1)
  let int = maxFrac > 0 ? digits.slice(0, Math.max(0, digits.length - maxFrac)) : digits
  if (int.length < minInt) int = '0'.repeat(minInt - int.length) + int
  if (group) {
    let g = ''
    for (let i = 0; i < int.length; i += 1) {
      const fromEnd = int.length - i
      g += int.charAt(i) + (fromEnd > 1 && fromEnd % 3 === 1 ? ',' : '')
    }
    int = g
  }
  // 只写一段 ⇒ 负号自动加；加在**段首字面量之前**（`¥#,##0` 收 -5 ⇒ `-¥5`，与两段式同序）
  const body = int + (frac ? '.' + frac : '')
  return (neg && parts.length < 2 ? '-' : '') + sec.slice(0, lo) + body + sec.slice(hi + 1)
}

/** 数值 → 显示文本。**唯一的实现**：画布、快照、打印页、PNG、PPTX 全从这里取，
 *  各写一份的话，同一列会在明细里是 `1,234.57`、在合计里是 `1234.5678`。
 *
 *  非数字走 `plainText`（维度列、日期列、空值走这条；零点的时间在那里抹掉，见它的说明）；
 *  没有格式 = `toLocaleString()`，
 *  与加这个字段之前**逐字相同**（`report-format.spec.ts` 拿旧实现当判据，逐输入比对）。
 *  所以数字这一支**不做 `Number.isFinite` 这类收窄**——那会把 `Infinity` 从 `∞` 改成
 *  `Infinity`，凭空多出一条「只有非有限数才走得通」的分支（这种值进不了查询结果：JSON 里
 *  没有 `Infinity`，sidecar 那边也只会给 `null`）。
 *
 *  **只改文本、不改值**：格里放的仍是查询回来的真数字，所以合计可以对未取整的值求和、
 *  条件格式仍拿得到数字。要「本来就该是两位」的口径，那是语义层的事（见计划 §6）。 */
export function numberText(v: unknown, fmt?: NumberFormat): string {
  if (typeof v !== 'number') return plainText(v)
  // 🔴 **模板是唯一的一条路**（第 ③ 期第 1 步，2026-10-17）：`decimals`/`unit`/`percent` 那三档
  //    的**打印分支已经删了**，存量里还在用它们的定义由 `withLegacyTemplate` 在**这一处**折成模板
  //    （折法逐位对齐当年那三档，见它那段说明）。折在「印数」这一处而不是「取格式」那一处，是因为
  //    读**规则**的地方（`report-chart` 的轴名要 `.unit`、面板要回显那几位）仍然该看见原样 ——
  //    折早了，老图表卡的名字上就会多出一个从模板里反解出来的单位。
  //    所以下面这一句之后，剩下的只有「有模板」与「没格式」两种。
  const f = fmt ? withLegacyTemplate(fmt) : undefined
  if (f && typeof f.template === 'string' && f.template.trim() !== '') return templateText(v, f.template)
  // 没有格式 = `toLocaleString()`，与加这个字段之前**逐字相同**（`report-format.spec.ts` 拿旧实现
  // 当判据逐输入比对）；`Infinity` 那种非有限数也照旧（见上面那段）。
  return v.toLocaleString()
}

/** 把一个日期/日期时间串按 `pattern` 显示。**认不出来就原样返回**（与 `numberText` 对非数字
 *  的处理同一条口径）——一个认不出的值把它显示成空，比显示成原文更难查。
 *
 *  **只认前 10 个字符**（`2026-09-01 00:00:00` 与 `2026-09-01` 一视同仁），
 *  与 `report-dataset.allowMask` 那条「日期一律按天」的口径同源。分隔符 `-` `/` `.` 都收
 *  （库里三种都见过），拼出来的仍是 `-`。
 *
 *  自足：只用 `String` + 正则 + 模板串，因为它会被内联进产物（§0.4 纪律 2）。 */
export function dateText(value: unknown, pattern: DatePattern | undefined): string {
  const raw = String(value ?? '')
  const s = raw.trim()
  // 判据与 `report_schema` / `semantic.looks_like_date` 同源：短于 `YYYY-MM-DD`、
  // 或不是「三段纯数字」，就不是日期。注意 `2026-9-1`（不补零）也算——库里的值不保证补零。
  if (s.length < 8) return raw
  const parts = s.slice(0, 10).replace(/[/.]/g, '-').split('-')
  if (parts.length !== 3 || !parts.every((p) => p.length > 0 && /^\d+$/.test(p))) return raw
  const [y, mo0, d0] = parts
  const mo = String(Number(mo0))
  const d = String(Number(d0))
  const pad = (n: string) => (n.length >= 2 ? n : `0${n}`)
  switch (pattern) {
    case 'YYYY-MM':
      return `${y}-${pad(mo0)}`
    case 'YYYY年M月':
      return `${y}年${mo}月`
    case 'M月D日':
      return `${mo}月${d}日`
    case 'MM-DD':
      return `${pad(mo0)}-${pad(d0)}`
    default:
      // 没写 pattern 与 `YYYY-MM-DD` 同一条路：把 `2026/9/1` 归一成 `2026-09-01`，
      // 否则「声明了格式」与「没声明」在屏幕上只差一个分隔符，看着像没生效。
      return `${y}-${pad(mo0)}-${pad(d0)}`
  }
}

/** **一个格子的显示文本：唯一的入口**。五面（画布 / HTML 快照 / PNG / PDF / PPTX）都从这里取，
 *  各自 `numberText` 或 `dateText` 的话，同一列会在明细里是 `1,234.57`、在合计里是 `1234.5678`。
 *
 *  **按声明分派，不按「这列是不是日期」判**：一条 `dateFormats` 条目就是「这一列当日期印」，
 *  没有第二条判据。两处判据必然漂（面板上给得出日期格式、落盘时被拒，或者反过来），
 *  所以「是不是日期」只在 sidecar 判一次（`plan` 输出的 `dateLike`，面板与
 *  `_validate_date_formats` 共用），渲染这一侧只认声明。
 *
 *  逐列缓存的那一版是 `cellTextOf`——表格是行×列，每格再解析一次格式表要不得。 */
export function cellTextOf(comp: ReportComponent, col?: string): (v: unknown) => string {
  const d = dateFormatOf(comp, col)
  const n = numberFormatOf(comp, col)
  return d ? (v: unknown) => dateText(v, d.pattern) : (v: unknown) => numberText(v, n)
}

/** 单格那一条路（一张卡只有一个值的地方：KPI 的五个面）。表格请用 `cellTextOf` 逐列取。 */
export function cellText(v: unknown, comp: ReportComponent, col?: string): string {
  return cellTextOf(comp, col)(v)
}

/** 两个 6 位十六进制之间线性插值（`t` 会被夹到 0..1）。解析不了一律返回 `low`——
 *  颜色算错的代价只是不好看，为它在渲染路径上抛异常不划算。 */
export function lerpHex(low: string, high: string, t: number): string {
  const a = parseHex(low)
  const b = parseHex(high)
  if (!a || !b) return low
  const k = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0
  const ch = (i: number) => Math.round(a[i] + (b[i] - a[i]) * k)
  return `#${[0, 1, 2].map((i) => ch(i).toString(16).padStart(2, '0')).join('')}`
}

export function parseHex(s: string): [number, number, number] | undefined {
  const m = /^#([0-9a-f]{6})$/i.exec(String(s ?? '').trim())
  if (!m) return undefined
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined

/** `#rrggbb` + 透明度 → `rgba(...)`。给数据条那一层用（它是一层半透明的底，不是实心柱子）：
 *  直接写 `#rrggbb` 就没有透明度可言，而各面各写一份 `rgba` 的话，同一个主题在屏幕上 30%、
 *  在长图里 25% ——「同一份报表换个地方看就换了样子」正是这个模块开头那句要防的事。
 *
 *  **解析不了就返回原色**（不是 `transparent`）：色值认不出最多是「没透明」，返回透明会让
 *  整条数据条消失，而那是「这个功能没做」。与 `lerpHex` 那条「解析不了返回 low」同一条口径。 */
export function rgbaOf(hex: string, alpha: number): string {
  const a = parseHex(hex)
  if (!a) return hex
  return `rgba(${a[0]},${a[1]},${a[2]},${alpha})`
}

/** 这份报表的**强调色**：主题的图表主色，没有就退回正文色。
 *
 *  「强调」这件事只有这一个出处——数据条、标题条左边那道竖条、进度条的填充、排行的条，
 *  四处都读它。各处自己写 `theme.ec.palette[0]` 的话，哪天主题表加了一档真·强调色，
 *  改的人只会改到自己手上那一处，其余三处**不报错**、只是颜色从此不一致。 */
export function accentOf(theme: ReportTheme): string {
  return theme.ec.palette[0] ?? theme.page.text
}

/** 卡片投影那一层的颜色（`CardLook.shadow` 只给 `y`/`blur`/`alpha`，颜色在这儿）。
 *
 *  **深浅两档是反过来的**：深底产物上压一层黑影等于没画（那是「这个主题就没做投影」的观感），
 *  浅底上压一层白影同理。所以判据只有 `theme.dark` 这一位——三个渲染面（HTML 那条 CSS 规则、
 *  画布的过滤器、长图的 `ctx.shadowColor`）共用这一个函数，各写一遍的话，
 *  改天把深色那档从白换成黑，只会改到自己手上那一面。 */
export function shadowColorOf(theme: ReportTheme, alpha: number): string {
  return rgbaOf(theme.dark ? '#ffffff' : '#000000', alpha)
}

/** 数据条那一层的颜色（`CellStyle.bar` 只管长度，颜色在这儿）。
 *  规则自己写了 `color` 就用它（面板/AI 想指定时），否则取**本主题图表主色**
 *  （`theme.ec.palette[0]`）——那条色本来就是这份报表里「数据」的颜色，四套主题下都已经
 *  与卡片的底色配过（它按同一个底色画柱子的），不必再为一个新功能往主题表里加字段。 */
export function barColor(rule: FormatRule, theme: ReportTheme): string {
  const own = typeof rule.color === 'string' && parseHex(rule.color) ? rule.color : undefined
  return own ?? accentOf(theme)
}

/** 图标什么颜色。**颜色与形状是两件事**（形状由 `steps` 选、颜色由这里定）：朝上的三角天生
 *  是「好」、朝下的是「差」，横杠与圆点是中性的（前者读作「没变」，后者读作「标记」），
 *  感叹号是「注意」——正好是主题里那三档语义色 + 中性两档。
 *
 *  取主题而不是取格子自己的字色：图标集是**判断**，不是文本的一部分；跟着字色走的话，
 *  同一列在有条件格式的行里会变成红的，而它想说的是「这个数是涨的」。 */
export function iconColor(icon: FormatIcon, theme: ReportTheme): string {
  if (icon === 'up') return theme.tone.good
  if (icon === 'down') return theme.tone.bad
  if (icon === 'warn') return theme.tone.warn
  return theme.page.muted
}

/** 一条 `threshold` 规则在**一个值**上命中哪一档色；命中不了就返回 `undefined`
 *  （**不是**「无色」这种档——调用方那三档的回落各是各的，见 `report-compare` 的 C4）。
 *
 *  **抽出来是为了让对比卡也在这一条上算**（§22.10 G4）：那张卡的四个值列是现算的、
 *  没有输出列名，所以它读不到 `columnStyles` 那一列一份的定义域，但它要的「落到哪一档」
 *  是同一件事。两条各写一份的话，同一条规则在表格上命中 90 那一档、在对比卡上命中 80 那一档
 *  ——那种差没人会去查代码。`else` 的读法也只在这里写一遍。 */
export function thresholdTone(rule: FormatRule, v: unknown): FormatTone | undefined {
  const n = num(v)
  if (n === undefined) return undefined
  const steps = (rule.steps ?? []).filter((s) => num(s?.gte) !== undefined && TONES.includes(s?.tone))
  const hit = steps.find((s) => n >= s.gte)
  return hit?.tone ?? (rule.else && TONES.includes(rule.else) ? rule.else : undefined)
}

/** 一条规则作用于一整列，返回**与入参等长**的样式数组（下标即行号，缺的格子为 undefined）。
 *
 *  `values` 必须是**整列**而不是可见的那几行：色阶的定义域取全列，否则屏幕只画前 50 行、
 *  快照画全部行，两边对同一格算出不同的色——那正是这个功能最不该出的错。 */
export function columnStyles(rule: FormatRule, values: unknown[], theme: ReportTheme): (CellStyle | undefined)[] {
  if (rule.kind === 'sign') {
    return values.map((v) => {
      const n = num(v)
      // 0 与空不着色：0 既不正也不负，涂成绿的会让人以为「涨了」
      if (n === undefined || n === 0) return undefined
      return { color: theme.tone[n > 0 ? 'good' : 'bad'] }
    })
  }

  if (rule.kind === 'threshold') {
    return values.map((v) => {
      const tone = thresholdTone(rule, v)
      return tone ? { color: theme.tone[tone] } : undefined
    })
  }

  if (rule.kind === 'icon') {
    // 台阶按 `at` 升序、首次不满足就停（与 threshold 那支同一条读法，只是比反了方向）。
    // **读的时候自己排一次序**：面板写的是升序、sidecar 也要求升序，但一份手写的 json 或
    // 老产物里可能是倒着的——倒着读的结果是「每一格都命中最后一档」，看着像规则没生效。
    // 认不出的台阶（`at` 不是数、`icon` 不在闭集里）整档丢掉，与 `formatRules` 那条同源。
    const steps = (rule.iconSteps ?? [])
      .filter((s) => num(s?.at) !== undefined && ICON_NAMES.includes(s?.icon))
      .slice()
      .sort((a, b) => a.at - b.at)
    return values.map((v) => {
      const n = num(v)
      if (n === undefined) return undefined
      let pick: FormatIcon | undefined
      for (const s of steps) if (n >= s.at) pick = s.icon
      return pick ? { icon: pick } : undefined
    })
  }

  if (rule.kind === 'bar') {
    // 数据条：**列内最值归一**（不是零基线，见文件头与 §C2.1）——`(v − min) / (max − min)`。
    // 定义域与色阶那一支**取同一个数组**（`columnStyles` 拿到的这一整列），不是「画得出来的
    // 那几行」：长图只画得下十几行、产物一页五十行，按各自可见的那几行归一，同一格在屏幕上
    // 与导出里会长短不一 —— 那正是色阶那句注释防的同一件事。
    const nums = values.map(num).filter((n): n is number => n !== undefined)
    const min = nums.length ? Math.min(...nums) : 0
    const max = nums.length ? Math.max(...nums) : 0
    return values.map((v) => {
      const n = num(v)
      if (n === undefined) return undefined
      // 定值列（max === min）与色阶同一条：没有相对高低可言，取中值而不是让 0/0 变成 NaN
      const t = max > min ? (n - min) / (max - min) : 0.5
      // 夹到 0..1：上面的式子本来就落在这一段里，夹这一下是给「min/max 与 v 不同源」那种
      // 手写 json 兜底（宽度超出去会让条盖住整格、负的会让它倒着长）
      return { bar: Math.min(1, Math.max(0, t)), barColor: barColor(rule, theme) }
    })
  }

  // scale：列内最小→最大映射到主题色阶两端。定值列（max === min）没有「相对高低」可言，
  // 取中值而不是让 0/0 变成 NaN 再传给 lerpHex
  const nums = values.map(num).filter((n): n is number => n !== undefined)
  const min = nums.length ? Math.min(...nums) : 0
  const max = nums.length ? Math.max(...nums) : 0
  return values.map((v) => {
    const n = num(v)
    if (n === undefined) return undefined
    const t = max > min ? (n - min) / (max - min) : 0.5
    return { bg: lerpHex(theme.scale[0], theme.scale[1], t) }
  })
}

/** 一个 table 组件的全部规则 → `{列下标: 每行样式}`。找不到的列名整条跳过（schema 会拦，
 *  这里只是不让一份手写的 json 把渲染带崩）。同一列上多条规则按声明顺序叠。
 *
 *  **一条规则作用到所有同名的列**（不是第一个）：透视表里同一个度量在**每一组**下都有一列
 *  （见 `pivotValues`），规则写的是度量名、要的正是「这个度量在每一组里都按同一套标」。
 *  平表里列名本来就是唯一的，所以这一条对它是空转。
 *
 *  色阶（`scale`）的定义域因此是**每一组自己的那一列**：一月的金额与十二月的金额各按各的区间
 *  上色——「这个度量在每一组里都是同一套判据」的读法有两种，按组内比才是透视表里想看的
 *  （跨组比会得到「全表最热的那个月整列都淡」）。`sign` / `threshold` 逐格判，不受影响；
 *  **`bar` 与 `scale` 同一档**（它也是列内相对）：一组里的条要与那一组的数比，跨组比的话
 *  一月的长条会全部缩成一小截，而它想说的是「一月这座城里它最大」。
 *  `icon` 逐格判（台阶是自己写的绝对值，与列里别的值无关）。 */
export function tableStyles(
  comp: ReportComponent,
  result: DatasetQueryResult | undefined,
  theme: ReportTheme,
): Record<number, (CellStyle | undefined)[]> {
  const cols = result?.columns ?? []
  const rows = result?.rows ?? []
  const out: Record<number, (CellStyle | undefined)[]> = {}
  for (const rule of formatRules(comp)) {
    if (!rule.col) continue
    const hits = cols.map((c, j) => (c.name === rule.col ? j : -1)).filter((j) => j >= 0)
    if (!hits.length) continue
    const styles = columnStyles(rule, rows.map((r) => r[hits[0]]), theme)
    for (const j of hits) {
      // 同名的列在透视表里取的是**同一格的值**吗？不是——每一组那一列的值来自它自己那些行。
      // 所以逐列各算一次定义域，而不是把第一列那份抄给其余几列（后者会把一月的色阶套到十二月上）
      const per = j === hits[0] ? styles : columnStyles(rule, rows.map((r) => r[j]), theme)
      per.forEach((s, i) => {
        if (!s) return
        const slot = (out[j] ??= [])
        slot[i] = { ...slot[i], ...s }
      })
    }
  }
  return out
}

/** kpi 组件的样式。规则不写 `col`，直接吃它唯一的那个值（取法与三面的 KpiCell 一致）。
 *
 *  这里不用 `report-chart.splitColumns`：图表 option 要反过来用本模块的求值器（`pointColors`），
 *  引过去就成了环。要的只是「第一个度量 / 第一个维度」，三行的事，不值当绕回去。 */
export function kpiStyle(
  comp: ReportComponent,
  result: DatasetQueryResult | undefined,
  theme: ReportTheme,
): CellStyle | undefined {
  const cols = result?.columns ?? []
  const rows = result?.rows ?? []
  const mi = cols.findIndex((c) => c.role !== 'dimension')
  const di = cols.findIndex((c) => c.role === 'dimension')
  const v = mi >= 0 ? rows[0]?.[mi] : di >= 0 ? rows[0]?.[di] : undefined
  let out: CellStyle | undefined
  for (const rule of formatRules(comp)) {
    const s = columnStyles(rule, [v], theme)[0]
    if (s) out = { ...out, ...s }
  }
  return out
}

/** 图表上的逐点取色（BI 这一轮把条件格式接到图上）。用的是**同一个求值器** `columnStyles`,
 *  所以同一列在表格里是红的、在柱子上就也是红的——两个面不会各算各的。
 *
 *  threshold/sign 只给 `color`、scale 只给 `bg`，两者都是「这一列该是什么颜色」，取到哪个用哪个
 *  （色阶色偏浅，当柱子填充色正合适）。点在折线/面积上只染 symbol：**线色是整条系列一个值**，
 *  逐点染线得把一条线拆成多段，得不偿失，所以那种情况下线仍是系列色、点按阈值变色。 */
export function pointColors(
  comp: ReportComponent,
  col: string | undefined,
  values: unknown[],
  theme: ReportTheme,
): (string | undefined)[] {
  const out: (string | undefined)[] = values.map(() => undefined)
  if (!col) return out
  for (const rule of formatRules(comp)) {
    if (rule.col !== col) continue
    columnStyles(rule, values, theme).forEach((s, i) => {
      const c = s?.color ?? s?.bg
      if (c) out[i] = c
    })
  }
  return out
}
