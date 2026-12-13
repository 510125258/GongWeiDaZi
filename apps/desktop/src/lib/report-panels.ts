/** **窗口**的几何与判据（设计见 `docs/REPORT-CAPABILITY-GAPS-PLAN.md` §3）。
 *
 *  窗口与它取代的「分组容器」有两点根本差别，改动这里时先确认它们还成立：
 *  1. **矩形是作者定的**（`comp.layout`），不是成员包围盒。所以能先拉一个空框、能拉大拉小、
 *     能真的占住那块地（`report-layout` 把它算进占用集与页高）。
 *  2. **归属是显式的**（`comp.children`，D3 起；之前是现算的几何包含），不记 `members`。于是
 *     没有「成员数组与坐标打架」这种第二份要同步的真相——代价是删窗口得连子卡一起删（子卡留在
 *     原地会被判成「在窗口的位置上」，而那块地已经不占格了），所以删窗口有确认弹窗。
 *
 *  **⚠️ 第 2 条正在被 D3 换掉**（`docs/REPORT-D3-NESTED-LAYOUT-PLAN.md` §3.1，2026-09-25 起）：
 *  归属从**几何现算**改成**显式**（`comp.children`）。这不是推翻 W 轮，是它那条取舍的**到期**：
 *  W 轮子卡坐标保持**页绝对**，几何与语义同源，所以推导够用；D3 把子卡坐标改成**相对父**之后，
 *  「父是谁」决定了同一个 `layout.x` 的含义——几何能当交互判据，**不能当语义**（挪一下窗口，
 *  同一个 `x` 就有了两种解读）。所以：**关系进文档，几何退回去只当拖放时的判据**。
 *
 *  这条纪律在这一轮里**反而更硬**：几何仍然只算一处。五个渲染面（画布 / HTML / PNG / PDF /
 *  PPTX）都只读本模块，谁也不许自己再推一遍——D3 之后要算的东西从「一次线性换算」变成
 *  「沿父链递归」，各面自己推一遍的后果从「差一个像素」升级成「差一整层」。
 *
 *  读侧容错、写侧收口：这里对坏定义（id 空、layout 不是对象、层数超限）一律**跳过那个框**
 *  而不是抛错——渲染面宁可少画一个框，也不能因为一段坏 JSON 整页打不开。真正该报的错在写侧：
 *  设计器的 `normalizePanels` 收口，sidecar 的 `_validate_panel` 报。
 */
import { cellWidth, panelInnerWidth } from './report-chart'
import { geometryOfDoc, rowPitchOf, REPORT_G } from './artifact-geometry'
import { contains, panelHeaderRowsOf, panelInnerOf, ROW_PITCH } from './report-layout'
import type { ReportComponent, ReportDoc, ReportLayout, ReportPanel, ReportPage } from './office-client'

/** 一整页最多几个窗口。**这是「一页里能看清几个框」的排版预算，与组件总数无关**——从前这里
 *  还写着一句「组件总数另有 `MAX_COMPONENTS` 管」，那条整份文档的上限 2026-09-26 删了。 */
export const MAX_PANELS = 20
/** 窗口里套窗口最深几层（设计见 `docs/REPORT-D3-NESTED-LAYOUT-PLAN.md` §3.4）。
 *
 *  W 轮是 2（「框套框套框的视觉辨识度已经没了」）；D3 放到 **8**，但仍然**有上限**——不是
 *  「不设限」。理由不是观感，是**代价**：几何递归要在四个面各跑一遍，而**产物 runtime 是内联
 *  出去的源码**，PNG 那一面还是**同步**渲染的（卡住的是导出按钮）。一份手工改坏的定义（比如
 *  用脚本生成的深链）能把三个渲染面同时拖住。8 这个数取自「12 列减内边距还能分出 3 列」的极限
 *  ——12 层之后内容区宽度已经是 0 了。
 *
 *  与 sidecar 的 `MAX_PANEL_DEPTH` **同值**，改这里要一起改。 */
export const MAX_PANEL_DEPTH = 8
/** 内边距缺省值，与退役的 `GROUP_PAD_DEFAULT` 同值（观感延续）。**方向相反**：
 *  组框的 pad 是往外探的（压在栅格缝里），窗口的 pad 是往内收的（内容区让出那一圈）。 */
/** 内边距**缺省**（像素）。**2026-09-25 从 6 改成 12**（用户：「卡片放进去边距无法统一」）。
 *
 *  **为什么是 12**：全仓别处那一圈间隔都是 12——页边距（`IMAGE_W 1204 − 内容 1180`，两侧各 12）、
 *  卡片之间（`baseCss` 的 `.grid { gap: 12px }`，**框里那张嵌套栅格是同一个类**）、标题栏与内容区
 *  （`.pnl { gap: GAP_PX }`）。只有「框内那一圈」从前是 6，于是框里第一张卡离框边 6px、离旁边的卡
 *  12px，一眼就"挤"。6 在代码里没有任何出处。
 *
 *  **代价（用户拍过：老的定义可以删掉重做）**：没写过 `pad` 的老窗口会从 6 变 12。产物字节跟着变
 *  （`pad` 内联在 `.pnl-i` 上），但**判据 3′ 那四条基线不动**——那份 fixture 里一个窗口都没有。 */
export const PANEL_PAD_DEFAULT = 12
/** 面板上给的**三档**（不是连续刻度：作者不必猜数字，且不会飘到奇数上）。缺省那一档在表里。 */
export const PANEL_PAD_TIERS = [0, PANEL_PAD_DEFAULT, 24] as const
/** 内边距上限。再大就把内容区啃掉一大块了。（与 sidecar 的 `PANEL_PAD_MAX` 同值） */
export const PANEL_PAD_MAX = 24
/** 标题栏行数的取值范围。**整行**是刻意的：子卡的行坐标因此永远是整数 */
export const PANEL_HEADER_ROWS_DEFAULT = 1
export const PANEL_HEADER_ROWS_MAX = 3
/** 一个窗口的**标题栏上最多摆几条筛选器**（`panel.filters`，2026-09-25，方案 §8）。
 *
 *  **与「筛选器格子一行摆得下几个」同一个取舍**，不是新定的规矩：标题栏是一整行、控件不换行
 *  （`baseCss` 的 `.pnl-h > .fbar` 是 `nowrap`），而一条下拉最少 160px、日期区间 240px
 *  ——一个 6 列宽的窗口也就放得下两三条，再多就是**画出来但点不着**（右端被 `.pnl` 的
 *  `overflow: hidden` 裁掉）。
 *
 *  **两处拦**：面板上把「已在标题栏里的」之外那些选项置灰（作者当场看得见），
 *  sidecar 那条 `PANEL_FILTER_TOO_MANY` 拦手写 / AI 写进来的（与 `MAX_PANEL_HEADER_ROWS`
 *  同一套分工）。**与 sidecar 的 `MAX_PANEL_FILTERS` 同值**——有跨语言判据钉着
 *  （`report-design.spec.ts`）。 */
export const MAX_PANEL_FILTERS = 3
/** 标题那一枚的字号与行盒。行盒写死是为了「压在边线上」这件事算得准 */
export const PANEL_TITLE_PX = 11
export const PANEL_TITLE_LINE = 15
/** 框与标题那枚的圆角。**四个面共用这三个数**：HTML 面把它们插值进 CSS、PNG 面直接拿它们画、
 *  PPTX 面换算成英寸——一处改了四处跟着走。 */
export const PANEL_RADIUS_PX = 10
export const PANEL_TITLE_RADIUS_PX = 4
/** 标题那枚左右各留多少（快照里 `.pnl-t` 的 `padding: 0 6px`） */
export const PANEL_PADX = 6

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** 一个窗口组件的 `panel` 那一棵。**不信任文档**：形状不对就当没有（与读侧容错同一条口径）。 */
export function panelOf(comp: ReportComponent | undefined): ReportPanel | undefined {
  const p = comp?.panel
  return comp?.type === 'panel' && isObj(p) ? (p as ReportPanel) : undefined
}

/** 内边距：缺省 6，钳在 0..24。坏值在这里收口，免得三个像素面各写一次 `Math.min`。 */
export function panelPadOf(comp: ReportComponent | undefined): number {
  const raw = panelOf(comp)?.pad
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return PANEL_PAD_DEFAULT
  return Math.max(0, Math.min(PANEL_PAD_MAX, Math.round(raw)))
}

/** 有没有边框。同上。 */
export function panelBordered(comp: ReportComponent | undefined): boolean {
  return panelOf(comp)?.border !== false
}

/** 一个渲染面要的一个窗口框。 */
export interface PanelFrame {
  id: string
  /** 外框（栅格单位，= `comp.layout`）。**像素由各面自己换算**——HTML 面根本不换算
   *  （它用 CSS 栅格），所以这里不给像素，那会让 HTML 面被迫先算再除回去。 */
  outer: ReportLayout
  /** 内容区（栅格单位）：外框去掉标题栏那几行。归属判定与「装不装得下」都用它 */
  inner: ReportLayout
  /** 标题栏占几整行 */
  headerRows: number
  title: string
  /** 内边距（像素）。**绘制时往内收**，不参与归属判定（见 `report-layout.panelInnerOf`） */
  pad: number
  /** 有没有边框。**只写 `false` 那一侧**（缺省＝有）——由 `panel.border` 定，而面板上那颗
   *  「内边距」开关会一并写它（关内边距 ⇒ 同时关边框）。 */
  bordered: boolean
  /** 层数（1 = 只装卡片；窗口里套窗口 = 2）。**画框的人要拿它排标题**：两层时两个框的上边
   *  可能齐平，两枚标题就会叠在同一个位置上——按层数往右让开才分得开。 */
  depth: number
  /** 直接父窗口的 id（没有就是 null）。**链条**：`depth` 是这条链的长度，`parent` 是它的上一格。
   *
   *  **按几何算**（`panelOwnerOf`）：老定义里「框套框」是几何上套着，这份关系正是它那个世界的
   *  读法，`depth` 据此排画序与标题让位。⚠️ 它与**渲染树**那条链（`renderLayerOf`）在老定义上
   *  **可以不重合**：树只认声明的 `children`，老定义的框与卡全在页级。两件事各管各的——
   *  这一对是**画序/让位**，树是**归属**。今天没有调用方按它挂 DOM（D3.5 的 HTML 面用的是
   *  `renderLayerOf`）。 */
  parent: string | null
}

/** 这一页上的窗口组件（`type==='panel'` 且 layout 是对象）。按文档序。 */
export function panelsOfPage(doc: ReportDoc | undefined, pageId: string): ReportComponent[] {
  return panelsInPage((doc?.pages ?? []).find((p) => p?.id === pageId))
}

/** 一个窗口声明的**直接**子卡 id（`comp.children`，D3.1 起；之前这一步是几何推的）。
 *
 *  容错与 `panelOf` 同一条口径：不是数组（含缺省）、元素不是非空串、重复的都在这儿收掉——
 *  写侧的 `normalizePanels` 与 sidecar 的 `_validate_page_panel_children` 负责报错，
 *  读侧只管「能画就先画出来」。
 *
 *  **缺省与 `[]` 不是一回事**：缺省（没有这个键）= 这份定义是 D3 之前写的，归属按几何算；
 *  `[]` = 作者说了「里面没人」。这一个区别是 `panelOwnerOf` 的过渡闸（与 sidecar 那条闸同源）。 */
export function childrenOf(comp: ReportComponent | undefined): string[] {
  const raw = comp?.children
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const v of raw) {
    if (typeof v !== 'string' || !v || out.includes(v)) continue
    out.push(v)
  }
  return out
}

/** 这个窗口**声明过**这张卡是它的直接子卡吗。 */
export function ownsChild(c: ReportComponent | undefined, childId: string): boolean {
  return c?.type === 'panel' && !!childId && childrenOf(c).includes(childId)
}

/** 这一页上的窗口（与 `panelsOfPage` 同一条过滤，只是手上已经有一页了）。 */
function panelsInPage(page: ReportPage | undefined): ReportComponent[] {
  return (page?.components ?? []).filter(
    (c) => c?.type === 'panel' && typeof c.id === 'string' && !!c.id && isObj(c.layout),
  )
}

/** 一串候选里**最内层**的那个：被其余候选罩住最多的（层数最大的）。
 *
 *  这是「一个组件只有一个父」在几何上的读法（与 sidecar 的 `_panel_depth` 同一条式子）——
 *  候选之间必然是嵌套关系（部分重叠是禁止的），所以「被几个罩住」就是「在第几层」。
 *  并列时取文档序靠前的那个：坏定义下随便挑一个都行，但**必须挑得确定**（不然同一份文档
 *  在两个面上画出两个样子）。 */
function pickInnermost(cands: ReportComponent[]): ReportComponent | null {
  let best: ReportComponent | null = null
  let bestN = -1
  for (const c of cands) {
    const n = cands.reduce((acc, o) => (o !== c && isContainerOf(o, c.layout) ? acc + 1 : acc), 0)
    if (n > bestN) {
      best = c
      bestN = n
    }
  }
  return best
}

/** `next` 整个落在 `c` 这个窗口的内容区里吗。`c` 不是窗口就是 false。
 *
 *  **这是几何判据，D3 起退居第二**：归属的**权威**是 `children`（`ownsChild` / `panelOwnerOf`），
 *  这里只管两件事——①**没写 `children` 的老定义**（过渡期）按它算归属；②`report-layout` 那一侧
 *  判「这张卡算不算压在窗口上」（撞车）。
 *
 *  写法与 `panelFrames` 完全同源（都走 `panelInnerOf` + `contains`）——分开算的话
 *  「屏幕上进得去、导出时判成重叠」这类不一致迟早出现。
 *
 *  ⚠️ **它只在「坐标是页绝对的」那个世界里成立**。相对坐标的父链里，子卡坐标的单位是父的
 *  内容区（还往里收了一圈 `pad`），拿 `contains(inner, child.layout)` 去比会得出「没进框」
 *  ——所以 `panelOwnerOf` 是**先**问 `children`、**问不到才**回落到这里，不是两件事并列。 */
export function isContainerOf(c: ReportComponent, next: ReportLayout): boolean {
  return c?.type === 'panel' && isObj(c.layout) && contains(panelInnerOf(c), next)
}

/** 归属的**第 1 步**（显式）：有窗口在 `children` 里写了它 ⇒ 给最内层那个（正常定义下恰好一个）；
 *  没人声明就是 `null`——**这一步不做几何回落**。
 *
 *  `panelOwnerOf` 拿它当第 1 步，**渲染面（D3.4 那棵树）单独用它**。两处的差别是实打实的：
 *  `panelOwnerOf` 的第 2 步（几何）会把**老定义**里「几何上落在框里」的卡片也算成子卡，
 *  那是过渡期另一头那个世界的判据；拿它当渲染的树，老报表一打开就被整页重排
 *  （与「老定义渲染一像素不变」直接冲突）。树只认**写下来的**关系——一条 `children` 都没有的
 *  老定义于是全是页级，与从前逐条相同。 */
export function declaredOwnerOf(page: ReportPage | undefined, comp: ReportComponent | undefined): ReportComponent | null {
  if (!comp || !isObj(comp.layout)) return null
  return pickInnermost(panelsInPage(page).filter((p) => p.id !== comp.id && ownsChild(p, comp.id)))
}

/** 这一页**画得出来的**窗口 id 集——`renderLayerOf` 要的那个 `frameIds`。
 *
 *  与 `panelFrames(...)` 的 id 集**是同一个集合**（同一个 `panelsInPage` 过滤），只是不算几何：
 *  `panelFrames` 要为每个框解一遍 `panelDepth`，而调用方（`placementOf` 在拖动里是每帧每张卡
 *  都问一次）要的只是「哪些 id 算数」。 */
export function frameIdsOf(page: ReportPage | undefined): Set<string> {
  return new Set(panelsInPage(page).map((c) => c.id as string))
}

/** 一个组件在渲染树上的那条链 + 它自己那一层。**归属只在这一处算**（D3.4/D3.5/D3.6 五面共读）。
 *
 *  `chain` 是**从页到它自己**那一条（不含自己，从外到内）；`layer` 是它**直接**那个父的 id。
 *  两道保险都只对手改坏的文档起作用，正常定义下一条都走不到：
 *  ①从自己往上**任何一处**绕回来 ⇒ 这个组件退回页级（判据只有一句话：取到根为止处处无环才算数；
 *  链上有环时**整条链**那几个都退，不是只摘环上那两个——见 `report-panels.spec.ts` 那条用例）；
 *  ②声明者的框画不出来（id 不在这一页、layout 是坏的）⇒ 子卡也退回页级（与从前一样）。
 *  两条合起来的保证是「每个组件**恰好**有一个层」，渲染那棵树于是把它画满一次：既不重复、
 *  也不会谁都不画。 */
function chainOf(
  page: ReportPage | undefined,
  compId: string,
  frameIds: ReadonlySet<string>,
): { layer: string | null; chain: ReportComponent[] } {
  const byId = new Map((page?.components ?? []).map((c) => [c?.id, c]))
  const chain: ReportComponent[] = []
  const seen = new Set<string>([compId])
  let cur = declaredOwnerOf(page, byId.get(compId))
  while (cur) {
    if (!frameIds.has(cur.id) || seen.has(cur.id)) return { layer: null, chain: [] }
    seen.add(cur.id)
    chain.unshift(cur)
    cur = declaredOwnerOf(page, byId.get(cur.id))
  }
  return { layer: chain.length ? chain[chain.length - 1].id : null, chain }
}

/** 一个组件在**渲染树上实际画在哪一层**（D3.4）：声明的父（父在本页、画得出来、链上无环），
 *  否则页级 `null`。
 *
 *  `frameIds` 是这一页**画得出来的**窗口 id 集（`frameIdsOf(page)` / `panelFrames(...).map(f => f.id)`）。
 *
 *  **画布与 HTML 面读的是同一个它**（D3.5 起）：两边判得不一样，就会出现「设计器里画在框里、
 *  产物里画在页上」这种自相矛盾——而 D3 本来就是「五个面各推一遍几何」的后果从差一个像素
 *  升级成差一整层，树更得只判一处。 */
export function renderLayerOf(
  page: ReportPage | undefined,
  compId: string,
  frameIds: ReadonlySet<string>,
): string | null {
  return chainOf(page, compId, frameIds).layer
}

/** 一个组件在渲染树上**从页到自己**那一条链（不含自己，从外到内）。
 *
 *  D3.6 起 `placementOf` 读它：**摆放要跟着渲染那棵树走**，不能按几何回落挑父——老定义里
 *  「几何上落在框里」的卡片**画在页上**（树只认声明的 `children`），拿几何那条链去算摆放，
 *  它会跑到框里去（与「老定义渲染一像素不变」冲突）。 */
export function renderChainOf(
  page: ReportPage | undefined,
  compId: string,
  frameIds: ReadonlySet<string>,
): ReportComponent[] {
  return chainOf(page, compId, frameIds).chain
}

/** 罩住这个组件的**最内层**窗口（没有就 null）。**归属只在这一处判**（§3.0 那条纪律）。
 *
 *  两步，顺序不能换：
 *  1. **显式**：有窗口在 `children` 里写了它 ⇒ 那些就是候选（正常定义下恰好一个）；
 *  2. **几何**（回落）：没人写 ⇒ 按老规矩算「整个落在谁的内容区里」。
 *
 *  第 2 步是**过渡期**的（D3 之前的定义没有 `children`）。它必须留着：读侧容错那条口径要求
 *  「老定义渲染一像素不变」，而老定义里子卡坐标是页绝对的——几何正是它那个世界的判据。
 *  它不会退场：**D3.8 拍板走的是「懒迁移」**（`report-design.adoptPlan`）——整份文档的读入迁移
 *  **不做**，哪一层被第一次拖到才切哪一层（见 D3.8 落地块第 7 条）。老定义因此可以一直老着，
 *  第 2 步是它唯一的归属判据。 */
export function panelOwnerOf(page: ReportPage | undefined, comp: ReportComponent): ReportComponent | null {
  const declared = declaredOwnerOf(page, comp)
  if (declared) return declared
  return pickInnermost(panelsInPage(page).filter((p) => p.id !== comp.id && isContainerOf(p, comp.layout)))
}

/** 一个窗口的层数：装的是卡片就是 1 层，里面还套了一个窗口就是 2 层。
 *
 *  **按父链数**（`panelOwnerOf`）：自己往上数几层才到页。D3 之前是「自己的外框落在几个别的窗口
 *  的内容区里」——那是同一件事在**页绝对坐标**那个世界里的算法，`panelOwnerOf` 的第 2 步就是它，
 *  所以老定义给出来的数与以前逐个相同。
 *
 *  `seen` 挡坏定义（两个窗口互相写进对方的 `children`）把渲染面拖进死循环。它是**一条「路径」
 *  而不是「访问过的集合」**（进出成对，`delete` 那一句不能省）：两个窗口都罩着第三层时，它们
 *  互为**兄弟**而不是祖孙——算完第一个要把它从集合里摘掉，否则第二个再问它时会被当成
 *  「又绕回来了」直接给 1，于是**每一层都被少算**。这个错在层数上限是 2 的时候看不出来
 *  （唯一会走到的是 3 层，而那种摆法恰好凑对），D3 把上限抬到 8 之后现形：一条 9 层的链被判成
 *  3 层，写侧不拒、`panelFrames` 的画序也跟着乱。 */
export function panelDepth(page: ReportPage | undefined, comp: ReportComponent, seen: Set<string> = new Set()): number {
  if (seen.has(comp.id)) return 1
  seen.add(comp.id)
  const owner = panelOwnerOf(page, comp)
  const deep = owner ? panelDepth(page, owner, seen) + 1 : 1
  seen.delete(comp.id)
  return deep
}

/** 这个窗口底下的**全部组件**（含嵌套窗口、递归展开），按文档序。`pageId` 缺省 = 自己那一页。
 *
 *  「整块搬走」与「删窗口连子卡」搬的就是这一份。**注意它与 `childrenOf` 不是一回事**：
 *  `children` 是**直接**子卡（树的一条边），这一份是**子树**——删外层时孙辈也得跟着走。
 *
 *  两步与 `panelOwnerOf` 同源：写了 `children` 就沿它递归展开（一个卡只有一个父，所以不会重复
 *  访问，`seen` 只是挡手改坏的环）；没写就回落到几何（整个落在内容区里的，与 W 轮那份定义逐条
 *  相同）。嵌套窗口自己也在名单里——删外层时它得跟着走。 */
export function panelChildrenOf(doc: ReportDoc | undefined, panel: ReportComponent, pageId?: string): string[] {
  const page = (doc?.pages ?? []).find((p) => p?.id === (pageId ?? pageIdOfComponent(doc, panel.id)))
  const inner = isObj(panel.layout) ? panelInnerOf(panel) : null
  if (!page || !inner) return []
  const ids = new Set<string>()
  if (Array.isArray(panel.children)) {
    const walk = (p: ReportComponent) => {
      for (const id of childrenOf(p)) {
        if (id === panel.id || ids.has(id)) continue
        ids.add(id)
        const kid = (page.components ?? []).find((c) => c?.id === id)
        if (kid && kid.type === 'panel' && isObj(kid.layout)) walk(kid)
      }
    }
    walk(panel)
  } else {
    for (const c of page.components ?? []) {
      if (c.id !== panel.id && isObj(c.layout) && contains(inner, c.layout)) ids.add(c.id)
    }
  }
  return (page.components ?? []).filter((c) => ids.has(c.id)).map((c) => c.id)
}

/** 一个组件落在哪一页（窗口是组件，所以这件事不再需要递归推）。 */
export function pageIdOfComponent(doc: ReportDoc | undefined, id: string): string | undefined {
  for (const p of doc?.pages ?? []) {
    if ((p.components ?? []).some((c) => c?.id === id)) return p.id
  }
  return undefined
}

/** 罩住这个组件的**最内层**窗口（没有就 null）。设计器用它判「这张卡在哪个窗口里」。
 *  一步转发给 `panelOwnerOf`：归属只有那一处判据，这里只是把 doc/pageId 换成那一页。 */
export function containingPanelOf(doc: ReportDoc | undefined, pageId: string, compId: string): ReportComponent | null {
  const page = (doc?.pages ?? []).find((p) => p?.id === pageId)
  const self = (page?.components ?? []).find((c) => c.id === compId)
  if (!page || !self || !isObj(self.layout)) return null
  return panelOwnerOf(page, self)
}

/** 这一页上要画的框，**从外到内**（层数**升序**：`panelDepth` 从 1 起，1 就是最外面那一层）。
 *
 *  顺序就是画序：五个面一律「先画全部框、再画全部卡片」，框因此在卡片**下面**——不引入任何
 *  z 字段。**嵌套时外框先落笔**：外框那层底（`--head-bg`）是不透明的，后落笔的话会把内框的
 *  边线、连同内框里那张卡的底整个盖掉（两个框是包含关系，不是相邻关系）。所以这一处排的是
 *  升序——`depth` 越大越靠里，越靠里就越**晚**落笔。 */
export function panelFrames(doc: ReportDoc | undefined, pageId: string): PanelFrame[] {
  const page = (doc?.pages ?? []).find((p) => p?.id === pageId)
  const out: PanelFrame[] = []
  ;(page?.components ?? []).forEach((c) => {
    if (c?.type !== 'panel' || typeof c.id !== 'string' || !c.id || !isObj(c.layout)) return
    out.push({
      id: c.id,
      outer: c.layout,
      inner: panelInnerOf(c),
      headerRows: panelHeaderRowsOf(c),
      title: typeof panelOf(c)?.title === 'string' ? (panelOf(c)!.title as string) : '',
      pad: panelPadOf(c),
      bordered: panelBordered(c),
      depth: panelDepth(page, c),
      parent: panelOwnerOf(page, c)?.id ?? null,
    })
  })
  const order = new Map((page?.components ?? []).map((c, i) => [c?.id as string, i]))
  return out.sort((a, b) => a.depth - b.depth || (order.get(a.id) as number) - (order.get(b.id) as number))
}

/** 一层栅格在**页坐标**里的摆放：原点（像素）+ 列步进 + 行距。
 *
 *  `col` 是**这一层**的列步进（含 gap，= `cellWidth(1, 本层内容宽) + GAP_PX`）、`row` 是**这一层**
 *  的行距（含 gap）——两者一起把这一层的栅格单位换成像素（`rectPx` / `bandPx` / `framePx` 那一族）。
 *
 *  **两轴都分层了**（2026-09-25，窗口内布局那一轮）。从前只有 `col` 分层、`row` 恒等于页的
 *  `ROW_PITCH`，那条非对称让窗口里的子卡与页上的卡用同一根行刻度，于是
 *  「(窗口行数 − 标题栏行数 − 子卡行数) × 60 = 2 × pad」永远配不平——窗口内做不到四周等距。
 *  现在 `row' = row − 2 × pad ÷ 内容区行数`：子卡铺满内容区时四边正好都是 `pad`
 *  （`panelInnerRowPitch` 那条式子）。 */
export interface GridPlacement {
  x: number
  y: number
  col: number
  /** **这一层**的行距（含 gap）。页那一层就是 `ROW_PITCH`。 */
  row: number
  /** **这一族**的那道缝（`PageGeometry.gapPx`）。**不分层**——所有的层共用族里那一个数
   *  （见 `ReportCanvas` 的 `ReportGrid`：`gap` 恒是族的那一个）。放在这里而不是当参数一路传，
   *  是因为它跟着 `col`/`row` 走同一条路：`placementOf` 从族几何取一次，往下每一层照抄。
   *  缺省的 `REPORT_G.gapPx` 只伺候拿不到 doc 的零散调用点（见 `artifact-geometry` 那段）。 */
  gap: number
}

/** 一个窗口**内容区**的行距：它自己的行刻度（含 gap），由「父层行距 − 2 × pad ÷ 内容区行数」算出来。
 *
 *  **这条式子的来历**（记着它，别再退回去）：内容区的盒子高 = `内容区行数 × 父层行距 − GAP`，
 *  而子栅格要在这只盒子里排下**整整 `内容区行数` 行**、还要上下各留一圈 `pad`：
 *
 *  ```
 *  行数 × row' − GAP + 2 × pad = 行数 × 父层行距 − GAP
 *  ⇒ row' = 父层行距 − 2 × pad ÷ 行数
 *  ```
 *
 *  `pad = 0` 时 `row'` 与父层逐位相同（没有内边距就没有可吸收的余量，网格与外面完全一致）；
 *  `pad` 越大行距越紧——**内容随框缩放**是这一档的语义，不是副作用。
 *
 *  **行数夹在 ≥ 1**：`h <= headerRows` 的窗口是坏定义（写侧 `PANEL_TOO_SHALLOW` 拦、`normalizePanels`
 *  也收），但读侧不能让它变成除以 0。 */
export function panelInnerRowPitch(comp: ReportComponent, parentRow: number = ROW_PITCH): number {
  return innerRowPitch(comp.layout.h, panelHeaderRowsOf(comp), panelPadOf(comp), parentRow)
}

/** `panelInnerRowPitch` 的**数字版**：渲染面手上往往只有 `PanelFrame` 的三个数（`outer.h` /
 *  `headerRows` / `pad`），而它们是同一件事——两处各写一遍式子就会漂（列那一侧已经因为
 *  「谁去问它」被拆过一次，见 `placementOf` 那段注释）。 */
export function innerRowPitch(outerH: number, headerRows: number, pad: number, parentRow: number = ROW_PITCH): number {
  const rows = Math.max(1, outerH - headerRows)
  return parentRow - (2 * pad) / rows
}

/** 从某一层的摆放**往下进一层**（进 `p` 这个框的内容区）：原点加它的位置、标题栏与内边距，
 *  列步进与行距都换成它内容区算出来的那一套。§3.2 那两条式子就在这里兑现。
 *
 *  **纵轴也递归了**（2026-09-25，窗口内布局那一轮——**这一条改的是版面，不是重构**）：
 *  从前 `y` 只做加法（各级 `y × ROW_PITCH` 累加）、行距恒为页的 60，所以窗口内的子卡
 *  永远与页上的元件对齐、也永远配不平四周的边距。现在标题栏那几行按**本层**行距算、
 *  往下那一层的行距由 `panelInnerRowPitch` 给。
 *
 *  **标题栏那两笔 gap 照旧对消**：band 高 = `headerRows × row − GAP`，框里那道 flex gap 又是
 *  `GAP`，于是内容区上沿正好落在 `headerRows × row` 处——与列那一侧同一个写法。 */
function descendInto(p: ReportComponent, at: GridPlacement): GridPlacement {
  const box = rectPx(p.layout, at, at.col, at.row, at.gap)
  const pad = panelPadOf(p)
  return {
    x: box.x + pad,
    y: box.y + panelHeaderRowsOf(p) * at.row + pad,
    col: cellWidth(1, panelInnerWidth(box.w, pad)) + at.gap,
    row: panelInnerRowPitch(p, at.row),
    gap: at.gap,
  }
}

/** 一个组件的矩形**所在那一层**的摆放（D3.3）：从页沿**渲染树**那条链一路推下来，每一层各算一次。
 *
 *  返回的 `{x, y, col}` 直接喂给 `rectPx(comp.layout, { x: p.x, y: p.y }, p.col)` 就落对了位置
 *  ——**不是页的那一套**（页的 `col` 只有最外层才是对的）。这正是 §3.2 那句「12 这个数不变、
 *  变的是单位」在代码里的样子：式子（`columnWidthAt` / `panelInnerWidth`）在 D3.2 已经备好，
 *  这一处负责**谁去问它**。
 *
 *  `at` 是这一页内容区的左上角（像素），`contentWidth` 是页的内容宽——两个都由调用方给，
 *  因为这个函数要服务两个页面宽度不同的面（PNG 的定宽长图 / PPTX），而它们**不该各写一遍递归**。
 *  三个像素面里 HTML 面不用它（它走 CSS 栅格嵌套，见 `PanelFrame.parent`）。
 *
 *  **链走的是 `renderChainOf`（声明的 `children`），不是 `panelOwnerOf`**（D3.6 更正）：后者第 2 步
 *  是几何回落，而老定义里「几何上落在框里」的卡片**画在页上**（树只认声明的关系）——拿几何那条链
 *  去算摆放，老报表一导出就整页重排。今天一条 `children` 都没有的文档因此父链恒为空，
 *  返回值与调用方自己写的那套逐位相同：D3 之前那份「页一个坐标系」的渲染，就是这一条在兜着。
 *
 *  ⚠️ **窄窗口算得出负的列宽**：12 列至少要有 11 个 gap（132px）才排得开，而内容区还要再收一圈
 *  `pad`。三列的窗口在父宽 566px 的那一层里只有 132px，减掉内边距就排不下了——那时
 *  `columnWidthAt` 给的是负数。**这里不夹**：那是「这份定义本身排不下」，该拒它的是写侧
 *  （D3.4/D3.8 要拍板：拒还是降级）。夹在这儿只会把一份坏定义画成一个看着还行但不是它的东西。 */
export function placementOf(
  doc: ReportDoc | undefined,
  pageId: string,
  compId: string,
  at: { x: number; y: number },
  contentWidth?: number,
): GridPlacement {
  const g = geometryOfDoc(doc)
  const page = (doc?.pages ?? []).find((p) => p?.id === pageId)
  let out: GridPlacement = {
    x: at.x,
    y: at.y,
    col: cellWidth(1, contentWidth ?? g.contentW) + g.gapPx,
    row: rowPitchOf(g),
    gap: g.gapPx,
  }
  const comp = (page?.components ?? []).find((c) => c?.id === compId)
  if (!page || !comp || !isObj(comp.layout)) return out
  for (const p of renderChainOf(page, compId, frameIdsOf(page))) out = descendInto(p, out)
  return out
}

/** **某一层的摆放**：`panelId` = `null` 就是页那一层，否则是那只窗口的**内容区**那一层。
 *
 *  跨层那两下（Ctrl 把子卡拖出框 / 把页上的卡拖进框）要把落点在两个坐标系之间折来折去，
 *  折的那两头各要一份摆放 —— 这就是「目标那一头」那一份（源那一头由 `placementOf` 给，
 *  它按那一件**自己**的父链走）。
 *
 *  ⚠️ 页那一层**不借任何组件去问 `placementOf`**：页级件可能一件都没有（那只框就是唯一一件），
 *  直接按族几何拼一份。窗口那一层则由**它自己**的摆放往下进一层（`descendInto`，与画布面
 *  `PanelBox` 的 `padding` ＋ 嵌套栅格是同一处式子）。 */
export function layerPlacementOf(
  doc: ReportDoc | undefined,
  pageId: string,
  panelId: string | null,
  pageContentWidth: number,
): GridPlacement {
  const g = geometryOfDoc(doc)
  const base: GridPlacement = {
    x: 0,
    y: 0,
    col: cellWidth(1, pageContentWidth) + g.gapPx,
    row: rowPitchOf(g),
    gap: g.gapPx,
  }
  if (!panelId) return base
  const page = (doc?.pages ?? []).find((p) => p?.id === pageId)
  const panel = (page?.components ?? []).find((c) => c?.id === panelId)
  if (!panel || !isObj(panel.layout)) return base
  return descendInto(panel, placementOf(doc, pageId, panelId, { x: 0, y: 0 }, pageContentWidth))
}

/** 一个组件的矩形**所在那一层**的列步进（像素，含 gap）——D3.4 的拖动/缩放按它把指针位移换成格数。
 *
 *  **为什么必须分「层」**：`layout.x` 的单位是**自己那一层**的列（§3.2）——页级组件的列是页的内容宽
 *  算出来的，窗口里的子卡是**父的内容区**算出来的，两者相差一个 `(父外框宽 − 2 × pad) / 页宽`。
 *  拿页的列步进去除窗口里那张卡的位移，症状正是「在窗口里拖卡，卡跑得比鼠标快」。
 *
 *  **就是 `placementOf` 的 `col`**：那一层是哪一层、它的列步进是多少，是同一件事的两半——
 *  各写一遍就会出现「拖的时候按一层、画的时候按另一层」。`placementOf` 内部走的是渲染树那条链
 *  （`renderChainOf`），所以**老定义里几何上落在框内的卡片拿到的仍是页的列步进**（它画在页上）。
 *
 *  **不去读 DOM**：画布那一层用的是 CSS 栅格（`repeat(12, minmax(0,1fr))` + `gap`），它的列宽与
 *  `cellWidth(1, 内容宽)` **逐位相同**；解析着算既与 `placementOf` 同源，也不会在某一层还没挂上
 *  DOM 时量出 0。
 *
 *  `pageContentWidth` 是**页栅格**的内容宽（画布那边就是 `gridRef` 量出来的那个数）。 */
export function layerColPitchOf(
  doc: ReportDoc | undefined,
  pageId: string,
  compId: string,
  pageContentWidth: number,
): number {
  return placementOf(doc, pageId, compId, { x: 0, y: 0 }, pageContentWidth).col
}

/** 与 `layerColPitchOf` **同一件事的另一半**：一个组件**所在那一层**的行距（像素，含 gap）。
 *
 *  **为什么竖轴也要问一次**：拖动/缩放把指针位移换成格数，用的是**本层**的刻度（`moveRect` /
 *  `resizeRect` / `toLayerGrid` 那三处）。从前行距恒等于页的 60，写死也没错；窗口里的行距
 *  从 2026-09-25 起是 `父层行距 − 2 × pad ÷ 内容区行数`，写死就会「在窗口里上下拖，卡跑得比
 *  鼠标慢一点」——一格的误差很小，但拖十格就看得出来，而那种偏差没有任何判据拦得住。 */
export function layerRowPitchOf(
  doc: ReportDoc | undefined,
  pageId: string,
  compId: string,
  pageContentWidth: number,
): number {
  return placementOf(doc, pageId, compId, { x: 0, y: 0 }, pageContentWidth).row
}

/** 一个矩形换算成**像素盒**：三个像素面（PNG / PPTX）共用这一处式子。
 *
 *  `at` 是内容区左上角，`col` 是列步进（含 gap，= `cellWidth(1) + GAP_PX`），`row` 是**那一层的**
 *  行距（含 gap）——缺省是页的 `ROW_PITCH`，进窗口时由 `placementOf` 给（见 `GridPlacement.row`）。
 *  `- GAP_PX` 那一下是「栅格单位 → 像素」的老规矩：`w` 列宽 = `w * col - GAP`。
 *  与 CSS 面是同一个几何——两面差一个像素就是「设计器里摆好了、导出件里压着邻卡」，
 *  所以这个式子只此一份。 */
export function rectPx(
  r: ReportLayout,
  at: { x: number; y: number },
  col: number,
  row: number = ROW_PITCH,
  gap: number = REPORT_G.gapPx,
): { x: number; y: number; w: number; h: number } {
  return {
    x: at.x + r.x * col,
    y: at.y + r.y * row,
    w: r.w * col - gap,
    h: r.h * row - gap,
  }
}

/** 窗口**外框**的像素盒（= `rectPx(f.outer, …)`）。 */
export function framePx(
  f: PanelFrame,
  at: { x: number; y: number },
  col: number,
  row: number = ROW_PITCH,
  gap: number = REPORT_G.gapPx,
): { x: number; y: number; w: number; h: number } {
  return rectPx(f.outer, at, col, row, gap)
}

/** 栅格上连续 `rows` 整行的高度：`rows * row - GAP_PX`（缺省 `row` 是页的 `ROW_PITCH`，
 *  于是 `rows * 60 - 12` 那一条逐位不变）。
 *
 *  最后一个 gap 不算，因为它是「这一块与下一块之间」的缝，不属于这一块——`rectPx` 里那句
 *  `- GAP_PX` 就是同一个道理。**HTML 面也用它**：CSS 栅格里跨 `rows` 行的项，高度正是这个数
 *  （行高 + 缝），所以标题栏那一档在四个面上是同一根线。**窗口里的框要用本层的 `row`**
 *  （见 `panelInnerRowPitch`）——用页那份，框里的标题栏会比框本身的行刻度高一截。 */
export function bandPx(rows: number, row: number = ROW_PITCH, gap: number = REPORT_G.gapPx): number {
  return rows * row - gap
}

/** 窗口**标题栏**那条带的高度：**整 `rows` 行**（`rows × row`，**含它下面那道缝**）。
 *
 *  与 `bandPx` 差一个 `GAP`——那条是「一块占 n 行」的通用式子（卡片那类），最后那道缝
 *  **不算**在块里。标题栏这里要的恰恰是**到分隔线为止**的整行：分隔线画在带的**下沿**，而内容区
 *  正好从那儿起（`.pnl` 的 flex gap 因此是 **0**）。
 *
 *  **为什么非要这样**（2026-09-25，用户看真机时点的）：从前带高取 `bandPx`（少 12）、框里再留
 *  一道 12 的 flex 缝，于是内容区从「带的下沿 + 12」起 ⇒ 子卡距**分隔线**是 `GAP + pad = 24`，
 *  而左右下三边是 `pad = 12`——窗口里的上边距是别处的两倍。带高改成整行、缝归零之后，内容区
 *  上沿与分隔线重合，四条边齐。
 *  **子卡的位置一个像素都没动**：内容区还是从同一处起（`headerRows × row`）、同样高。 */
export function headerBandPx(rows: number, row: number = ROW_PITCH): number {
  return rows * row
}

/** 窗口**内容区**的像素盒：把外框那几行换成标题栏。像素面拿它摆子卡的裁剪区与标题栏。
 *  `pad` 只在画的时候往内收，所以这里不含它。 */
export function innerPx(
  f: PanelFrame,
  at: { x: number; y: number },
  col: number,
  row: number = ROW_PITCH,
  gap: number = REPORT_G.gapPx,
): { x: number; y: number; w: number; h: number } {
  return rectPx(f.inner, at, col, row, gap)
}

/** 一个**页坐标**的像素盒。`x/y` 是左上角，`w/h` 是尺寸——四个像素面（HTML / PNG / PDF / PPTX）
 *  与 `rectPx` 那一族说的都是它。 */
export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** 一个组件的矩形换算成**页坐标**的像素盒（`placementOf` + `rectPx`）。
 *
 *  **跨层比几何的唯一出口**：`layout` 的单位是它**自己那一层**（§3.2），拿两份不同单位的整数
 *  硬比，答案与坐标系有关。所以凡是要「拿某个落点去和页上别的组件比一比」的地方，先过这里
 *  换算回页——D3.8 的落点判据（`dropTargetsOf`）就是这么出来的。
 *
 *  `layout` 由调用方给而不是读文档里那一份：拖动的落点是**还没写进文档**的那个候选矩形，
 *  而它用的正是本层的单位，与文档里那一份同单位。 */
export function pageBoxOf(
  doc: ReportDoc | undefined,
  pageId: string,
  compId: string,
  layout: ReportLayout,
  pageContentWidth: number,
): Box {
  const at = placementOf(doc, pageId, compId, { x: 0, y: 0 }, pageContentWidth)
  return rectPx(layout, at, at.col, at.row)
}

/** 一个像素盒罩住另一个吗（边贴边算罩住）。像素版的 `contains`——跨层比较的另一半，
 *  与它同一个理由住在这里。 */
function boxContains(outer: Box, inner: Box): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h
}

/** 两个像素盒相交吗（边贴边不算）。像素版的 `overlaps`。 */
function boxOverlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** `doc` 的一份副本：`nexts` 里那几个组件换成**落点**的矩形，别的一律不动。
 *
 *  **落点判据为什么非要在这一份上做**（D3.8b 实测出来的洞）：声明的子卡是**相对父**的，父一挪，
 *  它们的页坐标跟着挪——可照文档里那份父矩形算，子卡的框全停在老地方。后果不是「画歪了」，是
 *  **父一动都动不了**：搬一个装了东西的窗口时，它自己的子卡（老位置）与新框（新位置）必然重叠、
 *  又互相不包含，逐条判下来正好落进「半进半出」⇒ 整次放下判无效。缩窗口同理（往小里缩，
 *  子卡的老框就露到新框外面去了）。
 *
 *  换成落点那一份之后，子卡跟着父走到**新**位置、仍旧在内容区里，判据看到的就是松手之后的版面
 *  ——「拖放时的判据」要问的本来就是这件事（另一条路是把搬运工的**后代窗口**从 `frames` 里剔掉，
 *  那只是把同一个事实换个地方说，而且剔掉之后「落进自己的子窗口」这种环也判不出来了）。 */
function withNexts(
  doc: ReportDoc | undefined,
  pageId: string,
  nexts: Readonly<Record<string, ReportLayout>>,
): ReportDoc | undefined {
  if (!doc) return undefined
  return {
    ...doc,
    pages: (doc.pages ?? []).map((p) =>
      p.id !== pageId
        ? p
        : {
            ...p,
            components: (p.components ?? []).map((c) => {
              const next = nexts[c.id]
              return next && isObj(next) ? { ...c, layout: next } : c
            }),
          },
    ),
  }
}

/** 一次落下：每个搬运工的落点换算回**页坐标**之后，落进了哪个窗口的内容区。
 *
 *  返回值里每个 id 对应**它落进去的那个窗口**，`null` = 落在页上（没有窗口要它）。
 *  只要有一个搬运工**半进半出**就整体返回 `null`——「归属要么整个进内容区、要么不进去」
 *  （§3.2），没有第三种，那一次放下无效（红框 + 松手弹回）。
 *
 *  **为什么这条判据必须在页坐标上做**（D3.8）：搬运工可能来自任意一层，它的 `layout` 与页上
 *  窗口的 `layout` 不在一个坐标系里。上一版用的是 `report-layout.blocksPanel`——那条在**同一层**
 *  之内成立，于是「把子卡拖到父窗口外面」这件事（跨层）在拖动这一侧一声不吭，一直要到存盘
 *  才被 sidecar 的 `PANEL_PARTIAL_OVERLAP` 拒掉。这一条是它在整页上的样子，**同时**也是
 *  「落进哪个窗口」的判据——两件事本来就是同一份几何（`contains` + `isPanelHolding`），
 *  分成两处算迟早给出互相矛盾的答案（一处放行、另一处报错）。
 *
 *  `nexts` 里的矩形是**搬运工各自那一层**的单位（与 `moveRect` / `resizeRect` 一致）；
 *  换算走 `pageBoxOf`，链上每一层的列宽都算对了。
 *
 *  **搬运工自己是个窗口时的豁免**（与 `canPlace` 里那条对称）：它罩着的那些框正是它装的东西，
 *  不是「半进半出」——搬窗口时子框跟着走，那一片重叠是应该的。判据是「子框的**外框**整个落在
 *  搬运工的**内容区**里」。 */
export function dropTargetsOf(
  doc: ReportDoc | undefined,
  pageId: string,
  nexts: Readonly<Record<string, ReportLayout>>,
  pageContentWidth: number,
): Record<string, string | null> | null {
  const landed = withNexts(doc, pageId, nexts)
  const page = (landed?.pages ?? []).find((p) => p?.id === pageId)
  if (!page) return null
  const comps = page.components ?? []
  const frames = panelsInPage(page).map((p) => {
    const id = p.id as string
    return {
      id,
      outer: pageBoxOf(landed, pageId, id, p.layout, pageContentWidth),
      inner: pageBoxOf(landed, pageId, id, panelInnerOf(p), pageContentWidth),
    }
  })
  const out: Record<string, string | null> = {}
  for (const [id, next] of Object.entries(nexts)) {
    const self = comps.find((c) => c?.id === id)
    if (!self || !isObj(next)) continue
    const box = pageBoxOf(landed, pageId, id, next, pageContentWidth)
    const mine = self.type === 'panel'
      ? pageBoxOf(landed, pageId, id, panelInnerOf({ layout: next, panel: self.panel }), pageContentWidth)
      : null
    let target: string | null = null
    let best = Infinity
    for (const f of frames) {
      if (f.id === id) continue          // 自己不是自己的容器
      const held = boxContains(f.inner, box)
      if (!held && !(mine !== null && boxContains(mine, f.outer)) && boxOverlaps(f.inner, box)) return null
      // 嵌套时都罩得住，取**最内层**那个（面积最小）——与 `pickInnermost` 挑父同一条理由
      const area = f.inner.w * f.inner.h
      if (held && area < best) {
        best = area
        target = f.id
      }
    }
    out[id] = target
  }
  return out
}


