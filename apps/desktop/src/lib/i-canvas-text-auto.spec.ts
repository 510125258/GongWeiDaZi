/** **文字框宽高自适应**的钉子（用户口径 2026-10-10：「框本身要支持宽高可设置成自适应内容」，
 *  「宽自适应＝按当前折行取最宽那一行的宽」）。
 *
 *  这一份钉的是**纯函数**那一层（`autoWidthOf` / `widestWrappedLinePx`），不碰 DOM、不碰模型。
 *  自适应宽这一族最难查的两类毛病正好都在这儿：
 *  · **不收敛 / 来回震** ⇒ 每排一次框就变一点，屏幕上看着「抖动」，存盘每存一次长一截；
 *  · **估窄** ⇒ 算出来的框裹不住字，最宽那一行被 `.blk` 的 `overflow:hidden` **裁掉**（丢字）。
 *  所以下面既有「幂等」也有「贴着最宽行、且留有余量」这两组。
 */

import { describe, expect, it } from 'vitest';
import { newElement } from './i-canvas-doc';
import type { ICanvasTextEl } from './i-canvas-model';
import { autoWidthOf, charEm, linesOfText, widestWrappedLinePx } from './i-canvas-text-flow';

/** 一个文字件（body 档 = 14px，与 `I_CANVAS_FONT_PX.body` 对齐）。 */
function txt(text: string, w = 400, tier: ICanvasTextEl['tier'] = 'body'): ICanvasTextEl {
  return newElement('text', 0, 0, 0, { w, h: 20, text, tier } as never) as ICanvasTextEl;
}

const FP = 14; // body 档的字号

describe('`widestWrappedLinePx` —— 折完行之后最宽那一行（自动宽的原语）', () => {
  it('不折行时 = 这一段的宽（全角 1em、西文 0.5em）', () => {
    expect(widestWrappedLinePx('甲甲甲', 400, FP)).toBe(3 * FP);
    expect(widestWrappedLinePx('abc', 400, FP)).toBe(3 * 0.5 * FP);
  });

  it('硬换行按段取**最大**（一个框宽管所有段）', () => {
    expect(widestWrappedLinePx('甲甲甲\n乙', 400, FP)).toBe(3 * FP);
    expect(widestWrappedLinePx('乙\n甲甲甲', 400, FP)).toBe(3 * FP);
  });

  it('🔴 永远不超过框宽（一行放不下就断，断出来的行只会更窄）', () => {
    const text = '甲'.repeat(80);
    for (let w = 20; w <= 400; w += 7) {
      expect(widestWrappedLinePx(text, w, FP)).toBeLessThanOrEqual(w + 1e-6);
    }
  });

  it('🔴 对框宽**单调不减**（自动宽收敛的根据就是这一条）', () => {
    const text = 'abcdefghij'.repeat(9);
    let prev = 0;
    for (let w = 20; w <= 400; w += 3) {
      const cur = widestWrappedLinePx(text, w, FP);
      expect(cur).toBeGreaterThanOrEqual(prev - 1e-6);
      prev = cur;
    }
  });

  it('字距（`ls`）算进每一行（每个字后面加一份）', () => {
    expect(widestWrappedLinePx('甲甲', 400, FP, 5)).toBe(2 * FP + 2 * 5);
  });

  it('🔴 不是「总宽 ÷ 行数」那个平均值（长文最后一行短，平均值会窄出去好几像素）', () => {
    // 9 个全角字符、框只放得下 4 个 ⇒ 断成 3 行（4/4/1），最宽行 = 4 个字
    const text = '甲'.repeat(9);
    const w = 4 * FP;
    expect(widestWrappedLinePx(text, w, FP)).toBe(4 * FP);
    expect((9 * FP) / 3).toBeLessThan(4 * FP); // 平均值确实更窄 —— 拿它当自动宽就会裁字
  });
});

describe('`autoWidthOf` —— 清空 W 就是自适应', () => {
  it('空文字 / 只有空白 ⇒ `null`（不参与，调用方保持 `el.w` 不动）', () => {
    expect(autoWidthOf(txt(''), 400)).toBeNull();
    expect(autoWidthOf(txt('   \n  '), 400)).toBeNull();
  });

  it('短标签：收到「这个标签 + 2px 余量」', () => {
    expect(autoWidthOf(txt('甲'), 400)).toBe(FP + 2);
    expect(autoWidthOf(txt('答案'), 400)).toBe(2 * FP + 2);
  });

  it('硬换行：收到**最宽那一段** + 2px（窄的那段不动它）', () => {
    expect(autoWidthOf(txt('甲甲甲\n乙'), 400)).toBe(3 * FP + 2);
  });

  it('🔴 **幂等**：把算出来的宽再喂回去，结果一个数都不动（这一族最怕每排一次差一点）', () => {
    for (const text of ['甲', '甲甲甲\n乙', 'abcde', '甲'.repeat(120), '价格：￥12.50 元', 'a b c d e f g h i j k l m n o p']) {
      const el = txt(text);
      const once = autoWidthOf(el, 400);
      expect(once).not.toBeNull();
      expect(autoWidthOf(el, once as number)).toBe(once);
    }
  });

  it('🔴 从很窄起步也**收敛**（不会一路塌到 1px，也不会来回震）', () => {
    const el = txt('abcdefghij'.repeat(6));
    const narrow = autoWidthOf(el, 1) as number;
    expect(narrow).toBeGreaterThan(1);
    expect(autoWidthOf(el, narrow)).toBe(narrow); // 到了就不动
  });

  it('🔴 不动点**跟着起步宽走** —— 这是「按当前折行取最宽行」的字面后果，不是毛病', () => {
    // 已经窄到一行两个字了，那「最宽的那一行」就只有两个字宽 ⇒ 收完还是窄框。
    // （要一步撑成「不折行」那么宽的是 `textWidthPx` 那一档 —— 用户明确没选它。）
    const el = txt('abcdefghij'.repeat(6));
    expect(autoWidthOf(el, 1) as number).toBeLessThan(autoWidthOf(el, 400) as number);
  });

  it('🔴 **贴着最宽行、但不裁字**：留的那点余量在 2px 与「一个最宽字符」之间', () => {
    const el = txt('甲乙丙丁戊己庚辛壬癸'.repeat(5));
    const w = autoWidthOf(el, 400) as number;
    const widest = widestWrappedLinePx(el.text, w, FP);
    expect(widest).toBeGreaterThan(w - 2 - FP); // 再窄一点就要多断一行了
    expect(widest).toBeLessThanOrEqual(w - 2 + 1e-6); // 且一定装得下（余量 ≥ 2px）
  });

  it('比一个字还窄的起步宽 ⇒ 撑到「最宽那个字 + 2」（不会死循环）', () => {
    expect(autoWidthOf(txt('甲甲甲甲甲'), 1)).toBe(FP + 2);
  });

  it('含行内公式 ⇒ 照常收敛（公式按字宽估，与 `textWidthPx` 同一条口径）', () => {
    const el = txt('设 $\\dfrac{a}{b}$ 为一个分式');
    const once = autoWidthOf(el, 400);
    expect(once).not.toBeNull();
    expect(autoWidthOf(el, once as number)).toBe(once);
  });

  it('字距越大框越宽（`ls` 参与每一行的宽）', () => {
    const plain = txt('甲乙丙丁');
    const spaced: ICanvasTextEl = { ...txt('甲乙丙丁'), ls: 6 };
    expect(autoWidthOf(spaced, 400) as number).toBeGreaterThan(autoWidthOf(plain, 400) as number);
  });

  it('档位跟着走（title 21px 比 body 14px 宽）', () => {
    const t = txt('甲乙丙', 400, 'title');
    expect(autoWidthOf(t, 400)).toBe(3 * 21 + 2);
  });

  it('🔴 长文按档位算出来的宽**在框宽附近**（既不会无限长胖，也不会塌下去）', () => {
    const el = txt('abcdefghij'.repeat(10)); // 100 个西文字符 = 50em = 700px（不折行的话）
    const w = autoWidthOf(el, 400) as number;
    expect(w).toBeLessThanOrEqual(402);
    expect(w).toBeGreaterThan(400 - FP);
    // 且这个宽下确实还要折行（不是一步撑成「不折行」那么宽）
    expect(linesOfText(el.text, w, FP)).toBeGreaterThan(1);
  });

  it('全角/半角的字宽口径与 `charEm` 同源（不另写一张表）', () => {
    expect(charEm('甲')).toBe(1);
    expect(charEm('a')).toBe(0.5);
    expect(autoWidthOf(txt('aaa'), 400)).toBe(Math.ceil(1.5 * FP) + 2);
  });
});
