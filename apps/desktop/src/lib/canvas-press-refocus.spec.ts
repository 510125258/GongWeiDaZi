/** 按画布先**把焦点从别处收回来**——iCook 的 `ICanvasEditor.onPointerDown` 头一句。
 *
 *  用户口径 2026-10-09：「ick 自动切换后原来的还显示的选中色（不是下划线，是字还是蓝色的）」
 *  （「原来的」＝右栏那一档），并给了对照：「irt 正常」。
 *
 *  根因：antd 给「**有 DOM 焦点但没选中**」的 tab 上 `colorPrimaryActive`（`rgb(9,88,217)`），
 *  看着跟还选着一样（选中那档是 `rgb(22,119,255)`）。点一下 tab，焦点就落在它身上；浏览器的
 *  mousedown 本来会把这步收回去（按到的不是可聚焦元素 ⇒ 焦点回 body），**可 ick 为了拖拽在三条
 *  分支里都叫了 `preventDefault()`，把它一并吞了** ⇒ 光标上一次落在哪一档，那一档就一直蓝着。
 *  报表那边画布不 `preventDefault`，浏览器那步照跑，所以「irt 正常」。
 *
 *  为什么值得一条断言：**坏掉时屏幕上看得出来、控制台一句话都没有**，而且它藏在长句注释底下的
 *  一行代码里，重构时最容易顺手删掉。`ICanvasEditor` 太大、没有组件测试基建（本仓只测 lib，见
 *  CONTAINER-PLAN §8），所以同 `report-panel-tips.spec.ts` / `rail-tab-follows-selection.spec.ts`
 *  那条的写法：读源码守形状。
 *
 *  ⚠️ 切片**收在第一个 `e.preventDefault()`**——这就是判据本身：那一句必须排在三条 `preventDefault`
 *  分支**前面**（排在后面就又被吞了），端点一旦落空下面全变绿，所以先单断言一次端点。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const editor = readFileSync(new URL('../components/ICanvasEditor.tsx', import.meta.url), 'utf8').replace(
  /\r\n/g,
  '\n',
)

/** 从 `onPointerDown` 起、到**第一条** `e.preventDefault()` 止（空格平移那一条之前）。 */
const atHead = editor.indexOf('const onPointerDown = useCallback(')
const atFirstPrevent = editor.indexOf('e.preventDefault();', atHead)
const head = editor.slice(atHead, atFirstPrevent)

describe('按画布先把焦点收回来（不然右栏那一档一直蓝着）', () => {
  it('切片切得出来（端点落空了下面全是假绿）', () => {
    expect(atHead).toBeGreaterThan(0)
    expect(atFirstPrevent).toBeGreaterThan(atHead)
  })

  it('blur 排在所有 `preventDefault` 分支前面', () => {
    // 位置就是判据：切片收在第一条 `preventDefault`，进得来才说明它在前头
    expect(head).toContain('blur()')
  })

  it('画布内的就地编辑框不许碰（它们住在 `hostRef` 里）', () => {
    expect(head).toContain('!hostRef.current?.contains(ae)')
  })
})
