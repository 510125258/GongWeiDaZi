/** **文字链的机械**（`i-canvas-chain.ts`）的钉子（第八十七轮：用户口径「可以通过多个文字组件
 *  建立连通的关系实现流动」＋「按拖拽方向」）。
 *
 *  这一层错了的症状**都不报错**，全都只是「字不见了」或者「字串了」：
 *  · 两位指针没重写 ⇒ 悬空 id、屏幕上那段字散成几块；
 *  · 校验漏一条 ⇒ 成环（顺链走会死循环，分配时把字来回倒）；
 *  · `cutAt` / `spliceChains` 只顾一头 ⇒ 上游那条链手里的字被静默吞掉。
 *  所以每一条都配一条**阴性对照**：**不该动的时候必须返回同一个对象**（`toBe`，不是 `toEqual`）
 *  —— 那正是 `reflow`「没变就返回同一个对象」与撤销栈不多步的前提。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  chainsOf,
  cutAt,
  isLinked,
  linkCheck,
  linkNext,
  linkNodesOn,
  linkOptionsOf,
  portNosOf,
  relinkOf,
  setLink,
  spliceChains,
  unlinkIn,
  unlinkOut,
} from './i-canvas-chain';
import { addEl, blankModel, migrateCanvasModel, newElement, moveIntoCell, moveOutOfCell, removeEl, removeEls } from './i-canvas-doc';
// 深树（第一百二十轮）：格里的件也是链上的一员 —— 判据要按**整棵树**查，不能只扫顶层
import { deepElsOf } from './i-canvas-tree';
import { I_CANVAS_MODEL_VERSION, type ICanvasDocModel, type ICanvasTextEl } from './i-canvas-model';

const SETUP = { paper: 'A4' as const, flow: true };

const texts = (m: ICanvasDocModel) => m.elements.filter((e) => e.kind === 'text') as ICanvasTextEl[];
/** 顺着链首把每一段的文字拼起来 —— 判「字不丢」就靠它 */
const byChain = (m: ICanvasDocModel) => chainsOf(m).map((c) => c.map((e) => e.text).join(''));
const at = (m: ICanvasDocModel, id: string) => texts(m).find((e) => e.id === id);
const nextOf = (m: ICanvasDocModel, id: string) => at(m, id)?.contNext;
const upOf = (m: ICanvasDocModel, id: string) => at(m, id)?.contOf;
/** **深度**找一件文字（格子里/容器里的也算）。`at`/`nextOf`/`upOf` 那三个只扫顶层 ——
 *  判「格里的件连没连上」必须用这三个（第一百二十轮起链住整棵树）。 */
const deepText = (m: ICanvasDocModel, id: string) =>
  deepElsOf(m.elements).find((e) => e.id === id && e.kind === 'text') as ICanvasTextEl | undefined;
const deepNext = (m: ICanvasDocModel, id: string) => deepText(m, id)?.contNext;
const deepUp = (m: ICanvasDocModel, id: string) => deepText(m, id)?.contOf;

/** 摆 N 件文字（**第一件**拿着 `text`，其余给空串），返回模型与那几件（**数组序**）。 */
function boxes(n: number, text = '字'.repeat(40)) {
  let m = blankModel(SETUP);
  for (let i = 0; i < n; i += 1) {
    m = addEl(m, newElement('text', 0, 56 + i * 300, 56, { w: 300, h: 60, text: i === 0 ? text : '' } as never));
  }
  return { m, els: texts(m) };
}

/** 给指定那几件各换一段自己的字（断链之后「各人手里的字」才看得见） */
const withTexts = (m: ICanvasDocModel, pairs: [string, string][]) => ({
  ...m,
  elements: m.elements.map((e) => {
    const hit = pairs.find(([id]) => id === e.id);
    return hit ? ({ ...e, text: hit[1] } as ICanvasTextEl) : e;
  }),
});

/** 甲 → 乙 → 丙（三件连着，每件手里各有自己那一段字） */
function chain3() {
  const { m, els } = boxes(3, '甲');
  let cur = withTexts(m, [
    [els[1].id, '乙'],
    [els[2].id, '丙'],
  ]);
  cur = linkNext(cur, els[0].id, els[1].id);
  cur = linkNext(cur, els[1].id, els[2].id);
  return { m: cur, els };
}

describe('chainsOf：链首 → 链尾（顺序**只认 `contNext`**）', () => {
  it('没连的件各是一条只含自己的链（阴性对照：谁也不许被吞掉、被别人带走）', () => {
    const { m, els } = boxes(3);
    expect(chainsOf(m).map((c) => c.map((e) => e.id))).toEqual([[els[0].id], [els[1].id], [els[2].id]]);
  });

  it('顺序＝`contNext` 的顺序，**与数组序 / 坐标无关**（这里是倒着连的：件 2 → 件 0 → 件 1）', () => {
    const { m, els } = boxes(3);
    const linked = linkNext(linkNext(m, els[2].id, els[0].id), els[0].id, els[1].id);
    expect(chainsOf(linked).map((c) => c.map((e) => e.id))).toEqual([[els[2].id, els[0].id, els[1].id]]);
  });

  it('🔴 悬空（`contNext` 指向**已不在**的件）当链尾：不死循环，后面的件照旧被扫到', () => {
    const { m, els } = boxes(2);
    const dirty: ICanvasDocModel = { ...m, elements: m.elements.map((e) => (e.id === els[0].id ? { ...e, contNext: 'ghost' } : e)) };
    expect(chainsOf(dirty).map((c) => c.length)).toEqual([1, 1]);
  });

  it('🔴 盘上手改出来的**环**：`visited` 收住（不死循环），环上的件也一个不漏', () => {
    const { m, els } = boxes(2);
    const ring: ICanvasDocModel = {
      ...m,
      elements: m.elements.map((e) =>
        e.id === els[0].id ? { ...e, contNext: els[1].id } : e.id === els[1].id ? { ...e, contNext: els[0].id } : e,
      ),
    };
    expect(
      chainsOf(ring)
        .flat()
        .map((e) => e.id)
        .sort(),
    ).toEqual([els[0].id, els[1].id].sort());
  });
});

describe('relinkOf：两位指针的**唯一**收尾（谁也不许绕开它）', () => {
  it('🔴 没得改 ⇒ 返回**同一个对象**', () => {
    const { m } = boxes(2);
    expect(relinkOf(m)).toBe(m);
  });

  it('链上第 2 件起补 `contOf`、链首清掉、末件清 `contNext`；🔴 环也在这里被收成一条路', () => {
    const { m, els } = boxes(3);
    // 盘上手改出来的环：0 → 1 → 2 → 0（`relinkOf` 必须把最后那一指掐掉）
    const ring: ICanvasDocModel = {
      ...m,
      elements: m.elements.map((e) => ({
        ...e,
        ...(e.id === els[0].id ? { contNext: els[1].id } : {}),
        ...(e.id === els[1].id ? { contNext: els[2].id } : {}),
        ...(e.id === els[2].id ? { contNext: els[0].id } : {}),
      })),
    };
    const out = relinkOf(ring);
    expect(nextOf(out, els[0].id)).toBe(els[1].id);
    expect(nextOf(out, els[2].id)).toBeUndefined(); // 环被切开
    expect(upOf(out, els[0].id)).toBeUndefined(); // 链首没有上游
    expect(upOf(out, els[1].id)).toBe(els[0].id);
    expect(upOf(out, els[2].id)).toBe(els[1].id);
    // 🔴 那两位是**整键去掉**（不是写成 `undefined`）：否则「除新增位外逐位不变」那条断言会假红
    expect(Object.keys(at(out, els[2].id)!).includes('contNext')).toBe(false);
    expect(Object.keys(at(out, els[0].id)!).includes('contOf')).toBe(false);
  });
});

describe('linkNext：四条校验，拒的时候**一个字节都不动**', () => {
  it('`not-text`：拖到表格/图片上 ⇒ 拒（阴性对照：拖到文字件上 ⇒ 当场接上）', () => {
    const { m, els } = boxes(2);
    const withTbl = addEl(m, newElement('table', 0, 56, 800, { w: 300, h: 90 } as never));
    const tbl = withTbl.elements.find((e) => e.kind === 'table')!;
    expect(linkCheck(withTbl, els[0].id, tbl.id)).toBe('not-text');
    expect(linkCheck(withTbl, els[0].id, 'ghost')).toBe('not-text');
    expect(linkNext(withTbl, els[0].id, tbl.id)).toBe(withTbl);
    expect(linkNext(withTbl, els[0].id, els[1].id)).not.toBe(withTbl);
  });

  it('`self`：拖到自己身上（自环是这个的特例）', () => {
    const { m, els } = boxes(2);
    expect(linkCheck(m, els[0].id, els[0].id)).toBe('self');
    expect(linkNext(m, els[0].id, els[0].id)).toBe(m);
  });

  it('🔴 `cycle`：A→B 之后**反向**拖 B 的把手到 A ⇒ 拒（否则顺链走会死循环）', () => {
    const { m, els } = boxes(3);
    const ab = linkNext(m, els[0].id, els[1].id);
    expect(linkCheck(ab, els[1].id, els[0].id)).toBe('cycle');
    expect(linkNext(ab, els[1].id, els[0].id)).toBe(ab);
    // 阳性对照：顺着一路**往前后接**是允许的（链是路，不是环）
    expect(linkNext(ab, els[1].id, els[2].id)).not.toBe(ab);
  });

  it('🔴 `has-upstream`：目标**已经有上一条** ⇒ 拒（一件只能有一条上一条）', () => {
    const { m, els } = boxes(3);
    const ab = linkNext(m, els[0].id, els[1].id);
    expect(linkCheck(ab, els[2].id, els[1].id)).toBe('has-upstream');
    expect(linkNext(ab, els[2].id, els[1].id)).toBe(ab);
    // ⚠️ 目标是**别人的链首**（`contOf` 没值）是**允许**的 —— 那正是「把两条链接起来」
    expect(linkCheck(ab, els[2].id, els[0].id)).toBe('ok');
    const cab = linkNext(ab, els[2].id, els[0].id);
    expect(chainsOf(cab).map((c) => c.map((e) => e.id))).toEqual([[els[2].id, els[0].id, els[1].id]]);
  });

  it('🔴 **同一件连两次是 no-op**（返回同一个对象 —— `reflow` 与撤销栈都靠这条）', () => {
    const { m, els } = boxes(2);
    const ab = linkNext(m, els[0].id, els[1].id);
    expect(linkNext(ab, els[0].id, els[1].id)).toBe(ab);
  });
});

describe('换下一条：被换掉的那条**自成一条链**，一个字都不丢', () => {
  it('A→B 之后把 A 的把手拖到 C ⇒ A→C；B 的两位都清掉（它另成一条链）', () => {
    const { m, els } = boxes(3);
    const cur = withTexts(m, [
      [els[0].id, '甲'],
      [els[1].id, '乙'],
      [els[2].id, '丙'],
    ]);
    const ac = linkNext(linkNext(cur, els[0].id, els[1].id), els[0].id, els[2].id);
    expect(nextOf(ac, els[0].id)).toBe(els[2].id);
    expect(upOf(ac, els[2].id)).toBe(els[0].id);
    expect(nextOf(ac, els[1].id)).toBeUndefined();
    expect(upOf(ac, els[1].id)).toBeUndefined();
    // A 那条链成了 A→C（甲乙丙里 甲 与 丙 一段），B 自己一条链
    expect(byChain(ac).sort()).toEqual(['乙', '甲丙'].sort());
  });

  it('B **带着自己的下游**一起脱离（A→B→C，再把 A 拖到 D ⇒ B→C 整条自成一条链）', () => {
    const { m, els } = boxes(4);
    let cur = withTexts(m, [
      [els[0].id, '甲'],
      [els[1].id, '乙'],
      [els[2].id, '丙'],
      [els[3].id, '丁'],
    ]);
    cur = linkNext(cur, els[0].id, els[1].id);
    cur = linkNext(cur, els[1].id, els[2].id);
    const out = linkNext(cur, els[0].id, els[3].id);
    expect(byChain(out).sort()).toEqual(['乙丙', '甲丁'].sort());
  });
});

describe('cutAt：把一件从链里摘出来，**三份字都不丢**', () => {
  it('摘**中间**那一件 ⇒ 上游跳过它、直接接上它的下一条；它自己两头清空', () => {
    const { m, els } = chain3();
    const out = cutAt(m, els[1].id);
    expect(nextOf(out, els[0].id)).toBe(els[2].id);
    expect(upOf(out, els[2].id)).toBe(els[0].id);
    expect(nextOf(out, els[1].id)).toBeUndefined();
    expect(upOf(out, els[1].id)).toBeUndefined();
    expect(byChain(out).sort()).toEqual(['乙', '甲丙'].sort());
  });

  it('摘**链首** ⇒ 下游那一段自己成为新链首（`contOf` 清掉）', () => {
    const { m, els } = chain3();
    const out = cutAt(m, els[0].id);
    expect(upOf(out, els[1].id)).toBeUndefined();
    expect(nextOf(out, els[1].id)).toBe(els[2].id);
    expect(byChain(out).sort()).toEqual(['甲', '乙丙'].sort());
  });

  it('摘**链尾** ⇒ 上游收成链尾（`contNext` 清掉）', () => {
    const { m, els } = chain3();
    const out = cutAt(m, els[2].id);
    expect(nextOf(out, els[1].id)).toBeUndefined();
    expect(byChain(out).sort()).toEqual(['丙', '甲乙'].sort());
  });

  it('🔴 阴性对照：本来就没连着（两头都没值）⇒ 返回**同一个对象**', () => {
    const { m, els } = boxes(3);
    expect(cutAt(m, els[1].id)).toBe(m);
  });

  it('🔴 摘一件**不在**模型里的 id ⇒ 同一个对象（不崩）', () => {
    const { m } = boxes(2);
    expect(cutAt(m, 'ghost')).toBe(m);
  });
});

describe('unlinkOut / unlinkIn：**只剪一头**（右栏那颗「连通」卡上两颗按钮的机械）', () => {
  it('断「出」：本件收成链尾，下游那一段**自成一条链**，上游一个字不动', () => {
    const { m, els } = chain3();
    const out = unlinkOut(m, els[1].id);
    expect(nextOf(out, els[1].id)).toBeUndefined();
    // 🔴 与 `cutAt` 差的正是这一刀：上游照旧指着本件（`cutAt` 会把本件整个摘出去、上游跳过它）
    expect(upOf(out, els[1].id)).toBe(els[0].id);
    expect(upOf(out, els[2].id)).toBeUndefined(); // 丙成了新链首
    expect(byChain(out).sort()).toEqual(['丙', '甲乙'].sort());
  });

  it('断「入」：上游收成链尾，本件**带着自己的下游**自成一条链（本件成新链首）', () => {
    const { m, els } = chain3();
    const out = unlinkIn(m, els[1].id);
    expect(nextOf(out, els[0].id)).toBeUndefined();
    // 🔴 本件自己的下游一个字节不动（这就是「只剪一头」的那一头）
    expect(nextOf(out, els[1].id)).toBe(els[2].id);
    expect(upOf(out, els[1].id)).toBeUndefined();
    expect(byChain(out).sort()).toEqual(['甲', '乙丙'].sort());
  });

  it('🔴 链首断「入」、链尾断「出」⇒ 都返回**同一个对象**（本来就没有那一头）', () => {
    const { m, els } = chain3();
    expect(unlinkIn(m, els[0].id)).toBe(m);
    expect(unlinkOut(m, els[2].id)).toBe(m);
  });

  it('🔴 阴性对照：孤件两头都剪不动；不在模型里的 id 也一个字节不动', () => {
    const { m, els } = boxes(3);
    expect(unlinkOut(m, els[1].id)).toBe(m);
    expect(unlinkIn(m, els[1].id)).toBe(m);
    expect(unlinkOut(m, 'ghost')).toBe(m);
    expect(unlinkIn(m, 'ghost')).toBe(m);
  });

  it('🔴 盘上**不留下 `contNext: undefined` 的键**（老文件里本来就没有这一位）', () => {
    const { m, els } = chain3();
    expect(Object.keys(at(unlinkOut(m, els[1].id), els[1].id)!).includes('contNext')).toBe(false);
    expect(Object.keys(at(unlinkIn(m, els[1].id), els[0].id)!).includes('contNext')).toBe(false);
  });

  it('🔴 两颗按钮各剪**各的那一条边**：中间那件两头各点一次 ⇒ 三件散成三条（**不是** `cutAt`）', () => {
    const { m, els } = chain3();
    const two = unlinkOut(unlinkIn(m, els[1].id), els[1].id);
    expect(byChain(two).sort()).toEqual(['甲', '乙', '丙'].sort());
    // `cutAt`（把手拖到空白处）是**另一个动作** —— 别把两者当成一回事，它们的盘面不一样
    expect(byChain(cutAt(m, els[1].id)).sort()).toEqual(['乙', '甲丙'].sort());
  });
});

describe('删件补缺口：`removeEl` / `removeEls` 走 `spliceChains`', () => {
  it('🔴 删**中间**那一件 ⇒ 上游直接接上被删件的下一条（盘上不出现悬空 id）', () => {
    const { m, els } = chain3();
    const out = removeEl(m, els[1].id);
    expect(texts(out).map((e) => e.id)).toEqual([els[0].id, els[2].id]);
    expect(nextOf(out, els[0].id)).toBe(els[2].id);
    expect(upOf(out, els[2].id)).toBe(els[0].id);
    // ⚠️ 被删那一件手里的字**跟着它走**（用户删的就是那个框，不确认、不回收）
    expect(byChain(out)).toEqual(['甲丙']);
  });

  it('🔴 删**链首** ⇒ 下一条自己成为新链首', () => {
    const { m, els } = chain3();
    const out = removeEl(m, els[0].id);
    expect(upOf(out, els[1].id)).toBeUndefined();
    expect(nextOf(out, els[1].id)).toBe(els[2].id);
    expect(byChain(out)).toEqual(['乙丙']);
  });

  it('🔴 一次删整条链的几个 id ⇒ **不许把指针接到马上要消失的件上**', () => {
    const { m, els } = chain3();
    const out = removeEls(m, [els[0].id, els[1].id]);
    expect(texts(out).map((e) => e.id)).toEqual([els[2].id]);
    expect(upOf(out, els[2].id)).toBeUndefined();
    expect(nextOf(out, els[2].id)).toBeUndefined();
  });

  it('阴性对照：删一件**没连着**的 ⇒ 一位指针都不写（`spliceChains` 返回同一个对象）', () => {
    const { m, els } = boxes(3);
    expect(spliceChains(m, [els[1].id])).toBe(m);
  });
});

describe('isLinked：面板据它决定画不画「断开连通」（有值就别用灰占位符）', () => {
  it('孤件与表格 ⇒ `false`；链上**任何**一件（含只有 `contOf` 的链尾）⇒ `true`', () => {
    const { m, els } = boxes(2);
    expect(isLinked(at(m, els[0].id)!)).toBe(false);
    const ab = linkNext(m, els[0].id, els[1].id);
    expect(isLinked(at(ab, els[0].id)!)).toBe(true);
    expect(isLinked(at(ab, els[1].id)!)).toBe(true); // 链尾只有 `contOf`，也算连着
    const withTbl = addEl(m, newElement('table', 0, 56, 800, { w: 300, h: 90 } as never));
    expect(isLinked(withTbl.elements.find((e) => e.kind === 'table')!)).toBe(false);
  });
});

/** **松手那一刻的三档**（真机走查 ⑩ 逮到的那条：把手拖到**图片**上 ⇒ 链被**断掉**了）。
 *
 *  组件测试这个仓不写（`ICanvasEditor` 太大），沿用 `canvas-wysiwyg-typing.spec.ts` 的写法：
 *  **读源码守形状**。守的是一件**只在这一个调用点上**成立的事 —— 「指针底下有没有东西」
 *  （`anyElUnderPointer`）与「能不能连」（`linkCheck`）**是两件事**：
 *  合成一个 `null` 的时候，「拖到图片上」与「拖到空白处」长得一模一样，而空白那一档是**断开**
 *  ⇒ **拖到一张图上，链被悄悄断了**（不是「不建立」，是「断掉」）。
 *  另一条同源的：按下把手**原地松手**也走 `cut` ⇒ 点一下把手就断链。 */
describe('🔴 连通把手松手那一档：**空白才断开**（图片 / 表格 / 原地都什么都不做）', () => {
  const editor = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  /** **算命中那一趟**（`applyLinkHover`）：从 `pointermove` 里提出来一处，因为
   *  **贴边滚那一趟**（指针没动、内容滚了）也要算一次 —— 两条路必须共用同一份。 */
  const at = editor.indexOf('const applyLinkHover = (');
  const end = at < 0 ? -1 : editor.indexOf('linkHoverRef.current = applyLinkHover;', at);
  const body = at < 0 || end < 0 ? '' : editor.slice(at, end);
  /** 指针移动那一支：从 `if (d.mode === 'link') {` 到那一支的收尾（现在只该剩两句话） */
  const mvAt = editor.indexOf("if (d.mode === 'link') {");
  const mvEnd = mvAt < 0 ? -1 : editor.indexOf('        return;\n      }', mvAt);
  const mv = mvAt < 0 || mvEnd < 0 ? '' : editor.slice(mvAt, mvEnd);

  it('锚点：切出来的两段都不为空（切空了下面全是假绿）', () => {
    expect(at).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(at);
    expect(body).toContain('linkTo.current');
    expect(mv.length).toBeGreaterThan(60);
  });

  it('🔴 移动支 = **算命中 ＋ 记下指针**（与移动那一支同构），且算命中**不在支里再写一遍**', () => {
    expect(mv).toContain('applyLinkHover(e.clientX, e.clientY);');
    expect(mv).toContain('edgeAt.current = { x: e.clientX, y: e.clientY };');
    // 顺序不许换：先按指针**当下**压着的位置算一次，再把坐标交给贴边滚那一趟
    // （第一百零三轮起这一档也走连续滚动，滚那一趟自己会**再算一次**命中）
    expect(mv.indexOf('applyLinkHover(')).toBeLessThan(mv.indexOf('edgeAt.current'));
    expect(mv).not.toContain('anyElUnderPointer');
    expect(mv).not.toContain('linkTo.current =');
  });

  it('三档都在：指得准 ⇒ 连通；**指针底下什么都没有**且真的动过 ⇒ 断开；其余 ⇒ 什么都不做', () => {
    expect(body).toContain("{ kind: 'link', id: hit }");
    expect(body).toContain("under === null && moved ? { kind: 'cut' } : { kind: 'none' }");
  });

  it('判「断开」用的是**指针底下有没有东西**，不是「能不能连」', () => {
    // ⚠️ 收的是**屏幕坐标**不是事件：贴边滚那一趟手上只有 `edgeAt` 记下的那一对坐标
    expect(body).toContain('const under = anyElUnderPointer({ clientX: cx, clientY: cy })');
    expect(body).not.toContain('elUnderPointer('); // 旧那把尺子（只认文字件）不许回来
  });

  it('按下去那一刻的初始档是 \`none\`：点一下把手**不断链**，挂的是那句拖动指引', () => {
    expect(editor).toContain("linkTo.current = { kind: 'none' };");
    expect(editor).not.toContain("linkTo.current = { kind: 'cut' }");
    // 指引按拖的那颗点说（拖「入」点时字是流**进来**的）—— 两句分开，见 `LINK_TIP_IN`
    expect(editor).toContain("setLinkUI({ id: null, ok: false, hint: dir === 'in' ? linkTipIn() : linkTip() });");
  });

  it('原地松手那一档：`subtreeIds` 认出「自己」⇒ 不当作空白；且要**真的动过**才算一次手势', () => {
    expect(body).toContain('const onSelf = !!under && !!source && subtreeIds(source).has(under)');
    expect(body).toContain('const moved =');
    expect(body).toContain('> 4');
  });

  it('那句话只说两件事：拖到文字＝连通、拖到空白＝断开（别的落点不许往里加）', () => {
    expect(editor).toContain("tr('icanvas.editor.linkHint'");
    expect(editor).toContain("tr('icanvas.editor.flowInHint'");
    // 落点接不上时说**它是什么**（词从元素库那张表现取，不另写中文表）
    expect(editor).toContain('const name = brief ? `「${brief}」` : kindNoun(el?.kind);');
    expect(editor).toContain('I_CANVAS_EL_SPECS[kind as keyof typeof I_CANVAS_EL_SPECS]?.fallback');
  });
});

/** **两颗连接点**（用户口径 2026-10-12 本轮）：「把出入两个按钮放到框内侧，同时要支持出入
 *  两个都能拖到空白区移除连通，另外在右侧配置面板中也支持移除连通」——三句话，四个落点。
 *
 *  同上一节的写法：**读源码守形状**。守的这一族坏掉时**一处都不报错**：
 *  · 点又搬回框外 ⇒ 贴着纸沿的件那两颗点被 `.ice-paper` 裁掉（用户看不见 ⇒ 想不到能拖）；
 *  · 「入」点忘了挂 `data-handle` ⇒ 它按下去走的是**移动那一支**：拖到别处＝**把件挪走**，
 *    用户说「我要连它」，得到的是「它自己跑了」；
 *  · 「入」点拖过去把 `linkNext` 的参数**顺着手势写**（`linkNext(m, src, 落点)`）⇒ 方向反了
 *    （用户口径是「让那一件流进我」）—— 屏幕上字确实流动了，只是**流反了**；
 *  · 「断开」那一档跟着方向**只剪一头** ⇒ 与口径「保持现在这套（两端一个动作）」不符
 *    （拖哪颗点拖到空白处，都该是 `cutAt`）；
 *  · 面板那张「连通」卡两颗按钮写成同一个函数 ⇒ 两颗键做同一件事，另一头永远断不掉。 */
describe('🔴 两颗连接点：**框内侧** ＋ 两颗都能拖 ＋ 方向按拖的那颗点定', () => {
  const editor = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

  it('🔴 两颗点都挂 `data-handle`（原先是只有「出」有一颗，所以「入」点一按下去就走移动那一支）', () => {
    expect(editor).toContain('data-handle="chain-in"');
    expect(editor).toContain('data-handle="chain-out"');
    // ⓪.7 那一支要**两颗都收**，且要算出方向
    expect(editor).toContain(
      "if (handleEl && (handleEl.dataset.handle === 'chain-out' || handleEl.dataset.handle === 'chain-in')) {",
    );
    expect(editor).toContain("const dir: 'in' | 'out' = handleEl.dataset.handle === 'chain-in' ? 'in' : 'out';");
    expect(editor).toContain('dir,');
  });

  it('🔴 **摆在框内侧**：两档都写成 `left/right: 8px`（`right:100%` / `left:100%` 那套搬出去的不许回来）', () => {
    // 只在**这一段**里判（`margin-left: 6px` 这种数在整份 CSS 里到处都是，全份搜等于没搜）
    const ports = css.slice(css.indexOf('.ice-ports {'), css.indexOf('.ice-linkover {'));
    expect(ports.length).toBeGreaterThan(200);
    // 8px：起手是 4px（贴着把手），用户说「两个按钮边距再加点」之后挪到这儿的
    expect(css).toContain('.ice-port-in {\n  left: 8px;\n}');
    expect(css).toContain('.ice-port-out {\n  right: 8px;\n}');
    expect(ports).not.toContain('margin-right: 6px');
    expect(ports).not.toContain('margin-left: 6px');
    expect(ports).not.toContain('right: 100%');
    expect(ports).not.toContain('left: 100%');
  });

  it('🔴 那层要**高过选中框**（否则一选中，压在上面的 `.ice-sel` 就吃掉了这颗点）', () => {
    expect(css).toContain('.ice-ports {\n  position: absolute;\n  pointer-events: none;\n  z-index: 1000002;\n}');
    // 正在就地编辑的那一件整层收起（点内缩之后正压在中间那一行的头几个字上）
    expect(css).toContain('.ice-ports-editing');
    // ⚠️ 这一行第九十九轮加了第二档类名（选中 ⇒ `ice-ports-on`），见下面那一节
    expect(editor).toContain("className={`ice-ports${selected.includes(e.id) ? ' ice-ports-on' : ''}");
  });

  it('🔴 方向：拖「入」点 ⇒ `linkNext(落点, 本件)`；拖「出」点 ⇒ `linkNext(本件, 落点)`', () => {
    expect(editor).toContain('const dir = d.dir ?? \'out\';');
    expect(editor).toContain('? dir === \'in\'\n            ? linkNext(m, act.id, src)\n            : linkNext(m, src, act.id)');
    // 校验**跟着方向换边**（不换的话，「谁已经有上一条」会指到错的那一件上）
    // ⚠️ 这一段现在住在 `applyLinkHover` 里（缩进比原先那一支浅 4 级）
    expect(editor).toContain("dir === 'in'\n        ? linkCheck(modelRef.current, hit, src)\n        : linkCheck(modelRef.current, src, hit)");
  });

  it('🔴 **断开那一档与方向无关**（口径「保持现在这套（两端一个动作）」）', () => {
    // 切出 `endDrag` 那一支（到「拖到格子上松手」那段注释为止）—— 在**这一段里**判，
    // 全份搜 `: cutAt(m, src);` 是没用的：把它改成 `dir === 'in' ? unlinkIn(…) : cutAt(…)`
    // 之后那个子串**还在**（实测：这样写这条对照根本不红）。
    const end = editor.indexOf('    // **拖到格子上松手');
    const branch = editor.slice(editor.indexOf("if (d?.mode === 'link') {"), end);
    expect(end).toBeGreaterThan(0);
    expect(branch.length).toBeGreaterThan(300);
    expect(branch).toContain(': cutAt(m, src);');
    // 两头各剪一条边是**面板**那条路（`ICanvasEditSections`）；画布这颗点是「整个摘出去」
    expect(branch).not.toContain('unlinkIn');
    expect(branch).not.toContain('unlinkOut');
  });
});

/** **右栏那两个下拉的机械**（`linkOptionsOf` 出清单、`setLink` 换**一条**边）。
 *
 *  坏掉时三件都**一声不响**：
 *  · 清单与写入**不用同一份基线** ⇒ 亮着的那一项点下去什么都不发生（最难查的一种：
 *    屏幕上一切正常，只有「点了没反应」）—— 所以这两条**必须**钉住「当下那一头是亮的」；
 *  · 换「上游」时忘了先摘旧的 ⇒ `linkNext` 以 `has-upstream` 拒掉，用户挑半天没反应
 *    （换「下游」不用先摘：`linkNext` 对下一条是**替换**语义）；
 *  · 重选**当下**那一头 ⇒ 返回内容相同的新对象 ⇒ 撤销栈凭空多一步、盘上多存一次。 */
describe('🔴 面板那条路：`linkOptionsOf` 出清单、`setLink` 换一条边', () => {
  const flat = (m: ICanvasDocModel, self: string, side: 'in' | 'out') => linkOptionsOf(m, self, side).flatMap((g) => g.items);

  it('清单**不含自己**，且**按页 → y → x** 分好组（与画布上看见的上下次序一致）', () => {
    const { m, els } = boxes(3);
    // 第 2 页上再放一件（x/y 都比第 1 页那几件小 ⇒ 只按坐标排会排到最前面去）
    // ⚠️ `addEl` 会把页号**夹回** `model.pages`，所以先把纸加到两页
    const onP2 = addEl({ ...m, pages: 2 }, newElement('text', 1, 10, 10, { w: 300, h: 60, text: '' } as never));
    const p2 = texts(onP2)[3];
    const groups = linkOptionsOf(onP2, els[1].id, 'out');
    expect(groups.map((g) => g.page)).toEqual([0, 1]);
    expect(groups[0].items.map((o) => o.el.id)).toEqual([els[0].id, els[2].id]);
    expect(groups[1].items.map((o) => o.el.id)).toEqual([p2.id]);
    expect(flat(onP2, els[1].id, 'out').map((o) => o.el.id)).not.toContain(els[1].id);
  });

  it('🔴 **当下那一头是亮的**（置灰了的话：「回不去」＋「看着亮、点不动」两件一起来）', () => {
    const { m, els } = chain3(); // 甲 → 乙 → 丙
    // 选中 乙：上游那一栏里「甲」必须 ok（否则换不掉，也回不去）
    expect(flat(m, els[1].id, 'in').find((o) => o.el.id === els[0].id)?.why).toBe('ok');
    // 下游那一栏里「丙」同理
    expect(flat(m, els[1].id, 'out').find((o) => o.el.id === els[2].id)?.why).toBe('ok');
    // ⚠️ 而**会绕成圈**的那一项照旧置灰（基线只摘自己那一头，不替别人松绑）
    expect(flat(m, els[1].id, 'in').find((o) => o.el.id === els[2].id)?.why).toBe('cycle');
  });

  it('接不上的那几项**带着理由**回来（`why`），由面板写在原地', () => {
    const { m, els } = chain3(); // 甲 → 乙 → 丙
    // 甲 想连到 丙：丙 已经有上游（乙）⇒ `has-upstream`
    expect(flat(m, els[0].id, 'out').find((o) => o.el.id === els[2].id)?.why).toBe('has-upstream');
  });

  it('`null` ＝ 断开**这一头**（另一头那条链一个字不丢）', () => {
    const { m, els } = chain3(); // 甲 → 乙 → 丙
    const cut = setLink(m, els[1].id, 'in', null); // 摘掉「谁流进乙」
    expect(upOf(cut, els[1].id)).toBeUndefined();
    expect(nextOf(cut, els[1].id)).toBe(els[2].id); // 乙 → 丙 还在
    expect(nextOf(cut, els[0].id)).toBeUndefined(); // 甲 自己成了链尾
    expect(byChain(cut)).toEqual(['甲', '乙丙']);
    // 阴性对照：本来就没这一头 ⇒ **同一个对象**
    expect(setLink(cut, els[1].id, 'in', null)).toBe(cut);
  });

  it('换下游：甲 → 乙 改成 甲 → 丙；**乙连同它的下游自成一条链**（字不丢）', () => {
    const { m, els } = boxes(3, '甲');
    const ab = withTexts(linkNext(m, els[0].id, els[1].id), [
      [els[1].id, '乙'],
      [els[2].id, '丙'],
    ]);
    const swapped = setLink(ab, els[0].id, 'out', els[2].id);
    expect(nextOf(swapped, els[0].id)).toBe(els[2].id);
    expect(upOf(swapped, els[2].id)).toBe(els[0].id);
    expect(upOf(swapped, els[1].id)).toBeUndefined(); // 乙成了另一条链的链首
    expect(byChain(swapped)).toEqual(['甲丙', '乙']);
  });

  it('🔴 换上游：谁的字流进这里 —— **先摘旧的再挂新的**（不摘会被 `has-upstream` 拒掉）', () => {
    const { m, els } = boxes(3, '甲');
    const ac = withTexts(linkNext(m, els[0].id, els[2].id), [
      [els[0].id, '甲'],
      [els[1].id, '乙'],
      [els[2].id, '丙'],
    ]);
    // 现在：甲 → 丙。把「流进丙的」换成 乙 ⇒ 乙 → 丙，甲自己成链尾
    const swapped = setLink(ac, els[2].id, 'in', els[1].id);
    expect(upOf(swapped, els[2].id)).toBe(els[1].id);
    expect(nextOf(swapped, els[1].id)).toBe(els[2].id);
    expect(nextOf(swapped, els[0].id)).toBeUndefined();
    expect(byChain(swapped)).toEqual(['甲', '乙丙']);
  });

  it('🔴 重选**当下**那一头 ⇒ 返回**同一个对象**（不然撤销栈凭空多一步、盘上多存一次）', () => {
    const { m, els } = boxes(2);
    const ab = linkNext(m, els[0].id, els[1].id);
    expect(setLink(ab, els[0].id, 'out', els[1].id)).toBe(ab);
    expect(setLink(ab, els[1].id, 'in', els[0].id)).toBe(ab);
    // 阴性对照：没连过、又选「（无）」⇒ 也一个字都不写
    const lone = boxes(2);
    expect(setLink(lone.m, lone.els[0].id, 'out', null)).toBe(lone.m);
    expect(setLink(lone.m, lone.els[0].id, 'in', null)).toBe(lone.m);
  });

  it('接不上 ⇒ **同一个对象**（阴性对照：清单里灰着的那一项真按下去也什么都不写）', () => {
    const { m, els } = chain3(); // 甲 → 乙 → 丙
    expect(setLink(m, els[0].id, 'out', els[2].id)).toBe(m); // 丙 已经有上游
    expect(setLink(m, els[0].id, 'out', els[0].id)).toBe(m); // 自己
    const withTbl = addEl(m, newElement('table', 0, 600, 56, { w: 300, h: 90 } as never));
    const tbl = withTbl.elements.find((e) => e.kind === 'table')!;
    expect(setLink(withTbl, els[0].id, 'out', tbl.id)).toBe(withTbl); // 不是文字框
  });
});

/** **拖连通把手时跨页够得着**（本轮口径第三条）—— 第一百零三轮起改成**连续滚动**。
 *
 *  「跨页够不着」那个毛病的另一半：命中只在**屏幕上**算（`elementsFromPoint`），
 *  所以视图不挪过去，另一页那件就永远不是落点。
 *
 *  🔴 **第一百零三轮把手势从「一页一跳」换成连续滚动**（用户口径原话：「文字组件 连接节点也改成
 *  连续滚动，和拖动元件同理」）：理由与第一百轮给移动那一档写的**是同一条** —— 页面比视口高时
 *  整页跳会**跳过页内下半截的全部位置**，而连通的落点恰恰是**另一页上的某一件**。
 *  于是那一套翻屏器（`pageWantAt` / `pageTo` / `pagerStop` / `pagerPump` / `pagePager` 那个
 *  `setInterval`，外加两把尺子）**整族删掉**，两档共用 `EDGE_SCROLL` 那一趟
 *  `requestAnimationFrame`（见下一个 `describe`）。
 *
 *  守的是两件坏掉时**一声不响**的事：
 *  · 滚完**不重算命中** ⇒ `linkTo.current` 还指着滚走之前那一件 ⇒ 松手「什么都没发生」，
 *    而屏幕上一切正常（滚那一趟调 `applyLinkHover`，与 `pointermove` 那一支**同一个函数**）；
 *  · 手势**只认 `move` 那一档** ⇒ 连通档又回到「够不着」（那正是用户报的这件事）。 */
describe('🔴 连通把手拖动中跨页够得着：第一百零三轮起**连续滚动**（那一族翻屏器已整族删掉）', () => {
  const editor = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const count = (hay: string, needle: string) => hay.split(needle).length - 1;
  /** 拖连通那一支的**派发**（与移动那一支同构：先算命中，再把指针记进 `edgeAt`） */
  const mv = (() => {
    const a = editor.indexOf("if (d.mode === 'link') {");
    const b = editor.indexOf('        return;\n      }', a);
    return a < 0 || b < 0 ? '' : editor.slice(a, b);
  })();
  /** 贴边滚那一趟 */
  const edge = (() => {
    const a = editor.indexOf('/** **贴到视口上/下沿 ⇒ 逐帧连续滚动**');
    const b = editor.indexOf('}, [dragging]);', a);
    return a < 0 || b < 0 ? '' : editor.slice(a, b);
  })();
  /** `applyLinkHover` 正文 —— **两条路共用的那一份**（命中、高亮、松手要连谁） */
  const hover = (() => {
    const a = editor.indexOf('const applyLinkHover = (');
    const b = editor.indexOf('linkHoverRef.current = applyLinkHover;', a);
    return a < 0 || b < 0 ? '' : editor.slice(a, b);
  })();

  it('锚点：切出来的三段都不为空（切空了下面全是假绿）', () => {
    expect(mv.length).toBeGreaterThan(60);
    expect(edge.length).toBeGreaterThan(900);
    expect(hover.length).toBeGreaterThan(400);
    expect(hover).toContain('linkTo.current');
  });

  it('🔴 那一族翻屏器**整族不在**了（留半截＝两套滚法并存，指针一贴边就互相打架）', () => {
    // 连名字都不许留在文件里 —— 留着的是「还没删干净」的那一手
    expect(count(editor, 'pager')).toBe(0);
    expect(count(editor, 'pageTo')).toBe(0);
    expect(count(editor, 'LINK_EDGE')).toBe(0);
    expect(count(editor, 'LINK_STEP_MS')).toBe(0);
    // 更狠的一条：`link` 这一档不许再有那个「一次一页」的定时器
    expect(mv).not.toContain('setInterval');
    expect(edge).not.toContain('setInterval');
  });

  it('🔴 连通那一支**与移动那一支同构**：先算命中，再把指针记进 `edgeAt`', () => {
    expect(mv).toContain('applyLinkHover(e.clientX, e.clientY);');
    expect(mv).toContain('edgeAt.current = { x: e.clientX, y: e.clientY };');
    expect(mv.indexOf('applyLinkHover(')).toBeLessThan(mv.indexOf('edgeAt.current'));
    // 命中那一趟**不在支里再写一遍**（写两遍＝两条路迟早不一致）
    expect(mv).not.toContain('anyElUnderPointer');
    expect(mv).not.toContain('linkCheck(');
    expect(mv).not.toContain('linkTo.current =');
  });

  it('🔴 按下那一刻就把指针起点记下来（一进来就贴在下沿也该能滚）—— 与移动那一支同一句', () => {
    expect(editor).toContain('        edgeAt.current = { x: e.clientX, y: e.clientY };');
  });

  it('🔴 滚那一趟**两档都认**，并且按档调各自的「重算那一份」', () => {
    expect(edge).toContain("if (dragging !== 'move' && dragging !== 'link') return;");
    expect(edge).toContain("if (!d || (d.mode !== 'move' && d.mode !== 'link') || !at) return;");
    expect(edge).toContain("if (d.mode === 'move') moveAtRef.current?.(at.x, at.y);");
    expect(edge).toContain('else linkHoverRef.current?.(at.x, at.y);');
    // 🔴 顺序不能反：先 `scrollFix`（把 `d.start`/`d.last` 补回来）再拿补过的基线重算
    expect(edge.indexOf('scrollFix.current?.();')).toBeLessThan(edge.indexOf('linkHoverRef.current?.(at.x, at.y);'));
    // 🔴 滚那一趟**自己不抄命中**（滚只负责滚；「指针底下是哪一件」只在 `applyLinkHover` 里算）
    expect(edge).not.toContain('anyElUnderPointer');
    expect(edge).not.toContain('linkCheck(');
    expect(edge).not.toContain('elementsFromPoint');
  });

  it('🔴 两条路**同一个函数**：`linkHoverRef` 只是「当下这一份」的壳，且不进依赖表', () => {
    expect(edge).toContain('else linkHoverRef.current?.(at.x, at.y);');
    expect(editor).toContain('const linkHoverRef = useRef(applyLinkHover);\n  linkHoverRef.current = applyLinkHover;');
    expect(count(editor, 'const applyLinkHover = (')).toBe(1);
    // 依赖表只有 `[dragging]`（进去就跟着 `model` 换身份 ⇒ 拖动中模型一变就掐 rAF 重起）
    expect(editor).toContain('    return () => window.cancelAnimationFrame(raf);\n  }, [dragging]);');
    expect(edge).not.toContain('linkHoverRef.current =');
  });

  it('🔴 松手把指针那份读数作废（两档共用同一个 ref，清一次管两档）', () => {
    expect(editor).toContain('    edgeAt.current = null;');
  });
});

/** **连接点默认收起 · 指着那一件才露 · 连上的始终露**（用户口径 2026-10-12 第九十九轮：
 *  「文本组件的连接点默认隐藏，hover上去显示，已经连接的节点始终显示」）。
 *
 *  守的是四件坏掉时**一声不响**的事：
 *  · 收起的那些忘了 `pointer-events: none` ⇒ 每一件文字的中线左右各留着一枚**看不见的
 *    16px 圆**在吃指针：按不下去、也拖不动那一件东西，而屏幕上什么都看不出来；
 *  · `.ice-port-on` 挪到 `.ice-port` **前面**去 ⇒ 两者**同特异度**、被后一条盖掉，
 *    「已经连接的节点始终显示」当场哑掉（而那正是用户唯一要看的那两颗）；
 *  · hover 那一趟走 `setState` ⇒ 每帧整页重画（连接点是**每一件文字都有**的常驻覆盖层）；
 *  · 拖动中照样算 hover ⇒ 拖连通时**手底下那颗点自己消失**、拖件时连接点不跟幽灵走。 */
describe('🔴 连接点：默认收起 · 指着那一件才露 · 连上的始终露', () => {
  const editor = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  /** 一颗点的长相那一段：从 `.ice-port {` 到 `.ice-port-in {` */
  const port = (() => {
    const a = css.indexOf('.ice-port {');
    const b = css.indexOf('.ice-port-in {', a);
    return a < 0 || b < 0 ? '' : css.slice(a, b);
  })();
  /** 「露出来」那一条：从 `.ice-ports-on .ice-port,` 到 `.ice-linkover {` */
  const on = (() => {
    const a = css.indexOf('.ice-ports-on .ice-port,');
    const b = css.indexOf('.ice-linkover {', a);
    return a < 0 || b < 0 ? '' : css.slice(a, b);
  })();

  it('锚点：切出来的两段都不为空（切空了下面全是假绿）', () => {
    expect(port.length).toBeGreaterThan(200);
    expect(port).toContain('width: 16px;');
    expect(on.length).toBeGreaterThan(80);
  });

  it('🔴 默认收起，且收起的那些**不吃指针**', () => {
    expect(port).toContain('opacity: 0;');
    expect(port).toContain('pointer-events: none;');
    expect(port).not.toContain('pointer-events: auto;');
  });

  it('🔴 两档露出来：指着/选中那一件（`.ice-ports-on`）＋ 连上的那一颗（`.ice-port-on`）', () => {
    expect(on).toContain('opacity: 1;');
    expect(on).toContain('pointer-events: auto;');
    expect(on).toContain('.ice-port-on');
    // 🔴 次序：`.ice-port-on` 与 `.ice-port` 同特异度 ⇒ 它必须写在**后面**才赢
    expect(css.indexOf('.ice-port-on {')).toBeGreaterThan(css.indexOf('.ice-port {'));
  });

  it('画布这一趟：只改类名（不进 React）、换了件才碰 DOM、**拖动中一律不碰**', () => {
    expect(editor).toContain("n.classList.toggle('ice-ports-on', !!id && n.dataset.portsOf === id);");
    expect(editor).toContain('if (drag.current || id === hoverPortsRef.current) return;');
    expect(editor).toContain('portsHover(topTextUnder(e.target));');
    expect(editor).toContain("portsHover('');");
    // 反查用 `data-ports-of`：这一层挂 `data-el-id` 会**整层**被幽灵带上位移，
    // 而里面的两颗点自己已经带了一份 ⇒ 两颗点飞到两倍远的地方去
    const layer = editor.slice(
      editor.indexOf('className={`ice-ports'),
      editor.indexOf('style={{ left: at.x, top: at.y, width: e.w, height: e.h, ...spin }}'),
    );
    expect(layer).toContain('data-ports-of={e.id}');
    expect(layer).not.toContain('data-el-id');
  });

  it('🔴 转过的那一件：这一层跟着转（`spinOf`），两颗点的幽灵位移撤给这一层写', () => {
    // 用户口径 2026-10-13「出入口节点也要跟随」。两颗点钉的是框的**左中 / 右中**，
    // 件一斜那两个位置就跟着斜；这一层不是件的子节点、继承不到件那个 `transform`。
    // 与选中框 `.ice-sel` 走的是同一条路。
    const layer = editor.slice(
      editor.indexOf('data-ports-of={e.id}'),
      editor.indexOf('style={{ left: at.x, top: at.y, width: e.w, height: e.h, ...spin }}'),
    );
    expect(layer.length).toBeGreaterThan(0);
    // 🔴 坐标是**纸面绝对值**（`absOf`）：格里的字那两个数是相对那一格的，
    //    直接用 `e.x/e.y` 会把两颗点画到纸面左上角那一带去。
    expect(editor).toContain('const at = absOf(e);');
    expect(editor).toContain('const spin = spinOf(spinLinksOf(e), at);');
    // 🔴 两颗点身上那份幽灵位移必须撤掉：`.ice-ghost` 的 `translate` 是**纸面**位移，
    //    爹一转，那一段就被再转一个角 ⇒ 拖动时两颗点斜着飞出去。位移改由**这一层**代写。
    expect(editor.split("style={spin ? { transform: 'none' } : undefined}").length - 1).toBe(2);
  });

  it('🔴 选中那一档不能少（空文字件不落 DOM ⇒ hover 不到它，那是它唯一能被指着的时候）', () => {
    expect(editor).toContain("selected.includes(e.id) ? ' ice-ports-on' : ''");
  });

  it('🔴 受 hover 的是**整棵树上的文字件**（第一百二十轮撤了「链只住顶层」）', () => {
    // 用户口径 2026-10-13「表格中的文本不要特殊处理，要和其它地方的一样」
    expect(editor).toContain("return findEl(modelRef.current, id)?.kind === 'text' ? id : '';");
    // 阴性对照：老那一句（只查顶层）不许长回来 —— 那就是「格里的字 hover 不出连接点」
    expect(editor).not.toContain('modelRef.current.elements.some(');
  });
});

/** **卡头那颗「连接节点」开关**（用户口径 2026-10-13 第一百一十七轮原话：
 *
 *  > 连通标题栏右侧添加开关，默认关闭，关闭后不要显示连接节点以及卡片中的上游和下游
 *
 *  半件小事、两头各一处，坏起来**全都一声不响**：
 *  · 画布那半按一份判据、右栏那半按另一份 ⇒ 屏幕上「有点没卡」或「有卡没点」；
 *  · 关掉时顺手把 `contNext` 也清了 ⇒ **链被静默拆掉**（用户说的是「不显示」，不是「断开」，
 *    再打开时那条链应当原样还在）；
 *  · 缺省写成「开」（判据忘了认 `undefined`）⇒ 存量每一件都冒出一对点，正是这一轮要治的；
 *  · 只收 `upstream` / `downstream` 其中一行 ⇒ 卡里剩下半截，用户以为另一头没了。 */
describe('🔴 卡头那颗「连接节点」开关：缺省关 · 只管看得见 · 关了也**不断开**', () => {
  const sectionsRaw = readFileSync(new URL('../components/ICanvasEditSections.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  /** 剥掉注释再判「代码里还有没有这一句」（这一段的散文正好在讲这颗开关本身）。 */
  const ick = sectionsRaw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const editor = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  /** 那张卡的切片（端点同上面那条：**「动作」那道闸**之前）。 */
  const at = ick.indexOf("t('icanvas.props.link'");
  const card = at < 0 ? '' : ick.slice(at, ick.indexOf('{editing ? (', at));

  it('锚点：切出来的那段不为空（切空了下面全是假绿）', () => {
    expect(at).toBeGreaterThan(0);
    expect(card.length).toBeGreaterThan(400);
    // 🔴 反面：`indexOf` 落空给 `-1` ⇒ `slice(at, -1)` 会吞掉整个文件尾
    expect(card).not.toContain('export function ICanvasTextBlocks');
  });

  it('🔴 判据收在**一处**：`linkNodesOn` 缺省＝关（老文件、从没碰过这颗开关的件都不露点）', () => {
    const bare = { kind: 'text' } as ICanvasTextEl;
    expect(linkNodesOn(bare)).toBe(false);
    expect(linkNodesOn({ kind: 'text', linkNodes: false } as ICanvasTextEl)).toBe(false);
    expect(linkNodesOn({ kind: 'text', linkNodes: true } as ICanvasTextEl)).toBe(true);
    // 别的型压根没有这一位（图片 / 表格上挂着也什么都不做）
    expect(linkNodesOn({ kind: 'image' } as never)).toBe(false);
  });

  it('🔴 画布那半：那一层按它过滤（关着的件**整层不画**）', () => {
    expect(editor).toContain("import { cutAt, linkCheck, linkNext, linkNodesOn, portNosOf, type ICanvasLinkRefusal } from '../lib/i-canvas-chain';");
    expect(editor).toContain(".filter((e) => e.kind === 'text' && linkNodesOn(e) && (chainOf(e.id)?.[0]?.el ?? e).page === p)");
    // 阴性对照：老那一句（不看这一位）不许长回来 —— 那就是「关掉也不消失」
    expect(editor).not.toContain(".filter((e) => e.kind === 'text' && e.page === p)");
    // 🔴 第一百二十轮：扫的是**整棵树**（`deepElsOf`），不是只有顶层那一批；
    //    页看**最外层容器那一页**（格里的件自己那个 `page` 是旧值，按它判会画到别的页上）
    expect(editor).toContain('{deepElsOf(model.elements)\n              .filter((e) => e.kind');
    expect(editor).not.toContain('{model.elements\n              .filter((e) => e.kind');
  });

  it('🔴 右栏那半读的是**同一个答案**（`const nodes = linkNodesOn(el)`，一处读、三处画）', () => {
    expect(ick).toContain('const nodes = linkNodesOn(el);');
    expect(card).toContain('checked={nodes}');
    expect(card).toContain('{nodes ? (');
  });

  it('🔴 关了之后：卡头那颗胶囊也不画（号指的是画布上那两颗点，点都没了）', () => {
    const pillAt = card.indexOf('const pill = [');
    expect(pillAt).toBeGreaterThan(0);
    const before = card.slice(Math.max(0, pillAt - 80), pillAt);
    expect(before).toContain('if (!nodes) return null;');
  });

  it('🔴 上游 / 下游**两行都在**那道闸里（只收一行的话卡里剩下半截）', () => {
    const gate = card.indexOf('{nodes ? (');
    const up = card.indexOf("t('icanvas.chain.upstream'");
    const down = card.indexOf("t('icanvas.chain.downstream'");
    expect(gate).toBeGreaterThan(0);
    expect(up).toBeGreaterThan(gate);
    expect(down).toBeGreaterThan(up);
    // 卡身里**没有第三者**：那道闸收口到 `</FormBlock>` 之间只剩这两行 ⇒ 关掉时卡身是空的，
    // `Block` 的 `hasContent`（它会展开 fragment 数到叶子）把卡身整条不画，
    // 卡片退化成「标题栏 + 那颗开关」一条。
    const body = card.slice(gate, card.indexOf('</FormBlock>', gate));
    expect(body.match(/<FormRow/g)?.length).toBe(2);
  });

  it('🔴 写口只写这一位：关掉＝**删键**，且**一个 `cont*` 都不碰**（用户说的是「不显示」，不是「断开」）', () => {
    expect(ick).toContain('const nodes = linkNodesOn(el);');
    const w = card.indexOf('linkNodes: v ? true : undefined');
    expect(w).toBeGreaterThan(0);
    const line = card.slice(card.lastIndexOf('\n', w) + 1, card.indexOf('\n', w));
    expect(line).toContain('onChange');
    expect(line).toContain('linkNodes');
    for (const forbidden of ['contOf', 'contNext', 'setLink', 'unlinkIn', 'unlinkOut', 'cutAt']) {
      expect(line, forbidden).not.toContain(forbidden);
    }
  });

  it('🔴 开关身上那颗 `hint` 说的是**这一刻能干什么**（不是状态型小字，屏幕上不常驻）', () => {
    expect(card).toContain("t('icanvas.props.linkNodesTip'");
    expect(card).toContain("t('icanvas.props.linkNodes'");
    // 预览态灰着（与「对齐」那两颗分段器同一条：右栏不写预览里的模型）
    expect(card).toContain("disabled={edit.mode !== 'edit'}");
  });

  it('🔴 两个文案键进了**三个语言包**（缺一个 ⇒ 那一边静默回落 `defaultValue`）', () => {
    const packs = [
      readFileSync(new URL('../i18n/zh-CN.json', import.meta.url), 'utf8'),
      readFileSync(new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url), 'utf8'),
      readFileSync(new URL('../../../api/src/i18n/seed/locales/en-US.json', import.meta.url), 'utf8'),
    ];
    for (const s of packs) {
      for (const k of ['linkNodes', 'linkNodesTip']) {
        expect(s, k).toMatch(new RegExp(`"${k}":\\s*"[^"]{2,}"`));
      }
      // 中文那两份说的是中文（英文那份说英文）——两边都不许拿 `defaultValue` 顶
      if (!s.includes('"Link nodes"')) expect(s).toMatch(/"linkNodes":\s*"[^"]*[一-龥]/);
    }
  });
});

/** **格里的件也画「连通」卡 · 且不特殊处理**（用户口径 2026-10-13 第一百一十八轮：
 *  「拖到表格中右侧配置也要显示连通，**只能通过开关控制**」＋「**表格中的文本框不要做特殊处理**」）。
 *
 *  从前「只认顶层」那道闸写在**卡**上（`m.elements.some((x) => x.id === el.id) ? <FormBlock…`）：
 *  把一件拖进格子，**整张卡连着那颗开关一起消失** —— 而模型里那一位（`linkNodes`）还在，
 *  于是「这一件参不参与连通」变成了一格**看不见也关不掉**的状态。屏幕上一条错都不报。
 *
 *  现在：卡**无条件画**（这个组件本来就只画给文字件），**卡里也不按「住哪儿」分岔** ——
 *  格里的件与页面上的件看到的是同一段代码。接不上不是靠一句提示说出来的：`linkOptionsOf`
 *  对它本来就只给得出「（无）」那一项（与没连过的顶层件一模一样），写口 `setLink` 原样返回。
 */
describe('🔴 格里的件也画那张「连通」卡：卡无条件画 · 不按「住哪儿」分岔', () => {
  const sectionsRaw = readFileSync(new URL('../components/ICanvasEditSections.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const ick = sectionsRaw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const at = ick.indexOf("t('icanvas.props.link'");
  const card = at < 0 ? '' : ick.slice(at, ick.indexOf('{editing ? (', at));

  it('锚点：切出来的那段不为空（切空了下面全是假绿）', () => {
    expect(at).toBeGreaterThan(0);
    expect(card.length).toBeGreaterThan(400);
    expect(card).not.toContain('export function ICanvasTextBlocks');
  });

  it('🔴 卡**无条件画**：那道「只认顶层」的闸从卡上撤掉了', () => {
    // 阳性：卡头那一句在（缩进六级 —— 它现在直接挂在组件的返回里，不吃任何三元）
    expect(ick).toContain("<FormBlock\n        title={t('icanvas.props.link'");
    // 阴性对照：老那道闸不许长回来（长了就是「拖进格子卡就没了」）
    expect(ick).not.toContain('m.elements.some((x) => x.id === el.id) ? (');
    expect(ick).not.toContain('editing &&');
  });

  it('🔴 卡里**没有「住哪儿」的分岔**（表格中的文本框不做特殊处理）', () => {
    // 阴性对照：不许再多一个 `canLink` / `inCell` / `isTop` 那样的判据把卡身劈成两支，
    // 也不许为它另写一句提示（用户口径：「表格中的文本框不要做特殊处理」）
    for (const bad of ['canLink', 'linkableOf', 'linkInCell', 'inCell', 'isTop', 'isChild']) {
      expect(ick, bad).not.toContain(bad);
      expect(card, bad).not.toContain(bad);
    }
    // 卡身里就是那两行（第一百一十七轮那条口径逐字不变：关掉时两行一起收）
    const gate = card.indexOf('{nodes ? (');
    const body = card.slice(gate, card.indexOf('</FormBlock>', gate));
    expect(gate).toBeGreaterThan(0);
    expect(body.match(/<FormRow/g)?.length).toBe(2);
    expect(body).toContain("t('icanvas.chain.upstream'");
    expect(body).toContain("t('icanvas.chain.downstream'");
  });

  it('🔴 拖进格子**链照旧活着**（第一百二十轮：表格中的文本不特殊处理）', () => {
    // 这一条**从前是反面**：那时 `moveIntoCell` 走 `removeEls` ⇒ `spliceChains`，
    // 拖进那一刻链就断了。第一百二十轮起它只是**换了个住处**（`detachEl`），上下游一位不动。
    const m = blankModel(SETUP);
    const a = newElement('text', 0, 10, 10, { text: '甲' } as never);
    const b = newElement('text', 0, 10, 100, { text: '乙' } as never);
    const t = newElement('table', 0, 10, 300, { cols: 1, rows: 1 } as never);
    let mm = addEl(addEl(addEl(m, a), b), t);
    mm = linkNext(mm, a.id, b.id);
    expect(nextOf(mm, a.id)).toBe(b.id);
    mm = moveIntoCell(mm, b.id, t.id, { r: 0, c: 0 });
    expect(deepNext(mm, a.id)).toBe(b.id);   // 链**不断**
    expect(deepUp(mm, b.id)).toBe(a.id);     // 回指针也对齐
    expect(mm.elements.some((e) => e.id === b.id)).toBe(false); // 它已经不在顶层了
    // ⚠️ 这个 describe 里 `at` 已被那个切片端点占了（是个数字）⇒ 顶层那几件的判据走 `texts`
    expect(texts(mm).some((e) => e.id === b.id)).toBe(false);
  });
});

/** **链住整棵树：格里的字与页面上的字一模一样**（用户口径 2026-10-13 第一百二十轮：
 *  「我说了，表格中的文本不要特殊处理，要和其它地方的一样」＋「只要连通打开，表格中的出入节点
 *  也要显示，不要特殊处理」）。
 *
 *  从前「链只住顶层」是一条**口径**，落在至少五处：`textsOf` 只扫 `model.elements`、
 *  写口只 `map` 顶层、画布那两个命中助手只认顶层、`linkOptionsOf` 列不出格里的件、
 *  `moveIntoCell` 走 `removeEls`（拖进格子链当场就断）。这一轮全部撤掉 ——
 *  表里那件与页面上那件走**同一段代码**。
 *  ⚠️ 撤的是「链看不看住处」；格子还是格子（坐标仍是相对那一格的，画布那层靠 `absOf` 折）。
 */
describe('🔴 链住整棵树：格里的字与页面上的字一模一样', () => {
  const editor = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  /** 甲 → 乙 连着，然后把**乙**塞进那张 1×1 表的格子里 */
  const withCell = () => {
    const m = blankModel(SETUP);
    const a = newElement('text', 0, 10, 10, { text: '甲' } as never);
    const b = newElement('text', 0, 10, 100, { text: '乙' } as never);
    const t = newElement('table', 0, 10, 300, { cols: 1, rows: 1 } as never);
    let mm = addEl(addEl(addEl(m, a), b), t);
    mm = linkNext(mm, a.id, b.id);
    return { m: moveIntoCell(mm, b.id, t.id, { r: 0, c: 0 }), a: a.id, b: b.id, t: t.id };
  };

  it('**拖出格子链也不断**（`moveOutOfCell` 走 `detachEl` ＋ `insertAfterDeep`）', () => {
    const { m, a, b } = withCell();
    const back = moveOutOfCell(m, b, { x: 0, y: 0 });
    expect(deepNext(back, a)).toBe(b);
    expect(deepUp(back, b)).toBe(a);
    expect(at(back, b)?.id).toBe(b); // 又回到顶层了
  });

  it('🔴 **写口写得到格里的件**（`linkNext` / `unlinkOut` 走 `patchDeep`）', () => {
    // 从前那几个写口是 `model.elements.map(…)`：格里的件**写不到** ⇒
    // 面板上看着连上了、字一动不动（且一条错都不报 —— `contNext` 才是链的真相）。
    const { m, b } = withCell();
    const c = newElement('text', 0, 10, 200, { text: '丙' } as never);
    let mm = addEl(m, c);
    mm = linkNext(mm, b, c.id);
    expect(deepNext(mm, b)).toBe(c.id);
    expect(deepUp(mm, c.id)).toBe(b);
    mm = unlinkOut(mm, b);
    expect(deepNext(mm, b)).toBeUndefined();
    expect(deepUp(mm, c.id)).toBeUndefined();
  });

  it('🔴 **右栏那两个下拉里也有格里的字**（`linkOptionsOf` 读同一份 `textsOf`）', () => {
    const { m, a, b } = withCell();
    expect(linkOptionsOf(m, a, 'out').flatMap((g) => g.items).map((i) => i.el.id)).toContain(b);
    expect(linkOptionsOf(m, b, 'in').flatMap((g) => g.items).map((i) => i.el.id)).toContain(a);
  });

  it('🔴 **面板改得动格里的那一条链**（`setLink` 的基线也走 `probeOf` → 深读写）', () => {
    const { m, a, b } = withCell();
    const cut = setLink(m, b, 'in', null); // 摘掉「谁流进乙」
    expect(deepUp(cut, b)).toBeUndefined();
    expect(deepNext(cut, a)).toBeUndefined();
    expect(at(cut, a)?.id).toBe(a); // 甲还在顶层（只断了它那一条出边）
    const back = setLink(cut, b, 'in', a);
    expect(deepUp(back, b)).toBe(a);
    expect(deepNext(back, a)).toBe(b);
  });

  it('🔴 **编号与分链跟着整棵树**（`portNosOf` / `chainsOf` 读同一份 `textsOf`）', () => {
    const { m, a, b } = withCell();
    const nos = portNosOf(m);
    expect(nos.out.get(a)).toBe(1);
    expect(nos.in.get(b)).toBe(1); // 同一条连接两头是**同一个号**
    expect(chainsOf(m).map((c) => c.map((e) => e.id))).toEqual([[a, b]]);
  });

  it('🔴 **画布那一层扫的是整棵树**（`deepElsOf` ＋ `absOf` 那份纸面绝对值）', () => {
    // 格里的字坐标是相对那一格的 ⇒ 直接用 `e.x/e.y` 会把两颗点画到纸面左上角那一带去
    expect(editor).toContain('const at = absOf(e);');
    expect(editor).toContain('style={{ left: at.x, top: at.y, width: e.w, height: e.h, ...spin }}');
    // 两个指针命中助手（拖到哪儿 ＝ `anyElUnderPointer` / 指着谁 ＝ `linkOverEl`）也得认整棵树
    expect(editor).toContain('if (id && findEl(m, id)) return id;');
    expect(editor).toContain('const linkOverEl = linkUI?.id ? (findEl(model, linkUI.id) ?? null) : null;');
    // 落点那个高亮框同理：坐标取 `absOf`、页看**最外层容器那一页**
    expect(editor).toContain('{ at: absOf(linkOverEl), rootPage: (chainOf(linkOverEl.id)?.[0]?.el ?? linkOverEl).page }');
    // 阴性对照：只认顶层的那三句不许长回来
    expect(editor).not.toContain('m.elements.some((x) => x.id === id)');
    expect(editor).not.toContain('model.elements.find((e) => e.id === linkUI.id)');
    expect(editor).not.toContain('linkOverEl.page === p');
  });
});

/** **拖「件」越过页沿也滚过去 ＋ 滚了之后那件还粘在指针底下**（用户口径 2026-10-12
 *  第九十九轮：「拖动元件到其它页面不流畅」）。
 *
 *  这一条是两半：
 *  · 前半 —— 拖动那一趟**根本够不着另一页**（视口一次只装得下一张 A4）：第一百轮起走**连续滚动**
 *    （第一百轮之前复用的是连通那套翻屏器；第一百零三轮连那一套也整个删了，两档共用一个 rAF）；
 *  · 后半 —— 位移是按**指针的屏幕坐标**算的，而件住在**被滚的那张纸里** ⇒ 视图一滚 Δ，
 *    件就在屏幕上被带走 Δ，指针一个像素没动，件却从手底下**滑出去**。
 *
 *  守的是四件坏掉时**一声不响**的事：
 *  · 移动支不问「贴没贴边」⇒ 用户报的那件事原样还在（画布上一点提示都没有）；
 *  · 只补 `ghostMove` 不补 `d.start` ⇒ 指针一动，件**跳回**滚走之前的位置；
 *  · 只补 `d.start` 不补 `ghostMove` ⇒ 要等指针再动一下才回得来（滚那一跳当场看得见）；
 *  · 忘了除 `zoom` ⇒ 放大之后补的量与滚的量对不上，越滚越偏。 */
describe('🔴 拖件贴边连续滚动 ＋ 滚动后那件粘在指针底下', () => {
  const editor = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  /** 移动那一支的**派发**：从 `if (d.mode === 'move') {` 到它的收尾 —— 第一百零一轮起这里
   *  只剩一句「把这一帧的指针交给 `applyMoveAt`」（那一趟搬进函数是为了让**贴边滚那一趟也能调**） */
  const mv = (() => {
    const a = editor.indexOf("if (d.mode === 'move') {");
    const b = editor.indexOf('        return;\n      }', a);
    return a < 0 || b < 0 ? '' : editor.slice(a, b);
  })();
  /** 移动那一趟的**本体**（第一百零一轮抽出来的 `applyMoveAt`）：从 `useCallback` 起到刷新 ref 那句 */
  const apply = (() => {
    const a = editor.indexOf('const applyMoveAt = useCallback(');
    const b = editor.indexOf('moveAtRef.current = applyMoveAt;', a);
    return a < 0 || b < 0 ? '' : editor.slice(a, b);
  })();
  /** 补位移那一段：从 `const scrollFix = useRef` 到 `const delta = useCallback` */
  const fix = (() => {
    const a = editor.indexOf('const scrollFix = useRef');
    const b = editor.indexOf('const delta = useCallback', a);
    return a < 0 || b < 0 ? '' : editor.slice(a, b);
  })();
  /** 贴边连续滚动那一趟（第一百轮；第一百零三轮起 `move` 与 `link` **共用**）：
   *  从它自己那段注释的头到依赖表收尾
   *  （⚠️ 锚点不能取 `const edgeAt = useRef` —— 那个 ref 声明在 `scrollFix` **之前**，
   *   会把上一轮那一段一起切进来，切片就再也分不清是谁在滚了） */
  const edge = (() => {
    const a = editor.indexOf('/** **贴到视口上/下沿 ⇒ 逐帧连续滚动**');
    const b = editor.indexOf('}, [dragging]);', a);
    return a < 0 || b < 0 ? '' : editor.slice(a, b);
  })();

  it('锚点：切出来的四段都不为空（切空了下面全是假绿）', () => {
    expect(mv.length).toBeGreaterThan(60);
    expect(mv).toContain('applyMoveAt(');
    expect(apply.length).toBeGreaterThan(800);
    expect(apply).toContain('ghostMove(');
    expect(fix.length).toBeGreaterThan(400);
    expect(fix).toContain('scrollFix.current = fix;');
    expect(edge.length).toBeGreaterThan(900);
    expect(edge).toContain('window.requestAnimationFrame(tick);');
  });

  it('🔴 移动那一支**改走连续滚动**：不再问翻页（整页跳会跳过页内下半截的全部位置）', () => {
    // 第一百轮用户口径：「拖拽移动元件虽然能够换页了，但如果页面没有显示完整 无法拖到想要的位置」
    expect(mv).not.toContain('pager');
    expect(mv).not.toContain('setInterval');
    // 这里只**记下指针**，真正逐帧滚的是 `edgeAt` 那个 effect（指针贴住不动时没有 pointermove）
    expect(apply).toContain('edgeAt.current = { x: cx, y: cy };');
    expect(mv).not.toContain('onPage');
    expect(apply).not.toContain('onPage');
  });

  it('🔴 按下那一刻就把指针起点记下来（一进来就贴在下沿也该能滚）', () => {
    expect(editor).toContain('        edgeAt.current = { x: e.clientX, y: e.clientY };');
  });

  it('🔴 逐帧滚：起手排一帧 ＋ 自己续帧 ＋ 清理函数收帧（指针不动时没有事件可等）', () => {
    // 🔴 **起手那一帧不能省**：`tick` 只在自己肚子里续帧，没人起手就一帧都不会跑
    expect(edge).toContain('    raf = window.requestAnimationFrame(tick);\n    return () => window.cancelAnimationFrame(raf);');
    // 🔴 **自续那一句必须在所有早退之前**：放在后面的话，指针一离开边缘就再也不续了
    expect(edge.indexOf('      raf = window.requestAnimationFrame(tick);')).toBeLessThan(edge.indexOf('|| !at) return;'));
    expect(edge).toContain('window.cancelAnimationFrame(raf);');
    // 第一百零三轮起**两档都认**（连通也走连续滚动）
    expect(edge).toContain("if (dragging !== 'move' && dragging !== 'link') return;");
    expect(edge).toContain("if (!d || (d.mode !== 'move' && d.mode !== 'link') || !at) return;");
  });

  it('🔴 越靠边越快（线性斜坡），两个方向与上下两个轴都在', () => {
    expect(editor).toContain('const EDGE_SCROLL = 48;');
    expect(editor).toContain('const EDGE_MIN = 2;');
    expect(editor).toContain('const EDGE_MAX = 26;');
    expect(edge).toContain('EDGE_MIN + (EDGE_MAX - EDGE_MIN) * Math.min(1, depth / EDGE_SCROLL)');
    expect(edge).toContain('at.y > hr.bottom - EDGE_SCROLL');
    expect(edge).toContain('at.y < hr.top + EDGE_SCROLL');
    expect(edge).toContain('host.scrollTop = Math.max(0, Math.min(maxTop, top0 + dy));');
    expect(edge).toContain('host.scrollLeft = Math.max(0, Math.min(maxLeft, left0 + dx));');
  });

  it('🔴 可滚区夹在「按下那一刻」那份 max 上（幽灵盒靠 `transform` 挪 ⇒ **会撑大可滚区**，不夹就是正反馈）', () => {
    // 走查逮到的：`.ice-ghost` 是 `position:absolute` ＋ `transform`，而**变换算进可滚区** ——
    // 往下拖时 `scrollHeight` 从 4604 一路长到 7134，于是「贴下沿」永远到不了头（能滚进空白里）。
    expect(edge).toContain('const maxTop = host.scrollHeight - host.clientHeight;');
    expect(edge).toContain('const maxLeft = host.scrollWidth - host.clientWidth;');
    // 🔴 量这两份**必须在起手帧之前**：幽灵盒一旦挂上并有了位移，量到的就已经是被撑大的那个值
    expect(edge.indexOf('const maxTop = host.scrollHeight')).toBeLessThan(edge.indexOf('    raf = window.requestAnimationFrame(tick);'));
    expect(edge).toContain('Math.min(maxTop, top0 + dy)');
    expect(edge).toContain('Math.min(maxLeft, left0 + dx)');
  });

  it('🔴 滚完**当场**补位移；已经滚到头就不白调一次', () => {
    // 带 `?.`：`link` 那一档这个 effect 会早退 ⇒ `scrollFix.current` 是 `null`
    // （连通不挪东西，没有位移要补；不带 `?.` 的话连通一滚就抛）
    expect(edge).toContain('scrollFix.current?.();');
    expect(edge).toContain('if (host.scrollTop === top0 && host.scrollLeft === left0) return;');
    // 顺序：补位移在**前**、重算在**后**（反过来算的是滚动前那一帧的位置）
    expect(edge.indexOf('scrollFix.current?.();')).toBeLessThan(edge.indexOf('moveAtRef.current?.(at.x, at.y);'));
  });

  it('🔴 松手把指针那份读数作废（不然下一场手势会拿着上一场的位置空滚）', () => {
    expect(editor).toContain('    edgeAt.current = null;');
  });

  it('🔴 滚动之后**两笔一起**补：下一帧的基准（`d.start`）＋ 这一帧的位移（`d.last` ＋ `ghostMove`）', () => {
    expect(fix).toContain('d.start.x -= dx;');
    expect(fix).toContain('d.start.y -= dy;');
    expect(fix).toContain('d.last = { fx: d.last.fx + dx / zoomRef.current, fy: d.last.fy + dy / zoomRef.current };');
    expect(fix).toContain('ghostMove(d.last.fx, d.last.fy);');
    // 量纲：`scrollTop` 是**屏幕**像素、位移是**文档**像素 ⇒ 必须除 `zoom`
    expect(fix).toContain('/ zoomRef.current');
  });

  it('🔴 **补位移**只认 `move` 那一档（`resize` 没有位移、`link` 不挪东西 ⇒ 没有东西要补）', () => {
    // ⚠️ 与上面「贴边滚那一趟认两档」不矛盾：**滚**两档共用，**补位移**只有移动那一档需要
    expect(fix).toContain("if (dragging !== 'move') return;");
    expect(fix).toContain("if (!d || d.mode !== 'move') return;");
  });

  it('🔴 滚那一跳**当场**补一次（等异步 `scroll` 事件到场会先闪一帧），靠增量去重', () => {
    expect(editor).toContain('scrollFix.current?.();');
    expect(fix).toContain("host.addEventListener('scroll', fix);");
    expect(fix).toContain('if (!dx && !dy) return;');
    // 去重靠「记住上一次的 `scrollTop`」：后到的那次增量是 0 ⇒ 什么也不做
    expect(fix).toContain('top = host.scrollTop;');
  });
});

/** **贴边连续滚那一趟里，吸附线与落点也要跟着重算**（第一百零一轮用户口径 2026-10-12：
 *  「连续滚动过程中横向的吸附线没有显示」）。
 *
 *  为什么单独钉：贴边滚走的是 `requestAnimationFrame`，**指针一动不动** ⇒ 一个 `pointermove`
 *  都不会再来。吸附结果与参考线从前只在 `pointermove` 那一支里算 ⇒ 滚起来之后幽灵盒在文档里
 *  一路往下走（`scrollFix` 每帧补位移），**线却钉在进带那一刻的位置**。实测
 *  （`F:/tmp/zz101-probe.mjs` §3，同一按点滚 3400ms）：
 *  · 那条横向线到被拖的件的**屏幕**距离 53px → **2075px**（滚 2 秒就出视口 ⇒ 屏幕上就是「没有线」）；
 *  · 走出吸附候选之后**还赖着不走**（86 个采样里恒 1 条）；
 *  · 改后同一条读数：0 → 4px（≤ `SNAP_PX`＝6，正贴在被拖的件边上），走出候选之后归 0。
 *
 *  守的是四件坏掉时**一声不响**的事：
 *  · 不重算 ⇒ 用户报的那件事原样还在（画布上一个提示都没有）；
 *  · 重算写在 `scrollFix` **之前** ⇒ 拿到的是滚动前那一帧的位置（差一个滚动步长，越滚越偏）；
 *  · 重算写在**早退之前** ⇒ 到文档尽头还在白算（每帧多读一遍纸的 rect）；
 *  · 滚那一趟**自己再抄一份吸附** ⇒ 两条路各说各话（这正是本来的病根）。 */
describe('🔴 贴边滚那一趟里，吸附线与落点也要跟着重算（第一百零一轮）', () => {
  const editor = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  /** 移动那一支的派发 */
  const mv = (() => {
    const a = editor.indexOf("if (d.mode === 'move') {");
    const b = editor.indexOf('        return;\n      }', a);
    return a < 0 || b < 0 ? '' : editor.slice(a, b);
  })();
  /** 移动那一趟的本体 */
  const apply = (() => {
    const a = editor.indexOf('const applyMoveAt = useCallback(');
    const b = editor.indexOf('moveAtRef.current = applyMoveAt;', a);
    return a < 0 || b < 0 ? '' : editor.slice(a, b);
  })();
  /** 贴边滚那一趟（第一百零三轮起 `move` 与 `link` 共用这一趟） */
  const edge = (() => {
    const a = editor.indexOf('/** **贴到视口上/下沿 ⇒ 逐帧连续滚动**');
    const b = editor.indexOf('}, [dragging]);', a);
    return a < 0 || b < 0 ? '' : editor.slice(a, b);
  })();
  const count = (hay: string, needle: string) => hay.split(needle).length - 1;

  it('锚点：切出来的三段都不为空（切空了下面全是假绿）', () => {
    expect(mv.length).toBeGreaterThan(60);
    expect(apply.length).toBeGreaterThan(800);
    // ⚠️ 第一百零二轮起这句多带了「线锚在哪一页」（跨页拖动要用），断言跟着改
    expect(apply).toContain('showGuides(snapped.guides, across?.page);');
    expect(edge.length).toBeGreaterThan(900);
    expect(edge).toContain('window.requestAnimationFrame(tick);');
  });

  it('🔴 滚完**当场**重算这一帧（指针不动、模型不动，动的只有「内容相对指针的位置」）', () => {
    expect(edge).toContain('moveAtRef.current?.(at.x, at.y);');
  });

  it('🔴 顺序：先补位移（`scrollFix`）再重算 —— 反了算的是滚动前那一帧的位置', () => {
    const iRet = edge.indexOf('if (host.scrollTop === top0 && host.scrollLeft === left0) return;');
    const iFix = edge.indexOf('scrollFix.current?.();');
    const iMove = edge.indexOf('moveAtRef.current?.(at.x, at.y);');
    expect(iRet).toBeGreaterThan(-1);
    // 没滚就没得算（到文档尽头那一档每帧都会走到这句早退）
    expect(iFix).toBeGreaterThan(iRet);
    expect(iMove).toBeGreaterThan(iFix);
  });

  it('🔴 两条路走**同一份**：`pointermove` 那一支只是把指针交给 `applyMoveAt`，滚那一趟也调它', () => {
    expect(mv).toContain('applyMoveAt(e.clientX, e.clientY);');
    // 🔴 「一个事实只写一处」：吸附只该有这一份，抄成两份就是本轮这个病的病根
    // （第一百零七轮起喂进去的是 `snapIn` —— 转过角度的表先折成外接框那一份；仍是**一份**）
    expect(count(editor, 'snapMove(')).toBe(1);
    expect(count(editor, 'const applyMoveAt = useCallback(')).toBe(1);
  });

  it('🔴 滚那一趟**自己不抄吸附**（滚只负责滚；线、落格、幽灵盒全在 `applyMoveAt` 里）', () => {
    expect(edge).not.toContain('snapMove(');
    expect(edge).not.toContain('showGuides(');
    expect(edge).not.toContain('ghostMove(');
    expect(edge).not.toContain('dropTargetAt(');
    // 同理：连通那一档的命中也不在这趟里抄（只在 `applyLinkHover` 里算）
    expect(edge).not.toContain('anyElUnderPointer');
    expect(edge).not.toContain('linkCheck(');
  });

  it('🔴 `applyMoveAt` 自己再判一次这一拖还在不在（rAF 那一趟里它可能已经松手了）', () => {
    // 少了这一句：松手之后那一帧还会按**已经作废的** `drag.current` 算一遍 → 幽灵盒再闪一下
    expect(apply).toContain("if (!d || d.mode !== 'move') return;");
    expect(apply).toContain('const d = drag.current;');
  });

  it('🔴 经 ref 递进去（`moveAtRef` / `linkHoverRef`），**不进那趟 effect 的依赖表** —— 不进 `[dragging]`', () => {
    // 进了依赖表的话那一份的身份跟着 `model` 变 ⇒ 拖动中模型一变就把 rAF 掐了重起
    // （第一百零三轮起这一趟按档分派：移动 ⇒ `moveAtRef`，连通 ⇒ `linkHoverRef`）
    expect(editor).toContain('      if (d.mode === \'move\') moveAtRef.current?.(at.x, at.y);\n      else linkHoverRef.current?.(at.x, at.y);\n    };\n    raf = window.requestAnimationFrame(tick);\n    return () => window.cancelAnimationFrame(raf);\n  }, [dragging]);');
    expect(editor).toContain('    moveAtRef.current = applyMoveAt;\n  }, [applyMoveAt]);');
    expect(editor).toContain('  const linkHoverRef = useRef(applyLinkHover);\n  linkHoverRef.current = applyLinkHover;');
  });

  it('🔴 两条路的位移基线**同一个函数**：`delta` 只认 `clientX/clientY`（rAF 那趟没有事件对象）', () => {
    expect(editor).toContain('const delta = useCallback((e: { clientX: number; clientY: number })');
    expect(apply).toContain('const { dx, dy } = delta(at);');
  });
});

/** **拖到别的页上、不松手，横向吸附线也得出来**（第一百零二轮用户口径 2026-10-12：
 *  「拖动到其它页面不松手依然没有水平吸附线」）。
 *
 *  病根：`ctxOf` 给的参考件、纸面、版心、栏**全是按页取的**，而它认的是「被拖那一件**在模型里**
 *  那一页」—— 拖动全程**不提交模型** ⇒ 那个页号**冻在按下那一刻**。于是拖到第 2 页上时手里还是
 *  第 1 页的那套尺子：件的**页内** y 一路变大（早就过了 1123）⇒ 第 1 页的候选一条都够不着 ⇒
 *  **横向线一条都不出**（纵向那条纯属巧合：各页版心左沿的 x 一样，画出来正好落在同一列上，
 *  所以才「只有横向没有」）。
 *
 *  守的是五件坏掉时**一声不响**的事：
 *  · `ctxOf` 只换参考件、不换纸面/版心/栏 ⇒ 拿 A 页的边去比 B 页的纸，还是一样对不上；
 *  · 吸附在**目标页**的坐标系里算、幽灵盒却按**源页**的坐标写 ⇒ 线粘住了、件落在别处；
 *  · 不把位移换算回源页 ⇒ 跨页那一趟整件偏一截（偏的量正是两张纸原点之差）；
 *  · 线锚的页不跟着换（`guideOn`）⇒ 线按 B 页的页内坐标画在 A 页的位置上（「线跑到上一页」）；
 *  · 松手那一下不算上吸附这一笔（`d.snapAdj`）⇒ 屏幕上粘着，落点却还在指针底下（差最多 6px）。 */
describe('🔴 拖到别的页上不松手：吸附那一套也跟着换页（第一百零二轮）', () => {
  const editor = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  /** 移动那一趟的本体（第一百零一轮抽出来的 `applyMoveAt`） */
  const apply = (() => {
    const a = editor.indexOf('const applyMoveAt = useCallback(');
    const b = editor.indexOf('moveAtRef.current = applyMoveAt;', a);
    return a < 0 || b < 0 ? '' : editor.slice(a, b);
  })();
  /** 松手时**跨页换页**那一支（落点是这里重算的） */
  const cross = (() => {
    const a = editor.indexOf('const dropPt = (e ? pointAt(e) : null) ?? d.dropPt;');
    const b = editor.indexOf('} else {', a);
    return a < 0 || b < 0 ? '' : editor.slice(a, b);
  })();
  const count = (hay: string, needle: string) => hay.split(needle).length - 1;

  it('锚点：切出来的两段都不为空（切空了下面全是假绿）', () => {
    expect(apply.length).toBeGreaterThan(800);
    expect(cross.length).toBeGreaterThan(300);
    expect(cross).toContain('const cross =');
  });

  it('🔴 「跨页」的判据：**单选 ＋ 顶层件 ＋ 指针真压在另一页的纸上**（三条边界与 `endDrag` 同源）', () => {
    // 多选一起换页说不清尺寸与次序；格里的件坐标是相对的（换页没有意义）；
    // 灰底上 `pointAt` 给 `null` ⇒ 不换 —— 这三条与 `endDrag` 那一支是同一份口径。
    expect(apply).toContain('const across =');
    expect(apply).toContain('single && pt && d.grab && pt.page !== (d.page ?? 0) && !parentOf(firstId) ? pt : null;');
  });

  it('🔴 吸附那一整套（参考件／纸面／版心／栏）**一起**换成指针那一页 —— 只换一半等于没换', () => {
    // 只换参考件的话：拿 A 页的版心边去比 B 页的纸，一条候选都对不上，屏幕上仍是一条线不出。
    expect(apply).toContain('snapMove(snapIn, ctxOf(ids, across?.page))');
    expect(editor).toContain('(ids: Set<string>, pageOverride?: number) => {');
  });

  it('🔴 **格里的件一条纸面候选都不认**（第一百一十轮）—— 它的坐标是相对那一格的，那整套线全是纸面的', () => {
    // 病根：从前调用方传一个 `noSnap` 只清掉「参考件」那一格，纸沿/版心/栏照旧参与 ⇒
    // 件被拽到离手 `SNAP_PX`（6px）的地方。真机读数（`F:/tmp/zz110q-middrag.mjs`）：
    // 夹具里那张**没转过**的表，格中的对照件指针走 40px、件横向一样走 40px，
    // **纵向却自己漂了 −4.5px**（0.75 缩放下的 6 文档像素 —— 正是满格的阈值）。
    expect(apply).toContain('const off = !!parentOf(firstId);');
    expect(apply).toContain('const snappedRaw: ISnapMove = off');
    // ⚠️ 断言的是**代码形状**，不是那个词本身 —— 病根那两处注释里还留着 `noSnap`
    //    （写下来是为了记住为什么废掉它），拿词去卡会把注释一起判红。
    expect(apply).not.toContain('noSnap ?');
    expect(editor).not.toContain('noSnap = false');
    expect(editor).not.toContain('noSnap?:');
  });

  it('🔴 转动过的表里拖动：位移**折进件自己的坐标系**（第一百一十轮）', () => {
    // 格里那件住在一张转过 90° 的表的内壳里，它身上那颗 `translate` 是在**表自己的坐标系**
    // 里量的 —— 不折 ⇒ 指针往右、件往下（实测 `Δ=(+4.5,+40.0)`，而没转过那张表里的对照件
    // 是 `Δ=(+40.0,−4.5)`）。三处各要一份，**方向不同**（见 `foldVec` 的 `sign`）：
    //   · 框的运算（`movedBox`/吸附）在**件自己**那一套里 ⇒ 折进来；
    //   · 幽灵盒 `translate` 与 `d.last`（`ghostMove`、`moveOutOfCell`、滚动补偿）在**纸面**
    //     那一层 ⇒ 折回去。⚠️ 混了的话「屏幕上跟手、松手却落在别处」。
    expect(apply).toContain('const loc = foldVec(d.chain ?? 0, -1, dx, dy);');
    expect(apply).toContain('x: box0.x + loc.x, y: box0.y + loc.y');
    expect(apply).toContain('const back = foldVec(d.chain ?? 0, 1, fx, fy);');
    expect(apply).toContain('ghostMove(back.x, back.y);');
    // 改尺寸那一支同一条：折的角＝**外面套着的表 ＋ 它自己**（位移是向量，两个角直接相加）
    expect(editor).toContain("const dl = foldVec(chainAngleOf(el0?.id ?? '') + ang, -1, dx, dy);");
    expect(editor).toContain('const off = !!parentOf(id);');
    // 提交时**逐件各折各的**：多选可能住在不同的表里（甚至一张转一张不转）
    expect(editor).toContain('const f = foldVec(chainAngleOf(id, modelRef.current.elements), -1, last.fx, last.fy);');
    // 幽灵那一趟：**件本体**折、**纸面覆盖层**（选中框/尺子）不折 —— 两档写在两个地方
    expect(editor).toContain("if (deg && !n.classList.contains('ice-sel')) inside.push({ n, deg });");
    expect(editor).toContain('const v = foldVec(it.deg, -1, dx, dy);');
  });

  it('🔴 格里的件：平铺覆盖层绕的是**它自己那一层**的原点（第一百一十轮，用户报的「外框跑偏了」）', () => {
    // 链上每一条 `at.dx/dy` 是「**装着** `at.el` 的那一格的内容区原点」，**不是** `at.el`
    // 自己的原点 ⇒ `at.el` 的左上角 ＝ **上一条那一对** ＋ 它自己的 `x/y`（最外那层的上一级
    // 是页面原点 `0,0`）。写成 `cx: at.dx + t.x` 就是**把父表自己的 `x/y` 与那一格的偏移又
    // 加了一遍**：平铺层于是绕着一个几百像素外的点转 —— 屏幕上「整圈选中框飘到别处」，
    // 而屏幕上、控制台里**一个错都不报**。
    // 真机读数（表 `angle:90`，件在格 [1][1]，`composeSpins` 出来的定点 vs 件中心）：
    // 修前差 `(512.6, −207.5)`、修后 `(0, 0)`；同表格 [0][0] 那件修前差 `(375.0, −195.0)`。
    const spin = (() => {
      const a = editor.indexOf('const spinLinksOf = (el: ICanvasEl): ICanvasSpinLink[] => {');
      const b = editor.indexOf('const intoTable = (el: ICanvasTableEl', a);
      return a < 0 || b < 0 ? '' : editor.slice(a, b);
    })();
    expect(spin.length).toBeGreaterThan(400);
    // 跑着的 `ox/oy` —— 每一层用的是**上一条**链给的那一对
    expect(spin).toContain('let ox = 0;');
    expect(spin).toContain('if (deg) links.push({ cx: ox + t.x + t.w / 2, cy: oy + t.y + t.h / 2, deg });');
    expect(spin).toContain('ox = at.dx;');
    expect(spin).toContain('oy = at.dy;');
    // 走完一圈，`ox/oy` 正好是**装着这一件的那一格**的内容区原点（与 `absOf` 同一个算式）
    expect(spin).toContain('if (deg) links.push({ cx: ox + el.x + el.w / 2, cy: oy + el.y + el.h / 2, deg });');
    // 反面：老的错写法一个都不许回（注释里引它是为了记病根，代码里不许有）
    expect(spin).not.toContain('cx: at.dx + t.x');
    expect(spin).not.toContain('cy: at.dy + t.y');
  });

  it('🔴 跨页那一趟的框按「指针页内坐标 − 抓取偏移」拼（与 `endDrag` 重算落点**同一个式子**）', () => {
    // 两边各写一套 ⇒ 线粘住的地方与松手落下的地方差一截（差的就是两页原点之差）。
    expect(apply).toContain('{ x: across.x - d.grab.ox, y: across.y - d.grab.oy, w: box0.w, h: box0.h }');
    expect(cross).toContain('x: cross.pt.x - d.grab.ox');
    expect(cross).toContain('y: cross.pt.y - d.grab.oy');
  });

  it('🔴 位移要**换算回源页**（那颗 `transform` 挂在源页那张纸里的原件上）', () => {
    expect(apply).toContain('const o0 = paperOriginOf(d.page ?? 0);');
    expect(apply).toContain('const o1 = paperOriginOf(across.page);');
    expect(apply).toContain('fx = o1.left + snapped.x - o0.left - box0.x;');
    expect(apply).toContain('fy = o1.top + snapped.y - o0.top - box0.y;');
    // 阴性对照：**不跨页时一个字节都不变**（与从前同一条式子）
    expect(apply).toContain('let fx = snapped.x - box0.x;');
    expect(apply).toContain('let fy = snapped.y - box0.y;');
    // 两页的原点由**同一个**函数算（各算一份的话线粘住了、件却落在别处，两边都不报错）
    expect(count(editor, 'const paperOriginOf = useCallback(')).toBe(1);
    expect(count(editor, 'const PAPER_GAP = 24;')).toBe(1);
  });

  it('🔴 参考线那一层**跟着搬到目标页那张纸上**（`guideOn` 压过「被选中那件自己那一页」）', () => {
    expect(apply).toContain('showGuides(snapped.guides, across?.page);');
    expect(editor).toContain('setGuideOn(g.length ? (on ?? null) : null);');
    expect(editor).toContain('const guidePage = guideOn ?? (selected.length ?');
    expect(editor).toContain('const guideAt = useMemo(() => paperOriginOf(guidePage), [paperOriginOf, guidePage]);');
    // 页码**也算进签名**：同一根线连着出现在两张纸上时，只按 `v/h + at` 去重会把第二次换页吞掉
    expect(editor).toContain("+ '#' + (g.length ? (on ?? '') : '')");
    // 「一个事实只写一处」：跨页只该有这两处用它（多一处就是有人又抄了一份坐标系）
    expect(count(editor, 'across?.page')).toBe(2);
  });

  it('🔴 松手那一笔补上吸附（`d.snapAdj`）—— 不补的话屏幕上粘着、落点却还在指针底下', () => {
    expect(apply).toContain('d.snapAdj = across ? { x: snapped.x - movedBox.x, y: snapped.y - movedBox.y } : null;');
    expect(cross).toContain('(d.snapAdj?.x ?? 0)');
    expect(cross).toContain('(d.snapAdj?.y ?? 0)');
    expect(count(editor, 'd.snapAdj?.x ?? 0')).toBe(1);
    // 类型上也声明了（漏了它 `tsc` 就红，但这条钉的是「别顺手删掉这段注释」）
    expect(editor).toContain('snapAdj?: { x: number; y: number } | null;');
  });

  it('🔴 两页的原点进了依赖表（`paperOriginOf` 跟着 `geoOf`/`pages` 变）', () => {
    expect(apply).toContain('[delta, ctxOf, parentOf, showGuides, ghostMove, pointAt, dropTargetAt, paperOriginOf, colsOf, geoOf],');
  });
});

/** **右栏那张「连通」卡**（本轮口径：跨页连通走右栏 —— 上游/下游两个下拉，清单**按页分组**）。
 *  守的是四件屏幕上看得出来、坏掉时**一声不响**的事：
 *  · 两头写成一个函数 ⇒ 选「上游」把「下游」也改了（换一头变成换两头）；
 *  · 卡只在**已经连过**的件上画 ⇒ 没连过的件**没有入口建立第一条链**（用户明说「没连也显示」）；
 *  · 绕过 `setLink` 直接 `patch({ contNext })` ⇒ 跳过 `relinkOf`，对家 `contOf` 留在旧值上；
 *  · 卡头那颗胶囊与画布上那两颗点**各算一份号** ⇒ 屏上「出③」与点上的「②」对不上。 */
describe('🔴 右栏「连通」卡：两头各一个下拉（「（无）」＝断开那一头）', () => {
  const raw = readFileSync(new URL('../components/ICanvasEditSections.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  /** 剥掉注释再判「代码里还有没有这个名字」——这一段的散文正好在讲这张卡本身。 */
  const ick = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  /** 那张卡的切片：从卡头那个键切到**紧挨着的下一张卡**（「动作」，它带 `editing ?` 那道闸）之前。
   *  🔴 端点 2026-10-13（第一百一十六轮）换过：这张卡从 `CanvasPropsSection` 搬进了
   *  `ICanvasTextBlocks`，老端点（`el.kind === 'table' ? <ICanvasTablePanel`）在它**后面很远**
   *  ⇒ 切片会一路吞到表格面板，把「这一张卡」的判据稀释成「半份文件里有没有」。
   *  ⚠️ 端点取的是**那道闸**（`{editing ? (`）而不是下一张卡的**标题**：标题在闸的下一行，
   *  取标题的话这道闸本身会被切进来（下面那条「不许有 `editing ?`」当场变红）。 */
  const at = ick.indexOf("t('icanvas.props.link'");
  const card = at < 0 ? '' : ick.slice(at, ick.indexOf('{editing ? (', at));

  it('锚点：切出来的那段不为空（切空了下面全是假绿）', () => {
    expect(at).toBeGreaterThan(0);
    expect(card.length).toBeGreaterThan(200);
    expect(ick.length).toBeGreaterThan(raw.length / 2);
  });

  it('两头各换**各的那一条边**（`doLink(\'in\')` / `doLink(\'out\')` 走 `setLink`，不是同一个函数写两遍）', () => {
    expect(card).toContain("doLink('in', v === LINK_NONE ? null : String(v))");
    expect(card).toContain("doLink('out', v === LINK_NONE ? null : String(v))");
    expect(ick).toContain("const doLink = (side: 'in' | 'out', tid: string | null) => {");
    expect(ick).toContain('const next = setLink(m, el.id, side, tid);');
    // 走 `hug: true`：换完得当场把字重分一遍（不然要等下一次打字才生效）
    expect(ick).toContain('if (next !== m) edit.edit(next, { hug: true });');
    /* 🔴 **不许绕过 `setLink` 直接 `patch({ contNext })`**：那条路跳过 `relinkOf`，
       对家的 `contOf` 会留在旧值上（盘上两位打架，且一声不响）。 */
    expect(ick).not.toContain('contNext:');
    expect(ick).not.toContain('contOf:');
  });

  it('🔴 没连那一头时选中「（无）」那一项（不给 `undefined` —— 那会退成 placeholder 空框）', () => {
    expect(ick).toContain("const LINK_NONE = '__icanvas-link-none__';");
    expect(ick).toContain("{ value: LINK_NONE, label: t('icanvas.chain.none'");
    expect(card).toContain('value={el.contOf ?? LINK_NONE}');
    expect(card).toContain('value={el.contNext ?? LINK_NONE}');
  });

  it('落点清单**按页分组**、接不上的**置灰并把理由写在原地**', () => {
    expect(card).toContain("options={linkOptions('in')}");
    expect(card).toContain("options={linkOptions('out')}");
    expect(ick).toContain('...linkOptionsOf(m, el.id, side).map((g) => ({');
    expect(ick).toContain("label: t('icanvas.chain.pageNo', { defaultValue: '第 {{p}} 页', p: g.page + 1 })");
    expect(ick).toContain("disabled: o.why !== 'ok'");
    // 置灰那一项划过**不弹任何东西** ⇒ 理由只能写在同一行里（与「空页置灰并写理由」同一条）
    expect(ick).toContain("o.why === 'cycle'");
    expect(ick).toContain("o.why === 'has-upstream'");
  });

  it('🔴 **没连过也画**（不画＝右栏没有建立第一条链的入口）', () => {
    // 🔴 第一百一十八轮起**卡上不再有任何闸**（用户口径：「拖到表格中右侧配置也要显示连通，
    // 只能通过开关控制」＋「表格中的文本框不要做特殊处理」）—— 见本文件末尾那条 describe。
    expect(ick).toContain("<FormBlock\n        title={t('icanvas.props.link'");
    expect(ick).not.toContain('isLinked(el)');
  });

  it('卡头胶囊：有值才画，两头都没连时一个字都不画（「有值就别用灰占位符」）', () => {
    expect(card).toContain('el.contOf ?');
    expect(card).toContain('el.contNext ?');
    expect(card).toContain('.filter(Boolean)');
    expect(card).toContain('return pill ? <span className="pf-pill">{pill}</span> : null;');
  });

  it('🔴 读数与画布上那两颗点**同一份号**（`portNosOf` 一处算，两处画）', () => {
    expect(ick).toContain('const portNos = portNosOf(m);');
    expect(card).toContain('portNos.in.get(el.id)');
    expect(card).toContain('portNos.out.get(el.id)');
  });

  it('🔴 这张卡**选中态与编辑态都在**（两道闸都不许挂上）', () => {
    // 用户口径 2026-10-13（第一百一十六轮的追补）：「把对齐和连通两个卡显示在非编辑态，
    // 编辑态也显示，但是数据是共享的」——**别再加 `editing &&`**：加上去就是
    // 「选中一个文字框时右栏没有建立第一条链的入口」，而屏幕上一条错都不报。
    // 🔴 第一百一十八轮又把「只认顶层」那道闸也拆了（用户口径：「拖到表格中右侧配置也要显示
    // 连通，只能通过开关控制」）⇒ 卡**无条件画**，那道闸退到卡身里（`canLink` 那一支）。
    expect(ick).not.toContain('editing &&');
    expect(ick).not.toContain('m.elements.some((x) => x.id === el.id) ? (');
    expect(ick).toContain("<FormBlock\n        title={t('icanvas.props.link'");
    expect(card).not.toContain('editing ?');
    // 「整个摘出去」那档（`cutAt`）只住画布那颗点；面板这条路**一次只动一条边**
    expect(ick).not.toContain('icanvas.chain.cut');
    expect(ick).not.toContain('cutAt(');
  });
});

describe('🔴 v4 → v5 迁移：把旧的「机器链」翻成有向链', () => {
  /** 老文件长相：`contOf` 是**平的**（每个续件都写**链首** id），**没有** `contNext`。
   *  `contOfAt[i]` 给件序号（指向那一件）、`null`（本来就是链首）、`'ghost'`（悬空）。 */
  function legacy(body: string[], contOfAt: (number | null | 'ghost')[]) {
    const { m, els } = boxes(body.length);
    const base = withTexts(
      m,
      els.map((e, i) => [e.id, body[i]] as [string, string]),
    );
    const v4: ICanvasDocModel = {
      ...base,
      version: 4,
      elements: base.elements.map((e, i) => {
        const v = contOfAt[i];
        if (v === null || e.kind !== 'text') return e;
        return { ...e, contOf: v === 'ghost' ? 'ghost' : els[v].id } as ICanvasTextEl;
      }),
    };
    return { v4, els };
  }

  it('按**数组序**补出 `contNext`（平的 `contOf` 一并收成链式），整链文字一字不差，`version` 抬到 5', () => {
    const { v4, els } = legacy(['甲', '乙', '丙'], [null, 0, 0]);
    const out = migrateCanvasModel(v4);
    expect(out.version).toBe(I_CANVAS_MODEL_VERSION);
    expect(nextOf(out, els[0].id)).toBe(els[1].id);
    expect(nextOf(out, els[1].id)).toBe(els[2].id);
    expect(nextOf(out, els[2].id)).toBeUndefined(); // 链尾不写
    expect(upOf(out, els[1].id)).toBe(els[0].id); // 平 → 链式（不再是「大家都指链首」）
    expect(upOf(out, els[2].id)).toBe(els[1].id);
    expect(byChain(out)).toEqual(['甲乙丙']); // 屏幕上不再散成三块
  });

  it('🔴 阴性对照：**孤立**的件（组里只有自己）一个字节都不写 —— 连对象身份都留住', () => {
    const { v4, els } = legacy(['甲', '乙'], [null, null]);
    const out = migrateCanvasModel(v4);
    expect(at(out, els[0].id)).toBe(at(v4, els[0].id));
    expect(at(out, els[1].id)).toBe(at(v4, els[1].id));
  });

  it('🔴 悬空的 `contOf`（指向已不在的件）当链首 ⇒ 谁也不连（只把真实存在的那几个连成一条）', () => {
    const { v4, els } = legacy(['甲', '乙'], [null, 'ghost']);
    const out = migrateCanvasModel(v4);
    expect(nextOf(out, els[0].id)).toBeUndefined();
    expect(nextOf(out, els[1].id)).toBeUndefined();
    expect(byChain(out).sort()).toEqual(['乙', '甲'].sort());
  });
});

describe('portNosOf：**每一条连接一个号**，同一条连接两头是同一个号（第八十八轮）', () => {
  it('阴性对照：一件都没连 ⇒ 两张表都是空的（一个号都不发）', () => {
    const { m } = boxes(3);
    const { out, in: into } = portNosOf(m);
    expect(out.size).toBe(0);
    expect(into.size).toBe(0);
  });

  it('甲→乙→丙：出①② / 入①②，**甲出① ≡ 乙入①**、**乙出② ≡ 丙入②**（用户口径「同一个编号」）', () => {
    const { m, els } = chain3();
    const { out, in: into } = portNosOf(m);
    expect(out.get(els[0].id)).toBe(1);
    expect(into.get(els[1].id)).toBe(1); // 🔴 同一条：右边那颗「出1」对上左边那颗「入1」
    expect(out.get(els[1].id)).toBe(2);
    expect(into.get(els[2].id)).toBe(2);
    // 两头各一颗：链首没有入口号、链尾没有出口号（画出来是「入」/「出」两个字）
    expect(into.get(els[0].id)).toBeUndefined();
    expect(out.get(els[2].id)).toBeUndefined();
  });

  it('两条各自独立的链：号**接着数**、两链之间不串号（同一条链内才配对）', () => {
    const { m, els } = boxes(4);
    const two = linkNext(linkNext(m, els[0].id, els[1].id), els[2].id, els[3].id);
    const { out, in: into } = portNosOf(two);
    expect([out.get(els[0].id), out.get(els[2].id)]).toEqual([1, 2]);
    expect([into.get(els[1].id), into.get(els[3].id)]).toEqual([1, 2]);
  });

  it('摘掉中间那一件 ⇒ **上游跳过它接上下游**：甲→丙 仍是同一条连接，号留在 1；乙两头都没号', () => {
    const { m, els } = chain3();
    const cut = cutAt(m, els[1].id);
    const { out, in: into } = portNosOf(cut);
    expect(out.get(els[0].id)).toBe(1); // 甲 的「出」照旧是 1 号 —— 只是对面换成了丙
    expect(into.get(els[2].id)).toBe(1); // 丙 的「入」也是 1 号（同一条）
    expect(out.get(els[1].id)).toBeUndefined();
    expect(into.get(els[1].id)).toBeUndefined();
  });

  it('断**链尾**那一件 ⇒ 剩下 甲→乙 那条链仍从 1 起，被摘下来的丙一个号都没有', () => {
    const { m, els } = chain3();
    const cut = cutAt(m, els[2].id);
    const { out, in: into } = portNosOf(cut);
    expect(out.get(els[0].id)).toBe(1);
    expect(into.get(els[1].id)).toBe(1);
    expect(out.get(els[1].id)).toBeUndefined();
    expect(into.get(els[2].id)).toBeUndefined();
  });

  it('确定性：同一个模型数两遍**逐号相同**（拖动/打字重排时号不会乱跳）', () => {
    const { m } = chain3();
    const a = portNosOf(m);
    const b = portNosOf(m);
    expect([...a.out.entries()]).toEqual([...b.out.entries()]);
    expect([...a.in.entries()]).toEqual([...b.in.entries()]);
  });
});
