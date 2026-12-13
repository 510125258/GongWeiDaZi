/** **预览里的图表不许隔一会儿闪一下**（用户口径 2026-10-17）。
 *
 *  真因：`ReportDesigner` 把 `states` 摊成 `values` 时**每渲染一次现造一个对象**
 *  （`Object.fromEntries(...)`），而 `ReportPreviewFrame` 的增量推送判据是按**引用**比
 *  `report` / `values`。于是随便一次重渲染（自动保存翻状态、悬停、拖拽……）都判「值变了」→
 *  把整份正文与图表 option 重推一遍 → ECharts 重新 setOption，读者看到的就是周期性闪烁。
 *
 *  这条源扫描钉住：值表必须是 `useMemo(..., [states])`。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')
const frame = readFileSync(new URL('../components/ReportPreviewFrame.tsx', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')

describe('预览闪烁：值表按 states 记忆', () => {
  it('`values` 是 memo 出来的（不是每渲染一个新对象）', () => {
    expect(designer).toContain('const values: SnapshotValues = useMemo(')
    // 依赖只能是 states：挂 draft 的话拖一次版式又推一遍，挂空数组则取数后不更新
    expect(designer).toMatch(/const values: SnapshotValues = useMemo\([\s\S]*?\[states\],/)
  })

  it('预览那边的推送判据仍是**按引用**比（同引用就不推）', () => {
    expect(frame).toContain('shown.report === report && shown.values === values')
  })
})
