/** **整件的行内格式**（选中文本框那一档）—— 2026-10-17 用户口径：
 *  「文字样式也要有，就是双击进入编辑的全要在选中文本框时有，一个设置全局，一个设置局部」。
 *
 *  这里钉纯函数：整件读状态 / 整件开↔关 / 颜色 / 背景 / 着重号，以及**公式与换行不许丢**。
 *  组件那一半（编辑态走选区、选中态走整件）在 `ICanvasTextBlocks`，靠源码断言守接线。
 */
import { describe, expect, it } from 'vitest';
import {
  docxRunsOf,
  plainOf,
  wholeBgOf,
  wholeColorOf,
  wholeEmphOf,
  wholeMarkOn,
  toggleWholeMark,
  withWholeBg,
  withWholeColor,
  withWholeEmph,
} from './i-canvas-rich';

describe('标签格式：整件读 / 整件切', () => {
  it('整件都带 / 部分带 / 都没带', () => {
    expect(wholeMarkOn('<b>甲乙</b>', 'bold')).toBe(true);
    expect(wholeMarkOn('<b>甲</b>乙', 'bold')).toBe(false);
    expect(wholeMarkOn('甲乙', 'bold')).toBe(false);
    expect(wholeMarkOn('', 'bold')).toBe(false);
  });

  it('打开 ⇒ 每一段都带上；再切一次 ⇒ 全摘掉（文字一个都不少）', () => {
    const src = '甲<b>乙</b>丙';
    const on = toggleWholeMark(src, 'bold');
    expect(wholeMarkOn(on, 'bold')).toBe(true);
    expect(plainOf(on)).toBe('甲乙丙');
    const off = toggleWholeMark(on, 'bold');
    expect(wholeMarkOn(off, 'bold')).toBe(false);
    expect(plainOf(off)).toBe('甲乙丙');
  });

  it('四格各自独立（开粗体不动斜体）', () => {
    const src = '<i>甲乙</i>';
    const on = toggleWholeMark(src, 'bold');
    expect(wholeMarkOn(on, 'italic')).toBe(true);
    expect(wholeMarkOn(on, 'bold')).toBe(true);
  });

  it('🔴 上下标互斥：开一个就把另一个摘掉', () => {
    const sup = toggleWholeMark('甲乙', 'sup');
    expect(wholeMarkOn(sup, 'sup')).toBe(true);
    const sub = toggleWholeMark(sup, 'sub');
    expect(wholeMarkOn(sub, 'sub')).toBe(true);
    expect(wholeMarkOn(sub, 'sup')).toBe(false);
  });

  it('🔴 公式与换行原样保留', () => {
    const src = '甲 $x^2$ 乙\n丙';
    const out = toggleWholeMark(src, 'bold');
    expect(plainOf(out)).toBe(plainOf(src));
    expect(out).toContain('$x^2$');
    expect(out).toContain('\n');
  });
});

describe('颜色 / 背景 / 着重号：整件读 / 整件写', () => {
  it('颜色：一致才读得出来，混杂 / 没设读成空', () => {
    expect(wholeColorOf('<span style="color:#ff0000">甲乙</span>')).toBe('#ff0000');
    expect(wholeColorOf('<span style="color:#ff0000">甲</span>乙')).toBe('');
    expect(wholeColorOf('甲乙')).toBe('');
  });

  it('颜色：整件设 / 整件清（清了不留死样式）', () => {
    const red = withWholeColor('甲<b>乙</b>', '#ff0000');
    expect(wholeColorOf(red)).toBe('#ff0000');
    // 原有格式不动：乙那一段仍然粗（整件不是全粗 —— `wholeMarkOn` 本来就该是 false）
    expect(docxRunsOf(red).some((r) => 'text' in r && r.bold && r.text.includes('乙'))).toBe(true);
    expect(plainOf(red)).toBe('甲乙');
    const cleared = withWholeColor(red, '');
    expect(wholeColorOf(cleared)).toBe('');
    expect(cleared).not.toContain('color:#ff0000');
  });

  it('背景色同理', () => {
    const yellow = withWholeBg('甲乙', '#ffff00');
    expect(wholeBgOf(yellow)).toBe('#ffff00');
    expect(wholeBgOf(withWholeBg(yellow, ''))).toBe('');
  });

  it('着重号同理（形状三档；混杂读 null）', () => {
    expect(wholeEmphOf(withWholeEmph('甲乙', 'dot'))).toBe('dot');
    expect(wholeEmphOf(withWholeEmph('甲乙', 'circle'))).toBe('circle');
    expect(wholeEmphOf(withWholeEmph('甲乙', null))).toBe(null);
    expect(wholeEmphOf('<span style="text-emphasis:dot">甲</span>乙')).toBe(null);
  });
});
