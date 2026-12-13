# 开发指南 / Development

[English](DEVELOPMENT.en.md) | **简体中文**

## 1. 环境要求

| 依赖 | 版本 | 说明 |
|---|---|---|
| Windows | 10 / 11 x64 | 唯一目标平台 |
| Node.js | **22 或 24**（`.nvmrc` 为 22） | Vite / Tauri CLI / 测试 |
| pnpm | **10.x**（仓库声明 10.30.3） | `corepack enable` 即可 |
| Rust | stable，建议 **1.90+** | 本机验证 1.96.1；MSVC 或 GNU 工具链均可 |
| Git | 任意近期版本 | |
| WebView2 | 系统自带或安装 | Windows 11 自带 |
| Office / WPS | 可选 | 仅 COM/伴随窗/真实打开需要 |

> 仓库的调试产物以 `x86_64-pc-windows-gnu` 验证；使用 MSVC 工具链时请确保安装了
> 「使用 C++ 的桌面开发」与 Windows SDK。

## 2. 首次安装

```bash
corepack enable
pnpm install
```

仓库使用 pnpm workspace：`apps/*`、`packages/*`。首次安装后如遇到软链接仍指向旧路径，
可执行 `CI=true pnpm install` 重建。

## 3. 随包运行时（构建期输入，不入库）

这些目录体积较大，**不提交到 Git**，需要先在本地生成：

```bash
# 1) 随包 Python（office-service 侧车）
node apps/desktop/src-tauri/resources/office-service/scripts/setup-windows-runtime.mjs

# 2) LibreOffice 引擎（Office → PDF、旧格式）
node apps/desktop/src-tauri/resources/scripts/setup-office-runtime.mjs

# 3) OCR / 表格模型（扫描件转 Word/Excel）
node apps/desktop/src-tauri/resources/scripts/setup-table-models.mjs --dev

# 4) DSH 插件产物 + 运行时（Node 24 + @deepseek-ai/dsh）
pnpm build:plugins
node apps/desktop/src-tauri/resources/scripts/setup-dsh-runtime.mjs
```

说明：

- `setup-table-models.mjs --dev` 会把模型额外同步到 `src-tauri/target/debug/office-service`
  （dev 侧车读的是 target 下的副本）。
- DSH 运行时约 600 MB；第一次会下载 Node 与 npm 依赖，可用
  `npm_config_registry=https://registry.npmmirror.com` 加速。
- 可选环境变量：`DSH_VERSION`（默认 `0.2.0-rc.2`）、`NODE_VERSION`（默认 `24.21.0`）、
  `DSH_NODE_SRC`（用本机现成 Node 目录，跳过下载）。

## 4. 常用命令

```bash
pnpm dev            # 只起前端（Vite，http://localhost:1420）
pnpm tauri dev      # 完整桌面应用（推荐；前端由 beforeDevCommand 拉起）
pnpm typecheck      # shared + desktop 的 TypeScript 检查
pnpm test           # vitest（shared + desktop）
pnpm build          # 前端构建
pnpm build:release  # 打包 NSIS 安装包
```

### 4.1 调试

- **DevTools**：Tauri dev 下右键「检查」，或用 CDP：
  ```bash
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9222' pnpm tauri dev
  ```
  然后连接 `http://127.0.0.1:9222`。
- **日志**：
  - Tauri/Vite：启动命令重定向的 `tauri-dev.log`
  - sidecar：`<data_dir>/sidecar.log`
  - DSH：`<data_dir>/dsh-home/dsh.stderr.log`
  - 崩溃：`<data_dir>/crash.log`（默认数据目录）
- **数据目录**（默认）：`%APPDATA%\com.gongweidazi.desktop`；设置里可迁移。

## 5. 测试

```bash
pnpm test
# 或单包
pnpm --filter @gongweidazi/desktop test
pnpm --filter @gongweidazi/shared test
```

- 测试运行需要 **Node 22+**（Vitest 5 使用 `Map.groupBy`；Node 20 会直接报错）。
- 仓库根目录的 `vitest.base.ts` 是共享配置；新增包继承它。
- 纯逻辑测试不依赖 Tauri/浏览器；涉及 React 的用例使用 jsdom 环境。

## 6. 代码结构与约定

- **前端**：`apps/desktop/src`
  - `components/` 通用组件与编辑器；`pages/` 页面；`lib/` 纯逻辑与编排。
  - `agent-runner.ts` 是 AI 回合的编排层；`dsh.ts` 是 DSH 客户端。
- **Rust**：`apps/desktop/src-tauri/src`，命令集中在 `commands.rs`。
- **sidecar**：`resources/office-service/office_service`，本地 HTTP + 文件处理。
- **i18n**：两个语言包必须一一对应；新增文案同时加 `zh-CN.json` 与 `en-US.json`，
  组件用 `t()`，叶子模块用 `error.ts` 的 `tr()`。
- **报告/画布**：数据与渲染分离；报表主题只换颜色。

## 7. 常见问题

| 现象 | 处理 |
|---|---|
| `pnpm tauri dev` 报端口 1420 占用 | 杀掉残留 vite/node；确认没有旧的 dev 进程 |
| `Blocking waiting for file lock` | 有另一个 cargo/tauri 在构建；结束旧进程 |
| 启动日志 `[dsh] 随包运行时没装 → 走 dev 那套` | 运行 `setup-dsh-runtime.mjs`；dev 需要 PATH 里有 Node 24 |
| DSH 报 `session "…" already exists` | 已修复（会话 id 带进程代次）；若遇到请提 issue |
| 模型调用失败 | 检查「AI 设置」的 Base URL/Key/模型名；检查接口是否兼容 OpenAI |
| 伴随窗打不开 | 确认文件已用 Excel/WPS 真实打开；检查 COM 是否被安全软件拦截 |
| 扫描件转 Word/Excel 失败 | 重新执行 `setup-table-models.mjs --dev` |
| 打包体积过大/资源报错 | 见 [BUILD.zh.md](BUILD.zh.md) 的资源与清理说明 |

## 8. 提交前检查

```bash
pnpm typecheck
pnpm --filter @gongweidazi/desktop test
cargo test -p sheetpilot-dsh-bridge --manifest-path apps/desktop/src-tauri/Cargo.toml
```

新增/修改 i18n 时，确认两个语言包的键数量一致；新增工具时补两种语言的名称与描述。
