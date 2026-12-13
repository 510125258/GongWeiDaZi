/** **画布上的「点边儿」判定**（屏幕坐标，CSS px）。
 *
 *  用户口径 2026-10-17：「如果表格里填满了内容，这时候就无法选中表格本身，只能选中里面的内容」
 *  ⇒ 表格的**外框**是一个永远存在的入口：点在框内的**边缘带**上就选整张表，不管那一格里
 *  有没有内容、内容铺得多满。带子按**屏幕像素**量（不是模型 px）—— 缩放多少，鼠标那一点
 *  手感都一样宽。
 *
 *  ⚠️ 只认「矩形**里面**、离某条边不超过 `band`」：点在表格外面（哪怕贴着框）不算 ——
 *  那是点空白，该取消选中。四角自然也是边（两条边都满足）。
 *  ⚠️ 它是纯函数（不碰 DOM）：`getBoundingClientRect()` 在调用方取好再递进来，
 *  这样「带子有多宽、边界含不含等号」都能单测钉住，不必开真机。 */
export function onRectEdge(
  x: number,
  y: number,
  r: { left: number; top: number; right: number; bottom: number },
  band = 6,
): boolean {
  if (x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
  return x - r.left <= band || r.right - x <= band || y - r.top <= band || r.bottom - y <= band;
}
