import type { UnlistenFn } from '@tauri-apps/api/event'

/** 注销一个 Tauri 监听，失败只吞掉。
 *  unlisten 是 async 的，内部还要读 Rust 侧注入的 internals；监听已被移除时那里会抛
 *  「Cannot read properties of undefined (reading 'handlerId')」。注销失败没有任何补救手段，
 *  但它若变成未处理的 Promise 拒绝，会被 main.tsx 的全局 onunhandledrejection 接住、把整页换成红字。 */
function unlistenQuietly(f: UnlistenFn): void {
  try {
    void Promise.resolve(f()).catch(() => {})
  } catch {
    /* 同步抛出同样吞掉：注销失败不影响页面 */
  }
}

/** 把「异步拿到注销函数」包成安全的清理函数。
 *
 *  别写 `let unlisten; listen(...).then(f => unlisten = f); return () => unlisten?.()`：
 *  listen 走 IPC，返回前组件就卸载（StrictMode 双跑、路由切换、resize 引发的重渲染都会）时
 *  那个 f 再没人调用——监听留在 Rust 侧变孤儿，泄漏数随重渲染无限增长。
 *  这里改成：IPC 返回时若已卸载，当场注销；正常卸载则注销且只注销一次。
 *
 *  get() 传 listen / onResized 这些返回 Promise<UnlistenFn> 的调用；失败（浏览器里没有 Tauri 桥）静默忽略。 */
export function lazyUnlisten(get: () => Promise<UnlistenFn>): () => void {
  let unlisten: UnlistenFn | undefined
  let disposed = false
  get()
    .then((f) => {
      if (disposed) unlistenQuietly(f)
      else unlisten = f
    })
    .catch(() => {})
  return () => {
    if (disposed) return
    disposed = true
    const f = unlisten
    unlisten = undefined
    if (f) unlistenQuietly(f)
  }
}
