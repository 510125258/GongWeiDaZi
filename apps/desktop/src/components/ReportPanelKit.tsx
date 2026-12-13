/** 右栏共用的构件与刻度。**两位读者**：报表设计器那三个面（**属性面板 / 筛选器面板 / 数据源块**）
 *  ——它们本来就住在这里；以及 iCanvas（`.ick`）那一栏的表单（2026-10-09 起）——那栏的
 *  `FormBlock` / `FormRow` / `FormSwitch` 是这一层的**适配器**，不是第二套样式。
 *
 *  第二个读者是用户点名要的：「把 ick 右侧里面的表单样式统一成 irt 右侧面板中一样的风格，这样两个
 *  面板风格统一，用户使用起来方便」。**做法是让 ick 那一栏用这一层的原件**，不是在那边照抄一份
 *  长得很像的 CSS——照抄会当场变成第四份手写样式（这个文件存在的理由，就是下面那一段）。
 *  ick 那边留下的只有那层壳（`.pf-block` 的拖拽落点、`RowWide` 上挂的 `.pf-field`），
 *  卡片/标题栏/标注/间距/开关**一样都不在那边**。
 *
 *  为什么要有这一层：右栏是**一列**，读者眼里它是同一块地方，可它由三份各自手写样式的代码拼出来
 *  ——同一件「标注 + 控件」的三次抄写（`ReportPropertyPanel` 的 `Field`、`ReportFilterPanel` 里
 *  那份逐字相同的副本、`ReportDesigner` 里数据源那几行），于是同一个「删除」在三个文件里分别是
 *  文字 `−`、20×20 图标、18×18 图标三种样子。**统一不是把三处改得一样，是让它们只剩一处。**
 *
 *  这一层管四件事，也**只管**这四件事：
 *
 *  - **分块**：`Block` 是一张**常卡片**（标题栏 + 分割线 + 块身；属性面板那四块「数据 / 样式 /
 *    筛选 / 下钻」）。从前组头只是一行粗体字，而组间距与字段间距都是 12——块的边界与字段的边界
 *    长得一样，等于没有边界。
 *  - **一行**：`CompactRow`（合并边框的一行）+ `FILL` / `side()` 两个宽度角色。
 *    **一行里有两件以上的表单，一律各自 `FILL` 平分**——见下面「溢出怎么保证」第 2 条。
 *    **面板里不许再出现裸的 flex 宽度**：`110`/`100`/`92`/`90`/`80` 那种数字各写一处，
 *    面板一加宽就得挨个找（这次加宽 20 时正是如此）。
 *  - **字**：`TEXT` 三档（标题 / 标注 / 提示）+ `Hint`（一句解释）+ `StatusChip`（一条现状）。
 *    从前次要字有四种写法（`opacity: .75 / .65 / .85` 与 `type="secondary"`）、字号有 11 与 12 两种混用。
 *  - **动作**：`RemoveButton`（行尾删除）/ `AddButton`（块尾新增，通栏）/ `SwitchRow`（开关独占一行）
 *    / `HeadSwitch`（同一颗开关挂在卡标题栏右侧——卡标题就是它的名字）/ `HeadButton`（卡标题栏上的
 *    按钮：**文字样式、不带图标**）。
 *
 *  **溢出怎么保证**（用户口径：不能有溢出可能）。三层，前两层是手段，第三层是判据：
 *
 *  1. 行内**可长文本**的控件一律 `FILL`——它带着 `minWidth: 0`。flex 项缺了它，`min-width: auto`
 *     会让控件按「内容的最小宽」撑住不缩，整行于是比容器宽，屏幕上是横向滚动条或者被裁掉。
 *  2. 行内**两件以上的表单**（下拉、输入框）一律**每件一个 `FILL`**：基准都是 0，于是它们把这一行
 *     **平分**，行宽恒等于容器宽——加宽面板时每件都跟着变宽，谁也不会把谁挤出去。从前这里是
 *     「一件定宽 + 一件吃剩余」（`side()` 配 `FILL`，甚至还有 `lead()`/`leadFit()` 两种带地板的
 *     变体）：定宽那件在面板加宽时**一点不变**，而同一行里两件都是正文时，定宽那件白占的宽度
 *     正是另一件被省略号吃掉的那截（实测：排序行的列名只剩 57px）。**定宽如今只剩一种用法**：
 *     与自适应控件同行、且自己是短枚举的那一颗（下钻的「动作」），见 `side()`。
 *  3. 那两条都做对之后，容器**不需要** `overflow-x: hidden`——留着它反而把做错的地方盖住。
 *     所以右栏只在 `ReportDesigner` 里那一层 `aside` 上挂了一条兜底（它自己那段注释里写着
 *     为什么它是兜底、以及为什么没加进 `PANE`），而验收判据量的是**每一行**
 *     （`scrollWidth <= clientWidth`），不是那个容器。
 */
import {
  Children,
  Fragment,
  isValidElement,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Popconfirm, Segmented, Switch, Tooltip, Typography } from 'antd'
import { DeleteOutlined, InfoCircleOutlined, PlusOutlined } from '@ant-design/icons'
import { segRowSplits } from '../lib/report-seg-rows'
import { TIPS_SCOPE_ATTR, TIPS_SCOPE_PANEL } from '../lib/overlay-container'

/** 间距**四级**刻度（不是随手取的四个数：块的边界靠 12，块内 8，一叠行之间 6，标注到控件 4）。 */
export const GAP = { block: 12, field: 8, row: 6, label: 4 } as const

/** 行内宽度 token。**只有三个数**：与自适应控件同行的短枚举（`side` / `sideTight`）与行尾图标
 *  （`icon`）。
 *
 *  112 的刻度对着这一族里最长的那几句：下钻的「动作」是 `原位` / `抽屉` / `弹窗`（英译
 *  `In place` / `Drawer` / `Modal`），12px 下最长约 55px，加上选择器左右内边距与箭头约 95
 *  ——再窄就会被省略号吃掉。（同一个数从前也用在筛选算子上，那几颗如今一律 `FILL` 平分。） */
export const W = { side: 112, sideTight: 88, icon: 24 } as const

/** 拖拽手柄的颜色。**写死的一个灰**，不跟报表主题走：手柄是**面板自己的**零件，而面板恒是白底
 *  （`PANE` 的 `#fff`）——从前筛选器那一面拿 `theme.page.muted` 画它，选到「大屏」主题时同一个
 *  面板里两根手柄一个 `rgba(0,0,0,.45)` 一个 `#8b98a9`，像是两种东西；而主题里那几个色本来就是给
 *  画布上的卡片配的，白底上未必读得清。 */
export const HANDLE_COLOR = 'rgba(0, 0, 0, .45)'

/** 字三档。**只有一个字号**（12）：层次由字重与颜色给，不由 11/12 那一像素给。
 *  `hint` 不带色——它一律走 antd 的 `type`（`secondary` / `warning` / `danger`），
 *  那样才跟着主题的语义色走，而不是写死一个透明度。 */
export const TEXT = {
  title: { fontSize: 12, fontWeight: 600 } as CSSProperties,
  label: { fontSize: 12, opacity: 0.75 } as CSSProperties,
  hint: { fontSize: 12 } as CSSProperties,
}

/** **脚上那两格灰字**（说明句在左、读数在右）共用的那一档。与 `TEXT.hint` 同号（12），
 *  颜色另取一支**蓝灰**、**不走 antd 的 `type="secondary"`**：面板恒是白底，`rgba(0,0,0,.45)`
 *  偏中性、跟卡片那几层边框灰挤在一起，而 `#8c94a8` 与框里的小徽标（`CHIP`）同色 ——
 *  一眼读得出「这是附注，不是内容」。
 *
 *  **超宽不折行**（用户 2026-10-09：「超宽不要换行使用tooltiops」）：一句说明撑不下时截成
 *  省略号，行高因此恒是一行 —— 折行会把「头 / 框 / 脚」这只三段骨架里最底下那一段顶高，
 *  一栏比另一栏高出一截，切页签时弹窗跟着一跳。`minWidth: 0` 是这一条能成立的前提
 *  （flex 项缺省 `min-width: auto`，不肯被压到比自己窄，`overflow` 与 `textOverflow`
 *  就一起落空 —— `FILL` 那段注里记过同一颗雷）。
 *  ⚠️ 截断之后**说什么**不归这儿管：`Foot` 把原话挂在 `title` 上，右栏那层 `HoverTips`
 *  摘走它、只在真被截了（`scrollWidth > clientWidth`）时悬停出 tips —— 没截就一个字都不弹。 */
export const FOOT_HINT: CSSProperties = {
  ...TEXT.hint,
  color: '#8c94a8',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

/** 脚那一行的壳：**左说明句、右读数**，中间一颗弹簧顶开。
 *
 *  `gap: GAP.field` 让那两句各站各的（说明句与读数分属两件事，贴在一起读着像一句话）；
 *  `paddingTop: GAP.row` 是脚与上面那只框之间的缝，**与所在容器自己那条 `gap` 叠加**
 *  （`PANE` 与 `BLOCK_BODY` 都是 `gap: GAP.field`）—— 两族因此都是「框下 8 + 6 = 14」，
 *  换一栏、换一族看过去，脚落在同一个纵坐标上。 */
const FOOT: CSSProperties = { display: 'flex', alignItems: 'center', gap: GAP.field, paddingTop: GAP.row }

/** 一栏那条**脚**：左说明句、右读数。**报表的每一栏与画布那一栏共用这一只** ——
 *  用户口径 2026-10-09：「ick/irt改成一样的」。从前两边各写各的：报表那边是这只，
 *  画布那边是一只 `RowWide` 套两颗 `Typography.Text`，于是同一只右栏里两族的脚
 *  **颜色不同、超宽一个截断一个折行**。
 *
 *  说明句是 2026-09-23 从「头与框之间」挪下来的（用户：「放到下方靠左，页数放到靠右」），
 *  于是脚这一行同时收了两样东西——左边说这一栏**是什么**，右边说它**现在什么样**。
 *  一栏的两头因此各说一件事：头管名与动作、脚管网与读数。
 *
 *  **读数那一格恒在**（没有读数时它是个空 span，宽 0）：省掉它就要在弹簧与它之间做条件
 *  分支，而空 span 什么都不占 —— 省下来的代码比省下来的像素值钱。它是可以真的没有的
 *  （报告那两栏配置栏就没有「几张」这种数，状态长在框里那几颗控件身上，再复述一遍是废话）。
 *
 *  **读数不参与压缩**（`flexShrink: 0`）：它永远短（「共 3 页」），被截的该是左边那句说明。 */
export function Foot({ hint, readout }: { hint: ReactNode; readout?: ReactNode }) {
  return (
    <div style={FOOT}>
      {/* 原话挂在 `title` 上：`HoverTips` 摘走它，**只在被截了时**悬停出 tips（见 `FOOT_HINT`）。
          传进来的若不是字符串（哪天有人塞了个节点）就不挂 —— 那枚属性只认字。 */}
      <span style={FOOT_HINT} title={typeof hint === 'string' ? hint : undefined}>
        {hint}
      </span>
      <span style={{ flex: 1 }} />
      <span style={{ ...FOOT_HINT, flexShrink: 0 }}>{readout}</span>
    </div>
  )
}

/** 行内**吃掉剩余宽**的那个控件（可长文本的一律是它）。`minWidth: 0` 是这一层的重点。
 *  只在 flex 行里成立——单独占一行的控件用 `WIDE`。 */
export const FILL: CSSProperties = { flex: '1 1 0', minWidth: 0 }

/** **单独占一行**的控件（标注下面那一颗）。它不在 flex 行里，写 `FILL` 会缩成内容宽。 */
export const WIDE: CSSProperties = { width: '100%' }

/** 行内**定宽**的那一颗：与另一个自适应控件同行、而自己是短枚举（下钻的「动作」配右边那颗
 *  「视图」）。`flex: 'none'` 让它既不长也不缩——面板加宽时它不动，加宽全落在右边那颗正文上。
 *  **行里两件都是正文时不要用它**：那时两件都该 `FILL` 平分（文件头第 2 条）。 */
export const side = (): CSSProperties => ({ width: W.side, flex: 'none' })

/** 行内定宽那一颗的**短线一档**：同一件事（一颗定宽 + 一颗吃剩余），只是那一行住在**块里的小框**
 *  （`BOX`，内宽 211）里。112 在块身那一层（225）刚好够，搬进小框就只剩给视图 100——比它自己
 *  还窄，`side()` 存在的理由（让自适应那颗多分一点）当场反了过来。
 *
 *  **88 是量出来的不是拍的**：那两颗字的取值（`原位`/`抽屉`/`弹窗`，英译 `In place`/`Drawer`/
 *  `Modal`）在 antd small 那档下最长 `In place` 48px，加上选择器自身的内边距与箭头 16px = 64px，
 *  88 还余 24px；省下的那截给视图名（视图名比「抽屉」长得多，它才是这一行里该宽的那颗）。
 *  中文那三个词只占 28px，余量更足。 */
export const sideTight = (): CSSProperties => ({ width: W.sideTight, flex: 'none' })

/** 块与行内小卡片共用的那只框（属性面板里条件格式/数字格式的行早就是这个形体）。 */
export const BOX: CSSProperties = {
  border: '1px solid rgba(128,128,128,.25)',
  borderRadius: 6,
  padding: GAP.row,
}

/** 外面那层块 = **一张卡片**：比 `BOX` 更淡、圆角更大，好让「块」与「块里的一行」在同一个屏幕上
 *  分得开。**框上没有内边距**——卡片自己的内边距分给了标题栏与块身两处（`BLOCK_HEAD` /
 *  `BLOCK_BODY`），否则那条通栏的分割线就画不到边。
 *
 *  **2026-09-26 起不再 `overflow: 'hidden'`**。它从前是为了让标题栏那点淡蓝底跟着圆角收进去
 *  （否则两个上角会戳出两条小直线），代价是**卡片会把块身里探出去的东西裁掉**——而块身里从
 *  2026-09-26 起有一样东西会探出去：拖拽排序被拎起来的那一行（`SortableList.DRAG_LIFT`）。
 *  行高一致的那几列看不出来（被拎起来的那一枚只挪几十像素，走不出卡片）；**数据源那一列里带关联
 *  的那一行有两百多像素**，往上拖时它的上半截正好探出卡片顶边——用户看到的「拖拽有问题」有一半
 *  是它：那一行拖着拖着**少了一截**。
 *
 *  圆角改由标题栏自己收（见 `Block` 里给 `Head` 的那条 `borderRadius`）：它的底边是一条通栏分割线，
 *  上边两角本来就要跟着卡片圆。**不写进 `BLOCK_HEAD`**：那一层还被面板头（`ReportDesigner` 的
 *  `RAIL_HEAD`）用着，那边整块是方的，给它圆角会在面板顶上加出两个看不清来历的小弧。 */
const BLOCK_BOX: CSSProperties = {
  border: '1px solid #e8eef7',
  borderRadius: 8,
  background: '#fff',
}

/** 卡片的**标题栏**：标题在左、动作位在右，底下一整条分割线（`borderBottom`）。
 *  底色的那点淡蓝是让「这一条是标题」不用说出口——面板底色与卡片同为白，只靠一条线的话，
 *  标题栏与块身的第一行还是一样高的一块白。
 *
 *  **高度钉死 32**，不从内容推。标题栏有「光一条字」（12px 的字一行 19 高）与「右边挂一件动作」
 *  （一颗 `small` 按钮 27 高）两条路，内容说了算的话相邻两条就会差 8px——用户 2026-09-23 正是
 *  看着两张侧栏面板顶上那两条不一样高才提的。钉死之后**块头与面板头同一个数**（面板头只把左右
 *  内边距从 8 改成 10，见 `ReportDesigner` 的 `RAIL_HEAD`）。
 *  代价是动作位那一档不能高过 32：现在用到的 `small`（27）与小开关（18）都在里面，
 *  **谁要往标题栏挂 `middle`（这套主题 36）就先改这个数**。 */
const BLOCK_HEAD: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: GAP.label,
  minWidth: 0,
  height: 32,
  padding: `0 ${GAP.field}px`,
  borderBottom: '1px solid #e8eef7',
  background: '#fafbfd',
}

/** 卡片的**块身**：内容区。它的内边距（8）就是从前 `BLOCK_BOX` 上那一圈——所以卡里**一行拿到的
 *  宽一字未变**（右栏 280 − 边框 2 − 滚动条 15 − 面板内边距 20 − 卡片边框 2 − 块身内边距 16 = 225）。 */
const BLOCK_BODY: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: GAP.field,
  minWidth: 0,
  padding: GAP.field,
}

/** 一行里两个以上控件并排时的壳：**各自圆角、统一吃满整宽**（控件之间留 `GAP.row`）。
 *
 *  **2026-09-26 起不再合并边框**（用户：「维度和指标的下拉右侧和左侧一样要圆角」→「都动」）：
 *  从前这里包的是 antd 的 `Space.Compact`，它把一串控件拼成**一只**——第一项的右边两角被抹平
 *  （`border-start-end-radius: 0`），好跟下一个控件接上。而面板里这些行的邻居大多是**删除键**
 *  这类独立小按钮，**不是同一件事的另一半**：被抹掉的那只角读起来就是「右边缘坏了」。
 *  现在它只是一只整宽的 flex 行，控件各吃各的圆角。
 *
 *  **名字从 `CompactRow` 改过来**：合并那件事没了，再叫 compact 就是名不副实。 */
export function RowWide({
  children,
  style,
  className,
}: {
  children: ReactNode
  style?: CSSProperties
  /** 这一行**是哪一种行**（iCanvas 那栏借它挂 `.pf-field`：那一栏的控件形态多，一行里「只有一件
   *  控件」时要吃满整宽——判据写在 CSS 里一处，不必让四十几个调用点各自记得传 `WIDE`）。
   *  这一栏自己不带任何 class 语义，纯属给外面那栏挂钩子。 */
  className?: string
}) {
  return (
    <div className={className} style={{ display: 'flex', alignItems: 'center', gap: GAP.row, width: '100%', ...style }}>
      {children}
    </div>
  )
}

/** 不合并边框的普通行（两个控件各自圆角），纵向叠用 `RowStack`。 */
export function Row({
  children,
  gap = GAP.label,
  align = 'center',
}: {
  children: ReactNode
  gap?: number
  align?: CSSProperties['alignItems']
}) {
  return <div style={{ display: 'flex', alignItems: align, gap, minWidth: 0 }}>{children}</div>
}

/** 一叠行（筛选/排序/条件格式那种「一条一叠」的复合行）。 */
export function RowStack({ children, gap = GAP.row }: { children: ReactNode; gap?: number }) {
  return <div style={{ display: 'flex', flexDirection: 'column', gap, minWidth: 0 }}>{children}</div>
}

/** **标题栏那一行**：标题在左、可选 ⓘ、动作位在右，底下一整条分割线。
 *
 *  面板与块**共用同一件**：两张侧栏面板顶上的那条（「组件」/「配置」）与面板里每一张卡片的，
 *  是同一个形体——淡底 + 一条通栏分割线 + 右侧动作位。差别只在挂在哪一层，以及内边距（面板那条
 *  跟面板走 10、块那条跟块走 8：块住在卡片里、卡片又住在面板里，两层内边距叠着，块头收窄一档
 *  才与块身对齐）。**高度那 32 是共用的**（`BLOCK_HEAD`）：面板头与块头一样高，不管里面挂没挂
 *  动作——见 `BLOCK_HEAD` 那段。
 *
 *  `style` 是给这两处那点差别的（左右 `padding`、`flex: 'none'`、以及块那条的**上边两角**——
 *  卡片不再 `overflow: hidden` 了，标题栏那点淡蓝底得自己收进圆角里，见 `BLOCK_BOX`），
 *  **不给别的**。
 *
 *  **不做成 `Collapse`**：折叠会改掉整面板的高度与滚动行为（下钻那一节的预算提示、面板的滚动位置
 *  都跟着变），而这里要的只是「分块」这一件事。 */
export function Head({
  label,
  hint,
  action,
  style,
}: {
  label: ReactNode
  /** 这一块/这一栏是干什么的（解释型的话）：进标题旁那颗 ⓘ，正常态不出现在屏幕上。 */
  hint?: ReactNode
  /** 右侧的动作（「样式」块头的图表类型、下钻那张卡那颗开关、右栏那条的「配置」）。宽控件
   *  放这儿会被标题挤——它是给按钮/小控件留的。 */
  action?: ReactNode
  style?: CSSProperties
}) {
  return (
    <div style={{ ...BLOCK_HEAD, ...style }}>
      <span style={{ ...TEXT.title, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {label}
      </span>
      {hint ? (
        <Tooltip title={hint}>
          <InfoCircleOutlined style={{ fontSize: 12, opacity: 0.45, flex: 'none', cursor: 'help' }} />
        </Tooltip>
      ) : null}
      {/* 动作位是**一层 flex**，不是裸 `span`：裸 `span` 里是个行盒，那颗开关（18 高）会被行高
          （22＝继承来的 14px×1.57）托到 24 高，按钮则带着自己那圈边框与内边距一起进来。从前这是
          「整条标题栏比别的卡片高 5px」的来源（实测 37 vs 32）；现在高度钉死 32，症状会变成
          **东西从这条里面戳出来**。两种都不是想要的，所以这一层留着。 */}
      {action ? (
        <span style={{ display: 'flex', alignItems: 'center', marginLeft: 'auto', flex: 'none' }}>{action}</span>
      ) : null}
    </div>
  )
}

/** 块头那颗的**上边两角**：卡片是 8 的圆角，标题栏在它 1px 边框内侧，所以自己收 7。
 *  **只给 `Block` 用**（面板头那边整块是方的，见 `BLOCK_BOX` 那段）。 */
const BLOCK_HEAD_CORNERS: CSSProperties = { borderRadius: '7px 7px 0 0' }

/** 一块 = **一张常卡片**（属性面板的「数据 / 样式 / 筛选 / 下钻」）。标题栏一行 = 标题 + 可选 ⓘ +
 *  右侧动作位，底下一整条分割线；分割线以下才是内容区。
 *
 *  `hint` 与 `Field` 那颗 ⓘ **同一个位置、同一个样式**：紧跟在标题后面，于是它跟着标题走，
 *  **不会跑到分割线下面去**——加进 `children` 里的话，读起来就成了正文的第一行。 */
export function Block({
  label,
  hint,
  action,
  children,
}: {
  label: ReactNode
  /** 这一块是干什么的（解释型的话）：进标题旁那颗 ⓘ，正常态不出现在屏幕上。 */
  hint?: ReactNode
  /** 块头右侧的动作（「样式」块头的图表类型、下钻那张卡那颗开关）。宽控件放这儿会被标题挤
   *  ——它是给按钮/小控件留的。 */
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div style={BLOCK_BOX}>
      <Head label={label} hint={hint} action={action} style={BLOCK_HEAD_CORNERS} />
      {/* 块身里**什么都没装**时，连块身一起不画——卡片退化成「标题栏 + 右侧那颗开关」一条。
          下钻关掉时正是这个样子：路径那几行与「下钻参数」一起收了起来（用户口径：同步显示隐藏），
          留着块身的话卡片底下会多出一截谁也说不清是什么的空白。
          判据是 `hasContent`（上面那段注释写着为什么不数 `Children.toArray` 的长度）。 */}
      {hasContent(children) ? <div style={BLOCK_BODY}>{children}</div> : null}
    </div>
  )
}

/** 块身里**到底有没有东西**。不能直接数 `Children.toArray(children).length`——它**不展开
 *  fragment**（React 18.3 实测：`<>{null}{null}</>` 数出来是 1，里面装着 `<div>` 也还是 1）。
 *  于是「整段条件渲染收起来」的调用点会被数成「有东西」，块身照样画出来，屏幕上就是卡片底下
 *  多出一条 16px 谁也说不清是什么的空白——下钻关掉时正是这个样子（第八轮栽在这儿）。
 *  所以这里一路展开到真正的叶子上再数：数组与 fragment 都只是**容器**，`null` / 布尔不算东西。 */
function hasContent(nodes: ReactNode): boolean {
  let found = false
  Children.forEach(nodes, (child) => {
    if (found || child === null || child === undefined || typeof child === 'boolean') return
    found = isValidElement(child) && child.type === Fragment ? hasContent(child.props.children) : true
  })
  return found
}

/** 一行标注 + 控件。`hint` 是**解释型**的那句话（「换源会重绑这张卡」之类）：它进 ⓘ 的 Tooltip，
 *  正常态不出现在屏幕上。
 *
 *  **2026-09-25 起状态型的话也走这儿**（用户口径：「配置面板中所有的提示文案全部删除掉，鼠标
 *  hover 的 tips 除外」）：源被删、字段拉取失败、超层数、重名这些原先「直接写在块里」的话，
 *  全部收进了各自的 ⓘ / 控件自身的 hover——**屏幕上不再有常驻小字，信息一条没少**。
 *  这一颗的 `hint` 因此从「纯解释」变成了「解释 + 当前状态」，拼法一律是
 *  `[规则, 状态].filter(Boolean).join('\n')` 套一个 `whiteSpace: 'pre-line'` 的 `<span>`
 *  （见 `ReportPropertyPanel` 里 `cardHint` / `stateNote` 那几处）。 */
export function Field({
  label,
  hint,
  action,
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  /** 标注行右侧的动作（例如文本块那颗「插入变量」）。 */
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.label, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: GAP.label, minWidth: 0 }}>
        <span style={{ ...TEXT.label, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {label}
        </span>
        {hint ? (
          <Tooltip title={hint}>
            <InfoCircleOutlined style={{ fontSize: 12, opacity: 0.45, flex: 'none', cursor: 'help' }} />
          </Tooltip>
        ) : null}
        {action ? <span style={{ marginLeft: 'auto', flex: 'none' }}>{action}</span> : null}
      </div>
      {children}
    </div>
  )
}

/** 一行小字。`tone` 直接用 antd 那三个语义色（次要 / 警告 / 危险）——**不给第二套写法**。 */
export function Hint({ tone = 'secondary', children }: { tone?: 'secondary' | 'warning' | 'danger'; children: ReactNode }) {
  return (
    <Typography.Text type={tone} style={TEXT.hint}>
      {children}
    </Typography.Text>
  )
}

/** 一条**现状**：一眼要读到的读数（下钻「配到第几级、上限几级」就是它）。与 `Hint` 分工不同——
 *  `Hint` 是一句**话**（解释、提醒），读过一遍就不用再读；这一条是**数**，它会变，人要拿它跟
 *  心里的预期对一下，所以给它一个认得出的形状：**胶囊 + 读数加粗**。从前它是与解释句同一种
 *  灰字连排的一句话（「下钻路径 · 已配置 2 级（上限 5）」），在一屏次要字里读不出「这是个状态」
 *  ——用户 2026-09-23 的口径就是「样式优化」。
 *
 *  两段各自取色走 antd 的语义（`type="secondary"` / `strong`），不写死色值：`label` 是这读数在说
 *  什么（次要色），`value` 才是要看的那个数（正文色 + 600）。
 *
 *  **通栏、内容居中**（用户 2026-09-23 补的口径：「胶囊要撑满并且内容居中」）：它是一条**横幅**，
 *  与块里那些控件同宽（`alignSelf: 'stretch'` + `justifyContent: 'center'`），而不是缩在左上角的
 *  一小截——右栏本来就是一条窄列，缩着放的那点宽度差不出信息量，反倒让这一行显得没做完。
 *
 *  窄窗下**缩的是 `label`**：label 自己带省略号、`minWidth: 0`；`value` 写死 `flex: 'none'`
 *  ——它才是这一条存在的理由，不能被截掉。 */
export function StatusChip({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <span
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: GAP.row,
        alignSelf: 'stretch',
        padding: `2px ${GAP.field}px`,
        borderRadius: 999,
        background: '#f5f8fd',
        border: '1px solid #e8eef7',
        ...TEXT.hint,
        lineHeight: '18px',
      }}
    >
      {/* 字号得**写在里面这两颗上**：`Typography.Text` 自带 `.ant-typography { font-size: 14px }`，
          那是直接声明，外层 span 上继承下来的 12px 压不住它（实测：胶囊里的字比同一屏其它小字大一号）。 */}
      <Typography.Text
        type="secondary"
        style={{ ...TEXT.hint, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
      >
        {label}
      </Typography.Text>
      <Typography.Text strong style={{ ...TEXT.hint, flex: 'none', whiteSpace: 'nowrap' }}>
        {value}
      </Typography.Text>
    </span>
  )
}

/** 一颗开关**占两行**：标注一行（与别的 `Field` 的标注同一档字），开关**另起一行、拉满整行**。
 *
 *  **口径**（用户 2026-09-23：「除了下钻的开关，其余所有开关独立一行，宽度自适应」→ 追问后钉死
 *  「**标题一行，开关另一个并拉伸**」）：开关不跟标注挤在一行，也不缩在右端——它自己一条，
 *  从左沿拉到右沿（`width: '100%'`）。于是「开/关」这件事在屏幕上占的**面积**跟别的控件一样重，
 *  一屏扫下来开关在哪儿一眼就看见（从前它是一颗 32px 的小方块缩在行尾，读起来像备注）。
 *
 *  **拉伸的代价与对策**：antd 的开关靠 `inset-inline-start: calc(100% - 14px)` 定位滑块，所以
 *  拉宽之后滑块照样走到**右端**（小开关那颗 12px 的点，关在左、开在右），不是「点还在原地、
 *  只剩一条空轨道」。**不换 size**：`small` 是这一屏统一的开关尺寸（下钻那颗也是它），
 *  换大号等于同一件控件两种样子。
 *
 *  **下钻那颗不进这一行**（用户口径里的例外）：它挂在**卡标题栏右侧**（`HeadSwitch` 不传 `block`），
 *  卡标题就是它的名字，所以那一颗仍是标注与开关同一行、开关贴右端。
 *
 *  从前开关走 `Field`（标注一行、开关下一行、开关缩在左边）：形状与这一版最像，区别在**宽度**
 *  ——那时开关自己多大就多大（32），这一版吃满整行。中间还试过一版「标注左 + 开关贴右端」的
 *  单行（第八轮），用户看完否掉了：那种排法一行只有两个点有内容，中间 140 多像素什么也没说。 */
export function SwitchRow({
  label,
  checked,
  disabled,
  hint,
  onChange,
}: {
  label: ReactNode
  checked: boolean
  disabled?: boolean
  /** 这颗开关的 Tooltip（**不是** ⓘ）。置灰的理由写在这儿——`disabled` 的开关收不到鼠标事件，
   *  Tooltip 因此挂在包着开关的 `span` 上（与面板里另两处同一条）。拉伸之后那个宿主就是**整条**，
   *  鼠标落在轨道哪一段都读得到理由。 */
  hint?: ReactNode
  onChange: (v: boolean) => void
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: GAP.label, minWidth: 0 }}>
      {/* 标注与别的 `Field` 同一档：`TEXT.label` + 省略号。窄窗下它自己缩，**不会**把开关顶走
          （开关在下一行，本来就压不着它）。 */}
      <span style={{ ...TEXT.label, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {label}
      </span>
      <HeadSwitch block checked={checked} disabled={disabled} hint={hint} onChange={onChange} />
    </div>
  )
}

/** 开关**本身**（`SwitchRow` 与卡标题栏共用这一颗零件，省得同一段包 `span` 的写法抄两遍）。
 *
 *  `label` **不画在屏幕上**，只进无障碍名字（`aria-label`）：独占一行时名字写在行里，挂在卡标题
 *  右边时**卡标题就是它的名字**——再写一遍「启用下钻」是把同一句话说两遍（用户 2026-09-23 的
 *  口径：「下钻开关移到卡栏右侧」，那颗开关因此没有可见标注）。
 *
 *  `block`：**拉满整行**（`SwitchRow` 传 true，卡标题栏那颗不传）。它落在 `Switch` 自己身上
 *  （`width: '100%'`），外面那层壳跟着改成 `flex` 好让宽度传得下去——`inline-flex` 的壳会缩成
 *  内容宽，里面的 100% 就没得可撑（同 `AddButton` 那个 Tooltip 宿主的坑）。
 *
 *  `hint` 说的是**这一刻为什么点不动**（「这份源里没有可当下钻下一级的维度了」那种）：`disabled`
 *  的开关收不到鼠标事件，所以 Tooltip 挂在包着它的 `span` 上。 */
export function HeadSwitch({
  label,
  checked,
  disabled,
  hint,
  block,
  onChange,
}: {
  /** 无障碍名字（给读屏用，屏幕上不出现）。 */
  label?: string
  checked: boolean
  disabled?: boolean
  hint?: ReactNode
  /** 拉满整行（`SwitchRow` 用）。 */
  block?: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <Tooltip title={hint}>
      <span style={{ display: block ? 'flex' : 'inline-flex' }}>
        <Switch
          size="small"
          aria-label={label}
          checked={checked}
          disabled={disabled}
          onChange={onChange}
          style={block ? { width: '100%' } : undefined}
        />
      </span>
    </Tooltip>
  )
}

/** 卡片**标题栏**上的按钮：**文字样式、不带图标**（用户口径 2026-10-09：「ick/irt 中，所有小卡片
 *  标题栏上的按钮不要图标使用文本样式」）。
 *
 *  **为什么收成一件**：这几处从前各写一遍 `<Button size="small" icon={<PlusOutlined />}>` ——
 *  同一件事在三个文件里三份写法（有的带加号、有的不带），换一条口径就得挨个找；而这个文件存在的
 *  理由正是「统一不是把三处改得一样，是让它们只剩一处」。
 *
 *  **图标在这里本来就多余**：标题栏那一行已经写着这张卡是什么（「页面管理」配「新建一页」），
 *  加号只是把同一句话说第二遍；而标题栏的底色是淡蓝的（`BLOCK_HEAD`），带边框的按钮在里面是
 *  一块突兀的白方块——**文字样式**才是「这一栏的动作」，与行尾那颗删除键同一种存在感。
 *
 *  宽度不在这里定：调用点要定宽自己套 `side()`（属性面板图片卡那颗「换一张」就是这么干的）。 */
export function HeadButton({
  children,
  onClick,
  disabled,
  loading,
  style,
}: {
  children: ReactNode
  onClick: () => void
  disabled?: boolean
  /** 点了要等一会儿的那种（换图 / 生成）。载入圈与字同宽，标题栏那 32 是钉死的，
   *  不写它的话「点了没反应」与「正在做」在屏幕上分不出来。 */
  loading?: boolean
  style?: CSSProperties
}) {
  return (
    <Button type="text" size="small" disabled={disabled} loading={loading} onClick={onClick} style={style}>
      {children}
    </Button>
  )
}

/** 一条**胶囊里装一颗开关**的行（下钻那张卡「参数」那三项就是它）：名字在左、小开关贴右端，
 *  整条吃满块宽。与 `SwitchRow` 是**同一个量的两种形体**——按这一块里有几项挑：一项独占一行时
 *  用 `SwitchRow`（开关那点面积给足），连着好几项排成一列时用这个（几条一样长，一眼比得出哪项
 *  开着哪项关着）。
 *
 *  那身皮与 `StatusChip` 是同一套（999 圆角 + 淡蓝底 + 同一条边）——右栏里「胶囊」只有一个样子；
 *  区别在**内容怎么摆**：那个是「名称 + 读数」居中，这个是「名称左、开关右」，所以它是
 *  `space-between` 而不是 `center`。
 *
 *  **不用 `Typography.Text`**：它自带 `.ant-typography { font-size: 14px }` 那条直接声明（同
 *  `StatusChip` 里那段注释说的坑），这里的名字是 12 那一档，裸 `span` 直接继承外层就对了。 */
export function SwitchPill({
  label,
  checked,
  disabled,
  hint,
  onChange,
}: {
  label: ReactNode
  checked: boolean
  disabled?: boolean
  /** 这颗开关的 Tooltip（置灰的理由之类）。 */
  hint?: ReactNode
  onChange: (v: boolean) => void
}) {
  return (
    <span
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: GAP.row,
        alignSelf: 'stretch',
        padding: `2px ${GAP.field}px`,
        borderRadius: 999,
        background: '#f5f8fd',
        border: '1px solid #e8eef7',
        ...TEXT.hint,
        lineHeight: '18px',
      }}
    >
      {/* 名字带省略号：窄窗下缩的是它，开关永远贴右端（开关被挤走的话这一行就读不出开没开了）。 */}
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      <span style={{ display: 'flex', alignItems: 'center', marginLeft: 'auto', flex: 'none' }}>
        <HeadSwitch checked={checked} disabled={disabled} hint={hint} onChange={onChange} />
      </span>
    </span>
  )
}

/** 折行分段器外面那只轨道。三个数取自真机 `getComputedStyle`（本应用 `fontSize: 14`，所以 `-sm`
 *  那一档的标注也是 14）：底色 `#f5f6fa`、圆角 6、行与行之间 2——最后一个与里面那只自己的内边距
 *  同一个数，两排之间的缝才与四周的边一样宽。 */
const SEG_TRACK: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  background: '#f5f6fa',
  borderRadius: 6,
}
/** 里面那几只的底色**让给外面的轨道**：同一只 `Segmented`，只盖掉这一条，其余原样。 */
const SEG_TRACK_ROW: CSSProperties = { background: 'transparent' }

/** **一排摆不下就折成两排的分段器**（用户 2026-09-28：「对比以及排序的控件挤一行显示不全」）。
 *
 *  右栏内容宽 225，而 `block` 的分段器把宽度**平分**给每一项：对比那一档 4 项（无对照 / 固定值 /
 *  第二个指标 / 同期）每项分到 55，而一个汉字就是 14px，「第二个指标」要 84；排序那一排 6 项
 *  （不排 / 标签 / 本期 / 对照 / 差额 / 差额率）每项 37，屏幕上读到的因此是「不… 标… 本… 对…
 *  差… 差…」（实测：每一项的 `scrollWidth` 都比自己的宽大一截）。**改文案救不了**——2 个字的词也要
 *  42px，6 项一排恒超；**也不是这一栏的宽度问题**——6 项要 266，面板得宽到装不下别的东西。
 *
 *  折法（哪几项一排）在 `lib/report-seg-rows.ts` 里，那里有那张账：**≤3 项不折**（与今天逐像素
 *  相同，指标卡上那颗 3 项的就是它），4 项起**均衡**地折成两排。**不抄一份数到这儿**——折法要改
 *  只改那一处，判据也只对拍那一处。
 *
 *  两排装在**一只灰底轨道**里：外面那层带底色与圆角，里面那几只仍是同一只 `Segmented`（整宽 +
 *  `block`），所以悬停、选中那层白底与投影、圆角、标注那一档字号全都是原样——屏幕上读到的还是
 *  **一件**控件，不是两件。**它只有一副样子**：真机那五排与它并排看不出差别。
 *
 *  **判据量的是每一项**（本文件顶上「不能有溢出可能」第 3 层）：`scrollWidth <= clientWidth + 1`。 */
export function SegRows({
  value,
  options,
  onChange,
  disabled,
}: {
  value: string
  options: { value: string; label: ReactNode; disabled?: boolean }[]
  onChange: (v: string) => void
  disabled?: boolean
}) {
  const splits = segRowSplits(options.length)
  const rows: (typeof options)[] = []
  for (let i = 0, at = 0; i < splits.length; i++) {
    rows.push(options.slice(at, at + splits[i]))
    at += splits[i]
  }
  /** `String(v)`：antd 那一头给的是 `string | number`，这一层只认字符串（调用点各自收窄）。 */
  const one = (opts: typeof options, key?: number) => (
    <Segmented
      key={key}
      size="small"
      block
      disabled={disabled}
      value={value}
      onChange={(v) => onChange(String(v))}
      options={opts}
      style={rows.length > 1 ? SEG_TRACK_ROW : undefined}
    />
  )
  return rows.length === 1 ? one(options) : <div style={SEG_TRACK}>{rows.map((r, i) => one(r, i))}</div>
}

/** 行尾那颗删除。**一个动作一副样子**：从前面板里是文字 `−`，同一栏的数据源行与筛选器面板
 *  各是 20×20 与 18×18 的图标——三个文件三种尺寸。`label` 同时是 Tooltip 与无障碍名字。
 *
 *  `confirm`：给一个确认框的正文，这颗按钮就改成先问一句（`Popconfirm`）。删源、删筛选器这种
 *  「删掉之后别的地方会跟着报警」的动作要问；**问的时候不再套 Tooltip**——`Popconfirm` 自己就是
 *  一层 Tooltip，两层挂在同一个按钮上，点一下开的是哪一层就成了碰运气（这条踩过，见数据源那行
 *  的原注释）。两个按钮词（确定/取消）走 `ai.common.*`，与全应用同一个词。 */
export function RemoveButton({
  label,
  onClick,
  disabled,
  confirm,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  confirm?: ReactNode
}) {
  const { t } = useTranslation()
  const button = (
    <Button
      type="text"
      size="small"
      danger
      disabled={disabled}
      aria-label={label}
      onClick={confirm ? undefined : onClick}
      /* `marginLeft: 'auto'` **贴右端**（用户 2026-09-27：「数字格式/日期格式的删除图标要统一放到
         右侧」）：15 处调用里它一律是行尾那个动作，而**行里只有它一个**的时候（指标卡没有「哪一列」
         可配，数字格式/日期格式那两处就只剩它）它从前落在最左——左边距实测 7px，读起来像「这一行
         的标题」。行里前面还有控件时这个 auto 不生效（`FILL` 那颗已经把余量吃完了），所以它是
         「补上那颗单独在场时的右对齐」，不是又一处宽度刻度。 */
      style={{ width: W.icon, minWidth: W.icon, height: W.icon, padding: 0, flex: 'none', marginLeft: 'auto' }}
      icon={<DeleteOutlined />}
    />
  )
  if (confirm)
    return (
      <Popconfirm
        title={confirm}
        okText={t('ai.common.delete')}
        cancelText={t('ai.common.cancel')}
        onConfirm={onClick}
      >
        {button}
      </Popconfirm>
    )
  return <Tooltip title={label}>{button}</Tooltip>
}

/** 右栏里的悬停提示**一律走 tips**（用户 2026-09-26：「把右侧配置面板中的 title 提示全部换成 tips」）。
 *
 *  **它换的是什么**：这一栏的悬停解释本来就都在 antd 的 tips 上（`Head` / `Field` 那颗 ⓘ），可**控件
 *  自己身上**还挂着另一层——**浏览器的**原生 `title`：灰框、要等一秒、不跟主题走。那层不是我们写
 *  的，是 antd 给「下拉的选中项」与「分段标签」自动加的，说的正是**它此刻显示的那个值**。所以右栏
 *  里原生 `title` **一个都不留**：遇到就摘下来、把话搬进 `data-tip`，悬停由这一层出一只 tips 说
 *  **同一句话**——换了载体，话一个字没变。**只有那句提示说的东西屏幕上没显示全时才出**
 *  （用户口径 2026-10-09：「tooltip 都要改成被裁时才弹了」），判据见 `shouldTip`。
 *
 *  **为什么不做成「挨个控件包一层 `Tooltip`」**：右栏里这类控件有几十处（`Select` 46、`Segmented` 15），
 *  每处包一层要在四千多行里挨个改，还得往每一行里塞一层壳——右栏那些宽度与行高都是量出来的，
 *  多一层就多一处得重量。而「这一栏里有没有原生 `title`」本来就是**这一栏**的属性，写在栏这一层
 *  才是**一处**实现。
 *
 *  **为什么要 `MutationObserver`**：antd 那枚 `title` 是每次渲染都写的（选中值一变、重渲染一次就
 *  又挂上），只在指针进来那一下摘，指针停在别处的那一秒原生框照样会冒出来。观察者让它**从来不
 *  存在**，浏览器于是没有框可显示。摘下来的话存在 `data-tip` 里、不进 React state：它是**那件控件
 *  的**属性，跟着控件自己的重渲染走，这一层不必再存一份、也就不会存旧。
 *
 *  **锚点是枚 1×1 的空 span**：antd 的 tips 要一个 DOM 靶子，而控件是 `children`（在这一层**下面**，
 *  包不了）。空 span 摆在被悬停那件控件的位置上（`position: fixed` 按视口算，右栏那层
 *  `overflow: hidden` 裁不着它）；**换一件控件就换一具 `key`**——antd 只在打开的那一刻对位，靶子
 *  自己挪位置它不跟，重挂一次才会重新对。
 *
 *  **外壳是右栏原来那一层**（`style` 从外面照原样传进来）：这一层**不许多出一个盒子**——右栏是个
 *  flex 列，多一层就多一层要跟着量的宽度与高度。所以它不自己包壳，而是**替掉**原来那只容器
 *  （`ReportDesigner` 里那只滚动层），外壳样式一个字不改，只是顺手管了悬停。
 *
 *  **管的是两棵树**（2026-10-09）：自己那只根（右栏那一列），加上**带标记的弹层宿主**——右栏那一族
 *  弹层（`Select` / `ColorPicker` 的下拉、`Modal`）挂在那儿，见 `lib/overlay-container.ts` 的
 *  `panelOverlayContainer`。弹层挂 body 是躲右栏那一串 `overflow: hidden` 去了，所以它们不在这一层
 *  的 DOM 里，只能按 `data-tips-scope` 这枚标记认；认到之后摘话、判据、出 tips 全走上面同一套，
 *  弹层里的原生 `title` 与栏里的一个不留。 */
export function HoverTips({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  const rootRef = useRef<HTMLDivElement>(null)
  /** 此刻悬停的那一件（换一件才换 tips；在同一件内部挪来挪去不算换）。 */
  const curRef = useRef<HTMLElement | null>(null)
  /** 给 tips 编号：换靶子时用它当 `key`，好让 antd 重新对一次位。 */
  const seqRef = useRef(0)
  const [tip, setTip] = useState<{ key: number; text: string; left: number; top: number } | null>(null)
  /** 悬停那两条路共用这一对（本层 div 上走 React 合成事件，弹层宿主上走 DOM 监听）。它们只碰 ref
   *  与 `setTip`（都是稳定的），所以在挂载那一次定下来就是终身的，不会读到旧闭包。 */
  const overRef = useRef<(e: MouseEvent | ReactMouseEvent) => void>(() => {})
  const outRef = useRef<(e: MouseEvent | ReactMouseEvent) => void>(() => {})

  useEffect(() => {
    const root = rootRef.current
    if (!root) return

    /** 这一层管的**每一棵树**：自己那只根，加上带标记的弹层宿主。后者是右栏那一族弹层的去处
     *  （它们挂在 body 上躲裁剪，不在这一层的 DOM 里，只能按标记认）。 */
    const hosts: HTMLElement[] = []
    const cleanups: (() => void)[] = []
    const inScope = (node: Node) => root.contains(node) || hosts.some((h) => h.contains(node))

    /** 摘话：原生那枚说的话搬进 `data-tip`（空话不留，省得悬停出一只空框）。 */
    const stash = (tree: Element) => {
      tree.querySelectorAll('[title]').forEach((el) => {
        const text = el.getAttribute('title') ?? ''
        el.removeAttribute('title')
        if (text) el.setAttribute('data-tip', text)
      })
    }

    /** 这句提示**该不该出**（用户口径 2026-10-09：「tooltip 都要改成被裁时才弹了」）。
     *
     *  原来只要身上挂着 `title` 就出 —— 而 antd 给「下拉的选中项」「分段标签」挂的那枚 `title` 说的
     *  正是**屏幕上已经看得见**的那个值（「预览」「A3」「分页」…），悬停出一只 tips 只是把同一句话
     *  再说一遍。判据按**这一格有没有显示全**来：
     *  - 有文字、且被省略号截了（`scrollWidth > clientWidth`）⇒ **出**（补全那句看不全的）；
     *  - 一个字的可见文字都没有（纯图标按钮，如加粗 / 字号 / 颜色）⇒ **出** ——
     *    那枚 `title` 就是它**唯一**的说明，不给它出 tips 等于那颗按钮没有名字；
     *  - 文字完整显示着 ⇒ **不出**。
     *
     *  ⚠️ 量的是**被悬停那一件自己**：tips 的靶子是 `[data-tip]`，而 antd 那枚 `title` 正好挂在
     *  带省略号样式的那一格上（`.ant-segmented-item-label`、`.ant-select-selection-item`），
     *  所以「截没截」在它身上量得出来。 */
    const shouldTip = (el: HTMLElement) => {
      if (!(el.textContent ?? '').trim()) return true
      return el.scrollWidth > el.clientWidth + 1
    }

    const onMouseOver = (e: MouseEvent | ReactMouseEvent) => {
      const el = (e.target as HTMLElement).closest?.('[data-tip]') as HTMLElement | null
      if (!el || el === curRef.current || !inScope(el)) return
      curRef.current = el
      if (!shouldTip(el)) {
        setTip(null)
        return
      }
      const r = el.getBoundingClientRect()
      seqRef.current += 1
      setTip({ key: seqRef.current, text: el.getAttribute('data-tip') ?? '', left: r.left + r.width / 2, top: r.bottom })
    }

    /** 挪进同一件里面的孩子（下拉里那颗箭头）不算走开——只有真的离开它才收。 */
    const onMouseOut = (e: MouseEvent | ReactMouseEvent) => {
      const el = curRef.current
      if (!el) return
      const to = e.relatedTarget as Node | null
      if (to && el.contains(to)) return
      curRef.current = null
      setTip(null)
    }
    overRef.current = onMouseOver
    outRef.current = onMouseOut

    /** 一棵树上摘话 + 盯着它（antd 每次重渲染都会把那枚 `title` 又挂回来）。 */
    const watch = (tree: Element) => {
      stash(tree)
      const observer = new MutationObserver(() => stash(tree))
      observer.observe(tree, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] })
      cleanups.push(() => observer.disconnect())
    }

    watch(root)

    /** 收一只弹层宿主：它那棵树按上面同一套摘话，悬停也在它身上听一份（它不在 React 树里，
     *  走不了合成事件）。 */
    const adopt = (el: HTMLElement) => {
      if (hosts.includes(el)) return
      hosts.push(el)
      watch(el)
      el.addEventListener('mouseover', onMouseOver)
      el.addEventListener('mouseout', onMouseOut)
      cleanups.push(() => {
        el.removeEventListener('mouseover', onMouseOver)
        el.removeEventListener('mouseout', onMouseOut)
      })
    }
    const adoptAll = () =>
      document.querySelectorAll(`[${TIPS_SCOPE_ATTR}="${TIPS_SCOPE_PANEL}"]`).forEach((n) => adopt(n as HTMLElement))
    adoptAll()
    /** 宿主是**第一次开弹层那一下**才建的，所以还得盯着 body 的孩子——它是 body 的直接子节点。 */
    const bodyObserver = new MutationObserver(adoptAll)
    bodyObserver.observe(document.body, { childList: true })
    cleanups.push(() => bodyObserver.disconnect())

    return () => cleanups.forEach((off) => off())
  }, [])

  return (
    <div
      ref={rootRef}
      style={style}
      onMouseOver={(e) => overRef.current(e)}
      onMouseOut={(e) => outRef.current(e)}
    >
      {children}
      {tip ? (
        <Tooltip key={tip.key} open title={tip.text} placement="bottom">
          <span
            style={{ position: 'fixed', left: tip.left, top: tip.top, width: 1, height: 1, pointerEvents: 'none' }}
          />
        </Tooltip>
      ) : null}
    </div>
  )
}

/** 块尾那颗新增。图标 + 文字（`+ 加维度` 那种），**通栏**——整宽按钮在这一列控件里是**块尾的
 *  那条底边**：同一只块里所有控件的右边缘与它齐平，扫一眼就知道「这只块到这儿为止了」。
 *  （从前它是按内容宽的，缩在左边，看着像又一件控件。）
 *
 *  与别的控件同行时它撑不满（那一行里还有别人），此时把它包进一个 `style={FILL}` 的 `span`，
 *  由那一格决定它多宽——别让它自己带着 `width: '100%'` 去和一个兄弟抢。
 *
 *  `style` 是**给同行的窄槽**留的（右栏那两颗并排的「添加单个/关联数据源」）：槽只有 105 上下，
 *  英译放不进一行，得把 `white-space` 放开、高度交给内容。 */
export function AddButton({
  children,
  onClick,
  disabled,
  style,
  type,
}: {
  children: ReactNode
  onClick: () => void
  disabled?: boolean
  style?: CSSProperties
  /** 主色 / 默认。**一屏里最多一颗主色**：同一块里两颗都上主色，主次就没了（数据源块尾那
   *  两颗就是这么分的——加一份源是常做的事，配关联是第二步）。 */
  type?: 'primary' | 'default'
}) {
  return (
    <Button
      size="small"
      type={type}
      disabled={disabled}
      onClick={onClick}
      icon={<PlusOutlined />}
      style={{ width: '100%', ...style }}
    >
      {children}
    </Button>
  )
}
