import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Checkbox, Empty, Input, Modal, Spin, Tooltip, Tree } from 'antd'
import { FolderOutlined, SearchOutlined } from '@ant-design/icons'
import type { ProjectFileItem, ProjectGroup } from '@gongweidazi/local-api'
import { buildFileTree, pruneFileTree, type FileTreeNode } from '../lib/fileTree'
import { FileKindIcon, fileKindLabel } from './FileKindIcon'
import { useTranslation } from 'react-i18next'
import { i18n } from '../i18n'

/** 字节数格式化：B/KB/MB */
function fmtBytes(bytes?: number): string {
  if (bytes == null) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 分组内可选文件数（树中文件节点数） */
function countFiles(node: FileTreeNode): number {
  if (node.data?.kind === 'file') return 1
  return (node.children ?? []).reduce((s, c) => s + countFiles(c), 0)
}

/** 树里所有分组节点的 key（默认展开/全部折叠共用一处口径） */
function collectGroupKeys(nodes: FileTreeNode[]): string[] {
  const keys: string[] = []
  for (const n of nodes) {
    if (n.data?.kind !== 'group') continue
    keys.push(n.key)
    keys.push(...collectGroupKeys(n.children ?? []))
  }
  return keys
}

interface FilePickerModalProps {
  open: boolean
  title: string
  /** single=单选（点行选中）；multiple=多选（勾文件/勾整目录级联三态） */
  mode: 'single' | 'multiple'
  /** 可选项（调用方已过滤，如模板候选=项目文件−处理文件−当前模板） */
  candidates: ProjectFileItem[]
  /** 项目分组（与左侧树同构的分组树） */
  groups: ProjectGroup[]
  /** 打开时种子选择（已选文件 id；模板传当前模板 id） */
  pickedIds: string[]
  searchPlaceholder?: string
  /** candidates 为空时（非搜索）的空态文案 */
  emptyText?: string
  /** candidates 还在路上：先转圈，别把「还没拉到」说成「没有」 */
  loading?: boolean
  /** 确认按钮转圈（单选时调用方要异步导入数据集，行里挂不下进度） */
  confirmLoading?: boolean
  /** 弹层挂载点。默认 `document.body`；调用方在全屏容器里时须改挂全屏元素（见 `lib/overlay-container`） */
  getContainer?: () => HTMLElement
  /** 左下角那颗「清除」：**解绑**当前选择（调用方自己定义语义）。不给就不渲染——只用得多选的那个
   *  入口（AI 面板）没有「清除」这件事，勾掉勾选本来就是一键。 */
  onClear?: () => void
  onConfirm: (ids: string[]) => void
  onCancel: () => void
}

/** 通用文件选择弹窗：分组树 + 搜索 + 折叠/展开；单选/多选按钮统一在行首（左侧）。
 *  多选用 antd Tree checkable（勾分组=级联选中全部子孙文件，自带三态），单选用左侧圆点。 */
export function FilePickerModal({
  open,
  title,
  mode,
  candidates,
  groups,
  pickedIds,
  searchPlaceholder = i18n.t('picker.search.placeholder'),
  emptyText = i18n.t('picker.empty.text'),
  loading = false,
  confirmLoading = false,
  getContainer,
  onClear,
  onConfirm,
  onCancel,
}: FilePickerModalProps) {
  const { t } = useTranslation()
  const [keyword, setKeyword] = useState('')
  /** 多选：antd Tree checkedKeys（含 g: 分组 key；确认时过滤出 f: 文件 id） */
  const [checkedKeys, setCheckedKeys] = useState<string[]>([])
  /** 单选：当前选中文件 id */
  const [pickedId, setPickedId] = useState<string | null>(null)
  /** 分组展开 key（默认全展开，支持逐组折叠/展开） */
  const [expandedKeys, setExpandedKeys] = useState<string[]>([])
  /** 树的滚动容器（开框定位到已选中项用，见下面那个 effect） */
  const listRef = useRef<HTMLDivElement>(null)
  /** 打开时种下的选中项，摊平成一个字符串好比较（两个模式口径不同，见下） */
  const seedKey = mode === 'single' ? (pickedIds[0] ?? '') : [...pickedIds].sort().join(',')
  /** 当前选中项，口径与 `seedKey` 一致。每帧现读：rAF 回调拿不到新闭包 */
  const liveRef = useRef('')
  liveRef.current =
    mode === 'single'
      ? (pickedId ?? '')
      : checkedKeys.filter((k) => k.startsWith('f:')).map((k) => k.slice(2)).sort().join(',')

  // 打开时清搜索。与种子选择**分开两条 effect**：种子会在框开着的时候再种一次（见下），
  // 那种重复不该顺手把用户已经敲进搜索框的字抹掉。
  useEffect(() => {
    if (!open) return
    setKeyword('')
  }, [open])

  /** 种子选择。**盯 `seedKey` 而不是 `open`**：候选可能是异步到的（设计器点了「添加数据源」才去
   *  拉项目清单），开框那一帧 `pickedIds` 还是空的——只在 `open` 翻真时种一次的话，等清单到了这一轮
   *  已经错过，框里一个勾都没有。
   *
   *  种子内容没变时这条不重跑，所以用户自己勾的那些不会被抹掉：`seedKey` 由**入参**算出，与
   *  `checkedKeys` 无关（AI 面板那种开框前就已经选好的，全程只种这一次）。 */
  useEffect(() => {
    if (!open) return
    setCheckedKeys(pickedIds.map((id) => `f:${id}`))
    setPickedId(pickedIds[0] ?? null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, seedKey])

  /** 分组默认全展开。**单独一个 effect**：候选可能是异步到的（设计器点击后才去拉项目清单），
   *  跟着 `open` 那次跑的时候树还是空的，一个分组键都收不到，框一开就是全收着的。
   *  只补「第一次拿到树」那一次，之后展开/折叠全听用户的；关框时复位，下次开还是全展开。 */
  const expandedOnce = useRef(false)
  useEffect(() => {
    if (!open) {
      expandedOnce.current = false
      return
    }
    if (expandedOnce.current) return
    const keys = collectGroupKeys(buildFileTree(groups, candidates))
    if (keys.length === 0) return
    expandedOnce.current = true
    setExpandedKeys(keys)
  }, [open, groups, candidates])

  /** 选择树：buildFileTree + 剪掉 __empty__ 占位节点（选择器无拖拽需求，空分组剔除）。
   *  剪法在 `lib/fileTree.pruneFileTree`——关联那两只下拉读的是同一份。 */
  const tree = useMemo(
    () => pruneFileTree(buildFileTree(groups, candidates, keyword)),
    [groups, candidates, keyword],
  )

  const groupKeys = useMemo(() => collectGroupKeys(tree), [tree])
  const allExpanded = groupKeys.length > 0 && groupKeys.every((k) => expandedKeys.includes(k))

  /** 开框时把**已选中的第一项**滚进视野。列表可以很长，当前选中的那份很可能在框外，
   *  一开框先给人一屏无关的文件等于白开一次。用户自己滚过之后别跟他抢。
   *
   *  自己算偏移而不是 `scrollIntoView`：后者连祖先一起滚，会把弹窗背后的页面也拽一下。
   *
   *  三个「等一下」的理由：
   *  1. `open` 翻成 true 的那一次提交里弹窗内容还没挂上（rc-dialog 等动画状态起来才渲染 children），
   *     此刻既没有滚动盒也没有选中的行；
   *  2. 关框动画没走完就又开时，DOM 里还挂着上一次的选中、`scrollTop` 也可能被整块换掉，
   *     所以等**种子落进 state**再滚（`liveRef` 与 `seedKey` 对齐才说明这一轮的选择已经渲染出来了），
   *     并且记的是**滚过的那只盒子**（DOM 节点）而不是「这一次开框」：盒子换了就重滚一次；
   *  3. 内容刚挂上时还没排布、开合动画又是 `transform: scale`，那会儿量出来的偏移是错的，
   *     所以还要等几何量落定（见下）。
   *  逐个 rAF 试到看得见为止，试满 40 帧（约 0.6s）就放弃——那时要么本来就没选中什么，
   *  要么列表压根是空的。没滚成时每帧只多两次字符串比较。 */
  const scrolledBox = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) {
      scrolledBox.current = null
      return
    }
    let tries = 0
    let raf = 0
    const attempt = () => {
      const box = listRef.current
      if (box && box !== scrolledBox.current && liveRef.current === seedKey) {
        const b = box.getBoundingClientRect()
        // 开合动画是 `transform: scale`——缩放期间 rect 是缩过的、内容还没排布时高度干脆是 0，
        // 按它算出来的偏移要么偏要么是 0（滚了等于没滚，还白白把这次机会用掉）。两种都等下一帧：
        // 缩放时 rect 高度对不上布局高度，这个比较正好把它们都挡在外面。
        if (b.height > 0 && Math.abs(b.height - box.offsetHeight) < 1) {
          const row =
            box.querySelector('.ant-tree-treenode-selected') ??
            box.querySelector('.ant-tree-checkbox-checked')?.closest('.ant-tree-treenode') ??
            null
          if (row) {
            scrolledBox.current = box
            const r = row.getBoundingClientRect()
            box.scrollTop += r.top - b.top - (b.height - r.height) / 2
          }
        }
      }
      if (++tries < 40) raf = requestAnimationFrame(attempt)
    }
    raf = requestAnimationFrame(attempt)
    return () => cancelAnimationFrame(raf)
  }, [open, tree, seedKey])

  /** 多选确认：从 checkedKeys 过滤出 f: 前缀的真实文件 id */
  const checkedFileCount = useMemo(
    () => checkedKeys.filter((k) => k.startsWith('f:') && !k.startsWith('f:__empty__')).length,
    [checkedKeys],
  )
  /** 树中当前可勾选的文件 id（全选/反选用；随搜索过滤） */
  const treeFileIds = useMemo(() => {
    const ids: string[] = []
    const walk = (nodes: FileTreeNode[]) => {
      for (const n of nodes) {
        if (n.data?.kind === 'file') ids.push(n.data.id)
        else walk(n.children ?? [])
      }
    }
    walk(tree)
    return ids
  }, [tree])
  const allChecked = treeFileIds.length > 0 && treeFileIds.every((id) => checkedKeys.includes(`f:${id}`))
  const someChecked = checkedFileCount > 0 && !allChecked
  const toggleSelectAll = () => {
    if (allChecked) setCheckedKeys([])
    else setCheckedKeys(treeFileIds.map((id) => `f:${id}`))
  }
  /** 🔴 **勾选要按「树上现在有什么」补回来**：搜索会把没匹配的节点从 `treeData` 里摘掉，
   *  而 rc-tree 的 `onCheck` 回的是一份**按当前树算出来**的集合 —— 被过滤掉的那些**当场丢**。
   *  症状是「搜一个勾一个」：勾了 A、再搜 B 勾上，回来发现只剩 B（多选里正是这么用的）。
   *  所以把「不在当前树上的那些 `f:` 键」原样保留。 */
  const onCheckKeys = (keys: string[]) => {
    const inTree = new Set([...treeFileIds.map((id) => `f:${id}`), ...groupKeys])
    const kept = checkedKeys.filter((k) => k.startsWith('f:') && !inTree.has(k))
    setCheckedKeys([...kept, ...keys])
  }
  const confirm = () => {
    if (mode === 'single') {
      if (pickedId) onConfirm([pickedId])
      return
    }
    onConfirm(checkedKeys.filter((k) => k.startsWith('f:') && !k.startsWith('f:__empty__')).map((k) => k.slice(2)))
  }

  return (
    <Modal
      title={title}
      open={open}
      onCancel={onCancel}
      width={560}
      getContainer={getContainer}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {mode === 'multiple' && treeFileIds.length > 0 && (
            <Checkbox checked={allChecked} indeterminate={someChecked} onChange={toggleSelectAll}>
              {allChecked ? t('picker.invert') : t('picker.selectAll')}
            </Checkbox>
          )}
          {/* 选了才有得清：没选中任何一项时它是灰的（那份「没选」就是当前状态本身，不是待清除的东西） */}
          {onClear && (
            <Button danger disabled={!pickedId} onClick={onClear}>
              {t('picker.clear')}
            </Button>
          )}
          <div style={{ flex: 1 }} />
          <Button onClick={onCancel}>{t('picker.cancel')}</Button>
          <Button
            type="primary"
            loading={confirmLoading}
            disabled={mode === 'single' ? !pickedId : checkedFileCount === 0}
            onClick={confirm}
          >
            {mode === 'single' ? t('picker.confirm') : t('picker.confirm.count', { count: checkedFileCount })}
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <Input
          placeholder={searchPlaceholder}
          allowClear
          size="small"
          prefix={<SearchOutlined />}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ flex: 1 }}
        />
        {groupKeys.length > 0 && (
          <Button size="small" onClick={() => setExpandedKeys(allExpanded ? [] : groupKeys)}>
            {allExpanded ? t('picker.collapseAll') : t('picker.expandAll')}
          </Button>
        )}
      </div>
      {loading ? (
        <div style={{ padding: 24, textAlign: 'center' }}>
          <Spin size="small" />
        </div>
      ) : tree.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={keyword ? t('picker.search.noResult', { keyword }) : emptyText}
        />
      ) : (
        <div ref={listRef} style={{ maxHeight: 360, overflow: 'auto' }}>
          <Tree
            treeData={tree}
            blockNode
            // 点整行就能展开/折叠分组：只有左边那枚小三角太难点，而这一行除了分组名什么也没有。
            // rc-tree 的 `triggerExpandActionExpand` 对叶子直接 return，所以文件行还是纯选中。
            expandAction="click"
            expandedKeys={expandedKeys}
            onExpand={(keys) => setExpandedKeys(keys.map(String))}
            checkable={mode === 'multiple'}
            checkedKeys={mode === 'multiple' ? checkedKeys : undefined}
            onCheck={
              mode === 'multiple'
                ? (keys) => onCheckKeys((Array.isArray(keys) ? keys : keys.checked).map(String))
                : undefined
            }
            selectedKeys={mode === 'single' ? (pickedId ? [`f:${pickedId}`] : []) : undefined}
            onSelect={mode === 'single' ? (_, info) => {
              const n = info.node as FileTreeNode
              if (n.data?.kind === 'file' && n.data.id !== '__empty__') setPickedId(n.data.id)
            } : undefined}
            titleRender={(node) => {
              const n = node as FileTreeNode
              const d = n.data
              if (d.kind === 'group') {
                return (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, width: '100%', fontSize: 13 }}>
                    <FolderOutlined style={{ color: '#86909c', fontSize: 14 }} />
                    <span style={{ color: '#1f2329' }}>{d.group?.name}</span>
                    <span style={{ flex: 1 }} />
                    <span style={{ fontSize: 12, color: '#b0b6bf', whiteSpace: 'nowrap' }}>{countFiles(n)}</span>
                  </span>
                )
              }
              if (d.id === '__empty__') return null
              const f = d.file!
              return (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, width: '100%' }}>
                  {mode === 'single' && (
                    <span
                      style={{
                        width: 14,
                        height: 14,
                        borderRadius: '50%',
                        border: pickedId === f.id ? '4px solid #1677ff' : '1px solid #d9d9d9',
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <FileKindIcon kind={f.kind} size={16} />
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', display: 'flex', alignItems: 'center' }}>
                    <Tooltip title={f.name}>
                      <span
                        style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13, color: '#1f2329' }}
                      >
                        {f.name}
                      </span>
                    </Tooltip>
                  </span>
                  <span style={{ fontSize: 12, color: '#86909c', whiteSpace: 'nowrap' }}>{fileKindLabel(f.kind)}</span>
                  <span style={{ fontSize: 12, color: '#b0b6bf', whiteSpace: 'nowrap' }}>{fmtBytes(f.size)}</span>
                </span>
              )
            }}
          />
        </div>
      )}
    </Modal>
  )
}
