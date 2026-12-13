/** 画布上的**拆分与合并**（用户口径 2026-10-07：「将光标选中的部分可以拆分成单独的框，
 *  也支持将 N 个合成一个框」）。
 *
 *  ## 两条都是「换一份模型」，不是就地改
 *
 *  与 `i-canvas-doc.ts` 里那批一样是**纯函数**：进去一份模型、出来一份新的 ——
 *  于是撤销栈、存盘、预览重拉全都自动跟着走（这一族没有「第二种改法」）。
 *
 *  ## 合并只合并**同类**，且合并后**会重排**
 *
 *  合并的本质是「N 个框的内容放进 1 个框里」，而内容一旦进同一个框就**按流排**了 ——
 *  原来各自绝对定位的位置**找不回来**。所以合并是有损的（这正是它的用处：把碎块收成一整块），
 *  界面上要让人知道这一点。
 *  不同类（文字 + 表格）合并没有共同的内容模型，**直接报错**，不悄悄只合一部分。
 */

import { addEl, newElement, removeEl, setupOfPage, updateEl } from './i-canvas-doc';
import { gridOf, TABLE_DEFAULT_PAD } from './i-canvas-table';
// 拆分要按**可见字符**下刀（`splitRich`）—— 直接 `slice` 富文本会把 `<b` 从中间切断
import { plainOf, splitRich } from './i-canvas-rich';
// 动态转换的两条公共口径：切缝处的空行清理 / 新件紧跟源件的 `order`
import { orderAfter, tidyCutRest } from './i-canvas-options';
import type { ICanvasCell, ICanvasDocModel, ICanvasEl, ICanvasTableEl, ICanvasTextEl } from './i-canvas-model';

/** 一格里的字（按件序，一件一行）。**格里的非文字件在这里不算数**（合并只接文字）。 */
function cellTextLines(cell: ICanvasCell): string {
  return cell.children
    .filter((k): k is ICanvasTextEl => k.kind === 'text')
    .map((k) => plainOf(k.text))
    .join('\n')
    .trim();
}

/** 合并失败的原因（**给码不给话** —— 文案在界面那层走语言包） */
export type IMergeError = 'few' | 'mixed' | 'unsupported';

export interface IMergeResult {
  model?: ICanvasDocModel;
  error?: IMergeError;
}

/** N 个框的并集（新框就落在这儿） */
function unionBox(els: ICanvasEl[]) {
  const x = Math.min(...els.map((e) => e.x));
  const y = Math.min(...els.map((e) => e.y));
  const right = Math.max(...els.map((e) => e.x + e.w));
  const bottom = Math.max(...els.map((e) => e.y + e.h));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(right - x), h: Math.round(bottom - y) };
}

/** 阅读顺序：先上后下、同高先左后右（合并后文字要照这个顺序接起来）。 */
export function readingOrder<T extends { y: number; x: number }>(els: T[]): T[] {
  return [...els].sort((a, b) => (Math.abs(a.y - b.y) > 8 ? a.y - b.y : a.x - b.x));
}

/** **N 个 → 1 个**：文字合并成一段（按阅读顺序、换行相接），表格按行拼接。 */
export function mergeEls(model: ICanvasDocModel, ids: string[]): IMergeResult {
  const els = model.elements.filter((e) => ids.includes(e.id));
  if (els.length < 2) return { error: 'few' };
  const kinds = new Set(els.map((e) => e.kind));
  if (kinds.size > 1) return { error: 'mixed' };

  const kind = [...kinds][0];
  const box = unionBox(els);
  const page = Math.min(...els.map((e) => e.page)); // 跨页合并：落在最靠前那一页
  const ordered = readingOrder(els);

  let merged: ICanvasEl;
  if (kind === 'text') {
    const texts = ordered as ICanvasTextEl[];
    merged = newElement('text', page, box.x, box.y, {
      w: box.w,
      h: box.h,
      text: texts.map((e) => e.text).join('\n'),
      tier: texts[0].tier,
      align: texts[0].align ?? 'left',
    } as never);
  } else if (kind === 'table') {
    /* 表格：把每张表的行**接起来**（列数不齐时按最宽的那张补空 —— 不补的话行会错位）。
       ⚠️ **合并是会丢东西的**（文件头那条）：格子里的**非文字件**（图/答案框）都留不下来 ——
       接起来的只有每一格的字。被 `colspan`/`rowspan` 盖住的位置**自动消失**（一行只剩锚点那些格），
       与从前按 `<td>` 数格子是同一个结果。 */
    const tables = ordered as ICanvasTableEl[];
    /** 一张表 → 逐行的**每格文字**（被 `colspan`/`rowspan` 盖住的位置是 `null`，天然不占一格）。 */
    const rowsOfTable = (t: ICanvasTableEl) =>
      gridOf(t).map((row) =>
        row.filter((cell): cell is ICanvasCell => !!cell).map((cell) => cellTextLines(cell)),
      );
    const flat = tables.flatMap((t) => rowsOfTable(t));
    if (!flat.length) return { error: 'unsupported' };
    const widest = Math.max(...flat.map((r) => r.length));
    const tableW = box.w;
    const colW = tableW / Math.max(1, widest);
    const grid: (ICanvasCell | null)[][] = flat.map((r) =>
      Array.from({ length: widest }, (_, c) => {
        const text = (r[c] ?? '').trim();
        if (!text) return { children: [] };
        return {
          children: [
            newElement('text', page, TABLE_DEFAULT_PAD, TABLE_DEFAULT_PAD, {
              w: Math.max(20, Math.round(colW - TABLE_DEFAULT_PAD * 2)),
              h: 20,
              text,
            } as never) as ICanvasEl,
          ],
        };
      }),
    );
    merged = newElement('table', page, box.x, box.y, { w: tableW, h: box.h, cols: widest, grid } as never);
  } else {
    // 形状/图片/线条/填空/选项组…：没有「把内容接起来」的共同语义，**明说不能合**，别硬凑
    return { error: 'unsupported' };
  }

  let next = model;
  for (const e of els) next = removeEl(next, e.id);
  return { model: addEl(next, merged) };
}

/** **文字里选中的那一段 → 单独一个框**：源框留着（去掉那一段），新框落在它**正下方**。
 *
 *  ⚠️ 落点选正下方是**有意的**：拆出来的那一块十有八九要挪到别处去，
 *  从原地开始挪（而不是从页中央）最省事；尺寸沿用源框（宽不变、高也沿用），
 *  这样两块看着还是一个版心宽度。
 */
export function splitTextEl(
  model: ICanvasDocModel,
  id: string,
  range: { start: number; end: number },
): ICanvasDocModel | null {
  const el = model.elements.find((e) => e.id === id);
  if (!el || el.kind !== 'text') return null;
  // ⚠️ `range` 是**可见字符**的偏移（编辑框里的选区是按字选的），不是 HTML 偏移：
  //    标签一个字符都不占，`$..$` 按源码长度算（与 `sourceOffsetOf` 同一条口径）。
  const plain = plainOf(el.text);
  const a = Math.max(0, Math.min(plain.length, Math.round(range.start)));
  const b = Math.max(0, Math.min(plain.length, Math.round(range.end)));
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  // 两次 `splitRich`（先按 end 切、左半再按 start 切）⇒ 三块**各自标签闭合**。
  // 一次 `slice` 做不到这件事：`<b>甲乙</b>` 从中间切出来的是 `<b>甲` / `乙</b>`。
  const right = splitRich(el.text, end);
  const left = splitRich(right.head, start);
  const cut = left.tail;
  if (!plainOf(cut).trim()) return null; // 选中的只有空白：不拆（拆出来是个看不见的空框）
  const rest = tidyCutRest(left.head, right.tail);
  const keep = rest.trim().length > 0;

  const withRest = keep ? updateEl(model, id, { text: rest, autoH: 'content' } as never) : removeEl(model, id);
  // 🔴 动态转换的落位：源框还在 ⇒ 排它后面；源框被移除 ⇒ 直接占原位。
  //    Flow 页靠 `order` 保持紧邻（源件的 order + ε），非 Flow 页仍按旧口径放在下方。
  const flow = setupOfPage(model, el.page).flow === true;
  const y = flow ? (keep ? el.y + 0.001 : el.y) : keep ? el.y + el.h + 4 : el.y;
  const order = orderAfter(el, 0, !keep);
  const piece = newElement('text', el.page, el.x, y, {
    y,
    ...(order !== undefined ? { order } : {}),
    w: el.w,
    h: el.h,
    text: cut,
    tier: el.tier,
    align: el.align ?? 'left',
    // **拆出来的框自适应内容**（用户口径 2026-10-18）：否则长的那半截会被固定的框高裁掉
    autoW: 'content',
    autoH: 'content',
  } as never);
  return addEl(withRest, piece);
}
