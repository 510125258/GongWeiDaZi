/**
 * 「画布助手」那条会话的名字末尾那几截。
 *
 * 底部小卡片（`CanvasAiCard`）每开一份画布就有一条自己的会话，名字是
 * `<文件名> · 画布助手`（`icanvas.ai.sessionName` 那套模板）。**认出它们**有两处要用：
 *   1. 主 AI 面板：挑会话、列会话都跳过它们（它们是那张小卡片自己的记录）；
 *   2. 目录树：不显示它们留下的**空**文件夹（见 `ProjectPage` 的 `hiddenAssistantGroups`）。
 * 两处必须用**同一份**判据 —— 各写各的，改一处忘另一处，症状是「这边滤掉了那边又冒出来」。
 *
 * ⚠️ 中文缺省那截也要认：老会话可能是**切语言之前**建的，模板换成别的语言后它照样在库里。
 */
export function assistantSessionSuffixes(sessionNameTemplate: string, reportSuffix = '报表助手'): string[] {
  return Array.from(
    new Set([
      sessionNameTemplate.replace('{{name}}', ''),
      ' · 画布助手',
      // 🔴 **报表设计器底部那张小卡片**（2026-10-17 用户：「在报表AI小窗里面的交互，为什么会自动
      // 跳转到主AI面板中」）：它的会话叫 `<文件名> · 报表助手`。漏了这一截，主面板既会把那条
      // 会话**列出来**，又会把「最近更新」的它**选中** —— 在小窗里说一句话，主面板的对话就
      // 整个换成那一场，看着就像「被跳转过去」了。两个小窗各有一条自己的对话，判据得一起认。
      ' · ' + reportSuffix,
    ]),
  )
}

/** 这条会话（或同名的项目分组）是不是某个小卡片（画布 / 报表）那条 */
export function isAssistantSessionName(name: string, sessionNameTemplate: string, reportSuffix?: string): boolean {
  return assistantSessionSuffixes(sessionNameTemplate, reportSuffix).some((suf) => name.endsWith(suf))
}
