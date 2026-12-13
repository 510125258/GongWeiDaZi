import { describe, expect, it } from 'vitest';
import { applyOptionIndent, detectOptionIndent, indentOptionParagraphs, indentTableCells, lineBreakTextByOptions, optionBaseX, optionColumnBox, optionLabelCharsOf, optionsToTable, scanOptions, selectionToTable, splitTextByOptions } from './i-canvas-options';
import { addEl, blankModel, newElement } from './i-canvas-doc';
import { reflow } from './i-canvas-flow';
import { newCell, rowHeightsOf, TABLE_DEFAULT_PAD } from './i-canvas-table';
import { textSizeOf, indentFlowOf, paragraphIndentOf, type ICanvasTableEl, type ICanvasTextEl } from './i-canvas-model';

const modelWithText = (text: string) => {
  let m = blankModel({ paper: 'A4', flow: true });
  m = addEl(m, newElement('text', 0, 56, 56, { w: 500, h: 21, text, tier: 'body' }));
  return m;
};
const textOf = (m: ReturnType<typeof modelWithText>) => (m.elements[0] as ICanvasTextEl).text;

describe('扫描选项标签（多种写法）', () => {
  it('字母 + 各种分隔符 / 圆括号 / 大小写', () => {
    expect(scanOptions('A. one B. two C. three').hits.map((h) => h.label)).toEqual(['A', 'B', 'C']);
    expect(scanOptions('A、one B、two').hits.map((h) => h.order)).toEqual([1, 2]);
    expect(scanOptions('(A) one (B) two').hits.map((h) => h.order)).toEqual([1, 2]);
    expect(scanOptions('（A）one（B）two').hits.map((h) => h.order)).toEqual([1, 2]);
    expect(scanOptions('a. one b. two c. three').hits.map((h) => h.order)).toEqual([1, 2, 3]);
  });

  it('数字 / 圈码 / 中文数字', () => {
    expect(scanOptions('1. one 2. two 3. three').hits.map((h) => h.label)).toEqual(['1', '2', '3']);
    expect(scanOptions('① one ② two ③ three').hits.map((h) => h.order)).toEqual([1, 2, 3]);
    expect(scanOptions('一、one 二、two 三、three').hits.map((h) => h.order)).toEqual([1, 2, 3]);
    expect(scanOptions('十一、one 十二、two').hits.map((h) => h.order)).toEqual([11, 12]);
  });

  it('不足两个 / 小数 / 正文里的单个字母：不算选项', () => {
    expect(scanOptions('维生素A. 和 B超').hits).toEqual([]);
    expect(scanOptions('1.5 和 2.5').hits).toEqual([]);
    expect(scanOptions('只有一个 A. 选项').hits).toEqual([]);
    expect(scanOptions('A. one C. three').hits).toEqual([]); // 不连续
  });

  it('标签前的文字记进 prefix，段从标签本身开始', () => {
    const s = scanOptions('题目：A. one B. two');
    expect(s.prefix).toBe('题目：');
    expect(s.hits.map((h) => h.start)).toEqual([3, 10]);
    expect(s.segments).toEqual([
      { start: 3, end: 10 },
      { start: 10, end: 16 },
    ]);
  });
});

describe('按选项拆分 / 换行', () => {
  it('拆分：每个选项一个框，原框只留标签前的文字', () => {
    const m = modelWithText('题目：A. one B. two C. three');
    const r = splitTextByOptions(m, m.elements[0].id, { start: 0, end: textOf(m).length });
    expect(r).not.toBeNull();
    expect(textOf(r!.model)).toBe('题目：');
    expect(r!.ids).toHaveLength(3);
    const texts = r!.model.elements.map((e) => (e as ICanvasTextEl).text);
    expect(texts.slice(-3)).toEqual(['A. one', 'B. two', 'C. three']);
  });

  it('拆分：富文本标签跟着各自那段走', () => {
    const m = modelWithText('<b>A.</b> one <b>B.</b> two');
    const r = splitTextByOptions(m, m.elements[0].id, { start: 0, end: textOf(m).length });
    expect(r).not.toBeNull();
    const texts = r!.model.elements.slice(-2).map((e) => (e as ICanvasTextEl).text);
    expect(texts).toEqual(['<b>A.</b> one', '<b>B.</b> two']);
  });

  it('拆分：不足两个选项 / 空选区 ⇒ null', () => {
    const m = modelWithText('只有一个 A. 选项');
    expect(splitTextByOptions(m, m.elements[0].id, { start: 0, end: textOf(m).length })).toBeNull();
    expect(splitTextByOptions(m, m.elements[0].id, { start: 2, end: 2 })).toBeNull();
  });

  it('换行：每个选项一行；圆括号 / 数字写法同样生效', () => {
    const m = modelWithText('A. one B. two C. three');
    const next = lineBreakTextByOptions(m, m.elements[0].id, { start: 0, end: textOf(m).length });
    expect(textOf(next!)).toBe('A. one\nB. two\nC. three');

    const m2 = modelWithText('(A) one (B) two');
    const next2 = lineBreakTextByOptions(m2, m2.elements[0].id, { start: 0, end: textOf(m2).length });
    expect(textOf(next2!)).toBe('(A) one\n(B) two');
  });

  it('换行：原框首尾的空白行自动收掉', () => {
    const m = modelWithText('\n题干\nA. one\nB. two\n');
    const next = lineBreakTextByOptions(m, m.elements[0].id, { start: 0, end: textOf(m).length })!;
    expect(textOf(next)).toBe('题干\nA. one\nB. two');
  });

  it('换行：选区前的文字留在原位；同一行末尾一起纳入（最后一个选项不丢）', () => {
    const m = modelWithText('题干 A. one B. two 尾巴');
    const start = textOf(m).indexOf('A.');
    const end = textOf(m).indexOf('尾巴');
    const next = lineBreakTextByOptions(m, m.elements[0].id, { start, end });
    expect(textOf(next!)).toBe('题干 A. one\nB. two 尾巴');
  });

  it('换行：没有选项 / 选区为空 ⇒ null', () => {
    const m = modelWithText('没有选项');
    expect(lineBreakTextByOptions(m, m.elements[0].id, { start: 0, end: textOf(m).length })).toBeNull();
    expect(lineBreakTextByOptions(m, m.elements[0].id, { start: 1, end: 1 })).toBeNull();
  });

  it('拆出来的框两轴都自适应内容（用户口径：不许再逐个点适应内容）', () => {
    const m = modelWithText('A. one B. two');
    const r = splitTextByOptions(m, m.elements[0].id, { start: 0, end: textOf(m).length })!;
    for (const id of r.ids) {
      const piece = r.model.elements.find((e) => e.id === id) as ICanvasTextEl;
      expect(piece.autoW).toBe('content');
      expect(piece.autoH).toBe('content');
    }
    expect((r.model.elements[0] as ICanvasTextEl).autoH).toBe('content');
  });

  it('转水平表格：1 行 N 列，宽两端撑满、高自适应内容、无线框', () => {
    const m = modelWithText('题干 A. one B. two C. three');
    const r = optionsToTable(m, m.elements[0].id, { start: 0, end: textOf(m).length }, 'row')!;
    expect(textOf(r.model)).toBe('题干 ');
    const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
    expect(t.cols).toBe(3);
    expect(t.grid).toHaveLength(1);
    expect(t.grid[0]).toHaveLength(3);
    expect(t.autoW).toBe('span');
    expect(t.autoH).toBe('content');
    expect(t.border).toBeUndefined();
    expect((t.grid[0][0]!.children[0] as ICanvasTextEl).text).toBe('A. one');
    expect((t.grid[0][0]!.children[0] as ICanvasTextEl).autoH).toBe('content');
    expect((t.grid[0][2]!.children[0] as ICanvasTextEl).text).toBe('C. three');
  });

  it('转垂直表格：N 行 1 列，宽两端撑满、高自适应内容、无线框，最后一项也在', () => {
    const m = modelWithText('A. one B. two C. three');
    const r = optionsToTable(m, m.elements[0].id, { start: 0, end: textOf(m).length }, 'column')!;
    const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
    expect(t.cols).toBe(1);
    expect(t.grid).toHaveLength(3);
    expect(t.grid.map((row) => (row[0]!.children[0] as ICanvasTextEl).text)).toEqual(['A. one', 'B. two', 'C. three']);
    expect(t.autoW).toBe('span');
    expect(t.autoH).toBe('content');
    expect(t.border).toBeUndefined();
    // 最后一行（第 3 项）真实存在且非空 —— 用户报过「垂直表格最后一项丢失」
    expect(t.grid[2]?.[0]?.children.length).toBe(1);
  });

  it('选区只到 C：同一行最后一个 D 跟着一起转（扩到整行）', () => {
    const text = '题干 A. 13 B. 12 C. 9 D. 6';
    const m = modelWithText(text);
    const id = m.elements[0].id;
    const end = text.indexOf('D.'); // 选区在 D 之前停住
    for (const direction of ['row', 'column'] as const) {
      const r = optionsToTable(m, id, { start: 0, end }, direction)!;
      const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
      const cells = direction === 'row' ? t.grid[0] : t.grid.map((row) => row[0]);
      expect(cells).toHaveLength(4);
      expect((cells[3]!.children[0] as ICanvasTextEl).text).toBe('D. 6');
    }
    const split = splitTextByOptions(m, id, { start: 0, end })!;
    expect(split.ids).toHaveLength(4);
    expect((split.model.elements[split.model.elements.length - 1] as ICanvasTextEl).text).toBe('D. 6');
  });

  it('转表格：不足两个选项 ⇒ null', () => {
    const m = modelWithText('只有一个 A. 选项');
    expect(optionsToTable(m, m.elements[0].id, { start: 0, end: textOf(m).length }, 'row')).toBeNull();
  });

  it('选项整串住在一个公式里（`$A. … B. …$`）⇒ 拆分 / 换行 / 两种表格都能拆成多项', () => {
    const m = modelWithText('1. 题干\n$A. \\{1\\}  B. \\{2\\}  C. \\{3\\}  D. \\{4\\}$');
    const text = textOf(m);
    const id = m.elements[0].id;
    const range = { start: text.indexOf('A.'), end: text.length };

    const split = splitTextByOptions(m, id, range)!;
    expect(split.ids).toHaveLength(4);
    const pieces = split.ids.map((cid) => (split.model.elements.find((e) => e.id === cid) as ICanvasTextEl).text);
    expect(pieces[0]).toContain('A.');
    expect(pieces[3]).toContain('D.');
    expect(textOf(split.model)).toContain('1. 题干');

    const line = lineBreakTextByOptions(m, id, range)!;
    const lineText = (line.elements[0] as ICanvasTextEl).text;
    expect(lineText.split('\n')).toHaveLength(5); // 题干一行 + 四个选项
    expect(lineText).toContain('$A.');
    expect(lineText).toContain('$D.');

    for (const direction of ['row', 'column'] as const) {
      const r = optionsToTable(m, id, range, direction)!;
      const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
      const cells = direction === 'row' ? t.grid[0]! : t.grid.map((row) => row[0]);
      expect(cells).toHaveLength(4);
      expect((cells[0]!.children[0] as ICanvasTextEl).text).toContain('A.');
      expect((cells[3]!.children[0] as ICanvasTextEl).text).toContain('D.');
    }
  });

  it('🔴 跟随题目：选项块与源框同左缘，正文列写进左缩进', () => {
    const m = modelWithText('1. 题干 A. one B. two');
    const id = m.elements[0].id;
    const src = m.elements[0] as ICanvasTextEl;
    const range = { start: textOf(m).indexOf('A.'), end: textOf(m).length };
    const base = optionBaseX(src, '1. 题干 ');
    const baseChars = (base - src.x) / textSizeOf(src);
    const r = splitTextByOptions(m, id, range, { mode: 'follow', chars: 2 })!;
    for (const childId of r.ids) {
      const piece = r.model.elements.find((e) => e.id === childId) as ICanvasTextEl;
      // **不搬 x**：拆出来的件与源框同左缘，正文列靠 indentLeft 表达 —— 否则这一行
      // 进入流式排版后会被贴回版心左缘（与「不拆分」的 paraIndent 对不上）。
      expect(piece.x).toBe(src.x);
      expect(piece.w).toBe(src.w);
      expect(piece.autoW).toBeUndefined(); // 固定宽，免得长选项冲出题干右缘
      expect(piece.indentLeft).toBeCloseTo(baseChars);
      expect(piece.optionBase).toBeCloseTo(baseChars);
      expect(piece.indent).toBeUndefined();
      expect(piece.hang).toBeUndefined();
    }
  });

  it('各档缩进落到拆分框 / 表格格内文字上（左缩进 / 首行 / 悬挂 / 按标签）', () => {
    const m = modelWithText('1. 题干 A. one B. two');
    const id = m.elements[0].id;
    const src = m.elements[0] as ICanvasTextEl;
    const range = { start: textOf(m).indexOf('A.'), end: textOf(m).length };
    const baseChars = (optionBaseX(src, '1. 题干 ') - src.x) / textSizeOf(src);
    const cases = [
      ['left', 1.5, 'indentLeft'],
      ['first', 2, 'indent'],
      ['hang', 2, 'hang'],
    ] as const;
    for (const [mode, chars, key] of cases) {
      const split = splitTextByOptions(m, id, range, { mode, chars })!;
      for (const childId of split.ids) {
        const piece = split.model.elements.find((e) => e.id === childId) as ICanvasTextEl;
        // 正文列（baseChars）永远在；这一档自己的量落在对应的那一格
        expect(piece.indentLeft).toBeCloseTo(baseChars + (key === 'indentLeft' ? chars : 0));
        if (key !== 'indentLeft') expect(piece[key]).toBe(chars);
      }
      for (const direction of ['row', 'column'] as const) {
        const r = optionsToTable(m, id, range, direction, { mode, chars })!;
        const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
        const cells = direction === 'row' ? t.grid[0]! : t.grid.map((row) => row[0]);
        // 表格格内先有「落到题干正文起点」的那一段，再叠加本档缩进
        const shift = Math.max(0, optionBaseX(src, '1. 题干 ') - optionColumnBox(m, src.page, src.x).left - TABLE_DEFAULT_PAD);
        const baseIndent = shift / textSizeOf(src);
        for (const c of cells) {
          const got = (c!.children[0] as ICanvasTextEl)[key];
          expect(got).toBe(key === 'indentLeft' ? Math.round((baseIndent + chars) * 100) / 100 : chars);
        }
      }
    }
    // 悬挂-按标签：`A.` / `B.` 的标签宽都是 1 个字（0.5 + 0.5）
    const split = splitTextByOptions(m, id, range, { mode: 'hangLabel', chars: 2 })!;
    const expected = optionLabelCharsOf('A. one', textSizeOf(src), src.ls ?? 0);
    expect((split.model.elements.find((e) => e.id === split.ids[0]) as ICanvasTextEl).hang).toBe(
      Math.max(0.5, Math.round(expected * 2) / 2),
    );
  });

  it('🔴 拆分与不拆分的选项起点一致（流式排版前后都比）', () => {
    const m = modelWithText('1. 题干\nA. one\nB. two');
    const id = m.elements[0].id;
    const range = { start: textOf(m).indexOf('A.'), end: textOf(m).length };
    const startOf = (el: ICanvasTextEl) => el.x + indentFlowOf(el).left * textSizeOf(el);

    for (const mode of ['follow', 'left', 'first', 'hang', 'hangLabel'] as const) {
      const setting = { mode, chars: 2 };
      const no = indentOptionParagraphs(m, id, setting)!;
      const noEl = no.model.elements.find((e) => e.id === id) as ICanvasTextEl;
      const noStart = noEl.x + paragraphIndentOf(noEl, 1).left * textSizeOf(noEl);

      const split = splitTextByOptions(m, id, range, setting)!;
      const piece = split.model.elements.find((e) => e.id === split.ids[0]) as ICanvasTextEl;
      expect(startOf(piece), mode).toBeCloseTo(noStart);

      // 再跑一遍流式排版：拆出来的件各自成行，若 x 被搬离源框，行落位会把它贴回版心。
      const noFlow = reflow(no.model, { hug: false }).elements.find((e) => e.id === id) as ICanvasTextEl;
      const splitFlow = reflow(split.model, { hug: false }).elements.find((e) => e.id === split.ids[0]) as ICanvasTextEl;
      expect(startOf(splitFlow), mode + ' (flow)').toBeCloseTo(
        noFlow.x + paragraphIndentOf(noFlow, 1).left * textSizeOf(noFlow),
      );
    }
  });

  it('🔴 表格：缩进落在格内文字上，表框仍两端撑满（x 不被挤歪）', () => {
    const m = modelWithText('1. 题干 A. one B. two');
    const id = m.elements[0].id;
    const src = m.elements[0] as ICanvasTextEl;
    const range = { start: textOf(m).indexOf('A.'), end: textOf(m).length };
    const base = optionBaseX(src, '1. 题干 ');
    const col = optionColumnBox(m, src.page, src.x);
    const shift = Math.max(0, base - col.left - TABLE_DEFAULT_PAD);
    for (const direction of ['row', 'column'] as const) {
      const r = optionsToTable(m, id, range, direction, { mode: 'follow', chars: 2 })!;
      const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
      const cells = direction === 'row' ? t.grid[0]! : t.grid.map((row) => row[0]);
      for (const c of cells) {
        const child = c!.children[0] as ICanvasTextEl;
        expect(child.x).toBe(TABLE_DEFAULT_PAD);
        expect(child.w).toBe(Math.max(20, Math.round(col.width / (direction === 'row' ? cells.length : 1) - TABLE_DEFAULT_PAD * 2)));
        expect(child.indentLeft).toBe(Math.round((shift / textSizeOf(src)) * 100) / 100);
      }
      expect(t.autoW).toBe('span');
      expect(t.x).toBe(src.x);
    }
  });

  it('换行：缩进写到原框的段字段上（换档会清掉上一档）', () => {
    const m = modelWithText('A. one B. two');
    const id = m.elements[0].id;
    const range = { start: 0, end: textOf(m).length };
    const next = lineBreakTextByOptions(m, id, range, { mode: 'left', chars: 2 })!;
    expect((next.elements[0] as ICanvasTextEl).indentLeft).toBe(2);

    let seeded = blankModel({ paper: 'A4', flow: true });
    seeded = addEl(seeded, newElement('text', 0, 56, 56, { w: 500, h: 21, text: 'A. one B. two', tier: 'body', indentLeft: 2 } as never));
    const seededId = seeded.elements[0].id;
    const cleared = lineBreakTextByOptions(seeded, seededId, { start: 0, end: (seeded.elements[0] as ICanvasTextEl).text.length }, { mode: 'none', chars: 2 })!;
    expect((cleared.elements[0] as ICanvasTextEl).indentLeft).toBeUndefined();
  });

  it('拆分后的选项在流里紧挨着（不被别的件插进来）', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    m = addEl(m, newElement('text', 0, 56, 56, { w: 500, h: 21, text: 'A. one B. two C. three', tier: 'body' }));
    m = addEl(m, newElement('text', 0, 56, 100, { w: 500, h: 21, text: '中间的别的件', tier: 'body' }));
    const source = m.elements[0];
    const r = splitTextByOptions(m, source.id, { start: 0, end: (source as ICanvasTextEl).text.length })!;
    const out = reflow(r.model, { hug: true });
    const seq = out.elements.filter((e) => e.page === 0).sort((a, b) => a.y - b.y || a.x - b.x);
    const at = r.ids.map((id) => seq.findIndex((e) => e.id === id));
    expect(at).toHaveLength(3);
    expect(at[1]).toBe(at[0] + 1);
    expect(at[2]).toBe(at[0] + 2);
  });

  it('垂直表格 reflow 后最后一行仍在：行数不丢、表高覆盖全部行', () => {
    const m = modelWithText('A. one B. two C. three');
    const r = optionsToTable(m, m.elements[0].id, { start: 0, end: textOf(m).length }, 'column')!;
    const out = reflow(r.model, { hug: true });
    const t = out.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
    const rows = rowHeightsOf(t);
    expect(rows).toHaveLength(3);
    expect(t.h).toBeGreaterThanOrEqual(rows.reduce((a, b) => a + b, 0));
    expect((t.grid[2]![0]!.children[0] as ICanvasTextEl).text).toBe('C. three');
  });

  it('标签写在公式里（`$A. …$`）时，最后一项 D 不丢：拆分 / 换行 / 两种表格都有 4 项', () => {
    const text = String.raw`1. 设集合 $ A = \{x \mid -2 < x < 4\} $， $ B = \{2, 3, 4, 5\} $，则 $ A \cap B = $

$A. \{2\}  $

$B. \{2, 3\}  $

$C. \{3, 4\}  $

$D. \{2, 3, 4\}$`;
    const m = modelWithText(text);
    const id = m.elements[0].id;
    const range = { start: 0, end: textOf(m).length };

    const split = splitTextByOptions(m, id, range)!;
    expect(split.ids).toHaveLength(4);
    expect(textOf(split.model)).toContain('设集合');
    expect(textOf(split.model)).not.toContain('$A.');
    expect((split.model.elements[split.model.elements.length - 1] as ICanvasTextEl).text).toContain('D.');

    const line = lineBreakTextByOptions(m, id, range)!;
    expect(textOf(line)).toContain('$D. \\{2, 3, 4\\}$');

    for (const direction of ['row', 'column'] as const) {
      const r = optionsToTable(m, id, range, direction)!;
      const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
      const cells = direction === 'row' ? t.grid[0] : t.grid.map((row) => row[0]);
      expect(cells).toHaveLength(4);
      // 第一项也必须还在（用户报过「第一项丢失」）
      expect((cells[0]!.children[0] as ICanvasTextEl).text).toContain('A.');
      expect((cells[3]!.children[0] as ICanvasTextEl).text).toContain('D.');
    }
  });

  it('选项全部转走 ⇒ 原空框消失，表格占原位', () => {
    const m = modelWithText('A. one B. two');
    const src = m.elements[0] as ICanvasTextEl;
    const r = optionsToTable(m, src.id, { start: 0, end: textOf(m).length }, 'row')!;
    expect(r.model.elements.some((e) => e.id === src.id)).toBe(false);
    const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
    expect(t).toMatchObject({ x: src.x, y: src.y });
  });

  it('原框还剩题干 ⇒ 切缝空行被清掉，表格紧跟其后', () => {
    const m = modelWithText('题干\nA. one\nB. two');
    const src = m.elements[0] as ICanvasTextEl;
    const r = optionsToTable(m, src.id, { start: 0, end: textOf(m).length }, 'row')!;
    const rest = r.model.elements.find((e) => e.id === src.id) as ICanvasTextEl;
    expect(rest.text).toBe('题干'); // 不是「题干\n」——不能留一条空行
    const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
    expect(t.y).toBe(src.y + 1);
  });

  it('转表格继承源件 order：导入文档里不会跳到页尾', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    const src = newElement('text', 0, 56, 56, { w: 500, h: 21, text: 'A. one B. two', tier: 'body', order: 5 } as never);
    const next = newElement('text', 0, 56, 100, { w: 500, h: 21, text: '下一题', tier: 'body', order: 6 } as never);
    m = addEl(addEl(m, src), next);
    const r = optionsToTable(m, src.id, { start: 0, end: (src as ICanvasTextEl).text.length }, 'row')!;
    const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
    expect(t.order).toBe(5);
    const out = reflow(r.model, { hug: true });
    const seq = out.elements.filter((e) => e.page === 0).sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
    expect(seq.findIndex((e) => e.id === t.id)).toBeLessThan(seq.findIndex((e) => e.id === next.id));
  });

  it('从 B 起手拖选 ⇒ 同一行的 A 也一起转进表格（第一项不丢）', () => {
    const m = modelWithText('题干 A. one B. two C. three');
    const text = textOf(m);
    const id = m.elements[0].id;
    const r = optionsToTable(m, id, { start: text.indexOf('B.'), end: text.length }, 'row')!;
    const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
    const cells = t.grid[0]!;
    expect(cells).toHaveLength(3);
    expect((cells[0]!.children[0] as ICanvasTextEl).text).toBe('A. one');
    expect((r.model.elements.find((e) => e.id === id) as ICanvasTextEl).text).toBe('题干 ');
  });

  it('从 A 的公式里起手 ⇒ A 仍留在表格第一格', () => {
    const m = modelWithText('题干 A. $ m \\geqslant 8 $ B. m > 8 C. m > -4');
    const text = textOf(m);
    const id = m.elements[0].id;
    // 起手落在 A 后面的公式内部（不是标签上）
    const start = text.indexOf('m \\geqslant');
    const r = optionsToTable(m, id, { start, end: text.length }, 'row')!;
    const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
    expect((t.grid[0]![0]!.children[0] as ICanvasTextEl).text).toContain('A.');
  });

  it('按选项拆分：从 B 起手也包含同一行的 A', () => {
    const m = modelWithText('题干 A. one B. two C. three');
    const text = textOf(m);
    const r = splitTextByOptions(m, m.elements[0].id, { start: text.indexOf('B.'), end: text.length })!;
    expect(r.ids).toHaveLength(3);
    expect((r.model.elements.find((e) => e.id === r.ids[0]) as ICanvasTextEl).text).toBe('A. one');
  });

  it('按选项拆分：整段都被选走 ⇒ 原框消失，第一个框占原位', () => {
    const m = modelWithText('A. one B. two');
    const src = m.elements[0] as ICanvasTextEl;
    const r = splitTextByOptions(m, src.id, { start: 0, end: textOf(m).length })!;
    expect(r.model.elements.some((e) => e.id === src.id)).toBe(false);
    const first = r.model.elements.find((e) => e.id === r.ids[0]) as ICanvasTextEl;
    expect(first).toMatchObject({ x: src.x, y: src.y });
  });
});

describe('智能识别 / 统一设置（全文）', () => {
  /** 题干 + 两个独立的选项框（「跟随题目」那一档的典型形态） */
  const separate = (leftChars: number, hangChars = 0) => {
    let m = blankModel({ paper: 'A4', flow: true });
    const q = newElement('text', 0, 56, 56, { w: 500, h: 21, text: '1. 题干', tier: 'body' });
    const base = optionBaseX(q as ICanvasTextEl, '1. 题干');
    m = addEl(m, q);
    for (const [i, text] of ['A. one', 'B. two'].entries()) {
      m = addEl(
        m,
        newElement('text', 0, base, 100 + i * 21, {
          w: 300,
          h: 21,
          text,
          tier: 'body',
          ...(leftChars ? { indentLeft: leftChars } : {}),
          ...(hangChars ? { hang: hangChars } : {}),
        } as never),
      );
    }
    return m;
  };

  it('识别独立选项框：左缩进 2 字（一致率 100%）', () => {
    const r = detectOptionIndent(separate(2));
    expect(r.groups).toBe(1);
    expect(r.options).toBe(2);
    expect(r.setting).toEqual({ mode: 'left', chars: 2 });
    expect(r.confidence).toBe(1);
    expect(r.outliers).toBe(0);
  });

  it('识别悬挂缩进：`hang` 2 字 ⇒ 推荐「悬挂缩进」', () => {
    const r = detectOptionIndent(separate(0, 2));
    expect(r.setting).toEqual({ mode: 'hang', chars: 2 });
  });

  it('识别同框选项 ⇒ 不自动改，单独报 skipped', () => {
    const r = detectOptionIndent(modelWithText('1. 题干 A. one B. two'));
    expect(r.options).toBe(0);
    expect(r.groups).toBe(0);
    expect(r.skipped).toBe(1);
  });

  it('多题文档：`2.` / `3.` 是下一题，不是上一题的选项', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    m = addEl(m, newElement('text', 0, 56, 56, { w: 520, h: 21, text: '1. 题干 A. one B. two', tier: 'body' }));
    m = addEl(m, newElement('text', 0, 56, 100, { w: 520, h: 21, text: '2. 第二题', tier: 'body' }));
    ['A. 甲', 'B. 乙', 'C. 丙', 'D. 丁'].forEach((text, i) => {
      m = addEl(m, newElement('text', 0, 98, 130 + i * 24, { w: 260, h: 21, text, tier: 'body' }));
    });
    m = addEl(m, newElement('text', 0, 56, 240, { w: 520, h: 21, text: '3. 第三题', tier: 'body' }));
    const cell = (text: string) => newCell([newElement('text', 0, TABLE_DEFAULT_PAD, TABLE_DEFAULT_PAD, { w: 200, h: 20, text } as never)]);
    m = addEl(m, newElement('table', 0, 56, 270, { w: 520, h: 40, cols: 2, grid: [[cell('A. 一'), cell('B. 二')], [cell('C. 三'), cell('D. 四')]] } as never));
    const r = detectOptionIndent(m);
    expect(r.skipped).toBe(1); // 第 1 题同框
    expect(r.groups).toBe(2); // 第 2 题的独立选项框 + 第 3 题的表格
    expect(r.options).toBe(8);
  });

  it('统一应用：把独立选项框落到题干正文 + 指定缩进（一次改完整份）', () => {
    const m = separate(0);
    const r = applyOptionIndent(m, { mode: 'left', chars: 2 });
    expect(r.groups).toBe(1);
    expect(r.options).toBe(2);
    for (const el of r.model.elements.filter((e) => e.kind === 'text' && e.id !== m.elements[0]!.id)) {
      expect((el as ICanvasTextEl).indentLeft).toBe(2);
      expect((el as ICanvasTextEl).indent).toBeUndefined();
      expect((el as ICanvasTextEl).hang).toBeUndefined();
    }
  });

  it('统一应用：选项框的 x 已经带着缩进 ⇒ 移到题干正文 + 只保留一档，不双倍', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    const q = newElement('text', 0, 56, 56, { w: 500, h: 21, text: '1. 题干', tier: 'body' });
    const base = optionBaseX(q as ICanvasTextEl, '1. 题干');
    m = addEl(m, q);
    for (const [i, text] of ['A. one', 'B. two'].entries()) {
      m = addEl(m, newElement('text', 0, base + 28, 100 + i * 21, { w: 300, h: 21, text, tier: 'body' } as never));
    }
    const applied = applyOptionIndent(m, { mode: 'left', chars: 2 });
    for (const el of applied.model.elements.slice(1)) {
      expect((el as ICanvasTextEl).x).toBe(base); // 框回到题干正文
      expect((el as ICanvasTextEl).indentLeft).toBe(2); // 只有这一档缩进
    }
  });

  it('拆分同框并统一：同框组先拆成独立框，已有独立框不重复缩进', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    m = addEl(m, newElement('text', 0, 56, 56, { w: 500, h: 21, text: '1. 题干 A. one B. two', tier: 'body' }));
    const q2 = newElement('text', 0, 56, 120, { w: 500, h: 21, text: '2. 第二题', tier: 'body' });
    const base2 = optionBaseX(q2 as ICanvasTextEl, '2. 第二题');
    m = addEl(m, q2);
    for (const [i, text] of ['A. 甲', 'B. 乙'].entries()) {
      m = addEl(m, newElement('text', 0, base2 + 28, 150 + i * 24, { w: 260, h: 21, text, tier: 'body' } as never));
    }
    const r = applyOptionIndent(m, { mode: 'left', chars: 2 }, { splitSkipped: true });
    expect(r.splitGroups).toBe(1);
    expect(r.splitOptions).toBe(2);
    expect(r.groups).toBe(1);
    expect(r.options).toBe(2);
    // 第 1 题只留下题干，拆出来的两个框落到题干正文 + 左缩进 2
    const q1 = r.model.elements.find((e) => e.kind === 'text' && e.text.includes('1. 题干')) as ICanvasTextEl;
    expect(q1.text.trim()).toBe('1. 题干');
    const pieces = r.model.elements.filter((e) => e.kind === 'text' && (e.text === 'A. one' || e.text === 'B. two')) as ICanvasTextEl[];
    expect(pieces).toHaveLength(2);
    const baseChars = (optionBaseX(q1, '1. 题干 ') - q1.x) / textSizeOf(q1);
    for (const p of pieces) {
      expect(p.x).toBe(q1.x); // 与源框同左缘，流式排版才不会把这一行贴回版心
      expect(p.indentLeft).toBeCloseTo(baseChars + 2);
    }
    // 第 2 题：框回到正文起点，只留一档缩进
    for (const el of r.model.elements.filter((e) => e.kind === 'text' && (e.text === 'A. 甲' || e.text === 'B. 乙')) as ICanvasTextEl[]) {
      expect(el.x).toBe(base2);
      expect(el.indentLeft).toBe(2);
    }
  });

  it('识别表格里的选项：按格内偏移量出来，并能统一改写', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    const q = newElement('text', 0, 56, 56, { w: 500, h: 21, text: '1. 题干', tier: 'body' });
    const base = optionBaseX(q as ICanvasTextEl, '1. 题干');
    const col = optionColumnBox(m, 0, 56);
    const shift = Math.max(0, base - col.left - TABLE_DEFAULT_PAD);
    const cell = (text: string) =>
      newCell([newElement('text', 0, TABLE_DEFAULT_PAD + shift, TABLE_DEFAULT_PAD, { w: 200, h: 20, text } as never)]);
    m = addEl(m, q);
    m = addEl(m, newElement('table', 0, col.left, 100, { w: col.width, h: 40, cols: 2, grid: [[cell('A. one'), cell('B. two')]] } as never));
    const r = detectOptionIndent(m);
    expect(r.groups).toBe(1);
    expect(r.options).toBe(2);
    // 表格内容已经落在题干正文起点 ⇒ 推荐「跟随题目」
    expect(r.setting.mode).toBe('follow');
    const applied = applyOptionIndent(m, { mode: 'follow', chars: 0 });
    const t = applied.model.elements.find((e) => e.kind === 'table') as ICanvasTableEl;
    for (const c of t.grid[0]!) {
      const child = c!.children[0] as ICanvasTextEl;
      expect(child.x).toBe(TABLE_DEFAULT_PAD);
      expect(child.indentLeft).toBe(Math.round((shift / 14) * 100) / 100);
    }
  });

  it('表格内容还在栏左缘（没对齐题干正文）⇒ 推荐跟随题目，应用后推回正文起点', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    const q = newElement('text', 0, 56, 56, { w: 500, h: 21, text: '1. 题干', tier: 'body' });
    const base = optionBaseX(q as ICanvasTextEl, '1. 题干');
    const col = optionColumnBox(m, 0, 56);
    const cell = (text: string) =>
      newCell([newElement('text', 0, TABLE_DEFAULT_PAD, TABLE_DEFAULT_PAD, { w: 200, h: 20, text } as never)]);
    m = addEl(m, q);
    m = addEl(m, newElement('table', 0, col.left, 100, { w: col.width, h: 40, cols: 1, grid: [[cell('A. one')], [cell('B. two')]] } as never));
    const r = detectOptionIndent(m);
    expect(r.setting.mode).toBe('follow');
    const applied = applyOptionIndent(m, { mode: 'follow', chars: 0 });
    const t = applied.model.elements.find((e) => e.kind === 'table') as ICanvasTableEl;
    const expected = Math.round(((base - col.left - TABLE_DEFAULT_PAD) / 14) * 100) / 100;
    for (const row of t.grid) expect((row[0]!.children[0] as ICanvasTextEl).indentLeft).toBe(expected);
  });
});

describe('逐段缩进（不拆框，只缩选项行）', () => {
  const m = modelWithText('1. 题干\nA. one\nB. two');
  const src = m.elements[0] as ICanvasTextEl;
  const base = (optionBaseX(src, '1. 题干\n') - src.x) / textSizeOf(src);

  it('左缩进：只写选项所在的两段，题干段不动', () => {
    const r = indentOptionParagraphs(m, src.id, { mode: 'left', chars: 2 })!;
    expect(r.count).toBe(2);
    const el = r.model.elements[0] as ICanvasTextEl;
    expect(el.paraIndent?.[0]).toBeUndefined();
    expect(el.paraIndent?.[1]?.left).toBeCloseTo(base + 2);
    expect(el.paraIndent?.[2]?.left).toBeCloseTo(base + 2);
    expect(el.paraIndent?.[1]?.first).toBe(0);
  });

  it('悬挂 / 首行：写进段覆盖的 left + first', () => {
    const hang = indentOptionParagraphs(m, src.id, { mode: 'hang', chars: 2 })!;
    const hel = hang.model.elements[0] as ICanvasTextEl;
    expect(hel.paraIndent?.[1]?.left).toBeCloseTo(base + 2);
    expect(hel.paraIndent?.[1]?.first).toBe(-2);

    const first = indentOptionParagraphs(m, src.id, { mode: 'first', chars: 2 })!;
    const fel = first.model.elements[0] as ICanvasTextEl;
    expect(fel.paraIndent?.[1]?.left).toBeCloseTo(base);
    expect(fel.paraIndent?.[1]?.first).toBe(2);
  });

  it('不缩进：删掉之前的逐段覆盖，恢复原框位置', () => {
    const left = indentOptionParagraphs(m, src.id, { mode: 'left', chars: 2 })!;
    const back = indentOptionParagraphs(left.model, src.id, { mode: 'none', chars: 2 })!;
    const el = back.model.elements[0] as ICanvasTextEl;
    expect(el.paraIndent).toBeUndefined();
    expect(back.count).toBe(2);
  });

  it('框里只有选项：第 0 段就是第一条选项，也能逐段缩进', () => {
    const only = modelWithText('A. one\nB. two');
    const r = indentOptionParagraphs(only, only.elements[0].id, { mode: 'left', chars: 2 })!;
    expect(r.count).toBe(2);
    const el = r.model.elements[0] as ICanvasTextEl;
    expect(el.paraIndent?.[0]?.left).toBeCloseTo(2);
    expect(el.paraIndent?.[1]?.left).toBeCloseTo(2);
  });

  it('只有选项时缩进基准是框左缘：旧 indentLeft 不再叠加', () => {
    const only = modelWithText('A. one\nB. two');
    const moved = {
      ...only,
      elements: only.elements.map((e) => ({ ...e, indentLeft: 3 })),
    } as typeof only;
    const r = indentOptionParagraphs(moved, only.elements[0].id, { mode: 'left', chars: 2 })!;
    const el = r.model.elements[0] as ICanvasTextEl;
    expect(el.paraIndent?.[0]?.left).toBe(2);
    expect(el.paraIndent?.[1]?.left).toBe(2);
  });

  it('只有选项 + 上方题目：选项缩进 0.5 落在题干正文列 + 0.5', () => {
    let model = blankModel({ paper: 'A4', flow: true });
    model = addEl(model, newElement('text', 0, 56, 56, { w: 500, h: 21, text: '1. 题干', tier: 'body' }));
    model = addEl(model, newElement('text', 0, 56, 100, { w: 500, h: 42, text: 'A. one\nB. two', tier: 'body' }));
    const q = model.elements[0] as ICanvasTextEl;
    const opt = model.elements[1] as ICanvasTextEl;
    const base = (optionBaseX(q, '1. 题干') - q.x) / textSizeOf(q);
    const r = indentOptionParagraphs(model, opt.id, { mode: 'left', chars: 0.5 })!;
    const el = r.model.elements[1] as ICanvasTextEl;
    expect(el.paraIndent?.[0]?.left).toBeCloseTo(base + 0.5);
    expect(el.paraIndent?.[1]?.left).toBeCloseTo(base + 0.5);
  });

  it('选项和题干在同一行 ⇒ null（逐段分不开，要走拆分）', () => {
    const inline = modelWithText('1. 题干 A. one B. two');
    expect(indentOptionParagraphs(inline, inline.elements[0].id, { mode: 'left', chars: 2 })).toBeNull();
  });
});

describe('多选元件转表格', () => {
  const build = () => {
    let m = blankModel({ paper: 'A4', flow: true });
    m = addEl(m, newElement('text', 0, 56, 56, { w: 200, h: 21, text: 'A. one' }));
    m = addEl(m, newElement('text', 0, 56, 84, { w: 200, h: 21, text: 'B. two' }));
    m = addEl(m, newElement('text', 0, 56, 112, { w: 200, h: 21, text: 'C. three' }));
    return m;
  };

  it('水平：一行多格，按文档顺序，原三件被移除', () => {
    const m = build();
    const r = selectionToTable(m, m.elements.map((e) => e.id), 'row')!;
    expect(r.model.elements.filter((e) => e.kind === 'text')).toHaveLength(0);
    const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
    expect(t.cols).toBe(3);
    expect(t.grid).toHaveLength(1);
    expect(t.grid[0]!.map((c) => (c!.children[0] as ICanvasTextEl).text)).toEqual(['A. one', 'B. two', 'C. three']);
    expect(t.autoW).toBe('span');
    expect(t.border).toBeUndefined();
  });

  it('垂直：一列多行', () => {
    const m = build();
    const r = selectionToTable(m, m.elements.map((e) => e.id), 'column')!;
    const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
    expect(t.cols).toBe(1);
    expect(t.grid.map((row) => (row[0]!.children[0] as ICanvasTextEl).text)).toEqual(['A. one', 'B. two', 'C. three']);
  });

  it('第一件的缩进算进表位置：第一格的字仍落在原来的正文列', () => {
    const m = build();
    const first = m.elements[0] as ICanvasTextEl;
    const withIndent = { ...m, elements: m.elements.map((e, i) => (i === 0 ? { ...e, indentLeft: 1.5 } : e)) };
    const pad = TABLE_DEFAULT_PAD;
    const expectedX = Math.max(56, first.x + 1.5 * textSizeOf(first) - pad);
    const r = selectionToTable(withIndent, withIndent.elements.map((e) => e.id), 'column')!;
    const t = r.model.elements.find((e) => e.id === r.tableId) as ICanvasTableEl;
    expect(t.x).toBe(Math.round(expectedX));
    const child = t.grid[0]![0]!.children[0] as ICanvasTextEl;
    expect(t.x + pad + indentFlowOf(child).left * textSizeOf(child)).toBeCloseTo(first.x + 1.5 * textSizeOf(first));
  });

  it('少于两件 / 含表格 ⇒ null', () => {
    const m = build();
    expect(selectionToTable(m, [m.elements[0].id], 'row')).toBeNull();
    let withTable = blankModel({ paper: 'A4', flow: true });
    withTable = addEl(withTable, newElement('table', 0, 56, 56, { cols: 1, rows: 1 }));
    withTable = addEl(withTable, newElement('text', 0, 56, 100, { w: 100, h: 21, text: 'A. one' }));
    expect(selectionToTable(withTable, withTable.elements.map((e) => e.id), 'row')).toBeNull();
  });
});

describe('表格统一缩进', () => {
  const build = () => {
    let m = blankModel({ paper: 'A4', flow: true });
    const a = newElement('text', 0, 7, 7, { w: 100, h: 21, text: 'A. 甲', indentLeft: 5, paraIndent: { 0: { left: 3 } } } as never);
    const b = newElement('text', 0, 7, 7, { w: 100, h: 21, text: 'B. 乙', hang: 2 } as never);
    const t = newElement('table', 0, 100, 50, {
      w: 300, h: 40, cols: 2,
      grid: [[{ children: [a] } as never, { children: [b] } as never]],
      border: undefined,
    } as never);
    m = addEl(m, t);
    return { m, tableId: t.id };
  };

  it('左缩进：每个文字格都写同一档，逐段覆盖被清掉', () => {
    const { m, tableId } = build();
    const r = indentTableCells(m, tableId, { mode: 'left', chars: 2 })!;
    expect(r.count).toBe(2);
    const t = r.model.elements.find((e) => e.id === tableId) as ICanvasTableEl;
    for (const c of t.grid[0]!) {
      const k = c!.children[0] as ICanvasTextEl;
      expect(k.indentLeft).toBe(2);
      expect(k.indent).toBeUndefined();
      expect(k.hang).toBeUndefined();
      expect(k.paraIndent).toBeUndefined();
    }
  });

  it('跟随题目：清掉所有缩进，回到格内默认位置', () => {
    const { m, tableId } = build();
    const r = indentTableCells(m, tableId, { mode: 'follow', chars: 2 })!;
    const t = r.model.elements.find((e) => e.id === tableId) as ICanvasTableEl;
    for (const c of t.grid[0]!) {
      const k = c!.children[0] as ICanvasTextEl;
      expect(k.indentLeft).toBeUndefined();
      expect(k.indent).toBeUndefined();
      expect(k.hang).toBeUndefined();
      expect(k.paraIndent).toBeUndefined();
    }
  });

  it('表格上方有题目：统一缩进 0.5 也落在题干正文列 + 0.5', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    m = addEl(m, newElement('text', 0, 56, 20, { w: 500, h: 21, text: '1. 题干', tier: 'body' }));
    const q = m.elements[0] as ICanvasTextEl;
    const a = newElement('text', 0, 7, 7, { w: 100, h: 21, text: 'A. 甲' } as never);
    const t = newElement('table', 0, 56, 80, { w: 300, h: 40, cols: 1, grid: [[{ children: [a] } as never]], border: undefined } as never);
    m = addEl(m, t);
    const base = (optionBaseX(q, '1. 题干') - (t.x + a.x)) / textSizeOf(q);
    const r = indentTableCells(m, t.id, { mode: 'left', chars: 0.5 })!;
    const got = (r.model.elements.find((e) => e.id === t.id) as ICanvasTableEl).grid[0]![0]!.children[0] as ICanvasTextEl;
    expect(got.indentLeft).toBeCloseTo(base + 0.5);
    expect(got.optionBase).toBeCloseTo(base);
  });

  it('表里没有文字 ⇒ null', () => {
    let m = blankModel({ paper: 'A4', flow: true });
    const t = newElement('table', 0, 100, 50, { w: 100, h: 40, cols: 1, rows: 1 });
    m = addEl(m, t);
    expect(indentTableCells(m, t.id, { mode: 'left', chars: 2 })).toBeNull();
  });
});
