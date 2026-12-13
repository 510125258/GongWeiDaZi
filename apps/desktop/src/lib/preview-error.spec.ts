/**
 * 预览报错的**人话映射**。
 *
 * 钉的是两件事：
 *  1. 用户 2026-10-04 截图里那句原文（`NON_CONVERGENCE: paragraph acquisition exceeded the
 *     operational miss budget 25000`，一份 1.2 万段的报表触发的）必须被认出来并换成一句人话；
 *  2. **任何情况下都不能把引擎原文/错误码/预算数字原样漏给用户**——包括认不出的那类。
 *     这一条比"认得多准"更重要：引擎换版本时措辞会变，但漏出去就是界面事故。
 */
import { describe, expect, it } from 'vitest'
import { classifyPreviewError, previewErrorText } from './preview-error'

/** 用户实际看到的那句（照抄，用来当阳性对照） */
const REAL = 'NON_CONVERGENCE: paragraph acquisition exceeded the operational miss budget 25000'

describe('classifyPreviewError', () => {
  it('认出用户实际撞上的那句（段落预算爆掉＝文档太大）', () => {
    expect(classifyPreviewError(new Error(REAL))).toBe('too-complex')
  })

  it('引擎自带的"没进展"看门狗也算太大', () => {
    expect(classifyPreviewError(new Error('worker layout produced no progress for 30000ms'))).toBe('too-complex')
  })

  it('我们自己的加载超时单列一类', () => {
    expect(classifyPreviewError(new Error('PREVIEW_TIMEOUT'))).toBe('timeout')
  })

  it('资源上限 / 内存 / 容器类错误各归各的', () => {
    expect(classifyPreviewError(Object.assign(new Error('x'), { code: 'ooxml-resource-limit' }))).toBe('resource-limit')
    expect(classifyPreviewError(new Error('Array buffer allocation failed: out of memory'))).toBe('out-of-memory')
    expect(classifyPreviewError(Object.assign(new Error('x'), { code: 'not-ooxml' }))).toBe('not-ooxml')
    expect(classifyPreviewError(Object.assign(new Error('x'), { code: 'legacy-binary-format' }))).toBe('legacy-binary')
    expect(classifyPreviewError(Object.assign(new Error('x'), { code: 'encrypted' }))).toBe('encrypted')
    expect(classifyPreviewError(Object.assign(new Error('x'), { code: 'invalid-password' }))).toBe('password')
  })

  it('认不出来就归 unknown（别硬猜）', () => {
    expect(classifyPreviewError(new Error('something weird happened'))).toBe('unknown')
    expect(classifyPreviewError(undefined)).toBe('unknown')
    expect(classifyPreviewError('')).toBe('unknown')
  })
})

describe('previewErrorText：**绝不把引擎原文漏给用户**', () => {
  const cases: unknown[] = [
    new Error(REAL),
    new Error('worker layout produced no progress for 30000ms'),
    new Error('PREVIEW_TIMEOUT'),
    Object.assign(new Error('x'), { code: 'ooxml-resource-limit' }),
    Object.assign(new Error('x'), { code: 'not-ooxml' }),
    Object.assign(new Error('x'), { code: 'legacy-binary-format' }),
    new Error('看不懂的东西'),
    undefined,
  ]

  it('每一类都给出非空的一句话，且不含任何内部痕迹', () => {
    for (const e of cases) {
      const text = previewErrorText(e)
      expect(text.length, String(e)).toBeGreaterThan(0)
      for (const leak of ['NON_CONVERGENCE', 'miss budget', '25000', 'worker', 'ooxml-', 'OOXML_', 'Error:', 'undefined']) {
        expect(text, `${String(e)} 漏了 ${leak}`).not.toContain(leak)
      }
    }
  })

  it('"太大"这一类要给出路（用户得知道下一步做什么）', () => {
    const text = previewErrorText(new Error(REAL))
    expect(text).toMatch(/WPS|Word|PDF/)
  })
})
