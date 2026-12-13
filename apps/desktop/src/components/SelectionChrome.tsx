/** 画布上「这一块被选中了」那一套**皮**：环的主色、手柄的边长、**八颗手柄**的落点算法。
 *
 *  **为什么单开一份**：报表的设计器（`ReportDesigner`，`.irt`）与试卷画布（`ICanvasEditor`，
 *  `.ick`）都要画这一套，而这一份里**写不出一个 `if (family === …)`**——只有颜色与几何。
 *  这正是「无族分支的机械」那一档：共用，且各自都说得出为什么共用。
 *  （2026-10-12 第九十五轮，用户口径「ick/irt 组件选中都要显示 8 节点，而且要实心的，
 *  样式统一起来」——同一天先把 `.ick` 那八颗由白底蓝框改成实心、把两边收在这一份上。）
 *
 *  **不共用的那一半**（也照着同一条判据分）：两边的**事件源**不同 —— `ReportDesigner` 里那个
 *  `ResizeHandle` 是 **dnd-kit 的 draggable**（报表的拖动整套走 dnd-kit），而试卷画布是自己处理
 *  指针事件的（那边没有排序、没有拖进拖出、也不需要跨容器）。把它们塞进一个组件，唯一的写法
 *  是加一个 `if (kind === 'canvas')`。所以这一份只留「长什么样」，谁挂事件谁自己写。
 *  ⚠️ 于是落点的**说法**两边各有一套：报表那边用 `cornerStyle`（相对外壳 px 偏移），
 *  试卷那边用 `left/top` 的百分比 ＋ `HANDLE_SIZE / 2` 的居中半个（它那层盒子与件等大）。
 *  两套说法算出的是**同一个像素**，共用的是「长什么样」与 `HANDLE_SIZE` 这个数。
 */
import type { CSSProperties } from 'react'
import type { ResizeCorner } from '../lib/report-layout'

/** 选中环与四角手柄共用的主色。**两处必须是同一个值**——手柄和环是同一套「这张被选中了」的
 *  语言，环是蓝的、角是灰的（早先取的是报表主题的 muted），看上去就是两套东西。 */
export const SELECT_ACCENT = '#1677ff'

/** 手柄边长。落点与样式都取它，别让同一个数在两处各写一遍。 */
export const HANDLE_SIZE = 8

/** 手柄那个方块本身（**八颗共用这一份**）。**落点不算在内**（那是 `cornerStyle` 的事）——
 *  两个渲染面各自把这两份拼起来。
 *  实心、无描边：描边会和选中环凑成两道蓝线，而实心块读作环上的节点，同一条语言。 */
export const HANDLE_STYLE: CSSProperties = {
  position: 'absolute',
  width: HANDLE_SIZE,
  height: HANDLE_SIZE,
  borderRadius: 2,
  background: SELECT_ACCENT,
}

/** 八颗手柄（四角 ＋ 四边中点）的落点与光标。`nwse` 是西北—东南那条对角线上的两个角（nw / se），
 *  `nesw` 是另一条；光标方向得跟拖出来的方向一致，否则手感是反的（边中点同理：`n`/`s` 是
 *  `ns-resize`、`e`/`w` 是 `ew-resize`）。
 *
 *  **四角**的落点 = 「手柄正心压在卡片**看得见的那个角**上」：
 *  `-HANDLE_SIZE / 2` 先把正心送到卡片的尖角，可卡片是 `radius` 的圆角，尖角早被圆弧
 *  削掉了——看得见的角在弧上，从尖角沿对角线往里 `r · (1 − 1/√2)`（= 圆角弧心到弧的那一段）。
 *  不补这一下，方块就骑在尖角上、整个浮在圆弧外侧，看着像挂在卡片角外面。
 *
 *  🔴 **四边中点不补圆角那一下**（就压在边那条线上、另一轴居中）：圆角只削掉角，
 *  边中点是离两个角最远的地方，补了反而把方块推进框里。这也是它用 `'50%'` ＋
 *  `margin: -HANDLE_SIZE / 2` 而不是 px 偏移的原因——它挂的那一层多宽由调用方定。
 *
 *  `radius` 是**被挂的那件东西**的圆角：报表那边的卡片是 `CARD_RADIUS`、窗口是 `PANEL_RADIUS_PX`
 *  （`ReportDesigner` 两处各传自己那一份）。两处差几个像素，共用一份落点的话贴角那几颗会略微
 *  飘在弧外——同一套语言，就该同一套落点算法。 */
export function cornerStyle(corner: ResizeCorner, radius: number, zi?: number): CSSProperties {
  const off = -HANDLE_SIZE / 2 + radius * (1 - 1 / Math.SQRT2)
  const mid = -HANDLE_SIZE / 2
  const at: Record<ResizeCorner, CSSProperties> = {
    nw: { left: off, top: off, cursor: 'nwse-resize' },
    n: { left: '50%', marginLeft: mid, top: mid, cursor: 'ns-resize' },
    ne: { right: off, top: off, cursor: 'nesw-resize' },
    e: { right: mid, top: '50%', marginTop: mid, cursor: 'ew-resize' },
    se: { right: off, bottom: off, cursor: 'nwse-resize' },
    s: { left: '50%', marginLeft: mid, bottom: mid, cursor: 'ns-resize' },
    sw: { left: off, bottom: off, cursor: 'nesw-resize' },
    w: { left: mid, top: '50%', marginTop: mid, cursor: 'ew-resize' },
  }
  return { ...at[corner], ...(zi === undefined ? {} : { zIndex: zi }) }
}
