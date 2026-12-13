/** **编辑视角**（报表画布是「连续视图」还是「分页视图」）的存放。
 *
 *  用户口径 2026-10-15：「编辑的时候要和 ick 一样的流式，其余保持不动」。
 *  🔴 **它与产物形态（`report.view`）是两件事**：产物那一档决定读者怎么翻（分页页签 / 瀑布一条滚到底），
 *  不进文档、不进产物 —— 所以只住在这儿。
 *  ⚠️ 与 `i-canvas-pad` 同一个理由与同一套写法：这是**这台机器上画布怎么摆**的口味（像文件栏宽度），
 *  跟着账号走会让「我在 A 机调好的」悄悄改掉 B 机上的观感；localStorage 在隐私模式下**会抛**，
 *  所以读写各包一层 try/catch，取不到就当缺省（连续视图）。
 */

/** 画布形态那两档（与 `ReportDesigner` 导出的 `DesignerView` 同值 —— 那边是**产物**形态的读法，
 *  这里只是复用它的取值集合；import 的是类型，编译期就擦掉了，模块图上没有边）。 */
export type ReportEditView = 'paged' | 'flow';

const KEY = 'report.editView';

/** 缺省＝**连续视图**（用户要的就是 ick 那个手感）。 */
export const DEFAULT_EDIT_VIEW: ReportEditView = 'flow';

/** 归一：只认那两个词，别的（旧版本残留、手改、串类型）一律回缺省。 */
export function normalizeEditView(v: unknown): ReportEditView {
  return v === 'paged' || v === 'flow' ? v : DEFAULT_EDIT_VIEW;
}

export function loadEditView(): ReportEditView {
  try {
    return normalizeEditView(window.localStorage.getItem(KEY));
  } catch {
    return DEFAULT_EDIT_VIEW;
  }
}

export function saveEditView(v: ReportEditView): void {
  try {
    window.localStorage.setItem(KEY, normalizeEditView(v));
  } catch {
    // 存不进去不影响这一轮（它就活在内存里），忽略
  }
}
