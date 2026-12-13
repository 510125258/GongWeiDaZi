/** i 族画布的**导出**。
 *
 *  🔴 **纸型跟着当前设计走**（用户口径 2026-10-07：「DOCX/PDF 导出要根据当前设计页面大小导，
 *  不能写死」）：纸面宽高、方向、页边距全部从 `pageGeometryOf(model.setup)` 取，
 *  一个数都不写死 —— 画布上是 A3 横，导出件就得是 A3 横。
 *
 *  ⚠️ 命令那头（`print_pdf.rs` 的 `print_report_pdf`）原来把 A4 横写死，是给它加了
 *  `page_w_in` / `page_h_in` 两个口子；**不传才是缺省的 A4 横**（报表那条链不传，行为不变）。
 *  ⚠️ 纸面 px 与英寸的换算只有一处：`px / 96`（96dpi）。别在两处各写一遍。
 */

import { open, save } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { join, tempDir } from '@tauri-apps/api/path';
import { deleteFile, moveFile } from './ipc-fs';
import { pdfToPngPaths } from '@gongweidazi/local-api';
import { pageGeometryOf } from './i-canvas-geometry';
import { modelDocHtml } from './i-canvas-html';
import type { ICanvasDocModel } from './i-canvas-model';

/** 纸面 px（@96dpi）→ 英寸。**换算只有这一处** */
export const pxToIn = (px: number) => px / 96;

/** 打印就绪哨兵 —— 与 `print_pdf.rs` 的 `READY_TITLE` 是**同一个字面量**（改一处要改两处）。
 *
 *  命令在打印前会等这个标题出现（它等的是「报表页把图表画完了」那个信号），
 *  等不到就**空等到 `READY_TIMEOUT` 才开印**：实测不设哨兵 15.3 秒、设了 0.3 秒 ——
 *  差值全花在等上，界面上就是「点导出 PDF，转十五秒才弹保存框」。 */
export const PRINT_READY_TITLE = 'SP_PRINT_READY';

/** 打印用的那一份：在 **`load` 之后**把 `document.title` 设成哨兵。
 *
 *  🔴 **不要把哨兵直接写进 `<title>`**（那是第一版写法）：`DocumentTitleChanged` 在**解析到
 *  head 时就发**，命令会立刻开印，此时 data: URL 的图还没解码完。实测一张 362 KB 的
 *  大图在两种写法下**都没丢**（打印引擎自己等到了就绪），但那是引擎的脾气、不是我们这边的保证；
 *  `load` 之后所有子资源都已就绪，才是**我们能给的那条保证**。
 *
 *  ⚠️ 文档没有 `</body>` 时原样退回（哨兵不设 ⇒ 退回等 15 秒那条老路，功能不受影响）。 */
export function printDocHtml(title: string, model: ICanvasDocModel): string {
  const html = modelDocHtml(title, model);
  const script = `<script>window.addEventListener('load',function(){document.title=${JSON.stringify(PRINT_READY_TITLE)}})</script>`;
  return html.replace(/<\/body>/i, `${script}</body>`);
}

export interface ICanvasExportResult {
  /** 用户取消保存框时为 `null` */
  path: string | null;
}

/**
 * 导出 PDF：**一页画布一张纸**。
 *
 * 屏幕上的灰底/阴影/页间距由文档自带的 `@media print` 规则去掉（见 `ocr-html.ts` 的样式块），
 * 这里只要把**纸面尺寸**告诉打印命令即可 —— 缩放由它按「可印宽 ÷ 视图宽」算，
 * 而我们的视图宽就等于纸面宽 ⇒ 缩放恒为 1（不多不少正好一张纸）。
 */
export async function exportCanvasPdf(title: string, model: ICanvasDocModel, tr: (k: string, o?: Record<string, unknown>) => string): Promise<ICanvasExportResult> {
  const geo = pageGeometryOf(model.setup);
  const path = await save({
    defaultPath: `${title.replace(/\.ick$/i, '')}.pdf`,
    title: tr('icanvas.export.savePdf', { defaultValue: '导出 PDF' }),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (!path) return { path: null };
  await invoke('print_report_pdf', {
    // 打印那一份由 `printDocHtml` 造：哨兵在 load 之后才设（见它上面的注释）
    html: printDocHtml(title, model),
    pdfPath: path,
    // 视图宽 = 纸面宽（画布就是这样），于是打印侧的缩放正好是 1
    contentWidthPx: geo.w,
    pageWIn: pxToIn(geo.w),
    pageHIn: pxToIn(geo.h),
  });
  return { path };
}

/** 导出**自包含 HTML**（分享/存档用）：就是落盘那份字节，另存一份到用户挑的地方 */
export async function exportCanvasHtml(title: string, model: ICanvasDocModel, writeText: (path: string, text: string) => Promise<void>, tr: (k: string, o?: Record<string, unknown>) => string): Promise<ICanvasExportResult> {
  const path = await save({
    defaultPath: `${title.replace(/\.ick$/i, '')}.html`,
    title: tr('icanvas.export.saveHtml', { defaultValue: '导出 HTML' }),
    filters: [{ name: 'HTML', extensions: ['html'] }],
  });
  if (!path) return { path: null };
  await writeText(path, modelDocHtml(title, model));
  return { path };
}

/** PNG 的清晰度（dpi）。150 是工具箱的缺省，但**这一份是给人贴进 Word/PPT 的**，
 *  再高一档才不至于一放大就糊；顺带把「A4 宽 794px 的纸」出成 1600px 上下，够用又不至于几 MB。 */
const PNG_DPI = 200;

/** 全部页导出时每个文件叫什么：`<名>-P01.png`、`-P02.png`…
 *
 *  ⚠️ **序号补零的位数按总页数定**（`max(2, 位数)`）—— 不补零的话，文件管理器按名字排序会变成
 *  P1、P10、P2（用户按顺序拼回一份文档时会拼错）。 */
export function pngNamesOf(stem: string, count: number): string[] {
  const width = Math.max(2, String(count).length);
  return Array.from({ length: count }, (_, i) => `${stem}-P${String(i + 1).padStart(width, '0')}.png`);
}

/** 把一份画布文档打印成 PDF（临时文件）。PNG 出口用这一段。 */
async function printToPdf(title: string, model: ICanvasDocModel, pdfPath: string): Promise<void> {
  const geo = pageGeometryOf(model.setup);
  await invoke('print_report_pdf', {
    html: printDocHtml(title, model),
    pdfPath,
    // 视图宽 = 纸面宽（画布就是这样），于是打印侧的缩放正好是 1
    contentWidthPx: geo.w,
    pageWIn: pxToIn(geo.w),
    pageHIn: pxToIn(geo.h),
  });
}

/** 页名（去掉 `.ick` 后缀）—— 导出件的名字都从它长出来 */
const stemOf = (title: string) => title.replace(/\.ick$/i, '');

/** 全部页导出的结果：落在哪个目录、出了几张 */
export interface ICanvasPngAllResult {
  /** 用户取消选目录时为 `null` */
  dir: string | null;
  count: number;
}

/**
 * 导出 **PNG（全部页，一张一页）**。
 *
 * 与「当前页」那条链**只差两处**：一次打印**整份**文档（多页 PDF）、侧车不传 `pages`（每页都出），
 * 于是 N 页只打印一次、只栅格化一次 —— 逐页各来一遍是 N 倍的窗口建销与等待。
 *
 * 落地是**选一个目录**再按 `pngNamesOf` 命名（一个保存框只能落一个文件，多页没法用）。
 */
export async function exportCanvasPngAll(
  title: string,
  model: ICanvasDocModel,
  tr: (k: string, o?: Record<string, unknown>) => string,
): Promise<ICanvasPngAllResult> {
  const dir = await open({
    directory: true,
    multiple: false,
    title: tr('icanvas.export.savePngDir', { defaultValue: '导出 PNG：选一个文件夹' }),
  });
  if (!dir || typeof dir !== 'string') return { dir: null, count: 0 };

  const tmpDir = await tempDir();
  const tmpPdf = await join(tmpDir, `gongweidazi-canvas-${Date.now()}.pdf`);
  await printToPdf(title, model, tmpPdf);

  let made: string[] = [];
  try {
    made = await pdfToPngPaths(tmpPdf, tmpDir, PNG_DPI);
    if (!made.length) throw new Error(tr('icanvas.export.pngFailed', { defaultValue: '导出 PNG 失败' }));
    const names = pngNamesOf(stemOf(title), made.length);
    for (let i = 0; i < made.length; i++) await moveFile(made[i], await join(dir, names[i]));
    return { dir, count: made.length };
  } finally {
    await deleteFile(tmpPdf).catch(() => undefined);
    for (const f of made) await deleteFile(f).catch(() => undefined);
  }
}
