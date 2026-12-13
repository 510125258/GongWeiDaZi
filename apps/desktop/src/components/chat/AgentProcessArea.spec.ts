/** 过程区那两条"别画空白"的口径（用户 2026-10-02：「AI 气泡中会经常出现**大片空白换行**，两个窗口都有」）：
 *  1. 模型给的文本是**原样**进 `pre-wrap` 的，成串空行会被一个字不差地画出来 → 收成一个；
 *  2. 事件流可能是空的（新一轮刚开、那一步只有工具调用没有文字）→ 别画**空气泡**，
 *     让调用方退回落库的总结。这两条错了都不报错，只是屏幕上多一大片白。 */
import { describe, expect, it } from 'vitest'
import { isProcessAreaEmpty, tidyText } from './AgentProcessArea'
import { createAgentSessionState } from '../../lib/agent-session'

describe('tidyText（过程区文本的空白口径）', () => {
  it('连续空行收成一个（三连、五连都一样）', () => {
    expect(tidyText('A\n\n\nB')).toBe('A\n\nB')
    expect(tidyText('A\n\n\n\n\nB')).toBe('A\n\nB')
  })

  it('**一个**空行留着（那是段落的正常分隔）', () => {
    expect(tidyText('第一段\n\n第二段')).toBe('第一段\n\n第二段')
  })

  it('首尾空白去掉（模型常在结尾留一串换行）', () => {
    expect(tidyText('\n\n  正文  \n\n\n')).toBe('正文')
  })

  it('只有空白的文本 → 空串（调用方据此不画那一段）', () => {
    expect(tidyText('   \n\n  \n')).toBe('')
  })
})

describe('isProcessAreaEmpty（别画空气泡）', () => {
  const base = createAgentSessionState('s1')

  it('什么都没有 → 空（这时该退回落库的总结，而不是画个空气泡）', () => {
    expect(isProcessAreaEmpty(base)).toBe(true)
  })

  it('只有空白文本的 messages 也算空', () => {
    expect(isProcessAreaEmpty({ ...base, messages: [{ step: 1, text: '   \n ' }] })).toBe(true)
  })

  it('有助手文本 / 草稿 / 在跑 / 有选择 —— 任一成立就不是空', () => {
    expect(isProcessAreaEmpty({ ...base, messages: [{ step: 1, text: '说话' }] })).toBe(false)
    expect(isProcessAreaEmpty({ ...base, draft: '正在写' })).toBe(false)
    expect(isProcessAreaEmpty({ ...base, running: true })).toBe(false)
    expect(isProcessAreaEmpty(base, [{ ts: 't', picks: ['A'] }])).toBe(false)
  })
})
