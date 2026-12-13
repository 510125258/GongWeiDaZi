/** 预览工具条上的两件事：那颗「设计」**站在哪一头**，以及进设计器之后那一栏里
 *  **那颗按钮长什么样**。两件事共用同一组端点（同一只 `PreviewToolbar`），但互不相干，
 *  各有一组判据。
 *
 *  ── 上半：入口站在哪一头 ──
 *
 *  用户 2026-09-26：「顶部栏的设计报表按钮不要夹在其它按钮中间」——它原先排在**分享与导出
 *  两颗图标中间**（那一栏从左到右是：视图控件（适配/缩放/翻页）→ 几颗图标动作 → 全屏 → 关闭）。
 *  它既不是视图控件、也不是那一串图标动作，夹在当中谁也不认它。现在挪到**这一栏的头**上。
 *
 *  为什么只挪不删：它是这一栏里唯一「把人带进另一个界面」的动作，而且与项目树右键那颗
 *  是同一个编辑器（见组件顶上那段散文）；入口没了就等于这个功能没了。
 *
 *  **2026-09-29 这颗按钮改了名**（第 2 期 D 块，文档族要复用它）：属性 `onReportDesign` →
 *  `onDesign`，按钮上那句话改由调用方给（`designLabel`，不传时退回报表那句）。理由见
 *  `docs/DOC-DECK-CANVAS-PLAN.md` §1 判据：**位置与外观**（这一栏的头一个、主色、带文案、
 *  后面跟一条分隔线）是「一份」——三族的产物在这一栏里该长得一样，各写一遍必然漂；
 *  **叫什么名字**是各族自己的话（报表「设计报表」、文档「设计文档」）。所以下面这一组判据
 *  钉的是**形状**，`designLabel` 只钉「它确实从属性来」——至于那句话本身对不对，归各族
 *  自己的语言包管的（`ai.report.design.menu` / `ai.doc.design.menu`）。
 *
 *  没有组件测试基建（本仓只测 lib，见 CONTAINER-PLAN §8），所以同 `report-panel-tips.spec.ts` 的
 *  写法：读源码守几件**屏幕上看得出来、坏掉时却既不报错也不上控制台**的形状。三条静默失败：
 *
 *  ① 块被挪回中间——这正是用户报的那条：按钮照常能点、功能照常能用，只是又杵在别人中间了，
 *     纯靠肉眼看，测试不写就没人拦得住。
 *  ② 分隔线没跟着走——线是长在**挨着别的按钮的那一头**的：留在按钮前面就在整条栏的最左边凭空
 *     多出一道竖线（它左边什么都没有），挪走了却忘了把线挪到后面，就是两块内容之间少一道缝。
 *  ③ 复制粘贴成两份——两颗一模一样的按钮并排。
 *
 *  ── 下半：进设计器之后那一栏（那颗「退出」）──
 *
 *  用户 2026-09-26：**「退出编辑改成退出设计，同时改成主色」**（同一句里两件），紧接着又两句
 *  **「全屏按钮放到退出设计右边」**、**「退出设计也添加图标」**。四件合起来就是这一栏的读法：
 *  **主色带图标带文案的那一颗打头、图标按钮跟在后头**——与普通态那一栏同款（那颗「设计」
 *  也站在头一个）。
 *
 *  这一组的静默失败是**文案**：组件里那句 `defaultValue` 只在**键缺失**时才用，屏幕上的字**来自
 *  语言包**——只改组件、不改语言包，屏幕上**一个字都不动**、也不报任何错（本仓 2026-09-04 与
 *  2026-09-26 各栽过一次）。所以两处都得钉。
 *
 *  端点**一律取语法结构**（`if (designing) {`、`<div className="preview-toolbar">`、`\n  )\n}`），
 *  不取注释里的词——注释是散文、随时会改，`indexOf` 一落空就回 −1、切片成空串，下面每条
 *  `not.toContain` 会一起变绿（本仓踩过两次的老坑）。判据里也不写散文中出现过的词。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync(new URL('../components/PreviewToolbar.tsx', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n')

/** `designing` 那条提前返回在**前**，普通态那条在**后**——同一个 `className` 出现两次，
 *  先取到的是编辑态那条，别取错（取错了下面每条判据都在看另一条工具条，全是假绿）。 */
const atDesigning = src.indexOf('  if (designing) {')
const atDesigningBar = src.indexOf('<div className="preview-toolbar">', atDesigning)
const atDefault = src.indexOf('<div className="preview-toolbar">', atDesigningBar + 1)
const atEnd = src.indexOf('\n  )\n}', atDefault)

/** 普通态那一整条工具条。 */
const bar = src.slice(atDefault, atEnd)

const atGuard = bar.indexOf('{onDesign && (')
/** 那一块自己的收尾（6 格那道 `)}`，与它同级的兄弟块也都收在这个缩进上，取它后面第一个即可）。 */
const atBlockEnd = bar.indexOf('\n      )}\n', atGuard)
const block = bar.slice(atGuard, atBlockEnd)

describe('预览工具条上那颗「设计」：站在这一栏的头', () => {
  it('三个端点都切得出来（端点落空了下面全是假绿）', () => {
    expect(atDesigning).toBeGreaterThan(0)
    expect(atDesigningBar).toBeGreaterThan(atDesigning)
    expect(atDefault).toBeGreaterThan(atDesigningBar)
    expect(atEnd).toBeGreaterThan(atDefault)
    expect(atGuard).toBeGreaterThan(0)
    expect(atBlockEnd).toBeGreaterThan(atGuard)
  })

  it('它是这一栏的**头一个**孩子（前面除了空白什么都不许有）', () => {
    const head = bar.slice('<div className="preview-toolbar">'.length, atGuard)
    expect(head.trim()).toBe('')
    // 全文件只此一处：别处粘一份就又多了颗一样的按钮
    expect(src.match(/\{onDesign && \(/g)).toHaveLength(1)
  })

  it('分隔线在它**后面**（挨着别的按钮的那一头），不在它前面', () => {
    const atButton = block.indexOf('<Button')
    const atDivider = block.indexOf('<Divider')
    expect(atButton).toBeGreaterThan(-1)
    expect(atDivider).toBeGreaterThan(atButton)
    expect(block.match(/<Divider/g)).toHaveLength(1)
    expect(block.match(/<Button/g)).toHaveLength(1)
  })

  it('按钮本身没动：还是带文案、走 primary、点它进的是同一个入口', () => {
    expect(block).toContain('<Button size="small" type="primary" icon={<BuildOutlined />} onClick={onDesign}>')
    // 那句话**从属性来**（`designLabel ?? …`）。写死成某一族的那句就等于这颗按钮只服务那一族，
    // 而它的位置外观本来就是三族共用的——那正是 D 块要拆掉的东西。
    expect(block).toContain("{designLabel ?? t('ai.report.design.menu')}")
    // 属性确实声明了（`??` 拿一个不存在的名字照样编译得过：它只是 `undefined`，
    // 结果是三族全退回报表那句、屏幕上不报任何错——本仓「属性没接上」的老坑）。
    expect(src).toMatch(/^\s*designLabel\?: string$/m)
    expect(src).toMatch(/^\s*onDesign\?: \(\) => void$/m)
    // 编辑态那一条里不许冒出来：那会儿预览体已经被设计器顶掉了
    expect(src.slice(atDesigningBar, atDefault)).not.toContain('onDesign')
  })
})

/** 编辑态那一整条工具条（只剩全屏 + 那颗退出）。 */
const designingBar = src.slice(atDesigningBar, atDefault)

/** 真正在屏幕上跑的那份中文：**运行时装的是语言包里那句值**，组件里那句 `defaultValue`
 *  只在键缺失时才用——所以两处都得钉，只钉组件等于没钉（本仓 2026-09-04 与 2026-09-26
 *  各栽过一次：本地改了、服务端种子没改，屏幕上一个字都不动）。 */
const seed = JSON.parse(
  readFileSync(new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url), 'utf8'),
) as { preview?: { exitEdit?: string } }
/** 冷启动首屏那份内置回落包（`i18n/index.ts` 的 `localCatalog`，只在全新安装 + 无缓存时用）。 */
const localPack = JSON.parse(
  readFileSync(new URL('../i18n/zh-CN.json', import.meta.url), 'utf8'),
) as { preview?: { exitEdit?: string } }

describe('进设计器之后那一栏：那颗按钮长什么样', () => {
  it('文案是「退出设计」、带图标、走主色', () => {
    expect(designingBar).toContain('<Button size="small" type="primary" icon={<RollbackOutlined />} onClick={onExitEdit}>')
    expect(designingBar).toContain("{t('preview.exitEdit', { defaultValue: '退出设计' })}")
    // 用了就得**导进来**：漏了 import 的话这一页整个渲染就炸，而 vitest 走的是文本判据、照样绿
    // （它不做类型检查，`RollbackOutlined` 未定义要到浏览器里才现形）。`[^}]` 会跨行匹配，够用。
    expect(src).toMatch(/import \{[^}]*\bRollbackOutlined\b[^}]*\} from '@ant-design\/icons'/)
    // 全屏还在、且这一栏只有这一颗 antd 按钮（别顺手把别的入口加回来）
    expect(designingBar).toMatch(/<PreviewFullscreenButton\b/)
    expect(designingBar.match(/<Button/g)).toHaveLength(1)
  })

  it('它排在全屏**前面**（反了就成了图标打头，与普通态那颗主色打头不是一个读法）', () => {
    const atExit = designingBar.indexOf('<Button size="small" type="primary" icon={<RollbackOutlined />} onClick={onExitEdit}>')
    const atFullscreen = designingBar.indexOf('<PreviewFullscreenButton')
    expect(atExit).toBeGreaterThan(-1)
    expect(atFullscreen).toBeGreaterThan(atExit)
    expect(designingBar.match(/<PreviewFullscreenButton\b/g)).toHaveLength(1)
  })

  it('语言包里那个键也是「退出设计」（组件里那句只在键缺失时才用）', () => {
    expect(seed.preview?.exitEdit).toBe('退出设计')
    expect(localPack.preview?.exitEdit).toBe('退出设计')
  })
})
