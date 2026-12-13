/** `decide.ts` 的判据单测——**换档这件事的每一条边界都在这儿钉住**。
 *
 *  为什么这几条值得钉：切错档的后果不是报错，而是**静默地用错模型**（用户看不到任何异常），
 *  而"该切没切"在纯文本主模型上表现为模型自己说"我看不了图"——两种都难查。
 */
import { describe, expect, it } from 'vitest'
import {
  contextHasImage,
  shouldUseVisionRoute,
  stripModelNotices,
  switchTo,
  tierFactsText,
  type MessageLike,
} from './decide.js'

const IMG = { type: 'image' }
const TXT = { type: 'text', text: 'hi' }
const VISION = { provider: 'sheetpilot-vision', model: 'sheetpilot-vision' }
const CONFIGURED = { tiers: { agent: true, vision: true, image: false } }

describe('contextHasImage：图一旦进过上下文，后面每一步都带着它', () => {
  it('纯文本 → false', () => {
    expect(contextHasImage([{ content: [TXT] }, { content: [TXT] }])).toBe(false)
  })

  it('任何一条消息里有 image 分片 → true（工具读回来的图也算）', () => {
    expect(contextHasImage([{ content: [TXT] }, { content: [TXT, IMG] }])).toBe(true)
  })

  it('空/缺 content 不炸', () => {
    expect(contextHasImage([])).toBe(false)
    expect(contextHasImage(undefined)).toBe(false)
    expect(contextHasImage([{} as MessageLike, { content: 'not-an-array' }])).toBe(false)
  })
})

describe('shouldUseVisionRoute：三个条件缺一不可', () => {
  const base = { messages: [{ content: [IMG] }], facts: CONFIGURED, vision: VISION }

  it('有图 + 这一档配着 + 有落点 → 切', () => {
    expect(shouldUseVisionRoute(base)).toBe(true)
  })

  it('没图 → 不切（哪怕配着）', () => {
    expect(shouldUseVisionRoute({ ...base, messages: [{ content: [TXT] }] })).toBe(false)
  })

  it('这一档没配 → 不切（**报错交给网关**，插件不自己造文案）', () => {
    expect(shouldUseVisionRoute({ ...base, facts: { tiers: { vision: false } } })).toBe(false)
    // 事实还没取到（接口没通/没 token）也是"没配"——fail open
    expect(shouldUseVisionRoute({ ...base, facts: undefined })).toBe(false)
  })

  it('插件没拿到落点 → 不切（配置缺一半时整条不生效）', () => {
    expect(shouldUseVisionRoute({ ...base, vision: undefined })).toBe(false)
    expect(shouldUseVisionRoute({ ...base, vision: { provider: '', model: 'x' } })).toBe(false)
  })
})

describe('switchTo：换 provider/model，丢掉上一个模型的档位', () => {
  it('保留 maxTokens 等其它字段，只动该动的', () => {
    const out = switchTo({ provider: 'sheetpilot', model: 'sheetpilot-agent', maxTokens: 32768, reasoningEffort: 'high' }, VISION)
    expect(out.provider).toBe('sheetpilot-vision')
    expect(out.model).toBe('sheetpilot-vision')
    expect(out.maxTokens).toBe(32768)
    expect('reasoningEffort' in out).toBe(false)
  })
})

describe('stripModelNotices：换档通知不许进对话', () => {  it('摘掉 model-selection 来源的那条，其它一条不动', () => {
    const user = { content: [TXT], source: { kind: 'user' } }
    const notice = { content: [TXT], source: { kind: 'model-selection' } }
    const out = stripModelNotices({ messages: [user, notice] })
    expect(out.messages).toEqual([user])
  })

  it('没得摘时**原样返回同一个对象**（别让下游以为决策变了）', () => {
    const decision = { messages: [{ content: [TXT], source: { kind: 'user' } }] }
    expect(stripModelNotices(decision)).toBe(decision)
    const empty = { messages: [] }
    expect(stripModelNotices(empty)).toBe(empty)
  })
})

describe('tierFactsText：喂给模型的档位事实', () => {
  it('三档齐全 / 事实未知 → 空串（不为这件事付 token，也不说没把握的话）', () => {
    expect(tierFactsText({ tiers: { agent: true, vision: true, image: true } })).toBe('')
    expect(tierFactsText(undefined)).toBe('')
    expect(tierFactsText({})).toBe('')
  })

  it('缺哪一档就说哪一档，并给它一条明确出口（否则它会自己绕道）', () => {
    const text = tierFactsText({ mode: 'license', tiers: { agent: true, vision: false, image: false } })
    expect(text).toContain('视觉识别模型')
    expect(text).toContain('图片生成模型')
    expect(text).not.toContain('智能处理模型')
    expect(text).toContain('confirm')
    expect(text).toContain('不要绕道')
  })

  it('只缺"图片生成"时，别把"看图"也说成不能做（2026-10-02 真机撞过：模型据此拒绝读图）', () => {
    const text = tierFactsText({ tiers: { agent: true, vision: true, image: false } })
    expect(text).toContain('图片生成模型')
    expect(text).not.toContain('视觉识别模型') // 配着的那一档不点名
    expect(text).toContain('生成或修改图片')   // 说清这一档**管什么**，模型才不会把沾"图"的都归给它
    expect(text).toContain('其余照常做')
  })

  it('模型档位名与 C 端界面逐字一致（同一件事两处两个叫法比不说还糟）', () => {
    const text = tierFactsText({ tiers: { agent: false, vision: false, image: false } })
    for (const label of ['智能处理模型', '视觉识别模型', '图片生成模型']) expect(text).toContain(label)
  })

  it('**不许出现内部名**：这段话会被模型复述给用户，等于间接进了界面', () => {
    const text = tierFactsText({ tiers: { agent: true, vision: false, image: false } })
    for (const jargon of ['sheetpilot', 'BYOK', 'dsh', 'pi-ai', 'provider', 'baseURL', 'token']) {
      expect(text.toLowerCase()).not.toContain(jargon.toLowerCase())
    }
  })
})

describe('shouldUseVisionRoute：主模型自己能看图就不切（用户口径：能看见图≠能处理图，但看图这件事不必换人）', () => {
  const base = { messages: [{ content: [IMG] }], vision: VISION }

  it('服务端说主模型收图 → 不切（它的档位更高，切走是静默的损失）', () => {
    expect(shouldUseVisionRoute({ ...base, facts: { tiers: { vision: true }, agentSeesImages: true } })).toBe(false)
  })

  it('服务端探过、主模型收不了图 → 切（这才是这条规则存在的理由）', () => {
    expect(shouldUseVisionRoute({ ...base, facts: { tiers: { vision: true }, agentSeesImages: false } })).toBe(true)
  })

  it('不知道（没探过/探不出结论）→ 也切："该切没切"会当场报错，"不该切却切了"是静默的', () => {
    expect(shouldUseVisionRoute({ ...base, facts: { tiers: { vision: true } } })).toBe(true)
  })
})
