/** 版本历史的预览兜底（设计稿 §13.8）。
 *
 *  版本预览里，office 版本直接吃原始字节（`previewVersionBytes` → `@silurus/ooxml`）；
 *  报表产物里的 **.json（报表本体）和快照（报表专用后缀，存量是 .html）** 没有 office
 *  查看器，所以在这里退化成源码/文档预览：HTML 快照本身就是一份完整文档，原样交给 iframe；
 *  其余可当文本读的（报表 json、代码、日志）转义后放进 <pre>。真正的二进制（图片、压缩包）
 *  返回 null，由调用方如实报不支持——这里不假装什么都能预览。
 */
import { HTML_DOC_EXTS } from '@gongweidazi/shared';
import { isTextExt } from './lang';
import { tr } from './error';

/** 源码预览的字符上限：版本快照多是几十 KB 的报表 json，这条只防病态大文件把 iframe 撑死 */
export const VERSION_TEXT_MAX = 512 * 1024;

/** 原样交给 iframe 的扩展名 = 「是一份完整 HTML 文档」那一档（普通网页 + 三个家族的产物快照，
 *  含报表存量的 `.html`）。名单由后缀表派生（`artifact-kinds` 的 `HTML_DOC_EXTS`）。
 *  **一个后缀都不能漏**：只认当前那个，存量报表的版本历史点开就是一句
 *  「unsupported preview format」——版本列表里最该看的那份文件反而打不开。 */
const HTML_EXTS = new Set(HTML_DOC_EXTS);

function extOf(name: string): string {
  return name.split('.').pop()?.toLowerCase() ?? '';
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function textShell(body: string): string {
  return (
    '<!doctype html><html><head><meta charset="utf-8"><style>' +
    'html,body{margin:0;background:#fff;color:#1f1f1f}' +
    'body{padding:12px;font:12px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}' +
    'pre{margin:0;white-space:pre-wrap;word-break:break-word}' +
    '.note{margin:0 0 8px;color:#8c8c8c;font-style:normal}' +
    `</style></head><body>${body}</body></html>`
  );
}

/**
 * 版本内容 → 预览 HTML；**不是可预览的文本格式时返回 null**（调用方据此报「不支持预览」）。
 * 入参是已读出的文件内容 base64。
 */
export function fallbackVersionHtml(name: string, b64: string): string | null {
  const ext = extOf(name);
  const isHtml = HTML_EXTS.has(ext);
  if (!isHtml && !isTextExt(name)) return null;
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  // 截断可能切断多字节字符，TextDecoder 默认以 U+FFFD 收尾，不会抛
  const text = new TextDecoder('utf-8').decode(bytes);
  // HTML 快照是自包含文档（内联了 echarts 与样式，本身就有一两 MB），原样交给 iframe，
  // 不套壳也不截断——套一层就会把它自己的 <html>/<style> 弄成正文
  if (isHtml) return text;
  const cut = text.length > VERSION_TEXT_MAX;
  const note = cut ? `<p class="note">${escapeHtml(tr('preview.version.truncated', { n: VERSION_TEXT_MAX, defaultValue: `内容过长，仅显示前 ${VERSION_TEXT_MAX} 个字符` }))}</p>` : '';
  return textShell(`${note}<pre>${escapeHtml(cut ? text.slice(0, VERSION_TEXT_MAX) : text)}</pre>`);
}
