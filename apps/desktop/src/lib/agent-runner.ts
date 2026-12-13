import { copyFile, mkdir, writeText, writeFileB64, readText, exists, stat, deleteFile, listDir } from './ipc-fs';
import { join, basename, dirname } from './path';
import { storagePathFor } from './storage';
import { snapshotOfFile } from './file-versions';
import { reportProvenance, type VersionProvenance } from './version-provenance';
// ── 报表保存链路那几件（2026-10-09 随报表编辑器一起从 8e1028a^ 搬回）────────────────────
// 这份清单照老文件那份抄，**只留报表用得到的**：doc/deck/brief 那几支（doc-docx、deck-pptx、
// report-insight…）没有一起回来。
import { artifactNames, loadReportRuntime, sanitizeFileName, snapshotHtml, type ReportCubeEmbed } from './report-export';
import { base64ToBytes, bytesToBase64, encodeDataset, openCubeFile, type CubeFrame } from './report-dataset';
import { blankReport } from './report-design';
import { sourceRefsOf } from './report-sources';
import { i18n, reportArtifactLabels, reportFilterLabels } from '../i18n';
import { themeByName, withKind } from '@gongweidazi/shared';
import type { DatasetQueryResult, ReportDoc, ReportSaveIssue } from './office-client';
import type {
  AiSelectedFiles,
  AiSession,
  AiSessionSummary,
  ChatMessage,
  ProjectFileItem,
  ProjectGroup,
  ProjectRecord,
  RunRecord,
} from '@gongweidazi/shared';
import { ProjectsService, hasSiblingSameName } from './project-service';
import type { OfficeClient } from './office-client';
import { normalizeError, throwErr } from './error';
import type { IpcStore } from './store';

// 收工扫描：只借函数与 fs 适配器（`agent-land` 是叶子，不会和本文件成环——见 agent-dirs 的注释）
import { normalizeCanvasHtml } from './i-canvas-html';
import { IPC_LAND_FS, listWorkspaceOutputs } from './agent-land';
// 备料与桥：`local-agent.ts` 只依赖 agent-session/tauri-listen（都是叶子），与本文件不成环
import { IPC_STAGE_FS, clearWorkspace, describeStaged, ensureDir, languageRule, stageInputs } from './agent-stage';
import { INPUTS_DIR, TEMPLATES_DIR } from './agent-dirs';
import { safeSessionName } from './agent-path';
import { runLocalAgent } from './local-agent';
import type { AiEndpoint } from './llm-types';
import type { AgentSessionState } from './agent-session';
import type { ConfirmAnswer, ConfirmRequest } from './confirm';
// ── dsh（DeepSeek Harness）那一侧：与 SheetPilot 同一套客户端规矩 ────────────────
// `dsh.ts` 只依赖 dsh-session / tauri-listen（叶子），与本文件不成环
import {
  dshCancel,
  dshPrompt,
  dshStart,
  dshStatus,
  dshStop,
  dshToolReply,
  subscribeDsh,
  clearApprovalGrant,
  AI_DECIDES,
  type DshApprovalRequest,
  type DshClientTool,
  type DshConfirmAnswer,
  type DshConfirmRequest,
  type DshEntry,
  type DshLaunchSpec,
} from './dsh';
import type { DshSessionState } from './dsh-session';
import { executeWebTool } from './web-tools';
import type { ApprovalOutcome, ApprovalRequest } from './approval';
import { renderHtmlReport, type ReportData } from './report-render';
import { excelScript, pptxScript, wordScript, type ReportThemeColors } from './report-formats';

/**
 * AI 运行编排（Tauri WebView 浏览器版）。从 apps/api/src/modules/scripts/scripts.service.ts 忠实移植：
 * 错误码（RUN.*、QUOTA.*、PROJECT.DUP_FILE）、run 状态机（pending→running→paused→done/failed/cancelled）、
 * pendingConfirm 单次开工确认、agentTrace/agentConfirmCount/requirePlanConfirm 全部按源。
 *
 * 绑定替换（与源一致但换实现；Node→Tauri 适配）：
 * - PgStore<RunRecord>        → deps.stores.runs（IpcStore，异步——所有 .get/.update/.create/.list 前 await）
 * - PgStore<AiSession>        → deps.stores.conversations
 * - PgStore<ProjectRecord>    → deps.stores.projects
 * - OfficeClientService       → deps.office（字节 base64；fetch 走 tauri-plugin-http）
 * - ProjectsService           → deps.projects（本地 ProjectsService，异步）
 * - node:fs / node:path      → ipc-fs（异步）/ ./path（Windows 风格）
 * - Buffer                   → base64（btoa/atob；字节经 ipc-fs 传输）
 * - node:crypto.randomUUID   → 全局 crypto.randomUUID()
 * - process.env.*            → CLIENT_CONFIG（常量默认，可被 Vite 构建期 env 覆盖）
 * - points.assertBalance      → drop（LLM 代理在服务器断言余额）
 * - 并发（Pg SQL 计数）         → 内存扫 runs store 计数限 2（单用户桌面等价；源按 userId 过滤，桌面全局等价）
 * - expirePendingConfirms     → 扫 runs 按 sessionId
 * - config.get(vbaSecurityPolicy) → 不传（office 默认严格，桌面无 admin config）
 */
export interface RunServiceDeps {
  stores: { runs: IpcStore<RunRecord>; projects: IpcStore<ProjectRecord>; conversations: IpcStore<AiSession> };
  dataDir: string;
  filesDir: string;
  office: OfficeClient;
  projects: ProjectsService;
}

/** agent 工作区文件：name=工作区唯一名（重名去重后），path=源文件磁盘路径 */
export type AgentWorkspaceFile = { name: string; path: string };

/** 脚本产出增量落地器：land 运行中逐文件落地，finalize 结束时兜底补登 manifest。
 *  `place` 给报表定义用：它不经 `<share>/<runId>/` 暂存，直接由内容写进项目树。
 *  `land` 返回落成的那一份（去重命中/源不存在/配额中止时 undefined）——报表工具要把「刚产出的表格」
 *  提前落进项目当数据源，得拿到它的项目路径（见 `landProducedFile`）。 */
interface ScriptOutputRegistrar {
  land: (relPath: string, sourceAbs: string) => Promise<ProjectFileItem | undefined>;
  place: (name: string, content: string) => Promise<ProjectFileItem>;
  finalize: (relPaths: string[]) => Promise<void>;
}

/** 文件的工作区相对路径名：根级=文件名；在文件夹内=「文件夹路径/文件名」（如 A/B/数据.xlsx）。
 *  同名文件来自不同文件夹时，agent 用完整路径区分，不靠改名。 */
export function workspaceNameOf(file: { group?: string; name: string }, groups: ProjectGroup[]): string {
  if (!file.group) return file.name;
  const byId = new Map(groups.map((g) => [g.id, g]));
  const parts: string[] = [];
  let cur: ProjectGroup | undefined = byId.get(file.group);
  while (cur) {
    parts.unshift(cur.name);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return parts.length ? `${parts.join('/')}/${file.name}` : file.name;
}

/** 工作区文件名去重：与已占用的名字（existing）冲突时，追加 (2)/(3)… 保留扩展名，保证 agent 按名可区分同一批中的同名文件 */
export function dedupeWorkspaceNames(files: { name: string; path: string }[], existing: Iterable<string>): AgentWorkspaceFile[] {
  const used = new Set(existing);
  return files.map((f) => {
    let name = f.name;
    if (used.has(name)) {
      const dot = name.lastIndexOf('.');
      const base = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot) : '';
      let n = 2;
      while (used.has(`${base} (${n})${ext}`)) n += 1;
      name = `${base} (${n})${ext}`;
    }
    used.add(name);
    return { name, path: f.path };
  });
}

/** 产出文件撞名 → 追加「 (n)」后缀（保留扩展名），避开已占用名（land 覆盖撞锁回退用） */
function bumpOutputName(name: string, used: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let n = 1;
  let next = `${stem} (${n})${ext}`;
  while (used.has(next)) {
    n += 1;
    next = `${stem} (${n})${ext}`;
  }
  return next;
}

/**
 * 收工挑「会话名分组」时**该拿哪个 id 去查会话名**。
 *
 * ⚠️ 这一格单独拎出来是因为**它错了一次、而且错得完全无声**（2026-10-02）：
 * 第 3 期换源后 `run.sessionId` 变成了 旧会话形式（`<会话id>-<哈希8>@<本次启动>`），
 * 而 `conversations` 表按**裸会话 id** 存 —— 拿 旧会话形式去查**恒 miss**，
 * 于是每一轮产出都静默落进「AI 产出」，**"落进会话名文件夹"这条策略自始至终没生效过**。
 * 两个字段长得像、用途完全不同：`sessionId` 是会话**句柄**（取消/续跑/过滤），
 * `aiSessionId` 才是会话**身份**（查名字）。老 run 没有后者，回落到前者（那时它是裸的）。
 */
export function sessionGroupKeyOf(run: Pick<RunRecord, 'aiSessionId' | 'sessionId'>): string | undefined {
  return run.aiSessionId ?? run.sessionId;
}

/** 这份产出该**覆盖谁**（`placeFile` 落盘前问的那一句）。返回 undefined = 本轮新增。
 *
 *  两处同名落点，顺序就是优先级：
 *  ① **输入文件**——产出名与某个输入文件同名，意思是「用户要的就是改这份」（系统提示词的
 *     【改原件 vs 出新件】）。**这一格必须跨分组找**：用户自己上传的原件通常不在会话分组里
 *     （那是 AI 产出住的地方），只按分组找的话，「同名更新」会退化成「在 AI 产出分组里另起一份
 *     同名副本」，而原件岿然不动——屏幕上就是「又多了一个文件」，正是要修的那个现象。
 *  ② 会话分组里的同名产出——同一份产物被重做（再次执行 / 换主题重渲染），沿用原语义。
 *
 *  **模板不进第①格**：它也是一份 workspace 输入（agent 要照它的格式产出），但它是**参考件**，
 *  产出覆盖它等于把用户的模板毁了。调用方传 `run.inputFileIds`（模板不在里面）就是这个原因。
 *
 *  输入清单里**同名多份**（不同文件夹下的同名文件）时取靠前的那一份：`f.name` 不含文件夹路径，
 *  这一层分辨不出来，而按顺序取与 `files.find` 的既有读法一致。 */
export function overwriteTargetOf(
  files: readonly ProjectFileItem[],
  inputFileIds: readonly string[] | undefined,
  groupId: string | undefined,
  outName: string,
): ProjectFileItem | undefined {
  const byId = new Map(files.map((f) => [f.id, f]));
  for (const id of inputFileIds ?? []) {
    const f = byId.get(id);
    if (f?.name === outName) return f;
  }
  return files.find((f) => (f.group ?? undefined) === groupId && f.name === outName);
}

/** 会话名 → 同名产出分组（单行）：同步改名（改分组名不影响会话名）。与源一致 */
function syncGroupNameOnSessionRename(groups: ProjectGroup[], oldName: string, newName: string): boolean {
  if (oldName === newName) return false;
  const group = groups.find((g) => g.name === oldName && !g.parentId);
  if (!group) return false;
  if (groups.some((g) => g.id !== group.id && g.name === newName && !g.parentId)) return false;
  group.name = newName;
  return true;
}

/** 生成默认会话名：「会话 1」「会话 2」…（序号即名称的一部分，重命名时连同编辑）。与源一致 */
function defaultSessionName(existingNames: string[]): string {
  // 新会话名跟界面语言走；查重时把两种语言的写法都算上（切过语言的库里有存量「会话 N」）
  const make = (n: number): string =>
    i18n.t('ai.session.defaultName', { defaultValue: '会话 {{n}}', n });
  let n = 1;
  while (
    existingNames.includes(make(n)) ||
    existingNames.includes(`会话 ${n}`) ||
    existingNames.includes(`Conversation ${n}`)
  ) {
    n += 1;
  }
  return make(n);
}

/** 会话列表摘要：按最近更新降序，带消息数 */
function summarizeSessions(sessions: AiSession[]): AiSessionSummary[] {
  return sessions
    .map((s) => ({ id: s.id, name: s.name, updatedAt: s.updatedAt, messageCount: s.messages?.length ?? 0 }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** JS 字符串里的裸换行 → `\n`（模型生成的报表脚本常见错：单引号字符串跨行，整段脚本语法错误，页面全空）。 */
function patchNewlinesInStrings(code: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  let escape = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    const next = code[i + 1];
    if (lineComment) {
      out += ch;
      if (ch === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      out += ch;
      if (ch === '*' && next === '/') {
        out += next;
        i++;
        blockComment = false;
      }
      continue;
    }
    if (quote) {
      if (escape) {
        out += ch;
        escape = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escape = true;
        continue;
      }
      if (ch === quote) {
        out += ch;
        quote = null;
        continue;
      }
      if (ch === '\r') continue;
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      lineComment = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      out += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    out += ch;
  }
  return out;
}

/** 内联脚本语法检查不过时，尝试修裸换行后再检查；修好才替换。 */
function fixBrokenInlineScripts(html: string): { html: string; fixed: boolean } {
  let fixed = false;
  const out = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (m, attrs: string, code: string) => {
    if (/\bsrc\s*=/.test(attrs) || !code.trim()) return m;
    try {
      // eslint-disable-next-line no-new-func
      new Function(code);
      return m;
    } catch {
      /* 尝试修复 */
    }
    const patched = patchNewlinesInStrings(code);
    if (patched === code) return m;
    try {
      // eslint-disable-next-line no-new-func
      new Function(patched);
      fixed = true;
      return `<script${attrs}>${patched}</script>`;
    } catch {
      return m;
    }
  });
  return { html: out, fixed };
}

/** 收工前自检工作区根目录的 HTML：修掉内联脚本里的裸换行（不改其它内容）。 */
async function autoFixHtmlOutputs(workspace: string): Promise<void> {
  const names = await listDir(workspace).catch(() => [] as string[]);
  for (const full of names) {
    if (!/\.html?$/i.test(full)) continue;
    try {
      const html = await readText(full);
      const { html: next, fixed } = fixBrokenInlineScripts(html);
      if (fixed) await writeText(full, next);
    } catch {
      /* 读不了/不是文件：跳过 */
    }
  }
}

/** 桥上那次 `confirm` 的应答口：把用户的选择交回挂起的工具调用（方案 §2.6）。 */

/**
 * AI 运行编排服务（RunService）：run 的落库/收工/取消，与 sessions。
 */
/** 把一次抛出来的错落进 run 的三格（message / code / params）。照 8e1028a^ 那份搬回——
 *  报表那两条入口的 catch 分支用它，与今天别处那几句 `run.error = …` 是同一件事的完整版
 *  （那几句只写 message，丢了 code 与 params）。 */
function persistRunError(run: RunRecord, e: unknown): void {
  const { message, code, params } = normalizeError(e);
  run.error = message;
  run.errorCode = code;
  run.errorParams = (params ?? {}) as Record<string, string | number>;
}

/* ── 报表保存链路的两件模块级小东西（2026-10-09 从 8e1028a^ 搬回）── */
/** `publishReportArtifacts` / `publishReportDoc` 的结论。`refusal` 是「一个字都没落」时
 *  给人看的那句话（见 `publishReportArtifacts` 里物化数据那一段），调用方据此换自己的话术。 */
interface PublishOutcome {
  published: boolean;
  refusal?: string;
}

/** report-save 的失败 → 给**手改过 JSON 的人**看的一句话。sidecar 的 message 只有「报表有 N 处
 *  需要修正」，点不出是哪一处，手改者拿它无从下手；真正的信息在 errors[] 里，取第一条就够定位。
 *  与 `reportIssuesMd` 同口径（path + message + code + 可用/可选），只是压成一行（弹的是 toast）。 */
function reportErrorDetail(r: {
  message?: string;
  category?: string;
  errors?: { path: string; code: string; message: string; available?: unknown[]; allowed?: unknown[] }[];
}): string {
  const head = r.message ?? r.category ?? '';
  const first = r.errors?.[0];
  if (!first) return head;
  const extra = [
    first.allowed?.length ? `可选：${first.allowed.join('/')}` : '',
    first.available?.length ? `可用：${first.available.join('/')}` : '',
  ]
    .filter(Boolean)
    .join('；');
  const total = r.errors?.length ?? 0;
  const more = total > 1 ? `；共 ${total} 处` : '';
  return `${head}。第一处 \`${first.path}\`：${first.message}（${first.code}）${extra ? ` ${extra}` : ''}${more}`;
}

export class RunService {
  /** 进行中 run 的取消信号：cancelRun 触发 abort；agent 循环/executeRun/媒体转换据此中断 */
  private readonly runCancellations = new Map<string, AbortController>();
  /** 模板文件 → 提示词「目标格式参考」文本块（进程内缓存，size 变自动失效） */
  /** 本次 run 里 data_exec 产出过的表格（工作区相对名，按产出先后）。报表工具在用户/模型**没点名用哪张表**
   *  时要靠它找到刚造出来的那份数据——产出只活在沙箱工作区，不看这份记录就只剩「workspace 里没有表格」。 */

  /**
   * 面板里的「一段对话」→ dsh 的「一个会话」。
   *
   * 为什么要标签：用户在「AI 设置」里改了配置（地址 / Key / 模型名）之后，
   * **下一条消息起换一个新会话**——界面上的对话记录还在，但模型不再记得之前的上下文。
   *
   * ⚠️ dsh 的会话只 create 不 resume（对已存在的 sessionId 再 create 报 `already exists`），
   *    所以"换会话"只能靠换 id：`dshIdOf()` 把指纹缀在调用方给的会话 id 后面。
   *    键是**调用方给的会话 id**（不带标签）：run 记录、面板的会话归类、`endDshSession` 都用它。
   */
  private readonly dshSessions = new Map<string, { id: string; fingerprint: string }>();

  /**
   * 调用方的会话 id + 路由指纹 + **进程代次** → 真正给 dsh 用的会话 id。
   *
   * ⚠️ 代次不是装饰：dsh 在 DSH_HOME 里**持久化建过的会话 id**，同一个 id 在新进程里
   *    再 create 会直接报 `session "…" already exists`（真机踩过：停掉伴随窗会话后
   *    同一段对话再发一句就失败）。所以每次**新起进程**都换一个代次；只有复用一个活着的
   *    进程时才沿用旧 id（多轮记忆靠它）。
   */
  private dshIdOf(conversationId: string, fingerprint: string, generation: string): string {
    return `${conversationId}#${fingerprint}#${generation}`;
  }

  constructor(private readonly deps: RunServiceDeps) {}

  // ================= 应用重启对账 =================

  /** 重启后把上次会话遗留的「执行中/排队中」run 判为中断（agent 进程已死，无法继续）。
   *   - pending（排队未起）→ 中断
   *   - running 且无 pendingConfirm（执行中无确认点）→ 中断
   *   - running+pendingConfirm（等用户确认）与 paused 保留：确认/续跑路径可用，不算卡死。
   *  不清理会两害：前端永久显示「执行中」，且并发计数（上限 2）被残留 run 占死，新任务起不来。 */
  async reconcileStaleRuns(): Promise<void> {
    const stale = (await this.deps.stores.runs.list()).filter(
      (r) => r.status === 'pending' || (r.status === 'running' && !r.pendingConfirm),
    );
    for (const r of stale) {
      r.status = 'failed';
      r.finishedAt = new Date().toISOString();
      r.error = '上次执行已中断，请重新发送';
      r.errorCode = 'RUN.INTERRUPTED';
      r.errorParams = undefined;
      r.pendingConfirm = undefined;
      r.agentResumeMessages = undefined;
      await this.deps.stores.runs.update(r);
    }
  }

  /** 主面板取样：与小窗统一规则。
   *  - 默认：只取【第一个非模板】xlsx/xlsm 输入文件 → 全部表 + 前 DEFAULT_SAMPLE_ROWS 行（同小窗）。
   *  - 用户提示词优先：提到文件名 → 取样这些文件；提到表名/行数 → 应用（parseSampleHints）。
   *  其余文件只在文件清单里（agent 用工具读）。 */

  // ⚠️ 2026-10-01 第 5 期大删除：这里原来是**整个旧 agent 底座**——

  //    `runScript` / `runAgentPipeline` / `runAgentContinue` / `resumeAgent` / `reviseAgentPlan` /

  //    `replayToolPlan` / 16 个工具的客户端实现 / 媒体逐页识别 / 报表取数与发布，约 1500 行。

  //    第 3、4 期把两个入口都换成了 Agent，这一簇**已经 0 引用**，随第 5 期删掉。

  //    留下的 `cancelRun`（下面）仍然要用——取消要落终态，与 agent 是谁无关。


  /** 落「已取消」终态（取消的唯一出口：清掉待确认与续跑残留，写 finishedAt）。

   *  ⚠️ 2026-10-01 第 5 期：它一度被那一刀误删（`cancelRun` 还在用），按原样补回来。 */

  /** 运行中撞存储配额：置 failed + 写结构化配额错误（code/params 供前端本地化）。flag 保证只处理一次。

   *  ⚠️ 2026-10-01 第 5 期：它一度随 `executeRun` 一起被误删（收工那条路还在用），按原样补回。 */

  private async abortRunAtQuota(run: RunRecord, flag: { flag: boolean }, e: unknown): Promise<void> {

    if (flag.flag) return;

    flag.flag = true;

    run.status = 'failed';

    const { message, code, params } = normalizeError(e);

    run.error = message ?? '存储空间已满：本次运行已达存储上限已停止，已产出文件保留，可清理后重跑';

    run.errorCode = code;

    run.errorParams = (params ?? {}) as Record<string, string | number>;

    run.finishedAt = new Date().toISOString();

    await this.deps.stores.runs.update(run);
  }


  private async finishCancelled(run: RunRecord): Promise<RunRecord> {

    if (run.status === 'cancelled') return run;

    run.status = 'cancelled';

    run.error = '已取消';

    run.errorCode = undefined;

    run.errorParams = undefined;

    run.pendingConfirm = undefined;

    run.agentResumeMessages = undefined;

    run.finishedAt = new Date().toISOString();

    await this.deps.stores.runs.update(run);

    return run;

  }

  async cancelRun(runId: string, userId?: string): Promise<RunRecord> {
    const run = await this.getRunOwned(runId, userId);
    if (run.status !== 'pending' && run.status !== 'running' && run.status !== 'paused') return run; // 终态无可取消
    // **dsh 那一轮在进程内跑**，abort 信号管不到它——得走桥上的 `agent.cancel`
    // （SDK 协议线上没有取消方法，这一条是插件暴露的）。
    // 判据用 sessionId 对上"当前这个 dsh 会话"：不对上的话，取消一个别的会话的 run
    // 会把正在跑的那个会话一起打掉。
    const live = run.sessionId ? this.dshSessions.get(run.sessionId) : undefined;
    if (live) {
      await dshCancel(live.id).catch(() => undefined);
    }
    // abort 本地 Agent 的模型请求 / Python 执行 / 收工链
    this.runCancellations.get(runId)?.abort();
    // 暂停中取消：resolve 暂停信号让阻塞的逐页循环醒来，走下一轮的 isCancelled 检查终止
    // 写库前重读：并发 executeRun 已落 done/failed 则尊重终态，不覆盖（取消晚于完成）
    const fresh = await this.deps.stores.runs.get(runId);
    if (!fresh || (fresh.status !== 'pending' && fresh.status !== 'running' && fresh.status !== 'paused')) return fresh ?? run;
    return this.finishCancelled(fresh);
  }

  // ================= 脚本执行 =================

  /** 写入脚本 + 沙箱执行 + 更新 run（同步；脚本源码一并存库供「查看脚本」）。
   *  onDone：执行成功后、落 done 前注册产出（AI 产出复制进项目库）。先注册再落 done，
   *  保证前端轮询命中 done 时 outputFiles 与项目文件库必然已就绪，避免「结果 0 / 树不刷新」竞态。 */

  // ⚠️ 2026-10-01 第 5 期：这里原来是 `executeRun`（脚本写入 + 沙箱执行 + 落 run）——

  //    它服务的是"AI 生成脚本"那条老路，已随旧底座删掉。

  private async createScriptRegistrar(
    project: ProjectRecord,
    run: RunRecord,
    seededLanded: ReadonlySet<string>,
    opts: { batchId?: string; prov?: VersionProvenance; groupId?: string; atRoot?: boolean } = {},
  ): Promise<ScriptOutputRegistrar> {
    /* 会话同名分组 **按需建**（`ensureGroup`）。
     *
     * 用户口径 2026-10-08：「目录树也不要显示小面板相关的内容」。这个分组从前在**建句柄时**
     * 就建出来了 —— 每一轮 Agent 会话（包括画布底部那张小卡片）**不管有没有产出**都会在项目里
     * 留一个空文件夹（实测：小卡片聊了一句，树上多出一个「未命名-6.ick · 画布助手」，
     * 里面一份文件都没有）。现在挪到第一次真要落文件时：没有产出的会话**一个文件夹都不留**，
     * 有产出的照旧落进同名分组（落点行为一个字没变）。
     * ⚠️ 分组名要查会话表，所以这一个是 async 的 —— 只在 `placeFile` 里 await 一次，之后走缓存。 */
    let groupId: string | undefined;
    let usedNames: Set<string> | undefined;
    /** **「就落根目录」这个裁决位**（用户口径 2026-10-12：「根目录新建报表不显示文件」）。
     *  `opts.atRoot` 是调用方点名的；下面 `run.reportPath` 那条路会**接手**它 —— 那份定义本来
     *  就在根目录 ⇒ 保存 / 换主题 / 重出都不许把它挪进会话分组。
     *  缺省 false = 老行为（按会话名建分组），一个字节不变。 */
    let atRoot = opts.atRoot === true;
    const ensureGroup = async (): Promise<{ groupId: string | undefined; usedNames: Set<string> }> => {
      /* ⚠️ 判「算过了没有」只能用 `usedNames` 这个**独立**标志：根目录那一档的 `groupId`
       *   正是 `undefined`，写成 `if (groupId && usedNames)` 会让它每次落文件都重算一遍
       *    （重算本身是幂等的，所以不报错 —— 只是白跑，且把「落到哪」这件事变成不确定的）。 */
      if (usedNames) return { groupId, usedNames };
      // 会话同名分组：**用裸会话 id 查**（判据与理由在 `sessionGroupKeyOf`）
      const sessionKey = sessionGroupKeyOf(run);
      let groupName = sessionKey ? (await this.deps.stores.conversations.get(sessionKey))?.name?.trim() : undefined;
      if (!groupName) groupName = 'AI 产出';
      // 调用方点名了分组就直接用它——**按 id 找、不限层级**。`placeFile` 认的是 `f.group === groupId`，
      // 只认 id 不认层级，所以嵌套文件夹天然成立；而下面那条按会话名找的老路只看顶层分组，
      // 落不进被点的子文件夹。
      // 点与写之间那个文件夹被删/改了名就落到老路（报表仍在，只是进了「手工报表」，不是丢失）。
      let group = opts.groupId ? project.groups?.find((g) => g.id === opts.groupId) : undefined;
      // 已经发布过的 run：落回**它自己所在的那个分组**。文件夹行建出来的报表住在任意层级的分组里，
      // 而保存/换主题/重出这些入口都没有 `groupId`（只有创建那一步有），照旧按会话名找就会在
      // 「手工报表」里另起一套、把原文件夹那份撇成永远不更新的旧文件。`reportPath` 就是树里那份
      // json 的路径（首次发布前为空，那时本就该走下面那两条）。
      if (!group && run.reportPath) {
        const self = (project.files ?? []).find((f) => f.path === run.reportPath);
        /* 找到那份定义了：**它在哪个分组就落回哪个分组**；它本来就在**根目录** ⇒ 就留在根目录。
         * 「找到了、但 `group` 是空的」是**根目录产物**的记号，不是「没找到」—— 两者混为一谈的
         * 话，根目录报表保存一次就会在「手工报表」里另起一套，把根目录那份撇成永远不更新的旧文件
         * （正是上面那段注释里那个坑的另一面）。 */
        if (self) atRoot = !self.group;
        if (self?.group) group = project.groups?.find((g) => g.id === self.group);
      }
      if (!group && !atRoot) {
        // 分组撞名自动加后缀（如「销售分析-2」），保证同级分组不重名
        group = project.groups?.find((g) => g.name === groupName && !g.parentId);
        if (!group) {
          if (hasSiblingSameName(project.groups ?? [], project.files, 'group', undefined, groupName)) {
            let n = 2;
            while (hasSiblingSameName(project.groups ?? [], project.files, 'group', undefined, `${groupName}-${n}`)) n += 1;
            groupName = `${groupName}-${n}`;
          }
          project.groups ??= [];
          project.groups.push({ id: crypto.randomUUID(), name: groupName, parentId: undefined });
          group = project.groups[project.groups.length - 1];
        }
      }
      // `group` 空 = **落根目录**（`groupId` 留 `undefined`，`makeFileItem` 那头 `group: undefined`）
      groupId = group?.id;
      // 撞名索引：已有同分组文件名（Set，避免 O(N²) 扫描）。根目录那一档就是「没有 group 的那些」
      usedNames = new Set(project.files.filter((f) => (f.group ?? undefined) === groupId).map((f) => f.name));
      return { groupId, usedNames };
    };
    const landed = new Set<string>(seededLanded);
    run.landedRelPaths ??= [];
    // 配额撞顶标志：只 abort 一次
    const quotaAborted = { flag: false };

    // 报表产物的版本出处：整轮 run 是常量，算一次即可（非报表 run 得到 undefined）。
    // 复用同一个 run 的重渲染（换主题）由调用方传入自己的 prov/batchId —— 见 opts 注释。
    const prov = opts.prov ?? reportProvenance(run, project);
    const batchId = opts.batchId ?? run.id;

    const placeFile = async (
      outName0: string,
      size: number,
      write: (dest: string) => Promise<void>,
    ): Promise<ProjectFileItem> => {
      /* 分组**此刻才建**（见 `ensureGroup` 那段注释）：`gid` / `names` 是这一轮共用的那一份，
         同一轮里第一次落文件时算出来，后面几次落文件直接复用。 */
      const { groupId: gid, usedNames: names } = await ensureGroup();
      /** **画布落盘前按岛重画一遍**（`.ick`）——名字还没顺延，先用 `outName0`
       *  这一族判（顺延只改 `(2)` 那种尾巴，后缀不会变）。岛读不出来时原样不动（老画布不进编辑器）。
       *  理由与踩过的坑都在 `normalizeCanvasHtml` 那段注释里：这台机器上模型只写岛 ⇒ 预览是旧的、
       *  只写正文 ⇒ 用户存一次盘就把它抹了。判据放在**落地这一条路**上，写的人就只用对岛负责。 */
      const writeLanding = async (dest: string): Promise<void> => {
        await write(dest);
        if (!/\.ick$/i.test(outName0)) return;
        const raw = await readText(dest).catch(() => null);
        if (raw === null) return;
        try {
          const fixed = normalizeCanvasHtml(outName0, raw);
          if (fixed !== raw) await writeText(dest, fixed);
        } catch {
          /* 🔴 **归一化是加分项，不是硬要求**：模型写了一个读不下去的岛时，宁可让这份文件按原样落地
             （用户在编辑器里看到的是「没有可编辑的模型」那一句），也**不能让整轮 run 炸掉** ——
             那会连这一轮别的产出一起丢，而屏幕上只报一个看不懂的写入失败。 */
        }
      };
      // 运行中硬顶：写盘前校验配额（单文件 + 用户总量），撞顶中断本次运行并杀沙箱
      try {
        await this.deps.projects.assertQuota(project.userId, 1, size);
      } catch (e) {
        // 传入具体配额原因，run.error 保留它供前端按类型展示
        await this.abortRunAtQuota(run, quotaAborted, e);
        throw e;
      }
      let outName = outName0;
      // 同名更新的两处落点，输入文件优先 —— 判据本身在 `overwriteTargetOf`（有判据）。
      // 撞锁（被 Excel/WPS 打开）走下面的顺延命名，不炸 run。
      const existing = overwriteTargetOf(project.files ?? [], run.inputFileIds, gid, outName);
      if (existing) {
        // batchId：报表两件套由同一轮 run 依次落树，各自拍一版；不给批次号就
        // 只能靠秒级时间戳归并，三次写盘跨秒时同一轮会被读成两条时间线
        await snapshotOfFile(this.deps.dataDir, existing, 'ai-main', prov, batchId).catch(() => {});
        try {
          await writeLanding(existing.path);
          const [size2] = await stat(existing.path);
          existing.size = size2;
          run.outputFiles ??= [];
          // 同一份产物被重落（换主题复用同一个 run）不该在产出清单里堆成多行
          if (!run.outputFiles.some((f) => f.path === existing.path)) run.outputFiles.push(existing);
          // 就地更新过的那几份单独记一份 id：结果卡片据此说「已更新 X」而不是让用户以为又多了一份
          // （见 `run.updatedFileIds` 的类型注释）。只在第一次记，同一份被重落两次不重复。
          run.updatedFileIds ??= [];
          if (!run.updatedFileIds.includes(existing.id)) run.updatedFileIds.push(existing.id);
          await this.deps.stores.runs.update(run);
          await this.deps.projects.updateFiles(project);
          return existing;
        } catch {
          outName = bumpOutputName(outName, names);
        }
      }
      if (names.has(outName)) outName = bumpOutputName(outName, names);
      names.add(outName);
      // 写入项目路径可能撞锁（未注册残留文件被 Excel/WPS 打开，os error 32）→ 顺延下一序号避开锁，彻底不让「被占用」炸掉 run
      const dot0 = outName.lastIndexOf('.');
      const stem0 = dot0 > 0 ? outName.slice(0, dot0) : outName;
      const ext0 = dot0 > 0 ? outName.slice(dot0) : '';
      let seq = 2;
      let dest = '';
      for (;;) {
        dest = await this.nextOutputPath(project, gid, outName);
        try {
          await writeLanding(dest); // 写副本而非引用：删除项目文件不会误删 run 产出
          break;
        } catch (e) {
          if (seq > 50) throw e;
          do {
            outName = `${stem0} (${seq})${ext0}`;
            seq += 1;
          } while (names.has(outName));
          names.add(outName);
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      const item = await this.deps.projects.makeFileItem(dest, outName, gid);
      run.outputFiles ??= [];
      run.outputFiles.push(item);
      await this.deps.stores.runs.update(run);
      await this.deps.projects.addFile(project, item);
      return item;
    };

    const land = async (relPath: string, sourceAbs: string): Promise<ProjectFileItem | undefined> => {
      // 同步去重：先查 Set 再落地
      if (quotaAborted.flag) return undefined;
      if (landed.has(relPath)) return undefined;
      if (!(await exists(sourceAbs))) return undefined;
      const [size] = await stat(sourceAbs);
      const item = await placeFile(basename(sourceAbs), size, (dest) => copyFile(sourceAbs, dest));
      landed.add(relPath);
      run.landedRelPaths!.push(relPath);
      return item;
    };

    /** 直接以内容落进项目树（不给 `<share>/<runId>/` 暂存）。目前只有报表定义（`.json`）走这里：
     *  它是全局唯一那份，写进树就等于发布，`run.reportPath` 随后指向落成的文件。 */
    const place = async (name: string, content: string): Promise<ProjectFileItem> => {
      // 已经因配额撞顶中止过就不再走一遍 abort（见 placeFile）
      if (quotaAborted.flag) throw new Error('storage quota exceeded');
      return placeFile(name, new TextEncoder().encode(content).length, (dest) => writeText(dest, content));
    };

    const finalize = async (relPaths: string[]): Promise<void> => {
      for (const rel of relPaths ?? []) {
        if (landed.has(rel)) continue;
        await land(rel, join(this.deps.office.shareDir, run.id, rel));
      }
    };
    return { land, place, finalize };
  }

  // ================= 本地 Agent 一轮的落地句柄 =================

  /**
   * **发一轮本地 Agent 会话**。
   *
   * 顺序（每一步都有理由）：
   *   1. **备料**：把选中的文件拷进会话工作区（`inputs/` / `templates/`）；
   *   2. **建 run**：先落库再跑，中途崩了也有审计行；
   *   3. **本地 Agent 循环**：模型输出 JSON 动作 → 客户端执行 → 结果回填；
   *   4. **收工**：按 `present` 声明把产出搬进项目树。
   *
   * 停止由 `cancelRun` 的 AbortController 负责；远程接口没有需要按会话回收的进程。
   */
  async sendAgentTurn(opts: {
    routing: { agent: AiEndpoint; vision?: AiEndpoint }
    projectId: string
    sessionId: string
    /** **裸的 AI 会话 id**（`conversations` 表的键）——收工给产出挑分组要用它查会话名。 */
    aiSessionId?: string
    text: string
    fileIds: string[]
    templateFileIds?: string[]
    extraInputs?: { name: string; path: string }[]
    userId?: string
    onState?: (s: AgentSessionState) => void
    onRun?: (run: RunRecord) => void
    /** 模型调 `confirm` 时把请求交给界面；界面必须最终 accept/cancel。 */
    onConfirmRequest?: (req: ConfirmRequest) => void
    /** 模型申请授权时把请求交给界面。 */
    onApprovalRequest?: (req: ApprovalRequest) => void
    language?: string
  }): Promise<RunRecord> {
    const project = await this.deps.projects.getOwned(opts.projectId, opts.userId);
    const picked = opts.fileIds.length
      ? await this.deps.projects.getFilesByIds(opts.projectId, opts.fileIds, opts.userId)
      : [];
    const templateIds = new Set(opts.templateFileIds ?? []);

    // ---- 1. 备料 ----
    const workspace = this.workspaceOf(opts.sessionId);
    await ensureDir(IPC_STAGE_FS, workspace);
    await clearWorkspace(IPC_STAGE_FS, workspace);
    // 报表请求：把随包 ECharts 放进工作区，供 skill 内联进单文件 HTML
    if (/报表|报告|看板|分析/.test(opts.text)) {
      try {
        const { default: echartsRaw } = await import('echarts/dist/echarts.min.js?raw');
        await ensureDir(IPC_STAGE_FS, `${workspace}\\assets`);
        await writeText(`${workspace}\\assets\\echarts.min.js`, echartsRaw);
      } catch {
        /* 缺资产不挡这一轮 */
      }
    }
    const staged = await stageInputs(IPC_STAGE_FS, {
      workspace,
      groups: project.groups ?? [],
      templateIds,
      files: picked.map((f) => ({ id: f.id, name: f.name, path: f.path, group: f.group })),
    });
    const extraStaged: { name: string; wsPath: string; srcPath: string }[] = [];
    {
      const used = new Set(staged.inputs);
      for (const e of opts.extraInputs ?? []) {
        if (!e || !e.name || !e.path) continue;
        try {
          const dir = `${workspace}\\${INPUTS_DIR}`;
          await ensureDir(IPC_STAGE_FS, dir);
          const name = used.has(e.name) ? `定义-${e.name}` : e.name;
          used.add(name);
          const wsPath = `${dir}\\${name}`;
          await copyFile(e.path, wsPath);
          extraStaged.push({ name, wsPath, srcPath: e.path });
        } catch {
          /* 拷不进去就少一份上下文：不挡这一轮 */
        }
      }
    }
    const wsFiles: AgentWorkspaceFile[] = [
      ...staged.inputs.map((n) => ({ name: `${INPUTS_DIR}/${n}`, path: `${workspace}\\${INPUTS_DIR}\\${n.replace(/\//g, '\\')}` })),
      ...staged.templates.map((n) => ({ name: `${TEMPLATES_DIR}/${n}`, path: `${workspace}\\${TEMPLATES_DIR}\\${n.replace(/\//g, '\\')}` })),
      ...extraStaged.map((e) => ({ name: `${INPUTS_DIR}/${e.name}`, path: e.wsPath })),
    ];

    // ---- 2. 建 run ----
    const run: RunRecord = {
      id: crypto.randomUUID(),
      projectId: opts.projectId,
      ...(opts.userId ? { userId: opts.userId } : {}),
      sessionId: opts.sessionId,
      ...(opts.aiSessionId ? { aiSessionId: opts.aiSessionId } : {}),
      status: 'running',
      mode: 'agent',
      inputFileIds: opts.fileIds,
      ...(opts.templateFileIds?.length ? { templateFileIds: opts.templateFileIds } : {}),
      outputs: [],
      createdAt: new Date().toISOString(),
    } as RunRecord;
    await this.deps.stores.runs.create(run);
    opts.onRun?.(run);

    const turn = await this.beginAgentTurn(run, project);
    const ctrl = new AbortController();
    this.runCancellations.set(run.id, ctrl);

    /** 把模型给的工作区相对路径钉死在 workspace 内。 */
    const wsPath = (p: string): string => {
      const raw = String(p ?? '').replace(/^[\\/]+/, '').replace(/\//g, '\\');
      const abs = /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('\\\\') ? raw : `${workspace}\\${raw}`;
      const root = workspace.replace(/[\\/]+$/, '').toLowerCase();
      const low = abs.replace(/[\\/]+$/, '').toLowerCase();
      if (low !== root && !low.startsWith(`${root}\\`)) throw new Error(`路径不在工作区内：${p}`);
      return abs;
    };

    const tools = {
      list: async (): Promise<string[]> => {
        const out: string[] = [];
        for (const sub of ['', INPUTS_DIR, TEMPLATES_DIR]) {
          const dir = sub ? `${workspace}\\${sub}` : workspace;
          const names = await listDir(dir).catch(() => [] as string[]);
          const dirPrefix = dir.replace(/[\\/]+$/, '').replace(/\//g, '\\');
          for (const n of names) {
            const full = n.replace(/\//g, '\\');
            // listDir 返回完整路径：只把相对工作区的部分交给模型
            const rel = full.toLowerCase().startsWith(`${dirPrefix.toLowerCase()}\\`)
              ? full.slice(dirPrefix.length + 1)
              : (full.split(/[\\/]/).pop() ?? full);
            out.push(sub ? `${sub}/${rel.replace(/\\/g, '/')}` : rel.replace(/\\/g, '/'));
          }
        }
        return out;
      },
      read: async (p: string): Promise<string> => readText(wsPath(p)),
      write: async (p: string, content: string): Promise<void> => {
        const abs = wsPath(p);
        await ensureDir(IPC_STAGE_FS, dirname(abs));
        await writeText(abs, content);
      },
      runPython: async (code: string) =>
        this.deps.office.runPython({ code, root: workspace, cwd: workspace, timeoutSec: 120 }),
      makeExcel: async (fileName: string, csv: string): Promise<void> => {
        const name = /\.xlsx$/i.test(fileName) ? fileName : `${fileName}.xlsx`;
        const out = wsPath(name);
        const tmp = `${workspace}\\${sanitizeFileName(name.replace(/\.xlsx$/i, ''))}.csv`;
        await writeText(tmp, csv);
        try {
          await this.deps.office.fileops('csv-to-xlsx', { path: tmp, out }, workspace);
        } finally {
          await deleteFile(tmp).catch(() => undefined);
        }
      },
    };

    let lastState: AgentSessionState | null = null;
    const takeState = (): AgentSessionState | null => lastState;
    try {
      const result = await runLocalAgent({
        sessionId: opts.sessionId,
        endpoint: opts.routing.agent,
        vision: opts.routing.vision,
        workspace,
        files: wsFiles,
        text: [describeStaged(staged), languageRule(opts.language), opts.text].filter(Boolean).join('\n\n'),
        language: opts.language,
        signal: ctrl.signal,
        onState: (s) => {
          lastState = s;
          run.agentTrace = s.tools.map((t, i) => ({
            seq: i + 1,
            tool: t.name,
            args: t.args,
            status: t.status,
            ...(t.result ? { markdown: t.result } : {}),
            ts: new Date().toISOString(),
          }));
          opts.onState?.(s);
        },
        onApproval: (req) =>
          new Promise<ApprovalOutcome>((resolve) => {
            if (!opts.onApprovalRequest) {
              resolve('cancelled');
              return;
            }
            opts.onApprovalRequest({
              runId: run.id,
              toolName: req.toolName,
              reason: req.reason,
              displayReason: req.displayReason,
              answer: resolve,
            });
          }),
        renderReport: async ({ formats, themeName, dataJson }) => {
          const th = (themeName ? themeByName(themeName) : undefined) ?? {
            bg: '#06131C',
            card: '#0C1E2B',
            border: '#16303F',
            text: '#D5EAF5',
            muted: '#7EA3B5',
            accent: '#0091EA',
            chart: ['#0091EA', '#00BCD4', '#3D5AFE', '#18FFFF', '#FFAB00', '#64DD17'],
          };
          const theme: ReportThemeColors = {
            bg: th.bg,
            card: th.card,
            border: th.border,
            text: th.text,
            muted: th.muted,
            accent: th.accent,
          };
          let raw = dataJson;
          if (!raw) {
            try {
              raw = await readText(`${workspace}\\_work\\report_data.json`);
            } catch {
              return [];
            }
          }
          let data: ReportData;
          try {
            data = JSON.parse(raw) as ReportData;
          } catch {
            return [];
          }
          const base = (picked[0]?.name ?? '报表').replace(/\.[^.]+$/, '');
          const files: string[] = [];
          const wants = (re: RegExp) => formats.length === 0 || formats.some((f) => re.test(f));
          // 工作区里已有的文件（**只认根目录**）：`fs_list_dir` 会递归返回子目录里的文件，
          // 不能拿 basename 直接判断——否则 inputs/ 里的源 xlsx 会被当成"已生成 Excel"。
          const wsRootNorm = workspace.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
          const wsNames = (await listDir(workspace).catch(() => [] as string[]))
            .filter((p) => {
              const n = p.replace(/\\/g, '/');
              const i = n.lastIndexOf('/');
              return i > 0 && n.slice(0, i).toLowerCase() === wsRootNorm;
            })
            .map((p) => basename(p));
          const hasExt = (ext: string) => wsNames.some((n) => n.toLowerCase().endsWith(ext));

          if (wants(/html/i) && !hasExt('.html')) {
            const fileName = `${base}_报表.html`;
            const { default: echartsRaw } = await import('echarts/dist/echarts.min.js?raw');
            const html = renderHtmlReport({ data, title: `${base}报表`, themeName, echartsJs: echartsRaw });
            await writeText(`${workspace}\\${fileName}`, html);
            files.push(fileName);
            wsNames.push(fileName);
          }

          const runScript = async (code: string, ext: string, push = true) => {
            const name = `${base}_报表.${ext}`;
            const r = await this.deps.office.runPython({ code, root: workspace, cwd: workspace, timeoutSec: 120 }).catch(() => null);
            if (!r?.ok) return;
            if (await exists(`${workspace}\\${name}`)) {
              wsNames.push(name);
              if (push) files.push(name);
            }
          };
          if (wants(/excel|xlsx/i) && !hasExt('.xlsx') && !hasExt('.xlsm')) await runScript(excelScript(base, theme), 'xlsx');
          if (wants(/word|docx/i) && !hasExt('.docx')) await runScript(wordScript(base, theme), 'docx');
          if (wants(/ppt|powerpoint|pptx/i) && !hasExt('.pptx')) await runScript(pptxScript(base, theme), 'pptx');

          // PDF：优先由已存在的 Word/PPT/Excel 转（版式最完整）；只有 HTML 时用 Edge 打印
          if (wants(/pdf/i) && !hasExt('.pdf')) {
            const pdfName = `${base}_报表.pdf`;
            try {
              let source = wsNames.find((n) => /\.docx$/i.test(n)) ?? wsNames.find((n) => /\.pptx$/i.test(n)) ?? wsNames.find((n) => /\.xlsx$/i.test(n));
              if (!source) {
                // 只选了 PDF：先产一份 Word 作为中间件（不放进交付列表）
                await runScript(wordScript(base, theme), 'docx', false);
                source = `${base}_报表.docx`;
                if (!(await exists(`${workspace}\\${source}`))) source = undefined;
              }
              if (source) {
                await this.deps.office.fileops(
                  'office-to-pdf',
                  { path: `${workspace}\\${source}`, out: `${workspace}\\${pdfName}` },
                  workspace,
                );
              } else {
                const htmlName = wsNames.find((n) => /\.html$/i.test(n));
                if (htmlName) {
                  const url = `file:///${`${workspace}\\${htmlName}`.replace(/\\/g, '/')}`;
                  await this.deps.office.fileops('url-to-pdf', { url, out: `${workspace}\\${pdfName}` }, workspace);
                }
              }
              const pdf = (await listDir(workspace).catch(() => [] as string[])).map((p) => basename(p)).find((n) => /\.pdf$/i.test(n));
              if (pdf) files.push(pdf);
            } catch {
              /* 转 PDF 失败不挡其它格式 */
            }
          }

          return files;
        },
        onConfirm: (req) =>
          new Promise<ConfirmAnswer>((resolve) => {
            /** 用户的选择记到这一轮上（界面画在 AI 回复里，而不是另起一条用户消息）。 */
            const recordChoice = (a: ConfirmAnswer) => {
              run.turnChoices ??= [];
              run.turnChoices.push({ ...a, question: req.text, step: lastState?.step, ts: new Date().toISOString() } as (typeof run.turnChoices)[number]);
              void this.deps.stores.runs.update(run);
            };
            let settled = false;
            const settle = (a: ConfirmAnswer) => {
              if (settled) return;
              settled = true;
              ctrl.signal.removeEventListener('abort', onAbort);
              run.pendingConfirm = undefined;
              void this.deps.stores.runs.update(run);
              resolve(a);
            };
            const onAbort = () => settle({ cancelled: true });
            ctrl.signal.addEventListener('abort', onAbort, { once: true });
            run.pendingConfirm = { text: req.text, ts: new Date().toISOString() };
            void this.deps.stores.runs.update(run);
            if (!opts.onConfirmRequest) {
              settle({ cancelled: true });
              return;
            }
            opts.onConfirmRequest({
              runId: run.id,
              ...req,
              accept: (payload) => {
                const answer: ConfirmAnswer = {
                  ...(payload?.picks?.length ? { picks: payload.picks } : {}),
                  ...(payload?.instructions?.trim() ? { instructions: payload.instructions.trim() } : {}),
                };
                recordChoice(answer);
                settle(answer);
              },
              cancel: () => {
                recordChoice({ cancelled: true });
                settle({ cancelled: true });
              },
            });
          }),
        tools,
      });

      if (ctrl.signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      run.agentSummary = result.summary;

      // HTML 报表自检：修掉内联脚本里的裸换行（修不好就保持原样，不挡收工）
      await autoFixHtmlOutputs(workspace);

      // 先看取消：用户点了停止，就不要再把产出搬进项目树。
      const beforeLand = await this.deps.stores.runs.get(run.id).catch(() => null);
      if (beforeLand?.status === 'cancelled') {
        if ((run.agentTrace?.length ?? 0) > 0) {
          beforeLand.agentTrace = run.agentTrace;
          await this.deps.stores.runs.update(beforeLand).catch(() => undefined);
        }
        return beforeLand;
      }

      const items = await turn.landWorkspace(workspace, result.presented);
      run.outputFiles = items;
      run.outputs = items.map((f) => f.path);
      for (const e of extraStaged) {
        try {
          const next = await readText(e.wsPath);
          const prev = await readText(e.srcPath).catch(() => '');
          if (next === prev) continue;
          const defId = `def-${e.srcPath.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(-80) || 'x'}`;
          const def = { id: defId, name: e.name, path: e.srcPath } as unknown as ProjectFileItem;
          await snapshotOfFile(this.deps.dataDir, def, 'ai-main', reportProvenance(run, project), run.id).catch(() => undefined);
          await writeText(e.srcPath, next);
          run.reportPath = e.srcPath;
        } catch {
          /* 写回失败不该把这一轮的别的产出一起判死 */
        }
      }
      run.status = 'done';
      const ended = takeState();
      if (ended?.turnEnd === 'max-tokens' || ended?.turnEnd === 'error') run.turnEnd = ended.turnEnd;
    } catch (e) {
      if (ctrl.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
        run.status = 'cancelled';
        run.error = '已取消';
      } else {
        run.status = 'failed';
        run.error = e instanceof Error ? e.message : String(e);
        const norm = normalizeError(e);
        run.errorCode = norm.code;
        if (norm.params) run.errorParams = norm.params as Record<string, string | number>;
      }
      await this.deps.stores.runs.update(run).catch(() => undefined);
      throw e;
    } finally {
      this.runCancellations.delete(run.id);
      await this.deps.stores.runs.update(run).catch(() => undefined);
    }
    return run;
  }

  /**
   * **发一轮 dsh 会话**（与 SheetPilot 同一套编排）。`run = 一个 turn`：
   * 用户发一句话建一条 run，事件流推进它，`turn/end`+`idle` 收口。
   *
   * 顺序（每一步都有理由）：
   *   1. **备料**：把选中的文件拷进会话工作区（`inputs/` / `templates/`）——先在，agent 才看得见；
   *   2. **建 run**：先落库再发话，中途崩了也有审计行；
   *   3. **取轮次句柄**：收工共用同一个 registrar；
   *   4. **先订阅再启动**：握手那一刻就可能来事件；
   *   5. **等 idle**：`turn/end` 之后 `session.status=idle` 才算这轮完（不靠超时猜）；
   *   6. **收工**：扫工作区把产出搬进项目树（同一套 placeFile：配额 / 改原件 / 版本快照）。
   *
   * ⚠️ **不在这里停 dsh**：一个活跃会话一个进程，停了会话就续不上了。停止由调用方
   *    在关会话/退应用时做（`endDshSession`）。
   */
  async sendDshTurn(opts: {
    launch: DshLaunchSpec;
    projectId: string;
    sessionId: string;
    /** **裸的 AI 会话 id**（`conversations` 表的键）——收工给产出挑分组要用它查会话名。 */
    aiSessionId?: string;
    text: string;
    fileIds: string[];
    templateFileIds?: string[];
    extraInputs?: { name: string; path: string }[];
    userId?: string;
    onState?: (s: DshSessionState) => void;
    /** 审批问询（沙箱提权等）。不给就等于没人应答——dsh fail closed。 */
    onApproval?: (req: DshApprovalRequest) => void;
    onRun?: (run: RunRecord) => void;
    /** 注册给 dsh 的**客户端工具**目录（主面板 `[confirm, web*]`、伴随窗 `[confirm, read/exec]`）。 */
    tools?: DshClientTool[];
    entry?: DshEntry;
    language?: string;
    /** **把工具执行交给调用方**（伴随小窗那几个工具不走主面板那套）。 */
    executeTool?: (name: string, args: unknown, workspace?: string) => Promise<{ ok: boolean; markdown: string }>;
    /** 模型调 `confirm` 时的回调。**调用方必须最终调用 `accept` 或 `cancel`**。 */
    onConfirmRequest?: (req: DshConfirmRequest) => void;
  }): Promise<RunRecord> {
    const project = await this.deps.projects.getOwned(opts.projectId, opts.userId);
    const picked = opts.fileIds.length
      ? await this.deps.projects.getFilesByIds(opts.projectId, opts.fileIds, opts.userId)
      : [];
    const templateIds = new Set(opts.templateFileIds ?? []);

    // ---- 0. 沿用旧进程还是新起一个（决定 dsh 会话 id 与工作区）----
    // ⚠️ **一个进程一个会话**：进程活着 → 沿用它的 id（多轮记忆就靠这个）；
    //    进程没了 / 换了模型配置 → 停掉旧的、**新起一个带新代次的 id**。
    //    代次不能省：dsh 在 DSH_HOME 里持久化建过的会话 id，复用会报 already exists。
    const prev = this.dshSessions.get(opts.sessionId);
    const sameRoute = !!prev && prev.fingerprint === opts.launch.routingFingerprint;
    const alive = sameRoute && (await dshStatus(prev!.id).catch(() => ({ running: false }))).running;
    let dshId: string;
    if (alive) {
      dshId = prev!.id;
    } else {
      if (prev) await dshStop(prev.id).catch(() => undefined);
      this.dshSessions.delete(opts.sessionId);
      // ⚠️ **无条件先停**：dev 下 vite 热重载会把 `dshSessions` 清空，而 Rust 侧那个进程
      //    还活着（宿主是进程级单例）。没进程在跑时 `stop()` 是空操作。
      dshId = this.dshIdOf(
        opts.sessionId,
        opts.launch.routingFingerprint,
        `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      );
    }

    // ---- 1. 备料 ----
    // ⚠️ **工作区只有一个来源**：这里算出来的这个，然后**覆盖 `launch.cwd`**。
    //    沙箱的写边界跟的是 `cwd`，备料与收工扫的也是这里算的目录——两者不同就是
    //    "备料到 A、跑在 B、再从 C 收工"。
    const workspace = this.workspaceOf(dshId);
    const launch: DshLaunchSpec = { ...opts.launch, cwd: workspace };
    // 没选文件时也要把工作区建出来：`stageInputs` 在空清单下不建任何目录，
    // 而 dsh 的 `cwd` 就是它——目录不存在时 spawn/写文件会报"找不到指定的路径"。
    await ensureDir(IPC_STAGE_FS, workspace);
    await clearWorkspace(IPC_STAGE_FS, workspace);
    // 报表请求：把随包 ECharts 放进工作区，供 skill 内联进单文件 HTML
    if (/报表|报告|看板|分析/.test(opts.text)) {
      try {
        const { default: echartsRaw } = await import('echarts/dist/echarts.min.js?raw');
        await ensureDir(IPC_STAGE_FS, `${workspace}\\assets`);
        await writeText(`${workspace}\\assets\\echarts.min.js`, echartsRaw);
      } catch {
        /* 缺资产不挡这一轮 */
      }
    }
    const staged = await stageInputs(IPC_STAGE_FS, {
      workspace,
      groups: project.groups ?? [],
      templateIds,
      files: picked.map((f) => ({ id: f.id, name: f.name, path: f.path, group: f.group })),
    });
    // 附加输入（报表定义那一路）：拷进**同一个** `inputs/`——模型找文件看的就是它。
    const extraStaged: { name: string; wsPath: string; srcPath: string }[] = [];
    {
      const used = new Set(staged.inputs);
      for (const e of opts.extraInputs ?? []) {
        if (!e || !e.name || !e.path) continue;
        try {
          const dir = `${workspace}\\${INPUTS_DIR}`;
          await ensureDir(IPC_STAGE_FS, dir);
          const name = used.has(e.name) ? `定义-${e.name}` : e.name;
          used.add(name);
          const wsPath = `${dir}\\${name}`;
          await copyFile(e.path, wsPath);
          extraStaged.push({ name, wsPath, srcPath: e.path });
        } catch {
          /* 拷不进去就少一份上下文：不挡这一轮 */
        }
      }
    }

    // ---- 2. 建 run ----
    const run: RunRecord = {
      id: crypto.randomUUID(),
      projectId: opts.projectId,
      ...(opts.userId ? { userId: opts.userId } : {}),
      sessionId: opts.sessionId,
      ...(opts.aiSessionId ? { aiSessionId: opts.aiSessionId } : {}),
      status: 'running',
      mode: 'agent',
      inputFileIds: opts.fileIds,
      ...(opts.templateFileIds?.length ? { templateFileIds: opts.templateFileIds } : {}),
      outputs: [],
      createdAt: new Date().toISOString(),
    } as RunRecord;
    await this.deps.stores.runs.create(run);
    opts.onRun?.(run);

    // ---- 3. 收工句柄 ----
    const turn = await this.beginAgentTurn(run, project);

    // ---- 4/5. 先订阅，再启动，然后等 idle ----
    let turnEnded = false;
    let settle: () => void = () => {};
    const idle = new Promise<void>((r) => {
      settle = r;
    });
    /** 桥上挂着的那次 `confirm` 的应答口（同一个时刻只可能有一次） */
    let answerConfirm: ((answer: { ok: boolean; markdown: string }) => void) | null = null;

    /** 记下用户在关键节点上做的一次选择：**回显到那一轮的气泡里**，同时落库。 */
    const recordChoice = (a: DshConfirmAnswer): void => {
      run.turnChoices ??= [];
      run.turnChoices.push({
        ...a,
        question: lastQuestion(),
        step: takeState()?.step,
        ts: new Date().toISOString(),
      } as (typeof run.turnChoices)[number]);
      void this.deps.stores.runs.update(run).catch(() => undefined);
    };

    /** 最近一次会话状态——收工时用它把**最终答复**落进 `run.agentSummary`。 */
    let lastState: DshSessionState | null = null;
    /** 这一轮 `confirm` 的原文（写进选择回显的"问题"里）。 */
    let confirmQuestion = '';
    const takeState = (): DshSessionState | null => lastState;
    const lastQuestion = (): string => confirmQuestion;
    // **用户重新发提示词 = 新任务**：把上一轮的授权清掉（三个失效点之一）。
    clearApprovalGrant(dshId);
    const unsub = subscribeDsh(dshId, {
      onApproval: opts.onApproval,
      onState: (s) => {
        lastState = s;
        if (s.turn > 0) turnEnded = true;
        // 结束条件：turn/end 之后 idle
        if (!s.running && turnEnded) settle();
        opts.onState?.(s);
        // 轨迹进 run（刷新后仍能看到这轮干了什么）
        run.agentTrace = s.tools.map((t, i) => ({
          seq: i + 1,
          tool: t.name,
          args: t.args,
          status: t.status,
          ...(t.result ? { markdown: t.result } : {}),
          ts: new Date().toISOString(),
        }));
      },
      onToolCall: async (call) => {
        // ---- `confirm`：**在桥上挂起不返回**（模型就在同一个 turn 里等着）----
        if (call.name === 'confirm') {
          const cargs = (call.args ?? {}) as {
            text?: string;
            mode?: string;
            preset?: string;
            options?: { label?: string; description?: string }[];
          };
          const text = String(cargs.text ?? '');
          confirmQuestion = text;
          const options = (cargs.options ?? [])
            .map((o) => ({ label: String(o?.label ?? '').trim(), description: o?.description?.trim() || undefined }))
            .filter((o) => o.label);
          // **内建呈现**（报表主题画廊）：候选由界面给，模型只说要哪一种。
          const preset = cargs.preset === 'report-theme' ? ('report-theme' as const) : undefined;
          const mode = preset ? 'single' : options.length ? (cargs.mode === 'multi' ? 'multi' : 'single') : undefined;
          run.pendingConfirm = { text, ts: new Date().toISOString() };
          await this.deps.stores.runs.update(run);
          const answer = await new Promise<{ ok: boolean; markdown: string }>((resolve) => {
            answerConfirm = resolve;
            if (!opts.onConfirmRequest) {
              // 没人接这个确认口：如实回"没确认"，不要让它挂到天荒地老
              resolve({ ok: false, markdown: '界面上没有接确认入口，这次执行没有开始。' });
              return;
            }
            opts.onConfirmRequest({
              runId: run.id,
              text,
              ...(mode ? { mode } : {}),
              ...(preset ? { preset } : {}),
              ...(!preset && options.length ? { options } : {}),
              // resolve 是幂等的：重复点不会出第二个结果
              accept: (payload) => {
                const picks = payload?.picks ?? [];
                const ins = payload?.instructions?.trim();
                const parts: string[] = [];
                // 「交给 AI 自主决策」是界面自己的词，不能原样丢给模型
                const delegated = picks.includes(AI_DECIDES);
                const chosen = picks.filter((p) => p !== AI_DECIDES);
                if (chosen.length) parts.push(`用户选择：${chosen.join('、')}`);
                if (delegated) parts.push('用户把选择**交给你自己决定**：由你拿主意往下做，不要再问一遍。');
                // 主题画廊：把那一套的完整色号一并回给模型——"深空蓝"三个字渲染不出来。
                if (preset === 'report-theme') {
                  const theme = picks[0] ? themeByName(picks[0]) : undefined;
                  parts.push(
                    theme
                      ? `本报表的主题配色（照它渲染，不要另配色）：${JSON.stringify({ bg: theme.bg, card: theme.card, border: theme.border, text: theme.text, muted: theme.muted, accent: theme.accent, chart: theme.chart })}`
                      : '用户没有指定主题，**由你自己定一套协调的配色**（不要再问一遍）。',
                  );
                }
                if (ins) parts.push(`用户补充了要求：${ins}`);
                recordChoice({ ...(picks.length ? { picks } : {}), ...(ins ? { instructions: ins } : {}) });
                resolve({
                  ok: true,
                  markdown: parts.length ? parts.join('\n') : '用户已确认，请按方案开始执行。',
                });
              },
              cancel: () => {
                recordChoice({ cancelled: true });
                resolve({ ok: false, markdown: '用户没有确认，这次执行已取消。' });
              },
            });
          });
          answerConfirm = null;
          run.pendingConfirm = undefined;
          await this.deps.stores.runs.update(run);
          await dshToolReply(dshId, call.id, answer.ok, answer.markdown).catch(() => {});
          return;
        }
        try {
          // 调用方给了执行口子就用它（伴随小窗那几个工具），否则走主面板那套（内嵌浏览器三件）
          const r = opts.executeTool
            ? await opts.executeTool(call.name, call.args, workspace)
            : await executeWebTool(call.name, call.args, workspace);
          await dshToolReply(dshId, call.id, r.ok, r.markdown ?? '');
        } catch (e) {
          // 工具异常也要**如实回**（否则模型以为成功，接着做的全是错的）
          await dshToolReply(dshId, call.id, false, `工具执行失败：${e instanceof Error ? e.message : String(e)}`).catch(
            () => undefined,
          );
        }
      },
    });

    try {
      // 进程已在跑 → 只 `dshPrompt`（多轮记忆靠它）；否则用第 0 步算好的新 id 起进程。
      if (!alive) {
        // 工具目录由调用方给：主面板传 `[confirm] + 内嵌浏览器`，伴随小窗传它那三个；
        // 其余自研工具**不注册**（agent 只用 dsh 自带那批）。
        await dshStart(launch, dshId, opts.tools ?? [], opts.entry ?? 'main');
        this.dshSessions.set(opts.sessionId, { id: dshId, fingerprint: launch.routingFingerprint });
      }
      // 备料结果写进这句话里：**目录分区就是给模型的语义**
      const brief = [describeStaged(staged), languageRule(opts.language)].filter(Boolean).join('\n\n');
      await dshPrompt(dshId, brief ? `${brief}\n\n${opts.text}` : opts.text);
      await idle;
      // 把**最终答复**落进 `run.agentSummary`（事件流是内存态，刷新就没了）。
      // 两个来源都要认：落定的 `messages`，以及**还没落定的 `draft`**。
      const ended = takeState();
      const summary = (ended?.messages.slice(-1)[0]?.text || ended?.draft || '').trim();
      if (summary) run.agentSummary = summary;
      // **一轮为什么结束都要落库**：`max-tokens`（输出打满）与 `error`（上游/协议错）
      // 都不是"正常做完"——不记的话界面落个 `done` + 半句话。
      if (ended?.turnEnd === 'max-tokens' || ended?.turnEnd === 'error') run.turnEnd = ended.turnEnd;
    } catch (e) {
      run.status = 'failed';
      run.error = e instanceof Error ? e.message : String(e);
      const norm = normalizeError(e);
      run.errorCode = norm.code;
      if (norm.params) run.errorParams = norm.params as Record<string, string | number>;
      await this.deps.stores.runs.update(run);
      unsub();
      throw e;
    }

    // ---- 6. 收工 ----
    // **先重读一次**：取消可能刚刚落了终态（`cancelRun` 写 cancelled），不认它就会把
    // 用户的取消覆盖成 done，还顺手把产出搬进项目树。
    const beforeLand = await this.deps.stores.runs.get(run.id).catch(() => null);
    if (beforeLand?.status === 'cancelled') {
      // **取消也要把轨迹留住**：轨迹只活在 `run` 这个内存对象上，而 `cancelRun` 是
      // 另拿一份库里的记录落终态的——不在这里补一笔，那份轨迹就随内存丢了。
      if ((run.agentTrace?.length ?? 0) > 0) {
        beforeLand.agentTrace = run.agentTrace;
        await this.deps.stores.runs.update(beforeLand).catch(() => undefined);
      }
      unsub();
      return beforeLand;
    }
    try {
      // **模型声明的交付物优先**（harness 口径：产出由模型点名，不扫工作区猜）
      const presented = takeState()?.presented ?? [];
      const items = await turn.landWorkspace(workspace, presented);
      run.outputFiles = items;
      run.outputs = items.map((f) => f.path);
      // **附加输入原地写回**（报表闭环）：AI 改过才写——逐字节比，没动就一个字节都不碰。
      // 写前拍一版快照，写完把 `run.reportPath` 指过去。
      for (const e of extraStaged) {
        try {
          const next = await readText(e.wsPath);
          const prev = await readText(e.srcPath).catch(() => '');
          if (next === prev) continue;
          const defId = `def-${e.srcPath.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(-80) || 'x'}`;
          const def = { id: defId, name: e.name, path: e.srcPath } as unknown as ProjectFileItem;
          await snapshotOfFile(this.deps.dataDir, def, 'ai-main', reportProvenance(run, project), run.id).catch(
            () => undefined,
          );
          await writeText(e.srcPath, next);
          run.reportPath = e.srcPath;
        } catch {
          /* 写回失败不该把这一轮的别的产出一起判死 */
        }
      }
      run.status = 'done';
    } catch (e) {
      run.status = 'failed';
      run.error = `收工失败：${e instanceof Error ? e.message : String(e)}`;
    } finally {
      // 兜底：turn 收尾了还有挂着的确认口（用户点了停止、或进程死了）——**必须放掉**，
      // 否则那个 await 永远不 resolve。
      const takeConfirm = (): ((answer: { ok: boolean; markdown: string }) => void) | null => answerConfirm;
      const pending = takeConfirm();
      if (pending) {
        pending({ ok: false, markdown: '这一轮已经结束，确认没有送达。' });
        answerConfirm = null;
      }
      // 读 dsh 自己的 stderr 尾巴，把"为什么失败"留在 run 上
      const tail = await readText(`${opts.launch.dshHome}\\dsh.stderr.log`).catch(() => '');
      if (tail) run.stderr = tail.slice(-4000);
      await this.deps.stores.runs.update(run);
      unsub();
      // **任务结束 / 取消** → 本次授权到此为止
      clearApprovalGrant(dshId);
    }
    return run;
  }

  /**
   * 结束当前 dsh 会话（切会话 / 关面板时调用）。
   *
   * **一个进程一个会话**（dsh 不能跨进程续会话），所以换会话必须先停：
   * 不然下一次 `dshStart` 会撞「dsh 已在运行」，或者拿旧会话的上下文继续答。
   */
  async endDshSession(sessionId: string): Promise<void> {
    const live = this.dshSessions.get(sessionId);
    if (!this.dshSessions.delete(sessionId) || !live) return;
    await dshStop(live.id).catch(() => undefined);
  }

  /**
   * **伴随窗的一轮**：与主面板同一套本地 Agent 循环（工具卡、确认窗、选择回显），
   * 只是 `python` 工具不跑在会话工作区，而是**在用户已打开的那份文件实例上执行**。
   *
   * 不备料、不落树：伴随窗的输入就是"用户此刻开着的那份"（快照进上下文），
   * 修改由 `execute` 就地完成；新文件由调用方自行登记。
   */
  async sendCompanionTurn(opts: {
    projectId: string;
    sessionId: string;
    routing: { agent: AiEndpoint; vision?: AiEndpoint };
    text: string;
    /** 已打开文件的路径（只用于提示词与展示） */
    path: string;
    /** 打开文件的当前内容快照（Markdown 文本） */
    snapshot: string;
    /** 在已打开的 Office/WPS 实例上执行 python（由页面注入 realExecOnOpenFile） */
    execute: (code: string) => Promise<{ ok: boolean; code?: number | null; stdout?: string; stderr?: string; message?: string }>;
    onState?: (s: AgentSessionState) => void;
    onRun?: (run: RunRecord) => void;
    onConfirmRequest?: (req: ConfirmRequest) => void;
    onApprovalRequest?: (req: ApprovalRequest) => void;
    language?: string;
  }): Promise<RunRecord> {
    const workspace = this.workspaceOf(opts.sessionId);
    await ensureDir(IPC_STAGE_FS, workspace);
    await clearWorkspace(IPC_STAGE_FS, workspace);

    const run: RunRecord = {
      id: crypto.randomUUID(),
      projectId: opts.projectId,
      sessionId: opts.sessionId,
      status: 'running',
      mode: 'agent',
      inputFileIds: [],
      outputs: [],
      createdAt: new Date().toISOString(),
    } as RunRecord;
    await this.deps.stores.runs.create(run);
    opts.onRun?.(run);

    const ctrl = new AbortController();
    this.runCancellations.set(run.id, ctrl);
    let lastState: AgentSessionState | null = null;

    const tools = {
      list: async () => ['（伴随窗：文件快照已在上文，直接用 python 操作已打开的文件）'],
      read: async (): Promise<string> => {
        throw new Error('伴随窗不读工作区文件：内容快照已在上文，直接用 python 操作已打开的文件');
      },
      write: async (): Promise<void> => {
        throw new Error('伴随窗不写工作区文件：修改请用 python 在已打开的文件上执行');
      },
      makeExcel: async (): Promise<void> => {
        throw new Error('伴随窗不在工作区生成文件：需要新文件请用 python 在打开文件的目录里生成');
      },
      runPython: async (code: string) => opts.execute(code),
    };

    try {
      const result = await runLocalAgent({
        sessionId: opts.sessionId,
        endpoint: opts.routing.agent,
        vision: opts.routing.vision,
        workspace,
        files: [],
        text:
          `【伴随窗】你在用户的 Office/WPS 已打开文件的伴生窗口里。文件名：${opts.path}\n` +
          (opts.snapshot ? `当前内容快照：\n${opts.snapshot}\n` : '') +
          `用户需求：${opts.text}\n` +
          `（代码通过 realExecOnOpenFile 在已打开实例上执行：表格用 app/wb/ws，文档用 doc，演示用 prs/slide；` +
          `不要用文件路径读写，不要 present 工作区文件。**任何修改后必须立刻 Save() 写回磁盘**` +
          `（wb.Save() / doc.Save() / prs.Save()），否则主窗预览与版本历史看不到变化。）`,
        language: opts.language,
        signal: ctrl.signal,
        onState: (s) => {
          lastState = s;
          run.agentTrace = s.tools.map((t, i) => ({
            seq: i + 1,
            tool: t.name,
            args: t.args,
            status: t.status,
            ...(t.result ? { markdown: t.result } : {}),
            ts: new Date().toISOString(),
          }));
          opts.onState?.(s);
        },
        onApproval: (req) =>
          new Promise<ApprovalOutcome>((resolve) => {
            if (!opts.onApprovalRequest) {
              resolve('cancelled');
              return;
            }
            opts.onApprovalRequest({
              runId: run.id,
              toolName: req.toolName,
              reason: req.reason,
              displayReason: req.displayReason,
              answer: resolve,
            });
          }),
        onConfirm: (req) =>
          new Promise<ConfirmAnswer>((resolve) => {
            const recordChoice = (a: ConfirmAnswer) => {
              run.turnChoices ??= [];
              run.turnChoices.push({ ...a, question: req.text, step: lastState?.step, ts: new Date().toISOString() } as (typeof run.turnChoices)[number]);
              void this.deps.stores.runs.update(run);
            };
            let settled = false;
            const settle = (a: ConfirmAnswer) => {
              if (settled) return;
              settled = true;
              ctrl.signal.removeEventListener('abort', onAbort);
              run.pendingConfirm = undefined;
              void this.deps.stores.runs.update(run);
              resolve(a);
            };
            const onAbort = () => settle({ cancelled: true });
            ctrl.signal.addEventListener('abort', onAbort, { once: true });
            run.pendingConfirm = { text: req.text, ts: new Date().toISOString() };
            void this.deps.stores.runs.update(run);
            if (!opts.onConfirmRequest) {
              settle({ cancelled: true });
              return;
            }
            opts.onConfirmRequest({
              runId: run.id,
              ...req,
              accept: (payload) => {
                const answer: ConfirmAnswer = {
                  ...(payload?.picks?.length ? { picks: payload.picks } : {}),
                  ...(payload?.instructions?.trim() ? { instructions: payload.instructions.trim() } : {}),
                };
                recordChoice(answer);
                settle(answer);
              },
              cancel: () => {
                recordChoice({ cancelled: true });
                settle({ cancelled: true });
              },
            });
          }),
        tools,
      });

      if (ctrl.signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      run.agentSummary = result.summary;
      run.status = 'done';
      const ended = lastState as AgentSessionState | null;
      if (ended?.turnEnd === 'max-tokens' || ended?.turnEnd === 'error') run.turnEnd = ended.turnEnd;
    } catch (e) {
      if (ctrl.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
        run.status = 'cancelled';
        run.error = '已取消';
      } else {
        run.status = 'failed';
        run.error = e instanceof Error ? e.message : String(e);
        const norm = normalizeError(e);
        run.errorCode = norm.code;
        if (norm.params) run.errorParams = norm.params as Record<string, string | number>;
      }
      await this.deps.stores.runs.update(run).catch(() => undefined);
      throw e;
    } finally {
      this.runCancellations.delete(run.id);
      await this.deps.stores.runs.update(run).catch(() => undefined);
    }
    return run;
  }

  /** 兼容旧调用：本地 Agent 的模型进程常驻，切会话不需要停进程。 */
  async endAgentSession(_sessionId: string): Promise<void> {
    /* 远程接口无进程生命周期，与具体会话无关。 */
  }

  /**
   * 一轮本地 Agent 的落地句柄：把产出搬进项目树（同一套 placeFile：配额→改原件/另存→版本快照）。
   *
   * ⚠️ `presented` = **模型自己声明的交付物**（`present` 动作）。
   * 给了就**只落这几份**——中间物（切出来的 `tiles/`、中间脚本）从此进不了项目树；
   * 没给才退回"扫工作区"那套（没声明时别把产出丢了）。
   */
  async beginAgentTurn(
    run: RunRecord,
    project: ProjectRecord,
  ): Promise<{
    landWorkspace: (workspace: string, presented?: string[]) => Promise<ProjectFileItem[]>;
  }> {
    const registrar = await this.createScriptRegistrar(project, run, new Set());
    return {
      landWorkspace: async (workspace: string, presented?: string[]) => {
        const root = workspace.replace(/[\/]+$/, '');
        const outs = presented?.length
          ? (
              await Promise.all(
                presented.map(async (p) => {
                  // ⚠️ **绝对路径与相对路径都要认**：工具文档说"相对路径以会话工作目录为基准"，
                  //    而真机上模型给的是**绝对路径**（`present` 的参数原文就是这样）——
                  //    一律当相对路径拼会拼出一个不存在的路径、stat 失败、**一份都落不下来**
                  //    （2026-10-02 真机：present 调了，`landed: []`）。
                  const asAbs = p.replace(/\//g, '\\')
                  const abs = /^[A-Za-z]:[\\/]/.test(asAbs) || asAbs.startsWith('\\\\')
                    ? asAbs
                    : `${root}\\${asAbs.replace(/^[\/]+/, '')}`
                  // 项目树里用的名字：能算相对路径就算，算不出（在工作区外）就用文件名
                  const rel = abs.toLowerCase().startsWith(`${root.toLowerCase()}\\`)
                    ? abs.slice(root.length + 1).replace(/\\/g, '/')
                    : abs.split(/[\/]/).pop() ?? abs
                  const st = await stat(abs).catch(() => null)
                  // 声明了但文件不在（写错路径/被自己删了）→ 跳过，别把整轮收工搞炸
                  return st ? { relPath: rel, size: st[0] } : null
                }),
              )            ).filter((o): o is { relPath: string; size: number } => o !== null)
          : (await listWorkspaceOutputs(IPC_LAND_FS, workspace)).filter(
              // 没声明 present 时的兜底：中间数据/资产不落进项目树（_work/、assets/、裸 JSON）
              (o) =>
                !o.relPath.startsWith('_work/') &&
                !o.relPath.startsWith('assets/') &&
                !/\.json$/i.test(o.relPath),
            );
        const items: ProjectFileItem[] = [];
        for (const o of outs) {
          // relPath 用 `/` 分隔，落盘要还原成平台分隔符
          const abs = `${workspace.replace(/[\\/]+$/, '')}\\${o.relPath.replace(/\//g, '\\')}`;
          const item = await registrar.land(o.relPath, abs);
          if (item) items.push(item);
        }
        run.outputFiles ??= [];
        await this.deps.projects.updateFiles(project);
        return items;
      },
    };
  }


  async getRun(runId: string): Promise<RunRecord> {
    const r = await this.deps.stores.runs.get(runId);
    if (!r) throwErr('RUN.NOT_FOUND', {}, 404);
    return r;
  }

  /** 归属校验：run 所属的项目必须是该用户的（桌面单用户，userId 为空则跳过） */
  async getRunOwned(runId: string, userId?: string): Promise<RunRecord> {
    const r = await this.getRun(runId);
    await this.deps.projects.getOwned(r.projectId, userId);
    return r;
  }

  async listRuns(projectId: string, userId?: string): Promise<RunRecord[]> {
    await this.deps.projects.getOwned(projectId, userId);
    return (await this.deps.stores.runs.list())
      .filter((r) => r.projectId === projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // ================= sessions =================

  /** 会话列表（该项目的全部会话摘要，按最近更新降序） */
  async listSessions(projectId: string, userId?: string): Promise<AiSessionSummary[]> {
    await this.deps.projects.getOwned(projectId, userId);
    let sessions = (await this.deps.stores.conversations.list()).filter((s) => s.projectId === projectId);
    // 旧数据迁移：项目只有一个以 projectId 为键的旧会话 → 迁成「对话 1」会话
    if (sessions.length === 0) {
      const legacy = await this.deps.stores.conversations.get(projectId);
      if (legacy && legacy.projectId === projectId) {
        const now = new Date().toISOString();
        const migrated: AiSession = {
          id: crypto.randomUUID(),
          projectId,
          name: '对话 1',
          messages: legacy.messages ?? [],
          createdAt: legacy.updatedAt,
          updatedAt: now,
        };
        await this.deps.stores.conversations.create(migrated);
        await this.deps.stores.conversations.delete(projectId);
        sessions = [migrated];
      }
    }
    return summarizeSessions(sessions);
  }

  /** 单会话完整内容 */
  async getSession(projectId: string, sessionId: string, userId?: string): Promise<AiSession> {
    await this.deps.projects.getOwned(projectId, userId);
    return this.ownedSession(projectId, sessionId);
  }

  async createSession(projectId: string, name?: string, userId?: string): Promise<AiSession> {
    await this.deps.projects.getOwned(projectId, userId);
    const sessions = (await this.deps.stores.conversations.list()).filter((s) => s.projectId === projectId);
    const finalName = name?.trim() || defaultSessionName(sessions.map((s) => s.name));
    const now = new Date().toISOString();
    const session: AiSession = {
      id: crypto.randomUUID(),
      projectId,
      name: finalName,
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    await this.deps.stores.conversations.create(session);
    return session;
  }

  async renameSession(projectId: string, sessionId: string, name: string, userId?: string): Promise<AiSession> {
    const project = await this.deps.projects.getOwned(projectId, userId);
    const trimmed = name?.trim();
    if (!trimmed) throwErr('SESSION.NAME_REQUIRED');
    const session = await this.ownedSession(projectId, sessionId);
    const oldName = session.name;
    session.name = trimmed;
    session.updatedAt = new Date().toISOString();
    await this.deps.stores.conversations.update(session);
    // 单向同步：会话改名 → 若项目存在同名（旧名）根级分组，同步改名为新名
    if (oldName !== trimmed) {
      const renamed = syncGroupNameOnSessionRename(project.groups ?? [], oldName, trimmed);
      if (renamed) await this.deps.projects.updateFiles(project);
    }
    return session;
  }

  async deleteSession(projectId: string, sessionId: string, userId?: string): Promise<{ ok: boolean }> {
    await this.deps.projects.getOwned(projectId, userId);
    await this.ownedSession(projectId, sessionId);
    await this.deps.stores.conversations.delete(sessionId);
    // 连它的 agent 工作区一起收掉：那里面是**用户文件的副本**（备料拷进去的），
    // 会话真删了就没有再留的理由。删失败不抛——会话已经删了，磁盘上的残渣由启动清扫兜底。
    // ⚠️ 只有在**真删**时做这一刀：`endAgentSession`（切走/关窗时调）不能删，用户可能还会回来接着聊。
    await deleteFile(this.workspaceOf(sessionId)).catch(() => undefined);
    return { ok: true };
  }

  /** 某个 AI 会话的工作区目录（备料/收工/snapshot 都住这里）。 */
  private workspaceOf(sessionId: string): string {
    return `${this.deps.dataDir}\\agent-work\\gongweidazi-agent\\${safeSessionName(sessionId)}`;
  }

  /** 覆盖保存某会话的消息列表（会话级整体写回） */
  async saveSession(projectId: string, sessionId: string, messages: ChatMessage[], userId?: string): Promise<AiSession> {
    await this.deps.projects.getOwned(projectId, userId);
    const session = await this.ownedSession(projectId, sessionId);
    session.messages = messages;
    session.updatedAt = new Date().toISOString();
    await this.deps.stores.conversations.update(session);
    return session;
  }

  /** 读取会话的 AI 面板已选文件 id 列表（不存在返回空） */
  async getAiSelectedFileIds(projectId: string, sessionId: string, userId?: string): Promise<AiSelectedFiles> {
    await this.deps.projects.getOwned(projectId, userId);
    const session = await this.ownedSession(projectId, sessionId);
    return {
      processIds: session.aiSelectedFileIds ?? [],
      sampleIds: session.aiSelectedSampleFileIds ?? [],
      templateIds: session.aiSelectedTemplateFileIds ?? [],
    };
  }

  /** 保存会话的 AI 面板三 Tab 已选文件（覆盖式写会话记录）；modes 为样本文件的样本模式 */
  async saveAiSelectedFileIds(
    projectId: string,
    sessionId: string,
    files: AiSelectedFiles,
    userId?: string,
    modes?: Record<string, 'sample' | 'full'>,
  ): Promise<{ ok: boolean }> {
    await this.deps.projects.getOwned(projectId, userId);
    const session = await this.ownedSession(projectId, sessionId);
    session.aiSelectedFileIds = files.processIds;
    session.aiSelectedSampleFileIds = files.sampleIds;
    session.aiSelectedTemplateFileIds = files.templateIds;
    session.aiSelectedFileModes = modes;
    session.updatedAt = new Date().toISOString();
    await this.deps.stores.conversations.update(session);
    return { ok: true };
  }

  /** 归属校验：会话存在且属于该项目，否则 404 */
  private async ownedSession(projectId: string, sessionId: string): Promise<AiSession> {
    const session = await this.deps.stores.conversations.get(sessionId);
    if (!session || session.projectId !== projectId) {
      throwErr('SESSION.NOT_FOUND', {}, 404);
    }
    return session;
  }

  // ================= 本地文件路径 =================

  /** 产出文件落盘路径：filesDir/<projectId>/<groupPath>/<原名>（树镜像存储，Excel/WPS 打开即原名） */
  private async nextOutputPath(project: ProjectRecord, groupId: string | undefined, name: string): Promise<string> {
    const dest = storagePathFor(this.deps.filesDir, project, groupId, name);
    await mkdir(dirname(dest));
    return dest;
  }
  /* ─────────────────────────────────────────────────────────────────────
   * 报表保存链路（2026-10-09 从 8e1028a^ 搬回，随报表编辑器一起恢复）：
   *   设计器保存 / 新建报表 → publishReportDoc → resolveReportValues + publishReportArtifacts
   *   + materializeCube。**doc/deck 那一路没搬**（两族已删）。
   *   登记器仍是今天的 `createScriptRegistrar`（返回值 `{ land, place, finalize }` 与老的一致）。
   * ───────────────────────────────────────────────────────────────────── */

  private async resolveReportValues(
    run: RunRecord,
    doc: ReportDoc,
    sig?: AbortSignal,
  ): Promise<Record<string, DatasetQueryResult | undefined>> {
    // **按卡片自己那份源取数**：多源时一个 `datasetId` 管全文档，B 的卡片会拿到 A 的表的数字
    // ——而那正是「看着很正常、数却错了」的那种错。缺省 = 第一份源（存量文档逐字不变）。
    const dsOf = new Map((doc.dataSources ?? []).map((s) => [s.id, s.datasetId]));
    const fallback = doc.dataSources?.[0]?.datasetId;
    const comps = (doc.pages ?? [])
      .flatMap((p) => p.components ?? [])
      .filter((c) => c.type !== 'text' && c.data?.query);
    const values: Record<string, DatasetQueryResult | undefined> = {};
    await Promise.all(
      comps.map(async (c) => {
        // `data.source` 指着一份已经不在的源时**不给 datasetId**（而不是回落到第一份）：
        // 拿别人的数据算出来的数比一句「无数据」危险得多。
        const dsId = c.data?.source ? dsOf.get(c.data.source) : fallback;
        try {
          values[c.id] = await this.deps.office.datasetQuery({
            projectId: run.projectId,
            ...(dsId ? { datasetId: dsId } : {}),
            query: c.data!.query!,
            ...(sig ? { signal: sig } : {}),
          });
        } catch {
          // 单个组件取不到就当它没数据，摘要里会写「无数据」
        }
      }),
    );
    return values;
  }

  /** 解读（第五阶段）：报表校验通过后，把**已经算出的值**喂给 LLM，要一段经营解读，追加成「AI 解读」页。
   *
   *  先取值、再写字——设计稿 §14：解读必须建立在 DuckDB 已算出的数字之上。值由调用方经
   *  `resolveReportValues` 传进来，与 HTML 快照同一份。
   *  提示词里另有一条明令：不许自己做算术。
   *
   *  全程 best-effort：任何一步失败都返回 null、静默放弃。加的是**还没发布的那一份**（这里只校验盖章、
   *  不落盘），拿不到解读页最多是少一页，不会动到树里已存在的那份定义。
   *
   *  source 与调用方同源：新建走源文件、修订走基准里的 datasetId（后者不重导数据集，见 updateReportTool）。 */

  private async publishReportArtifacts(
    run: RunRecord,
    doc: ReportDoc,
    values: Record<string, DatasetQueryResult | undefined>,
    registrar: ScriptOutputRegistrar,
  ): Promise<PublishOutcome> {
    try {
      const names = artifactNames('report', doc.report?.name ?? '', i18n.t('ai.report.title'));
      // **判别位在这里盖，族名写死**（`docs/ARTIFACT-KIND-PLAN.md` §4 C 块）：这一趟把这份定义
      // 落成哪一族，是**这一段代码**知道的事，不是 `doc.kind` 说了算。顺着 `doc.kind` 盖的话，
      // 一份被模型写坏了判别位的报表会**顺着那句谎话**落成别的后缀，而 `metaOf` 去错的层取名字
      // 取不到、改名链当场失效——两边都不报错。所以后缀（`names`）与判别位（`typed`）都由
      // 这一个常量说了算。下面快照与落盘两份用**同一个** `typed`：产物里内嵌的那份定义
      // 与树里那份必须是同一句话（`__REPORT_SNAPSHOT__.report` 就是整份定义原文）。
      const typed = withKind(doc, 'report');
      // 物化数据：sidecar 算好、编码好、gzip 好，这里只落盘。**建不了就不落任何东西**——
      // 定义与 dataset 是一对，先落定义再发现 cube 建不了，留下的就是「有定义、没数据」的
      // 半份报表：打开它只能回落 DuckDB，而带筛选器的报表回落意味着筛选栏是死的（见 §5.4）。
      // 也因此**排在写 html 之前**：树上这份产物要把 cube 一起内嵌进去（与导出的那份同一份产物）。
      const cube = await this.materializeCube(run, doc);
      if (!cube.ok) return { published: false, refusal: cube.message };
      // 快照必须与预览、导出印同一份数字，所以复用调用方那次取值；运行时懒加载，不进主包。
      // 筛选栏与卡片角标同生共死地跟着 cube 走：内嵌了几份源，栏上就是这几份的并集。
      const runtime = await loadReportRuntime();
      const filters = reportFilterLabels();
      const html = snapshotHtml(typed, values, runtime, {
        ui: reportArtifactLabels(),
        filters,
        cubes: cube.embeds,
        frozen: Object.keys(cube.frozen).length
          ? { label: filters.frozen, reasons: cube.frozen }
          : undefined,
        lang: filters.locale,
      });
      // out/ 以前是 sidecar 渲染时顺手建的，现在归我们建（fs_mkdir 是 create_dir_all，幂等）
      const outDir = join(this.deps.office.shareDir, run.id, 'out');
      await mkdir(outDir);
      await writeText(join(outDir, names.html), html);

      const artifacts = [`out/${names.html}`];
      if (cube.data) {
        await writeFileB64(join(outDir, names.dataset), cube.data);
        artifacts.push(`out/${names.dataset}`);
      }

      // 落定义放最后：这一份就是全局唯一那份，前面写盘失败时树里一个字都没动。
      // `dataHash` 是定义与物化数据之间**唯一**的绑定（不是时间戳：复制/恢复之后时间戳会骗人），
      // `frozen` 是「这一份源没能物化」的记账——两样都**逐源**写，成功那份把旧的理由清掉。
      // 底子是上面那份 `typed`（判别位已在 `version` 之后），所以 `.json` 与快照内嵌那份
      // 在判别位上是同一句话。
      const stamped: ReportDoc = {
        ...typed,
        dataSources: (doc.dataSources ?? []).map((s) => {
          const next = { ...s };
          if (cube.hashes[s.id]) next.dataHash = cube.hashes[s.id]; else delete next.dataHash;
          if (cube.frozen[s.id]) next.frozen = cube.frozen[s.id]; else delete next.frozen;
          return next;
        }),
      };
      const bound = stamped.dataSources.filter((s) => s.datasetId);
      // 顶层 `dataHash` **只在单源时写**（= 那份源的哈希）：单源报表的文件字节、哈希因此与今天
      // 逐位相同，存量 `.dataset` 一个都不用迁移。读侧一律走 `hashOfSource`。
      // 没有 cube 时必须摘掉它，否则会指着一份不存在的 dataset 说「对得上」。
      if (bound.length === 1 && cube.hashes[bound[0].id]) stamped.dataHash = cube.hashes[bound[0].id];
      else delete stamped.dataHash;
      const item = await registrar.place(names.json, JSON.stringify(stamped, null, 2));
      run.reportPath = item.path;
      run.reportArtifacts = artifacts;
      await this.deps.stores.runs.update(run);
      return { published: true };
    } catch {
      // 落树是附加收益，失败不改变「报表已生成」这个结论
      return { published: false };
    }
  }

  /** 文档产物发布：定义写进项目树 + HTML 快照落渲染暂存。**两件套，没有 `.dataset`**。
   *
   *  与 `publishReportArtifacts` 的差别只有一条，但它是根上的：**文档不取数**（方案 §4.6，
   *  表格/图表两个取数组件随第 6 期一起放开），所以这里既没有 `reportCube`，也没有
   *  `resolveReportValues` 那一步，`doc.dataSources` / `dataHash` / `frozen` 三个键一个都不存在。
   *  这一点**必须体现在产物上**：少的那一件不是「还没做」，是这一族本来就没有。
   *
   *  **顺序照旧不能反：先写暂存、后落定义。** 写盘失败就一个字都不落，树里那份仍是用户手改的原样。
   *  报表那边这条规矩还多一层理由（cube 建不了就整份不落），文档这边只剩「别留下半份」这一条。
   *
   *  **`labels` 一个都不注**（2026-09-30 起）：产物外壳上那唯一一处随语言变的字（「编辑 / 另存」，
   *  G 块 §5.3）连同那条浮层工具条一起**退役了**——用户口径「产物预览右下角的编辑按钮删除掉」，
   *  见 `doc-export` 文件头。页码与页脚**本来就不注**：页码那一格缺省就是印个裸数字
   *  （见 `doc-export.DocExportLabels.pageNo`：「第 X 页」在纸的正下方旁边什么都没有，是噪声），
   *  而页脚那一格在 `DocMeta` 里根本没有来源，本期不出现。
   *  第 3 期导出面板要加页脚那句时，这里与那里要**一起**从同一个来源取（报表那边是
   *  `reportArtifactLabels()` 的先例），别一处写死一处传参。
   *
   *  全程 best-effort，与报表同判据。 */

  private async materializeCube(
    run: RunRecord,
    doc: ReportDoc,
  ): Promise<
    | {
        ok: true
        data?: string
        /** 产物要内嵌的那几份（每条带 `sourceId`）。一源一条，头部就在里面——产物拿它**生成时**
         *  就把筛选栏的选项铺好（字典一次算两用），`header.components` 则让每张卡片派回自己那份。 */
        embeds: ReportCubeEmbed[]
        /** 源 id → 那份 cube 的内容哈希（写回 `dataSources[].dataHash`） */
        hashes: Record<string, string>
        /** 源 id → 没物化出来的理由（写回 `dataSources[].frozen`） */
        frozen: Record<string, string>
      }
    | { ok: false; message: string }
  > {
    // 只问**绑上了数据集**的源：没绑的那些一问就是 ARG_INVALID，会把整次物化连坐掉。
    // 绑不上源的卡片本来就是「未绑定数据源」，保存那一步已经拦过。
    const bound = (doc.dataSources ?? []).filter((s) => s.id && s.datasetId)
    if (!bound.length) return { ok: true, embeds: [], hashes: {}, frozen: {} }

    const r = await this.deps.office.reportCube({
      projectId: run.projectId,
      sources: bound.map((s) => ({
        sourceId: s.id,
        datasetId: s.datasetId,
        ...(s.sheet ? { sheet: s.sheet } : {}),
      })),
      report: doc,
    });
    if (!r.ok) return { ok: false, message: r.message ?? r.markdown ?? r.category ?? '' }

    const hashes: Record<string, string> = {}
    const frozen: Record<string, string> = { ...(r.frozen ?? {}) }
    const frames: CubeFrame[] = []
    const embeds: ReportCubeEmbed[] = []
    for (const s of bound) {
      const got = (r.cubes ?? {})[s.id]
      if (!got?.data || !got.dataHash) {
        // sidecar 每一份没建出来的源都给了理由；这句只是「万一没有」时的兜底——
        // 屏幕上总得有一句话可讲，静默降级等于「它怎么不动」永远查不出来。
        frozen[s.id] = frozen[s.id] || '这一份源没能物化，它的卡片不随筛选变化'
        continue
      }
      hashes[s.id] = got.dataHash
      const bytes = base64ToBytes(got.data)
      frames.push({ sourceId: s.id, bytes })
      // 头部跟着落盘的那份一起给出去（`got.data` 是**裸 cube**，不是装了帧的整份容器）
      embeds.push({ sourceId: s.id, data: got.data, header: (await openCubeFile(bytes)).header })
    }
    if (!frames.length) return { ok: true, embeds, hashes, frozen }

    return {
      ok: true,
      // 单份**不装帧**——落盘的就是 cube 本身
      data: frames.length === 1 ? embeds[0].data : bytesToBase64(encodeDataset(frames)),
      embeds,
      hashes,
      frozen,
    }
  }

  /** `reportSave` 通过之后那几步。**返回值与抛错是两条路**：这里只管已校验通过的文档。
   *  抽出来的理由很具体——设计器保存要拿到 `reportSave` 的 `errors[]` 原样回填到字段上（不抛），
   *  而其余入口一律抛；两者共享的恰恰是 `reportSave` **之后**的这段，所以从这里切开。
   *
   *  `refusal` 是第三种结局（除「成了」与「抛了」之外）：物化数据建不了，定义一个字都没落。
   *  它与 `failCode` 不重叠——`failCode` 说的是「产物没重出成功，定义已经存进去了」，
   *  这种要说的是「都没存」，所以调用方要按各自的话术分开报。 */

  private async publishReportDoc(
    project: ProjectRecord,
    run: RunRecord,
    saved: ReportDoc,
    opts: { prov: VersionProvenance; batchId: string; failCode?: string; groupId?: string; atRoot?: boolean },
  ): Promise<PublishOutcome> {
    const registrar = await this.createScriptRegistrar(project, run, new Set(), {
      batchId: opts.batchId,
      prov: opts.prov,
      groupId: opts.groupId,
      atRoot: opts.atRoot,
    });
    const values = await this.resolveReportValues(run, saved);
    const out = await this.publishReportArtifacts(run, saved, values, registrar);
    if (!out.published && !out.refusal && opts.failCode) throwErr(opts.failCode, {}, 400);
    if (out.refusal) return out;

    // 定义已由 publish 的 place 落树；这里只补 HTML 快照与物化数据
    if (run.reportArtifacts?.length) await registrar.finalize(run.reportArtifacts);
    return out;
  }

  // ================= 可视化设计器（手工路径） =================

  /** 「新建报表」：建出一份**还没有数据源**的空报表。
   *
   *  同一条「手工报表」会话、同一条确定性链、同样零模型调用。两处要点：
   *
   *  ①入口可能是**一份文件夹**、也可能是**根目录**（用户口径 2026-10-12：「根目录新建报表
   *    不显示文件」）。给了 `groupId` 就落进**那个文件夹**（一路透到 registrar，按 id 找，
   *    因此嵌套文件夹也成立）；**不给就是根目录**（`atRoot`）。两种落点都**不查文件**，
   *    也不跑 `datasetInspect`——没有源可查。
   *  ②文档没有数据源，取数要在设计器里选完源才有；所以 `reportSave` 两个数据入参都不带，
   *    落到 sidecar 的「空报表」分支（见 report_schema.report_save）。
   *
   *  `inputFileIds` 照实留空：这次运行确实没有输入文件。 */

  async createBlankReportDraft(
    projectId: string,
    input: { groupId?: string; pageTitle: string; placeholder: string },
    userId?: string,
  ): Promise<RunRecord> {
    const project = await this.deps.projects.getOwned(projectId, userId);
    /* **给了文件夹才校验**（不给 = 根目录，不是「随便挑一个」）：
     * 点与写之间那个文件夹被删掉时照旧要拦 —— 那种情况下静默落根会让人以为「放对了文件夹」。 */
    if (input.groupId && !(project.groups ?? []).some((g) => g.id === input.groupId)) {
      throwErr('RUN.REPORT_DESIGN_NO_GROUP', {}, 404);
    }

    const sessionName = i18n.t('ai.report.design.sessionName');
    const session =
      (await this.deps.stores.conversations.list()).find((s) => s.projectId === projectId && s.name === sessionName) ??
      (await this.createSession(projectId, sessionName, userId));

    const run: RunRecord = {
      id: crypto.randomUUID(),
      projectId,
      userId,
      status: 'running',
      inputFileIds: [],
      outputs: [],
      createdAt: new Date().toISOString(),
      sessionId: session.id,
      instructions: i18n.t('ai.report.design.blankInstructions'),
    };
    await this.deps.stores.runs.create(run);

    try {
      const name = this.blankReportName(project, input.groupId);
      const blank = blankReport(name, input.pageTitle, input.placeholder);
      const r = await this.deps.office.reportSave({ projectId, report: blank });
      if (!r.ok) throwErr('RUN.REPORT_DESIGN_INVALID', { detail: reportErrorDetail(r) }, 400);
      await this.publishReportDoc(project, run, r.report ?? blank, {
        prov: { kind: 'design' },
        batchId: `design:${Date.now()}`,
        failCode: 'RUN.REPORT_DESIGN_FAILED',
        groupId: input.groupId,
        // 没点名文件夹 ⇒ **落根目录**（不是「让 registrar 自己看着办」——那会按会话名建一个
        // 「手工报表」文件夹，把「在根上新建」变成「在别处新建」，正是用户报的那件事）
        atRoot: !input.groupId,
      });
      run.status = 'done';
      run.finishedAt = new Date().toISOString();
      await this.deps.stores.runs.update(run);
      return run;
    } catch (e) {
      run.status = 'failed';
      persistRunError(run, e);
      run.finishedAt = new Date().toISOString();
      await this.deps.stores.runs.update(run);
      throw e;
    }
  }

  /** 设计器保存：把**组装好的整份文档**交给同一条校验+发布链，校验失败时把逐条错误**返回**而不是抛。
   *
   *  返回而不抛是必须的：`AppError.params` 只装得下 string|number，逐条 `{path, code, message}`
   *  塞不进去，抛出去就只剩一句「有 3 处需要修正」——而设计器的全部价值就在于让人知道**是哪 3 处**。
   *
   *  **不新建 run**：这不是一次执行（没有指令、没有新输入），定义、数据集都还是原来那份。
   *  与换主题/重出同理，另起批次号，于是版本时间线上多出一行「设计器调整」。 */

  async saveReportDraft(
    projectId: string,
    input: { runId: string; report: ReportDoc },
    userId?: string,
  ): Promise<{ run: RunRecord; errors?: ReportSaveIssue[]; message?: string }> {
    const project = await this.deps.projects.getOwned(projectId, userId);
    const run = await this.deps.stores.runs.get(input.runId);
    if (!run || !run.reportPath) throwErr('RUN.NOT_FOUND', {}, 404);

    // 逐源把 datasetId 交给 sidecar。**多源时不能只给顶层那一个**：`_source_requests` 把没有
    // `sources` 的请求当成「整份报表就一份源」，于是每份源都按第一份的数据集去校验——B 的卡片
    // 会按 A 的表报一串 UNKNOWN_FIELD，落盘时还把 A 的 id 盖到了 B 头上。
    // 顶层那个句柄**照旧一起给**：换到一份还不认识 `sources` 的 sidecar 时，它至少还能走老路。
    const refs = sourceRefsOf(input.report);
    const r = await this.deps.office.reportSave({
      projectId,
      ...(refs.length ? { sources: refs } : {}),
      ...(input.report.dataSources?.[0]?.datasetId ? { datasetId: input.report.dataSources[0].datasetId } : {}),
      report: input.report,
    });
    if (!r.ok) {
      // sidecar 报不出任何一条具路径的错误（比如整份文档不是对象）时，退回那句整体说明
      if (!r.errors?.length) return { run, message: r.markdown ?? r.message ?? r.category ?? '' };
      return { run, errors: r.errors };
    }

    const out = await this.publishReportDoc(project, run, r.report ?? input.report, {
      prov: { kind: 'design' },
      batchId: `design:${Date.now()}`,
      failCode: 'RUN.REPORT_DESIGN_FAILED',
    });
    // 「物化数据建不了」也走 message 这条路（与逐条校验错误同一个出口）：设计器那边
    // 两种情况都只是把话说给用户听，定义本来就没落，文档也没变。
    if (out.refusal) return { run, message: out.refusal };
    return { run };
  }

  /** 「新建报表」的默认名：没有源文件名可推，直接用「新建报表」，撞了就加序号。
   *  与 `draftReportName` 的差别只在取名——这里拿得到目标文件夹的 id（或 `undefined` ＝ 根目录，
   *  那时比的是根目录那一层的名字），不必按分组名反查。 */

  private blankReportName(project: ProjectRecord, groupId: string | undefined): string {
    return this.uniqueArtifactName(project, groupId, i18n.t('ai.report.design.blankName'));
  }

  /** 同分组内不撞名的产物名（**三个族共用这一份**）。两种入口共用同一套「比 `.json` 后缀 + 加序号」
   *  的规则——**比的是 `.json` 那个伴生文件**：树里可见的是快照，但 `land()` 判重看的是定义文件。
   *
   *  名字里的 report 是历史：这一份里写不出一个 `if (family === …)`——它只数文件名的字符串，
   *  连后缀都不看（`.json` 是三族共用的那一个），所以文档与演示照用，不抄第二份。 */

  private uniqueArtifactName(project: ProjectRecord, groupId: string | undefined, base: string): string {
    const used = new Set(
      (project.files ?? []).filter((f) => (f.group ?? undefined) === (groupId ?? undefined)).map((f) => f.name),
    );
    const at = (n: number) => sanitizeFileName(n === 1 ? base : `${base} ${n}`, i18n.t('ai.report.title'));
    let n = 1;
    while (used.has(`${at(n)}.json`)) n += 1;
    return at(n);
  }

  // ================= 文档设计器（手工路径） =================

  /** 文件夹上「新建文档」：与「新建报表」逐条同构（同一套确定性链、同样零模型调用），
   *  差别只有三处，每一处都是这一族的定义说了算：
   *
   *  ① 校验走 `docSave`（sidecar 的 `doc_schema.py`），**不带任何数据集入参**——文档不取数；
   *  ② 产物是**两件套**（`.json` + `.docw`，见 `publishDocArtifacts`），树里不该出现 `.dataset`；
   *  ③ 落在一份**自己的会话**里（「手工文档」）。两种空产物混进同一条会话，
   *     用户在会话列表里点开那一条分不清哪次是哪次——而这恰恰是分组存在的理由。
   *
   *  **入参只剩一个 `groupId`**（流式改版前还有一个 `pageTitle`）：一条块流里没有页，
   *  也就没有「第一页叫什么」这件事（§3.1）。名字只有一份——文档名（`ai.doc.design.blankName`），
   *  它跟着文件名走；纸张与版式**不在这里定**：族缺省（A4 竖版）由 `geometryOfDoc` 兜着，
   *  用户在设计器的「设置」里改，改完写进 `doc.page`。 */

}
