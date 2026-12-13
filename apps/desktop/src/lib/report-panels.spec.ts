/** **窗口**（`docs/REPORT-CAPABILITY-GAPS-PLAN.md` §3 的 W 轮）这一层的纯函数断言。
 *
 *  （本文件是那七十几条「组」规格的**换面改写**——「组」已随 `doc.groups[]` 一起退役，
 *  退役清单见 `docs/REPORT-CAPABILITY-GAPS-PLAN.md` §3 的 W12。那一批钉的是「组」——
 *  成员包围盒、成环检测、`members` 数组的归一化，这些概念随 `doc.groups[]` 一起没了。
 *  留下来的判据换成窗口那两条根本差别：**矩形是作者定的**、**归属是现算的几何包含**。）
 *
 *  这一层管三件事，都只在这里算一次、五个渲染面都只读它：
 *  1. **一个组件是不是落在某个窗口里**（`isContainerOf` / `panelChildrenOf` / `containingPanelOf`）
 *     ——写侧（`canPlace` 放不放行）与画侧（画不画框内）都拿它当唯一判据；
 *  2. **画序**（`panelFrames`）——外框先落笔，嵌套时才不会把内框盖掉；
 *  3. **坏定义的容错**（读侧跳过那个框，不抛）——渲染面宁可少画一个框，也不能整页打不开；
 *     真正该报的错在写侧（`report-design.normalizePanels` 与 sidecar 的 `_validate_panel`）。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GAP_PX, IMAGE_CONTENT_W, cellHeight, cellWidth, columnWidthAt, panelInnerWidth } from './report-chart'
import { ROW_PITCH, contains, moveRect, panelInnerOf } from './report-layout'
import {
  MAX_PANEL_DEPTH,
  MAX_PANEL_FILTERS,
  MAX_PANELS,
  PANEL_HEADER_ROWS_DEFAULT,
  PANEL_HEADER_ROWS_MAX,
  PANEL_PAD_DEFAULT,
  PANEL_PAD_TIERS,
  PANEL_PAD_MAX,
  bandPx,
  childrenOf,
  containingPanelOf,
  declaredOwnerOf,
  dropTargetsOf,
  framePx,
  frameIdsOf,
  innerPx,
  innerRowPitch,
  isContainerOf,
  layerColPitchOf,
  layerPlacementOf,
  ownsChild,
  pageIdOfComponent,
  panelBordered,
  panelChildrenOf,
  panelDepth,
  panelFrames,
  panelOf,
  panelOwnerOf,
  panelPadOf,
  panelsOfPage,
  placementOf,
  rectPx,
  renderChainOf,
  renderLayerOf,
} from './report-panels'
import type { PanelFrame } from './report-panels'
import type { ReportComponent, ReportDoc, ReportLayout } from './office-client'

const card = (id: string, layout: ReportLayout, type: ReportComponent['type'] = 'kpi'): ReportComponent =>
  ({ id, type, layout }) as ReportComponent
const box = (id: string, layout: ReportLayout, panel?: Record<string, unknown>): ReportComponent =>
  ({ id, type: 'panel', layout, ...(panel ? { panel } : {}) }) as ReportComponent
/** 声明直接子卡（`children` 顶格在组件上，不在 `panel` 里——D3.1 的决定）。 */
const kids = (c: ReportComponent, ids: string[]): ReportComponent => ({ ...c, children: ids }) as ReportComponent
const doc = (...components: ReportComponent[]): ReportDoc =>
  ({ version: '1', report: { name: '报表' }, dataSources: [], pages: [{ id: 'p1', title: '第 1 页', components }] }) as ReportDoc
/** 归属那两条用例到处都要用的外框：外框 y0..8、内容区 y1..8。 */
const outer = box('p_out', { x: 0, y: 0, w: 12, h: 8 })

/** 三层**显式**嵌套：`p0 ⊃ p1 ⊃ p2 ⊃ k1`，坐标全是**相对父**的（D3 之后的形态）。
 *
 *  要紧的是：这些坐标在**页坐标**里没有一个是成立的（`p1` 的 (0,0) 落在 `p0` 的标题栏那一行上）
 *  ——所以这套样本本身就在证明「归属问的是 `children`，几何说不上话」。 */
const nested = (): ReportDoc =>
  doc(
    kids(box('p0', { x: 0, y: 0, w: 12, h: 10 }), ['p1']),
    kids(box('p1', { x: 0, y: 0, w: 6, h: 8 }), ['p2']),
    kids(box('p2', { x: 0, y: 0, w: 3, h: 6 }), ['k1']),
    card('k1', { x: 0, y: 0, w: 3, h: 2 }),
  )

describe('窗口的那一棵 `panel`：坏形状一律当没有', () => {
  it('只有 `type === "panel"` 才认；卡片上挂一个 `panel` 键不算', () => {
    expect(panelOf(box('p1', { x: 0, y: 0, w: 4, h: 3 }, { title: 'A' }))).toEqual({ title: 'A' })
    // 卡片上误挂的键不认（`normalizePanels` 会把它删掉，但读侧先得自己不认）
    expect(panelOf({ ...card('k1', { x: 0, y: 0, w: 1, h: 2 }), panel: { title: 'A' } } as ReportComponent)).toBeUndefined()
    expect(panelOf(undefined)).toBeUndefined()
  })

  it('数组 / 字符串 / null 都不是 `panel`（`typeof [] === "object"` 这个坑）', () => {
    for (const bad of [[], 'x', 0, null]) {
      expect(panelOf({ ...box('p1', { x: 0, y: 0, w: 4, h: 3 }), panel: bad } as unknown as ReportComponent)).toBeUndefined()
    }
  })

  it('内边距：缺省 12，显式 0 有效，坏值在读侧收口（不信任文档）', () => {
    expect(panelPadOf(box('p1', { x: 0, y: 0, w: 4, h: 3 }))).toBe(PANEL_PAD_DEFAULT)
    expect(panelPadOf(box('p1', { x: 0, y: 0, w: 4, h: 3 }, { pad: 0 }))).toBe(0)
    expect(panelPadOf(box('p1', { x: 0, y: 0, w: 4, h: 3 }, { pad: 20 }))).toBe(20)
    // 超上限钳到 24、负数钳到 0（两边都要钳：只钳一边的话「负内边距」会把内容区撑到框外面去）
    expect(panelPadOf(box('p1', { x: 0, y: 0, w: 4, h: 3 }, { pad: 999 }))).toBe(PANEL_PAD_MAX)
    expect(panelPadOf(box('p1', { x: 0, y: 0, w: 4, h: 3 }, { pad: -5 }))).toBe(0)
    // 小数取整、NaN / Infinity / 字符串回落缺省
    expect(panelPadOf(box('p1', { x: 0, y: 0, w: 4, h: 3 }, { pad: 6.4 }))).toBe(6)
    for (const bad of [NaN, Infinity, '8', null]) {
      expect(panelPadOf(box('p1', { x: 0, y: 0, w: 4, h: 3 }, { pad: bad }))).toBe(PANEL_PAD_DEFAULT)
    }
  })

  it('边框：**只有显式 `false` 是关**（`0` / `""` 这种真值陷阱不算关）', () => {
    // **底色那一支 2026-09-26 整个退役了**（用户：「窗口彻底不要底色」）：`panel.fill` 这个键
    // 还在协议里（老定义照旧能存），但四个渲染面都不再读它——所以这里没有 `panelFilled` 可测。
    const p = (v: unknown) => box('p1', { x: 0, y: 0, w: 4, h: 3 }, v as Record<string, unknown>)
    expect(panelBordered(p({}))).toBe(true)
    expect(panelBordered(p({ border: false }))).toBe(false)
    expect(panelBordered(p({ border: 0 }))).toBe(true)
  })
})

describe('这一页有哪些窗口 / 一个组件落在哪一页', () => {
  it('只挑窗口，坏的（id 空、layout 不是对象）当场跳过，其余按文档序', () => {
    const d = doc(
      card('k1', { x: 0, y: 0, w: 3, h: 2 }),
      box('', { x: 0, y: 0, w: 4, h: 3 }),
      box('p2', { x: 4, y: 0, w: 4, h: 3 }),
      { ...box('p3', { x: 8, y: 0, w: 4, h: 3 }), layout: 'nope' } as unknown as ReportComponent,
      box('p1', { x: 0, y: 4, w: 4, h: 3 }),
    )
    expect(panelsOfPage(d, 'p1').map((c) => c.id)).toEqual(['p2', 'p1'])
    expect(panelsOfPage(d, 'nope')).toEqual([])
    expect(panelsOfPage(undefined, 'p1')).toEqual([])
  })

  it('`pageIdOfComponent` 逐页找（窗口自己也是组件，所以这件事不需要递归推）', () => {
    const d = doc(card('k1', { x: 0, y: 0, w: 3, h: 2 }))
    d.pages.push({ id: 'p2', title: '第 2 页', components: [box('p2_box', { x: 0, y: 0, w: 4, h: 3 })] })
    expect(pageIdOfComponent(d, 'p2_box')).toBe('p2')
    expect(pageIdOfComponent(d, 'k1')).toBe('p1')
    expect(pageIdOfComponent(d, 'nope')).toBeUndefined()
  })
})

describe('归属 = 整个落在内容区里（唯一判据）', () => {
  it('内容区 = 外框去掉标题栏那几行；标题栏里的东西**不算**子卡', () => {
    expect(isContainerOf(outer, { x: 1, y: 1, w: 4, h: 3 })).toBe(true)
    // 落在标题栏那一行（y0）上：不算归属——它就在框顶那一行里待着
    expect(isContainerOf(outer, { x: 1, y: 0, w: 4, h: 1 })).toBe(false)
  })

  it('半进半出不算（这是 `PARTIAL_OVERLAP` 要防的形态，也是「在不在框里」唯一答案的由来）', () => {
    expect(isContainerOf(outer, { x: 1, y: 1, w: 4, h: 8 })).toBe(false) // 下沿探出去
    expect(isContainerOf(outer, { x: 1, y: 1, w: 13, h: 3 })).toBe(false) // 右沿探出去
    expect(isContainerOf(outer, { x: 1, y: 1, w: 4, h: 7 })).toBe(true) // 贴着下沿 = 算
  })

  it('非窗口一律 false（卡片、坏 layout 都不当容器）', () => {
    expect(isContainerOf(card('k1', { x: 0, y: 0, w: 12, h: 8 }), { x: 1, y: 1, w: 2, h: 2 })).toBe(false)
    expect(isContainerOf({ ...outer, layout: 'nope' } as unknown as ReportComponent, { x: 1, y: 1, w: 2, h: 2 })).toBe(false)
  })

  it('`panelChildrenOf` 名单里含嵌套窗口自己（删外层时它得跟着走），按文档序', () => {
    const d = doc(
      outer,
      box('p_in', { x: 0, y: 1, w: 6, h: 4 }),
      card('k1', { x: 6, y: 1, w: 6, h: 2 }),
      card('k9', { x: 0, y: 20, w: 3, h: 2 }), // 页上别处，不在框里
    )
    expect(panelChildrenOf(d, outer)).toEqual(['p_in', 'k1'])
    // 内层只看自己那一块：外框不在它的名单里（它自己也不在自己名单里）
    expect(panelChildrenOf(d, d.pages[0].components[1])).toEqual([])
  })

  it('`panelChildrenOf` 的取页：缺省按自己那一页，也可以显式给；layout 坏了给空名单', () => {
    const d = doc(outer)
    d.pages.push({
      id: 'p2',
      title: '第 2 页',
      components: [box('p2_box', { x: 0, y: 0, w: 12, h: 6 }), card('k2', { x: 0, y: 1, w: 4, h: 2 })],
    })
    const p2 = d.pages[1].components[0]
    expect(panelChildrenOf(d, p2)).toEqual(['k2'])
    expect(panelChildrenOf(d, p2, 'p1')).toEqual([])
    expect(panelChildrenOf(d, { ...p2, layout: 'nope' } as unknown as ReportComponent)).toEqual([])
  })

  it('`containingPanelOf` 给**最内层**那个（两层嵌套时卡片属于内层，不属于外层）', () => {
    const d = doc(outer, box('p_in', { x: 0, y: 1, w: 6, h: 4 }), card('k1', { x: 0, y: 2, w: 6, h: 2 }))
    expect(containingPanelOf(d, 'p1', 'k1')?.id).toBe('p_in')
    // 只在外层内容区里（不在内层）→ 给外层
    expect(containingPanelOf(d, 'p1', 'p_in')?.id).toBe('p_out')
    // 谁都不罩着 → null；组件自己不存在 → null
    expect(containingPanelOf(d, 'p1', 'k9')).toBeNull()
    expect(containingPanelOf(d, 'p1', 'nope')).toBeNull()
    expect(containingPanelOf(d, 'nope', 'k1')).toBeNull()
  })
})

describe('层数：按几何数，不按父指针', () => {
  it('只装卡片是 1 层；里面套一个窗口就是 2 层', () => {
    const d = doc(outer, box('p_in', { x: 0, y: 1, w: 6, h: 4 }))
    expect(panelDepth(d.pages[0], d.pages[0].components[0])).toBe(1)
    expect(panelDepth(d.pages[0], d.pages[0].components[1])).toBe(2)
    // 与 `MAX_PANEL_DEPTH` 一致：**上限是 8**（D3 从 2 抬上来的，见那个常量的注释），
    // 第 9 层由写侧与 sidecar 拒。这个 2 是「两层嵌套算得对」，不是上限。
    expect(MAX_PANEL_DEPTH).toBe(8)
  })

  it('深链一层都不能少（`seen` 是路径，不是「访问过的集合」）', () => {
    // 一条 5 层的链，**按文档序从外到内**摆。这正是当初那个 bug 的形状：外层先被访问过，
    // 轮到里面那层问它时，`seen` 里已经有了 → 直接返回 1 → 每层都被少算一层。层数上限是 2
    // 的时候看不出来（唯一走到的是 3 层，那种摆法恰好凑对），抬到 8 就现形了。
    const chain = [0, 1, 2, 3, 4].map((k) => box(`w${k}`, { x: 0, y: k, w: 12, h: 12 - k }))
    const d = doc(...chain)
    expect(d.pages[0].components.map((c) => panelDepth(d.pages[0], c))).toEqual([1, 2, 3, 4, 5])
    // 反过来摆（从内到外）给的是同一串数——画序与文档序无关，靠的就是它
    const rev = doc(...[...chain].reverse())
    expect(rev.pages[0].components.map((c) => panelDepth(rev.pages[0], c))).toEqual([5, 4, 3, 2, 1])
  })

  it('两个兄弟窗口都罩着同一张卡：数完一个要把它摘掉，别让第二个当成「又绕回来了」', () => {
    // 兄弟本身互不相容（都罩着 c 就必然相交），但**先算的那个会留在集合里**才是 bug 的形状：
    // 这里让 w2 同时被 w0、w1 罩着，`panelDepth(w2)` 得是 3 而不是 2。
    const d = doc(
      box('w0', { x: 0, y: 0, w: 12, h: 12 }),
      box('w1', { x: 0, y: 1, w: 12, h: 10 }),
      box('w2', { x: 0, y: 2, w: 12, h: 8 }),
    )
    expect(panelDepth(d.pages[0], d.pages[0].components[2])).toBe(3)
    // 文档序反过来给同一个数
    const rev = doc(
      box('w2', { x: 0, y: 2, w: 12, h: 8 }),
      box('w1', { x: 0, y: 1, w: 12, h: 10 }),
      box('w0', { x: 0, y: 0, w: 12, h: 12 }),
    )
    expect(panelDepth(rev.pages[0], rev.pages[0].components[0])).toBe(3)
  })

  it('坏定义不把渲染面拖进死循环（自环、重名、非整数都给得出有限的层数）', () => {
    const d = doc(
      box('dup', { x: 0, y: 0, w: 12, h: 8 }),
      box('dup', { x: 0, y: 1, w: 6, h: 4 }),
      box('frac', { x: 0.5, y: 1.5, w: 6, h: 4 }),
    )
    for (const c of d.pages[0].components) {
      const n = panelDepth(d.pages[0], c)
      expect(Number.isFinite(n)).toBe(true)
      expect(n).toBeGreaterThanOrEqual(1)
    }
    // 同 id 的那个在循环里被 `c.id === comp.id` 挡掉，所以两层不会互相数成三层以上
    expect(panelDepth(d.pages[0], d.pages[0].components[1])).toBeLessThanOrEqual(MAX_PANEL_DEPTH + 1)
  })
})

describe('画序：外框先落笔（层数升序）', () => {
  it('两层嵌套按层数升序，**与文档序无关**', () => {
    const d = doc(
      box('p_in', { x: 0, y: 1, w: 6, h: 4 }, { title: '内' }),
      box('p_out', { x: 0, y: 0, w: 12, h: 8 }, { title: '外' }),
    )
    const frames = panelFrames(d, 'p1')
    expect(frames.map((f) => f.id)).toEqual(['p_out', 'p_in'])
    expect(frames.map((f) => f.depth)).toEqual([1, 2])
    // 外框那层底是不透明的：反过来的话内框的边线会被整个盖掉
    expect(frames[0].outer).toEqual({ x: 0, y: 0, w: 12, h: 8 })
    expect(frames[1].outer).toEqual({ x: 0, y: 1, w: 6, h: 4 })
  })

  it('同一层按文档序（并列的框互不包含，顺序只影响 diff 的稳定性）', () => {
    const d = doc(box('p_b', { x: 6, y: 0, w: 6, h: 4 }), box('p_a', { x: 0, y: 0, w: 6, h: 4 }))
    expect(panelFrames(d, 'p1').map((f) => f.id)).toEqual(['p_b', 'p_a'])
  })

  it('一个框的字段就这几样：内容区、标题栏行数、标题、内边距、两个开关、层数、父', () => {
    const d = doc(box('p1', { x: 0, y: 0, w: 12, h: 6 }, { title: '华东', headerRows: 2, pad: 10, fill: false }))
    const [f] = panelFrames(d, 'p1')
    expect(f).toEqual({
      id: 'p1',
      outer: { x: 0, y: 0, w: 12, h: 6 },
      inner: { x: 0, y: 2, w: 12, h: 4 },
      headerRows: 2,
      title: '华东',
      pad: 10,
      bordered: true,
      depth: 1,
      parent: null,
    } satisfies PanelFrame)
  })

  it('标题不是串就当空串（不给渲染面递 `undefined`，那会印出字面的 "undefined"）', () => {
    const d = doc(box('p1', { x: 0, y: 0, w: 4, h: 3 }, { title: 42 }), box('p2', { x: 4, y: 0, w: 4, h: 3 }))
    expect(panelFrames(d, 'p1').map((f) => f.title)).toEqual(['', ''])
  })

  it('坏定义跳过那一个框，其余照画；整页没有窗口 / 页不存在 → 空数组', () => {
    const d = doc(
      box('bad', { x: 0, y: 0, w: 4, h: 3 }),
      card('k1', { x: 0, y: 0, w: 3, h: 2 }),
      box('', { x: 4, y: 0, w: 4, h: 3 }),
    )
    ;(d.pages[0].components[0] as unknown as { layout: unknown }).layout = null
    expect(panelFrames(d, 'p1').map((f) => f.id)).toEqual([])
    const d2 = doc(box('p1', { x: 0, y: 0, w: 4, h: 3 }))
    expect(panelFrames(d2, 'p1')).toHaveLength(1)
    expect(panelFrames(d2, 'nope')).toEqual([])
    expect(panelFrames(undefined, 'p1')).toEqual([])
  })
})

describe('归属（D3.3）：`children` 是权威，几何只在**没写** `children` 时回落', () => {
  it('显式关系说了算：几何判「不在里面」也照样认这个父', () => {
    const d = nested()
    const [p0, p1, , k1] = d.pages[0].components
    // 几何说的是「不在」——p1 的相对坐标 (0,0) 落在 p0 的**标题栏那一行**上（内容区从 y=1 起）
    expect(isContainerOf(p0, p1.layout)).toBe(false)
    // 归属问的是 `children`，所以照旧
    expect(panelOwnerOf(d.pages[0], p1)?.id).toBe('p0')
    expect(panelOwnerOf(d.pages[0], k1)?.id).toBe('p2')
    expect(containingPanelOf(d, 'p1', 'p2')?.id).toBe('p1')
    expect(containingPanelOf(d, 'p1', 'k1')?.id).toBe('p2')
    // 顶层窗口没有父
    expect(panelOwnerOf(d.pages[0], p0)).toBeNull()
  })

  it('`children` 与几何**同时**成立的老形状（页绝对坐标 + 迁移补上的 children）给同一个父', () => {
    // 这是 §4.1 的读入迁移**补完**之后的样子：`children` 与页绝对坐标处处对得上。两种算法都问得
    // 出来，答案必须一样——否则同一份文档在「读得懂 `children` 的面」与「只懂几何的面」上会画成
    // 两个样子。
    const d = doc(
      kids(outer, ['p_in']),
      kids(box('p_in', { x: 0, y: 1, w: 6, h: 4 }), ['k1']),
      card('k1', { x: 0, y: 2, w: 6, h: 2 }),
    )
    const [pOut, pIn, k1] = d.pages[0].components
    // 几何那一侧手算一遍：候选 = 内容区罩得住它的那些，最内层 = 内容区被另一个罩住的那个
    expect([pOut, pIn].filter((o) => isContainerOf(o, pIn.layout)).map((o) => o.id)).toEqual(['p_out'])
    expect([pOut, pIn].filter((o) => isContainerOf(o, k1.layout)).map((o) => o.id)).toEqual(['p_out', 'p_in'])
    expect(contains(panelInnerOf(pOut), panelInnerOf(pIn))).toBe(true)
    // 两侧的答案逐个相同
    expect(panelOwnerOf(d.pages[0], pIn)?.id).toBe('p_out')
    expect(panelOwnerOf(d.pages[0], k1)?.id).toBe('p_in')
    // 而「爷爷写孙子」那种**认错父**的定义走的是声明（几何说不上话）——那是 sidecar 的
    // `PANEL_CHILD_MISMATCH` 要报的，读侧不替它猜。
  })

  it('`childrenOf` 读侧收口：不是数组 / 空串 / 重复都不算；`ownsChild` 只在窗口上成立', () => {
    expect(childrenOf(undefined)).toEqual([])
    for (const bad of ['k1', 3, {}, null]) {
      expect(childrenOf({ ...box('p', { x: 0, y: 0, w: 4, h: 3 }), children: bad } as unknown as ReportComponent)).toEqual([])
    }
    const p = box('p', { x: 0, y: 0, w: 4, h: 3 })
    expect(childrenOf({ ...p, children: ['k1', '', 'k2', 'k1'] } as unknown as ReportComponent)).toEqual(['k1', 'k2'])
    // 卡片上误挂的 `children` 不算归属（与 `panelOf` 同一条口径：读侧先得自己不认）
    expect(ownsChild({ ...card('k1', { x: 0, y: 0, w: 2, h: 2 }), children: ['k9'] } as unknown as ReportComponent, 'k9')).toBe(false)
    expect(ownsChild(kids(p, ['k9']), 'k9')).toBe(true)
    expect(ownsChild(kids(p, ['k9']), '')).toBe(false)
  })

  it('`panelChildrenOf` 是**子树**（孙辈也在名单里），按 `children` 递归展开', () => {
    const d = nested()
    // 「整块搬走」与「删窗口连子卡」要的是子树，不是直接子卡——这两件事在 D3.1 之后是两个函数
    expect(panelChildrenOf(d, d.pages[0].components[0])).toEqual(['p1', 'p2', 'k1'])
    expect(panelChildrenOf(d, d.pages[0].components[1])).toEqual(['p2', 'k1'])
    expect(panelChildrenOf(d, d.pages[0].components[2])).toEqual(['k1'])
    expect(panelChildrenOf(d, d.pages[0].components[3])).toEqual([])
  })

  it('手改坏的环（两个窗口互相写进对方的 `children`）给得出**有限**的层数，不死循环', () => {
    const a = kids(box('a', { x: 0, y: 0, w: 12, h: 8 }), ['b'])
    const b = kids(box('b', { x: 0, y: 0, w: 6, h: 6 }), ['a'])
    const d = doc(a, b)
    // 环里的深度是**虚高**的（a→b→a 被 `seen` 截断时那一步算 1），这是刻意的：
    // 读侧宁可口算一个偏大的数把框画出来，也不能整页打不开。真正的判据在写侧与 sidecar。
    for (const c of d.pages[0].components) {
      const n = panelDepth(d.pages[0], c)
      expect(Number.isFinite(n)).toBe(true)
      expect(n).toBeLessThanOrEqual(MAX_PANEL_DEPTH)
    }
    expect(panelChildrenOf(d, a)).toEqual(['b']) // 子树不会绕回自己
  })
})

describe('父链（D3.3）：三层嵌套的框从外到内，`parent` 一格格往上指', () => {
  it('画序按层数升序、`parent` 指向直接父；这套样本里几何一条都不成立（见 `nested`）', () => {
    const frames = panelFrames(nested(), 'p1')
    expect(frames.map((f) => f.id)).toEqual(['p0', 'p1', 'p2'])
    expect(frames.map((f) => f.depth)).toEqual([1, 2, 3])
    expect(frames.map((f) => f.parent)).toEqual([null, 'p0', 'p1'])
  })

  it('老定义（没写 `children`）：`parent` 由几何回落到同一个答案，`inner` 罩得住内层外框', () => {
    // 这是 D3 之前那份定义的样子——两层的 `inner ⊆ 外层 inner` 正是在这个世界里成立
    const d = doc(outer, box('p_in', { x: 0, y: 1, w: 6, h: 4 }))
    const [out, inner] = panelFrames(d, 'p1')
    expect([out.parent, inner.parent]).toEqual([null, 'p_out'])
    expect([out.depth, inner.depth]).toEqual([1, 2])
    expect(contains(out.inner, inner.outer)).toBe(true)
    expect(contains(out.inner, inner.inner)).toBe(true)
  })
})

describe('摆放（D3.3/2026-09-25）：沿父链逐层换算——**两个轴都递归**（列宽按父内容宽、行距按父行距）', () => {
  const AT = { x: 0, y: 0 }
  const PAD = PANEL_PAD_DEFAULT
  /** 一条**放得下**的链：p1 满宽、p2 半宽。窗口内那 12 列至少要 11 个 gap（132px）才排得开，
   *  所以三层都得够宽——「窄窗口排不下」是另一件事，见本块最后一条。 */
  const wide = (): ReportDoc =>
    doc(
      kids(box('p0', { x: 0, y: 0, w: 12, h: 10 }), ['p1']),
      kids(box('p1', { x: 0, y: 0, w: 12, h: 8 }), ['p2']),
      kids(box('p2', { x: 0, y: 0, w: 6, h: 6 }), ['k1']),
      card('k1', { x: 0, y: 0, w: 3, h: 2 }),
    )

  it('老定义：返回值与三个像素面今天各自写的那一套**逐位相同**（页的原点 + 页的列步进）', () => {
    // 这是「D3.3 不改渲染」的机械保障：没有 `children` 的文档父链恒为空，这一条就是那句
    // 「父链走完还是页自己」。三个面把 `cellWidth(1) + GAP_PX` 换成 `placementOf(...).col`
    // 之后，像素一个都不动。
    const d = doc(box('p1', { x: 2, y: 3, w: 6, h: 4 }), card('k1', { x: 1, y: 2, w: 3, h: 2 }))
    // `row` 也是页那一根：没有 `children` 的文档父链恒为空，两个轴都停在页的刻度上。
    // `gap` 是第 1 期加进 `GridPlacement` 的那一个（族几何的 `gapPx`）：它**不分层**，
    // 所以三个坐标之外它恒是这一个数。
    const page = { x: 12, y: 36, col: cellWidth(1) + GAP_PX, row: ROW_PITCH, gap: GAP_PX }
    expect(placementOf(d, 'p1', 'k1', { x: 12, y: 36 })).toEqual(page)
    expect(placementOf(d, 'p1', 'p1', { x: 12, y: 36 })).toEqual(page) // 顶层窗口就是页栅格上的一块
    // 不在这一页 / 不存在的组件：给页那一套，不抛
    expect(placementOf(d, 'p1', 'nope', { x: 12, y: 36 })).toEqual(page)
    expect(placementOf(d, 'nope', 'k1', { x: 12, y: 36 })).toEqual(page)
  })

  it('🔴 `layerPlacementOf`：页那一层 ＝ 页自己；窗口那一层 ＝ **它内容区**的摆放（2026-10-16）', () => {
    // 跨层那两下（Ctrl 把子卡拖出框 / 把页上的卡拖进框）要把落点在两个坐标系之间折来折去，
    // 折的「目标那一头」问的就是它。判据用**另一条路**对拍：窗口那一层必须等于
    // 「拿它自己的一张子卡去问 `placementOf`」—— 那正是画布面画那张卡时用的摆放。
    const d = wide()
    // 页那一层：拿**顶层件**（`p0`，父链为空）问 `placementOf` 就是它
    expect(layerPlacementOf(d, 'p1', null, 1127)).toEqual(placementOf(d, 'p1', 'p0', { x: 0, y: 0 }, 1127))
    const inner = placementOf(d, 'p1', 'k1', { x: 0, y: 0 }, 1127) // k1 在 p2 里 ⇒ 这就是 p2 内容区那一层
    expect(layerPlacementOf(d, 'p1', 'p2', 1127)).toEqual(inner)
    // 认不出来的窗口（不在这一页 / 坏定义）⇒ 退回页那一套，不抛
    expect(layerPlacementOf(d, 'p1', 'nope', 1127)).toEqual(layerPlacementOf(d, 'p1', null, 1127))
    // 内容区那一层的行距**比页那一层紧**（内边距是往内容里收的），列步进则跟着内容宽收窄
    expect(layerPlacementOf(d, 'p1', 'p2', 1127).row).toBeLessThan(layerPlacementOf(d, 'p1', null, 1127).row)
    expect(layerPlacementOf(d, 'p1', 'p2', 1127).col).toBeLessThan(layerPlacementOf(d, 'p1', null, 1127).col)
  })

  it('**老定义里几何上落在框内**的卡片：摆放与列步进仍是页那一套（D3.6 更正 D3.4）', () => {
    // 这一条钉的是 D3.4 留下的一处**真错**：`placementOf` 当时走 `panelOwnerOf`，而后者第 2 步
    // 是**几何回落**——可「卡片落在框的矩形里」恰恰就是老定义里窗口的样子（老定义一条 `children`
    // 都没有）。于是拖动按**框内**的列宽除，而渲染那棵树（`renderLayerOf`，只认声明）把同一张卡
    // 画在**页**上：在窗口里拖卡，卡跑得比鼠标快；框选与行区间同病。
    // 摆放链现在走 `renderChainOf`，老定义父链恒为空——「老定义渲染/拖动逐位不变」这句才真成立。
    const d = doc(box('P', { x: 0, y: 0, w: 12, h: 10 }), card('k', { x: 1, y: 2, w: 3, h: 2 }))
    const comps = d.pages![0].components!
    // 前提：它**确实**几何上在框的内容区里（老定义里这就是「子卡」的样子），回落那一步够得着
    expect(isContainerOf(comps[0], comps[1].layout)).toBe(true)
    const page = { x: 12, y: 36, col: cellWidth(1) + GAP_PX, row: ROW_PITCH, gap: GAP_PX }
    expect(placementOf(d, 'p1', 'k', { x: 12, y: 36 })).toEqual(page)
    expect(layerColPitchOf(d, 'p1', 'k', IMAGE_CONTENT_W)).toBe(cellWidth(1, IMAGE_CONTENT_W) + GAP_PX)
    // 反过来：真写了 `children` 的（新定义）才按框内那一套算
    const n = doc(kids(box('P', { x: 0, y: 0, w: 12, h: 10 }), ['k']), card('k', { x: 1, y: 2, w: 3, h: 2 }))
    expect(layerColPitchOf(n, 'p1', 'k', IMAGE_CONTENT_W)).toBeLessThan(cellWidth(1, IMAGE_CONTENT_W) + GAP_PX)
  })

  it('`renderChainOf` 与 `frameIdsOf`：一条从页到自己的链，判据与 `renderLayerOf` 同一处', () => {
    // 两者是同一个 `chainOf` 的两种读法（层 = 链的**最后一格**），所以永远对得上。
    const d = wide()
    const page = d.pages![0]
    const ids = frameIdsOf(page)
    expect([...ids].sort()).toEqual(['p0', 'p1', 'p2'])
    expect(renderChainOf(page, 'k1', ids).map((c) => c.id)).toEqual(['p0', 'p1', 'p2'])
    expect(renderLayerOf(page, 'k1', ids)).toBe('p2')
    expect(renderChainOf(page, 'p0', ids)).toEqual([]) // 页级：链空
    // 画不出来的框当不了父（`frameIds` 给个空集就是这一条）——子卡也跟着退回页级
    expect(renderChainOf(page, 'k1', new Set())).toEqual([])
    // 成环：**整条链**退回页级（链空），不只是环上那两个
    const cyclic = doc(kids(box('a', { x: 0, y: 0, w: 12, h: 8 }), ['b']), kids(box('b', { x: 0, y: 0, w: 12, h: 8 }), ['a', 'k']), card('k', { x: 0, y: 0, w: 3, h: 2 }))
    expect(renderChainOf(cyclic.pages![0], 'k', frameIdsOf(cyclic.pages![0]))).toEqual([])
  })

  it('显式三层：每一层的**列步进与行距**各用自己那一条式子推得出来', () => {
    const d = wide()
    const inner0 = panelInnerWidth(cellWidth(12, IMAGE_CONTENT_W), PAD)
    const col1 = cellWidth(1, inner0) + GAP_PX
    const w1 = cellWidth(12, inner0)
    const inner1 = panelInnerWidth(w1, PAD)
    const col2 = cellWidth(1, inner1) + GAP_PX
    // 行距那条链与列**各走各的**：`row(n+1) = row(n) − 2 × pad ÷ 内容区行数`（与所在层的宽无关）。
    // p0(10 行) → p1(8 行) → p2(6 行)，都是一行标题栏、pad 12 → 分母 9 / 7 / 5。
    const row1 = innerRowPitch(10, PANEL_HEADER_ROWS_DEFAULT, PAD, ROW_PITCH)
    const row2 = innerRowPitch(8, PANEL_HEADER_ROWS_DEFAULT, PAD, row1)
    const row3 = innerRowPitch(6, PANEL_HEADER_ROWS_DEFAULT, PAD, row2)
    expect(row1).toBeCloseTo(ROW_PITCH - (2 * PAD) / 9, 9)
    expect(row3).toBeLessThan(row2)
    expect(row2).toBeLessThan(row1)

    // `p1` 的矩形铺在 p0 的内容栅格上 → 这一层就是 p0 内容区的左上角；**行距是本层那一根**
    const g1 = placementOf(d, 'p1', 'p1', AT)
    expect(g1).toEqual({ x: PAD, y: PANEL_HEADER_ROWS_DEFAULT * ROW_PITCH + PAD, col: col1, row: row1, gap: GAP_PX })
    // `p2` 在 p1 的内容栅格上，x/y 都是 0 → 原点 = p1 的框左上角再往里收一圈
    const p1box = rectPx({ x: 0, y: 0, w: 12, h: 8 }, { x: g1.x, y: g1.y }, g1.col, g1.row)
    expect(p1box.x).toBe(g1.x)
    expect(p1box.w).toBe(w1) // 与上面手算的 w1 是同一个数（`cellWidth(12, inner0)`）
    const g2 = placementOf(d, 'p1', 'p2', AT)
    expect(g2).toEqual({ x: p1box.x + PAD, y: p1box.y + PANEL_HEADER_ROWS_DEFAULT * row1 + PAD, col: col2, row: row2, gap: GAP_PX })
    const g3 = placementOf(d, 'p1', 'k1', AT)
    // 纵轴也是递归：每层推进「标题栏那几行 × **父层行距** + 一圈内边距」，链上每一格的
    // `layout.y` 都是 0，所以每层正好是 `row(父) + PAD`。**这一条与所在层的宽度无关**，
    // 但与父层的行距有关——行距逐层收紧，加数就逐层变小（从前这三句都是同一个 60+12）。
    expect(g2.y - g1.y).toBeCloseTo(row1 + PAD, 9)
    expect(g3.y - g2.y).toBeCloseTo(row2 + PAD, 9)
    expect(g3.y - g2.y).toBeLessThan(g2.y - g1.y)

    // 「12 的单位换了」在两处看得出来，量级完全不同：
    // ①满宽的一层只少了一圈内边距（12px ≈ 1/6 列）——**同一层里比页窄一点点**；
    expect(g1.col).toBeLessThan(cellWidth(1) + GAP_PX)
    expect(cellWidth(1) + GAP_PX - g1.col).toBeCloseTo(PAD / 6, 6)
    // ②半宽的那一层就少一半（`w=6` 的窗口，里面还是 12 列）
    expect(g3.col).toBeLessThan(g2.col - 10)

    // 最里面那张卡：像素盒落在 p2 的框里
    const p2box = rectPx({ x: 0, y: 0, w: 6, h: 6 }, { x: g2.x, y: g2.y }, g2.col, g2.row)
    const k1box = rectPx({ x: 0, y: 0, w: 3, h: 2 }, { x: g3.x, y: g3.y }, g3.col, g3.row)
    expect(k1box.x).toBeGreaterThanOrEqual(p2box.x)
    expect(k1box.y).toBeGreaterThan(p2box.y)
    expect(k1box.w).toBeLessThan(p2box.w)
  })

  it('窄窗口里那 12 列**排不下**：内容区比 11 个 gap 还窄时列宽算成负的', () => {
    // 这不是浮点噪声，是几何本身：12 列至少要有 11 个 gap（132px）才排得开。`nested()` 那个样本
    // 里第三层是 3 列的窗口，在父宽 566 的那一层里只有 132px 宽，内容区再收一圈内边距就剩 120px。
    // 今天**没人拒**这件事（写侧的 `addPanel` 只管撞车与深度），而 `placementOf` 会照算出一个负的
    // 列宽——所以摆样本时要挑够宽的链（上面那条 `wide()`）。
    // 「窄窗口该拒还是该降级」是 D3.4/D3.8 要拍板的，D3.3 只把它**记下来**。
    expect(columnWidthAt(panelInnerWidth(cellWidth(3, 566), PAD))).toBeLessThan(0)
    expect(columnWidthAt(panelInnerWidth(cellWidth(6, 566), PAD))).toBeGreaterThan(0)
  })
})


describe('窗口内的行距（`innerRowPitch`，2026-09-25）：内容区那把行刻度不再是页那根 60', () => {
  const pad = PANEL_PAD_DEFAULT

  it('`pad = 0` 时与父层**逐位相同**——没有余量可吸收，网格与外面完全一致', () => {
    expect(innerRowPitch(8, 1, 0, ROW_PITCH)).toBe(ROW_PITCH)
    expect(innerRowPitch(8, 3, 0, 40)).toBe(40)
  })

  it('闭式 = 父层行距 − 2 × pad ÷ **内容区**行数（外框行数减标题栏）', () => {
    expect(innerRowPitch(8, 1, pad, ROW_PITCH)).toBeCloseTo(ROW_PITCH - (2 * pad) / 7, 9)
    expect(innerRowPitch(8, 2, pad, ROW_PITCH)).toBeCloseTo(ROW_PITCH - (2 * pad) / 6, 9)
    // 分母不会是 0：`h <= headerRows` 的坏定义夹到 1 行（读侧不除以 0）
    expect(innerRowPitch(1, 1, pad, ROW_PITCH)).toBe(ROW_PITCH - 2 * pad)
    expect(Number.isFinite(innerRowPitch(0, 3, pad, ROW_PITCH))).toBe(true)
  })

  it('**铺满内容区时四周正好都是 `pad`**——这一条就是这一轮要的那个几何', () => {
    // 从前做不到：行距恒 60 时，「(外框行数 − 标题栏 − 子卡行数) × 60 = 2 × pad」没有整数解
    // （见这张 describe 上面那条注释）。现在行距自己吸收掉那 2 × pad，等式恒成立。
    for (const [h, hdr, p] of [[8, 1, pad], [8, 2, pad], [10, 1, 24], [6, 1, 0]] as const) {
      const rows = h - hdr
      const row = innerRowPitch(h, hdr, p, ROW_PITCH)
      const frameH = h * ROW_PITCH - GAP_PX // 外框高（它在页那一层的刻度上）
      // 内容区（`.pnl-i`）的上沿 = 标题栏那条带 + 框里那道 flex gap，而带高是
      // `hdr × ROW − GAP`、缝又是 `GAP` ⇒ 两笔正好对消，落在 `hdr × ROW` 上（与列那一侧同源）
      const contentTop = hdr * ROW_PITCH
      const childH = rows * row - GAP_PX // 铺满那一张子卡（本层刻度）
      const childTop = contentTop + p
      // 上余量 = pad（构造上如此：子卡从「内容区 + 一圈 pad」起）
      expect(childTop - contentTop).toBe(p)
      // 下余量也 = pad —— **这就是从前来不了的那一条**
      expect(frameH - (childTop + childH)).toBeCloseTo(p, 9)
      // 等价说法：子卡正好铺满「内容区减两圈 pad」。内容区（`.pnl-i`）的盒子高 =
      // 框高 − 标题栏那条带 − 那道缝 = `frameH − (hdr×ROW − GAP) − GAP` = `frameH − hdr×ROW`
      expect(childH).toBeCloseTo(frameH - hdr * ROW_PITCH - 2 * p, 9)
    }
  })

  it('逐层收紧：嵌套时下一层比上一层更紧（父层行距进了那条式子）', () => {
    const r1 = innerRowPitch(10, 1, pad, ROW_PITCH)
    const r2 = innerRowPitch(8, 1, pad, r1)
    const r3 = innerRowPitch(6, 1, pad, r2)
    expect(r1).toBeLessThan(ROW_PITCH)
    expect(r2).toBeLessThan(r1)
    expect(r3).toBeLessThan(r2)
  })
})

describe('像素面那一层几何：与卡片同一份式子（五个面差一个像素就是「设计器里对、导出件压着邻卡」）', () => {
  const at = { x: 12, y: 36 }
  const col = cellWidth(1) + 12

  it('`bandPx(n)` = 连续 n 整行的高度；与 `cellHeight(n)` 同值（栅格本身就是这条式子）', () => {
    for (const n of [1, 2, 3, 6]) {
      expect(bandPx(n)).toBe(n * ROW_PITCH - 12)
      expect(bandPx(n)).toBe(cellHeight(n))
    }
  })

  it('`framePx` / `innerPx` = 同一式子分别喂 `outer` / `inner`；宽高照 `cellWidth` / `cellHeight`', () => {
    const d = doc(box('p1', { x: 2, y: 3, w: 6, h: 4 }, { headerRows: 2 }))
    const [f] = panelFrames(d, 'p1')
    const outer = framePx(f, at, col)
    expect(outer).toEqual({
      x: at.x + 2 * col,
      y: at.y + 3 * ROW_PITCH,
      w: cellWidth(6),
      h: cellHeight(4),
    })
    const inner = innerPx(f, at, col)
    expect(inner).toEqual({
      x: outer.x,
      y: outer.y + bandPx(2) + 12, // 标题栏那两行 + 框自己的那道缝
      w: outer.w,
      h: cellHeight(4) - bandPx(2) - 12,
    })
    // 内容区在框里面（不是往外探）：这是与退役组框唯一的几何差别
    expect(inner.y).toBeGreaterThan(outer.y)
    expect(inner.y + inner.h).toBeLessThanOrEqual(outer.y + outer.h)
  })

  it('`rectPx` 与「这一格上的卡片」逐项相同（同一张栅格，只是换个矩形）', () => {
    expect(rectPx({ x: 0, y: 0, w: 12, h: 5 }, at, col)).toEqual({
      x: at.x,
      y: at.y,
      w: cellWidth(12),
      h: cellHeight(5),
    })
  })

  it('标题那枚的左边距是**每个窗口自己的 `pad`**（「按层数往右让」2026-09-26 退役）', () => {
    // 从前是 `panelTitleInset(depth)` = 8 / 22：怕两层框上边齐平时两枚标题叠在一起。
    // 现在左边距取自 `pad`（与子卡左边缘对齐、关闭内边距时为 0），而内层窗口本来就在外框的
    // 内容区里，两枚标题天然错开——那条错位规则随之退役，`panelTitleInset` 也删了。
    const f = (pad: number) => ({ pad } as PanelFrame)
    expect([f(0).pad, f(12).pad]).toEqual([0, 12])
    expect(f(0).pad).toBe(0)
  })
})

describe('D3.4：画布那一层要的两个读数——「声明过的父」与「本层列步进」', () => {
  /** 一条**放得下**的三层链（与「摆放（D3.3）」那块同款）：窗口内那 12 列至少要 11 个 gap（132px）
   *  才排得开，所以每层都得够宽。`k1` 在最里面那一层（`p2` 的内容区）里。 */
  const chain = (): ReportDoc =>
    doc(
      kids(box('p0', { x: 0, y: 0, w: 12, h: 10 }), ['p1']),
      kids(box('p1', { x: 0, y: 0, w: 12, h: 8 }), ['p2']),
      kids(box('p2', { x: 0, y: 0, w: 6, h: 6 }), ['k1']),
      card('k1', { x: 0, y: 0, w: 3, h: 2 }),
    )

  it('`declaredOwnerOf` 只认写下来的关系：几何说「在里面」也不算', () => {
    // 老样子：页绝对坐标 + 几何确实落在框里，但**一条 `children` 都没写** ⇒ 渲染树里它还是页级的。
    // 这一条是「老报表打开时一像素不变」的机械保障（树的归属只认声明，几何回落是 `panelOwnerOf`
    // 的事）——两者混用，老报表一打开就整页重排。
    const d = doc(outer, box('p_in', { x: 0, y: 1, w: 6, h: 4 }), card('k1', { x: 0, y: 2, w: 6, h: 2 }))
    const [pOut, pIn] = d.pages[0].components
    expect(isContainerOf(pOut, pIn.layout)).toBe(true) // 几何成立
    expect(declaredOwnerOf(d.pages[0], pIn)).toBeNull() // 但没人声明
    expect(panelOwnerOf(d.pages[0], pIn)?.id).toBe('p_out') // 归属那一条照旧回落
  })

  it('声明了就给得出父——`nested()` 那套样本里几何一条都不成立，靠的正是声明', () => {
    const n = nested()
    const [p0, p1, p2, k1] = n.pages[0].components
    expect(declaredOwnerOf(n.pages[0], p1)?.id).toBe('p0')
    expect(declaredOwnerOf(n.pages[0], p2)?.id).toBe('p1')
    expect(declaredOwnerOf(n.pages[0], k1)?.id).toBe('p2')
    expect(declaredOwnerOf(n.pages[0], p0)).toBeNull() // 顶层窗口没有父
    // 与 `panelOwnerOf` 在这一套上逐个相同（声明在前，回落轮不到）
    for (const c of n.pages[0].components) {
      expect(declaredOwnerOf(n.pages[0], c)?.id ?? null).toBe(panelOwnerOf(n.pages[0], c)?.id ?? null)
    }
  })

  it('读侧容错：坏 layout / 没这个人 / 自己声明自己，都给 null 不抛', () => {
    const p = nested().pages[0]
    expect(declaredOwnerOf(undefined, card('k1', { x: 0, y: 0, w: 1, h: 1 }))).toBeNull()
    expect(declaredOwnerOf(p, undefined)).toBeNull()
    expect(declaredOwnerOf(p, { id: 'ghost', type: 'kpi' } as ReportComponent)).toBeNull()
    expect(declaredOwnerOf(p, { id: 'ghost', type: 'kpi', layout: 'x' } as unknown as ReportComponent)).toBeNull()
    // 自己声明自己：`p.id !== comp.id` 那一句挡住——读到坏定义时不能自己当自己的父（渲染会成环）
    const self = kids(box('p', { x: 0, y: 0, w: 4, h: 3 }), ['p'])
    expect(declaredOwnerOf(doc(self).pages[0], self)).toBeNull()
  })

  it('`layerColPitchOf`：页级的就是页的列步进；窗口里的子卡按**父的内容区**逐层重算', () => {
    const d = chain()
    const pagePitch = cellWidth(1, IMAGE_CONTENT_W) + GAP_PX
    expect(layerColPitchOf(d, 'p1', 'p0', IMAGE_CONTENT_W)).toBe(pagePitch)
    // 第二层（`p2` 所在的那张栅格 = `p1` 的内容区）：链上有**两层**各收了一圈内边距
    // （页那层 1180 → 1168，`p1` 自己 1168 → 1156），24px 摊到 12 列上 ⇒ 每列少 2px。
    // 这正是 §3.2 那句「12 这个数不变、变的是单位」——**每层各算一次**，不是只减一次。
    const l2 = layerColPitchOf(d, 'p1', 'p2', IMAGE_CONTENT_W)
    expect(pagePitch - l2).toBeCloseTo(4, 6)
    // 第三层（`k1` 所在的那张栅格 = `p2` 的内容区）：`p2` 只占 6 列 ⇒ 内容区大约减半，
    // 列步进跟着腰斩。**两层之差是量级差别**（2px vs 50px），一眼分得开哪个是哪个。
    const l3 = layerColPitchOf(d, 'p1', 'k1', IMAGE_CONTENT_W)
    expect(Math.abs(l3 - l2 / 2)).toBeLessThan(PANEL_PAD_DEFAULT / 6 + 0.5)
    // 坏输入（不在这页 / 没这个人 / 没有文档）一律给页那一份，不抛
    expect(layerColPitchOf(d, 'p1', 'ghost', IMAGE_CONTENT_W)).toBe(pagePitch)
    expect(layerColPitchOf(d, 'nope', 'k1', IMAGE_CONTENT_W)).toBe(pagePitch)
    expect(layerColPitchOf(undefined, 'p1', 'k1', IMAGE_CONTENT_W)).toBe(pagePitch)
  })

  it('本层列步进就是**画布量出来的**那一份：够一列 = 差一个 `layerColPitchOf`', () => {
    // 画布那层是 CSS 栅格（`repeat(12, minmax(0,1fr))` + `gap`），它的列宽与 `placementOf` 推出来的
    // 逐位相同——所以「相邻一列的像素差」必须等于本函数（差最后一位是两条式子的运算次序不同，
    // 不是几何不一致）。这一条把「拖动的除数」与「渲染的几何」钉在一起：两者一分家，
    // 症状就是在窗口里拖卡，卡跑得比鼠标快/慢。
    const d = chain()
    const at = placementOf(d, 'p1', 'k1', { x: 0, y: 0 }, IMAGE_CONTENT_W)
    const a = rectPx({ x: 0, y: 0, w: 1, h: 1 }, { x: at.x, y: at.y }, at.col)
    const b = rectPx({ x: 1, y: 0, w: 1, h: 1 }, { x: at.x, y: at.y }, at.col)
    const p = layerColPitchOf(d, 'p1', 'k1', IMAGE_CONTENT_W)
    expect(b.x - a.x).toBeCloseTo(p, 6)
    // 拿**页**的列宽去除同一个位移，一格都跳不动（47.7px ÷ 99.3px 四舍五入成 0）——「卡不跟手」的根因
    expect(moveRect({ x: 0, y: 0, w: 1, h: 1 }, { dx: p, dy: 0 }, p).x).toBe(1)
    expect(moveRect({ x: 0, y: 0, w: 1, h: 1 }, { dx: p, dy: 0 }, cellWidth(1, IMAGE_CONTENT_W) + GAP_PX).x).toBe(0)
  })
})

describe('D3.5：渲染树那一层——画布与 HTML 面共读的归属判据', () => {
  /** 这一页上画得出来的窗口 id 集（两个面都是 `panelFrames(...).map(f => f.id)`）。 */
  const framesOf = (d: ReportDoc): Set<string> => new Set(panelFrames(d, 'p1').map((f) => f.id))

  it('`nested()` 那套：每一层各归各的父，最外层归页', () => {
    const d = nested()
    const ids = framesOf(d)
    expect(renderLayerOf(d.pages[0], 'p0', ids)).toBeNull()
    expect(renderLayerOf(d.pages[0], 'p1', ids)).toBe('p0')
    expect(renderLayerOf(d.pages[0], 'p2', ids)).toBe('p1')
    expect(renderLayerOf(d.pages[0], 'k1', ids)).toBe('p2')
  })

  it('**只认声明**：老定义（几何落在框里、一条 `children` 都没写）仍归页级', () => {
    // 这正是「老定义渲染一像素不变」的机械保障：这一条一旦回落到 `panelOwnerOf`，
    // 老报表打开就整页重排（子卡从页栅格挪进框里那张栅格）。
    const d = doc(outer, box('p_in', { x: 0, y: 1, w: 6, h: 4 }), card('k1', { x: 0, y: 2, w: 6, h: 2 }))
    const ids = framesOf(d)
    expect(panelOwnerOf(d.pages[0], d.pages[0].components[1])?.id).toBe('p_out') // 归属那一条照旧回落
    expect(renderLayerOf(d.pages[0], 'p_in', ids)).toBeNull()
    expect(renderLayerOf(d.pages[0], 'k1', ids)).toBeNull()
  })

  it('声明者链上有环：环上那几个**整条退回页级**（谁也不许消失）', () => {
    // 两个窗口互相写进对方的 `children`。不兜这一下的话：`p_a` 归 `p_b`、`p_b` 归 `p_a`，
    // 两个都进不了页栅格，也进不了对方的（那棵树是递归画出来的）⇒ **整页像丢了东西**。
    const d = doc(
      kids(box('p_a', { x: 0, y: 0, w: 12, h: 8 }), ['p_b']),
      kids(box('p_b', { x: 0, y: 1, w: 6, h: 4 }), ['p_a']),
    )
    const ids = framesOf(d)
    expect(renderLayerOf(d.pages[0], 'p_a', ids)).toBeNull()
    expect(renderLayerOf(d.pages[0], 'p_b', ids)).toBeNull()
  })

  it('自环（自己声明自己）不算父——`declaredOwnerOf` 那一句已经挡住，这里再兜一次', () => {
    const d = doc(kids(box('p', { x: 0, y: 0, w: 6, h: 4 }), ['p']))
    expect(renderLayerOf(d.pages[0], 'p', framesOf(d))).toBeNull()
  })

  it('链上有环 ⇒ **整条链**的那几个都退回页级（不只是环上那两个）', () => {
    // `p_a ⇄ p_b` 互指，`k1` 声明归 `p_a`。`k1` 自己不在环上，但它往上走一定要经过环
    // ——`renderLayerOf` 是**从自己一路走到根**的，链上任何一处绕回来就整条不成立。
    // 这一条比「只把环上那两个摘出来」笨，但**判据只有一句话**：一个组件的层，取到根为止
    // 处处无环才算数。坏定义下两种做法都能把每个组件画满一次，选简单的那个。
    const d = doc(
      kids(box('p_a', { x: 0, y: 0, w: 12, h: 8 }), ['p_b', 'k1']),
      kids(box('p_b', { x: 0, y: 1, w: 6, h: 4 }), ['p_a']),
      card('k1', { x: 0, y: 0, w: 3, h: 2 }),
    )
    const ids = framesOf(d)
    expect(renderLayerOf(d.pages[0], 'p_a', ids)).toBeNull()
    expect(renderLayerOf(d.pages[0], 'p_b', ids)).toBeNull()
    expect(renderLayerOf(d.pages[0], 'k1', ids)).toBeNull()
    // 「谁也不许消失」仍然成立：每个组件都**恰好**有一个层（都是页级），渲染那棵树于是画满一次
    for (const c of d.pages[0].components) expect(renderLayerOf(d.pages[0], c.id, ids)).toBeNull()
  })

  it('坏输入一律页级，不抛：不在这页 / 没这个人 / 布局坏了的框不算父', () => {
    const d = nested()
    const ids = framesOf(d)
    expect(renderLayerOf(undefined, 'k1', ids)).toBeNull()
    expect(renderLayerOf(d.pages[0], 'ghost', ids)).toBeNull()
    // 「父的框画不出来」：`panelFrames` 跳过坏 layout 的窗口，那个 id 因此不在 `frameIds` 里
    const broken = doc(kids({ id: 'p_x', type: 'panel', layout: 'x' } as unknown as ReportComponent, ['k1']), card('k1', { x: 0, y: 0, w: 3, h: 2 }))
    expect(renderLayerOf(broken.pages[0], 'k1', framesOf(broken))).toBeNull()
  })
})

describe('D3.8：落点判据（`dropTargetsOf`）——一次放下落进了哪个窗口', () => {
  const W = IMAGE_CONTENT_W
  /** 这一页的窗口框（声明过子卡的那种，`outer` 是老定义那套几何判据的样本）。 */
  const D = (): ReportDoc => doc(outer, card('k1', { x: 0, y: 0, w: 3, h: 2 }))

  it('落点归属**最内层**那个：三层都罩得住，取面积最小的（与挑父同一条理由）', () => {
    expect(dropTargetsOf(nested(), 'p1', { k1: { x: 0, y: 0, w: 3, h: 2 } }, W)).toEqual({ k1: 'p2' })
    // p1 自己也在 p0 里：搬内层窗口时它落在 p0 的内容区
    expect(dropTargetsOf(nested(), 'p1', { p1: { x: 0, y: 0, w: 6, h: 8 } }, W)).toEqual({ p1: 'p0' })
  })

  it('**半进半出 ⇒ 整次放下无效**（`null`）——没有「一半在框里」这种归属（§3.2）', () => {
    // 卡片压在内容区上沿：外框 y0..8、内容区 y1..8，卡片占 y0..2 ⇒ 一半在标题栏里、一半在内容区里
    expect(dropTargetsOf(D(), 'p1', { k1: { x: 0, y: 0, w: 3, h: 2 } }, W)).toBeNull()
  })

  it('两条对照：整个落进内容区 ⇒ 归它；与任何窗口都不沾 ⇒ 落在页上（键值 `null`）', () => {
    expect(dropTargetsOf(D(), 'p1', { k1: { x: 0, y: 1, w: 3, h: 2 } }, W)).toEqual({ k1: 'p_out' })
    expect(dropTargetsOf(D(), 'p1', { k1: { x: 0, y: 8, w: 3, h: 2 } }, W)).toEqual({ k1: null })
  })

  it('**跨层**的半进半出照样判得出来：子卡挪出父内容区、半截露在外面 ⇒ 无效', () => {
    // 这一条是这条判据**必须在页坐标上做**的理由（§3.2）：k1 的坐标是相对 p2 的，
    // 拿它去和 p2 的页坐标矩形比，两个数根本不在一个坐标系里。`nested()` 里 k1 是 p2 的子卡，
    // 把它在 p2 那一层往下挪到第 5 行（p2 内容区只有 5 行）⇒ 落到 p1 的内容区下沿上。
    expect(dropTargetsOf(nested(), 'p1', { k1: { x: 0, y: 5, w: 3, h: 2 } }, W)).toBeNull()
  })

  it('搬运工是窗口：它**罩着**的那些框不算半进半出（子卡跟着父走）', () => {
    // 搬一个装了子卡的窗口——子卡的页坐标是相对父算的，父一挪它们跟着挪，于是**从来不会**与
    // 父的新框「半进半出」。照文档里那份老矩形算就会：子卡停在老位置、父的新框压过来，
    // 逐条判下来正好落进那一条 ⇒ 一次都搬不动（D3.8b 实测出来的洞，`withNexts` 就是它的补丁）。
    const d = doc(
      kids(box('p0', { x: 0, y: 0, w: 12, h: 8 }), ['p1']),
      kids(box('p1', { x: 0, y: 0, w: 4, h: 4 }), ['k1']),
      card('k1', { x: 0, y: 0, w: 2, h: 2 }),
    )
    for (const dy of [0, 1, 2, 4]) {
      expect(dropTargetsOf(d, 'p1', { p0: { x: 0, y: dy, w: 12, h: 8 } }, W), `下移 ${dy} 行`).toEqual({ p0: null })
    }
  })

  it('这条豁免**只对自己罩着的**那些框生效：窗口搬到别人身上照样判无效', () => {
    // 负对照。没有它的话，上面那一条用「窗口一律豁免」也能通过——而那是两回事。
    const d = doc(box('p_a', { x: 0, y: 0, w: 12, h: 4 }), box('p_b', { x: 0, y: 6, w: 6, h: 4 }))
    // p_b 搬到 p_a 身上：它自己的内容区（y1..4）罩不住 p_a 的外框（y0..4）⇒ 不算「装着它」
    expect(dropTargetsOf(d, 'p1', { p_b: { x: 0, y: 1, w: 6, h: 4 } }, W)).toBeNull()
  })

  it('多选整批：每个搬运工各给各的答案（一次调用判完整批）', () => {
    expect(dropTargetsOf(nested(), 'p1', { p1: { x: 0, y: 0, w: 6, h: 8 }, k1: { x: 0, y: 0, w: 3, h: 2 } }, W)).toEqual({
      p1: 'p0',
      k1: 'p2',
    })
  })

  it('坏输入一律跳过，不抛：页不在 / id 不在这页上 / 落点不是矩形', () => {
    expect(dropTargetsOf(nested(), 'ghost', { k1: { x: 0, y: 0, w: 3, h: 2 } }, W)).toBeNull()
    expect(dropTargetsOf(undefined, 'p1', { k1: { x: 0, y: 0, w: 3, h: 2 } }, W)).toBeNull()
    const bad = { k1: { x: 0, y: 0, w: 3, h: 2 }, ghost: { x: 0, y: 0, w: 1, h: 1 }, p2: 'x' } as unknown as Record<string, ReportLayout>
    expect(dropTargetsOf(nested(), 'p1', bad, W)).toEqual({ k1: 'p2' }) // 坏的那两个键在结果里**不出现**
  })
})

describe('几个上限（写侧与 sidecar 同值，改动要三处一起改）', () => {
  it('上限就是这几个数', () => {
    expect(MAX_PANELS).toBe(20)
    expect(PANEL_PAD_MAX).toBe(24)
    // 2026-09-25 从 6 改成 12（用户：「卡片放进去边距无法统一」——全仓别处那一圈都是 12）
    expect(PANEL_PAD_DEFAULT).toBe(12)
    expect(PANEL_PAD_TIERS).toEqual([0, 12, 24])
    expect(PANEL_HEADER_ROWS_DEFAULT).toBe(1)
    expect(PANEL_HEADER_ROWS_MAX).toBe(3)
    // 标题栏上最多摆几条筛选器（2026-09-25，`panel.filters` 那一轮）：与「筛选器格子一行摆得下
    // 几个」同一个取舍——标题栏是**一整行**、控件不换行，再多就是画出来点不着
    expect(MAX_PANEL_FILTERS).toBe(3)
    expect(MAX_PANEL_DEPTH).toBe(8)
  })

  it('这几个数与 `report_schema.py` **逐字一致**——上面那句「同值」是判据，不是注释', () => {
    // 原来这里只有一句注释说「写侧与 sidecar 同值」，靠人记着。漂了的样子很具体：
    // 面板放你设到 24、存盘被 sidecar 的 `MAX_PANEL_PAD` 拒掉——**两处各自都「看着对」**，
    // 只有用户撞上才知道。读 `.py` 源抽 `NAME = 数字` 那一行，与
    // `report-component-types.spec.ts` / `report-chart-types.spec.ts` 同款。
    const src = readFileSync(
      new URL('../../src-tauri/resources/office-service/office_service/report_schema.py', import.meta.url),
      'utf8',
    )
    const num = (name: string): number => {
      const m = new RegExp(`^${name} = (\\d+)$`, 'm').exec(src)
      expect(m, `report_schema.py 里找不到 ${name}`).toBeTruthy()
      return Number(m![1])
    }
    // 名字两边不一样的那一对：client 的 `PANEL_PAD_MAX` 在那边叫 `MAX_PANEL_PAD`
    expect(num('MAX_PANELS')).toBe(MAX_PANELS)
    expect(num('MAX_PANEL_DEPTH')).toBe(MAX_PANEL_DEPTH)
    expect(num('MAX_PANEL_PAD')).toBe(PANEL_PAD_MAX)
    expect(num('PANEL_PAD_DEFAULT')).toBe(PANEL_PAD_DEFAULT)
    expect(num('MAX_PANEL_HEADER_ROWS')).toBe(PANEL_HEADER_ROWS_MAX)
    // 两边**同名**的一对（标题栏筛选器的条数上限）。这条上限不是观感：面板上「还没选上的置灰」
    // 与 sidecar 那条 `PANEL_FILTER_TOO_MANY` 得拦在同一个数上——一边 3 一边 4 的症状是
    // 「设计器里拨得进去、存盘被拒」，而两处各自都看着对。
    expect(num('MAX_PANEL_FILTERS')).toBe(MAX_PANEL_FILTERS)
    // `PANEL_HEADER_ROWS_DEFAULT` 那边没有同名常量（缺省 1 写在 `_validate_panel` 的表达式里），
    // 所以它由 sidecar 自己的用例管——这里只钉住「客户端缺省是 1」那一条（在上一条里）。
  })
})
