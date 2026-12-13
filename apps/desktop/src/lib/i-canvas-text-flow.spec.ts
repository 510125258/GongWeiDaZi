/** **量字 / 切字 / 顺链分配**的钉子。
 *
 *  这一层错了的症状有两种，而且都不报错：
 *  · 估高了 ⇒ 框底留一条缝（看得见，可接受）
 *  · 估低了 ⇒ 多出来的字越过框底，而 `.blk` 是 `overflow:hidden` ⇒ **字被裁掉**（不可接受）
 *  所以最值钱的两条是：**一个字都不丢**（切前切后拼起来与原文逐字相等）、
 *  **算出来一模一样就不动模型**（连点两次「重排一遍」不该产生第二步历史）。
 *
 *  ⚠️ 第八十七轮起「按栏自动切开、凭空冒出新框」那一套（`splitForColumns`）已经退役：
 *  用户口径改成「文字件默认超出即截断，靠**多个文字件连通**实现流动」。现在这一份量的是
 *  另外三件事：**量字**（字号 ⇒ 宽/行）、**切字**（`splitTextAtHeight` 那一族）、
 *  **顺链分配**（`distributeChains` 按 `contNext` 一件件装满）。链的机械本身在
 *  `i-canvas-chain.spec.ts`。
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEXT_LINE_RATIO, addBlankLines, charEm, distributeChains, divideText, hugHeightOf, linesOfText, removeBlankLines, setFormulaHeightProbe, setFormulaWidthProbe, splitTextAtHeight, textHeightPx, textWidthPx, widestWrappedLinePx } from './i-canvas-text-flow';
import { pageGeometryOf } from './i-canvas-geometry';
import { addEl, blankModel, newElement } from './i-canvas-doc';
import type { ICanvasDocModel, ICanvasTextEl } from './i-canvas-model';
import { cutAt, linkNext } from './i-canvas-chain';

/** A4 竖、两栏（栏宽 329）、缺省边距 56 —— 与真机读数同一套数 */
const SETUP = { paper: 'A4' as const, flow: true, cols: 2 };
const BODY = 14; // `I_CANVAS_FONT_PX.body`
const COL_W = 329;
const LINE_H = BODY * TEXT_LINE_RATIO; // 20.3
const BUDGET = pageGeometryOf(SETUP).contentH; // 1011

/** 一栏装得下的行数（49） */
const LINES_PER_COL = Math.floor(BUDGET / LINE_H);

const para = (n = 23) => '字'.repeat(n); // 23 个全角 ⇒ 正好一行（329/14 = 23.5）
/** 同上，只是要多少给多少 —— 数行那几组要**精确**控制每一行的全角数（判据都卡在 23.5 两侧） */
const fw = (n: number) => '字'.repeat(n);

const texts = (m: ICanvasDocModel) => m.elements.filter((e) => e.kind === 'text') as ICanvasTextEl[];

describe('量字：字号 + 宋体的字宽与行高', () => {
  it('全角 1 个字宽、西文与半角 0.5', () => {
    expect(charEm('字')).toBe(1);
    expect(charEm('，')).toBe(1); // 全角标点
    expect(charEm('Ａ')).toBe(1); // 全角字母
    expect(charEm('a')).toBe(0.5);
    expect(charEm('1')).toBe(0.5);
  });

  it('🔴 宋体里当全角画的符号也要算全角（圈号 ① / 罗马数字 Ⅰ / × ÷ °）—— 数漏一个就是估窄一个字', () => {
    // 真机逮到过：`w=65` 而真实 77（差的正是两个这样的符号）
    for (const ch of ['①', 'Ⅰ', '×', '÷', '°', '○', '→', '√']) {
      expect(charEm(ch), ch).toBe(1);
    }
    expect(charEm('a')).toBe(0.5); // ASCII 仍是半个 —— 英文卷子靠它
    expect(charEm('1')).toBe(0.5);
  });

  it('一行容得下几个字由**框宽 ÷ 字号**定（329 / 14 = 23.5）', () => {
    expect(linesOfText(para(23), COL_W, BODY)).toBe(1);
    expect(linesOfText(para(24), COL_W, BODY)).toBe(2); // 第 24 个字过不去
    expect(linesOfText('a'.repeat(47), COL_W, BODY)).toBe(1); // 47 × 0.5 = 23.5 ⇒ 正好一行
    expect(linesOfText('a'.repeat(48), COL_W, BODY)).toBe(2);
  });

  it('`\\n` 是硬换行；空行也算一行（`.txt` 是 `white-space:pre-line`）', () => {
    expect(linesOfText('上\n下', COL_W, BODY)).toBe(2);
    expect(linesOfText('', COL_W, BODY)).toBe(1);
    expect(linesOfText('上\n\n下', COL_W, BODY)).toBe(3);
  });

  it('高度 = 行数 × 字号 × 1.45（`.blk` 的 line-height）', () => {
    expect(textHeightPx(para(23), COL_W, BODY)).toBe(Math.ceil(LINE_H));
    expect(textHeightPx(para(23 * 10), COL_W, BODY)).toBe(Math.ceil(10 * LINE_H));
  });
});

describe('切：装得下就不切，要切就一个字都不丢', () => {
  it('装得下 ⇒ `tail` 为空', () => {
    expect(splitTextAtHeight('短', COL_W, BODY, BUDGET).tail).toBe('');
    expect(splitTextAtHeight(para(23 * 5), COL_W, BODY, BUDGET).tail).toBe('');
  });

  it('🔴 切完拼起来**与原文逐字相等**（估低了会丢字 —— 那是这条存在的理由）', () => {
    const text = Array.from({ length: 60 }, () => para()).join('\n');
    const { head, tail } = splitTextAtHeight(text, COL_W, BODY, 10 * LINE_H);
    expect(head + tail).toBe(text);
    expect(tail.length).toBeGreaterThan(0);
    // 🔴 量这一截要按**切出来的前一截**量（`keepTail = false`，= 元素上那位 `tailCut`）：
    //    它结尾那个 `\n` 是切点、屏幕上不占行盒 —— 按整串量就恒多一行，白掉的是栏底那一行。
    expect(textHeightPx(head, COL_W, BODY, {}, false)).toBeLessThanOrEqual(10 * LINE_H);
    expect(head.endsWith('\n')).toBe(true); // 10 行整段 ⇒ 切在段边界上
  });

  it('切点**可以落在一段中间**（与 Word 一样，接着排下去读得通就行）', () => {
    const one = para(23 * 3); // 一段三行
    const { head, tail } = splitTextAtHeight(one, COL_W, BODY, 1.5 * LINE_H);
    expect(head.length).toBeGreaterThan(0);
    expect(tail.length).toBeGreaterThan(0);
    expect(head + tail).toBe(one);
    expect(head).not.toContain('\n'); // 本来就是一段
  });

  it('`divideText`：每段都不超过预算，拼起来还是原文', () => {
    const text = Array.from({ length: 120 }, () => para()).join('\n');
    const parts = divideText(text, COL_W, BODY, BUDGET);
    expect(parts.length).toBe(Math.ceil(120 / LINES_PER_COL));
    expect(parts.join('')).toBe(text);
    // 除最后一截外都按「切出来的前一截」量（`tailCut` 那一位），最后一截照整串量
    parts.forEach((p, i) => {
      expect(textHeightPx(p, COL_W, BODY, {}, i === parts.length - 1)).toBeLessThanOrEqual(BUDGET);
    });
  });
});

/* ------------------------------------------------------------------------------------------- */
/* **顺链分配**（`distributeChains`）：用户拖出来的连通关系落地的那一趟                                 */
/*                                                                                             */
/* 老口径「按栏自动切开、凭空冒出新框」（`splitForColumns`）在第八十七轮被用户整个否掉了：                */
/* 「文字组件不要自动流到下一页，默认超出后截断，可以通过多个文字组件建立连通的关系实现流动」。            */
/* 于是这一层的规矩换成：**框是用户画的、几个就是几个**（不新建不删除）、流向**只认 `contNext`**           */
/* （不看坐标）、**末件吞下全部剩余**（模型里一个字不丢，屏幕上由 `.blk{overflow:hidden}` 裁）。          */
/* 两条最值钱的判据照旧：**一个字都不丢**、**算出来一样就不动模型**（连点两次不该多一步历史）。            */
/* ------------------------------------------------------------------------------------------- */

describe('顺链分配：按用户画的框一件件装满，剩下的往下传', () => {
  /** 40 段、每段正好一行 —— 分配要在这一串上切好几刀 */
  const full = Array.from({ length: 40 }, () => para()).join('\n');

  /** 摆 N 件文字（第一件拿着原文）并把它们**逐件连起来**：`0 → 1 → 2 …`
   *  （＝用户把第一件那颗连通把手拖到第二件上、再把第二件拖到第三件上）。 */
  function chainOf(heights: number[], text = full) {
    let m = blankModel(SETUP);
    heights.forEach((h, i) => {
      m = addEl(m, newElement('text', 0, 56 + i * 400, 56, { w: COL_W, h, text: i === 0 ? text : '' } as never));
    });
    const els = texts(m);
    for (let i = 1; i < els.length; i += 1) m = linkNext(m, els[i - 1].id, els[i].id);
    return { m, els };
  }
  const dist = (m: ICanvasDocModel) => distributeChains(m, () => COL_W);
  /** 几何那一摞（分配**不许**碰它们任何一个字节） */
  const box = (e: ICanvasTextEl) => ({ id: e.id, page: e.page, x: e.x, y: e.y, w: e.w, h: e.h });
  const joined = (m: ICanvasDocModel) => texts(m).map((e) => e.text).join('');
  /** 4 行装得下：5 行装满（下一段就溢出来） */
  const H5 = 5 * LINE_H;

  it('🔴 **阴性对照**：没连通的件一个字节都不碰（返回**同一个对象**）', () => {
    let m = addEl(blankModel(SETUP), newElement('text', 0, 56, 56, { w: COL_W, h: 100, text: full } as never));
    m = addEl(m, newElement('text', 0, 460, 56, { w: COL_W, h: 100, text: '' } as never));
    // 孤件也各是「一条只含自己的链」⇒ `length > 1` 那一句把它们整个滤掉
    expect(dist(m)).toBe(m);
  });

  it('🔴 链首装满、末件吞下全部剩余：拼起来与原文**逐字相等**', () => {
    const { m } = chainOf([H5, 3 * LINE_H]);
    const out = dist(m);
    const [a, b] = texts(out);
    expect(a.text + b.text).toBe(full);
    expect(a.text.length).toBeGreaterThan(0);
    expect(b.text.length).toBeGreaterThan(0);
    // 🔴 链首那一截**正好装满它自己那个高**（5 行；下一段就装不下了）——
    //    量法必须与 `reflow` 同一把尺子：切出来的前一截（`tailCut` 那一位 ⇒ 结尾的换行不占行盒）
    expect(textHeightPx(a.text, COL_W, BODY, {}, false)).toBe(Math.ceil(H5));
    expect(textHeightPx(`${a.text}${para()}`, COL_W, BODY, {}, false)).toBeGreaterThan(H5);
    // 真切掉了才标 `tailCut`；末件把剩余全吃下 ⇒ **不是**切点（标上去会把用户按的回车也吃掉）
    expect(a.tailCut).toBe(true);
    expect(b.tailCut).toBeUndefined();
  });

  it('🔴 分配**只改字**：每件的 `h` / `x` / `y` / `w` / `page` 一个字节不变（框固定、超出即截断）', () => {
    const { m } = chainOf([H5, 3 * LINE_H]);
    expect(texts(dist(m)).map(box)).toEqual(texts(m).map(box));
    // 顺带把「末件吞剩余」钉在**框没跟着长**上：它手里远不止 3 行字，而 `h` 还是 3 行
    expect(textHeightPx(texts(dist(m))[1].text, COL_W, BODY)).toBeGreaterThan(3 * LINE_H);
  });

  it('🔴 **算完一模一样就不动**（连点两次不该多一步历史）', () => {
    const once = dist(chainOf([H5, 3 * LINE_H]).m);
    expect(dist(once)).toBe(once);
  });

  it('🔴 **每件按自己那个 `h`** 装：把中间那件加高，它就多吃一段（不是平分）', () => {
    const low = dist(chainOf([H5, 3 * LINE_H, 100]).m);
    const high = dist(chainOf([H5, 8 * LINE_H, 100]).m);
    const mid = (o: ICanvasDocModel) => texts(o)[1].text;
    expect(mid(high).length).toBeGreaterThan(mid(low).length);
    expect(texts(high)[0].text).toBe(texts(low)[0].text); // 链首的高没动 ⇒ 它那一段一个字不变
    expect(joined(low)).toBe(full);
    expect(joined(high)).toBe(full);
  });

  it('🔴 一行都装不下的框（`h` 低于一行高）**一个字节都不给它**（全部下传）', () => {
    const { m } = chainOf([H5, 1, 100]); // 中间那件高 1px
    const out = dist(m);
    const [, b, c] = texts(out);
    // 不写这一条的话 `splitTextAtHeight` 的「第一行无条件收」会让**看不见的框**也吃掉一行 ⇒ 白丢一段字
    expect(b.text).toBe('');
    expect(b.tailCut).toBeUndefined();
    expect(c.text.length).toBeGreaterThan(0);
    expect(joined(out)).toBe(full);
  });

  it('🔴 流向**只看 `contNext`、不看坐标**：把末件挪到第 3 页、挪到纸的右下角，分配结果逐字相同', () => {
    const { m, els } = chainOf([H5, 3 * LINE_H]);
    const before = texts(dist(m)).map((e) => e.text);
    const moved: ICanvasDocModel = { ...m, elements: m.elements.map((e) => (e.id === els[1].id ? { ...e, page: 2, x: 900, y: 700 } : e)) };
    expect(texts(dist(moved)).map((e) => e.text)).toEqual(before);
    // 阳性对照：把**指针**改掉（末件改成流给链首）⇒ 分配立刻不同（上面那条不是「怎么算都一样」）
    const flipped = linkNext(cutAt(m, els[1].id), els[1].id, els[0].id);
    expect(texts(dist(flipped)).map((e) => e.text)).not.toEqual(before);
  });

  it('🔴 在链首接着打字 ⇒ 多出来的字流到末件（**不新建件**，两端 id 都不变）', () => {
    const { m, els } = chainOf([H5, 100]);
    const once = dist(m);
    const head = texts(once)[0];
    const longer: ICanvasDocModel = { ...once, elements: once.elements.map((e) => (e.id === head.id ? { ...e, text: `${(e as ICanvasTextEl).text}${para()}` } : e)) };
    const again = dist(longer);
    expect(texts(again).map((e) => e.id)).toEqual([els[0].id, els[1].id]);
    expect(texts(again)[0].text).toBe(head.text); // 链首照旧装满那 5 行（不倒灌、不重排）
    // ⚠️ 参照串要在**件那一层**拼：用户在链首末尾敲的字直接接在链首那段字后面（不是接在整条链原文后面）
    expect(joined(again)).toBe(`${head.text}${para()}${texts(once)[1].text}`); // 多出来的那一段落在末件手里
  });

  it('🔴 **正在编辑的那一件不按框高切**（第八十七轮）：编辑链首时整条链一个字节都不动', () => {
    // 真机走查逮到的：切走了 ⇒ 编辑框跟着回同步之后光标退回落点，**下一个字敲在上一笔前面**
    // （连敲「丙丁戊」⇒ 下一件头部落成 `戊丁丙`，顺序反了，而总量还是 +1/+1/+1）。
    // 带上 `editingId` ⇒ 那一件收下自己那份字（框外那截由 `.blk` 裁），收笔那一下才流下去。
    const { m } = chainOf([H5, 100]);
    const one = dist(m); // 先正常分一次（各件就位 —— 真机上打字时就是这个状态）
    const head = texts(one)[0];
    const typed: ICanvasDocModel = {
      ...one,
      elements: one.elements.map((e) => (e.id === head.id ? { ...e, text: `${head.text}丙丁戊己庚` } : e)),
    };
    const [a, b] = texts(distributeChains(typed, () => COL_W, head.id));
    expect(a.text).toBe(`${head.text}丙丁戊己庚`); // 刚敲的字**留在框里**（不按框高切）
    expect(b.text).toBe(texts(one)[1].text); // 末件一个字节都没动（打字时不跳版面）
    expect(`${a.text}${b.text}`).toBe(joined(typed)); // 一个字不丢
    // 🔴 **阳性对照 / 收笔那一趟**（不带 `editingId`）：这时才按框高切、多出来的字流去下一件
    const closed = dist(typed);
    expect(texts(closed)[0].text).toBe(head.text); // 链首回到「正好装满自己那个高」
    expect(texts(closed)[1].text.length).toBeGreaterThan(texts(one)[1].text.length); // 多出来的字落在末件
    expect(joined(closed)).toBe(joined(typed)); // 收笔**也不许丢字**
  });

  it('🔴 编辑链**中间**那一件：上游照旧按框高切，它自己那份字留住，下游照旧吞剩余（一个字不丢）', () => {
    const { m } = chainOf([H5, 3 * LINE_H, 100]);
    const one = dist(m); // 先正常分一次（中间那件手里才有字）
    const mid = texts(one)[1];
    const edited: ICanvasDocModel = {
      ...one,
      elements: one.elements.map((e) => (e.id === mid.id ? { ...e, text: `${mid.text}丙丁戊` } : e)),
    };
    const [a, b, c] = texts(distributeChains(edited, () => COL_W, mid.id));
    expect(a.text).toBe(texts(one)[0].text); // 上游那一截没动（链首照旧装满自己那个高）
    expect(b.text).toBe(`${mid.text}丙丁戊`); // **编辑中的这一件带着刚敲的字**（不按框高切）
    expect(`${a.text}${b.text}${c.text}`).toBe(joined(edited)); // 一个字不丢
  });

  it('只碰文字：表格件一格不动（连对象身份都留住）', () => {
    const { m } = chainOf([H5, 100]);
    const withTbl = addEl(m, newElement('table', 0, 56, 800, { w: 300, h: 90 } as never));
    const out = dist(withTbl);
    const tbl = withTbl.elements.find((e) => e.kind === 'table');
    expect(out.elements.find((e) => e.kind === 'table')).toBe(tbl);
  });

  it('🔴 那三位照旧跟着走：链首加段间距 ⇒ 它少吃一段，多出来的字流下去（一个字不丢）', () => {
    // `distributeChains` 的排版参数**跟各件自己**（第一百二十七轮起；改前跟链首）。
    // 这一段只往**链首**上动刀 ⇒ 无论哪种口径都是「链首那一件少吃一段」。
    const { m, els } = chainOf([H5, 3 * LINE_H]);
    const head = els[0].id;
    const gap: ICanvasDocModel = {
      ...m,
      elements: m.elements.map((e) => (e.id === head ? { ...e, para: 40 } : e)),
    };
    const a = texts(dist(m))[0].text;
    const b = texts(dist(gap))[0].text;
    expect(b.length).toBeLessThan(a.length); // 缝占了高 ⇒ 少装一段
    expect(texts(dist(gap)).map((e) => e.text).join('')).toBe(full); // 字是流下去，不是被缝挤掉
    // 链首那一刻自己量出来**正好落在框高之内**（缝也算在里面 —— 量高与切分同一把尺子）
    expect(textHeightPx(b, COL_W, BODY, { para: 40 }, false)).toBeLessThanOrEqual(Math.ceil(H5));
    // 阳性对照：缝真的被算进去了（拿掉 `para` 再量，同一个串矮一大截）
    expect(textHeightPx(b, COL_W, BODY, { para: 40 }, false)).toBeGreaterThan(textHeightPx(b, COL_W, BODY, {}, false));
  });

  it('🔴 每件按**自己**那份排版切：链上行距不同时，谁的框都不许被自己裁（第一百二十七轮）', () => {
    // 真机原型＝用户那份 `未命名-2.ick`：链首 `lh:1.2`、中间几件是缺省 1.45。
    // 改前切点按**链首**那份算（16.8px 一行）⇒ 中间几件收下的字在**自己**的框里（20.3px 一行）
    // 排不下，六件里三件 `scrollH` 1218 > `clientH` 1011 ⇒ 每件约 430 字被 `.blk{overflow:hidden}`
    // 裁掉，而面板还在承诺「超出部分流入下一件」。
    const LOW = 1.2;
    // ⚠️ 框高**故意不卡在行的整数倍上**（5.5 行）：卡在边界上时 `textHeightPx` 那个 `ceil`
    //    会把 101.4999… 抬成 102，读出来比框高多 1px —— 那是量高那一层的取整，不是「装不下」。
    const boxH = (lines: number, lh: number) => lines * BODY * lh;
    let m = blankModel(SETUP);
    m = addEl(m, newElement('text', 0, 56, 56, { w: COL_W, h: boxH(5.5, LOW), text: full, lh: LOW } as never));
    m = addEl(m, newElement('text', 0, 56, 456, { w: COL_W, h: boxH(5.5, TEXT_LINE_RATIO), text: '' } as never));
    m = addEl(m, newElement('text', 0, 56, 856, { w: COL_W, h: boxH(5.5, TEXT_LINE_RATIO), text: '' } as never));
    const els = texts(m);
    for (let i = 1; i < els.length; i += 1) m = linkNext(m, els[i - 1].id, els[i].id);
    const got = texts(dist(m));

    expect(got.map((e) => e.text).join('')).toBe(full); // 切前切后拼起来还是原文
    // ① 每一件（末件除外）收下的那一截，按**它自己**的行距量，落在**它自己**的框高之内
    got.slice(0, -1).forEach((e) => {
      expect(textHeightPx(e.text, COL_W, BODY, { lh: e.lh }, false), e.id).toBeLessThanOrEqual(e.h);
    });
    // ② 阳性对照：把第二件的切点换回**链首那份**行距（＝改前那一版的行为），同一截字立刻装不下。
    //    第一件就是链首，两套口径下它那一刀完全相同 ⇒ `rest1` 两边同源。
    const rest1 = full.slice(got[0].text.length);
    const oldSecond = splitTextAtHeight(rest1, COL_W, BODY, got[1].h, { lh: LOW }).head;
    expect(oldSecond.length).toBeGreaterThan(got[1].text.length);
    expect(textHeightPx(oldSecond, COL_W, BODY, { lh: got[1].lh }, false)).toBeGreaterThan(got[1].h);
  });

  it('🔴 阴性对照：整条链排版一致 ⇒ 「跟各件」与「跟链首」本来就是同一件事', () => {
    const { m } = chainOf([H5, H5, H5]);
    const base = texts(dist(m)).map((e) => e.text);
    // 每件**显式**写上缺省那个 1.45 —— 显式与缺省必须落进同一档（按「键在不在」分支就错了）
    const explicit: ICanvasDocModel = {
      ...m,
      elements: m.elements.map((e) => (e.kind === 'text' ? { ...e, lh: TEXT_LINE_RATIO } : e)),
    };
    expect(texts(dist(explicit)).map((e) => e.text)).toEqual(base);
    // 整条链一起换成 1.2 也成立：三件同尺 ⇒ 每件仍然只吃自己框高之内那几行
    const allLow: ICanvasDocModel = {
      ...m,
      elements: m.elements.map((e) => (e.kind === 'text' ? { ...e, lh: 1.2 } : e)),
    };
    const low = texts(dist(allLow));
    expect(low.map((e) => e.text).join('')).toBe(full);
    low.slice(0, -1).forEach((e) => {
      expect(textHeightPx(e.text, COL_W, BODY, { lh: 1.2 }, false), e.id).toBeLessThanOrEqual(e.h);
    });
    expect(low[0].text.length).toBeGreaterThan(base[0].length); // 行距小 ⇒ 同一个框装得下更多
  });
});

describe('切点那个换行不占行盒（`tailCut`）', () => {
  it('🔴 同一段字，量出来差一行就是屏幕上差的那一行', () => {
    const one = `${para()}\n`; // 一行字 + 用户按下的回车
    expect(textHeightPx(one, COL_W, BODY)).toBe(Math.ceil(2 * LINE_H)); // 用户按的 ⇒ 留一行空白
    expect(textHeightPx(one, COL_W, BODY, {}, false)).toBe(Math.ceil(LINE_H)); // 切点 ⇒ 不留
    // 结尾没有换行的串，两位量出来一模一样（不能顺手把别的字也算少一行）
    expect(textHeightPx(para(), COL_W, BODY, {}, false)).toBe(textHeightPx(para(), COL_W, BODY));
    // `hugHeightOf` 走元素上那一位（`tailCut` 的件照切点算）—— 与 `reflow` 发框时同一句
    const el = newElement('text', 0, 56, 56, { w: COL_W, h: 1, text: one } as never) as ICanvasTextEl;
    expect(hugHeightOf({ ...el, tailCut: true }, COL_W)).toBe(Math.ceil(LINE_H));
    expect(hugHeightOf(el, COL_W)).toBe(Math.ceil(2 * LINE_H));
  });
});

/** ---------------------------------------------------------- 公式原子撑出来的高
 *
 *  `formulaLinePx` 在 Node 里**量不到**（没有 DOM），走的是「回落 = 一行高」那一条 —— 所以
 *  这一组要给它一个**假 DOM**：一个能报高的离屏盒子。模块里那只探针只建一次，所以
 *  `document` 只装一次，每一例改 `probeH` 报不同的高。
 *  ⚠️ 探针高**只报给排得出的公式**（输出里有 `<math>`）：排不出的那些本来就该回落，
 *     混在一起就测不出「量到的才算」这件事。
 *  ⚠️ 模块里的公式高是**带缓存的**（`字号|LaTeX`）⇒ 每一例用**自己的 LaTeX**，别撞车。
 */
describe('公式原子：行内公式把那一行撑高，框高与切点都得跟着', () => {
  /** 假尺子：报多少就是多少（真机上这一格是「那个 `<math>` 自己的高」）。
   *  ⚠️ 从前这里是把整个 `document` 打桩成一块假盒子 —— 真机那条路一改（改成量 `<math>`
   *  自己、探针要 `querySelector`），假盒子就崩了。改成与量宽同款的**测试缝**。 */
  let probeH = 0;
  beforeAll(() => setFormulaHeightProbe(() => probeH));
  afterAll(() => setFormulaHeightProbe(null));

  /** 一行 5 个全角（远小于一行 23.5em）⇒ 一段正好一行 */
  const LN = (s = '') => '字'.repeat(5) + s;

  it('🔴 `\dfrac` 报 30px（一行 20.3px）⇒ 高度多出那 9.7px，不再是「一行 1.45 字号」', () => {
    probeH = 30;
    // 30 个全角 + `$\dfrac{a}{b}$`（14 个半角 = 7em）= 37em ⇒ 2 行
    const text = '字'.repeat(30) + '$\dfrac{a}{b}$';
    expect(textHeightPx(text, COL_W, BODY)).toBe(Math.ceil(2 * LINE_H + (30 - LINE_H)));
    expect(textHeightPx(text, COL_W, BODY)).toBe(51); // 老数只算 41
  });

  it('量不到就回落成老数（Node / jsdom 里 `getBoundingClientRect` 恒 0）—— 既有数值一个不动', () => {
    probeH = 0;
    const text = '字'.repeat(30) + '$\sqrt{x}$';
    expect(textHeightPx(text, COL_W, BODY)).toBe(Math.ceil(2 * LINE_H)); // 与不带公式逐位相同
  });

  it('🔴 撑高的那一行让切点**提前一行**（按行数记账就会把高公式整行放进装不下的地方）', () => {
    probeH = 30;
    const budget = 3 * LINE_H; // 正好三行
    const plain4 = [LN(), LN(), LN(), LN()].join('\n');
    const tall4 = [LN('$\dfrac{c}{d}$'), LN(), LN(), LN()].join('\n');
    // 纯文字：三行都装得下
    expect(splitTextAtHeight(plain4, COL_W, BODY, budget).head).toBe(`${LN()}\n${LN()}\n${LN()}\n`);
    // 头一行是 30px 的公式 ⇒ 只装得下两行
    expect(splitTextAtHeight(tall4, COL_W, BODY, budget).head).toBe(`${LN('$\dfrac{c}{d}$')}\n${LN()}\n`);
  });

  it('🔴 带公式也**一个字都不丢**（切完拼起来与原文逐字相等 —— 这条是这一层存在的理由）', () => {
    probeH = 34;
    const text = Array.from({ length: 12 }, (_, i) => LN(i === 3 || i === 7 ? '$\begin{pmatrix}p&q\\r&s\end{pmatrix}$' : '')).join('\n');
    let rest = text;
    let joined = '';
    for (let i = 0; i < 40 && rest; i += 1) {
      const { head, tail } = splitTextAtHeight(rest, COL_W, BODY, 2 * LINE_H);
      joined += head;
      rest = tail;
    }
    expect(rest).toBe('');
    expect(joined).toBe(text);
  });
});

describe('🔴 公式撑高的记账：按**每一行**算，不按公式的个数算', () => {
  /** 假尺子 = 「这个公式自己有多高」。真机上这一格是那个 `<math>` 元素的高（不是它的行盒）。 */
  let probeH = 0;
  beforeEach(() => setFormulaHeightProbe(() => probeH));
  afterEach(() => setFormulaHeightProbe(null));

  it('🔴 一行里三个公式只把这一行撑**一次**（逐个相加 = 框比内容高，底下一条缝）', () => {
    probeH = 30;
    const one = fw(5) + '$a$';
    const three = fw(5) + '$a$$a$$a$';
    expect(linesOfText(one, COL_W, BODY)).toBe(1); // 两个都在一行里（5 + 3×1.5 = 9.5em < 23.5）
    expect(linesOfText(three, COL_W, BODY)).toBe(1);
    // 一行 = 行高 + **这一个**公式多出来的 9.7px
    expect(textHeightPx(one, COL_W, BODY)).toBe(Math.ceil(LINE_H + (30 - LINE_H)));
    // 🔴 这一条就是用户报的那个「开了自适应底下一条缝」：从前这里是 3×(30-20.3)
    expect(textHeightPx(three, COL_W, BODY)).toBe(textHeightPx(one, COL_W, BODY));
  });

  it('一行一个高公式 ×3 行 ⇒ 三行各算一次（别把「按行算」做成「只算一次」）', () => {
    probeH = 30;
    const text = [fw(5) + '$a$', fw(5) + '$a$', fw(5) + '$a$'].join('\n');
    expect(linesOfText(text, COL_W, BODY)).toBe(3);
    expect(textHeightPx(text, COL_W, BODY)).toBe(Math.ceil(3 * LINE_H + 3 * (30 - LINE_H)));
  });

  it('比一行**矮**的公式不算撑高（真机上的 `\\{2,3\\}` 就是这一档：它高 14，行高 20.3）', () => {
    probeH = 14;
    expect(textHeightPx(fw(5) + '$a$', COL_W, BODY)).toBe(Math.ceil(LINE_H));
    expect(textHeightPx(fw(5) + '$a$$a$$a$', COL_W, BODY)).toBe(Math.ceil(LINE_H));
  });

  it('🔴 阴性对照：量不到公式高（Node / jsdom，探针报 0）⇒ **逐位等于「行数 × 行高」**', () => {
    probeH = 0;
    const batch = [
      para(),
      fw(30) + '$\\dfrac{a}{b}$',
      '$a$' + fw(30),
      fw(60) + '$a$$b$$c$',
      [fw(20) + '$x$', fw(20), '$y$' + fw(20)].join('\n'),
      '$a$',
      fw(23) + '$a$' + fw(5) + '\n' + '$b$',
    ];
    for (const t of batch) {
      // 这一条同时钉住**「估高的走法与数行的走法是同一条」**：两个数各走各的就会分家
      expect(textHeightPx(t, COL_W, BODY)).toBe(Math.ceil(linesOfText(t, COL_W, BODY) * LINE_H));
    }
  });
});

/* ------------------------------------------------------------------------------------------- */
/* 空白：`pre-line` 把一串空格折成一个、行首行尾那一串整个不算                                     */
/*                                                                                             */
/* 老口径把**每个**空格都按 0.5em 数 —— AI 生成的卷子里 `$..$` 两边到处是双空格，攒起来能多出        */
/* 几十像素、**白折一行**，框底就是用户看见的那条缝（2026-10-10 第五十八轮）。                        */
/* 三条规矩都在真机上量过（`SimSun` 14px 离屏盒，`white-space:pre` 当阳性对照）：                   */
/* `甲   乙` ⇒ 35px（一串只算一个）、`   甲` / `甲\n   乙` ⇒ 14px（行首不算）、`甲 ` ⇒ 14px（行尾不算）。 */
/* ------------------------------------------------------------------------------------------- */

describe('空白：按 `pre-line` 的真规矩折算', () => {
  /** 一行容得下 23.5 个全角（329 / 14）—— 下面每一条都拿这个边界做判据。
   *  ⚠️ 全角 1em / 半角 0.5em ⇒ 能分辨的最小差是 0.5em，所以每条判据都**卡在 23.5 两侧**。
   *  **半个字**：一个「中间那个空格照算」的对照里用它把总数顶过 23.5（`a` 是 0.5em） */
  const A = 'a';

  it('🔴 一串空格**只算一个**', () => {
    // 20 + 一个空格 + 2 = 22.5 < 23.5 ⇒ 一行；老口径 20 + 4×0.5 + 2 = 24 ⇒ **白折一行**
    expect(linesOfText(`${fw(20)}    ${fw(2)}`, COL_W, BODY)).toBe(1);
    // 🔴 **阴性对照**：不是「空格一律不算」—— 中间那**一个**空格照算（23 + 0.5 + 0.5 = 24 ⇒ 两行）
    expect(linesOfText(`${fw(23)} ${A}`, COL_W, BODY)).toBe(2);
    // 阳性对照（同一个界线的另一侧）：把那个空格去掉 ⇒ 23.5，正好一行
    expect(linesOfText(`${fw(23)}${A}`, COL_W, BODY)).toBe(1);
  });

  it('🔴 行首那一串**整个不算**（段首与 `\\n` 之后同规）', () => {
    expect(linesOfText(`   ${fw(23)}`, COL_W, BODY)).toBe(1); // 算的话 24.5 ⇒ 两行
    expect(linesOfText(`${fw(23)}\n   ${fw(23)}`, COL_W, BODY)).toBe(2); // 第二行同理
    // 阴性对照：只有**行首**那一串不算 —— 第二段**中间**的空格照样算（23 + 0.5 + 0.5 = 24 ⇒ 两行；
    // 空格若也被吞掉就是 23.5 ⇒ 一行，两段加起来只有 2）
    expect(linesOfText(`${fw(23)}\n${fw(23)} ${A}`, COL_W, BODY)).toBe(3);
  });

  it('🔴 行尾那一串**挂出去**、不进这一行的宽', () => {
    expect(linesOfText(`${fw(23)}   `, COL_W, BODY)).toBe(1); // 算的话 24.5 ⇒ 两行
    expect(linesOfText(`${fw(23)}   \n${fw(5)}`, COL_W, BODY)).toBe(2);
  });

  it('🔴 量宽也同一把尺子：`甲   乙` = 35px（**真机量出来就是 35**）', () => {
    // 🔴 这条是**阳性的**：35 正是浏览器 14px 宋体量出来的数（`+2` 那条防折行余量之外分毫不差）
    expect(textWidthPx('甲   乙', BODY)).toBe(37); // 35 + 2
    expect(textWidthPx('   甲', BODY)).toBe(16); // 行首不算 ⇒ 14 + 2
    expect(textWidthPx('甲 ', BODY)).toBe(16); // 行尾不算 ⇒ 14 + 2
    // 「一串只算一个」的正面表述：**单个**空格与**一串**空格量出来分毫不差
    expect(textWidthPx('甲 乙', BODY)).toBe(textWidthPx('甲   乙', BODY));
    // 阴性对照：被字**隔开**的两个空格各算各的（14 + 7 + 14 + 7 + 14 + 2）
    expect(textWidthPx('甲 乙 丙', BODY)).toBe(58);
  });

  it('⚠️ 制表符按一个空格算（`.blk` 没有 `tab-size`，卷子里也没有制表符）', () => {
    expect(linesOfText(`${fw(23)}\t`, COL_W, BODY)).toBe(1);
    expect(textWidthPx('甲\t乙', BODY)).toBe(37);
  });
});

/* ------------------------------------------------------------------------------------------- */
/* 行内公式的**宽**：按 `temml` 排出来的 MathML 量，不是按 LaTeX 源码的字数                        */
/*                                                                                             */
/* 🔴 模型里存的是源码：`$ (\frac{\pi}{2},\pi) $` 源码 22 个字符按 0.5em 折出 154px，而屏幕上那个  */
/* `<math>` 只有 **35.1px**（真机 2026-10-10）。一行四个公式的选项行估出 786px > 框宽 668 ⇒ **白折  */
/* 一行** ⇒ 框高估 70 而真实 45.6 —— 那就是用户报的「高度自适应下方间距还挺大」。                    */
/* ⚠️ 真机上这条路是**真量**（`formulaWidthPx` 自己建离屏盒）；jsdom 里量不到宽，所以这一组装一个  */
/* **替身**把真机读数喂进去（`setFormulaWidthProbe`）—— 卸下替身那条路 = **回落 = 老口径**，        */
/* 也就是下面那些「阴性对照」要钉的东西。                                                            */
/* ------------------------------------------------------------------------------------------- */

describe('公式的宽：按渲染宽折算', () => {
  /** 真机量到的这批公式（14px）—— 与下面 `jf` 那件在屏幕上的读数同一批 */
  const REAL_W: Record<string, number> = {
    ' F_{1} ': 15.7,
    ' F_{2} ': 15.7,
    ' C: \\frac{x^{2}}{9} + \\frac{y^{2}}{4} = 1 ': 91.3,
    ' M ': 12.6,
    ' C ': 8.9,
    ' |MF_{1}| \\cdot |MF_{2}| ': 84.7,
    ' (0,\\frac{\\pi}{2}) ': 34.5,
    ' (\\frac{\\pi}{2},\\pi) ': 35.1,
    ' (\\pi,\\frac{3\\pi}{2}) ': 41.1,
    ' (\\frac{3\\pi}{2},2\\pi) ': 49.3,
  };
  /** 装上「真机那份读数」（认不出的公式按 30px 兜底 —— 让这一组不依赖匹配得全不全） */
  const installReal = () => setFormulaWidthProbe((tex) => REAL_W[tex] ?? 30);
  afterEach(() => setFormulaWidthProbe(null));

  it('🔴 **阴性对照**：没有公式的串，装上替身也一个数都不动', () => {
    const text = `${fw(20)}   ${fw(10)}\n${fw(23)} ${fw(4)}`; // 带双空格与行尾空格，专挑新规矩那条路
    const before = {
      lines: linesOfText(text, COL_W, BODY),
      h: textHeightPx(text, COL_W, BODY),
      w: textWidthPx(text, BODY),
      head: splitTextAtHeight(text, COL_W, BODY, 2 * LINE_H).head,
    };
    setFormulaWidthProbe(() => 999); // 一个天文数字：万一哪条路误用它，读数立刻炸
    expect(linesOfText(text, COL_W, BODY)).toBe(before.lines);
    expect(textHeightPx(text, COL_W, BODY)).toBe(before.h);
    expect(textWidthPx(text, BODY)).toBe(before.w);
    expect(splitTextAtHeight(text, COL_W, BODY, 2 * LINE_H).head).toBe(before.head);
  });

  it('🔴 一行四个公式的选项行：按渲染宽**排得下**（源码字数那条路要折两行）', () => {
    const text =
      'A.  $ (0,\\frac{\\pi}{2}) $ B.  $ (\\frac{\\pi}{2},\\pi) $ C.  $ (\\pi,\\frac{3\\pi}{2}) $ D.  $ (\\frac{3\\pi}{2},2\\pi) $';
    installReal();
    expect(linesOfText(text, 668, BODY)).toBe(1);
    // 卸下替身 = 真机量不到宽时的**回落 = 老口径**（逐源码字符 0.5em）⇒ 白折一行
    setFormulaWidthProbe(null);
    expect(linesOfText(text, 668, BODY)).toBe(2);
  });

  it('🔴 用户报的那一件（第 5 题）：估 2 行（老口径 3 行 ⇒ 框底那条 18.6px 的缝）', () => {
    const text =
      '5. 已知  $ F_{1} $， $ F_{2} $ 是椭圆  $ C: \\frac{x^{2}}{9} + \\frac{y^{2}}{4} = 1 $ 的两个焦点，点  $ M $ 在  $ C $ 上，则  $ |MF_{1}| \\cdot |MF_{2}| $ 的最大值为\nA. 13 B. 12 C. 9 D. 6';
    installReal();
    const el = newElement('text', 0, 56, 56, { w: 668, h: 66, text } as never) as ICanvasTextEl;
    expect(linesOfText(text, 668, BODY)).toBe(2);
    // ⚠️ 这一格量的是**行数**：公式的**高**在 jsdom 里同样量不到（`formulaLinePx` 回落成一行
    //    20.3）⇒ 这里只能是 2 × 20.3 取整。**真机**上那一行被 `\frac` 撑到 27.1 ⇒ 屏幕 47.4
    //    （模型原来是 66 —— 用户看见的那条缝就是这 18.6px）。
    expect(hugHeightOf(el, 668)).toBe(41);
    // 老口径（= 卸下替身：按 LaTeX 源码的字数折）要多**整整一行** —— 缝就是这么来的
    setFormulaWidthProbe(null);
    expect(linesOfText(text, 668, BODY)).toBe(3);
  });

  it('🔴 量宽：公式占的是**渲染宽**，与源码有幾個字符**无关**', () => {
    setFormulaWidthProbe(() => 100);
    expect(textWidthPx('$a$', 20)).toBe(102); // 100 + 2
    expect(textWidthPx('$abcdefgh$', 20)).toBe(102); // 源码长 8 倍，宽一分不差
    setFormulaWidthProbe(null);
    // 回落 = 老口径：源码 3 个字符 × 0.5em × 20px + 2 = 32
    expect(textWidthPx('$a$', 20)).toBe(32);
  });

  it('🔴 切点也走同一把尺子（量宽/数行/切分三处不能各写一套）', () => {
    // 框窄到 300（一行 21.4 个全角）：按**渲染宽**四个选项正好一行，按源码字数要三行
    const opt =
      'A.  $ (0,\\frac{\\pi}{2}) $ B.  $ (\\frac{\\pi}{2},\\pi) $ C.  $ (\\pi,\\frac{3\\pi}{2}) $ D.  $ (\\frac{3\\pi}{2},2\\pi) $';
    installReal();
    expect(linesOfText(opt, 300, BODY)).toBe(1);
    expect(splitTextAtHeight(opt, 300, BODY, LINE_H).tail).toBe(''); // 一行装得下 ⇒ 不切
    setFormulaWidthProbe(null);
    expect(linesOfText(opt, 300, BODY)).toBe(3);
    expect(splitTextAtHeight(opt, 300, BODY, LINE_H).tail).not.toBe(''); // 老口径要切
  });
});

describe('🔴 文字件的**段间距 / 首行缩进 / 悬挂缩进** —— 用户口径 2026-10-13（「每个换行＝一段」）', () => {
  // 用户把「段」钉死了：**「每个换行＝一段」**。这一层的判据是**数行 / 量高 / 切分**三处
  // 必须同源 —— 三处分家的症状是「屏幕上排好的样子与切出来的不一样」，而两边都不报错。
  // 一行 23.5 个全角（329 / 14），下面每一例都卡在这条线的两侧。
  const T = (t: string, typo: Record<string, number> = {}, keepTail = true) => textHeightPx(t, COL_W, BODY, typo, keepTail);

  it('三位都不给 ⇒ 一像素不变（存量 `.ick` 的框高 / 切点 / 自动宽全靠这一条）', () => {
    const t = `${fw(22)}\n${fw(22)}`;
    expect(T(t, { para: 0, indent: 0, hang: 0 })).toBe(T(t));
    expect(T(t)).toBe(Math.ceil(2 * LINE_H));
  });

  it('段间距：段与段之间多留 `(段数 − 1) × para`', () => {
    const two = `${fw(5)}\n${fw(5)}`;
    expect(T(two, { para: 10 })).toBe(Math.ceil(2 * LINE_H + 10));
    const three = `${fw(5)}\n${fw(5)}\n${fw(5)}`;
    expect(T(three, { para: 10 })).toBe(Math.ceil(3 * LINE_H + 20)); // 三段 ⇒ 两道缝
    expect(T(fw(5), { para: 10 })).toBe(T(fw(5))); // 只有一段 ⇒ **一道缝都不加**
  });

  it('🔴 切点那个换行不是用户按的 ⇒ 末尾那个空段**不给缝**（与渲染不画那一段同一句）', () => {
    const cut = `${fw(5)}\n`;
    expect(T(cut, { para: 10 })).toBe(Math.ceil(2 * LINE_H + 10)); // 用户按的 ⇒ 留空行 + 一道缝
    expect(T(cut, { para: 10 }, false)).toBe(Math.ceil(LINE_H)); // 切点 ⇒ 两样都不留
  });

  it('🔴 首行缩进：**每一段的头一行**少装 `indent` 个字（其余行满装，段段都重新缩）', () => {
    // 22 个字平时一行装得下；缩进 2 个字之后头一行只装 21.5 ⇒ 得断行
    expect(T(fw(22))).toBe(Math.ceil(LINE_H));
    expect(T(fw(22), { indent: 2 })).toBe(Math.ceil(2 * LINE_H));
    // 断出来的**后续行不再缩**（缩进是「首行」不是「每行」）：23 个字缩进后仍只两行
    expect(T(fw(23), { indent: 2 })).toBe(Math.ceil(2 * LINE_H));
    // 🔴 两段**各缩一次**（4 行，不是 3 行）—— 段段都重新开始
    expect(T(`${fw(22)}\n${fw(22)}`)).toBe(Math.ceil(2 * LINE_H));
    expect(T(`${fw(22)}\n${fw(22)}`, { indent: 2 })).toBe(Math.ceil(4 * LINE_H));
  });

  it('悬挂缩进：首行齐左、**其余行**少装 `hang` 个字（Word 的 `w:hanging` 同一句）', () => {
    // 左缩进 2 ⇒ 其余行 21.5 个字；首行退 2 个字 ⇒ 又能装 23.5 个字。
    expect(T(fw(23), { hang: 2 })).toBe(Math.ceil(LINE_H));
    expect(T(fw(24), { hang: 2 })).toBe(Math.ceil(2 * LINE_H));
    // 两段各 22 字 ⇒ 每段的首行都装得下 ⇒ 2 行（不是整块窄成 4 行）
    expect(T(`${fw(22)}\n${fw(22)}`, { hang: 2 })).toBe(Math.ceil(2 * LINE_H));
  });

  it('左缩进：**每一行**都少装 `indentLeft` 个字（等价于框窄掉 `indentLeft × 字号`）', () => {
    expect(T(fw(22), { indentLeft: 2 })).toBe(Math.ceil(2 * LINE_H)); // (329 − 28)/14 = 21.5
    expect(T(fw(21), { indentLeft: 2 })).toBe(Math.ceil(LINE_H));
  });

  it('两样一起：首行 = `indentLeft + hang + indent`、其余行 = `indentLeft + hang`（Word 同一句）', () => {
    // 其余行 21.5 个字；首行再让 1 个字 ⇒ 头一行装 20.5 个字
    expect(T(fw(20), { hang: 2, indent: 1 })).toBe(Math.ceil(LINE_H));
    expect(T(fw(21), { hang: 2, indent: 1 })).toBe(Math.ceil(2 * LINE_H));
  });

  it('🔴 切分走同一把尺子（数行 / 量高 / 切分不许各写一套）', () => {
    // 一行高的框：缩进 2 之后头一行只装得下 21.5 ⇒ 22 个字得切
    expect(splitTextAtHeight(fw(22), COL_W, BODY, Math.ceil(LINE_H)).tail).toBe('');
    expect(splitTextAtHeight(fw(22), COL_W, BODY, Math.ceil(LINE_H), { indent: 2 }).tail).not.toBe('');
    // 段间距占的是**框里**的高：两行字装得下，「两行 + 一道缝」装不下
    const two = `${fw(5)}\n${fw(5)}`;
    const h = Math.ceil(2 * LINE_H);
    expect(splitTextAtHeight(two, COL_W, BODY, h).tail).toBe('');
    expect(splitTextAtHeight(two, COL_W, BODY, h, { para: 10 }).tail).not.toBe('');
  });

  it('🔴 顺着元素上那三个键走（`hugHeightOf` 就是「适应内容」那一颗按钮）', () => {
    const el = newElement('text', 0, 56, 56, { w: COL_W, h: 1, text: `${fw(22)}\n${fw(22)}` } as never) as ICanvasTextEl;
    expect(hugHeightOf(el, COL_W)).toBe(Math.ceil(2 * LINE_H));
    expect(hugHeightOf({ ...el, para: 10 }, COL_W)).toBe(Math.ceil(2 * LINE_H + 10));
    expect(hugHeightOf({ ...el, indent: 2 }, COL_W)).toBe(Math.ceil(4 * LINE_H));
    expect(hugHeightOf({ ...el, hang: 2 }, COL_W)).toBe(Math.ceil(2 * LINE_H));
    expect(hugHeightOf({ ...el, indentLeft: 2 }, COL_W)).toBe(Math.ceil(4 * LINE_H));
    // ⚠️ 三个键**同一个字**：`para` 是 px，两个缩进是**字**（em）—— 单位串了的话
    //    `indent: 2` 会被当成 2px（几乎看不出来），屏上「缩了但只缩了一点点」。
    expect(hugHeightOf({ ...el, indent: 2 }, COL_W)).not.toBe(hugHeightOf({ ...el, indent: 2 / BODY }, COL_W));
  });
});

describe('一键删除 / 添加空行（2026-10-18）', () => {
  it('添加：现有每一行之间加一个空行，最后一行不加；已经空着的地方不再补', () => {
    expect(addBlankLines('A\nB\nC')).toBe('A\n\nB\n\nC');
    expect(addBlankLines('A\nB')).toBe('A\n\nB'); // 最后一行不加
    expect(addBlankLines('A\n\nB')).toBe('A\n\nB'); // 幂等
    expect(addBlankLines('A')).toBe('A'); // 只有一行：没有“行之间”
    expect(addBlankLines('')).toBe('');
  });

  it('添加：`<br>` 也是硬换行；富文本标签跟着它那一行', () => {
    expect(addBlankLines('A<br>B')).toBe('A\n\nB');
    expect(addBlankLines('A\n<b>B</b>\nC')).toBe('A\n\n<b>B</b>\n\nC');
  });

  it('删除：去掉所有空行（含段首/段尾），标签保留；没有空行时逐字不变', () => {
    expect(removeBlankLines('A\n\nB\n\n\nC')).toBe('A\nB\nC');
    expect(removeBlankLines('\nA\n\nB\n')).toBe('A\nB');
    expect(removeBlankLines('A<br><br>B')).toBe('A\nB');
    expect(removeBlankLines('A\n<b>B</b>')).toBe('A\n<b>B</b>');
    // 没有空行 ⇒ 原样返回（不把 <br> 改写成 \n）
    expect(removeBlankLines('A<br>B')).toBe('A<br>B');
  });
});

describe('右缩进 / 逐段缩进覆盖（2026-10-19 试卷各种对齐）', () => {
  it('右缩进：每一行都少装这么多字', () => {
    expect(textHeightPx(fw(22), COL_W, BODY, { indentRight: 2 })).toBe(Math.ceil(2 * LINE_H));
    expect(textHeightPx(fw(21), COL_W, BODY, { indentRight: 2 })).toBe(Math.ceil(LINE_H));
  });

  it('逐段覆盖：只改点名的段，其余段照旧', () => {
    const text = `${fw(22)}\n${fw(22)}`;
    expect(textHeightPx(text, COL_W, BODY)).toBe(Math.ceil(2 * LINE_H));
    expect(textHeightPx(text, COL_W, BODY, { paraIndent: { 1: { left: 2 } } })).toBe(Math.ceil(3 * LINE_H));
  });
});

describe('制表位（2026-10-19 试卷各种对齐）', () => {
  it('\t 走到下一个制表位；不设 tabSize 时按普通空白', () => {
    expect(widestWrappedLinePx('甲\t乙', 400, BODY, 0, { tabSize: 4 })).toBe(5 * BODY);
    expect(widestWrappedLinePx('甲\t乙', 400, BODY, 0, {})).toBeLessThan(5 * BODY);
  });
});

describe('自定义制表位（2026-10-19 试卷各种对齐）', () => {
  it('\t 走到下一个自定义停靠点', () => {
    expect(widestWrappedLinePx('甲\t乙', 400, BODY, 0, { tabStops: [3] })).toBe(4 * BODY);
    expect(widestWrappedLinePx('甲\t乙', 400, BODY, 0, { tabStops: [2, 6] })).toBe(3 * BODY);
  });
});
