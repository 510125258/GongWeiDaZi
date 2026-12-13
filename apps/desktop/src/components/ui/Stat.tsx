import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Typography } from 'antd'

/** 指标块：小标题 + 主数值 + 副说明（可选整块可点）。**模式无关**。 */
export function Stat({
  label,
  value,
  unit,
  sub,
  color,
  linkTo,
}: {
  label: ReactNode
  value: ReactNode
  /** 数值右侧的小字单位（如「积分」「天」）：与 Hero 的 unit 同款——单位独立成小字，不拼进大号数字里 */
  unit?: ReactNode
  sub?: ReactNode
  color?: string
  /** 传了就主数值变路由链接 */
  linkTo?: string
}) {
  const num = (
    <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 6 }}>
      <b style={{ fontSize: 24, color, lineHeight: 1.2 }}>{value}</b>
      {unit ? <span style={{ fontSize: 13, fontWeight: 500, color: '#8c8c8c' }}>{unit}</span> : null}
    </span>
  )
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {label}
      </Typography.Text>
      {linkTo ? <Link to={linkTo}>{num}</Link> : num}
      {sub ? (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {sub}
        </Typography.Text>
      ) : null}
    </div>
  )
}
