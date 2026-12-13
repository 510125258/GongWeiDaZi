import { describe, expect, it } from 'vitest';
import { alignFormulaAtEquals } from './i-canvas-formula-align';

describe('公式按等号对齐（2026-10-19 试卷各种对齐）', () => {
  it('多行公式：每行第一个等号变成 & =，外面包 aligned', () => {
    expect(alignFormulaAtEquals('a = b \\\\ c = d')).toBe('\\begin{aligned}a &= b \\\\ c &= d\\end{aligned}');
  });

  it('比较运算符 / 转义等号不算对齐点', () => {
    expect(alignFormulaAtEquals('a \\\\ b')).toBeNull(); // 没有等号
    expect(alignFormulaAtEquals('a \\ge b \\\\ c \\le d')).toBeNull(); // 没有裸等号
    expect(alignFormulaAtEquals('x = 1 \\\\ y \\ne 2')).toBe('\\begin{aligned}x &= 1 \\\\ y \\ne 2\\end{aligned}');
  });

  it('已经是 aligned / 只有一行 ⇒ null（不重复套）', () => {
    expect(alignFormulaAtEquals('\\begin{aligned}a &= b\\end{aligned}')).toBeNull();
    expect(alignFormulaAtEquals('a = b')).toBeNull();
  });
});
