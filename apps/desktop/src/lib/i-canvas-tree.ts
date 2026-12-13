/** **画布文档树**的两件通用机械（第一百二十轮从 `i-canvas-doc.ts` 整段搬来的**叶子模块**）。
 *
 *  ## 为什么另起一个文件（而不是留在 `i-canvas-doc.ts` 里）
 *
 *  🔴 **反向 import 在本仓是吃过的亏（整页白屏）**：文字链那一套（`i-canvas-chain.ts`）
 *  一直只 import `i-canvas-model.ts`，因为 `i-canvas-doc.ts` 反过来要 import 它（删件补链）。
 *  而这一轮链要**住进表格的格子里**（用户口径 2026-10-13 第一百二十轮：
 *  「只要连通打开，表格中的出入节点也要显示，不要特殊处理」）—— 那就必须**深度遍历 + 深度改写**，
 *  而那份机械原本长在 `i-canvas-doc.ts` 里（`kidsLayersOf` / `withKidsLayers` / `editDeep`）。
 *  链去 import doc 就成环 ⇒ 把这份机械**整段搬到这个叶子上**。
 *
 *  它只 import `i-canvas-model.ts`（类型）与 `i-canvas-table.ts`（`gridOf` / `colsOf`）——
 *  那一份也只 import 模型与富文本，不 import 链、也不 import doc，所以两边都能安全地 import 它。
 *
 *  ## 这一份里有什么
 *
 *  · {@link kidsLayersOf} / {@link withKidsLayers} —— 一件的**子件层**（读与写**共用同一个顺序**）；
 *  · {@link editDeep} —— 深度优先地改一层元素数组（`updateEl` / `removeEls` / 链上那几件写口全走它）；
 *  · {@link deepElsOf} —— 深度优先**摊平**（链那一套靠它「看全」）。
 *
 *  ⚠️ **容器只有「表格」一种**：格子就是子件层（`grid[r][c].children`）。表格可以嵌套，
 *  所以下面每一处都递归往下走。
 */
import type { ICanvasEl } from './i-canvas-model';
import { colsOf, gridOf } from './i-canvas-table';

/** 一件的**子件层**：只有表格有（每一格一层，按行序、从左到右）。
 *  ⚠️ 读（这里）与写回（{@link withKidsLayers}）**共用这一个顺序** —— 各写一份的话，
 *  表格里第 3 格的子件迟早会被写回第 4 格（屏幕上表现为「改了一格、另一格跟着变」）。 */
export function kidsLayersOf(el: ICanvasEl): ICanvasEl[][] {
  if (el.kind !== 'table') return [];
  const out: ICanvasEl[][] = [];
  for (const row of gridOf(el)) for (const cell of row) if (cell) out.push(cell.children);
  return out;
}

/** 按 {@link kidsLayersOf} 的顺序把子件写回。**没变的层原样引用** ——
 *  对象身份是撤销栈「变了没有」的判据（见 `pushHistory`），凭空换一批引用会让每次
 *  普通操作都白推一步撤销。 */
export function withKidsLayers(el: ICanvasEl, lists: ICanvasEl[][]): ICanvasEl {
  if (el.kind !== 'table') return el;
  let i = 0;
  let changed = false;
  const grid = gridOf(el).map((row) =>
    row.map((cell) => {
      if (!cell) return null;
      const list = lists[i];
      i += 1;
      if (list === cell.children) return cell;
      changed = true;
      return { ...cell, children: list };
    }),
  );
  return changed ? { ...el, cols: colsOf(el), grid } : el;
}

/** 把一件的**每一层子件**过一遍 `fn`（返回新数组 = 这一层命中）。一处都没命中 ⇒ `null`。 */
export function eachKidList(el: ICanvasEl, fn: (list: readonly ICanvasEl[]) => ICanvasEl[] | null): ICanvasEl | null {
  const layers = kidsLayersOf(el);
  if (!layers.length) return null;
  let hit = false;
  const next = layers.map((list) => {
    const r = fn(list);
    if (r) {
      hit = true;
      return r;
    }
    return list as ICanvasEl[];
  });
  return hit ? withKidsLayers(el, next) : null;
}

/** {@link editDeep} 对每一件的裁决。 */
export type DeepEdit = (el: ICanvasEl) => ICanvasEl | 'drop' | null;

/** 深度优先地改一层元素数组。`fn` 对每一件调一次，返回
 *  · `null` —— 这件**不动**（继续往它的子件里走）
 *  · 一件 —— **换成它**（不再往里走，要连带改子树就自己整棵返回）
 *  · `'drop'` —— **删掉**这件（连带它底下整棵）
 *  **一处都没命中返回 `null`** —— 调用方据此原样返回（不产生新对象）。
 *
 *  🔴 有了它，`updateEl` / `removeEls` / 链上那几个写口**都不用改成两套**：页面上、
 *  **表格格子里**的东西走同一批函数，只是坐标是**相对那个框**的（调用方本来给的就是它自己的坐标）。
 *  🔴 **链上的写口这一轮起也走它**（第一百二十轮）：从前那些只 `map` 顶层 `model.elements`，
 *  格里的件写不到 —— 那正是「表格中的文本框被特殊处理」的另一半。 */
export function editDeep(els: readonly ICanvasEl[], fn: DeepEdit): ICanvasEl[] | null {
  let hit = false;
  const out: ICanvasEl[] = [];
  for (const e of els) {
    const r = fn(e);
    if (r === 'drop') {
      hit = true;
      continue;
    }
    if (r) {
      hit = true;
      out.push(r);
      continue;
    }
    const kids = eachKidList(e, (list) => editDeep(list, fn));
    if (kids) {
      hit = true;
      out.push(kids);
      continue;
    }
    out.push(e);
  }
  return hit ? out : null;
}

/** **深度优先摊平**：整棵树上每一件（页面上的 + 每一格里的 + 格子里那张嵌着的表里的…），前序。
 *
 *  🔴 链那一套靠它「看全」：从前只扫 `model.elements`（顶层），格里的件在链里等于**不存在**
 *  （第一百二十轮之前的口径是「链只住顶层」，用户口径已经把这条撤了）。
 *  ⚠️ **纯读**，返回的是模型里那些对象本身（别改它）。 */
export function deepElsOf(els: readonly ICanvasEl[]): ICanvasEl[] {
  const out: ICanvasEl[] = [];
  const walk = (list: readonly ICanvasEl[]): void => {
    for (const e of list) {
      out.push(e);
      for (const kids of kidsLayersOf(e)) walk(kids);
    }
  };
  walk(els);
  return out;
}
