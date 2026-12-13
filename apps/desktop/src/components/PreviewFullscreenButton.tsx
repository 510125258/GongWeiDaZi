import { useEffect, useState } from 'react'
import { Button, Tooltip } from 'antd'
import { FullscreenExitOutlined, FullscreenOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { FULLSCREEN_EVENT, fullscreenTarget, toggleFullscreen } from '../lib/fullscreen'

/** 预览区右下角工具条「全屏」按钮：对目标容器切换全屏，图标/文案随全屏态切换。
 *  tooltip 取应用 i18n（preview.fullscreen / preview.exitFullscreen）；运行时语言包缺失该 key 时按语言兜底。
 *  切换与「无边框窗口全屏」那套在 `lib/fullscreen.ts`——报表产物里那颗全屏按钮推上来的请求走同一份。
 *  全屏态有两个来源：浏览器原生 `fullscreenchange`、桌面端铺满视口（`FULLSCREEN_EVENT`），都要跟。 */
export function PreviewFullscreenButton({ targetRef }: { targetRef: React.RefObject<HTMLElement | null> }) {
  const { t } = useTranslation()
  const [active, setActive] = useState(false)

  useEffect(() => {
    const onChange = () => setActive(fullscreenTarget() === targetRef.current)
    document.addEventListener('fullscreenchange', onChange)
    document.addEventListener(FULLSCREEN_EVENT, onChange)
    onChange()
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      document.removeEventListener(FULLSCREEN_EVENT, onChange)
    }
  }, [targetRef])

  // 只说中文/英文两档是不行的（日/法/韩会掉回英文）——这两个键语言包里都有，直接交给 t
  const label = active
    ? t('preview.exitFullscreen', { defaultValue: '退出全屏' })
    : t('preview.fullscreen', { defaultValue: '全屏' })

  return (
    <Tooltip title={label}>
      <Button
        size="small"
        icon={active ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
        aria-label={label}
        onClick={() => toggleFullscreen(targetRef.current)}
      />
    </Tooltip>
  )
}
