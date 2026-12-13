# 桌面客户端随包运行时

这里只放**构建期输入**，都不入库（见根 `.gitignore`）。

## `python-win-x64/`

自包含 CPython（embeddable 包 + `requirements.txt` 那几件），由
`../office-service/scripts/setup-windows-runtime.mjs` 生成。

## 从前这里还有 `officecli-windows-x64.exe`

那个 32 MB 的 Go 单二进制是**旧预览引擎**（`render-html` 走它出 HTML）。
2026-10-01 第 5 期换引擎之后客户端不再用它，已删。

- 预览：docx/xlsx/pptx/csv/tsv 由前端 **`@silurus/ooxml`**（Rust/WASM）只读渲染，不经过本目录的任何引擎；
- 格式转换：独立 `../office-runtime/`（随包 LibreOffice），不依赖本机 Office/WPS。

⚠️ `promo/` 那边**还留着**一份冻结的旧引擎（含 officecli），见 `promo/engine/bin/`——
那是它自己的构建输入，与这里无关。
