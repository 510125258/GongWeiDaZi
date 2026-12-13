# GongWeiDaZi · 工位搭子

**English** | [简体中文](README.md)

> A **fully local** Office AI desktop app for Windows: work with Excel, Word, PPT, PDF and
> images, and use an AI assistant without uploading files — no account, no cloud service.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078D4.svg)](#requirements)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB.svg)](https://tauri.app/)
[![i18n](https://img.shields.io/badge/i18n-English%20%2F%20中文-success.svg)](#languages)
[![Release](https://img.shields.io/github/v/release/510125258/GongWeiDaZi?display_name=tag&sort=semver)](https://github.com/510125258/GongWeiDaZi/releases)

---

## Contents

- [Why GongWeiDaZi](#why-gongweidazi)
- [Screenshots](#screenshots)
- [Features](#features)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [Run from source](#run-from-source)
- [Build & release](#build--release)
- [Privacy & security](#privacy--security)
- [Repository layout](#repository-layout)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [Community](#community)
- [License](#license)

## Why GongWeiDaZi

Day-to-day spreadsheet cleanup, format conversion and batch work means jumping between a dozen
tools and websites; asking an AI for help usually means uploading your files somewhere else.
GongWeiDaZi combines both into one **local desktop workspace**:

- **Toolbox** — 227 local file operations that never call a model and cost no tokens.
- **Project workspace** — files, folders, version history and AI outputs in one place.
- **AI assistant** — connect any OpenAI-compatible endpoint; the agent runs on
  [DSH](https://github.com/deepseek-ai/deepseek-harness), reads/writes the workspace, runs Python
  and produces reports and documents.
- **Companion window** — a always-on-top mini window while Excel / WPS has a file open; the AI edits
  **the file you currently have open**.
- **Bilingual** — UI, language packs and AI reply language switch between Chinese and English.

## Screenshots

| Toolbox — 227 local operations | Project workspace — files, preview, AI |
|---|---|
| ![Toolbox](docs/images/toolbox.png) | ![Workspace](docs/images/workspace.png) |

| Human-in-the-loop checkpoints (theme gallery) | Companion — edit the open Office file |
|---|---|
| ![Theme gallery](docs/images/theme-gallery.png) | ![Companion](docs/images/companion.png) |

## Features

| Area | What it does |
|---|---|
| Toolbox | PDF merge/split/encrypt/compress/to-images/forms, image tools, Office format conversion, scanned document to Word/Excel, batch extraction — 227 tools |
| Projects | Tree, drag-and-drop upload, groups, sorting, batch download, preview for xlsx/docx/pptx/pdf/images/code, version history and rollback |
| Reports | AI follows a content → format → theme flow and produces HTML / Excel / Word / PPT / PDF with consistent numbers |
| Office integration | Drives installed Microsoft Office / WPS via COM: open the real app, read the open file, run Python / VBA in place, export legacy formats |
| Companion | Reads the open document, edits it in place, saves automatically, keeps a version, and refreshes the main preview live |
| AI runtime | DSH agent with file/terminal/Office skills; model requests go straight to your endpoint |
| Languages | Simplified Chinese / English; AI replies follow the UI language unless you ask otherwise |
| Data ownership | Everything lives in local SQLite + a data directory; full export/import |

## Architecture

![Architecture](docs/images/architecture.png)

```mermaid
flowchart LR
  subgraph UI["React UI (WebView2)"]
    A1[Toolbox]
    A2[Project workspace]
    A3[AI panel]
    A4[Companion window]
  end

  subgraph Core["Tauri / Rust"]
    B1[Command layer<br/>fs / db / sidecar / dsh / print_pdf]
    B2[(SQLite<br/>client.db)]
    B3[File versions<br/>file-versions]
  end

  subgraph Engines["Local engines"]
    C1[Python sidecar<br/>office-service]
    C2[LibreOffice<br/>office-runtime]
    C3[DSH runtime<br/>Node + agent]
    C4[COM<br/>Office / WPS]
  end

  D[User's OpenAI-compatible endpoint]

  UI --> Core
  Core --> B2
  Core --> B3
  Core --> C1
  Core --> C3
  C1 --> C2
  C1 --> C4
  C3 -->|tool calls / events| Core
  C3 --> D
```

- The **frontend** only talks to local capabilities through Tauri commands/events.
- The **Rust command layer** owns SQLite, files, the Python sidecar, DSH processes, PDF printing and windows.
- The **Python sidecar** handles Office processing, format conversion, COM, OCR/table recognition;
  the **LibreOffice runtime** handles Office → PDF and legacy formats.
- The **DSH runtime** runs the agent: the model reads/writes the workspace and runs scripts through tools;
  tool calls return to the client through the host bridge.
- Model requests go **directly from your client** to the endpoint you configure.

See [Architecture](docs/ARCHITECTURE.en.md) for diagrams, the data model, AI turn sequencing and
security boundaries.

## Quick start

### Requirements

- **Windows 10 / 11 x64** (COM integration, WPS, the `windows` crate and bundled engines are
  Windows-only)
- Microsoft Edge **WebView2 Runtime** (preinstalled on Windows 11; the installer bootstraps it on Windows 10)
- Optional: Microsoft Office or WPS (needed only for "open in the real app" and the companion window)

### Install (end users)

1. Download `GongWeiDaZi_<version>_x64-setup.exe` from either channel:
   - **GitHub**: [Releases](https://github.com/510125258/GongWeiDaZi/releases)
   - **Gitee**: [Releases](https://gitee.com/i510125258/gong-wei-da-zi/releases) (direct installer link points to
     GitHub; the page also lists the SHA-256 checksum)
2. Install and launch, then open **Settings → AI Settings** and fill in any OpenAI-compatible endpoint:
   `Base URL` (e.g. `https://api.deepseek.com/v1`), `API Key`, model name.
3. Use the **Toolbox** directly, or create a project and hand files to the AI.

> The installer is not code-signed, so Windows SmartScreen may warn about an unknown publisher.
> Choose **More info → Run anyway**.

## Run from source

```bash
# 0. Requirements: Node 22+, pnpm 10, Rust stable (1.90+ recommended), Git
corepack enable
pnpm install

# 1. Prepare bundled runtimes (one-time build inputs, not in git)
node apps/desktop/src-tauri/resources/office-service/scripts/setup-windows-runtime.mjs
node apps/desktop/src-tauri/resources/scripts/setup-office-runtime.mjs
node apps/desktop/src-tauri/resources/scripts/setup-table-models.mjs --dev
pnpm build:plugins
node apps/desktop/src-tauri/resources/scripts/setup-dsh-runtime.mjs

# 2. Start
pnpm dev          # frontend only (Vite, port 1420)
pnpm tauri dev    # full desktop app (recommended)
```

See [Development](docs/DEVELOPMENT.en.md) for environment details, runtime notes, troubleshooting
and testing.

## Build & release

```bash
pnpm build:release
# output: apps/desktop/src-tauri/target/release/bundle/nsis/*.exe
```

The release build compiles plugins, prunes bundled resources, then lets Tauri produce the NSIS
installer. Size, signing, versioning and the release checklist are in
[Build & Release](docs/BUILD.en.md).

## Privacy & security

- **No file upload**: files stay on your machine; AI requests go directly to your endpoint.
- **No telemetry**: no analytics, no crash reporting, no accounts.
- **API key**: stored only in the local WebView `localStorage` and passed to the DSH child process
  through an environment variable — never written into the DSH plaintext patch file.
- **Sandbox & approvals**: DSH runs with `workspace-write` on the session workspace; privileged
  actions require explicit user approval.
- **Your data**: SQLite, project files and versions live in the local data directory and can be
  exported from Settings.

See [SECURITY.en.md](SECURITY.en.md) for the security policy and how to report a vulnerability.

## Repository layout

```text
apps/desktop/
  src/                    React frontend (pages, components, i18n, agent-runner)
  src-tauri/
    src/                  Tauri command layer (SQLite, fs, sidecar, dsh, print_pdf)
    dsh-bridge/           DSH host bridge (Rust crate with bundled skills)
    resources/            Bundled runtimes (generated at build time, not in git)
packages/
  shared/                 Shared types, report themes, tool catalog
  dsh-plugin-host-bridge/ DSH host bridge plugin (TypeScript)
  dsh-plugin-model-tiers/ DSH model-tier plugin (TypeScript)
docs/                     Architecture, design, development, build and screenshots
```

## Documentation

- [Architecture](docs/ARCHITECTURE.en.md) ([中文](docs/ARCHITECTURE.zh.md))
- [Design](docs/DESIGN.en.md) ([中文](docs/DESIGN.zh.md))
- [Development](docs/DEVELOPMENT.en.md) ([中文](docs/DEVELOPMENT.zh.md))
- [Build & Release](docs/BUILD.en.md) ([中文](docs/BUILD.zh.md))
- [Contributing](CONTRIBUTING.en.md) ([中文](CONTRIBUTING.zh.md))
- [Security](SECURITY.en.md) ([中文](SECURITY.zh.md))
- [Changelog](CHANGELOG.md)

## Contributing

Issues and PRs are welcome. Please read [CONTRIBUTING.en.md](CONTRIBUTING.en.md) first and follow
the [Code of Conduct](CODE_OF_CONDUCT.md).

## Community

Scan to join our QQ group (group ID: **1140277171**) — ask questions, share tips, or discuss an
idea before opening a PR.

<p align="center">
  <img src="docs/images/qq-group.png" alt="GongWeiDaZi QQ group QR code" width="300">
</p>

## License

Code is released under the **Apache License 2.0** — see [LICENSE](LICENSE). The name and logo are
not covered by the license; see [NOTICE](NOTICE). Third-party components and licenses are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
