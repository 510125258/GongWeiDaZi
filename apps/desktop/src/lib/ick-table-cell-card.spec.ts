/** 「格内容」那张卡：「自由」档下**三件控件一起灰**、而且**把理由说出来**。
 *
 *  用户口径 2026-10-11 第八十二轮（一句话三件）：
 *
 *  > 表格组件，格内容中：设置成自由后应该要**禁用对齐方式，不受对齐方式约束**；
 *  > 图片放到单元格中后，无论哪种模式都应该要支持随意缩放；
 *  > 如果先选中了单元格，里面的内容就不能直接选中，必须取消选中单元格才能再次选中，这个体验不好
 *
 *  追问钉死：**置灰 ＋ 彻底不生效**（不是「灰着而底下还认」）、**栏数/每行件数一起灰**。
 *
 *  没有组件测试基建（本仓只测 lib），所以同 `ick-paper-flow-card.spec.ts` 那条的写法：读源码守几件
 *  **屏幕上看得出来、坏掉时却不报任何错**的形状：
 *  · `freeMode` 这颗闸被顺手删掉 ⇒ 三件控件在自由档下**又能点**，点下去改了模型却什么都不动
 *    （排版那一支整片跳过 `align`/`cols`）—— 用户看到的是「点了没反应的按钮」；
 *  · 灰了却**不说理由** ⇒ 用户只知道「这里点不动」，不知道是「自由」把它关掉的
 *    （仓库老规矩：灰着而不说理由，只是把它换了个样子）；
 *  · 文案键只在 tsx 里写着、**没进语言包** ⇒ 中文用户看到的还是 `defaultValue` 那句，
 *    而英文用户看到的是**中文**（`t()` 落不到键就吐 `defaultValue`，两边都不报错）。
 *
 *  ⚠️ 同那个文件的两条纪律：端点**一律取语法结构**（落空会切片成空串 ⇒ 下面一起假绿）、
 *  说话前**先把注释剔掉**（这一段的散文正好在讲这几件控件）。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
/** 剥掉块注释与行注释：只用来判「代码里还有没有这个名字」，剔完还要够长（否则是假绿）。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

const raw = read('../components/ICanvasTablePanel.tsx')
const ick = strip(raw)

/** 「格内容」那张卡：从它自己的标题键切到**下一张卡**（「内边距」还在同一张卡里，
 *  所以切到「边框」那张卡的标题键）—— ⚠️ 端点带**逗号**：防 `props.table.cell` 与
 *  `props.table.cellXxx` 撞前缀（切错地方的话下面全是假绿）。 */
const atCell = ick.indexOf("t('icanvas.props.table.cell',")
const atBorder = ick.indexOf("t('icanvas.props.table.border',")
const card = ick.slice(atCell, atBorder)

describe('「格内容」卡：「自由」档下三件控件一起灰、且说了理由', () => {
  it('切片的两个端点都取到了（落空了下面全是假绿）', () => {
    expect(atCell).toBeGreaterThan(0)
    expect(atBorder).toBeGreaterThan(atCell)
    expect(card.length).toBeGreaterThan(1500)
  })

  it('`freeMode` = **选区生效的排布是「自由」**（与 `boxEnvOf` / `cellFreeOf` 同一句话）', () => {
    // ⚠️ 这两颗闸**声明在组件函数体里**（卡片切片之外，`card` 里只有 JSX）—— 所以查整份源码，
    //    再单独钉一句「它排在卡片前面」（不然是查了个同名但用不上的东西）。
    // 🔴 读的是 `layoutMode`，而它必须带**整表那一档兜底**（`el.layout`）：整表写着「自由」
    //    而各格没写的卷子上，少了这一档 ⇒ 面板显示「竖排」、三件控件**亮着却什么都不动**
    //    （排版那一支整片跳过对齐/栏数）—— 正是这一轮要治的那类「点了没反应」。
    expect(ick).toContain("const layoutMode = shared('layout') ?? el.layout ?? 'column'")
    expect(ick).toContain("const freeMode = layoutMode === 'stack'")
    // ⚠️ 与 `rowMode` 那一条**同一份读法**（两处各写一套的话，一枚控件按这一份灰、另一枚按那一份
    //    亮，屏幕上表现为「三件里只有两件灰」而两边都不报错）
    expect(ick).toContain("const rowMode = layoutMode === 'row'")
    expect(ick.indexOf('const freeMode')).toBeLessThan(atCell)
  })

  it('🔴 三件控件**各自**带上这颗闸（漏一件就是「点了没反应」）', () => {
    // ① 栏数 / 每行件数；② 水平对齐；③ 垂直对齐。⚠️ 逐条计 `disabled={` 的出现，
    // 不数总数：总数变了（多一个控件）不该让这一条红。
    const inputs = card.match(/disabled=\{[^}]*\}/g) ?? []
    expect(inputs).toContain('disabled={freeMode}') // 栏数那颗（它本来没有 `ro`）
    expect(inputs).toContain('disabled={ro || freeMode}') // 两颗对齐
    expect((card.match(/disabled=\{ro \|\| freeMode\}/g) ?? []).length).toBe(2)
  })

  it('🔴 **灰了要把理由说出来**（一句可见的小字，不是只在 ⓘ 里）', () => {
    // 「灰着而不说理由只是把它换了个样子」——那一行必须**渲染在卡身里**（`{freeMode ? (` 那一支），
    // 而且文案走 `t()`（能跟着语言走）。
    expect(card).toMatch(/\{freeMode \? \(/)
    expect(card).toContain("t('icanvas.props.table.freeHint'")
  })

  it('🔴 文案键**进了语言包**（只在 tsx 里写着 = 英文用户看到中文，且不报错）', () => {
    const zh = read('../i18n/zh-CN.json')
    expect(zh).toContain('"freeHint"')
    // 客户端语言包与 APIs seed 两份都要有（运行时文案是**从 API 拉的**，seed 缺了就只有本地那份生效）
    const apiZh = read('../../../api/src/i18n/seed/locales/zh-CN.json')
    const apiEn = read('../../../api/src/i18n/seed/locales/en-US.json')
    expect(apiZh).toContain('"freeHint"')
    expect(apiEn).toContain('"freeHint"')
    // ⚠️ 三处都得是**非空的一句**（`""` 也算「有键」，但屏幕上是一片空白）
    for (const s of [zh, apiZh, apiEn]) expect(s).toMatch(/"freeHint":\s*"[^"]{6,}"/)
  })
})
