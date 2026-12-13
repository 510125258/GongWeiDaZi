/** 设计器左栏那一套**磁贴机械**：一格一行的清单 + 顶上一只搜索框 + 一条不画的宽度尺。
 *
 *  **为什么从 `ReportPalette` 里拆出来**（`docs/DOC-DECK-CANVAS-PLAN.md` §1 判据）：这一片是
 *  「无族分支的机械」——它只认识三样东西：**行**（图标 + 名字 + 点一下干什么）、**分组**（族名）、
 *  **全量名字**（量宽度用）。里面写不出一个 `if (family === …)`：报表那 52 行与文档那 5 行走的
 *  是同一份排版、同一只搜索框、同一条尺子。
 *
 *  于是三族各自的那一份（`ReportPalette` / `DocPalette` / 将来演示那一份）只剩「名单从哪儿来、
 *  点一下回调谁、名字怎么翻」——**那是族特异的那一层**，本来就不该在这一份里。这一份**没有 i18n**
 *  （要显示的字一律由调用方传进来），于是它也能被单独渲染出来看排版：列表这种纯视觉的东西，
 *  单测只能证明「点了会加上」，证明不了「名字折不折行、一行放不放得下」。
 *
 *  **一行一个**（用户 2026-09-23：「左侧卡片每个组件一行」）：从前是两列磁贴（图标在上、名字在下），
 *  每格不到 60px 宽，「百分比堆积条形图」那种名字折成三行；一行一个之后名字不再折行（真要放不下
 *  走省略号），左轨的宽度也跟着最长那个名字走（见 `ReportDesigner` 里 `LEFT_W` 那段）。
 *  名字一律**左对齐**（都从图标右沿那条竖线起）：antd 的按钮默认把字居中，不显式写 `textAlign`
 *  的话短名字会落在自己那一格的中间、左沿参差不齐（见 `ROW`）。
 *
 *  **一行即新建**：点哪行就加哪种，没有「先选类型再放」那一步。
 *
 *  **顶上一只搜索框**（用户 2026-09-23：「左侧卡片添加一个搜索功能」）：52 行一屏放不下，找某
 *  一种图型只能滚。它筛的是**显示出来的名字**（不筛 key、不筛族名——用户看到的、能读出来的就
 *  是名字），命中的行按原分组留着、一组里一行都没命中就连组标题一起收掉，全都没命中时留一
 *  句话（空清单自己不会说话）。
 *  🔴 **2026-10-09 改了两条**（右栏那一版的口径，见 `ReportPalette` 的调用点）：
 *  ① 搜索框**不再钉在上面**，跟着清单一起滚 —— 这一片整个就是那个滚动区（滚动条要顶两头，
 *     与另外两档一样）；它原来钉着，是因为整片自己滚、上面那截在滚动区外。
 *  ② 行数**既不往上报、也不画出来**了（「组件 + 个数」那一行删掉之后，父组件那边留着的
 *     `onCount` 是根死管子；那个数先挪到搜索框右边挂过一天，用户随后说「搜索右侧的个数删除掉」
 *     —— 搜出来几格就是几格，读数摆在旁边只是多一颗要读的字）。
 *  ③ **多列磁贴**（用户口径：「组件列表采取多列」+「图标和文本垂直居中」+「当前空白太多」）：
 *     一组里三列、图标在上名字在下、整格居中，见 `GRID` / `ROW`。
 *  **筛只改「显示哪几行」，不改「这一栏多宽」**（见 `RULER`）——这一条是后来补的，早先那版
 *  每敲一个字左栏就换一次宽度，一路把画布上每一张图都拖着重画一遍。
 *
 *  **2026-09-26：这一片的字与图标加大了一档**（用户：「左侧组件面板字号和图标都加大」）——名字
 *  12 → **14**、图标 16 → **18**、行高 24 → **26**，组名与那句「没命中」跟着各抬一档。三个数
 *  在 `ROW_FONT` / `ICON_W` / `ROW_H` 那儿一处定义，**这一片专属**（右栏那套 12 的刻度一个字没动，
 *  理由写在那边）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Button, Input, Tooltip } from 'antd'
import { useDraggable } from '@dnd-kit/core'
import { SearchOutlined } from '@ant-design/icons'
import { GAP } from './ReportPanelKit'

/** 图标那一格。**定宽、且就是字形自己的尺寸**（图标组件拿到的是同一个数）：字形是手绘的 svg，
 *  宽度本来就差一点点；钉死一格，一栏里所有名字的左沿才是同一条竖线。
 *  **导出**给调用方用：`DocPalette` 与 `ReportPalette` 各自把它喂给自己的图标组件。 */
export const ICON_W = 18

/** 这一片自己的尺寸刻度。**2026-09-26 用户：「左侧组件面板字号和图标都加大」**——这几个数一起走，
 *  这是它们唯一的出处（行高、图标那一格、字号都在下面用同一批常量，宽度尺 `GhostRow` 也是
 *  ——另写一套的话尺子与真行就差开，见 `RULER`）。
 *
 *  **为什么是本片专属、不是改 `ReportPanelKit.TEXT` 或图标组件的默认值**：那一套是
 *  **右栏**的刻度（`TEXT` 三档全是 12，文件头写着「只有一个字号」），图标那个默认 22 是给别处
 *  的——改它们等于顺手把右栏一起放大，而用户说的是「左侧这一片」。两栏的活本来也不一样：右栏是
 *  **标注 + 控件**（标注是配角，12 够用），左栏那几十行**名字就是内容**，一行一个、扫着读。
 *
 *  **图标 18 / 字号 14**：字号是这一片最大的那一档（下面那些行**名字就是内容**，一行一个、扫着读）。
 *  ⚠️ **行高 26 是「一排一行」那版的数**（2026-09-26 量出来的：14px 的字一行 20 高、18 的图标在
 *  那一格里略高，上下各余 3~4px；与上面那只搜索框 `small`（27）几乎同高，两块摞着才是一条）。
 *  **2026-10-09 排成上下之后它不再是行高，而是磁贴那一格的高**（见 `ROW`）——
 *  `ROW_FONT` 没变，`ROW_H` 26 → 52 → **46**（同日用户又说「当前空白太多」：三列之后每格
 *  只放一个图标 + 一行名字，46 = 图标 18 + 缝 4 + 名字一行 18 + 上下各 3，够了）。 */
export const ROW_FONT = 14
export const ROW_H = 46

/** 一格：**图标在上、名字在下，整格居中**（用户口径 2026-10-09：「组件列表采取多列，而且改成
 *  图标和文本垂直居中」）。
 *
 *  ⚠️ 试过另一版：图标与名字仍排成一行、整行在格子里居中 —— 那是**一眼就散**的样子
 *  （每格内容宽不一样，图标缩进也就跟着不一样，两列看下去像撒了一把）。排成上下之后，
 *  同一列里每一格的图标落在同一条竖线上，多列才读得出「一片磁贴」。
 *
 *  🔴 **`overflow: 'hidden'` 是给长名字兜底的一条**（用户口径 2026-10-09：「下方名称换不同语言
 *  长度不一样会导致重叠」）：这一格是 `alignItems: 'center'` 的列，孩子比格子宽时**两边一起往外**
 *  溢 —— 左边压前一格、右边压后一格，而且屏幕上只是「字挤在一起」，看不出是谁的锅。
 *  真正的收口在下面两处（`ROW_INNER` 撑满 + `ROW_LABEL` 省略号），这一条是**万一那条链
 *  哪一环又长回 `min-width: auto`** 时的最后一道闸：宁可截断，也绝不压到邻居身上。 */
const ROW: CSSProperties = {
  width: '100%',
  height: ROW_H,
  padding: '0 4px',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  overflow: 'hidden',
  lineHeight: 1,
  textAlign: 'center',
}
/** 按钮里那一层。**单一子元素**是有意的：antd 会给按钮的孩子套壳，两个并排的孩子谁是 flex 项
 *  说不准（磁贴那版把图标与名字直接挂在按钮上、靠按钮自己是 `flex-direction: column` 排的，
 *  换成横向就不敢再赌那一层了）。
 *
 *  🔴 **`width: '100%'` 而不是 `maxWidth`**：`max-width` 只限住它自己的盒子，里面那个比它宽的
 *  孩子照样画在外面。要的是**把这一层撑到格子的宽**（它上面就是那颗按钮，宽度是确定的），
 *  名字那一格才有确定的宽可以省略号。 */
const ROW_INNER: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 4,
  width: '100%',
  minWidth: 0,
}
/** 名字：**这一片最大的那一档字**（`ROW_FONT`）+ 太长就省略号。
 *  从前它借的是 `TEXT.hint`（右栏那 12px 正文），2026-09-26 加大时**不借了**——左栏这一档与右栏
 *  是两件事（见 `ROW_FONT` 那段），共用一个常量只会让下一次改哪边都改不动。
 *  ⚠️ 这里**不写 `flex: 1`**（原来借的是 `FILL`）：磁贴是内容居中，吃掉剩余宽就居中不了了。
 *  🔴 **`width: '100%'` + 居中**才是长名字的正确收法（见 `ROW` 那段）：名字自己撑满那一格，
 *  超出的部分由 `text-overflow` 收成省略号；比格子短时靠 `textAlign: 'center'` 居中，
 *  与从前逐像素一样。 */
const ROW_LABEL: CSSProperties = {
  width: '100%',
  minWidth: 0,
  fontSize: ROW_FONT,
  textAlign: 'center',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}
/** 分组的小标题（族名 / 「组件」）。11 是因为它只是分隔线，不该跟行里的名字抢注意力（行里是 14）
 *  ——但也不能还是 10：行加大之后那三个字会缩成一行注脚。左边距与行的内边距同宽，标题与图标才是
 *  同一条竖线。 */
const GROUP: CSSProperties = { fontSize: 11, color: '#8c94a8', letterSpacing: 0.6, margin: `0 ${GAP.row}px 4px`, userSelect: 'none' }
/** 清单那一层：**不再自己滚**（2026-10-09）：滚动挪到了整片的根上 —— 滚动条要顶两头
 *  （与「设置」「数据」那两档一样），而滚动条画在滚动区自己的右缘；这一层要是还自己滚，
 *  它上下两头都会被根的内边距截住（真机量到：325…762 对面板的 248…772）。
 *  分组一段一段往下摞，**每组里面的格子才是多列**（组标题要通栏）。 */
const LIST: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 10 }
/** **一组里的格子：三列**（用户口径 2026-10-09：「组件列表采取多列」+ 次日「当前空白太多」）。
 *
 *  两列那版每格 216 宽，而中文里最长的名字才 112 —— 名字居中之后两侧各剩五十来像素的空，
 *  看下来就是「一格一格都很空」。三列每格 141：最长的「甘特图（至结束）」光字 112、加图标 18
 *  与中间那道 4 就是 134，**余量 7px** —— 刚好放得下（换语言那套长名字走省略号，格子有原生
 *  `title`）。
 *  `minmax(0, 1fr)`：不写 `0` 的话长内容会把那一列顶宽（`1fr` 的下限是 `auto`）。 */
const GRID: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 4 }

/** 搜索那一行：**就一只搜索框**（`variant="filled"`，浅底无边框——原来那只带边框的白框摆在
 *  这一栏里，与下面那些磁贴是两种不同的「一块」）。
 *
 *  ⚠️ 这一行上挂过两样东西，都撤了，别再往回加：
 *  - **「组件」标题**：那一行整个删掉（用户口径 2026-10-09：「组件中的第一行删除」）；
 *  - **右边那个个数**（先挪到这儿、还做成过药丸）：用户次日口径「搜索右侧的个数删除掉」。
 *    它答的是「现在看得见几个」，而这答案本来就长在磁贴上（搜出来几格就是几格），
 *    读数摆在搜索框右边只是多一颗要读的字。
 *
 *  **`contain: 'inline-size'` 是这一层非写不可的一条**，理由与排版无关、与**左轨的宽**有关：
 *  那一轨是 `max-content`（跟着最长那个名字走，见 `ReportDesigner` 的 `LEFT_W`），而 `<input>`
 *  的固有宽度是它自己的 `size`（默认 20 字符，约 177px），百分比宽度在固有尺寸计算里又当 `auto`
 *  算——不挡这一下，这一只搜索框会把整条左栏撑宽五十来像素，而下面每一行**一点都没变宽**，
 *  看着就是「左栏忽然宽了一截」。`contain: inline-size` 说的正是「这一层的行内尺寸不由内容决定」。
 *  （它只管**这一层**。清单里那些名字本来也会改宽度——那一头由 `RULER` 接管。）
 *
 *  ⚠️ 别在滚动区里给它 `position: sticky`：试过，贴住的时候它顶到标签条下沿，
 *  与另外两档那张「第一张卡离标签条 12」的呼吸对不上，而滚动条本来就得顶两头。 */
const SEARCH_LAYER: CSSProperties = { contain: 'inline-size', flex: 'none', display: 'flex', alignItems: 'center', paddingBottom: GAP.field }

/** **宽度尺**：一条高度为 0、不画的复制品，里面装着**全量**那些名字（调用方传进来的 `names`）。
 *
 *  为什么要有它（用户 2026-09-23 在搜索框里打字时炸出来的那条浏览器提示）：左轨是 `max-content`
 *  （跟着最长那个名字走），而**筛完之后最长的是谁**每敲一个字都在变——打「饼」，剩下的名字全短，
 *  左轨就缩一截；退一个字又张回去。左轨一缩，整张网格（左栏 + 画布 + 右栏）跟着重排，画布上每
 *  一张图都被 `EChart` 自己那个 `ResizeObserver` 判成「尺寸变了」、进而 `chart.resize()` 再写一次
 *  布局——同一个帧里来回改，浏览器就报 `ResizeObserver loop completed with undelivered
 *  notifications`，而那一句会被 `main.tsx` 的全局处理器当成页面异常、把整页清成红字。**病根在
 *  这里，不在那一句提示**（那边另外做了两件事：主进程那句良性提示不再清屏、`EChart` 的 resize
 *  挪出 RO 回调）。
 *
 *  尺子让这条轨的宽度**只由全量名单决定**：搜索改的是「显示哪几行」，不再是「这一栏多宽」。
 *  **平时的观感一点没变**——空词时那些行本来就都在，最长的那个也在，尺子与真行同宽。
 *  名单由调用方给（本片不知道有哪些名字、更不知道它们怎么翻），**但必须与真行同源**：传进来的
 *  名字要是与渲染出来的不一样，尺子就白量了，见 `ReportPalette` 里 `allNames` 那一处。
 *
 *  `height: 0` + `overflow: hidden` + `minHeight: 0` 三样一起，才装得下那几十行（一千多像素）
 *  又不占地方。`minHeight: 0` **不能省**：列向 flex 项的自动最小尺寸就是它的内容高，不写这一条
 *  它会按内容高撑开（`overflow: hidden` 其实已经把这个自动最小尺寸归零了，写出来是为了让下
 *  一个改这里的人不必先知道那条规矩）。`visibility: hidden` 与 `pointerEvents: none` 让它不显示、
 *  点不着、也不进无障碍树。 */
const RULER: CSSProperties = { height: 0, minHeight: 0, overflow: 'hidden', visibility: 'hidden', pointerEvents: 'none' }

/** 一行都没命中时那句话。空清单自己不会说话，用户只会以为这一片坏了。
 *  字号比行里的名字小一档（13 对 14）：它是一句话，不是一行可以点的东西。 */
const EMPTY: CSSProperties = { fontSize: 13, color: '#8c94a8', padding: `2px ${GAP.row}px`, userSelect: 'none' }

/** 一行。`icon` 由调用方画（各族的图标组件不一样，见 `ChartTypeIcon` / `DocTypeIcon`）。
 *  `id` 而不是 `key`：这个名字要当 React 的 key 用，两个都叫 key 的话读起来是同一件事。 */
export interface TileRow {
  id: string
  /** 显示出来的名字，也是**搜索比的那一个**。 */
  label: string
  icon: ReactNode
  /** 点一下 = 往画布上加这种东西（一族几种，各自回调自己的类型）。 */
  onPick: () => void
  /** 置灰（例：图片数到顶）。灰行自己不说话，理由走 `title`。 */
  disabled?: boolean
  /** 置灰时的理由，挂在那枚 Tooltip 上。 */
  title?: string
  /** **这一格悬停提示的底色**（用户口径 2026-10-09：「多彩文字提示，颜色配置和图标一样」）。
   *  调用方给的就是这枚**图标自己那个颜色**（`ChartTypeIcon.iconColor`），报表现场按族给：
   *  柱蓝、折线青、饼琥珀……于是「提示的颜色 = 图标的颜色」只有一处口径。
   *  不给 = antd 缺省那条深灰，与从前逐字节相同（别的调用方/单测不传它）。 */
  tipColor?: string
  /** **把这一行挂成拖拽源**（2026-09-29 多栏那一轮加的，`docs/DOC-COLUMNS-DND-PLAN.md` §4.2）。
   *
   *  给了 `id` 就挂 dnd-kit 的 `useDraggable`，`data` 是拖拽载荷（调用方自己在 `onDragEnd`
   *  里认）；**不给就还是「点一下新建」**——报表与演示两族今天就是那样，这条是**加法**，
   *  一个字都没改它们的行为。
   *
   *  **点一下仍然算数**：`PointerSensor` 那个 4px 的启动门槛底下，一次没动的点击照样走
   *  `onClick`。所以「拖到某一滴」与「点一下追加到末尾」两条路并存（文档那一族的两种用法）。 */
  drag?: { id: string; data: Record<string, unknown> }
}

/** 一组（报表那边是「组件」「柱状 / 条形」…，文档那边只有一组「组件」）。
 *  **组名由调用方翻好**：本片没有 i18n。 */
export interface TileGroup {
  id: string
  title: string
  rows: TileRow[]
}

/** 一行：图标 + 名字。**点一下就是新建**；给了 `drag` 的行**同时是拖拽源**
 *  （见 `TileRow.drag`——那条是文档那一族要的「拖进画布、插到指定位置」，
 *  报表与演示两族不给这个键，行为与从前逐字相同）。
 *
 *  一律 `type="text"`：这一片里每一行都是「往画布上放东西」这同一件事，没有第二种形体。
 *
 *  `title` 那一格留给**两句提示**，都走 antd 的 tips（用户口径 2026-10-09：「使用 tooltips 的
 *  Presets，删除 title」——这一片的挂法与其他面板一致，不挂浏览器的原生 `title`）：
 *  ① 置灰的理由（灰行自己不说话，用户只会以为坏了）；
 *  ② **名字被截了**时那句原文（中文下没有一个名字会截，换语言才会，见 `truncated`）。
 *  外壳因此是 Tooltip + span —— disabled 的按钮收不到事件，Tooltip 挂在按钮上就永远不弹。
 *
 *  **`id` 不在这一层的入参里**（`Omit<…, 'id'>`）：它只当 React 的 key（调用处那句 `key={r.id}`），
 *  当 prop 传进来既没用又会被 React 当成它自己的保留字段。 */
function PaletteRow({ label, icon, onPick, disabled, title, tipColor, truncated, drag }: Omit<TileRow, 'id'> & { truncated?: boolean }) {
  // **钩子无条件调用**（React 那条规矩）：没给 `drag` 的行挂一个停用的可拖拽项——
  // 停用的那一项不进碰撞检测、也拿不到 listeners，行为与从前逐字相同。
  const { setNodeRef, listeners, attributes, isDragging } = useDraggable({
    id: drag?.id ?? 'palette:__off__',
    data: drag?.data,
    disabled: !drag || disabled,
  })
  return (
    /* 🔴 **文字一律白色**（用户口径 2026-10-09：「文本都要使用白色」）。
     *
     *  antd 给 Tooltip 上自定义 `color` 时会**按亮度自己挑字色**（`parseColor`：亮度 < 0.5 用
     *  `#FFF`，否则 `#000`）——族色里折线青 `#13c2c2`(0.56)、饼琥珀 `#faad14`(0.70)、流向绿
     *  `#52c41a`(0.56) 三族因此拿到的是**黑字**，而柱蓝/散点红/统计品红是白的：同一列提示两种
     *  字色，看着像没做完。真机量过：青底那格 `文字 rgb(0,0,0)`、蓝底那格 `rgb(255,255,255)`。
     *
     *  收口用 `styles.body`（`color` 是个常规属性，内联**压得住**那条
     *  `.ant-tooltip-inner { color: var(--ant-tooltip-color) }`；而 antd 自己那份
     *  `colorInfo.overlayStyle` 只写 `background` 与那个变量，不写 `color`，所以不冲突）。
     *  **只在给了 `tipColor` 时加**：不给时 antd 的缺省本来就是白字，一个字节都不用动。 */
    <Tooltip title={title ?? (truncated ? label : undefined)} color={tipColor} styles={tipColor ? { body: { color: '#fff' } } : undefined}>
      <span ref={setNodeRef} {...attributes} style={{ display: 'block', minWidth: 0, opacity: isDragging ? 0.4 : 1 }}>
        {/* 尺寸走 antd 的档位（`middle`，这套主题里 36 高）：它的高度被 `ROW` 的 26 压掉，
            圆角与内边距仍是那一档给的——**这里不写 `size` 之外的尺寸数** */}
        <Button type="text" size="middle" onClick={onPick} disabled={disabled} style={ROW} {...(drag ? listeners : {})}>
          <span style={ROW_INNER}>
            <span style={{ width: ICON_W, flex: 'none', display: 'flex', alignItems: 'center' }}>{icon}</span>
            <span style={ROW_LABEL} data-palette-label>
              {label}
            </span>
          </span>
        </Button>
      </span>
    </Tooltip>
  )
}

/** 宽度尺上的一格（见 `RULER`）：与 `PaletteRow` **逐像素同一个盒子**——同一批样式常量、同一颗
 *  antd 按钮（按钮自带的那圈透明边框与内边距也算在里面）、连外面那层 `span` 都一样，只是不画
 *  图标、不挂 Tooltip、不给键盘焦点。
 *
 *  **复用同一批常量而不是另写一套**，是因为宽度这件事得由构造保证：另写一套的话，哪天行的内边距
 *  或图标那一格改了数，尺子与真行就差开——差窄了病根原样回来（打字时左栏忽宽忽窄），差宽了左栏
 *  白宽一截（还看不出为什么）。 */
function GhostRow({ label }: { label: string }) {
  return (
    <span style={{ display: 'block', minWidth: 0 }}>
      <Button type="text" size="middle" style={ROW} tabIndex={-1}>
        <span style={ROW_INNER}>
          <span style={{ width: ICON_W, flex: 'none', display: 'flex', alignItems: 'center' }} />
          <span style={ROW_LABEL}>{label}</span>
        </span>
      </Button>
    </span>
  )
}

/** 左栏那一片。`groups` 与 `names` 都由调用方给（见文件头：族特异的那一层不在这里）。 */
export function TilePalette({
  groups,
  names,
  searchPlaceholder,
  emptyText,
  style,
}: {
  /** 分组按**给定顺序**排（报表那边组件排最前：指标卡/明细表/文本是最常用的起始块）。 */
  groups: readonly TileGroup[]
  /** 宽度尺上那些名字：**全量**（不筛），且必须与真行同源（见 `RULER`）。
   *  **身份要稳**：同一个语言下每次渲染传同一个数组，否则打字时尺子会跟着重画几十颗按钮。 */
  names: readonly string[]
  searchPlaceholder: string
  /** 一行都没命中时那句话。 */
  emptyText: string
  style?: CSSProperties
}) {
  // 搜索词。**不往上报**（父组件不需要知道）：它只管「这一片现在显示哪几行」，与那份 draft 无关、
  // 与「往上加什么」也无关——落在这里就不必给主组件再加一个状态。
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const hit = (label: string) => q === '' || label.toLowerCase().includes(q)

  // 先按名字筛、再按组留——**行还是那些行、渲染也照旧**，不是另起一套清单。
  const shown = groups
    .map((g) => ({ id: g.id, title: g.title, rows: g.rows.filter((r) => hit(r.label)) }))
    .filter((g) => g.rows.length > 0)

  // 尺子上那些名字**连元素一起记住**：打字时这一片整个重渲染，`names` 没变、尺子却会跟着重画
  //  几十颗 antd 按钮——那是白花的（尺子要的只是「最长那个名字有多宽」，与筛词无关）。元素引用
  //  不变，React 直接跳过那一棵子树。**病根是打字引起的重排，那就在打字这条路上一点活都不多干。**
  const ruler = useMemo(() => names.map((name, i) => <GhostRow key={i} label={name} />), [names])

  // 读出来那个数 = **现在列出来几行**，不另算一个「总数」：它答的是「屏幕上看得见几个」，
  // 搜索一改就跟着变。一行都不命中时是 0——旁边那句「没有匹配的组件」说的正是同一件事，
  // 两个一起看才不会以为这一片坏了。
  const count = shown.reduce((n, g) => n + g.rows.length, 0)

  /** 🔴 **名字被省略号截了的那些，才给一句 tips**（2026-10-09，用户报「下方名称换不同语言长度
   *  不一样会导致重叠」；同日又定下「使用 tooltips 的 Presets，删除 title」——**走 antd 的 tips，
   *  不挂浏览器的原生 `title`**，理由见 `report-panel-tips-layer`：原生那枚是灰框，与右栏其余
   *  提示不是一套观感）。
   *
   *  窄格里长名字只能截（`ROW_LABEL` 那段），可**截了不给看全的路**，屏幕上就只剩「Gantt chart
   *  (t…」这种谁也认不出的半句——而中文下没有一个名字会截，问题只在别的语言里现形。
   *
   *  **只给真截了的挂**（`scrollWidth > clientWidth`）：52 格全挂上，划过哪一格都弹一个 tips，
   *  那是噪声。量一次、按结果挂。
   *
   *  **判据按「名字原文」记而不是按行 id**：同一段文字落在同样宽的格子里，截与不截必然一致，
   *  所以拿文字当键既够用又不用把行 id 递进来（那一格故意不是 prop，见 `PaletteRow` 的注释）。
   *
   *  **两条触发**（缺一不可）：`shown` 变（搜索筛过、换语言）之后量一次；
   *  宽度变（拖分栏、拉窗口）之后由 `ResizeObserver` 再量——「截没截」是**宽度**的函数，
   *  只在渲染后量一次的话，用户把这一栏拖窄就再也没有提示了。 */
  const listRef = useRef<HTMLDivElement>(null)
  const [clipped, setClipped] = useState<ReadonlySet<string>>(() => new Set())
  const measureRef = useRef<() => void>(() => {})
  measureRef.current = () => {
    const root = listRef.current
    if (!root) return
    const next = new Set<string>()
    for (const el of root.querySelectorAll<HTMLElement>('[data-palette-label]')) {
      if (el.scrollWidth > el.clientWidth + 1) next.add(el.textContent ?? '')
    }
    // 集合没变就别 setState（`ResizeObserver` 会反复回调，每次都重画是白花的）
    setClipped((prev) => (prev.size === next.size && [...next].every((t) => prev.has(t)) ? prev : next))
  }
  useLayoutEffect(() => {
    measureRef.current()
  }, [shown])
  useEffect(() => {
    const root = listRef.current
    if (!root || typeof ResizeObserver === 'undefined') return
    const ob = new ResizeObserver(() => measureRef.current())
    ob.observe(root)
    return () => ob.disconnect()
  }, [])

  return (
    // **这一片整个就是那个滚动区**（2026-10-09：滚动条要顶两头，与另外两档一样）——
    // 搜索那一行不再钉在外面，跟着一起滚；右内边距由调用方那层的 `style` 给（贴边那件事）。
    <div style={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, ...style }}>
      <div style={SEARCH_LAYER}>
        {/* 尺寸走 antd 的档位（`small`，这套主题里 27 高）——与右栏标题栏上那颗同一档，别写尺寸数。
            `filled`：浅底无框（见 `SEARCH_LAYER` 那段）。 */}
        <Input
          size="small"
          variant="filled"
          allowClear
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={searchPlaceholder}
          prefix={<SearchOutlined style={{ fontSize: 12, opacity: 0.45 }} />}
          style={{ flex: 1, minWidth: 0 }}
        />
      </div>
      {/* 宽度尺：不画，只量（见 `RULER`）。它挂在**清单外面**——清单里每格之间还有 `gap`，
          尺子进去会在那些行之间多出几十条空档。 */}
      <div aria-hidden style={RULER}>
        {ruler}
      </div>
      <div ref={listRef} style={LIST}>
        {/* **一组一段往下摞，组里那些格子才是多列**（见 `GRID`）：组本身进不了那张格
            ——它要是也当一格，整段分组就挤在一格里了。 */}
        {shown.map((g) => (
          <div key={g.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={GROUP}>{g.title}</div>
            <div style={GRID}>
              {/* 逐项摊开而不是 `{...row}`：`id` 要当 React 的 key，摊进去的话它同时是 key 与 prop */}
              {g.rows.map((r) => (
                <PaletteRow key={r.id} label={r.label} icon={r.icon} onPick={r.onPick} disabled={r.disabled} title={r.title} tipColor={r.tipColor} truncated={clipped.has(r.label)} drag={r.drag} />
              ))}
            </div>
          </div>
        ))}
        {/* 一行都没命中：空清单自己不会说话，用户只会以为这一片坏了 */}
        {count === 0 ? <div style={EMPTY}>{emptyText}</div> : null}
      </div>
    </div>
  )
}
