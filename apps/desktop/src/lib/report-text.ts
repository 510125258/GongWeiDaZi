/** 文本块：样式档位 / 对齐 / 变量插值。
 *
 *  **三个面共用这一份**——编辑器 DOM（`ReportCanvas.tsx` 的 `Cell` 与设计器那几个面板）、
 *  快照与打印页 CSS（report-export）、PNG 画布（report-image）。尺寸只在 TypeScript 这一侧存在
 *  （xlsx 渲染器 2026-09-21 退役，从前那份 `report_render.py` 里的第二张表与它的换算一起没了）。
 *  跨语言的只剩**取值名单**：对齐/垂直对齐在 sidecar 的 `report_schema.py`（`TEXT_ALIGNS` /
 *  `TEXT_VALIGNS`）里也有一份，落盘时按它校验，靠 `report-text.spec.ts` 的跨语言镜像测试钉住
 *  （照 `report-theme.spec.ts` 那套读 .py 逐键比对的先例）。
 *
 *  **档次里的尺寸是常量，不是主题的一部分**：主题只换颜色。所以这里给的是 px/字重/行高，
 *  颜色只声明「取主题的哪一支」（`tone`），由各面自己去 theme.page 里取。
 */
import { metaOf } from '@gongweidazi/shared'
import type { ReportComponent, ReportAlign, ReportTextTier, ReportVAlign } from './office-client'
import { esc } from './report-cell'
import { kindOf } from './report-component-types'

/** 产品名（`{报表名}` 那一格）。参数收 `unknown`、键由 `metaOf` 推——三族的元信息键名就是族名，
 *  所以这里写不出 `if (family === …)`（§1 判据），文档与演示的定义整份传进来即可。
 *
 *  非字符串当没有：读的是未受信任的 JSON，`name` 里塞个对象进去不该让产物印出 `[object Object]`。 */
function nameOf(doc?: unknown): string {
  const name = metaOf(doc)?.name
  return typeof name === 'string' ? name : ''
}

/** 取数那几样（今天只有 `dataSources`）住**顶格**，三族同位置——与元信息那一层分开问。 */
type VarsSource = { dataSources?: { id?: string }[] }

function varsSourceOf(doc?: unknown): VarsSource {
  return doc && typeof doc === 'object' ? (doc as VarsSource) : {}
}

/** 文字的**字体栈**。**快照 CSS 与长图 canvas 必须是同一串**——两边各写一份的话，
 *  同一行字在两个面里的字宽就不同，长图上的断行位置与产物里看到的对不上（而那种差
 *  没人会去查代码，只会说「导出件里挤了」）。所以它住在共用的文字层，两个面都从这里取。
 *
 *  栈里没有 `system-ui`：它在中英文混排时的字重与 `Segoe UI` / `微软雅黑` 不一致，
 *  而本仓的产物在 Windows 上生成、多半也在 Windows 上看。 */
export const TEXT_FONT_FAMILY = '-apple-system, "Segoe UI", "Microsoft YaHei", Roboto, Arial, sans-serif'

/** 栈里那一支**管中文的**。`fontFamilyWith` 把它当锚点用（见那一份的说明）。 */
const CJK_ANCHOR = '"Microsoft YaHei"'

/** **在这套栈里换掉「中文那一支」**（`docs/DOC-BUSINESS-LAYOUT-PLAN.md` §3.2）。
 *
 *  `cjk` 是**一个字体名**（`"仿宋"` / `"黑体"` / 作者自己写的名字），`null` = 不换
 *  （**原样返回 `TEXT_FONT_FAMILY`**——存量文档的字节基线钉着这一条）。
 *
 *  ⚠️ **改的是「栈里第一个有中文字形的名字」，不是往栈尾追加**：这个栈里
 *  `"Microsoft YaHei"` 是有中文字形的，**排在它后面的名字永远轮不到**——
 *  写成 `… "Microsoft YaHei", "黑体" …` 的话中文全被雅黑吃掉、黑体一个字都画不出来，
 *  而屏幕上**什么都不报**（这一条是这一族最贵的那类错：看着像「字体没生效」）。
 *
 *  插在**雅黑前面、`Segoe UI` 后面**同时定了拉丁文那一半：`Segoe UI` 在栈里更靠前且有拉丁
 *  字形，所以拉丁字仍然走它（与今天一样）；中文落到作者选的那一支。这正是 Word 那一面
 *  只写 `w:eastAsia` 时的效果——**两边只有中文字形换、拉丁不换**。 */
export function fontFamilyWith(cjk: string | null): string {
  return cjk ? TEXT_FONT_FAMILY.replace(CJK_ANCHOR, `"${cjk}", ${CJK_ANCHOR}`) : TEXT_FONT_FAMILY
}

/** **CSS 与 canvas 对齐同一行字要多补的那半截行距**（px）。
 *
 *  CSS 把字形垂直居中在行盒里，canvas 的 `textBaseline:'top'` 贴的却是 em 盒顶——不补这半个
 *  行距，整篇文字会比网页端高约 4px（长图与产物逐行错开，而没有任何一处会报错）。
 *
 *  两边各写一遍这条式子是安全的（它是恒等式、没有策略），但**共用的文字层既然已经有名字了
 *  就放这儿**：真正会漂的不是这个减法，是两端各自取的 `lineHeight`——那一个必须由调用方
 *  按自己那一族的行高显式给（报表 1.57、文档 1.6），别让它在这里有个缺省。 */
export function halfLeadOf(fontSize: number, lineHeight: number): number {
  return Math.round((fontSize * lineHeight - fontSize) / 2)
}

// ---------------------------------------------------------------------------
// canvas 上的文字排版（长图那两面共用：报表的 `report-image` 与文档的 `doc-image`）
// ---------------------------------------------------------------------------

/** canvas 的 `font` 串（字号串 + 字体栈）。**字体栈只从 `TEXT_FONT_FAMILY` 出**——
 *  `textMeasurer` 量的宽与画上去的宽必须一样，两处各写一份字体串就会差一截。 */
export const canvasFont = (spec: string): string => `${spec} ${TEXT_FONT_FAMILY}`

/** 同上，但**中文那一支换成作者选的那个**（§3.2 的文档族用）。
 *
 *  ⚠️ **量宽与画字必须用同一个串**：写了字体却只在画的那一刻换上，量出来的行宽还是雅黑的
 *  ——长图上的断行位置会与快照里的对不上（而那种差只会被说成「导出件里挤了」）。 */
export const canvasFontWith = (spec: string, cjk: string | null): string => `${spec} ${fontFamilyWith(cjk)}`

/** 放不下就截断加省略号（单行文本：表头、KPI 标签这类）。 */
export function ellipsis(ctx: CanvasRenderingContext2D, s: string, maxWidth: number): string {
  if (ctx.measureText(s).width <= maxWidth) return s
  let out = s
  while (out.length > 1 && ctx.measureText(out + '…').width > maxWidth) out = out.slice(0, -1)
  return out + '…'
}

/** 断行用的 token 切法。**`wrapText` 与 `wrapTextRich` 共用这一处**：两份写法分头演化的话，
 *  同一个文本块在「勾没勾富文本」两档下的折行位置会不一样，而那看起来像是随机的。
 *  只在 `.match()` 上用（全局正则的 `lastIndex` 由 `String.prototype.match` 自己归零）。 */
const WRAP_TOKEN_RE = /[A-Za-z0-9_.%$#@/-]+|\s+|[^A-Za-z0-9_.%$#@/\s-]/g

/** 纯文本折行：`\n` 是硬换行，其余按 token 折（连续的西文字符/数字视为一个不可断的整词）。 */
export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  for (const para of text.split('\n')) {
    if (!para) {
      lines.push('')
      continue
    }
    let line = ''
    for (const token of para.match(WRAP_TOKEN_RE) ?? []) {
      const next = line + token
      if (line && ctx.measureText(next).width > maxWidth) {
        lines.push(line.trimEnd())
        line = /^\s+$/.test(token) ? '' : token
      } else {
        line = next
      }
    }
    lines.push(line.trimEnd())
  }
  return lines
}

/** 折行后的一行：**逐段**（`bold` 那几段换一副字面），`gap` = 这一行是新段落的头一行。 */
export interface RichLine {
  segs: { t: string; bold: boolean }[]
  gap: boolean
}

/** 富文本那一路的折行：先按 `\n` 分段、每段再按 `**` 切段，然后**逐段换字体**量宽折行。
 *  断行规则与 `wrapText` 逐字相同（同一个 `WRAP_TOKEN_RE`、同一套「整词不拆」），
 *  区别只在「量宽时用的是这一 token 自己那副字面」。 */
export function wrapTextRich(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  plainFont: string,
  boldFont: string,
): RichLine[] {
  const lines: RichLine[] = []
  const paras = text.split('\n')
  for (let pi = 0; pi < paras.length; pi++) {
    // 这一段的第一行会落在 `lines` 的哪个下标上——`gap` 只挂在那一行，靠它记。
    const head = lines.length
    let cur: { t: string; bold: boolean }[] = []
    const put = (t: string, bold: boolean) => {
      const last = cur[cur.length - 1]
      if (last && last.bold === bold) last.t += t
      else cur.push({ t, bold })
    }
    const flush = () => {
      const segs = cur.map((s) => ({ t: s.t, bold: s.bold }))
      const last = segs[segs.length - 1]
      if (last) last.t = last.t.trimEnd()
      lines.push({ segs, gap: pi > 0 && lines.length === head })
      cur = []
    }
    const para = paras[pi]
    if (!para) {
      flush()
      continue
    }
    for (const g of boldSegments(para)) {
      ctx.font = g.bold ? boldFont : plainFont
      for (const token of g.t.match(WRAP_TOKEN_RE) ?? []) {
        const next = cur.map((s) => s.t).join('') + token
        if (cur.length && ctx.measureText(next).width > maxWidth) {
          flush()
          if (!/^\s+$/.test(token)) put(token, g.bold)
        } else {
          put(token, g.bold)
        }
      }
    }
    flush()
  }
  return lines
}

/** `esc` 的**本地别名**，只为 `textInnerHtml` 一句而存在（别处照旧直接写 `esc`）。
 *
 *  那一句是**内联出去**的（`Function.prototype.toString`，见下面的说明），而内联体里对
 *  **跨模块**名字的引用会被转换器改写：vitest 的 SSR 转换把它写成 `__vite_ssr_import_0__.esc`
 *  ——一个成员表达式，产物里那段自足的块**没法**用一个 `var` 满足它（单测跑手抠出来跑的正是
 *  转换后这份源码，所以这一面最先炸）。落成本模块的 `const` 之后，内联体引用的是本模块的名字，
 *  两条路（压缩后的短名 / 转换后的成员表达式）都不会指到别处去。
 *
 *  **别名在产物里还得单独声明一次**（`probeEscHtml` 那条探针）：压缩器把这个 `const`
 *  当成**另一个 binding**、另给一个短名（实测 `escHtml` → `TA`，而它指向的那个函数是 `pe`），
 *  内联体里引用的正是别名那个短名。`report-export` 那一行 `inlineFn(esc, 'escHtml')` 是拿
 *  `Function.prototype.name` 去声明的，**那个名字属于函数自己、不属于这个别名**
 *  ——两次都栽在这上面：`ReferenceError: uP is not defined` / `… TA is not defined`，
 *  一拨筛选整趟重画当场哑掉（**首屏看不出来**：那份正文是生成期画好的；dev 不压缩、
 *  两边同名，开发机上永远复现不了）。 */
const escHtml = esc

export interface TextTierSpec {
  /** 字号（px） */
  px: number
  weight: number
  lineHeight: number
  /** 取主题的哪一支：正文色还是次要色 */
  tone: 'text' | 'muted'
}

/** 档位表。**`body` 一档必须逐字等于加这个功能之前的那套常量**（快照 `body{font:14px/1.57}`、
 *  长图 `BASE='14px'` / `LINE=1.57`），否则老报表一打开观感就变了。
 *  `subhead` 对齐快照里 `.doc-title` 的 15px/600、`note` 对齐 `.muted` 与 `footer` 的 12px。 */
export const TEXT_TIERS: Record<ReportTextTier, TextTierSpec> = {
  body: { px: 14, weight: 400, lineHeight: 1.57, tone: 'text' },
  subhead: { px: 15, weight: 600, lineHeight: 1.45, tone: 'text' },
  title: { px: 22, weight: 600, lineHeight: 1.3, tone: 'text' },
  note: { px: 12, weight: 400, lineHeight: 1.6, tone: 'muted' },
}

/** 顺序即下拉顺序：正文排头（= 默认档） */
export const TEXT_TIER_ORDER: readonly ReportTextTier[] = ['body', 'subhead', 'title', 'note']
export const TEXT_ALIGN_ORDER: readonly ReportAlign[] = ['left', 'center', 'right']
/** 垂直对齐的顺序。**顶排头**——那是加这个字段之前文本块本来的样子（贴着内容框上沿写） */
export const TEXT_VALIGN_ORDER: readonly ReportVAlign[] = ['top', 'middle', 'bottom']

/** 档位与对齐的**实际取值**（缺省补齐）。调用方永远拿得到确定值，不必各自 `?? 'body'`。 */
export const tierOf = (comp: ReportComponent): ReportTextTier => comp.textStyle?.tier ?? 'body'
export const alignOf = (comp: ReportComponent): ReportAlign => comp.textStyle?.align ?? 'left'
export const valignOf = (comp: ReportComponent): ReportVAlign => comp.textStyle?.valign ?? 'top'

/** 段与段之间多留的那点空，单位是 **em（档位字号）**——`§22.6`。
 *
 *  **五个面共用这一个数**，各折各的单位：HTML 两面写进 `<p>` 的 `margin-top`（本来就是 em）、
 *  长图乘 `spec.px` 折成 px、PPTX 再乘 0.75 折成 pt 写进段落的 `space_before`。各写一份常量的话，
 *  同一个文本块在屏幕与幻灯片上的段距会不一样，而那种差没人会去查代码。
 *
 *  **比一个空行小、比一个换行大**：行高已经给了 1.57 的行距，再叠半行字才读得出「这是新的一段」
 *  而不至于像两段之间夹了张白纸。 */
export const TEXT_PARA_GAP_EM = 0.5

/** 这一块文本要不要按**富文本**解释（`textStyle.rich`，缺省关）——`§22.6`。
 *
 *  **它是一次协议决定，所以必须有个显式开关**：一旦开了，`text` 里的 `**` 就有了语义，
 *  存量定义里真写过 `**` 的会当场变粗（今天原样印出来）。默认关 = 老定义逐字节不变。
 *
 *  **既管标记也管版式**（三件事同一个开关）：`**加粗**`、`\n` 切成确定的段落、
 *  段与段之间留出 `TEXT_PARA_GAP_EM`。三件都会动字节，所以就一颗开关——分三颗的话
 *  「开了富文本却没开段距」这种组合既没人测也说不清该长什么样。 */
export const textRichOf = (comp: ReportComponent): boolean => comp.textStyle?.rich === true

/** 把一段文字按 `**强调**` 切成若干段（`bold` 标出哪几段是强调）。**三面共用这一处切法**：
 *  HTML 那两面把强调段包成 `<strong>`、长图逐段换字体、PPTX 逐段换 run。各切一份的话，
 *  「屏幕上粗、PPT 里不粗」只会出现在其中一面上。
 *
 *  规则刻意小：**只认成对的 `**`**，落单的原样留着（作者打两个星号想当字面量时不会掉字）；
 *  中间不许再有 `*`（`**a**b**` 这种含糊写法按第一个成对处切，剩下的当普通字）。
 *  不做斜体/颜色/链接/列表——每加一个标记，协议面积就大一倍，而报表抬头上真用的只有加粗。
 *
 *  **入参是已转义/已插值的字符串**（HTML 那面必须如此：先转义再包标签，顺序反了就是把
 *  读者的输入当 HTML 解释，XSS 面直接打开）。
 *
 *  **可以内联进产物**：只引用入参，正则写在函数体里（不是模块级常量）。 */
export function boldSegments(s: string): { t: string; bold: boolean }[] {
  const out: { t: string; bold: boolean }[] = []
  const re = /\*\*([^*]+)\*\*/g
  let at = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    if (m.index > at) out.push({ t: s.slice(at, m.index), bold: false })
    out.push({ t: m[1], bold: true })
    at = m.index + m[0].length
  }
  if (at < s.length) out.push({ t: s.slice(at), bold: false })
  return out
}

/** 「这个文本块不画卡片壳」——**五个面都问这一个问题**，别各写各的判据：
 *  它同时决定底色/描边/圆角**和**内边距（裸文本 `0 2px`、带壳 `10px 12px`），
 *  一处判漏就是「卡片画了但文字还贴着边」。
 *
 *  壳的判据本体在 `COMPONENT_KINDS` 的 `shell` 那一格（文本是 `optional`，由 `boxed` 定；
 *  指标卡/表格/图表是 `always`），这里只是把「是文本、且作者没勾带壳」念出来——名字与调用点
 *  都是文本支的，所以留在本模块，不搬进登记表。 */
export const isBareText = (comp: ReportComponent): boolean =>
  kindOf(comp.type).shell === 'optional' && comp.textStyle?.boxed !== true

// ---------------------------------------------------------------------------
// 变量插值
// ---------------------------------------------------------------------------

/** 渲染时能替换的八个值。**一次渲染算一次、整份传下去**——每块文本各取一次时钟的话，
 *  跨零点的那次导出会出现同一份产物里两个日期。
 *
 *  **前四个是这份文档自己的**（生成期就定死），**后四个是读者点出来的**（`VIEWS` 方案 §5.3）。
 *  后四个在生成期一律空串：产物是交付物，`{点击值}` 说的是「此刻屏幕上那一格」，
 *  没有读者就没有值——PNG / PPTX / 打印这几面因此印出空处，那正是它们该有的样子
 *  （那几张纸上没有下钻这回事）。产物那面由运行时按当下的路径重新插值（`paintText`）。 */
export interface ReportTextVars {
  reportName: string
  pageTitle: string
  dataSource: string
  /** 本地 YYYY-MM-DD，渲染当时那一天（见 todayIso） */
  date: string
  /** 路径**末步**的值（原值转文本，`null` → 空串）：读者最近点的那一格 */
  clickValue: string
  /** 路径末步的维度名 */
  clickDimension: string
  /** 整条路径，`维度：值` 用 `›` 连（与面包屑同一个分隔符） */
  drillPath: string
  /** 读者拨的那排筛选，`字段：值` 用 `、` 连。一条没选 = 空串 */
  filters: string
}

/** 占位符词表。**面板的「插入变量」下拉与下面的解析器共用这一张**——两处各写一份的话，
 *  下拉里插进去的词解析器认不出来，表现为「点了没反应」。
 *
 *  后四个（`{点击值}` 起）读的是**运行时**那几样：它们在产物里跟着读者的点击/筛选变，
 *  在设计器里是空的（见 `ReportTextVars` 那段）。 */
export const TEXT_VAR_TOKENS: readonly { key: keyof ReportTextVars; token: string }[] = [
  { key: 'reportName', token: '{报表名}' },
  { key: 'pageTitle', token: '{页名}' },
  { key: 'dataSource', token: '{数据源}' },
  { key: 'date', token: '{日期}' },
  { key: 'clickValue', token: '{点击值}' },
  { key: 'clickDimension', token: '{点击维度}' },
  { key: 'drillPath', token: '{下钻路径}' },
  { key: 'filters', token: '{筛选条件}' },
]

/** 只认上面那八个名字。**别的花括号原样留着**——`{随便}` 是字面量。
 *  这样「想打一对花括号」不会变成一个必须查文档才知道怎么转义的坑。 */
const TOKEN_RE = /\{(报表名|页名|数据源|日期|点击值|点击维度|下钻路径|筛选条件)\}/g

const VAR_OF_TOKEN: Record<string, keyof ReportTextVars> = {
  '{报表名}': 'reportName',
  '{页名}': 'pageTitle',
  '{数据源}': 'dataSource',
  '{日期}': 'date',
  '{点击值}': 'clickValue',
  '{点击维度}': 'clickDimension',
  '{下钻路径}': 'drillPath',
  '{筛选条件}': 'filters',
}

/** 内联这一段要用的**两个模块级常量**（`TOKEN_RE` 与 `VAR_OF_TOKEN`）：名字取打包后的真名，
 *  值由下面那两行自己给。探针的函数体里就写着名字，与 `report-cell` 的 `CONSTS` 是同一招
 *  （那边包成了 `CONSTS` 表 + `constName`，这里只有两条，不值得再搭一层）。 */
function probeTokenRe() {
  return TOKEN_RE
}
function probeVarOfToken() {
  return VAR_OF_TOKEN
}
/** 段距那个数（`TEXT_PARA_GAP_EM`）。**与上面那条同一个理由**：`textInnerHtml` 的富文本那一支
 *  写的是 `` `${TEXT_PARA_GAP_EM}em` ``，压缩后的引用是短名，不声明就是 `ReferenceError`。
 *  数被折进函数体时探针取不到名字，那条**不声明**——此时内联体里已经是 `0.5` 本身。 */
function probeParaGap() {
  return TEXT_PARA_GAP_EM
}
/** 上面那个别名**变量**在产物里的短名（`textInnerHtml` 的内联体引用的就是它）。
 *
 *  **探针不是多余的**：`escHtml` 是 `const escHtml = esc` 落成的一个**新变量**，压缩器给它
 *  一个独立的短名，而 `Function.prototype.name` 拿到的是那个函数**自己的**名字——两个名字
 *  实测不同（`TA` vs `pe`），所以「把别名传进 `inlineFn`」这条路也不通（试过）。 */
function probeEscHtml() {
  return escHtml
}

/** 产物内联用：`renderTextVars` 那段源码**离不开的**两个常量、`textInnerHtml` 富文本那一支
 *  用到的段距那个数（`§22.6`），各声明一份；
 *  外加 `textInnerHtml` 离不开的那个**别名变量**（它由调用方那行 `inlineFn(esc, 'escHtml')`
 *  的**字面量那一半**声明出来，这里只补它在产物里的真名——见 `probeEscHtml`）。
 *
 *  **为什么不能只内联函数本身**（VIEWS 方案 §5.3 那道坎）：内联靠 `Function.prototype.toString`
 *  取源码，而发布那一份是 minify 过的——函数体里对这两个名字的引用已经是短名（`x0` / `y0`），
 *  只声明 `renderTextVars` 的话，产物里就是 `ReferenceError: x0 is not defined`。
 *  **dev 不压缩、两边同名，在开发机上永远复现不了**（`report-export.inlineFn` 那条注释记的是同一个坑）。
 *
 *  **值不能一律 `JSON.stringify`**：`TOKEN_RE` 是正则，序列化出来是个空对象 `{}`——产物里拿它去
 *  `replace` 是 `TypeError`。正则写 `new RegExp(源, 标志)`；`replace` 每次都会把全局正则的
 *  `lastIndex` 归零（`String.prototype.replace` 的既有行为），所以共享同一个正则实例是安全的。
 *
 *  压缩器若把某个常量**折进了函数体**（探针里就只剩字面量、取不出名字），那一条**不声明**：
 *  内联体里已经是值本身，再声明一遍才是多余。别名那一条同理：探针取回的若是 `escHtml`
 *  自己（dev 不压缩就是这个样子），声明也是多余的。 */
export function textVarsInlineSource(): string {
  const one = (probe: () => unknown, literal: string, expr: string): string => {
    const real = /return\s+([A-Za-z_$][\w$]*)/.exec(probe.toString())?.[1]
    if (!real) return ''
    return real === literal
      ? `var ${literal} = ${expr};`
      : `var ${real} = ${expr};\n  var ${literal} = ${real};`
  }
  /** 别名那一条**方向相反**：真名才是要被声明出来的那个，字面量名（`escHtml`）已经由
   *  `inlineFn(esc, 'escHtml')` 那一行的**后半句**声明好了，这里只是把值倒过去。 */
  const alias = (probe: () => unknown, literal: string): string => {
    const real = /return\s+([A-Za-z_$][\w$]*)/.exec(probe.toString())?.[1]
    return real && real !== literal ? `var ${real} = ${literal};` : ''
  }
  return [
    one(probeTokenRe, 'TOKEN_RE', `new RegExp(${JSON.stringify(TOKEN_RE.source)}, ${JSON.stringify(TOKEN_RE.flags)})`),
    one(probeVarOfToken, 'VAR_OF_TOKEN', JSON.stringify(VAR_OF_TOKEN)),
    one(probeParaGap, 'TEXT_PARA_GAP_EM', String(TEXT_PARA_GAP_EM)),
    alias(probeEscHtml, 'escHtml'),
  ]
    .filter(Boolean)
    .join('\n  ')
}

export function renderTextVars(s: string, vars: ReportTextVars): string {
  return s.replace(TOKEN_RE, (m) => vars[VAR_OF_TOKEN[m]])
}

/** 文本块的**整格正文**：插值 → 转义 → 换行转 `<br>`（`rich` 时改走段落 + 强调）。
 *
 *  **两个面共用这一句**：生成期那份静态正文（`componentHtml` 的文本支）与产物运行时那次重画
 *  （`report-export` 的 `paintText`）。后者是**内联出去的源码**（`Function.prototype.toString`），
 *  所以这一句只能引用入参、**本模块**的名字、以及本就在内联名单里的几个名字
 *  （`escHtml` / `renderTextVars` / `boldSegments` / `TEXT_PARA_GAP_EM`）——多引一个跨模块的名字，
 *  产物里就是 `ReferenceError`（`report-cell.ts` 头上那份名单的约束在这里同样适用，
 *  而头上那个别名正是为它留的；段距那个数另有探针，见 `probeParaGap`）。
 *
 *  抽成函数还有一层：换行那半句里含**转义序列**，直接写进内联模板就得多一层反斜杠
 *  （而写错了在 dev 上永远看不出来，正是这一片反复要防的那类坑）；抽到普通源码里，
 *  两个面天然逐字相同。
 *
 *  **`rich` 那一支（`§22.6`）**：`\n` 不再是 `<br>` 而是**另起一个段落**（`<p>`），段与段之间
 *  靠那个 `margin-top` 留出段距——`<br>` 是同一段里的软换行、给不出段距，所以这两件事
 *  （换行写确定 + 段间距）本来就是同一件。**间距写在内联 `style` 上、不新挂类名**：
 *  同一个字符串既要在产物里渲染、又要在 React 画布上渲染（那边没有这张样式表），
 *  内联样式是唯一一处两边都认的写法。`margin` 只给**上面的**那一头——`p + p` 之间取
 *  上边那 0.5em、末段身后不留尾巴（末段身后那段会在 `overflow: hidden` 的格子里白白占高）。
 *
 *  **强调必须后于转义**：先 `escHtml` 再包 `<strong>`，替换产物是我们自己造的标签；
 *  顺序反了就是把作者的输入当 HTML 解释，XSS 面直接打开。 */
export function textInnerHtml(s: string, vars: ReportTextVars, rich = false): string {
  const text = escHtml(renderTextVars(s ?? '', vars))
  if (!rich) return text.replace(/\n/g, '<br>')
  return text
    .split('\n')
    .map((p, i) => {
      const body = boldSegments(p)
        .map((g) => (g.bold ? `<strong>${g.t}</strong>` : g.t))
        .join('')
      return `<p style="margin:${i ? `${TEXT_PARA_GAP_EM}em 0 0` : '0'}">${body}</p>`
    })
    .join('')
}

/** 本地日期的 YYYY-MM-DD。**不走 toISOString**——那个按 UTC 算，东八区的晚上会退回前一天，
 *  而「数据截至 2026-09-18」这种话读者是照本地日历理解的。 */
export function todayIso(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 一份文档 + 一页 → 那一页的插值上下文。三条来自 doc，日期取当下。
 *  `dataSource` 取第一个数据源的 id——协议里数据源只有 `{id, datasetId}`，没有显示名，
 *  而 id 默认就是「数据」（见 report-design.starterReport），正是要显示给读者的那个词。
 *
 *  **后四个（读者点出来的那几样）在这里恒为空串**：本函数是**生成期**那一份上下文，
 *  它同时被正文、PNG、PPTX、打印页与设计器画布用，那几面都没有「读者点过哪一格」这回事。
 *  产物那面由运行时另算（`report-export` 的 `textVarsAt`），两份上下文**同一个形状**
 *  ——形状在这里定死，运行时那份照它填。 */
export function textVarsOf(doc?: unknown, page?: { title?: string }, now?: Date): ReportTextVars {
  const report = varsSourceOf(doc)
  return {
    reportName: nameOf(doc),
    pageTitle: page?.title ?? '',
    dataSource: report.dataSources?.[0]?.id ?? '',
    date: todayIso(now),
    clickValue: '',
    clickDimension: '',
    drillPath: '',
    filters: '',
  }
}

/** 插值上下文的**记忆键**：只由真正进插值的几个字符串构成，**不含版式**。
 *
 *  调用方拿它当 `useMemo` 的依赖去建「页 → vars」的表。键里若混进版式，拖动时每帧都会重建
 *  那张表、每张卡片的 `vars` 每帧都是新引用——而 `Cell` 是 `memo` 的（拖动时整页跟着重渲），
 *  memo 就这么白包了，表现为「拖一格整页 ECharts 重画一遍」。
 *
 *  **「读者点出来的」那四个不进这个键**：它们在设计期恒为空串（见 `textVarsOf`），
 *  多写四个常量进去只会让键变长。 */
export function textVarsKey(doc?: unknown, pages: readonly { id: string; title?: string }[] = []): string {
  const report = varsSourceOf(doc)
  return [
    nameOf(doc),
    report.dataSources?.[0]?.id ?? '',
    ...pages.map((p) => `${p.id}${p.title ?? ''}`),
  ].join('\u0000')
}
