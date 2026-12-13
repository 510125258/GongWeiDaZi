/** 画布模型那一层的钉子。这一层全是纯函数，而它出的毛病**全是「界面上一眼看不出的」**：
 *  撤销回不去、拖动后位置差半像素、删页以后留下指向不存在的纸的元素。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HISTORY_MAX,
  MAX_ELEMENTS,
  MAX_PAGES,
  addEl,
  blankModel,
  duplicateEl,
  newElement,
  newHistory,
  pushHistory,
  redo,
  removeEl,
  removeEls,
  addPage,
  removePageAt,
  setPages,
  setSetup,
  undo,
  updateEl, addChild, findEl, insertSizeFor, setupOfPage, setPageSetup, clearPageSetup, geometryOfPage, papersDiffer, movePage, movedPageIndex, hasOwnSetup, moveIntoCell, moveOutOfCell, cellHolding, cellFillHeightOf, migrateCanvasModel, explodeTable} from './i-canvas-doc';
import {
  I_CANVAS_MODEL_VERSION,
  I_CANVAS_EL_KINDS,
  I_CANVAS_EL_SPECS,
  type ICanvasCell,
  type ICanvasDocModel,
  type ICanvasFlowAlign,
  type ICanvasTableEl,
  type ICanvasTextEl,
} from './i-canvas-model';
import { TABLE_DEFAULT_PAD, cellContentOffset, flatCellKidsOf, gridOf, mergeRect, rowHeightsOf, tableBoxes } from './i-canvas-table';
import { planOf } from './i-canvas-docx';

describe('newElement —— 元素库点一下就造一个', () => {
  it('每一种都造得出来，尺寸取登记表里的默认值', () => {
    for (const kind of I_CANVAS_EL_KINDS) {
      const el = newElement(kind, 0, 100, 200);
      expect(el.kind, kind).toBe(kind);
      expect([el.w, el.h], kind).toEqual([I_CANVAS_EL_SPECS[kind].size.w, I_CANVAS_EL_SPECS[kind].size.h]);
      expect(el.id).toBeTruthy();
    }
  });

  it('两种元素各有自己的必填内容（不然插进去是个空的，用户不知道能改什么）', () => {
    expect((newElement('choice', 0, 0, 0) as { items: unknown[] }).items).toHaveLength(4);
    expect((newElement('text', 0, 0, 0) as { text: string }).text).toBe('');
    expect((newElement('binding', 0, 0, 0) as { text: string }).text).toContain('密');
  });

  it('id 各不相同', () => {
    const ids = new Set(Array.from({ length: 200 }, () => newElement('text', 0, 0, 0).id));
    expect(ids.size).toBe(200);
  });

  it('seed 能盖掉默认内容与尺寸（迁移识别块时要用）', () => {
    const el = newElement('text', 0, 10, 20, { w: 300, h: 24, text: '甲', tier: 'title' } as never);
    expect([el.w, el.h]).toEqual([300, 24]);
    expect((el as { text: string; tier: string }).text).toBe('甲');
    expect((el as { tier: string }).tier).toBe('title');
  });

  it('🔴 表插出来就是**网格**（外框 + 内线各一条 1px 实线）—— 像 Word 的缺省表', () => {
    // 用户口径 2026-10-11「增强组件中的表格，做到类似 word 的功能」：插一张表不用先跑去面板点一圈。
    // ⚠️ 这只给**新插的**表。存量 `.ick` 里没有 `border` 键 ⇒ 一条线都没有、逐字节不变
    //   （「有没有这个键」正是渲染那一层判要不要吐格子层的判据）。
    const t = newElement('table', 0, 0, 0) as ICanvasTableEl;
    expect(t.border).toEqual({ outer: { style: 'solid', weight: 1, color: '#333333' }, inner: { style: 'solid', weight: 1, color: '#333333' } });
    // 每次都是一份**新的**（这份对象要摊进模型、进撤销栈，共享一份迟早被谁改到）
    expect(t.border).not.toBe((newElement('table', 0, 0, 0) as ICanvasTableEl).border);
    // seed 仍然盖得住（迁移/识别那些路给的种子说了算）
    expect((newElement('table', 0, 0, 0, { border: undefined } as never) as ICanvasTableEl).border).toBeUndefined();
  });
});

describe('增删改', () => {
  it('addEl 追加，页号越界夹回现有页（删页之后残留的元素会指着一页不存在的纸）', () => {
    const m = addEl(blankModel(), newElement('text', 7, 0, 0));
    expect(m.elements[0].page).toBe(0);
  });

  it('🔴 位置尺寸一律取整、最小 1px（半像素的框会因为亚像素渲染看起来比邻块粗一档）', () => {
    const m0 = addEl(blankModel(), newElement('text', 0, 0, 0));
    const id = m0.elements[0].id;
    const m1 = updateEl(m0, id, { x: 10.4, y: 20.6, w: 0, h: -5 });
    const el = m1.elements[0];
    expect([el.x, el.y]).toEqual([10, 21]);
    expect([el.w, el.h]).toEqual([1, 1]);
  });

  it('改不存在的 id 不动模型（返回同一个对象，好让调用方省一次渲染）', () => {
    const m = blankModel();
    expect(updateEl(m, 'nope', { x: 1 })).toBe(m);
    expect(removeEl(m, 'nope')).toBe(m);
  });

  it('🔴 `updateEl` 传 `undefined` = **请把这个键删掉**（不是留一个值为 `undefined` 的真键）', () => {
    // 全仓既有口径（`patchCells` 那条注释写着）：留真键的话内存里 `'autoW' in el` 为真、
    // 而 `JSON.stringify` 又把它丢掉 —— 内存里与盘上两个样，判据跟着飘。
    // 用例：拖缩放手柄清掉那一轴的自适应（`ICanvasEditor`）与面板里手工填数都走这条。
    const m0 = addEl(blankModel(), { ...newElement('text', 0, 0, 0), autoW: 'content', autoH: 'content' } as never);
    const id = m0.elements[0].id;
    const m1 = updateEl(m0, id, { autoW: undefined } as never);
    expect('autoW' in m1.elements[0]).toBe(false);
    expect((m1.elements[0] as ICanvasTextEl).autoH).toBe('content'); // 另一轴**不受影响**（一根手柄只管一轴）
    expect(JSON.parse(JSON.stringify(m1.elements[0]))).toEqual(m1.elements[0]); // 盘上与内存里同一个样
    // 阴性对照：传一个真值 ⇒ 键留着、值就是那个
    expect('autoW' in updateEl(m0, id, { autoW: 'content' } as never).elements[0]).toBe(true);
  });

  it('removeEls 一次删一批', () => {
    let m = blankModel();
    m = addEl(m, newElement('text', 0, 0, 0));
    m = addEl(m, newElement('text', 0, 0, 0));
    m = addEl(m, newElement('text', 0, 0, 0));
    const m2 = removeEls(m, [m.elements[0].id, m.elements[2].id]);
    expect(m2.elements).toHaveLength(1);
  });

  it('duplicateEl 偏移 8px 且 id 是新的（看得出是两份，不是叠在一起）', () => {
    const m0 = addEl(blankModel(), newElement('text', 0, 100, 100));
    const src = m0.elements[0];
    const m1 = duplicateEl(m0, src.id);
    expect(m1.elements).toHaveLength(2);
    const copy = m1.elements[1];
    expect(copy.id).not.toBe(src.id);
    expect([copy.x, copy.y]).toEqual([108, 108]);
  });

  it('元素数有上限（防的是一次性插几千个那种死循环）', () => {
    const many = Array.from({ length: MAX_ELEMENTS + 10 }, () => newElement('text', 0, 0, 0));
    const m = many.reduce((acc, e) => addEl(acc, e), blankModel());
    expect(m.elements).toHaveLength(MAX_ELEMENTS);
  });

  it('setSetup 只合并不覆盖（改纸张不该把边距弄丢）', () => {
    const m = setSetup(setSetup(blankModel(), { paper: 'A3', margin: 40 }), { paper: 'A4' });
    expect(m.setup).toEqual({ paper: 'A4', margin: 40 });
  });
});

describe('setPages', () => {
  it('至少一页、至多 MAX_PAGES（没有页的画布画不出来）', () => {
    expect(setPages(blankModel(), 0).pages).toBe(1);
    expect(setPages(blankModel(), -3).pages).toBe(1);
    expect(setPages(blankModel(), 9999).pages).toBe(MAX_PAGES);
  });

  it('🔴 缩页时把落在被删页面上的元素一起删掉（留着就是「指向不存在的纸」的脏模型）', () => {
    let m = setPages(blankModel(), 3);
    m = addEl(m, newElement('text', 0, 0, 0));
    m = addEl(m, newElement('text', 1, 0, 0));
    m = addEl(m, newElement('text', 2, 0, 0));
    const m2 = setPages(m, 2);
    expect(m2.pages).toBe(2);
    expect(m2.elements.map((e) => e.page)).toEqual([0, 1]);
  });

  it('加页不动元素', () => {
    let m = addEl(blankModel(), newElement('text', 0, 0, 0));
    m = setPages(m, 5);
    expect(m.elements).toHaveLength(1);
  });
});

describe('addPage / removePageAt —— 右栏「页面管理」的那两个动作', () => {
  it('加一页：页数 +1，元素一件不动（加页就只是加页，不顺手切正文）', () => {
    let m = addEl(blankModel(), newElement('text', 0, 0, 0));
    m = addPage(m)!;
    expect(m.pages).toBe(2);
    expect(m.elements.map((e) => e.page)).toEqual([0]);
  });

  it('顶到 MAX_PAGES 时给 null —— 面板要能说一句「到顶了」，而不是点了没反应', () => {
    expect(addPage(setPages(blankModel(), MAX_PAGES))).toBeNull();
  });

  it('🔴 删中间那页：这一页上的元素一起走，**后面每一页整体前移一格**', () => {
    let m = setPages(blankModel(), 3);
    m = addEl(m, newElement('text', 0, 0, 0));
    m = addEl(m, newElement('text', 1, 0, 0));
    m = addEl(m, newElement('text', 1, 0, 0));
    m = addEl(m, newElement('text', 2, 0, 0));
    const m2 = removePageAt(m, 1);
    expect(m2.pages).toBe(2);
    // 第 1 页那件留着、原第 2 页那两件随页而去、原第 3 页那件成了第 2 页的
    // （不前移就是个**指向不存在的纸**的脏模型：渲染时消失、导出时又冒出来）
    expect(m2.elements.map((e) => e.page)).toEqual([0, 1]);
  });

  it('🔴 删第 1 页：它后面那页单独换过的纸要并进 setup（pageSetups[0] 恒为空，不并就静默丢）', () => {
    let m = setPages(blankModel(), 3);
    m = setPageSetup(m, 1, { paper: 'A5' });
    expect(setupOfPage(m, 1).paper).toBe('A5');
    const m2 = removePageAt(m, 0);
    expect(m2.pages).toBe(2);
    // 原来的第 2 页升成第 1 页，它那份 A5 **还在**（并进了 `setup` 本身）
    expect(setupOfPage(m2, 0).paper).toBe('A5');
    expect(m2.pageSetups?.[0] ?? null).toBeNull();
    expect((m2.pageSetups ?? []).length).toBeLessThanOrEqual(m2.pages);
  });

  it('只剩一页 / 页码越界都不许删（原样返回，连对象都不换）', () => {
    const one = blankModel();
    expect(removePageAt(one, 0)).toBe(one);
    const three = setPages(blankModel(), 3);
    expect(removePageAt(three, 3)).toBe(three);
    expect(removePageAt(three, -1)).toBe(three);
  });
});

describe('movePage / movedPageIndex —— 拖拽改页序', () => {
  it('搬一页：这一页上的元素跟着走，后面几页整体让位（移动，不是交换）', () => {
    let m = setPages(blankModel(), 3);
    m = addEl(m, newElement('text', 0, 0, 0)); // 甲：第 1 页
    m = addEl(m, newElement('text', 1, 0, 0)); // 乙：第 2 页
    m = addEl(m, newElement('text', 2, 0, 0)); // 丙：第 3 页
    const m2 = movePage(m, 0, 2); // 第 1 页拖到第 3 位
    // 甲 → 第 3 页；乙丙各上移一格（交换的话就成 [2,1,0] 了）
    expect(m2.elements.map((e) => e.page)).toEqual([2, 0, 1]);
    expect(m2.pages).toBe(3);
  });

  it('🔴 差量跟着页走：换过 A5 的那一页搬到第 1 位还是 A5（并进 setup）', () => {
    let m = setPages(blankModel(), 3);
    m = setPageSetup(m, 2, { paper: 'A5' });
    const m2 = movePage(m, 2, 0);
    expect(setupOfPage(m2, 0).paper).toBe('A5');
    expect(m2.pageSetups?.[0] ?? null).toBeNull(); // 第 1 页那一格恒为空
  });

  it('搬中间那页时，它自己那份差量跟着它走（不是留在原位）', () => {
    let m = setPages(blankModel(), 3);
    m = setPageSetup(m, 1, { margin: 40 });
    const m2 = movePage(m, 1, 2);
    expect(hasOwnSetup(m2, 2)).toBe(true);
    expect(hasOwnSetup(m2, 1)).toBe(false);
  });

  it('没动的情形一律原样返回：同位、越界、非数', () => {
    const m = setPages(blankModel(), 3);
    expect(movePage(m, 1, 1)).toBe(m);
    expect(movePage(m, 0, 3)).toBe(m);
    expect(movePage(m, -1, 0)).toBe(m);
    expect(movePage(m, NaN, 0)).toBe(m);
  });

  it('movedPageIndex 与搬完之后的位置逐格对得上（面板那个「当前页跟着走」读的就是它）', () => {
    for (const [from, to] of [[0, 2], [2, 0], [1, 3], [3, 1]]) {
      const before = [0, 1, 2, 3];
      const after = before.map((p) => movedPageIndex(from, to, p));
      // 仍然是一个双射（少了这条，两页会撞到同一个下标 —— 那就是「指向不存在的纸」）
      expect([...after].sort((x, y) => x - y), `${from}->${to}`).toEqual(before);
      expect(after[from], `${from}->${to}`).toBe(to);
    }
  });
});

describe('撤销栈', () => {
  it('推一步、撤一步、再重做回来', () => {
    const a = blankModel();
    const b = addEl(a, newElement('text', 0, 0, 0));
    let h = pushHistory(newHistory(a), b);
    expect(h.present.elements).toHaveLength(1);
    h = undo(h);
    expect(h.present.elements).toHaveLength(0);
    h = redo(h);
    expect(h.present.elements).toHaveLength(1);
  });

  it('撤到底 / 重做到顶都是空操作（不抛、不越界）', () => {
    const a = blankModel();
    let h = newHistory(a);
    expect(undo(h).present).toBe(a);
    expect(redo(h).present).toBe(a);
  });

  it('🔴 merge 那一步不占历史（连续拖动不许把栈冲光）', () => {
    const a = blankModel();
    const b = addEl(a, newElement('text', 0, 0, 0));
    let h = pushHistory(newHistory(a), b);
    const id = b.elements[0].id;
    for (let i = 1; i <= 20; i++) h = pushHistory(h, updateEl(h.present, id, { x: i }), { merge: true });
    expect(h.past).toHaveLength(1); // 前面那一步 + 合并掉的 20 步 = 仍只有 1 步
    h = undo(h);
    expect(h.present.elements).toHaveLength(0); // 一撤就回到「还没插这个元素」
  });

  it('新的一步会清掉重做栈（撤了一半又改，就不该还能重做回去）', () => {
    const a = blankModel();
    let h = pushHistory(newHistory(a), addEl(a, newElement('text', 0, 0, 0)));
    h = undo(h);
    expect(h.future).toHaveLength(1);
    h = pushHistory(h, addEl(a, newElement('formula', 0, 0, 0)));
    expect(h.future).toHaveLength(0);
  });

  it('栈深有上限（拖久了不会把内存堆爆）', () => {
    let h = newHistory(blankModel());
    for (let i = 1; i <= HISTORY_MAX + 20; i++) h = pushHistory(h, setSetup(h.present, { margin: i }));
    expect(h.past.length).toBeLessThanOrEqual(HISTORY_MAX);
  });

  it('推同一个对象不算一步（省掉一整类空渲染）', () => {
    const a = blankModel();
    const h = newHistory(a);
    expect(pushHistory(h, a)).toBe(h);
  });
});
describe('表格：嵌套的增删改（同一批函数，坐标相对**那一格**）', () => {
  /** 一张 1×1 表（正好是「从前的容器」迁过来的那个形状），左上那一格里一件文字。 */
  const withTable = () => {
    const child = newElement('text', 0, 10, 20, { w: 100, h: 30, text: '题干' } as never);
    const table = newElement('table', 0, 200, 300, {
      w: 400, h: 150, cols: 1, grid: [[{ children: [child] }]],
    } as never);
    return { m: addEl(blankModel({ paper: 'A4' }), table), tableId: table.id, childId: child.id };
  };
  /** 表里左上那一格的子件（从前的「块里的件」） */
  const kidsOfModel = (m: ReturnType<typeof blankModel>) =>
    gridOf(m.elements[0] as never as ICanvasTableEl)[0][0]!.children;

  it('findEl 找得到格里的件（选中、属性面板全靠它）', () => {
    const { m, childId } = withTable();
    expect(findEl(m, childId)).toMatchObject({ text: '题干' });
    expect(findEl(m, '不存在')).toBeUndefined();
  });

  it('updateEl 改得动格里的件（坐标就是它自己的、相对那一格）', () => {
    const { m, childId } = withTable();
    const out = updateEl(m, childId, { x: 33, y: 44 } as never);
    expect(findEl(out, childId)).toMatchObject({ x: 33, y: 44 });
    // 表自己没被碰
    expect(out.elements[0]).toMatchObject({ x: 200, y: 300, w: 400, h: 150 });
  });

  it('removeEl 删得掉格里的件（表还在）', () => {
    const { m, childId } = withTable();
    const out = removeEl(m, childId);
    expect(out.elements).toHaveLength(1);
    expect(kidsOfModel(out)).toHaveLength(0);
  });

  it('addChild 往表里加（落在**左上那一格**、越界的坐标夹回格内）', () => {
    const { m, tableId } = withTable();
    const out = addChild(m, tableId, newElement('text', 0, 9999, 9999, { text: '乙' } as never));
    const kids = kidsOfModel(out);
    expect(kids).toHaveLength(2);
    expect(kids[1].x).toBeLessThanOrEqual(400);
    expect(kids[1].y).toBeLessThanOrEqual(150);
    // 落点是那一格的**内容区**（坐标从内边距起算，与格内流同一条口径）
    expect(kids[1].x).toBeGreaterThanOrEqual(TABLE_DEFAULT_PAD);
  });

  /* ---------------- 格内坐标 → 纸面坐标：两处换算必须**同一个**偏移 ----------------
   *
   *  「一格内容在格高里的富余」（`cellContentOffset`）要出现在**两处**，漏一处就是
   *  「屏幕上对了、导出件里浮在格顶」或者反过来的那种悄无声息的错位：
   *   ① 渲染（`i-canvas-html.ts`，见 `i-canvas-html.spec.ts` 那一节以及 `i-canvas-table.spec.ts`
   *      的「摊平」那一节）
   *   ② **导出计划**：那一段由客户端**烘进格内坐标**（`cellBlockListOf`），python 那头对
   *      **带坐标的格子**一个 `w:vAlign` / `w:tcMar` 都不写 —— **只有一处算它**，不会有第二遍。
   *  🔴 下面把 ①② 钉在**同一个数**上 —— 它们算的是同一个偏移，不许各算各的。
   *
   *  ⚠️ **从前还有一处**：`dissolveTable`（拆开表格）走 `flatCellKidsOf`，也吃这个富余
   *  —— 2026-10-12 用户口径「删除拆开表格（这个没作用）」把那支整个删了。那个富余没有跟着
   *  消失：`flatCellKidsOf` 自己还在（渲染与「把件拿出格子」两条路），它的富余由
   *  `i-canvas-table.spec.ts` 的「摊平」那一节钉着（居中挪一半、靠底挪整个）。
   *
   *  ⚠️ **更要紧的一条不许被这轮删掉**：`w:vAlign w:val="bottom"` 挪的是**Word 自己量的**
   *  内容高，而画布挪的是 `cellNeedH` 那套估算（图片的占位高也算在内）⇒ 两边对不上
   *  —— 这正是「导出成真 Word 表」之后改由客户端烘进坐标的那个理由（用户口径 2026-10-11
   *  「表格导出还是不正确」）。 */

  /** 1×1 表（放 (200,300)、高 150 —— 比它要的高得多 ⇒ 有富余），格里有 `kid`。 */
  const withKid = (kid: unknown, valign?: ICanvasFlowAlign) => {
    const table = newElement('table', 0, 200, 300, {
      w: 400,
      h: 150,
      cols: 1,
      grid: [[{ children: [kid], ...(valign ? { valign } : {}) }]],
    } as never);
    return { m: addEl(blankModel({ paper: 'A4' }), table), tableId: table.id };
  };
  const offsetOf = (m: ReturnType<typeof blankModel>) => {
    const t = m.elements[0] as ICanvasTableEl;
    return cellContentOffset(t, tableBoxes(t)[0][0]);
  };
  /** 计划里那一格（1×1 表 ⇒ 恒是 `grid[0][0]`）。 */
  const cellOfPlan = (m: ReturnType<typeof blankModel>) => {
    const t = planOf(m).elements.find((e) => e.kind === 'table')!;
    return (t as unknown as { grid: { va?: string; c: { kind: string; x: number; y: number }[] }[][] }).grid[0][0]!;
  };

  it('🔴 `end`：富余是那 97（150 − 53）；**导出计划吃它，吃在坐标上**', () => {
    const img = newElement('image', 0, 10, 20, { w: 100, h: 30, src: 'data:image/png;base64,AA' } as never);
    const { m } = withKid(img, 'end');
    expect(offsetOf(m)).toEqual({ x: 0, y: 97 }); // 150 − (20+30+3) —— 上内边距已经算在件的 `y` 里
    // ① 把件拿出格子（`flatCellKidsOf`）的话，它落在表内 (10, 20+97) —— 富余含在那一份算术里，
    //    由 `i-canvas-table.spec.ts` 的「摊平」那一节逐个数钉着。
    // ② 导出计划：表格整件进计划，格里的图还是**格内**坐标 —— 但那 97 已经烘进去了
    //    （`cellBlockListOf`）：20 + 97 = 117。坐标就是「画布画在哪儿」，与画布对齐；
    //    python 那头对**带坐标的格子**不写 `w:vAlign`，所以不会有第二遍。
    const cell = cellOfPlan(m);
    expect(cell.va).toBe('bottom');
    expect(cell.c).toEqual([expect.objectContaining({ kind: 'image', x: 10, y: 117 })]);
    // 阴性对照：计划里**没有**浮在纸面上的那一件（有的话同一张图在 Word 里印两遍）
    expect(planOf(m).elements.filter((e) => e.kind === 'image')).toHaveLength(0);
  });

  it('缺省（顶）⇒ 富余是 0，导出计划里没有 `va` 也没有偏移', () => {
    const img = newElement('image', 0, 10, 20, { w: 100, h: 30, src: 'data:image/png;base64,AA' } as never);
    const { m } = withKid(img);
    expect(offsetOf(m)).toEqual({ x: 0, y: 0 });
    const cell = cellOfPlan(m);
    expect(cell.va).toBeUndefined(); // 顶对齐是缺省 ⇒ 一个字都不写
    expect(cell.c).toEqual([expect.objectContaining({ kind: 'image', x: 10, y: 20 })]);
  });

  /* ---------- 往**指定的那一格**里加 / 搬（右栏的格选区与「拖进格子」走这条） ---------- */

  /** 一张 2×2 的空表（放在 (200,300)、宽 400、高 150）+ 页面上独立的一件文字。 */
  const twoByTwo = () => {
    const loose = newElement('text', 0, 20, 20, { w: 100, h: 30, text: '散件' } as never);
    const table = newElement('table', 0, 200, 300, {
      w: 400, h: 150, cols: 2,
      grid: [[{ children: [] }, { children: [] }], [{ children: [] }, { children: [] }]],
    } as never);
    const m = addEl(addEl(blankModel({ paper: 'A4' }), loose), table);
    return { m, tableId: table.id, looseId: loose.id };
  };
  /** ⚠️ **按种类找那一张表**，不写死 `elements[i]` —— 搬东西会把页面上的件摘掉，
   *  下标当场错位（那份用例里的表会从 `[1]` 变成 `[0]`）。 */
  const cellOf = (m: ReturnType<typeof blankModel>, r: number, c: number) =>
    gridOf(m.elements.find((e) => e.kind === 'table') as ICanvasTableEl)[r][c] as ICanvasCell;

  it('addChild 带 `at` ⇒ 加进**指定的那一格**（不给 `at` 才是左上角）', () => {
    const { m, tableId } = twoByTwo();
    const out = addChild(m, tableId, newElement('text', 0, 5, 5, { text: '乙' } as never), { r: 1, c: 1 });
    expect((cellOf(out, 1, 1).children[0] as { text?: string }).text).toBe('乙');
    expect(cellOf(out, 0, 0).children).toHaveLength(0);
    // 不给 `at` 的老行为逐字不变
    const dflt = addChild(m, tableId, newElement('text', 0, 5, 5, { text: '丙' } as never));
    expect((cellOf(dflt, 0, 0).children[0] as { text?: string }).text).toBe('丙');
  });

  it('🔴 落在**被合并盖住**的位置 ⇒ 归到那个锚点上（锚点才是模型里真有格子的那一格）', () => {
    const { m, tableId } = twoByTwo();
    // 把第一行两格并成一格：(0,1) 从此是个 `null` 空位
    const merged = updateEl(m, tableId, mergeRect(findEl(m, tableId) as ICanvasTableEl, 0, 0, 0, 1) as never);
    const out = addChild(merged, tableId, newElement('text', 0, 5, 5, { text: '乙' } as never), { r: 0, c: 1 });
    expect(cellOf(out, 0, 1)).toBeNull();
    expect((cellOf(out, 0, 0).children[0] as { text?: string }).text).toBe('乙');
  });

  it('越界的 `at` 夹回表内（拖到边上松手 / 删完行列之后旧选区）', () => {
    const { m, tableId } = twoByTwo();
    const out = addChild(m, tableId, newElement('text', 0, 5, 5, { text: '乙' } as never), { r: 99, c: -3 });
    expect((cellOf(out, 1, 0).children[0] as { text?: string }).text).toBe('乙');
  });

  it('🔴 moveIntoCell：页面上的件搬进某一格 —— 从页面上**摘掉**、`page` 取表的、id 不变', () => {
    const { m, tableId, looseId } = twoByTwo();
    const out = moveIntoCell(m, looseId, tableId, { r: 1, c: 1 });
    expect(out.elements).toHaveLength(1); // 页面上那件没了
    expect(findEl(out, looseId)).toBeDefined(); // 但还在（在格子里）
    expect((findEl(out, looseId) as { page: number }).page).toBe(0);
    expect(cellOf(out, 1, 1).children.map((k) => k.id)).toEqual([looseId]);
  });

  it('搬进去的件**排在那一格的最后**（`stack` 自由排布靠 `y` 定次序，接在下缘才符合直觉）', () => {
    const { m, tableId, looseId } = twoByTwo();
    const first = newElement('text', 0, 0, 0, { w: 100, h: 30, text: '先' } as never);
    const withOne = addChild(m, tableId, first, { r: 1, c: 1 });
    const out = moveIntoCell(withOne, looseId, tableId, { r: 1, c: 1 });
    const kids = cellOf(out, 1, 1).children;
    expect(kids.map((k) => k.id)).toEqual([first.id, looseId]);
    expect(kids[1].y).toBeGreaterThanOrEqual(30); // 接在「先」的下缘
  });

  it('格子里的一件也能搬去**另一格**（同一个表内换格）', () => {
    const { m, tableId, looseId } = twoByTwo();
    const inCell = moveIntoCell(m, looseId, tableId, { r: 0, c: 0 });
    const out = moveIntoCell(inCell, looseId, tableId, { r: 1, c: 1 });
    expect(cellOf(out, 0, 0).children).toHaveLength(0);
    expect(cellOf(out, 1, 1).children.map((k) => k.id)).toEqual([looseId]);
  });

  it('🔴 不许搬进**自己里面**（表搬进自己的格子）——返回同一个对象，连撤销都不白记一步', () => {
    const { m, tableId } = twoByTwo();
    expect(moveIntoCell(m, tableId, tableId, { r: 0, c: 0 })).toBe(m);
  });

  it('🔴 也不许搬进**自己的后代**里（嵌套的表搬进里面那张表 —— 成环下一次读盘就崩）', () => {
    const { m, tableId } = twoByTwo();
    const inner = newElement('table', 0, 0, 0, { w: 100, h: 50, cols: 1, grid: [[{ children: [] }]] } as never);
    const nested = moveIntoCell(m, inner.id, tableId, { r: 0, c: 0 });
    // ⚠️ `inner` 本来不在模型里，先塞进格子再试
    const withInner = addChild(m, tableId, inner, { r: 0, c: 0 });
    expect(moveIntoCell(withInner, tableId, inner.id, { r: 0, c: 0 })).toBe(withInner);
    expect(nested).toBe(m); // 不在模型里的目标：原样返回
  });

  it('目标表 / 那一件不存在 ⇒ 原样返回（不凭空造一个模型，免得白记一步撤销）', () => {
    const { m, tableId, looseId } = twoByTwo();
    expect(moveIntoCell(m, looseId, '不存在', { r: 0, c: 0 })).toBe(m);
    expect(moveIntoCell(m, '不存在', tableId, { r: 0, c: 0 })).toBe(m);
    expect(moveIntoCell(m, looseId, looseId, { r: 0, c: 0 })).toBe(m);
  });
});

describe('cellHolding / cellFillHeightOf：这一件住在**哪一格**、那一格现在多高（用户口径 2026-10-11「图片的高也要支持撑满」＋「是单元格里面的」）', () => {
  /** `cellFillHeightOf` 的**唯一**用处：右栏按「撑满（高）」的那一下，先把 `h` 写成这个数
   *  （见 `ICanvasEditSections.tsx` 的 `setAuto`）—— 所以这一节量的是「按下那一刻，这一格
   *  **画出来**有多高」，不是「它自己要多少高」。 */

  /** 1×1 表（`w`×`h` 写死、`pad` 随用例）＋里面一件图。 */
  const oneCell = (h: number, seed: Record<string, unknown> = {}, cellSeed: Record<string, unknown> = {}) => {
    const table = newElement('table', 0, 100, 100, { w: 400, h, cols: 1, ...seed, grid: [[{ children: [], ...cellSeed }]] } as never);
    const kid = newElement('image', 0, 0, 0, { w: 100, h: 50, src: 'data:image/png;base64,AA' } as never);
    const m = addChild(addEl(blankModel({ paper: 'A4' }), table), table.id, kid, { r: 0, c: 0 });
    return { m, table: findEl(m, table.id) as ICanvasTableEl, tableId: table.id, kidId: kid.id };
  };

  it('🔴 一格里的件：报出**哪张表、哪一格**，而「剩余高」＝这一格的高刨掉上下内边距', () => {
    const { m, tableId, kidId } = oneCell(200, { pad: 10 });
    const at = cellHolding(m, kidId)!;
    expect(at.table.id).toBe(tableId);
    // 认的就是**那一格本身**（对象身份）—— 后面写 `h` 要靠它
    expect(at.cell).toBe(gridOf(findEl(m, tableId) as ICanvasTableEl)[0][0]);
    expect(cellFillHeightOf(m, kidId)).toBe(180); // 200 − 10 − 10
  });

  it('格子自己的 `pad` 覆盖表的缺省（量的是同一套：`padSidesOf`）', () => {
    const { m, kidId } = oneCell(200, { pad: 10 }, { pad: 4 });
    expect(cellFillHeightOf(m, kidId)).toBe(192); // 200 − 4 − 4
  });

  it('🔴 跨行的格子（`rs = 2`）：撑满撑的是**所跨那几行之和**（与 `cellNeedH` 同一个口径）', () => {
    const table = newElement('table', 0, 100, 100, {
      w: 400, h: 200, cols: 1, pad: 0,
      grid: [[{ children: [], rs: 2 }], [null]],
    } as never);
    const kid = newElement('image', 0, 0, 0, { w: 100, h: 50, src: 'data:image/png;base64,AA' } as never);
    const m = addChild(addEl(blankModel({ paper: 'A4' }), table), table.id, kid, { r: 0, c: 0 });
    expect(rowHeightsOf(findEl(m, table.id) as ICanvasTableEl)).toEqual([100, 100]);
    expect(cellFillHeightOf(m, kid.id)).toBe(200); // 两行之和，**不是** 100
  });

  it('🔴 嵌套：认的是**离它最近的那张表**（内层那张），不是外面那张', () => {
    const outer = newElement('table', 0, 100, 100, { w: 500, h: 300, cols: 1, pad: 0, grid: [[{ children: [] }]] } as never);
    const inner = newElement('table', 0, 0, 0, { w: 200, h: 100, cols: 1, pad: 0, grid: [[{ children: [] }]] } as never);
    const kid = newElement('image', 0, 0, 0, { w: 100, h: 50, src: 'data:image/png;base64,AA' } as never);
    let m = addChild(addEl(blankModel({ paper: 'A4' }), outer), outer.id, inner, { r: 0, c: 0 });
    m = addChild(m, inner.id, kid, { r: 0, c: 0 });
    expect(cellHolding(m, kid.id)!.table.id).toBe(inner.id);
    expect(cellFillHeightOf(m, kid.id)).toBe(100); // 内层那格的高
    // 反面：**内层那张表自己**住在外面那格的格子里 ⇒ 认的是外层（它就是「人家格子里的一件」）
    expect(cellHolding(m, inner.id)!.table.id).toBe(outer.id);
    expect(cellFillHeightOf(m, inner.id)).toBe(300); // 外层那一格的高
  });

  it('阴性对照：页面上的件（不住在任何格子里）⇒ 两个都 `null`（右栏那一支据此**不写** `h`）', () => {
    const loose = newElement('image', 0, 10, 10, { w: 100, h: 50, src: 'data:image/png;base64,AA' } as never);
    const m = addEl(blankModel({ paper: 'A4' }), loose);
    expect(cellHolding(m, loose.id)).toBeNull();
    expect(cellFillHeightOf(m, loose.id)).toBeNull();
    // 连 id 都不存在也一样（同一个 `null` 出口，调用方不必分两种「没有」）
    expect(cellHolding(m, '不存在')).toBeNull();
    expect(cellFillHeightOf(m, '不存在')).toBeNull();
  });

  it('🔴 是**纯读**：问两次、模型逐字节不变（它紧挨着一次 `edit.edit`，绝不许自己写盘）', () => {
    const { m, kidId } = oneCell(200, { pad: 10 });
    const snapshot = JSON.stringify(m);
    expect(cellFillHeightOf(m, kidId)).toBe(180);
    expect(cellFillHeightOf(m, kidId)).toBe(180);
    expect(JSON.stringify(m)).toBe(snapshot);
  });
});

describe('moveOutOfCell：把格里的件**拿出来**（用户口径 2026-10-11「拖入单元格的元件拖不出来了」）', () => {
  /** 2×2 的表（200,300 / 400×150）＋ 一件已经住在 (1,1) 那一格里的文字。 */
  const inCell = () => {
    const table = newElement('table', 0, 200, 300, {
      w: 400, h: 150, cols: 2,
      grid: [[{ children: [] }, { children: [] }], [{ children: [] }, { children: [] }]],
    } as never);
    const kid = newElement('text', 0, 6, 6, { w: 100, h: 30, text: '格里的字' } as never);
    const m = addChild(addEl(blankModel({ paper: 'A4' }), table), table.id, kid, { r: 1, c: 1 });
    // ⚠️ 表要**从模型里取**：`addChild` 换的是一份新模型，手上那个 `table` 的格子还是空的
    return { m, table: findEl(m, table.id) as ICanvasTableEl, tableId: table.id, kidId: kid.id };
  };

  it('🔴 正题：**成为表格的兄弟**（落在表所在那一层、排在表后面），坐标 ＝ 它在表内的位置 ＋ 位移', () => {
    const { m, table, tableId, kidId } = inCell();
    const flat = flatCellKidsOf(table).find((p) => p.el.id === kidId)!;
    const out = moveOutOfCell(m, kidId, { x: 30, y: 40 });
    // 页面上多了一件、且**排在表后面**（同层、就在它后面 —— 与 dissolveTable 同一条排法）
    expect(out.elements.map((e) => e.id)).toEqual([tableId, kidId]);
    expect(findEl(out, kidId)).toMatchObject({
      x: Math.round(table.x + flat.x + 30),
      y: Math.round(table.y + flat.y + 40),
      page: table.page,
    });
    // 那一格里一个字节都没剩
    expect(flatCellKidsOf(out.elements[0] as ICanvasTableEl)).toHaveLength(0);
  });

  it('嵌在**别的表格格子里**的表，里面的件拿出来 ⇒ 落在它爸爸那一格里（不抛到页面顶层）', () => {
    const outer = newElement('table', 0, 100, 100, {
      w: 500, h: 300, cols: 1, grid: [[{ children: [] }]],
    } as never);
    const inner = newElement('table', 0, 10, 20, {
      w: 200, h: 100, cols: 1, grid: [[{ children: [] }]],
    } as never);
    const kid = newElement('text', 0, 4, 4, { w: 60, h: 20, text: '里' } as never);
    let m = addChild(addEl(blankModel({ paper: 'A4' }), outer), outer.id, inner, { r: 0, c: 0 });
    m = addChild(m, inner.id, kid, { r: 0, c: 0 });
    const out = moveOutOfCell(m, kid.id, { x: 5, y: 5 });
    expect(out.elements.map((e) => e.id)).toEqual([outer.id]); // 页面上仍只有外面那张表
    const outerCell = (gridOf(findEl(out, outer.id) as ICanvasTableEl)[0][0] as ICanvasCell).children;
    expect(outerCell.map((k) => k.id)).toEqual([inner.id, kid.id]); // 是内层表的**兄弟**
  });

  it('阴性对照：页面上的件（不在任何格子里）⇒ 返回**同一个对象**（不白记一步撤销）', () => {
    const loose = newElement('text', 0, 10, 10, { text: '页面上' } as never);
    const m = addEl(blankModel({ paper: 'A4' }), loose);
    expect(moveOutOfCell(m, loose.id, { x: 30, y: 40 })).toBe(m);
  });

  it('阴性对照：**已经出来了**再调一次 ⇒ 同样返回原对象（它不再是格子里的件）', () => {
    const { m, kidId } = inCell();
    const out = moveOutOfCell(m, kidId, { x: 30, y: 40 });
    expect(moveOutOfCell(out, kidId, { x: 30, y: 40 })).toBe(out);
  });

  it('id 不存在 / 位移带小数 ⇒ 原样返回 / 落地坐标取整（半像素的框看着比邻块粗一档）', () => {
    const { m, table, kidId } = inCell();
    expect(moveOutOfCell(m, '不存在', { x: 1, y: 1 })).toBe(m);
    const flat = flatCellKidsOf(table).find((p) => p.el.id === kidId)!;
    const out = moveOutOfCell(m, kidId, { x: 0.4, y: 0.6 });
    const el = findEl(out, kidId)!;
    expect(Number.isInteger(el.x) && Number.isInteger(el.y)).toBe(true);
    expect(el.y).toBe(Math.round(table.y + flat.y + 0.6));
  });

  it('🔴 外面那张表**转过** ⇒ 落点先折回纸面再加位移，**折的是「件心」**（第一百一十轮）', () => {
    // 病根一：`found.x/y`（`flatCellKidsOf` 给的表内位置）是**没转过**那一套里的，
    // 而 `d` 是**纸面**位移 —— 直接相加 ⇒ 从一张转过 90° 的表里把件拖到表外，
    // 它落在离手指**差一整个转置**的地方（`(+30,+40)` 的位移会让件往左跑）。
    // 病根二：折的**不能是左上角** —— 格里的件跟着表一起转，画在屏幕上那一份是斜的；
    // 落下来的是**没转过**的框，拿左上角对齐 ⇒ 新框的**中心**偏
    // `(w/2, h/2) − R(angle)·(w/2, h/2)`（真机：60×60 的图、转 90° ⇒ **整整差 60px**）。
    const { m, table, kidId } = inCell();
    const t90 = { ...table, angle: 90 };
    const m90 = updateEl(m, table.id, { angle: 90 } as never);
    expect((findEl(m90, table.id) as ICanvasTableEl).angle).toBe(90);
    const flat = flatCellKidsOf(t90).find((p) => p.el.id === kidId)!;
    const kid = findEl(m90, kidId)!;
    // 手算一份**独立**的期望值（顺时针 90°：`(dx,dy) → (−dy,dx)`，绕表框心，
    // 取的是**件心**）—— 不调被测代码里的 `rotAbout`，不然只是把实现照抄一遍。
    const cx = t90.x + t90.w / 2;
    const cy = t90.y + t90.h / 2;
    const dx = t90.x + flat.x + kid.w / 2 - cx;
    const dy = t90.y + flat.y + kid.h / 2 - cy;
    const out = moveOutOfCell(m90, kidId, { x: 30, y: 40 });
    const el = findEl(out, kidId)!;
    expect(el.x).toBe(Math.round(cx - dy - kid.w / 2 + 30));
    expect(el.y).toBe(Math.round(cy + dx - kid.h / 2 + 40));
    // 阳性对照：**没转过**那一份不能被这条改动带走（同一个夹具、同一份位移）
    const out0 = moveOutOfCell(m, kidId, { x: 30, y: 40 });
    expect(findEl(out0, kidId)!.x).toBe(Math.round(t90.x + flat.x + 30));
    expect(findEl(out0, kidId)!.y).toBe(Math.round(t90.y + flat.y + 40));
    // 而且两者**确实不是一个数**（不然上面那条断言恒真、什么也没守住）
    expect(el.x).not.toBe(findEl(out0, kidId)!.x);
    // 🔴 中心那一份**守恒**：转过之后的落点，与「原来那一件在屏幕上的心 ＋ 位移」重合
    //    （这才是「落在眼睛看到的地方」；左上角那一条上面已经证伪）
    expect(el.x + kid.w / 2).toBeCloseTo(cx - dy + 30, 0);
    expect(el.y + kid.h / 2).toBeCloseTo(cy + dx + 40, 0);
  });
});

describe('insertSizeFor：插进来的默认尺寸跟着**版心**走', () => {
  const A4 = { contentW: 682, contentH: 1011 };
  const A5 = { contentW: 447, contentH: 682 };

  it('🔴 与纸同量级的那几样跟着缩（真机上 A4→A5 之后按 A4 版的数插就挂在纸外）', () => {
    expect(insertSizeFor('text', A4)).toEqual({ w: 409, h: 40 });
    expect(insertSizeFor('text', A5)).toEqual({ w: 268, h: 40 });
    expect(insertSizeFor('rule', A5).w).toBe(447); // 「横贯版心」—— 不是写死的 400
    expect(insertSizeFor('binding', A5).h).toBe(682); // 密封线竖贯版心（原来恒 600，A3 上只到一半）
    expect(insertSizeFor('binding', A4).h).toBe(1011);
    expect(insertSizeFor('table', A5).w).toBeLessThan(A5.contentW);
  });

  it('本来就小的那几样**不动**（填空/图片/形状/页码在 A3 上也还是那么大）', () => {
    for (const k of ['fill', 'image', 'shape', 'pagenum', 'watermark', 'formula'] as const) {
      expect(insertSizeFor(k, A5), k).toEqual(insertSizeFor(k, A4));
      expect(insertSizeFor(k, { contentW: 1011, contentH: 1475 }), k).toEqual(insertSizeFor(k, A4));
    }
  });

  it('版心小到离谱也不给 0（`custom` 那种怪尺寸）', () => {
    expect(insertSizeFor('rule', { contentW: 1, contentH: 1 }).w).toBeGreaterThanOrEqual(40);
    expect(insertSizeFor('binding', { contentW: 1, contentH: 1 }).h).toBeGreaterThanOrEqual(40);
  });

  it('插出来真的用上了这个尺寸（`newElement` 吃的就是它当 seed）', () => {
    const size = insertSizeFor('rule', A5);
    const el = newElement('rule', 0, 0, 0, size);
    expect({ w: el.w, h: el.h }).toEqual(size);
  });
});

describe('每页各自的设置（默认跟随上一页）', () => {
  const three = () => setPages(blankModel({ paper: 'A4', margin: 56 }), 3);

  it('🔴 第 2 页改纸：只影响它**和跟着它**的页，第 1 页不受影响', () => {
    const m = setPageSetup(three(), 1, { paper: 'A5' });
    expect(geometryOfPage(m, 0).paper).toBe('A4');
    expect(geometryOfPage(m, 1).paper).toBe('A5');
    expect(geometryOfPage(m, 2).paper).toBe('A5'); // 第 3 页没写 ⇒ 跟随第 2 页
  });

  it('🔴 第 1 页改的是**整份默认**：没覆盖过的后面几页跟着变，覆盖过的那一格不动', () => {
    let m = setPageSetup(three(), 1, { margin: 100 });
    m = setPageSetup(m, 0, { paper: 'A3' });
    expect(geometryOfPage(m, 1).paper).toBe('A3'); // 跟着变
    expect(geometryOfPage(m, 1).margin.left).toBe(100); // 但它自己那一格还在
  });

  it('🔴 `flow`（纵排开关）是**整份**的：在第 2 页点它写的是文档默认 —— 否则「看着能点、点了不生效」', () => {
    const m = setPageSetup(three(), 1, { flow: true });
    expect(m.setup.flow).toBe(true);
    expect(m.pageSetups?.[1] ?? null).toBeNull(); // 不落进差量
  });

  it('存的是**差量**（只留改过的格子），`undefined` = 把那一格放回去跟随', () => {
    let m = setPageSetup(three(), 2, { margin: 80 });
    expect(setupOfPage(m, 2).margin).toBe(80);
    m = setPageSetup(m, 2, { margin: undefined });
    expect(setupOfPage(m, 2).margin).toBe(56); // 回到跟随
    expect(m.pageSetups?.[2]).toBeNull();
  });

  it('`clearPageSetup`：整条回到跟随上一页', () => {
    let m = setPageSetup(three(), 1, { paper: 'A5', margin: 90 });
    expect(papersDiffer(m)).toBe(true);
    m = clearPageSetup(m, 1);
    expect(papersDiffer(m)).toBe(false);
    expect(geometryOfPage(m, 1).paper).toBe('A4');
  });

  it('`papersDiffer` 只看**纸**真的不一样（边距不同不算）', () => {
    expect(papersDiffer(setPageSetup(three(), 1, { margin: 90 }))).toBe(false);
    expect(papersDiffer(setPageSetup(three(), 1, { orientation: 'landscape' }))).toBe(true);
  });
});

describe('老文件迁移：v3 / v4 —— **两趟今天一个键都不写了**（2026-10-12 退役）', () => {
  /** 一份 v2 的岛（`migrateCanvasModel` 只认版本号，元素那一趟对 v2 是空转） */
  const v2 = (setup: Record<string, unknown>, pageSetups: (Record<string, unknown> | null)[] | undefined = undefined) =>
    ({ ...blankModel(), version: 2, setup, ...(pageSetups ? { pageSetups } : {}) }) as unknown as ICanvasDocModel;

  it('🔴 「页面的左 → 自由」那一趟**不再搬家**：`align` 与 `layout` 两个都原样留着', () => {
    // 用户口径 2026-10-12：「分栏要和单栏一样的逻辑，当前分栏后许多地方逻辑变了，不要有特殊处理，
    // 分栏后里面的组件需要保持和单栏那样」⇒ 页面不再有「排布」这一维（**每一页恒自由**，
    // 见 `ICanvasPageSetup.layout` 那一段），于是当年那趟「搬家」**没有目的地了**：
    // 这两位今天都是**死值**（一个读者都没有）。
    // 🔴 迁移的纪律是「**只加不减**」：死值原样留着（打开再存回去逐字节相同），谁也不许顺手擦。
    const out = migrateCanvasModel(v2({ paper: 'A4', flow: true, align: 'start' }));
    expect(out.setup.align).toBe('start');
    expect(out.setup.layout).toBeUndefined();
    expect(out.version).toBe(I_CANVAS_MODEL_VERSION);
  });

  it('🔴 从前「**分栏页故意不搬**」那条例外已经作废（阴性对照：分栏页与单栏页只差 `cols`）', () => {
    // 🔴 那条例外正是这一轮那个 bug 的**根**：绕开分栏页 ⇒ 分栏页成了盘上唯一一个「纵排」的页面，
    // 比单栏多出一档横向投影（真机症状：用户报的「分栏后移动位置和缩放都不正常」）。
    // 今天两层算的是同一套，唯一的差别只是「哪一格」—— 单栏页那一格是**版心**、分栏页是**某一栏**。
    const plain = migrateCanvasModel(v2({ paper: 'A4', flow: true, align: 'start' }));
    const coled = migrateCanvasModel(v2({ paper: 'A4', flow: true, cols: 2, align: 'start' }));
    expect(coled.setup).toEqual({ ...plain.setup, cols: 2 });
  });

  it('差量那一份同理：**一个字节都不动**（连「判分不分栏」那套判据都不必问了）', () => {
    // `cols: 2` 只在文档默认里、`align: 'start'` 只写在第 2 页的差量里 —— 从前的判据要**叠完差量**
    // 才知道这一页分不分栏（只看差量自己会判错，而屏幕上什么都不报）。今天没有可判的了。
    const m = v2({ paper: 'A4', flow: true, cols: 2 }, [null, { align: 'start' }]);
    const out = migrateCanvasModel(m);
    expect(out.pageSetups?.[1]).toBe(m.pageSetups![1]); // 连对象身份都不动
  });

  it('没得改的一律**原样返回**：设置那一份连对象身份都不动（别凭空给老文件添字段）', () => {
    // ⚠️ 老文件的 `version` 那一格**还是要写回当前值**（不然每次打开都重跑一趟迁移），
    // 所以整份对象换了个壳；但 `setup` 与 `pageSetups` 两份**一个字节都不该变**。
    // ⚠️ 这一份里**主动带上了 `flow: true`**：不带的话它正是「没开纵排」的老卷子，迁移会去
    //    改它 —— 那是**该改**的，不是「没得改」。这条用例守的是「无事可做时别乱换壳」。
    const m = v2({ paper: 'A4', flow: true, layout: 'stack', align: 'center' }, [null, { paper: 'A5' }]);
    const out = migrateCanvasModel(m);
    expect(out).not.toBe(m);
    expect(out.version).toBe(I_CANVAS_MODEL_VERSION);
    expect(out.setup).toBe(m.setup);
    expect(out.pageSetups).toBe(m.pageSetups);
    // 当前版本的文件**整个对象原样回来**（`reflow` 那一族的同一条纪律：没动就别换壳）
    const cur = { ...blankModel(), version: I_CANVAS_MODEL_VERSION };
    expect(migrateCanvasModel(cur)).toBe(cur);
  });
  /** **v4 那趟今天只剩 `flow` 这一半**（用户口径 2026-10-11「版式中删除排布，直接自由；
   *  删除自动纵排开关，直接纵排」）。那一轮把面板上那两颗开关整个撤掉了 ⇒ 盘上**没开纵排**的
   *  卷子得在**打开那一刻**统一过来，否则它们从此**没有任何入口**能改（面板上那个控件没了）。
   *
   *  ⚠️ 当年它还有第二位 `layout: 'stack'`（把「排布还停在竖排」的页搬成自由），
   *  2026-10-12 起**不写了**：页面恒自由，那一维整个退役（见上面那条与
   *  `ICanvasPageSetup.layout`）。`align` 同样一个字节都不动 —— 它是死值，而迁移只加不减。
   *
   *  🔴 从前这里还写着「**分栏页面**（`columnsOf(eff) !== null`）不搬」那个例外 ——
   *  它正是这一轮那个 bug 的根（分栏页成了唯一一个「纵排」的页面），**已删**。 */
  it('`flow` 缺席（＝从前的「自动纵排」关着）⇒ 打开就是 `true`', () => {
    const out = migrateCanvasModel(v2({ paper: 'A4' }));
    expect(out.setup.flow).toBe(true);
  });

  it("`layout: 'column'`（＝从前的「竖排」）**原样留着** —— 页面恒自由，这格是死值", () => {
    const m = v2({ paper: 'A4', flow: true, layout: 'column' }, [null, { layout: 'column' }]);
    const out = migrateCanvasModel(m);
    expect(out.setup.layout).toBe('column');
    expect(out.pageSetups?.[1]?.layout).toBe('column');
  });

  it('🔴 一份 **v2** 老文件**一趟打开就是纵排**（`align` 不再被搬走）', () => {
    // v2 那种几十 MB 的老卷子只有一次机会：打开 → 迁移 → 存回。
    // ⚠️ 这一份里 `flow`/`layout` 都没有（v2 本来就不写这两格）—— 正是要治的那一类。
    const out = migrateCanvasModel(v2({ paper: 'A4', align: 'start' }));
    expect(out.version).toBe(I_CANVAS_MODEL_VERSION);
    expect(out.setup.flow).toBe(true);
    expect(out.setup.layout).toBeUndefined();
    expect(out.setup.align).toBe('start'); // 死值，一个字节都不动
  });

  it('🔴 **新卷子兜不住**：`blankModel()` 两个键都不写，靠 `client-api.ts` 显式带上缺省', () => {
    // 这是本轮**最容易漏**的一处：`blankModel()` 写的是**当前**版本号 ⇒ 新建的空卷子
    // **根本不会被迁移碰**（`version >= I_CANVAS_MODEL_VERSION` 直接返回）。
    // 而面板上那两颗开关已经撤了 ⇒ 漏了 `client-api.ts` 里那一句，症状是
    // 「新建一份空卷子，既没有纵排也不自由，而屏幕上没有任何地方能改」。
    // ⚠️ `blankModel()` 本身**不许**带这两个键：`i-canvas-flow.spec.ts` / `i-canvas-hf.spec.ts`
    //    那一批断言全拿它当「不纵排」的底（`reflow` 在 `flow` 假值上原样返回）。
    expect(blankModel().setup.flow).toBeUndefined();
    expect(blankModel().setup.layout).toBeUndefined();
    // 而新建 `.ick` 那条路显式带上缺省（读源码守：这是「屏幕上看得出来、坏了不报错」的那一类）
    const src = readFileSync(new URL('../client-api.ts', import.meta.url), 'utf8');
    expect(src).toContain('I_CANVAS_FLOW_DEFAULTS');
    expect(src).toMatch(/blankModel\(\s*kind === 'ick'\s*\?\s*\{ \.\.\.I_CANVAS_FLOW_DEFAULTS \}/);
  });
});

describe('打散表格（2026-10-19）', () => {
  const build = () => {
    let m = blankModel({ paper: 'A4', flow: true });
    const a = newElement('text', 0, 7, 7, { w: 100, h: 21, text: 'A. 甲' });
    const b = newElement('text', 0, 7, 7, { w: 100, h: 21, text: 'B. 乙' });
    const t = newElement('table', 0, 100, 50, {
      w: 400,
      h: 60,
      cols: 2,
      grid: [[{ children: [a] } as never, { children: [b] } as never]],
      border: undefined,
    } as never);
    m = addEl(m, t);
    return { m, tableId: t.id, aId: a.id, bId: b.id };
  };

  it('删掉表框，格里的件按原位置回到页面', () => {
    const { m, tableId } = build();
    const r = explodeTable(m, tableId)!;
    expect(r.model.elements.some((e) => e.kind === 'table')).toBe(false);
    expect(r.model.elements.filter((e) => e.kind === 'text')).toHaveLength(2);
    const got = r.model.elements.filter((e) => e.kind === 'text') as { text: string; x: number; y: number }[];
    expect(got.map((e) => e.text)).toEqual(['A. 甲', 'B. 乙']);
    // 表 x=100、内边距 7 ⇒ 第一格 107；第二格从 100+200 起
    expect(got[0]!.x).toBe(107);
    expect(got[0]!.y).toBe(57);
    expect(got[1]!.x).toBe(307);
    expect(got[1]!.y).toBe(57);
  });

  it('空表 ⇒ 只删表，没有可选的件', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    const t = newElement('table', 0, 100, 50, { w: 100, h: 40, cols: 1, rows: 1 });
    m = addEl(m, t);
    const r = explodeTable(m, t.id)!;
    expect(r.ids).toEqual([]);
    expect(r.model.elements).toHaveLength(0);
  });

  it('不是表 ⇒ null（阴性对照）', () => {
    const m = blankModel({ paper: 'A4', flow: true });
    expect(explodeTable(m, 'nope')).toBeNull();
  });
});
