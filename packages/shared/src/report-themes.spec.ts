/**
 * 内置报表主题表的两条硬约束：**恰好 60 套**、**色号都是合法 hex**。
 *
 * 为什么要钉：这张表是拿眼睛配出来的（不是算出来的），最容易出的两类错分别是
 * "少写/多写一行"与"手滑打错一个色号"——后者在界面上只表现成"这套看着怪"，查不出来。
 */
import { describe, expect, it } from 'vitest'
import { REPORT_THEMES, THEME_AUTO, THEME_AUTO_LABEL, THEME_COUNT, THEME_GROUPS, themeById, themeByName, themesByGroup } from './report-themes.js'

const HEX = /^#[0-9A-Fa-f]{6}$/

describe('内置报表主题表', () => {
  it('恰好 96 套（THEME_COUNT 与数据一致）', () => {
    expect(REPORT_THEMES).toHaveLength(96)
    expect(REPORT_THEMES).toHaveLength(THEME_COUNT)
  })

  it('id 唯一，且没有哪个真主题占用「交给 AI 定」的保留 id', () => {
    const ids = REPORT_THEMES.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).not.toContain(THEME_AUTO)
  })

  it('每套的 6 个色号 + 图表色都是合法 #RRGGBB（打错一个字形就挂在这条上）', () => {
    for (const t of REPORT_THEMES) {
      for (const [k, v] of Object.entries({ bg: t.bg, card: t.card, border: t.border, text: t.text, muted: t.muted, accent: t.accent })) {
        expect(`${t.id}.${k}=${v}`).toMatch(new RegExp(`^${t.id}\.${k}=${HEX.source.slice(1, -1)}$`))
      }
      expect(t.chart.length, `${t.id} 的图表色至少 6 个`).toBeGreaterThanOrEqual(6)
      for (const c of t.chart) expect(`${t.id} chart ${c}`).toMatch(new RegExp(`^${t.id} chart ${HEX.source.slice(1, -1)}$`))
    }
  })

  it('名字、英文名、分组都不空——画廊要显示它们', () => {
    for (const t of REPORT_THEMES) {
      expect(t.name.trim()).not.toBe('')
      expect(t.nameEn.trim()).not.toBe('')
      expect(THEME_GROUPS).toContain(t.group)
    }
  })

  it('八个分组每组**恰好 12 套**、合计 96——画廊一行 6 个，12 正好两行满', () => {
    const groups = themesByGroup()
    expect(groups).toHaveLength(THEME_GROUPS.length)
    for (const g of groups) expect(g.themes.length, `${g.group} 要 12 套才凑满两行`).toBe(12)
    expect(groups.reduce((n, g) => n + g.themes.length, 0)).toBe(96)
  })

  it('themeById 取得到、取不到给 undefined', () => {
    expect(themeById('biz-blue')?.name).toBe('商务蓝')
    expect(themeById(THEME_AUTO)).toBeUndefined()
    expect(themeById('不存在')).toBeUndefined()
  })

  it('没有任何真主题叫「交给 AI 定」——否则它会被当成一套真主题渲染', () => {
    expect(REPORT_THEMES.map((t) => t.name)).not.toContain(THEME_AUTO_LABEL)
    expect(themeByName(THEME_AUTO_LABEL)).toBeUndefined()
  })

  it('themeByName 中英文名都能查到（回显按名字反查色板要用它）', () => {
    expect(themeByName('商务蓝')?.id).toBe('biz-blue')
    expect(themeByName('Business Blue')?.id).toBe('biz-blue')
    expect(themeByName('查不到')).toBeUndefined()
  })
})
