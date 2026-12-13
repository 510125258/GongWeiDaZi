/**
 * 与 dsh 桥的客户端：命令 + 事件订阅。
 *
 * 这一层薄得刻意——**它只搬运，不做判断**：
 *   - 命令对应 Rust 侧那几个（`dsh_start` / `dsh_prompt` / `dsh_cancel` / `dsh_tool_reply` /
 *     `dsh_approval_reply` / `dsh_stop` / `dsh_status`）；
 *   - 事件对应桥抛出来的几个（`dsh-frame` / `dsh-stream` / `dsh-tool-call` / `dsh-approval-request`）；
 *   - 帧→状态的解释全在 `dsh-session.ts`（纯逻辑），这里不重复一遍。
 *
 * ⚠️ 与 SheetPilot 的差异只有一处：**没有平台、没有授权票**。本产品纯本地，
 *    模型永远是「直连用户自己配置的 OpenAI 兼容端点」（`ai-config.ts`）。
 *    所以 `patch.direct` 恒给出、`requiresEntitlement` 恒为 false，`ensureEntitlement`
 *    那一段不存在；其余启动参数、事件、会话规矩与 SheetPilot 逐字一致。
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { lazyUnlisten } from './tauri-listen';
import { dirname, join } from './path';
import {
  attachBridgeId,
  createDshSessionState,
  reduceFrame,
  reduceStream,
  type DshSessionState,
  type StreamFrame,
} from './dsh-session';
import type { AiEndpoint } from './llm-types';
import { fnv1a, safeSessionName } from './agent-path';

/** 与 Rust 侧 `DshLaunch` 一一对应（字段名用 camelCase，Tauri 会自动转 snake_case）。 */
export interface DshLaunchSpec {
  program: string;
  baseArgs: string[];
  /** 会话工作区（agent 的 cwd；**沙箱的写边界跟它**） */
  cwd: string;
  /** 进程 cwd（`node --import tsx/esm` 的模块解析要靠它；打包版可等于 cwd） */
  processCwd: string;
  dshHome: string;
  provider: string;
  model: string;
  env?: Record<string, string>;
  patch: {
    agentBaseUrl: string;
    visionBaseUrl: string;
    imageBaseUrl: string;
    tokenEnv: string;
    pluginPath: string;
    agentModel: string;
    visionModel: string;
    imageModel: string;
    /** 随包 Office 技能入口与它的 Node——**只有随包运行时才给**。 */
    skillOfficePath?: string;
    nodeBin?: string;
    /** `present` 工具入口（模型据此**声明**交付物）。 */
    presentToolPath?: string;
    /** 档位插件入口（按内容选模型档位）。给了才挂。 */
    tiersPluginPath?: string;
    /** 平台根。本产品没有平台，永远不给。 */
    apiRoot?: string;
    /** **直连**：把路由打到用户自己的端点。密钥**只出现环境变量名**。 */
    direct?: DirectPatch;
  };
  /** 这一轮**路由的指纹**：变了就换一个新会话。 */
  routingFingerprint: string;
  /** 本产品恒 false（没有平台、没有授权票）。 */
  requiresEntitlement?: boolean;
  /** 恒不填。 */
  entitlement?: string | null;
}

/** patch 里 `direct` 那一段（Rust 侧 `DirectTier`，camelCase ✓）。 */
export interface DirectPatch {
  agent: DirectTierPatch;
  vision?: DirectTierPatch;
  image?: DirectTierPatch;
}

export interface DirectTierPatch {
  baseUrl: string;
  model: string;
  /** 密钥所在的环境变量名；`needsKey` 为假时是空串（Rust 侧据此不写那一行） */
  apiKeyEnv: string;
  needsKey: boolean;
}

/** 直连三档密钥所在的环境变量名。明文只进子进程环境（不落任何文件）。 */
export const DIRECT_KEY_ENV = {
  agent: 'GONGWEIDAZI_KEY_AGENT',
  vision: 'GONGWEIDAZI_KEY_VISION',
  image: 'GONGWEIDAZI_KEY_IMAGE',
} as const;

/** 由本机「AI 设置」里的单个端点推出直连 patch（agent / vision 同源；不做图片生成）。 */
function directPatchFor(endpoint: AiEndpoint): { direct: DirectPatch; env: Record<string, string> } {
  const env: Record<string, string> = {};
  const one = (t: AiEndpoint, name: string): DirectTierPatch => {
    const needsKey = !!t.apiKey;
    if (needsKey) env[name] = t.apiKey!;
    return { baseUrl: t.baseUrl, model: t.model, apiKeyEnv: needsKey ? name : '', needsKey };
  };
  return {
    direct: {
      agent: one(endpoint, DIRECT_KEY_ENV.agent),
      // 同一个模型也能看图 → 声明 vision 那一档（档位插件据此在有图时改写路由）
      ...(endpoint.inputImage ? { vision: one(endpoint, DIRECT_KEY_ENV.vision) } : {}),
    },
    env,
  };
}

/** 本产品没有平台，`*BaseUrl` 三个必填字段填用户端点（直连那一支不读它们）。 */
function routingBits(endpoint: AiEndpoint): {
  model: string;
  env: Record<string, string>;
  patch: Pick<
    DshLaunchSpec['patch'],
    'agentBaseUrl' | 'visionBaseUrl' | 'imageBaseUrl' | 'agentModel' | 'visionModel' | 'imageModel' | 'direct'
  >;
} {
  const { direct, env } = directPatchFor(endpoint);
  return {
    model: endpoint.model,
    env,
    patch: {
      agentBaseUrl: endpoint.baseUrl,
      visionBaseUrl: endpoint.baseUrl,
      imageBaseUrl: endpoint.baseUrl,
      agentModel: endpoint.model,
      visionModel: endpoint.inputImage ? endpoint.model : '',
      imageModel: '',
      direct,
    },
  };
}

/** 路由指纹：由用户端点配置决定（配置或 Key 变了就换会话；指纹只在内存里比，不落盘）。 */
export function routingFingerprintOf(endpoint: AiEndpoint): string {
  return `direct-${fnv1a(
    `${endpoint.baseUrl}|${endpoint.model}|${endpoint.inputImage ? 'img' : 'txt'}|${endpoint.apiKey ?? ''}`,
  )}`;
}

/**
 * 本次客户端启动的标记。dsh 的会话只有进程活着才能续，把"本次启动"编进会话 id，
 * 就得到用户定的那条口径：**同一次开着就记，关掉再开就重来**。
 */
export const DSH_BOOT_ID = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * 面板里的「一个 AI 会话」映射成 dsh 的「一个会话」。
 *
 * ⚠️ **必须洗成 ASCII**：伴随小窗的会话 id 是 `companion:<文件路径>`，带反斜杠与中文——
 * 原样交给 dsh 那一轮会卡死。`safeSessionName` 保唯一（尾巴带哈希）。
 */
export function dshSessionIdOf(aiSessionId: string): string {
  return `${safeSessionName(aiSessionId)}@${DSH_BOOT_ID}`;
}

/**
 * dev 期的启动参数。路径走 Vite 环境变量，没配就给本机默认值——**这是 dev 专用**，
 * 打包版用随包运行时（那时 `baseArgs` 为 CLI 路径、`processCwd` 等于 `app/`）。
 */
export function devLaunchSpec(opts: {
  dshHome: string;
  cwd?: string;
  endpoint: AiEndpoint;
}): DshLaunchSpec {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  const repo = env.VITE_DSH_REPO ?? 'E:/deepseek-harness';
  const ownRepo = env.VITE_GONGWEIDAZI_REPO ?? 'E:/GongWeiDaZi';
  const bits = routingBits(opts.endpoint);
  return {
    program: 'node',
    baseArgs: ['--import', 'tsx/esm', `${repo}/apps/cli/src/bin.ts`],
    cwd: opts.cwd ?? '',
    processCwd: repo, // 模块解析要靠仓库里的 node_modules
    dshHome: opts.dshHome,
    provider: 'sheetpilot',
    model: bits.model,
    env: { ...bits.env },
    routingFingerprint: routingFingerprintOf(opts.endpoint),
    patch: {
      ...bits.patch,
      tokenEnv: DIRECT_KEY_ENV.agent,
      // ⚠️ 指**编译产物**不是 `.ts` 源码：打包版那份 node 跑不了 TS，
      //    dev 与打包吃同一份 dist，改完插件**必须重编**。
      pluginPath: `${ownRepo}/packages/dsh-plugin-host-bridge/dist/index.js`,
      tiersPluginPath: `${ownRepo}/packages/dsh-plugin-model-tiers/dist/index.js`,
    },
  };
}

/**
 * 随包 dsh 运行时的路径：`paths` 命令给的（Rust 侧 `resolve_dsh_runtime` 探出来的）。
 * 没装就是 `null` → 走 dev 那套（PATH 里的 node + 仓库里的 CLI）。
 */
export interface DshRuntimePaths {
  node_bin: string;
  app_dir: string;
  cli: string;
  plugin: string;
  plugin_model_tiers: string;
}

/** 由启动流程喂一次。存成模块级是因为 `launchSpecFor` 是**同步**的。 */
let dshRuntimePaths: DshRuntimePaths | null = null;
export function setDshRuntimePaths(p: DshRuntimePaths | null): void {
  dshRuntimePaths = p;
}

/** 随包 Python 与宿主 PATH（由 `paths` 命令喂一次）。
 *  dsh 会话里模型跑 `python` 时用它——**不依赖用户机器装没装 Python**，也不会撞上
 *  系统 Python 目录的 ACL（真机踩过：D:\Programs\Python\Library 被沙箱挡住，模型只能申请越权）。 */
let dshPythonBin = '';
let hostPathEnv = '';
export function setDshPython(bin: string, pathEnv: string): void {
  dshPythonBin = bin;
  hostPathEnv = pathEnv;
}

/** 把随包 Python 放到 PATH 最前（保留宿主 PATH：pwsh 等仍要能找到系统程序）。 */
function envWithPython(): Record<string, string> {
  if (!dshPythonBin) return {};
  return { PATH: `${dirname(dshPythonBin)};${hostPathEnv}` };
}

/**
 * **启动参数只有一个来源**（主面板与伴随小窗共用一份）。
 *
 * 两条路只差"谁来跑"：装过随包运行时就用自带的 node + 编好的 CLI + 编好的插件
 * （**不依赖系统 Node**）；没装走 dev 那套（PATH 里的 node + tsx + 仓库里的 .ts）。
 * 后面的 `--profile` / `--patch` 由 Rust 侧拼，不在这里。
 */
export function launchSpecFor(opts: { dataDir: string; endpoint: AiEndpoint }): DshLaunchSpec {
  const dshHome = join(opts.dataDir, 'dsh-home');
  const bits = routingBits(opts.endpoint);
  const envelope: Record<string, string> = {
    GONGWEIDAZI_TOKEN: '',
    ...bits.env,
    ...envWithPython(),
  };
  const rt = dshRuntimePaths;
  if (rt) {
    return {
      program: rt.node_bin,
      baseArgs: [rt.cli],
      cwd: '',
      processCwd: rt.app_dir,
      dshHome,
      provider: 'sheetpilot',
      model: bits.model,
      env: envelope,
      routingFingerprint: routingFingerprintOf(opts.endpoint),
      requiresEntitlement: false,
      patch: {
        ...bits.patch,
        tokenEnv: 'GONGWEIDAZI_TOKEN',
        pluginPath: rt.plugin,
        // 随包 Office 技能（Word/Excel/PPT 那套流程）——只在随包运行时挂。
        skillOfficePath: `${rt.app_dir}/node_modules/@deepseek-ai/dsh-skill-office/lib/index.js`,
        nodeBin: rt.node_bin,
        presentToolPath: `${rt.app_dir}/node_modules/@deepseek-ai/dsh-tool-present/lib/index.js`,
        tiersPluginPath: rt.plugin_model_tiers,
      },
    };
  }
  const spec = devLaunchSpec({ dshHome, endpoint: opts.endpoint });
  return { ...spec, env: { ...spec.env, ...envelope }, requiresEntitlement: false };
}

/** 哪个入口在用这个会话（插件据此知道自己替谁干活）。 */
export type DshEntry = 'main' | 'companion';

/** 拉起一次会话。`tools` 是客户端那份工具目录（单一真源在客户端）。 */
export async function dshStart(
  launch: DshLaunchSpec,
  sessionId: string,
  tools: DshClientTool[],
  entry: DshEntry,
): Promise<unknown> {
  return await invoke('dsh_start', { launch, sessionId, tools, entry });
}

/** 发一句话。turn 的过程走事件，不从这里返回。 */
export async function dshPrompt(sessionId: string, text: string): Promise<unknown> {
  return await invoke('dsh_prompt', { sessionId, text });
}

/** 停止（走插件 → `agent.cancel`；SDK 协议线上没有取消方法）。 */
export async function dshCancel(sessionId: string): Promise<void> {
  await invoke('dsh_cancel', { sessionId });
}

/** 关掉**一个**会话（换会话 / 关面板 / 关伴随窗）。 */
export async function dshStop(sessionId: string): Promise<void> {
  await invoke('dsh_stop', { sessionId });
}

export async function dshStatus(sessionId: string): Promise<{ running: boolean; pluginConnected: boolean }> {
  return await invoke('dsh_status', { sessionId });
}

/** 我们自己的工具执行完之后回话。⚠️ **带 sessionId**（工具 id 每个宿主内自增）。 */
export async function dshToolReply(sessionId: string, id: number, ok: boolean, markdown: string): Promise<void> {
  await invoke('dsh_tool_reply', { sessionId, id, ok, markdown });
}

/**
 * **本次任务的授权范围**（用户批过一次之后，后续审批直接替他答、不再弹窗）。
 * 三个失效点由 `agent-runner` 显式清：重新发提示词 / 任务结束 / 取消。
 */
const approvalGrants = new Set<string>();
/** 授权失效（重新发提示词 / 任务结束 / 取消时调）。 */
export function clearApprovalGrant(sessionId: string): void {
  approvalGrants.delete(sessionId);
}

/** 用户在审批弹窗上选完 → 回给挂起的那次审批（`allowed-once` 是唯一的放行）。 */
export async function dshApprovalReply(
  sessionId: string,
  id: number,
  outcome: DshApprovalOutcome,
): Promise<void> {
  await invoke('dsh_approval_reply', { sessionId, id, outcome });
}

/**
 * 用户对一次审批的决定。**只认 dsh 词表里那三个**（`unavailable` 是"没人应答"的失败态，
 * 不该由我们主动发出去）。
 */
export type DshApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled';

/** 桥抛出来的**审批问询**（沙箱提权、以及任何走 dsh 审批的动作）。 */
export interface DshApprovalRequest {
  id: number;
  sessionId?: string;
  /** 要放行的那次调用是哪个工具（如 `pwsh`）。 */
  toolName?: string;
  /** 那次调用的 id（同一次工具调用在审批与执行之间对得上）。 */
  callId?: string;
  /** 审计用的原因（结构化）。 */
  reason?: string;
  /** **模型自己写**的展示文案（`{ en, zh, … }`），我们原样端给用户。 */
  displayReason?: Record<string, string>;
  /** 用户选完调它。**必须回一次**，否则那次调用一直挂着。 */
  answer: (outcome: DshApprovalOutcome) => void;
}

/** 桥抛出来的工具调用（需要客户端执行并回话的那种）。 */
export interface DshToolCall {
  id: number;
  name: string;
  args: unknown;
}

/** 注册给 dsh 的**客户端工具**：名字 + 描述 + 原始 JSON Schema。 */
export interface DshClientTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** 客户端内建的确认呈现（模型只说"用哪个"，候选由客户端给） */
export type DshConfirmPreset = 'report-theme';

/**
 * 模型调 `confirm` 时交给 UI 的那次请求。
 * **拿到它的那一方必须最终 `accept` 或 `cancel`**，否则那个 turn 永远停着。
 */
export interface DshConfirmRequest {
  runId: string;
  /** 模型给的方案/进度原文（Markdown） */
  text: string;
  mode?: 'single' | 'multi';
  options?: DshConfirmOption[];
  /** `'report-theme'` = 内置报表主题的画廊（带色板）。给了它就忽略 `options`。 */
  preset?: DshConfirmPreset;
  accept: (payload?: { picks?: string[]; instructions?: string }) => void;
  cancel: () => void;
}

/** 关键节点上的一个候选（`label` 是用户看到并选择的那一行）。 */
export interface DshConfirmOption {
  label: string;
  description?: string;
}

/** 用户在关键节点上做的**一次选择**（原始答案，文案由界面按语言渲染）。 */
export interface DshConfirmAnswer {
  picks?: string[];
  instructions?: string;
  /** 用户点了取消——也是一次回答，同样留痕 */
  cancelled?: boolean;
}

/**
 * **「交给 AI 自主决策」** —— 弹窗页脚那颗键塞进 `picks` 的哨兵值。
 * 与 `lib/confirm.ts` 的 `AI_DECIDES` 是同一个词；这里再导出一次只为与 SheetPilot 同名。
 */
export { AI_DECIDES } from './confirm';

/**
 * 订阅事件并维护会话状态。返回注销函数（用仓库的 `lazyUnlisten`）。
 */
export function subscribeDsh(
  sessionId: string,
  handlers: {
    onState: (s: DshSessionState) => void;
    onToolCall: (call: DshToolCall) => void;
    onApproval?: (req: DshApprovalRequest) => void;
  },
): () => void {
  let state = createDshSessionState(sessionId);

  const offApproval = handlers.onApproval
    ? lazyUnlisten(() =>
        listen<{ id: number; sessionId?: string; toolName?: string; callId?: string; reason?: string; displayReason?: Record<string, string> }>(
          'dsh-approval-request',
          (e) => {
            if (e.payload?.sessionId && e.payload.sessionId !== sessionId) return;
            const id = e.payload.id;
            // **本次任务已有授权** → 直接替用户答，**不弹窗**
            if (approvalGrants.has(sessionId)) {
              void dshApprovalReply(sessionId, id, 'allowed-once').catch(() => undefined);
              return;
            }
            handlers.onApproval?.({
              id,
              sessionId: e.payload.sessionId,
              toolName: e.payload.toolName,
              callId: e.payload.callId,
              reason: e.payload.reason,
              displayReason: e.payload.displayReason,
              answer: (outcome) => {
                if (outcome === 'allowed-once') approvalGrants.add(sessionId);
                void dshApprovalReply(sessionId, id, outcome).catch(() => undefined);
              },
            });
          },
        ),
      )
    : () => {};

  const offFrame = lazyUnlisten(() =>
    listen<{ line: string; sessionId?: string }>('dsh-frame', (e) => {
      if (e.payload?.sessionId && e.payload.sessionId !== sessionId) return;
      state = reduceFrame(state, e.payload?.line ?? '');
      handlers.onState(state);
    }),
  );

  const offStream = lazyUnlisten(() =>
    listen<{ sessionId?: string; frame?: StreamFrame }>('dsh-stream', (e) => {
      if (e.payload?.sessionId && e.payload.sessionId !== sessionId) return;
      state = reduceStream(state, e.payload?.frame ?? {});
      handlers.onState(state);
    }),
  );

  const offTool = lazyUnlisten(() =>
    listen<{ id: number; sessionId?: string; name: string; args: unknown }>('dsh-tool-call', (e) => {
      if (e.payload?.sessionId && e.payload.sessionId !== sessionId) return;
      state = attachBridgeId(state, e.payload.id, e.payload.name);
      handlers.onState(state);
      handlers.onToolCall({ id: e.payload.id, name: e.payload.name, args: e.payload.args });
    }),
  );

  return () => {
    offFrame();
    offStream();
    offTool();
    offApproval();
  };
}
