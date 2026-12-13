#!/usr/bin/env node
/**
 * 一键同步桌面客户端版本号到三处：tauri.conf.json / Cargo.toml / package.json。
 * 用法：
 *   node scripts/bump-version.mjs            # patch +1（0.1.0 → 0.1.1）
 *   node scripts/bump-version.mjs 0.2.0      # 指定版本
 *   node scripts/bump-version.mjs --minor    # minor +1（0.1.0 → 0.2.0）
 *   node scripts/bump-version.mjs --major    # major +1（0.1.0 → 1.0.0）
 *
 * 版本号一致性关键：NSIS 产物名、运行时 getVersion()、admin 上传的版本行三者必须一致。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function readJson(p) {
  return JSON.parse(readFileSync(join(root, p), 'utf8'));
}
function writeJson(p, obj) {
  writeFileSync(join(root, p), `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

function bump(v, mode, explicit) {
  if (explicit) {
    if (!/^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9][A-Za-z0-9.]*)?$/.test(explicit)) {
      console.error(`非法版本号：${explicit}（应为 0.1.0 / 0.1.0-beta.1）`);
      process.exit(1);
    }
    return explicit;
  }
  const m = v.match(/^(\d+)\.(\d+)\.(\d+)(.*)$/);
  if (!m) {
    console.error(`无法解析当前版本：${v}`);
    process.exit(1);
  }
  const [, maj, min, pat, suffix] = m;
  if (mode === 'major') return `${Number(maj) + 1}.0.0${suffix}`;
  if (mode === 'minor') return `${maj}.${Number(min) + 1}.0${suffix}`;
  return `${maj}.${min}.${Number(pat) + 1}${suffix}`;
}

const args = process.argv.slice(2);
const explicit = args.find((a) => /^[0-9]/.test(a));
const mode = args.includes('--major') ? 'major' : args.includes('--minor') ? 'minor' : 'patch';

const tauriConf = readJson('src-tauri/tauri.conf.json');
const pkg = readJson('package.json');
const cargo = readFileSync(join(root, 'src-tauri/Cargo.toml'), 'utf8');

const next = bump(tauriConf.version, mode, explicit);
tauriConf.version = next;
writeJson('src-tauri/tauri.conf.json', tauriConf);

pkg.version = next;
writeJson('package.json', pkg);

const cargoNext = cargo.replace(/^version = "([^"]+)"/m, `version = "${next}"`);
if (!cargoNext.includes(`version = "${next}"`)) {
  console.error('Cargo.toml 未找到 version 字段，请手动修改');
  process.exit(1);
}
writeFileSync(join(root, 'src-tauri/Cargo.toml'), cargoNext, 'utf8');

console.log(`版本已同步为 ${next}（tauri.conf.json / Cargo.toml / package.json）`);
