/** 接住报表产物里那颗「全屏」按钮推上来的请求。
 *
 *  产物跑在沙箱 iframe 里（`sandbox="allow-scripts"`），宿主**刻意不给**它 `allow="fullscreen"`
 *  ——若让 iframe 自己全屏，`document.fullscreenElement` 会变成那个 iframe，antd 弹层会挂进
 *  iframe 里看不见（`overlayContainer()` 对此有兜底，理由见 `lib/fullscreen.ts`）。
 *  于是产物里 `document.fullscreenEnabled` 是 false，它把请求交给宿主，由宿主代它全屏。
 *
 *  **全屏的是 iframe 自己，不是外层的预览区**：这一栏里有两个全屏入口，各自管各自的目标——
 *  工具条那颗全屏整个预览区（连工具条一起），产物里那颗只把**产物**铺满屏幕。两个都去全屏预览区
 *  的话，里外两颗按钮就成了同一件事，用户按哪颗都一样（2026-09-20 的分工）。
 *
 *  产物是 opaque origin，只能按类型认；但 `e.source` 要认——否则页面上任意一个 iframe 都能
 *  指挥宿主全屏。全屏态再推回去，产物里那颗按钮的文案才切得到「退出全屏」；也按 iframe 判，
 *  这样两个全屏彼此独立（预览区全屏时产物那颗不跟着变成「退出全屏」）。 */
import { useEffect } from 'react'
import { FULLSCREEN_EVENT, fullscreenTarget, toggleFullscreen } from '../lib/fullscreen'

export function useArtifactFullscreen(iframeRef: React.RefObject<HTMLIFrameElement | null>) {
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const type = (e.data as { type?: string } | null)?.type
      if (type !== 'sp:report-fullscreen' && type !== 'sp:report-fullscreen-esc') return
      const frame = iframeRef.current
      if (!frame || e.source !== frame.contentWindow) return
      // Esc 只在「全屏的正是它」时收；没全屏时那一下属于产物自己（关浮层/抽屉）。
      if (type === 'sp:report-fullscreen-esc' && fullscreenTarget() !== frame) return
      toggleFullscreen(frame)
    }
    const onFsChange = () => {
      iframeRef.current?.contentWindow?.postMessage(
        { type: 'sp:report-fullscreen-state', on: fullscreenTarget() === iframeRef.current },
        '*',
      )
    }
    window.addEventListener('message', onMsg)
    // 浏览器原生全屏与桌面端铺满视口（`FULLSCREEN_EVENT`）都要把状态推回产物，
    // 产物里那颗按钮的文案才切得到「退出全屏」。
    document.addEventListener('fullscreenchange', onFsChange)
    document.addEventListener(FULLSCREEN_EVENT, onFsChange)
    return () => {
      window.removeEventListener('message', onMsg)
      document.removeEventListener('fullscreenchange', onFsChange)
      document.removeEventListener(FULLSCREEN_EVENT, onFsChange)
    }
  }, [iframeRef])
}
