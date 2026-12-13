/** 右栏「设置」里**选中一张表格**时出现的那几张卡 —— 2026-10-10「表格取代容器」那一期的入口。
 *
 *  用户口径：「删除容器，增强表格：让表格可以支持嵌套，也可以放其它元素，支持合并单元格，
 *  支持设置边框等，这样就可以完全取代容器而且更加好用」。
 *  模型层那一套（加删行列 / 合并拆分 / 按格排布 / 边框）住在 `lib/i-canvas-table.ts`，
 *  画布上那几手（点格、拖列宽、把件拖进格）住在 `ICanvasEditor.tsx`；**这一份只是入口**。
 *
 *  六张卡，各管一件事（用户口径：「所有页面的表单要统一风格，不能拥挤，要分块清晰」）：
 *   · **行列** —— 一张小网格（表长什么样、选的是哪几格，一眼看见）+ 插删行列 / 合并拆分。
 *     ⚠️ 「整表」那颗钮 2026-10-11 撤了（用户口径「删除整表按钮」，见下面那一排的注释）；
 *   · **尺寸** —— 列 / 行设尺寸（与画布上拖列宽同源）。用户口径 2026-10-10「单元格宽高要支持
 *     设置占比行或列」⇒ 2026-10-13 第一百一十四轮又追了一句「列尺寸和行尺寸要和宽高**一样支持
 *     设置百分比和数值**」：框里**填像素就是像素**（`200` 钉死 200），带 `%` 才按整表宽 / 高算
 *     —— 于是「占比」那一档从**唯一写法**降成**两种写法之一**（不填 = 等分，还是缺省）；
 *   · **格内容** —— 每一格都是一只小容器（排布 · 栏数 · 对齐 · 逐边内边距 · 斜线表头）；
 *   · **边框** —— 四颗预设（无/外框/内线/网格）+ 外框线/内线各自的线型·粗细·颜色；
 *   · **底纹** —— 一排色板（含「无」）；
 *   · **表头行** —— 首行跨页重复那一颗开关。
 *  ⚠️ **卡外面那颗「拆开表格」2026-10-12 撤了**（用户口径：「删除拆开表格（这个没作用）」）——
 *  连同模型里那支 `dissolveTable`、两处语言包的文案、钉它的用例一起清（**入口与能力一起没**，
 *  与「作答/版面」那种「只删入口」不是一回事）。要恢复得整支重写，见 `i-canvas-doc.ts` 那一轮
 *  在 `docs/ICANVAS-EXAM-DESIGN-PLAN.md` 里留下的经过。
 *  ⚠️ **「边框」「底纹」两张卡是 2026-10-11 回来的**（用户口径：「增强组件中的表格，做到类似
 *  word 的功能」）。2026-10-10 那一版把它们删掉过（「只显示虚线不需要实际线框」），
 *  `i-canvas-table.ts` 的整套边框机器跟着一起删了 —— 现在**翻回来、并往上加**（底纹 / 逐边
 *  内边距 / 斜线表头 / 表头跨页）。渲染那一层仍然**不是 `<table>` 骨架**：框线是绝对定位
 *  **画出来**的（见 `i-canvas-html.ts` 的头注释）。
 *
 *  ⚠️ **「作用范围」是这几张卡共同的主语**：选了格就是那几格、没选就是**整张表**
 *  （卡头右边那颗胶囊就是它）。所以「格内容」不选格时改的是全表 —— 那正是最常见的用法
 *  （整表一套内边距），要单独调某一格，在小网格上点一下那一格就行。
 *  🔴 **「边框」卡里那个主语只管一排预设**：预设写的是「**哪几条边有**」（选格 ⇒ 写那几格、
 *  没选 ⇒ 写表级），而**线型/粗细/颜色**（「这条线长什么样」）是**整表一套**的 ——
 *  一格里存四条边各一套线型是能存，但那种表在界面上没法读也没法改。
 *
 *  ⚠️ **卡片与行用的是与 `ICanvasEditSections` 同一套原件**（`ReportPanelKit` 的
 *  `Block` / `Field` / `RowWide`），只是**故意不 import 那两个薄壳**（`FormBlock` / `FormRow`）：
 *  `ICanvasEditSections` 要 import 本文件才能把它挂进右栏，反过来再 import 回去就是一个**环**
 *  —— 这一族为「lib 里互相 import 成环」栽过（整页白屏，控制台还不报），不值得再赌一次。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Dropdown, Input, InputNumber, Segmented, Switch } from 'antd';
import { useTranslation } from 'react-i18next';
import {
  I_CANVAS_TABLE_FILLS,
  TABLE_DEFAULT_PAD,
  TABLE_LINE_DEFAULT,
  addCol,
  addRow,
  anchorsOfRanges,
  asOneRect,
  baseRowHeightsOf,
  cellCountOfRanges,
  colWidthPatch,
  colWidthsOf,
  colWidthsOfRow,
  colsOfRanges,
  perRowWidthsOf,
  colsOf,
  edgeLineOf,
  lineOf,
  mergeRect,
  normRanges,
  patchCellsIn,
  percentagesAfterEdit,
  presetBitsOf,
  presetNameOf,
  removeCol,
  removeRow,
  rowHeightPatch,
  rowHeightsOf,
  rowPxForPct,
  rowsOf,
  rowsOfRanges,
  setCellSides,
  setTableBorderPreset,
  splitAt,
  tableBorderPresetOf,
  tableBoxes,
  toggleCellRange,
  type ICanvasCellLayoutPatch,
  type ICanvasCellRange,
  type ICanvasTablePreset,
  type ICanvasTableSide,
} from '../lib/i-canvas-table';
import { I_CANVAS_HF_COLORS } from '../lib/i-canvas-hf';
import { alignSelection } from '../lib/i-canvas-align';
import { alignNumericColumns, centerTableHeader, equalizeTableColumns, fitTableColumns } from '../lib/i-canvas-table-align';
import { updateEl } from '../lib/i-canvas-doc';
import { parseSizeInput } from '../lib/i-canvas-model';
import type { ICanvasTableEl, ICanvasTableLine } from '../lib/i-canvas-model';
import { Block, Field, FILL, GAP, Hint, RowWide, WIDE } from './ReportPanelKit';
import type { ICanvasEdit } from '../lib/use-i-canvas-doc';

/* ------------------------------ 卡片与行（与 ICanvasEditSections 同一套） ------------------------------ */

/** **四条边的次序**：逐边那支笔上那四颗钮就按这个次序排（上 / 下 / 左 / 右）。
 *  ⚠️ 与 `ICanvasTableSide` 的**声明**次序（上右下左）不同 —— 那个是渲染与导出的绕行次序
 *  （顺时针一圈），这个是**人看的方向盘**，两件事别混。 */
const SIDE_ORDER: readonly ICanvasTableSide[] = ['top', 'bottom', 'left', 'right'];

/** 那四颗钮上的短名（读作「上边」「下边」…）。 */
const SIDE_LABEL: Record<ICanvasTableSide, string> = { top: '上', bottom: '下', left: '左', right: '右' };


/** 一张卡：与 `ICanvasEditSections` 的 `FormBlock` 逐字相同（`Block` + `.pf-block` 那条
 *  「块与块之间 12」）。注释见上面文件头最后一条。
 *  ⚠️ `hint` 进标题旁那颗 ⓘ（`Block` 的解释型话术），正常态不出现在屏幕上。 */
function Card({ title, extra, hint, children }: { title: ReactNode; extra?: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="pf-block">
      <Block label={title} action={extra} hint={hint}>
        {children}
      </Block>
    </div>
  );
}

/** 一行：与 `FormRow` 逐字相同（标注在上、唯一那件控件吃满整宽 —— 判据在 index.css 的
 *  `.pf-field > *:only-child` 一处）。 */
function Row({ label, children }: { label?: ReactNode; children: ReactNode }) {
  const body = (
    <RowWide className="pf-field" style={{ flexWrap: 'wrap' }}>
      {children}
    </RowWide>
  );
  return label != null ? <Field label={label}>{body}</Field> : body;
}

/** **尺寸那一格**（「尺寸」卡里列/行那一排用的）—— **文本框**，`300` 与 `50%` 两种写法都收。
 *
 *  与「位置与尺寸」卡里的 W / H 那两格是**同一套**（见 `ICanvasEditSections.sizeChanged`）：
 *  · `InputNumber` 收不下一个百分号 ⇒ 只能是 `Input`；
 *  · **提交在失焦 / 回车那一刻**，不是每敲一个字（每敲一下就提交的话，「2」还没敲完
 *    「0」就先把这一列定成 2 了）。
 *
 *  🔴 **草稿住在这里**（受控）：模型一变（拖了别的列、表变宽了、清空回了灰字）就跟着走；
 *  打字过程中模型不变 ⇒ 光标不被打断，字打得连。
 *  🔴 **只在「真的改了字」的那一次失焦才提交**（`draft !== null && draft !== value`）：
 *  不判这一条的话，点着面板划一圈、每碰一格就白走一趟写口 —— 它们是写不出变化的，
 *  最后是**白记一串撤销**（`put` 只在 `next !== el` 时才写，可那几支每次都造新对象）。
 *  ⚠️ 提交完（不管写没写得成）草稿就丢掉 ⇒ **看不懂的输入（`abc` / `0`）框里弹回原值**，
 *  正是 W / H 那条「解析不出来＝什么都不做」在屏幕上的样子。 */
function SizeBox({
  value,
  placeholder,
  disabled,
  title,
  onSubmit,
}: {
  /** 框里该显示的数（**像素**；`''` = 这一档还没设过，只剩灰字）。 */
  value: string;
  placeholder: string;
  disabled?: boolean;
  title: string;
  onSubmit: (text: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      size="small"
      style={WIDE}
      disabled={disabled}
      title={title}
      value={draft ?? value}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const text = draft;
        setDraft(null);
        if (text !== null && text !== value) onSubmit(text);
      }}
      onPressEnter={(e) => (e.target as HTMLInputElement).blur()}
    />
  );
}

/* ------------------------------ 那一档 ------------------------------ */

export function ICanvasTablePanel({ edit, el }: { edit: ICanvasEdit; el: ICanvasTableEl }) {
  const { t } = useTranslation();
  const m = edit.model!;
  /** 预览态只读。⚠️ antd 的 `componentDisabled` 管不到 `Segmented`（它不消费那个 context）——
   *  与同栏其它分段器同一条，一颗一颗显式关。 */
  const ro = edit.mode !== 'edit';
  const rows = rowsOf(el);
  const cols = colsOf(el);

  /** 选中的那几块格（**这张表的**才算数）。`null` = 没选 = **整表**（见文件头那条共同主语）。
   *  🔴 **一到多块**（Ctrl 点一格加/减，见 `ICanvasEditor` 的 `pickCellAt` 与
   *  `i-canvas-table.ts` 的 `toggleCellRange`）；`sels[0]` 是**手上最新那一块**。 */
  const sels = edit.cellSel?.tableId === el.id ? normRanges(el, edit.cellSel.ranges) : null;
  /** **单一矩形**那一份（只读的读数用它；多块时取手上最新那一块）。
   *  ⚠️ 写口**不用**它 —— 写口一律走下面那份 `writeRanges`（逐块都写到）。 */
  const range: ICanvasCellRange = sels?.[0] ?? { r0: 0, c0: 0, r1: rows - 1, c1: cols - 1 };
  /** **写口**那份选区列表：没选格 ⇒ 「整表」那一块（于是「整表」与「全选」写下去是同一件事）。 */
  const writeRanges: ICanvasCellRange[] = sels ?? [range];
  /** 选区里那些**锚点**格（被合并盖住的位置不算一格）—— 读当前值、拆分、合并都走这一份。
   *  ⚠️ 收的是**锚点落在选区内**的格（`patchCells` 那条老口径），与下面 `scopeBoxes`
   *  那份「**相交**」的**故意不是同一套**：差别只在「合并格被选到一半」时，
   *  见 `scopeBoxes` 上面那段。 */
  const boxes = tableBoxes(el);
  const anchors = boxes
    .flat()
    .filter((b) => writeRanges.some((rg) => b.r >= rg.r0 && b.r <= rg.r1 && b.c >= rg.c0 && b.c <= rg.c1));

  /** **写模型**。⚠️ 同一个对象 = 什么都没变：`pushHistory` 只在 `next === present` 时早退，
   *  没变也写进去就是**白记一步撤销**（`i-canvas-table.ts` 里那几支对「无事可做」一律返回原对象，
   *  正是为了这一道闸）。 */
  const put = (next: ICanvasTableEl) => {
    if (next !== el) edit.edit(updateEl(m, el.id, next as never));
  };
  /** 换作用范围。**每一处都先 `normRanges`**：删完行列之后旧选区还在界面上活着，不夹就取到表外。
   *  ⚠️ `base` 是**夹取要按哪一版表**算 —— 删掉几行之后必须按**新的那一版**（按旧版夹的话，
   *  选区会停在已经不存在的那一行上，下次点按打在空气里）。
   *  ⚠️ 空数组 ⇒ **整个清掉**（`null` ＝整表那一档），别留一个空壳。 */
  const setRanges = (list: ICanvasCellRange[], base: ICanvasTableEl = el) =>
    edit.setCellSel(list.length ? { tableId: el.id, ranges: normRanges(base, list) } : null);

  /* ------------------------------ 小网格上的一次拖选 ------------------------------ */

  /** 按下那一格（拖选中它当锚点）。**放 ref 不放 state**：`pointerenter` 里读的要当帧的值。 */
  const pick = useRef<{ r: number; c: number } | null>(null);
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    if (!picking) return;
    // **松手落在哪儿都算**（拖到格子外面松手也一样）⇒ 监听挂在 window 上，不靠格子的 pointerup
    const end = () => {
      pick.current = null;
      setPicking(false);
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [picking]);

  /* ------------------------------ 行列 ------------------------------ */

  /** 删掉选区覆盖的那几行 / 几列。🔴 **从下往上删**：从上往下的话，删完第一行，下面那些行号当场就变了。
   *  ⚠️ 只剩一行 / 一列时那两支返回原对象（删光的表画不出来）⇒ 一路删下来到 1 就自己停住。
   *  🔴 **多块时删的是并集**（Ctrl 选了第 1、3 行 ⇒ 正好删这两行；中间没选的那一行一个字节不动）。 */
  const removeLines = (dels: number[], one: (t: ICanvasTableEl, at: number) => ICanvasTableEl) => {
    let next = el;
    for (const at of [...dels].sort((a, b) => b - a)) next = one(next, at);
    put(next);
    // 行号列号可能已经越界：把选区夹回表内（**按新的那一版**夹，见 `setRanges` 那条）
    if (next !== el && sels) setRanges(sels, next);
  };

  /** 合并 / 拆分。**拆分是逐格拆**（选区里每一格，本来就合并的那几格才会动）——
   *  一条路径管「拆一格」与「拆一片」，不必再分两种入口。
   *  🔴 **合并只对「一整块」有意义**（用户口径 2026-10-13 选「多块时禁用并写出原因」）：
   *  多块时这一颗灰着（见下面那一排），`one` 为 `null` 时**什么都不做** —— 拿外接框去合并
   *  会把两块之间**用户没选的那几格**一起吃掉。 */
  const oneRect = asOneRect(writeRanges);
  const doMerge = () => {
    if (oneRect) put(mergeRect(el, oneRect.r0, oneRect.c0, oneRect.r1, oneRect.c1));
  };
  const doSplit = () => {
    let next = el;
    for (const a of anchors) next = splitAt(next, a.r, a.c);
    put(next);
  };
  /** 多块时的理由（写在「合并」那一排底下）——`null` ＝ 没这回事，不画那一行。 */
  const mergeHint = sels && sels.length > 1 ? t('icanvas.props.table.mergeHint', { defaultValue: '选了好几块不相邻的格子，合并只对一整块有意义，已停用。' }) : null;

  /** 卡头右边那颗读数：**当前作用的范围**（整表 / 第 2 行 3 列 / 2 × 3 格 / 已选 3 格）。
   *  ⚠️ 多块时报**总格数**（不报某一块的尺寸 —— 那会把「手上最新那一块」冒充成整个选区）。 */
  const rangeText = sels
    ? sels.length > 1
      ? t('icanvas.props.table.multiCells', { n: cellCountOfRanges(sels), defaultValue: '已选 {{n}} 格' })
      : range.r0 === range.r1 && range.c0 === range.c1
        ? t('icanvas.props.table.atCell', { r: range.r0 + 1, c: range.c0 + 1, defaultValue: '第 {{r}} 行 {{c}} 列' })
        : t('icanvas.props.table.atRange', { r: range.r1 - range.r0 + 1, c: range.c1 - range.c0 + 1, defaultValue: '{{r}} × {{c}} 格' })
    : t('icanvas.props.table.whole', { defaultValue: '整表' });

  /* ------------------------------ 格内容 ------------------------------ */

  /** 选中那几格**共同的**字段值（各格不一样 / 都没写 ⇒ `undefined`：界面上显示成空 = 跟随缺省）。
   *  ⚠️ 不给「取第一格的值」：多选时那样显示的是一个**可能不成立**的读数。 */
  function shared<K extends keyof ICanvasCellLayoutPatch>(k: K): ICanvasCellLayoutPatch[K] | undefined {
    const vals = anchors.map((a) => a.cell[k]);
    return vals.length > 0 && vals.every((v) => v === vals[0]) ? vals[0] : undefined;
  }
  const setCells = (patch: ICanvasCellLayoutPatch) => put(patchCellsIn(el, writeRanges, patch));
  /** 选区**生效**的排布 —— `cell?.layout ?? table.layout ?? 'column'`，与 `boxEnvOf`
   *  （`i-canvas-flow.ts`）和 `cellFreeOf`（`i-canvas-table.ts`）**同一句话**。
   *  🔴 **少了 `el.layout` 那一档的话**：整表写着「自由」而各格没写的卷子（老容器迁过来的、
   *  或 AI 写出来的 `.ick`）面板会读成「竖排」—— 三件控件**亮着却什么都不动**（排版那一支
   *  整片跳过对齐/栏数），正是这一轮要治的那类「点了没反应」。
   *  ⚠️ 各格**不一样**时 `shared` 给 `undefined` ⇒ 按缺省（竖排），与下面那条同一条。 */
  const layoutMode = shared('layout') ?? el.layout ?? 'column';
  /** 选区现在是**横排**吗（缺省与 `boxEnvOf` 同一条：没写 = 竖排）。**栏数**那一格的标注
   *  跟着它换词（横排下它是「一行几件」，不是「均分成几栏」）。 */
  const rowMode = layoutMode === 'row';
  /** 🔴 选区现在是**「自由」**吗（用户口径 2026-10-11 第八十二轮：「设置成自由后应该要**禁用
   *  对齐方式**，不受对齐方式约束」）。自由档的件各按自己的 `x`/`y` 摆（`i-canvas-flow.ts`
   *  那一支整片跳过靠边/分栏），**「栏数 / 每行件数」「水平对齐」「垂直对齐」三样都无处可施**
   *  ⇒ 三样一起灰（用户答的是「一起置灰」）。
   *  ⚠️ **不能只灰不认**：渲染/导出也一并掐掉（`cellFreeOf` 那一处，见 `i-canvas-table.ts`）
   *  —— 灰着而底下还生效，那叫「换了个样子」，不叫禁用。
   *  ⚠️ 读的是 `layoutMode`（选区**生效**的那一档，见上）—— 这里问的是**选区**，
   *  各格不一样时 `shared` 给 `undefined` ⇒ 按缺省（竖排）**不灰**，与「不猜一个可能不成立
   *  的读数」同一条。 */
  const freeMode = layoutMode === 'stack';

  /* ------------------------------ 边框 ------------------------------ */

  /** 与选区**相交**的锚点格（边框那一卡用它，不用上面那份 `anchors`）。
   *  ⚠️ 两份的差别只在「合并格被选到一半」时：`anchors` 收的是**锚点落在选区内**的格
   *  （`setCells` 那条老口径），而写边框的是 `setTableBorderPreset`，它按**相交**算
   *  （`selectionBoxOf` 同一条）—— 读数要跟写口用同一套，不然面板说「这里有一条线」、
   *  点下去改的却是另一格。
   *  ⚠️ **多块时是这几块的并集**（Ctrl 选了哪几块就收哪几块）。 */
  const scopeBoxes = anchorsOfRanges(el, writeRanges);

  /** 这一档现在是哪一颗预设。🔴 `undefined` = **读不出来**（选区内各格不一样 / **多块时各块
   *  不一样**）—— 那时**线型/粗细/颜色那两行整排禁用**：猜一个出来一写下去就把各格原来
   *  不同的线一起抹平了。 */
  const preset = sels
    ? sels.length === 1
      ? tableBorderPresetOf(el, sels[0])
      : (() => {
          const each = sels.map((rg) => tableBorderPresetOf(el, rg));
          return each.length > 0 && each.every((p) => p === each[0]) ? each[0] : undefined;
        })()
    : tableBorderPresetOf(el, null);
  const bits = preset ? presetBitsOf(preset) : undefined;
  /** 这一档**最上最左**那一格 —— 它的上边一定在这一档的外沿上（`scopeBoxes` 只收相交的格）。 */
  const box0 = scopeBoxes[0];
  /** 外沿那条线**现在是什么样**。
   *  · **整表那一档读表级那份定义**（`el.border.outer`）—— 这一卡写的就是它，读写同一个地方；
   *    读「画出来的那条」的话，某一格自己盖过一条线时，控件显示的是**那一格**的样子，
   *    而改一下写回去的却是表级 —— 显示的与写的不是一个东西。
   *  · **选了格子读画出来的那条**（本格写的最优先、没有才轮到表级）—— 那一档写的正是这几格。 */
  const outerNow = sels ? (box0 ? edgeLineOf(el, box0.r, box0.c, 'top', box0.cs, box0.rs) : undefined) : lineOf(el.border?.outer);
  /** 这一档**里面**真有一条共用的边时，那条边是哪一条（只有一格时没有内线可读 ⇒ `undefined`）。 */
  const innerEdge = (() => {
    if (!box0) return undefined;
    if (scopeBoxes.some((b) => b.r === box0.r && b.c === box0.c + box0.cs)) return { r: box0.r, c: box0.c, side: 'right' as const, cs: box0.cs, rs: box0.rs };
    if (scopeBoxes.some((b) => b.c === box0.c && b.r === box0.r + box0.rs)) return { r: box0.r, c: box0.c, side: 'bottom' as const, cs: box0.cs, rs: box0.rs };
    return undefined;
  })();
  /** 内线同理（整表那一档读 `el.border.inner`；选了格子读那几条边里真画着的那条）。 */
  const innerNow = sels
    ? innerEdge
      ? edgeLineOf(el, innerEdge.r, innerEdge.c, innerEdge.side, innerEdge.cs, innerEdge.rs)
      : undefined
    : lineOf(el.border?.inner);

  /** **写边框** —— 面板上所有动边框的控件都走这一个出口（写哪儿由 `sels` 定，见文件头那条）。
   *  ⚠️ **逐块写一遍**（多块时每一块都是「外沿走外框、里面走内线」那套算术，各写各的）。 */
  const writeBorder = (p: ICanvasTablePreset, o?: ICanvasTableLine, i?: ICanvasTableLine) => {
    let next = el;
    for (const rg of writeRanges) next = setTableBorderPreset(next, sels ? rg : null, p, o ?? outerNow ?? undefined, i ?? innerNow ?? undefined);
    put(next);
  };

  /** **改一条线的样子**（线型/粗细/颜色）。
   *  🔴 顺带把那一条**打开**（`[which]: true`）：用户在「无」的表上把外框线改成虚线，
   *  意思显然是「要一条虚线外框」，不是「把虚线记在一个不显示的地方」。
   *  ⚠️ 只在读得出预设时才动（`bits === undefined` 那两行本来就禁用着，这里是第二道闸）。 */
  const editLine = (which: 'outer' | 'inner', patch: Partial<ICanvasTableLine>) => {
    if (!bits) return;
    const base = (which === 'outer' ? outerNow : innerNow) ?? TABLE_LINE_DEFAULT;
    const next: ICanvasTableLine = { ...base, ...patch };
    const nb = { ...bits, [which]: true };
    writeBorder(presetNameOf(nb.outer, nb.inner), which === 'outer' ? next : undefined, which === 'inner' ? next : undefined);
  };

  /** **一排线样子**（线型 / 粗细 / 颜色）—— 外框线、内线、以及**逐边那支笔**共用这一排
   *  （三处各写一套迟早长成三种脾气）。`set` 决定这一排写哪儿。
   *  ⚠️ `none` 那一档**只有逐边那排有**：预设那两排用「哪几条边有线」表达「不要」（见文件头那条）
   *  —— 而逐边这一支手上没有「哪几条边」这个开关，得能明说「这一条不要」。 */
  const lineEditor = (
    label: string,
    cur: { style: string; weight: number; color: string } | undefined,
    set: (patch: Partial<ICanvasTableLine>) => void,
    off: boolean,
    none = false,
  ) => (
    <>
      <Row label={label}>
        <Segmented
          block
          size="small"
          disabled={off}
          value={cur?.style ?? (none ? 'none' : 'solid')}
          onChange={(v) => set({ style: v as ICanvasTableLine['style'] })}
          options={[
            { value: 'solid', label: t('icanvas.props.table.solid', { defaultValue: '实线' }) },
            { value: 'dashed', label: t('icanvas.props.dashed', { defaultValue: '虚线' }) },
            { value: 'dotted', label: t('icanvas.props.table.dotted', { defaultValue: '点线' }) },
            { value: 'double', label: t('icanvas.props.table.double', { defaultValue: '双线' }) },
            ...(none ? [{ value: 'none', label: t('icanvas.props.table.none', { defaultValue: '无' }) }] : []),
          ]}
        />
      </Row>
      {/* 粗细与颜色是**同一条线的两个读数** ⇒ 并排一行（清空粗细 = 回到缺省 1px，
          与「清除用删空字段」同一条：那一条线自己还在）。 */}
      <Row>
        <div style={{ ...FILL, minWidth: 92 }}>
          <Field label={t('icanvas.props.weight', { defaultValue: '粗细' })}>
            <InputNumber
              style={WIDE}
              size="small"
              min={0}
              max={12}
              disabled={off}
              placeholder={String(TABLE_LINE_DEFAULT.weight)}
              value={cur?.weight ?? null}
              onChange={(v) => set({ weight: v == null ? TABLE_LINE_DEFAULT.weight : Math.max(0, Math.round(v)) })}
            />
          </Field>
        </div>
        <div style={{ ...FILL, minWidth: 92 }}>
          <Field label={t('icanvas.props.text.color', { defaultValue: '颜色' })}>
            <Dropdown
              trigger={['click']}
              disabled={off}
              menu={{
                selectable: true,
                selectedKeys: [cur?.color ?? TABLE_LINE_DEFAULT.color],
                items: [
                  ...I_CANVAS_HF_COLORS.map((c) => ({
                    key: c,
                    label: (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <span className="hf-swatch" style={{ background: c }} />
                        {c}
                      </span>
                    ),
                  })),
                  { type: 'divider' as const },
                  { key: '__none', label: t('icanvas.props.text.colorNone', { defaultValue: '默认颜色' }) },
                ],
                onClick: ({ key }) => set({ color: key === '__none' ? TABLE_LINE_DEFAULT.color : key }),
              }}
            >
              <Button size="small" style={WIDE} disabled={off}>
                <span className="hf-swatch" style={{ background: cur?.color ?? TABLE_LINE_DEFAULT.color, marginInlineEnd: 4 }} />
                {t('icanvas.props.text.color', { defaultValue: '颜色' })}
              </Button>
            </Dropdown>
          </Field>
        </div>
      </Row>
    </>
  );

  /* ------------------------------ 逐边（边框刷） ------------------------------ */

  /** **点亮了哪几条边**（逐边那支笔的「先选边」）。**本地 state**：它是**手法**不是文档内容
   *  —— 不写进模型、不进撤销，换一格重新点就是了。没点亮任何一条时下面那三行整排灰着。 */
  const [brushSides, setBrushSides] = useState<ICanvasTableSide[]>([]);
  const brushOn = brushSides.length > 0 && !ro;
  /** 点亮的那几条边**现在画出来的是什么**（读第一条，与 `outerNow` 同一手法 —— 多选时读第一条
   *  只是个读数，写下去的是同一套，不猜「几条边各不一样」这种情形）。 */
  const brushNow =
    box0 && brushSides.length > 0 ? edgeLineOf(el, box0.r, box0.c, brushSides[0]!, box0.cs, box0.rs) : undefined;
  /** **落笔**：把点亮的那几条边设成 `patch` 叠在当前那条线上的样子。
   *  ⚠️ 底那条线**取现在的**（没线就取缺省）—— 「把外框改成虚线」的下一句是「再粗一点」，
   *  那时用户心里那条线还是刚刚那条虚线，从缺省重新起步会把它悄悄改回实线。
   *  🔴 **只写这几格自己的 `border`、不写表级**：表级那个 `{outer, inner}` 只分「外沿 / 内部」
   *  两档，**表达不了四条边各不相同** —— 而「四条边单独设置」正是这一支存在的理由。 */
  const brush = (patch: Partial<ICanvasTableLine>) => {
    if (!brushOn) return;
    let next = el;
    for (const rg of writeRanges) next = setCellSides(next, rg, brushSides, { ...(brushNow ?? TABLE_LINE_DEFAULT), ...patch });
    put(next);
  };

  /* ------------------------------ 尺寸：列 / 行按占比 ------------------------------ */

  /** **一排尺寸输入**（列一排、行一排）—— 用户口径 2026-10-10「单元格宽高要支持设置占比行或列」
   *  ＋ 2026-10-13「列尺寸和行尺寸要和宽高**一样支持设置百分比和数值**」。
   *
   *  · 读的是**当前生效的像素**（`colWidthsOf` / `rowHeightsOf`，与画布上画出来的是同一份）
   *    ⇒ 拖过列宽之后再打开面板，读数就是拖完的那个宽。
   *  · 🔴 **框里显示的是像素**（用户 2026-10-13 追问后钉的口径：「**数值=像素，框里显示像素**」）
   *    —— 与「位置与尺寸」卡里的 W / H 同一条：填 `200` 钉死 200 像素、填 `50%` 按**这张表自己的
   *    宽 / 高**算。于是「列 1 填 200」画出来就**正好是 200**，不必再拿表宽心算百分比。
   *  · **灰字 = 还没设过**（等分时那一份像素）：与同一栏「栏数」「内边距」同一手法 ——
   *    清空即无、不填就吃缺省。
   *  · 🔴 **写的时候整条数组一起补齐**：`colW` / `rowH` 长度对不上会被当成「没设」
   *    悄悄回落到等分（`colWidthsOf` / `rowsByRatio` 那条判法）—— 只写一半等于白写。
   *  · 🔴 **余量一律摊给其余各格**：不摊的话「列 1 填 30、列 2 留 50」写进去是 30:50 ⇒
   *    实际画出来 37.5%，**填 30 得 37**，而且紧接着再填 70 还会再漂一次。
   *  · 🔴 **两轴怎么摊是故意不一样的**（第一百一十三轮）：
   *    **列** —— 表的**宽是定死的**，余量只能摊给同一行里别的列
   *    （百分比走 `percentagesAfterEdit`、像素走 `colWidthPatch`）；
   *    **行** —— 高**本来就是各行之和** ⇒ 别的行**一个像素不动**、**表格被推着走**
   *    （`rowHeightPatch`，用户口径「不要改变其它行，让表格被推着走」）。
   *  · 清空一格 ⇒ 列：**这几行回到等分**（不牵连别的行）；行：**这一行回到它自己的内容地板**
   *    （其余行照旧、表高跟着缩）。两处都不是「整表一起重排」——那正是要治的那件事。
   *  · 看不懂的东西（`abc` / `0` / 负数）⇒ **什么都不做**，框里弹回原值
   *    （`parseSizeInput` 的规矩，与 W / H 同一条）。
   *  · ⚠️ **行有内容地板**：某一行的像素小到装不下它自己的内容时，
   *    `rowsByRatio` 会把它顶到内容高、余量再分给别的行（用户看到的是「这一行不听话」——
   *    那是刻意的：`overflow:hidden` 把内容裁掉比「比例不准」难受得多）。 */
  const shareInputs = (axis: 'col' | 'row') => {
    const key = axis === 'col' ? 'colW' : 'rowH';
    const n = axis === 'col' ? cols : rows;
    // 🔴 **列这一轴可能逐行各有一份**（用户口径 2026-10-11「只需要拖动选中格子的边框」）：
    //    已经逐行的表读**选区第一行**那一份（没选格就是第 0 行）—— 读整表那份（`colWidthsOf`）
    //    会给出一排跟画布上**对不上**的数（拖过之后那几行根本不看 `colW` 了）。
    const perRow = axis === 'col' ? perRowWidthsOf(el) : null;
    const px = axis === 'col' ? (perRow ? colWidthsOfRow(el, range.r0) : colWidthsOf(el)) : rowHeightsOf(el);
    const sum = px.reduce((a, b) => a + b, 0) || 1;
    const raw = el[key];
    const isSet = perRow ? true : Array.isArray(raw) && raw.length === n && raw.some((v) => Number(v) > 0);
    /** 两份数（像素 / 比例）**逐位相同**吗。`undefined` 与任何一份都算不同（「没设过」是一档
     *  **状态**，不是「长度 0 的数组」）—— 判它才能让「失焦走一趟、其实什么都没改」不白记一步撤销。 */
    const sameNums = (a: readonly number[] | undefined, b: readonly number[]): boolean =>
      Array.isArray(a) && a.length === b.length && a.every((v, k) => v === b[k]);
    /** **列**那一轴共用的壳：`plan` 给出「这一行现有的像素 → 新的那一份」（`null` = 清空 ⇒ 等分）。
     *
     *  🔴 **只改挨着的那几行**（逐行的表 / 「只选了几行」都走这里）：被改的那几行按 `plan` 算，
     *  其余行**原样带过去**（一个字节都不动）。多块时是**并集**（Ctrl 选了第 1、3 行 ⇒
     *  正好改这两行的列宽，中间那一行一个字节不动）。 */
    const patchCols = (plan: (cur: number[]) => number[] | null) => {
      const inScope = rowsOfRanges(writeRanges).filter((r) => r < rows);
      // 规整的表 + 整表范围 ⇒ 还是写 `colW`：与从前逐字节一样，也不给老文件凭空多一个键
      if (!perRow && inScope.length === rows) {
        const next = plan(colWidthsOf(el));
        if (!next) { if (el.colW) put({ ...el, colW: undefined } as ICanvasTableEl); return; }
        if (sameNums(el.colW, next)) return;
        put({ ...el, colW: next } as ICanvasTableEl);
        return;
      }
      if (!inScope.length) return;
      const rowsAll = Array.from({ length: rows }, (_, r) => r);
      const next = rowsAll.map((r) => (perRow && !inScope.includes(r) ? [...perRow[r]] : colWidthsOfRow(el, r)));
      let changed = false;
      for (const r of inScope) {
        // 清空一格 = **这几行**回到等分（不牵连别的行）
        const after = plan(next[r]) ?? (new Array(cols).fill(1) as number[]);
        if (!sameNums(next[r], after)) changed = true;
        next[r] = after;
      }
      if (changed) put({ ...el, colWByRow: next } as ICanvasTableEl);
    };
    /** **列**尺寸填了一个**百分比** —— 照旧那一支（第八十轮起逐字节没动）：按**整数百分比**摊。 */
    const putColsPct = (i: number, pct: number) => patchCols((cur) => percentagesAfterEdit(cur, i, pct));
    /** **列**尺寸填了一个**像素数**（用户口径「数值=像素」）—— 精确摊、`Σ` 守恒
     *  （见 `colWidthPatch`：与百分比那一支是同一件事的两种精度）。 */
    const putColsPx = (i: number, target: number) => patchCols((cur) => colWidthPatch(cur, i, target));
    /** **行尺寸**那一排（用户口径 2026-10-13 第一百一十三轮「表格改变行高的时候，**不要改变其它行**，
     *  让表格被推着走」）：只改这一行的像素高，其余各行**一个字节不动**，`el.h` 跟着等于各行之和。
     *  🔴 **与列那一轴故意不一样**（列走 `percentagesAfterEdit` / `colWidthPatch`：「其余列按原来的
     *  相对比例摊掉余量」）：表的**宽是定死的**，摊不掉就没处去；行的高**本来就是各行之和**
     *  ⇒ 这一轴「其余行不动、表高跟着走」（`rowPxForPct` 解的就是这条方程）。
     *  · **清空一格** ⇒ 这一行回到**它自己的内容地板**（`clearRows`；其余行照旧、表高跟着缩）
     *    —— 不是列那一轴的「这几行回到等分」：那得把别的行也重摊一遍，正是这一轮要治的那件事。
     *  · 全表都回到各自的地板 ⇒ **`rowH` 键整个删掉**（`el.h = Σbase`）：这才是「没设过」那一档，
     *    右栏那几个框跟着变回灰字（不删的话它们会一直显示着数，用户没有路退回去）。 */
    const putRows = (i: number, v: number) => {
      const base = baseRowHeightsOf(el);
      const { h, rowH } = rowHeightPatch(px, base, i, v);
      const plain = rowH.every((x, k) => x === base[k]);
      const nextRowH = plain ? undefined : rowH;
      if ((nextRowH === undefined ? el.rowH === undefined : sameNums(el.rowH, nextRowH)) && el.h === h) return;
      put({ ...el, h, rowH: nextRowH } as ICanvasTableEl);
    };
    /** 清空一格 ⇒ 这一行回到**它自己的内容地板**（其余行照旧、表高跟着缩）。 */
    const clearRows = (i: number) => putRows(i, baseRowHeightsOf(el)[i] ?? 0);
    /** 那一格**填进去之后写什么**（清空 / `50%` / `200` 三种）。
     *  🔴 走到这里的前提是**用户真的改了字**（`SizeBox` 那一头判的）⇒ 这里不必再防「碰一下就写」。 */
    const submit = (i: number, text: string) => {
      const s = String(text ?? '').trim();
      if (!s) {
        // 清空 ⇒ 回缺省那一档（列：这几行回到等分；行：这一行回到自己的内容地板）
        if (axis === 'col') patchCols(() => null);
        else clearRows(i);
        return;
      }
      const parsed = parseSizeInput(s);
      if (!parsed) return; // 看不懂（乱写 / 0 / 负数）⇒ 什么都不做，`SizeBox` 那头把字弹回原值
      if (axis === 'col') {
        if (parsed.mode === 'pct') putColsPct(i, parsed.pct);
        else putColsPx(i, parsed.px);
        return;
      }
      // 行：`%` 先折成像素（`rowPxForPct` 解的正是「这一行占整表高的百分之几」那条方程）
      putRows(i, parsed.mode === 'pct' ? rowPxForPct(px, i, parsed.pct) : parsed.px);
    };
    // 🔴 **一排最多 4 个**（用户口径 2026-10-11）：格子超过 4 个时**换行**，不是一路挤成一条。
    //    `basis` 按「这一排几个」算，正好铺满并且**装不下第 5 个**（`(per-1)` 个间距摊进这 `per` 份）
    //    —— 用 `FILL`（`flex: 1 1 0`）的话 8 列就是 8 个挤成一排，每个都窄得填不了数。
    //    ⚠️ `minWidth: 46` 兜住窄面板：宁可这一排只放 3 个，也不许把输入框压成一条缝。
    const per = Math.min(n, 4);
    const itemStyle = { flex: `0 1 calc(${100 / per}% - ${(GAP.row * (per - 1)) / per}px)`, minWidth: 46 };
    // 空框里那行灰字的说明（`title` ⇒ 划过弹原生灰框）：与卡片底下那句 hint 同一个键
    const tip = t('icanvas.props.table.sizeUnitHint', { defaultValue: '填 200 钉死 200 像素；填 50% 按整表算' });
    return px.map((p, i) => (
      <div key={i} style={itemStyle}>
        <Field label={String(i + 1)}>
          <SizeBox
            value={isSet ? String(Math.round(p)) : ''}
            placeholder={String(Math.round(sum / n))}
            disabled={ro}
            title={tip}
            onSubmit={(text) => submit(i, text)}
          />
        </Field>
      </div>
    ));
  };

  return (
    // 🔴 **这里必须是 Fragment，不能是 `<div>`**（用户口径 2026-10-13 第一百一十四轮：「行列卡片
    //    与上方没有间距」）：卡片之间的 12px 间距是 `index.css` 里那条 `.pf-block + .pf-block`
    //    给的 —— 它认的是**DOM 上的相邻兄弟**。套一层 `<div>` 的话这一档的第一张卡
    //    （「行列」）前面隔着的就是那个包裹 div、不是上一张卡的 `.pf-block` ⇒ 紧贴着上面。
    //    文字那一档（`ICanvasTextBlocks`）本来就是 Fragment，所以只有表格这儿缺这一道。
    <>
      {/* **对齐**（2026-10-19 试卷各种对齐）：整表级的三个一键动作。 */}
      <Card title={t('icanvas.props.table.alignCard', { defaultValue: '对齐' })}>
        <RowWide>
          <Button size="small" block onClick={() => put({ ...el, ...equalizeTableColumns(el) } as ICanvasTableEl)}>
            {t('icanvas.props.table.equalCols', { defaultValue: '列宽均分' })}
          </Button>
          <Button size="small" block onClick={() => put({ ...el, ...centerTableHeader(el) } as ICanvasTableEl)}>
            {t('icanvas.props.table.headerCenter', { defaultValue: '表头居中' })}
          </Button>
          <Button size="small" block onClick={() => put({ ...el, ...alignNumericColumns(el) } as ICanvasTableEl)}>
            {t('icanvas.props.table.numericRight', { defaultValue: '数字列右对齐' })}
          </Button>
        </RowWide>
        <Button
          size="small"
          block
          style={{ marginTop: 8 }}
          onClick={() => put({ ...el, ...fitTableColumns(el) } as ICanvasTableEl)}
        >
          {t('icanvas.props.table.fitCols', { defaultValue: '按内容分列宽' })}
        </Button>
        <RowWide>
          {(['left', 'center', 'right'] as const).map((a) => (
            <Button key={a} size="small" block onClick={() => edit.edit(alignSelection(m, [el.id], a), { hug: true })}>
              {a === 'left'
                ? t('icanvas.alignSel.left', { defaultValue: '左对齐' })
                : a === 'center'
                  ? t('icanvas.alignSel.center', { defaultValue: '居中' })
                  : t('icanvas.alignSel.right', { defaultValue: '右对齐' })}
            </Button>
          ))}
        </RowWide>
      </Card>
      {/* **行列** —— 小网格是这一档的主视图：加行加列之后表长什么样、现在选的是哪几格，
          都只有它说得清（纯数字要读两处才知道）。 */}
      <Card title={t('icanvas.props.table.grid', { defaultValue: '行列' })} extra={<span className="pf-pill">{rangeText}</span>}>
        {/* ⚠️ 这一行**不挂 `.pf-field`**（那是「唯一那件控件吃满整宽」那条判据的钩子）。
            🔴 **横向撑满**（用户口径 2026-10-11「行列预览横向撑满」）：从前是
            `repeat(cols, 16px)` + `maxWidth: 224` —— 一小撮方块缩在面板左边。
            现在每列 `minmax(16px, 1fr)`、这一格自己 `FILL`：**列少时均分整宽**、
            列多时保持 16px 起步并**横向滚动**（`overflow: auto` 那一头没变）。 */}
        <RowWide>
          <div
            style={{
              ...FILL,
              display: 'grid',
              gridTemplateColumns: `repeat(${cols}, minmax(16px, 1fr))`,
              gridAutoRows: '16px',
              gap: 2,
              padding: 4,
              border: '1px solid rgba(128,128,128,.25)',
              borderRadius: 6,
              background: '#fafbfc',
              // 行列多了就滚（表本身不限行列数，面板这一格不能跟着长）
              maxHeight: 176,
              overflow: 'auto',
              userSelect: 'none',
              touchAction: 'none',
            }}
          >
            {boxes.map((row) =>
              row.map((b) => {
                const on = writeRanges.some((rg) => b.r >= rg.r0 && b.r <= rg.r1 && b.c >= rg.c0 && b.c <= rg.c1);
                return (
                  <div
                    key={`${b.r}:${b.c}`}
                    style={{
                      // 跨距照搬（合并过的格子在小网格上也是**一格**）
                      gridColumn: `${b.c + 1} / span ${b.cs}`,
                      gridRow: `${b.r + 1} / span ${b.rs}`,
                      background: on ? '#d6e4ff' : '#fff',
                      border: `1px solid ${on ? '#1677ff' : '#d0d5dd'}`,
                      borderRadius: 3,
                      cursor: ro ? 'default' : 'pointer',
                    }}
                    onPointerDown={
                      ro
                        ? undefined
                        : (e) => {
                            // `preventDefault` 挡掉拖动期选字（这一下拖的是选区，不是文字）
                            e.preventDefault();
                            // 🔴 **Ctrl 点一格 = 加 / 减**（用户口径 2026-10-13「表格要支持按住
                            //    ctrl 多选单元格」，手势范围钉死「只做 Ctrl + 点一格加减」）：
                            //    与画布上那一档**同一个纯函数**，而且**不起拖动** —— 不把
                            //    `picking` 打开，指针划过别的格子就不会顺手拖出一片来。
                            if (e.ctrlKey || e.metaKey) {
                              pick.current = null;
                              setPicking(false);
                              setRanges(toggleCellRange(sels ?? [], b.r, b.c));
                              return;
                            }
                            pick.current = { r: b.r, c: b.c };
                            setPicking(true);
                            setRanges([{ r0: b.r, c0: b.c, r1: b.r, c1: b.c }]);
                          }
                    }
                    onPointerEnter={
                      ro
                        ? undefined
                        : () => {
                            const a = pick.current;
                            if (!picking || !a) return;
                            setRanges([{ r0: a.r, c0: a.c, r1: b.r, c1: b.c }]);
                          }
                    }
                  />
                );
              }),
            )}
          </div>
        </RowWide>
        {/* 插删行列：**插入 = 紧跟在选区之后**（选到最后一行就是追加到末尾）；
            **删除 = 删掉选区覆盖的那几行**。两两一组，与「页边距上下/左右」同一种读法。 */}
        <Row>
          <Button style={FILL} size="small" onClick={() => put(addRow(el, Math.max(...rowsOfRanges(writeRanges)) + 1))}>
            {t('icanvas.props.table.insertRow', { defaultValue: '插入行' })}
          </Button>
          <Button style={FILL} size="small" onClick={() => removeLines(rowsOfRanges(writeRanges), removeRow)}>
            {t('icanvas.props.table.removeRow', { defaultValue: '删除行' })}
          </Button>
        </Row>
        <Row>
          <Button style={FILL} size="small" onClick={() => put(addCol(el, Math.max(...colsOfRanges(writeRanges)) + 1))}>
            {t('icanvas.props.table.insertCol', { defaultValue: '插入列' })}
          </Button>
          <Button style={FILL} size="small" onClick={() => removeLines(colsOfRanges(writeRanges), removeCol)}>
            {t('icanvas.props.table.removeCol', { defaultValue: '删除列' })}
          </Button>
        </Row>
        {/* 对**选中的那几格**做的两件事：并起来、拆开。
            🔴 **「整表」那颗按钮 2026-10-11 撤了**（用户口径「删除整表按钮」）：它干的是
            「把格选区清掉、回到**整表**这个作用范围」，这一排的位置该留给两件真动作。
            ⚠️ **「整表」这个范围仍然到得了**：在那张小网格上从第一格拖到最后一格即可
            —— 整表一套的设置对每一格写的是同一个值。两者的分别只有一处：**不选格**写的是
            **表级缺省**（`el.border` / `el.pad`…，后加的行列也继承），**全选**给现有每一格
            各写一份值（后加的不继承）—— 日常改样式两者等价。 */}
        <Row>
          <Button
            style={FILL}
            size="small"
            disabled={!sels || !oneRect || (oneRect.r0 === oneRect.r1 && oneRect.c0 === oneRect.c1)}
            onClick={doMerge}
          >
            {t('icanvas.props.table.merge', { defaultValue: '合并' })}
          </Button>
          <Button style={FILL} size="small" disabled={!sels} onClick={doSplit}>
            {t('icanvas.props.table.split', { defaultValue: '拆分' })}
          </Button>
        </Row>
        {/* 🔴 **多块时「合并」灰着，理由就写在这儿**（用户口径 2026-10-13 选「多块时禁用并写出
            原因」）：灰着而不说理由，只是把「点了没反应」换了个样子。
            ⚠️ 「拆分」不灰 —— 它是逐格拆，多块照旧讲得通。 */}
        {mergeHint ? (
          <Row>
            <Hint>{mergeHint}</Hint>
          </Row>
        ) : null}
      </Card>

      {/* **尺寸** —— 列 / 行设尺寸（用户口径 2026-10-10「单元格宽高要支持设置占比行或列」
          ＋ 2026-10-13「列尺寸和行尺寸要和宽高一样支持设置百分比和数值」）。
          与画布上拖列宽**同源**（读的都是当前生效的像素），所以这里改完、画布与导出同时变。
          单独一张卡而不是塞进「行列」卡：那里是**表长什么样**（网格 + 插删行列 + 合并），
          这里是**每一列 / 每一行多宽多高**，一列 8 张表的表能摊出两行输入，
          塞进「行列」卡就是一张又长又杂的卡。 */}
      <Card title={t('icanvas.props.table.size', { defaultValue: '尺寸' })}>
        <Row label={t('icanvas.props.table.colSize', { defaultValue: '列尺寸' })}>{shareInputs('col')}</Row>
        <Row label={t('icanvas.props.table.rowSize', { defaultValue: '行尺寸' })}>{shareInputs('row')}</Row>
        {/* 🔴 这一句是用户 2026-10-13 追着问的那件事的答案：**框里填的数是像素**
            （与「位置与尺寸」卡里的 W / H 同一套写法）—— 填 `200` 钉死 200 像素、
            填 `50%` 按**这张表自己的宽 / 高**算。灰字是等分时那一份读数（还没设过）。 */}
        <Hint>{t('icanvas.props.table.sizeUnitHint', { defaultValue: '框里填像素（如 200）；带 % 则按整表宽 / 高算（如 50%）。清空回到等分。' })}</Hint>
        {/* ⚠️ **「旋转」那一行 2026-10-13 第一百零八轮摘掉了**（用户口径：「删除表格旋转」）——
            这一套机构整节搬去了 `lib/i-canvas-rotate.ts`，改挂在**文字与图片**上
            （面板上那一行现在在 `ICanvasEditSections.tsx` 的「位置与尺寸」卡里，读 `ROTATABLE_KINDS`）。
            表格自己**退回不转**：模型那一格（`ICanvasTableEl.angle`）已删，
            渲染、编辑器覆盖层、两个 Word/Excel 出口的相应用途一并撤掉。 */}
      </Card>

      {/* **格内容** —— 一格就是一只小容器（用户口径：「每格＝一个小容器」）：
          排布（纵排/横排/自由）+ 栏数 + **水平/垂直对齐**（两根轴各一个控件）+ 内边距。
          **不选格时改的是整张表**（`anchors` 给的就是每一格）。 */}
      <Card title={t('icanvas.props.table.cell', { defaultValue: '格内容' })} extra={<span className="pf-pill">{rangeText}</span>}>
        <Row label={t('icanvas.props.table.layout', { defaultValue: '排布' })}>
          <Segmented
            block
            disabled={ro}
            size="small"
            value={shared('layout') ?? 'column'}
            onChange={(v) => setCells({ layout: v as ICanvasCellLayoutPatch['layout'] })}
            options={[
              // ⚠️ 这两个键与「选项组」那一张卡共用（横排 / 竖排）—— 同一件事同一个词，别新造
              { value: 'column', label: t('icanvas.props.column', { defaultValue: '竖排' }) },
              { value: 'row', label: t('icanvas.props.row', { defaultValue: '横排' }) },
              { value: 'stack', label: t('icanvas.props.table.free', { defaultValue: '自由' }) },
            ]}
          />
        </Row>
        {/* **栏数** —— 同一格数字，两档排布下管的事不一样（所以**标注跟着排布走**）：
             · 竖排 = 内容均分成几栏（与页面那一档的「栏数」同一个词、同一个键），不填 = 1 栏；
             · 横排 = **一行几件**，🔴 **不填 = 全部排成一行**（用户口径 2026-10-10：
               「横排和竖排要改变布局」—— 从前缺省 1 件时横排与竖排算出来逐位相同，切了看不出区别）。
            灰字是缺省值，不是没读到。 */}
        <Row label={rowMode ? t('icanvas.props.table.perRow', { defaultValue: '每行件数' }) : t('icanvas.cols.label', { defaultValue: '栏数' })}>
          <InputNumber
            size="small"
            min={1}
            max={12}
            disabled={freeMode}
            placeholder={rowMode ? t('icanvas.props.table.auto', { defaultValue: '自动' }) : '1'}
            value={shared('cols')}
            onChange={(v) => setCells({ cols: v == null ? undefined : Math.max(1, Math.round(v)) })}
          />
        </Row>
        {/* **水平对齐** —— 🔴 用户口径 2026-10-11：「表格的水平对齐不生效，另外把右侧的撑满移除」
            ⇒ 它是**按 Word 那套：排格里的字**（`i-canvas-docx.ts` 的 `cellJcOf` → `w:jc`）：
            格里的**文字件**照旧**铺满整格宽**（排版那一层由 `PackFrame.fillAlways` 恒真，
            ⚠️ 只管文字件 —— 图片/选项组那种「铺满」是**拉宽本身**，恒拉满的话这一档在那些
            格子里又成了「点了没反应」），这一档只管**格里的字靠哪边**。
            从前那三档不动的真因就在这儿 —— 缺省「撑满」早就把每一件的 `w` 写成了整格宽，
            再切左/中/右挪的是一个本来就占满的框，屏幕上什么都不会动。
            ⚠️ **最右那档「撑满」从面板上撤了**（用户口径「把右侧的撑满移除」）：既已铺满，
            它就是一个不动的档。⚠️ **读值要归一**：存量 `.ick` 里可能写着 `'stretch'` 或压根没写，
            两者都按「左」显示 —— 直接喂给 `Segmented` 的话那一档已经没了 ⇒ **四档一个都不亮**。
            渲染那一侧由 `cellAlignOf` 一处解析（缺省不吐 `text-align` ⇒ 存量文件逐字节不变）。 */}
        <Row label={t('icanvas.props.hAlign', { defaultValue: '水平对齐' })}>
          <Segmented
            block
            disabled={ro || freeMode}
            size="small"
            value={shared('align') === 'center' ? 'center' : shared('align') === 'end' ? 'end' : 'start'}
            onChange={(v) => setCells({ align: v as ICanvasCellLayoutPatch['align'] })}
            options={[
              { value: 'start', label: t('icanvas.props.alignLeft', { defaultValue: '左' }) },
              { value: 'center', label: t('icanvas.props.alignCenter', { defaultValue: '中' }) },
              { value: 'end', label: t('icanvas.props.alignRight', { defaultValue: '右' }) },
            ]}
          />
        </Row>
        {/* **垂直对齐**：一整格内容在**格高**里靠顶/中/底。富余只有两种来路 —— 同一行里
            别的格子更高（行高按最高的那格算）、或者用户把表拖高了（`el.h` 的富余按行分）。
            🔴 那份富余**从不写进子件的坐标**：渲染/预览/导出时才算一次（`cellContentOffset`）——
            写回去的话 `cellNeedH` 会把它当成内容高度，**行高每存一次涨一截**。 */}
        <Row label={t('icanvas.props.vAlign', { defaultValue: '垂直对齐' })}>
          <Segmented
            block
            disabled={ro || freeMode}
            size="small"
            value={shared('valign') ?? 'start'}
            onChange={(v) => setCells({ valign: v as ICanvasCellLayoutPatch['valign'] })}
            options={[
              { value: 'start', label: t('icanvas.props.alignTop', { defaultValue: '顶' }) },
              { value: 'center', label: t('icanvas.props.alignCenter', { defaultValue: '中' }) },
              { value: 'end', label: t('icanvas.props.alignBottom', { defaultValue: '底' }) },
            ]}
          />
        </Row>
        {/* 「自由」那一档**要把理由说出来**（仓库老规矩：灰着而不说理由，只是把它换了个样子）——
            灰掉的是**栏数 + 两颗对齐**，话就摆在它们下面那一行，一眼能连起来。 */}
        {freeMode ? (
          <Row>
            <Hint>{t('icanvas.props.table.freeHint', { defaultValue: '「自由」档的件按自己的位置摆放，栏数与对齐用不上，已停用。' })}</Hint>
          </Row>
        ) : null}
        {/* **内边距**：不填 = 吃格子的缺省（`TABLE_DEFAULT_PAD`，写在灰字里）。
            🔴 2026-10-11 起是**四边分开**的（用户口径「做到类似 word 的功能」——Word 的
            `w:tcMar` 就是四边各一个数）：左边那颗清空 ⇒ 那一边**跟随**（`padT` 那个键删掉、
            回到格子的 `pad`），填 `0` ⇒ 「这一边贴边排」——两者画出来不一样，所以用 `??` 不用 `||`
            （与 `padSidesOf` 那条一字不差）。 */}
        <Row label={t('icanvas.props.table.pad', { defaultValue: '内边距' })}>
          {PAD_SIDES.map((s) => (
            <div key={s.key} style={{ ...FILL, minWidth: 44 }}>
              <Field label={t(`icanvas.props.table.${s.key}`, { defaultValue: s.label })}>
                <InputNumber
                  style={WIDE}
                  size="small"
                  min={0}
                  max={80}
                  placeholder={String(shared('pad') ?? el.pad ?? TABLE_DEFAULT_PAD)}
                  value={shared(s.key)}
                  onChange={(v) => setCells({ [s.key]: v == null ? undefined : Math.max(0, Math.round(v)) } as ICanvasCellLayoutPatch)}
                />
              </Field>
            </div>
          ))}
        </Row>
        {/* **斜线表头**（用户口径 2026-10-11）：一格上画一两条对角线，做「项目 / 分值」那种表头。
            画的是**格子的两条对角线**（不是从某个角到对边中点），所以三个档正好是 无 / ↘ / ↙ / ✕。
            ⚠️ 只画线，**不切格子**：Word 的斜线表头也就是一条线，字还得自己拿回车排。 */}
        <Row label={t('icanvas.props.table.diag', { defaultValue: '斜线表头' })}>
          <Segmented
            block
            size="small"
            disabled={ro}
            value={shared('diag') ?? 'none'}
            onChange={(v) => setCells({ diag: v === 'none' ? undefined : (v as 'tlbr' | 'trbl' | 'both') })}
            options={[
              { value: 'none', label: t('icanvas.props.table.none', { defaultValue: '无' }) },
              { value: 'tlbr', label: '↘' },
              { value: 'trbl', label: '↙' },
              { value: 'both', label: '✕' },
            ]}
          />
        </Row>
      </Card>

      {/* **边框**（用户口径 2026-10-11「增强组件中的表格，做到类似 word 的功能」）。
          🔴 上面那一排预设是**两张卡**合起来的主语：选了格 ⇒ 写那几格自己的 `border`
          （这一片的外沿走「外框」、里面那条走「内线」），没选 ⇒ 写表级 `border`。
          下面那两排「线样子」是**整表一套**的（见文件头那条）。
          ⚠️ 存量 `.ick` 里没有 `border` 键 ⇒ 这卡一打开是「无」，屏幕上一个像素都没变；
          只有**新插的表**才是「网格」（`i-canvas-doc.ts` 的 `newElement`）。 */}
      <Card
        title={t('icanvas.props.table.border', { defaultValue: '边框' })}
        extra={<span className="pf-pill">{rangeText}</span>}
        hint={t('icanvas.props.table.borderHint', {
          defaultValue: '预设管「哪几条边有线」：选了格子就只改那几格，没选就是整张表。线型/粗细/颜色是整表一套。',
        })}
      >
        <Row label={t('icanvas.props.table.preset', { defaultValue: '预设' })}>
          <Segmented
            block
            size="small"
            disabled={ro}
            // 🔴 读不出来（选区内各格不一样）⇒ 一颗都不高亮：不猜，也不把某一格的读数冒充成这一片的
            value={preset}
            onChange={(v) => writeBorder(v as ICanvasTablePreset)}
            options={[
              { value: 'none', label: t('icanvas.props.table.none', { defaultValue: '无' }) },
              { value: 'outer', label: t('icanvas.props.table.presetOuter', { defaultValue: '外框' }) },
              { value: 'inner', label: t('icanvas.props.table.presetInner', { defaultValue: '内线' }) },
              { value: 'grid', label: t('icanvas.props.table.presetGrid', { defaultValue: '网格' }) },
            ]}
          />
        </Row>
        {sels && !preset ? (
          <Row>
            <span style={{ fontSize: 12, color: '#8c8c8c' }}>
              {t('icanvas.props.table.borderMixed', { defaultValue: '这几格的框线各不一样，先挑一颗预设' })}
            </span>
          </Row>
        ) : null}
        {lineEditor(t('icanvas.props.table.outerLine', { defaultValue: '外框线' }), outerNow, (p) => editLine('outer', p), ro || !bits)}
        {lineEditor(t('icanvas.props.table.innerLine', { defaultValue: '内线' }), innerNow, (p) => editLine('inner', p), ro || !bits)}

        {/* **逐边（边框刷）** —— 用户口径 2026-10-12 第一百零七轮「**要支持设单元格四条边框单独设置**」，
            追问钉死做法是「**先选边，再设线**」：上一行点亮要改的边（**可多选**），下面那排才是
            「这几条边画成什么样」。
            🔴 **上面那两排（外框线/内线）与这一支是两个出口**：外框线/内线写的是**表级**那个
            `{outer, inner}`（只有「外沿 / 内部」两档，**表达不了四条边各不相同**），这一支写的是
            **每一格自己的** `border` —— 所以它只认选中的那几格，没选格子时就是每一格各写一份
            （后加的行列不继承，与「全选」同一条）。
            ⚠️ **没点亮任何一条边时下面那排整排灰着，并把理由写在中间那行**：灰着而不说理由，
            只是把「点了没反应」换了个样子。 */}
        <Row label={t('icanvas.props.table.sides', { defaultValue: '逐边' })}>
          {SIDE_ORDER.map((s) => {
            const on = brushSides.includes(s);
            return (
              <Button
                key={s}
                style={FILL}
                size="small"
                type={on ? 'primary' : 'default'}
                disabled={ro}
                title={t('icanvas.props.table.sideHint', { defaultValue: '点亮要改的边（可多选），再在下一行选线型' })}
                onClick={() => setBrushSides((cur) => (on ? cur.filter((x) => x !== s) : [...cur, s]))}
              >
                {t(`icanvas.props.table.side.${s}`, { defaultValue: SIDE_LABEL[s] })}
              </Button>
            );
          })}
        </Row>
        {!brushOn ? (
          <Row>
            <span style={{ fontSize: 12, color: '#8c8c8c' }}>
              {t('icanvas.props.table.sidePick', {
                defaultValue: '先在上一行点亮要改的边（可多选），再选线型 —— 只改选中的那几格',
              })}
            </span>
          </Row>
        ) : null}
        {lineEditor(t('icanvas.props.table.sideLine', { defaultValue: '边线' }), brushNow, brush, ro || !brushOn, true)}
      </Card>

      {/* **底纹**（用户口径 2026-10-11「底纹 / 单元格背景色」）—— 与「格内容」里那些一样，
          选了格就只改那几格、没选就是整表（`cell.fill` 走既有的 `setCells`）。
          ⚠️ 色板是 `I_CANVAS_TABLE_FILLS`（浅色为主：底纹是背景，深色会把格里的字吃掉），
          与页眉页脚那套**字的颜色**不是一回事。 */}
      <Card title={t('icanvas.props.table.fill', { defaultValue: '底纹' })} extra={<span className="pf-pill">{rangeText}</span>}>
        <Row label={t('icanvas.props.table.shade', { defaultValue: '底色' })}>
          {I_CANVAS_TABLE_FILLS.map((c) => {
            const on = shared('fill') === c;
            return (
              <button
                key={c}
                type="button"
                title={c}
                disabled={ro}
                onClick={() => setCells({ fill: on ? undefined : c })}
                style={{
                  ...FILL,
                  minWidth: 22,
                  height: 26,
                  padding: 0,
                  borderRadius: 4,
                  background: c,
                  border: `1px solid ${on ? '#1677ff' : 'rgba(128,128,128,.35)'}`,
                  boxShadow: on ? '0 0 0 2px rgba(22,119,255,.2)' : undefined,
                  cursor: ro ? 'default' : 'pointer',
                }}
              />
            );
          })}
        </Row>
        {/* 「无」是一颗**按钮**不是色板里的一格：它清的是底纹**这个字段**（`cell.fill` 那个键
            删掉 = 透明），与「清除用删空字段」同一条 —— 别拿一个白色格子冒充它
            （白底是不透明的，压在别的底色上就是另一回事）。 */}
        <Row>
          <Button size="small" block disabled={ro || shared('fill') === undefined} onClick={() => setCells({ fill: undefined })}>
            {t('icanvas.props.table.none', { defaultValue: '无' })}
          </Button>
        </Row>
      </Card>

      {/* **表头行**（用户口径 2026-10-11「表头跨页重复」）—— 这一卡的主语是**整张表**
          （`el.headRows` 不是某一格的字段），所以没有那颗范围胶囊。
          ⚠️ 跨页是**我们自己拆的**（拆成两张表、每页重画一遍表头，见 `i-canvas-table.ts`
          的 `splitTableByRows`）：Word 的 `w:tblHeader` 在浮动表上各版本行为不一致，指望不上。 */}
      <Card
        title={t('icanvas.props.table.headRows', { defaultValue: '表头行' })}
        hint={t('icanvas.props.table.headRowsHint', { defaultValue: '勾上之后，表格跨到下一页时第一行会在那一页顶上再画一遍。' })}
      >
        <Row>
          <span style={{ ...FILL, fontSize: 12, lineHeight: '26px' }}>{t('icanvas.props.table.headRepeat', { defaultValue: '首行跨页重复' })}</span>
          <Switch
            size="small"
            disabled={ro}
            checked={!!el.headRows}
            onChange={(on) => {
              if (on === !!el.headRows) return;
              // 「关掉」= **把那个键删掉**（不是写 `headRows: 0`）：仓库那条「清除用删空字段」，
              // 而存量 `.ick` 判「有没有表头」看的正是「有没有这个键」。
              const next = { ...el };
              if (on) next.headRows = 1;
              else delete next.headRows;
              put(next);
            }}
          />
        </Row>
      </Card>
    </>
  );
}

/** 「格内容」卡里**四边内边距**那四格的键与标注（次序就是面板上那一排的次序：上右下左）。 */
const PAD_SIDES = [
  { key: 'padT', label: '上' },
  { key: 'padR', label: '右' },
  { key: 'padB', label: '下' },
  { key: 'padL', label: '左' },
] as const;

/** ⚠️ 从前这里还有 `rangeRows` / `rangeCols` 两支（把**一块**矩形摊成行号 / 列号）——
 *  2026-10-13 Ctrl 多选落地后，插删行列与逐行列宽读的都是
 *  `rowsOfRanges` / `colsOfRanges`（**多块的并集**，一块时与那两支逐位相同）⇒ 这两支整个删了。 */
