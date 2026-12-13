# Development

**English** | [简体中文](DEVELOPMENT.zh.md)

## 1. Requirements

| Dependency | Version | Notes |
|---|---|---|
| Windows | 10 / 11 x64 | The only supported target |
| Node.js | **22 or 24** (`.nvmrc` is 22) | Vite / Tauri CLI / tests |
| pnpm | **10.x** (repo declares 10.30.3) | `corepack enable` |
| Rust | stable, **1.90+** recommended | Tested with 1.96.1; MSVC or GNU toolchain |
| Git | Any recent version | |
| WebView2 | Preinstalled or installed | Preinstalled on Windows 11 |
| Office / WPS | Optional | Needed only for COM / companion / real open |

> The build is verified with `x86_64-pc-windows-gnu`. With MSVC, install "Desktop development with
> C++" and the Windows SDK.

## 2. First install

```bash
corepack enable
pnpm install
```

The repository is a pnpm workspace (`apps/*`, `packages/*`). If symlinks still point at an old path,
run `CI=true pnpm install` to rebuild them.

## 3. Bundled runtimes (build inputs, not in git)

These directories are large and **not committed**; generate them locally first:

```bash
# 1) Bundled Python (office-service sidecar)
node apps/desktop/src-tauri/resources/office-service/scripts/setup-windows-runtime.mjs

# 2) LibreOffice engine (Office → PDF, legacy formats)
node apps/desktop/src-tauri/resources/scripts/setup-office-runtime.mjs

# 3) OCR / table models (scans to Word/Excel)
node apps/desktop/src-tauri/resources/scripts/setup-table-models.mjs --dev

# 4) DSH plugin builds + runtime (Node 24 + @deepseek-ai/dsh)
pnpm build:plugins
node apps/desktop/src-tauri/resources/scripts/setup-dsh-runtime.mjs
```

Notes:

- `setup-table-models.mjs --dev` also syncs models into
  `src-tauri/target/debug/office-service` (the dev sidecar reads that copy).
- The DSH runtime is ~600 MB; the first run downloads Node and npm packages. Use
  `npm_config_registry=https://registry.npmmirror.com` for a faster mirror.
- Optional env vars: `DSH_VERSION` (default `0.2.0-rc.2`), `NODE_VERSION` (default `24.21.0`),
  `DSH_NODE_SRC` (reuse an existing Node directory and skip the download).

## 4. Commands

```bash
pnpm dev            # frontend only (Vite, http://localhost:1420)
pnpm tauri dev      # full desktop app (recommended)
pnpm typecheck      # TypeScript checks for shared + desktop
pnpm test           # vitest (shared + desktop)
pnpm build          # frontend build
pnpm build:release  # NSIS installer
```

### 4.1 Debugging

- **DevTools**: right-click → Inspect in dev, or enable CDP:
  ```bash
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9222' pnpm tauri dev
  ```
  Then connect to `http://127.0.0.1:9222`.
- **Logs**:
  - Tauri/Vite: the `tauri-dev.log` you redirect the command to
  - sidecar: `<data_dir>/sidecar.log`
  - DSH: `<data_dir>/dsh-home/dsh.stderr.log`
  - crashes: `<data_dir>/crash.log`
- **Data directory** (default): `%APPDATA%\com.gongweidazi.desktop`; movable in Settings.

## 5. Tests

```bash
pnpm test
# or per package
pnpm --filter @gongweidazi/desktop test
pnpm --filter @gongweidazi/shared test
```

- Tests require **Node 22+** (Vitest 5 uses `Map.groupBy`; Node 20 fails immediately).
- `vitest.base.ts` at the repo root is shared config; new packages extend it.
- Pure-logic tests do not need Tauri/the browser; React tests use jsdom.

## 6. Code layout and conventions

- **Frontend**: `apps/desktop/src`
  - `components/` shared components and editors; `pages/` pages; `lib/` pure logic and orchestration.
  - `agent-runner.ts` orchestrates AI turns; `dsh.ts` is the DSH client.
- **Rust**: `apps/desktop/src-tauri/src`; commands live in `commands.rs`.
- **Sidecar**: `resources/office-service/office_service`; local HTTP + file processing.
- **i18n**: both catalogs must match key for key. Add new strings to `zh-CN.json` and `en-US.json`
  together; use `t()` in components and `tr()` from `error.ts` in leaf modules.
- **Reports/canvas**: data and rendering are separate; report themes only change colors.

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| `pnpm tauri dev` says port 1420 is in use | Kill stale vite/node processes; ensure no old dev run |
| `Blocking waiting for file lock` | Another cargo/tauri build is running; stop it |
| `[dsh] 随包运行时没装 → 走 dev 那套` | Run `setup-dsh-runtime.mjs`; dev needs Node 24 on PATH |
| DSH `session "…" already exists` | Fixed (session ids carry a process generation); report if seen |
| Model calls fail | Check Base URL / Key / model in AI Settings; verify OpenAI compatibility |
| Companion does not open | Ensure the file is open in real Excel/WPS; check COM is not blocked |
| Scans to Word/Excel fail | Re-run `setup-table-models.mjs --dev` |
| Installer too large / resource errors | See [BUILD.en.md](BUILD.en.md) |

## 8. Before submitting

```bash
pnpm typecheck
pnpm --filter @gongweidazi/desktop test
cargo test -p sheetpilot-dsh-bridge --manifest-path apps/desktop/src-tauri/Cargo.toml
```

When adding i18n, verify both catalogs have the same key count; when adding a tool, add its name and
description in both languages.
