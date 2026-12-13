import type { ProjectFileItem, ProjectRecord } from '@gongweidazi/shared';
import { copyFile, deleteFile, exists, mkdir, readFileB64, stat } from './ipc-fs';
import { basename, join } from './path';
import { IpcStore } from './store';
import { tr } from './error';
import { fallbackVersionHtml } from './version-preview';
import type { VersionProvenance } from './version-provenance';

/** 每个文件保留的历史版本上限（超出自动删最旧） */
export const FILE_VERSIONS_MAX = 20;

/** 版本来源 */
export type VersionSource = 'ai-companion' | 'ai-main' | 'manual' | 'restore';

/** 单个版本元数据 */
export interface FileVersion {
  id: string;
  /** ISO 时间戳（创建时刻） */
  ts: string;
  size: number;
  source: VersionSource;
  /** 版本磁盘文件名（含扩展名，供预览按后缀分派） */
  file: string;
  /** 报表产物的出处。`source` 只说得出一句「AI 改的」，而刷新到新一期数据和
   *  「把概览换成折线图」是两件完全不同的事，回退前必须分得清。见 [[version-provenance]] */
  prov?: VersionProvenance;
  /** 同一次操作波及的产物版本共用一个批次号（报表三件套由一轮 run 一起覆盖）。
   *  没有它就只能靠 `ts` 的秒级前缀归并：三次 copyFile 之间隔几十毫秒，跨秒就把
   *  同一轮拆成两条时间线。老条目没有这个字段，仍退回按秒归并。 */
  batchId?: string;
}

/** 版本存储记录（IpcStore id = fileId） */
export interface FileVersionsRecord {
  id: string;
  versions: FileVersion[];
}

/** 版本元数据 store（entity 与 orchestration 共享同一 SQLite） */
const store = new IpcStore<FileVersionsRecord>('file-versions');
/** 项目 store：反查 fileId/path 用（entity 与 orchestration 共享） */
const projectsStore = new IpcStore<ProjectRecord>('projects');

function versionsDir(dataDir: string, fileId: string): string {
  return join(dataDir, 'file-versions', fileId);
}

/** 唯一版本文件名：<uuid 前8>-<原文件名>（保留扩展名） */
function newVersionFileName(fileName: string): string {
  return `${crypto.randomUUID().slice(0, 8)}-${basename(fileName)}`;
}

async function getOrInit(fileId: string): Promise<FileVersionsRecord> {
  const rec = await store.get(fileId);
  if (rec) return rec;
  const fresh: FileVersionsRecord = { id: fileId, versions: [] };
  await store.create(fresh);
  return fresh;
}

/** 超限删最旧（含磁盘文件 + 元数据） */
async function trimVersions(dataDir: string, fileId: string): Promise<void> {
  const rec = await store.get(fileId);
  if (!rec || rec.versions.length <= FILE_VERSIONS_MAX) return;
  const drop = rec.versions.slice(0, rec.versions.length - FILE_VERSIONS_MAX);
  for (const v of drop) {
    await deleteFile(join(versionsDir(dataDir, fileId), v.file)).catch(() => {});
  }
  rec.versions = rec.versions.slice(-FILE_VERSIONS_MAX);
  await store.update(rec);
}

async function pushVersion(
  dataDir: string,
  fileId: string,
  file: string,
  size: number,
  source: VersionSource,
  prov?: VersionProvenance,
  batchId?: string,
): Promise<void> {
  const rec = await getOrInit(fileId);
  rec.versions.push({ id: crypto.randomUUID(), ts: new Date().toISOString(), size, source, file, prov, batchId });
  await store.update(rec);
  await trimVersions(dataDir, fileId);
}

/** 按本地绝对路径反查所属文件（fileId 关联版本；分组移动改 path 仍可找回） */
async function findFileByPath(path: string): Promise<ProjectFileItem | undefined> {
  const projects = await projectsStore.list();
  for (const p of projects) {
    for (const f of p.files ?? []) {
      if (f.path === path) return f;
    }
  }
  return undefined;
}

/** 按 fileId 反查当前文件路径 */
async function pathOfFile(fileId: string): Promise<string | undefined> {
  const projects = await projectsStore.list();
  for (const p of projects) {
    for (const f of p.files ?? []) {
      if (f.id === fileId) return f.path;
    }
  }
  return undefined;
}

/**
 * 写文件前拍快照（执行/保存**前**的磁盘状态 = 「上一版」）。
 * 返回待定快照；文件未注册 / 被占用复制失败 → 返回 null（静默跳过，不阻塞写）。
 */
export async function snapshotBeforeExec(
  dataDir: string,
  path: string,
): Promise<{ fileId: string; name: string; dst: string } | null> {
  const file = await findFileByPath(path);
  if (!file) return null;
  try {
    const dir = versionsDir(dataDir, file.id);
    await mkdir(dir).catch(() => {});
    const name = newVersionFileName(file.name);
    await copyFile(path, join(dir, name));
    return { fileId: file.id, name, dst: join(dir, name) };
  } catch {
    return null;
  }
}

/**
 * 快照收尾：changed=true 保留版本（写元数据 + 超限裁剪）；false 丢弃磁盘快照。
 * 异常路径也调用（保证不留孤儿快照文件）。
 */
export async function finalizeSnapshot(
  dataDir: string,
  snap: { fileId: string; name: string; dst: string } | null,
  changed: boolean,
  source: VersionSource,
): Promise<void> {
  if (!snap) return;
  if (!changed) {
    await deleteFile(snap.dst).catch(() => {});
    return;
  }
  const [size] = await stat(snap.dst).catch(() => [0]);
  await pushVersion(dataDir, snap.fileId, snap.name, size, source);
}

/** 拍照的实体：把「按 file 对象拍」和「按 fileId + 当前路径拍」收敛成一份实现，
 *  免得回滚前留存那条路自己再抄一遍 mkdir/copy/stat/push。失败静默（调用方都是「留不下也照做」）。 */
async function snapshotAt(
  dataDir: string,
  fileId: string,
  fileName: string,
  srcPath: string,
  source: VersionSource,
  prov?: VersionProvenance,
  batchId?: string,
): Promise<void> {
  try {
    const dir = versionsDir(dataDir, fileId);
    await mkdir(dir).catch(() => {});
    const name = newVersionFileName(fileName);
    await copyFile(srcPath, join(dir, name));
    const [size] = await stat(srcPath).catch(() => [0]);
    await pushVersion(dataDir, fileId, name, size, source, prov, batchId);
  } catch {
    // 被占用/失败 → 静默跳过（覆盖仍继续，只是这版无历史）
  }
}

/** 内容必变的覆盖写（主窗 land 同名覆盖 / 编辑器保存）前直接拍并保留 */
export async function snapshotOfFile(
  dataDir: string,
  file: ProjectFileItem,
  source: VersionSource,
  prov?: VersionProvenance,
  batchId?: string,
): Promise<void> {
  await snapshotAt(dataDir, file.id, file.name, file.path, source, prov, batchId);
}

/** 版本列表（按时间升序，最新在后；UI 倒序展示） */
export async function listVersions(_dataDir: string, fileId: string): Promise<FileVersion[]> {
  const rec = await store.get(fileId);
  return rec?.versions ?? [];
}

/** 覆盖写之后把树上的大小同步过来。回滚是唯一**不经过 projects 写入口**的覆盖
 *  （其余写路径都由 land / saveFileContent 自己回写 size），不补这一下，
 *  「大小」列和按字节算的用量配额会一直停在回滚前的数字。同步失败不影响回滚本身。 */
async function syncFileSize(fileId: string, path: string): Promise<void> {
  try {
    const [size] = await stat(path);
    for (const p of await projectsStore.list()) {
      const f = (p.files ?? []).find((x) => x.id === fileId);
      if (!f) continue;
      if (f.size === size) return;
      f.size = size;
      await projectsStore.update(p);
      return;
    }
  } catch {
    // 静默：大小没同步上，文件内容也已经是回滚后的了
  }
}

/** 回滚：版本文件覆盖当前文件路径。目标被 Excel 占用 → 抛 FILE_LOCKED
 *
 *  **覆盖前先把当前内容留成一条版本**（source `restore`）。不留的话「当前内容」就此消失——
 *  版本里存的都是**被换掉**的那份，当前这份从来不在其中，回滚因此会变成一次不可逆的覆盖。
 *  留一版之后单文件回滚与报表的整批回滚都随时能滚回来。`batchId` 让整批回滚的三份留档
 *  并成一条时间线（单文件回滚不传，退回按秒归并）。 */
export async function restoreVersion(
  dataDir: string,
  fileId: string,
  versionId: string,
  batchId?: string,
): Promise<void> {
  const rec = await store.get(fileId);
  const v = rec?.versions.find((x) => x.id === versionId);
  if (!v) throw new Error(tr('preview.version.notFoundOrCleared', { defaultValue: '版本不存在或已清理' }));
  const src = join(versionsDir(dataDir, fileId), v.file);
  if (!(await exists(src))) throw new Error(tr('preview.version.fileMissing', { defaultValue: '版本文件缺失' }));
  const curPath = await pathOfFile(fileId);
  if (!curPath) throw new Error(tr('preview.version.fileDeleted', { defaultValue: '文件已被删除' }));
  await snapshotAt(dataDir, fileId, basename(curPath), curPath, 'restore', undefined, batchId);
  try {
    await copyFile(src, curPath);
  } catch {
    throw new Error('FILE_LOCKED');
  }
  await syncFileSize(fileId, curPath);
}

/**
 * 版本内容的**原始字节** + 文件名（给"按类型分派"的调用方用）。
 *
 * office 一律直接吃原始字节（交 `@silurus/ooxml` 在前端渲染），不要 HTML；
 * 只有非 office 的类型（文本/图片/网页）才继续走下面那个本地兜底 HTML。
 */
export async function previewVersionBytes(
  dataDir: string,
  fileId: string,
  versionId: string,
): Promise<{ bytes: ArrayBuffer; name: string }> {
  const rec = await store.get(fileId);
  const v = rec?.versions.find((x) => x.id === versionId);
  if (!v) throw new Error(tr('preview.version.notFoundOrCleared', { defaultValue: '版本不存在或已清理' }));
  const src = join(versionsDir(dataDir, fileId), v.file);
  if (!(await exists(src))) throw new Error(tr('preview.version.fileMissing', { defaultValue: '版本文件缺失' }));
  const b64 = await readFileB64(src);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes: bytes.buffer, name: v.file };
}

/** 版本内容 → HTML（读版本文件字节 → 文本/网页走本地兜底；其余类型报不支持） */
export async function previewVersionHtml(
  dataDir: string,
  fileId: string,
  versionId: string,
): Promise<string> {
  const rec = await store.get(fileId);
  const v = rec?.versions.find((x) => x.id === versionId);
  if (!v) throw new Error(tr('preview.version.notFoundOrCleared', { defaultValue: '版本不存在或已清理' }));
  const src = join(versionsDir(dataDir, fileId), v.file);
  if (!(await exists(src))) throw new Error(tr('preview.version.fileMissing', { defaultValue: '版本文件缺失' }));
  const b64 = await readFileB64(src);
  const plain = fallbackVersionHtml(v.file, b64);
  if (plain !== null) return plain;
  // 走到这里只剩"本地兜底也处理不了的杂类型"（office 早在调用方就按原始字节分派了），
  // 如实说不支持即可。
  throw new Error(tr('preview.version.unsupported', { defaultValue: '这一版的内容不支持预览' }));
}

/** 删除文件时清理其全部版本（磁盘 + 元数据） */
export async function deleteFileVersions(dataDir: string, fileId: string): Promise<void> {
  const rec = await store.get(fileId);
  if (!rec) return;
  for (const v of rec.versions) {
    await deleteFile(join(versionsDir(dataDir, fileId), v.file)).catch(() => {});
  }
  await store.delete(fileId).catch(() => {});
}
