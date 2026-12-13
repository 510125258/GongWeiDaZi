/** **撤销 / 重做之后盘上要跟着退** —— `use-i-canvas-doc` 的 `doUndo` / `doRedo` 必须与
 *  `edit` 走**同一个**防抖存盘（`scheduleSave`）。
 *
 *  用户口径 2026-10-10：「修改bug」（真机走查逮到的那个）：撤销/重做改了内存里那一版、
 *  也标了脏，**却没有（重）排存盘定时器** ⇒ 盘上还是改过的那个样子，要等下一次编辑
 *  （或切模式 / 切文件 / 关页面时那次 `flush`）才被冲出去。
 *  症状是「屏幕上已经退回去了、盘上没退」，而且**两边都不报错** —— 保存时机这种事，
 *  屏幕上永远看不出来，只能靠这条断言。
 *
 *  为什么是读源码而不是渲染：这个 hook 是 React hook，而本仓没有 `renderHook` /
 *  `@testing-library`（全仓 grep 不到），组件级断言没有基建 —— 与
 *  `canvas-press-refocus.spec.ts` / `report-draft-not-clobbered.spec.ts` 同一条写法：
 *  读源码守形状。⚠️ 这一份钉的是**接线**（谁调了谁），不是行为。
 *
 *  🔴 **阴性对照**：把 `doUndo` / `doRedo` 结尾那句 `scheduleSave();` 删掉（就是修之前的样子）
 *  ⇒ 相应那两条当场红。⛔ 别把 `scheduleSave()` 挪进 `setHistory` 的更新函数里 —— 那是
 *  StrictMode 下会跑两遍的纯函数，下面第二条专门拦这一手。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync(new URL('./use-i-canvas-doc.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

/** 从 `from` 取到 `to` 之前（端点落空会切出一整片，所以下面先单断言端点）。 */
const slice = (from: string, to: string) => {
  const a = src.indexOf(from)
  const b = src.indexOf(to, a + from.length)
  return { a, b, text: a < 0 || b < 0 ? '' : src.slice(a, b) }
}

const undoAt = src.indexOf('const doUndo = useCallback(')
const redoAt = src.indexOf('const doRedo = useCallback(')
const modeAt = src.indexOf('const changeMode = useCallback(')
const undo = src.slice(undoAt, redoAt)
const redo = src.slice(redoAt, modeAt)

/** `setHistory` 那个更新函数体（从 `setHistory((h) => {` 到配对的 `    });`）。 */
const updaterOf = (body: string) => {
  const a = body.indexOf('setHistory((h) => {')
  const b = body.indexOf('\n    });', a)
  return a < 0 || b < 0 ? '' : body.slice(a, b)
}

describe('撤销 / 重做之后盘上跟着退（防抖存盘一处出口）', () => {
  it('切片切得出来（端点落空了下面全是假绿）', () => {
    expect(undoAt).toBeGreaterThan(0)
    expect(redoAt).toBeGreaterThan(undoAt)
    expect(modeAt).toBeGreaterThan(redoAt)
    expect(updaterOf(undo)).toContain('setModel(nh.present)')
    expect(updaterOf(redo)).toContain('setModel(nh.present)')
  })

  it('🔴 存盘定时器**只有一个出口**（`scheduleSave`）—— 别在别处再排一个', () => {
    // 从前 `edit` 里手写这一段，撤销那一路就没有；两个出口 = 迟早再漏第三个。
    expect(src.match(/window\.setTimeout\(\(\) => void flush\(\), SAVE_DEBOUNCE_MS\)/g) ?? []).toHaveLength(1)
    expect(slice('const scheduleSave = useCallback(', 'const edit = useCallback(').text).toContain(
      'window.setTimeout(() => void flush(), SAVE_DEBOUNCE_MS)',
    )
    // `edit` 也要走它（拖动每一帧都过这里，那一档本来就是好的）
    expect(src.slice(src.indexOf('const edit = useCallback('), undoAt)).toContain('scheduleSave();')
  })

  it('🔴 `doUndo` 改完那一版**要排一次存盘**（漏了它就是「屏幕上退回去、盘上没退」）', () => {
    expect(undo).toContain('markDirty(true)')
    expect(undo).toContain('scheduleSave();')
  })

  it('🔴 `doRedo` 同上', () => {
    expect(redo).toContain('markDirty(true)')
    expect(redo).toContain('scheduleSave();')
  })

  it('⛔ 这一下必须排在 `setHistory` **外面**：更新函数是纯的（StrictMode 会跑两遍）', () => {
    for (const body of [undo, redo]) {
      const up = updaterOf(body)
      expect(up).not.toContain('scheduleSave')
      // 更新函数结束之后才是那一句
      expect(body.indexOf('scheduleSave();')).toBeGreaterThan(body.indexOf(up) + up.length)
    }
  })

  it('撤销那一版**不再排一次版**（栈里那版是 `edit` 排过的，再排会把一步撤销变成两件事）', () => {
    expect(undo).not.toContain('reflow(')
    expect(redo).not.toContain('reflow(')
  })
})
