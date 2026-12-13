/**
 * 桌面本地业务错误（对齐 API 的 AppError 语义：{statusCode, code, params, message}）。纯 TS，浏览器可用。
 * 本地错误文案走 UI 语言：由 i18n 模块在初始化后注册 translator/locale hook
 * （反向注入，避免本文件反向依赖 i18n/API 造成循环）。
 * 全 5 语走语言包 err.<code>（见 i18n/index.ts 注入的 translateFn）；注入前/语言包缺键时回落下方内置 zh/en 表。
 */

export interface AppErrorBody {
  statusCode: number;
  code: string;
  params: Record<string, string | number>;
  message: string;
}

/** 当前 UI 语言读取器（i18n 初始化后注册；未注册默认 zh-CN） */
let localeFn: (() => string) | null = null;
export function setErrorLocale(fn: () => string): void {
  localeFn = fn;
}

/** 语言包翻译器（i18n 初始化后注册）：取 err.<code>，缺键时用传入的 defaultValue 兜底 */
let translateFn: ((key: string, opts?: Record<string, unknown>) => string) | null = null;
export function setErrorTranslator(fn: (key: string, opts?: Record<string, unknown>) => string): void {
  translateFn = fn;
}

/** 通用文案翻译（任意 i18n 键）。供处在 i18n 依赖环上的底层模块使用——
 *  本文件零 import，从这里取翻译不会像直接 import i18n 那样成环。未注入时回落 defaultValue。 */
export function tr(key: string, opts?: Record<string, unknown>): string {
  if (translateFn) return translateFn(key, opts);
  return String(opts?.defaultValue ?? key);
}

export class AppError extends Error {
  constructor(
    readonly code: string,
    readonly params: Record<string, string | number> = {},
    readonly status: number = 400,
    message?: string,
  ) {
    super(message ?? localMessage(code, params));
    this.name = 'AppError';
  }

  toBody(): AppErrorBody {
    return { statusCode: this.status, code: this.code, params: this.params, message: this.message };
  }
}

/** 存储配额撞顶（单文件/总量） */
export class StorageQuotaExceededError extends AppError {
  constructor(code: string, params?: Record<string, string | number>) {
    super(code, params, 400);
    this.name = 'StorageQuotaExceededError';
  }
}

export function throwErr(code: string, params?: Record<string, string | number>, status?: number): never {
  throw new AppError(code, params, status);
}

export function normalizeError(e: unknown): { message: string; code?: string; params?: Record<string, string | number> } {
  if (e instanceof AppError) return { message: e.message, code: e.code, params: e.params };
  // 非 AppError 的普通 Error 也可能带机器码（API 那条链直接抛带 .code 的 Error），
  // 丢了它 AI 面板就分不出「Key 失效 / 额度耗尽 / 授权到期」，只能一律显示网络错误
  if (e instanceof Error) {
    const { code, params } = e as { code?: string; params?: Record<string, string | number> };
    return { message: e.message, code, params };
  }
  return { message: String(e) };
}

const MSG: Record<string, { zh: string; en: string }> = {
  'QUOTA.SINGLE_FILE_TOO_LARGE': { zh: '单个文件过大，无法上传', en: 'File too large to upload' },
  'QUOTA.TOO_MANY_FILES': { zh: '文件数量超出限制', en: 'Too many files' },
  'QUOTA.STORAGE_FULL': { zh: '存储空间已满', en: 'Storage quota exceeded' },
  'QUOTA.CHECK_UNAVAILABLE': { zh: '无法联网核对存储配额，已暂停写入以保护数据。请联网后重试（联网登录一次即可缓存配额，之后可离线继续）', en: 'Cannot verify storage quota offline; writes paused to protect your data. Reconnect and retry (logging in once online caches your quota for offline use)' },
  'QUOTA.RUN_STORAGE_FULL': { zh: '本次处理产生的文件超出存储配额', en: 'Output of this run exceeds the storage quota' },
  'QUOTA.RUN_ABORTED': { zh: '存储空间已满：本次运行已达存储上限已停止，已产出文件保留，可清理后重跑', en: 'Storage full: run stopped at the storage cap; produced files were kept. Free space and rerun.' },
  'RUN.TOO_MANY_CONCURRENT': { zh: '同时进行的任务过多，请稍后再试', en: 'Too many concurrent tasks, please retry later' },
  'RUN.NOT_FOUND': { zh: '任务不存在', en: 'Task not found' },
  'RUN.MIXED_FILES': { zh: '处理文件不能同时包含普通文件和图片/PDF（模板除外）。可先将图片/PDF 转换为 Excel 文件，再进行二次处理。', en: 'Processing files cannot mix normal files with images/PDF (template excluded). Convert images/PDF to Excel first, then process.' },
  'RUN.NO_INSTRUCTIONS': { zh: '请输入处理需求', en: 'Please describe the task' },
  'RUN.ONE_TEMPLATE_MAX': { zh: '模板文件最多选择一个', en: 'Choose at most one template file' },
  'RUN.TEMPLATE_NO_MEDIA': { zh: '图片/PDF 不支持设为模板（模板须为普通格式文件，如 Excel/Word）', en: 'Images/PDF cannot be templates (templates must be normal files such as Excel/Word)' },
  'RUN.PDF_NO_PAGES': { zh: 'PDF 无内容页', en: 'The PDF has no pages' },
  'RUN.VISION_FAILED': { zh: '视觉识别失败: {{error}}', en: 'Vision recognition failed: {{error}}' },
  'RUN.INPUT_FILE_MISSING': { zh: '部分输入文件已不存在，无法继续处理，请重新执行', en: 'Some input files no longer exist; please rerun' },
  'RUN.NO_PENDING_CONFIRM': { zh: '该任务没有待确认的节点或已处理', en: 'No step awaits confirmation, or it was already handled' },
  'RUN.REPORT_DESIGN_NO_GROUP': { zh: '找不到这个文件夹，无法在其中新建报表', en: 'This folder could not be found, so the report cannot be created in it' },
  'RUN.REPORT_DESIGN_DATASET': { zh: '这份数据建不了数据集：{{detail}}', en: 'Could not build a dataset from this data: {{detail}}' },
  'RUN.REPORT_DESIGN_INVALID': { zh: '这份报表没通过校验：{{detail}}（报表与数据均未改动）', en: 'This report failed validation: {{detail}} (the report and data are unchanged)' },
  'RUN.REPORT_DESIGN_FAILED': { zh: '报表定义已保存，但产物没重出成功，请再试一次', en: 'The report definition was saved, but the artifacts were not regenerated. Please try again' },
  // 文档那一套（`agent-runner` 的「文档设计器（手工路径）」）。与上面三条一一对应，**不是复用**：
  // 三条文案里各有一处「报表」是用户看得见的名词，共用一条就会对着文档说报表。
  'RUN.DOC_DESIGN_NO_GROUP': { zh: '找不到这个文件夹，无法在其中新建文档', en: 'This folder could not be found, so the document cannot be created in it' },
  'RUN.DOC_DESIGN_INVALID': { zh: '这份文档没通过校验：{{detail}}（文档与文件均未改动）', en: 'This document failed validation: {{detail}} (the document and its files are unchanged)' },
  'RUN.DOC_DESIGN_FAILED': { zh: '文档定义已保存，但产物没重出成功，请再试一次', en: 'The document definition was saved, but the artifacts were not regenerated. Please try again' },
  // 演示那一套（`agent-runner` 的「演示设计器（手工路径）」）。与上面两组一一对应，**同样不是复用**：
  // 名词换成「演示」，而 `INVALID` 那句尾注收短成「定义未改动」——文档那句写的是「文档与文件均未改动」
  // （它有两件东西可指），演示这里被校验的只有定义本身，多写一件等于许一个做不到的承诺。
  'RUN.DECK_DESIGN_NO_GROUP': { zh: '找不到这个文件夹，无法在其中新建演示', en: 'This folder could not be found, so the deck cannot be created in it' },
  'RUN.DECK_DESIGN_INVALID': { zh: '这份演示没通过校验：{{detail}}（定义未改动）', en: 'This deck failed validation: {{detail}} (the definition is unchanged)' },
  'RUN.DECK_DESIGN_FAILED': { zh: '演示定义已保存，但产物没重出成功，请再试一次', en: 'The deck definition was saved, but the artifacts were not regenerated. Please try again' },
  'RUN.SCRIPT_BLOCKED': { zh: '脚本包含文件删除操作，已禁止执行（{{operation}}）', en: 'The script contains a file-delete operation and was blocked ({{operation}})' },
  'RUN.AGENT_MAX_ITERATIONS': { zh: '处理步骤过多已自动停止，请精简需求后重试', en: 'Too many steps; stopped automatically. Please simplify and retry' },
  'RUN.AGENT_TIMEOUT': { zh: '处理超时已自动停止，请精简需求后重试', en: 'Processing timed out and stopped. Please simplify and retry' },
  'PROJECT.DUP_FILE': { zh: '该位置已存在同名文件', en: 'A file with the same name already exists here' },
  'PROJECT.DUP_NAME': { zh: '已存在同名项目', en: 'A project with this name already exists' },
  'PROJECT.NOT_FOUND': { zh: '项目不存在', en: 'Project not found' },
  'FILE.NOT_FOUND': { zh: '文件不存在', en: 'File not found' },
  'FILE.RENAME_EXT': { zh: '扩展名不能改（文件类型由它决定）', en: 'The extension cannot be changed (it determines the file type)' },
  'FILE.RENAME_DUP': { zh: '同级已存在同名文件', en: 'A file with this name already exists here' },
  'UPLOAD.TYPE_NOT_ALLOWED': { zh: '不支持的文件类型', en: 'File type not supported' },
  'SESSION.NAME_REQUIRED': { zh: '会话名称不能为空', en: 'Session name is required' },
  'SESSION.NOT_FOUND': { zh: '会话不存在', en: 'Session not found' },
};

/** 按当前 UI 语言取文案：优先语言包 err.<code>（全 5 语）；未注入/缺键回落内置 zh/en；均缺→code */
export function localMessage(code: string, params?: Record<string, string | number>): string {
  const loc = localeFn?.() ?? 'zh-CN';
  const zh = loc.toLowerCase().startsWith('zh');
  const builtin = zh ? MSG[code]?.zh : (MSG[code]?.en ?? MSG[code]?.zh);
  if (translateFn) {
    return translateFn(`err.${code}`, { defaultValue: builtin ?? code, ...(params ?? {}) });
  }
  let tpl = builtin ?? code;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      tpl = tpl.split(`{{${k}}}`).join(String(v));
    }
  }
  return tpl;
}
