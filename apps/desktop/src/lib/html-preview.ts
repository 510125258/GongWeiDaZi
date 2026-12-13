/** HTML 预览前的注入：给沙箱 iframe 一只内存版 localStorage（实现与分享页共用
 *  `@gongweidazi/shared` 的 `withPreviewStorageShim`，两边不许各写一份）。
 *
 *  预览 iframe 是 `sandbox="allow-scripts"`（没有 allow-same-origin）——这是安全边界，别为了
 *  某个文件拆掉。页面读 `window.localStorage` 会抛 SecurityError，把整段渲染一起打断；
 *  大唐电子书那份素材全不加载就是这么来的。这里只给**预览用的那一份 blob** 注入，不改盘上的
 *  文件；进度只活在这一次预览里。 */
import { stripArtifactPrintButton, withPreviewStorageShim } from '@gongweidazi/shared'

export { stripArtifactPrintButton, withPreviewStorageShim }

/** 给预览建 blob 的那一处用：HTML 先补 shim、去掉旧产物里烘死的打印键，再建新 blob。 */
export function htmlForPreview(blob: Blob): Promise<Blob> {
  return blob
    .text()
    .then((text) => new Blob([withPreviewStorageShim(stripArtifactPrintButton(text))], { type: blob.type || 'text/html' }))
}
