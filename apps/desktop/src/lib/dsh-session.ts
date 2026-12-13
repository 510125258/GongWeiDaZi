/**
 * dsh 会话的事件归约：把桥搬来的三类东西，折成**可渲染的状态**。
 *
 * 输入三类（都由 Rust 侧 `dsh-bridge` 抛成 Tauri 事件）：
 *   - `dsh-frame`     `{ line }`            协议帧原文（JSON-RPC 通知）
 *   - `dsh-stream`    `{ sessionId, frame }` token 级流（`agent/assistant-stream`）
 *   - `dsh-tool-call` `{ id, name, args, sessionId }` 工具调用（要回话）
 *
 * ⚠️ 这里**只做归约**，不碰 Tauri、不碰工具实现——所以两个入口（主面板 / 伴随小窗）
 *    共用同一份（方案 §2.8 的硬约束：分叉就是重蹈「一个入口一个编辑器」那次的覆辙）。
 *
 * 一条来自方案 §2.7 的硬规矩：**流式文本是临时的**——`assistant/message` 落定后必须**替换**草稿，
 * 不能追加，否则同一段话会显示两遍（失败/重试的 attempt 连草稿行都要撤）。
 */

/** 一次工具调用在界面上的样子（过程区第一层 + 我们自己的工具要回话）。 */
export interface DshToolCard {
  /** 桥给的 id：**要回话的那个工具**才有（dsh 自带的工具不需要我们回话） */
  bridgeId?: number;
  callId: string;
  name: string;
  /** 参数原文（模型给的 JSON 串，不解析——渲染时长这样，排障要看得见原文） */
  args: string;
  status: 'running' | 'ok' | 'error';
  /** 结果文本（ok/error 之后才有） */
  result?: string;
}

/** 会话的可渲染状态。 */
export interface DshSessionState {
  sessionId: string;
  /** 正在跑 turn（`session.status` 驱动，不是我们猜的） */
  running: boolean;
  /** 当前 turn / step（过程区顶部那条"第 N 步"） */
  turn: number;
  step: number;
  /** 已经落定的助手文本（一步一段） */
  messages: { step: number; text: string }[];
  /** **未落定**的流式草稿——落定时被替换掉，不是追加 */
  draft: string;
  /** 工具卡（按出现顺序） */
  tools: DshToolCard[];
  /** 当前生效的权限（`permission/preset` / `sandbox/mode` / `approval/policy` 三条事件） */
  permission: { preset?: string; sandbox?: string; approval?: string };
  /**
   * **模型声明的交付物**（`deliverables/presented`，来自 `present` 工具）——相对工作区、`/` 分隔。
   *
   * 这是 harness 的口径：**产出由模型点名**（`packages/deliverables`），不是我们扫工作区猜。
   * 收工只落这几份（没声明就一份都不落、并如实说"这轮没有交付物"）——
   * 中间物（切出来的 `tiles/`、中间脚本）从此进不了项目树（用户口径 2026-10-02：
   * 「目录树只要最终产物，所有的都这样」）。
   */
  presented: string[];
  /** 最近一次错误（工具失败 / 协议错误），给"工具错误如实上屏"用 */
  lastError?: string;
  /**
   * 这一轮**为什么结束**（`turn/end` 的 `reason.kind`）。
   *
   * ⚠️ `max-tokens` 是**必须说出来**的那种：模型单步输出打满上限被截断，而 dsh 一步被截断
   * 就**结束整轮**（`dsh-agent-loop`），于是模型可能刚说完"现在开始生成"就没了下文，
   * 而 run 照样落 `done`。用户看到的是"AI 自己停了"——不记这一笔就无从解释（2026-10-02 真机）。
   * 其余 reason（`completed` 等）正常结束，界面不管。
   */
  turnEnd?: string;
  /** `turn/end` 报 `kind==='error'` 时，**上游原话**也留下（方案 §3.7）。
   *  直连之后上游的错不再经平台，客户端要自己认它是"Key 不对 / 额度用完 / 超上限 / 连不上"——
   *  没有这句话就认不出来，界面只剩一句没法行动的「这次没跑完」。 */
  turnEndError?: string;
}

export function createDshSessionState(sessionId: string): DshSessionState {
  return {
    sessionId,
    running: false,
    turn: 0,
    step: 0,
    messages: [],
    draft: '',
    tools: [],
    presented: [],
    permission: {},
  };
}

/** 协议帧（我们只读这几个字段，其余原样不管）。 */
interface Frame {
  method?: string;
  params?: {
    sessionId?: string;
    status?: string;
    event?: { type?: string; data?: Record<string, unknown> };
  };
}

/** `assistant/stream` 的帧。 */
export interface StreamFrame {
  type?: string;
  chunk?: { type?: string; text?: string };
}

const textOf = (message: unknown): string => {
  const content = (message as { content?: { type?: string; text?: string }[] })?.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b?.type === 'text')
    .map((b) => b.text ?? '')
    .join('');
};

/**
 * 归约一个协议帧。**返回新对象**（不就地改），因为 React 侧要靠引用变化重渲染。
 * 不认识的帧一律原样返回——协议是 dsh 的，我们不认识的类型只该被忽略，不该被当成错误。
 */
export function reduceFrame(state: DshSessionState, line: string): DshSessionState {
  let frame: Frame;
  try {
    frame = JSON.parse(line) as Frame;
  } catch {
    return state; // 非 JSON 帧：桥那边已经记过日志，这里忽略
  }

  // 整机状态：running / idle（turn 的边界靠它，不靠猜）
  if (frame.method === 'session.status') {
    const status = frame.params?.status;
    if (status === 'running') return { ...state, running: true };
    if (status === 'idle') return { ...state, running: false };
    return state;
  }

  if (frame.method !== 'session.event') return state;
  const ev = frame.params?.event;
  const data = (ev?.data ?? {}) as Record<string, unknown>;

  switch (ev?.type) {
    case 'turn/start':
      // 新一轮：上一轮的结束原因**必须清掉**，否则「继续」提示会挂在后面每一轮上
      return { ...state, turn: Number(data.turn ?? state.turn), step: 0, draft: '', turnEnd: undefined, turnEndError: undefined };

    case 'turn/end':
      // reason 的两种形状都要接：`{ kind: 'max-tokens' }` 与
      // `{ kind: 'error', error: { message, code } }`（后者要连话一起留，见 §3.7）。
      // 只记 `reason.kind` 本身（`{ kind: 'max-tokens' }` / `{ kind: 'completed' }` …），
      // 怎么解读由界面决定——归约层不替产品拿主意。
      {
        const reason = data.reason as { kind?: string; error?: { message?: string } } | undefined;
        const kind = String(reason?.kind ?? '');
        const err =
          kind === 'error' && typeof reason?.error?.message === 'string' ? reason.error.message : undefined;
        return { ...state, turnEnd: kind, turnEndError: err };
      }

    case 'step/start':
      // 新的一步：草稿清空（上一步的草稿要么已落定、要么已被替换）
      return { ...state, step: Number(data.step ?? state.step + 1), draft: '' };

    case 'assistant/message': {
      // **落定**：草稿换成正式文本（不是追加）。同一步重复落定（重试）时覆盖那一条。
      const step = Number(data.step ?? state.step);
      const text = textOf(data.message);
      const rest = state.messages.filter((m) => m.step !== step);
      return {
        ...state,
        draft: '',
        messages: text ? [...rest, { step, text }].sort((a, b) => a.step - b.step) : rest,
      };
    }

    case 'tool/call': {
      const callId = String(data.callId ?? '');
      return {
        ...state,
        tools: [
          ...state.tools,
          { callId, name: String(data.name ?? '?'), args: String(data.arguments ?? ''), status: 'running' },
        ],
      };
    }

    case 'tool/result': {
      const msg = data.message as { toolCallId?: string; content?: { type?: string; text?: string }[]; isError?: boolean } | undefined;
      const callId = String(msg?.toolCallId ?? '');
      const text = (msg?.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text ?? '').join('');
      const status: DshToolCard['status'] = msg?.isError ? 'error' : 'ok';
      // 失败要**如实上屏**：用户看到的是具体原因，不是一句"处理失败"（方案 §4 地雷 14 的对策）
      const lastError = status === 'error' ? text : state.lastError;
      return {
        ...state,
        lastError,
        tools: state.tools.map((t) => (t.callId === callId ? { ...t, status, result: text } : t)),
      };
    }

    case 'deliverables/presented': {
      // 形状宽容一点：`files` 既可能是字符串数组，也可能是 `{path}` 数组（协议细节不必赌）
      const files = (data.files ?? []) as unknown[];
      const paths = files
        .map((f) => (typeof f === 'string' ? f : ((f as { path?: string })?.path ?? '')))
        .filter(Boolean);
      // ⚠️ **取并集、不覆盖**：模型可以分几次 `present`（实测：四种格式先报一次、PDF 出来后
      //    再补一次）——覆盖会把前一批交付物丢掉，收工就只落最后那一个。
      const merged = [...state.presented];
      for (const p of paths) if (!merged.includes(p)) merged.push(p);
      return { ...state, presented: merged };
    }

    // 权限三件套：都是会话事件，直接显示当前权限（§2.7）
    case 'permission/preset':
      return { ...state, permission: { ...state.permission, preset: String(data.preset ?? '') } };
    case 'sandbox/mode':
      return { ...state, permission: { ...state.permission, sandbox: String(data.mode ?? '') } };
    case 'approval/policy':
      return { ...state, permission: { ...state.permission, approval: String(data.policy ?? '') } };

    default:
      return state;
  }
}

/** 归约一个 token 级流帧：`text-delta` 往草稿上追加；start/end 只影响"有没有在流"的观感。 */
export function reduceStream(state: DshSessionState, frame: StreamFrame): DshSessionState {
  if (frame?.type !== 'chunk') return state;
  const chunk = frame.chunk ?? {};
  if (chunk.type !== 'text-delta' || !chunk.text) return state;
  return { ...state, draft: state.draft + chunk.text };
}

/**
 * 桥报来的工具调用**记下 id**：真进程里这一类是"我们的工具"，要由客户端执行后回话；
 * dsh 自带的工具（`pwsh` / `read` …）不走这条路，所以没有 bridgeId。
 */
export function attachBridgeId(state: DshSessionState, bridgeId: number, name: string): DshSessionState {
  // 桥的事件先于（或同时于）会话事件到达，这里按名字把最近一张还没绑的卡补上 id
  const idx = [...state.tools].reverse().findIndex((t) => t.name === name && t.bridgeId === undefined);
  if (idx < 0) return state;
  const real = state.tools.length - 1 - idx;
  return {
    ...state,
    tools: state.tools.map((t, i) => (i === real ? { ...t, bridgeId } : t)),
  };
}
