/** 「焦点是不是落在一个**打字的地方**」——是的话，画布那一套全局键盘一律让路。
 *
 *  这一份是**唯一的一份**，两族画布共用：
 *
 *  - `.ick`（iCook 画布）：`ICanvasEditor` 那颗 window `keydown`（空格平移 / 删除 / 撤销…）
 *  - `.irt`（报表设计器）：`ReportDesigner` 那颗 window `keydown`（撤销重做 / 删除）
 *
 *  各写一份的代价在 `Segmented` 那一个坑上看得很清楚：antd 的 `Segmented` 底下垫的是一排
 *  `<input type="radio">`，点一下它就**一直攥着焦点**，按「input 一律算打字」的老写法，
 *  那些键会从那一刻起**一路哑掉**（不报错、只是不动）。ick 上踩过并修好了，而 irt 那边
 *  一直埋着一份弱判据（`tag === 'INPUT' || 'TEXTAREA' || isContentEditable`）——
 *  2026-10-13 给报表设计器补「Delete 删元件」时，一并收成这一份。
 *
 *  ⚠️ 只有**真正吃那些键**的控件才算：非文本类的 input 要放行（见 `NON_TEXT_INPUT`）。
 *  ⚠️ `[contenteditable]` 这一条**不能少**：TipTap 的就地编辑框是 contenteditable，
 *  不是 INPUT/TEXTAREA；漏了的话 `Ctrl+B` / 空格 / 退格会漏到画布层去（删元素、翻屏）。
 *  ⚠️ 调用方一律**同时查 `e.target` 与 `document.activeElement`**：画布为了拖拽吞了
 *  `preventDefault`，`e.target` 未必是真正拿着焦点的那一个。 */

/** 不吃**画布那套键**（空格平移 / 删除 / 退格）的几种 `input`：那些键归**页面**，不归控件。 */
export const NON_TEXT_INPUT: ReadonlySet<string> = new Set([
  'radio',
  'checkbox',
  'button',
  'submit',
  'reset',
  'range',
  'color',
  'file',
  'image',
  'hidden',
])

/** 焦点（`event.target` 或 `document.activeElement`）是不是一个「打字的地方」。 */
export const isTyping = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null
  if (!el?.closest) return false
  if (el.closest('textarea, select, [contenteditable="true"], [contenteditable=""]')) return true
  const inp = el.closest('input') as HTMLInputElement | null
  return !!inp && !NON_TEXT_INPUT.has(inp.type)
}
