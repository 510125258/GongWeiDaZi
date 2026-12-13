/** 「版式」那张卡：**纵排与自由两档都定死了**，卡身只剩「段间距」一行。
 *
 *  用户口径 2026-10-11（一句话三件）：
 *
 *  > 版式中删除排布，直接自由；删除自动纵排开关，直接纵排；拖动组件移动位置要实时反馈
 *
 *  追问钉死：**「对齐」那一行跟着「排布」一起删**（自由档里 `PackFrame.free` 压过 `align`，
 *  摆着也是点了不动）；盘上的老卷子（含新建的空卷子）**打开时统一改成 纵排 + 自由**。
 *
 *  没有组件测试基建（本仓只测 lib），所以同 `ick-form-kit.spec.ts` 那条的写法：读源码守几件
 *  **屏幕上看得出来、坏掉时却不报任何错**的形状：
 *  · 那颗开关（或「排布」「对齐」两行）又长回来 ⇒ 用户又得先想「我该点哪个」，而他要的是没有这一档；
 *  · 卡身那道 `{m.setup.flow ? ( … ) : null}` 闸没跟着撤 ⇒ **段间距被藏起来**（开关都没了，
 *    谁也打不开这道闸），屏幕上只是「这张卡是空的」；
 *  · `setCols` 里那对 「多栏 ⇒ 竖排 / 单栏 ⇒ 自由」**又长回来** ⇒ 分栏页重新成为盘上唯一一个
 *    「纵排」的页面（比单栏多一档横向投影，件被拽回栏左缘）—— 用户报的
 *    「分栏后移动位置和缩放都不正常」就是这么来的。
 *
 *  ⚠️ 同那个文件的两条纪律：端点**一律取语法结构**（落空会切片成空串 ⇒ 下面一起假绿）、
 *  说话前**先把注释剔掉**（这一段的散文正好在讲撤掉了什么）。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
/** 剥掉块注释与行注释：只用来判「代码里还有没有这个名字」，剔完还要够长（否则是假绿）。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

const raw = read('../components/ICanvasEditSections.tsx')
const ick = strip(raw)

/** 「版式」那张卡：从它自己的标题键切到**下一张卡**（「分栏」）的标题键。 */
const atFlow = ick.indexOf("t('icanvas.flow.block'")
const atCols = ick.indexOf("t('icanvas.cols.block'")
const card = ick.slice(atFlow, atCols)

describe('「版式」卡：纵排与自由都定死，卡身只剩「段间距」一行', () => {
  it('切片的两个端点都取到了（落空了下面全是假绿）', () => {
    expect(atFlow).toBeGreaterThan(0)
    expect(atCols).toBeGreaterThan(atFlow)
    expect(card.length).toBeGreaterThan(300)
    expect(ick.length).toBeGreaterThan(raw.length / 2)
  })

  it('🔴 标题栏那颗「自动纵排」开关**真没了**（连 `extra` 那一格一起）', () => {
    expect(card).not.toContain('HeadSwitch')
    expect(card).not.toContain('extra=')
    expect(card).not.toContain('icanvas.flow.on')
    // 整份文件都不许再有它的消费者：那个键从此是**死键**（与 `icanvas.flow.again` 一样留着）
    expect(ick).not.toContain('icanvas.flow.on')
    expect(ick).not.toContain('icanvas.flow.again')
  })

  it('🔴 卡身那道「纵排开关关着 ⇒ 一个字都不画」的闸也一起撤了', () => {
    // 从前是 `{m.setup.flow ? ( … ) : null}`。开关都没了，这道闸**没有人能打开** ——
    // 留着它的症状是「版式卡里空空的，段间距不见了」，而屏幕上什么也不说。
    expect(card).not.toContain('m.setup.flow')
    expect(card).toContain("t('icanvas.flow.gap'")
  })

  it('🔴 「排布」与「对齐」两行真没了（用户口径「版式中删除排布，直接自由」）', () => {
    expect(card).not.toContain("t('icanvas.props.table.layout'")
    expect(card).not.toContain('icanvas.props.table.free')
    expect(card).not.toContain("value: 'column'")
    expect(card).not.toContain("t('icanvas.props.align'")
    expect(card).not.toContain('alignAfterPick')
    // 自由档里那一圈 `pg.layout === 'stack' ? null : (…)` 的判据也不该再出现在这张卡里
    expect(card).not.toContain("pg.layout === 'stack'")
    // 这一族**整份文件**都删干净了：`alignAfterPick` 与那三格 `data-align` 一处不剩
    expect(ick).not.toContain('alignAfterPick')
    expect(ick).not.toContain('data-align')
    // ⚠️ 但「对齐」那几格的**文案**还归别处用（元素属性卡 / 格内容卡）—— 别顺手带走
    expect(ick).toContain('icanvas.props.alignLeft')
  })

  it('同一张卡里留下的那一行没被顺手带走（段间距）', () => {
    expect(card).toContain("t('icanvas.flow.gap'")
    expect(card).toContain('DEFAULT_FLOW_GAP')
    expect(card).toContain('set({ gap: v ?? DEFAULT_FLOW_GAP })')
  })
})

/** `setCols`：**改栏数就只改栏数** —— 那一对「多栏 ⇒ 竖排 / 单栏 ⇒ 自由」今天**没有目的地**了。
 *
 *  🔴 它正是用户报的那个 bug 的根：**多栏 ⇒ 清掉 `layout`** 那半句让分栏页成了盘上**唯一**一个
 *  「纵排」的页面 ⇒ 比单栏多出一档横向投影（把件拽回栏左缘）—— 真机症状
 *  「分栏后移动位置和缩放都不正常」。今天两层算的是同一套，唯一差别只是「哪一格」。
 *  ⚠️ 所以这一组**反过来**守：这个函数里一个 `layout`、一个 `flow` 都不许出现。
 *  ⚠️ 端点取**代码结构**（`const setCols = (patch` → 下一段 `const addOne = () =>`）：
 *  注释已被 `strip` 剔掉，拿注释当锚会切出空串（下面一起假绿）。 */
describe('改栏数：只改栏数（不再顺手定 纵排 / 自由）', () => {
  const at = ick.indexOf('const setCols = (patch')
  const fn = ick.slice(at, ick.indexOf('const addOne = () =>', at))

  it('切片取到了（落空了下面全是假绿）', () => {
    expect(at).toBeGreaterThan(0)
    expect(fn.length).toBeGreaterThan(80)
  })

  it('🔴 一个 `layout` / `flow` 都不许写 —— 页面本来就没有第二档', () => {
    expect(fn).not.toContain('layout')
    expect(fn).not.toContain('flow')
    // 写的就是这一页的设置、原样透传（`patch` 只有 `cols` —— 卡里那颗「栏数」给的）
    expect(fn).toContain('setPageSetup(m, edit.page, patch as never)')
  })

  it('改栏数这一下仍然是**一次重排**（`split` + `hug`，与撤销栈里的一步同一件事）', () => {
    expect(fn).toContain('{ split: true, hug: true }')
  })
})

/** 「版式」卡里那颗**「不连续（另起一页）」**开关（第二期 —— 页面断流）。
 *
 *  用户口径 2026-10-12：「选中页面要支持设置是否连续，默认连续，相当于是否断流」
 *  ＋「断流页顺延（真·分页符）：前面装不下就自动加页、断流页跟着往后挪」。
 *
 *  守的是三件**坏掉时不报错**的形状：
 *  · 开关在**「版式」卡**里（它是「这一页怎么排」，与段间距同一类 —— 不在「纸张」那张卡里）；
 *  · **两档置灰的理由**都写着（`.none` ＝ 这一页没有参与排版的件、`.head` ＝ 锚点就是整条流的第一件）
 *    —— 那两个状态正是**排版器忽略标记**的状态（锚点没处挂 / 认了会凭空多一张空白首页），
 *    少了理由，用户看到的就是一颗「点了没反应」的开关；
 *  · 提交形状与改栏数那条一样（`{ split: true, hug: true }`）：加出来的页跟着内容走，
 *    而且与撤销栈里的一步是同一件事。
 *  ⚠️ 「标记挂在件上」（`breakBefore`）这件事由 `i-canvas-flow.spec.ts` 那一组钉子管，
 *  这里只管**面板这一侧**的形状。 */
describe('「版式」卡里的「不连续」开关（第二期 · 页面断流）', () => {
  it('开关在「版式」卡里，且两档置灰的理由都接着', () => {
    expect(card).toContain("t('icanvas.flow.break'")
    expect(card).toContain('checked={brk.on}')
    expect(card).toContain('disabled={brkDisabled}')
    expect(card).toContain('hint={brkHint}')
    // 两个置灰理由的文案（它们在卡**外面**那段计算里，所以查整份）
    expect(ick).toContain("t('icanvas.flow.break.none'")
    expect(ick).toContain("t('icanvas.flow.break.head'")
    expect(ick).toContain("t('icanvas.flow.break.tip'")
  })

  it('🔴 提交形状与改栏数那条一致（`split` + `hug`）—— 一次显式重排，撤销栈里一步', () => {
    const at = ick.indexOf('const setBreak = (v: boolean)')
    const fn = ick.slice(at, ick.indexOf('const setCols = (patch', at))
    expect(at).toBeGreaterThan(0)
    expect(fn.length).toBeGreaterThan(80)
    expect(fn).toContain('setPageBreak(m, edit.page, v)')
    expect(fn).toContain('{ split: true, hug: true }')
  })
})
