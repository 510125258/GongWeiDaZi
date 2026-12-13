/** 三族共用的 run 层小工具：**这份产物是哪一族的、它的定义在哪**。
 *
 *  两件都小，但各自的**错法都不报错**，所以各钉一组：
 *
 *  ① `familyOfRun` 决定「点设计开哪一个设计器」「右键给不给导出那四项」。认错族的症状是
 *     **开错编辑器**——一份文档被塞进报表设计器，屏幕上是一片空画布加一屏「缺 dataSources」，
 *     而代码里任何地方都不抛错。认不出来的（老 run）**必须回落报表**：存量产物全是报表，
 *     回落成别的就是把所有老用户在树上那份「设计报表」一起干掉。
 *  ② `artifactJsonPathOf` 是**读定义 / 重出 / 导出**三处共用的口径（都从树里那份 `.json` 读）。
 *     返回错路径的症状是「找不到文件」，而它长得跟「文件真没了」一模一样。
 *
 *  阴性对照（§6.3）：把 `familyOfRun` 里那句回落从 `'report'` 改成 `'doc'` → 只该红
 *  「认不出来回落报表」那一组；把 `artifactJsonPathOf` 里 `basename` 那一步去掉
 *  （拿整条相对路径去 `outputFiles` 里比名）→ 只该红「按名字找」那一条。
 */
import { describe, expect, it } from 'vitest'
import { artifactJsonPathOf, familyOfRun } from './artifact-run'
import type { ProjectFileItem, RunRecord } from '@gongweidazi/shared'

/** 一份最小的 run。**只写要测的那几个字段**，其余留空——这个模块只读 `reportArtifacts` /
 *  `outputFiles` / `reportPath` 三处，多写一个字段就等于多一处会过期的料。 */
function run(patch: Partial<RunRecord> = {}): RunRecord {
  return { id: 'r1', projectId: 'p1', status: 'done', createdAt: '', inputFileIds: [], outputs: [], ...patch }
}

/** 树里的一份文件。只有 `name` 与 `path` 参与判定，其余字段给个够用的值。 */
const file = (name: string, path: string): ProjectFileItem => ({
  id: `f_${name}`,
  name,
  path,
  kind: 'other',
  size: 1,
  status: 'ready',
  createdAt: '',
})

describe('familyOfRun：从产物清单里那一件快照的后缀认族', () => {
  it('只剩报表一族：认后缀表里那一个（`.irt`）', () => {
    // ⚠️ 2026-10-09：原来这里是「三族各认各的」——doc/deck 两族与 `.rptw`/`.rpt`/`.docw`/`.pptw`
    // 一起删了（用户口径「这些要直接删除」），后缀表只剩 `.irt` 一个。
    expect(familyOfRun(run({ reportArtifacts: ['out/销售.irt'] }))).toBe('report')
  })

  it('**清单里那件 `.json` 认不出族**（后缀表里没有 `.json`），认的是同批的快照那一件', () => {
    expect(familyOfRun(run({ reportArtifacts: ['out/说明书.json', 'out/说明书.irt'] }))).toBe('report')
    expect(familyOfRun(run({ reportArtifacts: ['out/销售.json', 'out/销售.xlsx', 'out/销售.html'] }))).toBe('report')
  })

  it('🔴 删掉的那几个后缀**不再被认出来**（于是走「认不出回落报表」那条兜底，不再是 doc/deck）', () => {
    // 原来这一条写的是「存量后缀照样认得出来」（`.rpt` / `.html` → report）。2026-10-09 那份口径
    // 把 `.rpt`/`.rptw` 从表里删了、`.html` 从来只配对不认身份，而 `.docw`/`.pptw` 更是整族没了。
    // **返回值恒是 ArtifactFamily**（这个函数最后一行就是 `return 'report'`），所以判据只能是
    // 「它们再也认不出**别的**族」——`doc` / `deck` 这两个答案从今天起不可能出现。
    for (const n of ['out/旧报表.rpt', 'out/旧报表.rptw', 'out/旧报表.html', 'out/说明书.docw', 'out/发布会.pptw']) {
      expect(familyOfRun(run({ reportArtifacts: [n] })), n).toBe('report')
    }
  })

  it('**认不出来一律回落报表**：没有清单的老 run、清单里一件都认不出的', () => {
    expect(familyOfRun(run())).toBe('report')
    expect(familyOfRun(run({ reportArtifacts: [] }))).toBe('report')
    expect(familyOfRun(run({ reportArtifacts: ['out/说明书.json'] }))).toBe('report')
    expect(familyOfRun(run({ reportArtifacts: ['out/说明.txt'] }))).toBe('report')
  })

  it('清单里认得出的那一件才算（认不出的跳过，别拿 `.json` 去猜族）', () => {
    // ⚠️ 2026-10-09：原来这条举的是「报表与文档混着」——doc/deck 已删，改成
    // 「认不出的 `.json` 在前、认得出的 `.irt` 在后」这同一条纪律。
    expect(familyOfRun(run({ reportArtifacts: ['out/说明.txt', 'out/说明书.irt'] }))).toBe('report')
  })

  it('真 Office 文件绝不能被抢成 doc / deck 族', () => {
    expect(familyOfRun(run({ reportArtifacts: ['out/合同.docx'] }))).toBe('report')
    expect(familyOfRun(run({ reportArtifacts: ['out/讲稿.pptx'] }))).toBe('report')
  })
})

describe('artifactJsonPathOf：树里那份定义', () => {
  it('新 run：`outputFiles` 里有同名那件 → 取它的**绝对路径**（`reportPath` 那一路在老方案下指着 shareDir 副本）', () => {
    const r = run({
      reportPath: 'F:/share/r1/report.json',
      reportArtifacts: ['out/销售分析.json', 'out/销售分析.rptw'],
      outputFiles: [file('销售分析.json', 'F:/proj/projects-files/销售分析.json')],
    })
    expect(artifactJsonPathOf(r)).toBe('F:/proj/projects-files/销售分析.json')
  })

  it('**拿的是文件名去比，不是整条相对路径**（`reportArtifacts` 那条带 `out/` 前缀）', () => {
    const r = run({
      reportArtifacts: ['out/销售分析.json'],
      outputFiles: [file('销售分析.json', 'F:/x/销售分析.json')],
    })
    expect(artifactJsonPathOf(r)).toBe('F:/x/销售分析.json')
  })

  it('文档那一族命中的是**最后那句回落**：它的清单里只有快照，`.json` 由 `place()` 直接写进树', () => {
    const r = run({
      reportPath: 'F:/proj/projects-files/说明书.json',
      reportArtifacts: ['out/说明书.json', 'out/说明书.docw'],
      outputFiles: [], // 文档的定义没进 outputFiles
    })
    expect(artifactJsonPathOf(r)).toBe('F:/proj/projects-files/说明书.json')
  })

  it('两边都找不到也回落 `reportPath`（让调用方的 exists 预检去判失败，而不是在这里编一个路径）', () => {
    expect(artifactJsonPathOf(run({ reportPath: 'F:/a/report.json' }))).toBe('F:/a/report.json')
    expect(artifactJsonPathOf(run({ reportPath: 'F:/a/report.json', reportArtifacts: ['out/销售.json'] }))).toBe('F:/a/report.json')
  })

  it('一个都没有 → `undefined`（调用方据此报「找不到定义」，不许返回空串去 `readText`）', () => {
    expect(artifactJsonPathOf(run())).toBeUndefined()
  })

  it('清单里没有 `.json` 那一件时不去 `outputFiles` 里瞎找', () => {
    const r = run({
      reportPath: 'F:/a/report.json',
      reportArtifacts: ['out/销售.rptw'],
      outputFiles: [file('销售.json', 'F:/x/销售.json')],
    })
    expect(artifactJsonPathOf(r)).toBe('F:/a/report.json')
  })

  it('大小写不敏感（后缀那一层的判据与 `artifactFamilyOf` 同一条）', () => {
    const r = run({
      reportPath: 'F:/a/report.json',
      reportArtifacts: ['out/销售.JSON'],
      outputFiles: [file('销售.JSON', 'F:/x/销售.JSON')],
    })
    expect(artifactJsonPathOf(r)).toBe('F:/x/销售.JSON')
  })
})
