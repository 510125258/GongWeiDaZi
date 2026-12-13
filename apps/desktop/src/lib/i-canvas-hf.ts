/** **页眉 / 页脚**：按**栏**分槽的一段段可拼公式的小字。
 *
 *  用户口径（2026-10-08）：「添加页眉页脚和页码支持（不是当前的页码组件），要支持单栏/多栏，
 *  同一页面显示左右两个页码等常见的页码情形，而且要支持页码公式拼接的形式，页眉要支持这些
 *  不同分栏和需求场景，就是要灵活多变」。
 *
 *  ## 为什么是「按栏分槽」而不是一个字符串
 *
 *  试卷最常见的两种页码长这样：
 *  · **单栏**：页脚正中一个「第 3 页 / 共 8 页」
 *  · **两栏**：**同一张纸上两个页码** —— 左边那栏底下「第 5 页」、右边那栏底下「第 6 页」
 *    （因为两栏卷的「页」在读者眼里是**栏**）
 *  所以页眉页脚不是一句话，而是**每一栏一个槽**：`slots.length === 1` 就是整幅居中那一种，
 *  `slots.length === 栏数` 就是每栏各一个。**空槽 = 这一栏不画**。
 *
 *  ## 公式（占位符）
 *
 *  槽里的文字可以拼这几个占位符（认不出来的原样留着，绝不吞）：
 *  ## 页码口径：**就是「内容单元」的号**（统一方案）
 *
 *  分栏卷里「一页」在读者眼里是**一栏**（左边第 5 页、右边第 6 页）—— 所以：
 *  · **`{page}` / `{pages}`** —— 这一**单元**的页码 / 全部单元数。**单元 = 栏**（分栏时）
 *    或**页**（单栏时），按阅读顺序**跨页连续**编号。单栏卷上它与物理页号**一模一样**。
 *  · **`{colPage}` / `{colPages}`** —— **同义**（老写法，兼容保留）
 *  · **`{sheet}` / `{sheets}`** —— **物理纸**的页号 / 总纸数（要打「第 3 张纸」那种才用它）
 *  · `{col}` / `{cols}` —— 这一栏的序号 / 本页共几栏（**版面上的**栏，与页码无关）
 *  · `{title}` —— 文件名（渲染时由调用方带进来）
 *
 *  🔴 **为什么要有这一条**：以前 `{page}` 数物理纸、`{colPage}` 数栏 —— 两套页码并存，
 *  而面板上最自然的那颗常用（「第 {page} 页」）用的是前者 ⇒ 两栏卷里**同一张纸上两个槽
 *  印出同一个号**，读者按栏数出来的「共几页」又跟它差一倍。各页栏数还不一样时更乱。
 *
 *  ## 它不是元素
 *
 *  页眉页脚**不进模型元素表**：它是**页面设置**的一部分（跟随 `setup` / `pageSetups` —— 于是
 *  「每页默认和前一页一样、可以单独设」这条对它同样成立，改动面板里那一段就行）。
 *  渲染上它跟正文一起画进那张纸（所见即所得），但**没有 `data-el-id`** —— 点不中、拖不动，
 *  它不是元素，是版式。 */

import { geometryOfPage } from './i-canvas-doc';
import type { ICanvasBgImage, ICanvasPageGeometry, ICanvasHeaderFooter } from './i-canvas-geometry';
import type { ICanvasDocModel } from './i-canvas-model';
import { setupOfPage } from './i-canvas-doc';
import { columnsOf } from './i-canvas-geometry';
import { charEm } from './i-canvas-text-flow';
import type { ICanvasAlign, ICanvasTextTier } from './i-canvas-model';
import { I_CANVAS_FONT_PX } from './i-canvas-model';
import type { ICanvasColumnSpec } from './i-canvas-geometry';
// 行内富文本那一套（白名单重建 / 扁平↔段落 / →runs）已提到 `i-canvas-rich.ts`，
// **文字元素与页眉页脚共用一份**。这里只转发 —— 调用点、spec、docx 出口一个都不用改。
import { richHtml as hfRichHtml, richLinesOf as hfLinesOf } from './i-canvas-rich';

/** 缺省离版心的距离（px @96dpi）。比一行字略多一点，看得出是页眉不是正文 */
export const DEFAULT_HF_OFFSET = 14;

/** 页眉页脚能用的**字体**（键 → 界面上的名字 + CSS 字体栈 + Word 里的字体名）。
 *  🔴 存的是**键**：导出到 Word 要的是中文字体名（`w:rFonts w:eastAsia="宋体"`），
 *  而网页那边要的是字体栈 —— 两边各按各的映射取，别把 CSS 字符串塞进模型。 */
export const I_CANVAS_HF_FONTS: readonly { key: string; label: string; css: string; docx: string }[] = [
  // 🔴 **字体栈里只能用单引号**：这段 CSS 要塞进 HTML 的 `style="…"`（双引号）里 ——
  //    栈里再来一对双引号就把属性**当场截断**，后面的 `text-align` / `color` 全丢，
  //    症状是「字号生效了、字体和颜色都没生效」（真机逮到过：`font-family` 那一项之后整条样式作废）。
  { key: 'song', label: '宋体', css: "'SimSun','宋体',serif", docx: '宋体' },
  { key: 'hei', label: '黑体', css: "'SimHei','黑体',sans-serif", docx: '黑体' },
  { key: 'kai', label: '楷体', css: "'KaiTi','楷体',serif", docx: '楷体' },
  { key: 'fang', label: '仿宋', css: "'FangSong','仿宋',serif", docx: '仿宋' },
  { key: 'yahei', label: '微软雅黑', css: "'Microsoft YaHei','微软雅黑',sans-serif", docx: '微软雅黑' },
];

/** 字体键 → CSS 字体栈（认不出的键原样不吃，回落默认） */
export function hfFontCss(key: string | undefined): string | undefined {
  return I_CANVAS_HF_FONTS.find((f) => f.key === key)?.css;
}
/** 字体键 → Word 里的字体名（导出用） */
export function hfFontDocx(key: string | undefined): string | undefined {
  return I_CANVAS_HF_FONTS.find((f) => f.key === key)?.docx;
}

/** 页眉页脚能选的**字号**（px）。就是那几个常用档，不放开成任意数：一行小字不该出现 13.5 这种 */
export const I_CANVAS_HF_SIZES: readonly number[] = [10, 12, 14, 16, 18, 21, 24, 28, 36];

/** 页眉页脚能选的**颜色**（前几个是正文常用的黑灰，后面几个是印刷里真会用的强调色） */
export const I_CANVAS_HF_COLORS: readonly string[] = ['#333333', '#000000', '#8c8c8c', '#c00000', '#d46b08', '#1677ff', '#1f7a3d'];

/** 一个槽**实际用的字号**（px）：`size` 优先，没给才看档位 */
export function hfSizeOf(slot: { size?: number; tier?: ICanvasTextTier } | null | undefined, blockTier?: ICanvasTextTier): number {
  const t = slot?.tier ?? blockTier ?? 'note';
  const base = I_CANVAS_FONT_PX[t] ?? I_CANVAS_FONT_PX.note;
  const n = Number(slot?.size);
  return Number.isFinite(n) && n > 0 ? Math.min(120, Math.round(n)) : base;
}

/** 离纸边的**最小**留白（px）：页眉写得太高会贴到纸边、甚至跑到纸外 */
const MIN_PAPER_PAD = 6;

/** 认识的占位符（界面上给按钮用） */
export const HF_PLACEHOLDERS = ['page', 'pages', 'col', 'cols', 'colPage', 'colPages', 'sheet', 'sheets', 'title'] as const;

/** 对齐那三档在界面上的字（**一个字的按钮**：槽多了才排得下，又比图标认得出来）。 */
export function alignLabelOf(align: ICanvasAlign | undefined): string {
  return align === 'left' ? '左' : align === 'right' ? '右' : '中';
}

/** **默认页脚**：整幅居中的「第 N 页 / 共 N 页」。
 *
 *  用户口径：「**默认自动填充分页**，用户可以手动清空分页」—— 一份没配过页脚的文档照样有页码；
 *  用户不想要哪一页，把那页的槽清掉就是了（清掉之后**槽位还在**，所以不会被默认再顶回来）。 */
export const DEFAULT_HF_FOOTER: ICanvasHeaderFooter = { slots: [{ text: '第 {page} 页 / 共 {pages} 页' }] };

/** **这一页实际要画的页脚**：没配过就给默认那一条（见上）。 */
export function footerOfPage(model: ICanvasDocModel, page: number): ICanvasHeaderFooter {
  return setupOfPage(model, page).footer ?? DEFAULT_HF_FOOTER;
}

/** 一页最多几个槽 = `min(本页栏数, 页脚槽位数)`（超出的槽不画，与渲染同一条规矩）。
 *  ⚠️ **通栏的页脚一页只算一个槽** —— 编号数的是「画出来的那几条」，不是模型里存了几个槽；
 *  这里要是不跟着 `span` 走，就会「画一条、按两条编号」，页码整篇对不上。 */
function slotsPerPage(model: ICanvasDocModel, page: number): number {
  const st = setupOfPage(model, page);
  const cols = st.flow ? (columnsOf(st, page)?.count ?? 1) : 1;
  const hf = footerOfPage(model, page);
  const count = (hf.slots ?? []).length;
  if (hf.span) return Math.min(1, count);
  return Math.max(0, Math.min(Math.max(1, cols), count));
}

/** 这一页**填了页码的槽**有几个（**只有填了的才统计**）。
 *
 *  🔴 用户口径（2026-10-08）：「**只有填写了页码的栏才统计**，如果一个页面中没有填写任何分页，
 *  则此页不在统计内」—— 所以空槽**不显示、也不占号**；一页一个都没填 ⇒ 这一页整个不进统计。 */
export function filledSlotsOf(model: ICanvasDocModel, page: number): number {
  const slots = footerOfPage(model, page).slots ?? [];
  let n = 0;
  for (let i = 0; i < slotsPerPage(model, page); i++) if (slots[i]?.text.trim()) n += 1;
  return n;
}

/** **一页的页眉页脚上下文** —— 编号只有这一份算法：落盘 HTML / 编辑态 / DOCX 都走它。
 *
 *  `colPageBase` = **这一页之前**填了页码的槽数（本页第 1 个填了的槽 = `colPageBase + 1`），
 *  `colPagesTotal` = 全文档填了页码的槽数。`page`/`pages` 是**物理纸**（`{sheet}` 用）。
 *  ⚠️ 没有「从第几页起」这个设置：编号自动从**第一个填了页码的栏**起算（前面没填的不进统计）。 */
export function hfCtxOf(model: ICanvasDocModel, page: number, title?: string): ICanvasHFCtx {
  const total = Math.max(1, model.pages);
  const p = Math.max(0, Math.min(total - 1, Math.round(page)));
  const st = setupOfPage(model, p);
  let base = 0;
  for (let k = 0; k < p; k++) base += filledSlotsOf(model, k);
  let all = 0;
  for (let k = 0; k < total; k++) all += filledSlotsOf(model, k);
  return {
    page: p + 1,
    pages: total,
    cols: st.flow ? (columnsOf(st, p)?.count ?? 1) : 1,
    colPageBase: base,
    colPagesTotal: all,
    title,
  };
}

/** 界面上那几颗「常用」按钮：**都是模板**，点一下填进槽里再改。 */
export const HF_PRESETS: readonly string[] = [
  '第 {page} 页',
  '{page} / {pages}',
  '第 {page} 页 / 共 {pages} 页',
  '{colPage} / {colPages}',
  '第 {colPage} 页 / 共 {colPages} 页',
];

/** 拼公式时要知道的上下文 */
export interface ICanvasHFCtx {
  /** 第几页（**从 1 起**） */
  page: number;
  /** 共几页 */
  pages: number;
  /** 第几栏（**从 1 起**）。省略时按第 1 栏算 —— `hfHtml` 会按槽位自己填 */
  col?: number;
  /** 这一页共几栏 */
  cols: number;
  /** **这一页之前**所有页的栏数之和（`{colPage}` 的基数）。
   *  ⚠️ 不给就退回「(页号-1)×本页栏数」——那只在**各页栏数一样**时才对（见 `hfCtxOf`）。 */
  colPageBase?: number;
  /** **整份文档**一共多少「栏页」（`{colPages}`）。不给就退回「页数 × 本页栏数」。 */
  colPagesTotal?: number;
  /** 文件名（`{title}` 用；不给就留空） */
  title?: string;
  /** **这一槽的页码**（`hfBoxesOf` 按「只有填了的才统计」逐槽算好）。给了就用它。 */
  unit?: number;
  /** 槽里的文字可以是**多行**（`
` 分）——**空行不占高度**（用户口径：「页眉页脚再加一行，
   *  留空的时候不占高度」）：渲染时把空行剔掉再排，所以只写一行时它就是一行高。 */
  // （字段仍然叫 `text`，多行是它的取值）
}

/** 把一个槽的模板拼成**这一栏这一页**该显示的字。
 *
 *  ⚠️ 认不出来的占位符**原样留着**：写错一个尖括号就把整段吞掉，用户只会看到「什么都没显示」。
 *  ⚠️ `{colPage}` 才有「两栏卷左右两个页码」那个语义 —— 见文件头。 */
export function hfTextOf(tpl: string, ctx: ICanvasHFCtx): string {
  // 🔴 **页码 = 内容单元的号**（见文件头）：第 k 页第 c 栏 = 「前面所有页的栏数之和 + c」。
  //    ⚠️ 收回退：手搭的 ctx（单测、预设那几颗）不带 `colPageBase` ⇒ 退回老口径
  //    （`{page}` = 物理页、`{colPage}` = `(page-1)*cols+col`），别把调用方逼着填一堆字段。
  const hasBase = ctx.colPageBase !== undefined;
  const unit = ctx.unit ?? (hasBase ? ctx.colPageBase! + (ctx.col ?? 1) : ctx.page);
  const units = ctx.colPagesTotal ?? ctx.pages;
  const map: Record<string, string> = {
    page: String(unit),
    pages: String(units),
    colPage: String(hasBase ? unit : (ctx.page - 1) * ctx.cols + (ctx.col ?? 1)),
    colPages: String(ctx.colPagesTotal ?? ctx.pages * ctx.cols),
    sheet: String(ctx.page),
    sheets: String(ctx.pages),
    col: String(ctx.col ?? 1),
    cols: String(ctx.cols),
    title: ctx.title ?? '',
  };
  return tpl.replace(/\{(\w+)\}/g, (whole, key: string) => (key in map ? map[key] : whole));
}

/** 这一栏的槽占的**横向范围**：不分栏（或只有一个槽）就是整个版心，否则按栏切。 */
export function hfSlotBox(
  geo: Pick<ICanvasPageGeometry, 'contentW'>,
  cols: ICanvasColumnSpec | null,
  slotCount: number,
  col: number,
): { x: number; w: number } {
  // 一个槽 = 整幅居中那一种（不分栏时也是它）
  if (slotCount <= 1 || !cols) return { x: 0, w: geo.contentW };
  const pitch = cols.colW + cols.gap;
  return { x: col * pitch, w: cols.colW };
}

/** **一页的页眉 + 页脚**（编号算好）—— 三处调用（落盘 HTML / 编辑态 /
 *  DOCX）只认它：几何、栏、编号起点各算一遍的话，三处迟早不一致。 */
export function hfPageBoxes(
  model: ICanvasDocModel,
  page: number,
  title?: string,
): { header: ICanvasHFBox[]; footer: ICanvasHFBox[] } {
  const st = setupOfPage(model, page);
  // ⚠️ 几何取**让过位**的那一份（`contentGeometryOf`）：页眉页脚写得多高，
  //    上下那两条带子就长多高 —— 不然「让位」只在正文那边生效，页眉页脚自己还算在旧带子里
  const geo = contentGeometryOf(model, page, title);
  const cols = st.flow ? columnsOf(st, page) : null;
  const ctx = hfCtxOf(model, page, title); // 编号只有这一份算法；页眉页脚共用同一条序列
  return {
    header: hfBoxesOf(st.header, 'header', geo, cols, ctx),
    // 页脚**没配过就给默认那一条**（用户口径：「默认自动填充分页，用户可以手动清空分页」）
    footer: hfBoxesOf(st.footer ?? DEFAULT_HF_FOOTER, 'footer', geo, cols, ctx),
  };
}

/* ------------------------------ 版心给页眉页脚**让位** ------------------------------ */

/** 这一条带子**至少要留多高**（从纸边量到版心顶/底）：离纸边那道 {@link MIN_PAPER_PAD}
 *  + 最高的那个槽 + 它离版心的那道缝。没有填字的槽 ⇒ 0（那一条带子不占位，版心照旧）。
 *
 *  ⚠️ 用 `hfBoxesOf` 自己量，不另写一份算术 —— 高度是「行数 × 行高」，各写一遍迟早分家
 *  （症状是版心让了 2px 的位、页眉却高了 4px，谁也说不清哪个对）。 */
function hfBandNeed(
  hf: ICanvasHeaderFooter | undefined,
  at: 'header' | 'footer',
  base: ICanvasPageGeometry,
  cols: ICanvasColumnSpec | null,
  ctx: ICanvasHFCtx,
): number {
  let need = 0;
  for (const b of hfBoxesOf(hf, at, base, cols, ctx)) need = Math.max(need, b.h + b.off);
  return need ? MIN_PAPER_PAD + need : 0;
}

/** **版心实际能用的那块几何** —— 页眉页脚先占位，剩下的才是正文的。
 *
 *  用户口径（2026-10-08）：「页眉页脚不要限制高度，**栏高要自适应**」—— 追问一句之后定的
 *  正是这一条：**页眉/页脚占多少，正文那块版心就让多少**，两条带子谁也不许压到正文里去。
 *
 *  算法：**边距与「这一条带子实际要占的高度」谁大用谁** —— 页眉写得比上边距还高时，版心自动
 *  往下让；页脚同理往上让。纸面、左右边距、`contentW` 一个都不动。
 *  ⚠️ 高度**只跟行数/字号有关、与栏宽无关** ⇒ 量高度时栏只用来数**有几个槽**。
 *
 *  🔴 **这一条不许并进 `geometryOfPage`**（试过，撤了）：面板上「边距」那四个输入框读的正是
 *  `geometryOfPage(...).margin`，`onChange` 又是 `{ ...geo.margin, [side]: v }` 写回模型 ——
 *  一旦让它返回长高了的边距，用户改**任何别的**设置时都会把那个虚拟的大边距一起写回盘上，
 *  每存一次涨一截（真机上就是「边距自己在变大」）。这里返回的**永远是派生量，不落盘**。 */
export function contentGeometryOf(model: ICanvasDocModel, page: number, title?: string): ICanvasPageGeometry {
  const base = geometryOfPage(model, page);
  const st = setupOfPage(model, page);
  const cols = st.flow ? columnsOf(st, page) : null;
  const ctx = hfCtxOf(model, page, title);
  const top = Math.max(base.margin.top, hfBandNeed(st.header, 'header', base, cols, ctx));
  const bottom = Math.max(
    base.margin.bottom,
    hfBandNeed(st.footer ?? DEFAULT_HF_FOOTER, 'footer', base, cols, ctx),
  );
  // 没让位就**原样返回同一个对象**（与流那一套同一个口径：位置没变就别造新对象）
  if (top === base.margin.top && bottom === base.margin.bottom) return base;
  return {
    ...base,
    margin: { ...base.margin, top, bottom },
    contentH: Math.max(1, base.h - top - bottom),
  };
}

/* ------------------------------ 底图（整页 / 页眉页脚那条带子） ------------------------------ */

/** 一张底图的 `background-*` 几项（**不含位置尺寸** —— 那是调用方按带子算的）。 */
function bgCssOf(bg: ICanvasBgImage): string {
  const fit =
    bg.fit === 'contain'
      ? 'background-size:contain;background-repeat:no-repeat;background-position:center;'
      : bg.fit === 'repeat'
        ? 'background-size:auto;background-repeat:repeat;'
        : 'background-size:cover;background-repeat:no-repeat;background-position:center;';
  // ⚠️ `url('…')` 里用**单引号**：整条样式要塞进 HTML 的 `style="…"`（双引号）里，
  //    再来一对双引号会把属性当场截断（字体栈那一次踩过一模一样的坑）。
  //    另外 data URL 里不会出现单引号，安全。
  return `background-image:url('${bg.src}');${fit}opacity:${bg.opacity ?? 1};`;
}

/** 一个底图层的 div（`pointer-events:none`：它不是元素，点不中、选不中）。 */
function bgLayerHtml(bg: ICanvasBgImage, x: number, y: number, w: number, h: number): string {
  return (
    `<div class="pbg" style="position:absolute;left:${Math.round(x)}px;top:${Math.round(y)}px;` +
    `width:${Math.round(w)}px;height:${Math.round(h)}px;${bgCssOf(bg)}pointer-events:none"></div>`
  );
}

/** **一页的底图**（整页底图 + 页眉/页脚那两条带子的底图）—— 画在所有内容**之前**。
 *
 *  · 整页底图：铺满整张纸（0,0,纸宽,纸高）
 *  · 页眉底图：铺在**上边距那条带子**上（纸宽 × 上边距）—— 信纸/卷头那种横条
 *  · 页脚底图：铺在**下边距那条带子**上
 *
 *  ⚠️ 位置算术与页眉页脚共用 `geometryOfPage` 一份；画布、落盘 HTML 两处都调这一个函数
 *  （少一处就会出现「屏幕上有、导出件里没有」）。 */
export function pageBgHtml(model: ICanvasDocModel, page: number): string {
  const st = setupOfPage(model, page);
  // ⚠️ 用**让过位**的几何：页眉/页脚写高了带子就长高了，底图得跟着盖满那两条带子，
  //    不然信纸那种横条只盖住原来那一半，页眉的字露在底图外面
  const geo = contentGeometryOf(model, page);
  const out: string[] = [];
  if (st.background?.src) out.push(bgLayerHtml(st.background, 0, 0, geo.w, geo.h));
  if (st.header?.background?.src) out.push(bgLayerHtml(st.header.background, 0, 0, geo.w, geo.margin.top));
  if (st.footer?.background?.src)
    out.push(bgLayerHtml(st.footer.background, 0, geo.h - geo.margin.bottom, geo.w, geo.margin.bottom));
  return out.join('');
}

/** 盒子 → HTML（与画布、与落盘那份文档同一份样子）。
 *
 *  🔴 **排不下要折行**（用户口径 2026-10-08：「页眉页脚内容要自动换行，当前溢出边界了」）：
 *  `overflow-wrap:anywhere` + `white-space:normal` —— 一串没空格的数字/字母在默认口径下
 *  是**一个词、不断行**（实测：270 个「2」= 1747px 一行冲出 794px 的纸，右边被裁掉）。
 *  ⚠️ 折行口径要与 {@link hfWrappedLines} 那份估算一致，改一个要改另一个。
 *
 *  ⚠️ 锚的是 **`bottom` 不是 `top`**，高度是 **`min-height` 不是 `height`**：
 *  折行数万一估少一行，浏览器把盒子**往上**长（往纸边那一侧），
 *  而不是把多出来的那行挤到正文上 / 挤出纸外。行数估对时与 `height` 完全等价。 */
export function hfBoxesHtml(boxes: readonly ICanvasHFBox[]): string {
  return boxes
    .map(
      (b) =>
        `<div class="hf" style="position:absolute;left:${b.x}px;bottom:${b.bottom}px;` +
        `width:${b.w}px;min-height:${b.h}px;font-size:${b.size}px;line-height:1.45;` +
        `white-space:normal;overflow-wrap:anywhere;` +
        `font-family:${hfFontCss(b.font) ?? HF_BASE_FONT};` +
        `text-align:${b.align};color:${b.color}">${b.html}</div>`,
    )
    .join('');
}

/** 一页的**页眉**（`at: 'header'`）或**页脚**（`at: 'footer'`）的 HTML（所有槽共用一个 ctx）——
 *  **不是元素**，跟正文一起画进纸里（所见即所得），所以没有 `data-el-id`：点不中、拖不动。
 *
 *  ⚠️ 位置：页眉在**版心顶之上**、页脚在**版心底之下**（都在页边距里，与 Word 一个意思）；
 *     离纸边至少 {@link MIN_PAPER_PAD}，写得再高也只是贴边，不会跑到纸外。
 *  ⚠️ 对齐：槽给了 `align` 用它，否则**居中**（页眉页脚居中是惯例）。
 */
/** 页眉/页脚里**一个槽的落点**（纸面绝对坐标）—— HTML、编辑态、DOCX 三处共用这一份算术。 */
export interface ICanvasHFBox {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 拼好的**富文本**（已白名单清洗 + 占位符已替换） */
  html: string;
  align: ICanvasAlign;
  tier: ICanvasTextTier;
  /** **实际字号**（px；`slot.size` 优先，否则档位）—— 画布/HTML/DOCX 都用它 */
  size: number;
  /** **字体键**（`I_CANVAS_HF_FONTS` 里的那个键，不是 CSS 字体栈）—— 网页那边按它取栈、
   *  导出那边按它取 Word 字体名，一份键两处映射 */
  font?: string;
  /** 颜色（整格，缺省 `#333`） */
  color: string;
  /** 这一槽**离版心的那道缝**（px，页面设置或槽上给的那个 `offset`）。
   *  ⚠️ 它得跟着盒子一起出来：算「这一条带子最少要留多高」＝ `h + off`（见 `hfBandNeed`），
   *  在别处再取一次 `slot.offset ?? hf.offset ?? DEFAULT_HF_OFFSET` 就是第二份算术。 */
  off: number;
  /** 盒子**底边离纸底**的距离（px）—— 只给 DOM 用：`hfBoxesHtml` 拿它做 `bottom` 锚，
   *  折行数万一估少了，盒子**往上长**（贴纸边那一侧），不会把多出来的行挤到正文上。
   *  ⚠️ 导出（DOCX/PPTX）**不用它**：那边认 `x/y/w/h`，用一个固定框。 */
  bottom: number;
}

/* ------------------------------ 折行：一行字排不下要占几行 ------------------------------ */

/** 缺省字体栈（槽上没挑字体时用的那个）。
 *  ⚠️ **它同时是页眉页脚在纸上的实际字体**（`hfBoxesHtml` 会把它写进 `style` 里）——
 *  两处一份，量出来的行数才对得上屏幕上折的行数。原来的口径是「不写 font-family，跟着页面继承」：
 *  编辑器里继承到 app 的 sans，**导出/预览那份 HTML 里继承到浏览器缺省的衬线**，
 *  同一行字在编辑器和预览里折得不一样。现在两头都钉成这一份。 */
export const HF_BASE_FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";

/** 富文本 → **纯文字**（量宽度用）。
 *  ⚠️ 标签剥掉、几个实体还原：`&amp;` 在屏幕上是一个字符宽，按 5 个字算会把行数估多。 */
function plainOf(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** 量宽用的一块离屏画布（惰性建，建不出来就是 `null` —— 那是 Node / 单测） */
let measureCtx: CanvasRenderingContext2D | null | undefined;
/** 量过的字宽（`字号|字体|串` → px）。页眉页脚里同一个字反复出现，这一层省下大半 */
const widthCache = new Map<string, number>();

/** 估算那一路：按 `charEm` 的字宽表（全角 1em / 西文 0.5em）。
 *  ⚠️ 宋体下这张表是准的；**sans 栈下数字实测 0.539em**，会少算约 8%（见下一条）。 */
function emWidthOf(text: string, size: number): number {
  let em = 0;
  for (const ch of text) em += charEm(ch);
  return em * size;
}

/** 一段字（一个「原子」：一个字或一个词）在纸上有多宽。
 *
 *  🔴 **浏览器里是真的量**（Canvas 2D，`font` 与纸上那一份同一个串）——
 *  实测：sans 栈下 216 个「5」是 1397px、682 的版心要 **3 行**，而按 0.5em 估算得 108em/56.8 = **1.90 ⇒ 2 行**，
 *  少算一行就是盒子矮一行（真机上那个页眉的顶就被顶出纸外、被 `.page` 的 `overflow:hidden` 裁掉）。
 *  Node / 单测里没有画布，回落成 {@link emWidthOf} 的估算（CJK 那半仍然准）。
 *  ⚠️ **粗体**（整行含 `<b>`）另算：粗体字面宽约多 5%，不另算就可能在临界处少一整行。 */
function atomWidthPx(text: string, size: number, font: string, bold: boolean): number {
  if (measureCtx === undefined) {
    measureCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  }
  if (!measureCtx) return emWidthOf(text, size);
  const key = `${bold ? 'b' : 'n'}|${size}|${font}|${text}`;
  const hit = widthCache.get(key);
  if (hit !== undefined) return hit;
  measureCtx.font = `${bold ? 'bold ' : ''}${size}px ${font}`;
  const w = measureCtx.measureText(text).width;
  if (widthCache.size > 4000) widthCache.clear(); // 简单上限：别让它跟着文档越长越大
  widthCache.set(key, w);
  return w;
}

/** 一段（已剥标签的）文字在 `width` 宽里**折成几行**。
 *
 *  口径与浏览器的 `overflow-wrap:anywhere` 对齐（那也是 `hfBoxesHtml` 写进样式的那条）：
 *  **先找空格**（一个词整段搬下去），一个词自己比一行还长才逐字断。 */
export function hfWrappedLines(
  plain: string,
  width: number,
  size: number,
  font: string = HF_BASE_FONT,
  bold = false,
): number {
  if (!plain.trim()) return 0;
  const isSpace = (ch: string) => /\s/.test(ch);
  // 切成「不可断的原子」：一个全角字一个原子、西文连成一串（一个词）一个原子、空白一个原子
  const atoms: string[] = [];
  let run = '';
  for (const ch of plain) {
    const solo = charEm(ch) >= 1 || isSpace(ch);
    if (solo) {
      if (run) { atoms.push(run); run = ''; }
      atoms.push(ch);
    } else {
      run += ch;
    }
  }
  if (run) atoms.push(run);
  const w = (s: string) => atomWidthPx(s, size, font, bold);
  const spaceW = w(' ');
  let lines = 1;
  let used = 0;
  for (const atom of atoms) {
    if (isSpace(atom)) {
      // 空白**只在行中间占位**：行首的空白浏览器会吃掉，不能让它把下一行顶歪
      if (used > 0 && used + spaceW <= width) used += spaceW;
      continue;
    }
    const aw = w(atom);
    if (used + aw <= width) { used += aw; continue; }
    if (aw <= width) { lines += 1; used = aw; continue; }
    // 自己比一整行还长 ⇒ 逐字断（`anywhere` 的行为）
    for (const ch of atom) {
      const c = w(ch);
      if (used + c > width) { lines += 1; used = c; } else used += c;
    }
  }
  return lines;
}

/** 把一页的页眉（`at: 'header'`）或页脚（`at: 'footer'`）算成**一组盒子**。
 *
 *  ⚠️ 位置：页眉在**版心顶之上**、页脚在**版心底之下**（都在页边距里，与 Word 一个意思）；
 *     离纸边至少 {@link MIN_PAPER_PAD}，写得再高也只是贴边，不会跑到纸外。
 *  ⚠️ 对齐：槽给了 `align` 用它，否则**居中**（页眉页脚居中是惯例）。
 *  🔴 **高度按「折行之后」的行数算**（用户口径 2026-10-08：「页眉页脚内容要自动换行，当前溢出边界了」）：
 *     一行字排不下就占两行、盒子跟着高 —— 见 {@link hfWrappedLines}。 */
export function hfBoxesOf(
  hf: ICanvasHeaderFooter | undefined,
  at: 'header' | 'footer',
  geo: ICanvasPageGeometry,
  cols: ICanvasColumnSpec | null,
  ctx: ICanvasHFCtx,
): ICanvasHFBox[] {
  const slots = hf?.slots ?? [];
  if (!slots.some((s) => s && s.text.trim())) return [];
  let ord = 0; // 本块里**填了**的槽数（只有填了的才统计）
  // ⚠️ **槽数按本页的栏数封顶**：2 槽的页脚（两栏卷设的）继承到单栏页上时，
  //    只画第 1 槽（跨满版心），不把第 2 槽摆到纸外面去 —— 那是「这一页没有第 2 栏」这件事。
  // 🔴 **通栏**（用户口径 2026-10-08：「页眉页脚要支持设置成通栏」）：整幅版心一条 ⇒ 只有第 1 槽；
  //    `hfSlotBox` 那边「只有 1 个槽 = 占满版心」的老口径正好接住它，横向一个字都不用改。
  const n = hf?.span ? 1 : Math.min(slots.length, Math.max(1, cols?.count ?? 1));
  const out: ICanvasHFBox[] = [];
  // 🔴 **号码由槽位序号定，不由「填没填」定**（两条用户口径合起来就是这一条）：
  //    · 「如果某栏没有设置页码，那这栏就不在统计页码内」⇒ **这一栏压根没有槽位**时不占号
  //      （面板给的槽位数跟着本页栏数走，槽位少了就是「没这栏的页码」）；
  //    · 「在任意一页的任何一栏都可以不填写分页，但页码自动连续统计」⇒ 槽位**在**、只是这一页
  //      空着（`null` / 空串）时**不显示但照样占号** —— 号是位置的，不是「谁填了算谁的」。
  for (let i = 0; i < n; i++) {
    const slot = slots[i];
    if (!slot || !slot.text.trim()) continue; // 空槽：不显示、**也不占号**（只有填了的才统计）
    ord += 1;
    // ⚠️ 字号 / 字体 / 颜色 / 距边**逐槽算**（「每栏是独立的」）：距边不同 ⇒ 这一槽的 y 也不同
    const tier = slot.tier ?? hf?.tier ?? 'note';
    const size = hfSizeOf(slot, hf?.tier);
    const lineH = Math.ceil(size * 1.45);
    const off = Math.max(0, Math.round(slot.offset ?? hf?.offset ?? DEFAULT_HF_OFFSET));
    // 🔴 **空行不占高度**（用户口径：「页眉页脚再加一行，留空的时候不占高度」）：把空行剔掉再排，
    //    所以只写了一行时这一槽就是一行高；两行都写就两行高。块内行距按字号算。
    // **先拼占位符、再做富文本**（顺序要紧：`{colPage}` 这种「带花括号的拉丁串」会被
    // 「无定界符公式」那条启发式当成公式，先拼掉就没有这个误判了）
    const filled = hfTextOf(slot.text, { ...ctx, col: i + 1, unit: (ctx.colPageBase ?? 0) + ord });
    const lines = hfLinesOf(hfRichHtml(filled));
    if (!lines.length) continue;
    // 🔴 **先有落点宽度，才谈得上折行**（同一行字在窄栏里折成两行、在通栏里只占一行）
    const box = hfSlotBox(geo, cols, n, i);
    const fontCss = hfFontCss(slot.font) ?? HF_BASE_FONT;
    const rowCount =
      lines.reduce((sum, line) => {
        const bold = /<(b|strong)[\s>/]/i.test(line); // 整行有粗体就按粗体量（粗体字面宽多约 5%）
        return sum + hfWrappedLines(plainOf(line), box.w, size, fontCss, bold);
      }, 0) || lines.length;
    const h = rowCount * lineH;
    const y =
      at === 'header'
        ? // 页眉**底下锚**（最后一行贴着版心顶上方，多出来的行往上长）
          Math.max(MIN_PAPER_PAD, geo.margin.top - off - h)
        : // 页脚**顶上锚**（第一行贴着版心底下方，多出来的行往下长）
          Math.min(geo.h - MIN_PAPER_PAD - h, geo.margin.top + geo.contentH + off);
    out.push({
      x: geo.margin.left + box.x,
      y,
      w: box.w,
      h,
      // 盒子**底边离纸底**多远 —— `hfBoxesHtml` 用它做 `bottom` 锚：折行数万一估少了，
      // 浏览器把盒子**往上**长，不会把多出来的那行挤到正文里去（见 `hfWrappedLines`）
      bottom: geo.h - (y + h),
      // 号 = 这一页之前填了的槽数 + **本页第几个填了的槽**
      // 已经清洗过、占位符也拼过了（见上面那两行）——这里只是把有字的行接起来
      html: lines.join('<br>'),
      align: slot.align ?? 'center',
      tier,
      size,
      font: slot.font,
      color: slot.color ?? '#333333',
      off,
    });
  }
  return out;
}

/** 一页的**页眉**（`at: 'header'`）或**页脚**（`at: 'footer'`）的 HTML —— **不是元素**，
 *  跟正文一起画进纸里（所见即所得），所以没有 `data-el-id`：点不中、拖不动。 */
export function hfHtml(
  hf: ICanvasHeaderFooter | undefined,
  at: 'header' | 'footer',
  geo: ICanvasPageGeometry,
  cols: ICanvasColumnSpec | null,
  ctx: ICanvasHFCtx,
): string {
  return hfBoxesHtml(hfBoxesOf(hf, at, geo, cols, ctx));
}




/* ------------------------------ 富文本（页眉页脚那点格式） ------------------------------ */

/** 这一整套（白名单重建 `richHtml` / 扁平↔段落 `flatOf`·`tiptapOf` / →runs `runsOf` /
 *  「有字的行」`richLinesOf`）已经搬到 **`i-canvas-rich.ts`** —— 文字元素与页眉页脚
 *  **共用一份**。这里保留**同名导出**做薄转发：调用点、`i-canvas-hf.spec.ts`、
 *  `i-canvas-docx.ts` 一个都不用改。
 *  （本仓那条「常量只能 export 不能搬家」的教训 —— 搬走**定义**可以，名字得留在这儿。） */
export { flatOf, tiptapOf, runsOf as hfRunsOf } from './i-canvas-rich';
export { hfRichHtml, hfLinesOf };
export type { ICanvasRichRun as ICanvasHFRun } from './i-canvas-rich';

export type { ICanvasHFSlot, ICanvasHeaderFooter } from './i-canvas-geometry';
