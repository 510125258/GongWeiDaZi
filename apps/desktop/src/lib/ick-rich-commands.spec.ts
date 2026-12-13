/** **右栏改格式的那条线**（第一百二十二轮，2026-10-13）—— 用户口径原话：
 *
 *  > 文本编辑态设置的内容还欠缺，而且颜色设置不生效，修复问题并添加能力，
 *  > 另外能不能在文本上方或下方添加点？
 *
 *  这一份盯的是**那个 bug**（「颜色设置不生效」）：`lib/i-canvas-rich-tools.ts` 把右栏
 *  所有「对选中文字下命令」的入口收进一只 `richApply`，由它兜住选区。
 *  这一族坏起来**一句话都不报**（屏幕上只是「点了没反应」）：
 *
 *   · 谁在右栏里自己拼一句 `richEditor()?.chain().focus()…` ⇒ 那一条路又回到老 bug：
 *     点下去 contenteditable 先失焦、焦点回来时 ProseMirror 手上是**塌成一点**的那份选区
 *     ⇒ `setColor` 只写进 `storedMarks`（「接下来打的字是这个颜色」），
 *     **已有的字、模型、画布三处一个字都不变**；
 *   · `remember()` 要是把**空**选区也记下来 ⇒ 记忆当场被光标位置盖掉，`richApply` 还原出来的
 *     是一个点 —— **只记非空**这一条就是这个解药的全部；
 *   · `detach()` 忘了清 `lastSel` ⇒ 那个数字是**上一份文档**的坐标，换一件之后落在不相干的地方
 *     （轻则改错字，重则越界 —— 它是要喂给 `TextSelection.create` 的）；
 *   · `chain().focus()` 要是写在 `setTextSelection` **后面** ⇒ 焦点回来的那一刻 ProseMirror
 *     按它自己那份塌掉的选区把 DOM 选区重画一遍，刚设的选区当场被冲掉（**顺序是承重的**）。
 *
 *  ⚠️ 与 `ick-panel-structure.spec.ts` 同一族的两条纪律：**锚点一律取语法结构**、
 *  **说话前先把注释剔掉** —— 这个文件的散文正好在讲这些事（那句已经被删掉的
 *  `richEditor()?.chain()` 就写在第 1281 行的注释里），不剔就是自己给自己作证。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** 剥掉块注释与行注释：只用来判「代码里还有没有这一句」。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

const rawSections = read('../components/ICanvasEditSections.tsx');
const sections = strip(rawSections);
const tools = strip(read('./i-canvas-rich-tools.ts'));

/** 从 `from` 切到 `to`（`to` 不写就是切到文件尾）。**切不到就给空串** ——
 *  空串过不了任何 `toContain`，所以「锚点写错」当场报红，不会静默变成一条空断言。 */
const sliceOf = (from: string, to: string, src = sections) => {
  const a = src.indexOf(from);
  if (a < 0) return '';
  const b = src.indexOf(to, a);
  return src.slice(a, b < 0 ? src.length : b);
};

describe('🔴 右栏改格式的唯一入口 `richApply` —— 用户口径 2026-10-13「颜色设置不生效」', () => {
  it('右栏里一个裸 `chain()` 都不许有（下命令全部经 `richApply`）', () => {
    // 阴性对照先立着：同一条正则打到 `richApply` 自己身上**必须命中**
    // （它本体就是 `ed.chain()…`）—— 证明这不是一条永远为真的空正则。
    expect(tools).toMatch(/\.chain\s*\(/);
    expect(sections).not.toMatch(/\.chain\s*\(/);
    // 而**没剥注释**的那一份里它还在（第 1281 行那句「从前这里有一只 …」）——
    // 也就是说上面那条不是「文件里恰好没这几个字」，是**剥掉注释之后**才没有的。
    expect(rawSections).toMatch(/\.chain\s*\(/);
  });

  it('右栏也不许自己去取编辑器实例（`richEditor()` 只在 rich-tools 里出现）', () => {
    expect(tools).toContain('export const richEditor');
    expect(sections).not.toContain('richEditor');
  });

  it('三样都按**选中的字**：颜色 / 背景色 / 着重号 三条都走 `richApply`', () => {
    // 「改回默认」走的是**删空那一格样式**（`unsetColor` / `unsetBackgroundColor`），
    // 不是写一个「等于默认」的死值 —— 与「清除用删空字段」同一条口径。
    expect(sections).toContain("richApply((c) => (k ? c.setColor(k) : c.unsetColor()))");
    expect(sections).toContain("richApply((c) => (k ? c.setBackgroundColor(k) : c.unsetBackgroundColor()))");
    expect(sections).toContain(
      "richApply((c) => (v ? c.setMark('textStyle', { emph: v }) : c.setMark('textStyle', { emph: null }).removeEmptyTextStyle()))",
    );
  });

  it('着重号那一格留着**「无」那一档**（撤掉一格要留回路）', () => {
    const row = sliceOf("icanvas.props.text.emph'", '</FormRow>');
    expect(row).toContain("value: 'none'");
    // 第一百三十六轮：这一格从「位置」（上方 / 下方）换成「形状」（点 / 圈 / 逗号）——
    // 位置由形状定（点→字下、圈与逗号→字上），Word 的能力就那三种、且形状与位置绑死
    expect(row).toContain("value: 'dot'");
    expect(row).toContain("value: 'circle'");
    expect(row).toContain("value: 'sesame'"); // 值用 CSS 的 `sesame`（`comma` 不是合法关键字），标签仍是「逗号」
    expect(row).toContain("v === 'none' ? null :");
  });

  it('上标 / 下标**互斥**：先摘另一档再挂这一档（不能只 `toggleMark`）', () => {
    const fn = sliceOf('const setRaise', 'const setEmph');
    expect(fn).toContain("richApply((c) => (on ? c.unsetMark(mine) : c.unsetMark(other).setMark(mine)));");
    // 已经在这一档上 ⇒ 按一下取消（回正常字），与 B/I/U/S 四颗同一个手感
    expect(fn).toContain('const on = which ===');
  });

  it('选区记忆**只在非空时**更新 —— 这一条就是那个 bug 的解药', () => {
    const fn = sliceOf('function remember', 'function sync', tools);
    expect(fn).toContain('if (from !== to) lastSel = { from, to };');
    // 阴性对照：把「空」也记下来的写法（`lastSel = { from, to }` 不带条件）必须不在这儿
    expect(fn).not.toMatch(/\n\s*lastSel = \{ from, to \};/);
  });

  it('`detach()` 里必须把 `lastSel` 清掉（那是**上一份文档**的坐标）', () => {
    const fn = sliceOf('function detach', 'function blockRange', tools);
    expect(fn).toContain('lastSel = null;');
    // 认**实例**：先挂后摘的次序乱掉时（React 严格模式双跑）不许把新挂那份的监听一起摘掉
    // ⚠️ 这一句在 `unmountRich` 里、不在 `detach` 里（摘的人负责认实例，清的人负责清干净）
    const un = sliceOf('export function unmountRich', 'function detach', tools);
    expect(un).toContain('if (editor !== ed) return;');
    expect(un).toContain('detach();');
    // `mountRich` 进门先 `detach()` ⇒ 新编辑器绝不继承上一份的记忆
    const mount = sliceOf('export function mountRich', 'export function unmountRich', tools);
    expect(mount).toContain('detach();');
  });

  it('`lastSel` 只能由 `richApply` 兜底整块时读一次 —— 没记忆就整块（`blockRange`）', () => {
    const fn = sliceOf('export function richApply', 'export const richEditor', tools);
    expect(fn).toContain('const range = lastSel ?? blockRange(ed);');
    // 🔴 **`focus()` 必须在 `setTextSelection` 前面**（反了会被 ProseMirror 重画 DOM 选区冲掉）
    expect(fn).toContain('run(ed.chain().focus().setTextSelection(range)).run();');
    expect(fn).not.toContain('setTextSelection(range).focus()');
  });

  it('每次事务**先记选区、再算快照**（只订阅 `selectionUpdate` 的话亮灯不跟）', () => {
    const fn = sliceOf('function onTx', 'export function mountRich', tools);
    expect(fn).toContain('remember();');
    expect(fn).toContain('sync();');
    expect(fn.indexOf('remember();')).toBeLessThan(fn.indexOf('sync();'));
    // 订阅的是 `transaction`（选区变化与打字都在事务里），不是 `selectionUpdate`
    const mount = sliceOf('export function mountRich', 'export function unmountRich', tools);
    expect(mount).toContain("ed.on('transaction', onTx);");
  });

  it('「现在开着什么」这一份快照是**逐字段比**过的（不是性能优化，是 React 的规矩）', () => {
    const fn = sliceOf('function same', 'function remember', tools);
    // 三样新增的都要在里面，否则「点了着重号但亮灯不跟」 / 无限重渲染
    for (const k of ['color', 'bg', 'emph', 'sup', 'sub']) expect(fn).toContain(`a.${k} === b.${k}`);
    const sync = sliceOf('function sync', 'function onTx', tools);
    expect(sync).toContain('if (same(next, state)) return;');
  });
});
