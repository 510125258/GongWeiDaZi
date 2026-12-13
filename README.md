# 工位搭子 · GongWeiDaZi

[English](README.en.md) | **简体中文**

> 一个**纯本地**的 Office AI 桌面工具：Excel / Word / PPT / PDF / 图片的处理和 AI 助手全部在
> 你自己的电脑上完成——不需要登录、没有账号体系、不连任何业务服务器。

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4.svg)](#系统要求)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB.svg)](https://tauri.app/)
[![i18n](https://img.shields.io/badge/i18n-中文%20%2F%20English-success.svg)](#多语言)
[![Release](https://img.shields.io/github/v/release/510125258/GongWeiDaZi?display_name=tag&sort=semver)](https://github.com/510125258/GongWeiDaZi/releases)

---

## 目录

- [它解决什么问题](#它解决什么问题)
- [界面](#界面)
- [功能一览](#功能一览)
- [架构](#架构)
- [快速开始](#快速开始)
- [从源码运行](#从源码运行)
- [打包发布](#打包发布)
- [隐私与安全](#隐私与安全)
- [项目结构](#项目结构)
- [文档](#文档)
- [参与贡献](#参与贡献)
- [交流群](#交流群)
- [许可证](#许可证)

## 它解决什么问题

日常的表格整理、格式转换、批量处理，往往要在十几个工具和网页之间来回倒腾；想让 AI 帮忙，
又得把文件上传到别人的服务器。工位搭子把这两件事合成一个**本地桌面工作台**：

- **工具箱**：227 项纯本地文件操作，不调用模型、不消耗 token。
- **项目工作区**：以项目为单位管理文件、目录、版本历史和 AI 产出。
- **AI 助手**：接任意 OpenAI 兼容接口，通过 [DSH](https://github.com/deepseek-ai/deepseek-harness)
  在真实工作区里读写文件、跑 Python、生成报表与文档。
- **伴随窗**：用 Excel / WPS 打开文件时弹出置顶小窗，AI 直接改你**此刻打开的那一份**。
- **中英双语**：界面、语言包、AI 回复语言都跟随切换。

## 界面

| 工具箱：227 项本地操作 | 项目工作台：文件、预览与 AI |
|---|---|
| ![工具箱](docs/images/toolbox.png) | ![项目工作台](docs/images/workspace.png) |

| 关键节点让用户拍板（主题画廊） | 伴随窗：直接改已打开的 Office 文件 |
|---|---|
| ![报表主题](docs/images/theme-gallery.png) | ![伴随窗](docs/images/companion.png) |

## 功能一览

| 模块 | 说明 |
|---|---|
| 工具箱 | PDF 合并/拆分/加密/压缩/转图/表单、图片处理、Office 格式转换、扫描件转 Word/Excel、批量提取等 227 项 |
| 项目工作区 | 目录树、拖拽上传、分组、排序、批量下载、文件预览（xlsx/docx/pptx/pdf/图片/代码）、版本历史与回滚 |
| 报表 | AI 按「内容 → 格式 → 主题」流程出稿，一次产出 HTML / Excel / Word / PPT / PDF；数字逐项对齐 |
| Office 联动 | 调用本机 Microsoft Office / WPS：真实打开、读取当前文件、就地执行 Python / VBA、导出旧格式 |
| 伴随窗 | 读取当前打开文档的结构与内容；AI 修改后自动保存、留版本、主窗预览实时刷新 |
| AI 底座 | DSH agent 运行时，自带文件/终端/Office 技能；模型请求直连用户配置的接口 |
| 多语言 | 简体中文 / English；AI 回复默认跟随界面语言，可在提示词里指定 |
| 数据自持 | 全部数据在本机 SQLite + 数据目录，可完整导出/导入 |

## 架构

![架构图](docs/images/architecture.png)

```mermaid
flowchart LR
  subgraph UI["React 前端（WebView2）"]
    A1[工具箱]
    A2[项目工作区]
    A3[AI 面板]
    A4[伴随窗]
  end

  subgraph Core["Tauri / Rust"]
    B1[命令层<br/>fs / db / sidecar / dsh / print_pdf]
    B2[(SQLite<br/>client.db)]
    B3[文件版本<br/>file-versions]
  end

  subgraph Engines["本地引擎"]
    C1[Python sidecar<br/>office-service]
    C2[LibreOffice<br/>office-runtime]
    C3[DSH 运行时<br/>Node + agent]
    C4[COM<br/>Office / WPS]
  end

  D[用户配置的<br/>OpenAI 兼容接口]

  UI --> Core
  Core --> B2
  Core --> B3
  Core --> C1
  Core --> C3
  C1 --> C2
  C1 --> C4
  C3 -->|工具调用/事件| Core
  C3 --> D
```

- **前端**只通过 Tauri 命令与事件访问本地能力；不直接碰文件系统。
- **Rust 命令层**管理 SQLite、文件、Python sidecar 生命周期、DSH 进程、PDF 打印与窗口。
- **Python sidecar** 负责 Office 处理、格式转换、COM 调用、OCR/表格识别；**LibreOffice 运行时**负责
  Office → PDF 与旧格式转换。
- **DSH 运行时**跑 agent：模型通过工具读写工作区、执行脚本、生成交付物；工具调用经宿主桥回到客户端执行。
- 模型请求**由用户的客户端直连**用户配置的接口（不经过任何中转）。

更完整的架构、数据模型、AI 回合时序与安全边界见
[架构文档](docs/ARCHITECTURE.zh.md) / [Architecture](docs/ARCHITECTURE.en.md)。

## 快速开始

### 系统要求

- **Windows 10 / 11 x64**（COM 联动、WPS、`windows` crate 与随包引擎均以 Windows 为唯一目标）
- Microsoft Edge **WebView2 Runtime**（Windows 11 自带；Windows 10 由安装包引导安装）
- 可选：Microsoft Office 或 WPS（仅「用真实应用打开 / 伴随窗」需要）

### 安装（普通用户）

1. 从下方任一渠道下载 `GongWeiDaZi_<version>_x64-setup.exe`：
   - **GitHub**：[Releases](https://github.com/510125258/GongWeiDaZi/releases)
   - **Gitee**：[发行版](https://gitee.com/i510125258/gong-wei-da-zi/releases)（安装包直链指向 GitHub，页面同时提供 SHA-256 校验值）
2. 安装并启动，在「设置 → AI 设置」里填写任意 OpenAI 兼容接口：
   `Base URL`（如 `https://api.deepseek.com/v1`）、`API Key`、模型名。
3. 打开「工具箱」直接处理文件，或在「项目」里新建项目交给 AI。

> 安装包未做代码签名，Windows SmartScreen 可能提示「未知发布者」；可选择「更多信息 → 仍要运行」。

## 从源码运行

```bash
# 0. 环境：Node 22+、pnpm 10、Rust stable（建议 1.90+）、Git
corepack enable
pnpm install

# 1. 准备随包运行时（构建期一次性，体积较大，不入库）
node apps/desktop/src-tauri/resources/office-service/scripts/setup-windows-runtime.mjs
node apps/desktop/src-tauri/resources/scripts/setup-office-runtime.mjs
node apps/desktop/src-tauri/resources/scripts/setup-table-models.mjs --dev
pnpm build:plugins
node apps/desktop/src-tauri/resources/scripts/setup-dsh-runtime.mjs

# 2. 启动
pnpm dev          # 只起前端（Vite，端口 1420）
pnpm tauri dev    # 起完整桌面应用（推荐）
```

详细的环境要求、运行时说明、常见问题与测试方式见
[开发指南](docs/DEVELOPMENT.zh.md) / [Development](docs/DEVELOPMENT.en.md)。

## 打包发布

```bash
pnpm build:release
# 产物：apps/desktop/src-tauri/target/release/bundle/nsis/*.exe
```

打包会先编译插件、清理随包资源，再由 Tauri 生成 NSIS 安装包。资源体积、签名、版本号与发布
检查清单见 [打包文档](docs/BUILD.zh.md) / [Build & Release](docs/BUILD.en.md)。

## 隐私与安全

- **不上传文件**：文件只在本机处理；AI 请求由客户端直连你配置的接口。
- **无遥测**：没有埋点、没有崩溃上报、没有账号体系。
- **密钥**：API Key 仅保存在本机 WebView 的 `localStorage`，启动 DSH 时通过子进程环境变量传入，
  不写入 DSH 的明文 patch 文件。
- **沙箱与审批**：DSH 默认工作在会话工作区的 `workspace-write` 权限；越权操作需用户在弹窗中批准。
- **数据自持**：SQLite、项目文件、版本历史都在本机数据目录，可在设置里完整导出。

安全策略与漏洞报告方式见 [SECURITY.zh.md](SECURITY.zh.md) / [SECURITY.en.md](SECURITY.en.md)。

## 项目结构

```text
apps/desktop/
  src/                    React 前端（页面、组件、i18n、agent-runner）
  src-tauri/
    src/                  Tauri 命令层（SQLite、fs、sidecar、dsh、print_pdf）
    dsh-bridge/           DSH 宿主桥（Rust crate，含内置技能）
    resources/            随包运行时（构建期生成，不入库）
packages/
  shared/                 共享类型、主题、工具目录
  dsh-plugin-host-bridge/ DSH 宿主桥插件（TypeScript）
  dsh-plugin-model-tiers/ DSH 模型档位插件（TypeScript）
docs/                     架构、设计、开发、打包与截图
```

## 文档

- [架构 / Architecture](docs/ARCHITECTURE.zh.md)（[English](docs/ARCHITECTURE.en.md)）
- [设计 / Design](docs/DESIGN.zh.md)（[English](docs/DESIGN.en.md)）
- [开发 / Development](docs/DEVELOPMENT.zh.md)（[English](docs/DEVELOPMENT.en.md)）
- [打包 / Build & Release](docs/BUILD.zh.md)（[English](docs/BUILD.en.md)）
- [贡献 / Contributing](CONTRIBUTING.zh.md)（[English](CONTRIBUTING.en.md)）
- [安全 / Security](SECURITY.zh.md)（[English](SECURITY.en.md)）
- [变更日志 / Changelog](CHANGELOG.md)

## 参与贡献

欢迎 issue 与 PR。提交前请先读 [CONTRIBUTING.zh.md](CONTRIBUTING.zh.md)（英文：
[CONTRIBUTING.en.md](CONTRIBUTING.en.md)），并遵守
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

## 交流群

扫码加入 QQ 群（群号：**1140277171**），反馈问题、交流用法，或先聊聊你的方案。

<p align="center">
  <img src="docs/images/qq-group.png" alt="工位搭子 QQ 群二维码" width="300">
</p>

## 许可证

代码以 **Apache License 2.0** 发布，见 [LICENSE](LICENSE)。名称与图标不在许可证授权范围内，
见 [NOTICE](NOTICE)。随包/构建期下载的第三方组件与许可证见
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
