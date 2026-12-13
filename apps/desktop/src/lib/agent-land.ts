/**
 * **收工扫描**：一轮跑完之后，工作区里哪些文件算「产出」。
 *
 * 判据要准——漏了会把中间物当产出落进项目树（用户看到一堆垃圾），
 * 多滤了会把真产出丢掉（用户以为 AI 没干活）。几条今天踩过的：
 *
 *   - `inputs/` `templates/` 是**备料区**，不是产出（方案 §2.10 的目录分区）；
 *   - `__pycache__` / `*.pyc`：CPython 的字节码，随包 Python 一跑就生成——
 *     今天这条已经坑过一次（沙箱回传把 `.pyc` 也带上，把"只读查询"误判成"产出任务"）；
 *   - 点开头的（`.git` 之类）：工具与运行时的内务。
 *
 * 依赖注入（`LandFs`）与备料同款：`ipc-fs` 走 Tauri invoke，不注入就没法单测。
 */
import { listDir, stat } from './ipc-fs';
import { INPUTS_DIR, TEMPLATES_DIR } from './agent-dirs';

export interface LandFs {
  /** 返回**完整路径**（与 ipc-fs 一致） */
  listDir(path: string): Promise<string[]>;
  /** [size, mtimeMs] */
  stat(path: string): Promise<[number, number]>;
}

export const IPC_LAND_FS: LandFs = { listDir, stat };

/** 产出清单的一项：相对工作区的路径（用 `/` 分隔，跨平台一致）+ 大小。 */
export interface WorkspaceOutput {
  relPath: string;
  size: number;
}

// ⚠️ `work`/`tmp`/`temp` 是**模型的草稿目录**：它会把中间产物（OCR 文本、渲染出的 PNG）写在那里。
//    不收——用户要的是产出，不是过程垃圾（2026-10-02 真机：`work/ocr_*.txt` 差点跟着落进项目树）。
const SKIP_DIRS = new Set([INPUTS_DIR, TEMPLATES_DIR, '__pycache__', 'node_modules', 'work', 'tmp', 'temp']);
const SKIP_FILE = /^(\.|~)|\.pyc$/i;

/** **脚本不算产出**（用户口径 2026-10-02）：「脚本不要落到目录树中，AI 会话产物列表也不要显示」。
 *
 *  模型为了干活会写一堆中间脚本（`build_doc.py`、`preview.py`、`xxx.ps1`…）——那是**手段**，
 *  不是用户要的东西。落进项目树只会让用户在一堆文档里翻出一串 `.py`，还得自己判断哪些能删。
 *
 *  ⚠️ 这是**故意的一刀切**：真要交付一个脚本时，得另开一条"显式产物"的路（比如模型点名
 *  "把这个脚本给用户"），**别把这条放宽**——一放宽就回到"每轮都掉几个脚本"的老样子。 */
const SCRIPT_FILE = /\.(py|pyw|pyi|ps1|psm1|sh|bash|zsh|bat|cmd|js|mjs|cjs|ts|tsx|vbs|rb|pl|lua)$/i;

/** 绝对路径 → 工作区相对路径（`/` 分隔）。不在工作区内返回空串。 */
function relInside(root: string, abs: string): string {
  const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '')
  const r = norm(root)
  const a = norm(abs)
  // Windows 路径大小写不敏感
  if (a.toLowerCase() === r.toLowerCase()) return ''
  if (!a.toLowerCase().startsWith(`${r.toLowerCase()}/`)) return ''
  return a.slice(r.length + 1)
}

/**
 * 扫工作区，列出**产出**文件（相对路径，`/` 分隔；子目录保留）。
 *
 * ⚠️ **`fs.listDir` 是"递归、且只回文件"的**（Rust `fs::list_dir` 就是那么写的：
 * 遇到目录就往下走，只把文件塞进结果）。这一版之前**当成"只回直接子项"**来写，
 * 于是真机上出两件事（2026-10-02 用户报「没有生成文件到目录树」）：
 *
 *  1. 相对路径被**拍平**——`outputs/问卷.docx` 变成 `问卷.docx`（落进项目树就丢了目录语义）；
 *  2. 目录级的跳过（`inputs/`、`templates/`、`__pycache__`、点开头）**永远不触发**，
 *     因为目录根本不出现在结果里——**用户自己上传的输入文件会被当成产出再落一遍**；
 *  3. 递归里任何一层读失败都会让整个 `listDir` 报错 → 这里 `catch` 后返回空 →
 *     **一个产出都不落**（就是用户看到的现象）。
 *
 * 现在直接用它的语义：一次拿到全部文件，自己算相对路径、按**路径段**判跳过。
 * 空目录天然不占位（它压根不出现在结果里）。
 */
export async function listWorkspaceOutputs(fs: LandFs, workspace: string): Promise<WorkspaceOutput[]> {
  const root = workspace.replace(/[\\/]+$/, '');
  let entries: string[] = [];
  try {
    entries = await fs.listDir(root);
  } catch {
    return []; // 工作区不在/读不了：收工不该因此炸掉
  }
  const out: WorkspaceOutput[] = [];
  for (const abs of entries) {
    const rel = relInside(root, abs);
    if (!rel) continue; // 不在工作区里（理论上不会）→ 不收
    const segs = rel.split('/');
    // 目录级跳过：**任何一段**命中就整条不要（备料区、缓存、点开头的内务）
    if (segs.some((s) => SKIP_DIRS.has(s) || s.startsWith('.'))) continue;
    const name = segs[segs.length - 1] ?? '';
    if (!name) continue;
    if (SCRIPT_FILE.test(name) || SKIP_FILE.test(name)) continue; // 中间脚本 / 内务文件：不收、不落
    const [size] = await fs.stat(abs).catch(() => [0, 0] as [number, number]);
    out.push({ relPath: rel, size });
  }
  return out;
}
