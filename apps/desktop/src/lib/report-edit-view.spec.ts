/** **编辑视角**（画布是连续视图还是分页视图）：归一/存取 ＋ **画布读的是它、不是产物形态**。
 *
 *  用户口径 2026-10-15：「编辑的时候要和 ick 一样的流式，其余保持不动，拖动元件滚动的时候也要和 ICK 那样」。
 *  这一条钉两件事：①本地那份口味的读写（缺省连续、脏值一律归一）；②**画布那几处读点的归属**
 *  —— 读错成 `report.view` 的症状是「产物是分页，画布就只给一页」，而那正是这一轮要拆开的东西。 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_EDIT_VIEW, loadEditView, normalizeEditView, saveEditView } from './report-edit-view'

/** 一个只记账的 localStorage（真机里它会抛，所以这里也要能造出「抛」的那种）。 */
function stubStorage(opts: { throws?: boolean; seed?: string | null } = {}) {
  const store = new Map<string, string>()
  if (opts.seed != null) store.set('report.editView', opts.seed)
  const localStorage = {
    getItem: (k: string) => {
      if (opts.throws) throw new Error('denied')
      return store.get(k) ?? null
    },
    setItem: (k: string, v: string) => {
      if (opts.throws) throw new Error('denied')
      store.set(k, v)
    },
  }
  vi.stubGlobal('window', { localStorage })
  return store
}

describe('编辑视角：归一与存取', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('缺省是**连续**（用户要的就是 ick 那个手感）', () => {
    expect(DEFAULT_EDIT_VIEW).toBe('flow')
  })

  it('归一：只认那两个词，别的（空、大小写、串类型、旧值）一律回缺省', () => {
    expect(normalizeEditView('paged')).toBe('paged')
    expect(normalizeEditView('flow')).toBe('flow')
    for (const bad of [null, undefined, '', 'paged ', 'PAGED', 'continuous', 0, 1, true, {}, []]) {
      expect(normalizeEditView(bad), JSON.stringify(bad)).toBe(DEFAULT_EDIT_VIEW)
    }
  })

  it('读：没存过 ⇒ 缺省', () => {
    stubStorage()
    expect(loadEditView()).toBe(DEFAULT_EDIT_VIEW)
  })

  it('读：存坏了 ⇒ 也回缺省（值住在 localStorage 里，手改 / 旧版本残留都可能）', () => {
    stubStorage({ seed: '"continuous"' })
    expect(loadEditView()).toBe(DEFAULT_EDIT_VIEW)
  })

  it('🔴 localStorage 抛（隐私模式 / 禁用存储）⇒ 读回缺省、写**不抛**出去', () => {
    stubStorage({ throws: true })
    expect(loadEditView()).toBe(DEFAULT_EDIT_VIEW)
    expect(() => saveEditView('paged')).not.toThrow()
  })

  it('写：存进去的是**归一过**的那个值', () => {
    const store = stubStorage()
    saveEditView('paged')
    expect(store.get('report.editView')).toBe('paged')
    saveEditView('flow')
    expect(store.get('report.editView')).toBe('flow')
  })
})

/* ------------------------------ 画布那一侧的读点 ------------------------------ */

describe('🔴 画布读「编辑视角」，产物形态只喂预览', () => {
  // ⚠️ 这一族的写法与 `report-seg-rows.spec.ts` / `i-canvas-chain.spec.ts` 同款：面板与画布没有
  // 组件测试基建，所以**读源码钉形状**（真机那两把尺子另算，见计划里那段）。
  const src = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

  it('画布那三处读点读的是 `editView`（`live` / 空白按下 / 渲染分支）', () => {
    expect(src).toContain("const live = editView === 'paged' || p.id === page.id")
    expect(src).toContain("onPointerDown={editView === 'flow' ? undefined : (e) => onCanvasDown(e, page.id)}")
    expect(src).toContain("{editView === 'flow' ? (")
    // 反面：画布上**不许**再出现「拿产物形态当画布形态」的那两句（改回去这一条就红）
    expect(src).not.toContain("const live = view === 'paged' || p.id === page.id")
    expect(src).not.toContain("{view === 'flow' ? (")
  })

  it('预览那一栏**仍读 `view`**（＝ `report.view`）：产物形态一个字没动', () => {
    expect(src).toContain('const view = draft.report?.view ?? \'paged\'')
    expect(src).toContain('view={view}')
  })

  it('🔴 那颗开关**已按用户口径去掉**（2026-10-16：「直接删除掉这个，只支持分页的」）', () => {
    // 画布恒走分页：状态还在（联合类型，两个分支的代码先留着），但**没有任何地方能改它**
    expect(src).toContain("const [editView] = useState<ReportEditView>('paged')")
    expect(src).not.toContain('setEditView')
    expect(src).toContain("view: draft.report?.view ?? 'paged',")
    expect(src).toContain('onView: (v) => update(setReportMeta(draft, { view: v })),')
  })

  it('编辑态那条工具条里**不再有**那颗开关（文案键也一并没人用了）', () => {
    expect(src).not.toContain("t('ai.report.design.editView.flow'")
    expect(src).not.toContain("t('ai.report.design.editView.label'")
  })
})

describe('🔴 拖动时的贴边连续滚（与 ick 同一套）', () => {
  const src = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const editor = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

  it('三个常量是**共用**的：只加 `export`、不搬家、报表这边不再写一份', () => {
    // ick 那份被 `i-canvas-chain.spec.ts` 逐字钉着（`const EDGE_SCROLL = 48;` 那几条照旧成立）
    expect(editor).toContain('export const EDGE_SCROLL = 48;')
    expect(editor).toContain('export const EDGE_MIN = 2;')
    expect(editor).toContain('export const EDGE_MAX = 26;')
    // 报表这边是 import 来的
    expect(src).toContain("import { EDGE_MAX, EDGE_MIN, EDGE_SCROLL } from './ICanvasEditor'")
    // 反面：不许在自己家里再抄一遍那三个数
    expect(src).not.toContain('const EDGE_SCROLL = 48')
    expect(src).not.toContain('const EDGE_MIN = 2')
  })

  it('滚那一趟是 rAF 自续的，而且**滚完之后**才重算（顺序不能反）', () => {
    expect(src).toContain('raf = window.requestAnimationFrame(tick)')
    expect(src).toContain('const speed = (depth: number) => EDGE_MIN + (EDGE_MAX - EDGE_MIN) * Math.min(1, depth / EDGE_SCROLL)')
    expect(src).toContain('at.y > hr.bottom - EDGE_SCROLL')
    expect(src).toContain('at.y < hr.top + EDGE_SCROLL')
    // 先写 scrollTop、再重算：拿滚过之后的栅格盒当基准（反过来算的是滚动前那一帧）
    const iTop = src.indexOf('host.scrollTop = Math.max(0, Math.min(maxTop, top0 + dy))')
    const iMove = src.indexOf('onDragMoveRef.current?.()')
    expect(iTop, '写 scrollTop 那一句不在了').toBeGreaterThan(-1)
    expect(iMove, '滚完那一句重算不在了').toBeGreaterThan(iTop)
  })

  it('🔴 dnd-kit 自带那套滚动**关掉**（两套一起滚会叠、速度不可预期）', () => {
    expect(src).toContain('autoScroll={false}')
  })

  it('🔴 位移按**内容坐标**算：两个端都现读栅格盒（视图滚了也跟手）', () => {
    expect(src).toContain("scrollerRef.current?.querySelector(`[data-grid=\"${pageId}\"]`)?.getBoundingClientRect() ?? null")
    expect(src).toContain('const now = r ? { x: pointerRef.current.x - r.left, y: pointerRef.current.y - r.top } : pointerRef.current')
    // 两面栅格都挂了 `data-grid`（连续视图每一页各一个、分页视图那一个）
    expect(src).toContain('<div data-grid={p.id} ref={p.id === page.id ? gridRef : undefined}')
    expect(src).toContain('<div data-grid={page.id} ref={gridRef}')
  })
})

/* ------------------------------ 一步起拖 + 跨页搬卡（第 2 期） ------------------------------ */

describe('🔴 一步起拖：任何一页的卡都能直接抓', () => {
  const src = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

  it('两处 `useDraggable` 都不再按 `frozen` 关掉拖拽（非当前页的卡也抓得动）', () => {
    expect(src).toContain("data: { kind: 'move', compId: comp.id } })")
    expect(src).toContain("data: { kind: 'panel', panelId: frame.id } })")
    // 反面：`disabled: frozen` 回来一条这一条就红（那是「非当前页的卡抓不动」的旧口径）
    expect(src).not.toContain('disabled: frozen')
    // 光标也别再按 frozen 退回 pointer（不然抓得动却看着像抓不动）
    expect(src).not.toContain("frozen ? 'pointer' : 'grab'")
  })

  it('会话按**被拖那一件自己所在的那一页**建，并把那一页设成当前页（一次手势）', () => {
    expect(src).toContain("const dragId = data.kind === 'panel' ? data.panelId : data.compId")
    expect(src).toContain("const pg = (draftRef.current.pages ?? []).find((p) => (p.components ?? []).some((c) => c.id === dragId)) ?? page")
    expect(src).toContain('if (pg.id !== page?.id) setPageId(pg.id)')
  })
})

describe('🔴 跨页搬卡：三条边界 + 寄放渲染 + 松手才写模型', () => {
  const src = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

  it('三条边界（单选 / 顶层件 / 指针真压在那一页的栅格上）写在**一处**判据里', () => {
    expect(src).toContain("const canHost = s.kind === 'move' && s.movingIds.length === 1 && s.layer === null && !!targetPage && targetPage !== s.page.id")
    expect(src).toContain('const targetPage = hostPageAt(pointerRef.current)')
  })

  it('命中测试**绕开被拖的那几件**（它们就压在指针底下）', () => {
    expect(src).toContain('for (const el of document.elementsFromPoint(at.x, at.y))')
    expect(src).toContain('if (card && dragged.has(id)) continue')
  })

  it('落点＝（指针在目标页栅格里的位置 − 抓握偏移）÷ 刻度，横向夹在 12 列里', () => {
    expect(src).toContain('x: Math.max(0, Math.round((pointerRef.current.x - r.left - grabRef.current.x) / pitchOf(s.compId)))')
    expect(src).toContain('const l: ReportLayout = { ...raw, x: Math.max(0, Math.min(raw.x, GRID_COLS - raw.w)) }')
  })

  it('渲染那一笔是**寄放**：源页摘掉、目标页接上（模型一动不动 ⇒ 取消不用回滚）', () => {
    expect(src).toContain('const host = drag?.host')
    expect(src).toContain('const page0 =')
    expect(src).toContain('renderLevel(page0, frames')
  })

  it('🔴 松手走 `moveComponentToPage`（**不是** `setLayouts`：那会把目标页的格号写进源页）', () => {
    expect(src).toContain('update(moveComponentToPage(draftRef.current, s.page.id, host.pageId, s.compId, s.rects[s.compId]))')
    // 同页那一条仍是老路（一个字没动）
    // ⚠️ 2026-10-15：落点就是预览那一份（插入槽），`finish` 不再另算 ⇒ 这一句是 `s.rects`。
    // 第二百一十五轮：落版在这一下 —— 表里是「搬运工 ＋ 插入的让位 ＋ 落在线上」
    expect(src).toContain('let next = setLayouts(draftRef.current, s.page.id, { ...s.rects, ...(s.ins?.shifted ?? {}), ...(s.land ?? {}) })')
  })
})

/* ------------------------------ 拖动：卡片浮起来（第 1 期） ------------------------------ */

describe('🔴 拖动中的卡片＝幽灵浮层（置顶、不被裁）', () => {
  const src = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

  it('浮层：不吃事件 + 压得住一切（层级取常量，比浮动动作条那道 10 高）', () => {
    expect(src).toContain('const GHOST_Z = 30')
    expect(src).toContain("style={{ position: 'fixed', left: 0, top: 0, zIndex: GHOST_Z, pointerEvents: 'none', willChange: 'transform' }}")
  })

  it('🔴 搬运工**不在网格里画**（原位只留落点虚框，否则会有两张一样的卡）', () => {
    expect(src).toContain('if (ghostIds.has(comp.id)) continue')
    expect(src).toContain('const ghostIds = useMemo(() => new Set((drag?.ghost ?? []).map((g) => g.comp.id)), [drag])')
  })

  it('原位留一只**占位**（被拖那件走了之后那些行得有东西撑着，否则整页会跳一下）', () => {
    // ⚠️ 占位摆的是**模型里的位置**（`g.comp.layout`），**不是落点** —— 落点由浮层画
    //（2026-10-15 看 ick 之后定的：拖的时候只有手上那一件在动，别人一格不动）。
    expect(src).toContain('gridColumn: `${g.comp.layout.x + 1} / span ${g.comp.layout.w}`')
    expect(src).toContain('if (drag?.slotRect && drag.slotLayer === ownerId && (drag.host?.pageId ?? page.id) === p.id) {')
  })

  it('🔴 手上那一件**跟指针**；插入位置提示落在**版面里**（用户：不能在自己身上标识）', () => {
    // 用户 2026-10-15 两道口径：①「拖动元件要置顶」②「这种提示方式不清晰，不能在自己身上标识」
    // ⇒ 浮层只负责「被拎着」（跟指针、带抓握偏移），提示由版面里那段空档 + 它那圈虚线来说。
    expect(src).toContain('el.style.transform = `translate3d(${Math.round(at.x - grabRef.current.x)}px, ${Math.round(at.y - grabRef.current.y)}px, 0)`')
    // 2026-10-16 第二百一十六轮之二：插入线**移到浮层之上**（画在栅格里会被手里那张卡盖住）
    expect(src).toContain('ref={lineRef}')
    expect(src).not.toContain('key="drop-slot"')
    // 反面：身上那两笔标识（上沿粗线 / 虚线框）不许回来
    expect(src).not.toContain('outlineOffset: 2')
  })

  it('**缩放那一档不浮**（改尺寸时你要看着它长，不是拎着它）', () => {
    expect(src).toContain("const ghost: DragGhostItem[] | undefined =\n      data.kind === 'resize'\n        ? undefined")
  })

  it('尺寸与相对偏移**从 DOM 现量**（网格 gap/行高那笔账只该有一份）', () => {
    expect(src).toContain('out.push({ comp: c, w: Math.round(r.width), h: Math.round(r.height), dx: Math.round(r.left - primary.left), dy: Math.round(r.top - primary.top) })')
  })

  it('网格里那张与浮层上那张共用 `CardVisual`（各画一份＝拎起来那张与放着那张差一截）', () => {
    expect(src).toContain('function CardVisual({')
    const uses = src.split('<CardVisual').length - 1
    expect(uses, '`CardVisual` 的落点应当正好两处（网格里的卡 + 浮层）').toBe(2)
  })

  it('🔴 抓握区＝**整张卡**（外壳那一层），不是里面那圈内容盒', () => {
    // 2026-10-16 真机读数：接线从前挂在 `ReportCard` **里面**那圈内容盒上，而它被 `ReportCard`
    // 的 padding 往里收了 12px ⇒ 卡片最外那一圈**不属于任何一个 draggable**，在窗口里它落在
    // **框那一层**的抓握区里 ⇒ 「按着卡片边儿一拖，整只窗口跟着走」（按 c_9 左边缘 5px 处，
    // 浮层里拎起来的是 1127×1188 的框）。挂到外壳上，卡片的每一点都属于这张卡。
    expect(src).toContain('data-card={comp.id}\n      ref={move.setNodeRef}\n      {...move.listeners}')
    expect(src).toContain('        <div onClick={grab.onClick} style={{ height: \'100%\' }}>')
    // 卡片外壳自己那一下也要拦住冒泡（框那一层、画布外层都挂着 pointerdown）
    expect(src).toContain('        e.stopPropagation()\n        move.listeners?.onPointerDown?.(e)')
  })
})

/* ------------------------------ 拖动：落点以下整体下移（第 2 期） ------------------------------ */

describe('🔴 让位＝纵向推进（插入），不是换位', () => {
  const src = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const lib = readFileSync(new URL('./report-layout.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const design = readFileSync(new URL('./report-design.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

  it('🔴 「换位优先」那一整套**删干净了**（判据只看代码，注释里留着它们是在讲「为什么删」）', () => {
    // ⚠️ 注释里**特意**留着那几个名字（讲这条算法从哪儿来），所以先剥注释再扫代码——
    //    本仓那条老纪律：形状判据别被散文里的源码字样带偏。
    const code = lib.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toContain('escapeSlot')
    expect(code).not.toContain('vacated')
    expect(code).not.toContain('nearestFree')
    expect(code).not.toContain('dist2')
    expect(code).not.toContain('settlesFirst')
  })

  it('只改 y：让位那一步写的是「y + h」（不累积、不横扫，x/w/h 一寸不动）', () => {
    expect(lib).toContain('shifted[c.id] = { ...c.layout, y: c.layout.y + h }')
  })

  it('🔴 落点＝**插入槽**（吸附到流里的一行，从那里往下同列整体下移恰好一件的高）', () => {
    // ⚠️ 2026-10-15 第一百六十三轮：多了一个 `home` 实参（＝按下那一刻那一格）——「从哪边来」
    //    只看它，与指针当下的落点无关（免得槽随手指抖动翻面）。
    // 🔴 **按层喂名单**（第一百六十五轮，用户「窗口改成一样的」三层全一样）：窗口里的子卡
    //    只跟同父兄弟算让位 —— 喂整页那份名单的话，子卡拖动会去挪页级卡片的格号。
    expect(src).toContain('const layerComps = (s.page.components ?? []).filter((c) => s.layerPeers.has(c.id))')
    expect(src).toContain('flowInsert(layerComps, s.movingIds, nexts[s.compId] ?? s.base, s.base)')
    // 🔴 「要放进窗口」那一档在 `flowInsert` 里**直接返回**（那一层一动不动），预览收流也把那几件摘出去
    //    （`hostedIds`）—— 两处同一条判据 `mayDropInto`（压在内容区上 **且装得下**）。
    // 第一百八十二轮：意图改由 **Ctrl** 给之后，`mayDropInto`（压在内容区上就算要放进去）
    // 不再参与 —— 不带 Ctrl 时窗口只是流里的一个块，压到它就让它让位。
    expect(lib).not.toContain('mayDropInto')
    // 🔴 2026-10-16 第二百一十三轮：**归属由指针给，不再看 Ctrl**（用户从三条路里选了「去掉 Ctrl」）
    // 2026-10-16 第二百一十四轮之二：「推走」与「拖入」按**压进去多少**分（过半才算放进去）
    expect(src).toContain('const hostId = pressedInto()')
    expect(src).toContain('return bestShare > 0.5 ? best : null')
    // 拖动中**表里只有搬运工自己**（别人一格不动）—— `hostedIds` 那套随「预览收流」一起没了
    expect(src).toContain('const placed: Record<string, ReportLayout> = { ...nexts }')
    expect(src).toContain('s.slotRect = ins ? ins.slot : null')

    // 🔴 **落点也要过反向折算**（用户 2026-10-16：「拖到外边窗口附近，有可能不会挤其它的，松手后
    //    压在窗口上」）：松手那一步 `reparent` 拿的是**源层**的矩形 ⇒ 留 `nexts` 那份的话，落的是
    //    「折出来的原始位置」，而虚框画的是**吸过缝的槽**（真机读数：虚框在第 9 行、卡落到第 16 行）
    //    ⇒ 让位按槽让、卡却落在下面那些卡身上。`fromTarget` 把槽折回源层，落点＝虚框。
    expect(src).toContain('const fromTarget = (id: string, target: string | null, slot: ReportLayout): ReportLayout => {')
    // 第二百一十五轮：整批的落点归 `landsOf()`（主拖＝线；其余＝各自落点＋同一吸附修正），
    // 而且**只在松手那一下**用（拖动中别人一格不动）
    expect(src).toContain('const landsOf = (): Record<string, ReportLayout> => {')
    expect(src).toContain('s.land = landsOf()')
    expect(src).toContain('out[id] = fromTarget(id, ctrlTarget, slot)')
    // 🔴 **合法性按层判**（槽夹在层内）—— 拖到页顶不该红。
    // 🔴 2026-10-16：判的是**预览那一份**（`shown`），而且**窗口不按 20 行判** —— 框的高由内容
    //    决定（`fitPanelsInPage`），拿 `MAX_LAYOUT_H` 去量它就会「三张 8 行的卡一进框就变红」
    //    （用户那两句「撑不开」/「存盘报纵向越界」就是这么咬在一起的）。
    expect(src).toContain('const fits = Object.entries(shown).every(([id, l]) => {')
    expect(src).toContain('const max = owner !== null && panelIds.has(owner) ? Infinity : MAX_LAYOUT_H')
    // 🔴 **压盖超四分之三就立即越过它**（用户 2026-10-15：「无论从哪个方向拖，只要压盖超三分之三
    //    就要立即变换」）：被压住 > `COVER_SWITCH` 的那张最先算，双向同一把尺子；
    //    「往下越过 ⇒ 落它下沿／往上越过 ⇒ 落它上沿」是那一轮修的正身（早先双向共用一个槽，
    //    往下拖一格收完流等于没动）。
    // 第一百七十轮：压盖那套（3/4 阈值、两把尺子）整支换掉了 —— 现在是**吸附线**：
    // 候选位＝缝（含 0 与最下那条边界），落点＝离指针最近的那条，插进去＝下面整体下移一格。
    expect(lib).toContain('const lines = [...new Set([0, ...band.map((c) => c.layout.y), ...band.map((c) => c.layout.y + c.layout.h)])]')
    expect(lib).toContain('const pool = lines.length ? lines : [Math.max(0, want.y)]')
    // 🔴 **压了但没到线 ⇒ 原位不动**：收流只认 y 的次序，槽越过谁的 `y` 就等于先把先后判反了
    // 反面：老那两支（最早的「换位优先」与后来那个 `cascade` 开关）都不许回来
    expect(src).not.toContain('repelLayoutMany(')
    expect(src).not.toContain('visibleRowsIn(')
  })

  it('🔴 拖动预览走的是**松手那一份算术**（看到的空档＝落下去的空档）', () => {
    // 病根：提交走 `packFlow(setLayouts(rects))`，而 `packFlow` 只认「按 y 的次序 + 从上往下填空」
    // ⇒ 槽的绝对行号会被它改掉。预览不跑同一支 ⇒ 屏幕上停在一处、松手落到另一处
    //（往下拖一格看着整列让开，收完流等于没动 —— 用户「从上往下拖还是不行」的根）。
    // 判据、落点表、渲染读的都是 `shown`（不再拿没排过的那份 place 去判）
    // 🔴 喂给落点表的是**预览那一份**：让位已经把框挪开了，拿模型里的老位置去量，就会
    //    「预览里框明明让开了、屏幕上却整笔变红」。
    // 2026-10-16 逐项核对：多选一起换层时**整批**都记上（从前只记主拖那一张 ⇒ 其余留在原层）
    expect(src).toContain('s.drops = Object.fromEntries(s.movingIds.map((id) => [id, hostId]))')
    expect(src).toContain('s.rects = shown')
    // 🔴 预览那一支与提交那一支**同源**：同一支 `packLayers`（跑到不动点）＋ 同一支
    //    `fitPanelsInPage`（框随内容长；改动漏斗里的 `fitPanelHeights` 也走它）。
    //    ⚠️ **只排搬运工那一层**（2026-10-16 的 `only` 实参）：拖窗口里的子卡不该把页上的卡片
    //    也收一遍流（真机读数：页上 c_49 75→86、c_2 69→80 —— 「窗口内和主画布一样」的矛盾面）。
        // 预览不再跑 `flowPreview`（不再收流、不再长框）—— 只剩「搬运工自己」那一份
    expect(src).not.toContain('flowPreview(s.page, placed')
    expect(src).toContain("const shown: Record<string, ReportLayout> = s.kind === 'resize' ? fitPanelsOver(s.page, placed) : { ...nexts }")
    expect(design).toContain('const moved = packLayers(here, hidden, only)')
    expect(design).toContain('拖动中不跑「框随内容长」')
    // 收流那一支自己（`packLayers` 里那一句）＝「排的是**这一层**，元素交给 `flowPack`」
    expect(design).toContain('return list ? flowPack(list) : {}')
  })

  it('🔴 **换层那一趟也进流**（把插入放到目标那一层去做）——虚框・让位・吸附三样都要有', () => {
    // 用户 2026-10-16：「窗口中的拖出来不正常，浅蓝色框也没有，而且还有拖不出来的，拖出来放哪里
    // 就固定在哪里了」。三条同一个根：Ctrl 那一趟**整套跳过了流**（`if (… && !ctrl)`）——
    // 不画虚框、不吸附（放哪固定哪）。现在折到目标层再跑 `flowInsert`（第一百七十八轮的口径）。
    expect(src).toContain('const ctrlTarget = crossLayer ? hostId : null')
    expect(src).toContain('const crossLayer = !sameLayer')
    expect(src).toContain('s.slotLayer = crossLayer ? ctrlTarget : s.layer')
    expect(src).toContain('ins = flowInsert(tgtComps, s.movingIds, toTarget(s.compId, nexts[s.compId] ?? s.base, ctrlTarget), toTarget(s.compId, s.base, ctrlTarget))')
    // 🔴 **往上拖出框**时它在源层里的相对 `y` 是负数 ⇒ 拿源层那条「y ≥ 0」一量就整笔判非法、
    //    松手弹回（用户那句「还有拖不出来的」）。换层时按**折过去之后**那一份判。
    expect(src).toContain('const rect = inTarget ? toTarget(id, l, ctrlTarget) : l')
    // 虚框在换层那一趟画 `ins.slot`（它在**目标层**的单位里），不是 `shown[compId]`
    expect(src).toContain('s.slotRect = ins ? ins.slot : null')
  })
})

describe('🔴 浮层不能在第一帧闪在左上角（2026-10-15 用户报的）', () => {
  const src = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

  it('首次定位在 `useLayoutEffect` 里跑（提交之后、**绘制之前**）', () => {
    // 2026-10-16 起那一句从「跟指针」换成了 `ghostAnchorOf(...)`：换层那一趟要摆在**落点**上
    // （不然手里那张与虚框错开半张卡 —— 见 `ghostAnchorOf` 顶上那段）。同层那一档它原样返回指针。
    expect(src).toContain('if (drag?.ghost?.length) ghostTo(ghostAnchorOf(drag.slotLayer, drag.slotRect, drag.layer, page.id, pointerRef.current))')
  })

  it('🔴 **换层那一趟浮层摆在落点上**（同层那一档仍跟指针 —— 别顺手改了）', () => {
    expect(src).toContain('if (!slotRect || slotLayer === layer) return pointer')
    expect(src).toContain('if (s.slotRect && s.slotLayer !== s.layer) ghostTo(ghostAnchorOf(s.slotLayer, s.slotRect, s.layer, s.page.id, pointerRef.current))')
  })

  it('反面：`onDragStart` 里那句（那一刻 ref 还没挂上，写不进去）不许回来', () => {
    // 它跑的时候浮层还没挂上 ⇒ 先以 left:0/top:0 画一帧 ⇒ 整个应用左上角闪一下
    expect(src).not.toContain('浮层起手就摆到落点上')
    expect(src).toContain('浮层的**首次定位不在这儿**')
  })
})
