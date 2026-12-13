import type { ReactNode } from 'react'
import { Card, Skeleton, Typography } from 'antd'

/** 大号资产横幅外壳（Hero）：左主数值 + 右信息胶囊，两模式构图完全一致，只有强调色/文案/数值不同。
 *  **模式无关**：只吃中性 props，不知道自己在为哪个模式服务。 */
export function Hero({
  label,
  value,
  unit,
  valueColor,
  accent,
  aside,
  loading,
  skeletonWidth = 220,
}: {
  /** 数值上方的小标题（可省：页头已有标题时不再重复） */
  label?: ReactNode
  /** 主数值（字符串或节点；授权到期态这类整句文案也走这里） */
  value: ReactNode
  /** 数值右侧单位（如「积分」「天」） */
  unit?: ReactNode
  valueColor: string
  accent: { border: string; background: string }
  /** 右侧信息胶囊（用 HeroAside 组装） */
  aside?: ReactNode
  loading?: boolean
  skeletonWidth?: number
}) {
  return (
    <Card style={{ borderRadius: 12, border: `1px solid ${accent.border}`, background: accent.background }} styles={{ body: { padding: '22px 26px' } }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 24, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 400px', minWidth: 0 }}>
          {label ? (
            <Typography.Text type="secondary" style={{ fontSize: 13 }}>
              {label}
            </Typography.Text>
          ) : null}
          {loading ? (
            <Skeleton.Input active size="small" style={{ width: skeletonWidth, display: label ? 'block' : undefined, marginTop: label ? 8 : 0 }} />
          ) : (
            <div style={{ display: 'inline-flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 44, fontWeight: 800, color: valueColor, lineHeight: 1.15, letterSpacing: 0.5 }}>{value}</span>
              {unit ? <span style={{ fontSize: 16, fontWeight: 500, color: '#8c8c8c' }}>{unit}</span> : null}
            </div>
          )}
        </div>
        {aside ? (
          <div style={{ flex: '1 1 440px', display: 'flex', justifyContent: 'flex-end', minWidth: 0 }}>
            {aside}
          </div>
        ) : null}
      </div>
    </Card>
  )
}

/** Hero 右侧信息胶囊：图标方块 + 一行说明。构图固定，内容由调用方给。 */
export function HeroAside({
  icon,
  iconBg,
  iconColor,
  children,
  loading,
  skeletonWidth = 250,
}: {
  icon: ReactNode
  iconBg: string
  iconColor: string
  children?: ReactNode
  loading?: boolean
  skeletonWidth?: number
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 14,
        background: 'rgba(255,255,255,0.72)',
        border: '1px solid #d9ecff',
        borderRadius: 12,
        padding: '14px 22px',
        maxWidth: '100%',
      }}
    >
      {loading ? (
        <Skeleton.Input active size="small" style={{ width: skeletonWidth }} />
      ) : (
        <>
          <div
            style={{
              flex: '0 0 auto',
              width: 44,
              height: 44,
              borderRadius: 12,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 19,
              background: iconBg,
              color: iconColor,
            }}
          >
            {icon}
          </div>
          <div style={{ minWidth: 0, color: '#1f1f1f', whiteSpace: 'nowrap' }}>{children}</div>
        </>
      )}
    </div>
  )
}
