## What changed

<!-- One or two sentences. Link the issue if there is one. -->

## Why

<!-- The user problem or technical reason. -->

## How verified

- [ ] `pnpm typecheck`
- [ ] `pnpm test`
- [ ] `cargo test -p sheetpilot-dsh-bridge --manifest-path apps/desktop/src-tauri/Cargo.toml`
- [ ] Manual check (describe):

## Screenshots / recordings

<!-- Required for UI changes. -->

## Checklist

- [ ] UI strings added to **both** `zh-CN.json` and `en-US.json`
- [ ] No API keys, tokens or private data in code/logs/screenshots
- [ ] `pnpm build:plugins` run if `packages/dsh-plugin-*` changed
- [ ] Docs updated (README / docs) when behavior changes
