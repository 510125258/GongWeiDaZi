/** 回显的**排版口径**（用户 2026-10-02 连提两条）：
 *  1. 「每个勾选的项、自己补的那句话，各自单独占一行」——原来用「、」串成一行，
 *     项一长就挤成一大坨，看不出到底勾了几个；
 *  2. 「不再写『选择：』前缀」——块顶已经有「你的选择」，用户原话是「选择 重样了」。
 *  这两条错了都不报错，只是屏幕上难读——所以用断言钉住。 */
import { describe, expect, it } from 'vitest'
import { confirmEcho } from './choice-block'
import { AI_DECIDES } from './choice-block'

/** 只做插值的假 t：`{ a: 1 }` → 把 {{a}} 换掉（够验行数了）。 */
const t = ((_k: string, o?: Record<string, unknown>) => {
  const dv = String((o?.defaultValue as string) ?? '')
  return dv.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(o?.[k] ?? ''))
}) as unknown as Parameters<typeof confirmEcho>[0]

describe('confirmEcho（回显那几行）', () => {
  it('两个勾选 + 一句补充 → **三行**，且不带「选择：」前缀', () => {
    const out = confirmEcho(t, { picks: ['按门店汇总', '按品类汇总'], instructions: '门店按大区合并' })
    const lines = out.split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe('· 按门店汇总')
    expect(lines[1]).toBe('· 按品类汇总')
    expect(lines[2]).toBe('补充：门店按大区合并')
    expect(out).not.toContain('选择：')
  })

  it('只勾了一个 → 一行（不补空行）', () => {
    expect(confirmEcho(t, { picks: ['只改表头字体'] })).toBe('· 只改表头字体')
  })

  it('什么都没勾没写 → 一句「已确认」（会话里不能凭空多一轮没有痕迹）', () => {
    expect(confirmEcho(t, {})).toBe('（已确认，开始执行）')
  })

  it('取消也算一次回答', () => {
    expect(confirmEcho(t, { cancelled: true })).toBe('（取消，没有确认）')
  })

  it('取消优先于勾选（用户点了取消就是没确认）', () => {
    expect(confirmEcho(t, { cancelled: true, picks: ['A'] })).toBe('（取消，没有确认）')
  })

  it('项里带换行原样留着（用户自己加的项可能多行）', () => {
    const out = confirmEcho(t, { picks: ['第一行\n第二行'] })
    expect(out).toContain('第一行\n第二行')
  })

  /** 「交给 AI 自主决策」在盘上存的是**哨兵值**（`AI_DECIDES`，语言无关），回显要按当前语言渲染。
   *  写反了不报错：中文串会漏进英文界面，而且切语言时留着上一次那句。 */
  it('哨兵值不直接上屏——按当前语言渲染（英文界面下是 Let AI decide）', () => {
    const tEn = ((k: string, o?: Record<string, unknown>) =>
      (k === 'agent.confirm.aiDecides' ? 'Let AI decide' : String(o?.defaultValue ?? '')).replace(
        /\{\{item\}\}/g,
        String(o?.item ?? ''),
      )) as unknown as Parameters<typeof confirmEcho>[0]
    const out = confirmEcho(tEn, { picks: [AI_DECIDES, '按门店汇总'] })
    expect(out).toBe('· Let AI decide\n· 按门店汇总')
    expect(out).not.toContain(AI_DECIDES)
  })
})
