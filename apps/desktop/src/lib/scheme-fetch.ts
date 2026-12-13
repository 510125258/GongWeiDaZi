import { HTML_DOC_EXTS } from '@gongweidazi/shared';
import { getOrchestration } from '../orchestration';
import { readFileB64 } from './ipc-fs';
import { extname, basename } from './path';

/**
 * 桌面端本地资源 fetch 桥（main.tsx 启动时安装）。
 *
 * web 组件（FilePreviewPanel/fileDownload 等）用原生 `fetch` 拉文件原始字节，
 * 桌面端没有受保护 HTTP 端点，client-api 的 projectFileContentUrl/... 返回
 * `sp-file://<projectId>/<fileId>`、`sp-run://<runId>/...` 这类 scheme URL。
 * 这里把 `window.fetch` 包装一层：识别 sp-* scheme 时从本地读取文件字节并返回
 * `Response`，其余请求原样交给原生 fetch（office 预览也走这条路拿原始字节，
 * 再交前端 `@silurus/ooxml` 渲染）。
 *
 * 不改任何 UI 组件——UI 与 web 端逐字节一致，仅数据层换成本地实现。
 */

type FetchLike = typeof window.fetch;

const MIME: Record<string, string> = {
  // 画布产物的快照（`.irt`，更早那版报表存成 `.html`）与普通网页、i 族（`.ick`）
  // **都是**一份自包含 HTML 文档。这一档直接由后缀表派生（`artifact-kinds`），
  // 别在这儿手抄——漏掉任何一个后缀，blob 的类型就是 `application/octet-stream`，
  // 预览区那个 iframe 拿到它**不渲染**，当场空白（改 `.html` → `.rptw` 那次就是这么坏的：`.html` 在表里、
  // 新后缀不在；2026-10-09 把 `.rptw`/`.rpt`/`.docw`/`.pptw` 删掉时同一个面也一起跟着关了）。见 `isHtmlDocName`。
  ...Object.fromEntries(HTML_DOC_EXTS.map((e) => [e, 'text/html'])),
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  xml: 'application/xml',
  py: 'text/plain',
  js: 'text/javascript',
  ts: 'text/plain',
  zip: 'application/zip',
  // legacy 三族：客户端看不了，但（预览/分享前）会转成带 X 的版本；这两条是给**下载原件**用的
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
};

/** 按文件名给 blob 定类型。**导出是给单测用的**：报表快照那一档错成 octet-stream 之后，
 *  预览区那个 iframe 只是空白，不报错，只能靠判据钉住（见 scheme-fetch.spec.ts）。 */
export function mimeFor(name: string): string {
  const ext = extname(name).toLowerCase().replace(/^\./, '');
  return MIME[ext] ?? 'application/octet-stream';
}

function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function isSchemeUrl(url: string): boolean {
  return /^sp-(file|run):/i.test(url);
}

async function handleSchemeUrl(rawUrl: string): Promise<Response> {
  const u = new URL(rawUrl);
  const projectId = u.hostname;
  const parts = u.pathname.split('/').filter(Boolean);
  const fileId = parts[0] ?? '';
  const o = await getOrchestration();

  if (u.protocol === 'sp-file:') {
    if (fileId === '__batch_download__') throw new Error('批量下载请走 projectFilesBatchDownload');
    const f = await o.projects.getFileInProject(projectId, fileId);
    const data = await readFileB64(f.path);
    return new Response(b64ToBytes(data), {
      status: 200,
      headers: { 'Content-Type': mimeFor(f.name) },
    });
  }

  if (u.protocol === 'sp-run:') {
    const runId = u.hostname;
    const action = parts[0] ?? '';
    const name = decodeURIComponent(parts[1] ?? '');
    const run = await o.runs.getRun(runId);
    const output =
      (run.outputFiles ?? []).find((f) => f.name === name) ??
      (run.outputs ?? [])
        .map((p) => ({ name: basename(p), path: p }))
        .find((x) => x.name === name);
    if (!output) throw new Error(`产出文件不存在: ${name}`);
    const data = await readFileB64(output.path);
    const download = action === 'download' || u.searchParams.has('download');
    return new Response(b64ToBytes(data), {
      status: 200,
      headers: { 'Content-Type': download ? 'application/octet-stream' : mimeFor(output.name) },
    });
  }

  throw new Error(`未知本地资源协议: ${u.protocol}`);
}

/** 包装 window.fetch：sp-* scheme 走本地实现，其余交给原生 fetch */
export function installSchemeFetch(): void {
  const nativeFetch: FetchLike = window.fetch.bind(window);
  const wrapped: FetchLike = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let url: string;
    try {
      url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    } catch {
      url = '';
    }
    if (url && isSchemeUrl(url)) {
      return handleSchemeUrl(url).catch((e) => {
        console.error(`[scheme-fetch] ${url}`, e);
        return new Response(`读取失败: ${(e as Error).message ?? String(e)}`, { status: 500 });
      });
    }
    return nativeFetch(input, init);
  }) as FetchLike;
  window.fetch = wrapped;
}

/**
 * 拉取 sp-* 本地资源（图片/pdf/html/office 原始内容）。
 *  `init` 透传——调用方传 AbortSignal 取消过期请求（快速切文件 / StrictMode 双跑）。
 *  与 `installSchemeFetch` 是同一个桥的两半；本地资源不需要凭证。
 */
export async function fetchAuthed(url: string, init?: RequestInit): Promise<Blob> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}
