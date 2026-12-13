/** **点表格外框选整张表**的判据（2026-10-17 用户：「表格里填满了内容就无法选中表格本身」）。
 *
 *  两半：
 *  ① 纯几何：`onRectEdge` —— 点在矩形**内侧的边缘带**里才算（外面不算，中心不算）；
 *  ② 接线：`ICanvasEditor` 的 pointerdown 里那一段必须排在**选中框下钻之后**（最后写赢），
 *     并且在把手 / 行·列热条上让路 —— 这两条错了的症状都是「点了没反应」或「拖尺寸变成选表」，
 *     真机上很难一眼看出来，所以按仓里既有写法读源码守形状。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { onRectEdge } from './i-canvas-hit';

const R = { left: 100, top: 200, right: 500, bottom: 400 };

describe('onRectEdge：只认「矩形里面、贴着某条边」', () => {
  it('矩形中心 / 离边超过带子 ⇒ 不算（那里该选内容）', () => {
    expect(onRectEdge(300, 300, R)).toBe(false);
    expect(onRectEdge(150, 300, R)).toBe(false); // 离左边 50
    expect(onRectEdge(300, 250, R)).toBe(false); // 离上边 50
  });

  it('四条边各有 6px 带子（含带子边界那一像素）', () => {
    expect(onRectEdge(106, 300, R)).toBe(true); // 左
    expect(onRectEdge(494, 300, R)).toBe(true); // 右
    expect(onRectEdge(300, 206, R)).toBe(true); // 上
    expect(onRectEdge(300, 394, R)).toBe(true); // 下
    expect(onRectEdge(100, 300, R)).toBe(true); // 正好压在线 上
    expect(onRectEdge(500, 400, R)).toBe(true); // 右下角（两条边都满足）
  });

  it('带子宽度可调（真机上只有 6 一个数，单测钉住语义）', () => {
    expect(onRectEdge(110, 300, R, 10)).toBe(true);
    expect(onRectEdge(110, 300, R, 6)).toBe(false);
  });

  it('矩形**外面**一律不算（哪怕贴着框）—— 那是点空白，该取消选中', () => {
    expect(onRectEdge(99, 300, R)).toBe(false);
    expect(onRectEdge(501, 300, R)).toBe(false);
    expect(onRectEdge(300, 199, R)).toBe(false);
    expect(onRectEdge(300, 401, R)).toBe(false);
  });
});

describe('接线：ICanvasEditor 里那一段', () => {
  const src = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const at = src.indexOf('if (!handleEl && !t.closest(');

  it('切片切得出来（端点落空了下面全是假绿）', () => {
    expect(at).toBeGreaterThan(0);
    const under = src.indexOf('elEl?.classList.contains(\'ice-sel\')');
    expect(under).toBeGreaterThan(0);
    // 必须排在「从选中框下钻」之后：最后写赢，否则点框边会被下钻改成子件
    expect(at).toBeGreaterThan(under);
  });

  it('让路给把手与行·列热条；只认栈里最上面那张表（嵌套时选最里层）', () => {
    const blk = src.slice(at, src.indexOf('\n      }\n', at));
    expect(blk).toContain("[data-colhand],[data-rowhand]");
    expect(blk).toContain("dataset.elKind !== 'table'");
    expect(blk).toContain('onRectEdge(');
    expect(blk).toContain('break;');
  });
});
