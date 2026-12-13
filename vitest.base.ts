import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * 共享的 vitest 配置：各 workspace 包通过 `mergeConfig(base, …)` 继承。
 *
 * 依赖预构建缓存单独放一份（`node_modules/.vite-vitest`），避免与 dev server 的
 * `node_modules/.vite` 互相覆盖（历史问题：两边同时跑时偶发 React 解析为 null）。
 */
export default defineConfig({
  cacheDir: 'node_modules/.vite-vitest',
  test: {
    include: ['src/**/*.spec.ts', 'src/**/*.spec.tsx', 'test/**/*.spec.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/target/**'],
    setupFiles: [fileURLToPath(new URL('./vitest.setup.ts', import.meta.url))],
  },
});
