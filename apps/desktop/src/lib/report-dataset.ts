/** `<名>.dataset` —— 物化数据（cube）在客户端的读侧：解码、内容哈希、归并。
 *
 *  **cube 本身的格式由 sidecar 的 `report_cube.py` 单方面决定**（那边 `encode_cube` /
 *  `decode_cube`）。这里只做逆向读取，不参与生成：cube 是保存时由 sidecar 算好、编码好、
 *  gzip 好的，客户端拿到的是 base64 字节，原样落盘、原样内嵌。
 *
 *  外面还套着一层**装帧**（`encodeDataset` / `readDataset`，多源时一份 `.dataset` 装 N 份
 *  cube）——那一层是这边定的：sidecar 从不解开 `.dataset`（它只回逐份的 cube 字节），
 *  装帧的读与写都在客户端，所以往返能在 `report-dataset.spec.ts` 里真跑一遍。单份时**不装帧**，
 *  落盘的就是 cube 本身——存量文件因此一个都不用迁移。
 *
 *  `reduceComponent` 是 `report_cube.reduce_component` 的移植，也是导出 HTML 里那段 runtime
 *  的**唯一实现**——导出时用 `Function.prototype.toString()` 把它整段内联进产物，
 *  所以它必须**自足**：只认自己的四个入参和 JS 内建，不引用本模块的任何其他名字（`cubeWidth`
 *  之类也不行）。这条约束由 `report-dataset.spec.ts` 里那条「把源码抠出来单独跑一遍」的用例守着。
 *
 *  边界（本方案明确否掉的那条路）：这里只做「扁平表上的加法与取极值」，
 *  **不解析过滤条件、不生成 SQL、不复制 `query_dsl` 的任何校验**。筛选在编译期就已经
 *  变成了「这一列允许哪些字典下标」，runtime 见到的只是集合。
 */
// 只是给 `cubeSubtotalsFor` 的返回值起个名（类型导入编译后不留痕，这个模块在运行时仍是零依赖）
import type { SparkSeries, SubtotalRow } from './report-chart'
// 也是类型：`CubeView.having` 转述的就是 query 上那一套算子。`DatasetQueryResult` 是
// `cubePivotTotalsFor` 的返回值——那一份要能被当成「一条查询的结果」用（见 `CellValues.pivotTotals`）
import type { DatasetQueryResult, HavingOp } from './office-client'
// 面包屑的一步。同样只是类型：这个模块内联进产物时，源码里不会出现别的模块的名字
import type { DrillStep } from './report-drill'

/** `<名>.json` 旁边那份 `<名>.dataset`：产物共用一个 stem、落在同一个地方
 *  （见 `report-export.artifactNames`），所以由定义文件的路径直接推得出来。 */
export function datasetPathOf(reportPath: string): string {
  return reportPath.replace(/\.json$/i, '.dataset')
}

/** 行轴上一列：`dict` 是去重后的取值表，行块里存的是它的下标。 */export interface CubeGrain {
  name: string
  type: string
  dict: unknown[]
}

/** 一个可归并原语。`distinct`/`minval`/`maxval` 不带自己的数值列——它们读的是某个
 *  行轴列的字典下标（见 `grain` 字段），所以行被筛掉之后它们自然跟着变小。 */
export interface CubePrim {
  id: string
  kind: 'sum' | 'count' | 'min' | 'max' | 'distinct' | 'minval' | 'maxval'
  sql: string | null
  grain: number | null
}

/** 一个组件在 cube 上的视图：按哪几列分组、度量怎么合并、怎么排序截断。 */
export interface CubeView {
  dims: number[]
  dimNames: string[]
  measures: string[]
  /** 归并树：`{prim}` 或 `{div:[a,b]}` / `{sub:[a,b]}` / `{add:[a,b]}` / `{mul:[a,b]}` /
   *  `{pct:[a]}`（比值的分子分母、减法/加法的左右、乘积的两边、占比的子树各自归并后再算）。
   *  一元节点也存成**单元素数组**，遍历才只有一种形状。节点名单以 `report_cube._TREE_NODES`
   *  为准，两边各写一份（这一份要能整段内联进产物，引不了那边的常量）。 */
  trees: unknown[]
  /** 行轴下标（字符串化的整数）→ 该组件自己的静态过滤允许的字典下标 */
  static: Record<string, number[]>
  sort: [string, 'asc' | 'desc'][]
  limit: number
  /** 下钻阶梯在行轴上的那几列（§7.1）。**可选**：没有阶梯（或存量 cube）时整个键不写。
   *
   *  `grain` 的前几项与 `dims` **指向同几列**——阶梯的前 `n` 项就是画在轴上的那几维
   *  （`report_schema.DRILL_LEVEL_MISMATCH` 保证的），`_Grain.add` 按 SQL 去重，所以
   *  它们在行轴上只占一列。`names` 也照行轴上的名字取（对象形态的维度在轴上的名字是物理列名），
   *  于是 `names.slice(depth)` 与它那几列一一对得上。 */
  drill?: { grain: number[]; names: string[] }
  /** 对照期（T8）：**这一台卡片的对照值怎么来**。只有作者配了 `period` 对照、而这台卡片
   *  又找得到唯一那条日期区间筛选器时才有这一段——没有就整个键不写（表现层判的就是「键在不在」，
   *  与 `drill` 同款）。
   *
   *  - `mode`：`prev`（上一期）/ `yoy`（去年同期）。
   *  - `filter`：**平移哪一条窗**。就是报表里那条日期区间筛选器的 id——它的当前选择在 runtime
   *    手上（`selection`），而「一期有多长」由那条窗自己决定（`periodShiftMonths`）。
   *  - `on`：**对照值是第几棵树**。引擎在这台卡片的 `trees` 末尾多摆一棵与本期相同的树
   *    （`measures[0]`），归并时它改走「平移后的那套桶」——于是对照列与本期列**走的是同一段
   *    取数代码**，差只差一棵掩码。 */
  compare?: { mode: 'prev' | 'yoy'; filter: string; on: number }
  /** 迷你趋势（T9）：**这张 KPI 再按一条日期轴归并一遍**时要换上去的那对维度。有这一段
   *  才画那条小折线——没有就整个键不写（表现层判的就是「键在不在」，与 `drill` / `compare` 同款）。
   *
   *  - `dims` / `dimNames`：**一对**，与视图自己那两个同形。归并时 `sparkSeries` 把这一对
   *    换上去，其余（树、静态过滤、面包屑）原样沿用——所以它是「同一张卡换个粒度再算一次」，
   *    不是另一条取数路径。
   *  - `points`：取末几期。**缺省时由消费方补**（`SPARK_POINTS`），不在这儿写死——这里只是
   *    转述 sidecar 那份定义，作者没写就是没写。
   *
   *  日期那一关在**生成期**判（`report_cube._grain_pass` 第 3c 步，判据是画像的
   *  `is_date_like`：看值不看列名），所以这一段存在就一定是日期轴。 */
  spark?: { dims: number[]; dimNames: string[]; points?: number }
  /** 归并之后的度量筛选（A3，`query.having` 的原样转抄）。`measure` 是 `measures` 里的
   *  **名字**——归并时按它去找输出列（与 `sort` 的 `field` 同一条规则）。
   *
   *  **侧车照抄进视图、由归并层执行**（与 `sort` / `limit` 同一个位置）：放这儿就不必给
   *  `reduceComponent` 那一串调用点各加一个参数——加参数就要五个面各记得传一次，
   *  而漏一个的症状是「屏幕上筛了、导出没筛」。 */
  having?: { measure: string; op: HavingOp; value: number }[]
  /** 归并之后取前 N 组（A3，`query.topN` 的原样转抄）。同上：侧车照抄、归并层执行。 */
  topN?: { measure: string; n: number; order?: 'desc' | 'asc' }
}

/** 一次下钻归并（§7.2 的第五参）。它带的是**面包屑那一条路径**，不是「这台卡片走到第几层」——
 *  路径按**源**共享，每一台卡片各自从它上面认出自己那一段。 */
export interface CubeDrill {
  /** 这台卡片**阶梯上匹配上的前缀长度**（`drillMatchDepth`，按名字比）。它是「换不换维度」的
   *  开关，也是 `L.slice(depth)` 的那个 `depth`：0 = 没下钻（走作者摆的视图，KPI 因此恒 0）。
   *  **与收窄无关**——收窄按 `steps` 走，一条不落（§3.3 规则 1）。 */
  depth: number
  /** 整条面包屑路径：每一级都按**维度名**收窄，与这台卡片有没有阶梯无关。
   *
   *  这一条是「KPI 与跨维度卡片跟随」的落地（§3.6）：「点华东 → KPI 变成华东的数、
   *  按产品类别的表变成华东的产品类别」靠的正是它。早先按**本卡片阶梯的下标**收窄，
   *  于是没阶梯的卡片一级都收不了、阶梯不同的卡片还会锁到另一列上（值不在那列字典里 →
   *  一行不剩），而数字看着「就是少了点」——本仓最贵的那类静默错误。 */
  steps: readonly DrillStep[]
  /** 只要有效维度的**头几个**。缺省 = 全部：`L.slice(depth)` 有几维就出几维。
   *  合计传 0（一行总计），小计传 1（按头一个有效维度分组）——三处共用同一段归并。 */
  take?: number
}

/** 读者点出来的一条**联动收窄**（T10）：「这一格当筛选条件」——把这个取值锁在某条行轴列上，
 *  **同一份源的每一张卡**都跟着收窄。
 *
 *  **它只活在运行态**：不进定义、不进 `.dataset`、不落盘，与面包屑（`CubeDrill.steps`）同一种
 *  东西——差别只有两条：不占面包屑的位（「面包屑不留步」），以及**发起的那张卡自己不吃**
 *  （`from`，见 `allowMask` 的 `cid`）：「这张图当筛选器用」，自己保持全景，别人收窄。
 *  所以 sidecar 那份 `report_cube` 从来没有这个键，`header.pins` 是产物 runtime 在重画前挂上去的。
 *
 *  **按行轴下标锁，不按列名**：同一列的两种粒度（`订单日期` 与按月）在行轴上是两列、名字却是
 *  同一个物理列名，按名字锁会锁到另一种粒度上（见 `cubeDimGrain`）。 */
export interface CubePin {
  /** 行轴那一列（`cubeDimGrain` 的下标） */
  gi: number
  /** 锁住的取值。按 `String(值)` 与字典比，与面包屑、筛选器同一把尺子。
   *
   *  **多值已经是活的**（C3 轮）：单击是**换掉**（读者既有肌肉记忆，一个字都不改），
   *  Ctrl / ⌘ 点是**加一项、再点取消那一项**。同一维多个值走 `IN`（并集），跨维照旧 `AND`
   *  ——后者由「每个维各自一条 pin」天然落地，这里只存同一维上的那一组。
   *  多选是桌面能力：触屏没有 Ctrl，照旧单选。 */
  values: unknown[]
  /** 谁点的（组件 id）。**发起卡片自己跳过这一条**，别的卡照吃。 */
  from: string
  /** 卡片上的名字（给收窄条的文案用，如「地区：华东」）。纯展示。 */
  name?: string
}

/** 读者点一格**跳过来**时带过去的那条条件（D2／`docs/REPORT-D2-JUMP-PLAN.md` §4）。
 *
 *  与 `CubePin` 是**同一种东西**（纯运行态、不进 `.dataset`、由产物 runtime 重画前挂上
 *  `header.param`、只有 `allowMask` 读它），差别有三条，每条都有理由：
 *
 *  - **一条不是列表**：跳转是「这一次访问的落点」，再跳一次是**换掉**。
 *  - **`ids` 而不是 `from`**：联动是「同一份源上除了发起者以外都吃」，跳转反过来——**只认
 *    目标页的卡**（方案红线 1）。不这样划的话，读者点一下跳走、回头再切回原来那页，
 *    原来那页也变了（被那条参数筛过），而读者心里那页是「我没动过它」。
 *    而 cube 头是**按源共享**的（同源的两张卡跨页共用一份），所以范围只能落到**卡片 id 列表**上。
 *  - **`gi` 由运行期从字段名现算**（`param.field` 按文件名去 `header.grain[].name` 里认列），
 *    不是在定义里写死的下标——跳转是跨页的，目标页那份 cube 与发起页那份未必是同一份，
 *    下标更对不上。认列用的是与 `drillGrain` **同一把尺子**（轴的 `name`），因为 `param.field`
 *    念的就是设计器那份字段清单：字符串形态的维度在轴上就是语义名（对象形态是物理列名，
 *    与 `drillGrain` 那条注释同款）。**认不出来就不挂**——按错误的列收窄是静默筛错。
 *
 *  **按行轴下标锁，不按列名**：与 `CubePin` 同一条理由（同一列的两种粒度在行轴上是两列而名字
 *  相同，按名字锁会锁到另一种粒度上）。 */
export interface CubeParam {
  /** 行轴那一列（`cubeDimGrain` 的下标） */
  gi: number
  /** 锁住的取值。按 `String(值)` 与字典比，与面包屑、筛选器、联动同一把尺子。 */
  values: unknown[]
  /** **吃这条参数的卡片**（组件 id）。挂的时候必须给全——红线 1 就靠它落地（见上面那段）。
   *
   *  **缺省 = 一条都不加**（不是「这份源上每一张卡」）：`allowMask` 见到没有 `ids` 就整段跳过。
   *  一个「缺省即越权」的口径是个陷阱——它把红线 1 的违例变成静默的默认行为，而按 `cid` 收窄
   *  这件事**没有任何别的兜底**（`header` 是按源共享的，它不知道卡片在哪一页上）。挂载那边
   *  （`report-export.jumpParamFor`）本就只在算得出非空 `ids` 时才挂，所以两种读法在真产物里
   *  从不分歧——分歧只出现在写错的调用方身上，那时「不筛」是看得见的、「筛了整份源」不是。 */
  ids?: string[]
  /** 字段名（给「从『概览』带过来的：地区 = 华东」那条文案用）。纯展示。 */
  name?: string
}

export interface CubeHeader {
  v: number
  sheet: string
  rowCount: number
  grain: CubeGrain[]
  prims: CubePrim[]
  /** 报表筛选器 id → 它在行轴上的那一列 */
  filterGrain: Record<string, number>
  /** 筛选器 id → 控件类型（`select` / `multi` / `date` / `dateRange`）。**怎么解释这条选择**
   *  全看它：`select`/`multi` 的 `["a"]` 是一个取值，`dateRange` 的同一条是「从 a 开始」。
   *  放进头部而不是给 `reduceComponent` 加参数，是为了让导出 runtime 与 `reduce_component`
   *  两边都从同一个地方拿到它。**可选**：存量报表里嵌的 cube 没有这个键，那时一律按
   *  select/multi 解释，与从前逐字相同。 */
  filterControl?: Record<string, string>
  /** 语义维度名 → 它在行轴上的那一列。**只收阶梯上的那几级**（`drill.levels`），因为只有它们
   *  的名字一定是语义名：卡片自己的 `dimNames` 在对象形态（`{column, transform}`）下是**物理
   *  列名**，而面包屑上的层名永远是语义名（`drill.levels` 就是这么校验的）。
   *  `_allowed` 靠它把「锁某一级」落到正确的列上——**跨卡片**，所以它必须挂在头部而不是视图里。 */
  drillGrain?: Record<string, number>
  /** 读者点出来的联动收窄（T10）。**编辑器与 sidecar 都不写它**——产物 runtime 在每次重画前
   *  从自己的 `PINS` 里挂上来，重画完就不再是权威（`.dataset` 里没有这个键）。 */
  pins?: CubePin[]
  /** 读者点一格**跳过来**时带过来的那条条件（D2）。与 `pins` 同一种东西——编辑器与 sidecar 都
   *  不写它、不落盘、每次重画前由产物 runtime 挂上来，读它的也只有 `allowMask` 那一处。
   *  **一条**（不是 `pins` 那样的列表）：跳转是「这一次访问的落点」，再跳一次是换掉。 */
  param?: CubeParam
  components: Record<string, CubeView>
}

export interface CubeCols {
  rowCount: number
  /** 列存：每个行轴列一段下标数组 */
  grain: number[][]
  /** 原语 id → 每行的 float64（null 表示这一格没有值） */
  prims: Record<string, (number | null)[]>
}

export interface DecodedCube {
  header: CubeHeader
  cols: CubeCols
}

/** 行轴下标用几个字节——按该列字典大小选，与 `report_cube._width` 同一条线。 */
export function cubeWidth(n: number): number {
  if (n <= 0x100) return 1
  if (n <= 0x10000) return 2
  return 4
}

/** `u32 头长 | 头部 JSON(utf8) | 行块` 的逆向。入参是**解压后**的明文。 */
export function decodeCube(payload: Uint8Array): DecodedCube {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const hlen = view.getUint32(0, true)
  const header = JSON.parse(new TextDecoder().decode(payload.subarray(4, 4 + hlen))) as CubeHeader
  const n = header.rowCount
  let off = 4 + hlen

  const grain: number[][] = []
  for (const c of header.grain) {
    const width = cubeWidth(c.dict.length)
    const col: number[] = []
    for (let r = 0; r < n; r += 1) {
      const at = off + r * width
      col.push(width === 1 ? view.getUint8(at) : width === 2 ? view.getUint16(at, true) : view.getUint32(at, true))
    }
    grain.push(col)
    off += n * width
  }

  const prims: Record<string, (number | null)[]> = {}
  for (const p of header.prims) {
    if (p.kind === 'distinct' || p.kind === 'minval' || p.kind === 'maxval') continue
    const col: (number | null)[] = []
    for (let r = 0; r < n; r += 1) {
      const v = view.getFloat64(off + r * 8, true)
      col.push(Number.isNaN(v) ? null : v)
    }
    prims[p.id] = col
    off += n * 8
  }
  // 行块走完，载荷就到头了：从前尾巴上还挂着**明细帧**（`_encode_detail`），
  // 2026-09-23 那一版把它整个去掉——下钻的末端改成「作者自己挂一份视图」，格式里不再有第二种块。
  return { header, cols: { rowCount: n, grain, prims } }
}

/** 环境支不支持 gzip 解压。老内置浏览器（iOS 的 WKWebView 随系统版本）可能没有——
 *  调用方据此**显式告知**读者，而不是让筛选器点了没反应。 */
export function canUngzip(): boolean {
  return typeof (globalThis as { DecompressionStream?: unknown }).DecompressionStream === 'function'
}

/** gzip → 明文。环境不支持时抛（调用方按 `canUngzip` 提前分流）。 */
export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const DS = (globalThis as { DecompressionStream?: new (f: string) => TransformStream<Uint8Array, Uint8Array> })
    .DecompressionStream
  if (!DS) throw new Error('DecompressionStream unavailable')
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DS('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** 明文 → gzip。`gunzip` 的逆，**只有裁份（§7 E1a.1）用得上**：改过 cube 头部就得重压一遍
 *  （见 `rewriteCubeHeader`）。生成侧不是它——平时那些 cube 是 sidecar 压好的，原样搬。
 *
 *  **不能进 `datasetRuntimeSource` 那张名单**：产物只解不压，压的那一侧留在生成机。 */
export async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const CS = (globalThis as { CompressionStream?: new (f: string) => TransformStream<Uint8Array, Uint8Array> })
    .CompressionStream
  if (!CS) throw new Error('CompressionStream unavailable')
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CS('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** 换一份头部 JSON，**行块原样搬过去**：`u32 头长 | 头 JSON | 行块`（`decodeCube` 的逆）。
 *
 *  这是这套格式唯一一处「客户端也参与生成」的地方，而它只改头部：行的布局由 `grain` /
 *  `prims` / `rowCount` 定，与 `components` 无关，所以行块那一片字节一个位都不动。
 *  裁份要的就是它——把被裁掉的卡片从 `header.components` 里摘掉，产物里就再也没有那张卡的
 *  取值口径（`components` 是「这张卡怎么归并」，见 `CubeView`）。
 *
 *  头部的 JSON 由我们重新序列化（键序与 sidecar 的 `json.dumps` 未必逐字相同）：只有裁过的
 *  那份文件走这条路，没裁的产物里嵌的还是 sidecar 那份原字节。 */
export function rewriteCubeHeader(payload: Uint8Array, header: CubeHeader): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header))
  const hlen = new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(0, true)
  const rows = payload.subarray(4 + hlen)
  const out = new Uint8Array(4 + json.length + rows.length)
  new DataView(out.buffer).setUint32(0, json.length, true)
  out.set(json, 4)
  out.set(rows, 4 + json.length)
  return out
}

/** 内容哈希：`sha256:<hex>`，与 sidecar 回写的 `dataHash` 同一条算式（**算的是解压后的明文**，
 *  不是 gzip 那层字节——gzip 的字节随压缩级别变，不该进绑定）。 */
export async function cubeHash(payload: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', payload as BufferSource)
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `sha256:${hex}`
}

/** `.dataset` 落盘字节 → 解码结果 + 它自己的内容哈希。哈希用来与 json 里的 `dataHash` 对。 */
export async function openCubeFile(bytes: Uint8Array): Promise<DecodedCube & { hash: string }> {
  const payload = await gunzip(bytes)
  return { ...decodeCube(payload), hash: await cubeHash(payload) }
}

// ---------------------------------------------------------------------------
// 装帧：一份 `.dataset` 装 N 份 cube
// ---------------------------------------------------------------------------

/** 装帧的头四个字节。**单份不装帧**——N==1 时落盘的字节与今天逐位相同，存量 `.dataset`
 *  因此一个都不用迁移（见 `readDataset` 的嗅探，以及写入侧 `agent-runner.materializeCube`）。 */
const DATASET_MAGIC = [0x53, 0x50, 0x42, 0x4e]   // "SPBN"

/** 一份源在装帧里的一格：源的逻辑 id + 那份 cube **gzip 之后的**字节（与 sidecar 回给我们的
 *  `data` 逐位相同——那一层不重新压：重压一遍字节就变了，哈希也就没了依据）。 */
export interface CubeFrame {
  sourceId: string
  bytes: Uint8Array
}

/** N 份 cube → 一份 `.dataset` 的字节：`magic | u32 份数 | 每份 (u16 id 长 | id | u32 字节长 | cube)`。
 *
 *  `encodeCube`/`decodeCube` 一行不改——装帧只套在外面。读侧 `readDataset` 嗅探头四字节，
 *  认不出就当单份旧格式。
 */
export function encodeDataset(frames: CubeFrame[]): Uint8Array {
  const enc = new TextEncoder()
  const parts: Uint8Array[] = [new Uint8Array(DATASET_MAGIC)]
  parts.push(u32(frames.length))
  for (const f of frames) {
    const id = enc.encode(f.sourceId)
    const head = new Uint8Array(2)
    new DataView(head.buffer).setUint16(0, id.length, true)
    parts.push(head, id, u32(f.bytes.length), f.bytes)
  }
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

/** `.dataset` 字节 → 每一份源各自的 cube 字节。**不是容器就是单份旧格式**（装上 `fallbackId`
 *  当成第一份源）——存量文件因此照旧读得出，不需要任何迁移。 */
export function readDataset(bytes: Uint8Array, fallbackId: string): CubeFrame[] {
  const isContainer = DATASET_MAGIC.every((b, i) => bytes[i] === b) && bytes.length >= 8
  if (!isContainer) return [{ sourceId: fallbackId, bytes }]
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const dec = new TextDecoder()
  const out: CubeFrame[] = []
  let at = 8
  for (let n = dv.getUint32(4, true); n > 0; n -= 1) {
    const idLen = dv.getUint16(at, true); at += 2
    const sourceId = dec.decode(bytes.subarray(at, at + idLen)); at += idLen
    const len = dv.getUint32(at, true); at += 4
    out.push({ sourceId, bytes: bytes.subarray(at, at + len) })
    at += len
  }
  return out
}

/** `.dataset` 落盘字节 → 每一份源的解码结果与它自己的内容哈希。
 *  `fallbackId` = 单份旧格式该算在哪份源上（`dataSources[0].id`）。 */
export async function openDataset(
  bytes: Uint8Array,
  fallbackId: string,
): Promise<(DecodedCube & { sourceId: string; hash: string })[]> {
  const out: (DecodedCube & { sourceId: string; hash: string })[] = []
  for (const f of readDataset(bytes, fallbackId)) {
    const payload = await gunzip(f.bytes)
    out.push({ sourceId: f.sourceId, ...decodeCube(payload), hash: await cubeHash(payload) })
  }
  return out
}

function u32(n: number): Uint8Array {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n, true)
  return b
}

/** 下钻之后轴上摆的是哪几维（**名字**）。全仓只有这一处切法：`reduceComponent` 拿它当输出列名、
 *  渲染面拿它当表头与类目轴名，两处各切一次迟早会漂，漂了就是「表头写着月、格子里是日」。
 *
 *  **深度 0 一律走 `view.dimNames`**：那时作者摆的视图优先，而链上比轴更长的那截不该冒出来
 *  （链是整条日期链，轴只是它的一截）。`take` 是「只要头几个有效维度」，三处归并共用这一条。
 *
 *  返回值与 `view` 的取键侧（`chain.grain` / `view.dims`）**恒等长**：两边都由 sidecar 成对生成
 *  （`report_cube` 的 `_chain`），所以 `reduceComponent` 可以拿它的长度去截键那一侧，
 *  「名字几个、键就几个」于是成了构造上的事实，不需要第二处 `keep` 变量去维持。 */
export function cubeDimNames(view: CubeView, drill?: CubeDrill): string[] {
  const chain = view.drill
  const names = drill && chain && drill.depth > 0 ? chain.names.slice(drill.depth) : view.dimNames
  return drill && drill.take !== undefined ? names.slice(0, drill.take) : names
}

/** `cubeDimNames` 的姊妹：**同一刀**，但给的是行轴下标（`view.dims` / 阶梯链里的那一列）。
 *
 *  为什么要它：读一次点击（T10 的联动）要落回「锁哪一列」，而**列名在这件事上不可靠**——
 *  同一列的两种粒度（`订单日期` 与 `{column:'订单日期',transform:'month'}`）在行轴上是**两列**、
 *  而 `grain[].name` 都是那个物理列名（`_Grain.add` 按 SQL 去重，名字照旧）。按名字锁会锁到
 *  另一种粒度上：那个取值在新粒度里一个都命中不了，卡片于是**静默变空**——看着像「这几天真的
 *  没有数据」。下标没有这个歧义。
 *
 *  深度那一刀与 `take` 那一刀都在这儿，所以它与 `cubeDimNames` 恒等长、逐位对应；
 *  `reduceComponent` 取的就是它（别再各切一次——各切一次就是「表头写着月、格子里是日」的起点）。 */
export function cubeDimGrain(view: CubeView, drill?: CubeDrill): number[] {
  const chain = view.drill
  const idx = drill && chain && drill.depth > 0 ? chain.grain.slice(drill.depth) : view.dims
  return drill && drill.take !== undefined ? idx.slice(0, drill.take) : idx
}

/** 组件在 cube 上的视图 → 一行行结果。抽取在 `reduceComponent` 外面，好让导出那段
 *  runtime 只需要内联下面**一个**函数的源码。 */
export function cubeColumns(view: CubeView, drill?: CubeDrill): { name: string; role: 'dimension' | 'measure' }[] {
  return [
    ...cubeDimNames(view, drill).map((name) => ({ name, role: 'dimension' as const })),
    ...view.measures.map((name) => ({ name, role: 'measure' as const })),
  ]
}

/** 一次筛选选择：筛选器 id → 选中的值（单个 / 一组 / 没选）。字面量与
 *  `report-filters.FilterState` 同形，所以那边可以直接递进来。 */
export type CubeSelection = Record<string, string | number | boolean | null | undefined | (string | number | boolean | null)[]>

/** 一份 cube + 一次筛选选择 → 某个组件的取值（与 DuckDB 那条路同形，可以直接喂给组件）。
 *  该组件在这份 cube 里没有视图时返回 `null`——定义被改过、cube 没跟上的信号，
 *  调用方要把它当成「数据需要重算」，不能当成「这个组件没有数据」。
 *
 *  `filters` 是**报表级筛选栏的定义**（`doc.filters`）。只用来认其中的 `control: 'number'` 那几
 *  条：读者拨的门槛并进这个视图的 `having`（`withMeasureFilters`），在归并层执行。**四个兄弟归并
 *  都不带它**——合计 / 小计 / 迷你趋势 / 透视合计一律「相对全体」，见 `withMeasureFilters`。 */
export function cubeValuesFor(
  header: CubeHeader,
  cols: CubeCols,
  cid: string,
  selection?: CubeSelection,
  drill?: CubeDrill,
  filters?: readonly FilterLike[],
): { ok: true; columns: { name: string; role: 'dimension' | 'measure' }[]; rows: unknown[][]; rowCount: number } | null {
  const view = header.components[cid]
  if (!view) return null
  const rows = reduceComponent(withMeasureFilters(header, cid, filters, selection), cols, cid, selection, drill)
  return { ok: true, columns: cubeColumns(view, drill), rows, rowCount: rows.length }
}

/** 一份 cube + 一次筛选选择 → 该表的**表尾合计**（`component.totals`）。
 *  与 `{...query, dimensions: []}` 那条查库路径同形：只回**度量列的值、按度量顺序**，不含维度格
 *  （清空维度之后 `reduceComponent` 的那一行本来就只有度量）。
 *
 *  **为什么可以直接重归并，而不是把看得见的行加起来**：每种原语都是可结合的——`sum`/`count`
 *  相加、`min`/`max` 取极值、`distinct` 并集、`minval`/`maxval` 取字典上的极值，而 `avg` 与
 *  `ratio` 在 cube 里本来就是 `{div:[sum, count]}` 那棵树（见 `report_cube` 的分解），
 *  重归并等于在**同一个桶**上再算一次分子分母。反过来，把各组已经算好的平均值再平均是错的。
 *
 *  `report_cube._reconcile` **管不到这条路径**（它只比对 `_component_queries` 里那些分组查询），
 *  所以上面这段论证是承重的、没有第二道闸。钉它的有两处：`test_report_cube.py` 的
 *  `test_totals_merge_equals_a_no_dimension_query`（五族原语各一例，直接与 DuckDB 的无维度
 *  查询比），以及 `report-dataset.spec.ts` 里这一族（静态过滤不能顺掉、调用方那份头不能改坏）。
 *
 *  **`reduce` 是入参而不是直接调 `reduceComponent`**：产物里那段 runtime 要把这个函数整段内联
 *  （`report-export` 的 `filterRuntimeJs`，与 `reduceComponent` 同款做法），而一旦引用模块里的
 *  另一个名字，两边就得靠「打包后那个名字叫什么」对齐——那个名字在这份文件里看不出来、也没有
 *  测试守着（跑整段 template 的测试不存在）。收成一个入参之后，函数体里除入参之外一个自由名
 *  都没有，内联到哪里都对。
 *
 *  返回 `undefined` = 这张表不该有合计行（没有视图 / 归并出来是空的 / 这个视图本来就没有可加的
 *  东西），与「合计是 0」不同。最后一条与查库那条路的 `totalsSpecOf` 同一个判据：**没有分组
 *  维度**的表主查询本来就是那一行合计（表尾是重影），**没有度量**的表没东西可加。 */
export function cubeTotalsFor(
  reduce: (header: CubeHeader, cols: CubeCols, cid: string, selection?: CubeSelection, drill?: CubeDrill) => unknown[][],
  header: CubeHeader,
  cols: CubeCols,
  cid: string,
  selection?: CubeSelection,
  drill?: CubeDrill,
): (number | string | null)[] | undefined {
  const view = header.components[cid]
  if (!view || !view.dims.length || !view.measures.length) return undefined
  // 只清 `dims`/`dimNames`/`sort`/`limit`，`trees`/`static` **原样留着**：静态过滤是组件自己的
  // 口径（合计当然也要过它），而 sort/limit 是「怎么摆这些分组行」的事，对一行是空操作
  // （清掉是因为排序字段去维度后很可能已经不在输出列里了）。**`drill` 也照留**：合计虽然只要
  // 一行，路径上锁住的那几级照样得算进去（「华东的总计」），那一层收窄靠的就是它。
  //
  // 两条要一起清：只清 `dims` 会让 `reduceComponent` 的 `view.dims.length ? …` 那一支
  // 拿到 `['']` 这样的键再 `Number('')` 出个 0，撞到 undefined 的字典上。
  const cleared: CubeView = {
    dims: [],
    dimNames: [],
    measures: view.measures,
    trees: view.trees,
    static: view.static,
    sort: [],
    limit: 1,
    drill: view.drill,
  }
  // **`compare` 照带**（§22.10 G3）：不带的话 `reduceComponent` 的 `baseIndex` 落成 `-1`，
  // 于是对照那一列走的是**不做平移的那条路**——它在这一行里变成本期的重影（同一棵树、同一套
  // 掩码），合计行于是印出「差额 0、持平」。而明细那几行的差额是真的：同一条表尾与它上面那几行
  // 当众对不上，且错的方向是「看着像这份数据真的持平」（本仓最贵的那类静默错误）。
  // 只有配了 `period` 对照的卡片才有这一段（`report_cube.py` 第 5b 步只给那几张卡写），
  // 所以别的类型进门时这一步是空操作。
  //
  // 树那一份原样留着（`trees: view.trees`），而 `compare.on` 指的是**第几棵树**——两边同一个
  // 下标，所以照抄过去仍然指着对照那一棵。
  if (view.compare) cleared.compare = view.compare
  // 头与 `components` 都**拷一份**再改：调用方（画布每次重画、产物每次拨筛选）还要拿原来那份去
  // 归并明细，就地改掉那一格就是「一开合计，明细全变成一个数」。
  // **逐键拷而不是对象展开**：这段源码会被内联进产物，而展开运算符在低目标下会被打包器换成
  // 一个模块级的 helper 调用——那正是这个函数收 `reduce` 入参要躲开的那种自由名。
  const temp = {} as CubeHeader
  const hsrc = header as unknown as Record<string, unknown>
  const tdst = temp as unknown as Record<string, unknown>
  for (const k of Object.keys(hsrc)) tdst[k] = hsrc[k]
  const comps: Record<string, CubeView> = {}
  for (const k of Object.keys(header.components)) comps[k] = header.components[k]
  comps[cid] = cleared
  temp.components = comps
  // `take: 0` = 「一行，不带任何分组维度」。**必须显式传**：缺省那份是「有效维度全要」，
  // 而下钻后的有效维度并不空（那正是这一次要把它收掉的东西）。
  const row = reduce(temp, cols, cid, selection,
    drill ? { depth: drill.depth, steps: drill.steps, take: 0 } : undefined)[0]
  return row ? (row as (number | string | null)[]) : undefined
}

/** 一份 cube + 一次筛选选择 → 该表的**逐组小计**（`component.subtotals`）。
 *
 *  与 `{...query, dimensions: [d0]}` 那条查库路径同一个口径（**按组重算**，不是把组里的行加起来），
 *  所以 `cubeTotalsFor` 那段「为什么可以直接重归并」的论证整段照用：清的维度从一个都不剩变成
 *  **只留头一个**，可结合性一个字都没变。`_reconcile` 同样管不到这条路径，钉它的也是那两处
 *  测试的同族用例。
 *
 *  维度 < 2 个时返回 `undefined`：那种表的每一组就是一行本身，小计是重影。这条与取数侧的
 *  `subtotalsSpecOf`、渲染面的 `tableRenderRows` 是同一个判据。
 *
 *  回的是 `{key, values}` 而不是光 `values`：**组序不能靠位置对**。查库那条路的第二条查询自己
 *  带着排序（`query_dsl` 不给 sort 时默认「第一个度量降序、其余升序」），而明细那条查询的顺序由
 *  组件自己的 sort 决定——两条查询的组序本来就不一定一样。带着 key 回去，渲染面按**取值**对组，
 *  两条路径于是共用同一个判断（cube 这边两边的键来自同一份字典，逐字比得起来）。
 *
 *  `reduce` 是入参而不是直接调 `reduceComponent`：理由与 `cubeTotalsFor` 同一段（产物 runtime
 *  要整段内联这个函数，函数体里不能有入参之外的自由名）。 */
export function cubeSubtotalsFor(
  reduce: (header: CubeHeader, cols: CubeCols, cid: string, selection?: CubeSelection, drill?: CubeDrill) => unknown[][],
  header: CubeHeader,
  cols: CubeCols,
  cid: string,
  selection?: CubeSelection,
  drill?: CubeDrill,
): SubtotalRow[] | undefined {
  const view = header.components[cid]
  // 「维度够不够两个」按**有效维度**数：钻过之后轴上摆的是阶梯的下一截，"只留头一个有效维度"
  // 才是有内容的。判据与渲染面同一条，只是换成下钻后的维数——否则一钻到只剩一维，小计还会照画，
  // 而那时每一组就是一行本身（重影）。
  const effDims = view && view.drill && drill && drill.depth > 0
    ? Math.max(0, view.drill.grain.length - drill.depth)
    : view?.dims.length ?? 0
  if (!view || effDims < 2 || !view.measures.length) return undefined
  // 只留头一个维度，其余两个「怎么摆这些分组行」的键照 `cubeTotalsFor` 说的清掉。
  // `dims` 与 `dimNames` **必须一起截**：只截一个，`reduceComponent` 拿到的键与名字就错位了。
  //
  // `limit` 与 `cubeTotalsFor` 那边**正好相反**：那边只要一行所以收到 1，这里要**每一个组**一行。
  // 收成 1 的话只有第一个组拿得到小计，其余各组静默少一行（渲染面按组值对，对不上就只出明细）
  // ——不报错、也不缺数据，只是数字看起来「忘了算」。收到一个不裁的值：多余的行没人用，少一行
  // 就是屏幕上少一块，两个方向不对称，所以往「多要」那边倒。
  const narrowed: CubeView = {
    dims: view.dims.slice(0, 1),
    dimNames: view.dimNames.slice(0, 1),
    measures: view.measures,
    trees: view.trees,
    static: view.static,
    sort: [],
    limit: Number.MAX_SAFE_INTEGER,
    // 与 `cubeTotalsFor` 同一段理由：链条留着，路径收窄与「只要头一个有效维度」都靠它。
    // 上面那两刀 `slice(0, 1)` 是**深度 0** 时的口径（那时走的就是 `view.dims`）。
    drill: view.drill,
  }
  // 头与 `components` 都拷一份再改（调用方还要拿原来那份去归并明细），逐键拷而不是对象展开：
  // 与 `cubeTotalsFor` 同一段理由——这段源码会被内联进产物，展开运算符会拖出一个模块级 helper。
  const temp = {} as CubeHeader
  const hsrc = header as unknown as Record<string, unknown>
  const tdst = temp as unknown as Record<string, unknown>
  for (const k of Object.keys(hsrc)) tdst[k] = hsrc[k]
  const comps: Record<string, CubeView> = {}
  for (const k of Object.keys(header.components)) comps[k] = header.components[k]
  comps[cid] = narrowed
  temp.components = comps
  // `take: 1` = 「只按头一个有效维度分组」（下钻后头一个有效维度就是 `L[depth]`）。
  const rows = reduce(temp, cols, cid, selection,
    drill ? { depth: drill.depth, steps: drill.steps, take: 1 } : undefined)
  if (!rows.length) return undefined
  return rows.map((r) => ({ key: r[0], values: r.slice(1) as (number | string | null)[] }))
}

/** 一份 cube + 一次筛选选择 → 这张**透视表**的**列合计**（`component.totals` 在透视形状下的落点，
 *  `§22.2`）。与查库那条路的 `pivotTotalsSpecOf` 同一个口径：**只把列轴那一维从分组里去掉**，
 *  其余维度一个不动——回的是「每一个行轴取值一行」，**不是一行**（这就是它与 `cubeTotalsFor`
 *  唯一的形状差别）。
 *
 *  **为什么不能把左边那几列加起来**：`avg` / 去重计数**不是可加的**（各格的平均再平均 ≠ 整体
 *  平均），加起来会给出一个像模像样的错数——本仓最贵的那类错。所以与 `cubeTotalsFor` 一样是
 *  **重算**，可结合性那段论证整段照用：清的维度从「一个都不剩」变成「只少那一维」，而每种原语
 *  在同一个桶上再算一次本来就等于「按那个粒度分组重算」。
 *
 *  **行轴那几个下标必须在调用方切好**（`axes` 两个入参）：`cubeTotalsFor` 能把维度清空是因为
 *  「一行」用不上维度名，而这里要按行轴取值把格子对上，得知道**轴上现在摆的是哪几维**——那正是
 *  `cubeDimNames` / `cubeDimGrain` 那一刀（下钻之后轴上摆的是阶梯的下几级，`view.dims` 已经不
 *  作数了）。这一刀**切了一次就不许再切第二次**（各切一次就是「表头写着月、格子里是日」的
 *  起点），而这个函数要整段内联进产物、函数体里连模块里的别的名字都碰不得（同 `reduceComponent`
 *  那段说明），所以只能由调用方把结果递进来。
 *
 *  拿到之后把列轴那一项**摘掉**（不是「挪到末尾再按 `take` 切」——`take` 是照「有效维度」数的，
 *  摘掉更直白），行轴那几个下标放进拷贝视图的 `dims`/`dimNames`，再传 `{depth: 0, steps}`：
 *  `depth` 归 0 才走拷贝视图这一份名字（否则 `cubeDimNames` 会去读阶梯链），`steps` 照留——
 *  面包屑与联动收窄每一级都得算进去（「筛过的那些行」的列合计才对得上主结果）。`take` 不传
 *  = 「有效维度全要」，摘完剩下的正好就是行轴。`view.drill` 也**不用搬到拷贝视图上**：它只在
 *  `depth > 0` 时被读，而这里恒 0。
 *
 *  `view.static` / `trees` / `measures` **原样留着**：静态过滤是组件自己的口径（列合计当然也要
 *  过它——`allowMask` 给的位图按**行轴列号**索引，与轴上摆了几维、摆的是哪几维都无关，所以
 *  摘掉一维不会让那些位图错位）。
 *
 *  返回 `undefined` = 这张表不该有列合计：没有视图 / 没有度量 / 列轴那一维**已经不在轴上了**
 *  （下钻钻过了它——那种表渲染面的 `pivotValues` 也折不动，两条判据因此是同一条）/ 行轴一维
 *  都不剩 / 归并出来是空的。与 `pivotTotalsSpecOf` 的抑制条件一一对应。 */
export function cubePivotTotalsFor(
  reduce: (header: CubeHeader, cols: CubeCols, cid: string, selection?: CubeSelection, drill?: CubeDrill) => unknown[][],
  header: CubeHeader,
  cols: CubeCols,
  cid: string,
  /** 轴上那一**对**：`cubeDimNames` 与 `cubeDimGrain` 的结果，逐位对应。**列轴那一维还在里面**
   *  （由本函数按 `pivot` 摘掉）——两个入参而不是一个对象，是因为这段源码要整段内联，
   *  形状越平越好读。 */
  axes: { dimNames: readonly string[]; dims: readonly number[] },
  /** 列轴那一维的名字（`component.table.pivot`，就是 `axes.dimNames` 里的某一项）。 */
  pivot: string,
  selection?: CubeSelection,
  drill?: CubeDrill,
): DatasetQueryResult | undefined {
  const view = header.components[cid]
  if (!view || !view.measures.length) return undefined
  const at = axes.dimNames.indexOf(pivot)
  if (at < 0) return undefined
  const names: string[] = []
  const dims: number[] = []
  for (let i = 0; i < axes.dimNames.length; i += 1) {
    if (i === at) continue
    names.push(axes.dimNames[i])
    dims.push(axes.dims[i])
  }
  if (!names.length) return undefined
  const axesView: CubeView = {
    dims,
    dimNames: names,
    measures: view.measures,
    trees: view.trees,
    static: view.static,
    // 两个「怎么摆这些分组行」的键清掉：排序字段可能正是摘掉的那一维（`cubeTotalsFor` 同一条），
    // 而 `limit` 会把某些行轴取值的合计整片截掉——那些格子于是留空，看起来像「这一组真的没有
    // 数据」。收到一个不裁的值（与小计那边同一条：多余的行没人用，少一行就是屏幕上少一块，
    // 两个方向不对称）。
    sort: [],
    limit: Number.MAX_SAFE_INTEGER,
  }
  // 头与 `components` 都拷一份再改（调用方还要拿原来那份去归并明细），逐键拷而不是对象展开：
  // 与 `cubeTotalsFor` 同一段理由——这段源码会被内联进产物，展开运算符会拖出一个模块级 helper。
  const temp = {} as CubeHeader
  const hsrc = header as unknown as Record<string, unknown>
  const tdst = temp as unknown as Record<string, unknown>
  for (const k of Object.keys(hsrc)) tdst[k] = hsrc[k]
  const comps: Record<string, CubeView> = {}
  for (const k of Object.keys(header.components)) comps[k] = header.components[k]
  comps[cid] = axesView
  temp.components = comps
  // `depth: 0` 是这一句的全部要点（见上）；`take` 不传 = 有效维度全要。
  const rows = reduce(temp, cols, cid, selection,
    drill ? { depth: 0, steps: drill.steps } : undefined)
  if (!rows.length) return undefined
  // 列**照轴上的名字**取（不是 `cubeColumns(view, …)`：那一份是主结果的列，下钻之后与这里的
  // 行轴不是同一批名字）。折的时候按**名字**把度量列对回来，所以这里必须给准。
  const columns: { name: string; role: 'dimension' | 'measure' }[] = []
  for (const n of names) columns.push({ name: n, role: 'dimension' })
  for (const m of view.measures) columns.push({ name: m, role: 'measure' })
  return { ok: true, columns, rows, rowCount: rows.length }
}

/** 迷你趋势取末几期（T9）。**这个数在 sidecar 那份（`report_cube.SPARK_POINTS`）里逐字重写了一遍**
 *  ——这段源码整段内联进产物，函数体里连模块常量都碰不得，只能就地写死。改一处就得改另一处，
 *  两边各有一条用例钉着它。 */
export const SPARK_POINTS = 12

/** 迷你趋势的期数上限（T9）。与缺省同一个理由的反面：**不封顶就画不出线**——一条上百个点的
 *  序列在那个宽度上每点不足半个像素，画出来是一团实心。60 是「五年按月」，够长也还看得清。
 *  sidecar 的 `_validate_spark` 里有一份同值的字面量（那边读不到这里的常量），两边各有一条
 *  用例钉着；面板那一栏的 `max` 也取它。 */
export const MAX_SPARK_POINTS = 60

/** 迷你趋势那条小折线的数据（`labels` 那几期 + 对应的取值）。定义在 `report-chart` 里
 *  ——它是 `CellValues` 上的一个键，而那个类型归 `report-chart` 管（与 `SubtotalRow` 同一个
 *  方向、同一个理由：这个模块只做类型导入，运行时不引别的模块）。 */
export type { SparkSeries }

/** KPI 的迷你趋势 → 那条小折线的数据（`report_cube.spark_series` 的移植）。
 *
 *  「同一张卡按日期粒度**再归并一次**」：把视图的 `dims`/`dimNames` 换成 `spark` 那一段写的那对
 *  日期轴，其余（树、静态过滤、面包屑）原样沿用——所以筛一拨它就跟着变、钻到华东它也是华东的，
 *  与这张卡上那个数同一个口径。
 *
 *  三件**刻意不换**的东西（与 python 那份逐条对齐）：
 *  - 只留**头一棵树**（`measures[0]`）：画的就是这张卡上那个数。开着同期对照时视图里还有第二棵
 *    树（平移过的那份），那是一条对照序列，不是趋势。
 *  - **不带 `compare`**：`reduceComponent` 见到它就会多攒一趟平移掩码。
 *  - **`sort` 自己给**（按日期轴升序）：不给的话输出次序是「行在 cube 里出现的次序」，而这条
 *    日期轴未必是第 0 列——于是「末 N 期」会取到一段既不连续也不在末尾的桶。
 *
 *  `reduce` 是入参而不是直接调 `reduceComponent`：理由与 `cubeTotalsFor` 同一段（产物 runtime
 *  要整段内联这个函数，函数体里不能有入参之外的自由名）。 */
export function sparkSeries(
  reduce: (header: CubeHeader, cols: CubeCols, cid: string, selection?: CubeSelection, drill?: CubeDrill) => unknown[][],
  header: CubeHeader,
  cols: CubeCols,
  cid: string,
  selection?: CubeSelection,
  drill?: CubeDrill,
): SparkSeries | undefined {
  const view = header.components[cid]
  const cfg = view?.spark
  if (!view || !cfg || !cfg.dims.length || !cfg.dimNames.length || !view.trees.length) return undefined
  const name = cfg.dimNames[0]
  const sliced: CubeView = {
    dims: [cfg.dims[0]],
    dimNames: [name],
    measures: view.measures.slice(0, 1),
    trees: view.trees.slice(0, 1),
    static: view.static,
    // 末 N 期是**排序之后**才切的那一刀。交给 `limit` 去切只会切掉最早的那几期（它切的是排序前
    // 的输出），得到「最末 N 期」的反面。
    sort: [[name, 'asc']],
    limit: Number.MAX_SAFE_INTEGER,
  }
  // 头与 `components` 都拷一份再改：调用方（画布每次重画、产物每次拨筛选）还要拿原来那份去
  // 归并明细。逐键拷而不是对象展开——与 `cubeTotalsFor` 同一段理由（这段源码会被内联进产物，
  // 展开运算符会拖出一个模块级 helper）。
  const temp = {} as CubeHeader
  const hsrc = header as unknown as Record<string, unknown>
  const tdst = temp as unknown as Record<string, unknown>
  for (const k of Object.keys(hsrc)) tdst[k] = hsrc[k]
  const comps: Record<string, CubeView> = {}
  for (const k of Object.keys(header.components)) comps[k] = header.components[k]
  comps[cid] = sliced
  temp.components = comps
  // `drill` 原样传下去：收窄按面包屑路径走，与这张卡上那个数同一条。
  const rows = reduce(temp, cols, cid, selection, drill)
  // 缺省 12：一张 KPI 卡上那条线讲的是「最近一年」这个量级，而**没有上限的话**一条按月十几年
  // 的轴能画出上百个点，那个宽度上每个点不足半个像素——画出来是一团实心。要更长就显式写 points。
  //
  // **这个 12 写成字面量、不引 `SPARK_POINTS`**：函数体会被整段内联进产物（`inlineFn` 只带走
  // 函数本身），那里的模块级常量是个未定义的名字。与 `cubeTotalsFor` 里那句 `12` 同一条纪律。
  // 三处要一起改：这个字面量、上面的 `SPARK_POINTS`、sidecar 的 `report_cube.SPARK_POINTS`
  // ——`report-dataset.spec.ts` 的「缺省取末 12 期（不是「前 12 期」，也不是全部）」钉的是
  // **行为**（把这条轴上 15 期喂进去、看它取哪一段），所以改错这个字面量它会红；
  // `test_report_cube.py` 的 `test_spark_points_constants_match_the_client` 钉的是那两个
  // **常量**之间的字面一致（它读 `SPARK_POINTS`，读不到这个字面量）。
  const points = cfg.points == null ? 12 : Math.floor(cfg.points)
  // `<= 0` 给空表而不是 `slice(-0)`（那是**整个**数组，不是「末 0 期」）——python 那份
  // （`rows[-points:] if points > 0 else []`）踩的是同一个坑，两边同一条写法。
  const tail = points > 0 ? rows.slice(-points) : []
  const labels: string[] = []
  const values: (number | null)[] = []
  // 行的形状由上面那两刀定死：**一维一测**（`dims` 恰好一项、`measures` 恰好一项），所以
  // 0 号格是那一期的名字、1 号格是它的取值。取不到数（比值除以 0、上一期那种空桶）给 `null`
  // ——那一段线要断开，直接连过去看着像「一期都没缺」。
  for (const r of tail) {
    labels.push(String(r[0] ?? ''))
    values.push(typeof r[1] === 'number' ? (r[1] as number) : null)
  }
  return { labels, values }
}

/** `.dataset` 落盘的字节基数 → 二进制。`atob` 在 WebView 与 Node 里都有。 */

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

/** `base64ToBytes` 的逆。落盘那一头要它（`writeFileB64` 收的是 base64）。分块喂 `btoa`：
 *  一次 `String.fromCharCode(...bytes)` 在几 MB 的数组上会爆参数个数上限。 */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000
  let out = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(out)
}

/** 内嵌进产物的那串（`base64(gzip(cube))`）→ 解码结果。产物里只有这一个入口。 */
export async function decodeCubeBase64(b64: string): Promise<DecodedCube> {
  return decodeCube(await gunzip(base64ToBytes(b64)))
}

/** 产物 runtime 要的那几个函数的源码（同 `report-cell.cellRuntimeSource`）。
 *
 *  与卡片渲染器那边同一个理由：产物要自己解这份数据，而它只能拿到**源码**。
 *  这几个都是自足函数（只用入参 + JS 内建），所以不需要常量名单；入口挂在一个稳定名字上，
 *  外面那段 runtime 因此不必知道压缩后的叫什么。
 *
 *  `allowMask` 在名单里是因为归并要调它——少内联一个 = 产物一打开就 `ReferenceError`，
 *  而 dev 那条路不压缩、两边同名，开发机上永远复现不了（与 `filterRuntimeJs.inlineFn`
 *  那段注释同一条坑）。**`allowMask` 自己还调 `cubeDimGrain`**（T10 那条收窄要算「锁哪一列」），
 *  所以它也得在这张名单上：名字都是 `f.name` 逐个取的，漏一个不会有任何编译期提示。 */
export function datasetRuntimeSource(): string {
  const fns = [cubeWidth, shiftMonths, periodShiftMonths, cubeDimGrain, allowMask, decodeCube, gunzip,
    base64ToBytes, decodeCubeBase64]
  const out = `globalThis.__spCube = { decode: ${decodeCubeBase64.name} };`
  return ['(function () {', ...fns.map((f) => `var ${f.name} = ${f.toString()};`), out, '})();'].join('\n')
}

/** 一个 `YYYY-MM-DD` 往前（`months` 为负）挪几个月。**日夹到月末**：`2024-03-31` 往前一个月是
 *  `2024-02-29`，不是滚到 3 月 2 日——日历上「上个月的这一天」就该是月末那一天。
 *
 *  只认前 10 个字符（`allowMask` 那条「日期一律按天」的口径），认不出来给 `null`：调用方据此
 *  判「这条窗挪不动」，而不是拿一个瞎猜的日期去筛。
 *
 *  **必须自足**（理由见文件头）：只用入参 + JS 内建，它会被整段内联进产物。 */
export function shiftMonths(day: string, months: number): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day))
  if (!m) return null
  const at = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + months, 1))
  const y = at.getUTCFullYear()
  const mo = at.getUTCMonth()
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate()
  const d = Math.min(Number(m[3]), last)
  return `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** 「上一期」要往前挪几个月（`yoy` 恒 12）。**由窗口自己那一段长度决定**，不另设一个粒度字段：
 *  作者把范围拨成一个月，上一期就是上个月；拨成一个季度，上一期就是上个季度。
 *
 *  两端都得是 `YYYY-MM-DD`（调用方已经把「两端都得有」判过一遍，见 `reduceComponent`）；
 *  认不出来时给 1 个月——那一段长度无从谈起，挪一格是唯一说得通的动作。
 *
 *  **必须自足**（理由见文件头）。 */
export function periodShiftMonths(lo: string, hi: string, mode: string): number {
  if (mode === 'yoy') return 12
  const idx = (day: string): number | null => {
    const m = /^(\d{4})-(\d{2})/.exec(String(day ?? ''))
    return m ? Number(m[1]) * 12 + (Number(m[2]) - 1) : null
  }
  const a = idx(lo)
  const b = idx(hi)
  if (a === null || b === null || b < a) return 1
  return b - a + 1
}

/** 「这一行看得见吗」——**收窄只有一个实现**。
 *
 *  归并（`reduceComponent`）要的是：一行活下来当且仅当它**每一个出现过的行轴列下标都被允许**。
 *
 *  - `path` / `sel`：面包屑（§3.3 规则 1）与筛选器的当前选择（§3.3 规则 2 之外那一段）。
 *  - `upto`：**应用到第几级**。「显示深度」就是这个数的用法（原位 = 路径全长；
 *    抽屉开着时发起卡片 = 抽屉的开启深度）。缺省 = 整条路径。
 *  - `shiftBack`：把**日期区间那一条窗整体往前挪几个月**（0 = 不动）。对照期（§T8）就是
 *    「同一棵掩码、平移一个周期」，所以它落在这一处、而不是给归并再写一份收窄：平移挪的是
 *    **窗**不是**值**——`2024-01-01..2024-03-31` 的上一期是 `2023-10-01..2023-12-31`，
 *    两端一起挪，窗长天然不变。反过来挪每一行的日期值会在月末挤成一天（3 月 29/30/31 全落到
 *    2 月 29），**那是一个查得出来但看不出来的错数**。
 *
 *    挪不动（边界不是 `YYYY-MM-DD`）时这一条窗**一个字典下标都不给**：宁可对照那一列是空的，
 *    也不要拿一条没挪动的窗去算——后者画出来是「差额恒等于 0」，看着像这份数据真的持平。
 *    窗整个没设（筛选器空着 = 全部）时**轮不到这里**：调用方先判「有没有窗」，没有就不调。
 *
 *  - `cid`：**调这一趟的卡片是谁**——只用来跳过「它自己点出来的」联动收窄（`header.pins`，
 *    T10：「这张图当筛选器用」，图自己保持全景）。四段收窄里只有这一段认它。
 *
 *  返回**按行轴列号索引**的允许位图，而不是按「路径第几级」——筛选器与阶梯落在同一个行轴上，
 *  拿列号一查就是同一张位图。
 *
 *  **五段收窄，一条 `narrow`**：① 卡片自己的静态过滤（`view.static`）；② 筛选栏的当前选择
 *  （`sel`，四份实现共用同一把尺子，含日期窗与平移）；③ 面包屑路径（按**层名**查
 *  `drillGrain`，所以 KPI 与跨维度卡片也收得动）；④ 读者点出来的联动（`header.pins`）；
 *  ⑤ 读者跳过来时带的参数（`header.param`，D2）。后两段都挂表头、都不落盘，都由 runtime 在
 *  重画前挂上——差别只在范围：联动是「同源除发起者以外」，跳转是「只认目标页的那几张卡」。
 *
 *  **必须自足**（理由见文件头）：它被整段内联进产物（`report-export.filterRuntimeJs`），
 *  所以只用入参 + JS 内建（`shiftMonths` 在同一个内联名单里），不碰模块里的任何其他名字。 */
export function allowMask(
  header: CubeHeader,
  view: CubeView,
  path: readonly DrillStep[] | undefined,
  sel: CubeSelection | undefined,
  upto?: number,
  shiftBack?: number,
  cid?: string,
): Record<number, Uint8Array> {
  const dictOf = (gi: number) => header.grain[gi].dict
  // 位图按字典长度开：行块里存的就是下标，`mask[row[gi]]` 一查就是答案。
  const allowed: Record<number, Uint8Array> = {}
  const narrow = (gi: number, idxs: readonly number[]) => {
    const dict = dictOf(gi)
    const next = new Uint8Array(dict.length)
    for (const i of idxs) if (i >= 0 && i < next.length) next[i] = 1
    const prev = allowed[gi]
    if (!prev) { allowed[gi] = next; return }
    for (let i = 0; i < next.length; i += 1) next[i] = next[i] && prev[i] ? 1 : 0
    allowed[gi] = next
  }
  for (const k of Object.keys(view.static ?? {})) narrow(Number(k), view.static[k])
  const selAll = sel ?? {}
  for (const fid of Object.keys(selAll)) {
    const gi = header.filterGrain[fid]
    if (gi === undefined) continue
    const raw = selAll[fid]
    const vals = Array.isArray(raw) ? raw : [raw]
    // 空选择 = 「全部」= 不加约束，与客户端 `compileFilters` 同一条口径（多选一个不剩时
    // 编译出来的是空条件，不是「一行都不要」）。不这样对齐，同一个界面状态在设计器里是
    // 「不过滤」、在导出里是「全部筛掉」——正是本方案最怕的那种不一致。
    if (vals.length === 0 || vals.every((v) => v === null || v === '')) continue
    // 日期那两种没有「等于某个字典取值」可言（字典里是 `2024-03-15T00:00:00`，选择器给的是
    // `2024-03-15`，逐字符比一个也命中不了），得把字典遍历一遍、挑出落进区间的那些下标。
    // 单日期就是**两端同一个值**，与 `compileFilters` 编出来的 `between [v, v]` 对齐。
    //
    // **逐字镜像 `report_cube._in_date_range`**（那份是参考实现，`_reconcile` 会拿默认值真跑
    // 一遍 SQL 与这里的归并逐行比，对不上就拒绝保存——不只是「筛得不准」，是这份报表存不下去）。
    // 规则只有一句：**值与边界都截到前 10 个字符（`YYYY-MM-DD`）再纯字符串比**。SQL 那边
    // 一律按天编（列截到天，分组轴把边界截到天），截掉时分秒正好复现它——DATE 列、TIMESTAMP
    // 列、文本存的日期三条路因此同一条规则，`≤ 2024-03-15` 也就**含当天整天**。
    //
    // 早先那版按「值有没有时分秒」分两支、给出界补 `T00:00:00`，是为了让字符串比模拟时间戳比；
    // SQL 统一按天之后，这里做的就是同一个比较本身，模拟那一层必须删掉而不是改。
    //
    // `?.` 是有意的：存量 cube 里没有 `filterControl`，那时一律按 select/multi 解释。
    const ctl = header.filterControl?.[fid]
    if (ctl === 'dateRange' || ctl === 'date') {
      let rawLo = vals[0] ? String(vals[0]).slice(0, 10) : null
      let rawHi = ctl === 'date' ? rawLo : vals[1] ? String(vals[1]).slice(0, 10) : null
      // 对照期那一趟：两端**一起**往前挪（见上面 `shiftBack` 那段）。挪不动就整条窗作废。
      if (shiftBack) {
        const sl = rawLo === null ? null : shiftMonths(rawLo, -shiftBack)
        const sh = rawHi === null ? null : shiftMonths(rawHi, -shiftBack)
        if ((rawLo !== null && sl === null) || (rawHi !== null && sh === null)) { narrow(gi, []); continue }
        rawLo = sl
        rawHi = sh
      }
      const pick: number[] = []
      dictOf(gi).forEach((v, i) => {
        if (v === null || v === undefined) return // NULL 参与比较是 UNKNOWN，DuckDB 也让它落选
        const k = String(v).slice(0, 10)
        if (rawLo !== null && k < rawLo) return
        if (rawHi !== null && k > rawHi) return
        pick.push(i)
      })
      narrow(gi, pick)
      continue
    }
    const seen: Record<string, number> = {}
    dictOf(gi).forEach((v, i) => { seen[String(v)] = i })
    const pick: number[] = []
    for (const v of vals) { const i = seen[String(v)]; if (i !== undefined) pick.push(i) }
    narrow(gi, pick)
  }
  // 面包屑上的每一级都锁一个取值，**一条不落，与这台卡片有没有阶梯无关**（§3.3 规则 1）。
  // 落在哪一列上由**层名**查头部的 `drillGrain` 决定，不是拿本卡片阶梯的下标去数：
  // KPI 与跨维度卡片没有（或没有对得上）的阶梯，靠名字才收得动——「点华东 → KPI 变成华东的数」
  // 就是这一条（§3.6）。收窄与「换不换维度」是两件事，后者由 `depth` 管。
  //
  // 比的是 `String(值)`（§7.2 那条字典下标口径），与上面筛选器那段的 `seen[String(v)]` 同款：
  // 点击值可能来自只拿得到**画出成品文本**的那个渲染面，字典里却是原值；数字维度上 `'1'` 与 `1`
  // 若各走一路，点击就会静默不命中。找不到（值不在这一列的字典里）= 一行都不要。
  const dg = header.drillGrain ?? {}
  const steps = path ?? []
  const lim = upto === undefined ? steps.length : Math.max(0, Math.min(steps.length, upto))
  for (let s = 0; s < lim; s += 1) {
    const step = steps[s]
    const gi = dg[step.dimension]
    // 这一级不在这份 cube 的行轴上（理论上到不了：层名来自某台卡片的阶梯，那几列一定在行轴上）。
    // 跳过而不是清空——清空是「一行都不要」，那会让一份本来有数的报表整个空掉。
    if (gi === undefined) continue
    const at: Record<string, number> = {}
    dictOf(gi).forEach((v, k) => { at[String(v)] = k })
    const hit = at[String(step.value)]
    narrow(gi, hit === undefined ? [] : [hit])
  }
  // 最后一段：读者点出来的**联动收窄**（T10）。与上面三段走的是同一条 `narrow`，差别只有两条
  // ——不进 `PATH`（面包屑不留步，所以它开不出容器来），以及**发起卡片自己不吃自己那一条**。
  //
  // 认人靠 `cid` 而不是「这张视图是谁的」：`sparkSeries` / `cubeTotalsFor` 会拿临时的
  // take/depth 视图来调这一趟，按视图认人就会在合计与迷你趋势上把发起卡片误判成别人
  // ——那正是「口径只在一个面上生效」，本方案最贵的一类错。
  //
  // 取值比法与上面面包屑那段逐字相同（`String(值)` 查字典），找不到 = 一行都不要：宁可那几张
  // 卡空掉（点了一个本就不该有的值），也不要当没点过——后者是「点了没反应」。
  for (const pin of header.pins ?? []) {
    if (pin.from === cid) continue
    const g = header.grain[pin.gi]
    if (!g) continue
    const at: Record<string, number> = {}
    g.dict.forEach((v, k) => { at[String(v)] = k })
    const pick: number[] = []
    for (const v of pin.values) { const k = at[String(v)]; if (k !== undefined) pick.push(k) }
    narrow(pin.gi, pick)
  }
  // 最末一段（D2）：读者**跳过来**时带的那条参数。与上面四段走同一条 `narrow`，与 `pins` 一样
  // 挂在表头上——于是合计 / 小计 / 迷你趋势那三处**不用各传一次参数**就都吃得到（那几处各自调
  // 归并，参数传不到那么深，正是「口径只在一个面上生效」那类错，见 `attachPins` 那段说明）。
  //
  // **只认目标页的卡**（方案红线 1）：范围写在 `ids` 上，`cid` 不在里面就一条都不加。挂的时候
  // 由 runtime 按「目标页上有哪些卡」算出来——cube 头按源共享，同源的两张卡跨页共用一份，
  // 不按卡片 id 收的话，读者跳走之后回头切回原来那页，那页也变了。
  //
  // `ids` 缺省（或 `cid` 缺省）时**不加这一层**：这个入参是「调这一趟的卡片是谁」的唯一凭据，
  // 而 `ids` 是「哪些卡片在目标页上」的唯一凭据，两样缺一样都没有「在不在目标页上」可言——
  // 宁可少收一层（那时归并结果与不带参数逐字相同），也不要按源把一整页之外的地方一起收窄。
  //
  // 取值比法与上面三段逐字相同（`String(值)` 查字典），**找不到 = 一行都不要**：与联动同一个
  // 选择——宁可目标页空掉（点了一个这一列字典里没有的值），也不要当没跳过。空掉是**看得见**的
  // （页顶那条参数条会说明这一页为什么被筛着），而当没跳过是「跳了，什么都没变」。
  const jp = header.param
  if (jp && cid !== undefined && jp.ids && jp.ids.indexOf(cid) >= 0) {
    const g = header.grain[jp.gi]
    if (g) {
      const at: Record<string, number> = {}
      g.dict.forEach((v, k) => { at[String(v)] = k })
      const pick: number[] = []
      for (const v of jp.values) { const k = at[String(v)]; if (k !== undefined) pick.push(k) }
      narrow(jp.gi, pick)
    }
  }
  return allowed
}

/** 明细卡那一批行**套过筛选谓词**之后剩下的（§22.4）。返回 `null` = **一条筛选都吃不了**，
 *  调用方整格不动（卡片停在导出时那批行上，与从前逐字相同）。
 *
 *  **为什么只能「就地滤」**：明细表**不进 cube**（`report_cube._is_detail`），它的行是导出那一刻
 *  嵌进快照的 `values[compId]`，产物不查数（`docs/REPORT-ENHANCEMENTS-PLAN.md` 第 2 条全局约束）。
 *  所以这一条能给读者的，就是「把他手上那批行按当前筛选再滤一遍」。
 *
 *  **而能滤的前提是那批行答得了这个问题**，三条判据各对应一条边界，缺一条就会报假数：
 *
 *  - **字段在那张表的列清单里**（别名就是列名，`query_dsl._dim_ref`）：筛选器作用在列上，
 *    这一列不在本表里就无从谈起。不在 = 这一条不进谓词。
 *  - **这一条是读者在导出那一份上收窄出来的**（`follows`）：嵌进来的那批行是组产物时**已经按
 *    导出那一刻的默认值筛过**的（`filterExtrasBySource` 把报表级筛选的默认值并进了每条查询）。
 *    拿它再去筛一个**换过**的值只会得到 0 行——作者的默认值是华东、读者点了华南，卡片会说
 *    「华南没有订单」，而华南不是没有数据。**宁可这一条不吃**，也不要报一个假数。
 *  - **那批行是全量而不是截断**（见下面边界④）：取满了 `limit` 就说明后面还有没嵌进来的行，
 *    「0 行」在这时证不了「没有」。
 *
 *  **必须自足**（理由见文件头）：只用四个入参 + JS 内建，它会被整段内联进产物。
 *  谓词本身**逐字照抄 `allowMask` 的筛选那一段**（那个函数是参考实现）：日期两种截到前 10 个
 *  字符比字符串、其余 `String(值)` 精确相等、空选择 = 全部。口径分两处写的话，同一个界面状态
 *  会在两张卡上给出两种结果，而两处看着都正常。 */
export function detailRows(
  res: {
    columns?: readonly { name: string }[]
    rows?: readonly unknown[][]
    /** 那条明细查询的 `limit`（`query_dsl` 往回带的那一个，原样存在快照里）。**只看这一个证据**：
     *  取满了就是截断，没取满就是全量，没有它（手工造的快照）就不下断言。 */
    limit?: number
  } | undefined,
  filters: readonly FilterLike[] | undefined,
  sel: Readonly<Record<string, readonly unknown[] | undefined>> | undefined,
  baked: Readonly<Record<string, readonly unknown[] | undefined>> | undefined,
): unknown[][] | null {
  const has = (a: readonly unknown[] | undefined): boolean => {
    if (!a || !a.length) return false
    for (let i = 0; i < a.length; i += 1) if (a[i] !== null && a[i] !== undefined && a[i] !== '') return true
    return false
  }
  /** 一条筛选器此刻的选择**是不是**导出那一刻那份的收窄。三条口径：
   *  - 导出那一刻**没选**（作者没写 `default`，绝大多数报表）→ 那时嵌进来的就是全量，恒真；
   *  - 读者**清空了** → 他要的是「全部」，而嵌进来的只是其中一部分，不算收窄，恒假；
   *  - 日期两种比**区间包含**（两端一律截到前 10 个字符，与 `allowMask` 同一把尺子，开着的口
   *    算无穷），其余比**取值集合**（`String(值)` 同一把尺子）。 */
  const follows = (f: FilterLike, cur: readonly unknown[]): boolean => {
    const was = baked?.[f.id]
    if (!has(was)) return true
    if (!has(cur)) return false
    const cut = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v).slice(0, 10))
    if (f.control === 'date' || f.control === 'dateRange') {
      const wlo = cut(was![0])
      const whi = f.control === 'date' ? wlo : cut(was![1])
      const clo = cut(cur[0])
      const chi = f.control === 'date' ? clo : cut(cur[1])
      if (wlo !== null && (clo === null || clo < wlo)) return false
      if (whi !== null && (chi === null || chi > whi)) return false
      return true
    }
    const set: Record<string, number> = {}
    for (const v of was!) set[String(v)] = 1
    for (const v of cur) if (!set[String(v)]) return false
    return true
  }
  const cols = res?.columns ?? []
  const at: Record<string, number> = {}
  for (let c = 0; c < cols.length; c += 1) at[String(cols[c].name)] = c
  const terms: { col: number; lo?: string | null; hi?: string | null; set?: Record<string, number> }[] = []
  const cut = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v).slice(0, 10))
  for (const f of filters ?? []) {
    const vals = sel?.[f.id]
    // 空选择 = 全部 = 不加约束（与 `allowMask` 同一句）：不选就不进谓词
    if (!has(vals)) continue
    if (!follows(f, vals!)) continue
    const col = at[String(f.field)]
    if (col === undefined) continue
    if (f.control === 'date' || f.control === 'dateRange') {
      const lo = cut(vals![0])
      terms.push({ col, lo, hi: f.control === 'date' ? lo : cut(vals![1]) })
    } else {
      const set: Record<string, number> = {}
      for (const v of vals!) set[String(v)] = 1
      terms.push({ col, set })
    }
  }
  if (!terms.length) return null
  const out: unknown[][] = []
  for (const row of res?.rows ?? []) {
    let keep = true
    for (const term of terms) {
      const cell = row[term.col]
      if (term.set) {
        if (!term.set[String(cell)]) { keep = false; break }
      } else {
        // NULL 参与比较是 UNKNOWN，DuckDB 也让它落选（与 `allowMask` 逐字相同）
        if (cell === null || cell === undefined) { keep = false; break }
        const k = String(cell).slice(0, 10)
        if (term.lo !== null && term.lo !== undefined && k < term.lo) { keep = false; break }
        if (term.hi !== null && term.hi !== undefined && k > term.hi) { keep = false; break }
      }
    }
    if (keep) out.push(row as unknown[])
  }
  // **边界④（2026-09-27 真机量出来的）**：明细卡的快照是 **top-N**，不是全量。上面只要有一条
  // 谓词进得去，就会算出「匹配 0 行」，而产物把它印成「无匹配数据」——那是一句**关于整个数据集
  // 的断言**，可手上只有 N 行。真报表上量到的样子：明细卡 `limit=100`、首屏正好 100 行，
  // 读者从下拉里挑一个**不在那 100 行里**的订单编号（那串值来自筛选器自己的字典，即数据集里
  // 确实有它），卡片印「无匹配数据」。
  // 证据只有一个：`limit`。取满了 ⇒ 后面还有没嵌进来的行 ⇒ 0 行证不了「没有」；没取满 ⇒ 那就
  // 是全量 ⇒ 0 行是真没有。证不了的时候按「一条谓词都吃不了」同等处置（`null`、整格不动）——
  // 那**正是这一项落地之前的行为**，读者不会因此看到新东西；反过来，印一句假话才是新的。
  const lim = res?.limit
  if (!out.length && !(typeof lim === 'number' && (res?.rows?.length ?? 0) < lim)) return null
  return out
}

/** `detailRows` / `measureHavingOf` 认的那几样筛选器字段。**与 `ReportFilter` 是同一件事的两个
 *  名字**：这里只声明用得到的四个键，好让这个模块（整段内联进产物）不必依赖 `office-client`
 *  的运行时。`op` 只有 `control: 'number'` 那一档会读（`measureHavingOf`），其余档留空。 */
export interface FilterLike {
  id: string
  field: string
  control: string
  op?: string
}

/** 指标筛选器在**两条路上是两种形状**，这一份是它们的并集：
 *  - 设计器那条路给的是真 `ReportFilter`（`control: 'number'`，还有 `label`/`min`/`max` 那些）；
 *  - 产物那条路给的是 `measureFilterDefsOf` 烘出来的**投影** `{id, field, op}`——生成期
 *    已经按 `control === 'number'` 筛过一遍，投影里**根本没有 `control` 这一位**。
 *
 *  于是这一位在这里**可有可无**：缺省即「这条已经被筛过」。写成必填（`FilterLike` 原来那样）
 *  是**类型在撒谎**——TS 看着 `control: string` 就放行，运行时读到的却是 `undefined`，
 *  于是 `measureHavingOf` 的 `f.control !== 'number'` 把每一条都跳过、门槛永远不生效。
 *  2026-09-27 真机走查第二面抓到的就是这个：产物里框在、作者的值也在，拨了没人理。 */
export type MeasureFilterLike = Omit<FilterLike, 'control'> & { control?: string }

/** 读者此刻把哪几条**指标筛选器**拨成了「要筛」。产出 `query.having` 那一套条目，由调用方塞进
 *  视图的 `having` 上，交给 `reduceComponent` 在归并层执行（A3 落地的那一处）。
 *
 *  **必须自足**（理由见文件头）：只用三个入参 + JS 内建，要被整段内联进产物。
 *
 *  三条口径，与界面上看到的一致：
 *  - **空 = 全部**：框里空着（`undefined`/`''`/`null`）就不发这条 `having`，与 `compileFilters`
 *    那条判空同一件事。**`0` 是一个真门槛**，不许被当成空。
 *  - **算子是作者定的**（`f.op`），缺省 `>=`（那个字面量**与 `report-filters.DEFAULT_FILTER_OP`
 *    是同一个值**，那一份引不了这个模块、这一份引不了那个常量，两处各写一份：改一处要连另一处
 *    一起改，写错的表现是「面板上印着 ≥、产物里按 > 筛」）。
 *  - **只认本视图真有的指标**：`measures` 是那个视图自己声明的度量表。作者把筛选器指向一个
 *    本卡没在算的指标（同一份报表里另一张卡有它）时，这一条**在这个视图上不适用**、静默跳过——
 *    而不是编出一条谁也算不出来的条件把整张卡筛空。
 *
 *  **`control` 缺省即「这条已经被筛过」**（`MeasureFilterLike`）：产物那条路拿到的
 *  `MFILTERS[sid]` 是 `measureFilterDefsOf` 的投影，里面装的全是指标档、`control` 那一格
 *  压根不存在。拿 `f.control !== 'number'` 去问一个投影里没有的位，答案恒为「跳过」——
 *  表现是产物里控件、作者的值、`MFILTERS` 三样都在，读者拨了却一个人也不动。 */
export function measureHavingOf(
  filters: readonly MeasureFilterLike[] | undefined,
  sel: Readonly<Record<string, unknown>> | undefined,
  measures: readonly string[] | undefined,
): { measure: string; op: HavingOp; value: number }[] {
  const out: { measure: string; op: HavingOp; value: number }[] = []
  if (!measures || !measures.length) return out
  for (const f of filters ?? []) {
    if (f.control !== undefined && f.control !== 'number') continue
    if (measures.indexOf(f.field) < 0) continue
    const raw = sel ? sel[f.id] : undefined
    const v = Array.isArray(raw) ? raw[0] : raw
    if (v === undefined || v === null || v === '') continue
    const n = typeof v === 'number' ? v : Number(v)
    if (!Number.isFinite(n)) continue
    // `f.op` 的闭集由 `report_schema` 与 `ReportFilter` 两处把守；末支兜 `>=`（见上）
    out.push({ measure: f.field, op: (f.op || '>=') as HavingOp, value: n })
  }
  return out
}

/** 把读者拨的那几条指标门槛并进某个组件的视图，返回**新的 header**（原样传进去的那个不动）。
 *
 *  为什么要在归并前动视图、而不是换个入口直接算：`having` 只有一个执行点
 *  （`reduceComponent` 里那一段），这也正是 A3 挑的位置——五个渲染面共用它。指标筛选器于是
 *  走的是**与作者写死的那条 `having` 完全相同的一条路**，两处不会算出两种口径。
 *
 *  只在**主归并**上并（`cubeValuesFor` 那一路）：小计 / 合计 / 迷你趋势 / 透视合计那四个
 *  兄弟各是自己的一遍归并，它们保持「相对全体」的语义——一张开了占比的指标卡，分母要是被
 *  读者那道门槛动过，「占比」就不再是占比了（这一条是本批定的口径，写在方案文档 §22.5）。
 *
 *  **一条都没拨时返回传进来的那个对象本身**（不是拷贝）：`paintCard` 每次重画都要走这里，
 *  绝大多数卡没有指标筛选器，恒等地拷一份 header 是白花钱。
 *
 *  **必须自足**（理由见文件头）：只用四个入参 + `Object.keys` / `Array`，**样式上刻意不写展开
 *  运算符**——`cubeTotalsFor` 那一处写明过，展开在低目标下会被打包器换成一个模块级的 helper
 *  调用，而那个 helper 不在内联名单里。 */
export function withMeasureFilters(
  header: CubeHeader,
  cid: string,
  filters: readonly MeasureFilterLike[] | undefined,
  sel: Readonly<Record<string, unknown>> | undefined,
): CubeHeader {
  const view: CubeView | undefined = header.components[cid]
  if (!view) return header
  const extra = measureHavingOf(filters, sel, view.measures)
  if (!extra.length) return header
  const next = {} as CubeView
  for (const k of Object.keys(view)) (next as unknown as Record<string, unknown>)[k] = (view as unknown as Record<string, unknown>)[k]
  next.having = (view.having ?? []).concat(extra)
  const comps: Record<string, CubeView> = {}
  for (const k of Object.keys(header.components)) comps[k] = header.components[k]
  comps[cid] = next
  const out = {} as CubeHeader
  for (const k of Object.keys(header)) (out as unknown as Record<string, unknown>)[k] = (header as unknown as Record<string, unknown>)[k]
  out.components = comps
  return out
}

/** 六个比较算子**只有这一份实现**：`reduceComponent` 里执行 `having` 那一段与
 *  `applyMeasureHaving`（查库那条回落路）共用它。
 *
 *  **必须自足**（理由见文件头）：两个入参 + JS 内建。内联进产物时它排在 `reduceComponent`
 *  前面（`report-export.filterRuntimeJs` 那个名单），因为内联体里对它的引用是打包后的短名。
 *
 *  **算不出来的那一格（比值除零、上一期的空桶）一律不满足**：条件是给数定的，而「没有这个数」
 *  既不是大于也不是小于。留着它等于给一个无法解释的组发了通行证。
 *  算子闭集由 `report_schema` 与 `office-client.HavingOp` 两处把守，所以末支就是 `<=`。 */
export function havingHolds(value: unknown, op: HavingOp, target: number): boolean {
  if (typeof value !== 'number') return false
  return op === '=' ? value === target
    : op === '!=' ? value !== target
      : op === '>' ? value > target
        : op === '>=' ? value >= target
          : op === '<' ? value < target
            : value <= target
}

/** 拿一组 `having` 过一遍**已经聚合好的行**（`{columns, rows}`），回一份新的同形状结果。
 *
 *  这一处**只给查库那条回落路用**（设计器在有未保存改动时走它）：那条查询的 SQL 里没有
 *  `HAVING`（`query_dsl.plan` 不认这个键，**传过去是被静默忽略的**），所以读者拨的门槛只能
 *  在回来的行上过一遍。归并那条正路（cube）不走这里——那边由 `reduceComponent` 在
 *  **取前 N 之前**执行同一套算子，位置才是对的。
 *
 *  **这条路的边界**：`limit` 是 SQL 侧取的，于是「先取前 N 再筛」与正路的「先筛再取前 N」
 *  在**同一张卡既配了 limit 又配了门槛、且 limit 真的截断过**时给出的组数可能不同。肯落在这里
 *  是因为产物**没有 cube 就不画筛选栏**（`snapshotHtml` 那句），读者永远见不到这条路；而设计器
 *  里这条路正是「作者刚加完筛选器、文档还是脏的」那一刻，什么都不做的话屏幕上就是一份**不筛**
 *  的预览——比一个边界情形糟得多。
 *
 *  度量列找不到（这一份源没有那个指标）时**那一条原样放过**：与 `measureHavingOf` 跳过它同一条
 *  口径——一条在本卡不适用的门槛不该把整张卡筛空。 */
export function applyMeasureHaving<T extends { columns?: readonly { name: string }[]; rows?: readonly unknown[][] }>(
  res: T,
  having: readonly { measure: string; op: HavingOp; value: number }[] | undefined,
): T {
  if (!having || !having.length) return res
  const cols = res.columns ?? []
  const hits = having.map((h) => ({ h, k: cols.findIndex((c) => c.name === h.measure) })).filter((x) => x.k >= 0)
  if (!hits.length) return res
  const rows = (res.rows ?? []).filter((row) => {
    for (const x of hits) if (!havingHolds(row[x.k], x.h.op, x.h.value)) return false
    return true
  })
  // 展开出来的是 `T & { rows }`，而调用方要的是**原来那个 T**（`DatasetQueryResult` 的 `columns`
  // 是可选的、`ok` 之类的旁支字段都靠这一份原样带过去）——所以这里必须断言回 `T`。
  return { ...res, rows } as T
}

/** cube → 某个组件的输出行（维度在前、度量在后，与 `plan` 的输出列序一致）。
 *
 *  **必须自足**（理由见文件头）：导出那边把这一整段源码内联进产物，所以它只用下面这几个
 *  本地声明 + **`cubeDimNames`** 与 **`cubeDimGrain`**（「下钻后轴上摆哪几维、键是哪几列」
 *  那一处切法的两面）与 **`allowMask`**（收窄那一段，四条路共用的唯一实现）——四个都在产物里
 *  整段内联，见 `report-export.filterRuntimeJs` ——+ JS 内建，不碰模块里的任何其他名字。
 *  只做加法、取极值、数「出现过哪些下标」，没有任何条件解析。
 *
 *  **与 `report_cube.reduce_component` 有一处刻意的不同（A3）**：归并之后那两个算子
 *  （`having` / `topN`）**只有这一份实现**，python 那份不实现它们。理由是 python 那份的
 *  唯一用途是 `_reconcile`——它拿归并结果与**直查那条 SQL** 逐行比，而 SQL 侧没有这两个
 *  算子、也不该有（`_reconcile` 那一段写明了）。既然没人拿 python 那份给用户算数，
 *  第二份实现只会带来「两份的次序规则漂了」这一类无从发现的分歧。
 */
export function reduceComponent(
  header: CubeHeader,
  cols: CubeCols,
  cid: string,
  selection?: CubeSelection,
  drill?: CubeDrill,
): unknown[][] {
  const view = header.components[cid]
  const prims: Record<string, CubePrim> = {}
  for (const p of header.prims) prims[p.id] = p
  const dictOf = (gi: number) => header.grain[gi].dict

  // --- 下钻：有效维度换成阶梯链第 `depth` 级起的那几维（§3.3 规则 2）---
  // 键那一侧的切法（深度 0 走视图、`take` 收头几维）与名字那一侧**同一处**：`cubeDimNames`
  // 切名字、`cubeDimGrain` 切键，两个函数是同一刀的两面（理由见 `cubeDimNames`；`cubeDimGrain`
  // 还管着 T10 的联动收窄该落在哪一列上）。末尾那个 `slice` 是给存量 cube 兜底的——老版本里
  // 这两个数组不保证等长。
  const dimNames = cubeDimNames(view, drill)
  const dims = cubeDimGrain(view, drill).slice(0, dimNames.length)

  /** NULL 混进比较里会让 `a < b` 在字符串/数字之间来回跳，两头一律走同一条通道。 */
  const cmp = (a: unknown, b: unknown): number => {
    if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0
    const x = String(a)
    const y = String(b)
    return x < y ? -1 : x > y ? 1 : 0
  }

  // --- 哪些行看得见：静态过滤 ∩ 筛选器选择 ∩ 面包屑 ∩ 联动收窄，全在 `allowMask` 那一处 ---
  //
  //  末尾那个 `cid` 是「谁在问」：只用来跳过**这张卡片自己点出来的**那条联动收窄（T10）。
  //  这里也只有这一处拿得到 `cid`，所以它不从外面加参数、只从这一层往下传——省得
  //  `cubeTotalsFor` / `sparkSeries` 那几个调归并的地方各自漏传一次。
  const allowed = allowMask(header, view, drill?.steps, selection, undefined, undefined, cid)
  const gate = Object.keys(allowed).map(Number)

  // --- 对照期（T8）：同一棵掩码平移一个周期，再归并一次 ---
  //
  //  **窗不在就没有对照**（筛选器空着 = 全部）：`上一期` 对「全部时间」没有定义，所以那一列给
  //  空值，而不是退回本期。「退回本期」会把差额算成恒等于 0——一张看着像「这份数据真的持平」
  //  的卡，正是本仓最贵的那类静默错误。
  //
  //  `shiftBack` 由**窗自己的长度**定（`periodShiftMonths`），不是另存一个粒度字段：作者把范围
  //  拨成一个月，「上一期」就是上个月；拨成一个季度，就是上个季度。
  const cvc = view.compare
  // **`baseIndex` 看的是「有没有配对照」，不是「这条窗挪不挪得动」**：后者为假时那一列要走
  // 空桶（`null`），而不是落回本期——退回本期等于把差额算成恒 0（见上面那段）。
  const baseIndex = cvc ? cvc.on : -1
  const selAll2 = selection ?? {}
  let baseOn = false
  let shiftBack = 0
  if (cvc) {
    const raw = selAll2[cvc.filter]
    const vals = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw]
    // **两端都得有**才算一条窗。「2024 年起」这种只填一端的，挪完还是开着、还叠在本期上面
    // ——那时对照里装着本期自己，差额差不多是**反号**的。所以那种窗一律当作「没有对照」，
    // 让那一列空着：读者看到空格会去问，看到一个反号的数不会。
    const lo = vals[0] ? String(vals[0]) : null
    const hi = vals[1] ? String(vals[1]) : null
    if (lo !== null && hi !== null) {
      baseOn = true
      shiftBack = periodShiftMonths(lo, hi, cvc.mode)
    }
  }
  const baseAllowed = baseOn ? allowMask(header, view, drill?.steps, selection, undefined, shiftBack, cid) : null
  const baseGate = baseAllowed ? Object.keys(baseAllowed).map(Number) : []

  // 掩码只管「哪些行算上一期」，桶键还是那些行**自己的**日期取值。按区域分组的卡无所谓，但
  // **按日期分组的卡**（「按月看销售额」）上一期的键是 `2025-12-01`、本期是 `2026-01-01`，
  // 两边永远对不上——对照那一列会整列空着，而它跟「上一期真的没有数据」长得一模一样。所以
  // 这一条轴上的键要往**前**拨回本期：拨的只是键的名字，一天的数据都不动。
  //
  // **方向不能反**（把本期的行往后拨）：往后拨要拿本期的行去凑一个可能不存在的日期（1 月 31 日
  // 往后一个月是几号？），是有损的；往前拨永远落在真有数据的那一天上。月份数就是掩码那个
  // `shiftBack`——**两者必须是同一个数**，不然键对上了行没对上。
  //
  // 行块里存的是**字典下标**不是取值（`cols.grain[gi][r]`），而桶键也是下标——所以要拿取值去
  // 拨、再查回本期的下标。拨完那个取值在本期字典里没有，就是「这一格本期没有对应」，这一行
  // 整个不进对照。查回下标时键按**天**取（前 10 个字符）：`shiftMonths` 只认前 10 个字符、
  // `allowMask` 那条日期比较也只比到天，这里跟它们同一条口径。字典里存的是原值，TIMESTAMP 列
  // 会是 `2024-01-15T00:00:00` 这种带时分的串，截到天两边才对得上。
  // （与 `report_cube._shift_months` 那条同名规则同一口径，`test_report_cube.py` 与这里的
  // 单测各钉一遍。）
  const shiftSet: number[] = []
  const shiftSeen: Record<number, Record<string, number>> = {}
  if (baseOn) {
    for (let i = 0; i < dims.length; i += 1) {
      const gi = dims[i]
      if ((header.grain[gi].type || '') !== 'date') continue
      shiftSet.push(i)
      const seen: Record<string, number> = {}
      dictOf(gi).forEach((v, k) => {
        if (v === null || v === undefined) return
        const day = String(v).slice(0, 10)
        if (seen[day] === undefined) seen[day] = k
      })
      shiftSeen[gi] = seen
    }
  }

  // --- 这一组件真正用到的原语（其余原语的数值列一趟都不读）---
  // 节点键（`div` / `sub` / `pct`）**就地写死**，不引模块级常量：这两个闭包连同 `reduceComponent`
  // 整段被 `Function.prototype.toString()` 内联进产物，碰模块里任何别的名字都会带上一个
  // 在产物里不存在的引用（见 `report-export.filterRuntimeJs`）。
  const needed: string[] = []
  // `pct` 是唯一一个要看**全部分组**的节点，所以要另建一个根累加器——没用到就不建。
  let pctOn = false
  const collect = (t: unknown) => {
    const tree = t as { prim?: string; div?: unknown[]; sub?: unknown[]; add?: unknown[]
      mul?: unknown[]; pct?: unknown[] }
    if (tree.div) { collect(tree.div[0]); collect(tree.div[1]); return }
    if (tree.sub) { collect(tree.sub[0]); collect(tree.sub[1]); return }
    if (tree.add) { collect(tree.add[0]); collect(tree.add[1]); return }
    if (tree.mul) { collect(tree.mul[0]); collect(tree.mul[1]); return }
    // 一元节点也是单元素数组，走法与二元的一样（见 `report_cube._TREE_NODES` 那条注释）
    if (tree.pct) { pctOn = true; collect(tree.pct[0]); return }
    if (tree.prim && needed.indexOf(tree.prim) < 0) needed.push(tree.prim)
  }
  for (const t of view.trees) collect(t)

  const blank = (): Record<string, unknown> => {
    const g: Record<string, unknown> = {}
    for (const pid of needed) g[pid] = prims[pid].kind === 'distinct' ? ({} as Record<number, true>) : null
    return g
  }
  /** 把第 r 行折进 `g`。分组桶与根累加器**共用这一段**：两个桶的口径必须逐字相同，
   *  各写一遍迟早会漂，而漂了的症状是「占比的分母差一点点」——没人看得出来。 */
  const acc = (g: Record<string, unknown>, r: number) => {
    for (const pid of needed) {
      const prim = prims[pid]
      const gi = prim.grain as number
      if (prim.kind === 'distinct') {
        ;(g[pid] as Record<number, true>)[cols.grain[gi][r]] = true
        continue
      }
      if (prim.kind === 'minval' || prim.kind === 'maxval') {
        const v = dictOf(gi)[cols.grain[gi][r]]
        const hold = g[pid] as [unknown] | null
        if (hold === null) g[pid] = [v]
        else if (v !== null && v !== undefined
          && (hold[0] === null || hold[0] === undefined
            || (prim.kind === 'minval' ? cmp(v, hold[0]) < 0 : cmp(v, hold[0]) > 0))) g[pid] = [v]
        continue
      }
      const v = cols.prims[pid][r]
      if (v === null) continue
      const cur = g[pid] as number | null
      if (prim.kind === 'sum' || prim.kind === 'count') g[pid] = cur === null ? v : cur + v
      else if (prim.kind === 'min') g[pid] = cur === null ? v : Math.min(cur, v)
      else if (prim.kind === 'max') g[pid] = cur === null ? v : Math.max(cur, v)
    }
  }

  // 根累加器：**同一份可见行、不分组的那个和**，就是 `pct` 的分母。口径与 SQL 侧那条
  // `SUM(...) OVER ()` 对齐（同一个 `allowMask`、同一批行，只是不按维度分桶）。
  //
  // 对照那一趟要**自己那个**根：占比类的指标，对照值是「上一期的占比」，分母是上一期的总计。
  // 拿本期的总计去除它，得到的是一个谁也不认识的数。
  const root: Record<string, unknown> | null = pctOn ? blank() : null
  const baseRoot: Record<string, unknown> | null = pctOn && cvc ? blank() : null

  const groups: Record<string, Record<string, unknown>> = {}
  // 对照那一趟的分桶。**开着就在这一趟里一起攒**：同一批行只是过两套闸，
  // 分两趟扫等于把每行的原语读两遍，而这份行块可能上百万行。
  const baseGroups: Record<string, Record<string, unknown>> = {}
  const order: string[] = []
  for (let r = 0; r < cols.rowCount; r += 1) {
    let drop = false
    for (const gi of gate) if (!allowed[gi][cols.grain[gi][r]]) { drop = true; break }
    if (drop) {
      // 本期看不见的这一行，**对照那一趟仍可能看得见**：两条窗各管各的。所以这里不能
      // 顺手 `continue` 掉——上一期有、本期没有的行，正是「去年这个月有、今年没了」。
    } else {
      const key = dims.map((gi) => cols.grain[gi][r]).join(',')
      let g = groups[key]
      if (!g) {
        g = groups[key] = blank()
        order.push(key)
      }
      acc(g, r)
      if (root) acc(root, r)
    }
    if (!baseAllowed) continue
    let keep = true
    for (const gi of baseGate) if (!baseAllowed[gi][cols.grain[gi][r]]) { keep = false; break }
    if (!keep) continue
    // 桶**按需建**：这一行可能排在「本期也有它的那一行」前面，那时 `groups[key]` 还没建。
    // 建了不用的桶不会进输出——输出只走 `order`，而 `order` 由本期那条闸决定。
    let bkey: string
    if (shiftSet.length === 0) {
      bkey = dims.map((gi) => cols.grain[gi][r]).join(',')
    } else {
      const parts: unknown[] = []
      let miss = false
      for (let i = 0; i < dims.length; i += 1) {
        const gi = dims[i]
        let v: unknown = cols.grain[gi][r]
        if (shiftSet.indexOf(i) >= 0) {
          const raw = v === null || v === undefined ? null : dictOf(gi)[v as number]
          const moved = raw === null || raw === undefined ? null : shiftMonths(String(raw), shiftBack)
          const at = moved === null ? undefined : shiftSeen[gi][moved.slice(0, 10)]
          if (at === undefined) { miss = true; break }
          v = at
        }
        parts.push(v)
      }
      if (miss) continue
      bkey = parts.join(',')
    }
    const bg = baseGroups[bkey] ?? (baseGroups[bkey] = blank())
    acc(bg, r)
    if (baseRoot) acc(baseRoot, r)
  }

  // `rt` = 这一棵树算 `pct` 时该拿哪个根累加器：本期那几棵走本期的、对照那棵走对照的
  // （见上面 `baseRoot` 那段）。递归里一路带着它，不然一棵 `pct` 树的下半截会摸回本期的分母。
  const resolve = (tree: unknown, g: Record<string, unknown>, rt: Record<string, unknown> | null): number | null => {
    const t = tree as { prim?: string; div?: unknown[]; sub?: unknown[]; add?: unknown[]
      mul?: unknown[]; pct?: unknown[] }
    if (t.div) {
      const a = resolve(t.div[0], g, rt)
      const b = resolve(t.div[1], g, rt)
      if (a === null || b === null || b === 0) return null
      return a / b
    }
    if (t.sub) {
      const a = resolve(t.sub[0], g, rt)
      const b = resolve(t.sub[1], g, rt)
      // 缺一边就是算不出来——加法语义的 0 兜底会把「这行没数据」画成一个 0，那是编数
      if (a === null || b === null) return null
      return a - b
    }
    if (t.add) {
      const a = resolve(t.add[0], g, rt)
      const b = resolve(t.add[1], g, rt)
      // 同上：`空 + 有 = 空`，不兜 0（与 SQL 侧的 `(a + b)` 同一条口径）
      if (a === null || b === null) return null
      return a + b
    }
    if (t.mul) {
      const a = resolve(t.mul[0], g, rt)
      const b = resolve(t.mul[1], g, rt)
      // 同上。乘不可加，但那只说的是「分组的乘积加起来 ≠ 合计」——两边各自归并之后再相乘
      // 就是对的，这正是它必须做成节点、不能预印成数的原因。
      if (a === null || b === null) return null
      return a * b
    }
    if (t.pct) {
      // 分子走分组桶、分母走根累加器；总计是 0 或算不出来时给 null（与 SQL 侧 `NULLIF(…,0)`
      // 同一口径——0/0 不该画成 0%）
      const a = resolve(t.pct[0], g, rt)
      const total = resolve(t.pct[0], rt as Record<string, unknown>, rt)
      if (a === null || total === null || total === 0) return null
      return a / total
    }
    const pid = t.prim as string
    const kind = prims[pid].kind
    const v = g[pid]
    // `v` 为空只可能是**对照那一趟的空桶**（本期每一组至少有它自己那一行）。数与 `sum` 那边
    // 同一口径：一组一行都没有就是「没这个数」，不是 0。
    if (kind === 'distinct') return v ? Object.keys(v as Record<number, true>).length : null
    if (kind === 'minval' || kind === 'maxval') return v === null ? null : ((v as unknown[])[0] as number | null)
    return v as number | null
  }

  // 对照那一趟的**空桶**：某一组在本期有、在上一期一行都没有时拿它去解析（解出来是 null）。
  // 窗整个没设时也走它。全程共用一份——`resolve` 只读不写，攒值的只有 `acc`，而它从不碰这个桶。
  const emptyBucket = cvc ? blank() : null

  let out: unknown[][] = order.map((key) => {
    // 无维度的组件（kpi、报表级汇总）只有一组，键是空串——**不能拿它去 split**：
    // `''.split(',')` 是 `['']`、`Number('')` 是 `0`，凭空多出一个下标 0，撞到 `view.dims[0]`
    // 那个 undefined 上就是一句 `reading 'dict'` 的 TypeError，整段 redraw 从这一格开始断掉。
    // Python 那份按**下标元组**分组（`report_cube.reduce_component`），空维度就是空元组，没这一出。
    const idx = dims.length ? key.split(',').map(Number) : []
    const row: unknown[] = idx.map((i, k) => dictOf(dims[k])[i])
    for (let i = 0; i < view.trees.length; i += 1) {
      const isBase = i === baseIndex
      row.push(resolve(view.trees[i], isBase ? (baseGroups[key] ?? (emptyBucket as Record<string, unknown>)) : groups[key],
        isBase ? baseRoot : root))
    }
    return row
  })

  const pos: Record<string, number> = {}
  // 用**有效**维度名而不是视图上那份：排序字段按名字找列，钻过之后原来的维度名已经不在输出里
  // （`pos` 里找不到就跳过它，正是规则 3 要的效果——留着它 sidecar 那条路会直接报错）。
  // 度量名不随下钻变，位置却随有效维度的个数整体前移，所以两者必须一起排。
  dimNames.concat(view.measures).forEach((name, i) => {
    if (pos[name] === undefined) pos[name] = i
  })  /** 数值与文本各占一条通道，混型时不会把 `10` 与 `'10'` 混起来、也不会抛 TypeError；
   *  NULL 走最高那条（升序落到最后），降序时被下面的取反带到最前——与 Python 那份逐字一致，
   *  而它已经与 DuckDB 的实际次序对过账（见 `report_cube._cmp_values`）。 */
  const rank = (v: unknown): [number, number, string] => {
    if (v === null || v === undefined) return [1, 0, '']
    if (typeof v === 'number') return [0, v, '']
    return [0, 0, String(v)]
  }
  const byRank = (a: unknown, b: unknown): number => {
    const x = rank(a)
    const y = rank(b)
    return x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0)
  }
  // --- 归并之后的两个算子（A3）：指标筛选 → 前 N ---
  //
  //  **必须在归并层做，不能在 SQL 里做**（这条是 A3 的核心）：cube 是**预聚合**的，SQL 里取
  //  前 N 等于「按全量取前 N 组」——读者拨了筛选器之后**还是那 N 组**，图表上看着正常、口径
  //  是错的。这里算的才是「当前掩码上的前 N」。侧车因此**一个字都不改 SQL**，只把 `topN` /
  //  `having` 照抄进视图（`report_cube` 那一段），由这一处执行——五个渲染面于是白拿。
  //
  //  **`having` 在 `topN` 之前**（先筛后取前 N，与 SQL 里 `HAVING` 在窗口之前同一个直觉）：
  //  反过来会得到「前 10 里筛掉 3 个 = 只剩 7 个」，而用户要的是「满足条件的各组里前 10」。
  const havingList = view.having
  if (havingList && havingList.length) {
    out = out.filter((row) => {
      for (const h of havingList) {
        const k = view.measures.indexOf(h.measure)
        if (k < 0) continue
        // 比较本身在 `havingHolds` 里（六个算子只有那一份实现，查库那条回落路共用它）
        if (havingHolds(row[dims.length + k], h.op, h.value)) continue
        return false
      }
      return true
    })
  }
  const pick = view.topN
  if (pick && out.length) {
    const k = view.measures.indexOf(pick.measure)
    if (k >= 0) {
      const at = dims.length + k
      const dir = pick.order === 'asc' ? 1 : -1
      const idx: number[] = []
      for (let i = 0; i < out.length; i += 1) idx.push(i)
      //  **同分时的次序由 grain 的字典序兜底**，不靠 `Array.prototype.sort` 的稳定性：
      //  「稳定」保的是**输入顺序**，而输入顺序来自 cube 的行序——换一个宿主打开产物，
      //  同分的两组就可能换位置，而那是**看得出来的错**（用户会以为数据变了）。
      idx.sort((a, b) => {
        const x = out[a][at]
        const y = out[b][at]
        const xn = typeof x === 'number'
        const yn = typeof y === 'number'
        // 算不出来的那一格**永远排在最后**（升序降序都一样）：它不是最小的也不是最大的。
        // 照 `rank` 那条「NULL 最高」的口径走的话，降序（「前 N」的缺省方向）会把这些组
        // 摆到最前面——一张「销售前 10」的榜首十个算不出数的地区。
        if (xn !== yn) return xn ? -1 : 1
        const d = xn ? byRank(x, y) * dir : 0
        if (d) return d
        for (let j = 0; j < dims.length; j += 1) {
          const t = byRank(out[a][j], out[b][j])
          if (t) return t
        }
        return 0
      })
      const n = Math.max(0, Math.floor(pick.n))
      out = idx.slice(0, n).map((i) => out[i])
    }
  }

  // 从最后一个排序字段往前**倒着**做稳定排序：每一步把「方向」交给比较器取反，前面排好的
  // 次序在后面几步里被稳定地保留住（多关键字排序的标准做法）。
  for (let s = view.sort.length - 1; s >= 0; s -= 1) {
    const [field, direction] = view.sort[s]
    const i = pos[field]
    if (i === undefined) continue
    out.sort((ra, rb) => (direction === 'desc' ? -byRank(ra[i], rb[i]) : byRank(ra[i], rb[i])))
  }
  return out.slice(0, view.limit)
}
