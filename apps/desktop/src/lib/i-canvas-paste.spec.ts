import { describe, expect, it } from 'vitest';
import { addEl, blankModel, newElement, pasteEls, setPages, setSetup } from './i-canvas-doc';
import { reflow } from './i-canvas-flow';

/** **跨页粘贴**（用户口径 2026-10-16：「复制可以选择页面，再次粘贴到选择页的末尾」＋
 *  「始终插入到选择页的末尾，如果位置不够就把其它内容挤走」）。
 *
 *  实测定下来的两件事（`zz-exp` 那次实验）：
 *  ① **重排认 `page`** —— 手插一件 `page=1`（`y` 给 0 或 99999 都一样）⇒ 落在第 2 页的末尾；
 *  ② **`y` 的坐标系是「每页各自从 0 起」**。
 *  ⇒ 「落到选择页的末尾」＝ 复制品带目标页号、`y` 取那一页现有内容的末尾；后面的内容由重排整体后移。
 *
 *  ⚠️ **找复制品要按 id 差集**（`!before.has(id)`）：早先几轮我用「第一个 id 不等于源件的元素」
 *  去找 —— 那找的是**原来就有的第 2 件** ✗，于是量到的 `page=0 / y=80` 全是它，白绕了三轮。 */
describe('跨页粘贴', () => {
  /** 第 0 页铺 n 块（A4 版心约 1175 高，每块 70 ⇒ 16 块就溢到第 2 页）。 */
  const full = (n: number) => {
    let m = setPages(blankModel(), 2);
    for (let i = 0; i < n; i += 1) m = addEl(m, newElement('text', 0, 10, i * 80, { w: 200, h: 70, text: `第${i}块` } as never));
    return setSetup(m, { paper: 'A4', flow: true });
  };
  const pasteTo1 = (n: number) => {
    // ⚠️ **先跑一趟重排**再粘：真机里编辑器手上的模型每趟都过重排（件上的 `page` 就是它写的），
    //    而 `pasteEls` 判断「目标页存不存在」正是读这个页号 ⇒ 夹具不过重排的话，页号全是 0 ✗
    //    （第一版就栽在这儿：明明第 2 页有内容，却被判成「不存在」而多打了一个分页标记）。
    const m = reflow(full(n));
    const before = new Set(m.elements.map((e) => e.id));
    const withPaste = pasteEls(m, 1, [m.elements[0]]);
    const copyId = withPaste.elements.find((e) => !before.has(e.id))!.id;
    return { copyId, withPaste, out: reflow(withPaste) };
  };

  it('🔴 粘到第 2 页：那一件**留在第 2 页**，且落在该页现有内容的**末尾**', () => {
    const { copyId, withPaste, out } = pasteTo1(16);
    expect(withPaste.elements.find((e) => e.id === copyId)!.page, '粘贴那一刻就该在目标页上').toBe(1);
    const after = out.elements.find((e) => e.id === copyId)!;
    expect(after.page, '重排把粘到第 2 页的件挪走了').toBe(1);
    const peers = out.elements.filter((e) => e.page === 1 && e.id !== copyId);
    expect(after.y).toBeGreaterThanOrEqual(Math.max(...peers.map((e) => e.y)));
  });

  it('🔴 **始终**落到选择页：那一页大半空着也一样（照抄源坐标才会被挤回第 1 页）', () => {
    const { copyId, out } = pasteTo1(3);
    expect(out.elements.find((e) => e.id === copyId)!.page).toBe(1);
  });
});
