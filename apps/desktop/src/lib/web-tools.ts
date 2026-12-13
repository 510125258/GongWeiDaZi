/** **主面板那三个内嵌浏览器工具**（`web_snapshot` / `web_pdf` / `open_in_app`）的执行口。
 *
 *  为什么由**客户端**执行：客户端自己就是 WebView2，渲染/截图/打印都不必起外部进程，
 *  也就不必过 dsh 的 `pwsh` 审批（模型过去是 `pwsh` 找 Chrome/Edge `--headless --screenshot`，
 *  每次都要弹「访问本地浏览器」的权限）。
 *
 *  ⚠️ 路径一律**绝对路径**：这条链跑在客户端进程里，它的 cwd 不是 AI 的会话工作区
 *  （模型那边看到的 `pwd` 是工作区）。Rust 侧也会再拦一次。
 *  ⚠️ 返回值是 dsh 的 `{ok, markdown}`：**失败也要回 markdown**，否则模型只看到一句空结果。
 */
import { invoke } from '@tauri-apps/api/core';

const strOf = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;
const numOf = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** 把工具调用落到 Tauri 命令上。`name` 不认识时如实回错（不要静默成功）。 */
export async function executeWebTool(
  name: string,
  args: unknown,
  /** 这一轮的**会话工作区**（AI 的沙箱根）：Rust 侧只允许在这里读/写。
   *  `agent-runner` 在 `executeTool` 的第三个参数里递进来。 */
  root?: string,
): Promise<{ ok: boolean; markdown: string }> {
  const a = (args ?? {}) as Record<string, unknown>;
  const html = strOf(a.html);
  const filePath = strOf(a.file_path);
  try {
    if (name === 'web_snapshot') {
      const outPath = strOf(a.out_path);
      if (!outPath) return { ok: false, markdown: '缺少 out_path（PNG 的绝对路径）。' };
      if (!html && !filePath) return { ok: false, markdown: 'html 与 file_path 至少给一个。' };
      await invoke('web_snapshot', {
        html: html ?? null,
        filePath: filePath ?? null,
        outPath,
        root: root ?? null,
        width: numOf(a.width),
        height: numOf(a.height),
        fullPage: a.full_page === undefined ? undefined : Boolean(a.full_page),
        settleMs: numOf(a.settle_ms),
      });
      return { ok: true, markdown: `截图已保存：${outPath}\n用 \`read_image\` 打开它看渲染结果。` };
    }
    if (name === 'web_pdf') {
      const outPath = strOf(a.out_path);
      if (!outPath) return { ok: false, markdown: '缺少 out_path（PDF 的绝对路径）。' };
      if (!html && !filePath) return { ok: false, markdown: 'html 与 file_path 至少给一个。' };
      // `web_pdf` 的入口两种来源都收：`html` 原文，或工作区里的 `file_path`（Rust 侧读，
      // 顺手做一次路径沙箱校验）。
      await invoke('print_html_pdf', {
        html: html ?? null,
        filePath: filePath ?? null,
        pdfPath: outPath,
        root: root ?? null,
        contentWidthPx: numOf(a.content_width_px),
        pageWIn: numOf(a.page_w_in),
        pageHIn: numOf(a.page_h_in),
        settleMs: numOf(a.settle_ms),
      });
      return { ok: true, markdown: `PDF 已保存：${outPath}` };
    }
    if (name === 'open_in_app') {
      const target = strOf(a.target);
      if (!target) return { ok: false, markdown: '缺少 target（本地绝对路径或 http(s) 链接）。' };
      await invoke('web_open', { target, title: strOf(a.title) });
      return { ok: true, markdown: `已在应用内浏览器打开：${target}（不是系统浏览器）。` };
    }
    return { ok: false, markdown: `这个入口没有名为 ${name} 的工具。` };
  } catch (e) {
    return { ok: false, markdown: `${name} 执行失败：${e instanceof Error ? e.message : String(e)}` };
  }
}
