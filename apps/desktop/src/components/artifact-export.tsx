/** 报表产物**在「入口」那一层**的词表：导出菜单有哪几项、面板收到的是哪一种 kind、
 *  「这一次要导出谁」怎么记。
 *
 *  **为什么单开一份、而不把这些留在 `ProjectPage` 里**（`docs/DOC-DECK-CANVAS-PLAN.md` §1 判据）：
 *  导出下拉有两个入口——项目树右键那颗，和预览工具条那颗——它们必须长得一样、连键都一样
 *  （`fileMenu` 那份是 `Dropdown` 的 items，工具条那份是 `PreviewToolbar` 的 props）。
 *  表留在页面里就会变成「另一个页面 import 一个页面里的模块级常量」。**这里没有页面，只有一张表。**
 *
 *  **住在 `components/` 而不是 `lib/`**：表里带 antd 图标（`React.ReactNode`），
 *  而 `lib/` 是一条不引 antd 的边界（见 `lib/` 下各模块的 import）。同 `FileKindIcon` 那一类。
 *
 *  ── 从三张表收到一张（2026-10-09）──
 *
 *  这里原来有**三份词表**（报表 / 文档 / 演示），各写各的、各自的 `kind` 是各自那个精确的联合，
 *  `family` 那个判别位靠它把 `kind` 收窄。doc/deck 两族随「只要报表编辑器」一起删掉之后
 *  只剩这一份；**留着一族一张表这个形状**（而不是把 `REPORT_EXPORT_ITEMS` 直接摊进调用方），
 *  是因为「导出请求是产物级的、族特异的」这条设计仍然成立，哪天要恢复那两族（`8e1028a^`）
 *  把另外两张表加回来即可。
 *
 *  ⚠️ **报表原先还有一档 PPTX，2026-09-29 退役了**（用户：「报表中移除导出 pptx 功能，
 *  只在 pptw 中放这个功能，彻底解决冲突问题」）——**别照着旧文档把它接回来**。
 *  可编辑的演示稿从此只在演示那一族出，而那一族今天也已经删了。 */

import { Button, Dropdown, type MenuProps } from 'antd'
import { DownOutlined, AppstoreOutlined, FileImageOutlined, FilePdfOutlined, FileTextOutlined } from '@ant-design/icons'
import { RAIL_ACTION_ICON } from './DesignerChrome'
import { EXPORT_KEY_PREFIX, type ReportExportKind } from '../lib/report-actions'

/** 面板这一层收到的 kind = **报表那一族的词表**。
 *
 *  ⚠️ 2026-10-09：原来这里是**三份族词表的并集**（`ReportExportKind | DocExportKind |
 *  DeckExportKind`）。doc/deck 两族已删（用户口径「只要报表编辑器」），所以并集退化成一份。
 *  那段「三份词表两两不相交、分派由调用方按 `ArtifactExportTarget.family` 做」的设计说明
 *  仍然成立，只是现在只剩一族、`family` 那一位恒为 `'report'`。 */
export type ArtifactExportKind = ReportExportKind

export interface ArtifactExportItem<K extends string> {
  kind: K
  /** 文案的键。**不在这里写中文**——屏上的字来自语言包（memory `i18n-runtime-sync`）。 */
  labelKey: string
  icon: React.ReactNode
}

/** AI 报表产物的**三样**导出格式（文案与聊天卡上原来那几颗按钮同源，见 lib/report-actions.ts）。
 *  **没有第四样 PPTX**：那一档 2026-09-29 退役（用户：「报表中移除导出 pptx 功能，只在 pptw
 *  中放这个功能，彻底解决冲突问题」），可编辑的演示稿从此只在演示那一族出。退役的面、判据与
 *  已知损失见 `docs/DECK-PPTX-PLAN.md` §3 A 块——**别照着旧文档把它接回来**。 */
export const REPORT_EXPORT_ITEMS: readonly ArtifactExportItem<ReportExportKind>[] = [
  { kind: 'html', labelKey: 'ai.report.exportHtml', icon: <FileTextOutlined /> },
  { kind: 'png', labelKey: 'ai.report.exportPng', icon: <FileImageOutlined /> },
  { kind: 'pdf', labelKey: 'ai.report.exportPdf', icon: <FilePdfOutlined /> },
  // 2026-10-18：把所有页的卡片各导成一张 PNG（用户：「方便用户在其它地方使用」）
  { kind: 'cards', labelKey: 'ai.report.exportCards', icon: <AppstoreOutlined /> },
]

/** 「这一次要导出谁」。**族与 kind 绑在同一个对象里**：下面每一处分派都靠
 *  `family === 'report'` 把 `kind` 窄化回那一族的词表——两个字段分开存（比如 React state 里
 *  存 `family` 与 `kind` 两个字符串）就窄化不回来，只剩断言这一条路。
 *
 *  ⚠️ 2026-10-09：另外两族的两个分支（`doc` / `deck`）随族一起删了，这一位现在恒为 `'report'`。
 *  留着这个字段而不直接写死，是因为**调用方那一侧的形状不想跟着族数变**——哪天要恢复
 *  文档/演示，把两个分支加回来即可（`8e1028a^`）。
 *
 *  `run` 不在这里：项目树那颗要知道导的是哪一份（多份产物共用一个面板），预览面板那颗
 *  手上本来就只有当前文件那一份。 */
export type ArtifactExportTarget = { family: 'report'; kind: ReportExportKind }

/** 一条菜单项。**是 `type` 而不是 `interface`**，不是风格问题：antd 那一侧
 *  `MenuItemType` 继承了一个模板字面量的索引签名（`data-${string}`），而 TS 只给
 *  **对象字面量类型**隐式索引签名、不给 `interface` 声明——写成 `interface` 就会在
 *  「把它塞进 `Dropdown` 的 `items`」那一步报「缺 `children`」（它其实是在抱怨
 *  `SubMenuType` 那一支，真正的原因是这个）。 */
export type ArtifactExportMenuItem = {
  key: string
  label: string
  icon: React.ReactNode
  onClick?: () => void
}

/** 把一张导出项表做成菜单项。**族中立**（写不出族名）：它只认每项自己的 `kind` / `labelKey` /
 *  `icon`，与一个「选中了哪一种」的回调。
 *
 *  `onPick` 可选：那一份要就地绑上「导出这一族」（它每项一个 `onClick`），另一份不要
 *  （它整张表交给壳子，由那一栏统一发一个 `onExport(key)`——
 *  antd 的菜单项 `onClick` 与菜单级 `onClick` 会**各响一次**，两边都挂就等于导两遍）。
 *
 *  key 取 `export-<kind>`（前缀见 `EXPORT_KEY_PREFIX`）。**不带族名**。
 *
 *  🔴 **前缀与它的反面（`reportExportKindOfKey`）都住在 `lib/report-actions.ts`**，这里只用、
 *  不定义。2026-10-14 出过一次：解码那一侧当年**从来没写出来**（`EXPORT_KEY_PREFIX` 在全仓
 *  一个消费者都没有，注释里那句「解码那一侧也要用它」是句空头支票），于是右栏那颗「导出 ⌄」
 *  把 antd 发回来的 key 原样当 kind 传下去，「导出长图」和「导出 HTML」吐出来的**都是 PDF**。
 *  放在 `lib/` 里是为了让解码那半截能被单测钉住 —— 组件里的函数只能在 spec 里扫源码。
 *  「这张表里的 kind」与「`lib` 那份 `REPORT_EXPORT_KINDS`」对不对得上，由
 *  `artifact-export.spec.ts` 两处对着钉（表在这儿、判据在那儿，谁也不许私自多一种）。 */
export function exportMenuItems<K extends string>(
  items: readonly ArtifactExportItem<K>[],
  t: (key: string) => string,
  onPick?: (kind: K) => void,
): ArtifactExportMenuItem[] {
  return items.map((it) => ({
    key: `${EXPORT_KEY_PREFIX}${it.kind}`,
    label: t(it.labelKey),
    icon: it.icon,
    onClick: onPick ? () => onPick(it.kind) : undefined,
  }))
}

/** **两根右栏头部那颗「导出 ⌄」**（报表设计器 / iCook 画布设计器）共用的**一颗**。
 *
 *  🔴 单开一份的理由是**用户报过一次「两边不一样」**（2026-10-11：「ick 中的导出下拉要和 irt 中的
 *  导出下拉同样式」）—— 同一样东西两处各画一遍必然漂，而漂出来的那一半**在屏幕上不报错**。
 *  这里只有「一颗带文案的小按钮 ＋ 一张菜单」这点壳子，**认不出族**：菜单项由调用方给
 *  （各族能导出的东西不同），点了把 key 原样发回去。
 *
 *  🔴 **`placement="bottomRight"` 不是口味，是这颗按钮非它不可**（真机量的，两边都不报错）：
 *  antd 的浮层挂在**一个零宽容器**里做绝对定位，「可用宽度」＝ 容器宽 − 左偏移。
 *  **左锚定（默认的 `bottomLeft`）时那个数是负的** ⇒ 盒子的收缩宽度掉到 **min-content**
 *  （最长的一段不可断的字）⇒ 剩下的话全靠折行塞进去。右锚定用的是 `right`，那个容器宽 0 反而
 *  把它算成「离容器左缘还有多远」，宽度就是自然的了。同一张 `.ick` 菜单实测：
 *
 *  | 锚定 | 尺寸 | 菜单项 | 「导出 PNG（当前页）」 |
 *  |---|---|---|---|
 *  | 左（默认） | **68 × 453** | 每一项 60 宽 | 折成三行 |
 *  | 右 | **184 × 233** | 每一项 176 × 36 | 一行 |
 *
 *  ⚠️ 上表两份读数都是**加了图标之后**的（这一轮同时给 `.ick` 那份补了图标，
 *  所以「右」那一列比只有文字的报表那份（**122 × 116**）宽 —— 两者不是同一张菜单，别对错）。
 *
 *  ⚠️ **文案里带空格、或者是一长串中文**（「导出 PDF」「报表名 {报表名}」）才看得出来；
 *  短词菜单（「复制」「重命名」）的 min-content 正好等于 max-content，坏在暗处。
 *  ⚠️ 菜单项**自己带 `onClick` 时不要再传 `onPick`** —— antd 的菜单级 `onClick` 与项级
 *  `onClick` 会**各响一次**（`exportMenuItems` 那段注释里写过同一句话），两边都挂就是导两遍。 */
export function RailExportMenu({
  items,
  onPick,
  label,
  busy,
}: {
  items: MenuProps['items']
  onPick: (key: string) => void
  /** 按钮上那句话。**各族自己的语言包键**（都念「导出」，但键不同），不在这里写中文。 */
  label: React.ReactNode
  /** 导出进行中：按钮转圈且点不动（iCook 那一支要 —— 导全部页要栅格化 N 张；报表那一支不传）。 */
  busy?: boolean
}) {
  return (
    <Dropdown
      trigger={['click']}
      placement="bottomRight"
      menu={{ items, onClick: ({ key }) => onPick(key) }}
    >
      <Button size="small" loading={busy}>
        {label}
        <DownOutlined style={{ fontSize: RAIL_ACTION_ICON }} />
      </Button>
    </Dropdown>
  )
}
