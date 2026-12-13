/**
 * 过程区：把 Agent 会话的状态摊开给用户看（方案 §3.6 的三层）。
 *
 * 为什么单独一个组件、且**不碰 Tauri 也不碰工具实现**：方案 §2.8 的硬约束要求
 * **主面板与伴随小窗共用同一份**——分叉就是重蹈「一个入口一个编辑器」那次（2026-09-17，
 * 报表编辑器两入口两组件，害用户连报两次「面板不见了」）。所以它只吃 `AgentSessionState`。
 *
 * 这一版**只渲染，不发命令**（起会话/发话/停止由调用方接）——组件越薄，两个入口越容易真共用。
 *
 * ⚠️ **事件按 `step` 混排**（2026-10-02 用户口径：「放到信息流中，不要固定在底部」）：
 * 助手每一步的文本与**用户在这一步做过的选择**按发生顺序穿插，而不是把选择统一堆在末尾。
 * 没有 `step` 的老记录落在最后（那时的行为）。
 */
import type { CSSProperties } from 'react';
import { Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';
import type { RunChoice } from '@gongweidazi/shared';
import { AiMarkdown } from './ai-message';
import { ChoiceBlock } from './choice-block';
import type { AgentSessionState } from '../../lib/agent-session';

/**
 * 过程区里的文本是**原样**进的（`pre-wrap`），模型给的那段常带**成串空行**——
 * `pre-wrap` 会把它一个字不差地画出来，气泡里就是「大片空白换行」
 * （用户口径 2026-10-02：「AI 气泡中会经常出现大片空白换行，两个窗口都有」）。
 *
 * ⚠️ 这类空白**只在那一轮进行中看得见**：收工后气泡退化成 `agentSummary`（走 markdown，
 * 空行由 markdown 自己折叠），所以回头翻历史是干净的——这也解释了"经常出现、回看又没了"。
 *
 * 口径：连续空行收成一个（`

`），首尾空白去掉；整段只有空白就当没有（不画空段落）。
 */
export const tidyText = (s: string): string => s.replace(/\n{3,}/g, '\n\n').trim()

/**
 * 过程区**会不会什么都不画**（判据只此一处，调用方据此决定要不要退回总结）。
 *
 * ⚠️ 为什么要外露：`AgentTurnView` 里是"有事件流就画过程区、没有才退回总结"——
 * 而事件流**可能是空的**（比如新一轮刚开、或那一步只有工具调用没有文字）。
 * 那时候画出来就是个**空气泡**，用户看到的是"大片空白"（用户口径 2026-10-02）。
 */
export function isProcessAreaEmpty(state: AgentSessionState, choices?: RunChoice[]): boolean {
  return (
    state.tools.length === 0 &&
    !state.draft.trim() &&
    state.messages.every((m) => !m.text.trim()) &&
    !state.running &&
    (choices?.length ?? 0) === 0
  );
}

export function AgentProcessArea({
  state,
  choices,
  style,
}: {
  state: AgentSessionState;
  /** 用户在这一轮的关键节点上做过的选择（按 `step` 插进信息流；没 `step` 的排最后） */
  choices?: RunChoice[];
  style?: CSSProperties;
}) {
  const { t } = useTranslation();
  // 一条都没产生的会话不占位（免得只有一个空壳）。
  // ⚠️ 这里**不再管"等确认"**：确认已经统一成**弹窗**（确认弹窗），
  //    它是独立一层、不随消息流滚动，两个入口共用同一份。
  // ⚠️ `lastError` **不再算内容**（用户口径 2026-10-02：错误消息不进会话，用户只看结果）——
  //    只剩一条工具报错的一轮，过程区就该是空的（那行技术原文不再上屏）。
  const picked = choices ?? [];
  if (isProcessAreaEmpty(state, picked)) return null;

  /** 信息流：助手文本（step）与用户的选择（step + 半格，落在同一步文本**之后**）按序号混排。
   *  没有 `step` 的选择排在最末（老记录：那时只能按先后摞在末尾）。 */
  const flow = [
    ...state.messages
      .map((m) => ({ order: m.step, kind: 'text' as const, step: m.step, text: tidyText(m.text) }))
      .filter((m) => m.text),
    ...picked.map((c, i) => ({ order: (c.step ?? Number.MAX_SAFE_INTEGER) + 0.5, kind: 'choice' as const, i, choice: c })),
  ].sort((a, b) => a.order - b.order);

  return (
    <div style={{ fontSize: 12, ...style }}>
      {/* 状态条：**只留在不在跑 + 第几步**。
          权限三件套（`workspace-write` / 审批:never…）2026-10-02 按用户口径撤掉：
          「不要在顶部显示授权信息，让用户纯粹关注业务」——那是给开发者看的内务，用户看了只会分心。 */}
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
        <Tag color={state.running ? 'processing' : 'default'} style={{ marginInlineEnd: 0 }}>
          {state.running
            ? t('agent.status.running', { defaultValue: '运行中' })
            : t('agent.status.idle', { defaultValue: '空闲' })}
        </Tag>
        {state.step > 0 && (
          <span style={{ color: '#8c8c8c' }}>
            {t('agent.step', { defaultValue: '第 {{n}} 步', n: state.step })}
          </span>
        )}
      </div>

      {/* 信息流：助手文本与「你的选择」按 step 混排（不是把选择统一堆在末尾） */}
      {flow.map((item) =>
        item.kind === 'text' ? (
          // 落定的助手文本按 Markdown 渲染（与总结同一套）；`clean=false`——这里已是模型原文，
          // 不再剥代码块/标记，否则过程区会和最终答复长得不一样。
          <div key={`t${item.step}`} style={{ fontSize: 13, marginBottom: 6 }}>
            <AiMarkdown text={item.text} clean={false} />
          </div>
        ) : (
          <div key={`c${item.i}`} style={{ display: 'flex', marginBottom: 6 }}>
            <ChoiceBlock choice={item.choice} />
          </div>
        ),
      )}

      {/* 流式草稿（第三层）——落定时会被上面那段替换掉，不是追加 */}
      {tidyText(state.draft) && (
        <Typography.Paragraph style={{ fontSize: 13, marginBottom: 6, whiteSpace: 'pre-wrap', color: '#595959' }}>
          {tidyText(state.draft)}
        </Typography.Paragraph>
      )}

    </div>
  );
}
