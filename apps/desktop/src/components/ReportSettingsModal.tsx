/** 「设置」面板：整份报表的**全局**设置，四栏——页面管理 / 视图管理 / 版式管理 / 主题管理。
 *
 *  为什么要有它（用户 2026-09-23：「新建页面和新建视图要分开，在设置面板中新增：页面管理 /
 *  视图管理 / 版式管理 / 主题管理，这样全收到全局设置里面统一管理，这样分页和视图按钮就不需要
 *  有编辑和删除」）：**加一页**与**给这一页改名**从前都挂在工具条那排页签上（悬停浮出两颗小图标），
 *  于是那排控件同时是「切换器」和「编辑器」——点一下是切页，悬停长出两颗图标，一不小心就删掉一页。
 *  现在分工是干净的：
 *
 *  - **工具条那排页签只管切页**（外加拖拽改序，那是它的长处）。它上面再没有改名/删除/新建。
 *  - **这里管所有「增删改」**：建页、建视图、改名、排序、删除，四样都在这一处，看得见全貌
 *    （一共几页、哪个视图没人用、哪个引用会断）。
 *  - **两颗「新建」分开**：页面管理里那颗只建正文页，视图管理里那颗只建视图。从前它们并排挂在
 *    工具条上（两颗一模一样的加号），作者得先想清楚「我要的是哪种页」——现在位置本身就在回答。
 *
 *  **一个入口**：通这个面的只有工具条最右那颗齿轮（`ReportDesigner` 里那份 `settingsOpen`）。
 *  右栏标题栏那颗「设置」曾在同一天被改成也开这个面，**当天又撤回去了**（用户：「右侧面板的
 *  设置按钮改回相当于点击画布空白」）——它要的是「把右栏退回数据源那一面」，按下去盖一个弹窗
 *  上来不是那件事。所以「两颗齿轮都叫设置、行为不同」这个老问题**又回来了**：它本来就在
 *  （那一轮之前也是这样），不是这一轮新欠的账，只是没能顺手了掉。
 *
 *  **与既有的「产物设置」是同一个东西、不是两套**：版式管理与主题管理两栏就是原来那个
 *  560 宽弹窗里的两张卡（分段控件、「读者可切换」那两颗锁），只是重排了行
 *  （见下），改的还是那几项定义（`report.view` / `report.theme` / `report.lock`），所以工具条上
 *  留的那两颗快速控件（浏览形态 / 主题配色）与本面板
 *  **是同一个写入方**，不存在两份状态。
 *
 *  ---
 *
 *  ## 宽度：480，页签横排在顶上
 *
 *  用户 2026-09-23 后一句：「**弹窗太宽了，只需要2/3，里面内容布局要重调整，整体平衡更有逻辑性**」。
 *  720 → **480**。这不是一个孤立的数：**宽度、页签朝向、行里那几格各占多宽**是同一笔账的三面，
 *  改了一面另两面必须跟着算（见下面「骨架」与「配置那一面」的常量注释）。当时的取舍：
 *
 *  - **页签由竖排改横排在顶上**。竖排要吃掉近四分之一宽，而 480 里那四枚 4 字的页签横排摆得下。
 *  - **中间那一格（控件）改成吃满**，撤掉早先那条 `maxWidth: 320` 与为它配套的那条弹簧。
 *    （这一格后来又被封过两次顶、又撤了两次，四次翻面记在 `CFG_CTL` 那段注释里——现在
 *    是**敞开**的，别再自己加回去。）
 *  - **`minHeight` 260 → 200 → 230 → 190**：版式 / 主题两栏底下不再留一片白（每加一层就往
 *    上抬一点、每收一层就往下放一点，跟着骨架的层数走）。
 *
 *  ## 四栏一个骨架：头（左标题 + 右动作）→ 带框内容 → 脚（左说明句、右读数）
 *
 *  见 §「骨架」那一段常量注释。改之前四个面是**两种东西**：两个清单栏有框有脚却没说明句，
 *  两个配置栏有说明句有控件却没框没脚——同一只弹窗里两种排版，读起来不像同类。现在四个面
 *  逐层对齐：顶上一条头（名 + 动作），中间一只带边框的内容区，脚上一左一右两句附注。
 *
 *  **那条头是倒数第二轮加上的**（用户 2026-09-23：「**每个内部加一个左标题，右侧新建或读者
 *  可切换**」）：一栏的左上角写它叫什么、右上角放**这一栏的动作**——两条清单栏是「新建」，
 *  两个配置栏是「读者可切换」。它把两处旧摆法一起收上来了：**新建**从前埋在脚的最右端
 *  （与「共 N 页」那句读数挤在一行），**锁**从前钉在版式 / 配色那一行的右端。
 *
 *  **最后一轮**（用户 2026-09-23：「拖动左边那个手柄可以改次序。**放到下方靠左，页数放到
 *  靠右**，其它页面同理，**删除** 打开时：分页 · 显示页名 · 读者可换 这个类似说明」）把这一
 *  骨架从**四层收到三层**：
 *
 *  - 说明句从「头与框之间」那独立的一层，**并进脚**（靠左）——它本来就是一句注脚，夹在标题
 *    与内容之间会把一栏切成四块。脚的右端则收清单栏那句读数（「共 N 页」）。
 *  - 配置栏那句「打开时：版式 · 显示页名 · 读者可换」**删了**：框里那三颗控件的状态一眼看得见，
 *    复述一遍是把同一件事说两遍。于是配置栏的脚只剩左边一句说明——与清单栏的脚左边对齐。
 *  - **控件那一格的封顶撤了**（`CFG_CTL` 那条账翻到第四面），两栏的行右端从此与框的右边线对齐。
 *
 *  一栏因此读起来是**「名 → 物 → 注」**三行，四栏切换时这三行的纵坐标一格都不动。
 *
 *  四条头的字：`正文页` / `视图` / `版式` / `配色`——**不是页签名照抄一遍**（页签上写着
 *  「页面管理」），而是框里那样东西的名字。两条清单栏的说明句因此跟着让位：`pagesHint`
 *  砍掉了开头那句「这份报表的正文页」（栏头已经说了），从「拖动左边那个手柄」讲起。
 *
 *  一处**读法上的代价**：`report.lock.view` 其实只管形态那一格（产物侧 `reader.view` 只
 *  决定要不要画「分页 / 瀑布」那颗分段控件），管不着「分页名称」。锁升到头上去之后看上去像
 *  盖着整栏，比钉在那一行上含糊一点点——换来的是四个面摆法一致。
 *
 *  ## 两条清单都能拖
 *
 *  用户 2026-09-23：「弹窗中分面不同的 tab，页面还是支持 dnd 拖拽排序」。这一条**替掉了**
 *  行尾那两颗「前移 / 后移」——按钮一次挪一格，而拖拽能一次挪到位；两套并排摆着，行尾就是
 *  四颗小图标，作者还得先判断「我该点哪个」。现在行尾只剩改名与删除两颗，**次序这件事由手柄
 *  一处负责**，与工具条那排页签同一套语义（都通到 `reorderPage`，都是**移动不是交换**）。
 *
 *  手柄**只有手柄可拖**（`setActivatorNodeRef` + `listeners` 挂在那一小条上），不像工具条的
 *  芯片整枚可拖：这一行里还有可点的名字、可能展开的输入框、两颗按钮——整行可拖的话，想改名
 *  的人一按就把它拖走了。工具条那枚芯片是反例，但它身上除拖拽外没有第二个动作。
 *
 *  **键盘没有因此少一条路**：撤掉的那两颗「前移 / 后移」曾是键盘唯一的入口，所以这一轮的
 *  `DndContext` 配了两种传感器——手柄带 `tabIndex`，聚焦后空格起手、上下键挪、空格落下。
 *
 *  ## 那两颗锁现在长在栏头上
 *
 *  「读者可切换」搬过两次家，两次记在这儿免得读的人以为哪一版是笔误：
 *
 *  - **最早**它孤零零悬在两栏顶上，读起来像这一栏的总开关，而它其实只管一项；更糟的是真正
 *    管着显示与否的「分页名称」那一格一颗锁都没有，两者并排就显得前后不一。
 *  - **上一轮**它挪到**它管的那一行**的右端（版式栏管形态那行、主题栏管配色那行），位置本身
 *    说出它管谁。
 *  - **这一轮**（用户：「每个内部加一个左标题，右侧新建或读者可切换」）它升到**栏头的右端**，
 *    与两条清单栏那颗「新建」同一个位置——四个面从此是一种摆法。代价见文件头那句「读法上的
 *    代价」，不藏。
 *
 *  ## 删页要清引用
 *
 *  视图页被卡片的下钻步骤引用着（`steps[].view`），删之前先在行上把那句话说出来
 *  （「N 张卡片在用」），确认框里再说一遍会打断谁。清引用本身在 `report-design.removePage`
 *  里做——面板只负责别让人在不知情的情况下点下去。
 */
import { Fragment, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, ColorPicker, Input, Modal, Popconfirm, Segmented, Select, Tooltip } from 'antd'
import { CloseOutlined, DeleteOutlined, EditOutlined, HolderOutlined, PlusOutlined, UndoOutlined } from '@ant-design/icons'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type Modifier } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { themesByGroup as sharedThemesByGroup, type ReportTheme as SharedTheme } from '@gongweidazi/shared'
import { addPage, removePage, renamePage, reorderPage, setReportMeta } from '../lib/report-design'
import { reportViews, viewUsers, visiblePages } from '../lib/report-drill'
import {
  CUSTOM_THEME_NAME,
  DEFAULT_REPORT_THEME,
  PALETTE_MAX,
  REPORT_THEMES,
  REPORT_THEME_NAMES,
  THEME_GROUP_KEY,
  THEME_SLOTS,
  customThemeOf,
  sharedThemeOf,
  slotColorOf,
  themeNameOf,
  themeOfDoc,
  type ReportTheme,
} from '../lib/report-theme'
import { REPORT_CARD_STYLES } from '../lib/report-component-types'
import { panelOverlayContainer } from '../lib/overlay-container'
import { FILL, Foot, GAP, HANDLE_COLOR, HeadButton, HeadSwitch, TEXT } from './ReportPanelKit'
import { ThemeCard, ThemeSwatch } from './chat/theme-gallery'
// 🔴 **挂的就是配置里那一份编辑器**（2026-10-17 泛化成共用：`{rules, cols, noCol, chart, scope, onChange}`）
// —— 两块从此**同一个实现**（那个「图卡/非图卡两支顺序反了」的坑，就是各写各的写出来的）。
import type { DesignerView } from './ReportDesigner'
import type { ReportAlign, ReportCardStyle, ReportDoc, ThemeSlot } from '../lib/office-client'

/** 「产物那一面」的全部可改项与它们的回调。**由 `ReportDesigner` 造出来**（它就是那几项定义
 *  的写入方），工具条那两颗快速控件与这个弹窗收的是**同一个对象**——同一个写入方，
 *  所以两处看到的值永远一致，不会出现「这儿改了那儿没跟着动」。
 *
 *  定义在这里而不是 `ReportDesigner` 里，是为了**单向**：设计器 import 本文件，
 *  本文件只 import 它的一个类型（`DesignerView`，编译期就擦掉了），模块图里没有环。 */
export interface ReportOutputSettings {
  view: DesignerView
  /** 作者现在停在哪一套上：预置的某一套，或 `custom`（定义里有 `customTheme` 时）。
   *  与产物里那个名字**是两个问题**，见 `report-theme.editorThemeName` 那段。 */
  theme: string
  /** **卡片样式：整份报表一档**（`report.cardStyle`，2026-10-13 第一百三十一轮）。
   *
   *  这条口径**翻过**一次：2026-09-26 用户让「删除右侧配置面板中的卡片样式，所有组件都不用
   *  配置这个」——撤掉的是**逐卡**那两颗开关（写 `fill` / `border`），而这一轮用户要的是
   *  「卡片视觉样式」这一档**只做整份报表一档**。于是同一个名字回来了，落点从「每张卡的右侧」
   *  换成「这份报表的设置里」，逐卡那两颗开关**照旧退役**、不请回来。 */
  cardStyle: ReportCardStyle
  lock: { theme?: boolean; view?: boolean }
  onView: (view: DesignerView) => void
  onTheme: (name: string) => void
  onCardStyle: (style: ReportCardStyle) => void
  /** **整份报表的卡片头对齐默认**（`report.headAlign`，2026-10-14）。用户口径那句
   *  「而且还可以**统一设置**对齐方式」就落在这儿 —— 与上一格同一档：整份一档、单卡可覆盖。 */
  headAlign: ReportAlign
  onHeadAlign: (align: ReportAlign) => void
  /** 🔴 **整份报表的图例水平对齐默认**（`report.legendAlign`，2026-10-16）。用户口径：「图例…
   *  和标题同样的四项，然后也加报表级别的」。与上一格同一条口径（整份一档），替的是「没写自己那档
   *  的那些图」——单卡写了自己的 `chart.style.legendAlign` 就听它的。 */
  legendAlign: ReportAlign
  onLegendAlign: (align: ReportAlign) => void
  onLock: (patch: { theme?: boolean; view?: boolean }) => void
}

// ---------------------------------------------------------------------------
// 骨架：四个面共用的那一套数
// ---------------------------------------------------------------------------

/** **一段设置**（2026-10-09 由「页签里的一栏」改成「纵向排的一张卡」）。
 *
 *  用户口径：「右侧设置内部不要 tabs，直接改成纵向卡片」——四段原来靠 `<Tabs>` 切换，
 *  一次只看得到一段，而且**页签套页签**（外面已经有「设置 / 组件 / 数据」那三个）。
 *  现在改成一张一张往下摞，整栏一次滚到底。
 *
 *  长相照 iCook 面板里那种「白卡里的小块」（`.pf-block`：极淡的底 + 极淡的边 + 10px 圆角）——
 *  这一栏的外壳本来就是一张白卡，块再用白底加实边就成了**卡里套卡**，那两层看着才叫别扭。
 *
 *  **`minHeight` 那条账随页签一起作废了**（原来钉 190 是为了让四栏一样高、切页签时弹窗不跳）：
 *  摞起来之后高矮本来就不一样，谁也不用对齐谁。格子的限高仍在（见 `THEME_SCROLL`），
 *  但那个数现在只管**弹窗**里的那一片。 */
const PANE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: GAP.field,
  background: '#fafbfd',
  border: '1px solid #eef1f6',
  borderRadius: 10,
  padding: '9px 12px 11px',
  marginBottom: 10,
}
/** 一栏那条头。**不画底色、不画分割线**：它底下压着的是一只带框的内容区，再加一条横线
 *  只会把这一栏切成好几块。头靠**字重**立住（`TEXT.title` 那一档 600），与脚上那两句灰字
 *  一重一轻，正好一对。
 *
 *  与套件里的 `Head`（`ReportPanelKit`）**不同款**：那一条是**卡片自己的**标题栏（淡底 +
 *  底边线 + ⓘ），长在卡片的边上；这一条在卡片**外面**，是这一栏的标题，不是那只框的标题。 */
const HEAD: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: GAP.field, minHeight: 24 }
/** 头上的标题。与脚上那两句灰字同号不同重（12 / 600 对 12 / 400 灰）——一栏的两端因此分得出
 *  哪头是名、哪头是数。
 *
 *  **`nowrap` + 不收缩**（2026-09-27 量出来的）：配色栏的栏头如今还装着搜索框与色族选择器，
 *  那一行是真的挤。标题一被挤（真机量到「配色」两个字从 24 压到 19.75），它就在**一个字一行**
 *  地折起来——栏头从 27 悄悄长到 **37.688**，这一栏当场比另外三栏高出 10 像素，切页签弹窗
 *  跟着一跳，而屏幕上只是名字看着窄了一点，看不出是它干的。名字压不得、让它去挤那两把筛子，
 *  挤窄的是输入框，看得见。 */
const HEAD_TITLE: CSSProperties = { ...TEXT.title, whiteSpace: 'nowrap', flexShrink: 0 }
/** 脚上那两句灰字（说明句 + 读数）的**样式搬进套件了** —— `ReportPanelKit` 的 `FOOT_HINT`。
 *  用户 2026-10-09「ick/irt改成一样的」：两族的脚要**是同一只组件**，样式便只能有一个出处
 *  （「超宽不折行、真截了才悬停出 tips」那条判据跟着一起搬走，`Foot` 那段注里接着写）。 */
/** 带框内容：**四栏都有**（从前只有两条清单有）。**两条清单栏**里行与行之间靠一条淡分割线
 *  分开，最后一行不画（画了就像框多了一条底边）——版式那栏两行、配色那栏那片样卡都**不画**：
 *  它们各自有别的分法（版式靠标注、样卡靠格与格之间那 6 的缝），再多一条线是第三种分法。
 *
 *  **刻意不写 `overflow: hidden`**：圆角确实要靠它才剪得干净，但一拖拽就把整只框剪成了笼子
 *  ——抓住最后一行往上拽，那半截当场消失。这一层里没有哪一行带底色（只有被拖起来的那一行
 *  临时有），所以不剪也不会露出直角。 */
const BOX: CSSProperties = { border: '1px solid #e8edf6', borderRadius: 10, background: '#fff' }
/** 主题画廊的网格：与 AI 画廊同一套 `minmax(132px, 1fr)` —— 弹窗宽 640 时四列，
 *  卡片是 ThemeSwatch + 中英双名（96 套按共享表的分组分段铺）。 */
const THEME_GRID: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))', gap: 8 }
/** 画廊的限高滚动框。96 套按 8 个分段铺开，弹窗高度不能跟着长；取视口的 60%
 *  （**不夹 px 上限**，2026-10-17 用户：「都用百分比限高」），大屏多露几行、小屏自动收。 */
const THEME_SCROLL: CSSProperties = { maxHeight: '60vh', overflowY: 'auto', position: 'relative', padding: '8px 8px 0' }
/** 分段标题（与 AI 画廊那句 12px 灰字同款）。 */
const THEME_GROUP_LABEL: CSSProperties = { fontSize: 12, color: '#86909c', margin: '4px 0 6px' }
/** 脚那一行**也搬进套件了**（`ReportPanelKit` 的 `Foot`），连同它 2026-09-23 从「头与框之间」
 *  挪下来的那段来历。这里只留一条这一族自己的口径：**读数是可以没有的** —— 版式 / 主题两栏
 *  原本有一句「打开时：…」，用户这一轮让删了（「删除 打开时：分页 · 显示页名 · 读者可换
 *  这个类似说明」）：它们没有「几张」这种数，状态就长在框里那几颗控件身上，再复述一遍是
 *  废话。那两栏的脚因此只剩左边一句说明（`Foot` 的 `readout` 留空）。 */

// ---------------------------------------------------------------------------
// 配色那一面：自定义主题（C4）
// ---------------------------------------------------------------------------

/** 槽名 → i18n 键名。`ec.tick` → `ecTick`、`scale` → `scale`。
 *
 *  **不能直接把槽名拼进 key**：槽名里带点（`page.bg`），而 i18next 缺省拿点当**层级分隔符**
 *  （`ai.report.theme.slot.page.bg` 会被读成 `slot → page → bg` 三级）。所以这里把点后的
 *  那个字母大写、并成一个驼峰词——与语言包里 `slot.*` 那 16 个键**逐字对应**，
 *  `report-theme.spec.ts` 有一条钉住「16 个槽都查得到一句非空的话」。 */
const slotKey = (slot: ThemeSlot) => slot.replace(/\.(\w)/g, (_: string, c: string) => c.toUpperCase())

/** 自定义面板那一格：**两列**。16 个槽里有 14 个是一支颜色（一行放得下两格），
 *  `ec.palette` 与 `scale` 是颜色数组（各占满一整行）。label 那一格 `flex: 1` 且允许收窄
 *  ——槽名长短差得多（「坐标轴刻度」6 字对「色阶」2 字），不收窄的话短名字那几行的控件会被推歪。 */
const SLOT_GRID: CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2, padding: '4px 4px' }
const SLOT_ROW: CSSProperties = { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, height: 28 }
const SLOT_LABEL: CSSProperties = { ...TEXT.label, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
/** `ec.palette` 那一格：一行色板，**会换行**（最多 12 色）。与上面同一个行高常量，
 *  只是多了 `flexWrap`——它占满整行，宽度够，但 12 色一定摆不下。 */
const PALETTE_ROW: CSSProperties = { ...SLOT_ROW, height: 'auto', flexWrap: 'wrap', paddingTop: 2 }
/** 一枚色板槽：取色块 + 一颗「去掉这一色」的小叉。两者同高，挨在一起读作一件事。 */
const SWATCH: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 0 }

// ---------------------------------------------------------------------------
// 清单那一面：行骨架 + 拖拽手柄
// ---------------------------------------------------------------------------

/** 一行的高。与工具条那枚页签同高（26）再加 4：这里是**列表**，行与行得留出缝，
 *  而页签是并排的一串，缝由 `gap` 给。 */
const ROW_H = 30
/** 一行的骨架。名字那一格吃剩余宽（`minWidth: 0` 才收得住省略号，见 `ReportPanelKit.FILL`），
 *  右边两颗动作钉在行尾。`paddingRight` 只留 4：那两颗是 24 的方块，自己带视觉留白。 */
const ROW: CSSProperties = { display: 'flex', alignItems: 'center', gap: GAP.row, height: ROW_H, padding: '0 4px 0 6px' }
const rowStyle = (last: boolean): CSSProperties => (last ? ROW : { ...ROW, borderBottom: '1px solid #f0f2f7' })

/** 清单那一圈框 + **超过 10 页就在框里出滚动条**（用户口径 2026-10-09：「列表中超过10页
 *  小卡片内要出滚动条（irt 也同理）」）：10 行正好 `ROW_H * 10`，再多这一栏就得整页跟着滚，
 *  另外几栏被挤到屏幕外。同一句口径也落在 ick 那一栏（`ICanvasEditSections.PG_LIST`）。
 *  ⚠️ **`+ 2 + GAP.row * 2` 不是凑数**：`box-sizing: border-box` 下 `max-height` 把框自己
 *  那两条 1px 的边**与上下内边距一起算进去**，而「10 行」说的是**内容区**那 300px。少了这
 *  几个像素，正好 10 页时末行会被切掉一截、还平白多出一条滚动条（ick 那一栏同理）。
 *  ⚠️ **不写 `::-webkit-scrollbar`**：全仓的滚动条一律走系统那套（Rust 侧关掉了 overlay
 *  滚动条），自己画一套就会出现「别处是系统样式、这里是自绘」的分裂。 */
const LIST_BOX: CSSProperties = { ...BOX, maxHeight: ROW_H * 10 + 2 + GAP.row * 2, overflowY: 'auto' }

/** 拖拽手柄。**只有它可拖**（见文件头）。颜色走套件里那个灰（`HANDLE_COLOR`）——手柄是面板
 *  自己的零件，与下钻 / 筛选那几处的手柄本该是同一种灰，写第二个灰就是长出了第二种零件。
 *  `touchAction: none` 是 dnd-kit 要的：不给它，触摸设备上按下会被当成滚动手势。 */
const HANDLE: CSSProperties = {
  width: 18,
  minWidth: 18,
  height: 20,
  flex: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 12,
  color: HANDLE_COLOR,
  cursor: 'grab',
  touchAction: 'none',
}
/** 「画布上现在开着的就是这一行」那三处颜色。**一处定义、三处引用**（底下 `STATUS` 那颗也是它
 *  之一）：拆成三个字面量迟早改两处漏一处。
 *
 *  底色取 antd 的 blue-1：本仓「选中 / 当前」这类**成片**的底色一直是它（版本窗里当前那一行、
 *  工具页的行、主题卡片的 `#f0f7ff` 同族），另挑一个蓝就是长出第三种「选中色」。
 *  **不加边框**：这一列的行本来就靠 1px 的 `#f0f2f7` 分缝，再套一圈蓝框会把「分隔」与「选中」
 *  说成一件事。行**没有 hover 底色**，所以这层蓝不会被误读成鼠标正划过去。 */
const CURRENT_FG = '#1677ff'
const CURRENT_BG = '#e6f4ff'
/** 当前那一行的名字。**只上色、不加粗**：加粗会改名字的宽度，切页时那一列跟着抖。 */
const CURRENT_NAME: CSSProperties = { color: CURRENT_FG }

/** 行尾那枚「当前」。**它 2026-09-23 从行首搬到了行尾**（用户：「**当前显示在编辑按钮前面**」）
 *  ——现在的位置是**弹簧之后、✎ 之前**：`[⠿] 名字 ……… 当前 ✎ 🗑`。
 *
 *  搬之前它在行首、**恒占 28 宽**（不是当前页时留一个等宽空位，为的是切页时名字那一列不左右
 *  跳）。那是一笔**每一行都要付、只有一行受益**的账：一屏十来行里，那 28 加上它左右各 6 的缝，
 *  有二百多像素是空的。挪到行尾之后**当前页才画它**（不当前就整个不渲染），名字那一列反而多出
 *  34 的宽。
 *
 *  **代价说清楚**（它贴着 ✎ 站，两处都有一点）：① 它现在落在**动作那一组**里，容易被当成第三颗
 *  按钮——靠字号颜色分（12 / #8c94a8 的灰字，与上面那些徽标同一档），不靠位置；② 从「行首一列」
 *  变成「行尾一枚」之后，**竖着扫一遍就能看出「打开的是哪一页」这件事没有了**——那一列本来也
 *  只有一枚徽标，扫它不如直接看画布。用户要的是这个：它读作「这一行的状态」，不是「第一列的值」。
 *
 *  位置**不随名字长短浮动**：它前面有一颗 `flex: 1` 的弹簧，所以它恒在行尾、恒挨着 ✎。
 *
 *  🔴 **2026-10-09 用户：「页面中正文页或视图选中的项要高亮，当前不明显」** —— 照上面这笔账，
 *  当前那一行与别的行长得一模一样、只差行尾这枚 12px 的灰字，于是「现在开着的是哪一页」得逐行
 *  去读字。现在这枚徽标不再是一个人说话：整行有底色（`CURRENT_BG`）、名字上了色
 *  （`CURRENT_NAME`）、它自己也跟着变蓝，三处说同一件事。上面那条「靠灰字与徽标分档」的顾虑
 *  反倒没了——它现在比徽标更亮，没人会把它读成第三颗按钮。 */
const STATUS: CSSProperties = { ...TEXT.hint, flex: 'none', color: CURRENT_FG }
/** 整行的热区。**用户口径 2026-10-09：「正文页和视图要整行能点击，当前只能点标题」**
 *  ——从前只有名字那一格可点，行里其余的地方（徽标、「当前」、名字右边的空白）按下去没反应。
 *
 *  🔴 它**不是行本身**，是行里**除「把手 + 行尾两颗按钮」之外**的那一段，而且这一条是**结构**
 *  上的必须，不是排版偏好：拖拽起手必须落在把手上，松手往往落在行里别处，而浏览器把 click
 *  派给**按下点与松开点最近的共同祖先**。热区若挂在行 `div` 上，那个祖先就是行本身 ⇒
 *  **每拖完一次都会顺手打开一页**，且 `stopPropagation` 挡不住（事件压根不经过把手）。把热区
 *  收成把手的**兄弟**之后，共同祖先升到行这一层，这一串点击自然落空；行尾那两颗按钮同理，
 *  它们也在热区**外面**，不必各自去挡冒泡。
 *
 *  `alignSelf: 'stretch'` 是要紧的一笔：行是 `alignItems: 'center'`，不撑开的话热区只有内容
 *  那 18 高，行上下各 6 像素按下去仍然是空的——「整行能点」就缺了两个边。`flex: 1` +
 *  `minWidth: 0` 让它吃满把手与按钮之间的全部宽（弹簧、徽标、「当前」都在它里面）；
 *  `gap: GAP.row` 与行同档，所以它内部各格的缝与它到 ✎ 的缝一样宽，整行读起来仍是一条。 */
const OPEN: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  alignSelf: 'stretch',
  gap: GAP.row,
  flex: 1,
  minWidth: 0,
  cursor: 'pointer',
}
/** 名字。**热区不再是它一个**——它现在是 `OPEN` 那一段里最左的一格（点整行都打开，见 `OPEN`）。
 *  仍做成 `<span>` 而不是按钮：它读起来是一个名字，不必长成一颗控件。
 *
 *  `flex: '0 1 auto'` + `minWidth: 0` 是**为了让它会缩**：名字按内容宽排（短名字右边留白由弹簧
 *  吃掉，不把动作推远），可一旦这一行放不下就**缩**下去、由省略号收尾。少了这两条，`overflow`
 *  与 `textOverflow` 都落空（内容宽的 span 不会被压到比自己窄），一个 50 字上限的页名会把行尾
 *  那两颗按钮顶出行外——480 宽下这个余量比 720 时小得多。 */
const NAME: CSSProperties = { fontSize: 12, cursor: 'pointer', flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
/** 行尾那两颗图标按钮：定 24 的方块、无内边距，字号与面板其它图标同一档。 */
const ACT: CSSProperties = { width: 24, minWidth: 24, height: 24, padding: 0, fontSize: 12 }
/** 行上那枚小徽标（「视图」/「偏宽」/「N 张卡片在用」）。**不带底色**：一列里出现三种彩色小方块
 *  会抢走名字的注意力，而它们说的都是**这一行的补充**，不是第二个名字。 */
const CHIP: CSSProperties = { ...TEXT.hint, flex: 'none', color: '#8c94a8' }
/** 空清单时那只框里的话。框照画——不画的话这一栏会比别的栏少一层。 */
const EMPTY_ROW: CSSProperties = { ...ROW, ...TEXT.hint, color: '#8c94a8' }

// ---------------------------------------------------------------------------
// 配置那一面：标注 + 控件 + 锁
// ---------------------------------------------------------------------------

/** 配置行的高。比分段控件（36）高 8：控件自己带上下各 2 的内边距，再挤就顶到分割线上了。 */
const CFG_H = 44
const CFG_ROW: CSSProperties = {
  /* 🔴 **标注一行、控件一行**（用户口径 2026-10-14：「版式中，把标题和控件分成两行，这个和其它统一」）
     —— 与组件面板那一族（`ReportPanelKit` 的 `Field`：标注在控件上面）同款。
     ⚠️ **原来是一行**（`flexDirection: 'row'`：标注定宽 60、控件吃剩下的余量）—— 下面
     `CFG_LABEL` / `CFG_CTL` 那两段注释里的**每一笔宽度账都是那一版的**（「撑满到行右端」、
     「别拉成横幅」、五次翻面…）。改成两行之后**控件自己占满整宽**，那几笔账**随之作废**：
     别再照着它们调宽度，要调就调这一行。（那两段历史留着只为说明「为什么今天是那样」。） */
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'stretch',
  gap: 4,
  // 两行自然就有 ~72 高，这个 44 只是「别比一行还矮」的地板
  minHeight: CFG_H,
  padding: '6px 12px',
}
/** 标注那一格**定宽**：`页面形态` 与 `分页名称` **一样宽**，一栏里两条标注的各字才对齐成一条
 *  竖线（第二十二轮之前它还有一个用处——两条标注等宽，两格控件才各分一半；那一轮之后控件不再
 *  平分，这条理由作废，等宽本身留着）。60 对着最长的那条「页面形态」（改名之前是「形态」；
 *  四个汉字 12px 正好 48，60 留得下）。
 *  **主题那一栏没有标注**（那一栏的主体是那三十张样卡，栏头已经写着「配色」），它的内容从框的
 *  左内边距起算——两栏的起点**本来就不对齐**，这一条不必去修：它们不是同一张表的两行，是两栏。 */
const CFG_LABEL: CSSProperties = { ...TEXT.label, flex: 'none' }
/** 控件那一格：**吃中间剩下的全部，一路顶到行的右端**（用户 2026-09-23：「右侧宽度撑满；
 *  分页名称右侧也撑满」）。
 *
 *  **那条封顶现在没有了**——这是同一笔账第三次翻面，翻法记在这儿，免得下一轮又凭手感加回来：
 *  ① `maxWidth: 320` 是 720 宽时候的账（不封顶时「分页 / 瀑布」两个选项会被拉成各占 230 宽，
 *  像一条横幅）；② 弹窗收到 480 之后撤过一次，那时这一行的右端还钉着「读者可切换」那颗锁，
 *  控件本来只剩二百出头，封顶没用；③ 锁升到头上之后行里只剩两格、控件又有了整行 340 的地方，
 *  于是 720 时候那条账原样回来、封顶按同一笔账回来（`maxWidth: 280`）；④ **这一轮用户点名要
 *  「撑满」**，撤掉。①②③ 三次都是照「别拉成横幅」这条审美算的，④ 是用户看过实物之后的取舍
 *  ——他的判断压过我的：480 宽下两格各 170 的分段并不比封顶时难看，而**行的右端因此与上下
 *  两条边线对齐**，这一栏读起来是一个整块。
 *
 *  **⑤ 第二十二轮（「页面形态和分页放一行」）：这一格从 340 缩到 131**，因为版式那一行现在
 *  有**两格**，`FILL` 让它们各分一半。封顶的事不必再算——131 这个数离任何一条「别拉成横幅」
 *  的账都很远。
 *
 *  **⑥ 第二十三轮（「分页开关不要自适应；页面形态撑开」）：版式那一行只剩一格里用它**——
 *  开关那一格改成了 `CFG_FIX`（不参与分配）。于是 `FILL` 这一格**独吞剩下的全部**（约 218），
 *  分段控件因此比并成一行那一轮**更宽**。`maxWidth` 那条历史到此为止：这一格现在只在
 *  版式栏的分段控件与主题栏的分段控件上用。
 *
 *  **⑦ 第二十五轮（「分页名称换一行」）：它回到独吞一行（约 338）**。这一轮把版式那一栏
 *  拆成两条行、两行都是「标注 + 这一格」，于是 `CFG_FIX` **没有第二个用处了**、随那行一起删
 *  ——原来靠「`FILL` 把余量吃干、把它顶到内右沿」实现的右对齐，现在由两行控件同宽同起点
 *  自然得到。账只留在这儿，别再把那一格加回来：**一栏里出现第二种宽度的控件，两行就对不齐了**。 */
// 两行版：控件那一格**自己占满整宽**（`FILL` 里的 `flex: 1` 在这个方向会把它的高压成 0，故覆盖掉）
const CFG_CTL: CSSProperties = { ...FILL, display: 'flex', alignItems: 'center', flex: 'none', width: '100%' }
/** 锁那一格。**这一格现在长在一栏那条头上**（右端），不在行里——见文件头「那两颗锁」。
 *  留在这里是为了它与标注同用 `GAP.label` 那一档缝，挪到头上不必重算。 */
const CFG_LOCK: CSSProperties = { display: 'flex', alignItems: 'center', gap: GAP.label, flex: 'none' }

/** 拖拽时只许上下。**左右那半截必须掐掉**：`closestCenter` 在只有一列的情形下本来也选不出
 *  横向的东西，但指针一歪整行就会跟着横向漂，松手又弹回去——像没对准。 */
const VERTICAL_ONLY: Modifier = ({ transform }) => ({ ...transform, x: 0 })

/**
 * 清单里的一行。
 *
 * **必须是模块级的组件，不能在 `ReportSettingsModal` 里面定义**：`useSortable` 是钩子，而定义
 * 在父组件里的「组件」每次渲染都是一个新类型——React 会把它卸载重挂，行内那个改名的 `<Input>`
 * 一敲字就丢光标。（从前那个 `row({…})` 普通函数正是为了绕开这一条才写成函数调用的；
 * 换成组件之后这个问题从根上没了，不必再绕。）
 */
function ManageRow({
  id,
  title,
  last,
  current,
  chips,
  open,
  openHint,
  renaming,
  name,
  onName,
  onRenameStart,
  onRenameCommit,
  onRemove,
  remove,
}: {
  id: string
  title: string
  last: boolean
  /** 画布上现在开着的是不是这一页 */
  current: boolean
  chips: ReactNode
  open: () => void
  openHint: string
  renaming: boolean
  name: string
  onName: (value: string) => void
  onRenameStart: () => void
  onRenameCommit: () => void
  onRemove: () => void
  remove: { confirm: ReactNode; hint: string; disabled: boolean }
}) {
  const { t } = useTranslation()
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id })

  return (
    <div
      ref={setNodeRef}
      style={{
        ...rowStyle(last),
        transform: CSS.Transform.toString(transform),
        transition,
        // 被拖起来的那一行**离开文档流叠在别人上面**：不抬 z 的话它会钻到下一行底下。
        position: 'relative',
        zIndex: isDragging ? 2 : undefined,
        // 被拖起来的那一行压过「当前」那层底色：拖动时它在跟手，底色退回中性才不会看着像两行
        background: isDragging ? '#f5f7fb' : current ? CURRENT_BG : undefined,
      }}
    >
      <span
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        style={HANDLE}
        // 用原生 title 而不是 antd 的 Tooltip：Tooltip 会把子节点的 ref 抢过去，而这一格
        // 的 ref 是 dnd-kit 的激活节点（`setActivatorNodeRef`），两者只能留一个。
        title={t('ai.report.design.manage.dragHint')}
      >
        <HolderOutlined />
      </span>
      {renaming ? (
        <Input
          size="small"
          autoFocus
          value={name}
          maxLength={50}
          style={FILL}
          placeholder={t('ai.report.design.page.title')}
          onChange={(e) => onName(e.target.value)}
          onPressEnter={onRenameCommit}
          onBlur={onRenameCommit}
        />
      ) : (
        <>
          <div style={OPEN} onClick={open}>
            <Tooltip title={openHint}>
              <span style={current ? { ...NAME, ...CURRENT_NAME } : NAME}>{title}</span>
            </Tooltip>
            {chips}
            <span style={{ flex: 1 }} />
            {current ? <span style={STATUS}>{t('ai.report.design.manage.current')}</span> : null}
          </div>
          <Tooltip title={t('ai.report.design.page.rename')}>
            <Button type="text" size="small" style={ACT} icon={<EditOutlined />} onClick={onRenameStart} />
          </Tooltip>
          <Popconfirm
            title={remove.confirm}
            okText={t('ai.common.delete')}
            cancelText={t('ai.common.cancel')}
            onConfirm={onRemove}
          >
            <Tooltip title={remove.disabled ? remove.hint : t('ai.common.delete')}>
              <Button type="text" size="small" danger style={ACT} icon={<DeleteOutlined />} disabled={remove.disabled} />
            </Tooltip>
          </Popconfirm>
        </>
      )}
    </div>
  )
}

export function ReportSettingsPanes({
  doc,
  pageId,
  onOpenPage,
  onUpdate,
  output,
}: {
  /** **草稿**（不是 base）：面板里每一次改动都要立刻落到画布上 */
  doc: ReportDoc
  /** 画布上现在打开的是哪一页——清单里给它一枚「当前」 */
  pageId: string
  /** **这份报表解析出来的主题**（`slotTheme` 那一族要它：主题样卡、取色块、读者可切换…
   *  ⚠️ 2026-10-14 起**不再给分段控件上色**（用户口径：「页面版式样式要设置成组件中的样式一样」）
   *  —— 这里先前是 `segTheme`（选中格染主色 + 白字，「蓝色药丸」），与组件里那一族的 antd 缺省
   *  长相（白底 6px 圆角）不一样，用户一眼就看出来了。那个函数随之退役。 */
  theme: ReportTheme
  /** 打开某一页 / 某个视图：切过去**并关掉本弹窗**——它是「带我去那一页」，不是「选中它」 */
  onOpenPage: (id: string) => void
  onUpdate: (next: ReportDoc) => void
  output: ReportOutputSettings
}) {
  const { t, i18n } = useTranslation()
  /** 正在改名的那一行（页 id）。**行内改**：为改一个名字再叠一层弹窗，关的时候还要想
   *  「关的是哪一层」。 */
  const [renaming, setRenaming] = useState<string | null>(null)
  const [name, setName] = useState('')

  /** 配色那个弹窗开着没有（用户口径 2026-10-09：「主题改成单独弹窗设置」）。
   *  挑颜色那一片是这四段里唯一「铺得开」的：AI 画廊那 96 套 + 自定义那十六格取色块，
   *  摞在右栏里就是几千像素的一条，会把上面三段全压到屏幕外。 */
  const [themeOpen, setThemeOpen] = useState(false)
  /** 两种传感器。**键盘那一种是这一轮补上的**：撤掉「前移 / 后移」两颗按钮之后，只靠指针的
   *  话，不用鼠标的人就再也改不了次序了——那两颗按钮虽然是上一轮才嫌它啰嗦，但它们曾经是
   *  键盘唯一的入口。手柄带 `tabIndex`（`attributes` 里给的），聚焦后按空格起手、上下键挪、
   *  再按空格落下，`sortableKeyboardCoordinates` 把「上下键」翻成目标位置。
   *
   *  `distance: 4` 那一档是给指针的：手柄挨着可点的名字，按下就起手的话想点名字的人会误拖。 */
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const pages = doc.pages ?? []
  const body = visiblePages(pages)
  const views = reportViews(pages)

  const startRename = (id: string, title: string) => {
    setRenaming(id)
    setName(title)
  }
  /** 提交改名。**先清 id 再改**：回车之后输入框卸载时还可能补一次 blur，不清的话会提交两遍
   *  （同一个值，`docDirty` 也判不出变化，但没必要让定义白白重建一次）。 */
  const commitRename = () => {
    const id = renaming
    if (!id) return
    setRenaming(null)
    const title = name.trim()
    if (title && title !== pages.find((p) => p.id === id)?.title) onUpdate(renamePage(doc, id, title))
  }
  /** 「带我去那一页」。⚠️ 原来后面还跟着一句 `onClose()` —— 那时这四段住在**弹窗**里，
   *  「切过去并关掉本弹窗」是一件事；现在它住在**右栏**（用户口径：「拆解到右侧设置面板中」），
   *  这一栏本来就在屏幕上，切完照样是它，**没有可关的东西**，那一句因此去掉。 */
  const openPage = (id: string) => {
    onOpenPage(id)
  }
  /** 拖完一格之后落定义。**全是 `reorderPage`**（移动不是交换）——与工具条那排页签同一套语义，
   *  所以「同一页在弹窗里拖到第 2 位」与「在工具条上拖到第 2 位」结果逐字相同。
   *
   *  两栏各有一只 `DndContext`，共用这一个回调也无妨：两边递上来的都是页 id。 */
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    onUpdate(reorderPage(doc, String(active.id), String(over.id)))
  }
  /** 新建一页 / 一个视图。**没有「到顶了」这一支**（2026-10-09 用户：「正文页和视图都不要限制
   *  页数」）：`addPage` 恒成功，两颗按钮因此不再置灰，清单超过 10 行由 `LIST_BOX` 在框里滚。
   *  `addPage` 从前顶到 12 页会返回 `null`、这里跟着弹一句「最多 12 页」——那一段连同判据一起删。 */
  const create = (view: boolean) => {
    onUpdate(
      addPage(
        doc,
        view
          ? t('ai.report.design.page.newViewTitle', { n: pages.length + 1 })
          : t('ai.report.design.page.newTitle', { n: pages.length + 1 }),
        t('ai.report.design.textDefault'),
        view ? { drillView: true } : {},
      ),
    )
  }

  /** 一栏那条**头**：左边写这一栏叫什么，右边放**这一栏的动作**。
   *
   *  动作是两样东西之二——两条清单栏是「新建」（建的是这一栏管的那种页），两个配置栏是
   *  「读者可切换」那颗锁。用户 2026-09-23：「**每个内部加一个左标题，右侧新建或读者可切换**」。
   *
   *  它把两处旧摆法一起收上来了：新建从前埋在**脚**的最右端（与「共 N 页」那句读数挤在一行里，
   *  读数与动作这么并排读着不像一件事）；锁从前钉在**版式 / 配色那一行**的右端。现在四栏都
   *  只有一条头、一头一动作，四个面因此逐栏对齐——切页签时这条头的纵坐标一格都不动。 */
  const head = (title: string, action?: ReactNode) => (
    <div style={HEAD}>
      <span style={HEAD_TITLE}>{title}</span>
      {action}
    </div>
  )

  /** 一栏那条**脚**：**左边说明句、右边读数**。四栏都有这一条，但**读数只有两条清单栏有**
   *  （版式 / 配色栏没有「几张」这种数，见 `FOOT` 那段注释）。
   *
   *  用户 2026-09-23 这两句是这么分的：「拖动左边那个手柄可以改次序。**放到下方靠左**，
   *  页数**放到靠右**，其它页面同理」。说明句因此从「头与框之间」搬了下来——搬下来之后
   *  四栏的骨架就是干净的三段：**头（名 + 动作）/ 框（内容）/ 脚（注 + 数）**。
   *
   *  **这一只组件住在套件里**（`ReportPanelKit` 的 `Foot`）：用户 2026-10-09「ick/irt改成一样的」
   *  要求画布那一栏的脚与这儿**是同一只** —— 样式、截断、悬停 tips 因此只有一个出处。 */
  const foot = (hint: ReactNode, readout?: ReactNode) => <Foot hint={hint} readout={readout} />

  /** 一条清单。**两栏共用**：外壳（DndContext + SortableContext + 带框）与拖拽那一套在这里，
   *  行的长相在 `ManageRow` 里，两栏的差别只有「点名字去哪」与各自的徽标。
   *
   *  **脚不在这里面**：它挪出去由 `foot()` 单独画（在 `DndContext` 外面）。脚上没有可拖的
   *  东西，留在拖拽上下文里只是把「哪个 div 该跟着拖」这件事弄含混。 */
  const list = (ids: string[], children: ReactNode) => (
    <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[VERTICAL_ONLY]} onDragEnd={onDragEnd}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <div style={LIST_BOX}>{children}</div>
      </SortableContext>
    </DndContext>
  )

  const pagesPane = (
    <div style={PANE}>
      {head(
        t('ai.report.design.manage.headPages'),
        <HeadButton onClick={() => create(false)}>{t('ai.report.design.page.add')}</HeadButton>,
      )}
      {list(
        body.map((p) => p.id),
        body.length === 0 ? (
          <div style={EMPTY_ROW}>{t('ai.report.design.manage.pagesEmpty')}</div>
        ) : (
          body.map((p, i) => (
            <ManageRow
              key={p.id}
              id={p.id}
              title={p.title || p.id}
              last={i === body.length - 1}
              current={p.id === pageId}
              chips={null}
              open={() => openPage(p.id)}
              openHint={t('ai.report.design.manage.openPage')}
              renaming={renaming === p.id}
              name={name}
              onName={setName}
              onRenameStart={() => startRename(p.id, p.title || p.id)}
              onRenameCommit={commitRename}
              onRemove={() => onUpdate(removePage(doc, p.id))}
              remove={{
                // **正文至少留一页**：与 `removePage` 的守卫同一句话。视图页不进正文，
                // 所以判据是「正文页还剩几页」，不是「总页数还剩几页」。
                disabled: body.length <= 1,
                hint: t('ai.report.design.page.lastOne'),
                confirm: t('ai.report.design.page.removeConfirm', { name: p.title || p.id }),
              }}
            />
          ))
        ),
      )}
      {foot(t('ai.report.design.manage.pagesHint'), t('ai.report.design.page.count', { n: body.length }))}
    </div>
  )

  const viewsPane = (
    <div style={PANE}>
      {head(
        t('ai.report.design.manage.headViews'),
        <HeadButton onClick={() => create(true)}>{t('ai.report.design.page.addView')}</HeadButton>,
      )}
      {list(
        views.map((v) => v.id),
        views.length === 0 ? (
          <div style={EMPTY_ROW}>{t('ai.report.design.manage.viewEmpty')}</div>
        ) : (
          views.map((v, i) => {
            const users = viewUsers(pages, v.id)
            return (
              <ManageRow
                key={v.id}
                id={v.id}
                title={v.title || v.id}
                last={i === views.length - 1}
                current={v.id === pageId}
                chips={
                  <>
                    <span style={CHIP}>
                      {users.length
                        ? t('ai.report.design.manage.viewUsed', { n: users.length })
                        : t('ai.report.design.manage.viewUnused')}
                    </span>
                    {/* `ReportViewRef.wide`（「里面有 4 列以上的卡片」）只剩这一枚两个字的小徽标
                        ——用户 2026-09-24 把面板上那句「抽屉太窄会挤成一团——换「弹窗」或「页面」看」
                        连同挂在这上面的 tip 一起删了（`viewNarrow` 这把键照既有条法留在语言包里
                        不动，面板套件文档 §6 ⑤）。**徽标留着**：那句话是建议，这两个字是事实
                        （作者在这里排版看不出「抽屉只有一列宽」，攒到读者那边才发现挤成一团）。 */}
                    {v.wide ? (
                      <span style={{ ...CHIP, color: '#d48806' }}>{t('ai.report.design.manage.viewWide')}</span>
                    ) : null}
                  </>
                }
                open={() => openPage(v.id)}
                openHint={t('ai.report.design.manage.openView')}
                renaming={renaming === v.id}
                name={name}
                onName={setName}
                onRenameStart={() => startRename(v.id, v.title || v.id)}
                onRenameCommit={commitRename}
                onRemove={() => onUpdate(removePage(doc, v.id))}
                remove={{
                  // 视图删得掉（它不占正文那一页的名额），但**引用会断**——那几步变成「容器但没挑视图」，
                  // 读者点上去不会有反应。所以确认话里得说出会打断几张卡片。
                  disabled: false,
                  hint: '',
                  confirm: users.length
                    ? t('ai.report.design.manage.viewRemove', { name: v.title || v.id, n: users.length })
                    : t('ai.report.design.manage.viewRemoveFree', { name: v.title || v.id }),
                }}
              />
            )
          })
        ),
      )}
      {foot(t('ai.report.design.manage.viewsHint'), t('ai.report.design.manage.viewCount', { n: views.length }))}
    </div>
  )

  /** 「读者可切换」那一颗：**只在这两栏里**（工具条上留的是浏览形态与主题配色那两颗快速控件，
   *  锁不在那儿）。`checked` 是 `!lock.*`——锁说的是「读者不能自己拨」，开关说的是「能拨」，
   *  两者互为正反面，所以这里取反一次就够，不另存一份状态。
   *
   *  **它长在栏头上**（用户 2026-09-23：「每个内部加一个左标题，右侧新建或读者可切换」）——
   *  与两条清单栏右端那颗「新建」同一个位置，四个面因此是同一种摆法。这一摆法与上一轮
   *  「锁跟着它管的那一行走」**是相反的**，那一版把锁钉在「版式 / 配色」那一行的右端；
   *  这一版把它收进头里，一栏的右上角从此专管「这一栏的动作」。
   *
   *  **一处读法上的代价**（记在这儿，别当没发生）：`report.lock.view` 只管**形态那一格**
   *  （产物侧 `report-export.ts` 里，`reader.view` 只用来决定要不要画出「分页 / 瀑布」那颗
   *  分段控件），管不着「分页名称」。锁升到头上去之后，它看上去像盖着整栏——比钉在那一行
   *  上含糊一点点。换来的是四个面摆法一致、且右端那句话与栏名挨着读（「版式 · 读者可切换」）。
   *
   *  **2026-10-09 起走 `HeadSwitch`**（用户口径：「开关使用小尺寸」）：那一下换掉的是**尺寸** ——
   *  从前这里是裸的 `<Switch>`，antd **缺省**那颗 22 高，塞进 32 高的标题栏里（`BLOCK_HEAD` 是照
   *  `small` 那档的 18 写的）是这一栏里唯一一颗大开关。`HeadSwitch` 本来就是「开关住在卡标题栏」
   *  那件零件，这条口径因此由**换零件**满足，不是在调用点补一个 `size`。 */
  const lock = (key: 'view' | 'theme') => (
    <span style={CFG_LOCK}>
      <span style={TEXT.label}>{t('ai.report.design.manage.allow')}</span>
      <HeadSwitch checked={!output.lock[key]} onChange={(v) => output.onLock({ [key]: !v })} />
    </span>
  )

  /** 脚上那句「打开时：…」没有了。
   *
   *  它原本是这一栏的读数（清单栏那句是「共 N 页」，配置栏对应的话就是「打开时是什么样」），
   *  用户 2026-09-23 让删：「删除 打开时：分页 · 显示页名 · 读者可换 这个类似说明」。
   *
   *  **它是被什么替掉的**：那三颗控件本身就长在框里、状态一眼看得见（分段控件停在哪个字上、
   *  开关是开是关），把这句复述一遍是**把同一件事说两遍**——而它占的正是脚上那一行。删掉之后
   *  配置栏的脚只剩左边一句「这一栏定的是什么」，与清单栏的脚左边那句位置、字色完全对齐。
   *
   *  随之而去的是 `now` / `reader` 两个小工具。**它们取的那几个键里只撤了一个 `manage.now`**
   *  （那句话的模板，连带着 `{{parts}}` 与那个 `·` 拼接法一起走）；`namesOn` / `namesOff` /
   *  `readerOn` / `readerOff` **留在语言包里**——那四个是**状态的词**（「显示页名」「读者可换」），
   *  不是那句话的零件，将来哪儿要用直接取。见 `docs/REPORT-SETTINGS-PLAN.md` §2⑬。
   *
   *  **2026-10-09：脚上剩下那一句也删了**（用户：「这份报表打开时摊成哪种版式。／这份报表打开时
   *  用哪套配色。 删除这两个说明」，`layoutHint` 与 `themeHint`）。它与上面那句 `now` 是**同一类**
   *  ——「这一栏定的是什么」的复述：框里那一格（页面形态）自己就把答案摆在屏幕上。
   *  这一栏的脚从此整个没有了。
   *
   *  **同一天，配色那两段脚上那句也删了**（用户：「改过的颜色只作用于这份报表，产物里也带着。
   *  删除」，`themeHintCustom`）——它说的是自定义色的**作用范围**，与上面那些复述不同类，可它在
   *  屏幕上占的正是同一个位置（那一段的脚、右端还吊着「共 N 页」那种读数的地方），而**范围和
   *  结果**作者在产物里一眼就能看见。删掉之后 `foot()` 只剩清单栏那两处读数
   *  （`pagesHint` + 「共 N 页」、`viewsHint` + 「共 N 个视图」）。
   *
   *  ⚠️ **三个键留在语言包里**（`layoutHint` / `themeHint` / `themeHintCustom`），与 `namesOn`
   *  那四个同一处理：撤的是**屏幕上的位置**，不是那句话本身；哪天要在别处说同一件事，键是现成的。 */

  const layoutPane = (
    <div style={PANE}>
      {head(t('ai.report.design.manage.headLayout'), lock('view'))}
        <div style={BOX}>
          {/* **一条设置一行**（用户 2026-09-27：「把分页名称换一行」）。
              两格并成一行是第二十二轮的事，那一轮的理由是「两件都只有一格控件，省一行」；
              这一轮反过来——并排时**两个标注先占掉 120**，两条缝再占 16，剩下给控件的只有 270
              还要对半分，分段控件被压到 131（分页 / 瀑布各 65），右端还吊着一颗开关，
              一行里塞了两个主语。拆开之后每一行都是「标注 + 满宽控件」，
              与第二十三轮那条「分段控件撑开」的账终于对得上。
              **宽度账**（480 的弹窗）：480 − 弹窗左右各 24 = 432；框的两条边 2 → 430；
              行的左右内边距各 12 → **406**；减标注 60、一条缝 8 → 控件拿 **338**。
              上一轮它是 218，第二十二轮是 131——这一格从此只由 `CFG_CTL` 一格吃掉全部余量。
              **2026-10-17 起这一栏只剩一行**：分页名称那一格整个删了（用户：「把分页名称
              删除掉，要一直显示，不需要切换」），箱体回到一条行高。

              **2026-10-09：控件改 `size="small"`**（用户发截图：「换成小尺寸的」）。
              ⚠️ **2026-10-14 这一天 `size` 翻过两次，以最后一次为准**：上午按「大小改成默认」
              把这一族的 `size="small"` 全撤了；当天晚些用户又要「**把报表统一成 small**」
              （与 ick 那一族一致 —— 那边一处不落都是 small），于是全部补回。
              ⇒ 现在就一句：**这一族是 small**，与工具条那颗「预览 / 编辑」一致。
              `block` + `width: '100%'` 照旧 —— 一格占满整宽。 */}
          <div style={CFG_ROW}>
            {/* 标注那一轮从「形态」改成了「**页面形态**」（用户：「形态改成页面形态」）。
                两个字的那版是怕与栏头那句「版式」撞车才省着写的，可「形态」单摆着读不出是
                什么的形态——四个汉字换来一个自明的标注，值。`形态` 仍是仓里本来的说法
                （工具条那颗分段控件、定义里那个 `report.view`，注释里一律叫「浏览形态」）。 */}
            <span style={CFG_LABEL}>{t('ai.report.design.manage.form')}</span>
            <span style={CFG_CTL}>
              <Segmented
                size="small"
                block
                value={output.view}
                onChange={(v) => output.onView(v as DesignerView)}
                style={{ width: '100%' }}
                options={[
                  { label: t('ai.report.design.view.paged'), value: 'paged' },
                  { label: t('ai.report.design.view.flow'), value: 'flow' },
                ]}
              />
            </span>
          </div>
        </div>
    </div>
  )

  /** **卡片外观**（2026-10-17 用户：「卡片样式/标题对齐/图例对齐单独放一张卡片，并且不需要
   *  「读者可切换」开关」）：
   *  - 这三条都是**这张卡长什么样**（底/边/角、标题怎么对齐、图例怎么对齐），与「页面形态」
   *    那种**读者能拨的形态**不是一类 —— 读者换不了卡片的描边，所以这一栏**不带锁**
   *    （`head()` 不传第二格）；版式那一栏的「读者可切换」仍管 `lock.view`，主题那一栏管 `lock.theme`；
   *  - 标题取两字（「卡片」），与「版式 / 配色 / 正文页 / 视图」那四栏的短名同一个体例。 */
  const cardPane = (
    <div style={PANE}>
      {head(t('ai.report.design.manage.headCard', { defaultValue: '卡片' }))}
      <div style={BOX}>
          {/* 卡片样式（2026-10-13 第一百三十一轮）。这一格是**整份报表一档**
              ——四档写在 `report.cardStyle` 上（`REPORT_CARD_STYLES` 的次序就是这一排的次序），
              产物、画布、长图三面都读它。逐卡那两颗开关（写 `fill` / `border`）仍退役，
              理由见 `ReportOutputSettings.cardStyle` 那段。

              **它原来住在「版式」那一栏**（理由：那一栏管「这份报表长什么样」）；2026-10-17
              按用户那句「单独放一张卡片」拆了出来，与「标题对齐 / 图例对齐」同住「卡片」这一栏
              —— 三条都是「卡长什么样」，而版式那栏只剩读者能拨的形态。 */}
          <div style={CFG_ROW}>
            <span style={CFG_LABEL}>{t('ai.report.design.manage.cardStyle')}</span>
            <span style={CFG_CTL}>
              <Segmented
                size="small"
                block
                value={output.cardStyle}
                onChange={(v) => output.onCardStyle(v as ReportCardStyle)}
                style={{ width: '100%' }}
                options={REPORT_CARD_STYLES.map((v) => ({
                  value: v,
                  label: t(`ai.report.design.cardStyle.${v}`),
                }))}
              />
            </span>
          </div>
          {/* 第四行：**卡片头的对齐默认**（2026-10-14）。与上一格同一条口径（整份一档），
              只是替的是「没有自己写对齐的那些卡」的缺省 —— 单卡写了自己的 `head.align` 就听它的。 */}
          <div style={CFG_ROW}>
            <span style={CFG_LABEL}>{t('ai.report.design.manage.headAlign')}</span>
            <span style={CFG_CTL}>
              <Segmented
                size="small"
                block
                value={output.headAlign}
                onChange={(v) => output.onHeadAlign(v as ReportAlign)}
                style={{ width: '100%' }}
                options={(['left', 'center', 'right'] as const).map((v) => ({
                  value: v,
                  // 三个字**复用现成的**（文本块那一格同一批键），不另起一套
                  label: t(`ai.report.design.textAlign.${v}`),
                }))}
              />
            </span>
          </div>
          {/* 第五行：**图例的水平对齐默认**（2026-10-16）。与上一格同一条口径：整份一档，
              替的是「没有自己写对齐的那些图」。横向那一头——`legend`（图例在图上/下）是**逐卡**的，
              不在这儿，两件事互不干涉。 */}
          <div style={CFG_ROW}>
            <span style={CFG_LABEL}>{t('ai.report.design.manage.legendAlign')}</span>
            <span style={CFG_CTL}>
              <Segmented
                size="small"
                block
                value={output.legendAlign}
                onChange={(v) => output.onLegendAlign(v as ReportAlign)}
                style={{ width: '100%' }}
                options={(['left', 'center', 'right'] as const).map((v) => ({
                  value: v,
                  label: t(`ai.report.design.textAlign.${v}`),
                }))}
              />
            </span>
          </div>
        </div>
    </div>
  )

  /** 作者那套自定义主题（C4）：没进自定义模式时是 `undefined`。 */
  const custom = customThemeOf(doc)
  const isCustom = output.theme === CUSTOM_THEME_NAME

  /** 那 16 格取色块显示的色：**这份报表解析出来的那一套**（`base` + `overrides`），
   *  不是外围那颗 `theme` prop（那是设计器给应用外围写死的固定主题）。
   *
   *  为什么非得分开（真机验收当场抓出来的两个错，一个看着不动、一个是静默丢色）：
   *  ① 拿 `theme` 去画块，改完一格那颗块的颜色**不变**、十六进制框还会弹回预置值——
   *     作者看不到自己设了什么，未覆盖的格在换了 `base` 之后显示的也是错的；
   *  ② 更狠的是色阶 / 图表色板那两格：它们是**一行多块**，改其中一块时写的整行是
   *     `[...当前这一行]` 再钉上那一块——基准若取的是预置，改第 2 块就会把第 1 块
   *     悄悄弹回预置色（存下去就是真的丢了，不报错）。
   *  取值判据在 `slotColorOf` 自己的注释里：**从已解析的那一套里取**。 */
  const slotTheme = themeOfDoc(doc)

  /** 往定义里写自定义主题。**一次只改 `base` 或 `overrides` 之一**，另一项原样带着
   *  ——与 `setReportMeta` 那条「只动传进来的那几项」同一条规矩：改一格颜色不该把基础主题
   *  顺手拨回缺省。`customTheme` 缺省时用当前生效的主题名当 `base`（进自定义模式时就是这么种的）。 */
  const writeCustom = (patch: { base?: string; overrides?: Partial<Record<ThemeSlot, string | string[]>> }) => {
    onUpdate(setReportMeta(doc, {
      customTheme: {
        base: patch.base ?? custom?.base ?? themeNameOf(doc.report?.theme),
        overrides: patch.overrides ?? custom?.overrides ?? {},
      },
    }))
  }

  /** 改一格（或**恢复**一格）。恢复 = 从 `overrides` 里把那一格**删掉**，它就跟着 `base` 走
   *  ——不是写一个「等于基础主题」的颜色值进去（那会让定义里多一条看不出差别的项，
   *  以后换基础主题时它还会**卡住不跟**）。与仓里「清除用删空字段」那条口径一致。 */
  const setSlot = (slot: ThemeSlot, v?: string | string[]) => {
    const overrides = { ...(custom?.overrides ?? {}) }
    if (v === undefined) delete overrides[slot]
    else overrides[slot] = v
    writeCustom({ overrides })
  }

  /** 一支颜色的那一行：名 + 取色块 + 「恢复这一格」。
   *  `disabledAlpha`：协议只收 `#rrggbb` / `#rgb`（见 `report-theme.COLOR_RE` 那段），
   *  面板上不给透明度滑杆，免得调出一个存不进去的颜色。
   *  **落盘走 `onChangeComplete`**：`onChange` 是拖拽过程中每一帧都发一次，而这里的每一次
   *  都会**重建整份定义**（画布跟着重画）——拖一趟色板能发几十次，卡的是整个设计器。 */
  const colorRow = (slot: ThemeSlot) => (
    <div style={SLOT_ROW} key={slot}>
      <span style={SLOT_LABEL} title={t(`ai.report.theme.slot.${slotKey(slot)}`)}>
        {t(`ai.report.theme.slot.${slotKey(slot)}`)}
      </span>
      <ColorPicker
        size="small"
        disabledAlpha
        value={slotColorOf(slotTheme, slot) as string}
        getPopupContainer={panelOverlayContainer}
        onChangeComplete={(c) => setSlot(slot, c.toHexString())}
      />
      <Tooltip title={t('ai.report.theme.customReset')}>
        <Button
          type="text"
          size="small"
          icon={<UndoOutlined />}
          disabled={!custom?.overrides[slot]}
          onClick={() => setSlot(slot)}
        />
      </Tooltip>
    </div>
  )

  /** 色阶那一格（`scale`，恰好两端）：与上面同一行骨架，只是两个取色块并排。 */
  const scaleRow = () => {
    const two = slotColorOf(slotTheme, 'scale') as string[]
    return (
      <div style={{ ...SLOT_ROW, gridColumn: '1 / -1' }} key="scale">
        <span style={SLOT_LABEL}>{t('ai.report.theme.slot.scale')}</span>
        {two.map((c, i) => (
          <ColorPicker
            key={i}
            size="small"
            disabledAlpha
            value={c}
            getPopupContainer={panelOverlayContainer}
            onChangeComplete={(cc) => {
              const next = [...two]
              next[i] = cc.toHexString()
              setSlot('scale', next)
            }}
          />
        ))}
        <Tooltip title={t('ai.report.theme.customReset')}>
          <Button type="text" size="small" icon={<UndoOutlined />} disabled={!custom?.overrides.scale} onClick={() => setSlot('scale')} />
        </Tooltip>
      </div>
    )
  }

  /** 图表色板那一格（`ec.palette`，1..`PALETTE_MAX` 色）。**每一色都能单独去掉**，不是
   *  「只能去掉最后一色」——色板的次序就是系列的取色次序，中间那一色配错了要能就地拿掉。
   *  加一色取当前**最后一个色**当种（新色紧跟着长成一个相近的，作者再自己调），
   *  色板空着时给主色；满了（`PALETTE_MAX`）那颗加号变灰——**上限在协议里**（`report_schema`
   *  同一份数），面板不给出口。 */
  const paletteRow = () => {
    const list = slotColorOf(slotTheme, 'ec.palette') as string[]
    const edit = (i: number, c: string) => {
      const next = [...list]
      next[i] = c
      setSlot('ec.palette', next)
    }
    return (
      <Fragment key="ec.palette">
        <div style={{ ...SLOT_ROW, gridColumn: '1 / -1' }}>
          <span style={SLOT_LABEL}>{t('ai.report.theme.slot.ecPalette')}</span>
          <Tooltip title={t('ai.report.theme.customPaletteAdd')}>
            <Button
              type="text"
              size="small"
              icon={<PlusOutlined />}
              disabled={list.length >= PALETTE_MAX}
              onClick={() => setSlot('ec.palette', [...list, list[list.length - 1] ?? slotTheme.ec.palette[0]])}
            />
          </Tooltip>
          <Tooltip title={t('ai.report.theme.customReset')}>
            <Button type="text" size="small" icon={<UndoOutlined />} disabled={!custom?.overrides['ec.palette']} onClick={() => setSlot('ec.palette')} />
          </Tooltip>
        </div>
        <div style={{ ...PALETTE_ROW, gridColumn: '1 / -1' }}>
          {list.map((c, i) => (
            <span style={SWATCH} key={i}>
              <ColorPicker size="small" disabledAlpha value={c} getPopupContainer={panelOverlayContainer} onChangeComplete={(cc) => edit(i, cc.toHexString())} />
              <Tooltip title={t('ai.report.theme.customPaletteRemove')}>
                {/* 最后一色去不掉：色板至少要有一色（与 sidecar 那条 `1..PALETTE_MAX` 同一条规矩） */}
                <Button type="text" size="small" icon={<CloseOutlined />} disabled={list.length <= 1} onClick={() => setSlot('ec.palette', list.filter((_, j) => j !== i))} />
              </Tooltip>
            </span>
          ))}
        </div>
      </Fragment>
    )
  }

  /** 主题名给人看的那个词：**共享 96 套用数据里的中/英名**（与 AI 画廊同一份），
   *  老主题仍走语言包（它们的键还在），自定义走那颗常驻键。 */
  const zh = (i18n.language || 'zh').toLowerCase().startsWith('zh')
  const themeLabelOf = (name: string): string => {
    if (name === CUSTOM_THEME_NAME) return t('ai.report.theme.custom', { defaultValue: '自定义' })
    const shared = sharedThemeOf(name)
    if (shared) return zh ? shared.name : shared.nameEn
    return t(`ai.report.theme.${name}`, { defaultValue: name })
  }

  /** 小样统一要共享主题那个形状：老主题/自定义就从渲染表里拼一份同形的出来。 */
  const sharedPreviewOf = (name: string): SharedTheme => {
    const shared = sharedThemeOf(name)
    if (shared) return shared
    const th = REPORT_THEMES[name] ?? REPORT_THEMES[DEFAULT_REPORT_THEME]
    return {
      id: name,
      name: themeLabelOf(name),
      nameEn: '',
      group: '商务',
      bg: th.page.bg,
      card: th.page.cardBg,
      border: th.page.cardBorder,
      text: th.page.text,
      muted: th.page.muted,
      accent: th.ec.palette[0],
      chart: th.ec.palette,
    }
  }

  /** 「自定义」那张：小样是**斜纹**（它不是一套颜色，只是「自己配」那个入口）。 */
  const customSwatch = (height: number) => (
    <div
      aria-hidden
      style={{
        height,
        background: 'repeating-linear-gradient(45deg, #dfe4ee 0 6px, #f2f5fa 6px 12px)',
      }}
    />
  )
  const customCardTheme: SharedTheme = {
    id: CUSTOM_THEME_NAME,
    name: t('ai.report.theme.custom', { defaultValue: '自定义' }),
    nameEn: '',
    group: '商务',
    bg: '#ffffff',
    card: '#ffffff',
    border: '#e5e7eb',
    text: '#1f2329',
    muted: '#86909c',
    accent: '#1677ff',
    chart: [],
  }
  /** 与 AI 画廊同一套分段与卡片（2026-10-17 用户口径：「irt 的主题改成和主 AI 创建报表时
   *  弹出的主题一样的，样式也改一样」）。 */
  const themeGroups = sharedThemesByGroup()
  /** 当前用着的是老主题（不在共享那 96 套里）时，画廊顶上单列它一张——不然「我选的是哪套」
   *  在格子里找不到；点它保持原样，不会把老报表的颜色迁走。 */
  const legacyCurrent =
    output.theme !== CUSTOM_THEME_NAME && !sharedThemeOf(output.theme) && !!REPORT_THEMES[output.theme]

  /** **主题那一段**（2026-10-09 起这一栏里只剩「现在用哪套 + 去改」两件事）。
   *
   *  真正挑颜色那一片搬进了弹窗（用户口径：「主题改成单独弹窗设置」）——它是四段里唯一
   *  铺得开的（共享 96 套），摞在纵向列表里会把上面三段全顶到屏幕外。
   *
   *  这一栏的两格是**照用户口径换过位**的（2026-10-09：「把读者可切换开关放到当前『打开主题
   *  设置』按钮的位置，同时把打开主题设置按钮放到选中主题的右侧」）：
   *  · 头上那一格从「打开主题设置」换成 **`lock('theme')`**（「读者可切换」那颗开关）——
   *    它是这一段的**设置**（读者能不能拨），与另外三段的头一样是「这一栏有个什么开关」；
   *  · 「打开主题设置」搬进框里、落在**选中那套的右侧**（一行：小样 + 名字 …… 按钮）——
   *    它是**对那一行做的事**（去改这一套），挨着它才读得出这句话。 */
  const themeSection = (
    <div style={PANE}>
      {head(t('ai.report.design.manage.theme'), lock('theme'))}
      <div style={BOX}>
        {/* ⚠️ 这一行的内边距与行高**比别处宽一档**（用户口径 2026-10-09：「选中主题和打开主题设置的
            小面板要有内边距，当前太贴近了」）：别的行只有文字（`ROW` 那 30 高、左右 6 就好），
            这一行里塞着**一颗 24 高的按钮** —— 沿用 30 高 + 左右 6 时，按钮上下的呼吸只剩 3px、
            右边离框只有 6px，看着就是「贴边」。40 高 + 左右 10 之后按钮四周各留 8/10。 */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 40, padding: '0 10px' }}>
          {/* 小样与 AI 画廊同一张（2026-10-17）：老主题/自定义拼成同一形状再画；
              `custom` 在渲染表里没有条目，走斜纹那枚。 */}
          {sharedThemeOf(output.theme) || REPORT_THEMES[output.theme] ? (
            <span style={{ flex: 'none', width: 44, borderRadius: 4, overflow: 'hidden' }}>
              <ThemeSwatch theme={sharedPreviewOf(output.theme)} height={30} />
            </span>
          ) : (
            <span style={{ flex: 'none', width: 44, borderRadius: 4, overflow: 'hidden' }}>{customSwatch(30)}</span>
          )}
          {/* 选中哪一套由 `output.theme` 说（`editorThemeName(doc)` → `themeNameOf(report.theme)`）；
              新报表的起手主题是共享表第一套（`DEFAULT_SHARED_THEME`），老报表缺省仍是 `business`。 */}
          <span style={TEXT.label}>{themeLabelOf(output.theme)}</span>
          <span style={{ flex: 1, minWidth: 0 }} />
          <HeadButton onClick={() => setThemeOpen(true)}>{t('ai.report.design.manage.openTheme')}</HeadButton>
        </div>
      </div>
    </div>
  )

  const themePane = (
    <div style={PANE}>
      {/* 与 AI 创建报表那张画廊同一套：分段 + 卡片 + 中英双名（2026-10-17 用户口径：
          「irt 的主题改成和主 AI 创建报表时弹出的主题一样的，样式也改一样」）。
          老主题（不在共享那 96 套里）只在当前用着时单列一张，不铺开。 */}
      {head(t('ai.report.design.manage.headTheme'))}
      <div style={BOX}>
        {/* **自定义展开时画廊让高**（用户 2026-10-17：「自定义后的窗口太高了」）：
            画廊 60vh + 底下十六格取色块会顶出屏幕。自定义时把画廊收到视口的 32%，
            取色块就整块落在弹窗里；外面的弹窗体再兜一道 `maxHeight: 80vh` + 滚动。
            两档都是百分比、没有 px 上限（同日「都用百分比限高」）。 */}
        <div
          style={isCustom ? { ...THEME_SCROLL, maxHeight: '32vh' } : THEME_SCROLL}
          data-theme-scroll
        >
          {/* 自定义入口放最前，与 AI 画廊那张「让 AI 自己配」同一个位置 */}
          <div style={{ ...THEME_GRID, marginBottom: 10 }}>
            <ThemeCard
              theme={customCardTheme}
              selected={isCustom}
              onPick={() => output.onTheme(CUSTOM_THEME_NAME)}
              swatch={customSwatch(62)}
            />
          </div>
          {/* 当前用着老主题时单列一张：格子找不到它的话，作者会以为「现在没选主题」 */}
          {legacyCurrent ? (
            <div style={{ marginBottom: 10 }}>
              <div style={THEME_GROUP_LABEL}>
                {t('ai.report.design.manage.legacyTheme', { defaultValue: '当前主题' })}
              </div>
              <div style={THEME_GRID}>
                <ThemeCard theme={sharedPreviewOf(output.theme)} selected onPick={() => output.onTheme(output.theme)} />
              </div>
            </div>
          ) : null}
          {themeGroups.map(({ group, themes }) => (
            <div key={group} style={{ marginBottom: 10 }}>
              <div style={THEME_GROUP_LABEL}>
                {t(`report.theme.group.${THEME_GROUP_KEY[group] ?? 'business'}`, { defaultValue: group })}
              </div>
              <div style={THEME_GRID}>
                {themes.map((theme) => (
                  <ThemeCard
                    key={theme.id}
                    theme={theme}
                    selected={output.theme === theme.id}
                    onPick={() => output.onTheme(theme.id)}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
          {isCustom ? (
            <div style={{ borderTop: '1px solid #f0f2f7', padding: '6px 8px' }}>
              {/* 基础主题：**换它不动已改过的那些格**（`writeCustom` 只换 `base`）——作者挑一套
                  起点再逐格改，改到一半想换起点时不该被清空。没改过的格跟着新起点走。 */}
              <div style={SLOT_ROW}>
                <span style={SLOT_LABEL}>{t('ai.report.theme.customBase')}</span>
                <Select
                  size="small"
                  style={{ width: 132 }}
                  value={custom?.base ?? DEFAULT_REPORT_THEME}
                  getPopupContainer={panelOverlayContainer}
                  onChange={(v) => writeCustom({ base: v })}
                  options={(() => {
                    const names = [...REPORT_THEME_NAMES]
                    const base = custom?.base ?? DEFAULT_REPORT_THEME
                    // 老自定义主题的 base 可能不在新名单里——补在最前，否则下拉框显示空
                    if (!names.includes(base)) names.unshift(base)
                    return names.map((n) => ({ label: themeLabelOf(n), value: n }))
                  })()}
                />
              </div>
              {/* **按 `THEME_SLOTS` 的次序铺**（那一份的顺序就是面板上的顺序）：14 个单色槽
                  一格一个，`ec.palette` 与 `scale` 各占满一行——两组数组成不了「一格」。 */}
              <div style={SLOT_GRID}>
                {THEME_SLOTS.map((s) => (
                  s === 'ec.palette' ? paletteRow() : s === 'scale' ? scaleRow() : colorRow(s)
                ))}
              </div>
            </div>
          ) : null}
        </div>
    </div>
  )

  return (
    <>
      {/* **四段纵向摞着**（用户口径 2026-10-09：「右侧设置内部不要 tabs，直接改成纵向卡片」）。
       *
       *  原来这四段是**一层页签**：外面已经有「设置 / 组件 / 数据」那三个，这里再套一层，
       *  「设置」点进去还得再点一次才知道里面有什么；而且一次只看得到一段，切一次弹窗跳一次。
       *  摞起来之后整栏一路滚到底，四段各是各的卡（`PANE`）。
       *
       *  ⚠️ **配色那一段只剩一张读数卡**：真正挑颜色的那一片（共享 96 套 + 自定义的十六格）
       *  搬进了下面那个弹窗 —— 它是唯一铺得开的，摞在这儿会把上面三段全顶出屏幕。 */}
      {/* 🔴 **这一层自己滚**（用户口径 2026-10-09：「设置页无法滚动」）。
       *
       *  右栏那三层是 `.side-tabs` 的固定结构：`.ant-tabs-content-holder { overflow: hidden }`
       *  + `.ant-tabs-tabpane { height: 100% }` —— 面板**恰好**是容器那么高，多出来的内容被
       *  上面那层裁掉，谁也滚不了。另外两档各自带滚动区（组件/数据那两片自己有），
       *  「设置」原来四段靠页签切换、最长的也高不过一屏，所以一直没露出来；四段摞成纵向卡片
       *  之后内容就超了（真机量到：面板 523 高、内容 582，被裁 59）。
       *
       *  `flex: 1 + minHeight: 0 + overflowY: auto`：在右栏里它接住那一格的高度并滚；
       *  在弹窗里（没有 flex 父级）这几条都不生效，内容照旧按高的长——两处都不出错。
       *
       *  `paddingRight: 12`：滚动条贴在滚动区自己的右缘，而卡片那侧**不给右边内边距**
       *  （见 `index.css` 那条 `:has(.side-tabs)`）—— 于是滚动条顶到面板内缘，
       *  内容与它之间留着这 12（用户口径「tab 里面的滚动条右侧要贴边，所有的都同理」）。
       *  另外两档同样带这 12（`.pf-scroll` 那一套的数）。
       *
       *  `paddingTop: 12`：**第一张卡离标签条那道缝**（用户口径 2026-10-09：「内部卡片顶部间距
       *  要保留」）。它必须落在**滚动容器自己的内边距**里，不能靠标签条的下外边距 ——
       *  滚动条画在滚动容器里，标签条一占高度，滚动条的**上端就悬在标签条下面 12px**，
       *  与「滚动条要顶两头」正好相反（iCook 那边同一条账，见 `index.css` 的 `.pf-scroll`）。 */}
      <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: '12px 12px 0 0' }}>
        {pagesPane}
        {viewsPane}
        {layoutPane}
        {/* 2026-10-17 用户口径：「页面中把主题移到版式下方」——主题紧跟在版式后面，
            卡片那一段往后挪。*/}
        {themeSection}
        {cardPane}
      </div>
      <Modal
        open={themeOpen}
        onCancel={() => setThemeOpen(false)}
        footer={null}
        width={640}
        title={t('ai.report.theme.menu')}
        getContainer={panelOverlayContainer}
        // **居中**：限高改成视口百分比之后，非居中的弹窗还顶着 100px 的上边距，
        // 矮屏上会从底下溢出去（真机 600 高：100 + 576 > 600）。居中之后上下各留一半余量。
        centered
        // 整只弹窗也不许高过屏幕：内容区取视口的 80%（纯百分比，不夹 px），超了就在弹窗体里滚
        styles={{ body: { maxHeight: '80vh', overflowY: 'auto' } }}
      >
        {themePane}
      </Modal>
    </>
  )
}

/** 设置**弹窗**：只剩 `<Modal>` 那一层壳，里里外外那四段都在 `ReportSettingsPanes` 里。
 *  ⚠️ 2026-10-09：**右栏「设置」tab 直接挂 `ReportSettingsPanes`**（用户口径：「图 2 的内容拆解到
 *  右侧设置面板中」），工具条那颗齿轮已经撤了 —— 这个壳留着，是给「哪天再要一个浮层版设置」的。 */
export function ReportSettingsModal({
  open,
  onClose,
  ...rest
}: { open: boolean; onClose: () => void } & Parameters<typeof ReportSettingsPanes>[0]) {
  const { t } = useTranslation()
  return (
    <Modal
      title={t('ai.report.design.palette.global')}
      open={open}
      onCancel={onClose}
      footer={null}
      width={480}
      // 全屏时挂进全屏元素：Modal 默认 portal 到 body，而 body 不在 top layer 内（见 lib/overlay-container.ts）
      getContainer={panelOverlayContainer}
    >
      <ReportSettingsPanes {...rest} />
    </Modal>
  )
}
