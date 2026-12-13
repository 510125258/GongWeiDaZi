/** **自动保存后不许把卡片取消选中**（用户口径 2026-10-17：
 *
 *  > 「选择维度或指标后自动取消选择卡片了」
 *
 *  真因不在维度/指标那两个下拉里：保存成功后 `FilePreviewPanel.reloadDesignerSource` 换了一份
 *  `source.doc`，设计器那条「采纳外部改动」的 effect 把它认成外部改动 → `emptyEdit(source.doc)`
 *  → `edit.compId = null` → 下面那条同步 effect 把 `selectedId` 也清成 null。
 *  **每存一次都会发生**，只是选维度/指标恰好是最常触发保存的动作。
 *
 *  两条边界一起钉住：
 *  ① **自己刚存完换回来的那份**不是外部改动（多出来的只是 sidecar 回写的 `datasetId`/`dataHash`），
 *     保留草稿（撤销栈、选中），只换已保存基准；
 *  ② 真·外部改动（AI 写回）换草稿时，**同一个 id 还在新文档里就继续选着**，当前页同理。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')

describe('保存回声不取消选中（2026-10-17）', () => {
  it('保存前打「自己刚存过」的戳（父组件随后会换一份回写过字段的 source.doc）', () => {
    const at = src.indexOf('saveEchoRef.current = Date.now()')
    expect(at).toBeGreaterThan(-1)
    // 戳必须在 `await onSaved` **之前**：落在后面的话，父组件换源先跑，effect 读到的还是旧戳
    expect(src.indexOf('await onSaved(r.run)')).toBeGreaterThan(at)
  })

  it('采纳 effect：自己刚存完 → 保留草稿（选中与撤销栈），只换已保存基准', () => {
    expect(src).toContain('Date.now() - saveEchoRef.current < 5000')
    expect(src).toContain('setEdit((s) => ({ ...s, doc: source.doc }))')
  })

  it('真·外部改动：选中与当前页能留就留', () => {
    expect(src).toContain('const keepComp = selectedIdRef.current')
    expect(src).toContain('setEdit(emptyEdit(source.doc, keepPage, keepComp))')
    // 反证：不许退回「无条件 emptyEdit(source.doc)」——那会把选中清掉
    expect(src).not.toContain('setEdit(emptyEdit(source.doc))')
  })
})
