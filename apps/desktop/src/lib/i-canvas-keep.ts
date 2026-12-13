/** **按题目结构自动保持同页**（用户口径 2026-10-19：「题与选项不拆散」）。
 *
 *  页面级的题组识别：题干（带题号的文字）后面跟着**连续的选项件**（A./B.… 的文字框，
 *  或格内是选项的表格）⇒ 整组写同一个 `keepTogether`。题干与选项同框的那一件本身
 *  不需要分组（一件不可能被拆到两页）。
 *
 *  ⚠️ 只认**页面级**件；格里的件由格子排版器管。
 *  ⚠️ 没变就返回同一个对象（上层据此不进撤销栈）。
 */
import { updateEl } from './i-canvas-doc';
import { leadingQuestionNo, optionLabelAtStart, optionLabelInfoAtStart, questionPrefixOf, scanOptions } from './i-canvas-options';
import { plainOf } from './i-canvas-rich';
import { flatCellKidsOf } from './i-canvas-table';
import type { ICanvasDocModel, ICanvasEl, ICanvasTextEl } from './i-canvas-model';

function isOptionEl(el: ICanvasEl, questionNo?: number): boolean {
  if (el.kind === 'text') {
    const plain = plainOf(el.text);
    if (scanOptions(plain).hits.length >= 2) return true;
    const info = optionLabelInfoAtStart(plain);
    if (!info) return false;
    // 数字/中文题号：比当前题号大的那个是**下一题**，不是本题的选项
    if (questionNo !== undefined && (info.family === 'num' || info.family === 'cn') && info.order > questionNo) {
      return false;
    }
    return true;
  }
  if (el.kind === 'table') {
    const n = flatCellKidsOf(el).filter((p) => p.el.kind === 'text' && !!optionLabelAtStart(plainOf(p.el.text))).length;
    return n >= 2;
  }
  return false;
}

function isQuestionEl(el: ICanvasEl): el is ICanvasTextEl {
  return el.kind === 'text' && !!questionPrefixOf(plainOf(el.text));
}

export function autoKeepQuestionGroups(model: ICanvasDocModel): ICanvasDocModel {
  let next = model;
  let serial = 0;
  const pages = [...new Set(model.elements.map((e) => e.page))];
  for (const page of pages) {
    const list = model.elements
      .filter((e) => e.page === page)
      .sort((a, b) => a.y - b.y || a.x - b.x);
    let i = 0;
    while (i < list.length) {
      const q = list[i]!;
      if (!isQuestionEl(q)) {
        i += 1;
        continue;
      }
      // 题干与选项同框：一件自己就是完整题，不用分组
      if (scanOptions(plainOf(q.text)).hits.length >= 2) {
        i += 1;
        continue;
      }
      let j = i + 1;
      const qNo = leadingQuestionNo(plainOf(q.text));
      while (j < list.length && isOptionEl(list[j]!, qNo)) j += 1;
      if (j === i + 1) {
        i += 1;
        continue;
      }
      const group = `qkeep-${Date.now().toString(36)}-${serial++}`;
      for (let k = i; k < j; k += 1) next = updateEl(next, list[k]!.id, { keepTogether: group } as never);
      i = j;
    }
  }
  return next;
}
