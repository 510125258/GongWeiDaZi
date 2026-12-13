// 构建「自包含 Python 运行时」到 resources/bin/python-win-x64/（与 OfficeCLI 二进制同层）。
// 用 CPython embeddable 包（自带 python314.dll，脱离系统 Python）——真正零基础依赖。
// 依赖清单一处维护：同目录的 requirements.txt（不再内联 DEPS，免得两边漂移）。
// 用法：node resources/office-service/scripts/setup-windows-runtime.mjs [python-version]
import { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const OFFICE_DIR = fileURLToPath(new URL('..', import.meta.url)); // resources/office-service
// 运行时不在 office-service 底下。这个位置是 tauri.conf.json 的
// bundle.resources 和 lib.rs 的路径解析共同指向的地方——装到别处（如 office-service/bin）
// 产物会被静默忽略，app 继续用旧的那份，看起来「重建成功」实则没生效。
const RUNTIME_DIR = join(OFFICE_DIR, '..', 'bin', 'python-win-x64');
const PY_EXE = join(RUNTIME_DIR, 'python.exe');
const REQS = join(OFFICE_DIR, 'requirements.txt');
const VERSION = process.argv[2] ?? '3.14.2';
// 国内镜像优先：华为云镜像 python.org/ftp/python；bootstrap.pypa.io 换清华（包名一致）
const PY_MIRROR = process.env.PY_MIRROR ?? `https://mirrors.huaweicloud.com/python/${VERSION}/python-${VERSION}-embed-amd64.zip`;
const GET_PIP_MIRROR = process.env.GET_PIP_MIRROR ?? 'https://bootstrap.pypa.io/get-pip.py';
const PIP_MIRROR = process.env.PIP_MIRROR ?? 'https://pypi.tuna.tsinghua.edu.cn/simple';

// 依赖从 requirements.txt 读，版本在那儿钉死。必须带版本钉：不钉会拉到「当天最新」，
// 与 requirements.txt 记录的、以及已在用户机器上跑过的那套悄悄分叉（pandas 大版本都变过）。
const DEPS = readFileSync(REQS, 'utf8')
  .split(/\r?\n/)
  // requirements.txt 允许行尾 `# 说明`；pip 的 argv 形式不解析注释，必须在这里剥掉
  .map((l) => l.replace(/\s+#.*$/, '').trim())
  .filter((l) => l && !l.startsWith('#'));

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
function runq(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(r.stderr?.slice(-500) ?? '');
    process.exit(1);
  }
  return r.stdout.trim();
}

// 不用 `unzip`：它在 Git Bash 里有、在 cmd/PowerShell 的 PATH 上没有，而脚本一律以
// shell:true 走 cmd——从 PowerShell 跑必然「不是内部或外部命令」。改用 Windows 自带的
// bsdtar（System32\tar.exe，Win10 1803+ 就有，能读 zip），回退 PowerShell 的 Expand-Archive。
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
    console.error(`[runtime] 解压失败：${zip}（bsdtar 与 Expand-Archive 都没成功）`);
    process.exit(1);
  }
}

if (existsSync(PY_EXE)) {
  console.log(`[runtime] 已存在 ${RUNTIME_DIR}（重建：rm -rf 后重跑）`);
} else {
  console.log(`[runtime] 下载 embeddable Python ${VERSION}（${PY_MIRROR}）`);
  const zip = join(process.env.TEMP ?? '/tmp', `python-${VERSION}-embed.zip`);
  run('curl', ['-sL', '--max-time', '300', '-o', zip, PY_MIRROR], OFFICE_DIR);
  if (!existsSync(zip)) {
    console.error(`[runtime] 下载失败：${zip} 未生成`);
    process.exit(1);
  }
  mkdirSync(RUNTIME_DIR, { recursive: true });
  extractZip(zip, RUNTIME_DIR);
  rmSync(zip, { force: true });
  // 配置 ._pth：启用 site + 指向 site-packages（embeddable 默认关 site，pip 装不进）
  const pth = join(RUNTIME_DIR, `python${VERSION.split('.')[0]}${VERSION.split('.')[1]}._pth`);
  writeFileSync(pth, 'python' + VERSION.split('.').slice(0, 2).join('') + '.zip\n.\nLib\\site-packages\nimport site\n');
  console.log(`[runtime] ._pth 已配置：${pth}`);
}

console.log('[runtime] 安装 pip（get-pip）…');
const gp = join(process.env.TEMP ?? '/tmp', 'get-pip.py');
run('curl', ['-sL', '--max-time', '120', '-o', gp, GET_PIP_MIRROR], OFFICE_DIR);
run(PY_EXE, [gp, '-i', PIP_MIRROR], OFFICE_DIR);

console.log(`[runtime] 安装依赖（mirror=${PIP_MIRROR}，清单=${REQS}）：${DEPS.join(', ')}`);
run(PY_EXE, ['-m', 'pip', 'install', '--quiet', '-i', PIP_MIRROR, ...DEPS], OFFICE_DIR);

console.log('[runtime] 验证导入…');
runq(PY_EXE, ['-c', 'import openpyxl, pandas, pyopenvba, win32com.client; print("runtime OK", __import__("sys").version.split()[0])'], OFFICE_DIR);
console.log(`[runtime] 完成。桌面 sidecar 使用 ${PY_EXE}（自包含，无基础 Python 依赖）`);
