/**
 * `dsh-plugin-model-tiers` 的**纯逻辑**：判"这一步该不该换一档"、换档之后该返回什么。
 *
 * 单独一个文件是为了能单测——插件本体（`index.ts`）只做订阅与搬运，判断全在这里。
 *
 * ## 这个插件解决什么
 *
 * dsh 的模型是**按会话/按 agent** 选的，**不按内容**：会话一旦定在"智能处理"那一档，
 * 里面每一句话都走它。可我们有三档（智能处理 / 视觉识别 / 图片生成），
 * 而"这一步要不要看图"是**内容的属性**——所以得有人在 `agent/request` 那条 waterfall 上改写路由。
 *
 * ## 三条边界（都来自实测与既有纪律）
 *
 * 1. **只往前切、不猜**：判据只有一条——**上下文里有图分片**。有图就意味着这一步要"看"，
 *    而纯文本的主模型过不去（真机上表现为模型自己说"图像识别通道不可用"）。
 * 2. **缺档不动**（fail open）：这一档没配 → 保持原路由，让闸口按老规矩办事。
 *    授权模式下遇到图而没配识别档时，报错由网关给（`BYOK.NO_VISION_MODEL`，
 *    中文一句人话 + 「去模型配置」按钮）——**插件不自己造错误文案**，
 *    否则同一件事会有两套说法。
 * 3. **换档的通知不许进对话**：dsh 的 `model-selection` 会在模型变了之后往上下文里追加一条
 *    `[model changed: …]` 的英文说明（那是给模型的，不是给用户的）。它带着我们的内部路由名
 *    （`sheetpilot-agent` → `sheetpilot-vision`），用户口径是**界面上不许出现这类技术文案**，
 *    所以本插件顺手把它摘掉（见 `stripModelNotices`）。
 */

/** 一步请求的调用配置（dsh 的 `LlmCallConfig`；我们只用得上这几项）。 */
export interface CallConfig {
  provider?: string
  model?: string
  /** 推理档位。**换模型时不能原样带过去**：那是上一个模型的档位（同 dsh 自己的做法）。 */
  reasoningEffort?: unknown
  [key: string]: unknown
}

/** 一档的落点：往哪条路由、哪个模型 id 切。 */
export interface Route {
  provider: string
  model: string
}

/** `/api/llm/tiers` 的回答：三档各自"现在有没有模型可用"（判据在服务端，与闸口同一份），
 *  外加一条**主模型收不收图**（服务端拿这一档的配置探过一次，按配置缓存；探不出就是 undefined）。 */
export interface TierFacts {
  mode?: string
  tiers?: Record<string, boolean>
  /** true＝主模型自己收图；false＝探过、它收不了；undefined＝不知道（当"收不了"办） */
  agentSeesImages?: boolean
}

/** 派发出去的一条消息（dsh 的 `Message`；我们只看 content 分片）。 */
export interface MessageLike {
  content?: unknown
  /** dsh 给消息打的来源标记（换档通知是 `kind: 'model-selection'`）。 */
  source?: { kind?: string } | undefined
}

/** 上下文里有没有图分片。**按整份上下文看**：图一旦进过上下文，后面每一步都还带着它，
 * 而那一步正是纯文本主模型过不去的坎。判据与 dsh 自己的 `contentHasImage` 同义（`type === 'image'`）。 */
export function contextHasImage(messages: readonly MessageLike[] | undefined): boolean {
  if (!messages?.length) return false
  return messages.some((m) => {
    const content = m?.content
    if (!Array.isArray(content)) return false
    return content.some((block) => (block as { type?: unknown } | null)?.type === 'image')
  })
}

/** 该不该切到视觉识别那一档。
 *
 *  **这条规则的立意是"救急"，不是"包办"**：它只为"主模型看不见图"而存在。
 *  用户口径（2026-10-02）：「**主模型能看见图也可能只能认图而不能处理**」——
 *  但那是另一件事（能不能**处理**图归图片生成档管，见 `generate_image` 那边）；
 *  就"看图"这件事而言，主模型自己能看就别换人：它的档位更高、更擅长干活，
 *  而视觉档换个模型是**静默**的（用户看不见，还多花钱）。
 *
 *  条件四条，缺一不可：上下文里有图、视觉档可用、拿得到落点、**且主模型确实看不了图**
 *  （`agentSeesImages !== true`——"不知道"也切，因为"该切没切"会当场报错，见服务端那段注释）。 */
export function shouldUseVisionRoute(opts: {
  messages: readonly MessageLike[] | undefined
  facts: TierFacts | undefined
  vision?: Route | undefined
}): boolean {
  if (!opts.vision?.provider || !opts.vision.model) return false
  if (opts.facts?.tiers?.vision !== true) return false
  if (opts.facts?.agentSeesImages === true) return false
  return contextHasImage(opts.messages)
}

/** 换档后的调用配置：换 provider/model，**丢掉上一个模型的 reasoningEffort**
 *  （档位跟着模型走，原样带过去等于拿 A 的档位调 B）。 */
export function switchTo(cfg: CallConfig, route: Route): CallConfig {
  const next: CallConfig = { ...cfg, provider: route.provider, model: route.model }
  // 档位跟着模型走：拿 A 的档位调 B 会被上游拒（或不认）
  delete next.reasoningEffort
  return next
}

/** 摘掉 dsh 自己加的换档通知（`source.kind === 'model-selection'`）。
 *
 *  为什么必须摘：那条通知是**给模型看的**（"上面那些话是另一个模型说的"），文本里带着
 *  我们的内部路由名，会出现在用户的对话里。我们自己不换档时它也照样会加（会话里换过模型），
 *  所以这条过滤与"切不切"无关，恒生效。 */
export function stripModelNotices<T extends { messages?: MessageLike[] }>(decision: T): T {
  const messages = decision?.messages
  if (!Array.isArray(messages) || messages.length === 0) return decision
  const kept = messages.filter((m) => m?.source?.kind !== 'model-selection')
  if (kept.length === messages.length) return decision
  return { ...decision, messages: kept }
}

/** 档位的**用户可见名** + 它是干什么的。名字与 C 端「模型」页、admin 下拉、机器码文案同一套。
 *  ⚠️ **"干什么的"必须写清楚**——真机撞过：只说「图片生成模型未配置」，模型会把**读照片**
 *  也判成"缺少能力"从而拒绝看图（那是**视觉识别档**的事，跟出图/改图那一档无关）。 */
const TIER_LABELS: [key: string, label: string, what: string][] = [
  ['agent', '智能处理模型', '对话与干活'],
  ['vision', '视觉识别模型', '看图、读图表、读扫描件'],
  ['image', '图片生成模型', '生成或修改图片'],
]

/** 喂给模型的**档位事实**（进系统提示词，**不进对话**——所以用户看不到这段）。
 *
 *  为什么要有它：模型不知道"这一档没配"这件事，于是它**自己绕道**——真机上出过
 *  "图看不见就退 OCR"这一串事故。把事实摆到它面前，再给它一条明确的出口
 *  （用 `confirm` 说给用户听），它才可能老实说"我缺这个"而不是硬凑。
 *
 *  两条踩过的坑（2026-10-02 真机）：
 *   1. **只报"缺哪一档"不够**：模型会把任何沾"图"的任务都归到缺失的那一档上。
 *      所以每一档都要写清**它管什么**——读图归视觉识别档，出图/改图才归图片生成档。
 *   2. **"不许绕道"只对被点名的那一档生效**，不能说成"凡是沾图就别做"。
 *
 *  **全配齐时返回空串**（`renderPrompt` 会把空 section 丢掉）：绝大多数用户三档都在，
 *  那就不该为这件事付系统提示词的 token，也不该让模型以为"这里总有一条要注意的"。
 *  ⚠️ 措辞里**不许出现内部名**（产品名/路由名/机器码/协议词）：这段话会被模型复述给用户，
 *  等于间接进了界面（`decide.spec.ts` 有一条阴性对照钉着）。 */
export function tierFactsText(facts: TierFacts | undefined): string {
  const tiers = facts?.tiers
  if (!tiers) return ''
  const missing = TIER_LABELS.filter(([key]) => tiers[key] !== true)
  if (missing.length === 0) return ''
  return [
    `【模型档位】当前尚未配置：${missing.map(([, label, what]) => `${label}（${what}）`).join('、')}。`,
    '需要用到**上面点名的那一档**时才停下：不要绕道（不许改用 OCR、不许把图片当文本猜、不许假装看到了、',
    '也不许自己找个"差不多能用"的办法顶上），直接用 confirm 把这件事告诉用户——',
    '缺的是哪一档、可以去「模型」页里配、或者换一个不需要它的做法。',
    '**其余照常做**：比如没配"图片生成模型"不影响看图读表，别把沾"图"的事都当成缺能力。',
  ].join('\n')
}
