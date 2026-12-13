/** Windows 风格路径工具（浏览器里没有 node:path；项目文件用绝对路径）。 */

export function join(...parts: (string | undefined)[]): string {
  return parts
    .filter((p) => p != null && p !== '')
    .join('\\')
    .replace(/\\{2,}/g, '\\');
}

export function basename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

export function extname(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i) : '';
}

/** 末段去掉扩展名（`a.tar.gz` → `a.tar`，`C:\a\b.txt` → `b`）。与 Node 的 `path.parse().name` 同义。
 *
 *  **与 `extname` 同一条判据**：首点前缀的文件名（`.gitignore`）不算扩展名，原样返回——
 *  剥成空串比留着那个点更糟。 */
export function stem(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(0, i) : b;
}

export function dirname(p: string): string {
  const idx = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return idx <= 0 ? p : p.slice(0, idx);
}
