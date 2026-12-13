/** 画布上「文字」元素的**就地富文本编辑器**（TipTap）。
 *
 *  ## 为什么换成库
 *
 *  以前这一格是**两条路**：纯文字走 `textarea`，带公式时改走自己拼的 `contenteditable` +
 *  原子 chip（见 git 历史里的 `i-canvas-inline-edit.ts`）。那条路的代价是：**没有富文本**
 *  —— 一整块文字只有一个字号、一个样式，想让其中两个字加粗做不到。
 *  用户口径：「ick 中把文字组件换成富文本」，并定下「直接使用 tiptap」。
 *
 *  自己拿 `contenteditable` + `execCommand` 去拼富文本，光「光标 / 选区 / 输入法 / composition」
 *  这三样就够踩一个月，而那些**只在真机上才炸**。TipTap 把这些包好了，而且它是 **headless** 的：
 *  不带自己的样式，进出的就是 HTML —— 正好接住 `i-canvas-rich.ts` 那层白名单清洗。
 *  同一份写法在页眉页脚那一格（`HFRichField.tsx`）已经跑了一年多，不是新开的路。
 *
 *  ## 三条定死的事
 *
 *  1. **进出都是「模型形」**（`<b>` 是结构、字面量的 `<` 是字面量、`$..$` 是公式源码）——
 *     由 `sourceToRich` / `richToSource` 转（住在 `lib/i-canvas-rich.ts`，那一对是模型契约）。
 *     编辑器看到的是渲染形（公式是排好的 chip），模型里存的永远是模型形。
 *  2. **公式是原子节点**（`IceFormula`）：`atom: true` ⇒ 光标进不去、退格一下整个删掉，
 *     与画布上「一个 chip 就是一整块」的手感一致；`data-tex` 带着原始 LaTeX，
 *     回读时**不必**把 MathML 反推成 LaTeX（那是不可逆的）。
 *     **点一下 chip 就能改它的 LaTeX**（见 `pickChip`）：同一个浮层，插与改共用。
 *  3. **不跟着外部值重写**：受控重写会把光标顶掉（与画布那套就地改字同一个坑）⇒
 *     只有「外部值与编辑器里那份**不一样**」时才 `setContent`。
 *
 *  ## 工具整排搬去了右栏（用户口径 2026-10-10）
 *
 *  「文本配置里面的文本面板整体删除掉，然后右侧全换成 tiptap 的编辑工具，画布中只保留点开
 *  公式编辑的小窗，其余全部移到配置项中，要不同元素不同块区分」——
 *  从前那排 B/I/U/S、颜色、插入公式**画在这一层里**（`.ice-rf-tools`），连颜色盘都是
 *  **自己画的、住在这一层里面**的：这一格是就地编辑框，焦点一离开就得收起，
 *  而 antd 的菜单挂在 `body` 的 portal 里，点它必然先失焦 ⇒ 编辑框当场被收掉、菜单也点不着。
 *
 *  现在工具住在**右栏**（`ICanvasEditSections` 里按元素型分的那几块），状态与命令走
 *  `lib/i-canvas-rich-tools.ts` 那根线 —— 这一层里只留**公式小窗**（`.ice-rf-tex`）：
 *  它得贴着正在改的那一段字，搬去右栏就没法用了。
 *
 *  🔴 焦点那条规矩跟着改了：「焦点离开这一层就收起」从前是对的（工具住层内），
 *  现在点右栏的分段器 / 输入框**必须不算离开** —— 否则「在右栏调一下行距」就把编辑框收了。
 *  见下面那三个例外。
 *
 *  ## 只开白名单里那几样
 *
 *  `StarterKit` 的缺省是「一整套文档编辑器」：`#` 变标题、`- ` 变列表、`> ` 变引文……
 *  这些**在画布的一个文字框里全是灾难**（多出来的块级结构会被 `richToSource` 拍平成一团）。
 *  所以除了 `document / paragraph / text / bold / italic / strike / hardBreak / undoRedo`
 *  之外一律关掉，行内格式只要白名单里那几种（见 `RICH_TAGS`）。
 *
 *  ⚠️ **公式小窗仍然自己画、仍然住在这一层里面**（同一条理由：它里面那个输入框要拿焦点，
 *  一旦挂进 `body` 的 portal，编辑器就先失焦、小窗跟着被收掉）。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { Extension, Mark, Node, getStyleProperty, mergeAttributes } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import { BackgroundColor, TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import { Button, Input } from 'antd';
import { useTranslation } from 'react-i18next';
import { mathHtml } from '../lib/ocr-html';
import { mountRich, unmountRich } from '../lib/i-canvas-rich-tools';
import { CHIP_CLASS, EMPH_SIDE, editorDocOf, isEmphShape, richToSource } from '../lib/i-canvas-rich';
import type { ICanvasFlowAlign } from '../lib/i-canvas-geometry';
import { indentFlowOf, type ICanvasAlign } from '../lib/i-canvas-model';

/** 换行符写在变量里 —— 字面量里的反斜杠在这几个模块之间来回传时最容易走样 */
const NL = String.fromCharCode(10);

/** 行内公式：**原子**节点。渲染出来就是画布上那个 chip（同一份 MathML）。
 *
 *  ⚠️ `renderHTML` 与 `addNodeView` 是**两件事**，两件都要写：
 *  · `addNodeView` 管**屏幕上**长什么样（排好的公式）；
 *  · `renderHTML` 管**序列化**（`getHTML()` 交给 `richToSource` 的那一份，在 node view 里
 *    根本走不到）—— 少写它的话，`data-tex` 压根不进序列化结果，回读时公式**静默消失**。
 */
const IceFormula = Node.create({
  name: 'iceFormula',
  inline: true,
  group: 'inline',
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      tex: {
        default: '',
        parseHTML: (el: HTMLElement) => el.getAttribute('data-tex') ?? '',
        renderHTML: (attrs: Record<string, unknown>) => ({ 'data-tex': String(attrs.tex ?? '') }),
      },
    };
  },
  parseHTML() {
    // 只认「带 data-tex 的 span」——`richToSource` 那边也是按这一条认人
    return [{ tag: 'span[data-tex]' }];
  },
  renderHTML({ HTMLAttributes }) {
    // 🔴 **末尾那个 0（内容洞）绝不能写**：这个节点没有 content（叶子），ProseMirror 的
    //    `DOMSerializer` 见到「叶子 + 内容洞」直接抛 `RangeError: Content hole not allowed in a
    //    leaf node spec` —— 而 `getHTML()`（每次 `onUpdate` 与那条外部值同步都调）正好走它，
    //    于是编辑框**一挂上就炸**，症状是整页变成 React 的 removeChild 报错。
    //    芯片的内容（MathML）只由 `addNodeView` 画在屏幕上，序列化那一份只需要 `data-tex`。
    return ['span', mergeAttributes(HTMLAttributes, { class: CHIP_CLASS })];
  },
  addNodeView() {
    return ({ node }: { node: PMNode }) => {
      const dom = document.createElement('span');
      dom.className = CHIP_CLASS;
      dom.setAttribute('contenteditable', 'false');
      const paint = (n: PMNode) => {
        const tex = String(n.attrs.tex ?? '');
        dom.setAttribute('data-tex', tex);
        dom.innerHTML = mathHtml(tex);
      };
      paint(node);
      return {
        dom,
        update: (n: PMNode) => {
          if (n.type.name !== 'iceFormula') return false;
          paint(n);
          return true;
        },
      };
    };
  },
});

/** **着重号（加点字）**：与 `Color` / `BackgroundColor` 同一档 —— 一个**全局属性**，
 *  住在 `textStyle` 那一格上（不另开 mark，也就不会多出一层 `span`）。
 *
 *  🔴 **三档形状：点 / 圈 / 逗号**（`EmphShape`），**位置由形状定** —— 点落在字下、圈与逗号
 *  落在字上（表在 `EMPH_SIDE`）。这条不是口味，是 Word 的能力：`w:em` 在中文里只有这三种，
 *  且形状与位置**绑死**（第一百三十六轮真机量过：`dot` 与 `underDot` 渲染出来一模一样，
 *  都是字下实心点 ⇒「字上实心点」这个东西 Word 根本没有）。
 *
 *  ⚠️ 取值域与 `lib/i-canvas-rich.ts` 的 `RICH_STYLE_OK` **必须逐字对齐**（共用 `isEmphShape`
 *  那一份判据）：编辑器要是能产出第四种形状、或在简写里塞位置，`richToSource` 那一趟就被
 *  静默丢掉，症状是「画布上刚点上、一收起来就没了」。 */
const IceEmphasis = Extension.create({
  name: 'iceEmphasis',
  addOptions() {
    return { types: ['textStyle'] };
  },
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          emph: {
            default: null,
            parseHTML: (element: HTMLElement) => {
              // 只认**原文**里那两条声明（`getStyleProperty` 读 `style` 属性、不读计算值）——
              // 读计算值的话，`text-emphasis` 的简写展开在各家浏览器上长得不一样。
              const shape = (getStyleProperty(element, 'text-emphasis') ?? '').toLowerCase();
              // 三个关键字互不为子串，`find` 够用；`double-circle` 那类不产出、白名单也不放行
              return (['dot', 'circle', 'sesame'] as const).find((x) => shape.includes(x)) ?? null;
            },
            renderHTML: (attrs: Record<string, unknown>) => {
              const shape = attrs.emph;
              if (!isEmphShape(shape)) return {};
              // 位置**跟着形状走**（`EMPH_SIDE`）—— 两条声明，`text-emphasis` 这个简写不含位置
              return { style: `text-emphasis: ${shape}; text-emphasis-position: ${EMPH_SIDE[shape]}` };
            },
          },
        },
      },
    ];
  },
});

/** **上标 / 下标**：白名单里的**真标签**（`<sup>` / `<sub>`），不是 `span` 上的样式。
 *
 *  ⚠️ 为什么非要是标签：`<sup>` 是「一个字符位、抬起来、缩一号字」这件事的**语义**，
 *  浏览器自己带一套 UA 样式；而且 `RICH_TAGS` 认的就是标签 —— 写成 `span` + 内联样式，
 *  模型里就多出一层谁也认不出的 `span`（`keepStyle` 只放行它认识的那几条属性）。
 *
 *  🔴 **两边都必须改写 UA 那套样式**（见 `RF_CSS` 与 `CANVAS_EL_CSS`）：UA 给的是
 *  `vertical-align: super` ＋ `font-size: smaller`，而 **`vertical-align: super` 会顶高行盒**。
 *  画布这层的分行位置是 `lib/i-canvas-text-flow.ts` 用「一行 = 字号 × 1.45」量出来的，
 *  行高一变，屏幕上排出来的行与量出来的行**当场分家**。改成
 *  `font-size: .65em; line-height: 0; position: relative` ＋ `top/bottom` 的**纯画位移**，
 *  行盒一个像素都不长。
 *
 *  ⚠️ 两者**互斥**（`excludes`）：`vertical-align` 只有一个值，上下标同时挂没有意义。 */
const iceRaise = (name: string, tag: 'sup' | 'sub') =>
  Mark.create({
    name,
    excludes: tag === 'sup' ? 'iceSub' : 'iceSup',
    parseHTML() {
      return [{ tag }];
    },
    renderHTML() {
      return [tag, 0];
    },
  });
const IceSup = iceRaise('iceSup', 'sup');
const IceSub = iceRaise('iceSub', 'sub');

/** 编辑器挂的那一份扩展 —— **每次都新建一份**（不是共享一个数组）。
 *
 *  ⚠️ 抽成函数是为了**能拿同一份配置在真机上走一遍进出**（TipTap 的序列化没有 jsdom 测不了，
 *  只好把同一份列表交给一个临时 editor 跑）：所以这里**必须**是「调用一次给一份新的」——
 *  共享同一批扩展实例时，两个 editor 会争同一份插件状态。
 *  🔴 **改这里等于改编辑器**：别在别处再列一遍（列两遍的那一天，两边就悄悄分家了）。 */
export const richExtensions = () => [
  StarterKit.configure({
    // 只留 document / paragraph / text / bold / italic / strike / underline / hardBreak / undoRedo
    blockquote: false,
    bulletList: false,
    code: false,
    codeBlock: false,
    dropcursor: false,
    gapcursor: false,
    heading: false,
    horizontalRule: false,
    link: false,
    orderedList: false,
    trailingNode: false,
  }),
  TextStyle,
  Color,
  BackgroundColor,
  IceEmphasis,
  IceSup,
  IceSub,
  IceFormula,
];

/** 就地编辑层自己的样式。**与 `CANVAS_EL_CSS` 分开**：那一段是画布与落盘文档共用的，
 *  而工具条 / chip 只活在编辑态里（落盘那份文档里公式就是一段 MathML，没有 chip）。
 *
 *  🔴 **这一段是一条 JS 模板字符串：CSS 注释里绝对不许出现反引号** ——
 *  一个反引号就把字符串截断、整个模块编译不过（本仓为此栽过好几回）。 */
const RF_CSS = `
  /* 就地编辑层：**就是元素框本身** —— left/top/宽/高全部取模型那一份，与选中框逐点重合。
     字体行高**必须与 .blk 一致**（'SimSun' / 1.45），否则打字时看到的分行位置与收起来之后不是一处。

     🔴 **口径变更（用户 2026-10-12 第八十五轮）**：「文字组件：选中的位置与尺寸，双击进入编辑
     还有一个位置与尺寸，这两个数据应该是共享的，不能单独存储」——追问两条，用户选的是
     **「与元素框逐点相同」**（框高就写 h）＋**「跟元素自己的层级」**（见 ICanvasEditor 那一头）。
     被这一条推翻的旧口径是 2026-10-10 那版「高是**至少**元素那么高，不是就是那么高」——
     它当时是为了治「公式把外框顶高、最后一行被裁」：chip 带 border+padding（每个 +10px 宽
     / +2px 高）、框自己又有 1px border，于是**编辑框量出来永远比元素大一圈**
     （真机实测 300×21 的元素，.ice-rf 量到 300×24.3）—— 而画布那一份（CANVAS_EL_CSS
     的 .blk math）是**裸 MathML**。病根在「多出来的那圈装饰**占布局**」，不在「框高写没写死」：
     装饰改成不占布局（.ice-rf-box 与 .ice-chip 都走 box-shadow、margin/padding 归零）之后，
     框高就可以老实写 h，两边自然逐点重合；内容比框高时**在框内滚**（上面那条 maxH 例外仍保留）。 */
  .ice-rf { position: absolute; display: flex; flex-direction: column;
            font-family: 'SimSun', serif; line-height: 1.45; }
  /* ⚠️ min-height:0 是给**封顶那一档**的：flex 子项缺省不肯缩到内容以下（min-height:auto），
     不写它，长到 maxH 就不再滚、直接溢到框外。 */
  .ice-rf-box { position: relative; flex: 1 1 auto; min-height: 0; background: transparent;
                box-shadow: 0 0 0 1px #1677ff, 0 0 0 4px rgba(22,119,255,.12); overflow: auto; }
  /* 🔴 换行规则**照抄画布那一份**（.txt { white-space: pre-line }，见 CANVAS_EL_CSS）：
     pre-wrap 会把**连着敲的空格**都画出来，而画布那边是折叠的 ⇒ 编辑时看到的分行位置
     与收起来之后不是一处（用户口径 2026-10-12「这两个数据应该是共享的」）。
     🔴 word-break 同理，**但 2026-10-12 第八十八轮反过来了**：画布那一份加上了
     word-break: break-word（用户口径「文字组件不自动换行了」—— 一长串数字没有折点，
     缺省值一个机会都不给，字一路往右跑出框外），这边**必须跟着同一份**，
     否则就是这条注释一开始说的那个病：编辑时折了行、收起来不折。 */
  .ice-rf-edit { outline: none; white-space: pre-line; word-break: break-word; }
  .ice-rf-edit p { margin: 0; }
  /* **段缩进 / 段间距**：与画布 textBodyHtml 那两条 CSS **同一句**。
     var 由外层 .ice-rf-box 按这一件的模型字段写（见 Props 里的 para / indentLeft / …）。 */
  .ice-rf-edit > p { padding-inline-start: var(--ice-rf-pad, 0em); padding-inline-end: var(--ice-rf-pad-end, 0em); text-indent: var(--ice-rf-first, 0em); }
  .ice-rf-edit > p + p { margin-block-start: var(--ice-rf-para, 0px); }
  /* 🔴 **上标 / 下标**：把 UA 那套（vertical-align: super ＋ font-size: smaller）整个换掉。
     理由写在上面 IceSup 那一节：vertical-align: super **会顶高行盒**，而画布的分行位置是
     i-canvas-text-flow.ts 按「一行 = 字号 × 1.45」量出来的 —— 行高一变，屏幕上排出来的行
     与量出来的那几行当场分家。
     这里的写法（line-height: 0 ＋ position: relative ＋ top/bottom）**只画位移、不动布局**，
     行盒一个像素都不长。
     ⚠️ 这一段与 CANVAS_EL_CSS 里那一段**必须逐字一样**（一个是编辑态、一个是画布与落盘），
     否则就是这条注释一开始说的那个病：编辑时排成这样、收起来是那样。 */
  .ice-rf-edit sup, .ice-rf-edit sub { font-size: .65em; line-height: 0; position: relative; vertical-align: baseline; }
  .ice-rf-edit sup { top: -.5em; }
  .ice-rf-edit sub { bottom: -.25em; }
  /* **着重号**：与画布那一份（CANVAS_EL_CSS 里同样三条）**逐字相同** —— 那边写了「为什么
     要换字形、为什么要 !important、为什么按形状分三条」，理由全在那条注释里。两处不一致的
     症状照旧是这条注释一开始那个病：编辑时一个样、收起来另一个样。 */
  .ice-rf-edit [style*="text-emphasis:dot"], .ice-rf-edit [style*="text-emphasis: dot"] { text-emphasis-style: '●' !important; }
  .ice-rf-edit [style*="text-emphasis:circle"], .ice-rf-edit [style*="text-emphasis: circle"] { text-emphasis-style: '○' !important; }
  .ice-rf-edit [style*="text-emphasis:sesame"], .ice-rf-edit [style*="text-emphasis: sesame"] { text-emphasis-style: sesame !important; }
  /* chip：浅蓝底 + 一圈描边，一眼看出「这是一整块、退格会整个删掉」。
     里面的公式是与画布同一份 MathML（mathHtml），所以看到的就是最终样子。
     **手型光标 + 划过变蓝** = 「点它能改」的那条路（chip 是这个能力唯一的入口，不给就没法发现）。
     🔴 **描边走 box-shadow、不走 border；内边距与左右外边距恒为 0** —— 用户口径 2026-10-12
     「选中的位置与尺寸，双击进入编辑还有一个位置与尺寸，这两个数据应该是共享的」：
     border/padding/margin 都**占布局**，每一个 chip 会让这一行比画布**宽 10px、高 2px**
     （真机实测 300×21 的元素，编辑框量到 300×24.3）；而画布那一份（CANVAS_EL_CSS 的
     .blk math）就是**裸 MathML**，没有这一圈。改成不占布局的 box-shadow 之后，编辑框里
     公式落在**与画布逐点相同**的位置上 —— 底色的那点视觉差别不占宽度，可以留。 */
  .ice-chip { display: inline-block; vertical-align: baseline; margin: 0; padding: 0; border-radius: 3px;
              background: #f0f5ff; border: none; box-shadow: 0 0 0 1px #adc6ff;
              cursor: pointer; user-select: all; }
  .ice-chip:hover { box-shadow: 0 0 0 1px #1677ff; background-color: #e6f0ff; }
  /* ⚠️ 这一条**必须**与画布那一份（CANVAS_EL_CSS 的 .blk math）逐字对齐：那边只有
     font-family 与 font-size:1.06em，**没有 vertical-align**。从前这里写着 middle，
     真机实测（第八十五轮）：编辑框里的公式比画布**低 2.1px**（dy 4 / 4.3 对 1.9 / 2.6），
     多出来的那一截还让一行高的编辑框**平白溢出 1px**、框里冒出一根 17px 的竖滚动条
     ⇒ 可编辑宽度从 678 缩到 661、**折行位置与画布对不上**。删掉 middle，两笔账一起消。 */
  .ice-chip math { font-family: 'Cambria Math', 'Latin Modern Math', 'STIX Two Math', serif;
                   font-size: 1.06em; }
  /* 公式小窗：**自己画的浮层，就住在这一层里面**（见文件头最后一条）。
     ⚠️ 工具条（.ice-rf-tools）与颜色盘那两个浮层**已经整段删掉**了
     —— 它们搬去了右栏（ICanvasEditSections 里按元素型分的那几块）。
     ⚠️ 这一段是 JS 模板字符串，注释里不许出现反引号（见上面那条）。 */
  /* 🔴 z-index 从 2 提到 1000020（用户口径 2026-10-12 那一条**只**管框本身，
     不管这个工具小窗）：框现在与元素**同层**（见 z 那条注释），写 2 的话
     任何一件 z ≥ 2 的件都会压住小窗、把「取消 / 插入」那两颗键**挡得按不中**。
     这个数就是框从前的那个 —— 小窗照旧浮在画布那几层覆盖物之上（.ice-sel 1000000、
     格选区 999999、辅助线 1000010…），只有框自己的层降下去了。 */
  .ice-rf-pop { position: absolute; top: 100%; left: 0; margin-top: 4px; z-index: 1000020; padding: 6px;
                background: #fff; border: 1px solid #d9d9d9; border-radius: 4px;
                box-shadow: 0 2px 8px rgba(0,0,0,.12); }
  /* 🔴 **公式浮层翻到框上面**（就是 texUp 那一格，判据在组件里那个 useLayoutEffect）：
     它缺省挂在框**下面**（上面那条 top:100%），而 .ice-paper 是**固定尺寸 + overflow:hidden**
     —— 元素贴近纸底时，浮层的下半截（正好是「取消 / 插入」那两颗键）被无声地裁掉。
     真机实测：纸 1123、编辑框底 1005、浮层 168 高 ⇒ **探出纸底 54px**。
     ⚠️ 翻上去之后它压在编辑框上面 —— 这是对的：它本来就是一层浮层（z-index 2），
     压住纸面上的内容比被裁掉强。要收就按「取消」或 Esc。
     ⚠️ **这一段是 JS 模板字符串，注释里不许出现反引号**（见上面那条）。 */
  .ice-rf-pop-up { top: auto; bottom: 100%; margin-top: 0; margin-bottom: 4px; }
  /* 同一个病的**横着**那一面：浮层宽 240（.ice-rf-tex），而「插入」那颗主键贴在浮层最右边
     （.ice-rf-tex-ops 是 flex-end）—— 元素贴着右边距时右边那截出纸，正好把主键裁掉。
     锚点由左边换到右边（left:auto 必须写：不写就是「左也锚、右也锚」＝被拉宽 240px）。 */
  .ice-rf-pop-right { left: auto; right: 0; }
  .ice-rf-tex { width: 240px; }
  .ice-rf-tex-head { margin-bottom: 5px; padding-bottom: 4px; border-bottom: 1px solid #f0f0f0;
                     font-size: 12px; color: #595959; }
  .ice-rf-tex-prev { margin-top: 6px; min-height: 30px; padding: 4px 6px; background: #f0f5ff;
                     border: 1px solid #adc6ff; border-radius: 4px; overflow-x: auto; }
  .ice-rf-tex-ops { display: flex; justify-content: flex-end; gap: 6px; margin-top: 6px; }
`;

interface Props {
  /** 正在编辑的是**哪一件**（右栏那几块编辑工具靠它对上号，见 `lib/i-canvas-rich-tools.ts`） */
  elId: string;
  /** **模型形**那一份文字（`<b>` 是结构、`$..$` 是公式源码）—— 进出都是它 */
  value: string;
  /** 父层交下来的**那一份模型的替身**。只看它的**身份**，内容一个字都不用 ——
   *  用来接住「模型把这一件的字调走了、`value` 却一字没变」那一下（第八十七轮的链）。
   *  见下面那个同步 effect 的注释：链上非末件打字时，凭 `value` 是对不上账的。 */
  rev?: unknown;
  /** 回读：编辑器 → 模型形。父层走 `onEdit(..., { merge: true, hug: true })` ——
   *  **每一帧都跟着撑高**（用户口径 2026-10-10「要所见即所得」），续排仍留到收笔那一下。 */
  onChange: (model: string) => void;
  /** 选区变了：报的是**纯文本投影**上的偏移（右栏「拆分成单独的框」拆的就是这个坐标）。
   *  公式按它占的 `$tex$` 那几个字符算 —— 与 `plainOf` / `splitRich` 同一把尺子。 */
  onSelection?: (start: number, end: number) => void;
  /** 焦点**离开整个编辑层**、且不是落到右栏那几块工具或它们弹出来的浮层上（见下面 `onBlur`
   *  那三个例外）：父层在这一刻收起编辑框，并做撑高与**续排**（`{ hug: true, split: true }`）。
   *  ⚠️ 撑高打字那一趟已经做过了，这一刻真正新的是**续排**（长文按栏/按页切开）。 */
  onClose: () => void;
  /** 与元素逐点重合的那块地方（纸面坐标） */
  x: number;
  y: number;
  w: number;
  /** 元素的高 —— 编辑层**就是**这个高（用户口径 2026-10-12「与元素框逐点相同」）：
   *  内容比它高时在框内滚，不再把框撑出去。 */
  h: number;
  /** 编辑层**最高**长到哪儿（纸面坐标 px）—— 父层给的是「纸的下沿到这件顶部」，
   *  工具条翻到框下面时还要再让出它那一行。⚠️ **别省**：`.ice-paper` 是固定尺寸 +
   *  `overflow:hidden`，没有上限的话长过纸底的那半截会被无声地裁掉。 */
  maxH?: number;
  /** 字号（跟档位走，见 `I_CANVAS_FONT_PX`） */
  fontSize: number;
  /** 元素上的**行距倍数** / **字距（px）**（用户口径 2026-10-10「文字要支持行距/字距」）。
   *  🔴 **必须与画布那一份同一个口径**：`RF_CSS` 里的 `line-height:1.45` 是缺省，
   *  填了就用内联 style 盖掉（与 `elementHtml` 吐那两个 style 是同一条规矩）——
   *  不跟的话「打字时看到的分行」与「收起来之后」不是一处（`RF_CSS` 那段注释里那句老话）。 */
  lh?: number;
  ls?: number;
  /** **段间距 / 左缩进 / 首行缩进 / 悬挂缩进**（与 `ICanvasTextEl` 那几位一一对应）。
   *
   *  🔴 **编辑层必须跟画布同一句**：`textBodyHtml` 把 `padding-inline-start:left em` 与
   *  `text-indent:first em` 写在**每一段**上；编辑层不跟的话，用户在右栏调缩进时
   *  **编辑框里一动不动，收起来才变**（用户报的「缩进不生效」正是这一条）。
   *  这里落到 `.ice-rf-edit > p` 上，`para` 落到 `p + p` 的 `margin-block-start`。
   *  ⚠️ 缺省 / 0 ⇒ 两条 CSS 变量都是 0，与从前逐字相同。 */
  para?: number;
  indentLeft?: number;
  indentRight?: number;
  indent?: number;
  hang?: number;
  paraIndent?: Record<number, { left?: number; first?: number; right?: number }>;
  /** 制表位（字）—— 与画布 `tab-size` 同一句。 */
  tabSize?: number;
  /** 自定义制表位（字，升序）。编辑层没法像产物那样把 `\t` 画成定宽 span，
   *  但把**第一个停靠点**交给 CSS `tab-size` 就能让题号后的 `\t` 落回正文列
   *  （题号列正是这么写的）；后面的停靠点仍以画布显示为准。 */
  tabStops?: number[];
  /** **垂直对齐**（与元素上那一位同一个值，见 `ICanvasTextEl.valign`）。
   *
   *  🔴 **必须与收起之后那一份同款**：`elementHtml` 那边靠一列 flex
   *  （`display:flex;flex-direction:column;justify-content:…`）把整段文字挪下去，
   *  编辑层不跟的话症状是「**一进编辑框字就跳到顶上**」——收起又跳回来。
   *  ⚠️ 顶（缺省）/ `'stretch'` ⇒ 什么 style 都不加，与从前逐字相同。 */
  valign?: ICanvasFlowAlign;
  /** **水平对齐**（与元素上那一位同一个值，见 `ICanvasTextEl.align`，右栏「对齐」块里上面那颗）。
   *
   *  🔴 **同样必须与收起之后那一份同款**：`elementHtml` 把 `text-align:…` 写在最外层那个
   *  `.blk.txt` 上（`el.align ? 'text-align:…' : ''`）—— 编辑层不跟的话，症状是
   *  **「在右栏点左/中/右，编辑框里一动不动，收起来才变」**（用户 2026-10-10 报的就是这一条）。
   *  ⚠️ 与 `valign` 那一列 flex **不打架**：`flex-direction:column` 的缺省 `align-items:stretch`
   *  ⇒ 里面那块文字仍然吃满框宽，`text-align` 照旧生效（见 `elementHtml` 里那第三条要点）。
   *  ⚠️ 缺省（没设）⇒ 什么 style 都不加，与从前逐字相同。 */
  align?: ICanvasAlign;
  /** **竖排**（与元素上那一位同一个值，见 `ICanvasTextEl.verticalText`）。
   *
   *  🔴 **必须与收起之后那一份同款**：`elementHtml` 那边把这个写法写在 `.blk.txt` 上
   *  （`writing-mode:vertical-rl;text-orientation:upright;`），编辑层不跟的话症状是
   *  **「就地改字时是横的、一失焦变竖的」**（所见非所得）。
   *  ⚠️ 缺省（没设）⇒ 什么 style 都不加，与从前逐字相同。 */
  vertical?: boolean;
  /** 元素自己的**层级** —— 收进来的已经是 `paintZ(el.z)`（见 `ICanvasEditor`）：
   *  与 `elementHtml` 那一条**同一处**的一把尺子，**正数才写** `z-index`，
   *  0 / 没设 / **负的**都一个字节不多（那时按树序画，而编辑层就插在元素自己那一件的后面）。
   *  ⚠️ 别在这儿自己判 `z > 0`：判据只能有一处，`paintZ` 那一份就是它。
   *
   *  🔴 用户口径 2026-10-12：「还包含层级」—— 编辑框的层级**跟元素自己那一份**：
   *  在它上面的件照样盖住它、在它下面的照样被它盖住（所见即所得）。
   *  旧写法把这一层钉死在 `z-index:1000020`（`RF_CSS` 里），双击改字的那一件就**跳到所有件
   *  的最上层**，与画布排的版对不上。
   *  ⚠️ 不写 `z-index` 的那一档**不是「没有层级」**：`.ice-rf` 是绝对定位元素，
   *  在 `.ice-body` 这个不是层叠上下文的层里，它按**树序**与别的件一起排 ——
   *  那正是「跟元素自己那一份」（元素同样没写 `z-index`）。
   *  🔴 「负的也不写」是第八十六轮补上的那一档：负的 `z-index` 会窜到**纸的白底之前**，
   *  元素与编辑框**两处都会凭空消失**（下面 `RF_CSS` 那条梯子的注里留着真机读数）。 */
  z?: number;
}

/** 一个 ProseMirror 叶子节点在**纯文本投影**里占的那几个字符。
 *  与 `plainOf` 同一把尺子：公式是 `$tex$`、硬换行是一个换行。 */
const leafText = (n: PMNode): string =>
  n.type.name === 'iceFormula' ? '$' + String(n.attrs.tex ?? '') + '$' : n.type.name === 'hardBreak' ? NL : '';

/** 文档里的一个位置（ProseMirror 的坐标）→ **纯文本投影上的偏移**。
 *
 *  ⚠️ 别自己走一遍节点树去累加：`textBetween` 把「段落之间补一个换行」「叶子节点用 leafText」
 *  这两条都照顾到了，而那正是 `flatOf`（段落 → `<br>`）与 `plainOf`（`<br>` → 换行）的同一条口径。 */
const plainAt = (doc: PMNode, pos: number): number => doc.textBetween(0, pos, NL, leafText).length;

export const CanvasRichField = ({ elId, value, rev, onChange, onSelection, onClose, x, y, w, h, maxH, fontSize, lh, ls, para, indentLeft, indentRight, indent, hang, paraIndent, tabSize, tabStops, valign, align, vertical, z }: Props) => {
  // 与画布 / 量字同一句：只给 hang ⇒ 首行停在左缩进、其余行让 hang；hang + indent ⇒ 首行再让 indent。
  const { left: indentPad, first: indentFirst, right: indentPadEnd } = indentFlowOf({ indentLeft, indentRight, indent, hang });
  // 题号列那类自定义停靠点：编辑层至少让**第一个** `\t` 落回正文列（CSS 没有任意制表位）。
  const tabEm = tabSize && tabSize > 0 ? tabSize : tabStops?.find((v) => v > 0);
  // 逐段覆盖：`paraIndent` 是绝对值，直接覆盖对应 `<p>` 的三条 CSS。
  const paraRules = Object.entries(paraIndent ?? {})
    .map(([i, o]) => {
      const n = Number(i) + 1;
      if (!Number.isFinite(n) || n <= 0) return '';
      return `.ice-rf-edit > p:nth-child(${n}){padding-inline-start:${o.left ?? indentPad}em;padding-inline-end:${o.right ?? indentPadEnd}em;text-indent:${o.first ?? indentFirst}em;}`;
    })
    .join('\n');
  const { t } = useTranslation();
  /** 公式浮层（`''` + `chipPos === null` = 「插一个新的」那一趟）。
   *  这一层里**只剩这一个浮层**了：颜色盘那个浮层跟着工具一起搬去了右栏。 */
  const [texOpen, setTexOpen] = useState(false);
  const [tex, setTex] = useState('');
  /** 公式浮层**正在改哪一个 chip** 的文档位置（`null` = 这是「插一个新的」那一趟）。
   *  「插」与「改」共用同一个浮层、同一份预览 —— 差别只有这一格和两颗按钮上的字。 */
  const [chipPos, setChipPos] = useState<number | null>(null);
  /** 浮层**翻到编辑框上面**（CSS 里那格 `.ice-rf-pop-up`，判据在下面的 `useLayoutEffect`）。 */
  const [popUp, setPopUp] = useState(false);
  /** 同一个病的横着那一面：翻到框**右边齐**（`.ice-rf-pop-right`） */
  const [popRight, setPopRight] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const texPopRef = useRef<HTMLDivElement | null>(null);

  /** 🔴 公式浮层**探出纸外**那一下：它缺省挂在编辑框**下面**（`.ice-rf-pop` 的 `top:100%`），
   *  而 `.ice-paper` 是**固定尺寸 + `overflow:hidden`** —— 元素贴近纸底时，浮层下面那半截
   *  （正好是「取消 / 插入」那两颗键）被无声地裁掉，用户看到的是「弹出来的窗口被截」。
   *  真机实测：纸 1123、编辑框底 1005、浮层 168 高 ⇒ **探出纸底 54px**。
   *
   *  ⚠️ **这一下只能量，不能由父层预先算**：浮层在框的下面，而框的高是**内容**决定的
   *  （公式撑起来的高、字打多了都会长，见 `RF_CSS` 那段）—— 父层给的那几个数（x/y/w/h/maxH）
   *  里没有「框底落在哪儿」，只有挂上去之后才知道。
   *
   *  ⚠️ 判据写成**与当前朝向无关**的样子（「框底下还剩多少地方」比「浮层有多高」），
   *  否则翻上去之后一量「它不探出去了」⇒ 又翻下来 ⇒ 又探出去，来回横跳。
   *  现在同样的输入给同样的结果，React 自己会把相等的 setState 丢掉，跳不起来。
   *
   *  ⚠️ 上面也放不下就**别翻**（`fitsAbove`）：那是「框本身就有多半个纸那么高」的极端形状，
   *  翻上去只能把浮层**上半截**（标题 + 输入框）裁掉 —— 那样连字都没法打，比裁掉底下两颗键
   *  更糟（那两颗键有替代：`Enter` 就是「确定」，`Esc` 就是「取消」，见下面 TextArea 那段）。
   *  于是宁可保持缺省：**能打字的那个框留在纸上**。 */
  useLayoutEffect(() => {
    if (!texOpen) return;
    const pop = texPopRef.current;
    const root = rootRef.current;
    if (!pop || !root) return;
    const paper = root.closest('.ice-paper');
    if (!paper) return;
    const pb = paper.getBoundingClientRect();
    const rb = root.getBoundingClientRect();
    const popH = pop.offsetHeight;
    const popW = pop.offsetWidth;
    const roomBelow = pb.bottom - rb.bottom; // 框底到纸底还剩多少
    const fitsAbove = rb.top - 4 - popH >= pb.top; // 翻上去之后顶还在纸上
    setPopUp(popH + 4 > roomBelow && fitsAbove);
    // 横着那一面同理：缺省锚左边（left:0），`rb.left + popW` 出了纸右边就改成右对齐；
    // 改完还出纸左边（元素本身比浮层还窄又贴着左边距）就别改，保持缺省。
    // ⚠️ 这条**真机上没被踩到过**：手上这份卷子 19 个文字元素最靠右的那个 left=548，
    //    浮层 548+240=788 正好卡在纸宽 794 里 —— 只差 6px。别的文件里必然踩得到。
    setPopRight(rb.left + popW > pb.right && rb.right - popW >= pb.left);
    // 依赖里带上 `tex`：预览那一片会长高（打一个大公式进去），长到放不下就该翻
  }, [texOpen, chipPos, tex]);

  /** ⚠️ 三个回调都**经 ref 递**：`useEditor` 只建一次，直接闭包会把**第一次渲染**那份
   *  `model` / `editingEl` 一直攥在手里 —— 症状是「打着打着字，改动落到别的元素上」。 */
  const cb = useRef({ onChange, onSelection, onClose });
  cb.current = { onChange, onSelection, onClose };

  const editor = useEditor({
    // 扩展列表在模块顶部那个 `richExtensions()` 里 —— **只有一份**（真机走查也要用同一份，
    // 那儿要是各列一遍，走查验的就成了另一台编辑器）
    extensions: richExtensions(),
    content: editorDocOf(value),
    /** 🔴 **制表符不能在进编辑器这一趟被折成空格**：题号列往题号后写的是真 `\t`，
     *  ProseMirror 缺省会按空白归一成普通空格 —— 一进一出（哪怕一个字没改）就把对齐弄丢了。
     *  `full` = 空白原样保留（含制表符）；显示上仍由 `tab-size` 决定它占多宽。 */
    parseOptions: { preserveWhitespace: 'full' },
    // 打开就在**末尾**：双击进来多半是要接着写；也因此「右栏插公式」在用户没点过编辑器时
    // 落在末尾（与从前那条「没在光标处就接到末尾」的兜底同一个落点）。
    autofocus: 'end',
    // 工具搬去右栏之后，**这一层不再跟着事务重渲染了**：右栏那几颗键的亮灯由
    // `i-canvas-rich-tools.ts` 自己订阅事务算（它压根不走 React 这一趟）。
    // 从前必须写 `true`（工具条住在这个组件里，不重渲染就永不更新 = 「点了没反应」）——
    // 那一份代价是**每按一个字重渲染一次整个编辑层**，现在省掉。
    shouldRerenderOnTransaction: false,
    // 🔴 **拼字（输入法）途中不提交**（第八十七轮）：`ni` → `nihao` → `你好` 这一路
    // 每一趟都是一次文档改动，照单全收的话，**字被切给下一件**的那种框（链上非末件）
    // 会把没上屏的中间态也送进模型 —— 真机上屏一次「你好」，链上就多出
    // `你好nihaoni` 这么一串（见走查读数）。上屏那一下 `compositionend` 才提交，
    // 而那一刻 `composing` 已经是 `false`（ProseMirror 在它的 compositionend 处理里
    // **先**把它归 false、**后**冲这一趟 DOM 改动）⇒ 一个字都不少。
    onUpdate: ({ editor: e }) => {
      if (e.view.composing) return;
      cb.current.onChange(richToSource(e.getHTML()));
    },
    onSelectionUpdate: ({ editor: e }) => {
      const { from, to } = e.state.selection;
      const doc = e.state.doc;
      cb.current.onSelection?.(plainAt(doc, from), plainAt(doc, to));
    },
    editorProps: { attributes: { class: 'ice-rf-edit' } },
  });

  // 外部值变了才同步回来（见文件头第 3 条）。**相等时什么都不做** —— 打字那一趟
  // `value` 正是 `richToSource(getHTML())` 本身，走到这儿恒等，光标不会被顶掉。
  // 🔴 第八十七轮补的 `rev`：**链上非末件**（自己的字被 `distributeChains` 按框高切给了
  // 下一件）打字时，模型把这一件的尾巴**调走了**、`value` 却**一字未变**（还是前两行）——
  // 只盯 `value` 的话这一趟一动不动，编辑框就把模型已经不收的那几笔一直攥在手里，
  // **每敲一下把前面所有笔画重新提交一遍**：真机读数 连敲 1/2/3/4/5 下 ⇒ 文字总量
  // +1/+2/+3/+4/+5，下一件里落成 `丙丁戊丙丁丙`；中文输入法更糟（`你好是你好shi你好nihao`）。
  // 父层每次提交都会交下来**新的一份模型**，拿它的身份当依赖，就对得上账了。
  //
  // ⚠️ **正在拼字时一个字都不动**：`setContent` 会把没上屏的那一段整块抹掉（输入法
  // 候选窗跟着失联）。拼字期间那几趟本来也不提交（见上面 `onUpdate` 的闸）⇒
  // 模型与框里那一份是同步的，这里什么都不用做；上屏之后 `composing` 已归 false，
  // 该补的那一下照常补上（此时框里多出来的那一笔已经流去下一件了 —— 正是用户要的）。
  //
  // ⚠️ `setContent` 走 `tr.replaceWith(0, size, …)`：光标在**被换掉的那一段**里时，
  // ProseMirror 按 assoc 把它映到新内容的**末尾**（正在末尾打字的这一档正好落在对的地方）。
  useEffect(() => {
    if (!editor || editor.view.composing) return;
    if (richToSource(editor.getHTML()) === value) return;
    editor.commands.setContent(editorDocOf(value), { emitUpdate: false });
  }, [value, editor, rev]);

  /** 打开公式小窗（**插入**那一趟：`tex` 清空、`chipPos` 归 null）。
   *  右栏「动作」块里那颗「插入公式」走的就是它（经 `mountRich` 递过去）——
   *  公式小窗留在画布上，因为它得贴着正在改的那一段字。 */
  const openFormula = useCallback(() => {
    setTex('');
    setChipPos(null);
    setTexOpen(true);
  }, []);

  /** 把这一份编辑器登记给右栏（见 `lib/i-canvas-rich-tools.ts`）：右栏那几块工具
   *  （文字样式 / 动作）的亮灯与命令都从那儿走。摘掉时注销。 */
  useEffect(() => {
    if (!editor) return;
    mountRich(editor, elId, openFormula);
    return () => unmountRich(editor);
  }, [editor, elId, openFormula]);

  /** 插一个**新** chip（公式小窗上那颗「插入」）。 */
  const insertTex = useCallback(
    (raw: string) => {
      const tex2 = raw.trim();
      if (!editor || !tex2) return;
      editor.chain().focus().insertContent({ type: 'iceFormula', attrs: { tex: tex2 } }).run();
    },
    [editor],
  );

  /** 改**已经在场上**的那个 chip（`chipPos` 指着的那个）。
   *
   *  ⚠️ 位置是会挪的：浮层开着的这一会儿用户完全可能回去在公式前面打几个字。所以下手之前
   *  **再认一次** —— 那个位置上要是已经不是 `iceFormula` 了，宁可什么都不做，
   *  也不能把 LaTeX 写到别人头上（老那条路按 DOM 序号找 chip，栽的就是这个）。 */
  const updateTex = useCallback(
    (raw: string) => {
      const tex2 = raw.trim();
      if (!editor || !tex2 || chipPos === null) return;
      const node = editor.state.doc.nodeAt(chipPos);
      if (!node || node.type.name !== 'iceFormula') return;
      // 没改动就别落一次模型写（`onEdit` 那一趟是带 merge 的真写盘）。
      // ⚠️ 比的是 **trim 过**的那一份：老文件里的 tex 常带着 OCR 留下的空格（`$ \sqrt{2} $`），
      //    照原样比的话「点开 → 没改 → 确定」也会把这段文字重写一遍。
      if (String(node.attrs.tex ?? '').trim() !== tex2) {
        // `setNodeMarkup` 换掉 attrs ⇒ node view 的 `update()` 自己重画 chip（不必手写渲染）
        editor.view.dispatch(editor.state.tr.setNodeMarkup(chipPos, undefined, { tex: tex2 }));
      }
      // 焦点**还给编辑器**：浮层一收焦点就掉到 body 上，那时按退格会删掉画布上选中的元素
      editor.commands.focus();
    },
    [editor, chipPos],
  );

  /** 浮层上那颗确认：按模式分流（见 `chipPos`） */
  const applyTex = useCallback(
    (raw: string) => {
      if (chipPos === null) insertTex(raw);
      else updateTex(raw);
    },
    [chipPos, insertTex, updateTex],
  );

  const closeTex = useCallback(() => {
    setTexOpen(false);
    setChipPos(null);
  }, []);

  /** **点 chip = 就地改它的 LaTeX**；点空白处 = 收起浮层。
   *
   *  位置从 DOM 反查：`posAtDOM(chip, 0)` 对一个原子节点给回的是它**前面**那个位置
   *  （prosemirror-view 里 bias 缺省 -1，正是「落在这一块之前」），`nodeAt` 拿到的就是它自己。
   *  ⚠️ 别自己按 `.ice-chip` 在 DOM 里的序号去数节点 —— 那两套顺序今天碰巧一样。 */
  const pickChip = (e: React.MouseEvent) => {
    if (!editor) return;
    const t0 = e.target as HTMLElement | null;
    const chip = t0 && typeof t0.closest === 'function' ? (t0.closest('.' + CHIP_CLASS) as HTMLElement | null) : null;
    if (!chip) {
      // 点空白处只收「改公式」那一趟：正在**插**的时候用户多半是进来点一下光标位置
      // （插到哪儿由光标说了算），那一下可不能把浮层连着手打的 LaTeX 一起收掉
      if (texOpen && chipPos !== null) closeTex();
      return;
    }
    const pos = editor.view.posAtDOM(chip, 0);
    const node = editor.state.doc.nodeAt(pos);
    if (!node || node.type.name !== 'iceFormula') return;
    setTex(String(node.attrs.tex ?? ''));
    setChipPos(pos);
    setTexOpen(true);
  };

  /* 垂直对齐：**只有中/底才给 style**（见 `valign` 那条注释）。
     用**一列 flex** 而不是 `padding-top`：`.ice-rf-box` 是「内容矮时与元素等高的那个盒子」，
     flex 的 `justify-content` 挪的是内容块本身，与画布那边一个字都不差的同一套。 */
  const boxVAlign: React.CSSProperties | undefined =
    valign === 'center' || valign === 'end'
      ? { display: 'flex', flexDirection: 'column', justifyContent: valign === 'center' ? 'center' : 'flex-end' }
      : undefined;

  /* 水平对齐：**只有设了才给 style**（见 `align` 那条注释）—— 与 `elementHtml` 那句
     `el.align ? 'text-align:…' : ''` 一一对应，缺省那一位一个字节都不多写。
     ⚠️ 写在**这一个盒子**上（`.blk.txt` 的对应物），不是写进 `.ice-rf-edit`：`text-align`
     是继承的，写在盒子上里面每个 `<p>` 都跟着。 */
  const boxHAlign: React.CSSProperties | undefined = align ? { textAlign: align } : undefined;

  /* **竖排**：与画布那一份（`elementHtml` 的 `.blk.txt`）**逐字同款** —— 不跟的话
     「就地改字时是横的、一失焦变竖的」（所见非所得）。
     ⚠️ 写在 `.ice-rf-box` 上（与上面那两根轴同一处）：`writing-mode` 是**继承**属性，
     里面的 `.ice-rf-edit` 与它下面每个 `<p>` 都跟着竖。
     ⚠️ 缺省 ⇒ undefined，一个字节都不多写。 */
  const boxWriting: React.CSSProperties | undefined = vertical
    ? { writingMode: 'vertical-rl', textOrientation: 'upright' }
    : undefined;

  return (
    <div
      className="ice-rf"
      ref={rootRef}
      /* 高**就是元素那么高**（`h`）：用户口径 2026-10-12「与元素框逐点相同」——
         编辑框**就是**元素框，位置/宽/高全部取模型那一份，编辑层不再带任何占位的东西。
         `maxH`（纸的下沿）是**唯一的例外**，且它是保命的：CSS 里 `height > max-height` 时
         `max-height` 赢不了 `height`（内容是溢出而不是夹住），从前那版靠 `min-height` 才撞出
         这个问题 —— 模型高跟着内容长（`hug: true`，用户口径 2026-10-10）时 `h` 会比纸还高，
         那就会被浏览器「把光标带进视野」把 `.ice-paper`（`overflow:hidden`）**自己滚 1000 多像素**
         （实测 2026-10-10：`paper.scrollTop` 1046，框的屏幕 y 变成负的）—— 纸面上看就是整页错位。
         夹住之后回到设计好的那一档：框停在纸的下沿，多的部分**在框内滚**。
         ⚠️ 行距/字距**只在填了才写**（不填时那条 CSS 里的 1.45 就是缺省，一个字节都不多）。 */
      style={{
        left: x,
        top: y,
        width: w,
        height: maxH === undefined ? h : Math.min(h, maxH),
        /* 🔴 层级**与元素自己那一份逐字同款**（`el.z` 设了才写，见 `z` 那条注释）：
           没设时这一层就没有 `z-index` —— 它在 `.ice-body` 里**按树序**排，而它就插在
           元素自己那一件的后面（见 `ICanvasEditor` 的 `bodyPartsByPage` / `editSlotAfter`）。 */
        zIndex: z,
        fontSize,
        lineHeight: lh || undefined,
        letterSpacing: ls ? `${ls}px` : undefined,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      /* 焦点离开**整个**这一层才收起。三条例外，缺一条都出人命：
         ① 落在层内（公式小窗在里面）—— 老规矩；
         ② 落在**右栏**里（工具整排住在那边，见文件头那条）：没有这一条，在右栏点一下
            「行距」那颗输入框就把编辑框收了；
         ③ 落在 antd 挂到 `body` 上的浮层里（右栏的 `Select` / `InputNumber` 下拉都算）——
            焦点从右栏控件挪进它自己的下拉，`relatedTarget` 在那一瞬间是下拉里的元素。
         ④ 落在 **antd 弹窗**里（右栏的设置窗，例如「选项缩进」）——弹窗挂在 `body` 上，
            不属于右栏；不放行的话，点一下窗口里的下拉，编辑框当场收起、刚选好的那一段也没了。
         ⚠️ 例外只认这四条。点纸面空白处、点别的元素时 `relatedTarget` 是 `null` 或画布里的东西，
            照旧收起（另外「选中的不再是这一件」还有 `ICanvasEditor` 那一头兜底）。 */
      onBlur={(e) => {
        const to = e.relatedTarget as HTMLElement | null;
        if (to && e.currentTarget.contains(to)) return;
        if (to && typeof to.closest === 'function' && (to.closest('.side-panel') || to.closest('.ant-select-dropdown') || to.closest('.ant-dropdown') || to.closest('.ant-modal') || to.closest('.ant-modal-root'))) return;
        cb.current.onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          cb.current.onClose();
        }
      }}
    >
      <style>{RF_CSS + (paraRules ? '\n' + paraRules : '')}</style>

      {/* 🔴 **两根轴的对齐都要在这儿同款**（与 `elementHtml` 那段一一对应）：
          纵向是一列 flex、横向是 `text-align`。不跟的话「打字时看到的」与「收起来之后」
          不是一处 —— 纵向的症状是**一进编辑框字就跳到顶上**，横向的症状是
          **在右栏点左/中/右，编辑框里一动不动，要收起来才变**。
          ⚠️ 各自缺省 ⇒ 那一项是 undefined，一个字节都不多写（两项互不相干，直接摊开）。 */}
      <div
        className="ice-rf-box"
        onClick={pickChip}
        style={
          {
            ...boxVAlign,
            ...boxHAlign,
            ...boxWriting,
            '--ice-rf-pad': `${indentPad}em`,
            '--ice-rf-pad-end': `${indentPadEnd}em`,
            '--ice-rf-first': `${indentFirst}em`,
            '--ice-rf-para': `${Math.max(0, Number(para) || 0)}px`,
            ...(tabEm && tabEm > 0 ? { tabSize: `${tabEm}em` } : {}),
          } as CSSProperties
        }
      >
        <EditorContent editor={editor} />
      </div>

      {/* 🔴 **这一层里只剩这一个浮层**（公式小窗）。B/I/U / 颜色那一排全都搬去了右栏
          （见文件头那条）—— 只有它还留在画布上：它得贴着正在改的那一段字。 */}
      {texOpen ? (
        <div className={'ice-rf-pop ice-rf-tex' + (popUp ? ' ice-rf-pop-up' : '') + (popRight ? ' ice-rf-pop-right' : '')} ref={texPopRef}>
          {/* 这一趟是「插」还是「改」—— 同一份浮层，只有这行字和确认键上的字不一样 */}
          <div className="ice-rf-tex-head">
            {chipPos === null
              ? t('icanvas.formula.title', { defaultValue: '插入公式' })
              : t('icanvas.formula.edit', { defaultValue: '编辑公式' })}
          </div>
          {/* ⚠️ 这一个**不** preventDefault：它就是要拿焦点（要打字）。
              它住在编辑层**里面**，所以拿走焦点不会让编辑框收起。 */}
          <Input.TextArea
            autoFocus
            rows={2}
            value={tex}
            placeholder={t('icanvas.formula.ph', { defaultValue: '公式（LaTeX）' })}
            onChange={(e) => setTex(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.stopPropagation(); closeTex(); }
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); applyTex(tex); closeTex(); }
            }}
          />
          {/* 底下一眼看到排出来的样子：与画布、与导出件**同一份**渲染 */}
          <div className="ice-rf-tex-prev" dangerouslySetInnerHTML={{ __html: tex.trim() ? mathHtml(tex) : '' }} />
          <div className="ice-rf-tex-ops">
            <Button size="small" onClick={closeTex}>
              {t('icanvas.formula.cancel', { defaultValue: '取消' })}
            </Button>
            <Button size="small" type="primary" disabled={!tex.trim()} onClick={() => { applyTex(tex); closeTex(); }}>
              {chipPos === null
                ? t('icanvas.formula.ok', { defaultValue: '插入' })
                : t('icanvas.formula.update', { defaultValue: '确定' })}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
};
