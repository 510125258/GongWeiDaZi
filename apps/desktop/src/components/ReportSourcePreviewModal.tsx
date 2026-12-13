/** 数据源预览：右栏「数据源」那一块里点一行就弹它。
 *
 *  它回答的是作者在配卡片之前唯一想问的那句话——**这份源里到底是什么**：多少行、哪些列、
 *  前 100 行长什么样、导入时有没有留下要修的毛病。数据全部来自 `dataset-inspect`（与 AI 规划、
 *  与字段下拉**同一条路**，不是第二条取数路），所以屏幕上看到的与模型看到的是同一件事。
 *
 *  三处口径在这里收口（判据在 `lib/report-source-preview.ts`，那份有测试）：
 *
 *  1. **就是一张数据表**。表格里那一格印的是库里的值（`cellOf`），列的顺序按 sidecar 报的清单
 *     ——不是对象键的顺序，那在 JS 里没有保证。
 *  2. **关联源那张表带来源**。右表的列在这个视图里带 `<右表名>·` 前缀，`previewColumnOf` 把前缀
 *     摘到表头那枚小标签上（`客户表`），列名本身只留 `城市`。行数与列名都来自临时视图自己的
 *     画像，所以「一行里哪几列来自关联表」不用另配一份字段来源表——出处就编在列名里。
 *  3. **样例行里零点的时间不印**（`plainText`，与五个渲染面同一条）。
 *
 *  读不出来（数据集被删了、画像算不动、这张 sheet 不在书里）就照实把那句话摆出来
 *  （sidecar 的原话），不假装成一份空数据。
 *
 *  **2026-09-26 的第二轮改版**（用户：「预览中不要分行列了，直接使用表格展示前 100 行数据就行，
 *  关联表格也同理展示，只是带有来源；预览窗口设置最大值，不要固定高度，最大值也是占比实现」）：
 *
 *  - 上一版是**左右两栏**：左「列清单」（列名/类型/空值/唯一值/分布）右「前 N 行」。作者看数据
 *    时眼睛是在右栏的，左栏那五列读数是给「挑字段」用的——而那件事有专门的字段下拉，不必挤在
 *    预览里。现在只剩一张表：**直接把前 100 行印出来**，列的名字就是全部。
 *  - 因为只剩一张表，数据源从 `dataset-profile`（画像）换成 `dataset-inspect`（清单）：关联源的
 *    样例行本来就该是**关联之后**的行（临时视图自己的画像），而画像是主表的，给不出那些列。这
 *    一并消掉了那条「画像只画主表，所以右栏得补一句『不含关联表的列』」的补丁。
 *  - 行数从 50 提到 **100**（`PREVIEW_ROWS`）：既然是给人看数据，就一次看够。喂给模型的仍是 5 行
 *    ——同一个请求字段由调用方点名（见 sidecar `_sample_rows`）。
 *  - 弹窗高度从**定量**改成**上限**（`CAP_RATIO` × 视口，封顶 820）。上一版是 `height`（定高），
 *    三行的表也占一屏；现在短内容自己缩（antd 的 `scroll.y` 是 max-height 语义，表体只长到内容
 *    那么高），长内容长到上限为止——两种情形下这个上限都是视口的一个比例。
 *  - 表体的 `y` **仍是量出来的**，不是算式：上面那几段（关联卡、标题行）的高度随源变，
 *    所以「还剩多少地方给表」只能问当下（`useMeasuredHeight`）。上一版按 `calc(100vh - 470px)`
 *    那种定值猜，卡片少一张就多留一截白、多一张就把末行切掉。
 *
 *  紧接着的第三轮（2026-09-26，用户：「前 5 行共 16 列 移到 上一行中」+「这份数据要留意的只做一个
 *  提示，不需要详情」）两处**都是「这一件事不该独占一行」**：
 *
 *  - 那条表题**并进了标题行**（`shapeText`）。它本来就是
 *    同一句话的另一半——规模读数说的是「这份表多大」，表题说的是「这一屏印了其中几行」，分成两行只是
 *    白占一条（表高是量出来的，少一行表就自己长一截）。**没有另立一句话**：仍是「前 N 行」与
 *    「R 行 · C 列」两半拼起来，只是中间那个分隔符由换行变成了 `·`。
 *  - 「要留意」那一条从**逐条印**改成**标题行右端一颗图标**（`NOTE_ICON`，悬停出详情）：十几条的
 *    源从前能长到 353 高，表被压掉大半屏，而它要说的事只是「这份数据有毛病，去查一下」。这一步
 *    走过头两版（逐条 → 一行琥珀横条），最后落到**一个像素都不占**的那一颗上。
 *
 *  **第四轮**（同一天，用户：「预览中把关联键也独立出来」）是这几轮里唯一**往大里改**的一句：关联
 *  那两块本来是**一张卡里的两行**（「主表 ⇄ 关联表 + 连接方式 + 行数读数」/「关联键 …」），现在各自
 *  一个框（`KEY_CARD` 是横着排的一行，与 `JOIN_CARD` 同色）——**两件事，两个框**。
 *
 *  **第五轮**（同一天，用户：「把关联移到卡片底部，也就是关闭同行靠左」）：那两块从**表上面**挪到
 *  弹窗 footer 里、与「关闭」**同一行靠左**。表上面于是只剩**标题行**一段（`chrome` 由 110 掉回
 *  19，那一截全归表），关联那两块仍在同一个框里说话，只是改在卡片底部说——与它对话的那颗按钮
 *  本来就在那儿。两轮合起来的口径是「关联自己一块、但别占表上面的地方」。下面是它们共用的常量。
 *
 *  与右栏那张关联子卡片**共用同一批词**（`joinRows` / `joinInner` / `joinLeft` / `joinKeysLabel`
 *  / `joinMainLabel` / `joinWithLabel`）——同一件事在两处的说法必须一样，否则用户会以为它们
 *  说的不是一回事。
 */
import { Fragment, useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Modal, Spin, Table, Tooltip } from 'antd'
import { ExclamationCircleOutlined, SwapOutlined } from '@ant-design/icons'
import { inspectDatasetById } from '../client-api'
import { cellOf, joinShapeOf, previewColumnOf } from '../lib/report-source-preview'
import { JOIN_ROW_WARN_RATIO } from '../lib/report-sources'
import { overlayContainer } from '../lib/overlay-container'
import { GAP, TEXT } from './ReportPanelKit'
import type { DatasetInspectResult, ReportSourceJoin } from '../lib/office-client'

/** 要预览的那份源。**只带这里真读的字段**：`id` / `datasetId` / `sheet` / `joins` 四样都是文档里
 *  现成的（设计器那一行手上就有），文件名与 frozen 只用来印标题与那句提醒。
 *
 *  `joins` 是**归一之后的一串**（`joinsOf`）：链上可以有两条，存量报表里那个键则是一个对象
 *  ——两种形状在这里是同一件事（见 `report-sources.joinsOf`）。空的一律给 `[]`（不是 `undefined`），
 *  与「没有关联」同一个判据，这一层不必再判一次 `?? []`。 */
export interface SourcePreviewTarget {
  id: string
  datasetId?: string
  sheet?: string
  joins?: ReportSourceJoin[]
  /** 真实文件名（右栏那一行印的是去扩展名的，这里印完整那个；认不出来就没有这一项） */
  fileName?: string
  /** 这一份没能物化时 sidecar 记下的原因（同右栏那一行的 ⚠） */
  frozen?: string
}

/** 预览印几行。**与 sidecar 画像里存的那一份对上**（`datasets.MAX_SAMPLE_ROWS`）：要更多就得
 *  先改那边并重建画像——屏幕上印的必须是画像里真有的，不能另开一条取数路（§17 那条教训）。
 *  行数由 `dataset-inspect` 的 `sampleRows` 请求字段点名要，喂模型那条路仍是 5 行。 */
const PREVIEW_ROWS = 100

/** 弹窗宽。**宽到横着放得下一份宽表**，窄窗（`94vw` 不到 1200 时）跟着窗口缩，不横向溢出
 *  ——antd 那层 `max-width: calc(100vw - 32px)` 也还在底下兜着。
 *
 *  **导出**：同一天加的「查看 DATASET」那张表是同一族的第二个窗口（尺寸口径、表高怎么算、
 *  格子怎么截，一个字都不该另写一套），那几样从这儿取。口径本身仍由本文件定义——它是第一个
 *  这么量的窗口，判据（`report-preview-window.spec.ts`）也钉在这一份上。 */
export const MODAL_W = 'min(1200px, 94vw)'

/** 弹窗主体的**上限**（不是高度）：视口的一个比例，封顶 820。
 *
 *  78 这个数不是拍的：弹窗整高 = 主体 + 标题栏（约 56）+ 脚（约 64），`78vh` 再扣掉这 120 上下
 *  的框，任何窗口高度下整只弹窗都还在视口里（窗口高过 545 就成立）。**短内容不会撑到这个数**
 *  ——三行的表就只占三行高，弹窗跟着缩（用户：「设置最大值，不要固定高度」）。 */
const CAP_RATIO = 0.78
const CAP_MAX = 820

/** antd `size="small"` 表格**表头**的高度（浏览器里量的）。
 *
 *  `scroll.y` 说的是**表体**能有多高，它不含表头；而量到的是「还剩多少地方」，扣掉表头才是表体
 *  能用的那一段。扣多了表尾留白，扣少了末行被切一半。 */
export const TABLE_HEAD_H = 39

/** 表高托底：窗口压到很矮时不再跟着缩，改由外层那条兜底滚动接住（见下面主体那层）。与其把表压成
 *  一条缝，不如留住还能读的几行。 */
export const MIN_TABLE_H = 120

/** 每一列的宽。定宽 + 横向 `max-content`：列少时铺得开，列多时横向滚动而不是把每列挤成一条缝。 */
export const COL_W = 150

/** 一枚淡色小标签（表名、连接方式、关联列的来源）。与右栏那几枚同一条（999 圆角 + 淡底 + 不给色值）。 */
export const PILL: CSSProperties = {
  flex: 'none',
  padding: '0 6px',
  borderRadius: 999,
  background: 'rgba(0, 0, 0, .06)',
  lineHeight: '16px',
  whiteSpace: 'nowrap',
}

/** 关联那一段的卡片：淡蓝底 + 淡边（与右栏那张关联子卡片同一套色）。`flex: none` + 内容宽：它住在
 *  弹窗 footer 那一行里（与「关闭」同一行，2026-09-26 起），**不再撑满一行**，宽度就是里面那些字
 *  的宽度——所以行数读数紧跟在连接方式那枚胶囊后面（从前它靠 `marginLeft: 'auto'` 顶到弹窗右沿，
 *  那时这张卡是整宽的）。 */
const JOIN_CARD: CSSProperties = {
  border: '1px solid #e8eef7',
  borderRadius: 6,
  padding: GAP.field,
  background: '#f5f8fd',
  display: 'flex',
  flexDirection: 'column',
  gap: GAP.row,
  flex: 'none',
  minWidth: 0,
}

/** 「关联键」那一块：与左边那张**同一套色，但各自一个框**（2026-09-26 用户：「预览中把关联键也
 *  独立出来」）。它是**横着排**的（标注 + 几枚胶囊），不是一列。 */
const KEY_CARD: CSSProperties = {
  ...JOIN_CARD,
  flexDirection: 'row',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: GAP.row,
}

/** 「要留意」这一件事：**标题行右端的一颗图标**（2026-09-26 用户：「警告在右侧添加一个图标用来
 *  hover，不要整体行」）。
 *
 *  这条走过三版，方向一直是**地方越占越少**：①逐条印成一列（关联源十几条的能长到 353 高，表被
 *  压掉大半屏）→ ②一行琥珀色横条 + 末尾条数 → ③就是这颗图标。现在它**一个像素都不占**（12 的
 *  图标挂在标题行的行高里），详情全在它的 Tooltip 上（悬停才出，见 `NOTE_TIP`）。
 *
 *  挂的位置是**标题行最右**（规模读数的右边）：那一行本来就有「这份表多大」，而「这份数据有毛病」
 *  是同一个话题的补充，摆在一处才找得到。琥珀色沿用原卡片的那一支（`#d48806`）。 */
const NOTE_ICON: CSSProperties = {
  flex: 'none',
  color: '#d48806',
  cursor: 'help',
}

/** 「要留意」那十几条详情在 Tooltip 里的那一摞：**宽一点、高了就自己滚**。
 *
 *  宽 640（用户：「tips加宽」）：那些句子本身是长的（「这份数据源没能生成物化数据（这张报表没有取数
 *  组件…）」），420 宽时一条要折三行、十几条叠起来五百多高；加宽之后折的行数少了，整摞也矮下来。
 *  条的数目没有上限（一列一条「只有一个取值」），所以仍留 `maxHeight` + `overflow: auto` 兜底。 */
const NOTE_TIP: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: GAP.label,
  maxHeight: 320,
  overflow: 'auto',
}

/** 那摞详情的 Tooltip 有多宽。 */
const NOTE_TIP_W = 640

/** 长名字统一走它（省略号 + 悬停看全）。表格名、文件名、列名都可能很长，而它们所在的那些行里
 *  还有别的字要读，不能被名字顶出去。 */
export const ELLIPSIS: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }

/** 主体此刻的上限（视口比例，封顶 `CAP_MAX`）。**读 `window` 是因为它只跟窗口有关**：弹窗里
 *  有什么内容都影响不到它，所以不存在「内容高→上限变→内容变」的回环。 */
function capOf(): number {
  if (typeof window === 'undefined') return CAP_MAX
  return Math.min(CAP_MAX, Math.round(window.innerHeight * CAP_RATIO))
}

/** 窗口一变就跟着重量。SSR（`window` 不在）时给封顶那个数。 */
export function useViewportCap(open: boolean): number {
  const [cap, setCap] = useState(capOf)
  useEffect(() => {
    if (!open) return
    const onResize = () => setCap(capOf())
    onResize()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [open])
  return cap
}

/** 量一块地方现在有多高（`ResizeObserver`），喂给表格的 `scroll.y`。
 *
 *  `open` 进依赖：关着的时候这块 DOM 根本不在，只看 `ref` 的话第一次挂上不会重量。 */
export function useMeasuredHeight(ref: RefObject<HTMLDivElement | null>, open: boolean): number {
  const [h, setH] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!open || !el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setH(el.clientHeight))
    ro.observe(el)
    setH(el.clientHeight)
    return () => ro.disconnect()
  }, [ref, open])
  return h
}

export function ReportSourcePreviewModal({
  open,
  projectId,
  source,
  onCancel,
}: {
  open: boolean
  projectId: string
  /** 要预览的那份源（`null` = 关闭中，什么都不读） */
  source: SourcePreviewTarget | null
  onCancel: () => void
}) {
  const { t, i18n } = useTranslation()
  const zh = (i18n.language || 'zh-CN').toLowerCase().startsWith('zh')

  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [ins, setIns] = useState<DatasetInspectResult | undefined>()

  const cap = useViewportCap(open)
  /** 表上面那一段（标题行）——**要量的就是它**，所以表本身不在里面：表高是拿这个数算出来的，
   *  表再进这个框就成了自己决定自己多高的回环。关联那两块 2026-09-26 起挪到了**卡片底部**
   *  （与「关闭」同行），本就不在表上面，也就不进这个数。 */
  const chromeRef = useRef<HTMLDivElement>(null)
  const chrome = useMeasuredHeight(chromeRef, open)

  /** 这份源声明的**链**（0 条 / 1 条 / 任意多条）。空的一律 `[]`：这一层每一处只问「有没有关联」，
   *  而「空数组」与「没有这个键」在这里是同一件事（归一在设计器那边就做完了，见 `joinsOf`）。 */
  const joins = source?.joins ?? []

  /** 读哪一份，看的是这四个字段（不是 `source` 那个对象本身）：设计器那边它是每帧现造的，
   *  按引用比会把每一次重渲染都变成一次清单重算。 */
  const key = source
    ? `${source.datasetId ?? ''}|${source.sheet ?? ''}|${source.joins?.length ? JSON.stringify(source.joins) : ''}`
    : ''
  useEffect(() => {
    if (!open || !source?.datasetId) {
      setIns(undefined)
      setErr('')
      setBusy(false)
      return
    }
    let alive = true
    setBusy(true)
    setErr('')
    setIns(undefined)
    const datasetId = source.datasetId
    // 空的一律 `undefined`：`dataset-inspect` 那边「带了 join」就要求同时写 sheet（否则
    // ARG_INVALID），一个空数组会被它读成「带了 join」（同 `report-sources.joinOfSource`）。
    const joins = source.joins?.length ? source.joins : undefined
    void (async () => {
      // 存量源（没有 `sheet` 的那种）按老规矩看**第一张表**：清单不给 sheet 时回的是全书概览
      // （只有表名与列名，没有样例行），得再点一次名才拿得到数据。
      const sheet =
        source.sheet ?? (await inspectDatasetById(projectId, datasetId)).sheets?.[0]?.name
      return inspectDatasetById(projectId, datasetId, sheet, joins, { sampleRows: PREVIEW_ROWS })
    })()
      .then((res) => {
        if (!alive) return
        setIns(res)
        setBusy(false)
        // 读不出来照实说（数据集被删、画像算不动、这张 sheet 不在书里）——不假装成一份空数据
        if (!res.ok) setErr(res.message ?? res.category ?? '')
      })
      .catch((e: Error) => {
        if (!alive) return
        setBusy(false)
        setErr(e.message)
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId, key])

  /** 链上每一张关联表的表名——列头上那枚「来源」标签按它们认前缀（见 `previewColumnOf`）。 */
  const rightSheets = joins.map((j) => j.with.sheet)
  /** 表头那几栏。**`dataIndex` 不用**（列名里可能有 `.`，antd 会把字符串键当路径去取）：
   *  取值一律走 `render` 自己按完整列名去拿。 */
  const cols = (ins?.columns ?? []).map((c) => previewColumnOf(c.name, rightSheets))
  const columns = cols.map((c) => ({
    key: c.key,
    width: COL_W,
    ellipsis: true,
    title: c.source ? (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: GAP.label, maxWidth: '100%', minWidth: 0 }}>
        <span style={ELLIPSIS} title={c.key}>
          {c.name}
        </span>
        {/* 来源那一枚：右表的列在这个视图里带 `<右表名>·` 前缀，摘下来摆在这儿说清出处 */}
        <span style={{ ...PILL, ...TEXT.label, ...ELLIPSIS }}>{c.source}</span>
      </span>
    ) : (
      <span style={ELLIPSIS} title={c.key}>
        {c.name}
      </span>
    ),
    render: (_: unknown, row: Record<string, unknown>) => cellOf(row[c.key]),
  }))

  const samples = ins?.sampleRows ?? []
  const shape = joinShapeOf(ins)
  const issues = ins?.qualityIssues ?? []
  const colCount = cols.length
  /** 关联把行数放大了几倍时那一行读数上琥珀色。判据与右栏那一行**同一个常量**，不另立一条。 */
  const blown = !!shape && shape.leftRows > 0 && shape.rows / shape.leftRows > JOIN_ROW_WARN_RATIO
  /** 表体最多能有多高 = 上限 − 上面那几段 − 两者之间的间距 − 表头。托底见 `MIN_TABLE_H`。 */
  const bodyH = Math.max(MIN_TABLE_H, cap - chrome - GAP.field - TABLE_HEAD_H)

  /** 标题行右上角那串读数。**「前 N 行」并进这一行**（2026-09-26，用户：把表题移到上一行）：
   *  它从前自己占一行（`前 5 行　共 16 列`），而这两件事与这一行的规模读数本来就是同一句话的
   *  两半——分两行只是让表上面凭空多出一条（表高是量出来的，少一行表就自己长一截）。
   *
   *  四个分支 = 有关联 × 有样例行。**有关联时不报行数**（理由见上面那一行读数旁的注释），
   *  空表（一条样例行都没有）时不报「前 0 行」——那种情形由表那一层照实说「一行数据都没有」。 */
  const shapeText = !ins?.ok
    ? ''
    : joins.length
      ? samples.length
        ? t('ai.report.source.previewSampleColsOnly', {
            n: samples.length,
            cols: colCount.toLocaleString(),
            defaultValue: zh
              ? `前 ${samples.length} 行 · ${colCount.toLocaleString()} 列`
              : `${samples.length} shown · ${colCount.toLocaleString()} columns`,
          })
        : t('ai.report.source.previewColsOnly', {
            cols: colCount.toLocaleString(),
            defaultValue: zh ? `${colCount.toLocaleString()} 列` : `${colCount.toLocaleString()} columns`,
          })
      : samples.length
        ? t('ai.report.source.previewSampleShape', {
            n: samples.length,
            rows: (ins.rowCount ?? 0).toLocaleString(),
            cols: colCount.toLocaleString(),
            defaultValue: zh
              ? `前 ${samples.length} 行 · 共 ${(ins.rowCount ?? 0).toLocaleString()} 行 · ${colCount.toLocaleString()} 列`
              : `${samples.length} of ${(ins.rowCount ?? 0).toLocaleString()} rows · ${colCount.toLocaleString()} columns`,
          })
        : t('ai.report.source.previewShape', {
            rows: (ins.rowCount ?? 0).toLocaleString(),
            cols: colCount.toLocaleString(),
            defaultValue: zh
              ? `${(ins.rowCount ?? 0).toLocaleString()} 行 · ${colCount.toLocaleString()} 列`
              : `${(ins.rowCount ?? 0).toLocaleString()} rows · ${colCount.toLocaleString()} columns`,
          })

  /** 「要留意」那一条里的话。**物化的原因排在最前**：它说的是「这份源现在不跟着筛选走」，
   *  比某一列有几个空值要紧得多。 */
  const notes = [
    source?.frozen
      ? t('ai.report.source.frozen', {
          reason: source.frozen,
          defaultValue: zh
            ? `这份数据源没能生成物化数据（${source.frozen}）。它的卡片仍会显示数据，但不随筛选变化。`
            : `This source could not be materialized (${source.frozen}). Its cards still show data, but they do not follow the filters.`,
        })
      : '',
    ...issues,
  ].filter(Boolean)

  const mainName = source?.sheet ?? source?.id ?? ''
  const sheetName = ins?.sheet ?? source?.sheet ?? ''

  return (
    <Modal
      title={t('ai.report.source.preview', { defaultValue: zh ? '预览数据源' : 'Data preview' })}
      open={open}
      onCancel={onCancel}
      getContainer={overlayContainer}
      width={MODAL_W}
      // 主体**只有上限**（`cap`），高度随内容：三行的表就弹一个三行高的框，一百行才长到上限。
      // 配 `centered` 让整只弹窗居中——不定高时 antd 是靠 `top: 100px` 往下排的，短内容贴着
      // 屏幕上沿会像挂在那儿。
      centered
      styles={{ body: { paddingTop: GAP.block, paddingBottom: GAP.block } }}
      footer={
        // 「关联」那两块挪到了**卡片底部**、与「关闭」**同一行靠左**（2026-09-26 用户：「把关联移到
        // 卡片底部，也就是关闭同行靠左」）。它们从前挤在表上面那一段里，把表往下压——那里是量出来的
        // 高度（`chrome`），少一段表就自己长一截。左边那一组（有关联才在）靠左，`关闭` 用
        // `marginLeft: 'auto'` 顶到右沿——**不用 `space-between`**：窄窗里那一行会换行，而换行后
        // 的最后一行只有一个孩子时，`space-between` 会把它按到**左**边去（量到的：395 宽的窗口里
        // 「关闭」跑到了第 37 列）。
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: GAP.field,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: GAP.field, flexWrap: 'wrap', minWidth: 0 }}>
            {/* 怎么关联的。与右栏那张关联子卡片**同一批词**（表名 Tooltip 说全谁是主表、连接方式、
                主表 → 关联后的行数）——同一件事在两处的说法必须一样。
                链上（两条）那三样各自的排法：名字依旧是一行 `A ⇄ B ⇄ C`（右栏链头同一个写法），
                连接方式**一条一枚**（各带序号，与键那一块的序号对上），行数仍是**整条链**那一句
                （`shape` 读的就是整链之后的读数，见右栏那段变量注释）。 */}
            {joins.length ? (
              <div style={JOIN_CARD}>
                <div style={{ display: 'flex', alignItems: 'center', gap: GAP.row, flexWrap: 'wrap', minWidth: 0 }}>
                  <Tooltip
                    title={t('ai.report.source.joinMainLabel', {
                      name: mainName,
                      defaultValue: zh ? `主表：${mainName}` : `Main: ${mainName}`,
                    })}
                  >
                    <span style={{ ...TEXT.title, flex: '1 1 0', ...ELLIPSIS }}>{mainName}</span>
                  </Tooltip>
                  {joins.map((j, i) => (
                    <Fragment key={i}>
                      <SwapOutlined style={{ ...TEXT.hint, color: '#8c94a8', flex: 'none' }} />
                      <Tooltip
                        title={t('ai.report.source.joinWithLabel', {
                          name: j.with.sheet,
                          defaultValue: zh ? `关联表：${j.with.sheet}` : `Joined: ${j.with.sheet}`,
                        })}
                      >
                        <span style={{ ...TEXT.title, flex: '1 1 0', ...ELLIPSIS }}>{j.with.sheet}</span>
                      </Tooltip>
                    </Fragment>
                  ))}
                  {/* 一条时那一枚不写序号（它就是这条关联本身）；链上要写，不然两枚胶囊读不出
                      哪个是第 1 条。 */}
                  {joins.map((j, i) => (
                    <span key={i} style={PILL}>
                      {joins.length > 1 ? `${i + 1} ` : ''}
                      {j.type === 'inner'
                        ? t('ai.report.source.joinInner', { defaultValue: zh ? '内连接' : 'inner join' })
                        : t('ai.report.source.joinLeft', { defaultValue: zh ? '左连接' : 'left join' })}
                    </span>
                  ))}
                  {/* 关联还没算出来（`shape` 还没回来）时**什么都不印**——半截数字比没有数字更糟。 */}
                  {shape ? (
                    <span
                      style={{
                        ...TEXT.hint,
                        color: blown ? '#d48806' : '#8c94a8',
                        flex: 'none',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {t('ai.report.source.joinRows', {
                        left: shape.leftRows.toLocaleString(),
                        rows: shape.rows.toLocaleString(),
                        defaultValue: zh
                          ? `主表 ${shape.leftRows.toLocaleString()} 行 → 关联后 ${shape.rows.toLocaleString()} 行`
                          : `${shape.leftRows.toLocaleString()} rows → ${shape.rows.toLocaleString()} rows after the join`,
                      })}
                    </span>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* 按哪些列对上。**自己一块**（2026-09-26 用户：「预览中把关联键也独立出来」）：
                左边那块说「哪两张表、怎么连、行数变成多少」，这块说「靠哪几列对上」——两件事，
                两个框。从前它们挤在同一张卡里的两行，读起来像是一句话的后半截。
                链上**按条分组**：每一组前面一个序号（与上面那几枚连接方式胶囊的序号对上），
                第 2 条那几枚键写的是第 1 条带进来的列（`客户·区域`），不分组就是一堆分不出
                谁跟谁对上的胶囊。 */}
            {joins.some((j) => j.on.length) ? (
              <div style={KEY_CARD}>
                <span style={{ ...TEXT.label, flex: 'none' }}>
                  {t('ai.report.source.joinKeysLabel', { defaultValue: zh ? '关联键' : 'Keys' })}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: GAP.row, flexWrap: 'wrap', minWidth: 0 }}>
                  {joins.map((j, i) => (
                    <Fragment key={i}>
                      {joins.length > 1 ? (
                        <span style={{ ...TEXT.label, color: '#8c94a8', flex: 'none' }}>{i + 1}</span>
                      ) : null}
                      {j.on.map((p, k) => (
                        <Tooltip
                          key={k}
                          title={t('ai.report.source.joinKeyTip', {
                            left: p.left,
                            right: p.right,
                            defaultValue: zh ? `主表 ${p.left} = 关联表 ${p.right}` : `main ${p.left} = joined ${p.right}`,
                          })}
                        >
                          <span
                            style={{
                              padding: '0 8px',
                              borderRadius: 999,
                              background: '#fff',
                              border: '1px solid #e8eef7',
                              ...TEXT.label,
                              lineHeight: '18px',
                              maxWidth: '100%',
                              ...ELLIPSIS,
                            }}
                          >
                            {p.left} = {p.right}
                          </span>
                        </Tooltip>
                      ))}
                    </Fragment>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
          <Button onClick={onCancel} style={{ flex: 'none', marginLeft: 'auto' }}>
            {t('ai.common.close', { defaultValue: zh ? '关闭' : 'Close' })}
          </Button>
        </div>
      }
    >
      {/* 上限落在**这一层**（自己的 div，不是 `styles.body`）：body 那圈内边距就进不了减法，
          下面量到的 `chrome` 与它同处一个坐标系。`overflow: auto` 是托底——窗口矮到连
          `MIN_TABLE_H` 都放不下时，由它接住，免得内容从弹窗里戳出去。 */}
      <div
        style={{
          maxHeight: cap,
          overflow: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: GAP.field,
        }}
      >
        <div ref={chromeRef} style={{ display: 'flex', flexDirection: 'column', gap: GAP.field, flex: 'none', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: GAP.field, minWidth: 0 }}>
            <span style={{ ...TEXT.title, ...ELLIPSIS }} title={source?.fileName ?? source?.id}>
              {source?.fileName ?? source?.id ?? ''}
            </span>
            {sheetName ? <span style={PILL}>{sheetName}</span> : null}
            <span style={{ flex: 1 }} />
            {/* 规模读数 + 这份预览印了几行（`shapeText`，**一行装下**）。有关联时不报行数：
                那一行主表 → 关联后的读数在下面那张卡片上，两处都印的话，两个不一样的数并排
                摆着，读起来像是有两个行数。 */}
            <span style={{ ...TEXT.hint, color: '#8c94a8', flex: 'none', whiteSpace: 'nowrap' }}>
              {shapeText}
            </span>
            {/* 「要留意」那颗（有毛病才在）。**摆在这一行的最右**：紧凑到不占一行，所以要挂在
                一个每次都会读到的地方（详情在悬停里，见 `NOTE_TIP`）。 */}
            {notes.length ? (
              <Tooltip
                overlayStyle={{ maxWidth: NOTE_TIP_W }}
                title={
                  <div style={NOTE_TIP}>
                    {/* 第一行是那句老话：一颗光秃秃的 ⚠ 悬上去得先知道它在说什么 */}
                    <span style={{ fontWeight: 600 }}>
                      {t('ai.report.source.previewNotes', {
                        defaultValue: zh ? '这份数据要留意的' : 'Worth knowing about this data',
                      })}
                    </span>
                    {notes.map((s, i) => (
                      <span key={i}>{s}</span>
                    ))}
                  </div>
                }
              >
                <ExclamationCircleOutlined style={{ ...TEXT.hint, ...NOTE_ICON }} />
              </Tooltip>
            ) : null}
          </div>
        </div>

        {busy ? (
          <div style={{ padding: 32, textAlign: 'center' }}>
            <Spin size="small" />
          </div>
        ) : err ? (
          <div style={{ ...TEXT.hint, color: '#cf1322' }}>{err}</div>
        ) : !cols.length ? (
          <div style={{ ...TEXT.hint, color: '#8c94a8' }}>
            {t('ai.report.source.previewNoColumns', {
              defaultValue: zh ? '这份数据源里没有可读的列' : 'This source has no readable columns',
            })}
          </div>
        ) : !samples.length ? (
          <div style={{ ...TEXT.hint, color: '#8c94a8' }}>
            {t('ai.report.source.previewNoSample', { defaultValue: zh ? '这张表一行数据都没有' : 'This sheet has no rows' })}
          </div>
        ) : (
          /* 表本身。`flex: none`：它的高度由上面的算式定死（`scroll.y`），不参与伸缩。
             每一格**一行 + 省略号**（`ellipsis: true`：antd 顺手把 `table-layout` 钉成 fixed，
             文本超宽就截断，悬停由原生 `title` 补全）——一格长文本（备注、地址）从前能把那一行
             顶到十来行高，一百行的表就只剩两三行可见。 */
          <Table
            size="small"
            rowKey="__i"
            pagination={false}
            columns={columns}
            // 样例行是**对象数组**：列的顺序按 sidecar 报的清单（不是对象键的顺序，那在 JS 里没有保证）
            dataSource={samples.map((r, i) => ({ ...r, __i: i }))}
            scroll={{ x: 'max-content', y: bodyH }}
          />
        )}
      </div>
    </Modal>
  )
}
