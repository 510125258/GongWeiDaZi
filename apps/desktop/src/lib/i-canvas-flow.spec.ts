/** 纵向流的钉子。这一层错了的症状是**整页位置全乱**（而它一次性把几十件全挪了），
 *  所以每条都钉死：只动 y/page、不参与的原地不动、装不下怎么走、**重排幂等**。
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { DEFAULT_FLOW_GAP, appendSpotFor, autoSizeAxesOf, breakStateOf, countOutsidePaper, fitToPaper, inFlow, reflow, segmentsOf, setPageBreak } from './i-canvas-flow';
import { autoWidthOf, distributeChains, hugHeightOf, splitTextAtHeight, textHeightPx } from './i-canvas-text-flow';
import { columnsOf, pageGeometryOf } from './i-canvas-geometry';
import { linkNext } from './i-canvas-chain';
import { contentGeometryOf } from './i-canvas-hf';
import { addEl, blankModel, insertSizeFor, newElement, setPageSetup, setPages, setSetup, setupOfPage, updateEl } from './i-canvas-doc';
import { TABLE_DEFAULT_PAD, gridOf } from './i-canvas-table';
import { I_CANVAS_FONT_PX, type ICanvasDocModel, type ICanvasTableEl, type ICanvasTextEl } from './i-canvas-model';

/** 这张表**左上那一格**（多层嵌套的用例里，「往里走一层」= 取这一格的第一个子件）。 */
const cellOf = (t: ICanvasTableEl, r = 0, c = 0) => gridOf(t)[r]?.[c]!;

/** 一件带框的文字（`y` 给多少就是多少） */
const at = (m: ICanvasDocModel, y: number, h = 100, seed: Record<string, unknown> = {}) =>
  addEl(m, newElement('text', 0, 100, y, { w: 400, h, text: `${y}`, ...seed } as never));

const flowed = (m: ICanvasDocModel = blankModel()) => setSetup(m, { paper: 'A4', flow: true });

describe('开关：没开就一件都不动', () => {
  it('🔴 没开 `flow` 时**原样返回同一个对象**（一次都不碰）', () => {
    const m = at(blankModel({ paper: 'A4' }), 900);
    expect(reflow(m)).toBe(m);
  });

  it('开了之后，第一件落在**版心顶**', () => {
    const m = reflow(flowed(at(blankModel(), 400)));
    expect(m.elements[0].y).toBe(56); // A4 缺省边距
  });
});

describe('排队', () => {
  it('依次往下堆，间距用 `gap`', () => {
    let m = flowed();
    m = at(m, 400, 100);
    m = at(m, 800, 50);
    m = setSetup(m, { gap: 10 });
    const [a, b] = reflow(m).elements;
    expect(a.y).toBe(56);
    expect(b.y).toBe(56 + 100 + 10);
  });

  it('缺省间距是 `DEFAULT_FLOW_GAP`', () => {
    let m = flowed();
    m = at(m, 100, 100);
    m = at(m, 500, 100);
    const [a, b] = reflow(m).elements;
    expect(b.y - a.y).toBe(100 + DEFAULT_FLOW_GAP);
  });

  it('次序**由 y 推**：谁在上面谁在前（同高看 x）', () => {
    let m = flowed();
    m = at(m, 900, 40);
    m = at(m, 200, 40);
    const out = reflow(m);
    // 原来在 y=200 的那件排在前面（它拿到了版心顶）
    expect(out.elements.find((e) => e.h === 40 && e.y === 56)).toBeTruthy();
  });

  it('🔴 识别导入的 `order` 优先于 y/x：换纸/改栏数都按同一份顺序流', () => {
    let m = flowed();
    m = at(m, 900, 40, { text: '后', order: 2 });
    m = at(m, 200, 40, { text: '先', order: 1 });
    const out = reflow(m);
    const first = out.elements.find((e) => (e as ICanvasTextEl).text === '先')!;
    const second = out.elements.find((e) => (e as ICanvasTextEl).text === '后')!;
    // y 大的反而排在前面 —— 读的是 `order`，不是 y
    expect(first.y).toBeLessThan(second.y);
    expect(second.y).toBe(first.y + 40 + DEFAULT_FLOW_GAP);
    // 换成两栏仍然按同一份顺序
    const two = reflow(setSetup(m, { cols: 2, colGap: 24 }));
    const a2 = two.elements.find((e) => (e as ICanvasTextEl).text === '先')!;
    const b2 = two.elements.find((e) => (e as ICanvasTextEl).text === '后')!;
    expect(a2.y).toBeLessThan(b2.y);
  });

  it('🔴 有 `order` 的件**纵向压不上就不并排**（图不会被并到上一条题里）', () => {
    let m = flowed();
    m = addEl(m, newElement('text', 0, 100, 100, { w: 200, h: 40, text: '上题', order: 1 } as never));
    m = addEl(m, newElement('text', 0, 500, 300, { w: 200, h: 40, text: '下图', order: 2 } as never));
    const out = reflow(m);
    const top = out.elements.find((e) => (e as ICanvasTextEl).text === '上题')!;
    const low = out.elements.find((e) => (e as ICanvasTextEl).text === '下图')!;
    expect(low.y).toBeGreaterThan(top.y);
  });

  it('🔴 **页面恒自由**：用户画的框一个字节都不动（`x`/`w` 归用户，只有 `y` 是流算的）', () => {
    // 🔴 用户口径 2026-10-12：「分栏要和单栏一样的逻辑，当前分栏后许多地方逻辑变了，不要有
    // 特殊处理，分栏后里面的组件需要保持和单栏那样」⇒ 页面级的「排布」这一维整个退役，
    // **每一页恒自由**（见 `PackFrame.free`），「撑满」不再是缺省。
    // 从前这里是「缺省撑满」：这一件会被拉到版心宽、贴版心左缘（x 321 → 56、w 400 → 682）。
    const src = at(flowed(), 400, 120);
    src.elements[0].x = 321;
    const out = reflow(src);
    expect(out.elements[0]).toMatchObject({ x: 321, w: 400, h: 120, y: 56 }); // y 落在版心顶
    expect(reflow(out)).toBe(out); // 幂等（这一族的硬要求）：第二趟同一个对象
  });

  it('🔴 `colFit`（识别分栏）把件收进栏宽；手工分栏不收', () => {
    const wide = () => at(flowed(), 100, 21, { text: '很宽的一行字'.repeat(20), w: 600, autoH: 'content' });
    const fit = reflow(setSetup(wide(), { cols: 2, colGap: 24, colFit: true }), { hug: true });
    // A4 两栏、栏间距 24 ⇒ colW = (682-24)/2 = 329
    expect(fit.elements[0].w).toBe(329);
    expect(fit.elements[0].h).toBeGreaterThan(21); // 收窄之后多折了几行
    const plain = reflow(setSetup(wide(), { cols: 2, colGap: 24 }));
    expect(plain.elements[0].w).toBe(600); // 手工分栏保持用户画的宽
  });

  it('🔴 `colFit` 页：整行越出栏宽 ⇒ 拉回栏左缘；栏内原位置保留', () => {
    const two = (x: number) =>
      setSetup(
        addEl(flowed(), newElement('text', 0, x, 100, { w: 200, h: 21, text: '甲', order: 1 } as never)),
        { cols: 2, colGap: 24, colFit: true },
      );
    // A4 两栏：第 1 栏 56..385。x=300 的 200 宽越界 ⇒ 56
    expect(reflow(two(300)).elements[0].x).toBe(56);
    // x=60 的 200 宽在栏内 ⇒ 保留原位置
    expect(reflow(two(60)).elements[0].x).toBe(60);
  });

  it('🔴 `align` 四档**逐位相同**：页面级「对齐」已退役，写哪一档都是同一个结果', () => {
    // 用户口径 2026-10-11「排布固定成自由，对齐一起删掉」＋ 2026-10-12「分栏要和单栏一样的
    // 逻辑…不要有特殊处理」⇒ 页面这一层**一个 `align` 读者都没有**（`frameOf` 不给 `align`，
    // 见 `PackFrame.align`）。四档写哪个、写不写，落点都是**用户画的框**。
    // ⚠️ 存量文档的版面不变：`align` 当年写回来的就是那些数（见 `frameOf` 那一段）。
    const one = (align?: 'start' | 'center' | 'end' | 'stretch') => {
      const src = align ? setSetup(at(flowed(), 400, 120), { align }) : at(flowed(), 400, 120);
      src.elements[0].x = 321;
      return reflow(src).elements[0];
    };
    const box = { x: 321, w: 400, h: 120, y: 56 };
    expect(one('start')).toMatchObject(box);
    expect(one('center')).toMatchObject(box);
    expect(one('end')).toMatchObject(box);
    expect(one('stretch')).toMatchObject(box);
    expect(one()).toMatchObject(box); // 不填也一样（缺省不再是 `'stretch'`）
  });

  it('🔴 排布「自由」：`x`/`w` 一格不动，只依次往下堆（老「左」的语义搬到这儿）', () => {
    // 用户口径 2026-10-11（那一问的选项原文）：「把现有文档里选过「左」的自动落进「自由」
    // （版面一个像素不变），扫描件导入也写「自由」」—— 这条就是那一档的判据：
    // `x`/`w` 逐位保留，只有 `y` 是流算出来的。
    const src = setSetup(at(flowed(), 400, 120), { layout: 'stack' });
    src.elements[0].x = 321;
    const out = reflow(src);
    expect(out.elements[0]).toMatchObject({ x: 321, w: 400, h: 120, y: 56 });
    // 幂等：自由档同样「连跑两次结果不变」（这一族的硬要求）
    expect(reflow(out).elements[0]).toMatchObject({ x: 321, w: 400 });
  });

  it('🔴 「自由」**压过 `align`**：同一份卷子写 `center` 也是 `x` 不动（阴性对照）', () => {
    // 自由档里根本没有「格」可对齐（`PackFrame.free`）—— 不然面板上「自由 + 右」会画到版心右缘，
    // 而用户以为自己选的是「谁都不许动」。
    const src = setSetup(at(flowed(), 400, 120), { layout: 'stack', align: 'end' });
    src.elements[0].x = 321;
    expect(reflow(src).elements[0]).toMatchObject({ x: 321, w: 400 });
  });

  it('🔴 并排的两件**四档都豁免**：只把整行收进版心，行内相对位置一格不动', () => {
    // 「姓名：____」那种一行两件：拉宽/居中都会把行内相对位置弄丢，所以四档在这条路上
    // 是同一个算法（`clamp` 投影）。左/中/右 与从前逐位相同，撑满也不动它们。
    const pair = (align?: 'start' | 'center' | 'end') => {
      let m = flowed();
      m = addEl(m, newElement('text', 0, 131, 60, { w: 86, h: 21, text: '姓名' } as never));
      m = addEl(m, newElement('text', 0, 548, 56, { w: 79, h: 21, text: '学号' } as never));
      if (align) m = setSetup(m, { align });
      return reflow(m).elements.map((e) => [e.x, e.w]);
    };
    const want = [[131, 86], [548, 79]]; // 都在版心内 ⇒ 一件都不用挪
    expect(pair('start')).toEqual(want);
    expect(pair('center')).toEqual(want);
    expect(pair('end')).toEqual(want);
  });

  it('🔴 页面级 `align` 是**死值**：只差这一位的两份模型，落点**逐位相同**（阴性对照）', () => {
    // 「缺省 ＝ 撑满」那句已经作废（页面恒自由，没有可撑的格）。今天这一位**一个读者都没有**：
    // 显式写一档与不写逐位相同 —— 这就是「死值」的定义，也是迁移**只加不减**的底气
    // （老卷子里那一格原样留着，不擦、也不改行为）。
    const src = at(flowed(), 400, 120);
    src.elements[0].x = 321;
    const implicit = reflow(src);
    const explicit = reflow(setSetup(src, { align: 'stretch' }));
    const box = (e: { x: number; y: number; w: number; h: number }) => ({ x: e.x, y: e.y, w: e.w, h: e.h });
    expect(implicit.elements.map(box)).toEqual(explicit.elements.map(box));
    expect(implicit.elements[0]).toMatchObject({ x: 321, w: 400 });
  });
});

describe('装不下：进下一页、页不够自动加页', () => {
  it('🔴 版心底装不下就进下一页（并落在那一页的版心顶）', () => {
    let m = flowed();
    m = at(m, 100, 900); // 这一件吃掉大半页
    m = at(m, 200, 300); // 这一件放不下了
    const out = reflow(m);
    expect(out.elements[0]).toMatchObject({ page: 0, y: 56 });
    expect(out.elements[1]).toMatchObject({ page: 1, y: 56 });
  });

  it('🔴 页数不够**自动加页**（不是把内容丢在纸外）', () => {
    let m = flowed();
    m = setPages(m, 1);
    for (let i = 0; i < 10; i++) m = at(m, i * 400, 400);
    const out = reflow(m);
    expect(out.pages).toBeGreaterThan(1);
    const lastPage = Math.max(...out.elements.map((e) => e.page));
    expect(out.pages).toBe(lastPage + 1);
  });

  it('比整页还高的那一件独占一页，不会死循环', () => {
    let m = flowed();
    m = at(m, 0, 2000); // 比 A4 版心还高
    m = at(m, 3000, 100);
    const out = reflow(m);
    expect(out.elements[0].page).toBe(0);
    expect(out.elements[1].page).toBe(1);
  });
});

describe('不参与的件：原地不动', () => {
  it('装订栏 / 水印 / 线条 / 页码都不排队', () => {
    let m = flowed();
    m = at(m, 400, 100);
    m = addEl(m, newElement('binding', 0, 20, 900, { h: 600 } as never));
    m = addEl(m, newElement('watermark', 0, 100, 300, { text: '内部资料' } as never));
    m = addEl(m, newElement('rule', 0, 100, 700, { w: 400, h: 2 } as never));
    m = addEl(m, newElement('pagenum', 0, 300, 1000, {} as never));
    const out = reflow(m);
    for (const kind of ['binding', 'watermark', 'rule', 'pagenum'] as const) {
      const before = m.elements.find((e) => e.kind === kind)!;
      const after = out.elements.find((e) => e.kind === kind)!;
      expect(after.y, kind).toBe(before.y);
    }
  });

  it('🔴 `pinned` 是否决票：文字/表格标了它也不排队', () => {
    let m = flowed();
    m = at(m, 400, 100);
    m = at(m, 900, 100, { pinned: true });
    const out = reflow(m);
    expect(out.elements[1].y).toBe(900);
    expect(inFlow(out.elements[1])).toBe(false);
  });

  it('🔴 **画不出东西的件也算不参与**：看不见的空文字框不许把下面的件往下挤', () => {
    // 渲染那边早就不画它（`elementHtml` 返回空串），排版这边从前却照样给它让位 ——
    // 「屏幕上没有的东西占着地方」（用户口径：「合并单元格的垂直对齐不正确」，
    // 格子里那一档见 `i-canvas-cell-layout.spec.ts`）。
    let m = flowed();
    m = addEl(m, newElement('text', 0, 100, 400, { w: 400, h: 40 } as never)); // 空文字 ⇒ 画不出东西
    m = at(m, 600, 24);
    const out = reflow(m);
    expect(out.elements[0].y).toBe(400); // 空框：一格不动（不参与纵排）
    expect(out.elements[1].y).toBe(56); // 看得见那件从**版心顶**起排
    // 阴性对照：同一个空框里填上字 ⇒ 它当场参与纵排，把下面那件按自己的高 + 段间距挤下去
    let m2 = flowed();
    m2 = addEl(m2, newElement('text', 0, 100, 400, { w: 400, h: 40, text: '甲' } as never));
    m2 = at(m2, 600, 24);
    const out2 = reflow(m2);
    expect(out2.elements[0].y).toBe(56);
    expect(out2.elements[1].y).toBe(56 + 40 + DEFAULT_FLOW_GAP);
  });

  it('页数**只增不减**（用户留着的白页不会被悄悄删掉）', () => {
    let m = flowed();
    m = setPages(m, 5);
    m = at(m, 400, 100);
    expect(reflow(m).pages).toBe(5);
  });
});

describe('幂等（判据里最值钱的一条）', () => {
  it('🔴 排好的再排一次：**返回同一个对象**（位置没变 ⇒ 撤销栈/存盘/预览都不动）', () => {
    let m = flowed();
    m = at(m, 400, 120);
    m = at(m, 900, 80);
    m = at(m, 200, 60);
    const once = reflow(m);
    expect(reflow(once)).toBe(once);
  });

  it('🔴 只换文字内容、不传 `hug`（载入/迁移那些调用方）⇒ 位置一个都不动', () => {
    let m = flowed();
    m = at(m, 400, 120);
    const once = reflow(m);
    // 改文字内容（不进流的那几个字段）→ 再排一次，位置一模一样
    // ⚠️ 打字那条路走的是 `hug: true`（2026-10-10 起，见 ICanvasEditor）——撑高会改版面，
    //    是**刻意要**的「所见即所得」；这里量的是**不传 `hug`** 的那一半口径。
    const typed: ICanvasDocModel = { ...once, elements: once.elements.map((e) => ({ ...e, text: `${e.id}-改过` })) as never };
    expect(reflow(typed).elements.map((e) => e.y)).toEqual(once.elements.map((e) => e.y));
  });
});

describe('插一块在中间：下面的整体往下走（这就是这套东西的用处）', () => {
  it('🔴 新块落在两者之间，它下面那些**各自下移它那么高 + 一个间距**', () => {
    let m = flowed();
    m = at(m, 400, 100); // 甲
    m = at(m, 900, 100); // 乙
    const before = reflow(m);
    const [a, b] = before.elements;
    // 在甲乙之间插一块（y 取两者之间）
    const withNew = at(before, a.y + a.h + 4, 60);
    const after = reflow(withNew);
    const b2 = after.elements.find((e) => e.id === b.id)!;
    expect(b2.y).toBe(b.y + 60 + DEFAULT_FLOW_GAP);
  });
});
describe('同高的算一行', () => {
  it('🔴 「姓名：」与它那条填空**并排**走，不被拆成两行', () => {
    let m = flowed();
    m = addEl(m, newElement('text', 0, 100, 400, { w: 48, h: 24, text: '姓名：' } as never));
    m = addEl(m, newElement('fill', 0, 148, 400, { w: 68, h: 24, span: 60 } as never));
    const out = reflow(m);
    const [label, blank] = out.elements;
    expect(label.y).toBe(56);
    expect(blank.y).toBe(56); // 同一行：仍然并排
    expect(blank.x).toBe(148); // x 一格不动
  });

  it('同一行的两件**贴顶对齐**（2026-10-16 新口径：低的那件升上来）', () => {
    // 老口径是「各件保留自己的偏移」，按 irt 那套（用户：「只要上面的空间并且能放下就要上去」）
    // 翻面：并排的两件一律贴顶 —— 低的那件在自己的带里上面是空的，它就升上来。
    let m = flowed();
    m = addEl(m, newElement('text', 0, 100, 400, { w: 48, h: 24, text: '甲' } as never));
    m = addEl(m, newElement('text', 0, 160, 406, { w: 48, h: 24, text: '乙' } as never));
    const out = reflow(m);
    expect(out.elements[1].y - out.elements[0].y).toBe(0);
  });

  it('🔴 差**几像素**的并排件不算两行（用户 2026-10-16：「一左一右被拆成上下两行」）', () => {
    // 手摆的两件很少像素对齐：乙比甲起得晚 3px（上沿落在甲的下沿**之下 3px**）——
    // 老判据「一丝都不压就不算一行」把它拆成上下两行；容差是**段间距的一半**（缺省 4）。
    let m = flowed();
    m = addEl(m, newElement('text', 0, 100, 400, { w: 48, h: 24, text: '甲' } as never));
    m = addEl(m, newElement('text', 0, 160, 427, { w: 48, h: 24, text: '乙' } as never));
    const out = reflow(m);
    expect(out.elements[1].y - out.elements[0].y).toBe(0); // 同一行、贴顶（错位抹平）
    // 错开得更多（34px）—— 按 irt 那套**一样**是一行（横向不叠就并排，低的那件升上来）。
    // ⚠️ 老口径这里曾经靠一个 `gap/2` 的容差（差 3px 才算一行、差 10px 就拆两行）——
    //    换成「逐件往自己那条带里收」之后那个容差整个多余，已撤。
    let n = flowed();
    n = addEl(n, newElement('text', 0, 100, 400, { w: 48, h: 24, text: '甲' } as never));
    n = addEl(n, newElement('text', 0, 160, 434, { w: 48, h: 24, text: '乙' } as never));
    const out2 = reflow(n);
    expect(out2.elements[1].y - out2.elements[0].y).toBe(0);
  });
  it('上下错开的两件**不**并成一行', () => {
    let m = flowed();
    m = at(m, 400, 40);
    m = at(m, 440, 40);
    const out = reflow(m);
    expect(out.elements[1].y - out.elements[0].y).toBe(40 + DEFAULT_FLOW_GAP);
  });

  it('整行抬起来：行的位置由**行里最高的那件**决定', () => {
    let m = flowed();
    m = addEl(m, newElement('text', 0, 100, 400, { w: 48, h: 60, text: '甲' } as never));
    m = addEl(m, newElement('fill', 0, 400, 415, { w: 48, h: 24, span: 40 } as never));
    m = at(m, 900, 40);
    const out = reflow(m);
    expect(out.elements[0].y).toBe(56);
    expect(out.elements[1].y).toBe(56); // 贴顶（它原来比甲低 15 —— 新口径下升上来）
    expect(out.elements[2].y).toBe(56 + 60 + DEFAULT_FLOW_GAP);
  });
});

/* ------------------ 手摆的一排：错开多深都算一行（第七十轮） ------------------ */

/** 并排、**横向分开**的两件（`x` 各给各的 —— 不然它们横向叠着，本来就不同行）。 */
const sideBySide = (m: ICanvasDocModel, y: number, x: number, h: number, w = 200, text = `${x}@${y}`) =>
  addEl(m, newElement('text', 0, x, y, { w, h, text } as never));

describe('🔴 手摆的一排：错开多深都算一行（用户口径 2026-10-11 第七十轮）', () => {
  it('错开 **50**（旧门槛 0.6×100=60 拦得住的那个数）⇒ 仍是一行，各件保留自己的 `w` 与偏移', () => {
    // 用户口径：「不管哪种式都要支持水平摆放组合，而且可以错位布局」。
    // 这一条正是**旧行为拆散它**的那个区间：两件同高 100、错开 50 ⇒ 旧规则算出的交集 50 < 60
    // ⇒ 判成两行 ⇒ 两行各自「独占一行」被缺省那档**撑满**成 682 宽、上下堆起来。
    let m = flowed();
    m = sideBySide(m, 400, 100, 100);
    m = sideBySide(m, 450, 320, 100);
    const out = reflow(m);
    const [a, b] = out.elements;
    expect([a.w, b.w]).toEqual([200, 200]); // 没有一件被撑满（并排的一行豁免）
    expect([a.x, b.x]).toEqual([100, 320]); // 横向原位（行整体不用挪）
    // 🔴 2026-10-16 口径改了（用户：「只要上面的空间并且能放下就要上去，这个和 irt 同理」＋
    //    「按 irt，阶梯可以坍」）：同一行的件**一律贴顶** —— 低的那件上面空着就升上来，错位抹平。
    expect(b.y - a.y).toBe(0);
    expect(a.y).toBe(56);
  });

  it('🔴 **阶梯**：一路错下去（每件错 8px、共 5 件）也算**一行**（带的上下缘跟着一起长）', () => {
    let m = flowed();
    for (let i = 0; i < 5; i += 1) m = sideBySide(m, 400 + i * 8, 100 + i * 120, 40, 100);
    const out = reflow(m);
    expect(out.elements.map((e) => e.y - out.elements[0].y)).toEqual([0, 0, 0, 0, 0]); // 阶梯坍成一行
    expect(out.elements.every((e) => e.w === 100)).toBe(true); // 一件都没被撑满
    // 幂等：排完再排一遍逐位相同（行与行之间隔着 `gap` ⇒ 第二趟分组一样）
    expect(reflow(out)).toBe(out);
  });

  it('阴性对照 · **横向那半条没松**：纵向压得上但横向叠着 ⇒ 照旧两行', () => {
    // 只看纵向的话「一张大表罩住里面一段字」会被并成一行 —— 横向那半条守的就是这个。
    let m = flowed();
    m = at(m, 400, 100); // x 都是 100、w 都是 400 ⇒ 横向完全重叠
    m = at(m, 450, 100);
    const out = reflow(m);
    expect(out.elements[1].y - out.elements[0].y).toBe(100 + DEFAULT_FLOW_GAP);
    expect(out.elements[0].w).toBe(400); // 页面恒自由 ⇒ 各件保留自己的宽（不再撑满版心）
  });

  it('🔴 错到**带外**一样是一行：横向不叠就并排，低的那件贴上来（2026-10-16 新口径）', () => {
    // 老口径下这一条是**阴性对照**（「纵向一丝都不压 ⇒ 另起一行」）—— 按 irt 那套它翻面了：
    // 横向不重叠就是并排，低的那件上面空着就升上来（用户：「只要上面的空间并且能放下就要上去」）。
    let m = flowed();
    m = sideBySide(m, 400, 100, 100);
    m = sideBySide(m, 520, 320, 100);
    const out = reflow(m);
    expect(out.elements[1].y - out.elements[0].y).toBe(0);
    expect(out.elements[1].w).toBe(200); // `sideBySide` 给的 200 原样留着
  });

  it('🔴 排布「自由」也认这一排：`x`/`w` 一格不动 ＋ 偏移原样', () => {
    let m = flowed(setSetup(blankModel(), { layout: 'stack' }));
    m = sideBySide(m, 400, 100, 100);
    m = sideBySide(m, 450, 320, 100);
    const out = reflow(m);
    const [a, b] = out.elements;
    expect([a.x, b.x, a.w, b.w]).toEqual([100, 320, 200, 200]);
    expect(b.y - a.y).toBe(0); // 贴顶（同上：错位抹平）
  });

  it('🔴 横向叠着的两件**不在同一行**（各自成行、谁也不叠谁）＋「撑满剩余」铺到版心右缘', () => {
    // 「撑满剩余」那件画在版心外时会被 `Math.max(x, fr.left)` **往右推**到版心左缘 ——
    // 推过去正好落进谁怀里，要看这一行里有没有一件**横跨版心左缘**的件。
    // 不让位的话排出来横向叠着，而「横向叠着=不同行」⇒ 第二趟分组变样、`reflow` 不再幂等
    // （真机症状：画完这一下，下一次重排版面**自己跳一格**）。
    // 🔴 自由档下**两件那一版够不着这个分支**了（各件保留自己画的 `x`：甲在 0..10，
    //    乙夹到 56 落在它右边 ⇒ 守卫不响）—— 要碰它得有一件横跨版心左缘（这里就是「丙」）。
    //    留这一句是防「看到三件就以为多余」。⚠️ 分栏里同一句由「那一栏的左缘」兜着。
    let m = flowed();
    m = addEl(m, newElement('text', 0, 0, 400, { w: 10, h: 20, text: '甲' } as never));
    m = addEl(m, newElement('text', 0, 20, 410, { w: 10, h: 20, text: '乙', autoW: 'fill' } as never));
    m = addEl(m, newElement('text', 0, 20, 405, { w: 60, h: 20, text: '丙' } as never)); // 横跨 20..80
    const once = reflow(m);
    // 🔴 2026-10-16 起这里**只钉不变量**，不钉那几个数**：这一条要的是「让位到右缘、且幂等」，
    //    而 84/682 那种数是「同排的成员是谁」的副产物 —— 认行改成「跟这一行的每一件比横向」
    //    （治「有些会重叠」）之后它就变了，钉死只会让下一次口径微调又假红一次。
    const rects = once.elements.map((e) => ({ x: e.x, y: e.y, w: e.w, h: e.h }));
    expect(rects[0]).toEqual({ x: 0, y: 56, w: 10, h: 20 }); // 画在版心外 ⇒ 自由档不替它搬
    // 🔴 2026-10-16：乙(x20..30) 与 丙(x20..80) **横向叠着** ⇒ 按新口径不并进同一行
    //    （认行改成「跟这一行的每一件比横向」）⇒ 乙自己成行、落在这一行下面（56 + 20 + 8）。
    //    老口径里它被并进同一行、再靠「让位守卫」把它推到丙的右缘 —— 那条守卫还在
    //    （`fillSpanOf` 的 `fr.fixed` 那一档仍会撞上），但这一支路已经够不着它了。
    expect(rects[1].y).toBe(84);
    expect(rects[1].x + rects[1].w).toBe(56 + 682); // 铺到版心右缘（738）
    // **没有一件跟别人叠着**（这一条才是它守的东西：让位守卫就是防这个）
    for (let a = 0; a < rects.length; a += 1) {
      for (let b = a + 1; b < rects.length; b += 1) {
        const A = rects[a], B = rects[b];
        const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x);
        const oy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y);
        expect(ox > 0 && oy > 0, `${a} 与 ${b} 叠着`).toBe(false);
      }
    }
    expect(reflow(once)).toBe(once); // 🔴 幂等
  });
});
/* ------------------------------- 分栏（第 ③ 件） ------------------------------- */

/** A4 竖、缺省边距 56 ⇒ 版心 682。**两栏**：栏宽 329、栏间距 24、第 2 栏左缘 409。 */
const COL_W = 329;
const COL2_X = 409;
const coled = (m: ICanvasDocModel = blankModel(), cols = 2) => flowed(setSetup(m, { cols }));
/** 同一份内容，改成「**一行排过去再下一行**」（先横后竖） */
const across = (m: ICanvasDocModel = blankModel(), cols = 2) => flowed(setSetup(m, { cols, colFlow: 'horizontal' }));

/** 一件给定宽高的件（`at` 的 w 固定 400，分栏那一组要自己给） */
const el = (m: ICanvasDocModel, kind: 'text' | 'image', x: number, y: number, w: number, h: number, seed: Record<string, unknown> = {}) =>
  addEl(m, newElement(kind, 0, x, y, { w, h, ...seed } as never));

describe('两端撑满（高）2026-10-16：可用区那一份，两轴共用', () => {
  it('🔴 宽＝两端撑满：**独占一行、铺满版心**（不再跟别人挤在同一行里）', () => {
    // 用户口径 2026-10-16 原本是「不挪它，两头各自长」；🔴 **2026-10-17 改成独占一行**：
    // 用户要求「始终要保持流动状态，不管人工，还是一键整理」＋真机报「中间残留没有流动」——
    // 撑满件跟邻居并排时会被两头夹成 1px，`autoH:'content'` 再按 1px 量高 ⇒ 每个字一行、
    // 整栏中间一大块空白。独占一行后它拿到整条带宽，邻居顺到下一行。
    let m = flowed();
    m = addEl(m, newElement('text', 0, 100, 400, { w: 200, h: 40, text: '甲' } as never));
    m = addEl(m, newElement('text', 0, 300, 400, { w: 200, h: 40, autoW: 'span', text: '乙' } as never));
    const out = reflow(m, { hug: true });
    const [a, b] = out.elements;
    expect([a.x, a.w]).toEqual([100, 200]); // 甲一个字节不动
    expect([b.x, b.w]).toEqual([56, 682]); // 乙 ∶ 版心左缘 → 版心右缘（整条带宽）
    expect(b.y).toBe(56 + 40 + DEFAULT_FLOW_GAP); // 独占一行 ⇒ 顺到甲下面
  });
  it('🔴 没有别的件 ⇒ 上端贴版心上缘、下端贴版心下缘（撑满版心）', () => {
    // 用户口径：「尺寸中高度也添加两端撑满」＋「碰到其它元件就停止，没有元件就是撑满版心」。
    // A4 竖、边距 56 ⇒ 版心 56..1067（`flowed()` 那一份留了页脚的位置 ⇒ 高 1011）。
    let m = flowed();
    m = addEl(m, newElement('text', 0, 100, 400, { w: 200, h: 40, autoH: 'span', text: '甲' } as never));
    const a = reflow(m).elements[0];
    expect([a.y, a.h]).toEqual([56, 1011]);
  });

  it('🔴 下边有件就停**在它的上沿**，而且不挤走它（钉住的那件一个字节不动）', () => {
    let m = flowed();
    m = addEl(m, newElement('text', 0, 100, 400, { w: 200, h: 40, autoH: 'span', text: '甲' } as never));
    m = addEl(m, newElement('text', 0, 100, 800, { w: 200, h: 40, pinned: true, text: '乙' } as never));
    const out = reflow(m);
    // 2026-10-16 用户：「高撑满的时候要把行的间距排除掉」⇒ 停在乙上沿**再让出一个段间距**
    // （不让的话排版随后还会在行与行之间再加一个 `gap`：间距一次比一次大、重排一趟长一截）。
    expect([out.elements[0].y, out.elements[0].h]).toEqual([56, 800 - 56 - DEFAULT_FLOW_GAP]);
    expect([out.elements[1].y, out.elements[1].h]).toEqual([800, 40]);
  });

  it('🔴 上边有件就从它的下沿起（那一头也停）—— 钉住件那一趟', () => {
    // ⚠️ 流里的件排不出「上面有件」：排版把它排到最上面、与钉住件叠着（`fr.fixed` 只参与
    //    「撑满」的挡路判定，不参与避让）。所以这一条验**钉住件**那一趟（`spanBoxOfH`）。
    let m = flowed();
    m = addEl(m, newElement('text', 0, 100, 56, { w: 200, h: 40, pinned: true, text: '丙' } as never));
    m = addEl(m, newElement('text', 0, 100, 400, { w: 200, h: 40, pinned: true, autoH: 'span', text: '甲' } as never));
    const out = reflow(m, { hug: true });
    const a = out.elements.find((e) => (e as ICanvasTextEl).text === '甲')!;
    // 从丙的下沿起，**再让出一个段间距**（同一条口径：撑满不许把行的间距吃掉）
    expect(a.y).toBe(56 + 40 + DEFAULT_FLOW_GAP);
    expect(a.y + a.h).toBe(1067); // 下端贴版心下缘
  });

  it('🔴 **横向叠着的不算挡路**（与 `sameRow` 同一把尺子）', () => {
    let m = flowed();
    m = addEl(m, newElement('text', 0, 100, 400, { w: 200, h: 40, autoH: 'span', text: '甲' } as never));
    // 钉在**右边**、横轴完全分开 ⇒ 不算这条带里的挡路件 ⇒ 甲照旧撑满版心
    m = addEl(m, newElement('text', 0, 500, 800, { w: 200, h: 40, pinned: true, text: '丁' } as never));
    const a = reflow(m).elements.find((e) => (e as ICanvasTextEl).text === '甲')!;
    expect([a.y, a.h]).toEqual([56, 1011]);
  });

  /* ---------- 2026-10-16 真机那一轮：挡路件的**坐标源**与**判据** ---------- */

  it('🔴 挡路件不许拿**别的页**上的坐标（幽灵）：第 2 页那件按坐标正好落在这一件的带子里', () => {
    // 没开自动纵排的页面里，模型坐标就是屏幕上那个位置；而**每页都从版心顶起排** ⇒
    // 第 2 页的 `y` 与第 1 页是**同一套数**，不按页过滤必然撞鬼（真机读数：一件明明单独占着
    // 第 3 页，却被第 1 页那几张图在模型里的 `y=773` 挡在 701 —— 而版心底是 1047）。
    // ⚠️ 这一条走的是 `spanSizedOutsideFlow`（那一档页面上「高＝两端撑满」的出口）。
    let m = setPages(blankModel({ paper: 'A4' }), 2); // **不开 flow**：绝对定位那一档（两页）
    m = addEl(m, newElement('text', 0, 100, 400, { w: 200, h: 40, autoH: 'span', text: '甲' } as never));
    m = addEl(m, newElement('text', 1, 100, 300, { w: 200, h: 40, text: '丙' } as never)); // 第 2 页，坐标正挡路
    const a = reflow(m, { hug: true }).elements.find((e) => (e as ICanvasTextEl).text === '甲')!;
    expect(a.y).toBe(56); // 上端贴版心顶（本页上面没件）
    expect(a.y + a.h).toBe(1067); // 下端贴版心底（**没被第 2 页的丙挡住**）
  });

  it('🔴 内容高比空档还高（地板赢）⇒ **压到挡路件那儿就停住**，下一轮不会又长到版心底', () => {
    // 挡路件在「自己长过一截」之后会落进**这一件自己的框里** —— 判据若要求「整个在咱后面」
    // （`oLo >= myHi`），它就既不算上也不算下、**当场被忽略** ⇒ 下一轮量到「下面空了」，
    // 一口气吃成整条版心（真机读数：198 → 224 之后一路长到 702）。
    let m = flowed();
    m = addEl(m, newElement('text', 0, 100, 100, { w: 200, h: 40, autoH: 'span', text: '甲'.repeat(60) } as never));
    m = addEl(m, newElement('text', 0, 100, 140, { w: 200, h: 40, pinned: true, text: '乙' } as never));
    const out = reflow(m, { hug: true });
    const a = out.elements.find((e) => (e as ICanvasTextEl).text === '甲'.repeat(60))!;
    expect(a.h).toBeLessThan(1011); // 没被吃成整条版心
    expect(a.h).toBeGreaterThan(140 - 56); // 地板赢了（比那点空档高）
    // 幂等：再跑一趟还是这个数（不动点）
    expect(reflow(out, { hug: true }).elements[0].h).toBe(a.h);
  });

  it('🔴 流里那件：**流序上的下一件**就是挡路的第一件，而且两档（两端撑满 / 撑满剩余）逐位相同', () => {
    // 用户口径 2026-10-16：「宽高撑满都是可用空间，这个一定要统一」。
    // 流是**纵向堆**的 ⇒ 下一行不管横轴压不压得上都挡在路上（按带子认会认出四行之外那张图）。
    const mk = (mode: 'span' | 'fill'): ICanvasDocModel => {
      let m = flowed();
      m = addEl(m, newElement('text', 0, 100, 100, { w: 200, h: 40, autoH: mode, text: '甲' } as never));
      m = addEl(m, newElement('text', 0, 400, 200, { w: 200, h: 40, text: '乙' } as never)); // 横轴压不上
      m = addEl(m, newElement('text', 0, 100, 300, { w: 200, h: 40, text: '丙' } as never));
      return m;
    };
    const one = (mode: 'span' | 'fill') => {
      const out = reflow(mk(mode), { hug: true });
      const a = out.elements.find((e) => (e as ICanvasTextEl).text === '甲')!;
      // 有没有**真叠着**别人（横轴不相交的两件「上下错开」不算叠）
      const hits = out.elements.filter((o) => {
        if (o.id === a.id) return false;
        const X = Math.min(a.x + a.w, o.x + o.w) - Math.max(a.x, o.x);
        const Y = Math.min(a.y + a.h, o.y + o.h) - Math.max(a.y, o.y);
        return X > 0.5 && Y > 0.5;
      });
      return { box: [a.y, a.h], hits: hits.length };
    };
    const s = one('span');
    expect(s.box).toEqual(one('fill').box); // 两档一致（「统一」）
    expect(s.hits).toBe(0); // 没压上下一件
  });
});
describe('分栏', () => {
  it('🔴 `cols: 1` 与**不写**逐位相同（一栏不是「分栏」，是「整宽那一格」）', () => {
    const plain = reflow(flowed(at(blankModel(), 400, 120)));
    const one = reflow(coled(at(blankModel(), 400, 120), 1));
    // 两份模型是两个元素（id 不同，那是 `newId` 的事）—— 比的是**位置尺寸**
    const box = (e: { x: number; y: number; w: number; h: number; page: number }) => ({ x: e.x, y: e.y, w: e.w, h: e.h, page: e.page });
    expect(one.elements.map(box)).toEqual(plain.elements.map(box));
    // 页面恒自由 ⇒ 一栏那件**保留用户画的框**（x 100、w 400）—— 与单栏页逐位相同，
    // 而「一栏」与「不写」本来就该是同一件事（`columnsOf` 对 `count <= 1` 给 `null`）。
    expect(plain.elements[0]).toMatchObject({ x: 100, w: 400 });
  });

  it('🔴 一栏装不下就进**第 2 栏**（同一页），再装不下才进下一页', () => {
    let m = coled();
    m = at(m, 100, 600);
    m = at(m, 900, 600);
    m = at(m, 1700, 600);
    const [a, b, c] = reflow(m).elements;
    // 🔴 **2026-10-17 起溢出的件会被挪进下一栏的 `x`**（用户报「整理后有重叠」）：
    //    从前三件都停在自己画的 100 上 —— 第 2 栏的内容整片压在第 1 栏上。
    //    ⚠️ 只挪「自己那一栏在游标**左边**」的件；同一栏里的件照旧保留自己的 `x`（见下一条）。
    expect(a).toMatchObject({ page: 0, y: 56, x: 100 }); // 第 1 栏
    expect(b).toMatchObject({ page: 0, y: 56, x: COL2_X }); // 第 2 栏（同一页、同一个顶）
    expect(c).toMatchObject({ page: 1, y: 56, x: 100 }); // 第 2 栏也满了 ⇒ 下一页第 1 栏
  });

  it('🔴 分栏里**独占一行的件不再被撑满到栏宽**：与单栏页逐位相同（用户口径 2026-10-12）', () => {
    // 「分栏要和单栏一样的逻辑，当前分栏后许多地方逻辑变了，不要有特殊处理，分栏后里面的组件
    // 需要保持和单栏那样」。同一份内容、同一个 setup，**只改 `cols`**。
    // 🔴 从前分栏那一份把独占一行的件拉到**栏宽**（缺省的页面级「撑满」），单栏那份拉到**版心宽**
    //    —— 两套脾气；今天两边的答案都是**用户画的框**（页面级「撑满」随「页面恒自由」一起退役）。
    // ⚠️ 判据只比 `x`/`w`（这一条问的就是「横向动没动」）——`y` 由排版器算，不属于这一条。
    const two = (cols?: number) => {
      let m = cols ? coled(blankModel(), cols) : flowed(blankModel());
      m = el(m, 'text', 100, 100, 680, 60, { text: '甲' }); // 独占一行
      m = el(m, 'text', 300, 300, 100, 30, { text: '乙' }); // 画在中间
      return reflow(m).elements.map((e) => [e.x, e.w]);
    };
    expect(two(2)).toEqual([[100, 680], [300, 100]]);
    expect(two()).toEqual([[100, 680], [300, 100]]); // 阴性对照：单栏逐位相同
  });

  it('🔴 比栏还宽的件（「宽＝手工」）**不夹** —— 与单栏同一条式子（用户口径 2026-10-12）', () => {
    // 用户口径：「分栏要和单栏一样的逻辑，当前分栏后许多地方逻辑变了，不要有特殊处理，
    // 分栏后里面的组件需要保持和单栏那样」。同一件、同一个 setup，**只改 `cols`**。
    // ⚠️ `autoW: 'manual'` 是唯一走得进 `widthIn` 那一档的（缺省那档「撑满」直接给整格宽，
    //    见上一条）—— 从前只有它被**按栏宽夹回来**。
    const wideAt = (cols?: number) => {
      const m = el(cols ? coled(blankModel(), cols) : flowed(blankModel()), 'text', 56, 56, 500, 100, {
        text: '甲',
        autoW: 'manual',
        autoH: 'manual',
      });
      return reflow(m).elements[0];
    };
    // 单栏：版心 682、件 500 ⇒ 一个字节都不夹
    expect(wideAt()).toMatchObject({ x: 56, w: 500 });
    // 分栏：栏宽 329 ⇒ **也不夹**（🔴 从前这里是 `w: 329` —— 一条只对分栏生效的夹宽）
    expect(wideAt(2)).toMatchObject({ x: 56, w: 500 });
    // 阴性对照：两边的 `w` **逐位相同**
    expect(wideAt(2).w).toBe(wideAt().w);
  });

  it('🔴 手摆的一排**比栏宽也照旧算一行**（不再被拆成上下两行）—— 用户口径 2026-10-12', () => {
    // 同上口径。单栏页上手摆的一排**本来就允许比版心宽**（`sameRow` 从不量版心宽）；
    // 分栏里从前多一条「整行不宽于一栏」⇒ 第 2 件被拆到下一行（「分栏后逻辑变了」的典型）。
    const pair = (cols?: number) => {
      let m = cols ? coled(blankModel(), cols) : flowed(blankModel());
      m = el(m, 'text', 56, 56, 200, 100, { text: '甲', autoW: 'manual', autoH: 'manual' });
      m = el(m, 'text', 300, 60, 200, 100, { text: '乙', autoW: 'manual', autoH: 'manual' });
      const [a, b] = reflow(m).elements;
      return { dy: b.y - a.y, ax: a.x, bx: b.x };
    };
    // 单栏：并排（`y` 差 4 是两件自己写的；`x` 一格不动）
    expect(pair()).toEqual({ dy: 0, ax: 56, bx: 300 }); // 贴顶（2026-10-16 新口径）
    // 分栏：**同一行**、`x` 也一格不动 —— 🔴 从前 `dy` 是 `100 + DEFAULT_FLOW_GAP`（拆成两行）。
    // 代价如实记着：这一排比栏宽（444 > 329）⇒ 第 2 件**伸到第 2 栏的地界**上 ——
    // 与「在单栏页上画一排比版心还宽的件」是同一件事，不再两套脾气。
    expect(pair(2)).toEqual({ dy: 0, ax: 56, bx: 300 });
    // 阴性对照：两边同一行
    expect(pair(2).dy).toBe(pair().dy);
  });

  it('🔴 页面上图**不被收窄、也不缩高**（与单栏同一条 —— 页面不再夹宽）', () => {
    // 「图被收窄时等比缩高」从前的触发条件是**分栏把它夹到栏宽**。`widthIn` 现在只对
    // **容器**生效（`PackFrame.clampW`），页面这一路一个字节都不收 ⇒ 这一档在页面上碰不到。
    // ⚠️ 等比缩高那条式子（`heightInW`）**照旧活着**：格子里夹宽时还在用它。
    const one = (cols?: number) => {
      const m = cols ? coled(blankModel(), cols) : flowed(blankModel());
      return reflow(el(m, 'image', 100, 100, 600, 300, { src: 'data:image/png;base64,AA' })).elements[0];
    };
    expect(one(2)).toMatchObject({ x: 100, w: 600, h: 300 });
    expect(one()).toMatchObject({ x: 100, w: 600, h: 300 }); // 阴性对照：单栏逐位相同
  });

  it('**并排的两件在栏里仍然并排**（行内相对间距保留）', () => {
    let m = coled();
    m = el(m, 'text', 100, 100, 80, 30, { text: '姓名' });
    m = el(m, 'text', 200, 100, 80, 30, { text: '学号' });
    const [a, b] = reflow(m).elements;
    expect([a.y, b.y]).toEqual([56, 56]); // 同一行
    expect([a.x, b.x]).toEqual([100, 200]); // 相对间距一格没变
  });

  it('🔴 **画在第 2 栏的件也先流进第 1 栏**（左栏有位置就先填，用户口径 2026-10-17）', () => {
    let m = coled();
    m = el(m, 'text', 100, 100, 100, 30, { text: '甲' });
    m = el(m, 'text', 600, 100, 100, 30, { text: '乙' });
    const [a, b] = reflow(m).elements;
    expect(a).toMatchObject({ y: 56, x: 100 });
    // 🔴 2026-10-17：内容**始终是流动的** —— 第 2 栏的件在第 1 栏还有位置时会被挪进第 1 栏
    //    （整行挪到栏左缘；从前它留在第 2 栏自己的顶，第 1 栏便空着）。
    expect(b).toMatchObject({ y: 56 + 30 + DEFAULT_FLOW_GAP, x: 56 });
  });

  it('🔴 已经画在第 2 栏的一批件：**第 1 栏还有位置就全部流回第 1 栏**（「切栏后再整理」）', () => {
    // 真机现场：切栏/整理之后，件画在第 2 栏，而第 1 栏底下还空着 —— 用户口径 2026-10-17：
    // 「左栏有位置，内容应该自动流动」＋「始终要保持流动状态，不管人工，还是一键整理」。
    let m = coled();
    for (let i = 0; i < 4; i += 1) m = el(m, 'text', 56, 100 + i * 60, 300, 30, { text: `甲${i}` });
    const c = columnsOf(setupOfPage(m, 0))!;
    const x2 = Math.round(c.left + c.colW + c.gap);
    for (let i = 0; i < 4; i += 1) m = el(m, 'text', x2, 100 + i * 60, 300, 30, { text: `乙${i}` });
    const out = reflow(m);
    // 8 件全在第 1 栏（挪过来的那些整行贴到栏左缘）
    expect([...new Set(out.elements.map((e) => Math.round(e.x)))]).toEqual([Math.round(c.left)]);
    // 按阅读序（第 1 栏那批 → 第 2 栏那批）依次堆，行间一个 `gap`
    const ys = out.elements.map((e) => e.y);
    expect(ys).toEqual(Array.from({ length: 8 }, (_, i) => 56 + i * (30 + DEFAULT_FLOW_GAP)));
    // 任意两件不叠 + 幂等
    for (let i = 0; i < out.elements.length; i += 1) {
      for (let k = i + 1; k < out.elements.length; k += 1) {
        const a = out.elements[i];
        const b = out.elements[k];
        const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        expect(ix > 0.5 && iy > 0.5, `${a.y} / ${b.y}`).toBe(false);
      }
    }
    expect(reflow(out).elements.map((e) => `${e.x},${e.y}`)).toEqual(out.elements.map((e) => `${e.x},${e.y}`));
  });

  it('不分栏的件（装订栏 / 固定位置）**原地不动**（跨栏的大件就用「固定位置」钉住）', () => {
    let m = coled();
    m = addEl(m, newElement('binding', 0, 20, 60, { h: 600 } as never));
    m = el(m, 'text', 700, 400, 500, 60, { pinned: true });
    const out = reflow(m);
    expect(out.elements.find((e) => e.kind === 'binding')).toMatchObject({ x: 20, y: 60, w: 40, h: 600 });
    expect(out.elements.find((e) => e.pinned)).toMatchObject({ x: 700, y: 400, w: 500, h: 60 });
  });

  it('缺省是**先竖后横**（不写 `colFlow` 就是试卷那种）：一栏填满了才下一栏', () => {
    // 🔴 页面恒自由 ⇒ 竖排那一档**不逐件给 `x`**（各件保留自己画的 100）；只有**溢出到下一栏**
    //    的那几件会被挪到那一栏的左缘（2026-10-17，见上一条）。判据落在 `y` 上：
    //    竖着是「一栏堆到满」（三件短的上下堆在第 1 栏，第 4 件才进第 2 栏）；
    //    横着是「一行一件」（两件并排、`y` 成对）。
    const four = (m: ICanvasDocModel) => {
      for (const y of [100, 400, 700, 1000]) m = at(m, y, 300);
      return reflow(m);
    };
    const down = four(coled());
    expect(down.elements.map((e) => e.y)).toEqual([56, 364, 672, 56]);
    // 前三件在自己那一栏（x=100 原样）；第 4 件是**溢出的**，挪进第 2 栏左缘（2026-10-17：
    // 从前它也留在 100，与第 1 栏的内容叠在一起 —— 用户报的「整理后有重叠」就是这一条）。
    expect([...new Set(down.elements.map((e) => e.x))]).toEqual([100, COL2_X]);
    // 阴性对照：同一份内容改横向流向 ⇒ 两件并排（`y` 成对，`x` 被栏接管 —— 见 `slotGivesX`）
    const sideways = four(across());
    expect(sideways.elements.map((e) => e.y)).toEqual([56, 56, 364, 364]);
    expect(sideways.elements.map((e) => e.x)).toEqual([56, COL2_X, 56, COL2_X]);
  });

  /* --------------------- 流向：从左流向右（先横后竖） --------------------- */
  /* （`across` 这个助手搬到了顶上 `coled` 旁边 —— 「缺省是先竖后横」那一条要拿它当阴性对照） */

  it('🔴 先横后竖：一件一行地**从左到右**排（第 2 件就进第 2 栏，不是等第 1 栏满）', () => {
    let m = across();
    m = at(m, 100, 40);
    m = at(m, 300, 40);
    const [a, b] = reflow(m).elements;
    expect([a.x, b.x]).toEqual([56, COL2_X]);
    expect([a.y, b.y]).toEqual([56, 56]); // 同一行（横着走，不是往下堆）
  });

  it('一行的栏用完了才**往下走一行**（第 3 件回第 1 栏、y 往下）', () => {
    let m = across();
    m = at(m, 100, 40);
    m = at(m, 300, 40);
    m = at(m, 500, 40);
    const [a, b, c] = reflow(m).elements;
    expect([a.x, b.x, c.x]).toEqual([56, COL2_X, 56]);
    expect([a.y, b.y, c.y]).toEqual([56, 56, 56 + 40 + DEFAULT_FLOW_GAP]);
  });

  it('往下走多远按**这一条行带里最高的一件**（高矮不齐时不会压到下一行）', () => {
    let m = across();
    m = at(m, 100, 40); // 第 1 栏高 40
    m = at(m, 300, 100); // 第 2 栏高 100 ⇒ 这一行带到 156
    m = at(m, 500, 40); // 下一行从 56 + 100 + gap 起，不是 56 + 40 + gap
    const [, , c] = reflow(m).elements;
    expect(c.y).toBe(56 + 100 + DEFAULT_FLOW_GAP);
  });

  it('🔴 行带放不下就**整条进下一页**（横向时栏号一并归零）', () => {
    // 段间距 400 ⇒ 一页只放得下 3 条行带（y = 56 / 496 / 936），每条 2 件
    let m = flowed(setSetup(blankModel(), { cols: 2, colFlow: 'horizontal', gap: 400 }));
    for (let i = 0; i < 7; i++) m = at(m, 100 + i * 200, 40);
    const els = reflow(m).elements;
    expect(els.slice(0, 6).every((e) => e.page === 0)).toBe(true);
    expect(els[0].y).toBe(56);
    expect(els[2].y).toBe(56 + 40 + 400); // 第 2 条行带
    expect(els[4].y).toBe(56 + 2 * (40 + 400)); // 第 3 条行带
    expect(els[6]).toMatchObject({ page: 1, x: 56, y: 56 }); // 第 7 件：第 2 页第 1 栏
  });

  it('🔴 先横后竖也**连跑两次结果不变**（次序是「先上下再左右」，不加栏那一档）', () => {
    let m = across();
    for (let i = 0; i < 5; i++) m = at(m, 100 + i * 180, 40);
    const once = reflow(m);
    expect(reflow(once)).toBe(once);
  });

  it('切回先竖后横，位置按**竖的那一套**重算（三件短的 ⇒ 全回到第 1 栏上下堆）', () => {
    let m = across();
    for (const y of [100, 300, 500]) m = at(m, y, 40);
    const acrossOut = reflow(m);
    expect(acrossOut.elements.map((e) => e.x)).toEqual([56, COL2_X, 56]); // 横着：左栏 → 右栏 → 回左栏
    // 🔴 竖的那一份要**从原始模型起**（`setSetup` 只翻 `colFlow`）：`acrossOut` 里的 `x` 已经是
    //    **横向那一档写回来的栏左缘**（`slotGivesX`），拿它当输入等于把「栏给的 `x`」当成
    //    用户画的 `x` —— 竖排不给 `x`，于是答案会变成「谁也回不到 100」。
    const down = reflow(setSetup(m, { colFlow: 'vertical' }));
    expect(down.elements.map((e) => e.x)).toEqual([100, 100, 100]); // 竖着不给 `x` ⇒ 用户画的 100
    // ⚠️ 比**排好序的 y**：数组顺序是插入顺序，与「谁先落到哪一行」不是一回事
    expect(down.elements.map((e) => e.y).sort((a, b) => a - b)).toEqual([56, 104, 152]);
  });

  it('🔴 **连跑两次结果不变**（栏号由 `x` 反推 ⇒ 放完还得读得回来）', () => {
    let m = coled();
    m = at(m, 100, 600);
    m = at(m, 900, 600);
    m = at(m, 1700, 600);
    m = at(m, 2400, 120);
    const once = reflow(m);
    expect(reflow(once)).toBe(once); // 同一个对象 ⇒ 一个字段都没动
  });
});

/* ------- 🔴 文字**不再自动续排**（第八十七轮口径翻转：默认超出即截断） ------- */

describe('🔴 文字不再自动续排：溢出即截断，流动只走用户拖出来的连通', () => {
  /** 130 行（每行 23 个全角 ⇒ 正好一行）—— 从前这一串会被自动切成 3 件，今天一件都不许冒出来 */
  const longText = () => Array.from({ length: 130 }, () => '字'.repeat(23)).join(String.fromCharCode(10));
  const withLong = () => addEl(coled(), newElement('text', 0, 100, 100, { w: 400, h: 800, text: longText() } as never));

  it('🔴 显式重排那一趟（`{ split: true }`）**也不切文字**：件数不变、文字一字不动、`h` 一个字节不变', () => {
    const out = reflow(withLong(), { split: true });
    const ts = out.elements.filter((e) => e.kind === 'text');
    expect(ts).toHaveLength(1); // 「凭空冒出新的框」这件事整个没了
    expect(ts[0].text).toBe(longText());
    expect(ts[0].h).toBe(800); // 框是用户画的那个：装不下就裁，不自己长也不自己缩
    expect(out.pages).toBe(1); // 页数也不凭空长
  });

  it('🔴 阴性对照：`{ hug: true }`（打字那一趟）同样不切', () => {
    expect(reflow(withLong(), { hug: true }).elements.filter((e) => e.kind === 'text')).toHaveLength(1);
  });

  /** 两件竖着摆、拖出 `contNext`（＝用户把上边那件那颗连通把手拖到下边那件上） */
  function linked() {
    let m = coled();
    m = addEl(m, newElement('text', 0, 56, 100, { w: COL_W, h: 102, text: longText() } as never));
    m = addEl(m, newElement('text', 0, 56, 300, { w: COL_W, h: 300, text: '' } as never));
    const [a, b] = m.elements.filter((e) => e.kind === 'text');
    return linkNext(m, a.id, b.id);
  }

  it('🔴 **连起来的两件才分**：`hug` 那一趟顺 `contNext` 装满链首、末件吞下全部剩余', () => {
    const out = reflow(linked(), { hug: true });
    const [a, b] = out.elements.filter((e) => e.kind === 'text');
    expect(a.text.length).toBeGreaterThan(0);
    expect(b.text.length).toBeGreaterThan(0);
    expect(a.text + b.text).toBe(longText()); // 模型里一个字都不丢
    expect(a.tailCut).toBe(true);
    expect(b.tailCut).toBeUndefined(); // 把剩余全吃下的那一件不是切点
    // 分配**只改字**：几何一个字节都不动（框高恒是用户画的那些数）
    expect(a.h).toBe(102);
    expect(b.h).toBe(300);
  });

  it('🔴 阴性对照：**不连**的那两份一件都不分（链首独占整段、末件空着）', () => {
    let apart = coled();
    apart = addEl(apart, newElement('text', 0, 56, 100, { w: COL_W, h: 102, text: longText() } as never));
    apart = addEl(apart, newElement('text', 0, 56, 300, { w: COL_W, h: 300, text: '' } as never));
    const [c, d] = reflow(apart, { hug: true }).elements.filter((e) => e.kind === 'text');
    expect(c.text).toBe(longText());
    expect(d.text).toBe('');
  });

  it('幂等：连跑两趟**返回同一个对象**（分配是投影，不是「记住上一次的数」）', () => {
    const once = reflow(linked(), { hug: true });
    expect(reflow(once, { hug: true })).toBe(once);
  });
});
/* ------------------------- 换纸：把内容收进新版心 ------------------------- */

describe('换纸 fitToPaper（横向收，纵向归纵排管）', () => {
  /** A4 上按版心宽插的那几件（真机上换 A5 之后就是这样挂在纸外的） */
  const a4 = () => {
    let m = blankModel({ paper: 'A4', margin: 56 });
    // ⚠️ 这三件都**要画得出东西**（空文字件不占版面 ⇒ `fitToPaper` 当它是覆盖件，按纸面收）
    m = addEl(m, newElement('text', 0, 56, 56, { w: 682, h: 44, text: '标题' } as never)); // 标题：整幅版心宽
    m = addEl(m, newElement('text', 0, 622, 114, { w: 48, h: 24, text: '甲' } as never)); // 靠右那一格
    m = addEl(m, newElement('binding', 0, 20, 60, { h: 600 } as never)); // 装订栏：贴在版心**外面**
    return m;
  };
  const toA5 = (m: ICanvasDocModel) => fitToPaper(setSetup(m, { paper: 'A5' }));

  it('🔴 换小纸之后**没有一件横着挂在纸外**（真机读数：A4→A5 四件出界）', () => {
    const after = toA5(a4());
    const geo = pageGeometryOf(after.setup);
    expect(countOutsidePaper(after)).toBe(0);
    const [title, right] = after.elements;
    expect(title.w).toBe(geo.contentW); // 682 → 447（收进新版心）
    expect(title.x).toBe(56);
    expect(right.x + right.w).toBe(56 + geo.contentW); // 靠右那格仍然靠右
  });

  it('**只收不放**：换大纸时宽度一格不动（用户的框宽是他的决定）', () => {
    const small = addEl(blankModel({ paper: 'A5', margin: 56 }), newElement('text', 0, 60, 60, { w: 200, h: 30, text: '甲' } as never));
    const after = fitToPaper(setSetup(small, { paper: 'A3' }));
    expect(after.elements[0]).toMatchObject({ x: 60, w: 200 });
  });

  it('覆盖面（装订栏）**不收进版心** —— 它本来就该贴在纸边，但也不许跑出纸外', () => {
    const after = toA5(a4());
    const binding = after.elements.find((e) => e.kind === 'binding')!;
    expect(binding.x).toBe(20); // 版心外面那一列照旧
    expect(binding.w).toBe(40);
  });

  it('🔴 **只动横向**：并排那两件的 `y` 一格不动（卷头「姓名/学号/班级」是并排的，动 y 就散了）', () => {
    const after = toA5(a4());
    expect(after.elements.map((e) => e.y)).toEqual([56, 114, 60]);
  });

  it('格里的子元素坐标**相对那一格**：表收窄了，里面的也跟着收（收进格的**内宽**）', () => {
    let m = blankModel({ paper: 'A4', margin: 56 });
    m = addEl(
      m,
      newElement('table', 0, 56, 56, {
        w: 682, h: 200, cols: 1,
        grid: [[{ children: [newElement('text', 0, 0, 0, { w: 674, h: 28, text: '题干' } as never)] }]],
      } as never),
    );
    const after = fitToPaper(setSetup(m, { paper: 'A5' }));
    const t = after.elements[0] as ICanvasTableEl;
    expect(t.w).toBe(447);
    // ⚠️ 收进的是**内宽**（表宽扣掉两边的内边距）：格里的件落在内边距**里面**，
    //    按整格宽收的话它右边仍然探出格线（纸上裁一刀，屏幕上什么都不报）。
    expect(cellOf(t).children[0].w).toBe(447 - TABLE_DEFAULT_PAD * 2);
  });

  it('🔴 **页面家具纵向也收进纸里**：装订栏在 A3 上是 1475 高，落到 A5 不能半截在纸外', () => {
    let m = blankModel({ paper: 'A3', margin: 56 });
    m = addEl(m, newElement('binding', 0, 56, 56, { h: 1475 } as never));
    const after = fitToPaper(setSetup(m, { paper: 'A5' }));
    const b = after.elements[0];
    expect(b.y + b.h).toBeLessThanOrEqual(794);
    expect(countOutsidePaper(after)).toBe(0);
  });

  it('🔴 掉到纸外的「固定位置」内容件**也收进纸里**（用户口径 2026-10-14：换页面尺寸后自动重新布局）', () => {
    // 真机症状（用户报的）：原图尺寸 860×1217 的扫描页换成 A4（794×1123）之后，
    // 页脚那件文字（y=1127）整条落在纸外 —— 画布上被 `overflow:hidden` 裁掉（看不见也点不到），
    // 而导出 Word 那边**把框夹进纸面**，反倒还在 ⇒ 两边对不上。
    let m = blankModel({ paper: 'A3', margin: 56 });
    m = addEl(m, newElement('text', 0, 56, 1200, { w: 300, h: 60, pinned: true } as never));
    const after = fitToPaper(setSetup(m, { paper: 'A5' }));
    const t = after.elements[0];
    expect(t.y + t.h).toBeLessThanOrEqual(794); // 收进纸里
    expect(t.h).toBe(60); // **只挪位置、不压扁**（内容件与页面家具那一支的差别）
    expect(t.x).toBe(56); // 横向本来就没出界，一个像素不动
    expect(countOutsidePaper(after)).toBe(0);
  });

  it('页**内**的「固定位置」件一个字节不动（别把「收纸外」做成「一律重排」）', () => {
    let m = blankModel({ paper: 'A4', margin: 56 });
    m = addEl(m, newElement('text', 0, 100, 400, { w: 300, h: 60, pinned: true } as never));
    const after = fitToPaper(setSetup(m, { paper: 'A5' }));
    // A5（559×794）装得下它 ⇒ 它就是原地那件（连对象都是同一个）
    expect(after.elements[0]).toBe(m.elements[0]);
  });

  it('只**探出**半截的也收（判据是出界，不是「整件在纸外」）', () => {
    let m = blankModel({ paper: 'A4', margin: 56 });
    m = addEl(m, newElement('text', 0, 100, 1100, { w: 300, h: 60, pinned: true } as never));
    const after = fitToPaper(setSetup(m, { paper: 'A5' }));
    const t = after.elements[0];
    expect(t.y + t.h).toBeLessThanOrEqual(794);
    expect(t.h).toBe(60);
  });

  it('位置没变时返回**同一个对象**（换纸那一趟不该多出第二步历史）', () => {
    const once = toA5(a4());
    expect(fitToPaper(once)).toBe(once);
  });

  it('`countOutsidePaper` 只在真出界时数（换大纸一件都不算）', () => {
    const a4doc = a4();
    expect(countOutsidePaper(a4doc)).toBe(0);
    expect(countOutsidePaper(setSetup(a4doc, { paper: 'A5' }))).toBeGreaterThan(0);
  });
});

/* ------------------------------ 跨栏带 ------------------------------ */

describe('跨栏带（`spanning`）：多栏时标题也能通栏、也能居中', () => {
  const band = (m: ICanvasDocModel, y: number, seed: Record<string, unknown> = {}) =>
    addEl(m, newElement('text', 0, 100, y, { w: 300, h: 44, text: '大标题', spanning: true, ...seed } as never));

  it('🔴 跨栏件**横跨整个版心**（x = 版心左缘、w = 版心宽）—— 居中交给它自己的「对齐」', () => {
    const out = reflow(band(coled(), 100));
    expect(out.elements[0]).toMatchObject({ x: 56, w: 682, page: 0, y: 56 });
  });

  it('🔴 带子之后**另起一段**：正文从它下面起排、而且从**第 1 栏**开始', () => {
    let m = band(coled(), 100);
    m = at(m, 300, 600); // 正文一（高 600，一栏放得下）
    m = at(m, 2000, 100); // 正文二
    const out = reflow(m);
    const bodies = out.elements.filter((e) => !e.spanning);
    expect(bodies[0].y).toBe(56 + 44 + DEFAULT_FLOW_GAP); // 带底 + 段间距
    // 🔴 「从第 1 栏开始」今天的判据是**第二段正文接着往下堆**（第 1 栏里），不是并到第 2 栏去：
    //    栏流的游标每进一栏就回到**本段顶**（`cursor = sectTop`）⇒ 真去了第 2 栏的话，
    //    它的 `y` 会回到与正文一**同高**（那就是并排了）。
    expect(bodies[1].y).toBe(bodies[0].y + 600 + DEFAULT_FLOW_GAP);
    // ⚠️ `x` 今天读不出栏号（页面恒自由 ⇒ 竖排那一档不给 `x`）：两件都停在自己画的 100
    expect(bodies.map((e) => e.x)).toEqual([100, 100]);
  });

  it('🔴 带子落在**本段最高那一栏**底下 —— 不会压在前一栏已经排满的内容上', () => {
    let m = coled();
    m = at(m, 100, 600); // 第 1 栏
    m = at(m, 900, 600); // 第 1 栏装不下 ⇒ 第 2 栏
    m = band(m, 1700);
    const out = reflow(m);
    const b = out.elements.find((e) => e.spanning)!;
    expect(b.y).toBe(56 + 600 + DEFAULT_FLOW_GAP); // 第 1 栏的底（不是第 2 栏当前的位置）
    expect(b.x).toBe(56);
    expect(b.w).toBe(682);
  });

  it('跨栏件**独占一行**（不与旁边同高的件并成一行）', () => {
    let m = band(coled(), 100);
    m = addEl(m, newElement('text', 0, 300, 100, { w: 200, h: 44, text: '乙' } as never));
    const out = reflow(m);
    const b = out.elements.find((e) => e.spanning)!;
    const other = out.elements.find((e) => !e.spanning)!;
    expect(other.y).toBeGreaterThan(b.y);
  });

  it('不分栏时 `spanning` 就是个普通件（不凭空动它的框）', () => {
    const m = reflow(flowed(band(blankModel(), 100)));
    expect(m.elements[0]).toMatchObject({ x: 100, w: 300 });
  });

  it('🔴 带子放不下就整条进下一页，栏流接着它往下走（不重来一段）', () => {
    let m = coled();
    m = at(m, 100, 1000); // 几乎占满一栏 ⇒ 带子在本页放不下
    m = band(m, 1700);
    m = at(m, 3000, 100); // 带子后面再来一件正文
    const out = reflow(m);
    const b = out.elements.find((e) => e.spanning)!;
    const body = out.elements.filter((e) => !e.spanning)[1];
    expect(b).toMatchObject({ page: 1, y: 56 });
    expect(body.page).toBe(1);
    expect(body.y).toBe(56 + 44 + DEFAULT_FLOW_GAP); // 从带子下面起、回第 1 栏
  });
});

/* ------------- 文字件的高度：默认**不随内容**（框是用户画的，超出即截断） ------------- */

describe('🔴 文字件的高度：默认不随内容（第八十七轮口径翻转）', () => {
  /** 30 行 × 23 个全角：在 w=682（A4 版心）下正好 30 行 ⇒ 内容高 609 */
  const tall = () => Array.from({ length: 30 }, () => '字'.repeat(23)).join(String.fromCharCode(10));
  const txt = (m: ICanvasDocModel, y: number, text: string, seed: Record<string, unknown> = {}) =>
    addEl(m, newElement('text', 0, 100, y, { w: 682, h: 40, text, ...seed } as never));

  it('🔴 框装不下自己的字 ⇒ **一个字节都不长**（超出那截由 `overflow:hidden` 裁）', () => {
    const m = flowed(txt(blankModel(), 100, tall()));
    // 三档都不长：载入 / 显式关掉 / **打字那一趟**（`hug: true`）—— 打字从此**一个字节都不改几何**
    expect(reflow(m).elements[0].h).toBe(40);
    expect(reflow(m, { hug: false }).elements[0].h).toBe(40);
    expect(reflow(m, { hug: true }).elements[0].h).toBe(40);
  });

  it('阳性对照：**显式**开了「适应内容」（`autoH: content`）的那一件照旧撑到内容高（没被误伤）', () => {
    const auto = flowed(txt(blankModel(), 100, tall(), { autoH: 'content' }));
    expect(reflow(auto, { hug: true }).elements[0].h).toBe(textHeightPx(tall(), 682, 14));
    // ⚠️ 而它**不传 `hug`** 就一个字节都不动（载入 / 迁移那些调用方）
    expect(reflow(auto).elements[0].h).toBe(40);
  });

  it('🔴 所见即所得仍然成立：**开了「适应内容」**那一件撑高，下面的件在**同一趟**里跟着走', () => {
    // 用户口径 2026-10-10：「编辑的时候外框会跟随变化，但是其它内容没有跟随移动，体验不好，
    // **要所见即所得**」—— 这一条就是那句话的判据：撑高那一趟里，「这一件长到多高」与
    // 「下面每一件落在哪」必须出自**同一次**计算。
    let m = flowed(txt(blankModel(), 100, tall(), { autoH: 'content' }));
    m = txt(m, 500, '下面那件');
    const flat = reflow(m, { hug: false }).elements; // 不撑那一趟（阴性对照）
    expect(flat[0].h).toBe(40);
    const hugged = reflow(m, { hug: true }).elements;
    expect(hugged[0].h).toBe(609); // A 的框长到内容高
    expect(hugged[1].y - flat[1].y).toBe(609 - 40); // B **同一个数**跟着往下走
    // 跟着走的只有纵向：横向那一半（x / w）一个字都没动
    expect(hugged[1]).toMatchObject({ x: flat[1].x, w: flat[1].w, page: flat[1].page });
  });

  it('🔴 撑高之后装不下 ⇒ **后面的件自己进下一页**（页数自己长）', () => {
    let m = flowed(txt(blankModel(), 100, tall(), { autoH: 'content' }));
    m = at(m, 900, 600);
    const out = reflow(m, { hug: true });
    expect(out.elements[0].h).toBe(609);
    expect(out.elements[1].page).toBe(1);
    expect(out.pages).toBe(2);
  });

  it('用户手动拉高过的框**不会被掰回去**（没开「适应内容」时谁也别碰 `h`）', () => {
    const m = flowed(txt(blankModel(), 100, '一句话', { h: 300 }));
    expect(reflow(m, { hug: true }).elements[0].h).toBe(300);
  });

  it('标了「固定位置」的件**原地不动** —— 没开自适应档时连高也不碰（钉住的意思就是别动它）', () => {
    // ⚠️ 第一百一十五轮起这一条的适用范围收窄成「**没开自适应档**」：钉住的件开了「适应内容」
    //    的那一份**也要量高**（用户口径「固定位置要支持适应内容」），见下面那一组。
    const m = flowed(txt(blankModel(), 100, tall(), { pinned: true }));
    expect(reflow(m, { hug: true }).elements[0]).toMatchObject({ x: 100, y: 100, w: 682, h: 40 });
  });
});

/* ------- 🔴 钉住的件（「固定位置」）：适应内容与撑满剩余**都要**（2026-10-14 反转） ------- */

/** 用户口径两轮：
 *
 *  > 2026-10-13 第一百一十五轮：固定位置要支持适应内容，**不要支持撑满**
 *  > 2026-10-14（本轮）：**撑满剩余也要支持任意位置**      ← 反转后半句
 *
 *  两半各一条闸，而两条**都不会自己报错**：
 *
 *  · **支持「适应内容」** —— 从前两处都是「不参与纵排 ⇒ 返回原对象」：没开自动纵排那条路是
 *    `autoSizeOutsideFlow` 的第一句 `if (!inFlow(el)) return el`，开着自动纵排那条路是
 *    `reflowOnce` 里那张 hug 表的 `!inFlow(el)`。于是钉住的件那颗「适应内容」**亮着点不动**
 *    （这一族一直在治的毛病）；而钉住恰恰是最需要它的一档 —— 不排队就没有别人替它算。
 *    ⇒ **两条路都要钉**（两份代码，只修一处的话症状是「同一个钮开关一下排版就不灵了」）。
 *  · **「撑满剩余」也支持**（2026-10-14 反转）—— 第一百一十五轮的理由是「『剩余』是流算出来的
 *    概念」，**那条站不住**：它量的是「从这个位置到**下一个挡路者**之间那块地方」，
 *    `fillSpanOf` 只吃绝对矩形 ⇒ 钉住的件一样有那块地方。引擎那道 `!pin` 闸已撤（两支合成
 *    `fillBoxOf`），面板上那颗钮也不再灰。 */
describe('🔴 钉住的件：适应内容与撑满剩余**都要**（2026-10-14 起）', () => {
  /** 30 行 × 23 个全角：w=682 下正好 30 行 ⇒ 内容高 609（与上面那一组同一个夹具）。 */
  const tall = () => Array.from({ length: 30 }, () => '字'.repeat(23)).join(String.fromCharCode(10));
  /** 10 行 × 30 个全角：w=682 时一行装得下（不折），收进栏宽 329 就每行折成两行
   *  —— **「收纳进栏宽了没有」只有拿它才量得出来**（`tall()` 那 23 字在两种宽下折行数一样）。 */
  const wide = () => Array.from({ length: 10 }, () => '字'.repeat(30)).join(String.fromCharCode(10));
  const txt = (m: ICanvasDocModel, y: number, text: string, seed: Record<string, unknown> = {}) =>
    addEl(m, newElement('text', 0, 100, y, { w: 682, h: 40, text, ...seed } as never));
  const one = (m: ICanvasDocModel) => reflow(m, { hug: true }).elements[0];

  it('🔴 关着自动纵排：钉住 + `autoH: content` ⇒ 高收到**内容高**', () => {
    const m = txt(blankModel(), 100, tall(), { pinned: true, autoH: 'content' });
    expect(one(m).h).toBe(textHeightPx(tall(), 682, 14));
    // 阴性对照：不传 `hug` 的那几路（载入 / 迁移 / 只改坐标）**一个字节都不碰**
    expect(reflow(m).elements[0].h).toBe(40);
  });

  it('🔴 关着自动纵排：钉住 + `autoW: content` ⇒ 宽收到**内容宽**', () => {
    const m = txt(blankModel(), 100, '一二三', { pinned: true, autoW: 'content' });
    const out = one(m);
    expect(out.w).toBe(autoWidthOf(m.elements[0] as ICanvasTextEl, 682));
    expect(out.w).toBeLessThan(682);
    expect(out.x).toBe(100); // 位置一个像素都不动（「适应内容」只管尺寸）
  });

  it('🔴 关着自动纵排：钉住 + `autoW: fill` **照样撑开**（阳性半边：不钉住的那件走同一条路）', () => {
    // 2026-10-14 反转：以前这里钉的是「钉住 ⇒ 一个字节都不动」。现在两件都该撑到版心右缘，
    // 差别只在 `x` —— 这一档的规矩是**保持自己那个 `x`**（「两端撑满」才把它贴过去）。
    const pinned = txt(blankModel(), 100, '一二三', { pinned: true, autoW: 'fill' });
    const free = txt(blankModel(), 100, '一二三', { autoW: 'fill' });
    const g = contentGeometryOf(free, 0);
    const want = { x: 100, w: g.margin.left + g.contentW - 100 };
    expect(reflow(pinned, { hug: true }).elements[0]).toMatchObject(want);
    expect(reflow(free, { hug: true }).elements[0]).toMatchObject(want);
  });

  it('🔴 开着自动纵排：钉住 + `autoH: content` 也要量（走的是**另一份代码**）', () => {
    const m = flowed(txt(blankModel(), 100, tall(), { pinned: true, autoH: 'content' }));
    expect(one(m).h).toBe(textHeightPx(tall(), 682, 14));
    expect(reflow(m).elements[0].h).toBe(40); // 阴性对照：不 hug 那几路照旧不碰
  });

  it('🔴 开着自动纵排 + 分栏：钉住的件**不收进栏宽**（按它自己那个 `w` 折行）', () => {
    const pinned = one(coled(txt(blankModel(), 100, wide(), { pinned: true, autoH: 'content' })));
    const free = one(coled(txt(blankModel(), 100, wide(), { autoH: 'content' })));
    expect(pinned.w).toBe(682); // 宽一个像素没动（钉住的件位置尺寸由用户说了算）
    expect(pinned.h).toBe(textHeightPx(wide(), 682, 14)); // 按 682 折行的高
    // ⚠️ **`free.w` 也是 682**（这一条不是判据，是**页面恒自由**那条口径的钉子）：
    //    2026-10-12 起栏只管**次序**与「哪一格」，`x`/`w` 保留用户画的那一笔
    //    （见上面「分栏」那一组里 `x` 判据的注解）—— 与「钉住」一点关系都没有，
    //    **别拿 `w` 当两者的分水岭**（写这条时真踩过：以为不钉住的会被收进栏宽）。
    expect(free.w).toBe(682);
    // 分水岭在**量出来的高**上：不钉住的那一件按**栏里的有效宽**折行（这是它所在那一格的宽）
    expect(free.h).toBe(textHeightPx(wide(), COL_W, 14));
    // 🔴 这一条才是「没收进栏宽」的判据：收进去了就会量出与 free 同一个高
    expect(pinned.h).not.toBe(free.h);
  });

  it('🔴 钉住的件长高**不推别人**（它不在流里）—— 与「所见即所得」正相反', () => {
    const withAuto = flowed(txt(txt(blankModel(), 100, tall(), { pinned: true, autoH: 'content' }), 500, '下面那件'));
    const noAuto = flowed(txt(txt(blankModel(), 100, tall(), { pinned: true }), 500, '下面那件'));
    const [a1, b1] = reflow(withAuto, { hug: true }).elements;
    const [, b2] = reflow(noAuto, { hug: true }).elements;
    expect(a1.h).toBe(textHeightPx(tall(), 682, 14)); // 钉住那件自己长到内容高
    expect(b1.y).toBe(b2.y); // 下面那件**一个像素都没往下走**
  });
});
/* ------------- 框的宽 / 高两档自动尺寸（`autoW` / `autoH`） ------------- */

describe('框的宽高两档自动尺寸', () => {
  const txt = (m: ICanvasDocModel, text: string, seed: Record<string, unknown> = {}) =>
    addEl(m, newElement('text', 0, 100, 400, { w: 682, h: 40, text, ...seed } as never));
  const one = (m: ICanvasDocModel) => reflow(m, { hug: true }).elements[0];
  /** 这一页的**版心底**（「撑满剩余」撑到哪儿为止就是它 —— 用函数算，不写死 1011 那种数）。 */
  const bottomOf = (m: ICanvasDocModel) => {
    const g = contentGeometryOf(m, 0);
    return g.margin.top + g.contentH;
  };

  it('🔴 面板那颗钮的亮 / 灰，判据与**真正那两个算式**逐条对齐', () => {
    // 这一条是防「亮着点不动」的闸：置灰判的是**这一件量得出来没有**，不是「哪一型」。
    const T = (text: string) => newElement('text', 0, 0, 0, { w: 300, h: 40, text } as never);
    // ① 纯文字：两轴都量得出
    expect(autoSizeAxesOf(T('一二三'))).toEqual({ w: true, h: true });
    // ② **一个字都没有**（`<b></b>` 那种屏幕上也一个字没有的）：两轴都量不出
    expect(autoSizeAxesOf(T(''))).toEqual({ w: false, h: false });
    expect(autoSizeAxesOf(T('<b></b>'))).toEqual({ w: false, h: false });
    // ③ 别的型：图 / 形状两轴都说不出「内容」
    expect(autoSizeAxesOf(newElement('image', 0, 0, 0, { w: 300, h: 40, src: 'x' } as never))).toEqual({ w: false, h: false });
    // ④ **表格**：高一直量得出；**宽**（2026-10-11 开放，用户口径「宽度的适应内容要开放，
    //    其实是适应表格的宽度」）要**格里有东西**才量得出 —— 一张全空的表按下去只会收成 0 宽
    //    （与空文字件两轴都量不出同一条）。⚠️ `newElement('table')` 插出来就是**空的 2×2**。
    expect(autoSizeAxesOf(newElement('table', 0, 0, 0, { w: 300, h: 40 } as never))).toEqual({ w: false, h: true });
    const filled = {
      ...(newElement('table', 0, 0, 0, { w: 300, h: 40 } as never) as ICanvasTableEl),
      grid: [[{ children: [newElement('text', 0, 0, 0, { w: 100, h: 24, text: '甲' } as never)] } as never]],
    };
    expect(autoSizeAxesOf(filled)).toEqual({ w: true, h: true });

    // 🔴 **拿真算式复核**（上面那几条是手抄的期望，这一条把它们钉在算式上）：
    for (const el of [T('一二三'), T(''), T('<b></b>')]) {
      const a = autoSizeAxesOf(el);
      expect([el, a.w]).toEqual([el, autoWidthOf(el as never, el.w) !== null]);
      expect([el, a.h]).toEqual([el, hugHeightOf(el, el.w) !== null]);
    }
  });

  it('🔴 `autoH` 是**正好**：内容短 ⇒ 框收到内容高（**能缩**，与「只长不缩」正相反）', () => {
    // 阳性：`h` 从 300 收到一行高
    expect(one(flowed(txt(blankModel(), '一句话', { h: 300, autoH: 'content' }))).h).toBe(textHeightPx('一句话', 682, 14));
    // 阴性对照：同一件、同一个高，**没开** `autoH` ⇒ 300 一格不动（上一组那条「只长不缩」）
    expect(one(flowed(txt(blankModel(), '一句话', { h: 300 }))).h).toBe(300);
  });

  it('🔴 `autoW` 把框宽收到**贴着最宽那一行**（5 个全角 × 14px = 70，再留 2px 余量）', () => {
    expect(one(flowed(txt(blankModel(), '一二三四五', { autoW: 'content' }))).w).toBe(72);
    // 阴性对照：没开 `autoW` ⇒ 宽原样（682 是这一件自己写的那个数）
    expect(one(flowed(txt(blankModel(), '一二三四五'))).w).toBe(682);
  });

  it('🔴 `autoW` 算出来的宽**不被任何一档覆盖**（阳性 / 阴性一对）', () => {
    // 页面恒自由 ⇒ 页面这一层本来就不改 `w`（旧叙事是「撑满档豁免 `autoW` 的件」，
    // 那一档 2026-10-12 退役了）。留这一条守的是**两档的分界**：`autoW` 算多宽就是多宽，
    // 没开的那件就是它自己写的那个数。
    // 阳性：自己算出来的宽 72，`x` 还是用户画的 100
    expect(one(flowed(txt(blankModel(), '一二三四五', { autoW: 'content' })))).toMatchObject({ x: 100, w: 72 });
    // 阴性对照：同一件没开 `autoW` ⇒ 宽原样 682（这条只认那一位）
    expect(one(flowed(txt(blankModel(), '一二三四五')))).toMatchObject({ x: 100, w: 682 });
  });

  it('宽与高**同开**时，高按**最终那个宽**量（顺序：先定宽、再量高）', () => {
    const el = one(flowed(txt(blankModel(), '一二三四五', { autoW: 'content', autoH: 'content' })));
    expect(el).toMatchObject({ w: 72, h: textHeightPx('一二三四五', 72, 14) });
    // ⚠️ 这条**今天量不出差别**（`+2` 的余量比最窄的字 —— 半个全角 7px —— 还小 ⇒ 折行数不变
    //    ⇒ 高也一样）。写下来是**防顺序写反**：`w` 写了自动宽、`h` 却按旧宽量的那一版，
    //    在窄框（`w0` 小于自动宽那一档，即只有那个 `+2`）上会悄悄差一行。
  });

  it('🔴 **没开「自动纵排」的页面也算**（`reflow` 整段不跑，自适应得自己补一趟）', () => {
    // 面板清空 W/H 那一刻若不算，用户看到的是「清空了没反应」—— 而页面上什么都不报
    const out = reflow(txt(blankModel({ paper: 'A4' }), '一句话', { h: 300, autoW: 'content', autoH: 'content' }), { hug: true });
    expect(out.elements[0]).toMatchObject({ y: 400, x: 100, w: 44, h: 21 }); // 3 个全角 = 42 + 2；一行高
    // 阴性对照：不传 `hug`（载入 / 迁移那些调用方）⇒ 一个数都不动
    expect(reflow(txt(blankModel({ paper: 'A4' }), '一句话', { h: 300, autoW: 'content', autoH: 'content' })).elements[0]).toMatchObject({
      x: 100,
      w: 682,
      h: 300,
    });
  });

  it('幂等：连跑两趟**逐位相同**（自适应也算成投影，不是「记住上一次的数」）', () => {
    const m = flowed(txt(blankModel(), '一二三四五', { w: 200, autoW: 'content', autoH: 'content' }));
    const once = reflow(m, { hug: true });
    expect(reflow(once, { hug: true }).elements[0]).toEqual(once.elements[0]);
  });

  /* ------------------------- 「撑满剩余」 -------------------------
     与「适应内容」**同一颗钮的另一个档**（用户口径：宽高各两档、两个概念就叫这两个）。
     **宽（用户口径 2026-10-10）**：「撑满剩余就是撑满**当前页剩余的空白区**，不是撑满整页的
     宽和高」＋「**碰到旁边元素就停**」⇒ 保持自己那个 `x`，往右吃到**右边第一个挡路的件**，
     没有才吃到版心右缘。
     **高（用户口径 2026-10-11，这一轮改的）**：「**宽高 的撑 满不能挤掉右侧或下方**」，
     追问两轮钉死「两个方向都会挤」「**碰到件就停（两轴对称）**」⇒ 从自己的顶往下吃到
     **下边第一个挡路的件**的上缘，没有才吃到版心底。**两轴同一份算式**（`fillSpanOf`），
     两条路（开 / 没开自动纵排）同一把尺子。
     ⚠️ 这一档 2026-10-10 那版「高＝顶到底铺满整幅」当场把下面那件顶到下一页 —— 见文档 §第六十八轮。 */

  it('🔴 「撑满剩余」（宽）＝**保持自己的 `x`**，吃到**版心右缘**（阳性 / 阴性一对）', () => {
    // 这一件自己写在 x=100（版心左缘是 56）⇒ 撑满**不把它拽到左缘**，只把右边铺到 738。
    // ⚠️ 这一页是**排布「自由」**（`layout: 'stack'`，识别导入那种「一件都不许横move」的页）：
    //    2026-10-11 之前这里写的是 `align: 'start'`，而那时它蹭的正是「一格不动」那条近路 ——
    //    拆开之后「x 保持原样」这件事归自由档（见本文件顶上那两条）。
    const leftAligned = (seed: Record<string, unknown>) => {
      const m = setSetup(txt(blankModel(), '一句话', seed), { paper: 'A4', flow: true, layout: 'stack' });
      const out = reflow(m, { hug: true }).elements[0];
      return { x: out.x, w: out.w };
    };
    // 阳性：撑满剩余 ⇒ x 原样 100、宽 = 版心右缘 738 − 100
    expect(leftAligned({ autoW: 'fill' })).toEqual({ x: 100, w: 638 });
    // 阴性对照：同一件、同一页，只把那一档去掉 ⇒ `x`/`w` 原样（100 / 682 是它自己写的）
    expect(leftAligned({})).toEqual({ x: 100, w: 682 });
  });

  it('🔴 「撑满剩余」（宽）**碰到旁边元素就停**（右边那件挡在 300 ⇒ 吃到 300 为止）', () => {
    // 两件**并排**（`sameRow`：纵向压得上、横向挨着）⇒ 左边那件的「剩余」到右边那件的左缘为止。
    // ⚠️ 必须**开着「自动纵排」**（`flowed`）：不开那一趟 `reflow` 整段不跑，这件一个数都不动
    //    —— 那就成了一条自证的假阳性（「没开自动纵排」那条路另有自己的用例，见本组末尾）。
    const pair = (y2: number) => {
      let m = txt(blankModel(), '一句话', { y: 400, h: 40, w: 200, autoW: 'fill' });
      m = addEl(m, newElement('text', 0, 300, y2, { w: 200, h: 40, text: '右边那件' } as never));
      return reflow(flowed(m), { hug: true }).elements[0];
    };
    expect(pair(400)).toMatchObject({ x: 100, w: 200 }); // 100 → 300（右边那件的左缘）
    // 🔴 2026-10-16 新口径：右边那件挪到 y=600 **也**在同一行了 —— 它横向不叠、
    //    上面又空着 ⇒ 自己升到 y=400（「只要上面的空间并且能放下就要上去」）⇒ 照旧挡在 300。
    //    老口径那句「纵向压不上 ⇒ 不挡路」到这儿就作废了（「压不上」这件事本身没了）。
    expect(pair(600)).toMatchObject({ x: 100, w: 200 });
  });

  it('🔴 「撑满剩余」（宽）**自己窄、要长出去够到邻居**：吃到邻居左缘，关系不散（幂等）', () => {
    // 真机的形状：并排两件、左边那件只有 200 宽、邻居在 398 ⇒ 它得**长出去**才够得着。
    // ⚠️ 这一条补的是上面那条的空子：那条里两件**本来就挨着**（`hOverlap === 0`），量的是
    //    「不吃过头」；从来没量过「长到邻居跟前之后，并排关系还在不在」—— 而 `sameRow` 判的
    //    正是「横向不许叠、挨着或分开」，长过头一步就把这一行自己拆散了（拆散 ⇒ 右边再没有
    //    挡路的 ⇒ 一口吃到版心右缘，屏幕上就是「一按铺满整幅，邻居还被顶到下一行」）。
    const pair = () => {
      let m = txt(blankModel(), '一句话', { x: 56, y: 400, w: 200, autoW: 'fill' });
      m = addEl(m, newElement('text', 0, 398, 400, { w: 200, h: 40, text: '右边那件' } as never));
      return reflow(flowed(m), { hug: true }).elements;
    };
    const once = pair();
    expect(once[0]).toMatchObject({ x: 56, w: 342 }); // 56 → 398（邻居左缘）
    expect(once[1]).toMatchObject({ x: 398, y: once[0].y }); // 邻居还被排在同一行（没被顶到下一段）
    // 幂等：屏幕上每改一处都会拿排完的那一版**再排一遍** ⇒ 一个数都不许动
    const again = reflow(setSetup({ ...blankModel(), elements: once }, { paper: 'A4', flow: true }), { hug: true }).elements;
    expect(again[0]).toMatchObject({ x: 56, w: 342 });
    expect(again[1]).toMatchObject({ x: 398, y: once[0].y });
  });

  it('🔴 「撑满剩余」（宽）在**分栏**里与**单栏**同一套：保持自己的 `x`，只把右边铺到这一栏的右缘', () => {
    // 用户口径 2026-10-12：「分栏要和单栏一样的逻辑…不要有特殊处理，分栏后里面的组件需要保持
    // 和单栏那样」。同一件（`x = 60`、`w = 200`）、同一个 setup，**只改 `cols`**，两条一起量。
    const fillAt = (cols?: number) =>
      one(
        setSetup(txt(blankModel(), '一句话', { y: 400, x: 60, w: 200, autoW: 'fill' }), {
          paper: 'A4',
          flow: true,
          ...(cols ? { cols } : {}),
        }),
      );
    // 单栏：版心右缘 738 ⇒ 60 起到 738 为止
    expect(fillAt()).toMatchObject({ x: 60, w: 738 - 60 });
    // 分栏：**同一个 `x`**，只是「那一格」换成第 1 栏（右缘 56 + 329）
    // 🔴 从前这里是 `{ x: 56, w: 329 }` —— 被 `fillShift` 的分栏那一支**拽到栏左缘**，
    //    而单栏页上同一件是不动的（`x = 60`）。那一档 2026-10-12 整个拿掉。
    expect(fillAt(2)).toMatchObject({ x: 60, w: 56 + COL_W - 60 });
    // 阴性对照：两边的 `x` **逐位相同**，差出来的只有「格」那一截（682 − 329）
    expect(fillAt(2).x).toBe(fillAt().x);
    expect(fillAt().w - fillAt(2).w).toBe(682 - COL_W);
  });
  it('🔴 「撑满剩余」在同一栏里保持自己的 `x`；只有**溢出**到下一栏才挪过去（往左拖过栏界不再被弹回去）', () => {
    // 用户口径 2026-10-12（「分栏后移动位置和缩放都不正常」那一族）：页面恒自由 ⇒ `x` 归用户。
    // 🔴 拿游标那一栏去夹（`cellLeft`），症状就是**把件往左拖过栏界时被弹回栏的左缘** ——
    //    与单栏页上「撑满剩余的件被弹到版心左缘」是同一个 bug。
    // ⚠️ 2026-10-17 补：**溢出**（自己那一栏在游标左边）是另一回事 —— 不挪过去就是两栏叠字
    //    （用户报的「整理后有重叠」）。所以下面分两种情形钉死。
    let m = coled();
    // 甲：比一整栏还高 ⇒ 排完它，游标已经走到**第 2 栏**；乙画在第 1 栏 ⇒ 溢出，挪到第 2 栏左缘
    m = el(m, 'text', 56, 100, 200, 1200, { text: '甲', autoW: 'manual', autoH: 'manual' });
    m = el(m, 'text', 60, 2000, 200, 40, { text: '乙', autoW: 'fill', autoH: 'manual' });
    const b = reflow(m).elements[1];
    // 乙整行挪进第 2 栏：`x` 贴栏左缘（`rowShift` 是整行挪，行内相对位置保留），
    // 「撑满剩余」跟着挪过来的 `x` 铺到这一栏右缘（整栏宽）。
    expect(b).toMatchObject({ x: COL2_X, w: COL_W });

    // 阴性对照：甲不高、游标仍停在第 1 栏 ⇒ 乙留在自己的 `x = 60` 上，不被拽到栏左缘
    let m2 = coled();
    m2 = el(m2, 'text', 56, 100, 200, 200, { text: '甲', autoW: 'manual', autoH: 'manual' });
    m2 = el(m2, 'text', 60, 400, 200, 40, { text: '乙', autoW: 'fill', autoH: 'manual' });
    expect(reflow(m2).elements[1]).toMatchObject({ x: 60, w: 56 + COL_W - 60 });
  });

  it('🔴 「撑满剩余」（宽）**不认「适应内容」那条豁免**（两档的分界）', () => {
    // 同一颗钮的两档：适应内容贴着字（72），撑满剩余从自己那儿铺到版心右缘（738 − 100）
    expect(one(flowed(txt(blankModel(), '一二三四五', { autoW: 'content' }))).w).toBe(72);
    expect(one(flowed(txt(blankModel(), '一二三四五', { autoW: 'fill' }))).w).toBe(638);
  });

  it('🔴 「撑满剩余」（高）**下边一个件都没有 ⇒ 一撑到版心底**（阳性 / 阴性一对）', () => {
    const m = txt(blankModel(), '一句话', { h: 300 });
    const bottom = bottomOf(flowed(m));
    // 阳性：从落点（版心顶 56）一路撑到版心底（**没有挡路的件**时才走这一支）
    const filled = one(flowed(txt(blankModel(), '一句话', { h: 300, autoH: 'fill' })));
    expect(filled).toMatchObject({ y: 56, h: bottom - 56 });
    // 阴性对照：同一件、同一个高，没开那一档 ⇒ 300 一格不动
    expect(one(flowed(txt(blankModel(), '一句话', { h: 300 }))).h).toBe(300);
  });

  it('🔴 「撑满剩余」（高）**吃到下边那件为止**：垫在后面的件不再被顶到下一页', () => {
    // 用户口径 2026-10-11：「宽高 的撑 满不能挤掉右侧或下方」⇒ 追问钉死「碰到件就停（两轴对称）」。
    // ⚠️ 这一条从前钉的是**相反**的脾气（撑满整幅 ⇒ 后面那件在版心底下装不下、被顶到第 2 页）——
    //    那正是用户说的「挤掉下方」。改口径的经过见文档 §第六十八轮。
    let m = flowed(txt(blankModel(), '甲乙', { h: 60, autoH: 'fill' }));
    m = addEl(m, newElement('text', 0, 100, 900, { w: 682, h: 40, text: '后面那件' } as never));
    const out = reflow(m, { hug: true }).elements;
    // 后面那件就排在这一件的下边（差一个段间距）⇒「剩余」到它的上缘为止 ⇒ 这一档**没事可做**
    expect(out[0]).toMatchObject({ page: 0, y: 56, h: 60 });
    expect(out[1]).toMatchObject({ page: 0, y: 56 + 60 + DEFAULT_FLOW_GAP });
    // ⚠️ 与「版心底」那条的分界就在这儿：**下面没件**时才铺到版心底（上面那条阳性用例）
    expect(out[0].h).toBeLessThan(bottomOf(m) - 56);
  });

  it('🔴 「撑满剩余」（高）**让开钉住的件**（它不进排版器 ⇒ 撑过去就是当场盖掉它）', () => {
    // 钉住的件不参与纵排（`inFlow` 为假）⇒ 它自己的坐标就是屏幕上那个位置，排版器不会替这一件
    // 让路 ⇒ 只能由「撑满」自己让（`PackFrame.fixed` / 尾趟那份 `others`）。
    // ⚠️ 量的是**钉住件与这一件的落点**压不压得上：窄件（100..300）落在版心顶 56。
    const mk = (pinnedX: number) => {
      let m = setSetup(txt(blankModel(), '一句话', { x: 100, y: 400, w: 200, h: 60, autoH: 'fill' }), {
        paper: 'A4',
        flow: true,
        align: 'start',
      });
      m = addEl(m, newElement('text', 0, pinnedX, 500, { w: 100, h: 200, text: '钉住的', pinned: true } as never));
      return m;
    };
    // 阳性：钉住那件在它正下方（150..250 与 100..300 横向叠得上）⇒ 停在它上缘 500，再让出段间距
    expect(one(mk(150))).toMatchObject({ y: 56, h: 500 - DEFAULT_FLOW_GAP - 56 });
    // 阴性对照：**横向压不上**的不算挡路（挪到右边 400..500）⇒ 照旧铺到版心底
    expect(one(mk(400))).toMatchObject({ y: 56, h: bottomOf(mk(400)) - 56 });
  });

  it('🔴 「撑满剩余」（宽）也**让开钉住的件**（同一份名单，另一轴）', () => {
    // 「碰到件就停」两轴对称。⚠️ 宽这一轴量的是**纵向压得上**：这一件排到版心顶（56..96）。
    const mk = (pinnedY: number) => {
      let m = flowed(txt(blankModel(), '一句话', { y: 400, h: 40, w: 100, autoW: 'fill' }));
      m = addEl(m, newElement('text', 0, 300, pinnedY, { w: 100, h: 40, text: '钉住的', pinned: true } as never));
      return one(m);
    };
    expect(mk(60)).toMatchObject({ x: 100, w: 300 - 100 }); // 同一条带上 ⇒ 吃到它左缘
    // 阴性对照：**纵向压不上**的钉住件不算挡路（挪到版心底下）⇒ 照旧吃到版心右缘 738
    expect(mk(600)).toMatchObject({ x: 100, w: 56 + 682 - 100 });
  });

  it('🔴 上面压了东西时：**装不下就整件进下一页**，在那儿再撑满整幅（且永远不比内容矮）', () => {
    // 上面一件 900 高 ⇒ 这件落在 966、而它的内容高比剩下的 101 还高
    // （`.blk` 是 `overflow:hidden` ⇒ 按「剩余」来就是**当场裁字**）⇒ 它整件进第 2 页，
    // 在第 2 页上撑满整幅。
    const long = '甲乙丙丁戊己庚辛壬癸'.repeat(30); // 300 字 ⇒ 682 宽下 7 行
    let m = flowed(at(blankModel(), 100, 900));
    m = at(m, 900, 40, { text: long, autoH: 'fill' });
    const out = reflow(m, { hug: true });
    const first = out.elements.find((e) => e.h === 900)!;
    const second = out.elements.find((e) => e.id !== first.id)!;
    expect(second).toMatchObject({ page: 1, y: 56, h: bottomOf(out) - 56 });
    // **永远不比内容矮**（这条是那行 `Math.max(内容高, 剩余)` 兜着的 —— 见源码那一处的注释）
    const need = hugHeightOf(second, second.w);
    expect(need).not.toBeNull();
    expect(second.h).toBeGreaterThanOrEqual(need ?? 0);
  });

  it('🔴 「撑满剩余」（高）**连一整栏都装不下 ⇒ 封在栏高上**（用户口径：「不能超出版心」）', () => {
    // 第八十九轮。真机现场（用户那份 `未命名-2.ick`）：329×**1482** 的框挂在版心底只有 1011 的页上
    // —— 它的字要 1482 ⇒ 地板赢 ⇒ 框**画到纸外面**。用户口径：「超出溢出了页面，不能超出版心」。
    // 判据分三层：先证明这件字**要**得比一整栏还高（不然下面全是空过），再钉「封在栏高上」，
    // 最后一条阴性对照把**另一种「不够」**分开：装得下的照旧撑到版心底（地板不参与）。
    const long = '甲'.repeat(6000);
    const m = flowed(txt(blankModel(), long, { h: 40, autoH: 'fill' }));
    const out = reflow(m, { hug: true });
    const el = out.elements[0];
    const bottom = bottomOf(out);
    expect(hugHeightOf(el, el.w)!).toBeGreaterThan(bottom - el.y); // 它**要**得比一整栏还高
    expect(el.y + el.h).toBe(bottom); // 封在栏高上：底**正好**落在版心底，一格都不越过去
    // 阴性对照：短文本 ⇒ 地板不参与，撑满整幅（与上一版逐位相同）
    const short = reflow(flowed(txt(blankModel(), '一句话', { h: 40, autoH: 'fill' })), { hug: true });
    expect(short.elements[0].y + short.elements[0].h).toBe(bottomOf(short));
  });

  it('🔴 上一刀**没有**把「装不下就整件进下一页」改掉（两种「不够」是两回事）', () => {
    // 上一条封的是**一整栏**，不是「这一件眼下的剩余」。差的就是这一条：
    // 内容高（143）比剩余（101）高、却装得下一整栏（1011）⇒ 照旧**整件进下一页**、在那儿撑满整幅
    // —— 这一条与上面那条是同一对判据的两头，缺一条就会把「封顶封在剩余上」那种改法当成对的。
    const long = '甲乙丙丁戊己庚辛壬癸'.repeat(30);
    let m = flowed(at(blankModel(), 100, 900));
    m = at(m, 900, 40, { text: long, autoH: 'fill' });
    const out = reflow(m, { hug: true });
    const second = out.elements.find((e) => e.h !== 900)!;
    expect(second.page).toBe(1);
    expect(second.y + second.h).toBe(bottomOf(out)); // 在新的一栏里撑满整幅
  });

  it('🔴 中间那件「撑满高」胀过头 ⇒ 修完**下游照旧拿到字**（用户报的「第 2 个连通没有生效」）', () => {
    // 真机的因果链：中间那件把字全吃进自己那个「长到 1482」的框里 ⇒ 链尾一个字都拿不到，
    // 而 `reflow` 连跑三遍一模一样（**不动点** —— 自己不会好）。封顶之后它只装得下一整栏，
    // 剩下的字自然顺给下游。⚠️ 这里从前要跑**两趟**（分配读的是**上一版**那个 `h`）；
    // 第九十四轮把那一拍追平之后**一趟就是定点**（那一趟的读数与从前「跑两趟」逐位相同）。
    const long = '甲'.repeat(6000);
    let m = flowed();
    m = txt(m, long, { h: 1011, autoH: 'manual' }); // 链首（手动高，永远不长）
    m = txt(m, '乙', { h: 1482, autoH: 'fill' }); // 中间那件：盘上已经胀过一整栏
    m = txt(m, '丙', { h: 329 }); // 链尾
    const [a, b, c] = m.elements.map((e) => e.id);
    m = linkNext(linkNext(m, a, b), b, c);
    const out = reflow(m, { hug: true });
    const mid = out.elements.find((e) => e.id === b)!;
    const tail = out.elements.find((e) => e.id === c)!;
    expect(mid.y + mid.h).toBeLessThanOrEqual(bottomOf(out)); // ① 不再长出纸面
    expect((tail as ICanvasTextEl).text.length).toBeGreaterThan(0); // ② 下游真的拿到字了
    const textsOf = (mm: ICanvasDocModel) => mm.elements.map((e) => (e as ICanvasTextEl).text ?? '');
    expect(textsOf(out).join('')).toBe(`${long}乙丙`); // 阴性对照：整链一个字没丢
    expect(textsOf(reflow(out, { hug: true }))).toEqual(textsOf(out)); // 收敛
  });


  it('幂等：两档都开着连跑两趟**逐位相同**', () => {
    const m = flowed(txt(blankModel(), '一二三四五', { w: 200, h: 30, autoW: 'fill', autoH: 'fill' }));
    const once = reflow(m, { hug: true });
    expect(reflow(once, { hug: true }).elements[0]).toEqual(once.elements[0]);
  });

  it('🔴 **没开「自动纵排」的页面**也算「撑满剩余」：宽保持自己的 `x` 吃到版心右缘、高铺到版心底', () => {
    // 那一趟没有排版器（`reflow` 整段不跑），所以量的是「这一件与版心（及邻居）的关系」
    const m = txt(blankModel({ paper: 'A4' }), '一句话', { y: 400, autoW: 'fill', autoH: 'fill' });
    const g = contentGeometryOf(m, 0);
    expect(reflow(m, { hug: true }).elements[0]).toMatchObject({
      x: 100, // 🔴 **不拽到版心左缘**（用户口径：撑满的是「剩余空白区」，不是整页的宽）
      y: 400, // ⚠️ 高那一档**不动 `y`**（上面还有别的东西，往上挪就压上去了）
      w: g.margin.left + g.contentW - 100, // 版心右缘 − 自己的左缘
      h: Math.round(g.margin.top + g.contentH - 400),
    });
    // 阴性对照：不传 `hug`（载入 / 迁移那些调用方）⇒ 一个数都不动
    expect(reflow(m).elements[0]).toMatchObject({ x: 100, w: 682 });
  });

  it('🔴 **没开「自动纵排」的页面**上「撑满剩余」也**碰到旁边元素就停**（另一把尺子，同一个答案）', () => {
    // 这一趟没有行（`sameRow`）可用 ⇒ 按坐标问：同一页、纵向压得上、在自己右边的最靠左那件。
    let m = txt(blankModel({ paper: 'A4' }), '一句话', { y: 400, h: 40, w: 200, autoW: 'fill' });
    m = addEl(m, newElement('text', 0, 300, 400, { w: 200, h: 40, text: '右边那件' } as never));
    expect(reflow(m, { hug: true }).elements[0]).toMatchObject({ x: 100, w: 200 });
    // 阴性对照：**纵向压不上**的那件不算挡路（挪到下面去）⇒ 照旧吃到版心右缘
    let m2 = txt(blankModel({ paper: 'A4' }), '一句话', { y: 400, h: 40, w: 200, autoW: 'fill' });
    m2 = addEl(m2, newElement('text', 0, 300, 600, { w: 200, h: 40, text: '下面那件' } as never));
    expect(reflow(m2, { hug: true }).elements[0]).toMatchObject({ w: 56 + 682 - 100 });
  });

  it('🔴 **没开「自动纵排」的页面**上，高那一轴**碰到下边的件就停**（与宽同一把尺子）', () => {
    // 用户口径 2026-10-11：「宽高 的撑 满不能挤掉右侧或下方」—— 两轴对称，两条路也对称。
    // ⚠️ 自由摆放没有段间距 ⇒ `keepGap` 是 0（吃到挡路件的上缘为止，不留空）。
    const mk = (blockerX: number) => {
      let m = txt(blankModel({ paper: 'A4' }), '一句话', { y: 400, h: 40, w: 200, autoH: 'fill' });
      m = addEl(m, newElement('text', 0, blockerX, 600, { w: 100, h: 40, text: '下面那件' } as never));
      return m;
    };
    // 阳性：下面那件压得上（100..300 与 100..200 叠着）⇒ 停在它上缘 600
    expect(reflow(mk(100), { hug: true }).elements[0]).toMatchObject({ x: 100, y: 400, h: 600 - 400 });
    // 阴性对照：**横向压不上**的不算挡路（挪到右边 400..500）⇒ 照旧铺到版心底
    expect(reflow(mk(400), { hug: true }).elements[0]).toMatchObject({ x: 100, y: 400, h: bottomOf(mk(400)) - 400 });
    // 幂等：定点就落在挡路件的上缘上，再跑一趟逐位相同
    const once = reflow(mk(100), { hug: true });
    expect(reflow(once, { hug: true }).elements[0]).toEqual(once.elements[0]);
  });
});

/* 🔴 分配（`distributeChains`）读的那份几何，与这一趟**解出来**的那份，必须同一趟对上 ——
 *  对不上就是「慢一拍」：屏幕上框已经是新的了，框里的字还是按旧的分的。
 *  用户口径 2026-10-12：「拖动改变文字组件宽高后，再点撑满剩余里面的文本没有实时更新，
 *  同理，**只要改变容器大小或更新内容都要实时反馈效果**」。                                          */
describe('🔴 分配与几何**同一趟到位**（不再慢一拍）', () => {
  // ⚠️ 要**长到即使在栏宽下也装不下**：装得下时链首把字全吃下、链尾恒空
  //    ⇒ 那时「按旧宽分」与「按新宽分」看不出差别（判据就白了）。
  const LONG = '甲'.repeat(3000);
  const txt = (m: ICanvasDocModel, x: number, y: number, w: number, h: number, seed: Record<string, unknown> = {}) =>
    el(m, 'text', x, y, w, h, seed);
  /** 2 栏页上一对连通的文字件：链首 `autoH: 'fill'`（高由尾趟给），链尾接住剩下的字。
   *  ⚠️ 链首的 `w` 写 200（＝**拖窄过**的那一件：模型里存的就是这个数），`autoW` 决定它算不算数。
   *  ⚠️ **两件摆在两个栏的位置上**（56 / 400，与用户那份 `未命名-2.ick` 同一个摆法）：
   *     摆在同一个 `x` 上时链尾正好压在链首底下 ⇒ 链首的「撑满高」量出来就是它自己的高
   *     （**不动点**，撑不出新东西来 —— 那是另一条口径，不是这一条要测的）。 */
  function pair(headW: number, headSeed: Record<string, unknown>, tailSeed: Record<string, unknown> = {}) {
    let m = coled();
    m = txt(m, 56, 56, headW, 300, { text: LONG, autoH: 'fill', ...headSeed });
    // 🔴 链尾**钉住**在第 2 栏（2026-10-17 起多栏页的内容会**流动**：不钉住的话，第 1 栏还有空位时
    //    它会被整行挪进第 1 栏、落到链首下面 —— 链首的「撑满高」就被它挡住，这一条测的
    //    「同一趟到位」于是变成「看初始高多少」。钉住 = 固定在它画的那一栏里，只当**块**用。
    m = txt(m, 400, 56, 240, 300, { text: '', pinned: true, ...tailSeed });
    const [a, b] = m.elements.map((e) => e.id);
    return linkNext(m, a, b);
  }
  /** 只看「哪一件拿了多少字」与「解出来的几何」（id 每次都是新的，逐位比不了） */
  const shape = (m: ICanvasDocModel) =>
    m.elements.map((e) => [e.w, e.h, (e as ICanvasTextEl).text.length, (e as ICanvasTextEl).tailCut === true]);
  /** 这一页文字件的**有效宽**（分栏 ⇒ 栏宽）—— 与 `reflow` 内部那个 `effColWOf` 同一个数 */
  const colWOf = (m: ICanvasDocModel) => (p: number) => columnsOf(setupOfPage(m, p))?.colW ?? contentGeometryOf(m, p).contentW;
  const colW = (m: ICanvasDocModel) => colWOf(m)(0);

  it('🔴 **「拖窄过」再点回「宽＝撑满剩余」，与「从来没拖过」逐件同结果**（用户报的那一下）', () => {
    // 两份模型的**差别只在来路**：一份一上来就是「宽＝撑满剩余」，另一份被拖窄过（模型里存着 200）、
    // 之后用户又点了那颗钮 ⇒ 几何最后是同一个。**分出来的字也必须逐件相同。**
    // 慢一拍那一版（改前）：后者的链首按模型里那 200 分字 ⇒ 字被切短、多出来的全塞给链尾。
    const clean = reflow(pair(200, { autoW: 'fill' }), { hug: true });
    let dragged = reflow(pair(200, { autoW: 'manual' }), { hug: true }); // 拖窄之后松手那一趟
    dragged = reflow(updateEl(dragged, dragged.elements[0].id, { autoW: 'fill' } as never), { hug: true });
    expect(shape(dragged)).toEqual(shape(clean));
    // 🔴 正面判据：**这一份的输出自己就是分配的定点** —— 拿它**解出来的**几何再分一次，
    //    `distributeChains` 必须返回**同一个对象**（返回新对象 ＝ 分配读的不是这一份的几何）。
    expect(distributeChains(dragged, colWOf(dragged))).toBe(dragged);
    // 链首真的拿到了「栏宽那一份字」：比拖窄时多（阴性对照：不是「什么都不分」）
    const narrow = reflow(pair(200, { autoW: 'manual' }), { hug: true });
    expect((dragged.elements[0] as ICanvasTextEl).text.length)
      .toBeGreaterThan((narrow.elements[0] as ICanvasTextEl).text.length);
  });

  it('🔴 同理**高**那一轴：拖矮过再点「高＝撑满剩余」⇒ 那一趟就按解出来的高分字', () => {
    const clean = reflow(pair(240, { autoW: 'manual', autoH: 'fill', h: 900 }), { hug: true });
    let dragged = reflow(pair(240, { autoW: 'manual', autoH: 'manual', h: 120 }), { hug: true });
    dragged = reflow(updateEl(dragged, dragged.elements[0].id, { autoH: 'fill' } as never), { hug: true });
    // 两份只差来路 ⇒ 几何与字都该逐件相同（拖矮留下的那个 120 不许再影响分配）
    expect(shape(dragged)).toEqual(shape(clean));
    expect(distributeChains(dragged, colWOf(dragged))).toBe(dragged);
  });

  it('🔴 同理**容器**变了（2 栏 → 1 栏）：那一趟就按新的有效宽分字', () => {
    const m = reflow(pair(200, { autoW: 'fill' }), { hug: true });
    const wide = reflow({ ...m, setup: { ...m.setup, cols: undefined } } as never, { hug: true });
    expect(distributeChains(wide, colWOf(wide))).toBe(wide); // 输出即定点
    // 栏宽变了 ⇒ 链首那一份字跟着变（阴性对照：两栏宽不一样，字也不该一样）
    expect(colW(wide)).not.toBe(colW(m));
    expect(shape(wide)).not.toEqual(shape(m));
  });

  it('🔴 同理**收笔那一下**（内容变了）：整个流水线一趟就是定点', () => {
    // 打字那一趟带 `editing`（编辑中的那一件**不按框高切**，见 `distributeChains` 那一支），
    // 收笔（`closeText` 不带 `editing`）才切 ⇒ 那一下必须**一趟到位**（改前要两趟）。
    // ⚠️ 打字要**照编辑器的样子**敲：就地编辑框里是**这一件自己那一段**，敲一个字＝那一段末尾多一个字
    //    （改前这条路上「按旧高分字」表现为「敲进去的字当场没地方去」）。
    let m = reflow(pair(200, { autoW: 'fill', autoH: 'fill' }), { hug: true });
    const head = m.elements[0].id;
    const head0 = (m.elements[0] as ICanvasTextEl).text; // 敲之前，链首那一段
    const tail0 = (m.elements[1] as ICanvasTextEl).text;
    const typed = reflow(updateEl(m, head, { text: `${head0}乙` } as never), { hug: true, editing: head });
    const out = reflow(typed, { hug: true }); // 收笔
    expect(distributeChains(out, colWOf(out))).toBe(out); // 输出即定点（＝一趟到位）
    expect(reflow(out, { hug: true })).toBe(out); // 再来一趟**同一个对象**（撤消栈不多步 / 不白重画）
    // 链首本来就装满了 ⇒ 敲进去的那个字**流到下一件的开头**（那个字没丢，次序也没变）
    expect(out.elements.map((e) => (e as ICanvasTextEl).text).join('')).toBe(`${head0}乙${tail0}`);
    expect((out.elements[1] as ICanvasTextEl).text.startsWith('乙')).toBe(true);
  });

  it('⚠️ 已知遗留（**退回闸**）：两把尺子对不上的那一档 ⇒ 不多追（每趟只排一趟，与改前同速）', () => {
    // 根因**不在链上**：`linesOfPlain` 按 `ceil(已用 / 每行能装几个全角)` 数行 —— 一行能装**小数个**
    // 全角（A4 双栏 329 / 14 = 23.5）；而 `splitTextAtHeight` 是**逐字**折行（一行只装 23 个）。
    // 于是「高」总比「切出来那一段要的高」**少一点**，文越长差得越多（实测 1000 字差 11、
    // 2806 字差 46 字 ≈ 2 行）。一旦「这件的高**由内容给**」又要「按高把字分给下游」，
    // 两边就互相追 —— 每趟再吐一行给下游，**没有定点**。
    // ⚠️ 这一档**在界面里够不着**（打字只动这一件自己那一段，不会把整链原文塞进一件）——
    //    这一条钉的是 `reflow` 里那道闸：认不出定点就**原样退回那一趟**（＝改前的行为、
    //    改前那样的速度），绝不「多追几趟把它推得更快」。改尺子要动**所有老 `.ick`** 的框高与切点
    //    （本仓吃过那个 1px 的亏），本轮不修。
    let m = reflow(pair(200, { autoW: 'fill', autoH: 'content' }), { hug: true });
    const head = m.elements[0].id;
    const tail0 = (m.elements[1] as ICanvasTextEl).text;
    // ⚠️ 输入是**造**的：整链原文一次塞进链首（`autoH:'content'` 那一对的自指状态）
    m = reflow(updateEl(m, head, { text: LONG } as never), { hug: true, editing: head });
    // 🔴 闸的判据：这一趟交出来的，必须**正是「按输入那个高切得下的一整段」** —— 也就是**只排了一趟**
    //    （改前那一趟的数）。认不出定点就原样退回它，绝不拿追完那一趟去顶。
    const inHead = m.elements[0] as ICanvasTextEl;
    const fitsAtInput = splitTextAtHeight(
      `${LONG}${tail0}`,
      inHead.w,
      I_CANVAS_FONT_PX[inHead.tier],
      inHead.h,
      {},
    ).head.length;
    const out = reflow(m, { hug: true });
    expect(distributeChains(out, colWOf(out))).not.toBe(out); // 这一档本来就没有定点（改前也没有）
    expect(out.elements.map((e) => (e as ICanvasTextEl).text).join('')).toBe(`${LONG}${tail0}`); // 字一个不丢
    expect((out.elements[0] as ICanvasTextEl).text.length).toBe(fitsAtInput);
    // 而且它**确实在漂**（阳性对照：这一档不是「本来就稳」，否则上面那条判据白给）
    const hold = (mm: ICanvasDocModel) => (mm.elements[0] as ICanvasTextEl).text.length;
    let chased = out;
    for (let i = 0; i < 8; i += 1) chased = reflow(chased, { hug: true });
    expect(hold(chased)).toBeLessThan(hold(out));
  });

  it('阴性对照：**不带 `hug`** 的调用一个字节都不分配（载入 / 迁移 / 只改坐标那条路）', () => {
    const m = pair(200, { autoW: 'fill' });
    expect(reflow(m).elements.map((e) => (e as ICanvasTextEl).text)).toEqual([LONG, '']);
    expect(reflow(m).elements.map((e) => (e as ICanvasTextEl).text)).toEqual(reflow(m, { split: true }).elements.map((e) => (e as ICanvasTextEl).text));
  });

  it('阴性对照：**没连通**的件 ⇒ 那一趟什么都不动（还是**同一个对象**）', () => {
    let m = coled();
    m = txt(m, 56, 56, 200, 300, { text: LONG, autoW: 'fill', autoH: 'fill' });
    m = txt(m, 400, 56, 240, 300, { text: '乙' });
    const once = reflow(m, { hug: true });
    expect(reflow(once, { hug: true })).toBe(once); // 「没变就返回同一个对象」照旧（撤销栈不多步 / 不白重画）
    expect(once.elements.map((e) => (e as ICanvasTextEl).text)).toEqual([LONG, '乙']);
  });

  it('阴性对照：**孤件**的自动尺寸照旧（追这一拍不碰没有链的件）', () => {
    const m = txt(coled(), 56, 56, 200, 300, { text: '一二三四五', autoW: 'fill', autoH: 'fill' });
    const out = reflow(m, { hug: true });
    expect(out.elements[0].w).toBe(colW(m)); // 宽＝栏宽
    expect((out.elements[0] as ICanvasTextEl).text).toBe('一二三四五');
    expect(reflow(out, { hug: true })).toBe(out);
  });
});

describe('每页各自的纸（流按**每一页自己的**版心排）', () => {
  it('🔴 第 2 页换成 A3 ⇒ 内容按第 2 页的版心排（页数因此和三页 A4 不同）', () => {
    const build = (m: ICanvasDocModel) => {
      m = at(m, 100, 600);
      m = at(m, 900, 600);
      m = at(m, 1700, 600);
      return m;
    };
    const uniform = reflow(build(setPages(flowed(), 3)));
    expect(uniform.elements.map((e) => e.page)).toEqual([0, 1, 2]); // 都是 A4：一页一件
    // ⚠️ 先把它做成多页：`setPageSetup` 对「只有 1 页」的模型会夹回第 1 页（那是整份默认）
    const mixed = reflow(build(setPageSetup(setPages(flowed(), 3), 1, { paper: 'A3' })));
    expect(mixed.elements.map((e) => e.page)).toEqual([0, 1, 1]); // 第 2 页 A3：两件塞得下
  });
});

describe('表格：格内流 + 整块搬走（「不拆题」）', () => {
  const tableAt = (m: ICanvasDocModel, y: number, kids: [number, number][]) => {
    const cells = kids.map(([cy, h]) => newElement('text', 0, 0, cy, { w: 380, h, text: `${cy}` } as never));
    return addEl(
      m,
      newElement('table', 0, 100, y, { w: 400, h: 40, cols: 1, grid: [[{ children: cells, pad: 0 }]] } as never),
    );
  };

  it('格里的件**依次往下排**（从那一格的 0 起，坐标相对那一格）', () => {
    const m = reflow(flowed(tableAt(blankModel(), 400, [[0, 40], [200, 40]])));
    const kids = cellOf(m.elements[0] as ICanvasTableEl).children;
    expect(kids[0].y).toBe(0);
    expect(kids[1].y).toBe(40 + DEFAULT_FLOW_GAP);
  });

  it('🔴 表高**先撑高**到装得下（「不拆题」那条梯子的第一级）', () => {
    const m = reflow(flowed(tableAt(blankModel(), 400, [[0, 40], [200, 40]])));
    expect(m.elements[0].h).toBeGreaterThanOrEqual(40 + DEFAULT_FLOW_GAP + 40);
  });

  it('🔴 表高**只增不减**（用户手动拉高过就尊重它）', () => {
    let m = flowed(tableAt(blankModel(), 400, [[0, 20]]));
    m = { ...m, elements: [{ ...m.elements[0], h: 300 } as never] };
    expect(reflow(m).elements[0].h).toBe(300);
  });

  it(`🔴 **整块搬走**：表在页尾装不下时，整张去下一页（格里那几件一件都不留下）`, () => {
    let m = flowed();
    m = at(m, 100, 900); // 先占掉大半页
    m = tableAt(m, 1000, [[0, 60], [80, 60]]); // 表自己 ~130 高，放不下了
    const out = reflow(m);
    const tbl = out.elements.find((e) => e.kind === 'table')!;
    expect(tbl.page).toBe(1);
    // 格里的件**没有** page 的概念（它们在格里）——判据就是整张表过去了
    expect(cellOf(tbl as ICanvasTableEl).children).toHaveLength(2);
  });
});

describe('🔴 跨页拆表（`opts.split`）—— 用户口径 2026-10-11「让表格真能跨页」', () => {
  /** 一列 `rows` 行、每行一个 100 高的文字件（`pad: 0` ⇒ 行高恒 = 100）。A4 版心高 1011。 */
  const tall = (m: ICanvasDocModel, rows: number, seed: Record<string, unknown> = {}) =>
    addEl(
      m,
      newElement('table', 0, 100, 400, {
        w: 400,
        h: 0,
        cols: 1,
        grid: Array.from({ length: rows }, () => [
          { children: [newElement('text', 0, 0, 0, { w: 380, h: 100, text: 'x' } as never)], pad: 0 },
        ]),
        ...seed,
      } as never),
    );
  const rowCount = (t: ICanvasTableEl): number => gridOf(t).length;

  it('🔴 **阴性对照**：不带 `split` 的那一趟**一张都不拆**（比整页还高就让它溢出去）', () => {
    const out = reflow(flowed(tall(blankModel(), 13)));
    expect(out.elements).toHaveLength(1);
    expect(out.elements[0]).toMatchObject({ page: 0, h: 1300 });
  });

  it('🔴 带上 `split` ⇒ 按**行边界**切成两块，第 2 块从下一页的版心顶起', () => {
    const out = reflow(flowed(tall(blankModel(), 13)), { split: true });
    expect(out.elements).toHaveLength(2);
    expect(out.elements.map((e) => e.h)).toEqual([1000, 300]); // 10 行 + 3 行
    expect(out.elements[0]).toMatchObject({ page: 0, y: 56 });
    expect(out.elements[1]).toMatchObject({ page: 1, y: 56 });
    expect((out.elements as ICanvasTableEl[]).map(rowCount)).toEqual([10, 3]);
  });

  it('🔴 **总高不变、一行不丢**：两块的行数与高加起来 === 原来那一张（后面的件一件都不动）', () => {
    const out = reflow(flowed(tall(blankModel(), 13)), { split: true });
    const tbls = out.elements as ICanvasTableEl[];
    expect(tbls.reduce((a, t) => a + t.h, 0)).toBe(1300);
    expect(tbls.reduce((a, t) => a + rowCount(t), 0)).toBe(13);
    // 格里的件也一件不丢（每行那一个文字件）
    const kids = (t: ICanvasTableEl) => gridOf(t).flat().reduce((a, c) => a + (c ? c.children.length : 0), 0);
    expect(tbls.reduce((a, t) => a + kids(t), 0)).toBe(13);
  });

  it('表头 `headRows` ⇒ 第 2 块**前面多出那几行**（跨页重画表头）', () => {
    const out = reflow(flowed(tall(blankModel(), 13, { headRows: 2 })), { split: true });
    expect(out.elements).toHaveLength(2);
    const [a, b] = out.elements as ICanvasTableEl[];
    // 第 2 块 = 表头那 2 行 + 正文 3 行
    expect(rowCount(b)).toBe(5);
    expect(b.grid[0]).toEqual(a.grid[0]); // 克隆出来的就是表头那一行
    expect(b.headRows).toBe(2);
  });

  it('🔴 幂等：拆过的表**再跑一遍原样返回同一个对象**（重排一遍不该又冒出一张表）', () => {
    const once = reflow(flowed(tall(blankModel(), 13)), { split: true });
    expect(reflow(once, { split: true })).toBe(once);
    expect(reflow(once)).toBe(once);
  });

  it('钉住的表**不拆**（它压根不参与纵排，落在哪一页对它是没有意义的）', () => {
    const out = reflow(flowed(tall(blankModel(), 13, { pinned: true })), { split: true });
    expect(out.elements).toHaveLength(1);
    expect(out.elements[0]).toMatchObject({ page: 0, h: 1300 });
  });
});

describe('🔴 版心给页眉页脚让位（页脚写了几行，正文就在上面几行收住）', () => {
  const NL = String.fromCharCode(10);

  it('🔴 页脚写 6 行 ⇒ 版心矮 72px，第二件被挤到第 2 页', () => {
    // 两件：400 + 600（缺省段间距 8）⇒ 底 = 56 + 400 + 8 + 600 = 1064
    //  · 页脚一行（够不着边距，不让位）：版心底 1067 ⇒ **1064 排得下**，两件都在第 1 页
    //  · 页脚六行：版心底 995 ⇒ 第二件越界 ⇒ 掉到第 2 页
    const two = (footerLines: number) => {
      let m = flowed();
      m = setSetup(m, {
        footer: { slots: [{ text: Array.from({ length: footerLines }, (_, i) => `第 ${i + 1} 行`).join(NL) }] },
      } as never);
      m = at(m, 100, 400);
      return at(m, 600, 600);
    };
    expect(reflow(two(1)).elements.map((e) => e.page)).toEqual([0, 0]);
    expect(reflow(two(6)).elements.map((e) => e.page)).toEqual([0, 1]);
  });

  it('🔴 页眉同理：版心顶从 56 往下让到 56 + 让出的高度', () => {
    let m = flowed();
    m = setSetup(m, { header: { slots: [{ text: ['一', '二'].join(NL) }] } } as never);
    m = at(m, 900, 100);
    // 页眉 2 行 36 + 缝 14 + pad 6 = 56 ⇒ 正好等于边距，版心顶**不动**（56）
    expect(reflow(m).elements[0].y).toBe(56);
    // 三行就超过边距了：3*18 + 20 = 74 ⇒ 版心顶 74
    let m2 = flowed();
    m2 = setSetup(m2, { header: { slots: [{ text: ['一', '二', '三'].join(NL) }] } } as never);
    m2 = at(m2, 900, 100);
    expect(reflow(m2).elements[0].y).toBe(74);
  });
});

describe('🔴 显式重排：页数跟着内容走，尾巴上的空页收掉（改栏数后不留空白页）', () => {
  /** 一件东西，人为摆到第 `p` 页（0 起）；`pages` 是模型里的总页数 */
  const oneOn = (p: number, pages: number) => {
    let m = setPages(flowed(), pages);
    m = at(m, 100, 100);
    return { ...m, elements: m.elements.map((e) => ({ ...e, page: p })) };
  };

  it('🔴 第 2 页那件排得回第 1 页 ⇒ 显式重排把腾空的尾页收掉', () => {
    const out = reflow(oneOn(1, 2), { split: true });
    expect(out.elements[0].page).toBe(0);
    expect(out.pages).toBe(1); // 腾空的第 2 页没了 ✓
  });

  it('同一份模型**不显式重排**（打字/拖动那条路）⇒ 页数只增不减，仍是 2 页', () => {
    // ⚠️ 打字那条路虽然传 `hug: true`（会撑高、可能把件挤到下一页），但**从不传 `split`**
    //    ⇒ 尾页一样不会被收掉；「页数只增不减」这条纪律对它原样成立。
    expect(reflow(oneOn(1, 2)).pages).toBe(2);
  });

  it('🔴 手动加出来的尾部空页，在显式重排那一趟也收掉（用户要的正是这个）；「页数」那条路不经过它', () => {
    // 手动加到 3 页、只有第 1 页有件 ⇒ 显式重排后只剩内容要的那 1 页
    expect(reflow(oneOn(0, 3), { split: true }).pages).toBe(1);
    // ⚠️ 但 `setPages`（页数那个控件）自己**不重排** ⇒ 手动页数原样留着
    expect(setPages(oneOn(0, 3), 5).pages).toBe(5);
  });

  it('只收**尾巴上连着**那一段：中间空、后面还有**钉住的**件 ⇒ 一页都不收', () => {
    let m = setPages(flowed(), 3);
    m = at(m, 100, 100); // 第 1 页一件（跟着纵排走）
    // 第 3 页一件**钉住**的（不参与纵排 ⇒ 停在第 3 页）⇒ 中间那张空页后面还有东西，不能收
    m = addEl(m, newElement('text', 2, 100, 100, { w: 100, h: 40, text: '钉', pinned: true } as never));
    expect(reflow(m, { split: true }).pages).toBe(3);
  });

  it('🔴 尾页**有自己那一页的设置**（单独换过纸 / 加过底图）⇒ 不收（收了会把设置一起丢）', () => {
    const m = oneOn(0, 2);
    const withOwn: ICanvasDocModel = { ...m, pageSetups: [null, { paper: 'A5' }] };
    expect(reflow(withOwn, { split: true }).pages).toBe(2);
  });
});

/* ═══════════════ 断流：「从这里另起一页」（第二期，＝ Word 的 `w:pageBreakBefore`） ═══════════════
 *
 *  用户口径 2026-10-12：「选中页面要支持设置是否连续，默认连续，相当于是否断流」＋
 *  「断流页顺延（真·分页符）：前面装不下就自动加页、断流页跟着往后挪」。
 *
 *  ⚠️ **上面那一千多行用例本身就是本组最大的阴性对照**：整条流一个标记都没有时，
 *  `packAcrossSegments` 与从前的 `packRows` 是同一趟（`start = 0`、一段）—— 它们一个都不许红。
 */

/** 一个 A4 纵排的底座上，`n` 件等高的文字（阅读序＝数组序），第 `mark` 件带「另起一页」。 */
const rows = (n: number, mark = -1, h = 100) => {
  let m = flowed();
  for (let i = 0; i < n; i += 1) {
    m = at(m, 100 + i * (h + DEFAULT_FLOW_GAP), h, { text: `${i}`, ...(i === mark ? { breakBefore: true } : {}) });
  }
  return m;
};

/** 指定**页**的一件文字（`at` 那个助手只会造第 1 页的）。 */
const onPage = (m: ICanvasDocModel, p: number, seed: Record<string, unknown> = {}) =>
  addEl(m, newElement('text', p, 100, 100, { w: 400, h: 100, text: `${p}`, ...seed } as never));

/** 只留「排到哪儿去了」那五个数（比两份模型时用 —— `breakBefore` 那一位本身不算落点）。 */
const spots = (m: ICanvasDocModel) => m.elements.map(({ page, y, x, w, h }) => ({ page, y, x, w, h }));

describe('断流：`segmentsOf` 按标记把阅读序切成段', () => {
  it('没有标记 ⇒ **一段**（整条流原样交给排版器）', () => {
    const els = rows(3).elements;
    expect(segmentsOf(els)).toEqual([els]);
  });

  it('第 2 件带标记 ⇒ 两段（从它起是新的一段）', () => {
    expect(segmentsOf(rows(3, 1).elements).map((s) => s.length)).toEqual([1, 2]);
  });

  it('🔴 **整条流的第一件带标记当没有** —— 认了它就是凭空多一张空白首页', () => {
    expect(segmentsOf(rows(3, 0).elements).map((s) => s.length)).toEqual([3]);
  });

  it('连续两件都带标记 ⇒ 各起一页，**不插空白页**（切不出空段）', () => {
    const els = rows(3, 1).elements.map((el, i) => (i === 2 ? { ...el, breakBefore: true } : el));
    expect(segmentsOf(els).map((s) => s.length)).toEqual([1, 1, 1]);
  });
});

describe('断流：那一页另起一页（顺延 ＝ 真·分页符）', () => {
  it('🔴 带标记的那件落在**新那一页的页顶**，后面那件跟着它排', () => {
    const out = reflow(rows(3, 1));
    expect(out.elements.map((e) => e.page)).toEqual([0, 1, 1]);
    expect(out.elements[1].y).toBe(56); // A4 缺省边距 ⇒ 版心顶
    expect(out.pages).toBe(2);
  });

  it('阴性对照：把这一位去掉 ⇒ 三件全在第 1 页（前面明明装得下）', () => {
    const out = reflow(rows(3));
    expect(out.elements.map((e) => e.page)).toEqual([0, 0, 0]);
    expect(out.pages).toBe(1);
  });

  it('🔴 **顺延**：上一段自己加了页 ⇒ 断流页跟着往后挪（不许叠回它那一页）', () => {
    // 两件各占大半页：第 2 件在本页放不下 ⇒ 自己进第 2 页；第 3 件「从这里另起一页」⇒ 第 3 页
    let m = flowed();
    m = at(m, 100, 600, { text: 'a' });
    m = at(m, 708, 600, { text: 'b' });
    m = at(m, 1316, 100, { text: 'c', breakBefore: true });
    const out = reflow(m);
    expect(out.elements.map((e) => e.page)).toEqual([0, 1, 2]);
    expect(out.elements[2].y).toBe(56);
    // 阴性对照：没有这一位时它落在 `b` 那一页（第 2 页）上
    const plain = reflow({ ...m, elements: m.elements.map((e) => ({ ...e, breakBefore: undefined })) });
    expect(plain.elements.map((e) => e.page)).toEqual([0, 1, 1]);
  });

  it('🔴 第 2 页有自己的纸 ⇒ 断流那件按**那一页**的版心落位（不是第 1 页的）', () => {
    // ⚠️ 判据是**版心顶**（`margin.top`）：页面恒自由 ⇒ 横向归用户（`x`/`w` 一格不动），
    //    能读出「哪一页的版心」的只剩纵向。第 2 页的边距**特意给 30**（缺省 56）——
    //    不给就与第 1 页同数，这条用例变成「读了没读都一样」。
    const m: ICanvasDocModel = { ...rows(3, 1), pages: 2, pageSetups: [null, { paper: 'A5', margin: 30 }] };
    const out = reflow(m);
    const g = contentGeometryOf(m, 1);
    expect(g.margin.top).toBe(30); // 先钉住「判据本身是个真的判别式」
    expect(out.elements[1]).toMatchObject({ page: 1, x: 100, y: g.margin.top, w: 400 });
  });

  it('🔴 **重排幂等**：再排一遍返回**同一个对象**（撤销栈不多步、存盘不抖）', () => {
    const once = reflow(rows(3, 1), { split: true, hug: true });
    expect(reflow(once, { split: true, hug: true })).toBe(once);
  });

  it('整条流的**第一件**带标记 ⇒ 与不带的那份**逐位相同**（不凭空多一张空白首页）', () => {
    const marked = reflow(rows(3, 0));
    const plain = reflow(rows(3));
    expect(spots(marked)).toEqual(spots(plain));
    expect(marked.pages).toBe(plain.pages);
  });

  it('断流件自己比整页还高 ⇒ 从**新那一页的页顶**溢出去，标记不多切一页', () => {
    // `packRows` 的老口径：这一栏还没放过东西时**不翻页**（一行比整页还高就让它溢出去，
    // 免得空出一整页）。断流这一刀只负责「起新页」，不掺和「装不下怎么办」——
    // 所以它与没有标记的那一份**落点逐位相同**（`pages` 也一样）。
    const marked = reflow(rows(2, 1, 1200));
    const plain = reflow(rows(2, -1, 1200));
    expect(marked.elements.map((e) => e.page)).toEqual([0, 1]);
    expect(spots(marked)).toEqual(spots(plain));
    expect(marked.pages).toBe(plain.pages);
  });
});

describe('断流开关：`breakStateOf` / `setPageBreak`', () => {
  /** 两页、每页一件文字（第 2 页那件 ＝ 这一页正文的第一件 ＝ 锚点）。 */
  const twoPages = () => onPage(onPage(setPages(flowed(), 2), 0, { text: '一' }), 1, { text: '二' });

  it('锚点 ＝ 那一页阅读序里的第一件；`head` 只对**整条流的第一件**为真', () => {
    const m = twoPages();
    const first = breakStateOf(m, 0);
    const second = breakStateOf(m, 1);
    expect(first.anchor?.id).toBe(m.elements[0].id);
    expect(second.anchor?.id).toBe(m.elements[1].id);
    expect([first.on, first.head]).toEqual([false, true]);
    expect([second.on, second.head]).toEqual([false, false]);
  });

  it('打开 ⇒ 锚点件上写一位 `breakBefore`，别的件**对象身份不变**', () => {
    const m = twoPages();
    const out = setPageBreak(m, 1, true);
    expect(out.elements[1].breakBefore).toBe(true);
    expect(out.elements[0]).toBe(m.elements[0]);
    expect(breakStateOf(out, 1).on).toBe(true);
  });

  it('🔴 关掉 ⇒ **把键删掉**（不是写 `false`）—— 盘上不留空壳', () => {
    const out = setPageBreak(setPageBreak(twoPages(), 1, true), 1, false);
    expect('breakBefore' in out.elements[1]).toBe(false);
  });

  it('本来就是这个状态 / 没锚点 / 锚点是整条流第一件 ⇒ **原样返回同一个对象**', () => {
    const m = twoPages();
    expect(setPageBreak(m, 1, false)).toBe(m); // 本来就是「连续」
    const on = setPageBreak(m, 1, true);
    expect(setPageBreak(on, 1, true)).toBe(on); // 已经是「不连续」
    expect(setPageBreak(m, 0, true)).toBe(m); // 第一件上的标记排版本来就忽略 ⇒ 连写都不写
    expect(setPageBreak(m, 9, true)).toBe(m); // 页号越界 ⇒ 没有锚点
  });

  it('这一页只有**钉住的**件 ⇒ 没锚点（标记没处挂），开关在那档是灰的', () => {
    let m = setPages(flowed(), 2);
    m = onPage(m, 0, { text: '一' });
    m = addEl(m, newElement('text', 1, 100, 100, { w: 100, h: 40, text: '钉', pinned: true } as never));
    expect(breakStateOf(m, 1).anchor).toBeUndefined();
    expect(setPageBreak(m, 1, true)).toBe(m);
  });

  it('端到端：开了之后重排 ⇒ 那一件**留在新的一页**上；没有这一位 ⇒ 又被拉回第 1 页', () => {
    let m = setPages(flowed(), 2);
    m = at(m, 100, 100, { text: '一' });
    m = onPage(m, 1, { text: '二' });
    // 没有标记：第 1 页明明装得下 ⇒ 重排把它拉回第 1 页
    expect(reflow(m).elements[1].page).toBe(0);
    const out = reflow(setPageBreak(m, 1, true), { split: true, hug: true });
    expect(out.elements[1]).toMatchObject({ page: 1, y: 56 });
  });
});

/* ------------- 新件落在哪儿：「追加到末尾」（组件库点一下 = 用户口径 2026-10-12） ------------- */

describe('追加到末尾（`appendSpotFor`）', () => {
  /** A4 的版心几何（794×1123 减两个 56 ⇒ 版心 682×1011，底边 1067）。 */
  const A4 = contentGeometryOf(blankModel({ paper: 'A4' }), 0);

  it('空页 ⇒ **版心左上角**（不是正中：往下续才像「追加」）', () => {
    const spot = appendSpotFor(blankModel({ paper: 'A4' }), 'text', 0);
    expect(spot).toMatchObject({ page: 0, x: A4.margin.left, y: A4.margin.top });
    expect(spot).toMatchObject({ w: insertSizeFor('text', A4).w, h: insertSizeFor('text', A4).h });
  });

  it('有件 ⇒ 末尾那一件的**正下方**，且**左对齐版心**（不是跟着那一件的 `x`）', () => {
    // `at` 给的 `x` 是 100 ⇒ 落点仍是 56 才说明「左对齐版心」而不是「对齐上一件」
    const spot = appendSpotFor(at(blankModel({ paper: 'A4' }), 300, 120), 'text', 0);
    expect(spot).toMatchObject({ page: 0, x: A4.margin.left, y: 300 + 120 + DEFAULT_FLOW_GAP });
  });

  it('🔴 **不参与排版的件不算末尾**（水印钉在最下面也不影响落点）', () => {
    let m = at(blankModel({ paper: 'A4' }), 100, 100);
    m = addEl(m, newElement('watermark', 0, 0, 900, { w: 682, h: 200 } as never));
    expect(appendSpotFor(m, 'text', 0).y).toBe(100 + 100 + DEFAULT_FLOW_GAP);
  });

  it('这一页放不下 ⇒ 顺延到**下一页**，落那一页的**末尾**（不是页顶 —— 页顶会压住那页已有的东西）', () => {
    // ⚠️ 要**三页**才钉得住这一条：只给两页的话「顺延到下一页」与「一路滑到最后一页」是同一个答案，
    //    把那个循环写死成 `p <= from` 也照样绿（第一版就是这么假绿的）
    let m = setPages(blankModel({ paper: 'A4' }), 3);
    m = at(m, 1000, 100); // 第 1 页：下沿 1100 > 版心底 1067 ⇒ 装不下
    m = onPage(m, 1, { y: 200, h: 100 });
    m = onPage(m, 2, { y: 400, h: 100 }); // 第 3 页也有东西：落点该停在**第 2 页**
    const spot = appendSpotFor(m, 'text', 0);
    expect(spot.page).toBe(1);
    expect(spot.y).toBe(200 + 100 + DEFAULT_FLOW_GAP);
  });

  it('一路都放不下 ⇒ 落在**最后一页的末尾**，并把 `y` **夹进纸面**（`overflow:hidden` ⇒ 纸外的件看不见也点不到）', () => {
    let m = setPages(blankModel({ paper: 'A4' }), 2);
    m = at(m, 1000, 100);
    m = onPage(m, 1, { y: 1000, h: 100 });
    const spot = appendSpotFor(m, 'text', 0);
    expect(spot.page).toBe(1);
    // 末尾本该是 1100 + 8 = 1108（连纸都出去了）⇒ 夹到「纸底 － 件高 － 4」
    expect(spot.y).toBe(A4.h - insertSizeFor('text', A4).h - 4);
    expect(spot.y + spot.h).toBeLessThanOrEqual(A4.h);
  });

  it('🔴 分栏（先竖后横）⇒ `x` 取**末尾那一件所在那一栏**的左缘（不是第 1 栏 —— 给第 1 栏会被排到整卷的中段去）', () => {
    let m = coled(); // A4 两栏：栏宽 329、栏距 24 ⇒ 第 2 栏左缘 409
    m = addEl(m, newElement('text', 0, 409, 100, { w: 300, h: 100, text: '乙' } as never));
    const spot = appendSpotFor(m, 'text', 0);
    expect(spot).toMatchObject({ x: 409, y: 100 + 100 + DEFAULT_FLOW_GAP });
  });

  it('🔴 分栏（先横后竖）⇒ 下一「行带」**从最左那一栏**起（次序本身就是先左右再上下）', () => {
    let m = across();
    m = addEl(m, newElement('text', 0, 409, 100, { w: 300, h: 100, text: '乙' } as never));
    const spot = appendSpotFor(m, 'text', 0);
    expect(spot).toMatchObject({ x: A4.margin.left, y: 100 + 100 + DEFAULT_FLOW_GAP });
  });

  it('🔴 尺寸与落点**同一页**算：顺延到 A5 那一页 ⇒ 宽按 A5 的版心（不是按当前页那张 A4）', () => {
    let m = setPages(blankModel({ paper: 'A4' }), 2);
    m = at(m, 1000, 100); // 第 1 页满 ⇒ 顺延到第 2 页
    m = setPageSetup(m, 1, { paper: 'A5' });
    const spot = appendSpotFor(m, 'text', 0);
    expect(spot.page).toBe(1);
    expect(spot.w).toBe(insertSizeFor('text', contentGeometryOf(m, 1)).w);
    expect(spot.w).toBeLessThan(insertSizeFor('text', A4).w);
  });

  it('🔴 **幂等**：开着纵排的页面上「追加完再排一趟」一个字节都不动（间距与那一趟同源）', () => {
    const packed = reflow(at(at(flowed(), 100, 100), 500, 100));
    const spot = appendSpotFor(packed, 'text', 0);
    expect(spot.y).toBe(164 + 100 + DEFAULT_FLOW_GAP); // 排完是 56 / 164 两件
    const added = addEl(packed, newElement('text', spot.page, spot.x, spot.y, { w: spot.w, h: spot.h }));
    expect(spots(reflow(added))).toEqual(spots(added));
  });

  it('页号越界 ⇒ 夹回现有页（负数、超出页数都指向第 1 页）', () => {
    const m = blankModel({ paper: 'A4' });
    expect(appendSpotFor(m, 'text', -3).page).toBe(0);
    expect(appendSpotFor(m, 'text', 9).page).toBe(0);
  });

  it('阴性对照：纯函数 —— 算一趟，模型**逐字节不变**', () => {
    const m = at(flowed(), 300, 100);
    const before = JSON.stringify(m);
    appendSpotFor(m, 'text', 0);
    appendSpotFor(m, 'table', 0);
    expect(JSON.stringify(m)).toBe(before);
  });
});

/** **谁在用这条口径** —— 「点一下落在页中心」这种事坏了既不报错也不上控制台，只能钉在源码上。 */
describe('组件库那三条路（源码扫描）', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const palette = read('../components/ICanvasPalette.tsx');
  const editor = read('../components/ICanvasEditor.tsx');

  it('🔴 `add()` 走的是 `appendSpotFor`，**不再**是「插到页中心」那一份', () => {
    // ⚠️ 第一百二十八轮起这句多带一个 `variant`（形状那一档一个变体一个缺省尺寸，
    //    见 `insertSizeFor`）—— 判据跟着调用点逐字改，别放宽成 `toContain('appendSpotFor')`：
    //    那样「面板自己算了个落点、顺手调一下 appendSpotFor」也照样绿。
    expect(palette).toContain('appendSpotFor(m, kind, edit.page, variant)');
    expect(palette).not.toContain('centerSpotFor');
    // 落点那个数一个都不许在面板里自己算（各算一份 ⇒ 「落在第 2 页、尺寸按第 1 页量」）
    expect(palette).not.toContain('insertSizeFor');
  });

  it('🔴 顺延到别的页时**当前页跟着走**（否则「点了一下，什么也没看见」）', () => {
    expect(palette).toContain('if (spot.page !== edit.page) edit.setPage(spot.page)');
  });

  it('🔴 旧的那份落点（`centerSpotFor`）**整个退役**（留着就会有人顺手再拿它）', () => {
    expect(editor).not.toContain('centerSpotFor');
  });

  it('🔴 「追踪到末尾」的另一半：加完要**跟到视野**里（落点在最下面，不跟就等于没反应）', () => {
    expect(palette).toContain('followToBottom(spot.page, spot.y, spot.h, edit.zoom)');
    // 🔴 **已经整件看得见就不许动**（与「翻页器」那条同一口径）——少了这一句，
    //    每点一下都把用户正看着的地方甩走。
    expect(palette).toContain('if (top >= hr.top + 8 && bottom <= hr.bottom - 8) return');
  });
});


/* ------------------------------ 两端撑满（`autoW: 'span'`） ------------------------------ */

/** 一件靠中间的短文字（宽 100）：开「两端撑满」之后应当**左端贴版心左缘**、宽＝版心宽 */
const spanTxt = (m: ICanvasDocModel, seed: Record<string, unknown> = {}) =>
  addEl(m, newElement('text', 0, 300, 200, { w: 100, h: 40, text: '一句话', ...seed } as never));

describe('🔴 两端撑满（`autoW: \'span\'`）：两端都贴可用区，任意位置 / 随文档流都能用', () => {
  it('随文档流：左端贴版心左缘、宽 ＝ 版心宽（「撑满剩余」那一档是**不贴左端**的）', () => {
    const m = flowed(spanTxt(blankModel(), { autoW: 'span' }));
    const g = contentGeometryOf(m, 0);
    const el = reflow(m, { hug: true }).elements[0];
    expect(el.x).toBe(Math.round(g.margin.left));
    expect(el.w).toBe(Math.round(g.contentW));
  });

  it('任意位置（钉住）也一样 —— 这一档**不靠「剩余」**，所以钉住也成立', () => {
    const m = flowed(spanTxt(blankModel(), { autoW: 'span', pinned: true }));
    const g = contentGeometryOf(m, 0);
    const el = reflow(m, { hug: true }).elements[0];
    expect(el.x).toBe(Math.round(g.margin.left));
    expect(el.w).toBe(Math.round(g.contentW));
  });

  it('没开纵排的页面上也认（那一趟走 `autoSizeOutsideFlow`）', () => {
    const m = setSetup(spanTxt(blankModel(), { autoW: 'span', pinned: true }), { paper: 'A4' });
    const g = contentGeometryOf(m, 0);
    const el = reflow(m, { hug: true }).elements[0];
    expect(el.x).toBe(Math.round(g.margin.left));
    expect(el.w).toBe(Math.round(g.contentW));
  });

  it('分栏时只撑满**它落进的那一栏**（两端 ＝ 那一栏的两端；左栏有位置就先流进左栏）', () => {
    const cols3 = flowed(setSetup(blankModel(), { cols: 3 }));
    const c = columnsOf(setupOfPage(cols3, 0))!;
    const into2nd = c.left + c.colW + c.gap + 20;
    const m = addEl(cols3, newElement('text', 0, into2nd, 200, { w: 60, h: 40, text: '二栏', autoW: 'span' } as never));
    const el = reflow(m, { hug: true }).elements[0];
    // 2026-10-17：内容始终流动 —— 它虽然画在第 2 栏，第 1 栏有空位 ⇒ 整行流进第 1 栏，
    // 「两端撑满」贴的是**它落进的那一栏**（第 1 栏）的两端。
    expect(el.x).toBe(Math.round(c.left));
    expect(el.w).toBe(Math.round(c.colW));
  });

  it('🔴 「撑满剩余」现在**也认**钉住的件（用户口径 2026-10-14 反转了第一百一十五轮那条）', () => {
    // 它量的是「从这个位置到**下一个挡路者**之间那块地方」，钉住的件一样有那块地方
    // ⇒ 从它自己那个 `x`（300）一直铺到版心右缘。⚠️ **`x` 不动**，这正是它与「两端撑满」的分界。
    const m = flowed(spanTxt(blankModel(), { autoW: 'fill', pinned: true }));
    const g = contentGeometryOf(m, 0);
    const el = reflow(m, { hug: true }).elements[0];
    expect(el.x).toBe(300);
    expect(el.w).toBe(Math.round(g.margin.left + g.contentW) - 300);
  });
});

describe('分栏溢出：上一栏排满，后面的件必须落进下一栏（2026-10-17「整理后有重叠」）', () => {
  it('全部件都在第 1 栏时，溢出的那些挪到第 2 栏左缘，同一页任意两件不叠', () => {
    const base = flowed(setSetup(blankModel(), { cols: 2 }));
    const c = columnsOf(setupOfPage(base, 0))!;
    let m = base;
    // 12 件 × 100 高 > 一栏的版心高 ⇒ 后面几件必然溢出到第 2 栏
    for (let i = 0; i < 12; i += 1) {
      m = addEl(m, newElement('text', 0, Math.round(c.left), i * 100, { w: Math.round(c.colW), h: 100, text: `第${i}件` } as never));
    }
    const els = reflow(m).elements;
    const col2 = Math.round(c.left + c.colW + c.gap);
    const second = els.filter((e) => e.x >= col2 - 1);
    expect(second.length).toBeGreaterThan(0);
    // 第 2 栏的件全部贴**栏左缘**（从前留着 `x=56`，整片压在第 1 栏上）
    for (const e of second) expect(e.x).toBe(col2);
    // 同一页任意两件不叠
    for (const p of new Set(els.map((e) => e.page))) {
      const ps = els.filter((e) => e.page === p);
      for (let i = 0; i < ps.length; i += 1) {
        for (let k = i + 1; k < ps.length; k += 1) {
          const a = ps[i];
          const b = ps[k];
          const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
          const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
          expect(ix > 0.5 && iy > 0.5, `y=${a.y} / y=${b.y}`).toBe(false);
        }
      }
    }
    // 幂等：再排一遍位置不变
    expect(reflow(reflow(m)).elements.map((e) => `${e.x},${e.y}`)).toEqual(els.map((e) => `${e.x},${e.y}`));
  });
});
