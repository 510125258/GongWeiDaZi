/** **按选项拆分 / 按选项换行**（用户口径 2026-10-18：「文本进入编辑，选择部分文本后添加：
 *  按选项拆分，按选项换行。选项你要考虑多种情况」）。
 *
 *  「选项」不是某种排版字段，而是**看得见的那些标签**：`A.` `B、` `（C）` `1.` `①` `一、`…
 *  这一层只做两件事：
 *  · `scanOptions`：在一段**纯文本**里认出**连续的一串选项标签**（只看标签、不看样式）；
 *  · `splitTextByOptions` / `lineBreakTextByOptions`：把选中的那段文字拆成多个框 / 按选项分行。
 *
 *  ## 认标签的几条口径
 *
 *  · **必须是连续的一串**（A→B→C…、1→2→3…、①→②…、一→二→三…），**至少两个**才算选项。
 *    单个 `A.` 在正文里太常见（「维生素A.」），不靠序列判会误伤。
 *  · 标签族：拉丁字母（大小写、全角）、阿拉伯数字 1–20、圈码 ①–⑳、中文数字 一–二十。
 *  · 分隔符：`.．、)）:：`；圆括号包起来的 `(A)` / `（A）` 也算。
 *  · **小数不是选项**：`1.5` 这种「数字 + 点 + 数字」跳过。
 *  · 同一个字母既是裸标签又在括号里时，只认括号那一处（起点在左括号上）。
 *
 *  ## 坐标口径
 *
 *  `scanOptions` 收的是**纯文本投影**（`plainOf` 那一份），偏移也是投影下的下标；
 *  富文本的切分由调用方用 `splitRich` 在**同一批下标**上做（与 `splitTextEl` 同一条口径）。
 */

import { addEl, geometryOfPage, newElement, removeEl, setupOfPage, updateEl } from './i-canvas-doc';
import { colIndexOf, inFlow } from './i-canvas-flow';
import { columnsOf } from './i-canvas-geometry';
import { mathSafeCut, plainOf, splitRich } from './i-canvas-rich';
import { mathPairs } from './ocr-html';
import { TABLE_DEFAULT_PAD, flatCellKidsOf, newCell } from './i-canvas-table';
import { textWidthPx } from './i-canvas-text-flow';
import { indentFlowOf, textSizeOf, type ICanvasDocModel, type ICanvasEl, type ICanvasTableEl, type ICanvasTextEl } from './i-canvas-model';

/** 中文数字（长的那几个要排在短的前面，否则 `十一` 会先被 `十` 吃掉）。 */
const CN_NUMBERS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];

const LABEL = '(?:[A-Za-zＡ-Ｚａ-ｚ]|[0-9０-９]{1,2}|[①-⑳]|十一|十二|十三|十四|十五|十六|十七|十八|十九|二十|十|一|二|三|四|五|六|七|八|九)';

/** 裸标签：`A.` / `A、` / `A)` / `A：` …（数字/字母前不能紧贴另一个字母或数字）。 */
const BARE_RE = new RegExp(`(?<![A-Za-z0-9０-９])(${LABEL})\\s*([.．、)）:：])`, 'g');

/** 括号标签：`(A)` / `（A）`（起点算在左括号上）。 */
const WRAP_RE = new RegExp(`[（(]\\s*(${LABEL})\\s*[）)]`, 'g');

export interface OptionHit {
  /** 标签在**投影**里的起点（括号标签从 `(` / `（` 开始） */
  start: number;
  /** 分隔符（或右括号）之后的终点 */
  end: number;
  /** 原始标签（字母 / 数字 / 圈码 / 中文数字） */
  label: string;
  /** 归一后的序号（1 起） */
  order: number;
  /** 标签族：`alpha` / `num` / `circled` / `cn` */
  family: 'alpha' | 'num' | 'circled' | 'cn';
}

export interface OptionScan {
  /** 连续的那一串选项标签（按位置升序） */
  hits: OptionHit[];
  /** 每个选项在投影里的 `[start, end)`；最后一个到串尾 */
  segments: { start: number; end: number }[];
  /** 第一个选项标签之前的文字（可能为空） */
  prefix: string;
}

/* ------------------------- 选项缩进（转换与智能识别共用） ------------------------- */

/** **选项缩进方式**（用户口径 2026-10-19：「要支持各种缩进方式来满足排版需求」）。
 *
 *  · `follow`：选项块起点＝题干正文起点（题号之后那一个字）；
 *  · `left`：所有行相对题干正文再让 N 字；
 *  · `first`：每段第一行再让 N 字，其余行齐题干正文；
 *  · `hang`：首行齐题干正文，折行再让 N 字（Word 的悬挂缩进）；
 *  · `hangLabel`：悬挂量＝选项标签本身的宽度（`A.` / `（1）` / `①`）；
 *  · `none`：不额外缩进，只把起点落到题干正文。 */
export type IOptionIndentMode = 'none' | 'follow' | 'left' | 'first' | 'hang' | 'hangLabel';

export interface IOptionIndentSetting {
  mode: IOptionIndentMode;
  /** 缩进量（**字**，0.5 步进）；`hangLabel` / `follow` / `none` 不用这一位 */
  chars: number;
}

export const DEFAULT_OPTION_INDENT: IOptionIndentSetting = { mode: 'follow', chars: 2 };

export type IOptionIndentFields = Pick<ICanvasTextEl, 'indentLeft' | 'indent' | 'hang'>;

/** 把面板上那一档翻成模型字段（`undefined` = 不写这一位）。 */
export function optionIndentFields(setting: IOptionIndentSetting, labelChars = 0): IOptionIndentFields {
  const c = Math.max(0, Math.round(Number(setting.chars) * 2) / 2);
  switch (setting.mode) {
    case 'left':
      return c > 0 ? { indentLeft: c } : {};
    case 'first':
      return c > 0 ? { indent: c } : {};
    case 'hang':
      return c > 0 ? { hang: c } : {};
    case 'hangLabel':
      return labelChars > 0 ? { hang: Math.max(0.5, Math.round(labelChars * 2) / 2) } : {};
    default:
      return {};
  }
}

/** 题号前缀（`1.` / `（1）` / `一、` / `A.`）—— 只认**行首**，且必须在选项标签之前。 */
const QUESTION_PREFIX_RE = /^[\s　]*(?:(?:[（(]\s*(?:\d{1,3}|[一二三四五六七八九十]+)\s*[）)])|(?:(?:\d{1,3}|[一二三四五六七八九十]+)\s*[.．、])|(?:[A-Za-z]\s*[.．、]))\s*/;

/** 题号前缀（`1.` / `（2）` / `三、`）—— 题号列对齐共用这一条，别各自写正则。 */
export function questionPrefixOf(text: string): string | null {
  const m = text.match(QUESTION_PREFIX_RE);
  return m ? m[0] : null;
}

/** **选项标签在串首**（单个标签也认；`scanOptions` 要两个以上才认）。
 *  标签后面的空白也算进来 —— 悬挂-按标签要让折行对齐到**正文起点**，不是标签末尾。 */
const LABEL_AT_START_RE = new RegExp(`^[\\s\\u3000]*(?:[（(]\\s*(${LABEL})\\s*[）)]\\s*|(${LABEL})\\s*[.．、)）:：]\\s*)`);

export function optionLabelAtStart(text: string): string | null {
  const m = text.match(LABEL_AT_START_RE);
  return m ? m[0].replace(/^[\s　]+/, '') : null;
}

/** 串首标签的**族与序号**（分组时用来区分「题号」和「选项标签」）。 */
export function optionLabelInfoAtStart(text: string): { label: string; family: OptionHit['family']; order: number } | null {
  const m = text.match(LABEL_AT_START_RE);
  if (!m) return null;
  const decoded = decodeLabel((m[1] ?? m[2] ?? '').trim());
  return decoded ? { label: m[0].replace(/^[\s　]+/, ''), ...decoded } : null;
}

/** 题干开头的**题号**（`1.` / `（1）` / `一、`）；不是数字题号就 `undefined`。
 *  用它把「第 2 题」和「第 2 个选项」分开：题号只会往上走，选项序号通常小于当前题号。 */
export function leadingQuestionNo(text: string): number | undefined {
  const m = text.match(QUESTION_PREFIX_RE);
  if (!m) return undefined;
  const token = m[0].trim().replace(/[（(）).．、\s　]/g, '');
  if (/^\d{1,3}$/.test(token)) return Number(token);
  const i = CN_NUMBERS.indexOf(token);
  return i >= 0 ? i + 1 : undefined;
}

/** 标签本身占几个字（悬挂-按标签用）。`textWidthPx` 带 2px 余量且不计行尾空白，
 *  所以用一个哨兵字把「标签 + 后面的空格」量出来，再减掉哨兵自己。 */
export function optionLabelCharsOf(text: string, fontPx: number, ls = 0): number {
  const label = optionLabelAtStart(text);
  if (!label) return 0;
  const sentinel = '甲';
  const w = textWidthPx(label + sentinel, fontPx, ls) - textWidthPx(sentinel, fontPx, ls);
  return Math.max(0, w / Math.max(1, fontPx));
}

/** **题干正文起点**（绝对 x）。
 *
 *  「题干正文」＝题号之后那一个字；`questionPart` 是选项标签之前的文字（可能为空）。
 *  找的是**第一行**：选项块通常与题干第一行左对齐。源框自己的首行缩进也算进去。
 */
export function optionBaseX(el: ICanvasTextEl, questionPart: string): number {
  const fontPx = textSizeOf(el);
  const ls = el.ls ?? 0;
  const { left, first } = indentFlowOf(el);
  const line = questionPart.split('\n')[0] ?? '';
  const prefix = line.match(QUESTION_PREFIX_RE)?.[0] ?? '';
  const prefixW = prefix ? Math.max(0, textWidthPx(prefix, fontPx, ls) - 2) : 0;
  // 题干自己的首行起点 = 左缩进 + 首行偏移；题号宽度加在它后面
  return el.x + (left + first) * fontPx + prefixW;
}

/** 同一页、`y` 上方**最近一道题**的正文列绝对 x；没有 ⇒ `null`。
 *  选项框 / 表格格内的选项都靠它补「题号宽」这一截。 */
function nearestQuestionBodyX(model: ICanvasDocModel, page: number, y: number): number | null {
  let best: { y: number; body: number } | null = null;
  for (const q of model.elements) {
    if (q.kind !== 'text' || q.page !== page || q.y >= y) continue;
    const qp = plainOf(q.text);
    if (!questionPrefixOf(qp)) continue;
    const body = optionBaseX(q, qp.split('\n')[0] ?? '');
    if (!best || q.y > best.y) best = { y: q.y, body };
  }
  return best ? best.body : null;
}

/** **选项框的题干正文偏移**（字）：从题干拆出来的框自己带着 `optionBase`；
 *  存量文件没有这一位时，找同一页上方最近的一道题，按它的正文列反推。
 *  这样「有题目的框填 0.5、只有选项的框也要填 0.5」能落在同一条正文列上
 *  （用户 2026-10-19：「有题目的设置成 0.5，只有选项的需要设置成 1.5」）。
 *  ⚠️ 只给**以选项标签开头**的框用；普通文字 / 题干本身返回 0。 */
export function optionBaseCharsOf(model: ICanvasDocModel, el: ICanvasTextEl): number {
  if (el.optionBase !== undefined) return Math.max(0, el.optionBase);
  const plain = plainOf(el.text);
  // 只有字母 / 圈码开头的才当「选项框」反推；数字开头（`1. 题干`）与题号分不开，
  // 贸然套上一道题的正文列会把题干本身推歪。拆框产生的新件带 `optionBase`，不受这条限制。
  const info = optionLabelInfoAtStart(plain);
  if (!info || (info.family !== 'alpha' && info.family !== 'circled')) return 0;
  const body = nearestQuestionBodyX(model, el.page, el.y);
  if (body === null) return 0;
  return Math.max(0, Math.round(((body - el.x) / Math.max(1, textSizeOf(el))) * 100) / 100);
}

/** 格内一件的题干正文偏移（字）：优先用拆表时存下的 `optionBase`；存量表按表格上方最近的题干反推。 */
function tableCellBaseOf(
  model: ICanvasDocModel,
  table: ICanvasTableEl,
  p: { el: ICanvasEl; x: number; y: number },
): number {
  const el = p.el as ICanvasTextEl;
  if (el.optionBase !== undefined) return Math.max(0, el.optionBase);
  const plain = plainOf(el.text);
  const info = optionLabelInfoAtStart(plain);
  if (!info || (info.family !== 'alpha' && info.family !== 'circled')) return 0;
  const body = nearestQuestionBodyX(model, table.page, table.y);
  if (body === null) return 0;
  const font = Math.max(1, textSizeOf(el));
  return Math.max(0, Math.round(((body - (table.x + p.x)) / font) * 100) / 100);
}

/** 源件所在那一栏的可用区（表框两端撑满时用它算格子内偏移）。 */
export function optionColumnBox(model: ICanvasDocModel, page: number, x: number): { left: number; width: number } {
  const cols = columnsOf(setupOfPage(model, page), page);
  if (!cols) {
    const g = geometryOfPage(model, page);
    return { left: g.margin.left, width: g.contentW };
  }
  const pitch = cols.colW + cols.gap;
  return { left: cols.left + colIndexOf(x, cols) * pitch, width: cols.colW };
}

function decodeLabel(raw: string): { order: number; family: OptionHit['family'] } | null {
  const norm = raw.normalize('NFKC');
  if (/^[A-Za-z]$/.test(norm)) {
    return { family: 'alpha', order: norm.toUpperCase().charCodeAt(0) - 64 };
  }
  if (/^\d{1,2}$/.test(norm)) {
    const n = Number(norm);
    return n >= 1 && n <= 20 ? { family: 'num', order: n } : null;
  }
  if (/^[①-⑳]$/.test(raw)) {
    return { family: 'circled', order: raw.charCodeAt(0) - 0x2460 + 1 };
  }
  const cn = CN_NUMBERS.indexOf(raw);
  return cn >= 0 ? { family: 'cn', order: cn + 1 } : null;
}

/** 从一串候选里挑出**最长的一串连续序号**（同一族、序号逐个 +1）。 */
function pickSequence(cands: OptionHit[]): OptionHit[] {
  let best: OptionHit[] = [];
  for (const family of ['alpha', 'num', 'circled', 'cn'] as const) {
    const list = cands.filter((c) => c.family === family).sort((a, b) => a.start - b.start);
    let run: OptionHit[] = [];
    const runs: OptionHit[][] = [];
    for (const c of list) {
      if (!run.length || c.order === run[run.length - 1].order + 1) run.push(c);
      else {
        if (run.length) runs.push(run);
        run = [c];
      }
    }
    if (run.length) runs.push(run);
    for (const r of runs) if (r.length > best.length) best = r;
  }
  return best.length >= 2 ? best.sort((a, b) => a.start - b.start) : [];
}

/** 在一段**纯文本**里找连续选项；找不到（不足两个）就返回 `{ hits: [], ... }`。 */
export function scanOptions(plain: string): OptionScan {
  const cands: OptionHit[] = [];
  // 先收括号标签：它把括号也算进标签，裸标签那条会在 `A)` 上重复命中
  const wrapped: { start: number; end: number }[] = [];
  for (const m of plain.matchAll(WRAP_RE)) {
    const label = m[1] ?? '';
    const decoded = decodeLabel(label);
    if (!decoded) continue;
    const start = m.index ?? 0;
    wrapped.push({ start, end: start + m[0].length });
    cands.push({ start, end: start + m[0].length, label, ...decoded });
  }
  for (const m of plain.matchAll(BARE_RE)) {
    const start = m.index ?? 0;
    const label = m[1] ?? '';
    const decoded = decodeLabel(label);
    if (!decoded) continue;
    // 括号里的标签已经收过，别在 `A)` 上再来一条
    if (wrapped.some((w) => start >= w.start && start < w.end)) continue;
    const end = start + m[0].length;
    // `1.5` 不是选项：数字 + 点 + 数字
    if (decoded.family === 'num' && /^[.．]$/.test(m[2] ?? '') && /[0-9０-９]/.test(plain[end] ?? '')) continue;
    cands.push({ start, end, label, ...decoded });
  }
  // 圈码**自带分隔**：`① one` 后面没有句点也算一个选项标签
  for (const m of plain.matchAll(/[①-⑳]/g)) {
    const start = m.index ?? 0;
    if (cands.some((c) => c.start === start)) continue;
    const label = m[0];
    const decoded = decodeLabel(label);
    if (!decoded) continue;
    cands.push({ start, end: start + label.length, label, ...decoded });
  }
  // 同一处被两种写法命中时留起点靠前的（括号那条）
  const dedup = new Map<number, OptionHit>();
  for (const c of cands.sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (!dedup.has(c.start)) dedup.set(c.start, c);
  }
  const hits = pickSequence([...dedup.values()]);
  if (!hits.length) return { hits: [], segments: [], prefix: plain };
  const segments = hits.map((h, i) => ({ start: h.start, end: hits[i + 1]?.start ?? plain.length }));
  return { hits, segments, prefix: plain.slice(0, hits[0].start) };
}

/** 在一段富文本上按**纯文本下标**取 `[start, end)` 那一截（标签自动闭合/重开）。 */
function slicePlain(raw: string, start: number, end: number): string {
  const a = Math.max(0, Math.min(plainOf(raw).length, start));
  const b = Math.max(a, Math.min(plainOf(raw).length, end));
  const right = splitRich(raw, b);
  return splitRich(right.head, a).tail;
}

/** 去掉**空样式壳**（`<b></b>` / `<span style="…"></span>`）。
 *
 *  切点落在「下一个选项标签」上时，标签前那个 `<b>` 的宽度是 0，`splitRich` 会把它留在
 *  前一段、并补一个收尾 ⇒ 前一段尾巴上多出一个**空粗体**。它不画任何东西，但会跟着新框走；
 *  这里只清「开了又立刻关、中间一个字都没有」的那一对。 */
function cleanEmptyTags(raw: string): string {
  let out = raw;
  for (;;) {
    const next = out.replace(/<(b|i|u|s|span)(\s[^>]*)?><\/\1\s*>/gi, '');
    if (next === out) return out;
    out = next;
  }
}

/** 新拆出来的文字件：样式与原框一致（选项只是位置分开，长相不该变）。
 *
 *  `fields` 给了 ⇒ **用这一份缩进**（空对象＝不缩进，不继承源框的题目缩进）；
 *  不给 ⇒ 老口径：继承源框的 `indentLeft` / `indent` / `hang`。
 *  `geo` 给了 ⇒ 用这一份位置与宽（选项对齐用），`autoW: false` ＝ 固定宽、不按内容撑。 */
interface IOptionPieceGeo {
  x?: number;
  w?: number;
  autoW?: 'content' | false;
  /** 题干正文列相对新框左缘的偏移（字）；缺省继承源框的 `optionBase`。 */
  base?: number;
}

function optionPiece(
  el: ICanvasTextEl,
  text: string,
  y: number,
  order?: number,
  fields?: IOptionIndentFields,
  geo?: IOptionPieceGeo,
): ICanvasTextEl {
  const f = fields ?? {
    ...(el.indentLeft !== undefined ? { indentLeft: el.indentLeft } : {}),
    ...(el.indent !== undefined ? { indent: el.indent } : {}),
    ...(el.hang !== undefined ? { hang: el.hang } : {}),
  };
  return newElement('text', el.page, geo?.x ?? el.x, y, {
    // ⚠️ seed 里再写一次 `y`：`newElement` 会把位置 `Math.round`（见它开头那一句），
    //    而相邻排序键常常是小数（见 `adjacentStart`）—— 不覆盖就被圆成同一个整数、又散开。
    y,
    ...(order !== undefined ? { order } : {}),
    ...((geo?.base ?? el.optionBase) !== undefined ? { optionBase: geo?.base ?? el.optionBase } : {}),
    w: geo?.w ?? el.w,
    h: el.h,
    text,
    tier: el.tier,
    align: el.align ?? 'left',
    ...(geo?.autoW === false ? {} : { autoW: 'content' }),
    // **拆出来的每一件都自适应内容高**（用户口径 2026-10-18：拆分/转换后不许再人工逐个点
    // 「适应内容」）。宽在「跟随题目」时由题干右缘定死，免得长选项冲出右边。
    autoH: 'content',
    ...(el.size !== undefined ? { size: el.size } : {}),
    ...(el.lh !== undefined ? { lh: el.lh } : {}),
    ...(el.ls !== undefined ? { ls: el.ls } : {}),
    ...(el.para !== undefined ? { para: el.para } : {}),
    ...(f.indentLeft !== undefined ? { indentLeft: f.indentLeft } : {}),
    ...(f.indent !== undefined ? { indent: f.indent } : {}),
    ...(f.hang !== undefined ? { hang: f.hang } : {}),
  } as never) as ICanvasTextEl;
}

/** **切掉选项后清理原框**：去掉切缝两侧因整行选项消失而留下的空行。
 *
 *  例：`题干\nA. …\nB. …` 切掉 A/B 后，左半以换行结尾、右半以换行开头 —— 直接拼接会
 *  多出一条空行。这里最多留一个换行，并去掉整框首尾的空行。
 *  ⚠️ 只处理**换行**；行内空格/缩进原样保留（那是排版的一部分）。 */
export function tidyCutRest(left: string, right: string): string {
  const leftHadNl = /[ \t]*\n+[ \t]*$/.test(left);
  const rightHadNl = /^[ \t]*\n+[ \t]*/.test(right);
  const l = left.replace(/[ \t]*\n+[ \t]*$/, '');
  const r = right.replace(/^[ \t]*\n+[ \t]*/, '');
  const out = l + (leftHadNl || rightHadNl ? '\n' : '') + r;
  return out.replace(/^\n+/, '').replace(/\n+$/, '');
}

/** 新件在源件之后的排序键：源件保留 ⇒ 源码 `order + ε`；源件被移除 ⇒ 第一件直接继承源码 `order`。
 *  没有 `order` 的普通手工文档不写（按 y/x 排）。 */
export function orderAfter(el: ICanvasTextEl, index: number, sourceRemoved: boolean): number | undefined {
  if (typeof el.order !== 'number') return undefined;
  return el.order + (sourceRemoved ? index : index + 1) * 0.001;
}

/** 新件落在哪一行：Flow 页靠 `order` 排，`y` 只要不落到原点之前即可；非 Flow 页按旧口径排在源框下方。 */
function insertionY(model: ICanvasDocModel, el: ICanvasTextEl, keepSource: boolean, index: number, step: number): number {
  if (setupOfPage(model, el.page).flow === true) return keepSource ? el.y + 1 + index * 0.001 : el.y + index * 0.001;
  return (keepSource ? el.y + el.h + 4 : el.y) + index * step;
}
function adjacentStart(model: ICanvasDocModel, el: ICanvasTextEl, n: number): { start: number; step: number } {
  const others = model.elements.filter((e) => e.page === el.page && e.id !== el.id && inFlow(e));
  const nextY = Math.min(...others.map((e) => e.y).filter((y) => y > el.y));
  const room = Number.isFinite(nextY) ? nextY - el.y : n + 2;
  const integerRoom = room > n + 1;
  const step = integerRoom ? 1 : room / (n + 2);
  return { start: integerRoom ? el.y + 1 : el.y + step, step };
}

/** **把选区末尾扩到整行末尾**（用户口径 2026-10-18：「转表格会丢最后一项」）。
 *
 *  单选/拖选常常只到 C 的末尾、没把同一行最后一个 D 圈进来；而「选项」是按**行**成组的。
 *  所以只把**末端**补到这一行行尾：`A. 13 B. 12 C. 9 | D. 6` 只选到 `C. 9` 时，D 也在同一行里，
 *  跟着一起转；选区**之前**的文字一个字节不动（第一个选项之前的题干仍留在原框里）。
 *  ⚠️ 起点不扩：起点之前的题干不该因为「选了选项」被卷进来。
 */
function lineRange(plain: string, start: number, end: number): { start: number; end: number } {
  const s = Math.max(0, Math.min(plain.length, Math.round(start)));
  const e = Math.max(s, Math.min(plain.length, Math.round(end)));
  const nextNl = plain.indexOf('\n', e);
  return { start: s, end: nextNl < 0 ? plain.length : nextNl };
}

/** **把选区起点回扩到本行第一个选项**。
 *
 *  用户拖选时常从 B（或 A 的公式里）起手 —— 同一行的 A 明明是一个选项，却留在原框里，
 *  转出来的表就从 B 开始（真机：「第一项会丢失」）。这里只回扩到**同一行第一个选项标签**：
 *  题干在选项之前时，起点仍在题干之后，不会把题干卷进选区。 */
function optionLineRange(plain: string, start: number, end: number): { start: number; end: number } {
  const r = lineRange(plain, start, end);
  const lineStart = plain.lastIndexOf('\n', Math.max(0, r.start - 1)) + 1;
  const lineText = plain.slice(lineStart, r.end);
  const scan = scanOptions(lineText);
  if (scan.hits.length >= 2 && scan.hits[0].start < r.start - lineStart) {
    r.start = lineStart + scan.hits[0].start;
  }
  return r;
}

/** **按公式边界对齐的选项切点**。
 *
 *  🔴 标签可能住在公式里（真机那份是 `$A. \{2\}  $`、`$B. ...$`…）：`splitRich` 的切点
 *  落在 `$..$` 内部时会**退到公式开头**（`mathSafeCut`）。如果这里仍拿「标签起点」当切点，
 *  算出来的相对偏移会比真实切点小一截 —— 最后一段的**终点**正好落进最后一个公式里，
 *  `slicePlain` 一切就退回公式开头，于是**最后一项（D）变空、从表格里消失**。
 *
 *  所以先把**每个段边界**都过一遍 `mathSafeCut`（以整份文字为基准），再减掉真实的切点：
 *  段起点落在公式里 ⇒ 整个公式归这一项；段终点落在公式里 ⇒ 也退到公式开头（那个公式
 *  留给下一项/后半段），与 `splitRich` 同一条口径。 */
function optionSpans(
  el: ICanvasTextEl,
  start: number,
  end: number,
  scan: OptionScan,
): { cutAt: number; spans: { start: number; end: number }[] } {
  const whole = plainOf(el.text);
  const cutAt = mathSafeCut(whole, start + scan.hits[0].start);
  const spans = scan.segments.map((seg, i) => {
    const from = mathSafeCut(whole, start + seg.start);
    const to = i === scan.segments.length - 1 ? end : mathSafeCut(whole, start + seg.end);
    return { start: from - cutAt, end: to - cutAt };
  });
  return { cutAt, spans };
}

/** **整串选项住在一个公式里**（`$A. … B. … C. …$`）时的切法。
 *
 *  识别/编辑之后的试卷里很常见：几个选项被收进同一个 `$…$`。`mathSafeCut` 不让在公式内部下刀，
 *  于是上面那条路会把整个公式当成**一个**选项（转表还会因为不足两个而直接返回 `null`）。
 *  这里改成在**公式源码**上下刀：每个选项切出来再各自包一层 `$…$`，渲染宽度与原来同一套。
 *
 *  只在「第一个标签之前是空白」时成立；公式里还有别的正文就退回老路（宁可不拆，也别吞字）。
 */
function formulaOptionSpans(
  el: ICanvasTextEl,
  start: number,
  scan: OptionScan,
): { formulaStart: number; formulaEnd: number; inner: string; spans: { start: number; end: number }[] } | null {
  const whole = plainOf(el.text);
  // `selectedRaw` 是经 `slicePlain` 量出来的；切点落在公式里时它会**退到公式开头**
  // （`mathSafeCut`）⇒ 扫描下标是从那个起点算的，这里必须用同一个起点，不能直接用 `start`。
  const origin = mathSafeCut(whole, start);
  const firstAbs = origin + scan.hits[0]!.start;
  const lastHitAbs = origin + scan.hits[scan.hits.length - 1]!.start;
  const pair = mathPairs(whole).find(([a, b]) => a < firstAbs && lastHitAbs < b);
  if (!pair) return null;
  const [a, b] = pair;
  const inner = whole.slice(a + 1, b - 1);
  const firstRel = firstAbs - (a + 1);
  if (inner.slice(0, firstRel).trim()) return null;
  const spans = scan.segments.map((seg, i) => ({
    start: i === 0 ? firstRel : Math.max(0, origin + seg.start - (a + 1)),
    // 最后一项吃到公式尾：标签后面可能还有 `\{…\}` 之类的内容
    end: i === scan.segments.length - 1 ? inner.length : Math.min(inner.length, origin + seg.end - (a + 1)),
  }));
  return { formulaStart: a, formulaEnd: b, inner, spans };
}

/** **按选项拆分**：把选中那段里的每个选项各拆成一个文字件，落在原框下方依次排开。
 *
 *  选中的那段里第一个选项**之前**的文字（通常是空白）留在原框里；选中的选项从原框删掉。
 *  少于两个选项 ⇒ `null`（调用方提示「没有识别到选项」）。
 */
export function splitTextByOptions(
  model: ICanvasDocModel,
  id: string,
  range: { start: number; end: number },
  /** **选项缩进**：不传＝老口径（原位、继承源框缩进、宽按内容）；传了＝按这一档落到题干正文起点 */
  indent?: IOptionIndentSetting,
): { model: ICanvasDocModel; ids: string[] } | null {
  const el = model.elements.find((e) => e.id === id);
  if (!el || el.kind !== 'text') return null;
  const plain = plainOf(el.text);
  const { start, end } = optionLineRange(plain, range.start, range.end);
  if (end <= start) return null;
  const selectedRaw = slicePlain(el.text, start, end);
  const scan = scanOptions(plainOf(selectedRaw));
  if (scan.hits.length < 2) return null;
  // 只从**第一个选项标签（若在公式里则从公式开头）**开始拆；之前的文字留在原框
  const fsplit = formulaOptionSpans(el, start, scan);
  const { cutAt, spans } = fsplit ? { cutAt: fsplit.formulaStart, spans: fsplit.spans } : optionSpans(el, start, end, scan);
  const right = splitRich(el.text, fsplit ? fsplit.formulaEnd : end);
  const left = splitRich(right.head, cutAt);
  const rest = tidyCutRest(left.head, right.tail);
  const keep = rest.trim().length > 0;
  const cut = left.tail;
  const adj = adjacentStart(model, el, spans.length);
  // **选项块与源框同左缘**：题号之后的正文列用 `indentLeft` 表达，**不把 x 搬到 baseX**。
  //    拆出来的每一件都是独立的流式行；若 x 直接写成 baseX，这一行的左缘就不再是源框的
  //    `el.x`，排版器会把整行贴回版心左缘 —— 与「不拆分」的 paraIndent 对不上（用户 2026-10-19
  //    「不拆分对齐正好，拆分后对齐不正确」）。同左缘 + 左缩进 = 与逐段缩进同一份算式。
  const fontPx = Math.max(1, textSizeOf(el));
  const baseChars = indent ? (optionBaseX(el, plain.slice(0, cutAt)) - el.x) / fontPx : 0;
  let out = keep ? updateEl(model, id, { text: rest, autoH: 'content' } as never) : removeEl(model, id);
  const ids: string[] = [];
  let k = 0;
  for (const seg of spans) {
    const text = fsplit
      ? `$${fsplit.inner.slice(seg.start, seg.end).trim()}$`
      : cleanEmptyTags(slicePlain(cut, seg.start, seg.end)).trim();
    if (!text || text === '$$') continue;
    const f = indent ? optionIndentFields(indent, optionLabelCharsOf(text, textSizeOf(el), el.ls ?? 0)) : undefined;
    // 与 `indentOptionParagraphs` 同一套：正文列 + 这一档自己的量；悬挂继续用 `hang` 表达，
    // 首行偏移继续用 `indent` 表达（`indentFlowOf` 会把两者合成 left / first）。
    const leftCh = f ? baseChars + (f.indentLeft ?? 0) : 0;
    const fields = f
      ? {
          ...(leftCh > 0 ? { indentLeft: Math.round(leftCh * 100) / 100 } : {}),
          ...(f.indent !== undefined ? { indent: f.indent } : {}),
          ...(f.hang !== undefined ? { hang: f.hang } : {}),
        }
      : undefined;
    const piece = optionPiece(
      el,
      text,
      insertionY(model, el, keep, k, adj.step),
      orderAfter(el, k, !keep),
      fields,
      indent ? { x: el.x, w: el.w, autoW: false, base: Math.round(baseChars * 100) / 100 } : undefined,
    );
    out = addEl(out, piece);
    ids.push(piece.id);
    k += 1;
  }
  return ids.length ? { model: out, ids } : null;
}

/** **按选项换行**：把选中那段里每个选项挪到单独一行（选中段以外的文字一个字节不动）。
 *
 *  第一个选项之前的文字留在原位；它不以换行结尾时补一个，让第一个选项从新行开始。
 *  少于一个选项 / 版面没变 ⇒ `null`。
 */
export function lineBreakTextByOptions(
  model: ICanvasDocModel,
  id: string,
  range: { start: number; end: number },
  /** **选项缩进**：换行不新建框，`follow` 只能沿用原框起点；其余档写进这一件的段缩进 */
  indent?: IOptionIndentSetting,
): ICanvasDocModel | null {
  const el = model.elements.find((e) => e.id === id);
  if (!el || el.kind !== 'text') return null;
  const plain = plainOf(el.text);
  const { start, end } = optionLineRange(plain, range.start, range.end);
  if (end <= start) return null;
  const selectedRaw = slicePlain(el.text, start, end);
  const scan = scanOptions(plainOf(selectedRaw));
  if (!scan.hits.length) return null;
  const fsplit = formulaOptionSpans(el, start, scan);
  const { cutAt, spans } = fsplit ? { cutAt: fsplit.formulaStart, spans: fsplit.spans } : optionSpans(el, start, end, scan);
  const prefix = slicePlain(el.text, start, cutAt).replace(/[ \t]+$/, '');
  const cut = slicePlain(el.text, cutAt, end);
  const lines = spans
    .map((s) => (fsplit ? `$${fsplit.inner.slice(s.start, s.end).trim()}$` : cleanEmptyTags(slicePlain(cut, s.start, s.end)).trim()))
    .filter((t) => !!t && t !== '$$');
  if (!lines.length) return null;
  let joined = lines.join('\n');
  if (prefix.trim()) joined = prefix + (prefix.endsWith('\n') ? '' : '\n') + joined;
  const right = splitRich(el.text, fsplit ? fsplit.formulaEnd : end);
  const left = splitRich(right.head, start);
  if (joined === left.tail) return null;
  // 原框首尾的空白行也收掉：选项本身占据整行时，换行后常在框底留下一条空行
  const text = (left.head + joined + right.tail).replace(/^\n+/, '').replace(/\n+$/, '');
  // `follow` 对「同框换行」是个 no-op：框的起点就是题干起点，再改字段会把题干一起缩进去。
  if (!indent || indent.mode === 'follow') return updateEl(model, id, { text, autoH: 'content' } as never);
  const f = optionIndentFields(indent, optionLabelCharsOf(lines[0] ?? '', textSizeOf(el), el.ls ?? 0));
  return updateEl(model, id, {
    text,
    autoH: 'content',
    // 显式写 `undefined`：换档之后旧的缩进键要删掉（「清除用删空字段」那条规矩）
    indentLeft: f.indentLeft,
    indent: f.indent,
    hang: f.hang,
  } as never);
}

/** **选项 → 表格**（用户口径 2026-10-18：「选项转水平表格，按选项转垂直表格」）。
 *
 *  · `row`（水平）：**1 行 × N 列**，每个选项一格；
 *  · `column`（垂直）：**N 行 × 1 列**，每个选项一行。
 *
 *  选中的选项从原框删掉（标签前的文字留下），表格落在原框下方；表格与格里的文字都带
 *  「适应内容」(`autoW/autoH: 'content'`)，否则长选项会被格子的固定尺寸裁掉。
 *  少于两个选项 ⇒ `null`。
 *
 *  `indent` 管**选项块相对题干正文的缩进**（缺省不传＝老口径）。
 *  表格两条路都**两端撑满**：表框仍贴可用区两端，缩进落在**格内文字**上
 *  （格内 child 的 `x/width` + `indentLeft/indent/hang`），所以题目缩进不会把表框挤歪。
 */
export function optionsToTable(
  model: ICanvasDocModel,
  id: string,
  range: { start: number; end: number },
  direction: 'row' | 'column',
  indent?: IOptionIndentSetting,
): { model: ICanvasDocModel; tableId: string } | null {
  const el = model.elements.find((e) => e.id === id);
  if (!el || el.kind !== 'text') return null;
  const plain = plainOf(el.text);
  const { start, end } = optionLineRange(plain, range.start, range.end);
  if (end <= start) return null;
  const selectedRaw = slicePlain(el.text, start, end);
  const scan = scanOptions(plainOf(selectedRaw));
  if (scan.hits.length < 2) return null;
  // 整串选项住在一个公式里时按公式源码下刀（见 `formulaOptionSpans`）
  const fsplit = formulaOptionSpans(el, start, scan);
  const { cutAt, spans } = fsplit ? { cutAt: fsplit.formulaStart, spans: fsplit.spans } : optionSpans(el, start, end, scan);
  const right = splitRich(el.text, fsplit ? fsplit.formulaEnd : end);
  const left = splitRich(right.head, cutAt);
  const rest = tidyCutRest(left.head, right.tail);
  const keep = rest.trim().length > 0;
  const cut = left.tail;
  const texts = spans
    .map((seg) =>
      fsplit
        ? `$${fsplit.inner.slice(seg.start, seg.end).trim()}$`
        : cleanEmptyTags(slicePlain(cut, seg.start, seg.end)).trim(),
    )
    .filter((t) => !!t && t !== '$$');
  if (texts.length < 2) return null;
  const cols = direction === 'row' ? texts.length : 1;
  const pad = TABLE_DEFAULT_PAD;
  // **表框占满它所在那一栏**（`autoW:'span'`）；选项文字从题干正文起点开始
  const colBox = indent ? optionColumnBox(model, el.page, el.x) : { left: el.x, width: el.w };
  const baseX = indent ? optionBaseX(el, plain.slice(0, cutAt)) : el.x;
  // 格内还有一个默认内边距：把它扣掉，第一个格的字才真正落在题干正文起点
  const shift = indent ? Math.max(0, baseX - colBox.left - pad) : 0;
  const tableW = indent ? colBox.width : el.w;
  const colW = tableW / cols;
  // 🔴 **格内文字不能靠 child.x 定位**：格子的流式排版（`layoutBox`）会把子件的 x 收回默认内边距，
  //    写多少都会被抹掉。缩进一律落进 `indentLeft`（与智能识别/统一应用同一条路）。
  const fontPx = Math.max(1, textSizeOf(el));
  const baseIndent = indent ? shift / fontPx : 0;
  const childW = Math.max(20, Math.round(colW - pad * 2));
  const child = (text: string) => {
    const f = indent ? optionIndentFields(indent, optionLabelCharsOf(text, textSizeOf(el), el.ls ?? 0)) : undefined;
    return newElement('text', el.page, pad, pad, {
      w: childW,
      h: 20,
      text,
      // 格里的字也自适应内容：格宽由表定、高由内容长
      autoH: 'content',
      ...(indent
        ? {
            // 「跟题目」那一段是**量出来的**，别按 0.5 字取整（那会让选项偏 3px）；
            // 用户自己填的那一档已经在 `optionIndentFields` 里按 0.5 字取过整了。
            indentLeft: Math.max(0, Math.round((baseIndent + (f?.indentLeft ?? 0)) * 100) / 100),
            // 记住「题干正文列相对格内文字的偏移」：以后改统一缩进时按同一基准加，
            // 选项缩进 0.5 与表格统一缩进 0.5 才会落到同一列（用户 2026-10-19）。
            optionBase: Math.max(0, Math.round(baseIndent * 100) / 100),
            indent: f?.indent,
            hang: f?.hang,
          }
        : {}),
    } as never);
  };
  const grid = direction === 'row' ? [texts.map((t) => newCell([child(t)]))] : texts.map((t) => [newCell([child(t)])]);
  const adj = adjacentStart(model, el, 1);
  const tableY = insertionY(model, el, keep, 0, adj.step);
  const table = newElement('table', el.page, el.x, tableY, {
    // seed 里再写一次 `y`：`newElement` 会把位置取整（相邻键可能是小数）
    y: tableY,
    ...(orderAfter(el, 0, !keep) !== undefined ? { order: orderAfter(el, 0, !keep) } : {}),
    w: tableW,
    h: el.h,
    cols,
    grid,
    // **水平 / 垂直两种表格都是：宽两端撑满、高自适应内容、不要线框**
    //（用户口径 2026-10-18：「转为水平或垂直表格要宽度两端对齐并且高度自适应内容」
    // ＋「而且不要有线框」）。
    autoW: 'span',
    autoH: 'content',
    border: undefined,
  } as never);
  const base = keep ? updateEl(model, id, { text: rest, autoH: 'content' } as never) : removeEl(model, id);
  return {
    model: addEl(base, table),
    tableId: table.id,
  };
}

/** **把多选的元件转成表格**（用户口径 2026-10-19）：水平 = 一件一格一行，垂直 = 一件一行。
 *
 *  · 至少两件；表格不参与（不做嵌套表）。
 *  · 按文档顺序（页 → y → x）填格；表落在**第一件**的位置与层级上。
 *  · 元件原来的绝对坐标/缩进不搬进格子里（格子自己排），只保留文字/公式/图片本身的内容与样式。
 *  · 第一件是文字时，把它的左缩进算进表的位置，让第一格的字仍落在原来的正文列。
 *  · 表宽两端撑满、高随内容、无线框 —— 与「按选项转表格」同一档。
 */
export function selectionToTable(
  model: ICanvasDocModel,
  ids: readonly string[],
  direction: 'row' | 'column',
): { model: ICanvasDocModel; tableId: string } | null {
  const wanted = new Set(ids);
  const els = model.elements.filter((e) => wanted.has(e.id));
  if (els.length < 2 || els.some((e) => e.kind === 'table')) return null;
  const ordered = [...els].sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  const first = ordered[0]!;
  const pad = TABLE_DEFAULT_PAD;
  const maxR = Math.max(...ordered.map((e) => e.x + e.w));
  const firstIndentPx = first.kind === 'text' ? indentFlowOf(first).left * textSizeOf(first) : 0;
  const left = geometryOfPage(model, first.page).margin.left;
  const tableX = Math.round(Math.max(left, Math.min(maxR - 40, first.x + firstIndentPx - pad)));
  const tableW = Math.max(120, Math.round(maxR - tableX));
  const cols = direction === 'row' ? ordered.length : 1;
  const colW = tableW / cols;
  const childW = Math.max(20, Math.round(colW - pad * 2));

  /** 一件元件 → 格内那件：去掉坐标 / 缩进 / 流式档位，内容与样式原样。 */
  const childOf = (el: ICanvasEl): ICanvasEl => {
    const seed = { ...el } as Record<string, unknown>;
    for (const k of ['id', 'page', 'x', 'y', 'w', 'h', 'order', 'autoW', 'autoH', 'wPct', 'indentLeft', 'indent', 'hang', 'indentRight', 'paraIndent', 'optionBase', 'keepTogether']) {
      delete seed[k];
    }
    const h = el.kind === 'image' && el.w > 0 ? (el.h / el.w) * childW : el.h;
    return newElement(el.kind, first.page, pad, pad, {
      ...seed,
      w: childW,
      h: Math.max(12, Math.round(h)),
      ...(el.kind === 'text' ? { autoH: 'content' } : {}),
    } as never);
  };

  const grid =
    direction === 'row'
      ? [ordered.map((el) => newCell([childOf(el)]))]
      : ordered.map((el) => [newCell([childOf(el)])]);
  const tableH =
    direction === 'row'
      ? Math.max(...ordered.map((e) => e.h)) + pad * 2
      : ordered.reduce((a, e) => a + Math.max(20, e.h) + pad * 2, 0);

  let out = model;
  for (const el of ordered) out = removeEl(out, el.id);
  const table = newElement('table', first.page, tableX, first.y, {
    y: first.y,
    ...(first.order !== undefined ? { order: first.order } : {}),
    w: tableW,
    h: Math.max(20, Math.round(tableH)),
    cols,
    grid,
    autoW: 'span',
    autoH: 'content',
    border: undefined,
  } as never);
  return { model: addEl(out, table), tableId: table.id };
}

/** **表格统一缩进**（用户口径 2026-10-19）：把同一档缩进写到表里每一件文字上。
 *
 *  · 只改文字件；公式/图片/嵌套表不动。
 *  · `paraIndent` 一并清掉 —— 逐段覆盖是绝对值，不清的话「统一」会被老覆盖顶掉。
 *  · 返回实际改了几件；表里没有文字 ⇒ `null`（调用方提示）。
 */
export function indentTableCells(
  model: ICanvasDocModel,
  tableId: string,
  setting: IOptionIndentSetting,
): { model: ICanvasDocModel; count: number } | null {
  const table = model.elements.find((e) => e.id === tableId && e.kind === 'table') as ICanvasTableEl | undefined;
  if (!table) return null;
  const kids = flatCellKidsOf(table).filter((p) => p.el.kind === 'text');
  if (!kids.length) return null;
  let out = model;
  for (const p of kids) {
    const el = p.el as ICanvasTextEl;
    const base = tableCellBaseOf(model, table, p);
    const f = optionIndentFields(setting, optionLabelCharsOf(el.text, textSizeOf(el), el.ls ?? 0));
    // 与文字那侧同一套：none 清空；其余档都落在「题干正文列 + N」。
    if (setting.mode === 'none') {
      out = updateEl(out, el.id, { indentLeft: undefined, indent: undefined, hang: undefined, paraIndent: undefined } as never);
      continue;
    }
    const left = base + (f.indentLeft ?? 0);
    out = updateEl(out, el.id, {
      indentLeft: left > 0 ? Math.round(left * 100) / 100 : undefined,
      indent: f.indent,
      hang: f.hang,
      paraIndent: undefined,
      optionBase: base > 0 ? Math.round(base * 100) / 100 : undefined,
    } as never);
  }
  return { model: out, count: kids.length };
}

/** **只缩本框里的选项行**（不拆框）：题干与选项同住一件时，用 `paraIndent` 只改
 *  选项所在的段。返回 `null` = 选项和题干在同一行，逐段缩进分不开（要走拆分）。
 *
 *  用户口径 2026-10-19：「单独选中框设置缩进 2 个字」—— 先试这一条，不动结构。 */
export function indentOptionParagraphs(
  model: ICanvasDocModel,
  id: string,
  setting: IOptionIndentSetting,
): { model: ICanvasDocModel; count: number } | null {
  const el = model.elements.find((e) => e.id === id);
  if (!el || el.kind !== 'text') return null;
  const plain = plainOf(el.text);
  const scan = scanOptions(plain);
  if (scan.hits.length < 2) return null;
  const paraOf = (pos: number) => {
    let n = 0;
    for (let i = 0; i < pos && i < plain.length; i += 1) if (plain[i] === '\n') n += 1;
    return n;
  };
  const firstPara = paraOf(scan.hits[0]!.start);
  // 第一个选项之前（同一段里）还有正文 ⇒ 这一段是题干，不能整段缩
  const lineStart = plain.lastIndexOf('\n', Math.max(0, scan.hits[0]!.start - 1)) + 1;
  if (firstPara === 0 && plain.slice(lineStart, scan.hits[0]!.start).trim()) return null;
  const fontPx = Math.max(1, textSizeOf(el));
  const baseX = optionBaseX(el, plain.slice(0, scan.hits[0]!.start));
  // 🔴 **框里只有选项时**：基准是「这道题的正文列」——优先读拆框时存下的 `optionBase`，
  //    老文件则按同页上方最近的题干反推；这样选项缩进填 0.5，与有题目的框填 0.5 落在同一列。
  const baseChars = firstPara === 0 ? optionBaseCharsOf(model, el) : (baseX - el.x) / fontPx;
  const paraIndent: Record<number, { left?: number; first?: number; right?: number }> = { ...(el.paraIndent ?? {}) };
  const seen = new Set<number>();
  let count = 0;
  let changed = false;
  for (const hit of scan.hits) {
    const para = paraOf(hit.start);
    // 🔴 **别再一刀切 `para === 0 ⇒ 分不开`**：这一段的前提是「第 0 段里第一个选项之前
    //    还有题干」。上面已经判过那种情况了；框里**只有选项**时第 0 段就是第一条选项，
    //    它可以照常缩进（用户 2026-10-19：「文本框里面只有选项时，选项缩进无法使用」）。
    // **不缩进 = 把这一段上的逐段覆盖删掉**，回到原框自己的位置。
    // 写成 `left = baseChars` 的话，原来贴在框左缘的选项仍会被推到正文列 —— 用户报的
    // 「选项缩进后再选不缩进没有恢复原位」就是这个（2026-10-19）。
    if (setting.mode === 'none') {
      if (Object.prototype.hasOwnProperty.call(paraIndent, para)) {
        delete paraIndent[para];
        changed = true;
      }
      if (!seen.has(para)) { seen.add(para); count += 1; }
      continue;
    }
    const labelChars = optionLabelCharsOf(plain.slice(hit.start), fontPx, el.ls ?? 0);
    const f = optionIndentFields(setting, labelChars);
    // 模式自己的量；`hang` / `hangLabel` 的折行靠「left = base + N、first = −N」表达
    let left = baseChars + (f.indentLeft ?? 0);
    let first = f.indent ?? 0;
    if (f.hang) {
      left = baseChars + f.hang;
      first = -f.hang;
    }
    paraIndent[para] = { left: Math.round(left * 100) / 100, first: Math.round(first * 100) / 100 };
    changed = true;
    if (!seen.has(para)) { seen.add(para); count += 1; }
  }
  if (!count) return null;
  if (!changed) return { model, count };
  return {
    model: updateEl(model, id, { paraIndent: Object.keys(paraIndent).length ? paraIndent : undefined } as never),
    count,
  };
}

/* --------------------------- 智能识别 + 统一设置 --------------------------- */

export interface IOptionIndentReport {
  /** 识别到的题目组数 */
  groups: number;
  /** 识别到的选项个数（只算能自动改的） */
  options: number;
  /** 推荐的统一设置 */
  setting: IOptionIndentSetting;
  /** 与推荐值一致的比例（0–1） */
  confidence: number;
  /** 偏离推荐值的选项个数 */
  outliers: number;
  /** 题干与选项同框、没法逐段改的组数（要先拆分 / 转表） */
  skipped: number;
}

interface IOptionMeasure {
  kind: 'text' | 'cell';
  el: ICanvasTextEl;
  table?: ICanvasTableEl;
  /** 格内件相对表格的 x（文字件不用） */
  cellLeft?: number;
  /** 这一项相对**题干正文**的左缩进（字）—— 表格是相对格内默认内边距（按**其余行**的起点量） */
  left: number;
  /** 首行相对其余行的偏移（字）—— 负数＝悬挂，正数＝首行缩进 */
  first: number;
  fontPx: number;
  labelChars: number;
}

interface IOptionGroup {
  qX: number;
  options: IOptionMeasure[];
  skipped?: boolean;
  /** 同框组：题干与选项住在同一件文字里（`skipped` 时用来做批量拆分） */
  source?: ICanvasTextEl;
}

const roundHalf = (n: number) => Math.round(n * 2) / 2;
const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** 把一整份文档里的**题目 / 选项**分组，量出「选项起点相对题干正文」的偏移（单位：字）。 */
function optionGroupsOf(model: ICanvasDocModel): IOptionGroup[] {
  const groups: IOptionGroup[] = [];
  const byPage = new Map<number, ICanvasEl[]>();
  for (const el of model.elements) {
    const list = byPage.get(el.page) ?? [];
    list.push(el);
    byPage.set(el.page, list);
  }
  for (const [, list] of byPage) {
    let question: ICanvasEl | undefined;
    let current: IOptionGroup | null = null;
    for (const el of [...list].sort((a, b) => a.y - b.y || a.x - b.x)) {
      if (el.kind === 'text') {
        const plain = plainOf(el.text);
        const scan = scanOptions(plain);
        if (scan.hits.length >= 2) {
          // 题干与选项同框：逐段缩进这一版不自动改（先拆分 / 转表）
          question = el;
          current = null;
          groups.push({ qX: 0, options: [], skipped: true, source: el });
          continue;
        }
        const info = optionLabelInfoAtStart(plain);
        // 题号（`1.` / `（2）` / `三、`）只会往上走；比当前题号大的数字标签是**下一题**，
        // 不是上一题的选项。没有这一条时，「2. 下列说法…」会被当成第 1 题的一个选项。
        const qNo = question && question.kind === 'text' ? leadingQuestionNo(plainOf((question as ICanvasTextEl).text)) : undefined;
        const nextQuestion =
          !!info && !!question && (info.family === 'num' || info.family === 'cn') && qNo !== undefined && info.order > qNo;
        if (info && question && !nextQuestion) {
          const fontPx = textSizeOf(el);
          const qX = question.kind === 'text'
            ? optionBaseX(question as ICanvasTextEl, plainOf((question as ICanvasTextEl).text))
            : 0;
          if (!current) {
            current = { qX, options: [] };
            groups.push(current);
          }
          const { left, first } = indentFlowOf(el);
          current.options.push({
            kind: 'text',
            el,
            left: (el.x + left * fontPx - qX) / Math.max(1, fontPx),
            first,
            fontPx,
            labelChars: optionLabelCharsOf(plain, fontPx, el.ls ?? 0),
          });
          continue;
        }
        question = el;
        current = null;
        continue;
      }
      if (el.kind === 'table') {
        const kids = flatCellKidsOf(el)
          .filter((p) => p.el.kind === 'text' && !!optionLabelAtStart(plainOf(p.el.text)))
          .sort((a, b) => a.x - b.x || a.y - b.y);
        if (kids.length >= 2) {
          // 表格组的「题干正文起点」与文字组同一把尺子；没有题干时记 0（退回格内相对量）
          const qX = question && question.kind === 'text'
            ? optionBaseX(question as ICanvasTextEl, plainOf((question as ICanvasTextEl).text))
            : 0;
          const g: IOptionGroup = { qX, options: [] };
          for (const p of kids) {
            const child = p.el as ICanvasTextEl;
            const fontPx = textSizeOf(child);
            const { left, first } = indentFlowOf(child);
            const cellLeft = el.x + p.x - child.x;
            // 格内坐标：`child.x` 是相对格子内容区的偏移；扣掉默认内边距才是「缩进」
            g.options.push({
              kind: 'cell',
              el: child,
              table: el,
              cellLeft,
              left: qX > 0
                ? (cellLeft + child.x + left * fontPx - qX) / Math.max(1, fontPx)
                : (child.x - TABLE_DEFAULT_PAD) / Math.max(1, fontPx) + left,
              first,
              fontPx,
              labelChars: optionLabelCharsOf(plainOf(child.text), fontPx, child.ls ?? 0),
            });
          }
          groups.push(g);
          current = g;
        }
        // 表格本身不当题干（题干通常是它上面那一段文字）
      }
    }
  }
  return groups;
}

/** **智能识别全文**：按「选项起点 − 题干正文起点」取中位数，推荐一档缩进。
 *
 *  证据只看**模型里已有的几何**（`x` / 缩进字段 / 表格格内偏移），不依赖 DOM：
 *  打开文件就能算，跑测试也能算。题干与选项同框的组数单独报出来（那要先拆分）。
 */
export function detectOptionIndent(model: ICanvasDocModel): IOptionIndentReport {
  const groups = optionGroupsOf(model);
  const measurable = groups.filter((g) => !g.skipped && g.options.length > 0);
  const skipped = groups.filter((g) => g.skipped).length;
  const rows = measurable.flatMap((g) => g.options.map((o, i) => ({
    left: o.left,
    first: o.first,
    label: o.labelChars,
    // 横向表格的后续格子天然在右边：只拿**第一格**量「相对题干正文的左缩进」，
    // 悬挂/首行则每一格都量（它们在格内是同一件事）。
    leftComparable: o.kind === 'text' || i === 0,
  })));
  if (!rows.length) {
    return { groups: 0, options: 0, setting: DEFAULT_OPTION_INDENT, confidence: 0, outliers: 0, skipped };
  }
  const left = roundHalf(median(rows.filter((r) => r.leftComparable).map((r) => r.left)));
  const first = roundHalf(median(rows.map((r) => r.first)));
  const label = roundHalf(median(rows.map((r) => r.label)));
  // 一致率：缩进与首行偏移都在半字以内（后续格子不比左缩进）
  const matching = rows.filter(
    (r) => Math.abs(r.first - first) <= 0.5 && (!r.leftComparable || Math.abs(r.left - left) <= 0.5),
  ).length;
  const confidence = matching / rows.length;
  let setting: IOptionIndentSetting;
  if (Math.abs(left) < 0.5 && Math.abs(first) < 0.5) {
    setting = { mode: 'follow', chars: 0 };
  } else if (Math.abs(first) < 0.5) {
    // 起点在题干正文左边（或几乎重合）⇒「跟随题目」把它推回正文起点；
    // 只有明显在右边才是「左缩进」。
    setting = left > 0.5 ? { mode: 'left', chars: roundHalf(left) } : { mode: 'follow', chars: 0 };
  } else if (Math.abs(left) < 0.5) {
    if (first < 0) {
      const hang = -first;
      const labelMode = label > 0 && Math.abs(hang - label) <= 0.5;
      setting = labelMode ? { mode: 'hangLabel', chars: label } : { mode: 'hang', chars: Math.max(0.5, hang) };
    } else {
      setting = { mode: 'first', chars: Math.max(0.5, first) };
    }
  } else {
    // 左缩进 + 悬挂/首行同时存在：保住更明显的那个（统一值只留一档）
    setting = Math.abs(first) >= left
      ? first < 0
        ? { mode: 'hang', chars: Math.max(0.5, -first) }
        : { mode: 'first', chars: Math.max(0.5, first) }
      : { mode: 'left', chars: Math.max(0.5, left) };
  }
  return {
    groups: measurable.length,
    options: rows.length,
    setting,
    confidence,
    outliers: rows.length - matching,
    skipped,
  };
}

/** **把识别出的那一档统一应用到全文**：选项框移到题干正文、表格格内文字折进 `indentLeft`。
 *  `splitSkipped` = 连「题干与选项同框」的组一起处理：先按选项把那一组拆成独立框（可撤销），
 *  再套本档缩进。返回新模型与改到的组数。
 *
 *  ⚠️ 同框组默认**跳过**（逐段缩进需要 `paraIndent`）；要一次处理完就传 `splitSkipped: true`。 */
export function applyOptionIndent(
  model: ICanvasDocModel,
  setting: IOptionIndentSetting,
  opts: { splitSkipped?: boolean } = {},
): { model: ICanvasDocModel; groups: number; options: number; splitGroups: number; splitOptions: number } {
  let out = model;
  let splitGroups = 0;
  let splitOptions = 0;
  const splitIds = new Set<string>();
  if (opts.splitSkipped) {
    for (const g of optionGroupsOf(model).filter((x) => x.skipped && x.source)) {
      const el = g.source!;
      const plain = plainOf(el.text);
      const scan = scanOptions(plain);
      if (scan.hits.length < 2) continue;
      const r = splitTextByOptions(
        out,
        el.id,
        { start: scan.hits[0]!.start, end: scan.segments[scan.segments.length - 1]!.end },
        setting,
      );
      if (!r) continue;
      out = r.model;
      splitGroups += 1;
      splitOptions += r.ids.length;
      for (const id of r.ids) splitIds.add(id);
    }
  }
  // 刚拆出来的选项已经按同一档落好位了，别再走一遍（否则 `indentLeft` 会叠第二次）
  const groups = optionGroupsOf(out).filter(
    (g) => !g.skipped && g.options.length > 0 && !g.options.every((o) => splitIds.has(o.el.id)),
  );
  let options = 0;
  type CellPatch = IOptionIndentFields & { x: number; w: number };
  const cellPatch = new Map<string, Map<string, CellPatch>>();
  for (const g of groups) {
    // 表格组：整张表用**同一段**格内偏移（第一格对题干正文，其余格按各自格左缘顺延）
    const firstMeas = g.options[0];
    const tableShift = firstMeas && firstMeas.kind === 'cell' && firstMeas.cellLeft !== undefined
      ? Math.max(0, Math.round(
          (g.qX > 0
            ? Math.max(0, (g.qX - (firstMeas.cellLeft + TABLE_DEFAULT_PAD)) / Math.max(1, firstMeas.fontPx))
            : Math.max(0, (firstMeas.el.x - TABLE_DEFAULT_PAD) / Math.max(1, firstMeas.fontPx))) * 100,
        ) / 100)
      : 0;
    for (const o of g.options) {
      const f = optionIndentFields(setting, o.labelChars);
      options += 1;
      if (o.kind === 'text') {
        // 文字件：**框移到题干正文起点**，缩进只放本档自己的那一段。
        // ⚠️ 不能只加 `indentLeft`：存量选项框的 `x` 已经带着一段缩进，再加一次就双倍了。
        const x = g.qX > 0 ? Math.round(g.qX * 100) / 100 : o.el.x;
        out = updateEl(out, o.el.id, {
          ...(x !== o.el.x ? { x } : {}),
          indentLeft: f.indentLeft,
          indent: f.indent,
          hang: f.hang,
        } as never);
      } else if (o.table) {
        // 表格：格内坐标**归一到默认内边距**，表格那一段偏移折进 `indentLeft`
        //（这样 `hangLabel` / `hang` 的折行位置才有地方落）。
        const patch: CellPatch = {
          indentLeft: Math.max(0, Math.round((tableShift + (f.indentLeft ?? 0)) * 100) / 100),
          indent: f.indent,
          hang: f.hang,
          x: TABLE_DEFAULT_PAD,
          w: Math.max(20, o.el.w + (o.el.x - TABLE_DEFAULT_PAD)),
        };
        const byChild = cellPatch.get(o.table.id) ?? new Map<string, CellPatch>();
        byChild.set(o.el.id, patch);
        cellPatch.set(o.table.id, byChild);
      }
    }
  }
  for (const [tableId, byChild] of cellPatch) {
    const table = out.elements.find((e) => e.id === tableId) as ICanvasTableEl | undefined;
    if (!table) continue;
    const grid = table.grid.map((row) =>
      row?.map((cell) =>
        cell
          ? {
              ...cell,
              children: cell.children.map((k) => {
                const patch = byChild.get(k.id);
                return patch ? ({ ...k, ...patch } as ICanvasEl) : k;
              }),
            }
          : cell,
      ),
    );
    out = updateEl(out, tableId, { grid } as never);
  }
  return { model: out, groups: groups.length, options, splitGroups, splitOptions };
}
