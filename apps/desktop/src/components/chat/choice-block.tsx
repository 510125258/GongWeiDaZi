/**
 * **用户在关键节点上做过的选择** —— 气泡内的那一块（浅绿底 + 「你的选择」小标题）。
 *
 * 用户口径（2026-10-02）：「要回显到 AI 会话的气泡里面，**要有连续性**，不能单独起一个气泡，
 * 样式在气泡里面要**单独成块**」；随后又点了一句：「**放到信息流中，不要固定在底部**」。
 * ⇒ 所以这块不是钉在气泡末尾的，而是交给过程区**按 `step` 混排**（见 `AgentProcessArea`）；
 *   只有拿不到事件流时（刷新后只剩落库的总结）才退化成"排在总结下面"。
 *
 * 措辞只在这里给一份（`confirmEcho`）：两个入口、两个位置（信息流里 / 总结下）都用它，
 * **用户看到的＝模型真正收到的那句话**。
 */
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { themeByName, type RunChoice } from '@gongweidazi/shared'
import { ThemeChip } from './theme-gallery'

/** 「交给 AI 自主决策」的哨兵值（与具体语言无关）。 */
export const AI_DECIDES = '__ai_decides__'

/** 回答 → 那几行字（**一项一行**）。**原始答案**进（`picks`/`instructions`/`cancelled`），按当前语言渲染。
 *
 *  ⚠️ 两条口径（用户 2026-10-02）：
 *  1. **每个勾选的项、自己补的那句话，各自单独占一行**——原来把所有项用「、」串成一行，
 *     项一长就挤成一大坨，看不出到底勾了几个；
 *  2. **不再写「选择：」这个前缀**——块顶已经有「你的选择」了，再写一次是重复
 *     （用户原话：「选择 重样了」）。
 */
export function confirmEcho(t: TFunction, a: Pick<RunChoice, 'picks' | 'instructions' | 'cancelled'>): string {
  if (a.cancelled) return t('agent.confirm.echoCancelled', { defaultValue: '（取消，没有确认）' })
  const lines: string[] = []
  for (const p of a.picks ?? []) {
    // 「交给 AI 自主决策」在盘上存的是**哨兵值**（语言无关，）——回显要按当前语言渲染，
    // 否则切一次语言就留着上一次那句，而且中文串会漏进英文界面
    lines.push(
      t('agent.confirm.echoPickOne', {
        defaultValue: '· {{item}}',
        item: p === AI_DECIDES ? t('agent.confirm.aiDecides', { defaultValue: '交给 AI 自主决策' }) : p,
      }),
    )
  }
  if (a.instructions) {
    lines.push(t('agent.confirm.echoNote', { defaultValue: '补充：{{text}}', text: a.instructions }))
  }
  // 什么都没勾、也没写：那就是"看懂了，往下做"——也得说一声，否则会话里凭空多了一轮
  return lines.length ? lines.join('\n') : t('agent.confirm.echoConfirmed', { defaultValue: '（已确认，开始执行）' })
}
/** 一块选择（单个）。
 *
 *  样式口径（用户 2026-10-02：「太突兀了，最好要有整合效果，**突出而不突兀**，上下间距也要保持一样」）：
 *  - **不用对比色**：原来是浅绿底 + 绿边，在浅蓝的气泡里像贴了张便利贴。
 *    现在用**白底 + 极浅描边 + 左侧一条蓝实边**——与气泡同色系（安静），靠那条实边和底色差"突出"。
 *  - **字号行高与正文一致**（13/1.6）：块高正好是正文行高的整数倍，上下节奏才不跳。
 *  - 「你的选择」**并到第一行**、不再单占一行：省掉一行高度，块更贴正文的节奏。
 *  - 块**不自己带外边距**：上下间距由信息流那一层统一给（`AgentProcessArea` 的 6px），
 *    免得"上面 6、下面 6 + 自己的 margin"变成 12。 */
export function ChoiceBlock({ choice }: { choice: RunChoice }) {
  const { t } = useTranslation()
  // 勾到的那几项里，哪些是内置主题（按名字反查）——它们改走带色板的那种排版
  const themePicks = (choice.picks ?? []).map((p) => themeByName(p)).filter((x): x is NonNullable<typeof x> => !!x)
  const restPicks = (choice.picks ?? []).filter((p) => !themeByName(p))
  // 只有在**还有别的东西要说**时才出那句话：主题项已经被上面的色板条认领了，
  // 再让 `confirmEcho` 补一句「（已确认，开始执行）」就是同一件事说两遍（用户以前点过这个）。
  const restText =
    restPicks.length || choice.instructions || choice.cancelled
      ? confirmEcho(t, { ...choice, picks: restPicks })
      : ''
  return (
    <div
      style={{
        alignSelf: 'flex-start',
        maxWidth: '100%',
        background: '#ffffff',
        border: '1px solid #e8eef7',
        borderLeft: '3px solid #91caff',
        borderRadius: 6,
        padding: '5px 10px',
        fontSize: 13,
        lineHeight: 1.6,
      }}
    >
      {/* 问题 + 选择画在同一块里：只看到一串选项、不知道在回答什么，是这次要修的事。
          问题文本来自模型发起 confirm 时给的那段话；老记录没有就退回「你的选择」小标题。 */}
      {choice.question ? (
        <div
          style={{
            fontSize: 12.5,
            fontWeight: 600,
            color: '#1f2d3d',
            lineHeight: 1.55,
            marginBottom: 4,
            wordBreak: 'break-word',
            display: '-webkit-box',
            WebkitLineClamp: 3,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
          }}
        >
          {choice.question}
        </div>
      ) : (
        <div style={{ color: '#8c8c8c', fontSize: 12, lineHeight: 1.5 }}>
          {t('agent.confirm.choiceBlockTitle', { defaultValue: '你的选择' })}
        </div>
      )}
      {/* ⚠️ 主题那一项**单独成行、带色板**（用户口径 2026-10-04：选择块的布局可以不一样），
          并且**从下面那句里摘掉**——留着就成"深空 · Deep Space"再来一遍，正是以前踩过的"重样"。 */}
      {themePicks.map((th) => (
        <div key={th.id} style={{ marginTop: 2 }}>
          <ThemeChip theme={th} />
        </div>
      ))}
      {/* 其余的项自己一行（`confirmEcho` 里已按行拼好）；全被上面认领了就整块不出 */}
      {restText && <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginTop: themePicks.length ? 2 : 0 }}>{restText}</div>}
    </div>
  )
}

/** 一串选择（按发生先后）。信息流里按 `step` 混排时由调用方逐块插入，这里是"成组"的用法。 */
export function ChoiceBlocks({ choices }: { choices: RunChoice[] }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {choices.map((c, i) => (
        <ChoiceBlock key={`${c.ts}-${i}`} choice={c} />
      ))}
    </div>
  )
}
