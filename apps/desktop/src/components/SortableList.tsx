/** 右栏面板里那几列行的**纵向拖拽排序**，五处共用：全局筛选器 / 维度 / 度量 / 下钻的路径等级
 *  / 数据源那一列。
 *
 *  各写一遍是不行的：让位策略、手柄长相、拖起来那一枚的样子（不透明 + 一道投影 + 浮在最上层）
 *  只要有一处不同，用户就会读成「这几块不是一回事」。
 *
 *  用 dnd-kit——与画布拖卡片、页签排序同一套。**不自己写 HTML5 拖放**：WebView2 下 HTML5 drag
 *  本来就被 Tauri 拦过（见 `tauri.conf.json` 那条 `dragDropEnabled`），而 dnd-kit 走的是指针事件。
 *
 *  **DOM 形状留给调用方**：这几处的行长得差得远（筛选器是「带边框的小卡片 + 展开体」，维度/度量
 *  是「一行两三个控件」），把 DOM 也包进来只会逼出第三种 props。所以这里只给三样东西——
 *  外层的 ref 与位移样式、手柄要挂的那几个事件、以及一个把数组里某一项挪位的纯函数。 */
import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type Modifier } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS, type Transform } from '@dnd-kit/utilities'
import { HolderOutlined } from '@ant-design/icons'

/** 只认纵向：让位归 `verticalListSortingStrategy`，被拖的那一枚自己还会跟着指针横飘，
 *  飘出右栏那 216px 就被裁掉半截。一行把 x 抹平（等于 `@dnd-kit/modifiers` 的
 *  `restrictToVerticalAxis`，为这一行不值得多装一个包）。 */
const dragVerticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 })

/** 一列可拖排序的行。`ids` 是这一列的键（筛选器用 `f.id`；维度/度量没有稳定 id，
 *  用下标字符串——它们本来就是按位置存的）。 */
export function SortableList({
  ids,
  onMove,
  children,
}: {
  ids: readonly string[]
  /** 从 `activeId` 拖到了 `overId`。**落位由调用方做**：筛选器按 id 挪，维度/度量按下标挪。 */
  onMove: (activeId: string, overId: string) => void
  children: ReactNode
}) {
  // distance 4：行里全是下拉与按钮，门槛太松会把「点一下」读成「拖一下」
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[dragVerticalOnly]}
      onDragEnd={(e) => {
        if (e.over && e.active.id !== e.over.id) onMove(String(e.active.id), String(e.over.id))
      }}
    >
      <SortableContext items={[...ids]} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  )
}

/** 拖起来那一枚的样子：**一张不透明的卡片浮在列表上层**。
 *
 *  **2026-09-26 从「半透明」改过来**（用户：「由于关联列高度不一样，拖拽的时候有问题」）。
 *  半透明那一版在**行高一致**时看不出毛病——被拖的那行只有 30 来像素高，跟上下两行错开的那一点点，
 *  透过去能看到什么也不打紧。可数据源那一列里带关联的那一行有 200 多像素（底下挂着一张关联子卡片），
 *  一拿起来就横跨好几行，而那一列的行是 `BOX`（**只有边框、没有底色**）：于是被压住的那几行的字
 *  从那一片半透明里透出来，屏幕上同时读得到两三层字，看着像「拖坏了」。
 *
 *  给它白底 + 一道投影，它才读成「**被拎起来的那一张**」，被压在底下的那几行也才读得出是被压着的
 *  ——这与画布上拖卡片是同一套读法。**不再是半透明**：半透明是用来「让读者看见底下还在」的，
 *  而这里要说的恰恰是「它现在浮在上面」。
 *
 *  **白底与 6 是写死的**：这一套壳只长在右栏的面板里（面板恒白），壳里那几行本来就是 `BOX`
 *  （无底色坐在白块身上、圆角 6）——白底 + 同款圆角，浮起来的那一枚与它落下去时长一个样。
 *  理由与 `ReportPanelKit.HANDLE_COLOR` 那条同源（手柄的颜色也是写死的，不跟报表主题走）。
 *
 *  **圆角与投影挂在外面那一层**（`SortableItem` 的那个 div）而不是行自己身上：壳不认识行里是什么，
 *  而外层与那一行**逐像素同宽同高**（调用方的行都是块身那一列的整宽子元素），所以这样最省事、
 *  也不需要调用方配合。 */
export const DRAG_LIFT: CSSProperties = {
  background: '#fff',
  borderRadius: 6,
  boxShadow: '0 6px 16px rgba(0, 0, 0, .16)',
}

/** 位移那一条 CSS：**只取平移那一半**，把 dnd-kit 自己塞进来的缩放丢掉。
 *
 *  dnd-kit 会把被拖的那一枚**缩成它正悬停着的那一行的大小**。机制在 `@dnd-kit/core` 的
 *  `useDraggable` 里（6.3.1 `core.esm.js` 第 2997 行，`adjustScale` 在第 515 行）：
 *
 *  ```js
 *  const transform = adjustScale(appliedTranslate, over?.rect ?? null, activeNodeRect)
 *  // adjustScale: { scaleX: over.rect.width / activeNodeRect.width,
 *  //                scaleY: over.rect.height / activeNodeRect.height }
 *  ```
 *
 *  这是它有意做的「预告它会占哪一格」：**行高一致时 `scaleY` 恒等于 1**，屏幕上什么都看不出来
 *  ——所以这一套壳在另外四处（筛选器 / 维度 / 度量 / 下钻路径）一直是对的。而**数据源那一列里带
 *  关联的那一行有两百多像素**（底下挂着一张关联子卡片，实测 252，其余几行 30）：把它拖到谁头上，
 *  它就被压成谁那一行那么高——实测 `scaleY(0.119048)` = 30 / 252，屏幕上**那两百多像素连同里面
 *  的关联子卡片一起被压成一条纸片**。用户 2026-09-26 说的「由于关联列高度不一样，拖拽的时候有
 *  问题」，主因就是这一条（另外两条是同一方向上一起犯的：卡片把探出去的上半截裁掉、那一枚还是
 *  半透明的，见 `DRAG_LIFT` 与 `ReportPanelKit.BLOCK_BOX`）。
 *
 *  **不改 dnd-kit、也不上 `DragOverlay`**：`scaleX/scaleY` 是 `adjustScale` 在 modifier **之后**
 *  算好塞进 `transform` 里的（modifier 够不着），换成 `DragOverlay` 则要把五处调用点的行标记再抄
 *  一份交给浮层——为了抹掉一个四处恒等于 1 的缩放不值得。这一层只做一件事：**不调
 *  `CSS.Transform.toString`**（它把平移与缩放拼成一条），改调只拼平移的 `CSS.Translate.toString`。
 *
 *  **为什么不是「把 scaleX/scaleY 传 `undefined` 让它自己省掉」**（这条路试过，是错的）：
 *  `CSS.Transform.toString` 的实现是 `[Translate.toString(t), Scale.toString(t)].join(' ')`，
 *  而 `CSS.Scale.toString` **不做有无判断**，直接 `"scaleX(" + scaleX + ") …"`——传 undefined 得到的
 *  是 `translate3d(0px, -120px, 0) scaleX(undefined) scaleY(undefined)`，一个非法值，浏览器把**整条**
 *  `transform` 丢掉：那一行拖起来**连动都不动**（实测）。 */
function translateOnly(transform: Transform | null): string | undefined {
  return CSS.Translate.toString(transform)
}

/** 一行：外层的 ref 与位移样式、手柄要挂的事件。 */
export function useSortableRow(id: string, disabled?: boolean) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id, disabled })
  return {
    setNodeRef,
    isDragging,
    /** 挂到**外面那一层**：位移、过渡、拖起来浮在最上层都在它身上。 */
    style: {
      position: 'relative' as const,
      transform: translateOnly(transform),
      transition,
      ...(isDragging ? DRAG_LIFT : null),
      /** 被拖的那一枚要盖住**同列**的邻居，所以比邻居高一层。从前是 1——而调用方那些行
       *  （`BOX`、`Row`）本来就带 `position: relative`，同为 1 时谁在上按 DOM 次序算，
       *  往**上**拖的那一枚会被下面几行盖掉半截（见 `DRAG_LIFT` 那条里说的行高问题，
       *  正好是同一个方向上一起犯的）。 */
      zIndex: isDragging ? 2 : undefined,
    },
    /** 挂到**手柄**上。只有手柄能抓：整行可抓的话，行里那几颗下拉就点不着了
     *  （指针按下去 4px 就变成拖拽）。 */
    handleProps: { ...attributes, ...listeners } as HTMLAttributes<HTMLElement>,
  }
}

/** 一行，行内的标记仍留在调用方：`children` 是个**函数**，接收手柄要挂的那几个事件。
 *
 *  为什么不把行包成组件：这几处的行内容差得远（筛选器那行光展开体就几十行，还要读一堆上下文），
 *  为拖拽把它们各自抽成组件、再喂一长串 props，改动面比这件事本身大得多。 */
export function SortableItem({
  id,
  disabled,
  children,
}: {
  id: string
  disabled?: boolean
  children: (handle: HTMLAttributes<HTMLElement>) => ReactNode
}) {
  const s = useSortableRow(id, disabled)
  return (
    <div ref={s.setNodeRef} style={s.style}>
      {children(s.handleProps)}
    </div>
  )
}

/** 左边那颗拖拽手柄。**在最左边**，与行的其余部分隔开一点，像一列行的「抓手」。
 *
 *  `disabled` 是**画给人看的**（光标改成默认、颜色压淡），与 `useSortable` 那个 `disabled` 各管一头：
 *  那个管「拖不动」，这个管「看得出拖不动」。**两处要一起给**，否则要么抓得起来却没反应，
 *  要么看着能抓其实拖不动。留着它不摘掉——摘掉的话展开/收起时整行的字会左右跳一下。 */
export function DragHandle({
  props,
  disabled,
  color,
}: {
  props: HTMLAttributes<HTMLElement>
  disabled?: boolean
  /** 手柄的颜色（各面板的主题色不同，由调用方给） */
  color: string
}) {
  return (
    <span
      {...props}
      style={{
        flex: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        color,
        // 压淡到能一眼看出「这一条现在不是用来拖的」，又还认得出手柄的样子
        opacity: disabled ? 0.4 : 1,
        cursor: disabled ? 'default' : 'grab',
        // dnd-kit 要的：指针事件自己接管，别让浏览器拿去做滚动
        touchAction: 'none',
        userSelect: 'none',
      }}
    >
      <HolderOutlined style={{ fontSize: 12 }} />
    </span>
  )
}

/** 手柄的**空位**：那一格留着、什么都不画。
 *
 *  下钻卡里「第 N 级」那一行有**两种**：作者加的那层能拖能删，轴那层（`query.dimensions` 的倒影）
 *  两样都不行。两种行得**逐像素对齐**——同一张卡里两行的名字框如果右边缘差几个像素，一眼就看得
 *  出来。所以只读那层照旧占掉手柄这 12px 与删除那 24px，只是不画东西（用户 2026-09-23 否掉了
 *  「画一个灰手柄」那条路：屏幕上会多一个点不动的抓手）。
 *
 *  **不写死 12**：空位里放的还是同一颗图标、只是 `visibility: hidden`——手柄哪天换字形或换字号，
 *  空位跟着变，不会两边各写一个数字然后慢慢对不上。 */
export function DragHandleSlot() {
  return (
    <span style={{ flex: 'none', display: 'inline-flex', alignItems: 'center', visibility: 'hidden' }} aria-hidden>
      <HolderOutlined style={{ fontSize: 12 }} />
    </span>
  )
}

/** 把 `list[from]` 挪到 `to`。**新数组**，不改原数组——调用方都是「算出新的一份交给 setState」。
 *  越界一律原样返回：拖着拖出了列表不该把数据弄丢。 */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list]
  if (from < 0 || from >= out.length || to < 0 || to >= out.length || from === to) return out
  const [one] = out.splice(from, 1)
  out.splice(to, 0, one)
  return out
}

/** 给一列**没有 id 的行**配一组键：由**内容 + 同内容里的序号**推出，纯函数、随行一起走。
 *
 *  **不能拿下标当键**——那是「拖完弹回去」的成因：dnd-kit 靠键认「这一行挪到哪去了」，用下标的话
 *  拖完数据换了位置、键还是 `0,1,2`，它便认定什么都没发生，把被拖的那一行**动画送回原位**；
 *  而卡片上的数已经按新顺序重排了。用户看到的就是「弹回来、但数据变了」。
 *
 *  内容相同（同一列加两次）用出现序号分开，所以键唯一；改一行的内容会让它换一个键，那只是让
 *  dnd-kit 忘掉旧的一次拖拽，没有副作用。 */
export function rowIds<T>(rows: readonly T[]): string[] {
  const seen = new Map<string, number>()
  return rows.map((r) => {
    const base = JSON.stringify(r)
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    return n ? `${base}#${n}` : base
  })
}
