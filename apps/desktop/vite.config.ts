import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** pdf.js 的 CMap 表与标准字体数据。
 *
 *  中文 PDF 的字体大多挂着**预定义 CMap**（UniGB-UTF16-H 之类），pdf.js 得先取到这些表
 *  才能把 CID 映射成字形；取不到的时候它不报错、只是整页一个字都画不出来。
 *  这 2.3M 二进制不往 public/ 里囤：dev 直接从 node_modules 服务，build 时拷进 dist。
 *
 *  目录名与 `src/lib/pdf-assets.ts` 里那两个地址前缀是同两个。那边刻意不 import 过来：
 *  构建配置 import 应用模块，会让**改一个 src 文件就重启 dev server**（连着热重载用户窗口）。 */
function pdfjsData(): Plugin {
  const DIRS = ['cmaps', 'standard_fonts'];
  const src = fileURLToPath(new URL('./node_modules/pdfjs-dist/', import.meta.url));
  let outDir = resolve('dist');
  return {
    name: 'gongweidazi:pdfjs-data',
    configResolved(cfg) {
      outDir = resolve(cfg.root, cfg.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/(cmaps|standard_fonts)\/([A-Za-z0-9_.-]+)$/.exec((req.url ?? '').split('?')[0]);
        const file = m && join(src, m[1], m[2]);
        if (!file || !existsSync(file)) return next();
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(readFileSync(file));
      });
    },
    closeBundle() {
      for (const d of DIRS) {
        const from = join(src, d);
        if (!existsSync(from)) throw new Error(`pdfjs-dist 里没有 ${d}/：预览器会画不出中文 PDF（pdfjs-data 插件）`);
        cpSync(from, join(outDir, d), { recursive: true });
      }
    },
  };
}

// Tauri 前端：dev 走 1420 端口，build 输出 ../dist 给 tauri.conf.json 打包
export default defineConfig({
  plugins: [react(), pdfjsData()],
  clearScreen: false,
  // ⚠️ `@silurus/ooxml`（Office 预览）**必须排除在依赖预打包之外**：它用
  //    `new URL('…_parser_bg.wasm', import.meta.url)` 引 .wasm，而 esbuild 预打包会把那个
  //    资源引用改写成自己的缓存路径 —— 请求落回 index.html，于是 wasm 编译报
  //    "expected magic word 00 61 73 6d, found 3c 21 64 6f"（`<!do`）。**实测过**：Vite 6 一样中招。
  //    上游 README 对 Vite 7 dev 给的就是这一条（Vite 8 已修）；production build 不受影响。
  optimizeDeps: { exclude: ['@silurus/ooxml'] },
  resolve: {
    alias: {
      // web 组件 import '@gongweidazi/local-api' 时指到桌面端本地 API 面（服务器端 + 本地编排分流）
      '@gongweidazi/local-api': fileURLToPath(new URL('./src/client-api.ts', import.meta.url)),
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    // ⚠️ **别监听 Rust 构建产物**（`src-tauri/target` 20GB+，而且**打包时它正在增删**）。
    //    2026-10-05 实测：一边跑 `build:release`（往 `target/release/nsis/x64` 写 NSIS 产物）
    //    一边开着 dev server，chokidar 对那个正在变的目录 `scandir` 抛出**未捕获**的
    //    `UNKNOWN: unknown error` → **整个 vite dev server 直接退出**（exit 1）。
    //    已打开的客户端于是表现为「**loading logo 丢失 + 预览文件报错**」——静态资源
    //    （`/logo.png`）与预览组件的动态 import 全部取不到，而屏幕上不报"服务器没了"。
    //    这与 [[docker-build-stale-dist]] 是同一类陷阱：**产物在变，别让开发期的东西去盯它**。
    watch: { ignored: ['**/src-tauri/target/**', '**/.git/**'] },
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
  },
});
