import { useEffect, useMemo, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Modal, Tooltip } from 'antd'
import { MinusOutlined, BorderOutlined, SwitcherOutlined, CloseOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { lazyUnlisten } from '../lib/tauri-listen'

/** 自定义标题栏窗口控制（decorations:false）：最小化/最大化(还原)/关闭。
 *  放页头右侧或认证页右上角；配合父级 data-tauri-drag-region 实现窗口拖拽。 */
export function WindowControls() {
  const { t } = useTranslation()
  // getCurrentWindow() 每次调用都 new 一个 Window，写进依赖会让下面这个 effect 每次 render
  // 重跑（窗口每次 resize 都要 setIsMax → 重渲染），监听越积越多。取一次固定住。
  const win = useMemo(() => getCurrentWindow(), [])
  const [isMax, setIsMax] = useState(false)

  useEffect(() => {
    win.isMaximized().then(setIsMax).catch(() => {})
    return lazyUnlisten(() =>
      win.onResized(() => {
        win.isMaximized().then(setIsMax).catch(() => {})
      }),
    )
  }, [win])

  return (
    <div className="win-controls">
      <Tooltip title={t('ui.minimize', { defaultValue: '最小化' })}>
        <button className="wc-btn" onClick={() => win.minimize()}>
          <MinusOutlined />
        </button>
      </Tooltip>
      <Tooltip title={isMax ? t('ui.restore', { defaultValue: '还原' }) : t('ui.maximize', { defaultValue: '最大化' })}>
        <button
          className="wc-btn"
          onClick={async () => {
            await win.toggleMaximize()
            setIsMax(await win.isMaximized())
          }}
        >
          {isMax ? <SwitcherOutlined /> : <BorderOutlined />}
        </button>
      </Tooltip>
      <Tooltip title={t('ui.close', { defaultValue: '关闭' })}>
        <button
          className="wc-btn wc-close"
          onClick={() =>
            Modal.confirm({
              title: t('ui.quitTitle', { defaultValue: '退出 工位搭子' }),
              content: t('ui.quitContent', { defaultValue: '确定要关闭吗？' }),
              okText: t('ui.quit', { defaultValue: '退出' }),
              cancelText: t('ui.modalCancel', { defaultValue: '取消' }),
              maskClosable: true, // 点击遮罩也可关闭
              style: { top: '30%' }, // 不垂直居中，也不贴顶
              onOk: () => win.close(),
            })
          }
        >
          <CloseOutlined />
        </button>
      </Tooltip>
    </div>
  )
}
