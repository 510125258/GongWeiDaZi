/** 导出面板的**文案键**：代码里要的，两份语言包里都得真落着。
 *
 *  为什么值得单独立一份：客户端屏幕上的字是从**运行时语言包**（API 那份）取的，本地
 *  `i18n/zh-CN.json` 只是冷启动回落。于是「代码里的键名与包里落的键名对不上」这件事在
 *  **中文界面上完全看不出来**——`t()` 拿 `defaultValue` 照样印出一句通顺的中文，只有非中文
 *  用户会看见英文兜底，而包里那个键**永远没人读**。§21.29／§21.30／§21.31 连着三轮各撞一次，
 *  这一轮改动了 10 个键（删 6 / 加 2 / 改 2），所以把这条判据补上。
 *
 *  **往 spec 里抄一份键名是没用的**：代码改名而包没跟，抄的那一份照样绿。所以键名一律从
 *  `ArtifactExportModal.tsx` 的源码里**抠**（`t('ai.report.…')` / `t('ai.doc.…')` 那种字面量）。
 *  模板串拼出来的那两个键（图型名 `ai.report.design.chart.*` / 组件名
 *  `ai.report.design.palette.*`）不在这儿管——它们的键集来自图型表与组件表，另有判据。
 *
 *  **扫的族前缀是 `ai.(report|doc|deck)`**（第 3 期 E 块扩到 doc、第 5 期 E 块扩到 deck）：
 *  这份面板从 `ReportExportModal` 改名、改成**产物级**之后，另外两族的键也住在它的源码里
 *  ——文档族那两句（`ai.doc.exportDocx` / `ai.doc.exportDocxHint`），以及第 5 期 E 块加回来的
 *  演示族那一句（`ai.deck.exportPptxHint`）。只扫 `ai.report.` 的话它们就是
 *  **扫不到 = 永远不查**，而那正是这份 spec 存在的理由（键名对不上在中文界面上看不出来）。
 *  **每加进来一族就得同时补一条阳性对照**（下面那组 `toContain`）：前缀写窄了不会报错，
 *  只会静静地少查——第 5 期 E 块扩 deck 时就是这么发现的。
 *
 *  **散文里别写 `t('ai.report.…')` 这种字样**（注释也不行）：扫描只认形状，认不出那是在讲解
 *  还是在调用，写进去就会被当成一条真键要求两份包里都有（§21.29 那条纪律的同一件事）。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const SRC = readFileSync(new URL('./ArtifactExportModal.tsx', import.meta.url), 'utf8')
/** 只认**字面量**键：`t('ai.report.…')` / `t('ai.doc.…')` / `t('ai.deck.…')`。反引号拼出来的（见文件头）扫不到，也不该扫到。 */
const KEYS = [...SRC.matchAll(/\bt\(\s*'(ai\.(?:report|doc|deck)\.[^']+)'/g)].map((m) => m[1])

/** 按点分路径取值；取不到就给 `undefined`（不是抛）。 */
function pick(bag: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, seg) => (o as Record<string, unknown> | undefined)?.[seg], bag)
}

describe('导出面板的文案键', () => {
  it('扫描本身是活的：抠得出一批键，且包含这一轮改的那几条', () => {
    // 抠不到 = 扫描写坏了（比如面板换了 `t` 的调用写法），这时下面两条会假绿
    expect(KEYS.length).toBeGreaterThanOrEqual(8)
    for (const k of [
      'ai.report.exportScopeHint',
      'ai.report.exportScopeAll',
      'ai.report.exportScopeNone',
      // ⚠️ 2026-10-09：这里原来还钉着 `ai.doc.exportDocxHint` 与 `ai.deck.exportPptxHint`
      // （那两块提示的阳性对照，前缀从 `(report|doc)` 扩到 `(report|doc|deck)` 那次加的）——
      // doc/deck 两族已删，那两块 JSX 连同这两句文案一起去了。
    ]) {
      expect(KEYS).toContain(k)
    }
  })

  it.each([
    ['冷启动回落包', new URL('../i18n/zh-CN.json', import.meta.url)],
    ['api seed（运行时那份的源）', new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url)],
  ])('%s：每一条都是字符串', (_name, url) => {
    const bag: unknown = JSON.parse(readFileSync(url, 'utf8'))
    const missing = KEYS.filter((k) => typeof pick(bag, k) !== 'string')
    expect(missing).toEqual([])
  })

  /** 撤掉的那几个键**不该**还留在包里：留着不会出错，但它会让「代码里有没有人在用」这件事
   *  没法靠 grep 回答（§21.31 撤回落栏时同一条理由）。 */
  it('撤掉的那几个键已经不在包里了', () => {
    for (const url of [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]) {
      const bag: unknown = JSON.parse(readFileSync(url, 'utf8'))
      const gone = ['exportScreen', 'exportScreenOff', 'exportScreenOn', 'exportScreenAuto', 'exportScopePages', 'exportScopeComponents']
      expect(gone.filter((k) => pick(bag, `ai.report.${k}`) !== undefined)).toEqual([])
    }
  })
})
