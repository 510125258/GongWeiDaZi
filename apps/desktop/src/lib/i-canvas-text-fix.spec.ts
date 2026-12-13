/** **识别后的文字修补**的钉子（用户口径 2026-10-18：断行合并 / 空框清理 / 字号还原）。
 *
 *  这一层不碰渲染与导出：只改模型里已有的 `text` / `size` / `autoW` / `autoH`。
 */

import { describe, expect, it } from 'vitest';
import { addEl, blankModel, newElement } from './i-canvas-doc';
import { mergeAllHardLines, mergeHardLines, removeEmptyTexts, restoreFontSizes } from './i-canvas-text-fix';
import type { ICanvasDocModel, ICanvasTableEl, ICanvasTextEl } from './i-canvas-model';

const text = (seed: Record<string, unknown> = {}) =>
  newElement('text', 0, 56, 100, { w: 200, h: 40, text: '甲', ...seed } as never) as ICanvasTextEl;

describe('mergeHardLines：把识别断行接回去', () => {
  it('中文续行直接接上，中间不留空格', () => {
    expect(mergeHardLines('第一行\n第二行')).toBe('第一行第二行');
  });

  it('续行开头的缩进一并吃掉', () => {
    expect(mergeHardLines('第一行\n   第二行')).toBe('第一行第二行');
  });

  it('英文 / 中英混排补一个空格', () => {
    expect(mergeHardLines('Hello\nworld')).toBe('Hello world');
    expect(mergeHardLines('中文\nEnglish')).toBe('中文 English');
  });

  it('空行保持（那是真分段）', () => {
    expect(mergeHardLines('第一段\n\n第二段')).toBe('第一段\n\n第二段');
  });

  it('题号 / 选项 / 列表符号开头不接', () => {
    expect(mergeHardLines('题干\n1. 小题')).toBe('题干\n1. 小题');
    expect(mergeHardLines('题干\nA. 选项')).toBe('题干\nA. 选项');
    expect(mergeHardLines('题干\nＡ．选项')).toBe('题干\nＡ．选项');
    expect(mergeHardLines('题干\n（B）选项')).toBe('题干\n（B）选项');
    expect(mergeHardLines('题干\n一、大题')).toBe('题干\n一、大题');
    expect(mergeHardLines('题干\n① 小项')).toBe('题干\n① 小项');
    expect(mergeHardLines('题干\n- 列表')).toBe('题干\n- 列表');
  });

  it('选项后面的续行照接（「A. 长选项」换行继续）', () => {
    expect(mergeHardLines('A. 长选项\n续行')).toBe('A. 长选项续行');
  });

  it('行内标签原样保留，只在字面量之间接', () => {
    expect(mergeHardLines('<b>第一行</b>\n<b>第二行</b>')).toBe('<b>第一行</b><b>第二行</b>');
    expect(mergeHardLines('前<b>半句</b>\n后半句')).toBe('前<b>半句</b>后半句');
  });

  it('`<br>` 是用户按的换行，不接', () => {
    expect(mergeHardLines('第一行<br>第二行')).toBe('第一行<br>第二行');
  });

  it('CRLF 的 `\\r` 跟着续行缩进一起清掉', () => {
    expect(mergeHardLines('第一行\r\n第二行')).toBe('第一行第二行');
  });

  it('没有换行 / 没有可接的 ⇒ 返回原串', () => {
    expect(mergeHardLines('一行')).toBe('一行');
    expect(mergeHardLines('第一行\n\n第二行')).toBe('第一行\n\n第二行');
  });
});

describe('mergeAllHardLines：全文一键合并断行', () => {
  it('顶层文字与表格格子里的文字都接；改到的件高改成「适应内容」', () => {
    const a = text({ text: '第一行\n第二行' });
    const cellText = text({ text: '格内一\n格内二' });
    const table = newElement('table', 0, 100, 100, {
      cols: 1,
      grid: [[{ children: [cellText] }]],
    } as never) as ICanvasTableEl;
    const m = addEl(addEl(blankModel(), a), table);
    const out = mergeAllHardLines(m);
    const gotA = out.elements.find((e) => e.id === a.id) as ICanvasTextEl;
    const gotCell = ((out.elements.find((e) => e.id === table.id) as ICanvasTableEl).grid[0][0]!.children[0] as ICanvasTextEl);
    expect(gotA.text).toBe('第一行第二行');
    expect(gotA.autoH).toBe('content');
    expect(gotCell.text).toBe('格内一格内二');
  });

  it('竖排文字跳过', () => {
    const v = text({ text: '甲\n乙', verticalText: true });
    const m = addEl(blankModel(), v);
    expect(mergeAllHardLines(m)).toBe(m);
  });

  it('没有可接的 ⇒ 返回同一个对象', () => {
    const m = addEl(blankModel(), text({ text: '甲\n\n乙' }));
    expect(mergeAllHardLines(m)).toBe(m);
  });
});

describe('removeEmptyTexts：清掉空文本框', () => {
  it('空串 / 只剩标签 / 全是空白都删，非空的留着', () => {
    let m = blankModel();
    const a = text({ text: '' });
    const b = text({ text: '<b></b>' });
    const c = text({ text: '   \n  ' });
    const keep = text({ text: '甲' });
    m = addEl(addEl(addEl(addEl(m, a), b), c), keep);
    const out = removeEmptyTexts(m);
    expect(out.elements.map((e) => e.id)).toEqual([keep.id]);
  });

  it('表格格子里的空文字也删（表格本身留着）', () => {
    const empty = text({ text: '' });
    const full = text({ text: '乙' });
    const table = newElement('table', 0, 100, 100, {
      cols: 1,
      grid: [[{ children: [empty, full] }]],
    } as never) as ICanvasTableEl;
    const out = removeEmptyTexts(addEl(blankModel(), table));
    const got = out.elements[0] as ICanvasTableEl;
    expect(got.grid[0][0]!.children.map((e) => e.id)).toEqual([full.id]);
  });

  it('没有空框 ⇒ 返回同一个对象', () => {
    const m = addEl(blankModel(), text({ text: '甲' }));
    expect(removeEmptyTexts(m)).toBe(m);
  });
});

describe('restoreFontSizes：字号按扫描件比例还原', () => {
  /** 1819×1287（横向 A4 @150dpi 左右）：96dpi 的横向 A4 宽 1123 ⇒ 倍率 ~1.62。 */
  const wide = (): ICanvasDocModel => blankModel({ custom: { w: 1819, h: 1287 } });

  it('没手工改过字号的正文放大；页尺寸、字号档位以外的字段不动', () => {
    const t = text({ tier: 'body' });
    const m = addEl(wide(), t);
    const out = restoreFontSizes(m);
    const got = out.elements[0] as ICanvasTextEl;
    expect(got.size).toBe(23); // 14 × 1.62
    expect(got.autoH).toBe('content');
    expect(got.autoW).toBe('content');
    expect(out.setup.custom).toEqual({ w: 1819, h: 1287 });
    expect({ x: got.x, y: got.y, w: got.w, text: got.text, tier: got.tier }).toEqual({
      x: t.x,
      y: t.y,
      w: t.w,
      text: t.text,
      tier: t.tier,
    });
  });

  it('标题按自己的档位放大；居中 / 右对齐的同时铺满宽度', () => {
    const title = text({ tier: 'title', align: 'center' });
    const right = text({ tier: 'body', align: 'right' });
    const m = addEl(addEl(wide(), title), right);
    const out = restoreFontSizes(m);
    const [gt, gr] = out.elements as ICanvasTextEl[];
    expect(gt.size).toBe(34); // 21 × 1.62
    expect(gt.autoW).toBe('span');
    expect(gr.autoW).toBe('span');
  });

  it('手工改过字号的一个字节不动', () => {
    const manual = text({ size: 20 });
    const m = addEl(wide(), manual);
    expect(restoreFontSizes(m)).toBe(m);
  });

  it('竖排文字不动（量字那一层只认横排）', () => {
    const vertical = text({ verticalText: true });
    const m = addEl(wide(), vertical);
    expect(restoreFontSizes(m)).toBe(m);
  });

  it('表格格子里的文字也还原', () => {
    const kid = text({ text: '格内' });
    const table = newElement('table', 0, 100, 100, {
      cols: 1,
      grid: [[{ children: [kid] }]],
    } as never) as ICanvasTableEl;
    const out = restoreFontSizes(addEl(wide(), table));
    const got = out.elements[0] as ICanvasTableEl;
    expect((got.grid[0][0]!.children[0] as ICanvasTextEl).size).toBe(23);
    expect(got.autoH).toBe('content');
  });

  it('96dpi 附近的页（780×1103）倍率 ≈ 1 ⇒ 返回同一个对象', () => {
    const m = addEl(blankModel({ custom: { w: 780, h: 1103 } }), text());
    expect(restoreFontSizes(m)).toBe(m);
  });

  it('第二遍返回同一个对象（`size` 已写进去 ⇒ 视为手工字号）', () => {
    const m = addEl(wide(), text());
    const once = restoreFontSizes(m);
    expect(restoreFontSizes(once)).toBe(once);
  });
});
