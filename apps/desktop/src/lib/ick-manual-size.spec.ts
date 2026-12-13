/** **手工尺寸**写下去的那两条路：拖手柄（`ICanvasEditor`）与右栏填数 / 取消自动档
 *  （`ICanvasEditSections`）—— 两处都**必须写 `'manual'`，不许「清掉」**。
 *
 *  用户口径 2026-10-11 第八十二轮：「**图片放到单元格中后，无论哪种模式都应该要支持随意缩放**」。
 *
 *  🔴 为什么「清掉」是错的（这一条是**真机上量出来的**，不是口味）：清掉 = 把那一轴交还给
 *  「跟排版器走」，而那个缺省在**格子里**（`boxEnvOf`：`cell?.align ?? box.align ?? 'stretch'`）
 *  与**独占一行的页面上**（`stretches`）都是**撑满** ⇒ 用户拖出来的尺寸当场弹回去。
 *  从前「手工拖过」与「没设过」是同一个状态（都读成 `null`），所以非要有**第三个值**。
 *
 *  行为那一半（`'manual'` 真的留得住、`'content'`/`'fill'` 逐位不变）钉在
 *  `i-canvas-cell-layout.spec.ts` 与 `i-canvas-table.spec.ts`；这一份补的是**写入口**——
 *  「模型层全对、而手柄还是清掉」这种组合两边都不报错，只在真机上表现为「拖完弹回」。
 *  ⚠️ 与 `ick-table-cell-card.spec.ts` 同一套纪律：端点取语法结构、说话前先剔注释。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { autoModeOf } from './i-canvas-model'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

const editor = strip(read('../components/ICanvasEditor.tsx'))
const sections = strip(read('../components/ICanvasEditSections.tsx'))

describe('`autoModeOf`：三档 + 老布尔都读得回来', () => {
  it('`\'manual\'` 是一个**真档**（不是 `null`：它是「用户亲手定的」，与「没设过」相反）', () => {
    expect(autoModeOf('manual')).toBe('manual')
    expect(autoModeOf('fill')).toBe('fill')
    expect(autoModeOf('content')).toBe('content')
    // 老模型里存过 `true`（这一位最早是个布尔，只活在文字件上）⇒ 照旧当「适应内容」
    expect(autoModeOf(true)).toBe('content')
    expect(autoModeOf(false)).toBeNull();
    // 「没设过」与 `null` 都是 `null` —— `filled` 那两处判据认的就是它
    expect(autoModeOf(undefined)).toBeNull()
    expect(autoModeOf(null)).toBeNull()
  })
})

describe('🔴 拖手柄 ⇒ 那一轴写成 `\'manual\'`（不许「清掉」）', () => {
  it('`sizePatch` 的两轴各自标上（拖哪一边标哪一边）', () => {
    expect(editor).toContain("if (d.handle.x !== 0) sizePatch.autoW = 'manual';")
    expect(editor).toContain("if (d.handle.y !== 0) sizePatch.autoH = 'manual';")
  })

  it('🔴 阴性对照：这两行**不许**退化成 `= undefined` / `= null`（那正是「拖完弹回」的老写法）', () => {
    // 少了这一条，「有人把它改回 `undefined`」不会被逮到 —— 而屏幕上表现为**拖完弹回原位**，
    // 控制台一个错都不报（第八十二轮之前就是这个样子）。
    expect(editor).not.toContain("sizePatch.autoW = undefined")
    expect(editor).not.toContain("sizePatch.autoH = undefined")
    expect(editor).not.toContain('delete sizePatch.autoW')
    expect(editor).not.toContain('delete sizePatch.autoH')
  })
})

describe('🔴 右栏：填数 ⇒ `\'manual\'`；再按一下自动档 ⇒ 落回 `\'manual\'`（不是「清掉」）', () => {
  it('填一个数 ⇒ 那一轴标成 `\'manual\'`（写数就是「手工说了算」）', () => {
    // 第一百零七轮起那一格既能收数字也能收 `50%`（{@link parseSizeInput} 在门口分流）：
    // 纯数字这一支仍是「写数 ＋ 标 `'manual'`」，只是那个数改叫 `parsed.px`。
    expect(sections).toContain("{ [k]: parsed.px, [autoKey]: 'manual' }")
  })

  it('填 `50%` ⇒ 那一轴标成 `\'pct\'` 并写 `wPct`/`hPct`（**百分比留在模型里**，每趟重排现乘）', () => {
    // 与上一条同一个门口的另一支：`'pct'` 与 `'manual'` 都是「用户亲手定的」，
    // 区别只在「钉死的那个数是像素还是百分数」——`'pct'` 那支**不写 `w`/`h`**。
    expect(sections).toContain("{ [autoKey]: 'pct', [pctKey]: parsed.pct }")
  })

  it('「再按一下取消」落到 `\'manual\'`（用户按这一下的意思是「回到我自己那个数」）', () => {
    expect(sections).toContain("const on = autoOf(k) !== mode;")
    expect(sections).toContain("[autoKey]: on ? mode : 'manual'")
    // 🔴 阴性对照：那一格**不许**写回 `undefined` / 直接被删掉（「清掉」＝回到撑满，第八十二轮那个 bug）
    expect(sections).not.toContain('[autoKey]: on ? mode : undefined')
    expect(sections).not.toContain('[autoKey]: on ? mode : null')
  })

  it('🔴 幂等那道闸认 `\'manual\'`（不认的话：填同一个数会被当成「变过了」，反复压历史）', () => {
    // ⚠️ 第一百零七轮把 `null` 那一档从闸里**收掉了**：从前「当前值就等于填的这个数」时，
    //    哪怕这一轴从来没被手工定过（`null`）也直接早退 —— 于是「填数」这个动作在
    //    那个角落**什么都没做**（那一轴仍是「跟排版器走」＝格子里会弹回撑满）。
    //    现在只有「已经是 `'manual'` 且数没变」才早退：第一次填下去会真的把它钉住，
    //    再填同一个数才是空操作 —— 「写数就是手工说了算」那句在这一角也对上了。
    expect(sections).toContain("if (el[k] === parsed.px && autoOf(k) === 'manual') return;")
    // 百分比那一支同一道闸（认 `'pct'`）：不然每按一次回车都压一趟历史
    expect(sections).toContain("if (autoOf(k) === 'pct' && el[pctKey] === parsed.pct) return;")
  })
})

describe('🔴 格子里按「撑满**高**」：**两笔一起写**（用户口径 2026-10-11 第八十四轮「图片的高也要支持撑满」＋「是单元格里面的」）', () => {
  // 行为那一半（行高怎么摊、撑满那行原地不动、排两遍逐位相同）钉在
  // `i-canvas-cell-layout.spec.ts` 与 `i-canvas-table.spec.ts`；`cellFillHeightOf` 本身钉在
  // `i-canvas-doc.spec.ts`。这一条补的是**写入口**：少了那一笔 `h`，模型层全对、
  // 排版器却按**旧的那个矮数**给这一行定高 —— 真机症状是「按了撑满，图没变、别的行倒长了」，
  // 两边都不报错。
  /* ⚠️ **收尾那个端点写错过一次**：`'const setSize'` 是这一档**早就改掉的老名字**（现在是
     `sizeChanged`）⇒ `indexOf` 给 `-1` ⇒ `slice(at, -1)` 一路吞到文件尾（只差最后一个字符）。
     那种假绿比红还坏：下面那几条 `not.toContain` 会拿**整个文件剩下的部分**当切片，
     看着全绿，其实一条也没有真钉在 `setAuto` 上。端点取**当下**那个名字，且显式断言取到了。 */
  const slice = (() => {
    const at = sections.indexOf("const setAuto = (k: 'w' | 'h'")
    const end = at < 0 ? -1 : sections.indexOf('const sizeChanged', at)
    return at < 0 || end < 0 ? '' : sections.slice(at, end)
  })()

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(slice).toContain('const setAuto')
    expect(slice).toContain('cellFillHeightOf')
    // 🔴 收尾端点也是**代码**：`setSize` 那个老名字回来 / 又改名 ⇒ 这里当场红，不是静默吞掉文件尾
    expect(sections).toContain('const sizeChanged')
    expect(slice).not.toContain('const sizeChanged')
    // 反面：切片不许吞掉半份文件（`setAuto` 那一段只有几十行）
    expect(slice.length).toBeLessThan(6000)
  })

  it('🔴 按下「撑满（高）」时，`h` 先写成**这一格现在的内容高**', () => {
    expect(slice).toContain("if (k === 'h' && mode === 'fill' && on) {")
    expect(slice).toContain('const fit = cellFillHeightOf(m, el.id);')
    expect(slice).toContain('if (fit !== null) p.h = fit;')
  })

  it('🔴 那一笔带 `null` 闸：页面上的件（`cellFillHeightOf` 给 `null`）**一个字节都不碰** `h`', () => {
    // 少了 `fit !== null` 这道闸，外面的件会被写成 `p.h = null` ⇒ 尺寸成 0 / `NaN`。
    // （阴性那半边钉在 `i-canvas-doc.spec.ts` 的「页面上的件 ⇒ 两个都 null」那一条。）
    expect(slice).toContain('if (fit !== null) p.h = fit;')
    expect(slice).not.toContain('p.h = fit ??')
    expect(slice).not.toContain('p.h = fit ||')
  })

  it('阴性对照：宽那一轴**不**跟着写（撑满宽由列宽那条链管，写 `w` 会把列宽钉死）', () => {
    expect(slice).not.toContain("if (k === 'w' && mode === 'fill'")
    expect(slice).not.toContain('p.w = fit;')
  })

  it('阴性对照：**再按一下取消**（`on === false`）时不许写 `h`（那一笔只属于「按下去」那一下）', () => {
    expect(slice).toContain('&& on')
  })
})

describe('🔴 选中框盖住格里的件：指针落在框上时按**位置**往下找那件本体', () => {
  // 用户口径 2026-10-11 第八十二轮：「如果先选中了单元格，里面的内容就不能直接选中，必须
  // **取消选中单元格才能再次选中**，这个体验不好」。根因：点表 ⇒ 选中的是**表**，
  // `.ice-sel` 那个框就**是整张表**（z 1000000 > 格里那件自己那几级 z），再点格里的件时
  // 指针最先落到**框**上 ⇒ `closest('[data-el-id]')` 拿到表的 id。
  it('pointerdown 里那条兜底还在（`elementsFromPoint` 找**不是选中框**的那一件）', () => {
    expect(editor).toContain("if (id && elEl?.classList.contains('ice-sel')) {")
    expect(editor).toContain('document')
    expect(editor).toContain('.elementsFromPoint(e.clientX, e.clientY)')
    expect(editor).toContain("!n.classList.contains('ice-sel')")
  })

  it('🔴 兜底用的是 `elementsFromPoint`，**不是**给 `.ice-sel` 加 `pointer-events: none`', () => {
    // 那个框还要接住「按住元素本体拖动」那一下，而且它下面压着行/列热条那一族层（z 1000005）——
    // 动 `pointer-events` 是另一件事（会把拖动入口一起关掉）。这条是**阴性对照**：
    // 哪天有人图省事改成 `pointer-events: none`，这里当场红。
    const css = read('../index.css')
    expect(css).not.toMatch(/\.ice-sel\s*\{[^}]*pointer-events:\s*none/)
  })
})

describe('🔴 拖**角** ＝ 等比缩放：接线（用户口径 2026-10-11 第八十三轮「所有组件：拖动四个角是需要等比缩放」）', () => {
  // 几何那一半（`lockCornerBox` / `snapCorner` / `frameResizeFloor`）钉在
  // `i-canvas-snap.spec.ts` 与 `i-canvas-table.spec.ts`；这一份补的是**接线** ——
  // 「纯函数全对、而手柄那一支没接上」这种组合两边都不报错，只在真机上表现为「拖角还是老样子」。
  const slice = (() => {
    const at = editor.indexOf('const [id, box0] = [...d.orig.entries()][0];')
    return at < 0 ? '' : editor.slice(at, editor.indexOf('showGuides(snapped.guides);', at))
  })()

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(slice.length).toBeGreaterThan(400)
  })

  it('角那一趟走 `snapCorner`（只吸主导那条边），其余六个锚点照旧 `snapResize`', () => {
    expect(slice).toContain('const corner = d.handle.x !== 0 && d.handle.y !== 0;')
    expect(slice).toContain('? snapCorner(base, dragged, d.handle, snapCtx, floors)')
    expect(slice).toContain(': snapResize(dragged, d.handle, snapCtx);')
  })

  it('🔴 角那一趟**必须带上表格的地板**（少了它：缩到地板附近 `frameResizePatch` 再夹一次 ⇒ 比例当场破）', () => {
    // 这是「比例不漂」在真机上的那一半：单测里 `patch ∘ lock` 恒等只在地板传对了时才成立。
    expect(slice).toContain('frameResizeFloor(el0, d.handle, TABLE_MIN_COL)')
    expect(slice).toContain('snapCorner(base, dragged, d.handle, snapCtx, floors)')
  })

  it('🔴 比例基准取 `pointerdown` 冻下的 `d.base`（不是这一帧现算的框）', () => {
    expect(slice).toContain('const base: ISnapBox = d.base ?? box0;')
  })

  it('🔴 阴性对照：**这一帧绝不许现算基准**（`tableColsOf(el0)` / `rowHeightsOf(el0)` 出现在这儿就是「越拖越飞」）', () => {
    // 真机走查逮到的：现算拿到的是**上一帧写回去的结果**，而 `dragged` 里那个 `dx` 是
    // **从手势起点算起的总位移** ⇒ 两笔叠起来 = 每帧再加一遍总位移。
    // 实测读数（手掌拖 (+60,+20)，表 600×300 / 2:1）：逐帧框 615×308 → **645×323 → 690×346 → 750×376**
    // —— 位移只有 60px，宽却涨了 150px。屏幕上就是「拖角越拖越飞」，控制台一个错都不报。
    expect(slice).not.toContain('tableColsOf(el0)')
    expect(slice).not.toContain('rowHeightsOf(el0)')
  })

  it('🔴 拖的起点恒取 `d.orig`（`pointerdown` 那一刻）—— **不是**上一帧写回的模型值', () => {
    // 拿**当下模型**当拖动基准，这仓真出现过（`el0` 每帧都被上一帧的 `merge` 写过 ⇒ 逐帧累乘，
    // 屏幕上表现为「越拖比例越歪 / 框先跳一下再跟着手走」）。这条是阴性对照。
    expect(slice).toContain('const [id, box0] = [...d.orig.entries()][0];')
    expect(slice).not.toContain('el0.w + dx')
    expect(slice).not.toContain('el0.h + dy')
  })
})

describe('🔴 拖角的基准在 `pointerdown` 那一刻冻住（表格＝「画出来那一帧」）', () => {
  // ⚠️ 端点只能用**代码**（`strip()` 把注释整片剔了 —— 拿注释当锚点会得到空切片、
  //    而下面那三条 `toContain` 全是假绿；这条纪律与 `ick-table-cell-card.spec.ts` 同一处）
  const pd = (() => {
    const at = editor.indexOf('const h = HANDLES.find((x) => x.id === handleEl.dataset.handle)!;')
    return at < 0 ? '' : editor.slice(at, editor.indexOf("drag.current = { mode: 'move'", at))
  })()

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(pd.length).toBeGreaterThan(400)
  })

  it('🔴 只有**角** + **表格**才换基准（四条边中点、别的元素型别照旧走 `orig`）', () => {
    expect(pd).toContain('h.x !== 0 && h.y !== 0 && firstEl?.kind === \'table\'')
    expect(pd).toContain('rowHeightsOf(firstEl).reduce')
    expect(pd).toContain('Math.max(tableColsOf(firstEl), Math.round(firstEl.w))')
  })

  it('🔴 那一份基准**写进 `drag.current`**（不写进去＝`pointermove` 那一支读不到，等于没冻）', () => {
    expect(pd).toContain('drag.current = { mode: \'resize\'')
    expect(pd).toContain('base: drawBase')
    expect(pd).toContain('const drawBase: ISnapBox | undefined =')
  })
})

describe('🔴 分界线热条**不许**压住格里的件那八个把手（`handTable` 的次序）', () => {
  // 用户口径 2026-10-11 第八十二轮：「图片放到单元格中后，无论哪种模式都应该要支持随意缩放」。
  // 真机上量出来的：往一格插图那条路（`ICanvasPalette.addIntoCell`）落完还会**把格选区补回来**
  // ⇒「图插好了、格还亮着」是**默认状态**。那时若 `cellMark` 先赢，`handTable` 给的是**那张表**
  // ⇒ 热条照画（`.ice-colhand`/`.ice-rowhand`，z **1000005** > `.ice-sel` 的 1000000）；
  // 而格里的件被「撑满」拉成整格大小之后，**四条边与四个角全落在分界线上** ——
  // 探针量过：`elementFromPoint` 在 e/n/se/nw 四处都命中热条 ⇒ **八个把手只剩 w / sw 按得中**，
  // 拖右边改的是**列宽**（真机实测 `colWByRow` 从 `[341,341]` 变成 `[421,261]`，图只是跟着被拉宽）。
  const slice = (() => {
    const at = editor.indexOf('const handTable = (() => {')
    return at < 0 ? '' : editor.slice(at, editor.indexOf('})();', at))
  })()

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(slice.length).toBeGreaterThan(200)
  })

  it('🔴 「只选中一件」那一档**排在格选区那一档前面**', () => {
    // ⚠️ 第一百一十二轮（Ctrl 多选）起格选区是**一片**（`cellMarks`），判据跟着改成
    //    `cellMarks.length` / `cellMarks[0].table` —— 次序本身一个字没动。
    expect(slice).toContain('if (selected.length === 1) {')
    expect(slice).toContain('if (cellMarks.length) return cellMarks[0].table;')
    expect(slice.indexOf('if (selected.length === 1) {')).toBeLessThan(
      slice.indexOf('if (cellMarks.length) return cellMarks[0].table;'),
    )
  })

  it('🔴 阴性对照：**不是**「格选区先赢、选中一件那条排在它后面」（改回去就红）', () => {
    // 两句次序颠倒的话，屏幕上表现为「图能选中、八个把手只有两个拖得动」，
    // 而模型、单测、控制台**一处都不报错** —— 只有真机上量 `elementFromPoint` 才看得出来。
    expect(slice.indexOf('if (cellMarks.length) return cellMarks[0].table;')).toBeGreaterThan(
      slice.indexOf('if (selected.length === 1) {'),
    )
  })

  it('🔴 选中**单件**返回那件（不是表）⇒ 热条整片不画（`handTable` 非 table ⇒ `null`）', () => {
    // 「选中了别的件」这一档现在落在 `selected.length === 1` 的 `null` 分支里：
    // 选中的是图/字 ⇒ `one?.kind === 'table'` 为假 ⇒ 返回 `null` ⇒ 热条不画。
    expect(slice).toContain("return one?.kind === 'table' ? one : null;")
  })
})

describe('🔴 分界线热条给控制点**让一小块**（第一百一十一轮）—— 用户口径 2026-10-13「行线或列线正好和控制节点对齐时，分不清是拖控制点还是拖行/列线」', () => {
  // 纯几何（挖几段、留几段）钉在 `i-canvas-table.spec.ts` 的 `barPieces` 那一族；
  // 这一份补的是**接线** —— 纯函数全对、而编辑器压根不调它（或者轴传反了）这种组合
  // 两边都不报错：屏幕上表现为「热条**整根不见了**」或「还是分不清」，而单测全绿。
  const sliceOf = (head: string): string => {
    const at = editor.indexOf(head)
    return at < 0 ? '' : editor.slice(at, editor.indexOf('})();', at))
  }
  const holes = sliceOf('const handleHoles = (() => {')
  const col = sliceOf('const colHands = (() => {')
  const row = sliceOf('const rowHands = (() => {')

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    for (const s of [holes, col, row]) expect(s.length).toBeGreaterThan(200)
  })

  it('🔴 洞就是**选中框那八颗把手**：同一句算式（百分比 ＋ `HANDLE_SIZE` 的半个身位）', () => {
    expect(holes).toContain('for (const h of HANDLES) {')
    expect(holes).toContain('((h.x + 1) / 2) * el.w - HANDLE_SIZE / 2')
    expect(holes).toContain('((h.y + 1) / 2) * el.h - HANDLE_SIZE / 2')
    expect(holes).toContain('w: HANDLE_SIZE')
  })

  it('🔴 **只收画在这一页上的**把手（与选中框那一趟同一句判据 —— 别的页上的把手不在屏幕上）', () => {
    expect(holes).toContain('(chainOf(el.id)?.[0]?.el ?? el).page !== handPage')
  })

  it('🔴 两根热条都调了 `barPieces`，而且**轴不许传反**', () => {
    // 列宽条竖着走 ⇒ 长轴是 `'y'`；行高条横着走 ⇒ 长轴是 `'x'`。
    // 传反的话：切的那一刀落在条的**宽**上（7px）⇒ 每一段都短过 `BAR_MIN` ⇒ **一根都不剩**
    // （「热条整片消失」），而 `barPieces` 自己的单测照旧全绿。
    expect(col).toContain("barPieces(bar, handleHoles, 'y')")
    expect(row).toContain("barPieces(bar, handleHoles, 'x')")
    expect(col).not.toContain("handleHoles, 'x'")
    expect(row).not.toContain("handleHoles, 'y'")
  })

  it('🔴 没挖过的那一根**逐字照旧**（`whole` 认的是同一性）＋ 每一段**各自按自己的 rect 转**', () => {
    expect(col).toContain('const whole = pieces.length === 1 && pieces[0] === bar;')
    expect(row).toContain('const whole = pieces.length === 1 && pieces[0] === bar;')
    // 宽/高只在切过以后才写进行内（没切过让 CSS 的 7px 说了算 ⇒ 与从前一个字节不差）
    expect(col).toContain('...(whole ? null : { width: pc.w })')
    expect(row).toContain('...(whole ? null : { height: pc.h })')
    // `spinOf` 只读 `x`/`y` ⇒ 每一段必须拿**自己那一段**去转，拿整根条的 rect 转会把段错开
    expect(col).toContain('...spinOf(links, pc)')
    expect(row).toContain('...spinOf(links, pc)')
  })

  it('🔴 **挖洞不改手势语义**：每一段照旧带着整根条那份 `data-colhand-rows`（不然会把一根拆成几根各管一截）', () => {
    // 那正是「热条的长度＝这一下真正会改到的范围」（第八十五轮）与 `colWByRow` 之间的那条线：
    // 按段缩小 `rows` 的话，规整的表会被凭空写进 `colWByRow`（存量文件整批变形）。
    // ⚠️ 第一百一十二轮把「这一根条盖哪几行」抽成了 `emit(b, start, end)`（多块选区要出好几根）
    //    ⇒ 那两句算式从 `r - start` 变成 `end - start`，**意思一个字没变**（都还是整根的跨度）。
    expect(col).toContain('data-colhand-rows={end - start}')
    expect(col).not.toContain('data-colhand-rows={pc')
    expect(row).toContain('data-rowhand={b}')
  })
})

describe('🔴 分栏后吸附吃**栏界**：接线（用户口径 2026-10-12「分栏后中间的栏框要有吸附功能」）', () => {
  // 纯函数那一半（`candidates` 从 `ctx.cols` 反出栏界、且**只喂 x 轴**）钉在 `i-canvas-snap.spec.ts`；
  // 这一份补的是**接线** —— 「纯函数全对、而 `ctxOf` 压根不带栏」这种组合两边都不报错，
  // 只在真机上表现为「分了栏，拖动还是吸不到栏框」。
  const slice = (() => {
    const at = editor.indexOf('const ctxOf = useCallback(');
    if (at < 0) return '';
    const end = editor.indexOf(String.fromCharCode(10) + '  );', at);
    return end < 0 ? '' : editor.slice(at, end + 5);
  })();

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(slice.length).toBeGreaterThan(200);
  });

  it('🔴 栏与纸面/版心取的是**同一页**（拿别页的栏去吸本页的件＝吸到一根看不见的线上）', () => {
    // ⚠️ 第一百零二轮起页号多了一层「拖动中跨页 ⇒ 按指针那一页」的覆盖，断言跟着改
    expect(slice).toContain('const page = pageOverride ?? (first ? (findEl(model, first)?.page ?? 0) : 0);');
    expect(slice).toContain('const g = geoOf(page);');
    expect(slice).toContain('cols: colsOf(page)');
  });

  it('🔴 依赖里有 `colsOf`（漏了 ⇒ 改栏数 / 换页之后拿的还是旧 ctx）', () => {
    expect(slice).toContain('[othersOf, geoOf, colsOf, model],');
  });

  it('🔴 画线与吸附共用**同一个** `colsOf`（各写一份 ⇒ 「线画着却吸不上」或「没画线却吸得住」）', () => {
    // 画线那一处在按页渲染的循环里：`const cols = colsOf(p);`（`p` ＝ 那一页的页号）
    expect(editor).toContain('const cols = colsOf(p);');
    expect(editor).toContain('cols: colsOf(page)');
  });
});