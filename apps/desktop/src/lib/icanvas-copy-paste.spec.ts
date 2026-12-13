import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** 🔴 **粘贴那一支必须排在「没选中就早退」之前**（用户口径 2026-10-16：「选中元件复制后取消选择后，
 *  再粘贴没有反应」）。
 *
 *  病根：编辑器的键盘链里有一条 `if (!selected.length) return;`（原本给 Delete 用），而 `Ctrl+V`
 *  那一支当初插在它**后面** ⇒ **一取消选择，粘贴就再也走不到** ✗。复制需要选中、粘贴**不需要**
 *  （剪贴板住在模块级 `clipBoard`，与选中无关）。
 *
 *  ⚠️ 与 `report-edit-view.spec.ts` 那一族同款：ick 编辑器没有组件测试基建 ⇒ **读源码钉次序**。 */
describe('ick 键盘：粘贴不依赖选中', () => {
  const src = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

  it('🔴 `Ctrl+V` 那一支出现在 `if (!selected.length) return;` **之前**', () => {
    const iV = src.indexOf("e.key.toLowerCase() === 'v'");
    const iGuard = src.indexOf('if (!selected.length) return;');
    expect(iV, '找不到粘贴那一支').toBeGreaterThan(-1);
    expect(iGuard, '找不到「没选中就早退」那条').toBeGreaterThan(-1);
    expect(iV, '粘贴那一支被排到了早退之后 ⇒ 取消选择后粘贴会没反应').toBeLessThan(iGuard);
  });

  it('复制与删除**仍要**选中（它们排在早退之后）', () => {
    const iC = src.indexOf("e.key.toLowerCase() === 'c'");
    const iDel = src.indexOf("e.key === 'Delete'");
    const iGuard = src.indexOf('if (!selected.length) return;');
    expect(iC).toBeGreaterThan(iGuard);
    expect(iDel).toBeGreaterThan(iGuard);
  });

  it('剪贴板是**模块级**的（换页重挂也还在 —— 真机反馈过一次「跨页无法粘贴」）', () => {
    expect(src).toContain('let clipBoard: ICanvasEl[] = [];');
    expect(src).not.toContain('clipRef');
  });
});
