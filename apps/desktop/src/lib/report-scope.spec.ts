/** 生成期裁份的单测（`docs/REPORT-CAPABILITY-GAPS-PLAN.md` §7 E1a.1）。
 *
 *  这里钉的是**模块自己的承诺**：切完的东西对得上、悬空引用清干净了、哈希跟着新内容走、
 *  以及最重要的一条——**没裁掉东西时一个字节都不改**（判据 3′ 那一族金标的立身之本）。
 *  产物那一级的判据（裁掉的页在源码里搜不到、cube 列不在文件里）在 `report-export.spec.ts`。
 */
import { describe, expect, it } from 'vitest'
import { gzipSync } from 'node:zlib'
import { base64ToBytes, bytesToBase64, cubeHash, decodeCube, gunzip, type CubeHeader } from './report-dataset'
import { scopeArtifact, scopeReportDoc, scopeValues } from './report-scope'
import type { ReportCubeEmbed, SnapshotValues } from './report-export'
import type { CellValues } from './report-chart'
import type { DatasetQueryResult, ReportComponent, ReportDoc } from './office-client'

const RESULT: DatasetQueryResult = {
  ok: true,
  columns: [{ name: '区域', role: 'dimension' }, { name: '金额', role: 'measure' }],
  rows: [['华东', 600]],
  rowCount: 1,
}

function card(id: string, extra: Partial<ReportComponent> = {}): ReportComponent {
  return {
    id,
    type: 'chart',
    layout: { x: 0, y: 0, w: 6, h: 4 },
    // `source` 在 `data` 上、**不在 `query` 里**（缺省 = 第一份源，见 `ReportComponent`）
    data: { query: { dimensions: ['区域'], measures: ['金额'] }, source: '销售' },
    ...extra,
  } as ReportComponent
}

/** 两页的报表：p1 有 c1/c2，p2 有 c3/c4，另有一页视图 `v1`（c1 的阶梯指着它）。 */
function doc(): ReportDoc {
  return {
    version: '1.0',
    report: { name: '销售月报' },
    dataSources: [
      { id: '销售', datasetId: 'ds-1', dataHash: 'sha256:旧' },
      { id: '库存', datasetId: 'ds-2', dataHash: 'sha256:旧' },
    ],
    dataHash: 'sha256:旧',
    pages: [
      { id: 'p1', title: '经营概览', components: [card('c1', { drill: { steps: [{ from: '区域', to: '城市' }, { from: '城市', view: 'v1', how: '抽屉' }] } }), card('c2')] },
      { id: 'p2', title: '库存明细', components: [card('c3'), card('c4')] },
      { id: 'v1', title: '城市视图', drillView: true, components: [card('c5')] },
    ],
  } as unknown as ReportDoc
}

/** 手搓一份最小 cube payload（`u32 头长 | 头 JSON | 行块`），与 `report-dataset.spec.ts` 里那份
 *  同一个写法：格式的权威口径由那边「sidecar 真吐的字节」那条 fixture 钉着，这里只要一份**能解**的。 */
function payload(components: string[]): Uint8Array {
  const header: CubeHeader = {
    v: 1,
    sheet: 's',
    rowCount: 2,
    grain: [{ name: '区域', type: 'string', dict: ['华东', '华南'] }],
    prims: [{ id: 'p0', kind: 'sum', sql: null, grain: null }],
    filterGrain: {},
    components: Object.fromEntries(
      components.map((id) => [id, { dims: [0], dimNames: ['区域'], measures: ['金额'], trees: [{ prim: 'p0' }], static: {}, sort: [], limit: 100 }]),
    ),
  }
  const hb = Buffer.from(JSON.stringify(header), 'utf8')
  const head = Buffer.alloc(4)
  head.writeUInt32LE(hb.length, 0)
  const grain = Buffer.alloc(2)
  grain.writeUInt8(0, 0)
  grain.writeUInt8(1, 1)
  const prims = Buffer.alloc(16)
  prims.writeDoubleLE(600, 0)
  prims.writeDoubleLE(900, 8)
  return new Uint8Array(Buffer.concat([head, hb, grain, prims]))
}

/** 一份已内嵌形态的 cube：`data` 是 `base64(gzip(明文))`，`header` 是解出来的头部。 */
function embed(sourceId: string, components: string[]): ReportCubeEmbed {
  const plain = payload(components)
  const header = decodeCube(plain).header
  const bytes = new Uint8Array(gzipSync(plain, { level: 9 }))
  return { sourceId, data: bytesToBase64(bytes), header }
}

const VALUES = (): SnapshotValues => ({
  c1: RESULT as CellValues,
  c2: RESULT as CellValues,
  c3: RESULT as CellValues,
  c4: RESULT as CellValues,
  c5: RESULT as CellValues,
})

const hashesOf = (cubes: readonly ReportCubeEmbed[]): Promise<Record<string, string>> =>
  Promise.all(
    cubes.map(async (c) => [c.sourceId, await cubeHash(await gunzip(base64ToBytes(c.data)))] as const),
  ).then(Object.fromEntries)

describe('scopeReportDoc：没裁掉东西 = 一个字都不改', () => {
  it('不给 scope / 给空对象 → 同一个引用', () => {
    const d = doc()
    for (const scope of [undefined, {}, { pages: undefined, components: undefined }]) {
      const got = scopeReportDoc(d, scope)
      expect(got.doc).toBe(d)
      expect(got.scoped).toBe(false)
      expect([...got.kept].sort()).toEqual(['c1', 'c2', 'c3', 'c4', 'c5'])
    }
  })

  it('勾满（页与卡一个不落）→ 同一个引用，且不算裁过', () => {
    const d = doc()
    const got = scopeReportDoc(d, { pages: ['p1', 'p2', 'v1'], components: ['c1', 'c2', 'c3', 'c4', 'c5'] })
    expect(got.doc).toBe(d)
    expect(got.scoped).toBe(false)
  })

  it('名单里写了不存在的 id 不报错：按「没勾」处理，只会更少不会更多', () => {
    const got = scopeReportDoc(doc(), { pages: ['p1', '没这页'], components: ['c1', '没这卡'] })
    expect(got.scoped).toBe(true)
    expect(got.doc.pages?.map((p) => p.id)).toEqual(['p1'])
    expect(got.doc.pages?.[0].components.map((c) => c.id)).toEqual(['c1'])
  })
})

describe('scopeReportDoc：切页 / 切卡', () => {
  it('裁掉一页 → 那一页的标题与卡片**在文档里搜不到**', () => {
    const got = scopeReportDoc(doc(), { pages: ['p1', 'v1'], components: ['c1', 'c2', 'c5'] })
    const json = JSON.stringify(got.doc)
    expect(json).not.toContain('库存明细')
    expect(json).not.toContain('"c3"')
    expect(json).not.toContain('"c4"')
    // 留下的照旧
    expect(got.doc.pages?.map((p) => p.id)).toEqual(['p1', 'v1'])
  })

  it('页留着、卡裁光 = 一张空页（他确实留了这一页，不替他去消页）', () => {
    const got = scopeReportDoc(doc(), { components: ['c1'] })
    expect(got.doc.pages?.map((p) => p.id)).toEqual(['p1', 'p2', 'v1'])
    expect(got.doc.pages?.find((p) => p.id === 'p2')?.components).toEqual([])
  })

  it('两道过滤是**交集**：页没留，它上面的卡留着也不进', () => {
    const got = scopeReportDoc(doc(), { pages: ['p2'], components: ['c1', 'c2', 'c3'] })
    expect(got.doc.pages?.map((p) => p.id)).toEqual(['p2'])
    expect(got.doc.pages?.[0].components.map((c) => c.id)).toEqual(['c3'])
    expect([...got.kept].sort()).toEqual(['c3'])
  })

  it('没碰过的页保持**原引用**（copy-on-write）', () => {
    const d = doc()
    const got = scopeReportDoc(d, { components: ['c1', 'c2', 'c3', 'c4'] })
    expect(got.doc.pages?.find((p) => p.id === 'p2')).toBe(d.pages[1])
  })
})

describe('scopeReportDoc：悬空引用清理', () => {
  it('阶梯指着的视图页被裁掉 → `view` 键跟着走，**步数不变**', () => {
    const got = scopeReportDoc(doc(), { pages: ['p1', 'p2'], components: ['c1', 'c2', 'c3', 'c4'] })
    const c1 = got.doc.pages?.[0].components.find((c) => c.id === 'c1')
    const steps = c1?.drill?.steps ?? []
    expect(steps).toHaveLength(2)
    expect(steps[0]).toEqual({ from: '区域', to: '城市' })
    // 链尾步没了视图 = 定义里本来就允许的「死格子」，而不是把这一步删掉（删了链就断了）
    expect(steps[1]).toEqual({ from: '城市', how: '抽屉' })
    expect('view' in steps[1]).toBe(false)
  })

  it('视图页留着时那个引用**一个字都不动**', () => {
    const d = doc()
    const got = scopeReportDoc(d, { components: ['c1', 'c2', 'c5'] })
    expect(got.doc.pages?.[0].components.find((c) => c.id === 'c1')).toBe(d.pages[0].components[0])
  })

  it('旧写法的 `members`：裁掉的那几张摘掉，一张不剩就把键删掉', () => {
    const d = doc()
    d.pages[0].components[0].drill = { steps: [{ from: '区域', to: '城市' }, { from: '城市', members: ['c2', 'c5'] }, { from: '城市', members: ['c5'] }] }
    const got = scopeReportDoc(d, { pages: ['p1', 'p2'], components: ['c1', 'c2', 'c3', 'c4'] })
    const steps = got.doc.pages?.[0].components[0].drill?.steps ?? []
    // c5 在视图页 v1 上，而这一趟把 v1 裁掉了 → 它从 members 里消失
    expect(steps[1]).toEqual({ from: '城市', members: ['c2'] })
    expect(steps[2]).toEqual({ from: '城市' })
  })

  it('没有阶梯的卡片保持原引用（哪怕同页有卡片被裁）', () => {
    const d = doc()
    const got = scopeReportDoc(d, { components: ['c1', 'c2', 'c3', 'c4'] })
    const page = got.doc.pages?.[0]
    expect(page?.components.find((c) => c.id === 'c2')).toBe(d.pages[0].components[1])
  })
})

describe('scopeValues：值只留活下来的卡片', () => {
  it('被裁卡片的数字不留在产物里', () => {
    const got = scopeValues(VALUES(), new Set(['c1', 'c3']))
    expect(Object.keys(got).sort()).toEqual(['c1', 'c3'])
  })
})

describe('scopeArtifact：cube 逐源切、哈希跟着新内容走', () => {
  const input = () => ({
    doc: doc(),
    values: VALUES(),
    cubes: [embed('销售', ['c1', 'c2']), embed('库存', ['c3', 'c4'])],
  })

  it('整份裁掉的那一份源：cube 不进文件、`dataHash` 摘掉，源本身留着', async () => {
    // 只留 p1 的两张卡（都打在「销售」上）→「库存」那份 cube 一个组件都没留下
    const got = await scopeArtifact(input(), { pages: ['p1'], components: ['c1', 'c2'] })
    expect(got.cubes.map((c) => c.sourceId)).toEqual(['销售'])
    expect(got.doc.dataSources?.find((s) => s.id === '库存')).toEqual({ id: '库存', datasetId: 'ds-2' })
    // 两份源仍然都在（`data.source` 缺省 = 第一份源，摘掉首源会换口径）
    expect(got.doc.dataSources).toHaveLength(2)
  })

  it('部分裁掉：行一个位都不动，只少了那几个视图；哈希 = 新内容的哈希', async () => {
    const before = input()
    const plainBefore = await gunzip(base64ToBytes(before.cubes[0].data))
    const got = await scopeArtifact(before, { pages: ['p1', 'p2', 'v1'], components: ['c1', 'c5'] })
    const cube = got.cubes.find((c) => c.sourceId === '销售')
    expect(cube).toBeDefined()
    const plain = await gunzip(base64ToBytes(cube!.data))
    const decoded = decodeCube(plain)
    expect(Object.keys(decoded.header.components)).toEqual(['c1'])
    // 行的布局由 grain / prims / rowCount 定，与 components 无关：这三样逐位相同
    expect(decoded.header.rowCount).toBe(2)
    expect(decoded.cols.grain).toEqual(decodeCube(plainBefore).cols.grain)
    expect(decoded.cols.prims).toEqual(decodeCube(plainBefore).cols.prims)
    expect(cube!.header.components).toEqual(decoded.header.components)
    // `dataHash` 与**裁后**的那份内容对得上（对不上的话，产物里那句话就是假的）
    const hashes = await hashesOf(got.cubes)
    expect(got.doc.dataSources?.find((s) => s.id === '销售')?.dataHash).toBe(hashes['销售'])
    expect(hashes['销售']).not.toBe('sha256:旧')
  })

  it('单源时顶层 `dataHash` 跟着写（与落盘那一关同一条规矩）', async () => {
    const d = doc()
    d.dataSources = [{ id: '销售', datasetId: 'ds-1', dataHash: 'sha256:旧' }]
    const got = await scopeArtifact({ doc: d, values: VALUES(), cubes: [embed('销售', ['c1', 'c2'])] }, { components: ['c1'] })
    expect(got.doc.dataSources?.[0].dataHash).toBe((await hashesOf(got.cubes))['销售'])
    expect(got.doc.dataHash).toBe(got.doc.dataSources?.[0].dataHash)
  })

  it('一份都没裁到的源：cube 与文档都**保持原引用**', async () => {
    const before = input()
    const got = await scopeArtifact(before, { components: ['c1', 'c2', 'c3', 'c4'] })
    // 「库存」那份没被裁到 → 原样带着（连字节都没重压一遍）
    expect(got.cubes.find((c) => c.sourceId === '库存')).toBe(before.cubes[1])
    expect(got.doc.dataSources?.[0].dataHash).toBe('sha256:旧')
  })

  it('没裁掉任何东西：三样都是入参本身（产物逐字节不变的根据）', async () => {
    const before = input()
    const got = await scopeArtifact(before, { pages: ['p1', 'p2', 'v1'], components: ['c1', 'c2', 'c3', 'c4', 'c5'] })
    expect(got.scoped).toBe(false)
    expect(got.doc).toBe(before.doc)
    expect(got.values).toBe(before.values)
    expect(got.cubes[0]).toBe(before.cubes[0])
  })

  it('值也跟着裁（同一个入口里三样必须同进同退）', async () => {
    const got = await scopeArtifact(input(), { pages: ['p1'], components: ['c1'] })
    expect(Object.keys(got.values)).toEqual(['c1'])
    expect([...got.kept]).toEqual(['c1'])
  })
})
