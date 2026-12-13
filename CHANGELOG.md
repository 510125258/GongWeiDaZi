# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### 中文

- 暂无。

### English

- Nothing yet.

## [0.1.0] - 2026-12-13

### 中文

**新增**

- 纯本地桌面工作台：工具箱（227 项本地操作）、项目工作区、文件预览、版本历史与回滚。
- DSH（DeepSeek Harness）AI 底座：主面板与伴随窗共用同一套 agent 编排；确认弹窗、
  主题画廊（96 套）、按任务授权、`present` 交付物落地。
- 伴随窗：直接读取/修改用户当前用 Excel / WPS 打开的文件，自动保存、留版本、主窗预览实时刷新。
- 报表流程：内容 → 格式（HTML/Excel/Word/PPT/PDF）→ 主题，数字一次算准、多格式逐项对齐。
- 中英双语：界面、语言包、AI 回复语言；两个语言包各 4776 条并保持键对齐。
- 随包运行时：Python + office-service、LibreOffice 引擎、Node 24 + DSH、OCR/表格模型。

**已知限制**

- 仅支持 Windows 10/11 x64。
- 安装包未签名，SmartScreen 可能提示未知发布者。
- 运行期后端错误（Rust/Python）仍以中文为主，后续将改为错误码 + 前端文案。
- 随包运行时约 1.4 GB，首次构建需下载较长。

### English

**Added**

- Local-only desktop workspace: toolbox (227 local operations), project workspace, preview,
  version history and rollback.
- DSH (DeepSeek Harness) AI runtime shared by the main panel and the companion window; confirm
  dialogs, a 96-theme gallery, task-scoped approvals and `present`-based deliverables.
- Companion window: reads and edits the file the user has open in Excel / WPS, saves automatically,
  keeps versions and refreshes the main preview live.
- Report flow: content → formats (HTML/Excel/Word/PPT/PDF) → theme, with numbers computed once and
  aligned across formats.
- Chinese/English UI, catalogs and AI reply language; both catalogs have 4776 keys and match exactly.
- Bundled runtimes: Python + office-service, LibreOffice engine, Node 24 + DSH, OCR/table models.

**Known limitations**

- Windows 10/11 x64 only.
- The installer is unsigned; SmartScreen may warn about an unknown publisher.
- Backend runtime errors (Rust/Python) are still mostly Chinese; they will move to error codes plus
  frontend copy.
- Bundled runtimes are about 1.4 GB; the first build takes a while to download.
