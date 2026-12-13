/** HTML 预览 / 分享预览前的一层小注入：**给沙箱 iframe 一只内存版 localStorage**。
 *
 *  预览与分享页的 iframe 都是 `sandbox="allow-scripts"`（没有 allow-same-origin）——这是安全
 *  边界，别为了某个文件拆掉。可代价是页面里 `window.localStorage` 的读取会抛 SecurityError，
 *  而一只第三方生成的书（`大唐电子书.html`，2026-10-18 用户报「素材都没有加载」，分享出去
 *  同理）正是在渲染脚本开头读它存阅读进度：异常把后面**整段渲染**一起打断，页面上只剩空骨架，
 *  封面与插图（本来就是 data URI）自然一张都不出来。
 *
 *  这里在读文件之后、建 blob 之前往 `<head>` 最前面塞一只**内存版** localStorage /
 *  sessionStorage：页面照常跑，进度只活在这一次预览里、不落盘（浏览器里直接打开那份文件时仍走
 *  真正的 Storage）。**只动预览/分享用的那一份 HTML，不改盘上的文件。**
 *
 *  ⚠️ 注入必须在页面自己的脚本之前：放在 `<head>` 的开头（没有 head 就放在 `<html>` 后，
 *  再没有就放最前）。`</script>` 不会出现在 shim 里，可以安全内联。
 *  ⚠️ 页面自己带 CSP 且禁掉 inline script 时这段也跑不了 —— 但那种页面自己的脚本同样跑不了，
 *  不是这一层能救的。 */
const STORAGE_SHIM = `<script>(function(){try{function make(){var m=new Map();return{getItem:function(k){return m.has(String(k))?m.get(String(k)):null},setItem:function(k,v){m.set(String(k),String(v))},removeItem:function(k){m.delete(String(k))},clear:function(){m.clear()},key:function(i){return Array.from(m.keys())[i]||null},get length(){return m.size}}}var ls=make(),ss=make();Object.defineProperty(window,'localStorage',{configurable:true,get:function(){return ls}});Object.defineProperty(window,'sessionStorage',{configurable:true,get:function(){return ss}})}catch(e){}})()</script>`

/** 把 shim 插进一份 HTML 源码；返回新串（不改入参）。 */
export function withPreviewStorageShim(html: string): string {
  const head = /<head\b[^>]*>/i.exec(html)
  if (head) {
    const at = head.index + head[0].length
    return html.slice(0, at) + STORAGE_SHIM + html.slice(at)
  }
  const htmlTag = /<html\b[^>]*>/i.exec(html)
  if (htmlTag) {
    const at = htmlTag.index + htmlTag[0].length
    return html.slice(0, at) + STORAGE_SHIM + html.slice(at)
  }
  return STORAGE_SHIM + html
}

/** **去掉报表产物工具条上那颗「打印」键**（用户口径 2026-10-18：「irt 产物中不要有打印按钮」
 *  ＋ 同日「分享出去的还有」）。
 *
 *  新产物从 2026-10-18 起就不再生成它（`reportArtifactLabels()` 不再注 `print`）；可**已经导出/
 *  分享出去的旧字节**里它是烘死的，盘上那份不该为了一个按钮去改。所以在这一层——**预览/分享
 *  渲染前**——再兜一刀：只删 `<button … data-print …>…</button>` 这一颗，别的字节一个不动。
 *
 *  ⚠️ 只认 `button` 上带 `data-print` 的：那是我们产物工具条的专属标记；正文里若出现别的
 *  `data-print`（比如用户自己的 HTML）不会被误删。 */
export function stripArtifactPrintButton(html: string): string {
  return html.replace(/<button\b[^>]*\bdata-print(?=[\s=/>])[^>]*>[\s\S]*?<\/button>/gi, '')
}
