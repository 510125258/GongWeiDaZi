/** 「关联另一张表」：在界面上配出一条 `ReportSource.join`（`docs/REPORT-CAPABILITY-GAPS-PLAN.md`
 *  §4 的 A1.4）。配出来的东西**就是文档里那个字段**——加一份带关联的源 = 多一张能查、能画卡片的表。
 *
 *  五步，与方案里那张图逐行对齐：**主表（文件 → 表）→ 关联表（文件 → 表）→ 关联键（可加多组）
 *  → 关联方式（左 / 内）→ 预览（主表 N 行 → 关联后 M 行）**。
 *
 *  三件事值得写下来：
 *
 *  1. **预览那一行是这一条的重点**。多对多放大必须在**配的时候**就看得见——`10,240 → 328,401`
 *     这行字比任何报错都管用。它走的是 sidecar `dataset_inspect` 新加的那个 `join` 入参：
 *     **一次查询，不物化、不落盘**（`datasets._inspect_joined` 现造一张临时视图、把视图的画像
 *     回出来），所以它同时也是「这条关联建不建得出来」的**唯一**判据。设计器右栏那一行
 *     （A1.6）读的是**同一个调用**的结果，不是第二条取数路。
 *  2. **两边都按文件选、当场导入**。协议里 `with` 要的是 `datasetId`，而作者手上只有文件——
 *     于是这里照 `commitSources` 那条老路走一遍 `importDataset`（幂等：文件没改过就是同一个
 *     数据集）。**这也让「关联表还没导入」这一档不存在了**：没有「先导入再来配」这一步，
 *     自然也没有那句置灰的说明；导入失败照实显示（见下）。
 *  3. **UI 只做提示、不做判断**（A1.4 的风险条）。这里不判「列名合不合得上」「行数超没超」
 *     ——那两件事的判据都在 sidecar（`apply_join` 的 `UNKNOWN_COLUMN` / `JOIN_TOO_LARGE`），
 *     界面只把 `ok:false` 那句话**原样**摆出来。在这里再判一遍就是同一件事的第二份实现，
 *     它漂掉的样子是「界面说可以、导出被拒」。
 *
 *  关联键的两个下拉**复用已有的字段清单**（`fieldsOfInspect`，与设计器右栏那些选字段的地方
 *  同一个出处），**不开第二套选择器**。选出来的 `right` 是**右表的物理列名**——不带 `·` 前缀：
 *  前缀只加在视图的列名上（`with_` 那半边视图的 `SELECT`），`on` 写的始终是两张物理表里的列。
 *
 *  **两只文件下拉是树状的**（2026-09-26）：从前是 `Select` + `options=[文件名]` 的平铺清单，
 *  分组在项目里是真实存在的（左侧目录树），平铺之后同一棵树里的两个 `订单.xlsx` 分不出谁是谁。
 *  现在走 `TreeSelect` + `buildFileTree`——与「添加数据源」那只选择器**同一棵树、同一套剪法**
 *  （`pruneFileTree`），只是收在下拉里。锚点仍是**文件**，表名仍由下面那颗下拉选：把表名也做成
 *  树的第二级就得在展开时替每份文件导一遍数据集（`dataset_import` **每次都真重导**，见它自己的
 *  注释），为了省一次点击换每次展开一串重导，不划算。
 *
 *  **「改」这条路由 `initial` 承担**（2026-09-26，右栏那一行的「编辑」）：打开时按它预填两个
 *  侧栏、并**锁死主表**——主表就是被改的那份源自己（`dataSources[].id` 与它的 `(datasetId, sheet)`
 *  绑在一起），在这里换掉它等于把这条关联挪到另一份源上，而那件事该由「删了重配」做（卡片会不会
 *  跟着走、旧源上那条关联怎么办，都不该在一次下拉里悄悄发生）。右表的 `datasetId` 是**已知**的
 *  （就写在 `join.with` 里），所以那两栏（表名、列清单、键、预览）全都是预填好的；只有「按文件选」
 *  那一格空着——**文件 id 反推不出来**（`datasetId` 是源文件相对路径的哈希，那是 sidecar 的算法，
 *  见 `datasets._dataset_id_for`：这里唯一的算法出处），所以那一格**显示的就是当前这张表的名字**
 *  （2026-09-26 起——从前是个灰占位符「当前：客户」，读起来像没填，用户要求直接显示）。不动它
 *  就一个字都不变。
 *
 *  **一只弹窗永远只配一条关联**（2026-09-26，链；见 `docs/REPORT-CAPABILITY-GAPS-PLAN.md` §21）：
 *  右栏那条链上一枚卡片配一条，弹窗本身一个字不改——这一版之前它就是这个样子，而「一条一条配」
 *  正是作者在屏幕上做得下去的那种配法（一次配一条，配完看得见行数、改得动、删得掉）。
 *  **条数不设上限**（同一天晚些时候用户拍）之后这里也没多出别的事：接不接得下去由**行数**说话，
 *  而那句话本来就在脚上（预览读数）。
 *
 *  **标题只说这是哪一种窗口**（2026-09-26 深夜用户：「编辑窗口中标题应该为编辑关联，将后面的关联
 *  关系移到内容区居中」）：这条关联**是哪几张表**从标题里搬进内容区，在顶上居中摆一条
 *  （`JoinChainLine`，与只读的「查看关联」窗同一处给）——标题栏是恒宽的，链一长就把那句话说残了。
 *  真源在那份表名该谁摆的注释（`editTables` 那一段）。
 *
 *  多出来的只有一件事：**第 2 条那条的左表不是主表本身，而是第 1 条之后那张视图**。两处跟着变：
 *
 *  1. **左边那列的候选**要先接上前几条（`prior`）再问一次 inspect——`客户·区域` 这种名字只有在
 *     关联之后才存在，而它正是第 2 条唯一写得通的左键（见 `test_join_chain_second_step_keys_the_first`）。
 *     不做这件事，屏幕上就是「下拉里没有我要的那一列」，作者只会去怪下拉。
 *  2. **预览**问的也是 `[...prior, join]` 这条**整链**——第 2 条配完的那一刻该看见的是「这份源
 *     最后有多少行」，而不是「这一步单独放大成什么样」（后者的读数在链上没有任何一处用得上）。
 *     行数那一行仍是「主表 N 行 → 关联后 M 行」：sidecar 回的 `leftRowCount` 本来就取自主表
 *     **关联之前**的画像（`datasets._inspect_joined`），所以那句话在链上照旧成立，一个字不用改。
 *
 *  `prior` 的出处只有一处——调用方给的 `priorOf(主表, 表名)`（「这张表现在链上已经有哪几条」），
 *  弹窗再按 `initial.index` 截到**这一条之前**。这样「新配一条」与「改第 k 条」两条路上的左表口径
 *  是同一个算法，不会出现「改第 2 条时左边看不见 `客户·区域`、新配时看得见」这种漂移。
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Modal, Segmented, Select, Spin, Tooltip, TreeSelect } from 'antd'
import { CloseOutlined, ExclamationCircleOutlined, InfoCircleOutlined, PlusOutlined } from '@ant-design/icons'
import type { ProjectFileItem, ProjectGroup } from '@gongweidazi/local-api'
import { importDataset, inspectDatasetById } from '../client-api'
import { buildFileTree, pruneFileTree } from '../lib/fileTree'
import {
  JOIN_ROW_WARN_RATIO,
  fieldsOfInspect,
  fieldsOfJoined,
  joinChainTables,
  joinDraftOf,
  joinOfDraft,
  type JoinDraft,
  type JoinKey,
} from '../lib/report-sources'
import { panelOverlayContainer } from '../lib/overlay-container'
import { GAP, TEXT } from './ReportPanelKit'
import { JoinChainLine } from './JoinChainLine'
import type { DatasetInspectResult, ReportSourceJoin } from '../lib/office-client'
import type { ReportFields } from '../lib/report-design'

/** 配好之后交给调用方的东西。**两个 `datasetId` 是这里现导入来的**，所以设计器那边不必再导一遍
 *  ——它只需要 `left.name`（加那份新源时取逻辑名要用的文件名）与 `left.fields`（认领孤儿卡片时要
 *  用的字段清单，与 `commitSources` 传给 `addSource` 的是同一样东西）。
 *
 *  `left.name` 在**改**那条路上是空的用途：那一支不新建源，落点是被改的那份源自己的 id。
 *  右表那半边只留 `datasetId` + `sheet`——从前还带一个 `file`，而落笔处一个字段都没读过它
 *  （`commitJoin` 用的是 `right.sheet`），带着它反而让「改」那条路非得凑一个文件出来。 */
export interface ReportJoinPick {
  left: { datasetId: string; sheet: string; name: string; fields?: ReportFields }
  right: { datasetId: string; sheet: string }
  join: ReportSourceJoin
}

/** 「改」那条路的预填（右栏那一行的「编辑」）。**主表锁死**：它就是这份源自己，
 *  `datasetId` / `sheet` / `name` 三样都从那份源上取（理由见文件头）。
 *
 *  **`join` 不给 = 在链上再接一条**（右栏那张链卡上的「再加一条关联」）：主表照旧锁死，右表与键
 *  空着——与「新建一条」的那两栏同款，差的只是主表不必再选（它就是这份源）。 */
export interface ReportJoinInit {
  /** 被改的那份源的逻辑名（`dataSources[].id`）——只用来显示。 */
  sourceId: string
  /** 主表所在的表（这份源自己的）。 */
  datasetId: string
  sheet: string
  /** 主表那一栏显示的名字（真文件名，认不出来时是逻辑名里那段主名）。 */
  name: string
  /** 现存的那条关联。**不给 = 在链尾再接一条**（那一刻链上有几条由 `priorOf` 说话）。 */
  join?: ReportSourceJoin
  /** 改的是链上**第几条**（0 起）。只在这一条**不是**链尾时才有意义：它左边那列的候选要截到
   *  「这一条之前」（`prior`），而链尾那一条与「新接一条」是同一件事（`index` 不给即是它）。 */
  index?: number
}

/** 一边（主表 / 关联表）现在选到哪儿了。
 *
 *  `ins` 留的是那份**概览**（不带 sheet 的那次 inspect）：两张表的列清单都从它里头取
 *  （`fieldsOfInspect(ins, sheet)`）——换一张表不必再问一次 sidecar，而它本来就是选文件那一步
 *  的产物。`error` 是**照实显示的原文**（导入失败、或 inspect 报的那句）。 */
interface Side {
  fileId?: string
  datasetId?: string
  sheet?: string
  ins?: DatasetInspectResult
  /** **链上第 2 条起**左边那列的候选：接上前几条（`prior`）之后那张视图的清单。
   *  与 `ins` 分开存——`ins` 是概览（表名下拉读它的 `sheets[]`），而关联之后的清单只有详情形
   *  那一次 inspect 给得出来。没有前几条时它是空的，候选照旧从 `ins` 取（`fieldsOf`）。 */
  joined?: ReportFields
  sheets: string[]
  busy: boolean
  error?: string
}

const EMPTY: Side = { sheets: [], busy: false }

/** 文件树喂给 `TreeSelect` 的那个形状。**写成接口而不是就地推导**：递归类型自己引用自己时
 *  TS 推不出来（`ReturnType<typeof to>` 会报 `'to' implicitly has type 'any'`），而这只树正好
 *  是递归的（分组里还有分组）。 */
interface FileTreeOption {
  value: string
  title: string
  /** 分组节点不可选：它是路上的东西，不是答案。 */
  selectable?: boolean
  children?: FileTreeOption[]
}

/** 标注那一格。与 `ReportSettingsModal` 的 `CFG_LABEL` 同一个尺度（60 / 12px）——两只弹窗里的
 *  「标注 + 控件」是同一件事，各写一个宽度迟早会不一样。
 *  **60 是照四字标注量的**（`关联方式` 48px），所以它**塞不下标注旁边再挂一颗 ⓘ**——
 *  这只弹窗里那些 ⓘ 因此一律跟在**控件**后面（见 `INFO`），不跟标注抢这一格。 */
const LABEL: CSSProperties = { ...TEXT.label, width: 60, flex: 'none' }
/** 一行：标注 + 若干格控件。`minHeight` 给足 32（antd 小号选择器的高）——两行的纵距因此一致，
 *  底下那一行控件（关联键可以加好几行）不会把上面几行挤得忽宽忽窄。
 *  **上下居中**：行里那几格恒是 32 高的小控件、标注是 12px 的字，`flex-start` 会让标注比控件
 *  高出一截（这一版之前就是这样）。 */
const ROW: CSSProperties = { display: 'flex', alignItems: 'center', gap: GAP.field, minHeight: 32 }
/** 一组可以有好几行控件的那一行的标注：跟**顶**对齐（关联键那一列的第一组要与标注齐平）。 */
const ROW_TOP: CSSProperties = { ...ROW, alignItems: 'flex-start' }
const VAL: CSSProperties = { ...TEXT.label, lineHeight: '32px' }
/** 一段 = **小标题 + 一只框**（弹窗里那五步分成两段：先「连哪两张表」，再「按什么连」）。
 *
 *  从前这五步是五条一模一样的「标注 + 控件」行，从「主表」一路排到「关联方式」——**选什么**
 *  与**怎么连**在屏幕上没有任何分界，读到第四行时得回头数一遍哪两格是两张表。分段之后每段
 *  只说一件事，段的边界就是框的边界。
 *
 *  框那身皮与右栏面板的 `BOX` 同款（同一条淡边、同一个 6 圆角）：弹窗不是面板（本文件只从
 *  `ReportPanelKit` 取 `GAP` / `TEXT`），但读者眼里这是同一个应用的两处。 */
const GROUP: CSSProperties = {
  border: '1px solid rgba(128,128,128,.25)',
  borderRadius: 6,
  padding: GAP.field,
  display: 'flex',
  flexDirection: 'column',
  gap: GAP.row,
  minWidth: 0,
}
/** 关联键那几行的格子：**两列等宽 + 中间一个 `=` + 行尾那颗删除**。
 *
 *  **2026-09-26 起它是一张小表**（上面多了一行表头「主表列 / 关联表列」）：从前两组下拉之间
 *  只有一个 `=`，配到第二、三组时得回头数「左边这格是主表的还是关联表的」——两张表的列名
 *  本来就可能有一样的（`客户ID` 两边都有），数错了当场配出一条查不出东西的关联。表头把这件事
 *  写在脸上，而与表头同宽的列让「哪一列归哪张表」不必再靠回忆。 */
const KEY_GRID: CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 14px 1fr 24px', gap: GAP.label, alignItems: 'center' }
const KEY_HEAD: CSSProperties = { ...TEXT.label, color: '#8c94a8', textAlign: 'center' }
/** 跟在**控件**后面那颗 ⓘ（解释型的话走 Tooltip，屏幕上不出现常驻小字）。位置见 `LABEL` 那段。 */
const INFO: CSSProperties = { fontSize: 12, opacity: 0.45, flex: 'none', cursor: 'help', marginLeft: GAP.label }
/** 表名那颗胶囊（与右栏数据源那一行的同款）。 */
const SHEET_PILL: CSSProperties = {
  flex: 'none',
  padding: '0 6px',
  borderRadius: 999,
  background: 'rgba(0, 0, 0, .06)',
  lineHeight: '16px',
  whiteSpace: 'nowrap',
}

/** 一段。`title` 是这一段在做什么（一句话），框里只放这一段自己的那几行。 */
function Group({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.row, minWidth: 0 }}>
      <span style={TEXT.title}>{title}</span>
      <div style={GROUP}>{children}</div>
    </div>
  )
}

export function ReportJoinModal({
  open,
  projectId,
  candidates,
  groups,
  loading = false,
  initial,
  priorOf,
  onOk,
  onCancel,
}: {
  open: boolean
  projectId: string
  /** 候选文件（设计器那份常驻表：`pickableSources(p.files)`，只有 .xlsx / .csv） */
  candidates: ProjectFileItem[]
  /** 项目分组——树的那一层。与「添加数据源」那只选择器同一份（`getProject` 的 `groups`）。 */
  groups: ProjectGroup[]
  /** 项目清单还在路上：先转圈，别把「还没拉到」说成「这个项目里没有表」 */
  loading?: boolean
  /** 给「改」用：预填两个侧栏并锁死主表（见 `ReportJoinInit`）。不给 = 新建一条。 */
  initial?: ReportJoinInit
  /** **这张表现在链上已经有哪几条**（按顺序）。弹窗按 `initial.index` 截到「这一条之前」——
   *  左边的候选列与预览都按那一段算（见文件头）。不给 = 这份源上还没有关联。
   *
   *  它是**函数**而不是一份现成的数组：主表在新配那条路上是**选出来的**（`left.datasetId`），
   *  选到哪张表要等用户动手，弹窗自己反查不出「那张表有没有源」。 */
  priorOf?: (datasetId: string, sheet?: string) => ReportSourceJoin[]
  onOk: (pick: ReportJoinPick) => void
  onCancel: () => void
}) {
  const { t, i18n } = useTranslation()
  const zh = (i18n.language || 'zh-CN').toLowerCase().startsWith('zh')

  const [left, setLeft] = useState<Side>(EMPTY)
  const [right, setRight] = useState<Side>(EMPTY)
  const [on, setOn] = useState<JoinKey[]>([{ left: '', right: '' }])
  const [type, setType] = useState<'left' | 'inner'>('left')
  /** 预览那两个数（或那句错的原文）。`leftRowCount` 是主表自己的行数，sidecar 只在带 `join`
   *  的那次 inspect 里回它。 */
  const [preview, setPreview] = useState<{ busy: boolean; rows?: number; leftRows?: number; error?: string }>({ busy: false })
  /** 异步结果的令牌。**三处各一个**（选边那条路、左边那列的链、预览那条路）：选了文件之后连点
   *  两下，先发的那次回来得晚就会把后选的那张表盖上。 */
  const seq = useRef({ left: 0, right: 0, leftJoin: 0, preview: 0 })

  /** 这次配的这一条**前面**有哪几条（链上第 1..k−1 条）。**主表由 `initial` 或左边选出的那份
   *  文件决定**（两条路各一个出处），链的样子则由调用方那份 `priorOf` 说话——弹窗不自己反查；
   *  改第 k 条时还要**截到它之前**（`initial.index`），不截的话左边会拿一条「含它自己」的链去问
   *  inspect，那是一次必然报错的往返。 */
  const mainDatasetId = initial?.datasetId ?? left.datasetId
  const mainSheet = initial?.sheet ?? left.sheet
  const priorAll = mainDatasetId && mainSheet ? priorOf?.(mainDatasetId, mainSheet) ?? [] : []
  const prior = initial?.index === undefined ? priorAll : priorAll.slice(0, initial.index)
  const priorKey = JSON.stringify(prior)
  /** **真的在链上**（这一条前面还有别的关联）。
   *
   *  判据只能是**条数**，不能是 `priorKey`：空链的 `JSON.stringify([])` 是 `"[]"`，那是个**真值**
   *  字符串，拿它当「有没有前几条」用，等于把每一条都当成链上第 2 条——左边那列于是去读那份
   *  「关联之后」的清单（`left.joined`），而不是主表自己的字段。 */
  const onChain = prior.length > 0
  /** 界面上「第几条」（1 起）：一句提示里的下标，与右栏那张链卡上的编号同一口径。 */
  const stepNo = prior.length + 1

  /** 打开就复位 / 按 `initial` 预填。**新建那条路每次打开都是新的一条关联**（留着上一回选的
   *  东西，第二次配的人会以为那是默认值）。
   *
   *  依赖是 `initKey` 而不是 `initial` 本身：设计器那边这个对象是每帧现造的（它由那份源的字段
   *  拼出来），按引用比会每一帧都重跑一次预填——那不只白跑，中途还会把用户改了一半的两栏冲掉。 */
  const initKey = initial ? JSON.stringify(initial) : ''
  useEffect(() => {
    if (!open) return
    seq.current = { left: 0, right: 0, leftJoin: 0, preview: 0 }
    if (!initial) {
      setLeft(EMPTY)
      setRight(EMPTY)
      setOn([{ left: '', right: '' }])
      setType('left')
      setPreview({ busy: false })
      return
    }
    // 没有 `join` = 在链尾再接一条：右表与键空着（与「新建一条」同款），主表照旧锁死。
    const draft = joinDraftOf(initial.join)
    setOn(draft.on)
    setType(draft.type)
    setPreview({ busy: false })
    // 两栏的 `datasetId` 都是已知的（主表来自那份源自己、右表来自 `join.with`），所以这里
    // **不导任何东西**——只要两边的概览把列清单填上（键下拉的候选）。
    setLeft({ datasetId: initial.datasetId, sheet: initial.sheet, sheets: [initial.sheet], busy: true })
    setRight({
      datasetId: draft.datasetId,
      sheet: draft.sheet,
      sheets: draft.sheet ? [draft.sheet] : [],
      busy: draft.datasetId ? true : false,
    })
    let alive = true
    void Promise.all([
      inspectDatasetById(projectId, initial.datasetId),
      draft.datasetId ? inspectDatasetById(projectId, draft.datasetId) : Promise.resolve(undefined),
    ])
      .then(([li, ri]) => {
        if (!alive) return
        setLeft((s) => ({ ...s, ins: li, sheets: sheetNamesOf(li), busy: false, error: errOf(li) }))
        if (ri) setRight((s) => ({ ...s, ins: ri, sheets: sheetNamesOf(ri), busy: false, error: errOf(ri) }))
        else setRight((s) => ({ ...s, busy: false }))
      })
      .catch((e: Error) => {
        if (!alive) return
        setLeft((s) => ({ ...s, busy: false, error: e.message }))
        setRight((s) => ({ ...s, busy: false, error: e.message }))
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId, initKey])

  /** 左边那列的候选：链上第 2 条起**先接上前几条**（见文件头第 1 条）。前几条空着时不问这一趟
   *  ——那时左边就是那张主表本身，`pickFile` 拿回来的概览已经够用（这一步是白跑一次 DuckDB）。
   *
   *  **读法只能是 `fieldsOfJoined`**：这一趟带了 `sheet` 又带了 `join`，sidecar 回的是**详情形**
   *  （`columns[]` 平铺，右表的列带 `职工信息·` 前缀），**没有 `sheets[]`**——`fieldsOfInspect`
   *  在它上面恒回 `undefined`，左边那列于是一个候选都没有（真机实测：右边 9 个、左边 0 个）。
   *  两种形状各自的读法见设计器 `loadFields` 那两行，别按调用点各拿一个。 */
  useEffect(() => {
    if (!open || !onChain || !mainDatasetId || !mainSheet) return
    const token = ++seq.current.leftJoin
    void inspectDatasetById(projectId, mainDatasetId, mainSheet, JSON.parse(priorKey) as ReportSourceJoin[])
      .then((ins) => {
        if (seq.current.leftJoin !== token) return
        setLeft((s) => ({ ...s, joined: ins.ok ? fieldsOfJoined(ins) : undefined }))
      })
      .catch(() => {
        if (seq.current.leftJoin === token) setLeft((s) => ({ ...s, joined: undefined }))
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId, mainDatasetId, mainSheet, priorKey, onChain])

  /** 选了一份文件：导入 → 拉概览 → 只有一张有数据的表就顺手替用户选上。
   *
   *  **只有一张时替选**是省一次点击，不是判断：两张以上时不选（选哪张是作者的事，猜错一次比
   *  多点一下贵得多——同 A1.4「不做字段名自动猜」那条）。一张都没有的表**不加**（与
   *  `commitSources` 那条「空表不成源」同款），提示在原处。 */
  const pickFile = async (which: 'left' | 'right', fileId: string | undefined) => {
    const set = which === 'left' ? setLeft : setRight
    const file = candidates.find((f) => f.id === fileId)
    if (!file) {
      set(EMPTY)
      return
    }
    const token = ++seq.current[which]
    set({ fileId, sheets: [], busy: true })
    try {
      const imp = await importDataset(projectId, file.id)
      if (seq.current[which] !== token) return
      if (!imp.ok || !imp.datasetId) throw new Error(imp.message ?? imp.category ?? '')
      const ins = await inspectDatasetById(projectId, imp.datasetId)
      if (seq.current[which] !== token) return
      if (!ins.ok) throw new Error(ins.message ?? ins.category ?? '')
      const sheets = sheetNamesOf(ins)
      set({
        fileId,
        datasetId: imp.datasetId,
        ins,
        sheets,
        sheet: sheets.length === 1 ? sheets[0] : undefined,
        busy: false,
        ...(sheets.length ? {} : { error: t('ai.report.source.joinNoSheet', { defaultValue: zh ? '这份文件里没有一张有数据的表' : 'This file has no sheet with data' }) }),
      })
    } catch (e) {
      if (seq.current[which] === token) set({ fileId, sheets: [], busy: false, error: (e as Error).message })
    }
  }

  /** 一边的字段清单（键选择器的候选）。**概览那份**——`fieldsOfInspect` 读的就是它。 */
  const fieldsOf = (s: Side): ReportFields | undefined =>
    s.ins && s.sheet ? fieldsOfInspect(s.ins, s.sheet) : undefined
  /** 左边那份候选：在链上（`prior` 非空）时用关联之后那张清单，否则就是主表自己的。
   *  **判据是 `onChain` 这个布尔**（条数），不是 `priorKey`——空链的 `"[]"` 是真值，用它当判据会把
   *  每一条都当成链上第 2 条，`left.joined` 又只在那时才有值，于是左边那列整个空掉（A1 起就有的
   *  「编辑一条关联」也跟着坏）。`priorKey` 进依赖是为了链变了就重算。 */
  const leftFields = useMemo(() => (onChain ? left.joined : fieldsOf(left)), [left, onChain, priorKey])
  const rightFields = useMemo(() => fieldsOf(right), [right])

  /** 界面上的草稿。`with` 那一半是**关联表**（右表）——主表是这份源自己（`source.sheet`），
   *  协议里不重复写一遍。 */
  const draft: JoinDraft = { datasetId: right.datasetId, sheet: right.sheet, on, type }
  const join = joinOfDraft(draft)

  /** 预览。**只在草稿配齐时才问**（缺一项时发出去的必然是一句「关联写错了」，白跑一趟 DuckDB），
   *  依赖是那条关联的 JSON——改一列就重问一次，改的若是主表那一侧也一样（它不在 join 里，
   *  所以另外挂着）。**问的是整条链**（`prior` + 这一条）：配第 2 条时该看见的是这份源最后有多少
   *  行，而「这一步单独放大成什么样」在链上没有任何一处用得上。 */
  const chain = join ? [...prior, join] : undefined
  const chainKey = chain ? JSON.stringify(chain) : ''
  useEffect(() => {
    if (!open || !chain || !left.datasetId || !left.sheet) {
      // **还得把在飞的那一次作废**（2026-09-26 实测）。开这一只弹窗时，「复位 / 按 `initial`
      // 预填」那一段与这一段是**同一次 commit** 里的两条 effect，而 effect 读的是**上一次渲染**
      // 的 state——于是「刚打开、关联表那两格还空着」的那一帧，这里的 `chain` 用的是**上一回**
      // 留下的草稿（上一回若是「编辑关联」，它一定是完整的一条），照发不误。
      //
      // 它回来得比复位晚，而 `seq` 一比对还认得出自己，于是那句报错**落在了新开的这一次上**：
      // 真机上打开「再加一条关联」，配置底下红着一句「第 2 条关联的「职工信息」在链上出现了两次」
      // ——而那时关联表那一格是空的，谁也看不出它在说哪一次。作废之后，只有「这一帧真要问的
      // 那一次」才写得进 state（顺带修掉另一半：配到一半把右表清掉时，在飞的那次也不会再把
      // 行数贴回来）。
      //
      // `leftJoin` 那一条读的是同一个形状，但它的落点是 `left.joined`（一个候选清单，没有
      // 「错」这一档）、且只在 `onChain` 时才被读，所以没有同款的可视症状——改一处就够。
      seq.current.preview++
      setPreview({ busy: false })
      return
    }
    const token = ++seq.current.preview
    setPreview({ busy: true })
    void inspectDatasetById(projectId, left.datasetId, left.sheet, chain)
      .then((ins) => {
        if (seq.current.preview !== token) return
        if (!ins.ok) setPreview({ busy: false, error: ins.message ?? ins.category ?? ins.markdown ?? '' })
        else setPreview({ busy: false, rows: ins.rowCount, leftRows: ins.leftRowCount })
      })
      .catch((e: Error) => {
        if (seq.current.preview === token) setPreview({ busy: false, error: e.message })
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId, left.datasetId, left.sheet, chainKey])

  const ready = !!join && !!left.datasetId && !!left.sheet && !left.busy && !right.busy
  const ok = ready && !preview.busy && !preview.error
  /** 关联后 / 主表 到 `JOIN_ROW_WARN_RATIO` 倍以上就上 warn 色（A1.6 那条经验线，只是上色）。 */
  const big =
    preview.rows !== undefined && preview.leftRows !== undefined && preview.leftRows > 0 &&
    preview.rows / preview.leftRows > JOIN_ROW_WARN_RATIO

  /** 文件下拉那棵树：**与「添加数据源」同一棵**（`buildFileTree` 按项目分组搭，`pruneFileTree`
   *  剪掉空分组那个点不动的占位）。分组节点 `selectable: false`——它是路上的东西，不是答案。
   *  搜索交给 TreeSelect 自己（`treeNodeFilterProp="title"`）：它命中之后会把祖先链一起留着，
   *  与 `buildFileTree` 那个 keyword 剪法同效，没有必要在这里先剪一遍再让上面那层无从展开。 */
  const treeData = useMemo(() => {
    const to = (nodes: ReturnType<typeof buildFileTree>): FileTreeOption[] =>
      nodes.map((n) =>
        n.data.kind === 'file'
          ? { value: `f:${n.data.id}`, title: n.data.file?.name ?? '' }
          : { value: `g:${n.data.id}`, title: n.data.group?.name ?? '', selectable: false, children: to(n.children ?? []) },
      )
    return to(pruneFileTree(buildFileTree(groups, candidates)))
  }, [groups, candidates])

  const fileSelect = (s: Side, which: 'left' | 'right') => (
    <TreeSelect
      size="small"
      style={{ flex: 1, minWidth: 0 }}
      placeholder={t('ai.report.source.joinPickFile', { defaultValue: zh ? '选择文件' : 'Pick a file' })}
      // 「改」那条路里右表的**文件 id 反推不出来**（`datasetId` 是源文件相对路径的哈希，那算法只在
      // sidecar 那边，见文件头），可这张表是**已知**的——于是这一格**拿这张表的名字当值**：
      // 2026-09-26 用户「关联表直接显示下拉的名称，不要留空」。从前这里是个灰占位符
      // （「当前：客户」），灰字读起来就是「这一格没填」；挑完一份文件它自然换成那个文件名。
      // 值不在树里时 antd 拿**值本身**当标签（rc-tree-select 那句 `label ?? value`），所以印出来
      // 的正是这个名字；它也撞不上树里的 `f:` / `g:`（那是文件与分组的 id）。
      value={s.fileId ? `f:${s.fileId}` : s.sheet || undefined}
      onChange={(v) => void pickFile(which, v ? String(v).slice(2) : undefined)}
      treeData={treeData}
      treeNodeFilterProp="title"
      // 分组默认全展开：这里是**下拉**，收着的分组只多一次点击，而它一收起来整棵树只剩几行
      // 分组名——找一份文件得先挨个点开。（项目文件树那面默认收着，那是另一件事。）
      treeDefaultExpandAll
      showSearch
      loading={loading}
      disabled={!candidates.length}
      getPopupContainer={panelOverlayContainer}
      popupMatchSelectWidth={320}
    />
  )
  const sheetSelect = (s: Side, which: 'left' | 'right') => (
    <Select
      size="small"
      style={{ flex: 1, minWidth: 0 }}
      placeholder={t('ai.report.source.joinPickSheet', { defaultValue: zh ? '选择表' : 'Pick a sheet' })}
      value={s.sheet}
      loading={s.busy}
      onChange={(v) => (which === 'left' ? setLeft({ ...s, sheet: v }) : setRight({ ...s, sheet: v }))}
      getPopupContainer={panelOverlayContainer}
      options={s.sheets.map((n) => ({ value: n, label: n }))}
    />
  )
  const colSelect = (
    fields: ReportFields | undefined,
    value: string,
    onChange: (v: string) => void,
  ) => (
    <Select
      size="small"
      style={{ flex: 1, minWidth: 0 }}
      placeholder={t('ai.report.source.joinPickColumn', { defaultValue: zh ? '选择列' : 'Pick a column' })}
      value={value || undefined}
      onChange={onChange}
      // 候选是**物理列**（关联键核的是物理列名），语义层那些造出来的名字（`订单日期月`）不在这里。
      getPopupContainer={panelOverlayContainer}
      options={(fields?.columns ?? []).map((c) => ({ value: c, label: c }))}
      showSearch
      optionFilterProp="label"
    />
  )

  const sideErr = (s: Side) =>
    s.error ? <div style={{ ...TEXT.hint, color: '#cf1322' }}>{s.error}</div> : null

  /** 「编辑关联」这一格要说的东西全在**内容区顶上那一条**（表名串居中），标题只报「这是哪一种窗口」
   *  ——与只读的「查看关联」窗同一条口径（§21.19 / §21.20）。
   *
   *  从前它当标题用：「改关联：订单 ⇄ 客户」。**标题里带内容**有两处毛病：① 链一长，弹窗标题栏
   *  那一条就被撑成一句话（而标题栏是**恒宽**的，多出来的字只会被挤掉或折行）；② 同一串表名在
   *  下面的「关联表」那一格里还有一半（这一条自己的右表），读者要在两处对一次。搬到内容区居中
   *  之后，这一串就是**这一格的主体**，标题只说它在干什么。
   *
   *  摆的是 `joinChainTables` 的**分段**（链头是主表，然后每一条的右表）：第 2 条的左边不是主表
   *  本身、而是前一条之后那张视图，只摆最后两段等于说它是一次两表关联。段数、缺名字少一段那些
   *  规则只写在 `joinChainTables` 里一遍（`report-sources.spec.ts` 逐条钉着）。
   *
   *  **只在「改第几条」这条路上摆**（`initial?.join` 在）：那一条链的最后一环就是**这一格正在改的**
   *  那张表，摆出来与下面两栏说的是同一件事。另外两条路上链要么还没有（新建）、要么这一环空着
   *  （链尾再接一条）——摆一串**不含**待选那一环的表名，最后一段会被读成「我要接的就是它」，
   *  而它其实是前一条的右表。 */
  const editTables = joinChainTables(initial?.sheet || initial?.sourceId || '', prior, initial?.join)

  return (
    <Modal
      title={
        initial
          ? initial.join
            ? // **恒是「编辑关联」**（2026-09-26 用户：「编辑窗口中标题应该为编辑关联，将后面的关联关系
              // 移到内容区居中」）。从前这个词条吃一个 `source` 参数、装的就是上面那串表名——参数已经
              // 不用了（seed 里那一句也随之改成不带占位符的四个字），所以这里不再传。
              t('ai.report.source.joinEdit', { defaultValue: zh ? '编辑关联' : 'Edit join' })
            : t('ai.report.source.joinMore', {
                source: initial.sourceId,
                defaultValue: zh ? `再加一条关联：${initial.sourceId}` : `Another join: ${initial.sourceId}`,
              })
          : // 新建那条路：与开它的那颗按钮同名（块尾那颗「新建关联数据源」）——点之前点之后读到的
            // 是一句话（2026-09-26 用户：「新建标题改成新建单个数据源和新建关联数据源」）。
            t('ai.report.source.join', { defaultValue: zh ? '新建关联数据源' : 'New joined source' })
      }
      open={open}
      onCancel={onCancel}
      getContainer={panelOverlayContainer}
      width={560}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', gap: GAP.field, minWidth: 0 }}>
          {/* 预览那一条**就长在脚上**：它是这次配置的验收条件（行数对比），紧挨着「确定」——
              配完最后一眼看的就是它。主表（左）那两格的读数来自 sidecar 的同一次 inspect。
              **做成一条胶囊**（与右栏那些「一条现状」同一副皮）：它是**读数**，不是一句说明；
              放大到 `JOIN_ROW_WARN_RATIO` 倍以上时读数变色并挂一颗 ⚠——那一下是这份报表要出事
              的信号，不该只靠字色深浅去读。那句错的原文不在这儿（见正文末尾）。 */}
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: GAP.label,
              minWidth: 0,
              padding: `2px ${GAP.field}px`,
              borderRadius: 999,
              background: '#f5f8fd',
              border: '1px solid #e8eef7',
              ...TEXT.hint,
              lineHeight: '18px',
              color: big ? '#d48806' : '#8c94a8',
            }}
          >
            {big ? <ExclamationCircleOutlined style={{ fontSize: 12, flex: 'none' }} /> : null}
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {preview.busy
                ? '…'
                : preview.rows !== undefined
                  ? t('ai.report.source.joinRows', {
                      left: (preview.leftRows ?? 0).toLocaleString(),
                      rows: preview.rows.toLocaleString(),
                      defaultValue: zh
                        ? `主表 ${(preview.leftRows ?? 0).toLocaleString()} 行 → 关联后 ${preview.rows.toLocaleString()} 行`
                        : `${(preview.leftRows ?? 0).toLocaleString()} rows → ${preview.rows.toLocaleString()} rows after the join`,
                    })
                  : t('ai.report.source.joinMissing', {
                      defaultValue: zh
                        ? '选好两侧的表与至少一组关联键，这里会显示行数对比'
                        : 'Pick both tables and at least one key to see the row counts',
                    })}
            </span>
          </span>
          {/* 按钮那一格 `flex: none`：上面那条胶囊是可长可短的正文，没有这一层的话它会跟按钮
              抢宽度（英文那两句在 560 宽下正好压到按钮上）。 */}
          <span style={{ display: 'flex', alignItems: 'center', gap: GAP.field, flex: 'none', marginLeft: 'auto' }}>
            <Button onClick={onCancel}>{t('ai.common.cancel')}</Button>
            <Button
              type="primary"
              disabled={!ok}
              onClick={() =>
                onOk({
                  left: {
                    datasetId: left.datasetId!,
                    sheet: left.sheet!,
                    // 新建那条路要它给源取逻辑名（`sourceNameOf`）；「改」那条路不新建源，用不上。
                    name: candidates.find((f) => f.id === left.fileId)?.name ?? initial?.name ?? '',
                    fields: leftFields,
                  },
                  right: { datasetId: right.datasetId!, sheet: right.sheet! },
                  join: join!,
                })
              }
            >
              {t('ai.common.save')}
            </Button>
          </span>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.field }}>
        {/* 项目清单还在路上时那三行字都不出：此刻 `candidates` 是空的，说什么都是错的
            （「这个项目里没有表」会当场被打脸）。 */}
        {loading ? (
          <div style={{ padding: '8px 0', textAlign: 'center' }}>
            <Spin size="small" />
          </div>
        ) : candidates.length ? null : (
          <div style={{ ...TEXT.hint, color: '#cf1322' }}>
            {t('ai.report.source.empty', { defaultValue: zh ? '这个项目里还没有 .xlsx / .csv 文件，先从左边传一份' : 'No .xlsx / .csv file in this project yet — upload one first' })}
          </div>
        )}

        {/* 顶上这一条：**这一格在改的是哪一条关联**（一串表名，居中）。它从前长在标题栏里
            （「改关联：订单 ⇄ 客户」），2026-09-26 用户让把它挪进内容区居中——标题只说这是哪一种
            窗口，内容区说这一条是谁。摆法与只读的「查看关联」窗同一处给（`JoinChainLine`）。
            **不带连法**：下面「关联方式」那一行就是那只可改的控件，这里再摆一枚读的是**落盘的
            那一条**，用户一按控件两处就对不上了——同一句话说两遍还说岔（见组件头）。 */}
        {initial?.join ? (
          <div style={{ paddingBottom: GAP.row, minWidth: 0 }}>
            <JoinChainLine names={editTables} />
          </div>
        ) : null}

        {/* ① 连哪两张表。主表在这份源自己身上，关联表是**另选**的一份文件——两件事同属
            「这次要连的是哪两张表」，所以同在一段里，而不是像从前那样与「关联方式」连排。
            链上第 2 条起标题换一句：「第 2 条：接上哪张表」——那一步接的不是主表本身，而是
            第 1 条之后那张视图（`prior`），而这句话是本弹窗里唯一说得出这件事的地方（下面那一行
            的 ⓘ 说的是「主表为什么锁着」）。 */}
        <Group
          title={
            stepNo > 1
              ? t('ai.report.source.joinGroupTablesNext', {
                  n: stepNo,
                  defaultValue: zh ? `第 ${stepNo} 条：接上哪张表` : `Link ${stepNo}: which table to attach`,
                })
              : t('ai.report.source.joinGroupTables', { defaultValue: zh ? '连哪两张表' : 'Which two tables' })
          }
        >
          {/* 主表：这份源自己就是左表。协议里左表的列**一个前缀都不加**，所以已经有卡片
              （它们写的是左表的列名）在配完关联之后一字不改仍然有效。
              「改」那条路上它是**锁死的**、改成一个不叫控件的读数：主表与这份源是一回事
              （`dataSources[].id` 就是按它取的），在这儿换掉它等于把关联挪到另一份源上。
              那句话从一条常驻灰字改成**读数后面那颗 ⓘ**：它解释的是「为什么这一格是死的」，
              读一遍就够，不必每次配关联都占一行。 */}
          <div style={ROW}>
            <span style={LABEL}>{t('ai.report.source.joinMain', { defaultValue: zh ? '主表' : 'Main' })}</span>
            {initial ? (
              <>
                <span style={{ ...VAL, display: 'inline-flex', alignItems: 'center', gap: GAP.label, minWidth: 0, flex: 1 }}>
                  <Tooltip title={initial.name}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{initial.name}</span>
                  </Tooltip>
                  <span style={SHEET_PILL}>{initial.sheet}</span>
                </span>
                <Tooltip
                  title={
                    stepNo > 1
                      ? t('ai.report.source.joinMainLockedChain', {
                          n: stepNo - 1,
                          defaultValue: zh
                            ? `左边已经是前 ${stepNo - 1} 条关联之后那张视图了——所以「左边那列」里能选到它们带进来的列（例如「客户·区域」）。`
                            : `The left side is already this source after the previous ${stepNo - 1} link(s), so their columns (e.g. “customer·region”) are selectable on the left.`,
                        })
                      : t('ai.report.source.joinMainLocked', {
                          defaultValue: zh
                            ? '主表就是这份数据源自己（换主表＝换一份源，删了重配）'
                            : 'The main table is this data source itself — to change it, remove this source and add another',
                        })
                  }
                >
                  <InfoCircleOutlined style={INFO} />
                </Tooltip>
              </>
            ) : (
              <>
                {fileSelect(left, 'left')}
                {sheetSelect(left, 'left')}
                {/* **新建这条路也有一颗 ⓘ**（2026-09-26 用户：「新建关联弹窗中，主表行右侧也添加
                    一个图标 hover 说明」）。从前只有「改」那条路有——而那一颗说的是**另一件事**
                    （为什么这一格是死的）。新建时要讲的是「主表是什么」：它的列名不加前缀、
                    左连接时它的行全部保留。这两句从前只在**关联表**那颗 ⓘ 里从对面提过半句。
                    位置在行尾（这一行是两个吃满宽的下拉，它落在右端）。 */}
                <Tooltip
                  title={t('ai.report.source.joinMainHint', {
                    defaultValue: zh
                      ? '主表是左边那张表：它的列在报表里不加前缀，左连接时它的行全部保留。'
                      : 'The main table is the one on the left: its columns keep their plain names, and a left join keeps every one of its rows.',
                  })}
                >
                  <InfoCircleOutlined style={INFO} />
                </Tooltip>
              </>
            )}
          </div>
          {sideErr(left)}

          {/* 关联表：它的列一律以 `<表名>·<列名>` 进视图（`report_join.JOIN_SEP`），所以左右两侧
              同名列时（`客户·客户ID` 与 `客户ID`）分得开。那件事作者在字段清单里会看见
              （列名里带一截他不认识的前缀），所以这儿给他一颗 ⓘ 对上号。 */}
          <div style={ROW}>
            <span style={LABEL}>{t('ai.report.source.joinWith', { defaultValue: zh ? '关联表' : 'Join with' })}</span>
            {fileSelect(right, 'right')}
            {sheetSelect(right, 'right')}
            <Tooltip
              title={t('ai.report.source.joinWithHint', {
                defaultValue: zh
                  ? '关联表的列在报表里叫「表名·列名」，所以与主表同名的列（两边都有「客户ID」时）分得开。'
                  : 'Columns of the joined table are named “sheet·column”, so same-named columns on both sides stay apart.',
              })}
            >
              <InfoCircleOutlined style={INFO} />
            </Tooltip>
          </div>
          {sideErr(right)}
        </Group>

        {/* ② 按什么连。**关联键与关联方式是一件事的两半**（按哪些列对上、对上之后留哪些行），
            所以同在一段里，中间一条淡分割线分开。 */}
        <Group title={t('ai.report.source.joinGroupHow', { defaultValue: zh ? '按什么连' : 'How they match' })}>
          {/* 关联键：**可加多组**（复合键）。下拉里是两张表的物理列，左右各一个——`on[].right`
              写右表的物理列名（**不带前缀**），前缀只加在视图的列名上。 */}
          <div style={ROW_TOP}>
            <span style={{ ...LABEL, lineHeight: '32px' }}>
              {t('ai.report.source.joinOn', { defaultValue: zh ? '关联键' : 'Keys' })}
            </span>
            <div style={{ ...FILLCOL, gap: GAP.row }}>
              {/* 表头那一行：与下面每一组**同一张格子**（`KEY_GRID`），所以两列标注正压在
                  两列下拉上（那件事的理由见 `KEY_GRID`）。 */}
              <div style={KEY_GRID}>
                <span style={KEY_HEAD}>
                  {stepNo > 1
                    ? t('ai.report.source.joinKeyColsLeftChain', { defaultValue: zh ? '左边那列' : 'Left column' })
                    : t('ai.report.source.joinKeyColsLeft', { defaultValue: zh ? '主表列' : 'Main column' })}
                </span>
                <span />
                <span style={KEY_HEAD}>{t('ai.report.source.joinKeyColsRight', { defaultValue: zh ? '关联表列' : 'Joined column' })}</span>
                <span />
              </div>
              {on.map((pair, i) => (
                <div key={i} style={KEY_GRID}>
                  {colSelect(leftFields, pair.left, (v) => setOn(on.map((p, j) => (j === i ? { ...p, left: v } : p))))}
                  <span style={{ ...TEXT.hint, color: '#8c94a8', textAlign: 'center' }}>=</span>
                  {colSelect(rightFields, pair.right, (v) => setOn(on.map((p, j) => (j === i ? { ...p, right: v } : p))))}
                  <Tooltip title={t('ai.report.source.joinKeyDelete', { defaultValue: zh ? '删掉这一组' : 'Remove this key' })}>
                    <Button
                      type="text"
                      size="small"
                      icon={<CloseOutlined />}
                      // 只剩一组时不给删（空草稿配不出一条关联，那颗「确定」会一直灰着，
                      // 而用户看不出为什么）
                      disabled={on.length <= 1}
                      onClick={() => setOn(on.filter((_, j) => j !== i))}
                    />
                  </Tooltip>
                </div>
              ))}
            </div>
          </div>

          {/* 那条淡分割线：上面是「按哪些列对上」（下面那一半是「对上之后留哪些行」，以及加键那颗）。
              分割线**留在键那一段的末尾**：加键那颗虽然摆在下一行的右端（见下面那段注释），
              它加出来的仍是分割线上面那几行。 */}
          <div style={{ height: 1, alignSelf: 'stretch', background: 'rgba(0, 0, 0, .06)' }} />

          {/* 关联方式：**只有两档**。`right`（换个主表）让用户换一下主表就行，`full` 在报表语境里
              只会造出一组说不清的 NULL 归到「（空）」里——两条都由 sidecar 的 BAD_JOIN_TYPE 拒。
              两档的差别（行会不会变少）从前只在代码注释里，作者在屏幕上只看到两个词，
              所以那颗 ⓘ 说的是**这件事对他那张报表意味着什么**。

              **「添加关联键」在这一行的右端**（2026-09-26）：它从前是键那一列底下一颗整宽的按钮
              （426 宽、独占一行 27 高），把「按什么连」这一段撑得比实际内容高一截；而这一行的右端
              本来就是一整片空的。挪过来之后，键那一段只剩「表头 + 每一组」，那段的高度就是它
              真正的内容，加键也仍在这一段的框里（它只是**看着**在分割线底下）。 */}
          <div style={ROW}>
            <span style={LABEL}>{t('ai.report.source.joinType', { defaultValue: zh ? '关联方式' : 'Type' })}</span>
            <span style={{ display: 'inline-flex', alignItems: 'center' }}>
              <Segmented
                size="small"
                value={type}
                onChange={(v) => setType(v as 'left' | 'inner')}
                options={[
                  { value: 'left', label: t('ai.report.source.joinLeft', { defaultValue: zh ? '左连接' : 'Left join' }) },
                  { value: 'inner', label: t('ai.report.source.joinInner', { defaultValue: zh ? '内连接' : 'Inner join' }) },
                ]}
              />
            </span>
            <Tooltip
              title={t('ai.report.source.joinTypeHint', {
                defaultValue: zh
                  ? '左连接：主表的行全部保留，关联表没对上的那些列留空。\n内连接：只保留两张表都对上的行（关联后的行数可能变少）。'
                  : 'Left join: every main-table row is kept; unmatched joined columns stay blank.\nInner join: only rows matching on both sides are kept (the count can drop).',
              })}
            >
              <InfoCircleOutlined style={INFO} />
            </Tooltip>
            {/* `marginLeft: 'auto'` 把它推到这一行的右端（`ROW` 是 flex、gap 8；右下角那片空白
                本来没有任何东西，这颗按钮的体积在这里是白得的）。**仍是 `type="text"`**：它是
                加一行配置的次要动作，不是这一段的结论。 */}
            <Button
              size="small"
              type="text"
              icon={<PlusOutlined />}
              style={{ marginLeft: 'auto', flex: 'none' }}
              onClick={() => setOn([...on, { left: '', right: '' }])}
            >
              {t('ai.report.source.joinAddKey', { defaultValue: zh ? '添加关联键' : 'Add key' })}
            </Button>
          </div>
        </Group>

        {/* 预览那句错**摆在配置底下**，不摆脚上：它说的是「这样配不出来」，是这一段配置的结果；
            脚上那一格留给**读数**（行数对比）。从前它俩同挤在脚上，一句长报错会把两颗按钮挤出
            视野。 */}
        {preview.error ? (
          <div style={{ ...TEXT.hint, color: '#cf1322', whiteSpace: 'pre-line', wordBreak: 'break-word' }}>
            {preview.error}
          </div>
        ) : null}
      </div>
    </Modal>
  )
}

/** 关联键那一列。**吃满剩下的宽**（`flex: 1` 配 `minWidth: 0`），它右边没有再多的格子——
 *  与 `ReportPanelKit` 的 `FILL` 是同一件事，这里不 import 它是为了让本文件只依赖那两样
 *  （`GAP` / `TEXT`）：弹窗不是面板，摆法各算各的。 */
const FILLCOL: CSSProperties = { flex: '1 1 0', minWidth: 0, display: 'flex', flexDirection: 'column' }

/** 概览里**有数据**的那些表名。空表（封面页、说明页）不出现在选择器里——与 `commitSources`
 *  那条「空表不成源」同款：选了它也只是配出一条永远 0 行的关联。 */
function sheetNamesOf(ins: DatasetInspectResult): string[] {
  return (ins.sheets ?? []).filter((s) => s.rowCount > 0).map((s) => s.name)
}

/** `ok:false` 时那句话的原文（照实摆出来，不做判断也不改写）。 */
function errOf(ins: DatasetInspectResult): string | undefined {
  return ins.ok ? undefined : ins.message ?? ins.category ?? ins.markdown ?? ''
}
