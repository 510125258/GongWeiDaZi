/** 「选中了」那一套**皮**（第九十五轮）：八颗手柄的名字 ↔ 落点 ↔ 长相。
 *
 *  用户口径 2026-10-12：「ick/irt 组件选中都要显示 8 节点，而且要实心的，样式统一起来」。
 *  `HANDLE_STYLE` / `cornerStyle` 是**两个画布共用**的那一份，所以这份 spec 守的是三件
 *  「屏幕上看得出来、坏掉时却既不报错也不上控制台」的形状：
 *
 *  ① **名单与落点一一对应**：`RESIZE_CORNERS` 是画手柄的名单（`ReportDesigner` 两处 `.map` 它），
 *     而落点表是 `Record<ResizeCorner, …>`。TS 只管得住键齐不齐，管不住写错一个字母
 *     （`at['n']` 写成 `at['N']` 时 `{...undefined}` 摊出来是**一个键都没有**）——那时方块会
 *     掉到容器左上角，八颗看着少一颗。这条补的正是那一下。
 *  ② **实心、无描边**（口径里那半句）——描边会和选中环凑成两道蓝线。
 *  ③ 四角补圆角那一下、**四边中点不补**（补了会把方块推进框里）。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { RESIZE_CORNERS, type ResizeCorner } from '../lib/report-layout'
import { HANDLE_SIZE, HANDLE_STYLE, SELECT_ACCENT, cornerStyle } from './SelectionChrome'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const editor = read('./ICanvasEditor.tsx')
const designer = read('./ReportDesigner.tsx')
const css = read('../index.css')

/** 从一段 CSS 文本里切出**某一条规则**（选择器 → 它那个右花括号）。端点落空回空串。 */
const rule = (text: string, sel: string): string => {
  const i = text.indexOf(sel)
  if (i < 0) return ''
  const j = text.indexOf('}', i)
  return j < 0 ? '' : text.slice(i, j + 1)
}

/** `.ick` 那张把手表（`const HANDLES … = [ … ];`）——抠出「名字 ＋ 方向 ＋ 光标」三样。 */
const atTable = editor.indexOf('const HANDLES:')
const tableSrc = atTable < 0 ? '' : editor.slice(atTable, editor.indexOf('];', atTable))
const table = [...tableSrc.matchAll(/\{ id: '(\w+)', x: (-?\d), y: (-?\d), cursor: '([\w-]+)' \}/g)].map((m) => ({
  id: m[1],
  x: Number(m[2]),
  y: Number(m[3]),
  cursor: m[4],
}))

/** 一颗手柄的落点必须恰好给出：横那一轴一个键 ＋ 纵那一轴一个键（多一个就是「两处都在说位置」）。 */
const H_KEYS = ['left', 'right']
const V_KEYS = ['top', 'bottom']

describe('八颗手柄的名字 ↔ 落点', () => {
  it('名单就是那八个（四角 ＋ 四边中点，顺时针）', () => {
    expect(RESIZE_CORNERS).toEqual(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'])
  })

  it('每一颗都**恰好**拿得到横纵各一个落点键 ＋ 一个光标（少一个就少一颗手柄）', () => {
    for (const id of RESIZE_CORNERS) {
      const s = cornerStyle(id, 0)
      expect(s, `cornerStyle('${id}') 没有落点 —— 名字写错了？`).toBeDefined()
      expect(H_KEYS.filter((k) => k in s), `${id} 的横轴落点`).toHaveLength(1)
      expect(V_KEYS.filter((k) => k in s), `${id} 的纵轴落点`).toHaveLength(1)
      expect(typeof s.cursor, `${id} 的光标`).toBe('string')
    }
  })

  it('名字里的字母就是「哪几条边在动」：四角两个字母、四边中点一个', () => {
    const corners: ResizeCorner[] = ['nw', 'ne', 'se', 'sw']
    const edges: ResizeCorner[] = ['n', 'e', 's', 'w']
    for (const id of corners) expect(id, `${id} 得是两条边`).toHaveLength(2)
    for (const id of edges) expect(id, `${id} 得是一条边`).toHaveLength(1)
  })
})

describe('长相：实心、无描边、八颗同一份', () => {
  it('方块本身：取的是共用那个边长、底色就是选中环那个主色', () => {
    expect(HANDLE_STYLE.width).toBe(HANDLE_SIZE)
    expect(HANDLE_STYLE.height).toBe(HANDLE_SIZE)
    expect(HANDLE_STYLE.background).toBe(SELECT_ACCENT)
  })

  it('🔴 实心：一个描边属性都不许有（描边 ＋ 选中环 ＝ 两道蓝线）', () => {
    for (const k of ['border', 'borderWidth', 'borderStyle', 'borderColor', 'outline']) {
      expect(HANDLE_STYLE, `HANDLE_STYLE 里冒出了 ${k}`).not.toHaveProperty(k)
    }
  })

  it('落点那份里只有位置与光标，长相一个字都不重复写（否则改一处必漂一处）', () => {
    for (const id of RESIZE_CORNERS) {
      const s = cornerStyle(id, 0)
      for (const k of ['width', 'height', 'background', 'borderRadius']) {
        expect(s, `cornerStyle('${id}') 里写了 ${k}`).not.toHaveProperty(k)
      }
    }
  })
})

describe('落点：四角补圆角、四边中点不补', () => {
  it('四角：正心压在**看得见的那个角**上（圆角越大越往框里让）', () => {
    for (const id of ['nw', 'ne', 'se', 'sw'] as ResizeCorner[]) {
      const flat = cornerStyle(id, 0)
      const round = cornerStyle(id, 16)
      const at = (s: typeof flat) => Number(s.left ?? s.right)
      expect(at(flat), `${id} 无圆角时就该让出半个身位`).toBe(-HANDLE_SIZE / 2)
      expect(at(round), `${id} 有圆角时要往框里让`).toBeGreaterThan(at(flat))
    }
  })

  it('🔴 四边中点：**圆角一个字节都不影响**（离两个角最远，补了反而把方块推进框里）', () => {
    for (const id of ['n', 'e', 's', 'w'] as ResizeCorner[]) {
      expect(cornerStyle(id, 16), `${id} 的落点被圆角影响了`).toEqual(cornerStyle(id, 0))
    }
  })

  it('边中点是「正心压在边那条线上、另一轴居中」：半个身位 ＋ `50%`', () => {
    expect(cornerStyle('n', 0)).toEqual({ left: '50%', marginLeft: -HANDLE_SIZE / 2, top: -HANDLE_SIZE / 2, cursor: 'ns-resize' })
    expect(cornerStyle('e', 0)).toEqual({ right: -HANDLE_SIZE / 2, top: '50%', marginTop: -HANDLE_SIZE / 2, cursor: 'ew-resize' })
    expect(cornerStyle('s', 0)).toEqual({ left: '50%', marginLeft: -HANDLE_SIZE / 2, bottom: -HANDLE_SIZE / 2, cursor: 'ns-resize' })
    expect(cornerStyle('w', 0)).toEqual({ left: -HANDLE_SIZE / 2, top: '50%', marginTop: -HANDLE_SIZE / 2, cursor: 'ew-resize' })
  })

  it('光标方向与拖出来的方向一致（反了手感就是反的）', () => {
    const want: Record<ResizeCorner, string> = {
      nw: 'nwse-resize',
      n: 'ns-resize',
      ne: 'nesw-resize',
      e: 'ew-resize',
      se: 'nwse-resize',
      s: 'ns-resize',
      sw: 'nesw-resize',
      w: 'ew-resize',
    }
    for (const id of RESIZE_CORNERS) expect(cornerStyle(id, 0).cursor, id).toBe(want[id])
  })

  it('z 序：给了就写、**没给就一个键都不写**（阴性对照：不许凭空写个 `z-index: 0`）', () => {
    expect(cornerStyle('se', 0, 3).zIndex).toBe(3)
    expect('zIndex' in cornerStyle('se', 0)).toBe(false)
  })
})

/** 这一份皮是**两个画布**共用的（用户口径「样式统一起来」）。下面几条读的是两个消费方的源码
 *  ——「屏幕上一个方块长得不一样」这种事，坏了既不报错也不上控制台，只能钉在源码上。 */
describe('两个画布都从这一份取长相（§九十五轮）', () => {
  it('端点都切得出来（切不出下面全是假绿）', () => {
    expect(atTable).toBeGreaterThan(0)
    expect(table).toHaveLength(8)
    expect(editor).toContain("from './SelectionChrome'")
    expect(designer).toContain("from './SelectionChrome'")
    // ⚠️ 选择器带**行首那个换行**：`indexOf('.ice-handle {')` 会先撞上
    //    `.ice-sel-editing .ice-handle {`（它是同一段串），切出来的是编辑态那条规则 ——
    //    下面那条「一个颜色都不许写」就成了假绿。
    expect(rule(css, '\n.ice-handle {')).toContain('position: absolute')
  })

  it('🔴 `.ick` 那八颗：长相摊的是**共用那一份**（`HANDLE_STYLE`），落点的半个身位取自 `HANDLE_SIZE`', () => {
    expect(editor).toContain('...HANDLE_STYLE,')
    expect(editor).toContain('marginLeft: -HANDLE_SIZE / 2,')
    expect(editor).toContain('marginTop: -HANDLE_SIZE / 2,')
  })

  it('🔴 阴性对照：`.ice-handle` 那条 CSS 里**一个颜色都不许写**（写回去就是两份蓝）', () => {
    const own = rule(css, '\n.ice-handle {')
    for (const k of ['background', 'border', 'border-radius']) {
      expect(own, `.ice-handle 里又写上了 ${k} —— 长相该只有一份`).not.toContain(k)
    }
  })

  it('🔴 `.irt` 那八颗：名单取 `RESIZE_CORNERS`（两处 `.map`），长相与落点两份摊在一起', () => {
    expect(designer.match(/RESIZE_CORNERS\.map\(/g)).toHaveLength(2)
    expect(designer).toContain('...HANDLE_STYLE, ...cornerStyle(corner, radius, zi)')
  })

  it('🔴 两个画布的八颗**是同一组名字、同一个方向**（`.ick` 表里的 x/y 就是名字里的字母）', () => {
    expect(table.map((h) => h.id)).toEqual([...RESIZE_CORNERS])
    for (const h of table) {
      const ax = h.id.includes('w') ? -1 : h.id.includes('e') ? 1 : 0
      const ay = h.id.includes('n') ? -1 : h.id.includes('s') ? 1 : 0
      expect(h.x, `${h.id} 的 x`).toBe(ax)
      expect(h.y, `${h.id} 的 y`).toBe(ay)
      // 光标方向两边也得一样（同一个名字同一个方向，两个画布上不该有两个手感）
      expect(h.cursor, `${h.id} 的光标`).toBe(cornerStyle(h.id as ResizeCorner, 0).cursor)
    }
  })
})
