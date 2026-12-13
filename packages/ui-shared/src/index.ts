/**
 * 桌面端共用界面件：主题与 antd 本地化。
 *
 * 依赖怎么解析：本包 `exports` 直接指 `src/index.ts`，**没有构建产物**——桌面端
 * vite 把它当源码编译（也就没有"dist 陈旧导致白屏"那类坑）。
 * `react` / `antd` / `react-i18next` 是 peerDependencies（由宿主 app 提供实例）。
 */
export { useAntdLocale } from './i18n/antd'
export type { ThemeVariant } from './theme'
export { THEMES, ThemeProvider } from './theme'
