/** 就地编辑层**与元素共用一份几何、一份层级** —— iCook 第八十五轮（2026-10-12）。
 *
 *  用户口径：「文字组件：选中的位置与尺寸，双击进入编辑还有一个位置与尺寸，这两个数据应该是
 *  **共享的，不能单独存储**」，追问两条，用户选的是**「与元素框逐点相同」**＋**「跟元素自己的
 *  层级」**。
 *
 *  症状（真机实测，一件带两个行内公式的文字）：
 *   · 位置尺寸：元素框 / 选中框 **300×21**，双击之后 `.ice-rf` 量到 **300×24.3** —— 差的
 *     那一圈是**编辑层独有的装饰**：每个 chip 的 `border + padding`（宽 +10 / 高 +2）、
 *     `.ice-rf-box` 自己那 1px 边框。画布那一份（`CANVAS_EL_CSS` 的 `.blk math`）是**裸 MathML**。
 *   · 层级：`.ice-rf` 写死 `z-index:1000020` ⇒ 双击改字的那一件**跳到所有件的最上层**，
 *     与画布排的版对不上（`.ice-sel` 是 1000000，`.ice-guide` 1000010）。
 *
 *  为什么不写组件测试：`ICanvasEditor` 太大、这个仓只测 lib（同 `canvas-wysiwyg-typing.spec.ts`
 *  / `canvas-press-refocus.spec.ts` 那条写法：**读源码守形状**）。这几条守的是「两份数据是一份」：
 *  它们坏掉时屏幕上就是「框大一圈 / 双击那件跳到最上面」，而控制台一句话都没有。
 *
 *  ⚠️ 每段切片都**先断言端点**（见第一条用例）：锚点一旦落空（`indexOf` 回 -1、切出空串），
 *  下面的 `toContain` 全变假绿 —— 那是这一族断言最容易自伤的地方。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const editor = read('../components/ICanvasEditor.tsx')
const field = read('../components/CanvasRichField.tsx')
const css = read('../index.css')
const html = read('./i-canvas-html.ts')
const ocr = read('./ocr-html.ts')

/** 从一段 CSS 文本里切出**某一条规则**（选择器 → 它那个右花括号）。端点落空回空串。 */
const rule = (text: string, sel: string): string => {
  const i = text.indexOf(sel)
  if (i < 0) return ''
  const j = text.indexOf('}', i)
  return j < 0 ? '' : text.slice(i, j + 1)
}

/** 就地改字那一块（`.ice-body` 那一段 JSX）：从 `.ice-body` 切到下一条注释为止。 */
const atBody = editor.indexOf('<div className="ice-body">')
const atBodyEnd = atBody < 0 ? -1 : editor.indexOf('{/* **布局网格的虚线参考线**', atBody)
const bodyJsx = atBody < 0 || atBodyEnd < 0 ? '' : editor.slice(atBody, atBodyEnd)

/** 编辑框那一份 props（`const richField = …` 到它那一行 `) : null;`）。 */
const atRich = editor.indexOf('const richField =')
const atRichEnd = atRich < 0 ? -1 : editor.indexOf(') : null;', atRich)
const richJsx = atRich < 0 || atRichEnd < 0 ? '' : editor.slice(atRich, atRichEnd)

/** 「编辑层插在哪儿」那一段（`editSlotAfter` 的整个函数体）。 */
const atSlot = editor.indexOf('const editSlotAfter =')
const atSlotEnd = atSlot < 0 ? -1 : editor.indexOf('\n  };', atSlot)
const slotBody = atSlot < 0 || atSlotEnd < 0 ? '' : editor.slice(atSlot, atSlotEnd)

/** 「编辑层要跟哪一件」那一行（`editRoot`）。 */
const atRoot = editor.indexOf('const editRoot =')
const rootLine = atRoot < 0 ? '' : editor.slice(atRoot, editor.indexOf('\n', atRoot))

describe('就地编辑层与元素**共用一份几何**（「与元素框逐点相同」）', () => {
  it('切片切得出来（端点落空了下面全是假绿）', () => {
    expect(atBody).toBeGreaterThan(0)
    expect(atBodyEnd).toBeGreaterThan(atBody)
    expect(bodyJsx).toContain('ice-body')
    expect(atRich).toBeGreaterThan(0)
    expect(atRichEnd).toBeGreaterThan(atRich)
    expect(richJsx).toContain('CanvasRichField')
    expect(atSlot).toBeGreaterThan(0)
    expect(atSlotEnd).toBeGreaterThan(atSlot)
    expect(slotBody).toContain('bodyPartsByPage')
    // 四条规则都真的切出来了（不是空串 —— 空串过不了下面任何一条 toContain）
    for (const sel of ['.ice-rf {', '.ice-rf-box {', '.ice-chip {', '.ice-rf-edit {']) {
      expect(rule(field, sel).length).toBeGreaterThan(20)
    }
    expect(rule(css, '.ice-sel-editing {').length).toBeGreaterThan(20)
  })

  it('🔴 框的四个数**全部取模型那一份**（left/top/宽/高，高由 `maxH` 夹住）', () => {
    // 位置与宽：与选中框用的是同一批字段（`editingEl.w` / `editingEl.h` / `absOf`）
    expect(richJsx).toContain('x={absOf(editingEl).x}')
    expect(richJsx).toContain('y={absOf(editingEl).y}')
    expect(richJsx).toContain('w={editingEl.w}')
    expect(richJsx).toContain('h={editingEl.h}')
    // 高就写元素那个高（唯一的例外是纸的下沿，见 `canvas-wysiwyg-typing.spec.ts` 那条）
    expect(field).toContain('height: maxH === undefined ? h : Math.min(h, maxH),')
    // 阴性对照：那一版「至少元素那么高」（min-height 兜底）不该再出现
    expect(rule(field, '.ice-rf {')).not.toContain('min-height')
    expect(field).not.toContain('minHeight:')
  })

  it('🔴 编辑层**不带任何占布局的装饰**（蓝框与 chip 的圈都改走 box-shadow）', () => {
    const box = rule(field, '.ice-rf-box {')
    expect(box).toContain('box-shadow: 0 0 0 1px #1677ff')
    expect(box).not.toContain('border:')
    expect(box).not.toContain('padding')
    // 底色透明：编辑框就是元素框，底下那件（以及纸面）该透出来就透出来
    expect(box).toContain('background: transparent')
    const chip = rule(field, '.ice-chip {')
    expect(chip).toContain('margin: 0')
    expect(chip).toContain('padding: 0')
    expect(chip).toContain('border: none')
    expect(chip).toContain('box-shadow: 0 0 0 1px #adc6ff')
    // 阴性对照：从前那两圈**占布局**的装饰（chip 的 margin/padding/border、框的 1px 边框）
    expect(chip).not.toContain('border: 1px solid')
    expect(chip).not.toContain('margin: 0 1px')
    expect(field).not.toContain('border: 1px solid #1677ff;')
    // 划过照样要出声（手型光标那条路没被改掉）
    expect(chip).toContain('cursor: pointer')
    // 而**画布那一份**仍是裸 MathML：它那边不许有 chip 这一圈（两边对不上就是这么来的）
    expect(html).not.toContain('ice-chip')
  })

  it('🔴 换行规则**照抄画布那一份**（`pre-wrap` 会画出连敲的空格、`word-break` 缺省又不折长串）', () => {
    const edit = rule(field, '.ice-rf-edit {')
    const canvas = rule(ocr, '.txt {')
    expect(edit).toContain('white-space: pre-line')
    expect(edit).not.toContain('pre-wrap')
    // 画布那一份（`CANVAS_EL_CSS`）正是 `pre-line` —— 两边同一个口径才谈得上「逐点相同」
    expect(canvas).toContain('white-space: pre-line')
    // 🔴 **2026-10-12 第八十八轮把这一条翻过来了**（用户口径「文字组件不自动换行了」）：
    //    一长串数字 / 英文单词**一个折点都没有**，缺省 `word-break` 一个机会都不给 ⇒
    //    字一路往右跑出框外、被 `.blk` 的 `overflow:hidden` 裁掉。两边**都要写、写同一个值**
    //    —— 一边有一边没有，又成了这条用例一开始说的那个病（编辑时折了行、收起来不折）。
    expect(canvas).toContain('word-break: break-word')
    expect(edit).toContain('word-break: break-word')
    // 阴性对照：`break-all` 会把英文单词从中间劈开（卷子里不能这样），两边都不许出现
    expect(canvas).not.toContain('break-all')
    expect(edit).not.toContain('break-all')
  })

  it('🔴 chip 里的公式与画布那一份**同一条对齐规矩**（写 middle 会让公式低 2.1px、还挤出滚动条）', () => {
    // 画布那一份是裸 MathML（CANVAS_EL_CSS 的 .blk math），只定字体与 1.06em；
    // 真机实测（第八十五轮）：编辑这一份从前多写了一句 vertical-align: middle ⇒
    //   ① 公式比画布低 2.1px（dy 4 / 4.3 对 1.9 / 2.6）；
    //   ② 多出来的那一截让**一行高**的编辑框平白溢出 1px ⇒ 框里冒出 17px 竖滚动条
    //      ⇒ 可编辑宽度 678 缩到 661 ⇒ **折行位置与画布对不上**。
    const chipMath = rule(field, '.ice-chip math {')
    const blkMath = rule(ocr, '.blk math {')
    expect(chipMath.length).toBeGreaterThan(20)
    expect(blkMath.length).toBeGreaterThan(20)
    // 两边都**不写**对齐（缺省 baseline 本来就一样）
    expect(blkMath).not.toContain('vertical-align')
    expect(chipMath).not.toContain('vertical-align')
    // 阴性对照：从前那一句不许再长回来
    expect(field).not.toContain('vertical-align: middle')
    // 缩放那一半也得同款（漏了就是公式比画布小 6%）
    expect(chipMath).toContain('font-size: 1.06em')
    expect(blkMath).toContain('font-size: 1.06em')
  })

  it('🔴 编辑框透明之后**底下那件自己的字不画**（两处都画就是双影）', () => {
    // 这一对是拆不开的：编辑框做成透明（＝元素框）之后，底下那件自己的旧字会原样透出来
    // —— 真机实测：打一个字母，新旧两份字并排在框里。只隐藏**字**，框与命中区留在原地。
    expect(editor).toContain('hideTextOf: hideTextId')
    expect(editor).toContain("const hideTextId = editing && findEl(model, editing)?.kind === 'text' ? editing : undefined;")
    expect(editor).toContain('[model, pages, title, hideTextId]')
    // 库里那一头（**真跑**的那条在 i-canvas-html.spec.ts）：按 id 隐藏字、别的逐字节不动
    expect(html).toContain("ctx.hideTextOf === el.id ? 'visibility:hidden;' : ''")
  })
})

describe('🔴 着重号三档字形（第一百三十六轮；用户口径 2026-10-14「着重号支持设置…」的形状那条）', () => {
  // 两条来历，别再各试一遍：
  //  ① **为什么要换字形**（第一百三十五轮，用户口径「着重号能否大些」）：浏览器把
  //     `text-emphasis: dot` 这个**关键字**画得极小，真机量过（SimSun / 64px）只有
  //     8×8 ≈ 0.125em；CSS **没有**「着重号多大」这一位（`text-emphasis-size` 早从草案里删了）
  //     ⇒ 唯一的杠杆是字形。
  //  ② **为什么按形状分三条**（第一百三十六轮）：形状是**唯一 Word 也跟得上的那一维**
  //     （`w:em@w:val` 正好有 dot / circle / comma，真机渲染读数见真源那份文档），
  //     而每一档在画布与导出件里必须是**同一个东西** —— 所以两处各三条、逐档逐字相同。
  const SHAPES = [
    ['dot', "'●'"],
    ['circle', "'○'"],
    ['sesame', 'sesame'],
  ] as const
  /** 一条规则的花括号里面那一截（`{ … }`）—— 跨面比的就是它。 */
  const decl = (r: string) => (r ? r.slice(r.indexOf('{'), r.indexOf('}') + 1) : '')
  const canvasOf = (sh: string) => decl(rule(ocr, `.blk [style*="text-emphasis:${sh}"]`))
  const editOf = (sh: string) => decl(rule(field, `.ice-rf-edit [style*="text-emphasis:${sh}"]`))

  it('两处三档都切得出来（端点落空了下面全是假绿）', () => {
    for (const [sh] of SHAPES) {
      expect(canvasOf(sh).length, sh).toBeGreaterThan(20)
      expect(editOf(sh).length, sh).toBeGreaterThan(20)
    }
  })

  it('每一档的字形是什么，且都带 `!important`', () => {
    // 🔴 `!important` 是**这一条能不能生效**的全部：模型给的是**行内**的 `text-emphasis:dot`，
    // 行内样式压过任何不带 !important 的规则 —— 真机阴性对照：去掉 !important 量到的仍是 8×8。
    for (const [sh, glyph] of SHAPES) {
      expect(canvasOf(sh), sh).toBe(`{ text-emphasis-style: ${glyph} !important; }`)
      expect(canvasOf(sh), sh).toContain('!important')
    }
    // 反面：不许写成那个画得极小的关键字（那正是①要治的病）
    expect(ocr).not.toContain('text-emphasis-style: dot')
    expect(field).not.toContain('text-emphasis-style: dot')
  })

  it('逗号那一档用 `sesame`，**不是**字符串「、」', () => {
    // 真机量过：字符串 '、' 的墨只有 8×8 —— 着重号是按缩小字号画的，而「、」的墨只是它字身
    // 左下一小截 ⇒ 在画布上小得跟原来那个默认点一样（正是①要治的病）。`sesame`（中文的ゴマ点，
    // 本来就是「、」形）量到 22×21 ≈ 0.328em，与 '●' / '○' 一个量级。
    expect(canvasOf('sesame')).toContain('sesame')
    expect(canvasOf('sesame')).not.toContain("'、'")
  })

  it('🔴 每条都要认**两种写法**（冒号后带空格 / 不带）—— 少了带空格那条，编辑器里就是坏的', () => {
    // 画布那份 HTML 是 `innerHTML` 的**原文**（`keepStyle` 归一后冒号后无空格）；
    // 编辑器那份是 **JS 设进 DOM 的**（ProseMirror 走 `style.cssText`），CSSOM 会重新序列化成
    // `text-emphasis: dot; …`（冒号后多一个空格）。真机实测（无头 Edge）：
    // `matches('[style*="text-emphasis:dot"]')` 对 JS 设的那份是 **false**。
    // ⇒ 少了带空格那一条：编辑时圈不放大、逗号一个字都不出现，而收起来画布是对的。
    for (const [sh] of SHAPES) {
      expect(ocr, sh).toContain(`.blk [style*="text-emphasis: ${sh}"]`)
      expect(field, sh).toContain(`.ice-rf-edit [style*="text-emphasis: ${sh}"]`)
    }
  })

  it('两处**逐档同一份声明**（不一致的症状：编辑时一个样、收起来另一个样）', () => {
    // 与 sup/sub、`pre-line`、`.blk math` 那几条同一个病：编辑态与画布各写一份，一份改了一份
    // 没改 ⇒ 打字时看到的与收起来之后不是一回事，而**控制台一句话都没有**。
    for (const [sh] of SHAPES) expect(editOf(sh), sh).toBe(canvasOf(sh))
  })
})

describe('🔴 着重号：模型那一头存的是**形状**，位置跟着形状走（第一百三十六轮）', () => {
  const rich = read('./i-canvas-rich.ts')

  it('白名单、守卫、编辑器**共用一份取值域**（三处各写一串 `===` 必然漂）', () => {
    const g = rich.indexOf('export function isEmphShape')
    expect(g, '`i-canvas-rich.ts` 里那个 `isEmphShape` 守卫找不到了').toBeGreaterThan(0)
    // 切到守卫那个收尾花括号（函数体里没有别的花括号）——**不用转义**，免得被 heredoc 吃掉
    const guard = rich.slice(g, rich.indexOf('}', g))
    for (const sh of ['dot', 'circle', 'sesame']) expect(guard, sh).toContain("'" + sh + "'")
    // 白名单那一格**用守卫**，不自己再写一串比较
    const i = rich.indexOf('/^text-emphasis$/i')
    expect(i, '白名单里那条 `text-emphasis` 找不到了').toBeGreaterThan(0)
    expect(rich.slice(i, rich.indexOf('],', i))).toContain('isEmphShape(x)')
    // 编辑器吐的是**形状** ＋ 由形状定的位置，不再写死 `dot`
    expect(field).toContain('text-emphasis: ${shape}; text-emphasis-position: ${EMPH_SIDE[shape]}')
    expect(field).not.toContain('text-emphasis: dot; text-emphasis-position:')
  })

  it('落上还是落下**由形状定**，而那张表只有一份（`EMPH_SIDE`）', () => {
    // 点落字下（中文着重号的正典），圈与逗号落字上 —— 与 Word 真机渲染逐档对齐。
    // ⚠️ 面板上因此**不另给位置那一行**：Word 没有「字上实心点」，给了就是给一个存不住的选择。
    expect(rich).toContain("dot: 'under'")
    expect(rich).toContain("circle: 'over'")
    expect(rich).toContain("sesame: 'over'")
  })
})

describe('就地编辑层与元素**共用一份层级**（「跟元素自己的层级」）', () => {
  it('🔴 编辑层不再有写死的 `z-index`（那一版让它浮在所有件上面）', () => {
    const rf = rule(field, '.ice-rf {')
    expect(rf).toContain('position: absolute')
    expect(rf).not.toContain('z-index')
    // 阴性对照：从前那个数（1000020）不该再出现在框上 —— 也不许换个地方又长出来
    // （整份文件里它**只准出现一次**，就是下面那条公式小窗）
    expect(rf).not.toContain('1000020')
    // 整段样式里 `z-index` **只剩一处**：公式小窗（见下面那条）。框自己那一条没了。
    expect([...field.matchAll(/z-index:\s*(\d+);/g)].map((m) => m[1])).toEqual(['1000020'])
    // 但它**不是**「没有层级」：值由父层给（下面那条），没给时按树序排
    expect(richJsx).toContain('z={paintZ(editingEl.z)}')
  })

  it('🔴 传进去的那个 `z` 与 `elementHtml` 给元素自己写的那一句**同款**（同一个 `paintZ`）', () => {
    // 🔴 **第八十六轮起这把尺子叫 `paintZ`**（用户口径「组件层级：下移或置底后组件会消失」）：
    //    正数才写 `z-index`，**负的与「没设过」同档**（写了会让件沉到纸白底之下、凭空消失）。
    //    理由与真机读数见 `i-canvas-html.ts` 里 `paintZ` 那一段，与 `icanvas-layer-floor.spec.ts`。
    expect(html).toContain('const zi = paintZ(el.z)')
    expect(html).toContain("const z = zi === undefined ? '' : `z-index:${zi};`")
    // 编辑层这一份：同一个 `paintZ`（0 / 没设 / 负 ⇒ 不写，按树序与别的件一起排）
    expect(richJsx).toContain('z={paintZ(editingEl.z)}')
    // 阴性对照：不许写成「恒给一个数」（`z={editingEl.z}` 会把 0 也写成 `z-index:0`，
    // 那就是另一套规矩了 —— 元素那一份写的可是空字符串）
    expect(richJsx).not.toContain('z={editingEl.z}')
    // 阴性对照：**旧那一版**（`|| undefined`）会把 -1 原样写进编辑框 ⇒ 编辑一个「置底」过的件时
    // 框自己先消失 —— 那正是这一轮报上来的病，不许回来
    expect(richJsx).not.toContain('editingEl.z || undefined')
  })

  it('🔴 编辑层住在 `.ice-body` **里面**、插在编辑那一件自己的座次上', () => {
    // 不再是一整串 innerHTML：那样只可能把编辑层放在 `.ice-body` **外面**（＝ 浮在整层之上）
    expect(editor).not.toContain('const bodyHtmlByPage')
    expect(editor).not.toContain('__html: bodyHtmlByPage[p]')
    expect(editor).toContain('const bodyPartsByPage')
    // 一片一件 + 从中间切开
    expect(editor).toContain('const fragHead = bp.head + bp.parts.slice(0, split)')
    expect(bodyJsx).toContain('dangerouslySetInnerHTML={{ __html: fragHead }}')
    expect(bodyJsx).toContain('{richField ?')
    expect(bodyJsx).toContain('__html: fragTail')
    // 插在**最外层容器**那一件之后（格里的件按容器算 —— 与选中框画在哪一页同一个口径）
    expect(rootLine).toContain('chainOf(editingEl.id)?.[0]?.el ?? editingEl')
    expect(slotBody).toContain('editRoot.page !== p')
    expect(slotBody).toContain('const i = parts.findIndex((x) => x.id === editRoot.id)')
    expect(slotBody).toContain('return i < 0 ? parts.length : i + 1')
    // 阴性对照：这一页上没有它 / 找不到时**排在最后**（宁可浮在上面，也别让它钻进整页最底下 ——
    // 那样看着就是「双击之后字没了」）
    expect(slotBody).toContain('if (!editRoot || editRoot.page !== p) return parts.length')
    // 而「按层级排」那一条还在（编辑层插的座次就是它算出来的那一份）
    expect(editor).toContain('byZ(model.elements.filter((e) => e.page === p))')
  })

  it('🔴 编辑期间**这一件自己的选中框让位**（它 1000000，压在同层的编辑框上面）', () => {
    const ghost = rule(css, '.ice-sel-editing {')
    expect(ghost).toContain('pointer-events: none')
    expect(ghost).toContain('outline: none')
    // 八颗把手还要能按：`pointer-events` 可以被子元素重新打开
    expect(rule(css, '.ice-sel-editing .ice-handle {')).toContain('pointer-events: auto')
    // 类名只在编辑那一件身上加
    expect(editor).toContain("`ice-sel${id === editing ? ' ice-sel-editing' : ''}`")
    // 阴性对照：别的覆盖层那几档 z 一个都没动（这条只把编辑框从梯子上挪下来，没动别人）
    expect(rule(css, '.ice-sel {')).toContain('z-index: 1000000')
    // ⚠️ 第八十八轮起这一档挂**参考线那一层**（`.ice-guides`）上，不再是每一根线自己写的
    //    （线整体搬出了纸，见 index.css 那一段）—— 数目字一个没动，只是换了落点。
    expect(rule(css, '.ice-guides {')).toContain('z-index: 1000010')
    expect(rule(css, '.ice-grid {')).toContain('z-index: 999998')
  })

  it('🔴 公式小窗（浮层）照旧浮在最上面 —— 它不在「跟元素同层」那一条里', () => {
    // 框的层降下去之后，小窗要是还写着 `z-index: 2`，任何一件 `z ≥ 2` 的件都会压住它，
    // 「取消 / 插入」两颗键就按不中了（用户口径那一条只管框本身，不管这个工具小窗）
    const pop = rule(field, '.ice-rf-pop {')
    expect(pop).toContain('z-index: 1000020')
    expect(pop).not.toContain('z-index: 2;')
  })
})
