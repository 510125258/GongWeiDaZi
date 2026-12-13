/** 打字那一趟**版面跟着走**——iCook 就地编辑框的「所见即所得」。
 *
 *  用户口径 2026-10-10：「编辑的时候外框会跟随变化，但是其它内容没有跟随移动，体验不好，
 *  **要所见即所得**」。
 *
 *  症状：就地改字时模型高被冻住（`{ merge: true, hug: false }`）⇒ 浮在元素上面那层
 *  `.ice-rf` 自己长，元素自己的框还是 40 高、下面那几件纹丝不动 —— 屏幕上看到的与收笔之后
 *  **不是一个版面**。修法是把打字那一趟也交给 `hug: true`（收笔那一趟本来就在撑）。
 *
 *  为什么不写组件测试：`ICanvasEditor` 太大、这个仓只测 lib（同
 *  `canvas-press-refocus.spec.ts` / `report-panel-tips.spec.ts` 那条的写法：**读源码守形状**）。
 *  这里守的是**那个参数**——它坏掉时（比如重构时顺手改回 `hug: false`）屏幕上就是上面那段症状，
 *  而控制台一句话都没有，lib 层那几条 `reflow` 用例**照样全绿**（它们量的是参数本身，
 *  不是调用点传了什么）。所以这一条与 `i-canvas-flow.spec.ts` 里那条「所见即所得」是一对：
 *  那条证明「传 `hug: true` 就该动」，这条证明「打字真的传了」。
 *
 *  ⚠️ **第八十七轮（文字链）在这个调用点上又加了两条**，都只有它一处传：
 *  ① `editing`：编辑中的那一件**不按框高切**（切走了顺序就反，见 `distributeChains`）；
 *  ② `merge` 第一帧给 `false`、之后恒 `true`，**收笔那一下也 `merge`** ⇒ 整场打字一步撤销。
 *
 *  ⚠️ 每段切片都**先单断言端点**：锚点一旦落空（`indexOf` 回 -1 / `slice(-1, …)` 切出空串），
 *  下面的 `toContain` 全变假绿 —— 那是这一族断言最容易自伤的地方。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const editor = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(
  /\r\n/g,
  '\n',
)
const field = readFileSync(new URL('../components/CanvasRichField.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

/** 打字那一趟：就地框的 `onChange` 那一整块。
 *
 *  ⚠️ 第八十七轮起它**不再是单行**（`onChange={(model2) => { … }}`：块里先算 `merge`、
 *  再把 `editing` 交下去）—— 从前按「到行尾为止」切片，改多行之后切出的是**空串**，
 *  下面那几条 `toContain` 全变假绿 ⇒ 端点那一条就是钉这个的。 */
const atType = editor.indexOf('onChange={(model2) => {')
const atTypeEnd = atType < 0 ? -1 : editor.indexOf('                }}', atType)
const typeLine = atType < 0 || atTypeEnd < 0 ? '' : editor.slice(atType, atTypeEnd)

/** 「把编辑框拉回视野」那一趟（`followEdit`）。 */
const atFollowAnchor = editor.indexOf("host?.querySelector('.ice-rf')")
const atFollowHead = atFollowAnchor < 0 ? -1 : editor.lastIndexOf('useEffect(() => {', atFollowAnchor)
const atFollowTail = atFollowAnchor < 0 ? -1 : editor.indexOf('}, [editing, model])', atFollowAnchor)

/** 收笔（`closeText`）里那一整段。
 *
 *  ⚠️ **第一百一十五轮把它的依赖数组改了**（`[model, onEdit, onTextSel]` → `[onEdit, onTextSel]`，
 *  见 `closeText` 里那段病根）—— 老锚点 `'}, [model, onEdit, onTextSel])'` 从此**一个字都找不到**
 *  ⇒ `indexOf` 回 `-1` ⇒ `slice(atClose, -1)` **一路吞到文件尾** ⇒ 下面每一条 `toContain`
 *  到处都能命中（**假绿**）。所以端点换成**现在真实存在的那一行**，并在守卫那条里**显式**
 *  钉住它切得出来。
 *
 *  🔴 **这一轮它又多了一味药：剥掉注释**（同 `ick-manual-size.spec.ts` / `ick-text-writing.spec.ts`
 *  那两条纪律）。`closeText` 开头那段**病根散文**正好把 `richEditor()` 与 `setEditing(null)`
 *  两个词都写着（那条「顺序铁律」本身就是拿这两个词写出来的）⇒ 拿**带注释**的源码比，
 *  「读在关框之前」那一条**恒真**：它在真被写反的那一天照样绿。散文讲什么就剔什么。 */
const atClose = editor.indexOf('const closeText = useCallback(')
const atCloseEnd = atClose < 0 ? -1 : editor.indexOf('}, [onEdit, onTextSel]);', atClose)
/** 只留代码：块注释与行注释都去掉（这一族里散文恰好覆盖了要守的那几个词）。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
const closeBody = atClose < 0 || atCloseEnd < 0 ? '' : strip(editor.slice(atClose, atCloseEnd))

describe('打字那一趟也撑高（「要所见即所得」）', () => {
  it('切片切得出来（端点落空了下面全是假绿）', () => {
    expect(atType).toBeGreaterThan(0)
    expect(atTypeEnd).toBeGreaterThan(atType)
    expect(typeLine).toContain('hug')
    expect(atFollowHead).toBeGreaterThan(0)
    expect(atFollowTail).toBeGreaterThan(atFollowHead)
    expect(atClose).toBeGreaterThan(0)
    // 🔴 端点这一条是**这条切片唯一的保险**（见 `atCloseEnd` 上面那段）：落空时
    // `closeBody` 是空串，下面全部转红 —— 不显式钉住的话就是「吞到文件尾」的假绿。
    expect(atCloseEnd).toBeGreaterThan(atClose)
    expect(closeBody).toContain('split: true')
  })

  it('🔴 就地改字那一趟传的是 `hug: true`（不是从前那个 `hug: false`）', () => {
    expect(typeLine).toContain('hug: true')
    expect(typeLine).not.toContain('hug: false')
  })

  it('🔴 打字那一趟带着 `editing`（编辑中的这一件**不按框高切**，第八十七轮）', () => {
    // 不带它的话：满框里敲下的字**当场**被 `distributeChains` 切给下一件 ⇒ 编辑框跟着回同步
    // 之后光标退回落点、**下一个字敲在上一笔前面**（真机读数：连敲「丙丁戊」⇒ 下一件头部
    // 落成 `戊丁丙`）。带上它 ⇒ 敲的字留在框里（框外那截由 `.blk` 裁），收笔那一下才流下去。
    expect(typeLine).toContain('editing: editingEl.id')
  })

  it('🔴 打字这一场在撤销栈里是**一步**：第一帧不 merge、之后每帧 merge（第八十七轮）', () => {
    // 从前每一帧都 `merge: true`（`pushHistory` 里 merge ＝ 只换 `present`、**从不入栈**）
    // 而收笔那一下不 merge ⇒ 按 Ctrl+Z **第一次**只退回收笔那一下（屏幕上像没反应）、
    // **第二次**才退打字 —— 而且**把链一起退没了**（真机读数：`ca.contNext` 跟着消失）。
    // 改后第一帧 `merge: false` 把「打字前那一版」压进 `past` ⇒ 一次 Ctrl+Z 退掉整场打字、链还在。
    expect(typeLine).toContain('const merge = typePushed.current')
    expect(typeLine).toContain('typePushed.current = true')
    expect(typeLine).toContain('{ merge, hug: true')
  })

  it('🔴 续排（`split`）**不在**打字那一趟 —— 边打字边冒出新框不能忍', () => {
    expect(typeLine).not.toContain('split')
  })

  it('收笔那一趟仍是「撑高 + 续排」（撑高幂等，续排才是新的那一半）', () => {
    expect(closeBody).toContain('hug: true')
    expect(closeBody).toContain('split: true')
    // 🔴 收笔那一下**并进打字那一场**（`merge`，第八十七轮）：它自成一步的话，用户按一次
    //    Ctrl+Z 只退到「字还在框里」那个中间态 —— 屏幕上像没反应（真机读数）。
    expect(closeBody).toContain('merge: typePushed.current')
  })

  it('🔴 撑高会把编辑框甩到下一页 ⇒ 有一趟把**光标**拉回视野（否则在看不见的地方打字）', () => {
    const follow = editor.slice(atFollowHead, atFollowTail)
    expect(follow).toContain('scrollTop +=')
    expect(follow).toContain('scrollTop -=')
    // 关注点是**光标那一行**，不是整个框（框会长得比视口还高，按下沿滚会把光标顶出去）
    expect(follow).toContain('getSelection()')
    // 选区必须落在就地框里才算数（刚进编辑态时 `getSelection()` 还是画布上那处旧选区）——
    // 🔴 判据是**节点在不在框里**，不是「矩形在不在框的矩形里」：打字撑出来的框比视口还高，
    //    光标永远落在框的矩形里，那个判据恒真、等于没判
    expect(follow).toContain('box.contains(range.startContainer)')
    // 🔴 空行里的折叠光标，Chrome 给的是**全零**矩形（`getClientRects()` 也空）——按回车换行
    //    正是打字最常见的动作；把它当「没有光标」就会退回「只保证框露在视野里」，
    //    而光标正在那个两千多像素高框的**下沿**（用户盲打）。所以退一步用那个**空块**的矩形。
    expect(follow).toContain('!blk.textContent')
    expect(follow).not.toContain('cr.height > 0')
    // 依赖里必须有 `model`：模型不变这一趟就不该跑（否则每帧硬滚一次，屏幕上就是抖）
    expect(editor.slice(atFollowTail, atFollowTail + '}, [editing, model])'.length)).toContain('[editing, model]')
  })

  it('🔴 就地框的**高**必须被 `maxH` 夹住（超出纸面那一档整个失效，浏览器会自己把纸滚走）', () => {
    // 症状（真机实测 2026-10-10）：写满一屏之后 `h` 比纸还高 ⇒ 框溢出纸外 ⇒ `.ice-paper`
    // （`overflow:hidden`）被浏览器的「把光标带进视野」**自己滚了 1000 多像素**
    // （`paper.scrollTop` 1046）——屏幕上整页错位、光标还在视野外。
    // ⚠️ 2026-10-12（第八十五轮）用户把框高从「**至少**元素那么高」改成「**就是**元素那么高」，
    //    这一道夹取是跟着搬过来的（`min-height` → `height`；`height` 比 `max-height` 大时
    //    CSS **不会**夹，照样溢出），一个字都没放松。
    expect(field).toContain('height: maxH === undefined ? h : Math.min(h, maxH),')
    // 阴性对照：两条老写法都不该再出现 —— ① 直接钉死在元素高上（没夹）；② 那一版 `min-height`
    expect(field).not.toContain('minHeight: h,')
    expect(field).not.toContain('minHeight: maxH === undefined ? h')
  })
})

/** 🔴 **输入中文 → 失焦 → 整个文本框不见了**（用户口径 2026-10-13 第一百一十五轮）。
 *
 *  病根是「**最后一次提交与失焦落在同一帧**」：组词上屏那一下 `onUpdate` 排队了一次
 *  `setModel`、还没渲染，紧跟着 `blur` 就在同一个任务里落地 —— `closeText` 抓到的还是
 *  **上一帧**那份 `model`（组词之前），而 `edit()` 是直接值 `setModel`（不是函数式更新）
 *  ⇒ 同一批里**后者胜**，刚上屏的中文被原地盖掉；框里本来只有那串中文时盖完就是空 ⇒
 *  `drawsNothing` ⇒ **整个框不画了**（件还在 JSON 里）。英文没事，因为两次按键之间必然
 *  夹着一帧渲染 —— 所以这不是「中文特殊」，是「同帧」才发作。
 *
 *  这几条全部**在旧代码上是红的**（旧代码里 `richEditor` 一次都没出现、基准是闭包里的
 *  `model`），打上补丁才转绿。 */
describe('🔴 收笔以「编辑器里那一份」为准（输入中文失焦后框消失，第一百一十五轮）', () => {
  it('从**活着的那个编辑器**里把字读回来（今天没有任何一行在失焦时读过它）', () => {
    expect(closeBody).toContain('richEditor()')
    expect(closeBody).toContain('richToSource(')
    expect(closeBody).toContain('.getHTML()')
  })

  it('🔴 **在关框之前**读 —— `setEditing(null)` 会让编辑层卸载、单例当场被清空', () => {
    // ⚠️ `closeBody` 已经**剥掉注释**（见它上面那段）：这段切片里那段病根散文正好把
    //    `richEditor()` 与 `setEditing(null)` 两个词都写着 ⇒ 拿带注释的源码比，这一条
    //    **恒真**（真被写反的那一天反而绿）。两个端点都**显式**断言取到了，免得
    //    `indexOf` 落空给 `-1` 时 `-1 < 27` 这种「碰巧成立」蒙混过去。
    const atRead = closeBody.indexOf('const ed = richEditor()')
    const atUnmount = closeBody.indexOf('setEditing(null)')
    expect(atRead).toBeGreaterThan(-1)
    expect(atUnmount).toBeGreaterThan(-1)
    expect(atRead).toBeLessThan(atUnmount)
  })

  it('🔴 基准是 `modelRef.current`（闭包里那份 `model` 是上一帧的，正是被盖掉的那一份）', () => {
    expect(closeBody).toContain('const base = modelRef.current')
    expect(closeBody).not.toContain('onEdit(model,')
  })

  it('🔴 只有**真读回来了、且与模型里那份不同**才覆盖（否则每次收笔平白重写一遍）', () => {
    expect(closeBody).toContain('cur.text !== live')
    expect(closeBody).toContain("cur.kind === 'text'")
  })

  it('认件用 `editingRef` 里那个 id（`closeText` 不再随 `editing` 重建，闭包会冻住）', () => {
    expect(editor).toContain('const editingRef = useRef<string | null>(editing)')
    expect(editor).toContain('editingRef.current = editing')
    expect(closeBody).toContain('editingRef.current')
    expect(closeBody).toContain('findEl(base, id)')
  })

  it('撑高 / 续排 / 一步撤销三件照旧（这一轮一个字都没动它们）', () => {
    expect(closeBody).toContain('hug: true')
    expect(closeBody).toContain('split: true')
    expect(closeBody).toContain('merge: typePushed.current')
    expect(closeBody).toContain('typePushed.current = false')
  })
})
