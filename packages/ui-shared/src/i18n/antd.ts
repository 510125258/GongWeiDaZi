import type { Locale as AntdLocale } from 'antd/es/locale'
import zhCN from 'antd/locale/zh_CN'
import enUS from 'antd/locale/en_US'
import { useTranslation } from 'react-i18next'
import dayjs from 'dayjs'
import 'dayjs/locale/zh-cn'
import 'dayjs/locale/en'
import 'dayjs/locale/ja'
import 'dayjs/locale/ko'

/** 语言 → dayjs locale（相对时间本地化；dayjs 未注册的语言保持 en） */
const DAYJS_LOCALES: Record<string, string> = { 'zh-CN': 'zh-cn', 'en-US': 'en', 'ja-JP': 'ja', 'ko-KR': 'ko' }

function syncDayjs(lang: string) {
  const dl = DAYJS_LOCALES[lang] ?? 'en'
  if (dayjs.locale() !== dl) dayjs.locale(dl)
}

/** C 端可见的 antd 内置文案（其余 Modal/Popconfirm 等均已用 t() 显式传，不走 locale） */
const UI_KEYS: Array<[keyof NonNullable<AntdLocale['Pagination']>, string]> = [
  ['items_per_page', 'ui.pageSize'],
  ['jump_to', 'ui.jumpTo'],
  ['jump_to_confirm', 'ui.jumpConfirm'],
  ['page', 'ui.page'],
  ['prev_page', 'ui.prevPage'],
  ['next_page', 'ui.nextPage'],
  ['prev_3', 'ui.prev3'],
  ['next_3', 'ui.next3'],
  ['prev_5', 'ui.prev5'],
  ['next_5', 'ui.next5'],
  ['page_size', 'ui.pageSizeLabel'],
]

/** 应用语言对应的 antd Locale：zh 用官方 zh_CN、其余用官方 en_US 作基底，
 *  Pagination 与 Table 空态等可见内置文案从应用自己的语言包覆盖（AI 新增语言自动生效，无需枚举 antd 官方 locale）。 */
export function useAntdLocale(lang: string): AntdLocale {
  const { t } = useTranslation()
  syncDayjs(lang)
  const base = lang === 'zh-CN' ? zhCN : enUS
  const pagination: NonNullable<AntdLocale['Pagination']> = { ...base.Pagination }
  for (const [field, key] of UI_KEYS) pagination[field] = t(key)
  return {
    ...base,
    Pagination: pagination,
    Table: { ...base.Table, emptyText: t('ui.tableEmpty') },
    Modal: { ...base.Modal, okText: t('ui.modalOk'), cancelText: t('ui.modalCancel'), justOkText: t('ui.modalOk') },
  }
}
