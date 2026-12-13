/** **页眉页脚**的钉子。它错了的症状是**纸上那行字不对**（页码串位、两栏卷左右两个页码反了），
 *  而这类错在预览里一眼看不出（数字都长得差不多）。
 *
 *  最值钱的两条：**公式拼对了**（尤其 `{colPage}` 那个「栏页」语义）· **槽位摆对了**（一栏一槽）。
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_HF_OFFSET,
  HF_BASE_FONT,
  HF_PRESETS,
  contentGeometryOf,
  flatOf,
  hfBoxesOf,
  filledSlotsOf,
  hfCtxOf,
  hfHtml,
  hfLinesOf,
  hfPageBoxes,
  hfRichHtml,
  hfRunsOf,
  hfSizeOf,
  hfSlotBox,
  hfWrappedLines,
  hfTextOf,
  pageBgHtml,
  tiptapOf,
} from './i-canvas-hf';
import { columnsOf, pageGeometryOf, type ICanvasColumnSpec } from './i-canvas-geometry';
import { modelDocHtml, renderModel } from './i-canvas-html';
import { addEl, blankModel, geometryOfPage, newElement, setPageSetup, setPages, setSetup, setupOfPage } from './i-canvas-doc';
import type { ICanvasDocModel } from './i-canvas-model';

const A4 = pageGeometryOf({ paper: 'A4', margin: 56 }); // 794×1123，版心 682×1011
const TWO = columnsOf({ cols: 2, colGap: 24 })!; // 栏宽 329 / 间距 24

describe('公式拼接：{page} {colPage} 那一套', () => {
  const ctx = { page: 3, pages: 8, cols: 2, col: 1, title: '数学卷' };

  it('物理页号 / 总页数', () => {
    expect(hfTextOf('第 {page} 页 / 共 {pages} 页', ctx)).toBe('第 3 页 / 共 8 页');
  });

  it('🔴 **栏页**：两栏卷「同一张纸上左右两个页码」就靠它 —— 左栏是第 5 页、右栏是第 6 页', () => {
    expect(hfTextOf('第 {colPage} 页', { ...ctx, page: 3, col: 1 })).toBe('第 5 页');
    expect(hfTextOf('第 {colPage} 页', { ...ctx, page: 3, col: 2 })).toBe('第 6 页');
    expect(hfTextOf('{colPage} / {colPages}', ctx)).toBe('5 / 16');
  });

  it('栏序 / 栏数 / 文件名', () => {
    expect(hfTextOf('第 {col} 栏 / 共 {cols} 栏', ctx)).toBe('第 1 栏 / 共 2 栏');
    expect(hfTextOf('{title}', ctx)).toBe('数学卷');
    expect(hfTextOf('{title}', { ...ctx, title: undefined })).toBe(''); // 不给就留空，不显示 {title}
  });

  it('🔴 **认不出来的占位符原样留着**（写错一个尖括号不该把整段吞掉）', () => {
    expect(hfTextOf('{page} {啥} {Page}', ctx)).toBe('3 {啥} {Page}');
  });

  it('常用那几颗都是模板，拼得出来（两栏卷第 1 页）', () => {
    const one = { page: 1, pages: 4, cols: 2, col: 1 };
    expect(HF_PRESETS.map((p) => hfTextOf(p, one))).toEqual([
      '第 1 页',
      '1 / 4',
      '第 1 页 / 共 4 页',
      '1 / 8',
      '第 1 页 / 共 8 页',
    ]);
    expect(hfTextOf(HF_PRESETS[4], { ...one, col: 2 })).toBe('第 2 页 / 共 8 页');
  });
});

describe('槽位：一栏一个槽', () => {
  it('一个槽 = **整幅**（不分栏时也是它）', () => {
    expect(hfSlotBox(A4, null, 1, 0)).toEqual({ x: 0, w: 682 });
    expect(hfSlotBox(A4, TWO, 1, 0)).toEqual({ x: 0, w: 682 });
  });

  it('两个槽 = 按栏切（第 2 槽正好挪一个「栏宽 + 栏间距」）', () => {
    expect(hfSlotBox(A4, TWO, 2, 0)).toEqual({ x: 0, w: 329 });
    expect(hfSlotBox(A4, TWO, 2, 1)).toEqual({ x: 353, w: 329 });
  });
});

describe('画进纸里：位置、对齐、空槽', () => {
  const ctx = { page: 1, pages: 2, cols: 1, title: '卷' };

  it('全都空 ⇒ 一个字都不画', () => {
    expect(hfHtml(undefined, 'footer', A4, null, ctx)).toBe('');
    expect(hfHtml({ slots: [null, { text: '  ' }] }, 'footer', A4, null, ctx)).toBe('');
  });

  it('🔴 页脚在**版心底之下**、页眉在**版心顶之上**（都在页边距里，与 Word 一个意思）', () => {
    // ⚠️ 位置量的是**盒子**（`hfBoxesOf`）而不是拼出来的字符串：HTML 那边现在锚的是 `bottom`
    //    （见 `hfBoxesHtml` 那段），字符串里读不出 y 了
    const foot = hfBoxesOf({ slots: [{ text: '第 {page} 页' }] }, 'footer', A4, null, ctx)[0];
    const head = hfBoxesOf({ slots: [{ text: '卷头' }] }, 'header', A4, null, ctx)[0];
    expect(foot.y).toBe(56 + 1011 + DEFAULT_HF_OFFSET); // 版心底 + 距边
    expect(head.y).toBe(56 - DEFAULT_HF_OFFSET - 18); // 版心顶 - 距边 - 一行
    expect(head.y).toBeGreaterThanOrEqual(6); // 再挤也不出纸
  });

  it('两个槽 = 两段 HTML，各在自己那一栏的横向范围里，且各拼各的 {@colPage}', () => {
    const html = hfHtml({ slots: [{ text: '第 {colPage} 页' }, { text: '第 {colPage} 页' }] }, 'footer', A4, TWO, { ...ctx, cols: 2 });
    expect(html.match(/class="hf"/g)).toHaveLength(2);
    expect(html).toContain('第 1 页');
    expect(html).toContain('第 2 页');
    expect(html).toContain('left:56px'); // 第 1 栏：版心左缘
    expect(html).toContain('left:409px'); // 第 2 栏：56 + 353
  });

  it('🔴 **每栏各自的对齐**（用户口径：「页码要支持水平对齐方式，每栏可以单独设置」）', () => {
    const html = hfHtml(
      { slots: [{ text: '第 {colPage} 页', align: 'left' }, { text: '第 {colPage} 页', align: 'right' }] },
      'footer',
      A4,
      TWO,
      { page: 1, pages: 1, cols: 2 },
    );
    const boxes = html.split('class="hf"');
    expect(boxes[1]).toContain('text-align:left'); // 左栏靠左
    expect(boxes[2]).toContain('text-align:right'); // 右栏靠右
  });

  it('🔴 **槽数按本页栏数封顶**：两栏卷设的两槽页脚落到单栏页上，只画第 1 槽（跨满版心）', () => {
    const both = { slots: [{ text: '甲' }, { text: '乙' }] };
    // 单栏页：只出「甲」一条，而且是**整幅**宽
    const one = hfHtml(both, 'footer', A4, null, { page: 2, pages: 2, cols: 1 });
    expect(one.match(/class="hf"/g)).toHaveLength(1);
    expect(one).toContain('甲');
    expect(one).not.toContain('乙');
    expect(one).toContain('width:682px'); // 跨满版心，不是半幅
    // 两栏页：两条各半幅
    const two = hfHtml(both, 'footer', A4, TWO, { page: 1, pages: 2, cols: 2 });
    expect(two.match(/class="hf"/g)).toHaveLength(2);
    expect(two).toContain('width:329px');
  });

  it('对齐跟着槽走（不给就居中）', () => {
    expect(hfHtml({ slots: [{ text: '甲' }] }, 'footer', A4, null, ctx)).toContain('text-align:center');
    expect(hfHtml({ slots: [{ text: '甲', align: 'left' }] }, 'footer', A4, null, ctx)).toContain('text-align:left');
  });
});

describe('落盘那份文档里也在（预览 / 导出与编辑态同一份）', () => {
  it('🔴 每一页的页码按**它自己那一页**拼', () => {
    let m = blankModel({ paper: 'A4', margin: 56 });
    m = setSetup(m, { pages: 3 } as never);
    m = { ...m, pages: 3, setup: { ...m.setup, footer: { slots: [{ text: '第 {page} 页 / 共 {pages} 页' }] } } };
    m = addEl(m, newElement('text', 0, 56, 56, { w: 200, h: 24, text: '甲' } as never));
    const pages = renderModel(m, '卷');
    expect(pages[0].html).toContain('第 1 页 / 共 3 页');
    expect(pages[1].html).toContain('第 2 页 / 共 3 页');
    expect(pages[2].html).toContain('第 3 页 / 共 3 页');
    expect(modelDocHtml('卷', m)).toContain('第 2 页 / 共 3 页');
  });

  it('页眉页脚**不是元素**：没有 `data-el-id`（点不中、拖不动，它不是可以摆的件）', () => {
    const m = { ...blankModel({ paper: 'A4' }), setup: { paper: 'A4' as const, footer: { slots: [{ text: '第 {page} 页' }] } } };
    const html = renderModel(m, 't')[0].html;
    expect(html).toContain('第 1 页');
    expect(html).not.toContain('data-el-id');
  });
});

describe('🔴 栏页**跨页连续**（各页栏数不一样也算得对）', () => {
  /** 2 栏 → 1 栏 → 3 栏 的三页卷 */
  const mixed = () => {
    let m = setPages(blankModel({ paper: 'A4' }), 3);
    m = setSetup(m, { flow: true, cols: 2 });
    // ⚠️ **单元数由页脚的槽决定**（空槽不占号）—— 要三栏都占号就得给三个槽
    m = setSetup(m, { footer: { slots: [{ text: '{colPage}/{colPages}' }, { text: '{colPage}/{colPages}' }, { text: '{colPage}/{colPages}' }] } } as never);
    m = setPageSetup(m, 1, { cols: 1 });
    m = setPageSetup(m, 2, { cols: 3 });
    return m;
  };
  const at = (m: ICanvasDocModel, page: number, col: number) => hfTextOf('{colPage}/{colPages}', { ...hfCtxOf(m, page), col });

  it('栏页连着排：1,2 | 3 | 4,5,6（不是每页从本页栏数重算）', () => {
    const m = mixed();
    expect([at(m, 0, 1), at(m, 0, 2)]).toEqual(['1/6', '2/6']);
    expect(at(m, 1, 1)).toBe('3/6'); // 单栏那页接在 2 后面
    expect([at(m, 2, 1), at(m, 2, 2), at(m, 2, 3)]).toEqual(['4/6', '5/6', '6/6']);
  });

  it('各页栏数一样时与老算法**一致**（回归：2 页 × 2 栏）', () => {
    let m = setPages(blankModel({ paper: 'A4' }), 2);
    m = setSetup(m, { flow: true, cols: 2 });
    m = setSetup(m, { footer: { slots: [{ text: 'x' }, { text: 'x' }] } } as never);
    expect(hfTextOf('第 {colPage} 页 / 共 {colPages} 页', { ...hfCtxOf(m, 1), col: 2 })).toBe('第 4 页 / 共 4 页');
    expect(hfTextOf('第 {colPage} 页', { ...hfCtxOf(m, 0), col: 1 })).toBe('第 1 页');
  });

  it('没开纵排的页算 **1 栏**（栏一点都不生效，不该占两个栏页）', () => {
    const m = setPages(blankModel({ paper: 'A4' }), 2); // 两份都没开 flow
    expect(hfCtxOf(m, 1)).toMatchObject({ cols: 1, colPageBase: 1, colPagesTotal: 2 });
  });

  it('落盘那份文档里也连续（`renderModel` 走同一份 `hfCtxOf`）', () => {
    // 三个槽 ⇒ 第 1 页占 2 个号、第 2 页（单栏）占 1 个、第 3 页占 3 个
    const m = mixed();
    const pages = renderModel(m, '卷');
    expect(pages[1].html).toContain('3/6'); // 单栏那页：第 3 个单元
    expect(pages[2].html).toContain('4/6'); // 三栏那页的第一栏
  });
});

describe('🔴 只数「填了页码的栏」；一页都没填就不进统计（默认自动填充，可手动清空）', () => {
  const doc = (slots: ({ text: string } | null)[], cols = 2, pages = 3) => {
    let m = setPages(blankModel({ paper: 'A4' }), pages);
    m = setSetup(m, { flow: true, cols });
    return { ...m, setup: { ...m.setup, footer: { slots } } } as ICanvasDocModel;
  };
  const texts = (m: ICanvasDocModel, p: number) => hfPageBoxes(m, p, '卷').footer.map((b) => b.html);

  it('🔴 空槽**不显示也不占号**：两栏页只填第 1 槽 ⇒ 每页 1 个号（1、2、3，不是 1、3、5）', () => {
    const m = doc([{ text: '第 {page} 页' }, null]);
    expect(texts(m, 0)).toEqual(['第 1 页']);
    expect(texts(m, 1)).toEqual(['第 2 页']);
    expect(hfTextOf('共 {pages} 页', { ...hfCtxOf(m, 0) })).toBe('共 3 页');
  });

  it('🔴 三个槽只填两头 ⇒ 号**连着数**：1、2（不是按位置跳成 1、3）', () => {
    const m = doc([{ text: '{page}' }, null, { text: '{page}' }], 3, 1);
    expect(texts(m, 0)).toEqual(['1', '2']);
  });

  it('🔴 某一页两个槽都清掉 ⇒ **这一页不进统计**（后面的号前移，不留空号）', () => {
    let m = doc([{ text: '{page}/{pages}' }, { text: '{page}/{pages}' }]);
    m = setPageSetup(m, 1, { footer: { slots: [null, null] } } as never);
    // ⚠️ 差量是**跟着上一页**走的：第 3 页要把页脚写回来（不写就跟第 2 页一样是空的）
    m = setPageSetup(m, 2, { footer: { slots: [{ text: '{page}/{pages}' }, { text: '{page}/{pages}' }] } } as never);
    expect(texts(m, 0)).toEqual(['1/4', '2/4']);
    expect(texts(m, 1)).toEqual([]); // 这一页没填 ⇒ 不显示、也不占号
    expect(texts(m, 2)).toEqual(['3/4', '4/4']); // 接着数
  });

  it('🔴 **默认自动填充**：没配过页脚的文档照样有页码（整幅居中那一条）', () => {
    let m = setPages(blankModel({ paper: 'A4' }), 3);
    m = setSetup(m, { flow: true, cols: 2 });
    expect(hfPageBoxes(m, 0, '卷').footer.map((b) => b.html)).toEqual(['第 1 页 / 共 3 页']);
    expect(hfPageBoxes(m, 2, '卷').footer.map((b) => b.html)).toEqual(['第 3 页 / 共 3 页']);
    expect(hfPageBoxes(m, 0, '卷').footer[0].w).toBe(A4.contentW); // 整幅居中
  });

  it('默认那条**清掉之后不会被顶回来**（清空 = 槽位还在，只是没填）', () => {
    let m = setPages(blankModel({ paper: 'A4' }), 2);
    m = setSetup(m, { flow: true, cols: 2 });
    m = setPageSetup(m, 0, { footer: { slots: [null, null] } } as never);
    expect(hfPageBoxes(m, 0, '卷').footer).toEqual([]);
  });
});

describe('🔴 页码口径统一：单元号（分栏按栏、单栏按页）', () => {
  const twoCol = (tpl: string) => {
    let m = setPages(blankModel({ paper: 'A4' }), 2);
    m = setSetup(m, { flow: true, cols: 2 });
    return { ...m, setup: { ...m.setup, footer: { slots: [{ text: tpl }, { text: tpl }] } } } as ICanvasDocModel;
  };
  const foot = (m: ICanvasDocModel, p: number) => hfPageBoxes(m, p, '卷').footer.map((b) => b.html);

  it('🔴 同一张纸上的两个槽印出**不同的号**（以前 `{page}` 数物理纸 ⇒ 两个槽同号）', () => {
    const m = twoCol('第 {page} 页 / 共 {pages} 页');
    expect(foot(m, 0)).toEqual(['第 1 页 / 共 4 页', '第 2 页 / 共 4 页']);
    expect(foot(m, 1)).toEqual(['第 3 页 / 共 4 页', '第 4 页 / 共 4 页']);
  });

  it('`{colPage}` 与 `{page}` **同义**（老写法照旧能用）', () => {
    expect(foot(twoCol('{colPage}/{colPages}'), 1)).toEqual(['3/4', '4/4']);
  });

  it('`{sheet}` / `{sheets}` 才是**物理纸**（要打「第 3 张纸」那种才用它）', () => {
    const m = twoCol('第 {sheet} 张 / 共 {sheets} 张');
    expect(foot(m, 0)).toEqual(['第 1 张 / 共 2 张', '第 1 张 / 共 2 张']);
    expect(foot(m, 1)).toEqual(['第 2 张 / 共 2 张', '第 2 张 / 共 2 张']);
  });

  it('单栏卷上 `{page}` 与物理页号**一模一样**（零回归）', () => {
    let m = setPages(blankModel({ paper: 'A4' }), 3);
    m = setSetup(m, { flow: true });
    m = { ...m, setup: { ...m.setup, footer: { slots: [{ text: '第 {page} 页 / 共 {pages} 页' }] } } } as ICanvasDocModel;
    expect([0, 1, 2].map((p) => foot(m, p)[0])).toEqual(['第 1 页 / 共 3 页', '第 2 页 / 共 3 页', '第 3 页 / 共 3 页']);
  });

  it('手搭的 ctx（不带基数）退回**老口径**：`{page}` 是物理页、`{colPage}` 才按栏算', () => {
    expect(hfTextOf('{page}/{colPage}/{sheet}', { page: 3, pages: 8, cols: 2, col: 1 })).toBe('3/5/3');
  });
});

describe('🔴 每栏独立：字号 / 距边 / 对齐都是**槽自己的**', () => {
  const mk = (slots: ({ text: string; tier?: 'note' | 'title'; offset?: number; align?: 'left' | 'right' } | null)[]) => {
    let m = setPages(blankModel({ paper: 'A4' }), 2);
    m = setSetup(m, { flow: true, cols: 2 });
    return { ...m, setup: { ...m.setup, footer: { slots } } } as ICanvasDocModel;
  };
  const boxes = (m: ICanvasDocModel, p: number) => hfPageBoxes(m, p, '卷').footer;

  it('两栏可以**不同字号**', () => {
    const [a, b] = boxes(mk([{ text: '甲', tier: 'note' }, { text: '乙', tier: 'title' }]), 0);
    expect(a.h).toBe(Math.ceil(12 * 1.45));
    expect(b.h).toBe(Math.ceil(21 * 1.45));
  });

  it('两栏可以**不同距边**（各算各的 y，不是一个块级值同步过去）', () => {
    const [a, b] = boxes(mk([{ text: '甲', offset: 0 }, { text: '乙', offset: 30 }]), 0);
    expect(b.y - a.y).toBe(30);
  });

  it('两栏可以**不同对齐**（左/右）', () => {
    const [a, b] = boxes(mk([{ text: '甲', align: 'left' }, { text: '乙', align: 'right' }]), 0);
    expect(a.align).toBe('left');
    expect(b.align).toBe('right');
  });

  it('块级那份仍是**缺省**（槽没写就吃它）—— 老文件照旧', () => {
    const base = mk([{ text: '甲' }]);
    const m = { ...base, setup: { ...base.setup, footer: { slots: [{ text: '甲' }], tier: 'title' as const } } } as ICanvasDocModel;
    expect(boxes(m, 0)[0].h).toBe(Math.ceil(21 * 1.45));
  });
});

describe('🔴 一个槽可以写两行；空行**不占高度**', () => {
  const ctx = { page: 1, pages: 1, cols: 1 };
  const NL2 = String.fromCharCode(10);
  const htmlOf = (text: string, at: 'header' | 'footer' = 'footer') => hfHtml({ slots: [{ text }] }, at, A4, null, ctx);
  /** 量**盒子**（位置/高度只有它说了算；HTML 那边锚的是 `bottom`） */
  const boxOf = (text: string, at: 'header' | 'footer' = 'footer') =>
    hfBoxesOf({ slots: [{ text }] }, at, A4, null, ctx)[0];
  const LINE = Math.ceil(12 * 1.45);

  it('两行就是两行高（一行就是一行高）', () => {
    expect(boxOf('甲').h).toBe(LINE);
    expect(boxOf('甲' + NL2 + '乙').h).toBe(LINE * 2);
  });

  it('🔴 第 2 行留空 ⇒ 与只写一行**一模一样**（高度、位置、内容全同）', () => {
    expect(htmlOf('甲' + NL2)).toBe(htmlOf('甲'));
    expect(htmlOf('甲' + NL2 + '   ')).toBe(htmlOf('甲'));
  });

  it('中间的空行也剔掉（两行相邻，不留一个空行的高度）', () => {
    expect(boxOf('甲' + NL2 + NL2 + '乙').h).toBe(LINE * 2);
    expect(htmlOf('甲' + NL2 + NL2 + '乙')).toContain('甲<br>乙'); // 行在 HTML 里用 <br> 接（原来那行照旧）
  });

  it('🔴 页脚**顶上锚**（第一行不动，第二行往下长）', () => {
    expect(boxOf('甲' + NL2 + '乙').y).toBe(boxOf('甲').y);
  });

  it('🔴 页眉**底下锚**（最后一行贴着版心顶，多出来的行往上长）', () => {
    expect(boxOf('甲' + NL2 + '乙', 'header').y).toBe(boxOf('甲', 'header').y - LINE);
  });

  it('两行里每一行的占位符**各拼各的**（还是同一条序列）', () => {
    const html = hfHtml({ slots: [{ text: '{page}' + NL2 + '第 {page} 页' }] }, 'footer', A4, null, {
      page: 2,
      pages: 3,
      cols: 1,
      colPageBase: 1,
      colPagesTotal: 3,
    });
    expect(html).toContain('2<br>第 2 页');
  });
});

describe('🔴 富文本那一层：白名单**重建**（出口自己站岗）', () => {
  it('认得的那几个行内标签原样留（编辑器给的就是它们）', () => {
    expect(hfRichHtml('<b>甲</b><strong>乙</strong><i>丙</i><em>丁</em><u>戊</u><s>己</s>')).toBe(
      '<b>甲</b><strong>乙</strong><i>丙</i><em>丁</em><u>戊</u><s>己</s>',
    );
    expect(hfRichHtml('甲<br>乙')).toBe('甲<br>乙');
    expect(hfRichHtml('甲<br/>乙')).toBe('甲<br>乙'); // 两种写法归一个
  });

  it('span 只留白名单里那几条样式，其余**整条丢**', () => {
    expect(hfRichHtml('<span style="color:#c00">甲</span>')).toBe('<span style="color:#c00">甲</span>');
    expect(hfRichHtml('<span style="color:#C00">甲</span>')).toBe('<span style="color:#c00">甲</span>');
    expect(hfRichHtml('<span style="color:red">甲</span>')).toBe('甲'); // 只认 #rrggbb
    expect(hfRichHtml('<span style="font-size:99px">甲</span>')).toBe('甲');
    expect(hfRichHtml('<span style="color:#c00;position:fixed;top:0">甲</span>')).toBe(
      '<span style="color:#c00">甲</span>', // 认的那条留、没认的那些一条不带出去
    );
    expect(hfRichHtml('<span style="text-decoration:underline">甲</span>')).toBe('<span style="text-decoration:underline">甲</span>');
  });

  it('🔴 样式没留下时**不留孤零零的闭合标签**（多一个 `</span>` 会把外层粗体提前弹掉）', () => {
    expect(hfRichHtml('<b><span style="font-size:9px">甲</span>乙</b>')).toBe('<b>甲乙</b>');
    expect(hfRichHtml('</span>甲')).toBe('甲');
  });

  it('🔴 认不出的标签**连尖括号一起转义**（当字面量显示，不悄悄吞掉）', () => {
    expect(hfRichHtml('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(hfRichHtml('<img src=x onerror=1>')).toBe('&lt;img src=x onerror=1&gt;');
    expect(hfRichHtml('<div style="color:#c00">甲</div>')).toBe('&lt;div style="color:#c00"&gt;甲&lt;/div&gt;');
  });

  it('纯文本里的尖括号与 & 也转义（这一层出去的每个尖括号都是自己拼的）', () => {
    expect(hfRichHtml('a & b < c')).toBe('a &amp; b &lt; c');
    expect(hfRichHtml('没封口的 <b')).toBe('没封口的 &lt;b');
  });

  it('属性一律不留（`onclick` 那种没有入口）', () => {
    expect(hfRichHtml('<b onclick="alert(1)">甲</b>')).toBe('<b>甲</b>');
  });
});

describe('🔴 富文本 → run / 行（DOCX 与行高各要一份）', () => {
  it('哪几个字粗、什么颜色 —— DOCX 要的是这个，不是 HTML', () => {
    expect(hfRunsOf('甲<b>乙</b>')).toEqual([{ text: '甲' }, { text: '乙', bold: true }]);
    expect(hfRunsOf('<span style="color:#c00">甲</span>')).toEqual([{ text: '甲', color: '#c00' }]);
    expect(hfRunsOf('<u>甲</u>')).toEqual([{ text: '甲', underline: true }]);
    expect(hfRunsOf('<s>甲</s>')).toEqual([{ text: '甲', strike: true }]);
    expect(hfRunsOf('<i>甲</i>')).toEqual([{ text: '甲', italic: true }]);
  });

  it('🔴 套着的按**栈**来：里层出去要退回外层那份（`</i>` 之后还粗着）', () => {
    expect(hfRunsOf('<b>甲<i>乙</i>丙</b>丁')).toEqual([
      { text: '甲', bold: true },
      { text: '乙', bold: true, italic: true },
      { text: '丙', bold: true },
      { text: '丁' },
    ]);
  });

  it('换行落成一个换行符（`_rich_run` 那头再变 `w:br/`）', () => {
    expect(hfRunsOf('甲<br>乙')).toEqual([{ text: '甲' + String.fromCharCode(10) + '乙' }]);
  });

  it('转义过的字**还原**（`&amp;` 进 Word 得是一个真 `&`）', () => {
    expect(hfRunsOf('a &amp; b &lt;c&gt;')).toEqual([{ text: 'a & b <c>' }]);
  });

  it('空的那几段不产出 run（后端不必为一个空串写字）', () => {
    expect(hfRunsOf('<b></b>')).toEqual([]);
  });

  it('`hfLinesOf` 按 `<br>` 与换行切，**空行剔掉**（行高那条的判据）', () => {
    const NL = String.fromCharCode(10);
    expect(hfLinesOf('甲<br>乙')).toEqual(['甲', '乙']);
    expect(hfLinesOf('甲<br><br>乙')).toEqual(['甲', '乙']);
    expect(hfLinesOf('甲' + NL)).toEqual(['甲']);
    expect(hfLinesOf('<span style="color:#c00">甲</span>')).toEqual(['<span style="color:#c00">甲</span>']);
  });
});

describe('🔴 字体 / 字号 / 颜色是**整格**的（一条用户报过的 bug 就地钉住）', () => {
  const ctx = { page: 1, pages: 1, cols: 1 };
  const html = (slot: Record<string, unknown>) => hfHtml({ slots: [{ text: '甲', ...slot }] as never }, 'footer', A4, null, ctx);
  const hOf = (h: string) => Number(/height:(\d+)px/.exec(h)![1]);

  it('字号给了就用它，**行高也跟着它算**（不是仍按档位算高度）', () => {
    expect(html({ size: 24 })).toContain('font-size:24px');
    expect(hOf(html({ size: 24 }))).toBe(Math.ceil(24 * 1.45));
    expect(hOf(html({}))).toBe(Math.ceil(12 * 1.45)); // 没给才回落 note 档
  });

  it('档位只当兜底：老文件里只有 `tier` 时照旧生效', () => {
    expect(html({ tier: 'title' })).toContain('font-size:21px');
  });

  it('字体键 → CSS 字体栈；没设（或认不出）就落到**缺省那一份**', () => {
    expect(html({ font: 'hei' })).toContain("font-family:'SimHei','黑体',sans-serif");
    // 🔴 2026-10-08：没设时**也写一份**（`HF_BASE_FONT`）而不是「什么都不写、跟着页面继承」——
    //    编辑器继承到 app 的 sans、导出/预览那份 HTML 继承到浏览器缺省的**衬线**，
    //    同一行字在两头**折的行数都不一样**（而高度是按折行数算的）。现在两头钉成同一份。
    expect(html({})).toContain(`font-family:${HF_BASE_FONT}`);
    expect(html({ font: '不存在' })).toContain(`font-family:${HF_BASE_FONT}`); // 认不出的键不吃
  });

  it('🔴 字体栈里**不许有双引号**：`style="…"` 会被当场截断，后面的对齐与颜色一起丢', () => {
    const h = html({ font: 'yahei', color: '#c00000', align: 'right' });
    // 真机逮到过：字号生效、字体与颜色不生效 —— 就是这一条被破了
    expect(h).toContain('text-align:right');
    expect(h).toContain('color:#c00000');
    for (const f of ['song', 'hei', 'kai', 'fang', 'yahei']) {
      const attr = /style="([^"]*)"/.exec(html({ font: f }))![1];
      expect(attr, f).toContain('font-family:');
      // ⚠️ 判据是**属性里还能读到最后那一项**：被截断的话 `color:` 就不在属性值里了
      expect(attr, f).toContain('color:#333333');
    }
  });

  it('🔴 **颜色落在盒子上**（这就是「颜色设置后在画布上不生效」的修法：不做行内 mark）', () => {
    expect(html({ color: '#c00000' })).toContain('color:#c00000');
    expect(html({})).toContain('color:#333333'); // 缺省还是原来那个深灰
  });

  it('`hfSizeOf`：size 优先、tier 兜底、坏值不吃', () => {
    expect(hfSizeOf({ size: 18, tier: 'title' })).toBe(18);
    expect(hfSizeOf({ tier: 'title' })).toBe(21);
    expect(hfSizeOf({ size: 0 as never, tier: 'body' })).toBe(14); // 0 / NaN / 负 都算没给
    expect(hfSizeOf(null, 'subhead')).toBe(17);
  });
});

describe('🔴 扁平行内 ⇄ 编辑器段落：模型里那一槽**始终是一行字**', () => {
  it('编辑器给的一堆 `<p>` → 扁平成 `<br>` 接起来', () => {
    expect(flatOf('<p>甲</p><p>乙</p>')).toBe('甲<br>乙');
    expect(flatOf('<p></p><p>甲</p>')).toBe('甲'); // 首尾的空段不留
    expect(flatOf('<p>甲</p>')).toBe('甲');
  });

  it('反过去一段一行（编辑器只认块级）', () => {
    expect(tiptapOf('甲<br>乙')).toBe('<p>甲</p><p>乙</p>');
    expect(tiptapOf('')).toBe('<p></p>');
  });

  it('🔴 来回一趟**不变形**（进模型的是扁平 HTML，不是一堆 `<p>`）', () => {
    const flat = '绝密<strong>★启用前</strong>';
    expect(flatOf(tiptapOf(flat))).toBe(flat);
  });
});

describe('🔴 底图（整页 / 页眉页脚那条带子）', () => {
  const PX = 'data:image/png;base64,AAAA';
  const withBg = (setup: Record<string, unknown>) => {
    let m = blankModel({ paper: 'A4', margin: 56 });
    m = { ...m, setup: { ...m.setup, ...setup } } as never;
    return m;
  };
  const html = (m: ReturnType<typeof withBg>, p = 0) => pageBgHtml(m as never, p);

  it('没设底图 ⇒ **一个字都不画**（零回归）', () => {
    expect(html(withBg({}))).toBe('');
  });

  it('🔴 整页底图铺满整张纸（0,0,纸宽,纸高），且**在所有内容之前**', () => {
    const m = withBg({ background: { src: PX } });
    const h = html(m);
    expect(h).toContain('width:794px;height:1123px');
    expect(h).toContain('left:0px;top:0px');
    expect(h).toContain("background-image:url('" + PX + "')");
    // 与正文/页眉页脚拼在一起时，底图层必须排在最前面（后面的压前面的）
    const page = renderModel(m, '卷')[0].html;
    expect(page.indexOf('class="pbg"')).toBeLessThan(page.indexOf('class="hf"'));
  });

  it('🔴 页眉那条带子 = **纸宽 × 上边距**（贴着纸顶），页脚那条贴着纸底', () => {
    const m = withBg({ header: { slots: [], background: { src: PX } }, footer: { slots: [], background: { src: PX } } });
    const h = html(m);
    expect(h).toContain('left:0px;top:0px;width:794px;height:56px'); // 页眉带
    expect(h).toContain('top:1067px;width:794px;height:56px'); // 页脚带：1123 − 56
  });

  it('铺法三档、不透明度都写进样式；缺省是「铺满 + 不透明」', () => {
    expect(html(withBg({ background: { src: PX } }))).toContain('background-size:cover');
    expect(html(withBg({ background: { src: PX, fit: 'contain' } }))).toContain('background-size:contain');
    expect(html(withBg({ background: { src: PX, fit: 'repeat' } }))).toContain('background-repeat:repeat');
    expect(html(withBg({ background: { src: PX, opacity: 0.2 } }))).toContain('opacity:0.2');
    expect(html(withBg({ background: { src: PX } }))).toContain('opacity:1');
  });

  it('🔴 样式里**不许有双引号**（`style="…"` 会被截断）—— url 用单引号', () => {
    const attr = /style="([^"]*)"/.exec(html(withBg({ background: { src: PX } })))![1];
    expect(attr).toContain('background-image:url(');
    expect(attr).toContain('pointer-events:none');
  });

  it('底图**不是元素**：没有 data-el-id（点不中、拖不动）', () => {
    expect(html(withBg({ background: { src: PX } }))).not.toContain('data-el-id');
  });
});

describe('🔴 版心给页眉页脚**让位**（用户口径：「栏高要自适应」）', () => {
  const NL = String.fromCharCode(10);
  const A4G = pageGeometryOf({ paper: 'A4', margin: 56 }); // 794×1123，版心 682×1011
  /** 一份「页脚写了 n 行」的模型（其余都按缺省） */
  const withFooter = (lines: number, headerLines = 0) => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `第 ${i + 1} 行`);
    return blankModel({
      paper: 'A4',
      margin: 56,
      ...(headerLines ? { header: { slots: [{ text: rows(headerLines).join(NL) }] } } : {}),
      footer: { slots: [{ text: rows(lines).join(NL) }] },
    } as never);
  };

  it('🔴 页脚写 3 行 ⇒ **版心正好让出多出来那一行**（18px），页脚整块落进让出来的带子里', () => {
    const m = withFooter(3);
    const geo = contentGeometryOf(m, 0);
    expect(A4G.contentH).toBe(1011);
    expect(geo.contentH).toBe(1011 - 18);
    expect(geo.margin.bottom).toBe(56 + 18);
    // 页脚**不再顶着版心底**：它的顶就在新版心底下面那道缝之后
    const foot = hfPageBoxes(m, 0).footer[0];
    expect(foot.y).toBe(geo.margin.top + geo.contentH + DEFAULT_HF_OFFSET);
    expect(foot.h).toBe(3 * 18);
    // 阳性对照：不让位的话它是**压在版心里**的（这一条就是这次要修的那个症状）
    const raw = hfBoxesOf({ slots: [{ text: '第 1 行' + NL + '第 2 行' + NL + '第 3 行' }] }, 'footer', A4G, null, hfCtxOf(m, 0));
    expect(raw[0].y).toBeLessThan(A4G.margin.top + A4G.contentH);
  });

  it('页眉同理：写 2 行 ⇒ 版心顶往下让，页眉整块在版心之上', () => {
    const m = withFooter(1, 2); // 页眉 2 行 + 页脚 1 行
    const geo = contentGeometryOf(m, 0);
    expect(geo.margin.top).toBe(6 + 2 * 18 + DEFAULT_HF_OFFSET); // 离纸边那道 pad + 两行 + 缝
    const head = hfPageBoxes(m, 0).header[0];
    expect(head.y + head.h).toBeLessThanOrEqual(geo.margin.top);
  });

  it('🔴 两栏时按**最高的那个槽**让位（矮的那一槽不该把高的那份省下来）', () => {
    const m = setSetup(withFooter(1), { flow: true, cols: 2 } as never);
    const m2 = setSetup(m, {
      footer: { slots: [{ text: '一行' }, { text: ['一', '二', '三', '四'].join(NL) }] },
    } as never);
    expect(contentGeometryOf(m2, 0).contentH).toBe(1011 - (6 + 4 * 18 + DEFAULT_HF_OFFSET - 56));
  });

  it('没写满边距 ⇒ **一个字都不动**（页脚一行 18 + 缝 14 + pad 6 = 38 < 56）', () => {
    const m = withFooter(1);
    // 逐字段相等（边距、版心一个数都不动）
    expect(contentGeometryOf(m, 0)).toEqual(A4G);
  });

  it('🔴 边距**不落盘**：`geometryOfPage` 读到的还是用户填的那个 56（让位是派生量）', () => {
    const m = withFooter(3);
    expect(geometryOfPage(m, 0).margin.bottom).toBe(56);
    expect(geometryOfPage(m, 0).contentH).toBe(1011);
  });

  it('页脚那条带子的**底图**跟着长高（不然信纸横条只盖一半）', () => {
    const m = { ...withFooter(3), setup: { ...withFooter(3).setup, footer: { slots: [{ text: ['一', '二', '三'].join(NL) }], background: { src: 'data:image/png;base64,AA' } } } };
    const geo = contentGeometryOf(m, 0);
    expect(pageBgHtml(m, 0)).toContain(`top:${geo.h - geo.margin.bottom}px;width:794px;height:${geo.margin.bottom}px`);
  });
});

describe('🔴 页眉页脚**自动换行**（用户口径：「当前溢出边界了」）', () => {
  const A4W = pageGeometryOf({ paper: 'A4', margin: 56 }); // 版心宽 682
  const boxOf = (text: string, at: 'header' | 'footer' = 'footer', cols: ICanvasColumnSpec | null = null) =>
    hfBoxesOf({ slots: [{ text }] }, at, A4W, cols, { page: 1, pages: 1, cols: cols?.count ?? 1 })[0];
  const LINE = Math.ceil(12 * 1.45);
  /** 270 个「2」= 135 个全角宽 ⇒ 682/12 = 56.8 个全角一行 ⇒ 3 行 */
  const LONG = '2'.repeat(270);

  it('🔴 一串没空格的长数字**折行**：一行装不下就按行数算高（原来冲出纸面被裁）', () => {
    expect(boxOf('2'.repeat(10)).h).toBe(LINE); // 短的照旧一行
    expect(boxOf(LONG).h).toBe(LINE * 3);
    // 与浏览器同一套断行口径：这一串在 682 宽里正好占 3 行（56.8 个全角/行）
    expect(hfWrappedLines(LONG, 682, 12)).toBe(3);
  });

  it('中文按字断：一行 56 个全角 ⇒ 120 字占 3 行', () => {
    expect(hfWrappedLines('甲'.repeat(56), 682, 12)).toBe(1);
    expect(hfWrappedLines('甲'.repeat(57), 682, 12)).toBe(2);
    expect(hfWrappedLines('甲'.repeat(120), 682, 12)).toBe(3);
  });

  it('西文按**词**断：整词搬下去，一个词自己装不下才逐字断', () => {
    // 一行 100px / 12px = 8.33 个全角（= 16 个小写字母）
    expect(hfWrappedLines('a'.repeat(10), 100, 12)).toBe(1); // 5 个全角，放得下
    expect(hfWrappedLines('a'.repeat(10) + ' ' + 'b'.repeat(10), 100, 12)).toBe(2); // 两个词并排 10.5 > 8.33
    expect(hfWrappedLines('a'.repeat(30), 100, 12)).toBe(2); // 一个词 15 个全角 ⇒ 逐字断成两行
  });

  it('🔴 行数**按槽自己的宽度**算：同一个槽在两栏页上占两倍的行（栏窄了）', () => {
    const two = columnsOf({ cols: 2, colGap: 24 })!; // 栏宽 329
    expect(hfWrappedLines(LONG, two.colW, 12)).toBe(5); // 329/12 = 27.4 个全角/行 ⇒ ceil(135/27.4)
    // ⚠️ **两个槽**才有栏宽：一个槽永远是「整幅居中」那种（`hfSlotBox` 的老口径）
    const boxes = hfBoxesOf({ slots: [{ text: LONG }, { text: LONG }] }, 'footer', A4W, two, { page: 1, pages: 1, cols: 2 });
    expect(boxes[0].w).toBe(two.colW);
    expect(boxes[0].h).toBe(LINE * 5);
    // 同一个槽在单栏页上只占 3 行 —— 行数是**跟着槽自己的宽度**走的
    expect(boxOf(LONG).h).toBe(LINE * 3);
  });

  it('🔴 字号大了折行更多（同一个宽度，字大占的行多）', () => {
    expect(hfWrappedLines(LONG, 682, 24)).toBe(5); // 682/24 = 28.4 个全角/行 ⇒ ceil(270/2/28.4)
  });

  it('🔴 折行之后是**上下两条带子一起长**（版心再让一次位）', () => {
    // 页脚 3 行（要 6+54+14 = 74）与 6 行（要 6+108+14 = 128）—— 两档都超过 56 的边距
    const three = blankModel({ paper: 'A4', margin: 56, footer: { slots: [{ text: ['一', '二', '三'].join(String.fromCharCode(10)) }] } } as never);
    const six = blankModel({ paper: 'A4', margin: 56, footer: { slots: [{ text: ['一', '二', '三', '四', '五', '六'].join(String.fromCharCode(10)) }] } } as never);
    expect(contentGeometryOf(three, 0).contentH - contentGeometryOf(six, 0).contentH).toBe(LINE * 3);
  });

  it('HTML 那边：折行靠 `overflow-wrap:anywhere`，高度给 `min-height`、锚 `bottom`（估少一行时往上长）', () => {
    const h = hfHtml({ slots: [{ text: LONG }] }, 'footer', A4W, null, { page: 1, pages: 1, cols: 1 });
    expect(h).toContain('overflow-wrap:anywhere');
    expect(h).toContain('white-space:normal');
    expect(h).toContain(`min-height:${LINE * 3}px`);
    expect(h).not.toContain('top:'); // 锚的是 bottom（估少了往上长，不挤到正文上）
    expect(h).toContain('bottom:');
  });

  it('剥标签量宽：`<b>` 与实体各算一个字符宽', () => {
    expect(hfWrappedLines('甲', 682, 12)).toBe(1);
    expect(hfWrappedLines('&amp;', 682, 12)).toBe(1);
    expect(hfWrappedLines('', 682, 12)).toBe(0); // 空行不占行（与「空行不占高度」同一条）
  });
});

describe('🔴 通栏（用户口径：「页眉页脚要支持设置成通栏」）', () => {
  const A4S = pageGeometryOf({ paper: 'A4', margin: 56 }); // 版心宽 682
  const TWO = columnsOf({ cols: 2, colGap: 24 })!; // 栏宽 329 / 间距 24
  const ctx2 = { page: 1, pages: 2, cols: 2 };
  /** 两栏页、两条槽（第 1 槽「甲」、第 2 槽「乙」） */
  const two = (span?: boolean) => ({ slots: [{ text: '甲' }, { text: '乙' }], ...(span ? { span: true } : {}) });

  it('按栏（缺省）：两条槽各占一栏', () => {
    const bs = hfBoxesOf(two(), 'footer', A4S, TWO, ctx2);
    expect(bs).toHaveLength(2);
    expect(bs[0]).toMatchObject({ x: 56, w: 329 });
    expect(bs[1]).toMatchObject({ x: 56 + 329 + 24, w: 329 }); // 第 2 栏从版心左缘 + 栏宽 + 间距 起
  });

  it('🔴 通栏：**只画第 1 槽**，横向占满整个版心（第 2 槽的字不画，但留在模型里）', () => {
    const bs = hfBoxesOf(two(true), 'footer', A4S, TWO, ctx2);
    expect(bs).toHaveLength(1);
    expect(bs[0]).toMatchObject({ x: 56, w: 682 }); // = 整个版心
    expect(bs[0].html).toContain('甲');
    expect(bs[0].html).not.toContain('乙');
    // 模型里那两条槽一个字没动（切回「按栏」时它们自己回来）
    const m = two(true);
    expect(m.slots).toHaveLength(2);
  });

  it('🔴 通栏的页脚**一页只算一个号**（编号数的是画出来的那几条，不是模型里存了几个槽）', () => {
    let m = setPages(blankModel({ paper: 'A4' }), 2);
    m = setSetup(m, { flow: true, cols: 2 } as never);
    // 两槽页脚（每页两栏两个号）
    const perCol = setSetup(m, { footer: { slots: [{ text: '{colPage}' }, { text: '{colPage}' }] } } as never);
    expect([0, 1].map((p) => filledSlotsOf(perCol, p))).toEqual([2, 2]);
    // 通栏页脚（一页一个号）—— 模型里还是那两条槽
    const span = setSetup(m, { footer: { slots: [{ text: '{colPage}' }, { text: '{colPage}' }], span: true } as never } as never);
    expect([0, 1].map((p) => filledSlotsOf(span, p))).toEqual([1, 1]);
    expect(hfBoxesOf((setupOfPage(span, 0).footer), 'footer', A4S, TWO, hfCtxOf(span, 0))).toHaveLength(1);
  });

  it('单栏页上「通栏」与「按栏」完全等价（一个槽本来就是通栏）', () => {
    const one = { slots: [{ text: '甲' }] };
    expect(hfBoxesOf(one, 'footer', A4S, null, { page: 1, pages: 1, cols: 1 })).toEqual(
      hfBoxesOf({ ...one, span: true }, 'footer', A4S, null, { page: 1, pages: 1, cols: 1 }),
    );
  });

  it('🔴 盒子更宽 ⇒ 折行更少（同一个长串，通栏占的行数比按栏少）', () => {
    const LONG = '2'.repeat(270);
    const byCol = hfBoxesOf({ slots: [{ text: LONG }, { text: LONG }] }, 'footer', A4S, TWO, ctx2)[0];
    const span = hfBoxesOf({ slots: [{ text: LONG }], span: true }, 'footer', A4S, TWO, ctx2)[0];
    expect(span.h).toBeLessThan(byCol.h);
  });
});
