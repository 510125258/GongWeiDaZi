import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Route, Routes, Navigate, NavLink, useLocation } from 'react-router-dom'
import { ThemeProvider, useAntdLocale } from '@gongweidazi/ui-shared'
import { App as AntApp, ConfigProvider, Dropdown, Layout, Space } from 'antd'
import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { DownOutlined, RobotOutlined, SettingOutlined } from '@ant-design/icons'
import { overlayContainer } from './lib/overlay-container'
import { ProjectsPage } from './pages/ProjectsPage'
import { ProjectPage } from './pages/ProjectPage'
import { ToolsPage } from './pages/tools/ToolsPage'
import { ToolPage } from './pages/tools/ToolPage'
import { WindowControls } from './components/WindowControls'
import { HeaderLang } from './components/HeaderLang'
import { SystemSettingsModal } from './components/SystemSettingsModal'
import { AiSettingsModal } from './components/AiSettingsModal'
import { CompanionPage } from './pages/CompanionPage'

const queryClient = new QueryClient()

export default function App() {
  const { t, i18n } = useTranslation()
  const antdLocale = useAntdLocale(i18n.language)
  const location = useLocation()
  const isProject = /^\/projects\/[^/]+/.test(location.pathname)
  const isProjectList = location.pathname === '/projects'
  const isTools = location.pathname.startsWith('/tools')
  const isCompanion = location.pathname === '/companion'
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false)

  // 窗口禁止右键菜单（应用为自定义标题栏/桌面工具形态，浏览器右键菜单不合适）
  useEffect(() => {
    const onCtx = (e: MouseEvent) => e.preventDefault()
    document.addEventListener('contextmenu', onCtx)
    return () => document.removeEventListener('contextmenu', onCtx)
  }, [])

  // 其他页面（如 AI 助手）发现未配置接口时，通过事件打开 AI 设置弹窗
  useEffect(() => {
    const openAiSettings = () => setAiSettingsOpen(true)
    window.addEventListener('gongweidazi:open-ai-settings', openAiSettings)
    return () => window.removeEventListener('gongweidazi:open-ai-settings', openAiSettings)
  }, [])

  const contentStyle: CSSProperties = isCompanion
    ? { height: '100vh', padding: 0, boxSizing: 'border-box', overflow: 'hidden' }
    : isProject
    ? { height: 'calc(100vh - 64px)', padding: 0, boxSizing: 'border-box', overflow: 'hidden' }
    : isProjectList
      ? { height: 'calc(100vh - 64px)', padding: 24, boxSizing: 'border-box', overflow: 'hidden' }
      : isTools
        ? { flex: 1, minHeight: 0, padding: 0, boxSizing: 'border-box', overflow: 'hidden' }
        : { padding: 24, width: '100%' }

  return (
    <QueryClientProvider client={queryClient}>
      {/* 弹层挂载点跟着全屏走：预览区全屏后 `document.body` 不在 top layer 内，挂那里的下拉/气泡
          会被全屏元素整块盖住（看着像「点不开」，其实开了）。见 lib/overlay-container.ts */}
      <ConfigProvider locale={antdLocale} getPopupContainer={overlayContainer}>
        <ThemeProvider variant="brand">
          <AntApp message={{ getContainer: overlayContainer }} notification={{ getContainer: overlayContainer }}>
            <Layout style={{ height: '100vh', overflow: 'hidden', background: '#f5f6fa' }}>
              {!isCompanion && (
              <Layout.Header
                data-tauri-drag-region
                className="app-header"
                style={{
                  position: 'sticky',
                  top: 0,
                  zIndex: 100,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '0 24px',
                  background: '#fff',
                  borderBottom: '1px solid #ebeef5',
                  boxShadow: '0 1px 4px rgba(0,21,41,0.06)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 28, minWidth: 0, flexWrap: 'wrap', rowGap: 8 }}>
                  <NavLink to="/projects" end className="hdr-brand">
                    <img src="/logo.png" className="hdr-logo-img" alt="" />
                    <span>{t('site.name', { defaultValue: '工位搭子' })}</span>
                  </NavLink>
                  <Space size="large" className="hdr-nav">
                    <NavLink to="/tools" className={({ isActive }) => `hdr-link${isActive ? ' active' : ''}`}>
                      {t('nav.tools', { defaultValue: '工具箱' })}
                    </NavLink>
                    <NavLink to="/projects" className={({ isActive }) => `hdr-link${isActive ? ' active' : ''}`}>
                      {t('nav.projects', { defaultValue: '项目' })}
                    </NavLink>
                  </Space>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                  <HeaderLang />
                  <Dropdown
                    placement="bottomRight"
                    trigger={['click']}
                    menu={{
                      items: [
                        {
                          key: 'system',
                          icon: <SettingOutlined />,
                          label: t('nav.systemSettings', { defaultValue: '系统设置' }),
                          onClick: () => setSettingsOpen(true),
                        },
                        {
                          key: 'ai',
                          icon: <RobotOutlined />,
                          label: t('nav.aiSettings', { defaultValue: 'AI 设置' }),
                          onClick: () => setAiSettingsOpen(true),
                        },
                      ],
                    }}
                  >
                    <button
                      type="button"
                      className="hdr-user"
                      title={t('nav.settings', { defaultValue: '设置' })}
                      style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, background: 'transparent', border: 'none', padding: 0, fontFamily: 'inherit' }}
                    >
                      <SettingOutlined />
                      <span>{t('nav.settings', { defaultValue: '设置' })}</span>
                      <DownOutlined style={{ fontSize: 9, color: '#8c8c8c' }} />
                    </button>
                  </Dropdown>
                  <WindowControls />
                </div>
              </Layout.Header>
              )}
              <Layout.Content style={contentStyle}>
                <Routes>
                  <Route path="/" element={<Navigate to="/tools" replace />} />
                  <Route path="/tools" element={<ToolsPage />} />
                  <Route path="/tools/:toolId" element={<ToolPage />} />
                  <Route path="/projects" element={<ProjectsPage />} />
                  <Route path="/projects/:projectId" element={<ProjectPage />} />
                  <Route path="/companion" element={<CompanionPage />} />
                  <Route path="*" element={<Navigate to="/tools" replace />} />
                </Routes>
              </Layout.Content>
            </Layout>
            <SystemSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
            <AiSettingsModal open={aiSettingsOpen} onClose={() => setAiSettingsOpen(false)} />
          </AntApp>
        </ThemeProvider>
      </ConfigProvider>
    </QueryClientProvider>
  )
}
