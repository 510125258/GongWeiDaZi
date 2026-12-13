/** 设计器撤销 / 重做的**纯函数**（2026-09-25）。
 *
 *  钉的是一件事的三种走法：**一步是什么**（`mergeKey`：只有一个叶子、且不是 `layout.*`，
 *  再加时间窗）、**栈怎么动**（推进 / 清未来 / 封顶 / 空栈原样返回），以及
 *  **落点跟着走**（撤销回到改动发生的那一页、选中那张卡——不然撤完屏幕上看不出变化）。
 *  渲染那一侧（按钮可用态、快捷键、把草稿接到 `update` 上）没有组件测试的口子，见
 *  `CONTAINER-PLAN.md` §8。 */
import { describe, expect, it } from 'vitest'
import {
  HISTORY_MAX,
  MERGE_MS,
  canRedo,
  canUndo,
  changedLeafPaths,
  emptyEdit,
  mergeKey,
  recordEdit,
  redoEdit,
  undoEdit,
} from './report-history'
import type { ReportDoc } from './office-client'

function doc(over: Partial<ReportDoc> = {}): ReportDoc {
  return {
    version: '1.0',
    report: { name: '报表' },
    dataSources: [{ id: '数据', datasetId: 'ds' }],
    pages: [
      {
        id: 'p1',
        title: '页一',
        components: [{ id: 'c1', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 } }],
      },
    ],
    ...over,
  }
}

/** 改一个叶子（顶层浅合并，够这一组用）。 */
function withName(name: string): ReportDoc {
  return { ...doc(), report: { ...doc().report, name } }
}

const SEL = { pageId: 'p1', compId: 'c1' }

describe('改动了哪几个叶子（`changedLeafPaths`）', () => {
  it('同一个引用 → 一个路径都不报', () => {
    const d = doc()
    expect(changedLeafPaths(d, d)).toEqual([])
  })

  it('一个叶子：路径带下标，与 `collectFieldPaths` 同形', () => {
    expect(changedLeafPaths(doc(), doc({ report: { name: '新名' } }))).toEqual(['report.name'])
    const a = doc()
    const b = { ...a, pages: [{ ...a.pages![0], title: '页二' }] }
    expect(changedLeafPaths(a, b)).toEqual(['pages[0].title'])
  })

  it('**数到 limit 就收手**（只需要知道「是不是恰好一个」）', () => {
    const a = doc()
    const b = { ...a, version: '2.0', report: { name: 'x' }, pages: [] }
    expect(changedLeafPaths(a, b, 2)).toHaveLength(2)
    expect(changedLeafPaths(a, b, 5).length).toBeGreaterThan(2)
  })

  it('数组长度变了 = 这一个路径变了（加卡 / 删页 / 拖序都走这一支）', () => {
    const a = doc()
    const b = { ...a, pages: [...a.pages!, { id: 'p2', title: '页二', components: [] }] }
    expect(changedLeafPaths(a, b)).toEqual(['pages'])
  })

  it('键多一个 / 少一个都算这一个路径变了（不是「两处」）', () => {
    const a = doc()
    const b = { ...a, report: { name: '报表', theme: 'vivid' } }
    expect(changedLeafPaths(a, b)).toEqual(['report.theme'])
  })
})

describe('一步能合到上一步吗（`mergeKey`）', () => {
  it('只动一个非 `layout.*` 的叶子 → 可合并，键是它的路径', () => {
    expect(mergeKey(doc(), withName('改名'))).toBe('report.name')
  })

  it('**`layout.*` 不可合并**：拖动与缩放永远各算一步', () => {
    const a = doc()
    const moved = { ...a, pages: [{ ...a.pages![0], components: [{ ...a.pages![0].components![0], layout: { x: 1, y: 0, w: 3, h: 2 } }] }] }
    expect(mergeKey(a, moved)).toBe('')
  })

  it('两处以上不可合并（结构性改动各算一步）', () => {
    const a = doc()
    const b = { ...a, version: '2.0', report: { name: 'x' } }
    expect(mergeKey(a, b)).toBe('')
  })
})

describe('记一步与两个栈（`recordEdit` / `undoEdit` / `redoEdit`）', () => {
  it('推一步：栈里存的是**改之前**那份，重做栈清空', () => {
    const s0 = emptyEdit(doc(), 'p1', 'c1')
    const s1 = recordEdit(s0, withName('A'), SEL, 1000)
    expect(s1.past).toHaveLength(1)
    expect(s1.past[0].doc).toBe(s0.doc)          // 「改之前」= 上一份文档本身（不可变替换，不是深拷贝）
    expect(s1.past[0].compId).toBe('c1')         // 落点也一起存
    expect(s1.future).toEqual([])
    expect(canUndo(s1)).toBe(true)
    expect(canRedo(s1)).toBe(false)
  })

  it('文档没变 → 原样返回同一个状态（`setState` 那边会跳过重渲染）', () => {
    const s0 = emptyEdit(doc(), 'p1', 'c1')
    expect(recordEdit(s0, s0.doc, SEL, 1000)).toBe(s0)
  })

  it('同一个叶子上连着打字 → **合成一步**（时间窗内）', () => {
    const s0 = emptyEdit(doc(), 'p1', 'c1')
    const s1 = recordEdit(s0, withName('A'), SEL, 1000)
    const s2 = recordEdit(s1, withName('AB'), SEL, 1200)
    const s3 = recordEdit(s2, withName('ABC'), SEL, 1500)
    expect(s3.past).toHaveLength(1)
    expect(s3.past[0].doc.report.name).toBe('报表')   // 撤回去是打字**之前**那份
    expect(s3.doc.report.name).toBe('ABC')
  })

  it('停了超过 `MERGE_MS` 再改 = 新的一步', () => {
    const s0 = emptyEdit(doc(), 'p1', 'c1')
    const s1 = recordEdit(s0, withName('A'), SEL, 1000)
    const s2 = recordEdit(s1, withName('AB'), SEL, 1000 + MERGE_MS + 1)
    expect(s2.past).toHaveLength(2)
  })

  it('**换一个叶子** = 新的一步（同一个时间窗内也一样）', () => {
    const s0 = emptyEdit(doc(), 'p1', 'c1')
    const s1 = recordEdit(s0, withName('A'), SEL, 1000)
    const other = { ...withName('A'), version: '1.1' }
    const s2 = recordEdit(s1, other, SEL, 1100)
    expect(s2.past).toHaveLength(2)
  })

  it('拖动那两下连着来也各算一步（`layout.*` 不可合并）', () => {
    const a = doc()
    const moved = (x: number): ReportDoc => ({
      ...a,
      pages: [{ ...a.pages![0], components: [{ ...a.pages![0].components![0], layout: { x, y: 0, w: 3, h: 2 } }] }],
    })
    const s0 = emptyEdit(a, 'p1', 'c1')
    const s1 = recordEdit(s0, moved(1), SEL, 1000)
    const s2 = recordEdit(s1, moved(2), SEL, 1100)
    expect(s2.past).toHaveLength(2)
  })

  it('撤销：退回上一步的**文档与落点**，当前这份进重做栈', () => {
    const s0 = emptyEdit(doc(), 'p1', 'c1')
    const s1 = recordEdit(s0, withName('A'), { pageId: 'p9', compId: 'c7' }, 1000)
    const back = undoEdit(s1)
    expect(back.doc.report.name).toBe('报表')
    expect(back.pageId).toBe('p1')
    expect(back.compId).toBe('c1')
    expect(canRedo(back)).toBe(true)
    const again = redoEdit(back)
    expect(again.doc.report.name).toBe('A')
    expect(again.pageId).toBe('p9')      // 重做把落点也带回那一步
    expect(again.compId).toBe('c7')
  })

  it('空栈上撤销 / 重做原样返回（按钮那边据此置灰，这里兜住第二次）', () => {
    const s0 = emptyEdit(doc(), 'p1', 'c1')
    expect(undoEdit(s0)).toBe(s0)
    expect(redoEdit(s0)).toBe(s0)
  })

  it('撤销之后再改 = 新的一步，且**不与撤销前那一步合并**；重做栈清空', () => {
    const s0 = emptyEdit(doc(), 'p1', 'c1')
    const s1 = recordEdit(s0, withName('A'), SEL, 1000)
    const back = undoEdit(s1)
    // 紧接着（同一时间窗内）改回同一个叶子：`at` 归零，所以**不合并**
    const s2 = recordEdit(back, withName('B'), SEL, 1050)
    expect(s2.past).toHaveLength(1)
    expect(s2.future).toEqual([])
  })

  it('封顶：超过 `HISTORY_MAX` 步丢最旧的', () => {
    let s = emptyEdit(doc(), 'p1', 'c1')
    for (let i = 0; i < HISTORY_MAX + 20; i += 1) s = recordEdit(s, withName(`n${i}`), SEL, 1000 + i * (MERGE_MS + 1))
    expect(s.past).toHaveLength(HISTORY_MAX)
  })
})
