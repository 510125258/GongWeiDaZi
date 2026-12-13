/** 画布上「按在背景空白处」的那几种手势，都得先让开**滚动条**。
 *
 *  滚动条是浏览器自己画的，**「拖它」这一下也归它**——可它画在宿主盒子里面，命中的仍是宿主那个
 *  元素本身（`document.elementFromPoint` 甚至点不着它）。所以一个挂在滚动容器上的 `pointerdown`
 *  会把「抓滚动条」当成「按在空白处」：松手时那一下就成了「点空白」。
 *
 *  用户口径 2026-10-08：「space 按下拖动和滚动条好像有冲突」——iCook 编辑器那记就是这么挨的。
 *  两个调用方，同一件事：
 *
 *  - `ICanvasEditor.onPointerDown` ⓪（空格抓手平移）
 *  - `ReportDesigner.onCanvasDown`（点空白取消选中 / 拉框）——2026-10-09 把落点从栅格挪到
 *    滚动容器上时，同一条路又出现一次。
 *
 *  判据取**它此刻真占的像素**（`offsetWidth - clientWidth`，滚动条悬浮时是 0）而不是写死十几
 *  像素：滚动条样式（常驻/悬浮、宽度）是环境的事，写死就会在另一个环境里错开一条缝。
 *  **没有滚动条的那一侧恒 false**。 */
export function onScrollbar(host: HTMLElement, clientX: number, clientY: number): boolean {
  const r = host.getBoundingClientRect()
  const barW = host.offsetWidth - host.clientWidth
  const barH = host.offsetHeight - host.clientHeight
  return (barW > 0 && clientX >= r.right - barW) || (barH > 0 && clientY >= r.bottom - barH)
}
