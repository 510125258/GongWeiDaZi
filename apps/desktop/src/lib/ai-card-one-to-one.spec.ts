/** 底部 AI 小卡片与「当前这份文件」的**一对一**（2026-10-17 用户口径：「ick和irt同理：右侧 AI
 *  小面板只处理当前打开的文件，而且不能跳转到其它面板去，这是一对一的关系」）。
 *
 *  两件事在这份 spec 里各钉一处：
 *  ① **输入文件钉死**：`selectedFiles` 必须是 `[file]`，会话名必须由 `file` 派生 ——
 *     不能让小卡片落到「最近那条会话」上；
 *  ② **不串门**：主 AI 面板挑会话/列会话都跳过小卡片那几条 —— 判据在
 *     `ai-session-name.spec`，这里只钉「两边调用的是同一份判据」（传了报表那一截）。
 *
 *  ⚠️ 这是**源码钉**（本仓没有 jsdom，组件渲不了）：钉的是接线，不是像素。
 *  将来谁把小卡片改成 `sessionName={undefined}` 或者把 `selectedFiles` 换成面板那份勾选，
 *  这里当场红。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const CARD = read('../components/CanvasAiCard.tsx')
const PANEL = read('../components/AIEditorPanel.tsx')
const PAGE = read('../pages/ProjectPage.tsx')

describe('AI 小卡片 ↔ 当前打开的文件：一对一', () => {
  it('① 输入文件钉死成当前这一份（不跟面板的勾选走）', () => {
    expect(CARD).toContain('selectedFiles={[file]}')
    // 文件卡的几个回调在这个模式里恒空转（卡里不摆文件卡）
    expect(CARD).toContain('onProcessFilesChange={NOOP_IDS}')
  })

  it('① 会话由**这份文件**派生、并且钉住名字（不会落到「最近那条」）', () => {
    expect(CARD).toContain('const sessionName = `${file.name} · ${labels?.sessionSuffix')
    expect(CARD).toContain('sessionName={sessionName}')
  })

  it('② 主 AI 面板与小卡片共用同一份「跳过小卡片会话」的判据（画布 ＋ 报表）', () => {
    expect(PANEL).toContain('assistantSessionSuffixes(')
    expect(PANEL).toContain("t('ai.report.design.aiSession', { defaultValue: '报表助手' })")
    expect(PAGE).toContain('isAssistantSessionName(g.name, suffix, reportSuffix)')
  })
})
