#!/usr/bin/env node
/**
 * 打包前清一遍随包资源里的「开发期残留 / 非运行时文件」——它们只是把安装包撑大，
 * 运行时一条都用不到：
 *
 *   - `__pycache__/`：随包 Python 在自己机器上会按需重新生成，打进去那份纯属白占（约 74 MB）
 *   - `office-runtime/**` 里的 `*.map`（source map）
 *
 * ⚠️ **不碰 `.ts` / `.md`**：有些包的文档/TS 源会在运行时被 `readFileSync` 读。
 * ⚠️ **不碰任何 `.js` / `.wasm` / `.exe` / `.pyd` / `.onnx`**：那些是运行时要用的。
 * ⚠️ **测试目录默认不删**（`test/`、`tests/`、`__tests__/`、`*.test.js`）：收益小，删了不好还原。
 *    真要清就设 `PRUNE_RUNTIME_TESTS=1`。
 *
 * 用法：node scripts/prune-resources.mjs [--dry]
 *   SKIP_RESOURCE_PRUNE=1 可整条跳过（排查"是不是我删多了"时用）。
 *   由 `pnpm build:release` 自动调用；手动跑 `pnpm tauri build` 的话记得先跑一次它。
 */
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const RESOURCES = join(root, 'src-tauri', 'resources');
const dry = process.argv.includes('--dry');

if (process.env.SKIP_RESOURCE_PRUNE === '1') {
  console.log('⏭  SKIP_RESOURCE_PRUNE=1，跳过资源清理');
  process.exit(0);
}

const TEST_DIRS = new Set(['test', 'tests', '__tests__', '__mocks__']);
const TEST_FILE = /\.(test|spec)\.[cm]?js$/;
const DROP_FILE = /\.map$/i;
const PRUNE_TESTS = process.env.PRUNE_RUNTIME_TESTS === '1';

const removed = [];

function walk(dir, inDsh) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === '__pycache__') { removed.push([p, du(p), 'pycache']); continue; }
      if (inDsh && PRUNE_TESTS && TEST_DIRS.has(e.name)) { removed.push([p, du(p), 'test-dir']); continue; }
      walk(p, inDsh);
    } else if (inDsh && (DROP_FILE.test(e.name) || (PRUNE_TESTS && TEST_FILE.test(e.name)))) {
      removed.push([p, size(p), 'file']);
    }
  }
}

function size(p) { try { return statSync(p).size; } catch { return 0; } }
function du(p) {
  let total = 0;
  for (const e of readdirSync(p, { withFileTypes: true })) {
    const q = join(p, e.name);
    if (e.isDirectory()) total += du(q);
    else total += size(q);
  }
  return total;
}

// 只有依赖树（dsh / office-runtime）才清 map/测试；bin/ 是 Python 运行时，只清 __pycache__。
// 🔴 **不碰 `.md` / `.ts`**：dsh 依赖树里有 SKILL.md 与 TS 源，是启动时 readFileSync 读的运行时资产
//    （删了不报错退出，只表现为打包版少一块能力）。
for (const sub of readdirSync(RESOURCES, { withFileTypes: true })) {
  if (sub.isDirectory()) walk(join(RESOURCES, sub.name), sub.name === 'dsh' || sub.name === 'office-runtime');
}

// 删空自检：**空目录是"删过头"的指纹**。删掉的如果是某个目录里最后的内容，
// 那多半删的是运行时资产（.md/.ts 那类看着像文档、其实被 readFileSync 加载的文件）。
// 宁可中止打包，也别把缺资产的包发出去 —— 这种缺法运行时**不报错**，只表现为功能悄悄少一块。
//
// ⚠️ 判断按"**计划要删的集合**"推演，不能在盘上直接 readdir 看空没空：
//    干跑（--dry）一个文件都不删，盘上永远不空 ⇒ 那种写法在真正需要它的场景里恰好失效。
const planned = new Set(removed.map(([p]) => p));
const emptied = [];
for (const [p] of removed) {
  const dir = dirname(p);
  if (emptied.some(([d]) => d === dir)) continue;
  let entries;
  try { entries = readdirSync(dir); } catch { continue; }
  if (entries.every((n) => planned.has(join(dir, n)))) emptied.push([dir, entries.length]);
}
if (emptied.length) {
  console.error('✗ 清理会把下面这些目录**整个删空**——多半删掉了运行时资产，已中止：');
  for (const [d, n] of emptied.slice(0, 10)) console.error(`   ${d}（${n} 项全被删）`);
  console.error('  （把这些文件加进白名单，或从 DROP_FILE 里去掉那一类）');
  process.exit(1);
}

const mb = (n) => `${Math.round(n / 1024 / 1024)} MB`;
const byKind = {};
for (const [, bytes, kind] of removed) byKind[kind] = (byKind[kind] ?? 0) + bytes;
const total = Object.values(byKind).reduce((a, b) => a + b, 0);

if (!removed.length) { console.log('✓ 资源里没有可清理项'); process.exit(0); }

for (const [p, bytes, kind] of removed) {
  if (dry) continue;
  rmSync(p, { recursive: true, force: true });
}

console.log(`${dry ? '(dry-run) ' : ''}清理 ${removed.length} 项，共 ${mb(total)}`);
for (const [kind, bytes] of Object.entries(byKind)) console.log(`  ${kind.padEnd(10)} ${mb(bytes)}`);
if (dry) {
  for (const [p] of removed.slice(0, 8)) console.log(`  例：${p.replace(root, '.')}`);
}
