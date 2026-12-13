/** 数据源预览弹窗（右栏点一行就弹的那个）要的那点判据。
 *
 *  为什么不写在组件里：这里每一格都有一条「宁可空着也不猜」的规矩——关联列的前缀认不出来
 *  就整段照印（不硬切 `·`，文件名里带 `·` 的会错位）、样例行里对象不印 `[object Object]`、
 *  关联后的行数两个数缺一个就整行不印。摆在组件里就只能靠眼睛看，而这几条错掉的样子都是
 *  「屏幕上有个数、那个数不是这份数据的」。
 */
import { plainText } from './report-format'
import type { DatasetInspectResult } from './office-client'

/** 关联视图里右表列名的分隔符。**与 sidecar 的 `report_join.JOIN_SEP` 同源**：那边
 *  `SELECT r.<列> AS "<右表名>·<列名>"`，这边照着切回去。两处任一处改了，另一处必须跟着改。 */
const JOIN_SEP = '·'

/** 预览表里的一列：表头印什么、取哪一格、是不是从关联表来的。 */
export interface PreviewColumn {
  /** 样例行里的取值键 = sidecar 报的**完整**列名（关联列带 `<右表名>·` 前缀） */
  key: string
  /** 表头印的名字：关联列**去掉前缀**，改由 `source` 那枚小标签说清来处。前缀认不出来时
   *  `name` 就是 `key` 原样——宁可多印一段前缀，也不去猜哪一段是表名。 */
  name: string
  /** 这一列来自哪张关联表（主表的列没有这一项） */
  source?: string
}

/** 一列 → 预览表的那一栏。
 *
 *  **`source` 是从列名自己身上读出来的**，不是另配的一份「字段来源」表：sidecar 造关联视图时
 *  就已经把出处编进了列名（`客户表·城市`），预览照原样印出来，两处的说法就不可能对不上。
 *  `rightSheets` 为空（主表自己的列、或不带关联的源）时一律不带前缀。
 *
 *  **链上是**一串表名**（§21）：第 1 条把 `客户·…` 带进来、第 2 条把 `区域表·…` 带进来，所以
 *  认前缀要把链上每一张右表都比一遍——只比第一条的话，第 2 条带进来那几列会被当成主表自己的列
 *  （表头多印一段前缀、还没有来源那枚标签）。比的是**链上的顺序**：同名前缀不可能有两个
 *  （同一张表在链上出现两次由 sidecar 的 DUPLICATE_JOIN 拒）。 */
export function previewColumnOf(colName: string, rightSheets?: readonly string[]): PreviewColumn {
  const hit = rightSheets?.find((n) => n && colName.startsWith(`${n}${JOIN_SEP}`))
  return hit ? { key: colName, name: colName.slice(hit.length + JOIN_SEP.length), source: hit } : { key: colName, name: colName }
}

/** 样例行里的一格。
 *
 *  对象/数组走 JSON——`String({})` 是 `[object Object]`，那一格等于什么都没说；而 sidecar
 *  落库时列都是标量，这一支只在「库里存了嵌套」这种意外形状上才走到。其余走 `plainText`
 *  （零点的时间不印，与五个渲染面同一条：样例行也是给人看的字）。 */
export function cellOf(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'object') {
    try {
      return JSON.stringify(v)
    } catch {
      return String(v)
    }
  }
  return plainText(v)
}

/** 关联后那一行的读数（`dataset_inspect` 带 `join` 时才有 `leftRowCount`）。取不到就 `undefined`
 *  ——半截数字（有行数没主表行数）比没有数字更难读，与右栏那一行同一条。 */
export function joinShapeOf(
  ins: DatasetInspectResult | undefined,
): { rows: number; leftRows: number } | undefined {
  if (!ins?.ok || typeof ins.rowCount !== 'number' || typeof ins.leftRowCount !== 'number') return undefined
  return { rows: ins.rowCount, leftRows: ins.leftRowCount }
}
