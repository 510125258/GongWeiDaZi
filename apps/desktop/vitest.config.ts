import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../../vitest.base';

// 纯模块单测：只测无 Tauri/浏览器顶层 import 的逻辑（path/workbook-sample/lang/currency/fileTree）。
// 与 client tsconfig paths 同步的 alias（被测模块若有运行期 import 也能解析；type-only import 编译期即擦除）。
export default mergeConfig(
  base,
  defineConfig({
    resolve: {
      alias: {
        '@gongweidazi/local-api': fileURLToPath(new URL('./src/client-api.ts', import.meta.url)),
        '@gongweidazi/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
      },
    },
  }),
);
