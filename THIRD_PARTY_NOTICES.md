# 第三方组件与许可证 / Third-Party Notices

> 本文件列出随项目**分发**或**构建期下载**的主要第三方组件。完整的依赖树与版本锁文件见
> `pnpm-lock.yaml`、`apps/desktop/src-tauri/Cargo.lock`、`apps/desktop/src-tauri/resources/office-service/requirements.txt`。
>
> This file lists the main third-party components **distributed with** or **downloaded at build time** by this project.
> Full dependency trees and locked versions live in the lock files listed above.

## 1. 应用框架 / Application framework

| 组件 / Component | 许可证 / License |
|---|---|
| Tauri, WRY, TAO | MIT / Apache-2.0 |
| React, React DOM | MIT |
| Ant Design, @ant-design/icons | MIT |
| i18next, react-i18next | MIT |
| CodeMirror 6 | MIT |
| Apache ECharts | Apache-2.0 |
| zod, dayjs | MIT |
| rusqlite, reqwest, serde, zip, tokio | MIT / Apache-2.0 |

## 2. AI 运行时 / AI runtime

| 组件 / Component | 许可证 / License | 说明 / Notes |
|---|---|---|
| @deepseek-ai/dsh and related packages | MIT | Downloaded by `resources/scripts/setup-dsh-runtime.mjs` |
| @deepseek-ai/libreoffice-kit, libreoffice-kit-win32-x64 | MPL-2.0 | Bundles a LibreOffice engine; see §4 |
| Node.js (bundled runtime) | MIT | Downloaded by the setup scripts |

## 3. 随包 Python 与依赖 / Bundled Python and dependencies

Python itself is distributed under the **Python Software Foundation License 2.0**.

| 包 / Package | 许可证 / License |
|---|---|
| openpyxl | MIT |
| pandas | BSD-3-Clause |
| python-dateutil | BSD-3-Clause / Apache-2.0 |
| pywin32 | PSF-2.0 |
| pyopenvba | MIT |
| python-docx, python-pptx | MIT |
| pikepdf (qpdf) | MPL-2.0 / Apache-2.0 |
| pypdfium2 (PDFium) | Apache-2.0 / BSD-3-Clause |
| pypdf | BSD-3-Clause |
| pdfplumber, pdfminer.six | MIT |
| segno | BSD-3-Clause |
| duckdb | MIT |
| numpy | BSD-3-Clause |
| Pillow | HPND |
| lxml | BSD-3-Clause |
| rapidocr-onnxruntime, rapid-table, rapid-layout | Apache-2.0 |
| onnxruntime | MIT |
| cryptography, cffi, packaging | Apache-2.0 / BSD / MIT |

**OCR / layout models**（`layout_table.onnx`、`ch_ppstructure_mobile_v2_SLANet.onnx`）来自
PaddleOCR / RapidOCR 生态，按 **Apache-2.0** 分发；模型文件**不入库**，由
`resources/scripts/setup-table-models.mjs` 下载。

## 4. LibreOffice 引擎 / LibreOffice engine

部分格式转换（Office → PDF、旧格式预览）使用随包的 LibreOffice 引擎，许可证为
**Mozilla Public License 2.0（MPL-2.0）**。

- LibreOffice 源码：https://www.libreoffice.org/about-us/source-code/
- MPL-2.0 文本：https://www.mozilla.org/en-US/MPL/2.0/
- 该项目**未修改** LibreOffice 源码；MPL-2.0 的源码公开义务通过上述上游链接满足。
- 如需自行构建/替换：见 `apps/desktop/src-tauri/resources/scripts/setup-office-runtime.mjs`。

## 5. 运行环境 / Runtime platform

| 组件 / Component | 说明 / Notes |
|---|---|
| Microsoft Edge WebView2 Runtime | 由 Windows 提供或随安装包引导安装，受 Microsoft 许可约束 / Provided by Windows or bootstrapped by the installer, subject to Microsoft terms |
| Microsoft Office / WPS Office | 仅在用户本机已安装时通过 COM 调用，不随项目分发 / Called via COM only when installed by the user; not redistributed |

## 6. 字体与图标 / Fonts and icons

项目**不内嵌**商业字体；i-canvas 的字体选项只是**字体名引用**（如 SimSun / Microsoft YaHei），
实际字体由用户系统提供。应用图标由项目作者创作。

The project **does not embed** commercial fonts. Font options in the i-canvas editor are
font-name references resolved by the user's system. The application icon is created by the
project authors.

---

如发现遗漏或错误的许可证声明，请提交 issue。 /
If you find a missing or incorrect license notice, please open an issue.
