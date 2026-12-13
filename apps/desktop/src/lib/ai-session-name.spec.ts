/** 小卡片（画布 / 报表）那几条会话的名字判据。
 *
 *  这条判据有两处要用、而且必须是**同一份**：主 AI 面板挑会话与列会话时跳过它们、
 *  目录树不显示它们留下的空文件夹。2026-10-17 用户报「在报表 AI 小窗里面的交互，为什么会
 *  自动跳转到主 AI 面板中」—— 根因就是这里只认了「 · 画布助手」，「 · 报表助手」不在名单里：
 *  主面板既把它列出、又把「最近更新」的它选中，于是小窗里说一句，主面板整场对话换成那一场。
 */
import { describe, expect, it } from 'vitest'
import { assistantSessionSuffixes, isAssistantSessionName } from './ai-session-name'

describe('小卡片的会话名判据：画布那截与报表那截都要认', () => {
  const TPL = '{{name}} · 画布助手'

  it('两种小窗的会话都认得出', () => {
    expect(isAssistantSessionName('新建报表.irt · 报表助手', TPL)).toBe(true)
    expect(isAssistantSessionName('未命名.ick · 画布助手', TPL)).toBe(true)
    // 用户自己开的普通会话不认
    expect(isAssistantSessionName('随手问问', TPL)).toBe(false)
    // 只差一截的（名字里有「画布」但不是那条）也不认
    expect(isAssistantSessionName('画布助手改造计划', TPL)).toBe(false)
  })

  it('语言包换成别的模板时，模板那一截与中文缺省都还在（老会话照样认得出）', () => {
    const en = '{{name}} · Canvas assistant'
    expect(isAssistantSessionName('a.ick · Canvas assistant', en)).toBe(true)
    expect(isAssistantSessionName('a.ick · 画布助手', en)).toBe(true)
    expect(isAssistantSessionName('a.irt · 报表助手', en)).toBe(true)
    // 报表那一截也跟着语言包走（调用方把 `ai.report.design.aiSession` 传进来）
    expect(isAssistantSessionName('a.irt · Report assistant', TPL, 'Report assistant')).toBe(true)
  })

  it('后缀表去重（模板与缺省常常就是同一串）', () => {
    const s = assistantSessionSuffixes(TPL)
    expect(new Set(s).size).toBe(s.length)
    expect(s).toContain(' · 画布助手')
    expect(s).toContain(' · 报表助手')
  })
})
