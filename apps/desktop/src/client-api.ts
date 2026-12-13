import { getOrchestration } from './orchestration';
import { invoke } from '@tauri-apps/api/core';
import { writeFileB64, readFileB64, moveFile, mkdir, writeText, deleteFile } from './lib/ipc-fs';
import { dirname, extname, join } from './lib/path';
import { storagePathFor } from './lib/storage';
import { modelDocHtml } from './lib/i-canvas-html';
import { I_CANVAS_FLOW_DEFAULTS, blankModel } from './lib/i-canvas-doc';
import type {
  DatasetImportResult,
  DatasetInspectResult,
  DatasetModelResult,
  DatasetProfileResult,
  DatasetQueryResult,
  DatasetQuerySpec,
  OfficeEngine,
  OfficeEngines,
  OpenFileSnapshot,
  ReportDoc,
  ReportSaveIssue,
  ReportSourceJoin,
} from './lib/office-client';
import { I_CANVAS_KINDS_DEF } from '@gongweidazi/shared';
import { snapshotOfFile, listVersions, restoreVersion, previewVersionHtml, previewVersionBytes, deleteFileVersions, type FileVersion } from './lib/file-versions';
export type { FileVersion } from './lib/file-versions';
import { AppError, StorageQuotaExceededError } from './lib/error';
import type {
  AiSelectedFiles,
  AiSession,
  AiSessionSummary,
  ChatMessage,
  ICanvasKind,
  ProjectFileItem,
  ProjectRecord,
  RunRecord,
  StorageQuota,
} from '@gongweidazi/shared';

/**
 * 工位搭子桌面端 API 面（纯本地）：
 * 项目 / 文件 / 版本 / 会话 / Office 引擎全部直接调用本地编排层（Tauri IPC），
 * 不含任何服务器端调用。
 */
/* ------------------------- 错误类型（对齐 api-client.ApiError） ------------------------- */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** 后端业务错误机器码（如 QUOTA.SINGLE_FILE_TOO_LARGE）；本地编排的 AppError.code 也会映射过来 */
    readonly code?: string,
    /** 插值参数（{{name}} → 值，供前端本地化展示） */
    readonly params?: Record<string, string | number>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
/** 本地编排抛出的 AppError → ApiError（保留 code/params/status，前端按码本地化/匹配） */
function fromAppError(e: unknown): never {
  if (e instanceof AppError) throw new ApiError(e.message, e.status, e.code, e.params);
  throw e;
}
/** 系统默认浏览器打开外部 http/https 链接（Rust open_url；仅放行 http/https） */
export async function openExternal(url: string): Promise<void> {
  await invoke('open_url', { url });
}

/** 打开**本地**文件（系统默认程序）/ 在资源管理器里定位它（`reveal=true`）。
 *  ⚠️ 与 `openExternal` 分开：那条只放行 http/https，喂本地路径会被后端挡回来。 */
export async function openLocalPath(path: string, reveal = false): Promise<void> {
  await invoke('open_path', { path, reveal });
}

/** invoke 错误归一化为 Error（Tauri 2 的 command Err(String) reject 的是 string，不是 Error 对象） */
function invokeErr(e: unknown): Error {
  if (e instanceof Error) return e
  return new Error(typeof e === 'string' ? e : String(e ?? '操作失败'))
}
/** 导出全部数据（db + projects-files + file-versions）到目标目录下 GongWeiDaZi-backup.zip（换机迁移） */
export async function exportAllData(destDir: string): Promise<void> {
  try {
    await invoke('export_all_data', { destDir });
  } catch (e) {
    throw invokeErr(e);
  }
}

/** 恢复数据到暂存区（不动当前数据；重启应用后生效，替换当前数据前自动备份）。
 *  账号隔离下导入绑定当前登录账号（跨账号导入：A 的备份由 B 导入后归属 B）。 */
export async function stageRestore(zipPath: string): Promise<void> {
  try {
    await invoke('stage_restore', { zipPath, targetUserId: localUserId() });
  } catch (e) {
    throw invokeErr(e);
  }
}
function orch(): Promise<Awaited<ReturnType<typeof getOrchestration>>> {
  return getOrchestration();
}

/** 桌面单用户：本地数据统一归属本机用户 */
function localUserId(): string {
  return 'local-user';
}
/** 本地业务错误包装：AppError → ApiError（web 组件按 e instanceof ApiError && e.code 匹配） */
async function localCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    return fromAppError(e);
  }
}
/* ------------------------- projects（本地端） ------------------------- */

export function listProjects(): Promise<ProjectRecord[]> {
  return localCall(() => orch().then((o) => o.projects.listByUser(localUserId())));
}

export function createProject(name: string, description?: string): Promise<ProjectRecord> {
  return localCall(() => orch().then((o) => o.projects.create(localUserId(), name, description)));
}

export function getProject(id: string): Promise<ProjectRecord> {
  return localCall(() => orch().then((o) => o.projects.getOwned(id, localUserId())));
}

export function renameProject(id: string, name: string): Promise<ProjectRecord> {
  return localCall(() => orch().then((o) => o.projects.updateName(id, name, localUserId())));
}

/** 桌面端删除 = 归档（隐藏；文件保留在本地磁盘） */
export function deleteProject(id: string): Promise<{ ok: boolean }> {
  return localCall(async () => {
    await (await orch()).projects.archive(id, localUserId());
    return { ok: true };
  });
}

/** 项目列表全量重排（orderedIds 需为当前账号全部活跃项目 id 的有序列表） */
export function reorderProjects(orderedIds: string[]): Promise<{ ok: boolean }> {
  return localCall(async () => {
    await (await orch()).projects.reorderProjects(localUserId(), orderedIds);
    return { ok: true };
  });
}

/** 恢复默认排序 = 清空全部 order → 按最近更新时间倒序 */
export function resetProjectsOrder(): Promise<{ ok: boolean }> {
  return localCall(async () => {
    await (await orch()).projects.resetProjectsOrder(localUserId());
    return { ok: true };
  });
}

export function listProjectFiles(
  projectId: string,
  opts: { groupId?: string; offset?: number; limit?: number; sort?: 'latest' } = {},
): Promise<{ files: ProjectFileItem[]; total: number }> {
  return localCall(() => orch().then((o) => o.projects.listFilesPaged(projectId, opts, localUserId())));
}

/** 本地文件上传：FileReader 读字节 → base64 → 写 filesDir/<projectId>/<groupPath>/<原名> → ProjectsService.addFile */
export async function uploadProjectFile(projectId: string, file: File, groupId?: string): Promise<{ file: ProjectFileItem }> {
  try {
    // 旧版二进制格式（.xls/.doc/.ppt）**从 2026-10-02 起可以收了**：随包 LibreOffice 能把它们转成带 X 的
    // 版本（预览 / 目录树「转为 …」/ 分享前自动转）。原先这里直接拒（`UPLOAD.LEGACY_FORMAT`），
    // 那是"没有任何东西读得懂它们"的年代留下的闸——留着它，新做的转换链一处也用不上。
    const o = await orch();
    const project = await o.projects.getOwned(projectId, localUserId());
    const b64 = await fileToBase64(file);
    const gid = groupId && groupId !== 'default' ? groupId : undefined;
    const dest = storagePathFor(o.filesDir, project, gid, file.name);
    await writeFileB64(dest, b64);
    const item = await o.projects.makeFileItem(dest, file.name, gid);
    await o.projects.addFile(project, item);
    return { file: item };
  } catch (e) {
    return fromAppError(e);
  }
}

/** 项目文件原始字节（base64）——预览/下载统一用 */
export async function getProjectFileContent(projectId: string, fileId: string): Promise<string> {
  try {
    const o = await orch();
    const f = await o.projects.getFileInProject(projectId, fileId, localUserId());
    return readFileB64(f.path);
  } catch (e) {
    return fromAppError(e);
  }
}

/** 保存文本/代码文件内容（CodeEditorPreview）：写前拍快照（内容必变，直接保留） */
export async function saveProjectFileContent(projectId: string, fileId: string, content: string): Promise<{ size: number }> {
  return localCall(async () => {
    const o = await orch();
    const f = await o.projects.getFileInProject(projectId, fileId, localUserId());
    await snapshotOfFile(o.dataDir, f, 'manual').catch(() => {});
    return o.projects.saveFileContent(projectId, fileId, content, localUserId());
  });
}

/* ------------------------- 文件版本历史（本地 file-versions；伴随窗 AI / 主窗覆盖 / 编辑器保存自动快照） ------------------------- */

/** 版本列表（时间升序，最新在后；UI 倒序展示） */
export function listFileVersions(_projectId: string, fileId: string): Promise<FileVersion[]> {
  return localCall(async () => {
    const o = await orch();
    return listVersions(o.dataDir, fileId);
  });
}

/** 回滚：版本文件覆盖当前文件路径（覆盖前留一版，见 file-versions）。目标被 Excel/WPS 占用 → 抛 FILE_LOCKED */
export async function restoreFileVersion(
  _projectId: string,
  fileId: string,
  versionId: string,
  batchId?: string,
): Promise<void> {
  const o = await orch();
  await restoreVersion(o.dataDir, fileId, versionId, batchId);
}

/** 版本内容 → HTML 字符串（弹窗内只读预览） */
export async function previewFileVersionBytes(
  _projectId: string,
  fileId: string,
  versionId: string,
): Promise<{ bytes: ArrayBuffer; name: string }> {
  const o = await orch();
  return previewVersionBytes(o.dataDir, fileId, versionId);
}

export async function previewFileVersion(_projectId: string, fileId: string, versionId: string): Promise<string> {
  const o = await orch();
  return previewVersionHtml(o.dataDir, fileId, versionId);
}

/** 清理文件全部版本（删除文件/项目时调用；失败静默） */
export async function clearFileVersions(_projectId: string, fileId: string): Promise<void> {
  const o = await orch();
  await deleteFileVersions(o.dataDir, fileId);
}

export function deleteProjectFile(projectId: string, fileId: string): Promise<{ ok: boolean; files: number }> {
  return localCall(async () => {
    const o = await orch();
    // 路径必须在 removeFile 之前取——删完元数据就查不到这个文件了（2026-10-09 恢复：
    // 源文件没了，挂在它上面的数据集就是孤儿，顺手清掉；见 `dropDatasetsForPaths`）
    const src = await o.projects.getFileInProject(projectId, fileId, localUserId()).catch(() => undefined);
    const record = await o.projects.removeFile(projectId, fileId, localUserId());
    if (src?.path) await dropDatasetsForPaths(o, projectId, [src.path]);
    return { ok: true, files: record.fileCount ?? record.files?.length ?? 0 };
  });
}

/* ------------------------- 数据集（AI 报表数据层） ------------------------- */

export function moveProjectFile(projectId: string, fileId: string, groupId?: string): Promise<{ ok: boolean }> {
  return localCall(async () => {
    await (await orch()).projects.moveFile(projectId, fileId, groupId || undefined, localUserId());
    return { ok: true };
  });
}
export function createProjectGroup(projectId: string, name: string, parentId?: string): Promise<ProjectRecord> {
  return localCall(() => orch().then((o) => o.projects.createGroup(projectId, name, parentId, localUserId())));
}

export function renameProjectGroup(projectId: string, groupId: string, name: string): Promise<ProjectRecord> {
  return localCall(() => orch().then((o) => o.projects.renameGroup(projectId, groupId, name, localUserId())));
}

/** 给文件改名（树右键「改名」）。磁盘、项目记录、以及 run 上那几处引用一起改——
 *  报表产物还要连三件套与定义里的 `report.name`（见 `ProjectsService.renameFile`）。
 *  返回整份项目记录，调用方据此就地更新树，不必整树重拉。 */
export function renameProjectFile(projectId: string, fileId: string, name: string): Promise<ProjectRecord> {
  return localCall(() => orch().then((o) => o.projects.renameFile(projectId, fileId, name, localUserId())));
}

export function deleteProjectGroup(projectId: string, groupId: string): Promise<{ ok: boolean; groupsRemoved: number; filesRemoved: number }> {
  return localCall(async () => {
    const o = await orch();
    const { groupsRemoved, filesRemoved } = await o.projects.deleteGroup(projectId, groupId, localUserId());
    return { ok: true, groupsRemoved, filesRemoved };
  });
}

export function moveProjectGroup(projectId: string, groupId: string, parentId?: string): Promise<ProjectRecord> {
  return localCall(() => orch().then((o) => o.projects.moveGroup(projectId, groupId, parentId || undefined, localUserId())));
}
export interface MixedSiblingRef {
  kind: 'file' | 'group';
  id: string;
}

export function reorderSiblings(projectId: string, parentGroupId: string | undefined, order: MixedSiblingRef[]): Promise<ProjectRecord> {
  return localCall(() => orch().then((o) => o.projects.reorderSiblings(projectId, parentGroupId, order, localUserId())));
}

/** 拉取文件完整文本（base64 解码为 UTF-8；供 JSON/代码/Markdown 编辑器与预览） */
export async function fetchProjectFileContentText(projectId: string, fileId: string): Promise<string> {
  return b64ToUtf8(await getProjectFileContent(projectId, fileId));
}

/** 检测本机装了哪些 Office 应用（MS 三族 + WPS 三族），供预览面板的 COM 按钮高亮/置灰 */
export async function detectOfficeApps(): Promise<OfficeEngines> {
  try {
    const o = await orch();
    return await o.office.detectOffice();
  } catch (e) {
    return fromAppError(e);
  }
}

/** 用本机 Office/WPS 通过 COM 打开项目文件（真实预览，可见窗口）。
 *  引擎按族给：MS 侧 `excel`/`word`/`ppt`，WPS 侧一律 `wps`（哪一族由 sidecar 按后缀分派）。 */
export async function realOpenOfficeFile(file: ProjectFileItem, app: OfficeEngine): Promise<void> {
  const o = await orch();
  await o.office.realOpen(file.path, app);
}

/** 在已打开的 Excel/WPS 工作簿上实时执行脚本（win32com + VBA 注入共用）。 */
export async function realExecOnOpenFile(
  engine: OfficeEngine,
  path: string,
  code: string,
  timeoutSec = 120,
  signal?: AbortSignal,
): Promise<import('./lib/office-client').RealExecResult> {
  const o = await orch();
  return o.office.realExec({ engine, path, code, timeoutSec, signal });
}

/** 读取**当前打开着的**那份文件：表格→结构+前 N 行；文档→段落+表格样本；演示→逐页文字。 */
export async function readOpenFileSnapshot(
  engine: OfficeEngine,
  path: string,
  maxRows = 10,
): Promise<OpenFileSnapshot> {
  const o = await orch();
  return o.office.snapshot(engine, path, maxRows);
}

/** 打开「伴生 AI」小窗（记录 engine+path+项目上下文；窗口已存在则置前，不重复创建） */
export async function openCompanionWindow(
  engine: OfficeEngine,
  path: string,
  projectId: string,
  group: string,
): Promise<void> {
  await invoke('open_companion_window', { engine, path, projectId, group });
}

/** 伴生窗口挂载时读取当前操作的工作簿上下文 */
export async function getCompanionContext(): Promise<{
  engine: string;
  path: string;
  projectId: string;
  group: string;
} | null> {
  return invoke('get_companion_context');
}

/** 伴生窗绑定文件变更（生成 .xlsm 后指向新文件）——更新持久上下文 + 窗口标题 */
export async function setCompanionContext(
  engine: OfficeEngine,
  path: string,
  projectId: string,
  group: string,
): Promise<void> {
  await invoke('set_companion_context', { engine, path, projectId, group });
}

/** 通知主窗口刷新项目文件树（伴生窗新增 .xlsm 后调用） */
export async function notifyProjectFilesChanged(projectId: string): Promise<void> {
  await invoke('notify_project_files_changed', { projectId });
}

/** 隐藏伴生窗（保留 webview 内存态） */
export async function hideCompanionWindow(): Promise<void> {
  await invoke('hide_companion_window');
}

/** 手动转换：源文件 → 平级目标格式（xlsm：空宏工程；csv/tsv/xlsx：纯数据转换）。写盘+注册，不自动打开。
 *  撞名加序号；写入撞锁（残留未注册文件被打开）→ 顺延序号避开。 */
/** 带 X 的同族目标：`.doc→docx`、`.xls→xlsx`、`.ppt→pptx`；不是这三族给 null。
 *  **一处定义三处用**：预览（看不了二进制格式）、目录树「转为 …」、分享（分享前自动转）。 */
export function legacyTargetOf(name: string): 'docx' | 'xlsx' | 'pptx' | null {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'doc') return 'docx';
  if (ext === 'xls') return 'xlsx';
  if (ext === 'ppt') return 'pptx';
  return null;
}

/** base64 → ArrayBuffer（预览那条路要把转换件直接喂给渲染器，不经文件） */
export function b64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

/** **i 族画布 → .docx 字节**（绝对定位那一族）。
 *  计划 JSON 由 `lib/i-canvas-docx.ts` 的 `planOf(model)` 生成 —— 纸型跟着画布上那张纸走。 */
export async function canvasToDocxBytes(name: string, plan: unknown): Promise<{ name: string; dataB64: string }> {
  const o = await orch();
  return o.office.canvasToDocx({ name, plan });
}

/** **画布 → .xlsx 字节**。计划由 `lib/i-canvas-xlsx.ts` 的 `sheetsOf(model)` 生成
 *  （一张表一个工作表 + 一个「其它内容」表）。 */
export async function canvasToXlsxBytes(name: string, plan: unknown): Promise<{ name: string; dataB64: string }> {
  const o = await orch();
  return o.office.canvasToXlsx({ name, plan });
}


/** **PDF 的页 → PNG 文件**（走侧车：渲染器只在它那边，client 侧没有能栅格化 PDF 的东西）。
 *  返回产物路径列表（侧车自己落在 `outDir` 里，名字自带页序）。`root` 不传 = 不做路径闸 ——
 *  这里的入参是我们自己刚生成的临时文件与临时目录，不是用户给的路径。 */
export async function pdfToPngPaths(pdfPath: string, outDir: string, dpi: number, pages?: number[]): Promise<string[]> {
  const o = await orch();
  // ⚠️ 侧车那张表里是 **kebab-case**（`OPS` 的键就是工具箱里的操作名），写成下划线会得到
  //    「不认识的文件操作」——服务端 400、界面上只看到一句「处理失败」
  return o.office.fileops<string[]>('pdf-to-images', {
    path: pdfPath,
    out_dir: outDir,
    fmt: 'png',
    dpi,
    ...(pages ? { pages } : {}),
  });
}

/** 把一份 legacy（.doc/.xls/.ppt）转成带 X 的**字节**——三处共用这一个转换。
 *  引擎是随包 LibreOffice（侧车调），没装随包运行时会抛一句人话。 */
export async function convertLegacyBytes(
  file: ProjectFileItem,
  dst?: 'docx' | 'xlsx' | 'pptx',
): Promise<{ name: string; dataB64: string }> {
  const target = dst ?? legacyTargetOf(file.name);
  if (!target) throw new Error('这个格式没有对应的带 X 版本');
  const o = await orch();
  const srcB64 = await readFileB64(file.path);
  return o.office.convertLegacyTo({ name: file.name, dataB64: srcB64, dst: target });
}

/** 转换件**落成真实文件**并返回路径（分享是按**路径**上传字节的，所以要真文件）。
 *  落在 `<dataDir>/office-cache/<fileId>/<带X的名字>`：名字保持不变（上传后接收方看到的就叫这个），
 *  按 fileId 分目录避免不同文件同名相撞。重复调用直接覆盖，等于顺手做了缓存。 */
export async function legacyConvertedFile(file: ProjectFileItem): Promise<{ path: string; name: string }> {
  const o = await orch();
  const { name, dataB64 } = await convertLegacyBytes(file);
  const dir = `${o.dataDir}\\office-cache\\${file.id}`;
  await mkdir(dir);
  const path = `${dir}\\${name}`;
  await writeFileB64(path, dataB64);
  return { path, name };
}

export async function convertToSibling(
  file: ProjectFileItem,
  projectId: string,
  /** 表格那一家是 csv/tsv/xlsx/xlsm；带 X 那家是 docx/xlsx/pptx；**回退到旧格式**是 doc/xls/ppt */
  dstExt: 'csv' | 'tsv' | 'xlsx' | 'xlsm' | 'docx' | 'pptx' | 'doc' | 'xls' | 'ppt',
): Promise<{ path: string; name: string }> {
  const o = await orch();
  const project = await o.projects.getOwned(projectId, localUserId());
  const srcB64 = await readFileB64(file.path);
  const srcName = file.name;
  let convertedName: string;
  let convertedData: string;
  // legacy（.doc/.xls/.ppt）走随包 LibreOffice：**按源后缀判**，不能按目标——
  // `.xls → xlsx` 与 `.xlsx → xlsx` 的目标同名，但前者那张表只认 OOXML
  if (legacyTargetOf(srcName)) {
    const r = await o.office.convertLegacyTo({ name: srcName, dataB64: srcB64, dst: legacyTargetOf(srcName)! });
    convertedName = r.name;
    convertedData = r.dataB64;
  } else if (dstExt === 'doc' || dstExt === 'xls' || dstExt === 'ppt') {
    // **回退到旧格式**：这条走本机 Office/WPS 的 COM（随包引擎转不出旧格式）
    const r = await o.office.convertToLegacy({ name: srcName, dataB64: srcB64, dst: dstExt });
    convertedName = r.name;
    convertedData = r.dataB64;
  } else if (dstExt === 'xlsm') {
    const r = await o.office.convertToXlsm({ name: srcName, dataB64: srcB64 });
    convertedName = r.xlsmName;
    convertedData = r.dataB64;
  } else {
    const r = await o.office.convertTo({ name: srcName, dataB64: srcB64, dst: dstExt });
    convertedName = r.name;
    convertedData = r.dataB64;
  }
  // 目标文件名 = 原始文件名（扩展名 .dstExt），同组已有同名 → 加序号
  const base = (convertedName || srcName).replace(/\.[^.]+$/, '');
  const groupKey = file.group || undefined;
  const existingNames = new Set(
    (project.files ?? []).filter((f) => (f.group ?? undefined) === groupKey).map((f) => f.name),
  );
  let destName = `${base}.${dstExt}`;
  let n = 2;
  while (existingNames.has(destName)) {
    destName = `${base}-${n}.${dstExt}`;
    n++;
  }
  let dest = '';
  for (;;) {
    dest = storagePathFor(o.filesDir, project, groupKey, destName);
    try {
      await writeFileB64(dest, convertedData);
      break;
    } catch (e) {
      // 目标被占用（残留/未注册文件被 Excel/WPS 打开锁定，os error 32）→ 顺延下一序号避开锁；顺延过多则抛错
      if (n > 50) throw e;
      do {
        destName = `${base}-${n}.${dstExt}`;
        n++;
      } while (existingNames.has(destName));
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  const item = await o.projects.makeFileItem(dest, destName, groupKey);
  await o.projects.addFile(project, item);
  return { path: dest, name: destName };
}

/** 工具箱：把一趟文件操作交给侧车（**按路径传**，字节不进 JSON）。
 *  `root` 给了就强制每个 in/out 都在其内——工具箱是「用户点哪个文件就动哪个」，所以由这一层
 *  把它选中的那几个文件所在目录当作根声明下去。 */
export async function runFileOp<T = unknown>(op: string, args: Record<string, unknown>, root?: string): Promise<T> {
  const o = await orch();
  return o.office.fileops<T>(op, args, root);
}


/** 「生成类」工具（**没有输入文件**：二维码 / 密码 / 造数据）的产出目录。
 *
 *  没有源文件就没有「旁边」可落，所以得给一个确定的去处：数据根下的「工具箱产出」。
 *  （工具箱**不跟项目关联**：吃文件的工具产出落在源文件旁边，生成类落这里。） */
export async function toolOutputDir(): Promise<string> {
  const o = await orch()
  const dir = join(o.dataDir, '工具箱产出')
  await mkdir(dir).catch(() => undefined)
  return dir
}


/** 粘贴表格数据 → 项目 csv 文件（默认根级；同组撞名加序号）。返回新注册的文件 item */
export async function importPastedCsv(
  projectId: string,
  groupId: string | undefined,
  fileName: string,
  csvContent: string,
): Promise<{ file: ProjectFileItem }> {
  const o = await orch();
  const project = await o.projects.getOwned(projectId, localUserId());
  const groupKey = groupId || undefined;
  // 同组撞名 → 加序号（同 convertToSibling 规则：名字-2.csv、名字-3.csv…）
  const existingNames = new Set(
    (project.files ?? []).filter((f) => (f.group ?? undefined) === groupKey).map((f) => f.name),
  );
  const dot = fileName.lastIndexOf('.');
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : '';
  let destName = fileName;
  let n = 2;
  while (existingNames.has(destName)) {
    destName = `${stem}-${n}${ext}`;
    n += 1;
  }
  const dest = storagePathFor(o.filesDir, project, groupKey, destName);
  await mkdir(dirname(dest)).catch(() => {});
  await writeText(dest, csvContent);
  const item = await o.projects.makeFileItem(dest, destName, groupKey);
  await o.projects.addFile(project, item);
  return { file: item };
}

/* ------------------------- i 族画布文档（新建 / 读取送识别） ------------------------- */

/** 在项目里新建一份 iCook 画布文档（`.ick`），写一份空白画布并注册进树。
 *
 *  内容是一份**自包含 HTML 文档**（见 `lib/ocr-html.ts` 的 `blankCanvasDocHtml`），
 *  所以它落盘之后就能被预览区直接渲染、也能被「开始转换」整份重写。
 *
 *  同组撞名按这个仓库一贯的规则加序号（`名字-2.ick`）。 */
export async function createICanvasFile(
  projectId: string,
  groupId: string | undefined,
  kind: ICanvasKind,
  baseName: string,
): Promise<{ file: ProjectFileItem }> {
  const o = await orch();
  const project = await o.projects.getOwned(projectId, localUserId());
  const groupKey = groupId || undefined;
  const existingNames = new Set(
    (project.files ?? []).filter((f) => (f.group ?? undefined) === groupKey).map((f) => f.name),
  );
  const stem = baseName.replace(/\.[^.]+$/, '');
  let destName = `${stem}.${kind}`;
  let n = 2;
  while (existingNames.has(destName)) {
    destName = `${stem}-${n}.${kind}`;
    n += 1;
  }
  const def = I_CANVAS_KINDS_DEF[kind];
  const dest = storagePathFor(o.filesDir, project, groupKey, destName);
  await mkdir(dirname(dest)).catch(() => {});
  // 🔴 **新建出来的画布必须是「可编辑的画布」**（带模型岛）。
  //    从前这里写的是 `blankCanvasDocHtml`（一份**没有模型**的只读空白）——
  //    用户新建 iCook、切到「编辑」，看到的是「这份文件没有可编辑的模型」，
  //    而「从空白纸创建一张试卷」正是这一条路。
  //    页几何：`.ick` 给**空 setup ⇒ 默认 A4**（是一张真纸，纸张下拉与导出才有意义）；
  //    （原来 iExcel / iPPT 两型各有自己的屏幅尺寸，随那两型一起删了。）
  //  🔴 **纵排 + 自由必须在这儿写进去**（用户口径 2026-10-11：「删除自动纵排开关，直接纵排」
  //    「版式中删除排布，直接自由」）：`blankModel({})` 两个键都不写，而它带出来的 `version`
  //    已经是当前那一版 ⇒ `migrateCanvasModel` **不会**再管它（那一趟只认 `version < 当前`）。
  //    漏了这一句的症状：新建一份空卷子，「纵排」和「自由」两个设置**都没有**，
  //    而面板上那两颗开关已经撤掉了 —— 用户没有任何办法把它们打开。
  const blank = blankModel(
    kind === 'ick'
      ? { ...I_CANVAS_FLOW_DEFAULTS }
      : { custom: { w: def.page.width, h: def.page.height } },
  );
  await writeText(dest, modelDocHtml(destName, blank));
  const item = await o.projects.makeFileItem(dest, destName, groupKey);
  await o.projects.addFile(project, item);
  return { file: item };
}

/** 伴生窗 AI 生成的新文件 → 注册进项目树（与主窗产出一致：写同目录 + 注册；撞名/配额失败忽略单个）。
 *  分组优先从【目录里已注册文件的 group】推导（比调用方传入的 group 更可靠，防会话上下文过期/项目重组）。
 *  撞名与主窗 land() 同规则：重命名为「名字 (n).扩展名」，并把磁盘文件同步改名（树/磁盘一致）。 */
export async function registerGeneratedProjectFiles(
  projectId: string,
  group: string | undefined,
  dir: string,
  newNames: string[],
): Promise<void> {
  if (!newNames.length) return
  const o = await orch()
  const project = await o.projects.getOwned(projectId, localUserId())
  // 规范化路径（大小写+斜杠统一）后再比目录，避免 ctx.path 正斜杠 vs 存储反斜杠不匹配
  const norm = (p: string) => p.toLowerCase().replace(/\//g, '\\')
  const dirNorm = norm(dir)
  const dirGroup = (project.files ?? []).find((f) => f.path && norm(dirname(f.path)) === dirNorm)?.group
  const gid = dirGroup !== undefined ? dirGroup : group
  const usedNames = new Set((project.files ?? []).filter((f) => (f.group ?? undefined) === gid).map((f) => f.name))
  for (const name of newNames) {
    const rawPath = join(dir, name)
    let finalPath = rawPath
    let finalName = name
    try {
      if (usedNames.has(finalName)) {
        // 同主窗 land()：名字 (n).扩展名
        const dot = finalName.lastIndexOf('.')
        const stem = dot > 0 ? finalName.slice(0, dot) : finalName
        const ext = dot > 0 ? finalName.slice(dot) : ''
        let n = 1
        do {
          finalName = `${stem} (${n})${ext}`
          n += 1
        } while (usedNames.has(finalName))
        // 磁盘文件同步改名，保证树路径 = 实际文件
        finalPath = join(dir, finalName)
        await moveFile(rawPath, finalPath)
      }
      const item = await o.projects.makeFileItem(finalPath, finalName, gid)
      let added = false
      try {
        await o.projects.addFile(project, item)
        added = true
      } catch (e) {
        // 配额撞顶：与主窗 land() 同语义——超限文件不落入项目，删除刚生成的物理文件后上抛；
        // 其它登记失败（如文件被占用）维持 best-effort：忽略单个、不阻塞其余新增文件
        if (e instanceof StorageQuotaExceededError) {
          await deleteFile(finalPath).catch(() => {})
          throw e
        }
      }
      if (added) usedNames.add(finalName)
    } catch (e) {
      // 撞名/占用等失败忽略单个，不阻塞其余；配额撞顶必须上抛（伴随窗据此显式报配额满）
      if (e instanceof StorageQuotaExceededError) throw e
    }
  }
}

/* ------------------------- 本地资源 URL（sp-* scheme，由 scheme-fetch 拦截） ------------------------- */

/** 项目文件原始内容 URL（受保护，需带 Authorization）。桌面端返回 sp-file scheme，native fetch 由 main 安装的 scheme-fetch 拦截 */
export function projectFileContentUrl(projectId: string, fileId: string): string {
  return `sp-file://${projectId}/${fileId}`;
}

/** Office 文件 → HTML 预览 URL（桌面端本地渲染；FilePreviewPanel 会追加 ?v= 时间戳） */


/** 项目文件下载 URL（桌面端 sp-file scheme + download=1） */
export function projectFileDownloadUrl(projectId: string, fileId: string, _opts: { admin?: boolean } = {}): string {
  return `sp-file://${projectId}/${fileId}?download=1`;
}

/** 批量打包下载 URL（桌面端走本地 zip，见 projectFilesBatchDownload） */
export type BatchDownloadOpts = { ids?: string[]; groupId?: string; runId?: string; all?: boolean };
/** 批量打包下载（POST body 传参；桌面端本地 zip → Blob，浏览器触发下载） */
export async function projectFilesBatchDownload(projectId: string, opts: BatchDownloadOpts = {}): Promise<Blob> {
  try {
    const o = await orch();
    const { zip } = await o.projects.batchDownload(projectId, opts, localUserId());
    return new Blob([zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
  } catch (e) {
    return fromAppError(e);
  }
}
/* ------------------------- runs / sessions（本地端） ------------------------- */

// ⚠️ 这里原来有 `runScript`（旧 agent 那套"起 run + 轮询"的入口）。第 5 期删掉了：
// 主面板三颗旧入口（确认/重试/再次执行）随第 5 期一并退役后，它**已经 0 引用**。
// 现在起会话只有一条路：`AgentRunner.sendAgentTurn`（本地 Agent）。

export function getRun(runId: string): Promise<RunRecord> {
  return localCall(() => orch().then((o) => o.runs.getRun(runId)));
}

export function cancelRun(_projectId: string, runId: string): Promise<RunRecord> {
  return localCall(() => orch().then((o) => o.runs.cancelRun(runId, localUserId())));
}

export function listSessions(projectId: string): Promise<AiSessionSummary[]> {
  return localCall(() => orch().then((o) => o.runs.listSessions(projectId, localUserId())));
}

export function createSession(projectId: string, name?: string): Promise<AiSession> {
  return localCall(() => orch().then((o) => o.runs.createSession(projectId, name, localUserId())));
}

export function getSession(projectId: string, sessionId: string): Promise<AiSession> {
  return localCall(() => orch().then((o) => o.runs.getSession(projectId, sessionId, localUserId())));
}

export function renameSession(projectId: string, sessionId: string, name: string): Promise<AiSession> {
  return localCall(() => orch().then((o) => o.runs.renameSession(projectId, sessionId, name, localUserId())));
}

export function deleteSession(projectId: string, sessionId: string): Promise<{ ok: boolean }> {
  return localCall(() => orch().then((o) => o.runs.deleteSession(projectId, sessionId, localUserId())));
}

export function saveSession(projectId: string, sessionId: string, messages: ChatMessage[]): Promise<AiSession> {
  return localCall(() => orch().then((o) => o.runs.saveSession(projectId, sessionId, messages, localUserId())));
}

export function getAiSelectedFileIds(projectId: string, sessionId: string): Promise<AiSelectedFiles> {
  return localCall(() => orch().then((o) => o.runs.getAiSelectedFileIds(projectId, sessionId, localUserId())));
}

export function saveAiSelectedFileIds(
  projectId: string,
  sessionId: string,
  files: AiSelectedFiles,
  modes?: Record<string, 'sample' | 'full'>,
): Promise<{ ok: boolean }> {
  return localCall(() => orch().then((o) => o.runs.saveAiSelectedFileIds(projectId, sessionId, files, localUserId(), modes)));
}

/* ------------------------- 存储用量 / 备份状态 ------------------------- */

/** 存储用量（本地文件实际用量 + 本地宽松配额） */
export function getStorageUsage(): Promise<{ files: number; bytes: number; quota: StorageQuota }> {
  return localCall(async () => {
    const o = await orch();
    const usage = await o.projects.getUserUsage(localUserId());
    const quota = await o.projects.effectiveQuotaOf(localUserId());
    return { files: usage.files, bytes: usage.bytes, quota };
  });
}

/* ------------------------- 工具 ------------------------- */

/** File → base64（浏览器 FileReader.readAsDataURL，剥 data URL 前缀） */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'));
    reader.onload = () => {
      const r = reader.result;
      if (typeof r === 'string') {
        const comma = r.indexOf(',');
        resolve(comma >= 0 ? r.slice(comma + 1) : r);
      } else {
        reject(new Error('读取文件失败'));
      }
    };
    reader.readAsDataURL(file);
  });
}

/** base64 → UTF-8 文本 */
function b64ToUtf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

/* ------------------------- 类型再导出（与 @gongweidazi/local-api 一致） ------------------------- */

export {
  labelOf,
  DEFAULT_LANG,
  LANG_LABELS,
  I_CANVAS_KINDS_DEF,
} from '@gongweidazi/shared';

export type {
  AiSession,
  AiSessionSummary,
  ChatMessage,
  MediaOutputFormat,
  ProjectFileItem,
  ProjectFileKind,
  ProjectGroup,
  ProjectRecord,
  RunRecord,
  RunStatus,
  RunMode,
  StorageQuota,
  AiSelectedFiles,
  AgentTraceEntry,
  InputFileMode,
} from '@gongweidazi/shared';


/* ── 数据集 / 报表那一层包装：随三族在 2026-10-01 删掉，2026-10-09 恢复编辑器时搬回
 *   （源：8e1028a^ 的 client-api.ts）。它们只是把项目 / 文件 id 换成 sidecar 认的参数，
 *    真正的活在 OfficeClient 与 sidecar 里。 ── */

/** 能当数据集源的扩展名——与 sidecar datasets.py 的 SOURCE_EXTS 对齐。 */
const DATASET_SOURCE_EXTS = ['.xlsx', '.xlsm', '.csv', '.tsv'];

/** 源文件没了，挂在它上面的数据集（DuckDB + profile.json）就是孤儿：留着只会占盘且再没人引用。
 *  逐个删，失败静默——数据集删不掉不该让「删文件」这个动作报错。
 *  先按扩展名筛掉不可能有数据集的：sidecar 是懒启动的（317MB 冷启动），
 *  删个 .txt/.png 不值得为一次必然落空的清理把它拉起来。 */

/** 源文件没了，挂在它上面的数据集（DuckDB + profile.json）就是孤儿：留着只会占盘且再没人引用。
 *  逐个删，失败静默——数据集删不掉不该让「删文件」这个动作报错。
 *  先按扩展名筛掉不可能有数据集的：sidecar 是懒启动的（317MB 冷启动），
 *  删个 .txt/.png 不值得为一次必然落空的清理把它拉起来。 */
async function dropDatasetsForPaths(
  o: Awaited<ReturnType<typeof orch>>,
  projectId: string,
  paths: string[],
): Promise<void> {
  const candidates = paths.filter((p) => DATASET_SOURCE_EXTS.includes(extname(p).toLowerCase()));
  for (const p of candidates) {
    await o.office.datasetDrop({ projectId, sourcePath: p }).catch(() => undefined);
  }
}

/** 项目文件 → DuckDB 数据集。同一文件重复导入是原地刷新（datasetId 由源文件路径稳定推出）。 */

/** 项目文件 → DuckDB 数据集。同一文件重复导入是原地刷新（datasetId 由源文件路径稳定推出）。 */
export function importDataset(
  projectId: string,
  fileId: string,
): Promise<DatasetImportResult> {
  return localCall(async () => {
    const o = await orch();
    const f = await o.projects.getFileInProject(projectId, fileId, localUserId());
    return o.office.datasetImport({ projectId, sourcePath: f.path });
  });
}

/** 数据集 → 画像（profile.json）。sheet 省略则出全部 sheet。 */

/** 数据集 → 画像（profile.json）。sheet 省略则出全部 sheet。 */
export function profileDataset(
  projectId: string,
  datasetId: string,
  sheet?: string,
): Promise<DatasetProfileResult> {
  return localCall(async () => {
    const o = await orch();
    return o.office.datasetProfile({ projectId, datasetId, ...(sheet ? { sheet } : {}) });
  });
}

/** 删掉一个数据集（幂等）。 */

/** 删掉一个数据集（幂等）。 */
export function dropDataset(
  projectId: string,
  datasetId: string,
): Promise<{ ok: boolean; removed?: boolean }> {
  return localCall(async () => {
    const o = await orch();
    return o.office.datasetDrop({ projectId, datasetId });
  });
}

/** 处置重导留下的上一代数据。刷新成功 → discard；刷新取消 → restore。 */

/** 处置重导留下的上一代数据。刷新成功 → discard；刷新取消 → restore。 */
export function datasetPrev(
  projectId: string,
  datasetId: string,
  action: 'restore' | 'discard',
): Promise<{ ok: boolean; message?: string; restored?: boolean; discarded?: boolean }> {
  return localCall(() => orch().then((o) => o.office.datasetPrev({ projectId, datasetId, action })));
}

/* ------------------------- 语义层 / 查询层（AI 报表） ------------------------- */

/** 画像 → 语义层（维度/度量）。确定性推导，不经过 LLM，也不花一轮对话。 */

/** 画像 → 语义层（维度/度量）。确定性推导，不经过 LLM，也不花一轮对话。 */
export function modelDataset(projectId: string, datasetId: string): Promise<DatasetModelResult> {
  return localCall(() => orch().then((o) => o.office.datasetModel({ projectId, datasetId })));
}

/** 数据集清单（前端/工具层的「这份表里有什么」）。sheet 省略则出所有 sheet 的紧凑概览。
 *  以**源文件路径**为入口：调用方（agent 工具）只拿得到文件，拿不到内部 datasetId，
 *  而且 sidecar 会按文件 mtime 决定要不要重导——文件没变就不重复导入。 */

/** 数据集清单（前端/工具层的「这份表里有什么」）。sheet 省略则出所有 sheet 的紧凑概览。
 *  以**源文件路径**为入口：调用方（agent 工具）只拿得到文件，拿不到内部 datasetId，
 *  而且 sidecar 会按文件 mtime 决定要不要重导——文件没变就不重复导入。 */
export function inspectDataset(
  projectId: string,
  sourcePath: string,
  sheet?: string,
): Promise<DatasetInspectResult> {
  return localCall(() =>
    orch().then((o) =>
      o.office.datasetInspect({ projectId, sourcePath, ...(sheet ? { sheet } : {}) }),
    ),
  );
}

/** 执行 Query DSL。LLM 只输出结构化查询，SQL 由 sidecar 的确定性代码编译。 */

/** 执行 Query DSL。LLM 只输出结构化查询，SQL 由 sidecar 的确定性代码编译。 */
export function queryDataset(
  projectId: string,
  sourcePath: string,
  query: DatasetQuerySpec,
): Promise<DatasetQueryResult> {
  return localCall(() => orch().then((o) => o.office.datasetQuery({ projectId, sourcePath, query })));
}

/** 报表预览取数：报表里已经盖了 datasetId，不必再回到「文件 → 数据集」那一步。
 *  `join` = 这份源声明的**那条链**（A1 起一条、§21 起一条链，**条数不限**）：sidecar 先按顺序现造一遍临时
 *  视图再查，于是屏幕上的数与导出件里的数走的是同一条定义。不传 = 逐字节还是加关联之前那条路。
 *  **空的一律不传**（不是传空数组）：sidecar 那边「带了 join」是一件事（它要求同时写 `sheet`），
 *  见 `report-sources.joinOfSource`。 */

/** 报表预览取数：报表里已经盖了 datasetId，不必再回到「文件 → 数据集」那一步。
 *  `join` = 这份源声明的**那条链**（A1 起一条、§21 起一条链，**条数不限**）：sidecar 先按顺序现造一遍临时
 *  视图再查，于是屏幕上的数与导出件里的数走的是同一条定义。不传 = 逐字节还是加关联之前那条路。
 *  **空的一律不传**（不是传空数组）：sidecar 那边「带了 join」是一件事（它要求同时写 `sheet`），
 *  见 `report-sources.joinOfSource`。 */
export function queryDatasetById(
  projectId: string,
  datasetId: string,
  query: DatasetQuerySpec,
  join?: ReportSourceJoin[],
): Promise<DatasetQueryResult> {
  return localCall(() =>
    orch().then((o) => o.office.datasetQuery({ projectId, datasetId, query, ...(join ? { join } : {}) })),
  );
}

/** 同 `inspectDataset`，但以**内部 datasetId** 为入口（设计器手里拿到的就是它，源文件在同一条链上
 *  会触发 mtime 重导闸；这里只要读现成的语义层）。sheet 省略则出所有 sheet 的紧凑概览。
 *
 *  `join` = 这份源的那条**链**：回的是整条链之后的清单（右表的列以 `<右表名>·<列名>` 出现），
 *  并多一个 `leftRowCount`（**主表关联之前**的行数，链上也是它）。**带 `join` 时 sheet 必给**
 *  （关联得先说清主表是哪一张）。 */

/** 同 `inspectDataset`，但以**内部 datasetId** 为入口（设计器手里拿到的就是它，源文件在同一条链上
 *  会触发 mtime 重导闸；这里只要读现成的语义层）。sheet 省略则出所有 sheet 的紧凑概览。
 *
 *  `join` = 这份源的那条**链**：回的是整条链之后的清单（右表的列以 `<右表名>·<列名>` 出现），
 *  并多一个 `leftRowCount`（**主表关联之前**的行数，链上也是它）。**带 `join` 时 sheet 必给**
 *  （关联得先说清主表是哪一张）。 */
export function inspectDatasetById(
  projectId: string,
  datasetId: string,
  sheet?: string,
  join?: ReportSourceJoin[],
  opts?: { sampleRows?: number },
): Promise<DatasetInspectResult> {
  return localCall(() =>
    orch().then((o) =>
      o.office.datasetInspect({
        projectId,
        datasetId,
        ...(sheet ? { sheet } : {}),
        ...(join ? { join } : {}),
        ...(opts?.sampleRows ? { sampleRows: opts.sampleRows } : {}),
      }),
    ),
  );
}

/** 文档导出 DOCX：把客户端算好的**文档计划**（纯 JSON，纸面与页边距是 mm、字号与线宽是 pt、
 *  颜色已取好）交给侧车，拿回 docx 字节的 base64。
 *
 *  与演示族那一侧（原报表 PPTX）同一个切法：几何/颜色/字号几张表本来就全在客户端（见
 *  `lib/doc-docx.ts` 的模块头），侧车只做序列化——它不认识 `DocDoc`。**`buildDocDocx`
 *  自己一个字没动**：退役的只是报表那一版 PPTX 中转（`docs/DECK-PPTX-PLAN.md` §3 A 块）。 */

/** 设计器保存：整份文档 → reportSave → 重出产物。校验不过时**返回**逐条错误（`errors[].path` 是
 *  JSON 指针，设计器据此回填到具体字段），不抛——那份结构装不进 AppError.params。 */
export function saveReportDraft(
  projectId: string,
  input: { runId: string; report: ReportDoc },
): Promise<{ run: RunRecord; errors?: ReportSaveIssue[]; message?: string }> {
  return localCall(() => orch().then((o) => o.runs.saveReportDraft(projectId, input, localUserId())));
}

/** 文件夹上「新建文档」：与 `createBlankReportDraft` 逐条同构，**少两样**——
 *  报表那份要点名第一页叫什么、要在空页上写一句「从左边选一份数据源开始」（它这一期就有源可选），
 *  而文档不取数、也没有页：一条块流里没有「第一页叫什么」这件事（§3.1），空纸就是空纸，
 *  没有那句话可写。见 `RunService.createBlankDocDraft`。 */

/** 把报表打印页 HTML 打成 PDF（Rust 侧走 WebView2 原生 PrintToPdf）。
 *  `contentWidthPx` = report-chart.ts 的 IMAGE_W（打印页的视图宽 = 1180 栅格 + 两侧各 20px 灰边），
 *  缩放比由 Rust 按纸张宽度算。
 *  参数 camelCase → Rust snake_case 由 Tauri 自动映射。 */
export async function printReportPdf(
  html: string,
  pdfPath: string,
  contentWidthPx: number,
): Promise<void> {
  await invoke('print_report_pdf', { html, pdfPath, contentWidthPx });
}

/** 伴生窗口挂载时读取当前操作的工作簿上下文 */

/** 项目下全部 run（树上的「AI 产出」分组与 ReportsPage 按它取）。 */
export function listRuns(projectId: string): Promise<RunRecord[]> {
  return localCall(() => orch().then((o) => o.runs.listRuns(projectId, localUserId())));
}

/** 「新建报表」：建一份**没有数据源**的空报表，数据源进设计器再选。
 *  `groupId` 给了就落那个文件夹、**不给就是根目录**（用户口径 2026-10-12：「根目录新建报表
 *  不显示文件」—— 从前这一位是必填，＋ 菜单只能自己挑一个文件夹，于是「在根上新建」的报表
 *  全落进了别的文件夹）。见 RunService.createBlankReportDraft。 */
export function createBlankReportDraft(
  projectId: string,
  input: { groupId?: string; pageTitle: string; placeholder: string },
): Promise<RunRecord> {
  return localCall(() => orch().then((o) => o.runs.createBlankReportDraft(projectId, input, localUserId())));
}
