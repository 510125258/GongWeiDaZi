/** 右栏在**编辑态**的两段：纸张与版式 · 选中元素的属性。
 *
 *  两块放一个文件里，因为它们是**同一件事的两个面**（都在回答「这张卷子怎么排」），
 *  而且共用同一份 `ICanvasEdit`。拆两个文件的话，每个都要把那堆 props 抄一遍。
 *
 *  ⚠️ **「元素库」那一段 2026-10-09 搬走了**（用户口径：「ick组件改成和irt一样的」）——
 *  它现在是一份 `TilePalette` 适配器，与报表那一族共用同一套磁贴机械（搜索框 + 分组 + 多列磁贴），
 *  住在 `ICanvasPalette.tsx`。留在这里的话这一份就得同时引 `TilePalette` 与元素图标，
 *  而它跟下面这两段本来也不是一回事（那两块是「改已有的」，它是「往里加」）。
 *
 *  ⚠️ 面板上出现的每一个控件都必须**真的改到模型**（`edit(...)`）——
 *  「界面上能点、点了没用」是这一层最容易出的毛病，而它在屏幕上不报错。
 */

import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { App, Button, Dropdown, Input, InputNumber, Modal, Popover, Segmented, Select, Tooltip, Typography } from 'antd';
import { ArrowDownOutlined, ArrowLeftOutlined, ArrowRightOutlined, ArrowUpOutlined, DownOutlined, FileExcelOutlined, FileImageOutlined, FilePdfOutlined, FileTextOutlined, FileWordOutlined, HolderOutlined } from '@ant-design/icons';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type Modifier } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useTranslation } from 'react-i18next';
import { I_CANVAS_PAPERS, DEFAULT_COL_GAP, MAX_COLS, type ICanvasBgImage, type ICanvasMargin, type PaperName } from '../lib/i-canvas-geometry';
import { I_CANVAS_EL_SPECS, I_CANVAS_TIER_ORDER, ROTATABLE_KINDS, autoModeOf, parseSizeInput, sizeTextOf, textSizeOf, type ICanvasAutoSize, type ICanvasElKind, type ICanvasBubblesEl, type ICanvasEl, type ICanvasGridEl, type ICanvasRotatableEl, type ICanvasShapeEl, type ICanvasShapeTail, type ICanvasTextEl, type ICanvasTextTier } from '../lib/i-canvas-model';
import { MAX_PAGES, addPage, cellFillHeightOf, explodeTable, findEl, clearPageSetup, geometryOfPage, hasOwnSetup, movePage, movedPageIndex, removeEl, removePageAt, setPageSetup, setSetup, setupOfPage, siblingsOf, updateEl } from '../lib/i-canvas-doc';
import { fitRatioIntoBox, measureImage, pickImageFile } from '../lib/i-canvas-image';
import { profileOf, type ICanvasOwnDoc } from '../lib/i-canvas-kind-profile';
import { mergeEls, splitTextEl } from '../lib/i-canvas-merge';
import { DEFAULT_OPTION_INDENT, indentOptionParagraphs, indentTableCells, lineBreakTextByOptions, optionBaseCharsOf, optionIndentFields, optionLabelCharsOf, optionsToTable, scanOptions, selectionToTable, splitTextByOptions, type IOptionIndentMode, type IOptionIndentSetting } from '../lib/i-canvas-options';
/* 右栏头部那颗「导出 ⌄」的**壳子**：与报表设计器那一颗是同一个（见 `RailExportMenu` 的注释）。 */
import { RailExportMenu } from './artifact-export';
import { DEFAULT_FLOW_GAP, autoSizeAxesOf, breakStateOf, fitToPaper, setPageBreak } from '../lib/i-canvas-flow';
/* **量字那把尺子**：排版块里那行超出读数就是它量的 —— 画布上的裁法是 `.blk { overflow: hidden }`，
   与它同一套数，所以量出来的**就是**屏幕上少掉的那些字。 */
import { addBlankLines, removeBlankLines, splitTextAtHeight } from '../lib/i-canvas-text-flow';
/* **用户链**（连通那一套，见 `i-canvas-chain.ts`）：右栏那张「连通」卡的两个选择器 ——
   目录（按页分组 + 每条能不能连）走 `linkOptionsOf`、换某一头走 `setLink`（`null` ＝ 断开，
   **一次只动一条边**），读号走 `portNosOf`。写入口**只有 `setLink` 一个** —— 别在卡里
   直接 `patch({ contNext })`：那会绕过 `relinkOf`，对面的 `contOf` 当场变陈旧。 */
import { linkNodesOn, linkOptionsOf, portNosOf, setLink, type ICanvasLinkRefusal } from '../lib/i-canvas-chain';
import { I_CANVAS_HF_COLORS, I_CANVAS_HF_FONTS, alignLabelOf, footerOfPage, hfSizeOf } from '../lib/i-canvas-hf';
import { arrangeSelection } from '../lib/i-canvas-arrange';
import { alignSelection, distributeSelection, equalizeFillWidths } from '../lib/i-canvas-align';
import { autoKeepQuestionGroups } from '../lib/i-canvas-keep';
import { alignFormulaAtEquals } from '../lib/i-canvas-formula-align';
import { fitImagesToContent, styleTables, type ICanvasTableAction } from '../lib/i-canvas-batch';
import { alignNumericColumns, centerTableHeader, equalizeTableColumns } from '../lib/i-canvas-table-align';
import { mergeHardLines } from '../lib/i-canvas-text-fix';
/* 形状那一型的目录与那几个「取有效值」的函数（圆角半径 / 尾巴指向 / 线型…）—— 面板上显示的数
   与画布上画出来的必须同源，见 `lib/i-canvas-shape.ts` 文件头。 */
import { SHAPE_GROUP_CN, SHAPE_GROUPS, shapeArrowSizeOf, shapeArrowsOf, shapeDefOf, shapeDefsIn, shapeLineStyleOf, shapeRadiusOf, shapeTailLenOf, shapeTailOf, starPointsOf } from '../lib/i-canvas-shape';
/* 浅色底纹那一列（填充那一格用）—— **与表格「格内容」共用同一份**：同一个浅色块在两种件上
   是同一个色号，各写一列迟早会有两个「差不多的浅蓝」。 */
import { I_CANVAS_TABLE_FILLS, reorientTable } from '../lib/i-canvas-table';
/* 右栏与画布之间那根线（「现在开着什么」+「往哪个编辑器下命令」）—— 见那个文件的文件头。 */
import { openRichFormula, richApply, useCanvasRich } from '../lib/i-canvas-rich-tools';
/* 数「还有几个字」按**纯文本**数（行内标签不是字）—— 与 `splitTextAtHeight` 同一把尺子。 */
import { plainOf, type EmphShape, toggleWholeMark, wholeBgOf, wholeColorOf, wholeEmphOf, wholeMarkOn, withWholeBg, withWholeColor, withWholeEmph } from '../lib/i-canvas-rich';
import { HFRichField } from './HFRichField';
/* 表格那几张卡（选中一张表时出现）。⚠️ 它**不 import 本文件**（卡片壳在它自己那儿复制了一份），
   所以这不是一个环 —— 见 `ICanvasTablePanel.tsx` 文件头最后一条。 */
import { ICanvasTablePanel } from './ICanvasTablePanel';
/* 右栏表单的**原件**：与报表那一栏共用同一套（见下面 `FormBlock` / `FormRow` / `FormSwitch`）。 */
import { BOX, Block, Field, Foot, GAP, HANDLE_COLOR, HeadButton, HeadSwitch, RemoveButton, RowWide, SwitchRow, TEXT, FILL, WIDE } from './ReportPanelKit';
import { exportCanvasHtml, exportCanvasPdf, exportCanvasPngAll } from '../lib/i-canvas-export';
import { sheetsOf } from '../lib/i-canvas-xlsx';
import { planAllOf } from '../lib/i-canvas-docx';
import { canvasToDocxBytes, canvasToXlsxBytes } from '@gongweidazi/local-api';
import { save } from '@tauri-apps/plugin-dialog';
import { writeFileB64, writeText } from '../lib/ipc-fs';
import type { ICanvasEdit } from '../lib/use-i-canvas-doc';

/** 四边在界面上的**两行**顺序：第一行**上下**、第二行**左右**（用户口径：「页边距换成两行」）。
 *  ⚠️ 与 `ICanvasMargin` 的字段序无关，也与 CSS 的 padding 简写序（上右下左）无关 ——
 *  铺成两行之后按「一对一对」读最顺：上下是一对、左右是一对；两列网格**按行填**，
 *  所以这里就是一个 4 项的一维表。 */
const MARGIN_ORDER: (keyof ICanvasMargin)[] = ['top', 'bottom', 'left', 'right'];
const MARGIN_LABEL: Record<keyof ICanvasMargin, string> = { top: '上', right: '右', bottom: '下', left: '左' };

/** 本族那个格式在界面上的几句话（键分别是 `icanvas.export.<own>` / `<own>Done` / `save.<own>`；
 *  `filter` 是保存框里那一栏的名字，不进语言包） */
const OWN_DOC: Record<ICanvasOwnDoc, { label: string; done: string; filter: string }> = {
  docx: { label: '导出 Word', done: '已导出 Word', filter: 'Word' },
  xlsx: { label: '导出 Excel', done: '已导出 Excel', filter: 'Excel' },
};

/** 本族格式那两档在菜单里的图标。**与报表那一族同一套读法**（用户口径 2026-10-11：
 *  「ick 中的导出下拉要和 irt 中的导出下拉同样式」）：格式认自己那一族的图标，
 *  两档 PNG 同用图片那一枚（它们的差别在文案里的「当前页 / 全部页」）。 */
const OWN_ICON: Record<ICanvasOwnDoc, ReactNode> = {
  docx: <FileWordOutlined />,
  xlsx: <FileExcelOutlined />,
};

/** 文字档位的中文名。⚠️ 兜底**不能给档位 id 本身** —— 那样界面上出现的是
 *  「title / subhead / body / note」（英文标识符直接当文案，正是用户口径里不许的那种）。 */
const TIER_LABEL: Record<string, string> = { title: '标题', subhead: '小标题', body: '正文', note: '注释' };

/** **宽 / 高各自那两颗钮**（用户口径 2026-10-10：「组件的宽高分别添加自适应内容和自适应窗口
 *  功能按钮，不需要清空」，说完又把两个概念钉成原话：**适应内容** / **撑满剩余**）。
 *  ⚠️ 两档是**互斥**的，再按一次同一颗 = 取消（回到手工尺寸，框里那个数一直留着）。 */
const AUTO_MODES: { mode: ICanvasAutoSize; key: string; fallback: string; axes?: ('w' | 'h')[] }[] = [
  { mode: 'content', key: 'icanvas.props.fitContent', fallback: '适应内容' },
  { mode: 'fill', key: 'icanvas.props.fillRest', fallback: '撑满剩余' },
  // 🔴 **「两端撑满」只画在「宽度」那一行**（用户口径 2026-10-14：「尺寸配置中再加一个两端撑满，
  //    这个任意位置和随文档流都可以使用」）：它贴的是**左右两端**；高度那一轴的「上下两端」是
  //    排版器的事（纵排里 `y` 由流给），画在那一行只会是一颗按不动的钮。
  //    它与「撑满剩余」的分别：那一档从件**自己那个 `x`** 往右铺、要问「剩多少」（钉住的件
  //    没有「剩余」可言，所以那一颗钉住时是灰的），这一档两个端点都由可用区给 ⇒ **两种摆放档都能用**。
  // 🔴 高那一轴也给同一档（2026-10-16 用户：「尺寸中高度也添加两端撑满」）—— 两轴同一个模式、
  //    同一份「可用区」算式（`availSpanOf`），面板上不再按轴分家。
  { mode: 'span', key: 'icanvas.props.spanBoth', fallback: '两端撑满' },
];

/** 「连通」卡上两个选择器里**代表「这一头空着」**的那一项的值。
 *  🔴 用一个**不可能与件 id 撞**的哨兵串，而不用空串：`Select` 把 `''` 与「没有值」看得太近
 *  （选中空串那一项时它可能退回成 placeholder 空框），而这一个必须是**能被选中、能显示
 *  「（无）」三个字**的一项 —— 「断开这一头」就是靠选它。 */
const LINK_NONE = '__icanvas-link-none__';

/** ⚠️ 「与 `id` 同一个父级」的那些件由 `i-canvas-doc.ts` 的 {@link siblingsOf} 说了算
 *  （**一处真相**：层级那四颗按钮与 `z` 的排序口径必须同一个）。从前这里是本地抄的一份，
 *  抄的时候还顺手把「格子里」漏掉了 —— 「置顶」于是会把格子里的件顶到页面上层去。 */

/* ------------------------------ 右栏表单的统一样式 ------------------------------ */

/** 右栏所有表单的**三件套**，与报表那一族**共用同一套原件**（`ReportPanelKit` 的
 *  `Block` / `Field` / `SwitchRow` / `RowWide`）—— 用户口径 2026-10-09：「把 ick 右侧里面的
 *  表单样式统一成 irt 右侧面板中一样的风格，这样两个面板风格统一，用户使用起来方便」。
 *
 *  🔴 **这一层是适配器，不是第二套样式**。卡片、块头、标注、间距、开关**全部由那一份说了算**
 *  （刻度：块之间 12 / 块内 8 / 一叠行之间 6 / 标注到控件 4）。从前这里是自写的一套
 *  `.pf-block` / `.pf-row`（灰蓝底 + 10px 圆角 + 标签在左定宽 52）——与报表那一栏**逐项都不同**，
 *  同一个右栏换个文件就换一种长相。**谁也别在这一层再发明颜色/圆角/间距**：要改就改
 *  `ReportPanelKit`，两栏一起动。
 *
 *  规矩三条（原样保留，它们是这一族的口径，用户口径：「所有页面的表单要统一风格，不能拥挤，
 *  要分块清晰，不需要加说明，用几次就熟练了」）：
 *  1. **分块** —— 每件事一个 `<FormBlock>`（标题 + 内容），块与块之间一条固定间距；
 *  2. **一行一件事** —— `<FormRow>` 的标注在**控件上面**（与 irt 同款），一行里两件以上时
 *     每件平分（`FILL`），短枚举（分段器、按钮）按自身宽度；
 *  3. **不写说明** —— 能一眼看出来的就不写字。⚠️ 报状态的（「有 3 件超出纸面」）与
 *     空态提示留着：那不是说明，是**当前发生了什么**。 */
export function FormBlock({
  title,
  extra,
  children,
  drop,
}: {
  title: React.ReactNode;
  extra?: React.ReactNode;
  children: React.ReactNode;
  /** **这一块整块当落点**（识别转换那份文件列表就是：用户口径「不要单独的拖拽区域，
   *  让文件列表整个面板都支持拖入」）。给这一项 = 整张卡接文件、拖上去时整张卡高亮。 */
  drop?: { over: boolean; onDragOver: (e: React.DragEvent) => void; onDragLeave: () => void; onDrop: (e: React.DragEvent) => void };
}) {
  return (
    /* `drop` 那一项要**整张卡当落点**（识别转换那份文件列表）：拖入是这一层的事，不往 `Block`
       里塞（报表那一族没有「把文件拖进卡片」这件事）。高亮画在里那张卡上——见 index.css 的
       `.pf-block.is-drop > div`；这一层自己不画任何东西。 */
    <div
      className={`pf-block${drop?.over ? ' is-drop' : ''}`}
      onDragOver={drop?.onDragOver}
      onDragLeave={drop?.onDragLeave}
      onDrop={drop?.onDrop}
    >
      <Block label={title} action={extra}>
        {children}
      </Block>
    </div>
  );
}

/** 一行：标注在**控件上面**（与 irt 的 `Field` 同款），不给标注时只有控件那一行。
 *
 *  ⚠️ **单独占一行的控件拉满整宽**（Select / InputNumber / Input / TextArea）——那一条由
 *  index.css 的 `.pf-field > *:only-child` 给，**站点上别自己写宽度**（写了就把那条盖掉，
 *  于是同一栏里这件缩在左边一小截、那件拉满，看着像两套表单）。 */
export function FormRow({ label, children }: { label?: React.ReactNode; children: React.ReactNode }) {
  /* `className` 落在 `RowWide` 上（控件行），CSS 才够得着「这一行里唯一的那件控件」。
     `flexWrap` 与从前 `.pf-row-b` 一样：一行三件以上的短控件放不下时换行，不横向溢出。 */
  const body = (
    <RowWide className="pf-field" style={{ flexWrap: 'wrap' }}>
      {children}
    </RowWide>
  );
  return label != null ? <Field label={label}>{body}</Field> : body;
}

/** **开关独占一行、拉满整宽**（与 irt 的 `SwitchRow` 同款）。用户口径（报表那边先钉的，
 *  两栏现在是同一条）：「除了下钻的开关，其余所有开关独立一行，宽度自适应」——开关不跟标注
 *  挤在一行，也不缩在右端；一屏扫下来「开/关」在哪儿一眼就看见。 */
export function FormSwitch({
  label,
  checked,
  disabled,
  hint,
  onChange,
}: {
  label: React.ReactNode;
  checked: boolean;
  disabled?: boolean;
  /** 划过开关的一句说明（**置灰的理由写在这儿** —— `SwitchRow` 把它挂在包着开关的 `span` 上，
   *  因为 `disabled` 的开关收不到鼠标事件）。 */
  hint?: React.ReactNode;
  onChange: (v: boolean) => void;
}) {
  return <SwitchRow label={label} checked={checked} disabled={disabled} hint={hint} onChange={onChange} />;
}

/** **底图**那一组（页面 / 页眉 / 页脚三处共用）：加一张图 / 换一张 / 移除 + 铺法 + 不透明度。
 *
 *  用户口径：「还要支持添加页面背景图片以及页眉页脚也要支持添加背景图片」。
 *  ⚠️ 图存成 **data URL 进模型**（与元素里的图片同一个口径：`.ick` 是自包含的）；
 *  读盘那条路已经由 `pickImageFile` 走好了，别在这儿再碰一次文件系统。
 *  ⚠️ 铺法与不透明度**只在真有图时**才出现 —— 没有底图时它们改的是空气。 */
export function BgControl({
  label,
  bg,
  onChange,
}: {
  label: string;
  bg?: ICanvasBgImage;
  onChange: (b: ICanvasBgImage | undefined) => void;
}) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const pick = async () => {
    try {
      const p = await pickImageFile();
      if (!p) return; // 用户取消：什么都不动
      onChange({ ...(bg ?? {}), src: p.src });
    } catch (e) {
      message.error((e as Error).message);
    }
  };
  return (
    <>
      <FormRow label={label}>
        {bg?.src ? <img className="pf-thumb" src={bg.src} alt="" /> : null}
        <Button size="small" onClick={() => void pick()}>
          {bg?.src ? t('icanvas.bg.change', { defaultValue: '换一张' }) : t('icanvas.bg.add', { defaultValue: '加背景图' })}
        </Button>
        {bg?.src ? (
          <Button size="small" type="text" danger onClick={() => onChange(undefined)}>
            {t('icanvas.bg.remove', { defaultValue: '移除' })}
          </Button>
        ) : null}
      </FormRow>
      {bg?.src ? (
        <>
          <FormRow label={t('icanvas.bg.fit', { defaultValue: '铺法' })}>
            <Select
              size="small"
              value={bg.fit ?? 'cover'}
              onChange={(v) => onChange({ ...bg, fit: v as ICanvasBgImage['fit'] })}
              options={[
                { value: 'cover', label: t('icanvas.bg.cover', { defaultValue: '铺满' }) },
                { value: 'contain', label: t('icanvas.bg.contain', { defaultValue: '完整' }) },
                { value: 'repeat', label: t('icanvas.bg.repeat', { defaultValue: '平铺' }) },
              ]}
            />
          </FormRow>
          {/* ⚠️ **不写宽度**（从前这里是 `width: 70`）：一行只有这一件控件时它就该吃满整宽 ——
              那条规矩由 index.css 的 `.pf-field > *:only-child` 一处说了算（见 `FormRow` 那段）。
              与它并排的那十几处若各自写死一个数，面板一加宽就得挨个找。 */}
          <FormRow label={t('icanvas.bg.opacity', { defaultValue: '不透明度' })}>
            <InputNumber
              size="small"
              min={0.05}
              max={1}
              step={0.05}
              value={bg.opacity ?? 1}
              onChange={(v) => onChange({ ...bg, opacity: v ?? 1 })}
            />
          </FormRow>
        </>
      ) : null}
    </>
  );
}

/* --------------------------- 「页面管理」那一列行 --------------------------- */

/** 一行的高。**与报表那一栏的「正文页」同数**（`ReportSettingsModal` 的 `ROW_H` 30）——
 *  两栏换着用的人一眼该看出这是同一种清单。 */
const PG_ROW_H = 30;
/** 一行的骨架。名字那一格吃剩余宽，右边那颗删除键钉在行尾。
 *  `paddingRight` 只留 4：那颗是 24 的方块，自己带视觉留白。 */
const PG_ROW: CSSProperties = { display: 'flex', alignItems: 'center', gap: GAP.row, height: PG_ROW_H, padding: '0 4px 0 6px' };
/** 行里**除删除键之外**的那一段：点它 = 切到这一页。
 *  ⚠️ 做成 `<button>` 而不是 `<div>`（报表那边是 div）：键盘能 Tab 到、回车能切页，
 *  而这一行除了这一下没有别的动作，不必像那边一样防着拖拽。`alignSelf: 'stretch'` 是要紧的
 *  一笔 —— 行是 `alignItems: 'center'`，不撑开的话热区只有文字那 18 高，行上下各 6 像素
 *  按下去仍然是空的。 */
const PG_OPEN: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  alignSelf: 'stretch',
  gap: GAP.row,
  flex: '1 1 0',
  minWidth: 0,
  cursor: 'pointer',
  background: 'transparent',
  border: 'none',
  padding: 0,
  font: 'inherit',
  textAlign: 'left',
};
/** 「第 N 页」那几个字。按内容宽排（右边那截留白由弹簧吃掉），放不下就缩、由省略号收尾。 */
const PG_NAME: CSSProperties = { fontSize: 12, flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
/** 行尾那枚**只读**的纸面尺寸（「1123×1587」）。用户口径 2026-10-09：「把页面大小放到页面
 *  列表里面」—— 它从前在「页数」那一行右手当胶囊，那行整个删了（同一句口径）之后搬到这里。
 *
 *  ⚠️ **它是逐页算的，不是文档级的**：`geometryOfPage(m, i)` 会把这一页自己那份
 *  `pageSetups` 叠上去 —— 而 ick **允许每一页各换一张纸**（这正是「第 N 页：已单独设置」
 *  那两句存在的原因）。摆在卡片头上说一句「1123×1587」在有这种页的文档里就是**错的**，
 *  摆在行里才对得上：哪一页多宽多高，那一行自己说。
 *  字走 `TEXT.label`（同一档里最淡的那一层）—— 它是**读数不是设置**，别抢名字的位置；
 *  `tabular-nums` 让上下几行的数字对齐（`1` 与 `8` 不等宽，不然一列数字看着是歪的）。 */
const PG_SIZE: CSSProperties = { ...TEXT.label, flex: 'none', fontVariantNumeric: 'tabular-nums' };
/** 当前那一行：**底色 + 名字上色 + 行尾一枚「当前」**，三处说同一件事
 *  （用户口径 2026-10-09：「页面中正文页或视图选中的项要高亮，当前不明显」——那是报表那边的
 *  同一句话，ick 这一列照同一条办）。
 *  这两个色是**本仓「选中 / 当前」那一档**（antd blue-1 底 + 主色字：版本窗里当前那一行、
 *  报表那一栏的正文页／视图两列都是它）——另挑一个蓝就是长出第三种「选中色」。
 *  **不加边框**：这一列的行本来就靠 1px 的 `#f0f2f7` 分缝，再套一圈蓝框会把「分隔」与「选中」
 *  说成一件事。行**没有 hover 底色**，所以这层蓝不会被误读成鼠标正划过去。 */
const PG_CUR_BG = '#e6f4ff';
const PG_CUR_FG = '#1677ff';
/** 行的分缝。**最后一行不画**（画了就像框多了一条底边）。 */
const PG_SEP = '1px solid #f0f2f7';
/** 拖拽手柄。**只有它可拖**（报表那一栏 `ReportSettingsModal` 逐字同一个零件：18 宽、
 *  `HANDLE_COLOR` 那一种灰）。`touchAction: none` 是 dnd-kit 要的 —— 不给它，
 *  触摸设备上按下会被当成滚动手势。 */
const PG_HANDLE: CSSProperties = {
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
};
/** 拖拽时只许上下（`closestCenter` 在单列里本来也选不出横向的东西，但指针一歪整行就会
 *  跟着横向漂，松手又弹回去 —— 像没对准）。 */
const VERTICAL_ONLY: Modifier = ({ transform }) => ({ ...transform, x: 0 });
/** 清单那一圈框。**超过 10 页就在框里出滚动条**（用户口径 2026-10-09：「列表中超过10页
 *  小卡片内要出滚动条」）：10 行正好 `PG_ROW_H * 10`，再多这一栏就得整页跟着滚，
 *  「版式」「页眉」那几张卡会被挤到屏幕外。
 *  ⚠️ **那 `+ 2` 不是凑数**：`box-sizing: border-box` 下 `max-height` 把框自己那两条 1px 的
 *  边**一起算进去**，而「10 行」说的是**内容区**那 300px。不加这 2px，正好 10 页时末行会
 *  被切掉半截、还平白多出一条只能滚 2px 的滚动条（irt 那一栏同理，见 `LIST_BOX`）。
 *  ⚠️ **不写 `::-webkit-scrollbar`**：全仓的滚动条一律走系统那套（Rust 侧关掉了 overlay
 *  滚动条），自己画一套就会出现「别处是系统样式、这里是自绘」的分裂。 */
const PG_LIST: CSSProperties = { ...BOX, padding: 0, maxHeight: PG_ROW_H * 10 + 2, overflowY: 'auto' };

/** 「页面管理」清单里的一行：`[⠿] 第 N 页 …… 1123×1587 当前 🗑`。
 *
 *  **必须是模块级的组件**：里面 `useSortable` 是钩子，而定义在 `CanvasPaperSection` 里的
 *  「组件」每次渲染都是一个新类型 —— React 会把整行卸载重挂。报表那一栏的 `ManageRow`
 *  正是为这一条才从「函数调用」改成组件的（见 `ReportSettingsModal` 那段注释）。
 *
 *  ⚠️ **可点的那一段（`PG_OPEN`）是把手的兄弟、不是行本身**，这一条是**结构上的必须**：
 *  拖拽起手必须落在把手上，松手往往落在行里别处，而浏览器把 click 派给**按下点与松开点
 *  最近的共同祖先** —— 热区若挂在行这一层，那个祖先就是行本身 ⇒ **每拖完一次都会顺手
 *  切一页**，且 `stopPropagation` 挡不住（事件压根不经过把手）。行尾那颗删除键同理，
 *  它在热区**外面**，不必自己去挡冒泡。
 *
 *  🔴 **「当前」只在当前那一行渲染**（用户口径 2026-10-09：「只有当前列表比较好看，其它的
 *  没有当前二字的位置空白了」）。上一版给它留了一个恒占位的空档（靠 `visibility` 藏字），
 *  为的是让右边的尺寸读数成一列 —— 那是**每一行都要付、只有一行受益**的账，一屏十来行里
 *  空出二百多像素。留白比对齐更扎眼，撤掉。（报表那一栏的「当前」为同一条账从行首搬到
 *  行尾、并改成只在当前页画，见 `ReportSettingsModal.STATUS`。） */
function PageRow({
  id,
  last,
  current,
  size,
  disabled,
  onOpen,
  onRemove,
  removeLabel,
  removeConfirm,
}: {
  id: string;
  last: boolean;
  current: boolean;
  /** 这一页的纸面尺寸读数（「1123×1587」），由外面按**这一页**算好递进来 */
  size: string;
  disabled: boolean;
  onOpen: () => void;
  onRemove: () => void;
  removeLabel: string;
  removeConfirm?: string;
}) {
  const { t } = useTranslation();
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      style={{
        ...PG_ROW,
        ...(last ? null : { borderBottom: PG_SEP }),
        transform: CSS.Transform.toString(transform),
        transition,
        // 被拖起来的那一行**离开文档流叠在别人上面**：不抬 z 的话它会钻到下一行底下。
        position: 'relative',
        zIndex: isDragging ? 2 : undefined,
        // 被拖起来的那一行压过「当前」那层底色：拖动时它在跟手，底色退回中性才不会看着像两行
        background: isDragging ? '#f5f7fb' : current ? PG_CUR_BG : undefined,
      }}
    >
      <span
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        style={PG_HANDLE}
        // 用原生 title 而不是 antd 的 Tooltip：Tooltip 会把子节点的 ref 抢过去，而这一格的
        // ref 是 dnd-kit 的激活节点（`setActivatorNodeRef`），两者只能留一个。
        title={t('icanvas.manage.dragHint', { defaultValue: '拖动左边的手柄可以改次序' })}
      >
        <HolderOutlined />
      </span>
      <button type="button" style={PG_OPEN} onClick={onOpen}>
        <span style={{ ...PG_NAME, ...(current ? { color: PG_CUR_FG } : null) }}>
          {t('icanvas.manage.pageN', { defaultValue: '第 {{n}} 页', n: Number(id) + 1 })}
        </span>
        <span style={{ flex: 1 }} />
        <span style={PG_SIZE}>{size}</span>
        {current ? (
          <span style={{ ...TEXT.hint, flex: 'none', color: PG_CUR_FG }}>
            {t('icanvas.manage.current', { defaultValue: '当前' })}
          </span>
        ) : null}
      </button>
      {/* 只剩一页时这颗是灰的，而且**悬停给的是理由**（「至少要留一页」）——
          与报表那一栏同一套（`remove.disabled ? remove.hint : …`）：
          灰着的按钮上悬一句「删除」等于什么都没说。 */}
      <RemoveButton label={removeLabel} disabled={disabled} confirm={removeConfirm} onClick={onRemove} />
    </div>
  );
}

/* ------------------------------ 纸张与版式 ------------------------------ */

/** **页面**那一个 tab 的正文：纸张 / 方向 / 边距 / 栏数 / 流向 / 页数 / 页眉页脚。
 *  ⚠️ 导出那几颗**不在这儿**了 —— 搬到面板头部那颗下拉里（见 `CanvasExportMenu`）。 */
export function CanvasPaperSection({ edit }: { edit: ICanvasEdit }) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const m = edit.model!;
  /** 清单里每一项的 id。**ick 的页没有 id，就用它的下标当 id** —— 这里没有第二个身份可用，
   *  而下标在**一次拖拽之内**是稳的（拖完 `movePage` 换的是内容、不是行的位置）。
   *  `useMemo` 是按 `m.pages` 记的：每次渲染都造一个新数组的话，dnd-kit 会拿它当「顺序变了」，
   *  一遍遍重算每一行的位移。 */
  const pageIds = useMemo(() => Array.from({ length: m.pages }, (_, i) => String(i)), [m.pages]);
  /** 拖拽的两种起手：鼠标（挪过 4px 才算起手，不然一次点击会被读成一次拖拽）与键盘
   *  （手柄带 `tabIndex`，聚焦后空格起手、上下键挪、空格落下）。与报表那一栏同一套。 */
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  /** 换行符（写在变量里：字面量里的反斜杠在这个仓里反复出过事） */
  const NL = String.fromCharCode(10);
  /** 🔴 **这一页自己的设置**（默认跟随上一页）—— 面板改的就是它，不是整份文档。
   *  第 1 页写的是文档默认（`setup`），其余页存差量（见 `setPageSetup`）。 */
  const geo = geometryOfPage(m, edit.page);
  /** 这一页**实际生效**的设置 —— 面板上所有控件的**显示值**都读它（写值走 `setPageSetup`）。
   *  ⚠️ 读 `m.setup` 就会「显示整份、写入本页」：上一页两栏、本页单栏时，分段控件会把两栏
   *     显示成选中（真机逮到过）。`flow` 那一个例外 —— 它是整份的，见下。 */
  const pg = setupOfPage(m, edit.page);
  const own = hasOwnSetup(m, edit.page);
  /** **这一页实际生效的页脚**（含「默认自动填充」那一条）—— 面板显示与写入都拿它当底，
   *  否则会出现「画面上印着页码、框里却是空的」（用户想清都清不掉）。 */
  const pgFooter = footerOfPage(m, edit.page);
  const set = (patch: Parameters<typeof setSetup>[1]) => edit.edit(setPageSetup(m, edit.page, patch));
  /** 改分栏那几个设置：**顺手把长文按栏续排一遍**（`split`）。
   *  为什么只有这几处带 `split`：它会让**件数变多**，而打字每帧都过
   *  `edit()` —— 顺手切一刀就成了「边打字边冒出个新框」，光标还会跳。
   *
   *  🔴 **选「两栏/三栏」本身就是「我要分栏」**（用户口径：「版式中之前分栏相关的设置全丢失了」——
   *  那块原来只在开过自动纵排时才出现，没开过的人根本看不到它，只会当成丢了）。
   *  🔴 **它只写 `cols`**（2026-10-12 起）：从前这里还兼着改页面级的「排布」那一维
   *  （多栏 ⇒ 清掉 `layout`，单栏 ⇒ 写 `layout: 'stack'`），而那一维**整个退役了** ——
   *  页面恒自由（见 {@link ICanvasPageSetup.layout}），**改栏数只该改栏数**。
   *  那个「顺手清掉」正是用户报的「分栏后移动位置和缩放都不正常」的根：分栏页因此成了盘上
   *  唯一一个「纵排」的页面，比单栏多出一档横向投影（把件拽回栏左缘、拖左把手不挪左缘）。
   *  ⚠️ 从前它还顺手写 `flow: true` —— 现在也不必了：`flow` 是**整份**的纵排总闸
   *  （由 `setPageSetup` 转给 `setup`），老卷子由迁移打开、新卷子由 `blankModel` 带上，
   *  而面板上早就**没有关它的地方**了。 */
  /** **这一页与上一页连不连**（用户口径 2026-10-12：「选中页面要支持设置是否连续，默认连续，
   *  相当于是否断流」）—— 标记**挂在件上**（＝ Word 的 `w:pageBreakBefore`），锚点＝这一页
   *  阅读序里的第一件（见 `i-canvas-flow.ts` 的 `breakStateOf`：标记跟着内容走，页号顺延也跟着走）。
   *
   *  🔴 **置灰的两档都要把理由写出来**（划过开关那句 `hint`）：
   *   · 这一页没有参与排版的件 ⇒ 标记**没处挂**（它是挂在件上的）；
   *   · 锚点就是整条流的**第一件** ⇒ 排版**本来就忽略**它那一位（认了就是凭空多一张空白首页）
   *     —— 留着能点就成了「点了没反应」。 */
  const brk = breakStateOf(m, edit.page);
  const brkDisabled = !brk.anchor || brk.head;
  const brkHint = !brk.anchor
    ? t('icanvas.flow.break.none', { defaultValue: '这一页没有参与排版的内容 —— 分页要挂在第一件上' })
    : brk.head
      ? t('icanvas.flow.break.head', { defaultValue: '它前面还没有内容，本来就是从新的一页开始的' })
      : t('icanvas.flow.break.tip', {
          defaultValue: '这一页不再接着上一页排：相当于在这里插一个分页符，前面装不下时它自己往后挪',
        });
  /** ⚠️ 与「栏数」那条同一个形状（`split` + `hug`）：一次**显式重排** —— 加出来的页、收掉的尾巴
   *  空页都跟着内容走，而且与撤销栈里的一步是同一件事。 */
  const setBreak = (v: boolean) => edit.edit(setPageBreak(m, edit.page, v), { split: true, hug: true });

  /** **改栏数**（1 = 不分栏，2/3… = 分栏）。
   *
   *  🔴 2026-10-12 起它**只写 `cols`**：从前这里还会顺手改「排布」那一维
   *  （多栏 ⇒ 清掉 `layout`，回到单栏 ⇒ 写 `layout: 'stack'`），而页面现在**恒自由**
   *  （那一维整个退役了，见 {@link ICanvasPageSetup.layout}）—— **改栏数只该改栏数**。
   *  那个「顺手清掉」正是用户报的「分栏后移动位置和缩放都不正常」的根：
   *  它让分栏页成了盘上唯一一个「纵排」的页面、多出一档横向投影（把件拽回栏左缘）。 */
  const setCols = (patch: Parameters<typeof setSetup>[1]) =>
    edit.edit(setPageSetup(m, edit.page, patch as never), { split: true, hug: true });

  /** **加一页**（加在末尾），并把那一页当场打开 —— 不跳过去的话，点了「新建一页」屏幕上
   *  什么都不动（新页在下面看不见的地方），用户只会以为这颗按钮坏了。
   *  ⚠️ **不带 `split`**：那是「长文按栏续排」的口子（它会让**件数变多**）。加一页只是页数 +1，
   *  顺手切一刀就成了「点一下加页，正文被重新切成好几件」。 */
  const addOne = () => {
    const next = addPage(m);
    if (!next) {
      message.warning(t('icanvas.manage.full', { defaultValue: '页数已达上限（{{n}} 页）', n: MAX_PAGES }));
      return;
    }
    edit.edit(next);
    edit.setPage(next.pages - 1);
  };
  /** **删一页**（哪一页都行）。删的是当前那页、或当前那页**前面**的页时，页码要跟着退一格
   *  —— 不退就指到纸外，屏幕上是一片空白，而面板上什么都不报。
   *  ⚠️ 同样不带 `split`：`removePageAt` 已经把后面几页的元素整体前移过了，
   *  再重排一遍反而会把用户手摆的位置重算掉。 */
  const dropPage = (i: number) => {
    const next = removePageAt(m, i);
    if (next === m) return; // 只剩一页：按钮本来就灰着，这里是第二道闸
    edit.edit(next);
    if (edit.page >= next.pages) edit.setPage(next.pages - 1);
    else if (i < edit.page) edit.setPage(edit.page - 1);
  };
  /** **拖完一行**：把那一页搬到落点那一位（移动，不是交换 —— 与 irt 的 `reorderPage` 同语义）。
   *  ⚠️ 拖完**跟着那一页走的是「当前页」**（`movedPageIndex`）：不跟的话，把第 3 页拖到第 1 位
   *  之后，画布上开着的还是「第 3 格」，用户刚摆好的那一页反而被切走了。
   *  ⚠️ **不带 `split`**：那是重排的口子（它会让件数变多）。换次序不是重排。 */
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = Number(active.id);
    const to = Number(over.id);
    const next = movePage(m, from, to);
    if (next === m) return;
    edit.edit(next);
    edit.setPage(movedPageIndex(from, to, edit.page));
  };

  /** 有件跑到纸外面去了吗（换小纸之后，纵向那一半得靠纵排，用户不一定开着 —— 报个数给他） */
  /** 改某一个槽的**整段文字**（富文本格直接给，回车就是换行）。
   *  ⚠️ 只把**末尾的空行**收掉：于是「末尾留了几行空」与「根本没写」在模型里是同一个样子 ——
   *  「留空不占高度」在数据这一层就成立（中间的空行也一样不占，那是渲染层剔的）。 */
  const setHFText = (at: 'header' | 'footer', i: number, text: string) => {
    setHFSlot(at, i, text.replace(new RegExp(NL + '+$'), ''));
  };

  /** 改某一个槽（空串 = 这一栏不画）。**槽数跟着这一页的栏数走** —— 两栏卷两个槽、单栏一个槽 */
  const setHFSlot = (at: 'header' | 'footer', i: number, text: string) => {
    const cur = at === 'header' ? (pg.header ?? { slots: [] }) : pgFooter;
    const n = Math.max(1, Number(pg.cols ?? 1), cur.slots.length);
    const slots = Array.from({ length: n }, (_, k) => (k === i ? { ...(cur.slots[k] ?? {}), text } : (cur.slots[k] ?? null)));
    set({ [at]: { ...cur, slots: slots.map((x) => (x && x.text.trim() ? x : null)) } } as never);
  };
  /** 改某个槽的**水平对齐**（用户口径：「页码要支持水平对齐方式，每栏可以单独设置」）——
   *  一格一格设：两栏卷常见的是「左栏靠左、右栏靠右」，或者两边都居中。 */
  const setHFAlign = (at: 'header' | 'footer', i: number, align: 'left' | 'center' | 'right') => {
    const cur = at === 'header' ? (pg.header ?? { slots: [] }) : pgFooter;
    const n = Math.max(1, Number(pg.cols ?? 1), cur.slots.length);
    const slots = Array.from({ length: n }, (_, k) => (k === i ? { ...(cur.slots[k] ?? { text: '' }), align } : (cur.slots[k] ?? null)));
    set({ [at]: { ...cur, slots } } as never);
  };

  /** 改**某一个槽**的版式那几格（现在只剩**字号** —— 工具条上那颗下拉调的）。
   *  用户口径：「每栏是独立的，不要设置一处全部同步了」「页码同理」⇒ 写**这一格**，
   *  别的槽一格不动，另一边（页眉/页脚）也不碰。
   *  ⚠️ 写的时候要**保住隐藏槽**（这一页栏数少了、槽还在模型里，栏数改回去它会回来）。 */
  const setHFSlotOpt = (at: 'header' | 'footer', i: number, patch: { tier?: ICanvasTextTier; size?: number; font?: string; color?: string }) => {
    const cur = at === 'header' ? (pg.header ?? { slots: [] }) : pgFooter;
    const n = Math.max(1, Number(pg.cols ?? 1), cur.slots.length);
    const slots = Array.from({ length: n }, (_, k) => (k === i ? { ...(cur.slots[k] ?? { text: '' }), ...patch } : (cur.slots[k] ?? null)));
    set({ [at]: { ...cur, slots } } as never);
  };
  /** 换纸 / 换朝向 / 改边距：**把每件收进新版心**（横向）+ **重新续排**（栏高变了，老切点作废）。
   *  🔴 两个都必须跟着纸走 —— 真机上 A4 换 A5 之后，按版心宽插的卷头**四件横挂在纸外**；
   *  而续排切出来的件高度是按**老纸的栏高**算的，不重切就会一栏装不下、溢出版心。 */
  const setPaper = (patch: Parameters<typeof setSetup>[1]) =>
    edit.edit(fitToPaper(setPageSetup(m, edit.page, patch)), { split: true, hug: true });
  const profile = profileOf(edit.kind);

  return (
    <div>
      {/* **页面管理**（用户口径 2026-10-09：「ick 右侧页面也要和 irt 一样的添加一个页面管理」）：
          与报表那一栏的「正文页」那一段**同款** —— 卡头右边一颗「新建一页」、框里一行一页、
          当前那页整行有底色、行尾一颗删除键、脚上一句读数。
          ⚠️ **只有一处与 irt 不一样，是模型本身的差别，不是漏做的**：**没有改名** ——
          ick 的页**没有名字**，它就是「第 N 页」（页名是报表那边的东西）。
          ⚠️ **拖出来的次序能留住多久**：显式重排（「重排一遍」/ 改栏数）会按元素次序把正文
          重新灌一遍，那一趟之后页序回到内容排出来的样子；打字、拖动这些连续操作不重排，
          所以摆好的次序在编辑期间是稳的。
          ⚠️ **页设置是差量存的**（`pageSetups`，而第 1 页那一份就是文档缺省 `setup`）：
          拖动让**每一页自己那份设置跟着它走**，标着「跟随上一页」的页在换位之后跟的是
          **新的**上一页 —— 那正是这四个字的意思。 */}
      <FormBlock
        title={t('icanvas.manage.block', { defaultValue: '页面管理' })}
        extra={
          <HeadButton disabled={edit.mode !== 'edit' || m.pages >= MAX_PAGES} onClick={addOne}>
            {t('icanvas.manage.add', { defaultValue: '新建一页' })}
          </HeadButton>
        }
      >
        {/* 框照画（边与圆角取自套件 `BOX`，**内边距归 0**：行自己带左右内边距，
            再来一层的话首尾两行就比中间那几行窄一截）。限高与滚动条见 `PG_LIST`。
            **脚不在 `DndContext` 里面**（与 irt 同一处取舍）：脚上没有可拖的东西，
            留在拖拽上下文里只是把「哪个 div 该跟着拖」这件事弄含混。 */}
        <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[VERTICAL_ONLY]} onDragEnd={onDragEnd}>
          <SortableContext items={pageIds} strategy={verticalListSortingStrategy}>
            <div style={PG_LIST}>
              {Array.from({ length: m.pages }, (_, i) => {
                const g = geometryOfPage(m, i);
                return (
                  <PageRow
                    key={i}
                    id={String(i)}
                    last={i === m.pages - 1}
                    current={i === edit.page}
                    size={`${g.w}×${g.h}`}
                    disabled={m.pages <= 1 || edit.mode !== 'edit'}
                    onOpen={() => edit.setPage(i)}
                    onRemove={() => dropPage(i)}
                    removeLabel={
                      m.pages <= 1
                        ? t('icanvas.manage.lastOne', { defaultValue: '至少要留一页' })
                        : t('icanvas.manage.remove', { defaultValue: '删除这一页' })
                    }
                    removeConfirm={
                      m.pages > 1
                        ? t('icanvas.manage.removeConfirm', {
                            defaultValue: '删掉「第 {{n}} 页」？这一页上的内容会一起删掉。',
                            n: i + 1,
                          })
                        : undefined
                    }
                  />
                );
              })}
            </div>
          </SortableContext>
        </DndContext>
        {/* 脚：**左边说明、右边读数**，用的是套件里那只 `Foot` —— 与报表每一栏的脚**同一只
            组件**（用户 2026-10-09：「ick/irt改成一样的」）。从前这里是自写的一只 `RowWide`
            套两颗 `Typography.Text`：字色比报表那边浅（antd 的 `secondary` 对 `#8c94a8`）、
            超宽还会折行，同一只右栏里两族的脚因此长得不一样。
            左边这句是**这一轮才有的** —— 从前空着，理由是「能一眼看出来的就不写字」，
            而那时行里没有手柄；现在有了一把可拖的柄，这句话就是**说这把柄怎么用**的
            （与报表那两栏逐字同一句），属于「这里现在能做什么」，不是啰嗦。
            ⚠️ 手柄自己悬停那枚 `title` 仍走 `icanvas.manage.dragHint`（「拖动左边的手柄可以
            改次序」）：那说的是**这把柄在哪儿、怎么用**，与脚上这句不是一件事，各留各的。 */}
        <Foot
          hint={t('icanvas.manage.pagesHint', { defaultValue: '拖动手柄可以排序' })}
          readout={t('icanvas.manage.count', { defaultValue: '共 {{n}} 页', n: m.pages })}
        />
      </FormBlock>

      {/* **页面 / 版式分成两张卡**（用户口径：「把页面与版式分成两个卡片」）：
          前一张是「这张纸长什么样」（纸张 / 边距 / 页数 / 底图），后一张是「内容怎么排」
          （自动纵排 / 段间距）。下面这些控件改的**永远是当前这一页**
          （「每页默认和前一页设置一样，可以单独对页面进行设置」）。 */}
      <FormBlock
        title={t('icanvas.paper.blockPage', { defaultValue: '页面' })}
        /* 「跟随上一页」挂在块头的 `action` 位上（统一样式落在 `ReportPanelKit` 的 `Head` 里：
           标题在左、动件贴右，与 irt 每一张卡的标题栏同款）。
           ⚠️ 它只在**本页真的单独设过**时才出现 —— 它干的活就是「把本页的差量清掉」。 */
        extra={
          edit.page > 0 && own ? (
            <HeadButton onClick={() => edit.edit(clearPageSetup(m, edit.page), { split: true, hug: true })}>
              {t('icanvas.paper.follow', { defaultValue: '跟随上一页' })}
            </HeadButton>
          ) : null
        }
      >
        <FormRow label={t('icanvas.paper.label', { defaultValue: '纸张' })}>
          <Select
            size="small"
            /* 一行两件 ⇒ **两件各自自适应**里那颗吃剩余的（`FILL`）：它是这一行里唯一会长文本的
               （「原图尺寸（2480×3508）」），右边那颗分段器按自身宽。 */
            style={FILL}
            value={geo.custom ? '__custom' : geo.paper}
            onChange={(v) => {
              // 换纸一律走 `setPaper`（收进新版心 + 重新续排）—— 与「方向」「页边距」同一套
              // 选回「原图尺寸」= 把 paper 摘掉，让 custom 生效（识别进来的那一页）
              if (v === '__custom') setPaper({ paper: undefined, custom: pg.custom });
              else setPaper({ paper: v as PaperName });
            }}
            options={[
              ...(pg.custom
                ? [{ value: '__custom', label: t('icanvas.paper.custom', { defaultValue: '原图尺寸（{{w}}×{{h}}）', w: pg.custom.w, h: pg.custom.h }) }]
                : []),
              ...I_CANVAS_PAPERS.map((p) => ({ value: p, label: t(`icanvas.paper.name.${p}`, { defaultValue: p }) })),
            ]}
          />
          {/* 「纵向/横向」 */}
          {(
            <Segmented
              /* 预览态只读：antd 的 componentDisabled 管不到 Segmented（它不消费那个 context，
                 Switch 会、它不会，实测）⇒ 一颗一颗显式关 */
              disabled={edit.mode !== 'edit'}
              size="small"
              value={geo.orientation}
              onChange={(v) => setPaper({ orientation: v as 'portrait' | 'landscape' })}
              options={[
                { value: 'portrait', label: t('icanvas.paper.portrait', { defaultValue: '纵向' }) },
                { value: 'landscape', label: t('icanvas.paper.landscape', { defaultValue: '横向' }) },
              ]}
            />
          )}
        </FormRow>
        {/* 四格铺成**两行**（用户口径：「页边距换成两行」）：**上下**一行、**左右**一行 ——
            一行塞四个的话每个只剩六十来像素，数字都看不全。
            一行两件 ⇒ **两件各自 `FILL` 平分**（与 irt 每一处成对字段同款）；标注挪到**控件上面**
            （从前是格子里那个 11px 的 `prefix`「上/下/左/右」）：标注在上面才与别的字段对齐。
            格里的控件自己带 `WIDE`（理由写在「位置与尺寸」那张卡上）—— 少了它两格各留一条 75px
            的空当，一行看着就是「没撑满」。 */}
        {[0, 2].map((at) => (
          <RowWide key={at}>
            {MARGIN_ORDER.slice(at, at + 2).map((side) => (
              <div key={side} style={FILL}>
                <Field label={t(`icanvas.paper.margin.${side}`, { defaultValue: `页边距·${MARGIN_LABEL[side]}` })}>
                  <InputNumber style={WIDE}
                    size="small"
                    min={0}
                    max={200}
                    value={geo.margin[side]}
                    onChange={(v) => setPaper({ margin: { ...geo.margin, [side]: v ?? 0 } })}
                  />
                </Field>
              </div>
            ))}
          </RowWide>
        ))}
        {/* 从前这里有**一行「页数」**（antd `Pagination simple` 翻页 + 右手一枚只读的
            `宽×高` 胶囊）。用户口径 2026-10-09：「图中的删除掉」—— 上面那张「页面管理」
            已经一页一行、整行可点，翻页这件事它说完了；同一件事摆两处，用户得先判断
            「这两个是不是一个东西」。**翻页那两颗从前管的那件事**（点它会把那一页滚进视野，
            决定插入落在哪儿）在清单那边一模一样成立（`edit.setPage`）。
            ⚠️ 一起没掉的还有那枚 `宽×高` 读数 —— 它是只读的，**不是设置**：要量纸面就点
            纸张那张卡里的纸型（尺寸由 `geometryOfPage` 算，屏幕上不必再报一遍）。
            用户口径是「图里的都删」，所以没有把它挪到别处。 */}
        {/* **奇偶页镜像**（2026-10-19 试卷各种对齐）：双面印刷时第 2、4…页左右边距对调，
            装订线始终落在内侧。 */}
        <FormSwitch
          label={t('icanvas.paper.mirror', { defaultValue: '奇偶页镜像' })}
          checked={!!pg.mirrorMargins}
          onChange={(v) => setPaper({ mirrorMargins: v ? true : undefined })}
        />
        {/* **基线网格**（2026-10-19 试卷各种对齐）：纵排时每一行的起点吸到网格线。 */}
        <FormRow label={t('icanvas.paper.baseline', { defaultValue: '基线网格' })}>
          <InputNumber
            size="small"
            min={0}
            max={100}
            step={1}
            placeholder="0"
            value={pg.baselineGrid}
            onChange={(v) => setPaper({ baselineGrid: Number(v) > 0 ? Number(v) : undefined })}
          />
        </FormRow>
        <Button
          size="small"
          block
          style={{ marginTop: 8 }}
          onClick={() => {
            const next = autoKeepQuestionGroups(m);
            if (next === m) {
              message.info(t('icanvas.paper.keepNone', { defaultValue: '没有识别到「题干 + 连续选项」的题组' }));
              return;
            }
            edit.edit(next, { hug: true });
          }}
        >
          {t('icanvas.paper.keepQuestions', { defaultValue: '题与选项保持同页' })}
        </Button>
        <BgControl
          label={t('icanvas.bg.page', { defaultValue: '背景' })}
          bg={pg.background}
          onChange={(b) => set({ background: b } as never)}
        />
      </FormBlock>

      {/* **版式**（第二张卡）：内容怎么排。**纵排是定死的**（用户口径 2026-10-11
          「删除自动纵排开关，直接纵排」）—— 从前标题栏右侧那颗开关一开就把位置按流重算一遍，
          现在**没有关掉的那一档了**：盘上的老卷子由 `migrateCanvasModel` 的 v4 那一趟统一打开，
          新建的空卷子由 `blankModel` 直接带上，面板上不再摆这颗开关。
          🔴 「重排一遍」那颗按钮 2026-10-11 已撤（用户口径「删除重排一遍」）：它与那颗开关
          本来就是一件事（都是「按流重算一遍」），两颗摆在一起用户得先想「我该点哪个」。
          卡身**只剩「段间距」这一行** —— 纵排真正会用的那个数（件与件之间空多少）。
          🔴 「排布」与「对齐」两行同一轮撤掉（用户口径「版式中删除排布，直接自由」）：
          页面从此**恒自由**（各件保留自己的 `x`/`w`，只依次往下堆）—— 2026-10-12 起
          `setup.layout` 这一位也**退役**了（页面不再有「排布」这一维，见
          {@link ICanvasPageSetup.layout}），于是**分栏与单栏算的是同一套**：
          唯一的差别只是「哪一格」—— 单栏页那一格是**版心**，分栏页那一格是**某一栏**。
          ⚠️ 老卷子里那两位（`layout` / `align`）**原样存着**、一个读者都没有，版面一个像素不变。 */}
      <FormBlock title={t('icanvas.flow.block', { defaultValue: '版式' })}>
        <FormRow label={t('icanvas.flow.gap', { defaultValue: '段间距' })}>
          <InputNumber
            size="small"
            min={0}
            max={120}
            value={pg.gap ?? DEFAULT_FLOW_GAP}
            onChange={(v) => set({ gap: v ?? DEFAULT_FLOW_GAP })}
          />
        </FormRow>
        {/* **这一页与上一页连不连**（＝ Word 的 `w:pageBreakBefore`，用户口径「是否断流」）。
            🔴 它是**页面级**的动作，却住在「版式」卡里：这里本来就只管「怎么排」
            （段间距也是这一类），而「纸张 / 页数 / 页眉页脚」那几张卡管的是纸本身。
            ⚠️ 空页与「整条流的第一件」两档**置灰并写理由**（`brkHint`）—— 见上面那一段。 */}
        <FormSwitch
          label={t('icanvas.flow.break', { defaultValue: '不连续（另起一页）' })}
          checked={brk.on}
          disabled={brkDisabled}
          hint={brkHint}
          onChange={setBreak}
        />
      </FormBlock>

      {/* **分栏**（三件套第 ③ 件）：语文/英语卷的两栏。它是**页面级**的（像 Word 的 `w:cols`）。
          🔴 只有文档/试卷给（`profile.cols`）。
          ⚠️ **不再看「自动纵排开没开」**：原来那块只在开过纵排时才出现，没开过的人**根本看不见它**
          （用户口径：「版式中之前分栏相关的设置全丢失了」）。看不见的设置等于没有 ——
          现在一直摆着，选了多栏由 `setCols` 顺手把纵排打开。 */}
      {profile.cols ? (
        <FormBlock title={t('icanvas.cols.block', { defaultValue: '分栏' })}>
          <FormRow label={t('icanvas.cols.label', { defaultValue: '栏数' })}>
            <Segmented
              /* 独占一行 ⇒ **拉满整宽**（与 irt 每一处分段器同款：`block`） */
              block
              /* 预览态只读：antd 的 componentDisabled 管不到 Segmented（它不消费那个 context，
                 Switch 会、它不会，实测）⇒ 一颗一颗显式关 */
              disabled={edit.mode !== 'edit'}
              size="small"
              value={String(Math.min(MAX_COLS, Math.round(Number(pg.cols ?? 1) || 1)))}
              onChange={(v) => setCols({ cols: Number(v) })}
              options={[1, 2, 3].map((n) => ({
                value: String(n),
                label: t(`icanvas.cols.n${n}`, { defaultValue: ['单栏', '两栏', '三栏'][n - 1] }),
              }))}
            />
          </FormRow>
          {/* 🔴 **栏间距与流向也一直摆着**（用户口径：「还有流动方向配置」——与上一条同一个毛病：
              它们在 `cols > 1` 时才有作用，于是被顺带藏起来了，用户就当成「又丢了一项」）。
              ⚠️ 单栏时它们**照样可调**：值是存下来的，栏数一改成多栏就用上了 ——
              比「先选两栏、再回来设流向」少一步，也不会让人以为这功能没了。 */}
          {(
            <>
              <FormRow label={t('icanvas.cols.gap', { defaultValue: '栏间距' })}>
                <InputNumber
                  size="small"
                  min={0}
                  max={120}
                  value={pg.colGap ?? DEFAULT_COL_GAP}
                  onChange={(v) => setCols({ colGap: v ?? DEFAULT_COL_GAP })}
                />
              </FormRow>
              {/* **流向**：先竖后横（试卷/Word 那种，长文段跨栏跨页）还是先横后竖（从左流向右） */}
              <FormRow label={t('icanvas.cols.flow', { defaultValue: '流向' })}>
                <Segmented
                  /* 独占一行 ⇒ 拉满整宽（见「栏数」那一条） */
                  block
                  /* 预览态只读：见上 */
                  disabled={edit.mode !== 'edit'}
                  size="small"
                  value={pg.colFlow === 'horizontal' ? 'horizontal' : 'vertical'}
                  onChange={(v) => setCols({ colFlow: v as 'vertical' | 'horizontal' })}
                  options={[
                    { value: 'vertical', label: t('icanvas.cols.flowV', { defaultValue: '↓ 先竖后横' }) },
                    { value: 'horizontal', label: t('icanvas.cols.flowH', { defaultValue: '→ 先横后竖' }) },
                  ]}
                />
              </FormRow>
            </>
          )}
        </FormBlock>
      ) : null}

      {/* **页眉 / 页脚**（用户口径 2026-10-08：「添加页眉页脚和页码支持…要支持单栏/多栏，
          同一页面显示左右两个页码等常见的页码情形，而且要支持页码公式拼接」）：**按栏分槽** ——
          槽数跟着这一页的栏数走（两栏卷就是「同一张纸上左右两个页码」）。槽里写的是**模板**，
          {page} 这些占位符渲染时才拼。它不是元素（点不中、拖不动），但跟正文一起画进那张纸。 */}
      {profile.hf
        ? (['header', 'footer'] as const).map((at) => {
            const cur = at === 'header' ? (pg.header ?? { slots: [] }) : pgFooter;
            // ⚠️ **显示几个槽 = 这一页有几栏**（与渲染同一条规矩）：两栏页设的两槽页脚落到单栏页上时，
            //    第 2 槽**不显示也不画**（但它留在模型里 —— 栏数改回去自己就回来了）
            const span = !!cur.span;
            // 🔴 **通栏只显示第 1 槽**（用户口径：「页眉页脚要支持设置成通栏」）：横跨整个版心那一种，
            //    按栏分槽会把「XX 中学期中考试」这种横贯的卷头劈成两半。其余槽留在模型里。
            const n = span ? 1 : Math.max(1, Number(pg.cols ?? 1));
            const name = at === 'header' ? t('icanvas.hf.header', { defaultValue: '页眉' }) : t('icanvas.hf.footer', { defaultValue: '页脚' });
            return (
              <FormBlock key={at} title={name}>
                {/* **通栏开关**。⚠️ **恒在**（单栏页上与「按栏」等价，但照样显示）——
                    藏起来的设置等于没有，这一条与分栏那块同一条口径。
                    ⚠️ 切回「按栏」时**只是不再用它**：槽一个都不搬、不删（搬了切回去就是两份）。 */}
                <FormRow label={t('icanvas.hf.layout', { defaultValue: '排布' })}>
                  <Segmented
                    /* 独占一行 ⇒ 拉满整宽（见「栏数」那一条） */
                    block
                    /* 预览态只读：antd 的 componentDisabled 管不到 Segmented（它不消费那个 context） */
                    disabled={edit.mode !== 'edit'}
                    size="small"
                    value={span ? 'span' : 'col'}
                    onChange={(v) => {
                      const next = { ...cur };
                      if (v === 'span') next.span = true;
                      else delete next.span; // 关掉就**删掉这一格**，别在模型里留一个 false
                      set({ [at]: next } as never);
                    }}
                    options={[
                      { value: 'col', label: t('icanvas.hf.byCol', { defaultValue: '按栏' }) },
                      { value: 'span', label: t('icanvas.hf.span', { defaultValue: '通栏' }) },
                    ]}
                  />
                </FormRow>
                {Array.from({ length: n }, (_, i) => (
                  <FormRow key={i} label={n > 1 ? t('icanvas.hf.colN', { defaultValue: '第 {{n}} 栏', n: i + 1 }) : undefined}>
                    <HFRichField
                      value={cur.slots[i]?.text ?? ''}
                      /* **字体 / 字号 / 颜色**都是**整格**的属性（用户口径：「富文本要添加字体字号设置」；
                         颜色为什么不做行内 mark 见 `ICanvasHFSlot.color`） */
                      size={hfSizeOf(cur.slots[i], cur.tier)}
                      onSize={(px) => setHFSlotOpt(at, i, { size: px })}
                      font={cur.slots[i]?.font}
                      /* 空串 = 清掉字体（菜单头一项那个「默认」）—— 存空串不如**删掉这一格** */
                      onFont={(k) => setHFSlotOpt(at, i, { font: k || undefined })}
                      color={cur.slots[i]?.color}
                      onColor={(c) => setHFSlotOpt(at, i, { color: c })}
                      /* 预览态只读（见 `HFRichField` 的 `disabled`） */
                      disabled={edit.mode !== 'edit'}
                      placeholder={n > 1 ? t('icanvas.hf.blank', { defaultValue: '可留空' }) : t('icanvas.hf.one', { defaultValue: '可留空' })}
                      onChange={(html) => setHFText(at, i, html)}
                    />
                    {/* **一个槽一个对齐**（左/中/右）—— 按钮上写的就是它现在的对齐，不是图标；
                        对齐属于**槽**，几行共用。⚠️ 它留在面板上（不进工具条）：空槽也得能先设好对齐 */}
                    <Dropdown
                      trigger={['click']}
                      menu={{
                        selectable: true,
                        selectedKeys: [cur.slots[i]?.align ?? 'center'],
                        items: (['left', 'center', 'right'] as const).map((a) => ({
                          key: a,
                          label:
                            a === 'left'
                              ? t('icanvas.hf.alignL', { defaultValue: '左对齐' })
                              : a === 'right'
                                ? t('icanvas.hf.alignR', { defaultValue: '右对齐' })
                                : t('icanvas.hf.alignC', { defaultValue: '居中' }),
                        })),
                        onClick: ({ key }) => setHFAlign(at, i, key as 'left'),
                      }}
                    >
                      <Button size="small" style={{ width: 28, padding: 0 }} title={t('icanvas.hf.align', { defaultValue: '水平对齐' })}>
                        {alignLabelOf(cur.slots[i]?.align)}
                      </Button>
                    </Dropdown>
                  </FormRow>
                ))}
                {/* **这一块的底图**（用户口径：「页眉页脚也要支持添加背景图片」）：
                    页眉铺在**上边距那条带子**上、页脚铺在下边距那条带子上（整幅纸宽，出血）。 */}
                <BgControl
                  label={t('icanvas.bg.hf', { defaultValue: '背景' })}
                  bg={cur.background}
                  onChange={(b) => set({ [at]: { ...cur, background: b } } as never)}
                />
              </FormBlock>
            );
          })
        : null}
      {/* ⚠️ 导出那几颗**搬到面板头部**了（用户口径：「导出功能放到顶部栏，就是预览/编辑的右侧
          使用下拉选择的方式」）—— 见 `CanvasExportMenu`。这里不再摆按钮。 */}
    </div>
  );
}

/* ------------------------------ 导出（面板头部那颗下拉） ------------------------------ */

/** **导出**：面板头部「预览 | 编辑」右边那颗**下拉**（用户口径：「导出功能放到顶部栏，就是
 *  预览/编辑的右侧使用下拉选择的方式，**删除当前的类型**」—— 那个位置原来是一颗写着类型的蓝标签，
 *  而类型在头卡片左边的图标与名字里已经说过了）。
 *
 *  ⚠️ 几件事的**范围不一样**，所以每一项都把范围写进文案：PDF 整份 · 本族格式**整份**
 *     （Word / Excel，第一百二十四轮起 Word 也是整份）· HTML 整份 · **PNG 全部页**
 *     （2026-10-18 起只有这一档：用户口径「导出 PNG 全部和当前统一成导出 PNG，这是全部导出」）。
 *  ⚠️ 纸型跟着**当前这一页**那张纸走（用户口径：「导出要根据当前设计页面大小导，不能写死」）——
 *     Word **整份**导出时是**每页各带自己那一张纸**（`planAllOf` ⇒ python 侧一页一节）。
 *  ⚠️ **壳子与图标 2026-10-11 与报表那一族对齐**（用户口径：「ick 中的导出下拉要和 irt 中的
 *  导出下拉同样式」）：按钮/菜单/锚定换成共用的 `RailExportMenu`，每一项补一枚格式图标。
 *  当时两边**不一样**，而且 `.ick` 那一份是坏的（菜单被挤成 68 宽、每一项折行）——
 *  真机读数与根因见 `RailExportMenu` 的注释。 */
export function CanvasExportMenu({ edit, file }: { edit: ICanvasEdit; file: { name: string } }) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const m = edit.model;
  const owns = profileOf(edit.kind).owns;
  // 读不出模型（老产物）就没什么可导的 —— 不摆一颗点了没反应的按钮
  if (!m) return null;

  /** 本族格式那两个姿态：这头把模型翻成一份**计划 JSON**，随包 office-service 那头落成 OOXML。
   *  ⚠️ **两个都是整份**：Word 走 `planAllOf(m)`（多页 ⇒ `{pages:[…]}`，一页一节、各带自己的
   *  纸型；单页 ⇒ 老形状，逐字节不变），Excel 走 `sheetsOf(m)`。 */
  const exportOwn = async (fmt: ICanvasOwnDoc) => {
    const info = OWN_DOC[fmt];
    const path = await save({
      defaultPath: `${file.name.replace(/\.ick$/i, '')}.${fmt}`,
      title: t(`icanvas.export.save.${fmt}`, { defaultValue: info.label }),
      filters: [{ name: info.filter, extensions: [fmt] }],
    });
    if (!path) return;
    const r =
      fmt === 'xlsx'
        ? await canvasToXlsxBytes(file.name, sheetsOf(m, file.name))
        : await canvasToDocxBytes(file.name, planAllOf(m, file.name));
    await writeFileB64(path, r.dataB64);
    message.success(t(`icanvas.export.${fmt}Done`, { defaultValue: info.done }));
  };

  /** PNG：**全部页，一张一页**（2026-10-18 起不再分「当前页 / 全部页」两档）。
   *  生成期间要有 loading：全部页要打印一次 + 栅格化 N 张，几十页的卷子会明显卡一下 ——
   *  没有反馈的等待，用户只会再点一次。 */
  const exportPng = async () => {
    const hide = message.loading(t('icanvas.export.pngBusy', { defaultValue: '正在生成 PNG…' }), 0);
    try {
      const r = await exportCanvasPngAll(file.name, m, t as never);
      if (r.dir) message.success(t('icanvas.export.pngAllDone', { defaultValue: '已导出 {{n}} 张 PNG', n: r.count }));
    } finally {
      hide();
    }
  };

  const onMenu = async (key: string) => {
    setBusy(true);
    try {
      if (key === 'pdf') {
        const r = await exportCanvasPdf(file.name, m, t as never);
        if (r.path) message.success(t('icanvas.export.pdfDone', { defaultValue: '已导出 PDF' }));
      } else if (key.startsWith('own:')) {
        await exportOwn(key.slice(4) as ICanvasOwnDoc);
      } else if (key === 'html') {
        const r = await exportCanvasHtml(file.name, m, writeText, t as never);
        if (r.path) message.success(t('icanvas.export.htmlDone', { defaultValue: '已导出 HTML' }));
      } else {
        await exportPng();
      }
    } catch (e) {
      message.error(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  };

  return (
    /* 壳子（那颗按钮 + 菜单 + **右锚定**）住 `RailExportMenu`，与报表那一族是同一个 —— 见它的注释。 */
    <RailExportMenu
      label={t('icanvas.export.menu', { defaultValue: '导出' })}
      busy={busy}
      onPick={(key) => void onMenu(key)}
      items={[
        { key: 'pdf', icon: <FilePdfOutlined />, label: t('icanvas.export.pdf', { defaultValue: '导出 PDF' }) },
        // 本族格式（顺序由 `profile.owns` 定：Word 在前、Excel 在后）
        ...owns.map((fmt) => ({
          key: `own:${fmt}`,
          icon: OWN_ICON[fmt],
          label: t(`icanvas.export.${fmt}`, { defaultValue: OWN_DOC[fmt].label }),
        })),
        { key: 'html', icon: <FileTextOutlined />, label: t('icanvas.export.html', { defaultValue: '导出 HTML' }) },
        { type: 'divider' as const },
        { key: 'png', icon: <FileImageOutlined />, label: t('icanvas.export.png', { defaultValue: '导出 PNG' }) },
      ]}
    />
  );
}

/* ------------------------------ 文字那一型的五块 ------------------------------ */

/** 色板菜单里「删空这一格」那一项的键。**不能取一个像颜色的串**（`#333333` 就是色板里的一项）。 */
const DROP_NONE = '__none';
/** 没设过颜色时色板上显示的那一格（画布上 `.blk` 的字就是它）。 */
const DROP_DEFAULT = '#333333';

/** **一只色板**（前景「颜色」与「背景色」共用同一份长相与读数）。
 *
 *  ⚠️ 与页眉页脚那一格**同一个长相**（同一只 `.hf-swatch`）—— 同一件事在仓里只有一个样子。
 *  🔴 **两项色板各是一只 `Dropdown`，不是两套组件**：`value` 给空串时落在「默认」那一格上，
 *  菜单最后一项是**删空这一格**（`onPick(null)`），不是写一个「等于默认」的死值
 *  —— 与「清除用删空字段」同一条口径。
 *  🔴 `placement="bottomRight"` **必须写**：右栏的控件盒子常常是零宽的（按钮自己撑开），
 *  antd 不给 placement 时按左锚定去算可用宽度，算出来是负的 ⇒ 菜单被挤成一根竖条。
 *  ⚠️ 这只是**画**：真正的下命令由 `onPick` 的调用方走 `richApply`（选区那一条）。 */
function RichSwatch({
  label,
  value,
  noneLabel,
  colors = I_CANVAS_HF_COLORS,
  onPick,
}: {
  label: string;
  value: string;
  noneLabel: string;
  /** 这一格给哪一列颜色，缺省是页眉页脚那一列（`I_CANVAS_HF_COLORS`）。
   *  ⚠️ **只有「填充」那一格换**（浅色底纹那一列，见 `I_CANVAS_TABLE_FILLS`）：底纹是背景，
   *  深色会把框里的字吃掉 —— 与表格「格内容」那一格同一条口径。 */
  colors?: readonly string[];
  onPick: (key: string | null) => void;
}) {
  return (
    <FormRow label={label}>
      <Dropdown
        placement="bottomRight"
        trigger={['click']}
        menu={{
          selectable: true,
          selectedKeys: [value || DROP_NONE],
          items: [
            ...colors.map((c) => ({
              key: c,
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span className="hf-swatch" style={{ background: c }} />
                  {c}
                </span>
              ),
            })),
            { type: 'divider' as const },
            { key: DROP_NONE, label: noneLabel },
          ],
          onClick: ({ key }) => onPick(key === DROP_NONE ? null : key),
        }}
      >
        <Button size="small" style={WIDE}>
          <span
            className="hf-swatch"
            style={{ background: value || DROP_DEFAULT, marginInlineEnd: 4 }}
          />
          {label}
        </Button>
      </Dropdown>
    </FormRow>
  );
}

/** **选项缩进**这一档口味（用户口径 2026-10-19）。读不出来 / 存坏了 / localStorage 抛 ⇒ 默认「跟题目」。 */
const OPTION_INDENT_KEY = 'gongweidazi.ick.option-indent';
const OPTION_INDENT_MODES: readonly IOptionIndentMode[] = ['none', 'follow', 'left', 'first', 'hang', 'hangLabel'];
/** 缩进方式的显示名（i18n 取不到时用这一份）。 */
const OPTION_INDENT_LABELS: Record<IOptionIndentMode, string> = {
  none: '不缩进',
  follow: '跟随题目',
  left: '左缩进',
  first: '首行缩进',
  hang: '悬挂缩进',
  hangLabel: '悬挂按标签',
};

/** 表格「统一缩进」的缺省（用户口径 2026-10-19）：表格里的选项没有题号上下文，
 *  常用值是**左缩进 1.5 字**；打开窗口就摆好，不用每次从「跟随题目」改起。 */
const TABLE_INDENT_DEFAULT: IOptionIndentSetting = { mode: 'left', chars: 1.5 };

/** 这一档要不要读「缩进量」。 */
const optionIndentHasChars = (mode: IOptionIndentMode): boolean => mode === 'left' || mode === 'first' || mode === 'hang';

function readOptionIndent(): IOptionIndentSetting {
  try {
    const raw = window.localStorage.getItem(OPTION_INDENT_KEY);
    if (!raw) return DEFAULT_OPTION_INDENT;
    const v = JSON.parse(raw) as Partial<IOptionIndentSetting>;
    const mode = OPTION_INDENT_MODES.includes(v.mode as IOptionIndentMode) ? (v.mode as IOptionIndentMode) : 'follow';
    const n = Number(v.chars);
    // 🔴 存量里可能是 `{mode:'left', chars:0}`（改了方式却没填数字）——那不是「不缩进」，
    //    是「这档没值」。读回来补默认 2 字，否则转换会静默地一点缩进都不加。
    const chars = Number.isFinite(n) && n > 0 ? n : optionIndentHasChars(mode) ? DEFAULT_OPTION_INDENT.chars : 0;
    return { mode, chars };
  } catch {
    return DEFAULT_OPTION_INDENT;
  }
}

/** **文字这一型在右栏的五块**：对齐 / 文字样式 / 排版 / 连通 / 动作。
 *
 *  用户口径 2026-10-10：「文本配置里面的文本面板整体删除掉，然后右侧全换成 tiptap 的编辑工具，
 *  画布中只保留点开公式编辑的小窗，其余全部移到配置项中，要不同元素不同块区分」。
 *
 *  用户口径 2026-10-10（第二轮，把「框」与「字」分开）：「选中框对齐改成水平对齐，选中框不要有
 *  排版相关参数」；第三轮又追一句「**对齐也不要影响排版**」—— 当年于是把这几块一起锁进编辑态。
 *
 *  🔴 **2026-10-13（第一百一十六轮）起这道闸按块分开**：用户先钉「文本专用的书写方向和连通放到
 *  编辑态里面去。外面只保留公共配置」，紧接着又追补一句「**把对齐和连通两个卡显示在非编辑态，
 *  编辑态也显示，但是数据是共享的**」。
 *  ⇒ **对齐 / 连通 两块现在两态都在**（数据本来就只有一份：`align` / `valign` 与
 *  `contOf` / `contNext` 都住模型里，`patch` / `setLink` 一处写），**文字样式 / 排版 / 动作
 *  三块仍然只在编辑态**（它们要的是「光标 / 选区在编辑器里」）。
 *
 *  ## 从前是什么样
 *
 *  从前这一型是**一张「文字」卡**，里面挤着：插入公式（一颗按钮 + 一个 antd `Modal`）、拆分、
 *  档位、横对齐、垂直对齐、行距、字距 —— 七件事一张卡；而富文本那排工具（B/I/U/S、颜色、
 *  插入公式）画在**画布上**（`CanvasRichField` 的 `.ice-rf-tools`）。
 *  同一件事的工具散在两处：改字号在右栏、加粗在画布上。
 *
 *  ## 现在怎么分（口径：**先按元素型、块内再按用途**）
 *
 *  | 块 | 管什么 | 什么时候在 |
 *  |---|---|---|
 *  | 块 | 管什么 | 什么时候在 |
 *  |---|---|---|
 *  | 对齐 | **框**的横向（`align`）/ 纵向（`valign`）对齐 | **选中态与编辑态都在**（预览态灰着） |
 *  | 文字样式 | B / I / U / S ＋ 上标 / 下标 ＋ 颜色 / 背景色 / 着重号 | **选中态与编辑态都在**（选中态改**整件**，编辑态改**选中的那几个字**） |
 *  | 排版 | 书写方向（横排 / 竖排）＋ 档位 / 字体 / 字号 / 行距 / 字距 ＋ 段间距 / 首行缩进 / 悬挂 ＋ 一行**只读**的超出读数 | **选中态与编辑态都在**（每一项都是**整件**的字段，选中时改的就是整个文本框） |
 *  | 连通 | 上游 / 下游两头（「（无）」＝断开那一头）＋ 卡头那颗「连接节点」开关 | **选中态与编辑态都在**（格里的件也画：只出开关与一句理由） |
 *  | 动作 | 插入公式 / 拆分成单独的框 | 只在**就地编辑态** |
 *
 *  🔴 **「连通」那张卡 2026-10-13（第一百一十六轮）从 `CanvasPropsSection` 搬进来了**，
 *  同一轮的追补又把它放回两态都显示（见上）。它**只住文字件**，
 *  ⇒ 从「公共配置」那一层挪走是对的，但**不再锁在编辑态里**：选中一个文字框就能建第一条链。
 *  🔴 **第一百一十七轮起卡头多了一颗开关**（用户口径：「连通标题栏右侧添加开关，默认关闭，
 *  关闭后不要显示连接节点以及卡片中的上游和下游」）：关着的时候卡里那两行与画布上那两颗点
 *  一起收起来（缺省就是关，见 `linkNodesOn`）—— 这颗开关是**这一件参不参与连通**的总闸。
 *  🔴 **第一百一十八轮起这张卡对「格里的件」也画**（用户口径：「拖到表格中右侧配置也要显示
 *  连通，只能通过开关控制」）—— 从前「只认顶层」那道闸写在**卡**上，拖进格子就把卡连同
 *  那颗开关一起收走了，而模型里那一位还在（看不见、关不掉）。现在卡照画 —— 而且
 *  **第一百二十轮起格里的件与页面上的件一模一样**（链也住整棵树，用户口径「表格中的
 *  文本不要特殊处理」）：两个下拉里列得出它、也连得上；接不上的那几条由 `linkCheck`
 *  的裁决**在原地**写出理由（置灰），卡里另一件可动的就是那颗开关。
 *
 *  🔴 **「书写方向」那两档也搬进来了**（同一句用户口径）：它从前住在选中态那张「尺寸」卡里
 *  挨着「旋转」—— 但「字往哪边走」讲的正是**字怎么排**，与这一块同一件事。
 *  **2026-10-17 起它在选中态也画**（「排版」块两态都在，见上表；改的是整件）。
 *
 *  🔴 **两态共用的那两块，数据是同一份**（用户原话：「但是数据是共享的」）：对齐读写的是这一件
 *  的 `align` / `valign`、连通读写的是 `contOf` / `contNext` —— 都住模型里，入口也各只有一个
 *  （`patch` / `setLink`）。**别为「选中态」再存一份局部状态**：那份状态一多，屏幕上就会
 *  出现「编辑里改的、选中时看不见」这一族的毛病。
 *
 *  ⚠️ **顺序仍然要紧**：对齐摆在最前 —— 它挪的是**框里的字**，与上面那几张「框」的卡
 *  挨着读最顺；后面几块才轮到「字本身」（加粗 / 档位 / 插入）。进框之后从头往下读是
 *  「框 → 字」，而不是一上来就是加粗。
 *
 *  ## 线在哪
 *
 *  右栏与画布是两个**兄弟**组件（都挂在 `FilePreviewPanel` 下），谁也拿不到谁的编辑器。
 *  「现在开着什么」与「往哪个编辑器下命令」都从 `lib/i-canvas-rich-tools.ts` 那只模块级小存储走：
 *  `useCanvasRich()` 读亮灯，`richApply()` 下命令。**别在这儿再存一份编辑器引用。**
 *
 *  ## 🔴 2026-10-13（第一百二十二轮）：行内三样 + 字号字体 + 段落三种
 *
 *  用户口径：「文本编辑态设置的内容还欠缺，**而且颜色设置不生效**，修复问题并添加能力，
 *  另外能不能在文本上方或下方添加点？」。两问两答钉死了口径：
 *
 *  | 问 | 答 |
 *  |---|---|
 *  | 颜色 / 背景色 / 着重号这三样，改整块还是改选中的那几个字 | **都按选中的字** |
 *  | 「段间距 / 首行缩进 / 悬挂」里的「段落」是什么 | **每个换行＝一段** |
 *
 *  ⇒ **这一块里从此有两类东西，性质不一样，别混**：
 *  · **行内 mark**（B / I / U / S、上标 / 下标、颜色 / 背景色 / 着重号）—— 跟着**选区**走，
 *    模型里落成标签或 `span` 上的样式，走 TipTap 的命令（`richApply`）；
 *  · **整块**（档位 / 字体 / 字号 / 行距 / 字距 / 段间距 / 首行缩进 / 悬挂）—— 是**模型字段**，
 *    走 `patch`（它带 `hug`，改完当场重排）。
 *  「颜色设置不生效」那个 bug 的根，正是当年把行内 mark 当整块字段在用（见
 *  `lib/i-canvas-rich-tools.ts` 文件头第 3 条）。
 */
export function ICanvasTextBlocks({ edit, el }: { edit: ICanvasEdit; el: ICanvasTextEl }) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const m = edit.model!;
  const rich = useCanvasRich();
  /** **正在就地编辑的就是这一件** ⇒ 只在编辑态出现的那一块（动作）画出来。
   *  🔴 2026-10-17 起 **文字样式与排版两块两态都在**：选中态改整件、编辑态改选区（文字样式）
   *  / 改整件（排版）—— 见文件头那张表。 */
  const editing = rich.elId === el.id;

  /** **选项缩进**（用户口径 2026-10-19：「要支持各种缩进方式来满足排版需求」）。
   *  它只影响**转换那一刻新生成的选项**（拆分 / 换行 / 水平表 / 垂直表），不改源框的题干。
   *  ⚠️ 存在 localStorage 里：这是**这台机器上的口味**（同 `i-canvas-pad` 那条），换一件文字、
   *  换一个文件回来还是上次选的那一档；读写都包 try/catch（隐私模式会抛）。 */
  const [optionIndent, setOptionIndentState] = useState<IOptionIndentSetting>(readOptionIndent);
  const setOptionIndent = (v: IOptionIndentSetting) => {
    const next: IOptionIndentSetting = {
      ...v,
      chars: optionIndentHasChars(v.mode) && !(Number(v.chars) > 0) ? DEFAULT_OPTION_INDENT.chars : v.chars,
    };
    setOptionIndentState(next);
    try {
      window.localStorage.setItem(OPTION_INDENT_KEY, JSON.stringify(next));
    } catch {
      /* 存不了就只在这一次会话里生效 */
    }
  };
  /** **选项缩进设置窗**（模式 + 字数 + 智能识别全文）。 */
  const [indentOpen, setIndentOpen] = useState(false);
  const [indentDraft, setIndentDraft] = useState<IOptionIndentSetting>(optionIndent);
  /** 行内 = 留在原框里按段落缩进（默认）；拆分 = 同框的选项变成独立框。 */
  const [indentSplit, setIndentSplit] = useState(false);

  /** 打开时把当前档带进去（窗口里改、点确认才写回）。 */
  const openIndent = () => {
    setIndentDraft(optionIndent);
    setIndentSplit(false);
    setIndentOpen(true);
  };
  /** **合并识别断行**（单条文字，2026-10-18）：把 OCR 按扫描行留下的硬换行接回去。
   *  题号 / 选项 / 空行开头的不接（见 `mergeHardLines`）。 */
  const doMergeLinesHere = () => {
    const next = mergeHardLines(el.text);
    if (next === el.text) {
      message.info(t('icanvas.mergeLinesNone', { defaultValue: '没有可合并的断行' }));
      return;
    }
    edit.edit(updateEl(m, el.id, { text: next, autoH: 'content' } as never), { hug: true });
  };

  /** **只处理当前框**：框里是一组选项 ⇒ 按选项拆成独立框并套缩进；否则把这一档当段缩进落在本框上。 */
  const doApplyToBox = () => {
    const plain = plainOf(el.text);
    const scan = scanOptions(plain);
    if (scan.hits.length >= 2) {
      const r = splitTextByOptions(
        m,
        el.id,
        { start: scan.hits[0]!.start, end: scan.segments[scan.segments.length - 1]!.end },
        indentDraft,
      );
      if (!r) {
        message.warning(t('icanvas.options.none', { defaultValue: '没有识别到「A. / B. / 1. / ①」这样的连续选项' }));
        return;
      }
      edit.edit(r.model, { hug: true });
      edit.select(r.ids);
      edit.setTextSel(null);
      setOptionIndent(indentDraft);
      setIndentOpen(false);
      message.success(
        t('icanvas.options.indentBoxSplit', {
          defaultValue: '已把本框的选项拆成 {{n}} 个框并缩进',
          n: r.ids.length,
        }),
      );
      return;
    }
    // 不是一组选项（单行文字 / 单个选项框）：把这一档直接当段缩进落在本框上
    const base = optionBaseCharsOf(m, el);
    const f = optionIndentFields(indentDraft, optionLabelCharsOf(plain, textSizeOf(el), el.ls ?? 0));
    const hasOwn = f.indentLeft !== undefined || f.indent !== undefined || f.hang !== undefined;
    // 单个选项框：正文列的偏移要加回左缩进，否则「有题目填 0.5 / 只有选项填 0.5」差一个题号宽。
    const withBase: Record<string, unknown> = {
      ...(f.indentLeft !== undefined ? { indentLeft: Math.round((base + f.indentLeft) * 100) / 100 } : {}),
      ...(f.indent !== undefined ? { indent: f.indent } : {}),
      ...(f.hang !== undefined ? { hang: f.hang } : {}),
    };
    // 「跟随题目」本身没有额外量：有正文列偏移时把它落到左缩进上（单选项框对齐正文）。
    if (!hasOwn && indentDraft.mode === 'follow' && base > 0) withBase.indentLeft = Math.round(base * 100) / 100;
    if (!Object.keys(withBase).length) {
      // **不缩进 = 恢复原位**：之前写到这个框上的左缩进 / 首行 / 悬挂与逐段覆盖一起清掉。
      // 从前这里只弹一句提示就 return，旧缩进原样留着 —— 用户报的
      // 「选项缩进后再选择不缩进没有恢复原位」正是这一条（2026-10-19）。
      if (indentDraft.mode === 'none') {
        const hasIndent =
          el.indentLeft !== undefined || el.indent !== undefined || el.hang !== undefined || el.paraIndent !== undefined;
        if (hasIndent) {
          edit.edit(
            updateEl(m, el.id, { indentLeft: undefined, indent: undefined, hang: undefined, paraIndent: undefined } as never),
            { hug: true },
          );
          message.success(t('icanvas.options.indentBoxRestored', { defaultValue: '已恢复当前框原位' }));
        } else {
          message.info(t('icanvas.options.indentBoxAlready', { defaultValue: '当前框没有额外缩进，已经在原位' }));
        }
        setOptionIndent(indentDraft);
        setIndentOpen(false);
        return;
      }
      message.info(
        t('icanvas.options.indentBoxNoop', {
          defaultValue: '「跟随题目」不会给单个框加额外缩进，请选左缩进 / 首行缩进 / 悬挂缩进',
        }),
      );
      return;
    }
    edit.edit(updateEl(m, el.id, withBase as never), { hug: true });
    setOptionIndent(indentDraft);
    setIndentOpen(false);
    message.success(t('icanvas.options.indentBoxDone', { defaultValue: '已把缩进应用到当前框' }));
  };

  /** **不拆分**：留在同一个框里，用逐段缩进把选项行错开。 */
  const doIndentBoxParagraphs = () => {
    const r = indentOptionParagraphs(m, el.id, indentDraft);
    if (!r) {
      message.warning(
        t('icanvas.options.indentBoxInline', {
          defaultValue: '选项和题干在同一行，逐段缩进分不开；请改成「拆分」',
        }),
      );
      return;
    }
    edit.edit(r.model, { hug: true });
    setOptionIndent(indentDraft);
    setIndentOpen(false);
    message.success(
      t('icanvas.options.indentBoxParaDone', { defaultValue: '已缩进本框 {{n}} 个选项行（未拆框）', n: r.count }),
    );
  };

  /** 确认：按窗口里选的模式执行，只作用于当前选中的这一件。 */
  const applyIndentHere = () => {
    if (indentSplit) doApplyToBox();
    else doIndentBoxParagraphs();
  };

  /** **改一个字段**。
   *  🔴 走 `hug: true`：这一块里的**档位 / 行距 / 字距**都会改变「这一件装得下多少字」——
   *  不重跑那一趟，链上的字还按**老字号**分着（屏幕上换了字号、装下的却还是老那一截），
   *  下面那行超出读数当场就和屏幕打架。对齐那两颗（`align` / `valign`）跟着跑一趟**一个字节
   *  都不动**（分配是幂等的），所以这几块共用一个入口。
   *  ⚠️ 与「位置与尺寸」那张卡里的 W / H 框、两颗自动尺寸钮同一条口径（它们也都传 `hug`）。 */
  const patch = (p: Partial<Omit<ICanvasEl, 'id' | 'kind'>>) => edit.edit(updateEl(m, el.id, p), { hug: true });

  /** **一键切换横排 / 竖排**（用户口径 2026-10-13 第一百一十五轮：「文本要一键切换横排和竖排」；
   *  🔴 **第一百一十六轮从选中态那张「尺寸」卡搬到这里**：「文本专用的书写方向…放到编辑态里面去」）。
   *
   *  🔴 **切成竖排时，把「适应内容」那两档一起放掉**（回 `'manual'`）—— 量字那一层
   *  （`i-canvas-text-flow.ts`）按**框宽**折行，竖排的容量是**框高**（两把轴对调）⇒ 那个档位
   *  留在模型里的话，每一趟重排都按横排公式把高重算一遍，用户手拖出来的高会被**无声地弹回去**
   *  （而那颗钮灰在「尺寸」卡里，他多半看不见）。
   *  ⚠️ 只放「适应内容」，**「撑满剩余」一个字都不动**：那一档是从框上算的，与字怎么排无关 ——
   *     竖排里「把高撑满一栏」正是最常用的那一手。
   *  ⚠️ 切回横排**不复原**（改了什么就写什么，不替用户回忆）：两颗钮那时候又亮着，想再自适应
   *     按一下就是 —— 「撤掉一格要留回路」那条回路在这儿。
   *  ⚠️ **不走 `hug`**（与「旋转」同一档）：书写方向不动件的几何，重排那一趟不必清 ——
   *     所以这里**不用**本组件那个 `patch`（它恒带 `hug`）。 */
  const setWriting = (v: boolean) => {
    const p: Record<string, unknown> = { verticalText: v ? true : undefined };
    if (v) {
      if (autoModeOf(el.autoW) === 'content') p.autoW = 'manual';
      if (autoModeOf(el.autoH) === 'content') p.autoH = 'manual';
    }
    edit.edit(updateEl(m, el.id, p as never));
  };

  /** **两头的连接号**（与画布上那两颗点**同一份**：`portNosOf` 一处算、两处画 ——
   *  用户口径第八十八轮「建立连接的点要同一个编号，这要清晰」）。 */
  const portNos = portNosOf(m);
  /** **这一件的「连通」露不露**（卡头那颗开关，用户口径 2026-10-13 第一百一十七轮）。
   *  🔴 这一处只读一次，**胶囊 / 两个选择器 / 画布上那两颗点读的是同一个答案**
   *  （判据收在 `i-canvas-chain.ts` 的 `linkNodesOn`）—— 各算一份就会出现
   *  「画布上有点、卡里没有上游下游」这种一眼看不出的错位。缺省＝关。 */
  const nodes = linkNodesOn(el);
  /** **换掉一条边**（`tid === null` ＝ 断开这一头）。
   *  · `'in'` ⇒ 换成「谁的字流进这里」；`'out'` ⇒ 换成「这里的字流进谁」。
   *  🔴 与画布上那颗点**不是一回事**：点拖到空白处走 `cutAt`（把**这一件整个**从链里摘出去、
   *  上下游接上）；这里**一次只动一条边** —— 面板这条路存在的理由正是「只换一头」
   *  （画布上那颗点做不到）。
   *  🔴 机械全在 `setLink` 一处收口（与目录 `linkOptionsOf` 共用同一份基线）：这里只负责提交。
   *  ⚠️ 走 `hug: true`：换完得**当场**按新边界把字重分一遍，不然要等下一次打字才生效。
   *  ⚠️ `next === m`（接不上 / 本来就没这一头）时**一个字节都不写**。 */
  const doLink = (side: 'in' | 'out', tid: string | null) => {
    const next = setLink(m, el.id, side, tid);
    if (next !== m) edit.edit(next, { hug: true });
  };
  /** 目录里一条落点的**那一行字**：「前 12 字…」＋（接不上时）**理由**。
   *  🔴 理由**必须写在这一行里**：`Select` 置灰的那一项划过不弹任何东西，不写的话用户只看见
   *  一条灰的、不知道差在哪儿（与仓里「空页置灰并写理由」同一条）。
   *  ⚠️ 摘要走 `plainOf`（**看得见的那串字**）：富文本/公式的标签不占位，直接切 `el.text` 会切出 `<b>`。 */
  const linkLabel = (o: { el: ICanvasTextEl; why: ICanvasLinkRefusal }) => {
    const brief = plainOf(o.el.text).replace(/\s+/g, ' ').trim();
    const name = brief ? brief.slice(0, 12) : t('icanvas.chain.blank', { defaultValue: '（空文字件）' });
    if (o.why === 'ok') return name;
    const why =
      o.why === 'cycle'
        ? t('icanvas.chain.whyCycle', { defaultValue: '会绕成一个圈' })
        : o.why === 'has-upstream'
          ? t('icanvas.chain.whyUpstream', { defaultValue: '已经是别条链的下一条' })
          : t('icanvas.chain.whyNotText', { defaultValue: '不是文字框' });
    return `${name} — ${why}`;
  };
  /** 一个选择器的选项表：**第一项永远是「（无）」**（＝断开这一头），其余**按页分组**。
   *  ⚠️ 分组与排序都在 `linkOptionsOf` 里定（页 → `y` → `x`），这里只负责画。 */
  const linkOptions = (side: 'in' | 'out') => [
    { value: LINK_NONE, label: t('icanvas.chain.none', { defaultValue: '（无）' }) },
    ...linkOptionsOf(m, el.id, side).map((g) => ({
      label: t('icanvas.chain.pageNo', { defaultValue: '第 {{p}} 页', p: g.page + 1 }),
      options: g.items.map((o) => ({ value: o.el.id, label: linkLabel(o), disabled: o.why !== 'ok' })),
    })),
  ];

  /** 🔴 **下命令一律走 `richApply`，别在这儿自己拼 `chain()`**（从上到下都改成了它）。
   *
   *  ⚠️ 从前这里有一只 `chain = () => richEditor()?.chain().focus()`，配一句「`focus()` 不能省」。
   *  那一句**不够**：`focus()` 只把焦点还回去，**还不了那段选区** —— 点右栏那几颗键时
   *  contenteditable 先失焦，焦点回来时 ProseMirror 手上的选区已经塌成一点，
   *  命令于是只写进 `storedMarks`（「你接下来打的字是这个颜色」），已有的字一个字都不变。
   *  用户 2026-10-13 报的「颜色设置不生效」正是这一条。
   *  ⇒ 选区那一手收进 `richApply`（它记着**最后一次非空选区**，见那个文件的文件头第 3 条）。
   *
   *  ⚠️ 几颗键上的 `onMouseDown` + `preventDefault` **照旧留着**：少一次失焦闪动，
   *  但**正确性不再靠它** —— 靠它就是把「能不能改上颜色」押在一行容易漏写的样板代码上
   *  （颜色那一格当年正是漏了这一行）。 */

  /** **选中的那一段 → 单独的框**（用户口径：「将光标选中的部分可以拆分成单独的框」）。
   *  选区那头在 `edit.textSel`（编辑器报上来的**纯文本投影**偏移），所以这一手不需要编辑器。 */
  const doSplit = () => {
    const sel = edit.textSel;
    if (!sel) return;
    const next = splitTextEl(m, sel.elId, { start: sel.start, end: sel.end });
    if (!next) return;
    const made = next.elements[next.elements.length - 1];
    edit.edit(next, { hug: true });
    edit.select([made.id]); // 选中新拆出来的那一件 —— 十有八九马上要把它拖走
    edit.setTextSel(null);
    message.success(t('icanvas.split.done', { defaultValue: '已拆成单独的框' }));
  };

  /** **按选项拆分 / 按选项换行**（用户口径 2026-10-18：「文本进入编辑，选择部分文本后添加：
   *  按选项拆分，按选项换行。选项你要考虑多种情况」）。
   *  标签识别全在 `lib/i-canvas-options.ts`（A./A、/（A）/1./①/一、…，连续一串才算）。
   *  ⚠️ 这两颗与「拆分」一样必须 `onMouseDown` + `preventDefault`：普通 click 会先让编辑框失焦、
   *  选区当场塌掉，`textSel` 就没了。 */
  const doSplitOptions = () => {
    const sel = edit.textSel;
    if (!sel) return;
    const r = splitTextByOptions(m, sel.elId, { start: sel.start, end: sel.end }, optionIndent);
    if (!r) {
      message.warning(t('icanvas.options.none', { defaultValue: '没有识别到「A. / B. / 1. / ①」这样的连续选项' }));
      return;
    }
    edit.edit(r.model, { hug: true });
    edit.select(r.ids); // 拆出来的几个一起选中 —— 多半接着要排列/拖走
    edit.setTextSel(null);
    message.success(t('icanvas.options.splitDone', { defaultValue: '已按选项拆成 {{n}} 个框', n: r.ids.length }));
  };

  const doBreakOptions = () => {
    const sel = edit.textSel;
    if (!sel) return;
    const next = lineBreakTextByOptions(m, sel.elId, { start: sel.start, end: sel.end }, optionIndent);
    if (!next) {
      message.warning(t('icanvas.options.none', { defaultValue: '没有识别到「A. / B. / 1. / ①」这样的连续选项' }));
      return;
    }
    edit.edit(next, { hug: true });
    edit.setTextSel(null);
    message.success(t('icanvas.options.breakDone', { defaultValue: '已按选项分行' }));
  };

  /** **选项 → 表格**（`row` = 1 行 N 列；`column` = N 行 1 列）。表格与拆分出来的文字都带
   *  「适应内容」，用户不必再逐个点自适应。 */
  const doOptionsTable = (direction: 'row' | 'column') => {
    const sel = edit.textSel;
    if (!sel) return;
    const r = optionsToTable(m, sel.elId, { start: sel.start, end: sel.end }, direction, optionIndent);
    if (!r) {
      message.warning(t('icanvas.options.none', { defaultValue: '没有识别到「A. / B. / 1. / ①」这样的连续选项' }));
      return;
    }
    edit.edit(r.model, { hug: true });
    edit.select([r.tableId]);
    edit.setTextSel(null);
    message.success(
      direction === 'row'
        ? t('icanvas.options.rowTableDone', { defaultValue: '已按选项转成横向表格' })
        : t('icanvas.options.columnTableDone', { defaultValue: '已按选项转成竖向表格' }),
    );
  };

  /** **超出读数**（用户口径 2026-10-12 第八十七轮：「要，放编辑态的排版块」）。
   *
   *  它是一把**尺子**，不是排版：`.blk` 是 `overflow: hidden`，框里装不下的字**当场就看不见了**
   *  —— 这一行就是替用户把「少了多少」量出来，量法用**屏幕上同一把**：
   *  `splitTextAtHeight(这一件的模型文字, 框宽, 档位字号, 框高, 行距 / 字距 / 段那三样)`。
   *
   *  · 这一件**有下一条**（`contNext`）⇒ 「超出部分流入下一件」—— **不报数字**：字没丢，
   *    报一个数反而像在报警；
   *  · **没有下一条**且真溢出了 ⇒ 「还有 N 字未显示」（N 按**纯文本**数：行内标签不是字）；
   *  · 两样都不成立 ⇒ **这一行一个字都不画**（用户口径：「有值就别用灰占位符」）。
   *  ⚠️ 只在**正在就地编辑这一件**时出现（那几块本来就在 `editing` 那道闸里）；画布与四个导出
   *  **一个字节都不加**（读数是尺子，不是排版）。 */
  const trunc = useMemo(() => {
    if (el.contNext) return t('icanvas.text.flowsOn', { defaultValue: '超出部分流入下一件' });
    // 🔴 **段间距那三样也要喂进来**（与画布上、与导出那条链**同一把尺子**）：不喂的话
    //    开了段间距的件会多报一截「未显示」—— 那些字其实排得下，只是被那道缝占了高。
    const { tail } = splitTextAtHeight(el.text, Math.max(20, el.w), textSizeOf(el), el.h, {
      lh: el.lh,
      ls: el.ls,
      para: el.para,
      indentLeft: el.indentLeft,
      indentRight: el.indentRight,
      indent: el.indent,
      hang: el.hang,
      paraIndent: el.paraIndent,
    });
    const hidden = plainOf(tail).length;
    return hidden ? t('icanvas.text.hidden', { defaultValue: '还有 {{n}} 字未显示', n: hidden }) : null;
  }, [el.contNext, el.text, el.w, el.h, el.tier, el.size, el.lh, el.ls, el.para, el.indentLeft, el.indentRight, el.indent, el.hang, el.paraIndent, t]);

  /** 四颗字形键的读数与命令。**亮灯读的是** `rich` 那一份快照（编辑器每次事务自己算），
   *  不是在这儿现问 `isActive` —— 右栏不跟着编辑器的重渲染走，现问的话点完不亮。
   *
   *  🔴 **2026-10-17 起双档**（用户口径：「文字样式也要有…一个设置全局，一个设置局部」）：
   *  · **就地编辑态**（`editing`）⇒ 照旧走 `richApply`，作用在**选中的那几个字**上；
   *  · **只选中文本框**（没进编辑）⇒ 走下面那几个 `whole*` 纯函数，作用在**整件**上。
   *  两档读的也是各自的事实：编辑态读编辑器的当前 mark，选中态读整件是不是全带着。 */
  const FMT = [
    {
      key: 'bold',
      on: editing ? rich.bold : wholeMarkOn(el.text, 'bold'),
      title: t('icanvas.props.text.bold', { defaultValue: '加粗' }),
      mark: <b>B</b>,
      run: () => (editing ? richApply((c) => c.toggleBold()) : patch({ text: toggleWholeMark(el.text, 'bold') } as never)),
    },
    {
      key: 'italic',
      on: editing ? rich.italic : wholeMarkOn(el.text, 'italic'),
      title: t('icanvas.props.text.italic', { defaultValue: '倾斜' }),
      mark: <i>I</i>,
      run: () => (editing ? richApply((c) => c.toggleItalic()) : patch({ text: toggleWholeMark(el.text, 'italic') } as never)),
    },
    {
      key: 'underline',
      on: editing ? rich.underline : wholeMarkOn(el.text, 'underline'),
      title: t('icanvas.props.text.underline', { defaultValue: '下划线' }),
      mark: <u>U</u>,
      run: () => (editing ? richApply((c) => c.toggleUnderline()) : patch({ text: toggleWholeMark(el.text, 'underline') } as never)),
    },
    {
      key: 'strike',
      on: editing ? rich.strike : wholeMarkOn(el.text, 'strike'),
      title: t('icanvas.props.text.strike', { defaultValue: '删除线' }),
      mark: <s>S</s>,
      run: () => (editing ? richApply((c) => c.toggleStrike()) : patch({ text: toggleWholeMark(el.text, 'strike') } as never)),
    },
  ] as const;

  /** **上标 / 下标**（用户口径 2026-10-13：「文本编辑态设置的内容还欠缺」那一串里点的名）。
   *
   *  🔴 **两者互斥**：CSS 里 `vertical-align` 只有一个值，而模型里这两档就是
   *  `<sup>` / `<sub>` 两个标签（见 `CanvasRichField` 的 `IceSup` / `IceSub`，
   *  那两处 `excludes` 也是同一条）。所以这里**先把另一档摘掉再挂这一档**，
   *  不能只调 `toggleMark` —— 那样 `甲` 会同时套上两个标签，屏上是「上一个下一个」，
   *  Word 里则按后写的那个算，两处对不上账。
   *  ⚠️ **已经在这一档上 ⇒ 按一下取消**（回正常字）：与 B/I/U/S 那四颗同一个手感，
   *  也是「撤掉一格要留回路」那条 —— 别的路都回不来。 */
  const setRaise = (which: 'sup' | 'sub') => {
    // **只选中文本框** ⇒ 整件切（上下标互斥那条已经收在 `toggleWholeMark` 里）
    if (!editing) {
      patch({ text: toggleWholeMark(el.text, which) } as never);
      return;
    }
    const mine = which === 'sup' ? 'iceSup' : 'iceSub';
    const other = which === 'sup' ? 'iceSub' : 'iceSup';
    const on = which === 'sup' ? rich.sup : rich.sub;
    richApply((c) => (on ? c.unsetMark(mine) : c.unsetMark(other).setMark(mine)));
  };

  /** **着重号**（加点字）的**形状**：点 / 圈 / 逗号，`null` ＝ 取消。
   *  写法与颜色那一路**同一套**（都是 `textStyle` 上的属性）：取消走**删空那一格**，
   *  不是写一个「等于没有」的死值 —— 与「清除用删空字段」同一条口径。
   *  ⚠️ 只是形状（`EmphShape`）：**落在字上还是字下由形状定**（点→字下、圈与逗号→字上），
   *  面板上不另给位置那一行 —— Word 的能力就那三种、且形状与位置绑死，多给一格就是给一个
   *  画不出来也存不住的选择（第一百三十六轮真机量过，见 `EmphShape` 那段注释）。 */
  const setEmph = (v: EmphShape | null) =>
    editing
      ? richApply((c) => (v ? c.setMark('textStyle', { emph: v }) : c.setMark('textStyle', { emph: null }).removeEmptyTextStyle()))
      : patch({ text: withWholeEmph(el.text, v) } as never);

  /** 🔴 **竖排时两把轴对调，这两行的标题要跟着换**（用户口径 2026-10-13 第一百一十五轮
   *  「文本要一键切换横排和竖排」）—— 换的只是**字面**，绑的仍是原来那两个字段：
   *  · `align`（CSS `text-align`）走的是**行内轴**：横排下是左右、竖排下是**上下**；
   *  · `valign`（那一列 flex 的 `justify-content`）走的是**块轴**：横排下是上下、竖排下是**左右**。
   *  ⇒ 标题说的永远是**屏幕上那一根轴**（用户按哪一行就知道字往哪个方向走），一个字段、
   *  一套语义都不多出第二种 —— 比「竖排时把两颗都藏起来」诚实得多（两颗在竖排下都还有意义）。
   *  ⚠️ 这两句话的**键**没变（`hAlign` / `vAlign`）：换的只是哪一行用哪一个。 */
  const axisLabels = el.verticalText
    ? { inline: t('icanvas.props.vAlign', { defaultValue: '垂直对齐' }), block: t('icanvas.props.hAlign', { defaultValue: '水平对齐' }) }
    : { inline: t('icanvas.props.hAlign', { defaultValue: '水平对齐' }), block: t('icanvas.props.vAlign', { defaultValue: '垂直对齐' }) };

  return (
    <>
      {/* ① **对齐**（**框里的字**往哪边靠）—— 🔴 **选中态与编辑态都在**（用户口径 2026-10-13
          第一百一十六轮的追补：「把对齐和连通两个卡显示在非编辑态，编辑态也显示，但是数据是
          共享的」）—— 它从前被「选中框不要有排版相关参数」那句锁在编辑态里，这一句作废。
          **数据是共享的**：这两颗读写的就是这一件的 `align` / `valign`，画布上那件马上跟着变
          （`patch` 走 `hug: true` 那一趟）；编辑态里再读到的还是同一份模型，没有第二份状态。
          上面那颗是**横向**（模型里的 `align` ⇒ CSS `text-align`），这一颗是**整块字在框高里
          靠哪边**（`valign`）。
          摆在最前：它挪的是**框里的字**，与上面「位置 / 尺寸 / 层级」那几张「框」的卡挨着读。
          ⚠️ 预览态（`edit.mode !== 'edit'`）两颗**灰着**：右栏不写预览里的模型。
          ⚠️ 文案：横向那颗用 `hAlign`（「水平对齐」）而不是从前那个光秃秃的 `align`（「对齐」）
          —— 它下面就是「垂直对齐」，两颗摆在一起必须一眼分得清谁管哪一头。 */}
      <FormBlock title={t('icanvas.props.align', { defaultValue: '对齐' })}>
        <FormRow label={axisLabels.inline}>
          <Segmented
            /* 预览态只读：这颗**从前是常在的**，那时它是右栏在预览态里唯一会写模型的控件，
               所以一颗一颗显式关（antd 的 `componentDisabled` 管不到 `Segmented` —— 它不消费
               那个 context，`Switch` 会、它不会，实测）。挪进编辑态之后 `editing` 这道闸已经
               挡在前面（就地编辑只可能发生在编辑态），留着是**第二道锁**：万一哪天「在改字」
               与「在看」两处状态对不上，它也不会把预览里的模型改掉。 */
            disabled={edit.mode !== 'edit'}
            /* 独占一行 ⇒ 拉满整宽（与「页码」那张卡里的「对齐」同款） */
            block
            size="small"
            value={el.align ?? 'left'}
            onChange={(v) => patch({ align: v } as never)}
            options={[
              { value: 'left', label: t('icanvas.props.alignLeft', { defaultValue: '左' }) },
              { value: 'center', label: t('icanvas.props.alignCenter', { defaultValue: '中' }) },
              { value: 'right', label: t('icanvas.props.alignRight', { defaultValue: '右' }) },
              { value: 'justify', label: t('icanvas.props.alignJustify', { defaultValue: '两端' }) },
            ]}
          />
        </FormRow>
        {/* **垂直对齐**（用户口径 2026-10-10：「文字框要支持水平和垂直对齐方式」）。
            与表格「格内容」那张卡的同一颗**同一套键、同一套字**（`vAlign` /
            `alignTop|Center|Bottom`），不新增文案。
            ⚠️ `'stretch'` 这一档**不给**：对文字件它等于「顶」（见 `ICanvasTextEl.valign`），
            摆一颗按不出差别的按钮只会让人以为坏了。
            ⚠️ 高的那一轴按了「适应内容」时框里没有富余 ⇒ 顶/中/底**看不出差别**，
            这不是坏 —— 框贴着内容，本来就没地方挪。按「撑满剩余」才有地方。 */}
        <FormRow label={axisLabels.block}>
          <Segmented
            disabled={edit.mode !== 'edit'}
            block
            size="small"
            value={el.valign === 'center' || el.valign === 'end' ? el.valign! : 'start'}
            onChange={(v) => patch({ valign: v === 'start' ? undefined : v } as never)}
            options={[
              { value: 'start', label: t('icanvas.props.alignTop', { defaultValue: '顶' }) },
              { value: 'center', label: t('icanvas.props.alignCenter', { defaultValue: '中' }) },
              { value: 'end', label: t('icanvas.props.alignBottom', { defaultValue: '底' }) },
            ]}
          />
        </FormRow>
      </FormBlock>

      {/* ② **文字样式** —— 🔴 **2026-10-17 起两态都在**（用户口径：「文字样式也要有，就是双击
          进入编辑的全要在选中文本框时有，**一个设置全局，一个设置局部**」）：
          B / I / U / S、上标 / 下标、颜色 / 背景色、着重号。
          · **只选中文本框**（没进就地编辑）⇒ 每一项都作用在**整件**上（`whole*` 那一族纯函数：
            整件读状态、整件开↔关；公式与换行原样保留）。
          · **就地编辑态** ⇒ 照旧作用在**选中的那几个字**上（命令走 `richApply`，它记着最后一次
            非空选区；见 `lib/i-canvas-rich-tools.ts` 的文件头第 3 条）。
          ⚠️ 几颗键上的 `onMouseDown` + `preventDefault`：少一次失焦闪动；正确性不靠它。 */}
      <FormBlock title={t('icanvas.block.textStyle', { defaultValue: '文字样式' })}>
          <RowWide>
            {FMT.map((f) => (
              <div key={f.key} style={FILL}>
                <Button
                  size="small"
                  block
                  title={f.title}
                  type={f.on ? 'primary' : 'default'}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={f.run}
                >
                  {f.mark}
                </Button>
              </div>
            ))}
          </RowWide>
          {/* **上标 / 下标**（用户口径 2026-10-13 点的名）。
              🔴 这一族**新加的入口一律带字**（用户口径「新加的入口必须带字」）：B/I/U/S 那四颗
              是裸字形，因为它们早就被人看见过了；这两个是新面孔，画成 `x²` / `x⁻¹`
              用户不知道那是什么东西。 */}
          <RowWide>
            <div style={FILL}>
              <Button
                size="small"
                block
                type={(editing ? rich.sup : wholeMarkOn(el.text, 'sup')) ? 'primary' : 'default'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setRaise('sup')}
              >
                {t('icanvas.props.text.sup', { defaultValue: '上标' })}
              </Button>
            </div>
            <div style={FILL}>
              <Button
                size="small"
                block
                type={(editing ? rich.sub : wholeMarkOn(el.text, 'sub')) ? 'primary' : 'default'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setRaise('sub')}
              >
                {t('icanvas.props.text.sub', { defaultValue: '下标' })}
              </Button>
            </div>
          </RowWide>
          {/* **颜色 / 背景色**：与页眉页脚那一格**同一个长相**（同一只 `.hf-swatch`）。
              两者**作用范围都是选中的那几个字**（用户口径：「三样都按选中的字」）。
              改回默认走**删空那一格样式**（`unsetColor` / `unsetBackgroundColor`），
              不是写一个「等于默认」的死样式 —— 与「清除用删空字段」同一条口径。 */}
          <RichSwatch
            label={t('icanvas.props.text.color', { defaultValue: '颜色' })}
            value={editing ? rich.color : wholeColorOf(el.text)}
            noneLabel={t('icanvas.props.text.colorNone', { defaultValue: '默认颜色' })}
            onPick={(k) => (editing
              ? richApply((c) => (k ? c.setColor(k) : c.unsetColor()))
              : patch({ text: withWholeColor(el.text, k ?? '') } as never))}
          />
          <RichSwatch
            label={t('icanvas.props.text.bg', { defaultValue: '背景色' })}
            value={editing ? rich.bg : wholeBgOf(el.text)}
            noneLabel={t('icanvas.props.text.bgNone', { defaultValue: '无背景' })}
            onPick={(k) => (editing
              ? richApply((c) => (k ? c.setBackgroundColor(k) : c.unsetBackgroundColor()))
              : patch({ text: withWholeBg(el.text, k ?? '') } as never))}
          />
          {/* **着重号（加点字）**：**三档形状** —— 点 / 圈 / 逗号（用户口径 2026-10-14：
              「着重号支持设置…」，形状那条）。次序按**中文的常用度**排（点最常用），
              不是按位置 —— 位置已经由形状定了（点→字下、圈与逗号→字上），排在一起会让人
              以为「点」也能选上/下，而那是 Word 没有的东西。
              ⚠️ 三档在**画布与导出件里是同一个东西**（点=字下实心点、圈=字上空心圈、
              逗号=字上逗号），真机读数见 docs/ICANVAS-EXAM-DESIGN-PLAN.md 第一百三十六轮。
              ⚠️ `value` 给 `null` 时要落回 `'none'` 那一格：给 `undefined` 的话分段器一个都不亮，
              看着像「没读到」（与连通的「（无）」同一手）。 */}
          <FormRow label={t('icanvas.props.text.emph', { defaultValue: '着重号' })}>
            <Segmented
              block
              size="small"
              value={(editing ? rich.emph : wholeEmphOf(el.text)) ?? 'none'}
              onChange={(v) => setEmph(v === 'none' ? null : (v as EmphShape))}
              options={[
                { value: 'none', label: t('icanvas.props.text.emphNone', { defaultValue: '无' }) },
                { value: 'dot', label: t('icanvas.props.text.emphDot', { defaultValue: '点' }) },
                { value: 'circle', label: t('icanvas.props.text.emphCircle', { defaultValue: '圈' }) },
                { value: 'sesame', label: t('icanvas.props.text.emphComma', { defaultValue: '逗号' }) },
              ]}
            />
          </FormRow>
      </FormBlock>

      {/* ③ **排版**（**字**的排版参数：档位 / 字体 / 字号 / 行距 / 字距 / 段那三样 / 书写方向）
          —— 🔴 **2026-10-17 起选中态也出现**（用户口径：「改成如果选中文本框也出现配置，
          这时候设置的是整体的」）。
          这一块里的每一项都是**整件**的模型字段（`tier` / `font` / `size` / `lh` / `ls` / `para`
          / `indent` / `hang` / `verticalText`），没有一项是「选中的那几个字」—— 所以选中文本框
          就能改，改的自然是整件；就地编辑态里也是同一份字段、同一套入口（两态共用一份数据）。
          ⚠️ 与它上面那张「文字样式」卡分开：那一张是**行内 mark**（跟着选区走），仍然只在
          就地编辑态出现（没有选区就没有「加粗哪几个字」这回事）。 */}
      <FormBlock title={t('icanvas.block.layout', { defaultValue: '排版' })}>
        <FormRow label={t('icanvas.props.style', { defaultValue: '样式' })}>
          <Select
            size="small"
            value={el.tier}
            onChange={(v) => patch({ tier: v as ICanvasTextTier } as never)}
            options={I_CANVAS_TIER_ORDER.map((x) => ({ value: x, label: t(`icanvas.tier.${x}`, { defaultValue: TIER_LABEL[x] ?? x }) }))}
          />
        </FormRow>
        {/* **字体**（用户口径 2026-10-13 第一百二十二轮：「文本编辑态设置的内容还欠缺」
            那一串里点的名）。存的是**键**（`I_CANVAS_HF_FONTS`），与页眉页脚那一格
            **同一张表**（那一张的注释写了「同一件事在仓里只有一份」）。
            🔴 **第一项必须是空的「默认」**（把这一位删掉）—— 否则字体一旦选过就**回不到缺省**
            （只能去改模型），与页眉页脚那颗下拉、与「撤掉缺省那格要留回路」是同一条纪律。
            ⚠️ `Dropdown` 一律给 `placement="bottomRight"`（不给的话零宽容器把菜单挤成竖条）。 */}
        <FormRow label={t('icanvas.props.text.font', { defaultValue: '字体' })}>
          <Dropdown
            placement="bottomRight"
            trigger={['click']}
            menu={{
              selectable: true,
              selectedKeys: [el.font ?? ''],
              items: [
                { key: '', label: t('icanvas.hf.fontDefault', { defaultValue: '默认' }) },
                ...I_CANVAS_HF_FONTS.map((f) => ({ key: f.key, label: f.label })),
              ],
              onClick: ({ key }) => patch({ font: key || undefined } as never),
            }}
          >
            <Button size="small" style={WIDE}>
              {I_CANVAS_HF_FONTS.find((f) => f.key === el.font)?.label
                ?? t('icanvas.hf.fontDefault', { defaultValue: '默认' })}
            </Button>
          </Dropdown>
        </FormRow>
        {/* **自由字号**（同一轮那位用户点的名）：`size`（px）**盖过档位**，`min` 6 / `max` 200
            与 `textSizeOf` 那道夹取同一档。
            ⚠️ `placeholder` 给的是**档位那个数**（`textSizeOf` 在没填 `size` 时就是档位表）
            —— 用户口径「有值就别用灰占位符」：灰字在这儿说的是「不填就是它」，不是缺省占位。
            🔴 **清空 / 0 ⇒ 删键**（走档位），与「清除用删空字段」同一条；`value` 给 `undefined`
            才看得见 placeholder。
            ⚠️ 这一个数与渲染（`i-canvas-html.ts`）、量字（`i-canvas-text-flow.ts`）、
            「超出」那把尺子读的是**同一个** `textSizeOf`。 */}
        <FormRow label={t('icanvas.props.text.size', { defaultValue: '字号' })}>
          <InputNumber
            size="small"
            min={6}
            max={200}
            step={1}
            placeholder={String(textSizeOf(el))}
            value={el.size}
            onChange={(v) => patch({ size: Number(v) > 0 ? Number(v) : undefined } as never)}
          />
        </FormRow>
        {/* **横排 / 竖排**（用户口径 2026-10-13 第一百一十五轮：「文本要一键切换横排和竖排」；
            🔴 **第一百一十六轮搬到这里**：「文本专用的书写方向…放到编辑态里面去。外面只保留
            公共配置」—— 它从前住在选中态那张「尺寸」卡里挨着「旋转」，但「字往哪边走」讲的
            正是**字怎么排**，与这一块同一件事）。
            ⚠️ 两档都**带字**（不做裸图标：用户口径「新加的入口必须带字」）；`Segmented` 是
            这一族「一键切换」的既有长相（对齐那两颗同款）。
            🔴 与「纵排」那张卡（`setup.flow`，讲的是件在页面上怎么排队）**同名不同物**
            —— 文案键因此**另起**（`writing*`），别复用 `row`/`column`（那两个是格子/容器里的
            排布方向，表格「格内容」卡还在用）。
            🔴 **切成竖排时把「适应内容」那两档一起放掉**（见 `setWriting`）—— 量字那一层只认横排。 */}
        <FormRow label={t('icanvas.props.writingMode', { defaultValue: '书写方向' })}>
          <Segmented
            block
            size="small"
            value={el.verticalText ? 'v' : 'h'}
            onChange={(v) => setWriting(v === 'v')}
            options={[
              { value: 'h', label: t('icanvas.props.writingH', { defaultValue: '横排' }) },
              { value: 'v', label: t('icanvas.props.writingV', { defaultValue: '竖排' }) },
            ]}
          />
        </FormRow>
        {/* （横向 / 纵向那两颗对齐**搬去了上面第 ① 块**：选中一个框时右栏只谈框、不谈字 ——
            见那一块的头注释。） */}
        {/* **行距 / 字距**（用户口径 2026-10-10：「文字要支持行距/字距」）：两件事两行。
            ⚠️ `placeholder` 走「不填就是默认」：画布那边的缺省行距是 1.45
            （`TEXT_LINE_RATIO`）、字距是 0，与同一栏「段间距」那一行同一手法
            （`value` 给了 `undefined` 才看得见 placeholder）。
            🔴 **不填 ⇒ 模型里一个字段都不多、渲染出的字节一个都不多**（这一族有逐字节比对的
            单测）—— 老 `.ick` 打开后文字那一块**一个字一像素都不变**，这是文字侧的底线。 */}
        <FormRow label={t('icanvas.props.lineHeight', { defaultValue: '行距' })}>
          <InputNumber
            size="small"
            min={0.5}
            max={5}
            step={0.05}
            placeholder="1.45"
            value={el.lh}
            onChange={(v) => patch({ lh: Number(v) > 0 ? Number(v) : undefined } as never)}
          />
        </FormRow>
        <FormRow label={t('icanvas.props.letterSpacing', { defaultValue: '字距' })}>
          <InputNumber
            size="small"
            min={-10}
            max={60}
            placeholder="0"
            value={el.ls}
            onChange={(v) => patch({ ls: Number(v) ? Number(v) : undefined } as never)}
          />
        </FormRow>
        {/* **段间距 / 首行缩进 / 悬挂缩进**（用户口径 2026-10-13 第一百二十二轮：「文本编辑态
            设置的内容还欠缺」那一串里点的名）。三行分开摆、各自一个读数 —— 它们是三件事
            （两段之间那道缝 / 每段首行往里让 / 首行不动其余行往里让）。
            🔴 **「一段」＝ 用户按下的那一个换行**（用户口径原话「每个换行＝一段」）。
            🔴 **`paraGap` 是另起的键**：`icanvas.flow.gap` 那个「段间距」说的是**自动纵排时
            两件元素之间**的空隙，同义不同物，复用会让两处一起改口径。
            ⚠️ **单位不一样**（与模型 / 量字 / 渲染三处同一档）：段间距是 **px**（绝对高度），
            三个缩进是**字**（`em`，跟着字号走 —— Word 面板里那一格写的也是「字符」）。
            口径以 Word 为准：悬挂单独给 ⇒ 首行停在左缩进、其余行让悬挂；
            两者同时给 ⇒ 首行再让「首行缩进」（Word 的 `w:left` + `w:firstLine`）。
            ⚠️ **清空 / 0 ⇒ 删键**（`undefined`）⇒ 模型里一个字段都不多、渲染一个字节都不多
            （这一族有逐字节比对的单测）—— 与同一栏「行距 / 字距」同一手法。 */}
        <FormRow label={t('icanvas.props.text.paraGap', { defaultValue: '段间距' })}>
          <InputNumber
            size="small"
            min={0}
            max={200}
            step={1}
            placeholder="0"
            value={el.para}
            onChange={(v) => patch({ para: Number(v) > 0 ? Number(v) : undefined } as never)}
          />
        </FormRow>
        <FormRow label={t('icanvas.props.text.indentLeft', { defaultValue: '左缩进' })}>
          <InputNumber
            size="small"
            min={0}
            max={20}
            step={0.5}
            placeholder="0"
            value={el.indentLeft}
            onChange={(v) => patch({ indentLeft: Number(v) > 0 ? Number(v) : undefined } as never)}
          />
        </FormRow>
        <FormRow label={t('icanvas.props.text.tabSize', { defaultValue: '制表位' })}>
          <InputNumber
            size="small"
            min={0}
            max={20}
            step={0.5}
            placeholder="0"
            value={el.tabSize}
            onChange={(v) => patch({ tabSize: Number(v) > 0 ? Number(v) : undefined } as never)}
          />
        </FormRow>
        <FormRow label={t('icanvas.props.text.tabStops', { defaultValue: '停靠点' })}>
          <Input
            size="small"
            placeholder={t('icanvas.props.text.tabStopsHint', { defaultValue: '如 2,8,14（字）' })}
            value={(el.tabStops ?? []).join(',')}
            onChange={(e) => {
              const stops = e.target.value
                .split(/[,，\s]+/)
                .map((s) => Number(s))
                .filter((n) => Number.isFinite(n) && n > 0)
                .sort((a, b) => a - b);
              patch({ tabStops: stops.length ? stops : undefined } as never);
            }}
          />
        </FormRow>
        {el.tabSize && el.tabSize > 0 ? (
          <FormRow label={t('icanvas.props.leader', { defaultValue: '引导线' })}>
            <Select
              size="small"
              style={WIDE}
              value={el.tabLeader ?? 'none'}
              onChange={(v) => patch({ tabLeader: v === 'none' ? undefined : v } as never)}
              options={[
                { value: 'none', label: t('icanvas.props.leaderNone', { defaultValue: '无' }) },
                { value: 'dot', label: t('icanvas.props.leaderDot', { defaultValue: '点线' }) },
                { value: 'dash', label: t('icanvas.props.leaderDash', { defaultValue: '虚线' }) },
              ]}
            />
          </FormRow>
        ) : null}
        <FormRow label={t('icanvas.props.text.indentRight', { defaultValue: '右缩进' })}>
          <InputNumber
            size="small"
            min={0}
            max={20}
            step={0.5}
            placeholder="0"
            value={el.indentRight}
            onChange={(v) => patch({ indentRight: Number(v) > 0 ? Number(v) : undefined } as never)}
          />
        </FormRow>
        <FormRow label={t('icanvas.props.text.indent', { defaultValue: '首行缩进' })}>
          <InputNumber
            size="small"
            min={0}
            max={20}
            step={0.5}
            placeholder="0"
            value={el.indent}
            onChange={(v) => patch({ indent: Number(v) > 0 ? Number(v) : undefined } as never)}
          />
        </FormRow>
        <FormRow label={t('icanvas.props.text.hang', { defaultValue: '悬挂缩进' })}>
          <InputNumber
            size="small"
            min={0}
            max={20}
            step={0.5}
            placeholder="0"
            value={el.hang}
            onChange={(v) => patch({ hang: Number(v) > 0 ? Number(v) : undefined } as never)}
          />
        </FormRow>
        {/* **超出读数**（用户口径 2026-10-12：「要，放编辑态的排版块」）—— **只读**，改不了任何
            东西；一个字都没有的时候这一行**整个不画**（判据与理由见上面 `trunc` 那段）。 */}
        {trunc ? (
          <FormRow label={t('icanvas.props.overflow', { defaultValue: '超出' })}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>{trunc}</Typography.Text>
          </FormRow>
        ) : null}
        {/* 选项缩进入口固定在右栏底部（与删除空行那几颗同一条固定条），见本组件末尾。 */}
      </FormBlock>

      {/* ④ **连通**（用户口径 2026-10-12：「在右侧配置面板中也支持移除连通」＋「一张「连通」卡：
          读数 + 两颗带字按钮」；那一轮又说：「两个文字组件连通，如果在不同页面，由于节点位置的原因
          不太方便连接到其它页面的节点」⇒ **在卡上直接挑两头**：不看位置、不看视口，跨几页都一样）。
          🔴 **2026-10-13 第一百一十六轮从选中态搬到这里**（用户口径：「文本专用的书写方向
          和连通放到编辑态里面去。外面只保留公共配置」）；**同一轮的追补又把它放回两边都显示**
          （「把对齐和连通两个卡显示在非编辑态，编辑态也显示，但是数据是共享的」）。
          ⇒ **选中态与编辑态都在**，读写的都是这一份模型（`setLink` 一处收口），没有第二份状态。
          🔴 **「书写方向」仍然只在编辑态**（它在「排版」块里，那一块是这一轮的最终口径）。
          🔴 **卡头那颗胶囊与画布上那两颗点说的是同一件事**：号由 `portNosOf` 一处算出来
          （同一条连接两头是同一个号）—— 胶囊上的「入②」就是画布左中那颗点上的字。
          🔴 **两头各一个选择器**：同一件事只有一个入口 —— 选「（无）」就是断开（内部照旧走
          `unlinkIn` / `unlinkOut`，语义一字不差）。
          🔴 **没连上也画**：要 `isLinked(el)` 才算的话，右栏**根本建不了第一条链**
          （只能回画布上拖把手）；现在两头没连时各显示「（无）」。
          🔴 **接不上的那几条在这里置灰并把理由写在原地**（`linkOptionsOf` 的 `why`）：拖把手那条路
          接不上时松手什么都不发生、理由只在拖动中闪一句。
          🔴 **2026-10-13 第一百一十八轮：那张「只认顶层」的闸撤了**（用户口径：「拖到表格中
          右侧配置也要显示连通，**只能通过开关控制**」，随后又钉一句「**表格中的文本框不要做
          特殊处理**」）。从前那道闸是 `m.elements.some(…)`，拖进格子之后**整张卡连着那颗
          开关一起消失**，而模型里那一位还在 ——「这一件参不参与连通」当场变成了看不见也
          关不掉的一格。
          ⇒ 现在**卡无条件画**（这个组件本来就只画给文字件），**卡里也不按「住哪儿」分岔**：
          格里的件与页面上的件看到的是同一张卡、同一套读写（`linkOptionsOf` / `setLink` 自己
          只认顶层，接不上的地方它们本来就不给落点）。卡里唯一可动的就是卡头那颗开关——
          这正是用户那句「只能通过开关控制」。 */}
      <FormBlock
        title={t('icanvas.props.link', { defaultValue: '连通' })}
        extra={
          /* 卡头右侧两件：**读数胶囊** ＋ **连接节点开关**。
             🔴 **开关 2026-10-13 第一百一十七轮加的**（用户口径：「连通标题栏右侧添加开关，
             默认关闭，关闭后不要显示连接节点以及卡片中的上游和下游」）—— 落点就在卡头
             （与报表那栏「下钻」那张卡同一处：那颗开关也住在卡头，见 `HeadSwitch`）。
             🔴 **关着的时候胶囊也不画**：那两个号（「入②」/「出③」）指的是画布上那两颗点，
             点都没了，号就没有落脚处 —— 与「有值就别用灰占位符」是同一条纪律的两面。
             🔴 **缺省＝关**、写口只在打开时写 `true`（关掉＝删键，见模型那一份的注）。 */
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {
              /* 胶囊＝画布上那两颗点上的号；**两头都没连时一个字都不画**（「有值就别用灰占位符」），
                 而不是留一个空壳胶囊。 */
              (() => {
                if (!nodes) return null;
                const pill = [
                  el.contOf ? `入${portNos.in.get(el.id) ?? ''}` : '',
                  el.contNext ? `出${portNos.out.get(el.id) ?? ''}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ');
                return pill ? <span className="pf-pill">{pill}</span> : null;
              })()
            }
            <HeadSwitch
              /* 屏幕上不出现（卡头那个「连通」就是它的名字），只进无障碍名字 */
              label={t('icanvas.props.linkNodes', { defaultValue: '连接节点' })}
              checked={nodes}
              /* ⚠️ 预览态灰着（与「对齐」那两颗分段器同一条）：右栏不写预览里的模型 */
              disabled={edit.mode !== 'edit'}
              hint={t('icanvas.props.linkNodesTip', {
                defaultValue: '显示连接节点：拖着它可以连到另一个文字件；关掉就整件不参与连通',
              })}
              /* 🔴 **不走 `hug`**（与「书写方向」同一档）：这一位只管看不看得见，
                 链一个字都不动、件的几何也一个字都不动 —— 重排那一趟不必跑。
                 🔴 **关掉不等于断开**：`contNext` / `contOf` 原样留着（见模型那一份的注）。 */
              onChange={(v) => edit.edit(updateEl(m, el.id, { linkNodes: v ? true : undefined } as never))}
            />
          </span>
        }
      >
        {/* 🔴 **关着的时候这两行也不画**（用户口径原话：「关闭后不要显示连接节点**以及卡片中的
            上游和下游**」）—— 两行一起收起来之后卡身就空了，`Block` 的 `hasContent` 会把卡身
            整条不画，卡片退化成「标题栏 + 那颗开关」一条（与报表那栏「下钻」关掉时同一个样子）。
            ⚠️ **格里的件与页面上的件看到的是同一段代码**（用户口径 2026-10-13 第一百一十八轮：
            「表格中的文本框不要做特殊处理」）：不按「住哪儿」分岔、不另写一句提示 ——
            它接不上时 `linkOptions` 本来就只给得出「（无）」那一项（与没连过的顶层件一模一样）。 */}
        {nodes ? (
          <>
            <FormRow label={t('icanvas.chain.upstream', { defaultValue: '上游' })}>
              <Select
                size="small"
                style={FILL}
                /* `?? LINK_NONE`：没上游时选中「（无）」那一项 —— 不给 `undefined`（那会退成
                   placeholder 空框，看着像「还没加载」） */
                value={el.contOf ?? LINK_NONE}
                onChange={(v) => doLink('in', v === LINK_NONE ? null : String(v))}
                options={linkOptions('in')}
              />
            </FormRow>
            <FormRow label={t('icanvas.chain.downstream', { defaultValue: '下游' })}>
              <Select
                size="small"
                style={FILL}
                value={el.contNext ?? LINK_NONE}
                onChange={(v) => doLink('out', v === LINK_NONE ? null : String(v))}
                options={linkOptions('out')}
              />
            </FormRow>
          </>
        ) : null}
      </FormBlock>

      {/* ⑤ **动作** —— 只在就地编辑态出现。两件要的都是「光标 / 选区在编辑器里」（插入公式要一个
          活着的编辑器、拆分要一段选中的字）。
          🔴 **这两颗也固定在右栏底部、与多选动作同一套主色**（用户口径 2026-10-18：
          「文本进入编辑状态后显示的功能按钮，这个也同样固定在底部，样式改成和刚刚的一样」）——
          不再占用滚动内容里的那张「动作」卡片。
          ⚠️ 第三件（**断开连通**）从前是这一块里的两颗键，后来**整件搬去了「连通」卡**
          （用户口径 2026-10-12：「在右侧配置面板中也支持移除连通」）—— 那里从
          「一刀把这一件整个摘出去」改成了**一次只剪一条边**（`unlinkIn` / `unlinkOut`）。
          「整个摘出去」（`cutAt`）那条路照旧在画布上：**把任一颗连接点拖到空白处**。 */}
      {editing ? (
        <FixedActionsBar>
          {/* 公式那**一个浮层留在画布上**（用户口径：「画布中只保留点开公式编辑的小窗」）——
              它要贴着正在改的那一段字，而右栏离那儿很远。这颗键只是把它叫起来。 */}
          <Button type="primary" size="small" block onClick={() => openRichFormula()}>
            {t('icanvas.formula.insert', { defaultValue: '插入公式' })}
          </Button>
          {/* **拆分入口**：常驻显示（用户口径：「没看到拆分入口」）—— 只在「已选中一段」时才画出来
              的话，用户根本不知道有这个功能。没选中的时候给一颗灰的。
              🔴 必须 `onMouseDown` + `preventDefault`：普通 `onClick` 的话，鼠标一按下焦点就**先离开**
              编辑框，那一段选区当场塌掉（`textSel` 跟着没了）—— 按钮当场变灰，click 落空。 */}
          {edit.textSel && edit.textSel.elId === el.id && edit.textSel.end > edit.textSel.start ? (
            <Button
              type="primary"
              size="small"
              block
              onMouseDown={(e) => {
                e.preventDefault();
                doSplit();
              }}
            >
              {t('icanvas.split.action', { defaultValue: '把选中的 {{n}} 个字拆成单独的框', n: edit.textSel.end - edit.textSel.start })}
            </Button>
          ) : (
            <Button type="primary" size="small" block disabled>
              {t('icanvas.split.idle', { defaultValue: '拆分成单独的框' })}
            </Button>
          )}
          {/* **选项缩进**（用户口径 2026-10-19）：不要求先选中一段 —— 设置与「智能识别全文」
              在没有选区时也要用得到。默认「跟随题目」= 落到题号之后的正文起点。
              ⚠️ `onMouseDown` 要拦：点了它编辑框会失焦，那一段选区一塌，下面选项键会消失。 */}
          <Button
            type="primary"
            size="small"
            block
            onMouseDown={(e) => {
              e.preventDefault();
              openIndent();
            }}
          >
            {t('icanvas.options.indent', { defaultValue: '选项缩进' })}：
            {t(`icanvas.options.indent.${optionIndent.mode}`, {
              defaultValue: OPTION_INDENT_LABELS[optionIndent.mode],
            })}
            {optionIndentHasChars(optionIndent.mode) && optionIndent.chars > 0 ? ` ${optionIndent.chars} 字` : ''}
          </Button>
          {/* **按选项拆分 / 换行 / 转表格**：收进「更多」，只在真的选中了一段之后出现。 */}
          {edit.textSel && edit.textSel.elId === el.id && edit.textSel.end > edit.textSel.start ? (
            <MoreActions count={4}>
              <MoreSection label={t('icanvas.actions.options', { defaultValue: '选项' })}>
                <Button
                  type="primary"
                  size="small"
                  block
                  onMouseDown={(e) => {
                    e.preventDefault();
                    doSplitOptions();
                  }}
                >
                  {t('icanvas.options.split', { defaultValue: '按选项拆分' })}
                </Button>
                <Button
                  type="primary"
                  size="small"
                  block
                  onMouseDown={(e) => {
                    e.preventDefault();
                    doBreakOptions();
                  }}
                >
                  {t('icanvas.options.break', { defaultValue: '按选项换行' })}
                </Button>
                <Button
                  type="primary"
                  size="small"
                  block
                  onMouseDown={(e) => {
                    e.preventDefault();
                    doOptionsTable('row');
                  }}
                >
                  {t('icanvas.options.rowTable', { defaultValue: '按选项转横向表格' })}
                </Button>
                <Button
                  type="primary"
                  size="small"
                  block
                  onMouseDown={(e) => {
                    e.preventDefault();
                    doOptionsTable('column');
                  }}
                >
                  {t('icanvas.options.columnTable', { defaultValue: '按选项转竖向表格' })}
                </Button>
              </MoreSection>
            </MoreActions>
          ) : null}
        </FixedActionsBar>
      ) : null}
      {/* **选项缩进**：只应用到当前选中的这一件文字。
          窗口里只改草稿，点「确认」才写模型（取消原样退出）。 */}
      <Modal
        open={indentOpen}
        width={460}
        /* 🔴 **必须高过画布的选中框**：`.ice-sel` 是 1000000（见 index.css 那条层级表），
           而 antd 的 modal 缺省只有 1000 —— 不改的话，选中框会明晃晃压在弹窗上面。 */
        zIndex={1000001}
        title={t('icanvas.options.indentTitle', { defaultValue: '选项缩进' })}
        onCancel={() => setIndentOpen(false)}
        onOk={applyIndentHere}
        okText={t('icanvas.options.indentOk', { defaultValue: '确认' })}
        cancelText={t('icanvas.options.indentCancel', { defaultValue: '取消' })}
        destroyOnHidden
      >
        <IndentSettingsFields
          draft={indentDraft}
          onDraft={setIndentDraft}
          showApplyMode
          split={indentSplit}
          onSplit={setIndentSplit}
        />
      </Modal>
      {/* 选中态（未进编辑框）的整件动作**都钉在右栏底部**：选项缩进、空行、合并断行。
          选项缩进原来是排版卡里的一颗内联按钮，2026-10-19 用户口径「把智能按钮固定底部」⇒
          并进这一条固定条；再单独摆第二条 `FixedActionsBar` 会与这一条重叠。
          ⚠️ **只单选一条文字时出**：多选那一档已经有一条排列/合并固定条，两条同时挂会互相盖住。 */}
      {edit.selected.length === 1 && !editing ? (
        <FixedActionsBar>
          <Button type="primary" size="small" block onClick={openIndent}>
            {t('icanvas.options.indentEntry', { defaultValue: '选项缩进' })}
          </Button>
          <Button
            type="primary"
            size="small"
            block
            title={t('icanvas.mergeLinesHint', { defaultValue: '把识别留下的硬换行接回去；题号、选项、空行不合并' })}
            onClick={doMergeLinesHere}
          >
            {t('icanvas.mergeLines', { defaultValue: '合并断行' })}
          </Button>
          <MoreActions count={2}>
            <MoreSection label={t('icanvas.actions.blankLines', { defaultValue: '空行' })}>
              <Button
                type="primary"
                size="small"
                block
                title={t('icanvas.blankline.removeHint', { defaultValue: '把这段文字里的空行全部去掉' })}
                onClick={() => {
                  const next = removeBlankLines(el.text);
                  if (next !== el.text) edit.edit(updateEl(m, el.id, { text: next, autoH: 'content' } as never), { hug: true });
                }}
              >
                {t('icanvas.blankline.remove', { defaultValue: '删除空行' })}
              </Button>
              <Button
                type="primary"
                size="small"
                block
                title={t('icanvas.blankline.addHint', { defaultValue: '在现有每一行之间加一个空行（最后一行不加）' })}
                onClick={() => {
                  const next = addBlankLines(el.text);
                  if (next !== el.text) edit.edit(updateEl(m, el.id, { text: next, autoH: 'content' } as never), { hug: true });
                }}
              >
                {t('icanvas.blankline.add', { defaultValue: '添加空行' })}
              </Button>
            </MoreSection>
          </MoreActions>
        </FixedActionsBar>
      ) : null}
    </>
  );
}

/* ------------------------------ 形状那一型的四块 ------------------------------ */

/** **标注尾巴那八个方位**在方向盘上的摆法（3×3，中间那格空着＝框心）。
 *  ⚠️ 顺序＝网格按行填的顺序（左上 / 上 / 右上 · 左 / — / 右 · 左下 / 下 / 右下）——
 *  改这张表就等于把方向盘转个向，所以它跟 `TAIL_VEC`（几何那一侧）**是两张表**：
 *  这一张只管**怎么摆**，方向全靠 `TAIL_ICON` 那枚字形的朝向读出来。 */
const TAIL_PAD: readonly (ICanvasShapeTail | null)[] = ['tl', 't', 'tr', 'l', null, 'r', 'bl', 'b', 'br'];

/** 八个方位各一枚箭头字形。**斜的那四格由正的两枚转出来**（`rotate` 是 antd 图标的既有属性）：
 *  另画四枚斜箭头，与正的那四枚迟早会粗细不一 —— 同一个方向盘上的字形本来就是同一支笔画。 */
const TAIL_ICON: Record<ICanvasShapeTail, ReactNode> = {
  tl: <ArrowUpOutlined rotate={-45} />,
  t: <ArrowUpOutlined />,
  tr: <ArrowUpOutlined rotate={45} />,
  l: <ArrowLeftOutlined />,
  r: <ArrowRightOutlined />,
  bl: <ArrowDownOutlined rotate={45} />,
  b: <ArrowDownOutlined />,
  br: <ArrowDownOutlined rotate={-45} />,
};

/** **形状这一型在右栏的四块**（用户口径 2026-10-13 第一百二十八轮：「添加形状类别的组件：
 *  像 word 那样的基础形状，右侧要配置不同参数样式」；追问把参数钉成四组：
 *  **填充与描边 · 形状专属那一格 · 框内文字 · 旋转与不透明度**）。
 *
 *  ## 为什么是四张卡，而不是原来那一张
 *
 *  原来元素库不给形状（`HIDDEN_FROM_PALETTE`），右栏那一张卡只有四个控件。现在**一档 24 种**
 *  （`lib/i-canvas-shape.ts`），每一种还各有自己的调节值 —— 全挤进一张卡就是一堵墙。
 *  与文字那一型（对齐/文字样式/排版/动作）和表格那一型（行列/格内容/外框/内线）同一条口径：
 *  **一件事一张卡**。所以 `'shape'` 也从 `HAS_OWN_PROPS` 里划掉了（那张卡给的是「本型自己的
 *  属性」一张，这一型有整整四张）。
 *
 *  ## 四块各管什么
 *
 *  | 卡 | 管什么 |
 *  |---|---|
 *  | 形状 | 是哪一种（24 种，按五小类分组）＋ 这一种自己的调节值（圆角半径 / 星形角数 / 尾巴指向与大小 / 箭头两端与大小） |
 *  | 填充与描边 | 填充色（含「无填充」）/ 描边色 / 线宽 / 线型（实线·虚线·点线·双线·无） |
 *  | 框内文字 | 框里那句话 ＋ 字号 / 字色 / 居中方式（**线条族整块不画**：线里写不了字） |
 *  | 不透明度 | 整个图形（含框里的字）的浓淡 —— 100% ＝ 删键 |
 *
 *  🔴 **「旋转」不在下面这四块里**：它住在公共的「尺寸」卡里，由 `ROTATABLE_KINDS` 说了算
 *  （文字 / 图片 / 表格 / 形状四件共用那一行）。**不在这里再摆一个** —— 同一个数在两处能改，
 *  迟早出现「这边改了、那边还显示老值」。所以第四组落在这一型自己的，只有**不透明度**这一位。
 *
 *  ⚠️ **换一种形状不改框的大小**（`patch({ variant })` 只写变体）：与 Word 一样 ——
 *  那儿的「更改形状」也只换几何、不动框。落下来的框多大是用户拖出来的，改个变体就把它
 *  按新形状的缺省尺寸重设，是**替用户做了他没说的事**。
 *  ⚠️ **值域与缺省全走 `lib/i-canvas-shape.ts` 那几个 `shape*Of`**（`shapeRadiusOf` 之类）：
 *  面板上显示的数、画布上画出来的、Word 里写进 `a:avLst` 的必须是同一个数。 */
export function ICanvasShapeBlocks({ edit, el }: { edit: ICanvasEdit; el: ICanvasShapeEl }) {
  const { t } = useTranslation();
  const m = edit.model!;
  const patch = (p: Partial<Omit<ICanvasShapeEl, 'id' | 'kind'>>) => edit.edit(updateEl(m, el.id, p as never));
  const def = shapeDefOf(el.variant);
  const arrows = shapeArrowsOf(el);
  /** 变体下拉：**按五小类分组**（组名与兜底都从目录来，见 `SHAPE_GROUP_CN`）。
   *  ⚠️ 一格画一枚形状图标就好了 —— 但那要 24 枚 22px 的图标挤在一条 ~200px 宽的下拉里，
   *  名字（「直角三角形」五个字）当场被切。**磁贴那边已经做到了「一眼认出来」**，
   *  这一格是「换一种」，给名字就够。 */
  const variantOptions = SHAPE_GROUPS.map((g) => ({
    label: t(`icanvas.shape.group.${g}`, { defaultValue: SHAPE_GROUP_CN[g] }),
    options: shapeDefsIn(g).map((d) => ({ value: d.variant, label: t(`icanvas.shape.${d.variant}`, { defaultValue: d.cn }) })),
  }));

  return (
    <>
      {/* ① **形状**（这一型自己的那几格）：是哪一种 ＋ 这一种自己的调节值。 */}
      <FormBlock title={t('icanvas.el.shape', { defaultValue: '形状' })}>
        {/* 变体：单独一件、没标注（那一格画的就是它自己）⇒ 吃满整宽 */}
        <FormRow>
          <Select size="small" value={el.variant} onChange={(v) => patch({ variant: v })} options={variantOptions} />
        </FormRow>
        {/* **直角 ↔ 圆角一键切**（用户口径里点名的那一颗）：矩形与圆角矩形本来是同一个几何的
            两个调节值，摆一格二选一比在 24 项下拉里翻来翻去快。⚠️ 它写的就是 `variant`，
            与上面那个下拉**同一份真相**（切完下拉跟着变）。 */}
        {el.variant === 'rect' || el.variant === 'round' ? (
          <FormRow label={t('icanvas.props.shape.corner', { defaultValue: '圆角' })}>
            <Segmented
              /* 独占一行 ⇒ 拉满整宽（同「页眉排布」那一颗） */
              block
              size="small"
              value={el.variant === 'round' ? 'round' : 'square'}
              onChange={(v) => patch({ variant: v === 'round' ? 'round' : 'rect' })}
              options={[
                { value: 'square', label: t('icanvas.props.shape.cornerSquare', { defaultValue: '直角' }) },
                { value: 'round', label: t('icanvas.props.shape.cornerRound', { defaultValue: '圆角' }) },
              ]}
            />
          </FormRow>
        ) : null}
        {/* 圆角半径：**只有圆角矩形有这一档**（`def.radius` 说了算，与 Word 的 `adj` 同一档）。
            单位是**短边的百分比**（0–50）：框拖扁了圆角也跟着扁，不必跟着改数。 */}
        {def.radius ? (
          <FormRow label={t('icanvas.props.shape.radius', { defaultValue: '圆角半径' })}>
            <InputNumber
              style={WIDE}
              size="small"
              min={0}
              max={50}
              suffix="%"
              value={shapeRadiusOf(el)}
              onChange={(v) => patch({ radius: v == null ? undefined : Number(v) })}
            />
          </FormRow>
        ) : null}
        {/* 星形角数：4 / 5 / 6 / 8（Word 的 `star4`…`star8` 就是这四档，`star7` 就不存在） */}
        {def.points ? (
          <FormRow label={t('icanvas.props.shape.points', { defaultValue: '角数' })}>
            <Segmented
              block
              size="small"
              value={starPointsOf(el)}
              onChange={(v) => patch({ points: Number(v) })}
              options={[4, 5, 6, 8].map((n) => ({ value: n, label: String(n) }))}
            />
          </FormRow>
        ) : null}
        {/* 标注那两档：**尾巴指向**（八方位方向盘）＋ **尾巴大小**（以半个框为一档的百分比） */}
        {def.callout ? (
          <>
            <FormRow label={t('icanvas.props.shape.tail', { defaultValue: '尾巴指向' })}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4, width: '100%' }}>
                {TAIL_PAD.map((dir, i) =>
                  dir ? (
                    <Button key={dir} size="small" type={shapeTailOf(el) === dir ? 'primary' : 'default'} onClick={() => patch({ tail: dir })}>
                      {TAIL_ICON[dir]}
                    </Button>
                  ) : (
                    /* 正中间那格空着（框心）：填上任何东西都会让八颗按钮读成一个九宫格菜单 */
                    <span key={`gap${i}`} />
                  ),
                )}
              </div>
            </FormRow>
            <FormRow label={t('icanvas.props.shape.tailLen', { defaultValue: '尾巴大小' })}>
              <InputNumber
                style={WIDE}
                size="small"
                min={50}
                max={300}
                step={25}
                suffix="%"
                value={shapeTailLenOf(el)}
                onChange={(v) => patch({ tailLen: v == null ? undefined : Number(v) })}
              />
            </FormRow>
          </>
        ) : null}
        {/* 线条族：**两端各自一颗开关**（起点 / 终点）＋ 箭头大小。
            ⚠️ 划出来的是**当前生效值**（`shapeArrowsOf` 按变体给缺省：`lineArrow` 只终点、
            `lineDouble` 两端），而写回去的是**显式的布尔**（与隔壁「跨栏」那颗开关同一条）——
            写成 `v ? true : undefined` 的话，在 `lineDouble` 上关掉起点会当场自己弹回来
            （缺省又把那一头算成开）。 */}
        {def.arrow ? (
          <>
            <FormSwitch label={t('icanvas.props.shape.head', { defaultValue: '起点箭头' })} checked={arrows.head} onChange={(v) => patch({ head: v })} />
            <FormSwitch label={t('icanvas.props.shape.tailEnd', { defaultValue: '终点箭头' })} checked={arrows.tailEnd} onChange={(v) => patch({ tailEnd: v })} />
            <FormRow label={t('icanvas.props.shape.arrowSize', { defaultValue: '箭头大小' })}>
              <InputNumber
                style={WIDE}
                size="small"
                min={50}
                max={300}
                step={25}
                suffix="%"
                value={shapeArrowSizeOf(el)}
                onChange={(v) => patch({ arrowSize: v == null ? undefined : Number(v) })}
              />
            </FormRow>
          </>
        ) : null}
      </FormBlock>

      {/* ② **填充与描边**。⚠️ 线条族**没有填充**那一格（`strokeOnly`：线就是它本身，
          给它一个填充色什么也不会发生）—— 摆一个改了不生效的控件比不摆更糟。 */}
      <FormBlock title={t('icanvas.props.shape.paint', { defaultValue: '填充与描边' })}>
        {def.strokeOnly ? null : (
          <RichSwatch
            label={t('icanvas.props.shape.fill', { defaultValue: '填充' })}
            value={el.fill ?? ''}
            noneLabel={t('icanvas.props.shape.fillNone', { defaultValue: '无填充' })}
            /* 浅色那一列（与表格「格内容」的底纹同一份）：底纹是背景，深色会把框里的字吃掉 */
            colors={I_CANVAS_TABLE_FILLS}
            onPick={(c) => patch({ fill: c ?? undefined })}
          />
        )}
        <RichSwatch
          label={t('icanvas.props.shape.stroke', { defaultValue: '描边' })}
          value={el.color ?? ''}
          noneLabel={t('icanvas.props.shape.strokeDefault', { defaultValue: '默认（深灰）' })}
          onPick={(c) => patch({ color: c ?? undefined })}
        />
        <FormRow label={t('icanvas.props.weight', { defaultValue: '粗细' })}>
          <InputNumber style={WIDE} size="small" min={1} max={12} value={el.weight ?? 1} onChange={(v) => patch({ weight: v ?? 1 })} />
        </FormRow>
        {/* 线型：五档（**含「无」** —— 一个没有边框的矩形就是「一块能写字的区域」，
            语文卷那种「在框里作答」的框就是这么来的）。⚠️ 这一格用 `Select` 而不是
            `Segmented`：五档挤在 ~213px 里每档只剩 42px，「实线」两个字当场折行。 */}
        <FormRow label={t('icanvas.props.shape.lineStyle', { defaultValue: '线型' })}>
          <Select
            size="small"
            value={shapeLineStyleOf(el)}
            onChange={(v) => patch({ lineStyle: v })}
            options={[
              { value: 'solid', label: t('icanvas.props.shape.lsSolid', { defaultValue: '实线' }) },
              { value: 'dash', label: t('icanvas.props.shape.lsDash', { defaultValue: '虚线' }) },
              { value: 'dot', label: t('icanvas.props.shape.lsDot', { defaultValue: '点线' }) },
              { value: 'double', label: t('icanvas.props.shape.lsDouble', { defaultValue: '双线' }) },
              { value: 'none', label: t('icanvas.props.shape.lsNone', { defaultValue: '无' }) },
            ]}
          />
        </FormRow>
      </FormBlock>

      {/* ③ **框内文字**（线条族整块不画：线里写不了字，见 `strokeOnly`）。
          ⚠️ 这一块**不是**文字那一型的富文本 —— 形状里的字是**贴在框里的一个短语**，
          没有档位/行距/粗斜体那些事（Word 里的形状文字也就是这么点东西）。 */}
      {def.strokeOnly ? null : (
        <FormBlock title={t('icanvas.props.shape.text', { defaultValue: '框内文字' })}>
          {/* 框里那句话：占位符就是它的说明，不另给标注 */}
          <Input
            size="small"
            placeholder={t('icanvas.props.shape.textPlaceholder', { defaultValue: '框里写一句话（可留空）' })}
            value={el.text ?? ''}
            onChange={(e) => patch({ text: e.target.value })}
          />
          <FormRow label={t('icanvas.props.shape.textSize', { defaultValue: '字号' })}>
            <InputNumber
              style={WIDE}
              size="small"
              min={8}
              max={72}
              value={el.textSize ?? 14}
              onChange={(v) => patch({ textSize: v == null || Number(v) === 14 ? undefined : Number(v) })}
            />
          </FormRow>
          <RichSwatch
            label={t('icanvas.props.shape.textColor', { defaultValue: '字色' })}
            value={el.textColor ?? ''}
            noneLabel={t('icanvas.props.shape.strokeDefault', { defaultValue: '默认（深灰）' })}
            onPick={(c) => patch({ textColor: c ?? undefined })}
          />
          <FormRow label={t('icanvas.props.align', { defaultValue: '对齐' })}>
            <Segmented
              /* 独占一行 ⇒ 拉满整宽（同「页码」那一颗） */
              block
              /* 预览态只读：antd 的 componentDisabled 管不到 Segmented（它不消费那个 context，
                 Switch 会、它不会，实测）⇒ 一颗一颗显式关 */
              disabled={edit.mode !== 'edit'}
              size="small"
              value={el.textAlign ?? 'center'}
              /* `as never`：`Segmented` 那一版的类型把取值放宽成 `string`（同「页码」那颗） */
              onChange={(v) => patch({ textAlign: v === 'center' ? undefined : v } as never)}
              options={[
                { value: 'left', label: t('icanvas.props.alignLeft', { defaultValue: '左' }) },
                { value: 'center', label: t('icanvas.props.alignCenter', { defaultValue: '中' }) },
                { value: 'right', label: t('icanvas.props.alignRight', { defaultValue: '右' }) },
              ]}
            />
          </FormRow>
        </FormBlock>
      )}

      {/* ④ **不透明度**：整个图形（含框里的字）的浓淡。
          ⚠️ 一整张卡只装这一格 —— 照「纵排」那张卡的先例（它也只有一颗开关）。
          与「旋转」分成两处不是漏了：旋转住公共的「尺寸」卡（见文件头那条）。
          🔴 **100% ＝ 删键**（「清除用删空字段」那条）：缺省就是 1，盘上不留一个恒为 1 的键。 */}
      <FormBlock title={t('icanvas.props.opacity', { defaultValue: '不透明度' })}>
        <FormRow>
          <InputNumber
            style={WIDE}
            size="small"
            min={0}
            max={100}
            step={5}
            suffix="%"
            value={Math.round((el.opacity ?? 1) * 100)}
            onChange={(v) => patch({ opacity: v == null || Number(v) >= 100 ? undefined : Number(v) / 100 })}
          />
        </FormRow>
      </FormBlock>
    </>
  );
}

/* ------------------------------ 选中元素的属性 ------------------------------ */

/** **把选中项的动作直接钉在右栏底部**（用户口径 2026-10-18：「不要改变任何样式，直接固定在底部」）。
 *
 *  这一层**只管定位**：里面的按钮 JSX、尺寸、间距一个字节都不动（原样作为 `children` 传进来）。
 *  它住在 `.pf-scroll` 里，但 `position: fixed` 是相对**视口**的 —— 坐标按设置卡片实时量：
 *  面板拖宽、窗口缩放、底部 AI 卡片长高，它都跟着贴回卡片下沿；滚动区按 `--pf-actions-h`
 *  补一段底部空位，最后一张卡片才不会被浮层压住。
 *  ⚠️ 预览态那层白遮罩（`z-index: 2`）盖在它上面，所以不用另做只读处理。 */
function FixedActionsBar({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ left: number; top: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const bar = ref.current;
    const card = bar?.closest('.side-panel-card-fill') as HTMLElement | null;
    const scroll = bar?.closest('.pf-scroll') as HTMLElement | null;
    if (!bar || !card) return;
    const measure = () => {
      const cr = card.getBoundingClientRect();
      const sr = scroll?.getBoundingClientRect();
      setBox({
        /* 与滚动区里那些卡片左右对齐（左边不给内边距，右边那 12 是 `.pf-scroll` 的） */
        left: Math.round(sr ? sr.left : cr.left + 12),
        /* 背景一路铺到卡片下沿（`.pf-actions-fixed` 自己给 12px 下内边距），
           按钮的下缘因此仍在卡片底上方 12px —— 与它原来在滚动区里的位置一致。 */
        top: Math.round(cr.bottom - bar.offsetHeight),
        width: Math.round(Math.max(0, (scroll?.clientWidth ?? cr.width - 12) - 12)),
      });
      scroll?.style.setProperty('--pf-actions-h', `${bar.offsetHeight}px`);
    };
    measure();
    /* 再补一帧：样式（尤其热更新进来的那条下内边距）有可能在第一个 layout effect 之后才落定，
       只量一次会留下「底边压出卡片 12px」的假读数。 */
    const raf = requestAnimationFrame(measure);
    /* 面板拖宽 / 窗口缩放 / AI 卡片长高 ⇒ 卡片盒子变了；单选取「删除」、多选多两行 ⇒ 它自己变高 */
    const ro = new ResizeObserver(measure);
    ro.observe(card);
    ro.observe(bar);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', measure);
      scroll?.style.removeProperty('--pf-actions-h');
    };
  }, []);
  return (
    <div
      ref={ref}
      className="pf-actions-fixed"
      style={{ left: box?.left, top: box?.top, width: box?.width, visibility: box ? 'visible' : 'hidden' }}
    >
      {/* 按钮收进一个容器（用户口径 2026-10-19「一眼看出成一块」）—— 定位与量高仍在外面这一层。 */}
      <div className="pf-actions-group">{children}</div>
    </div>
  );
}

/** **固定底栏的「更多」**（用户口径 2026-10-19：「按钮越来越多，右侧容不下」）：
 *  主操作仍留在底栏，其余动作收进这个浮层；浮层里按组排、一行一个、内部可滚。 */
function MoreActions({ count, children }: { count: number; children: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  /** 打开时把蒙版挂到**右栏**里（不是整页）：用户口径 2026-10-19「只给右侧添加」。
   *  浮层本身在 body 的 portal 里（z 1000001），所以蒙版不会盖住它。 */
  const changeOpen = (next: boolean) => {
    if (next) setPanel((btnRef.current?.closest('.side-panel') as HTMLElement | null) ?? null);
    setOpen(next);
  };
  return (
    <>
      {open && panel
        ? createPortal(
            <div
              className="pf-more-mask"
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                changeOpen(false);
              }}
            />,
            panel,
          )
        : null}
      <Popover
        open={open}
        onOpenChange={changeOpen}
        trigger="click"
        placement="topRight"
        arrow={false}
        rootClassName="pf-more-popover"
        content={
          <div className="pf-actions-more" onClick={() => changeOpen(false)}>
            {children}
          </div>
        }
      >
        <Button ref={btnRef} type="primary" size="small" block>
          {t('icanvas.actions.more', { defaultValue: '更多操作（{{n}}）', n: count })}
          <DownOutlined style={{ marginInlineStart: 4 }} />
        </Button>
      </Popover>
    </>
  );
}

function MoreSection({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="pf-more-sec">
      <div className="pf-more-sec-title">{label}</div>
      {children}
    </div>
  );
}

/** **缩进设置的两格**（文字与表格共用）：方式 + 数量；文字那侧多一档「行内 / 拆分」。 */
function IndentSettingsFields({
  draft,
  onDraft,
  showApplyMode = false,
  split = false,
  onSplit,
}: {
  draft: IOptionIndentSetting;
  onDraft: (v: IOptionIndentSetting) => void;
  showApplyMode?: boolean;
  split?: boolean;
  onSplit?: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <FormRow label={t('icanvas.options.indentMode', { defaultValue: '缩进方式' })}>
            <Select
              size="small"
              style={WIDE}
              value={draft.mode}
              onChange={(v) => {
                const mode = v as IOptionIndentMode;
                onDraft({
                  ...draft,
                  mode,
                  chars: optionIndentHasChars(mode) && !(Number(draft.chars) > 0) ? DEFAULT_OPTION_INDENT.chars : draft.chars,
                });
              }}
              options={OPTION_INDENT_MODES.map((mode) => ({
                value: mode,
                label: t(`icanvas.options.indent.${mode}`, { defaultValue: OPTION_INDENT_LABELS[mode] }),
              }))}
            />
          </FormRow>
        </div>
        {optionIndentHasChars(draft.mode) ? (
          <div style={{ width: 128, flexShrink: 0 }}>
            <FormRow label={t('icanvas.options.indentChars', { defaultValue: '缩进量' })}>
              <InputNumber
                size="small"
                style={{ width: 72 }}
                min={0.5}
                max={20}
                step={0.5}
                value={draft.chars}
                onChange={(v) => onDraft({ ...draft, chars: Number(v) > 0 ? Number(v) : 0.5 })}
              />
              <Typography.Text type="secondary" style={{ marginInlineStart: 6 }}>
                {t('icanvas.options.indentCharsUnit', { defaultValue: '字' })}
              </Typography.Text>
            </FormRow>
          </div>
        ) : null}
      </div>
      {showApplyMode ? (
        <FormRow label={t('icanvas.options.indentApplyMode', { defaultValue: '应用方式' })}>
          <Segmented
            size="small"
            block
            value={split ? 'split' : 'keep'}
            onChange={(v) => onSplit?.(v === 'split')}
            options={[
              { value: 'keep', label: t('icanvas.options.indentKeepMode', { defaultValue: '行内' }) },
              { value: 'split', label: t('icanvas.options.indentSplitMode', { defaultValue: '拆分' }) },
            ]}
          />
        </FormRow>
      ) : null}
    </>
  );
}

export function CanvasPropsSection({ edit }: { edit: ICanvasEdit }) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const m = edit.model!;
  // **块里的也认**（`findEl` 深度优先）—— 不然选中块里那件时属性面板会空着
  const el = findEl(m, edit.selected[0] ?? '');

  /** 单选表格的「统一缩进」窗口：草稿只改本地，确认才写进每个格里的文字。 */
  const [tableIndentOpen, setTableIndentOpen] = useState(false);
  const [tableIndentDraft, setTableIndentDraft] = useState<IOptionIndentSetting>(TABLE_INDENT_DEFAULT);

  /** **N 个 → 1 个**（用户口径：「将 N 个合成一个框」）。合并**会重排**（内容进同一个框就成了流），
   *  所以成功那句话里说清楚；合不了的（不同类）明说原因，不悄悄只合一部分。 */
  const doMerge = () => {
    const r = mergeEls(m, edit.selected);
    if (r.error) {
      message.warning(t(`icanvas.merge.err.${r.error}`, { defaultValue: '这几个框合不了：只有同类才能合（文字配文字、表格配表格）' }));
      return;
    }
    const next = r.model!;
    const made = next.elements[next.elements.length - 1];
    edit.edit(next);
    edit.select([made.id]);
    message.success(t('icanvas.merge.done', { defaultValue: '已合成 1 个框（内容按阅读顺序接了进来）' }));
  };

  if (!el) {
    /* **空态整块居中**（用户口径 2026-10-09：「把没有选择元件时右侧设置面板…水平垂直居中显示」）：
       这一档现在自己住一个 tab（见 `IConfigPanel` 的 `setup`），空着的时候整档只有这一句 ——
       让它贴着顶上一行小字，看着像「加载失败」而不像「还没选」。居中要的是 `.pf-empty` 那一组
       （`min-height:100%` + 两个 center），这里**不带 `FormBlock`**：那是个卡片壳，
       撑满整档之后就成了一只在正中间飘着的空盒子。 */
    return (
      <div className="pf-empty">
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('icanvas.props.none', { defaultValue: '点一下画布上的元素，这里显示它的属性' })}
        </Typography.Text>
      </div>
    );
  }

  const patch = (p: Partial<Omit<ICanvasEl, 'id' | 'kind'>>) => edit.edit(updateEl(m, el.id, p));

  /** **表格方向转换**（用户口径 2026-10-18：「选中表格：水平转为垂直/垂直转为水平」）。
   *  纯结构操作在 `reorientTable`（摊平成单列/单行）；这里只提交并提示。 */
  const doOrientTable = (direction: 'vertical' | 'horizontal') => {
    if (el.kind !== 'table') return;
    const next = reorientTable(el, direction);
    if (!next) {
      message.info(
        direction === 'vertical'
          ? t('icanvas.props.table.orient.alreadyVertical', { defaultValue: '已经是竖向表格' })
          : t('icanvas.props.table.orient.alreadyHorizontal', { defaultValue: '已经是横向表格' }),
      );
      return;
    }
    edit.edit(
      updateEl(m, el.id, {
        cols: next.cols,
        grid: next.grid,
        colW: undefined,
        rowH: undefined,
        colWByRow: undefined,
        autoW: next.autoW,
        autoH: next.autoH,
      } as never),
      { hug: true },
    );
    message.success(
      direction === 'vertical'
        ? t('icanvas.props.table.orient.verticalDone', { defaultValue: '已转成竖向表格' })
        : t('icanvas.props.table.orient.horizontalDone', { defaultValue: '已转成横向表格' }),
    );
  };

  /** **多选批量对齐**（2026-10-18）：文字铺满 + 字对齐，图片/表格只挪框（见 `alignSelection`）。 */
  const doAlignSelection = (align: 'left' | 'center' | 'right') => {
    const next = alignSelection(m, edit.selected, align);
    if (next !== m) edit.edit(next, { hug: true });
  };

  /** **等间距 / 填空线等长**（2026-10-19「试卷的各种对齐」）。 */
  const doDistribute = (axis: 'x' | 'y') => {
    const next = distributeSelection(m, edit.selected, axis);
    if (next === m) {
      message.info(t('icanvas.alignSel.distributeNone', { defaultValue: '至少选 3 件，且总宽没有超过首尾范围' }));
      return;
    }
    edit.edit(next, { hug: true });
  };
  const doFillLength = () => {
    const next = equalizeFillWidths(m, edit.selected);
    if (next === m) {
      message.info(t('icanvas.alignSel.fillNone', { defaultValue: '至少选 2 条填空线' }));
      return;
    }
    edit.edit(next, { hug: true });
  };
  /** **保持同页 / 取消同页**（2026-10-19）：给选中的件写同一个分组 id；纵排时整组挪页。 */
  const doKeepTogether = (on: boolean) => {
    if (edit.selected.length < 2) {
      message.info(t('icanvas.alignSel.keepNeedTwo', { defaultValue: '至少选 2 件才能保持同页' }));
      return;
    }
    const group = `keep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    let next = m;
    for (const id of edit.selected) {
      next = updateEl(next, id, { keepTogether: on ? group : undefined } as never);
    }
    if (next !== m) edit.edit(next, { hug: true });
  };

  /** **多选转表格**（2026-10-19）：水平 = 一行多格，垂直 = 一列多行。 */
  const doSelectionTable = (direction: 'row' | 'column') => {
    const r = selectionToTable(m, edit.selected, direction);
    if (!r) {
      message.info(t('icanvas.alignSel.tableNeedTwo', { defaultValue: '至少选 2 件（表格除外）才能转成表格' }));
      return;
    }
    edit.edit(r.model, { hug: true });
    edit.select([r.tableId]);
  };

  /** **打散表格**：删表框，格里的内容按原位置留在页面上。 */
  const doExplodeTable = () => {
    if (!el || el.kind !== 'table') return;
    const r = explodeTable(m, el.id);
    if (!r) return;
    edit.edit(r.model, { hug: true });
    edit.select(r.ids);
  };

  /** **表格统一缩进**：把这一档写到每个格里的文字上，确认才生效。 */
  const doTableIndent = () => {
    if (!el || el.kind !== 'table') return;
    const r = indentTableCells(m, el.id, tableIndentDraft);
    if (!r) {
      message.info(t('icanvas.props.table.indentNone', { defaultValue: '表格里没有可缩进的文字' }));
      return;
    }
    edit.edit(r.model, { hug: true });
    setTableIndentOpen(false);
    message.success(
      t('icanvas.props.table.indentDone', { defaultValue: '已统一设置 {{n}} 个单元格的缩进', n: r.count }),
    );
  };

  const doTableAlign = (action: 'equalCols' | 'headerCenter' | 'numericRight') => {
    let next = m;
    for (const id of edit.selected) {
      const t = findEl(next, id);
      if (!t || t.kind !== 'table') continue;
      const patch =
        action === 'equalCols'
          ? equalizeTableColumns(t)
          : action === 'headerCenter'
            ? centerTableHeader(t)
            : alignNumericColumns(t);
      next = updateEl(next, id, patch as never);
    }
    if (next !== m) edit.edit(next, { hug: true });
  };

  /** **图片适应版心**（2026-10-18）：只缩不放、保持比例；小图不动时会说一句。 */
  const doFitImages = () => {
    const next = fitImagesToContent(m, edit.selected);
    if (next === m) {
      message.info(t('icanvas.imgFitNone', { defaultValue: '图片没有超出可用版面，不用缩' }));
      return;
    }
    edit.edit(next, { hug: true });
  };

  /** **选中表格的框线 / 格内容对齐**（2026-10-18）。已经居中的时候说一句，别让按钮像没反应。 */
  const doTableStyle = (action: ICanvasTableAction) => {
    const next = styleTables(m, edit.selected, action);
    if (next === m) {
      if (action === 'centerCells') message.info(t('icanvas.props.table.centerCellsNone', { defaultValue: '格内容已经居中' }));
      return;
    }
    edit.edit(next, { hug: true });
  };

  /** 🔴 **「连通」那一套（`portNos` / `doLink` / `linkLabel` / `linkOptions`）整段搬进了
   *  `ICanvasTextBlocks`**（用户口径 2026-10-13 第一百一十六轮：「文本专用的书写方向和连通
   *  放到编辑态里面去。外面只保留公共配置」）—— 见那个组件里同名的那几件。 */

  /** **这一件量得出内容尺寸吗**（`autoSizeAxesOf` 一处说了算：有字的文字件两轴都能量；
   *  空文字件两轴都量不出；表格量得出高；图 / 形状有自己的几何 ⇒ 量不出「内容」）。
   *  量不出来的那一轴，「适应内容」那颗钮 **灰着** —— 不藏起来：用户得知道有这一档、
   *  也得知道这一件用不上它。
   *  🔴 灰着（而不是点了没反应）正是这一轮要治的那个毛病。 */
  const axes = autoSizeAxesOf(el);
  /** **这一轴现在开着哪一档**（`null` = 手工尺寸：W / H 框里那个数说了算）。
   *  ⚠️ `'pct'`（**百分比**，2026-10-12 第一百零七轮）在这一行下**两颗钮都不亮** ——
   *  它也归「W / H 框里那个值说了算」，与 `'manual'` 同款（框里显示的是 `50%` 这个百分数）。 */
  const autoOf = (k: 'w' | 'h') => autoModeOf(el[k === 'w' ? 'autoW' : 'autoH']);
  /** 这一件是不是**竖排**（那一格只住在文字件上 ⇒ 别的型恒 `false`）。
   *  ⚠️ 三处要读它（灰掉「适应内容」、写口拦一道、切换那一行），收成一处省得各写一遍窄化
   *  （`el` 在这里是**联合类型**，直接摸 `el.verticalText` 过不了 tsc）。 */
  const isVertical = el.kind === 'text' && el.verticalText === true;
  /** **按下面那两颗钮**：写档位，同一档再按一次 = 取消。
   *  ⚠️ 走 `hug: true`：两档都是**提交那一刻**（`reflow`）算出来的，不清那一趟就是
   *  「按了没反应」（钮亮着、画布上纹丝不动）。 */
  const setAuto = (k: 'w' | 'h', mode: ICanvasAutoSize) => {
    // 🔴 **「撑满剩余」那道「钉住不给用」的闸撤了**（用户口径 2026-10-14：「撑满剩余也要支持任意位置」
    //    —— 反转第一百一十五轮那条「不要支持撑满」）。引擎两侧都跟着认它了，见
    //    `i-canvas-flow.ts` 的 `fillBoxOf`（它量的是「从这个位置到下一个挡路者之间那块地方」，
    //    钉住的件一样有那块地方，与谁在排队无关）。
    // 🔴 **竖排的件也没有「适应内容」这一档**（第一百一十五轮）：量字那一层按**框宽**折行，
    //    竖排的容量是**框高**（两把轴对调）⇒ 量出来的数不对。那一颗钮竖排时灰着（`off`
    //    里那一句），这里再拦一道 —— 老文件里存着的那一位、以及哪天那颗钮又亮出来，
    //    都不会被这一条路写进去。⚠️ **「撑满剩余」不拦**：它从框上算，竖排里正是最常用的那一手。
    if (mode === 'content' && isVertical) return;
    const autoKey = k === 'w' ? 'autoW' : 'autoH';
    // 「再按一下取消」落到的是 **`'manual'`（手工尺寸）**，不是「清掉」：清掉＝回到「跟排版器走」，
    // 而那个缺省在格子里/独占一行时是**撑满** —— 用户按这一下的意思是「回到我自己那个数」
    // （用户口径 2026-10-11 第八十二轮，见 `ICanvasAutoSize` 那条）。
    const on = autoOf(k) !== mode;
    const p: Record<string, unknown> = { [autoKey]: on ? mode : 'manual' };
    // 🔴 **格子里按「撑满」高：先把 `h` 写成这一格现在的内容高**（2026-10-11 第八十四轮）。
    //    撑满高的子件，它自己的 `h` **就是**那一格的高 —— 行高那条链正是拿这个数当定点的
    //    （`fillHRowsOf`：住着撑满子件的那几行原地不动）。不先写这一笔，排版器按**旧的那个矮数**
    //    给这一行定高 ⇒ 真机症状是「按了撑满，**图没变、别的行倒长了**」。
    //    ⚠️ 只在**格子里**（`cellFillHeightOf` 对外面的件返回 `null`）：页面上的撑满由
    //    `reflow` 尾趟自己算（那里没有行高这条链）。
    if (k === 'h' && mode === 'fill' && on) {
      const fit = cellFillHeightOf(m, el.id);
      if (fit !== null) p.h = fit;
    }
    edit.edit(updateEl(m, el.id, p as never), { hug: true });
  };
  /** 🔴 **`setWriting`（横排 / 竖排）整段搬进了 `ICanvasTextBlocks`**（用户口径 2026-10-13
   *  第一百一十六轮：「文本专用的书写方向…放到编辑态里面去」）—— 见那个组件里同名的那一件。 */

  /** **W / H 那颗框里写回一个尺寸** —— 用户口径 2026-10-12（第一百零七轮）：「尺寸支持百分比和
   *  具体大小两种方式（**输入的百分比就按百分比，数值就按数值固定**）」。
   *
   *  解析那一份在 {@link parseSizeInput}（纯函数，住在模型层）：
   *  · 带 `%` ⇒ 那一轴改成 `'pct'` ＋ 写 `wPct`/`hPct`（**百分数留在模型里**，每趟重排现乘，
   *    所以换纸张 / 改页边距 / 挪进另一个宽度的格子，它都跟着变 —— 见 `i-canvas-flow.ts`
   *    的 `pctSizedEl`）；
   *  · 纯数字 ⇒ 老规矩，`'manual'` ＋ 那个像素数（钉死）。
   *
   *  🔴 **解析不出来（空串、乱写、`0`、负数）＝ 什么都不做**：框是受控的，下一次渲染弹回原数。
   *  与从前那句「清空什么都不做」同一条 —— 自动档的入口在那两颗钮上，2026-10-10 起撤掉了
   *  「清空 ＝ 自适应」那条老路（用户口径：「**不需要清空**」）。
   *  ⚠️ 走 `hug: true`：尺寸是**提交那一刻**（`reflow`）算出来的，不清那一趟就是
   *  「写了个数没反应」。 */
  const sizeChanged = (k: 'w' | 'h', raw: string) => {
    const parsed = parseSizeInput(raw);
    if (!parsed) return;
    const autoKey = k === 'w' ? 'autoW' : 'autoH';
    const pctKey = k === 'w' ? 'wPct' : 'hPct';
    if (parsed.mode === 'pct') {
      if (autoOf(k) === 'pct' && el[pctKey] === parsed.pct) return;
      edit.edit(updateEl(m, el.id, { [autoKey]: 'pct', [pctKey]: parsed.pct } as never), { hug: true });
      return;
    }
    if (el[k] === parsed.px && autoOf(k) === 'manual') return;
    edit.edit(updateEl(m, el.id, { [k]: parsed.px, [autoKey]: 'manual' } as never), { hug: true });
  };

  /** **「恢复比例」**（用户口径 2026-10-12 第一百零五轮原话：「图片添加一个恢复比例功能，
   *  这样拖变形了可以一键纠正」）—— **只有图片有这一行**（别的型没有「原图比例」这回事）。
   *
   *  🔴 **原图尺寸**每次**现量**：模型里图只存 `src`（data URL），**不存天然尺寸** ——
   *  所以按这一下就是把那张图 `new Image()` 解一遍（同一份 data URL 命中内存里那份，
   *  不是重新读一遍磁盘）。
   *
   *  🔴 **两轴一起落回 `'manual'`**：`撑满剩余`那一档在 `reflow` 里会把那一轴的尺寸**重算掉**
   *  （图跟文字不一样，两轴的「撑满」都不设闸）—— 只写 `w`/`h` 的话比例当场又错，
   *  而屏幕上看起来正是「这个功能没用」。
   *
   *  ⚠️ 两条**说清楚**的路（本仓不接受「点了没反应」的按钮）：量不出原图尺寸、本来就没歪
   *  （这两个都是一个字节都不写）。 */
  const restoreRatio = async () => {
    const cur = el;
    if (cur.kind !== 'image') return;
    const nat = await measureImage(cur.src);
    if (!nat) {
      message.warning(t('icanvas.props.ratioNoSize', { defaultValue: '量不出这张图的原图尺寸，比例纠不了（图可能坏了）' }));
      return;
    }
    const box = fitRatioIntoBox(nat.w, nat.h, cur.w, cur.h);
    if (!box) return;
    const w = Math.round(box.w);
    const h = Math.round(box.h);
    if (w === Math.round(cur.w) && h === Math.round(cur.h)) {
      message.info(t('icanvas.props.ratioOk', { defaultValue: '这张图的比例本来就没歪' }));
      return;
    }
    edit.edit(updateEl(m, cur.id, { w, h, autoW: 'manual', autoH: 'manual' } as never), { hug: true });
  };

  const kindName = t(`icanvas.el.${el.kind}`, { defaultValue: I_CANVAS_EL_SPECS[el.kind].fallback });
  /** 哪几型在右栏**有自己那几格**（其余那几型只有「位置与尺寸」与「层级」两张卡）——
   *  用来决定**本型那第三张卡**画不画（没有就是真的没有，别摊出一张只有标题的空卡）。
   *  ⚠️ **`table` / `text` / `shape` 三型都不在这张名单里**：它们的本型属性**各自成组件、
   *  各自几张卡**（表格四张、文字四块、形状四张），这一张「本型自己的属性」的单卡对它们
   *  不再需要 —— 见下面那三个 `el.kind === …` 的落点。 */
  const HAS_OWN_PROPS = new Set<ICanvasElKind>([
    'formula', 'choice', 'fill', 'rule', 'binding', 'pagenum', 'watermark', 'grid', 'bubbles', 'image',
  ]);

  /** **「位置」卡里那两格**（X / Y 两个数，字号那一套词照旧用字母）—— `Field` 标注在上
   *  ＋ 两格平分，与同一栏「页边距」那两行同一副长相。
   *  ⚠️ 一格里那颗 `InputNumber` **必须自己带 `WIDE`**：antd 给它写死 `width: 90px`（一条直接
   *  声明），`Field` 那只纵向 flex 的 `align-items: stretch` 压不过它。少了 `WIDE` 就是
   *  「一格 79 宽、控件 90 宽」：四格互相压 4px，最右那颗还戳出卡片 11px（真机量过）。 */
  const sizeCell = (k: 'x' | 'y') => (
    <div key={k} style={FILL}>
      <Field label={k.toUpperCase()}>
        <InputNumber style={WIDE} size="small" value={Math.round(el[k])} onChange={(v) => patch({ [k]: v ?? 0 } as never)} />
      </Field>
    </div>
  );

  /** **「尺寸」卡里 W / H 那一格**（数与两颗自动档钮**同一行**里那一颗，用户口径 2026-10-13
   *  第一百一十六轮：「把 w h 的数值设置与适应和撑满放在同一行」）——
   *  它与 `sizeCell` 的差别有三条，都不是长相问题：
   *  · **它是文本框不是数字框**：这一格**除了数还能填百分数**（用户口径 2026-10-12 第一百零七轮：
   *    「尺寸支持百分比和具体大小两种方式（输入的百分比就按百分比，数值就按数值固定）」），
   *    而 `InputNumber` 收不下一个百分号；
   *  · **它不带 `Field`**：标注由外面那一行（`FormRow`）给 —— 那一行里还有两颗钮，
   *    「宽度」是**整行**的标题（用户口径：「和其它项目一样布局」，即标注在控件上面）；
   *  · ⚠️ 它外面套了一个 `FILL` 的 div：这一行是**三件**（框 + 两颗钮），`FILL` 得有个
   *    确定的 flex 子项 —— 直接挂在 antd 那颗输入上，宽度就取决于它这一版渲染出来的是
   *    `<input>` 还是带壳的 `<span>`（两版不一样）。套一层盒子，两种渲染都是「吃剩余的那一格」。
   *  ⚠️ 框里**永远显示当前那个值**（`'pct'` 档显示 `50%` 这个**百分数本身**，不显示算出来的
   *  像素 —— 见 `sizeTextOf`：显示像素的话，换个纸张那个数自己就变了，看着像谁动过手）；
   *  自动定尺寸的入口是同一行那两颗钮（W/H 也不再「清空即自适应」，见 `sizeChanged`）。 */
  const sizeBox = (k: 'w' | 'h') => (
    <div key={k} style={FILL}>
      <Input
        // ⚠️ **`key` 里带上当前显示值**：模型一变（重排把百分数乘成新像素、被容器夹过）
        //    就把这颗框**重挂一次**，`defaultValue` 才会跟着走 —— 不然它是个**不受控**的
        //    输入框，显示出的是上一版那个数。打字过程里模型不变 ⇒ `key` 不变 ⇒ 不重挂
        //    （重挂会把光标弹走、字打不连）。
        // ⚠️ **提交在失焦 / 回车那一刻**（不是每敲一个字）：每敲一下都提交的话，
        //    「5」还没敲完「0」就先把宽度定成 5 了。
        key={`${k}:${sizeTextOf(el, k)}`}
        style={WIDE}
        size="small"
        defaultValue={sizeTextOf(el, k)}
        title={t('icanvas.props.sizeHint', { defaultValue: '填 50% 按可用区算（版心 / 栏宽 / 格内容区）；填 300 就是钉死 300 像素' })}
        onBlur={(e) => sizeChanged(k, e.target.value)}
        onPressEnter={(e) => (e.target as HTMLInputElement).blur()}
      />
    </div>
  );

  /** 多选里的件（分类给底部动作条用）：全是图 ⇒ 出「适应版心」；全是表 ⇒ 出框线/格内居中。 */
  const selEls = edit.selected.map((id) => findEl(m, id)).filter((e): e is ICanvasEl => !!e);
  const allImages =
    selEls.length > 1 &&
    selEls.every((e) => e.kind === 'image' && m.elements.some((top) => top.id === e.id));
  const allTables = selEls.length > 1 && selEls.every((e) => e.kind === 'table');
  const allFills = selEls.length > 1 && selEls.every((e) => e.kind === 'fill');
  /** 多选转表格：至少两件、都是页面级件（不做嵌套表）。 */
  const canSelectionTable =
    selEls.length > 1 && selEls.every((e) => e.kind !== 'table' && m.elements.some((top) => top.id === e.id));

  return (
    <div>
      {/* **分组口径**（用户口径 2026-10-09：「ick 中的配置设计和布局要和 irt 一样，当前不对，
          删除冗余」）：**一件事一张卡、卡头一个短名字** —— 与报表那一栏同一套原件（`Block`），
          同一档次序（位置与尺寸 → 层级 → 本型）。
          从前这里是**一张卡 + 卡内两条细分隔线小标题**，卡头还写成「元素属性 · 文字」：同一个词
          （文字）在卡头与段头各印一遍，而报表那一栏从来不这么分组（正文是一串平铺的字段，
          表格/图是「数据 / 样式 / 筛选 / 下钻」四张卡，见 `ReportPropertyPanel`）。
          公用属性**永远在最前**（用户口径 2026-10-09：「把公用的属性放到一个固定位置」）——
          现在靠的就是这张卡的卡头，不再是一行细分隔线。 */}
      <FormBlock title={t('icanvas.props.pos', { defaultValue: '位置' })}>
        {/* X / Y 两个数。**它就是拖动改的那两个数**，两边必须是一份真相。
            **两格各自 `FILL` 平分、标注在控件上方**（用户口径 2026-10-09：「一行如果多个元素也要
            撑满行，这个风格要统一」）—— 与同一栏「页边距」那两行同一套摆法（`RowWide` + `Field`）。
            从前这几个字母印在输入框**里面**（`prefix`）：同一栏里页边距是「标注在上」、这几个是
            「字母在框里」，两种长相；框里那个 prefix 还占掉一截可点的宽度。
            ⚠️ **W / H 不在这张卡里**（用户口径 2026-10-13 第一百一十六轮：「位置与尺寸分成两个
            卡片」）—— 它们住下面「尺寸」卡，且长相比 X / Y 多一颗框（见 `sizeBox`）。
            ⚠️ 一格里那颗 `InputNumber` **必须自己带 `WIDE`**：antd 给它写死 `width: 90px`（一条直接
            声明），`Field` 那只纵向 flex 的 `align-items: stretch` 压不过它。少了 `WIDE` 就是
            「一格 79 宽、控件 90 宽」：四格互相压 4px，最右那颗还戳出卡片 11px（真机量过）。
            **「撑满」在这一栏里从来不是 `FILL` 一个人管得了的**：`FILL` 只管格子的宽，格子里的控件
            得自己认领整宽 —— 同一栏里凡是成排的格子（页边距、列数行数、从第到）都是这么写的。 */}
        <RowWide>{(['x', 'y'] as const).map(sizeCell)}</RowWide>
      </FormBlock>

      {/* **尺寸**（用户口径 2026-10-13 第一百一十六轮：「位置与尺寸分成两个卡片」）—— 从上面那张卡里
          **整段分出来**：四个数里 X / Y 说的是「摆哪儿」、W / H 说的是「多大」，改一个的时候多半
          不看另一个。
          ⚠️ **那一句「W / H 填 50% 按可用区算…」的说明同日删掉了**（用户口径：「删除提示：W / H
          填 50% 按可用区算，填 300 钉死 300 像素」）—— 盒子上的 `title`（划过才出那句
          `sizeHint`）留着：语法得有地方说，而**站在那儿的一行灰字**与同一栏「不写说明」那条
          纪律冲突（用户口径：「不需要加说明，用几次就熟练了」）。文案键 `sizePctHint`
          三个语言包一起删（不留死键）。
          🔴 **这一张卡不止 W / H**：用户接着钉了「把适应内容和撑满剩余和固定位置，旋转都放在一起」
          —— 那四样讲的都是**这个框**（多大多小、钉不钉住、歪没歪）；而搬去编辑态的「书写方向 /
          连通」讲的是**框里的字**，两边分的正是这条线。 */}
      <FormBlock title={t('icanvas.props.size', { defaultValue: '尺寸' })}>
        {/* **一行一轴：那个数 ＋ 它的两颗自动档钮**（用户口径 2026-10-13 第一百一十六轮：
            「把 w h 的数值设置与适应和撑满放在同一行，W/H 改成宽度和高度作为标题和其它项目
            一样布局」）—— 从前是「W / H 两个框一行、两颗钮另起一行（行首挂一个字母）」，
            同一件事读成两行；现在标注（**宽度** / **高度**）在上一行、下面就是这一轴的框与钮。
            ⚠️ 那颗框吃剩余、两颗钮按自身宽度（`flex` 缺省那一档）：一行 213px 里两句话
            四个字各要 ~72px，三件平分就只剩 55px 给字 —— 「适应内容」当场被切。
            ⚠️ 那一行里**不再挂 `W` / `H` 那个字母**：标题已经说了「宽度 / 高度」，
            两颗钮本来就不带「宽 / 高」两个字（说了反而与标题重复）。 */}
        {/* **宽 / 高各自的两种自动档**（用户口径 2026-10-10：「组件的宽高分别添加自适应内容和
            自适应窗口功能按钮，不需要清空」；两个概念按原话钉成「**适应内容**」与「**撑满剩余**」）。
            - **适应内容**：框贴着内容（文字两轴；表格的高一直有，**宽**自 2026-10-11 起也开放 ——
              用户口径「宽度的适应内容要开放，其实是适应表格的宽度」，格里有东西才量得出）；
              量得出来的才有这一档；
            - **撑满剩余**：占掉还剩的地方 —— 🔴 **两轴对称：碰到件就停**（用户口径 2026-10-11：
              「宽高 的撑 满不能挤掉右侧或下方」；追问钉死「两个方向都会挤」「碰到件就停」）。
              宽＝**保持自己的 `x`、往右吃到右边第一件的左缘**（没有才到容器右内缘）；
              高＝**从自己的顶往下吃到下边第一件的上缘**（没有才到容器底边）。
              ⚠️ 两轴都是「**这一件所在那一格**里还空着的那块」，不是整幅的宽高（用户口径
              2026-10-10：「撑满剩余就是撑满当前页剩余的空白区，不是撑满整页的宽和高」）。
              🔴 **格子里的那一格也算「容器」**（2026-10-11 第八十四轮）：高那一轴在单元格里
              同样可点，铺到**这一格的内容底边**（`i-canvas-flow.ts` 的 `fillHeightInCell`）。
            一行一轴、两颗都**带字**（不做裸图标：用户口径「新加的入口必须带字」）；两颗都不带
            「宽 / 高」两个字 —— **这一行的标题**（宽度 / 高度）已经说了是哪一轴，一行一轴不会认错。
            🔴 灰掉的钮留一条 `title` 说明**为什么**（今天「适应内容」那一档会灰的只有两种：
            这一型量不出内容尺寸、以及**竖排**——量字那一层按框宽折行，竖排的容量是框高）。
            点了没反应正是这一轮要治的毛病，灰着而不说理由只是把它换了个样子。
            ⚠️ 再按一次同一颗 = 取消（回到手工尺寸，框里那个数一直留着，不必重新量一遍）。 */}
        {(['w', 'h'] as const).map((k) => (
          <FormRow
            key={k}
            label={k === 'w' ? t('icanvas.props.width', { defaultValue: '宽度' }) : t('icanvas.props.height', { defaultValue: '高度' })}
          >
            {sizeBox(k)}
            {AUTO_MODES.filter((mo) => !mo.axes || mo.axes.includes(k)).map((mo) => {
              // ⚠️ **「撑满剩余」现在也支持「任意位置」**（用户口径 2026-10-14：「撑满剩余也要支持
              //    任意位置」）—— 第一百一十五轮那句「钉住的件…不要支持撑满」**作废**：那一档量的
              //    是「从这个位置到**下一个挡路者**之间那块地方」，钉住的件一样有那块地方，
              //    与谁在排队无关（引擎两侧都改了口径，见 `i-canvas-flow.ts` 的 `fillBoxOf`）。
              //    ⇒ 这两档钮**钉住时不再灰**；老文件里存着的那一位照旧留着（不迁移），现在它终于是有用的。
              const on = autoOf(k) === mo.mode;
              // 「适应内容」要这一轴量得出来；「撑满剩余」「两端撑满」两轴都不设闸 ——
              // 🔴 **2026-10-11 第八十四轮起格子里也能撑满高**（用户口径：「图片的高也要支持撑满」
              //    ⇒ 追问钉死「是单元格里面的」）。从前的理由「格子里没有剩余：这一格的高由内容决定」
              //    **反了**：那一格现在多高就是「剩余」的尺子，撑满的子件铺到它的内容底边为止；
              //    行高那条链不会因此被咬住（住着撑满子件的那几行原地不动，见 `fillHRowsOf`）。
              const off = mo.mode === 'content' && (!axes[k] || isVertical);
              // 🔴 **已经开着的那一档不灰**（`off && !on`）：量不出来是「用了也白用」，
              //    不是「不许用」—— 灰掉一个亮着的主按钮就等于**没有出口**（只剩手动写数那一条路）。
              //    ⚠️ 这条兜底要留着：老文件里存着的那一位、以及哪一天又冒出别的量不出的型，都靠它。
              // ⚠️ `axes` 也吃 `autoSizeAxesOf` 的**那一刻**：`autoW` 一改就重算，不必另存一份。
              const dead = off && !on;
              return (
                <Button
                  key={mo.mode}
                  size="small"
                  type={on ? 'primary' : 'default'}
                  disabled={dead}
                  title={
                    off
                      ? isVertical
                          // 🔴 **竖排量不出内容尺寸**（第一百一十五轮）：量字那一层按**框宽**折行，
                          // 而竖排的容量是**框高**（两把轴对调）⇒ 量出来的数不对，宁可不给这一档。
                          // ⚠️ 「撑满剩余」**照旧可用**（它从框上算，与字怎么排无关）—— 竖排里
                          //    把「高」撑满一栏正是最常用的那一手，那一档一个字都没动。
                          ? t('icanvas.props.fitNoSizeVertical', { defaultValue: '竖排还量不出内容尺寸（量字那一层只认横排）' })
                          : el.pinned
                            // 钉住时那颗「适应内容」灰着，所以不能再说「只能用撑满剩余」——
                            // 那句话会指着一颗点不动的钮（第一百一十五轮）。
                            ? t('icanvas.props.fitNoSizePinned', { defaultValue: '这一型量不出内容尺寸' })
                            : t('icanvas.props.fitNoSize', { defaultValue: '这一型量不出内容尺寸，只能用「撑满剩余」' })
                      : on
                        ? t('icanvas.props.fitOff', { defaultValue: '再按一下取消（回到手工尺寸）' })
                        : undefined
                  }
                  onClick={() => setAuto(k, mo.mode)}
                >
                  {t(mo.key, { defaultValue: mo.fallback })}
                </Button>
              );
            })}
          </FormRow>
        ))}
        {/* 🔴 **「恢复比例」搬去了图片自己那张卡**（用户口径 2026-10-13 第一百一十六轮：
            「右侧面板优化：…外面只保留公共配置」）—— 它讲的是**这一件的内容**（原图长什么样），
            不是公共的框属性。落点见下面 `HAS_OWN_PROPS` 那一张卡里的 `el.kind === 'image'`。 */}
        {/* **旋转**（用户口径 2026-10-13：第一百零八轮「**让文字支持旋转**」＋「**图片也要支持旋转**」，
            第一百零九轮「**实施表格旋转**」）—— 这一行现在只认名册 `ROTATABLE_KINDS`
            （**文字 / 图片 / 表格**三件），加一族只改名册那一处。
            ⚠️ **只有能转的那几型出这一行**（照上面「恢复比例」那套先例，`el.kind === 'image'`）：
            选项组 / 公式 / 涂卡区那些**没有**这一位，摆一个改了不生效的框比不摆更糟。
            🔴 **清空 / 0 ＝ 删键**（`angle: n ? n : undefined`，即「清除用删空字段」那条）：
            0 度与「没这个键」在几何上是同一档（`elAngleOf` 都给 0）⇒ 存量 `.ick` **一个字节都不多**。
            ⚠️ **值不归一**（面板给什么存什么）：`-90` 与 `270` 转出来一样，但存哪一个就显示哪一个，
            免得面板上那个数自己跳。几何那一侧才归一（见 `lib/i-canvas-rotate.ts` 的 `elAngleOf`）。
            🔴 **它下面那句说明 2026-10-13 删掉了**（用户口径第一百一十五轮：「删除旋转下方的提示
            文案」）—— 与这一栏顶上那条「**不写说明**：能一眼看出来的就不写字」同一条纪律：
            转出来什么样，画布上当场就看得见，不必再用一句话把四个出口数一遍。
            ⚠️ 文案键 `icanvas.props.angleHint` 三个语言包**一起删**（不留死键）。 */}
        {ROTATABLE_KINDS.has(el.kind) ? (
          <FormRow label={t('icanvas.props.angle', { defaultValue: '旋转' })}>
            <InputNumber
              style={WIDE}
              size="small"
              min={-180}
              max={180}
              step={1}
              suffix="°"
              value={(el as ICanvasRotatableEl).angle ?? null}
              onChange={(v) => patch({ angle: v ? Number(v) : undefined } as never)}
            />
          </FormRow>
        ) : null}
        {/* **摆放**（用户口径 2026-10-13 第一百一十六轮：「把适应内容和撑满剩余和固定位置，
            旋转都放在一起…不要隐藏按钮，不能使用的改成不可用状态就行」；🔴 第一百一十九轮：
            「**固定位置改成摆放，做成一个和图片一样的开关：任意位置/随文档流**」）——
            它从「纵排」那张卡里**整段搬上来**：这一位讲的就是「这一件还跟不跟排版走」，与上面
            那两颗自动尺寸钮（「跟排版走 / 不跟」的另一面）本来就是一件事的两头。
            🔴 **第一百一十九轮从一颗 `FormSwitch` 换成两档 `Segmented`**：这一位本来就是**两档**
            （「任意位置」＝不排队 / 「随文档流」＝排队），不是「开 / 关」——开关那两种长相
            （亮着 / 灭着）会把「随文档流」读成「关掉了什么东西」；长相与隔壁「页眉排布」
            那颗（按栏 / 通栏）本来就是同一件事的两个说法。
            ⚠️ **模型一个字没改**：还是 `pinned` 那一位（`true` ⇒ 任意位置）。
            🔴 **写口改了**：切到「随文档流」**把这一格删掉**（`undefined` ⇒ `updateEl` 收到
            `undefined` 就删键，与隔壁「页眉排布」写 `span` 那条同一条）—— 老那颗开关写的是
            `false`，两者读起来一模一样（到处读的都是 `!!el.pinned`），盘上却白留一个键。
            🔴 **不画与灰着**（第一百一十六轮口径）：没开自动纵排的文件里从前**整张卡都不画**
            ⇒ 用户永远找不着这一位；现在**画出来、灰着**，并把理由挂在 `Tooltip` 上
            （灰着的控件收不到鼠标事件，所以话挂在包着它的那个 `span` 上，与 `FormSwitch` 同一条）。 */}
        <FormRow label={t('icanvas.flow.pin', { defaultValue: '摆放' })}>
          <Tooltip title={!m.setup.flow ? t('icanvas.flow.pinNoFlow', { defaultValue: '这一页没开自动纵排，所有的件本来就摆在任意位置' }) : undefined}>
            <span>
              <Segmented
                /* 独占一行 ⇒ 拉满整宽（同「页眉排布」那一颗） */
                block
                size="small"
                disabled={!m.setup.flow}
                value={el.pinned ? 'abs' : 'flow'}
                onChange={(v) => patch({ pinned: v === 'abs' ? true : undefined } as never)}
                options={[
                  { value: 'abs', label: t('icanvas.flow.placeAbs', { defaultValue: '任意位置' }) },
                  { value: 'flow', label: t('icanvas.flow.placeFlow', { defaultValue: '随文档流' }) },
                ]}
              />
            </span>
          </Tooltip>
        </FormRow>
        {/* 🔴 **「书写方向」搬进了就地编辑态**（用户口径 2026-10-13 第一百一十六轮：
            「文本专用的书写方向…放到编辑态里面去。外面只保留公共配置」）——
            落点在 `ICanvasTextBlocks` 的「排版」块里（那一块讲的就是**字**怎么排）。 */}
      </FormBlock>

      {/* **层级**：谁压在谁身上 —— 同一个位置上放了几个元素时（水印盖上去了、图片压住了字）
          只有这一处能改。此前模型里有 `z` 字段但**没有任何地方读它**，元素只能按插入顺序叠，
          晚加的盖住早加的、改不了（用户口径：「层级被压盖」）。
          四颗都带字：置顶/置底一步到位，上移/下移管微调；**当前层号挪到卡头右侧**当读数
          （从前它粘在标注里写成「层级 3」—— 那是个会变的**数**，与同一栏里卡头右边那颗胶囊同款，
          不该混进标注里）。
          **四颗各自 `FILL` 平分**（用户口径 2026-10-09：「一行如果多个元素也要撑满行」）：
          从前它们按自身宽排（四颗 48 + 三道 6 = 210），一行右边空出 140，右边缘是参差的）。
        🔴 **置顶/置底要在「兄弟」之间算**（`siblingsOf`），不是「同一页的所有件」：`z` 只在
        **容器内**参与排序（`byZ` 就是按层各自排的），容器里的件拿全页的 `z` 去比，算出来的数
        既超出它那一层、也跟着别的层乱动 —— 多级嵌套下「置顶」会把它顶到页面上层去。 */}
      <FormBlock
        title={t('icanvas.props.layer', { defaultValue: '层级' })}
        extra={<span className="pf-pill">{el.z ?? 0}</span>}
      >
        <RowWide>
          <Button style={FILL} size="small" onClick={() => patch({ z: (el.z ?? 0) + 1 } as never)}>
            {t('icanvas.props.layerUp', { defaultValue: '上移' })}
          </Button>
          <Button style={FILL} size="small" onClick={() => patch({ z: (el.z ?? 0) - 1 } as never)}>
            {t('icanvas.props.layerDown', { defaultValue: '下移' })}
          </Button>
          <Button
            style={FILL}
            size="small"
            onClick={() => patch({ z: Math.max(0, ...siblingsOf(m, el.id).map((e) => e.z ?? 0)) + 1 } as never)}
          >
            {t('icanvas.props.layerTop', { defaultValue: '置顶' })}
          </Button>
          <Button
            style={FILL}
            size="small"
            onClick={() => patch({ z: Math.min(0, ...siblingsOf(m, el.id).map((e) => e.z ?? 0)) - 1 } as never)}
          >
            {t('icanvas.props.layerBottom', { defaultValue: '置底' })}
          </Button>
        </RowWide>
      </FormBlock>

      {/* **纵排**（用户口径 2026-10-13 第一百零八轮：「把所有组件的固定位置开关放到单独卡片中」）——
          一个讲「不排队」、一个讲「排但横跨」，都是**自动纵排**说了算的事，与「谁压在谁身上」
          不是一件事，挤在同一张卡里才让人找不着。
          🔴 **「固定位置」2026-10-13 第一百一十六轮搬进了「尺寸」卡**（用户口径：「把适应内容和
          撑满剩余和固定位置，旋转都放在一起…不要隐藏按钮」）—— 那张卡常驻，所以这一位从此
          **一直看得见**（用不了时灰着，见那张卡里的 `hint`）；这张卡只剩「跨栏」。
          🔴 **两个条件一起当闸**（`flow` 且真的分栏）：只剩一颗开关 ⇒ 不这么收口的话，
          单栏文件里会摊出一张**只有标题的空卡片**（用户口径 2026-10-09「如果为空就不要显示小卡片」）。 */}
      {m.setup.flow && Number(m.setup.cols ?? 1) > 1 ? (
        <FormBlock title={t('icanvas.flow.card', { defaultValue: '纵排' })}>
          {/* **跨栏**（用户口径：「如果标题需要在多栏的时候也能居中怎么办」）：分栏时这一件横跨整个版心
              （标题、答题卡那种大表）—— 它仍然排队，只是落下之后**另起一段**：从它下面开始栏重新从第 1 栏排。
              ⚠️ 与「固定位置」互斥（一个是不排队、一个是排但横跨），钉住时这条收起来。 */}
          {!el.pinned ? (
            <FormSwitch
              label={t('icanvas.props.spanning', { defaultValue: '跨栏' })}
              checked={!!el.spanning}
              onChange={(v) => patch({ spanning: v } as never)}
            />
          ) : null}
        </FormBlock>
      ) : null}

      {/* 🔴 **「连通」卡整张搬进了 `ICanvasTextBlocks`**（用户口径 2026-10-13 第一百一十六轮：
          「文本专用的书写方向和连通放到编辑态里面去。外面只保留公共配置」）——
          从前的理由（「这一件连到哪儿」是**框**的事、选中态就该够得着）作废：它只住文字件，
          就是「这一型专用的」。落点见那个组件的「排版」块之后。 */}

      {/* **表格那几张卡**（行列 / 格内容 / 外框 / 内线）—— 住在自己那个文件里（它一张卡里
          要管一张小网格与选区的拖选，比本文件里任何一张卡都重）。
          ⚠️ 卡头**不叫「表格」**：表格那几件事没有一件叫这个名字（行列 / 格内容 / 外框 / 内线），
          与报表那一栏表格族的「数据 / 样式 / 筛选 / 下钻」同一条口径 —— 卡头说**这一卡管什么**。
          ⚠️ 所以 `HAS_OWN_PROPS` 里**没有 `table`**（那第三张卡是「本型自己的属性」，表格的
          在下面这几张里，一张都不剩给它）。 */}
      {el.kind === 'table' ? <ICanvasTablePanel edit={edit} el={el} /> : null}

      {/* **文字那四块**（对齐 / 文字样式 / 排版 / 动作）—— 见 `ICanvasTextBlocks` 的文件头。
          ⚠️ 这四块**全在就地编辑态**：没双击进框时这个组件**返回空**，右栏只剩上面两张「框」的卡。
          ⚠️ 所以 `HAS_OWN_PROPS` 里**没有 `text`**：这一型的「本型属性」全在下面那个组件里，
          第三张卡那一层分组对它不再需要（从前是一张卡里挤八件事）。 */}
      {el.kind === 'text' ? <ICanvasTextBlocks edit={edit} el={el as ICanvasTextEl} /> : null}

      {/* **形状那四块**（形状 / 填充与描边 / 框内文字 / 不透明度）—— 见 `ICanvasShapeBlocks`
          的文件头。与上面两型同一条口径：**本型属性多的，自己成组件、自己几张卡**。 */}
      {el.kind === 'shape' ? <ICanvasShapeBlocks edit={edit} el={el as ICanvasShapeEl} /> : null}

      {/* **本型自己的那几格**（文字的样式与对齐、选项组、填空、装订栏、水印…）**自己一张卡**。
          🔴 **没有就不画**（用户口径 2026-10-09：「如果为空就不要显示小卡片」）——
          表格这类没有本型属性的，从前会摊出一张**只有标题的空卡片**。
          ⚠️ 清单（`HAS_OWN_PROPS`）要与下面那些 `el.kind === …` 一一对应：加了新的一型忘了补，
          那一张卡就不出现（属性照样在，只是少一层分组 —— 不报错，靠这条注释提醒）。 */}
      {HAS_OWN_PROPS.has(el.kind) ? (
        <FormBlock title={kindName}>

        {/* 🔴 **文字这一型的属性整段搬去了 `ICanvasTextBlocks`**（用户口径 2026-10-10：
            「文本配置里面的文本面板整体删除掉，然后右侧全换成 tiptap 的编辑工具，画布中只保留
            点开公式编辑的小窗，其余全部移到配置项中，要不同元素不同块区分」）——
            从前这里是一张「文字」卡：插入公式（弹窗）、拆分、样式、对齐、行距/字距全挤在
            一起；现在按**元素型 → 用途**分成四块（对齐 / 文字样式 / 排版 / 动作），
            见那个组件的文件头。这一张卡因此**不再有 `text`**（见下面 `HAS_OWN_PROPS`）。 */}

        {/* **恢复比例**（用户口径 2026-10-12 第一百零五轮：「图片添加一个恢复比例功能，
            这样拖变形了可以一键纠正」；🔴 **第一百一十六轮从「尺寸」卡搬到这里** —— 用户口径：
            「把适应内容和撑满剩余和固定位置，旋转都放在一起…外面只保留公共配置」）——
            **只有图片有这一行**：它讲的其实是**这一件的内容**（原图长什么样），不是公共的框属性，
            别的型也没有「原图比例」这回事。
            ⚠️ 它**不是** `RowWide` 里的一格，也**不给行首那个 12 宽的字母**：同一张卡里别的行是
            **档位 / 取值**，这一颗是**动作**（按一下就完事，没有「关」这一档）—— 摆成同一副长相
            会让人以为它也是一档，再按一下想取消掉它。
            `block` 让它与块里别的行**同宽收口**（块身的 `gap` 已经隔开，这里不另写 margin）。
            ⚠️ 按钮**一直可点**（不像「适应内容」那样灰着）：量不量得出原图尺寸要**解过图**才知道，
            那是异步的 —— 灰着只能靠猜，猜错就是「好好的图点不动」。量不出来按下去会说一句。 */}
        {el.kind === 'image' ? (
          <>
            <Button
              block
              size="small"
              title={t('icanvas.props.ratioHint', { defaultValue: '按原图比例把这个框纠回正确的形状（只会缩、不会长）' })}
              onClick={() => void restoreRatio()}
            >
              {t('icanvas.props.ratio', { defaultValue: '恢复比例' })}
            </Button>
            {/* **图片适应版心**（2026-10-18）：识别出来的插图常按原图像素给，宽过纸面。
                只缩不放、保持比例；与「恢复比例」是两件事（那颗纠形状，这颗收宽度）。
                格子里的图不出这一颗：它们的坐标相对那一格，按页面版心缩会缩错。 */}
            {m.elements.some((top) => top.id === el.id) ? (
              <Button
                block
                size="small"
                title={t('icanvas.imgFitHint', { defaultValue: '超出版心的图片按比例缩小；小图不动' })}
                onClick={doFitImages}
              >
                {t('icanvas.imgFit', { defaultValue: '适应版心' })}
              </Button>
            ) : null}
          </>
        ) : null}

        {/* 公式：TeX 原文（单独一件 ⇒ 吃满整宽，与上面那块 `TextArea` 同款） */}
        {el.kind === 'formula' ? (
          <>
            <Input.TextArea
              rows={2}
              value={(el as { tex: string }).tex}
              onChange={(e) => patch({ tex: e.target.value } as never)}
              placeholder={t('icanvas.props.formula.texPlaceholder', { defaultValue: 'LaTeX，如 \\frac{a}{b}' })}
            />
            <FormRow label={t('icanvas.props.formula.number', { defaultValue: '编号' })}>
              <Input
                size="small"
                placeholder={t('icanvas.props.formula.numberPlaceholder', { defaultValue: '如 1' })}
                value={(el as { number?: string }).number ?? ''}
                onChange={(e) => patch({ number: e.target.value.trim() || undefined } as never)}
              />
            </FormRow>
            <Button
              size="small"
              block
              style={{ marginTop: 8 }}
              onClick={() => {
                const next = alignFormulaAtEquals((el as { tex: string }).tex);
                if (!next) {
                  message.info(
                    t('icanvas.props.formula.alignNone', {
                      defaultValue: '需要至少两行、且行内有裸等号（已经是 aligned 的不重复套）',
                    }),
                  );
                  return;
                }
                patch({ tex: next } as never);
              }}
            >
              {t('icanvas.props.formula.alignEquals', { defaultValue: '按等号对齐' })}
            </Button>
          </>
        ) : null}

        {/* 线条：粗细 / 虚实 */}
        {el.kind === 'rule' ? (
          <>
            <FormRow label={t('icanvas.props.weight', { defaultValue: '粗细' })}>
              <InputNumber size="small" min={1} max={12} value={(el as { weight: number }).weight} onChange={(v) => patch({ weight: v ?? 1 } as never)} />
            </FormRow>
            <FormSwitch
              label={t('icanvas.props.dashed', { defaultValue: '虚线' })}
              checked={!!(el as { dashed?: boolean }).dashed}
              onChange={(v) => patch({ dashed: v } as never)}
            />
          </>
        ) : null}

        {/* **格线**（2026-10-08 补）：田字格/米字格/方格/四线三格/横线/坐标格 —— 幼儿园到高中都在用。
            ⚠️ 这面板里**没有「格子多大」这一格**：边长由**框**与行列数推（`w/cols`、`h/rows`），
            拖框就是缩格子 —— 存一份尺寸就有两个真相源，迟早分家。 */}
        {el.kind === 'grid' ? (
          <>
            {/* 格线种类：单独一件、没标注（六种格子的名字自己说得清）⇒ 吃满整宽 */}
            <FormRow>
              <Select
                size="small"
                value={(el as ICanvasGridEl).variant}
                onChange={(v) => patch({ variant: v } as never)}
                options={[
                  { value: 'tian', label: t('icanvas.props.grid.tian', { defaultValue: '田字格' }) },
                  { value: 'mi', label: t('icanvas.props.grid.mi', { defaultValue: '米字格' }) },
                  { value: 'square', label: t('icanvas.props.grid.square', { defaultValue: '方格' }) },
                  { value: 'fourline', label: t('icanvas.props.grid.fourline', { defaultValue: '四线三格（英语/拼音）' }) },
                  { value: 'ruled', label: t('icanvas.props.grid.ruled', { defaultValue: '横线（作答区）' }) },
                  { value: 'axis', label: t('icanvas.props.grid.axis', { defaultValue: '坐标格' }) },
                ]}
              />
            </FormRow>
            {/* 行列是一对 ⇒ 一行两件、**各自 `FILL` 平分**（从前是「两个 `FormRow` 塞进一只 flex」：
                那样两格的**宽相等**是碰巧的，标注长短一变就错位） */}
            <RowWide>
              <div style={FILL}>
                <Field label={t('icanvas.props.grid.cols', { defaultValue: '列数' })}>
                  <InputNumber style={WIDE}
                    size="small"
                    min={1}
                    max={60}
                    value={(el as ICanvasGridEl).cols}
                    onChange={(v) => patch({ cols: v ?? 1 } as never)}
                  />
                </Field>
              </div>
              <div style={FILL}>
                <Field label={t('icanvas.props.grid.rows', { defaultValue: '行数' })}>
                  <InputNumber style={WIDE}
                    size="small"
                    min={1}
                    max={60}
                    value={(el as ICanvasGridEl).rows}
                    onChange={(v) => patch({ rows: v ?? 1 } as never)}
                  />
                </Field>
              </div>
            </RowWide>
            <FormRow label={t('icanvas.props.weight', { defaultValue: '粗细' })}>
              <InputNumber
                size="small"
                min={1}
                max={6}
                value={(el as ICanvasGridEl).weight ?? 1}
                onChange={(v) => patch({ weight: v ?? 1 } as never)}
              />
            </FormRow>
          </>
        ) : null}

        {/* **涂卡区**（2026-10-08 补）：机读答题卡的选择题涂点 / 考号涂点 */}
        {el.kind === 'bubbles' ? (
          <>
            {/* 涂卡区两种（选择题涂点 / 考号涂点）：独占一行 ⇒ 拉满整宽（与「栏数」那一条同款） */}
            <FormRow>
              <Segmented
                block
                /* 预览态只读：antd 的 componentDisabled 管不到 Segmented（它不消费那个 context，
                   Switch 会、它不会，实测）⇒ 一颗一颗显式关 */
                disabled={edit.mode !== 'edit'}
                size="small"
                value={(el as ICanvasBubblesEl).variant}
                onChange={(v) => patch({ variant: v } as never)}
                options={[
                  { value: 'letters', label: t('icanvas.props.bubbles.letters', { defaultValue: '选择题涂点' }) },
                  { value: 'digits', label: t('icanvas.props.bubbles.digits', { defaultValue: '考号涂点' }) },
                ]}
              />
            </FormRow>
            {(el as ICanvasBubblesEl).variant === 'letters' ? (
              <>
                {/* 题号区间是一对 ⇒ 一行两件、各自 `FILL` 平分（从前是「两个 `FormRow` 塞进一只 flex」） */}
                <RowWide>
                  <div style={FILL}>
                    <Field label={t('icanvas.props.bubbles.from', { defaultValue: '从第' })}>
                      <InputNumber style={WIDE} size="small" min={1} value={(el as ICanvasBubblesEl).from ?? 1} onChange={(v) => patch({ from: v ?? 1 } as never)} />
                    </Field>
                  </div>
                  <div style={FILL}>
                    <Field label={t('icanvas.props.bubbles.to', { defaultValue: '到' })}>
                      <InputNumber style={WIDE} size="small" min={1} value={(el as ICanvasBubblesEl).to ?? 20} onChange={(v) => patch({ to: v ?? 20 } as never)} />
                    </Field>
                  </div>
                </RowWide>
                <FormRow label={t('icanvas.props.bubbles.count', { defaultValue: '每题选项' })}>
                  <InputNumber size="small" min={2} max={8} value={(el as ICanvasBubblesEl).count ?? 4} onChange={(v) => patch({ count: v ?? 4 } as never)} />
                </FormRow>
              </>
            ) : (
              <FormRow label={t('icanvas.props.bubbles.digits', { defaultValue: '考号位数' })}>
                <InputNumber size="small" min={1} max={20} value={(el as ICanvasBubblesEl).to ?? 9} onChange={(v) => patch({ to: v ?? 9 } as never)} />
              </FormRow>
            )}
            <FormRow label={t('icanvas.props.bubbles.perColumn', { defaultValue: '每列几题' })}>
              <InputNumber size="small" min={1} max={40} value={(el as ICanvasBubblesEl).perColumn ?? 5} onChange={(v) => patch({ perColumn: v ?? 5 } as never)} />
            </FormRow>
            <FormRow label={t('icanvas.props.bubbles.shape', { defaultValue: '涂点形状' })}>
              <Segmented
                /* 独占一行 ⇒ 拉满整宽（见「栏数」那一条） */
                block
                /* 预览态只读：antd 的 componentDisabled 管不到 Segmented（它不消费那个 context，
                   Switch 会、它不会，实测）⇒ 一颗一颗显式关 */
                disabled={edit.mode !== 'edit'}
                size="small"
                value={(el as ICanvasBubblesEl).shape ?? 'box'}
                onChange={(v) => patch({ shape: v } as never)}
                options={[
                  { value: 'box', label: t('icanvas.props.bubbles.box', { defaultValue: '方块' }) },
                  { value: 'circle', label: t('icanvas.props.bubbles.circle', { defaultValue: '圆圈' }) },
                ]}
              />
            </FormRow>
            {(el as ICanvasBubblesEl).variant === 'letters' ? (
              <FormSwitch
                label={t('icanvas.props.bubbles.showNumbers', { defaultValue: '画题号' })}
                checked={(el as ICanvasBubblesEl).showNumbers !== false}
                onChange={(v) => patch({ showNumbers: v } as never)}
              />
            ) : null}
          </>
        ) : null}

        {/* 选项组：横竖排 + 括号 + 选项文字 */}
        {el.kind === 'choice' ? (
          <>
            {/* 横竖排 + 括号形状：一对，一行两件 ⇒ **各自 `FILL` 平分**（两件都是短枚举、
                 项数也一样，平分之后两排读起来齐） */}
            <RowWide>
              <Segmented
                style={FILL}
                /* 预览态只读：antd 的 componentDisabled 管不到 Segmented（它不消费那个 context，
                   Switch 会、它不会，实测）⇒ 一颗一颗显式关 */
                disabled={edit.mode !== 'edit'}
                size="small"
                value={(el as { layout: string }).layout}
                onChange={(v) => patch({ layout: v } as never)}
                options={[
                  { value: 'row', label: t('icanvas.props.row', { defaultValue: '横排' }) },
                  { value: 'column', label: t('icanvas.props.column', { defaultValue: '竖排' }) },
                ]}
              />
              <Segmented
                style={FILL}
                /* 预览态只读：见上 */
                disabled={edit.mode !== 'edit'}
                size="small"
                value={(el as { bracket?: string }).bracket ?? 'paren'}
                onChange={(v) => patch({ bracket: v } as never)}
                options={[
                  { value: 'paren', label: '（ ）' },
                  { value: 'square', label: '[ ]' },
                ]}
              />
            </RowWide>
            {/* 每个选项一格**独立输入框**（`addonBefore` 就是它的字母）：一条一条叠着，
                间距归块身（`gap: 8`）—— 从前每格自带 `marginBottom: 4`。 */}
            {((el as { items: { key: string; text: string }[] }).items).map((it, i) => (
              <Input
                key={it.key}
                size="small"
                addonBefore={it.key}
                value={it.text}
                onChange={(e) => {
                  const items = [...(el as { items: { key: string; text: string }[] }).items];
                  items[i] = { ...it, text: e.target.value };
                  patch({ items } as never);
                }}
              />
            ))}
          </>
        ) : null}

        {/* 填空：样式 + 长度 */}
        {el.kind === 'fill' ? (
          <>
            <FormRow label={t('icanvas.props.style', { defaultValue: '样式' })}>
              <Segmented
                /* 独占一行 ⇒ 拉满整宽（见「栏数」那一条） */
                block
                /* 预览态只读：antd 的 componentDisabled 管不到 Segmented（它不消费那个 context，
                   Switch 会、它不会，实测）⇒ 一颗一颗显式关 */
                disabled={edit.mode !== 'edit'}
                size="small"
                value={(el as { style: string }).style}
                onChange={(v) => patch({ style: v } as never)}
                options={[
                  { value: 'underline', label: t('icanvas.props.underline', { defaultValue: '横线' }) },
                  { value: 'paren', label: t('icanvas.props.paren', { defaultValue: '括号' }) },
                  { value: 'blank', label: t('icanvas.props.blank', { defaultValue: '空框' }) },
                ]}
              />
            </FormRow>
            <FormRow label={t('icanvas.props.length', { defaultValue: '长度' })}>
              <InputNumber size="small" min={8} max={600} value={(el as { span: number }).span} onChange={(v) => patch({ span: v ?? 96 } as never)} />
            </FormRow>
            <FormRow label={t('icanvas.props.leader', { defaultValue: '引导线' })}>
              <Select
                size="small"
                style={WIDE}
                value={(el as { leader?: string }).leader ?? 'solid'}
                onChange={(v) => patch({ leader: v === 'solid' ? undefined : v } as never)}
                options={[
                  { value: 'solid', label: t('icanvas.props.leaderSolid', { defaultValue: '实线' }) },
                  { value: 'dot', label: t('icanvas.props.leaderDot', { defaultValue: '点线' }) },
                  { value: 'dash', label: t('icanvas.props.leaderDash', { defaultValue: '虚线' }) },
                ]}
              />
            </FormRow>
          </>
        ) : null}

        {/* 装订栏：竖排的字 + 虚线（密封线）+ 剪刀位 */}
        {el.kind === 'binding' ? (
          <>
            {/* 竖排的字：单独一件、没标注（框里印着的那行字自己就是名字）⇒ 吃满整宽。
                与下面那颗开关的间距归块身（`gap: 8`）—— 从前这里自带 `marginTop: 8`。 */}
            <Input
              size="small"
              value={(el as { text: string }).text}
              onChange={(e) => patch({ text: e.target.value } as never)}
            />
            <FormSwitch
              label={t('icanvas.props.sealLine', { defaultValue: '密封线' })}
              checked={!!(el as { dashed?: boolean }).dashed}
              onChange={(v) => patch({ dashed: v } as never)}
            />
            <FormSwitch
              label={t('icanvas.props.scissors', { defaultValue: '剪刀位' })}
              checked={!!(el as { scissors?: boolean }).scissors}
              onChange={(v) => patch({ scissors: v } as never)}
            />
          </>
        ) : null}

        {/* 页码：三种写法（数字不进模型，渲染那一刻才填） */}
        {el.kind === 'pagenum' ? (
          <>
            <FormRow label={t('icanvas.props.pagenum.format', { defaultValue: '写法' })}>
              <Select
                size="small"
                value={(el as { format: string }).format}
                onChange={(v) => patch({ format: v } as never)}
                options={[
                  { value: 'n-of-m', label: t('icanvas.props.pagenum.nOfM', { defaultValue: '第 N 页 / 共 M 页' }) },
                  { value: 'n', label: t('icanvas.props.pagenum.n', { defaultValue: 'N' }) },
                  { value: 'dash', label: t('icanvas.props.pagenum.dash', { defaultValue: '- N -' }) },
                ]}
              />
            </FormRow>
            <FormRow label={t('icanvas.props.align', { defaultValue: '对齐' })}>
              <Segmented
                /* 独占一行 ⇒ 拉满整宽（见「栏数」那一条） */
                block
                /* 预览态只读：antd 的 componentDisabled 管不到 Segmented（它不消费那个 context，
                   Switch 会、它不会，实测）⇒ 一颗一颗显式关 */
                disabled={edit.mode !== 'edit'}
                size="small"
                value={(el as { align?: string }).align ?? 'center'}
                onChange={(v) => patch({ align: v } as never)}
                options={[
                  { value: 'left', label: t('icanvas.props.alignLeft', { defaultValue: '左' }) },
                  { value: 'center', label: t('icanvas.props.alignCenter', { defaultValue: '中' }) },
                  { value: 'right', label: t('icanvas.props.alignRight', { defaultValue: '右' }) },
                ]}
              />
            </FormRow>
          </>
        ) : null}

        {/* 水印：字 + 角度 + 浓淡 + 字号（四件都独占一行、各自吃满整宽） */}
        {el.kind === 'watermark' ? (
          <>
            <FormRow label={t('icanvas.props.watermark.text', { defaultValue: '水印字' })}>
              <Input
                size="small"
                value={(el as { text: string }).text}
                onChange={(e) => patch({ text: e.target.value } as never)}
              />
            </FormRow>
            <FormRow label={t('icanvas.props.watermark.angle', { defaultValue: '角度' })}>
              <InputNumber size="small" min={-90} max={90} value={(el as { angle?: number }).angle ?? -30} onChange={(v) => patch({ angle: v ?? -30 } as never)} />
            </FormRow>
            <FormRow label={t('icanvas.props.watermark.opacity', { defaultValue: '浓淡' })}>
              <InputNumber size="small" min={0.03} max={0.6} step={0.03} value={(el as { opacity?: number }).opacity ?? 0.12} onChange={(v) => patch({ opacity: v ?? 0.12 } as never)} />
            </FormRow>
            <FormRow label={t('icanvas.props.watermark.size', { defaultValue: '字号' })}>
              <InputNumber size="small" min={12} max={200} value={(el as { size?: number }).size ?? 48} onChange={(v) => patch({ size: v ?? 48 } as never)} />
            </FormRow>
          </>
        ) : null}

        </FormBlock>
      ) : null}

      {/* **多选时的动作**钉在右栏底部（用户口径 2026-10-18：「只有其它的几个固定到底部」）——
          `FixedActionsBar` 只负责定位，按钮样式原样。
          ⚠️ **「删除这个元素」不在固定条里**（用户口径同日：「删除这个元素按钮不要固定」）：
          它留在下面、跟着内容滚。 */}
      {edit.selected.length > 1 ? (
        <FixedActionsBar>
          {/* **批量对齐**（用户口径 2026-10-18：「包括各种对齐等等」）：文字铺满 + 字对齐，
              图片/表格只挪框。三颗是当前场景的主操作，其余动作收进「更多」。 */}
          {(['left', 'center', 'right'] as const).map((a) => (
            <Button
              key={a}
              type="primary"
              size="small"
              block
              title={t('icanvas.alignSel.hint', { defaultValue: '按版心对齐选中的件；文字同时铺满宽度，图片/表格只挪位置' })}
              onClick={() => doAlignSelection(a)}
            >
              {a === 'left'
                ? t('icanvas.alignSel.left', { defaultValue: '左对齐' })
                : a === 'center'
                  ? t('icanvas.alignSel.center', { defaultValue: '居中' })
                  : t('icanvas.alignSel.right', { defaultValue: '右对齐' })}
            </Button>
          ))}
          <MoreActions count={7 + (allTables ? 6 : canSelectionTable ? 2 : allFills ? 1 : allImages ? 1 : 0)}>
            <MoreSection label={t('icanvas.actions.spacingPage', { defaultValue: '间距与分页' })}>
              <Button type="primary" size="small" block onClick={() => doDistribute('x')}>
                {t('icanvas.alignSel.distributeX', { defaultValue: '横向等间距' })}
              </Button>
              <Button type="primary" size="small" block onClick={() => doDistribute('y')}>
                {t('icanvas.alignSel.distributeY', { defaultValue: '竖向等间距' })}
              </Button>
              <Button type="primary" size="small" block onClick={() => doKeepTogether(true)}>
                {t('icanvas.alignSel.keep', { defaultValue: '保持同页' })}
              </Button>
              <Button type="primary" size="small" block onClick={() => doKeepTogether(false)}>
                {t('icanvas.alignSel.keepOff', { defaultValue: '取消同页' })}
              </Button>
            </MoreSection>
            {canSelectionTable || allFills || allImages || allTables ? (
              <MoreSection label={t('icanvas.actions.tableContent', { defaultValue: '表格与内容' })}>
                {canSelectionTable ? (
                  <>
                    <Button type="primary" size="small" block onClick={() => doSelectionTable('row')}>
                      {t('icanvas.alignSel.tableRow', { defaultValue: '转为横向表格' })}
                    </Button>
                    <Button type="primary" size="small" block onClick={() => doSelectionTable('column')}>
                      {t('icanvas.alignSel.tableColumn', { defaultValue: '转为竖向表格' })}
                    </Button>
                  </>
                ) : null}
                {allFills ? (
                  <Button type="primary" size="small" block onClick={doFillLength}>
                    {t('icanvas.alignSel.fillLength', { defaultValue: '填空线等长' })}
                  </Button>
                ) : null}
                {allImages ? (
                  <Button
                    type="primary"
                    size="small"
                    block
                    title={t('icanvas.imgFitHint', { defaultValue: '超出版心的图片按比例缩小；小图不动' })}
                    onClick={doFitImages}
                  >
                    {t('icanvas.imgFit', { defaultValue: '图片适应版心' })}
                  </Button>
                ) : null}
                {allTables ? (
                  <>
                    <Button type="primary" size="small" block onClick={() => doTableStyle('borderOn')}>
                      {t('icanvas.props.table.borderOn', { defaultValue: '加框线' })}
                    </Button>
                    <Button type="primary" size="small" block onClick={() => doTableStyle('borderOff')}>
                      {t('icanvas.props.table.borderOff', { defaultValue: '去框线' })}
                    </Button>
                    <Button type="primary" size="small" block onClick={() => doTableStyle('centerCells')}>
                      {t('icanvas.props.table.centerCells', { defaultValue: '格内居中' })}
                    </Button>
                    <Button type="primary" size="small" block onClick={() => doTableAlign('equalCols')}>
                      {t('icanvas.props.table.equalCols', { defaultValue: '列宽均分' })}
                    </Button>
                    <Button type="primary" size="small" block onClick={() => doTableAlign('headerCenter')}>
                      {t('icanvas.props.table.headerCenter', { defaultValue: '表头居中' })}
                    </Button>
                    <Button type="primary" size="small" block onClick={() => doTableAlign('numericRight')}>
                      {t('icanvas.props.table.numericRight', { defaultValue: '数字列右对齐' })}
                    </Button>
                  </>
                ) : null}
              </MoreSection>
            ) : null}
            <MoreSection label={t('icanvas.actions.arrangeMerge', { defaultValue: '排列与合并' })}>
              <Button
                type="primary"
                size="small"
                block
                title={t('icanvas.arrange.hint', { defaultValue: '横向均分宽度，竖向逐个换行并两端撑满；图片尺寸保持不变' })}
                onClick={() => edit.edit(arrangeSelection(m, edit.selected, 'row'))}
              >
                {t('icanvas.arrange.row', { defaultValue: '横向排列' })}
              </Button>
              <Button
                type="primary"
                size="small"
                block
                title={t('icanvas.arrange.hint', { defaultValue: '横向均分宽度，竖向逐个换行并两端撑满；图片尺寸保持不变' })}
                onClick={() => edit.edit(arrangeSelection(m, edit.selected, 'column'))}
              >
                {t('icanvas.arrange.column', { defaultValue: '竖向排列' })}
              </Button>
              <Button type="primary" size="small" block onClick={doMerge}>
                {t('icanvas.merge.action', { defaultValue: '合并这 {{n}} 个框', n: edit.selected.length })}
              </Button>
            </MoreSection>
          </MoreActions>
        </FixedActionsBar>
      ) : null}

      {/* **文字空行 / 合并断行 / 选项缩进**那一整条固定底栏 2026-10-19 搬进了
          `ICanvasTextBlocks`（它们都是**单条文字**的动作）—— 见那个组件末尾。
          留在这里会与它同时挂两条 `FixedActionsBar`，两条都按同一个卡片底边定位 ⇒ 互相盖住。 */}

      {/* **表格方向**（用户口径 2026-10-18：「选中表格：水平转为垂直/垂直转为水平」）：
          单选一张表时出现；与上面那些动作同一条固定底栏、同一套主色，一行一个。 */}
      {edit.selected.length === 1 && el.kind === 'table' ? (
        <FixedActionsBar>
          <Button
            type="primary"
            size="small"
            block
            onClick={() => {
              setTableIndentDraft(TABLE_INDENT_DEFAULT);
              setTableIndentOpen(true);
            }}
          >
            {t('icanvas.props.table.indent', { defaultValue: '统一缩进' })}
          </Button>
          {/* **打散表格**（2026-10-19）：删表框，格里的内容按原位置留在页面上。 */}
          <Button type="primary" size="small" block onClick={doExplodeTable}>
            {t('icanvas.props.table.explode', { defaultValue: '打散表格' })}
          </Button>
          <MoreActions count={4}>
            <MoreSection label={t('icanvas.actions.table', { defaultValue: '表格' })}>
              <Button
                type="primary"
                size="small"
                block
                title={t('icanvas.props.table.orient.verticalHint', { defaultValue: '把所有格子按阅读序铺成一列' })}
                onClick={() => doOrientTable('vertical')}
              >
                {t('icanvas.props.table.orient.toVertical', { defaultValue: '横向转竖向' })}
              </Button>
              <Button
                type="primary"
                size="small"
                block
                title={t('icanvas.props.table.orient.horizontalHint', { defaultValue: '把所有格子按阅读序铺成一行' })}
                onClick={() => doOrientTable('horizontal')}
              >
                {t('icanvas.props.table.orient.toHorizontal', { defaultValue: '竖向转横向' })}
              </Button>
              {/* **框线 / 格内容居中**（2026-10-18）：只作用于这一张表 —— 选项表本来就不该有框线，
                  所以不做「全部表格」的一刀切。 */}
              <Button
                type="primary"
                size="small"
                block
                onClick={() => doTableStyle((el as { border?: unknown }).border ? 'borderOff' : 'borderOn')}
              >
                {(el as { border?: unknown }).border
                  ? t('icanvas.props.table.borderOff', { defaultValue: '去框线' })
                  : t('icanvas.props.table.borderOn', { defaultValue: '加框线' })}
              </Button>
              <Button type="primary" size="small" block onClick={() => doTableStyle('centerCells')}>
                {t('icanvas.props.table.centerCells', { defaultValue: '格内居中' })}
              </Button>
            </MoreSection>
          </MoreActions>
        </FixedActionsBar>
      ) : null}

      {/* 删除这一件在**卡片外面**（它是「这一整块都别要了」那个动作，与块里那些设置不是一回事）。
          与卡片之间那 12 是**块与块之间那一档**（`ReportPanelKit` 的 `GAP.block`）—— 手写的 10
          是旧刻度里的一个数，两栏并排就看得出不一样。
          🔴 **它不参与固定**（用户口径 2026-10-18：「删除这个元素按钮不要固定」）：跟着内容滚。 */}
      <Button size="small" danger block style={{ marginTop: 12 }} onClick={() => { edit.edit(removeEl(m, el.id)); edit.select([]); }}>
        {t('icanvas.props.remove', { defaultValue: '删除这个元素' })}
      </Button>

      {/* **表格统一缩进**：与文字那扇窗共用同一套方式 / 数量控件。 */}
      <Modal
        open={tableIndentOpen}
        width={460}
        zIndex={1000001}
        title={t('icanvas.props.table.indentTitle', { defaultValue: '统一缩进' })}
        onCancel={() => setTableIndentOpen(false)}
        onOk={doTableIndent}
        okText={t('icanvas.options.indentOk', { defaultValue: '确认' })}
        cancelText={t('icanvas.options.indentCancel', { defaultValue: '取消' })}
        destroyOnHidden
      >
        <IndentSettingsFields draft={tableIndentDraft} onDraft={setTableIndentDraft} />
      </Modal>
    </div>
  );
}
