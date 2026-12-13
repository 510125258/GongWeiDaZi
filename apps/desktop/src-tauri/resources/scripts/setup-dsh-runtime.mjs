// 构建「随包 dsh 运行时」到 resources/dsh/（与 bin / office-service 同层，都是构建期输入、都不入库）。
//
// 产出三样（见 docs/DSH-HARNESS-PLAN.md §5 第 7 期）：
//   resources/dsh/node/node.exe          自包含 Node（预览宿主与 dsh 都用它，**不依赖系统 Node**）
//   resources/dsh/app/                   npm 装出来的 @deepseek-ai/dsh + 它整棵依赖树
//   resources/dsh/app/plugin-host-bridge/ 宿主桥插件的编译产物
//   resources/dsh/app/plugin-model-tiers/ 档位插件的编译产物（按内容选模型那一档）
//
// 用法：node resources/scripts/setup-dsh-runtime.mjs
//   DSH_VERSION        要装的 @deepseek-ai/dsh 版本（缺省读 client 的 package.json 里没写死，见下）
//   DSH_NODE_SRC       本机现成的 node 目录（如 dsh 仓库 .desktop-build 的 primary-runtime/dependencies/node）；
//                      不给就按 NODE_VERSION 从 nodejs.org 下载
//   NODE_VERSION       下载用的 Node 版本（缺省 24.21.0，与 dsh 那份 runtime 一致）
import { existsSync, mkdirSync, cpSync, rmSync, writeFileSync, readFileSync, statSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));            // resources/scripts
const RESOURCES = join(HERE, '..');                              // resources/
const DSH_DIR = join(RESOURCES, 'dsh');
const APP_DIR = join(DSH_DIR, 'app');
const NODE_DIR = join(DSH_DIR, 'node');

const DSH_VERSION = process.env.DSH_VERSION ?? '0.2.0-rc.2';
const NODE_VERSION = process.env.NODE_VERSION ?? '24.21.0';
const NODE_SRC = process.env.DSH_NODE_SRC ?? '';

function sizeOf(p) {
  let total = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const q = join(d, e.name);
      if (e.isDirectory()) walk(q); else if (e.isFile()) total += statSync(q).size;
    }
  };
  if (existsSync(p)) walk(p);
  return Math.round(total / 1024 / 1024);
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
function extractZip(zip, dest) {
  const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  if (existsSync(tar)) {
    const r = spawnSync(tar, ['-xf', zip, '-C', dest], { stdio: 'inherit' });
    if (r.status === 0) return;
  }
  const ps = spawnSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${dest}' -Force`],
    { stdio: 'inherit' });
  if (ps.status !== 0) process.exit(1);
}

// ---------------------------------------------------------------- ① Node
const NODE_EXE = join(NODE_DIR, 'node.exe');
/** node.exe 可能在源目录根（官方 zip）也可能在 bin/ 下（dsh 那份 runtime）——统一收成 `<dir>/node.exe`。
 *  ⚠️ 只搬**那一个文件**再把空的 `bin/` 删掉：早先写成 `cpSync(bin, NODE_DIR)`，
 *  把 90 MB 的 node.exe **又拷了一份**（179 MB 的 node 目录，纯浪费）。 */
function normalizeNodeExe() {
  if (existsSync(NODE_EXE)) return true;
  const nested = join(NODE_DIR, 'bin', 'node.exe');
  if (existsSync(nested)) {
    cpSync(nested, NODE_EXE);
    rmSync(join(NODE_DIR, 'bin'), { recursive: true, force: true });
    return existsSync(NODE_EXE);
  }
  return false;
}
if (existsSync(NODE_EXE)) {
  console.log(`[dsh-runtime] Node 已就位：${NODE_EXE}`);
} else if (NODE_SRC) {
  if (!existsSync(join(NODE_SRC, 'node.exe')) && !existsSync(join(NODE_SRC, 'bin', 'node.exe'))) {
    console.error(`[dsh-runtime] DSH_NODE_SRC 里没有 node.exe：${NODE_SRC}`);
    process.exit(1);
  }
  mkdirSync(NODE_DIR, { recursive: true });
  console.log(`[dsh-runtime] 从本机拷 Node：${NODE_SRC} → ${NODE_DIR}`);
  cpSync(NODE_SRC, NODE_DIR, { recursive: true });
  normalizeNodeExe();
} else {
  console.log(`[dsh-runtime] 下载 Node v${NODE_VERSION} …`);
  const zip = join(process.env.TEMP ?? '/tmp', `node-v${NODE_VERSION}-win-x64.zip`);
  run('curl', ['-sL', '--max-time', '600', '-o', zip,
    `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-win-x64.zip`], RESOURCES);
  if (!existsSync(zip)) { console.error('[dsh-runtime] Node 下载失败'); process.exit(1); }
  const tmp = join(process.env.TEMP ?? '/tmp', `node-v${NODE_VERSION}-extract`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  extractZip(zip, tmp);
  // 官方 zip 里套一层 node-vX-win-x64/，只把里面那层搬过来
  cpSync(join(tmp, `node-v${NODE_VERSION}-win-x64`), NODE_DIR, { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
  rmSync(zip, { force: true });
}
if (!existsSync(NODE_EXE)) { console.error('[dsh-runtime] 装完还是没有 node.exe'); process.exit(1); }
console.log(`[dsh-runtime] node → ${spawnSync(NODE_EXE, ['--version'], { encoding: 'utf8' }).stdout?.trim()}`);

// ---------------------------------------------------------------- ② @deepseek-ai/dsh + 依赖树
if (existsSync(join(APP_DIR, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'))) {
  const cur = JSON.parse(readFileSync(join(APP_DIR, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8')).version;
  console.log(`[dsh-runtime] dsh ${cur} 已就位（要换版本：删掉 ${APP_DIR} 再跑）`);
} else {
  rmSync(APP_DIR, { recursive: true, force: true });
  mkdirSync(APP_DIR, { recursive: true });
  writeFileSync(join(APP_DIR, 'package.json'),
    JSON.stringify({ name: 'sheetpilot-dsh-runtime', private: true, version: '0.0.0' }, null, 2) + '\n');
  console.log(`[dsh-runtime] npm install @deepseek-ai/dsh@${DSH_VERSION}（几百个包，第一次要几分钟）…`);
  run('npm', ['install', `@deepseek-ai/dsh@${DSH_VERSION}`, '--no-audit', '--no-fund', '--loglevel=error'], APP_DIR);
}
// ---- 随 dsh 来的 LibreOffice 引擎：**留着**（2026-10-02 起） ----
//
// 它是 `@deepseek-ai/dsh` 的可选依赖，`@deepseek-ai/dsh-office-to-pdf` 靠它把办公文档转 PDF
// （原生引擎优先，缺了才谈 WASM；**声明了原生引擎却没有，打包直接拒绝**）。
//
// 2026-10-01 我们删过它（省 184 MB）：那会儿 Office 预览换成了 `@silurus/ooxml`（纯前端 Rust/WASM），
// 以为这份引擎在包里"没有用主"。**结果是把 dsh 自己的文档能力一起砍了**：模型要把产物渲出来
// 逐页目视核对时，机器上既没有 soffice、也没有内置引擎，只能去够 Word COM（沙箱里起不来）
// 或者折腾一串 OCR —— 2026-10-02 真机上就是这么翻的车。
//
// ⇒ **预览照旧走 @silurus/ooxml**（这条不变），LibreOffice **只在需要时**由 dsh 的
//   office-to-pdf 用（转 PDF / 渲染核对）。这 184 MB 买的就是"模型自己能看见自己做的文档"。


// ---------------------------------------------------------------- ③ 我们的插件 + 预览宿主
const PLUGIN_SRC = join(RESOURCES, '..', '..', '..', '..', 'packages', 'dsh-plugin-host-bridge', 'dist');
if (!existsSync(join(PLUGIN_SRC, 'index.js'))) {
  console.error(`[dsh-runtime] 插件没编（缺 ${PLUGIN_SRC}\\index.js）——先跑 pnpm -w build`);
  process.exit(1);
}
mkdirSync(join(APP_DIR, 'plugin-host-bridge'), { recursive: true });
cpSync(PLUGIN_SRC, join(APP_DIR, 'plugin-host-bridge'), { recursive: true });
console.log('[dsh-runtime] 宿主桥插件 → app/plugin-host-bridge/index.js');

// 第二个插件（按内容选模型档位）。**分开一个目录**而不是并进上面那份：
// 两份产物各按各的包发布/编译，混在一起迟早互相覆盖。
const TIERS_PLUGIN_SRC = join(RESOURCES, '..', '..', '..', '..', 'packages', 'dsh-plugin-model-tiers', 'dist');
if (!existsSync(join(TIERS_PLUGIN_SRC, 'index.js'))) {
  console.error(`[dsh-runtime] 档位插件没编（缺 ${TIERS_PLUGIN_SRC}\index.js）——先跑 pnpm -w build`);
  process.exit(1);
}
mkdirSync(join(APP_DIR, 'plugin-model-tiers'), { recursive: true });
cpSync(TIERS_PLUGIN_SRC, join(APP_DIR, 'plugin-model-tiers'), { recursive: true });
console.log('[dsh-runtime] 档位插件 → app/plugin-model-tiers/index.js');


// ---------------------------------------------------------------- 报账
console.log(`[dsh-runtime] 完成。node ${sizeOf(NODE_DIR)} MB + app ${sizeOf(APP_DIR)} MB = ${sizeOf(DSH_DIR)} MB`);
