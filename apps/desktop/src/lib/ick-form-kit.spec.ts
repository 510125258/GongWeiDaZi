/** 两块右栏共用**同一份表单皮** —— ick 那一层只许是适配器。
 *
 *  用户口径 2026-10-09：「把 ick 右侧里面的表单样式统一成 irt 右侧面板中一样的风格，这样两个
 *  面板风格统一，用户使用起来方便」。改之前两边各写了一套：ick 是灰蓝底 + 10 圆角 + 标签在左
 *  定宽 52（`.pf-block` / `.pf-row` 那一族），报表那一栏是白底 + 8 圆角 + 32 高的标题栏 + 标注在
 *  **控件上面** —— 同一个右栏换个文件就换一种长相。这一刀把 ick 的表单皮整片删掉，
 *  卡片 / 标题栏 / 标注 / 间距 / 开关**改由 `ReportPanelKit` 一份说了算**。
 *
 *  没有组件测试基建（本仓只测 lib，见 CONTAINER-PLAN §8），所以同 `rail-tab-follows-selection.spec.ts`
 *  那条的写法：读源码守几件**屏幕上看得出来、坏掉时却不报任何错**的形状 —— 再有人在这一层
 *  自己画一遍圆角/底色/定宽，屏幕上是「这一栏又变回从前那样」，而 tsc / 任何测试都不响。
 *
 *  ⚠️ 两条本仓踩过的坑，这里都躲开：
 *  1. 端点**一律取语法结构**（`export function …` / 选择器本身），不取注释里的词 —— `indexOf`
 *     一落空就回 −1、切片成空串，下面每条 `not.toContain` 会一起变绿（假绿）。
 *  2. 说话前**先把注释剔掉**：这两个文件里都有散文在讲「从前那个类名是什么」（讲这一刀删了
 *     什么），不剔的话「旧壳已删」那几条永远红。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
/** 剥掉 `/* … *​/` 与 `// …`：只用来判「代码里还有没有这个名字」，剔完仍要够长（否则是假绿）。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')

const ickRaw = read('../components/ICanvasEditSections.tsx')
const cssRaw = read('../index.css')
const ick = strip(ickRaw)
const css = strip(cssRaw)
const irt = read('../components/ReportDesigner.tsx')
const kit = strip(read('../components/ReportPanelKit.tsx'))

/** 从一个 `export function X(` 切到**下一个顶层声明**（不是切到下一个注释 —— 注释会改）。 */
const upto = (s: string, from: number) => {
  const next = ['\nexport function ', '\nfunction ', '\nexport const ', '\nconst ']
    .map((k) => s.indexOf(k, from + 1))
    .filter((i) => i > from)
  return s.slice(from, next.length ? Math.min(...next) : s.length)
}

const atBlock = ick.indexOf('export function FormBlock(')
const atRow = ick.indexOf('export function FormRow(')
const atSwitch = ick.indexOf('export function FormSwitch(')
const block = upto(ick, atBlock)
const row = upto(ick, atRow)
const sw = upto(ick, atSwitch)

/** CSS 里那条「独占一行的控件吃满整宽」的声明体。 */
const atOnly = css.indexOf('.pf-field > *:only-child')
const only = css.slice(atOnly, css.indexOf('}', atOnly))

describe('ick 右栏 = irt 右栏：同一份表单皮（ReportPanelKit）', () => {
  it('四个切片都切得出来（端点没落空——落空了下面全是假绿）', () => {
    expect(atBlock).toBeGreaterThan(0)
    expect(atRow).toBeGreaterThan(atBlock)
    expect(atSwitch).toBeGreaterThan(atRow)
    expect(block.length).toBeGreaterThan(200)
    expect(row.length).toBeGreaterThan(150)
    expect(sw.length).toBeGreaterThan(80)
    // 剔注释没把文件剔光
    expect(ick.length).toBeGreaterThan(5000)
    expect(css.length).toBeGreaterThan(5000)
    expect(ickRaw.length).toBeGreaterThan(ick.length)
    expect(atOnly).toBeGreaterThan(0)
  })

  it('三件套都是**适配器**：本体交给那一份，自己不留一套', () => {
    expect(block).toContain('className={`pf-block${drop?.over ? \' is-drop\' : \'\'}`}')
    expect(block).toContain('<Block label={title} action={extra}>')
    expect(row).toContain('<RowWide')
    expect(row).toContain('className="pf-field"')
    expect(row).toContain('<Field label={label}>')
    expect(sw).toContain('<SwitchRow label={label}')
    // 反向：适配器里不该再出现「二次发明」的颜色 / 圆角 / 字号（屏幕上一眼就是两种长相）
    for (const s of [block, row, sw]) {
      expect(s).not.toContain('background')
      expect(s).not.toContain('borderRadius')
      expect(s).not.toContain('border:')
      expect(s).not.toContain('fontSize')
      expect(s).not.toContain('padding')
    }
  })

  it('两栏吃的是同一份原件，且那四个原件真的在', () => {
    expect(ick).toContain("from './ReportPanelKit'")
    expect(irt).toContain("from './ReportPanelKit'")
    for (const name of ['Block', 'Field', 'RowWide', 'SwitchRow']) {
      expect(kit).toContain(`export function ${name}(`)
    }
  })

  it('ick 那套旧壳（`.pf-block-h` / `.pf-row*` 一族）在 ick 源码里一个都不剩', () => {
    for (const dead of ['pf-block-h', 'pf-block-b', 'pf-block-x', 'pf-row-h', 'pf-row-b', 'pf-row']) {
      expect(ick).not.toContain(dead)
    }
  })

  it('index.css 里那套旧壳的样式也删干净了（留着就是两套长相的来源）', () => {
    for (const dead of ['.pf-block-h', '.pf-block-b', '.pf-block-x', '.pf-row-h', '.pf-row-b']) {
      expect(css).not.toContain(dead)
    }
    expect(css).not.toContain('.pf-row + .pf-row')
    expect(css).not.toContain('.pf-row {')
  })

  it('ick 那层只剩三条钩子：块间距 12 / 整卡落点 / 一行一件吃满整宽', () => {
    expect(css).toContain('.pf-block + .pf-block')
    expect(css).toContain('.pf-block.is-drop > div')
    expect(css).toContain('.pf-field > .hf-rich')
    // 这一条是四十几个调用点「不写死宽度」的唯一依据：删了它，那一栏会一件缩着一件拉满
    expect(only).toContain('width: 100%')
  })
})
