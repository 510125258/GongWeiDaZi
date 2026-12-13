/** 报表布局的栅格规则（12 列 × 48px 行高 + 12px gap，见 report-chart.ts）。
 *
 *  权威在 sidecar 的 `report_schema._validate_layout`：那边只管**越界**（1≤w≤12、x+w≤12、
 *  1≤h≤20、**y 只要不为负**——纵向与组件总数都没有上限，2026-09-26），**不检查重叠**——两张卡片
 *  叠在一起它不报错，但没人想看那个。
 *  所以重叠由这里的 `canPlace` 挡（加组件找空地走 `freeSlot`），而**拖拽时是让邻居让开**
 *  （`repelLayout`）——那种场合下「放不下」不是用户的错，是版式该挪一挪。边界这里也照着再算
 *  一遍（同一份规则在前端复述，是为了拖拽时能当场判，而不是等 reportSave 回来才知道放不下）。
 *
 *  编辑器只负责把指针的像素位移送进来，**吸附与判定全在这一层**——规则能单测，
 *  不用去 DOM 里验（DOM 里验拖拽要造可信输入，代价大得多）。
 *
 *  **撞车只在**同一层**之内算（D3.8）**：窗口里的子卡坐标是**相对父**的（§3.2），拿它去和页级
 *  卡片的 `layout` 比，两个数根本不在一个坐标系里——比出来的「撞」与「不撞」都是噪声。所以
 *  `canPlace` / `repelLayout*` 都收一个 `peers`（**同层成员**，含搬运工自己），
 *  只在这一层里找撞的人。缺省 `undefined` = 整页，也就是「这份定义里一张子卡都没有」那条老路
 *  ——老定义的每个组件都画在页上，整页就是它那一层，于是**逐位不变**。
 *
 *  唯一的例外是**「卡压到窗口」**（半进半出 ＝ 这次放下无效）：它要问的是**页上每一个**窗口
 *  ——包括搬运工的**父**，那在别的层里——所以本层这个 `peers` 圈不住它。判据搬去了
 *  `report-panels.dropTargetsOf`（把落点换算回**页坐标**再问），连「落进了哪个窗口」一起给出来。
 *
 *  **为什么 `peers` 由调用方给、不在这里自己算**：层是哪一层要问渲染树（`report-panels` 的
 *  `renderLayerOf`），而 `report-panels` → `report-layout` 本来就是这个 import 方向，反过来会
 *  成环。所以分工是：**归属只有 `report-panels` 判一处**，本模块拿到 id 集之后只管几何。
 *
 *  **第 1 期的几何参数化到哪儿为止**（`docs/DOC-DECK-CANVAS-PLAN.md` §5）：`ROW_PITCH` 已是
 *  `REPORT_G` 推出来的转发壳；下面 `inBounds` / `canPlace` / `freeSlot` / `repelLayout` /
 *  `resizeRect` / `colPitchOf` / `nearestFree` 这几支**仍然读报表的 `GRID_COLS` / `ROW_PITCH`**
 *  ——它们的调用方全在设计器那侧（`ReportDesigner.tsx` / `report-design.ts` /
 *  `report-component-types.ts`），而设计器今天只编辑报表。这一批**跟第 2 期的 A4 几何一起过**
 *  （那一期才有第一个非报表消费者、也才有真机走查能看出差别）；现在动它只是把缺省参数换个写法，
 *  没有任何判据能分辨对错。渲染链那几支（`report-panels` / `report-export` 走的那些）已经过完。
 */
import { GRID_COLS, GAP_PX } from './report-chart'
import { REPORT_G, rowPitchOf } from './artifact-geometry'
import type { ReportComponent, ReportLayout, ReportPage } from './office-client'

/** 纵向一格的步进：行高 + 行间 gap（行距是常量，列距要按容器实测）。
 *
 *  **这是报表那一族的行距**（第 1 期起由 `REPORT_G` 推得，不再是手写的 `ROW_PX + GAP_PX`）。
 *  非报表的调用点**不要**读它：族几何在 `artifact-geometry` 的表里，渲染链上各处都从 doc 推
 *  （`geometryOfDoc`）；本模块下面那些函数收的 `rowPitch` / `colPitch` 参数才是它们的入口。
 *  这一枚留着是因为设计器那几个零散调用点今天仍然只编辑报表（第 2 期跟 A4 几何一起过一遍）。 */
export const ROW_PITCH = rowPitchOf(REPORT_G)

/** 同一层的成员 id（含搬运工自己）。`undefined` = 整页——「这份定义里没有子卡」那条老路。
 *  见文件头：层的归属由 `report-panels` 判，本模块只按这个集合圈定「跟谁比」。 */
export type LayerPeers = ReadonlySet<string> | undefined

/** 参与落位判断的**一格**：只要求这四样。报表的 `ReportComponent` 与文档的 `DocComponent` 都
 *  满足它（第 2 期；那份定义里根本没有 `panel`，所以那一格是可省的）。
 *
 *  写成结构类型、而不是把 `DocComponent` 并进来：并进来就等于让这个模块知道「文档有哪几种
 *  组件」，而那正是 `docs/DOC-DECK-CANVAS-PLAN.md` §1 判据要拆掉的东西。这一层共用的是
 *  **几何**（列宽、行距、越界、撞车），与「这一格画的是什么」无关。 */
export interface PlacedComp {
  id: string
  layout: ReportLayout
  /** 只有 `'panel'` 这一个取值有意义（窗口的内边距与罩住关系要用它）。文档没有这个概念，
   *  于是那一支恒不成立——**逐位不变**。 */
  type?: string
  panel?: { headerRows?: number }
}

/** 参与落位判断的**一页**：只有这一样。理由同上。 */
export interface PlacedPage {
  components?: readonly PlacedComp[]
}

/** 这一层里的组件。`peers` 给了就只留它点名的那几个（`page` 仍是整页——自己、面板都得找得到）。
 *
 *  泛型是**必要的**：`canPlace` 收的是最小结构（`PlacedComp`），而 `repelLayoutMany` 那几支手上
 *  仍是报表的 `ReportComponent`（它们要读 `panel` 之外的东西）。让这一个函数原样传回调用方的
 *  元素类型，比在每一处调用点各贴一次 `as` 干净。 */
function inLayer<T extends PlacedComp>(page: { components?: readonly T[] }, peers: LayerPeers): readonly T[] {
  const comps = page.components ?? []
  return peers ? comps.filter((c) => peers.has(c.id)) : comps
}

/** 与 report_schema.MAX_LAYOUT_H 一字不差（横向那两条同理）。
 *
 *  **导出**（D3.8）：`report-design` 的落位换算要把一个像素盒折回本层的整数格，这一个数就是那道
 *  折返的上限——不然「折回来正好 21 行」这种候选会绕过 `inBounds` 之外的所有人。上限就此一处。
 *
 *  **纵向只有「不许为负」那一条，没有上限**（2026-09-26 用户拍板「画布不要限制高度」）：页有多高
 *  由内容决定。这里从前还有一个 `MAX_LAYOUT_BOTTOM = 60`，连同 `nearestFree` / `resizeRect` /
 *  `report-design` 各自抄的那几份一起删了（理由见 `report_schema.py` 那段）。
 *
 *  `maxRows` 是**这一族的纵向上限**，缺省就是报表那个 20。文档/演示的纸是一整页，行数上限跟着
 *  纸型走（`doc_schema.MAX_LAYOUT_H`），所以那一侧显式传自己的数——**列数与撞车判据两族共用**，
 *  不走参数（12 列栅格是三族的同一张表，见 `artifact-geometry.GEOMETRY`）。 */
export const MAX_LAYOUT_H = 20

export function inBounds(l: ReportLayout, maxRows: number = MAX_LAYOUT_H): boolean {
  const { x, y, w, h } = l
  if (![x, y, w, h].every((n) => Number.isInteger(n))) return false
  return w >= 1 && w <= GRID_COLS && x >= 0 && x + w <= GRID_COLS
    && h >= 1 && h <= maxRows && y >= 0
}

/** 两个矩形相不相交。**边贴边不算**（`a.x + a.w === b.x`）——并排摆两张卡片正是要点。 */
export function overlaps(a: ReportLayout, b: ReportLayout): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** `inner` 是否**完全**罩住 `r`（边贴边算罩住——「正好铺满内容区」正是要允许的）。 */
export function contains(inner: ReportLayout, r: ReportLayout): boolean {
  return r.x >= inner.x && r.y >= inner.y && r.x + r.w <= inner.x + inner.w && r.y + r.h <= inner.y + inner.h
}

/** 窗口的**内容区**（栅格单位）：外框去掉标题栏那几行。
 *
 *  **为什么这条式子住在 `report-layout.ts` 而不是 `report-panels.ts`**：它是**纯栅格算术**
 *  （整数加减，一次换算都不做），而本模块就是管栅格算术的地方。住在这里，`canPlace` 判
 *  「这张卡是不是在往窗口里放」与 `report-panels` 画框、算归属读的是**同一个函数**，
 *  又不会让两个模块循环 import（`report-panels` → `report-layout` 本来就是这个方向）。
 *
 *  **内边距（`panel.pad`）不在这条式子里**，它只在绘制时往内收——6px 远小于一列（约 68px）
 *  也小于一行（48px），把它换算成栅格单位会让「这张卡在不在窗口里」的答案**随列宽变化**，
 *  而列宽各面不同（HTML 面根本不算像素）。所以归属判定用这条整数式子，pad 只管好看。
 *
 *  标题栏是**整行**的（`headerRows`），子卡的行坐标因此永远是整数。 */
export function panelInnerOf(comp: { layout: ReportLayout; panel?: { headerRows?: number } }): ReportLayout {
  const rows = panelHeaderRowsOf(comp)
  return { x: comp.layout.x, y: comp.layout.y + rows, w: comp.layout.w, h: Math.max(0, comp.layout.h - rows) }
}

/** 窗口的标题栏占几整行：缺省 1，钳在 1..3。**不信任文档**——坏值在这里收口，
 *  免得四个面各写一次 `Math.min`（那种「四处各算一遍」正是 `report-panels` 开头要避免的）。 */
export function panelHeaderRowsOf(comp: { panel?: { headerRows?: number } }): number {
  const raw = comp.panel?.headerRows
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 1
  return Math.max(1, Math.min(3, Math.round(raw)))
}

/** 这张卡片放不放得进这一页。`compId` 是**自己**，判定时排除——否则任何位置都判成撞自己。
 *
 *  **唯一的例外是「放进窗口」**：`next` 完全落在某个窗口的内容区里时，那个窗口不算撞车
 *  ——不排除的话卡永远放不进窗口，而「放进窗口」正是窗口这一轮要的东西。判据走
 *  `panelInnerOf` + `contains`（与 `report-panels.panelFrames` 同一份几何）。
 *
 *  **搬运工自己是一个窗口时还要反过来豁免一层**：它罩着的那些卡片正是它要装的东西，不是撞车。
 *  不豁免的话，「把窗口拖到它自己子卡所在的位置」会被判成撞车——而那个位置恰恰就是它当前位置，
 *  于是窗口一动都动不了。用的是 `next` 那一份矩形算出来的内容区（拖动中每一帧都在变），
 *  不是窗口当下的位置。
 *
 *  `peers` 给了就**只跟这一层的成员比**（D3.8，见文件头）：子卡只跟同父兄弟撞。
 *  `maxRows` 见 `inBounds`（缺省 = 报表的 20，文档那一侧传自己的）。 */
export function canPlace(
  page: PlacedPage,
  compId: string | null,
  next: ReportLayout,
  peers?: LayerPeers,
  maxRows: number = MAX_LAYOUT_H,
): boolean {
  if (!inBounds(next, maxRows)) return false
  const self = (page.components ?? []).find((c) => c?.id === compId)
  const inner = self?.type === 'panel' ? panelInnerOf({ layout: next, panel: self.panel }) : null
  return !inLayer(page, peers).some(
    (c) =>
      c.id !== compId &&
      overlaps(c.layout, next) &&
      !isPanelHolding(c, next) &&
      !(inner !== null && contains(inner, c.layout)),
  )
}

/** 这个组件是不是一个**正罩着** `next` 的窗口（`next` 整个落在它的内容区里）。 */
export function isPanelHolding(c: PlacedComp, next: ReportLayout): boolean {
  return c.type === 'panel' && contains(panelInnerOf(c), next)
}


/** 一列有多宽：内容宽扣掉 11 个 gap 再均分。返回值是**列步进**（含一个 gap）——
 *  拖动时换算的是「第 n 格在哪」，不是「一列本身多宽」。 */
export function colPitchOf(contentW: number): number {
  return (contentW - (GRID_COLS - 1) * GAP_PX) / GRID_COLS + GAP_PX
}

/** 像素位移 → 格数。四舍五入：过半格才跳一格，手感与吸附一致。 */
function stepsOf(delta: number, pitch: number): number {
  return Math.round(delta / pitch)
}

/** 位移 → 格数的换算用的是**那一层**的两个刻度：列步进与行距。
 *  `rowPitch` 缺省是页的 `ROW_PITCH`；窗口里的行距由 `report-panels.layerRowPitchOf` 给
 *  ——写死 60 的症状是「在窗口里上下拖，卡跑得比鼠标慢一点」（一格误差小，拖十格就看得出来）。 */
export function moveRect(base: ReportLayout, delta: { dx: number; dy: number }, colPitch: number, rowPitch: number = ROW_PITCH): ReportLayout {
  return { ...base, x: base.x + stepsOf(delta.dx, colPitch), y: base.y + stepsOf(delta.dy, rowPitch) }
}

/** 缩放手柄的**八个落点：四角 ＋ 四边中点**。名字里的字母就是「哪几条边跟着指针走」——
 *  `'n'` 只有北边动，`'nw'` 是北边与西边一起动。
 *  （2026-10-12 第九十五轮从四个角扩到八个：两侧画布的选中态要长得一样，而那一份是八颗。
 *  名字沿用 `Corner` 是历史叫法，改它要动三份文档与两处 spec 的引用，价值不抵那点咬文嚼字。）
 *
 *  🔴 这一份只管**拖动时哪几条边动**；八颗的**长相**（大小 / 实心 / 圆角 / 落点像素）在
 *  `SelectionChrome` 那一份（`HANDLE_STYLE` / `cornerStyle`），`ReportDesigner` 把两份拼起来。 */
export type ResizeCorner = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

/** 画手柄的次序：从左上起顺时针（与 `.ick` 画布那张 `HANDLES` 表同一序）。 */
export const RESIZE_CORNERS: readonly ResizeCorner[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

/** 缩放（拖任意一颗）：被拖的那几条边跟着指针走，其余的钉住。
 *
 *  🔴 **哪几条边跟着走，全由名字里的字母定**：`w`/`e` 管横那一轴、`n`/`s` 管纵那一轴。
 *  四角是两个字母都有；四边中点只有一个 ⇒ **另一轴一条边都不动** ——「拖边中点只改一个方向」
 *  这条手感就落在这一处，别在调用侧另加特判。
 *
 *  先取整成格，再**收敛到栅格内**——拖出界时让那条边停在边界，而不是产生一个越界的候选矩形。
 *  越界的候选会被 `canPlace` 一票否决，手感就成了「一拖出界整张卡卡死」。
 *  西/北这两条边还多一道：不能越过对面那条边（至少要留 1 格），否则 w/h 会算成 0 或负数。
 *  **只有横向与「页的上沿」是边界**（2026-09-26 报表）：往南拖没有上限，画布随内容长。
 *
 *  `maxRows` 是**这一族的纵向上限**（与 `inBounds` / `canPlace` 同一个参数、同一个缺省）：
 *  报表是「随内容长」的，20 只是防呆；**文档 / 演示的纸是一整页**，那一侧传自己这一页放得下
 *  几行（`pageRowsOf(g)`）。不传就按报表的 20 收口——「改一处只影响一族」这件事，在这里是
 *  靠调用方显式给数做到的，不是靠函数认识族。 */
export function resizeRect(base: ReportLayout, delta: { dx: number; dy: number }, colPitch: number, corner: ResizeCorner = 'se', rowPitch: number = ROW_PITCH, maxRows: number = MAX_LAYOUT_H): ReportLayout {
  const west = corner.includes('w')
  const east = corner.includes('e')
  const north = corner.includes('n')
  const south = corner.includes('s')
  const right0 = base.x + base.w
  const bottom0 = base.y + base.h
  const left = west ? Math.max(0, Math.min(base.x + stepsOf(delta.dx, colPitch), right0 - 1)) : base.x
  const right = east ? Math.min(GRID_COLS, Math.max(base.x + 1, right0 + stepsOf(delta.dx, colPitch))) : right0
  let top = north ? Math.max(0, Math.min(base.y + stepsOf(delta.dy, rowPitch), bottom0 - 1)) : base.y
  let bottom = south ? Math.max(base.y + 1, bottom0 + stepsOf(delta.dy, rowPitch)) : bottom0
  // 行数上限两条边都得管：往南拖要停在 h=maxRows，往北拖同样——往北拖时 bottom 是不动的，h 全靠
  // top 往上退，不管的话能退到几百行去（从前有 `MAX_LAYOUT_BOTTOM` 时它照样管不住那一头，
  // 那里唯一的钳制就是这一句）。
  // ⚠️ 纵那一轴一条边都不动的那两颗（`e` / `w`）**整段跳过**：跳过时 h 就是 `base.h`，
  //    不该被这一句改写（横着拖的把手把卡片拖矮了，是另一种「拖 A 改 B」）。
  if ((north || south) && bottom - top > maxRows) {
    if (north) top = bottom - maxRows
    else bottom = top + maxRows
  }
  return { x: left, y: top, w: right - left, h: bottom - top }
}

export function sameLayout(a: ReportLayout, b: ReportLayout): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h
}

/** 「把这几张卡装进一个新窗口」要的那份几何：外接矩形 + 顶上 `rows` 行标题栏。
 *
 *  返回的 `rect` 里 `y` 已经钳在 0 以上（框不能顶出页外），代价是**内容区可能高过最上面那张卡**
 *  ——`shift` 就是差的那几行，调用方据此把这批卡**整体下移**。所以这里给的是两样东西，不是一样：
 *  单给矩形的话，调用方会以为「框一罩、事就完了」，而实际上最上面那张还露在标题栏那一行里
 *  （它就不算子卡了，框里凭空少一张——正是 `PARTIAL_OVERLAP` 要防的那种半进半出）。
 *
 *  **为什么只能下移、不能上移**：标题栏在上边，卡在第 0 行时上方没有第二处地方可放它。
 *  三条出路（挪卡 / 标题压在卡上 / 缩掉标题栏）里只有挪卡不发明版式——后两条都会被 sidecar
 *  的 `PANEL_PARTIAL_OVERLAP` 当场拒（归属的判据就是「整个落在内容区里」）。
 *  真要挪不动（下面撞着别人的卡），调用方拒掉这次操作——**绝不静默乱放**。
 *
 *  空表返回 null（没东西可圈，调用方据此不给这个入口）。 */
export function wrapRect(rects: readonly ReportLayout[], rows = 1): { rect: ReportLayout; shift: number } | null {
  if (!rects.length) return null
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const r of rects) {
    left = Math.min(left, r.x)
    top = Math.min(top, r.y)
    right = Math.max(right, r.x + r.w)
    bottom = Math.max(bottom, r.y + r.h)
  }
  const y = Math.max(0, top - rows)
  return { rect: { x: left, y, w: right - left, h: bottom - top + rows }, shift: y + rows - top }
}

/** 缩窗口的**下限**：缩到装不下任何一个子卡就停在那儿（子卡是地板）。
 *
 *  **这条不加会怎样**：一次误拖就能把子卡甩到框外面，而界面上不报任何错——用户看到的是一张
 *  「半截露在窗口外面」的卡片，只能自己看出来。所以它必须是一条真的**钳制**（手指还在动、
 *  框不再变小），不能只靠「半进半出 ＝ 放下无效」那条判——它只管「半进半出」这个重叠情形，
 *  框一路缩到子卡**整个**落到外面去时，两者已经不重叠了，判不出来。
 *
 *  子卡名单取自**文档里那个窗口的当下内容区**（`isPanelHolding`），不是 `next`——`next` 正是
 *  要被否掉的那个候选，拿它算等于「把子卡定义成还在框里的那些」，永远钳不住。
 *
 *  名单**含嵌套窗口**（子卡就是子卡，不分是卡片还是窗口）。窗口那条尤其不能漏：别的窗口往外长
 *  会被落点判据判无效（它是搬运工），可**它所在的这个框往里缩**时搬运工正是这个框自己、
 *  那条判据会把它自己的框跳过去，于是「缩到把里层窗口挤出去」在拖动这一侧一声不吭——
 *  一直要到存盘才由 sidecar 的 `PANEL_PARTIAL_OVERLAP` 拒掉。地板上加这一条，两边就一致了。
 *
 *  被钉住的那两条边跟着 `resizeRect` 的口径走（拖哪个角、对面那个角不动）：西/北那两条边在动，
 *  所以右下角是钉住的；反过来南/东那条边在动，左上角钉住。钳制只往**外**让，不挪钉住的那两角。
 *
 *  纯函数，一行 DOM 都不碰（见文件头：规则能单测，不用去 DOM 里验）。 */
export function clampPanelResize(
  page: ReportPage,
  panel: ReportComponent,
  next: ReportLayout,
  corner: ResizeCorner = 'se',
): ReportLayout {
  const comps = page.components ?? []
  // **声明过的子卡（D3.4）**：它们的坐标是**相对父**的，于是地板算式不用换任何单位——内容区在
  // 相对坐标里就是 `{0, 标题栏行数, w, h − 标题栏行数}`，两条边就是 `w ≥ 右边界`、`h ≥ 行数 + 下边界`。
  // 而且**只有东、南两条边**是约束：西、北两条边一动，整张框连内容区一起挪，子卡跟着走（相对），
  // 半径没变。所以这里不碰 `x`/`y`，只把 `w`/`h` 抬到装得下。
  //
  // 没有 `children` 这个键 = 老定义 ⇒ 一个都不摘，走下面那套几何的（与从前逐位相同）。
  const declared = Array.isArray(panel.children) ? (panel.children as unknown[]).filter((v): v is string => typeof v === 'string' && !!v) : []
  if (declared.length) {
    let right = 0
    let bottom = 0
    for (const c of comps) {
      if (!c || c.id === panel.id || !declared.includes(c.id)) continue
      if (!c.layout || typeof c.layout !== 'object') continue
      right = Math.max(right, c.layout.x + c.layout.w)
      bottom = Math.max(bottom, c.layout.y + c.layout.h)
    }
    const rows = panelHeaderRowsOf(panel)
    next = { ...next, w: Math.max(next.w, right), h: Math.max(next.h, rows + bottom) }
  }
  // 剩下的才是**同一层**里那些「几何上落在内容区」的老式子卡。声明过的一律排除：它们的坐标不是
  // 这一层的（相对父），拿 `isPanelHolding` 去比会撞出些凑巧落在框里的读数——两个坐标系不能混着比。
  const kids = comps.filter((c) => c.id !== panel.id && !declared.includes(c.id) && isPanelHolding(panel, c.layout))
  if (!kids.length) return next
  const rows = panelHeaderRowsOf(panel)
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const c of kids) {
    left = Math.min(left, c.layout.x)
    top = Math.min(top, c.layout.y)
    right = Math.max(right, c.layout.x + c.layout.w)
    bottom = Math.max(bottom, c.layout.y + c.layout.h)
  }
  // 内容区要罩住这批子卡 ⇒ 外框的四条边各有下限：x ≤ left、x+w ≥ right、
  // y ≤ top − 标题栏行数、y+h ≥ bottom。哪两条边在动由角决定（八颗手柄一律看名字里的字母，
  // 与 `resizeRect` 同一处口径 —— 边界中点那四颗同样适用：拖西边时东边钉住，地板只往西让）。
  const west = corner.includes('w')
  const north = corner.includes('n')
  const right0 = panel.layout.x + panel.layout.w
  const bottom0 = panel.layout.y + panel.layout.h
  const x = west ? Math.min(next.x, left) : next.x
  const y = north ? Math.min(next.y, top - rows) : next.y
  return {
    x,
    y,
    w: west ? right0 - x : Math.max(next.w, right - x),
    h: north ? bottom0 - y : Math.max(next.h, bottom - y),
  }
}

/** **插入＝吸附线 ＋ 下面整体下移一格**（2026-10-15 第一百七十轮，用户口径：
 *  「添加吸附线，只在间隙处才可以插入」）。
 *
 *  🔴 **它换掉了「自由落点 ＋ 压盖超 3/4 才越过它」那一套**（那套的毛病是：落点是连续量、
 *  要拿面积比去猜意图 ⇒ 中间红蓝闪、越一点就跳、装不下必红、一行好几件又要另一把尺子）。
 *  现在只有三条：
 *
 *  1. **候选位＝吸附线**：同列那些卡片的**每一条缝**（含最上 `0` 与**最下那条边界**）——
 *     其中**装得下**被拖那件的才作数（塞得进的缝才画线、才吸得住）。
 *  2. **落点＝离「手上这件的前沿」最近的那条线**（不要阈值）——
 *     🔴 前沿＝**往下拖是它的下沿、往上拖是它的上沿**（2026-10-16，见下面 `anchor` 那段：
 *     拿上沿当基准时，往下拖要先吸到「自己原来那条下沿」（＝对方上沿，吸过去等于没动），
 *     得再拖过对方中心才轮得到下一条缝 ⇒ 两个方向的手感差一倍）。
 *  3. **插进去＝下面整体下移恰好它的高**（一条规则、双方向对称、不累积）。
 *     被让位的那些**只改 `y`**，`x/w/h` 一个字节不动。
 *
 *  ⚠️ **「缝」包含零高度的**（两张紧贴着的那条线）—— 不然密排的一列根本没有可插的地方。
 *  ⚠️ 最下那条边界**永远装得下**（它下面没有东西）⇒ 总有解，「插到最后」是兜底那一条。
 *  ⚠️ **拖走后留下的空档不自动收**（用户已定「不再每次改动都重排」）：要整齐点工具条那颗「重排」。
 *  ⚠️ 只算**同一层、横轴相交**的（并排的两张各占各的列，不互相推）。 */
export function flowInsert(
  layerComps: readonly PlacedComp[],
  movingIds: readonly string[],
  want: ReportLayout,
  home: ReportLayout,
): { slot: ReportLayout; shifted: Record<string, ReportLayout> } {
  const moving = new Set(movingIds)
  const h = want.h
  const xHit = (c: ReportLayout) => c.x < want.x + want.w && want.x < c.x + c.w
  const band = layerComps.filter((c) => !moving.has(c.id) && xHit(c.layout))
  // 🔴 **这一列本来就没有东西 ⇒ 不吸**（第一百九十一轮，用户：「左右有位置为什么不能放」）：
  //    候选线是从**同列卡片**身上取的，空列只剩 `0` 那条边界 ⇒ 会被吸到顶上去（左右明明有地方
  //    却放不下）。空列就让它**落在落点自己那一行**，谁也不动。
  if (!band.length) return { slot: { ...want, y: Math.max(0, want.y) }, shifted: {} }
  const hits = (y: number) => band.filter((c) => y < c.layout.y + c.layout.h && c.layout.y < y + h)
  /** 候选线：每条缝（含 0 与最下那条边界）。并排的两张会给出同一条 ⇒ 去重。 */
  const lines = [...new Set([0, ...band.map((c) => c.layout.y), ...band.map((c) => c.layout.y + c.layout.h)])]
    .sort((a, b) => a - b)
  // 🔴 **每条缝都插得进去**（让位会把线以下整体顶开一格）⇒ 候选就是**全部缝**。
  //    这里刻意**不做「装得下吗」的筛**：一筛，密排的一列就只剩最上/最下两条，
  //    中间全吸不住 —— 而「插进两张之间」正是最常用的那一下。
  const pool = lines.length ? lines : [Math.max(0, want.y)]
  // 🔴 **吸哪条缝，看的是手上这件的前沿**（2026-10-16，用户：「纵向向下拖的时候，需要拖下来很多
  //    才会响应，应该和向上拖一样的」）。
  //
  //    从前的基准是**它的上沿**（`want.y`）—— 于是两个方向的手感差一倍：往下拖时，最近的那条缝
  //    先是「自己原来那条下沿」（＝对方的上沿），吸过去**等于没动**（收流按 (y,x) 排、平手时按
  //    文档序，搬运工排在前面 ⇒ 它又回到原位），非得再拖过对方的中心才轮得到下一条缝。
  //    真机/纯函数读数（两张 8 行同列上下堆着）：**往下 13 行**才换位，**往上 4 行**就换位。
  //
  //    改成「往下拖＝下沿、往上拖＝上沿」之后，两边都是**压过对方中心**那一下（前沿离对方的
  //    中心最近）：往下 4–5 行、往上 3–4 行 ✓。往上那一档、以及**按下还没动**那一帧**逐位不变**
  //    （`want.y === home.y` 走的是上沿那一支 —— 算成「往下拖」会在按下的第一帧就把落点甩到
  //    下一条缝上去）。
  const anchor = want.y > home.y ? want.y + h : want.y
  let slotY = pool[0]
  let best = Math.abs(pool[0] - anchor)
  for (const y of pool) {
    const d = Math.abs(y - anchor)
    if (d < best) { best = d; slotY = y }
  }
  void hits
  // 下面整体下移恰好它的高（同列、且不被这条线之上的东西挡住的那些）
  const shifted: Record<string, ReportLayout> = {}
  for (const c of band) {
    if (c.layout.y < slotY) continue
    shifted[c.id] = { ...c.layout, y: c.layout.y + h }
  }
  return { slot: { ...want, y: slotY }, shifted }
}

/** **纵向自动排列**（2026-10-15，用户口径「没有纵向自动排列」/** **纵向自动排列**（2026-10-15，用户口径「没有纵向自动排列」→「如果上面位置的宽度够下面的元素，
 *  那也要自动上去」）。
 *
 *  🔴 **口径**：按「从上到下、从左到右」的次序，每一件**尽量往上放** —— 从 `y = 0` 起找第一个
 *  放得下的位置（碰到谁就跳到它下面继续试）。于是两件事一起成立：
 *
 *  1. **纵向的空档合上**（下面那张贴到上面那张底下）；
 *  2. 🔴 **上面有装得下的空位就提上去** —— 「宽度够」判的就是横向相交：另一半空着时，下面那张
 *     6 栏宽的卡会**提到那一行里去**，而不是老实待在下面。
 *
 *  `x` / `w` **一个字节都不动**（列是作者定的）—— 只挑 `y`。
 *
 *  ⚠️ **与 ick 的差别**：它那边是「行带」分组（`packRows`：与当前行纵向压得上且横向不挨着的算
 *  同一行），**不会**把下面那张提进上面的空位；用户 2026-10-15 明确要后者 ⇒ 以用户口径为准。
 *  代价：行内原先的**错位**会被抚平（错开一行的两张并排件会齐到同一行）——「尽量往上」的定义
 *  就是这个，要留错位就别把它摆成能提上去的样子。
 *
 *  ✅ **跑几趟到不动为止**（调用方 `flowPreview` 负责，见 `report-design.packLayers`）：单趟的结果
 *  可能让次序变一变、又能再提一件，
 *  收敛之后才是不动点 ⇒ **幂等**（排完再排一个字节不动），所以能挂在每一次改动上。
 *  ⚠️ 只认**同一层**（调用方按层喂）：窗口里的子卡坐标是相对父的，跟页级混着排会把格号写乱。
 *  ⚠️ 只回报**真挪了的**那几张（没挪的不写，免得下游当成「它动过」）。 */
/** **收流（尽量往上）但钉住这几件**（2026-10-16 第二百一十六轮，用户：「松手后要自动流动」）。
 *
 *  与 `flowPack` 只差一处：**被钉住的那几件原地不动**（并且先落进 `placed`），其余绕开它们往上码
 *  —— 于是落版那一趟可以两件事同时成立：
 *  · **搬运工钉在插入线上**（「插入线在哪里松手可就在哪里」，第二百一十五轮那条口径不破）；
 *  · **别人自动流动**（空档合上、上面有装得下的空位就提上去 —— 「自动排列」的本义）。
 *
 *  ⚠️ 钉住的那几件**先放**：`flowPack` 是「按 (y,x) 次序、每件从 y=0 找第一个空位」，谁先放谁占位，
 *  不先放的话别人会先占掉它们要待的那一格、再把它们挤下去。
 *  ⚠️ 只动**没钉住**的那几件（没挪的不写）。 */
export function flowPackPinned(comps: readonly PlacedComp[], pinned: ReadonlySet<string>): Record<string, ReportLayout> {
  const out: Record<string, ReportLayout> = {}
  const list = [...comps].sort((a, b) => {
    const pa = pinned.has(a.id) ? 0 : 1
    const pb = pinned.has(b.id) ? 0 : 1
    return pa - pb || a.layout.y - b.layout.y || a.layout.x - b.layout.x
  })
  const placed: ReportLayout[] = []
  for (const c of list) {
    const { x, w, h } = c.layout
    if (pinned.has(c.id)) { placed.push(c.layout); continue }
    let y = 0
    for (let guard = 0; ; guard += 1) {
      if (guard > placed.length + 1) { y = c.layout.y; break }
      const hit = placed.find((r) => x < r.x + r.w && r.x < x + w && y < r.y + r.h && r.y < y + h)
      if (!hit) break
      y = hit.y + hit.h
    }
    const at: ReportLayout = { ...c.layout, y }
    placed.push(at)
    if (y !== c.layout.y) out[c.id] = at
  }
  return out
}

export function flowPack(comps: readonly PlacedComp[]): Record<string, ReportLayout> {
  const out: Record<string, ReportLayout> = {}
  const list = [...comps].sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x)
  const placed: ReportLayout[] = []
  for (const c of list) {
    const { x, w, h } = c.layout
    let y = 0
    // 碰到谁就跳到它下面接着试（want 单调增 ⇒ 必然收敛；保险丝兜住自相重叠的坏定义）
    for (let guard = 0; ; guard += 1) {
      if (guard > placed.length + 1) {
        y = c.layout.y
        break
      }
      const hit = placed.find((r) => x < r.x + r.w && r.x < x + w && y < r.y + r.h && r.y < y + h)
      if (!hit) break
      y = hit.y + hit.h
    }
    const at: ReportLayout = { ...c.layout, y }
    placed.push(at)
    if (y !== c.layout.y) out[c.id] = at
  }
  return out
}
