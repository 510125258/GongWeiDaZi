# GongWeiDaZi · 工位搭子

**工位搭子（GongWeiDaZi）** 是一个**纯本地**的 Office AI 桌面工具：文档、表格、演示与 PDF 的处理和 AI 助手全部在你的电脑上完成——不需要登录、没有账号体系、不连任何业务服务器。

- 中文名：工位搭子
- 英文名：GongWeiDaZi
- 开源协议：Apache-2.0

## 它能做什么

- **工具箱**：数百项纯本地文件操作（PDF 合并/拆分/加密/压缩/转图、图片处理、格式转换、扫描件转 Word/Excel 等），不调用模型、不消耗 token。
- **项目工作区**：以项目为单位管理文件与目录，支持上传、拖拽、分组、排序、重命名、批量下载、版本历史与回滚。
- **Office 文件处理**：xlsx / docx / pptx / csv / pdf 等格式的预览、编辑、格式转换；旧版 `.doc/.xls/.ppt` 可转换为带 X 的格式。转换由随包的 LibreOffice 运行时完成，不依赖本机 Office。
- **COM 联动**：可检测并调用本机已安装的 Microsoft Office / WPS，用真实应用打开文件、在已打开的工作簿上执行操作，以及导出旧格式（`.doc/.xls/.ppt`）。
- **伴生 AI 小窗**：用 Office/WPS 打开文件后自动弹出置顶小窗，读取当前打开文件的内容快照，远程 AI 生成的代码可直接在已打开的文件上执行。
- **远程 AI 助手**：在「AI 设置」里填写任意 OpenAI 兼容接口（Base URL / API Key / 模型名），AI 助手直接请求该地址。不运行本地大模型，也不经过任何中转服务器。
- **多语言**：客户端内置简体中文 / English 两套 i18n 语言包，可在顶栏切换，不联网加载。
- **数据自持**：所有数据保存在本机数据目录，可随时导出/导入完整备份；没有云端同步、没有远程账号。

## 技术要求

| 依赖 | 版本 |
|---|---|
| Node.js | ≥ 22 |
| pnpm | 10.x |
| Rust | 1.80+（stable） |
| Windows | Windows 10/11 x64，WebView2 运行时 |

另需安装 Visual Studio Build Tools（C++ 桌面开发负载）用于编译 Tauri。

## 快速开始

```bash
pnpm install
```

### 1. 准备随包运行时（构建期，一次性）

这些运行时体积较大，**不纳入 Git**，构建安装包前需要先生成到 `apps/desktop/src-tauri/resources/`：

```bash
# 自包含 Python（office-service 侧车使用）
node apps/desktop/src-tauri/resources/office-service/scripts/setup-windows-runtime.mjs

# LibreOffice 转换运行时
node apps/desktop/src-tauri/resources/scripts/setup-office-runtime.mjs

# DSH（DeepSeek Harness）agent 运行时：自包含 Node + @deepseek-ai/dsh + 宿主桥插件
# （约 600 MB；插件产物必须先编，改完插件要重编）
pnpm build:plugins
node apps/desktop/src-tauri/resources/scripts/setup-dsh-runtime.mjs
```

> 如果下载失败，也可以手动把对应的运行时文件放进上述目录。

### 2. 开发

```bash
pnpm dev          # 启动前端（Vite，端口 1420）
pnpm tauri dev    # 启动 Tauri 桌面窗口
```

### 3. 构建桌面安装包

```bash
pnpm build:release 0.1.0
```

产物位于：

```
apps/desktop/src-tauri/target/release/bundle/nsis/GongWeiDaZi_0.1.0_x64-setup.exe
```

## 远程 AI 接口

应用不运行本地大模型，也不内置任何模型权重。AI 助手使用你在「AI 设置」里填写的
OpenAI 兼容接口：

1. 打开应用 →「AI 设置」；
2. 填写 Base URL（如 `https://api.deepseek.com/v1`）、API Key、对话模型名；
3. 如需读图，再填写一个支持视觉的模型名（如 `qwen-vl-max`）。

配置只保存在本机 localStorage；请求直接发往你填写的地址，不经过本应用的中转。

## 仓库结构

```
apps/desktop/                桌面客户端（React + Tauri）
  src/                       前端
  src-tauri/                 Rust 后端与随包资源
    src/                     Tauri commands、SQLite、Office 侧车
    resources/               构建期运行时（不纳管）
packages/shared/             共享类型与常量
packages/ui-shared/          主题与 antd 本地化
```

## 隐私

- 没有账号、登录、支付、积分、客服或云同步代码；
- 只有你在「AI 设置」里主动配置远程接口后，AI 请求才会发往该地址；
- 模型配置与项目数据只保存在本机。

## 许可证

[Apache-2.0](LICENSE)
