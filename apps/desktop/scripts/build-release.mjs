#!/usr/bin/env node
/**
 * 用 `tauri build --config` 在构建时覆盖版本号——不改动 tauri.conf.json / Cargo.toml / package.json。
 *
 * 用法：
 *   pnpm build:release            # 用 tauri.conf.json 当前版本
 *   node scripts/build-release.mjs 0.3.0   # 覆盖版本 0.3.0 构建
 *   pnpm build:release 0.3.0
 *
 * 背景：`pnpm bump` 会同步三处版本号（提交仓库）。打包只是产安装包，不该改配置文件——
 * 用 --config 临时合并 `{version: X}` 到 tauri 配置，产物名与运行时 getVersion() 都取覆盖后的版本。
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// 不给参数时用 tauri.conf.json 里的当前版本（`pnpm build:release` 直接可用）；
// 给了参数则按参数覆盖构建（不改配置文件）。
const version =
  process.argv[2] ?? JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')).version;

if (!version || !/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(version)) {
  console.error('用法: node scripts/build-release.mjs <版本号>，如 0.3.0 / 0.3.0-rc1');
  process.exit(1);
}

// 临时配置文件：传文件路径给 --config，避免命令行 JSON 引号在 Windows 被吞
const tmp = join(root, '.release-config.json');
writeFileSync(tmp, JSON.stringify({ version }, null, 2));

console.log(`▶ 构建版本 ${version}（--config 覆盖，不修改 tauri.conf.json/Cargo.toml/package.json）`);
// 先清随包资源里的开发期残留（__pycache__ / source map / README）——纯占安装包体积，运行时用不到
spawnSync(process.execPath, [join(root, 'scripts', 'prune-resources.mjs')], { stdio: 'inherit' });

const r = spawnSync('pnpm', ['tauri', 'build', '--config', tmp], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
try { unlinkSync(tmp); } catch { /* ignore */ }

if (r.status !== 0) {
  console.error(`✗ 构建失败（exit ${r.status}）`);
  process.exit(r.status ?? 1);
}
console.log(`✓ 完成：${join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis', `GongWeiDaZi_${version}_x64-setup.exe`)}`);
