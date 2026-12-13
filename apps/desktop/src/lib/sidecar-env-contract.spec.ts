/** **侧车环境变量的契约**：Python 侧读的每一个 `os.environ.get("X")`，Rust 侧 spawn 时都必须递下去。
 *
 *  为什么值得一条专门的守卫：这条链**两头都在、中间断掉时不报任何错**。
 *  Python 那边全是「读不到就回落」（`os.environ.get(K, "")`），而 `datasets.py` 的 `_within` 又是
 *  **fail-closed**（父目录为空 ⇒ 一律拒绝）—— 于是宿主少递一个变量，屏幕上的症状是
 *  「文件明明在项目里，却报 `PATH_DENIED`」，错里只有文件名和那四个词，谁也看不出是环境变量没传。
 *
 *  2026-10-09 真机逮到过一次：第 5 期侧车瘦身（`c7949e0`）把 `sidecar.rs` 里那批模块**连同
 *  `PROJECTS_FILES_DIR` 那一行**一起删了，恢复编辑器时（`d8d2178`）Python 模块搬了回来、
 *  那一行漏了 —— 「加数据源」全线 `PATH_DENIED`，直到用户截图来报。**没有测试会红**，
 *  因为两头各自都是自洽的；断的只有中间那根线。
 *
 *  同 `report-panel-tips.spec.ts` 那条的写法：本仓只测 lib（无组件测试基建），所以读源码、
 *  守一条**跨语言**的接口形状。
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url)) // apps/client/src/lib
const tauriDir = path.resolve(here, '../../src-tauri')
const svcDir = path.join(tauriDir, 'resources/office-service/office_service')

const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const sidecar = read(path.join(tauriDir, 'src/sidecar.rs'))
const libRs = read(path.join(tauriDir, 'src/lib.rs'))

/** office_service 包下所有 .py（含子包）。`__pycache__` 里没有源码，跳过。 */
function pyFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '__pycache__') continue
    const full = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...pyFiles(full))
    else if (e.name.endsWith('.py')) out.push(full)
  }
  return out
}

/** 端点**一律取语法结构**（`os.environ.get("…")` / `.env("…")`），不取注释里的词 ——
 *  注释是散文、随时会改，`matchAll` 一落空集合就空、下面每条「都在里面」会一起变绿
 *  （本仓踩过两次的老坑，见 `report-rail-handback.spec.ts` 同一段）。 */
const pyReads = new Set<string>()
for (const f of pyFiles(svcDir)) {
  for (const m of read(f).matchAll(/os\.environ(?:\.get\(\s*|\[\s*)["']([A-Z0-9_]+)["']/g)) {
    pyReads.add(m[1])
  }
}

/** 有意**不由宿主**递的：读的时候自带安全缺省，而且缺省就是最严那一档
 *  （`gongweidazi_xlsm.py` 的 `_effective_policy`：没给就是 `block`）。
 *  往这张表里加东西等于说「它为空是设计，不是漏」——别拿它盖住新断的线。 */
const OPTIONAL: ReadonlySet<string> = new Set(['GONGWEIDAZI_VBA_SECURITY_POLICY'])

const hostSets = new Set([...sidecar.matchAll(/\.env\(\s*"([A-Z0-9_]+)"/g)].map((m) => m[1]))

describe('侧车 env：Python 读的，Rust spawn 时都得递下去', () => {
  it('两头都扫到了东西（端点落空 = 下面全是假绿）', () => {
    expect(pyReads.size).toBeGreaterThanOrEqual(5)
    expect(hostSets.size).toBeGreaterThanOrEqual(5)
  })

  it('🔴 侧车读的每个变量，`sidecar.rs` 都得 `.env(…)` 递下去', () => {
    const missing = [...pyReads].filter((k) => !OPTIONAL.has(k) && !hostSets.has(k))
    expect(missing, `这些变量侧车会读、宿主却没递：${missing.join(', ')}`).toEqual([])
  })

  it('两个目录根同源：`{data_dir}\\projects-files` 与 lib.rs 建的那个是同一个', () => {
    // 宿主侧：lib.rs 建目录用 data_dir.join("projects-files")
    expect(libRs).toContain('let files_dir = data_dir.join("projects-files")')
    // 侧车侧：同一根拼成字符串递给 Python（`datasets.py` 拿它做 `_within` 的父目录）
    expect(sidecar).toContain('.env("PROJECTS_FILES_DIR", format!("{}\\\\projects-files", self.data_dir))')
    expect(sidecar).toContain('.env("OFFICE_SHARE_DIR", format!("{}\\\\office-share", self.data_dir))')
  })

  it('`datasets.py` 那头仍是 fail-closed（空父目录 ⇒ 拒绝）——所以上面那条是硬要求，不是偏好', () => {
    const datasets = read(path.join(svcDir, 'datasets.py'))
    expect(datasets).toContain('PROJECTS_FILES_DIR = os.environ.get("PROJECTS_FILES_DIR", "")')
    expect(datasets).toMatch(/def _within\(child: pathlib\.Path, parent: str\) -> bool:/)
    expect(datasets).toContain('if not parent:\n        return False')
  })
})
