/**
 * 本地 Agent 一轮会话的**可渲染状态**。
 *
 * 不依赖任何外部运行时：`local-agent.ts` 每走一步就更新一份，UI 直接画。
 */

/** 一次工具调用在界面上的样子（过程区第一层）。 */
export interface AgentToolCard {
  callId: string;
  name: string;
  /** 参数原文（模型给的 JSON 串，不解析——渲染时长这样，排障要看得见原文） */
  args: string;
  status: 'running' | 'ok' | 'error';
  /** 结果文本（ok/error 之后才有） */
  result?: string;
}

/** 会话的可渲染状态。 */
export interface AgentSessionState {
  sessionId: string;
  /** 正在跑 turn */
  running: boolean;
  /** 当前 turn / step（过程区顶部那条"第 N 步"） */
  turn: number;
  step: number;
  /** 已经落定的助手文本（一步一段） */
  messages: { step: number; text: string }[];
  /** 未落定的草稿 */
  draft: string;
  /** 工具卡（按出现顺序） */
  tools: AgentToolCard[];
  /** 模型声明的交付物（相对工作区、`/` 分隔） */
  presented: string[];
  /** 最近一次错误（工具失败等） */
  lastError?: string;
  /** 这一轮为什么结束（`max-tokens` / `error` / `completed`） */
  turnEnd?: string;
  /** 结束原因是 error 时保留原话 */
  turnEndError?: string;
}

export function createAgentSessionState(sessionId: string): AgentSessionState {
  return {
    sessionId,
    running: false,
    turn: 0,
    step: 0,
    messages: [],
    draft: '',
    tools: [],
    presented: [],
  };
}
