# Contributing

**English** | [简体中文](CONTRIBUTING.zh.md)

Thanks for helping GongWeiDaZi. Reading this first makes review much faster.

Questions, or want to talk through an idea first? Join our QQ group **1140277171**
([QR code](README.en.md#community)).

## 1. Code of conduct

By participating you agree to follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## 2. What to contribute

- Bug fixes (with minimal reproduction and environment)
- New toolbox operations or improvements to existing ones
- Chinese/English copy fixes and translations
- Documentation, screenshots and examples
- Performance, stability and accessibility improvements

**Out of scope**: features that conflict with the "local-only, Windows desktop" positioning
(cloud accounts, collaboration, online storage, cross-platform).

## 3. Development setup

See [docs/DEVELOPMENT.en.md](docs/DEVELOPMENT.en.md). Shortest path:

```bash
corepack enable
pnpm install
pnpm build:plugins
pnpm typecheck
pnpm tauri dev
```

Bundled runtimes (Python / LibreOffice / DSH / models) are large and not in git; generate them with
the setup scripts described in the development guide.

## 4. Issues

- Use the issue templates; one issue per problem.
- For bugs include: OS version, app version, steps, expected/actual and relevant logs
  (`<data_dir>/sidecar.log`, `dsh-home/dsh.stderr.log`).
- **Never** paste API keys, full customer data or screenshots containing private information.

## 5. Pull requests

1. Fork and branch from `main`: `feat/...`, `fix/...`, `docs/...`.
2. Keep changes focused; one concern per PR.
3. Before submitting:
   ```bash
   pnpm typecheck
   pnpm --filter @gongweidazi/desktop test
   cargo test -p sheetpilot-dsh-bridge --manifest-path apps/desktop/src-tauri/Cargo.toml
   ```
4. For UI copy, update **both** `apps/desktop/src/i18n/zh-CN.json` and `en-US.json` and show both
   languages in the PR.
5. If `packages/dsh-plugin-*` changed, rerun `pnpm build:plugins`.
6. In the PR description: what, why, how it was verified, screenshots for UI changes.

## 6. Conventions

- TypeScript strict; prefer pure functions and testable logic.
- The renderer never touches the filesystem directly; use Tauri commands.
- i18n: `t()` in components, `tr()` from `error.ts` in leaf modules; no hardcoded user-visible Chinese.
- Rust: commands live in `commands.rs`; make errors readable before returning them.
- Python sidecar: register new operations in `packages/shared/src/tools.ts` and add both language entries.
- Comments may be in Chinese, but public docs/README must stay in sync in both languages.

## 7. Commit messages

Conventional Commits style is recommended:

```text
feat: add PDF page-number tool
fix: refresh preview after companion edit
docs: add architecture diagram
chore: bump dependencies
```

## 8. Licensing

Contributions are licensed under **Apache-2.0** (see [LICENSE](LICENSE)). Only submit code you have
the right to contribute; code ported from other projects must state its origin and license in the PR.
