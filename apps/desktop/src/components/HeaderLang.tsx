import { DownOutlined, GlobalOutlined } from '@ant-design/icons'
import { Dropdown } from 'antd'
import { useTranslation } from 'react-i18next'
import { getUiLang, setUiLang, SUPPORTED_UI_LANGS, type UiLang } from '../i18n'

const LABELS: Record<UiLang, string> = {
  'zh-CN': '简体中文',
  'en-US': 'English',
}

/** 顶栏语言切换：只切本地语言包，不联网。 */
export function HeaderLang() {
  const { i18n } = useTranslation()
  const current = (SUPPORTED_UI_LANGS as readonly string[]).includes(i18n.language) ? (i18n.language as UiLang) : getUiLang()

  return (
    <Dropdown
      placement="bottomRight"
      menu={{
        items: SUPPORTED_UI_LANGS.map((lang) => ({
          key: lang,
          label: LABELS[lang],
          onClick: () => void setUiLang(lang),
        })),
        selectedKeys: [current],
      }}
      trigger={['click']}
    >
      <button
        type="button"
        title={LABELS[current]}
        style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, background: 'transparent', border: 'none', padding: 0, fontFamily: 'inherit' }}
      >
        <GlobalOutlined />
        <span>{LABELS[current]}</span>
        <DownOutlined style={{ fontSize: 9, color: '#8c8c8c' }} />
      </button>
    </Dropdown>
  )
}
