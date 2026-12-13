/** `isTyping`：焦点落在「打字的地方」时，画布那一套全局键盘一律让路。两族画布共用这一份。
 *
 *  守的是一个**两边都栽过的静默失败**：判据一旦退回「`tagName === 'INPUT'` 就算打字」，
 *  antd `Segmented` 底下那排 `<input type="radio">` 就会把快捷键从点它那一刻起一路吃掉
 *  ——不报错、只是不动。iCook 画布上踩过并修好了，报表设计器上又埋着同一句（2026-10-13 收口）。
 *
 *  ① **非文本类的 input 一律放行**（radio / checkbox / …）——它们不吃空格、删除、退格；
 *  ② **真吃那些键的地方一律拦下**：textarea / select / contenteditable / 文本类 input；
 *  ③ 判据取 `closest` 查出来的**祖先**，不是眼前那一个 `tagName`（焦点常落在内层节点上）。
 *
 *  末了还守一条**不变式**：这一份必须是两族共用的唯一一份（谁都不许再各写一份）。 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { NON_TEXT_INPUT, isTyping } from './typing-guard'

/** 一个「只答 `closest`」的假事件目标 —— `isTyping` 的整个实现就是两次 `closest` 查询，
 *  所以喂它一个会按选择器作答的桩，测到的仍是**真代码**（本仓 vitest 跑在 node 上，没有 DOM）。 */
const at = (n: { tag?: string; type?: string; editable?: 'true' | '' }) =>
  ({
    closest: (sel: string) => {
      for (const w of sel.split(',').map((s) => s.trim())) {
        if (w === 'textarea' && n.tag === 'textarea') return {}
        if (w === 'select' && n.tag === 'select') return {}
        if (w === '[contenteditable="true"]' && n.editable === 'true') return {}
        if (w === '[contenteditable=""]' && n.editable === '') return {}
        if (w === 'input' && n.tag === 'input') return { type: n.type ?? 'text' }
      }
      return null
    },
  }) as unknown as EventTarget

describe('isTyping', () => {
  it('没目标 / 普通元素 ⇒ 不是打字（画布那套键照常生效）', () => {
    expect(isTyping(null)).toBe(false)
    expect(isTyping(at({ tag: 'div' }))).toBe(false)
    expect(isTyping(at({ tag: 'body' }))).toBe(false)
  })

  it('textarea / select / contenteditable ⇒ 是打字', () => {
    expect(isTyping(at({ tag: 'textarea' }))).toBe(true)
    expect(isTyping(at({ tag: 'select' }))).toBe(true)
    expect(isTyping(at({ editable: 'true' }))).toBe(true)
    expect(isTyping(at({ editable: '' }))).toBe(true) // 裸 `contenteditable` 属性也是真的
  })

  it('文本类 input ⇒ 是打字', () => {
    expect(isTyping(at({ tag: 'input' }))).toBe(true) // 不给 `type` 就是 text
    expect(isTyping(at({ tag: 'input', type: 'text' }))).toBe(true)
    expect(isTyping(at({ tag: 'input', type: 'search' }))).toBe(true)
    expect(isTyping(at({ tag: 'input', type: 'password' }))).toBe(true)
  })

  it('🔴 非文本类 input ⇒ **放行**（antd `Segmented` 底下那排 radio 就是这一个）', () => {
    expect(isTyping(at({ tag: 'input', type: 'radio' }))).toBe(false)
    expect(isTyping(at({ tag: 'input', type: 'checkbox' }))).toBe(false)
    // 白名单里每一个都不算打字 —— 漏掉一个就会在某一颗控件上静默哑掉
    for (const ty of Array.from(NON_TEXT_INPUT)) expect(isTyping(at({ tag: 'input', type: ty }))).toBe(false)
  })
})

/** 「唯一一份」这条不变式本身也要有人守：两族各写一份的话，这个坑会第三次被埋下去。 */
describe('两族画布共用这一份', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

  it('两个宿主都 import 它，且**各自都不再定义一份**', () => {
    for (const p of ['../components/ICanvasEditor.tsx', '../components/ReportDesigner.tsx']) {
      const src = read(p)
      expect(src).toContain("import { isTyping } from '../lib/typing-guard'")
      expect(src).not.toContain('const isTyping =')
      expect(src).not.toContain('const NON_TEXT_INPUT =')
    }
  })
})
