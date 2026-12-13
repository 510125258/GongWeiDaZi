import { describe, expect, it } from 'vitest'
import { Buffer } from 'node:buffer'
import { gzipSync } from 'node:zlib'
import {
  allowMask,
  applyMeasureHaving,
  base64ToBytes,
  bytesToBase64,
  canUngzip,
  cubeHash,
  cubeValuesFor,
  cubeWidth,
  cubeSubtotalsFor,
  cubeTotalsFor,
  cubePivotTotalsFor,
  cubeDimGrain,
  cubeDimNames,
  decodeCube,
  detailRows,
  decodeCubeBase64,
  datasetRuntimeSource,
  encodeDataset,
  gunzip,
  havingHolds,
  measureHavingOf,
  openCubeFile,
  openDataset,
  periodShiftMonths,
  readDataset,
  reduceComponent,
  shiftMonths,
  sparkSeries,
  withMeasureFilters,
  type CubeDrill,
  type CubeHeader,
  type CubeParam,
  type CubePin,
  type CubeFrame,
  type CubeView,
} from './report-dataset'
import { CUBE_SAMPLE } from './__fixtures__/cube-sample'
import { withSpark } from './report-chart'
import type { DatasetQueryResult } from './office-client'
import type { DrillStep, DrillValue } from './report-drill'

/** fixture 的头部是 JSON 字面量（`as const` 让它整棵只读），跑起来就是 `CubeHeader` 的形状 */
const header = CUBE_SAMPLE.header as unknown as CubeHeader

/** 这一档用例带的下钻（没有这个键 = 没下钻，走作者摆的视图）。
 *  fixture 是 `as const` 的，整棵只读，所以在这里收一次类型。 */
function drillOf(c: (typeof CUBE_SAMPLE.cases)[number]): CubeDrill | undefined {
  const d = (c as {
    drill?: { depth: number; steps: readonly DrillStep[]; take?: number }
  }).drill
  if (!d) return undefined
  return {
    depth: d.depth,
    steps: d.steps.map((s) => ({ dimension: s.dimension, value: s.value })),
    ...(d.take === undefined ? {} : { take: d.take }),
  }
}

function b64(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, 'base64'))
}

/** 手搓一份**最小** payload：格式的权威口径由下面那条 fixture 用例钉着（那是 sidecar 真吐的
 *  字节），这里只是把「宽度 / NaN」这两个 fixture 覆盖不到的边界摆出来。 */
function encode(header: CubeHeader, grain: number[][], prims: Record<string, (number | null)[]>): Uint8Array {
  const hb = Buffer.from(JSON.stringify(header), 'utf8')
  const parts: Buffer[] = []
  const head = Buffer.alloc(4)
  head.writeUInt32LE(hb.length, 0)
  parts.push(head, hb)
  header.grain.forEach((c, ci) => {
    const list = grain[ci]
    const buf = Buffer.alloc(list.length * cubeWidth(c.dict.length))
    list.forEach((v, i) => {
      const w = cubeWidth(c.dict.length)
      if (w === 1) buf.writeUInt8(v, i)
      else if (w === 2) buf.writeUInt16LE(v, i * 2)
      else buf.writeUInt32LE(v, i * 4)
    })
    parts.push(buf)
  })
  for (const p of header.prims) {
    if (p.kind === 'distinct' || p.kind === 'minval' || p.kind === 'maxval') continue
    const buf = Buffer.alloc(prims[p.id].length * 8)
    prims[p.id].forEach((v, i) => buf.writeDoubleLE(v === null ? NaN : v, i * 8))
    parts.push(buf)
  }
  return new Uint8Array(Buffer.concat(parts))
}

describe('decodeCube（读 sidecar 真吐出来的字节）', () => {
  it('解出来的头部与 sidecar 记录的一致，行数也对得上', async () => {
    const got = await openCubeFile(b64(CUBE_SAMPLE.data))
    expect(got.header).toEqual(header)
    expect(got.cols.rowCount).toBe(CUBE_SAMPLE.rowCount)
    // 每一列的下标数组长度必须等于行数——短一截就说明宽度算错了
    for (const col of got.cols.grain) expect(col).toHaveLength(CUBE_SAMPLE.rowCount)
    for (const id of Object.keys(got.cols.prims)) expect(got.cols.prims[id]).toHaveLength(CUBE_SAMPLE.rowCount)
  })

  it('内容哈希与 sidecar 回写进 json 的 `dataHash` 逐字相同', async () => {
    const payload = await gunzip(b64(CUBE_SAMPLE.data))
    expect(await cubeHash(payload)).toBe(CUBE_SAMPLE.dataHash)
  })

  it('字典下标按该列字典大小选宽度：256 个取值的列 1 字节、257 个 2 字节', () => {
    expect([cubeWidth(1), cubeWidth(256), cubeWidth(257), cubeWidth(65536 + 1)]).toEqual([1, 1, 2, 4])
  })

  it('2 字节下标真的按 uint16 读（宽度选错时数字会静默变小）', () => {
    const dict = Array.from({ length: 300 }, (_, i) => `v${i}`)
    const h: CubeHeader = {
      v: 1, sheet: 's', rowCount: 2,
      grain: [{ name: '地区', type: 'string', dict }],
      prims: [{ id: 'p0', kind: 'sum', sql: null, grain: null }],
      filterGrain: {}, components: {},
    }
    const { cols } = decodeCube(encode(h, [[0, 299]], { p0: [1.5, 2.5] }))
    expect(cols.grain[0]).toEqual([0, 299])
    expect(cols.prims.p0).toEqual([1.5, 2.5])
  })

  it('NULL 走 NaN 往返成 null（NaN 参与算术仍是 NaN，「这一格没有值」自然传播）', () => {
    const h: CubeHeader = {
      v: 1, sheet: 's', rowCount: 3,
      grain: [{ name: '地区', type: 'string', dict: ['华东'] }],
      prims: [{ id: 'p0', kind: 'sum', sql: null, grain: null }],
      filterGrain: {}, components: {},
    }
    const { cols } = decodeCube(encode(h, [[0, 0, 0]], { p0: [1.5, null, -2] }))
    expect(cols.prims.p0).toEqual([1.5, null, -2])
  })

  it('环境支不支持 gzip 解压能问得出来（老内置浏览器缺 `DecompressionStream`）', () => {
    expect(canUngzip()).toBe(true)
    expect(typeof gunzip).toBe('function')
  })
})

describe('reduceComponent（与 Python 参考实现逐行对账）', () => {
  for (const c of CUBE_SAMPLE.cases) {
    const sel = c.selection as Record<string, string | string[] | null>
    const drill = drillOf(c)
    const bits = [c.cid, Object.keys(sel).length ? JSON.stringify(sel) : '不筛']
    if (drill) bits.push(`钻到第 ${drill.depth} 级${drill.take === undefined ? '' : `·只留前 ${drill.take} 维`}`)
    it(`${bits.join(' · ')} 的输出与 sidecar 一致`, async () => {
      const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
      expect(reduceComponent(h, cols, c.cid, sel, drill)).toEqual(c.rows as unknown as unknown[][])
    })
  }

  it('筛选器拨动真的换数：选一个月份之后只剩那一行', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const months = h.grain[h.filterGrain.f_2].dict as string[]
    const rows = reduceComponent(h, cols, 'c_1', { f_2: [months[0]] })
    expect(rows.every((r) => r[1] === months[0])).toBe(true)
    expect(rows.length).toBeGreaterThan(0)
  })

  it('空选择 = 「全部」= 不加约束（与 `compileFilters` 同一条口径）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    expect(reduceComponent(h, cols, 'c_1', { f_1: [] })).toEqual(reduceComponent(h, cols, 'c_1'))
  })

  it('无维度的组件（kpi 那种）归并成一整行——空分组键不能拿去 split 成下标', async () => {
    // 回归：`''.split(',')` 是 `['']`、`Number('')` 是 `0`，于是凭空多出一个下标 0，
    // 撞到 `dims[0]` 那个 undefined 上就是 `reading 'dict'`，导出里整段 redraw 从这里断掉。
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const base = h.components.c_1
    const h2: CubeHeader = {
      ...h,
      components: { ...h.components, c_kpi: { ...base, dims: [], dimNames: [], sort: [] } },
    }
    const rows = reduceComponent(h2, cols, 'c_kpi')
    expect(rows).toHaveLength(1)
    // 没有维度列打头，度量就从下标 0 起——与有维度的组件错开的是这一点
    expect(rows[0]).toHaveLength(base.measures.length)
    // 逐行加回去应当与整表合计一致（销售金额合计、记录数这两列可加；均价/单均是比值、加不得）
    const all = reduceComponent(h, cols, 'c_1')
    expect(rows[0][0]).toBeCloseTo(all.reduce((s, r) => s + (r[2] as number), 0), 6)
    expect(rows[0][1]).toBe(all.reduce((s, r) => s + (r[3] as number), 0))
  })

  it('无维度的组件也吃筛选：拨一个筛选值之后那一行跟着变小', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const h2: CubeHeader = { ...h, components: { ...h.components, c_kpi: { ...h.components.c_1, dims: [], dimNames: [], sort: [] } } }
    const months = h.grain[h.filterGrain.f_2].dict as string[]
    const one = reduceComponent(h2, cols, 'c_kpi', { f_2: [months[0]] })[0][1] as number
    const total = reduceComponent(h2, cols, 'c_kpi')[0][1] as number
    expect(one).toBeGreaterThan(0)
    expect(one).toBeLessThan(total)
  })
})

/** 占比（`pct`）。归并器里唯一一个**要看全部分组**的节点：分母是「同一份可见行、不分组的
 *  那个和」，所以 `reduceComponent` 为它另建了一个根累加器（Python 那份同款）。
 *
 *  fixture 的 `c_1` 第一个度量「销售金额合计」是 `{prim:'p0'}`、可加——拿它当分子最省事：
 *  期望值不必手算，直接取基准那一列再除以它自己的总和。 */
describe('reduceComponent · 占比（pct 的根累加器）', () => {
  /** `c_1` 的视图换成「只有一列占比」。三处必须跟着换：
   *  `measures` 改名字、`trees` 包一层 `pct`、`sort` 清空——排序列是按**名字**找列的，
   *  改了度量名之后原来那几项全是废项，留着只会让行序与基准对不上（比数时对错行）。 */
  const pctView = (h: CubeHeader, tree: unknown, patch: Partial<CubeHeader['components'][string]> = {}): CubeHeader => ({
    ...h,
    components: {
      ...h.components,
      c_pct: { ...h.components.c_1, measures: ['占比'], trees: [{ pct: [tree] }], sort: [], ...patch },
    },
  })
  /** 基准那一列的「维键 → 值」。按**键**比而不是按下标：两份的行序不一定相同。 */
  const byKey = (rows: unknown[][]): Map<string, number> =>
    new Map(rows.map((r) => [`${r[0]}|${r[1]}`, r[2] as number]))

  it('每一格 = 那一格 ÷ 可见行的总和，整列加起来是 1', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const sum = h.components.c_1.trees[0]
    expect(sum, 'fixture 的第一个度量换形状了——这条用例的分母假设它可加').toEqual({ prim: 'p0' })
    const base = reduceComponent(h, cols, 'c_1')
    const total = base.reduce((s, r) => s + (r[2] as number), 0)
    const rows = reduceComponent(pctView(h, sum), cols, 'c_pct')
    expect(rows).toHaveLength(base.length)
    const want = byKey(base)
    for (const r of rows) {
      const k = `${r[0]}|${r[1]}`
      expect(want.has(k), `冒出来一行基准里没有的：${k}`).toBe(true)
      expect(r[2] as number).toBeCloseTo((want.get(k) as number) / total, 12)
    }
    expect(rows.reduce((s, r) => s + (r[2] as number), 0)).toBeCloseTo(1, 12)
  })

  it('分母跟着筛选器走——收窄之后各格之和**仍是 1**（不是拿全表的总和当分母）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const sum = h.components.c_1.trees[0]
    const months = h.grain[h.filterGrain.f_2].dict as string[]
    const sel = { f_2: [months[0]] }
    const base = reduceComponent(h, cols, 'c_1', sel)
    const total = base.reduce((s, r) => s + (r[2] as number), 0)
    const want = byKey(base)
    const rows = reduceComponent(pctView(h, sum), cols, 'c_pct', sel)
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows) {
      expect(r[2] as number).toBeCloseTo((want.get(`${r[0]}|${r[1]}`) as number) / total, 12)
    }
    expect(rows.reduce((s, r) => s + (r[2] as number), 0)).toBeCloseTo(1, 12)
  })

  it('没有维度（kpi 那种）时只有一组，它的总计就是它自己 → 恒为 1', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const rows = reduceComponent(pctView(h, h.components.c_1.trees[0], { dims: [], dimNames: [] }), cols, 'c_pct')
    expect(rows).toHaveLength(1)
    expect(rows[0][0] as number).toBeCloseTo(1, 12)
  })

  it('总计算出来是 0 时给 null——**不画成一个 0%**（与 SQL 侧那条 `NULLIF(…, 0)` 同口径）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    // 自己减自己：每一组的分子都是 0，根累加器的分母也是 0 → 0/0
    const zero = { sub: [h.components.c_1.trees[0], h.components.c_1.trees[0]] }
    const rows = reduceComponent(pctView(h, zero), cols, 'c_pct')
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows) expect(r[2]).toBeNull()
  })
})

/** 下钻那条路（口径见 `docs/REPORT-DRILLDOWN-PLAN.md` §3.3）：走到第 j 级时轴上摆的是
 *  `L.slice(j)`、前 j 级各锁一个取值。**轴上因此可能变多**（二维表钻一级还是二维，一维的会变两维），
 *  所以深度 0 必须走作者摆的 `dims`——两者只在阶梯的头几项与轴重合时才碰巧是同一件事。
 *
 *  fixture 那份 c_1 的阶梯是 `[区域, 订单日期月, 订单日期日]`，而它的轴是 `[区域, 订单日期月]`：
 *  头两级与轴重合（同一条 grain），第三级才是新列。 */
describe('reduceComponent · 下钻路径', () => {
  const path = async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const base = reduceComponent(h, cols, 'c_1')      // [区域, 订单日期月, 金额合计, 记录数, …]
    return { h, cols, base, region: base[0][0] as string, month: base[0][1] as string }
  }
  /** 一条路径：`drillPath(1, step('区域', region))`。**写层名**——收窄靠名字查头部的
   *  `drillGrain`，不靠本卡片阶梯的下标，所以路径是按源共享的、没有阶梯的卡片也收得动。 */
  const step = (dimension: string, value: DrillValue) => ({ dimension, value })
  const drillPath = (depth: number, ...steps: DrillStep[]) => ({ depth, steps })

  it('深度 0 与不下钻逐字相同（路径空着时口径一个字都不许变）', async () => {
    const { h, cols, base } = await path()
    expect(reduceComponent(h, cols, 'c_1', undefined, drillPath(0))).toEqual(base)
  })

  it('锁一级之后轴上换成阶梯的下一截：两维的表仍是两维，但换成了 [月, 日]', async () => {
    const { h, cols, base, region } = await path()
    const d1 = reduceComponent(h, cols, 'c_1', undefined, drillPath(1, step('区域', region)))
    expect(d1.length).toBeGreaterThan(0)
    // 头一维从「区域」换成了「月」：锁住的那个区域下的各个月份，与原表里该区域的行逐一对得上
    expect([...new Set(d1.map((r) => r[0]))].sort()).toEqual(
      base.filter((r) => r[0] === region).map((r) => r[1]).sort())
    // 原表里没有的月份不许冒出来（阶梯第三级是真列，不是把第二级复制一遍）
    const all = new Set(base.map((r) => r[1]))
    for (const r of d1) expect(all.has(r[0])).toBe(true)
  })

  it('锁一级之后可加的度量对得上：钻出来各行之和 = 原表那一行的值', async () => {
    const { h, cols, base, region } = await path()
    const d1 = reduceComponent(h, cols, 'c_1', undefined, drillPath(1, step('区域', region)))
    // 深度 0 与深度 1 都是两维，所以度量列的下标一样（这是这两份输出能直接相加的前提）
    const byMonth = new Map<string, number>()
    for (const r of d1) byMonth.set(r[0] as string, (byMonth.get(r[0] as string) ?? 0) + (r[2] as number))
    for (const r of base.filter((x) => x[0] === region)) {
      expect(byMonth.get(r[1] as string)).toBeCloseTo(r[2] as number, 6)
    }
  })

  it('路径上那个取值不在这一级里 → 一行不剩（不是「回落到全部」）', async () => {
    const { h, cols } = await path()
    expect(reduceComponent(h, cols, 'c_1', undefined, drillPath(1, step('区域', '这个区域不存在')))).toEqual([])
  })

  it('路径与报表筛选器求交：锁住 A 又筛成 B → 一行不剩', async () => {
    const { h, cols, base, region } = await path()
    const other = (base.find((r) => r[0] !== region)?.[0] ?? '') as string
    expect(other).not.toBe(region)
    expect(reduceComponent(h, cols, 'c_1', { f_1: other }, drillPath(1, step('区域', region)))).toEqual([])
    // 反过来筛成同一个区域时还在（否则上面那条断言可能只是「求交写成了清空」）
    expect(reduceComponent(h, cols, 'c_1', { f_1: region }, drillPath(1, step('区域', region))).length)
      .toBeGreaterThan(0)
  })

  it('`take` = 只要有效维度的头几个：缺省是全部，写 2 与不写等义', async () => {
    const { h, cols, region } = await path()
    const d = drillPath(1, step('区域', region))
    expect(reduceComponent(h, cols, 'c_1', undefined, { ...d, take: 2 }))
      .toEqual(reduceComponent(h, cols, 'c_1', undefined, d))
  })

  it('`take: 0` = 只要一行合计，且那个合计**是这条路下的**合计（不是整表）', async () => {
    const { h, cols, base, region } = await path()
    const d = drillPath(1, step('区域', region))
    const d1 = reduceComponent(h, cols, 'c_1', undefined, d)
    const tot = cubeTotalsFor(reduceComponent, h, cols, 'c_1', undefined, d)
    const one = reduceComponent(h, cols, 'c_1', undefined, { ...d, take: 0 })
    expect(one).toHaveLength(1)
    expect(tot).toEqual(one[0])
    // 金额可加：这条路下的合计 = 钻出来各行之和，且严格小于整表合计（不清路径的话两者会相等）
    expect(tot?.[0]).toBeCloseTo(d1.reduce((s, r) => s + (r[2] as number), 0), 6)
    const whole = cubeTotalsFor(reduceComponent, h, cols, 'c_1')
    expect(tot?.[0] as number).toBeLessThan(whole?.[0] as number)
    // 记录数同样对得上（它走的是另一族原语）
    expect(tot?.[1]).toBe(d1.reduce((s, r) => s + (r[3] as number), 0))
    // 这条路径确实是原表的一个区域（`base` 里那一行的值就是它的答案）
    expect(tot?.[0]).toBeCloseTo(base.find((r) => r[0] === region)?.[2] as number, 6)
  })

  it('`take: 1` = 按头一个有效维度分组的小计，组键是**钻过之后**的那个维度', async () => {
    const { h, cols, region } = await path()
    const subs = cubeSubtotalsFor(reduceComponent, h, cols, 'c_1', undefined,
                                  drillPath(1, step('区域', region))) ?? []
    const d1 = reduceComponent(h, cols, 'c_1', undefined, drillPath(1, step('区域', region)))
    const months = [...new Set(d1.map((r) => r[0]))].sort()
    expect(subs.map((s) => s.key).sort()).toEqual(months)
    for (const s of subs) {
      const mine = d1.filter((r) => r[0] === s.key)
      expect(s.values[0]).toBeCloseTo(mine.reduce((acc, r) => acc + (r[2] as number), 0), 6)
    }
  })

  it('钻到只剩一维时小计自己消失（每一点就是一组，小计是重影）——判据按**有效维度**数', async () => {
    const { h, cols, base, region, month } = await path()
    expect(base.length).toBeGreaterThan(0)
    // 深度 2：阶梯的最后一级，轴上只剩 [订单日期日] 一维
    const d2 = reduceComponent(h, cols, 'c_1', undefined, drillPath(2, step('区域', region), step('订单日期月', month)))
    expect(d2.length).toBeGreaterThan(0)
    expect(cubeSubtotalsFor(reduceComponent, h, cols, 'c_1', undefined,
                            drillPath(2, step('区域', region), step('订单日期月', month)))).toBeUndefined()
    // 深度 1 还剩两维，小计照给（否则上面那条断言可能只是「有 drill 就不给小计」）
    expect(cubeSubtotalsFor(reduceComponent, h, cols, 'c_1', undefined,
                            drillPath(1, step('区域', region)))).toBeDefined()
    // 深度 2 的明细之和 = 深度 1 里那个月的那一行（路径逐级收窄，不是另算一遍）
    const d1 = reduceComponent(h, cols, 'c_1', undefined, drillPath(1, step('区域', region)))
    const that = d1.find((r) => r[0] === month)
    expect(d2.reduce((s, r) => s + (r[1] as number), 0)).toBeCloseTo(that?.[2] as number, 6)
  })
})

describe('cubePivotTotalsFor · 透视表的列合计（§22.2）', () => {
  /** fixture 的 c_1 轴是 `[区域, 订单日期月]`（见上面下钻那段），度量是「金额合计 + 记录数」。
   *  **轴那一对由调用方切**（`cubeDimNames` × `cubeDimGrain`）——这正是产物里那一处调用的写法，
   *  照抄过来，顺带把「切法只有一处」这条纪律也测进去。 */
  const path = async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const view = h.components.c_1
    const axes = { dimNames: cubeDimNames(view, undefined), dims: cubeDimGrain(view, undefined) }
    return { h, cols, view, axes, base: reduceComponent(h, cols, 'c_1') }
  }

  it('把一个维度从分组里摘掉再归并：列是**行轴那几维 + 度量**，行按剩下那几维分', async () => {
    const { h, cols, axes, base, view } = await path()
    const out = cubePivotTotalsFor(reduceComponent, h, cols, 'c_1', axes, '区域')
    expect(out?.ok).toBe(true)
    // 列清单：摘掉「区域」之后只剩「订单日期月」，度量照单全收（fixture 上七个，别按名字写死）
    expect(out?.columns?.map((c) => [c.name, c.role])).toEqual([
      ['订单日期月', 'dimension'],
      ...view.measures.map((m) => [m, 'measure']),
    ])
    // 每个月的金额 = 原表里那个月**所有区域**之和（这一个月里各区域的格子加起来就是它）
    const want = new Map<string, number>()
    for (const r of base) want.set(r[1] as string, (want.get(r[1] as string) ?? 0) + (r[2] as number))
    expect(out?.rows?.map((r) => r[0]).sort()).toEqual([...want.keys()].sort())
    for (const r of out?.rows ?? []) expect(r[1] as number).toBeCloseTo(want.get(r[0] as string) as number, 6)
    // 结果里**不许再有**「区域」这一列：留着它这份归并就不是「去掉一维」了（面板那边会拿它
    // 当行轴去对，对不上的每一行都填不上）
    expect(out?.columns?.some((c) => c.name === '区域')).toBe(false)
  })

  it('摘哪一维由入参点名——换个轴就是另一份结果（不是恒去掉第一个）', async () => {
    const { h, cols, axes, base, view } = await path()
    const byMonth = cubePivotTotalsFor(reduceComponent, h, cols, 'c_1', axes, '订单日期月')
    expect(byMonth?.columns?.map((c) => c.name)).toEqual(['区域', ...view.measures])
    const want = new Map<string, number>()
    for (const r of base) want.set(r[0] as string, (want.get(r[0] as string) ?? 0) + (r[2] as number))
    for (const r of byMonth?.rows ?? []) expect(r[1] as number).toBeCloseTo(want.get(r[0] as string) as number, 6)
  })

  it('**重算而不是把各列加起来**：不可加的指标（占比）也照样对', async () => {
    // 占比那一列按定义「各区域之和 = 1」——如果这函数是把透视表里各列相加得到的，那一行合计
    // 会正好是 1；重算出来的则是「那个月的金额 ÷ 全部金额」。两个数在这份数据上分得开。
    const { h, cols, base } = await path()
    const sum = h.components.c_1.trees[0]
    const view = { ...h.components.c_1, measures: ['占比'], trees: [{ pct: [sum] }], sort: [] }
    const hh: CubeHeader = { ...h, components: { ...h.components, c_1: view } }
    const axes = { dimNames: cubeDimNames(view, undefined), dims: cubeDimGrain(view, undefined) }
    const out = cubePivotTotalsFor(reduceComponent, hh, cols, 'c_1', axes, '区域')
    const total = base.reduce((s, r) => s + (r[2] as number), 0)
    const want = new Map<string, number>()
    for (const r of base) want.set(r[1] as string, (want.get(r[1] as string) ?? 0) + (r[2] as number))
    expect(out?.rows?.length).toBeGreaterThan(0)
    for (const r of out?.rows ?? []) {
      expect(r[1] as number).toBeCloseTo((want.get(r[0] as string) as number) / total, 12)
    }
    // 逐列相加那一版会全部落在 1 附近，重算那一版不会（两份结果在这份数据上真的分得开）
    expect((out?.rows ?? []).some((r) => Math.abs((r[1] as number) - 1) > 1e-6)).toBe(true)
  })

  it('筛选与下钻**照旧收窄**（摘维度与缩范围是两件事）', async () => {
    const { h, cols, axes, base, view } = await path()
    const months = h.grain[h.filterGrain.f_2].dict as string[]
    const sel = { f_2: [months[0]] }
    const narrowed = cubePivotTotalsFor(reduceComponent, h, cols, 'c_1', axes, '区域', sel)
    // 筛掉别的月份之后：行轴那一维只剩筛剩的那个月（**一维一行**——这不是「筛完恰好一行」，
    // 是「摘掉区域之后行轴就只有月份」）
    expect(narrowed?.rows?.map((r) => r[0])).toEqual([months[0]])

    // 下钻同样收窄，**但列轴要挑下一截里还在的那一维**：锁掉「区域」之后轴上只剩阶梯的后两级
    // （`drill.names.slice(depth)`），`区域` 已经不在轴上了——这时列合计无从谈起，见下面那条。
    const region = base[0][0] as string
    const mine = base.find((r) => r[0] === region)
    const d = { depth: 1, steps: [{ dimension: '区域', value: region }] }
    // **轴要先按 drill 切好再传**（`cubeDimNames` × `cubeDimGrain`）——这与产物里那个调用点是
    // 同一行写法。「切一下轴上剩哪几维」是那两个函数的事，这个函数只负责再摘掉列轴那一维。
    const dAxes = { dimNames: cubeDimNames(view, d), dims: cubeDimGrain(view, d) }
    const drilled = cubePivotTotalsFor(reduceComponent, h, cols, 'c_1', dAxes, '订单日期月', undefined, d)
    expect(drilled?.columns?.map((c) => c.name)).toEqual(['订单日期日', ...view.measures])
    expect(drilled?.rows?.length).toBeGreaterThan(0)
    // 钻出来的每一天相加 = 原表里（那个区域 × 那个月）那一行（金额可加，这条是「路径真的收窄了」
    // 而不是「另算了一遍全表」）
    expect((drilled?.rows ?? []).reduce((acc, r) => acc + (r[1] as number), 0))
      .toBeCloseTo(mine?.[2] as number, 6)

    // **列轴那一维被钻掉了**：返回 undefined，调用方据此不画那一组（折的时候本来也折不动——
    // 折完的结果里没有这一列，`pivotValues` 会在同一个地方提前返回）
    expect(cubePivotTotalsFor(reduceComponent, h, cols, 'c_1', dAxes, '区域', undefined, d)).toBeUndefined()
  })

  it('指不到、或摘完一维不剩时回 `undefined`（调用方据此不画那一组）', async () => {
    const { h, cols, axes } = await path()
    expect(cubePivotTotalsFor(reduceComponent, h, cols, 'c_1', axes, '没有这一维')).toBeUndefined()
    // 轴上只有一维时「摘掉它」等于清空维度——那是平面表那条合计的形状，不是列合计
    expect(cubePivotTotalsFor(reduceComponent, h, cols, 'c_1',
                              { dimNames: ['区域'], dims: [axes.dims[0]] }, '区域')).toBeUndefined()
    // 组件 id 不在（card 被删了、cube 没跟上）：同样什么都不给
    expect(cubePivotTotalsFor(reduceComponent, h, cols, 'c_none', axes, '区域')).toBeUndefined()
  })

  it('**不动传进来的那份 header**（它是一整份报表的共享物，改它就是改别人的视图）', async () => {
    const { h, cols, axes } = await path()
    const before = JSON.stringify(h)
    cubePivotTotalsFor(reduceComponent, h, cols, 'c_1', axes, '区域')
    expect(JSON.stringify(h)).toBe(before)
    // 摘完再归并一份，结果与第一次逐字相同（没有把上一次的改写留在哪儿）
    const a = cubePivotTotalsFor(reduceComponent, h, cols, 'c_1', axes, '区域')
    const b = cubePivotTotalsFor(reduceComponent, h, cols, 'c_1', axes, '区域')
    expect(b).toEqual(a)
  })
})

describe('reduceComponent · 归并之后的两个算子（A3：指标筛选 / 前 N）', () => {
  /** `c_1` 换一份视图、挂上这两个算子。**挂在视图上而不是入参里**——sidecar 就是这么给的
   *  （`_grain_pass` 第 4b 步把 `query.topN` / `query.having` 照抄进 `views[cid]`），画布、
   *  产物、导出五面共用同一份视图。测的就是「照抄进视图」这条路真的走通了。 */
  const withOps = (h: CubeHeader, patch: Partial<CubeView>): CubeHeader => ({
    ...h,
    components: { ...h.components, c_1: { ...h.components.c_1, ...patch } },
  })
  /** 手搓一份**只有一组维度、三个取值、没有 sort** 的表：这样输出次序完全由取前 N 的比较器
   *  决定（fixture 的视图自带 sort，会把选中的几行重排一遍，次序就说明不了问题）。 */
  function tieCube(dict: string[], values: (number | null)[]) {
    const header: CubeHeader = {
      v: 1, sheet: 's', rowCount: dict.length,
      grain: [{ name: '区域', type: 'string', dict }],
      prims: [{ id: 'p0', kind: 'sum', sql: null, grain: null }],
      filterGrain: {},
      components: {
        c_1: {
          dims: [0], dimNames: ['区域'], measures: ['销售额'],
          trees: [{ prim: 'p0' }], static: {}, sort: [], limit: 100,
        },
      },
    }
    return decodeCube(encode(header, [dict.map((_, i) => i)], { p0: values }))
  }
  const regions = (rows: unknown[][]): unknown[] => rows.map((r) => r[0])

  it('前 N 跟着筛选器变——**这一条正是「SQL 里做会错」的判据**', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const view = withOps(h, { topN: { measure: '销售金额合计', n: 1 } })
    // 全景：全表第一是华北 600
    expect(reduceComponent(view, cols, 'c_1').map((r) => r[0])).toEqual(['华北'])
    // 拨到华东：全表第一**不在这份可见行里**。SQL 里取前 N（`ORDER BY … LIMIT 1` 打在全量上）
    // 的话，这一拨之后表是空的——而那看起来像「这个地区没数据」，不像「算子做错了地方」。
    const rows = reduceComponent(view, cols, 'c_1', { f_1: '华东' })
    expect(rows).toHaveLength(1)
    expect(rows[0][0]).toBe('华东')
    expect(rows[0][2]).toBe(300)
  })

  it('**先筛后取**：`having` 在 `topN` 之前（反过来会一行不剩）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    // ≤500 里取前 1：全表第一（华北 600）被筛掉，于是第一是华南 500。
    // 次序反过来（先取前 1 = 华北 600，再筛 ≤500）会得到**空表**——那正是用户看不出错的那种结果。
    const rows = reduceComponent(withOps(h, {
      topN: { measure: '销售金额合计', n: 1 },
      having: [{ measure: '销售金额合计', op: '<=', value: 500 }],
    }), cols, 'c_1')
    expect(rows.map((r) => [r[0], r[2]])).toEqual([['华南', 500]])
    // 只要没配 `topN`，`having` 自己就是一次普通的筛选（上面那条不是靠 topN 兜出来的）
    const only = reduceComponent(withOps(h, {
      having: [{ measure: '销售金额合计', op: '<=', value: 500 }],
    }), cols, 'c_1')
    expect(only.map((r) => r[2])).toEqual([500, 400, 300, 300])
    // 多条是**与**；`!=` 也照 `filters` 那套算子走
    const and = reduceComponent(withOps(h, {
      having: [{ measure: '销售金额合计', op: '>=', value: 400 },
               { measure: '销售金额合计', op: '!=', value: 600 }],
    }), cols, 'c_1')
    expect(and.map((r) => r[2])).toEqual([500, 400])
  })

  it('同分时按 grain 的字典序定先后——**不靠宿主的稳定排序**（换台机器打开产物就换次序）', () => {
    // 输入次序（cube 的行序）是 华南、华东、华北：字典序却是 华东 < 华北 < 华南，两者**不一致**，
    // 所以这条用例能分开「按字典序兜底」与「碰巧排对了」。两组同为 5 分，取前 2 是分界。
    const { header: h, cols } = tieCube(['华南', '华东', '华北'], [5, 9, 5])
    expect(regions(reduceComponent(withOps(h, { topN: { measure: '销售额', n: 2 } }), cols, 'c_1')))
      .toEqual(['华东', '华北'])
    // 升序：方向变的是**主序**，同分那两组仍按字典序（`华北` 在 `华南` 前）——不跟着翻过来
    expect(regions(reduceComponent(withOps(h, { topN: { measure: '销售额', n: 2, order: 'asc' } }),
                                   cols, 'c_1')))
      .toEqual(['华北', '华南'])
  })

  it('算不出数的那些组**永远排在最后**（升序降序都不当它是「最小的那个」）', () => {
    const { header: h, cols } = tieCube(['华南', '华东', '华北', '西南'], [5, 9, 5, null])
    // 升序取前 3：`西南`（没有数）不因为「空 = 最小」而挤进来
    expect(regions(reduceComponent(withOps(h, { topN: { measure: '销售额', n: 3, order: 'asc' } }),
                                   cols, 'c_1')))
      .toEqual(['华北', '华南', '华东'])
    // 降序取前 3 同理——它靠 `==` 那六个算子时也不满足任何一条（`typeof v !== 'number'`）
    const having = withOps(h, { having: [{ measure: '销售额', op: '>=', value: 0 }] })
    expect(regions(reduceComponent(having, cols, 'c_1'))).toEqual(['华南', '华东', '华北'])
  })

  it('算子上的度量名对不上时**整张表原样出**（少一个算子，不是把表清空）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    // 落盘前 `report_schema` 已经判过「必须是本卡的度量之一」（`UNKNOWN_MEASURE`），所以这里是
    // 库存定义 / 手改文件的兜底：名字对不上就当这个算子不存在，**不能**把整张卡筛成空的。
    const base = reduceComponent(h, cols, 'c_1').length
    expect(reduceComponent(withOps(h, { topN: { measure: '没有这个度量', n: 1 } }), cols, 'c_1'))
      .toHaveLength(base)
    expect(reduceComponent(withOps(h, { having: [{ measure: '没有这个度量', op: '>', value: 0 }] }),
                           cols, 'c_1'))
      .toHaveLength(base)
  })
})

describe('reduceComponent · 算式的两个新算子（A4：加法与乘法）', () => {
  /** 两行、两个 sum 原语：华东「600 金额 / 6 单」、华南「900 / 9」。数与 sidecar 那份 fixture
   *  同源，好跟 `test_report_cube.test_add_merges_and_mul_recomputes` 的手算对照着读。
   *
   *  `c_1` 不带维度（归并成**一整行**），`c_2` 按区域分组——「合计」与「分组之和」的对照就靠这一对，
   *  而这正是 A4 那条验收的判据：**可加的那个两边必须相等，不可加的那个必须不等**。 */
  const calcCube = (p0: (number | null)[], p1: (number | null)[], dict: string[]) => {
    const trees = [{ add: [{ prim: 'p0' }, { prim: 'p1' }] },
                   { mul: [{ prim: 'p0' }, { prim: 'p1' }] }]
    const header: CubeHeader = {
      v: 1, sheet: 's', rowCount: dict.length,
      grain: [{ name: '区域', type: 'string', dict }],
      prims: [{ id: 'p0', kind: 'sum', sql: null, grain: null },
              { id: 'p1', kind: 'sum', sql: null, grain: null }],
      filterGrain: {},
      components: {
        c_1: { dims: [], dimNames: [], measures: ['加', '乘'], trees, static: {}, sort: [], limit: 100 },
        c_2: { dims: [0], dimNames: ['区域'], measures: ['加', '乘'], trees, static: {}, sort: [], limit: 100 },
      },
    }
    return decodeCube(encode(header, [dict.map((_, i) => i)], { p0, p1 }))
  }

  it('`add` 可加：合计 == 各分组之和；`mul` 不可加：合计是「两边各自归并之后再相乘」', async () => {
    const { header: h, cols } = calcCube([600, 900], [6, 9], ['华东', '华南'])
    // 分组版：华东 600+6=606、华南 900+9=909；乘 600×6=3600、900×9=8100
    expect(reduceComponent(h, cols, 'c_2')).toEqual([['华东', 606, 3600], ['华南', 909, 8100]])
    // 合计版：1500+15=1515；乘 1500×15=22500
    expect(reduceComponent(h, cols, 'c_1')).toEqual([[1515, 22500]])
    // ① 可加：1515 == 606 + 909
    // ② 不可加：22500 ≠ 3600 + 8100（= 11700）。**这一条就是「`mul` 必须做成归并节点」的判据**——
    //    把子项加起来当父项是个安静得多的实现，两边都有数、图上都画得出来。
    // 这两个数也是 `collect` 递归进两个操作数的证据：少收一个原语，那一格会是 null 而不是这个数。
  })

  it('缺一边就是 null（两边都是，`add` 不例外——`空 + 有 = 空`，不兜 0）', () => {
    const { header: h, cols } = calcCube([600, 900], [6, null], ['华东', '华南'])
    // 华南的 p1 没有值 → 加与乘都算不出来（0 兜底会把「这行没数据」画成一个数）
    expect(reduceComponent(h, cols, 'c_2')).toEqual([['华东', 606, 3600], ['华南', null, null]])
    // 阳性对照：同一份表里另一边（华东）是数——不然「恒为 null」也「通过」
    expect(reduceComponent(h, cols, 'c_1')).toEqual([[1500 + 6, 1500 * 6]])
  })
})

describe('联动收窄（T10）：一条 pin 从别的卡压过来', () => {
  const pin = (gi: number, value: unknown, from = 'c_9', name?: string): CubePin =>
    ({ gi, values: [value], from, ...(name === undefined ? {} : { name }) })
  /** 换一份表头、挂上这几条。**不动 fixture 那一份**：它是模块级常量，改坏了别的用例（以及
   *  「没有 pins 的头部逐字等于今天」那一类判据）会跟着错，而错的地方离现场很远。 */
  const withPins = (h: CubeHeader, pins: CubePin[]): CubeHeader => ({ ...h, pins })
  const open = async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    return { h, cols, c1: reduceComponent(h, cols, 'c_1'), c2: reduceComponent(h, cols, 'c_2'),
             c3: reduceComponent(h, cols, 'c_3') }
  }

  it('没有 `pins` 这个键（或空数组）时逐字等于今天——存量 cube 一个字节都不变', async () => {
    const { h, cols, c1 } = await open()
    expect(JSON.stringify(h)).not.toContain('pins')
    expect(reduceComponent(withPins(h, []), cols, 'c_1')).toEqual(c1)
  })

  it('别的卡压的那一条：行跟着收窄，且逐行等于「筛出这一片」那一段', async () => {
    const { h, cols, c1 } = await open()
    const east = c1[0][0] as string
    const narrowed = reduceComponent(withPins(h, [pin(0, east)]), cols, 'c_1')
    expect(narrowed.length).toBeGreaterThan(0)
    expect(narrowed.every((r) => r[0] === east)).toBe(true)
    // 不是另算一遍：就是把别的行挡掉
    expect(narrowed).toEqual(c1.filter((r) => r[0] === east))
  })

  it('一条 pin 可以压着**好几个取值**（C3）：行留的是这几个取值的并集，不是只认头一个', async () => {
    const { h, cols, c1 } = await open()
    const regions = [...new Set(c1.map((r) => r[0] as string))]
    expect(regions.length).toBeGreaterThan(1)
    const [a, b] = regions
    const rows = reduceComponent(withPins(h, [{ gi: 0, values: [a, b], from: 'c_9' }]), cols, 'c_1')
    expect(rows).toEqual(c1.filter((r) => r[0] === a || r[0] === b))
    // 阳性对照：并集**真比只有一个时多**（写成「只认头一个」也满足上面那条的 `a` 那一半）
    expect(rows.length).toBeGreaterThan(c1.filter((r) => r[0] === a).length)
  })

  it('一条 pin 里混进一个不存在的取值：**另外几个照吃**（不是整条作废、也不是那一列整个清空）', async () => {
    const { h, cols, c1 } = await open()
    const a = c1[0][0] as string
    const rows = reduceComponent(
      withPins(h, [{ gi: 0, values: [a, '这个区域不存在'], from: 'c_9' }]), cols, 'c_1')
    expect(rows).toEqual(c1.filter((r) => r[0] === a))
  })

  it('另一张卡（只有一维、另带静态过滤）也吃同一条——「点这张表去筛那张图」要的正是它', async () => {
    const { h, cols, c1, c2 } = await open()
    // `c_2` 自己那条静态过滤（销售金额那一列的几个下标）会把某些区域整个挡掉，所以取它**自己
    // 存在的那一个**区域当被点的取值：换成 `c_1` 的头一行，这一条会以「一张空表」红掉，
    // 而那与收窄没关系（静态过滤本来就不许那些行进来）。
    const region = c2[0][0] as string
    const hh = withPins(h, [pin(0, region)])
    const other = reduceComponent(hh, cols, 'c_2')
    expect(other.length).toBeGreaterThan(0)
    expect(other.every((r) => r[0] === region)).toBe(true)
    // 同一份表头上，那张多一维的表也只剩这一片
    expect(reduceComponent(hh, cols, 'c_1').every((r) => r[0] === region)).toBe(true)
    expect(c1.length).toBeGreaterThan(reduceComponent(hh, cols, 'c_1').length)
  })

  it('**发起卡片自己跳过**那一条（`cid`），别的卡照吃——另一张卡压的同一条它照吃', async () => {
    const { h, cols, c1 } = await open()
    const east = c1[0][0] as string
    const mine = withPins(h, [pin(0, east, 'c_1')])
    expect(reduceComponent(mine, cols, 'c_1')).toEqual(c1)
    expect(reduceComponent(mine, cols, 'c_2').every((r) => r[0] === east)).toBe(true)
    // 反过来：同一条改由别人压 → 自己就吃了（证明上面那条不是「pin 压根没生效」）
    const hers = withPins(h, [pin(0, east, 'c_2')])
    expect(reduceComponent(hers, cols, 'c_1').every((r) => r[0] === east)).toBe(true)
    expect(reduceComponent(hers, cols, 'c_2')).toEqual(
      reduceComponent(h, cols, 'c_2'),
    )
  })

  it('取值不在那一列的字典里 → 一行不剩（不是「回落到全部」）；那一列不在表头上 → 整条跳过', async () => {
    const { h, cols, c1 } = await open()
    expect(reduceComponent(withPins(h, [pin(0, '这个区域不存在')]), cols, 'c_1')).toEqual([])
    // **那一列不在表头上**（表被换过、cube 没跟上）是另一回事：跳过而不是清空——清空会让一份
    // 本来有数的报表整个空掉，而屏幕上只是「少了点数据」
    expect(reduceComponent(withPins(h, [pin(99, '华东')]), cols, 'c_1')).toEqual(c1)
  })

  it('锁的是**行轴那一列**（下标）：位图只长在它上面，1 的位数正好是字典里那一个下标', async () => {
    const { h, cols } = await open()
    const month = h.grain[1].dict[0]
    // `cid` 给的是**另一张卡**：发起卡片自己会跳过自己那一条（下一条用例管那件事）
    const mask = allowMask(withPins(h, [pin(1, month)]), h.components.c_1,
                           undefined, undefined, undefined, undefined, 'c_2')
    expect(Object.keys(mask)).toEqual(['1'])
    expect([...mask[1]].reduce((s, v) => s + v, 0)).toBe(1)
    expect(mask[1][0]).toBe(1)
    // 发起卡片自己那一趟：这一列上一条约束都没有（键都不出现）
    expect(Object.keys(allowMask(withPins(h, [pin(1, month)]), h.components.c_1,
                                 undefined, undefined, undefined, undefined, 'c_9'))).toEqual([])
    // 同一列上两条不同的值 → 求交为空（不是后者覆盖前者）
    const both = withPins(h, [pin(0, '华东', 'c_8'), pin(0, '华北', 'c_9')])
    expect(reduceComponent(both, cols, 'c_1')).toEqual([])
  })

  it('合计与小计也吃这一条（挂表头就是为了这个：不必逐处传参）', async () => {
    const { h, cols, c1 } = await open()
    const east = c1[0][0] as string
    const hh = withPins(h, [pin(0, east)])
    const mine = c1.filter((r) => r[0] === east)
    // 合计那一行只有度量（维度被清空了），所以 0 号是金额、1 号是记录数
    const tot = cubeTotalsFor(reduceComponent, hh, cols, 'c_1')
    expect(tot?.[0]).toBeCloseTo(mine.reduce((s, r) => s + (r[2] as number), 0), 6)
    expect(tot?.[0] as number).toBeLessThan(cubeTotalsFor(reduceComponent, h, cols, 'c_1')?.[0] as number)
    // 小计按**收窄之后**剩下的那一维分组：`c_1` 的头一维就是区域，所以只剩这一个组
    const subs = cubeSubtotalsFor(reduceComponent, hh, cols, 'c_1') ?? []
    expect(subs.map((s) => s.key)).toEqual([east])
    // 那一组的度量就是这一片的合计（小计与合计走的是同一段归并，只是 `take` 不同）
    expect(subs[0].values[0]).toBeCloseTo(tot?.[0] as number, 6)
  })

  it('没有维度的 KPI 也跟着收窄（它靠表头那一条，不靠自己的阶梯）', async () => {
    const { h, cols, c1, c3 } = await open()
    const east = c1[0][0] as string
    // KPI 与 `c_1` 共用同一份源、也没有静态过滤，所以「这一片」的答案就是 `c_1` 那些行之和
    const slice = c1.filter((r) => r[0] === east).reduce((s, r) => s + (r[2] as number), 0)
    const one = reduceComponent(withPins(h, [pin(0, east)]), cols, 'c_3')[0][0] as number
    expect(one).toBeCloseTo(slice, 6)
    expect(one).toBeLessThan(c3[0][0] as number)
  })
})

describe('跳转参数（D2）：一条 param 只压在目标页的那几张卡上', () => {
  /** 一条跳转参数。`ids` **故意留成可缺省**——缺省 = 一条都不加（下有一条用例专门钉它）。 */
  const par = (gi: number, value: unknown, ids?: string[], name?: string): CubeParam =>
    ({ gi, values: [value], ...(ids === undefined ? {} : { ids }), ...(name === undefined ? {} : { name }) })
  /** 换一份表头、挂上这一条。**不动 fixture 那一份**：它是模块级常量，改坏了别的用例（以及
   *  「没有 `param` 的头部逐字等于今天」那一类判据）会跟着错，而错的地方离现场很远。 */
  const withParam = (h: CubeHeader, param?: CubeParam): CubeHeader =>
    param === undefined ? h : { ...h, param }
  const open = async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    return { h, cols, c1: reduceComponent(h, cols, 'c_1') }
  }

  it('没有 `param` 这个键时逐字等于今天——存量 cube 一个字节都不变', async () => {
    const { h, cols, c1 } = await open()
    // sidecar 从不写这个键（与 `pins` 同一种东西），所以「挂表头」是产物 runtime 单方面的事
    expect(JSON.stringify(h)).not.toContain('"param"')
    expect(h.param).toBeUndefined()
    expect(reduceComponent(withParam(h, undefined), cols, 'c_1')).toEqual(c1)
  })

  it('目标页那张卡吃这一条：行跟着收窄，且逐行等于「筛出这一片」那一段', async () => {
    const { h, cols, c1 } = await open()
    const east = c1[0][0] as string
    const narrowed = reduceComponent(withParam(h, par(0, east, ['c_1'])), cols, 'c_1')
    expect(narrowed.length).toBeGreaterThan(0)
    expect(narrowed.every((r) => r[0] === east)).toBe(true)
    // 不是另算一遍：就是把别的行挡掉（与联动那条 pin 逐字同一个判据）
    expect(narrowed).toEqual(c1.filter((r) => r[0] === east))
  })

  it('**只认目标页的卡**（红线 1）：`ids` 里没有的那张卡逐字不变，哪怕与它同一份源', async () => {
    const { h, cols } = await open()
    const c2 = reduceComponent(h, cols, 'c_2')
    // `c_2` 自己那条静态过滤会把某些区域整个挡掉，所以取它**自己存在的那一个**区域当被点的
    // 取值（换成 `c_1` 的头一行，这条会以「一张空表」红掉，而那与收窄没关系）。
    const region = c2[0][0] as string
    const only = withParam(h, par(0, region, ['c_1']))
    expect(reduceComponent(only, cols, 'c_2')).toEqual(c2)
    expect(reduceComponent(only, cols, 'c_1').every((r) => r[0] === region)).toBe(true)
    // 阳性对照：把 `c_2` 也写进 `ids`，它当场就收窄了（证明上面那条不是「参数压根没生效」）
    const both = withParam(h, par(0, region, ['c_1', 'c_2']))
    const c2n = reduceComponent(both, cols, 'c_2')
    expect(c2n).toEqual(c2.filter((r) => r[0] === region))
    expect(c2n.length).toBeGreaterThan(0)
  })

  it('`ids` 或 `cid` 缺一个就**一条都不加**——不是「这份源上每一张卡」', async () => {
    const { h, cols, c1 } = await open()
    const east = c1[0][0] as string
    // `ids` 缺省：表头上挂着一条参数，但没人说得出「哪几张卡在目标页上」
    expect(reduceComponent(withParam(h, par(0, east)), cols, 'c_1')).toEqual(c1)
    // `ids` 空数组同理：没人吃 ≠ 谁都吃（`cubeTotalsFor` 前几行那句「不存在的视图给
    // `undefined`」是另一种抑制，这里是「空集合」）
    expect(reduceComponent(withParam(h, par(0, east, [])), cols, 'c_1')).toEqual(c1)
    // `cid` 缺省：这一趟没人报得出自己是谁 —— 只有 `allowMask` 直调那条路会走到
    const mask = allowMask(withParam(h, par(0, east, ['c_1'])), h.components.c_1, undefined, undefined)
    expect(Object.keys(mask)).toEqual([])
    // 阳性对照：同一个表头、补上 `cid`，那一列当场就长出来了
    expect(Object.keys(allowMask(withParam(h, par(0, east, ['c_1'])), h.components.c_1,
                                 undefined, undefined, undefined, undefined, 'c_1'))).toEqual(['0'])
  })

  it('取值不在那一列的字典里 → 一行不剩；那一列不在表头上 → 整条跳过', async () => {
    const { h, cols, c1 } = await open()
    // 与面包屑 / 联动同一条：宁可目标页空掉（看得见），也不要当没跳过
    expect(reduceComponent(withParam(h, par(0, '这个区域不存在', ['c_1'])), cols, 'c_1')).toEqual([])
    // 列号是**运行期从字段名现算**的，算不出来就不挂；万一挂了个越界的是另一回事：跳过而不是
    // 清空——清空会让一份本来有数的报表整个空掉，而屏幕上只是「少了点数据」
    expect(reduceComponent(withParam(h, par(99, '华东', ['c_1'])), cols, 'c_1')).toEqual(c1)
  })

  it('**合计与明细同口径**：合计行 = 可见行之和', async () => {
    const { h, cols } = await open()
    const east = reduceComponent(h, cols, 'c_1')[0][0] as string
    const hh = withParam(h, par(0, east, ['c_1']))
    const rows = reduceComponent(hh, cols, 'c_1')
    // 合计那一行只有度量（维度被清空了），所以 0 号是金额。**这条等式就是「参数漏传一路」的
    // 唯一判据**——漏传时明细小了、合计还是整表的，而它长得像「数据本来就这样」。
    const tot = cubeTotalsFor(reduceComponent, hh, cols, 'c_1')
    expect(tot?.[0]).toBeCloseTo(rows.reduce((s, r) => s + (r[2] as number), 0), 6)
    // 阳性对照：不挂参数时合计**更大**——否则上面那条在一份「参数压根没生效」的实现上也成立
    expect(tot?.[0] as number).toBeLessThan(cubeTotalsFor(reduceComponent, h, cols, 'c_1')?.[0] as number)
    // 小计按**收窄之后**剩下的那一维分组：只剩这一个组，组值就是那个合计
    const subs = cubeSubtotalsFor(reduceComponent, hh, cols, 'c_1') ?? []
    expect(subs.map((s) => s.key)).toEqual([east])
    expect(subs[0].values[0]).toBeCloseTo(tot?.[0] as number, 6)
  })

  it('迷你趋势也吃这一条：那张 KPI 上的数与它那条小折线同一个口径', async () => {
    const { h, cols } = await open()
    const east = reduceComponent(h, cols, 'c_1')[0][0] as string
    const hh = withParam(h, par(0, east, ['c_3']))
    const before = sparkSeries(reduceComponent, h, cols, 'c_3')
    const after = sparkSeries(reduceComponent, hh, cols, 'c_3')
    const sum = (a?: (number | null)[]) => (a ?? []).reduce<number>((s, v) => s + (v ?? 0), 0)
    expect(before?.values.length).toBeGreaterThan(0)
    // 收窄的是区域、不是日期：期名一定来自本来的那条轴（不是换了一把尺子），而每一期都
    // **只可能变小**。期数**可能少**（这一片在某几期真没有数，分组是按可见行分的），
    // 但不可能多——多了就是「换了粒度」那种错，不是收窄。
    const at = new Map((before?.labels ?? []).map((l, i) => [l, before?.values[i]]))
    expect(after?.values.length ?? 0).toBeLessThanOrEqual(before?.values.length ?? 0)
    for (let i = 0; i < (after?.values.length ?? 0); i += 1) {
      const b = at.get(after?.labels[i] as string)
      expect(b).toBeDefined()
      expect((after?.values[i] as number) ?? 0).toBeLessThanOrEqual((b as number) ?? 0)
    }
    expect(sum(after?.values)).toBeLessThan(sum(before?.values))
    // 同一个 `header.param`：KPI 上那个数也跟着小（两条路各自调归并，谁都没被漏掉）
    expect(reduceComponent(hh, cols, 'c_3')[0][0]).toBeLessThan(
      reduceComponent(h, cols, 'c_3')[0][0] as number)
  })

  it('与联动那条**求交**（不是谁覆盖谁）：两条压在同一列上，行是二者的交集', async () => {
    const { h, cols, c1 } = await open()
    const regions = [...new Set(c1.map((r) => r[0] as string))]
    expect(regions.length).toBeGreaterThan(1)
    const [a, b] = regions
    const pin = { gi: 0, values: [a], from: 'c_9' }
    // 一个说这片、一个说那片 → 交集为空（一行不剩），而不是「后挂的那条赢了」
    expect(reduceComponent({ ...h, pins: [pin], param: par(0, b, ['c_1']) }, cols, 'c_1')).toEqual([])
    // 同一条取值时交集就是那一片——证明上面那条不是「两条一起上就清空」
    expect(reduceComponent({ ...h, pins: [pin], param: par(0, a, ['c_1']) }, cols, 'c_1'))
      .toEqual(c1.filter((r) => r[0] === a))
  })
})

describe('cubeDimGrain（T10 那一刀：点一格该锁哪一列）', () => {
  const view = header.components.c_1

  /** 阶梯那三级（与 fixture 头部里 sidecar 真物化的那份逐字对齐） */
  const LEVELS = ['区域', '订单日期月', '订单日期日']
  const step = (dimension: string, value: DrillValue) => ({ dimension, value })
  const pathOf = (n: number) => LEVELS.slice(0, n).map((d) => step(d, 'x'))

  it('深度 0 走视图自己的轴；深度 n 走阶梯链的第 n 级起（`take` 再收头几维）', () => {
    expect(cubeDimGrain(view)).toEqual(view.dims)
    expect(cubeDimGrain(view, { depth: 0, steps: [] })).toEqual([0, 1])
    expect(cubeDimGrain(view, { depth: 1, steps: pathOf(1) })).toEqual([1, 2])
    expect(cubeDimGrain(view, { depth: 2, steps: pathOf(2) })).toEqual([2])
    expect(cubeDimGrain(view, { depth: 1, steps: pathOf(1), take: 1 })).toEqual([1])
    expect(cubeDimGrain(view, { depth: 1, steps: pathOf(1), take: 0 })).toEqual([])
  })

  it('与 `cubeDimNames` 是**同一刀的两面**：两个数组恒等长，且每一位都指着同一列', () => {
    // 这一条是「表头写着月、格子里是日」那类错的守卫：两者各切一次就会漂开（本仓真出过）。
    // fixture 里行轴上的名字就是那一列的名字，所以逐位比对得起来。
    for (const depth of [0, 1, 2, 3]) {
      for (const take of [undefined, 0, 1, 2]) {
        const d = { depth, steps: pathOf(depth), ...(take === undefined ? {} : { take }) }
        const gi = cubeDimGrain(view, d)
        const names = cubeDimNames(view, d)
        expect(gi.length).toBe(names.length)
        gi.forEach((col, i) => expect(header.grain[col].name).toBe(names[i]))
      }
    }
  })
})

describe('cubeTotalsFor（表尾合计那一行）', () => {
  // 「清空维度重归并 ≡ 同一条 query 去掉维度再查一次」这条口径的**数值**守卫在 sidecar 那边
  // （`test_report_cube.py` 的 `test_totals_merge_equals_a_no_dimension_query`：五族原语各一例，
  // 直接与 DuckDB 的无维度查询比）。这里钉的是这个包装函数自己那几件事：它清的到底是哪几个键、
  // 清完还能不能吃静态过滤、以及**有没有把调用方那份头改坏**。
  it('清空维度之后归并出一行，只有度量（维度格不占位）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const row = cubeTotalsFor(reduceComponent, h, cols, 'c_1')
    expect(row).toHaveLength(h.components.c_1.measures.length)
    // 与手写「dims 清空」的那份组件（上面那两条回归用例的做法）逐字相同：这个函数做的就是
    // 那件事，只差把 `limit` 收到 1（对一行是空操作）。包一层数组是因为归并那条路回的是**行集**
    const h2: CubeHeader = {
      ...h,
      components: { ...h.components, c_kpi: { ...h.components.c_1, dims: [], dimNames: [], sort: [] } },
    }
    expect([row]).toEqual(reduceComponent(h2, cols, 'c_kpi'))
  })

  it('**不吃掉组件自己的静态过滤**：合计是这张卡片口径下的合计，不是整表的', async () => {
    // c_2 挂着 `销售金额 between 200..500`（`static` 按 grain 下标存）。清维度时把 `static`
    // 一起清掉，屏幕上就是「合计 2100、明细加起来 1400」——不报错，只是数字对不上。
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const perGroup = reduceComponent(h, cols, 'c_2')
    const row = cubeTotalsFor(reduceComponent, h, cols, 'c_2')
    // sum 是可结合的，所以「合计」与「各组的值加起来」必须一致（这条也是那条论证的读数）
    expect(row?.[0]).toBeCloseTo(perGroup.reduce((s, r) => s + (r[1] as number), 0), 6)
    // 而它与不设静态过滤的整表合计（2100）必须**不同**——相同就说明 static 被顺掉了
    const whole = cubeTotalsFor(reduceComponent, h, cols, 'c_1')
    expect(row?.[0]).toBeLessThan(whole?.[0] as number)
  })

  it('改坏调用方那份头是要命的：明细会全变成一个数（所以头与 components 都拷一份）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const before = reduceComponent(h, cols, 'c_1')
    const dims = h.components.c_1.dims
    cubeTotalsFor(reduceComponent, h, cols, 'c_1')
    expect(h.components.c_1.dims).toBe(dims)
    expect(h.components.c_1.dims).toEqual([0, 1])
    // 归并明细那条路一个字都没变：画布每次重画都会先算合计再画明细，就地改掉就是整表塌成一行
    expect(reduceComponent(h, cols, 'c_1')).toEqual(before)
  })

  it('筛选选择照样传下去：拨一个月份，合计跟着变小', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const months = h.grain[h.filterGrain.f_2].dict as string[]
    const all = cubeTotalsFor(reduceComponent, h, cols, 'c_1')?.[0] as number
    const one = cubeTotalsFor(reduceComponent, h, cols, 'c_1', { f_2: [months[0]] })?.[0] as number
    expect(one).toBeGreaterThan(0)
    expect(one).toBeLessThan(all)
  })

  it('没有这个视图 / 视图没有维度 / 视图没有度量 → `undefined`（与 `totalsRow` 同一条抑制）', async () => {
    // 三条判据与查库那条路的 `totalsSpecOf`、渲染面的 `totalsRow` 是同一套：三处一致才不会
    // 「查了却不画」（白花钱）或「画了却没数」（屏幕上多一行空白）。
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const base = h.components.c_1
    const withComps = (v: typeof base): CubeHeader => ({ ...h, components: { ...h.components, c_x: v } })
    expect(cubeTotalsFor(reduceComponent, h, cols, 'nope')).toBeUndefined()
    expect(cubeTotalsFor(reduceComponent, withComps({ ...base, dims: [], dimNames: [] }), cols, 'c_x')).toBeUndefined()
    expect(cubeTotalsFor(reduceComponent, withComps({ ...base, measures: [] }), cols, 'c_x')).toBeUndefined()
  })
})

/** 收窄那一段现在是**一个纯函数**（`allowMask`，§6.2），归并（`reduceComponent`）与产物里
 *  内联的同一份共用它。所以这一组测的是它自己的口径，以及「归并走的就是这张位图」这条同一性——
 *  两边各写一遍的话，「画布筛出来了、产物里没筛」会藏在两份实现的分歧里，只在其中一面复现。 */
describe('allowMask（归并共用的唯一收窄）', () => {
  /** c_1 的阶梯是 `[区域, 订单日期月, 订单日期日]`，轴是前两级（与上面那组同一份 fixture）。 */
  const setup = async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const base = reduceComponent(h, cols, 'c_1')
    return { h, cols, base, region: base[0][0] as string, month: base[0][1] as string }
  }
  const step = (dimension: string, value: DrillValue) => ({ dimension, value })
  /** 位图里允许的那几个下标。 */
  const on = (m: Uint8Array) => [...m].flatMap((v, i) => (v ? [i] : []))

  it('`upto` = 应用到第几级：截路径与传数字等义，0 与「没路径」等义，缺省 = 整条', async () => {
    const { h, region, month } = await setup()
    const view = h.components.c_1
    const two: DrillStep[] = [step('区域', region), step('订单日期月', month)]
    expect(allowMask(h, view, two, undefined, 1)).toEqual(allowMask(h, view, two.slice(0, 1), undefined))
    expect(allowMask(h, view, two, undefined, 0)).toEqual(allowMask(h, view, [], undefined))
    expect(allowMask(h, view, two, undefined)).toEqual(allowMask(h, view, two, undefined, 2))
    // 超长也不许「多锁一级」：夹到路径长度（抽屉那条路传的是真实深度，与路径不一定等长）
    expect(allowMask(h, view, two, undefined, 9)).toEqual(allowMask(h, view, two, undefined))
  })

  it('出参按**行轴列号**索引：路径列与筛选列都落在行轴上，靠这一条复用同一张位图', async () => {
    const { h, region, month } = await setup()
    const view = h.components.c_1
    const m = allowMask(h, view, [step('区域', region), step('订单日期月', month)], undefined)
    const dg = h.drillGrain as Record<string, number>
    expect(Object.keys(m).map(Number).sort((a, b) => a - b))
      .toEqual([dg['区域'], dg['订单日期月']].sort((a, b) => a - b))
    const gi = dg['区域']
    // 位图长度 = 那一列的字典长度；允许的下标恰好是锁住的那个取值
    expect(m[gi].length).toBe((h.grain[gi].dict as unknown[]).length)
    expect(on(m[gi])).toHaveLength(1)
    expect((h.grain[gi].dict as unknown[])[on(m[gi])[0]]).toBe(region)
  })

  it('没被任何条件碰过的列**根本不在出参里**（不出键 = 不加约束，与一张全零位图是两件事）', async () => {
    const { h } = await setup()
    // c_1 没有静态过滤，也没给选择与路径 → 空表
    expect(Object.keys(allowMask(h, h.components.c_1, undefined, undefined))).toEqual([])
    // c_2 只有一条静态过滤（`销售金额` 那一列），所以键恰好是它
    expect(Object.keys(allowMask(h, h.components.c_2, undefined, undefined))).toEqual(['4'])
  })

  it('筛选器那一段同源：空选择 = 全部（不出键）；取值不在字典里 = 全零位图（一行不要）', async () => {
    const { h } = await setup()
    const view = h.components.c_1
    const gi = h.filterGrain.f_2
    expect(allowMask(h, view, undefined, { f_2: [] })).toEqual({})
    expect(allowMask(h, view, undefined, { f_2: [null] })).toEqual({})
    // `f_2` 的控件是 multi，所以 `2026-01-01` 是「等于某个取值」而不是一天的范围——
    // 字典里存的是 `2026-01-01T00:00:00`，于是谁也不等于（与下面 `pick` 那组同一条口径）
    expect(on(allowMask(h, view, undefined, { f_2: ['2026-01-01'] })[gi]).length).toBe(0)
    const dict = h.grain[gi].dict as string[]
    expect(on(allowMask(h, view, undefined, { f_2: [dict[0]] })[gi])).toEqual([0])
  })

  it('归并走的就是这张位图：拿它筛出来的行 ⟺ `reduceComponent` 画出来的组', async () => {
    const { h, cols } = await setup()
    const m = allowMask(h, h.components.c_2, undefined, undefined)
    const gate = Object.keys(m).map(Number)
    const seen = new Set<string>()
    for (let r = 0; r < cols.rowCount; r += 1) {
      if (!gate.every((gi) => m[gi][cols.grain[gi][r]])) continue
      seen.add(String((h.grain[0].dict as unknown[])[cols.grain[0][r]]))
    }
    // c_2 是一维（区域）+ 一条静态过滤，所以「位图筛过的行 → 去重维度」就是它的输出
    expect([...seen].sort()).toEqual(reduceComponent(h, cols, 'c_2').map((r) => String(r[0])).sort())
  })
})

describe('cubeSubtotalsFor（分组小计那一行）', () => {
  // 口径承接 `cubeTotalsFor` 那段论证（「按组重算 ≡ 只留头一个维度再查一次」）：可结合的度量重归并
  // 就等于那条查询的答案，而 `avg` 本身就是 `div(sum, count)`，所以**不是**把组里的行加起来。
  // 数值守卫在 sidecar 那边（`test_report_cube.py` 的 `test_subtotals_merge_equals_a_first_dimension_query`
  // ——`_reconcile` 只管分组查询，这条路径它管不着）。这里钉的是这个包装函数自己那几件事。
  it('按第一个维度分组：每个组一行，键是组值、值是度量（维度格不占位）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const subs = cubeSubtotalsFor(reduceComponent, h, cols, 'c_1')
    // 三个区域各一行。**这条就是 `limit` 那一处的守卫**：照 `cubeTotalsFor` 把它收成 1 的话，
    // 只有第一个组拿得到小计，其余各组静默少一行（渲染面按组值对，对不上就只出明细，不报错）
    expect(subs).toHaveLength(3)
    // **按值排序比**：cube 的行序是「首次出现序」，而它由 DuckDB 的散列聚合顺序决定——
    // 换个运行环境就可能换个次序（fixture 每次重生成也跟着变）。这里要钉的是「哪三组、
    // 每组一行」，不是它们的先后；真按次序断言就是在钉一个不属于本函数的事实。
    expect(subs?.map((s) => s.key).sort()).toEqual(['华北', '华东', '华南'].sort())
    subs?.forEach((s) => expect(s.values).toHaveLength(h.components.c_1.measures.length))
  })

  it('与手写「dims 截到 [0]」的那份组件逐字相同（这个函数做的就是那件事）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const h2: CubeHeader = {
      ...h,
      components: {
        ...h.components,
        c_sub: { ...h.components.c_1, dims: [0], dimNames: ['区域'], sort: [], limit: 100 },
      },
    }
    expect(cubeSubtotalsFor(reduceComponent, h, cols, 'c_1')).toEqual(
      reduceComponent(h2, cols, 'c_sub').map((r) => ({ key: r[0], values: r.slice(1) })),
    )
  })

  it('可加的度量等于组内各行之和（组确实分对了），比率却是重算出来的', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const rows = reduceComponent(h, cols, 'c_1') // [区域, 月, 金额, 记录数, 均价, 单均, 去重]
    const subs = cubeSubtotalsFor(reduceComponent, h, cols, 'c_1') ?? []
    for (const s of subs) {
      const mine = rows.filter((r) => r[0] === s.key)
      expect(mine.length).toBeGreaterThan(0)
      expect(s.values[0]).toBeCloseTo(mine.reduce((acc, r) => acc + (r[2] as number), 0), 6)
      expect(s.values[1]).toBeCloseTo(mine.reduce((acc, r) => acc + (r[3] as number), 0), 6)
    }
    // 均价 = SUM(金额)/COUNT(金额)：按组重算与「把组里各行的均价加起来」是两个数——
    // 后者正是「拿可见行求和」那条错路会给出的答案，所以这条断言钉住值不是从那来的
    const he = subs.find((s) => s.key === '华东')
    const sumOfRatios = rows.filter((r) => r[0] === '华东').reduce((acc, r) => acc + (r[4] as number), 0)
    expect(he?.values[2] as number).not.toBeCloseTo(sumOfRatios, 6)
  })

  it('**不吃掉组件自己的静态过滤**：小计是这张卡片口径下的小计，不是整表的', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    // c_2 挂着 `销售金额 between 200..500`（`static` 按 grain 下标存），但它只有 1 个维度；
    // 照它的 static 给 c_1 复制一份两维度的视图
    const filtered: CubeHeader = {
      ...h,
      components: { ...h.components, c_3: { ...h.components.c_1, static: { 3: [1, 2, 3, 5] } } },
    }
    const sum = (rows: { values: (number | string | null)[] }[]) =>
      rows.reduce((acc, s) => acc + (s.values[0] as number), 0)
    const all = cubeSubtotalsFor(reduceComponent, h, cols, 'c_1') ?? []
    const some = cubeSubtotalsFor(reduceComponent, filtered, cols, 'c_3') ?? []
    expect(some.length).toBeGreaterThan(0)
    expect(sum(some)).toBeLessThan(sum(all)) // 顺掉 static 的话两个数会相等
  })

  it('改坏调用方那份头是要命的：明细会全变成一组（所以头与 components 都拷一份）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const before = reduceComponent(h, cols, 'c_1')
    const dims = h.components.c_1.dims
    const dimNames = h.components.c_1.dimNames
    cubeSubtotalsFor(reduceComponent, h, cols, 'c_1')
    expect(h.components.c_1.dims).toBe(dims)
    expect(h.components.c_1.dims).toEqual([0, 1])
    expect(h.components.c_1.dimNames).toBe(dimNames)
    expect(h.components.c_1.dimNames).toEqual(['区域', '订单日期月'])
    // 归并明细那条路一个字都没变：画布每次重画都会先算小计再画明细
    expect(reduceComponent(h, cols, 'c_1')).toEqual(before)
  })

  it('筛选选择照样传下去：拨一个月份，组会变少、留下的组也不会变大', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const months = h.grain[h.filterGrain.f_2].dict as string[]
    const full = cubeSubtotalsFor(reduceComponent, h, cols, 'c_1') ?? []
    const was = new Map(full.map((s) => [s.key, s.values[0] as number]))
    let shrunk = 0
    for (const m of months) {
      const one = cubeSubtotalsFor(reduceComponent, h, cols, 'c_1', { f_2: [m] }) ?? []
      expect(one.length).toBeGreaterThan(0)
      expect(one.length).toBeLessThanOrEqual(full.length)
      for (const s of one) {
        expect(s.values[0] as number).toBeLessThanOrEqual(was.get(s.key) as number)
        if ((s.values[0] as number) < (was.get(s.key) as number)) shrunk += 1
      }
    }
    // 四个月里至少有一次某个组真的变小（一次都没有 = 选择被吞了，`selection` 没传下去）
    expect(shrunk).toBeGreaterThan(0)
  })

  it('没这个视图 / 维度 < 2 / 没度量 → `undefined`（与 `subtotalsSpecOf`、`tableRenderRows` 同一条抑制）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const base = h.components.c_1
    const withComps = (v: typeof base): CubeHeader => ({ ...h, components: { ...h.components, c_x: v } })
    expect(cubeSubtotalsFor(reduceComponent, h, cols, 'nope')).toBeUndefined()
    // c_2 本来就只有 1 个维度：那种表的每一组就是一行本身，小计是重影
    expect(h.components.c_2.dims).toHaveLength(1)
    expect(cubeSubtotalsFor(reduceComponent, h, cols, 'c_2')).toBeUndefined()
    expect(cubeSubtotalsFor(reduceComponent, withComps({ ...base, measures: [] }), cols, 'c_x')).toBeUndefined()
  })
})

describe('sparkSeries（迷你趋势那条小折线，T9）', () => {
  // 两条守卫：① fixture 里那几档是 **sidecar 真算出来的**（`report_cube.spark_series`，见
  // `make_cube_fixture.py`），拿同一份字节自己再归并一遍必须逐期相同——它是「这是 cube 的
  // 一次视图」那句话的守卫；② 其余的语义（末 N 期、缺省 12、什么时候不吐）在 4 期的 fixture
  // 上看不全，另配。
  for (const c of CUBE_SAMPLE.cases) {
    const spark = (c as { spark?: readonly (readonly [string, number | null])[] }).spark
    if (!spark) continue
    const sel = c.selection as Record<string, string | string[] | null>
    it(`${c.cid} · ${Object.keys(sel).length ? JSON.stringify(sel) : '不筛'} 的迷你趋势与 sidecar 一致`, async () => {
      const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
      const got = sparkSeries(reduceComponent, h, cols, c.cid, sel)
      expect(got).toBeDefined()
      // 期与值分两条通道比：`labels` 那一列是字符串，`values` 里的 `null` 是「那一期没有数」
      expect(got?.labels).toEqual(spark.map((p) => p[0]))
      expect(got?.values).toEqual(spark.map((p) => p[1]))
    })
  }

  /** 手搓一份 15 期的 cube：**真编码器 + 真解码器**，只有数据是自己的。
   *  缺省那 12 期在 fixture（4 期）上永远看不出来，而期数写错的表现正是「一张按月十年的卡上
   *  画出一条 120 个点连成的实心块」——那在 4 期的数据上是怎么试都试不出来的。 */
  function sparkCube(points?: number) {
    const months = [
      ...Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, '0')}-01`),
      '2026-01-01', '2026-02-01', '2026-03-01',
    ]
    const n = months.length
    const h: CubeHeader = {
      v: 1, sheet: 's', rowCount: n,
      grain: [{ name: '月份', type: 'date', dict: months }],
      prims: [{ id: 'p0', kind: 'sum', sql: null, grain: null }],
      filterGrain: {},
      components: {
        c_kpi: {
          dims: [], dimNames: [], measures: ['金额'], trees: [{ prim: 'p0' }], sort: [], limit: 100,
          static: {},
          spark: { dims: [0], dimNames: ['月份'], ...(points === undefined ? {} : { points }) },
        },
      },
    }
    const { cols } = decodeCube(encode(h, [months.map((_, i) => i)], { p0: months.map((_, i) => i + 1) }))
    return { h, cols, months }
  }

  it('缺省取末 12 期（不是「前 12 期」，也不是全部）', () => {
    const { h, cols, months } = sparkCube()
    const got = sparkSeries(reduceComponent, h, cols, 'c_kpi')
    expect(got?.labels).toEqual(months.slice(-12))
    expect(got?.values).toEqual(months.slice(-12).map((_, i) => i + 4))
  })

  it('显式给的期数照给；0 与负数给**空表**而不是 `slice(-0)`（那是整个数组）', () => {
    const three = sparkCube(3)
    expect(sparkSeries(reduceComponent, three.h, three.cols, 'c_kpi')?.labels).toEqual(three.months.slice(-3))
    // 与 python 那份（`rows[-points:] if points > 0 else []`）逐字同一条写法
    for (const p of [0, -1]) {
      const c = sparkCube(p)
      expect(sparkSeries(reduceComponent, c.h, c.cols, 'c_kpi')).toEqual({ labels: [], values: [] })
    }
  })

  it('按期**升序**、取的是排序之后那一段：末 N 期只有在升序排完才有意义', () => {
    // 视图自己的 `sort` 是空的（kpi 没有维度可排），日期轴在字典里也**故意打乱**——
    // 靠 cube 的行序去切的话，切到的是一段既不连续也不在末尾的桶
    const { h, cols } = sparkCube()
    const shuffled: CubeHeader = {
      ...h,
      components: { ...h.components, c_kpi: { ...h.components.c_kpi, spark: { dims: [0], dimNames: ['月份'], points: 3 } } },
      grain: [{ ...h.grain[0], dict: [...(h.grain[0].dict as string[])].reverse() }],
    }
    // 字典反了、行块里的下标没反：这条轴上的**取值**仍是原来那 15 个，只是映射换了张脸。
    // 这里要的只是「输出按日期升序」这一件事，所以直接比标签是不是升序。
    const labels = sparkSeries(reduceComponent, shuffled, cols, 'c_kpi')?.labels ?? []
    expect(labels).toHaveLength(3)
    expect([...labels]).toEqual([...labels].sort())
  })

  it('两条取数路径给**同一段**：cube 的 `sparkSeries` 与查库的 `withSpark` 不许各切各的那一端', () => {
    // 这条是「迷你趋势」整件事的要害：末 N 期只能在**升序排完之后**切，而两条路各写各的切法
    // 时都看着很正常——只是设计器里画的与产物里画的不是同一段（2026-09-27 用户报的「不生效」
    // 就是这条边界：那份文档一有未保存的改动，画布就落到查库那条路上，而那根线当时根本不存在）。
    const { h, cols, months } = sparkCube()
    const cubeSide = sparkSeries(reduceComponent, h, cols, 'c_kpi')
    // 那条查询回来的是 `[月份, 金额]`：维度列在前、度量列在后（`query_dsl` 拼 select 的次序），
    // 与 `sparkSpecOf` 发出去的那条同形——所以这里喂的就是它回来的样子
    const series: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '月份', role: 'dimension' },
        { name: '金额', role: 'measure' },
      ],
      rows: months.map((m, i) => [m, i + 1]),
    }
    const querySide = withSpark({ ok: true }, series, 12).spark
    expect(cubeSide?.labels).toEqual(months.slice(-12))
    expect(querySide?.labels).toEqual(cubeSide?.labels)
    expect(querySide?.values).toEqual(cubeSide?.values)
  })

  it('筛选选择照样传下去：拨一个月份，那条线自己也只剩那几期', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const months = h.grain[h.filterGrain.f_2].dict as string[]
    const full = sparkSeries(reduceComponent, h, cols, 'c_3') ?? { labels: [], values: [] }
    const one = sparkSeries(reduceComponent, h, cols, 'c_3', { f_2: [months[0]] }) ?? { labels: [], values: [] }
    expect(full.labels.length).toBeGreaterThan(0)
    expect(one.labels.length).toBeLessThanOrEqual(full.labels.length)
    expect(one.labels.every((l) => l === months[0])).toBe(true)
  })

  it('改坏调用方那份头是要命的：明细会整张换成按月的（所以头与 components 都拷一份）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const before = reduceComponent(h, cols, 'c_3')
    const view = h.components.c_3
    sparkSeries(reduceComponent, h, cols, 'c_3')
    expect(h.components.c_3).toBe(view)
    expect(h.components.c_3.dims).toEqual([])
    // 卡片自己那一格没变：画布每次重画都会先算趋势再画这张卡
    expect(reduceComponent(h, cols, 'c_3')).toEqual(before)
  })

  it('没这个视图 / 视图上没有 `spark` / 轴空着 / 没有度量树 → `undefined`', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const base = h.components.c_3
    const withComps = (v: typeof base): CubeHeader => ({ ...h, components: { ...h.components, c_x: v } })
    expect(sparkSeries(reduceComponent, h, cols, 'nope')).toBeUndefined()
    // c_1 没有 `spark`（目录里那张普通表）
    expect(h.components.c_1.spark).toBeUndefined()
    expect(sparkSeries(reduceComponent, h, cols, 'c_1')).toBeUndefined()
    expect(sparkSeries(reduceComponent, withComps({ ...base, spark: undefined }), cols, 'c_x')).toBeUndefined()
    expect(sparkSeries(reduceComponent, withComps({ ...base, spark: { dims: [], dimNames: [] } }), cols, 'c_x')).toBeUndefined()
    // 没有度量树 = 没有线可画（`reduceComponent` 那一趟会吐空行，不如在这儿就拦住）
    expect(sparkSeries(reduceComponent, withComps({ ...base, trees: [] }), cols, 'c_x')).toBeUndefined()
  })
})

/** 日期那两种控件的比对规则**必须与 DuckDB 逐例一致**——`report_cube._in_date_range` 是参考
 *  实现，`_reconcile` 会拿默认值真跑一遍 SQL 与这里的归并逐行比，对不上就拒绝保存。
 *
 *  fixture 那份 cube 里没有日期轴（与 sidecar 的回归用例各测各的），所以自己搓一个：`encode`
 *  出来的字节仍走**真解码器**，与产品里那条路是同一个入口。 */
describe('reduceComponent · 日期控件（规则与 DuckDB 逐例对齐）', () => {
  /** 列是 TIMESTAMP：带时分秒，且含一条非零点的（它是「边界补零点」那一半规则的分界）。 */
  const TS_DICT = ['2024-02-01T12:00:00', '2024-03-01T00:00:00', '2024-03-15T00:00:00',
                   '2024-03-15T08:30:00', '2024-04-01T00:00:00', null]
  /** 列是 DATE：值就只有 10 个字符，边界该被截到日。 */
  const DAY_DICT = ['2024-02-01', '2024-03-01', '2024-03-15', '2024-04-01', null]

  function dateCube(dict: unknown[], control?: 'date' | 'dateRange') {
    const header: CubeHeader = {
      v: 1, sheet: 's', rowCount: dict.length,
      grain: [{ name: '日期', type: 'date', dict }],
      prims: [{ id: 'p0', kind: 'sum', sql: null, grain: null }],
      filterGrain: { f_1: 0 },
      ...(control ? { filterControl: { f_1: control } } : {}),
      components: {
        c_1: {
          dims: [0], dimNames: ['日期'], measures: ['销售额'],
          trees: [{ prim: 'p0' }], static: {}, sort: [], limit: 100,
        },
      },
    }
    const idx = dict.map((_, i) => i)
    const { header: h, cols } = decodeCube(encode(header, [idx], { p0: idx.map((i) => i + 1) }))
    return (sel: (string | number | boolean | null)[]) => reduceComponent(h, cols, 'c_1', { f_1: sel }).map((r) => r[0])
  }

  it('带时分秒的字典（列是 TIMESTAMP）：值与边界都截到日再比，当天带时分秒的那条也算选中', () => {
    const pick = dateCube(TS_DICT, 'dateRange')
    // 上界那天的 08:30 也在里面——**上界含整天**，不是含到当天零点。规则是「两边都截到 10 个
    // 字符再比字符串」，与 SQL 侧的 `CAST(col AS DATE) BETWEEN … AND CAST('2024-03-15' AS DATE)`
    // 逐例等价（`_reconcile` 会拿默认值真跑一遍后者来对账）。
    expect(pick(['2024-03-01', '2024-03-15'])).toEqual(
      ['2024-03-01T00:00:00', '2024-03-15T00:00:00', '2024-03-15T08:30:00'])
    // 只给上限：同样是整天（08:30 那条也在），下界那头的 `2024-02-01T12:00:00` 也不落选
    expect(pick([null, '2024-03-15'])).toEqual(
      ['2024-02-01T12:00:00', '2024-03-01T00:00:00', '2024-03-15T00:00:00', '2024-03-15T08:30:00'])
    // 只给下限时下界也截到日：`2024-03-15 08:30:00` 写进去，当天零点那条同样命中
    expect(pick(['2024-03-15 08:30:00', null])).toEqual(
      ['2024-03-15T00:00:00', '2024-03-15T08:30:00', '2024-04-01T00:00:00'])
  })

  it('10 个字符的字典（列是 DATE）：边界截到日再比（写上去的时分秒被 DuckDB 丢掉）', () => {
    const pick = dateCube(DAY_DICT, 'dateRange')
    expect(pick([null, '2024-03-15 08:30:00'])).toEqual(['2024-02-01', '2024-03-01', '2024-03-15'])
    expect(pick(['2024-03-15', null])).toEqual(['2024-03-15', '2024-04-01'])
  })

  it('单日期 = 两端同一个值：那天整天都命中（TIMESTAMP 的字典也不例外）', () => {
    // 回归：`compileFilters` 一度把 `date` 编成 `=`。那之后又改过两次口径，现在是「两端同一个值、
    // 两边都截到日」——当天 00:00 与 08:30 两条都算选中，与 SQL 那边 `CAST(... AS DATE) = ...` 一致。
    const pick = dateCube(TS_DICT, 'date')
    expect(pick(['2024-03-15'])).toEqual(['2024-03-15T00:00:00', '2024-03-15T08:30:00'])
    expect(pick(['2024-03-15T00:00:00'])).toEqual(['2024-03-15T00:00:00', '2024-03-15T08:30:00'])
  })

  it('NULL 一律落选；两端都空 = 「全部」= 不加约束', () => {
    const pick = dateCube(TS_DICT, 'dateRange')
    expect(pick(['2024-01-01', '2024-12-31'])).not.toContain(null)
    expect(pick(['', ''])).toEqual(TS_DICT)
  })

  it('存量 cube 没有 `filterControl`：一律按 select 解释，行为与从前逐字相同', () => {
    const pick = dateCube(TS_DICT)
    expect(pick(['2024-03-15T08:30:00'])).toEqual(['2024-03-15T08:30:00'])
    // 范围写法在 select 语义下就是一个「谁也不等于」的取值表 → 一行不剩（而不是整段范围）
    expect(pick(['2024-03-01', '2024-03-15'])).toEqual([])
  })
})

describe('对照期（T8）：平移一个掩码再归并一次', () => {
  /** 一期一格：`2023-10..12` 是 `2024-01..03` 的上一期（窗口自己 3 个月长）。
   *  数取得很好算：本期 600 / 18，上一期 60 / 6。 */
  const DATES = ['2023-10-15', '2023-11-15', '2023-12-15', '2024-01-15', '2024-02-15', '2024-03-15']
  const CHANNELS = ['线上', '线下']
  // 值按 (日期下标, 渠道下标) 摆成一张 6×2 的表：渠道在下、日期在上
  const VALUES = [10, 1, 20, 2, 30, 3, 100, 5, 200, 6, 300, 7]

  /** 一台对比卡：按渠道分组、一个 sum 指标、`trees` 末尾多一棵**同样的树**当对照
   *  （引擎摆的就是这个样子——`on` 指的就是那一棵的下标）。
   *  头与列单独回一份，是因为**合计那一行**那一条要拿它们直接调 `cubeTotalsFor`。 */
  function compareCubeParts(mode: 'prev' | 'yoy' = 'prev', on = 1) {
    const header: CubeHeader = {
      v: 1, sheet: 's', rowCount: DATES.length * CHANNELS.length,
      grain: [{ name: '日期', type: 'date', dict: DATES }, { name: '渠道', type: 'string', dict: CHANNELS }],
      prims: [{ id: 'p0', kind: 'sum', sql: null, grain: null }],
      filterGrain: { f_1: 0 },
      filterControl: { f_1: 'dateRange' },
      components: {
        c_1: {
          dims: [1], dimNames: ['渠道'], measures: ['销售额', '销售额'],
          trees: [{ prim: 'p0' }, { prim: 'p0' }], static: {}, sort: [], limit: 100,
          compare: { mode, filter: 'f_1', on },
        },
      },
    }
    // 行序：日期在外、渠道在内（与 `ORDER BY` 分组键的行序是同一件事）
    const grain = [
      DATES.flatMap((_, di) => CHANNELS.map(() => di)),
      DATES.flatMap((_, _di) => CHANNELS.map((_c, ci) => ci)),
    ]
    return decodeCube(encode(header, grain, { p0: VALUES }))
  }

  function compareCube(mode: 'prev' | 'yoy' = 'prev', on = 1) {
    const { header: h, cols } = compareCubeParts(mode, on)
    return (sel: (string | number | boolean | null)[]) => reduceComponent(h, cols, 'c_1', { f_1: sel })
  }

  it('本期照旧、对照那一列是**平移后的窗**归并出来的（同一个组、同一棵树）', () => {
    const rows = compareCube()(['2024-01-01', '2024-03-31'])
    // 窗是自己 3 个月长 → 上一期 = 往前挪 3 个月
    expect(rows).toEqual([['线上', 600, 60], ['线下', 18, 6]])
  })

  it('`yoy` 恒挪 12 个月：窗是 2024Q1 → 对照是 2023Q1（这份数据里一行都没有 → null）', () => {
    expect(compareCube('yoy')(['2024-01-01', '2024-03-31'])).toEqual([['线上', 600, null], ['线下', 18, null]])
  })

  it('窗只填一端（「2024 年起」）：**没有对照**——挪完还是开着的窗，对照里会装着本期自己', () => {
    // 这条最阴：`[lo, ∞)` 往前挪一格还是 `[lo-1m, ∞)`，于是对照 = 上一小段 + 本期全部，
    // 差额约等于**上一小段的相反数**。一个反号的数看着完全正常，所以宁可给空。
    expect(compareCube()(['2024-01-01', null])).toEqual([['线上', 600, null], ['线下', 18, null]])
    // 只给上界时本期那一列是「到 3 月底为止的全部」（660/24），对照同样是空
    expect(compareCube()([null, '2024-03-31'])).toEqual([['线上', 660, null], ['线下', 24, null]])
  })

  it('**窗不在就没有对照**：筛选器空着 = 全部，而「全部时间的上一期」没有定义', () => {
    // 这里最要紧的是**不能退回本期**：那样差额恒等于 0，画出来像是这份数据真的持平。
    // （本期那一列照旧是「全部」的口径：两列都不筛，就不是同一个问题了。）
    expect(compareCube()(['', ''])).toEqual([['线上', 660, null], ['线下', 24, null]])
  })

  it('上一期有、本期没有的行：组仍按本期出（对照那一格是空的），不会凭空多出一行', () => {
    // 窗往后挪：只有 2023-10..12 那三条在窗内，它们的上一期（2023-07..09）一行都没有
    const rows = compareCube()(['2023-10-01', '2023-12-31'])
    expect(rows).toEqual([['线上', 60, null], ['线下', 6, null]])
  })

  it('边界不是日期串时**整条窗作废**（对照全空），不拿一条没挪动的窗去算', () => {
    // `2024-01` 不是 `YYYY-MM-DD`：本期那条窗照样比得出行（字符串比得过），但那一段挪不动。
    // 挪不动时**给空**——若退回「没挪动的那条窗」，对照会等于本期，差额恒 0。
    expect(compareCube()(['2024-01', '2024-03-31'])).toEqual([['线上', 600, null], ['线下', 18, null]])
  })

  /** 按**日期那根轴**分组的对比卡：同一份数据、同一棵掩码，只是 `dims` 落在日期上。
   *  引擎摆的还是那个样子——`trees` 里多一棵同样的树当对照（`on` 指的就是它的下标）。 */
  function dateAxisCube(dates: string[], values: number[], mode: 'prev' | 'yoy') {
    const header: CubeHeader = {
      v: 1, sheet: 's', rowCount: dates.length,
      grain: [{ name: '日期', type: 'date', dict: dates }],
      prims: [{ id: 'p0', kind: 'sum', sql: null, grain: null }],
      filterGrain: { f_1: 0 },
      filterControl: { f_1: 'dateRange' },
      components: {
        c_1: {
          dims: [0], dimNames: ['日期'], measures: ['销售额', '销售额'],
          trees: [{ prim: 'p0' }, { prim: 'p0' }], static: {}, sort: [], limit: 100,
          compare: { mode, filter: 'f_1', on: 1 },
        },
      },
    }
    const idx = dates.map((_, i) => i)
    const { header: h, cols } = decodeCube(encode(header, [idx], { p0: values }))
    return (sel: (string | number | boolean | null)[]) => reduceComponent(h, cols, 'c_1', { f_1: sel })
  }

  it('**按日期分组**的卡：上一期的桶键要往前拨回本期，否则整列空着（与「上一期真没数据」同貌）', () => {
    // 2023-10..12 是 2024-01..03 的上一期（窗自己 3 个月长）。不拨键的话上一期那三行的键是
    // `2023-10-15` 那几个，本期是 `2024-01-15` 那几个，两套键永不相交——对照那一列会整列空着，
    // 而它跟「上一期真的没有数据」长得一模一样，没有任何东西能发现。
    const rows = dateAxisCube(DATES, [10, 20, 30, 100, 200, 300], 'prev')(['2024-01-01', '2024-03-31'])
    expect(rows).toEqual([['2024-01-15', 100, 10], ['2024-02-15', 200, 20], ['2024-03-15', 300, 30]])
  })

  it('`yoy` 同理：拨的是 12 个月，去年那三个月的标签正好落到今年这三格上', () => {
    const dates = ['2023-01-15', '2023-02-15', '2023-03-15', '2024-01-15', '2024-02-15', '2024-03-15']
    const rows = dateAxisCube(dates, [1, 2, 3, 100, 200, 300], 'yoy')(['2024-01-01', '2024-03-31'])
    expect(rows).toEqual([['2024-01-15', 100, 1], ['2024-02-15', 200, 2], ['2024-03-15', 300, 3]])
  })

  it('没配对照的视图（没有 `compare` 那个键）逐字不变：只有一棵树、一列值', () => {
    const { header: h, cols } = openCubeFileSync()
    expect(reduceComponent(h, cols, 'c_1', { f_1: ['2024-01-01', '2024-03-31'] }))
      .toEqual([['线上', 600], ['线下', 18]])
  })

  it('表尾合计那一行**也带上对照那一列**（§22.10 G3）：清维度时 `compare` 得跟着过去', () => {
    // 不带的话 `reduceComponent` 的 `baseIndex` 落成 -1，对照那一列走的是**不做平移**那条路：
    // 它在本期的掩码上重数一遍，于是合计行印出「差额 0、持平」——而明细那几行的差额是真的，
    // 同一条表尾与它上面那几行当众对不上，且错得像是这份数据真的持平。
    const { header: h, cols } = compareCubeParts()
    const sel = { f_1: ['2024-01-01', '2024-03-31'] }
    // 本期 600 + 18 = 618、上一期 60 + 6 = 66（与明细那两行的两列同源）
    expect(cubeTotalsFor(reduceComponent, h, cols, 'c_1', sel)).toEqual([618, 66])
    // 阴性对照：同一份头、只把 `compare` 摘掉，两个格子都是本期那个数（这就是「重影」的样子）
    const noCmp: CubeHeader = {
      ...h,
      components: { ...h.components, c_1: { ...h.components.c_1, compare: undefined } },
    }
    expect(cubeTotalsFor(reduceComponent, noCmp, cols, 'c_1', sel)).toEqual([618, 618])
  })

  /** 与 `compareCube` 同一份数据，只是视图上**没有** `compare` 那一段。 */
  function openCubeFileSync() {
    const header: CubeHeader = {
      v: 1, sheet: 's', rowCount: DATES.length * CHANNELS.length,
      grain: [{ name: '日期', type: 'date', dict: DATES }, { name: '渠道', type: 'string', dict: CHANNELS }],
      prims: [{ id: 'p0', kind: 'sum', sql: null, grain: null }],
      filterGrain: { f_1: 0 },
      filterControl: { f_1: 'dateRange' },
      components: {
        c_1: {
          dims: [1], dimNames: ['渠道'], measures: ['销售额'],
          trees: [{ prim: 'p0' }], static: {}, sort: [], limit: 100,
        },
      },
    }
    const grain = [
      DATES.flatMap((_, di) => CHANNELS.map(() => di)),
      DATES.flatMap((_, _di) => CHANNELS.map((_c, ci) => ci)),
    ]
    return decodeCube(encode(header, grain, { p0: VALUES }))
  }
})

describe('shiftMonths / periodShiftMonths（对照期那两处算式）', () => {
  it('日夹到月末：3 月 31 日往前一个月是 2 月 29 日，不是滚到 3 月 2 日', () => {
    expect(shiftMonths('2024-03-31', -1)).toBe('2024-02-29')
    expect(shiftMonths('2023-03-31', -1)).toBe('2023-02-28') // 平年
    expect(shiftMonths('2024-01-31', 1)).toBe('2024-02-29')
    expect(shiftMonths('2024-03-15', -1)).toBe('2024-02-15') // 夹不住的照常
  })

  it('跨年、跨多年都对（月序号是往下推的，不是字符串拼的）', () => {
    expect(shiftMonths('2024-01-15', -1)).toBe('2023-12-15')
    expect(shiftMonths('2024-02-29', -12)).toBe('2023-02-28')
    expect(shiftMonths('2024-01-01', -13)).toBe('2022-12-01')
    expect(shiftMonths('2024-11-05', 3)).toBe('2025-02-05')
  })

  it('认不出来的日期给 `null`（调用方据此判「这条窗挪不动」）', () => {
    expect(shiftMonths('2024-1-5', -1)).toBeNull()
    expect(shiftMonths('', -1)).toBeNull()
    expect(shiftMonths('今天', -1)).toBeNull()
  })

  it('`yoy` 恒 12 个月：与窗有多长无关', () => {
    expect(periodShiftMonths('2024-01-01', '2024-03-31', 'yoy')).toBe(12)
    expect(periodShiftMonths('2024-01-01', '2024-01-31', 'yoy')).toBe(12)
    expect(periodShiftMonths('起', '止', 'yoy')).toBe(12)
  })

  it('`prev` 挪的正是**这条窗自己的长度**：一个月→1、一个季度→3、一年→12', () => {
    expect(periodShiftMonths('2024-01-01', '2024-01-31', 'prev')).toBe(1)
    expect(periodShiftMonths('2024-01-01', '2024-03-31', 'prev')).toBe(3)
    expect(periodShiftMonths('2024-01-01', '2024-12-31', 'prev')).toBe(12)
    // 跨年也算得对：10 月到次年 3 月是 6 个月
    expect(periodShiftMonths('2023-10-01', '2024-03-31', 'prev')).toBe(6)
  })

  it('两端认不出来：按 1 个月算（那时「一期」没有长度可言）', () => {
    expect(periodShiftMonths('起', '止', 'prev')).toBe(1)
    // 反过来写的窗（止 < 起）不当作负数：那是作者写错了，挪一格是唯一说得通的动作
    expect(periodShiftMonths('2024-03-31', '2024-01-01', 'prev')).toBe(1)
  })
})

describe('导出的 runtime 怎么拿到这段归并逻辑', () => {
  it('`reduceComponent` 的源码能脱离模块单独跑（导出就是把它整段内联进 HTML）', async () => {
    // `cubeDimNames`（「下钻后轴上摆哪几维」那处切法）、`cubeDimGrain`（同一刀的另一面：键是
    // 哪几列，T10 还拿它算「收窄锁哪一列」）、`allowMask`（收窄那一段的唯一实现）与
    // `shiftMonths` / `periodShiftMonths`（对照期那两处日期算式）是它仅有的几个模块级依赖，
    // 产物里也是**整段内联**出去的（`report-export.filterRuntimeJs`），所以这里照同样的方式备一份。
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const standalone = new Function(
      `var allowMask = ${allowMask.toString()};
       var shiftMonths = ${shiftMonths.toString()};
       var periodShiftMonths = ${periodShiftMonths.toString()};
       var cubeDimNames = ${cubeDimNames.toString()};
       var cubeDimGrain = ${cubeDimGrain.toString()};
       var havingHolds = ${havingHolds.toString()};
       return (${reduceComponent.toString()})`,
    )() as typeof reduceComponent
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    // 下钻那几档一并在这儿过：独立 HTML 里的下钻**走的正是这段源码**——它在模块里对得上、
    // 抠出来少认一个自由名就当场哑掉，而这是产物里唯一一次运行机会。
    for (const c of CUBE_SAMPLE.cases) {
      const sel = c.selection as Record<string, string | string[] | null>
      expect(standalone(h, cols, c.cid, sel, drillOf(c))).toEqual(c.rows as unknown as unknown[][])
    }
  })

  it('抠出来的源码里没有 `import`/`export`（进了产物就是语法错误）', () => {
    const src = reduceComponent.toString()
    expect(src).not.toMatch(/\bimport\b/)
    expect(src).not.toMatch(/\bexport\b/)
  })

  it('挂上 A3 那两个算子也照样跑得动——**那段源码不许为它多认一个自由名**', async () => {
    // 上面的用例走的都是 fixture 自带的视图（没有这两个算子），于是「A3 有没有偷偷多要一个
    // 模块级助手」它一条都盖不住：真多要了一个，那条也照绿，而产物里一拨筛选就整段
    // `ReferenceError`（首屏看不出来——生成期那份正文是画好的）。
    // `havingHolds`（六个算子那一处唯一实现）正因为这条被判出来过：它在导出那边早就整段内联了
    // （`report-export.filterRuntimeJs`），而这个手工搭的壳漏了它——**判据本身就是钉这件事的**。
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const standalone = new Function(
      `var allowMask = ${allowMask.toString()};
       var shiftMonths = ${shiftMonths.toString()};
       var periodShiftMonths = ${periodShiftMonths.toString()};
       var cubeDimNames = ${cubeDimNames.toString()};
       var cubeDimGrain = ${cubeDimGrain.toString()};
       var havingHolds = ${havingHolds.toString()};
       return (${reduceComponent.toString()})`,
    )() as typeof reduceComponent
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const view: CubeHeader = {
      ...h,
      components: {
        ...h.components,
        c_1: {
          ...h.components.c_1,
          topN: { measure: '销售金额合计', n: 1 },
          having: [{ measure: '销售金额合计', op: '>=', value: 0 }],
        },
      },
    }
    for (const sel of [undefined, { f_1: '华东' }]) {
      const got = standalone(view, cols, 'c_1', sel)
      expect(got).toEqual(reduceComponent(view, cols, 'c_1', sel))
      expect(got).toHaveLength(1)
    }
  })

  it('`datasetRuntimeSource()` 拼出的整段能在产物里跑：`__spCube.decode` 解得开 fixture', async () => {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const run = new Function(`${datasetRuntimeSource()}\nreturn globalThis.__spCube;`)
    const cube = run() as { decode: (b64: string) => Promise<{ header: CubeHeader }> }
    // 内联的那几个函数只用入参 + JS 内建（`atob` / `DecompressionStream` 在 node 里都有）
    expect((await cube.decode(CUBE_SAMPLE.data)).header).toEqual(header)
  })

  it('内联的源码里没有 `import`/`export`，且每个函数都真的挂了名字', () => {
    const src = datasetRuntimeSource()
    expect(src).not.toMatch(/\bimport\b/)
    expect(src).not.toMatch(/\bexport\b/)
    for (const f of [cubeWidth, shiftMonths, periodShiftMonths, cubeDimGrain, allowMask, decodeCube, gunzip,
      base64ToBytes, decodeCubeBase64]) {
      expect(src).toContain(`var ${f.name} = `)
    }
    // 整段源码只为**解码**而内联（明细帧 2026-09-23 退役之后，运行时不再有第二块要解）
    expect(src).toContain('globalThis.__spCube = { decode: decodeCubeBase64 };')
  })
})

describe('cubeHash（绑定靠内容，不靠时间戳）', () => {
  it('同样的明文哈希稳定；改一个字节就换一个哈希', async () => {
    const payload = await gunzip(b64(CUBE_SAMPLE.data))
    expect(await cubeHash(payload)).toBe(await cubeHash(payload))
    const tampered = new Uint8Array(payload)
    tampered[tampered.length - 1] ^= 0xff
    expect(await cubeHash(tampered)).not.toBe(await cubeHash(payload))
  })

  it('哈希算的是**解压后的明文**：压缩级别换了字节、哈希不该跟着换', async () => {
    const payload = await gunzip(b64(CUBE_SAMPLE.data))
    const { gzipSync } = await import('node:zlib')
    const lo = new Uint8Array(gzipSync(payload, { level: 1 }))
    const hi = new Uint8Array(gzipSync(payload, { level: 9 }))
    expect(Buffer.from(lo).equals(Buffer.from(hi))).toBe(false)
    // 两条压缩路径解出来的是同一份明文，于是绑定的哈希也只有一个
    expect(await cubeHash(await gunzip(lo))).toBe(await cubeHash(await gunzip(hi)))
  })
})

/** 一份零行的 cube：列都在、一行都没有。它不是边角——跨源筛选下「选了只属于 A 的值」
 *  在 B 那边正是这个形状（见 `report-cell.ts` 那条「有列但零行」的显式态）。 */
function emptyCube(cid = 'c_1'): { header: CubeHeader; bytes: Uint8Array } {
  const header: CubeHeader = {
    v: 1, sheet: 's', rowCount: 0,
    grain: [{ name: '地区', type: 'string', dict: [] }],
    prims: [{ id: 'p0', kind: 'sum', sql: null, grain: null }],
    filterGrain: {},
    components: {
      [cid]: { dims: [0], dimNames: ['地区'], measures: ['销售额'], trees: [{ prim: 'p0' }], static: {}, sort: [], limit: 100 },
    },
  }
  return { header, bytes: encode(header, [[]], { p0: [] }) }
}

/** `.dataset` 落盘字节 = **gzip 之后**的那层（`decodeCube` 收的反而是解压后的明文，
 *  两者的入参不是一回事）。 */
const cubeBytes = (): Uint8Array => b64(CUBE_SAMPLE.data)
const gz = (payload: Uint8Array): Uint8Array => new Uint8Array(gzipSync(payload))

describe('装帧（一份 .dataset 装 N 份 cube）', () => {
  it('往返：N 份进去、N 份出来，id 与字节逐位不变', () => {
    const empty = gz(emptyCube().bytes)
    const frames: CubeFrame[] = [
      { sourceId: '销售', bytes: cubeBytes() },
      { sourceId: '库存·汇总', bytes: empty },
    ]
    const got = readDataset(encodeDataset(frames), '不该用到')
    expect(got.map((f) => f.sourceId)).toEqual(['销售', '库存·汇总'])
    // 逐位相同是硬要求：装帧层**不重压**，它存的就是 sidecar 回给我们的那份字节。
    for (let i = 0; i < frames.length; i += 1) {
      expect(Buffer.from(got[i].bytes).equals(Buffer.from(frames[i].bytes))).toBe(true)
    }
    // 帧头的 `idLen` 是**字节数**不是字符数。把整份容器的长度算死：`销售` 6 字节，
    // `库存·汇总` 14（4 个汉字 12 + 两字节的 `·` 2）——按字符数写的话这里会短 3。
    expect(encodeDataset(frames).length).toBe(8 + (2 + 6 + 4 + cubeBytes().length) + (2 + 14 + 4 + empty.length))
  })

  it('装帧不是 gzip：首四字节是 `SPBN`，嗅探因此不会与旧格式撞车（gzip 恒以 `1f 8b` 开头）', () => {
    const framed = encodeDataset([{ sourceId: 'a', bytes: cubeBytes() }])
    expect([...framed.subarray(0, 4)]).toEqual([0x53, 0x50, 0x42, 0x4e])
    expect([...cubeBytes().subarray(0, 2)]).toEqual([0x1f, 0x8b])
  })

  it('旧格式（裸 cube）照样读得出：认不出 magic 就装成 `fallbackId` 那一份', async () => {
    const got = readDataset(cubeBytes(), '数据')
    expect(got).toHaveLength(1)
    expect(got[0].sourceId).toBe('数据')
    expect(Buffer.from(got[0].bytes).equals(Buffer.from(cubeBytes()))).toBe(true)

    const opened = await openDataset(cubeBytes(), '数据')
    expect(opened[0].hash).toBe(CUBE_SAMPLE.dataHash)
    expect(opened[0].header).toEqual(header)
  })

  it('N==1 落盘的就是裸 cube——**存量 `.dataset` 一个都不用迁移**，全押在这条上', async () => {
    // 写入侧 N==1 时压根不调 `encodeDataset`（见 agent-runner.materializeCube）：落盘字节
    // 与今天逐位相同。这里把那条约定钉死——加了装帧就该当场红，而不是等到用户重开老报表
    // 才发现绑定的哈希对不上、整份退回现场查询。
    const bytes = cubeBytes()
    const opened = await openDataset(bytes, '数据')
    expect(opened[0].hash).toBe(CUBE_SAMPLE.dataHash)
    // 反过来说：拿容器去喂旧的单份读取路径也是错的（它没有 `dataHash` 可比），
    // 所以「哪边用哪个入口」不是风格问题，而是这两条断言之间的差。
    const { header: h, cols } = await openCubeFile(bytes)
    const plain = CUBE_SAMPLE.cases.find(
      (c) => c.cid === 'c_1' && Object.keys(c.selection).length === 0 && !('drill' in c),
    )!
    expect(reduceComponent(h, cols, 'c_1')).toEqual(plain.rows)
  })

  it('多份 cube 各解各的、各算各的哈希——id 不会串到隔壁那份上', async () => {
    const e = gz(emptyCube().bytes)
    const got = await openDataset(
      encodeDataset([{ sourceId: '有数据的', bytes: cubeBytes() }, { sourceId: '空的', bytes: e }]),
      '不该用到',
    )
    expect(got.map((c) => c.sourceId)).toEqual(['有数据的', '空的'])
    expect(got[0].hash).toBe(CUBE_SAMPLE.dataHash)
    expect(got[0].cols.rowCount).toBe(CUBE_SAMPLE.rowCount)
    expect(got[1].cols.rowCount).toBe(0)
    // 哈希是逐份算的（解压后的明文），不是算在整份容器上——否则每份都对不上自己的 `dataHash`
    expect(got[1].hash).not.toBe(got[0].hash)
  })

  it('零行的结果不是「没有这个组件」：列仍在，行数是 0', () => {
    const { header: h, cols } = decodeCube(emptyCube().bytes)
    expect(reduceComponent(h, cols, 'c_1')).toEqual([])
    // 这条区分是导出侧「无匹配数据」显式态的依据：`null` = 定义改过、cube 没跟上（要重算），
    // 而 `rows: []` = 这个组件有视图、只是当前选择下没数据。
    expect(cubeValuesFor(h, cols, 'c_1')).toEqual({
      ok: true, columns: [{ name: '地区', role: 'dimension' }, { name: '销售额', role: 'measure' }], rows: [], rowCount: 0,
    })
    expect(cubeValuesFor(h, cols, 'c_404')).toBeNull()
  })

  it('容器再编码一遍还是同一串字节（往返可重入，哈希才有意义）', () => {
    const once = encodeDataset([{ sourceId: '数据', bytes: cubeBytes() }])
    const twice = encodeDataset(readDataset(once, 'x'))
    expect(Buffer.from(twice).equals(Buffer.from(once))).toBe(true)
  })
})

describe('bytesToBase64（落盘那一头要它）', () => {
  it('与 `base64ToBytes` 互为逆，且对得上 Buffer 的标准编码', () => {
    const bytes = cubeBytes()
    expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'))
    expect(Buffer.from(base64ToBytes(bytesToBase64(bytes))).equals(Buffer.from(bytes))).toBe(true)
  })

  it('跨过 0x8000 的分块边界也不炸（一次 `fromCharCode(...)` 会爆参数个数上限）', () => {
    const big = new Uint8Array(0x8000 * 2 + 7)
    for (let i = 0; i < big.length; i += 1) big[i] = i % 251
    expect(bytesToBase64(big)).toBe(Buffer.from(big).toString('base64'))
  })
})

describe('明细卡在产物里随筛选重算（§22.4）', () => {
  /** 一张明细表的结果：列清单就是作者的 `query.dimensions`（别名即列名），行是原值。
   *  真实那份（`会话 10/新建报表.json` 的 c_3）就是这个形状。
   *  `limit` 是**必带**的：`query_dsl` 会把它原样带回来存进快照（真产物上量到的是 `limit: 100`），
   *  而「这批行全不全」只认它（边界④）。这里 4 行 < 100 ⇒ 全量。 */
  const DETAIL = {
    ok: true,
    limit: 100,
    columns: [{ name: '客户地区' }, { name: '订单编号' }, { name: '销售日期' }],
    rows: [
      ['华东', 'A-1', '2026-01-05'],
      ['华南', 'A-2', '2026-01-06'],
      ['华东', 'A-3', '2026-02-07'],
      ['华南', 'A-4', '2026-03-08'],
    ],
  }
  const F = [
    { id: 'f_1', field: '客户地区', control: 'select' },
    { id: 'f_2', field: '销售日期', control: 'date' },
  ]
  const ids = (rows: unknown[][] | null) => rows?.map((r) => r[1]) ?? null

  it('作者没写 `default`（大多数报表）：导出嵌进来的就是全量，读者选什么都能滤',
    () => {
      // 这一条是那条「假数」的反面：导出那一刻没选 ⇒ 嵌进来的是全部行 ⇒ 读者的选择一定是它的收窄
      expect(ids(detailRows(DETAIL, F, { f_1: ['华南'] }, {}))).toEqual(['A-2', 'A-4'])
      expect(ids(detailRows(DETAIL, F, { f_1: ['华东', '华南'] }, {}))).toEqual(['A-1', 'A-2', 'A-3', 'A-4'])
    })

  it('**读者换了一个取值、而它不在导出那一份里 → 整条不吃**（否则会报「华南没有订单」）', () => {
    // 作者把默认值设成华东：嵌进去的行只有华东那两行。读者点华南时，拿那两行去滤只会得到 0 行
    // ——而华南不是没有数据。宁可这一条不吃（卡片停在导出时那批行），也不要报一个假数。
    const baked = { f_1: ['华东'] }
    expect(detailRows(DETAIL, F, { f_1: ['华南'] }, baked)).toBeNull()
    // 在默认值**之内**收窄是算数的：这是最常见的那一下
    expect(ids(detailRows(DETAIL, F, { f_1: ['华东'] }, baked))).toEqual(['A-1', 'A-3'])
  })

  it('读者**清空**了筛选器 → 他要「全部」，而嵌进来的只是一部分 → 也不算收窄', () => {
    expect(detailRows(DETAIL, F, { f_1: [] }, { f_1: ['华东'] })).toBeNull()
    // 空串/`null` 与空数组同一条（`allowMask` 那句「空选择 = 全部」）
    expect(detailRows(DETAIL, F, { f_1: [''] }, { f_1: ['华东'] })).toBeNull()
  })

  it('日期按**天**比（前 10 个字符），单日期就是两端同一个值', () => {
    // 与 `allowMask` 逐字同款：字典里是 `2026-01-05T00:00:00`、控件给的是 `2026-01-05`，
    // 不截就一个也命中不了
    const withTime = { ...DETAIL, rows: [['华东', 'A-1', '2026-01-05T00:00:00'], ['华南', 'A-2', '2026-02-06T09:30:00']] }
    expect(ids(detailRows(withTime, F, { f_2: ['2026-01-05'] }, {}))).toEqual(['A-1'])
  })

  it('区间两端各管一边，只给一端就是开着的口', () => {
    const R = [{ id: 'f_3', field: '销售日期', control: 'dateRange' }]
    expect(ids(detailRows(DETAIL, R, { f_3: ['2026-01-06', '2026-02-07'] }, {}))).toEqual(['A-2', 'A-3'])
    expect(ids(detailRows(DETAIL, R, { f_3: ['2026-02-01', ''] }, {}))).toEqual(['A-3', 'A-4'])
    expect(ids(detailRows(DETAIL, R, { f_3: ['', '2026-01-06'] }, {}))).toEqual(['A-1', 'A-2'])
  })

  it('读者把区间**收窄**算数、把区间**放宽**不算数（同一把「是不是收窄」的尺子）', () => {
    const R = [{ id: 'f_3', field: '销售日期', control: 'dateRange' }]
    const baked = { f_3: ['2026-01-06', '2026-02-07'] }
    expect(ids(detailRows(DETAIL, R, { f_3: ['2026-01-06', '2026-01-06'] }, baked))).toEqual(['A-2'])
    expect(detailRows(DETAIL, R, { f_3: ['2026-01-01', '2026-03-31'] }, baked)).toBeNull()
    // 一端放开（`''` = 不设限）也是放宽
    expect(detailRows(DETAIL, R, { f_3: ['2026-01-06', ''] }, baked)).toBeNull()
  })

  it('字段**不在明细的列清单里** → 这一条吃不了（唯一允许继续冻结的场合）', () => {
    const G = [{ id: 'f_9', field: '销售员', control: 'select' }]
    expect(detailRows(DETAIL, G, { f_9: ['张三'] }, {})).toBeNull()
    // 一条吃不了、另一条吃得了：只按吃得了的那条滤，不是整格放弃
    expect(ids(detailRows(DETAIL, [...G, ...F], { f_9: ['张三'], f_1: ['华东'] }, {}))).toEqual(['A-1', 'A-3'])
  })

  it('多条之间是 `AND`；一条都不进谓词时回 `null`（调用方据此整格不动）', () => {
    expect(ids(detailRows(DETAIL, F, { f_1: ['华东'], f_2: ['2026-01-05'] }, {}))).toEqual(['A-1'])
    expect(ids(detailRows(DETAIL, F, { f_1: ['华东'], f_2: ['2026-03-08'] }, {}))).toEqual([])
    expect(detailRows(DETAIL, F, {}, {})).toBeNull()
    expect(detailRows(DETAIL, F, undefined, undefined)).toBeNull()
    // 「有值但都没进谓词」与「一条都没选」同样回 `null`：两条都不该动那一格
    expect(detailRows(DETAIL, F, { f_1: [] }, {})).toBeNull()
  })

  it('比较口径与 cube 那条同一把尺子：`1` 与 `"1"` 命中、`null` 不比', () => {
    const D = { ok: true, columns: [{ name: '数量' }], rows: [[1], ['1'], [null], [2]] }
    const Q = [{ id: 'q', field: '数量', control: 'select' }]
    // `String(值)` 精确相等，字典那一头也是同一句（`allowMask` 的 `seen[String(v)]`）
    expect(detailRows(D, Q, { q: ['1'] }, {})).toHaveLength(2)
    // NULL 一格都不命中：`String(null)` 是 `"null"`，拿它去比等于凭一个假的字面量命中
    expect(detailRows(D, Q, { q: [null] }, {})).toBeNull()
    expect(detailRows(D, Q, { q: ['null'] }, {})).toHaveLength(1)
  })

  it('抠出来的源码能脱离模块单独跑（导出就是把它整段内联进 HTML）', () => {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const standalone = new Function(`return (${detailRows.toString()})`)() as typeof detailRows
    expect(ids(standalone(DETAIL, F, { f_1: ['华东'] }, {}))).toEqual(['A-1', 'A-3'])
    const src = detailRows.toString()
    expect(src).not.toMatch(/\bimport\b/)
    expect(src).not.toMatch(/\bexport\b/)
  })

  it('**边界④**：快照取满了 `limit`（= top-N 截断）时，0 行证不了「没有」→ 整条不吃', () => {
    // 真报表上量到的就是这个形状：`limit=100`、首屏正好 100 行。读者从下拉里挑一个**不在那 100 行
    // 里**的订单编号（那串值来自筛选器自己的字典，即数据集里确实有它），产物若照滤不误就会印
    // 「无匹配数据」——一句关于**整个数据集**的断言，而手上只有 100 行。
    const 截断 = { ...DETAIL, limit: 4 }
    expect(ids(detailRows(截断, F, { f_1: ['华北'] }, {}))).toBeNull()
    // 滤得出行的那一拨照旧算数：`limit` 顶不顶满与「这一拨是不是收窄」是两件事
    expect(ids(detailRows(截断, F, { f_1: ['华东'] }, {}))).toEqual(['A-1', 'A-3'])
    // 同一份快照，把 `limit` 抬到 100（= 没取满 ⇒ 全量）⇒ 同一个选择就敢下断言了
    expect(ids(detailRows(DETAIL, F, { f_1: ['华北'] }, {}))).toEqual([])
  })

  it('**没有 `limit` 这个证据**（手工造的快照）→ 与证不了同等处置，不下断言', () => {
    const 无据 = { ok: true, columns: DETAIL.columns, rows: DETAIL.rows }
    expect(ids(detailRows(无据, F, { f_1: ['华北'] }, {}))).toBeNull()
    expect(ids(detailRows(无据, F, { f_1: ['华东'] }, {}))).toEqual(['A-1', 'A-3'])
  })
})

// ---------------------------------------------------------------------------
// 指标筛选器（§22.5）：读者拨的门槛怎么从「一个数」变成「筛过的行」
// ---------------------------------------------------------------------------

/** 这一组钉的是**那道逐卡的闸**：门槛只该落在「这张卡的视图真的在算这个指标」的卡上。
 *
 *  为什么必须有这道闸：报表级的筛选器是**按源**作用的，而同一份源上的两张卡可以有完全不同的
 *  指标（一张按「销售额」分组、另一张按「记录数」分组）。少了它，「销售额不低于 100 万」这条
 *  会去名字对不上的那张卡上找一列叫「销售额」的度量——找不到就什么都不做（那还好），
 *  找到了（另一张卡恰好也叫「销售额」但口径不同）就是**一张与读者所拨无关的卡被筛了**。 */
describe('measureHavingOf（读者拨的数 → 一条 having）', () => {
  const SEL = { f_8: 1000000 }

  it('本卡的 `measures` 里没有这个指标 → 一条都不发', () => {
    const F = [{ id: 'f_8', field: '销售额', control: 'number' }]
    expect(measureHavingOf(F, SEL, ['记录数', '均价'])).toEqual([])
    expect(measureHavingOf(F, SEL, ['销售额'])).toEqual([{ measure: '销售额', op: '>=', value: 1000000 }])
  })

  it('`measures` 缺席（视图还没到）→ 一条都不发，不是「发一条无主的」', () => {
    const F = [{ id: 'f_8', field: '销售额', control: 'number' }]
    expect(measureHavingOf(F, SEL, undefined)).toEqual([])
    // 同理：这份报表根本没有指标筛选器时也是空（`paintCard` 每次重画都走这一句）
    expect(measureHavingOf(undefined, SEL, ['销售额'])).toEqual([])
  })

  it('空值 / 空串 / 非数 → 不发这条（「框里空着」= 全部）', () => {
    const F = [{ id: 'f_8', field: '销售额', control: 'number' }]
    for (const v of [undefined, null, '', 'abc']) {
      expect(measureHavingOf(F, { f_8: v }, ['销售额'])).toEqual([])
    }
    // `0` 相反：它是一个真取值
    expect(measureHavingOf(F, { f_8: 0 }, ['销售额'])).toEqual([{ measure: '销售额', op: '>=', value: 0 }])
  })

  it('选择被包成数组时**拆第一个**（`selectionOf` 对每种控件一律包数组）', () => {
    const F = [{ id: 'f_8', field: '销售额', control: 'number' }]
    expect(measureHavingOf(F, { f_8: [500] }, ['销售额'])).toEqual([{ measure: '销售额', op: '>=', value: 500 }])
  })

  it('没写 `op` 的按 `>=`；写了的照读（**产物里那个符号与这里必须是同一个**）', () => {
    expect(measureHavingOf([{ id: 'f_8', field: '销售额', control: 'number' }], SEL, ['销售额'])[0].op).toBe('>=')
    expect(measureHavingOf([{ id: 'f_8', field: '销售额', control: 'number', op: '<' }], SEL, ['销售额'])[0].op).toBe('<')
  })

  it('维度那一档混在里面照样跳过（它走 `WHERE`，不在这条路上）', () => {
    const F = [
      { id: 'f_1', field: '地区', control: 'select' },
      { id: 'f_8', field: '销售额', control: 'number' },
    ]
    expect(measureHavingOf(F, { f_1: '华东', f_8: 100 }, ['销售额'])).toEqual([{ measure: '销售额', op: '>=', value: 100 }])
  })

  it('**产物烘的那份投影（没有 `control` 这一位）照样认**——这一条是真机走查抓到的缺陷的回填', () => {
    // 2026-09-27 真机走查第二面：产物里控件在、作者的值在、`MFILTERS` 也在，读者拨了却一个人
    // 也不动。根因是**两条路的形状不同**——`measureFilterDefsOf` 烘出来的是 `{id, field, op}`
    // 的投影（生成期已经按 `control === 'number'` 筛过），里面根本没有 `control` 那一格，
    // 而这里从前拿 `f.control !== 'number'` 去问它 ⇒ 答案恒为「跳过」⇒ 门槛一条都不生效。
    // 上游那条 MFILTERS 判据只钉「定义烘进去了没有」，钉不到「运行时认得它吗」，所以漏了过去。
    // （真的接一头烘、一头认的那条判据在 `report-export.spec.ts`，那两份才是同一件事的两头。）
    const 投影 = [{ id: 'f_8', field: '销售额', op: '>' as const }]
    expect(measureHavingOf(投影, SEL, ['销售额'])).toEqual([{ measure: '销售额', op: '>', value: 1000000 }])
    // 反过来：**真带 `control` 的**照样按那一位判，维度档不会被误放行
    expect(measureHavingOf([{ id: 'f_8', field: '销售额', control: 'select' }], SEL, ['销售额'])).toEqual([])
  })
})

describe('withMeasureFilters（把门槛并进视图）', () => {
  const F = [{ id: 'f_8', field: '销售金额合计', control: 'number' as const, op: '>=' as const }]

  it('一条都没拨时回**同一个对象**（不是拷贝）——`paintCard` 每次重画都要走这一句', async () => {
    const { header: h } = await openCubeFile(b64(CUBE_SAMPLE.data))
    expect(withMeasureFilters(h, 'c_1', F, {})).toBe(h)
    expect(withMeasureFilters(h, 'c_1', F, { f_8: '' })).toBe(h)
    expect(withMeasureFilters(h, 'c_1', undefined, { f_8: 1 })).toBe(h)
    // 视图名对不上（画布上那张卡不在这一份 cube 里）也原样回传
    expect(withMeasureFilters(h, 'c_99', F, { f_8: 1 })).toBe(h)
  })

  it('拨了之后**返回新对象**，原来那份 `having` 一个字不动', async () => {
    const { header: h } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const before = h.components.c_1.having
    const next = withMeasureFilters(h, 'c_1', F, { f_8: 1 })
    expect(next).not.toBe(h)
    expect(h.components.c_1.having).toBe(before)
    expect(next.components.c_1.having).toContainEqual({ measure: '销售金额合计', op: '>=', value: 1 })
  })

  it('**两条路给出同一份行**：`cubeValuesFor` 的第 6 个入参 == 先过 `withMeasureFilters`', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const base = cubeValuesFor(h, cols, 'c_1')!
    const mi = base.columns.findIndex((c) => c.name === '销售金额合计')
    // 阈值**算出来**（取现有值的中位数），不写死：fixture 换了数这条也不会变成假绿
    const cut = (base.rows.map((r) => r[mi]) as number[]).slice().sort((a, b) => a - b)[Math.floor(base.rows.length / 2)]
    const sel = { f_8: cut }
    const viaArg = cubeValuesFor(h, cols, 'c_1', sel, undefined, F)!
    const viaHeader = cubeValuesFor(withMeasureFilters(h, 'c_1', F, sel), cols, 'c_1')!
    expect(viaArg.rows).toEqual(viaHeader.rows)
    // 门槛真的筛掉了东西（否则上面那条相等是白等的）
    expect(viaArg.rows.length).toBeLessThan(base.rows.length)
    expect(viaArg.rows.length).toBeGreaterThan(0)
    // 且剩下的每一行都过得了这条门槛
    for (const r of viaArg.rows) expect(r[mi] as number).toBeGreaterThanOrEqual(cut)
  })

  it('**兄弟量相对全量**：合计那一份把 `having` 整个丢掉（四个旁路归并的共同口径）', async () => {
    const { header: h, cols } = await openCubeFile(b64(CUBE_SAMPLE.data))
    const whole = cubeTotalsFor(reduceComponent, h, cols, 'c_1')
    // 门槛拨到天上，主归并一行都不剩；合计那一份**照旧是全量那一行**——它压根不拷 `having`
    // （`cubeTotalsFor` 重建视图时只带 dims/dimNames/measures/trees/static/sort/limit/drill）。
    // 这正是「不能给开着合计的卡配指标筛选器」那条硬错误（`MEASURE_FILTER_WITH_TOTALS`）的
    // 由来：作者的 `having` 与它同病（`HAVING_WITH_TOTALS`），而两处都在 schema 那一层拦住，
    // 因为一边筛一边不筛才是真正看不出来的那种错（合计与明细对不上，两个数都像模像样）。
    //
    // 读者拨的门槛同样到不了这里：`paintCard` 把**原来的** `cube.header` 递给四个派生量，
    // 并过的那一份只喂主归并。一张开了占比的指标卡，分母被读者那道门槛动过就不再是占比了。
    const filtered = withMeasureFilters(h, 'c_1', F, { f_8: 1e12 })
    expect(cubeValuesFor(filtered, cols, 'c_1')!.rows).toEqual([])
    expect(cubeTotalsFor(reduceComponent, filtered, cols, 'c_1')).toEqual(whole)
  })
})

/** 查库那条**回落路**上的门槛（设计器在有未保存改动时走它）。
 *
 *  那条 SQL 里压根没有 `HAVING`（`query_dsl.plan` 不认识 `having`，传过去是被静默忽略的），
 *  所以只能在回来的行上过一遍。这一组钉的是它**只动行的部分**，以及「本卡没有这个度量时原样放过」。 */
describe('applyMeasureHaving（回落路上按行过一遍门槛）', () => {
  const RES = {
    ok: true as const,
    columns: [{ name: '区域' }, { name: '销售额' }],
    rows: [['华东', 600], ['华南', 500], ['西南', null], ['华北', '不适用']] as unknown[][],
  }
  const H = [{ measure: '销售额', op: '>=' as const, value: 500 }]

  it('按算子筛行，`columns` 与其余字段原样带过去', () => {
    const got = applyMeasureHaving(RES, H)
    expect(got.rows).toEqual([['华东', 600], ['华南', 500]])
    expect(got.columns).toBe(RES.columns)
    expect(got.ok).toBe(true)
  })

  it('**非数值的格子一条算子都不满足**（与 `havingHolds` 那一句 `typeof value !== "number"` 同源）', () => {
    // 少了这一条，`!=` 就会把「没有数」的那些组留下来——而它们恰恰是最该被排除的。
    expect(applyMeasureHaving(RES, [{ measure: '销售额', op: '!=', value: 600 }]).rows).toEqual([['华南', 500]])
  })

  it('度量列找不到 → **原样回同一个对象**（一条在本卡不适用的门槛不该把整张卡筛空）', () => {
    expect(applyMeasureHaving(RES, [{ measure: '没有这个指标', op: '>', value: 0 }])).toBe(RES)
  })

  it('没给门槛（空数组 / undefined）→ 同一个对象', () => {
    expect(applyMeasureHaving(RES, [])).toBe(RES)
    expect(applyMeasureHaving(RES, undefined)).toBe(RES)
  })
})

