# 打包与发布 / Build & Release

[English](BUILD.en.md) | **简体中文**

## 1. 产物

| 产物 | 路径 |
|---|---|
| NSIS 安装包 | `apps/desktop/src-tauri/target/release/bundle/nsis/GongWeiDaZi_<version>_x64-setup.exe` |
| 免安装 exe | `apps/desktop/src-tauri/target/release/GongWeiDaZi.exe` |
| 前端静态产物 | `apps/desktop/dist/` |

安装器以**当前用户**方式安装（`installMode: currentUser`），注册 `gongweidazi://` 协议，
安装完成后自动启动。

## 2. 构建前检查

1. **随包运行时齐全**（见 [DEVELOPMENT.zh.md](DEVELOPMENT.zh.md) §3）：
   - `resources/bin/python-win-x64`
   - `resources/office-runtime`
   - `resources/dsh`（含 `app/plugin-host-bridge`、`app/plugin-model-tiers`）
   - `office_service/models/*.onnx`
2. **插件已重编**：`pnpm build:plugins`（改了 `packages/dsh-plugin-*` 就必须重跑）。
3. **类型检查与测试**：
   ```bash
   pnpm typecheck
   pnpm --filter @gongweidazi/desktop test
   cargo test -p sheetpilot-dsh-bridge --manifest-path apps/desktop/src-tauri/Cargo.toml
   ```
4. **版本号**：`pnpm --filter @gongweidazi/desktop bump`（patch）或
   `node apps/desktop/scripts/bump-version.mjs 0.2.0`；一次同步 `tauri.conf.json` /
   `Cargo.toml` / `package.json`。

## 3. 打包

```bash
pnpm build:release            # 用当前版本号
pnpm build:release 0.2.0      # 临时覆盖版本（不改配置文件）
```

`build:release` 依次执行：

1. `build:plugins`：编译两个 DSH 插件（`dist/index.js`）；
2. `shared` 与前端构建；
3. `prune-resources.mjs`：清理随包资源里的 `__pycache__`、source map 等开发期残留；
4. `tauri build`：Rust release 编译 + NSIS 打包。

> 随包资源约 **1.4 GB**（Python 约 480 MB、LibreOffice 约 300 MB、DSH 约 610 MB），
> release 链接与安装包生成会比较久；安装包体积取决于压缩率。

## 4. 资源打包规则

`apps/desktop/src-tauri/tauri.conf.json`：

```json
"resources": {
  "resources/bin/python-win-x64": "bin/python-win-x64",
  "webview2/WebView2Loader.dll": "WebView2Loader.dll",
  "resources/dsh": "dsh",
  "resources/office-runtime": "office-runtime",
  "resources/office-service/office_service": "office-service/office_service"
}
```

- **不要**把 `resources/dsh`、`office-runtime`、`bin/python-win-x64` 提交进 Git；它们由 setup 脚本生成。
- `prune-resources.mjs` **不能**删 `.md` / `.ts`：DSH 的技能与部分包会在运行时 `readFileSync` 读取。
- 模型 `*.onnx` 也不入库，由 `setup-table-models.mjs` 获取。

## 5. 版本与发布

```bash
# 1) 升版本（提交）
pnpm --filter @gongweidazi/desktop bump
# 2) 构建
pnpm build:release
# 3) 冒烟测试（建议在干净 Windows 虚拟机）
#    - 安装、启动、AI 设置
#    - 工具箱跑一项本地操作
#    - 项目里跑一轮 AI（含一次确认/审批）
#    - 用 Excel/WPS 打开文件，验证伴随窗
# 4) 打 tag 并上传安装包 + SHA256
git tag v0.1.1 && git push origin v0.1.1
```

- 建议在 Release Notes 里写清：新功能、修复、已知限制、运行时体积、Windows 版本要求。
- 安装包**未签名**：Windows SmartScreen 会提示未知发布者。正式分发可自行购买代码签名证书，
  在 Tauri 的 Windows 签名配置里填证书；本项目不内置任何签名密钥。

## 6. 自动构建（CI）

仓库提供 `.github/workflows/ci.yml`：在 Windows runner 上做

- 安装依赖、构建 shared 与插件；
- TypeScript 类型检查；
- 单元测试；
- Rust `cargo check` / `cargo test -p sheetpilot-dsh-bridge`。

**不**在 CI 里下载 1.4 GB 运行时并打包安装包（耗时且需要大缓存）；发布构建请在本地或专用
release 机器上按 §3 执行。若要在 CI 出包，需自行加运行时缓存与上传步骤。

## 7. 常见问题

| 现象 | 处理 |
|---|---|
| 安装包缺资源 / 启动即报运行时缺失 | 检查 `tauri.conf.json` 的 resources 与 setup 脚本是否都跑过 |
| DSH 启动报插件加载失败 | `pnpm build:plugins` 后重新打包 |
| 体积异常大 | 确认没有把 `target/`、`node_modules/` 或旧运行时打进去；跑一次 `prune-resources.mjs --dry` 看清理项 |
| NSIS 报文件占用 | 关闭正在运行的旧版本与 Office/WPS 残留进程 |
| 旧版本卸载不干净 | 安装器按当前用户安装，数据目录独立；卸载不会删用户数据 |
