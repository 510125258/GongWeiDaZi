/** **折行分段器**（`ReportPanelKit` 的 `SegRows`；用户 2026-09-28 报「对比以及排序的控件挤一行
 *  显示不全」）。折法那一份是纯函数，这里逐个数对拍；两个**落点**（对比那一档、排序那一排）照本仓
 *  的老写法读源码守形状——面板没有组件测试基建。
 *
 *  坏掉时的样子都不报错：折错（4 项折成 1+3）屏幕上只是三排空着一大截；漏掉一个落点则那一排
 *  照旧把每个词吃成「不… 标… 本…」，而 `.tsx` 里看着一切正常。 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { segRowSplits } from './report-seg-rows'

describe('折行分段器：一排摆不下时怎么折', () => {
  it('≤3 项一排（那一档与改动前逐像素相同）', () => {
    // 指标卡那颗「无对照 / 固定值 / 同期」、行距、表头、条样式都是这一条路
    expect(segRowSplits(1)).toEqual([1])
    expect(segRowSplits(2)).toEqual([2])
    expect(segRowSplits(3)).toEqual([3])
  })

  it('4 项起折两排，且**均衡**地分（不是塞满一排再另起一排）', () => {
    // 4 = 对比那一档（无对照 / 固定值 / 第二个指标 / 同期）
    expect(segRowSplits(4)).toEqual([2, 2])
    // 5 是余数落在**前一排**那一档（3+2，不是 2+3——多数在上，看着稳）
    expect(segRowSplits(5)).toEqual([3, 2])
    // 6 = 排序那一排（不排 / 标签 / 本期 / 对照 / 差额 / 差额率）
    expect(segRowSplits(6)).toEqual([3, 3])
    // 反面：塞满那种折法是 6 → [5, 1]，第二排只剩「差额率」孤零零一个
    expect(segRowSplits(6)).not.toEqual([5, 1])
  })

  it('每排都装得下最长的那个词（右栏内容宽 225 这一档）', () => {
    // 一项最少分到 225/3 = 75；最长的是「第二个指标」84 与「差额率」56——4 项那档
    // 一排 2 个（每项 111）刚好装下 84，6 项那档一排 3 个（每项 74）装下 56。
    for (const n of [4, 5, 6]) {
      const widest = Math.max(...segRowSplits(n))
      expect(225 / widest, `${n} 项那排每项只分到 ${(225 / widest).toFixed(1)}`).toBeGreaterThanOrEqual(74)
    }
  })

  it('0 项不折出一只空轨道', () => {
    expect(segRowSplits(0)).toEqual([])
  })
})

describe('折行分段器：两个落点都换上了', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')
  const kit = readFileSync(new URL('../components/ReportPanelKit.tsx', import.meta.url), 'utf8')

  it('组件本身：折法**只有一处**（`lib/report-seg-rows.ts`），两排共用一只灰底轨道', () => {
    expect(kit).toContain("import { segRowSplits } from '../lib/report-seg-rows'")
    expect(kit).toContain('const splits = segRowSplits(options.length)')
    // 两排以上时底色盖成透明（外面那只轨道才是底色），一排时**原样**（不套壳）
    expect(kit).toContain('style={rows.length > 1 ? SEG_TRACK_ROW : undefined')
    expect(kit).toContain("return rows.length === 1 ? one(options) : <div style={SEG_TRACK}>{rows.map((r, i) => one(r, i))}</div>")
    // 折法不许在这份文件里再写一遍（两个数迟早分家）
    expect(kit).not.toContain('Math.ceil(options.length / 2)')
  })

  it('对比那一档（4 项）与排序那一排（6 项）挂的都是它', () => {
    for (const value of ["value={spec.kind}", "value={spec.sort?.by ?? ''}"]) {
      const at = panel.indexOf(value)
      expect(at, `${value} 不在面板里了`).toBeGreaterThan(-1)
      // 往上看一小段：这个 `value` 属于 `<SegRows`，不是 `<Segmented`
      expect(panel.slice(Math.max(0, at - 400), at)).toContain('<SegRows')
    }
    // 反面：那两处**不再**是整宽 `Segmented`（换回旧写法这一条就红）
    // ⚠️ 这两条**不认 `size`**（`[\s\S]{0,60}?` 跨行）：`size` 那一位 2026-10-14 翻过两次，
    //    钉死它的话这两条反面判据会跟着空转/变红，而它们要守的是「那两处**不再**是整宽 Segmented」。
    expect(panel).not.toMatch(/<Segmented[\s\S]{0,60}?value=\{spec\.kind\}/)
    expect(panel).not.toMatch(/<Segmented[\s\S]{0,60}?value=\{spec\.sort\?\.by \?\? ''\}/)
  })
})

/* ------------------------------ 卡片头那一档对齐（2026-10-14） ------------------------------ */

describe('🔴 卡片头的对齐：**四档、头一档是「自动」**', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

  it('「自动」是**缺省**（四档的头一档），不是「左」', () => {
    // 缺省写成 left 的话，一份没配过的报表里这一格会假装作者选过「左」，
    // 而报表级那一档（`report.headAlign`）那时根本不生效——两边都说得出理。
    expect(panel).toContain("value={comp.head?.align ?? 'auto'}")
    expect(panel).toContain("(['auto', 'left', 'center', 'right'] as const)")
  })

  it('🔴 选「自动」= **删键**（跟随报表级那一档；本仓口径：清除就是把字段删空）', () => {
    expect(panel).toContain("setHead({ align: v === 'auto' ? undefined : (v as ReportAlign) })")
  })
})
