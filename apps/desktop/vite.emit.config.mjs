/** **临时文件**：只为一个目的——按**生产那份**（rollup + esbuild minify）打一次 `report-export`，
 *  看产物里内联出去的运行时代码是不是自足。用法：
 *    cd apps/client && npx vite build --config vite.emit.config.mjs
 */
import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  build: {
    target: 'es2022',
    outDir: 'F:/tmp/drill-build',
    emptyOutDir: true,
    lib: {
      entry: 'src/lib/__tmp-emit-entry.ts',
      formats: ['es'],
      fileName: 'emit',
    },
  },
  resolve: {
    alias: {
      '@gongweidazi/local-api': fileURLToPath(new URL('./src/client-api.ts', import.meta.url)),
    },
  },
});
