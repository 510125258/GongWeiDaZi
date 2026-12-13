import { join } from './path';
import type { ProjectRecord } from '@gongweidazi/shared';

/** Windows 文件/目录名非法字符 → 下划线（中文/空格文件名不影响） */
function sanitizeName(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, '_');
}

/** 分组嵌套目录路径（递归，复用 batchDownload 的 pathOf 逻辑）：组 → 父组 → 根；根级组返回空 */
export function groupDirPath(project: ProjectRecord, groupId: string | undefined | null): string {
  if (!groupId) return '';
  const g = project.groups?.find((x) => x.id === groupId);
  if (!g) return '';
  const parent = g.parentId ? groupDirPath(project, g.parentId) : '';
  return parent ? `${parent}/${sanitizeName(g.name)}` : sanitizeName(g.name);
}

/**
 * 项目文件树镜像存储路径：filesDir/<projectId>/<groupPath>/<原始文件名>。
 * 目录结构镜像项目树（分组=目录、文件名=原名），Excel/WPS 打开即原名，无需 UUID 副本。
 */
export function storagePathFor(
  filesDir: string,
  project: ProjectRecord,
  groupId: string | undefined | null,
  name: string,
): string {
  const gp = groupDirPath(project, groupId);
  const parts = gp ? [project.id, ...gp.split('/')] : [project.id];
  return join(filesDir, ...parts, sanitizeName(name));
}
