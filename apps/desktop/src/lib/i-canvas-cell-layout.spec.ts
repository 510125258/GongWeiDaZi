/** **格内流**的钉子：多层嵌套 · 布局 · 对齐 · 均分成几列 · 列数不限。
 *
 *  用户口径 2026-10-10：「新增容器组件，要支持多层嵌套以及设置布局和对齐方式；自动纵排的时候
 *  所有组件宽度要自动撑满，高度自适应内容；文字要支持行距/字距」+「还要支持均分成几列」+
 *  「列数不限」+「页面中的栏也是一个容器，只是固定一列并纵向布局」+「不管老卷」；
 *  2026-10-10 晚：「删除容器，增强表格…每格＝一个小容器」。
 *
 *  🔴 **这一份的前身是 `i-canvas-container.spec.ts`**（随容器删除改名）：机械一件没变，
 *  换只换**夹具** —— 容器那套排布（`layoutBox`）现在住在**表格的每一格里**，
 *  所以「一个容器」在这里写成「一张 1×1 表格 + 唯一那一格」。数一模一样，只是多了一层表。
 *  ⚠️ 与 `i-canvas-flow.spec.ts` 分开：那一份钉的是**页面**那半边（翻页/通栏带/续排/让位），
 *  这一份钉**格子里那一层**（含两层共用的那几件：段间距 / 栏间距 / 对齐）。
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_FLOW_GAP, reflow } from './i-canvas-flow';
import { autoWidthOf, hugHeightOf } from './i-canvas-text-flow';
import { addEl, blankModel, newElement, setSetup } from './i-canvas-doc';
import { TABLE_DEFAULT_PAD, TABLE_MIN_ROW_H, cellContentOffset, colsOf, gridOf, rowHeightsOf, rsOf, tableBoxes } from './i-canvas-table';
import type { ICanvasCell, ICanvasDocModel, ICanvasEl, ICanvasTableEl, ICanvasTextEl } from './i-canvas-model';

/** 一张**一格表**（`w` 400）—— 从前的「容器」。`x`/`y` 给多少就是多少，`h` 从 0 起
 *  （**只增不减**那条梯子才好量）。
 *
 *  ⚠️ **内边距显式给 0**：这一份量的是**排版本身**（谁挨着谁、多宽、多高），
 *  掺进那一圈缺省留白的话每个数都得带着它解释一遍。缺省那一档单独一条钉（见末节）。
 *  ⚠️ 夹具给的 `pad: 0` 摆在 `...seed` **前面** ⇒ 用例想改就改（要「没填」那一档就显式传
 *  `{ pad: undefined }`，那个 `undefined` 才盖得掉这个 0）。 */
const tableAt = (m: ICanvasDocModel, y: number, kids: ICanvasEl[], seed: Record<string, unknown> = {}) =>
  addEl(m, {
    ...(newElement('table', 0, 100, y, { w: 400, h: 0 } as never) as ICanvasTableEl),
    cols: 1,
    grid: [[{ children: kids, pad: 0, ...seed } as ICanvasCell]],
  });

/** 格里的一个文字子件（坐标**相对那一格**，给多少就是多少） */
const kid = (y: number, h = 40, seed: Record<string, unknown> = {}) =>
  newElement('text', 0, Number(seed.x ?? 0), y, { w: 380, h, text: `k${y}`, ...seed } as never);

/** 从前的「容器」= 这张表；从前的「块里的子件」= 这一格里的子件。 */
const tableOf = (m: ICanvasDocModel, i = 0) => m.elements[i] as ICanvasTableEl;
const cellOf = (t: ICanvasTableEl, r = 0, c = 0) => gridOf(t)[r]?.[c] as ICanvasCell;
const kidsOf = (m: ICanvasDocModel, i = 0) => cellOf(tableOf(m, i)).children;

/** 位置尺寸那一份（`id` 每次新建都不同，比的是几何） */
const gbox = (e: { x: number; y: number; w: number; h: number }) => ({ x: e.x, y: e.y, w: e.w, h: e.h });
const gboxes = (els: readonly { x: number; y: number; w: number; h: number }[]) => els.map(gbox);

/** **页面一件都不横move**：页面**恒自由**（见 `PackFrame.free`）⇒ 表格保持自己写的 `x = 100`、`w = 400`。
 *  ⚠️ 它是这一组的**底座**：表格真被页级那个「撑满」拉到版心宽 682、贴到左缘的话，格子里那套数
 *  就得跟着页面走 —— 两层数混在一起，红了也不知道该怪哪一层。
 *  🔴 **2026-10-12 起不再写 `layout: 'stack'`**：页面本来就没有第二档了（那一维整个退役，
 *  见 `ICanvasPageSetup.layout`），写不写都是同一个结果 —— 盘上留一行没读者的设置，
 *  只会让下一个人以为它有用。
 *  🔴 再往前：**2026-10-11 之前这里写的是 `align: 'start'`**（那一档当年蹭的是「一格不动」
 *  那条近路，用户口径「版式的左对齐不生效」）；更早则是靠 `layout: 'stack'` 表达「自由」。 */
const fixedPage = (m: ICanvasDocModel = blankModel()) => flowed(m);

/** 开了自动纵排的 A4 页（`at` 那一族的入口） */
function flowed(m: ICanvasDocModel = blankModel()): ICanvasDocModel {
  return setSetup(m, { paper: 'A4', flow: true });
}

describe('格子：多层嵌套', () => {
  /** 造一张**子表**（= 从前的「子容器」）：`w` 给死、`align: 'start'` —— 🔴 **宽度一格不变**
   *  是这些用例的关键。撑满那一路自带的「重排」循环只在**子件被撑宽**时才转起来
   *  （`at.w !== c.w`），所以只要宽度不变，更里面那些件能被排上就**只剩显式递归一条路**。
   *  ⚠️ 这不是为了好写：宽度不变正是真实场景（`align` 拨成「左/中/右」的格子、
   *  并排成行而豁免撑满的子表）—— 那种嵌套从前就是「孙件没人排」，而且什么都不报。
   *  ⚠️ 空格子继承表级 `align` ⇒ 这个 `'start'` **同时**是格内子件的缺省对齐 = 「左」，
   *  独处的子件会被贴到格左缘（内边距上）。要**保留子件自己写的 `x`** 得给格子 `layout: 'stack'`。 */
  const nest = (w: number, kids: ICanvasEl[], seed: Record<string, unknown> = {}) => ({
    ...(newElement('table', 0, 0, 0, { w, h: 0 } as never) as ICanvasTableEl),
    cols: 1,
    align: 'start' as const,
    grid: [[{ children: kids, pad: 0, ...seed } as ICanvasCell]],
  });

  /** 一路往里的那张表（每一层都只有一件：下一层的表） */
  const walk = (t: ICanvasTableEl, n: number): ICanvasTableEl =>
    n ? walk(cellOf(t).children[0] as ICanvasTableEl, n - 1) : t;

  it('🔴 三级嵌套：孙格里的件**真的排过**、孙表的高**真的长了**、外层把孙的算进去', () => {
    // 从前只排一层：孙件没人管（内容全叠在 y=0）、孙表的高也不长 —— 而且什么都不报。
    const m = reflow(fixedPage(tableAt(blankModel(), 400, [nest(300, [nest(200, [kid(0, 40), kid(300, 40)])])])));
    const grandOut = walk(tableOf(m), 2);
    // 孙格里的那两件：第 2 件被排到第 1 件下面（它原来写在 y=300）
    expect(cellOf(grandOut).children[0].y).toBe(0);
    expect(cellOf(grandOut).children[1].y).toBe(40 + DEFAULT_FLOW_GAP);
    // 孙表的高 = 两件 + 一道段间距（原来写的是 0）
    expect(grandOut.h).toBe(40 + DEFAULT_FLOW_GAP + 40);
    // 一层层往上：中层的高把孙表算进去了、外层把中层算进去了
    expect(walk(tableOf(m), 1).h).toBe(88);
    expect(tableOf(m).h).toBe(88);
  });

  it('🔴 四级嵌套、**每一层宽都不变** —— 只有显式递归排得动（重排循环这时一格都不转）', () => {
    // 把上一支的深度再压一层：`l4` 里的两件若没被排，`l4.h` 就是 0、件还叠在 y=0/300。
    const l4 = nest(200, [kid(0, 40), kid(300, 40)]);
    const l3 = nest(240, [l4]);
    const l2 = nest(280, [l3]);
    const m = reflow(fixedPage(tableAt(blankModel(), 400, [l2])));
    const l4out = walk(tableOf(m), 3); // 外层 → l2 → l3 → l4（**最里面那一层**）
    expect(cellOf(l4out).children.map((c) => c.y)).toEqual([0, 40 + DEFAULT_FLOW_GAP]);
    expect(l4out.h).toBe(88);
    // 每往上一层都在长（都把这层算进去了）
    expect(walk(tableOf(m), 2).h).toBe(88); // l3
    expect(walk(tableOf(m), 1).h).toBe(88); // l2
    expect(tableOf(m).h).toBe(88); // 外层
  });

  it('🔴 子表被撑宽 ⇒ **里面那些件按新宽重排**（外框撑到 400，里面的字不能还铺 300）', () => {
    // 中层自己写的是 300、被外层撑到 400 ⇒ 孙件必须跟着变成 400 宽，否则右边空一条，
    // 而且什么都不报（这正是「只排一层」那类 bug 的第二形态）。
    // ⚠️ 这一支走的是**撑满自带的重排循环**，与显式递归是两条路 —— 别把上面那两支的结论套过来。
    const grand = {
      ...(newElement('table', 0, 0, 0, { w: 200, h: 0 } as never) as ICanvasTableEl),
      cols: 1,
      grid: [[{ children: [kid(0, 40, { w: 200 })], pad: 0 } as ICanvasCell]],
    };
    const mid = {
      ...(newElement('table', 0, 0, 0, { w: 300, h: 0 } as never) as ICanvasTableEl),
      cols: 1,
      grid: [[{ children: [grand], pad: 0 } as ICanvasCell]],
    };
    const m = reflow(fixedPage(tableAt(blankModel(), 400, [mid])));
    const midOut = walk(tableOf(m), 1);
    const grandOut = walk(tableOf(m), 2);
    expect(midOut.w).toBe(400); // 中层被撑到外层的整格宽
    expect(grandOut.w).toBe(400); // 孙表跟着
    expect(cellOf(grandOut).children[0].w).toBe(400); // 孙件也撑满
  });

  it('嵌套里的坐标**逐层相对**（孙件写的是相对孙格的数，不是纸面坐标、也不是爷爷的）', () => {
    // ⚠️ 子件**必须比格子窄**：`widthIn` 是「只收不放」，撑满整格的件算下来 `x` 一律被夹到 0
    //   （`clamp(minX - cellLeft, 0, cellW - rowW)` 里那个上界成了 0）—— 那是另一件事，别混进来。
    // 🔴 两格都取**自由**档：「`x` 一格不动」现在只归自由（左/中/右/撑满四档都会重新落位，
    //   见上一节那两支）—— 要量「相对坐标」得先让 `x` 有机会原样留下来。
    const grand = { ...nest(200, [kid(99, 40, { x: 20, w: 100 })], { layout: 'stack' }), x: 20 };
    const mid = { ...nest(300, [grand], { layout: 'stack' }), x: 30 };
    const m = reflow(fixedPage(tableAt(blankModel(), 400, [mid])));
    const midOut = walk(tableOf(m), 1);
    const grandOut = walk(tableOf(m), 2);
    // 中层被外层撑满 ⇒ 贴到外层格左缘（30 那个数就此作废）
    expect(midOut.x).toBe(0);
    // 孙表在中层里的横向位置：**就是它自己写的 20**（中层被挪到 0 不并进来）
    expect(grandOut.x).toBe(20);
    // 孙件在孙格里的横向位置：还是 20（30 + 20 那种「一路加起来」只发生在求绝对坐标的时候）
    expect(cellOf(grandOut).children[0].x).toBe(20);
    // 纵向上从**孙格的内顶**重新起算（fixture 写的是 99）
    expect(cellOf(grandOut).children[0].y).toBe(0);
  });

  it('🔴 同一个模型换成缺省的竖排（「左」档）：每一层只认**自己那一格**的内边距', () => {
    // 上一支用自由档量「相对」；这一支补上另一条路：竖排 + 「左」时 `x` 由**自己那一格**的
    // 内边距定 —— 孙表落 8（中层那格）、孙件落 16（孙格那格）。「一路加起来」会得到 24。
    // 🔴 **两条 `w` 断言的性质不同**（2026-10-11 起）：孙表是 `kind:'table'`，不吃
    //    `fillAlways` ⇒ 「左」照旧保留它自己写的 200；孙件是**文字件** ⇒ 恒铺满那一格
    //    （`w = 200 - 2×16`）。这一对正好把这条分界钉在纸上。
    const grand = nest(200, [kid(99, 40, { x: 20, w: 100 })], { pad: 16 });
    const mid = nest(300, [grand], { pad: 8 });
    const m = reflow(fixedPage(tableAt(blankModel(), 400, [mid])));
    const grandOut = walk(tableOf(m), 2);
    expect(grandOut.x).toBe(8); // 中层那一格的内边距
    expect(grandOut.w).toBe(200); // 子表不是文字件 ⇒ 「左」照旧保留自己的宽（撑满会成 400 - 2×8）
    expect(cellOf(grandOut).children[0].x).toBe(16); // 孙格自己的内边距
    expect(cellOf(grandOut).children[0].w).toBe(200 - 32); // 文字件恒铺满孙格的内容区
    expect(cellOf(grandOut).children[0].y).toBe(16); // 纵向也从孙格内顶（= 同一份内边距）起算，99 作废
  });
});

describe('格子：撑满与对齐', () => {
  it('🔴 撑满（缺省）：独行的子件 `w` = 内宽、`x` = 内边距', () => {
    // 子件自己写 `w: 120`（**故意不写成 380**）—— 不然「撑满」与「没撑满」在这里是同一个数，
    // 断言就成了空气（子件缺省 `w` 本来就是 380，而那正好也是 400 - 2×10）。
    const m = reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 120 })], { pad: 10 })));
    const [c] = kidsOf(m);
    expect(c.x).toBe(10);
    expect(c.w).toBe(380); // 400 - 2×10
  });

  it('🔴 开着 `autoW` 的子件**不参与撑满**（阳性 / 阴性一对）', () => {
    // 🔴 这一条同时钉住**两处**（缺一处这条就红）：
    //    ① 量高那一趟拿的宽是**这一件自己的宽**（`w: 120`）而不是内宽 400 ——
    //       20 个全角在 120 下折成 3 行、最宽那行 8 个字 = 112 ⇒ 自动宽 114；
    //       若按内宽算则是整段一行 280 ⇒ 282（两个数分得开，正是这条用例的用处）。
    //    ② 落位那一趟**不把它拉满**：不然上面算出来的宽当场被覆盖成 400。
    const auto = kidsOf(
      reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 120, text: '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉', autoW: 'content' })])), { hug: true }),
    )[0];
    expect(gbox(auto)).toMatchObject({ x: 0, w: 114 });
    // 阴性对照：**同一件、同一个 `w: 120`**，没开 `autoW` ⇒ 照旧被拉到内宽 400
    const plain = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 120, text: '甲乙' })])), { hug: true }))[0];
    expect(gbox(plain).w).toBe(400);
  });

  it('🔴 「撑满剩余」（宽）在格子里铺满**内容区**（阳性 / 阴性一对）', () => {
    // ⚠️ 这一条同时钉住内边距（`pad: 10`）：撑满撑的是**内容区**（400 - 2×10），
    //   给成 0 / 400 会把内边距也吃进去（画出来比别的件宽一圈）。
    // 🔴 两档必须在同一件上量出**不同**的两个数（`'content'` 是「贴着字」，见上一条）。
    // 🔴 阴性对照 2026-10-11 从「左档的普通件」换成了**适应内容**：普通**文字件**现在
    //   左右中三档**也**铺满（{@link PackFrame.fillAlways}），拿它当对照已经成了空气 ——
    //   而 `'content'`（16，贴着「k0」那两个字）仍然与 380 分得开。
    const one = (seed: Record<string, unknown>, align: string) =>
      gbox(
        kidsOf(
          reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 120, ...seed })], { pad: 10, align })), { hug: true }),
        )[0],
      );
    expect(one({ autoW: 'fill' }, 'start')).toMatchObject({ x: 10, w: 380 });
    expect(one({ autoW: 'content' }, 'start').w).toBe(16);
    // 本层缺省（撑满）时两档的差别：适应内容贴着这两个字（16）、撑满剩余铺满内容区（380）
    expect(one({ autoW: 'content' }, 'stretch').w).toBe(16);
    expect(one({ autoW: 'fill' }, 'stretch').w).toBe(380);
    // 🔴 左/中/右三档下**普通文字件**给的数逐位相同（都铺满内容区）：「字靠哪边」不再进模型
    expect(one({}, 'start')).toEqual(one({}, 'center'));
    expect(one({}, 'end').w).toBe(380);
  });

  it('🔴 「撑满剩余」（宽）在**自由**格里也铺满内容区（那一档本来谁都不动宽）', () => {
    // 「自由」= 各件保留自己的 `x`/`w` —— 撑满剩余是**用户点出来的**，按它的意思铺满内容区。
    // ⚠️ 没有这一条的话，那一档里 `left`/`width` 会悄悄给成 `0`/`400`（内边距被吃掉）。
    const one = (seed: Record<string, unknown>) =>
      gbox(kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 120, ...seed })], { pad: 10, layout: 'stack' })), { hug: true }))[0]);
    expect(one({ autoW: 'fill' })).toMatchObject({ x: 10, w: 380 });
    expect(one({})).toMatchObject({ x: 0, w: 120 }); // 自由档：一格不动
  });

  it('🔴 并排的一行**在「自由」档豁免**（两件都拉成整宽会叠在一起）', () => {
    // 「姓名：____」那种：纵向压得上、横向不重叠 ⇒ `sameRow` 认成一行、整行一起搬。
    // ⚠️ 这条豁免**现在只住在「自由」档**（用户口径 2026-10-10「横排和竖排要改变布局」）：
    //   竖排/横排是**排版器说了算**的两档，它们得能把对方排出来的东西收回来（见下一支）。
    const m = reflow(
      fixedPage(
        tableAt(
          blankModel(),
          400,
          [
            kid(0, 24, { x: 0, w: 48, text: '姓名：' }),
            kid(0, 24, { x: 60, w: 68, text: ' ' }),
          ],
          { layout: 'stack' },
        ),
      ),
    );
    const [a, b] = kidsOf(m);
    expect(gbox(a)).toMatchObject({ x: 0, w: 48 });
    expect(gbox(b)).toMatchObject({ x: 60, w: 68 }); // 一件都没被拉宽
    expect(gbox(b).y).toBe(0); // 并排的一行**整行**一起走：`y` 也一样
  });

  it('🔴 **错开的一排**在「自由」格里也算一行（第七十轮：错开多少留多少）', () => {
    // 同一个 `sameRow` 判据，这一轮**纵向那半条**从「压上 60%」松成「压上这条带一丝就算」。
    // 夹具：横向分开、纵向只压上 10（不足 0.6×40 = 24）—— 旧判据把它拆成两行。
    const straddle = [
      kid(0, 40, { x: 0, w: 180, text: '甲' }),
      kid(30, 40, { x: 220, w: 180, text: '乙' }),
    ];
    const free = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, straddle, { layout: 'stack' }))));
    expect(gboxes(free)).toEqual([
      { x: 0, y: 0, w: 180, h: 40 },
      // 🔴 2026-10-16 新口径：同一行一律**贴顶**（低的那件升上来 ——「只要上面的空间并且能放下
      //    就要上去」＝报表那一侧的 `flowPack`）；x/w 仍旧一格不动，只有错开的那 30 抹平。
      { x: 220, y: 0, w: 180, h: 40 },
    ]);

    // 🔴 **阴性对照**：同一对件、同一份坐标，只把格子的布局从「自由」换成「竖排」——
    //    竖排是**排版器说了算**的那一档（`PackFrame.noParallel`，这一轮一个字没碰）⇒
    //    照旧一件一行、各撑满整格宽（下面那份坐标与上面**必须不一样**，不然就是判据漏进了竖排）。
    const col = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, straddle, { layout: 'column' }))));
    expect(gboxes(col)).toEqual([
      { x: 0, y: 0, w: 400, h: 40 },
      { x: 0, y: 40 + DEFAULT_FLOW_GAP, w: 400, h: 40 },
    ]);
    expect(gboxes(col)).not.toEqual(gboxes(free));
  });

  it('🔴 **横排 → 竖排 回得来**（并排豁免不许带进竖排）', () => {
    // 真机症状（2026-10-10）：格子里两件先切「横排」并排落下，再切回「竖排」——
    // `layout` 变了、坐标**一个像素都没动**（落盘那份文件里还是并排那两件），
    // 看着就是「切了没反应」。根因：`packRows` 那条「并排的一行」豁免把 `横排` 排出来的两件
    // 当成**手摆的一行**整行搬走 ⇒ 竖排一件都不用动。豁免只在**自由**档留下（见上一支）。
    const start = [
      kid(0, 40, { x: 0, w: 196, text: '123456' }),
      kid(0, 40, { x: 204, w: 196, text: '789' }),
    ];
    const row = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, start, { layout: 'row' }))));
    expect(gboxes(row)).toEqual([
      { x: 0, y: 0, w: 196, h: 40 },
      { x: 204, y: 0, w: 196, h: 40 },
    ]);
    // 拿**横排排出来的那份坐标**当输入、切回竖排 ⇒ 必须真的收回来（一件一行、各撑满整宽）
    const back = kidsOf(
      reflow(
        fixedPage(
          tableAt(
            blankModel(),
            400,
            row.map((k) => kid(0, 40, { x: k.x, w: k.w })),
            { layout: 'column' },
          ),
        ),
      ),
    );
    expect(gboxes(back)).toEqual([
      { x: 0, y: 0, w: 400, h: 40 },
      { x: 0, y: 48, w: 400, h: 40 },
    ]);
    // 🔴 **阴性对照**：把 `layoutBox` 里那三处的 `noParallel: true` 摘掉 ⇒ 这两件被 `sameRow`
    //    认成「一行」，`back` 退回 `row` 那份读数、下面这行当场红 —— 那正是用户报的那一幕。
    expect(gboxes(back)).not.toEqual(gboxes(row));
  });

  it('🔴 `align` 三档在**模型里**逐位相同（件都铺满；「字靠哪边」归渲染期 `text-align`）', () => {
    // 分家之前：`'center'` 把 `x` 挪到槽中间、`'start'` 给 0 ——「先撑满、再改中」那条路上
    // 件**早就铺满了**，再挪也挪不动（用户口径：「表格的水平对齐不生效」）。
    // 现在模型里一个数都不差，屏幕上的差别全在 `cellAlignOf` 吐的那条 `text-align` 上
    // （渲染那一侧的钉子见 `i-canvas-html.spec.ts`；编辑器就地改字那一份见 `editAlignOf`）。
    const at = (align: string) =>
      gboxes(kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 100 })], { align })))));
    expect(at('center')[0]).toEqual({ x: 0, y: 0, w: 400, h: 40 });
    expect(at('start')).toEqual(at('center'));
    expect(at('end')).toEqual(at('center'));
    expect(at('stretch')).toEqual(at('center'));
  });

  it('🔴 「左」= **贴格左缘**（`x` 落到那一格的内边距上），不是「保留 `x`」', () => {
    // 从前这一档走的是**投影**（`clamp(minX - cellLeft, …)`）⇒ 子件写多少 `x` 就留多少 ——
    // 于是一整排里「中/右/撑满都在动、唯独左点了没反应」（用户口径：合并格的对齐「有些不生效」）。
    // 「保留 `x`」本是**自由**档的语义（见 `'stack'` 那一支），不该挂在「左」上。
    // 四档现在一视同仁：`alignOff` 对 `'start'`/`'stretch'` 都给 0 ⇒ 贴左缘。
    // 🔴 **拿图片（非文字件）量**：文字件四档里恒铺满（`PackFrame.fillAlways`），拿它量
    //    得到的 400 分不出这四档 —— 图片才留得住「左/中/右 = 件在槽里靠哪边」这条老语义。
    const img = newElement('image', 0, 33, 0, { w: 100, h: 40, src: 'data:image/png;base64,AA' } as never);
    const m = reflow(fixedPage(tableAt(blankModel(), 400, [img], { align: 'start' })));
    const [c] = kidsOf(m);
    expect(gbox(c)).toMatchObject({ x: 0, w: 100 }); // 那个 33 作废：贴到格内左缘（这一格 `pad: 0`）
    // 对照那一档：同一张图在「撑满」下被拉成整格宽
    const wide = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, [img], { align: 'stretch' }))))[0];
    expect(wide.w).toBe(400);
  });

  it('🔴 页面级 `align` 是**死值**：写 `\'start\'` 与不写，页面上的表都保留自己的 `x`', () => {
    // 2026-10-11 之前 `packRows` 的横向偏移有两道闸：里面那道管**格子与分栏页**
    // （上一轮摘掉的），外面那道（`cols || fr.align !== 'start'`）**只管不分栏的页面** ——
    // 于是「左」在页面上是「贴版心左缘」（`tableAt` 给这张表的 `x` 是 100，会被挪到 56）。
    // 🔴 **2026-10-12 起页面恒自由**（`PackFrame.free`，见 `ICanvasPageSetup.layout`）：
    //    页面这一层**一个 `align` 读者都没有**，两道闸一起作废，那个 100 原样留着。
    // ⚠️ 它**不影响格子那一层**：格里的「左/中/右」照旧管对齐（上面那几条就是它们的钉子）。
    const left = tableOf(reflow(setSetup(tableAt(blankModel(), 400, [kid(0, 40)]), { paper: 'A4', flow: true, align: 'start' })));
    const free = tableOf(reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40)]))));
    expect(gbox(left)).toMatchObject({ x: 100, w: 400 });
    expect(gbox(free)).toEqual(gbox(left)); // 阴性对照：不写这一位 ⇒ 逐位相同
  });

  it('🔴 `align` 不填 ⇒ **撑满**（不是「没读到就当左」）', () => {
    const implicit = reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 100 })])));
    const explicit = reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 100 })], { align: 'stretch' })));
    expect(gboxes(kidsOf(implicit))).toEqual(gboxes(kidsOf(explicit)));
    expect(kidsOf(implicit)[0].w).toBe(400);
  });

  it('🔴 `layout` 不填 ≡ `layout: \'column\'`（缺省真的落在纵排上）', () => {
    const fake = () => [kid(0, 40, { w: 100 }), kid(300, 40, { w: 100 })];
    const implicit = reflow(fixedPage(tableAt(blankModel(), 400, fake())));
    const explicit = reflow(fixedPage(tableAt(blankModel(), 400, fake(), { layout: 'column' })));
    expect(gboxes(kidsOf(implicit))).toEqual(gboxes(kidsOf(explicit)));
    // 阴性对照：真的走的是「纵排 + 撑满」那一条（不是「没读到就自由」）
    expect(kidsOf(implicit)[0].w).toBe(400);
    expect(kidsOf(implicit)[1].y).toBe(40 + DEFAULT_FLOW_GAP);
  });

  it('🔴 `layout: \'stack\'`（自由）≡ **改动前的老块**：`x`/`w` 一格不动，只往下堆', () => {
    // 「老卷子一格不动」这句话现在**只对显式点「自由」的格子成立** —— 用户口径「不管老卷」
    // 的必然结果，`Ctrl+Z` 之外唯一的退路就是这一档。
    const fake = [kid(0, 40, { x: 25, w: 100 }), kid(300, 40, { x: 25, w: 100 })];
    const m = reflow(fixedPage(tableAt(blankModel(), 400, fake, { layout: 'stack' })));
    expect(gboxes(kidsOf(m))).toEqual([
      { x: 25, y: 0, w: 100, h: 40 },
      { x: 25, y: 40 + DEFAULT_FLOW_GAP, w: 100, h: 40 },
    ]);
  });

  it('🔴 连跑两趟**逐位相同**（撑满后的 `w`/`x` 是个投影，第二趟还是它）', () => {
    const once = reflow(
      fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 100 }), kid(300, 60, { w: 120 })], { pad: 10 })),
    );
    const twice = reflow(once);
    expect(gboxes(kidsOf(twice))).toEqual(gboxes(kidsOf(once)));
    expect(tableOf(twice).h).toBe(tableOf(once).h);
  });
});

/** **手工尺寸**（`ICanvasAutoSize` 的第三档）—— 用户口径 2026-10-11 第八十二轮：
 *  「**图片放到单元格中后，无论哪种模式都应该要支持随意缩放**」。
 *
 *  🔴 从前的真机那一幕：格子的缺省对齐是「撑满」（`boxEnvOf`：`cell?.align ?? box.align ?? 'stretch'`），
 *  而两处 `filled` 判据写的是「非 `'content'` 就算撑满」—— 于是「手工拖出来的尺寸」与「没设过」
 *  在引擎眼里是同一个状态（都读成 `null`）⇒ 在格子里把图拖大，**松手弹回整格宽**。
 *  修法是**显式第三档** `'manual'` ＋ 判据收紧成 `m === null`（`layoutBox` 与 `packGrid` 两处）。
 *
 *  ⚠️ **每条都带阴性对照**（同一件、同一个 `w`，只是不写 `autoW`）—— 少了它，
 *  「把 `filled` 直接删掉」那条改法也能让这一族全绿，而它会把全仓的「撑满」一起废掉。
 *  ⚠️ 量尺寸**必须用图片**（非文字件）：文字件在格子这一层**恒铺满**（`PackFrame.fillAlways`），
 *  三档在它身上量出来的 `w` 是同一个数（分不开）。 */
describe('格子：手工尺寸（第八十二轮）', () => {
  /** 格子里的一张图：`w: 100` —— 与整格宽 400 分得开（撑满与不撑满一眼可辨）。 */
  const img = (seed: Record<string, unknown> = {}) =>
    newElement('image', 0, 33, 0, { w: 100, h: 40, src: 'data:image/png;base64,AA', ...seed } as never);
  /** 一张图在**这一格**里排完之后的样子（`layout` 两档各量一遍）。 */
  const laid = (seed: Record<string, unknown>, layout = 'column') =>
    gbox(kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, [img(seed)], { layout })), { hug: true }))[0]);

  it('🔴 竖排：标了 `\'manual\'` 的图**留得住**自己的宽（阴性对照：没标 ⇒ 照旧拉成整格宽）', () => {
    // 阴性对照**先跑**：证明这一格真的会「撑满」（不然下面那条「保住了 100」是空过）。
    expect(laid({})).toMatchObject({ w: 400 });
    expect(laid({ autoW: 'manual' })).toMatchObject({ w: 100, h: 40 });
  });

  it('🔴 横排：**同一个数**也得留住（`packGrid` 那一处）—— 两处漏一处就是「横排保住了、竖排又弹回」', () => {
    // ⚠️ 横排与竖排走的是**两条不同的路**：竖排落位在 `layoutBox` 的 hug 那一趟，
    //    横排落位在 `packGrid`。两处的 `filled` 是同一句判据，这里一行钉住它俩不许分家。
    expect(laid({}, 'row')).toMatchObject({ w: 400 });
    expect(laid({ autoW: 'manual' }, 'row')).toMatchObject({ w: 100, h: 40 });
  });

  it('🔴 **页面上的件同理**：页面流**一格都不动它**（两档同答，分界只在格子里）', () => {
    // 从前这里是「缺省那一位没写 ⇒ 独占一行被撑满成版心宽 682」——2026-10-12 起页面恒自由，
    // 那一档退役 ⇒ 两档（写没写 `'manual'`）答案相同：**用户画的框原样落**。
    // ⚠️ 「标过的那一轴不动」这条口径**照旧活着**，只是它现在只在**格子**里分得出两档
    // （上面 `laid(...)` 那几条就是它的钉子）。
    const laidOnPage = (seed: Record<string, unknown>) =>
      gbox(reflow(setSetup(addEl(blankModel(), img(seed) as never), { paper: 'A4', flow: true }), { hug: true }).elements[0]);
    expect(laidOnPage({})).toMatchObject({ w: 100, h: 40 }); // 缺省那一位没写
    expect(laidOnPage({ autoW: 'manual' })).toMatchObject({ w: 100, h: 40 }); // 拖过的那个数
  });

  it('🔴 图比格子还宽：**夹回来的只有宽，高不许跟着缩**（不然「往右拖」会把图越拖越小）', () => {
    // 真机读数（格内宽 335、图原本撑满整格 455×215）：落位那句 `h: heightInW(el, w)` 拿
    // **用户拖出去的那个宽**（455）当基准给高缩比例 ⇒ 拖一次 215 → 158、再拖一次 158 → 116
    // （每趟恰好 ×335/455），屏幕上表现为「往右拖，图越来越矮」，控制台里一个错都不报。
    // 判据：`'manual'` 的意思是「这两个数用户亲手定的，引擎别碰」——宽被容器夹是容器的事，
    // 高不该跟着改。
    const wide = (seed: Record<string, unknown>) => newElement('image', 0, 0, 0, { w: 500, h: 300, src: 'data:image/png;base64,AA', ...seed } as never);
    const laidWide = (seed: Record<string, unknown>, layout = 'column') =>
      gbox(kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, [wide(seed)], { layout })), { hug: true }))[0]);
    // 竖排（`packRows` 落位那一处）与横排（`packGrid`）**两处都要**：漏一处就是
    // 「竖排保住了、横排越拖越小」。
    expect(laidWide({ autoW: 'manual' })).toMatchObject({ w: 400, h: 300 });
    expect(laidWide({ autoW: 'manual' }, 'row')).toMatchObject({ w: 400, h: 300 });
    // 阴性对照：**没标** `'manual'` 的那一档照旧**等比缩**（撑满/收窄把图压扁是不行的，
    // 这条闸证明上面那个 300 不是「这一族本来就不缩高」白给的）。
    expect(laidWide({})).toMatchObject({ w: 400, h: 240 }); // 300 × 400/500
    expect(laidWide({}, 'row')).toMatchObject({ w: 400, h: 240 });
  });

  it('🔴 `\'manual\'` 与 `\'fill\'` **不是一档**：前者保住自己的数，后者照旧铺满内容区', () => {
    // 判据收紧成 `m === null` 之后，`'fill'` 那半条（`m === 'fill'`）一个字没动：
    // 用户亲手点「撑满剩余」的那一档仍然是**无条件铺满**（这是「别把用户明说的意图弄丢」那条）。
    // 🔴 2026-10-12 起它**保持自己那个 `x`**（图写在 33），只把右边铺到内容区右缘 ⇒ 367 宽。
    //    从前那一支先把它**拽到格左缘**再铺满（`x: 0, w: 400`）—— 与「撑满剩余就是撑满**当前**
    //    剩余的空白区、不是撑满整格」那条口径（2026-10-10）自己打架；那一档已拿掉。
    expect(laid({ autoW: 'fill' })).toMatchObject({ x: 33, w: 367 });
    expect(laid({ autoW: 'manual' }).w).toBe(100);
  });

  it('🔴 `\'content\'`（适应内容）在两处判据下**逐位不变**：这一档从前就不参与撑满', () => {
    // 收紧 `!== 'content'` → `=== null` 的时候，`'content'` 是**必须逐位不变**的那一档
    // （存量 `.ick` 里全是它）—— 这一条是那次改动的**回归闸**。
    // ⚠️ 拿**文字件**量（图片量不出「适应内容」⇒ 它那一档本来就原样不动，与 `'manual'` 同数、
    //    分不出是哪条路）：把字排窄一点，适应内容给的就是「贴着字」那个宽（不为 120）。
    const textAuto = gbox(
      kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 120, text: '甲乙丙丁', autoW: 'content' })])), { hug: true }))[0],
    );
    expect(textAuto.w).toBeLessThan(120);
    // 阴性对照：同一件不写 `autoW` ⇒ 照旧铺满整格（证明上面那个「小于 120」不是件本身给的）
    expect(gbox(kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 120, text: '甲乙丙丁' })])), { hug: true }))[0]).w).toBe(400);
  });
});

describe('格子：撑满**高**（第八十四轮「图片的高也要支持撑满」＋「是单元格里面的」）', () => {
  /** 一张**一格表**、高**写死** `h`（里头的件才有「剩余」可撑）、`pad: 0`（量的是排版本身）。 */
  const boxAt = (m: ICanvasDocModel, y: number, h: number, kids: ICanvasEl[], seed: Record<string, unknown> = {}) =>
    addEl(m, {
      ...(newElement('table', 0, 100, y, { w: 400, h } as never) as ICanvasTableEl),
      cols: 1,
      grid: [[{ children: kids, pad: 0, ...seed } as ICanvasCell]],
    });
  /** 格里的一个**图片**子件 —— 真机上按「撑满」的就是它（`h` 与 `autoH` 都由用例给）。 */
  const img = (y: number, h: number, seed: Record<string, unknown> = {}) =>
    newElement('image', 0, 0, y, { w: 380, h, src: 'data:image/png;base64,AA', ...seed } as never);

  it('🔴 阳性 / 阴性一对：`autoH: \'fill\'` 的图**铺到这一格的内容底边**；没标的一格不动', () => {
    // ⚠️ 内边距给 10：撑满撑的是**内容区**（250 - 上 10 - 下 10），给 0 的话
    //    「铺到内容底边」与「铺到格子底边」是同一个数，这条就成了空气。
    const one = (seed: Record<string, unknown>) => {
      const m = reflow(fixedPage(boxAt(blankModel(), 400, 250, [img(0, 140, seed)], { pad: 10 })), { hug: true });
      return gbox(kidsOf(m)[0]);
    };
    expect(one({ autoH: 'fill' })).toMatchObject({ x: 10, y: 10, h: 230 }); // 250 - 10 - 10
    expect(one({}).h).toBe(140); // 阴性对照：没标 ⇒ 那个高是用户给的，排版器不许动
    expect(one({ autoH: 'content' }).h).toBe(140); // 「适应内容」的图量不出内容高 ⇒ 同样不动
  });

  it('🔴 **碰到件就停**：下边有件时撑满**不越过它**（只到它的上缘，不是铺到格子底）', () => {
    // 纵排里排版器把下边那件紧挨着排在 `这件的高 + 段间距`，所以「剩余」本来就是 0
    // ⇒ 撑满在**这一档是个不动点**。这一条钉的是**它不许越过下边那件**
    // （越过去就是把下边那件压住 / 裁掉）。⚠️ 格间距显式给 0，数才不带着那一圈解释。
    // ⚠️ 图也写满格宽（`w: 400`）：380 宽的图在 400 宽的格里会被 `heightInW` 按比例顺手拉成 63，
    //    那 3px 与「碰不碰到下边那件」无关（同一个坑第八十四轮踩过两次）。
    const one = (seed: Record<string, unknown>) =>
      gbox(
        kidsOf(
          reflow(fixedPage(boxAt(blankModel(), 400, 250, [img(0, 60, { w: 400, ...seed }), kid(120, 20, { text: '下面那件' })], { gap: 0 })), {
            hug: true,
          }),
        )[0],
      );
    expect(one({ autoH: 'fill' }).h).toBe(60); // 60 + 0 = 下边那件的上缘；**不是** 250
    expect(one({}).h).toBe(60); // 阴性对照
  });

  it('🔴 格子里**排两遍**逐位相同、表自己的高也不长（这一族最怕每存一次盘长一截）', () => {
    const once = reflow(fixedPage(boxAt(blankModel(), 400, 250, [img(0, 140, { autoH: 'fill' })], { pad: 10 })), { hug: true });
    const twice = reflow(once, { hug: true });
    expect(JSON.stringify(twice.elements[0])).toBe(JSON.stringify(once.elements[0]));
    expect(tableOf(twice).h).toBe(250); // `contentHOf` 追上来了也只有 250（撑满的件不会把表顶高）
  });

  it('🔴 表里三行、中间那行的图撑满 ⇒ **其余各行不许被打回内容高**（真机上那一幕）', () => {
    /** 三行一格、高 300、内边距 0：第 0 / 2 行的字各写 30 / 70，第 1 行住着那张图。
     *  ⚠️ 图**写满格宽**（`w: 400`）：图的高是**跟着宽**按比例走的（`heightInW`），
     *  写 380 的话排版器会把它顺手改成 105 —— 那 5px 与这一条要量的东西无关。 */
    const three = (imgSeed: Record<string, unknown>) =>
      addEl(fixedPage(blankModel()), {
        ...(newElement('table', 0, 100, 400, { w: 400, h: 300 } as never) as ICanvasTableEl),
        cols: 1,
        pad: 0,
        grid: [
          [{ children: [kid(0, 30, { text: '上' })], pad: 0 } as ICanvasCell],
          [{ children: [img(0, 100, { w: 400, ...imgSeed })], pad: 0 } as ICanvasCell],
          [{ children: [kid(0, 70, { text: '下' })], pad: 0 } as ICanvasCell],
        ],
      });
    const before = reflow(three({}), { hug: true });
    const hPre = rowHeightsOf(tableOf(before, 0));
    expect(hPre).toEqual([45, 150, 105]); // 富余 100 按 30:100:70 摊
    // 🔴 「按下撑满」＝右栏那一支**两笔一起写**（`ICanvasEditSections.tsx` 的 `setAuto`）：
    //    ① `h` ← **这一格现在的内容高**（150，`cellFillHeightOf`）；② `autoH: 'fill'`。
    //    先写①是**承重的**：行高那条链拿 `h` 当定点，只写②的话排版器还以为这一件是 100 那么矮
    //    ⇒ 真机症状正是「按了撑满，图没变、别的行倒长了」（下面那条阴性对照就是那一幕）。
    const t0 = tableOf(before, 0);
    const grid = gridOf(t0).map((row) => [...row]);
    const one = (h1: number, autoH: 'fill' | undefined) => {
      const g = grid.map((row) => [...row]);
      g[1][0] = {
        ...(g[1][0] as ICanvasCell),
        children: (g[1][0] as ICanvasCell).children.map((k) => ({ ...k, h: h1, autoH })),
      };
      return reflow({ ...before, elements: [{ ...t0, grid: g }, ...before.elements.slice(1)] }, { hug: true });
    };
    // 阴性对照（**真跑**）：只写 `autoH`、不先写 `h` ⇒ 图还是 100（撑满那行被钉在它的 `h` 上），
    // 而富余 100 全摊给**另外两行**（30:70 ⇒ 各 +30 / +70）—— 就是「图没变、别的行倒长了」那一幕。
    const half = reflow(
      { ...before, elements: [{ ...t0, grid: grid.map((row, r) => (r === 1 ? [{ ...(row[0] as ICanvasCell), children: (row[0] as ICanvasCell).children.map((k) => ({ ...k, autoH: 'fill' as const })) }] : row)) }, ...before.elements.slice(1)] },
      { hug: true },
    );
    expect(rowHeightsOf(tableOf(half, 0))).toEqual([60, 100, 140]);
    expect(gbox((gridOf(tableOf(half, 0))[1][0] as ICanvasCell).children[0]).h).toBe(100);
    // 正路：两笔一起写 ⇒ 图铺满这一格（100 → 150），而**其余各行一格不动**
    const after = one(hPre[1], 'fill');
    const afterT = tableOf(after, 0);
    expect(gbox((gridOf(afterT)[1][0] as ICanvasCell).children[0]).h).toBe(150);
    expect(rowHeightsOf(afterT)).toEqual(hPre); // **逐位相同**
    // 🔴 **再排一遍还是这一份**（定点：撑满那行的 `base` 已经是 150 ⇒ 下一趟量到同一个数）
    expect(JSON.stringify(reflow(after, { hug: true }).elements[0])).toBe(JSON.stringify(afterT));
  });

  it('🔴 跨行的格子（`rs > 1`）：撑满撑的是**所跨那几行之和**（与 `cellNeedH` 同一个口径）', () => {
    const m = reflow(
      fixedPage(
        addEl(blankModel(), {
          ...(newElement('table', 0, 100, 400, { w: 400, h: 300 } as never) as ICanvasTableEl),
          cols: 1,
          pad: 0,
          grid: [[{ children: [img(0, 100, { autoH: 'fill' })], pad: 0, rs: 2 } as ICanvasCell], [null]],
        }),
      ),
      { hug: true },
    );
    const t = tableOf(m, 0);
    expect(rsOf(cellOf(t, 0, 0))).toBe(2);
    expect(rowHeightsOf(t)).toEqual([150, 150]);
    expect(gbox(kidsOf(m)[0]).h).toBe(300); // 两行之和 —— 那一格的高本来就是它们加起来的
  });

  it('🔴 格里的**文字**件撑满：装得下 ⇒ 铺满剩余；装不下 ⇒ **地板是字自己的高**（不裁字）', () => {
    // `.blk` 是 `overflow:hidden`：把字撑满到一个比字还矮的高上就是**当场裁字**。
    // 所以地板取**字自己要的高**（`hugHeightOf`），与 `reflow` 尾趟 `max(内容高, 剩余)` 是同一条——
    // 代价是这一件会**压住**下边那件（下一格那一行），两害相权，不裁字。
    const long = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥'.repeat(3);
    /** 24 高的一格（`TABLE_MIN_ROW_H`）里放一件撑满的字 —— 宽就是格宽 400（排版器把文字件拉满）。 */
    const one = (text: string) => {
      const el = kid(0, 8, { autoH: 'fill', text });
      const m = reflow(fixedPage(boxAt(blankModel(), 400, 24, [el], { gap: 0 })), { hug: true });
      return { h: kidsOf(m)[0].h, hug: Math.max(1, Math.round(hugHeightOf(el, 400) ?? 0)) };
    };
    const tall = one(long);
    expect(tall.hug).toBeGreaterThan(24); // 先证明这件字**要**得比这一格还高（不然下面全是空过）
    expect(tall.h).toBe(tall.hug); // 地板赢：长到字自己的高，**不许**被按到 24（那是裁字）
    const short = one('甲乙');
    expect(short.hug).toBeLessThanOrEqual(24); // 阴性对照：这一件装得下
    expect(short.h).toBe(24); // ⇒ 撑满就是铺满这一格剩下的那点（24），地板不参与
  });
});

describe('格子：均分成几列', () => {
  it('🔴 三列**等宽**，且 `N×colW + (N-1)×栏间距 === 内宽`（一分不差）', () => {
    const m = reflow(
      fixedPage(tableAt(blankModel(), 400, [kid(0, 40), kid(300, 40), kid(600, 40)], { cols: 3, colGap: 8 })),
    );
    const ks = kidsOf(m);
    expect(ks.map((k) => k.w)).toEqual([128, 128, 128]); // floor((400 - 2×8) / 3)
    expect(3 * 128 + 2 * 8).toBe(400);
  });

  it('🔴 六件落成 3 列、**每列两件**（均衡，不是全堆在第 1 栏）；表高 = 最高的那一栏', () => {
    const kids = [0, 100, 200, 300, 400, 500].map((y) => kid(y, 40));
    const m = reflow(fixedPage(tableAt(blankModel(), 400, kids, { cols: 3, colGap: 8 })));
    const ks = kidsOf(m);
    // 总高 6×40 + 5×8 = 280 ⇒ 均衡后每栏装到 ~94
    expect(ks.map((k) => k.x)).toEqual([0, 0, 136, 136, 272, 272]);
    expect(ks.map((k) => k.y)).toEqual([0, 48, 0, 48, 0, 48]);
    expect(tableOf(m).h).toBe(88); // 不是三栏相加
  });

  it('🔴 次序不乱：第 2 趟读到的仍是第 1 趟那个次序（`flowSequence` 拿到了格子自己那份 `cols`）', () => {
    // 少了那一份 `cols`，两栏的件会按 `y` **交错**（0,0,48,48 → 0,48,0,48），第二趟就散架。
    const kids = [0, 100, 200, 300].map((y) => kid(y, 40));
    const once = reflow(fixedPage(tableAt(blankModel(), 400, kids, { cols: 2, colGap: 8 })));
    const twice = reflow(once);
    expect(gboxes(kidsOf(twice))).toEqual(gboxes(kidsOf(once)));
    // 第 1 栏的件都在第 2 栏之前：`x` 是 [0,0,204,204] 那种「成块」的，不是交错的
    expect(kidsOf(once).map((k) => k.x)).toEqual([0, 0, 204, 204]);
  });

  it('🔴 **横排**（`layout: \'row\'`）：一件一格、一行 N 格、放满换行', () => {
    const kids = [0, 100, 200, 300, 400, 500].map((y) => kid(y, 40));
    const m = reflow(fixedPage(tableAt(blankModel(), 400, kids, { layout: 'row', cols: 3, colGap: 8 })));
    expect(gboxes(kidsOf(m))).toEqual([
      { x: 0, y: 0, w: 128, h: 40 },
      { x: 136, y: 0, w: 128, h: 40 },
      { x: 272, y: 0, w: 128, h: 40 },
      { x: 0, y: 48, w: 128, h: 40 },
      { x: 136, y: 48, w: 128, h: 40 },
      { x: 272, y: 48, w: 128, h: 40 },
    ]);
    expect(tableOf(m).h).toBe(88);
  });

  it('🔴 横排**一件一格**（并排的两件不并成一行 —— 网格不跟 `sameRow` 较劲）', () => {
    // 这两件在纵排里是「一行」（并排豁免），在横排里必须**占两格**。
    const kids = [kid(0, 24, { x: 0, w: 48 }), kid(0, 24, { x: 60, w: 68 })];
    const m = reflow(fixedPage(tableAt(blankModel(), 400, kids, { layout: 'row', cols: 2, colGap: 8 })));
    const [a, b] = kidsOf(m);
    expect(a.x).toBe(0);
    expect(b.x).toBe(204); // floor((400-8)/2)=196 再加一道栏间距 —— 第 2 格，不是「同一行里的 60」
  });

  it('🔴 分栏后连跑两趟**逐位相同**', () => {
    const kids = [0, 100, 200, 300, 400].map((y) => kid(y, 40));
    const once = reflow(fixedPage(tableAt(blankModel(), 400, kids, { cols: 3, colGap: 8 })));
    expect(gboxes(kidsOf(reflow(once)))).toEqual(gboxes(kidsOf(once)));
  });

  it('🔴 **横排**里 `autoW` 的件同样不参与均分（阳性 / 阴性一对）', () => {
    // 走的是 `packGrid` 那条路（与纵排那条不是同一段代码）—— 只钉住纵排那一处会漏掉这里
    const auto = kidsOf(
      reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 120, text: '甲乙', autoW: 'content' })], { layout: 'row' })), { hug: true }),
    )[0];
    expect(gbox(auto).w).toBe(30);
    // 阴性对照：没开 `autoW` ⇒ 被拉满整格（400 = 内宽，一格一行）
    const plain = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 120, text: '甲乙' })], { layout: 'row' })), { hug: true }))[0];
    expect(gbox(plain).w).toBe(400);
  });

  it('🔴 **列数不限**：`N = 12` 时列宽**小于 40**、逐件不伸出格子右缘', () => {
    const kids = Array.from({ length: 12 }, (_, i) => kid(i * 50, 40));
    const m = reflow(fixedPage(tableAt(blankModel(), 400, kids, { cols: 12, colGap: 8 })));
    const ks = kidsOf(m);
    const colW = ks[0].w;
    expect(colW).toBe(26); // floor((400 - 11×8) / 12)
    // 🔴 地板是 **1**，不是页面级那个 `max(40, …)`
    expect(colW).toBeLessThan(40);
    expect(ks.every((k) => k.x + k.w <= 400)).toBe(true); // 一件都没出界
    expect(12 * colW + 11 * 8).toBeLessThanOrEqual(400);
    // **阳性对照**：真按页面那个 40 的地板来，同一组数会溢出格子右缘（这一条就是来证明那地板会咬人的）
    expect(12 * 40 + 11 * 8).toBeGreaterThan(400);
  });

  it('🔴 `N = 60` 也不报错、不出界（列很窄，字自己折行）', () => {
    const kids = Array.from({ length: 60 }, (_, i) => kid(i * 50, 40));
    const m = reflow(fixedPage(tableAt(blankModel(), 400, kids, { cols: 60, colGap: 0 })));
    const ks = kidsOf(m);
    expect(ks.every((k) => k.x + k.w <= 400)).toBe(true);
    expect(ks.every((k) => k.w >= 1)).toBe(true);
  });

  it('🔴 段间距 / 栏间距是**两颗旋钮**（两个入口没接反）', () => {
    const kids = () => [0, 100, 200, 300].map((y) => kid(y, 40));
    const run = (seed: Record<string, unknown>) =>
      kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, kids(), { cols: 2, gap: 8, colGap: 8, ...seed }))));
    const base = run({});
    // 只改**栏间距** ⇒ 列与列的横向间隙变、件与件的纵向距离**一格不动**
    const wideCol = run({ colGap: 40 });
    expect(wideCol.map((k) => k.y)).toEqual(base.map((k) => k.y));
    expect(wideCol.map((k) => k.x)).not.toEqual(base.map((k) => k.x));
    // 只改**段间距** ⇒ 反过来
    const wideGap = run({ gap: 40 });
    expect(wideGap.map((k) => k.x)).toEqual(base.map((k) => k.x));
    expect(wideGap.map((k) => k.y)).not.toEqual(base.map((k) => k.y));
  });

  it('🔴 栏间距不填 ⇒ 吃段间距（只设了段间距的人得到一张方正的网格）', () => {
    const kids = () => [kid(0, 40), kid(300, 40)];
    const inherited = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, kids(), { cols: 2, gap: 12 }))));
    const explicit = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, kids(), { cols: 2, gap: 12, colGap: 12 }))));
    expect(gboxes(inherited)).toEqual(gboxes(explicit));
    expect(inherited[1].x).toBe(206); // floor((400-12)/2)=194 再加一道栏间距
  });

  it('🔴 **表有几列 ≠ 一格里的件排几栏**：2 列的表里，一格的件照样堆成**一栏**', () => {
    // 🔴 那两个 `cols` **撞了名**：`ICanvasTableEl.cols` 是这张表的**列数**，
    //    `ICanvasBoxLayout.cols` 是「里头的件均分成几栏」。`boxEnvOf` 从前把表格那一份
    //    当「缺省栏数」读 ⇒ 一张 2 列的表里**每一格**都把自己那几件再均分成 2 栏 ——
    //    而右栏「栏数」那一格还**空着**（= 1）：界面上说一栏、屏幕上排两栏，
    //    用户看到的是一句「往格里加了两件字，第二件自己跑到右半边去了」。
    // 阴性对照：把 `layoutCell` 里那句 `{ ...table, cols: undefined }` 去掉 ⇒ 本用例当场红
    //（`x` 变成 [0, 104, 104]：第 2、3 件被均分到第 2 栏去）。
    const t0 = newElement('table', 0, 100, 400, { w: 400, h: 0 } as never) as ICanvasTableEl;
    const m = reflow(
      fixedPage(
        addEl(blankModel(), {
          ...t0,
          cols: 2, // 表是**两列**的
          grid: [
            [
              { children: [kid(0), kid(50), kid(100)], pad: 0 } as ICanvasCell,
              { children: [], pad: 0 } as ICanvasCell,
            ],
          ],
        }),
      ),
    );
    const ks = cellOf(tableOf(m), 0, 0).children;
    expect(ks.map((k) => k.x)).toEqual([0, 0, 0]); // 一栏：三件同一条左缘
    expect(ks.map((k) => k.y)).toEqual([0, 48, 96]); // 只是往下排
  });
});

/** **横排和竖排要排得不一样**（用户口径 2026-10-10「横排和竖排要改变布局」）。
 *
 *  🔴 从前「栏数」是两种排布**共用**的一颗旋钮、缺省 1 ⇒ **横排（一行 N 件，N = 栏数）
 *  与竖排（一件一行、不分栏）算出来逐位相同** —— 用户切排布，屏幕上一个像素都不动，
 *  而界面上一句话都不说（2026-10-10 真机实测：2 个子件的格子连切四次，落点一模一样）。
 *  现在横排那一档按「栏数**填过没有**」分两层：**没填 ⇒ 一行排开全部子件**、
 *  填了 ⇒ 每行就那么多件（下面第一支的阴性对照钉的正是头一层）。 */
describe('格子：横排一行排开（栏数不填那一档）', () => {
  it('🔴 横排 + 栏数**不填** ⇒ 两件**并排**；同样两件竖排是**一件一行** —— 两种排布当场分得开', () => {
    const kids = () => [kid(0, 40), kid(60, 40)];
    const row = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, kids(), { layout: 'row' }))));
    const col = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, kids(), { layout: 'column' }))));
    // 横排：撑满档 ⇒ 各占半格宽 `floor((400 - 1×8) / 2) = 196`，同一条顶边
    expect(gboxes(row)).toEqual([
      { x: 0, y: 0, w: 196, h: 40 },
      { x: 204, y: 0, w: 196, h: 40 },
    ]);
    // 竖排：一件一行、每件撑满整宽（栏数缺省 = 1 栏）
    expect(gboxes(col)).toEqual([
      { x: 0, y: 0, w: 400, h: 40 },
      { x: 0, y: 48, w: 400, h: 40 },
    ]);
    // 🔴 **阴性对照**：把 `layoutBox` 里那句 `layout === 'row' && env.countAuto ? … : env.count`
    //    退回 `env.count`（缺省 1）⇒ 上面这两份读数**逐位相同**、这一行当场红 ——
    //    那正是用户截图的那一幕（「切排布看不出区别」）。
    expect(gboxes(row)).not.toEqual(gboxes(col));
  });

  it('🔴 横排 + 栏数不填：**真的按件数走**（三件 ⇒ 三格一行），不是把缺省的 1 当成「一行一件」', () => {
    const three = () => [0, 100, 200].map((y) => kid(y, 40));
    const auto = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, three(), { layout: 'row', colGap: 8 }))));
    const two = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, three(), { layout: 'row', cols: 2, colGap: 8 }))));
    expect(auto.map((k) => k.w)).toEqual([128, 128, 128]); // floor((400 - 2×8) / 3)
    expect(auto.map((k) => k.y)).toEqual([0, 0, 0]); // 一条行带
    // 填了 2 就按 2 来：第 3 件换行（这正是「没填」那一档要不出来的东西）
    expect(two.map((k) => k.w)).toEqual([196, 196, 196]);
    expect(two.map((k) => k.y)).toEqual([0, 0, 48]);
  });

  it('🔴 栏数**填了**就按填的来：横排 `cols: 3` + 六件 ⇒ **两行三格**（不是一行六件的长龙）', () => {
    const kids = [0, 100, 200, 300, 400, 500].map((y) => kid(y, 40));
    const ks = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, kids, { layout: 'row', cols: 3, colGap: 8 }))));
    expect(ks.map((k) => k.x)).toEqual([0, 136, 272, 0, 136, 272]);
    expect(ks.map((k) => k.y)).toEqual([0, 0, 0, 48, 48, 48]);
  });

  it('🔴 横排 + 栏数不填 + **只有一件** ⇒ 那一件撑满整格（空格子/一件都不炸，`Math.max(1, …)` 钉在这）', () => {
    const ks = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40)], { layout: 'row' }))));
    expect(gboxes(ks)).toEqual([{ x: 0, y: 0, w: 400, h: 40 }]);
  });

  it('🔴 一行排开也**连跑两趟逐位相同**（件数每趟都重数，数出来是同一个）', () => {
    const once = reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40), kid(60, 40), kid(120, 40)], { layout: 'row' })));
    expect(gboxes(kidsOf(reflow(once)))).toEqual(gboxes(kidsOf(once)));
    expect(tableOf(reflow(once)).h).toBe(tableOf(once).h);
  });
});

describe('格子：高度自适应内容', () => {
  it('🔴 表高**先撑高**到装得下，且**只增不减**（用户手动拉高过就尊重它）', () => {
    const m = reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40), kid(200, 40)])));
    expect(tableOf(m).h).toBe(40 + DEFAULT_FLOW_GAP + 40);
    const tall: ICanvasDocModel = { ...m, elements: [{ ...tableOf(m), h: 300 } as never] };
    expect(tableOf(reflow(tall)).h).toBe(300);
  });

  it('🔴 分栏时表高 = **最高的那一栏**（不是各栏相加）', () => {
    const kids = [0, 100, 200, 300, 400, 500, 600].map((y) => kid(y, 40));
    const m = reflow(fixedPage(tableAt(blankModel(), 400, kids, { cols: 2, colGap: 8 })));
    // 7×40 + 6×8 = 328 ⇒ 均衡到 ~164 ⇒ 每栏 4 件 / 3 件，高的一栏 = 4×40 + 3×8 = 184
    expect(tableOf(m).h).toBe(184);
  });

  it('🔴 一格不填 `pad` ⇒ 排版按 `TABLE_DEFAULT_PAD` 让开（与算行高的那一份同源）', () => {
    // 夹具缺省给的是 `pad: 0`；这里要的正是「没填」那一档 ⇒ 显式传 `undefined` 把它盖掉。
    const m = reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 40, { w: 100 })], { pad: undefined })));
    const [c] = kidsOf(m);
    expect(c.x).toBe(TABLE_DEFAULT_PAD);
    expect(c.w).toBe(400 - TABLE_DEFAULT_PAD * 2);
    // 高 = 上留白 + 内容 + 下留白（`cellNeedH` 量的是「件下缘 + 下留白」，上留白已经算在件的 `y` 里）
    expect(tableOf(m).h).toBe(40 + TABLE_DEFAULT_PAD * 2);
  });
});

/** **两根轴各认各的字段**（用户口径 2026-10-10「单元格要支持独立编辑水平和垂直对齐方式，
 *  合并后扣单元格也同理」）：
 *
 *  · `align` = **水平**：件在自己那一栏的槽里靠哪边（⚠️ **文字件恒铺满** —— 见下面那条）；
 *  · `valign` = **垂直**：横排时同一行带里高矮不一的件各自靠顶/中/底。
 *
 *  🔴 分家之前是 `align` 一个人管两根轴（横排的「交叉轴」正是纵向），所以**横排**那一档的
 *  纵向落位从前读的是 `align` —— 下面那条阴性对照就是钉这件事的：
 *  把 `packGrid` 里 `dy` 那句的 `o.valign` 改回 `o.align`，`b.y` 当场从 0 变成 20 ⇒ 红。 */
describe('格子：两根轴各认各的对齐（水平 `align` / 垂直 `valign`）', () => {
  /** 一行两格：第 1 件高 60、第 2 件高 20 ⇒ **行带高 60**，第 2 件有 40 的纵向富余。 */
  const twoOf = () => [kid(0, 60, { w: 100 }), kid(0, 20, { w: 100 })];

  it('🔴 横排 + `align: \'center\'`：件**照旧铺满自己那一栏**，纵向一格不动（归 `valign` 的活）', () => {
    // 🔴 2026-10-11：「件在自己槽里靠哪边」这件事对**文字件**没有了 —— 它恒铺满
    //   （{@link PackFrame.fillAlways}），「中」现在只说**槽里的字**居中（渲染期 `text-align`）。
    //   这一条钉的就是它：模型里 `x` 与缺省那档逐位相同、`w` 是整槽宽。
    const m = reflow(fixedPage(tableAt(blankModel(), 400, twoOf(), { layout: 'row', cols: 2, align: 'center' })));
    const [a, b] = kidsOf(m);
    expect(gboxes([a, b])).toEqual([
      { x: 0, y: 0, w: 196, h: 60 }, // 第 1 槽
      { x: 204, y: 0, w: 196, h: 20 }, // 第 2 槽从 204 起（槽宽 196 + 栏间距 8）
    ]);
    const plain = kidsOf(reflow(fixedPage(tableAt(blankModel(), 400, twoOf(), { layout: 'row', cols: 2 }))));
    expect(gboxes(plain)).toEqual(gboxes([a, b])); // 与缺省那档逐位相同
    expect([a.y, b.y]).toEqual([0, 0]); // ← 阴性对照那一行：从前读 `align` 时它是 [0, 20]
  });

  it('🔴 横排 + `valign: \'center\'`：每件在**自己那一行带**里居中（高矮不一才看得出来）', () => {
    const m = reflow(fixedPage(tableAt(blankModel(), 400, twoOf(), { layout: 'row', cols: 2, valign: 'center' })));
    const [a, b] = kidsOf(m);
    expect([a.y, b.y]).toEqual([0, 20]); // (60-60)/2 / (60-20)/2
    expect([a.x, b.x]).toEqual([0, 204]); // 横向是缺省（撑满 → min(自己 100, 槽宽 196) 靠左）
  });

  it('🔴 横排 + `valign: \'end\'`：贴**行带**的底（不是贴格子/页面的底）', () => {
    // 两行带：第 1 带高 60（60+8 = 68 起第 2 带）、第 2 带高 40 ⇒ 第 4 件贴**自己那一带**的底
    // （68 + 40 - 20 = 88，它的下缘 88+20 正好是第 2 带的底）—— 不是整块底、也不是页面底。
    const kids = [kid(0, 60, { w: 100 }), kid(0, 20, { w: 100 }), kid(0, 40, { w: 100 }), kid(0, 20, { w: 100 })];
    const m = reflow(fixedPage(tableAt(blankModel(), 400, kids, { layout: 'row', cols: 2, valign: 'end' })));
    const ks = kidsOf(m);
    expect(ks.map((k) => k.y)).toEqual([0, 40, 68, 88]);
  });

  it('🔴 `valign` **一个字节都不写进子件坐标**：三档排出来的模型**逐位相同**（只差渲染那点偏移）', () => {
    const run = (v: string) =>
      reflow(fixedPage(tableAt(blankModel(), 400, [kid(0, 20), kid(300, 20)], { valign: v })));
    const top = run('start');
    for (const v of ['center', 'end', 'stretch']) {
      expect(gboxes(kidsOf(run(v)))).toEqual(gboxes(kidsOf(top)));
      expect(tableOf(run(v)).h).toBe(tableOf(top).h);
    }
    // 幂等也一起钉：`valign: 'end'` 的模型连跑两趟，坐标与表高**一格不动**
    const end = run('end');
    expect(gboxes(kidsOf(reflow(end)))).toEqual(gboxes(kidsOf(end)));
  });
});

/** **画不出东西的件不占版面**（用户口径 2026-10-10「合并单元格的垂直对齐不正确」）。
 *
 *  渲染那一侧早就不画它（`elementHtml` 那三个空串出口），排版那一侧从前却照样给它让位：
 *  合并格里一个**看不见的空文字框**把可见的字顶到中线以下，而且屏幕上什么都看不出来
 *  （用户那张表的实况：格 131 高，空框 h=40 排在上面，可见的「555」被压到中线以下 23px）。
 *  判据现在只有一份（`drawsNothing`），渲染 / 纵排 / 行高几何三处同源。 */
describe('格子：画不出东西的子件**不占版面**', () => {
  /** 一张 200 高的表（一格）：`extra` 排在前面，可见的那一件（h=30）排在它后面，垂直=中。
   *  返回的 `center` = **可见那件画在屏幕上的中线**（表原点的 y + 渲染期偏移 + 件自己的 y）。
   *  ⚠️ 可见件给 h=30（不是 21）：`cellNeedH` 有个 `TABLE_MIN_ROW_H = 24` 的地板，
   *  矮过它的件量出来的「内容高」是 24 —— 那 3px 差会摊进富余里，中线就不整了
   *  （不是错，是那一档本来就这么算）。用 30 让下面几条断言是**精确**等式。 */
  const built = (extra: ICanvasEl[]) => {
    const t = {
      ...(newElement('table', 0, 100, 56, { w: 400, h: 200 } as never) as ICanvasTableEl),
      cols: 1,
      grid: [[{ children: [...extra, kid(0, 30)], pad: 0, valign: 'center' } as ICanvasCell]],
    };
    const m = reflow(fixedPage(addEl(blankModel(), t)));
    const tt = tableOf(m);
    const box = tableBoxes(tt)[0][0];
    const off = cellContentOffset(tt, box);
    const seen = kidsOf(m)[extra.length]; // `extra` 之后那一件 = 看得见的那件
    return { box, off, seen, center: box.y + off.y + seen.y + seen.h / 2 };
  };
  /** 一个空文字框（画不出东西）—— 用户那张表里那个 h=40 的 */
  const blank = () => newElement('text', 0, 0, 0, { w: 164, h: 40 } as never);

  it('🔴 空文字件**一丝地方都不占**：可见那件落在格中线上（用户报的那一幕）', () => {
    const a = built([blank()]);
    expect(a.seen.y).toBe(0); // 格内纵排也不认它 ⇒ 可见那件仍在格顶（内边距 0）
    // 富余 = 整格高 - 内容高（= 可见件那一件）⇒ 一半就是正中间
    expect(a.off.y).toBe(Math.floor((a.box.h - a.seen.h) / 2));
    expect(a.center).toBe(a.box.y + a.box.h / 2);
  });

  it('阴性对照：**画得出东西**的兄弟（同样 h=40）就占地方 —— 可见那件被压到中线以下', () => {
    const empty = built([blank()]);
    const real = built([kid(0, 40, { text: '占位' })]);
    expect(real.seen.y).toBe(40 + DEFAULT_FLOW_GAP); // 换成真兄弟 ⇒ 它被挤到下一行
    // 差 24 =（40 + 段间距 8）/ 2：那截富余从「全给可见件」变成「两个一起分」
    expect(real.center - empty.center).toBe(24);
    expect(real.center).toBeGreaterThan(real.box.y + real.box.h / 2);
  });
});

/** **整张表自己的「宽＝适应内容」**（用户口径 2026-10-11：「宽度的适应内容要开放，
 *  其实是适应表格的宽度」）。
 *
 *  从前这一档对表格**灰着**（`autoSizeAxesOf` 给 `w: false`）—— 表没有「内容所需多宽」
 *  这一说，只有列宽占比。这一轮把它开放：按下去的算式是 `fitTableWidthOf`（住在 `layoutTable`，
 *  只有那里才有排好的格子）：**逐列量出「最宽那一格的内容 + 那一格的内边距」，加起来就是表宽**，
 *  同时把 `colW` 占比**一起写出来** —— 不写占比的话表框宽了、列还是原来那几格，等于白量。
 *
 *  ⚠️ 与「撑满」那一路的分界：这一档量的是**内容**（可以变窄），撑满量的是**容器**（只会变宽）。 */
describe('🔴 表格元件的「宽＝适应内容」（整张表那一档）', () => {
  /** 一格（`pad: 0` ⇒ 量出来的宽就是件自己那个宽，不必在断言里带着内边距解释） */
  const cell = (...kids: ICanvasEl[]) => ({ children: kids, pad: 0 } as ICanvasCell);
  const txt = (s: string) => newElement('text', 0, 0, 0, { w: 300, h: 24, text: s } as never) as ICanvasTextEl;
  /** 一行两列的表（`w` 写 400 —— 比内容宽得多，收窄才看得出来） */
  const wide = (a: string, b: string, seed: Record<string, unknown> = {}) => ({
    ...(newElement('table', 0, 100, 0, { w: 400, h: 0 } as never) as ICanvasTableEl),
    cols: 2,
    grid: [[cell(txt(a)), cell(txt(b))]],
    ...seed,
  });
  /** 「刚好装下内容」两列各要多少（与 `cellFitWidthOf` 同一把尺子：件的内容宽，地板一行最小高） */
  const need = (s: string) => Math.max(TABLE_MIN_ROW_H, Math.round(autoWidthOf(txt(s), 300) ?? 0));

  it('🔴 按下去：`w` 收成**两列内容宽之和**，`colW` 占比一起写出来', () => {
    const out = tableOf(reflow(fixedPage(addEl(blankModel(), wide('一二三', '四五六七八', { autoW: 'content' })))));
    const w = need('一二三') + need('四五六七八');
    expect(w).toBeLessThan(400); // 阳性：真的比原来窄（不然下面几条断言都是空气）
    expect(out.w).toBe(w);
    // 🔴 占比也一起写了 —— 不写的话表框宽了、列还是原来那几格（里面那些字照旧按旧宽折行）
    expect(out.colW).toEqual([Math.max(1, Math.round((need('一二三') / w) * 100)), Math.max(1, Math.round((need('四五六七八') / w) * 100))]);
    expect(colsOf(out)).toBe(2);
  });

  it('🔴 阴性对照：没开这一档 ⇒ `w` 一个像素不动、`colW` 一个字节不写', () => {
    const out = tableOf(reflow(fixedPage(addEl(blankModel(), wide('一二三', '四五六七八')))));
    expect(out.w).toBe(400);
    expect(out.colW).toBeUndefined();
  });

  it('🔴 全空的表**量不出宽**：`w` 不动（收成 0 宽没有意义，与空文字件同一条）', () => {
    const empty = { ...(newElement('table', 0, 100, 0, { w: 400, h: 0 } as never) as ICanvasTableEl), cols: 2, grid: [[cell(), cell()]], autoW: 'content' as const };
    const out = tableOf(reflow(fixedPage(addEl(blankModel(), empty))));
    expect(out.w).toBe(400);
  });

  it('🔴 连跑两趟**一格不动**（幂等：第二趟量出来的宽与 `colW` 与第一趟逐位相同）', () => {
    const once = reflow(fixedPage(addEl(blankModel(), wide('一二三', '四五六七八', { autoW: 'content' }))));
    const twice = reflow(once);
    expect(gboxes([tableOf(twice)])).toEqual(gboxes([tableOf(once)]));
    expect(tableOf(twice).colW).toEqual(tableOf(once).colW);
  });

  it('🔴 关着「自动纵排」的页面上也点得动（`autoSizeOutsideFlow` 里补的那一趟）', () => {
    // ⚠️ 从前这一支整个不碰表格 ⇒ 新开放的这一档在一张没开自动纵排的页面上会**亮着点不动**，
    //    正是这一轮要治的那种毛病。面板那颗钮走的就是 `hug: true`（提交那一刻）。
    const noFlow = setSetup(addEl(blankModel(), wide('一二三', '四五六七八', { autoW: 'content' })), { paper: 'A4', align: 'start' });
    const out = tableOf(reflow(noFlow, { hug: true }));
    expect(out.w).toBe(need('一二三') + need('四五六七八'));
    // 阴性对照：**没走那一趟**（面板不提交时不给 `hug`）⇒ 一个像素都不动
    expect(tableOf(reflow(noFlow)).w).toBe(400);
  });
});
