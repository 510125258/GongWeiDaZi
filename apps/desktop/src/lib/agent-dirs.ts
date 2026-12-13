/**
 * 会话工作区里两个**语义目录**的名字。
 *
 * 为什么单独一个文件（而不是留在 `agent-stage.ts` 里）：`agent-land.ts` 也要用这两个名字，
 * 而 `agent-stage.ts` 依赖 `agent-runner.ts`（借它的 `dedupeWorkspaceNames` / `workspaceNameOf`）。
 * 若 `agent-runner` 再直接依赖 `agent-land` → `agent-stage` → `agent-runner` 就成**运行期循环**，
 * 环里任何一处取到的是 `undefined` 而不是函数——这类错只在运行时报，且报得像别的问题。
 * 把常量放到**叶子**（谁都不依赖）就断了这个环。仓库里对同类环有先例注释，写法照旧。
 *
 * ⚠️ 这两个名字**就是给模型的语义**（目录名本身就是提示词，见方案 §2.10）——改名等于改行为。
 */
export const INPUTS_DIR = 'inputs';
export const TEMPLATES_DIR = 'templates';
