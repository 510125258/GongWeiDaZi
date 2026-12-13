/** i 族画布的**编辑态**：一张纸 + 可选中/可拖动/可改尺寸的元素。
 *
 *  ## 三条定死的事
 *
 *  1. **元素本体用 `elementHtml` 渲染**（`dangerouslySetInnerHTML`）—— 与落盘那份 HTML
 *     **同一份渲染代码**。编辑态另写一套 JSX 的话，「画布上看到的」与「存下去的样子」
 *     迟早会分家（老族那套四个渲面各写各的，就是这么漂的）。
 *  2. **选中框与把手是独立的覆盖层**，不包住元素本体 —— 包住的话拖动/命中都要跟元素自己的
 *     `position:absolute` 打架。
 *  3. **一切坐标是文档坐标**（纸面 px @96dpi）。屏幕坐标只在指针事件进来的那一瞬换算
 *     （除以 `zoom`），进去以后全是文档坐标 —— 缩放与拖动就不会互相污染。
 *
 *  ## 事件怎么接
 *
 *  就一个 `pointerdown` 挂在纸面上，靠 `closest('[data-handle]')` / `closest('[data-el-id]')`
 *  分流。**不给每个元素挂监听**：元素本体是 innerHTML 出来的，React 管不到它们；
 *  靠 data 属性分流既省事又不会因为重渲染丢监听。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { I_CANVAS_EL_SPECS, I_CANVAS_FONT_PX, ROTATABLE_KINDS, type ICanvasAlign, type ICanvasCell, type ICanvasDocModel, type ICanvasEl, type ICanvasTableEl, type ICanvasTextEl } from '../lib/i-canvas-model';
import { columnsOf } from '../lib/i-canvas-geometry';
import { contentGeometryOf, hfBoxesHtml, hfPageBoxes, pageBgHtml } from '../lib/i-canvas-hf';
import { byZ, elementHtml, paintZ } from '../lib/i-canvas-html';
import { CANVAS_EL_CSS } from '../lib/ocr-html';
import { lockCornerBox, snapCorner, snapMove, snapResize, type ISnapBox, type ISnapGuide, type ISnapMove } from '../lib/i-canvas-snap';
import { onScrollbar } from '../lib/scrollbar-hit';
import { isTyping } from '../lib/typing-guard';
// 点边儿（屏幕坐标）：表格填满内容时，「外框」是选中整张表的入口（见那个文件的头注释）。
import { onRectEdge } from '../lib/i-canvas-hit';
import { tr } from '../lib/error';
// 八颗把手的**长相**：与报表设计器（`.irt`）共用那一份（用户口径 2026-10-12 第九十五轮
// 「ick/irt 组件选中都要显示 8 节点，而且要实心的，样式统一起来」）。落点仍在这里算 ——
// 那半边的说法两边不同，见 `SelectionChrome` 文件头。
import { HANDLE_SIZE, HANDLE_STYLE } from './SelectionChrome';
import { findEl, moveIntoCell, moveOutOfCell, pasteEls, removeEls, setupOfPage, updateEl } from '../lib/i-canvas-doc';
import { flowInsertTarget, reorderPageAt, reorderPageFromGeometry, type IFlowInsertSlot } from '../lib/i-canvas-columns';
// 文字链（第八十七轮）：拖把手连通 / 拖到别处断开。**改链一律走这三个纯函数**（收口在那边）。
import { cutAt, linkCheck, linkNext, linkNodesOn, portNosOf, type ICanvasLinkRefusal } from '../lib/i-canvas-chain';
// 深度摊平（第一百二十轮）：链那一套要**看全整棵树** —— 表格格子里的字也是链上的一员
// （用户口径 2026-10-13「表格中的文本不要特殊处理，要和其它地方的一样」）。
import { deepElsOf } from '../lib/i-canvas-tree';
import { plainOf, richToSource } from '../lib/i-canvas-rich';
import {
  type ICanvasCellRange,
  type ICanvasFramePatch,
  baseRowHeightsOf,
  cellAlignOf,
  cellAtPoint,
  cellContentOffset,
  collapsedColWidths,
  colWidthsOfRow,
  // ⚠️ 起个别名：这个组件里 `colsOf` 已经是「**页**的栏数」（见下面那个 `useCallback`），
  //    表格的列数是另一个东西 —— 同名会把后者遮掉，而 TS 只在实参类型上报一句看不懂的错。
  barPieces,
  colsOf as tableColsOf,
  drawnEdgesOf,
  frameResizeFloor,
  frameResizePatch,
  normRanges,
  perRowWidthsOf,
  rangeHas,
  rowHeightPatch,
  rowHeightsOf,
  rowsOf,
  selectionBoxOf,
  tableBoxes,
  toggleCellRange,
} from '../lib/i-canvas-table';
// **旋转那一套是通用几何**（用户口径 2026-10-13 第一百零八轮「删除表格旋转；让文字支持旋转」）：
// 第一百零七轮它还长在 `i-canvas-table.ts` 里，第一百零八轮整节搬成 `i-canvas-rotate.ts`，
// 第一百零九轮「实施表格旋转」把表格接回来（那一轮顺手**换掉了 Word 那支的写法**，见
// `canvas_docx.py`）。用它的今天有**文字 / 图片 / 表格**三档（`ROTATABLE_KINDS`）。
import { composeSpins, elAngleOf, foldVec, rotAbout, rotAabbOf, rotAnchorShift, spinStyleOf, type ICanvasSpinLink } from '../lib/i-canvas-rotate';
import type { ICanvasCellSel, ICanvasTextSel } from '../lib/use-i-canvas-doc';
// 就地改字：**一条路**（TipTap），纯文字与带公式同一份 —— 见那个文件头
import { CanvasRichField } from './CanvasRichField';
// 🔴 **收笔那一刻要从「活着的那个编辑器」里把字读回来**（用户口径 2026-10-13 第一百一十五轮
//    「文字组件：输入中文，失去焦点后文本框整体消失了」）—— 就这一根线，右栏下命令走的是
//    同一个单例（`lib/i-canvas-rich-tools.ts`，见 `closeText` 里那一段）。
import { richEditor } from '../lib/i-canvas-rich-tools';

/** 八个把手。`x/y` 是它在框上的方向（-1 起 / 0 中 / 1 止）。 */
const HANDLES: { id: string; x: -1 | 0 | 1; y: -1 | 0 | 1; cursor: string }[] = [
  { id: 'nw', x: -1, y: -1, cursor: 'nwse-resize' },
  { id: 'n', x: 0, y: -1, cursor: 'ns-resize' },
  { id: 'ne', x: 1, y: -1, cursor: 'nesw-resize' },
  { id: 'e', x: 1, y: 0, cursor: 'ew-resize' },
  { id: 'se', x: 1, y: 1, cursor: 'nwse-resize' },
  { id: 's', x: 0, y: 1, cursor: 'ns-resize' },
  { id: 'sw', x: -1, y: 1, cursor: 'nesw-resize' },
  { id: 'w', x: -1, y: 0, cursor: 'ew-resize' },
];

/** 拖连通把手时那句**拖动指引**（还没指到任何落点时挂在指针旁边的那句话）。
 *  🔴 它只说**两件**事：拖到文字上＝连通、拖到空白处＝断开 —— 别的落点（图片 / 表格 /
 *  接不上的文字 / 原地）**什么都不做**，所以一个字都不许往里加（第八十七轮走查 ⑩）。 */
const linkTip = (): string =>
  tr('icanvas.editor.linkHint', { defaultValue: '拖到另一件文字上：连通 · 拖到空白处：断开' });

/** **拖左中那颗「入」点**时的那句指引（用户口径 2026-10-12 本轮：「出入两个都能拖到空白区
 *  移除连通」＋「让那一件流进我（对称）」）。
 *  🔴 **两句必须分开说**：拖「出」点＝**这一件的字流出去**，拖「入」点＝**那一件的字流进来** ——
 *  方向是反的。共用一句「连通」的话，用户松手前根本不知道自己连的是哪个方向
 *  （而这一下是**有向**的，连反了要再拖一次才回得来）。 */
const linkTipIn = (): string =>
  tr('icanvas.editor.flowInHint', { defaultValue: '拖到另一件文字上：它的字流进这里 · 拖到空白处：断开' });

/** **拖件 / 拖连通点贴到视口上/下沿时的「连续滚动」三把尺子**（用户口径 2026-10-12 第一百轮
 *  「拖拽移动元件虽然能够换页了，但如果页面没有显示完整 无法拖到想要的位置」；第一百零三轮
 *  「文字组件 连接节点也改成连续滚动，和拖动元件同理」—— 两档从此**共用这一套**）。
 *  · `EDGE_SCROLL` ＝ 指针进上/下沿多少像素算「想往那边走」；
 *  · `EDGE_MIN` / `EDGE_MAX` ＝ 每帧滚几像素 —— 刚进带 ≡ `EDGE_MIN`，贴到边（或出了视口）≡ `EDGE_MAX`
 *    （`EDGE_MAX` 26 ＋ 60fps ≈ 1.5 屏/秒）。
 *  🔴 **为什么是「连续」而不是整页翻一屏**：页面比视口高时（100% 下的 A4 恒如此）整页跳会
 *  **跳过页内下半截的所有位置** —— 而用户要的落点恰恰在那儿。页与页在 `.ice-viewport` 里
 *  是竖着排的，连续滚过去**跨页自然接上**，不需要另立一条「换页」。
 *  🔴 **连通（`link`）也走这一条**（第一百零三轮）：它从前是个「一次一页」的翻屏器
 *  （进带 48px、每 380ms 翻一页，那一套随本轮一并删掉了）。病根与移动那一档**同一个**：
 *  一页一跳够不着页内任意一个点，而连通的落点恰恰是**另一页上的某一件** —— 比「快」更需要「准」。
 *  两档的差别只剩「滚完重算什么」：移动 ⇒ 吸附/落格/幽灵盒（`applyMoveAt`），
 *  连通 ⇒ 指针底下那一件的命中与那根链（`applyLinkHover`）。
 *  ⚠️ **三个常量是 `export` 的**（2026-10-15）：报表画布那一趟贴边连续滚**共用同一组数**
 *  （`ReportDesigner` import 它仨）。**只加 export、值一个字没动** —— `i-canvas-chain.spec.ts`
 *  拿 `toContain('const EDGE_SCROLL = 48;')` 这类逐字断言钉着它们，**搬家会让那些断言变红**
 *  （见记忆里那条「常量只能 export 不能搬家」）。两边的差别只在「滚完重算什么」：
 *  ick 那边是幽灵盒 / 命中，报表那边是格位移。 */
export const EDGE_SCROLL = 48;
export const EDGE_MIN = 2;
export const EDGE_MAX = 26;

/** 连通落点「接不上」时那句话里的**件名**（不是文字件时用）。
 *  拖动中用户只看得到指针旁边这一句 ⇒ 说「这一件不能作为落点」等于没说。
 *  ⚠️ 词从 `I_CANVAS_EL_SPECS`（＝元素库磁贴上的那一份）现取，**不另写一张中文表**：
 *  两处各写一份的话，改名时必漏一处。这个文件整体不接 i18n（画布覆盖层的字全是字面量），
 *  所以走 `fallback` 那一栏 —— 与元素库同词，只是不翻。 */
const kindNoun = (kind: string | undefined): string =>
  (kind && I_CANVAS_EL_SPECS[kind as keyof typeof I_CANVAS_EL_SPECS]?.fallback) ||
  tr('icanvas.editor.thisItem', { defaultValue: '这一件' });

interface Props {
  model: ICanvasDocModel;
  /** 当前编辑第几页 */
  page: number;
  selected: string[];
  onSelect: (ids: string[]) => void;
  /** **表格里选中的那一格**（右栏那几张卡、元素库的落点都认它）。
   *  ⚠️ 与 `selected` 是**两份**：格子没有 id，只能这样表示（见 `ICanvasCellSel`）。
   *  画布上点一格、拖一件进格、右栏那张小网格写的是**同一份** —— 三个入口一份真相。 */
  cellSel: ICanvasCellSel | null;
  onCellSel: (sel: ICanvasCellSel | null) => void;
  /** 改动。`merge` = 这是连续操作里的一帧（拖动中），撤销栈据此把它并成一步 */
  onEdit: (next: ICanvasDocModel, opts?: { merge?: boolean; hug?: boolean; split?: boolean; editing?: string }) => void;
  /** 画布缩放（工具条那条）。**只影响显示**，文档坐标一律按 100% 算 */
  zoom?: number;
  /** 文件名（页眉页脚里的 `{title}` 用）—— 不给就留空 */
  title?: string;
  /** 当前页变了（点了另一张纸）—— 插入落点看它 */
  onPage?: (p: number) => void;
  /** 撤销 / 重做。**拖动是连续操作，没有撤销没人敢拖** —— 所以它不是可选项 */
  onUndo: () => void;
  onRedo: () => void;
  /** 就地改字时选中的那一段报给外面（右栏那颗「拆分成单独的框」要用） */
  onTextSel: (sel: ICanvasTextSel | null) => void;
}

/** 祖先链的一环：**哪一张表**、**是哪一格**，以及**那一格的内容区在纸上的绝对原点**（见 `chainOf`）。
 *  ⚠️ `cell` 也要带（2026-10-11 加的）：就地改字框的「水平对齐」是**格子那一份说了算**
 *  （见 `editAlignOf`），只有表没有格的话那一句就断在半路。 */
type Ancestor = { el: ICanvasEl; cell: ICanvasCell; dx: number; dy: number };

/** **布局网格的一条虚线参考线**（纸面坐标，左上角 + 宽高）—— 一格格子一条。 */
/** 一格虚线尺子。`sides` = 四条边的 `border-style`（CSS 简写次序：上 右 下 左）——
 *  用户口径 2026-10-11：「有框线的边不画虚线」⇒ 那条边**已经有真线**的地方让位成 `none`。
 *  🔴 `of` = **这一格属于哪张表**（`elementHtml` 出来的本体带着 `data-el-id`，可这几条虚线是
 *  编辑器自己画的覆盖层，DOM 上原本只有一个 React `key`）—— 拖动一张表时**跟着走**要靠它
 *  （见 `ghostStart`），少了它那几层尺子会留在原地。 */
type GridGuide = {
  key: string;
  of: string;
  x: number;
  y: number;
  w: number;
  h: number;
  sides: string;
  /** 这一格所属的表**转过**时，这条虚线自己也要转（它画在平铺层里，继承不到表那个
   *  `transform`）—— 见 `spinOf`。没转过 ⇒ `undefined`（一个字节都不多写）。 */
  spin?: React.CSSProperties;
};

/** 拖列宽时两边各留多少 px。**不能是 0**：拖到 0 宽那一列就再也回不来了
 *  （把手被压成 0 宽，鼠标按不中它）。与 `TABLE_MIN_ROW_H` 同一个量级。 */
const TABLE_MIN_COL = 24;

/** 拖列分界线时**吸回**那条线**的距离（文档像素 ＝ 100% 缩放下的屏幕像素）。
 *
 *  用户口径 2026-10-11：「选中单元格移动边框后，行间的边框就分离了，能否再次拖回来达到很近的
 *  距离能重新合成一根？」—— 选中格子拖边框改的是**那一行**的列宽（`colWByRow`），于是在行与行
 *  的交界处那条竖线**错成两段**。把它拖回邻居那一行所在的位置附近（这个距离以内）就吸回去：
 *  两段 `x` 一相等，热条当场并成一根（`colHands` 里那句 `xAt` 相等就并）、格线也并成一条。
 *  ⚠️ 4 px 是「很近」——比它远还是按手拖到哪儿算哪儿（不然会**抢手**：想微调的那点余地全被吃掉）。 */
const TABLE_SNAP_COL = 4;

/** 指针此刻压着**哪张表**（没有 ⇒ `''`）—— 划过一张表就把它的分界线把手显出来。
 *
 *  用户口径 2026-10-11：「如果没有选中任何单元格也要支持直接移动边框，这样就是整体的」。
 *  真机上量过（第七十八轮探针）：点表格**一定会**选中一格（`pickCellAt`），所以
 *  「表被选中、但没选格」这个状态从前**根本到不了**，而没选中任何东西时那根线一根都不画 ——
 *  「没选格 ⇒ 整表一起动」这条口径写在代码里，用户却永远走不进去。这一条补的就是那个入口。
 *
 *  ⚠️ 覆盖层（分界线把手 `.ice-colhand`/`.ice-rowhand`、尺子 `.ice-grid`）**压在表格上面**：
 *     只认 `[data-el-kind="table"]` 的话，指针一进把手就落了空 ⇒ 把手冒出来又收回去，
 *     和指针打成一团（每帧一次，屏幕上只表现为「线在闪」）。它们的 `data-of` 里那串 id
 *     就是「这一层属于哪张表」，一并认。
 *  ⚠️ 取**最内层**那张（`data-of` 是空格分隔的一路祖先 id）：嵌套的表里要的是里面那张 ——
 *     与画布别处（`.ice-grid` 的 `of`、落点框）同一个口径。 */
function tableUnderPointer(target: EventTarget | null): string {
  const node = (target as HTMLElement | null)?.closest?.('[data-el-kind="table"], [data-of]') as HTMLElement | null;
  if (!node) return '';
  if (node.dataset.elKind === 'table') return node.dataset.elId || '';
  const ids = (node.dataset.of || '').split(' ').filter(Boolean);
  return ids[ids.length - 1] || '';
}

/** 🔴 **复制/粘贴的剪贴板**（用户口径 2026-10-16：「ick 也要实现复制/粘贴」）。
 *
 *  ⚠️ **住在模块级，不住组件里**（真机反馈 2026-10-16：「跨页无法粘贴」）—— 住在组件里的话，
 *  换页时编辑器**重挂**，剪贴板跟着清空 ⇒ 复制完翻一页再粘贴，什么都没有。
 *  住模块级之后换页、甚至换文件都还在；存的是**深拷贝**的那几件（见 `Ctrl+C` 那一支），
 *  所以源件随后被改或删都不影响粘出来的那一份。不落系统剪贴板（不用求 Tauri 剪贴板插件）。 */
let clipBoard: ICanvasEl[] = [];
export function ICanvasEditor({ model, page, selected, onSelect, cellSel, onCellSel, onEdit, onPage, zoom = 1, title, onUndo, onRedo, onTextSel }: Props) {

  /** **按页取几何**（每页可以有自己的设置，默认跟随上一页）—— 纸面/版心/栏都从这儿来 */
  /** ⚠️ 用 **让过位** 的那份（`contentGeometryOf`）：版心虚线框、栏参考线、吸附的边界
   *  三处都从这儿取 —— 页眉页脚占了地方，正文那块就该小一圈，三处必须同一个数。 */
  const geoOf = useCallback((p: number) => contentGeometryOf(model, p), [model]);
  /** 栏几何（没开纵排就是 null —— 关着纵排时栏一点都不生效，参考线也就不该画） */
  /** **按页取栏几何**（每页可以有自己的栏数/栏间距/流向，默认跟随上一页）—— 栏参考线用它 */
  const colsOf = useCallback(
    (p: number) => (setupOfPage(model, p).flow ? columnsOf(setupOfPage(model, p), p) : null),
    [model],
  );
  /** 一共几页（连着画：**每一页都在 DOM 里**，超出去的内容才看得见） */
  const pages = Math.max(1, model.pages);
  /** 换行符：模板里要用（写在变量里，免得字面量里的反斜杠到处惹事） */
  const NL = String.fromCharCode(10);
  const [guides, setGuides] = useState<ISnapGuide[]>([]);
  /** 这一批线**锚在哪一页**（页内坐标要靠它换算成文档坐标，见 `guidePage`）。
   *  `null` ＝ 按老规矩（被选中的那一件自己在模型里那一页）。 */
  const [guideOn, setGuideOn] = useState<number | null>(null);
  /** 上一次画出去的参考线签名（`v240` / `h133` 用 `|` 连起来，**末尾带上页码**）。 */
  const guideKeyRef = useRef('');
  /** **画吸附参考线**（`pointermove` 里每帧算，但不一定每帧都变）。
   *
   *  🔴 参考线数组每帧都是**新的** ⇒ 直接 `setGuides` 的话每帧一次 `setState` ⇒ 右栏那几张卡
   *  （`IConfigPanel` / `CanvasWorkbench` / `FilePreviewPanel`，**都没有 `React.memo`**）
   *  跟着逐帧重渲染 —— 拖动卡顿的另一半就在这儿。算出来的线没动就一个字节都不写。
   *  （吸附本来就是**一段一段**的：指针在同一段里挪，线是不会变的。）
   *  ⚠️ 页码**也算进签名**：跨页拖动时「同一根线」会连着出现在两张纸上，
   *  只按 `v/h + at` 去重的话第二次换页会被吞掉（线的位置一样、要画的那张纸变了）。 */
  const showGuides = useCallback((g: ISnapGuide[], on?: number) => {
    const key = g.map((x) => `${x.v ? 'v' : 'h'}${Math.round(x.at)}`).join('|') + '#' + (g.length ? (on ?? '') : '');
    if (key === guideKeyRef.current) return;
    guideKeyRef.current = key;
    setGuides(g);
    setGuideOn(g.length ? (on ?? null) : null);
  }, []);
  const [editing, setEditing] = useState<string | null>(null);
  /** 正在拖什么（`''` = 没在拖）。**既给光标用，也给外部观察**（`data-ice-drag`）——
   *  拖动是连续操作，出了问题只有「它到底有没有开始」这一个问题是必须先回答的。 */
  const [dragging, setDragging] = useState<'' | 'move' | 'resize' | 'pan' | 'link'>('');
  /** **拖连通把手的现场**：高亮哪一件、这一下算不算数、以及屏幕顶端那句提示。
   *  ⚠️ **权威那一份在 `linkTo` 这个 ref 里**：`endDrag` 是个 `useCallback`，读 state 会晚一帧，
   *  而「松手那一刻底下是哪一件」必须当帧。state 只为渲染（两边只在**变了**的时候同步一次）。
   *  ⚠️ **接不上的那几档也要高亮**（`ok: false`）：用户得看见自己指到了哪一件，
   *  提示那句说的才是人话 —— 不然「拖到这儿没反应」比「不能连」更难查。 */
  const [linkUI, setLinkUI] = useState<{ id: string | null; ok: boolean; hint: string } | null>(null);
  /** 松手那一刻**要做什么**（权威，见上）。三档分得开是有原因的：
   *  · `'cut'`（落在空白处 / 别的种类的件上）⇒ **断开**；
   *  · `'link'`（落在另一件文字上且校验通过）⇒ **连通**（格里的字也算，见 `anyElUnderPointer`）；
   *  · `'none'`（指着一件**接不上**的文字：它已经有上一条、或者会绕成圈）⇒ **什么都不做** ——
   *    这一档绝不能并进 `'cut'`：用户明明指着 B 说「连过去」，结果是**把 A 断开**，太伤。 */
  const linkTo = useRef<{ kind: 'link' | 'cut' | 'none'; id?: string }>({ kind: 'none' });
  /** 上一次**同步给 state 的那个读数**（`id|ok`）。逐帧 `setState` ＝ 逐帧整页重画。 */
  const linkKey = useRef('');

  /** **贴边连续滚动**那一趟里「指针当下在哪」的**屏幕坐标**（按下时置上、每一帧 `pointermove`
   *  刷新，松手置 `null`）。为什么得存下来：那一趟跑的是 `requestAnimationFrame`，而指针**贴住
   *  边缘不动时一个 `pointermove` 都不会再来** —— 事件驱动的滚法会滚一帧就停在那儿。
   *  🔴 **`move` 与 `link` 两档都写它**（第一百零三轮起连通也走连续滚动，见 `EDGE_SCROLL`；
   *  `resize` 没有位移、空格平移另有一套）。滚完那一趟**按它重算**（指针没动、内容从指针底下
   *  滚过去了）：移动 ⇒ `moveAtRef`，连通 ⇒ `linkHoverRef`。 */
  const edgeAt = useRef<{ x: number; y: number } | null>(null);

  /** **按住空格 = 抓手**（用户口径 2026-10-08：「按住 space 键可以移动画布」）——
   *  与 PS/Figma 同一个手势：按住空格指针变抓手，拖哪儿画布跟着走（滚的是 `.ice-viewport`）。
   *
   *  ⚠️ **焦点在输入框 / 富文本里时一律不接管**：那些地方空格就是打一个空格
   *  （右栏那一格是 TipTap 的 contenteditable，更不能抢）。**按钮之类照抢** ——
   *  键盘激活按钮还有 Enter 那条路，而「随手按空格就能挪画布」是画布工具的基本手感。
   *  ⚠️ 要 `preventDefault`：空格的默认行为是「往下滚一屏」/「按一下当前那个按钮」。
   *  ⚠️ 切窗口/切标签时 `keyup` 收不到，得靠 `blur` 补一下 —— 不然回来一直是抓手松不开。 */
  const [panReady, setPanReady] = useState(false);
  /** 空格按没按着。**给 `onPointerDown` 读的是这个 ref**：那个回调在 `useCallback` 里，
   *  用 state 会让整个拖动回调跟着重建，没必要。 */
  const panReadyRef = useRef(false);
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  /** 一次拖动的现场。放在 ref 里：`pointermove` 里读它要**当帧的值**，state 会晚一帧 */
  /** 这一次拖动**有没有真的挪过东西**（点一下也会走 `endDrag`，那不该触发提交） */
  const moved = useRef(false);
  /** 拖动收尾时要用**当下**的模型（`endDrag` 不随 model 重建，闭包抓的是旧的） */
  const modelRef = useRef(model);
  modelRef.current = model;
  const drag = useRef<{
    /** 🔴 **`'link'` ＝ 拖那颗连通把手**（用户口径 2026-10-12 第八十七轮「拖一颗把手到目标件」）：
     *  它**不挪任何东西**，整场手势只有「松手时把 `src` 连到指针底下那一件」这一个后果
     *  （所以它不写 `last`／不挂幽灵／不吸附）。 */
    mode: 'move' | 'resize' | 'link';
    /** **拖的是哪一颗连接点**（只有 `'link'` 那一档有值）：`'out'` ＝ 右中那颗「出」、
     *  `'in'` ＝ 左中那颗「入」。
     *  🔴 它决定**谁连谁**：拖「出」⇒ `linkNext(本件, 目标)`（本件的字流出去）；
     *  拖「入」⇒ `linkNext(目标, 本件)`（那一件的字流进我这里）—— 校验也得跟着换边。
     *  ⚠️ **松手「断开」那一档与它无关**：两端一个动作（用户口径本轮「保持现在这套」），
     *  拖哪颗点到空白处都是 `cutAt(本件)`。 */
    dir?: 'in' | 'out';
    handle: { x: -1 | 0 | 1; y: -1 | 0 | 1 };
    start: { x: number; y: number };
    /** 参与这次拖动的元素**起始框**（多选以后要一起动）。
     *  ⚠️ `'link'` 那一档**恒只有一个**（连通的源头）—— 多选连线说不清。 */
    orig: Map<string, ISnapBox>;
    /** 🔴 **拖角**那一趟的比例基准（表格＝「画出来那一帧」；别的件＝`orig` 里那一份）。
     *  **按下那一刻就冻住**，不是每帧现算 —— 见 `pointerdown` 那一段（现算＝越拖越飞）。 */
    base?: ISnapBox;
    /** **最后一帧吸附之后的位移**（只有 `move` 支会写）。
     *  🔴 拖动全程不提交模型（`ghostMove` 只写 CSS 变量）⇒ 位置只活在这个数里，
     *  松手时靠它拼出要提交的那一份 —— 少写这一笔的症状是「**拖完一松手弹回原位**」。 */
    last?: { fx: number; fy: number };
    /** **跨页拖动**（用户口径 2026-10-12 第八十七轮「跨页自动换页」）要的两笔：
     *  · `page` = 按下那一刻这一件在哪一页；
     *  · `grab` = 指针相对它左上角的偏移（页内坐标）。
     *  ⇒ 松手时指针落到**另一页**的纸上，就按 `grab` 把坐标换算到那一页的页内坐标
     *  （`x = 指针页内 x - grab.ox`）—— **不能拿 `last`**：那是**页内**位移，还叠过本页的
     *  吸附线，跨页拿来用会整体偏一截（偏的量正是两张纸的相对位置）。
     *  ⚠️ `grab` **只有 `mode: 'move'` 会写**；`page` 多一个写点：`'link'` 那档也写它
     *  （「源件在哪一页」，见按下那一支）—— 那儿没有跨页落点这回事。 */
    page?: number;
    grab?: { ox: number; oy: number };
    /** 拖动中指针落在**哪一页的哪个位置**（每帧刷新，只有单选时非空）。
     *  `endDrag` 收不到事件时拿它兜底（窗口那条 `pointerup` 监听曾经是不传事件的）。 */
    dropPt?: { page: number; x: number; y: number } | null;
    /** 🔴 **跨页那一趟**吸附把件从「指针底下的位置」拽开了多少（页内坐标；不跨页恒 `null`）。
     *  上面 `grab` 那段说了跨页落点**不许拿 `last`**（那是源页坐标系的位移）—— 于是它改成
     *  「按 `pt − grab` 重算」，可那样就**把吸附丢了**：屏幕上明明粘在乙的上沿，松手却落在
     *  指针底下（差最多 `SNAP_PX`）。这一笔就是补给它的（用户口径 2026-10-12 第一百零二轮
     *  「拖动到其它页面不松手依然没有水平吸附线」）。
     *  ⚠️ 量的基准是**目标页**里那个 `movedBox`，与 `endDrag` 重算时用的框是同一个。 */
    snapAdj?: { x: number; y: number } | null;
    /** **被拖那一件的旋转角**（能转的见 `ROTATABLE_KINDS`；只有单选时非 0）。
     *  用途只有一个：吸附时喂给 `snapMove` 的框换成它的**外接框**（AABB）——
     *  纸面上那些候选线是按没转过的框算的，拿斜着的件去贴它们，屏幕上会「差半个身位粘住」。
     *  ⚠️ 折**在按下那一刻**（拖动全程不提交模型 ⇒ 角度本来也不会变）。
     *  ⚠️ 多选时恒 `0`：几件各自的角度不同，一个 AABB 说不清（与「多选一起进一格说不清」同一条）。 */
    ang?: number;
    /** 🔴 **外面套着的那几张表转了多少**（度；第一百一十轮）。
     *
     *  用途只有一个：**把纸面位移折进件自己的坐标系**（见 `foldVec`）。格子里的件住在一张
     *  转过 90° 的表的内壳里，它那颗 `translate` 是在**表自己的坐标系**里量的 ——
     *  不折 ⇒ 指针往右、件往下（实测 `Δ=(+4.5,+40.0)`）。
     *  ⚠️ 取**主选那一件**的（`d.orig` 里第一个）：吸附那一趟是它领着走的，其余件跟着同一个
     *  位移（`endDrag` 提交时**逐件各折各的**，所以多选跨在不同表里也对）。
     *  ⚠️ 同样是**按下那一刻冻住**：拖动全程不提交模型，链上的角度不会变。 */
    chain?: number;
  } | null>(null);

  /** 当下的缩放。**给 `pointAt` 用**（那个函数会被几个 `useCallback` 里的闭包抓到，
   *  而那些回调在缩放变化时**不会**重建 —— 见 `pointAt` 的注释）。 */
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  /** 🔴 **拖拽开始那一帧不许 `merge`**：`pushHistory` 里 `merge` 是「只换 `present`、**从不入栈**」
   *  ⇒ 全程 merge 的话这场拖拽在撤销栈里**一步都没有**，按 Ctrl+Z 退到的是上一桩无关的事
   *  （真机走查逮到的：拖完行高按撤销，落在一个谁都没见过的状态上）。
   *  所以第一帧 `merge: false`（把拖动前那一版压进 `past`）、之后每帧 `merge: true`
   *  ⇒ **整场拖动画成一步**。列宽、行高同一处（`pushed` = 「这一场入过栈了」）。
   *  **拖列分界线**的现场。与 `drag` 分开：那条路一个元素都不动，改的是表自己的列宽
   *  （`drag.current` 为空时 `endDrag` 才认它）。
   *
   *  🔴 `cwByRow` 是**按下那一刻**逐行的列宽快照（用户口径 2026-10-11「只改选中的那一格，
   *  其它的被拉伸或被挤压」⇒ 每一行各有一份）。从前这里是一个 `cw` —— 一维变两维而已，
   *  「拿快照当锚、每帧在快照的副本上改」那条铁律一字不变。
   *  ⚠️ 快照里**只有 `rows` 那几行是像素**（拖动靠像素加减），**其余行是原样要写回的那一份**
   *  （已经是逐行的表里就是它自己的原始占比）—— 于是没被碰的行**一个字节都不动**。 */
  const colDrag = useRef<{
    id: string;
    i: number;
    startX: number;
    cwByRow: number[][];
    /** 这一次手势改**哪几行**（= 那根热条盖住的行；没选格子时就是所有行）。 */
    rows: number[];
    /** 写回哪儿：`true` = 一张**规整**的表、范围又是整表 ⇒ 走从前的 `colW`（逐字节不变、
     *  一个 `colWByRow` 都不多写）。其余情形写 `colWByRow`。 */
    whole: boolean;
    /** 这一次手势该**并回去**的那条线：**紧挨着的那一行的**这条边界相对表左上角的 x。
     *  `null` = 没有可并的（手势盖住整表 ⇒ 每一行一起动，本来就一根线）。
     *  拖到手离它 `TABLE_SNAP_COL` 以内就落在它上面 —— 见 `pointermove` 那一支。 */
    anchorX: number | null;
    /** **按下那一刻表的旋转角**（第一百零九轮表格回转时接回来的）：热条画在转过之后的表上，
     *  指针划过的屏幕位移得**折进表自己的坐标系**才是列宽的变化量（拖 90° 的表、竖着拖屏幕，
     *  改的其实是列宽）。`0` = 没转，与从前逐字节一样。 */
    ang: number;
    pushed?: boolean;
  } | null>(null);

  /** **拖行高**的现场：与列宽逐条对称（那条改 `colW`，这条改 `rowH` + `h`）。
   *  🔴 `rh` 是**按下那一刻**的行高快照（`rh` = 画出来的、`base` = 每行的内容地板），
   *  拖动全程拿它当锚 —— 拿「正在改的那份行高」当锚的话每一帧都在上一次的结果上再挪一次，
   *  手往下拖、线会自己往下跑。 */
  const rowDrag = useRef<{
    id: string;
    i: number;
    startY: number;
    rh: number[];
    base: number[];
    /** **按下那一刻表的旋转角**—— 与 `colDrag.ang` 逐条对称：转过之后的行线是斜的，
     *  屏幕上的竖直位移折进行那一轴才是行高的变化量。`0` = 没转。 */
    ang: number;
    pushed?: boolean;
  } | null>(null);

  /** 拖一件时**指针底下那一格**（松手就落进来）。`dropRef` 给 `endDrag` 读（它不随渲染重建），
   *  `dropCell` 只管画高亮。 */
  const dropRef = useRef<{ elId: string; tableId: string; r: number; c: number } | null>(null);
  /** 落点的字符串键：只在**换了一格**时才写 state（同一格里每一帧都 setState 是白重画） */
  const dropKey = useRef('');
  /** **松手这一刻指针还在不在任何一张表里**（含它原来那一格）—— `endDrag` 读它。
   *  🔴 「把件从格子里拿出来」那一支（`moveOutOfCell`）只认「**拖到表外**松手」这一种：
   *  没有它的话，在格子里挪一挪、或者轻轻一点，都会把件甩到页面上。
   *  ⚠️ 只有**单选**时才真去查（与落点同一档）；多选恒记 `true` ＝ 绝不往外拿。 */
  const overTable = useRef(true);
  const [dropCell, setDropCell] = useState<{ tableId: string; r: number; c: number } | null>(null);
  /** 拖动页面上的元件时的**插入位**：按指针算，画一条线，松手只把这件插进去。
   *  `ref` 给 `endDrag` 读（不随渲染重建），state 只负责画线。 */
  const flowSlotRef = useRef<(IFlowInsertSlot & { page: number }) | null>(null);
  const flowSlotKey = useRef('');
  const [flowSlot, setFlowSlot] = useState<(IFlowInsertSlot & { page: number }) | null>(null);

  /** **指针底下那张表**（`''` = 没压着）—— 没选中任何东西时，靠它把分界线把手显出来。
   *  见 `tableUnderPointer`：划过一张表就能直接拖它的边框（那时是**整表**一起动）。
   *  ⚠️ `ref` 与 state 成对：`pointermove` 每帧都算一次，只有**换了一张表**才 `setState`
   *     （同一张表里逐帧 set 会把那一趟整页重画全吃掉 —— 与拖动那条是同一个病）。 */
  const hoverTableRef = useRef('');
  const [hoverTableId, setHoverTableId] = useState('');

  /** **指针正压着哪一件文字**（`''` ＝ 没有）—— **连接点那一层的显隐**看它（格里的字也算）。
   *  🔴 与上面那张表**不一样**：这一笔**完全不进 React**（只改一个类名，见 `portsHover`）——
   *  连接点是每件文字都有的常驻覆盖层，为它逐帧 `setState` 等于整页重画。 */
  const hoverPortsRef = useRef('');

  const hostRef = useRef<HTMLDivElement>(null);

  /* ------------------------- 拖动中的「幽灵」 ------------------------- */

  /** 拖动中**被平移的那些节点**。收尾时把它们还原（摘掉类名、抹掉两个变量）。 */
  const ghostRef = useRef<HTMLElement[]>([]);

  /** 🔴 **住在「转过的那张表」里面的**那些被平移节点（第一百一十轮）：件本体、它身上的连接点
   *  小圆点…… —— 它们身上那颗 `translate` 是在**外面那层表自己的坐标系**里量的，
   *  所以每一帧的位移要**折一次**再写（见 `i-canvas-rotate.ts` 的 `foldVec`）。
   *
   *  🔴 **平铺覆盖层不在其中**（选中框 `.ice-sel`、表的尺子那些）：它们画在**纸面**那一层，
   *  要的正是纸面位移 —— 一起折的话框与尺子会**往垂直方向跑**（件对了、框反而错了）。
   *  ⚠️ 顶层件（绝大多数）这里恒空 ⇒ 与从前逐字节一样。 */
  const ghostInRef = useRef<{ n: HTMLElement; deg: number }[]>([]);

  /** **拖动全程不再提交模型**（用户口径 2026-10-11「拖动组件移动位置要实时反馈，当前经常
   *  拖不顺畅」）。从前 `pointermove` 每帧 `onEdit(next, {merge:true})` ⇒ `setModel` ⇒
   *  `bodyHtmlByPage`（依赖 `[model, pages, title]`）与 `gridGuidesByPage` 双双失效 ⇒
   *  **每一页的 `dangerouslySetInnerHTML` 整片重画**，外加三个没有 `React.memo` 的大面板
   *  跟着重建 —— 60 帧就是 60 趟整页重建，手感全耗在这上面。
   *
   *  现在：**每一帧只写两个 CSS 变量**（挂在 `.ice-viewport` 上，靠继承传给所有后代），
   *  被拖的节点打一个 `.ice-ghost` 类名让 `transform` 生效 —— 一个 React 组件都不重渲染。
   *  **松手那一刻**才把位置写进模型（`endDrag`），并整页重排一次（`hug`）。
   *
   *  🔴 **量纲**：`.ice-scaler` 那一层是 CSS `zoom`，**层内的 px 就是文档坐标**
   *  ⇒ 传进来的就是「指针位移 ÷ zoom」那一份（`delta()` 已经除过了），**别再乘一次**。
   *  🔴 **元素本体没有自己的 `transform`**（`i-canvas-html.ts` 里那个 `.blk` 只有 `left/top/w/h`）
   *  ⇒ 这个变量不会跟谁打架。
   *  🔴 **跟着走的不止本体**：选中框 `.ice-sel`（带 `data-el-id`，压在元素上面）
   *  以及**表的**那几层尺子 —— 格虚线（`.ice-grid`）、格选区（`.ice-cells`）、
   *  分界线把手（`.ice-colhand` / `.ice-rowhand`）。尺子画在**平铺的覆盖层**里、
   *  继承不到表节点的位移，所以它们靠 `data-of`（空格分隔的 id 串）反查。
   *  ⚠️ 打标**只认当帧选中的这几个 id**：`[data-el-id~=...]` 那样按空格切会误伤
   *  （画布上确实可能有 id 里带空格的元素）—— 这里逐个 id 各查一次。 */
  const ghostStart = useCallback((ids: string[]) => {
    const host = hostRef.current;
    if (!host) return;
    // 新手势开始：先把上一场可能残留的插入线收掉
    flowSlotRef.current = null;
    flowSlotKey.current = '';
    setFlowSlot(null);
    const found: HTMLElement[] = [];
    const inside: { n: HTMLElement; deg: number }[] = [];
    for (const id of ids) {
      // 🔴 **外面套着的那几张表转了多少**（第一百一十轮）—— 这一刻冻住：拖动全程不提交模型，
      //    角度本来也不会变。走 `modelRef.current`（这个 `useCallback` 的闭包里那份 `model`
      //    冻在第一次渲染上，见 `chainAngleOf` 的注释）。
      const deg = chainAngleOf(id, modelRef.current.elements);
      host.querySelectorAll<HTMLElement>(`[data-el-id="${id}"]`).forEach((n) => {
        n.classList.add('ice-ghost');
        found.push(n);
        // 选中框 `.ice-sel` 与尺子画在**平铺的纸面覆盖层**里 ⇒ 要的是纸面位移，不折。
        if (deg && !n.classList.contains('ice-sel')) inside.push({ n, deg });
      });
      // 表的尺子：`data-of` 是**空格分隔**的一串祖先 id，所以这边按词匹配（`~=`）
      host.querySelectorAll<HTMLElement>(`[data-of~="${id}"]`).forEach((n) => {
        n.classList.add('ice-ghost');
        found.push(n);
      });
    }
    ghostRef.current = found;
    ghostInRef.current = inside;
  }, []);

  /** 这一帧挪到哪儿（**文档坐标**的位移 —— 也就是纸面上那一份）。只写变量，不碰 React。
   *
   *  🔴 **两档写法就为了一件事**：变量的**缺省继承**给的是**纸面**位移（选中框、尺子那些
   *  平铺覆盖层要的正是它），而**套在转过的表里的件本体**要的是折进**表自己坐标系**的那一份
   *  —— 两者在转 90° 时整整差一个转置（见 `foldVec`）。所以：宿主 `.ice-viewport` 上写纸面那一份
   *  （所有后代都继承到），**件本体那几个节点**再把折过的那一份**行内**写在自己身上
   *  （行内压继承，只影响它自己与它的子树）。
   *  ⚠️ 顶层件拖动时 `ghostInRef` 恒空 ⇒ 与从前逐字节一样。 */
  const ghostMove = useCallback((dx: number, dy: number) => {
    const host = hostRef.current;
    if (!host) return;
    host.style.setProperty('--ice-ghost-x', `${dx}px`);
    host.style.setProperty('--ice-ghost-y', `${dy}px`);
    for (const it of ghostInRef.current) {
      const v = foldVec(it.deg, -1, dx, dy);
      it.n.style.setProperty('--ice-ghost-x', `${v.x}px`);
      it.n.style.setProperty('--ice-ghost-y', `${v.y}px`);
    }
  }, []);

  /** 收尾：摘类名、抹变量（**在提交模型之前**做，否则那一瞬间会看到「旧位置 + 位移」双重偏）。 */
  const ghostClear = useCallback(() => {
    for (const n of ghostRef.current) n.classList.remove('ice-ghost');
    ghostRef.current = [];
    for (const it of ghostInRef.current) {
      it.n.style.removeProperty('--ice-ghost-x');
      it.n.style.removeProperty('--ice-ghost-y');
    }
    ghostInRef.current = [];
    const host = hostRef.current;
    if (!host) return;
    host.style.removeProperty('--ice-ghost-x');
    host.style.removeProperty('--ice-ghost-y');
  }, []);

  /** 🔴 **按下那一刻补打一次标**（真机走查逮到的）：点一个**还没选中**的件就开始拖时，
   *  `pointerdown` 里那次 `ghostStart` 跑在 React 提交之前 —— 那一刻画布上**还没有**
   *  属于这一件的 `.ice-sel` 选中框（它是 `onSelect` 之后才画出来的），于是框没被打上标、
   *  **留在原地不动**，而件跟着手走：屏幕上表现为「拖一件，蓝框落在后面」。
   *  这一条等本次提交落地之后（`dragging` 变成 `'move'` 是同一个事件里的第二次提交）
   *  再查一遍 DOM，把新画出来的那一层补进来。
   *  🔴 **第八十七轮：`resize` 那一档也打这个标**（只为**层级**，不为位移）——
   *  「跨页拖动看不见」的第二半是**纸面的白底盖住件**（见 `index.css` 里 `.cel.ice-ghost` 那条）：
   *  改尺寸同样能把一件拖到**另一张纸**的范围上，那里照旧被盖住。
   *  ⚠️ 它**没有位移**：`ghostMove` 只在 `move` 支里调用，`--ice-ghost-x/y` 全程没被写过
   *     ⇒ `translate(0px, 0px)`，框一个像素都不动。
   *  ⚠️ `resize` 是**逐帧提交模型**的（与 `move` 相反）⇒ 每一帧 React 都把那一页的 HTML
   *     整片换掉、**类名跟着没了** ⇒ 这个 effect 得**看着 `model` 重打一遍**
   *     （`move` 那一档模型全程不变，打一次就够，同一条 effect 顺带管两档）。
   *  ⚠️ 重复打标无害：`classList.add` 幂等，`ghostRef` 里多几条也只是收尾时多 `remove` 几次。
   *  ⚠️ 只给**还在的**件打标：手势中途按删除键是能不能发生另说，真发生了也别去查一个不存在的 id
   *     （`findEl` 认得格子里的子件，别自己拿顶层数组当名单）。 */
  useEffect(() => {
    if (dragging !== 'move' && dragging !== 'resize') return;
    const d = drag.current;
    if (!d || (d.mode !== 'move' && d.mode !== 'resize')) return;
    const alive = [...d.orig.keys()].filter((id) => !!findEl(model, id));
    if (alive.length) ghostStart(alive);
  }, [dragging, ghostStart, model]);

  /** **拖一件的时候视图滚了 ⇒ 把那件拉回指针底下**（用户口径 2026-10-12 第九十九轮
   *  「拖动元件到其它页面不流畅」的**后半**）。
   *
   *  🔴 病根：位移是**按指针的屏幕坐标**算的（`delta()`），而**件自己住在被滚的那张纸里**
   *  —— 视图一滚 Δ，件就在屏幕上被带走 Δ，指针一个像素没动，件却从手底下**滑出去**。
   *  三种滚法都会碰上：① 贴边连续滚（那个 rAF 每帧写 `scrollTop`）；② 拖动中滚滚轮；
   *  ③ 拖滚动条。不补的话，跨页拖动的手感就是「视图一跳、件飞了」—— 正是这一轮要修的那件事。
   *
   *  🔴 **两笔一起补，一个都不能少**：
   *  · `d.start`（**下一帧**算 `delta` 的基准）—— 不补的话，指针一动，件当场跳回滚走之前的位置；
   *  · `d.last` ＋ `ghostMove`（**这一帧**的位移）—— 不补的话，要等指针再动一下才回得来。
   *  ⚠️ 量纲：`scrollTop` 是**屏幕像素**，而位移是**文档像素**（`.ice-scaler` 那层是 `zoom`）
   *     ⇒ 除以 `zoom` 再写进 `d.last`（`d.start` 收的是屏幕坐标，直接减）。
   *  ⚠️ **只在 `move` 那一档补**：`resize` 不做位移（它的幽灵没有 `--ice-ghost-*`），
   *     而 `link` 那一档根本不挪东西（它的命中每次滚完自己重算，见贴边滚那个 effect）——
   *     这两档里 `scrollFix.current` 是 `null`（这个 effect 自己会早退），调用处都带 `?.`。
   *  ⚠️ 它**同时挂在两处**：`scroll` 事件（用户自己滚）＋ 贴边滚那一趟里**当场调一次**
   *     （`requestAnimationFrame` 推的是**这一帧**的位置，等异步的 `scroll` 事件到场会**先闪一帧**）。
   *     两次调用之间靠「记住上一次的 `scrollTop`」去重 —— 后到的那次增量是 0，什么也不做。 */
  const scrollFix = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (dragging !== 'move') return;
    const host = hostRef.current;
    if (!host) return;
    let top = host.scrollTop;
    let left = host.scrollLeft;
    const fix = () => {
      const dy = host.scrollTop - top;
      const dx = host.scrollLeft - left;
      if (!dx && !dy) return;
      top = host.scrollTop;
      left = host.scrollLeft;
      const d = drag.current;
      if (!d || d.mode !== 'move') return;
      if (dx) d.start.x -= dx;
      if (dy) d.start.y -= dy;
      if (!d.last) return;
      d.last = { fx: d.last.fx + dx / zoomRef.current, fy: d.last.fy + dy / zoomRef.current };
      ghostMove(d.last.fx, d.last.fy);
    };
    scrollFix.current = fix;
    host.addEventListener('scroll', fix);
    return () => {
      host.removeEventListener('scroll', fix);
      scrollFix.current = null;
    };
  }, [dragging, ghostMove]);

  /** 拖件那一支「按指针重算这一帧」的**最新一份**（定义在下面 —— 它要用 `ctxOf`/`pointAt` 那一堆，
   *  住得比这个 effect 靠后）。经 ref 递进来是**有意的**：不递 ref 就得把它写进 effect 的依赖里，
   *  而它的身份跟着 `model` 变 ⇒ 拖动中模型一变这个 effect 就重起（滚到一半把 rAF 掐掉重排）。
   *  ⚠️ 贴边滚那一趟**每滚一步都要重算一次**，理由见 `applyMoveAt` 上面那条注释。 */
  const moveAtRef = useRef<((cx: number, cy: number) => void) | null>(null);

  /** **贴到视口上/下沿 ⇒ 逐帧连续滚动**（用户口径 2026-10-12 第一百轮「拖拽移动元件虽然能够
   *  换页了，但如果页面没有显示完整 无法拖到想要的位置」；第一百零三轮「文字组件 连接节点也改成
   *  连续滚动，和拖动元件同理」—— **`move` 与 `link` 共用这一套**，见 `EDGE_SCROLL`）。
   *
   *  一句话：**指针进上/下沿那 48px，视图就往那一侧滚，越靠边越快；停在哪就是哪。**
   *  页面比视口高时这就是唯一够得到页内任意位置的办法 —— 整页翻屏会跳过去（见 `EDGE_SCROLL`）。
   *
   *  🔴 **必须 `requestAnimationFrame`**：指针贴住边缘不动时**一个 `pointermove` 都不会再来**，
   *     事件驱动的滚法滚一帧就停（这正是「拖到想要的位置」做不到的根因之一）。
   *  🔴 滚完**当场**调 `scrollFix.current?.()`：`scroll` 事件要等下一帧才来，不即时补的话幽灵盒
   *     会跟着纸面先跑掉一帧再被拉回来。（连通那一档它是空操作 —— 那一档不挪任何东西。）
   *  ⚠️ 已经滚到头（纸就这么多）⇒ 直接返回，不白调一次补偿。
   *  ⚠️ 判据看的是「滚了多少」而不是「滚得多顺」：同一秒里滚过的像素数是能当场判的，
   *     「顺」判不了。
   *  🔴 **可滚区必须夹在「按下那一刻」那份 max 上**：幽灵盒是 `position:absolute` 靠
   *     `transform` 挪的，而**变换会算进可滚区**（实测：往下拖时 `scrollHeight` 从 4604
   *     一路长到 7134）。不夹住的话「贴下沿」就成了正反馈 —— 越滚幽灵越往下、越往下
   *     可滚区越大 ⇒ **永远到不了头**，能一直滚进空白里（走查 §5 逮到的就是这个）。
   *     拖动全程文档本身不动，所以按下那一刻量到的那份就是准的。
   *     ⚠️ 连通那一档没有幽灵（不挪东西）⇒ 这份 max 本来就准，夹不夹一个样。 */
  useEffect(() => {
    if (dragging !== 'move' && dragging !== 'link') return;
    const host = hostRef.current;
    if (!host) return;
    // 按下那一刻的可滚上限（此刻幽灵盒位移还是 0 ⇒ 还没被撑大）
    const maxTop = host.scrollHeight - host.clientHeight;
    const maxLeft = host.scrollWidth - host.clientWidth;
    let raf = 0;
    const tick = () => {
      raf = window.requestAnimationFrame(tick);
      const d = drag.current;
      const at = edgeAt.current;
      if (!d || (d.mode !== 'move' && d.mode !== 'link') || !at) return;
      const hr = host.getBoundingClientRect();
      // 线性斜坡：刚进带 ⇒ EDGE_MIN，贴到边或出了视口 ⇒ EDGE_MAX
      const speed = (depth: number) => EDGE_MIN + (EDGE_MAX - EDGE_MIN) * Math.min(1, depth / EDGE_SCROLL);
      const dy =
        at.y > hr.bottom - EDGE_SCROLL
          ? speed(at.y - (hr.bottom - EDGE_SCROLL))
          : at.y < hr.top + EDGE_SCROLL
            ? -speed(hr.top + EDGE_SCROLL - at.y)
            : 0;
      const dx =
        at.x > hr.right - EDGE_SCROLL
          ? speed(at.x - (hr.right - EDGE_SCROLL))
          : at.x < hr.left + EDGE_SCROLL
            ? -speed(hr.left + EDGE_SCROLL - at.x)
            : 0;
      if (!dx && !dy) return;
      const top0 = host.scrollTop;
      const left0 = host.scrollLeft;
      // 🔴 夹在按下那一刻的上限里（理由见上面那条注释：幽灵盒会撑大可滚区）
      host.scrollTop = Math.max(0, Math.min(maxTop, top0 + dy));
      host.scrollLeft = Math.max(0, Math.min(maxLeft, left0 + dx));
      if (host.scrollTop === top0 && host.scrollLeft === left0) return;
      scrollFix.current?.();
      // 🔴 **滚完当场把这一帧重算一遍**（用户口径 2026-10-12 第一百零一轮「连续滚动过程中横向的
      //    吸附线没有显示」＋ 第一百零三轮「连接节点也改成连续滚动」）：指针不动、模型也没动，
      //    动的只有**内容相对指针的位置** —— 而吸附/参考线/落格（移动）与「指针底下是哪一件」
      //    （连通）全是按它算的。不重算的话那些东西会钉在进带那一刻的文档位置上被滚出视口
      //    （实测滚 2 秒后参考线离被拖的件 **2075px**、早就看不见了 ⇒ 屏幕上就是「没有线」；
      //    连通那一档更狠：`linkTo.current` 还指着**滚走之前**那一件 ⇒ **松手什么都没发生**，
      //    而屏幕上一切正常 —— 那是最难查的一种坏法）。
      //    ⚠️ 顺序不能反：先 `scrollFix` 把 `d.start`/`d.last` 补回来、再拿**补过之后的**
      //    基线重算 —— 反过来算的是滚动前那一帧的位置。
      //    🔴 **两档重算的是各自的**那一份**，这趟里一个字节都不另抄**（一个事实只写一处）：
      //    移动 ⇒ `applyMoveAt`，连通 ⇒ `applyLinkHover`（与 `pointermove` 那一支同一个函数）。
      //    走 `?.`：松手之后可能还有一帧跑在 effect 清理之前（`drag.current` 已经置 `null`，
      //    两个函数自己也会再判一次 `d.mode`）。
      if (d.mode === 'move') moveAtRef.current?.(at.x, at.y);
      else linkHoverRef.current?.(at.x, at.y);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [dragging]);

  /** 屏幕坐标 → 文档坐标的**位移**（除以 zoom）。
   *  ⚠️ 只认 `clientX/clientY` 两个数（收窄成这个形状）—— 贴边滚那一趟（rAF）手里没有事件对象，
   *  只有 `edgeAt` 记下的那一对坐标，它俩得走**同一个**函数算，否则两条路的基线会各说各话。 */
  const delta = useCallback((e: { clientX: number; clientY: number }) => {
    const d = drag.current!;
    return { dx: (e.clientX - d.start.x) / zoom, dy: (e.clientY - d.start.y) / zoom };
  }, [zoom]);

  /** 吸附参考件：**只取同一页上的**（别的页上的 `y` 是另一套坐标系，混进来参考线会画到错的地方）
   *  ⚠️ `pageOverride`：拖动中**跨到别的页**时按**指针当下那一页**取（见 `applyMoveAt`）——
   *  不传就还是「被拖那一件自己在模型里那一页」。 */
  const othersOf = useCallback(
    (ids: Set<string>, pageOverride?: number) => {
      const first = [...ids][0];
      const pg = pageOverride ?? (first ? findEl(model, first)?.page : undefined);
      return model.elements.filter((e) => !ids.has(e.id) && (pg === undefined || e.page === pg));
    },
    [model],
  );
  /** **从外到内的祖先链**（不含自己；不在任何格子里就是 `null`）。
   *  每一层带上 `dx/dy` —— **那一格的内容区在纸上的绝对原点**。
   *  🔴 表格**可以嵌套**（用户口径 2026-10-10「要支持多层嵌套」），而且**格子不在表的原点上**
   *  （第 3 列第 2 行那一格的内容区离表的左上角有一大截），所以「爸爸是谁」与「偏移是多少」
   *  必须一路算下去：只加上表的 `x/y` 的话，嵌套的件选中框与改字框会整体错位一大块
   *  （屏幕上表现为「框飘到别的格子上」），而**一声不响**。
   *  ⚠️ 用的是 `tableBoxes`（渲染/命中/导出同一份几何）—— 各算一份的话，画布上对的、
   *  选中框是错的，而两边都不报错。
   *  🔴 **还要加上这一格的「垂直对齐」富余**（`cellContentOffset`）：格里的件被整体下移了
   *  多少，这里就得跟多少 —— 否则「居中/靠底」的格子里，选中框与改字框会比字**高出一截**。
   *  ⚠️ 这一处是**唯一扇出点**：选中框、就地改字框、列宽把手、嵌套表命中（`tableSpotOf`）
   *  四处都从这儿拿原点，所以只要这里对了，四处一起对。 */
  const chainOf = (id: string, els: ICanvasEl[] = model.elements, ox = 0, oy = 0): Ancestor[] | null => {
    for (const p of els) {
      if (p.kind !== 'table') continue;
      const px = ox + p.x;
      const py = oy + p.y;
      for (const row of tableBoxes(p)) {
        for (const box of row) {
          const kids = box.cell.children;
          const off = cellContentOffset(p, box);
          const at: Ancestor = { el: p, cell: box.cell, dx: px + box.x + off.x, dy: py + box.y + off.y };
          if (kids.some((c) => c.id === id)) return [at];
          const deep = chainOf(id, kids, at.dx, at.dy);
          if (deep) return [at, ...deep];
        }
      }
    }
    return null;
  };
  /** 一件元素在**纸上的绝对位置**：格子里的要**一路加上去**（选中框、改字框、参考线都按它画）。
   *  ⚠️ **拖动不用它**：拖动改的是元素**自己的** x/y（格子里的就是那一格的相对坐标）——
   *  加回去反而错。 */
  const absOf = (el: ICanvasEl): { x: number; y: number } => {
    const chain = chainOf(el.id);
    const base = chain?.[chain.length - 1];
    return base ? { x: base.dx + el.x, y: base.dy + el.y } : { x: el.x, y: el.y };
  };

  /* ------------------------------ 旋转（第一百零八轮搬来 · 第一百零九轮接回表格） ------------------------------
   *  🔴 **全篇只有两件事**：① 外来的点（指针 / 纸面落点）折进件的坐标系再算；
   *  ② 平铺覆盖层（尺子 / 格选区 / 热条 / 选中框 / 落点框）**自己再转一次** —— 它们不是件的
   *  子节点，继承不到件那个 `transform`。件**自己**转的是 `i-canvas-html.ts` 那一层内壳
   *  （见那边的注释）。
   *
   *  ⚠️ ① 那一半是**表格回转之后才有的**（表格有格子、收落点，才谈得上「点要不要折算」）；
   *  第一百零八轮表格不转，它随表格一起删掉了，第一百零九轮原样接回来。
   *  ⚠️ 两条都是**通用件**：判据一律 `ROTATABLE_KINDS`，别再写 `kind === 'table'`。 */

  /** 这一件（或它里面的尺子）**要跟着哪一串旋转走**：一路上每一张**转过**的表，从外到内，
   *  最后再加**它自己**那一层。中心按**没转过时**的纸面位置算 —— 复合映射就是这么定义的
   *  （见 `composeSpins`）。
   *
   *  🔴 **链上每一层取的是它自己那一层的绝对原点**：`at.dx` 是「**装着** `at.el` 的那一格的
   *  内容区原点」⇒ `at.el` 自己的左上角是「**上一条**链的 `dx` ＋ 它自己的 `x`」
   *  （最外一条的上一级就是页面原点 `0`）—— 见 `spinLinksOf` 里那段注释，⛔ 别改成 `at.dx + t.x`。
   *  ⚠️ 写错的症状正是用户报的「格里的件选中框跑偏」（平铺层绕着一个很远的点转），
   *  而且**只有当它住在一个转过的表里**时才显形 —— 表自己那一张怎么看都对。
   *  ⚠️ 中心用 `el.w/2`（而**不是** `rowHeightsOf` 那个「内容撑出来的高」）：渲染那一层的
   *  `transform-origin` 是 `50% 50%`，量的是**件自己的框** —— 两处必须同一个数。 */
  const spinLinksOf = (el: ICanvasEl): ICanvasSpinLink[] => {
    const links: ICanvasSpinLink[] = [];
    const chain = chainOf(el.id) ?? [];
    // 🔴 **某一层的「自己那个原点」＝上一条的 `dx/dy` ＋ 自己那个 `x/y`**（最外一层的上一级
    //    就是页面原点）。链上每一条 `at.dx/dy` 是「**装着** `at.el` 的那一格的内容区原点」，
    //    **不是** `at.el` 自己的原点 —— 直接拿 `at.dx + t.x` 当原点，等于把父表自己的 `x/y`
    //    与那一格的偏移**又加了一遍**。
    //    ⚠️ 偏差 ＝ `at.dx + t.x`：**表自己那张**（链是空的或只有自己那一条）看不出来，
    //    **只有「格里的件」才露馅**，而且表越靠右下偏得越远 —— 屏幕上、控制台里一个错都不报。
    //    第一百一十轮用户报的「表格中的图片选中后外框跑偏了」就是这一条（选中框绕着
    //    几百像素外的一个点转，于是整圈框飘到别处去了）。
    let ox = 0;
    let oy = 0;
    for (const at of chain) {
      const t = at.el;
      const deg = ROTATABLE_KINDS.has(t.kind) ? elAngleOf(t) : 0;
      if (deg) links.push({ cx: ox + t.x + t.w / 2, cy: oy + t.y + t.h / 2, deg });
      ox = at.dx;
      oy = at.dy;
    }
    // 走完一圈，`ox/oy` 正好是**装着这一件的那一格**的内容区原点（与 `absOf` 同一个算式）
    const deg = ROTATABLE_KINDS.has(el.kind) ? elAngleOf(el) : 0;
    if (deg) links.push({ cx: ox + el.x + el.w / 2, cy: oy + el.y + el.h / 2, deg });
    return links;
  };

  /** 🔴 **外面套着的那几张表，角度加起来**（第一百一十轮）。
   *
   *  位移是个**向量** ⇒ 一层层折（见 `i-canvas-rotate.ts` 的 `foldVec`）等价于按这个和折一次
   *  —— 所以「格里的件」只用得起这一个数。要圆心的那一趟（折**点**）走 `intoTable`。
   *  ⚠️ **不含这一件自己的角**：自己的角只决定它自己怎么画、自己的框怎么斜，不改变
   *  「它在父层里挪一格 ＝ 父层坐标系里挪一格」这件事。
   *  ⚠️ **显式收一份 `els`**：`ghostStart` 是 `useCallback([], …)` 出来的，它闭包里那份 `model`
   *  会**冻在第一次渲染**上 —— 那一处必须自己递 `modelRef.current.elements`。
   *  ⚠️ 站在页面上的件（绝大多数）拿到 `0` ⇒ 调用处那几条折点全是**原样返回**。 */
  const chainAngleOf = (id: string, els: ICanvasEl[] = model.elements): number => {
    let a = 0;
    for (const at of chainOf(id, els) ?? []) {
      if (ROTATABLE_KINDS.has(at.el.kind)) a += elAngleOf(at.el);
    }
    return a;
  };

  /** **纸面坐标 ⇒ 一张表里的局部坐标**（`cellAtPoint` / `tableBoxes` 那一套的坐标系）。
   *  🔴 折的方向与 `composeSpins` **恰好相反**（那边是把局部点送出去）：这里是**从外到内**
   *  一路取**负角**。折错方向的症状是「转过的表里点格子总是差一格」。 */
  const intoTable = (el: ICanvasTableEl, px: number, py: number) => {
    let p = { x: px, y: py };
    for (const l of spinLinksOf(el)) p = rotAbout(l.cx, l.cy, -l.deg, p.x, p.y);
    const at = absOf(el);
    return { x: p.x - at.x, y: p.y - at.y };
  };

  /** 平铺层里那一件（今天只有 `.ice-sel` 选中框那一层）跟着转过去要写的两个样式值。
   *  没转过 ⇒ `undefined`（照旧一个字节都不写 —— 存量文件的 DOM 与从前逐字相同）。
   *
   *  🔴 **位移那一段必须并进同一句 `transform`**：`.ice-ghost` 的 `translate` 住在**类**里，
   *  而行内那句 `rotate` 会**整句压掉**它 ⇒ 拖动时这些覆盖层**留在原地不跟手**
   *  （件走了、框没走，而屏幕上不报任何错）。所以这里把 `.ice-ghost` 的那两个变量
   *  **自己再写一遍**：不拖时它们缺省 `0px`（等价于纯 `rotate`），一拖就与件同步。
   *  ⚠️ 次序是 `translate(...) rotate(...)`（CSS 先做右边那句）：先绕定点转、再按位移平移
   *  —— 反过来会把位移也转一个角度，件走了框却斜着飞。 */
  const spinOf = (links: readonly ICanvasSpinLink[], rect: { x: number; y: number }) => {
    const spin = composeSpins(links);
    if (!spin) return undefined;
    const s = spinStyleOf(rect, spin);
    return {
      transform: `translate(var(--ice-ghost-x, 0px), var(--ice-ghost-y, 0px)) ${s.transform}`,
      transformOrigin: s.transformOrigin,
    };
  };
  /** 这件**最外层**的表格（不在任何格子里就是 undefined）。格子里的件**不参与对页面的吸附** ——
   *  它自己的坐标是相对的，拿去和页面上的东西比只会得到一堆莫名其妙的参考线。 */
  const parentOf = (id: string): ICanvasEl | undefined => chainOf(id)?.[0]?.el;
  /** **表格的拖动手柄**：选中表本身、或选中格里的任何东西 ⇒ 都在**这张表**的左上角放一颗。
   *  用户口径 2026-10-19：「只要选中表格或内部的东西就直接显示一个手柄」——不按选中件算，
   *  按它最外层的表算；非表格件不画手柄（只加表格这一族）。 */
  const grabTables = useMemo(() => {
    const seen = new Set<string>();
    const out: ICanvasTableEl[] = [];
    for (const id of selected) {
      const el = findEl(model, id);
      if (!el) continue;
      const t = el.kind === 'table' ? el : parentOf(el.id);
      if (t?.kind !== 'table' || seen.has(t.id)) continue;
      seen.add(t.id);
      out.push(t as ICanvasTableEl);
    }
    return out;
  }, [model, selected]);
  /** 就地改字框的**水平对齐**：**格子那一份压过件自己那一份**（用户口径 2026-10-11
   *  「表格的水平对齐不生效」→ 按 Word 那套：**排格里的字**）。
   *  ⚠️ 与画布那一侧**必须是同一句判据**（`i-canvas-html.ts` 的 `tableLayoutHtml` 调 `cellAlignOf`；
   *  导出那一侧是 `i-canvas-docx.ts` 的 `cellJcOf`）—— 两边各写一套的症状正是用户报的那条：
   *  **编辑框里一动不动，收起来才看到**。所以这一处也调**同一个** `cellAlignOf`。
   *  ⚠️ 取**最内层**那一格（表格能嵌套）：外层那张表与里面那张表各有一套对齐。 */
  const editAlignOf = (el: ICanvasTextEl): ICanvasAlign | undefined => {
    const chain = chainOf(el.id);
    const inner = chain?.[chain.length - 1];
    return (inner ? cellAlignOf(inner.el as ICanvasTableEl, inner.cell) : undefined) ?? el.align;
  };

  /* ------------------------ 表格：命中格子 / 拖一件进去 ------------------------ */

  /** **指针 → 纸面坐标**（哪一张纸 + 那张纸的页内坐标 @100%）。
   *  ⚠️ `getBoundingClientRect` 给的是**缩放之后**的数 ⇒ 除回去；滚动量已经含在 rect 里，
   *  所以**不许用 `offsetLeft`**（那是布局值、不含缩放，两套一混就错）。
   *  ⚠️ `zoom` 走 **ref** 而不是闭包：画布上那几个回调是 `useCallback` 出来的，缩放一变它们
   *  **不会**重建 —— 闭包里的旧 `zoom` 会让「放大之后点格子」整体偏一大截，而且一声不响。
   *  指针落在灰底上 ⇒ `null`（这一次不判落点）。 */
  const pointAt = (e: { clientX: number; clientY: number }): { page: number; x: number; y: number } | null => {
    const papers = hostRef.current?.querySelectorAll<HTMLElement>('.ice-paper');
    if (!papers) return null;
    for (const paper of papers) {
      const r = paper.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) continue;
      return {
        page: Number(paper.dataset.page ?? 0),
        x: (e.clientX - r.left) / zoomRef.current,
        y: (e.clientY - r.top) / zoomRef.current,
      };
    }
    return null;
  };

  /** 一件所属的**最内层表格**，连同**这张表在纸面上的绝对原点**与它所在的页。
   *  · 自己就是表 ⇒ 就是它自己；
   *  · 表里的件 ⇒ `chainOf` 上溯，取**最内层**那张（嵌套时新件、右栏那几张卡都落在这一层）；
   *  · 不在任何表里 ⇒ `null`（那一点应当**清掉**格选区）。
   *  ⚠️ 表的绝对原点**不能只加它自己的 `x/y`**：格子不在表的原点上，而表自己也可能长在
   *  另一张表的格子里 —— 少加一层就是「点格子总是差一格」，不报错。 */
  const tableSpotOf = (m: ICanvasDocModel, id: string) => {
    const self = findEl(m, id);
    if (!self) return null;
    const chain = chainOf(id, m.elements);
    const inner = self.kind === 'table' ? self : [...(chain ?? [])].reverse().find((a) => a.el.kind === 'table')?.el;
    if (!inner || inner.kind !== 'table') return null;
    const outer = chainOf(inner.id, m.elements);
    const base = outer?.[outer.length - 1];
    return {
      el: inner as ICanvasTableEl,
      ax: (base ? base.dx : 0) + inner.x,
      ay: (base ? base.dy : 0) + inner.y,
      page: (outer?.[0]?.el ?? inner).page,
    };
  };

  /** **画布上点一下 ⇒ 选那一格**（点的是格里的件时也算：上溯到最内层那张表再按指针落点命中）。
   *  ⚠️ 命中用**指针位置**而不是「件自己的框」：自由排布的格子里，件可以压到隔壁格上，
   *  那时用户指的是**他手指底下那一格**。
   *  ⚠️ 读模型走 `modelRef.current`：`onPointerDown` 是 `useCallback` 出来的，闭包里的 `model`
   *  可能是几帧之前的（拖完一次再点，读到的还是拖动前的表）。 */
  const pickCellAt = (e: { clientX: number; clientY: number }, id: string, additive = false) => {
    const m = modelRef.current;
    const spot = tableSpotOf(m, id);
    const pt = pointAt(e);
    if (!spot || !pt || pt.page !== spot.page) {
      onCellSel(null);
      return;
    }
    // 🔴 **转过之后按「逆旋转」折算**（第一百零九轮表格回转时接回来的）：指针那一点先折进
    //    这张表自己的坐标系，再喂给 `cellAtPoint`（它只认没转过那一套）。不折的症状是
    //    「点第 2 行第 2 格命中的是旁边那一格」，而且离得越远错得越多 —— 屏幕上、控制台里
    //    一个错都不报。`intoTable` 自己是**一路折到底再减去绝对原点**（合成与 `absOf` 同源）。
    const lp = intoTable(spot.el, pt.x, pt.y);
    const hit = cellAtPoint(spot.el, lp.x, lp.y);
    if (!hit) {
      onCellSel(null);
      return;
    }
    // 🔴 **Ctrl 点一格 = 加 / 减**（用户口径 2026-10-13「表格要支持按住 ctrl 多选单元格」，
    //    手势范围钉死「只做 Ctrl + 点一格加减」）。加/减只在**同一张表**里说得通：换了一张表
    //    ⇒ Ctrl 那一档也退回「重新选一格」（跨着两张表的选区没有主语 —— 右栏那几张卡、
    //    合并、插删行列全都只认一张表）。
    const prev = additive && cellSel?.tableId === spot.el.id ? cellSel.ranges : [];
    const next: ICanvasCellRange[] = additive
      ? toggleCellRange(prev, hit.r, hit.c)
      : [{ r0: hit.r, c0: hit.c, r1: hit.r, c1: hit.c }];
    // 减到一格不剩 ⇒ 整个清掉（回「整表」那一档），别留一个空壳
    onCellSel(next.length ? { tableId: spot.el.id, ranges: normRanges(spot.el, next) } : null);
  };

  /** 一件（连带底下整棵）的全部 id —— 拖放时这棵**整个**不算落点。
   *  🔴 不排除的话，指针始终压在被拖的那一件上 ⇒ 命中永远是自己（或自己的后代，那是**环**），
   *  高亮会亮在完全不相干的地方。 */
  const subtreeIds = (el: ICanvasEl, out = new Set<string>()): Set<string> => {
    out.add(el.id);
    if (el.kind === 'table') {
      for (const row of tableBoxes(el)) for (const b of row) for (const k of b.cell.children) subtreeIds(k, out);
    }
    return out;
  };

  /** **指针底下那件顶层元素**（任何一种：文字、图片、表格、容器都算）。没有 ⇒ `null`。
   *
   *  🔴 它答的是**「指针底下有没有东西」**，不是「能不能连」—— 判能不能连是 `linkCheck`。
   *  两件事混成一个 `null` 会出人命：走查 ⑩ 逮到过 —— 从前这里**只认文字件**，
   *  于是「拖到图片上」与「拖到空白处」都落成 `null`，而 `null` 那一档是**断开**
   *  ⇒ **拖到一张图上，链被悄悄断了**（不是不建立，是断掉）。
   *
   *  两条剔除，顺序也别换：
   *  · **先剔 `.ice-sel`**：选中框 `z-index: 1000000`，**压在件本体上面** ——
   *    不剔的话指针永远先落到框上，目标恒是「本来选中那一件」（第八十六轮同款教训）；
   *  · **整棵树上都认**（第一百二十轮）：格子里/容器里的字也是链上的一员
   *    （用户口径「表格中的文本不要特殊处理，要和其它地方的一样」）⇒ 收在 `findEl` 上。
   *    只扫顶层的话，**拖一件到格子里的字身上会落成 `null`** ⇒ 链被悄悄断了（与上面那条同款）。
   *  ⚠️ **不剔源头**：拖回自己身上要能认出是「原地」，那一档也**不是**空白（见那一支的注释）。 */
  const anyElUnderPointer = (e: { clientX: number; clientY: number }): string | null => {
    const m = modelRef.current;
    for (const n of document.elementsFromPoint(e.clientX, e.clientY)) {
      if (!(n instanceof HTMLElement) || n.classList.contains('ice-sel')) continue;
      const id = n.dataset.elId;
      if (id && findEl(m, id)) return id;
    }
    return null;
  };

  /** **指针底下那件文字**（连接点跟着它显隐）—— 不是文字件 ⇒ `''`。
   *
   *  🔴 **必须收在最内层那个 `data-el-id` 上**：格子/容器里的件也带这个属性 ——
   *  它们**也是链上的一员**（第一百二十轮把「链只住顶层」这条撤了），所以照样查得到。
   *  ⚠️ **连接点自己**也带 `data-el-id`（就是它那一件的 id）⇒ 指针从件挪到点上时
   *  **同 id、不闪**（那一下正是要去按它的那一瞬）。
   *  ⚠️ **空文字件压根不落 DOM**（`drawsNothing`）⇒ 它 hover 不出来，靠「选中」那一档兜住
   *  （见 `portsHover` 与 `index.css` 里 `.ice-ports-on` 那一段）。 */
  const topTextUnder = (target: EventTarget | null): string => {
    const node = (target as HTMLElement | null)?.closest?.('[data-el-id]') as HTMLElement | null;
    const id = node?.dataset.elId ?? '';
    if (!id) return '';
    return findEl(modelRef.current, id)?.kind === 'text' ? id : '';
  };

  /** **把连接点那一层收进 / 放出**（用户口径 2026-10-12 第九十九轮「文本组件的连接点默认隐藏，
   *  hover 上去显示，已经连接的节点始终显示」）。
   *
   *  🔴 **只改类名，不进 React**：这一趟在 `pointermove` 里**每帧**都会问一次
   *  （与「划过哪张表」同一处），走 `setState` 就是每帧整页重画 —— 而那正是这一族吃过的大亏。
   *  ⚠️ **换了一件才碰 DOM**（`hoverPortsRef` 先比一次）：同一件上划来划去一个节点都不动。
   *  ⚠️ **拖动中一律不碰**：① 拖连通时那颗点正被手按着，类名被清掉会让它**在手底下消失**；
   *  ② 拖件时那一件的连接点该跟着幽灵一起走（`ghostStart` 认得它们身上的 `data-el-id`），
   *  这一刻再去算 hover 没有意义。手势收尾后第一次 `pointermove` 自然会对上。 */
  const portsHover = (id: string) => {
    if (drag.current || id === hoverPortsRef.current) return;
    hoverPortsRef.current = id;
    const host = hostRef.current;
    if (!host) return;
    host.querySelectorAll<HTMLElement>('.ice-ports').forEach((n) => {
      n.classList.toggle('ice-ports-on', !!id && n.dataset.portsOf === id);
    });
  };

  /** 拖连通把手时**屏幕上那一句话**。逐条都直说「这一下会发生什么」——
   *  用户在拖动中不看别处，提示只能挂在这儿。拒的那两条**把理由说出来**
   *  （「拖过去没反应」比「不能连」难查得多）。 */
  const linkHintOf = (hit: string | null, why: ICanvasLinkRefusal, dir: 'in' | 'out'): string => {
    if (!hit) return tr('icanvas.editor.releaseDisconnect', { defaultValue: '松手断开连通' });
    const el = findEl(modelRef.current, hit);
    const brief = el && el.kind === 'text' ? plainOf(el.text).replace(/\s+/g, ' ').trim().slice(0, 10) : '';
    // 不是文字件时**说出它是什么**（「这一件不能作为落点」等于没说）：拖动中用户只看得见这一句
    const name = brief ? `「${brief}」` : kindNoun(el?.kind);
    // 🔴 **方向按拖的那颗点说**：拖「入」点时字是**从 `hit` 流进来**的 —— 说反了用户会以为
    //    自己连的是另一个方向（这一下是有向的，连反了得再拖一次才回得来）。
    if (why === 'ok')
      return dir === 'in'
        ? tr('icanvas.editor.releaseFlowIn', { defaultValue: '松手：{{name}}的字接下去流进这里', name })
        : tr('icanvas.editor.releaseFlowOut', { defaultValue: '松手：这里的字接下去流进{{name}}', name });
    // ⚠️ 这一条**拒的是哪一件**也随方向换边：拖「出」时「已经有上一条」的是**落点**（`hit`）；
    //    拖「入」时拒的是**本件自己**（已经有别的框流进来了，一件只能有一条上一条）——
    //    照抄「`${name}` 已经是别的框的下一条」会把理由指到错的那一件上。
    if (why === 'has-upstream')
      return dir === 'in'
        ? tr('icanvas.editor.flowConflict', { defaultValue: '这里已经有别的框的字流进来了（一件只能有一条上一条）' })
        : tr('icanvas.editor.hasUpstreamOther', { defaultValue: '{{name}}已经是别的框的下一条，不能连', name });
    if (why === 'cycle') return tr('icanvas.editor.flowCycle', { defaultValue: '这样会让字绕成一个圈，不能连' });
    // `self` 到不了这儿（本支已经把它并进「原地」那一档）；`not-text` 打得中：
    // 拖到图片 / 表格 / 容器上时，这句话就是「为什么不建立」（第八十七轮走查 ⑩）
    return tr('icanvas.editor.notTextRefusal', { defaultValue: '{{name}}不是文字框，接不上', name });
  };

  /** **拖连通把手时「指针底下是哪一件」那一趟** —— 从 `pointermove` 里**提出来一处**，
   *  好让**贴边滚那一趟也能调它**（第一百零三轮起连通与移动共用连续滚动）。
   *
   *  🔴 事件路（指针在动）与**滚那一趟**（指针没动、**内容在动**）**必须共用这一份**：
   *  滚完不重算的话，`linkTo.current` 还指着滚走之前那一件 —— 松手就「什么都没发生」，
   *  而屏幕上一切正常（那是最难查的一种坏法）。
   *  ⚠️ 收的是**屏幕坐标**而不是事件对象：滚那一趟手上只有 `edgeAt` 记下的那一对坐标，
   *  根本没有事件（`delta` 收窄成同一个形状是同一条理由）。 */
  const applyLinkHover = (cx: number, cy: number) => {
    const d = drag.current;
    if (!d || d.mode !== 'link') return;
    const src = [...d.orig.keys()][0];
    const dir = d.dir ?? 'out';
    const source = findEl(modelRef.current, src);
    const under = anyElUnderPointer({ clientX: cx, clientY: cy });
    // 「拖回自己身上」不是空白（`subtreeIds` 含它自己）
    const onSelf = !!under && !!source && subtreeIds(source).has(under);
    // 🔴 **真的动过**才算一次手势：按一下把手原地松手、或手抖两像素，**什么都不做**。
    //    从前这一档写的是 `kind: 'cut'` ⇒ **点一下把手就把链断了**（走查 ⑩ 同一次逮到）。
    const moved = Math.abs(cx - d.start.x) > 4 || Math.abs(cy - d.start.y) > 4;
    const hit = onSelf ? null : under;
    // 🔴 **校验要跟着方向换边**：拖「出」⇒ 本件连到 `hit`（`linkCheck(m, src, hit)`）；
    //    拖「入」⇒ `hit` 连到本件（`linkCheck(m, hit, src)`）。不换边的话，
    //    「落点已经有上游」与「本件已经有上游」这两种拒绝会**张冠李戴**
    //    —— 提示指着错的那一件说理由，用户怎么试都不对。
    const why: ICanvasLinkRefusal = hit
      ? dir === 'in'
        ? linkCheck(modelRef.current, hit, src)
        : linkCheck(modelRef.current, src, hit)
      : 'ok';
    const ok = !!hit && why === 'ok';
    // **三档**（用户口径：拖到文字上＝连通、拖到空白处＝断开，别处什么都不做）：
    //   ① 指得准 ⇒ 连通；② 指针底下**什么都没有**且真的动过 ⇒ 断开；
    //   ③ 其余（原地 / 图片 / 表格 / 接不上的文字）⇒ **什么都不做**。
    //   ⚠️ 断开那一档**两颗点一个动作**（口径「保持现在这套」）—— 与 `dir` 无关。
    linkTo.current =
      ok && hit ? { kind: 'link', id: hit } : under === null && moved ? { kind: 'cut' } : { kind: 'none' };
    const key = `${hit ?? ''}|${ok ? 1 : 0}|${linkTo.current.kind}`;
    if (key !== linkKey.current) {
      linkKey.current = key;
      setLinkUI({
        id: hit,
        ok,
        hint: hit
          ? linkHintOf(hit, why, dir)
          : onSelf
            ? tr('icanvas.editor.releaseStay', { defaultValue: '松手：原地不动' })
            : linkTo.current.kind === 'cut'
              ? tr('icanvas.editor.releaseDisconnect', { defaultValue: '松手断开连通' })
              : dir === 'in'
                ? linkTipIn()
                : linkTip(),
      });
    }
  };
  /** 给**贴边滚那一趟**（rAF 逐帧推 `scrollTop`）用当下这一份：`applyLinkHover` 是每个渲染
   *  重新造的普通函数，而那一趟抓着的是**造它那一次渲染**的那一份。与 `moveAtRef` /
   *  `modelRef.current = model` 同一手法 —— 同理**不进那趟 effect 的依赖表**（进了就跟着
   *  `model` 换身份，拖动中模型一变就把 rAF 掐了重起）。 */
  const linkHoverRef = useRef(applyLinkHover);
  linkHoverRef.current = applyLinkHover;

  /** 一件**已经长在**这张表的哪一格（不在 ⇒ `null`）—— 拖回原来那一格不算一次改动。 */
  const cellOfKidIn = (t: ICanvasTableEl, id: string) => {
    for (const row of tableBoxes(t)) for (const b of row) if (b.cell.children.some((k) => k.id === id)) return { r: b.r, c: b.c };
    return null;
  };

  /** **指针底下那一格**（拖一件进格子的落点）。**不在任何表里** ⇒ `null`。
   *  几张表都含住这一点时取**面积最小**的（最内层）—— 嵌套的表里拖东西，要进的是里面那张。
   *  ⚠️ 判「在不在表里」用的是**表的框**（含内边距那一圈），落到哪一格才用 `cellAtPoint`：
   *  内边距也是这一格的，掉在那儿不该判成「表外」。
   *  🔴 **指针落在「它自己那一格」上时也返回**（带 `own: true`）：它不是落点（`endDrag` 靠它
   *  把这一档排掉），可**「指针还在表里」这个事实要留着** —— 「把件从格子里拿出来」那一支
   *  （`moveOutOfCell`）全靠它区分「拖到表外了」与「只是在自己那格里挪」。
   *  🔴 收的是**算好的 `pt`**（`pointAt` 的结果）而不是事件：第八十七轮起跨页拖动也要同一个
   *  落点，调用处算一次、两处用 —— 每帧少读一遍每张纸的 `getBoundingClientRect`。 */
  const dropTargetAt = (pt: { page: number; x: number; y: number } | null, id: string) => {
    const m = modelRef.current;
    const src = findEl(m, id);
    if (!src || !pt) return null;
    const skip = subtreeIds(src);
    /** 表 + 它在纸面上的绝对原点（含嵌套一层层加上去的偏移）＋**折进它坐标系之后的那个点** */
    type Hit = { el: ICanvasTableEl; x: number; y: number; p: { x: number; y: number }; area: number };
    const found: { best: Hit | null } = { best: null };
    /** 🔴 `p` 是**这一路折下来**的点：每一层遇到转过的表就折一次，于是「在不在表里」与
     *  「落在哪一格」两问用的都是**没转过那一套**几何 —— 与 `pickCellAt` 同一条。
     *  ⚠️ 折点用**没转过时**的框心（`x + w/2, y + h/2`），与渲染那一层
     *  `transform-origin:50% 50%` 逐字对齐；高度也照 `tableBoxes` 那套用**行的和**
     *  （件自己的 `h` 可能比内容高，命中该按内容那一份判）。 */
    const walk = (els: readonly ICanvasEl[], ox: number, oy: number, p: { x: number; y: number }) => {
      for (const e2 of els) {
        if (e2.kind !== 'table' || skip.has(e2.id)) continue;
        const x = ox + e2.x;
        const y = oy + e2.y;
        const h = rowHeightsOf(e2).reduce((a, b) => a + b, 0);
        const deg = elAngleOf(e2);
        const q = deg ? rotAbout(x + e2.w / 2, y + h / 2, -deg, p.x, p.y) : p;
        if (q.x >= x && q.x <= x + e2.w && q.y >= y && q.y <= y + h) {
          const area = e2.w * h;
          if (!found.best || area < found.best.area) found.best = { el: e2, x, y, p: q, area };
        }
        for (const row of tableBoxes(e2)) {
          for (const b of row) {
            // 往下钻一层要**带上这一格的垂直对齐富余**（与 `chainOf` 同一份几何）
            const off = cellContentOffset(e2, b);
            walk(b.cell.children, x + b.x + off.x, y + b.y + off.y, q);
          }
        }
      }
    };
    walk(m.elements.filter((el) => el.page === pt.page), 0, 0, { x: pt.x, y: pt.y });
    const target = found.best;
    if (!target) return null;
    const hit = cellAtPoint(target.el, target.p.x - target.x, target.p.y - target.y);
    if (!hit) return null;
    const cur = cellOfKidIn(target.el, id);
    // 拖回原来那一格：什么都不做 —— 但**指针在表里**这件事要留下（`own`，见上面那一句）
    const own = !!cur && cur.r === hit.r && cur.c === hit.c;
    return { tableId: target.el.id, r: hit.r, c: hit.c, own };
  };

  /** 一格（锚点）在表内的内容区盒子；那一格已经不在了 ⇒ `null`。 */
  const cellBoxAt = (t: ICanvasTableEl, r: number, c: number) => tableBoxes(t).flat().find((b) => b.r === r && b.c === c) ?? null;

  /** **画布上的格选区**（表 + 页 + 页内框）—— **一块画一个**（Ctrl 多选时会有好几块）；
   *  没选格、或那张表已经没了 ⇒ 空数组。
   *  ⚠️ 画在**表所在的那一页**上（与选中框同一条规矩：`chainOf` 的最外层那一页）。
   *  🔴 每一块矩形本身由 `selectionBoxOf` 算：**合并格的整跨一起框住**（用户口径 2026-10-10
   *  「合并的选中框视觉也要整跨」），没有合并格时与按角标算的矩形**逐位相同**。
   *  ⚠️ **多块时逐块各画一层**（不并成一个外接框 —— 并起来会把用户**没选**的那几格也染蓝，
   *  与 `barPieces` / 热条那条「屏幕上画出来的＝真正会改到的」同一条）。 */
  const cellMarks = (() => {
    if (!cellSel) return [];
    const t = findEl(model, cellSel.tableId);
    if (!t || t.kind !== 'table') return [];
    const ranges = normRanges(t, cellSel.ranges);
    if (!ranges.length) return [];
    const at = absOf(t);
    // 🔴 转过的那张表：这块淡蓝底要**跟着转**（它画在平铺层里，继承不到表的 `transform`，
    //    与尺子同一档，见 `spinOf`）。
    const links = spinLinksOf(t);
    const page = (chainOf(t.id)?.[0]?.el ?? t).page;
    const out: { page: number; x: number; y: number; w: number; h: number; table: ICanvasTableEl; spin: ReturnType<typeof spinOf> }[] = [];
    for (const rg of ranges) {
      const b = selectionBoxOf(t, rg);
      if (!b) continue;
      out.push({
        page,
        x: at.x + b.x,
        y: at.y + b.y,
        w: b.w,
        h: b.h,
        table: t,
        spin: spinOf(links, { x: at.x + b.x, y: at.y + b.y }),
      });
    }
    return out;
  })();

  /** **拖到这一格上**（松手就落进来）的高亮框；与落点同一份读数。 */
  const dropMark = (() => {
    if (!dropCell) return null;
    const t = findEl(model, dropCell.tableId);
    if (!t || t.kind !== 'table') return null;
    const b = cellBoxAt(t, dropCell.r, dropCell.c);
    if (!b) return null;
    const at = absOf(t);
    // 🔴 与格选区逐条对称：转过的那张表，落点那块深蓝底也要跟着转。
    return {
      page: (chainOf(t.id)?.[0]?.el ?? t).page,
      x: at.x + b.x,
      y: at.y + b.y,
      w: b.w,
      h: b.h,
      spin: spinOf(spinLinksOf(t), { x: at.x + b.x, y: at.y + b.y }),
    };
  })();

  /** **分界线把手**（列宽 / 行高）画在哪张表上：选中的就是一张表 ⇒ 它自己；
   *  否则看格选区归属的那张表；**什么都没选 ⇒ 看指针底下那张**（划过就能拖）。
   *  ⚠️ 多选时不画（一格一件、好几张表一起选着时，把手改哪张表都说不清）。
   *  🔴 两种把手**共用这一份判据**：屏幕上它们是同一张表上的两族线，
   *  各算一份的话总有一族在某个状态下不出现（而屏幕上什么都不会说）。
   *  🔴 **优先级钉死**（用户口径 2026-10-11「如果没有选中任何单元格也要支持直接移动边框，
   *  这样就是整体的」）：**选了格 ⇒ 只认那张表**（划过别的表不许把把手抢走）；
   *  **选中了别的件 ⇒ 一根都不出**（画布这一档说的还是那件，表上冒线是两件事打架）；
   *  只有**什么都没选**时才轮到指针底下那张。
   *  ⚠️ 轮到指针那一档时 `cellSel` 必然是空的 ⇒ `colHands`/`rowHands` 里 `sel` 也是 null
   *     ⇒ 把手横贯**整表** ⇒ 拖动改的就是整表（`pointerdown` 那句 `whole` 认它）。
   *
   *  🔴 **「选中了别的件」这一档排在 `cellMarks` 前面**（2026-10-11 第八十二轮，真机上量出来的）：
   *  格选区**不跟着换选中而消失**——往一格插图那条路（`ICanvasPalette` 的 `addIntoCell`）落完
   *  还会**把格选区补回来**，于是「图插好了、格还亮着」是**默认状态**。那时 `cellMarks` 先赢，
   *  热条照画；而格里的件被「撑满」拉成整格大小之后，**四条边与四个角全都落在分界线上**
   *  （探针：`elementFromPoint` 在 e/n/se/nw 四处都命中 `.ice-colhand`/`.ice-rowhand`）⇒
   *  **八个把手只剩 w / sw 按得中**，拖右边改的是**列宽**（真机实测：拖图右边 ⇒
   *  `colWByRow` 从 `[341,341]` 变成 `[421,261]`，图只是跟着被拉宽）。
   *  用户口径就是这一句：「**图片放到单元格中后，无论哪种模式都应该要支持随意缩放**」。 */
  const handTable = (() => {
    if (selected.length === 1) {
      const one = findEl(model, selected[0]);
      return one?.kind === 'table' ? one : null;
    }
    if (cellMarks.length) return cellMarks[0].table;
    if (selected.length) return null;
    const hov = hoverTableId ? findEl(model, hoverTableId) : null;
    return hov?.kind === 'table' ? hov : null;
  })();
  const handPage = handTable ? (chainOf(handTable.id)?.[0]?.el ?? handTable).page : -1;
  /** 这一页上**八颗控制点真正占掉的那一块块**（8×8，纸面 px）—— 分界线热条要在这些地方**缺一块**。
   *
   *  用户口径 2026-10-13：「如果行线或列线正好和左右上下的控制节点对齐的时候，无法区分是
   *  拖动控制点还是移动行或列线」⇒ 钉死「**控制点优先，线让一小块**」。
   *  两行的表里那根行线正好骑在左/右中点那两颗 `.ice-handle` 上（两列的表里是列线骑在上/下中点），
   *  而热条 z 1000005 压在 `.ice-sel`（z 1000000）**上面** ⇒ 不挖这一块，指针永远落在热条上，
   *  「拖右边 ⇒ 改的是列宽」（第八十二轮真机实测）。挖掉之后指针落到把手上，
   *  而热条 `:hover` 亮起来＝**这一下真的会拖到线**，屏幕上不再有第二种解释。
   *
   *  ⚠️ 取的是**与选中框同一句算式**（`(h.x+1)/2` 那两个百分比 ＋ `HANDLE_SIZE` 的半个身位），
   *  不另算一套 —— 两套加起来只要差半个像素，缺口边上就会留一小条热区（＝又分不清了）。
   *  ⚠️ 只收**画在这一页上**的那些（`root.page` 与选中框那一趟同一句判据）：别的页上的把手
   *  根本不在屏幕上，拿它挖洞只会把线切得莫名其妙。
   *  ⚠️ 没选中任何件（＝热条那一档只剩「指针底下那张表」）⇒ 这一份是空的 ⇒
   *  调用方拿到的是**原样那一根条**（逐字不改）。 */
  const handleHoles = (() => {
    if (!handTable || handPage < 0) return [];
    const out: { x: number; y: number; w: number; h: number }[] = [];
    for (const id of selected) {
      const el = findEl(model, id);
      if (!el) continue;
      if ((chainOf(el.id)?.[0]?.el ?? el).page !== handPage) continue;
      const at = absOf(el);
      for (const h of HANDLES) {
        out.push({
          x: at.x + ((h.x + 1) / 2) * el.w - HANDLE_SIZE / 2,
          y: at.y + ((h.y + 1) / 2) * el.h - HANDLE_SIZE / 2,
          w: HANDLE_SIZE,
          h: HANDLE_SIZE,
        });
      }
    }
    return out;
  })();
  /** 表内每两条**列边界**上一根窄条（`data-colhand` = 边界序号，0 起）：拖它改列宽。
   *
   *  🔴 **热条的长度 = 这个手势真正会改到的范围**（用户口径 2026-10-11「只需要拖动选中格子的
   *  边框，当前是整行整列拖动了」）：
   *   · **选了格子** ⇒ 只画**贴着选区**的那几条边界（边界两侧至少有一格在选区里），
   *     而且每一根只盖**选区落在那条边界上的那几行** —— 拖它改的就是「选中那几格」；
   *   · **没选格子**（选中的就是整张表）⇒ 与从前一模一样：所有内部边界 × 整表高。
   *  于是「选一格 ⇒ 只有那一行变、邻居被拉伸或挤压」在屏幕上**看得见**，不用先拖了才知道。
   *
   *  🔴 **Ctrl 多选之后（2026-10-13）这条口径照旧说了算**：选区是多块时，**每一段连续的
   *  选中行各画各的条**（隔着一行的两块 ⇒ 两根条），**每一根只改自己那一段** ——
   *  两支手势合起来正好是「只改选中的那几行」，谁也不会去动中间没选的那一行。
   *  （并成一根横跨两块的长条会让屏幕说「中间那行也要改」，与第八十五轮那条口径打架。）
   *
   *  ⚠️ 逐行列宽的表里，同一条边界在上下两行的 `x` **不一样**（那正是「只改了那一格」的样子）
   *  ⇒ 逐行各画一小段；**相邻行 x 相同就并成一根**（规整的表里并完正好还是从前那一根，
   *  DOM 节点数与从前一致）。
   *  ⚠️ 它压住的 `.ice-handle`（`n`/`s` 那一族）**改由 {@link barPieces} 挖洞让开**
   *  （第一百一十一轮，用户口径「分不清拖控制点还是拖行线」）：热条在 z 1000005、
   *  把手住在 `.ice-sel`（z 1000000）里 ⇒ 不挖就永远命中热条。行高把手那边完全对称。 */
  const colHands = (() => {
    if (!handTable) return null;
    const at = absOf(handTable);
    const rh = rowHeightsOf(handTable);
    const cols = tableColsOf(handTable);
    const sels = cellSel && cellSel.tableId === handTable.id ? normRanges(handTable, cellSel.ranges) : null;
    if (cols < 2) return null;
    // **这一行在边界 `b` 上算不算数**：边界两边至少有一格落在选区里。
    // 一块选区时它退化成从前的 `b ∈ [c0-1, c1]` 且 `r ∈ [r0, r1]`（正好是那两句算式）。
    const live = (b: number, r: number) =>
      !sels || sels.some((rg) => r >= rg.r0 && r <= rg.r1 && (rangeHas(rg, r, b) || rangeHas(rg, r, b + 1)));
    // 每一行的行顶（相对表左上角）＋ 每一条边界在每一行上的 x
    const ys: number[] = [0];
    for (let r = 0; r < rh.length; r += 1) ys.push(ys[r] + rh[r]);
    const cwRows = Array.from({ length: rh.length }, (_, r) => colWidthsOfRow(handTable, r));
    const xAt = (b: number, r: number) => cwRows[r].slice(0, b + 1).reduce((a, v) => a + v, 0);
    const out: ReactNode[] = [];
    // 🔴 转过的那张表：热条也要跟着转（否则「拖哪条线」与屏幕上看到的位置对不上）。
    //    这条链**整表共用一份**，别放进内层循环里逐根重算。
    const links = spinLinksOf(handTable);
    /** 出一段条：`[start, end)` 那几行（连续、且同一段里 `x` 相同）。 */
    const emit = (b: number, start: number, end: number) => {
      const rect = { x: at.x + xAt(b, start) - 3, y: at.y + ys[start] };
      const bar = { x: rect.x, y: rect.y, w: 7, h: ys[end] - ys[start] };
      // 🔴 **控制点占掉的那一块要挖掉**（第一百一十一轮）：`[bar]` 是「一根都没压上」的
      //    原样那一根（同一性 ⇒ 下面行内样式**逐字照旧**，宽照旧交给 CSS 的 7px）；
      //    切过 ⇒ 每一段自己给宽高，而且**各自按自己的 rect 转**（`spinOf` 只读 x/y）。
      //    ⚠️ 每一段照原样贴同一份 `data-colhand*`：挖洞只是让**指针**穿过去，
      //    手势仍然盖着原来那几行（拆语义的话规整的表会凭空多出 `colWByRow`）。
      const pieces = barPieces(bar, handleHoles, 'y');
      const whole = pieces.length === 1 && pieces[0] === bar;
      pieces.forEach((pc, k) => {
        out.push(
          <span
            key={`colh${b}-${start}-${k}`}
            className="ice-colhand"
            data-of={handTable.id}
            data-colhand={b}
            data-colhand-row={start}
            data-colhand-rows={end - start}
            style={{
              left: pc.x,
              top: pc.y,
              ...(whole ? null : { width: pc.w }),
              height: pc.h,
              ...spinOf(links, pc),
            }}
          />,
        );
      });
    };
    for (let b = 0; b <= cols - 2; b += 1) {
      let start = -1;
      for (let r = 0; r <= rh.length; r += 1) {
        const on = r < rh.length && live(b, r);
        if (start < 0) {
          if (on) start = r;
          continue;
        }
        if (on && xAt(b, r) === xAt(b, start)) continue; // 这一行与上一段同 x ⇒ 并进同一根
        emit(b, start, r);
        start = on ? r : -1;
      }
    }
    return out.length ? out : null;
  })();
  /** 表内每两条**行边界**上一根窄条（`data-rowhand` = 边界序号，0 起）：拖它改行高。
   *  🔴 与列宽把手**逐条对称**（宽高对调、光标换轴），包括「压住另一轴中点的把手」那一档：
   *  横贯整宽 ⇒ 在两行的表里正好压住左/右中点的 `w` / `e` —— **这一档由 {@link barPieces}
   *  挖洞让开**（第一百一十一轮，与列宽那边同一件事）。
   *  ⚠️ 只画**内部**的边界（`b < 行数-1`）：表格自己的上下沿是 `.ice-handle` 的（拉整张表）。 */
  const rowHands = (() => {
    if (!handTable) return null;
    const rh = rowHeightsOf(handTable);
    const at = absOf(handTable);
    const w = Math.max(1, Math.round(handTable.w));
    const out: ReactNode[] = [];
    let y = at.y;
    // 🔴 与列宽热条逐条对称：转过的那张表，行线也一样要跟着转。
    const links = spinLinksOf(handTable);
    for (let b = 0; b < rh.length - 1; b += 1) {
      y += rh[b];
      const rect = { x: at.x, y: y - 3 };
      const bar = { x: rect.x, y: rect.y, w, h: 7 };
      // 与列宽那边逐条对称：挖掉控制点那一块；没压上就是**原样那一根**（行内样式逐字照旧）
      const pieces = barPieces(bar, handleHoles, 'x');
      const whole = pieces.length === 1 && pieces[0] === bar;
      pieces.forEach((pc, k) => {
        out.push(
          <span
            key={`rowh${b}-${k}`}
            className="ice-rowhand"
            data-of={handTable.id}
            data-rowhand={b}
            style={{
              left: pc.x,
              top: pc.y,
              width: pc.w,
              ...(whole ? null : { height: pc.h }),
              ...spinOf(links, pc),
            }}
          />,
        );
      });
    }
    return out;
  })();

  const ctxOf = useCallback(
    (ids: Set<string>, pageOverride?: number) => {
      // ⚠️ 纸面/版心/栏按**被拖那一件**所在的那一页取 —— 各页的纸与栏数都可以不同
      //    🔴 `pageOverride`：拖动中**跨到别的页**时，这一整套（参考件、纸、版心、栏）
      //    都得跟着换成**指针当下那一页**的 —— 只换一半（比如只换参考件）等于拿 A 页的边
      //    去比 B 页的纸，一条候选都对不上，屏幕上就是「一条线都不出」。
      const first = [...ids][0];
      const page = pageOverride ?? (first ? (findEl(model, first)?.page ?? 0) : 0);
      const g = geoOf(page);
      // ⚠️ 栏（`cols`）与纸面/版心**同一页同一份**：分栏后拖动时「中间那条栏界」也是吸附目标
      //    （用户口径 2026-10-12）。没分栏的那一页 `colsOf` 给 `null` ⇒ 候选一条不多。
      // ⚠️ **格里的件一条候选都不该进这儿**：它自己的坐标是**相对那一格**量的，而下面这几样
      //    全是**纸面**的。这一档从前由调用方用一个 `noSnap` 参数关掉「参考件」那一格，
      //    纸沿/版心/栏照旧喂进去 ⇒ 件被拽到离手 `SNAP_PX` 的地方（见 `applyMoveAt` 里那段
      //    真机读数）。第一百一十轮起改成：**调用方压根不调吸附**（`applyMoveAt` / 改尺寸
      //    那两支各有一条 `off` 支），这里也就没有那一维了。
      return { others: othersOf(ids, pageOverride), paper: { w: g.w, h: g.h }, margin: g.margin, cols: colsOf(page) };
    },
    [othersOf, geoOf, colsOf, model],
  );

  /** 纸与纸之间那条缝 —— 与 `index.css` 的 `.ice-paper + .ice-paper { margin-top: 24px }`
   *  **是同一个数**：改那边要改这里（算一张纸在整摞纸里的纵向偏移要用它）。 */
  const PAPER_GAP = 24;
  /** 第 `p` 页那张纸**在整摞纸里**的原点（左/上角，**文档坐标**）。
   *
   *  🔴 为什么非要算它（用户口径 2026-10-12 第八十八轮「红色线条要在整个画布可见，
   *  当前好像被压盖了」）：参考线从前是**那张纸的子节点**，包含块就是那张 `.ice-paper`
   *  （`overflow: hidden`）⇒ 线只能在那一页纸里画，跨页拖动时一到纸沿就断。
   *  现在整层搬到纸的外面（`.ice-scaler` 底下的 `.ice-guides`，见 `index.css`），
   *  而每根线的 `at` 仍是**页内坐标**（吸附那一套一个字节没动）⇒ 只补这一个原点。
   *  ⚠️ 横向：每张纸各自 `margin-left/right: auto`（**在自己那一页居中**），而 `.ice-scaler`
   *     是 `width: fit-content` ＝ **最宽那张纸**的宽 ⇒ 第 p 页的左边 ＝ `(最宽 − 这一页宽)/2`。
   *  ⚠️ 纵向：纸是流里的普通块 ⇒ 第 p 页的顶 ＝ 前面每一页的高之和 ＋ 每两页之间那 24px。
   *  🔴 **两个用途共用这一份**：① 参考线那一层（`guideAt`）；② 跨页拖动时把**幽灵盒**
   *     从源页的坐标系搬到目标页的坐标系（`applyMoveAt`）—— 各算一份的话线粘住了、
   *     件却落在别处，而两边都不报错。 */
  const paperOriginOf = useCallback(
    (p: number) => {
      let top = 0;
      let widest = 0;
      for (let k = 0; k < pages; k += 1) {
        widest = Math.max(widest, geoOf(k).w);
        if (k < p) top += geoOf(k).h + PAPER_GAP;
      }
      return { left: (widest - geoOf(p).w) / 2, top };
    },
    [geoOf, pages],
  );

  /* ------------------------------ 拖动 ------------------------------ */

  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      // 🔴 **先把焦点从别处收回来**：浏览器的 mousedown 本来就会做这一步（按到的不是可聚焦元素
      //    ⇒ 焦点回 body），可下面那几条分支为了拖拽都叫了 `preventDefault()`，把它一并吞了。
      //    结果是**光标上一次落在哪儿，焦点就一直攥在哪儿**，两处症状都不报错：
      //    · 右栏刚点过的那一档字一直是蓝的 —— antd 给「有焦点但没选中」的 tab 上
      //      `colorPrimaryActive`，看上去跟还选着一样（2026-10-09 用户报的就是这条；
      //      报表那边画布不 `preventDefault`，所以「irt 正常」）；
      //    · 焦点停在右栏某个输入框里时，画布那套键盘（Delete / 方向键，见下面那颗 keydown 的
      //      守卫 `tagName === 'INPUT'`）一路哑掉。
      //    ⚠️ **画布内的就地编辑框一个都不碰**（`.ice-rf` 住在 `hostRef` 里面）：它自己
      //      `stopPropagation`，压根进不到这儿；这里再让一道，免得哪天有人把那个
      //      `stopPropagation` 去掉时，正在打字的框被这一下 blur 掉。
      const ae = document.activeElement;
      if (ae instanceof HTMLElement && ae !== document.body && !hostRef.current?.contains(ae)) ae.blur();
      // ⓪ **按住空格：先把画布挪开** —— 不选、不拖元素（与 PS/Figma 同一个手势，见 `panReady`）
      // ⚠️ **按在滚动条上不算**：那一条窄带交给浏览器自己（它拖的是滚动条，不是画布）。
      //    不拦就**连 `preventDefault` 也不做**，原生那条滚动条拖动才一点不打折。
      if (panReadyRef.current && !(hostRef.current && onScrollbar(hostRef.current, e.clientX, e.clientY))) {
        const host = hostRef.current;
        if (host) {
          pan.current = { x: e.clientX, y: e.clientY, left: host.scrollLeft, top: host.scrollTop };
          setDragging('pan');
          host.setPointerCapture?.(e.pointerId);
        }
        e.preventDefault();
        return;
      }
      const t = e.target as HTMLElement;
      const handleEl = t.closest('[data-handle]') as HTMLElement | null;
      const elEl = t.closest('[data-el-id]') as HTMLElement | null;
      let id = elEl?.dataset.elId;
      // 🔴 **选中框盖住了格里的件**（用户口径 2026-10-11 第八十二轮：「如果先选中了单元格，
      //    里面的内容就不能直接选中，必须取消选中单元格才能再次选中」）。
      //    那条链路：点表 ⇒ 选中的是**表**，于是 `.ice-sel` 那个框**就是整张表**
      //    （z 1000000 > 格里那件自己那几级 z），再点格里的件时指针最先落到**框**上 ⇒
      //    `closest` 拿到的是表的 id ⇒ 选中的仍是表，件永远选不上。
      //    ⇒ 指针落在选中框上时，按**位置**往下找第一个**不是选中框**的 `[data-el-id]`
      //    （＝件本体）。点空格子时找到的正是表自己，与从前一像素不差。
      //    ⚠️ 用 `elementsFromPoint` 而不是给 `.ice-sel` 加 `pointer-events: none`：
      //    那个框还得接住「按住元素本体拖动」那一下（见 render 里那条注释），
      //    而且它下面还压着行/列热条那一族层（z 1000005），动 z 是另一件事。
      if (id && elEl?.classList.contains('ice-sel')) {
        const under = document
          .elementsFromPoint(e.clientX, e.clientY)
          .find((n): n is HTMLElement => n instanceof HTMLElement && !!n.dataset.elId && !n.classList.contains('ice-sel'));
        if (under?.dataset.elId) id = under.dataset.elId;
      }

      // 🔴 **点表格外框 = 选整张表**（用户口径 2026-10-17：「表格里填满了内容，这时候就无法
      //    选中表格本身，只能选中里面的内容」）。上面那一段是「从选中框往下钻到件」，它会把
      //    **铺满整格的子件**一路选中 —— 表就再也没有入口了。外框是表自己的东西、永远存在：
      //    点在表格矩形**内侧的边缘带**（6 CSS px，见 `onRectEdge`）就选整张表，不管那格填得多满。
      //    ⚠️ 排在**下钻之后**（最后写赢）：不然点框边那一下会先被下钻改成子件。
      //    ⚠️ 按在**把手 / 行·列分界线热条**上时让路：那几颗本来就是拖尺寸/列宽/行高的入口。
      //    ⚠️ 只认栈里**最上面那张表**（`break`）：嵌套表时点内层框就选内层，点外层框才选外层。
      if (!handleEl && !t.closest('[data-colhand],[data-rowhand]')) {
        const BAND = 6;
        for (const n of document.elementsFromPoint(e.clientX, e.clientY)) {
          if (!(n instanceof HTMLElement) || n.dataset.elKind !== 'table') continue;
          if (n.dataset.elId && onRectEdge(e.clientX, e.clientY, n.getBoundingClientRect(), BAND)) id = n.dataset.elId;
          break;
        }
      }

      // ⓪.5 **列分界线把手**（画在选中那张表上）：拖它改列宽。
      // 🔴 必须**排在元素那几支前面**：把手是覆盖层、不在 `.ice-body` 里，
      //    落到后面那几支就变成「点了空白 ⇒ 取消选中」，拖列宽永远开始不了。
      // 🔴 **改哪几行看那根热条盖住了哪几行**（用户口径 2026-10-11「只需要拖动选中格子的边框」）：
      //    选了格子 ⇒ 热条只盖选区那几行 ⇒ 只有那几行的列宽变，其余行一个字节都不动；
      //    没选格子 ⇒ 热条横贯整表（与从前一样）⇒ 所有行一起变。
      const colEl = t.closest('[data-colhand]') as HTMLElement | null;
      if (colEl && handTable) {
        const segStart = Math.max(0, Math.round(Number(colEl.dataset.colhandRow) || 0));
        const segLen = Math.max(1, Math.round(Number(colEl.dataset.colhandRows) || 1));
        const rows: number[] = [];
        for (let r = segStart; r < segStart + segLen && r < rowsOf(handTable); r += 1) rows.push(r);
        const stored = perRowWidthsOf(handTable);
        // 起点快照：**被改的那几行给像素**（拖动靠像素加减），其余行给「原样写回的那一份」
        const cwByRow = Array.from({ length: rowsOf(handTable) }, (_, r) =>
          stored && !rows.includes(r) ? [...stored[r]] : colWidthsOfRow(handTable, r),
        );
        // **该并回去的那条线**：手势盖的是连着的一段行 ⇒ 看它**上面**那一行（没有就看下面那一行）。
        // 上下都没有（＝盖住整表）⇒ `null`：每一行一起动，本来就只有一根线，没得并。
        // ⚠️ 取的是**邻居那一行**这条边界的 x 而不是「按下之前我这一行的 x」：
        //    前者才让「拖出去、松手、再拖回来」也能合上（后者的锚已经被上一次的手势挪走了）。
        const lastRow = rows[rows.length - 1];
        const anchorRow = segStart > 0 ? segStart - 1 : lastRow + 1;
        const anchorX = anchorRow < rowsOf(handTable)
          ? colWidthsOfRow(handTable, anchorRow)
              .slice(0, Number(colEl.dataset.colhand) + 1)
              .reduce((a, v) => a + v, 0)
          : null;
        colDrag.current = {
          id: handTable.id,
          i: Math.max(1, Number(colEl.dataset.colhand) + 1), // 边界 b ⇒ 它右边那一列 b+1
          startX: e.clientX,
          cwByRow,
          rows,
          anchorX,
          ang: elAngleOf(handTable),
          // 规整的表 + 整表范围 ⇒ 还是写 `colW`：与从前逐字节一样，也不给老文件凭空多一个键
          whole: !stored && rows.length === rowsOf(handTable),
          pushed: false, // 还没往撤销栈里压过（第一帧才压）
        };
        setDragging('resize');
        // 锁住指针：拖出表格（甚至拖出纸面）也还收得到 `pointermove` —— 与上面那两条同一手
        colEl.setPointerCapture?.(e.pointerId);
        e.preventDefault();
        return;
      }

      // ⓪.6 **行高把手**（与列宽逐条对称）：拖它改行高。
      // 🔴 改的是**分界线上面那一行**（其余的**一个像素不动**、表格的高被推着走）——
      //    用户口径 2026-10-13 第一百一十三轮，见 `pointermove` 那一支。
      const rowEl = t.closest('[data-rowhand]') as HTMLElement | null;
      if (rowEl && handTable) {
        rowDrag.current = {
          id: handTable.id,
          i: Math.max(1, Number(rowEl.dataset.rowhand) + 1), // 边界 b ⇒ 它下面那一行 b+1
          startY: e.clientY,
          rh: rowHeightsOf(handTable),
          base: baseRowHeightsOf(handTable),
          ang: elAngleOf(handTable),
          pushed: false, // 还没往撤销栈里压过（第一帧才压）—— 与列宽同一条
        };
        setDragging('resize'); // 与列宽共用这个读数（`data-ice-drag` 就是走查看的那一格）
        rowEl.setPointerCapture?.(e.pointerId);
        e.preventDefault();
        return;
      }

      // ⓪.7 **连通：左中那颗「入」点 / 右中那颗「出」点**（用户口径 2026-10-12 第八十八轮
      //     「一个文字组件要两个连接点，一个流入一个流出，固定在组件中间一个左一个右」；
      //      本轮「出入两个都能拖到空白区移除连通」）。
      // 🔴 **必须排在下面那句 `HANDLES.find(...)!` 前面**：那颗 `!` 意味着喂进来一个不在
      //    `HANDLES` 表里的 `data-handle` 会**当场崩**（`chain-in` / `chain-out` 都不在表里），
      //    而落到 ① 那一支时 `handleEl` 正是它。单开一支是唯一安全的落点。
      // 🔴 **源就是「这一点长在哪一件上」**（`data-el-id`），不再要求它已选中 ——
      //    第八十七轮那颗把手只画在选中框上，得先选中才拖得动；现在两颗点**常显**，
      //    看见就能拖。顺手把它选中：整场手势里「从哪一件流出去 / 流进来」一直看得见。
      // 🔴 **两颗点走同一支、只有方向反着**（本轮的用户口径「出入两个都能拖到空白区移除连通」）：
      //    拖「出」＝本件流出去（`linkNext(本件, 落点)`）；拖「入」＝落点流进本件
      //    （`linkNext(落点, 本件)`，口径：「让那一件流进我（对称）」）。
      //    两种情况**拖到空白处都是断开**（口径：「保持现在这套（两端一个动作）」）。
      // ⚠️ 连通是「这一件与那一件」，**一件一件来**：`orig` 里只放源这一件。
      if (handleEl && (handleEl.dataset.handle === 'chain-out' || handleEl.dataset.handle === 'chain-in')) {
        const dir: 'in' | 'out' = handleEl.dataset.handle === 'chain-in' ? 'in' : 'out';
        const src = handleEl.dataset.elId ?? '';
        const el = src ? findEl(model, src) : null;
        if (!el || el.kind !== 'text') return; // 这点不属于文字件 ⇒ 这一下不作数
        if (!(selected.length === 1 && selected[0] === src)) onSelect([src]);
        drag.current = {
          mode: 'link',
          dir,
          handle: { x: 0, y: 0 },
          start: { x: e.clientX, y: e.clientY },
          orig: new Map([[src, { x: el.x, y: el.y, w: el.w, h: el.h }]]),
          // **源件在哪一页**（这一场手势从哪儿起步）。抓的就是它身上那颗点，所以指针此刻正
          // 压着它那一张纸 —— 拿它当「眼下对齐的是哪一页」比量滚动位置准。
          page: el.page,
        };
        // 🔴 初始档是 **`none`**：按下去那一刻只是「还没指到任何目标」，不是「要断开」——
        //    写成 `cut` 的话，**点一下把手就把链断掉**（第八十七轮走查 ⑩ 逮到的第二半）。
        linkTo.current = { kind: 'none' };
        linkKey.current = '';
        // 🔴 **贴边连续滚**那一趟的指针起点（第一百零三轮：连通与移动共用一套滚动）——
        //    与移动那一档同一条理由：指针一进来就贴在下沿（或上沿）也该能滚，
        //    而那一趟是 rAF 逐帧推的、**指针不动就没有事件**，起点必须在这儿先记下来。
        edgeAt.current = { x: e.clientX, y: e.clientY };
        // 指引按方向说（拖「入」点时字是流**进来**的）
        setLinkUI({ id: null, ok: false, hint: dir === 'in' ? linkTipIn() : linkTip() });
        setDragging('link');
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        e.preventDefault();
        return;
      }

      // ① 把手：改尺寸（只在选中框上，所以一定有 selected）
      if (handleEl && selected.length) {
        const h = HANDLES.find((x) => x.id === handleEl.dataset.handle)!;
        const ids = new Set(selected);
        const orig = new Map<string, ISnapBox>();
        for (const s of selected) {
          const el = findEl(model, s);
          if (el) orig.set(s, { x: el.x, y: el.y, w: el.w, h: el.h });
        }
        if (!orig.size) return; // 选中的元素不在当前页（或已被删）——没东西可拖，别硬来
        moved.current = false; // 这一次拖动从头算（上一次改尺寸留下的 true 不能漏过来）
        // 🔴 **拖角**那一趟的比例基准在**按下这一刻冻住**（表格取「画出来那一帧」）。
        //    为什么不每帧现算：现算拿到的是**上一帧写回去的结果**，而 `dragged` 里那个 `dx`
        //    又是**从手势起点算起的总位移** ⇒ 两笔叠起来是「每帧再加一遍总位移」，
        //    手拖 60px 能放大成 150px（真机走查逮到的：拖角越拖越飞）。
        //    冻在这里还顺手把表格那点不齐整收在一处：`colWidthsOf` 的合计是
        //    `max(cols, round(el.w))`、`rowHeightsOf` 摊出来的和才等于画出来的高，
        //    而 `frameResizePatch` 的起点正是画出来那份（老文件里 `el.h` 可能比它小）。
        const first = [...orig.entries()][0];
        const firstEl = first ? findEl(model, first[0]) : null;
        const drawBase: ISnapBox | undefined =
          h.x !== 0 && h.y !== 0 && firstEl?.kind === 'table'
            ? {
                x: firstEl.x,
                y: firstEl.y,
                w: Math.max(tableColsOf(firstEl), Math.round(firstEl.w)),
                h: rowHeightsOf(firstEl).reduce((a, b) => a + b, 0),
              }
            : undefined;
        drag.current = { mode: 'resize', handle: { x: h.x, y: h.y }, start: { x: e.clientX, y: e.clientY }, orig, base: drawBase };
        setDragging('resize');
        void ids;
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        e.preventDefault();
        return;
      }

      // ② 元素本体：选中 + 准备移动。
      // **Ctrl/Shift 点 = 加选/减选**（用户口径 2026-10-07：「将 N 个合成一个框」要用到多选；
      // 原先注释写的「第一期单选用得多」已经不成立）。加选之后**整组一起拖**。
      // 🔴 **Ctrl 点在一格上时这一条让位**（用户口径 2026-10-13「表格要支持按住 ctrl 多选单元格」）：
      //    这一下的主语是**格**不是那件元素，元素选中**原样不动**（不在选中里就把这张表加进来，
      //    已经在里面就别剔除）—— 真按「Ctrl = 减选」走的话，第二下会把这张表从选中里踢掉，
      //    而 hook 的 `select` 一见「选中的不是这一张表」就把刚点出来的格选区一起清掉
      //    ⇒ 表现为「Ctrl 点第二格，第一格灭了」。
      if (id) {
        const mod = e.ctrlKey || e.metaKey || e.shiftKey;
        const onCell = mod && !!tableSpotOf(model, id);
        const nextSel = onCell
          ? selected.includes(id)
            ? selected
            : [...selected, id]
          : mod
            ? selected.includes(id)
              ? selected.filter((s) => s !== id)
              : [...selected, id]
            : selected.includes(id)
              ? selected
              : [id];
        onSelect(nextSel);
        // 🔴 **点画布上的一格 = 选那一格**（右栏那几张卡、元素库的落点都认它）。
        //    点的是格里的件时也算 —— 不这么做的话「选中一格再点元素库」会跑到页面正中。
        //    ⚠️ 必须排在 `onSelect` **后面**：那一句会顺手把格选区清掉（见 hook 的 `select`），
        //    顺序倒过来就成了「点完立刻被抹掉」。点在表外 ⇒ 这一句把它清成 null。
        //    ⚠️ `mod` 递进去：Ctrl 那一档在**同一张表**里是加/减，其余一律是「重新选一格」。
        pickCellAt(e, id, mod);
        const ids = new Set(nextSel);
        const orig = new Map<string, ISnapBox>();
        for (const s of ids) {
          const el = findEl(model, s);
          if (el) orig.set(s, { x: el.x, y: el.y, w: el.w, h: el.h });
        }
        if (!orig.size) return;
        moved.current = false; // 这一次拖动从头算（上一次改尺寸留下的 true 不能漏过来）
        // 🔴 **跨页拖动要的两笔在这一刻冻住**（用户口径 2026-10-12 第八十七轮）：
        //    这一件在哪一页、以及**指针相对它左上角的偏移**。松手时按这两笔把坐标换算到
        //    目标页的页内坐标（见 `endDrag`）—— 按下这一刻取是唯一不会漂的时机。
        //    ⚠️ `pointAt` 在灰底上给 `null` ⇒ 退回**框心**算偏移（绝不留 `undefined`：
        //    后面 `grab.ox` 会被直接减，`undefined` 会算出 `NaN` 坐标，件当场消失）。
        const firstBox = [...orig.entries()][0];
        const firstEl = firstBox ? findEl(model, firstBox[0]) : null;
        const at = pointAt(e);
        const grab: { ox: number; oy: number } = firstBox
          ? at
            ? { ox: at.x - firstBox[1].x, oy: at.y - firstBox[1].y }
            : { ox: firstBox[1].w / 2, oy: firstBox[1].h / 2 }
          : { ox: 0, oy: 0 };
        drag.current = {
          mode: 'move',
          handle: { x: 0, y: 0 },
          start: { x: e.clientX, y: e.clientY },
          orig,
          page: firstEl?.page ?? 0,
          grab,
          // 🔴 **转过的那一件：吸附要按它的外接框算**（能转的见 `ROTATABLE_KINDS`）。
          //    冻在按下这一刻。
          ang: firstEl && orig.size === 1 && ROTATABLE_KINDS.has(firstEl.kind) ? elAngleOf(firstEl) : 0,
          // 🔴 **外面套着的那几张表转了多少**（第一百一十轮）：纸面位移要按它折进件自己的
          //    坐标系（见 `Drag.chain` 与 `foldVec`）。⚠️ 这一笔**多选时也照取**：它是「坐标
          //    从哪一层来的」，与「几件各自的角度」是两件事 —— 顶层件恒 `0`。
          chain: firstEl ? chainAngleOf(firstEl.id, model.elements) : 0,
        };
        // 🔴 **拖着件贴到视口上/下沿 ⇒ 连续滚动**（用户口径 2026-10-12 第一百轮；第一百轮之前
        //    这里挂的是「整页翻一屏」，第九十九轮加的）。
        //    改走连续滚动的理由：页面比视口高时**整页跳会跳过页内下半截的所有位置**，而用户报的
        //    正是「页面没有显示完整 无法拖到想要的位置」。真正的滚法住在 `edgeAt` 那个 effect 里
        //    （逐帧的），这里只把**指针起点**记下来 —— 指针一进来就贴在下沿也该能滚。
        //    （第一百零三轮起连通那一档也走这一条，两档连「起点记在哪」都是同一句。）
        edgeAt.current = { x: e.clientX, y: e.clientY };
        setDragging('move');
        // **把这几件挂上「幽灵」**（选中框、表的尺子一起 —— 见 `ghostStart`）。
        // 🔴 打标必须在**这一刻**做：拖动全程不再提交模型 ⇒ 这些节点不会被重画，
        //    类名与两个 CSS 变量能一路活到松手。
        ghostStart([...orig.keys()]);
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        e.preventDefault();
        return;
      }

      // ③ 空白处：取消选中
      onSelect([]);
    },
    // 🔴 **`model` 必须留在依赖表里**（2026-10-11 补回）：下面①②两支各有一处
    //    `findEl(model, s)`，取的是**这一拖的起点框**（`drag.current.orig`）——
    //    改尺寸、移动全程每一帧都拿它当基准算。
    //    少了这一项，闭包里的 `model` 就冻在「`selected`/`cellSel` 上一次真的变了」那一刻，
    //    而**拖元素本身一次都不改选中**：点已选中的件时 `onSelect` 收到的是同一个数组
    //    （`selected.includes(id) ? selected : [id]`），React 直接跳过重画 ⇒ 回调永远不刷新。
    //    症状：第一拖是对的，**从第二拖起，框先跳回上一拖开始前的位置和尺寸**再跟着手走
    //    （用户报的「在画面上拖拽改变组件宽高总是各种跳动」）。`handTable` 也是从
    //    `model` 算出来的，同一个病（拖列宽/行高会拖到旧的那张表的行列上）。
    //    ⚠️ `cellSel` 留在表里是因为 `handTable` 的第一条判据是 `cellMarks`（`model × cellSel`）。
    //    ⚠️ **`hoverTableId` 也必须进依赖表（2026-10-11 补）**：`handTable` 的**末条判据**就是它
    //    （什么都没选时取**划过**的那张表）。它一变，`selected`/`cellSel`/`model` 一个都不动 ⇒
    //    这个回调**永远冻在「划过之前」那一版**：里面 `handTable` 是 `null`，于是那一支
    //    `colEl && handTable` 恒不成立（`data-colhand` 明明按在那儿了），落到 ③ 空白那一支
    //    ⇒ `onSelect([])`。症状：**划过出的把手按下去拖，一点反应都没有**（真机走查 ④a 逮到）。
    [model, onSelect, selected, cellSel, hoverTableId],
  );

  /** **拖件：按指针这一帧的位置重算一遍**（吸附 ＋ 参考线 ＋ 落格 ＋ 幽灵盒位移）。
   *
   *  🔴 **两条路共用这一份**（用户口径 2026-10-12 第一百零一轮「连续滚动过程中横向的吸附线
   *     没有显示」）：`pointermove` 那一支，与**贴边连续滚**那一趟（rAF 逐帧推 `scrollTop`）。
   *     后者**指针一动不动** ⇒ 一个 `pointermove` 都不会再来，而吸附结果与参考线从前**只**在
   *     `pointermove` 里算 ⇒ 滚起来之后幽灵盒在文档里一路往下走（`scrollFix` 每帧补位移），
   *     **线却钉在进带那一刻的位置**。实测（`F:/tmp/zz101-probe.mjs` §3）：滚 3400ms，
   *     那条横向线到被拖的件的距离 53px → **2075px**（滚 2 秒就出视口了 ⇒ 屏幕上「没有线」），
   *     而且走出吸附候选之后**还赖着不走**（86 个采样里恒 1 条）。两份写法分家的代价就是
   *     「事件那一趟对、滚动那一趟不对」这种一眼看不出的错位。
   *
   *  ⚠️ 参数是**屏幕坐标**：`delta`／`pointAt` 都只认这两个数，而 rAF 那一趟手里只有
   *  `edgeAt`（按下以来最后那一个指针位置）。
   *  ⚠️ 自己再判一次 `d.mode`：rAF 那一趟里这一拖可能已经结束了。 */
  const applyMoveAt = useCallback(
    (cx: number, cy: number) => {
      const d = drag.current;
      if (!d || d.mode !== 'move') return;
      const at = { clientX: cx, clientY: cy };
      const { dx, dy } = delta(at);
      // 🔴 **纸面位移 ⇒ 件自己坐标系里的位移**（第一百一十轮，见 `foldVec`）。
      //    格里那一件的 `x/y`（＝下面 `movedBox` 的基准 `box0`）本来就是**相对那一格**量的，
      //    所以「框该挪到哪儿」必须吃**折过**的这一份；而幽灵盒与「从格子里拿出来」的落点
      //    认的是**纸面**那一份 —— 两处各用各的，别混（转 90° 时两份整整差一个转置）。
      //    ⚠️ 顶层件（绝大多数）`chain` 是 `0` ⇒ 这一句**原样返回**，与从前逐字节一样。
      const loc = foldVec(d.chain ?? 0, -1, dx, dy);
      const ids = new Set(d.orig.keys());
      // 主元素（第一个）负责吸附，其余跟着同一个位移 —— 各吸各的会让多选散架
      const first = [...d.orig.entries()][0];
      const [firstId, box0] = first;
      // ⚠️ 位移小于 3px（文档坐标）当没动 —— 一次点击手抖也会发 `pointermove`，
      //    不挡的话「点一下格子里的件」会把它甩进隔壁那格，屏幕上只表现为「点一下就换格了」。
      const far = Math.abs(dx) + Math.abs(dy) > 3;
      // 🔴 指针这一帧落在**哪一页的哪儿**：算一次、三处用 —— 跨页那一趟的吸附坐标系（下面）、
      //    `dropTargetAt` 判落格、`d.dropPt` 留给 `endDrag` 判**跨页换页**（第八十七轮）。
      //    算两遍就是每帧多读几遍纸的 rect。
      //    ⚠️ 灰底上 `pointAt` 给 `null` ⇒ `d.dropPt` 也是 `null` ⇒ 松手按位移走、**不换页**。
      const single = far && d.orig.size === 1 ? [...d.orig.keys()][0] : '';
      const pt = single ? pointAt(at) : null;
      // 🔴 **跨到别的页上 ⇒ 吸附那一套整套换页**（用户口径 2026-10-12 第一百零二轮
      //    「拖动到其它页面不松手依然没有水平吸附线」）。
      //    病根：`ctxOf` 给的参考件、纸面、版心、栏**全是按页取的**，而它认的是「被拖那一件在
      //    **模型里**那一页」—— 拖动全程不提交模型 ⇒ 那个页号**冻在按下那一刻**。于是拖到第 2 页
      //    上时手里还是第 1 页的那套尺子：件的**页内** y 一路变大（早就过了 1123），第 1 页的
      //    候选一条都够不着 ⇒ 横向线**一条都不出**（纵向那条纯属巧合：各页版心左沿的 x 一样，
      //    线画出来正好落在 B 页的同一条线上，所以才「只有横向没有」）。
      //    🔴 换算用**与 `endDrag` 换页同一个式子**（`指针页内坐标 − 按下那一刻的抓取偏移`）：
      //    两边各写一套的话，线粘住的地方与松手落下的地方会差一截（差的就是两页原点之差）。
      //    ⚠️ 只在**单选 ＋ 顶层件 ＋ 指针确实压在另一页的纸上**时换：格里的件坐标是相对的、
      //    多选一起换页说不清（`endDrag` 那两条边界与这里同源）。
      const across =
        single && pt && d.grab && pt.page !== (d.page ?? 0) && !parentOf(firstId) ? pt : null;
      // ⚠️ 这个局部**别再叫 `moved`**：它会把上面那个 `moved` ref 遮住 ——
      //    于是这一支里想置「挪过了」的旗子只会写进这个临时盒（真机上表现为
      //    「拖动松手不提交布局」，见下面那一句）。
      const movedBox: ISnapBox =
        across && d.grab
          ? { x: across.x - d.grab.ox, y: across.y - d.grab.oy, w: box0.w, h: box0.h }
          : { ...box0, x: box0.x + loc.x, y: box0.y + loc.y };
      // 块里的件不对页面吸附（坐标是相对的）；页面上的照旧
      // 🔴 **转过角度的表：喂给吸附的是它的外接框**（第一百零七轮）。纸面上那些候选线全是按
      //    **没转过**的框算的，拿斜着的件去贴必然「差半个身位就粘住」（离得越远差越多）。
      //    喂外接框、算完**只取那股位移**（`snappedRaw − aabb`）加回真框上 —— 位移是同一条，
      //    于是下面 `fx = snapped.x − box0.x`、`d.snapAdj` 那几处**一个字都不用改**。
      //    ⚠️ 角度为 0 时 `rotAabbOf` 原样返回**同一个对象** ⇒ 与从前逐字节一样。
      const ang0 = d.ang ?? 0;
      // 🔴 **格里的件：一条纸面候选都不认**（第一百一十轮）—— 它自己的坐标是**相对那一格**量的，
      //    而候选线（纸沿 / 版心 / 栏 / 别的件）全是**纸面**的，两者本来就不在一个坐标系里。
      //    从前只清掉了「参考件」那一格（`ctxOf` 的 `noSnap`），纸沿/版心/栏照旧参与 ⇒
      //    件被拽到离手 `SNAP_PX`（6px）的地方 —— 真机读数：夹具里那张**没转过**的表，
      //    格中的对照件指针走 40px、件横向一样走 40px，**纵向却自己漂了 −4.5px**
      //    （0.75 缩放下的 6 文档像素，正是满格的阈值）。
      //    ⚠️ 不吸附 ⇒ 也不画参考线（照旧 `showGuides([])`）。
      const off = !!parentOf(firstId);
      const snapIn = !off && ang0 ? rotAabbOf(movedBox, ang0) : movedBox;
      const snappedRaw: ISnapMove = off
        ? { x: snapIn.x, y: snapIn.y, guides: [] }
        : snapMove(snapIn, ctxOf(ids, across?.page));
      const snapped: ISnapMove = off || !ang0
        ? snappedRaw
        : {
            x: movedBox.x + (snappedRaw.x - snapIn.x),
            y: movedBox.y + (snappedRaw.y - snapIn.y),
            guides: snappedRaw.guides,
          };
      showGuides(snapped.guides, across?.page);
      // 位移**永远回到源页的坐标系**上（那颗 `transform` 挂在源页那张纸里的原件上）：
      // 跨页那一趟两页原点之差就是这一截；不跨页时两张纸是同一张 ⇒ 与从前一个字节不差。
      // ⚠️ 这两句给的是**件自己坐标系**里的位移（`snapped` 与 `box0` 都是那一套），
      //    而下面 `d.last` 要的是**纸面**那一份 —— 中间隔着下面那次折回。
      let fx = snapped.x - box0.x;
      let fy = snapped.y - box0.y;
      if (across) {
        const o0 = paperOriginOf(d.page ?? 0);
        const o1 = paperOriginOf(across.page);
        fx = o1.left + snapped.x - o0.left - box0.x;
        fy = o1.top + snapped.y - o0.top - box0.y;
      }
      // 🔴 **这一帧只写两个 CSS 变量，一个字节的模型都不提交**（用户口径 2026-10-11
      //    「拖动组件移动位置要实时反馈，当前经常拖不顺畅」）。
      //    从前这里是 `updateEl` 一遍再 `onEdit(next, {merge:true})` —— 每帧 `setModel`
      //    ⇒ 每页的 `dangerouslySetInnerHTML` 整片重画 + 三个大面板重建，手感全耗在这儿。
      //    **位置到松手那一刻才写进模型**（`endDrag` 按 `d.last` 拼），所以这一帧的位移
      //    必须记下来：不记的话松手会把件弹回原点（`d.last` 就是为这一句存在的）。
      //    🔴 **折回纸面**（第一百一十轮）：`d.last` 的每一处用途（`ghostMove` 那颗 `translate`、
      //    `moveOutOfCell` 的落点、滚动补偿 `d.last.fx += dx/zoom`）全在**纸面**那一层
      //    —— 存成局部那一份的话，转过 90° 时幽灵盒会往垂直方向跑、拖出表外的落点也歪。
      //    ⚠️ 跨页那一支（`across`）只对**顶层件**开 ⇒ 那时 `chain` 恒 `0` ⇒ 折回是原样返回。
      const back = foldVec(d.chain ?? 0, 1, fx, fy);
      d.last = { fx: back.x, fy: back.y };
      // 🔴 跨页那一趟还得记一笔**吸附把这件从「指针底下的位置」拽开了多少**：`endDrag` 换页
      //    那一支是**按 `pt − grab` 重算**的（它不能吃 `last` —— 那是页内位移，搬过去会整体偏
      //    一截）⇒ 不带上这一笔，屏幕上粘住了、松手却落在没粘住的地方。
      d.snapAdj = across ? { x: snapped.x - movedBox.x, y: snapped.y - movedBox.y } : null;
      // 幽灵盒写的是**纸面**位移（`ghostMove` 再按每个节点自己那一份折 —— 见它的注释）
      ghostMove(back.x, back.y);
      // **拖到格子上 ⇒ 记下落点**（松手进那一格，见 `endDrag`）。
      // ⚠️ 只认**单选**：多选一起塞进同一格说不清（尺寸/次序都各说各话）。
      // 🔴 **挪过就得记上**（下面改尺寸那一支有同一句）：`endDrag` 只认这个旗子 ——
      //    少了它，「拖动一件」松手时**一次布局提交都不发生**（`reflow` 的 `hug` 那一趟不跑）。
      //    真机逮到的症状：把邻居从旁边拖开，「撑满剩余」的件**纹丝不动**（它那口宽是
      //    提交那一刻按邻居算的）—— 拖回来的也一样不跟着变，看起来就是「这档不灵」。
      if (far) moved.current = true;
      d.dropPt = pt;
      const spot = pt ? dropTargetAt(pt, single) : null;
      // 🔴 「指针还在不在表里」**每一帧都记**（`endDrag` 读它决定要不要把件从格子里拿出来）：
      //    `spot` 非空就说明指针压在**某张表**上（含它自己那一格 ⇒ `own`）。
      //    多选恒记 `true`：一起进一格说不清，一起拿出来更说不清。
      overTable.current = single ? !!spot : true;
      const drop = spot && !spot.own ? spot : null; // 「它自己那一格」不是落点
      const key = drop ? `${drop.tableId}:${drop.r}:${drop.c}` : '';
      if (key !== dropKey.current) {
        dropKey.current = key;
        dropRef.current = drop ? { elId: single, tableId: drop.tableId, r: drop.r, c: drop.c } : null;
        setDropCell(drop ? { tableId: drop.tableId, r: drop.r, c: drop.c } : null);
      }
      // 🔴 **插入位**：Flow 页上拖单件时，按指针算「插到第几位」并画一条线。
      //    松手只把这件插进去，其它件的相对次序不动（见 `reorderPageAt`）。
      //    只在同一页、页面级、单件、不落进表格格、且这份文档有阅读序时算。
      const usesOrder =
        modelRef.current.setup?.colFit === true
        || modelRef.current.elements.find((e) => e.order !== undefined) !== undefined;
      const slot =
        usesOrder && single && pt && !off && !across && !drop && pt.page === (d.page ?? 0)
          && setupOfPage(modelRef.current, pt.page).flow === true
          ? flowInsertTarget(
              modelRef.current.elements.filter((e) => e.page === pt.page && !e.pinned && !parentOf(e.id)),
              colsOf(pt.page),
              (() => {
                const g = geoOf(pt.page);
                return { left: g.margin.left, top: g.margin.top, width: g.contentW, height: g.contentH };
              })(),
              { x: pt.x, y: pt.y },
              single,
            )
          : null;
      const slotAt = slot ? { ...slot, page: pt!.page } : null;
      const slotKey = slotAt ? `${slotAt.page}:${slotAt.index}:${slotAt.x}:${slotAt.y}:${slotAt.w}` : '';
      if (slotKey !== flowSlotKey.current) {
        flowSlotKey.current = slotKey;
        flowSlotRef.current = slotAt;
        setFlowSlot(slotAt);
      }
      // 🔴 **指针当下在哪 ⇒ 交给贴边连续滚动那一趟**（第一百轮）：这里只**记下来**，真正逐帧
      //    滚的是 `edgeAt` 那个 effect —— 指针贴住边缘不动时没有 `pointermove`，靠事件滚不动。
      //    ⚠️ 放在**最后**：先算完这一帧的落点（含 `dropCell`），再让视图动；滚动那一趟每写一次
      //    `scrollTop` 都会当场调 `scrollFix` 把这一件的位移补回来、**再回头调一次本函数**
      //    （顺序见那个 effect），所以「内容从指针底下滚过去」不会把这件甩掉。
      edgeAt.current = { x: cx, y: cy };
    },
    [delta, ctxOf, parentOf, showGuides, ghostMove, pointAt, dropTargetAt, paperOriginOf, colsOf, geoOf],
  );
  /** 🔴 **每画一次就刷新一次**（不放进依赖表：`moveAtRef` 恒等，贴边滚那个 effect 只在
   *  `dragging` 变的时候才该起，见它上面那条注释）。 */
  useEffect(() => {
    moveAtRef.current = applyMoveAt;
  }, [applyMoveAt]);

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      // 按住空格拖：**只滚视口**，一个元素都不碰（`drag.current` 这时是空的）
      if (pan.current) {
        const host = hostRef.current;
        if (host) {
          host.scrollLeft = pan.current.left - (e.clientX - pan.current.x);
          host.scrollTop = pan.current.top - (e.clientY - pan.current.y);
        }
        return;
      }
      // **拖列分界线**：只改表自己的列宽，一个元素都不碰（`drag.current` 这时是空的）。
      // 🔴 **改哪几行看快照里那几行**（`cd.rows`）：选了格子就只有那几行动，**其余行原样写回**
      //    ⇒ 用户口径「只改选中的那一格，其它的被拉伸或被挤压」（挤压发生在**同一行**里）。
      //    每一行各自算自己的 `room`（那一行的两列之和）与夹取 —— 各行的列宽本来就可以不一样。
      const cd = colDrag.current;
      if (cd) {
        // 🔴 **转过之后：屏幕上的横向位移要先折进表自己那一轴**。热条是画在转过之后的表上的，
        //    指针划过屏幕的位移与「列宽变了多少」之间差一个 `R(-θ)`。折完只取 `.x`
        //    （这条手势本来就只走横向那一轴）。
        //    ⚠️ 不折的症状：拖 90° 那张表的分界线，**竖着**拖屏幕列宽才会变（手感整个错位）。
        const raw = (e.clientX - cd.startX) / zoomRef.current;
        const dx = cd.ang ? rotAbout(0, 0, -cd.ang, raw, 0).x : raw;
        const cwByRow = cd.cwByRow.map((v) => [...v]);
        let moved = false;
        for (const r of cd.rows) {
          const v = cwByRow[r];
          // 相邻两列之间那点宽度来回搬：左列吃 `room` 里的多少。两边各留 `TABLE_MIN_COL`。
          const room = v[cd.i - 1] + v[cd.i];
          const lo = TABLE_MIN_COL;
          const hi = room - TABLE_MIN_COL;
          let left = Math.round(Math.max(lo, Math.min(v[cd.i - 1] + dx, hi)));
          // **吸回邻居那条线**（用户口径 2026-10-11「拖回来达到很近的距离能重新合成一根」）：
          // 手离它 `TABLE_SNAP_COL` 以内 ⇒ 这一行直接落在它上面，两段当场并成一根
          // （`xAt` 相等 ⇒ 热条并、格线也并；松手时 `endDrag` 再把逐行那一份收回成 `colW`）。
          // ⚠️ 吸过去的那个值自己要站得住（`lo..hi` 之内）—— 站不住就还是按手拖到哪儿算哪儿，
          //    绝不为了「吸」而越过最小列宽（那一列就再也拖不回来了）。
          if (cd.anchorX !== null) {
            const target = cd.anchorX - v.slice(0, cd.i - 1).reduce((a, x) => a + x, 0);
            if (Math.abs(left - target) <= TABLE_SNAP_COL && target >= lo && target <= hi) left = target;
          }
          if (left === v[cd.i - 1]) continue;
          v[cd.i - 1] = left;
          v[cd.i] = room - left;
          moved = true;
        }
        if (moved) {
          // 第一帧不 merge：把拖动前那一版压进 `past`，之后每帧 merge ⇒ 整场一步（见 `colDrag` 的注释）
          const patch = cd.whole ? { colW: cwByRow[cd.rows[0]] } : { colWByRow: cwByRow };
          onEdit(updateEl(model, cd.id, patch as never), { merge: cd.pushed === true });
          cd.pushed = true;
        }
        return;
      }
      // **拖行分界线**：只改**挨着这条线的那一行**（分界线**上面**那一行），其余的**一个像素不动**，
      // 表格的高跟着走（`drag.current` 这时是空的 —— 一个元素都不碰）。
      // 🔴 **用户口径 2026-10-13 第一百一十三轮**：「表格改变行高的时候，**不要改变其它行**，
      //    让表格被推着走」—— 作废第八十轮 §一 那条「相邻两行互相借、表框高一个像素不动」：
      //    真机上读起来是「拖上面那行、**下面那行跟着塌**」。这一条与**拖表格下边缘那颗 `s` 锚点**
      //    同一个脾气（`frameResizePatch` 的纵轴：挨边那一行独自吃下位移），
      //    只是挨边的可能是**中间任意一行**。
      // 🔴 **写进去的一定还原得回来**（`rowHeightsOf` 逐行 == 写进去的那一份）：
      //    `ΣrowH` 就是写进去的 `h`、逐行 `rh ≥ base` ⇒ 占比支里 `share_i = h·rh_i/Σrh = rh_i`，
      //    一行都不被钉 ⇒ 幂等，松手不需要任何收敛（算法与那两条不变量都在 `rowHeightPatch` 上）。
      // ⚠️ **往上拖停在那一行的内容地板上**（不是「拖不动」：表高跟着缩回地板那一份）。
      // ⚠️ **只有一行**的表没有这条边界（把手压根不画）⇒ 这一支进不来。
      const rd = rowDrag.current;
      if (rd) {
        // 🔴 与列宽逐条对称：屏幕上的竖直位移折进行那一轴，只取 `.y`。
        const raw = (e.clientY - rd.startY) / zoomRef.current;
        const dy = rd.ang ? rotAbout(0, 0, -rd.ang, 0, raw).y : raw;
        const a = rd.i - 1; // 分界线**上面**那一行（手拖的就是它）
        // 🔴 底是**按下那一刻的快照**（`rd.rh` / `rd.base`），不是当前画出来的那一份 —— 现算的话
        //    每一帧都在上一帧的结果上再挪一次（手往下拖、线会自己往下跑，第六十五轮那条老坑）。
        const { h, rowH } = rowHeightPatch(rd.rh, rd.base, a, rd.rh[a] + dy);
        if (rowH[a] !== rd.rh[a]) {
          // 第一帧不 merge：把拖动前那一版压进 `past`，之后每帧 merge ⇒ 整场一步（与列宽同一条）
          onEdit(updateEl(model, rd.id, { h, rowH } as never), { merge: rd.pushed === true });
          rd.pushed = true;
        }
        return;
      }
      const d = drag.current;
      if (!d) {
        // **没在拖任何东西** ⇒ 记一笔「指针底下是哪张表」（没选中任何东西时把手靠它才出得来，
        // 见 `handTable`）。只有**换了一张表**才 `setState`：同一张表里逐帧 set 等于逐帧整页重画。
        const hid = tableUnderPointer(e.target);
        if (hid !== hoverTableRef.current) {
          hoverTableRef.current = hid;
          setHoverTableId(hid);
        }
        // **连接点跟着 hover 显隐**（用户口径第九十九轮，见 `portsHover`）——
        // 与上面那张表排在一起：两件事都是「指针底下是什么」，都要在**没在拖**的时候问。
        portsHover(topTextUnder(e.target));
        return;
      }
      const { dx, dy } = delta(e);
      const ids = new Set(d.orig.keys());

      // 🔴 **拖连通把手**（第八十七轮）：这一档**什么都不挪** —— 只认「指针底下是哪一件文字」，
      //    好让松手时把源头连上去（高亮与那句提示也就靠它）。
      //    ⚠️ 这一支**不调 `showGuides`**：连通与对齐线无关，画出来只会误导
      //    （手指在别处，屏幕上却弹一排线）。
      if (d.mode === 'link') {
        // 两句话，与移动那一支**同构**（第一百零三轮「连接节点也改成连续滚动，和拖动元件同理」）：
        //  ① 按指针**当下**压着的位置算一次命中（高亮、那句提示、松手要连谁，全在这一份里）；
        //  ② 把指针**当下**的屏幕坐标记进 `edgeAt` —— 贴到上/下沿时由那一趟 rAF 逐帧滚，
        //     滚完它自己会**再调一次** `applyLinkHover`（指针不动、内容从它底下滚过去了）。
        //  ⚠️ 顺序别换：先算命中再记坐标，与移动那一支的「先 `applyMoveAt` 再交 `edgeAt`」一致
        //     （坐标那一句只是给下一帧的滚法用的，当帧的命中不该等它）。
        applyLinkHover(e.clientX, e.clientY);
        edgeAt.current = { x: e.clientX, y: e.clientY };
        return;
      }

      if (d.mode === 'move') {
        applyMoveAt(e.clientX, e.clientY);
        return;
      }

      moved.current = true;
      // 改尺寸：只对**主选**那一个（多选同时改尺寸的语义含糊，第一期不做）
      const [id, box0] = [...d.orig.entries()][0];
      const el0 = findEl(model, id);
      // 🔴 **拖四个角 ≡ 等比缩放**（用户口径 2026-10-11 第八十三轮「所有组件：拖动四个角是需要等比缩放」）；
      //    四条边中点照旧「只改那一轴」。比例基准取**这一场手势开始时**那一帧（`d.orig`）——
      //    拿上一帧当基准的话，逐帧累乘会让比例一路漂（拖得越久歪得越多）。
      const corner = d.handle.x !== 0 && d.handle.y !== 0;
      // 🔴 **比例基准取 `pointerdown` 冻下来的那一份**（`d.base`；表格是「画出来那一帧」、
      //    别的件就是 `orig`）。**绝不在这一帧现算** —— 现算拿到的是上一帧写回去的结果，
      //    而下面 `dragged` 里那个 `dx` 是**从手势起点算起的总位移** ⇒ 两笔叠起来变成
      //    「每帧再加一遍总位移」，真机上表现为**拖角越拖越飞**（拖 60px 放大 150px）。
      const base: ISnapBox = d.base ?? box0;
      // 🔴 **转过之后：指针的位移先折进这一件自己的坐标系**（能转的见 `ROTATABLE_KINDS`）。
      //    位移是个**向量** ⇒ 绕哪儿转都一样，所以这里直接绕原点折，
      //    不必先算出件心。下面那一整套轴对齐算式（等比、地板、只改挨边那几列）一个字都不用改：
      //    它们吃的是**没转过那一套**坐标，算完再由 `rotAnchorShift` 把框铆回纸面。
      const ang = el0 && ROTATABLE_KINDS.has(el0.kind) ? elAngleOf(el0) : 0;
      // 🔴 **折进件自己坐标系的那个角 ＝ 外面套着的表 ＋ 它自己**（第一百一十轮）：位移是
      //    **向量** ⇒ 只认角度、不认圆心，两次旋转直接相加（见 `foldVec`）。格里那一件的锚点
      //    就住在转过的那张表的内壳里，只折自己那一份 ⇒ 拖角往垂直方向长。
      //    ⚠️ 下面 `rotAnchorShift` 认的仍是**它自己**那一份 `ang`：那一趟管的是「件在**它爸爸
      //    那一层**里转着长，对面那条边别在父层里滑走」，而外层表的角属于**更外面**那一层
      //    —— 顶层的件两者相等 ⇒ 与从前逐字节一样。
      const dl = foldVec(chainAngleOf(el0?.id ?? '') + ang, -1, dx, dy);
      const dragged: ISnapBox = {
        x: d.handle.x < 0 ? base.x + dl.x : base.x,
        y: d.handle.y < 0 ? base.y + dl.y : base.y,
        w: d.handle.x < 0 ? base.w - dl.x : d.handle.x > 0 ? base.w + dl.x : base.w,
        h: d.handle.y < 0 ? base.h - dl.y : d.handle.y > 0 ? base.h + dl.y : base.h,
      };
      // 角那一趟**只吸主导那条边**（两条轴都吸的话辅助线会说谎：画着线却没停在那根线上），
      // 并带上表格自己的地板 —— 撞上去就**整体**停在那一档，比例不破。
      // 🔴 **转过头的那一件不吸附、也不画参考线**：纸面上这些线全是**轴对齐**的，
      //    而转过之后哪条边都不再与它们平行 —— 真画出来就是「画着线却没停在那根线上」，
      //    比不画更坏。吸附本身也没意义：吸到的是**没转过那一套**里的位置，与屏幕上看到的不符。
      //    ⚠️ **不吸附 ≠ 不等比**：`snapCorner` 里裹着两件事（只吸主导那条边 ＋ `lockCornerBox`
      //    按基准锁外形），整支跳过等于**顺手把「拖角＝等比」也扔了**（用户口径 2026-10-11
      //    第八十三轮，**所有组件**）。所以转过这一档改成**只走锁比例那一半**：
      //    喂进去的 `dragged` 已经是折进局部坐标系的量，旋转不改宽高比 ⇒ 锁出来的比例照样对。
      // 🔴 **格里的件同一条**（第一百一十轮）：它自己的 `x/y/w/h` 是**相对那一格**量的，
      //    拿它去比纸面上的候选线本来就不在一个坐标系里（与「移动」那一支同一个 `off`）。
      const off = !!parentOf(id);
      const snapCtx = ctxOf(ids);
      const floors = corner && el0?.kind === 'table' ? frameResizeFloor(el0, d.handle, TABLE_MIN_COL) : undefined;
      const snapped = ang || off
        ? corner
          ? { ...lockCornerBox(base, dragged, d.handle, floors), guides: [] }
          : { ...dragged, guides: [] }
        : corner
          ? snapCorner(base, dragged, d.handle, snapCtx, floors)
          : snapResize(dragged, d.handle, snapCtx);
      showGuides(snapped.guides);
      // 🔴 **表格**：这 8 个锚点**只改挨着那条边的那些格子**（用户口径 2026-10-11 第八十一轮
      //    「拖拽组件的 8 个锚点只需改变四周单元格的长或宽，当前是整体表格在缩放」）。
      //    只写 `w`/`h` 的话 `colWidthsOf`/`rowHeightsOf` 会把**每一**列/行按占比重摊一遍 ——
      //    那就是「整体表格在缩放」。换算全在 `frameResizePatch` 里（纯函数，单测钉着）。
      //    别的元素（文字 / 图片 / 容器…）本来就只改自己那一边，一个字节都不动。
      const frame: ICanvasFramePatch = el0?.kind === 'table'
        ? frameResizePatch(el0, snapped, d.handle, TABLE_MIN_COL)
        : { x: snapped.x, y: snapped.y, w: snapped.w, h: snapped.h };
      // 🔴 **回锚**：上面那一套算式全在「没转过」的坐标系里做，算出来的新框是按**局部轴**长的
      //    —— 直接写回去，那条没被拖的边会**在纸面上滑走**（转 90° 时最明显：拖右边，上边跑掉）。
      //    挪的量就是「对面那条边在新框里的纸面位置 vs 旧框里的」之差。
      //    ⚠️ `ang === 0`（没转过的件、以及所有其余 kind）时它返回 `{0,0}`，与从前逐字节一样。
      if (ang) {
        const s = rotAnchorShift(ang, base, frame, d.handle);
        frame.x += s.x;
        frame.y += s.y;
      }
      // 🔴 **手动改尺寸 ＝ 那一轴交给用户**（用户口径「填回数字＝固定」）。
      //    按**手柄的方向**判是哪一轴：拖左右只落宽那一轴、拖上下只落高那一轴。
      //    不这么做的症状是「拖了半天框自己弹回去」—— 而屏幕上离原因很远。
      //    🔴 **写的是 `'manual'`，不是「清掉」**（2026-10-11 第八十二轮）：清掉＝交还给
      //    「撑满」那一档，而**格子的缺省 `align` 就是撑满** ⇒ 在格子里把图片拖大，
      //    松手当场弹回整格宽（用户口径「图片放到单元格中后，无论哪种模式都应该要支持随意缩放」）。
      //    页面流那边同理：独占一行 + 对齐＝撑满/缺省时也会被拉回整版心。
      //    ⚠️ 老元素没这两个键时**现在会多写一个** —— 只有「用户亲手拖过」的那些件才有，
      //    存量文件一个字节不变。
      // ⚠️ 表格那几份**像素**比例是「有才写」：写 `undefined` 等于删键，那就把表打回按比例摊了。
      const sizePatch: Record<string, unknown> = { x: frame.x, y: frame.y, w: frame.w, h: frame.h };
      if (frame.colW) sizePatch.colW = frame.colW;
      if (frame.colWByRow) sizePatch.colWByRow = frame.colWByRow;
      if (frame.rowH) sizePatch.rowH = frame.rowH;
      if (d.handle.x !== 0) sizePatch.autoW = 'manual';
      if (d.handle.y !== 0) sizePatch.autoH = 'manual';
      onEdit(updateEl(model, id, sizePatch as never), { merge: true });
    },
    // ⚠️ `onCellSel` 留在表里是防着哪天上面改成内联箭头函数（它现在是 hook 里 `useState`
    //    的 setter、恒等）：那一眼看不出来，症状只是「拖了没反应」。
    // ⚠️ `model` 仍然要留着：列宽/行高那两支每帧都要拿**当下**的模型改（它们走的是另一条路，
    //    逐帧提交，见 `colDrag`/`rowDrag`）。`showGuides`/`ghostMove` 都是恒等的 `useCallback`。
    [ctxOf, delta, model, onEdit, onCellSel, showGuides, ghostMove],
  );

  /** 松手收尾。⚠️ `e` 是**可选**的：`onPointerUp` 那一路带着坐标（跨页换页要用它），
   *  窗口那条兜底监听从前不传 —— 第八十七轮起一起递进来（见下面那个 effect）。 */
  const endDrag = useCallback((e?: { clientX: number; clientY: number }) => {
    // **先把幽灵摘掉**（类名 + 两个 CSS 变量），再做别的判定。
    // 🔴 **必须在提交模型之前**：摘晚一步的话，那些节点在被 React 重画之前还带着 translate
    //    —— 屏幕上会闪一下「新位置 + 再挪一次」的双重偏移。
    // ⚠️ 无脑放最前面是安全的：没在拖元素时 `ghostRef` 是空的、视口上也没这两个变量。
    ghostClear();
    // 插入线只属于这一场拖动：先取下来，松手提交时还要用（`flowSlotAtDrop`）
    const flowSlotAtDrop = flowSlotRef.current;
    flowSlotRef.current = null;
    flowSlotKey.current = '';
    setFlowSlot(null);
    // 挪画布松手：只是看过一眼，没改任何东西 —— 别走下面那次「拖完提交布局」
    if (pan.current) {
      pan.current = null;
      setDragging('');
      return;
    }
    // 拖列宽松手：**不动元素、也不提交布局**。改的是表自己的 `colW`，拖动全程那些
    // `merge: true` 的帧已经落进 `present` 了（撤销栈上合成一步，见 `pushHistory`）。
    if (colDrag.current) {
      const cd = colDrag.current;
      colDrag.current = null;
      setDragging('');
      showGuides([]);
      // 🔴 **拖回原位 ⇒ 把逐行那一份收回去**（同一条用户口径的后半截「重新合成一根」）：
      //    每一行画出来都一样了 ⇒ 写 `colW` ＋ **删掉 `colWByRow`** —— 还留着的话模型里是一份
      //    多余的逐行表：两个出口会照它按并集网格摊开（画布上却与规整的表一模一样），
      //    而「规整的表不凭空多出这个键」是这一族的老规矩。
      //    ⚠️ 只在**这一场手势真的写过东西**时做（`cd.pushed`）：按一下没拖也去改模型是没来由的。
      //    ⚠️ `whole` 那一档模型里压根没有这个键 ⇒ `collapsedColWidths` 给 `null` ⇒ 一个字不写。
      if (cd.pushed) {
        const t = findEl(modelRef.current, cd.id);
        if (t?.kind === 'table') {
          const u = collapsedColWidths(t);
          if (u) onEdit(updateEl(modelRef.current, cd.id, { colW: u, colWByRow: undefined } as never), { merge: true });
        }
      }
      return;
    }
    // 拖行高松手：与列宽同一档 —— **不动元素、也不提交布局**。
    // 🔴 行高**不需要** `hug`：单元格那点垂直对齐的富余（`cellContentOffset`）是**渲染那一刻
    //    现算的**（从不写进子件坐标，见 `i-canvas-html.ts`），面板里改行占比走的也是同一条
    //    `edit`（无 `hug`）。表高虽然跟着走（第一百一十三轮），走的也是**写进去的那一份**
    //    `h`/`rowH` —— `ΣrowH === h` 且逐行 ≥ 内容地板 ⇒ `rowHeightsOf` 逐字节还原
    //    ⇒ 没有被 `reflow` 弹回去的余地。
    if (rowDrag.current) {
      rowDrag.current = null;
      setDragging('');
      showGuides([]);
      return;
    }
    const d = drag.current;
    const drop = dropRef.current;
    drag.current = null;
    dropRef.current = null;
    dropKey.current = '';
    setDropCell(null);
    showGuides([]);
    setDragging('');
    // 🔴 **贴边连续滚动**（`move` / `link` 两档共用）那一趟没有自己的循环要停：它的
    //    `requestAnimationFrame` 由 `dragging` 那个 effect 的清理函数收（`setDragging('')`
    //    就在上面），这里只把**指针那份读数**作废 —— 留着的话下一场手势会拿着上一场的
    //    坐标空滚（`edgeAt` 是 ref，清一次管两档）。
    edgeAt.current = null;
    // 🔴 **拖连通点松手**（第八十七轮；本轮起**两颗点都能拖**）：整场手势的**唯一后果**
    //    就在这一下 —— 拖动全程没挪过任何东西、也没提交过模型（与「移动」那一档完全不同）。
    //    · 指着**另一件文字**且校验通过 ⇒ `linkNext`（装不下的字流进下一件；格里的字也算；
    //      **方向看拖的是哪颗点**：拖「出」＝本件流出去，拖「入」＝那一件流进本件）；
    //    · 指针底下**什么都没有**（灰底、纸沿外）且这一下真的拖过 ⇒ `cutAt`（断开）
    //      —— **两颗点同一个动作**（口径「保持现在这套（两端一个动作）」）；
    //    · 其余一律**什么都不做**：图片 / 表格 / 接不上的文字 / 拖回自己身上 / 原地松手
    //      （见 `linkTo.current` 那三档的注释）。
    //    ⚠️ **一次非 merge 的 `edit`**：整场手势合成**一步**撤销（与格子那两支同一条）。
    //    ⚠️ 走 `hug: true`：连通之后**当场**就得把字重新分下去（否则要等下一次打字才生效）。
    //    ⚠️ 模型没变（`linkNext`/`cutAt` 原样返回）时一个字节都不写 —— 比如本来就没连着、
    //      或者又连了同一条（那两个函数自己判掉）。
    if (d?.mode === 'link') {
      const src = [...d.orig.keys()][0];
      const dir = d.dir ?? 'out';
      const act = linkTo.current;
      linkTo.current = { kind: 'none' };
      linkKey.current = '';
      setLinkUI(null);
      if (!src || act.kind === 'none') return;
      const m = modelRef.current;
      // 🔴 **连通的方向按拖的那颗点定**：拖「出」⇒ 本件流出去（`linkNext(本件, 落点)`）；
      //    拖「入」⇒ 落点流进本件（`linkNext(落点, 本件)`，口径「让那一件流进我（对称）」）。
      // ⚠️ **断开那一档与方向无关**：两颗点拖到空白处都是 `cutAt(本件)`
      //    （口径「保持现在这套（两端一个动作）」）—— 别顺手改成「按方向只剪一头」。
      const next =
        act.kind === 'link' && act.id
          ? dir === 'in'
            ? linkNext(m, act.id, src)
            : linkNext(m, src, act.id)
          : cutAt(m, src);
      if (next !== m) onEdit(next, { hug: true });
      return;
    }
    // **拖到格子上松手 ⇒ 进那一格**：一次**非 merge** 的 `edit`，
    // 与拖动全程那些 merge 帧合成**一步**撤销（整场拖动只撤销得回来一次）。
    if (d?.mode === 'move' && drop) {
      const next = moveIntoCell(modelRef.current, drop.elId, drop.tableId, { r: drop.r, c: drop.c });
      if (next !== modelRef.current) {
        moved.current = false;
        onEdit(next, { hug: true });
        // 落进去的那一格**选上**：接着往同一格里加第二件时落点才是对的（元素库认它）。
        onCellSel({ tableId: drop.tableId, ranges: [{ r0: drop.r, c0: drop.c, r1: drop.r, c1: drop.c }] });
        return;
      }
    }
    // **从格子里拖到表外松手 ⇒ 把它拿出来**（用户口径 2026-10-11「拖入单元格的元件拖不出来了」）。
    //  只有一种情形走这儿：按下的是**单选**的一件、松手时指针**不在任何表里**（`overTable` 为假）。
    //  ⚠️ 与上面那一支互斥：指针在表里（哪怕是它自己原来那一格）⇒ `dropTargetAt` 非空。
    //  ⚠️ 判「它到底住不住在格子里」交给 `moveOutOfCell`（不在格子里就原样返回 ⇒ 对象身份没变
    //     ⇒ 下面的 `onEdit` 一个字节都不写），这里不另算一遍。
    const solo = d && d.mode === 'move' && d.orig.size === 1 ? [...d.orig.keys()][0] : '';
    if (solo && d?.last && !overTable.current) {
      const next = moveOutOfCell(modelRef.current, solo, { x: d.last.fx, y: d.last.fy });
      if (next !== modelRef.current) {
        moved.current = false;
        onEdit(next, { hug: true });
        // 它已经不在任何格子里了 ⇒ 把格选区放掉：还留着的话，右栏与元素库下一件东西会落进那个空格
        onCellSel(null);
        return;
      }
    }
    // **拖完松手 = 一次布局提交**：文字件这时才长到内容该有的高度。
    // ⚠️ 拖动**每一帧不撑**（`hug:false` 那条路）—— 否则每移动一像素框就被撑回去，屏幕上一直抖。
    // ⚠️ 只挪过东西才提交：单纯点一下也会走到这儿（`drag.current` 为空时不动）。
    //
    // 🔴 **位置是这一刻才写进模型的**（拖动全程只写 CSS 变量，见 `ghostStart`）——
    //    所以这里必须**按 `d.orig`（按下那一刻的起始框）＋ 最后一帧的 `d.last`（吸附之后的位移）
    //    重新拼一份**，而不是像从前的 resize 那样直接提交 `modelRef.current`
    //    （那份里根本没有这一次的位移，直接提交 = **松手弹回原位**）。
    //    ⚠️ 一帧都没动过（点一下）⇒ `last` 是 0/0 或压根没有 ⇒ `next === modelRef.current`
    //    ⇒ 下面那句 `onEdit` 一个字节都不写（`moved.current` 那道闸本来就拦着）。
    //    ⚠️ 用 `d.orig` 的**起始框**当锚、而不是「上一帧的位置」：与列宽/行高同一条铁律
    //    （拿上一帧当锚会一帧叠一次，手停住件还在跑）。
    if (moved.current) {
      moved.current = false;
      let next = modelRef.current;
      const last = d?.last;
      if (d?.mode === 'move' && last) {
        // 🔴 **跨页换页**（用户口径 2026-10-12 第八十七轮「跨页自动换页」）：松手那一刻指针落在
        //    **另一页**的纸上 ⇒ 这一件改归那一页。三条边界：
        //    · **只认单选**（与「拖进格子只认单选」同一条）：多选一起换页说不清尺寸与次序；
        //    · 落在**灰底**（两张纸之间的缝）⇒ `pointAt` 给 `null` ⇒ 照旧按位移走、**不换页**
        //      （这就是「凭空换页」的阴性对照）；
        //    · 坐标按**按下那一刻冻住的抓取偏移**重算，不按 `last`：`last` 是页内位移、还叠过
        //      本页的线，搬到另一页上会整体偏一截（偏的量正是两张纸的相对位置）。
        //    🔴 **吸附另外补一笔**（`d.snapAdj`，第一百零二轮）：拖动中跨到另一页上时，
        //      `applyMoveAt` 已经**按指针那一页**重算过吸附、线也画在那张纸上了 ——
        //      而这里是从指针坐标**重算**落点的（上一条说的原因），重算的那份**没有吸附**。
        //      不带上这一笔 ⇒ 屏幕上粘在乙的上沿、松手却落在指针底下（差最多 `SNAP_PX`＝6px）。
        //      ⚠️ 量的基准是**目标页**里那个 `movedBox`（与 `applyMoveAt` 里同一个式子），
        //        所以直接加在这儿就对齐了；不跨页时它是 `null` ⇒ 这一支本来就进不来。
        //    ⚠️ 优先用**事件**那一刻的指针（`onPointerUp` 带坐标，比最后一帧新）；收不到事件
        //      （窗口那条兜底监听）才退回 `d.dropPt` —— 这条兜底监听第八十七轮起把
        //      `PointerEvent` 一起递进来了。
        const dropPt = (e ? pointAt(e) : null) ?? d.dropPt;
        const solo = d.orig.size === 1 ? [...d.orig.entries()][0] : null;
        const cross =
          !drop && dropPt && solo && d.grab && dropPt.page !== d.page
            ? { pt: dropPt, id: solo[0] }
            : null;
        if (cross && d.grab) {
          next = updateEl(next, cross.id, {
            page: cross.pt.page,
            x: cross.pt.x - d.grab.ox + (d.snapAdj?.x ?? 0),
            y: cross.pt.y - d.grab.oy + (d.snapAdj?.y ?? 0),
          });
        } else {
          // 🔴 **逐件各折各的**（第一百一十轮）：`last` 是**纸面**位移，而每一件的 `x/y` 是
          //    在**它自己那一层**里量的 —— 外面套着一张转过的表时，这两者之间差一个转置
          //    （见 `foldVec`）。多选一起拖时几件可能住在不同的表里（甚至一张转一张不转），
          //    所以折的角度**按每一件自己的链取**，别拿主选那一件的一份糊弄所有人。
          //    ⚠️ 站在页面上的件（绝大多数）链角恒 `0` ⇒ `foldVec` 原样返回，与从前一样。
          for (const [id, o] of d.orig) {
            const f = foldVec(chainAngleOf(id, modelRef.current.elements), -1, last.fx, last.fy);
            next = updateEl(next, id, { x: o.x + f.x, y: o.y + f.y });
          }
        }
      }
      // 🔴 **拖完按新位置更新 `order`**（用户口径 2026-10-19：「留 order，拖拽实时更新」）：
      //    换纸张/改栏数时靠 `order` 重新流；手动拖动松手后，这一页按新位置重算阅读序。
      //    只对识别导入的文档（`colFit` 或已经有 order）做 —— 普通手工文档不凭空长 order。
      //    🔴 **单件拖动走插入位**（`flowSlotAtDrop`）：只把这一件插到现有序列表的第 N 位，
      //    其它件的相对次序一个不动。拿最终 x/y 重算整页（`reorderPageFromGeometry`）会让
      //    同页别的件也跟着重排，这正是「很难放到想要的位置」的那一半。
      const usesOrder =
        next.setup?.colFit === true || !!next.elements.find((e) => e.order !== undefined);
      if (usesOrder && d) {
        const pages = new Set<number>();
        for (const id of d.orig.keys()) {
          const at = findEl(next, id);
          if (at) pages.add(at.page);
        }
        const movedId = d.orig.size === 1 ? [...d.orig.keys()][0] : null;
        for (const p of pages) {
          if (flowSlotAtDrop && movedId && flowSlotAtDrop.page === p) {
            // 与拖动中算插入位时同一份候选（页面级、未钉住）；嵌套件不参与排序
            const pageEls = next.elements.filter((e) => e.page === p && !e.pinned && !parentOf(e.id));
            next = reorderPageAt(next, p, movedId, flowSlotAtDrop.index, new Set(pageEls.map((e) => e.id)));
          } else {
            next = reorderPageFromGeometry(next, p);
          }
        }
      }
      onEdit(next, { hug: true });
    }
  }, [onEdit, onCellSel, ghostClear, showGuides]);

  useEffect(() => {
    // ⚠️ 事件要**递进去**（第八十七轮）：跨页换页认「松手那一刻指针在哪一页」，
    //    不传的话只能用最后一帧的 `d.dropPt`（手一甩就比真实落点旧一帧）。
    const up = (ev: PointerEvent) => endDrag(ev);
    window.addEventListener('pointerup', up);
    // ⚠️ 卸载时**没有**循环要收：贴边滚那一趟是 `requestAnimationFrame`，挂在 `dragging`
    //    那个 effect 上 —— 窗口那条 `pointerup` 也由 `endDrag` 的通用清理兜着。
    return () => window.removeEventListener('pointerup', up);
  }, [endDrag]);

  /* ------------------------------ 键盘 ------------------------------ */

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 正在就地改字时键盘归输入框（否则打空格就删元素）。
      // ⚠️ 用 `isTyping` 而**不是** `tagName === 'INPUT'`：就地编辑框是 contenteditable
      //    （TipTap），只认 INPUT/TEXTAREA 的话正在打字时 Delete 会把元素删掉。
      if (isTyping(e.target) || isTyping(document.activeElement)) return;
      const mod = e.ctrlKey || e.metaKey;
      // ⚠️ 撤销/重做**不受「有没有选中」限制** —— 上面那句 `if (!selected.length) return`
      //    若排在前面，删完元素（选中已清空）就再也撤不回来了
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) onRedo();
        else onUndo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        onRedo();
        return;
      }
      // 🔴 **粘贴要排在「没选中就早退」之前**（用户 2026-10-16：「选中元件复制后取消选择后，再粘贴
      //    没有反应」）—— 复制需要选中、**粘贴不需要**（剪贴板住在模块级，与选中无关 ✗）。这一支
      //    原先插在早退之后 ⇒ 一取消选择，粘贴就再也走不到 ✗。
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        if (!clipBoard.length) return;
        e.preventDefault();
        // 落到**当前页**（`page` 是这一层的 prop）；换新 id、整体挪 8px、容器里的子件递归换 id
        onEdit(pasteEls(model, page, clipBoard));
        return;
      }
      if (!selected.length) return;
      const step = e.shiftKey ? 10 : 1;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        onEdit(removeEls(model, selected));
        onSelect([]);
        return;
      }
      // 🔴 **复制 / 粘贴**（用户口径 2026-10-16：「ick 也要实现复制/粘贴，去掉当前的 ctrl+d 功能」）
      //    —— 原来那一档是 `Ctrl+D`（`duplicateEl`，浅拷贝），去掉它、换成这一对。
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        // **深拷贝**存进剪贴板：浅拷贝的话，源件随后被改或删，剪贴板会跟着一起变（粘出来不是当初那份）
        const picked = selected.map((id) => findEl(model, id)).filter((x): x is ICanvasEl => !!x);
        if (!picked.length) return;
        e.preventDefault();
        clipBoard = JSON.parse(JSON.stringify(picked)) as ICanvasEl[];
        return;
      }
      const nudge: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      const d = nudge[e.key];
      if (d) {
        e.preventDefault();
        let next = model;
        for (const id of selected) {
          const el = findEl(model, id);
          if (el) next = updateEl(next, id, { x: el.x + d[0], y: el.y + d[1] });
        }
        onEdit(next);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [model, onEdit, onRedo, onSelect, onUndo, selected]);

  /** 空格的按下/抬起（见 `panReady` 那段注释） */
  useEffect(() => {
    const setPan = (v: boolean) => {
      panReadyRef.current = v;
      setPanReady(v);
    };
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      if (isTyping(e.target) || isTyping(document.activeElement)) return;
      // 🔴 **重复的那些也必须拦**（用户口径 2026-10-09：「按下 space 就自动滚到底了」）。
      //    浏览器给空格键的默认动作是**往下翻一屏**（跟 PageDown 一样）。
      //    原先这条守卫写成 `if (e.code !== 'Space' || e.repeat) return` —— 长按产生的重复事件
      //    在 `preventDefault` **之前**就 return 了：第一次按下拦住，后面每一个都漏过去。
      //    按住半秒就是三屏（≈2400px），正好落到「最后一页的底」。
      //    现在把顺序倒过来：**先拦默认动作，再决定要不要重复设抓手**（重复设没有意义）。
      e.preventDefault();
      if (e.repeat) return;
      setPan(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setPan(false);
    };
    const blur = () => setPan(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);

  /** 翻页器指到某一页 ⇒ 把它滚进视野。
   *  连着画之后「当前页」只剩一个用处：**插入落在哪一页** + 面板上那个「1 / 3」看的是谁。 */
  useEffect(() => {
    const host = hostRef.current;
    const paper = host?.querySelector(`.ice-paper[data-page="${page}"]`) as HTMLElement | null;
    if (!host || !paper) return;
    const hr = host.getBoundingClientRect();
    const pr = paper.getBoundingClientRect();
    // 🔴 **只在整页都不在视野里时才滚**（用户口径：「选中页面不要跳到顶部」）——
    //    判据不能用「页顶不在视野里」：用户在这一页里往下滚过之后，页顶**本来就在上面**，
    //    那种写法等于「点一下页面就弹回它的顶端」。露着一条边就说明他正看着这一页，别动。
    // ⚠️ 拿屏幕坐标算（`zoom` 之下布局坐标不是这个数）
    const visible = pr.bottom > hr.top + 8 && pr.top < hr.bottom - 8;
    if (!visible) host.scrollTop += pr.top - hr.top - 16;
  }, [page, pages]);

  /** 🔴 **打字那一趟，版面跟着走，视野也跟着走**（用户口径 2026-10-10：「要所见即所得」）。
   *
   *  就地改字那一趟现在是 `hug: true`（见下面 `CanvasRichField` 那段注释）：这一件按内容长高、
   *  下面的件顺移 —— 它**越长越高，越过版心底时 `packRows` 会把这一行整行推到下一页**，
   *  编辑框跟着挪到下一页去。这一趟就是把「框已经不在视野里」这件事接住：**把光标那一行拉回视野**。
   *  ⚠️ 不接的话，用户就在看不见的地方继续打字 —— 那正是从前选 `hug: false` 的理由
   *  （「越过底线就把编辑框甩到下一页去」）：现在改成**甩出去就跟过去**，而不是不撑高。
   *
   *  🔴 **关注点是光标那一行，不是整个框**：框会长得比视口还高（那正是它的常态），
   *  按框的下沿滚会把框顶连同光标一起顶出去。
   *  ⚠️ **选区必须落在就地框里才算数**：这是防「刚进编辑态时 `getSelection()` 还是
   *  画布上那处旧选区」—— 拿它算一下就会平白把版面滚跑。判据看的是**选区的节点在不在框里**
   *  （`box.contains`），**不是**矩形在不在框的矩形里：打字打出来的框比视口还高，光标
   *  永远落在框的矩形里 —— 那个判据恒真，等于没判。
   *  ⚠️ **折叠光标落在空行里时，Chrome 给的是「全零」矩形**（不是「0 高的一条线」）——
   *  实测 2026-10-10：内容 `<p><br class="ProseMirror-trailingBreak"></p>`，
   *  `startContainer` 就是那个 `<p>`、`getRangeAt(0).getBoundingClientRect()` 与
   *  `getClientRects()` **全是空的**。而按回车换行正是打字最常见的动作 —— 把它当成
   *  「没有光标」就会退回「只保证框露在视野里」，而光标正在那个两千多像素高框的**下沿**
   *  （用户盲打）。所以这里退一步：**用光标所在那个空块的矩形**（空段落自己的矩形是好的，
   *  实测一行 h=20）。别拿 `height > 0` 当有效性判据同理；也别拿 `top > 0` —— 光标被滚到
   *  视口**上方**时 `top` 是负的，那正是要把它拉回来的情形。
   *  有效性只判「有矩形、且不是全零」（全零 ＝ 这个节点根本没渲染出盒子）。
   *  实在量不到就退回框自己（只保证框露在视野里）。
   *  ⚠️ **看得见就一个像素都不动**（留 28px 边距）：每按一个字都硬滚一下，会与浏览器
   *  自己那次「把光标带进视野」互相打架，屏幕上就是抖。 */
  useEffect(() => {
    if (!editing) return;
    const host = hostRef.current;
    const box = host?.querySelector('.ice-rf') as HTMLElement | null;
    if (!host || !box) return;
    const hr = host.getBoundingClientRect();
    const br = box.getBoundingClientRect();
    const PAD = 28;
    /** 有效 ＝ 有矩形、且**不是全零**（全零 ＝ 这个节点根本没渲染出盒子） */
    const usable = (r: DOMRect | null): r is DOMRect =>
      !!r && !(r.top === 0 && r.left === 0 && r.width === 0 && r.height === 0);
    const sel = window.getSelection();
    const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    // 选区落在就地框里 ⇔ 它真的在编辑这一件（画布上那处旧选区会被这一条挡掉）
    const inBox = !!(range && box.contains(range.startContainer));
    let cr: DOMRect | null = inBox ? range!.getBoundingClientRect() : null;
    if (inBox && !usable(cr)) {
      const n = range!.startContainer;
      const blk = (n.nodeType === 1 ? n : n.parentElement) as HTMLElement | null;
      const edit = box.querySelector('.ice-rf-edit');
      // 只认**空行**那一块（有字的话上面那次量得出来）；块不能就是编辑根自己（那是整篇）
      if (blk && edit && blk !== edit && !blk.textContent) cr = blk.getBoundingClientRect();
    }
    const hasCaret = usable(cr);
    // 落不到框里 ⇒ 只认框自己；框也比视口高 ⇒ 认它的**上沿**（框顶露出来，用户在打字的那一头
    // 由框内那层滚动管 —— 认下沿反而会把框顶顶出去）
    const top = hasCaret ? cr!.top : br.top;
    const bottom = hasCaret ? cr!.bottom : Math.min(br.bottom, br.top + hr.height * 0.8);
    if (bottom > hr.bottom - PAD) host.scrollTop += bottom - (hr.bottom - PAD);
    else if (top < hr.top + PAD) host.scrollTop -= hr.top + PAD - top;
  }, [editing, model]);

  /* ------------------------------ 渲染 ------------------------------ */

  // 页码要**当页**的上下文（页号不进模型）—— 与落盘那份 HTML 是同一个口径（见 `renderModel`）
  /** **一页一份、一片一件**的元素 HTML（连着画：每张纸里放自己那一页的件）。
   *  ⚠️ 页码要**当页**的上下文（页号不进模型）—— 与落盘那份 HTML 同一个口径（见 `renderModel`）。
   *
   *  🔴 **为什么是「一片一件」而不是一整串**（用户口径 2026-10-12 第八十五轮：「文字组件：选中的
   *  位置与尺寸，双击进入编辑还有一个位置与尺寸，这两个数据应该是共享的」＋「还包含层级」）：
   *  就地编辑框得**插在编辑那一件自己的座次上** —— `.ice-body` 自己**不是层叠上下文**
   *  （只有 `position:absolute`、没有 z-index），所以 `z-index` 没设的那些件**完全按树序画**，
   *  「插在谁后面」就是「画在谁上面」。分片之后编辑框与元素**逐点同层**：在它上面的件照样盖住它、
   *  在它下面的照样被它盖住（旧写法把它写成 `z-index:1000020` 一律浮在最上面 —— 双击改字时
   *  那一件会跳到所有件的最上层，与画布排的版对不上，正是用户报的那一条）。
   *  ⚠️ 分片只多两个**不画东西的 `<div>`**（`.ice-frag` 没有尺寸、也不是层叠上下文），
   *  元素仍是 `.ice-body` 的绝对定位后代 —— 坐标、命中判定、拖动那些一行都不用改。 */
  /** **正在就地改字的那一件**（只在文字件上进编辑态 —— 编辑层只给文字件画）。
   *
   *  🔴 它自己那一份要**不画字**（`hideTextOf`）：编辑层是浮在**同一格**上的另一份 DOM，
   *  两处都画就是**双影** —— 编辑框改成透明的之后（用户口径「与元素框逐点相同」，见
   *  `CanvasRichField`），底下那件自己的旧字会**原样透出来**（真机实测：打一个字母，
   *  新旧两份字并排在框里）。⚠️ 只隐藏字：框、`data-el-id`、命中区都还在原地。
   *  ⚠️ 格里的件同样压得住：这一份 ctx 会顺着 `tableLayoutHtml` 传进格子里去。 */
  const hideTextId = editing && findEl(model, editing)?.kind === 'text' ? editing : undefined;

  const bodyPartsByPage = useMemo(
    () =>
      Array.from({ length: pages }, (_, p) => {
        // **页眉页脚跟正文一起画**（所见即所得）：与落盘那份 HTML 同一个口径（`renderModel`）

        // **按层级排**（`byZ`）：与落盘那份文档、与三个导出出口同一条 —— 别一处排一处不排
        const parts = byZ(model.elements.filter((e) => e.page === p))
          .map((e) => ({ id: e.id, html: elementHtml(e, { page: p, pages, hideTextOf: hideTextId, editing: true }) }))
          .filter((x) => x.html);
        const hf = hfPageBoxes(model, p, title); // 与落盘 HTML 同一份算法
        // **底图在最底下**（整页底图 + 页眉页脚两条带子）：与落盘那份 HTML 同一个口径
        return {
          head: pageBgHtml(model, p) + hfBoxesHtml(hf.header),
          parts,
          tail: hfBoxesHtml(hf.footer),
        };
      }),
    [model, pages, title, hideTextId],
  );

  /** **布局网格的虚线参考线**：每页一格格子一个虚线框。
   *
   *  用户口径 2026-10-10：「把表格改成布局，只显示虚线不需要实际线框」——网格本身在渲染里
   *  **不存在**（见 `i-canvas-html.ts` 的 `tableLayoutHtml`：格里的件各自绝对定位），编辑档里
   *  全靠这几条虚线才看得出「哪些件是摆在一张网格里的」。
   *  🔴 用户口径 2026-10-11：「**有框线的边不画虚线**」—— 框线回来了（画在 `.ice-body` 里
   *  那一层格子 div 上），尺子就**逐边让位**：那条边已经有真线 ⇒ `border-style:none`，
   *  没有 ⇒ `dashed`（今天的样子）。判据是 `drawnEdgesOf`（最终仍是 `edgeLineOf` 那一处）。
   *
   *  · **只在编辑档**：预览、分享、HTML/PDF/PNG/DOCX 里一格都没有 —— 它是尺子，不是排版；
   *  · 原点逐层加（与选中框 / 改字框同一份账）：格里的件坐标是**相对这一格**的，
   *    嵌套的表就一层层叠上去（用的是 `tableBoxes` 与 `cellContentOffset` 那两份几何）；
   *  · 挂在 `model` 上算：拖一件时不该每帧把每张表重铺一遍。
   */
  const gridGuidesByPage = useMemo(() => {
    /** `ancestors` = **这一格属于谁**（从最外面那张表到它自己，空格分隔的 id 串）。
     *  🔴 拖动时这几条尺子要跟着走：尺子画在**平铺的 `.ice-grid` 层**里，不是嵌在表节点里面，
     *  所以它继承不到表节点上的位移 —— 只能靠这个属性反查（`[data-of~="id"]`）。
     *  ⚠️ **嵌套也得跟着**：拖外面那张表时，它格子里那张小表的尺子同样得走
     *  （在盘面上看就是「表走了、虚线留在原地」），所以这里带的是**一路上所有表的 id**。 */
    const walk = (
      els: readonly ICanvasEl[],
      ox: number,
      oy: number,
      out: GridGuide[],
      ancestors: string[],
      /** **一路上转过的表**（从外到内），本层还**没**加自己那一条 —— 进格前才加。 */
      spins: ICanvasSpinLink[],
    ) => {
      for (const e of els) {
        if (e.kind !== 'table') continue;
        const tx = ox + e.x;
        const ty = oy + e.y;
        const of = [...ancestors, e.id].join(' ');
        // 🔴 **这张表自己转过 ⇒ 它这一层也算**：它那些格子尺子要跟着转。中心按**没转过时**的
        //    纸面位置算（`tx + e.w/2`）—— 与渲染那一层的 `transform-origin`（`50% 50%`）逐字对齐。
        const deg = elAngleOf(e);
        const mine: ICanvasSpinLink[] = deg ? [...spins, { cx: tx + e.w / 2, cy: ty + e.h / 2, deg }] : spins;
        for (const row of tableBoxes(e)) {
          for (const box of row) {
            const ed = drawnEdgesOf(e, box);
            const d = (on: boolean) => (on ? 'none' : 'dashed');
            const rect = { x: tx + box.x, y: ty + box.y };
            out.push({
              key: `${e.id}:${box.r},${box.c}`,
              of,
              x: rect.x,
              y: rect.y,
              w: box.w,
              h: box.h,
              sides: `${d(ed.top)} ${d(ed.right)} ${d(ed.bottom)} ${d(ed.left)}`,
              spin: spinOf(mine, rect),
            });
            // 往格子里再钻一层（嵌套的网格）：件的坐标系原点是这一格的**内容区**
            const off = cellContentOffset(e, box);
            walk(box.cell.children, tx + box.x + off.x, ty + box.y + off.y, out, [...ancestors, e.id], mine);
          }
        }
      }
    };
    return Array.from({ length: pages }, (_, p) => {
      const out: GridGuide[] = [];
      walk(
        model.elements.filter((e) => e.page === p),
        0,
        0,
        out,
        [],
        [],
      );
      return out;
    });
    // ⚠️ `spinOf` 是**纯函数**（只吃 `composeSpins`/`spinStyleOf`），不随渲染变行为 ⇒ 不进依赖表
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, pages]);

  /** 吸附辅助线**锚在**被拖那一件所在的那一页上（线本身的坐标是页内坐标）。
   *  🔴 `guideOn` **压过**它：拖动中跨到别的页时那一套线是**按指针那一页**算的
   *  （见 `applyMoveAt`），这一层就必须**跟着搬到那张纸的顶上** —— 不搬的话线按 B 页的
   *  页内坐标画在 A 页的位置上（屏幕上表现为「线跑到上一页去了」）。 */
  const guidePage = guideOn ?? (selected.length ? (findEl(model, selected[0])?.page ?? page) : page);
  /** `guidePage` 那张纸**在整摞纸里**的原点（左/上角，文档坐标）—— 算式住在 `paperOriginOf` */
  const guideAt = useMemo(() => paperOriginOf(guidePage), [paperOriginOf, guidePage]);
  /** **连接点的号**（第八十八轮）：一件的「出几」与「入几」，同一条连接两头**同一个号**。
   *  纯函数、只在模型变了的时候重算（见 `portNosOf`）。 */
  const portNos = useMemo(() => portNosOf(model), [model]);
  /** 🔴 **打字这一场「入过栈了吗」**（第八十七轮）：第一帧不 `merge`（把打字前那一版压进
   *  `past`）、之后每帧 `merge`、**收笔那一下也 `merge`** ⇒ 整场打字在撤销栈里**是「一步」**。
   *  与拖拽同一套（见上面 `pushed` 那条注释）。
   *  ⚠️ 从前的样子：每一帧都 `merge`（一次都不入栈）而收笔那一下不 merge ⇒ 按 Ctrl+Z
   *  **第一次**只退回收笔那一下（看着像没反应）、**第二次**才退打字，而且**把链一起退没了**
   *  （真机读数：`ca.contNext` 跟着消失）。 */
  const typePushed = useRef(false);
  /** 🔴 **正在编辑的那一件**（`editing` 的镜像，第一百一十五轮）：`closeText` 现在挂在
   *  `[onEdit, onTextSel]` 上（那一对是恒定的），闭包里的 `editing` 会**冻在第一次渲染那一份**
   *  （恒 `null`）⇒ 收笔时得从 ref 里取**当下**的那一个 id。见 `closeText` 里那一段。 */
  const editingRef = useRef<string | null>(editing);
  editingRef.current = editing;
  const editingEl = editing ? findEl(model, editing) : undefined;
  /** 就地编辑层要**跟**的那一件 —— 格里的件按**最外层容器**算（子件的坐标相对容器，
   *  它自己那个 `page` 是模型里带来的旧值）：「编辑框画在哪一页」「插在谁的座次上」与
   *  选中框用的是**同一个口径**（见选中框那一段的 `root`）。 */
  const editRoot = editingEl && editingEl.kind === 'text' ? (chainOf(editingEl.id)?.[0]?.el ?? editingEl) : null;

  /** **就地编辑层插在哪儿**：这一页的第几片**之后**（＝ 这一页的片数 ⇒ 这一页上没有它，全部排在前面）。
   *
   *  🔴 编辑框的层级要跟**元素自己那一份**（用户口径 2026-10-12「跟元素自己的层级」）——
   *  见 `bodyPartsByPage` 那段：`.ice-body` 不是层叠上下文，「插在谁后面」＝「画在谁上面」。
   *  ⚠️ 格子里的件**按它最外层容器那一件插**（子件的 HTML 是表那一整串的一部分，插不进它自己
   *  那一格里去）：那一件的座次由容器说了算 —— 与选中框画在哪一页同一个口径。
   *  ⚠️ 找不到（这一页上没有它 / 那一件的 HTML 是空的）就**排在最后**：宁可浮在上面，
   *  也别让它钻进整页的最底下 —— 那样看着就是「双击之后字没了」。 */
  const editSlotAfter = (p: number): number => {
    const parts = bodyPartsByPage[p]?.parts ?? [];
    if (!editRoot || editRoot.page !== p) return parts.length;
    const i = parts.findIndex((x) => x.id === editRoot.id);
    return i < 0 ? parts.length : i + 1;
  };

  /** 收起就地编辑框。**收的这一刻再把框长到内容该有的高度**（`hug`）并**续排**（`split`）——
   *  用户口径：「内容超后没有自动添加页」：一件文字装不下自己的字时（`.blk` 是 `overflow:hidden`，
   *  多出来的**直接被裁掉**），把框撑到内容实际要的高度，流就把后面的件顺着往下推、装不下自己进下一页。
   *  ⚠️ **撑高打字那一趟已经在做**（`hug: true`，用户口径 2026-10-10「要所见即所得」，见下面
   *  `CanvasRichField` 那段）：这里再做一次是**幂等**的（已经长到位的框量出来还是那个数）。
   *  收笔这一刻只剩**续排**（`split`）是新的 —— 长文按栏/按页切开，那会**让件数变多**，
   *  所以只在这一刻做（打字时切就成了「边打字边冒出新框」）。 */
  const closeText = useCallback(() => {
    /* 🔴🔴 **收笔这一刻，以「编辑器里那一份」为准**（用户口径 2026-10-13 第一百一十五轮
     * 「文字组件：输入中文，失去焦点后文本框整体消失了」）。
     *
     *  ## 病根：**最后一次提交与失焦落在同一帧里**，而这里的基准是**上一帧那份模型**
     *
     *  敲中文时每一次候选 / 拼音更新都在组词中，`CanvasRichField` 的 `onUpdate` 被
     *  `e.view.composing` 挡掉（那是对的）；点走 / 切元素时输入法 `compositionend`，
     *  TipTap 先把 `composing` 归 false、再把上屏结果冲进 state ⇒ `onUpdate` 放行 ⇒
     *  `onChange` ⇒ `onEdit(updateEl(model, id, { text }))` ⇒ **`setModel` 排队、还没渲染**。
     *  **同一个任务里**紧跟着 `blur` 落地 —— 此刻 React 还没提交那一次 `setState`，
     *  于是 `CanvasRichField` 的 `cb.current.onClose` 仍指向上**一帧**渲染出来的这个
     *  `closeText`，它闭包里的 `model` 是**组词之前**那一份；而 `edit()` 是
     *  `setModel(值)`（**直接值、不是函数式更新**），同一批里**后者胜** ⇒ 刚上屏的中文
     *  被这份旧模型**原地盖掉**。
     *  框里本来只有那串中文时（空框新建 / 全选重打），盖完 `text` 就是空 ⇒
     *  `drawsNothing` 为真 ⇒ `elementHtml` 头一行返空串 ⇒ **整个 `div.blk.txt` 不画了**
     *  （件还留在 JSON 里，所以是「框不见了」而不是「件没了」）。
     *
     *  ⚠️ **英文为什么没事**：每个键都是一次同步的 `onUpdate`，两次按键之间必然夹着一帧渲染，
     *  失焦时闭包是新鲜的。所以这不是「中文特殊」，是「**最后一次提交与失焦同帧**」才发作。
     *
     *  ## 两处一起堵
     *
     *  ① **从活着的那个编辑器里把字读回来**（`richEditor()`）—— 光换基准不够：今天
     *     **没有任何一行代码在失焦时读过编辑器**（`CanvasRichField.onBlur` 只调 `onClose`），
     *     只要「flush 没赶上」的窗口存在，那串字就永远进不了模型。
     *  ② **基准换成 `modelRef.current`**（最新一帧那份），并把读回来的字**并进去**再交出去。
     *     这样同一批里哪怕仍有两次 `setModel`，**最后一笔永远带着正确的字**（后一次的字 ⊇ 前一次）。
     *
     *  🔴 **顺序铁律**：`richEditor()` 必须在 `setEditing(null)` **之前**读 —— 那句会让
     *  `CanvasRichField` 卸载、`unmountRich` 把单例清成 `null`。单测钉着这一条。
     *  ⚠️ **只有真读出「与模型里那份不同」才覆盖**：相同就退化成老那一条路，一个字节不多写
     *  （否则每次收笔都会平白重写一次 text，撤销栈与走查读数全跟着变）。
     *  ⚠️ **不碰 `CanvasRichField` 的契约**（`onClose` 照旧不带参、`onBlur` 一个字不改）：
     *  那三个例外（右栏 / 下拉 / 层内）是它的立身之本，多一条 `onChange` 的写法还会让
     *  一次失焦写两笔。代价是**单例假设**——同一时刻只可能有一份编辑器（`editing` 是一个 id，
     *  `mountRich` 也只有 `CanvasRichField` 一处调）。真有并存两个的那天，这里要改成按 id 找。
     */
    const ed = richEditor();
    const live = ed ? richToSource(ed.getHTML()) : undefined;
    const id = editingRef.current;
    setEditing(null);
    // 选区跟着编辑框一起清：右栏那颗「拆分成单独的框」是按**编辑框里的选区**亮的，
    // 框没了它还亮着的话，点下去拆的就是一段早就看不见的坐标。
    onTextSel(null);
    // 撑高 + 续排都在这一刻做：一件文字装不下自己的字就长高，长了还装不下（超出一页）就切开、
    // 接到下一页 —— 用户口径：「不论多栏都没有自动跑到下一页」。
    // 🔴 **收笔那一下并进打字那一场**（`merge`，第八十七轮）：它自成一步的话，用户按一次
    //    Ctrl+Z 只退到「字还在框里」那个中间态（屏幕上像没反应），再按一次才退打字 —— 而且
    //    那一下会**把链一起退掉**（真机读数）。并进来之后：一次 Ctrl+Z ＝ 整场打字退掉、链还在。
    //    ⚠️ 组词那一趟没走到 `onUpdate` 时（②那个窗口）`typePushed` 还是 false ⇒ 这一次是
    //    **一笔新的撤销**，里面就是那串中文 —— 语义正确，**别**在这里把它设成 true。
    const base = modelRef.current;
    const cur = id ? findEl(base, id) : undefined;
    const next =
      live !== undefined && cur && cur.kind === 'text' && cur.text !== live
        ? updateEl(base, id as string, { text: live } as never)
        : base;
    // 🔴 **没有文字改动、也不是「打字收笔」⇒ 不再走一趟 `reflow`**。
    //    `reflow(..., { split: true })` 会吐一个新对象，`pushHistory` 只看对象身份，于是
    //    「动态转换把编辑框收起」那一手会凭空多出**一步内容相同的撤销**（用户按一次 Ctrl+Z
    //    屏幕上什么都不变）。真的打了字时 `typePushed` 为 true，那时仍要走（要续排），
    //    但它是 `merge` 的，不会多一步。
    if (next === base && !typePushed.current) return;
    onEdit(next, { hug: true, split: true, merge: typePushed.current });
    typePushed.current = false;
  }, [onEdit, onTextSel]);

  /** **选中的不再是正在改的那一件** ⇒ 收起编辑框。
   *
   *  从前这一条由「焦点离开编辑层」顺带管住：点纸面空白、点别的元素，焦点都必然回到 body，
   *  编辑框跟着收。工具搬去右栏之后，**焦点允许停在右栏**（那是必须的，见 `CanvasRichField`
   *  的 `onBlur`）—— 于是走出这条缝：点一下纸面空白（选中清空）再从右栏回来，编辑框还开着，
   *  悬在一件谁也不认的元素上。这一条把它兜住；顺带把「在右栏点『拆分成单独的框』」
   *  （那一手会选中刚拆出来的新件）也一起收干净。
   *  ⚠️ 双点进编辑态时这一件**必然已经选中**（`onPointerDown` 先选、`onDoubleClick` 后开），
   *     所以它不会把刚开的那一趟立刻又收掉。 */
  useEffect(() => {
    if (editing && !selected.includes(editing)) closeText();
  }, [editing, selected, closeText]);

  /** 就地编辑框里的选区变了 → 报给右栏（`CanvasRichField` 报的是**纯文本投影**上的偏移，
   *  与 `splitTextEl` 要的那把尺子一致）。 */
  const reportSel = useCallback(
    (start: number, end: number) => {
      if (!editingEl || editingEl.kind !== 'text') return;
      onTextSel({ elId: editingEl.id, start, end });
    },
    [editingEl, onTextSel],
  );

  /** 拖连通把手时**指针底下那一件**（用来高亮它）。`null` = 空白处 / 接不上的那几档。
   *  ⚠️ **整棵树上都认**（第一百二十轮）：格子里/容器里的字也是链上的一员，
   *  与 `anyElUnderPointer` 同一条口径（`findEl` 一路往下找）。 */
  const linkOverEl = linkUI?.id ? (findEl(model, linkUI.id) ?? null) : null;
  /** 高亮框画在哪：**纸面绝对值** ＋ **最外层容器那一页**（与选中框同一条，见下面那一段）。
   *  ⚠️ 格里的件自己那个 `page` 是旧值，按它判会在**正确的那一页上不画**这个框。 */
  const linkOverAt = linkOverEl
    ? { at: absOf(linkOverEl), rootPage: (chainOf(linkOverEl.id)?.[0]?.el ?? linkOverEl).page }
    : null;

  return (
    <div
      className="ice-viewport"
      ref={hostRef}
      data-ice-drag={dragging}
      /* 空格按着 ⇒ 抓手光标（样式在 index.css，见 `[data-ice-pan]` 那三条） */
      data-ice-pan={panReady ? '1' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      /* 指针**离开画布** ⇒ 划过表格留下的把手一起收掉（收在 `pointermove` 里不够：
         出了这一层就再没有 move 事件了，那根线会一直挂在屏幕上） */
      onPointerLeave={() => {
        // 连接点同一笔账：出了这一层再没有 move 事件，不收的话那两颗点**一直亮着**
        // （而用户已经在右栏上操作了）。连上的那几颗不归它管（见 `.ice-port-on`）。
        portsHover('');
        if (!hoverTableRef.current) return;
        hoverTableRef.current = '';
        setHoverTableId('');
      }}
    >
      {/* zoom 只作用在这一层：文档坐标始终按 100% 算，指针位移进来时再除以它 */}
      {/* 画布**元素**的样式：与落盘那份文档**同一个来源**（`CANVAS_EL_CSS`）。
          不注入的话，编辑态里表格**一条边框都没有**（那些规则住在文档的 <style> 里，
          而编辑态不走 iframe）；落盘之后又是对的 ⇒ WYSIWYG 当场破掉且不报错。 */}
      <style>{CANVAS_EL_CSS}</style>
      {/* **拖连通把手时那一句话**（第八十七轮）：接上 / 断开 / 接不上，三种落点当场说清。
          ⚠️ 挂在**视口最外层**（`position: fixed`）：`data-ice-drag` 那一套读数管不着文案，
          而且它不能在流里占位置 —— 插在 `.ice-scaler` 里会跟着 `zoom` 一起缩放。
          ⚠️ 只在拖动中出现（`linkUI` 为 null 时整块不渲染），与「有值就别用灰占位符」同一条。 */}
      {dragging === 'link' && linkUI ? (
        <div className={`ice-linkhint${linkUI.ok ? '' : ' ice-linkhint-no'}`}>{linkUI.hint}</div>
      ) : null}
      {/* ⚠️ 编辑态**独有**那一段样式（就地编辑框 / 工具条 / 公式 chip）住在 `CanvasRichField`
          自己身上 —— 它只在这一件元素正被编辑时才存在，跟着它一起挂上、一起摘掉。 */}
      <div className="ice-scaler" style={{ zoom }}>
        {/* **一页一页连着画**（用户口径：「要在编辑状态就能看到页面」「要所见即所得」）——
            编辑态看到的就是**全部页**，与打印/导出那份一个样：内容超出一页时新的一页就在下面长出来，
            「跑到下一页」看得见。原先只画当前页，超出去的内容在屏幕上**根本不存在**。
            ⚠️ 覆盖层（选中框 / 参考线 / 改字框）都画在**它那一页里面**，所以坐标仍是页内坐标 ——
               拖动、吸附、双击改字那一套一行没改。
            🔴 **跨页拖动第八十七轮起支持了**（用户口径「跨页拖拽组件拖出页边缘会看不见」）：
               拖动那几秒纸沿不再是硬裁（`index.css` 的 `[data-ice-drag='move'|'resize']`），
               松手时指针落在**另一页**的纸上那一件就改归那一页（见 `endDrag` 那一段）。
            ⚠️ 与落盘那份 HTML 同一个结构（一页一个 `.page`），两边同一份渲染。 */}
        {Array.from({ length: pages }, (_, p) => {
          const geo = geoOf(p); // 这一页自己的纸面 / 版心
          const cols = colsOf(p); // 以及它自己的栏（默认跟随上一页）
          /* 这一页的件**从中间切开**：编辑层插在 `split` 这一片之后（见 `editSlotAfter`）。
             不编辑时 `split` 就是片数 ⇒ 全部落在前半片、后半片是空的，与旧写法逐字节同构。 */
          const bp = bodyPartsByPage[p] ?? { head: '', parts: [], tail: '' };
          const split = editSlotAfter(p);
          const fragHead = bp.head + bp.parts.slice(0, split).map((x) => x.html).join(NL);
          const fragTail = bp.parts.slice(split).map((x) => x.html).join(NL) + bp.tail;
          /* 就地改字：**一条路**（TipTap 富文本，见 `CanvasRichField`）。
              从前是两条 —— 纯文字走 `textarea`、带公式改走自己拼的 contenteditable + chip。
              那份「纯文字不冒险」的顾虑现在由库兜住了：光标 / 选区 / 输入法 / composition 全在
              TipTap 里（页眉页脚那一格用它跑了一年多），而**行内富文本**是 `textarea` 给不了的。
              🔴 **打字那一趟也撑高**（`hug: true`，用户口径 2026-10-10：「编辑的时候外框会跟随变化，
              但是其它内容没有跟随移动，体验不好，**要所见即所得**」）。
              从前这里是 `hug: false`（怕「每按一个字就长一点、越过底线就把编辑框甩到下一页去」，
              于是把撑高推到 `closeText`）—— **那条取舍反过来了**：不撑的代价是**屏幕上看到的
              与收笔之后不是一个版面**（框才 40 高、字已经写了 5 行，下面那几件纹丝不动），
              比「越过底线」更常见也更难受。
              ⚠️ 甩到下一页那一头由下面那个「把编辑框拉回视野」的 effect 兜住（`followEdit`）——
              不兜的话框一进下一页，用户就在看不见的地方继续打字。
              ⚠️ **续排（`split`）仍然只在 `closeText` 传**：切一刀会让件数变多
              （长文按栏接下去），打字时做就成了「边打字边冒出新框」。
              🔴 **它住在 `.ice-body` 里面**（用户口径 2026-10-12「跟元素自己的层级」）：插在
              编辑那一件**自己的座次**上 ⇒ 它跟元素是同一层，上面的件盖得住它、下面的盖不住。 */
          const richField =
            editingEl && editingEl.kind === 'text' && editRoot && editRoot.page === p ? (
              <CanvasRichField
                key={editingEl.id}
                elId={editingEl.id}
                value={editingEl.text}
                rev={model}
                onChange={(model2) => {
                  // 🔴 `editing` 这一位是**打字那一帧专用**的（第八十七轮）：它让分配那一趟
                  //    **不把这一件正在敲的字切给下一件** —— 切走了顺序就反（见 `distributeChains`）。
                  //    收笔（`closeText`）不带它 ⇒ 那一下才切、多出来的字流去下一件。
                  // 🔴 `merge`：**第一帧给 `false`、之后恒 `true`** —— 与拖拽同一套（见 `typePushed`），
                  //    整场打字在撤销栈里是**一步**。
                  const merge = typePushed.current;
                  typePushed.current = true;
                  onEdit(updateEl(model, editingEl.id, { text: model2 } as never), { merge, hug: true, editing: editingEl.id });
                }}
                onSelection={reportSel}
                onClose={closeText}
                x={absOf(editingEl).x}
                y={absOf(editingEl).y}
                w={editingEl.w}
                h={editingEl.h}
                fontSize={I_CANVAS_FONT_PX[editingEl.tier] ?? 14}
                /* 行距/字距跟着元素走：不跟的话「打字时看到的分行」与「收起来之后」不是一处
                   （编辑层那一段 CSS 写死 1.45，与 `.blk` 的缺省是同一个数）。 */
                lh={editingEl.lh}
                ls={editingEl.ls}
                para={editingEl.para}
                indentLeft={editingEl.indentLeft}
                indentRight={editingEl.indentRight}
                indent={editingEl.indent}
                hang={editingEl.hang}
                paraIndent={editingEl.paraIndent}
                tabSize={editingEl.tabSize}
                tabStops={editingEl.tabStops}
                /* 垂直对齐跟着元素走：不跟的话**一进编辑框字就跳到顶上**（收起又跳回来）
                   —— 画布那边是 `elementHtml` 里那段一列 flex，编辑层必须是同一套。 */
                valign={editingEl.valign}
                /* 水平对齐同理：画布那边是 `.blk.txt` 上的 `text-align`。**不跟的症状反过来**
                   —— 编辑框里一动不动，**收起来才看到**（用户 2026-10-10 报的正是这一条：
                   「水平对齐不实时生效，在退出编辑才看到效果」）。
                   ⚠️ **格子里的件取「格子那一份」**（`editAlignOf`，与画布/导出同一个 `cellAlignOf`）
                   —— 2026-10-11 起「水平对齐」管的是**格里的字**，编辑框不跟的话又会犯同一条。 */
                align={editAlignOf(editingEl)}
                /* 竖排跟着元素走（第一百一十五轮）：不跟的话**就地改字时是横的、一失焦变竖的**
                   —— 与上面那两根轴同一条「所见即所得」。 */
                vertical={editingEl.verticalText}
                /* 🔴 **层级跟元素自己那一份**（用户口径 2026-10-12「还包含层级」）——
                   `paintZ` 是**与 `elementHtml` 同一处**的那把尺子：正数才写 `z-index`，
                   `z` 是 0 / 没设 / **负的**时两边都不写，那时按树序排，而这一层就插在
                   元素自己那一件的后面（见 `bodyPartsByPage` / `editSlotAfter`）。
                   ⚠️ 从前这里是直接把 `editingEl.z` 透传（尾巴上挂着 `|| undefined`）——
                   与 `elementHtml` 那句**已经不同档**了：
                   它会把 -1 原样写进编辑框，于是编辑一个「置底」过的件时**框先消失**
                   （用户口径 2026-10-12「组件层级：下移或置底后组件会消失」，见 `paintZ`）。 */
                z={paintZ(editingEl.z)}
                /* 编辑层能长到哪儿：**纸的下沿**（`geo` 是这一页自己的）。
                   🔴 框高**就是元素那么高**（用户口径 2026-10-12「与元素框逐点相同」，见
                   `CanvasRichField` 的 `RF_CSS`），这里给的是那条**唯一的例外**：到了纸的下沿就停、
                   多的部分改在框内滚 —— 再往下会被 `.ice-paper`（`overflow:hidden`）无声吃掉，
                   而且浏览器「把光标带进视野」会自己把纸滚走（实测 `scrollTop` 1046）。
                   ⚠️ 从前这儿还要为工具条让出一行（工具条住在这一层、摆在框上/下）——
                   工具搬去右栏之后那 44px 不用留了：留着的话编辑框会白白封在纸底之上 44px。 */
                maxH={Math.max(40, geo.h - absOf(editingEl).y)}
              />
            ) : null;
          return (
          <div
            key={p}
            className={`ice-paper${p === page ? ' ice-paper-cur' : ''}`}
            data-page={p}
            style={{ width: geo.w, height: geo.h }}
            // 点哪一页，**插入就落在哪一页**（「插到页中心」与翻页器都看这个）。
            // 选中/取消仍由外层 `.ice-viewport` 那个 pointerdown 管 —— 这里只记页号，不拦事件。
            // 🔴 **空格抓手时连页号也不记**（用户口径 2026-10-09：「ick 中按住 space 拖动有 bug：
            //    按住只要拖动就自动滚到页面底部或最后一页底部」）。
            //    抓手那一条挂在**外层**（`.ice-viewport` 的 ⓪），而 React 的合成事件是从目标往上
            //    冒的 —— 外层拦不住这里已经发出去的 `onPage`。页号一变，上面那条「把当前页滚进
            //    视野」的 effect 立刻出手，而它的守卫只认「整页一点都没露」：按下去的那张纸只要
            //    露着不到 8px 就算「不在视野里」。真机实测（CDP）：第二页在视口下沿露 4px 时按
            //    下去，`scrollTop` 350 → **1151**（把那张纸的顶对齐到视口顶），屏幕上就是「一按
            //    就飞到最后一页底部」，手一动又弹回来（平移的基准是按下那一刻取的）。
            //    ⚠️ 顺带治了另一件坏事：页号管着「新东西插到哪一页」，空格平移时它不该动。
            onPointerDown={() => {
              if (panReadyRef.current) return;
              if (p !== page) onPage?.(p);
            }}
          >
            {/* 版心：纸面减四边页边距。**它不是元素**，只是给人看的参考线 */}
            <div
              className="ice-margin"
              style={{ left: geo.margin.left, top: geo.margin.top, width: geo.contentW, height: geo.contentH }}
            />
            {/* **栏参考线**：开了分栏就每一栏画一个虚线框（与版心线同一套，只给人看）——
                「这一栏到哪儿为止」是分栏最缺的那把尺子：没有它，用户只能边拖边猜栏宽。
                ⚠️ 只在**编辑态**：预览 / PDF / PNG / DOCX 里一件都没有 —— 它是尺子，不是排版。
                ⚠️ 只在**纵排开着**时画（`cols` 为 null 就是关着）：那种情况下栏一点都不生效。 */}
            {Array.from({ length: cols?.count ?? 0 }, (_, i) => (
              <div
                key={`col${i}`}
                className="ice-col"
                style={{
                  left: geo.margin.left + i * (cols!.colW + cols!.gap),
                  top: geo.margin.top,
                  width: cols!.colW,
                  height: geo.contentH,
                }}
              />
            ))}
            {/* 元素本体：与落盘那份 HTML 同一份渲染。
                🔴 **一片一件**（`bodyPartsByPage`）＋ 就地编辑层插在**编辑那一件自己的座次**上：
                `.ice-body` 不是层叠上下文，「插在谁后面」就是「画在谁上面」（用户口径 2026-10-12
                「跟元素自己的层级」）。不编辑时 `split` ＝ 片数 ⇒ 前半片装完所有件、后半片空着。
                ⚠️ 那两个 `.ice-frag` **不画任何东西**（没有尺寸、不是层叠上下文、透明），
                它们只负责「把编辑框夹在正确的两份 HTML 中间」。 */}
            <div className="ice-body">
              <div className="ice-frag" dangerouslySetInnerHTML={{ __html: fragHead }} />
              {richField ? <div className="ice-frag">{richField}</div> : null}
              <div className="ice-frag" dangerouslySetInnerHTML={{ __html: fragTail }} />
            </div>

            {/* 🔴 **两个连接点**（用户口径 2026-10-12 第八十八轮「一个文字组件要两个连接点，
                一个流入一个流出，固定在组件中间一个左一个右，建立连接的点要同一个编号，
                这要清晰」）：每一个**文字件**的左中 / 右中各一颗 —— 左＝流入、右＝流出，
                **常显**（不选中也画着；第八十七轮那颗把手只画在选中框上，用户根本没看见它）。
                🔴 本轮起摆在**框内侧**（口径：「把出入两个按钮放到框内侧」）—— 左右各内缩 4px。
                   上一版挂在框外 6px：**贴着纸沿的件**那两颗点整颗落在 `.ice-paper` 的裁剪里，
                   用户看不见它，自然也想不到能拖它。内缩 4px 与框沿那颗 8×8 的 `w`/`e`
                   改尺寸把手**恰好相邻不压**（见 `index.css` 里那段量出来的账）。
                ⚠️ 点上的字两档（「有值就别用灰占位符」的反面 —— 这一颗**没有值也得有个字**，
                   光一颗圆点用户不知道那是什么）：
                   · 连上了 ⇒ **号**（`portNosOf` 一处说了算；同一条连接两头是**同一个号**）；
                   · 没连 ⇒ **入** / **出** 两个字（哪种点、朝哪边，一眼看得出）。
                ⚠️ **整棵树上的文字件都有**（第一百二十轮撤了「链只住顶层」）：格子里/容器里的字
                   与页面上的字**一模一样**（用户口径「表格中的文本不要特殊处理，要和其它地方的一样」）
                   —— 这一层画在纸上，坐标取 `absOf`（格里的字坐标是相对那一格的）。
                🔴 **两颗点都拖得动**（口径本轮「出入两个都能拖到空白区移除连通」）：
                   `data-handle` 一档一颗（`chain-in` / `chain-out`，见 `pointerdown` 的 ⓪.7），
                   · 拖到另一件文字上 ⇒ **连通**（拖「出」＝本件流出去；拖「入」＝那一件流进本件）；
                   · 拖到空白处 ⇒ **断开**（两颗点同一个动作：把本件从链里摘出来）。
                ⚠️ **正在就地编辑的那一件两颗点整层收起**（`ice-ports-editing`）：点内缩进框之后
                   正压在中间一行的头几个字上，既挡眼睛又吃光标。
                🔴 **转过的那一件，这一层也整个跟着转**（用户口径 2026-10-13「出入口节点也要跟随」）：
                   两颗点钉的是「框的**左中 / 右中**」，件一斜，那两个位置就跟着斜 —— 不转的话
                   它们还挂在轴对齐那个盒子上，与屏幕上那一件对不上（与 hover 那一圈同一个毛病）。
                   走的是与选中框 `.ice-sel` **同一条**路（`spinOf`）：这一层不是件的子节点，
                   继承不到件那个 `transform`，只能自己再转一次。
                   ⚠️ **两颗点身上那份幽灵位移必须撤掉**（`transform: none`）：`.ice-ghost` 的
                   `translate` 是**纸面坐标**的位移，一旦它爹转着，那一段就会被**再转一个角**
                   ⇒ 拖动时两颗点斜着飞出去。位移改由**这一层**代写（`spinOf` 那句里已经含了
                   `translate(var(--ice-ghost-x), var(--ice-ghost-y))`，与 `.ice-sel` 逐字相同）。
                   ⚠️ **没转时一个字节都不写**（`spinOf` 给 `undefined`，展开是空操作）——
                   存量文件在编辑档里的 DOM 与从前逐字相同。
                🔴 **关着「连通」开关的件整层不画**（用户口径 2026-10-13 第一百一十七轮：
                   「连通标题栏右侧添加开关，默认关闭，关闭后不要显示连接节点…」）——
                   判据走 `linkNodesOn` 一处（右栏那张卡读的是同一个答案），缺省＝关。
                   ⚠️ 过滤掉的是**这一层**（两颗点），件本身照旧画、照旧是落点：拖一件到它身上
                   一样连得上（拖着那颗点飞过去的那一趟，落点找的是**件**，不是点）。 */}
            {deepElsOf(model.elements)
              .filter((e) => e.kind === 'text' && linkNodesOn(e) && (chainOf(e.id)?.[0]?.el ?? e).page === p)
              .map((e) => {
                const no = portNos.in.get(e.id);
                const outNo = portNos.out.get(e.id);
                // 🔴 **纸面绝对值**（`absOf`）：格里的字坐标是相对那一格的 —— 直接用 `e.x/e.y`
                //    会把两颗点画到纸面左上角那一带去（而件本身在格子里好好的）。
                //    页同理，看**最外层容器那一页**（见选中框那一段的注释）。
                const at = absOf(e);
                const spin = spinOf(spinLinksOf(e), at);
                return (
                  <span
                    key={`port${e.id}`}
                    /* 三档类名：**默认收起**（`.ice-port` 那条 `opacity: 0`）／
                       **这一件正被指着或正被选中** ⇒ `ice-ports-on`（两颗都露）／
                       **正在就地编辑** ⇒ 整层收起。
                       🔴 **选中也算「露出来」**：空文字件 `drawsNothing` ⇒ 页面上没有节点、
                       hover 不到它 —— 选中是它**唯一**能被指着的时候，少了这一档，
                       那种件上的连接点就**永远碰不到**了（而它恰恰是「先连线再填字」最常见的起点）。
                       ⚠️ **`data-ports-of` 而不是 `data-el-id`**：后者会把这**一整层**也卷进
                       `ghostStart` 的位移里（里面的两颗点自己已经带着 `data-el-id` 了）
                       ⇒ 拖动时整层平移、里面的点再平移一次，**两颗点飞到两倍远的地方去**。
                       hover 那一趟按它反查（见 `portsHover`）。 */
                    className={`ice-ports${selected.includes(e.id) ? ' ice-ports-on' : ''}${e.id === editing ? ' ice-ports-editing' : ''}`}
                    data-ports-of={e.id}
                    style={{ left: at.x, top: at.y, width: e.w, height: e.h, ...spin }}
                  >
                    <span
                      className={`ice-port ice-port-in${no ? ' ice-port-on' : ''}`}
                      data-el-id={e.id}
                      data-handle="chain-in"
                      /* 转过时撤掉自己那份幽灵位移（理由见上面 `.ice-ports` 那一段） */
                      style={spin ? { transform: 'none' } : undefined}
                      title={
                        no
                          ? tr('icanvas.editor.portInTitle', {
                              defaultValue: '第 {{n}} 条连接流进来（与上游那一件的「出{{n}}」是同一条）；拖到空白处＝断开',
                              n: no,
                            })
                          : tr('icanvas.editor.flowInTip', {
                              defaultValue: '流入：按住拖到另一件文字上，它的字装不下就流进这里；拖到空白处＝断开',
                            })
                      }
                    >
                      {no ?? tr('icanvas.editor.inLabel', { defaultValue: '入' })}
                    </span>
                    <span
                      className={`ice-port ice-port-out${outNo ? ' ice-port-on' : ''}`}
                      data-el-id={e.id}
                      data-handle="chain-out"
                      style={spin ? { transform: 'none' } : undefined}
                      title={
                        outNo
                          ? tr('icanvas.editor.portOutTitle', {
                              defaultValue: '第 {{n}} 条连接从这里流出去；拖到空白处＝断开',
                              n: outNo,
                            })
                          : tr('icanvas.editor.flowOutTip', {
                              defaultValue: '流出：按住拖到另一件文字上，这一框装不下的字就流进它；拖到空白处＝断开',
                            })
                      }
                    >
                      {outNo ?? tr('icanvas.editor.outLabel', { defaultValue: '出' })}
                    </span>
                  </span>
                );
              })}

            {/* **布局网格的虚线参考线**（用户口径 2026-10-10：「把表格改成布局，只显示虚线
                不需要实际线框」）：网格在渲染里不存在（格里的件各自绝对定位），这一层是
                **编辑档独有的尺子** —— 预览 / 分享 / HTML / PDF / PNG / DOCX 里一格都没有。
                ⚠️ 它落在元素**上面**但 `pointer-events:none`：划过格子线不该挡住底下的件。
                ⚠️ `borderStyle` **逐边**给（用户口径 2026-10-11「有框线的边不画虚线」）：
                  `.ice-grid` 那条 1px dashed 只留下**没有框线**的边。 */}
            {gridGuidesByPage[p]?.map((g) => (
              <div
                key={g.key}
                className="ice-grid"
                /* 这格虚线属于哪张表（空格分隔的 id 串）：拖动那张表时它得跟着走 ——
                   尺子画在平铺的这一层里，继承不到表节点上的位移（见 `ghostStart`） */
                data-of={g.of}
                style={{ left: g.x, top: g.y, width: g.w, height: g.h, borderStyle: g.sides, ...g.spin }}
              />
            ))}

            {/* **格选区**（画布上点中的那一格 / 右栏那张小网格选中的那一片）：
                **一层淡蓝底，就这一层**，「新件加到哪一格」全靠它看得见。
                ⚠️ 与右栏那张小网格、与元素库的落点是**同一份** `cellSel` —— 别各画一份。
                🔴 **不给描边**（用户口径 2026-10-11「单元格选中只需要变背景色就行，不需要
                边框变样式」）：那条 `outline` 压在表格自己的框线上，会把那一格的线画粗、换色
                ⇒ 看着就是「选中把边框样式改了」，而选中只需要说清「是哪一格」。 */}
            {cellMarks.map((mk, i) =>
              mk.page === p ? (
                <div
                  key={`cellmk${i}`}
                  className="ice-cells"
                  data-of={mk.table.id}
                  style={{ left: mk.x, top: mk.y, width: mk.w, height: mk.h, ...mk.spin }}
                />
              ) : null,
            )}

            {/* **拖到这一格上**（松手就落进来）＝「可插入处」。
                🔴 它画出来**就等于可插入**（`dropTargetAt` 落不进就不画），所以那层底色本身就是
                那个信号：与 `.ice-cells` **同一个蓝**，只把**深浅**拉开（选中 10% / 落点 26%）——
                用户口径 2026-10-11「拖入元件到单元格也同理，但换个同色系的颜色，当前太突兀了」
                （上一版是一圈绿描边 `#389e0d`，与画布这套蓝不是一个色系，跳得太抢眼）。 */}
            {dropMark && dropMark.page === p ? (
              <div className="ice-dropcell" style={{ left: dropMark.x, top: dropMark.y, width: dropMark.w, height: dropMark.h, ...dropMark.spin }} />
            ) : null}

            {/* **拖动排序的插入线**：Flow 页拖单件时，按指针算「会插到哪一位」并画一条蓝线。
                松手只把这件插进去，其它件相对次序不动（见 `flowInsertTarget` / `reorderPageAt`）。
                `pointer-events:none`：它只是指示，不许挡命中。 */}
            {flowSlot && flowSlot.page === p ? (
              <div className="ice-flowslot" style={{ left: flowSlot.x, top: flowSlot.y - 1, width: flowSlot.w }} />
            ) : null}

            {/* **拖连通把手时，指针底下那一件**：接得上＝实线蓝框，接不上（已经有上一条 /
                会绕成圈）＝灰框。两档都要画 —— 用户得看见自己指到了哪一件，
                提示那句说的才是人话（见 `.ice-linkhint`）。 */}
            {linkOverEl && linkOverAt && linkOverAt.rootPage === p ? (
              <div
                className={`ice-linkover${linkUI?.ok ? '' : ' ice-linkover-no'}`}
                style={{ left: linkOverAt.at.x, top: linkOverAt.at.y, width: linkOverEl.w, height: linkOverEl.h }}
              />
            ) : null}

            {/* **分界线把手**：选中一张表时，每两条列/行边界上一根窄条（拖它改列宽 / 行高） */}
            {handTable && handPage === p ? (
              <>
                {colHands}
                {rowHands}
              </>
            ) : null}

            {/* **表格的拖动手柄**：选中表本身或格里的任意东西，都在表左上角露一颗。
                按它起手永远是「拖整张表」，不会下钻成格里的文字；插入线因此会正常出现。 */}
            {grabTables.map((t) => {
              const root = chainOf(t.id)?.[0]?.el ?? t;
              if (root.page !== p) return null;
              const at = absOf(t);
              return (
                <span
                  key={`grab-${t.id}`}
                  className="ice-move-handle"
                  data-el-id={t.id}
                  title={tr('icanvas.editor.dragTable', { defaultValue: '拖动表格' })}
                  aria-label={tr('icanvas.editor.dragTable', { defaultValue: '拖动表格' })}
                  style={{ left: at.x - 22, top: at.y - 22 }}
                >
                  <svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true">
                    <g fill="currentColor">
                      <circle cx="3" cy="2" r="1.1" />
                      <circle cx="7" cy="2" r="1.1" />
                      <circle cx="3" cy="6" r="1.1" />
                      <circle cx="7" cy="6" r="1.1" />
                      <circle cx="3" cy="10" r="1.1" />
                      <circle cx="7" cy="10" r="1.1" />
                    </g>
                  </svg>
                </span>
              );
            })}

            {/* 选中框 + 八个把手（独立覆盖层） */}
            {selected.map((id) => {
              const el = findEl(model, id);
              if (!el) return null;
              // 🔴 **画在哪一页看的是「最外层容器」那一页**：容器里的件自己那个 `page`
              //    只是个从模型里带来的旧值（子件坐标相对容器，跨页对它没有意义）——
              //    按它判会让第三层里的件**在最外层容器那一页上不画选中框**（正好是最需要的那一页）。
              const root = chainOf(el.id)?.[0]?.el ?? el;
              if (root.page !== p) return null; // 别的页上的不画在这儿
              const at = absOf(el); // 容器里的要一路加上去，否则选中框画在错的地方
              return (
                <div
                  key={id}
                  /* 🔴 **就地编辑的那一件，选中框让位**（`ice-sel-editing`）：两个框现在已经
                     **逐点重合**了（用户口径 2026-10-12「与元素框逐点相同」），再画一圈描边就是
                     同一根线画两遍；更要紧的是它 `z-index` 1000000、压在**同层的编辑框上面**
                     —— 不让位的话点在编辑框里的每一下都落在它身上，光标都放不下去。
                     ⚠️ 只是**不出声 + 不挡路**（`pointer-events:none`），八颗把手照旧能按。 */
                  className={`ice-sel${id === editing ? ' ice-sel-editing' : ''}`}
                  // 🔴 **必须带 `data-el-id`**：选中框压在被选元素**上面**，
                  //    不带的话它会把「按住元素本体拖动」那一下吞掉 —— 第一次点能选中（那时还没有框），
                  //    之后再想拖就永远落空（探针实测 `data-ice-drag` 一直是空）
                  data-el-id={el.id}
                  data-el-kind={el.kind}
                  /* 🔴 **转过的那一件，选中框与八颗把手一起转**（第一百零七轮用户口径「选中框跟着转」）：
                     框自己是轴对齐的画在平铺层里的，不跟着转的话「转过的表」上会套着一个正着的框，
                     八颗把手也全落在没有东西的地方。转的是**框+把手这一整层**（同一句 `rotate`，
                     把手按百分比落在框沿 ⇒ 一起转过去正好贴在斜着的四条边上）。
                     ⚠️ 这一件是表的**子件**时也要转（`spinLinksOf` 一路上都算）—— 表转了、碗里的件
                     自然跟着转，它自己的框得跟着。 */
                  style={{ left: at.x, top: at.y, width: el.w, height: el.h, ...spinOf(spinLinksOf(el), at) }}
                  onDoubleClick={() => {
                    if (el.kind !== 'text') return;
                    // 就地改字**只有一条路**（富文本，见下面那段 JSX 的注释）—— 没有「走 chip 还是走
                    // textarea」这个岔口了：纯文字与带公式同一份，进出都走模型形。
                    setEditing(id);
                    // 新的一场：撤销的「第一步」还欠着（见 `typePushed`）
                    typePushed.current = false;
                  }}
                >
                  {HANDLES.map((h) => (
                    <span
                      key={h.id}
                      className="ice-handle"
                      data-handle={h.id}
                      style={{
                        // 长相来自共用那一份（8×8、实心 `#1677ff`、圆角 2）——`.ice-handle` 那条
                        // CSS 只剩「它是个绝对定位的盒子」，颜色一个字都不写（写了就会漂）。
                        ...HANDLE_STYLE,
                        // 落点：`left/top` 的百分比把方块送到框沿/角上，再减半个身位让它**正心**
                        // 压在那一点（`.ice-sel` 是与件等大的盒子 ⇒ 百分比就是件的那条边）。
                        // 半个身位取自 `HANDLE_SIZE`，不写死 4。
                        left: `${((h.x + 1) / 2) * 100}%`,
                        top: `${((h.y + 1) / 2) * 100}%`,
                        marginLeft: -HANDLE_SIZE / 2,
                        marginTop: -HANDLE_SIZE / 2,
                        cursor: h.cursor,
                      }}
                    />
                  ))}
                  {/* 表格的拖动把手画在**页面覆盖层**里（见上面 `grabTables`）：选中格里任意一件
                      也要在表角上出现，跟着件自己的框走会跑到错的位置。 */}

                  {/* ⚠️ 连通那两颗点**不在这里**（第八十八轮搬走了）：它们**常显**、不跟着选中走，
                      见下面 `.ice-ports` 那一层。从前那一颗 `.ice-chain` 只画在选中框上 ——
                      用户「看不见连接点」，而选中态一进编辑框整片还让位（更看不见）。 */}
                </div>
              );
            })}

          </div>
          );
        })}

        {/* 吸附辅助线（第八十八轮起**画在整摞纸的外面**，见 `guideAt` 与本层 `.ice-guides`）：
            从前它住在上面的循环里、是**某一张纸的子节点** —— 那张纸 `overflow:hidden`，
            线只能在那一页里画，跨页拖动时到纸沿就断（用户报的「被压盖」）。
            现在整层铺满 `.ice-scaler`：竖线横跨整摞纸、横线横跨整个画布。
            ⚠️ 坐标仍是页内坐标 ⇒ 只把 `guidePage` 那张纸的原点加上去。 */}
        {guides.length ? (
          <div className="ice-guides">
            {guides.map((g, i) =>
              g.v ? (
                <span key={`g${i}`} className="ice-guide ice-guide-v" style={{ left: guideAt.left + g.at }} />
              ) : (
                <span key={`g${i}`} className="ice-guide ice-guide-h" style={{ top: guideAt.top + g.at }} />
              ),
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
