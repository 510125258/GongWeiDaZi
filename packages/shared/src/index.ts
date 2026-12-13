export * from './report-themes.js';
export * from './artifact-kinds.js';
export * from './html-preview.js';
export * from './i-canvas.js';
export * from './tools.js';
export * from './tool-page.js';

import type { ArtifactFamily } from './artifact-kinds.js';
import type { ICanvasKind } from './i-canvas.js';

/** 项目（P0 文件库）：一组文件 + 业务处理（AI 生成 Python 脚本）。
 *
 *  `ArtifactFamily` 那个成员（**现在只剩 `report` 报表一族**，2026-10-09 删了 doc/deck）
 *  是**画布产物**，树上那一行的类型标签与图标由它决定；后缀表见 `artifact-kinds.ts`
 *  （认后缀的地方全从那里派生）。
 *
 *  `ICanvasKind` 那个成员（`.ick`）是**另一族**：一份自包含 HTML 文档
 *  就是全部，没有定义 JSON、没有物化数据、不配对，后缀表见 `i-canvas.ts`。 */
export type ProjectFileKind = 'excel' | 'csv' | 'tsv' | 'json' | 'markdown' | 'text' | 'html' | ArtifactFamily | ICanvasKind | 'image' | 'pdf' | 'zip' | 'word' | 'ppt' | 'other';

export type ProjectFileStatus = 'uploading' | 'ready' | 'error';

export interface ProjectFileItem {
  id: string;
  name: string;
  kind: ProjectFileKind;
  size: number;
  status: ProjectFileStatus;
  /** 存储路径（绝对） */
  path: string;
  /** 所属分组 id（缺省 = 根级文件，不属于任何分组） */
  group?: string;
  /** 父级内混合排序序号（文件与子文件夹共享）；缺省=按数组顺序，文件在前 */
  order?: number;
  createdAt: string;
}

export type ProjectStatus = 'active' | 'archived';

export interface ProjectGroup {
  id: string;
  /** 分组名；AI 产出分组为 'AI-1'…'AI-n' */
  name: string;
  /** 父分组 id；undefined = 根级分组 */
  parentId?: string;
  /** 父级内混合排序序号（文件与子文件夹共享）；缺省=按数组顺序，文件在前 */
  order?: number;
}

export interface ProjectRecord {
  id: string;
  name: string;
  description?: string;
  userId: string;
  status: ProjectStatus;
  /** 未删除的文件（按 id 引用）。外部化后超阈值时可能只留 fileCount，files 为空数组 */
  files: ProjectFileItem[];
  /** 文件总数（外部化后 getProject 返回计数，files 不全量时用） */
  fileCount?: number;
  /** 文件分组列表（缺省时前端按根级渲染） */
  groups?: ProjectGroup[];
  /** 项目列表手动排序序号（列表页整行拖拽排序）。缺省=未钉序，在尾部按 updatedAt 倒序；reorderProjects 赋值、resetProjectsOrder 清空 */
  order?: number;
  createdAt: string;
  updatedAt: string;
}

export type RunStatus = 'pending' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled';

/** 运行模式：script=自由脚本；media=媒体转换；agent=Tool-Calling agent */
export type RunMode = 'script' | 'media' | 'agent';

/** agent 单步工具调用轨迹（实时 toolTrace / 会话消息持久化） */
export interface AgentTraceEntry {
  seq: number;
  tool: string;
  /** 工具参数（sanitize 后，不含 base64/大字段） */
  args?: unknown;
  status: 'running' | 'ok' | 'error';
  /** 工具结果 MD（截断） */
  markdown?: string;
  ts: string;
}

/** 媒体转换（图片/PDF 逐页识别）的产出文件格式。默认 xlsx；仅当用户需求显式要求其它格式时由方案 LLM 指定 */
export type MediaOutputFormat = 'xlsx' | 'csv' | 'tsv' | 'json' | 'md' | 'txt' | 'docx' | 'pdf';

/** AI 面板方案：结构化数据（存进消息随会话持久化，前端 antd Steps/Tag 渲染） */
export interface AiPlan {
  goal: string;
  steps: string[];
  output: string;
  notes?: string;
  /** 媒体转换产出格式（方案 LLM 决定，默认 xlsx；数据模式无关字段） */
  format?: MediaOutputFormat;
}

/** AI Editor 对话消息 */
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  /** user: 需求文本；assistant: 方案/状态文本 */
  content: string;
  /** assistant 消息关联的 run（有则渲染状态/产出预览） */
  runId?: string;
  /** assistant 方案消息的结构化数据（可选；旧消息/解析失败时缺省） */
  planJson?: AiPlan;
  /** agent run 的工具调用轨迹（刷新后从消息恢复展示） */
  toolTrace?: AgentTraceEntry[];
  /** agent run 的最终 MD 总结 */
  agentSummary?: string;
  /** agent 关键节点确认快照（每轮确认内容固化到消息；新一轮另起气泡） */
  confirmSnapshot?: { text: string; ts: string };
  /** 方案被后续修订取代（冻结的旧方案标记；前端显示「已修订」状态，一问一答各占新气泡） */
  superseded?: boolean;
  /** 用户点了「重新描述」放弃该方案（content 随之变成本地化的提示语；判定用本标志，不再比字符串） */
  discarded?: boolean;
  createdAt: string;
}

/** 输入文件样本模式：sample=前 N 行样本（默认）；full=完整数据（模板/填表场景） */
export type InputFileMode = 'sample' | 'full';

/** AI 面板文件区三 Tab 的选择集：处理/样本/模板 */
export interface AiSelectedFiles {
  /** 处理文件：AI 生成脚本后真正要处理的文件（1..N） */
  processIds: string[];
  /** 样本文件：数据模式下提交给 AI 分析的样本（必填，手动选，建议 2-5 个） */
  sampleIds: string[];
  /** 模板文件：目标格式参考（0-1 个，可选） */
  templateIds: string[];
}

/** AI Editor 会话（每个项目可有多个，互不干扰的对话上下文） */
export interface AiSession {
  id: string;
  projectId: string;
  name: string;
  messages: ChatMessage[];
  /** AI 面板最后勾选的输入文件 id（按会话存库，切换会话各自恢复）。三 Tab 拆分后即处理文件 */
  aiSelectedFileIds?: string[];
  /** 样本文件 id（三 Tab；数据模式提交给 AI 分析的样本） */
  aiSelectedSampleFileIds?: string[];
  /** 模板文件 id（三 Tab；0-1 个目标格式参考） */
  aiSelectedTemplateFileIds?: string[];
  /** 已选文件各自的样本模式（fileId → mode；缺省按 sample）。与 aiSelectedFileIds 一起存库 */
  aiSelectedFileModes?: Record<string, InputFileMode>;
  createdAt: string;
  updatedAt: string;
}

/** 会话列表项（不含消息体，用于下拉/列表） */
export interface AiSessionSummary {
  id: string;
  name: string;
  updatedAt: string;
  messageCount: number;
}

/**
 * 用户在关键节点上做的**一次选择**（勾了什么／自己加了什么／写了什么补充／取消）。
 *
 * 存的是**原始答案**、不是渲染好的那句话：文案得按用户语言来（`confirmEcho`），
 * 落库的东西要跟语言无关。回显到气泡里的就是它。
 */
export interface RunChoice {
  picks?: string[];
  instructions?: string;
  /** 用户点了「取消」——也是一次回答，同样留痕 */
  cancelled?: boolean;
  /** 这次选择**在回答的问题**（模型发起 confirm 时给的那段话）。
   *  回显时和选项画在同一块里，用户才知道每个选择是在回答什么。老记录无此字段。 */
  question?: string;
  /** 用户答这一下时，那一轮走到**第几步**（事件流的 `step`）。
   *  回显要落在**信息流里那个位置**（用户口径：放到信息流中，不要固定在底部）——
   *  没有它就只按先后排在末尾，那正是「固定在底部」，要避免的。老记录无此字段。 */
  step?: number;
  ts: string;
}

export interface RunRecord {
  id: string;
  projectId: string;
  /** 发起该 run 的用户 id（并发限制计数用；老 run 无此字段） */
  userId?: string;
  status: RunStatus;
  /** 运行模式（agent=Tool-Calling；缺省/老 run 视为 script 或 media） */
  mode?: RunMode;
  /** AI 生成脚本的保存路径（绝对） */
  scriptPath?: string;
  /** AI 生成的脚本源码（对话流程用，前端「查看脚本」展示） */
  scriptCode?: string;
  /** AI 报表：Report JSON 的落盘路径（绝对，<OFFICE_SHARE_DIR>/<runId>/report.json）。
   *  有它说明这个 run 产出了报表，面板据此渲染预览（设计稿 §11：报表不新增实体，就挂在这个 run 上） */
  reportPath?: string;
  /** AI 报表修订（组件级 AI 编辑）：本次 run 的**基准** Report JSON 路径（绝对）。
   *  有它说明这个 run 是「改一份已有报表」而不是新建——agent 只允许提交补丁。
   *
   *  取的是**树里那份 `.json`**（`projects-files/.../<报表名>.json`）：`<shareDir>/<runId>/report.json`
   *  只对产出它的那个 run 有效，且启动清扫会回收该目录（见 lib.rs 的清扫豁免），当不了跨会话的基准。 */
  baseReportPath?: string;
  /** AI 报表**刷新**：本次 run 保住了哪一份报表的数据集（旧 run 的 id）。刷新不进 agent loop、
   *  也不接受补丁，所以既不能复用 baseReportPath（那会让 agentToolsOf 挂上 update_report，
   *  并走进「从基准继承」的重试路径），也不该跟修订混在同一个字段里。纯溯源用。 */
  refreshFromRunId?: string;
  /** 本次运行的输入文件 id 列表 */
  inputFileIds: string[];
  /** 本次运行的目标格式模板文件 id（0-1 个） */
  templateFileIds?: string[];
  /** 发起该运行的**会话句柄**：取消、续跑、面板按会话过滤都用它。 */
  sessionId?: string;
  /** 发起该运行的 **AI 会话 id**（`conversations` 表的键，裸 uuid）。
   *  收工给产出挑分组时拿它去 `conversations` 查**会话名**。 */
  aiSessionId?: string;
  /** 重试指向的旧 run id（本次是上次失败 run 的重试） */
  retryRunId?: string;
  /** 脚本语言：python（openpyxl/pandas） */
  lang?: 'python';
  /** 脚本执行的 stdout */
  stdout?: string;
  stderr?: string;
  error?: string;
  /** 结构化错误码（如 QUOTA.SINGLE_FILE_TOO_LARGE）：前端按码本地化展示，不依赖匹配 error 文案 */
  errorCode?: string;
  /** 结构化错误码的插值参数（如 { max: '200 MB' }） */
  errorParams?: Record<string, string | number>;
  /** 产出文件绝对路径列表 */
  outputs: string[];
  /** AI 运行完成时已注册进项目文件库的产出文件（手动 code 运行无此字段） */
  outputFiles?: ProjectFileItem[];
  /** `outputFiles` 里**就地更新**（覆盖了原有文件本体、旧版进了版本历史）的那几份的 id。
   *  剩下的就是本轮新增的。结果卡片据此分开说「已更新」与「新增」——不然用户分不清
   *  「我的文件被改了」和「又多了一份」（老 run 无此字段，按全部为新增展示）。 */
  updatedFileIds?: string[];
  /** 媒体转换进度（图片/PDF：已识别页 / 总页数）；非媒体 run 无此字段 */
  progress?: { done: number; total: number };
  /** 已增量落地的脚本产出 relPath（暂停后继续去重用；内部字段，不展示） */
  landedRelPaths?: string[];
  /** AI 报表三件套（定义 json / xlsx / html）相对 <shareDir>/<runId> 的路径。
   *  报表不经过沙箱 exec 的 finalize 声明，所以单独记一份，run 收尾时并进 finalize 落地 */
  reportArtifacts?: string[];
  /** 媒体转换 run 的识别数据落盘路径（data/media-runs/{runId}.json）。再次执行时读它复用识别结果，不重跑视觉模型 */
  mediaDataPath?: string;
  /** 媒体转换（图片/PDF）的产出文件格式；再次执行沿用。老 run 缺省视为 xlsx */
  outputFormat?: MediaOutputFormat;
  /** 媒体转换的用户识别指令（续跑/重试沿用；脚本 run 无此字段） */
  instructions?: string;
  /** agent run 的工具调用轨迹（2s 轮询实时展示） */
  agentTrace?: AgentTraceEntry[];
  /** agent run 的最终 MD 总结 */
  agentSummary?: string;
  /** 这一轮**为什么结束**（`max-tokens` / `error`）；有它就说明这一轮可能没干完。 */
  /** 本轮里用户在关键节点上做过的选择（按先后）。**回显在那一轮的气泡里**——
   *  用户口径 2026-10-02：「要回显到 AI 会话的气泡里面，要有连续性，不能单独起一个气泡」。
   *  存 run 上而不是只放内存：刷新/切回来时那一轮的气泡退化成 `agentSummary`，
   *  这块只在内存里的话，历史里就查不到"当时是怎么定的"了。 */
  turnChoices?: RunChoice[];
  turnEnd?: 'max-tokens' | 'error';
  /** agent 待用户确认（关键节点暂停；前端确认卡展示 text，确认后恢复循环） */
  pendingConfirm?: { text: string; ts: string };
  /** agent resume 需要的 messages（内部字段；确认后恢复循环用） */
  agentResumeMessages?: unknown[];
  /** 输入源文件 id → agent 工作区文件名（重名去重后；agent 按工作区名读文件才能区分同名的不同文件夹文件） */
  agentWorkspaceNameOf?: Record<string, string>;
  /** agent 已确认次数（首次运行强制两次确认：方案→规划/待执行；达 2 次后才允许执行产出） */
  agentConfirmCount?: number;
  /** agent ①段数据计算脚本（再次执行复用，不重新 AI 生成） */
  computeCode?: string;
  /** agent ②段已执行工具调用序列（再次执行重放，不重新 AI 决策） */
  agentToolPlan?: { tool: string; args?: unknown }[];
  startedAt?: string;
  finishedAt?: string;
  createdAt: string;
}

/** 取中文名，未知回退原始值 */
export function labelOf(map: Record<string, string>, key: string | undefined): string {
  return key ? (map[key] ?? key) : '-';
}

/** 版面块：本地识别/画布导入使用的结果形状（字段名沿用历史接口命名）。
 *
 *  **字段名逐字照抄接口**（下划线命名），不在这里换成驼峰：这份形状要与接口文档对得上，
 *  改名之后每次核对都要在脑子里翻译一层，而认错字段的症状是**画布空白且不报错**。 */
export interface OcrLayoutBlock {
  /** 类型：text / doc_title / paragraph_title / number / table / image / seal / chart / header / footer … */
  block_label?: string;
  /** 内容：**带 `\n` 换行**；表格是 `<table>` HTML；公式是 LaTeX；图片块为空 */
  block_content?: string;
  /** 整块坐标 `[x0, y0, x1, y1]`（原图像素）。接口**只给整块**，没有行坐标。 */
  block_bbox?: number[];
  block_id?: number | string;
  block_order?: number | string;
}

/* ------------------------- 多语言（i18n） ------------------------- */

/** 内置基础语言。zh-CN 为唯一手写权威源；其余语言由翻译 job 从 zh-CN 批量生成（运行时动态，见 /api/i18n/locales）。 */
export const SUPPORTED_LANGS = ['zh-CN', 'en-US'] as const;
export type SupportedLang = (typeof SUPPORTED_LANGS)[number];
/** 默认语言：用户缺语言字段 / 未登录 / 语言包缺失时统一回退 */
export const DEFAULT_LANG: SupportedLang = 'zh-CN';
/** 语言展示名（C 端切换器 / 后台展示用） */
export const LANG_LABELS: Record<string, string> = {
  'zh-CN': '简体中文',
  'en-US': 'English',
};

/** 语言 → 国家代码（C 端语言列表国旗/区域展示）。显式映射优先，缺省从 locale tag 区域子标签推导（如 de-DE→DE），兜底 CN */
export const LANG_COUNTRY: Record<string, string> = {
  'zh-CN': 'CN',
  'en-US': 'US',
  'fr-FR': 'FR',
  'ja-JP': 'JP',
  'ko-KR': 'KR',
};

/** 语言 → 国家代码：语言列表（/api/i18n/locales）与 C 端语言切换共用同一来源 */
export function countryCodeForLang(lang?: string): string {
  if (!lang) return 'CN';
  return LANG_COUNTRY[lang] ?? lang.split('-')[1]?.toUpperCase() ?? 'CN';
}

/** 存储配额（system_config key='storageQuota' 全局默认 + key='storageQuotaOverrides' 按用户覆盖）。
 *  任一字段 0 = 不限制。覆盖存在则整体替换全局（未来付费分层 = 给用户写覆盖）。 */
export interface StorageQuota {
  /** 每用户文件数上限 */
  maxFilesPerUser: number;
  /** 每用户总容量上限（bytes） */
  maxBytesPerUser: number;
  /** 单文件硬顶（bytes）：上传与 AI 产出都拦 */
  maxBytesPerFile: number;
}
