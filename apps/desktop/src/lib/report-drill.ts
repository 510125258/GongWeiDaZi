/** 报表下钻的**纯函数**：阶梯推导、三条重写规则、面包屑路径操作、日期链盖章。
 *  设计见 `docs/REPORT-DRILLDOWN-PLAN.md` §3（阶梯与三条规则）与
 *  `docs/REPORT-DRILL-MODES-PLAN.md` §2（**步骤表 `drill.steps[]` 是真源**，`levels` 是它的
 *  派生视图），定位对照 `lib/report-filters.ts`——
 *  **只做重写，不做解析**：这里不认识 SQL、不认识 cube，只把一份现成的 `DatasetQuerySpec`
 *  按「当前走到哪一层」改写成另一份。
 *
 *  **这套规则只许有这一处实现**。两条取数路径共用它，但拿到的形态不同：
 *  - cube 那条（产物 + 设计器预览）拿的是 `{depth, steps}`——`depth` 决定换不换维度、
 *    `steps` 是整条路径，由 `report-dataset.reduceComponent` 按**层名**落到 grain 列上收窄；
 *  - DuckDB 那条（编辑期的备路）拿的是 `drillRewrite` 改写后的整份 spec。
 *  各写一遍的话，「屏幕上是华东、导出的却是全国」这类错会藏在两份实现的分歧里，
 *  而且只在其中一面复现——这正是本仓反复吃过的那种静默失败。
 *
 *  `drillMatchDepth` 会被 `Function.prototype.toString()` 内联进产物 html（与
 *  `report-dataset.reduceComponent` 同款，见 `report-export.filterRuntimeJs`），所以它
 *  **不能引用模块里的任何名字**（含本模块的常量与 import）——一引用就只在产物里 ReferenceError。
 */
import { CHART_NEEDS } from './report-chart-types'
import { MAX_REPORT_FILTERS } from './report-filters'
import type {
  DatasetQuerySpec,
  DimensionKind,
  DrillHow,
  DrillStepAct,
  DrillStepSpec,
  MeasureItem,
  PlanDimension,
  ReportClickMode,
  ReportComponent,
  ReportDoc,
  ReportJump,
  ReportPage,
} from './office-client'

/** 一个格子的**原值**。刻意不收 `undefined`：没取到值就不该有这一步，
 *  让它悄悄变成「锁一个 undefined」比当场不响应更难查。 */
export type DrillValue = string | number | boolean | null

/** 一步下钻：在某个源的某个维度上锁死一个取值。 */
export interface DrillStep {
  /** 语义维度名，与 `ReportFilter.field` 同一套名字 */
  dimension: string
  /** 该维度格在**查询结果里的原值**，不是格式化后的文本。
   *
   *  这条不是洁癖：表格那个面手里只有 `TableRenderRow.cells`，而它是**画出来的成品文本**
   *  （`numberText` + 数字格式，见 `report-chart.ts` 的行模型）。拿 `'1,234.00'` 或空值占位符
   *  去比 cube 的字典下标，一个都命中不了——偏偏那种「点了没反应」看起来像没接上事件。 */
  value: DrillValue
}

/** 面包屑：**按源各一条路径**（键 = `dataSources[].id`）。
 *
 *  不按报表、也不按卡片：按报表会让多源报表里两个不相干的维度空间互相污染；按卡片则丢掉
 *  「我下钻到华东、整页都看华东」这个最核心的诉求。按源之后，面包屑作为过滤条件追加到该源的
 *  **每一张**卡片（KPI、表格、图表全跟随），而维度替换只落在阶梯匹配得上的卡片上——
 *  跨维度的卡片自动变成「华东范围内的产品类别」，这正是仪表盘下钻该有的样子。 */
export type DrillState = Record<string, DrillStep[]>

/** 阶梯最多几级。**不是礼仪性上限，是 cube 物化的行数预算**（§7.4）：
 *  grain 的行数是各列笛卡尔去重数，多一级约等于「上一层每个值下平均几个这一层值」倍。
 *  与 sidecar 的 `report_schema.MAX_DRILL_LEVELS` 同值，改一处必须改两处。 */
export const MAX_DRILL_LEVELS = 5

/** 哪些组件类型能有阶梯：**画面上有「可点的取值」的那三种**——表、图，以及对比卡
 *  （§22.10 G1：可点的是**行标签那一格**，它是维度取值，就是「点一根柱子」在表格上的对应物）。
 *  kpi 没有取值点（它是下钻的跟随者：不声明阶梯也照样吃面包屑），text 不取数，
 *  筛选器格子里那排控件是文档级 `filters` 的摆放位置。与 sidecar 的 `DRILL_TYPES` 同集，
 *  那边拒这些类型上的 `drill`（`BAD_DRILL`），这边据此决定右栏出不出那一节。
 *
 *  **名单一致只是第一半**：登记表那边还有 `COMPONENT_KINDS.*.drill`（同一个判据的声明面），
 *  产物那半（取值点盖在哪儿、点下去算不算数）见 `report-export.stampCompareRows`。 */
export const DRILL_TYPES: readonly ReportComponent['type'][] = ['table', 'chart', 'compare']

/** 逐级的**点法**（`drill.steps[].act`，2026-09-25 从卡片级下放到每一级）——三件「点了不往下钻」
 *  的事。与 sidecar 的 `STEP_ACTS` **同集同序**（跨语言用对拍代替单点实现，照 `DRILL_HOWS` 那条
 *  现成的判据），改一处必须改两处。
 *
 *  **`'drill'` 不在这里**：缺席就是它（与 `原位` 省略同一条口径），写上只是给每一级多一个字节。 */
export const STEP_ACTS: readonly DrillStepAct[] = ['narrow', 'select', 'jump']

/** 点一格这一下**到底干什么**：往下钻（缺省）/ 当筛选器 / 高亮 / 跳到某一页。
 *
 *  它是 `steps[].act` 那三档**加上**卡片级 `onClick` 的 `'drill'`——回落那半句要把两种来源拼成
 *  同一个答案，所以第四档得在这儿（`STEP_ACTS` 是**协议上能写的**那三个，这个是**读出来的**四个）。 */
export type ClickAct = ReportClickMode | 'jump'

/** **卡片级那一份**点法（`onClick` / `jump`，老定义里唯一的一份；都没有就是往下钻）。
 *  逐级点法落地之后它只剩两个用处：读侧那条回落的尾巴（`actAt`）与面板的**懒展开**
 *  （`report-design.adoptStepActs` 要摊的正是它）。**判据只有这一处**——两处各写一遍必然漂。
 *
 *  次序照的是点击分派从前的次序（`jump` 赢 `onClick`；手改的同时写着两者的定义按今天的行为走）。 */
export function legacyActOf(comp: ReportComponent | undefined): ClickAct {
  if (comp?.jump?.to) return 'jump'
  const m = comp?.onClick
  return m === 'narrow' || m === 'select' ? m : 'drill'
}

/** 第 `j` 级**点了会怎样**。**回落那半句是老定义的唯一活路**：2026-09-25 之前「点一格」是卡片级的
 *  （`comp.onClick`），已发布的产物里嵌的就是那时的定义，而面板从那天起不再写它——所以读侧永久按
 *  `steps[j]?.act ?? legacyActOf(comp)` 读。
 *
 *  没有阶梯的卡（老写法里「当筛选器不需要阶梯」那一类）`steps[0]` 不存在，落回的正是它自己那份
 *  `onClick`，**逐位等于今天的行为**；而一条老定义「`onClick: 'narrow'` + 一条链」= 每一级都收窄
 *  （`act` 全缺），也与今天逐位相同。 */
export function actAt(comp: ReportComponent, j: number): ClickAct {
  return normalizeDrill(comp)[j]?.act ?? legacyActOf(comp)
}

/** 第 `j` 级那一跳的目标（`actAt` 回 `'jump'` 时才有人读）。**逐级优先、卡片级兜底**——与 `actAt`
 *  同一条回落：老定义的 `jump` 在组件级，面板从 2026-09-25 起写的是逐级那一份。 */
export function jumpAt(comp: ReportComponent, j: number): ReportJump | undefined {
  return normalizeDrill(comp)[j]?.jump ?? comp.jump
}

/** 这张卡**有没有哪一级**配着这个点法。**只在产物期用**（两个建期判据：出不出「联动收窄条」那只
 *  空壳、出不出跳转那条）。与 `actAt` 同源——逐级那份与卡片级那份都算，否则一份把
 *  `act: 'narrow'` 配在某一级上的报表**连壳都不出**，而运行时的收窄照旧在跑（壳不在，读者压着的
 *  那条条件就没有地方显示、也没有地方清掉）。
 *
 *  `act` 传 `'drill'` 没有意义（缺省就是它，谁都不会去问「有没有哪一级在往下钻」）。 */
export function hasAct(comp: ReportComponent, act: DrillStepAct): boolean {
  if (normalizeDrill(comp).some((s) => s.act === act)) return true
  if (act === 'jump') return !!comp.jump?.to
  return comp.onClick === act
}

/** 五种展开方式（右栏那颗下拉就按这个顺序出）。与 sidecar 的 `DRILL_HOWS`
 *  **同集同序**，改一处必须改两处——那边是 `report_schema.py` 里那个元组，也是协议里 `how`
 *  的合法取值全集（写别的值会被 `BAD_DRILL_STEP` 拒掉）。
 *
 *  `弹窗`、`页面` 紧跟在 `抽屉` 之后（不在末尾）：三者是**同一件事的三种壳**，挨着排才看得出
 *  这一点。`结束` 排在最后：它不是一种展开方式，是**这条链到此为止**。
 *
 *  **`明细` 不在任何地方**（2026-09-23 用户拍板）：它既不是一种展开方式，也不是系统提供的一种
 *  内容。链尾那一格再点一下要开哪种壳，由链尾步自己的 `how` 说了算（`steps[].to` 缺席就是
 *  链尾步，见 `isTailStep`），而**容器里装什么完全由作者决定**——挑一份自己排的视图挂上去，
 *  想看行级明细就排一份明细视图。没挑视图的链尾步没有热区（`drillTailLive`）。 */
export const DRILL_HOWS: readonly DrillHow[] = ['原位', '抽屉', '弹窗', '页面', '结束']

/** 这一步**开不开容器**（三种壳都算：抽屉 / 弹窗 / 页面）。**只此一处**——面板（长不长视图那
 *  一格、给不给容器那几句说明）、烘焙（`boxStepsOf` 收不收这一步）、标题表（收不收这张卡）都调它。
 *  `结束` 与 `原位` 一样：不开容器。 */
export function drillIsBoxHow(how: DrillHow | undefined): boolean {
  return how === '抽屉' || how === '弹窗' || how === '页面'
}

/** 链尾步认哪些 `how`：三种壳 + `结束`。**`原位` 不在里面**——它在链尾等于什么都不做，那一步
 *  就不该存在（`stepOf` 遇到就整步丢掉）。`结束` 要在里面：末级选「结束」写出来的就是
 *  `{from: 末级, how: '结束'}`，丢掉它那颗选择在定义里就消失了。 */
const TAIL_HOWS: readonly DrillHow[] = ['抽屉', '弹窗', '页面', '结束']

/** 日期链的次序（§3.2）。**「周」不在链上**：它与月/日互相交叠，不是一条逐步细分的路径。 */
const DATE_CHAIN = ['year', 'quarter', 'month', 'day'] as const

/** 空路径/空阶梯共用同一个引用：调用方多半把它放进 React 依赖或 memo 里，
 *  每次返回一个新 `[]` 会让那些依赖每次都判「变了」。 */
const EMPTY_PATH: DrillStep[] = []
const NO_LEVELS: string[] = []
const NO_STEPS: DrillStepSpec[] = []

/** 某个源当前走到哪一层。**没下钻与下钻过零层是同一件事**，都回这个空数组。 */
export function drillPathOf(state: DrillState | undefined, sourceId: string | undefined): DrillStep[] {
  if (!state || !sourceId) return EMPTY_PATH
  return state[sourceId] ?? EMPTY_PATH
}

/** 一个**抽屉**步最多挂几张成员卡片（§11 第 3 条）。每张成员在运行时都要**各建一个图实例**，
 *  所以这条是延迟预算不是排版预算。与 sidecar 的 `MAX_DRAWER_MEMBERS` 同值。
 *
 *  **名字不改，`members` 那条路也不扩大**：它是这个键出现之前的老写法，`弹窗` 步压根不带成员
 *  （sidecar 的允许键表里没有它）。视图（`step.view`）那条路上这条预算同样不适用——视图是
 *  **一整页**，它的卡片数是页自己的事（从前写「`MAX_COMPONENTS` 兜底」，那条总上限 2026-09-26
 *  删了，视图页的卡片数从此没有任何上限）。 */
export const MAX_DRAWER_MEMBERS = 6

/** 归一化结果的缓存。**按 `comp.drill` 那个对象缓存**，不是按 comp：定义是不可变替换的
 *  （改下钻就是换一个新的 `drill` 对象），所以只要 `drill` 没换，结果就一定没变。
 *  两个理由值得缓存：`drillLevelsOf` 在渲染与产物烘制里被逐卡片调，每次现算就会每次返回
 *  **新数组**——放进 React 依赖或 `useMemo` 里会次次判「变了」；而老定义升级本身要建对象。 */
const ORIGIN_CACHE = new WeakMap<object, { steps: DrillStepSpec[]; levels: string[] }>()

function isName(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== ''
}

function namesOf(v: unknown): string[] {
  return Array.isArray(v) ? v.filter(isName) : []
}

/** 一步的读取归一：只留认得出来的字段。**不在这里做合法性判断**（链断没断、维度认不认得
 *  是 sidecar 的校验与面板的事）——读侧只负责「这个对象能不能当一步用」。
 *
 *  **`to` 缺席 = 链尾步**（§2.2，2026-09-23 起）：它说的是「读到最细那层之后再点一格会怎样」，
 *  所以认 `TAIL_HOWS` 那四个词（三种壳 + `结束`）**或者带 `act`**——`原位` 在链尾等于什么都不做，
 *  那一步就不该存在。认不出的（既没有 `to`、`how` 又不是链尾认的那几个、也没有 `act`）整步丢掉：
 *  读侧宁可少一步，也不要造一条 `from` 指向虚空、还带着 `原位` 的残步。
 *  **`act` 那一半是 2026-09-25 加的**（与 `report_schema._step_of` 逐条对齐）：末级选了「当筛选器 /
 *  高亮 / 跳到某一页」写出来的那一步正是「没有 `to`、也没有 `how`、只有一个 `act`」——漏了它，
 *  那一级会被**静默吃掉**，链短一级，而屏幕上只是「最后一级不见了」。
 *
 *  `view` / `how` / `act` 的**值**也不在这里判（那个页存不存在、是不是一张视图，是校验层的事）：
 *  读侧只认形状（非空字符串 / 那几个面值之一），与 `members` 那条同一个尺度；`jump` 只认对象。 */
function stepOf(raw: unknown): DrillStepSpec | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  if (!isName(o.from)) return undefined
  const how = DRILL_HOWS.includes(o.how as DrillHow) ? (o.how as DrillHow) : undefined
  const act = STEP_ACTS.includes(o.act as DrillStepAct) ? (o.act as DrillStepAct) : undefined
  const step: DrillStepSpec = { from: o.from }
  if (isName(o.to)) step.to = o.to
  else if ((!how || !TAIL_HOWS.includes(how)) && !act) return undefined
  if (how && how !== '原位') step.how = how
  if (act) step.act = act
  if (isName(o.view)) step.view = o.view
  if (o.jump && typeof o.jump === 'object') step.jump = o.jump as ReportJump
  const members = namesOf(o.members)
  if (members.length) step.members = members
  return step
}

/** 老定义（`{levels, into}`）→ 步骤表（§2.1 的升级规则）。**永远摊不出链尾步**：
 *  初稿那个组件级 `detail` 现在整个不认了（2026-09-23）——「明细」不再是一种系统提供的内容，
 *  老定义里写过它的，升级后就是一条普通的阶梯，末级只显示。 */
function stepsFromLevels(drill: Record<string, unknown>): DrillStepSpec[] {
  const levels = namesOf(drill.levels)
  if (!levels.length) return NO_STEPS
  // 组件级的 `into`：初稿把它放在整条阶梯上。
  const how: DrillHow | undefined = drill.into === '抽屉' ? '抽屉' : undefined
  const out: DrillStepSpec[] = []
  for (let i = 0; i + 1 < levels.length; i += 1) {
    const step: DrillStepSpec = { from: levels[i], to: levels[i + 1] }
    if (how) step.how = how
    out.push(step)
  }
  return out.length ? out : NO_STEPS
}

/** 这台卡片的**步骤表**（真源）。老定义在**读边界**升级（§2.1），所以调用方看不到两种形状。
 *
 *  **写侧一律只写 `steps`**：`levels` 只是派生视图（`drillLevelsOf`），任何地方都不许再存它。
 *  读侧对老形状的支持是**永久的**——已发布的产物里嵌的是当时的定义。 */
export function normalizeDrill(comp: ReportComponent): DrillStepSpec[] {
  const drill = comp.drill
  if (!drill || typeof drill !== 'object') return NO_STEPS
  return originOf(drill).steps
}

function originOf(drill: object): { steps: DrillStepSpec[]; levels: string[] } {
  const hit = ORIGIN_CACHE.get(drill)
  if (hit) return hit
  const d = drill as Record<string, unknown>
  // `steps` 在就算数（哪怕是空数组）：**真源优先**，有它就不再拿 `levels` 兜底——
  // 两种形状混着写时，谁说了算必须是确定的，否则「删掉 steps 之后老阶梯又回来了」。
  const raw = Array.isArray(d.steps) ? d.steps : undefined
  const steps = raw ? raw.map(stepOf).filter((s): s is DrillStepSpec => !!s) : stepsFromLevels(d)
  const levels = drillLevelsOfSteps(steps)
  const out = { steps: steps.length ? steps : NO_STEPS, levels: levels.length ? levels : NO_LEVELS }
  ORIGIN_CACHE.set(drill, out)
  return out
}

/** 这一步是不是**链尾步**：没有 `to` 的那一步，说的是「读到最细那层之后再点一格会怎样」
 *  ——容器（`抽屉` / `弹窗` / `页面`）里装的就是**它自己挑的那份视图**；`how` 是 `结束` 时
 *  它什么都不开（那一格点了不处理），与「没挑视图」在屏幕上长得一样。
 *
 *  它是这一步的**身份**，不是某个键的值：`to` 在不在，就是「这一步指向更细的一级」与
 *  「这一步就是最后一站」的区别。所以判定只许有这一处——面板、产物烘制、校验三边都读它。
 *
 *  **身份不等于能点**：链尾步还得挑一份视图才点得开（`drillTailLive`）。没挑就是死格子
 *  ——库房那边没有任何内容可展，点了不该装作有事发生。 */
export function isTailStep(step: DrillStepSpec | undefined): boolean {
  return !!step && !step.to
}

/** 链尾步**点得开吗**：它得有容器（`抽屉`/`弹窗`/`页面`，`stepOf` 已经保证）**并且挑了一份视图**。
 *  没挑视图的链尾步是合法的定义（存得下、读得出）但**没有热区**——用户 2026-09-23 的口径：
 *  「配置了视图就能打开，没配置点击不做处理」。 */
export function drillTailLive(step: DrillStepSpec | undefined): boolean {
  return isTailStep(step) && !!step?.view
}

/** 一条步骤表 → 它的阶梯（**链尾步不贡献一级**，§2.1）。`drillLevelsOf` 就是拿它算的，
 *  这里再单独开一个口是给**面板**用的：它手上常常只有一条步骤表（比如「取消勾选」时存下的
 *  那份缓冲），而重建阶梯要用同一段推导——两处各写一遍的话，链尾步算不算一级就会有两种答案。 */
export function drillLevelsOfSteps(steps: readonly DrillStepSpec[]): string[] {
  const levels: string[] = []
  if (!steps.length) return levels
  levels.push(steps[0].from)
  for (const s of steps) if (s.to) levels.push(s.to)
  return levels
}

/** 这台卡片的阶梯（**派生值**）。没声明就是空——空阶梯的卡片不下钻，只跟随面包屑（KPI 就是这一档）。 */
export function drillLevelsOf(comp: ReportComponent): string[] {
  const drill = comp.drill
  if (!drill || typeof drill !== 'object') return NO_LEVELS
  return originOf(drill).levels
}

/** 第 `j` 步的**展开方式**（缺省 `'原位'`）。定义层读它，产物读烘好的 `DRILL_HOWS[cid][j]`（§6.6）。 */
export function drillHowAt(comp: ReportComponent, j: number): DrillHow {
  return normalizeDrill(comp)[j]?.how ?? '原位'
}

/** 第 `j` 步整步（`how` / `view` / `members` 都在它上面）。 */
export function drillStepOf(comp: ReportComponent, j: number): DrillStepSpec | undefined {
  return normalizeDrill(comp)[j]
}

/** **面板第 `index` 级那一行配的是哪一步**：一行 = 一级，`steps[index]` 就是「点这一级的格子会怎样」。
 *
 *  **2026-09-25 把 09-23 那次「翻转」取消了**（用户原话：「配置卡片中下钻界面混乱，逻辑不清晰……
 *  使用起来门槛太高了」）。翻转当年要解决的事是真的——一行写着「第 3 级 销售渠道」+「抽屉」，
 *  读者会读成「钻到销售渠道用抽屉」，而旧面板那一行配的是 `steps[2]`（站在销售渠道再点一下），
 *  读数与行为差着一格（用户 09-23：「进到品牌继续下钻应该是直接弹窗，但当前还是原地下钻了」）。
 *  但翻转的代价是**面板比定义多绕一格**，而且绕出来的两处正是「逻辑不清」的来源：
 *  - 第 1 级那块**没有任何动作行**（`steps[-1]` 取不到），屏幕上是一块纯占位的空框；
 *  - 末级那块**同时挂两行长一样的控件**——「钻进动作」= `steps[n−2]`、「点击动作」= `steps[n−1]`，
 *    两行分属不同的级，读者只能靠那两个词去猜谁是谁。
 *  歧义现在由**行里的去向**消掉（动作行写着「点它的格子」，取值写着「换到下一级」，末级写着
 *  「不打开」），映射于是可以回到 1:1——面板、定义、运行时（`report-export` 里那句
 *  `howAt(comp, at.j)`，`at.j` 就是这一级的下标）三处**同一条读法**，谁也不比谁多绕一格。
 *
 *  回 `undefined` 只有一种情形：**这一级没有那一步**——末级没配链尾步时 `steps` 比 `levels` 短一位。
 *  它在屏幕上就是「不打开」那一档（面板按缺省画），不是「少了一行」。
 *
 *  **按下标取、不按 `from` 去找**：一份 `from` 对不上任何一级的定义（手改坏的）会让那一步在屏幕上
 *  消失，而它还在定义里、还存得进去——看不见的死配置比配错更难查。（09-23 那条口径没变。） */
export function drillStepAt(steps: readonly DrillStepSpec[], index: number): DrillStepSpec | undefined {
  return steps[index]
}

/** 这一步的容器**开成哪种壳**：`'box'`（抽屉）/ `'modal'`（弹窗）/ `'page'`（页面，铺满整个视口）。
 *
 *  **只有一处实现**，而且只有 `how` 一个来源：`弹窗` → 弹窗、`页面` → 页面，其余（`抽屉` / `原位` /
 *  `结束` / 缺失）→ 抽屉（后三者压根不开容器，那一档是兜底）。
 *  （链尾步不再是特例：它的 `how` 就是它自己选的容器，从前那个「明细步多带一个 `container`」
 *  的第二个来源随 `container` 一起删掉了。）
 *
 *  **在生成期烘进产物**（`boxStepsOf` 调它，结果落在 `BOX_STEPS[cid][j].kind` 上），
 *  所以它**不在** `filterRuntimeJs` 的内联名单里：运行时读的是烘好的那个词，
 *  与 `dimsFloor` / `drillHows` 同一条「纯定义的函数在生成期算完、产物只背结果」的路子。
 *  （它仍然只碰入参——烘的那一侧也要求它是个纯函数。） */
export function drillBoxKind(how: DrillHow | undefined): 'box' | 'modal' | 'page' {
  return how === '弹窗' ? 'modal' : how === '页面' ? 'page' : 'box'
}

/** 这份报表的**可见页**：去掉带 `drillView: true` 的视图页（`docs/REPORT-DRILL-VIEWS-PLAN.md` §8）。
 *
 *  视图是**只在容器里出现**的页，所以正文、页签、打印、PNG、PPTX、大屏分页这**九处枚举**全走它，
 *  一处不走就漏一个面（页签上多一枚点过去是空白、打印里多一页、第一页要是视图则首屏全空）。
 *
 *  **只认 `true`**（与 `report.lock.theme` 同款）：`drillView: false` 是校验会拒的错形状，
 *  这里按「不是视图」处理——被手改坏的定义宁可在正文里多显示一页（看得见、查得着），
 *  也不要整页凭空消失。`undefined`（老定义里的常态）当然是普通页，所以老产物逐字节不变。
 *
 *  **不过滤的地方**是数据与配置：`dimsFloorOf` / `drillHowsOf` / `boxStepsOf` / `drillTitlesOf` /
 *  sidecar 的物化 / `drillStampChains`（阶梯盖章）——视图里的卡片照样要有它们，否则容器里那几张
 *  既没有数也钻不动。设计器画布同理，那是视图的**编辑面**。
 *
 *  **会被内联进产物**也不怕：它只碰入参，一引用模块里的名字就只会在产物里 `ReferenceError`。 */
export function visiblePages(pages: readonly ReportPage[] | undefined): ReportPage[] {
  return (pages ?? []).filter((p) => p.drillView !== true)
}

/** 视图页**本体**：`visiblePages` 的**补集**，同一个判据 `drillView === true`（上面那段读侧口径
 *  一字不动地适用于这里）。两个函数合起来是 `pages` 的一个**划分**——每一页必落在且只落在一侧。
 *
 *  工具条那排页签按它分第二组（`docs/REPORT-PALETTE-PLAN.md` §2.24），两组各拖各的、互不越界。
 *  那一处要的是**页本体**（要渲染它的标题与选中态），所以不能拿 `reportViews` 顶替：
 *  那个口给的是 `{id, title, wide}`，`wide` 是给面板那句版式提示用的，与页签无关。
 *
 *  判据仍然只有一处：本函数是页那一级的口，`reportViews` 建在它上面（`viewUsers` 走的是
 *  「哪个视图被谁引用」那个方向，判据在 `steps[].view` 上，是另一件事）。 */
export function viewPages(pages: readonly ReportPage[] | undefined): ReportPage[] {
  return (pages ?? []).filter((p) => p.drillView === true)
}

/** 视图页在下拉/候选里要的那两个字段（`reportViews` 的产物）。`id` 是**存进 `step.view` 的那个值**，
 *  `title` 是念给作者看的那个词；`wide` 是给面板那句「4 列以上建议用弹窗」用的（抽屉只有一列宽，
 *  见视图方案 §14 风险 4）。 */
export interface ReportViewRef {
  id: string
  title: string
  /** 这一页里有没有**宽过 3 列**的卡片（12 栅格）。判据只写在这里，面板不自己算版式。 */
  wide: boolean
}

/** 这一份报表的**视图页**（`visiblePages` 的补集，同一个判据 `drillView === true`）。
 *
 *  面板那颗「在容器里展示哪份视图」的单选列的就是它（`docs/REPORT-DRILL-VIEWS-PLAN.md` §7.2）。
 *  与 `visiblePages` 分两个口而不是让调用方自己 `filter`：判据只有一处，`true` 之外的写法
 *  （`false` / 缺省）在这两边必须得到同一个答案，否则会出现「页签上没这一页、下拉里却有」。
 *
 *  **页那一级的口是 `viewPages`**（上面那个），这里只多算一个 `wide`——两个口同源，
 *  所以「页签上算视图、下拉里不算」这种分歧从一开始就不存在。 */
export function reportViews(pages: readonly ReportPage[] | undefined): ReportViewRef[] {
  return viewPages(pages).map((p) => ({
    id: p.id,
    title: p.title,
    wide: (p.components ?? []).some((c) => (c.layout?.w ?? 0) > 3),
  }))
}

/** 一张**引用了某份视图**的卡片：哪一页上的哪一个组件。 */
export interface ViewUser {
  pageId: string
  pageTitle: string
  comp: ReportComponent
}

/** 谁在用这份视图（`reportViews` 的**反向索引**）：把每一页每一张卡片的下钻步骤扫一遍，
 *  挑出 `steps[].view === viewId` 的。
 *
 *  「设置 › 视图管理」那一栏的两处读它：行上那句「被 N 张卡片在用」，以及删之前的确认话
 *  ——删一份视图会把引用它的那几步清空（见 `report-design.removePage`），作者得先知道会打断谁。
 *
 *  **一张卡片只算一次**：同一张卡片的两步不可能指向同一份视图（`steps[].from` 互不相同），
 *  所以「N 张卡片」就是 `length`，不需要再去重。真出现重复（手改坏的定义）也按卡片数算，
 *  那正是用户想知道的数。
 *
 *  与 `removePage` 清引用那一处读的是同一个字段；那边不 import 本模块的理由（模块回边）
 *  写在 `removePage` 的注释里。 */
export function viewUsers(pages: readonly ReportPage[] | undefined, viewId: string): ViewUser[] {
  const out: ViewUser[] = []
  for (const p of pages ?? []) {
    for (const c of p.components ?? []) {
      if ((c.drill?.steps ?? []).some((s) => s.view === viewId)) out.push({ pageId: p.id, pageTitle: p.title, comp: c })
    }
  }
  return out
}

/** 写侧：一条阶梯（维度名数组）→ 步骤表。**逐位保留 `prev` 里同名 `from` 那一步的配置**——
 *  面板改一次路径就抹掉作者的抽屉视图，是这次改动里最容易发生也最难发现的静默丢数据。
 *
 *  链尾步**不占一个 level**，它的身份就是「链尾那一步」（`isTailStep`）：末级一变（加一层 / 换掉 /
 *  删掉末尾）就把它**重指到新的末级**上，配置一并留着。两种看似省事的做法都不行——原样带上会造出
 *  一条 `from ≠ 上一步 to` 的断链；丢掉它则让「顺手加一层」把作者挑的那份视图一起吃掉，
 *  而那条链本身依旧合法（P3 走查实测：加一层曾把配好的链尾步整条吃掉）。 */
export function drillStepsForLevels(
  prev: readonly DrillStepSpec[] | undefined,
  levels: readonly string[],
): DrillStepSpec[] {
  const names = levels.filter(isName)
  if (!names.length) return NO_STEPS
  const byFrom = new Map<string, DrillStepSpec>()
  let tail: DrillStepSpec | undefined
  for (const s of prev ?? []) {
    if (isTailStep(s)) tail = s
    else if (!byFrom.has(s.from)) byFrom.set(s.from, s)
  }
  const out: DrillStepSpec[] = []
  /** **第 0 步**：它是「从轴往下钻」那一步。第 0 级是**轴**，只能被「换一个维度」改名、永远不会
   *  被插进新的一级（插进来的层都在尾巴上），所以这一步的身份是稳定的——按名字查不到就按**位置**
   *  认（`prev` 里第一个非链尾步）。
   *  **不这么兜的话**：作者在轴上换个列，那一步配的抽屉 / 弹窗 / 视图会**静默清空**（`byFrom` 里
   *  查的是旧名字，查不到就新造一个光杆步）。2026-09-26 之前只有「维度」那一节能触发它，那一轮
   *  把轴的下拉也放进了下钻面板，踩到的机会大了很多——顺手堵上。 */
  const prevHead = (prev ?? []).find((s) => !isTailStep(s))
  for (let i = 0; i + 1 < names.length; i += 1) {
    const old = byFrom.get(names[i]) ?? (i === 0 ? prevHead : undefined)
    // 旧那一步的 `to` 已经不对了（作者换了下一级），只留它的方式与步内配置；`to` 一律取新的。
    out.push(old ? { ...old, from: names[i], to: names[i + 1] } : { from: names[i], to: names[i + 1] })
  }
  if (tail) out.push({ ...tail, from: names[names.length - 1] })
  return out
}

/** **维度下限** `n`：画在轴上的那几维 = 「已经走到的层」。
 *
 *  六种二维图（heatmap/matrix/sankey/graph/chord/theme_river，`CHART_NEEDS.dims === 2`）是 2，
 *  其余 33 种图与表是 1。与 sidecar 的 `_drill_dims_floor` 同一条判据：那边拿它拦不合法的定义
 *  （`DRILL_LEVEL_MISMATCH`），这边拿它推导显示与可点性——两边必须同值，否则会出现
 *  「存得进去但画不出来」或反过来。 */
export function drillDimsFloor(comp: ReportComponent): number {
  if (comp.type !== 'chart') return 1
  const t = comp.chart?.type
  return (t ? CHART_NEEDS[t]?.dims : undefined) ?? 1
}

/** 匹配前缀长度 `j` = 最长满足 `P[i].dimension === L[i]` 的 `i`（§3.3 的三条规则全靠它）。
 *
 *  **内联进产物**：一 import 别的名字就只在产物里炸，所以它只碰入参。
 *  比的是名字不是下标：路径是按源共享的，两台卡片各自的阶梯未必一样长。 */
export function drillMatchDepth(levels: readonly string[], path: readonly DrillStep[]): number {
  let j = 0
  while (j < levels.length && j < path.length && path[j].dimension === levels[j]) j += 1
  return j
}

/** **路径开头连续几级是 `原位`**（§7 读法 A：跳转不回写源图）。
 *
 *  两种下钻动作对画布做的是两件事：`原位` 换维度（**画布跟着走**），容器（抽屉 / 弹窗 /
 *  页面）开一屏（**画布不动**）。只看总深度就分不开它们——「路径推进了就换维度」会让
 *  配了 `弹窗` 的那一步把画布也推走一格。
 *
 *  **为什么是「开头连续」而不是「数一数有几个」**：容器一开，后面那几步都在箱子背后，
 *  画布早就不动了；一个藏在容器后面的 `原位` 不该把画布拽过去。于是第一个非 `原位` 步
 *  就是画布停下的地方。
 *
 *  `hows` 缺项当 `原位`（与 `howAt` 同一条退化口径：老定义摊出来的链全是原位）。
 *  **省略 `hows` 的调用方**（存量那几处）走 `drillRewrite` 里那条 `k := j` 的短路，
 *  行为逐位等于从前。 */
export function drillInPlaceDepth(
  hows: readonly (DrillHow | undefined)[],
  path: readonly DrillStep[],
): number {
  let k = 0
  while (k < path.length && (hows[k] ?? '原位') === '原位') k += 1
  return k
}

/** 这台卡片**最深能钻到第几层**（= `L.length − n`）。≤0 = 一次都钻不了（没声明阶梯，
 *  或阶梯刚好只够把轴摆满）。
 *
 *  产物里烘的是**这个数**而不是 `n`：运行时要判的那句是 `j < L.length − n`，而 `n` 要
 *  `CHART_NEEDS` 那张表（内联不进去）。烘成上界之后，产物里只剩一句 `j < maxDepth`。 */
export function drillMaxDepth(comp: ReportComponent): number {
  return drillLevelsOf(comp).length - drillDimsFloor(comp)
}

/** 现在能不能点：`j < L.length − n`，**或者这一步是挑了视图的链尾步**（§3.4）。**到底就不给热区**——
 *  最后 `n` 层是「只显示」的，二维图要留两根轴同时在画上，一维图钻到最后一层就没有更深的层可去了。
 *  右半句是链尾步存在的理由：它不画在轴上，所以二维图上 `j` 永远到不了 `len − 1`，
 *  但「轴已经画满、再点一下开容器」是合法的（sidecar 那边同一条判据叫 `TAIL_UNREACHABLE`）。
 *
 *  **链尾步没挑视图时右半句不成立**（`drillTailLive`）：那时它没有内容可展，不画热区
 *  ——与「没声明阶梯」在屏幕上长得一样，作者在面板上会被那一句提示叫住。 */
export function drillCanDrill(comp: ReportComponent, path: readonly DrillStep[]): boolean {
  const j = drillMatchDepth(drillLevelsOf(comp), path)
  if (j < drillMaxDepth(comp)) return true
  return drillTailLive(normalizeDrill(comp)[j])
}

/** `query.dimensions` 里那些**字符串**形态的维度名。
 *
 *  对象形态（`{column, transform}`）在这里**算不出输出列名**——`订单日期月` 这个名字是语义层
 *  造的，要在 TS 侧重推就得把命名规则镜像一份，而这条链上已经有 cube/grain 两处在镜像了。
 *  代价仅限「对象维度 + 在那列上排序 + 钻过它」这一种组合：那时排序项会被留下，
 *  真拼不出来由 sidecar 的 `UNKNOWN_FIELD` 说话（它是闸，而这里只是重写）。 */
function dimNamesOf(dims: DatasetQuerySpec['dimensions']): string[] {
  return (dims ?? []).filter((d): d is string => typeof d === 'string')
}

/** **三条重写规则**（§3.3）。深度 0 时原样返回**同一个引用**——没下钻的卡片不该因为
 *  「这条源上有人下钻了」而在取数记账里换一个键。
 *
 *  1. `filters := query.filters ++ P.map(s => {field: s.dimension, op: '=', value: s.value})`
 *     ——追加在**后面**（AND）。**该源每张卡片都加**，与阶梯无关，所以 KPI 与跨维度卡片跟随。
 *  2. `dimensions := j === 0 ? query.dimensions : L.slice(min(j, len − 1))`——**只作用于阶梯匹配得上的
 *     卡片**。深度 0 不动（作者摆的视图优先）；`j ≥ 1` 时阶梯接管（此时被换掉的那几维连同它们的
 *     排序项一起失去意义）。KPI（没阶梯 → `j` 恒 0）因此只被过滤、维度一字不改。
 *     **`min` 那一半是「最细一级别被切空」**：阶梯走到底时 `L.slice(j)` 是空数组，卡片会连一个维度
 *     都不剩——轴上没有名字，只剩一行「合计」，读者读到的是「数据没了」而不是「我在华东这一格」。
 *     保住最细那一级就保住了「这是哪一格」。
 *  3. `sort` 去掉 field ∈ (原 dimensions − 新 dimensions) 的那些项——度量排序项不受影响
 *     （别名不随下钻变）。留着的话 sidecar 会因为「排序字段不在输出列里」直接报错。
 *  `limit` 不变（§7.4：下钻后更容易被它截断，这是**已知的能力边界**，由设计器那条黄字提示说）。
 *
 *  **`hows` 那一位是 §7 读法 A**（用户 2026-09-23 拍）：规则 2 里的深度取**路径开头连续的
 *  `原位` 步数** `k`，不取总深度 `j`。`原位` 是「同一张卡换维度」，容器是「开一屏」——
 *  通行做法是**跳转不回写源图**，所以容器那几步只留下 filters，画布一维都不换。
 *  `hows` 不传 = 全按 `原位` 算 ⇒ `k === j`，规则 2 逐位等于老写法（存量调用点一个字不用改）。 */
export function drillRewrite(
  query: DatasetQuerySpec,
  levels: readonly string[],
  path: readonly DrillStep[],
  hows?: readonly (DrillHow | undefined)[],
): DatasetQuerySpec {
  if (!path.length) return query
  const j = drillMatchDepth(levels, path)
  // 步骤值两边一律 String() 对齐（§7.2 那条字典下标口径）：cube 的字典键是字符串，
  // 而这一路要给 query_dsl 的是原值，让它自己去 CAST。
  const filters = [...(query.filters ?? []), ...path.map((s) => ({ field: s.dimension, op: '=', value: s.value }))]
  if (j === 0) return { ...query, filters }
  // `min(…, j)`：`原位` 步只可能出现在匹配上的前缀里，越出 `j` 的那几步接不了管
  // （老写法在 `j` 上切，两边在这里逐位对齐）。
  const k = Math.min(hows ? drillInPlaceDepth(hows, path) : j, j)
  // 一步 `原位` 都没有（整条链都是容器）→ **画布一个字都不改**，只把路径落成 filters。
  // 这就是「跳转不回写源图」：读者在容器里钻得再深，背后那张图还是他离开时的样子。
  if (k === 0) return { ...query, filters }
  // `min(k, len − 1)`：阶梯走到底（`k === len`）时保住**最细那一级**，不把维度切成空数组。
  // `k < len` 那一档逐位等于 `L.slice(k)`（`levels.length` 至少是 1——`k ≥ 1` 已经蕴含它）。
  const next = levels.slice(Math.min(k, levels.length - 1))
  const after = new Set(next)
  const dropped = new Set(dimNamesOf(query.dimensions).filter((d) => !after.has(d)))
  const sort = query.sort?.filter((s) => !dropped.has(s.field))
  // `sort` 空了就整个去掉这个键（不是留一个空数组）：与 `totalsSpecOf` 同一条口径，
  // 「没有排序」在这个 DSL 里就是没有这个键。
  return { ...query, dimensions: next, filters, sort: sort?.length ? sort : undefined }
}

/** 阶梯会占掉多少条 filters：每一步锁一个值 = 一条 `=` 条件，深度 0 时一条都不占。
 *  与 sidecar 的 `DRILL_FILTER_BUDGET`（`filters.length + levels.length - 1`）同一条算式——
 *  面板据此**提前**说话，而不是等用户钻到第 3 层才被保存驳回。 */
export function drillFilterCount(query: DatasetQuerySpec | undefined, levels: readonly string[]): number {
  return (query?.filters?.length ?? 0) + Math.max(0, levels.length - 1)
}

/** 日期链：`年 › 季 › 月 › 日` 里从**当前级**起的连续三级，能凑出几个算几个。
 *
 *  首维不是日期变换维度、或那一级不在链上（如「周」）时回 `undefined`——那时面板不出那颗一键按钮。
 *  同一 `column` 的那几级由语义层提供（`订单日期年`/`订单日期季`/…），这里只按 `transform` 排序去认，
 *  **不按名字后缀反推**（真实列名里带「月」的并不少见）。
 *
 *  **不默认钻到「日」**：那一级基数最高、最容易顶爆物化行数上限，加不加留给作者显式决定
 *  （所以只填三级，不是填满整条链）。 */
export function drillDateChain(
  kinds: Record<string, DimensionKind> | undefined,
  first: string | undefined,
): string[] | undefined {
  const all = kinds ?? {}
  const k = first ? all[first] : undefined
  const column = k?.column
  const at = DATE_CHAIN.indexOf((k?.transform ?? '') as (typeof DATE_CHAIN)[number])
  if (!column || at < 0) return undefined
  const out: string[] = []
  for (const unit of DATE_CHAIN.slice(at)) {
    const hit = Object.keys(all).find((n) => all[n]?.column === column && all[n]?.transform === unit)
    if (hit) out.push(hit)
    if (out.length === 3) break
  }
  return out.length ? out : undefined
}

/** 阶梯的前 `n` 项：图的由**轴**决定，表的由**作者**决定（2026-09-26 用户：「解耦」）。
 *
 *  作者在轴上换一根列（`地区` → `产品`）时，存着的 `levels[0]` 还写着 `地区`——那份定义就算错了
 *  （`DRILL_LEVEL_MISMATCH`）。与其等保存被驳回再让人去阶梯里手动跟着改一遍，这里把开头重盖成
 *  新轴的名字、只保留他真正策展过的那截尾巴。
 *
 *  **`headMode` 是 2026-09-26 那一轮加的**（用户：「为什么下钻第一级选择的维度要自动成为表格的
 *  第一列？不可以不动表格吗？」→ 解耦）：
 *  - `'axis'`（**图**，也是缺省）：图**只画一个维度**（二维图两个），那个维度就是轴、也就是阶梯的
 *     第 0 级——不画出来的维度没有格子可点，所以这里必须跟着轴走。
 *  - `'sticky'`（**表**）：表把每一维都画着，「下钻从哪一列开始」与「表怎么排」是两件事——
 *     所以保留作者挑的那一层，**只要它还在 `dims` 里**；那一列被删掉了就退回 `dims[0]`
 *     （不能让一份指向不存在维度的定义留在盘上）。
 *
 *  `floor` 由调用方给（`drillDimsFloor(comp)`）：改维度的当口手上只有**新** dims，comp 还是旧的。
 *  `dims` 比 `floor` 短时按实际维数收（把轴摆满的那几项才算「已经走到」，多出来的 floor 是空位）。 */
export function drillSyncPrefix(
  floor: number,
  dims: DatasetQuerySpec['dimensions'],
  levels: readonly string[],
  kinds: Record<string, DimensionKind> | undefined,
  headMode: 'axis' | 'sticky' = 'axis',
): string[] {
  const axis = (dims ?? []).slice(0, Math.max(0, floor))
  const n = Math.max(axis.length, 0)
  const axisNames = axis.map((d) => drillAxisName(d, kinds))
  // `sticky`：作者挑的那几层**还在维度里**就留着——比的是**整份 dims**（不是前 `floor` 项：
  // 表只要求「是某一维」，起点本来就可能排在后面）；不在了退回轴上同位置那一维。
  // **按轴比、不按字面**：日期轴在定义里是对象形态，而阶梯上写的是语义名（见 `drillAxisName`）。
  const allNames = (dims ?? []).map((d) => drillAxisName(d, kinds))
  const head =
    headMode === 'sticky'
      ? levels
          .slice(0, n)
          .map((lv, i) => (allNames.includes(lv) ? lv : (axisNames[i] ?? lv)))
      : axisNames
  const tail = levels.slice(n).filter((l) => typeof l === 'string')
  // 尾巴里与新轴重名的丢掉：那多半是被换下去的那根轴留下的残迹，留着就是同一层钻两次。
  const seen = new Set(head)
  return [...head, ...tail.filter((l) => !seen.has(l))]
}

/** 一根轴**在阶梯上该写成的名字**。
 *
 *  卡片上的维度有两种写法：字符串（`'地区'`、`'订单日期月'`）与对象
 *  （`{column:'订单日期', transform:'month'}`，界面上那句「按月」）。**对象形态不能直接上阶梯**：
 *  阶梯上的名字要能被 `query_dsl._resolve` 认成同一根轴——日期轴上锁值要走 `date_trunc`
 *  （`filter_term` 只对语义维度套 `_dim_sql`），而 `_dim_ref` 给对象维度的输出列名就是**物理列名**。
 *  写物理列名去锁一个「月」的取值，是一条**永不命中**的过滤条件：数字照样画出来、只是没被收窄，
 *  「点了没反应」看起来像没接上事件。
 *
 *  名字**查**语义层给的 `dimensionKinds`，不按「列名 + 月」拼：造名字的那一处是 Python 的
 *  `semantic._date_axes`，在 TS 里再拼一遍就是第二份权威（这条链上 cube/grain 已经各镜像了一份，
 *  不再添第三份）。查不到（那份清单没到，或语义层没为这列造轴）就退回列名——那正是「这列没有粒度
 *  可用」的样子，由 sidecar 的校验去说话。 */
export function drillAxisName(
  dim: string | PlanDimension,
  kinds: Record<string, DimensionKind> | undefined,
): string {
  if (typeof dim === 'string') return dim
  const unit = dim.transform
  if (!unit) return dim.column
  const all = kinds ?? {}
  return Object.keys(all).find((n) => all[n]?.column === dim.column && all[n]?.transform === unit) ?? dim.column
}

/** 落盘前把**日期链**盖成阶梯（§3.2）。已在定义里写了 `drill` 的卡片**一个字节都不动**——
 *  那是作者（或 AI）的策展，他想要的未必是这条链。
 *
 *  **为什么在 client 盖而不是让 sidecar 推导**：推导只有一份实现（`drillDateChain`，本模块），
 *  sidecar 的 `build_cube` 只管照它归一化出来的 `levels` 取数——于是不必再多一处跨语言镜像；
 *  存进定义里的永远是**显式阶梯**，表现面「这台能不能钻」于是只剩「`drill` 在不在」一件确定的
 *  事（产物里那句 `j < maxDepth` 就是这么烘出来的）；盖完的阶梯在设计器里是可删可改的实体，
 *  不是隐形行为。盖的每一步都是 `原位`（缺省），所以这份定义与盖章前**逐位同行为**。
 *
 *  只有一级的链**不盖**：那时 `drillMaxDepth` = 1 − 1 = 0，一次都钻不动，存下去只是给这份定义挂
 *  一个永远不动的键（面板也不出那一节）。
 *
 *  没有变化时返回**同一个引用**：调用方比一下就知道要不要重存。 */
export function drillStampChains(
  doc: ReportDoc,
  kindsBySource: Record<string, Record<string, DimensionKind> | undefined>,
): ReportDoc {
  let changed = false
  const pages = (doc.pages ?? []).map((page) => {
    let pageChanged = false
    const components = (page.components ?? []).map((comp) => {
      if (!DRILL_TYPES.includes(comp.type) || comp.drill) return comp
      const query = comp.data?.query
      const first = query?.dimensions?.[0]
      if (first === undefined) return comp
      // 与 `report-sources.sourceIdOfComponent` 同一条（缺省 = 第一份源）。就地写而不 import：
      // 那条路马上要反向 import 本模块（取数记账用 `drillRewrite`），import 过去就是一个环。
      const sid = comp.data?.source ?? doc.dataSources?.[0]?.id
      const kinds = sid ? kindsBySource[sid] : undefined
      const chain = drillDateChain(kinds, drillAxisName(first, kinds))
      if (!chain) return comp
      // 过滤条件预算（sidecar 的 `DRILL_FILTER_BUDGET`）：钻到最深一级时这条查询会带上
      // `filters.length + levels.length − 1` 条条件，超了 `reportSave` 直接驳回。**拦在这里**——
      // 盖章的结果要落盘，一份存不进去的定义比不盖章更糟：AI 那条路会一路失败到底，而看不出来
      // 是「盖的链太长」。盖子短于 2 级就整条不盖（那时一次都钻不动，存下去只是个死键）。
      const room = MAX_REPORT_FILTERS - (query?.filters?.length ?? 0) + 1
      const levels = chain.slice(0, Math.max(0, room))
      if (levels.length < 2) return comp
      pageChanged = true
      return { ...comp, drill: { steps: drillStepsForLevels(undefined, levels) } }
    })
    if (!pageChanged) return page
    changed = true
    return { ...page, components }
  })
  return changed ? { ...doc, pages } : doc
}

/** 压一步（点某一项）→ **新对象**。原地改的话 React 的依赖比较看不出变化，
 *  effect 里那一趟取数就不会重跑，屏幕上正是「点了没反应」。 */
export function drillPush(state: DrillState, sourceId: string, step: DrillStep): DrillState {
  return { ...state, [sourceId]: [...drillPathOf(state, sourceId), step] }
}

/** 成员块小标题要的两样外部文案/名字。**都由调用方注进来**：
 *  产物期（`report-export.snapshotHtml`）给 `types`（那两份 i18n 是 client 的，产物不发语言包），
 *  面板（P3 的组件清单）还能顺带给 `dimName`（它有语义层那份 `dimensionKinds`）。 */
export interface DrillTitleOpts {
  /** 类型名 → 已本地化的名字（`ai.report.design.palette.*` / `ai.report.design.chart.*`）。
   *  调色板怎么念它，这里就怎么念——「不新造一套命名」。缺省退回类型标识符本身。 */
  types?: Record<string, string>
  /** 对象形态的维度 → 语义名（「订单日期月」）。**产物期给不了这个**（那份 `dimensionKinds`
   *  活在设计器的 `fields` 里、不进产物），缺省退回物理列名——摘要因此比面板那份粗一点，
   *  但认人这件事（类型名 + 维度 → 指标）不受影响。 */
  dimName?: (dim: PlanDimension) => string
}

function titleDim(dim: string | PlanDimension, opts: DrillTitleOpts): string {
  if (typeof dim === 'string') return dim
  return (opts.dimName ? opts.dimName(dim) : '') || dim.column || ''
}

function titleMeasure(m: MeasureItem): string {
  if (typeof m === 'string') return m
  // 有别名就用别名——面板上那一行显示的就是它
  if (m.alias) return m.alias
  // 算式（`ratio` / `sub` / `add` / `mul` / `pct`）**没别名就念不出名字**：引擎那边叫 `col{下标}`
  // （`query_dsl._default_alias`），那不是给人念的，宁可不加这一段
  // ——与 `report-migrate.measureColumns` 是同一条口径。
  if ('ratio' in m || 'sub' in m || 'add' in m || 'mul' in m || 'pct' in m) return ''
  // `{ref}` 只该出现在**操作数**位置上（`office-client.MeasureExpression` 那条注释）；
  // 真有人写在条目位置，念它引的那个名字也就是了
  if ('ref' in m) return m.ref
  // 剩下的用物理列名：`agg` 不进去，「销售额」比「sum(销售额)」在抽屉里那块小标题的位置上更认得出人
  return m.column || ''
}

/** 一个组件的**成员块小标题**（§4）：类型名 + `维度 → 指标` 的短写。
 *
 *  `ReportComponent` **没有标题字段**（有 `title` 的是**页**），所以抽屉里那几块靠这两样认人——
 *  与面板的组件清单**同一份取法**（§7.1 末段），类型名直接取调色板那两份现成文案。
 *  两样都空（文本卡、筛选器格）就只出类型名；类型名也认不出（`types` 缺席且没有 `type`）
 *  回空串——运行时据此**不画小标题**，而不是画一个 `undefined`。 */
export function drillTitleOf(comp: ReportComponent, opts: DrillTitleOpts = {}): string {
  const kind = comp.type === 'chart' ? (comp.chart?.type ?? '') : comp.type
  const name = (kind && opts.types?.[kind]) || kind || ''
  const query = comp.data?.query
  const parts = [
    ...(query?.dimensions ?? []).map((d) => titleDim(d, opts)),
    ...(query?.measures ?? []).map(titleMeasure),
  ].filter((s) => s !== '')
  if (!parts.length) return name
  return name ? `${name} · ${parts.join(' → ')}` : parts.join(' → ')
}

/** 全报表里**真被 `members` 引用到的**那些组件的小标题，**外加每个开容器那一步的发起卡片自己**
 *  （容器头那句用它认人，§4）。键是组件 id。
 *
 *  **只收用得上的**：41 个类型名整张表塞进每一个产物是白背——而这份文案的用途只有两处
 *  （容器里每块的小标题、容器头）。成员 id 指向不存在的组件（定义被删过一页）时**跳过**：
 *  运行时那一块本来就没有卡片可渲染，标题留着只会变成一只空盒子。
 *
 *  **只收真开容器的那几步**（`drillIsBoxHow`：`抽屉`/`弹窗`/`页面`，**且不是链尾步**）：收谁就等于
 *  给谁多写一份文案，也就是**改变存量产物的输出**——而老定义逐字节不变是判据 9 的地基（老定义
 *  摊出来的每一步都是 `原位`，所以一个都不收）。链尾步之所以不收，是因为它的容器头**恒是它那份
 *  视图的标题**（视图页本来就在产物里，烘第二份就是多一处会漂的真源）：它的步内配置只有 `view`，
 *  所以 `shellHtml` 里那条「容器头 = 视图 `title`」直接命中，`TITLES` 用不上。 */
export function drillTitlesOf(report: ReportDoc | undefined, opts: DrillTitleOpts = {}): Record<string, string> {
  const byId = new Map<string, ReportComponent>()
  for (const page of report?.pages ?? []) {
    for (const comp of page.components ?? []) if (comp?.id) byId.set(comp.id, comp)
  }
  const out: Record<string, string> = {}
  const put = (id: string) => {
    if (id in out) return
    const comp = byId.get(id)
    if (comp) out[id] = drillTitleOf(comp, opts)
  }
  for (const page of report?.pages ?? []) {
    for (const comp of page.components ?? []) {
      for (const step of normalizeDrill(comp)) {
        // 链尾步的容器头不是这张表给的（见上），中间那些 `原位` / `结束` 步压根不开容器
        if (!step.to || !drillIsBoxHow(step.how)) continue
        put(comp.id)
        for (const id of step.members ?? []) put(id)
      }
    }
  }
  return out
}

/** 截断到前 `depth` 步：点面包屑上某一节（= 回到那一层）、以及「上一层」= `depth - 1`、
 *  「清除」= `0`，三个动作都是它。
 *
 *  截到 0 步 = **把这个源的键删掉**，与筛选器那套「删空即删键」同款：留一条空路径会让
 *  `drillPathOf` 与 `Object.keys(state)` 在那处各说各话（前者说没下钻、后者说有）。 */
export function drillTruncate(state: DrillState, sourceId: string, depth: number): DrillState {
  const path = drillPathOf(state, sourceId)
  const kept = path.slice(0, Math.max(0, depth))
  // 没变就原样返回（同一个引用）：拖拽/连点里这一步会重复发生，白标一次变化就是白查一遍数。
  if (kept.length === path.length) return state
  const next = { ...state }
  if (kept.length) next[sourceId] = kept
  else delete next[sourceId]
  return next
}
