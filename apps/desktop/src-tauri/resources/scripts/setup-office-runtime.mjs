// 构建「独立 LibreOffice 运行时」到 resources/office-runtime/。
//
// 布局：
//   resources/office-runtime/node/node.exe   自包含 Node（不依赖系统 Node）
//   resources/office-runtime/app/            @deepseek-ai/libreoffice-kit + Windows 原生引擎
//
// 只服务 sidecar 的格式转换（.doc/.xls/.ppt → OOXML、Office → PDF），
// **不依赖 dsh，也不依赖本机 Office/WPS**。
//
// 用法：node resources/scripts/setup-office-runtime.mjs
import { existsSync, mkdirSync, writeFileSync, rmSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const RESOURCES = fileURLToPath(new URL('..', import.meta.url));
const OFFICE_DIR = join(RESOURCES, 'office-runtime');
const NODE_DIR = join(OFFICE_DIR, 'node');
const APP_DIR = join(OFFICE_DIR, 'app');
const NODE_EXE = join(NODE_DIR, 'node.exe');
const KIT_DIR = join(APP_DIR, 'node_modules', '@deepseek-ai', 'libreoffice-kit');
const NATIVE_DIR = join(APP_DIR, 'node_modules', '@deepseek-ai', 'libreoffice-kit-win32-x64');
const NODE_VERSION = process.env.NODE_VERSION ?? '24.21.0';
const NPM_REGISTRY = process.env.OFFICE_NPM_REGISTRY ?? 'https://registry.npmmirror.com';
const KIT_VERSION = '0.1.5';

function run(cmd, args, cwd, extraEnv = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...extraEnv },
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function extractZip(zip, dest) {
  const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  if (existsSync(tar)) {
    const r = spawnSync(tar, ['-xf', zip, '-C', dest], { stdio: 'inherit' });
    if (r.status === 0) return;
  }
  const ps = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${dest}' -Force`],
    { stdio: 'inherit' },
  );
  if (ps.status !== 0) {
    console.error(`[office-runtime] 解压失败：${zip}`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------- ① Node
if (!existsSync(NODE_EXE)) {
  mkdirSync(OFFICE_DIR, { recursive: true });
  const zip = join(process.env.TEMP ?? '/tmp', `node-v${NODE_VERSION}-win-x64.zip`);
  const mirrors = [
    `https://npmmirror.com/mirrors/node/v${NODE_VERSION}/node-v${NODE_VERSION}-win-x64.zip`,
    `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-win-x64.zip`,
  ];
  let ok = false;
  for (const url of mirrors) {
    console.log(`[office-runtime] 下载 Node ${NODE_VERSION}（${url}）`);
    const r = spawnSync('curl', ['-sL', '--max-time', '600', '-o', zip, url], { stdio: 'inherit' });
    if (r.status === 0 && existsSync(zip)) {
      const tmp = join(OFFICE_DIR, '.node-tmp');
      rmSync(tmp, { recursive: true, force: true });
      mkdirSync(tmp, { recursive: true });
      extractZip(zip, tmp);
      cpSync(join(tmp, `node-v${NODE_VERSION}-win-x64`), NODE_DIR, { recursive: true });
      rmSync(tmp, { recursive: true, force: true });
      rmSync(zip, { force: true });
      ok = true;
      break;
    }
  }
  if (!ok) {
    console.error('[office-runtime] Node 下载失败');
    process.exit(1);
  }
}
if (!existsSync(NODE_EXE)) {
  console.error('[office-runtime] 装完还是没有 node.exe');
  process.exit(1);
}
console.log(`[office-runtime] node → ${spawnSync(NODE_EXE, ['--version'], { encoding: 'utf8' }).stdout?.trim()}`);

// ---------------------------------------------------------------- ② kit + 原生引擎
mkdirSync(APP_DIR, { recursive: true });
const pkgPath = join(APP_DIR, 'package.json');
if (!existsSync(pkgPath)) {
  writeFileSync(
    pkgPath,
    JSON.stringify(
      {
        name: 'gongweidazi-office-runtime',
        private: true,
        version: '0.0.0',
        description: '随包 LibreOffice 转换引擎（不依赖本机 Office/WPS）',
        dependencies: {
          '@deepseek-ai/libreoffice-kit': KIT_VERSION,
          '@deepseek-ai/libreoffice-kit-win32-x64': KIT_VERSION,
        },
      },
      null,
      2,
    ) + '\n',
  );
}

if (!existsSync(join(KIT_DIR, 'lib', 'index.js')) || !existsSync(NATIVE_DIR)) {
  console.log(`[office-runtime] npm install LibreOffice kit ${KIT_VERSION}（registry=${NPM_REGISTRY}）…`);
  run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], APP_DIR, {
    npm_config_registry: NPM_REGISTRY,
  });
  // 可选原生包在某些 npm 版本下会被跳过；显式再装一次（幂等）。
  if (!existsSync(NATIVE_DIR)) {
    run(
      'npm',
      ['install', `@deepseek-ai/libreoffice-kit-win32-x64@${KIT_VERSION}`, '--no-save', '--no-audit', '--no-fund', '--loglevel=error'],
      APP_DIR,
      { npm_config_registry: NPM_REGISTRY },
    );
  }
}

if (!existsSync(join(KIT_DIR, 'lib', 'index.js')) || !existsSync(NATIVE_DIR)) {
  console.error('[office-runtime] 没装上：缺 kit 或 Windows 原生引擎');
  process.exit(1);
}

// ---------------------------------------------------------------- ③ 自检
console.log('[office-runtime] 自检 createConverter()…');
const probePath = join(APP_DIR, '.probe.mjs');
writeFileSync(
  probePath,
  `import { createConverter } from '@deepseek-ai/libreoffice-kit';\n` +
    `const c = await createConverter({ timeoutMs: 120000 });\n` +
    `await c.dispose();\n` +
    `console.log('OK');\n`,
);
run(NODE_EXE, [probePath], APP_DIR);
rmSync(probePath, { force: true });

const sizeMb = (p) => {
  try {
    const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-ChildItem -Recurse -File '${p}' | Measure-Object Length -Sum).Sum`], { encoding: 'utf8' });
    const bytes = Number(out.stdout.trim());
    return Number.isFinite(bytes) ? Math.round(bytes / 1024 / 1024) : '?';
  } catch {
    return '?';
  }
};
console.log(`[office-runtime] 完成：node ${sizeMb(NODE_DIR)} MB + app ${sizeMb(APP_DIR)} MB`);
