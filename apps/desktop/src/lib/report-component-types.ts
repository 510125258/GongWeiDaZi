/** 组件类型的**唯一名单**：左栏磁贴、新卡片的默认尺寸与默认取数、卡片壳的判据、
 *  以及「这一类型认哪些专属键」都以这里为准。
 *
 *  写成 `Record<ReportComponentType, ComponentKind>` 而不是数组是**故意的**：协议新增一个
 *  组件类型而这里没表态，编译期当场报「缺键」。数组写法漏一个只是少一块磁贴，没有任何一处会响
 *  ——与 `report-chart-types.ts` 的 `CHART_NEEDS`、`report-design.ts` 的 `FIELD_EDITOR` 同一个手法。
 *
 *  **为什么要有这张表**：在这之前，组件类型的分派散在十个文件里（三个渲染面、左栏、右栏、
 *  设计器的默认值、AI 的提示词与工具 schema……）。加一个类型要在那十个文件里各找一遍，
 *  漏一处就是「屏幕上画得出来、导出没了」——仓里反复吃过这个形态的亏
 *  （`visiblePages` 那条「九处枚举一处不走就漏一个面」的注释就是记账）。
 *  这里收的是**声明**，不是渲染实现：四个面各自的画法差别太大（DOM 串 / canvas 2d），
 *  合成一张表只会把它们揉成谁也读不懂的一团。所以分两条路：
 *
 *  - **声明**（这里）：这一类型取不取数、能不能发起下钻、卡片壳长什么样、默认多大、认哪些键、
 *    哪个面画不画得出来。
 *  - **穷尽守卫**（各个面各自）：每个面的分派末尾有一个 `const _: never = comp` 之类的守卫，
 *    新增类型时那里**编译不过**，逼着每个面表态。`report-component-types.spec.ts` 再钉一道，
 *    防的是「守卫被顺手删掉」。
 *
 *  `report_schema.py` 那边有一份**同样的**三项名单（`COMPONENT_TYPES` / `DATA_TYPES` /
 *  `DRILL_TYPES`），两边没有共用代码，靠 `report-component-types.spec.ts` 读 `.py` 源抽名字钉住。
 *  漂了的症状很具体：界面上给得出的类型落盘被判 `BAD_COMPONENT_TYPE`；或者面板允许在指标卡上
 *  配下钻阶梯，而保存时被拒——指标卡没有取值点可点，它是下钻的**跟随者**，不是发起者。
 */
import type { ReportCardStyle, ReportComponent, ReportComponentType } from './office-client'

/** 渲染面。`faces` 说的是**这一类型在那一面画不画得出来**。
 *  `canvas` 是设计器那张画布，`html` 是产物那份单文件快照（含打印/PDF），`png` 是长图。
 *
 *  ⚠️ **`pptx` 那一面 2026-09-29 随报表 PPTX 出口一起退役**（`docs/DECK-PPTX-PLAN.md` §3 A 块）：
 *  它的唯一生产者 `lib/report-pptx.ts` 删掉之后，`rendersIn(t, 'pptx')` **一个调用点都不剩**，
 *  留着这一档只会让人以为报表还出 PPTX（同一份施工单 §5 的「没做的」里记着这条损失）。
 *  可编辑的演示稿现在只有演示族有，那一面在 `lib/deck-pptx.ts`——**别照旧文档把它接回来**。 */
export type ComponentFace = 'canvas' | 'html' | 'png'

export interface ComponentKind {
  type: ReportComponentType
  /** 取不取数（sidecar `DATA_TYPES` 的镜像）。false 的写 `data` 是硬错，不是静默忽略 */
  data: boolean
  /** 能不能**发起**下钻阶梯（sidecar `DRILL_TYPES` 的镜像）。
   *  false **不等于**「不吃下钻」：指标卡不声明阶梯，照样吃面包屑的收窄——它只是没有取值点，
   *  点不出「把这一格锁进路径」这个手势。 */
  drill: boolean
  /** 新放下去时默认要几个维度、几个度量。图型另有要求的由 `CHART_NEEDS` 抬高（取大 / 恰好）。 */
  want: { dims: number; measures: number }
  /** 卡片壳。`always` = 总是画（指标卡/表格/图表）；`optional` = 由作者定（文本块的
   *  `textStyle.boxed`）；`never` = 这一格不画卡片壳（筛选器格子自带一套一模一样的壳，
   *  外面再套一层就是双描边 + 多一圈内边距）。 */
  shell: 'always' | 'optional' | 'never'
  /** 新建时的默认尺寸（12 列栅格 × 48px 行高）。给的是「一放下去就能看」的大小，不是最小值
   *  ——协议里**没有最小值**这个概念，改尺寸只受边界与撞车约束（`report-layout.inBounds`）。 */
  size: { w: number; h: number }
  /** 这一类型认的**专属键**（`ReportComponent` 上除 `id`/`type`/`layout` 之外的那些）。
   *  由 spec 保证「协议上每一个可选键都被至少一个类型认领」——加键而没人管就是死键。 */
  keys: readonly string[]
  /** 这一类型在**每个渲染面上**画不画得出来。今天五类都是三个面全画；
   *  将来某个面画不了的组件在这里写 false，各个面据此降级并说明。 */
  faces: Record<ComponentFace, boolean>
}

const ALL_FACES: Record<ComponentFace, boolean> = { canvas: true, html: true, png: true }

/** 顺序即左栏「组件」那一段的磁贴顺序（图表不在其中——它已经摊成 45 块图型磁贴，
 *  再来一颗「图表」按钮就是同一件事的第二个入口，见 `COMPONENT_TILES`）。 */
export const COMPONENT_KINDS: Record<ReportComponentType, ComponentKind> = {
  kpi: {
    type: 'kpi',
    data: true,
    // **不发起下钻**：它的查询没有维度，没有取值点可点。它是下钻的跟随者
    drill: false,
    // 只有一个度量，没有分组维度
    want: { dims: 0, measures: 1 },
    shell: 'always',
    size: { w: 3, h: 2 },
    // `compare`（T8）：指标卡上挂**一枚涨跌徽标**（`▲ +24.0%`），配置是那一套里少三样的几样
    // ——`measure` / `show` / 对照列名在它上面不合法（没有第二个指标、没有列），sidecar 会拒
    keys: ['fill', 'border', 'data', 'compare', 'format', 'numberFormats', 'drillParams', 'head'],
    faces: ALL_FACES,
  },
  table: {
    type: 'table',
    data: true,
    drill: true,
    want: { dims: 1, measures: 2 },
    shell: 'always',
    size: { w: 6, h: 6 },
    // 只有表格有「表尾」（合计 / 分组小计）——指标卡本身就是合计，图表的合计该是另一条系列
    // `onClick` 是 T10 的键，`selectStyle` 是 D1 的，`jump` 是 D2 的——头两个直到 D1 才补进这张
    // 表：那条「协议键都得有人认领」的 spec 是从 `FIELD_EDITOR` 往这儿查的，而 `onClick` 当时
    // **两边都没写**，于是一路穿过（协议里活着、登记表里查无此键）。加键时 fixture 与这里要一起改。
    keys: ['fill', 'border', 'data', 'format', 'numberFormats', 'totals', 'subtotals', 'drill', 'drillParams', 'onClick', 'selectStyle', 'jump', 'head'],
    faces: ALL_FACES,
  },
  chart: {
    type: 'chart',
    data: true,
    drill: true,
    want: { dims: 1, measures: 2 },
    shell: 'always',
    size: { w: 6, h: 6 },
    // 数字格式只认 unit：数值轴的刻度是 ECharts 自己算的，小数位与百分比插不上手
    keys: ['fill', 'border', 'data', 'chart', 'format', 'numberFormats', 'drill', 'drillParams', 'onClick', 'selectStyle', 'jump', 'head'],
    faces: ALL_FACES,
  },
  compare: {
    type: 'compare',
    data: true,
    // **能发起下钻**（§22.10 G1，2026-09-28）：可点的是**行标签那一格**——它是维度取值，
    // 也就是「点一根柱子」在表格上的对应物。产物那半由 `report-export.stampCompareRows`
    // 把取值盖在那一格上（不是整行：数值那几格点了不做事），画布那一面照旧是只读预览
    // （它与表/图共用 `ReportCanvas`，本来就一个下钻点击都不认）。
    // **不分组（没有维度列）的卡没有标签格 ⇒ 点不动**——那是正确行为，没有东西可点。
    // 注意 true 只对**发起**说话：不写阶梯时它照样是跟随者（面包屑收窄照旧作用于它的查询）。
    drill: true,
    // 一个维度分组、两个度量（本期 + 对照）。**要两个**：`baseline.kind==='measure'` 的对照
    // 就是 `query.measures[1]`，只给一个量的话新卡一放下去只有「本期」一列。
    want: { dims: 1, measures: 2 },
    shell: 'always',
    size: { w: 6, h: 5 },
    // `format` 是 G4 进来的（对比卡上按保留列键 `cur`/`base`/`diff`/`pct` 上色）；
    // 后五个是 G1 进来的，与表/图那张单子同款——`onClick` 那三种「点了不往下钻」的动作、
    // 高亮的样子（`selectStyle`）、跳转（`jump`），以及这一档的开关（`drillParams`）。
    keys: ['fill', 'border', 'data', 'compare', 'format', 'numberFormats', 'drill', 'drillParams', 'onClick', 'selectStyle', 'jump', 'head'],
    faces: ALL_FACES,
  },
  text: {
    type: 'text',
    data: false,
    drill: false,
    want: { dims: 0, measures: 0 },
    // 壳由作者定：`textStyle.boxed` 不写就是裸文本（透明无边框），见 `report-text.isBareText`
    shell: 'optional',
    size: { w: 12, h: 2 },
    keys: ['fill', 'border', 'text', 'textStyle', 'head'],
    faces: ALL_FACES,
  },
  image: {
    type: 'image',
    // 图片不取数：图就在它自己的定义里（`image.data` 是一串 data URI，见 `ReportImage`）
    data: false,
    // 没有取值点可点（它连查询都没有），所以既发不起下钻、也没有可点的格子
    drill: false,
    want: { dims: 0, measures: 0 },
    // **不画卡片壳**：图自己就是这一格的边。给一张透明底的 logo 套一层白卡 + 1px 描边，
    // 观感是「贴错了」；而每个面画的壳（白底/圆角/内边距）还会把图挤小一圈、与作者摆的
    // 尺寸对不上。所以图片走的是与筛选器格子同一档（`never`），各面在画壳那一段之**前**分派。
    shell: 'never',
    // 一放下去 4×4 格（192×192）：logo 与示意图都在这个量级，图多半是正方形的
    size: { w: 4, h: 4 },
    // 只有 image 认这一棵（`image` 键本身：data / fit / alt，见 ReportImage）
    keys: ['fill', 'border', 'image', 'head'],
    faces: ALL_FACES,
  },
  filter: {
    type: 'filter',
    // 筛选器筛的是一条条**文档级**的 `filters`，它自己不带查询
    data: false,
    drill: false,
    want: { dims: 0, measures: 0 },
    shell: 'never',
    size: { w: 12, h: 2 },
    keys: ['fill', 'border', 'filterStyle'],
    faces: ALL_FACES,
  },
  panel: {
    type: 'panel',
    // 窗口是**容器**，不取数：它自己不带查询，装的是别人的卡片
    data: false,
    // 没有取值点可点（它连查询都没有）。false **不等于**「不吃下钻」——它里面的卡片照吃，
    // 而且面包屑收窄照样把整块一起收窄（它是个跟随者，与指标卡同一档）
    drill: false,
    want: { dims: 0, measures: 0 },
    // **不画卡片壳**：窗口自己那一圈框（标题栏 + 圆角 + 描边）就是它的样子。外面再套一层
    // 白底卡壳，观感是「框里还有一张卡」——而且两层内边距叠起来，子卡离边线的距离与作者
    // 在画布上量到的不一致（那是 W8 专门要拆掉的那条 `margin:-pad`）。与 `image` 同一档。
    shell: 'never',
    // 一放下去 6×6 格（半页宽、288px 高）：装得下两三张卡片，是「先拉个框再往里放」的常见起点
    size: { w: 6, h: 6 },
    // 只认 `panel` 这一棵（title / headerRows / pad / fill / border，见 ReportPanel）。
    // **几何不在这里**——外框就是 `layout`，与别的组件同一套坐标，所以窗口不占第二个矩形键。
    // `children`（装的是谁）是**顶格**的：`panel` 整棵不写是常态，而缺省外观的窗口照样能装卡，
    // 放进 `panel` 就等于「想装卡必须先写 panel」（见 ReportComponent.children）。
    keys: ['fill', 'border', 'panel', 'children'],
    faces: ALL_FACES,
  },
  /* ── 2026-10-13 加的七个（第一百三十一轮，用户：「还缺少一些其它样式或类型的组件」）─────
   *
   *  三族九项里的七种（另外两项是「整份报表一档的卡片样式」与这四个字本身，见下面
   *  `cardLookOf`）。共同的两条：
   *
   *  ① **版式件三个的 `shell` 都是 `never`**：一条分隔线、一行标题、一块空地**自己就是那一格的
   *     样子**，外面再套一层白底卡壳，观感是「一条线外头还有个框」。与 `image`/`panel`/`filter`
   *     同一档，各面在画壳那一段之**前**分派。
   *  ② **数据展示件三个的 `drill` 都是 `false`**：进度/排行/指标组都没有「可点的取值点」——
   *     排行是有名次的，但那个名次不是维度取值（它是排出来的），点它没有「锁进这一格」这回事。
   *     它们照旧是下钻的**跟随者**（面包屑收窄照样作用于它们的查询），只是发不起阶梯。
   *     `chart_table` 同理（这一期不给它阶梯：图与表两块共用一条查询，锁一格要两块一起锁，
   *     那是另一件事的活）。 */
  divider: {
    type: 'divider',
    data: false,
    drill: false,
    want: { dims: 0, measures: 0 },
    shell: 'never',
    // 一放下去就是整页宽的一条线（横向分隔是绝大多数用法；竖向的自己在面板上切）
    size: { w: 12, h: 1 },
    keys: ['fill', 'border', 'divider'],
    faces: ALL_FACES,
  },
  heading: {
    type: 'heading',
    data: false,
    drill: false,
    want: { dims: 0, measures: 0 },
    shell: 'never',
    // 整页宽、两行高：标题条是「给下面那一段起个头」，占半格宽会看着像一张卡片
    size: { w: 12, h: 2 },
    keys: ['fill', 'border', 'heading'],
    faces: ALL_FACES,
  },
  spacer: {
    type: 'spacer',
    // **一个专属键都没有**：它的全部本事就是「把这几个格子占住」。所以 `keys` 里只有那两个
    // 通用壳开关（手写 JSON 的人可以给空白占位配底色——虽然那就不叫「空白」了）。
    // 这一条也说明「协议上每个可选键都得有人认领」那条 spec **不是**「每个类型都得有专属键」。
    data: false,
    drill: false,
    want: { dims: 0, measures: 0 },
    shell: 'never',
    // 3×1（144×48）：够把下面那一段推开一行，又不至于一放下去就占掉大半屏
    size: { w: 3, h: 1 },
    keys: ['fill', 'border'],
    faces: ALL_FACES,
  },
  progress: {
    type: 'progress',
    data: true,
    drill: false,
    // 一个维度（标签）+ 一个度量（读数）：进度是「一个数相对于一个满格值」
    want: { dims: 1, measures: 1 },
    shell: 'always',
    size: { w: 4, h: 4 },
    keys: ['fill', 'border', 'data', 'progress', 'format', 'numberFormats', 'head'],
    faces: ALL_FACES,
  },
  rank: {
    type: 'rank',
    data: true,
    drill: false,
    want: { dims: 1, measures: 1 },
    shell: 'always',
    // 比进度高一行：排行默认 8 行，一屏里看个大概
    size: { w: 4, h: 5 },
    keys: ['fill', 'border', 'data', 'rank', 'format', 'numberFormats', 'head'],
    faces: ALL_FACES,
  },
  metric_group: {
    type: 'metric_group',
    data: true,
    drill: false,
    // **三个度量、零个维度**：没有维度就是「整份数据各度量的合计」。与 `kpi` 同一个形状，
    // 只是它一格里摆三个（`want.measures` 是 `defaultQuery` 取几个的唯一依据，见那边）
    want: { dims: 0, measures: 3 },
    shell: 'always',
    // 整页宽、两行高：三个数并排
    size: { w: 12, h: 2 },
    keys: ['fill', 'border', 'data', 'metricGroup', 'format', 'numberFormats', 'head'],
    faces: ALL_FACES,
  },
  chart_table: {
    type: 'chart_table',
    data: true,
    drill: false,
    // 一个维度分组 + 两个度量：图那半要有系列，表那半要有列
    want: { dims: 1, measures: 2 },
    shell: 'always',
    // 半页宽、八行高：上面那张图与下面那五行表各有各的地方
    size: { w: 6, h: 8 },
    keys: ['fill', 'border', 'data', 'chart', 'chartTable', 'format', 'numberFormats', 'head'],
    faces: ALL_FACES,
  },
}

/** 全部组件类型，顺序即左栏磁贴顺序（= 上面那张表的书写顺序，`Object.keys` 保序）。 */
export const COMPONENT_TYPES = Object.keys(COMPONENT_KINDS) as ReportComponentType[]

/** 拿不到声明时的兜底。**只有一种来路**：未来的（或回滚后的）定义里出现了一个这一版不认识的
 *  `type`。那时各面的行为与今天一样——画一格空地 / 不进产物——所以这里给的是「不取数、
 *  不画壳、每个面全当画不出来」。**不抛错**：一份定义里有一个不认识的组件，不该让整份报表打不开。 */
const UNKNOWN_KIND: ComponentKind = {
  type: 'text',
  data: false,
  drill: false,
  want: { dims: 0, measures: 0 },
  shell: 'never',
  size: { w: 12, h: 2 },
  keys: ['fill', 'border', ],
  faces: { canvas: false, html: false, png: false },
}

/** 某类型的声明。不认识的 `type` 回 {@link UNKNOWN_KIND}（见那里的理由）。 */
export function kindOf(type: ReportComponentType | string): ComponentKind {
  return COMPONENT_KINDS[type as ReportComponentType] ?? UNKNOWN_KIND
}

/** 这一类型取不取数（新建卡片要不要带 `data.query`、右栏画不画取数那几栏）。 */
export function takesData(type: ReportComponentType | string): boolean {
  return kindOf(type).data
}

/** 这一类型认不认**卡片头**（`head`，大标题/小标题/对齐）——右栏那一节据此画。
 *  🔴 **判据取自 `keys` 那一张表**（一处真相）：加类型时不必再改面板。今天 `heading`/`divider`/
 *  `spacer`/`filter`/`panel` 五型不认（各自有更贴切的东西：标题条自己就是标题、窗口有标题栏…），
 *  见 `docs/REPORT-HEAD-PLAN.md` §2。 */
export function hasHead(type: ReportComponentType | string): boolean {
  return kindOf(type).keys.includes('head')
}

/** 这一类型能不能**发起**下钻阶梯（右栏画不画「下钻」那一栏）。 */
export function canDrillIn(type: ReportComponentType | string): boolean {
  return kindOf(type).drill
}

/** 这张卡片画不画那层卡片壳（白底 + 边框 + 内边距）。
 *
 *  筛选器格子回 false：它里面装的就是正文上方那条栏**同一份标记**，那一份自带一模一样的壳，
 *  外面再套一层就是双描边 + 多一圈内边距（见 `report-export` 的 `.cell.fcell`）。 */
export function hasCardShell(comp: ReportComponent): boolean {
  const shell = kindOf(comp.type).shell
  if (shell === 'always') return true
  if (shell === 'never') return false
  return comp.textStyle?.boxed === true
}

/** 新建这一类型时的默认尺寸（`addComponent` 拿它去 `freeSlot` 找空地）。 */
export function defaultComponentSize(type: ReportComponentType | string): { w: number; h: number } {
  return kindOf(type).size
}

/** 这一类型认的专属键。`id`/`type`/`layout` 是共有的，不在表里。 */
export function componentKeys(type: ReportComponentType | string): readonly string[] {
  return kindOf(type).keys
}

/** 这一类型在某个渲染面上画不画得出来。 */
export function rendersIn(type: ReportComponentType | string, face: ComponentFace): boolean {
  return kindOf(type).faces[face] === true
}

/** 穷尽守卫：把某个面的分派穷尽性变成**编译期**的事。
 *
 *  用法是在一个面分派的末尾写 `assertExhaustive(comp)`。TS 在那个位置已经知道 `comp.type`
 *  被逐个分支削到最后剩下的那一支——**削空了就是 `never`，少削一支就通不过**。于是
 *  「新增一个组件类型、而某个面忘了表态」当场编译不过，而不是等到有人导出才发现
 *  「屏幕上画得出来、导出里是空白」——本仓反复吃过这个形态的亏，这张登记表就是为了防它。
 *
 *  空函数体是刻意的：类型已经证明走不到这里，所以**不抛错**。运行时真出现一个这一版不认识的
 *  `type`（将来的定义、或回滚后的定义）时，各面的行为应当与今天一样（画空地 / 不进产物）
 *  ——一份定义里混进一个不认识的组件，不该让整份报表打不开（见 `UNKNOWN_KIND`）。 */
export function assertExhaustive(_comp: never): void {
  /* 走不到这里：类型系统已经证明参数是 never 了 */
}

/** 卡片那圈**壳**：底色与边框要不要画（`component.fill` / `component.border`，都只写 `false`
 *  那一侧——不写就是今天的样子，所以老定义逐字节不变）。
 *
 *  **三个画法共用这一份**：产物 HTML 的 `.cell` 类、设计器画布那张卡、PNG 的 canvas。
 *  各写一遍必然出现「画布上有框、导出里没有」——本仓最贵的那类不一致。
 *
 *  用户 2026-09-25：「卡片放进去边距无法统一，而且也要支持设置是否显示边框」——`.cell` 从前
 *  **无条件**画 1px 边框 + 一块底色，卡片放进窗口里就是**双重描边 + 两块底色**，作者没有任何
 *  办法把它弄干净。 */
export function cellChromeOf(comp: { fill?: boolean; border?: boolean } | undefined): { fill: boolean; border: boolean } {
  return { fill: comp?.fill !== false, border: comp?.border !== false }
}

/** 卡片样式那一档**解出来的样子**（`report.cardStyle`，整份一档）。
 *
 *  **不带任何「介质」的东西**：这里不说 CSS、不说 canvas——只说「底色画不画、描边多粗、用哪支
 *  颜色槽、圆角几像素、投影多重」。三个渲染面各自把它翻成自己那一套（行内样式 / 一条 CSS 规则 /
 *  `ctx.roundRect` + `ctx.shadowBlur`）。这是「同一件事只有一份判据」那条老规矩在这一档上的落法：
 *  各面自己写一遍四档的话，加第五档时必漏一个面。 */
export interface CardLook {
  /** 底色画不画（`theme.page.cardBg`） */
  fill: boolean
  /** 描边画不画 */
  border: boolean
  /** 描边粗细（px）。`border` 为假时无意义 */
  weight: number
  /** 描边用哪支颜色：`border` = 主题的卡片描边色（今天那条 1px），`accent` = 主题主色 */
  stroke: 'border' | 'accent'
  /** 圆角（px） */
  radius: number
  /** 投影那一层。`null` = 不画。
   *
   *  **alpha 由这里给、颜色由各面配**：深底产物上压一层 8% 的黑影等于没画，而浅底上压 50% 的
   *  会脏成一片。`theme.dark` 那个开关就是判据（三面都拿得到它）。 */
  shadow: { y: number; blur: number; alpha: number } | null
}

/** 四档各自解出来的值。**顺序即面板上那一排的次序**（`REPORT_CARD_STYLES`）。 */
const CARD_LOOKS: Record<ReportCardStyle, CardLook> = {
  // 扁平：**就是今天那张卡**（白底 + 1px 描边 + 8px 圆角，`CARD_RADIUS`）——所以缺省那一档
  // 逐字节不变，存量定义一份都不用改
  plain: { fill: true, border: true, weight: 1, stroke: 'border', radius: 8, shadow: null },
  // 描边：底色让掉，靠一圈**主题主色**的粗线站住。读数与正文因此直接压在页面上
  outline: { fill: false, border: true, weight: 2, stroke: 'accent', radius: 8, shadow: null },
  // 阴影：没有描边，靠一层投影把卡片从页面上托起来
  shadow: { fill: true, border: false, weight: 1, stroke: 'border', radius: 8, shadow: { y: 2, blur: 10, alpha: 0.1 } },
  // 圆角：也没有描边，把圆角拉到 16px——「圆角卡」这一档的全部意思
  round: { fill: true, border: false, weight: 1, stroke: 'border', radius: 16, shadow: null },
}

/** 面板上那一排的次序（**四档的书写序**，与 `CARD_LOOKS` 的键序同源）。 */
export const REPORT_CARD_STYLES = Object.keys(CARD_LOOKS) as ReportCardStyle[]

/** **整份报表**那一档解出来的样子——**不掺逐卡那两颗开关**。
 *
 *  与 `cardLookOf` 的分工：HTML 那一面把这一档写成**一条 CSS 规则**，逐卡那两颗开关由
 *  `.cell.nofill` / `.cell.noborder` 两条老规则自己管（类挂上就是不画）；所以那边的 CSS
 *  只得拿「档位本身」这一个值。画布与长图两面没有类可挂，走的是 `cardLookOf`（合成过的）。
 *  两条路都从 `CARD_LOOKS` 取，所以「四档长什么样」仍然只有那一处。 */
export function styleLookOf(style: ReportCardStyle | string | undefined): CardLook {
  return CARD_LOOKS[cardStyleOf(style)]
}

/** 卡片样式那一档取哪一个。认不出来的（将来的 / 回滚后的定义）回 `plain`——与
 *  `UNKNOWN_KIND` 同一条口径：一份定义里有个不认识的值，不该让整份报表打不开。 */
export function cardStyleOf(style: ReportCardStyle | string | undefined): ReportCardStyle {
  return (style && style in CARD_LOOKS ? style : 'plain') as ReportCardStyle
}

/** 卡片这一格**最终**长什么样：报表那一档 与 这张卡自己那两颗开关 合成一次。
 *
 *  合成规则（**顺序是有意的**）：先取档位那一套，再让逐卡的 `fill`/`border` **只关不开**。
 *  - 档位给的是「这一份的卡片长什么样」；
 *  - 逐卡那两个键**只能写 `false`**（协议如此），所以它们只可能把底色/描边关掉——
 *    手写 JSON 的人想在一份「阴影」报表里单独去掉某张卡的底色，这条路仍然留着。
 *
 *  ⚠️ **逐卡那两颗开关界面上没有**（2026-09-26 用户口径「所有组件都不用配置这个」，
 *  见 `ReportPropertyPanel` 里那段退役说明）——这一档是整份的，所以「改所有卡的长相」
 *  今天**只有一个入口**，就是报表设置里那一排。 */
export function cardLookOf(
  comp: { fill?: boolean; border?: boolean } | undefined,
  style: ReportCardStyle | string | undefined,
): CardLook {
  const look = CARD_LOOKS[cardStyleOf(style)]
  const chrome = cellChromeOf(comp)
  return {
    ...look,
    fill: look.fill && chrome.fill,
    border: look.border && chrome.border,
  }
}

