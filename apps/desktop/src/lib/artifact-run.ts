/** 三族共用的 **run 层**小工具：**这份产物是哪一族的、它的定义在哪**。
 *
 *  为什么单开一份（`docs/DOC-DECK-CANVAS-PLAN.md` §1 判据）：这两件里都写不出一个
 *  `if (family === …)`——一件是「按后缀表认族」（表只有 `@gongweidazi/shared` 那一份），
 *  一件是「定义那份 `.json` 在树里的哪条路径」。它们从前长在 `report-actions.ts` 里、还叫
 *  `report…`，于是文档那一侧要么抄一份（第二份真相），要么每次都得解释「为什么文档要调报表的函数」。
 *
 *  **这里只收两件**（`artifactJsonPathOf` / `familyOfRun`）。`report-actions.ts` 里另外那几件
 *  （`indexReportRuns` / `loadReportRuns` / `findReportRun` / `ReportRunIndex`）结构上也是中性的，
 *  但它们与「我的作品页」「导出」那几件绑着，搬过来是另一轮的事——**别为了对称在这两件旁边
 *  再抄一份**。
 */
import { artifactFamilyOf, type ArtifactFamily, type RunRecord } from '@gongweidazi/shared'
import { basename } from './path'

/** 这份 run 的**基准定义路径**（树里那份 `.json`）。定义只有一份，就在项目树里：
 *  新 run 的 `run.reportPath` 直接指向它（发布时由 `publishReportArtifacts` 写进去）；
 *  老 run 的 `reportPath` 还指着旧方案下 `<shareDir>/<runId>/report.json` 那份副本，
 *  这时按 `reportArtifacts` 里的 `out/<报表名>.json` 去 `outputFiles` 里找同名项——
 *  就是 land() 落进树的那份。两边都找不到才回落 reportPath，让调用方的 exists 预检去判失败。
 *
 *  **文档那一族命中的是最后那一句回落**：它的 `reportArtifacts` 里只有快照那一件
 *  （`.json` 由 `place()` 直接写进树），前两段对它恒不命中，`run.reportPath` 就是答案。 */
export function artifactJsonPathOf(run: RunRecord): string | undefined {
  const rel = (run.reportArtifacts ?? []).find((a) => a.toLowerCase().endsWith('.json'))
  const name = rel ? basename(rel) : undefined
  const hit = name ? (run.outputFiles ?? []).find((f) => f.name === name) : undefined
  return hit?.path ?? run.reportPath
}

/** 这份 run 落的是哪一族的产物。**从产物清单里那一件快照的后缀认**（`artifactFamilyOf`，
 *  后缀表只有一份）——定义那份 `.json` 认不出族（表里没有 `.json`），所以认的是 `reportArtifacts`。
 *
 *  认不出来的（没有 `reportArtifacts` 的老 run、或清单里一件都没有）**回落 `report`**：
 *  认不出族的老 run 其产物全是报表（`familyOfDoc` 对「没写判别位」的兜底同此）。
 *
 *  **这里读的是快照后缀，不是定义里的判别位**：判据是「这份 run 落了哪一族的产物」，
 *  而产物那一件叫 `.rptw` / `.docw` / `.pptw`。定义那份 `.json` 三族同名同后缀，
 *  从它身上问不出族——真要问，去问判别位（`familyOfDoc`），那是另一件事。
 *  （判别位方案落地后报表定义**也写** `"kind": "rptw"` 了，见 `docs/ARTIFACT-KIND-PLAN.md`；
 *  这条回落与它无关，它护的是判别位出现之前的那些老 run。） */
export function familyOfRun(run: RunRecord): ArtifactFamily {
  for (const a of run.reportArtifacts ?? []) {
    const f = artifactFamilyOf(a)
    if (f) return f
  }
  return 'report'
}
