/** 「模型 → DOCX 导出计划」的钉子。
 *
 *  错了的症状是**导出件的纸不对**（画布上 A3 横、Word 里 A4 竖）或**坐标整体偏**，
 *  而两边都不报错 —— 所以逐字段钉。
 */

import { describe, expect, it } from 'vitest';
import { planAllOf, planOf } from './i-canvas-docx';
import { addEl, blankModel, newElement, setSetup } from './i-canvas-doc';
import type { ICanvasDocModel } from './i-canvas-model';

function model(setup: Parameters<typeof setSetup>[1] = {}, build?: (m: ICanvasDocModel) => ICanvasDocModel): ICanvasDocModel {
  let m = setSetup(blankModel(), setup);
  m = build ? build(m) : m;
  return m;
}

describe('纸与边距：走毫米（纸型跟着设计走）', () => {
  it('🔴 A4 竖 = 210×297mm —— 与画布上那张纸是同一张', () => {
    const p = planOf(model({ paper: 'A4' }));
    expect([p.paper.wMm, p.paper.hMm]).toEqual([210, 297]);
  });

  it('横向把长边短边换个个儿（A3 横 = 420×297）', () => {
    const p = planOf(model({ paper: 'A3', orientation: 'landscape' }));
    expect([p.paper.wMm, p.paper.hMm]).toEqual([420, 297]);
  });

  it('边距四边各是各的，px → 毫米（56px @96dpi = 14.8mm）', () => {
    const p = planOf(model({ margin: { top: 96, right: 48, bottom: 96, left: 0 } }));
    expect(p.paper.marginMm.top).toBeCloseTo(25.4, 1);
    expect(p.paper.marginMm.right).toBeCloseTo(12.7, 1);
    expect(p.paper.marginMm.left).toBeCloseTo(0, 1);
  });

  it('识别进来的自定义页尺寸也原样过去（不套纸张）', () => {
    const p = planOf(model({ custom: { w: 780, h: 1103 } }));
    expect(p.paper.wMm).toBeCloseTo((780 / 96) * 25.4, 1);
    expect(p.paper.hMm).toBeCloseTo((1103 / 96) * 25.4, 1);
  });
});

describe('元素：坐标是像素 @96dpi（与画布同一套）', () => {
  it('文字带档位与对齐', () => {
    const m = model({}, (x) => addEl(x, newElement('text', 0, 100, 80, { text: '甲', tier: 'title', align: 'center' } as never)));
    const el = planOf(m).elements[0];
    expect(el).toMatchObject({ kind: 'text', x: 100, y: 80, text: '甲', tier: 'title', align: 'center' });
  });

  it('🔴 文字元素进 Word 走 **runs**，不再发 `segs`（两边都发的话 python 那边 `segs` 优先 ⇒ 行内格式被静默丢掉）', () => {
    const m = model({}, (x) => addEl(x, newElement('text', 0, 0, 0, { text: '甲<b>乙</b>', tier: 'body' } as never)));
    const el = planOf(m).elements[0];
    expect(el.runs).toEqual([{ text: '甲' }, { text: '乙', bold: true }]);
    expect((el as { segs?: unknown }).segs).toBeUndefined();
    // `text` 那一格是**纯文本投影**：标签不能漏进「只要纯文本」的出口
    expect(el.text).toBe('甲乙');
  });

  it('行内公式落成 `{ math }` 段（Word 那边换成 `m:oMath`，不是 `$x$` 源码）', () => {
    const m = model({}, (x) => addEl(x, newElement('text', 0, 0, 0, { text: '求 $x>0$ 的解', tier: 'body' } as never)));
    const runs = planOf(m).elements[0].runs as { text?: string; math?: string }[];
    expect(runs.map((r) => (r.math ? 'M' : 'T')).join('')).toBe('TMT');
    expect(runs[1].math).toBe('x>0');
  });

  it('🔴 手打的填空线**一路到 Word 都是文字**（不是 `m:oMath`，更不会被 OMML 吃掉大半）', () => {
    const m = model({}, (x) => addEl(x, newElement('text', 0, 0, 0, { text: '得分____', tier: 'body' } as never)));
    expect(planOf(m).elements[0].runs).toEqual([{ text: '得分____' }]);
    // 阴性对照：`_` 两边都有操作数 ⇒ 照旧落成 `{ math }` 段
    const m2 = model({}, (x) => addEl(x, newElement('text', 0, 0, 0, { text: 'a_b', tier: 'body' } as never)));
    expect(planOf(m2).elements[0].runs).toEqual([{ math: 'a_b' }]);
  });

  it('纯文字（老文件）与从前一致：一段不带格式的 run', () => {
    const m = model({}, (x) => addEl(x, newElement('text', 0, 0, 0, { text: '没有公式的一句话' } as never)));
    expect(planOf(m).elements[0].runs).toEqual([{ text: '没有公式的一句话' }]);
  });

  it('每种元素都翻得过去（八种一个不落，**表格那一件整件进计划** —— 见下面「表格进计划」那一档）', () => {
    const kinds = ['text', 'formula', 'fill', 'image', 'choice', 'rule', 'binding', 'table'] as const;
    let m = blankModel();
    for (const k of kinds) m = addEl(m, newElement(k, 0, 10, 10));
    // 图片的默认内容是**空**的 ⇒ 计划里会被丢掉（画出来也是空的），所以给它一张图再判
    m = addEl(m, newElement('image', 0, 10, 10, { src: 'data:image/png;base64,AA' } as never));
    const got = new Set(planOf(m).elements.map((e) => e.kind));
    for (const k of kinds) expect(got.has(k), k).toBe(true);
  });

  it('🔴 没图的图片块**不进计划**（进去了在 Word 里就是一个空框）；**空格子表格进**（它是一张画得出来的表）', () => {
    let m = blankModel();
    m = addEl(m, newElement('table', 0, 0, 0));
    m = addEl(m, newElement('image', 0, 0, 0, { src: '' } as never));
    m = addEl(m, newElement('text', 0, 0, 0, { text: '甲' } as never));
    // ⚠️ 计划里还会带**默认页脚那条页码**（「默认自动填充分页」）—— 这里只看正文件
    const els = planOf(m).elements.filter((e) => !e.hf);
    expect(els.map((e) => e.kind)).toEqual(['table', 'text']);
    // 🔴 用户口径 2026-10-11「框线回来 + 导出成真 Word 表」：表格**整件**交给 python 落成一张
    //    真的 `<w:tbl>`（框线/底纹/合并在 Word 里都是原生表格的东西：能选中、能加行、能改）。
    //    ⚠️ 与「没图的图片块」那条**不是**同一条理由：那张空表在画布上**画得出来**（框线回来了），
    //    所以导出件里也得有它 —— 「画布上有、导出件里没有」正是要防的那个病。
  });

  it('`planOf` 一份只说一页的事（多页模型里，别的页不进这份计划）', () => {
    let m = blankModel();
    m = { ...m, pages: 2 };
    m = addEl(m, newElement('text', 0, 0, 0, { text: '第一页' } as never));
    m = addEl(m, newElement('text', 1, 0, 0, { text: '第二页' } as never));
    const els = planOf(m, 1).elements.filter((e) => !e.hf);
    expect(els).toHaveLength(1);
    expect(els[0].text).toBe('第二页');
  });
});

describe('🔴 整份导出：`planAllOf` 给的是 `{pages:[…]}`，一页一节', () => {
  const two = () => {
    let m = blankModel({ paper: 'A4' });
    m = { ...m, pages: 2 };
    m = addEl(m, newElement('text', 0, 0, 0, { text: '第一页' } as never));
    m = addEl(m, newElement('text', 1, 0, 0, { text: '第二页' } as never));
    return m;
  };

  it('多页 ⇒ `{pages}`，**一项一页**，正文各归各页（页眉页脚照旧每页各有一份）', () => {
    const p = planAllOf(two()) as { pages: ReturnType<typeof planOf>[] };
    expect(Object.keys(p)).toEqual(['pages']);
    expect(p.pages).toHaveLength(2);
    expect(p.pages[0].elements.filter((e) => !e.hf).map((e) => e.text)).toEqual(['第一页']);
    expect(p.pages[1].elements.filter((e) => !e.hf).map((e) => e.text)).toEqual(['第二页']);
  });

  it('🔴 单页 ⇒ **退回老形状**（不带 `pages` 那一层）—— 老形状那条路的出件逐字节不变', () => {
    const m = blankModel({ paper: 'A4' });
    const p = planAllOf(m);
    expect((p as { pages?: unknown }).pages).toBeUndefined();
    expect(Object.keys(p).sort()).toEqual(['elements', 'paper']);
    expect(p).toEqual(planOf(m, 0));
  });

  it('每页带**自己那一页**的纸型（第 2 页 A4 横 ⇒ 那一项的 `paper` 是横的）', () => {
    let m = blankModel({ paper: 'A4' });
    m = { ...m, pages: 2, pageSetups: [null, { orientation: 'landscape' } as never] };
    const p = planAllOf(m) as { pages: ReturnType<typeof planOf>[] };
    expect(p.pages[0].paper.wMm).toBeLessThan(p.pages[0].paper.hMm);
    expect(p.pages[1].paper.wMm).toBeGreaterThan(p.pages[1].paper.hMm);
    // 顺带钉住：老形状**没有**「一刀切用第 1 页纸型」这件事了
    expect(p.pages[0].paper).not.toEqual(p.pages[1].paper);
  });
});

describe('🔴 页眉页脚进计划：带的是 **runs**（富文本那点格式只有它装得下）', () => {
  const foot = (slot: string) => {
    const m = setSetup(blankModel({ paper: 'A4' }), { footer: { slots: [{ text: slot }] } } as never);
    return planOf(m, 0).elements.find((e) => e.hf)!;
  };

  it('粗体那一段落成 `{text,bold}`（python 那头照它写 `w:rPr`）', () => {
    expect(foot('绝密<strong>★启用前</strong>').runs).toEqual([{ text: '绝密' }, { text: '★启用前', bold: true }]);
  });

  it('`{title}` 拼得出来（导出那条路要把文件名带进来，不然这一格恒空）', () => {
    const m = setSetup(blankModel({ paper: 'A4' }), { footer: { slots: [{ text: '{title} 第 {page} 页' }] } } as never);
    expect(planOf(m, 0, '数学卷.ick').elements.find((e) => e.hf)!.runs).toEqual([{ text: '数学卷.ick 第 1 页' }]);
    // 不给就留空（`{title}` 认不出来时是**原样留着**的，这里认出来了、只是没值；
    // ⚠️ 槽里那行字**首尾的空格会被剔掉** —— 见 `hfLinesOf` 的「空行不占高度」那条）
    expect(planOf(m, 0).elements.find((e) => e.hf)!.runs).toEqual([{ text: '第 1 页' }]);
  });

  it('⚠️ **没有 `text` 这一格**了：两边只认一条路，别留着一半走 text 一半走 runs', () => {
    const el = foot('甲');
    expect(el.runs).toEqual([{ text: '甲' }]);
    expect((el as { text?: string }).text).toBeUndefined();
  });

  it('位置/对齐/字号仍是**页面上那一份**（与画布逐点一致）', () => {
    const el = foot('甲');
    expect(el).toMatchObject({ kind: 'text', align: 'center', tier: 'note' });
    expect(el.x).toBeGreaterThan(0);
    expect(el.y).toBeGreaterThan(0);
  });

  it('🔴 字体 / 字号 / 颜色跟着进计划（python 按它们落 `w:rFonts` / `w:sz` / `w:color`）', () => {
    const m = setSetup(blankModel({ paper: 'A4' }), {
      footer: { slots: [{ text: '甲', size: 24, font: 'song', color: '#c00000' }] },
    } as never);
    const el = planOf(m, 0).elements.find((e) => e.hf)!;
    expect(el).toMatchObject({ size: 24, font: '宋体', color: '#c00000' });
  });

  it('没设字体就不带 `font`（别写出一个空字体名，那在 Word 里是「未知字体」）', () => {
    expect(foot('甲').font).toBeUndefined();
    expect(foot('甲').color).toBe('#333333');
  });
});
describe('装订栏进计划：三样都得带上（少一样就是导出件里少一截）', () => {
  it('字 / 密封线 / 剪刀位逐字段过去', () => {
    let m = blankModel();
    m = addEl(m, newElement('binding', 0, 20, 60, { h: 600 } as never));
    expect(planOf(m).elements[0]).toMatchObject({
      kind: 'binding',
      text: '密 封 线 内 不 要 答 题',
      dashed: true,
      scissors: true,
    });
  });

  it('关掉的那两样**显式给 false**（不写出去 Python 那头就是 not-given，两处默认值会分家）', () => {
    let m = blankModel();
    m = addEl(m, newElement('binding', 0, 20, 60, { h: 600, dashed: false, scissors: false } as never));
    expect(planOf(m).elements[0]).toMatchObject({ dashed: false, scissors: false });
  });
});
describe('🔴 表格**整件**进计划：格里的件住在 `grid[r][c].c` 里，**坐标是格内的**', () => {
  /** 计划里那一格的形状（只取这条用例要看的那几样）。 */
  type Cell = { c: { kind: string; x: number; y: number; src?: string }[] };
  /** 一个 1×1 表。`kids` 落在左上那一格里，坐标**相对那一格**。 */
  const box = (x: number, y: number, kids: ReturnType<typeof newElement>[], seed: Record<string, unknown> = {}) =>
    newElement('table', 0, x, y, { w: 400, h: 150, cols: 1, grid: [[{ children: kids }]], ...seed } as never);
  /** `planOf` 里第一批件：表格那一件的 `grid` 是个二维数组（被合并盖住的位置是 `null`）。 */
  const gridOf = (els: { kind: string }[], i = 0) =>
    (els[i] as unknown as { grid: (Cell | null)[][] }).grid;

  it('🔴 表格那一件**自己在计划里**，x/y/w/h 就是画布上那一份', () => {
    // 用户口径 2026-10-11「框线回来 + 导出成真 Word 表」：绝不摊成纸面上的绝对定位散件 ——
    // 摊平那条路（从前那个 `flatten`）已经整个删掉。
    let m = blankModel();
    const kid = newElement('image', 0, 10, 20, { w: 100, h: 30, src: 'data:image/png;base64,AA' } as never);
    m = addEl(m, box(200, 300, [kid]));
    const els = planOf(m).elements.filter((e) => !e.hf);
    expect(els.map((e) => e.kind)).toEqual(['table']);
    expect(els[0]).toMatchObject({ kind: 'table', x: 200, y: 300, w: 400, h: 150, cols: 1 });
  });

  it('🔴 格里的**图**落在 `grid[0][0].c` 里，**坐标是格内的**（不是纸面上的 210/320）', () => {
    // 格里的件与顶层件走**同一个** `elOf` —— 另写一份「格子版」的话，行内格式/公式/图片
    // 这几条路会立刻分家（症状是「格里的加粗没了」「格里是公式源码」，两边都不报错）。
    let m = blankModel();
    const kid = newElement('image', 0, 10, 20, { w: 100, h: 30, src: 'data:image/png;base64,AA' } as never);
    m = addEl(m, box(200, 300, [kid]));
    const cell = gridOf(planOf(m).elements.filter((e) => !e.hf))[0][0]!;
    expect(cell.c.map((e) => e.kind)).toEqual(['image']);
    // ⚠️ 10/20 正是件在**格内**的坐标：格内的件没有「绝对定位」这回事（python 那边把
    //    `w:framePr`/`w:tblpPr` 整个摘掉）—— 两者相加得到纸面位置是**排版引擎**的活，不是这里。
    expect(cell.c[0]).toMatchObject({ kind: 'image', x: 10, y: 20, src: 'data:image/png;base64,AA' });
  });

  it('🔴 表**一层层套** ⇒ 里层也是格内的件（一层都不丢，也不摊平）', () => {
    let m = blankModel();
    const deep = newElement('image', 0, 10, 20, { w: 100, h: 30, src: 'data:image/png;base64,AA' } as never);
    const mid = box(0, 60, [deep], { w: 380, h: 120 });
    m = addEl(m, box(200, 300, [mid]));
    const els = planOf(m).elements.filter((e) => !e.hf);
    // 外层那一张表在计划里（顶层）
    expect(els.map((e) => e.kind)).toEqual(['table']);
    // 里层那一张是**外层某一格里的件**，再往里才是那张图（各自都还是格内的坐标）
    const inner = gridOf(els)[0][0]!.c[0];
    expect(inner).toMatchObject({ kind: 'table', x: 0, y: 60 });
    const deepest = (inner as unknown as { grid: (Cell | null)[][] }).grid[0][0]!.c[0];
    expect(deepest).toMatchObject({ kind: 'image', x: 10, y: 20 });
  });

  it('🔴 格里的**文字**在格里（`c` 里那一条），纸面上**不再另发一份**', () => {
    // 「格里的文字摊到纸面上」与「整件进计划」两条路并存的话，同一句话在 Word 里
    // **印两遍**（一遍在表格里、一遍浮在纸面上），而两边都不报错。
    let m = blankModel();
    const kid = newElement('text', 0, 10, 20, { w: 100, h: 30, text: '题干' } as never);
    m = addEl(m, box(200, 300, [kid]));
    const els = planOf(m).elements.filter((e) => !e.hf);
    expect(els).toHaveLength(1);
    expect(els[0].kind).toBe('table');
    const cell = gridOf(els)[0][0]!;
    expect(cell.c).toHaveLength(1);
    expect(cell.c[0]).toMatchObject({ kind: 'text', x: 10, y: 20 });
    expect((cell.c[0] as unknown as { runs: unknown }).runs).toEqual([{ text: '题干' }]);
  });

  /* **旋转**（用户口径 2026-10-13 第一百零九轮「实施表格旋转」＋「导出 word 就保持一样的吗」
     ⇒ 答案是**一样**）：计划里带 `angle`，python 那边照它把整张表塞进 DrawingML 浮动文本框。
     ⚠️ `0` / 没这个键 ⇒ 计划里**一个键都不多**（存量文件的计划逐字节不变，这一族有逐字节闸）。 */
  it('🔴 转过的那张表 ⇒ 计划里带 `angle`；没转 ⇒ 一个键都不多', () => {
    const one = (seed: Record<string, unknown>) => planOf(addEl(blankModel(), box(200, 300, [], seed))).elements[0]!;
    const t = (e: unknown) => e as unknown as { angle?: number };
    expect('angle' in t(one({}))).toBe(false);
    expect('angle' in t(one({ angle: 0 }))).toBe(false);
    expect(t(one({ angle: 30 })).angle).toBe(30);
    // 负角照带（模型不归一，只按面板上那个数说话）
    expect(t(one({ angle: -90 })).angle).toBe(-90);
  });

  it('🔴 格里的**表**照样不带 `angle`（`w:tc` 里没有可用的锚定方式）；格里的**图**照带', () => {
    let m = blankModel();
    const inner = newElement('table', 0, 10, 20, { w: 100, h: 60, cols: 1, angle: 30 } as never);
    const pic = newElement('image', 0, 10, 100, { w: 100, h: 30, src: 'data:image/png;base64,AA', angle: 30 } as never);
    m = addEl(m, box(200, 300, [inner, pic]));
    const cell = gridOf(planOf(m).elements.filter((e) => !e.hf))[0][0]!;
    const at = (k: string) => cell.c.find((e) => e.kind === k) as unknown as { angle?: number };
    expect('angle' in at('table')).toBe(false);
    expect(at('image').angle).toBe(30);
  });
});

describe('🔴 格里的件**纵向对齐烘进格内坐标**：靠 `y` 下移（缺省一动不动）', () => {
  // 用户口径 2026-10-11「表格导出还是不正确」。画布把格里的件**绝对定位**，并按这一格的
  // `valign` 整体挪一段（`cellContentOffset`：居中挪一半、靠底全挪）—— 计划里那对 `x`/`y`
  // 的口径是「**画布画在哪儿**」。这一段不烘进坐标的话，靠底那一格的整片内容在导出件里会
  // **整体往上跑一截**（四张图各住一格时，表现为「图高低不齐、图下的字母标签串到别处」）。
  // ⚠️ python 那头对**带坐标的格子**不写 `w:vAlign`（坐标里已经含着了）—— 并且两边都不报错。
  // ⚠️ `x` 恒不动：横向那件事由排版器做掉了，这里再加一次就是**重复偏移**。
  const kid = newElement('image', 0, 10, 20, { w: 100, h: 30, src: 'data:image/png;base64,AA' } as never);
  /** 一个 1×1 表：行高 150、格里的件只要 53（20 + 30 + 缺省下边距 3）⇒ 富余 97。 */
  const box = (valign?: string) =>
    newElement('table', 0, 200, 300, {
      w: 400, h: 150, cols: 1,
      grid: [[{ children: [kid], ...(valign ? { valign } : {}) }]],
    } as never);
  const kidIn = (valign?: string) =>
    (planOf(addEl(blankModel(), box(valign))).elements[0] as unknown as {
      grid: { c: { x: number; y: number }[] }[][];
    }).grid[0][0]!.c[0];

  it('缺省 / `start` / `stretch` ⇒ `y` 就是件在格内那个数（老计划逐字节不变）', () => {
    expect(kidIn()).toMatchObject({ x: 10, y: 20 });
    expect(kidIn('start')).toMatchObject({ x: 10, y: 20 });
    expect(kidIn('stretch')).toMatchObject({ x: 10, y: 20 });
  });

  it('居中 ⇒ 下移富余的一半（97 ⇒ +48）；靠底 ⇒ 全挪下去（+97）', () => {
    expect(kidIn('center')).toMatchObject({ x: 10, y: 68 });
    expect(kidIn('end')).toMatchObject({ x: 10, y: 117 });
  });

  it('🔴 阴性对照：格子里**没有富余** ⇒ 一动不动 —— 否则「贴底」会把件推出格子外', () => {
    const tight = newElement('table', 0, 200, 300, {
      w: 400, h: 53, cols: 1, grid: [[{ children: [kid], valign: 'end' }]],
    } as never);
    const one = (planOf(addEl(blankModel(), tight)).elements[0] as unknown as {
      grid: { c: { y: number }[] }[][];
    }).grid[0][0]!.c[0];
    expect(one.y).toBe(20);
  });
});

describe('🔴 「自由」格里**两颗对齐都不落计划**（第八十二轮：置灰就要连导出一起不认）', () => {
  // 用户口径 2026-10-11 第八十二轮：「设置成自由后应该要禁用对齐方式，**不受对齐方式约束**」，
  // 追问定的是「置灰 ＋ **彻底不生效**」。画布那一侧由 `cellAlignOf` / `cellContentOffset` 管，
  // Word 这一侧是另外两句 —— `w:jc`（这一格的 `align` → 文字块的 `align`）与 `w:vAlign`
  // （这一格的 `valign` → 格子的 `va`）。**两处各写一套的症状**就是这一轮要治的那个：
  // **画布上灰了、导出的 Word 里还在居中**（两边都不报错）。
  /** 一格里的文字件：`align` 缺省时**计划里会补成 `'left'`**（`docxTextOf` 那句
   *  `align: el.align ?? 'left'`）—— 所以「格子那一档没落上去」的读数就是 `'left'`/件自己那个值，
   *  不是「键不存在」。 */
  const text = (align?: string) => newElement('text', 0, 0, 0, { w: 380, h: 30, text: '甲', ...(align ? { align } : {}) } as never);
  /** 一个 1×1 表：`cells` 盖在那一格上（`layout` / `align` / `valign` 三选几）。
   *  ⚠️ 表的 `h` 给 150（内容只要 33）⇒ **真的有富余**，`valign` 那一条才量得出东西。 */
  const one = (cell: Record<string, unknown>, kid = text()) =>
    addEl(blankModel({ paper: 'A4' }), newElement('table', 0, 0, 0, {
      w: 400, h: 150, cols: 1, grid: [[{ children: [kid], ...cell }]],
    } as never));
  type Cell = { va?: string; c: { align?: string }[] };
  const cellIn = (m: ReturnType<typeof blankModel>) =>
    (planOf(m).elements[0] as unknown as { grid: (Cell | null)[][] }).grid[0][0]!;

  it('`align` 不落 `w:jc` —— 但**只掐格子那一档**（文字件自己写的那一份照旧落）', () => {
    // 🔴 三档一起看才分得清是哪一档被掐了（件自己那份写的是 `right`，与格子那份 `center` 分得开）：
    //   ① 竖排 + 格子「中」 ⇒ 中了（格子那一档**赢**，件自己那份被盖过）—— 阴性对照；
    //   ② 自由 + 格子「中」 ⇒ **不是「中」**（格子那一档整片不认）；
    //   ③ 自由 + 件自己写「右」 ⇒ 右（**件自己那一份不许被顺手带走**：自由档说的是「件按
    //      自己的坐标摆」，不是「件里面的字不许有对齐」——两者一起掐的话，用户在自由格里
    //      设过的字对齐会在导出件里凭空消失）。
    expect(cellIn(one({ layout: 'column', align: 'center' }, text('right'))).c[0].align).toBe('center');
    expect(cellIn(one({ layout: 'stack', align: 'center' }, text('right'))).c[0].align).toBe('right');
    expect(cellIn(one({ layout: 'stack', align: 'center' })).c[0].align).toBe('left'); // 缺省就是「左」
  });

  it('`valign` 不落 `w:vAlign`（阴性对照：竖排下照落 `bottom`）', () => {
    expect(cellIn(one({ layout: 'column', valign: 'end' })).va).toBe('bottom');
    expect(cellIn(one({ layout: 'stack', valign: 'end' })).va).toBeUndefined();
  });
});

describe('🔴 表格逐格形状进计划：底纹 / 逐格边框 / 斜线 / 内边距 / 表头行', () => {
  const RED = { style: 'solid' as const, weight: 2, color: '#ff0000' };
  const BLUE = { style: 'dashed' as const, weight: 1, color: '#0000ff' };
  /** 一张 2×2 的表，`cells[r][c]` 盖在那一格的缺省上（`null` = 不动）。
   *  ⚠️ `newElement('table')` 自 2026-10-11 起**自带「网格」边框** ⇒ 缺省这一份把键**删掉**
   *  （仓库口径「清除用删空字段」），要用边框的用例自己写。 */
  const table2 = (cells: Record<string, unknown> = {}, seed: Record<string, unknown> = {}) => {
    const grid = [0, 1].map((r) => [0, 1].map((c) => ({ children: [], ...(cells[`${r}${c}`] as object) })));
    const t = newElement('table', 0, 0, 0, { w: 400, h: 100, cols: 2, grid, ...seed } as never);
    // ⚠️ 只有在 `seed` **没给** `border` 时才删（`seed` 给的那份是要用的）
    if (!('border' in seed)) delete (t as { border?: unknown }).border;
    return addEl(blankModel({ paper: 'A4' }), t);
  };
  /** 计划里那一格。 */
  type Cell = Record<string, unknown> & { c: unknown[] };
  const cellAt = (m: ReturnType<typeof blankModel>, r: number, c: number) =>
    (planOf(m).elements[0] as unknown as { grid: (Cell | null)[][] }).grid[r][c]!;

  it('底纹 / 纵向对齐 / 表头行 三个键各自落位', () => {
    const m = table2({ '00': { fill: '#fff2cc', valign: 'end' } }, { headRows: 1 });
    expect(cellAt(m, 0, 0)).toMatchObject({ fill: '#fff2cc', va: 'bottom', c: [] });
    expect((planOf(m).elements[0] as { headRows?: number }).headRows).toBe(1);
    // 没设的格子**一个键都不多**（不是写一个白底 / 顶对齐）
    expect(cellAt(m, 1, 1).fill).toBeUndefined();
    expect(cellAt(m, 1, 1).va).toBeUndefined();
  });

  it('`headRows` 没给 / 0 ⇒ 计划里连这个键都没有（老 `.ick` 逐字段不变）', () => {
    expect((planOf(table2()).elements[0] as { headRows?: number }).headRows).toBeUndefined();
    expect((planOf(table2({}, { headRows: 0 })).elements[0] as { headRows?: number }).headRows).toBeUndefined();
  });

  it('逐格内边距只在**与表级不同**时才带（一样的话交给 `w:tblCellMar`）', () => {
    const same = table2({ '00': { padT: 3 } });
    expect(cellAt(same, 0, 0).pad).toBeUndefined(); // 表级缺省就是 3 ⇒ 与表级一致

    const diff = table2({ '00': { padT: 9 } });
    expect(cellAt(diff, 0, 0).pad).toEqual({ t: 9, r: 3, b: 3, l: 3 });
    // 只给一个数就是**四边一套**（`pad`），一样要落进 `pad`
    expect(cellAt(table2({ '00': { pad: 12 } }), 0, 0).pad).toEqual({ t: 12, r: 12, b: 12, l: 12 });
  });

  it('🔴 逐格边框**只在与表级有差时**才带；带了就**四条边全给**（没线的写 `null`）', () => {
    // 表级一条线都没有 ⇒ 这一格写一条就是「有差」
    const m = table2({ '00': { border: { top: RED } } });
    // 🔴 **字段名要换**：模型那边叫 `weight`，python 的 `_line_bdr` 读的是 **`width`** ——
    //    不换的话用户设的 2px 粗细在导出件里落到缺省 1px，而两边都不报错。
    expect(cellAt(m, 0, 0).border).toEqual({
      top: { style: 'solid', width: 2, color: '#ff0000' },
      right: null,
      bottom: null,
      left: null,
    });
    // ⚠️ `null` 与「缺这个键」**不是一回事**：前者是「这条边明说不画」（python 落 `w:val="nil"`），
    //    后者是「没这一档」（落缺省 1px 实线）—— 少写 null 的话表级那条线会从缝里漏出来。
    expect(cellAt(m, 1, 1).border).toBeUndefined();
  });

  it('🔴 表级与逐格**一模一样** ⇒ 一个 `border` 键都不带（逐格那份会盖过 `w:tblBorders`）', () => {
    const m = table2(
      { '00': { border: { top: RED, right: BLUE, bottom: BLUE, left: RED } } },
      { border: { outer: RED, inner: BLUE } },
    );
    // (0,0) 的四条边：上/左 = 外沿红、右/下 = 内线蓝 —— 与它自己写的那四条**逐条相同**
    expect(cellAt(m, 0, 0).border).toBeUndefined();
  });

  it('斜线表头带**颜色**（取这一格上边那条线，与画布 `diagHtml` 同一份判据）', () => {
    const m = table2({ '00': { diag: 'both' } }, { border: { outer: RED, inner: BLUE } });
    // 上边是外沿 ⇒ 红
    expect(cellAt(m, 0, 0)).toMatchObject({ diag: 'both', diagColor: '#ff0000' });
    // 阴性对照：没设斜线 ⇒ 两个键都不带（别留下一个孤零零的颜色）
    const plain = table2({}, { border: { outer: RED } });
    expect(cellAt(plain, 0, 0).diag).toBeUndefined();
    expect(cellAt(plain, 0, 0).diagColor).toBeUndefined();
  });

  it('逐列宽 / 逐行高跟着进计划（`colWpx` / `rowHpx`，python 落 `gridCol` / `trHeight`）', () => {
    const t0 = (planOf(table2()).elements[0] as { colWpx?: number[]; rowHpx?: number[] });
    expect(t0.colWpx).toEqual([200, 200]); // 没设占比 ⇒ 均分
    const m = table2({}, { colW: [1, 3] });
    const t = planOf(m).elements[0] as { colWpx?: number[]; rowHpx?: number[] };
    expect(t.colWpx).toEqual([100, 300]);
    expect(t.rowHpx).toEqual([50, 50]);
  });

  /* ---- 逐行列宽（`colWpxByRow`）—— 用户口径 2026-10-11「只需要拖动选中格子的边框」 ----
   *
   *  Word 的 `w:tblGrid` 是**整表一套列**，逐行的表在 OOXML 里只能落成
   *  **「所有行边界的并集」当 `tblGrid` ＋ 逐格 `w:tcW` / `w:gridSpan` ＋ `tblLayout=fixed`**
   *  （python 的 `_span_u` / `_span_w` 就是干这个的）。
   *  🔴 上面那条是**阴性对照**：规整的表**不许**多出这个键（存量 `.ick` 逐字节不变）。 */

  it('🔴 逐行的表 ⇒ 多带 `colWpxByRow`（**逐行各一份**），`colWpx` 仍是它自己那份缺省', () => {
    const m = table2({}, {
      colWByRow: [
        [1, 3],
        [1, 1],
      ],
    });
    const t = planOf(m).elements[0] as { colWpx?: number[]; colWpxByRow?: number[][] };
    expect(t.colWpxByRow).toEqual([
      [100, 300],
      [200, 200],
    ]);
    // `colWpx` 照旧（没设 `colW` ⇒ 均分）：python 那边只有并集那一路读 `colWpxByRow`
    expect(t.colWpx).toEqual([200, 200]);
  });

  it('阴性对照：规整的表连这个键都没有（老计划逐字段不变）', () => {
    expect((planOf(table2()).elements[0] as { colWpxByRow?: unknown }).colWpxByRow).toBeUndefined();
    expect((planOf(table2({}, { colW: [1, 3] })).elements[0] as { colWpxByRow?: unknown }).colWpxByRow).toBeUndefined();
  });

  it('阴性对照：`colWByRow` 长度对不上行数 ⇒ 当「没设」（不许只带上半截）', () => {
    const t = planOf(table2({}, { colWByRow: [[1, 3]] })).elements[0] as { colWpxByRow?: unknown };
    expect(t.colWpxByRow).toBeUndefined();
  });
});

describe('🔴 底图进计划：**排在最前**（DOCX 的 framePr 与 PPTX 的形状都是「后面的压前面的」）', () => {
  const PX = 'data:image/png;base64,AA';
  it('整页底图在最前，页眉页脚仍跟在正文后面', () => {
    const m = setSetup(blankModel({ paper: 'A4' }), {
      background: { src: PX },
      footer: { slots: [{ text: '甲' }] },
    } as never);
    const els = planOf(m, 0).elements;
    expect(els[0]).toMatchObject({ kind: 'image', bg: true, x: 0, y: 0, w: 794, h: 1123 });
    expect(els.some((e) => e.hf)).toBe(true);
  });

  it('页眉底图铺在上边距那条带子上（纸宽 × 上边距）', () => {
    const m = setSetup(blankModel({ paper: 'A4' }), { header: { slots: [], background: { src: PX } } } as never);
    expect(planOf(m, 0).elements[0]).toMatchObject({ kind: 'image', bg: true, y: 0, w: 794, h: 56 });
  });

  it('没设底图 ⇒ 计划里一张 `bg` 都没有', () => {
    expect(planOf(blankModel({ paper: 'A4' }), 0).elements.filter((e) => (e as { bg?: boolean }).bg)).toHaveLength(0);
  });
});

/** 2026-10-08 补的三样（格线 / 涂卡区 / 三角形）**必须进导出计划**
 *  （第四样**描红**已于 2026-10-10 按用户口径整族撤掉）。
 *
 *  漏一边的症状是「画布上有、导出件里没有」，两边都不报错 —— 所以逐字段钉在这儿：
 *  Python 那边的 `canvas_docx.py` 就是照这份计划画的
 *  （那两侧的真机判据在 `resources/office-service/tests/test_canvas_new_elements.py`）。 */
describe('新补的三样要进计划（不然导出件里就少东西）', () => {
  it('格线：变体 + 行列 + 线色线粗都带过去（格子边长由那边按框算）', () => {
    const m = model({}, (x) => addEl(x, newElement('grid', 0, 10, 20, { variant: 'fourline', cols: 1, rows: 3 } as never)));
    const el = planOf(m).elements[0];
    expect(el).toMatchObject({ kind: 'grid', variant: 'fourline', cols: 1, rows: 3, weight: 1, x: 10, y: 20 });
  });

  it('涂卡区：整套排法参数原样带过去（选择题与考号两档）', () => {
    const m = model({}, (x) => addEl(x, newElement('bubbles', 0, 0, 0, { variant: 'digits', to: 9 } as never)));
    expect(planOf(m).elements[0]).toMatchObject({ kind: 'bubbles', variant: 'digits', to: 9, shape: 'box', showNumbers: true });
  });

  it('三角形：形状的 `variant` 本来就是透传的（这一格是给「以后再加变体」留的阴性对照）', () => {
    const m = model({}, (x) => addEl(x, newElement('shape', 0, 0, 0, { variant: 'triangle' } as never)));
    expect(planOf(m).elements[0]).toMatchObject({ kind: 'shape', variant: 'triangle' });
  });

  it('🔴 线条族那三条**出口时压平**（Word 的 `line` 预置画的是框的对角线，240×20 发过去就斜 4.8°）', () => {
    const m = model({}, (x) => addEl(x, newElement('shape', 0, 100, 200, { variant: 'lineArrow', w: 240, h: 20 } as never)));
    // 框心一个像素不挪（画布上那条横线就在 200 + 20/2 = 210 上）
    expect(planOf(m).elements[0]).toMatchObject({ kind: 'shape', variant: 'lineArrow', x: 100, y: 209, w: 240, h: 2 });
    // 阴性对照：`elbow` 是折线，框高是它的**形状** —— 一个数都不许动
    const elbow = model({}, (x) => addEl(x, newElement('shape', 0, 100, 200, { variant: 'elbow', w: 200, h: 140 } as never)));
    expect(planOf(elbow).elements[0]).toMatchObject({ variant: 'elbow', x: 100, y: 200, w: 200, h: 140 });
  });
});

/** **文字件的垂直对齐**（用户口径 2026-10-10「文字框要支持水平和垂直对齐方式」）：
 *  这一期只补**纵向**（横向的 `align` 早就有，落 `w:jc`）。
 *
 *  `w:framePr` 的属性表里**没有**「内容在框高里纵向对齐」那一档（`w:vAlign` 只有单元格才有）
 *  ⇒ 用这一族既有的**挪坐标**手法：算出框里的富余（`el.h` − 内容实际要高），
 *  居中挪一半、靠底全挪。⚠️ 这是近似（量高用客户端那套估算），只能做到「看起来在那儿」。
 *
 *  🔴 最要紧的是**阴性对照**：不设 `valign`（以及设成等于缺省的 `start`/`stretch`）时，
 *  `y` 必须**一个字节都不动** —— 老文字件在 Word 里的位置不能因为这一期而变。
 *  把 `textValignOf` 开头那个条件去掉 ⇒ 第一条用例当场红。
 *
 *  🔴 **2026-10-11 补的那一半**（用户口径「文本组件导出不正确」）：挪了 `y` 就得**同时把
 *  `h` 收成内容高**。`w:framePr` 的 `w:h` 是框的高，而 Word/WPS 认「页锚定的框不许挂出
 *  纸面」，框一越出页底它就把**整个框往上拉**（实测越 46.5px 拉 46px，字跟着跑）。
 *  把 `h: va.hug` 那一句去掉 ⇒ 本 describe 最后一条用例当场红，其余照旧绿。 */
describe('🔴 文字件的垂直对齐进计划：靠 `y` 下移（缺省一动不动）', () => {
  /** 一件文字：`body` 档（14px、行高 1.45 ⇒ 内容高 21px），框给 `h` 决定有多少富余。 */
  const el0 = (h: number, seed: Record<string, unknown> = {}) =>
    planOf(
      model({}, (x) => addEl(x, newElement('text', 0, 100, 80, { text: '甲', w: 100, h, ...seed } as never))),
    ).elements[0];

  it('缺省 / `start` / `stretch` ⇒ `y` 就是模型里那个数（老件逐字节不变）', () => {
    expect(el0(81).y).toBe(80);
    expect(el0(81, { valign: 'start' }).y).toBe(80);
    expect(el0(81, { valign: 'stretch' }).y).toBe(80);
  });

  it('居中 ⇒ 下移富余的一半（81 − 21 = 60 ⇒ +30）', () => {
    expect(el0(81, { valign: 'center' }).y).toBe(110);
  });

  it('靠底 ⇒ 富余全挪下去（+60）', () => {
    expect(el0(81, { valign: 'end' }).y).toBe(140);
  });

  it('框里没有富余（h ≤ 内容高）⇒ 不动 —— 否则「贴底」会把字推出框外', () => {
    expect(el0(21, { valign: 'end' }).y).toBe(80);
    expect(el0(10, { valign: 'center' }).y).toBe(80);
  });

  it('空文字（量不出高）⇒ 不动', () => {
    expect(el0(81, { text: '', valign: 'end' }).y).toBe(80);
    expect(el0(81, { text: '   ', valign: 'center' }).y).toBe(80);
  });

  it('🔴 挪了 `y` 就得把框高收成内容高：居中 ⇒ [y,h] = [110,21]、靠底 ⇒ [140,21]', () => {
    expect([el0(81, { valign: 'center' }).y, el0(81, { valign: 'center' }).h]).toEqual([110, 21]);
    expect([el0(81, { valign: 'end' }).y, el0(81, { valign: 'end' }).h]).toEqual([140, 21]);
    // 框的**下缘**与挪之前一模一样（140 + 21 = 80 + 81）—— 变的只有上缘
    expect(el0(81, { valign: 'end' }).y! + el0(81, { valign: 'end' }).h!).toBe(80 + 81);
  });

  it('🔴 没挪的件 `h` 一个字节都不动（老计划逐字节不变）', () => {
    expect(el0(81).h).toBe(81);
    expect(el0(81, { valign: 'start' }).h).toBe(81);
    expect(el0(81, { valign: 'stretch' }).h).toBe(81);
    // 没有富余 / 量不出高 ⇒ 也不收（收成 21 / 0 就把字推出框外了）
    expect(el0(21, { valign: 'end' }).h).toBe(21);
    expect(el0(10, { valign: 'center' }).h).toBe(10);
    expect(el0(81, { text: '', valign: 'end' }).h).toBe(81);
  });
});

/** **页锚定的框不许挂出纸面**（`frameHOf`）：框底一越过纸底，Word/WPS 就把整框往上拉，
 *  拉的正是越出去那一截，框里的字跟着跑。实测两次（见 `frameHOf` 的注）。
 *
 *  🔴 阴性对照：**不越界的件 `h` 一动不动**（现在仓里所有件都不越界）——
 *  把 `frameHOf` 里那半句去掉，第一条用例红；把整段夹取改成「一律夹」，
 *  后两条（刚好贴纸底 / 不越界）当场红。 */
describe('🔴 文字件的框高夹进纸里（挂出纸面会被 Word 拉回来）', () => {
  /** 一件文字，摆在纸底附近：A4 竖的纸高 1122.5px（`Math.floor` ⇒ 1122）。 */
  const at = (y: number, h: number, seed: Record<string, unknown> = {}) =>
    planOf(model({ paper: 'A4' }, (m) => addEl(m, newElement('text', 0, 100, y, { text: '甲', w: 100, h, ...seed } as never))))
      .elements[0];

  it('顶对齐、框底越出纸面 ⇒ 夹到纸底（1000 + 300 ⇒ h=122，正好到 1122）', () => {
    expect([at(1000, 300).y, at(1000, 300).h]).toEqual([1000, 122]);
  });

  it('靠底那件：挪完再夹 —— 收成内容高之后本来就在纸里，夹不动它（h=21 不是 76）', () => {
    expect([at(944, 123, { valign: 'end' }).y, at(944, 123, { valign: 'end' }).h]).toEqual([1046, 21]);
  });

  it('🔴 不越界的件 `h` 一动不动（老计划逐字节不变）', () => {
    expect(at(0, 100).h).toBe(100);
    expect(at(1000, 100).h).toBe(100);
    expect(at(1122, 1).h).toBe(1); // 框底正好落在纸底那条线上 ⇒ 不动
  });
});

/* **竖排**（用户口径 2026-10-13 第一百一十五轮追问：「**要，Word 里也真竖**」）：
   计划里带 `vertical: true`，python 那头照它发**浮动文本框 ＋ `wps:bodyPr@vert="eaVert"`**
   （`canvas_docx.py` 的 `_box_text_box`）—— **不是**段落那句 `w:textDirection`：
   真机实测那句话**只有真 Word 认、WPS 一个字都不认**，而 `.docx` 在这台机器上的裁判是 WPS。
   ⚠️ 这一份只管**计划**里那一位在不在（落成什么 XML 是 python 那边的单测管，
   `tests/test_canvas_new_elements.py`）。
   ⚠️ 没这一位 ⇒ 计划里**一个键都不多**（存量文件的计划逐字节不变，这一族有逐字节闸）。 */
describe('🔴 文字件的**竖排**进计划：`vertical` 那一位（「Word 里也真竖」）', () => {
  /** 一件文字：`body` 档、框给 `h`。 */
  const el0 = (seed: Record<string, unknown> = {}) =>
    planOf(model({}, (x) => addEl(x, newElement('text', 0, 100, 80, { text: '甲', w: 100, h: 30, ...seed } as never))))
      .elements[0] as unknown as { vertical?: boolean };

  it('缺省 / `false` ⇒ 计划里**一个键都不多**（老计划逐字节不变）', () => {
    expect('vertical' in el0()).toBe(false);
    expect('vertical' in el0({ verticalText: false })).toBe(false);
  });

  it('竖排 ⇒ 计划里带 `vertical: true`', () => {
    expect(el0({ verticalText: true }).vertical).toBe(true);
  });

  it('🔴 与 `angle` 并肩照带（竖排 ＋ 转过 ⇒ 两位都在：先按竖排排版，再把整个文本框转过去）', () => {
    const both = el0({ verticalText: true, angle: 30 }) as unknown as { vertical?: boolean; angle?: number };
    expect(both.vertical).toBe(true);
    expect(both.angle).toBe(30);
  });

  it('🔴 格里的**文字**件**也带**这一位（与 `angle` 那条边界不同：`w:textDirection` 在 `w:tc` 里本来就合法）', () => {
    const kid = newElement('text', 0, 10, 20, { w: 80, h: 28, text: '甲', verticalText: true } as never);
    const m = addEl(
      blankModel(),
      newElement('table', 0, 100, 200, { w: 400, h: 53, cols: 1, grid: [[{ children: [kid] }]] } as never),
    );
    const els = planOf(m).elements.filter((e) => !e.hf);
    const cell = (els[0] as unknown as { grid: { c: { kind: string }[] }[][] }).grid[0][0]!;
    const inner = cell.c.find((e) => e.kind === 'text') as unknown as { vertical?: boolean };
    expect(inner.vertical).toBe(true);
  });
});

/* **连通（链上）的文字**（用户口径 2026-10-13「使用了连通的文本导出 word 版式和内容都有丢失」）：
   模型里是 `contNext`（真相）/ `contOf`（派生的回指针）两位（见 `i-canvas-chain.ts`），
   计划里收成**一位** `chained`，python 那头照它把这一件塞进**定尺浮框**
   （`canvas_docx.py` 的 `_text_el` ⇒ `_box_text_box`）。
   🔴 **为什么必须告诉导出一声**：链上的字是**故意塞多的**（`distributeChains` 把装不下的
   余量推进下一件），画布 `.blk` 是 `overflow:hidden`、**在框沿上裁**；而导出走 `w:framePr`
   那一套**没有这个裁切** —— `framePr` 不写 `w:hRule` 就是 `auto`，框随内容长高，
   字一路淌到纸外压在页脚上（XML 里一个字不少，丢的是**版面**）。
   ⚠️ 不在链上 ⇒ 计划里**一个键都不多**（存量文件的计划逐字节不变，这一族有逐字节闸）。 */
describe('🔴 连通（链上）的文字进计划：`chained` 那一位', () => {
  const el0 = (seed: Record<string, unknown> = {}) =>
    planOf(model({}, (x) => addEl(x, newElement('text', 0, 100, 80, { text: '甲', w: 100, h: 30, ...seed } as never))))
      .elements[0] as unknown as { chained?: boolean };

  it('缺省 ⇒ 计划里**一个键都不多**（老计划逐字节不变）', () => {
    expect('chained' in el0()).toBe(false);
    // 空串 / `undefined` 都当「不在链上」（`relinkOf` 会把末件的 `contNext` 清成 undefined）
    expect('chained' in el0({ contNext: undefined, contOf: undefined })).toBe(false);
    expect('chained' in el0({ contNext: '', contOf: '' })).toBe(false);
  });

  it('🔴 `contNext` / `contOf` **任一位在** ⇒ `chained: true`（链首只有 contNext、链尾只有 contOf、中间两位都有）', () => {
    expect(el0({ contNext: 'b' }).chained).toBe(true);
    expect(el0({ contOf: 'a' }).chained).toBe(true);
    expect(el0({ contNext: 'b', contOf: 'a' }).chained).toBe(true);
  });

  it('🔴 与 `angle` / 竖排并肩照带（转过且连通 ⇒ 三位都在：一个框、框里多段、框体照样转）', () => {
    const both = el0({ contNext: 'b', angle: 30, verticalText: true }) as unknown as {
      chained?: boolean;
      angle?: number;
      vertical?: boolean;
    };
    expect(both.chained).toBe(true);
    expect(both.angle).toBe(30);
    expect(both.vertical).toBe(true);
  });

  it('🔴 格里的**文字**件**也带**这一位（浮不动是 python 那边判 `in_cell` 的事，计划层不必重判一次）', () => {
    const kid = newElement('text', 0, 10, 20, { w: 80, h: 28, text: '甲', contNext: 'zzz' } as never);
    const m = addEl(
      blankModel(),
      newElement('table', 0, 100, 200, { w: 400, h: 53, cols: 1, grid: [[{ children: [kid] }]] } as never),
    );
    const els = planOf(m).elements.filter((e) => !e.hf);
    const cell = (els[0] as unknown as { grid: { c: { kind: string }[] }[][] }).grid[0][0]!;
    const inner = cell.c.find((e) => e.kind === 'text') as unknown as { chained?: boolean };
    expect(inner.chained).toBe(true);
  });
});