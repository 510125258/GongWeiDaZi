/**
 * 就地富文本那一层（`CanvasRichField`）与**右栏**之间的那根线。
 *
 * ## 为什么要有它
 *
 * 从前那排工具（B/I/U/S、颜色、插入公式）画在**画布上**
 * （`CanvasRichField` 里的 `.ice-rf-tools`）—— 编辑器与工具住同一个组件，状态与命令都是现成的，
 * 不需要任何线。用户口径 2026-10-10：「右侧全换成 tiptap 的编辑工具，画布中只保留点开公式编辑的
 * 小窗，其余全部移到配置项中」—— 工具搬到右栏之后，两边成了**兄弟**：
 * `ICanvasEditor`（画布）与 `IConfigPanel`（右栏）都由 `FilePreviewPanel` 挂出来，谁也不认识谁。
 *
 * 于是中间摆这一只**小存储**（模块级单例）：
 * · 编辑器挂上时登记「我是谁、我在编辑哪一件」（`mountRich`），摘掉时注销（`unmountRich`）；
 * · 每次**事务 / 选区变化**重算一份「现在开着什么」（`read`）—— 右栏那几颗键的亮灯读的就是它；
 * · 右栏用 `useSyncExternalStore`（`useCanvasRich`）订阅；下命令则直接拿 `richEditor()`
 *   走 `chain()`（与从前画布上那排按钮**同一句**）。
 *
 * ## 三条纪律
 *
 * 1. **同一时刻只可能有一份**。就地编辑框一次只开一个（`ICanvasEditor` 的 `editing` 是一个 id），
 *    所以这里是**单例**而不是一个 Map —— 别为了「以后可能有多个」提前做成集合。
 * 2. **快照必须是同一个引用**。`getSnapshot` 每次新建对象的话，`useSyncExternalStore` 会一路
 *    重渲染到崩（React 的规矩）⇒ 只有**真变了**才换那个对象（`same` 那一趟不是优化，是正确性）。
 * 3. 🔴 **右栏下命令一律走 `richApply`，不许自己拼 `chain()`**。
 *    这条原来写的是「命令不在这里包装」（怕多一处要跟着改的地方），是**错的** ——
 *    用户 2026-10-13 报「颜色设置不生效」，根因正在这里：
 *
 *    · 右栏那几颗 FMT 键当年都带了 `onMouseDown` 的 `preventDefault`，点它们**编辑框不丢焦点**，
 *      于是 `chain().focus().toggleBold()` 落在**当时那段选区**上，一切正常；
 *    · 颜色那一格是个 antd `Dropdown`，**没带那一下** ⇒ 点它时 contenteditable 先失焦，
 *      焦点回到编辑器时 ProseMirror 手上的选区已经是**塌成一点的**那一份
 *      ⇒ `setColor` 只写进 `storedMarks`（「你接下来打的字是这个颜色」），
 *      **已有的字、模型、画布三处一个字都没变** —— 屏幕上就是「点了没反应」。
 *
 *    所以命令这一层**必须**有个入口来兜住选区：`richApply` 记住**最后一次非空选区**，
 *    下命令前先把它塞回去。`preventDefault` 那几处照旧留着（少一次失焦闪动），
 *    但**正确性不再靠它** —— 靠它就是把「能不能改上颜色」押在一行容易漏写的样板代码上。
 */
import { useSyncExternalStore } from 'react';
import type { ChainedCommands } from '@tiptap/core';
import { isEmphShape, type EmphShape } from './i-canvas-rich';
import type { Editor } from '@tiptap/react';

/** 右栏要读的那几个「现在开着什么」 */
export interface ICanvasRichState {
  /** 正在就地编辑的是**哪一件**（`null` = 没在编辑）。
   *  右栏那几块编辑工具（文字样式 / 动作）**只在它等于当前选中的那一件时才画** ——
   *  用户口径：「双击进编辑态才出」。 */
  elId: string | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  /** 光标处那一段字的颜色（`''` = 没设过，走 `.blk` 的缺省） */
  color: string;
  /** 光标处那一段字的**背景色（高亮）**（`''` = 没设过）。 */
  bg: string;
  /** 光标处那一段字的**着重号形状**（`null` = 没有）。落上还是落下由形状定，见 `EmphShape`。 */
  emph: EmphShape | null;
  /** 光标处是不是上标 / 下标（互斥，见 `CanvasRichField` 的 `IceSup` / `IceSub`）。 */
  sup: boolean;
  sub: boolean;
}

const EMPTY: ICanvasRichState = {
  elId: null,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  color: '',
  bg: '',
  emph: null,
  sup: false,
  sub: false,
};

/** 让编辑层把「插入公式」那个小窗开起来（右栏「动作」块那颗键 → 画布上的小窗）。
 *  ⚠️ 公式小窗**留在画布上**（用户口径：「画布中只保留点开公式编辑的小窗」）——
 *  它要贴着正在改的那一段字，而右栏离那儿很远。 */
type OpenFormula = () => void;

let editor: Editor | null = null;
let elId: string | null = null;
let openFormula: OpenFormula | null = null;
let state: ICanvasRichState = EMPTY;
const subs = new Set<() => void>();

/** 🔴 **最后一次非空选区**（ProseMirror 的文档坐标，`from < to`）。
 *  这是「颜色设置不生效」那个 bug 的解药，理由见文件头第 3 条。
 *  ⚠️ 只记**非空**的：光标塌成一点时（刚双击进来、或者刚改完颜色）盖掉它，
 *  下一次下命令就没有选区可还了 —— 那正是原来那个 bug 的形状。 */
let lastSel: { from: number; to: number } | null = null;

/** 从编辑器现读一份状态。 */
function read(): ICanvasRichState {
  if (!editor || !elId) return EMPTY;
  const ts = editor.getAttributes('textStyle');
  return {
    elId,
    bold: editor.isActive('bold'),
    italic: editor.isActive('italic'),
    underline: editor.isActive('underline'),
    strike: editor.isActive('strike'),
    color: (ts.color as string | undefined) ?? '',
    bg: (ts.backgroundColor as string | undefined) ?? '',
    emph: isEmphShape(ts.emph) ? ts.emph : null,
    sup: editor.isActive('iceSup'),
    sub: editor.isActive('iceSub'),
  };
}

/** 逐字段比。**这不是性能优化**：换不换那个对象决定了 React 那边会不会无限重渲染（见文件头第 2 条）。 */
function same(a: ICanvasRichState, b: ICanvasRichState): boolean {
  return (
    a.elId === b.elId &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike &&
    a.color === b.color &&
    a.bg === b.bg &&
    a.emph === b.emph &&
    a.sup === b.sup &&
    a.sub === b.sub
  );
}

/** 记住当前选区（**只在非空时**，理由见 `lastSel`）。 */
function remember(): void {
  if (!editor) return;
  const { from, to } = editor.state.selection;
  if (from !== to) lastSel = { from, to };
}

function sync(): void {
  const next = read();
  if (same(next, state)) return;
  state = next;
  for (const fn of subs) fn();
}

/** 每一次事务都要做的两件事（顺序有讲究：**先记选区、再算快照**）。 */
function onTx(): void {
  remember();
  sync();
}

/** 编辑器挂上了（`CanvasRichField` 的挂载 effect）。 */
export function mountRich(ed: Editor, id: string, open: OpenFormula): void {
  detach();
  editor = ed;
  elId = id;
  openFormula = open;
  // **每一次事务都算一遍**：选区变化（`isActive` 靠它）与打字都在事务里。
  // 只订阅 `selectionUpdate` 的话，「点了加粗但选区没动」这条路上亮灯不跟。
  ed.on('transaction', onTx);
  onTx();
}

/** 编辑器摘掉了。⚠️ 认**实例**：先挂后摘的次序乱掉时（React 严格模式双跑），
 *  不认实例就会把新挂上那一份的监听一起摘掉。 */
export function unmountRich(ed: Editor): void {
  if (editor !== ed) return;
  detach();
  sync();
}

function detach(): void {
  if (editor) editor.off('transaction', onTx);
  editor = null;
  elId = null;
  openFormula = null;
  // 🔴 记忆里的选区**必须一起清掉**：那是**上一份文档**的坐标，换一件之后同一个数字
  //    落在完全不相干的地方（轻则改错字，重则越界 —— 坐标是要喂给 `TextSelection.create` 的）。
  lastSel = null;
  // 强制通知一次：`EMPTY` 与上一份必然不同（不同的话 `same` 会挡住上面那次 `sync`）
  if (!same(EMPTY, state)) {
    state = EMPTY;
    for (const fn of subs) fn();
  }
}

/** 整一块的**内容范围**（`doc` 里那一个 `paragraph` 的字，不含它自己的开闭标记）。 */
function blockRange(ed: Editor): { from: number; to: number } {
  const end = ed.state.doc.content.size - 1;
  return { from: 1, to: Math.max(1, end) };
}

/** 🔴 **右栏改格式的唯一入口** —— 下命令前先把选区还回去（理由见文件头第 3 条）。
 *
 *  三条口径：
 *  1. **有记忆就用记忆**。用户「选中几个字 → 点颜色」是主路，这一刻选区必须原样回来。
 *  2. **没记忆就整块**（`blockRange`）。刚双击进来、还没划过任何字的时候点颜色，
 *     要的是「这一块都红了」；什么都不做的话，屏幕上仍然是「点了没反应」那个老 bug。
 *  3. **记忆只在非空时才更新**（`remember`），所以上面这条不会把主路吃掉。
 *
 *  ⚠️ `focus()` 写在 `setTextSelection` **前面**：反过来的话，焦点回到编辑器的那一刻
 *  ProseMirror 会按它自己那份（塌掉的）选区把 DOM 选区重画一遍，把刚设的选区冲掉。 */
export function richApply(run: (c: ChainedCommands) => ChainedCommands): void {
  const ed = editor;
  if (!ed) return;
  const range = lastSel ?? blockRange(ed);
  run(ed.chain().focus().setTextSelection(range)).run();
}

/** 现在正在就地编辑的那个编辑器（没在编辑就是 `null`）。右栏下命令走它。 */
export const richEditor = (): Editor | null => editor;

/** 把画布上那个公式小窗开起来（插入那一趟）。没在编辑时什么都不做。 */
export function openRichFormula(): void {
  openFormula?.();
}

export function subscribeRich(fn: () => void): () => void {
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}

export const getRichState = (): ICanvasRichState => state;

/** 右栏读「现在开着什么」的那个钩子。 */
export function useCanvasRich(): ICanvasRichState {
  return useSyncExternalStore(subscribeRich, getRichState);
}

/** 只要「正在编辑的是哪一件」这一个值（给 `IConfigPanel` 用：它拿这个决定要不要把右栏切到
 *  「设置」那一档）。
 *  🔴 这里吐的是**原始值**（字符串或 `null`），所以不必像上面那份快照一样逐字段比 ——
 *  `useSyncExternalStore` 对原始值直接用 `Object.is` 判等，永远新建对象才会一路重渲染到崩。 */
export const getRichElId = (): string | null => state.elId;

export function useRichElId(): string | null {
  return useSyncExternalStore(subscribeRich, getRichElId);
}
