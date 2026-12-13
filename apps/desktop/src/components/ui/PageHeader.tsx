import type { ReactNode } from 'react'
import { Space, Typography } from 'antd'

/** 区块/页面头：标题 + 说明 + 右侧动作，一行内自动换行。**模式无关**。 */
export function PageHeader({
  title,
  subtitle,
  extra,
  level = 4,
}: {
  title: ReactNode
  subtitle?: ReactNode
  /** 右侧动作区（按钮/筛选器等） */
  extra?: ReactNode
  level?: 3 | 4 | 5
}) {
  const main = (
    <Space size={12} align="center" wrap style={{ minWidth: 0 }}>
      <Typography.Title level={level} style={{ margin: 0 }}>
        {title}
      </Typography.Title>
      {subtitle ? (
        <Typography.Text type="secondary" style={{ fontSize: 13, minWidth: 0 }}>
          {subtitle}
        </Typography.Text>
      ) : null}
    </Space>
  )
  if (!extra) return main
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
      {main}
      {extra}
    </div>
  )
}
