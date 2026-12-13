/** **表格的几何与格子** —— 一处真相，全是纯函数。
 *
 *  ## 为什么单开一个模块
 *
 *  表格从「一段 `<table>` HTML」变成**结构化的格子**之后（用户口径 2026-10-10：
 *  「让表格可以支持嵌套，也可以放其它元素，支持合并单元格」），
 *  「这一格在哪儿、多宽多高」这件事**至少四个地方要问**：
 *    · 渲染（`i-canvas-html.ts` 把格里的件摊到纸面上 —— **网格在渲染里不存在**，见下）
 *    · 排版（`i-canvas-flow.ts` 把格子里排好、再把行高写回 `el.h`）
 *    · 编辑器（点在哪一格、拖列宽的把手摆哪儿、落点高亮）
 *    · 导出（DOCX 的 `w:gridSpan`/`w:vMerge`、Excel 的 `merge_cells`）
 *  各算各的必然分家 —— 而分家的症状（屏幕上对、导出件里错位）**两边都不报错**。
 *  ⚠️ 所以这里**不碰 DOM、不碰 React、不碰排版器**：进来的是一份 `ICanvasTableEl`，
 *  出去的是一串数。
 *
 *  ## 坐标约定（与整族同一条）
 *
 *  · 列宽 = `el.w` × 该列的比例（{@link colWidthsOf}）；**行高算出来、不存**（{@link rowHeightsOf}）。
 *  · 格子里的件，坐标**相对这一格的内容区左上角**（内边距已经含在里面 —— 排版器从 `pad` 起排）。
 *  · {@link tableBoxes} 给的 `box` 是**格子的内容区在表内**的位置/尺寸 ——
 *    「格子里某一件的表内坐标」= `box.x + 件的 x`。渲染与命中共用这一条换算。
 *
 *  ## 2026-10-10 的口径（**照旧有效**）
 *
 *  用户：「把表格改成布局，只显示虚线不需要实际线框，导出的元素使用绝对定位」——
 *  · **渲染里没有 `<table>` 骨架**：格里的件各自**绝对定位到纸面**（合成 `elementHtml`
 *    出来的 `left/top`）。格子那道**虚线**只活在编辑档（`ICanvasEditor` 的 `.ice-grid`）。
 *  · 摊平只有一个入口：{@link flatCellKidsOf} —— 渲染与「把件拿出格子」两处共用同一份算术。
 *    （2026-10-12 之前还有第三处：拆表 `dissolveTable`，那一支整个删了。）
 *
 *  ## 2026-10-11 又回来了（用户：「增强组件中的表格，做到类似word的功能」）
 *
 *  · **框线 / 底纹 / 斜线表头 / 逐边内边距**回来了 —— 但它们仍是**画出来的**（一个绝对定位的
 *    格子层），**不是把 `<table>` 请回来**：骨架会把格内件的原点挪走（`<td>` 的 padding/border），
 *    而排版器给的坐标是从格子框的左上角起算的。
 *  · **缺省仍然是不画线**（{@link ICanvasTableLine} 一个都没写 = 从前那个样子）——
 *    存量 `.ick` 逐字节不变，只有**新插的表**预设「网格」。
 *  · 🔴 这一节里最重要的纪律：**一条边画什么**只有 {@link edgeLineOf} 一处判据，
 *    渲染 / 编辑档虚线 / DOCX / XLSX **四处都调它** —— 各写一套的症状是「屏幕上有线、
 *    导出件里没有」，而两边都不报错。
 */

import { autoModeOf } from './i-canvas-model';
import type {
  ICanvasAlign,
  ICanvasCell,
  ICanvasCellBorder,
  ICanvasEl,
  ICanvasTableBorder,
  ICanvasTableEl,
  ICanvasTableLine,
} from './i-canvas-model';
import { drawsNothing } from './i-canvas-rich';

/** 一行的**最小高度**（px）。空格子也得占这么高 —— 不然新建的表格是一堆压扁的线。 */
export const TABLE_MIN_ROW_H = 24;

/** 格子的**缺省内边距**（px）。与外层元素的 `pad` 同一个词、同一件事（格子就是个小容器）。 */
export const TABLE_DEFAULT_PAD = 3;

/** 新表格的缺省格子数（横向 × 纵向）—— 「插进来就能用」的起点 */
export const TABLE_DEFAULT_COLS = 2;
export const TABLE_DEFAULT_ROWS = 2;

/** **新插一张表的缺省边框**：外框 + 内线各一条 1px 实线 `#333` ——「插出来就像 Word 的缺省表」，
 *  不用先去面板点一圈网格（用户口径 2026-10-11「增强组件中的表格，做到类似word的功能」）。
 *
 *  ⚠️ 只给**新插的表**（`newElement('table')`）。**存量 `.ick` 一个字节都不动**：
 *  那边压根没有 `border` 键，而「没有 `border` 键 = 不画线」正是渲染那一层判要不要吐格子的判据。
 *  ⚠️ 每次都**新建一份**（不做成共享常量）：这份对象会被摊进模型、进撤销栈。 */
export const defaultTableBorder = (): ICanvasTableBorder => ({
  outer: { ...TABLE_LINE_DEFAULT, style: 'solid' },
  inner: { ...TABLE_LINE_DEFAULT, style: 'solid' },
});

/** 空的一格（没放东西）。 */
export function newCell(children: ICanvasEl[] = []): ICanvasCell {
  return { children };
}

/** 跨了几列 / 几行（**至少 1**）。 */
export const csOf = (cell: ICanvasCell): number => Math.max(1, Math.round(Number(cell.cs ?? 1) || 1));
export const rsOf = (cell: ICanvasCell): number => Math.max(1, Math.round(Number(cell.rs ?? 1) || 1));

/** 列数。**以 `el.cols` 与格子的最大行长里的大者为准** ——
 *  手改过的岛（或迁移前的脏数据）可能两者不一致，取大者只会让表多出一条空格子，
 *  取小者会把右边的格子**静默吃掉**。 */
export function colsOf(el: ICanvasTableEl): number {
  const fromGrid = Math.max(0, ...el.grid.map((r) => r.length));
  return Math.max(1, Math.round(Number(el.cols ?? 1) || 1), fromGrid);
}

/** 行数（至少 1）。 */
export function rowsOf(el: ICanvasTableEl): number {
  return Math.max(1, el.grid.length);
}

/** **归一化后的格子**：一定是 `rowsOf × colsOf` 的矩形，越界的格子补 `null`（= 空）。
 *  ⚠️ 每一个读盘的地方都从这里取，别各自 `el.grid` 直接下标 —— 脏数据在那里是 `undefined`。 */
export function gridOf(el: ICanvasTableEl): (ICanvasCell | null)[][] {
  const cols = colsOf(el);
  const rows = rowsOf(el);
  const out: (ICanvasCell | null)[][] = [];
  for (let r = 0; r < rows; r += 1) {
    const src = el.grid[r] ?? [];
    const row: (ICanvasCell | null)[] = [];
    for (let c = 0; c < cols; c += 1) row.push(src[c] ?? null);
    out.push(row);
  }
  return out;
}

/* ------------------------------- 宽与高 ------------------------------- */

/** 一串占比**有效吗** —— 有效的话返回「洗净的那一份」（长度对得上 && 至少一个 > 0），
 *  否则 `null`（= 当「没设」，走缺省）。
 *
 *  ⚠️ `colW`（整表）/ `rowH`（行高）/ `colWByRow[r]`（逐行列宽）**共用这一条判法**：
 *  各写一套的症状是「有的地方认、有的地方不认」，而屏幕上什么都不说。 */
function ratiosOf(raw: readonly number[] | undefined | null, cols: number): number[] | null {
  if (!raw || raw.length !== cols) return null;
  const out = raw.map((v) => Math.max(0, Number(v) || 0));
  return out.some((v) => v > 0) ? out : null;
}

/** 一串占比 → **像素宽**（合计恰好 = `total`）。`null` = 均分。
 *
 *  🔴 **余数给最后一列**（不是四舍五入到每列）：不这么分的话「各列宽之和」与表宽差几个像素，
 *  而表格是按表宽铺满的 ⇒ 最后一列被浏览器**悄悄**改掉一点点 —— 拖动列宽时表现为
 *  「拖了半天最后那一列不动」。逐列 `floor` + 末列吃余数，合计**按构造**相等。 */
function widthsFrom(ratios: number[] | null, cols: number, total: number): number[] {
  const use = ratios ?? (new Array(cols).fill(1) as number[]);
  const sum = use.reduce((a, b) => a + b, 0) || 1;
  const out: number[] = [];
  let used = 0;
  for (let i = 0; i < cols; i += 1) {
    const w = i === cols - 1 ? Math.max(1, total - used) : Math.max(1, Math.floor((total * use[i]) / sum));
    out.push(w);
    used += w;
  }
  return out;
}

/** **每列的像素宽**（合计恰好 = `el.w`）—— **整表那一份**（每一行都一样时用它，右栏那排
 *  「列尺寸」与两个出口问的也是它）。
 *  ⚠️ **画布上画哪一格用哪一份**：某一行有自己那一套时，渲染/命中走的都是
 *  {@link colWidthsOfRow} —— 用错这一处，症状是「选中框与画出来的格线对不上」。 */
export function colWidthsOf(el: ICanvasTableEl): number[] {
  const cols = colsOf(el);
  return widthsFrom(ratiosOf(el.colW, cols), cols, Math.max(cols, Math.round(el.w)));
}

/** **第 `r` 行**的像素列宽（合计恰好 = `el.w`）。
 *  逐行那一份（{@link ICanvasTableEl.colWByRow}）没设 / **整份形状不合法** ⇒ 回落到整表的 `colW`。
 *
 *  ⚠️ 判的是**整份**（{@link perRowWidthsOf}）不是「只看第 `r` 项」：只看自己那一项的写法，
 *  在一份缺项 / 串位的数组上会画出「上半张表按逐行、下半张按整表」的记号，
 *  而屏幕上什么都不说 —— 这一族最贵的错就是这种静默的半信半疑。 */
export function colWidthsOfRow(el: ICanvasTableEl, r: number): number[] {
  const cols = colsOf(el);
  const per = ratiosOf(perRowWidthsOf(el)?.[r], cols);
  return widthsFrom(per ?? ratiosOf(el.colW, cols), cols, Math.max(cols, Math.round(el.w)));
}

/** **这张表逐行的那一份列宽**（{@link ICanvasTableEl.colWByRow}）—— 整份有效才给，否则 `null`。
 *
 *  有效 = 长度 === 行数，且**每一项**长度 === 列数。
 *  ⚠️ **一项不合法就整份当「没设」**（回落到整表的 `colW`），绝不半信半疑地用一半：
 *  半信半疑的症状是「插一列之后某几行的列宽整体错一位」，而屏幕上什么都不说。
 *  ⚠️ 判有效性用的是**当下这个 `el`** 的行列数 —— 增删行列时要拿**改动之前**的那个 `el` 来问
 *  （`colW` 对 `removeCol` 也是这个规矩）。
 *
 *  🔴 这是「**这张表是不是逐行的**」那**唯一**一条公开判据 —— 画布（热条画多长）、右栏
 *  （「列尺寸」改哪一份）、两个出口（要不要按并集网格摊开）全问它。各写一套的症状是
 *  「画布上看着是逐行、导出件里却是均分」。 */
export function perRowWidthsOf(el: ICanvasTableEl): number[][] | null {
  const v = el.colWByRow;
  if (!v || v.length !== rowsOf(el)) return null;
  const cols = colsOf(el);
  for (const row of v) if (!row || row.length !== cols) return null;
  return v;
}

/** **逐行那一份能不能收回去**：每一行画出来都一样 ⇒ 给出那一份像素宽（＝该写进 `colW` 的），
 *  否则 `null`（还得留着逐行的）。
 *
 *  用户口径 2026-10-11：「表格组件：选中单元格移动边框后，行间的边框就分离了，能否再次拖回来
 *  达到很近的距离能重新合成一根？」—— 拖回原位那一帧整张表又规整了，模型里就该**没有**这个键：
 *  不然留着一份多余的逐行表，两个出口（`i-canvas-docx.ts` 的并集网格）会照着它摊开，
 *  而画布上看着与规整的表一模一样 —— 静默的半信半疑正是这一族最贵的错。
 *  这也是仓里那条老规矩的收口：**规整的表不凭空多出 `colWByRow`**。
 *
 *  ⚠️ 判的是**画出来的像素**（{@link colWidthsOfRow}）而不是占比数组：`[1,3]` 与 `[2,6]`
 *  是同一张表，画出来一模一样 ⇒ 该收回。
 *  ⚠️ 没设过（或整份形状不合法，{@link perRowWidthsOf} 判的）⇒ `null`：**没有要收回的东西**，
 *  调用方一个字节都不该动（存量 `.ick` 里那份 `colWByRow` 不因为「碰巧规整」就被擦掉）。 */
export function collapsedColWidths(el: ICanvasTableEl): number[] | null {
  if (!perRowWidthsOf(el)) return null;
  const first = colWidthsOfRow(el, 0);
  for (let r = 1; r < rowsOf(el); r += 1) {
    const w = colWidthsOfRow(el, r);
    if (w.length !== first.length || w.some((v, i) => v !== first[i])) return null;
  }
  return first;
}

/** 占比输入那一排「按下去之后整排变成什么」—— 面板「**列**尺寸」那一排唯一的算法
 *  （「**行**尺寸」那一排 2026-10-13 第一百一十三轮换成了 {@link rowHeightPatch} /
 *  {@link rowPxForPct}：用户口径「改变行高的时候不要改变其它行，让表格被推着走」
 *  ⇒ 行这一轴不吃「把余量摊给其余各格」这一套，理由写在那两个函数上）。
 *  抽出来是为了能单测：那一排是受控输入，写错的症状是「**填进去的数和画出来的对不上**」。
 *
 *  口径（用户 2026-10-10：「单元格宽高要支持设置占比行或列」）：
 *  · 第 `i` 格填的 `v` **就是它自己的占比**（百分数），其余各格按**原来的相对比例**把剩下的
 *    `100 - v` 摊掉 —— 于是整排恒 ≈ 100，读出来的数就是画布上的比例。
 *  · 🔴 **为什么不是「只改这一格、别的原样留着」**：那样「列 1 填 30、列 2 还留着 50」写进去的
 *    是 30:50 ⇒ 实际画出来 37.5%，填 30 得 37；紧接着再填 70 又会漂到 34.6% —— 数字永远追不上手。
 *    摊掉之后「填 30」就真的是 30%，且连填两次是**幂等**的。
 *  · 传进来的是**当前生效的像素**（`colWidthsOf` / `rowHeightsOf` 那一份，画布上画的就是它）：
 *    拖过列宽之后再打开面板，读数就是拖完的比例。没设过时那一份是等分，于是「从零开始填一格」
 *    也落在同一把尺子上（2 列填 30 ⇒ 30/70）。
 *  · 每格夹在 1..99：0 与 100 都会让别的格无处可去（长度对不上 / 全塌成一格）。
 *  ⚠️ 取整会让 `Σ` 偶尔差 1（99 或 101）—— 无妨：两份几何都只认**比例**，各自按 `Σ` 归一。 */
export function percentagesAfterEdit(px: number[], i: number, v: number): number[] {
  const clampPct = (x: number) => Math.max(1, Math.min(99, Math.round(x)));
  const n = px.length;
  const sum = px.reduce((a, b) => a + b, 0) || 1;
  const cur = px.map((q) => clampPct((q / sum) * 100));
  const set = clampPct(v);
  const rest = cur.reduce((a, q, j) => (j === i ? a : a + q), 0);
  const room = 100 - set;
  return cur.map((q, j) => {
    if (j === i) return set;
    // 只剩一格时没有「相对比例」可言，把余量整个给它（`Math.max(1, n - 1)` 兜住 n = 1）
    if (rest <= 0) return clampPct(room / Math.max(1, n - 1));
    return clampPct((q / rest) * room);
  });
}

/** **只把第 `i` 列钉成 `px` 像素**（其余各列按**原来的相对比例**吃掉剩下的）—— 返回写进
 *  `colW` / `colWByRow` 的那一份数组。用户口径 2026-10-13（第一百一十四轮）：
 *  「列尺寸和行尺寸要和宽高一样**支持设置百分比和数值**」。
 *
 *  🔴 **与 {@link percentagesAfterEdit} 是同一件事的两种精度**，不是两条口径：两者都是
 *  「第 `i` 格独占它那一份，余量按原来的相对比例摊给其余各格」。区别只在**用户填的那个数
 *  是什么单位** —— 百分比那一路按**整数百分比**摊（第八十轮起逐字节没动），这一支按**像素**
 *  精确摊。于是「列 1 填 120」画出来就**正好是 120 像素**；百分比那一路的粒度是 1%
 *  （400 宽的表上要 117 px ＝ 29.25%，只能填 29% ⇒ 画出来 116），这一支没有这层取整。
 *
 *  · 🔴 **Σ 守恒**是这一支的命门：{@link widthsFrom} 只认比例（各自按 Σ 归一），
 *    Σ 不动 ⇒ 表宽一个像素不变、被钉的那一列之外的相对关系也原样保留。
 *  · 写进去的是**像素**（与拖列宽写 `colW = cw` 是同一做法）⇒ 下一趟读回来就是同一个数。
 *  · **每列（被钉的那一列也算）留 ≥1 像素**：钉到 `Σ - (n-1)` 以上其余列就没地方放了
 *    —— `widthsFrom` 会给它们兜底成 1，合计于是超过表宽，**最后一列被悄悄吃掉一截**
 *    （症状是「钉完最后一列反而变窄」）。
 *  · 只剩一列时没有「其余各列」可言，直接给它那一个数（`widthsFrom` 反正铺满全宽）。
 *  ⚠️ 摊出来的其余各列**可能是小数**：两份几何只认比例，小数无妨；写进模型前取到两位，
 *     免得 `.ick` 里留下 `200.50000000000003` 这种噪声。 */
export function colWidthPatch(px: readonly number[], col: number, target: number): number[] {
  const n = px.length;
  const i = Math.max(0, Math.min(n - 1, Math.round(col)));
  const sum = px.reduce((a, b) => a + b, 0);
  const want = Math.round(target);
  if (n <= 1) return [Math.max(1, want)];
  // 其余 `n-1` 列各留 1 像素，剩下的才是被钉那一列能占的上限
  const capped = Math.max(1, Math.min(Math.max(1, sum - (n - 1)), want));
  const others = px.reduce((a, b, k) => (k === i ? a : a + b), 0);
  const room = sum - capped;
  const round2 = (x: number) => Math.round(x * 100) / 100;
  return px.map((q, k) => {
    if (k === i) return capped;
    if (others > 0) return round2((q * room) / others);
    return round2(room / (n - 1));
  });
}

/** **只把第 `row` 行改成 `px` 像素**（其余各行**一个像素不动**），表格的高跟着走 ——
 *  返回写进模型的那一份补丁 `{ h, rowH }`。**拖行分界线**与**右栏「行尺寸」**共用它这一条。
 *
 *  用户口径 2026-10-13 第一百一十三轮：「表格改变行高的时候，**不要改变其它行**，让表格被推着走」
 *  —— 作废第八十轮 §一 那条「相邻两行互相借、表框高一个像素不动」（真机上读起来是
 *  「拖上面那行、下面那行跟着塌」）。这一条与**拖表格下边缘那颗 `s` 锚点**同一个脾气
 *  （{@link frameResizePatch} 的纵轴：挨边那一行独自吃下位移），只是这里挨边的可能是**中间任意一行**。
 *
 *  🔴 **两个入参都是数组、不是元素**：调用方各自把**该拿的那一份**递进来 ——
 *  **拖行分界线**那条路递的是**按下那一刻的快照**（`ICanvasEditor` 的 `rd.rh` / `rd.base`），
 *  **右栏「行尺寸」**那条路递的是现算的（`rowHeightsOf(el)` / `baseRowHeightsOf(el)`）。
 *  让这个函数自己去取元素的话，拖动那条路每一帧都会拿「上一帧的结果」当底
 *  ⇒ 手往下拖、线会自己往下跑（第六十五轮那条老坑）。
 *  🔴 **夹在内容地板上**（`base[row]`）：压到地板以下就会把格里的件裁掉 ——
 *  这一族最不能接受的方向。往上拖到顶就停在那一行的地板上（不是「拖不动」：表高跟着缩回那一份）。
 *  ⚠️ 写进去的是**像素**（与拖列宽写 `colW = cw` 同一做法）：`ΣrowH === h` 且逐行 `rh ≥ base`
 *  时 `rowsByRatio` 逐字节还原这个数组 ⇒ 幂等，松手不需要任何收敛。 */
export function rowHeightPatch(
  rh: readonly number[],
  base: readonly number[],
  row: number,
  px: number,
): { h: number; rowH: number[] } {
  const next = [...rh];
  const i = Math.max(0, Math.min(next.length - 1, Math.round(row)));
  next[i] = Math.max(base[i] ?? 0, Math.round(px));
  return { h: next.reduce((a, b) => a + b, 0), rowH: next };
}

/** 右栏「行尺寸」填 `pct`（%）⇒ **这一行该有多高**：其余各行的像素高**不动**，表格的高跟着走。
 *
 *  `q = O·v/(100−v)`（`O` ＝ 其余各行之和）。这么解出来的 `q` 有个好性质：**写完再读回来还是 `v`**
 *  —— 那一排是受控输入，用户填 30 就得读到 30（列那一轴靠 {@link percentagesAfterEdit} 保住
 *  同一句话，行这一轴换成了「别的行别动」，所以解法不同：方程是 `q/(O+q) = v/100`）。
 *
 *  · 用户口径 2026-10-13 第一百一十三轮：**行尺寸改一行只动这一行**。列那一轴仍是「其余列按原来的
 *    相对比例摊掉 `100 − v`」—— 表的**宽度是定死的**，摊不掉就没处去；行这一轴没有这个约束
 *    （表格的高本来就是各行之和）⇒ 于是「其余行不动、表高跟着走」。
 *  · `v` 夹在 1..99（照 {@link percentagesAfterEdit} 那条）：0 与 100 会让 `q` 落到 0 / 无穷。
 *  ⚠️ 结果可能**比这一行的内容地板矮**（用户填了个很小的数）—— 那由 {@link rowHeightPatch}
 *    顶回地板，顶回去之后读到的百分比会比填的那个数大（「这一行不听话」是刻意的，
 *    与列那一轴 `rowsByRatio` 顶地板同一条口径）。 */
export function rowPxForPct(rh: readonly number[], row: number, pct: number): number {
  const i = Math.max(0, Math.min(rh.length - 1, Math.round(row)));
  const v = Math.max(1, Math.min(99, Math.round(Number(pct) || 0)));
  const other = rh.reduce((a, b, k) => (k === i ? a : a + b), 0);
  return Math.round((other * v) / (100 - v));
}

/* ------------------- 线框 · 底纹 · 斜线 · 逐边内边距 ------------------- */
/*  用户口径 2026-10-11「增强组件中的表格，做到类似word的功能」。
 *  🔴 这一节是**唯一的解析处**：渲染（`i-canvas-html.ts`）、编辑档虚线（`ICanvasEditor`）、
 *  DOCX、XLSX 四处都调它。各写一套的症状是「屏幕上有线、导出件里没有」，两边都不报错。 */

/** 一条线**归一化之后**的样子（三个字段都填满了，可以直接拼 CSS / OOXML）。 */
export interface ICanvasLine {
  style: 'solid' | 'dashed' | 'dotted' | 'double';
  weight: number;
  color: string;
}

/** 线的缺省（与 `rule` 那个元素同一套词：实线 / 1px / `#333`）。 */
export const TABLE_LINE_DEFAULT = { weight: 1, color: '#333333' } as const;

/** **一条线 → 归一化的线**；`undefined` = **这条边不画**。
 *
 *  ⚠️ 两个「不画」的来源在这里**合流**：`style: 'none'`（面板上明说的「这一条不要」）与
 *  `weight <= 0`（拖到 0 就是没有）。判据只有这一处 —— 别在渲染/导出里各写一个 `if`。 */
export function lineOf(line?: ICanvasTableLine | null): ICanvasLine | undefined {
  if (!line) return undefined;
  const weight = Math.max(0, Number(line.weight ?? TABLE_LINE_DEFAULT.weight) || 0);
  if (line.style === 'none' || weight <= 0) return undefined;
  return {
    style: line.style ?? 'solid',
    weight,
    color: line.color || TABLE_LINE_DEFAULT.color,
  };
}

/** **这一格四边的内边距**（px）。`pad` 是「四边一套」的简写，`padT/R/B/L` 逐边盖过它。
 *  ⚠️ 用 `??` 不用 `||`：`pad: 0`（贴着边框排）是**明写的意图**，不能被当成「没填」——
 *  与 `pad` 那一条老口径一字不差。 */
export function padSidesOf(table: ICanvasTableEl, cell?: ICanvasCell | null): { t: number; r: number; b: number; l: number } {
  const base = cell?.pad ?? table.pad ?? TABLE_DEFAULT_PAD;
  const side = (v: number | undefined) => Math.max(0, Number(v ?? base) || 0);
  return { t: side(cell?.padT), r: side(cell?.padR), b: side(cell?.padB), l: side(cell?.padL) };
}

/** 一格能报出的四条边。 */
export type ICanvasTableSide = 'top' | 'right' | 'bottom' | 'left';

/** 对面那一条边。 */
const OPPOSITE_SIDE: Record<ICanvasTableSide, ICanvasTableSide> = {
  top: 'bottom',
  bottom: 'top',
  left: 'right',
  right: 'left',
};

/** 一个格子自己的 `border` 是「四条边一套」还是「逐边」。
 *  判据：带 `top/right/bottom/left` 里任何一个键 ⇒ 逐边那种形状。 */
function isPerSide(b: ICanvasTableLine | ICanvasCellBorder): b is ICanvasCellBorder {
  return 'top' in b || 'right' in b || 'bottom' in b || 'left' in b;
}

/** **这一格自己**在这一条边上写的线（没写 ⇒ `undefined` = 跟随表级）。 */
function ownSideOf(cell: ICanvasCell, side: ICanvasTableSide): ICanvasTableLine | undefined {
  const b = cell.border;
  if (!b) return undefined;
  return isPerSide(b) ? b[side] : b;
}

/** 跨过这条边的**对面那一格**（连着它该看的那条边）。出界 / 没人 ⇒ `null`。 */
function acrossOf(
  el: ICanvasTableEl,
  r: number,
  c: number,
  cs: number,
  rs: number,
  side: ICanvasTableSide,
): { cell: ICanvasCell; side: ICanvasTableSide } | null {
  const at =
    side === 'top'
      ? r > 0
        ? anchorAt(el, r - 1, c)
        : null
      : side === 'bottom'
        ? r + rs < rowsOf(el)
          ? anchorAt(el, r + rs, c)
          : null
        : side === 'left'
          ? c > 0
            ? anchorAt(el, r, c - 1)
            : null
          : c + cs < colsOf(el)
            ? anchorAt(el, r, c + cs)
            : null;
  return at ? { cell: at.cell, side: OPPOSITE_SIDE[side] } : null;
}

/** **一条边到底画什么线** —— 全族**唯一**的判据（渲染 / 编辑档虚线 / DOCX / XLSX 都调它）。
 *
 *  `(r, c)` 是这一格的**锚点**，`cs`/`rs` 是它的跨距（缺省 1）。次序：
 *   ① 这一格这条边自己写了 ⇒ 用它（写了 `none` 就是**明说不画**，不再往下问）；
 *   ② **对面那一格**在它那条边上写了 ⇒ 用它 —— 相邻两格共用的是一条边，
 *      不能让哪一边单独说了算（否则两边各画一条、粗细不一）；
 *   ③ 这条边是**表的外沿**（第 0 行 / 第 0 列 / 最后一行 / 最后一列）⇒ 表级 `outer`；
 *   ④ 其余 ⇒ 表级 `inner`。
 *  `undefined` = **这条边不画**（表级也没设过，就是 2026-10-10 那一版的样子）。 */
export function edgeLineOf(
  el: ICanvasTableEl,
  r: number,
  c: number,
  side: ICanvasTableSide,
  cs = 1,
  rs = 1,
): ICanvasLine | undefined {
  const cell = gridOf(el)[r]?.[c];
  if (cell) {
    const own = ownSideOf(cell, side);
    if (own) return lineOf(own); // 「明说不画」（`none`）也在这里收口：`lineOf` 给 undefined
  }
  const across = acrossOf(el, r, c, cs, rs, side);
  if (across) {
    const other = ownSideOf(across.cell, across.side);
    if (other) return lineOf(other);
  }
  const outer =
    side === 'top'
      ? r === 0
      : side === 'bottom'
        ? r + rs >= rowsOf(el)
        : side === 'left'
          ? c === 0
          : c + cs >= colsOf(el);
  return lineOf(outer ? el.border?.outer : el.border?.inner);
}

/** **这一格该画哪几条边、各画什么**（渲染用）。
 *
 *  🔴 **共用的那条边只画一次**：每条边由**靠上 / 靠左**的那一格负责，只有**最右一列 / 最下一行**
 *  的格子才补画自己的 `right` / `bottom`（它们右边/下边没有邻居来接）。
 *  不这么分的话相邻两格会各画一条，而 `edgeLineOf` 的两处调用（A 的右 vs B 的左）**优先级是
 *  镜像的**（各自先看自己）⇒ 两格都写了这条边时画出来是「粗细不一的双线」。
 *  ⚠️ `undefined` = 这条不画；返回的线**已经归一化**，直接拼 CSS 就行。 */
export function cellEdgesOf(el: ICanvasTableEl, box: ICanvasTableCellBox): Record<ICanvasTableSide, ICanvasLine | undefined> {
  const at = (side: ICanvasTableSide) => edgeLineOf(el, box.r, box.c, side, box.cs, box.rs);
  return {
    top: at('top'),
    left: at('left'),
    // 右/下只在**没有邻居来接**的位置画（不然就是重复那一条）
    right: box.c + box.cs >= colsOf(el) ? at('right') : undefined,
    bottom: box.r + box.rs >= rowsOf(el) ? at('bottom') : undefined,
  };
}

/** **这一格四条边上「有没有画出来的线」**（编辑档那把虚线尺子用）。
 *
 *  与 {@link cellEdgesOf} 的差别有两处，都是**因为它伺候的是尺子、不是排版**：
 *   · 那个按「共用的边只画一次」省字节，这里四条边都要问 —— 尺子是一整个框，
 *     少一条边就是少一个提示；
 *   · 共用的那条边**两边都要问**：只要有一格在这条边上画得出线，这条边上就有真线，
 *     虚线（哪怕只有 1px）压在真线上会显脏。所以右/下额外镜像问一次对面那一格。
 *  🔴 判据仍然只有 {@link edgeLineOf} 一处 —— 别在这里另写一套「外侧/内侧」。 */
export function drawnEdgesOf(el: ICanvasTableEl, box: ICanvasTableCellBox): Record<ICanvasTableSide, boolean> {
  const at = (r: number, c: number, side: ICanvasTableSide) => !!edgeLineOf(el, r, c, side, box.cs, box.rs);
  const right = at(box.r, box.c, 'right') || (box.c + box.cs < colsOf(el) && at(box.r, box.c + box.cs, 'left'));
  const bottom = at(box.r, box.c, 'bottom') || (box.r + box.rs < rowsOf(el) && at(box.r + box.rs, box.c, 'top'));
  return { top: at(box.r, box.c, 'top'), right, bottom, left: at(box.r, box.c, 'left') };
}

/** **这一格四条边上真正生效的线** —— 四条**都问**（不像 {@link cellEdgesOf} 那样省掉「有邻居来接」
 *  的那两条：那个是渲染，共用边只画一次）。
 *  🔴 逐格覆盖与斜线取色**都从这里出发**：两处各问一遍的话，同一格在同一个问题上会算出两个答案，
 *  而这种错两边都不报错。 */
export function cellSideLinesOf(
  el: ICanvasTableEl,
  box: ICanvasTableCellBox,
): Record<ICanvasTableSide, ICanvasLine | undefined> {
  const at = (side: ICanvasTableSide) => edgeLineOf(el, box.r, box.c, side, box.cs, box.rs);
  return { top: at('top'), right: at('right'), bottom: at('bottom'), left: at('left') };
}

/** 斜线表头那一笔用**什么颜色**：这一格**上边**那条线，没有才轮到左边。
 *  ⚠️ 与画布同一条判据 —— `diagHtml`（`i-canvas-html.ts`）收到的正是 `e.top ?? e.left`
 *  （它手上已经有解好的四条边，所以那边是就地写的）。两处不合一的话，屏幕上一条墨线、
 *  导出件里换成另一格色，而两边都不报错。没线 ⇒ `undefined`（导出件那边落缺省墨色）。 */
export function diagInkOf(el: ICanvasTableEl, box: ICanvasTableCellBox): string | undefined {
  const sides = cellSideLinesOf(el, box);
  return (sides.top ?? sides.left)?.color;
}

/** **这一格在 DOCX 里要不要单独写一份 `w:tcBorders`**，要的话四条边各是什么。
 *
 *  🔴 **返回 `undefined` = 一个字都不写**：这一格四条边与**表级**那条一模一样 ⇒ 交给
 *  `w:tblBorders` 就好。老规矩（「逐格一律不写 `w:tcBorders`」）正是为了**别盖掉** `w:tblBorders` ——
 *  无脑逐格写一发，表级那套线会被逐格那条 `single` 当场盖回来。所以判据是**「与表级有没有差」**，
 *  不是「这一格有没有写 `border`」：
 *   · 相邻两格共用的那条边，**两边算出来的值恒等**（`edgeLineOf` 会看对面那一格）⇒ 两格都写也不打架；
 *   · 只有**一边**写了逐格覆盖时，**两边都会判出「与表级有差」**（对面那格问到的正是它的覆盖值）
 *     ⇒ 两边都写。只让写的那一格写的话，Word 那个「共用的边由先出现的那一格说了算」的规矩
 *     会把另一格继承来的表级线拿上来，屏幕上那条线在导出件里就没了，而两边都不报错。
 *  ⚠️ 四条边**全给**（含 `undefined` 那些）—— 只给「有线的」那几条的话，这一格自己写死的
 *  `none` 就当不上话，表级那条线会从缝里漏出来。 */
export function cellBorderOverrideOf(
  el: ICanvasTableEl,
  box: ICanvasTableCellBox,
  /** 四条边解出来的结果 —— 调用者手上已经有了就传进来，别让同一格解两遍。 */
  eff: Record<ICanvasTableSide, ICanvasLine | undefined> = cellSideLinesOf(el, box),
): Record<ICanvasTableSide, ICanvasLine | undefined> | undefined {
  /** **表级**在这一条边上给的是什么（与 `edgeLineOf` 的③④同一条判据：外沿看 `outer`、其余看 `inner`）。 */
  const level = (side: ICanvasTableSide): ICanvasLine | undefined => {
    const outer =
      side === 'top'
        ? box.r === 0
        : side === 'bottom'
          ? box.r + box.rs >= rowsOf(el)
          : side === 'left'
            ? box.c === 0
            : box.c + box.cs >= colsOf(el);
    return lineOf(outer ? el.border?.outer : el.border?.inner);
  };
  const differ = (['top', 'right', 'bottom', 'left'] as ICanvasTableSide[]).some((s) => !sameOneLine(eff[s], level(s)));
  return differ ? eff : undefined;
}

/** 边框那一排**预设**（用户口径 2026-10-11）：说到底只是**哪几条线打开**。
 *  · `outer` = 这一片的**外沿**（整表时就是表的四边，选了格子就是那一片的框）；
 *  · `inner` = 里面那些**共用的边**。
 *  与 OOXML 的 `w:tblBorders` 同一个分法 —— 表级 `border` 那个 `{outer, inner}` 形状正是它。 */
export type ICanvasTablePreset = 'none' | 'outer' | 'inner' | 'grid';
/** 预设 → 两条线各开不开。**次序就是面板上那一排的次序。** */
const PRESET_ON: Record<ICanvasTablePreset, { outer: boolean; inner: boolean }> = {
  none: { outer: false, inner: false },
  outer: { outer: true, inner: false },
  inner: { outer: false, inner: true },
  grid: { outer: true, inner: true },
};
export const I_CANVAS_TABLE_PRESETS: readonly ICanvasTablePreset[] = ['none', 'outer', 'inner', 'grid'];

/** 预设 → 两条线各开不开（面板上那颗高亮之后要拿它推「另一条还是不是开的」）。 */
export const presetBitsOf = (p: ICanvasTablePreset): { outer: boolean; inner: boolean } => PRESET_ON[p];

/** 反过来：两条线开不开 → 最近的那颗预设（`{false,false}` ⇒ `'none'`）。
 *  ⚠️ **它不是单射的逆**：`none` 那一档两条都关，别的三档一一对应。 */
export const presetNameOf = (outer: boolean, inner: boolean): ICanvasTablePreset =>
  outer && inner ? 'grid' : outer ? 'outer' : inner ? 'inner' : 'none';

/** **底纹色板**（用户口径 2026-10-11「底纹 / 单元格背景色」）。
 *
 *  ⚠️ 与 {@link I_CANVAS_HF_COLORS}（页眉页脚/文字色，那一套是**字**的颜色、都是深色）**不是一回事**：
 *  底纹是**背景**，深色会把格里的字吃掉 —— 所以这一套以浅色为主，最后才留一格深灰。
 *  ⚠️ 面板上写进 `cell.fill` 时只认 `#rrggbb`（渲染那一层有白名单，别的写法直接丢）。 */
export const I_CANVAS_TABLE_FILLS: readonly string[] = [
  '#f2f2f2',
  '#fde8e8',
  '#fef3c7',
  '#e6f4ea',
  '#e8f0fe',
  '#f3e8fd',
  '#ffffff',
  '#d9d9d9',
];

/** 一条线补成完整的（缺省实线 / 1px / `#333`）—— 写进模型的那一份。 */
const fullLine = (l?: ICanvasTableLine): ICanvasTableLine => ({ ...TABLE_LINE_DEFAULT, ...l, style: l?.style ?? 'solid' });

/** 表级 `border` 里两条线**开没开**（`undefined` / `style:'none'` / `weight:0` 都算没开）。 */
const tableLineOn = (el: ICanvasTableEl, which: 'outer' | 'inner') => !!lineOf(el.border?.[which]);

/** 两条**单个的**线语义相同吗（字段缺省补齐之后再比）。 */
function sameOneLine(a?: ICanvasTableLine | null, b?: ICanvasTableLine | null): boolean {
  if (!a || !b) return !a && !b;
  return (
    (a.style ?? 'solid') === (b.style ?? 'solid') &&
    (a.weight ?? TABLE_LINE_DEFAULT.weight) === (b.weight ?? TABLE_LINE_DEFAULT.weight) &&
    (a.color ?? TABLE_LINE_DEFAULT.color) === (b.color ?? TABLE_LINE_DEFAULT.color)
  );
}

/** **表级**那个 `{outer, inner}` 形状比一比（两条线各自按 {@link sameOneLine} 算）。 */
function sameTableBorder(a?: ICanvasTableBorder | null, b?: ICanvasTableBorder | null): boolean {
  return sameOneLine(a?.outer, b?.outer) && sameOneLine(a?.inner, b?.inner);
}

/** 两个 `border` 值语义相同吗（**键序无关**，整格一条线 vs 逐边四条也算得清楚）。
 *
 *  🔴 别用 `JSON.stringify` 比：`{weight,color,style}` 与 `{style,weight,color}` 是同一个东西、
 *  字符串却不同 ⇒ 每点一次都当「变了」，白记一步撤销、`patchCells` 那道同一性闸也一起废掉。
 *  ⚠️ 只比**字段本身**，不按 `lineOf` 归一化：`{style:'none'}` 与 `{weight:0}` 画出来一样、
 *  这里判不同 ⇒ 照样写一次。宁可多写一次，也别让「明说不画」与「粗细为 0」互相顶掉。 */
function sameBorder(
  a?: ICanvasTableLine | ICanvasCellBorder | null,
  b?: ICanvasTableLine | ICanvasCellBorder | null,
): boolean {
  if (!a || !b) return !a && !b;
  const ap = isPerSide(a);
  if (ap !== isPerSide(b)) return false;
  if (ap && isPerSide(b)) {
    return (['top', 'right', 'bottom', 'left'] as ICanvasTableSide[]).every((s) => sameOneLine(a[s], b[s]));
  }
  return sameOneLine(a as ICanvasTableLine, b as ICanvasTableLine);
}

/** **把这一片的边框设成某个预设** —— 面板那四颗预设**只走这一个入口**。
 *
 *  · `range === null` ⇒ **整表**：写表级 `border`（`none` 时把那个键**删掉**，不留空壳）；
 *  · 否则 ⇒ 写那几格自己的 `border`，**逐边**：这一片的外沿走 `outer`、里面的走 `inner`，
 *    没打开的那条线写成 `{style:'none'}`（明说「这条不要」）—— 选区的框才真的是个框。
 *  · 四边恰好一样时写**整格一条线**那种简写（`{style,weight,color}`）而不是四个键：
 *    一格一套时读起来就是它，也没必要摊成四条。
 *  · 🔴 **没变就返回原对象**（`patchCells` 同一条）：`pushHistory` 只在 `next === present`
 *    时早退，没变也写进去就是白记一步撤销。
 *  ⚠️ 这一片里的格按**相交**算（与 `selectionBoxOf` 同一条口径）：拖选半个合并格时那一格
 *  整格都算在内，不然「改的是整格、只有半格变了」。 */
export function setTableBorderPreset(
  el: ICanvasTableEl,
  range: ICanvasCellRange | null,
  preset: ICanvasTablePreset,
  outer?: ICanvasTableLine,
  inner?: ICanvasTableLine,
): ICanvasTableEl {
  const on = PRESET_ON[preset];
  if (!range) {
    // 「无」= **把那个键删掉**（不是留一个 `border: undefined` 的空壳）：仓库的老口径是
    // 「清除用删空字段」，而「有没有 `border` 键」正是存量 `.ick` 判定要不要画线的那一条。
    if (!on.outer && !on.inner) {
      if (el.border === undefined) return el;
      const next = { ...el };
      delete next.border;
      return next;
    }
    const border: ICanvasTableBorder = {};
    if (on.outer) border.outer = fullLine(outer);
    if (on.inner) border.inner = fullLine(inner);
    // 同一条「没变就返回原对象」的闸（整表这条路也要）：反复点同一颗预设不该记撤销
    return sameTableBorder(el.border, border) ? el : { ...el, border };
  }
  const { r0, r1, c0, c1 } = normRange(el, range);
  const grid = gridOf(el).map((row) => [...row]);
  let hit = false;
  for (const box of tableBoxes(el).flat()) {
    // 相交的锚点格才算在内（不是「锚点落在选区内」）
    if (box.r > r1 || box.r + box.rs - 1 < r0 || box.c > c1 || box.c + box.cs - 1 < c0) continue;
    const cell = grid[box.r]?.[box.c];
    if (!cell) continue;
    /** 这一格的这条边在**这一片的边界**上吗（用它自己的跨距算，合并格才不会被算成内部边） */
    const edgeOnRange = (side: ICanvasTableSide) =>
      side === 'top'
        ? box.r <= r0
        : side === 'bottom'
          ? box.r + box.rs - 1 >= r1
          : side === 'left'
            ? box.c <= c0
            : box.c + box.cs - 1 >= c1;
    const sides = (['top', 'right', 'bottom', 'left'] as ICanvasTableSide[]).map((side) => {
      const want = edgeOnRange(side) ? on.outer : on.inner;
      return want ? fullLine(edgeOnRange(side) ? outer : inner) : ({ style: 'none' } as ICanvasTableLine);
    });
    const same = sides.every((s) => sameOneLine(s, sides[0]!));
    const next: ICanvasTableLine | ICanvasCellBorder = same
      ? sides[0]!
      : { top: sides[0], right: sides[1], bottom: sides[2], left: sides[3] };
    if (sameBorder(cell.border, next)) continue;
    grid[box.r]![box.c] = { ...cell, border: next };
    hit = true;
  }
  return hit ? { ...el, grid } : el;
}

/** 这一格四条边**各写的是什么**（`undefined` = 这一条**没写**，读的时候按 {@link edgeLineOf} 往下问）。
 *
 *  🔴 **写之前必须先摊平**：一格存着「四条边一套」的**简写**（`{style,weight,color}`）时，只改一条边
 *  就得把另外三条**显式写下来** —— 直接写 `{top: 新的}` 的话，剩下那三条当场变回表级的线
 *  （用户看到的是「我只改了上边，怎么三条边一起没了」）。 */
function cellSidesOf(cell: ICanvasCell): Record<ICanvasTableSide, ICanvasTableLine | undefined> {
  const b = cell.border;
  if (!b) return { top: undefined, right: undefined, bottom: undefined, left: undefined };
  return isPerSide(b) ? { top: b.top, right: b.right, bottom: b.bottom, left: b.left } : { top: b, right: b, bottom: b, left: b };
}

/** 摊平过的四条边**收回成一个 `border` 值**：只留**真有值**的那几条 —— `undefined` 的键一个都不落。
 *  ⚠️ 那三个 `right: undefined` 看着无害，其实是**两个**毛病：① 仓库口径是「清除用删空字段」，
 *  「明说没有」写成 `{style:'none'}`、**跟随表级**写成**键不在**，两者是两件事，留个 `undefined`
 *  的键读起来像第三件事；② 存盘时 `JSON.stringify` 又把它们丢掉 ⇒ **同一个值盘上与内存里两个形状**，
 *  而这一族（`cellSidesOf` / `isPerSide` / `sameBorder`）整天在这个值上做同一性判断。 */
function sidesOut(v: Record<ICanvasTableSide, ICanvasTableLine | undefined>): ICanvasCellBorder {
  const out: ICanvasCellBorder = {};
  for (const s of ['top', 'right', 'bottom', 'left'] as ICanvasTableSide[]) if (v[s] !== undefined) out[s] = v[s];
  return out;
}

/** **逐边写**（用户口径 2026-10-12 第一百零七轮：「要支持设单元格四条边框单独设置」；追问钉死做法
 *  ＝「**边框刷：先选边，再设线**」）—— 把 `sides` 里那几条边设成 `line`，**没点亮的边一格不动**。
 *
 *  · `line` 是**半条**（`Partial`）：缺的字段按 {@link fullLine} 补（缺省实线 / 1px / `#333`）。
 *    「这条边不要」写成 `{style:'none'}`（与预设那条口径一致）—— 它与 `'outer'`/`'inner'` 那排预设
 *    不是一回事：预设管的是「哪几条边**属于这一片的外沿/内部**」，这一支管的是「**这一格的这一条边**
 *    长什么样」—— 所以它**不认 `edgeOnRange`**（用户在格子上点亮「上」就是要改这一格的上边）。
 *  · 写的是**每一格自己的 `border`**（逐边或塌回整格一条，见下），**不写表级**：表级那个
 *    `{outer, inner}` 形状只分「外沿 / 内部」两档，**表达不了四条边各不相同**这件事。
 *  · 四边最终一样时**塌回整格一条线**那种简写（与 {@link setTableBorderPreset} 同一条）：
 *    一格一套时读起来就是它，也没必要摊成四条。
 *  · 这一片里的格按**相交**算（与 `selectionBoxOf` 同一条口径）。
 *  · 🔴 **没变就返回原对象**：`pushHistory` 只在 `next === present` 时早退，没变也写进去就是白记一步撤销。 */
export function setCellSides(
  el: ICanvasTableEl,
  range: ICanvasCellRange,
  sides: readonly ICanvasTableSide[],
  line: Partial<ICanvasTableLine>,
): ICanvasTableEl {
  if (sides.length === 0) return el;
  const write: ICanvasTableLine = fullLine(line);
  const { r0, r1, c0, c1 } = normRange(el, range);
  const grid = gridOf(el).map((row) => [...row]);
  let hit = false;
  for (const box of tableBoxes(el).flat()) {
    if (box.r > r1 || box.r + box.rs - 1 < r0 || box.c > c1 || box.c + box.cs - 1 < c0) continue;
    const cell = grid[box.r]?.[box.c];
    if (!cell) continue;
    const cur = cellSidesOf(cell);
    const next = { ...cur };
    for (const s of sides) next[s] = write;
    const all = (['top', 'right', 'bottom', 'left'] as ICanvasTableSide[]).every((s) => sameOneLine(next[s], next.top));
    const border: ICanvasTableLine | ICanvasCellBorder = all && next.top ? next.top : sidesOut(next);
    if (sameBorder(cell.border, border)) continue;
    grid[box.r]![box.c] = { ...cell, border };
    hit = true;
  }
  return hit ? { ...el, grid } : el;
}

/** **读回来**：这一片（`null` = 整表）现在是哪一个预设；几种情形都对不上 ⇒ `undefined`。
 *
 *  🔴 **两个问题是两个问题，所以两条路**（用户口径 2026-10-11「别猜」）：
 *  · `range === null`（面板没在选格子）问的是「**表级那条定义**是什么」——
 *    直接读 `el.border` 那两个键。这是**唯一有确切答案**的问法：点预设写的就是它，
 *    而「屏幕上看起来像什么」会被逐格覆盖搅乱（某一格明说 `none`，整表就被读成「说不清」）。
 *  · 有选区时问的是「**这几格现在看起来是什么**」—— 读画出来那四条边
 *    （{@link drawnEdgesOf}，最终仍是 `edgeLineOf`）。不另写一套「看模型里写了什么」，
 *    否则面板上高亮的那颗与屏幕上的线会分家。
 *  ⚠️ 选一格时读到的只能是 `none` / `outer`：单格的「外沿」就是它自己四条边、
 *  一条内部边都没有 ⇒ 与「网格」写出来的模型**一模一样**（同一颗读数，不是猜错）。
 *  · 选区那条路：这一片里每一格都要**读得出同一个预设**才算 —— 有一格不一样就 `undefined`。 */
export function tableBorderPresetOf(el: ICanvasTableEl, range: ICanvasCellRange | null): ICanvasTablePreset | undefined {
  if (!range) {
    const outer = tableLineOn(el, 'outer');
    const inner = tableLineOn(el, 'inner');
    return outer && inner ? 'grid' : outer ? 'outer' : inner ? 'inner' : 'none';
  }
  const { r0, r1, c0, c1 } = normRange(el, range);
  let seen: ICanvasTablePreset | undefined;
  let any = false;
  for (const box of tableBoxes(el).flat()) {
    if (box.r > r1 || box.r + box.rs - 1 < r0 || box.c > c1 || box.c + box.cs - 1 < c0) continue;
    const ed = drawnEdgesOf(el, box);
    const peri = [box.r <= r0, box.c + box.cs - 1 >= c1, box.r + box.rs - 1 >= r1, box.c <= c0]; // 上右下左
    const has = [ed.top, ed.right, ed.bottom, ed.left];
    // 外沿那几条**全都有线**吗 / 里面那几条**全都有线**吗。
    // 🔴 「里面那几条」**得真的有边**才算数：1×1 的表四条边全是外沿，
    //    那时 `inner` 是空集 —— 让它空着手算「全都有线」的话，
    //    只写了 `{outer}` 的一格表会被读成「网格」（两颗预设画出来一模一样，读数却是错的）。
    const outerOk = peri.every((p, i) => !p || has[i]);
    const innerOk = peri.some((p) => !p) && peri.every((p, i) => p || has[i]);
    const anyLine = has.some(Boolean);
    const one: ICanvasTablePreset | undefined = !anyLine
      ? 'none'
      : outerOk && innerOk
        ? 'grid'
        : outerOk
          ? 'outer'
          : innerOk
            ? 'inner'
            : undefined;
    if (one === undefined) return undefined; // 四边缺一条 ⇒ 不猜
    if (any && one !== seen) return undefined;
    seen = one;
    any = true;
  }
  return any ? seen : undefined;
}

/** 斜线表头：`'tlbr'` 左上→右下 · `'trbl'` 右上→左下 · `'both'` 两条。没设 ⇒ `undefined`。 */
export function diagOf(cell?: ICanvasCell | null): 'tlbr' | 'trbl' | 'both' | undefined {
  const d = cell?.diag;
  return d === 'tlbr' || d === 'trbl' || d === 'both' ? d : undefined;
}

/** 这一格**生效的「格里的字靠哪边」**（2026-10-11 起「水平对齐」的全部意思）——
 *  **一处解析**，渲染（`i-canvas-html.ts` 的 `text-align`）与就地编辑框（`ICanvasEditor`
 *  那颗 `CanvasRichField`）两处都调它。三档，没有「撑满」（用户口径：「表格的水平对齐不生效…
 *  按 Word 那套：**排格里的字**」）。
 *
 *  🔴 它吐的是**文字件那一套词**（`ICanvasAlign`：`left`/`center`/`right`）—— 两个调用处要的
 *  都是能直接当 CSS 用的值（模型里那个字段是 `ICanvasFlowAlign`，两套词别在这里混）。
 *  🔴 它与导出的 Word **同一句判据**（`i-canvas-docx.ts` 的 `cellJcOf(cell.align)` → `w:jc`）：
 *  两处各写一套的症状就是这一轮要治的那个毛病 —— 画布上不动、Word 里却居中了。
 *  · **缺省（含存量 `.ick` 里的 `'stretch'`）⇒ `undefined`** = 「这一格没说过字要靠哪边」，
 *    于是**不动**子件自己那个对齐（老文件逐字节不变，见 `ICanvasBoxLayout.align` 那条）。
 *  · 逐格那一份优先；没写才看**整表那一份** —— 那是老「容器」迁过来的遗留
 *    （`i-canvas-doc.ts` 的 `tableFromBlock` 把旧容器的 `align` 同时写在格子和表上）。
 *    面板「不选格时改整张表」走的是 `patchCells`（**逐格写明**），所以那一档照样改得动。 */
export function cellAlignOf(table: ICanvasTableEl, cell?: ICanvasCell | null): ICanvasAlign | undefined {
  // 🔴 **「自由」格里不吃对齐**（用户口径 2026-10-11 第八十二轮：「设置成自由后应该要禁用对齐方式，
  //    **不受对齐方式约束**」）：自由档的件各按**自己的 `x`** 摆（`i-canvas-flow.ts` 排布那一支
  //    在 `layout === 'stack'` 时整片跳过靠边/分栏），再叠一层 `text-align` 就是**两套定位打架**
  //    —— 面板灰着、渲染却还认，那叫「换了个样子」，不叫禁用。见 {@link cellFreeOf}。
  if (cellFreeOf(table, cell)) return undefined;
  const a = cell?.align ?? table.align;
  return a === 'start' ? 'left' : a === 'center' ? 'center' : a === 'end' ? 'right' : undefined;
}

/** 这一格是不是**「自由」档**（`layout: 'stack'`）—— 逐格那一位优先，没写才看整表那一份，
 *  与 `i-canvas-flow.ts` 的 `boxEnvOf`（`cell?.layout ?? box.layout ?? 'column'`）**同一句话**。
 *
 *  🔴 **一处解析**：`cellAlignOf` / `cellContentOffset`（画布渲染、就地编辑框、拆表摊平、
 *  DOCX 逐件定位）、DOCX 的 `w:jc`、XLSX 的 `ha`/`va` 全问它。各写一套的症状就是这一轮要治的
 *  那个毛病 —— **面板上灰了、导出件里还在居中**。
 *  ⚠️ 缺省是 `'column'`（**不是**「自由」）：老文件没有这一位 ⇒ 逐字节不变。 */
export function cellFreeOf(table: ICanvasTableEl, cell?: ICanvasCell | null): boolean {
  return (cell?.layout ?? table.layout ?? 'column') === 'stack';
}

/** 这张表**有没有要画的东西**（框线 / 底纹 / 斜线里的任何一样）。
 *
 *  🔴 渲染靠它决定**吐不吐那一层格子**：一条线一块底纹都没有的表 ⇒ **一个字节都不吐**，
 *  与 2026-10-10 那一版**逐字节相同**（`i-canvas-html.spec.ts` 里那道手写老 HTML 的闸指着它）。
 *  ⚠️ 只写了 `none` 的格子**不算「有要画的」** —— 那只是把表级那条线拿掉，
 *  而表级那一条要是存在，上面第一句已经返回 `true` 了。 */
export function hasCellPaint(el: ICanvasTableEl): boolean {
  if (lineOf(el.border?.outer) || lineOf(el.border?.inner)) return true;
  for (const row of gridOf(el)) {
    for (const cell of row) {
      if (!cell) continue;
      if (cell.fill) return true;
      if (diagOf(cell)) return true;
      const b = cell.border;
      if (!b) continue;
      const one = isPerSide(b) ? lineOf(b.top) || lineOf(b.right) || lineOf(b.bottom) || lineOf(b.left) : lineOf(b);
      if (one) return true;
    }
  }
  return false;
}

/** 一格**内容区**要多少高：格子里那些件的下缘 + 下内边距（至少 {@link TABLE_MIN_ROW_H}）。
 *
 *  ⚠️ 只量**下缘**（`y + h`），不量 `h` 之和 —— 件可以上下叠着画，那样量出来的高是虚的。
 *  ⚠️ 格子里还没排过（件还是迁移/新建时给的坐标）也照量：`reflow` 排完会重算一遍，
 *  而这里给的数只用来定行高，不写回模型。
 *  🔴 **画不出东西的件不算**（`drawsNothing`，与 `inFlow` 同一份判据）：那些件一个像素都
 *  画不出来，也不参与排版（见 `i-canvas-flow.ts` 的 `inFlow`）—— 这里若还把它们算进来，
 *  这一格的「内容高」就凭空高出半格，**垂直对齐的富余被吃掉一半**：可见的字落在中线以下
 *  （用户口径：「合并单元格的垂直对齐不正确」）。两边同源是硬要求：
 *  一个说「不占版面」、一个说「占了 40px」，`cellContentOffset` 那个 `slack` 就永远是错的。 */
export function cellNeedH(el: ICanvasTableEl, cell: ICanvasCell | null | undefined): number {
  const kids = (cell?.children ?? []).filter((c) => !drawsNothing(c));
  if (kids.length === 0) return TABLE_MIN_ROW_H;
  const bottom = Math.max(0, ...kids.map((c) => (Number(c.y) || 0) + (Number(c.h) || 0)));
  // ⚠️ 只加**下**内边距：件的 `y` 里已经含着上内边距（排版器从 `padT` 起排）
  return Math.max(TABLE_MIN_ROW_H, Math.round(bottom + padSidesOf(el, cell).b));
}

/** **每一行多高**（px）—— 由格内容算出来（Word/WPS 那个脾气：行高跟着内容长）。
 *
 *  跨行的格子（`rs > 1`）分两趟：
 *   ① 先量所有**不跨行**的格子 ⇒ 各行的底；
 *   ② 再按 `r` 递增处理跨行的：它要的高超过所跨那几行之和时，**把差额平摊给这几行**
 *      （余数给最后一行）。平摊而不是全给最后一行 —— 后者会让「一个高三行的合并格」
 *      把上面两行压得死死的、最后一行撑成一大块。
 *  ⚠️ 相交的跨行区间之间是**近似**（先处理的先摊），但它**只长不缩**、而且完全由格内容决定
 *  ⇒ 同一份模型跑两遍结果一样（幂等），不会每存一次盘就长一截。
 *
 *  🔴 **它只按内容算，不看 `el.h`**（要看 `el.h` 的是 {@link rowHeightsOf}）：
 *  这两个数必须分开，否则与 `reflow` 写回 `el.h` 成环 —— 「内容定高、高又反过来定行高」
 *  会让每次存盘都长一截（这一族最难查的那类）。 */
export function baseRowHeightsOf(el: ICanvasTableEl): number[] {
  const rows = rowsOf(el);
  const grid = gridOf(el);
  const h: number[] = new Array(rows).fill(TABLE_MIN_ROW_H);
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < grid[r].length; c += 1) {
      const cell = grid[r][c];
      if (!cell || rsOf(cell) > 1) continue;
      h[r] = Math.max(h[r], cellNeedH(el, cell));
    }
  }
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < grid[r].length; c += 1) {
      const cell = grid[r][c];
      if (!cell || rsOf(cell) <= 1) continue;
      const span = Math.min(rsOf(cell), rows - r);
      const need = cellNeedH(el, cell);
      const have = h.slice(r, r + span).reduce((a, b) => a + b, 0);
      if (need <= have) continue;
      const add = need - have;
      const per = Math.floor(add / span);
      let rem = add - per * span;
      for (let k = 0; k < span; k += 1) {
        h[r + k] += per;
        if (k === span - 1) {
          h[r + k] += rem;
          rem = 0;
        }
      }
    }
  }
  return h;
}

/** 表格**内容**要多少高（各行之和，不看 `el.h`）。`reflow` 拿它把 `el.h` 撑上去（只长不缩）。 */
export function contentHOf(el: ICanvasTableEl): number {
  return baseRowHeightsOf(el).reduce((a, b) => a + b, 0);
}

/** **哪几行里住着「高＝撑满剩余」的子件**（`autoH: 'fill'`，用户口径 2026-10-11 第八十四轮：
 *  「图片的高也要支持撑满」＋「是单元格里面的」）。
 *
 *  🔴 **它是行高分配的那条分界线**（见 {@link rowHeightsOf}）：撑满的子件被排版铺满整格之后，
 *  它自己的 `h` 就是这一格的高 ⇒ `cellNeedH` 量出来的 `base` 恰好等于**这一行现在的高**。
 *  再让这一行去分 `el.h` 的富余，就成了「撑满的那一格把整张表的富余全吃掉」
 *  ——真机症状是一按「撑满」，**其余各行当场塌回内容高**、表变得一头沉。
 *  所以：**这几行原地不动**（它们的高由那一格自己说了算），富余分给其余的行。
 *
 *  ⚠️ **跨行的格子**（`rs > 1`）算进**它所跨的每一行**：它的高本来就是那几行之和。
 *  ⚠️ 判据只看 `autoH` 一档，与 `autoW` 无关（宽那一轴由列宽定，与行高这条链没有关系）。 */
export function fillHRowsOf(el: ICanvasTableEl): boolean[] {
  const rows = rowsOf(el);
  const grid = gridOf(el);
  const out: boolean[] = new Array(rows).fill(false);
  for (let r = 0; r < rows; r += 1) {
    for (const cell of grid[r]) {
      if (!cell || !(cell.children ?? []).some((k) => autoModeOf(k.autoH) === 'fill')) continue;
      const span = Math.min(rsOf(cell), rows - r);
      for (let k = 0; k < span; k += 1) out[r + k] = true;
    }
  }
  return out;
}

/** **真正画出来的行高**（渲染、命中、导出三处共用这一份）。
 *
 *  = {@link baseRowHeightsOf}（内容算的），再把 `el.h` 比它**多出来的那一截摊给各行** ——
 *  于是「把表格的下边缘往下拖」自然就是「行都高一点」（Word/WPS 拖行高那个脾气），
 *  而且表格的框与画出来的表**永远等大**（不拖时 `el.h` 就是内容高）。
 *  ⚠️ 多出来的按**各行的比例**摊（高行恒比矮行高），余数给最后一行 —— 四舍五入到每行
 *  会让合计与 `el.h` 差几个像素，「框比表大一圈」就是那么来的。 */
export function rowHeightsOf(el: ICanvasTableEl): number[] {
  const base = baseRowHeightsOf(el);
  const sum = base.reduce((a, b) => a + b, 0);
  const want = Math.round(Number(el.h) || 0);
  // **行高占比**（`rowH`）：多出来的那一截按**用户给的占比**分，而不是按内容底的比例。
  // 长度对不上 / 全 0 / 没给 ⇒ 当「没设」，走下面那条老路（**老表逐字节不变**）。
  const ratios = el.rowH && el.rowH.length === base.length ? el.rowH.map((v) => Math.max(0, Number(v) || 0)) : null;
  if (ratios && ratios.some((v) => v > 0) && sum > 0 && want > sum) {
    return rowsByRatio(base, ratios, want);
  }
  if (want <= sum || sum <= 0) return base;
  const extra = want - sum;
  // 🔴 **富余给谁**（2026-10-11 第八十四轮）：住着「高＝撑满剩余」子件的那几行**原地不动**
  //    （它们的高由那一格自己顶出来，见 {@link fillHRowsOf}），富余按 `base` 的比例
  //    **分给其余各行**。
  //    · 一行都不是撑满 / **全是**撑满 ⇒ `takers` 就是全部行 ⇒ 与改动前**逐字节相同**
  //      （老表一个像素不动；「全撑满」那一档也只能这么分，否则富余没人要、合计对不上 `el.h`）。
  //    · 顺带把「按下撑满那一瞬间其余行不动」变成了**构造性的**：其余行的 `base` 没变、
  //      分母从 `sum` 换成「它们自己的和」，而撑满那一行让出来的那一份恰好补上这个差 ——
  //      证明在 `docs/ICANVAS-EXAM-DESIGN-PLAN.md` 第八十四轮。
  const pin = fillHRowsOf(el);
  const pinned = pin.filter(Boolean).length;
  const takers =
    pinned === 0 || pinned === pin.length
      ? pin.map((_, i) => i)
      : pin.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0);
  /** 分富余的那几行的 `base` 之和（`base` 每行至少 {@link TABLE_MIN_ROW_H} ⇒ 恒 > 0）。 */
  const takerSum = takers.reduce((a, i) => a + base[i], 0);
  const out: number[] = [...base];
  let used = 0;
  for (let n = 0; n < takers.length; n += 1) {
    const i = takers[n];
    if (n === takers.length - 1) {
      out[i] = base[i] + Math.max(0, extra - used);
      break;
    }
    const add = Math.floor((extra * base[i]) / takerSum);
    out[i] = base[i] + add;
    used += add;
  }
  return out;
}

/** 按**用户给的占比**（`rowH`）把 `want` 这一份总高分行 —— {@link rowHeightsOf} 的占比支。
 *
 *  = 水位法（water-filling）：先按占比分，**被内容地板顶住的行**先钉在它的地板上
 *  （{@link baseRowHeightsOf} 是那行内容真正要的高，比占比算出来的还高就不能再压），
 *  剩下的行重分剩下的那一份，反复到没有新的行被顶住。
 *
 *  🔴 **各行之和严格 === `want`**（余数补给最后一个自由行）——「表格框与画出来的表永远等大」
 *  是这一族的构造性要求（`colWidthsOf` 把余数给末列是同一条规矩）。
 *  🔴 **每行 ≥ 该行的内容地板**：压到地板以下就会把格里的件裁掉，那是这条链最不能接受的方向。
 *
 *  ⚠️ 结果**只由 `base` / `ratios` / `want` 决定**（同一份模型跑两遍一模一样，幂等）——
 *  不读任何外部状态、不写回模型。 */
function rowsByRatio(base: number[], ratios: number[], want: number): number[] {
  const rows = base.length;
  const fixed: boolean[] = new Array(rows).fill(false);
  /** 当前这一轮各自由行分到多少（占比全 0 时退化成均分）。 */
  const shares = (): { freeIdx: number[]; share: number[] } => {
    const freeIdx: number[] = [];
    let fixedSum = 0;
    for (let i = 0; i < rows; i += 1) {
      if (fixed[i]) fixedSum += base[i];
      else freeIdx.push(i);
    }
    const avail = want - fixedSum;
    const ratioSum = freeIdx.reduce((a, i) => a + ratios[i], 0);
    const share = new Array(rows).fill(0);
    for (const i of freeIdx) share[i] = ratioSum > 0 ? (avail * ratios[i]) / ratioSum : avail / freeIdx.length;
    return { freeIdx, share };
  };
  // 反复钉住「占比算出来比地板还矮」的行；每轮至少钉一行 ⇒ 至多 `rows` 轮
  for (let guard = 0; guard <= rows; guard += 1) {
    const { freeIdx, share } = shares();
    if (freeIdx.length === 0) break;
    let pinned = false;
    for (const i of freeIdx) {
      if (share[i] < base[i] - 1e-9) {
        fixed[i] = true;
        pinned = true;
      }
    }
    if (!pinned) break;
  }
  const { share } = shares();
  const out = base.map((b, i) => (fixed[i] ? b : Math.max(b, Math.floor(share[i]))));
  // 逐行 `floor` 会与 `want` 差几个像素 ⇒ 余数补给**最后一个自由行**（没有自由行就给末行）
  const leftover = want - out.reduce((a, b) => a + b, 0);
  if (leftover > 0) {
    let j = rows - 1;
    for (let i = rows - 1; i >= 0; i -= 1) {
      if (!fixed[i]) {
        j = i;
        break;
      }
    }
    out[j] += leftover;
  }
  return out;
}

/** {@link frameResizePatch} 吐出来的那份补丁 —— 与 `updateEl` 的 `patch` 直接对接。 */
export interface ICanvasFramePatch {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 整表那一份的**像素**列宽（逐行的表用下面那个）。合计恰好 = `w`。 */
  colW?: number[];
  /** 逐行的**像素**列宽（这张表本来就是逐行的时候才给）。 */
  colWByRow?: number[][];
  /** 每行的**像素**高。合计恰好 = `h`。 */
  rowH?: number[];
}

/** 拖**表格自己**那 8 个锚点 ⇒ **只改挨着那条边的那些格子**（用户口径 2026-10-11 第八十一轮：
 *  「拖拽组件的 8 个锚点只需改变四周单元格的长或宽，当前是整体表格在缩放」）。
 *
 *  进：**拖到的那个框**（已经吸附过的那一份）＋ 是哪一颗锚点；出：该写进模型的补丁
 *  （`x/y/w/h` 照给，另加 `colW` / `colWByRow` / `rowH` 里用得着的那些）。
 *
 *  🔴 **为什么非要把像素宽高一起写进去**：{@link colWidthsOf} / {@link rowHeightsOf} 都是
 *  「把占比摊到 `el.w` / `el.h` 上」—— 只写 `w`/`h` 的话**每一列、每一行都跟着重摊一遍**，
 *  屏幕上就是「整体表格在缩放」。写进去的是一份**像素**、合计恰好 = 新的 `w`/`h`
 *  ⇒ 摊出来的还是它自己（幂等：拖到哪儿就是哪儿，不涨不缩）。
 *
 *  挨边那一列 / 那一行各自夹在自己的地板上：列 ≥ `minCol`、行 ≥ 它的**内容地板**
 *  （{@link baseRowHeightsOf}）—— 压过地板就停在哪儿。绝不把一列压成一条缝；也绝不让框
 *  比内容矮（矮了格里的件就被裁，而 `rowHeightsOf` 会把行高钉回地板 ⇒ 屏幕上
 *  「拖了不动、框却缩了」，那种「框与表不等大」是这一族最贵的错）。
 *  ⚠️ **夹出来的那一份才是真的**：`x`/`y`/`w`/`h` 一起按它回正 —— 右手边拖过了头，
 *  框的左边缘 / 上边缘**不回退**（拖左边那颗锚点时右边缘不动，是同一个意思的另一半）。
 *
 *  ⚠️ **逐行的表**（{@link ICanvasTableEl.colWByRow}）：挨边那一列 = **每一行**的挨边那一列
 *  （竖着一条带上所有格子一起变），整表那份 `colW` 一个字节都不动 —— 与拖列分界线那条路
 *  同一个口径（`perRowWidthsOf`）。高那一轴**没有逐行的对应物**（行是一条横带）。
 *  ⚠️ **没变的那一轴不写键**（`dw === 0` ⇒ 不出 `colW`）：老文件不会因为「拖了一下没动」多出键。 */
export function frameResizePatch(
  el: ICanvasTableEl,
  box: { x: number; y: number; w: number; h: number },
  handle: { x: number; y: number },
  minCol: number,
): ICanvasFramePatch {
  const cols = colsOf(el);
  const rows = rowsOf(el);
  const out: ICanvasFramePatch = {
    x: Math.round(box.x),
    y: Math.round(box.y),
    w: Math.max(cols, Math.round(box.w)),
    h: Math.max(1, Math.round(box.h)),
  };

  /* ── 横轴：挨边的那一列独自吃下宽度的变化，别的列一个像素不动 ── */
  if (handle.x !== 0) {
    const col = handle.x < 0 ? 0 : cols - 1;
    // 起点是**画出来那一份**（`colWidthsOf` 的总宽是 `max(cols, round(el.w))`，不是 `el.w` 本身）
    const w0 = Math.max(cols, Math.round(Number(el.w) || 0));
    const per = perRowWidthsOf(el);
    const widths = per ? per.map((row) => widthsFrom(ratiosOf(row, cols), cols, w0)) : null;
    const flat = widths ? widths[0] : widthsFrom(ratiosOf(el.colW, cols), cols, w0);
    // 夹的地板取**挨边那一列最窄的一份**：逐行的表里各行那一列本来就可能不一样宽，
    // 按最窄那份夹，才保证改完每一行都还在 `minCol` 之上（按别的行夹会有一行被压穿）。
    const near = Math.min(...(widths ?? [flat]).map((v) => v[col]));
    const dw = Math.max(out.w - w0, minCol - near);
    out.w = w0 + dw;
    if (dw !== 0) {
      if (widths) {
        out.colWByRow = widths.map((v) => {
          const next = [...v];
          next[col] += dw;
          return next;
        });
      } else {
        const next = [...flat];
        next[col] += dw;
        out.colW = next;
      }
    }
    // 左边那颗锚点：**右边缘不动**（`x + w` 恒等于拖动前那一个），框的左边缘跟着手走
    if (handle.x < 0) out.x = Math.round(box.x) + Math.round(box.w) - out.w;
  }

  /* ── 纵轴：挨边的那一行独自吃下高度的变化，别的行一个像素不动 ── */
  if (handle.y !== 0) {
    const row = handle.y < 0 ? 0 : rows - 1;
    const rh = rowHeightsOf(el);
    const base = baseRowHeightsOf(el);
    // 起点取**画出来那一份之和**（拖过地板的老文件里 `el.h` 可能比它小 ⇒ 顺手把框正回等大）
    const h0 = rh.reduce((a, b) => a + b, 0);
    const dh = Math.max(Math.max(1, Math.round(box.h)) - h0, base[row] - rh[row]);
    out.h = h0 + dh;
    if (dh !== 0) {
      const next = [...rh];
      next[row] += dh;
      out.rowH = next;
    }
    // 上边那颗锚点：**下边缘不动**，框的上边缘跟着手走
    if (handle.y < 0) out.y = Math.round(box.y) + Math.round(box.h) - out.h;
  }

  return out;
}

/** 这张表的框从这颗锚点拖出去，**最小**能到多少（列地板 `minCol` / 挨边那一行的**内容地板**）。
 *
 *  🔴 **实现就是拿一个零框去问 {@link frameResizePatch}** —— 与它**按构造同一处**地板，
 *  绝不各算一套。另写一份（自己再算一遍 `near` / `h0` / `base`）的话，只要漏掉一个分支
 *  （比如 `perRowWidthsOf` 那条逐行的路），编辑器按一套夹比例、patch 按另一套再夹一次 ⇒
 *  **撞地板附近拖角时外框比例会悄悄变** —— 而现有断言抓不到（它们只调 `frameResizePatch`）。
 *  零框落进去正是它那两句夹取的下界（`w0 = max(cols, round(el.w)) ≥ cols`、`h0 ≥ 1`）：
 *  `dw = max(cols − w0, minCol − near) = minCol − near`、`dh = max(1 − h0, base[row] − rh[row]) = base[row] − rh[row]`。
 *
 *  ⚠️ 传进去的 `x`/`y` 只为让补偿项自洽 —— 读数是 `w`/`h` 两个数。 */
export function frameResizeFloor(
  el: ICanvasTableEl,
  handle: { x: number; y: number },
  minCol: number,
): { w: number; h: number } {
  const p = frameResizePatch(el, { x: el.x, y: el.y, w: 0, h: 0 }, handle, minCol);
  return { w: p.w, h: p.h };
}

/** 一块矩形（纸面 px）—— 分界线热条、以及挖下来的那些洞，都用它。 */
export interface ICanvasBarBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 热条被挖掉一块之后**剩下的一段**（形状与 {@link ICanvasBarBox} 相同，坐标一定落在原条内部）。 */
export type ICanvasBarPiece = ICanvasBarBox;

/** 挖完剩不到这么长的一段就**丢掉**（与 `HANDLE_SIZE` 同级）：再短按不中，留着只是挡路。
 *  ⚠️ 两颗把手挨得近时，中间那条缝也是靠它**一起消失**的（缝短于它 ⇒ 那一小段不画）
 *  —— 屏幕上于是只有一个宽一点的缺口，而不是「两个缺口夹着一小截按不中的条」。 */
export const BAR_MIN = 8;

/** **把一根分界线热条按「控制点占掉的那几块」切成几段**（第一百一十一轮）。
 *
 *  用户口径 2026-10-13：「如果行线或列线正好和左右上下的控制节点对齐的时候，
 *  无法区分是拖动控制点还是移动行或列线」—— 两行的表里那根**行线**正好落在左/右中点那两颗
 *  `.ice-handle` 上（两列的表里是列线落在上/下中点），而热条住 z 1000005、把手住在 `.ice-sel`
 *  里（z 1000000）⇒ 指针压上去**永远命中热条**，八颗把手里有四颗按不中。
 *  钉死的规矩（用户 2026-10-13 选的）是「**控制点优先，线让一小块**」：
 *  指针落在 ● 那 8×8 里 ⇒ 拖控制点；落在 ━ 上（离 ● 几像素也行）⇒ 拖行线。
 *  于是**先让热条真的缺那一块**（这里是纯几何），指针自然落到那把手上，
 *  而热条的 `:hover` 亮起来＝「这一下真的会拖到线」，屏幕上不再有第二种解释。
 *
 *  进：热条 `bar`、要挖掉的洞 `holes`（都是纸面 px 的轴对齐方框）、
 *  以及热条的**长轴**（列宽热条竖着走 = `'y'`，行高热条横着走 = `'x'`）。
 *  出：剩下的 0～2 段（挖穿了就是 0 段 —— 那一小段本来就按不中，留着只会误导）。
 *
 *  🔴 **一根都没压上时原样返回同一个对象**（`pieces[0] === bar`）：绝大多数表根本没有把手
 *  压在线上（没选中 / 选中框不在这一页 / 线不在中点），这一档要**逐字不改** ——
 *  调用方那句「没切过 ⇒ 行内样式照旧」就是认这个**同一性**的。
 *
 *  ⚠️ **判定挨不挨着只看「横轴」**（`'y'` 长轴的条看 `x`）：横轴上够不着 ⇒ 这颗把手
 *  跟这根条没关系，**一个像素都不切**（上面/下面别的边界线上的把手不该影响这一根）。
 *  ⚠️ 一旦横轴上挨着，就**按整条宽度切**（不按重叠的那半边切）：挖出来的缺口是垂直于条的
 *  一整道口子 —— 缺口歪着半截的话，同一颗把手边上还会留一小条热区，那就又回到「分不清」了。
 *  热条 7px、把手 8px、两者都骑在那条线上 ⇒ 真相交时最多差 3px，这一刀只会多切 3px 不到。
 *  ⚠️ 两颗**相交/相接**的洞并成一段（`running max`）；两颗只差几像素时，中间那条缝落在
 *  `BAR_MIN` 底下 ⇒ 那一小段同样不画 ⇒ 屏幕上只有一个宽一点的缺口（不会多出一截按不中的条）。
 *  ⚠️ **切出来的段不改变手势的语义**：调用方照原样把整根条的 `data-*`（盖住的那些行）
 *  贴到每一段上 —— 热条的长度说的是「这一下会改到哪儿」（第八十五轮用户口径），
 *  挖洞只是让**指针**能穿过去，不是把这一根拆成两根各管一截的条
 *  （拆语义的话，规整的表会凭空多出 `colWByRow` 那个键）。 */
export function barPieces(
  bar: ICanvasBarBox,
  holes: readonly ICanvasBarBox[],
  len: 'x' | 'y',
): ICanvasBarPiece[] {
  const a0 = len === 'y' ? bar.y : bar.x;
  const a1 = a0 + (len === 'y' ? bar.h : bar.w);
  const c0 = len === 'y' ? bar.x : bar.y;
  const c1 = c0 + (len === 'y' ? bar.w : bar.h);
  const pieceOf = (s: number, e: number): ICanvasBarPiece =>
    len === 'y'
      ? { x: bar.x, y: s, w: bar.w, h: e - s }
      : { x: s, y: bar.y, w: e - s, h: bar.h };

  // 收集每一颗**横轴上挨着**的洞在这根条长轴上占的那一段（夹进条里；空的不算）
  const cuts: { s: number; e: number }[] = [];
  for (const hole of holes) {
    const hs = len === 'y' ? hole.y : hole.x;
    const he = hs + (len === 'y' ? hole.h : hole.w);
    const hc0 = len === 'y' ? hole.x : hole.y;
    const hc1 = hc0 + (len === 'y' ? hole.w : hole.h);
    if (hc0 >= c1 || hc1 <= c0) continue; // 横轴上够不着 ⇒ 不切
    const s = Math.max(a0, hs);
    const e = Math.min(a1, he);
    if (e > s) cuts.push({ s, e });
  }
  if (!cuts.length) return [bar];

  // 排序后**把相交/相接的并成一段**：两颗把手只差一两像素时，中间那条缝本来就按不中
  cuts.sort((p, q) => p.s - q.s);
  const merged: { s: number; e: number }[] = [];
  for (const c of cuts) {
    const last = merged[merged.length - 1];
    if (last && c.s <= last.e) last.e = Math.max(last.e, c.e);
    else merged.push({ ...c });
  }

  // 取补集：剩下不到 `BAR_MIN` 的段丢掉（挖穿 ⇒ 一段不剩 ⇒ 这一小截热条整个消失）
  const out: ICanvasBarPiece[] = [];
  let at = a0;
  for (const c of merged) {
    if (c.s - at >= BAR_MIN) out.push(pieceOf(at, c.s));
    at = Math.max(at, c.e);
  }
  if (a1 - at >= BAR_MIN) out.push(pieceOf(at, a1));
  return out;
}

/** **按行把一张太高的表切开**（跨页拆表 —— 用户口径 2026-10-11「让表格真能跨页」）。
 *
 *  切点**只落在行与行之间**（绝不切一行中间）；`headRows` 那几行**克隆一份**给后面每一块，
 *  于是每块自己画一遍表头 —— 这就是「表头跨页重复」的落法。
 *
 *  🔴 **返回 `[el]`（同一件）= 没得切**：与这一族「没变就返回自己」同一条。切不动有三种情形，
 *  每一种都是**兜底**而不是错：① 整张表装得下；② 表头自己就占满一页；③ 该切的那一行比
 *  整页还高（切点只在行边界上 ⇒ 这一行整行推到下一页）。
 *
 *  🔴 **纯函数，id 是算出来的**（第 `i` 块的 id = `` `${el.id}~${该块首行在原表里的行号}` ``）：
 *  `i-canvas-table.ts` **一个 import 都没有** —— 它被 `i-canvas-doc.ts` 反向依赖着，
 *  为了拿 `newId` 引一次就成了环（本仓有过「lib 成环 ⇒ 整页白屏、控制台还不报」的先例）。
 *  算出来的 id 顺带让**同一份模型跑两遍得到同一份结果**（`reflow` 靠对象身份判「变了没有」，
 *  随机的 id 会让它每跑一趟都判成「变了」）。
 *  ⚠️ 算出来的 id **撞不上 `newId()`**（那个是 `e` + base36，没有 `~`），**也撞不上自己**：
 *  第 `i` 块的首行行号恒**大于**它爸爸当初被切的那个行号（切点只在余下的行里取），
 *  而更深一层的前缀长一段（`a~2~1` 与 `a~21` 不是一个字符串）。
 *
 *  ⚠️ **各块的高之和 === 原表的高**（`rowHeightsOf` 那几行原样切开、不另算）：拆完
 *  **后面的件一个都不动** —— 「重排一遍」不该因为拆表而挪版面。
 *  ⚠️ `x` / `w` / `cols` / `colW` / `border` / `pad` / `layout` 与**格里的件**原样继承：
 *  格内件的坐标是**相对那一格**的，切行不动它们 ⇒ 拆完**不必重排表**（`reflow` 里就省了这一趟）。
 *
 *  ⚠️ **别指望 Word 自己拆**：`w:tblpPr` 是浮动表，而 `w:tblHeader` 在浮动表上各版本行为
 *  不一致（2010–2019 的打印/PDF 导出**不重复表头**；LibreOffice 会重复）——
 *  所以导出侧各画一张 `w:tbl`、各自锚到自己那一页，靠的就是这里的拆。 */
export function splitTableByRows(el: ICanvasTableEl, maxH: number): ICanvasTableEl[] {
  const rows = rowsOf(el);
  const budget = Math.round(Number(maxH) || 0);
  if (budget < 1 || rows < 2) return [el];
  const hs = rowHeightsOf(el);
  // 表头行数：**最多到倒数第二行**（末行也算表头就没得切了 —— `headRows` 本来就是「前几行」）
  const head = Math.max(0, Math.min(Math.round(Number(el.headRows) || 0), rows - 1));
  const headH = hs.slice(0, head).reduce((a, b) => a + b, 0);
  /** 第 2 块起都要克隆一份表头 ⇒ 它们真正能放正文的高 */
  const bodyRoom = budget - headH;
  if (bodyRoom < 1) return [el]; // 表头自己就占满一页 —— 切了也没用

  // ① 切点：一段一段贪心取**最长**（第 1 块不克隆表头 ⇒ 预算就是整页；往后都要扣掉表头那一份）
  const cuts: number[] = [];
  for (let start = 0, room = budget; start < rows; ) {
    let acc = 0;
    let cut = start;
    while (cut < rows && acc + hs[cut] <= room) {
      acc += hs[cut];
      cut += 1;
    }
    if (cut >= rows) break; // 剩下的全装得下 ⇒ 这就是最后一块
    if (cut === start) return [el]; // 这一行比整页还高 ⇒ 整行推到下一页（切不动）
    cuts.push(cut);
    start = cut;
    room = bodyRoom;
  }
  if (cuts.length === 0) return [el];

  // ② 发块：`bounds[i]` 是第 `i` 块**正文**的起行（第 1 块的起行是 0，它本来就含表头）
  const grid = gridOf(el);
  const ratios = el.rowH && el.rowH.length === rows ? el.rowH : null;
  // 🔴 逐行列宽**与行高占比同一套切法**（表头那几行也要跟着克隆到第 2 块起）——
  //    漏了这一句，`...el` 会把整份原样带进每一块，长度对不上 ⇒ 静默回落到 `colW`，
  //    症状是「一张跨页的表，第 2 页那几行的列宽变回平均」。
  const perRow = perRowWidthsOf(el);
  const bounds = [0, ...cuts];
  let y = Math.round(Number(el.y) || 0);
  return bounds.map((from, i) => {
    const to = i + 1 < bounds.length ? bounds[i + 1] : rows;
    // 表头**克隆一份**（每块自己那份格子对象，别与第 1 块共用）
    const headCells = i === 0 ? [] : grid.slice(0, head).map((row) => row.map((c) => (c ? { ...c } : null)));
    const piece: ICanvasTableEl = {
      ...el,
      y,
      h: Math.round((i === 0 ? 0 : headH) + hs.slice(from, to).reduce((a, b) => a + b, 0)),
      grid: [...headCells, ...grid.slice(from, to)],
    };
    if (i > 0) piece.id = `${el.id}~${from}`;
    // 表头/行高占比都跟着切（**没有就删键**：仓库口径「清除用删空字段」）
    if (head > 0) piece.headRows = head;
    else delete piece.headRows;
    if (ratios) piece.rowH = [...(i === 0 ? [] : ratios.slice(0, head)), ...ratios.slice(from, to)];
    else delete piece.rowH;
    if (perRow) {
      piece.colWByRow = [
        ...(i === 0 ? [] : perRow.slice(0, head).map((v) => [...v])),
        ...perRow.slice(from, to).map((v) => [...v]),
      ];
    } else delete piece.colWByRow;
    // 下一块的 `y` 就落在这一块底下 ⇒ 流按 `y` 排出来的次序与本来的行序一致
    y += piece.h;
    return piece;
  });
}

/* ------------------------------- 格子定位 ------------------------------- */

/** 一格**内容区**在表内的位置与尺寸（px，左上角原点 = 表的左上角）。 */
export interface ICanvasCellBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 一格的内容区盒子。`cs`/`rs` 缺省 1（量一格就够的场景：命中、落点）。 */
export function cellBoxOf(
  el: ICanvasTableEl,
  r: number,
  c: number,
  cs = 1,
  rs = 1,
  colsW?: number[],
  rowsH?: number[],
): ICanvasCellBox {
  // ⚠️ 缺省走的是**这一行**那一份（`colWidthsOfRow`）：逐行列宽的表，用整表那份算出来的
  //    x/w 与画出来的格线差一截 ⇒ 症状是「选中框、落点、导出的格子互相对不上」。
  const cw = colsW ?? colWidthsOfRow(el, r);
  const rh = rowsH ?? rowHeightsOf(el);
  const x = cw.slice(0, c).reduce((a, b) => a + b, 0);
  const y = rh.slice(0, r).reduce((a, b) => a + b, 0);
  return {
    x,
    y,
    w: cw.slice(c, c + cs).reduce((a, b) => a + b, 0),
    h: rh.slice(r, r + rs).reduce((a, b) => a + b, 0),
  };
}

/** 盖住 `(r,c)` 的那一格的**左上角**（自己就是锚点就返回自己）；没人盖 ⇒ `null`。 */
export function anchorAt(el: ICanvasTableEl, r: number, c: number): { r: number; c: number; cell: ICanvasCell } | null {
  const grid = gridOf(el);
  for (let ar = r; ar >= 0; ar -= 1) {
    for (let ac = c; ac >= 0; ac -= 1) {
      const cell = grid[ar]?.[ac];
      if (!cell) continue;
      if (ac + csOf(cell) > c && ar + rsOf(cell) > r) return { r: ar, c: ac, cell };
    }
  }
  return null;
}

/** 表内一点落在哪一格的**内容区**里（编辑器的命中测试用）。出界 ⇒ `null`。 */
export function cellAtPoint(el: ICanvasTableEl, lx: number, ly: number): { r: number; c: number; cell: ICanvasCell } | null {
  const rh = rowHeightsOf(el);
  // 🔴 **先定行，再拿那一行自己的列宽找列** —— 逐行列宽的表里，同一根竖线在上下两行落在
  //    不同的列边界上，先按整表那份去扫会指到隔壁一格（症状：点这一格选中了那一格）。
  let r = -1;
  let y = 0;
  for (let i = 0; i < rh.length; i += 1) {
    if (ly >= y && ly < y + rh[i]) {
      r = i;
      break;
    }
    y += rh[i];
  }
  if (r < 0) return null;
  const cw = colWidthsOfRow(el, r);
  let c = -1;
  let x = 0;
  for (let i = 0; i < cw.length; i += 1) {
    if (lx >= x && lx < x + cw[i]) {
      c = i;
      break;
    }
    x += cw[i];
  }
  if (c < 0) return null;
  const at = anchorAt(el, r, c);
  return at ? { r: at.r, c: at.c, cell: at.cell } : null;
}

/** 一格 + 它的位置（渲染、命中、拖列宽共用这一份）。 */
export interface ICanvasTableCellBox extends ICanvasCellBox {
  r: number;
  c: number;
  cs: number;
  rs: number;
  cell: ICanvasCell;
}

/** **按行**列出所有锚点格子（`<tr>` 里该出现的就这些：被合并盖住的格子不出现）。
 *  `box` 是内容区 —— 渲染时把件放进 `<td>`（`padding:0` + `position:relative`），
 *  件自己的坐标正好从内容区原点起算。 */
export function tableBoxes(el: ICanvasTableEl): ICanvasTableCellBox[][] {
  const grid = gridOf(el);
  const rh = rowHeightsOf(el);
  const out: ICanvasTableCellBox[][] = [];
  for (let r = 0; r < grid.length; r += 1) {
    const row: ICanvasTableCellBox[] = [];
    // ⚠️ **逐行各取一次**（规整的表里各次结果一模一样，多算的代价可以忽略）——
    //    同一个横向坐标在上下两行可以落在不同的列上，全表共用一份就画错了。
    const cw = colWidthsOfRow(el, r);
    for (let c = 0; c < grid[r].length; c += 1) {
      const cell = grid[r][c];
      if (!cell) continue; // 被合并盖住（或空位）：`<tr>` 里不出现，由 colspan/rowspan 表达
      const cs = csOf(cell);
      const rs = Math.min(rsOf(cell), grid.length - r);
      row.push({ r, c, cs, rs, cell, ...cellBoxOf(el, r, c, cs, rs, cw, rh) });
    }
    out.push(row);
  }
  return out;
}

/** **一格的内容整块在格子里往哪儿落**（垂直对齐用的那点富余）—— 渲染、命中、导出共用这一份。
 *
 *  富余 = 这一格的**高**（`box.h`；跨行的格子是所跨那几行之和）比**它自己要的高**
 *  （{@link cellNeedH}）多出来的那截。它的来处只有两个：
 *   · **同一行里别人比它高**（最常出现的那一个 —— 用户要「垂直对齐」多半就是为了这个）；
 *   · 用户把表的下边缘**拖长**过（`rowHeightsOf` 把多出来的那截摊给了各行）。
 *
 *  🔴 **绝不写进模型**：这一格的 `children` 的 `y` 永远是从 `pad` 起算的那一份。写回去会被
 *  `cellNeedH`（`= max(y+h) + pad`）读成「内容更高」⇒ 行高每重排一次长一截（这一族最难查的
 *  「每存一次盘长一截」）。它是**渲染期的派生量**，与 `rowHeightsOf` / `colWidthsOf` 同一档。
 *
 *  ⚠️ **每一处「格内坐标 → 外面坐标」的换算都要过它**（漏一处 = 那一处悄悄错位一个富余，
 *  屏幕上表现为「选中框飘到别的格子上」或「导出件与画布差一点」，**两边都不报错**）：
 *   ① 渲染 `i-canvas-html.ts` 的 `<td>`（格里的件）；
 *   ② 编辑器 `chainOf`（选中框 / 就地改字框 / 嵌套表命中 / 列宽把手 四处共用它）；
 *   ③ 编辑器 `dropTargetAt` 的 `walk`（嵌套表的行内原点）；
 *   ④ DOCX / XLSX 摊平**格里的非文字件**（提到纸面那一支）。
 *  反过来，**「模型空间」的运算一律不过它**：`cellBoxOf` / `tableBoxes` 本身、`cellAtPoint`、
 *  以及**往格子里放件**的那些（`moveIntoCell` / `addChild` / 右栏组件库）—— 它们算的是
 *  「件摆在格子的哪儿」，问的是格子的边界，不是画在哪儿。
 *
 *  ⚠️ `x` 恒 0：**横向**那件事由排版器做掉了（纵排的每一行按 `align` 靠边、横排的每一件在
 *  自己那一栏里靠边）—— 这里再加一次就是**重复偏移**。留着一个恒 0 的 `x` 只为让调用处
 *  写法统一（`box.x + off.x` / `box.y + off.y`），也把那句话写在这儿。
 *  ⚠️ `'stretch'` 视同 `'start'`：纵向没有「撑满」这一档（把一件拉满行高只会把它抻变形）。 */
export function cellContentOffset(el: ICanvasTableEl, box: ICanvasTableCellBox): { x: number; y: number } {
  // 🔴 **「自由」格里不吃垂直对齐**（与 `cellAlignOf` 同一句口径，见 {@link cellFreeOf}）：
  //    自由档的件按**自己的 `y`** 摆，再补一段 `slack` 就是**凭空平移**格里的所有东西
  //    —— 画布上动一下、导出件里又动一下，而用户明明刚把对齐灰掉。 */
  if (cellFreeOf(el, box.cell)) return { x: 0, y: 0 };
  const v = box.cell.valign ?? 'start';
  if (v !== 'center' && v !== 'end') return { x: 0, y: 0 };
  const slack = Math.max(0, Math.round(box.h - cellNeedH(el, box.cell)));
  if (slack <= 0) return { x: 0, y: 0 };
  return { x: 0, y: v === 'center' ? Math.floor(slack / 2) : slack };
}

/** 格里的件 → **表内**坐标（`{ 件, 表内 x, 表内 y, 哪一格 }`，顺序＝行序：从左到右、从上到下）。
 *  ⚠️ `cell`（2026-10-11 加的）是**这一件住在哪一格** —— 渲染用它问那一格的「水平对齐」。
 *
 *  🔴 **两处共用这一份**（少一处 = 那一处悄悄错位一个富余，而两边都不报错）：
 *   · 渲染 `i-canvas-html.ts` 的 `tableLayoutHtml` —— 网格在渲染里**不存在**，件各自绝对定位；
 *   · `i-canvas-doc.ts` 的 `moveOutOfCell` / `cellHolding` 认「这一件住在哪儿、在表内什么位置」
 *     —— 把它拿出格子时落地位置就靠这一份。
 *  ⚠️ **只摊一层**：嵌在格里的表那一件还是 `kind:'table'`，它自己再摊自己的格 ——
 *  写成递归会把孙件算两遍（屏幕上表现为「导出件里多出一份重叠的字」，画布上看不出来）。
 *  ⚠️ 出来的是**表内**坐标：纸面坐标由调用方再加表自己的 `x/y`（渲染不必加 —— 件就坐在表那个
 *  `position:absolute` 的框里）。
 *  ⚠️ 富余（`cellContentOffset`）**只在这里过一次**：调用方再补一次就是重复偏移。 */
export function flatCellKidsOf(el: ICanvasTableEl): { el: ICanvasEl; x: number; y: number; cell: ICanvasCell }[] {
  const out: { el: ICanvasEl; x: number; y: number; cell: ICanvasCell }[] = [];
  for (const row of tableBoxes(el)) {
    for (const box of row) {
      const off = cellContentOffset(el, box);
      // ⚠️ `cell`（这一件住在哪一格）也带出去：渲染要用它问这一格的**水平对齐**
      //    （`cellAlignOf`）—— 摊平之后**只看坐标再也认不出是哪一格**（合并格更是无从反推）。
      for (const k of box.cell.children) out.push({ el: k, x: box.x + off.x + k.x, y: box.y + off.y + k.y, cell: box.cell });
    }
  }
  return out;
}

/* ------------------------------- 结构改动 ------------------------------- */

/** 行 `at` 上**每一列**是不是被上面的跨行格子盖着（盖着的话新行这一列不造格子）。 */
function coveredAt(grid: (ICanvasCell | null)[][], at: number, cols: number): boolean[] {
  const out: boolean[] = new Array(cols).fill(false);
  for (let c = 0; c < cols; c += 1) {
    for (let r = at - 1; r >= 0; r -= 1) {
      const cell = grid[r]?.[c];
      if (!cell) continue;
      out[c] = r + rsOf(cell) > at;
      break;
    }
  }
  return out;
}

/** **在 `at` 之前插一行**（`at = 行数` 就是追加）。
 *  跨过插入线的合并格**跟着长一行**（`rs + 1`）—— 这是 Word 的规矩，也是唯一说得通的一种：
 *  否则那条合并会被新行从中间劈开。 */
export function addRow(el: ICanvasTableEl, at: number): ICanvasTableEl {
  const cols = colsOf(el);
  const grid = gridOf(el).map((row) => [...row]);
  const line = Math.max(0, Math.min(grid.length, Math.round(at)));
  // 跨过插入线的合并格：长一行
  for (let r = 0; r < line; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const cell = grid[r][c];
      if (!cell) continue;
      if (r + rsOf(cell) > line) grid[r][c] = { ...cell, rs: rsOf(cell) + 1 };
    }
  }
  const covered = coveredAt(grid, line, cols);
  const fresh: (ICanvasCell | null)[] = covered.map((isCovered) => (isCovered ? null : newCell()));
  // 🔴 **行高占比跟着走**（`colW` 在 `addCol` 里怎么维护，这里就怎么维护 `rowH`）：
  //    已经有效（长度对得上）才插入平均值；没设过的表**不凭空造一个** `rowH`
  //    ——后者会让老文件平白多出一个键，两个出口的逐字节比对就红了。
  const rowH = el.rowH && el.rowH.length === grid.length ? [...el.rowH] : null;
  if (rowH) {
    const avg = rowH.reduce((a, b) => a + b, 0) / Math.max(1, rowH.length);
    rowH.splice(line, 0, avg);
  }
  // 🔴 **逐行列宽也跟着走**：新行**照抄它上面那一行**那一份（`line = 0` 就抄第 0 行）——
  //    Word 插行也是这个脾气，而且这样「新行与旧行一样宽」，不会平白冒出一根错位的格线。
  //    ⚠️ 抄的是**那一行的原始比例向量**，不是 `colWidthsOfRow` 算出来的**像素**
  //    （像素是被 `floor` + 末列吃余数**取整过**的，拿去当比例会在每次插行时漂一点点）。
  const per = perRowWidthsOf(el);
  const colWByRow = per ? per.map((v) => [...v]) : null;
  if (colWByRow) colWByRow.splice(line, 0, [...(per as number[][])[Math.max(0, line - 1)]]);
  grid.splice(line, 0, fresh);
  return { ...el, cols, grid, ...(rowH ? { rowH } : {}), ...(colWByRow ? { colWByRow } : {}) };
}

/** **删掉第 `at` 行**（连这一行里的件一起 —— 撤销能退回来）。
 *  ⚠️ **只剩一行时不删**：删光的表画不出来（与「页数永不小于 1」同一条）。
 *  ⚠️ 跨过这一行的合并格**缩一行**；缩到 1 就把 `rs` 那个字段去掉（不留 `rs: 1` 的噪声）。 */
export function removeRow(el: ICanvasTableEl, at: number): ICanvasTableEl {
  const grid = gridOf(el);
  if (grid.length <= 1) return el;
  const row = Math.max(0, Math.min(grid.length - 1, Math.round(at)));
  // 🔴 判有效性用的是**删之前**的行数（与 `removeCol` 对 `colW` 同规）；没设过的表不凭空造
  const rowH = el.rowH && el.rowH.length === grid.length ? el.rowH.filter((_, r) => r !== row) : null;
  // 🔴 逐行列宽同样**在删之前**判有效，删掉对应那一项（没设过的表不凭空造）
  const per = perRowWidthsOf(el);
  const colWByRow = per ? per.filter((_, r) => r !== row) : null;
  const next = grid.filter((_, r) => r !== row).map((cells) => [...cells]);
  for (let r = 0; r < next.length; r += 1) {
    for (let c = 0; c < next[r].length; c += 1) {
      const cell = next[r][c];
      if (!cell) continue;
      const rs = rsOf(cell);
      if (rs <= 1) continue;
      // 这一格原来跨过了被删的那一行 ⇒ 缩一行
      if (r < row && r + rs > row) {
        const k = rs - 1;
        const { rs: _drop, ...rest } = cell;
        next[r][c] = k > 1 ? { ...rest, rs: k } : (rest as ICanvasCell);
      }
    }
  }
  return { ...el, grid: next, ...(rowH ? { rowH } : {}), ...(colWByRow ? { colWByRow } : {}) };
}

/** **在 `at` 之前插一列**（`at = 列数` 就是追加）。跨过插入线的合并格**跟着长一列**。 */
export function addCol(el: ICanvasTableEl, at: number): ICanvasTableEl {
  const cols = colsOf(el);
  const grid = gridOf(el).map((row) => [...row]);
  const line = Math.max(0, Math.min(cols, Math.round(at)));
  for (let r = 0; r < grid.length; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const cell = grid[r][c];
      if (!cell) continue;
      if (c < line && c + csOf(cell) > line) grid[r][c] = { ...cell, cs: csOf(cell) + 1 };
    }
    // 新列上这一格：上面有跨行的格子盖着就留空，否则造一个新格
    const covered = (() => {
      for (let rr = r - 1; rr >= 0; rr -= 1) {
        const cell = grid[rr][line - 1] ?? null; // 看**左邻那一列**的锚点（插进中间时它是插点左侧）
        if (!cell) continue;
        return rr + rsOf(cell) > r;
      }
      return false;
    })();
    grid[r].splice(line, 0, covered ? null : newCell());
  }
  const colW = el.colW && el.colW.length === cols ? [...el.colW] : null;
  if (colW) {
    const avg = colW.reduce((a, b) => a + b, 0) / Math.max(1, colW.length);
    colW.splice(line, 0, avg);
  }
  // 🔴 **逐行列宽也跟着走**：每一行都在同一个位置插一个「**本行**的平均值」
  //    （拿整表那份平均值去插的话，本来只有一行变过宽的表会平白多出一根错位的格线）
  const per = perRowWidthsOf(el);
  const colWByRow = per
    ? per.map((v) => {
        const out = [...v];
        out.splice(line, 0, out.reduce((a, b) => a + b, 0) / Math.max(1, out.length));
        return out;
      })
    : null;
  return { ...el, cols: cols + 1, grid, ...(colW ? { colW } : {}), ...(colWByRow ? { colWByRow } : {}) };
}

/** **删掉第 `at` 列**（连这一列里的件一起）。只剩一列时不删。 */
export function removeCol(el: ICanvasTableEl, at: number): ICanvasTableEl {
  const cols = colsOf(el);
  if (cols <= 1) return el;
  const col = Math.max(0, Math.min(cols - 1, Math.round(at)));
  const grid = gridOf(el).map((row) => row.filter((_, c) => c !== col));
  for (let r = 0; r < grid.length; r += 1) {
    for (let c = 0; c < grid[r].length; c += 1) {
      const cell = grid[r][c];
      if (!cell) continue;
      const cs = csOf(cell);
      if (cs <= 1) continue;
      if (c < col && c + cs > col) {
        const k = cs - 1;
        const { cs: _drop, ...rest } = cell;
        grid[r][c] = k > 1 ? { ...rest, cs: k } : (rest as ICanvasCell);
      }
    }
  }
  const colW = el.colW && el.colW.length === cols ? el.colW.filter((_, c) => c !== col) : null;
  const per = perRowWidthsOf(el);
  const colWByRow = per ? per.map((row) => row.filter((_, c) => c !== col)) : null;
  return { ...el, cols: cols - 1, grid, ...(colW ? { colW } : {}), ...(colWByRow ? { colWByRow } : {}) };
}

/** **把 `(r0,c0)-(r1,c1)` 这个矩形合成一格**（用户口径 2026-10-10「支持合并单元格」）。
 *
 *  规矩（与 promo 的 `doc_schema.py` 同一套，也是 Word 的规矩）：
 *   · 矩形必须**正好由现有的格子拼成** —— 有哪个格子只被矩形切掉一半 ⇒ **不合并**（返回原对象）。
 *     半进半出的合并没有「格子」可言，硬做只能悄悄丢内容。
 *   · 矩形的左上角必须是一个**真正的锚点**（不是被盖住的空位）：合并从哪一格开始得有个主语。
 *   · 被并进来的格子里的件**搬进新格**，并**按坐标平移**（相对新格左上角）——
 *     于是「自由」排布下它们还在原来那个相对位置，其余排布下 `reflow` 会重排。
 *   · 已经是那个矩形（单格且尺寸没变）⇒ 返回**原对象**（不白记一次撤销）。 */
export function mergeRect(el: ICanvasTableEl, r0: number, c0: number, r1: number, c1: number): ICanvasTableEl {
  const rows = rowsOf(el);
  const cols = colsOf(el);
  const top = Math.max(0, Math.min(rows - 1, Math.min(r0, r1)));
  const bottom = Math.max(0, Math.min(rows - 1, Math.max(r0, r1)));
  const left = Math.max(0, Math.min(cols - 1, Math.min(c0, c1)));
  const right = Math.max(0, Math.min(cols - 1, Math.max(c0, c1)));
  const grid = gridOf(el).map((row) => [...row]);
  const head = grid[top][left];
  if (!head) return el; // 左上角是个被盖住的空位：没有主语，不合
  const cs = right - left + 1;
  const rs = bottom - top + 1;
  // 矩形必须正好被「完全落在里面的锚点」铺满
  const anchors: { r: number; c: number; cell: ICanvasCell }[] = [];
  for (let r = top; r <= bottom; r += 1) {
    for (let c = left; c <= right; c += 1) {
      const cell = grid[r][c];
      if (!cell) continue;
      if (r + rsOf(cell) - 1 > bottom || c + csOf(cell) - 1 > right) return el; // 半进半出
      anchors.push({ r, c, cell });
    }
  }
  // 铺满了吗（每个位置都得属于某个锚点）
  const coveredCount = anchors.reduce((a, x) => a + csOf(x.cell) * rsOf(x.cell), 0);
  if (coveredCount !== cs * rs) return el;
  if (cs === 1 && rs === 1) return el; // 一格：本来就是这样

  const headBox = cellBoxOf(el, top, left);
  const children = anchors.flatMap(({ r, c, cell }) => {
    const at = cellBoxOf(el, r, c);
    const dx = at.x - headBox.x;
    const dy = at.y - headBox.y;
    if (dx === 0 && dy === 0) return [...cell.children];
    return cell.children.map((k) => ({ ...k, x: k.x + dx, y: k.y + dy }));
  });
  for (let r = top; r <= bottom; r += 1) for (let c = left; c <= right; c += 1) grid[r][c] = null;
  const merged: ICanvasCell = {
    ...head,
    children,
    ...(cs > 1 ? { cs } : {}),
    ...(rs > 1 ? { rs } : {}),
  };
  grid[top][left] = merged;
  return { ...el, cols, grid };
}

/** **把一格拆开**（合并的反向）：跨距回到 1，它原来盖住的位置补上**空格子**。
 *  ⚠️ 件全留在**左上那一格**（不猜用户想怎么分）—— 挪错了可以拖回去，丢了就得撤销。 */
export function splitAt(el: ICanvasTableEl, r: number, c: number): ICanvasTableEl {
  const grid = gridOf(el).map((row) => [...row]);
  const cell = grid[r]?.[c];
  if (!cell) return el;
  const cs = csOf(cell);
  const rs = rsOf(cell);
  if (cs === 1 && rs === 1) return el;
  const { cs: _c, rs: _r, ...rest } = cell;
  grid[r][c] = rest as ICanvasCell;
  for (let y = r; y < Math.min(grid.length, r + rs); y += 1) {
    for (let x = c; x < Math.min(grid[y].length, c + cs); x += 1) {
      if (y === r && x === c) continue;
      grid[y][x] = newCell();
    }
  }
  return { ...el, grid };
}

/* ------------------------------ 格选区（右栏那张卡与拖放共用） ------------------------------ */

/** 一个**格选区**：从 `(r0,c0)` 到 `(r1,c1)` 的矩形（闭区间）。
 *  ⚠️ 拖出来的方向无所谓（右下往上拖也算），一律由 {@link normRange} 摆正后再用。 */
export interface ICanvasCellRange {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

/** 摆正 + **夹到表内**（`r0 ≤ r1`、`c0 ≤ c1`，且都在 `rowsOf × colsOf` 之内）。
 *  🔴 **每一处读选区的地方都先过它**：拖到一半松手、删完行之后旧选区、手改过的岛 ——
 *  没摆正的话 `normRange` 的下游（`patchCells` / 合并 / 插删行列）拿到的是一对反着的角标，
 *  表现是「点了没反应」或「动的是另一头」，而且什么都不报。 */
export function normRange(el: ICanvasTableEl, range: ICanvasCellRange): ICanvasCellRange {
  const rows = rowsOf(el);
  const cols = colsOf(el);
  const cl = (v: number, hi: number) => Math.max(0, Math.min(hi, Math.round(Number(v) || 0)));
  return {
    r0: cl(Math.min(range.r0, range.r1), rows - 1),
    r1: cl(Math.max(range.r0, range.r1), rows - 1),
    c0: cl(Math.min(range.c0, range.c1), cols - 1),
    c1: cl(Math.max(range.c0, range.c1), cols - 1),
  };
}

/** **画布上那个格选中框**该盖住的那一块（表内容区坐标）。
 *
 *  🔴 **取的是「与选区相交的每一个锚点格」的外接矩形**，不是按四个角标算出来的那个矩形
 *  （用户口径 2026-10-10「合并的选中框视觉也要整跨」）：合并格（`cs`/`rs` > 1）只按角标框
 *  的话只盖住**锚点那一列 / 那一行**，屏幕上像「只选了半格」，而右栏那张卡改的明明是整格。
 *  **没有合并格时两者逐位相同**（一个位置一个锚点）⇒ 老文件的表现一格不变。
 *
 *  ⚠️ **相交**不是「起点落在选区内」：拖选半个合并格时，被盖住的那一半也该让整格亮起来
 *  —— 判据是「这一格占的行列范围与选区有没有重叠」，不是锚点在不在框里。
 *  ⚠️ 逐个 `Math.min` 累加，**不铺开数组**：表可以很大，`Math.min(...arr)` 在几万格上会炸栈。
 *  ⚠️ 返回 `null` = 选区里**一个锚点都没有**（空表 / 角标全越界）—— 调用方据此不画那个框
 *  （画一个 `Infinity` 的框会把整页的层搞乱）。 */
export function selectionBoxOf(el: ICanvasTableEl, range: ICanvasCellRange): ICanvasCellBox | null {
  const { r0, r1, c0, c1 } = normRange(el, range);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const b of tableBoxes(el).flat()) {
    // 这一格占 `[b.r, b.r + b.rs - 1] × [b.c, b.c + b.cs - 1]`，与选区有没有重叠
    if (b.r > r1 || b.r + b.rs - 1 < r0 || b.c > c1 || b.c + b.cs - 1 < c0) continue;
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  if (!Number.isFinite(x0)) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** 可以按格改的那几格（**位置与内容之外的全部排布**）。`cs`/`rs`/`children` 不在这张表里：
 *  前两个是结构（改了要连带补/删被盖住的格子，见 `mergeRect` / `splitAt`），
 *  后者是内容。
 *
 *  ⚠️ **面板能改的每一格都必须在这张表里**：`patchCells` 按它挑键，漏一个的症状是
 *  「面板上改了、保存不上**而且不报错**」（这一族的老坑）—— 2026-10-11 补进来的是
 *  `fill` / `diag` / `padT..padL` / `border` 那五样。 */
export type ICanvasCellLayoutPatch = Partial<
  Pick<
    ICanvasCell,
    'gap' | 'colGap' | 'layout' | 'cols' | 'align' | 'valign' | 'pad' | 'padT' | 'padR' | 'padB' | 'padL' | 'fill' | 'diag' | 'border'
  >
>;

/** **把选区内每一格**（锚点）的排布改成 `patch` 里的样子 —— 「格内容」那张卡唯一的写口。
 *
 *  ⚠️ 被合并盖住的位置（`null`）**跳过**：那不是一格，改它没有主语（合并之后仍然只改锚点，
 *  与 `tableBoxes` / `mergeRect` 同一套算术）。
 *  ⚠️ 选区里**一个锚点都没有** ⇒ 返回**原对象**（调用方据此不记那一步撤销）。
 *  ⚠️ 每一格都写**明值**（不因为「与表格缺省一样」就删掉那一格）：格子的排布是**这一格自己的**
 *  —— 删掉它等于「跟随表格」，而用户在某一格上按的「横排」在表格缺省改成纵排之后
 *  会**悄悄跟着变**。这一条与「清除用删空字段」不冲突：那里清的是「没有值」，这里是有值。
 *  🔴 传 `undefined` = **请把那一格删掉**（右栏那几颗输入框清空时就是这么传的）：
 *  直接 `{...cell, pad: undefined}` 会在对象里留一个**真键**（`'pad' in cell` 为真），
 *  而 `JSON.stringify` 又把它丢掉 —— 内存里与盘上两个样，判据跟着飘。 */
export function patchCells(el: ICanvasTableEl, range: ICanvasCellRange, patch: ICanvasCellLayoutPatch): ICanvasTableEl {
  const { r0, r1, c0, c1 } = normRange(el, range);
  const grid = gridOf(el).map((row) => [...row]);
  let hit = false;
  for (let r = r0; r <= r1; r += 1) {
    for (let c = c0; c <= c1; c += 1) {
      const cell = grid[r][c];
      if (!cell) continue;
      hit = true;
      const next: ICanvasCell = { ...cell, ...patch };
      for (const k of Object.keys(patch) as (keyof ICanvasCellLayoutPatch)[]) {
        if (patch[k] === undefined) delete next[k];
      }
      grid[r][c] = next;
    }
  }
  return hit ? { ...el, grid } : el;
}

/* --------------------------- 多块格选区（Ctrl 加 / 减） --------------------------- */

/** `(r,c)` 在不在这**一块**矩形里。 */
export function rangeHas(rg: ICanvasCellRange, r: number, c: number): boolean {
  return r >= rg.r0 && r <= rg.r1 && c >= rg.c0 && c <= rg.c1;
}

/** `(r,c)` 在不在这**一片**（一到多块）选区里。 */
export function rangesHave(ranges: readonly ICanvasCellRange[], r: number, c: number): boolean {
  return ranges.some((rg) => rangeHas(rg, r, c));
}

/** 每一块都摆正 + 夹到表内（逐块走 {@link normRange}），**夹完再并一遍**（{@link coalesceRanges}）。
 *  🔴 **顺序照旧**（`ranges[0]` 是「手上最新那一块」—— 元素库「加到这一格」、右栏读第一行
 *  占比都认它），**不排序**：排序会把「刚点的那一格」挪到中间去。
 *  🔴 **夹取会把几块压到同一处，所以夹完必须并**（真机走查逮到的）：Ctrl 选了第 1、3 两行，
 *  点「删除行」⇒ 两行都没了、都夹到剩下来的那一行上 ⇒ 不并的话 `ranges` 里躺着**两块一模一样**的
 *  东西 —— 屏幕上叠着看不出来，但卡头读数会写「已选 4 格」（表里只剩 2 格）、
 *  「合并」照样灰着并说「选了好几块不相邻的格子」。并一遍就回到一块。
 *  ⚠️ `coalesceRanges` 合并时**取靠前的那个下标**（`out[i] = …`）⇒ 并完 `ranges[0]` 仍是原来
 *  最靠前的那一块，上面那条「顺序」不被这一步破坏。 */
export function normRanges(el: ICanvasTableEl, ranges: readonly ICanvasCellRange[]): ICanvasCellRange[] {
  return coalesceRanges(ranges.map((rg) => normRange(el, rg)));
}

/** 把能拼成**一整块矩形**的几块并起来，反复并到并不动为止：
 *  · 同一行带 + 左右相邻（`a.c1+1 === b.c0` 或反过来）⇒ 并；
 *  · 同一列带 + 上下相邻 ⇒ 并；
 *  · 一块**整个盖住**另一块（夹取之后可能出现）⇒ 并成大的那块，小的丢掉。
 *  **其余情形一块都不动** —— 「Ctrl 顺着点一排相邻的格」读出来**还是一块**
 *  （合并那类「只对一整块有意义」的操作才用得下去），而**隔着一格点的两块照旧各是各的**。
 *  ⚠️ 判据是**恰好拼成矩形**，不是「框有重叠」：两块斜着错开的矩形并成外接框会**多出格子**
 *  （那几格用户根本没选）。 */
export function coalesceRanges(ranges: readonly ICanvasCellRange[]): ICanvasCellRange[] {
  const out = ranges.map((rg) => ({ ...rg }));
  const covers = (x: ICanvasCellRange, y: ICanvasCellRange) =>
    x.r0 <= y.r0 && x.r1 >= y.r1 && x.c0 <= y.c0 && x.c1 >= y.c1;
  let changed = true;
  while (changed) {
    changed = false;
    merge: for (let i = 0; i < out.length; i += 1) {
      for (let j = i + 1; j < out.length; j += 1) {
        const a = out[i];
        const b = out[j];
        const sameRows = a.r0 === b.r0 && a.r1 === b.r1;
        const sameCols = a.c0 === b.c0 && a.c1 === b.c1;
        const touchX = sameRows && (a.c1 + 1 === b.c0 || b.c1 + 1 === a.c0);
        const touchY = sameCols && (a.r1 + 1 === b.r0 || b.r1 + 1 === a.r0);
        if (!(touchX || touchY || covers(a, b) || covers(b, a))) continue;
        out[i] = {
          r0: Math.min(a.r0, b.r0),
          c0: Math.min(a.c0, b.c0),
          r1: Math.max(a.r1, b.r1),
          c1: Math.max(a.c1, b.c1),
        };
        out.splice(j, 1);
        changed = true;
        break merge;
      }
    }
  }
  return out;
}

/** **Ctrl 点一格 ⇒ 加 / 减**（用户口径 2026-10-13「表格要支持按住 ctrl 多选单元格」；
 *  手势范围钉死「只做 Ctrl + 点一格加减」）：
 *  · 这一点**已经在选区里** ⇒ 把它**减掉**（它所在那一块按这一点切成至多四条带
 *    —— 上带 / 下带 / 本行左带 / 本行右带，空的丢掉）；
 *  · 还没在 ⇒ 在**最前面**追加一个 1×1 的块（`ranges[0]` ＝手上最新那一块）。
 *  两头都过一遍 {@link coalesceRanges}（点成一排 ⇒ 还是一块）。
 *  🔴 **减到一块不剩 ⇒ 空数组**（调用方据此把格选区整个清掉 ⇒ 回到「整表」那一档；
 *  留一个空壳的话「选了 0 格」与「没选格（＝整表）」就分不开了）。 */
export function toggleCellRange(ranges: readonly ICanvasCellRange[], r: number, c: number): ICanvasCellRange[] {
  if (!rangesHave(ranges, r, c)) {
    return coalesceRanges([{ r0: r, c0: c, r1: r, c1: c }, ...ranges]);
  }
  const out: ICanvasCellRange[] = [];
  for (const rg of ranges) {
    if (!rangeHas(rg, r, c)) {
      out.push({ ...rg });
      continue;
    }
    if (r > rg.r0) out.push({ r0: rg.r0, c0: rg.c0, r1: r - 1, c1: rg.c1 });
    if (r < rg.r1) out.push({ r0: r + 1, c0: rg.c0, r1: rg.r1, c1: rg.c1 });
    if (c > rg.c0) out.push({ r0: r, c0: rg.c0, r1: r, c1: c - 1 });
    if (c < rg.c1) out.push({ r0: r, c0: c + 1, r1: r, c1: rg.c1 });
  }
  return coalesceRanges(out);
}

/** 这一片选区**是不是一整块**（＝恰好一块矩形）。
 *  🔴 这是「只对一整块有意义」那些操作的闸（合并那一颗，见 `ICanvasTablePanel`）：
 *  多块时它给 `null`，面板据此**灰掉并把理由写出来** —— 拿外接框去合并的话，
 *  两块之间**用户没选的那几格**会被一起吃掉。 */
export function asOneRect(ranges: readonly ICanvasCellRange[]): ICanvasCellRange | null {
  return ranges.length === 1 ? ranges[0] : null;
}

/** 这一片选区**覆盖到的行号**（去重、升序）—— 插删行 / 逐行列宽那几档读它。 */
export function rowsOfRanges(ranges: readonly ICanvasCellRange[]): number[] {
  const s = new Set<number>();
  for (const rg of ranges) for (let r = rg.r0; r <= rg.r1; r += 1) s.add(r);
  return [...s].sort((a, b) => a - b);
}

/** 这一片选区**覆盖到的列号**（去重、升序）。 */
export function colsOfRanges(ranges: readonly ICanvasCellRange[]): number[] {
  const s = new Set<number>();
  for (const rg of ranges) for (let c = rg.c0; c <= rg.c1; c += 1) s.add(c);
  return [...s].sort((a, b) => a - b);
}

/** 与这一片选区**相交的每一个锚点格**（判据与 {@link selectionBoxOf} 一字不差：
 *  「这一格占的行列范围与选区有没有重叠」—— 合并格被选到一半也算整格）。
 *  ⚠️ 一块都没相交 ⇒ 空数组（调用方据此不画框、也不写模型）。 */
export function anchorsOfRanges(el: ICanvasTableEl, ranges: readonly ICanvasCellRange[]): ICanvasTableCellBox[] {
  return tableBoxes(el)
    .flat()
    .filter((b) =>
      ranges.some((rg) => !(b.r > rg.r1 || b.r + b.rs - 1 < rg.r0 || b.c > rg.c1 || b.c + b.cs - 1 < rg.c0)),
    );
}

/** 这一片选区一共**几格**（按行列数数，合并格不摊开）—— 右栏卡头那颗读数用它。 */
export function cellCountOfRanges(ranges: readonly ICanvasCellRange[]): number {
  return ranges.reduce((a, rg) => a + (rg.r1 - rg.r0 + 1) * (rg.c1 - rg.c0 + 1), 0);
}

/** **逐块**把格子排布改成 `patch`（{@link patchCells} 的多块版）。
 *  ⚠️ 一块都没命中 ⇒ 返回**原对象**（`patchCells` 逐块守着这条，这里照旧传下去）。 */
export function patchCellsIn(
  el: ICanvasTableEl,
  ranges: readonly ICanvasCellRange[],
  patch: ICanvasCellLayoutPatch,
): ICanvasTableEl {
  let next = el;
  for (const rg of ranges) next = patchCells(next, rg, patch);
  return next;
}

/* ------------------------- 外来 HTML → 格子（识别那条链） ------------------------- */

/** 从 HTML 里认出来的**一格**：只有跨距与文字（还没有件 —— 造件是调用方的事）。 */
export interface ICanvasHtmlCell {
  cs?: number;
  rs?: number;
  /** 格里的文字（**保留 `$..$` 公式源码**；`<br>` 已换成换行） */
  text: string;
}

/** 一格的**文字**：只取字的节点（标签不认）。
 *
 *  ⚠️ **保留 `$..$`**：公式在 HTML 里就是字面的 `$…$`，而文字元素渲染时正是拿它排 MathML ——
 *  这里若把 `$` 洗掉，「识别出来的公式」在格子就退化成 `10m2` 那种排完的字符
 *  （从前 DOCX 出口就是这么丢的，见 `i-canvas-docx.ts` 的老注释）。
 *  ⚠️ `<br>` / `<p>` 折算成换行：单元格里没有 `pre-line`，换成 **字面换行**才排得出来
 *  （与 `textLinesOf` 认的那两种换行同一套）。 */
function cellTextOf(node: Element): string {
  let out = '';
  const walk = (n: Node): void => {
    if (n.nodeType === 3) {
      out += (n as { data?: string }).data ?? '';
      return;
    }
    if (n.nodeType !== 1) return;
    const tag = (n as Element).tagName.toLowerCase();
    if (tag === 'br') {
      out += '\n';
      return;
    }
    if (tag === 'script' || tag === 'style') return; // 白名单之外的东西：连字一起不要
    for (const k of Array.from(n.childNodes)) walk(k);
    if (tag === 'p' || tag === 'div') out += '\n';
  };
  walk(node);
  return out
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t ]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
}

/** **一段 `<table>` HTML → 格子**（带合并）。被盖住的位置是 `null`。
 *
 *  ⚠️ **行尾补齐的是「空格子」不是 `null`**：`null` 只留给「被合并盖住」那一种意思
 *  （渲染时它不吐 `<td>`，靠锚点的 `colspan` 表达）。缺的那一截补成 `null` 的话，
 *  这一行会少吐几个 `<td>` ⇒ 浏览器把后面几列**整体左移**（屏幕上「表格歪了一格」）。
 *
 *  两处用：① **识别进来的表**（接口给的原文就是一段 `<table>`）；
 *  ② **v1 老文件的迁移**（那时表格就是一段 HTML，见 `migrateCanvasModel`）。
 *
 *  ⚠️ **不解析、不转义、只取字**：走 DOM 是为了认 `colspan`/`rowspan` 与换行，
 *  取出来的是**纯文字**（所以不存在注入面，也就不必再过一遍 `sanitizeTableHtml` ——
 *  `<script>` 里的字都进不来，见 `cellTextOf`）。
 *  ⚠️ 没有 DOM（node 单测）时返回空网格：调用方据此走「一张空表」，而不是崩掉。 */
export function gridFromHtml(html: string): { cols: number; rows: (ICanvasHtmlCell | null)[][] } {
  if (typeof DOMParser === 'undefined') return { cols: 0, rows: [] };
  const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html');
  const trs = [...doc.querySelectorAll('tr')];
  const rows: (ICanvasHtmlCell | null)[][] = [];
  /** 每一列当前被上方 `rowspan` 占着的剩余行数 */
  const pending: number[] = [];
  let cols = 0;
  for (const tr of trs) {
    const row: (ICanvasHtmlCell | null)[] = [];
    let c = 0;
    const occupy = () => {
      while ((pending[c] ?? 0) > 0) {
        pending[c] -= 1;
        row[c] = null;
        c += 1;
      }
    };
    occupy();
    for (const td of [...tr.querySelectorAll('td,th')]) {
      occupy();
      const cs = Math.max(1, Number(td.getAttribute('colspan')) || 1);
      const rs = Math.max(1, Number(td.getAttribute('rowspan')) || 1);
      row[c] = { ...(cs > 1 ? { cs } : {}), ...(rs > 1 ? { rs } : {}), text: cellTextOf(td) };
      for (let k = 1; k < cs; k += 1) row[c + k] = null;
      if (rs > 1) for (let k = 0; k < cs; k += 1) pending[c + k] = rs - 1;
      c += cs;
    }
    occupy();
    cols = Math.max(cols, row.length);
    rows.push(row);
  }
  for (const row of rows) while (row.length < cols) row.push({ text: '' });
  return { cols, rows };
}

/** **表格方向转换**（用户口径 2026-10-18：「选中表格：水平转为垂直/垂直转为水平」）。
 *
 *  · `vertical`：把格子里所有件按阅读序（先行后列）铺成**一列**（N 行 × 1 列）；
 *  · `horizontal`：铺成**一行**（1 行 × N 列）。
 *
 *  ⇒ 选项表和普通表都适用；合并格会摊开成各自的格（单列/单行里没法表达跨行跨列），
 *  格子里的件与它们的内容原样保留。列宽/行高的自定义比例一并丢掉（形状变了，旧比例没有意义），
 *  表恢复到「宽两端撑满、高自适应内容」，与 `optionsToTable` 的表格同一副口径。
 *
 *  已经是目标方向（单列 / 单行）⇒ `null`（调用方提示，不进撤销栈）。 */
export type ICanvasTableOrientation = 'vertical' | 'horizontal';

export function reorientTable(el: ICanvasTableEl, direction: ICanvasTableOrientation): ICanvasTableEl | null {
  const rows = rowsOf(el);
  const cols = colsOf(el);
  if (direction === 'vertical' && cols <= 1) return null;
  if (direction === 'horizontal' && rows <= 1) return null;
  const cells: ICanvasCell[] = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const cell = el.grid[r]?.[c];
      if (cell) cells.push(cell);
    }
  }
  if (!cells.length) return null;
  const clean = (cell: ICanvasCell): ICanvasCell => {
    const next = { ...cell };
    delete next.cs;
    delete next.rs;
    return next;
  };
  const grid: (ICanvasCell | null)[][] =
    direction === 'vertical' ? cells.map((c) => [clean(c)]) : [cells.map((c) => clean(c))];
  const next: ICanvasTableEl = {
    ...el,
    cols: direction === 'vertical' ? 1 : cells.length,
    grid,
    autoW: 'span',
    autoH: 'content',
  };
  // 形状变了，旧的列宽/行高比例全部失效（留着只会让新表按旧比例歪着排）
  delete next.colW;
  delete next.rowH;
  delete next.colWByRow;
  return next;
}
