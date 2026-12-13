/** 设计器工具条上**页签那一排**：点一下切页、拖一下改序。**两个设计器共用一份**
 *  （`docs/DOC-DECK-CANVAS-PLAN.md` §1 判据：这一份里写不出 `if (family === …)`——
 *  它只跟一串「有 id 有名字的页」打交道，不读页里有什么）。
 *
 *  **为什么值得单开一份**（不是一个「长得像」的判断）：这一排里每一处都是**判词与经验**——
 *  dnd-kit 的 6px 激活距离（纯点击不开拖）、横向让位用的那个 modifier、切页后把当前页带回
 *  视野、`scrollbarWidth:'none'`（这条 41px 高的工具条被一条系统滚动条顶高一截，下面三栏的
 *  顶边就跟着掉）、以及芯片自己那套取色。抄一份到文档那一侧，症状是「文档设计器里拖页时
 *  芯片跟着鼠标上下飘」这种**只有用过的人才发现得了**的偏差。
 *
 *  **通用化时改掉的只有类型**：`ReportPage` → `{ id: string; title?: string }`。芯片本来也只读
 *  这两个字段（它是哪一族、是不是视图页由调用方分组时说了算，见 `PageChip` 那段）。
 *
 *  排里那几件**族特异的东西不进这里**：视图那组收成的一颗下拉、浏览形态、主题、以及工具条
 *  最末那颗「设置」都留在 `ReportDesigner.PageBar`（文档那一侧有它自己的）。这一份只管
 *  「一串页签 + 改序」这件三族都一模一样的事。
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Tooltip } from 'antd'
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type Modifier } from '@dnd-kit/core'
import { SortableContext, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { tint } from '../lib/report-export'
import type { ReportTheme } from '../lib/report-theme'

/** 拖页只认横向：`horizontalListSortingStrategy` 管的是让位，被拖的那一枚自己还是会跟着鼠标上下飘，
 *  飘出这 26px 高的一排就被裁掉半截。一行把 y 抹平（等于 `@dnd-kit/modifiers` 的
 *  restrictToHorizontalAxis，为这一行不值得多装一个包）。 */
const dragHorizontalOnly: Modifier = ({ transform }) => ({ ...transform, y: 0 })

/** 一排里的一页。**只要这两样**：芯片显示名字、拖拽与选中认 id。 */
export interface PageChipPage {
  id: string
  title?: string
}

export function PageChipBar({
  pages,
  activeId,
  theme,
  disabled = false,
  onSelect,
  onReorder,
  dragHint,
  style,
}: {
  /** 这一排里有哪些页（**调用方已经分好组**：报表那边只放正文页，视图页压根不进这一排） */
  pages: readonly PageChipPage[]
  activeId: string
  /** 取色（选中实心、悬停淡底、静息灰底与文字色都从它来） */
  theme: ReportTheme
  /** 预览态那一类「整排压暗并且不能点」 */
  disabled?: boolean
  onSelect: (id: string) => void
  /** 把 `id` 挪到 `toId` 当前所在的位置上（是移动不是交换，见各族 `reorderPage`） */
  onReorder: (id: string, toId: string) => void
  /** 悬停静止时那句提示（**各族自己给**：文案走各自的语言包键，见 `PageChip`） */
  dragHint: string
  style?: CSSProperties
}) {
  const listRef = useRef<HTMLDivElement>(null)
  // 与画布上那张卡片同一套（6px 激活距离）：纯点击不会开拖，onClick 照常切页。
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))

  // 页多了这排要横向滚，当前页可能是被滚出去的那一枚（在画布上点一张瀑布卡片就会换页），
  // 换页后把它带回视野。`nearest`：本来就看得见就一格不动。
  useEffect(() => {
    listRef.current?.querySelector(`[data-page-chip="${activeId}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeId])

  return (
    /* `DndContext` / `SortableContext` 都不落 DOM（只包一层 `Context.Provider`），所以芯片就是
       这一格的直接孩子。
       滚动条藏掉：这条工具条只有 41px 高，一条系统滚动条就能把它顶高一截，而这条轨道的高度是
       全行 stretch 定的——一高一低，下面三栏的顶边全跟着动。
       预览态整排压暗：`aria-disabled` 与「鼠标不变手、悬停不动」是给读屏和用的人的，
       扫一眼看不出能动不能动，得靠颜色说。
       宽度按内容走（`flex: 0 1 auto`），不吃剩余宽度：页签是一串并排的东西，不该摊满整格；
       页多了这一格才缩下去、横向滚，把右边的空档留给调用方那颗弹簧。 */
    <div
      ref={listRef}
      className="page-chips"
      aria-disabled={disabled || undefined}
      style={{
        flex: '0 1 auto',
        minWidth: 0,
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        overflowX: 'auto',
        scrollbarWidth: 'none',
        opacity: disabled ? 0.6 : 1,
        ...style,
      }}
    >
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[dragHorizontalOnly]}
        onDragEnd={(e) => {
          if (e.over && e.active.id !== e.over.id) onReorder(String(e.active.id), String(e.over.id))
        }}
      >
        <SortableContext items={pages.map((p) => p.id)} strategy={horizontalListSortingStrategy}>
          {pages.map((p) => (
            <PageChip
              key={p.id}
              page={p}
              active={p.id === activeId}
              theme={theme}
              disabled={disabled}
              onSelect={onSelect}
              dragHint={dragHint}
            />
          ))}
        </SortableContext>
      </DndContext>
    </div>
  )
}

/** 一枚页按钮。选中给主色实心（与工具条上「编辑 / 预览」那颗同一套取色），悬停给主题淡底——语言与
 *  导出产物里那排页签一致。
 *
 *  **它只剩两件事：点一下切页、拖一下改序**（用户 2026-09-23：「这样分页和视图按钮就不需要有
 *  编辑和删除」）。悬停浮出的「重命名 / 删除」两颗撤了，改成在「设置 › 页面管理」里管——那一处
 *  看得见全貌（一共几页、哪个视图没人用），也不会出现「鼠标多停半秒就冒出一颗删除」。
 *
 *  **撤掉它们还顺手去掉了一处 dnd-kit 的将就**：那两颗挂上时芯片会从 49 宽变成 91，而
 *  `useDerivedTransform` 记下的宽度是起手前那份，一拖就乘个 49/91 的 scaleX 把整枚连字压扁——
 *  从前得写一条「但凡有拖拽在跑就一颗都不挂」来绕。芯片的宽从此只由页名决定，那条绕法连同
 *  `useDndContext` 一起删了。（删除键与它那条「最后一页删不掉」的理由也随之搬去了设置面板。）
 *
 *  **`drillView` 不在这里读**：这一枚只管「点一下切页、拖一下改序」，它是不是视图由调用方分组
 *  那一次说了算（视图页压根不进这一排）。
 *
 *  **那句拖拽提示由调用方给**（`dragHint`）：它是一个语言包键，而两族的键不同
 *  （`ai.report.design.page.dragHint` / `ai.doc.design.page.dragHint`）——芯片里写死哪一族，
 *  另一族屏幕上就会冒出一句说报表的话。 */
function PageChip({
  page,
  active,
  theme,
  disabled,
  onSelect,
  dragHint,
}: {
  page: PageChipPage
  active: boolean
  theme: ReportTheme
  disabled: boolean
  onSelect: (id: string) => void
  dragHint: string
}) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: page.id, disabled })
  const [hover, setHover] = useState(false)
  const accent = theme.ec.palette[0]
  const lit = hover && !disabled
  // 拖拽提示只在悬停静止时露头（0.5s 延迟）：抓起来就走的人不会看到它，也就不会在拖的中途弹一个框。
  const hint = disabled || isDragging ? undefined : dragHint
  return (
    <div
      ref={setNodeRef}
      data-page-chip={page.id}
      className={active ? 'page-chip is-active' : 'page-chip'}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={() => {
        if (!disabled) onSelect(page.id)
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        flex: 'none',
        height: 26,
        // 两侧各 8px。从前挂着工具时右边要收成 4px（那两颗图标自带留白），工具撤了，两边就一样宽了。
        padding: '0 8px',
        borderRadius: 6,
        fontSize: 12,
        whiteSpace: 'nowrap',
        userSelect: 'none',
        background: active ? accent : lit ? tint(accent, 0.12) : '#f5f6fa',
        color: active ? '#fff' : lit ? accent : theme.page.text,
        cursor: disabled ? 'default' : isDragging ? 'grabbing' : 'grab',
        opacity: isDragging ? 0.7 : 1,
        boxShadow: isDragging ? '0 2px 8px rgba(0, 0, 0, .18)' : undefined,
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 1 : undefined,
      }}
      {...attributes}
      {...(disabled ? {} : listeners)}
    >
      <Tooltip title={hint} mouseEnterDelay={0.5}>
        {/* `title` 是页名；页名空着（手写 JSON 才会）时退回 id，芯片总得有个字 */}
        <span style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }}>{page.title || page.id}</span>
      </Tooltip>
    </div>
  )
}
