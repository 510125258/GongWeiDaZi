/** VBA 宏安全级别（本地设置）：strict=拦截危险 API（默认）；relaxed=放行仅提示（降低安全性，慎用） */
export type VbaSecurityLevel = 'strict' | 'relaxed'

const KEY = 'gongweidazi_vba_policy'

export const getVbaSecurityLevel = (): VbaSecurityLevel =>
  localStorage.getItem(KEY) === 'relaxed' ? 'relaxed' : 'strict'

export const setVbaSecurityLevel = (level: VbaSecurityLevel): void => {
  localStorage.setItem(KEY, level)
}
