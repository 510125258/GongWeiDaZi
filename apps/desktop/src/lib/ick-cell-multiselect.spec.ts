/** **Ctrl 多选格**的接线钉子 —— 用户口径 2026-10-13「表格要支持按住 ctrl 多选单元格」。
 *
 *  追问钉死两条：
 *  · 「Ctrl 多选之后，合并这种天生只对**一整块**有意义的操作怎么办？」⇒ **多块时禁用并写出原因**；
 *  · 「Ctrl 的手势范围做到哪一档？」⇒ **只做「Ctrl + 点一格」加减**（画布与右栏小网格两处都要）。
 *
 *  纯几何 / 纯模型那一半（`toggleCellRange` / `coalesceRanges` / `asOneRect` / `patchCellsIn` /
 *  并集行号列号）钉在 `i-canvas-table.spec.ts`；这一份补的是**接线** —— 纯函数全对、而某一处
 *  压根没调它（或者把「减一格」接成了「再加一块」）这种组合**两边都不报错**：
 *  屏幕上只表现为「Ctrl 点第二格第一格灭了」或「点了合并没反应」，单测却全绿。
 *
 *  ⚠️ 没有组件测试基建（本仓只测 lib），所以同 `ick-table-cell-card.spec.ts` 那条的写法：
 *  读源码守几件**屏幕上看得出来、坏掉时却不报任何错**的形状。
 *  ⚠️ 同那个文件的两条纪律：端点**一律取语法结构**（落空会切片成空串 ⇒ 下面一起假绿）、
 *  说话前**先把注释剔掉**（这一族的散文正好在讲这几件事，不剔就是自己给自己作证）。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
/** 剥掉块注释与行注释：只用来判「代码里还有没有这个名字」。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

const editor = strip(read('../components/ICanvasEditor.tsx'))
const panel = strip(read('../components/ICanvasTablePanel.tsx'))
const palette = strip(read('../components/ICanvasPalette.tsx'))
const hook = strip(read('./use-i-canvas-doc.ts'))

/** `const X = (() => { … })();` 那一段（端点落空 ⇒ 空串 ⇒ 下面一起假绿，所以先钉长度）。 */
const blockOf = (src: string, head: string): string => {
  const at = src.indexOf(head)
  return at < 0 ? '' : src.slice(at, src.indexOf('})();', at))
}

describe('🔴 「一片选区」这个类型只住在一处（`ICanvasCellSel.ranges`）', () => {
  it('类型是**一到多块**，不是「只有一块」的老样子', () => {
    expect(hook).toContain('ranges: ICanvasCellRange[]')
    // 阴性对照：老那四个字段**不许**再住在 `ICanvasCellSel` 里（留着的话每一个读口都在猜用哪个）
    const at = hook.indexOf('export interface ICanvasCellSel')
    const body = at < 0 ? '' : hook.slice(at, hook.indexOf('}', at))
    expect(body.length).toBeGreaterThan(60)
    expect(body).not.toContain('r0:')
    expect(body).not.toContain('c1:')
  })

  it('`ranges[0]` ＝手上最新那一块（元素库的落点、右栏读第一行占比都认它）', () => {
    expect(palette).toContain('const first = sel?.ranges[0]')
    expect(palette).toContain('anchorAt(target, first.r0, first.c0)')
  })
})

describe('🔴 画布上「Ctrl + 点一格」＝ 加 / 减（`pickCellAt` 的 `additive` 那一档）', () => {
  const pick = (() => {
    const at = editor.indexOf('const pickCellAt = (')
    return at < 0 ? '' : editor.slice(at, editor.indexOf('};', editor.indexOf('onCellSel(next.length', at)))
  })()

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(pick.length).toBeGreaterThan(400)
  })

  it('🔴 加/减**只认同一张表**（换了一张表 ⇒ 退回「重新选一格」：跨表的选区没有主语）', () => {
    expect(pick).toContain('const prev = additive && cellSel?.tableId === spot.el.id ? cellSel.ranges : []')
    expect(pick).toContain('toggleCellRange(prev, hit.r, hit.c)')
  })

  it('🔴 没按 Ctrl ⇒ 还是**只选这一格**（老行为一个字节不变）', () => {
    expect(pick).toContain('[{ r0: hit.r, c0: hit.c, r1: hit.r, c1: hit.c }]')
  })

  it('🔴 减到一格不剩 ⇒ **整个清成 `null`**（留一个空壳的话「选了 0 格」与「整表」就分不开了）', () => {
    expect(pick).toContain('onCellSel(next.length ? { tableId: spot.el.id, ranges: normRanges(spot.el, next) } : null)')
  })

  it('🔴 指针落在**表外 / 空格子上**还是**清掉**（没命中 ⇒ `null`，与从前逐字一样）', () => {
    expect(pick).toContain('if (!hit) {')
  })
})

describe('🔴 「Ctrl 点在格上」时**元素选中原样不动**（不然刚点出来的格子当场被抹掉）', () => {
  const onDown = (() => {
    const at = editor.indexOf('if (id) {\n        const mod =')
    return at < 0 ? '' : editor.slice(at, editor.indexOf('const ids = new Set(nextSel)', at))
  })()

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(onDown.length).toBeGreaterThan(300)
  })

  it('🔴 「点在格上」那一档**排在普通 Ctrl 加减选前面**（判据是 `tableSpotOf`）', () => {
    expect(onDown).toContain('const onCell = mod && !!tableSpotOf(model, id)')
    expect(onDown).toContain('const nextSel = onCell')
  })

  it('🔴 那一档里这张表**只加不减**（真按 Ctrl 减选走 ⇒ 第二次点会把表踢出选中，`select` 顺手清掉格选区）', () => {
    // `use-i-canvas-doc` 的 `select`：选中的不是这一张表 ⇒ `setCellSel(null)`。
    // 于是「Ctrl 点第二格」的表现为**第一格灭了**（而屏幕上什么都不报）。
    const cellBranch = (() => {
      const at = onDown.indexOf('const nextSel = onCell')
      return at < 0 ? '' : onDown.slice(at, onDown.indexOf(': mod', at))
    })()
    expect(cellBranch).toContain('selected.includes(id)')
    expect(cellBranch).toContain('[...selected, id]')
    expect(cellBranch).not.toContain('selected.filter(')
  })

  it('🔴 `mod` 递给 `pickCellAt`（不递的话右栏多选永远开始不了）', () => {
    expect(editor).toContain('pickCellAt(e, id, mod)')
  })
})

/** 「行列」那张卡（小网格 ＋ 插删行列 ＋ 合并/拆分 ＋ 那条理由）—— 端点取**相邻两张卡的卡名**。 */
const atGrid = panel.indexOf("t('icanvas.props.table.grid',")
const atSize = panel.indexOf("t('icanvas.props.table.size',")
const card = atGrid < 0 || atSize <= atGrid ? '' : panel.slice(atGrid, atSize)

describe('🔴 右栏那张小网格：Ctrl 点一格也是加 / 减（与画布**同一个纯函数**）', () => {

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(card.length).toBeGreaterThan(1500)
  })

  it('🔴 小网格上 Ctrl 那一下**先判再动手**，而且**不起拖动**（不然指针划过会顺手拖出一片）', () => {
    expect(card).toContain('if (e.ctrlKey || e.metaKey) {')
    expect(card).toContain('setRanges(toggleCellRange(sels ?? [], b.r, b.c))')
    expect(card).toContain('pick.current = null;')
    // ⚠️ 判定必须**排在**开拖动之前（`pick.current = { r: b.r, c: b.c };` 那一句）
    expect(card.indexOf('if (e.ctrlKey || e.metaKey) {')).toBeLessThan(card.indexOf('pick.current = { r: b.r'))
  })

  it('🔴 不按 Ctrl 时照旧**拖出一片矩形**（一次只出一个块）', () => {
    expect(card).toContain('setRanges([{ r0: b.r, c0: b.c, r1: b.r, c1: b.c }])')
    expect(card).toContain('setRanges([{ r0: a.r, c0: a.c, r1: b.r, c1: b.c }])')
  })
})

describe('🔴 「多块时禁用并写出原因」—— 合并那两颗钮', () => {
  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(card.length).toBeGreaterThan(1500)
  })

  it('🔴 「一块」这个闸 = `asOneRect`（**恰好一块**；两块之间那几格没选 ⇒ 外接框会把它吃掉）', () => {
    expect(panel).toContain('const oneRect = asOneRect(writeRanges)')
    expect(panel).toContain('if (oneRect) put(mergeRect(el, oneRect.r0, oneRect.c0, oneRect.r1, oneRect.c1))')
    // 没选格（＝整表那一档）照旧**不让合并**：`!sels` 那一颗还在，不是「有 `oneRect` 就行」
    expect(card).toContain('disabled={!sels || !oneRect || (oneRect.r0 === oneRect.r1 && oneRect.c0 === oneRect.c1)}')
  })

  it('🔴 灰着要**把理由说出来**（仓库老规矩：灰着而不说理由，只是把「点了没反应」换了个样子）', () => {
    expect(panel).toContain("sels && sels.length > 1 ? t('icanvas.props.table.mergeHint'")
    expect(card).toMatch(/\{mergeHint \? \(/)
    expect(card).toContain('<Hint>{mergeHint}</Hint>')
  })

  it('🔴 「拆分」不跟着灰（它是逐格拆，多块照旧讲得通）', () => {
    expect(card).toContain('disabled={!sels} onClick={doSplit}')
  })

  it('🔴 文案键**进了三个语言包**（只在 tsx 里写着 = 英文用户看到中文，且不报错）', () => {
    const zh = read('../i18n/zh-CN.json')
    const apiZh = read('../../../api/src/i18n/seed/locales/zh-CN.json')
    const apiEn = read('../../../api/src/i18n/seed/locales/en-US.json')
    for (const key of ['multiCells', 'mergeHint']) {
      for (const s of [zh, apiZh, apiEn]) {
        expect(s).toContain(`"${key}"`)
        expect(s).toMatch(new RegExp(`"${key}":\\s*"[^"]{4,}"`))
      }
      // 中文那份说的是中文（英文那份说了英文 —— 两边都不许拿 `defaultValue` 顶）
      expect(apiZh).toMatch(new RegExp(`"${key}":\\s*"[^"]*[\\u4e00-\\u9fa5]`))
    }
  })
})

describe('🔴 读数与写口都按**多块**走（漏一处的表现是「面板显示的是别处的数」）', () => {
  it('🔴 选区读进来那一句：`normRanges(el, edit.cellSel.ranges)`（老那四个字段已经没了）', () => {
    expect(panel).toContain('edit.cellSel?.tableId === el.id ? normRanges(el, edit.cellSel.ranges) : null')
    // 阴性对照：老写法（`normRange(el, edit.cellSel)`）不许再出现在这一份里
    expect(panel).not.toContain('normRange(el, edit.cellSel)')
  })

  it('🔴 逐格写走 `patchCellsIn`（**每一块都写到**；只写第一块的话其余几块「点了没反应」）', () => {
    expect(panel).toContain('put(patchCellsIn(el, writeRanges, patch))')
  })

  it('🔴 边框的读 / 写都按块：读要**各块一致**才算读得出，写要**逐块写一遍**', () => {
    expect(panel).toContain('const each = sels.map((rg) => tableBorderPresetOf(el, rg))')
    expect(panel).toContain('each.every((p) => p === each[0])')
    expect(panel).toContain('for (const rg of writeRanges) next = setTableBorderPreset(next, sels ? rg : null, p,')
  })

  it('🔴 逐边那支笔也逐块写（多块时只改第一块 = 另外几块「点了没反应」）', () => {
    expect(panel).toContain('for (const rg of writeRanges) next = setCellSides(next, rg, brushSides,')
  })

  it('🔴 相交那两份读数**不许合并成一份**（`anchors` 收锚点在内、`scopeBoxes` 收相交，故意不同）', () => {
    expect(panel).toContain('const anchors = boxes')
    expect(panel).toContain('const scopeBoxes = anchorsOfRanges(el, writeRanges)')
    expect(panel).toContain('b.r >= rg.r0 && b.r <= rg.r1 && b.c >= rg.c0 && b.c <= rg.c1')
  })

  it('🔴 插删行列读**并集**（Ctrl 选了第 1、3 行 ⇒ 正好删这两行）', () => {
    expect(panel).toContain('removeLines(rowsOfRanges(writeRanges), removeRow)')
    expect(panel).toContain('removeLines(colsOfRanges(writeRanges), removeCol)')
    expect(panel).toContain('put(addRow(el, Math.max(...rowsOfRanges(writeRanges)) + 1))')
    expect(panel).toContain('put(addCol(el, Math.max(...colsOfRanges(writeRanges)) + 1))')
  })

  it('🔴 逐行列宽那一档的「改了哪几行」也是**并集**（中间没选的那一行一个字节不动）', () => {
    expect(panel).toContain('const inScope = rowsOfRanges(writeRanges).filter((r) => r < rows)')
  })

  it('🔴 卡头那颗读数多一档「已选 N 格」（多块时报总格数，不拿最新那一块冒充整个选区）', () => {
    expect(panel).toContain("t('icanvas.props.table.multiCells', { n: cellCountOfRanges(sels)")
  })
})

describe('🔴 画布上的选区覆盖层：**一块画一层**（并成一个外接框会把没选的那几格也染蓝）', () => {
  const marks = blockOf(editor, 'const cellMarks = (() => {')

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(marks.length).toBeGreaterThan(300)
  })

  it('🔴 逐块算、逐块画（`for (const rg of ranges)` ＋ 渲染那一头 `cellMarks.map(`）', () => {
    expect(marks).toContain('for (const rg of ranges)')
    expect(marks).toContain('selectionBoxOf(t, rg)')
    expect(editor).toContain('{cellMarks.map((mk, i) =>')
  })

  it('🔴 `handTable` 那一档跟着改名（`cellMarks[0].table`，次序一个字没动）', () => {
    expect(editor).toContain('if (cellMarks.length) return cellMarks[0].table;')
  })
})

describe('🔴 列宽热条：多块选区 ⇒ **每一段连续的行各出各的条**（各自只改自己那一段）', () => {
  const col = blockOf(editor, 'const colHands = (() => {')

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(col.length).toBeGreaterThan(500)
  })

  it('🔴 「这一行在边界 b 上算不算数」＝**边界两边至少有一格在选区里**（一块时正好退化成从前那两句）', () => {
    expect(col).toContain('const live = (b: number, r: number) =>')
    expect(col).toContain('rangeHas(rg, r, b) || rangeHas(rg, r, b + 1)')
    expect(col).toContain('const on = r < rh.length && live(b, r)')
  })

  it('🔴 断在**没选中的那一行**上（不然两根条会并成一根横跨中间那行，屏幕说「中间也要改」）', () => {
    expect(col).toContain('if (on && xAt(b, r) === xAt(b, start)) continue;')
    expect(col).toContain('start = on ? r : -1;')
  })

  it('🔴 每一根照旧带着**整根**的 `data-colhand-rows`（挖洞只改命中、不改手势语义）', () => {
    expect(col).toContain('data-colhand-rows={end - start}')
    expect(col).not.toContain('data-colhand-rows={pc')
  })

  it('⚠️ 一根都不出时给 `null` 而不是空数组（与从前「一列的表不画条」同一条）', () => {
    expect(col).toContain('return out.length ? out : null;')
  })
})
