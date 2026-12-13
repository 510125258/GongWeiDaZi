/** 窗口（`panel`）那只框**选中之后那一套**：一道 2px 的环 + 四角那四枚方手柄。
 *
 *  用户 2026-09-26：「窗口组件 选中后的线框以及四角的控制条要和其它组件保持一样」——就是这件。
 *  与其它组件（卡片）不同的是框自己**带 `overflow: hidden`**（标题栏那条带、里面的子卡都要被圆角
 *  裁），所以「选中了」那一套**不能长在框身上**，得长在外面那只栅格项上（`DesignerCard` 也是
 *  外壳 + `ReportCard` 这副构造）。
 *
 *  没有组件测试基建（本仓只测 lib，见 CONTAINER-PLAN §8），所以同 `report-panel-tips.spec.ts` 的
 *  写法：读源码守几件**屏幕上看得出来、坏掉时却既不报错也不上控制台**的形状。三条静默失败：
 *
 *  ① 环画回框自己身上——框那道 1px 的 `outline`（`outlineOffset: -1`）画在**它自己的盒子最里面
 *     那一圈**，比 `inset` 的 `boxShadow` 晚画，于是 2px 的环最外面那 1px 被盖掉，看着只剩 1px
 *     （用户报的就是这一条：「线框细一档」）。
 *  ② 手柄长回框里——`overflow: hidden` 会按圆角把贴角那枚 8×8 方块削掉一角，只剩一枚缩在弧里的
 *     疙瘩；卡片那四枚是**骑在角上**的，两下一比就不一样。
 *  ③ 环挪位置——`inset` 是**让开框线那一圈**的那个数（框线占 [0,1)、环占 [1,3)）：写成 0 又回到
 *     ①，写成 2 就比卡片那圈往里挪一格，`borderRadius` 还得跟着同心（`PANEL_RADIUS_PX - 1`）。
 *
 *  端点**一律取语法结构**（`function PanelBox({`、`  return (`、`\n  )\n}`），不取注释里的词——
 *  注释是散文、随时会改，`indexOf` 一落空就回 −1、切片成空串，下面每条 `not.toContain` 会一起
 *  变绿（本仓踩过两次的老坑）。**这份 spec 把 CRLF 归一了再切**：下面几条判据要读**缩进**
 *  （框收在 6 格、外壳收在 4 格），带不带 `\r` 是两种读法。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')

const atBox = src.indexOf('function PanelBox({')
const atReturn = src.indexOf('  return (', atBox)
const atEnd = src.indexOf('\n  )\n}', atReturn)

/** 整只 `PanelBox`（含它顶上那段散文）。 */
const box = src.slice(atBox, atEnd)
/** 它那个 `return` 里的一段（从 `return (` 到函数收尾）。 */
const body = src.slice(atReturn, atEnd)

const atFrame = body.indexOf('ref={move.setNodeRef}')
const atRing = body.indexOf('{selected || invalid ? (')
const atHandle = body.indexOf('<ResizeHandle')

describe('窗口选中后的那一套：外壳 + 框身两层', () => {
  it('四个端点都切得出来（端点落空了下面全是假绿）', () => {
    expect(atBox).toBeGreaterThan(0)
    expect(atReturn).toBeGreaterThan(atBox)
    expect(atEnd).toBeGreaterThan(atReturn)
    expect(atFrame).toBeGreaterThan(0)
    expect(atRing).toBeGreaterThan(atFrame)
    expect(atHandle).toBeGreaterThan(atRing)
  })

  it('外壳才是那个栅格项（框身只是撑满它）', () => {
    const shell = body.slice(0, atFrame)
    // 🔴 不能是 `data-panel`：工作台分栏的 `react-resizable-panels` 给每块分栏面板盖的正是
    // `data-panel="true"`，而画布住在里面 ⇒ 画布那道 `closest('[data-panel]')` 恒为真，
    // 「点空白取消选中」整条路静默失效（2026-10-09）。见 `ReportDesigner.onCanvasDown`。
    expect(shell).toContain('data-report-frame={frame.id}')
    expect(shell).not.toContain('data-panel={frame.id}')
    expect(shell).toContain("position: 'relative'")
    expect(shell).toContain('gridColumn: `${layout.x + 1} / span ${layout.w}`')
    expect(shell).toContain('gridRow: `${layout.y + 1} / span ${layout.h}`')
    // 框身要**撑满**外壳：掉了这一条框就缩到内容高，栅格占位还在、看上去却是空的
    expect(body).toContain("height: '100%',")
  })

  it('框身还是「一道 1px 的 outline + `overflow: hidden`」，但**不再自己画环**', () => {
    // `overflow: hidden` 是前提（圆角要裁子卡）——它也正是手柄不能长在里面的原因
    expect(body).toContain("overflow: 'hidden'")
    // 第一百九十二轮改：编辑态换成**更亮的虚线**（产物那档 cardBorder 跟底色几乎同色，看不清）
    expect(body).toContain('outline: frame.bordered')
    expect(body).toContain('outlineOffset: -1,')
    expect(body).toContain('borderRadius: PANEL_RADIUS_PX,')
    // 环一旦画回框身上，就被上面那道 outline 盖掉最外那一圈（见文件头 ①）
    expect(box).not.toContain('boxShadow')
  })

  it('环是外壳上另画的一枚绝对定位兄弟，`inset: 1` 正好让开框线那一圈', () => {
    expect(body).toContain("position: 'absolute',")
    expect(body).toMatch(/position: 'absolute',\s*inset: 1,/)
    expect(body).toContain('border: `2px solid ${accent}`')
    // 与卡片那圈同心：外框圆角收进去一格
    expect(body).toContain('borderRadius: PANEL_RADIUS_PX - 1,')
    // 它是画上去的：不接鼠标，免得抢掉框那一层自己的拖拽与点击
    expect(body).toContain("pointerEvents: 'none'")
    // 失效态也画（`accent` 那一处会转成红）
    expect(body).toContain('{selected || invalid ? (')
  })

  it('四角手柄长在**外壳**上：框身先收（6 格那道 `</div>`），外壳最后才收（4 格）', () => {
    // 框开 → … → 框身收尾。这一段最后两道 `</div>` 是**框里最后一个孩子（8 格）与框身自己
    // （6 格）**——6 格这道才是判据：它比外壳那道浅一格，说明框身已经收干净了。中间那段散文
    // 注释用 `(?:…)?` 让掉。
    expect(body.slice(atFrame, atRing)).toMatch(/<\/div>\n      <\/div>\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?$/)
    // 而整段是以**外壳**那道 4 格的 `</div>` 收尾的 ⇒ 环与手柄都在外壳里、框身外
    expect(body.endsWith('\n    </div>')).toBe(true)
    expect(body.match(/<ResizeHandle/g)).toHaveLength(1)
    // 半径跟框走（贴角那枚的落点是按圆角算的，见 `cornerStyle`），`zi: 3` 才压得过子卡
    expect(body).toContain('corner={corner} radius={PANEL_RADIUS_PX} zi={3}')
    expect(body).toContain('{frozen || !selected')
  })
})
