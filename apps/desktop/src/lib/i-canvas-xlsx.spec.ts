/** `.xlsx` 计划那一步的钉子。
 *
 *  错了的症状是**合并被拆散**（表头横跨两列、左边竖跨三行，落到 Excel 里成了错位的格子）
 *  或者**画布上的东西悄悄没了**，两种都不报错 —— 所以判据分两路：
 *  「合并的算术对不对」与「**一样都不许丢**」（用户口径 2026-10-09：
 *  「单元格合并不能丢，页面上所有内容都不能丢」）。
 */

import { describe, expect, it } from 'vitest';
import { mathPlainOf, sheetNameOf, sheetsOf, textToPlain, xlsxGridOfTable, type ICanvasXlsxCell } from './i-canvas-xlsx';
import { addEl, blankModel, newElement } from './i-canvas-doc';
import { I_CANVAS_EL_KINDS, type ICanvasCell, type ICanvasDocModel, type ICanvasTableEl } from './i-canvas-model';

/** 一格：塞一件文字（空串 = **不给件**，与模板里那张得分表同一条口径）。 */
const cell = (text: string): ICanvasCell => ({
  children: text ? [newElement('text', 0, 0, 0, { text } as never)] : [],
});

/** 一张结构化表格（`grid` 已经是展开好的网格：被合并盖住的位置写 `null`）。 */
const tbl = (grid: (ICanvasCell | null)[][], cols = grid[0].length, seed: Record<string, unknown> = {}) =>
  newElement('table', 0, 0, 0, { w: 800, h: 100, cols, grid, ...seed } as never);

/** 两张表的样本（下面两组都用它） */
const withTables = (): ICanvasDocModel => {
  let m = blankModel({ paper: 'A4' });
  m = addEl(m, tbl([[cell('甲'), cell('乙')]], 2));
  m = addEl(m, tbl([[cell('丙')]], 1, { y: 200, w: 400 }));
  return m;
};

describe('xlsxGridOfTable —— 结构化格子 → Excel 网格（带合并）', () => {
  it('colspan：锚点带 cs，被盖住的那一格是 null', () => {
    const el = tbl([[cell('合计'), null, cell('34')]], 3) as ICanvasTableEl;
    el.grid[0][0] = { ...cell('合计'), cs: 2 };
    const { rows } = xlsxGridOfTable(el);
    expect(rows[0][0]).toMatchObject({ t: '合计', cs: 2 });
    expect(rows[0][1]).toBeNull();
    expect(rows[0][2]).toMatchObject({ t: '34' });
  });

  it('rowspan：下面那一行同列也是 null（Excel 那头据此跳过不写）', () => {
    const el = tbl([[cell('跳绳'), cell('12')], [null, cell('8')]], 2) as ICanvasTableEl;
    el.grid[0][0] = { ...cell('跳绳'), rs: 2 };
    const { rows } = xlsxGridOfTable(el);
    expect(rows[0][0]).toMatchObject({ t: '跳绳', rs: 2 });
    expect(rows[1][0]).toBeNull();
    expect(rows[1][1]).toMatchObject({ t: '8' });
  });

  it('🔴 每行都是满宽 —— 长短不一的行交出去，右边的合并会错位', () => {
    const el = tbl([[cell('甲'), cell('乙'), cell('丙')], [cell('1'), null, null]], 3) as ICanvasTableEl;
    const { rows, cols } = xlsxGridOfTable(el);
    expect(cols).toBe(3);
    expect(rows[1]).toHaveLength(3);
    expect(rows[1][2]).toBeNull();
  });

  it('第一行标成表头（Excel 那头加粗 + 冻结）', () => {
    const el = tbl([[cell('项目')], [cell('跳绳')]], 1) as ICanvasTableEl;
    const { rows } = xlsxGridOfTable(el);
    expect(rows[0][0]).toMatchObject({ t: '项目', head: true });
    expect(rows[1][0]?.head).toBeUndefined();
  });

  it('一格里的**好几件**按件序接成一行（每格＝一个小容器）', () => {
    const el = tbl([[{ children: [newElement('text', 0, 0, 0, { text: '甲' } as never), newElement('text', 0, 0, 20, { text: '乙' } as never)] }]], 1) as ICanvasTableEl;
    expect(xlsxGridOfTable(el).rows[0][0]?.t).toBe('甲\n乙');
  });

  it('🔴 逐格对齐：`ha`/`va` 只在**非缺省**时带（缺省 = 左 / 顶，Excel 那头见不到键就落同一套）', () => {
    // 用户口径 2026-10-10「单元格要支持独立编辑水平和垂直对齐方式」。
    // 映射与 DOCX 那条出口**同一套**：中 → center、右/底 → right/bottom、左（start）与撑满
    // 都是缺省 ⇒ 不带键。老计划（这两个键整个不存在）落到的就是那一份缺省。
    // ⚠️ `border: undefined` = **把新表那份缺省「网格」摘掉**：这条用例问的是对齐那两根轴
    // 带不带键，框线那一堆键在这儿只是噪声（框线自己那一组在下面那条 describe 里）。
    const el = tbl(
      [
        [cell('甲'), { ...cell('乙'), align: 'center' }, { ...cell('丙'), valign: 'end' }],
        [{ ...cell('丁'), align: 'end', valign: 'center' }, cell('戊'), cell('己')],
      ],
      3,
      { border: undefined },
    ) as ICanvasTableEl;
    const { rows } = xlsxGridOfTable(el);
    expect(rows[0][0]).toEqual({ t: '甲', head: true }); // 一个多余的键都没有
    expect(rows[0][1]).toMatchObject({ ha: 'center' });
    expect(rows[0][2]).toMatchObject({ va: 'bottom' });
    expect(rows[1][0]).toMatchObject({ ha: 'right', va: 'center' });
    expect(rows[0][1]?.va).toBeUndefined(); // 两根轴各写各的，不要互相带
    expect(rows[1][1]).toEqual({ t: '戊' });
  });

  it('🔴 「自由」格里**两颗都不带**（第八十二轮：与 DOCX 的 `w:jc`/`w:vAlign` 同一条口径）', () => {
    // 用户口径 2026-10-11 第八十二轮：「设置成自由后应该要禁用对齐方式，**不受对齐方式约束**」，
    // 追问定的是「置灰 ＋ **彻底不生效**」。Excel 这一侧是 `ha`/`va` 两个键 ——
    // 自由档的件按自己的坐标摆，再写一个居中/靠下就是**导出件与画布不是同一个版面**。
    // ⚠️ 阴性对照先跑：同一格、同一个 `align`/`valign`，把排布拨回竖排 ⇒ **照带**。
    const one = (cellSeed: Record<string, unknown>) =>
      xlsxGridOfTable(tbl([[{ ...cell('甲'), ...cellSeed }]], 1, { border: undefined }) as ICanvasTableEl).rows[0][0];
    expect(one({ align: 'center', valign: 'end' })).toMatchObject({ ha: 'center', va: 'bottom' });
    const free = one({ layout: 'stack', align: 'center', valign: 'end' });
    expect(free).toMatchObject({ t: '甲' }); // 字还在（不是把整格弄丢了）
    expect(free?.ha).toBeUndefined();
    expect(free?.va).toBeUndefined();
    // ⚠️ 判据只看**排布**：那两个字段照样躺在模型里（面板灰着而已），只是这一条出口不读它们。
    expect(one({ layout: 'stack', align: 'center', valign: 'end' })).toEqual(one({}));
  });

  it('🔴 合并的**算术**：锚点盖住的面积之和 = 行×列（差一格就是错位）', () => {    // 表头跨三列 + 左列竖跨两行（真卷子里最常见的那两类）
    const el = tbl(
      [
        [{ ...cell('考场安排'), cs: 3 }, null, null],
        [{ ...cell('第一考场'), rs: 2 }, cell('甲'), cell('1')],
        [null, cell('乙'), cell('2')],
        [cell('第二考场'), cell('丙'), cell('3')],
      ],
      3,
    ) as ICanvasTableEl;
    const { rows, cols } = xlsxGridOfTable(el);
    const area = rows.flat().reduce<number>((n, c) => n + (c ? (c.cs ?? 1) * (c.rs ?? 1) : 0), 0);
    expect(area).toBe(rows.length * cols);
    expect(rows.every((r) => r.length === cols)).toBe(true);
  });
});

describe('🔴 框线 / 底纹 / 斜线进 Excel —— 用户口径 2026-10-11「做到类似 word 的功能」', () => {
  /** 一张 2×2、**没有任何框线**的表（＝存量 `.ick` 那个形状：`border` 这个键整个不在）。 */
  const plain = (seed: Record<string, unknown> = {}) =>
    tbl([[cell('甲'), cell('乙')], [cell('丙'), cell('丁')]], 2, { border: undefined, ...seed }) as ICanvasTableEl;

  /** 四条边**生效的那一条**（`null` = 明说不画）—— 断言里少写三条就分不清「没这条边」与「没带」 */
  const sidesOf = (c: ICanvasXlsxCell | null) => ({
    top: c?.border?.top ?? null,
    right: c?.border?.right ?? null,
    bottom: c?.border?.bottom ?? null,
    left: c?.border?.left ?? null,
  });
  const LINE = { style: 'solid', width: 1, color: '#333333' };

  it('**阴性对照**：整张表一条线都不画 ⇒ 一个 `border` 键都不带（Excel 那头落它自己那套细灰线）', () => {
    // 这是**老计划逐字节不变**的那条闸：「表在 Excel 里没有线是看不出来的」，所以一边线都没有时
    // 我们照旧让它用 Excel 的缺省网格 —— 而这份计划必须与从前一模一样（连键都不要多）。
    const { rows } = xlsxGridOfTable(plain());
    expect(rows[0][0]).toEqual({ t: '甲', head: true });
    expect(rows[1][1]).toEqual({ t: '丁' });
  });

  it('新表（缺省「网格」）⇒ 逐格四条边**都给**，且是模型里那条线（1px 实线 #333）', () => {
    // 新插的表 `newElement` 预设「网格」⇒ 外沿走 `border.outer`、里面走 `border.inner`，
    // 这里两条缺省长得一样，所以四格四边全是同一条。
    const { rows } = xlsxGridOfTable(tbl([[cell('甲'), cell('乙')], [cell('丙'), cell('丁')]], 2) as ICanvasTableEl);
    for (const r of rows) for (const c of r) expect(sidesOf(c)).toEqual({ top: LINE, right: LINE, bottom: LINE, left: LINE });
  });

  it('🔴 逐边：一格写了「四条边一套」的 `none` ⇒ 它四条全是 `null`，**共用那条边对面也一起灭**', () => {
    // 这张表是**缺省网格**（有线），把**右边那一格**整个写成 `{style:'none'}`（四条边一套那种写法）。
    // 共用那条边（左格的 `right` 与右格的 `left`）**两边都不画** —— `edgeLineOf` 的第 ② 步是
    // 「对面那格写了也算数」，所以它俩一定同时是 `null`，不会一边画一边不画。
    const el = tbl([[cell('甲'), { ...cell('乙'), border: { style: 'none' } }]], 2) as ICanvasTableEl;
    const { rows } = xlsxGridOfTable(el);
    expect(sidesOf(rows[0][0])).toEqual({ top: LINE, right: null, bottom: LINE, left: LINE });
    expect(sidesOf(rows[0][1])).toEqual({ top: null, right: null, bottom: null, left: null });
  });

  it('🔴 逐边：**只写一条边**（逐边那种形状）⇒ 只有那一条灭，其余照旧', () => {
    // 与上一条的差别就是「四条边一套」与「逐边」两种写法（`isPerSide` 按「带没带 top/right/…」判）——
    // 这里只写 `right: none`：它自己那条右边灭（右边是外沿），别的三条照旧。
    const el = tbl(
      [[{ ...cell('甲'), border: { right: { style: 'none' } } }, cell('乙')]],
      2,
    ) as ICanvasTableEl;
    const { rows } = xlsxGridOfTable(el);
    expect(sidesOf(rows[0][0])).toEqual({ top: LINE, right: null, bottom: LINE, left: LINE });
    // 右边那格的 `left` 是那条共用边 —— 对面（左格）明说不画 ⇒ 它也不画
    expect(sidesOf(rows[0][1])).toEqual({ top: LINE, right: LINE, bottom: LINE, left: null });
  });

  it('🔴 一半有线一半没线 ⇒ 逐格逐边，没线的那条边给 `null`（不能让 Excel 自己补一条）', () => {
    // 「只留外框」：里面那条共用边两格都没线 —— 两格各自的 `right`/`left` 都得**明说 `null`**，
    // 缺了它 Excel 那边（老计划那条路）会把这格画成有框的。
    const el = tbl([[cell('甲'), cell('乙')]], 2, { border: { outer: { style: 'solid', weight: 2, color: '#ff0000' } } }) as ICanvasTableEl;
    const { rows } = xlsxGridOfTable(el);
    expect(rows[0][0]?.border?.left).toEqual({ style: 'solid', width: 2, color: '#ff0000' }); // 外沿 ⇒ outer
    expect(rows[0][0]?.border?.right).toBeNull(); // 里面那条共用边：一条线都没有
    expect(rows[0][1]?.border?.left).toBeNull();
    expect(rows[0][1]?.border?.right).toEqual({ style: 'solid', width: 2, color: '#ff0000' });
  });

  it('底纹：`fill` 只在设了的那几格（`#` 原样带走，Excel 那头转 ARGB）', () => {
    const el = tbl([[cell('甲'), { ...cell('乙'), fill: '#fef3c7' }]], 2, { border: undefined }) as ICanvasTableEl;
    const { rows } = xlsxGridOfTable(el);
    expect(rows[0][0]?.fill).toBeUndefined();
    expect(rows[0][1]?.fill).toBe('#fef3c7');
  });

  it('底纹**不算**「有线」：只设了底纹的表照样走缺省那套细灰线', () => {
    const el = tbl([[{ ...cell('甲'), fill: '#f2f2f2' }]], 1, { border: undefined }) as ICanvasTableEl;
    const { rows } = xlsxGridOfTable(el);
    expect(rows[0][0]?.fill).toBe('#f2f2f2');
    expect(rows[0][0]?.border).toBeUndefined();
  });

  it('斜线表头：`diag` + 那一笔的颜色（取这一格上边那条线，没有才轮到左边）', () => {
    const el = tbl([[{ ...cell('项目'), diag: 'tlbr' }]], 1, {
      border: { outer: { style: 'solid', weight: 1, color: '#0000ff' } },
    }) as ICanvasTableEl;
    expect(xlsxGridOfTable(el).rows[0][0]?.diag).toBe('tlbr');
    expect(xlsxGridOfTable(el).rows[0][0]?.diagColor).toBe('#0000ff');
  });

  it('斜线**不算**「有线」：没框线只有斜线的表，仍走缺省那套细灰线（斜线照旧带上）', () => {
    const el = tbl([[{ ...cell('项目'), diag: 'both' }]], 1, { border: undefined }) as ICanvasTableEl;
    const { rows } = xlsxGridOfTable(el);
    expect(rows[0][0]?.diag).toBe('both');
    expect(rows[0][0]?.border).toBeUndefined();
    expect(rows[0][0]?.diagColor).toBeUndefined(); // 一条线都没有 ⇒ 没有墨色可借，落缺省
  });

  it('合并格的框线照样按**跨距**解（锚点那一格的四条边就是合并区那一圈）', () => {
    const el = tbl([[{ ...cell('合计'), cs: 2 }, null], [cell('丙'), cell('丁')]], 2) as ICanvasTableEl;
    const { rows } = xlsxGridOfTable(el);
    expect(rows[0][0]?.cs).toBe(2);
    expect(rows[0][1]).toBeNull(); // 被盖住的那一格照旧不写
    expect(sidesOf(rows[0][0])).toEqual({ top: LINE, right: LINE, bottom: LINE, left: LINE });
  });
});

describe('sheetNameOf —— Excel 的工作表名', () => {
  it('去掉 Excel 不认的字符、截到 31 字内', () => {
    expect(sheetNameOf('a[b]:c*d?e/f\\g', 1)).toBe('abcdefg1');
    expect(sheetNameOf('很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长', 2).length).toBeLessThanOrEqual(31);
  });

  it('空名字也给得出一个', () => {
    expect(sheetNameOf('', 3)).toBe('表3');
  });
});

describe('sheetsOf —— 一张表一个工作表', () => {
  it('🔴 一页一张工作表（页内：两张表按位置铺开、内容都在第 1 页里）', () => {
    const p = sheetsOf(withTables());
    expect(p.sheets.map((s) => s.name)).toEqual(['第1页']);
    const sh = p.sheets[0];
    // 800px 宽、两列 ⇒ 每列 50 字符上下（800/2/8）
    expect(sh.widths).toEqual([50, 50]);
    // 页内顺序 = 纸面顺序：y=0 的表（甲/乙）在前，y=200 的表（丙）在后，页脚那条默认页码在最后
    const texts = sh.rows.map((r) => r.map((c) => c?.t ?? '').join('|'));
    expect(texts[0]).toContain('甲');
    expect(texts[1]).toContain('丙');
    expect(texts[texts.length - 1]).toContain('［页脚］第 1 页 / 共 1 页');
  });

  it('空画布：也是「第1页」一张，里面只有**默认那条页码**（新建的卷子纸上就印着它）', () => {
    const p = sheetsOf(blankModel({ paper: 'A4' }));
    expect(p.sheets.map((s) => s.name)).toEqual(['第1页']);
    expect(p.sheets[0].rows).toHaveLength(1); // 就那一行页码
    expect(p.sheets[0].rows[0][0]?.t).toContain('第 1 页 / 共 1 页');
  });

  it('两页 → 第1页 / 第2页，各装各的（一份工作簿装得下很多页，没有「只导当前页」这回事）', () => {
    let m = withTables();
    m = { ...m, pages: 2 };
    m = addEl(m, tbl([[cell('第二页')]], 1, { page: 1 }));
    m = addEl(m, tbl([[cell('第一页靠下')]], 1, { y: 900 }));
    const p = sheetsOf(m);
    expect(p.sheets.map((s) => s.name)).toEqual(['第1页', '第2页']);
    const textOfPage = (i: number) => p.sheets[i].rows.map((r) => r.map((c) => c?.t ?? '').join('|')).join('\n');
    expect(textOfPage(0)).toContain('甲');
    expect(textOfPage(0)).toContain('第一页靠下');
    expect(textOfPage(0)).not.toContain('第二页');
    expect(textOfPage(1)).toContain('第二页');
  });
});

/** 🔴 「页面上所有内容都不能丢」（用户口径 2026-10-09）。
 *
 *  下面这一组就是拿**每一种元素**去问一遍「你在导出件里的哪一行」——
 *  加一种新元素而忘了给它一条出路时，这里当场红（与 `i-canvas-html.spec` 那条
 *  「种类一个不丢」是同一个路数：那个守渲染，这个守导出）。 */
describe('一样都不许丢', () => {
  /** 一页里**所有格子**的文字（一页一张工作表之后，非表格内容与表格都在同一页里） */
  const pageText = (m: ICanvasDocModel, page = 0): string[] =>
    (sheetsOf(m).sheets[page]?.rows ?? []).flatMap((r) => r.map((c) => c?.t ?? '')).filter(Boolean);

  it('🔴 每一种元素都在导出件里有落脚点（表格进自己的表、其余进「其它内容」）', () => {
    let m = blankModel({ paper: 'A4' });
    // ⚠️ 只给 `text` 喂字：别的种类**故意不喂** —— 它们走的是各自的兜底摘要（［线条］［图形］…），
    //    喂了 `text` 就全变成那句话，兜底那一路反而没人测
    for (const kind of I_CANVAS_EL_KINDS) {
      // `shape` 要显式清掉默认那句「注意」，不然测不到「［图形：…］」这条兜底
      const seed = kind === 'text' ? { text: '我是一件text' } : kind === 'shape' ? { text: '' } : {};
      m = addEl(m, newElement(kind, 0, 10, 10, seed as never));
    }
    const texts = pageText(m);
    for (const kind of I_CANVAS_EL_KINDS) {
      // 表格进它自己的网格（第 1 页里），其余各占横跨整幅的一行 —— 都在「第1页」这张表里
      expect(texts.length, `${kind} 在导出件里没有着落`).toBeGreaterThan(0);
    }
    // 「不是文字」的那几种也要各自留一句摘要（看不见的丢失最难查）
    for (const marker of ['［线条］', '［图形', '［格线：', '［涂卡区：', '［装订栏］', '［水印］']) {
      expect(texts.some((t) => t.includes(marker)), `少了 ${marker}`).toBe(true);
    }
    // 页码按它所在那一页算成文字带走（模型里不存号）
    expect(texts.some((t) => /第 \d+ 页 \/ 共 \d+ 页/.test(t))).toBe(true);
  });

  it('🔴 格子里的**文字**就地进那一格的网格、**格里的表**摊到纸面上（不摊平整张表一起没）', () => {
    let m = blankModel({ paper: 'A4' });
    m = addEl(
      m,
      newElement('table', 0, 100, 200, {
        w: 400,
        h: 300,
        cols: 1,
        grid: [
          [
            {
              children: [
                newElement('text', 0, 0, 0, { text: '第 1 题 题干' } as never),
                tbl([[cell('格里的表')]], 1, { y: 60 }),
              ],
            },
          ],
        ],
      } as never),
    );
    const p = sheetsOf(m);
    expect(p.sheets.map((s) => s.name)).toEqual(['第1页']);
    const texts = pageText(m);
    expect(texts).toContain('第 1 题 题干'); // 外表的格子里
    expect(texts).toContain('格里的表'); // 里面那张表也铺出来了
    // 🔴 **一句话只占一处**：摊平时把格子里的文字也提上来的话，这句题干在表里已有，
    //    纸面上又横跨整幅来一行 —— 同一句话在工作表里印两遍。
    expect(texts.filter((t) => t === '第 1 题 题干')).toHaveLength(1);
  });

  it('🔴 表**一层层套**也要摊到底：第三层里的件不能没（只摊一层的话静默丢掉）', () => {
    // ⚠️ 判据用**只在这一层出现**的字：不然「没摊到」与「摊到了」在结果里长得一样。
    // ⚠️ 最里面那件是**表**（不是文字）：文字三层都在各自的网格里，判不出摊到第几层。
    const innermost = tbl([[cell('最里层的表')]], 1, { y: 60 });
    const mid = tbl([[{ children: [newElement('text', 0, 0, 0, { text: '中层的表' } as never), innermost] }]], 1, { y: 60 });
    let m = blankModel({ paper: 'A4' });
    m = addEl(
      m,
      newElement('table', 0, 100, 200, {
        w: 400,
        h: 300,
        cols: 1,
        grid: [
          [
            {
              children: [newElement('text', 0, 0, 0, { text: '外层的话' } as never), mid],
            },
          ],
        ],
      } as never),
    );
    const texts = pageText(m);
    expect(texts).toContain('外层的话');
    expect(texts).toContain('中层的表');
    expect(texts).toContain('最里层的表'); // 少了这一句就是「只摊了一层」
  });

  it('🔴 页眉页脚与页面底图不是元素，也必须进「其它内容」（最容易整类漏掉）', () => {
    let m = blankModel({ paper: 'A4' });
    m = {
      ...m,
      setup: {
        ...m.setup,
        background: { src: 'data:image/png;base64,AA' },
        header: { slots: [{ text: 'XX 中学 2026 学年' }] },
        footer: { slots: [{ text: '第 {page} 页 / 共 {pages} 页' }] },
      },
    };
    m = addEl(m, newElement('text', 0, 0, 0, { text: '正文' } as never));
    const texts = pageText(m);
    expect(texts.some((t) => t.startsWith('［页眉］') && t.includes('XX 中学'))).toBe(true);
    expect(texts).toContain('［页面底图］');
    // 占位符在 `hfPageBoxes` 里就替好了 —— 导出件里不该再出现 `{page}` 这种字面量
    expect(texts.some((t) => t.startsWith('［页脚］') && t.includes('第 1 页 / 共 1 页'))).toBe(true);
    expect(texts.join('')).not.toContain('{page}');
  });

  it('页内顺序：页眉 → 元素（按位置）→ 页脚；**页与页分开装**', () => {
    let m = blankModel({ paper: 'A4' });
    m = { ...m, pages: 2 };
    m = { ...m, setup: { ...m.setup, header: { slots: [{ text: '抬头' }] }, footer: { slots: [{ text: '脚注' }] } } };
    m = addEl(m, newElement('text', 1, 0, 0, { text: '第二页的字' } as never));
    m = addEl(m, newElement('text', 0, 0, 0, { text: '第一页的字' } as never));
    const p = sheetsOf(m);
    const seqOf = (i: number) => p.sheets[i].rows.map((r) => (r[0]?.t ?? '').slice(0, 4));
    expect(seqOf(0)).toEqual(['［页眉］', '第一页的', '［页脚］']);
    expect(seqOf(1)).toEqual(['［页眉］', '第二页的', '［页脚］']);
  });

  it('类型上：每一格要么是内容、要么是被合并盖住的 `null`（Excel 那头据此跳过）', () => {
    const cells: (ICanvasXlsxCell | null)[] = sheetsOf(withTables()).sheets[0].rows.flat();
    expect(cells.every((c) => c === null || typeof c.t === 'string')).toBe(true);
  });
});

/** 公式 → 纯文本：**走画布那个引擎**（temml），不自己拆 LaTeX。
 *
 *  用户口径 2026-10-09：「公式以及特殊符号，不能使用匹配来处理，而是要使用统一处理方式，
 *  有开源的库直接使用最好」。画布上 `$…$` 本来就是 temml 排的（`mathHtml`），
 *  所以这里**用同一个引擎取文字**：`temml.__renderToMathMLTree` 出 MathML 树（符号已换成真字符），
 *  再按 MathML 的标签取字。原先那张手抄的「命令 → 符号」表已经删了。 */
describe('公式 → 纯文本（一个 temml 两处取用）', () => {
  it('上下标：`10m^{2}` → `10m²`（试卷上最常见的那一种）', () => {
    expect(mathPlainOf('10m^{2}')).toBe('10m²');
    expect(mathPlainOf('x_1')).toBe('x₁');
    expect(mathPlainOf('a^{n+1}')).toBe('aⁿ⁺¹'); // 整组都能映射就用 Unicode
    expect(mathPlainOf('a^{k}')).toBe('a^(k)'); // `k` 没有上标写法 ⇒ 退回 `^(…)`，一个字不吃
  });

  it('分式 / 根式 / 括号（`\\left(…\\right)` 的定界符也是 temml 给的）', () => {
    expect(mathPlainOf('\\frac{a}{b}')).toBe('a/b');
    expect(mathPlainOf('\\sqrt{3}')).toBe('√(3)');
    expect(mathPlainOf('\\left(\\frac{a}{b}\\right)')).toBe('(a/b)');
  });

  it('🔴 符号表归 temml：**我那张手写表里没有的**符号，这里也出得来', () => {
    expect(mathPlainOf('\\times')).toBe('×');
    expect(mathPlainOf('\\geq')).toBe('≥');
    expect(mathPlainOf('\\notin')).toBe('∉');
    expect(mathPlainOf('\\varnothing')).toBe('⌀'); // temml 自己挑的字形（手写表里压根没这条）
    expect(mathPlainOf('\\angle ABC')).toBe('∠ABC');
    expect(mathPlainOf('\\triangle ABC')).toBe('△ABC');
  });

  it('🔴 识别那条链的**双花括号**（真机原文 `≥ $ 10m^{{2}} $`）—— 老的表+正则在它上面翻过车', () => {
    expect(mathPlainOf(' 10m^{{2}} ')).toBe('10m²');
    expect(textToPlain('≥ $ 10m^{{2}} $')).toBe('≥ 10m²');
    expect(mathPlainOf(' 10m^{{2}} ')).not.toContain('{');
  });

  it('整行的分片仍走 `mathSegments`（与画布、Word 出口同一处规则）', () => {
    expect(textToPlain('面积 $10m^{2}$ 以上')).toBe('面积 10m² 以上');
    expect(textToPlain('没有公式的一句话')).toBe('没有公式的一句话');
  });

  it('🔴 表格单元格里的公式也要翻（用户截图里那一格就是从这儿漏的）', () => {
    const { rows } = xlsxGridOfTable(tbl([[cell('≥ $10m^{2}$'), cell('绝缘手套')]], 2) as ICanvasTableEl);
    expect(rows[0][0]?.t).toBe('≥ 10m²');
    expect(rows[0][1]?.t).toBe('绝缘手套');
  });
});

/** 转义符（用户口径 2026-10-09：「转义符，比如 \n」）。
 *
 *  识别那条链给的正文里换行是**字面的 `\n` 两个字符**（不是真换行）—— 画布那边早认了
 *  （`tableCellText` 会换成 `<br>`），而 Excel 这条路原先直接把原文写进单元格 ⇒ 屏幕上印着 `\n`。
 *  现在两边**共用同一条切法**（`textLinesOf`），Excel 拼成真换行（openpyxl 的 `wrap_text` 靠它断行）。 */
describe('转义符：字面 `\\n` 也要断行', () => {
  const NL = String.fromCharCode(10);
  const BS_N = String.fromCharCode(92) + 'n';

  it('表格单元格里的字面 `\\n` → 真换行（不是把两个字符印出来）', () => {
    const { rows } = xlsxGridOfTable(tbl([[cell(`1. 甲${BS_N}2. 乙`)]], 1) as ICanvasTableEl);
    const t = rows[0][0]?.t ?? '';
    expect(t).toBe(`1. 甲${NL}2. 乙`);
    expect(t).not.toContain(BS_N);
  });

  it('真换行也认（两种都要，缺一种就有一半数据印成一行）', () => {
    const { rows } = xlsxGridOfTable(tbl([[cell(`1. 甲\n2. 乙`)]], 1) as ICanvasTableEl);
    expect(rows[0][0]?.t).toBe(`1. 甲${NL}2. 乙`);
  });

  it('文字块里的字面 `\\n` 同样断行（进「其它内容」那一行）', () => {
    let m = blankModel({ paper: 'A4' });
    m = addEl(m, newElement('text', 0, 0, 0, { text: `第一行${BS_N}第二行` } as never));
    const rows = sheetsOf(m).sheets[0].rows;
    const cell = rows.map((r) => r[0]?.t ?? '').find((t) => t.includes('第一行')) ?? '';
    expect(cell).toBe(`第一行${NL}第二行`);
  });
});

/** **逐列宽**（用户口径 2026-10-10「单元格宽高要支持设置占比行或列」）。
 *
 *  从前这条出口是**均分**（`el.w / cols / 8` 一个数用到底）—— 用户在画布上拖出来的列宽
 *  （或面板里填的占比）落到 Excel 里全被抹平。
 *  ⚠️ **行高在这一条出口不落地**（Excel 那头靠 `wrap_text` 自己估），所以这里只钉列宽。
 *  ⚠️ 上面那条 `[50, 50]` 是**阳性对照**：那张表没设 `colW` ⇒ 仍走均分、数一个不变 ——
 *  改这一支时那条**不该**红；会红的是下面这两条。 */
describe('🔴 逐列宽进工作表：走 colWidthsOf 而不是均分', () => {
  const one = (seed: Record<string, unknown>) => {
    let m = blankModel({ paper: 'A4' });
    m = addEl(m, tbl([[cell('甲'), cell('乙')]], 2, seed));
    return sheetsOf(m).sheets[0].widths;
  };

  it('设了 `colW` ⇒ 列宽按占比（800px 上的 30/70 ⇒ 240/560px ⇒ 30/70 字符）', () => {
    expect(one({ colW: [30, 70] })).toEqual([30, 70]);
  });

  it('没设 `colW` ⇒ 仍是均分（老表出来的数一个都没变）', () => {
    expect(one({})).toEqual([50, 50]);
  });

  it('长度对不上 ⇒ 当「没设」，回落均分（不按半截比例排）', () => {
    expect(one({ colW: [30] })).toEqual([50, 50]);
  });
});

/** **逐行的列宽摊成「并集网格」**（用户口径 2026-10-11「只改选中的那一格的边框」）。
 *
 *  工作表是**整表一套列**的网格，而逐行那个模型里，这一行与那一行的列边界**不在一个位置**。
 *  唯一的精确落法：取**所有行边界的并集**当工作表列，每一行自己的格子在那张并集里各占一段
 *  （`cs` = 那一段的长度）。并集是**构造出来的** ⇒ 一格不差。
 *  🔴 上面那一整组（规整的表）是**阴性对照**：那些数一个都不该变。 */
describe('🔴 逐行列宽 → Excel：所有行边界的并集当工作表列', () => {
  /** 400px 宽、两行两列，上下两行的分界线**错开**（100/300 对 200/200）。 */
  const uneven = () =>
    tbl([[cell('甲'), cell('乙')], [cell('丙'), cell('丁')]], 2, {
      w: 400,
      colWByRow: [
        [1, 3],
        [1, 1],
      ],
    }) as ICanvasTableEl;

  it('列数 = 并集段数（两行各一套 ⇒ 400px 上切出 0/100/200/400 三段）', () => {
    const { cols, widthsPx } = xlsxGridOfTable(uneven());
    expect(cols).toBe(3);
    expect(widthsPx).toEqual([100, 100, 200]);
  });

  it('每一行的格子各占它在并集里的那一段：`cs` 是「段长」而不是模型的 `cs`', () => {
    const { rows } = xlsxGridOfTable(uneven());
    // 上行 100/300 ⇒ 第 0 格占 1 段（不带 cs），第 1 格占 2 段（100+200）
    expect(rows[0][0]).toMatchObject({ t: '甲' });
    expect(rows[0][0]).not.toHaveProperty('cs');
    expect(rows[0][1]).toMatchObject({ t: '乙', cs: 2 });
    expect(rows[0][2]).toBeNull();
    // 下行 200/200 ⇒ 反过来：第 0 格占 2 段、第 1 格占 1 段
    expect(rows[1][0]).toMatchObject({ t: '丙', cs: 2 });
    expect(rows[1][1]).toBeNull();
    expect(rows[1][2]).toMatchObject({ t: '丁' });
    expect(rows[1][2]).not.toHaveProperty('cs');
  });

  it('一行里跨越 2 列的合并在并集里照旧合并（段长累加，不塌成 1）', () => {
    const el = uneven();
    el.grid[1][0] = { ...(el.grid[1][0] as ICanvasCell), cs: 2 };
    el.grid[1][1] = null;
    const { rows } = xlsxGridOfTable(el);
    expect(rows[1][0]).toMatchObject({ t: '丙', cs: 3 }); // 200+200 = 并集里的三段
    expect(rows[1][1]).toBeNull();
    expect(rows[1][2]).toBeNull();
  });

  it('工作表列宽也走并集那一条尺（不是拿第一行的 `colWidthsOf`）', () => {
    let m = blankModel({ paper: 'A4' });
    m = addEl(m, uneven());
    // 100/8 = 12.5 → 13；200/8 = 25
    expect(sheetsOf(m).sheets[0].widths).toEqual([13, 13, 25]);
  });

  /* ---- 阴性对照：规整的表走的还是原来那条路 ---- */

  it('阴性对照：没设 `colWByRow` ⇒ 列数、落点、宽度全与从前逐字一样', () => {
    const el = tbl([[cell('甲'), cell('乙')]], 2, { colW: [30, 70] }) as ICanvasTableEl;
    const { cols, widthsPx, rows } = xlsxGridOfTable(el);
    expect(cols).toBe(2);
    expect(widthsPx).toEqual([240, 560]);
    expect(rows[0][0]).toMatchObject({ t: '甲' });
    expect(rows[0][1]).toMatchObject({ t: '乙' });
  });

  it('阴性对照：`colWByRow` 长度对不上 ⇒ 整份当「没设」（不许上行并集、下行规整）', () => {
    const el = tbl([[cell('甲'), cell('乙')], [cell('丙'), cell('丁')]], 2, {
      colWByRow: [[1, 3]],
    }) as ICanvasTableEl;
    const { cols, widthsPx } = xlsxGridOfTable(el);
    expect(cols).toBe(2);
    expect(widthsPx).toEqual([400, 400]); // 800px 均分，与从前的缺省一致
  });
});
