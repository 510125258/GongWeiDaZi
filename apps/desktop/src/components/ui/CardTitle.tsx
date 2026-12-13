import type { ReactNode } from 'react'

/** 卡片内小标题行：左侧标题 + 右侧动作。**模式无关**。 */
export function CardTitle({
  text,
  extra,
  hint,
  style,
}: {
  text: ReactNode
  /** 右侧动作节点（搜索框/按钮等） */
  extra?: ReactNode
  /** 标题右侧的次要说明（同一行内） */
  hint?: ReactNode
  style?: React.CSSProperties
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', ...style }}>
      <span style={{ fontSize: 15, fontWeight: 600 }}>{text}</span>
      {hint}
      {extra ? <span style={{ marginLeft: 'auto' }}>{extra}</span> : null}
    </div>
  )
}
