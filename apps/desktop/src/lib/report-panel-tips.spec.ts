/** 右栏那一层的悬停 tips（`ReportPanelKit` 的 `HoverTips`）。
 *
 *  没有组件测试基建（本仓只测 lib，见 CONTAINER-PLAN §8），所以同 `tile-palette.spec.ts` 那条的
 *  写法：读源码守几件**屏幕上看得出来、坏掉时却不报任何错**的形状。
 *
 *  这一层换的是**载体**（用户 2026-09-26：「把右侧配置面板中的 title 提示全部换成 tips」）：右栏里
 *  那些控件的悬停提示本来是 antd 自动挂的**浏览器原生** `title`（下拉的选中项、分段标签），换成
 *  antd 的 tips。**坏掉的样子全是静默的**：
 *
 *  ① 摘早了/摘晚了——原生那枚是**每次渲染都写**的，只在鼠标进来那一下摘，指针停在别处的那一秒
 *     灰框照样会冒出来（要 `MutationObserver`）。
 *  ② 摘了不还——话只进 `data-tip` 不进 state，悬停时得**从 `data-tip` 读回来**；读空了就是
 *     「悬停什么都不出」，屏幕上看不出来、控制台也不报。
 *  ③ 多包一层壳——右栏那些宽度与行高是量出来的（`ReportPanelKit` 文件头那份溢出纪律），多一层
 *     盒子就多一处要重新量的地方，而症状只是「那一列窄了几像素」。
 *  ④ 靶子跟着右栏滚——tips 挂在右栏那层 `overflow: hidden` 的滚动层里，锚点不 `fixed` 就会被裁。
 *  ⑤ **弹层整族漏在外面**（2026-10-09 补）——右栏那一族弹层（下拉、`Modal`）挂在 `body` 上（躲右栏
 *     那一串 `overflow: hidden`），于是它们既不在这层的 DOM 里、也走不了它的合成事件。漏掉的样子
 *     同样是静默的：栏里的灰框没了，**弹层里那几个还在**（一开「产物设置」悬停「分页 / 瀑布」就看见）。
 *     判据是两件事：容器**带标记**（`data-tips-scope`），以及这一层**按标记把它们认下来**。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const kit = readFileSync(new URL('../components/ReportPanelKit.tsx', import.meta.url), 'utf8')
const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
const page = readFileSync(new URL('../pages/ProjectPage.tsx', import.meta.url), 'utf8')
const overlay = readFileSync(new URL('./overlay-container.ts', import.meta.url), 'utf8')

/** 端点**一律取语法结构**（`export function …(`、`<aside`），不取注释里的词——注释是散文、随时会改，
 *  `indexOf` 一落空就回 −1、切片成空串，下面每条 `not.toContain` 会一起变绿（本仓踩过两次的老坑）。 */
const atTips = kit.indexOf('export function HoverTips(')
const atAddBtn = kit.indexOf('export function AddButton(')

/** 这一层那个函数体（`HoverTips` 从它自己到下一个具名导出）。 */
const layer = kit.slice(atTips, atAddBtn)

describe('右栏悬停 tips：原生 title 一个都不留', () => {
  it('两个切片都切得出来（端点没落空——落空了下面全是假绿）', () => {
    expect(atTips).toBeGreaterThan(0)
    expect(atAddBtn).toBeGreaterThan(atTips)
  })

  it('摘下来、把话搬进 `data-tip`，并且**盯着后续渲染**（原生那枚是每次渲染都写的）', () => {
    expect(layer).toContain("el.removeAttribute('title')")
    expect(layer).toContain("el.setAttribute('data-tip', text)")
    expect(layer).toContain('new MutationObserver(')
    expect(layer).toContain("attributeFilter: ['title']")
    // 空话不留：`title=""` 不该变成一只空 tips
    expect(layer).toMatch(/if \(text\) el\.setAttribute/)
  })

  it('悬停时**从 `data-tip` 读回来**，出的是一只真打开的 antd tips', () => {
    expect(layer).toContain(".closest?.('[data-tip]')")
    expect(layer).toContain("el.getAttribute('data-tip')")
    // `open` 是判据的一部分：少了它 tips 永远不弹（而屏幕上只是「悬停没反应」）
    expect(layer).toContain('open title={tip.text}')
    // 换一件控件要换一具 `key`——antd 只在打开那一刻对位，靶子自己挪位置它不跟
    expect(layer).toContain('key={tip.key}')
  })

  it('锚点是 `fixed` 的（右栏那层 `overflow: hidden` 裁不着它），且不接鼠标', () => {
    expect(layer).toContain("position: 'fixed'")
    expect(layer).toContain("pointerEvents: 'none'")
  })

  it('这一层**只有一个盒子**，而且它就是外面那只（不再多包一层壳）', () => {
    expect(layer.match(/<div/g)).toHaveLength(1)
    expect(layer).toContain('style={style}')
  })
})

describe('右栏悬停 tips：范围是**整条右栏**', () => {
  it('设计器自己不再包那一层（它挪到宿主那一列上了）', () => {
    // ⚠️ 2026-10-09：从前这层包在**设计器「数据」那一档**里，于是右栏另外两块
    //    （iCook 的配置面板、AI 面板）上仍是浏览器原生灰框。现在宿主把**整列**包了一层，
    //    设计器里这一处撤掉（留着就是两层，悬停会一次弹两只 tips）。
    expect(designer.match(/<HoverTips/g), '设计器里又长出一层').toBeNull()
    // 注：注释里提一句 `HoverTips` 是允许的（说清「这一层现在在宿主那边」）；禁的是**再挂一层**。
  })

  it('宿主包的是**整列**，而且不生成盒子（`display: contents`）', () => {
    expect(page.match(/<HoverTips/g)).toHaveLength(1)
    expect(page).toContain("<HoverTips style={{ display: 'contents' }}>")
    expect(page).toContain('</HoverTips>')
  })

  it('**只在没显示全时才出**（用户口径 2026-10-09：「tooltip 都要改成被裁时才弹了」）', () => {
    expect(layer).toContain('const shouldTip = (el: HTMLElement) => {')
    // 一个字都没有（纯图标按钮）⇒ 出：那枚 title 是它唯一的说明
    expect(layer).toContain("if (!(el.textContent ?? '').trim()) return true")
    // 有文字但完整显示着 ⇒ 不出
    expect(layer).toContain('return el.scrollWidth > el.clientWidth + 1')
    // 悬停那条路必须**先问这一句**再决定弹不弹
    expect(layer, '悬停那条路没问 shouldTip，等于又变成「挂着就弹」').toContain('if (!shouldTip(el))')
  })
})

describe('右栏悬停 tips：弹层那一族也一并管起来（2026-10-09）', () => {
  it('右栏那一族弹层有自己的容器，容器身上带着那枚标记', () => {
    expect(overlay).toContain('export function panelOverlayContainer(')
    expect(overlay).toContain('panelHost.setAttribute(TIPS_SCOPE_ATTR, TIPS_SCOPE_PANEL)')
    // 0×0 且贴文档原点：它只当弹层的**定位祖先**，自己不出可见的东西，也不把弹层挪位
    expect(overlay).toContain('position:absolute;top:0;left:0;width:0;height:0')
    // 写了 z-index 就成 stacking context，Modal 那层 1000 会被关在里头
    expect(overlay, '宿主上写了 z-index，Modal 会被压住').not.toMatch(/panelHost\.style\.zIndex/)
  })

  it('这一层按标记认下宿主，并把悬停也听在它们身上', () => {
    expect(layer).toContain('TIPS_SCOPE_ATTR')
    expect(layer).toContain('const adoptAll = () =>')
    // 宿主不在 React 树里 ⇒ 悬停只能自己 addEventListener（合成事件够不着）
    expect(layer).toContain("el.addEventListener('mouseover', onMouseOver)")
    // 宿主是**第一次开弹层那一下**才建的 ⇒ 必须盯着 body 的孩子，否则认不到
    expect(layer).toContain('new MutationObserver(adoptAll)')
    expect(layer).toContain('document.body')
  })

  it('右栏那两棵 React 子树都继承了这只容器（弹层挂哪儿由子树说了算）', () => {
    // 右栏那一列（iCook 配置面板 / AI 面板）
    expect(page).toContain('<ConfigProvider getPopupContainer={panelOverlayContainer}>')
    // 报表那一栏的 rail —— 它的 React 树长在中心区那边，宿主那一列的 context 够不着
    expect(designer).toContain('<ConfigProvider getPopupContainer={panelOverlayContainer}>{rail}</ConfigProvider>')
  })

  it('右栏那几只弹窗都挂在它上面（漏一只，那只里的灰框就留下来了）', () => {
    const settings = readFileSync(new URL('../components/ReportSettingsModal.tsx', import.meta.url), 'utf8')
    // 「产物设置」那两张卡里的下拉 / 取色块 + 主题弹窗，一个 `overlayContainer` 都不该剩
    expect(settings).toContain("import { panelOverlayContainer } from '../lib/overlay-container'")
    expect(settings, '还有挂 body 的弹层').not.toContain('getPopupContainer={overlayContainer}')
    expect(settings, '还有挂 body 的弹窗').not.toContain('getContainer={overlayContainer}')

    const join = readFileSync(new URL('../components/ReportJoinModal.tsx', import.meta.url), 'utf8')
    expect(join).toContain('getContainer={panelOverlayContainer}')
  })
})
