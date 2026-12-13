/** 关联那几处的排布：**加键那颗在弹窗「关联方式」行的右端**（用户 2026-09-26：
 *  「弹窗中添加关联按钮移到关联方式行的靠右处」），**设计器右栏那条链的动作行里
 *  只有加号那颗带字**（用户 2026-09-26：「关联数据源没有看到多个关联入口」），
 *  同一天晚些时候那四件（用户：「关联表名以及关系合成一个项目，不要分开展示」/
 *  「编辑关联弹窗标题直接显示两表关系」/「新建标题改成新建单个数据源和新建关联数据源」/
 *  「新建关联弹窗中，主表行右侧也添加一个图标 hover 说明」）——后三件在文件末尾那一段里，
 *  而**第一件已被同一天更晚的一条推翻**（用户：「右侧卡片中关联关系的标题不需要展示，
 *  点击下方关联列表添加查看窗口」）：那一行整个撤掉、改成点开看，判据见中间那一段；
 *  同一晚用户又提「右侧卡片关联列表中添加左/内 标识」——连法缩成一字标识回到列表里。
 *
 *  那颗「添加关联键」从前是**键那一列底下一颗整宽的按钮**（实测 426 宽、独占 27 高的一行），
 *  把「按什么连」这一段撑得比它的内容高一截；而「关联方式」那一行的右端本来就是一整片空白
 *  （两个词 + 一颗 ⓘ，右边空着三百来像素）。挪过去之后键那一段的高度就是它真正的内容，
 *  弹窗也跟着矮一条。
 *
 *  右栏那一行是同一类毛病：一颗**裸加号**（27px、话在 Tooltip 里）说的却是这一版**新有的**
 *  能力——一份源可以再接一张表。三颗带字的排不下（那一行的可用宽 208；真机上那两颗带字时
 *  94 + 72，加带字那颗 122 与两条 gap ＝ 300），所以那两颗**已经被人看见过**的（编辑 / 取消）
 *  退成图标，加号那颗改成带字。改完中文实测 188；英文那颗带字的没在真机上见过，按真窗口
 *  里那副字推出来约 207（只剩 1px），所以那一行留着 `flexWrap` 兜底。
 *
 *  没有组件测试基建（本仓只测 lib，见 CONTAINER-PLAN §8），所以同 `report-preview-window.spec.ts`
 *  那条的写法：读源码守几件**只有读者那侧看得出来**的形状——关键是这一件（按钮在哪一行里、
 *  哪一颗带字），它坏掉时没有编译期提示，屏幕上只是「按钮又回了下一行」/「入口又只剩一颗图标」。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync(new URL('../components/ReportJoinModal.tsx', import.meta.url), 'utf8')
const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')

/** 「按什么连」那一段里，「关联方式」那一行（从那一行 div 的开头到这一段收尾）。
 *  起点得取那一行 div 本身（`t(...joinType)` 已经在那行的 label 里了，从它切就把 `style={ROW}` 切掉了）。 */
const atType = src.indexOf("t('ai.report.source.joinType'")
const atRow = src.lastIndexOf('<div style={ROW}>', atType)
const typeRow = src.slice(atRow, src.indexOf('</Group>', atType))
/** 它上面那一段：关联键（表头 + 每一组键，从键那一列的渲染到「关联方式」那一行）。 */
const keyBlock = src.slice(src.indexOf('{on.map((pair, i) => ('), atRow)

describe('关联弹窗：加键那颗在「关联方式」行的右端', () => {
  it('加键那颗**只在关联方式那一行**里，且只出现一次', () => {
    expect(src.split('joinAddKey').length - 1).toBe(1)
    expect(typeRow).toContain('joinAddKey')
    // 键那一段（表头 + 每一组键）里没有它了——这正是这一段变矮的原因
    expect(keyBlock).not.toContain('joinAddKey')
    expect(keyBlock).toContain('KEY_GRID')
    // 靠右：那一行是 flex 行，`marginLeft: 'auto'` 才是「推到右端」的那一句
    expect(typeRow).toContain('style={ROW}')
    expect(typeRow).toContain("marginLeft: 'auto'")
    // 仍是次要动作（加一行配置不是这一段的结论），所以还是 text 小按钮
    expect(typeRow).toContain('type="text"')
    expect(typeRow).toContain('PlusOutlined')
  })
})

/** 设计器右栏：配了关联的那张卡底下那行动作（③）。
 *
 *  端点取「③ 动作」那段注释之后的 `{joins.length ? (` 到**它自己**那一层的
 *  `) : null}`——里面还有两处同名的收尾（`joins.length === 1` 那一层，以及那颗「编辑」的
 *  `s.datasetId && s.sheet ? … ) : null}`），所以按**缩进**认（这一层 24 空格，里面那层 28）。 */
const atComment = designer.indexOf('{/* ③ 动作')
const rowStart = designer.indexOf('{joins.length ? (', atComment)
const rowEnd = (() => {
  const m = /\n {24}\) : null\}/.exec(designer.slice(rowStart))
  return m ? rowStart + m.index : -1
})()
const row = designer.slice(rowStart, rowEnd)

describe('右栏一份源那行动作：三颗动作里只有加号那颗带字', () => {
  it('动作行认出来了（端点对得上，不是空切片）', () => {
    expect(atComment).toBeGreaterThan(0)
    expect(rowStart).toBeGreaterThan(atComment)
    expect(rowEnd).toBeGreaterThan(rowStart)
    expect(row).toContain('joinMoreBtn')
  })

  it('「再加一条关联」是那颗按钮的**正文**，不是 Tooltip 里的那句话', () => {
    expect(row.match(/<Button/g)).toHaveLength(3)
    // 正文 = `{t('…joinMoreBtn'…)}` 紧跟着 `</Button>`（这个文件是 CRLF）
    expect(row).toMatch(/\{t\('ai\.report\.source\.joinMoreBtn'[\s\S]{0,200}?\}\)\}\r?\n\s*<\/Button>/)
  })

  it('另外两颗是纯图标（话在 Tooltip 里），与上面链卡逐条那两行同一副', () => {
    expect(row.match(/icon=\{</g)).toHaveLength(3)
    expect(row).toContain("title={t('ai.report.source.joinEditBtn'")
    expect(row).toContain("title={t('ai.report.source.joinClear'")
    // 字**不再**当正文（这正是腾出宽度的那一步）
    expect(row).not.toMatch(/>\s*\{t\('ai\.report\.source\.joinEditBtn'/)
    expect(row).not.toMatch(/>\s*\{t\('ai\.report\.source\.joinClear'/)
  })

  /** 2026-09-26「不限制关联数」之后这一行的形状：**条数不限**，所以
   *  ①这一行的开头就是 `{joins.length ? (`（`rowStart` 那个锚用的正是它——回退成「一条才出」
   *  的话这里切不出这一行，上面那条判据跟着红）；②一颗也不灰（从前到上限那颗是灰的，还带一句
   *  `joinMoreFull` 的 Tooltip）；③那两颗图标只在**一条**那一支里出——两条以上时它们长在每一条
   *  自己的那一行里（`joins.length === 1` 这个判据这一栏里别处还有，所以只在 `row` 里认）。 */
  it('条数不设上限之后：这一行一条与多条都出，那两颗图标只在一条时出，加号那颗不灰', () => {
    expect(rowStart).toBeGreaterThan(0)
    expect(row.startsWith('{joins.length ? (')).toBe(true)
    expect(row).toContain('{joins.length === 1 ? (')
    expect(row).not.toContain('disabled=')
    expect(designer).not.toContain('joinMoreFull')
  })

  it('放不下时是换行，不是从卡片两侧溢出去（英文那颗只剩 1px）', () => {
    // 这一句在中文里用不上（188 ≤ 208），它是给英文与别的字号留的兜底——
    // 删掉同样没有编译期提示，真挤出去时三颗会一起从卡片边框外溢出来
    expect(row).toContain("flexWrap: 'wrap'")
  })
})

/** 右栏那张关联卡 2026-09-26 **晚**起的形状（用户：「右侧卡片中关联关系的标题不需要展示，
 *  点击下方关联列表添加查看窗口」）——**这一条推翻了同一天早些时候那一版**（§21.16：把表名与
 *  连接方式合成 `订单 ⇄ 客户〔左连接〕` 一个读数）。合成的判断没错（它们确实是一件事），撤的是
 *  「这件事要不要在 280px 的右栏里恒占一行」：链上三个表名挤成 `订… ⇄ 客… ⇄ 区…`，而它其实是
 *  **要的时候才要**的信息。于是那一行整个撤掉，改**点开看**（`ReportJoinViewModal`）。
 *
 *  于是这一条要守两件，而且**第二件是这一轮里最要紧的一件**：
 *
 *  1. **① 那一行真的没有了**（`SwapOutlined` / `JOIN_TYPE_PILL` / `typeWord` 全文件不在）——
 *     撤得不干净的话，卡片上会同时有那一行**和**点开的那只窗，同一件事两处说。
 *  2. **「关联列表」整块点得开**，且点的是**查看**（`setJoinView`）不是**改**（`setJoinFlow`）。
 *     撤掉 ① 之后，**表名在右栏里一个都不剩**（读数那行只说行数；连法缩成一字标识留在列表里，
 *     见下面那一节），唯一看得见表名的地方就是点开的那只窗——所以 `onClick` 一旦在某次重排里
 *     掉了、或点的那块变成不可点的元素，屏幕上**不会报任何错**，只是那份信息再也拿不到。
 *     探针 `.not.toContain('setJoinFlow(')` 守的是另一半：点一条关联弹出编辑窗（改是铅笔那颗
 *     的事），比拿不到信息更糟。
 *
 *  切片：一条那条路从分支头 `{joins.length === 1 ? (` 到分支分隔 `) : (`（**整块可点的那一片**）；
 *  链上那条路从每一行里那句 `setJoinView(` 到那只可点 span 收尾（**只有键那一段可点**，序号、
 *  标识与两颗按钮都在这一片外面）。**别拿注释里的词当端点**——2026-09-26 深夜那两枚 Tooltip 撤掉
 *  之后（`joinViewHint*` 随之从 seed 里删了），原来的端点就落在一个不存在的字符串上（`indexOf`
 *  回 −1，切片成了空串，于是所有 `not.toContain` 判据一起变绿）——注释是散文，改文案时会动。 */
const atOne = designer.indexOf('{joins.length === 1 ? (')
const oneBlock = designer.slice(atOne, designer.indexOf(') : (', atOne))
/** 链上逐条那一整支（`{joins.map((j, i) => (` 到它后面那段「③ 动作」的注释）——标识、序号、
 *  可点的那一段键、两颗按钮的**相对位置**都在这一片里认。 */
const atChainRow = designer.indexOf('{joins.map((j, i) => (')
const chainRow = designer.slice(atChainRow, designer.indexOf('{/* ③ 动作', atChainRow))
/** 链上那一段**真可点的键**（那句 `setJoinView(` 开头，到那只 span 收尾）。 */
const atChainBlock = designer.indexOf('setJoinView(', atChainRow)
const chainBlock = designer.slice(atChainBlock, designer.indexOf('</span>', atChainBlock))

describe('右栏关联卡：表名那一行撤了，「关联列表」整块点得开', () => {
  it('① 那行表名 + 连法整个没有了（撤得干净，不留两处说同一件事）', () => {
    expect(designer).not.toContain('SwapOutlined')
    expect(designer).not.toContain('JOIN_TYPE_PILL')
    expect(designer).not.toContain('typeWord')
    // 撤掉的那两枚 Tooltip 也跟着走：表名在右栏里一个都不印了
    expect(designer).not.toContain('joinMainLabel')
    expect(designer).not.toContain('joinWithLabel')
  })

  it('读数那一行还在（卡里唯一一处读数，也是唯一会警告放大的地方）', () => {
    expect(designer).toContain('{jrows ? (')
    expect(designer).toContain('blown')
  })

  it('两条路都切出来了（端点对得上，不是空切片）', () => {
    expect(atOne).toBeGreaterThan(0)
    expect(atChainRow).toBeGreaterThan(atOne)
    expect(atChainBlock).toBeGreaterThan(atChainRow)
    expect(oneBlock).toContain('JOIN_KEY_PILL')
    expect(chainBlock).toContain('JOIN_KEY_PILL')
  })

  it('一条那条路：点的是**整块**（「关联键」三个字与底下的键一起），且手型', () => {
    expect(oneBlock).toContain("cursor: 'pointer'")
    expect(oneBlock).toContain('setJoinView(')
    // 整块 = label 与键在同一个可点的容器里（只让胶囊可点就成了「有的地方点得动、有的点不动」）
    expect(oneBlock).toContain('joinKeysLabel')
    expect(oneBlock).toContain('chain: 1')
    expect(oneBlock).toContain('prior: []')
  })

  it('链上那条路：点的是**这一条自己那一行的键**（prior 截到它之前）', () => {
    expect(chainBlock).toContain("cursor: 'pointer'")
    expect(chainBlock).toContain('setJoinView(')
    expect(chainBlock).toContain('joins.slice(0, i)')
    expect(chainBlock).toContain('chain: joins.length')
  })

  it('点的范围不含那两颗真动作（垫一层「查看」在底下会让人点错东西）', () => {
    // 链上那两颗图标按钮与键同住一行——它们必须在可点区块**外面**：可点的 span 在那两颗
    // **之前**就收尾了（`chainBlock` 停在它自己那只 `</span>` 上）
    expect(chainRow).toContain('joinEditOne')
    expect(chainRow).toContain('joinRemoveOneTip')
    expect(chainRow.indexOf('setJoinView(')).toBeLessThan(chainRow.indexOf('joinEditOne'))
    expect(chainBlock).not.toContain('joinRemoveOneTip')
    expect(chainBlock).not.toContain('joinEditOne')
  })

  it('可点区块里的胶囊**不留原生 `title`**（两只 Tooltip 会叠在一起）', () => {
    // 原生 title 是浏览器的、不归 antd 管：这一块挂上 antd Tooltip 之后，指针停在胶囊上超过
    // 一秒就是两只 Tooltip 同时在场。删掉原生那句是**安静**的（少一句悬停说明），
    // 反过来加回去也一样安静（多一只叠着的框）——所以两头都钉。
    expect(oneBlock).not.toContain('joinKeyTip')
    expect(chainBlock).not.toContain('joinKeyTip')
    // 它没死：预览弹窗里那几枚胶囊还念着「主表 X = 关联表 Y」（`report-join-chain.spec.ts` 守着）
    expect(designer).not.toContain('joinKeyTip')
  })

  it('点开的是**看**，不是**改**（改仍是铅笔那颗的事）', () => {
    expect(oneBlock).not.toContain('setJoinFlow(')
    expect(chainBlock).not.toContain('setJoinFlow(')
  })

  it('那只窗挂上了，且拿得到行数读数（`rows: jr`）', () => {
    expect(designer).toContain('<ReportJoinViewModal')
    expect(designer).toContain('useState<JoinViewTarget | null>(null)')
    expect(designer).toContain('rows: jr')
  })
})

/** 「关联列表」里那枚**一字标识**：这一条是左还是内（2026-09-26 用户：「右侧卡片关联列表中添加
 *  左/内 标识」）。
 *
 *  它补的是**上面那条撤掉之后留下的洞**：表名与连法搬进「查看关联」那只窗之后，卡上不再印
 *  它们——而「这条是左还是内」是读那张卡时经常要问的一件事（行数那句读数为什么比主表**少**，
 *  只有内连接说得清：左连接只会持平或变多）。全称写不下（链上逐条那一行可用宽 208，还要放
 *  序号、键胶囊、两颗按钮），所以缩成首字；全称在编辑弹窗「关联方式」与那只查看窗里都写全着。
 *
 *  两处各一枚，都落在「关联列表」里：一条那条路在「关联键」那三个字的**右边同一行**（它是这
 *  一段的一个属性，不是新的一段读数——单独占一行就是把卡片撑高一条，而那一行本来只有三个字、
 *  右边空着一大片）；链上在**序号与键之间**，且**在可点区块外面**（挨着序号那一侧，那一侧本来
 *  就说「这一条是谁」；放进可点区块里还会让点标识也弹查看窗，而它看起来不像键）。
 *
 *  四件坏了都安静：标识不再出（连法又只剩点开才看得见，而这正是它被加回来的原因）、多出一只
 *  Tooltip（指针停上去两只叠在一起）、键胶囊的皮被抄到它身上（并排的两枚分不清谁是谁）、
 *  两处各写一遍 ternary（改语言或改词时漂一半）。 */
describe('右栏关联列表：每一条带一枚「左 / 内」标识', () => {
  const atTag = designer.indexOf('const JOIN_TYPE_TAG: CSSProperties = {')
  const tagStyle = designer.slice(atTag, designer.indexOf('}', atTag))

  it('标识的皮与关联键那副**不是同一副**（并排的两枚要分得出谁是谁）', () => {
    expect(atTag).toBeGreaterThan(0)
    expect(tagStyle).toContain("background: 'rgba(0, 0, 0, .06)'")
    expect(tagStyle).toContain("flex: 'none'")
    // 键那副是白底淡蓝边（`JOIN_KEY_PILL`）；标识抄过去的话两枚胶囊长得一模一样
    expect(tagStyle).not.toContain('#fff')
    expect(tagStyle).not.toContain('#e8eef7')
  })

  it('一条那条路：标识在「关联键」那三个字右边、同一行里', () => {
    expect(oneBlock).toContain('JOIN_TYPE_TAG')
    expect(oneBlock).toContain('joinTag(joins[0])')
    // 同一行 = 落在标签那个 flex 行里、且在标签**之后**（这一片里两处都只出现一次）
    expect(oneBlock.indexOf('joinKeysLabel')).toBeLessThan(oneBlock.indexOf('JOIN_TYPE_TAG'))
    // 光秃秃一枚 span：**没被 Tooltip 包住**（这一块整块挂着一只，再套一只就是两只叠在一起）。
    // 加了壳这句话就匹配不上——这正是判据，不用去数 Tooltip 的个数。
    expect(designer).toContain('<span style={JOIN_TYPE_TAG}>{joinTag(joins[0])}</span>')
  })

  it('链上那条路：标识在序号与键之间，且在**可点区块外面**', () => {
    expect(atChainRow).toBeGreaterThan(0)
    expect(chainRow).toContain('joinTag(j)')
    expect(chainRow.indexOf('{i + 1}')).toBeLessThan(chainRow.indexOf('JOIN_TYPE_TAG'))
    // 键那一块（可点的那个 span，它的 `setJoinView(` 就在链上那一段切片里）在它后面——标识不在可点范围里
    expect(chainRow.indexOf('JOIN_TYPE_TAG')).toBeLessThan(chainRow.indexOf('setJoinView('))
    expect(chainBlock).not.toContain('JOIN_TYPE_TAG')
    expect(designer).toContain('<span style={JOIN_TYPE_TAG}>{joinTag(j)}</span>')
  })

  it('两处共用一处算法，且那两个词在 seed 里（`report-join-chain.spec.ts` 双向守着）', () => {
    // 定义一次 + 两处调用；各写一遍 ternary 的话改语言时会漂一半
    expect(designer.match(/joinTag\(/g)).toHaveLength(2)
    expect(designer).toContain("t('ai.report.source.joinTagInner'")
    expect(designer).toContain("t('ai.report.source.joinTagLeft'")
    // 从前那个把连法写成整词的助手不许回来——它正是被这一枚一字标识替掉的
    expect(designer).not.toContain('typeWord')
  })
})

/** 那只弹窗上同一天的几件：**「改」那条路的标题只说窗口、表名串在内容区顶上居中摆**、
 *  **「关联表」按文件那一格不留空**（「关联表直接显示下拉的名称，不要留空」）、
 *  **新建那条路的主表行也要有一颗 ⓘ**（「新建关联弹窗中，主表行右侧也添加一个图标 hover 说明」）。
 *
 *  **2026-09-26 深夜用户又改了第一件**（「编辑窗口中标题应该为编辑关联，将后面的关联关系移到
 *  内容区居中」）：标题从前是「改关联：订单 ⇄ 客户」（表名当标题用），现在恒是「编辑关联」，
 *  那串表名到内容区**顶上居中**摆一条——与只读的「查看关联」窗同一副摆法（`JoinChainLine`）。
 *  两件坏掉都安静：标题又吃进表名（链一长就在恒宽的标题栏里说残）、或者那一条链从内容区消失
 *  （表名在整只窗里只剩「关联表」那一半）。 */
describe('关联弹窗：标题只说窗口、表名串在内容区、关联表那格不留空、主表行两路都有 ⓘ', () => {
  it('「改」的标题恒是「编辑关联」；那串表名搬进内容区，居中摆（两窗共用一处摆法）', () => {
    // 标题**不吃参数**（从前那个 `source` 装的就是下面这串表名，跟着一起删了）
    expect(src).toContain("t('ai.report.source.joinEdit', { defaultValue: zh ? '编辑关联' : 'Edit join' })")
    expect(src).not.toContain('source: editTables')
    // 内容区：**分段**的念法（段数 = 前面几条 + 2，`report-sources.spec.ts` 里逐条钉着）+ 共用摆法
    expect(src).toContain('const editTables = joinChainTables(')
    expect(src).toContain('<JoinChainLine names={editTables} />')
    // 只在「改第几条」这条路上摆：那一条链的最后一环就是这一格正在改的那张表
    expect(src).toContain('{initial?.join ? (')
    // 从前那两个写法都不许回来：喂逻辑名的标题、以及把整串表名拼成一句话的那个念法
    expect(src).not.toContain('改关联：${initial.sourceId}')
    expect(src).not.toContain('joinChainNames')
  })

  it('「关联表」按文件那一格显示当前这张表的名字，不是灰占位符', () => {
    expect(src).toContain('value={s.fileId ? `f:${s.fileId}` : s.sheet || undefined}')
    // 值不在树里时 antd 拿**值本身**当标签（`rc-tree-select` 的 `label ?? value`）；
    // 那颗占位符文案（`joinCurrent`）已无人读，seed 里也删了（`report-join-chain.spec.ts` 双向守着）
    expect(src).not.toContain('joinCurrent')
  })

  it('主表那行的 ⓘ 两条路都有：新建那条讲「主表是什么」，改那条讲「为什么它是死的」', () => {
    // 主表那一行：从 `joinMain` 那个 label 到它自己的收尾（`{sideErr(left)}`）
    const mainRow = src.slice(src.indexOf("t('ai.report.source.joinMain'"), src.indexOf("{sideErr(left)}"))
    expect(mainRow).toContain("t('ai.report.source.joinMainLocked'")
    expect(mainRow).toContain("t('ai.report.source.joinMainHint'")
    // 两句都在 Tooltip 里（悬停才出），且都挂在行尾那枚 ⓘ 上
    expect(src.split('joinMainHint').length - 1).toBe(1)
    expect(mainRow).toContain('<InfoCircleOutlined style={INFO} />')
  })
})

/** 点开的那只**只读**窗口（`ReportJoinViewModal`，2026-09-26 晚新建；深夜重排过一版）。
 *
 *  它承接的正是右栏那张卡撤掉的那一行：**哪两张表、按什么方式连、按哪几列对上、连出来多少**。
 *  所以它漏说一件，就等于那份信息在整个右栏里消失（卡上只剩行数那一句读数）——四条各钉一枚。
 *
 *  **2026-09-26 深夜用户改了摆法**（「标题固定为关联关系，把真实关联关系放到内容区，内容区要重新
 *  布局，要求清晰 / 对称 / 平衡 / 不冗余」）：标题从前是 `查看关联：订单 ⇄ 客户`，而块身第一二行
 *  又写 `左表 订单` / `右表 客户`——**同一串表名说了两遍**。现在标题恒是「关联关系」（`joinView`
 *  **不再吃参数**），表名只在块身出现一次，且从「标注 + 值」的四行改成**三条居中的横带**
 *  （链 → 关联键 → 行数）。连法当时从单独一行挪到**它自己那一环的接缝上**，**当天深夜又被用户
 *  挪了两次**（「把连接方式移到关联键下方的关系中」→「连接方式放到有=号那一行中」）：现在它在
 *  **那几组 `=` 键的同一行**里、缀在它们后面，与它们同一枚胶囊皮，**链上一枚连法都没有**
 *  （那只「接缝上挂什么」的参数跟着删了）——两窗的链因此一模一样。
 *  所以下面这些判据里，最要紧的两条是**反着的**：① 那两行 `joinViewLeft` / `joinViewRight`
 *  与链上那句解释 `joinMainLockedChain` **在这只窗里不许回来**（它们是这一版撤掉的冗余）；
 *  ② 表名串必须是**按段**摆的（`joinChainTables`），不是拼成一整句再印——拼成一整句就又回到
 *  「把标题当内容用」那一版了。
 *
 *  **它必须一个控件都没有**（这一条是「只读」的全部含义）：把它做成「编辑窗禁用一遍」的话，
 *  那五步（主表 / 文件 / 表 / 键 / 方式）禁用之后剩下的形状与这里的几条横带不是一回事，而用户
 *  点的是「看一下」——点开却看见一片灰着的表单，第一反应是「这里坏了」。所以判据是**整只窗里
 *  只有一个 `onClick`**（footer 那颗「关闭」），多一个就是有人往里加了控件。 */
describe('「查看关联」窗口：只读，四件事说全', () => {
  const view = readFileSync(new URL('../components/ReportJoinViewModal.tsx', import.meta.url), 'utf8')

  it('一个控件都没有：整只窗只有一个 `onClick`，就是 footer 那颗「关闭」', () => {
    expect(view.match(/onClick=/g)).toHaveLength(1)
    expect(view).toContain("t('ai.common.close'")
    // 没有「保存 / 确定 / 改」那类收尾动作
    expect(view).not.toContain('onOk')
    expect(view).toContain('footer={')
  })

  it('四件事说全：两张表、连接方式、关联键、行数', () => {
    expect(view).toContain('joinChainTables(')
    expect(view).toContain("t('ai.report.source.joinLeft'")
    expect(view).toContain("t('ai.report.source.joinInner'")
    expect(view).toContain("t('ai.report.source.joinKeysLabel'")
    expect(view).toContain("t('ai.report.source.joinRows'")
  })

  it('标题**恒是「关联关系」**，表名不再当标题用（内容区才是说事的地方）', () => {
    expect(view).toContain("t('ai.report.source.joinView', { defaultValue: zh ? '关联关系' : 'Join relation' })")
    expect(view).not.toContain("t('ai.report.source.joinView', { tables")
    // 那条「一整串表名」的念法这只窗已经不读了（它要的是**分段**）；改的那只窗还在读
    expect(view).not.toContain('joinChainNames(')
  })

  it('表名串在内容区**按段摆**，且摆法交给两窗共用的那一处（`JoinChainLine`）', () => {
    expect(view).toContain('<JoinChainLine names={tables} />')
    // 分段、接缝与折行的规则**只有一处定义**（`JoinChainLine.tsx`，下面那一段逐条钉着）——
    // 这只窗自己不再摆一遍，链上也**不许再挂别的东西**（连法已经挪到下面，见下一条）
    expect(view).not.toContain('HERO_ITEM')
    expect(view).not.toContain('names.map(')
    expect(view).not.toContain('lastJunction')
  })

  it('**连接方式与那几组 `=` 键同一行**（缀在键后面；不挂链上，也不单独占一行）', () => {
    // 端点都取语法结构（`flexWrap: 'wrap'` 是键那一行自己的样式、`{rows ? (` 是下面那条横带的开头），
    // **别拿注释里的词当端点**——注释是散文，改文案时会动（§21.19 踩过：端点一落空，整片判据变绿）
    const atKeysRow = view.indexOf("flexWrap: 'wrap'")
    const atRows = view.indexOf('{rows ? (', atKeysRow)
    expect(atKeysRow).toBeGreaterThan(0)
    expect(atRows).toBeGreaterThan(atKeysRow)
    const keysRow = view.slice(atKeysRow, atRows)
    // 键的念法与连法在**同一片**里，且键在前、连法在后（读作 `订单编号 = 工号　左连接`）
    expect(keysRow).toContain('join.on.map(')
    expect(keysRow).toContain('{typeWord}')
    expect(keysRow.indexOf('join.on.map(')).toBeLessThan(keysRow.indexOf('{typeWord}'))
    // 而且**住在那只 span 里面**：连法那颗一收尾，紧跟的就是键那一行与那条带自己的收尾。
    // 单独占一行的话（上一版的摆法）中间会多出一只 `</span>`——这条是「同一行」的全部含义，
    // 只钉 `{typeWord}` 在不在这一片里是钉不住的（挪回下面照样在这一片里）。
    expect(view).toMatch(/\{typeWord\}<\/span>\s*<\/span>\s*<\/div>/)
  })

  it('撤掉的是冗余：没有「左表 / 右表」两行，也没有链上那句解释', () => {
    // 左右由**位置**说（链头在左、这一条的右表在最后一环）——这是这一版唯一敢省掉的东西
    expect(view).not.toContain('joinViewLeft')
    expect(view).not.toContain('joinViewRight')
    // 那句是**编辑窗**的：它回答「左边那列里为什么能选到 `客户·区域`」，而这里一个控件都没有
    expect(view).not.toContain('joinMainLockedChain')
    // 单占一行的「关联方式」那一行也并进链里了
    expect(view).not.toContain("t('ai.report.source.joinType'")
  })

  it('链上多说一句：行数是**整条链之后**的', () => {
    expect(view).toContain("t('ai.report.source.joinViewChain'")
    expect(view).toContain('chain > 1')
  })

  it('行数算不出来时整行不出，且放大仍上 warn 色（与右栏那一行同一条线）', () => {
    expect(view).toContain('{rows ? (')
    expect(view).toContain('JOIN_ROW_WARN_RATIO')
    expect(view).toContain('#d48806')
  })

  it('关得掉、且挂进 `overlayContainer`（全屏时弹层挂 body 会被盖住）', () => {
    expect(view).toContain('onCancel={onClose}')
    expect(view).toContain('getContainer={overlayContainer}')
  })
})

/** 那一条链在版面上的**摆法**：两窗共用一处（`JoinChainLine`，2026-09-26 深夜抽出来）。
 *
 *  只读窗（`ReportJoinViewModal`）块身第一条横带、编辑窗（`ReportJoinModal`）内容区顶上那一条，
 *  摆的是同一个东西——**同一件事在两处的摆法必须由一处给**：各写一遍的话，改字重、改接缝、
 *  改折行规则时只改得动一半，屏幕上就出现「同一个念法两个长相」。
 *
 *  坏掉都没有编译期提示，只是长得不对：链条靠左（用户要的是**居中**）、折行时把一枚胶囊与它
 *  后面那张表拆到两行上（屏幕上出现一行以孤零零一枚胶囊收尾）。 */
describe('那一条链的摆法：居中、按段、两窗共用一处', () => {
  const chain = readFileSync(new URL('../components/JoinChainLine.tsx', import.meta.url), 'utf8')
  const view = readFileSync(new URL('../components/ReportJoinViewModal.tsx', import.meta.url), 'utf8')

  it('居中 + 按段摆 + 接缝与它后面那张表同住一枚（折行不许拆开）', () => {
    expect(chain).toContain("justifyContent: 'center'")
    expect(chain).toContain('names.map((name, i) => (')
    // 第一环前面没有接缝（`i > 0` 那道判断），往后每一环都是「一枚 ⇄ + 一张表名」同住一枚
    expect(chain).toContain('{i > 0 ? <span style={ARROW}>⇄</span> : null}')
    expect(chain).toContain('HERO_ITEM')
  })

  it('两个窗都读它，谁也不许自己再摆一遍（表名那一串只画一次）', () => {
    expect(src).toContain('<JoinChainLine names={editTables} />')
    expect(view).toContain('<JoinChainLine names={tables} />')
    expect(src).not.toContain('HERO_ITEM')
    expect(view).not.toContain('HERO_ITEM')
    /** **链上不带任何别的东西**：连法 2026-09-26 深夜从「当前那一环的接缝」挪到了**关联键下方**
     *  （用户：「把连接方式移到关联键下方的关系中」），两窗的链因此长得一模一样。所以连「接缝上挂
     *  点什么」这个口子都不留——那只 `lastJunction` 没了，**三处都不许再出现**（留一个没人用的
     *  参数，下一个人就会往里塞东西）。 */
    expect(chain).not.toContain('lastJunction')
    expect(src).not.toContain('lastJunction')
    expect(view).not.toContain('lastJunction')
  })

  it('这一处一个 `t()` 都不调（读文案的话必须进 `report-join-chain.spec.ts` 那份具名名单）', () => {
    expect(chain).not.toContain('useTranslation')
    expect(chain).not.toContain('ai.report.source.')
  })
})
