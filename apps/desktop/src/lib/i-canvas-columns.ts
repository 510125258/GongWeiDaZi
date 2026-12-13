/** **识别出来的版面分栏**（用户口径 2026-10-18：「试卷有单栏和多栏……用智能识别方法版面数据，
 *  把各栏的放入各栏中……还包含跨栏的内容」）。
 *
 *  这一层只做**从矩形推栏位**这一件纯计算：给它一页上每一块的 `x/y/w/h`（识别 bbox），
 *  它还回：
 *  · 有几栏、栏间空档多宽；
 *  · 每一块属于第几栏（`columns[i]`，`-1` = 跨栏）；
 *  · 每一栏**实际文字起点**（`regionLefts`，导入时拿它把块平移到模型那一栏）。
 *
 *  ## 怎么判
 *
 *  **按横向覆盖**：把版心横向切成若干细条，每一条上量「这一页的块在纵向覆盖了多少」。
 *  两栏卷的栏间空档（gutter）在纵向只被少数通栏件（标题/大表）压到，覆盖率远低于两边；
 *  单栏卷的正文每一行都横穿整版心，覆盖率是平的。判据取**相对阈值**（与这一页自己的
 *  90 分位比），所以稀疏页/短页不会因为「整页覆盖率都低」被误判成多栏。
 *
 *  ## 保守在哪
 *
 *  · 候选空档必须**两侧都有至少 2 块**、且两侧都够宽（≥ 版心 12%）—— 一栏里一块大图
 *    留下的空白不会被当成 gutter；
 *  · 三栏要求每条空档两侧各至少 3 块（两栏卷不会被一个偶然空档劈成三栏）；
 *  · **跨栏件**只认「够宽（≥ 80% 版心）或横跨 gutter 中心」这两种；正文长块顶到栏右缘
 *    不会被当成跨栏。
 */
import { MAX_COLS, columnsOf, type ICanvasColumnSpec } from './i-canvas-geometry';
import type { ICanvasDocModel, ICanvasEl } from './i-canvas-model';

export interface ICanvasColumnRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ICanvasColumnDetection {
  /** 1 = 不分栏（`spanning` 全 false） */
  count: number;
  /** 栏间空档宽（count = 1 时是 0） */
  gap: number;
  /** 每一块属于第几栏；`-1` = 跨栏件 */
  columns: number[];
  /** 每一块是不是跨栏件（`columns[i] === -1` 的同一件事，单独给一份好读） */
  spanning: boolean[];
  /** 每一栏里**实际文字起点**（页面坐标；导入时按它平移） */
  regionLefts: number[];
  /** 每一栏的**宽度**（两个 gutter 之间的那段；导入时按最宽那一栏定模型栏宽） */
  regionWidths: number[];
  /** 每一栏的左右边界（页面坐标）—— 对齐要在**这一栏里**判，不能拿整版心判 */
  regionBounds: [number, number][];
}

interface Gap {
  start: number;
  end: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const a = [...xs].sort((p, q) => p - q);
  return a[Math.floor((a.length - 1) / 2)];
};

/** 一串纵向区间的**并集长度**（同一 x 上多块叠着只算一次）。 */
function unionLen(intervals: { a: number; b: number }[]): number {
  if (intervals.length <= 1) return intervals.reduce((s, i) => s + Math.max(0, i.b - i.a), 0);
  const sorted = [...intervals].sort((p, q) => p.a - q.a);
  let total = 0;
  let a = sorted[0].a;
  let b = sorted[0].b;
  for (let i = 1; i < sorted.length; i += 1) {
    const it = sorted[i];
    if (it.a <= b) b = Math.max(b, it.b);
    else {
      total += b - a;
      a = it.a;
      b = it.b;
    }
  }
  return total + (b - a);
}

/** **阅读序**（用户口径 2026-10-18：「不管几栏，先把顺序排好就会自动流动」）。
 *
 *  返回与 `rects` 同长的 `order` 值：**小 = 先读**。多栏时是**先竖后横**的读法
 *  （第 1 栏从上到下，再第 2 栏从上到下）；跨栏件按它的 y 把内容切成段，段内仍按栏读。
 *  这个顺序与目标纸张/栏数无关 —— 排版器之后把它流进几栏都行。
 */
export function readingOrderOf(
  rects: readonly ICanvasColumnRect[],
  columns: readonly number[],
  spanning: readonly boolean[],
  count: number,
): number[] {
  const n = rects.length;
  const idx = Array.from({ length: n }, (_, i) => i);
  const colOf = (i: number): number => {
    const c = columns[i];
    return count > 1 && c >= 0 && c < count ? c : 0;
  };
  /** 一栏之内：**先按纵向行带分组**（y 压得上的算同一行），行内再从左到右。
   *  不这么做的话「右边那张图」会因为 y 略高被排到它左边那道题的前面 —— 读起来就是
   *  「图片跑到题目上面」。 */
  const ordered = (items: number[]): number[] => {
    const out: number[] = [];
    for (let c = 0; c < Math.max(1, count); c += 1) {
      const list = items.filter((i) => colOf(i) === c).sort((a, b) => rects[a].y - rects[b].y || rects[a].x - rects[b].x);
      let band: number[] = [];
      let bottom = Number.NEGATIVE_INFINITY;
      const flush = () => {
        band.sort((a, b) => rects[a].x - rects[b].x || rects[a].y - rects[b].y);
        out.push(...band);
      };
      for (const i of list) {
        if (!band.length || rects[i].y < bottom) {
          band.push(i);
          bottom = Math.max(bottom, rects[i].y + rects[i].h);
        } else {
          flush();
          band = [i];
          bottom = rects[i].y + rects[i].h;
        }
      }
      flush();
    }
    return out;
  };
  const out: number[] = [];
  if (count <= 1 || !spanning.some(Boolean)) {
    out.push(...ordered(idx));
  } else {
    // 跨栏件把整页切成几段：段内按「先栏后行」，跨栏件按自己的 y 插在段之间
    const spans = idx.filter((i) => spanning[i]).sort((a, b) => rects[a].y - rects[b].y || rects[a].x - rects[b].x);
    let fromY = Number.NEGATIVE_INFINITY;
    for (const sp of spans) {
      const sec = idx.filter((i) => !spanning[i] && rects[i].y >= fromY && rects[i].y < rects[sp].y);
      out.push(...ordered(sec), sp);
      fromY = rects[sp].y;
    }
    out.push(...ordered(idx.filter((i) => !spanning[i] && rects[i].y >= fromY)));
  }
  const ranks = new Array<number>(n);
  out.forEach((i, rank) => {
    ranks[i] = rank;
  });
  return ranks;
}

/** 从识别块矩形推分栏。`rects` 的顺序会被 `columns` / `spanning` 原样对应。 */
export function detectColumns(
  rects: readonly ICanvasColumnRect[],
  opts: { left: number; contentW: number; top: number; contentH: number },
): ICanvasColumnDetection {
  const { left, contentW, top, contentH } = opts;
  const right = left + contentW;
  const single: ICanvasColumnDetection = {
    count: 1,
    gap: 0,
    columns: rects.map(() => 0),
    spanning: rects.map(() => false),
    regionLefts: [left],
    regionWidths: [contentW],
    regionBounds: [[left, right]],
  };
  if (rects.length < 4 || !(contentW > 0) || !(contentH > 0)) return single;

  // **只用窄块**判栏：通栏件（标题/大表）不属于任何一栏，它们只用来判跨栏。
  // 65% 是「两栏里最宽那一栏」的余量（两栏约 48%、三栏约 30%）—— 再宽就当作通栏件剔掉。
  const narrow = contentW * 0.65;
  const centers = rects.filter((r) => r.w < narrow).map((r) => r.x + r.w / 2);
  const bins = clamp(Math.round(contentW / 3), 80, 600);
  const binW = contentW / bins;
  const intervals: { a: number; b: number }[][] = Array.from({ length: bins }, () => []);

  for (const r of rects) {
    // **通栏件不参与 gutter 判定**：它们本来就横穿所有栏，会把 gutter 的覆盖率抬起来
    // （试卷上半页的标题/注意事项常常就是一大段通栏文字 —— 不剔掉的话两栏永远判不出来）。
    if (r.w >= narrow) continue;
    const x0 = Math.max(r.x, left);
    const x1 = Math.min(r.x + r.w, right);
    const y0 = Math.max(r.y, top);
    const y1 = Math.min(r.y + r.h, top + contentH);
    if (x1 - x0 < 1 || y1 - y0 < 1) continue;
    const i0 = clamp(Math.floor((x0 - left) / binW), 0, bins - 1);
    const i1 = clamp(Math.ceil((x1 - left) / binW) - 1, 0, bins - 1);
    for (let i = i0; i <= i1; i += 1) intervals[i].push({ a: y0 - top, b: y1 - top });
  }

  const coverage = intervals.map((list) => unionLen(list) / contentH);
  const p90 = [...coverage].sort((a, b) => a - b)[Math.floor((coverage.length - 1) * 0.9)] ?? 0;
  // 相对阈值：整页都稀疏时（p90 很小）不把「哪里都低」当成 gutter
  const threshold = Math.max(0.04, Math.min(0.35, p90 * 0.4));
  /** 这一条 x 被**多少纵向内容横穿**（含通栏件）—— 单栏页的正文会横穿整页，
   *  而真正的 gutter 只被标题/大表横穿一小段。用来挡「一栏页里一排小图标」那种假 gutter。 */
  const crossRatio = (x: number): number => {
    const list: { a: number; b: number }[] = [];
    for (const r of rects) {
      if (!(r.x < x && r.x + r.w > x)) continue;
      const y0 = Math.max(r.y, top);
      const y1 = Math.min(r.y + r.h, top + contentH);
      if (y1 - y0 >= 1) list.push({ a: y0 - top, b: y1 - top });
    }
    return unionLen(list) / contentH;
  };

  const runs: { start: number; end: number }[] = [];
  let at = -1;
  for (let i = 0; i < bins; i += 1) {
    const low = coverage[i] <= threshold;
    if (low && at < 0) at = i;
    if (!low && at >= 0) {
      runs.push({ start: at, end: i - 1 });
      at = -1;
    }
  }
  if (at >= 0) runs.push({ start: at, end: bins - 1 });

  const minGap = Math.max(10, contentW * 0.02);
  const maxGap = contentW * 0.28;
  const candidates: { gap: Gap; score: number }[] = [];
  for (const run of runs) {
    // 贴着版心左右缘的「空」不算 gutter（那是这一页右边/左边没写满）
    if (run.start <= 0 || run.end >= bins - 1) continue;
    const start = left + run.start * binW;
    const end = left + (run.end + 1) * binW;
    const width = end - start;
    if (width < minGap || width > maxGap) continue;
    // 被大半页内容横穿 ⇒ 这是单栏页的中间，不是 gutter（一排小图标留下的空档也挡在这条）
    if (crossRatio((start + end) / 2) >= 0.5) continue;
    const leftCount = centers.filter((c) => c < start).length;
    const rightCount = centers.filter((c) => c > end).length;
    if (leftCount < 3 || rightCount < 3) continue;
    // 两侧都得够宽 —— 一栏内部的大图/空白不会把一栏劈成两栏
    if (start - left < contentW * 0.12 || right - end < contentW * 0.12) continue;
    candidates.push({ gap: { start, end }, score: width * Math.min(leftCount, rightCount) });
  }
  if (!candidates.length) return single;

  const regionsOf = (gaps: Gap[]): [number, number][] => {
    const out: [number, number][] = [];
    let from = left;
    for (const g of gaps) {
      out.push([from, g.start]);
      from = g.end;
    }
    out.push([from, right]);
    return out;
  };
  const countIn = (a: number, b: number) => centers.filter((c) => c >= a && c <= b).length;
  const valid = (gaps: Gap[], perRegion: number): boolean => {
    const regions = regionsOf(gaps);
    if (regions.length !== gaps.length + 1) return false;
    return regions.every(([a, b]) => b - a >= contentW * 0.1 && countIn(a, b) >= perRegion);
  };

  // 先试三栏（两条空档）：每条空档两侧各至少 3 块才认 —— 两栏卷不会被一个偶然空档劈成三栏
  const sorted = [...candidates].sort((a, b) => b.score - a.score).slice(0, 8);
  let chosen: Gap[] = [];
  let bestScore = -1;
  if (MAX_COLS >= 3) {
    for (let i = 0; i < sorted.length; i += 1) {
      for (let j = i + 1; j < sorted.length; j += 1) {
        const a = sorted[i].gap;
        const b = sorted[j].gap;
        if (!(a.end <= b.start || b.end <= a.start)) continue;
        const gaps = [a, b].sort((p, q) => p.start - q.start);
        if (!valid(gaps, 3)) continue;
        const score = sorted[i].score + sorted[j].score;
        if (score > bestScore) {
          bestScore = score;
          chosen = gaps;
        }
      }
    }
  }
  // 两栏：一条空档，每侧至少 3 块（与候选那条同一个门槛）
  if (!chosen.length) {
    const g = sorted.map((c) => c.gap).find((x) => valid([x], 3));
    if (!g) return single;
    chosen = [g];
  }

  const count = chosen.length + 1;
  const gap = Math.round(clamp(chosen.reduce((s, g) => s + (g.end - g.start), 0) / chosen.length, 8, contentW * 0.2));
  const bounds = regionsOf(chosen);
  const regionWidths = bounds.map(([a, b]) => b - a);
  const regionLefts = bounds.map(([a, b]) => {
    const xs = rects.filter((r) => r.x + r.w / 2 >= a && r.x + r.w / 2 <= b).map((r) => r.x);
    return Math.round(xs.length ? median(xs) : a);
  });
  const wide = contentW * 0.8;
  const columns = rects.map((r) => {
    const c = r.x + r.w / 2;
    // **跨栏**＝真的横穿 gutter 中心（两侧各要越过 10% 的 gutter 宽）—— 只是右边贴着
    // gutter 起点的窄件仍算它自己那一栏，不能因为「压到 gutter 一个像素」就判成通栏。
    const crosses = chosen.some((g) => {
      const mid = (g.start + g.end) / 2;
      const edge = (g.end - g.start) * 0.1;
      return r.x < mid - edge && r.x + r.w > mid + edge;
    });
    if (r.w >= wide || crosses) return -1;
    const idx = bounds.findIndex(([a, b]) => c >= a && c <= b);
    return idx >= 0 ? idx : 0;
  });
  return {
    count,
    gap,
    columns,
    spanning: columns.map((c) => c < 0),
    regionLefts,
    regionWidths,
    regionBounds: bounds,
  };
}

/** **旧识别件的跨栏纠正**（用户口径 2026-10-19：「这行识别成了跨栏」）：
 *  上一版导入会把「bbox 横穿 gutter」的普通正文也标 `spanning` —— 在页面上整行被拉成通栏。
 *  打开 `colFit` 文件时把**非居中**的文字跨栏去掉（表格/图片不动；居中的标题/页脚保留）。
 *
 *  ⚠️ 只处理 `colFit`（识别导入）的模型；手工文档一个字节不动。
 */
export function relaxTextSpanning(model: ICanvasDocModel): ICanvasDocModel {
  if (model.setup?.colFit !== true) return model;
  let changed = false;
  const elements = model.elements.map((el) => {
    if (el.kind !== 'text' || el.spanning !== true || el.align === 'center') return el;
    changed = true;
    const { spanning: _span, ...rest } = el;
    return rest as typeof el;
  });
  return changed ? { ...model, elements } : model;
}

/** **按当前版面重算这一页的 `order`**（用户口径 2026-10-19：「留 order，拖拽实时更新」）。
 *
 *  · 换纸张 / 改栏数：`order` 不变，排版器把同一份顺序流进新格子；
 *  · 手动拖动松手：用拖完的 `x/y` 重新算这一页的阅读序（先栏 → 行带 → 左到右），写回 `order`；
 *  · `onlyIfMissing`：打开旧文件时只给**没有 order** 的页面补一份，已有导入顺序不覆盖。
 *
 *  只处理页面级、未钉住的件；表格/图片与跨栏件照旧参与排序。
 *  **没变就返回同一个对象**。
 */
export function reorderPageFromGeometry(
  model: ICanvasDocModel,
  page: number,
  opts: { onlyIfMissing?: boolean } = {},
): ICanvasDocModel {
  const els = model.elements.filter((e) => e.page === page && !e.pinned);
  if (!els.length) return model;
  if (opts.onlyIfMissing && els.every((e) => e.order !== undefined)) return model;
  const own = model.pageSetups?.[page];
  const setup = own ? { ...model.setup, ...own } : model.setup;
  const cols = columnsOf(setup, page);
  const count = cols?.count ?? 1;
  const colOfX = (x: number): number => {
    if (!cols) return 0;
    const pitch = cols.colW + cols.gap;
    return Math.max(0, Math.min(cols.count - 1, Math.floor((x - cols.left + cols.gap / 2) / pitch)));
  };
  const rects = els.map((e) => ({ x: e.x, y: e.y, w: e.w, h: e.h }));
  const spanning = els.map((e) => e.spanning === true);
  const columns = els.map((e, i) => (spanning[i] ? -1 : colOfX(e.x)));
  const ranks = readingOrderOf(rects, columns, spanning, count);
  const rankOf = new Map(els.map((e, i) => [e.id, ranks[i]]));
  let changed = false;
  const elements = model.elements.map((e) => {
    const r = rankOf.get(e.id);
    if (r === undefined || e.order === r) return e;
    changed = true;
    return { ...e, order: r };
  });
  return changed ? { ...model, elements } : model;
}

/* ------------------------------------------------------------------ *
 * 拖动排序：按「指针落在现有序列表的哪一位」插进去
 *
 * 2026-10-19 用户口径：「ick 拖拽排序很难放到想要的位置」。病根不是对齐，
 * 而是松手后拿**最终 x/y 重算整页阅读序**（`reorderPageFromGeometry`）：
 *  · 被拖那件的高度/行带一变，同页别的件也可能被重新排名；
 *  · 用户看到的是幽灵位置，最终落在哪一位取决于几何读数，不可预期。
 * 这里改成：拖动中按**指针**算出「插到现有序列表的第几位」，画一条插入线；
 * 松手只把被拖那件插进去，**其它件的相对次序一个不动**。
 * ------------------------------------------------------------------ */

/** 页面级元素按现有阅读序排；没有 order 的按（栏、y、x）推（与 `flowSequence` 同一口径）。 */
function orderedPageEls(els: readonly ICanvasEl[], cols: ICanvasColumnSpec | null): ICanvasEl[] {
  const colOf = (e: ICanvasEl): number => {
    if (e.spanning === true || !cols) return cols ? -1 : 0;
    const pitch = cols.colW + cols.gap;
    return Math.max(0, Math.min(cols.count - 1, Math.floor((e.x - cols.left + cols.gap / 2) / pitch)));
  };
  return [...els].sort((a, b) => {
    const ao = typeof a.order === 'number' ? a.order : Number.MAX_SAFE_INTEGER;
    const bo = typeof b.order === 'number' ? b.order : Number.MAX_SAFE_INTEGER;
    return ao - bo || colOf(a) - colOf(b) || a.y - b.y || a.x - b.x;
  });
}

export interface IFlowInsertSlot {
  /** 插到「除被拖件之外的页面元素」序列里的第几位 */
  index: number;
  /** 插入线（页内坐标；画在目标栏里） */
  x: number;
  y: number;
  w: number;
}

/** 指针落在现有序列表的哪一位。只给画布拖动用：调用方负责只传**页面级、未钉住**的件。 */
export function flowInsertTarget(
  els: readonly ICanvasEl[],
  cols: ICanvasColumnSpec | null,
  content: { left: number; top: number; width: number; height: number },
  pt: { x: number; y: number },
  excludeId: string,
): IFlowInsertSlot | null {
  const candidates = orderedPageEls(els.filter((e) => e.id !== excludeId), cols);
  const col = cols
    ? Math.max(0, Math.min(cols.count - 1, Math.floor((pt.x - cols.left + cols.gap / 2) / (cols.colW + cols.gap))))
    : 0;
  const colLeft = cols ? cols.left + col * (cols.colW + cols.gap) : content.left;
  const colW = cols ? cols.colW : content.width;
  const colOf = (e: ICanvasEl): number => {
    if (e.spanning === true || !cols) return cols ? -1 : 0;
    const pitch = cols.colW + cols.gap;
    return Math.max(0, Math.min(cols.count - 1, Math.floor((e.x - cols.left + cols.gap / 2) / pitch)));
  };

  let index = candidates.length;
  for (let i = 0; i < candidates.length; i += 1) {
    const e = candidates[i];
    const ec = colOf(e);
    // 目标栏内：越过前一件的中心才往后插；跨栏件按自己的中心
    if (ec === col && pt.y < e.y + e.h / 2) { index = i; break; }
    if (ec > col) { index = i; break; }
    if (e.spanning === true && pt.y < e.y + e.h / 2) { index = i; break; }
  }

  const at = candidates[index];
  let lineY: number;
  if (at && (colOf(at) === col || at.spanning === true)) {
    lineY = at.y;
  } else {
    let bottom = content.top;
    for (const e of candidates) if (colOf(e) === col) bottom = Math.max(bottom, e.y + e.h);
    lineY = bottom;
  }
  lineY = Math.max(content.top, Math.min(content.top + content.height, lineY));
  const spanningLine = at?.spanning === true;
  return {
    index,
    x: spanningLine || !cols ? content.left : colLeft,
    y: lineY,
    w: spanningLine || !cols ? content.width : colW,
  };
}

/** 松手：只把被拖件插到现有序列表的第 `index` 位；其它件的相对次序保持不变。
 *  `index` 来自同一组候选（`flowInsertTarget`），两处用的是同一个 `orderedPageEls`。 */
export function reorderPageAt(
  model: ICanvasDocModel,
  page: number,
  movedId: string,
  index: number,
  /** 只在这些 id 里排（与 `flowInsertTarget` 的候选同一份；缺省＝这一页全部未钉住的件） */
  ids?: ReadonlySet<string>,
): ICanvasDocModel {
  const els = model.elements.filter((e) => e.page === page && !e.pinned && (!ids || ids.has(e.id)));
  const moved = els.find((e) => e.id === movedId);
  if (!moved) return model;
  const own = model.pageSetups?.[page];
  const setup = own ? { ...model.setup, ...own } : model.setup;
  const cols = columnsOf(setup, page);
  const others = orderedPageEls(els.filter((e) => e.id !== movedId), cols);
  const seq = [...others];
  seq.splice(Math.max(0, Math.min(index, seq.length)), 0, moved);
  const rank = new Map(seq.map((e, i) => [e.id, i]));
  let changed = false;
  const elements = model.elements.map((e) => {
    const r = rank.get(e.id);
    if (r === undefined || e.order === r) return e;
    changed = true;
    return { ...e, order: r };
  });
  return changed ? { ...model, elements } : model;
}
