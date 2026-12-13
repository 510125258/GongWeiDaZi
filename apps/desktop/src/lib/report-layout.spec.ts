/** 栅格规则单测。
 *
 *  权威是 sidecar 的 `report_schema._validate_layout`（只管越界、不管重叠），这里是编辑器当场
 *  复述的那一份：越界判定必须与它一致，重叠是这边独有的，吸附取整决定拖拽手感。
 *  真机验拖拽要造可信指针输入（合成 PointerEvent 激活不了 dnd-kit，得走 CDP 的
 *  Input.dispatchMouseEvent），代价大——所以规则全部按纯函数钉在这里。
 */
import { describe, expect, it } from 'vitest'
import {
  canPlace,
  clampPanelResize,
  colPitchOf,
  contains,
  inBounds,
  isPanelHolding,
  moveRect,
  overlaps,
  panelHeaderRowsOf,
  panelInnerOf,
  flowInsert,
  flowPack,
  resizeRect,
  RESIZE_CORNERS,
  ROW_PITCH,
  wrapRect,
} from './report-layout'
import type { ReportComponent, ReportLayout, ReportPage } from './office-client'

const PAGE_ID = 'p1'

function comp(id: string, layout: ReportLayout): ReportComponent {
  return { id, type: 'kpi', layout }
}

/** 一个窗口组件。`panel` 那棵只在需要标题栏行数时才给（缺省就是 1 行）。 */
function hole(id: string, layout: ReportLayout, panel?: ReportComponent['panel']): ReportComponent {
  return { id, type: 'panel', layout, ...(panel ? { panel } : {}) }
}

function page(...components: ReportComponent[]): ReportPage {
  return { id: PAGE_ID, title: '经营概览', components }
}

// 拖动用的列距取一个整数，方便按格断言；真实列距由 colPitchOf 从容器宽度算
const PITCH = 100

describe('ROW_PITCH', () => {
  it('一行 = 48px 行高 + 12px 行距', () => {
    expect(ROW_PITCH).toBe(60)
  })
})

describe('colPitchOf', () => {
  it('12 列均分内容宽，返回值含一个 gap（是列步进不是列宽）', () => {
    // (1180 - 11×12) / 12 + 12
    expect(colPitchOf(1180)).toBeCloseTo(99.3333, 4)
    // 恰好装得下 12 栏 + 11 个 gap
    expect(colPitchOf(12 * 100 + 11 * 12)).toBeCloseTo(112, 6)
  })
})

describe('inBounds（横向与 report_schema 一字不差；纵向只有「不许为负」）', () => {
  it('贴满整宽、贴到底边都算合法', () => {
    expect(inBounds({ x: 0, y: 0, w: 12, h: 2 })).toBe(true)
    expect(inBounds({ x: 0, y: 40, w: 12, h: 20 })).toBe(true) // 底边 60：从前正好是上限，现在只是又一个合法矩形
    expect(inBounds({ x: 11, y: 0, w: 1, h: 1 })).toBe(true)
  })

  it('**纵向没有上限**（2026-09-26「画布不要限制高度」）：底边 61、第 1000 行都合法', () => {
    // 这一条从前是 false —— 「y+h ≤ 60」那句删掉之后它就是合法的了
    expect(inBounds({ x: 0, y: 41, w: 12, h: 20 })).toBe(true)
    expect(inBounds({ x: 0, y: 1000, w: 12, h: 20 })).toBe(true)
  })

  it('越右界、超高、零宽高、负数、非整数一律不合法', () => {
    expect(inBounds({ x: 0, y: 0, w: 13, h: 1 })).toBe(false)
    expect(inBounds({ x: 1, y: 0, w: 12, h: 1 })).toBe(false) // x+w = 13
    expect(inBounds({ x: 0, y: 0, w: 12, h: 21 })).toBe(false)
    expect(inBounds({ x: 0, y: 0, w: 0, h: 1 })).toBe(false)
    expect(inBounds({ x: 0, y: 0, w: 1, h: 0 })).toBe(false)
    expect(inBounds({ x: -1, y: 0, w: 1, h: 1 })).toBe(false)
    expect(inBounds({ x: 0, y: -1, w: 1, h: 1 })).toBe(false)
    expect(inBounds({ x: 0.5, y: 0, w: 1, h: 1 })).toBe(false)
  })
})

describe('overlaps', () => {
  it('相交、包含、同一矩形都算撞', () => {
    expect(overlaps({ x: 0, y: 0, w: 4, h: 2 }, { x: 2, y: 1, w: 4, h: 2 })).toBe(true)
    expect(overlaps({ x: 0, y: 0, w: 6, h: 4 }, { x: 1, y: 1, w: 2, h: 2 })).toBe(true)
    expect(overlaps({ x: 0, y: 0, w: 4, h: 2 }, { x: 0, y: 0, w: 4, h: 2 })).toBe(true)
  })

  it('边贴边不算撞——并排/上下挨着摆是常态', () => {
    expect(overlaps({ x: 0, y: 0, w: 4, h: 2 }, { x: 4, y: 0, w: 4, h: 2 })).toBe(false)
    expect(overlaps({ x: 0, y: 0, w: 4, h: 2 }, { x: 0, y: 2, w: 4, h: 2 })).toBe(false)
    expect(overlaps({ x: 4, y: 2, w: 4, h: 2 }, { x: 0, y: 0, w: 4, h: 2 })).toBe(false)
  })

  it('同列不同行不撞', () => {
    expect(overlaps({ x: 0, y: 0, w: 12, h: 2 }, { x: 0, y: 2, w: 12, h: 2 })).toBe(false)
  })
})

describe('canPlace', () => {
  it('空页摆哪都行（只要在界内）——**第 60 行以下也摆得下**（2026-09-26 画布不再限制高度）', () => {
    expect(canPlace(page(), 'k1', { x: 5, y: 9, w: 3, h: 2 })).toBe(true)
    // 底边 61：这一条从前是 false
    expect(canPlace(page(), 'k1', { x: 5, y: 59, w: 3, h: 2 })).toBe(true)
  })

  it('越界直接不放，与有没有邻居无关', () => {
    expect(canPlace(page(), 'k1', { x: 11, y: 0, w: 2, h: 1 })).toBe(false)  // 越右界
    expect(canPlace(page(), 'k1', { x: 0, y: -1, w: 1, h: 2 })).toBe(false)  // 行号为负
    expect(canPlace(page(), 'k1', { x: 0, y: 0, w: 1, h: 21 })).toBe(false)  // 单张卡超高
  })

  it('**排除自己**——把卡片自己的位置传进去必须算放得下，否则一按下去就判死', () => {
    const p = page(comp('k1', { x: 2, y: 2, w: 4, h: 2 }))
    expect(canPlace(p, 'k1', { x: 2, y: 2, w: 4, h: 2 })).toBe(true)
    expect(canPlace(p, null, { x: 2, y: 2, w: 4, h: 2 })).toBe(false)
  })

  it('撞上邻居不放，贴边可以', () => {
    const p = page(comp('k1', { x: 0, y: 0, w: 6, h: 4 }), comp('c1', { x: 6, y: 0, w: 6, h: 4 }))
    expect(canPlace(p, 'k1', { x: 4, y: 0, w: 4, h: 2 })).toBe(false) // 与 c1 交叠
    expect(canPlace(p, 'k1', { x: 2, y: 0, w: 4, h: 2 })).toBe(true) // 右边缘正好贴到 c1 左边
    expect(canPlace(p, 'k1', { x: 0, y: 4, w: 6, h: 2 })).toBe(true) // 换到下排
  })

  it('components 缺省不炸', () => {
    // 只给 `components` 这一样：`canPlace` 收的是**结构最小**的那一页（`PlacedPage`），
    // 所以这里连 `id` / `title` 都不该有——多写反而通不过类型检查（对象字面量的多余属性）
    expect(canPlace({ components: undefined }, 'k1', { x: 0, y: 0, w: 1, h: 1 })).toBe(true)
  })
})

/** D3.8：**子卡只跟同父兄弟撞**。
 *
 *  为什么要单立一段、而且两条用例长得几乎一样：这里的判据不是「哪两个矩形交叠」，是「这两个矩形
 *  **在不在一套坐标里**」。窗口里的子卡坐标是相对父的（§3.2），页级卡片的坐标是相对页的——两个
 *  `{x:1,y:1}` 说的是两个不同的地方。所以同一份几何要问两遍：**给了 `peers` 与不给**，
 *  答案必须不同（不给那一遍是老路：整页一层，逐位不变）。
 *
 *  `peers` 是**同层成员 id 集**（含搬运工自己）——由 `report-panels.renderLayerOf` 判出来，
 *  本模块判不了（会成环，见文件头）。 */
describe('撞车只在同一层之内算（D3.8）', () => {
  /** 一个占满整页宽的窗口：内容区 12 列 × 9 行。 */
  const SHELL = hole('P', { x: 0, y: 0, w: 12, h: 10 })
  /** 窗口那一层的成员（窗口**自己不在**名单上：它是容器，不是自己的子卡）。 */
  const IN_PANEL = new Set(['a', 'b'])

  it('① 同父两张卡重叠 → 拒（同一个名单里的兄弟，与页级那套判据逐位相同）', () => {
    const p = page(SHELL, comp('a', { x: 0, y: 0, w: 3, h: 2 }), comp('b', { x: 4, y: 0, w: 3, h: 2 }))
    // b 挪到 a 身上：同一层里，交叠 ⇒ 放不下
    expect(canPlace(p, 'b', { x: 0, y: 0, w: 3, h: 2 }, IN_PANEL)).toBe(false)
    // 贴边不算撞（`overlaps` 那条老规矩在层内同样成立）
    expect(canPlace(p, 'b', { x: 3, y: 0, w: 3, h: 2 }, IN_PANEL)).toBe(true)
  })

  it('② 不同父、几何上重叠 → **不撞**（同一份几何，给了名单与不给是两个答案）', () => {
    // `a` 是窗口的子卡（相对坐标），`c1` 是页级卡片（页坐标）。两者的 `layout` 数值上都会落在
    // 「(1,1) 附近」，但那是两个坐标系里的 (1,1) —— 屏幕上根本不是同一个地方。
    const p = page(SHELL, comp('a', { x: 1, y: 1, w: 3, h: 2 }), comp('c1', { x: 1, y: 1, w: 4, h: 3 }))
    const next = { x: 1, y: 1, w: 3, h: 2 }
    expect(canPlace(p, 'a', next, IN_PANEL)).toBe(true) // 名单里只有同层兄弟 ⇒ c1 不成障碍
    expect(canPlace(p, 'a', next)).toBe(false) // 不给名单 = 老路（整页一层）⇒ 撞上 c1
  })

  it('②′ 两个窗口里的子卡**数值一模一样**也不算撞（最狠的那一种）', () => {
    // 两个窗口各装一张 (0,0,3,2)。数值相同、落点也相同——但各自相对自己的父，两个父隔着老远。
    const p = page(
      hole('P', { x: 0, y: 0, w: 6, h: 10 }),
      comp('a', { x: 0, y: 0, w: 3, h: 2 }),
      hole('Q', { x: 6, y: 0, w: 6, h: 10 }),
      comp('b', { x: 0, y: 0, w: 3, h: 2 }),
    )
    expect(canPlace(p, 'b', { x: 0, y: 0, w: 3, h: 2 }, new Set(['b']))).toBe(true)
    // 若是同一层（把 b 也当成页级的），那个位置就与 a 的**页坐标**无关，仍然不撞——
    // 所以这里再钉一条：真拿到一层里去比，撞是撞得上的（判据不是恒真）
    expect(canPlace(p, 'b', { x: 1, y: 1, w: 3, h: 2 }, new Set(['a', 'b']))).toBe(false)
  })

  it('让位也跟着分层：给哪一层的名单，就只有那一层的兄弟让位', () => {
    // b 从 (6,6) 拖到 (0,0)：层内只有 a 要让，而它**只往下挪**（x 一寸不动）
    const a = comp('a', { x: 0, y: 0, w: 3, h: 2 })
    const b = comp('b', { x: 6, y: 6, w: 3, h: 2 })
    const c1 = comp('c1', { x: 0, y: 0, w: 3, h: 2 }) // 页级，几何上正压在 a 身上
    const want = { x: 0, y: 0, w: 3, h: 2 }
    const home = { x: 6, y: 6, w: 3, h: 2 }
    // 窗口那一层：名单里只有 a 与 b ⇒ 动的只有 a（c1 不在这一层，一个字节都不碰）
    expect(flowInsert([a, b], ['b'], want, home).shifted).toEqual({ a: { x: 0, y: 2, w: 3, h: 2 } })
    // 页那一层：a 与 c1 都在名单上 ⇒ 两张都让（两个答案的差别正是「层」的意思）
    expect(Object.keys(flowInsert([a, b, c1], ['b'], want, home).shifted).sort()).toEqual(['a', 'c1'])
  })

  it('🔴 窗口那一层：子卡之间照样插入 + 让位（同一把尺子，只是坐标相对父）', () => {
    // 窗口里的三张子卡（相对坐标）：m 从 (0,6) 往上**整张压住** y ⇒ 越过它 ⇒ 落它上沿
    const kids = [
      comp('x', { x: 0, y: 0, w: 6, h: 3 }),
      comp('y', { x: 0, y: 3, w: 6, h: 3 }),
      comp('m', { x: 0, y: 6, w: 6, h: 3 }),
    ]
    const ins = flowInsert(kids, ['m'], { x: 0, y: 3, w: 6, h: 3 }, { x: 0, y: 6, w: 6, h: 3 })
    expect(ins.slot.y).toBe(3)
    expect(ins.shifted.y).toEqual({ x: 0, y: 6, w: 6, h: 3 })
    expect(ins.shifted.x).toBeUndefined() // 槽上面那一张一格不动
  })
})

describe('moveRect（吸附取整）', () => {
  const base: ReportLayout = { x: 3, y: 2, w: 4, h: 3 }

  it('过半格才跳一格', () => {
    expect(moveRect(base, { dx: 0, dy: 0 }, PITCH)).toEqual(base)
    expect(moveRect(base, { dx: 40, dy: 20 }, PITCH)).toEqual(base)
    expect(moveRect(base, { dx: 60, dy: 40 }, PITCH)).toEqual({ ...base, x: 4, y: 3 })
  })

  it('负方向同样四舍五入（-1.4 格 → 退 1 格，-1.7 格 → 退 2 格）', () => {
    expect(moveRect(base, { dx: -140, dy: -70 }, PITCH)).toEqual({ ...base, x: 2, y: 1 })
    expect(moveRect(base, { dx: -40, dy: -100 }, PITCH)).toEqual({ ...base, x: 3, y: 0 })
    expect(moveRect(base, { dx: -40, dy: -20 }, PITCH)).toEqual(base)
  })

  it('纵距恒为 60，与列距无关', () => {
    expect(moveRect(base, { dx: 0, dy: 60 }, PITCH)).toEqual({ ...base, y: 3 })
    expect(moveRect(base, { dx: 0, dy: 29 }, 999)).toEqual(base) // 不到半格不跳
  })

  it('只动位置，w/h 原样带出（移动越界交给 canPlace 判，不在这里收敛）', () => {
    const out = moveRect(base, { dx: 20 * PITCH, dy: 0 }, PITCH)
    expect(out).toEqual({ x: 23, y: 2, w: 4, h: 3 })
    expect(inBounds(out)).toBe(false)
  })
})

describe('resizeRect（吸附取整 + 收敛到栅格内）', () => {
  const base: ReportLayout = { x: 3, y: 2, w: 4, h: 3 }

  it('往右下拖变宽变高', () => {
    expect(resizeRect(base, { dx: PITCH, dy: ROW_PITCH }, PITCH)).toEqual({ ...base, w: 5, h: 4 })
    expect(resizeRect(base, { dx: 40, dy: 20 }, PITCH)).toEqual(base)
  })

  it('缩不到 1 格以下', () => {
    expect(resizeRect(base, { dx: -10 * PITCH, dy: -10 * ROW_PITCH }, PITCH)).toEqual({ ...base, w: 1, h: 1 })
  })

  it('拖出右边界就停在右边界，**不产出越界矩形**（越界会被 canPlace 判死，手感成整卡卡住）', () => {
    const out = resizeRect({ x: 8, y: 0, w: 2, h: 2 }, { dx: 5 * PITCH, dy: 0 }, PITCH)
    expect(out).toEqual({ x: 8, y: 0, w: 4, h: 2 }) // 12 - 8 = 4
    expect(inBounds(out)).toBe(true)
  })

  it('只有高度收敛到 20 行；**底边往南拖不再收敛**（2026-09-26 画布往下长）', () => {
    expect(resizeRect({ x: 0, y: 0, w: 2, h: 2 }, { dx: 0, dy: 100 * ROW_PITCH }, PITCH)).toEqual({ x: 0, y: 0, w: 2, h: 20 })
    // 从前这一条停在底边 60（h=5）；现在拖 10 格就是 10 格 —— 底边 67
    expect(resizeRect({ x: 0, y: 55, w: 2, h: 2 }, { dx: 0, dy: 10 * ROW_PITCH }, PITCH)).toEqual({ x: 0, y: 55, w: 2, h: 12 })
  })

  it('起点合法时，结果必然在界内', () => {
    for (let dx = -20; dx <= 20; dx += 3) {
      for (let dy = -20; dy <= 20; dy += 3) {
        const out = resizeRect({ x: 2, y: 4, w: 3, h: 3 }, { dx: dx * PITCH, dy: dy * ROW_PITCH }, PITCH)
        expect(inBounds(out)).toBe(true)
      }
    }
  })
})

describe('resizeRect 的另外三个角：拖哪个角就动那两条边，对面的边钉住', () => {
  const base: ReportLayout = { x: 3, y: 2, w: 4, h: 3 } // 右边 7、底边 5

  it('四个角各拖一格：动的都是自己那两条边', () => {
    expect(resizeRect(base, { dx: PITCH, dy: ROW_PITCH }, PITCH, 'se')).toEqual({ x: 3, y: 2, w: 5, h: 4 })
    expect(resizeRect(base, { dx: -PITCH, dy: ROW_PITCH }, PITCH, 'sw')).toEqual({ x: 2, y: 2, w: 5, h: 4 })
    expect(resizeRect(base, { dx: PITCH, dy: -ROW_PITCH }, PITCH, 'ne')).toEqual({ x: 3, y: 1, w: 5, h: 4 })
    expect(resizeRect(base, { dx: -PITCH, dy: -ROW_PITCH }, PITCH, 'nw')).toEqual({ x: 2, y: 1, w: 5, h: 4 })
  })

  it('往里缩同样只剩 1 格：西/北那条边不许越过对面（否则 w/h 会算成 0 或负数）', () => {
    expect(resizeRect(base, { dx: 10 * PITCH, dy: 10 * ROW_PITCH }, PITCH, 'nw')).toEqual({ x: 6, y: 4, w: 1, h: 1 })
    expect(resizeRect(base, { dx: 10 * PITCH, dy: 0 }, PITCH, 'sw')).toEqual({ x: 6, y: 2, w: 1, h: 3 })
    expect(resizeRect(base, { dx: 0, dy: 10 * ROW_PITCH }, PITCH, 'ne')).toEqual({ x: 3, y: 4, w: 4, h: 1 })
  })

  it('往外拖出界时那条边停在边界：左/上到 0，右到 12 列', () => {
    expect(resizeRect(base, { dx: -10 * PITCH, dy: -10 * ROW_PITCH }, PITCH, 'nw')).toEqual({ x: 0, y: 0, w: 7, h: 5 })
    expect(resizeRect(base, { dx: 10 * PITCH, dy: 0 }, PITCH, 'ne')).toEqual({ x: 3, y: 2, w: 9, h: 3 })
  })

  it('h=20 的上限：往北拖一样要收敛（此时 bottom 不动，MAX_BOTTOM 兜不住）', () => {
    expect(resizeRect({ x: 0, y: 30, w: 2, h: 1 }, { dx: 0, dy: -30 * ROW_PITCH }, PITCH, 'nw')).toEqual({ x: 0, y: 11, w: 2, h: 20 })
    expect(resizeRect({ x: 2, y: 30, w: 2, h: 1 }, { dx: 0, dy: -30 * ROW_PITCH }, PITCH, 'ne')).toEqual({ x: 2, y: 11, w: 2, h: 20 })
  })

  it('起点合法时，**八颗**怎么拖结果都在界内', () => {
    for (const corner of RESIZE_CORNERS) {
      for (let dx = -20; dx <= 20; dx += 3) {
        for (let dy = -20; dy <= 20; dy += 3) {
          expect(inBounds(resizeRect({ x: 2, y: 4, w: 3, h: 3 }, { dx: dx * PITCH, dy: dy * ROW_PITCH }, PITCH, corner))).toBe(true)
        }
      }
    }
  })
})

describe('🔴 四边中点那四颗（第九十五轮）：只动**一个方向**，另一轴一条边都不动', () => {
  const base: ReportLayout = { x: 3, y: 2, w: 4, h: 3 } // 右边 7、底边 5

  it('名单是八颗、顺时针（画手柄的次序就是它）', () => {
    expect(RESIZE_CORNERS).toEqual(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'])
    expect(new Set(RESIZE_CORNERS).size).toBe(8)
  })

  it('东/西：只改 x/w —— **h 与纵向位置一个字节不动**（阴性对照：dy 给足 5 行也不许动）', () => {
    expect(resizeRect(base, { dx: PITCH, dy: 5 * ROW_PITCH }, PITCH, 'e')).toEqual({ x: 3, y: 2, w: 5, h: 3 })
    expect(resizeRect(base, { dx: -PITCH, dy: -5 * ROW_PITCH }, PITCH, 'w')).toEqual({ x: 2, y: 2, w: 5, h: 3 })
  })

  it('北/南：只改 y/h —— **x/w 一个字节不动**（阴性对照：dx 给足 5 列也不许动）', () => {
    expect(resizeRect(base, { dx: 5 * PITCH, dy: -ROW_PITCH }, PITCH, 'n')).toEqual({ x: 3, y: 1, w: 4, h: 4 })
    expect(resizeRect(base, { dx: 5 * PITCH, dy: ROW_PITCH }, PITCH, 's')).toEqual({ x: 3, y: 2, w: 4, h: 4 })
  })

  it('边界与四角**同规**：西不许越过对面那条边、右停在 12 列、上停在 0 行', () => {
    expect(resizeRect(base, { dx: 10 * PITCH, dy: 0 }, PITCH, 'w')).toEqual({ x: 6, y: 2, w: 1, h: 3 })
    expect(resizeRect(base, { dx: -10 * PITCH, dy: 0 }, PITCH, 'w')).toEqual({ x: 0, y: 2, w: 7, h: 3 })
    expect(resizeRect(base, { dx: 10 * PITCH, dy: 0 }, PITCH, 'e')).toEqual({ x: 3, y: 2, w: 9, h: 3 })
    expect(resizeRect(base, { dx: 0, dy: 10 * ROW_PITCH }, PITCH, 'n')).toEqual({ x: 3, y: 4, w: 4, h: 1 })
    expect(resizeRect(base, { dx: 0, dy: -10 * ROW_PITCH }, PITCH, 'n')).toEqual({ x: 3, y: 0, w: 4, h: 5 })
  })

  it('h=20 的上限：`n` 往北拖一样收敛（bottom 钉住）', () => {
    expect(resizeRect({ x: 0, y: 30, w: 2, h: 1 }, { dx: 0, dy: -30 * ROW_PITCH }, PITCH, 'n')).toEqual({ x: 0, y: 11, w: 2, h: 20 })
    expect(resizeRect({ x: 2, y: 30, w: 2, h: 1 }, { dx: 0, dy: 30 * ROW_PITCH }, PITCH, 's')).toEqual({ x: 2, y: 30, w: 2, h: 20 })
  })

  it('🔴 阴性对照：`e`/`w` 那两颗**整段跳过**纵向上限 —— 横着拖不许把卡片拖矮', () => {
    // 往南拖满 100 行：`s` 停在 20 行（上限照旧管得住）
    expect(resizeRect({ x: 0, y: 0, w: 2, h: 3 }, { dx: 0, dy: 100 * ROW_PITCH }, PITCH, 's').h).toBe(20)
    // 而一份**本来就高过上限**的（h=30，不该有、但真出现时也不许被横着那一拖改矮）
    const tall = { x: 0, y: 0, w: 2, h: 30 }
    expect(resizeRect(tall, { dx: 3 * PITCH, dy: 100 * ROW_PITCH }, PITCH, 'e')).toEqual({ x: 0, y: 0, w: 5, h: 30 })
  })
})

/** 窗口（W 轮）在**栅格算术**这一层的东西：内容区那条式子、放不放得行、缩到哪里停。
 *  窗口的归属判据只此一份（`report-layout` 算几何、`report-panels` 画框），所以这几条既是
 *  写侧的规矩也是画侧的几何——两处读的必须是同一个函数，分开算就是「屏幕上在框里、导出判成
 *  重叠」这类不一致的温床。 */
describe('窗口的内容区与标题栏行数', () => {
  it('内容区 = 外框去掉标题栏那几行（x/w 不动，只有 y 下移、h 减少）', () => {
    expect(panelInnerOf({ layout: { x: 2, y: 3, w: 6, h: 5 }, panel: { headerRows: 2 } })).toEqual({
      x: 2,
      y: 5,
      w: 6,
      h: 3,
    })
  })

  it('标题栏行数：缺省 1、钳在 1..3、坏值回落缺省（不信任文档）', () => {
    expect(panelHeaderRowsOf({})).toBe(1)
    expect(panelHeaderRowsOf({ panel: {} })).toBe(1)
    expect(panelHeaderRowsOf({ panel: { headerRows: 3 } })).toBe(3)
    expect(panelHeaderRowsOf({ panel: { headerRows: 9 } })).toBe(3)
    expect(panelHeaderRowsOf({ panel: { headerRows: 0 } })).toBe(1)
    expect(panelHeaderRowsOf({ panel: { headerRows: -2 } })).toBe(1)
    expect(panelHeaderRowsOf({ panel: { headerRows: 2.4 } })).toBe(2)
    for (const bad of [NaN, Infinity, '2', null]) expect(panelHeaderRowsOf({ panel: { headerRows: bad as number } })).toBe(1)
  })

  it('框矮到标题栏就吃光时内容区是 0 高（**不是负数**——负高度会让 `contains` 一律判假）', () => {
    expect(panelInnerOf({ layout: { x: 0, y: 0, w: 4, h: 1 }, panel: { headerRows: 1 } }).h).toBe(0)
    expect(panelInnerOf({ layout: { x: 0, y: 0, w: 4, h: 2 }, panel: { headerRows: 3 } }).h).toBe(0)
  })
})

describe('窗口的「罩住」：`isPanelHolding`', () => {
  const HOLE = { id: 'p1', type: 'panel' as const, layout: { x: 0, y: 0, w: 12, h: 6 }, panel: { headerRows: 1 } }

  it('整个落在内容区里 = 罩住；半进半出、落在标题栏那一行 = 没罩住', () => {
    expect(isPanelHolding(HOLE, { x: 1, y: 1, w: 4, h: 4 })).toBe(true)
    expect(isPanelHolding(HOLE, { x: 1, y: 0, w: 4, h: 1 })).toBe(false)
    expect(isPanelHolding(HOLE, { x: 1, y: 1, w: 4, h: 6 })).toBe(false)
    // 非窗口永远不罩住谁
    expect(isPanelHolding(comp('k1', { x: 0, y: 0, w: 12, h: 6 }), { x: 1, y: 1, w: 2, h: 2 })).toBe(false)
  })

  it('嵌套：**别的窗口**落在我的内容区里也算我罩着（层数由 `MAX_PANEL_DEPTH` 单独管）', () => {
    expect(isPanelHolding(HOLE, { x: 1, y: 1, w: 6, h: 4 })).toBe(true)
  })
})

describe('canPlace 遇上窗口：唯一的例外是「放进窗口」', () => {
  const HOLE = { id: 'p1', type: 'panel' as const, layout: { x: 0, y: 0, w: 12, h: 6 }, panel: { headerRows: 1 } }

  it('完全落进内容区 → 放行（不排除这条的话卡片永远放不进窗口，而窗口这一轮要的就是这个）', () => {
    expect(canPlace(page(HOLE), 'k1', { x: 1, y: 1, w: 4, h: 4 })).toBe(true)
  })

  it('半进半出 → 不放（归属要么整个进内容区、要么不进去，中间态没有唯一答案）', () => {
    expect(canPlace(page(HOLE), 'k1', { x: 1, y: 0, w: 4, h: 1 })).toBe(false)
    expect(canPlace(page(HOLE), 'k1', { x: 10, y: 1, w: 4, h: 4 })).toBe(false)
  })

  it('搬运工自己是一个窗口时，它罩住的那张卡不算撞车——否则窗口一动都动不了', () => {
    const kid = comp('k1', { x: 0, y: 1, w: 4, h: 4 })
    const p = page(HOLE, kid)
    // 把窗口拖回它自己当前的位置：撞上的正是它自己的子卡，必须放行
    expect(canPlace(p, 'p1', HOLE.layout)).toBe(true)
    // 同一张卡在一个**别的**窗口的范围里：那个窗口罩得住它，也放行（对称的一条）
    expect(canPlace(page(HOLE, kid), 'p1', { x: 0, y: 0, w: 12, h: 8 })).toBe(true)
    // 卡露在窗口外面（窗口缩到 12×3，内容区只剩 y1..3）就照样判撞
    expect(canPlace(page(HOLE, kid), 'p1', { x: 0, y: 0, w: 12, h: 3 })).toBe(false)
  })
})

describe('clampPanelResize：子卡是地板，缩到装不下就停住', () => {
  const KID = comp('k1', { x: 2, y: 2, w: 4, h: 3 })
  const HOLE = { id: 'p1', type: 'panel' as const, layout: { x: 0, y: 0, w: 12, h: 8 }, panel: { headerRows: 1 } }
  const P = page(HOLE, KID)

  it('没有子卡就原样返回（空框随便缩）', () => {
    const next = { x: 0, y: 0, w: 4, h: 2 }
    expect(clampPanelResize(page(HOLE), HOLE, next)).toEqual(next)
  })

  it('拖右下角往里缩：x/y 不动，宽高停在「刚好罩住子卡」那一条线上', () => {
    // 子卡右沿 6、下沿 5 → 内容区至少要 x0..6、y1..5，外框即 w≥6、h≥5
    expect(clampPanelResize(P, HOLE, { x: 0, y: 0, w: 3, h: 3 })).toEqual({ x: 0, y: 0, w: 6, h: 5 })
    // 缩到刚好够：一寸不让（这条正是「子卡是地板」的意思）
    expect(clampPanelResize(P, HOLE, { x: 0, y: 0, w: 6, h: 5 })).toEqual({ x: 0, y: 0, w: 6, h: 5 })
    // 还够大就照来（钳制只往**外**让，不会把框撑大）
    expect(clampPanelResize(P, HOLE, { x: 0, y: 0, w: 9, h: 7 })).toEqual({ x: 0, y: 0, w: 9, h: 7 })
  })

  it('拖左上角（西/北那两条边在动）：右下角钉住，x 不越过子卡左沿、y 不越过「子卡顶 − 标题栏」', () => {
    // 子卡 x=2 → x ≤ 2；子卡 y=2、标题栏 1 行 → y ≤ 1
    expect(clampPanelResize(P, HOLE, { x: 5, y: 4, w: 4, h: 4 }, 'nw')).toEqual({ x: 2, y: 1, w: 10, h: 7 })
    // 拖过头（框整个装不下子卡）时同样停在界上——不会产出「子卡露在外面」的矩形
    expect(clampPanelResize(P, HOLE, { x: 11, y: 7, w: 1, h: 1 }, 'nw')).toEqual({ x: 2, y: 1, w: 10, h: 7 })
  })

  it('**嵌套窗口也在地板上**：缩不进里层那个窗口的包围盒', () => {
    const inner = hole('p2', { x: 2, y: 2, w: 6, h: 4 })
    const p = page(HOLE, inner)
    // 里层窗口 x2..8、y2..6 → 内容区至少要罩住它：外框 w≥8、h≥6（y1..6 再加标题栏一行）
    expect(clampPanelResize(p, HOLE, { x: 0, y: 0, w: 4, h: 2 })).toEqual({ x: 0, y: 0, w: 8, h: 6 })
    // 拖左上角同理：x 不越过 2、y 不越过「2 − 标题栏 1 行」
    expect(clampPanelResize(p, HOLE, { x: 9, y: 6, w: 1, h: 1 }, 'nw')).toEqual({ x: 2, y: 1, w: 10, h: 7 })
  })

  it('已经露在外面的子卡不参与钳制（名单取的是**文档里当下罩住的**那些，不是 `next` 那份）', () => {
    // 子卡在 y=20 处，压根不在这个框里 → 地板名单为空 → 随便缩
    const far = comp('k9', { x: 0, y: 20, w: 4, h: 2 })
    expect(clampPanelResize(page(HOLE, far), HOLE, { x: 0, y: 0, w: 1, h: 1 })).toEqual({ x: 0, y: 0, w: 1, h: 1 })
  })

  it('🔴 四边中点同一条地板（第九十五轮）：拖西边时东边钉住、地板只往西让', () => {
    // 子卡 x=2 → x ≤ 2（西边推到子卡左沿就停），东边 12 钉住 ⇒ w = 12 − 2 = 10
    expect(clampPanelResize(P, HOLE, { x: 5, y: 0, w: 7, h: 8 }, 'w')).toEqual({ x: 2, y: 0, w: 10, h: 8 })
    // 没到地板上就照来（钳制只往**外**让）
    expect(clampPanelResize(P, HOLE, { x: 1, y: 0, w: 11, h: 8 }, 'w')).toEqual({ x: 1, y: 0, w: 11, h: 8 })
    // 拖北边：y ≤ 子卡顶 − 标题栏 1 行 = 1，南边 8 钉住
    expect(clampPanelResize(P, HOLE, { x: 0, y: 4, w: 12, h: 4 }, 'n')).toEqual({ x: 0, y: 1, w: 12, h: 7 })
    // 拖南边：高度地板罩住子卡下沿 5
    expect(clampPanelResize(P, HOLE, { x: 0, y: 0, w: 12, h: 2 }, 's')).toEqual({ x: 0, y: 0, w: 12, h: 5 })
    // 拖东边：宽度地板罩住子卡右沿 6
    expect(clampPanelResize(P, HOLE, { x: 0, y: 0, w: 3, h: 8 }, 'e')).toEqual({ x: 0, y: 0, w: 6, h: 8 })
  })
})

describe('clampPanelResize 遇上**声明过的**子卡（D3.4）：相对坐标那一套，只抬东/南两条边', () => {
  /** 声明了两张子卡的窗口（`children` 顶格在组件上，D3.1）。子卡坐标是**相对父的内容区**的
   *  ——内容区在相对坐标里就是 `{0, 标题栏行数, w, h − 标题栏行数}`，所以地板算式不用换任何单位，
   *  也不该拿 `isPanelHolding`（那是页绝对那个世界的判据）去量它们。 */
  const HOLE = { id: 'p1', type: 'panel' as const, layout: { x: 3, y: 4, w: 12, h: 8 }, panel: { headerRows: 2 }, children: ['k1', 'k2'] }
  const K1 = comp('k1', { x: 1, y: 0, w: 4, h: 3 })
  const K2 = comp('k2', { x: 0, y: 4, w: 6, h: 2 })
  const P = page(HOLE, K1, K2)

  it('地板 = 相对坐标里的右/下边界；高度还要装得下标题栏那几行', () => {
    // 右边界 max(1+4, 0+6) = 6；下边界 max(0+3, 4+2) = 6 → h ≥ 标题栏 2 + 6 = 8
    expect(clampPanelResize(P, HOLE, { x: 3, y: 4, w: 2, h: 2 })).toEqual({ x: 3, y: 4, w: 6, h: 8 })
    // 刚好够：一寸不让；够大：照来（钳制只往**外**让）
    expect(clampPanelResize(P, HOLE, { x: 3, y: 4, w: 6, h: 8 })).toEqual({ x: 3, y: 4, w: 6, h: 8 })
    expect(clampPanelResize(P, HOLE, { x: 3, y: 4, w: 9, h: 9 })).toEqual({ x: 3, y: 4, w: 9, h: 9 })
  })

  it('**x/y 一动不动**：西、北两条边不是约束——框挪到哪儿，内容区与子卡跟着（相对坐标）', () => {
    // 拖左上角也一样：声明过的那一支只抬 w/h。这点与几何那一支**刻意不同**——那边 `x`/`y` 是要动的
    // （子卡的页坐标钉在页上），这边子卡跟着框走，半径没变，没有可钳的东西。
    expect(clampPanelResize(P, HOLE, { x: 9, y: 9, w: 2, h: 2 }, 'nw')).toEqual({ x: 9, y: 9, w: 6, h: 8 })
  })

  it('声明过的一律不参与几何那一支：两个坐标系不能混着比', () => {
    // 同样两张子卡、同样的坐标，**只差一个 `children` 键**，地板就不同。差别有两处，都不是小事：
    // ① `k1` 的相对坐标**凑巧**在页坐标里也落在内容区里（`x=3,y=2` 撞进 `0..12 / 1..8`），几何那一支
    //    会把它当成「页绝对的老式子卡」算进去，且算出来的下边界是 `5`——比「标题栏 1 行 + 5」**少一行**，
    //    于是能把框缩到刚好切掉子卡；
    // ② `k2` 的相对 y 是 0，落在标题栏那一行上，几何那一支**根本扫不到它**（`isPanelHolding` 说不在
    //    内容区里）——右边界少算 5 列，框能一路缩到把 k2 甩到外面。
    const bare = { id: 'p9', type: 'panel' as const, layout: { x: 0, y: 0, w: 12, h: 8 }, panel: { headerRows: 1 } }
    const declared = { ...bare, children: ['k1', 'k2'] }
    const k1 = comp('k1', { x: 3, y: 2, w: 4, h: 3 })
    const k2 = comp('k2', { x: 9, y: 0, w: 3, h: 1 })
    const next = { x: 0, y: 0, w: 1, h: 1 }
    expect([isPanelHolding(bare, k1.layout), isPanelHolding(bare, k2.layout)]).toEqual([true, false])
    // 几何那一支：只有 k1 算数 → w ≥ 7、h ≥ 5（k2 那 3 列与标题栏那一行都没进地板）
    expect(clampPanelResize(page(bare, k1, k2), bare, next)).toEqual({ x: 0, y: 0, w: 7, h: 5 })
    // 声明那一支：两张都算数 → w ≥ 12、h ≥ 1 + 5 = 6
    expect(clampPanelResize(page(declared, k1, k2), declared, next)).toEqual({ x: 0, y: 0, w: 12, h: 6 })
  })

  it('一条 `children` 都没有、或写了个空数组：走的还是几何那一支（与从前逐位相同）', () => {
    // 「没有这个键」= 这份定义是 D3 之前写的；`[]` = 作者说「里面没人」。**钳制这一处两者同一件事**
    // （都不算声明），而空数组退回几何名单恰好也扫不到人——所以两条路给出同一个答案。
    const bare = { id: 'p1', type: 'panel' as const, layout: { x: 0, y: 0, w: 12, h: 8 }, panel: { headerRows: 1 } }
    const kid = comp('k1', { x: 2, y: 2, w: 4, h: 3 })
    for (const hole of [bare, { ...bare, children: [] as string[] }]) {
      expect(clampPanelResize(page(hole, kid), hole, { x: 0, y: 0, w: 3, h: 3 })).toEqual({ x: 0, y: 0, w: 6, h: 5 })
    }
  })

  it('声明过但**文档里没有那一张**（坏定义）：跳过它，不抛', () => {
    // 读侧容错那条口径：宁可少钳一点，也不能因为一段坏 JSON 让缩放手势抛出去
    const lonely = { ...HOLE, children: ['k1', 'ghost', '', 'k1'] }
    // 只剩 k1 算数：右边界 1+4=5、下边界 3 → w ≥ 5、h ≥ 2+3 = 5
    expect(clampPanelResize(page(lonely, K1), lonely, { x: 3, y: 4, w: 1, h: 1 })).toEqual({ x: 3, y: 4, w: 5, h: 5 })
    // `layout` 不是对象的那一张同样跳过
    const broken = { ...HOLE, children: ['k1', 'k2'] }
    const noLayout = { id: 'k2', type: 'kpi' } as ReportComponent
    expect(clampPanelResize(page(broken, K1, noLayout), broken, { x: 3, y: 4, w: 1, h: 1 })).toEqual({ x: 3, y: 4, w: 5, h: 5 })
  })
})

describe('wrapRect：「把这几张卡装进一个新窗口」要的那份几何', () => {
  it('空表返回 null（没东西可圈，调用方据此不给这个入口）', () => {
    expect(wrapRect([])).toBeNull()
  })

  it('外接矩形 + 顶上留标题栏那几行；y 已经在 0 以上时不用挪卡（shift = 0）', () => {
    const got = wrapRect([{ x: 1, y: 3, w: 4, h: 2 }, { x: 5, y: 4, w: 3, h: 3 }])
    // 外接矩形 x1..8、y3..7，标题栏一行 → y = 2、h = 7-3+1 = 5
    expect(got).toEqual({ rect: { x: 1, y: 2, w: 7, h: 5 }, shift: 0 })
  })

  it('最上面那张在第 0 行时：框不能顶出页外，于是**整批下移**一行（shift 报给调用方）', () => {
    // 这正是 `starterReport` 出来的样子：所有卡都在第 0 行
    expect(wrapRect([{ x: 0, y: 0, w: 3, h: 2 }])).toEqual({ rect: { x: 0, y: 0, w: 3, h: 3 }, shift: 1 })
    expect(wrapRect([{ x: 0, y: 0, w: 3, h: 2 }, { x: 6, y: 2, w: 3, h: 2 }])).toEqual({
      rect: { x: 0, y: 0, w: 9, h: 5 },
      shift: 1,
    })
  })

  it('标题栏行数可调：两行时下移两行（shift 跟着 `rows` 走）', () => {
    expect(wrapRect([{ x: 0, y: 0, w: 3, h: 2 }], 2)).toEqual({ rect: { x: 0, y: 0, w: 3, h: 4 }, shift: 2 })
    // 已经空出一行时，两行标题栏就还差一行
    expect(wrapRect([{ x: 0, y: 1, w: 3, h: 2 }], 2)?.shift).toBe(1)
  })

  it('`shift` 与 `rect` 自洽：下移之后每一张都整个落在内容区里', () => {
    const batch = [{ x: 1, y: 0, w: 4, h: 2 }, { x: 5, y: 1, w: 3, h: 4 }]
    const { rect, shift } = wrapRect(batch, 1)!
    const inner = panelInnerOf({ layout: rect, panel: { headerRows: 1 } })
    for (const r of batch) expect(contains(inner, { ...r, y: r.y + shift })).toBe(true)
  })
})

describe('🔴 flowPack（纵向自动排列，2026-10-15）', () => {
  // 用户口径「没有纵向自动排列」；ick 那边这一档是**唯一**那一档（`I_CANVAS_FLOW_DEFAULTS.flow = true`），
  // 口径照它的 `packRows`：次序 (y, x)、**并排的同一行**、行从 0 起逐行往下码 ⇒ 空档合上。
  const at = (id: string, x: number, y: number, w = 6, h = 3) => comp(id, { x, y, w, h })

  it('空档合上：上面那张多高，第二张就贴到它下面', () => {
    const out = flowPack([at('a', 0, 0, 12, 2), at('b', 0, 9, 12, 2)])
    expect(out).toEqual({ b: { x: 0, y: 2, w: 12, h: 2 } })
  })

  it('🔴 并排的留在同一行（「水平也能支持多个摆放」）：两列都不动', () => {
    const out = flowPack([at('a', 0, 0), at('b', 6, 0)])
    expect(out).toEqual({})
  })

  it('行高＝这一行最高的那张，下一行从它下面起', () => {
    // a(0,0,6×2) 与 b(6,0,6×4) 并排一行 ⇒ 行高 4；c 落下 4 行
    const out = flowPack([at('a', 0, 0, 6, 2), at('b', 6, 0, 6, 4), at('c', 0, 6, 12, 2)])
    expect(out.c).toEqual({ x: 0, y: 4, w: 12, h: 2 })
  })

  it('🔴 上面有**装得下的空位**就提上去（用户 2026-10-15：「如果上面位置的宽度够下面的元素，那也要自动上去」）', () => {
    // 左上那张只占左半、右半那一列空着 ⇒ 下面那张 6 栏宽的卡提到上面那一行里去
    const p = page(at('a', 0, 0, 6, 4), at('b', 6, 4, 6, 2))
    const out = flowPack(p.components as never)
    expect(out.b).toEqual({ x: 6, y: 0, w: 6, h: 2 })
    // 上面那张本来就在顶上 ⇒ 不动（只回报真挪了的）
    expect(out.a).toBeUndefined()
  })

  it('⚠️ 代价：行内原先的**错位**会被抚平（「尽量往上」的定义就是这个）', () => {
    // b 比 a 低一行（错位排）、两张并排不同列 ⇒ 「尽量往上」把它齐到同一行
    const p = page(at('a', 0, 3, 6, 2), at('b', 6, 4, 6, 2))
    const out = flowPack(p.components as never)
    expect(out.a).toEqual({ x: 0, y: 0, w: 6, h: 2 })
    expect(out.b).toEqual({ x: 6, y: 0, w: 6, h: 2 })
  })

  it('幂等：排完再排一遍，一张都不动（所以能挂在每一次改动上）', () => {
    const once = page(at('a', 0, 4, 12, 2), at('b', 0, 9, 12, 3))
    const moved = flowPack(once.components as never)
    const packed = page(...(once.components ?? []).map((c) => comp(c.id, moved[c.id] ?? c.layout)))
    expect(flowPack(packed.components as never)).toEqual({})
  })

  it('只回报真挪了的（没挪的不写，免得下游当成「它动过」）', () => {
    const out = flowPack([at('a', 0, 0, 12, 2), at('b', 0, 2, 12, 2)])
    expect(out).toEqual({})
  })
})

describe('🔴 flowInsert：吸附线 ＋ 下面整体下移一格（2026-10-15 第一百七十轮）', () => {
  // 用户口径：「添加吸附线，只在间隙处才可以插入」。三条：候选位＝**缝**（含最上、最下两条边界，
  // 零高度的缝也算）、落点＝**离指针最近且装得下**的那条、插进去＝**下面整体下移恰好它的高**。
  const at0 = (id: string, y: number, h = 6, x = 0) => comp(id, { x, y, w: 6, h })
  /** 一列三张（6/12/18，各 6 栏 6 行）+ 隔列一张 `z`。搬运工 `a` 的空位在 0。 */
  const COL = [at0('b', 6), at0('c', 12), at0('d', 18), at0('z', 6, 6, 6)]
  const land = (mover: string, wantY: number, homeY = 0) => {
    const ins = flowInsert(COL, [mover], { x: 0, y: wantY, w: 6, h: 6 }, { x: 0, y: homeY, w: 6, h: 6 })
    const out: Record<string, ReportLayout> = {}
    for (const c of COL) out[c.id] = ins.shifted[c.id] ?? c.layout
    out[mover] = ins.slot
    return { ins, out }
  }

  it('🔴 就近吸附：往下拖到 7 ⇒ 落到 12 那条缝（吸的是**下沿**，见下面那条对称判据）', () => {
    const { ins, out } = land('a', 7)
    expect(ins.slot.y).toBe(12)
    expect(out.b.y).toBe(6) // 这条缝**之上**的不动
    expect(out.c.y).toBe(18) // 被插进去那张本身也往下让
    expect(out.d.y).toBe(24)
    expect(out.z).toEqual({ x: 6, y: 6, w: 6, h: 6 }) // 另一列一格不动
  })

  it('🔴 往回拖一点 ⇒ 落回上面那条缝（吸附线来回跳，不是连续量）', () => {
    expect(land('a', 0).ins.slot.y).toBe(0)
    expect(land('a', 1).ins.slot.y).toBe(6)
    expect(land('a', 4).ins.slot.y).toBe(12)
    expect(land('a', 10).ins.slot.y).toBe(18)
  })

  it('最下那条边界**永远**装得下（「插到最后」是兜底）', () => {
    const { ins, out } = land('a', 99)
    expect(ins.slot.y).toBe(24)
    expect(out.b.y).toBe(6) // 上面三张一动不动
    expect(out.c.y).toBe(12)
    expect(out.d.y).toBe(18)
  })

  it('被让位的那些**只改 y**（x/w/h 一个字节不动）', () => {
    const { ins } = land('a', 7)
    expect(ins.shifted.c).toEqual({ x: 0, y: 18, w: 6, h: 6 })
    expect(ins.shifted.d).toEqual({ x: 0, y: 24, w: 6, h: 6 })
    expect(ins.shifted.b).toBeUndefined() // 缝**之上**的（b 在 6）不动
  })

  it('🔴 **上下两个方向的手感一样**（用户 2026-10-16：「向下拖需要拖下来很多才会响应，应该和向上拖一样的」）', () => {
    // 两张 6 行同列上下紧贴：`a`(0..6) 在上、`b`(6..12) 在下。
    // 基准是**前沿**（往下拖＝下沿、往上拖＝上沿）⇒ 两边都是「前沿压过对方中心」那一下：
    // 往下 **4 行**换位、往上 **3 行**换位（从前往下要 7 行 —— 因为先吸到自己那条下沿＝
    // 对方的上沿，吸过去等于没动，得再拖过对方的中心才轮得到下一条缝）。
    // ⚠️ 两个方向的**兄弟**不一样（搬运工不进它自己那一层的名单）：往下拖时兄弟是 `b`，
    //    往上拖时兄弟是 `a`。
    const siblingBelow = [at0('b', 6)]
    const siblingAbove = [at0('a', 0)]
    const down = (wy: number) => flowInsert(siblingBelow, ['a'], { x: 0, y: wy, w: 6, h: 6 }, { x: 0, y: 0, w: 6, h: 6 }).slot.y
    const up = (wy: number) => flowInsert(siblingAbove, ['b'], { x: 0, y: wy, w: 6, h: 6 }, { x: 0, y: 6, w: 6, h: 6 }).slot.y
    // 往下：0..3 还吸在 `b` 的上沿（6）—— 收流之后等于没动；4 起落到 12（b 的下沿）＝换位
    expect(down(0)).toBe(0)
    expect(down(3)).toBe(6)
    expect(down(4)).toBe(12)
    // 往上：`b` 的上沿 6..4 是它自己那一格；3 起落到 0 ＝换位
    expect(up(6)).toBe(6)
    expect(up(4)).toBe(6)
    expect(up(3)).toBe(0)
    // ⚠️ 也钉住「抬不起来」那一档：**按下还没动**（want.y === home.y）时锚点是**上沿**
    //    （不能算成「往下拖」——那会在按下的第一帧就把落点甩到下一条缝上）
    expect(flowInsert(siblingBelow, ['a'], { x: 0, y: 0, w: 6, h: 6 }, { x: 0, y: 0, w: 6, h: 6 }).slot.y).toBe(0)
  })

  it('这一层的名单由**调用方**给（窗口那一层＝它的子卡，页那一层＝顶层件含窗口）', () => {
    const kid = comp('kid', { x: 0, y: 0, w: 6, h: 3 })
    const mover = comp('m', { x: 0, y: 6, w: 6, h: 3 })
    const ins = flowInsert([kid, mover], ['m'], { x: 0, y: 0, w: 6, h: 3 }, { x: 0, y: 6, w: 6, h: 3 })
    expect(ins.slot.y).toBe(0)
    expect(ins.shifted.kid).toEqual({ x: 0, y: 3, w: 6, h: 3 })
  })
})
