/** 报表小卡片的**闭环**（2026-10-17）：AI 改的是定义本身，改完原地写回、屏幕重读。
 *
 *  真机那一轮量到的事：小卡片的输入只有 `.irt` 快照 ⇒ AI 只能改快照、定义一个字没动。
 *  闭环靠三处接力，任一处断了都回到「AI 说改了、屏幕上没变」：
 *  ① 定义随这一轮备料进工作区（`extraInputs`）；
 *  ② 收工时**变了才原地写回**，并把 `run.reportPath` 指过去；
 *  ③ 客户端据此重新读入（`onOutputs → reloadDesignerSource`），设计器不关。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { reportAiContext } from './report-ai-context'
import type { ReportDoc } from './office-client'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

describe('定义摘要里点名那份定义文件', () => {
  it('给了文件名就写「inputs/<名>，就改这一份」', () => {
    const text = reportAiContext({ version: '1.0', report: {}, dataSources: [], pages: [] } as unknown as ReportDoc, '新建报表.json')
    expect(text).toContain('定义文件：inputs/新建报表.json')
    expect(text).toContain('就改这一份')
  })
  it('没给就不写那一行（画布那边不传）', () => {
    const text = reportAiContext({ version: '1.0', report: {}, dataSources: [], pages: [] } as unknown as ReportDoc)
    expect(text).not.toContain('定义文件：inputs/')
  })
})

describe('三处接力都在', () => {
  it('① 备料：`sendAgentTurn` 收 `extraInputs`，拷进 `inputs/`', () => {
    const runner = read('./agent-runner.ts')
    expect(runner).toContain('extraInputs?: { name: string; path: string }[]')
    expect(runner).toContain('extraStaged')
    expect(runner).toContain('await copyFile(e.path, wsPath)')
  })

  it('② 写回：变了才写、写前拍快照、把 `reportPath` 指过去', () => {
    const runner = read('./agent-runner.ts')
    expect(runner).toContain('if (next === prev) continue')
    expect(runner).toContain("snapshotOfFile(this.deps.dataDir, def, 'ai-main'")
    expect(runner).toContain('await writeText(e.srcPath, next)')
    expect(runner).toContain('run.reportPath = e.srcPath')
  })

  it('④ 设计器**采纳**外部改过的定义（没有未保存改动时）—— 否则盘上变了、屏幕上还是旧草稿', () => {
    const designer = read('../components/ReportDesigner.tsx')
    expect(designer).toContain('adoptedRef')
    expect(designer).toContain('setEdit(emptyEdit(source.doc, keepPage, keepComp))')
    // 有未保存改动时**不抢**（`report-draft-not-clobbered`）
    expect(designer).toContain('JSON.stringify(editRef.current.doc) !== JSON.stringify(savedRef.current)')
  })

  it('③ 客户端：定义当附加输入、摘要里点名、读不到新定义也不关设计器', () => {
    const designer = read('../components/ReportDesigner.tsx')
    expect(designer).toContain('extraInputs={defInputsOf(run)}')
    expect(designer).toContain('reportAiContext(source.doc, defNameOf(run), fieldsBySource)')
    const preview = read('../components/FilePreviewPanel.tsx')
    expect(preview).toContain('reloadDesignerSource(next, true)')
  })
})
