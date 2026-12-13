import type { ReactNode } from 'react'

/** 头部胶囊（几何与配色固定，只有图标/文字/强调色由调用方给）。
 *  `title` 是模式名前缀（「积分模式」/「授权模式」），`action` 是胶囊**内部**右端的操作
 *  （顶栏那枚「切换」按钮）。
 *
 *  ⚠️ **图标与标题都可省**（用户口径 2026-10-04：「把顶部栏授权模式/积分模式文案和图标都删除，
 *  只保留后边的」）——两个胶囊现在只剩「值 + 切换」，图标与模式名不再占宽度。
 *  两样都省时胶囊里就只有 `<b>` 与 action，不会留下空槽。
 *  样式类沿用全局 `.points-*`（历史命名，仅作几何）。 */
export function HeaderPill({
  icon,
  title,
  value,
  ariaLabel,
  modifierClass,
  extra,
  tag,
  action,
  onClick,
}: {
  /** 省略则不渲染图标位（不留空槽） */
  icon?: ReactNode
  /** 值前面的模式名前缀（样式里用 `·` 与值分隔） */
  title?: ReactNode
  value: ReactNode
  ariaLabel?: string
  /** 附加类名（如强调色变体） */
  modifierClass?: string
  /** 胶囊右侧的附加节点（如增量提示） */
  extra?: ReactNode
  /** 胶囊**内部**、值后面的小标记（如模式已停用）。`extra` 在胶囊外面，放不了这个 */
  tag?: ReactNode
  /** 胶囊内部的右端操作节点（如切换模式的按钮） */
  action?: ReactNode
  /** 整颗胶囊点一下去哪（顶栏那两枚＝进「我的授权」/「我的积分」，也就是账户首页）。
   *  ⚠️ 内部的 `action`（切换按钮）得自己 `stopPropagation`，否则点切换会顺带跳走。 */
  onClick?: () => void
}) {
  const cls = `points-capsule${modifierClass ? ` ${modifierClass}` : ''}`
  return (
    <span className="points-box">
      <span className={cls} aria-label={ariaLabel} onClick={onClick}>
        {icon ? (
          <span className="points-icon" aria-hidden>
            {icon}
          </span>
        ) : null}
        {title ? <span className="points-title">{title}</span> : null}
        <b className="points-value">{value}</b>
        {tag ? <span className="points-tag">{tag}</span> : null}
        {action}
      </span>
      {extra}
    </span>
  )
}
