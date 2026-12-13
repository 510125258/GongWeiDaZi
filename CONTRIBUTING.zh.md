# 贡献指南 / Contributing

[English](CONTRIBUTING.en.md) | **简体中文**

感谢你愿意为工位搭子做贡献。提交前请先读这份指南，能让 review 快很多。

有问题或想先聊聊方案，欢迎加交流群：QQ 群 **1140277171**（[二维码](README.md#交流群)）。

## 1. 行为准则

参与本项目即表示同意遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

## 2. 适合贡献的内容

- Bug 修复（附最小复现步骤与环境）
- 工具箱新增操作或改进现有操作
- 中英文文案修正 / 翻译
- 文档、截图、示例
- 性能、稳定性、可访问性改进

**不适合**：与「纯本地、Windows 桌面」定位冲突的功能（云端账号、协作、在线存储、跨平台）。

## 3. 开发环境

见 [docs/DEVELOPMENT.zh.md](docs/DEVELOPMENT.zh.md)。最短路径：

```bash
corepack enable
pnpm install
pnpm build:plugins
pnpm typecheck
pnpm tauri dev
```

随包运行时（Python / LibreOffice / DSH / 模型）体积大且不入库，按开发指南里的 setup 脚本生成。

## 4. Issue

- 使用 Issue 模板；一个 issue 只描述一个问题。
- Bug 请附：系统版本、应用版本、复现步骤、期望/实际、相关日志
  （`<data_dir>/sidecar.log`、`dsh-home/dsh.stderr.log`）。
- **不要**贴 API Key、完整客户数据或含隐私的截图。

## 5. Pull Request

1. Fork 并基于 `main` 开分支：`feat/...`、`fix/...`、`docs/...`。
2. 保持改动聚焦；一个 PR 只做一件事。
3. 提交前运行：
   ```bash
   pnpm typecheck
   pnpm --filter @gongweidazi/desktop test
   cargo test -p sheetpilot-dsh-bridge --manifest-path apps/desktop/src-tauri/Cargo.toml
   ```
4. 涉及界面文案时，**同时**更新 `apps/desktop/src/i18n/zh-CN.json` 与 `en-US.json`，
   并在 PR 里说明两种语言的写法。
5. 涉及 `packages/dsh-plugin-*` 时重编 `pnpm build:plugins`。
6. 在 PR 描述里写清：改了什么、为什么、怎么验证、截图（界面改动）。

## 6. 代码约定

- TypeScript strict；优先纯函数与可测试逻辑。
- 不在渲染进程直接访问文件系统；经 Tauri 命令。
- i18n：组件用 `t()`，叶子模块用 `error.ts` 的 `tr()`；不要硬编码用户可见中文。
- Rust：命令集中在 `commands.rs`；错误返回给前端前尽量可读。
- Python sidecar：新增操作要同时登记到 `packages/shared/src/tools.ts` 与两种语言的工具描述。
- 注释可以写中文，但对外文档/README 中英两份保持同步。

## 7. 提交信息

建议使用 Conventional Commits 风格：

```text
feat: add PDF page-number tool
fix: refresh preview after companion edit
docs: add architecture diagram
chore: bump dependencies
```

## 8. 许可

提交的代码按 **Apache-2.0** 授权（见 [LICENSE](LICENSE)）。请只提交你有权贡献的代码；
移植自其他项目的代码必须在 PR 中注明来源与许可证。
