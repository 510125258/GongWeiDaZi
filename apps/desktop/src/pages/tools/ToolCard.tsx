import { Card } from 'antd'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { GROUP_COLOR, GROUP_TINT } from '@gongweidazi/shared'
import type { ToolDef } from './catalog'

/**
 * 工具箱那张卡（图标色块 + 名称 + 两行描述）。
 *
 * 抽出来是因为**两处要用**：列表里按组铺，以及搜索框下方那条「常用」快捷带——
 * 内联两份迟早会漂（改了一处忘了另一处，两边的卡长得不一样）。
 *
 * ⚠️ 图标色取**这支工具自己的族色**（不是所在块的颜色）：常用带会把五个族的工具并排摆，
 * 按块色画就全串成一个颜色了。悬停描边同理，见 `index.css` 的 `.tool-card.g-*`。
 *
 * `compact`：**常用带那一条**用的窄版（用户口径 2026-10-04「卡片也不需要说明，简化一下」）——
 * 只留图标 + 名称，一行高。那一条是"快捷入口"，用户已经知道每支是干什么的（是他自己常用的），
 * 再挂两行说明只是把条子撑高。
 */
export function ToolCard({ tool, compact }: { tool: ToolDef; compact?: boolean }) {
  const { t } = useTranslation()
  const name = t(`tools.tool.${tool.id}.name`, { defaultValue: tool.id })
  return (
    <Link to={`/tools/${tool.id}`} style={{ textDecoration: 'none', display: 'block', height: '100%' }}>
      <Card
        size="small"
        hoverable
        className={`tool-card g-${tool.group}`}
        style={{ height: '100%' }}
        styles={{ body: { padding: compact ? '10px 12px' : 14, height: '100%' } }}
      >
        {compact ? (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <span
              style={{
                flex: '0 0 26px',
                width: 26,
                height: 26,
                borderRadius: 7,
                background: GROUP_TINT[tool.group],
                color: GROUP_COLOR[tool.group],
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 14,
              }}
            >
              {tool.icon}
            </span>
            <span style={{ fontSize: 13.5, color: 'rgba(0,0,0,.88)', whiteSpace: 'nowrap' }}>{name}</span>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', minHeight: 56 }}>
            {/* 图标做成**圆角色块**（本组浅底 + 本组主色）——比给卡片描一条粗边干净得多 */}
            <span
              style={{
                flex: '0 0 34px',
                width: 34,
                height: 34,
                borderRadius: 9,
                background: GROUP_TINT[tool.group],
                color: GROUP_COLOR[tool.group],
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 17,
              }}
            >
              {tool.icon}
            </span>
            <div style={{ minWidth: 0, paddingTop: 1 }}>
              <div style={{ fontSize: 14, fontWeight: 500, color: 'rgba(0,0,0,.88)', marginBottom: 3 }}>{name}</div>
              <div
                style={{
                  fontSize: 12.5,
                  lineHeight: '18px',
                  color: 'rgba(0,0,0,.45)',
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                }}
              >
                {t(`tools.tool.${tool.id}.desc`, { defaultValue: '' })}
              </div>
            </div>
          </div>
        )}
      </Card>
    </Link>
  )
}
