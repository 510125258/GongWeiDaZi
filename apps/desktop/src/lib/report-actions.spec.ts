/** 导出链的两条纯逻辑：水印拼装 + 菜单 key ⇄ kind。
 *
 *  导出面板 2026-10-18 撤掉了版式 / 页名两行：页面相关的设置直接取「页面」tab 上的定义
 *  （`report.view`；页名恒出），所以「按导出类型记一份」的存取连同它的测试一起删了。
 *  `runReportExport` 只在最后那一组里碰一下它的第一句（kind 校验，在任何 I/O 之前就抛）——
 *  再往下走一路牵到 Tauri 与画布，node 环境里走不动。
 */
import { describe, expect, it } from 'vitest'
import {
  buildWatermark,
  EXPORT_KEY_PREFIX,
  REPORT_EXPORT_KINDS,
  reportExportKindOfKey,
  runReportExport,
} from './report-actions'
import { todayIso } from './report-text'

describe('水印：编号现取、句子一处拼好', () => {
  const TPL = '本件为 {name} 于 {date} 专阅 · {id}'
  const NOW = new Date('2026-09-25T10:20:30Z')

  it('三个占位符都填上：名字是作者的、日期是导出当天、编号是这一份的', () => {
    const wm = buildWatermark('华东大区', TPL, NOW)
    expect(wm.text).toBe('华东大区')
    expect(wm.line).toBe(`本件为 华东大区 于 ${todayIso(NOW)} 专阅 · ${wm.id}`)
    expect(wm.line).not.toContain('{')
  })

  it('编号形如 `SP-<年月日>-<4 位十六进制>`，日期部分与句子里的日期同一天', () => {
    const wm = buildWatermark('张三', TPL, NOW)
    expect(wm.id).toMatch(/^SP-\d{8}-[0-9A-F]{4}$/)
    expect(wm.id).toBe(`SP-${todayIso(NOW).replace(/-/g, '')}-${wm.id.slice(-4)}`)
    // 页脚那句里的号与 `id` 是**同一个**：对账时按 id 搜产物，页脚与瓦片都必须搜得到
    expect(wm.line.endsWith(wm.id)).toBe(true)
  })

  it('两次导出两个号（导出十份给十个人，十份的号必须互不相同）', () => {
    const ids = new Set(Array.from({ length: 40 }, () => buildWatermark('张三', TPL, NOW).id))
    // 4 位十六进制 = 65536 种：40 次里撞上的概率约 1.2%，所以这条是**概率性的**——
    // 它的真实作用是拦住「忘了现取、直接写死一个常量」那种改法（那种情况恒撞）
    expect(ids.size).toBeGreaterThan(35)
  })

  it('作者名里的占位符不会被二次替换（名字里写了 `{date}` 也照原样印上去）', () => {
    const wm = buildWatermark('{date}组', TPL, NOW)
    expect(wm.text).toBe('{date}组')
    expect(wm.line).toContain('本件为 {date}组 于')
  })
})

/** 导出菜单的 **key ⇄ kind** 那一对（2026-10-14）。
 *
 *  为什么值得单独立一份：这条链坏起来**全静默**。右栏那颗「导出 ⌄」发给调用方的不是 `kind`
 *  而是**菜单项 key**（`export-png`），拿它当 kind 用，`runReportExport` 里两个 `===` 都不成立，
 *  于是**任何** kind 都顺着末尾那条 PDF 分支流出去 —— 菜单上点「导出长图」和「导出 HTML」，
 *  吐出来**都是 PDF**，屏幕上没有一句异常（用户是从「长图怎么是 PDF」倒推回来的）。
 *  用户只撞见长图那一条，HTML 那条同样是坏的：**同一处 `as` 管着两项**。 */
describe('导出菜单的 key ⇄ kind（2026-10-14：长图导成 PDF）', () => {
  it('解得出：`export-<kind>` 四种都回得来', () => {
    expect(reportExportKindOfKey('export-html')).toBe('html')
    expect(reportExportKindOfKey('export-png')).toBe('png')
    expect(reportExportKindOfKey('export-pdf')).toBe('pdf')
    expect(reportExportKindOfKey('export-cards')).toBe('cards')
  })

  it('拼法与解法是同一处（前缀改了，两边一起改）', () => {
    for (const k of REPORT_EXPORT_KINDS) expect(reportExportKindOfKey(`${EXPORT_KEY_PREFIX}${k}`)).toBe(k)
  })

  it('🔴 解不出来给 `null`，绝不给「最像的那个」', () => {
    // 这一条是**阴性对照**：老那版 `key as ReportExportKind` 对任何字符串都「成功」，
    // 于是 `export-png` 一路当成了 pdf 之外的东西、又两个都不等于，最后出成 PDF。
    expect(reportExportKindOfKey('png')).toBeNull() // 少了前缀
    expect(reportExportKindOfKey('export-xlsx')).toBeNull() // 前缀对了、kind 不认识
    expect(reportExportKindOfKey('export-')).toBeNull()
    expect(reportExportKindOfKey('')).toBeNull()
    expect(reportExportKindOfKey('预览')).toBeNull()
  })

  it('🔴 `runReportExport` 第一句就验 kind：不认识的当场炸，绝不拿一份 PDF 去顶', async () => {
    // 传的正是那个缺陷里的真值（菜单 key 原样当 kind）。labels 给空对象：这一验在**任何 I/O
    // 之前**，压根走不到用 labels 的地方 —— 真要是走到了，拿到的是 Tauri 的报错，这条就红。
    await expect(
      runReportExport('export-png' as never, { projectId: 'p', reportPath: 'x.irt' }, {} as never),
    ).rejects.toThrow(/未知的导出格式/)
  })
})
