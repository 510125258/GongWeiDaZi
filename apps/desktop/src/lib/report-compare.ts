/** 对比卡（`component.compare`）的**纯函数内核**：配对、差额、差额率、方向、迷你条的几何，
 *  以及每一格该印成什么字。
 *
 *  **为什么模型出文本而不是出数字**：五个渲染面（画布 / HTML 产物 / PNG 长图 / PPTX / 设计器）
 *  各自画法差别很大，但「这一格写什么」必须一模一样——`+240` 与 `240`、`+24.0%` 与 `24%`
 *  在屏幕上都是「对比」，读者却会得出两个结论。所以文本在这里算一次，各面只负责落笔
 *  （与 `report-cell.tableRenderRows` 同一套纪律）。
 *
 *  **差额在渲染面算，不新开一条取数路**：本期 = `query.measures[0]`、对照 = `query.measures[1]`，
 *  两个值都是**同一个分组上已经聚合好的数**，所以相减/相除与 `{sub:[A,B]}` / `{ratio:[…]}`
 *  在 SQL 里算出来的是同一个数（同一行、同一口径）。既然渲染面算得对，就不必为这张卡多要一列、
 *  多改一次引擎——**两条取数路（DuckDB 与 cube 归并）一个字节都不用动**。
 *
 *  唯一的例外是 `kind==='period'`（上一期 / 去年同期）：那一列的**数**确实要引擎再算一遍
 *  （把日期窗平移一个周期），所以 cube 那边多算一列。但那是**取数那一层的事**——到这一层它与
 *  `measure` 完全同形（都是「结果里的第二个指标列」），所以这个文件里为它改的只有「别把它当成
 *  没有对照」这一处。
 *  作者想要的是「这个差值本身」时，仍然可以在度量编辑器里手写 `{sub:[…]}` 当一个普通指标用。
 *
 *  **配对只有一处**：行**只从取数结果来**（`splitColumns`），这里不补行、不聚合。结果里一行都没有
 *  就是一行都不画——补一行「0」在对比卡上是最坏的一种编数。**作者配的排序与前 N 是唯一一种重排**
 *  （`orderRows`），它只换次序、只截尾，仍不凭空多出行来。
 *
 *  `lib/` 这一层的章程（见 `report-design.ts` 的说明）：组件测不了、纯函数测得了。这个文件
 *  **不 import React、不碰 DOM**，而且 `compareModel` 会被 `report-cell.cellRuntimeSource`
 *  内联进产物——所以它引用的东西必须在 `report-cell.ts` 的 `FNS`/`CONSTS` 名单里
 *  （模块级常量在产物里没有声明，漏一个就是 `ReferenceError`）。 */
import { dateFormatOf, dateText, formatRules, num, numberText, numberFormatOf, plainText, rgbaOf, thresholdTone, type FormatRule, type FormatTone, type NumberFormat } from './report-format'
import { splitColumns, type CellValues } from './report-chart'
import type { ReportTheme } from './report-theme'
import type {
  DatasetQueryResult,
  ReportCompare,
  ReportCompareBar,
  ReportCompareDensity,
  ReportCompareHead,
  ReportCompareTier,
  ReportCompareStyle,
  ReportComponent,
} from './office-client'

/** 对照值从哪来。
 *
 *  `const` 与 `measure` 的取数成本都是**零**：前者是字面量、根本不查库，后者就是同一个查询里
 *  多一列输出（`query.measures[1]`）。
 *
 *  `period`（上一期 / 去年同期）那一档的对照列**是引擎多算出来的一列**：cube 在这台卡片的
 *  `trees` 末尾多摆一棵与本期相同的树，归并时它改走「平移后的那条窗」（见
 *  `report-dataset.reduceComponent`）。所以渲染这一侧**看不出两档的区别**——`measure` 与
 *  `period` 都是「取数结果里的第二个指标列」，这里只负责别把它当成「没有对照」。 */
export type CompareBaselineKind = 'none' | 'const' | 'measure' | 'period'

/** 「上一期」还是「去年同期」（`kind==='period'` 时才有意义）。 */
export type ComparePeriodMode = 'prev' | 'yoy'

/** 对比卡上那四个表头。**是 i18n 而不是协议字段**：写进 `ReportComponent` 的话，AI 会拿它猜的
 *  语言把界面文案写进文档，而文档是五个渲染面共用的（与 `noMatch` / `totals` 同一条）。
 *  与那几个词一样，产物不发 i18n 运行时，所以是**生成期注进去**的。 */
export interface CompareLabels {
  cur: string
  base: string
  diff: string
  pct: string
  /** 指标卡那条达成率前面的那句话（`§22.9` G3）。**与上面四个词同一条通道**：它是产物上的字，
   *  不是协议字段——写进 `ReportComponent` 的话，AI 会拿它猜的语言把界面文案写进文档。 */
  rate: string
  /** 指标卡那条占比前面的那句话（`§22.9` G4）。与 `rate` 同一条通道。 */
  share: string
}

/** 没注文案时的源语言兜底（node 下直接调用那两个导出器时走这条）。 */
export const COMPARE_LABELS: CompareLabels = {
  cur: '本期', base: '对照', diff: '差额', pct: '差额率', rate: '达成率', share: '占比',
}

/** 涨是好还是坏。**成本类指标要 `down`**（费用涨了不是好消息），这一个词同时决定差额的配色与
 *  方向标——两处各判一次的话，「红色但朝上」这种自相矛盾的格子迟早出现。 */
export type CompareGoodWhen = 'up' | 'down'

/** 这张卡的**四个值列键**（§22.10 G4 的 C3）：`cur` / `base` / `diff` / `pct`。
 *
 *  它们就是 `CompareCol.key` 里那四档，也是**条件格式规则在这张卡上唯一的取址域**——
 *  规则平时按输出列名（`col`）寻址，而差额与差额率是渲染时现算的、根本没有输出列名；
 *  本期与对照虽然有列，但同一张卡上「哪一列是本期」随对照那一档变（`measure` 是第二个指标、
 *  `period` 是引擎多算的一列、`const` 连列都没有），按度量名写的规则在这张卡上无从对应。
 *  于是口径写死一句：**对比卡上一律按保留键解，不再按度量名**。
 *
 *  **与 `CompareCol.key` / `CompareSortBy` 同一套词，不是新命名**：面板上那四档列名、
 *  排序键、保留列键到这一层是同一批字。 */
export const COMPARE_VALUE_KEYS = ['cur', 'base', 'diff', 'pct'] as const

export type CompareValueKey = (typeof COMPARE_VALUE_KEYS)[number]

/** 按哪一列摆行（§22.10 G2）。`label` 排的是**标签的字**，其余四列排的是数。 */
export type CompareSortBy = 'label' | CompareValueKey

export interface CompareSort {
  by: CompareSortBy
  dir: 'asc' | 'desc'
}

/** 「只看前 N 行」的上限。与表格「前 N」同一个量级——它管的是**这张卡画几行**，不是取几条。 */
export const COMPARE_TOP_MAX = 200

/** 对比卡的字号档（§22.10 S1）：**一个数**（表头与正文同号——这张卡本来就只有一档字，
 *  表头只是粗一点）。档名与文本块 / 指标卡那四档同一套词，但**不是同一张表**。
 *
 *  **`body` = 加这个字段之前那张卡**（13），所以不写 `compareStyle` 的存量定义逐像素不变。
 *  四档的步长按「一眼看得出换了一档」定：12 → 13 → 15 → 18。
 *
 *  **它是一个对象常量、按档位查表，不是函数**：内联探针 `constName` 认对象常量、不认函数
 *  （§22.9 C 那条教训），写成函数那一步就静默不声明，产物里 `ReferenceError`。 */
export const COMPARE_TIERS = { note: 12, body: 13, subhead: 15, title: 18 }

/** 对比卡的行密度（§22.10 S2）：表头与正文各自的内边距（px，纵向 / 横向）。
 *  **`cozy` = 今天**（表头 6/10、正文 5/10），所以存量定义逐像素不变。
 *
 *  **纵向那两个数是量出来的、不是偏好**：长图与 PPTX 两面按它算行高
 *  `round(px × 1.57) + 纵向内边距 × 2 + 1`（与表格的 `TABLE_ROW_H` 同一条式子）。
 *  三档的横向内边距跟着纵向一起收放——只动纵向的话，密档里字会挤在格子正中间。 */
export const COMPARE_DENSITY = {
  compact: { headY: 4, headX: 8, rowY: 3, rowX: 8 },
  cozy: { headY: 6, headX: 10, rowY: 5, rowX: 10 },
  loose: { headY: 8, headX: 12, rowY: 8, rowX: 12 },
}

/** 卡片标题那一行（§22.10 S5）的字与它占的高度。`box` 是「自己算版面」的那两个面
 *  （长图 / PPTX）要从表格上面让出来的高度——行盒 `round(14 × 1.57)` 加那一格缝。
 *  HTML 与画布两面不必读 `box`（那边是 flex 排的，缝由容器给）。 */
export const COMPARE_TITLE = { px: 14, weight: 600, gap: 6, box: Math.round(14 * 1.57) + 6 }

/** 标题最多几个字。它是**一行**（超了裁成省略号），120 那种长度在卡上本来就只剩省略号了；
 *  这里卡一道是为了让「存不下的定义」在面板上就写不进去，而不是等到画出来才发现被裁了。 */
export const COMPARE_TITLE_MAX = 60

/** 五档旋钮**归一化之后**的样子（`component.compare.style`）。面板、五个渲染面与 sidecar 的
 *  白名单都读这一份——「不写等于什么」只在这里落地一次。
 *
 *  **认不出的取值一律退回缺省**（与 `compareOf` 那条同一条纪律）：文档是能手工改的、AI 也会写它，
 *  一个错字不该让整张卡炸掉——`tier: 'huge'` 的后果是「还是 13px」，不是白屏。 */
export interface CompareStyleSpec {
  tier: ReportCompareTier
  density: ReportCompareDensity
  zebra: boolean
  head: ReportCompareHead
  /** 迷你条那一档（§22.10 S4）。三档的差别只在这个字段上：`rail` 是今天那一份。 */
  bar: ReportCompareBar
  /** 作者写的标题。空串与不写是一回事（都不画），所以这里只在真有字时才有这个键。 */
  title?: string
}

/** `component.compare.style` → 归一化设置。**只用字面量与 JS 内建**：它会被内联进产物
 *  （`compareHtml` 调它），引用模块级常量就得多一份声明（见文件头那条章程）。 */
export function compareStyleOf(comp: { compare?: ReportCompare }): CompareStyleSpec {
  const s = comp.compare?.style ?? {}
  // 标题**先掐空白再看有没有**：`"   "` 画出来是一条空带子（那一条自带高度），看着像卡片坏了，
  // 而 sidecar 那边也把纯空白当「写错了」（`_validate_compare` 那条 `title.strip()`）——
  // 两处同一个口径，省得出现「存得下但画不出来」。
  const title = typeof s.title === 'string' ? s.title.trim() : ''
  return {
    tier: s.tier === 'note' || s.tier === 'subhead' || s.tier === 'title' ? s.tier : 'body',
    density: s.density === 'compact' || s.density === 'loose' ? s.density : 'cozy',
    zebra: s.zebra === true,
    head: s.head === 'tinted' || s.head === 'none' ? s.head : 'plain',
    // 条那三档同一条纪律：认不出的取值退回 `rail`（今天那一份），不是白屏。
    bar: s.bar === 'delta' || s.bar === 'duo' ? s.bar : 'rail',
    ...(title ? { title } : {}),
  }
}

/** 一档归一化设置 → **写回文档的那份**（只写非缺省的档）。
 *
 *  与 `show` 那条同一条纪律：五个旋钮全是缺省值时这个键整个不写——一份「什么都没配」的对比卡
 *  与一张新卡在文档里逐字相同。面板是唯一的调用方（渲染面读 `compareStyleOf` 就够）。 */
export function compareStyleWrite(style: CompareStyleSpec): ReportCompareStyle | undefined {
  const out: ReportCompareStyle = {}
  if (style.tier !== 'body') out.tier = style.tier
  if (style.density !== 'cozy') out.density = style.density
  if (style.zebra) out.zebra = true
  if (style.head !== 'plain') out.head = style.head
  if (style.bar !== 'rail') out.bar = style.bar
  const title = (style.title ?? '').trim()
  if (title) out.title = title
  return Object.keys(out).length ? out : undefined
}

/** 一档设置 → **自己算版面的那两个面要用的数**（字号、行高、内边距、两支 `font` 短写）。
 *
 *  `headH` / `rowH` 与表格那两支常量同一条式子（行盒 `round(px × 1.57)` + 上下内边距 + 1px
 *  分隔线）——`body` + `cozy` 出来的正是 `TABLE_HEAD_H`（33）与 `TABLE_ROW_H`（31），也就是
 *  加这个字段之前那张卡。**行高由这一处出**：长图与 PPTX 各自再算一遍的话，同一份报表在
 *  「导出的图」与「导出的 PPT」里行距会不一样——那种差没人会去查代码。 */
export function compareBoxOf(style: CompareStyleSpec) {
  const px = COMPARE_TIERS[style.tier]
  const d = COMPARE_DENSITY[style.density]
  const line = Math.round(px * 1.57)
  return {
    px,
    headY: d.headY,
    headX: d.headX,
    rowY: d.rowY,
    rowX: d.rowX,
    headH: line + d.headY * 2 + 1,
    rowH: line + d.rowY * 2 + 1,
    /** 表头与正文的 canvas `font` 短写。**列宽是按这两支量的**，所以它们也是版面的一部分。 */
    headFont: `600 ${px}px`,
    bodyFont: `${px}px`,
  }
}

/** 斑马纹与「带底色表头」那两层垫在字底下的颜色（§22.10 S3）。**一处定义、五个面共用**：
 *  各写一个数的话，屏幕上 5%、导出里 8%——那种差没人会去查代码。
 *
 *  两层都用**半透明**而不是新色值（与数据条同一条纪律，见 `report-format.rgbaOf`）：
 *  - 斑马纹取**字色**那一路（`page.text`）：浅色主题上是 5% 的黑、深色主题上是 5% 的白，
 *    两边都自动是「比卡片底略深/略浅一档」。取主色的话，深色主题里那条纹会亮成一根灯管。
 *  - 表头那层取**主色**（`ec.palette[0]`）：它是「这张卡的头」，与主题的强调色同源才像设计过的。
 *
 *  每一层各配一个 `*Solid`：把同一个色按同一个 alpha **压在卡片底色上**合成到不透明。
 *  那一份是给 PPTX 的——它的颜色字段只收 6 位 hex（`report_pptx.py` 的 `_hex6`），半透明那版
 *  塞进 plan 会当场抛错。合成用的底必须是 `cardBg`：这两层是垫在**卡片**上的，不是垫在页面底上。 */
export function compareTint(theme: ReportTheme) {
  const base = Number.parseInt((theme.page.cardBg || theme.page.bg).slice(1), 16)
  const solid = (color: string, alpha: number) => {
    const f = Number.parseInt(color.slice(1), 16)
    const at = (shift: number) =>
      Math.round(((f >> shift) & 255) * alpha + ((base >> shift) & 255) * (1 - alpha))
    return `#${[16, 8, 0].map((s) => at(s).toString(16).padStart(2, '0')).join('')}`
  }
  return {
    zebra: rgbaOf(theme.page.text, 0.05),
    zebraSolid: solid(theme.page.text, 0.05),
    head: rgbaOf(theme.ec.palette[0], 0.1),
    headSolid: solid(theme.ec.palette[0], 0.1),
  }
}

/** 归一化之后的对比配置（缺省全在这里落地）。**面板与五个渲染面都读它**，所以「不写 `show`
 *  等于全开」这条只在 `compareOf` 里写一遍。 */
export interface CompareSpec {
  kind: CompareBaselineKind
  /** `kind==='const'` 时那个数（目标 / 预算 / 上年手填一个）。 */
  value?: number
  /** `kind==='period'` 时是上一期还是去年同期（缺省 `prev`——那是更常问的那一个）。 */
  mode?: ComparePeriodMode
  /** 对照列的**表头替换**（缺省用 i18n 的「对照」）。作者把它设成「预算」时，表头就该写「预算」
   *  「目标」——不然读者得回右栏才知道这一列是什么。 */
  baseLabel?: string
  goodWhen: CompareGoodWhen
  /** 出哪几列。四档缺省全开；`bar` 是那根迷你条。没有对照（`kind==='none'`）时
   *  后三档自然落空——一条对照值都没有的「差额」列是没有意义的。 */
  show: { base: boolean; diff: boolean; pct: boolean; bar: boolean }
  /** 怎么摆这些行（§22.10 G2）。**不写 = 取数结果本来的顺序**，所以存量定义一行不动。 */
  sort?: CompareSort
  /** 只看前 N 行（§22.10 G2）。不写 = 全画。 */
  top?: number
  /** 表尾合计行（§22.10 G3）。不写 = 不画。
   *
   *  **键住在 `compare` 下面**（与 `sort` / `top` 同族）：对比卡的每一个旋钮都在这一支里，
   *  顶层那个 `totals` 是**平面表**的（`§22.2` 起同一个键在透视表上指列合计）。两个键共用的
   *  是**取数通道**——都是「把分组维度清空再算一次」那一行（`report-sources.wantsTotals`）。 */
  totals?: boolean
}

/** `component.compare` → 归一化配置。缺省全在这里落地，别处一律不写第二份。 */
export function compareOf(comp: { compare?: ReportCompare }): CompareSpec {
  const c = comp.compare ?? {}
  const b = c.baseline
  // `baseline` 是**判别式 + 载荷**（见 `ReportBaseline`）：只有 `const` 那一支带 `value`，
  // `none` 上连这个键都没有——所以先按 kind 收窄再读，不能直接 `b.value`。
  // `kind` 认不出来时一律当 `none`：文档是能手工改的，一个错字不该让整张卡炸掉
  const kind: CompareBaselineKind = b?.kind === 'const' ? 'const'
    : b?.kind === 'measure' ? 'measure'
      : b?.kind === 'period' ? 'period' : 'none'
  const value = b?.kind === 'const' ? num(b.value) : undefined
  const label = b && b.kind !== 'none' ? b.label : undefined
  const s = c.show ?? {}
  // 排序：认不出的 `by` 一律当「没配排序」（与 `kind`/`mode` 那两条同一个理由——一个错字不该让
  // 整张卡炸掉，也不该悄悄按别的列排）。`dir` 认不出当升序。
  const sortBy: CompareSortBy | undefined = c.sort?.by === 'label' ? 'label'
    : c.sort?.by === 'cur' ? 'cur'
      : c.sort?.by === 'base' ? 'base'
        : c.sort?.by === 'diff' ? 'diff'
          : c.sort?.by === 'pct' ? 'pct' : undefined
  // 「前 N」收进 1..COMPARE_TOP_MAX：`0` / 负数 / 小数 / `NaN` 都当**没配**（画 0 行是最坏的一种
  // 「看着像没数据」，而作者的意图几乎不会是它）。
  const rawTop = num(c.top)
  const top = rawTop === undefined || !Number.isFinite(rawTop) || rawTop < 1
    ? undefined
    : Math.min(COMPARE_TOP_MAX, Math.trunc(rawTop))
  return {
    kind,
    ...(kind === 'const' && value !== undefined ? { value } : {}),
    // 认不出来的 mode 一律当「上一期」：与 kind 那条同一个理由，一个错字不该让整张卡炸掉
    ...(kind === 'period' ? { mode: b?.kind === 'period' && b.mode === 'yoy' ? 'yoy' : 'prev' } : {}),
    ...(label ? { baseLabel: label } : {}),
    goodWhen: c.goodWhen === 'down' ? 'down' : 'up',
    show: { base: s.base !== false, diff: s.diff !== false, pct: s.pct !== false, bar: s.bar !== false },
    ...(sortBy ? { sort: { by: sortBy, dir: c.sort?.dir === 'desc' ? 'desc' as const : 'asc' as const } } : {}),
    ...(top === undefined ? {} : { top }),
    // 合计行（§22.10 G3）：**只认真正的 `true`**（与 `sort`/`top` 那两条同一个理由——文档是能手工
    // 改的、AI 也会写它，`"yes"` / `1` 都当没配）。`false` 与不写等价，所以关掉它就是不写这个键。
    ...(c.totals === true ? { totals: true } : {}),
  }
}

/** 涨跌方向。`unknown` = 两侧至少有一侧没数（空集 / 只有一列），那时**什么都不说**：
 *  把它当成 0 会画出一个「持平」的假结论。 */
export type CompareDir = 'up' | 'down' | 'flat' | 'unknown'

/** 迷你条上的一段（0..1 的轨道比例，`[起, 止]`，止 ≥ 起）。**给区间而不是给长度**：
 *  有负数时柱子是从零线往左长的，只给长度的话每个面都得自己再判一次方向。 */
export type CompareBarSeg = [number, number]

/** 一根要画的杠是哪一路（`§22.10` S4）。**它同时定两件事**：画在哪条道（对照在上 / 差额在中 /
 *  本期在下）、以及什么颜色（对照是弱化的灰、本期是正文色、差额按涨跌上色）。
 *  五个面各拿角色的名字去查自己那套色，不自己判「这根是什么」。 */
export type CompareBarRole = 'base' | 'cur' | 'diff'

/** 迷你条上**一根要画的杠**：轨道比例上的一段 + 它是哪一路。模型出的就是这些，
 *  各面只负责摆到自己的坐标里去（`role` → 道与色），一个判断都不多做。 */
export interface CompareBarRect {
  role: CompareBarRole
  from: number
  to: number
}

export interface CompareRow {
  /** **这一行是取数结果里的第几行**（`splitColumns(result).rows` 的下标）。
   *
   *  §22.10 G2 之前，模型行的下标**就是**原始行的下标，所以两处消费者（`compareHtml` 认高亮命中、
   *  `report-export` 的 `stampCompareRows` 盖取值点）直接拿模型下标去查原始行。加了排序与前 N
   *  之后那条一一映射**断了**——它们是**按 `ri` 查**，不是按自己的位置查。改这里等于同时改那两处。
   *
   *  **在模型里「排回去」是不行的**（两个排序键会互相盖），所以只有这一个出处。 */
  ri: number
  /** 行标签：维度列的取值（多维时按 ` · ` 接起来）。不分组时是空串——那时整张卡只有一行。 */
  label: string
  cur: number | null
  base: number | null
  diff: number | null
  /** 差额率（**小数**，0.24 = +24%）。对照为 0 或没有对照时是 `null`——除零不给「∞」。 */
  pct: number | null
  curText: string
  baseText: string
  diffText: string
  pctText: string
  dir: CompareDir
  /** 差额那一格的颜色档。**持平与没数都不上色**：0 既不正也不负，涂成绿的会让人以为涨了
   *  （与条件格式的 `sign` 那条同一个理由）。
   *
   *  **它已经被条件格式改写过**（§22.10 G4 的 C4）：作者给差额列配了阈值规则、这一格又命中了
   *  （或落进 `else`）时，这里是**那一条的色档**；没有规则、或规则没命中也没有 `else` 时，
   *  才是 `goodWhen` 算出来的那一档（加这个字段之前那张卡）。三档的顺序只结算一次，在
   *  `compareModel` 里——五个面读到的是同一份结论。 */
  tone?: FormatTone
  /** 另外三个值格的颜色档（§22.10 G4）：`cur` / `base` / `pct` → 色档。没命中的键不在这里，
   *  一条规则都没有时整个键不写。
   *
   *  **差额那一格不在这里，它走 `tone`**：那张卡的差额有两处落笔——格子里的字，与迷你条上
   *  差额那一段——分两处存的话，一条规则能把它们染成两种颜色，而它们说的是同一件事。 */
  tones?: Partial<Record<'cur' | 'base' | 'pct', FormatTone>>
  /** 迷你条的路子（§22.10 S4）与这一段的比例；没开条、或这一行没有本期值时是 `null`。
   *  **`rail` 是两根（对照在上、本期在下）、`delta` 一根、`duo` 两根但对照那根已关于零线翻过**——
   *  三档的差别在模型这一层就落成了「要画哪几根、各在哪一段」，所以五个面画的是同一份东西。 */
  bar: CompareBarRect[] | null
}

export interface CompareCol {
  key: 'label' | 'cur' | 'base' | 'diff' | 'pct' | 'bar'
  /** 表头文字。**标签列与迷你条列是空串**（它们不需要表头）。 */
  label: string
  align: 'left' | 'right'
}

export interface CompareModel {
  cols: CompareCol[]
  rows: CompareRow[]
  /** 迷你条那条轨上**零线**的位置（0..1）。所有行共用一条轨，所以它在模型这一层，
   *  不在行里——逐行各算一次的话，同一张卡里的柱子长度就没法互相比较了。 */
  zero: number
  /** **表尾合计那一行**（§22.10 G3）。作者开了 `compare.totals`、取数那一层也真回来了那一行
   *  时才有；其余情形（没开 / 没查 / 没有分组维度 / 五个面没给文案）整个键不写。
   *
   *  **它不在 `rows` 里，这是有意的**：排序与前 N 只摆数据行、迷你条按画出来的那几行归一化、
   *  两个 `ri` 消费者按原始行取数——合计行一样都不参与（它是「一行之和」，与单个分组比长短、
   *  比名次都没有意义）。所以它走**另一条道**：各面把它当表格的「表尾」画（`<tfoot>` /
   *  `tableMetrics` 的 `footer` / PPTX 多一行），与表格那张卡的表尾同一条读法。
   *
   *  它的 `ri` 是 `-1`：那不是取数结果里的任何一行。 */
  footer?: CompareRow
}

/** 排序 + 只看前 N（§22.10 G2）。**只换次序、不动内容**：`ri` 记着每一行原本在哪，所以下游
 *  认高亮命中、盖取值点照旧查得到那一行。
 *
 *  **空值一律沉底，不随方向翻**：把「没数的行」排到第一行，读起来是「这一项最大」——排序键上
 *  最坏的一类错觉。两个空值之间保持原序。
 *
 *  **标签按码位序排，不是拼音序**：`localeCompare` 的默认地区**在 node 与浏览器里不一样**，
 *  拿它排汉字，五个渲染面会排出五种顺序——而「五个面同一份」正是这张卡的纪律。码位序不好看，
 *  但它处处相同。
 *
 *  **同值保持取数顺序**：`Array.prototype.sort` 自 ES2019 起是稳定的（这里靠它，不自己实现一个
 *  稳定排序）。`spec` 里两样都没有时**原样返回**，连 `slice` 都不做——存量定义的输出逐字节不变。 */
export function orderRows(rows: CompareRow[], spec: CompareSpec): CompareRow[] {
  const by = spec.sort?.by
  const top = spec.top
  if (!by && top === undefined) return rows
  const out = rows.slice()
  if (by) {
    const dir = spec.sort?.dir === 'desc' ? -1 : 1
    const keyOf = (r: CompareRow): number | string | null => by === 'label'
      ? (r.label === '' ? null : r.label)
      : by === 'cur' ? r.cur : by === 'base' ? r.base : by === 'diff' ? r.diff : r.pct
    out.sort((a, b) => {
      const va = keyOf(a)
      const vb = keyOf(b)
      if (va === null || vb === null) return va === vb ? 0 : va === null ? 1 : -1
      if (typeof va === 'string' || typeof vb === 'string') {
        const sa = String(va)
        const sb = String(vb)
        return sa === sb ? 0 : (sa < sb ? -1 : 1) * dir
      }
      return va === vb ? 0 : (va < vb ? -1 : 1) * dir
    })
  }
  return top === undefined ? out : out.slice(0, top)
}

/** 对比卡上认的条件格式规则（§22.10 G4）：保留列键 → 那一条规则。
 *
 *  **只认 `threshold`**：另外四档在这张卡上各自讲不通——色阶与数据条按**列内最值**归一，
 *  而这张卡的四个值列是一格一个数现算出来的（没有「这一列」这种东西）；符号档只看正负，
 *  而差额的正负**已经有 `goodWhen` 这一档口径**了（两个旋钮说同一件事，迟早互相矛盾）；
 *  图标集要往格子里塞形状，而这张卡的格子是右对齐的数。
 *
 *  **只认保留列键**（见 `COMPARE_VALUE_KEYS`）：按度量名写的规则在这张卡上一条都不生效。
 *  那是**别的**组件的规则——它在这张卡上无从对应（同一个度量名在 `period` 那一档根本不出现在
 *  输出列里）。面板也只给得出这四个键，所以两条路不会分岔。
 *
 *  同一把键上有两条规则时**与 `tableStyles` 逐字同一条叠法**：按声明顺序，**后一条真命中的
 *  才覆盖前一条**——一条没命中、也没有 `else` 的规则不该把前一条的颜色抹掉（表格那一侧也是
 *  「出不了样式的那一条不算数」，见 `tableStyles` 里那句 `if (!s) return`）。
 *  所以这里收的是**一串**规则，逐格再结算；面板同一个键本来也只给得出一条（加规则时挑的是
 *  还没用过的列），两条只会来自手改的文档或 AI 写的 JSON。 */
export function compareRulesOf(comp: { format?: unknown }): Partial<Record<CompareValueKey, FormatRule[]>> {
  const out: Partial<Record<CompareValueKey, FormatRule[]>> = {}
  for (const rule of formatRules(comp)) {
    if (rule.kind !== 'threshold') continue
    const col = rule.col
    if (col && (COMPARE_VALUE_KEYS as readonly string[]).includes(col)) (out[col as CompareValueKey] ??= []).push(rule)
  }
  return out
}

/** 这一行某一格该上哪个色档（§22.10 G4）。**五个渲染面都读它**——条件格式与 `goodWhen`
 *  谁赢这件事只在 `compareModel` 里结算一次，这里是那次结算的唯一读数处。各面自己写
 *  「先看规则、再看 `tone`」的话，五个面迟早分出两种顺序，而症状是「屏幕上这格是红的、
 *  导出的 PDF 里是绿的」。
 *
 *  值列之外的键（标签列、迷你条列）恒 `undefined`：它们没有「这一格的颜色」可言。 */
export function compareToneAt(row: CompareRow, key: CompareCol['key']): FormatTone | undefined {
  if (key === 'diff') return row.tone
  if (key === 'cur' || key === 'base' || key === 'pct') return row.tones?.[key]
  return undefined
}

/** 取数结果 + 配置 → 整张卡要画的东西。
 *
 *  `labels` 缺省用 {@link COMPARE_LABELS}（源语言）。产物那条路一定传真的文案进来。
 *
 *  `totalsLabel` 是**表尾合计那一行首格的字**（i18n，与表格那张卡同一句）。不给 = 不画合计行：
 *  那一格是这一行唯一的字，空着就是一行没头没尾的数。产物里那段 runtime 重算模型只为拿
 *  `rows` 的 `ri`，所以它**照旧只传三个实参**——合计行在那条路上本来就不画（HTML 已经画过了）。 */
export function compareModel(
  comp: { compare?: ReportCompare; numberFormats?: unknown; dateFormats?: unknown; format?: unknown },
  result: CellValues | undefined,
  labels: CompareLabels = COMPARE_LABELS,
  totalsLabel?: string,
): CompareModel {
  const spec = compareOf(comp)
  const { cols, dims, measures, rows } = splitColumns(result)
  const mi = measures[0]
  const bi = measures[1]
  // 对照值从哪一列来。**`measure` / `period` 而查询里只有一个指标时当作没有对照**（面板会提示
  // 加一个），而不是拿本期当对照——那会画出一张「差额恒等于 0」的卡，看着像数据有问题。
  // `period` 那一档的对照列是引擎多算的（见 `CompareBaselineKind`），到这一层与 `measure` 同形，
  // 所以两档共用这一条判据。
  const hasBase = spec.kind === 'const' ? spec.value !== undefined
    : spec.kind === 'measure' || spec.kind === 'period' ? bi !== undefined
      : false
  const baseCol = hasBase ? (bi === undefined ? undefined : cols[bi]?.name) : undefined
  const curCol = mi === undefined ? undefined : cols[mi]?.name
  // 某一列的格式。**指标卡要多退一步**：它的格式条目**不写 `col`**（那张卡只有一个度量，
  // 见 `numberFormatOf`），按列名一条都找不到——而那张卡上这两个数印的是同一枚徽标，
  // 与它旁边那个大数字必须同一种口径（不然卡上写着「300.0万」、徽标写着「+300」）。
  // 别的类型照旧按列名找：写错列名的格式条目**不该顺手生效**（那是另一列的格式）。
  const fmtOf = (col?: string): NumberFormat | undefined =>
    numberFormatOf(comp as ReportComponent, col) ?? numberFormatOf(comp as ReportComponent)
  const curFmt = fmtOf(curCol)
  const baseFmt = spec.kind === 'const' ? curFmt : fmtOf(baseCol)

  // 条件格式（§22.10 G4）。**规则在这一层读一次**，逐行的只是「这一格命中哪一档」。
  const rules = compareRulesOf(comp)

  /** 这一格最终的颜色档（§22.10 G4 的 **C4**）。**三档的顺序只写在这里**：
   *
   *  1. 规则命中（含它的 `else`——那两件事在 `thresholdTone` 里是同一次求解）⇒ 用规则的色；
   *  2. 规则没命中 / 这一格没数 / 压根没配规则 ⇒ 回落 `fallback`（差额那一格是 `goodWhen`
   *     算出来的那一档，其余三格没有回落，也就是不上色）。
   *
   *  顺序反过来（`goodWhen` 先）的话，作者写的阈值规则会在差额那一列静默失效——而那正是
   *  他配它的唯一理由。 */
  const toneOf = (key: CompareValueKey, v: number | null, fallback?: FormatTone): FormatTone | undefined => {
    let hit: FormatTone | undefined
    // 逐条走、后命中的覆盖先命中的（与 `tableStyles` 同一套叠法，见 `compareRulesOf`）。
    // 没数的那一格 `thresholdTone` 自己就给 `undefined`，这里不必再挡一次。
    for (const rule of rules[key] ?? []) {
      const t = thresholdTone(rule, v)
      if (t) hit = t
    }
    return hit ?? fallback
  }

  /** 对照值**从已经取出来的那一格**判（`const` 那一档与格无关，所以它连值都不看）。
   *
   *  分成两层是因为**两条路上那一格的位置不一样**：数据行是 `result.rows` 里的整行（按**列下标**
   *  取），合计行是一个**独立的紧凑数组**（按**度量顺序**取，见下面 `footer` 那段）。 */
  const baseValOf = (v: unknown): number | null => !hasBase
    ? null
    : spec.kind === 'const'
      ? (spec.value ?? null)
      : bi === undefined
        ? null
        : (num(v) ?? null)

  /** 数据行的对照值：`bi` 是**列下标**（`splitColumns` 那一套），行是整行。 */
  const baseOf = (r: readonly unknown[]): number | null => baseValOf(bi === undefined ? undefined : r[bi])

  /** 一对「本期 / 对照」→ 一整行要画的东西。**数据行与表尾合计行走的是同一个函数**：差额、
   *  差额率、方向、字、着色各写两遍的话，表尾那一行的差额迟早与上面几行对不上（而它正是
   *  读者拿来核对的那一行）。
   *
   *  **它必须在 `compareModel` 里面**：这个函数会被整段内联进产物，函数体里引用任何模块级的
   *  名字都会在产物里变成一个不存在的引用（见文件头那条章程）。 */
  const build = (label: string, cur: number | null, base: number | null, ri: number): CompareRow => {
    const diff = cur === null || base === null ? null : cur - base
    // 对照为 0 时**不给差额率**：除零给 `∞` / `Infinity` 是把「没得比」画成了一个巨大的数。
    const pct = diff === null || base === null || base === 0 ? null : diff / base
    const dir: CompareDir = diff === null ? 'unknown' : diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat'
    // 差额这一格的颜色档：**规则先、`goodWhen` 后**（C4，顺序只写在 `toneOf` 里）。
    const tone = toneOf('diff', diff, dir === 'up' ? (spec.goodWhen === 'down' ? 'bad' : 'good') : dir === 'down' ? (spec.goodWhen === 'down' ? 'good' : 'bad') : undefined)
    // 另外三格：没有规则命中时**不上色**（加这个功能之前它们本来就没有颜色，所以存量定义不动）。
    const other: Partial<Record<'cur' | 'base' | 'pct', FormatTone>> = {}
    const tc = toneOf('cur', cur)
    if (tc) other.cur = tc
    const tb = toneOf('base', base)
    if (tb) other.base = tb
    const tp = toneOf('pct', pct)
    if (tp) other.pct = tp
    return {
      ri,
      label,
      cur,
      base,
      diff,
      pct,
      curText: cur === null ? '' : numberText(cur, curFmt),
      baseText: base === null ? '' : numberText(base, baseFmt),
      diffText: diffText(diff, curFmt),
      pctText: pctText(pct),
      dir,
      ...(tone ? { tone } : {}),
      ...(Object.keys(other).length ? { tones: other } : {}),
      bar: null,
    }
  }

  const out: CompareRow[] = rows.map((r, ri) => {
    // 标签是**维度取值**，所以它跟表格的格子共用同一对日期函数（`dateFormatOf` + `dateText`）：
    // 对比卡按月份分组是常态，明细表印 `2026年9月`、这张卡印 `2026-09` 就是这功能最显眼的漏。
    // 多维时逐列各按自己的列名取格式，没有「谁的格式说了算」这一说。
    //
    // **没有日期格式时走 `plainText`（不是 `String`，也不是数字格式）**：前者只抹掉零点的时间
    // （`2026-09-01T00:00:00` → `2026-09-01`，与表格那一格同一个规则，见 `report-format`），
    // 而维度列里数值取值（`2025` 这种年份列）在它下面仍是「2025」——换成 `numberText` 会变成
    // 「2,025」，那是这一轮之外的观感改动，`report-compare.spec.ts` 里那条「多维标签用 · 连接」
    // 的判据会当场红。
    const labelOf = (j: number): string => {
      const v = r[j]
      if (v == null) return ''
      const d = dateFormatOf(comp as ReportComponent, cols[j]?.name)
      return d ? dateText(v, d.pattern) : plainText(v)
    }
    const label = dims.length ? dims.map(labelOf).join(' · ') : ''
    return build(label, mi === undefined ? null : (num(r[mi]) ?? null), baseOf(r), ri)
  })

  // **怎么摆这些行**（§22.10 G2）：排序在前、截断在后，两件都在**迷你条归一化之前**——条的
  // 范围要按「这张卡上真正画出来的那几行」定，否则只画前 5 行时，那 5 根条是按 20 行定的范围，
  // 长短就与屏幕上能互相比的那几根对不上了（`zero` 与区间是整张卡共用一份，见下面那段）。
  //
  // 排序只是**换个次序**：`ri` 记着每一行原本在哪，所以高亮命中与取值点照旧查得到那一行
  // （见 `CompareRow.ri`）。不排序、不截断时这一段一个字节都不动。
  const drawn = spec.sort || spec.top ? orderRows(out, spec) : out

  // 迷你条（§22.10 S4 的三档）：**一个档位一份卡级归一化**——`zero` 与区间在一张卡上只有一份、
  // 所有行共用它，所以同一张卡里两行的长短可以直接比；逐行各归一化的话，一个 10 与一个 1000
  // 会画成一样长（那是这一列从第一天起就守着的口径）。负值照样画得出来（从零线往左长），所以
  // 区间由数据自己定，不假设「都是正数」——利润、增长额这类指标为负是常态。
  //
  // **三档之间的区间不一样，这是有意的**（「换档」这件事本身就在这儿）：
  //  - `rail` / `duo` 量的是本期与对照本身，区间取那一组数；`duo` 再把它**对称**成 `[-m, m]`
  //    ——不对称的话，全是正数的那类数据里零线就贴在左端、左边一格空间都没有，
  //    「对照往左」根本画不出来。
  //  - `delta` 量的是**差额**，区间取差额自己的那一份。沿用本期/对照的区间是不行的：
  //    本期 1000、对照 990 时差额只占轨道的 1%，那一档就等于什么都没画（而它正是为这种
  //    「变化不大但要看清楚」的行准备的）。
  //  三档都不改数：`cur` / `base` / `diff` 是取数结果算出来的，条只是把它们摊到一条轨上。
  const withBar = spec.show.bar && hasBase
  const barTier: ReportCompareBar = compareStyleOf(comp).bar
  let zero = 0
  if (withBar) {
    const vals: number[] = []
    if (barTier === 'delta') {
      for (const r of drawn) if (r.diff !== null) vals.push(r.diff)
    } else {
      for (const r of drawn) {
        if (r.cur !== null) vals.push(r.cur)
        if (r.base !== null) vals.push(r.base)
      }
    }
    let lo = Math.min(0, ...vals)
    let hi = Math.max(0, ...vals)
    if (barTier === 'duo') {
      const m = Math.max(hi, -lo)
      lo = -m
      hi = m
    }
    const span = hi - lo
    zero = span > 0 ? (0 - lo) / span : 0
    const seg = (v: number): CompareBarSeg => (span > 0 ? [(Math.min(0, v) - lo) / span, (Math.max(0, v) - lo) / span] : [zero, zero])
    // 一段比例 → 一根杠。`mirror` 是 `duo` 的对照那一根：关于零线翻到另一边
    // （`duo` 的零线恒在正中，所以翻过去仍在轨道里）。
    const rect = (s: CompareBarSeg, role: CompareBarRole, mirror?: boolean): CompareBarRect =>
      mirror ? { role, from: 2 * zero - s[1], to: 2 * zero - s[0] } : { role, from: s[0], to: s[1] }
    for (const r of drawn) {
      if (barTier === 'delta') {
        // 只画差额那一根：没有对照就没有差额，也就没有条（与 `rail` 不给对照画一根同一条）。
        r.bar = r.diff === null ? null : [rect(seg(r.diff), 'diff')]
        continue
      }
      if (r.cur === null) continue
      // 顺序就是画的顺序：对照在前、本期在后（`rail` 从第一天起就是这个次序），面按序落笔。
      const base = r.base === null ? null : seg(r.base)
      r.bar = [
        ...(base && barTier === 'duo' ? [rect(base, 'base', true)] : base ? [rect(base, 'base')] : []),
        rect(seg(r.cur), 'cur'),
      ]
    }
  }

  // 不分组时**没有标签列**：那种卡只有一行、每一行的标签都是空串，留着就是一整列空白
  // （读者会以为这列没取到数）。有维度时它恒在最前——行名是读一张对比表的第一落点。
  const colsOut: CompareCol[] = []
  if (dims.length) colsOut.push({ key: 'label', label: '', align: 'left' })
  colsOut.push({ key: 'cur', label: labels.cur, align: 'right' })
  if (hasBase && spec.show.base) colsOut.push({ key: 'base', label: spec.baseLabel || labels.base, align: 'right' })
  if (hasBase && spec.show.diff) colsOut.push({ key: 'diff', label: labels.diff, align: 'right' })
  if (hasBase && spec.show.pct) colsOut.push({ key: 'pct', label: labels.pct, align: 'right' })
  if (withBar) colsOut.push({ key: 'bar', label: '', align: 'left' })

  // 表尾合计（§22.10 G3）。取的是**取数那一层多算的那一行**（`values.totals`：把分组维度清空
  // 再算一次），不是把看得见的这几行加起来——`avg` 与去重计数不是可加的，加起来会给出一个像模
  // 像样的错数（`totalsSpecOf` 那段整段照用，与表格的表尾**同一个出处**）。
  //
  // 五条抑制条件各对应一件事，与表格的 `totalsRow` 同源（那边四条 + 这里多一条文案）：
  // 作者没开这个开关、取数那边没回来那一行（没查 / 手工改过的产物）、**没有分组维度**（这张卡
  // 本来就只有一行，表尾是重影）、没有度量列（没东西可加，画出来是「合计」两个字孤零零一格）、
  // 没有文案。**合计行不吃排序与前 N**（`drawn` 已经排完截完了，它是另挂的一行）。
  //
  // **取值按度量顺序，不是列下标**：`TotalsRow` 是个紧凑数组（`totals[k]` 属于 `measures[k]`，
  // 见 `withTotals` / `cubeTotalsFor`，与表格那张卡的表尾同一个出处）。本期恒是第 0 个度量、
  // 对照恒是第 1 个（`mi`/`bi` 取的就是这两个）——直接拿 `mi`/`bi` 去下标会在「维度在前」这种
  // 常态下取到隔壁那一格（多一个维度时对照那一格还会是 `undefined`，合计行于是空着对照与差额）。
  const totalsVals = spec.totals && totalsLabel ? result?.totals : undefined
  const footer = totalsVals && totalsVals.length && dims.length && mi !== undefined
    ? build(totalsLabel as string, num(totalsVals[0]) ?? null, baseValOf(totalsVals[1]), -1)
    : undefined
  return { cols: colsOut, rows: drawn, zero, ...(footer ? { footer } : {}) }
}

/** 差额那一格的字。**正数补一个 `+`**：对比卡上「涨了还是跌了」要比数字本身先被看见
 *  （负数由 `toLocaleString` 给，它带的那个减号是各面一致的）。 */
export function diffText(v: number | null, fmt?: NumberFormat): string {
  if (v === null) return ''
  return (v > 0 ? '+' : '') + numberText(v, fmt)
}

/** 差额率那一格的字。**一律按百分比出、一位小数，不跟 `numberFormats` 走**：比率与金额不是
 *  同一个单位，同一条格式套上去会印出「0.24万元」。 */
export function pctText(v: number | null): string {
  if (v === null) return ''
  return (v > 0 ? '+' : '') + numberText(v, { percent: true, decimals: 1 })
}

/** 方向标。**不识字也看得出来**（这是对比卡存在的一半理由），所以它是个字形而不是颜色：
 *  色盲、黑白打印、深色主题下颜色都可能失效，箭头不会。 */
export function dirMark(dir: CompareDir): string {
  return dir === 'up' ? '▲' : dir === 'down' ? '▼' : dir === 'flat' ? '—' : ''
}

/** 一行 → 逐列的**字**（顺序与 `CompareModel.cols` 对齐）。
 *
 *  **五个面共用这一份**：各面各拼各的，迟早出现「屏幕上有箭头、PPTX 里没有」这类差别，
 *  而对比卡上最不该有差别。
 *
 *  方向标拼在**差额**那一格里（`▲ +240`）：关掉差额列就是「只要数字」，那时连箭头一起收掉
 *  ——箭头单独成一列的话，会在「本期 + 对照」这种最朴素的用法下白占一格。
 *
 *  迷你条那一列**没有字**，返回的是一小段空白：量宽时靠它顶住（约 42px，与快照那边
 *  `.cmp-track` 的 `min-width:48px` 同一个量级），画的时候那一格是条。 */
export function compareCellText(row: CompareRow, col: CompareCol): string {
  if (col.key === 'label') return row.label
  if (col.key === 'cur') return row.curText
  if (col.key === 'base') return row.baseText
  if (col.key === 'pct') return row.pctText
  if (col.key === 'diff') return row.diff === null ? '' : `${dirMark(row.dir)} ${row.diffText}`
  return ' '.repeat(12)
}

/** KPI 卡上那个涨跌徽标（T8）。**与对比卡同一套算**：走的是同一个 `compareModel`，只是这台
 *  卡片不分组（`dims` 为空），所以那份模型里**恰好只有一行**，徽标取的就是它。
 *
 *  于是「本期 / 对照从哪来」那条判据只有一个实现：`period`（引擎多算一列）、`measure`
 *  （同一个查询的第二个指标列）、`const`（作者手填的目标）三档对 KPI 一样成立——**目标对比**
 *  顺手就有了（`const` 那一档在 KPI 上比在对比卡上更常用）。
 *
 *  `null` = 这一格什么都不挂：没配对照、或对照那一侧没数。**不挂一个 0%**：那两件事在读者
 *  眼里与「真的持平」长得一模一样，而 KPI 卡上那一眼恰恰是最容易被当真的（与 `CompareDir`
 *  的 `unknown` 同一条理由）。
 *
 *  **必须自足**（理由见文件头）：它被整段内联进产物，所以只用 `compareModel` / `dirMark`
 *  这两个名单内的名字——两个都在 `COMPARE_FNS` 里。 */
export interface KpiBadge {
  dir: CompareDir
  /** 涨跌配色档。**持平与没数都不上色**（与 `CompareRow.tone` 同一条）。它带着 `CompareRow`
   *  那一档（后者会被条件格式改写，见 `CompareRow.tone`）——但 kpi 的规则**不写 `col`**
   *  （sidecar 明文要求），所以在指标卡上这条改写实际到不了；类型照宽收是为了不在这一处
   *  再判一次「这条规则是不是给对比卡的」。 */
  tone?: FormatTone
  /** 徽标上那串字：`▲ +24.0%`。对照为 0 时没有率（除零不给「∞」），退成差额 `▲ +240`。 */
  text: string
}

/** KPI 的涨跌徽标；没有对照、或对照那一侧没数就是 `null`（见 {@link KpiBadge}）。 */
export function kpiBadge(
  comp: { compare?: ReportCompare; numberFormats?: unknown },
  result: DatasetQueryResult | undefined,
): KpiBadge | null {
  const row = compareModel(comp, result).rows[0]
  if (!row || row.base === null) return null
  // 率优先（徽标看的是「变了多少」），没有率就退成差额——两样都没有说明这一格不该挂东西
  const num = row.pctText || row.diffText
  const mark = dirMark(row.dir)
  if (!mark || !num) return null
  return { dir: row.dir, ...(row.tone ? { tone: row.tone } : {}), text: `${mark} ${num}` }
}

/** 指标卡的**达成率**（`§22.9` G3）。口径写死在 `docs/REPORT-ENHANCEMENTS-PLAN.md` §22.9 D4，
 *  这里是那四条判据的唯一实现——**四个渲染面都读它**，各面不重算。 */
export interface KpiRate {
  /** 达成率（1 = 刚好达成）。**不 clamp**：`1.28` 就是 128%、负数就是负数——读数照实印，
   *  要夹的是**条的长度**（各面自己夹在 0..1）。 */
  ratio: number
  /** 那行字：`达成率 128.0%`（文案是调用方注进来的，见 `CompareLabels.rate`）。 */
  text: string
  /** 配色档：`ratio >= 1` 好、否则坏。字与条**共用这一档**，与徽标同一个取色来源。 */
  tone: 'good' | 'bad'
}

/** 指标卡的达成率；**这一格不该有这一行时返回 `null`**（调用方据此整行不画）。
 *
 *  口径（§22.9 D4，逐条对应）：
 *  - `baseline` 必须是 `const` 的**有限数**——`measure` / `period` 的对照是动态的（「达成」
 *    无从谈起）、`none` 没有对照，这两档一律不画；
 *  - **分母必须 > 0**：`goodWhen==='up'` 时分母是目标（目标 ≤ 0 ⇒ 不画，`0` 无意义）；
 *    `'down'` 时分母是本期（本期 ≤ 0 ⇒ 不画）；
 *  - **方向**：把「好」的那一侧放分子 —— `up: 本期/目标`、`down: 目标/本期`。于是达成率
 *    **永远「≥ 100% 就是好」**，不随 `goodWhen` 翻方向（成本目标 100、实际 80 ⇒ 125%）。
 *
 *  **必须自足**（理由见文件头）：它被整段内联进产物，用到的 `compareOf` / `compareModel` /
 *  `numberText` / `COMPARE_LABELS` 都在 `COMPARE_FNS` 与 `report-cell` 的名单里。 */
export function kpiProgress(
  comp: { compare?: ReportCompare; numberFormats?: unknown; dateFormats?: unknown },
  result: DatasetQueryResult | undefined,
  labels: CompareLabels = COMPARE_LABELS,
): KpiRate | null {
  const spec = compareOf(comp)
  if (spec.kind !== 'const') return null
  const target = spec.value
  if (target === undefined || !Number.isFinite(target)) return null
  const cur = compareModel(comp, result).rows[0]?.cur ?? null
  if (cur === null || !Number.isFinite(cur)) return null
  const down = spec.goodWhen === 'down'
  if (!((down ? cur : target) > 0)) return null
  const ratio = down ? target / cur : cur / target
  // 不带 `+`（`pctText` 那个加号是「涨跌」的意思，达成率没有涨跌），小数位与它同一口径
  return {
    ratio,
    text: `${labels.rate} ${numberText(ratio, { percent: true, decimals: 1 })}`,
    tone: ratio >= 1 ? 'good' : 'bad',
  }
}

/** 指标卡的**占比**（`§22.9` G4）：这个数占该指标**全量**的百分之几。
 *
 *  「全量」取的是取数结果里那条**不带任何维度**的合计（`CellValues.share`，两条取数路各回一份
 *  ——见 `report-actions` 那两个取数点），所以它跟着筛选器走、却不跟着分组走：
 *  「华东占全国的 32%」与「8 月的合计」是同一个数的两种读法，而不是两次查询。
 *
 *  **不是「屏幕上这些行加起来」**：`avg` 与比率的加法不等于整体口径（`totalsSpecOf` 那段讲的
 *  就是这个），这也是这一行值得单开一条额外取数的原因。 */
export interface KpiShare {
  /** 占比（1 = 全部）。**不 clamp**：与 `KpiRate.ratio` 同一条——读数照实印，要夹的是图形。
   *  可加度量（合计类）正常落在 0..1 之间（分子是分母的一份），筛选到只剩一组时就是 1；
   *  **非可加度量**（平均 / 去重数）的分母不是各份之和，比值本来就可能 > 1。 */
  ratio: number
  /** 那行字：`占比 32.5%`（文案是调用方注进来的，见 `CompareLabels.share`）。 */
  text: string
}

/** 指标卡的占比；**这一格不该有这一行时返回 `null`**（调用方据此整行不画）。
 *
 *  `null` 的三档：没有度量、卡片那一格没数、**没有分母**（这条额外取数没发出去或没回行——
 *  没有分组维度的卡就落在这一档，那张卡上这个数本来就是全量，占比恒 100%，印出来是句废话）。
 *  分母 **≤ 0** 同样不给：0 是除零（`∞` 是把「没得比」画成了一个巨大的数，与 `compareModel`
 *  那条「对照为 0 时不给差额率」同一条）；负的全量说明「部分占全部的百分之几」这句话在这张卡上
 *  本就不成立（利润合计为负时，某一区的正数占它一份会印成「-25%」）——宁可整行不画。
 *
 *  **不需要 `comp`**：占比是一个比率，卡片上的数字格式/日期格式都不该套到它头上
 *  （金额格式套到比率上会印出「0.3万元」——与 `pctText` 不跟 `numberFormats` 走同一条）。
 *
 *  **必须自足**（理由见文件头）：它被整段内联进产物，用到的 `splitColumns` / `num` /
 *  `numberText` / `COMPARE_LABELS` 都在 `COMPARE_FNS` 与 `report-cell` 的名单里。 */
export function kpiShare(
  result: DatasetQueryResult | undefined,
  labels: CompareLabels = COMPARE_LABELS,
): KpiShare | null {
  const { measures, rows } = splitColumns(result)
  const mi = measures[0]
  if (mi === undefined) return null
  const cur = num(rows[0]?.[mi])
  // 分母那一格与 `totals` 同形（`TotalsRow`：按度量顺序、只有度量列），第 0 格就是这张卡
  // 那个度量的全量——两个取数路径（查库 / 归并 cube）给的都是这个形状，与 `withTotals` 同一句。
  const totals = (result as CellValues | undefined)?.share
  const total = totals ? num(totals[0]) : undefined
  if (cur === undefined || total === undefined) return null
  if (!Number.isFinite(cur) || !Number.isFinite(total) || total <= 0) return null
  const ratio = cur / total
  return { ratio, text: `${labels.share} ${numberText(ratio, { percent: true, decimals: 1 })}` }
}

/** `report-cell.ts` 的 `FNS` 内联名单里属于这个模块的那几个函数（消费方是产物那段 runtime）。
 *
 *  名单留在这里而不是那边，理由与 `report-chart.ts` 的 `CHART_FNS` 一模一样：它与上面这串函数
 *  是一件事的两面——加一个函数 = 加一行名单。分开两份就会出现「写好了、产物里没内联」，
 *  而那个症状很隐蔽：**首屏是生成期塞好的 HTML**，卡片是画出来的；直到读者拨一下筛选、
 *  产物现场重算，那一格才整片空白（控制台里是一个 `ReferenceError`）。
 *
 *  `compareHtml` 不在这里：它住在 `report-cell.ts`（要与表格共用那些标记），由那边单独列。 */
export const COMPARE_FNS = [compareOf, orderRows, compareModel, diffText, pctText, dirMark, compareCellText,
  // §22.10 S1–S3 + S5：版面那五个旋钮的两支（`compareHtml` 调它们）。**它们引用的两张表**
  // （`COMPARE_TIERS` / `COMPARE_DENSITY`）是常量，声明在 `report-cell.ts` 的 `CONSTS` 里。
  compareStyleOf, compareBoxOf, compareTint,
  // §22.10 G4：`compareModel` 调 `compareRulesOf`（它再调 `formatRules` / `thresholdTone`，
  // 两个都在 `report-cell` 的 `FNS` 里），五个面调 `compareToneAt`。**三个少一个的症状都是
  // 「拨一下筛选，这张卡整片不画」**——生成期那份 HTML 已经带着颜色了，重画时才现场调它们。
  compareRulesOf, compareToneAt,
  kpiBadge, kpiProgress, kpiShare]
