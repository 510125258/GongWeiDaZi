/** antd 弹层（下拉/气泡/模态/提示）的挂载点。
 *
 *  默认挂 `document.body`，平时没问题；但预览区那枚「全屏」会让全屏元素盖住整个视口，
 *  挂在 body 里的弹层要是落在它下面就被整块盖住。症状是「下拉点不开」——其实开了，DOM 里躺着、
 *  选项也在，只是看不见（`elementFromPoint` 打上去命中的是全屏元素本身）。
 *
 *  全屏时就改挂全屏元素本身：`.preview-area` 自己有 `position: relative`，正是绝对定位弹层要的定位祖先；
 *  它也不带 `overflow: hidden`（有 `overflow: hidden` 的是子节点 `.preview-body`），不会裁掉弹层。
 *  非全屏时逐字等于原来的 `document.body`，行为零变化。桌面端「无边框窗口全屏」走类名铺满，
 *  目标元素是同一份读数（`fullscreenTarget()`）。
 *
 *  **全屏的是产物那个 iframe 时例外**（产物里那颗全屏按钮，见 `useArtifactFullscreen`）：iframe
 *  没有后代可挂，挂进去的弹层等于消失（而且那是**别人的文档**）。退回 `document.body`——那种
 *  全屏态下宿主界面整块被 iframe 盖住，本来也没有弹层要看。 */
import { FULLSCREEN_EVENT, fullscreenTarget } from './fullscreen'

export function overlayContainer(): HTMLElement {
  const fsEl = fullscreenTarget()
  if (!fsEl || fsEl.tagName === 'IFRAME') return document.body
  return fsEl
}

/** 右栏那一族弹层的容器（`getPopupContainer` 与 `getContainer` 都用它）。
 *
 *  **为什么还是挂 body、不挂进右栏**：右栏从它自己数到根节点套着八层 `overflow: hidden` / `auto`
 *  （`Group` 与 `Panel` 那两对、`.workbench`、`.result-page`、`Layout.Content`、`Layout`），最近
 *  那层 `Panel` 还是 `overflow: auto` —— 弹层挂进去，开在栏底的那只下拉会把**整栏**撑出滚动条
 *  （绝对定位的后代照样算进可滚动溢出），开在栏边的还会被裁掉。去处仍是 `overlayContainer()`，
 *  与从前逐字同款。
 *
 *  **那另起一只容器做什么**：`HoverTips`（`ReportPanelKit`）只认自己 DOM 子树里的东西，而弹层挂在
 *  body 上、不在那棵树里。于是这儿起一只**贴文档原点、0×0** 的宿主当弹层的定位祖先，身上写
 *  `data-tips-scope="panel"` —— `HoverTips` 按这枚标记把这一族弹层一并管起来（摘原生 `title`、
 *  按同一套判据出 tips）。
 *
 *  **两处刻意的写法**：
 *   · `position: absolute` + 贴 (0,0)：弹层算出来的绝对坐标因此与挂 body 时是**同一组数**（走查
 *     实测两组读数完全一致：左对齐差 0、上边距 4）；`0×0` 则保证它自己不出任何可见的东西、
 *     也不占右栏的版面。
 *   · **不写 `z-index`**：写了就成 stacking context，Modal 那层 `z-index: 1000` 会被关在里头。
 *     实测宿主里 `.ant-modal-wrap` 仍旧 `fixed`、铺满视口、`z-index: 1000`，命中测试打到的是它。
 *
 *  全屏时它跟着 `overlayContainer()` 换爹 —— 那条路本来就在管「全屏元素该挂哪」。 */
export const TIPS_SCOPE_ATTR = 'data-tips-scope'
export const TIPS_SCOPE_PANEL = 'panel'

let panelHost: HTMLDivElement | null = null

export function panelOverlayContainer(): HTMLElement {
  if (!panelHost) {
    panelHost = document.createElement('div')
    panelHost.setAttribute(TIPS_SCOPE_ATTR, TIPS_SCOPE_PANEL)
    panelHost.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0'
  }
  const parent = overlayContainer()
  if (panelHost.parentElement !== parent) parent.appendChild(panelHost)
  return panelHost
}

/* 把弹层挂进全屏元素之后，弹层就落进了工作台那一串裁剪盒里，antd 的定位算出来就成了歪的：
 * 全屏后工具条 tip 方向不对，根子在这。
 *
 * @rc-component/trigger 的 collectScroller 沿 parentElement 一路收走所有 overflow:hidden/scroll/auto
 * 的祖先，getVisibleArea 再把它们的矩形与视口求交——于是弹层的「可见区域」成了工作台那块布局盒
 * （实测 top 128 / right 1391.8），而不是整块屏幕。工具条最右边那颗按钮在 x1738，整个落在 right 边界外，
 * 上下两个候选位置横向溢出量都是负的；而 getIntersectionVisibleArea 是把横竖两个溢出量直接相乘再
 * max(0,…)，负数相乘得正，未翻转那边的假面积反而更大，翻转判定就被否掉了。剩下的 shift 把弹层拽到
 * 那块盒子的顶边 128，再吃一次「目标太远」回弹，落到 36 —— 正好压在按钮上。
 *
 * 可全屏元素在 top layer：这些祖先的裁剪本来就盖不到它，它们的矩形与屏幕无关。所以进全屏时把 body 到
 * 全屏元素之间那些裁剪祖先的 overflow 临时放成 visible（连同滚动位置一起存下来），退出时原样还原。
 * 别删这段——删了 tip 又会歪回工作台里。 */
const CLIP = ['hidden', 'scroll', 'clip', 'auto']
type ClipSave = { el: HTMLElement; overflow: string; left: number; top: number }
let saved: ClipSave[] = []

function releaseClipAncestors() {
  restoreClipAncestors()
  const fsEl = fullscreenTarget()
  if (!fsEl) return
  for (let el = fsEl.parentElement; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    const cs = getComputedStyle(el)
    if (![cs.overflow, cs.overflowX, cs.overflowY].some((o) => CLIP.includes(o))) continue
    saved.push({ el, overflow: el.style.overflow, left: el.scrollLeft, top: el.scrollTop })
    el.style.overflow = 'visible'
  }
}

function restoreClipAncestors() {
  for (const { el, overflow, left, top } of saved) {
    el.style.overflow = overflow
    el.scrollLeft = left
    el.scrollTop = top
  }
  saved = []
}

if (typeof document !== 'undefined') {
  document.addEventListener('fullscreenchange', releaseClipAncestors)
  document.addEventListener(FULLSCREEN_EVENT, releaseClipAncestors)
}
