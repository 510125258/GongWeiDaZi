/** 三张导出表那几格**文案键**：代码里写的那一个，两份语言包里都得真落着；以及
 *  **演示那一格不许吃报表那句「导出长图」**（第 4 期 G 块真机走查现场发现的缺陷，见下）。
 *
 *  为什么值得单独立一份：与 `ArtifactExportModal.spec.ts` 同一条——客户端屏幕上的字是从**运行时
 *  语言包**（API 那份）取的，本地 `i18n/zh-CN.json` 只是冷启动回落。所以「代码里写的键名」与
 *  「包里落的键名」对不上时，中文界面照样印出一句通顺的话，只有非中文用户会看见一枚键名。
 *
 *  **往 spec 里抄一份键名是没用的**（改名而不改包，抄的那份照样绿），所以键名一律从
 *  `artifact-export.tsx` 的源码里**抠** `labelKey: '…'` 这种字面量。
 *
 *  ── 「导出长图」那条 ⚠️ ──
 *
 *  这三张表原先共用一个判据：「文案里没有族名就复用」。它对 HTML / PDF 成立，对 PNG **不成立**：
 *  报表与文档的 PNG 默认就是一条长图（`doc-actions.DocExportLayout` 的 `flow`），而**演示只出
 *  一页一张**（母方案拍板 2），产物是 `<名>-1.png`、`<名>-2.png`…。于是一个**不含族名、
 *  却是假的**说法被三族共用，菜单上印着「导出长图」而吐出来的是一叠单页图。
 *
 *  判据因此改成**「这句话对复用它的每一族都成立吗」**，并且把这一格钉在这儿：演示那一格的
 *  `labelKey` 必须是它自己的、且**不许**再等于报表那一格。改回去就红——这是这条判据存在的
 *  全部理由（屏幕上完全看不出来，只是菜单撒了个谎）。 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { REPORT_EXPORT_KINDS } from '../lib/report-actions'

const SRC = readFileSync(new URL('./artifact-export.tsx', import.meta.url), 'utf8')
const DESIGNER = readFileSync(new URL('./ReportDesigner.tsx', import.meta.url), 'utf8')

const CLIENT = new URL('../i18n/zh-CN.json', import.meta.url)
const SEED = new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url)

/** 按点分路径取值；取不到给 `undefined`（不是抛）。 */
function pick(bag: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, seg) => (o as Record<string, unknown> | undefined)?.[seg], bag)
}

/** 源码里那几张表各自那一段（从常量名到它那个 `]`）——**按表切**，
 *  这样「演示那一格用了哪个键」问得出来，而不是只知道整份文件里出现过哪些键。 */
function tableOf(name: string): string {
  const i = SRC.indexOf(`export const ${name}`)
  if (i < 0) throw new Error(`源码里没有 ${name}`)
  const j = SRC.indexOf('\n]', i)
  if (j < 0) throw new Error(`${name} 那一段没找到结尾`)
  return SRC.slice(i, j)
}

const labelKeysOf = (table: string) => [...table.matchAll(/labelKey:\s*'([^']+)'/g)].map((m) => m[1])

const KEYS = labelKeysOf(tableOf('REPORT_EXPORT_ITEMS'))

describe('导出表的文案键', () => {
  it('扫描本身是活的：这张表抠得出四格', () => {
    // 抠不到 = 扫描写坏了（比如表换成了别的写法），这时下面那条会假绿。
    expect(KEYS).toHaveLength(4)
  })

  it('每一个键在**两份**语言包里都是一句真文案', () => {
    for (const url of [CLIENT, SEED]) {
      const j = JSON.parse(readFileSync(url, 'utf8')) as unknown
      for (const k of KEYS) {
        const v = pick(j, k)
        expect(typeof v, `${url.pathname} 缺 ${k}（或它不是一句文案）`).toBe('string')
        expect(v as string, `${url.pathname} 的 ${k} 是空的`).not.toBe('')
      }
    }
  })

  // ⚠️ 2026-10-09：这份 spec 原来还有三条围着**另外两张表**转的判据——
  // ① 「演示的 PNG 走自己那一句、不吃报表那句『导出长图』」（第 4 期 G 块真机走查抓到的缺陷）；
  // ② 「文档那一族的 PNG 照旧复用报表那句」（①的阴性对照）；
  // ③ 「演示的 PPTX 走自己的键、且排最后」。
  // doc/deck 两族已删（用户口径「只要报表编辑器」），那两张表与这三条判据一并去了。
  // **哪天恢复那两族，这三条要一起从 `8e1028a^` 捞回来**——它们守的是「那句话对复用它的每一族
  // 都成立吗」这条判据，而它在屏幕上完全看不出来（只是菜单撒了个谎）。
})

/** 2026-10-14：**菜单项 key 与 kind 是一对**（`export-png` ⇄ `png`），而这条链断过一次，
 *  断得**全静默**。
 *
 *  那一头的事：右栏那颗「导出 ⌄」把 antd 发回来的 **key** 原样当 kind 传了下去
 *  （`export-` 前缀从没剥过），`runReportExport` 里 `'html'` / `'png'` 两个 `===` 都不成立，
 *  于是**任何** kind 都顺着末尾那条 PDF 分支流出去 —— 菜单上点「导出长图」和「导出 HTML」，
 *  吐出来**都是 PDF**，屏幕上没有一句异常。用户是从「长图怎么是 PDF」倒推回来的，
 *  而他自己只撞见了其中一条：**同一处 `as` 管着两项**。
 *
 *  解码那半截（`reportExportKindOfKey`）与它的反面都在 `lib/report-actions.ts`，行为由
 *  `report-actions.spec.ts` 那组用例真跑着钉；这里补两条**只有跨文件才看得见**的：
 *  ① 这张表的 kind 与 lib 那份 `REPORT_EXPORT_KINDS` 一种不差（两处各写一份就会漂：
 *    表里多一种而 lib 不认 ⇒ 菜单点了没反应）；② 调用方那一处**解** key、没有硬断言。 */
describe('导出菜单的 kind：表、lib、调用方三处对齐', () => {
  const KINDS = [...tableOf('REPORT_EXPORT_ITEMS').matchAll(/kind:\s*'([^']+)'/g)].map((m) => m[1])

  it('扫描本身是活的：这张表抠得出四种 kind', () => {
    // 抠不到 = 扫描写坏了（表换了写法），下面那条会假绿
    expect(KINDS).toHaveLength(4)
  })

  it('表里的 kind 与 `REPORT_EXPORT_KINDS` 一种不差（谁的顺序都不算数，比集合）', () => {
    expect([...KINDS].sort()).toEqual([...REPORT_EXPORT_KINDS].sort())
  })

  /** `onPick` 那一小段（到它自己的 `}}` 为止）。**按形状抠**，不按行号。 */
  function onPickSeg(): string {
    const anchor = 'onPick={(key)'
    // 🔴 端点先钉住：抠不到时 `indexOf` 给 -1、`slice(-1, …)` 拿到的是**文件尾巴**，
    // 下面两条 `toContain` 会一起骗人（这条链上栽过一次的就是这种假绿）
    expect(DESIGNER.split(anchor).length - 1, '「导出 ⌄」那颗的 onPick 不是恰好一处').toBe(1)
    const i = DESIGNER.indexOf(anchor)
    const j = DESIGNER.indexOf('}}', i)
    expect(j, 'onPick 那一段没找到结尾').toBeGreaterThan(i)
    return DESIGNER.slice(i, j + 2)
  }

  it('调用方那处调的是**解码**函数', () => {
    expect(onPickSeg()).toContain('reportExportKindOfKey(key)')
  })

  it('阴性对照：那处**不许**再把 key 硬断言成 kind', () => {
    // 断言能骗过类型，骗不过运行期那两个 `===` —— 这就是 2026-10-14 那个缺陷的全部成因
    expect(onPickSeg()).not.toContain('as ReportExportKind')
  })
})
