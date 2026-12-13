import type { CSSProperties, ReactNode } from 'react'
import { i18n } from '../../i18n'

/** 环尺寸档位（px 值见 index.css，与首屏 splash 是同一套几何）。 */
export type LogoLoadingSize = 'tiny' | 'small' | 'default'
/** 布局：block=纵向居中块；inline=与文字同行；fill=撑满父槽；overlay=绝对定位盖住父级。 */
export type LogoLoadingVariant = 'block' | 'inline' | 'fill' | 'overlay'

/** 全应用统一的加载态：logo 居中 + 品牌蓝弧旋转环（与启动页同一视觉，启动→页面无跳变）。 */
export function LogoLoading({
  size = 'default',
  variant = 'block',
  text,
  className,
  style,
}: {
  size?: LogoLoadingSize
  variant?: LogoLoadingVariant
  /** 环下方文案。默认不渲染——启动页就没有文案，多数门控也不需要。 */
  text?: ReactNode
  className?: string
  style?: CSSProperties
}) {
  const cls = ['logo-loading', `logo-loading--${size}`, `logo-loading--${variant}`, className]
    .filter(Boolean)
    .join(' ')
  return (
    <div
      className={cls}
      style={style}
      role="status"
      aria-live="polite"
      aria-label={typeof text === 'string' ? text : i18n.t('ui.loading', { defaultValue: '加载中' })}
    >
      <span className="logo-loading-ring">
        <img src="/logo.png" alt="" aria-hidden className="logo-loading-logo" />
      </span>
      {text != null ? <span className="logo-loading-text">{text}</span> : null}
    </div>
  )
}
