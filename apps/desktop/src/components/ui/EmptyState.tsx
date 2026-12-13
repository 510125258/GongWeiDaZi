import type { ReactNode } from 'react'
import { Empty } from 'antd'

/** 空态：说明 + 可选动作。**模式无关**（文案与图标由调用方给）。 */
export function EmptyState({
  description,
  action,
  image = Empty.PRESENTED_IMAGE_SIMPLE,
}: {
  description?: ReactNode
  /** 动作区（按钮/链接） */
  action?: ReactNode
  image?: ReactNode
}) {
  return (
    <Empty image={image} description={description}>
      {action}
    </Empty>
  )
}
