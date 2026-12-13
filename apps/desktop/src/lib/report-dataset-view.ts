/** 「查看 DATASET」那张表要的那点判据：一份解开的 cube → 屏幕上印的那张表。
 *
 *  为什么不写在组件里：这里每一条都是「宁可空着也不猜」的规矩——行轴列取的是**字典里那个取值**
 *  （不是下标）、指标列只印**真在行块里存着**的那几种、印不下的行只报数不硬塞。摆在组件里就只能
 *  靠眼睛看，而这几条错掉的样子都是「屏幕上有个数、那个数不是这份数据里的」。
 *  （同一条纪律的姊妹见 `report-source-preview.ts`。）
 *
 *  **读的是落盘那份 cube 自己**，不是 DuckDB、也不是报表定义：物化数据是「这份产物里到底包了
 *  哪些数」的唯一答案。所以这里没有取数、没有筛选、没有组件——一张表就是「这份 cube 的全部行」，
 *  换个组件看（合并、截断、按筛选收窄）是渲染面的事，不在这里重做一遍。
 */
import { numberText } from './report-format'
import { cellOf } from './report-source-preview'
import type { CubeGrain, CubePrim, DecodedCube } from './report-dataset'

/** 表里的一列：表头印什么、这一格从哪儿取。 */
export interface DatasetViewColumn {
  key: string
  /** 表头印的那一句 */
  title: string
  /** 悬停看全（名字可能很长；行轴列捎上类型） */
  full: string
  /** 指标列（取值走 `cols.prims` 的数值）/ 行轴列（取值走 grain 那份字典） */
  measure: boolean
}

export interface DatasetViewTable {
  columns: DatasetViewColumn[]
  /** 要印的那几行，每行与 `columns` **同序**、且**已经成文** */
  rows: string[][]
  /** 这份 cube 一共多少行（`rows` 只印得下前几行） */
  rowCount: number
  /** 没有逐行值的那几项指标（`distinct` / `minval` / `maxval`）——印不成列，收成一条读数 */
  derived: string[]
}

/** 一次印几行。cube 的行数是**分组组合数**，不是源表行数（预聚合的意义就在这儿）：常见几十上百行，
 *  极端的明细型报表能到几千。那就只印前这些行，末尾那条读数把总数报出来。
 *
 *  与数据源预览那份（`PREVIEW_ROWS` = 100）不是同一个数、也不该是：那边印的是**原始数据**的样例
 *  行，这边印的是**这份产物里全部**的物化行——同一件事在两处的「够看」本来就不一样。 */
export const DATASET_VIEW_ROWS = 200

/** 一项指标的表头。`sql` 是 sidecar 造 cube 时写下的那条聚合式（`SUM(销售金额)` / `COUNT(*)`），
 *  它比 id（`p3`）说的是同一件事而更像人话。
 *
 *  **不带 float 列的那三种没有 `sql`**（它们是「非数值列的 MIN/MAX」与「COUNT(DISTINCT)」，
 *  见 `report_cube._decompose`），但它们都挂着一列行轴（`grain`）——那一列的名字就是这条聚合式
 *  的入参，照着拼回去：`COUNT(DISTINCT 订单号)` / `MIN(签约日期)`。少了这一步，窗口里就会印出
 *  `p0` 这样的内部 id，而那一句本来是在跟人说「有哪几项没印出来」。 */
function primTitle(p: CubePrim, grain: CubeGrain[]): string {
  if (p.sql && p.sql.trim()) return p.sql
  const col = p.grain === null || p.grain === undefined ? undefined : grain[p.grain]?.name
  if (col) {
    if (p.kind === 'distinct') return `COUNT(DISTINCT ${col})`
    if (p.kind === 'minval') return `MIN(${col})`
    if (p.kind === 'maxval') return `MAX(${col})`
  }
  // 拼不出来就退回 id：宁可印一个内部名字，也不编一个可能不对的式子出来
  return p.id
}

/** 一份 cube → 这张表。
 *
 *  列序 = 行轴列在前、指标列在后（与 sidecar 那条 SELECT 同序：左边是分组维度、右边是量）。
 *  行序 = cube 里那一份原样（它已经是排好序的）。
 *
 *  `maxRows` 只截**印出来的行**，`rowCount` 报的仍是 cube 自己的行数——半截数字（印了 200 行就说
 *  这份数据 200 行）比没有数字更难读。 */
export function datasetViewOf(cube: DecodedCube, maxRows: number = DATASET_VIEW_ROWS): DatasetViewTable {
  const { header, cols } = cube
  const columns: DatasetViewColumn[] = []
  /** 与 `columns` 同序：第 i 列的第 r 行印什么。列定下来才敢定行，所以两件事一起攒。 */
  const cells: ((r: number) => string)[] = []

  header.grain.forEach((g, i) => {
    const idx = cols.grain[i] ?? []
    columns.push({ key: `g${i}`, title: g.name, full: `${g.name} · ${g.type}`, measure: false })
    // 行块里存的是**字典下标**，印出来必须是字典里那个取值——印下标就是「地区 3」
    cells.push((r) => cellOf(g.dict[idx[r]]))
  })

  const derived: string[] = []
  for (const p of header.prims) {
    const vals = cols.prims[p.id]
    if (!vals) {
      // 不带 float 列的那三种（`distinct` / `minval` / `maxval`）：它们的值只在**分组内**成立
      // （遇到过哪些下标、字典里最小最大的那个值），行块里没有它们的位置。照实收进读数，
      // 不在这里摆一列空格子——那一列看上去像「这几项没数据」。
      derived.push(primTitle(p, header.grain))
      continue
    }
    const title = primTitle(p, header.grain)
    columns.push({ key: p.id, title, full: title, measure: true })
    // 空格子（cube 里那一格就是 null）印空串：`numberText` 对非数字走 `plainText`，null 落 ''。
    // 顺带把浮点尾巴按全仓那一条（没有格式 = `toLocaleString`）收干净——cube 里是 float64，
    // 一句 `2.3000000000000003` 会让人以为数据就是那样。
    cells.push((r) => numberText(vals[r]))
  }

  const n = Math.max(0, Math.min(cols.rowCount, Math.max(0, maxRows)))
  const rows: string[][] = []
  for (let r = 0; r < n; r += 1) rows.push(cells.map((at) => at(r)))
  return { columns, rows, rowCount: cols.rowCount, derived }
}
