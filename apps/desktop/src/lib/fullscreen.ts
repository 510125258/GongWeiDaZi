/** 应用内「把某个容器切到全屏」的唯一一份实现。
 *
 *  **三个调用方、三个各自独立的目标**：预览工具条那颗按钮全屏**预览区**（连工具条一起）；
 *  产物里那颗全屏按钮全屏**产物自己那个 iframe**（见 `useArtifactFullscreen`），两个入口互不
 *  影响——点哪颗哪颗全屏，已经在别的目标上就**换过去**，而不是把别人的全屏关掉。
 *  产物自己是沙箱 iframe，走不了原生全屏，**也不该走**——`document.fullscreenElement` 会变成
 *  那个 iframe 元素，antd 弹层会挂进 iframe 里看不见（`overlayContainer()` 对此有兜底）。
 *  所以承载产物的 iframe 一律不给 `allow="fullscreen"`。
 *
 *  🔴 **桌面端走「无边框窗口全屏」**（用户口径 2026-10-17）：wry 的 DOM 全屏转换在
 *  「最大化 + 全屏」叠加时，tao 会把客户区按工作区裁一刀（窗口 1080、WebView 1032，底部一条
 *  任务栏黑带）；旧办法是先退出最大化再全屏，用户看到的就是「窗口先缩小再全屏」。
 *
 *  现在桌面端**完全不碰 DOM 全屏**：Rust 把窗口改成无边框 + 铺满整个显示器 + 置顶
 *  （`fullscreen.rs`），页面里用 `FULLSCREEN_CLASS` 把目标铺满视口。两步各管一层，互不打架：
 *   · 早先试过「先改窗口、再 requestFullscreen」，wry 看见全屏元素又会按它自己记的那份窗口
 *     几何还原窗口——谁后跑谁说了算，实测退出后窗口常常停在 1920×1080，回不到用户原来那扇；
 *   · 只用 DOM 全屏、不碰窗口时，从最大化窗口进去又只铺满工作区（任务栏还露着）。
 *  走类名这条路两件事就都干净了，Esc 也由这里自己收（见 `onKey`）。浏览器 dev 没有 Tauri，
 *  仍退化成普通 DOM 全屏。
 *
 *  `fullscreenTarget()` 是给外面三个读取点用的唯一读数（按钮图标、iframe 回推状态、弹层挂载点），
 *  桌面端与浏览器端走同一份判断。
 */
import { invoke } from '@tauri-apps/api/core'

/** 桌面端铺满视口的类名（样式见 index.css，与 `:fullscreen` 那几组规则成对出现）。 */
export const FULLSCREEN_CLASS = 'sp-app-fullscreen'
/** 桌面端全屏态变化事件；浏览器端仍以原生 `fullscreenchange` 为准，两处都监听。 */
export const FULLSCREEN_EVENT = 'sp-fullscreenchange'

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** 桌面端当前铺满视口的目标；浏览器端恒为 null（那边看 `document.fullscreenElement`）。 */
let overlay: HTMLElement | null = null
/** 全屏目标被关掉（预览面板卸载）时把窗口还回去——否则会卡在一扇没有入口退出的全屏窗里。 */
let removalWatch: MutationObserver | null = null

/** 当前全屏的是谁（桌面端与浏览器端共用）。 */
export function fullscreenTarget(): HTMLElement | null {
  return (document.fullscreenElement as HTMLElement | null) ?? overlay
}

function notify() {
  document.dispatchEvent(new CustomEvent(FULLSCREEN_EVENT))
}

function watchRemoval() {
  if (removalWatch) return
  removalWatch = new MutationObserver(() => {
    if (overlay && !overlay.isConnected) exitOverlay()
  })
  removalWatch.observe(document.body, { childList: true, subtree: true })
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !overlay) return
  e.preventDefault()
  e.stopPropagation()
  exitOverlay()
}

function exitOverlay() {
  const el = overlay
  if (!el) return
  overlay = null
  document.removeEventListener('keydown', onKey, true)
  removalWatch?.disconnect()
  removalWatch = null
  // invoke 先发（消息当场投递），再动 DOM——类名一变就是整棵预览的重排。
  void invoke('exit_borderless_fullscreen').catch((e) => console.error('exit borderless', e))
  el.classList.remove(FULLSCREEN_CLASS)
  notify()
}

function enterOverlay(target: HTMLElement) {
  const prev = overlay
  if (prev === target) return
  // **换目标**：窗口本来就在无边框全屏里，只把类挪过去；**第一次进**才动窗口。
  if (prev) {
    prev.classList.remove(FULLSCREEN_CLASS)
    target.classList.add(FULLSCREEN_CLASS)
    overlay = target
    notify()
    return
  }
  // 顺序：先把 invoke 投出去，再加类（类一变就是整棵预览的重排）。
  // **不要 await**：这道往返在报表预览里要两三秒才回（iframe 在重算尺寸），而窗口
  // 那一步在命令刚开始的几毫秒里就做完了；等它回来再加类，用户会先看到两三秒
  // 「窗口已经铺满、应用界面还是原样」。
  overlay = target
  document.addEventListener('keydown', onKey, true)
  watchRemoval()
  void invoke('enter_borderless_fullscreen').catch((e) => console.error('enter borderless', e))
  target.classList.add(FULLSCREEN_CLASS)
  notify()
}

/** 切全屏。**点的是正在全屏的那个目标 → 退出**；全屏着的是**别的**目标 → 换到这一个。 */
export function toggleFullscreen(target: HTMLElement | null | undefined): void {
  if (!target) return
  if (isTauri()) {
    if (overlay === target) exitOverlay()
    else enterOverlay(target)
    return
  }
  const fsEl = document.fullscreenElement
  if (fsEl && fsEl === target) {
    document.exitFullscreen().catch(() => {})
    return
  }
  target.requestFullscreen?.().catch((e) => console.error('enter fullscreen', e))
}
