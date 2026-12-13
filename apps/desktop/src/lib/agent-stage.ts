/**
 * **备料**：把用户选中的项目文件拷进会话工作区。
 *
 * 这一层取代今天 `agentInit`（把文件塞进 sidecar 的沙箱工作区）——Agent 的世界是**会话的 cwd**，
 * 所以备料的落点就是那个工作区。
 *
 * 两条来自方案的设计（§2.10）：
 *   1. **语义用目录分区表达**：模板进 `templates/`、其余进 `inputs/`。
 *      今天靠提示词里那段【格式模板】传达，而**目录名本身就是给模型的话**——
 *      而且长会话里提示词会被压缩掉，目录名不会。
 *   2. **文件名要能区分来源**：不同文件夹里的同名文件靠**分组路径前缀**区分
 *      （复用 `workspaceNameOf`），仍冲突再追加 `(2)/(3)`（复用 `dedupeWorkspaceNames`）。
 *      ——「同名文件是哪一份」这类错，模型端看不出来，只会在产出里悄悄体现。
 *
 * 依赖注入（`StageFs`）是为了能测：`ipc-fs` 走 Tauri invoke，单测里给个内存实现即可。
 */
import { copyFile, deleteFile, exists, listDir, mkdir } from './ipc-fs';
import { dedupeWorkspaceNames, workspaceNameOf, type AgentWorkspaceFile } from './agent-runner';
import { INPUTS_DIR, TEMPLATES_DIR } from './agent-dirs';
import { LANG_LABELS, type ProjectGroup } from '@gongweidazi/shared';

/** 备料要用到的文件操作（默认 `ipc-fs`，测试里换内存实现）。 */
export interface StageFs {
  copyFile(src: string, dst: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** 返回**完整路径**（与 ipc-fs 的 listDir 一致） */
  listDir(path: string): Promise<string[]>;
  /** 删文件**或目录**（递归，与 ipc-fs 的 deleteFile 一致） */
  deleteFile(path: string): Promise<void>;
}

export const IPC_STAGE_FS: StageFs = { copyFile, mkdir, exists, listDir, deleteFile };

/** **每轮开工前清空工作区**——这是用户定的那条物理规矩：**必须先选文件才处理**。
 *
 *  不清会怎样（2026-10-02 用户报的现象）：上一轮 `inputs/` 里的副本、AI 自己产出的文件
 *  **都还躺在工作区里**，于是"文件列表空着"也能接着处理刚生成的那份 ✗。
 *  产物并没有丢：收工那一跳早把它们落进项目树了，用户想要哪份**勾选它**就是（这正是那条规矩的用法）。
 *
 *  ⚠️ 只清**子项**、不删工作区目录本身：Agent 进程的 cwd 就是它，删掉会让运行中的进程踩到
 *  一条不存在的路径（会话还活着，cwd 说没就没了）。 */
export async function clearWorkspace(fs: StageFs, workspace: string): Promise<void> {
  const ws = workspace.replace(/[\/]+$/, '');
  if (!(await fs.exists(ws))) return;
  for (const child of await fs.listDir(ws)) {
    await fs.deleteFile(child).catch(() => undefined);
  }
}

// 两个分区目录名在叶子模块里（`agent-land` 也要用；放这里会和 agent-runner 成运行期环）
export { INPUTS_DIR, TEMPLATES_DIR } from './agent-dirs';

export interface StageFile {
  id: string;
  name: string;
  /** 源文件在磁盘上的绝对路径 */
  path: string;
  /** 所属分组（同名文件靠它区分来源） */
  group?: string;
}

export interface StageOptions {
  /** 会话工作区（绝对路径；同时是 工作区的 cwd 与沙箱写边界） */
  workspace: string;
  files: StageFile[];
  /** 项目分组（`workspaceNameOf` 要它把分组名拼成路径前缀） */
  groups: ProjectGroup[];
  /** 哪几个文件是**模板**（0-1 个；今天那套「星标标记」的语义） */
  templateIds?: Iterable<string>;
}

export interface StageResult {
  /** `inputs/` 下的相对名（按输入顺序） */
  inputs: string[];
  /** `templates/` 下的相对名 */
  templates: string[];
}

const join = (dir: string, name: string) => `${dir.replace(/[\\/]+$/, '')}\\${name.replace(/\//g, '\\')}`;

/** 子目录不存在就建（多级路径要逐级建，`mkdir` 不递归）。备用：`sendAgentTurn` 也要它建空工作区。 */
export async function ensureDir(fs: StageFs, path: string): Promise<void> {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  let cur = parts[0] === '' ? '' : parts[0]; // 保留盘符/UNC 的根
  if (parts[0]?.endsWith(':')) cur = `${parts[0]}\\`;
  for (const seg of parts.slice(1)) {
    cur = cur.endsWith('\\') ? `${cur}${seg}` : `${cur}\\${seg}`;
    if (!(await fs.exists(cur))) await fs.mkdir(cur);
  }
}

/**
 * 备料。**幂等**：同名目标已存在就覆盖（重复备料不该堆出 `x (2).xlsx`）。
 * 返回的相对名与**实际落盘的名字一致**——调用方拿它去告诉模型"工作区里有什么"。
 */
export async function stageInputs(fs: StageFs, opts: StageOptions): Promise<StageResult> {
  const templates = new Set(opts.templateIds ?? []);
  const ws = opts.workspace.replace(/[\\/]+$/, '');

  // 先按「是不是模板」分成两拨，各自去重（两拨之间不必互斥：模板与输入重名本来就是两件事）
  const wantTemplate = opts.files.filter((f) => templates.has(f.id));
  const wantInput = opts.files.filter((f) => !templates.has(f.id));

  const nameOf = (f: StageFile) => workspaceNameOf({ group: f.group, name: f.name }, opts.groups);

  const inputs = dedupeWorkspaceNames(wantInput.map((f) => ({ name: nameOf(f), path: f.path })), []);
  const tpls = dedupeWorkspaceNames(wantTemplate.map((f) => ({ name: nameOf(f), path: f.path })), []);

  const result: StageResult = { inputs: [], templates: [] };

  if (inputs.length) {
    const dir = join(ws, INPUTS_DIR);
    await ensureDir(fs, dir);
    for (const f of inputs) {
      await fs.copyFile(f.path, join(dir, f.name));
      result.inputs.push(f.name);
    }
  }
  if (tpls.length) {
    const dir = join(ws, TEMPLATES_DIR);
    await ensureDir(fs, dir);
    for (const f of tpls) {
      await fs.copyFile(f.path, join(dir, f.name));
      result.templates.push(f.name);
    }
  }
  return result;
}

/** 备料结果 → 交给模型的文件清单（**分目录**列出，替代今天提示词里那段【可用文件】）。
 *
 *  ⚠️ **没勾选任何文件时也要说话**（返回空串是错的）：那正是最需要这条规矩的时刻——模型手上
 *  什么都没有，而它刚在上一轮造过一个文件；不说清，它就会**自己重建一份**（真机 2026-10-02：
 *  用户报「工作区已被清空…我按原样重新生成一份再填」，而用户要的是「**提示选择文件**」）。
 *  同名重建还会在收工时覆盖项目里那份（`overwriteTargetOf` 的第②格），用户原来那份就没了。 */
export function describeStaged(staged: StageResult): string {
  const lines: string[] = [];
  if (staged.inputs.length) {
    lines.push(`【待处理文件】${INPUTS_DIR}/：`);
    for (const n of staged.inputs) lines.push(`- ${INPUTS_DIR}/${n}`);
  } else {
    lines.push('【待处理文件】这一轮**没有勾选任何文件**。');
  }
  if (staged.templates.length) {
    lines.push('');
    lines.push(`【格式模板】${TEMPLATES_DIR}/（按它的格式/样式产出，它本身不是待处理数据）：`);
    for (const n of staged.templates) lines.push(`- ${TEMPLATES_DIR}/${n}`);
  }
  lines.push('');
  lines.push(WORKSPACE_RULE);
  return lines.join('\n');
}

/** 每轮都随提示词交下去的那条**硬规矩**（工作区语义只有客户端知道，模型不该靠猜）。
 *
 *  ⚠️ **故意写得短**：模型会照着它的措辞去跟用户说（真机：这条写多长，它弹的确认窗就有多长）。
 *  短到能背下来，它就只会说一句「请把它加到对话里」——用户要看的就是这一句。 */
export const WORKSPACE_RULE = [
  '【工作区规矩】工作区只装**这一轮**加进来的文件；上一轮的产出不在里面（已收进项目树）。',
  '要改某个已有文件而它不在工作区里：**别自己重建**（同名重建会覆盖项目里那份），',
  '只需一句话请用户把它加进来——「请点 AI 面板下方的**添加文件**，把 X 选上，我再改」。',
].join('\n');

/** 供测试与调用方复用：`AgentWorkspaceFile` 是 agent 侧的名字（{name, path}），这里只用到名字。 */
export type { AgentWorkspaceFile };

/** **回复语言的规矩**：默认跟**用户当前的界面语言**走，**且用户在本轮提示词里点名要别的语言时按他说的来**。
 *
 *  用户口径（2026-10-02）：「AI 回复的语言默认和用户语言绑定，可以在提示词中修改」。
 *  为什么必须明写：在此之前我们一个字都没写过，语言全靠模型自己猜——真机就出过
 *  「我用中文提问、它整段回英文」（那个账号的 DB 语言是 en-US）。
 *  ⚠️ 两条缺一不可：只写前半句，用户说「用英文回答」会被当成耳旁风；只写后半句，默认就没人管了。 */
export function languageRule(lang: string | undefined): string {
  const label = LANG_LABELS[lang ?? ''] ?? (lang || '');
  if (!label) return '';
  return [
    `【语言】面向用户的所有文字都用「${label}」——**包括过程里的说明**` +
      '（你一边做一边说的那几句话，例如"我先看一下这个文件"）、提问、以及最终答复；',
    '只有代码、命令、文件路径、模型名这类按原样写，不要中英混着。',
    '**用户在这一轮里明确要求换语言时，就按他说的来**（例如“用英文回答”）。',
  ].join('\n');
}
