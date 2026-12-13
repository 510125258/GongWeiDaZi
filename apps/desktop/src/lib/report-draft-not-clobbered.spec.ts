/** **存盘途中改的那一下不许被抹掉**——报表设计器里两处「异步回来之后拿旧快照写回」的地雷。
 *
 *  用户口径 2026-10-09：「新建或删除视图的时候，列表会自己多出来行」，追下去是
 *  「**正文和视图都有问题，创建删除都不正常**」+「**新建会自动多出来，删除后又可能恢复**」。
 *  两句话描述的是同一件事的两个方向：**保存是异步的，而回来的那一份是发起保存那一刻的快照**。
 *
 *  ① 换报表那条 effect 从前比的是**内容**（`JSON.stringify(s.doc) === JSON.stringify(base)`），
 *     背后压着一个不成立的假设：「保存之后父组件换回来的源，是同一份内容」。人在保存往返期间
 *     又建/删了一页 ⇒ 回来的 `base`（旧快照）与新草稿必然不同 ⇒ 当场被判成「换了一份报表」，
 *     连同撤销栈一起 `emptyEdit` 抹掉。**真机复现**：起点 6 行 → 建一页 7 →（存盘在飞）再建一页 8
 *     → **落定回 7**，第二次建的那一页凭空消失；反向就是删掉的行又回来。
 *     判据改成**报表身份**（`run.id`）之后，同一趟复现落定在 8。
 *
 *  ② 同一类毛病还有一处：`save()` 拿 `stamped`（发起这一刻的快照）写回草稿。写回那一步必须
 *     **认人**——草稿要是已经往前走了（`draftRef.current !== draftAtSave`），写回等于抹掉那一改动。
 *
 *  为什么值得一条断言：**坏掉时屏幕上看得出来、控制台却一句话都没有**，而它是长句注释底下
 *  一行代码的形状（重构时最容易顺手改回「比内容」）。本仓只测 lib、没有组件测试基建
 *  （见 CONTAINER-PLAN §8），所以同 `report-panel-chrome.spec.ts` / `canvas-press-refocus.spec.ts`
 *  的写法：读源码守形状。
 *
 *  ⚠️ 端点**一律取语法结构**、并把端点本身单断言一次：`indexOf` 一落空就回 −1、切片成空串，
 *  下面每条 `not.toContain` 会一起变绿——本仓踩过两次的老坑。这份 spec 也把 CRLF 归一了再切。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8').replace(
  /\r\n/g,
  '\n',
)

/** ① 换报表那条 effect：从 `runIdRef` 那两行起、到它的依赖数组那一行为止。 */
const atRunIdRef = src.indexOf('const runIdRef = useRef(run.id)')
const atEffectDep = src.indexOf('}, [run.id, base, pageId, selectedId])', atRunIdRef)
const switchEffect = src.slice(atRunIdRef, atEffectDep)

/** ② `save()` 里「盖阶梯 → 认人 → 写回」那一段。 */
const atStamped = src.indexOf('const stamped = drillStampChains(draft, kindsBySource)')
const atWriteback = src.indexOf('update(stamped)', atStamped)
const saveTail = src.slice(atStamped, atWriteback)

describe('异步保存回来的旧快照不许盖掉手上的草稿', () => {
  it('两处端点都切得出来（端点落空了下面全是假绿）', () => {
    expect(atRunIdRef).toBeGreaterThan(0)
    expect(atEffectDep).toBeGreaterThan(atRunIdRef)
    expect(atStamped).toBeGreaterThan(0)
    expect(atWriteback).toBeGreaterThan(atStamped)
  })

  it('换报表的判据是身份（run.id），不是内容', () => {
    expect(switchEffect).toContain('runIdRef.current === run.id')
    // 判据就是这一条：比内容的老写法一回来，保存途中建的页当场消失
    expect(switchEffect).not.toContain('JSON.stringify')
    // 换报表那一刻的初值仍从外面取（它们只在这一趟里读，不进依赖判据）
    expect(switchEffect).toContain('emptyEdit(base, pageId, selectedId)')
  })

  it('写回草稿前先认人：草稿没动过才写', () => {
    // 发起保存那一刻手上的那份（下面那一句拿它认人）
    expect(saveTail).toContain('const draftAtSave = draft')
    // 写完这两条才允许 `update(stamped)`（位置本身就是判据：切片收在它前面）
    expect(saveTail).toContain('stamped !== draftAtSave')
    expect(saveTail).toContain('draftRef.current === draftAtSave')
  })
})
