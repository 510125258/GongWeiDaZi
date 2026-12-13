import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  DndContext,
  DragOverlay,
  MeasuringStrategy,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragCancelEvent,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useNavigate } from 'react-router-dom'
import { App, Button, Checkbox, Dropdown, Empty, Form, Input, Modal, Pagination, Tooltip, Typography } from 'antd'
import { CheckSquareOutlined, DeleteOutlined, ClockCircleOutlined, EditOutlined, FileTextOutlined, FolderOpenOutlined, MoreOutlined, PlusOutlined, SearchOutlined, SortAscendingOutlined } from '@ant-design/icons'
import { BarChartOutlined, ClearOutlined, CodeOutlined, CommentOutlined, FunctionOutlined, MergeCellsOutlined, SwapOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import {
  createProject,
  deleteProject,
  listProjects,
  renameProject,
  reorderProjects,
  resetProjectsOrder,
  type ProjectRecord,
} from '@gongweidazi/local-api'
import { localMessage } from '../lib/error'
import { LogoLoading } from '../components/ui/LogoLoading'
import { useTranslation } from 'react-i18next'

dayjs.extend(relativeTime)

/** 单个可拖项目行：整行即拖源（Pointer 传感器在行上按下触发）；⋮ 区阻断 pointerdown，不当拖源。
 *  拖拽期间被拖行本体隐藏但保留占位高度（实时让位的空位），视觉内容由 DragOverlay 幽灵跟随。
 *  `selectable`（＝「批量处理」开着）：**行首才出现勾选框**；勾选框区阻断 pointerdown/click，
 *  勾选/取消由 onToggle 驱动。**行身点击恒为「打开项目」**（不兼勾选——兼了就在批量模式里进不去项目）。 */
function SortableProjectRow({
  p,
  disabled,
  dragging,
  selected,
  selectable,
  last,
  renderBody,
  renderActions,
  onClick,
  onToggle,
}: {
  p: ProjectRecord
  disabled: boolean
  dragging: boolean
  selected: boolean
  /** 「批量处理」开着时才渲染行首勾选框（用户口径 2026-10-04：不开就不该看见勾选框）。
   *  ⚠️ 行布局是 flex + `gap: 14px`，不渲染就自然不留空当，**不需要**配套的 CSS 位移补偿。 */
  selectable: boolean
  /** 列表最后一行：不画下面那条分隔线（卡片底边就是它的下沿） */
  last: boolean
  renderBody: (p: ProjectRecord) => ReactNode
  renderActions: (p: ProjectRecord) => ReactNode
  onClick: (p: ProjectRecord) => void
  onToggle: (id: string) => void
}) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id: p.id, disabled })
  const hidden = dragging && isDragging
  return (
    <div
      ref={setNodeRef}
      className={`project-row${hidden ? ' is-sorting' : ''}${selected ? ' selected' : ''}${last ? ' is-last' : ''}`}
      style={{
        // 被拖行隐藏时禁用位移：不可见节点的 transform 会让 dnd-kit 量到的 rect 偏移
        transform: hidden ? 'none' : CSS.Transform.toString(transform),
        transition,
        opacity: hidden ? 0 : undefined,
      }}
      data-id={p.id}
      role="button"
      tabIndex={0}
      {...(disabled ? {} : listeners)}
      onClick={() => onClick(p)}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !dragging) {
          e.preventDefault()
          onClick(p)
        }
      }}
    >
      {/* 勾选框**只在批量处理开着时**才在（用户口径 2026-10-04：不开着就不该看见它）。
          ⚠️ 三个 stopPropagation 不能去掉：拦掉 pointerdown 才不会起拖、拦掉 click 才不会导航。 */}
      {selectable && (
        <div
          className="project-row-check"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Checkbox checked={selected} onChange={() => onToggle(p.id)} />
        </div>
      )}
      {renderBody(p)}
      <div
        className="project-row-more"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        {renderActions(p)}
      </div>
    </div>
  )
}

/** 顶部说明里那排能力标签：**图标 + 文字**（裸文字标签看着单薄）。
 *  ⚠️ 六枚**一视同仁**（用户口径：AI 那条不要特殊）——别给某一枚单独上色。 */
const HERO_CAPS: { key: string; icon: React.ReactNode }[] = [
  { key: 'clean', icon: <ClearOutlined /> },
  { key: 'merge', icon: <MergeCellsOutlined /> },
  { key: 'calc', icon: <FunctionOutlined /> },
  { key: 'vba', icon: <CodeOutlined /> },
  { key: 'chart', icon: <BarChartOutlined /> },
  { key: 'convert', icon: <SwapOutlined /> },
  { key: 'chat', icon: <CommentOutlined /> },
]

export function ProjectsPage() {
  const { message, modal } = App.useApp()
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [loading, setLoading] = useState(true)
  /** 项目搜索关键字：按名称/描述即时过滤卡片 */
  const [keyword, setKeyword] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  /** 项目列表分页：页码与每页条数（关键字变化回第 1 页；行数/条数变化由 effect 回钳） */
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [editing, setEditing] = useState<ProjectRecord | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [createForm] = Form.useForm()
  const [renameForm] = Form.useForm()
  /** 项目列表拖拽排序（@dnd-kit）：activeDrag=被拖项目 id（非空=拖拽中，列表临时展开全量）；
   *  dragOrder=拖拽期间的全量工作序（指针越过一行即 arrayMove 让位），ref 镜像防事件闭包过期 */
  const [activeDrag, setActiveDrag] = useState<string | null>(null)
  const [dragOrder, setDragOrder] = useState<string[] | null>(null)
  const dragOrderRef = useRef<string[] | null>(null)
  /** 上一次让位目标 id：同一 over 连续触发时跳过（防让位后在行边界来回弹跳） */
  const lastOverRef = useRef<string | null>(null)
  const setDragOrderBoth = (ids: string[] | null) => {
    dragOrderRef.current = ids
    setDragOrder(ids)
  }
  /** 拖拽开始的 projects 快照：落库/回滚以它为准，避免拖拽中列表被刷新 */
  const projectsSnapRef = useRef<ProjectRecord[]>([])
  /** 真实拖拽结束时间戳：消解拖拽后紧跟的残余 click，避免误导航 */
  const dragEndedAtRef = useRef(0)
  /** 排序写库进行中 → 禁新拖拽，避免两个全量写交错 */
  const [savingOrder, setSavingOrder] = useState(false)
  const [resettingOrder, setResettingOrder] = useState(false)
  /** 批量模式（勾选多项目 批量备份到云端 / 批量删除）：开关；勾选集跨页/搜索持久；
   *  batchBusy=进行中的批量类型（禁用新操作与退出）；batchProgress=备份进度文案 */
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [batchBusy, setBatchBusy] = useState<'backup' | 'delete' | null>(null)
  const [batchProgress, setBatchProgress] = useState<string | null>(null)
  /** 卡片底部那条批量操作条是否浮着（由工具条那颗「批量处理」开关） */
  const [batchBar, setBatchBar] = useState(false)
  /** 拖拽幽灵（DragOverlay）宽度：与列表容器同宽，视觉不跳 */
  const [overlayW, setOverlayW] = useState<number | null>(null)
  /** 展开全量前的被拖行 viewport 顶：展开后把列表滚动对齐回它，避免视图跳到列表开头 */
  const preserveTopRef = useRef<number | null>(null)
  const preservedDragRef = useRef<string | null>(null)
  /** 列表滚动容器：每次渲染后按是否可滚同步右侧空隙 */
  const listBoxRef = useRef<HTMLDivElement | null>(null)
  /** 拖拽期列表尾部垫空（仅被抓行靠近列表尾部、容器滚动余量不足时给量）：保证展开全量后能把被抓行滚回原视口顶 */
  const dragSpacerRef = useRef<HTMLDivElement | null>(null)

  const load = useCallback(() => {
    listProjects()
      .then(setProjects)
      .catch(() => message.error(t('projects.load.failed')))
      .finally(() => setLoading(false))
  }, [message, t])

  useEffect(() => {
    load()
  }, [load])

  const handleCreate = async () => {
    let name: string
    let description: string | undefined
    try {
      ;({ name, description } = await createForm.validateFields())
    } catch {
      return // 校验失败（必填/查重红字已内联展示）：不发请求，弹窗保持打开
    }
    setCreating(true)
    try {
      const p = await createProject(name.trim(), description?.trim())
      message.success(t('projects.create.success'))
      setCreateOpen(false)
      createForm.resetFields()
      navigate(`/projects/${p.id}`)
    } catch (e) {
      message.error(t('projects.create.failed', { error: (e as Error).message }))
    } finally {
      setCreating(false)
    }
  }

  const handleRename = async () => {
    if (!editing) return
    let name: string
    try {
      ;({ name } = await renameForm.validateFields())
    } catch {
      return // 校验失败（必填/查重红字已内联展示）：不发请求，弹窗保持打开
    }
    setRenaming(true)
    try {
      await renameProject(editing.id, name.trim())
      message.success(t('projects.rename.success'))
      setEditing(null)
      load()
    } catch (e) {
      message.error(t('projects.rename.failed', { error: (e as Error).message }))
    } finally {
      setRenaming(false)
    }
  }

  const handleDelete = (p: ProjectRecord) => {
    modal.confirm({
      title: t('projects.delete.confirmTitle', { name: p.name }),
      content: t('projects.delete.confirmContent'),
      okText: t('projects.delete.confirmOk'),
      okType: 'danger',
      onOk: async () => {
        await deleteProject(p.id)
        message.success(t('projects.delete.success'))
        load()
      },
    })
  }

  /** 行单击：**恒为「打开项目」**，批量模式下也一样。勾选只走行首那个勾选框——
   *  让行身兼勾选的话，批量模式下就再也点不进项目了（用户口径）。
   *  拖拽（起/止都记时间戳）后紧跟的残余 click 400ms 内吞掉，避免误导航。 */
  const handleRowClick = (p: ProjectRecord) => {
    if (Date.now() - dragEndedAtRef.current < 400) return
    navigate(`/projects/${p.id}`)
  }

  /** 勾选/取消单个项目（批量写库进行中禁改） */
  const toggleSel = (id: string) => {
    if (batchBusy) return
    setSel((prev) => {
      const n = new Set(prev)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  }

  const handleResetOrder = () => {
    modal.confirm({
      title: t('projects.order.reset', { defaultValue: '恢复默认排序' }),
      content: t('projects.order.resetConfirm', { defaultValue: '将按最近更新时间重新排列项目，并清除你手动拖拽的顺序。确定恢复？' }),
      okText: t('projects.order.resetOk', { defaultValue: '恢复' }),
      onOk: async () => {
        setResettingOrder(true)
        try {
          await resetProjectsOrder()
          setProjects(await listProjects()) // 服务端已回纯 updatedAt 序
          setPage(1)
        } catch (e) {
          message.error((e as Error).message)
        } finally {
          setResettingOrder(false)
        }
      },
    })
  }

  // ---------- @dnd-kit 拖拽排序事件 ----------
  /** id → 项目 映射（行渲染 + DragOverlay 幽灵取数） */
  const byId = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])
  /** 激活约束 distance=6px：纯点击（不移动）不进入拖拽，行 onClick 正常导航 */
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))

  const onDragStart = (e: DragStartEvent) => {
    const id = String(e.active.id)
    projectsSnapRef.current = projects
    dragEndedAtRef.current = Date.now()
    // 展开前（此刻仍是分页视图）记录被拖行的 viewport 顶，供展开后对齐滚动
    const rowEl = [...document.querySelectorAll<HTMLElement>('.project-list .project-row')].find((el) => el.dataset.id === id)
    preserveTopRef.current = rowEl ? rowEl.getBoundingClientRect().top : null
    lastOverRef.current = null
    setActiveDrag(id)
    setDragOrderBoth(projects.map((p) => p.id)) // 拖住瞬间临时展开为全量、不分页
    // 幽灵与源行同宽：以真实行宽为准（列表容器右 padding/滚动条会让 clientWidth ≠ 行宽）
    setOverlayW(rowEl ? rowEl.offsetWidth : document.querySelector<HTMLElement>('.project-list')?.clientWidth ?? null)
  }

  /** 指针越过一行 → 把被拖 id 让位到该行（实时让位预览）。相邻/相同/同一目标重复跳过，避免抖动。 */
  const onDragOver = (e: DragOverEvent) => {
    const { active, over } = e
    if (!over) return
    const fromId = String(active.id)
    const overId = String(over.id)
    const cur = dragOrderRef.current
    if (!cur || fromId === overId) {
      lastOverRef.current = null
      return
    }
    const from = cur.indexOf(fromId)
    const to = cur.indexOf(overId)
    if (from < 0 || to < 0 || from === to) {
      lastOverRef.current = null
      return
    }
    if (overId === lastOverRef.current) return // 让位后 over 常短暂回到同一行：跳过，防来回弹跳
    lastOverRef.current = overId
    setDragOrderBoth(arrayMove(cur, from, to))
  }

  /** drop 提交：释放到列表外（over=null）= 取消、保留原序；否则乐观重排 → 写库（不 bump updatedAt）→ 落点翻页 */
  const onDragEnd = async (e: DragEndEvent) => {
    const { active, over } = e
    const did = String(active.id)
    let order = dragOrderRef.current
    const snap = projectsSnapRef.current
    dragEndedAtRef.current = Date.now()
    setActiveDrag(null)
    setDragOrderBoth(null)
    preservedDragRef.current = null
    lastOverRef.current = null
    if (!over || !order) return // 放空：取消，回到拖前序
    // 释放前的最终对齐：若被拖项还没让位到目标行相邻，补一次 arrayMove（顶/底边界在此归位到首/末）
    const fromIdx = order.indexOf(did)
    const toIdx = order.indexOf(String(over.id))
    if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) order = arrayMove(order, fromIdx, toIdx)
    const seq = order.map((id) => snap.find((p) => p.id === id)).filter((p): p is ProjectRecord => !!p)
    const prevIds = snap.map((p) => p.id)
    if (seq.length === prevIds.length && seq.every((p, i) => p.id === prevIds[i])) return // 拖回原位：无位移，不写库
    const prev = projects
    // 本地镜像 order（副本化）→ hasManualOrder 即时为真、重置按钮出现；失败回滚不受污染
    setProjects(seq.map((p, i) => ({ ...p, order: i })))
    setSavingOrder(true)
    try {
      await reorderProjects(seq.map((p) => p.id))
      const idx = seq.findIndex((p) => p.id === did)
      setPage(Math.min(Math.floor(idx / pageSize) + 1, Math.max(1, Math.ceil(seq.length / pageSize))))
    } catch (err) {
      setProjects(prev)
      message.error(t('projects.order.saveFailed', { defaultValue: '排序保存失败，已恢复原顺序', error: (err as Error).message }))
    } finally {
      setSavingOrder(false)
    }
  }

  /** 取消（Esc 等）：恢复拖拽开始前的顺序 */
  const onDragCancel = (_e: DragCancelEvent) => {
    dragEndedAtRef.current = Date.now()
    setActiveDrag(null)
    setDragOrderBoth(null)
    preservedDragRef.current = null
    lastOverRef.current = null
  }

  /** 行内容（真实行与 DragOverlay 幽灵共用；不含 ⋮ 菜单） */
  const renderBody = (p: ProjectRecord): ReactNode => (
    <>
      <span className="project-row-icon">
        <FolderOpenOutlined />
      </span>
      <div className="project-row-main">
        <Tooltip title={p.name}>
          <h3 className="project-row-title">{p.name}</h3>
        </Tooltip>
      </div>
      {/* 元信息：单行右聚（不换行、不截断），多语言长度差异只压缩标题区 → 各行始终一致 */}
      <div className="project-row-meta">
        <Tooltip title={t('projects.card.filesCount', { count: p.files.length })}>
          <span className="project-meta-item files">
            <FileTextOutlined />
            {t('projects.card.filesCount', { count: p.files.length })}
          </span>
        </Tooltip>
        <span className="project-meta-item time">
          <ClockCircleOutlined />
          {t('projects.card.updated', { time: dayjs(p.updatedAt).fromNow() })}
        </span>
      </div>
    </>
  )

  /** 行尾 ⋮ 下拉（重命名/云备份/删除）；抽函数供 SortableProjectRow 复用 */
  const renderActions = (p: ProjectRecord): ReactNode => (
    <Dropdown
      menu={{
        items: [
          {
            key: 'rename',
            icon: <EditOutlined />,
            label: t('projects.card.rename'),
            onClick: () => {
              setEditing(p)
              renameForm.setFieldsValue({ name: p.name })
            },
          },
          { type: 'divider' },
          {
            key: 'delete',
            icon: <DeleteOutlined />,
            label: t('sync.deleteLocal'),
            danger: true,
            onClick: () => handleDelete(p),
          },
        ],
      }}
      trigger={['click']}
    >
      <Button type="text" size="small" icon={<MoreOutlined />} />
    </Dropdown>
  )

  // ---------- 批量（本地项目列表勾选） ----------
  /** 批量删除（仅本地 = 归档，同单条删除语义）：确认弹窗点明云端备份不受影响；onOk 逐项目归档 */
  const handleBatchDelete = () => {
    const rows = [...sel].map((id) => byId.get(id)).filter((p): p is ProjectRecord => !!p)
    if (!rows.length) return
    const n = rows.length
    modal.confirm({
      title: t('projects.batch.deleteTitle', { defaultValue: '删除 {{count}} 个项目？', count: n }),
      content: t('projects.batch.deleteContent.local', {
        defaultValue: '所选 {{count}} 个项目将从列表移除，本地文件保留在磁盘。',
        count: n,
      }),
      okText: t('sync.deleteLocal'),
      okType: 'danger',
      onOk: async () => {
        setBatchBusy('delete')
        try {
          for (const r of rows) await deleteProject(r.id)
          message.success(t('projects.batch.deleteDone', { defaultValue: '已删除 {{count}} 个项目', count: n }))
          setSel(new Set())
          await load()
        } catch (e) {
          message.error((e as Error).message)
        } finally {
          setBatchBusy(null)
        }
      },
    })
  }

  /** 过滤后的项目：搜索关键字匹配名称或描述（大小写不敏感） */
  const kw = keyword.trim().toLowerCase()
  /** 拖拽排序开关：可拖 = ≥2 个、未搜索（搜索是临时子集，拖拽会与全量展开矛盾）、无写库/重置进行中。
   *  ⚠️ 勾选常驻之后**不再禁拖**：行首那个勾选框把 pointerdown 拦掉了，按它不会起拖。 */
  const dragging = activeDrag !== null
  const dragEnabled = projects.length > 1 && !kw && !savingOrder && !resettingOrder
  /** 已存在手动钉序 → 显示「恢复默认排序」入口 */
  const hasManualOrder = projects.some((p) => typeof p.order === 'number')
  const visibleProjects = kw
    ? projects.filter((p) => p.name.toLowerCase().includes(kw) || (p.description ?? '').toLowerCase().includes(kw))
    : projects

  /** 主列表分页：总数取过滤后结果；渲染用钳制页码避免删除/搜索后落空帧 */
  const projectsMaxPage = Math.max(1, Math.ceil(visibleProjects.length / pageSize))
  const projectsPage = Math.min(page, projectsMaxPage)
  const pagedProjects = visibleProjects.slice((projectsPage - 1) * pageSize, projectsPage * pageSize)
  /** 批量勾选全选态（按当前过滤集全量算，跨页）：全选 / 半选 / 未选 */
  const visibleIds = visibleProjects.map((p) => p.id)
  const selVisibleCount = visibleIds.filter((id) => sel.has(id)).length
  const allVisibleSelected = visibleIds.length > 0 && selVisibleCount === visibleIds.length
  const someVisibleSelected = selVisibleCount > 0
  /** 全选 / 取消全选当前过滤集（含其它页） */
  const toggleSelectVisible = () => {
    setSel((prev) => {
      const n = new Set(prev)
      if (allVisibleSelected) visibleIds.forEach((id) => n.delete(id))
      else visibleIds.forEach((id) => n.add(id))
      return n
    })
  }
  /** 拖拽中：按工作序渲染全量（跨页让位）；否则渲染当前分页切片 */
  const rowList = dragging
    ? (dragOrder ?? projects.map((p) => p.id)).map((id) => byId.get(id)).filter((p): p is ProjectRecord => !!p)
    : pagedProjects
  const sortIds = rowList.map((p) => p.id)
  // 数据/过滤/条数变化页码回钳（首帧 page=1 幂等）
  useEffect(() => {
    setPage((p) => Math.min(p, projectsMaxPage))
  }, [projectsMaxPage])
  // 项目清空（如批量删除删光）就把勾选与进度清掉——空态别卡在「已选 N 项」上
  // （原来这里还顺带「退出批量模式」，那个模式已经随「批量」按钮一起去掉了）
  useEffect(() => {
    if (projects.length === 0) {
      setSel(new Set())
      setBatchProgress(null)
    }
  }, [projects.length])
  // 数据变化后修剪勾选中已不存在的项目（单条删除/并发归档），避免批量计数与操作携带死 id
  useEffect(() => {
    setSel((prev) => {
      if (prev.size === 0) return prev
      const live = new Set(projects.map((p) => p.id))
      for (const id of prev) if (!live.has(id)) {
        const n = new Set([...prev].filter((x) => live.has(x)))
        return n
      }
      return prev
    })
  }, [projects])
  // 展开全量瞬间把滚动对齐回被拖行（每拖一次只跑一次）：分页视图滚到第 N 页时，全量展开会从第 1 行排起，
  // 被抓行的内容位=其全量绝对下标；要把行留在原视口顶，需滚 amount。行靠列表尾、容器余量不足时，
  // 先给列表尾部加等量垫空（.project-list 是唯一滚动祖先，可滚量=scrollHeight-clientHeight），再滚到位。
  // 用几何公式 s0 + rectTop - targetTop 推导，与当前 scrollTop 无关；与 dnd 内置补偿互斥（见 DndContext autoScroll）
  useLayoutEffect(() => {
    const list = listBoxRef.current
    const spacer = dragSpacerRef.current
    if (!dragging || !activeDrag) {
      preservedDragRef.current = null
      if (spacer) spacer.style.height = '0px'
      // 结束回切片后内容变矮，残留 scrollTop 可能超出可滚量导致空白：钳回
      if (list) {
        const m = list.scrollHeight - list.clientHeight
        if (list.scrollTop > m) list.scrollTop = m
      }
      return
    }
    if (preservedDragRef.current === activeDrag) return
    const targetTop = preserveTopRef.current
    if (targetTop == null) return
    preservedDragRef.current = activeDrag
    const el = [...document.querySelectorAll<HTMLElement>('.project-list .project-row')].find((n) => n.dataset.id === activeDrag)
    if (!el || !list) return
    const s0 = list.scrollTop
    const amount = Math.max(0, Math.round(s0 + el.getBoundingClientRect().top - targetTop))
    const available = list.scrollHeight - list.clientHeight
    const short = amount - available
    if (short > 0 && spacer) spacer.style.height = `${short}px`
    const finalMax = list.scrollHeight - list.clientHeight // 读一次强制重排，令垫空计入可滚量
    list.scrollTop = Math.max(0, Math.min(amount, finalMax))
  }, [dragging, activeDrag])

  // 仅当列表真正出现内部滚动时，右侧加 12px 空隙避开滚动条；无滚动条时行宽铺满，右缘与页头/工具条对齐。
  // 拖拽期列表被隐藏滚动条（见 .project-list.dragging），此空隙不加，宽度与未拖拽分页一致
  useLayoutEffect(() => {
    const el = listBoxRef.current
    if (!el) return
    if (dragging) {
      el.style.paddingRight = ''
      return
    }
    // 12px 之外还有卡片自己的 6px 内边距 ⇒ 合计 18，够让行躲开滚动条
    el.style.paddingRight = el.scrollHeight > el.clientHeight + 1 ? '18px' : ''
  })

  return (
    <div className="projects-page">
      {/* 说明（用户口径 2026-10-04）：**居中、大气**——一行大标题带出「能把什么交给它」，
          下面两行讲清「能做成什么 / 怎么改」，再一排带图标的能力标签收尾。
          ⚠️ 下面那块卡片一个字不动。 */}
      <div style={{ flexShrink: 0, textAlign: 'center', padding: '12px 0 24px' }}>
        <div style={{ fontSize: 22, fontWeight: 600, color: 'rgba(0,0,0,.88)', letterSpacing: '.3px' }}>
          {t('projects.hero.title')}
        </div>
        <div style={{ fontSize: 14, lineHeight: '24px', color: 'rgba(0,0,0,.5)', marginTop: 12 }}>
          {t('projects.hero.desc1')}
        </div>
        <div style={{ fontSize: 14, lineHeight: '24px', color: 'rgba(0,0,0,.5)' }}>
          {t('projects.hero.desc2')}
        </div>
        <div style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: 10, marginTop: 18 }}>
          {HERO_CAPS.map(({ key, icon }) => (
            <span
              key={key}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12.5,
                lineHeight: '28px',
                padding: '0 13px',
                borderRadius: 999,
                background: 'rgba(0,0,0,.04)',
                color: 'rgba(0,0,0,.65)',
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ display: 'inline-flex', fontSize: 13, color: 'rgba(0,0,0,.45)' }}>{icon}</span>
              {t(`projects.cap.${key}`)}
            </span>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="projects-state">
          <LogoLoading />
        </div>
      ) : projects.length === 0 ? (
        <div className="projects-state projects-state--empty" style={{ gap: 16 }}>
          <Empty description={t('projects.empty.description')} />
          <Button type="primary" size="large" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
            {t('projects.empty.create')}
          </Button>
        </div>
      ) : (
        <>
        <div className="project-toolbar">
          {/* 左端：标题（用户口径 2026-10-04：原来那几项——全选/已选/上传到云端/删除本地——
              从这一行撤掉，改成标题；那几件搬进卡片底部那条批量操作条） */}
          <span className="project-toolbar-title">{t('projects.title', { defaultValue: '我的项目' })}</span>
          {batchProgress && (
            <Typography.Text type="secondary" className="project-toolbar-progress" ellipsis={{ tooltip: batchProgress }}>
              {batchProgress}
            </Typography.Text>
          )}
          <Button
            type="text"
            size="small"
            icon={<SortAscendingOutlined />}
            loading={resettingOrder}
            disabled={!hasManualOrder || batchBusy !== null}
            onClick={handleResetOrder}
          >
            {t('projects.order.reset', { defaultValue: '恢复默认排序' })}
          </Button>
          {/* 批量处理：紧挨「恢复默认排序」，两者静止时**同一样式**（`type="text"`，普通文字、
              不是蓝链 ⇒ 不抢主操作）。⚠️ 文字按钮本身没有「按下」态，所以**开着时换 `link`**
              （主色）表示激活——不然开关两态长得一模一样（用户口径：「默认状态样式都不对」）。 */}
          <Button
            type={batchBar ? 'link' : 'text'}
            size="small"
            icon={<CheckSquareOutlined />}
            // 退出批量处理时**连勾选一起清掉**：勾选框随之消失，留着的话那些行会继续顶着
            // 选中底色（`.project-row.selected`），看起来毫无来由；再进来时也不该是上一轮的残留。
            // ⚠️ 副作用写在 updater **外面**：React 的 StrictMode 会把 updater 跑两遍。
            onClick={() => {
              if (batchBar) setSel(new Set())
              setBatchBar(!batchBar)
            }}
          >
            {t('projects.batch.enter', { defaultValue: '批量处理' })}
          </Button>
          {/* 这一行的**右端**：页头那三个动作挪下来（用户口径：与批量同一行、靠右） */}
          <span className="project-toolbar-spacer" />
          <div className="project-toolbar-actions">
            <Input
              allowClear
              prefix={<SearchOutlined style={{ color: '#bfbfbf' }} />}
              placeholder={t('projects.search', { defaultValue: '搜索项目' })}
              style={{ width: 220 }}
              value={keyword}
              onChange={(e) => {
                setKeyword(e.target.value)
                setPage(1)
              }}
            />
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
              {t('projects.new.button')}
            </Button>
          </div>
        </div>
        {visibleProjects.length === 0 ? (
          <div className="projects-state projects-state--empty">
            <Empty description={t('projects.empty.search', { defaultValue: '没有找到匹配「{{keyword}}」的项目', keyword: keyword.trim() })} />
          </div>
        ) : (
        <>
        {/* 这一层只为给底部那条操作条当地标（`absolute` 才浮得住、不跟着列表滚） */}
        <div className="project-list-wrap">
        <div ref={listBoxRef} className={`project-list${dragging ? ' dragging' : ''}${batchBar ? ' with-bar' : ''}`}>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
            // 展开全量的滚动对齐由下方 useLayoutEffect 单次负责（含尾部垫空扩容），关掉 dnd 内置布局漂移补偿避免抢先/截断
            autoScroll={{ layoutShiftCompensation: false }}
            onDragStart={onDragStart}
            onDragOver={onDragOver}
            onDragEnd={onDragEnd}
            onDragCancel={onDragCancel}
          >
            <SortableContext items={sortIds} strategy={verticalListSortingStrategy}>
              {rowList.map((p, i) => (
                <SortableProjectRow
                  key={p.id}
                  p={p}
                  last={i === rowList.length - 1}
                  disabled={!dragEnabled}
                  dragging={dragging}
                  selected={sel.has(p.id)}
                  selectable={batchBar}
                  renderBody={renderBody}
                  renderActions={renderActions}
                  onClick={handleRowClick}
                  onToggle={toggleSel}
                />
              ))}
            </SortableContext>
            <DragOverlay dropAnimation={null} style={{ width: overlayW ?? undefined, zIndex: 1200 }}>
              {activeDrag
                ? (() => {
                    const ap = byId.get(activeDrag)
                    return ap ? <div className="project-row project-row-ghost">{renderBody(ap)}</div> : null
                  })()
                : null}
            </DragOverlay>
          </DndContext>
          {/* 拖拽期滚动余量扩容垫块：平时 0 高，需要时由对齐 effect 给量（见 dragSpacerRef） */}
          <div ref={dragSpacerRef} aria-hidden style={{ height: 0, flexShrink: 0 }} />
        </div>
        {/* 批量操作条：点「批量处理」才浮出来，钉在这张卡的底部 */}
        {batchBar && (
          <div className="project-batch-bar">
            {/* 连勾选框也包成同款胶囊：一行三颗看起来才是一套 */}
            <span className="project-batch-check">
              <Checkbox
                checked={allVisibleSelected}
                indeterminate={!allVisibleSelected && someVisibleSelected}
                disabled={batchBusy !== null}
                onChange={toggleSelectVisible}
              >
                {t('projects.batch.selectAll', { defaultValue: '全选' })}
              </Checkbox>
            </span>
            <Button
              size="small"
              type="text"
              danger
              icon={<DeleteOutlined />}
              loading={batchBusy === 'delete'}
              disabled={sel.size === 0 || batchBusy !== null}
              onClick={handleBatchDelete}
            >
              {t('sync.deleteLocal')}
            </Button>
          </div>
        )}
        </div>
        {!dragging && (
        <div className="projects-pager">
          {/* 云端备份：从工具条挪到分页这一行，**紧挨左边那句「第 N / M 页 · 共 X 个项目」**，
              用**主色系**的链接样式（用户口径）。就排在 Pagination 前面 ⇒ 天生贴着那句话，
              不用定位。 */}
          {/* 分页「中等」：antd 只给 default / small 两档（实测 36 / 27）。
              原来那档 36 偏大，调成 small(27)——与工具条里那些控件同一高度。 */}
          <Pagination
            size="small"
            current={projectsPage}
            pageSize={pageSize}
            total={visibleProjects.length}
            showSizeChanger
            pageSizeOptions={[10, 20, 50]}
            showTotal={(total) =>
              t('projects.pagerTotal', {
                defaultValue: '第 {{page}} / {{max}} 页 · 共 {{count}} 个项目',
                page: projectsPage,
                max: projectsMaxPage,
                count: total,
              })
            }
            onChange={(p, ps) => {
              if (ps !== pageSize) {
                setPageSize(ps)
                setPage(1)
              } else {
                setPage(p)
              }
            }}
          />
        </div>
        )}
        </>
        )}
        </>
      )}

      <Modal
        title={t('projects.create.title')}
        open={createOpen}
        onOk={handleCreate}
        onCancel={() => setCreateOpen(false)}
        okText={t('projects.create.ok')}
        confirmLoading={creating}
        destroyOnHidden
      >
        <Form form={createForm} layout="vertical" style={{ marginTop: 8 }}>
          <Form.Item
            name="name"
            label={t('projects.nameLabel')}
            rules={[
              { required: true, message: t('projects.nameRequired') },
              {
                validator: (_: unknown, value?: string) => {
                  const nm = value?.trim() ?? ''
                  const dup = projects.some((p) => p.name === nm && p.id !== editing?.id)
                  return dup ? Promise.reject(new Error(localMessage('PROJECT.DUP_NAME'))) : Promise.resolve()
                },
              },
            ]}
          >
            <Input placeholder={t('projects.create.namePlaceholder')} maxLength={60} />
          </Form.Item>
          <Form.Item name="description" label={t('projects.create.descLabel')}>
            <Input.TextArea placeholder={t('projects.create.descPlaceholder')} rows={2} maxLength={200} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t('projects.rename.title')}
        open={!!editing}
        onOk={handleRename}
        onCancel={() => setEditing(null)}
        okText={t('projects.rename.ok')}
        confirmLoading={renaming}
        destroyOnHidden
      >
        <Form form={renameForm} layout="vertical" style={{ marginTop: 8 }}>
          <Form.Item
            name="name"
            label={t('projects.nameLabel')}
            rules={[
              { required: true, message: t('projects.nameRequired') },
              {
                validator: (_: unknown, value?: string) => {
                  const nm = value?.trim() ?? ''
                  const dup = projects.some((p) => p.name === nm && p.id !== editing?.id)
                  return dup ? Promise.reject(new Error(localMessage('PROJECT.DUP_NAME'))) : Promise.resolve()
                },
              },
            ]}
          >
            <Input maxLength={60} />
          </Form.Item>
        </Form>
      </Modal>

    </div>
  )
}
