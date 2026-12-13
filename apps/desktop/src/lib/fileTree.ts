import type { TreeDataNode } from 'antd'
import type { ProjectFileItem, ProjectGroup } from '@gongweidazi/local-api'

/** 分组的目录链（不含项目名/文件名）：逐级向上取祖先分组名，/ 拼接（A/B）；无分组返回空串。
 *  树里的「分组即路径」，分享/云操作按此链标识文件所属目录。 */
export function groupChainOf(groupId: string | undefined, groups: ProjectGroup[]): string {
  if (!groupId) return ''
  const byId = new Map(groups.map((g) => [g.id, g]))
  const parts: string[] = []
  let cur: ProjectGroup | undefined = byId.get(groupId)
  while (cur) {
    parts.unshift(cur.name)
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return parts.join('/')
}

/** antd Tree 节点数据：data 持有原始文件/分组引用；key 用 f:/g: 前缀区分 */
export interface FileTreeNode extends TreeDataNode {
  key: string
  data: { kind: 'file' | 'group'; id: string; file?: ProjectFileItem; group?: ProjectGroup }
  children?: FileTreeNode[]
}

/** 按 order 混合排序直系子项（文件+分组）；无 order 文件在前 */
export function sortedChildren(parentId: string | undefined, groups: ProjectGroup[], files: ProjectFileItem[]): { kind: 'file' | 'group'; ref: ProjectFileItem | ProjectGroup }[] {
  const groupIds = new Set(groups.map((g) => g.id))
  const directFiles = files
    .filter((f) => {
      const g = f.group || undefined
      if (parentId === undefined) {
        // 根级：无分组 或 分组不存在（孤儿分组引用 → 归根显示，避免「文件存在但树里看不见」）
        return g === undefined || !groupIds.has(g)
      }
      return g === parentId
    })
    .map((f) => ({ kind: 'file' as const, ref: f as ProjectFileItem, order: f.order }))
  const directGroups = groups
    .filter((g) => (g.parentId ?? undefined) === parentId)
    .map((g) => ({ kind: 'group' as const, ref: g as ProjectGroup, order: g.order }))
  const all = [...directFiles, ...directGroups]
  all.sort((a, b) => {
    const ao = a.order ?? Number.MAX_SAFE_INTEGER
    const bo = b.order ?? Number.MAX_SAFE_INTEGER
    if (ao !== bo) return ao - bo
    if (a.kind !== b.kind) return a.kind === 'file' ? -1 : 1
    return 0
  })
  return all.map(({ kind, ref }) => ({ kind, ref }))
}

/** 剪掉占位节点：`__empty__` 那个空分组占位，以及因此变空的分组整条去掉。
 *
 *  **只给「挑文件」那几个选择器用**（加数据源、关联的主表/关联表）：那里一行要么是分组、
 *  要么是能挑的文件，空分组是个点不动的死行。项目文件树那面**不能剪**——空分组正是拖入的目标，
 *  也正是 `buildFileTree` 造那个占位的理由。 */
export function pruneFileTree(nodes: FileTreeNode[]): FileTreeNode[] {
  return nodes.flatMap((n) => {
    if (n.data.kind === 'file') return n.data.id === '__empty__' ? [] : [n]
    const children = pruneFileTree(n.children ?? [])
    return children.length ? [{ ...n, children }] : []
  })
}

/** 构建 antd Tree 数据：根级 = 无 group 文件 + 根级分组，递归混合排序；keyword 时只保留命中的文件及其祖先路径
 *
 *  ⚠️ 每个节点都显式给 `title: ''` —— 不给的话 rc-tree 用**它自己的缺省值 `'---'`**
 *  （`rc-tree/es/TreeNode.js` 的 `defaultTitle`），那三个短横会变成行上的**原生 tooltip**：
 *  鼠标一划过任意一行，灰框里就蹦出「---」（用户口径 2026-10-08：「条目鼠标hover会显示---」，
 *  指着要删的就是它）。空串的 `title` 浏览器**不弹**提示，而名字本来就有自己的 `Tooltip`。 */
const NO_NATIVE_TITLE = { title: '' } as const

export function buildFileTree(groups: ProjectGroup[], files: ProjectFileItem[], keyword?: string): FileTreeNode[] {
  const kw = keyword?.trim().toLowerCase()
  // 命中的文件 id 集合（用于搜索过滤时保留祖先分组）
  const hitIds = new Set<string>()
  if (kw) {
    for (const f of files) {
      if (f.name.toLowerCase().includes(kw)) hitIds.add(f.id)
    }
  }
  const build = (parentId: string | undefined): FileTreeNode[] =>
    sortedChildren(parentId, groups, files).flatMap<FileTreeNode>(({ kind, ref }) => {
      if (kind === 'file') {
        const f = ref as ProjectFileItem
        // 搜索时过滤掉非命中文件
        if (kw && !hitIds.has(f.id)) return []
        return [{ ...NO_NATIVE_TITLE, key: `f:${f.id}`, isLeaf: true, data: { kind: 'file', id: f.id, file: f } }]
      }
      const g = ref as ProjectGroup
      const kids = build(g.id)
      // 搜索时：分组下无命中子项则裁剪
      if (kw && kids.length === 0) return []
      return [{
        ...NO_NATIVE_TITLE,
        key: `g:${g.id}`,
        // 分组恒可展开（即使空）：rc-tree 空 children 会视为 leaf，导致无法拖入
        isLeaf: false,
        data: { kind: 'group', id: g.id, group: g },
        children: kids.length > 0 ? kids : [{ ...NO_NATIVE_TITLE, key: `ph:${g.id}`, isLeaf: true, data: { kind: 'file', id: '__empty__' } }],
      }]
    })
  return build(undefined)
}
