/** **改行高只动这一行、表格被推着走** 的接线钉子 —— 用户口径 2026-10-13 第一百一十三轮：
 *  「表格改变行高的时候，**不要改变其它行**，让表格被推着走」。
 *
 *  这一轮作废第八十轮那条「内部行分界线＝相邻两行互相借、表框高一个像素不动」
 *  （真机上读起来是「拖上面那行、**下面那行跟着塌**」）。全仓两处手势共用同一支纯函数
 *  `rowHeightPatch`：
 *   · **画布上拖行分界线**（`ICanvasEditor` 的 `pointermove` 行那一支）；
 *   · **右栏「尺寸」卡的行尺寸输入**（`ICanvasTablePanel` 的 `putRows`）。
 *  ⚠️ **列那一轴故意没换**（`putColsPct` 照旧走 `percentagesAfterEdit`）：表的**宽是定死的**，
 *  余量摊不掉就没处去；行的高本来就是各行之和 ⇒ 只有行这一轴「其余行不动、表高跟着走」。
 *  ⚠️ 第一百一十四轮起右栏那两格换成了 `SizeBox`（框里显示像素、也能填 `%`），
 *  于是列那一轴多了一条**像素**支路（`putColsPx` → `colWidthPatch`）——
 *  两轴「怎么摊」的区别没变，这一份钉的正是那个区别。
 *
 *  纯几何那一半（只动一行 / 夹内容地板 / `q = O·v/(100−v)` / 填什么读回什么）钉在
 *  `i-canvas-table.spec.ts`；这一份补的是**接线** —— 纯函数全对、而某一处压根没调它
 *  （或者行那一支还留着「互相借」的老代码）这种组合**两边都不报错**：
 *  屏幕上只表现为「拖上面那行、下面那行跟着塌」，单测却全绿。
 *
 *  ⚠️ 没有组件测试基建（本仓只测 lib），所以同 `ick-cell-multiselect.spec.ts` 那条的写法：
 *  读源码守几件**屏幕上看得出来、坏掉时却不报任何错**的形状。
 *  ⚠️ 同那个文件的两条纪律：端点**一律取语法结构**（落空会切片成空串 ⇒ 下面一起假绿）、
 *  说话前**先把注释剔掉**（这一族的散文正好在讲这几件事，不剔就是自己给自己作证）。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
/** 剥掉块注释与行注释：只用来判「代码里还有没有这个名字」。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

/** 与 `i-canvas-table.spec.ts` 里那两条共用一份口径：`rowH` 写的是**像素**、
 *  `ΣrowH === h`、逐行 ≥ 内容地板 ⇒ `rowsByRatio` 逐字节还原 ⇒ 幂等。 */
const editorRaw = read('../components/ICanvasEditor.tsx')
const panelRaw = read('../components/ICanvasTablePanel.tsx')
const editor = strip(editorRaw)
const panel = strip(panelRaw)

describe('🔴 画布上拖**行分界线**：只改分界线上面那一行，其余一个像素不动', () => {
  /** `pointermove` 里行那一支：从 `const rd = rowDrag.current;` 起到下一个
   *  `const d = drag.current;` 止（落空 ⇒ 空串 ⇒ 下面一起假绿，所以先钉长度）。 */
  const branch = (() => {
    const at = editor.indexOf('const rd = rowDrag.current;')
    return at < 0 ? '' : editor.slice(at, editor.indexOf('const d = drag.current;', at))
  })()

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(branch.length).toBeGreaterThan(400)
  })

  it('🔴 走的是一行那一支（`rowHeightPatch`，喂的**是按下那一刻的快照** `rd.rh` / `rd.base`）', () => {
    expect(branch).toContain('rowHeightPatch(rd.rh, rd.base,')
    // 🔴 底必须是快照：现算的话每一帧都在上一帧的结果上再挪一次（手往下拖、线自己往下跑）
    expect(branch).not.toContain('rowHeightsOf(')
    expect(branch).not.toContain('baseRowHeightsOf(')
  })

  it('🔴 写进去的是 `{ h, rowH }` 两件（`h` 跟着走 ⇒ 表格被推着走）', () => {
    expect(branch).toContain('{ h, rowH }')
    expect(branch).toContain('updateEl(model, rd.id,')
  })

  it('🔴 **阴性对照**：老的「相邻两行互相借」那套代码**一个名字都不许留**', () => {
    // 留着的症状就是「拖上面那行、下面那行跟着塌」——不报错、单测也全绿
    expect(branch).not.toContain('pair')
    expect(branch).not.toContain('below')
    expect(branch).not.toContain('loB')
    // 老写法读的是「分界线下面那一行」；现在只认上面那一行
    expect(branch).toContain('const a = rd.i - 1;')
  })

  it('整场拖动**一步撤销**（第一帧不 merge、之后每帧 merge —— 与列宽同一条）', () => {
    expect(branch).toContain('rd.pushed === true')
    expect(branch).toContain('rd.pushed = true;')
  })

  it('按下那一刻的快照里两样都在（`rh` 画出来的、`base` 内容地板）', () => {
    const at = editor.indexOf('const rowEl = t.closest(')
    const down = at < 0 ? '' : editor.slice(at, editor.indexOf('const dropEl', at))
    expect(down.length).toBeGreaterThan(200)
    expect(down).toContain('rh: rowHeightsOf(handTable),')
    expect(down).toContain('base: baseRowHeightsOf(handTable),')
  })
})

describe('🔴 右栏「行尺寸」：只改这一行，其余各行一个字节不动', () => {
  /** 「尺寸」卡里从 `patchCols`（列那一轴的壳）起到「画那一排框」止的那一段
   *  —— 两条轴的写口全住在里面（`putColsPct` / `putColsPx` / `putRows` / `clearRows` / `submit`）。
   *  🔴 两个端点都取**代码**：注释会被 `strip()` 摘掉，拿注释当锚点 `indexOf` 给 `-1`，
   *     而 `slice(at, -1)` 会一路吞到文件尾 —— 那是**静默的假绿**。 */
  const block = (() => {
    const at = panel.indexOf('const patchCols = (')
    return at < 0 ? '' : panel.slice(at, panel.indexOf('const per = Math.min(n, 4);', at))
  })()

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    // 两个端点都得在**源文**里真存在：`indexOf` 落空给 `-1`，`slice(at, -1)` 会吞掉整片文件尾
    expect(panel).toContain('const patchCols = (')
    expect(panel).toContain('const per = Math.min(n, 4);')
    expect(block.length).toBeGreaterThan(600)
    // 切片**不许**一路吃到文件尾：尾那一行属于「画那一排框」，不是写口
    expect(block).not.toContain('onSubmit={(text) => submit(i, text)}')
  })

  it('🔴 行这一轴走 `rowHeightPatch` ＋ `rowPxForPct`（**都不看别的行的占比**）', () => {
    expect(block).toContain('rowHeightPatch(px, base, i,')
    expect(block).toContain('rowPxForPct(px, i,')
    // 底是**现算的**这两份（面板不是拖动，没有快照这回事）
    expect(block).toContain('baseRowHeightsOf(el)')
  })

  it('🔴 **阴性对照**：列那一轴**照旧**摊余量（两轴故意不同，别顺手一起改了）', () => {
    // 百分比那一支逐字节没动（第八十轮起就是它）；像素那一支是**同一件事的另一种精度**
    expect(block).toContain('percentagesAfterEdit(cur, i, pct)')
    expect(block).toContain('colWidthPatch(cur, i, target)')
  })

  it('清空一格 ⇒ 这一行回**它自己的内容地板**（不是列那一轴的「这几行回到等分」）', () => {
    expect(block).toContain('putRows(i, baseRowHeightsOf(el)[i] ?? 0)')
    // 列那一轴清空是「回到等分」（`fill(1)`），行这一轴**不许**出现这个
    const rowsAt = block.indexOf('const putRows = (')
    const rows = rowsAt < 0 ? '' : block.slice(rowsAt)
    expect(rows.length).toBeGreaterThan(150)
    expect(rows).not.toContain('fill(1)')
    expect(rows).not.toContain('percentagesAfterEdit')
    // 行这一轴也不许借道像素那一支（那是列专用的摊法）
    expect(rows).not.toContain('colWidthPatch')
  })

  it('🔴 全表都回到各自的地板 ⇒ **`rowH` 键整个删掉**（右栏那几个框才有路变回灰字）', () => {
    expect(block).toContain('const plain = rowH.every(')
    expect(block).toContain('plain ? undefined : rowH')
  })

  it('`h` 跟着等于各行之和（表格被推着走那一句落在同一处 `put` 上）', () => {
    // `rowHeightPatch` 返回的 `h` 就是 `ΣrowH`；面板把它原样写进 `el.h`
    expect(block).toContain('put({ ...el, h, rowH:')
  })
})

describe('🔴 两个写口的分发（`submit` 那一处）', () => {
  it('行那一轴调到 `putRows`，列那一轴调到 `putColsPct` / `putColsPx` —— 两轴不再共用一条写口', () => {
    expect(panel).toContain("if (axis === 'col') {")
    expect(panel).toContain('putColsPct(i, parsed.pct)')
    expect(panel).toContain('putColsPx(i, parsed.px)')
    expect(panel).toContain('putRows(i, parsed.mode ===')
  })

  it('🔴 **阴性对照**：老的「列行共用一条写口」那句（`[key]: undefined`）**不在**了', () => {
    // 留着的话，行那一轴清空会走进列那条「整表回到等分」（症状：清一行、别的行也跟着变）
    expect(panel).not.toContain('[key]: undefined')
  })
})

describe('🔴 两处的 import 都得在（少一个 ⇒ 整页白屏，屏上不报）', () => {
  it('编辑器从 `./lib/i-canvas-table` 拿 `rowHeightPatch`（`baseRowHeightsOf` 早就在）', () => {
    const at = editorRaw.indexOf("from '../lib/i-canvas-table'")
    const blk = at < 0 ? '' : editorRaw.slice(editorRaw.lastIndexOf('import {', at), at)
    expect(blk.length).toBeGreaterThan(100)
    expect(blk).toContain('rowHeightPatch,')
    expect(blk).toContain('baseRowHeightsOf,')
  })

  it('右栏三个都要（`baseRowHeightsOf` / `rowHeightPatch` / `rowPxForPct`）', () => {
    const at = panelRaw.indexOf("from '../lib/i-canvas-table'")
    const blk = at < 0 ? '' : panelRaw.slice(panelRaw.lastIndexOf('import {', at), at)
    expect(blk.length).toBeGreaterThan(100)
    expect(blk).toContain('baseRowHeightsOf,')
    expect(blk).toContain('rowHeightPatch,')
    expect(blk).toContain('rowPxForPct,')
  })
})
