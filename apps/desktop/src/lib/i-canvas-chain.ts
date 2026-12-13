/** **文字链的机械**（用户口径 2026-10-12 第八十七轮：「可以通过多个文字组件建立连通的关系
 *  实现流动」＋「按拖拽方向」）。
 *
 *  ## 链 = 一条**有向的路**
 *
 *  `A.contNext = B` ⇒ **A 装不下的字流进 B**。方向由**用户手拖**定（把 A 那颗连通把手拖到 B 上），
 *  **不看版面位置** —— 链里某件挪到哪儿、挪到第几页，流向一个字都不变。
 *  `contOf` 是**派生的回指针**（谁指向我），**只由 {@link relinkOf} 重写**，谁也不许单独改它。
 *
 *  ## 为什么单独一个模块（而不是塞进 `i-canvas-text-flow.ts` 或 `i-canvas-doc.ts`）
 *
 *  🔴 **反向 import 在本仓是吃过的亏（整页白屏）**：这四个函数里 `spliceChains` 要挂在
 *  `i-canvas-doc.ts` 的 `removeEls` 上（删件即补链），而 `i-canvas-text-flow.ts`
 *  已经在 import `i-canvas-doc.ts` 了（`newId`/`MAX_ELEMENTS`）。谁放谁那儿都成环。
 *  这一份**只 import 叶子**：`i-canvas-model.ts`（类型）与 `i-canvas-tree.ts`（深树机械，
 *  第一百二十轮从 `i-canvas-doc.ts` 搬过去的）—— 那两片谁都不 import 本模块，安全。
 *
 *  ## 三条不变量（每个写点都要靠 `relinkOf` 收尾，别绕开它）
 *
 *  1. **字不丢**：链里每一件手里那段字加起来 ≡ 原文；末件攥着装不下的全部剩余。
 *     所以「摘掉一件」只会让那一件手里的字跟着走，**上下游各自成一条链、都不丢字**。
 *  2. **每人最多一个下一条、一个上一条**（链是线，不是网）。
 *  3. **不悬空、不成环**：`contNext` 指向已不存在的件 ⇒ 当链尾；盘上手改出来的环
 *     由 `relinkOf` 切成一条路（`visited` 兜底，绝不死循环）。
 */

import type { ICanvasDocModel, ICanvasEl, ICanvasTextEl } from './i-canvas-model';
// 树的通用机械（第一百二十轮）：链这一轮起要**深度遍历 / 深度改写**（格里的件也上链），
// 而那份机械住在叶子 `i-canvas-tree.ts` 里 —— 放 `i-canvas-doc.ts` 会成环（见文件头）。
import { deepElsOf, editDeep } from './i-canvas-tree';

/** **模型里所有文字件**（`id → 件`，**保持深度优先序**）。
 *
 *  🔴 **第一百二十轮：「链」不再只住顶层**（用户口径 2026-10-13 原话：「只要连通打开，
 *  表格中的出入节点也要显示，**不要特殊处理**」）。从前这里只扫 `model.elements`，
 *  格子里那一件在链里等于**不存在** —— 而屏幕上一条错都不报（它的连接点画不出来、
 *  拖过去接不上、右栏那两个下拉里也没有它）。
 *  ⚠️ 链是**一条有向的路**，与「住哪儿」无关：页面上那件装不下的字流进格子里那一件，
 *  与流进另一件页面文字是同一件事。真源仍是 `contNext`（见文件头那三条不变量）。
 *  ⚠️ 顺序取自 {@link deepElsOf}（前序：先页面上那一件，再它下面每一格的）—— 编号
 *  （{@link portNosOf}）与「按数组序挑链首」都读它，必须**确定性**。 */
function textsOf(model: ICanvasDocModel): Map<string, ICanvasTextEl> {
  const out = new Map<string, ICanvasTextEl>();
  for (const el of deepElsOf(model.elements)) if (el.kind === 'text') out.set(el.id, el);
  return out;
}

/** **按 id 深度改写**：`patch` 里点名的那些件换成给的那一件（值是 `null` ＝ **删掉这一件**）。
 *  一处都没命中 ⇒ 返回**同一个模型对象**（撤销栈与 `reflow` 那句「没变就返回同一个对象」都靠它）。
 *
 *  🔴 **链上每一个写口都走它**（第一百二十轮）：从前那几个写口是 `model.elements.map(…)`，
 *  只写得到顶层 —— 格里的件写不到，而 `contNext` 是**链的真相**：写不到就等于那条链断了，
 *  且断得一声不响（面板上看着连上了，字一动不动）。
 *  ⚠️ `editDeep` 的 `null` 是「这一件不动」，与「删掉」撞了 ⇒ 先 `has` 再取值，
 *  删除走它那个 `'drop'`。 */
function patchDeep(model: ICanvasDocModel, patch: Map<string, ICanvasTextEl | null>): ICanvasDocModel {
  if (!patch.size) return model;
  const elements = editDeep(model.elements, (e) => {
    if (!patch.has(e.id)) return null;
    return patch.get(e.id) ?? 'drop';
  });
  return elements ? { ...model, elements } : model;
}

/** 把模型里的文字件切成**有序的几条链**（每条从链首到链尾）。
 *
 *  - 链首 = **没有上游**的那一件（谁也没 `contNext` 指向它）；
 *  - 悬空（`contNext` 指向已不在的件）**当链尾**；
 *  - 环由 `visited` 收住：走回自己身上就停 ⇒ **不死循环**，环上的件也不会被漏掉
 *    （第二轮扫尾把「谁也当不了链首」的那些按数组序挑一个当链首）。
 *  ⚠️ 纯读，**不写模型**（`distributeChains` 与面板都用它）。 */
export function chainsOf(model: ICanvasDocModel): ICanvasTextEl[][] {
  const byId = textsOf(model);
  const hasUp = new Set<string>();
  for (const el of byId.values()) if (el.contNext && byId.has(el.contNext)) hasUp.add(el.contNext);
  const seen = new Set<string>();
  const chains: ICanvasTextEl[][] = [];
  const walk = (head: ICanvasTextEl): void => {
    const out: ICanvasTextEl[] = [];
    let cur: ICanvasTextEl | undefined = head;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      out.push(cur);
      cur = cur.contNext ? byId.get(cur.contNext) : undefined;
    }
    chains.push(out);
  };
  for (const el of byId.values()) if (!hasUp.has(el.id) && !seen.has(el.id)) walk(el);
  // 剩下的只可能是环（或者环的尾巴）：按数组序**挑一个当链首**，把它切成一条路
  for (const el of byId.values()) if (!seen.has(el.id)) walk(el);
  return chains;
}

/** **把两位指针重写成链上该有的样子** —— 所有写点的收尾，谁也不许绕开它。
 *
 *  做三件事：① 链上第 2 件起补 `contOf`（链首清掉）；② 末件的 `contNext` 清掉
 *  （悬空、环、本来就没有，全在这一句里收口）；③ 没变的件**原样返回**（对象身份留住
 *  ⇒ `reflow` 那句「没变就返回同一个对象」还成立，撤销栈不会凭空多一步）。 */
export function relinkOf(model: ICanvasDocModel): ICanvasDocModel {
  const want = new Map<string, { contOf?: string; contNext?: string }>();
  for (const chain of chainsOf(model)) {
    chain.forEach((el, i) => {
      const w: { contOf?: string; contNext?: string } = {};
      if (i > 0) w.contOf = chain[i - 1].id;
      if (i < chain.length - 1) w.contNext = chain[i + 1].id;
      want.set(el.id, w);
    });
  }
  const patch = new Map<string, ICanvasTextEl | null>();
  for (const el of deepElsOf(model.elements)) {
    if (el.kind !== 'text') continue;
    const w = want.get(el.id);
    if (!w) continue;
    if ((el.contOf ?? undefined) === w.contOf && (el.contNext ?? undefined) === w.contNext) continue;
    // ⚠️ 用解构**把键整个去掉**（而不是写 `undefined`）：盘上老文件里本来就没有这两位，
    //    留一个 `contOf: undefined` 的键会让「除新增位外逐位不变」那条断言当场红。
    const { contOf: _o, contNext: _n, ...rest } = el;
    patch.set(el.id, { ...rest, ...w } as ICanvasTextEl);
  }
  return patchDeep(model, patch);
}

/** 一次连通尝试**为什么不行**（`'ok'` = 行）。UI 拿它写提示 —— `linkNext` 自己**不报错**，
 *  拒绝时**返回同一个模型对象**（一个字节都不变）。 */
export type ICanvasLinkRefusal = 'ok' | 'not-text' | 'self' | 'cycle' | 'has-upstream';

/** 校验「把 `src` 的把手拖到 `tgt` 上」这一下能不能连（逐条都有单测）。
 *
 *  - `not-text`：两边都得是**文字件**（页面上的、表格格子里的都算 —— 第一百二十轮起不分住处）；
 *  - `self`：不许拖到自己身上（自环是这个的特例）；
 *  - `cycle`：从 `tgt` 顺 `contNext` 走，走到 `src` ⇒ 会把链接成一个环 ⇒ 拒；
 *  - `has-upstream`：`tgt` **已经有上游**（`contOf` 有值）⇒ 拒 —— 一件只能有一条上一条。
 *    ⚠️ `tgt` 自己是**别人的链首**是允许的（`contOf` 没值）—— 那正是「把两条链接起来」。 */
export function linkCheck(model: ICanvasDocModel, src: string, tgt: string): ICanvasLinkRefusal {
  const byId = textsOf(model);
  const a = byId.get(src);
  const b = byId.get(tgt);
  if (!a || !b) return 'not-text';
  if (src === tgt) return 'self';
  // 从 tgt 顺着往下走：碰到 src 就说明「src 已经在 tgt 的下游」⇒ 连起来成环
  const seen = new Set<string>();
  let cur: ICanvasTextEl | undefined = b;
  while (cur && !seen.has(cur.id)) {
    if (cur.id === src) return 'cycle';
    seen.add(cur.id);
    cur = cur.contNext ? byId.get(cur.contNext) : undefined;
  }
  if (b.contOf) return 'has-upstream';
  return 'ok';
}

/** **连通**：`src` 装不下的字改成流进 `tgt`（用户把那颗把手拖到 `tgt` 上）。
 *
 *  🔴 **`src` 已经有下一条 ⇒ 换掉它**（手拖的语义就是「改为流到这里」）：被换掉的那一件
 *  连同它自己的下游**自成一条链**，**一个字都不丢**（每条链的末件都攥着那一组的剩余）。
 *  🔴 **同一件连两次是 no-op**：返回**同一个对象**（`reflow` 与撤销栈都靠这条）。
 *  ⚠️ 校验不过一律返回**同一个对象** —— 提示语由调用方按 {@link linkCheck} 自己说。 */
export function linkNext(model: ICanvasDocModel, src: string, tgt: string): ICanvasDocModel {
  if (linkCheck(model, src, tgt) !== 'ok') return model;
  const cur = textsOf(model).get(src);
  if (!cur) return model;
  if (cur.contNext === tgt) return model; // 已经连着这一条
  return relinkOf(patchDeep(model, new Map([[src, { ...cur, contNext: tgt } as ICanvasTextEl]])));
}

/** **断开**：把 `id` 从链里摘出来（上游跳过它接上它的下一条、它自己两头清空）。
 *
 *  结果：上游那条、下游那条、`id` 自己**各成一条链**，**三份字都不丢**。
 *  ⚠️ 本来就没连着（两头都没值）⇒ 返回**同一个对象**。 */
export function cutAt(model: ICanvasDocModel, id: string): ICanvasDocModel {
  const byId = textsOf(model);
  const self = byId.get(id);
  if (!self || (!self.contOf && !self.contNext)) return model;
  const up = [...byId.values()].find((e) => e.contNext === id);
  const jump = self.contNext; // 上游改接的那一件（没有 ⇒ 上游收成链尾）
  const patch = new Map<string, ICanvasTextEl | null>();
  const { contOf: _o, contNext: _n, ...selfRest } = self;
  patch.set(id, selfRest as ICanvasTextEl);
  // ⚠️ `up.id !== id` 那道闸只为**盘上被手改出来的自环**：那时上一条与这一件是同一件，
  //    上面那一格已经把两位都清了，这里再写一遍会把 `contOf` 又带回来。
  if (up && up.id !== id) {
    const { contNext: _u, ...upRest } = up;
    patch.set(up.id, (jump ? { ...upRest, contNext: jump } : upRest) as ICanvasTextEl);
  }
  return relinkOf(patchDeep(model, patch));
}

/** **只剪断「出」那一条**：本件不再往下流（`contNext` 清掉），**上游照旧指向本件**。
 *
 *  结果：本件成了它那条链的**链尾**；原来接着的那一件（连同它的下游）**自成一条链**（它当链首）。
 *  🔴 与 {@link cutAt} 差的正是这一刀：`cutAt` 是把**这一件**从链里摘出去（上游跳过它、直接接上
 *  它的下一条，本件两头清空）；这里只断**下游那一侧**，上游那条链一个字节都不动。
 *  ⚠️ 本来就没有下一条 ⇒ 返回**同一个对象**（撤销栈与 `reflow`「没变就返回同一个对象」都靠这条）。
 *  ⚠️ 字不丢：盘上每一件手里那段字本来就是它自己的（末件攥着装不下的剩余），断开只是让两条链
 *  **各自把手里那段全文重新分配一遍**（`distributeChains`）—— 一个字的模型数据都没被删。 */
export function unlinkOut(model: ICanvasDocModel, id: string): ICanvasDocModel {
  const self = textsOf(model).get(id);
  if (!self?.contNext) return model;
  const { contNext: _n, ...rest } = self;
  return relinkOf(patchDeep(model, new Map([[id, rest as ICanvasTextEl]])));
}

/** **只剪断「入」那一条**：谁也不再往本件里流（**上游的** `contNext` 清掉），本件自己的下游不动。
 *
 *  结果：上游成了它那条链的**链尾**；本件（连同它的下游）**自成一条链**（本件成为新链首）。
 *  🔴 上游是**扫出来的**（谁的 `contNext === id`），不是读 `contOf` —— 两位指针里 `contNext`
 *  是**真相**，`contOf` 只是 `relinkOf` 派生出来的回指针（见文件头那三条不变量）。
 *  ⚠️ 本来就没有上游 ⇒ 返回**同一个对象**；`id` 不在模型里（悬空）同样一个字节都不动 ——
 *  不这么收口的话，「谁指向一个已不在的件」这种手改出来的盘面会被顺手改一处。 */
export function unlinkIn(model: ICanvasDocModel, id: string): ICanvasDocModel {
  const byId = textsOf(model);
  const self = byId.get(id);
  const up = self ? [...byId.values()].find((e) => e.contNext === id) : undefined;
  if (!up) return model;
  const { contNext: _n, ...rest } = up;
  return relinkOf(patchDeep(model, new Map([[up.id, rest as ICanvasTextEl]])));
}

/** **右栏那两个选择器的目录**：所有能当落点的文字件，**按页分组**、页内按阅读序（先 `y` 后 `x`）。
 *
 *  每一条附带 `linkCheck` 的裁决 —— 面板据此把接不上的那几条**置灰并把理由写在原地**
 *  （与仓里「空页置灰并写理由」同一条口径）。从前只有拖把手一条路：接不上时**松手什么都不发生**，
 *  理由只在拖动中那一句话里闪一下；有了目录，理由得能静静地站在那儿让人看清楚。
 *
 *  🔴 **裁决要拿「这一次选择落地之后」的模型去算**，不能拿当下这一个 —— 否则**当前那一头**
 *  会被自己判成接不上：
 *  · 选下游时先把本件现有的 `contNext` 摘掉（`linkNext` 的「换下一条」正是这个语义），
 *    不摘的话那一条会以 `has-upstream` 被置灰 —— 而它恰恰是**当前值**；
 *  · 选上游时先把本件现有的上游摘掉（`linkNext` 拒「落点已有上游」⇒ 换上游**必须**先剪），
 *    不摘的话整个上游目录**一条都点不动**。
 *  ⚠️ 面板提交时必须走**同一份基线**（见 {@link setLink}），两处算出来的「能不能连」才会一致：
 *  目录里亮着的提交一定成立，目录里灰着的提交一定一个字节都不动。
 *  🔴 **第一百二十轮：格里的件也在目录里**（用户口径：「不要特殊处理」）—— 与画布上那两颗点
 *  读的是同一份口径（`textsOf` 一处算，两处画）。
 *  ⚠️ 页内次序按**它自己那份坐标**排（格里的件那两个数是**相对那一格**的），所以「格里的件」
 *  与页面上那几件之间的先后是**近似**的：要排准得把表格的排版整条算进来，而这一栏只是给人
 *  挑一件 —— 不值当（页号本身是对的，面板本来就按页分组）。 */
export function linkOptionsOf(
  model: ICanvasDocModel,
  selfId: string,
  side: 'in' | 'out',
): Array<{ page: number; items: Array<{ el: ICanvasTextEl; why: ICanvasLinkRefusal }> }> {
  const self = textsOf(model).get(selfId);
  if (!self) return [];
  const base = probeOf(model, self, side);
  const rows = [...textsOf(model).values()]
    .filter((e) => e.id !== selfId)
    .sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x)
    .map((el) => ({ el, why: side === 'in' ? linkCheck(base, el.id, selfId) : linkCheck(base, selfId, el.id) }));
  const out: Array<{ page: number; items: Array<{ el: ICanvasTextEl; why: ICanvasLinkRefusal }> }> = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last && last.page === r.el.page) last.items.push(r);
    else out.push({ page: r.el.page, items: [r] });
  }
  return out;
}

/** 换某一头之前的那份**基线模型**：本件在这一头上原有的那条连接**先剪掉**。
 *  `linkOptionsOf`（算目录）与 `setLink`（提交）**只能共用这一个** —— 两处各写一遍
 *  一定会漂移，而漂移的症状是「目录里亮着的一条，点下去什么都不发生」。 */
function probeOf(model: ICanvasDocModel, self: ICanvasTextEl, side: 'in' | 'out'): ICanvasDocModel {
  if (side === 'in') return self.contOf ? unlinkIn(model, self.id) : model;
  return self.contNext ? unlinkOut(model, self.id) : model;
}

/** **把某一头换成 `targetId`**（`targetId === null` ＝ **断开那一头**）——面板那两个选择器唯一的写入口。
 *
 *  与 `linkNext` 的差别只有一处：**换上游要先剪**（`linkNext` 拒「落点已有上游」）；
 *  换下游不用（`linkNext` 自己会把旧的下一条摘成另一条链，字不丢）。
 *  🔴 基线走 {@link probeOf}，与目录**同一个算法**；接不上时**连那一剪也不算**
 *  （返回原对象 ⇒ 撤销栈不多一步、盘上不抖、`reflow` 那句「没变就返回同一个对象」仍成立）。
 *  ⚠️ 点的就是**当前那一头** ⇒ 直接返回原对象：`linkNext` 会先剪再连，结果等价但是个新对象，
 *  白多一步撤销、白写一次盘。 */
export function setLink(
  model: ICanvasDocModel,
  selfId: string,
  side: 'in' | 'out',
  targetId: string | null,
): ICanvasDocModel {
  const self = textsOf(model).get(selfId);
  if (!self) return model;
  if (targetId === null) return side === 'in' ? unlinkIn(model, selfId) : unlinkOut(model, selfId);
  if (side === 'in' ? self.contOf === targetId : self.contNext === targetId) return model;
  const base = probeOf(model, self, side);
  const next = side === 'in' ? linkNext(base, targetId, selfId) : linkNext(base, selfId, targetId);
  return next === base && base !== model ? model : next;
}

/** **删件时补上缺口**（挂在 `removeEls` 上，**必须在真正摘掉之前跑** —— 要读被删件的 `contNext`）。
 *
 *  上游的 `contNext` 直接接上被删件的下一条；**链首被删 ⇒ 它的下一条自己成为新链首**
 *  （这一半不用在这里做：`contOf` 由随后的 `relinkOf` 清掉）。
 *  ⚠️ 一次删一整条链（几个 id 一起来）时，上游自己也在被删之列的那个**跳过**
 *  —— 否则会把指针接到一个马上就要消失的件上。
 *  ⚠️ 被删那一件**手里那段字跟着它走**（用户删的就是那个框，不确认、不回收）——
 *  这是本模块**故意**不做的事，见文档「已知遗留」。 */
export function spliceChains(model: ICanvasDocModel, ids: readonly string[]): ICanvasDocModel {
  const gone = new Set(ids);
  const byId = textsOf(model);
  const patch = new Map<string, ICanvasTextEl | null>();
  for (const id of ids) {
    const self = byId.get(id);
    if (!self) continue;
    const up = [...byId.values()].find((e) => e.contNext === id && !gone.has(e.id));
    if (!up) continue;
    const { contNext: _u, ...upRest } = up;
    const next = self.contNext && !gone.has(self.contNext) ? self.contNext : undefined;
    patch.set(up.id, (next ? { ...upRest, contNext: next } : upRest) as ICanvasTextEl);
  }
  return patchDeep(model, patch);
}

/** **这一件连着吗**（面板据它决定画不画「断开连通」那颗按钮 ——「有值就别用灰占位符」）。 */
export function isLinked(el: ICanvasEl): boolean {
  return el.kind === 'text' && (!!el.contOf || !!el.contNext);
}

/** **这一件的「连通」露不露**（用户口径 2026-10-13 第一百一十七轮：「连通标题栏右侧添加开关，
 *  默认关闭，关闭后不要显示连接节点以及卡片中的上游和下游」）。
 *
 *  🔴 **缺省（老文件、以及从没碰过这颗开关的件）＝ 关**：判据收在这一处，
 *  画布那一层（`ICanvasEditor` 的 `.ice-ports`）与右栏那张卡读的是同一个答案 ——
 *  两处各写一遍的话，屏幕上就会出现「画布上有点、卡里没有」这种一眼看不出的错位。
 *  ⚠️ **它只管看不看得见**：链本身（{@link isLinked} / {@link setLink} / 字怎么流）一位都不看它。 */
export function linkNodesOn(el: ICanvasEl): boolean {
  return el.kind === 'text' && el.linkNodes === true;
}

/** **每一条连接一个号**（用户口径 2026-10-12 第八十八轮：「一个文字组件要两个连接点，
 *  一个流入一个流出，固定在组件中间一个左一个右，**建立连接的点要同一个编号**，这要清晰」）。
 *
 *  返回两张表，都是 `件id → 号`：
 *  · `out`：这一件的**出口号** —— 它 `contNext` 指出去的那一条（画在**右边**那颗点上）；
 *  · `in`：这一件的**入口号** —— 上游指进来的那一条（画在**左边**那颗点上）。
 *  🔴 **同一条连接在两头是同一个号**：A 的「出①」与 B 的「入①」就是同一条线，
 *  一眼看得出这两颗点是接在一起的（这正是用户要的「清晰」）。
 *  ⚠️ 中间那一件**两头都有号、而且号不同**（入①/出②）—— 它不是 bug，是「左边那根线进来、
 *  右边那根线出去」。
 *  ⚠️ 没连着的那一头**什么也不写**（画出来的是「入」/「出」两个字，见 `.ice-port`）。
 *  ⚠️ 编号顺序由 {@link chainsOf} 定（链首那条先数），**纯函数、确定性**：
 *  同一个模型任何时候都数出同一份 —— 拖动 / 打字引起重排时号不会乱跳。
 *  ⚠️ **不参与版面**：号只是画给人看的（渲染层与导出一份都不写这两个号）。 */
export function portNosOf(model: ICanvasDocModel): { out: Map<string, number>; in: Map<string, number> } {
  const out = new Map<string, number>();
  const into = new Map<string, number>();
  let n = 0;
  for (const chain of chainsOf(model)) {
    for (let i = 0; i + 1 < chain.length; i += 1) {
      n += 1;
      out.set(chain[i].id, n);
      into.set(chain[i + 1].id, n);
    }
  }
  return { out, in: into };
}
