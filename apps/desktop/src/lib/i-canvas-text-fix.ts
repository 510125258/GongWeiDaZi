/** **识别后的文字修补**（用户口径 2026-10-18：「解决人工排版，提效」）。
 *
 *  三件事都只改模型里**已有**的字段，不碰渲染 / 导出 / 模型版本：
 *
 *  · {@link mergeHardLines}：把 OCR 按扫描行留下的**硬换行**接回去。框一拉宽，字才会重新流；
 *    题号 / 选项 / 空行开头的不接（那是真分段）。
 *  · {@link removeEmptyTexts}：删掉识别留下的空文本框（它们仍然占着排版流里的一个位置）。
 *  · {@link restoreFontSizes}：识别坐标按原图像素走，字号却一直用 96dpi 的档位表 ——
 *    150dpi 的 PDF 转出来正文只有 14px，打印明显偏小。这一档按**纸宽 / 96dpi 纸宽**
 *    把「没手工改过字号」的文字放大（页尺寸一位不动，遵守「不按 A4 重排」的老口径）。
 *
 *  ## 不碰什么
 *
 *  · `mergeHardLines` 只动**字面量里的换行**；行内标签原样保留，`$...$` 公式不拆
 *    （公式本身不允许跨行，见 `mathPairs` 的 `[^$\n]+`）。
 *  · 空文本框删掉之后由 `removeEls` 补链（上游跳过它接上下一条），与手工删除同一条路。
 *  · 字号只认 `size === undefined` 的件；用户改过字号的（`size` 有值）一个字节不动。
 *    竖排文字也不碰：量字那一层只认横排。
 *
 *  **没变就返回同一个对象**（与 `tidyCanvas` / `reflow` 同一条纪律）。
 */
import { geometryOfPage, removeEls } from './i-canvas-doc';
import { tokensOf, plainOf } from './i-canvas-rich';
import { I_CANVAS_FONT_PX, type ICanvasDocModel, type ICanvasEl, type ICanvasTableEl, type ICanvasTextEl } from './i-canvas-model';

/** 换行接回去之后，**下一行开头像不像一个新条目**（题号 / 选项 / 列表符号）。
 *  像就不接 —— OCR 把一个块里的多道小题/多个选项吐在一起是常事。 */
const LOOKS_LIKE_START =
  /^(?:#{1,6}\s|(?:[0-9０-９]{1,3}|[一二三四五六七八九十百]{1,3})\s*[.、．)）]|[A-Za-zＡ-Ｚａ-ｚ]\s*[.、．)）:：]|[（(]\s*(?:[A-Za-zＡ-Ｚａ-ｚ]|[0-9０-９]{1,3}|[一二三四五六七八九十]{1,3})\s*[)）]|[①-⑳]|[-•·*]\s)/;

/** 汉字 / 全角标点：两侧都是它时，换行直接接上，不补空格（中文没有词间空格）。 */
const CJK = /[　-〿㐀-鿿豈-﫿＀-￯]/;

type Unit = { tag: true; raw: string } | { tag: false; ch: string };

const isBr = (raw: string) => /^<\s*br\b/i.test(raw);
const isSpace = (ch: string) => ch === ' ' || ch === '\t' || ch === '\r';

/** **合并识别断行**：把单个 `\n` 接回去（空行、题号/选项行保持分段）。
 *
 *  · 中文接中文 ⇒ 直接相连；其余（英文、中英混排）⇒ 补一个空格。
 *  · 续行开头那些缩进空格一并吃掉；真正的段落缩进（空行之后）保留。
 *  · `\r\n` 里的 `\r` 与续行缩进一起清掉。
 *  · 标签（`<b>` 之类）原样留着，只在字面量上动手。
 */
export function mergeHardLines(text: string): string {
  if (!text.includes('\n')) return text;
  const units: Unit[] = [];
  for (const t of tokensOf(text)) {
    if (t.tag) units.push({ tag: true, raw: t.raw });
    else for (const ch of t.raw) units.push({ tag: false, ch });
  }

  const drop = new Set<number>();
  const insert = new Map<number, string>();
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i];
    if (u.tag || u.ch !== '\n') continue;

    // 前一个**看得见的字符**（跳过行尾空格与标签；撞到 `<br>` 就当没有）
    let p = i - 1;
    while (p >= 0) {
      const v = units[p];
      if (v.tag) {
        if (isBr(v.raw)) {
          p = -1;
          break;
        }
        p -= 1;
        continue;
      }
      if (isSpace(v.ch)) {
        p -= 1;
        continue;
      }
      break;
    }
    if (p < 0) continue;
    const prevUnit = units[p];
    if (prevUnit.tag) continue;
    // 前一行本身是空行（连着两个 `\n`）⇒ 这是真分段，保持
    if (prevUnit.ch === '\n') continue;

    // 下一行：跳过缩进与标签，看第一个可见字符；撞到换行/`<br>` ⇒ 空行，保持
    let q = i + 1;
    let nextAt = -1;
    while (q < units.length) {
      const v = units[q];
      if (v.tag) {
        if (isBr(v.raw)) break;
        q += 1;
        continue;
      }
      if (isSpace(v.ch)) {
        q += 1;
        continue;
      }
      if (v.ch === '\n') break;
      nextAt = q;
      break;
    }
    if (nextAt < 0) continue;

    // 下一行开头（最多看 16 个可见字符，标签跳过）
    let head = '';
    for (let k = nextAt; k < units.length && head.length < 16; k += 1) {
      const v = units[k];
      if (v.tag) {
        if (isBr(v.raw)) break;
        continue;
      }
      if (v.ch === '\n') break;
      head += v.ch;
    }
    if (LOOKS_LIKE_START.test(head)) continue;

    const prev = units[p];
    if (prev.tag) continue;
    const next = units[nextAt];
    if (next.tag) continue;
    drop.add(i);
    // 行尾空白（含 CRLF 的 `\r`）一起清掉，否则接完还留一个看不见的回车
    for (let k = p + 1; k < i; k += 1) {
      const v = units[k];
      if (!v.tag && isSpace(v.ch)) drop.add(k);
    }
    for (let k = i + 1; k < nextAt; k += 1) {
      const v = units[k];
      if (!v.tag && isSpace(v.ch)) drop.add(k);
    }
    if (!(CJK.test(prev.ch) && CJK.test(next.ch))) insert.set(i, ' ');
  }

  if (drop.size === 0) return text;
  let out = '';
  for (let i = 0; i < units.length; i += 1) {
    const u = units[i];
    if (drop.has(i)) {
      const ins = insert.get(i);
      if (ins) out += ins;
      continue;
    }
    out += u.tag ? u.raw : u.ch;
  }
  return out;
}

/** **全文一键合并断行**：对每一件文字跑一遍 {@link mergeHardLines}（表格格子里的也算），
 *  改到的件同时把高改成「适应内容」（接完行数变少，旧框高会留一截空白）。
 *
 *  单条文字也可以在右栏那颗「合并断行」上只处理它自己；这一颗是整份卷子的批处理。
 *  竖排文字跳过（换行在竖排里是另一层意思，交给用户自己改）。
 *
 *  **没变就返回同一个对象**。 */
export function mergeAllHardLines(model: ICanvasDocModel): ICanvasDocModel {
  let changed = false;
  const mapEl = (el: ICanvasEl): ICanvasEl => {
    if (el.kind === 'text') {
      const text = el as ICanvasTextEl;
      if (text.verticalText) return el;
      const next = mergeHardLines(text.text);
      if (next === text.text) return el;
      changed = true;
      return { ...text, text: next, autoH: 'content' };
    }
    if (el.kind === 'table') {
      const table = el as ICanvasTableEl;
      let gridChanged = false;
      const grid = table.grid.map((row) =>
        row.map((cell) => {
          if (!cell) return cell;
          let cellChanged = false;
          const children = cell.children.map((kid) => {
            const after = mapEl(kid);
            if (after !== kid) cellChanged = true;
            return after;
          });
          if (!cellChanged) return cell;
          gridChanged = true;
          return { ...cell, children };
        }),
      );
      if (!gridChanged) return el;
      changed = true;
      return { ...table, grid };
    }
    return el;
  };
  const elements = model.elements.map(mapEl);
  return changed ? { ...model, elements } : model;
}

/** 递归走一遍全部件（表格能嵌套）。 */
function eachEl(els: readonly ICanvasEl[], fn: (el: ICanvasEl) => void): void {
  for (const el of els) {
    fn(el);
    if (el.kind === 'table') {
      for (const row of (el as ICanvasTableEl).grid) {
        for (const cell of row) {
          if (cell) eachEl(cell.children, fn);
        }
      }
    }
  }
}

/** **删除空文本框**：纯文本投影去掉空白之后为空（含只剩 `<b></b>` / `<br>` 那种）。
 *  删件走 `removeEls`（补文字链），与手工删除同一条路。 */
export function removeEmptyTexts(model: ICanvasDocModel): ICanvasDocModel {
  const ids: string[] = [];
  eachEl(model.elements, (el) => {
    if (el.kind === 'text' && !plainOf((el as ICanvasTextEl).text).trim()) ids.push(el.id);
  });
  return ids.length ? removeEls(model, ids) : model;
}

/** 96dpi 下 A4 的纸宽（竖 / 横）。**只当比例尺用** —— 不把页改成 A4。 */
const A4_PX_PORTRAIT = 794;
const A4_PX_LANDSCAPE = 1123;

/** 这一页的「扫描件倍率」：原图宽 ÷ 96dpi 下同方向 A4 的宽。只放大、不缩小，夹在 1–3。 */
function scaleOfPage(model: ICanvasDocModel, page: number): number {
  const geo = geometryOfPage(model, page);
  const ref = geo.w > geo.h ? A4_PX_LANDSCAPE : A4_PX_PORTRAIT;
  return Math.max(1, Math.min(3, geo.w / ref));
}

/** **字号还原**：按纸面倍率放大「没手工改过字号」的文字（`size === undefined`）。
 *
 *  · `size` 有值 = 用户改过 / 上一趟已经还原过 ⇒ 跳过（所以同一个模型跑第二遍返回同一对象）。
 *  · 竖排文字跳过（量字那一层只认横排，放大会量错）。
 *  · 居中 / 右对齐的文字同时铺满宽度 —— 否则框宽不够，放大后要么折行要么裁字。
 *  · 高度改成「适应内容」，避免放大后被 `.blk` 的 `overflow:hidden` 裁掉。
 *
 *  ⚠️ **页尺寸一个字节不动**：用户的老口径是「一转就按 A4 重排是绝不能接受的」。
 */
export function restoreFontSizes(model: ICanvasDocModel): ICanvasDocModel {
  let changed = false;
  const scaleCache = new Map<number, number>();
  const scaleAt = (page: number): number => {
    const hit = scaleCache.get(page);
    if (hit !== undefined) return hit;
    const s = scaleOfPage(model, page);
    scaleCache.set(page, s);
    return s;
  };

  const mapText = (el: ICanvasTextEl): ICanvasTextEl => {
    if (el.verticalText || el.size !== undefined) return el;
    const scale = scaleAt(el.page);
    if (scale <= 1.02) return el;
    const base = I_CANVAS_FONT_PX[(el.tier ?? 'body') as keyof typeof I_CANVAS_FONT_PX] ?? I_CANVAS_FONT_PX.body;
    const size = Math.round(base * scale);
    if (size <= base) return el;
    const wantSpan = el.align === 'center' || el.align === 'right';
    const autoW = wantSpan
      ? 'span'
      : el.autoW === 'span' || el.autoW === 'fill' || el.autoW === 'pct' || el.autoW === 'manual'
        ? el.autoW
        : 'content';
    const next: ICanvasTextEl = {
      ...el,
      size,
      autoW,
      autoH: 'content',
    };
    if (wantSpan) delete next.wPct;
    return next;
  };

  const mapEl = (el: ICanvasEl): ICanvasEl => {
    if (el.kind === 'text') {
      const next = mapText(el as ICanvasTextEl);
      if (next !== el) changed = true;
      return next;
    }
    if (el.kind === 'table') {
      const table = el as ICanvasTableEl;
      let gridChanged = false;
      const grid = table.grid.map((row) =>
        row.map((cell) => {
          if (!cell) return cell;
          let cellChanged = false;
          const children = cell.children.map((kid) => {
            const after = mapEl(kid);
            if (after !== kid) cellChanged = true;
            return after;
          });
          if (!cellChanged) return cell;
          gridChanged = true;
          return { ...cell, children };
        }),
      );
      if (!gridChanged) return el;
      changed = true;
      // 格里的字放大了 ⇒ 表格高必须跟着内容长，否则行高把字裁掉（`.blk` 是 overflow:hidden）
      return { ...table, grid, autoH: 'content' };
    }
    return el;
  };

  const elements = model.elements.map(mapEl);
  return changed ? { ...model, elements } : model;
}
