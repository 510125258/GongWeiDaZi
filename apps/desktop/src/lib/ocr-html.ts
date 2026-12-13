/** 画布文档的**外壳与共用渲染原语**。
 *
 *  🔴 **「识别结果 → HTML」那个老渲染器已删除**（2026-10-07）：三型现在都落成**可编辑模型**
 *  （`i-canvas-ocr.ts` 识别 → 模型，`i-canvas-html.ts` 模型 → HTML）。留着一份只画一次的
 *  老路，语义会和模型那条路各说各话（同一个「扩图」两处算、同一张表两套样式）。
 *
 *  留在这里的是**两处消费者共用**的东西：
 *  · `canvasDocHtml` —— 外壳（含沙箱里的控制脚本、元素样式表），`modelDocHtml` 也用它；
 *  · `imageCropBox` —— 「扩图」的唯一算法（模型导入与回原图裁图两条路都用它，见其注释）；
 *  · `renderText` / `mathHtml` / `processTableHtml` / `sanitizeTableHtml` —— 内容渲染原语
 *    （识别来的与手插的走同一套，不然一个能排公式一个排不出来）。
 *
 *  为什么还保持「纯函数」：画布上的一切都是它们摆的，任何一条规则写歪（换行被折叠、
 *  印章丢失、表格边框落到框外）都只在**画出来之后**看得见，而那时已经离代码很远了。
 */

import type { ICanvasImagePad, OcrLayoutBlock } from '@gongweidazi/shared';
import { DEFAULT_IMAGE_PAD } from '@gongweidazi/shared';
import temml from 'temml';

/** 图类块「扩图」的说明在 `imageCropBox` 上（四个数由类型配置给，默认 1.0 = 不扩）。
 *
 *  🔴 **只作用于图类块**。文字/表格块一个都不动 —— 一扩就要出两件事：
 *  ① 块会压到邻块身上；② **文字是贴着框左上角摆的，框一撑字就跟着往外跑**
 *  （接口侧的 `layoutUnclipRatio` 就是这么把整页文字撑歪、顶到页边的，见 §6.5）。
 *  ⚠️ 外扩后要**夹在页面内**（`min/max`），否则框跑到页外，图会被 `.page` 的 `overflow:hidden` 切掉。 */

/** 一个图类块**要从原图裁哪一块**（也就是它**画在哪儿**）：按四边的「扩图」倍数外扩，夹在页面内。
 *
 *  🔴 四个数来自**类型配置**（用户口径 2026-10-07：「加一个扩图，默认值四个方向都为 1.0，
 *  用户可以单独修改四个方向」），**1.0 = 原样不扩**；
 *  `left = 1.12` 表示「左边再往外扩该块宽度的 12%」（`x0 - w × 0.12`），四边各算各的。
 *
 *  ⚠️ 裁的必须是**原图**，不是接口给的那张图 —— 接口那张是**按它自己的框裁好的**
 *  （实测某印章：接口框 `[925,137,1207,351]`，而印章实际范围约 `x820~1235, y75~399`；
 *  框小了一圈 ⇒ 裁出来的图缺了虚线外环），缺的像素只存在**原图**里，扩框重裁才拿得回来。 */
export function imageCropBox(
  b: OcrLayoutBlock,
  pageW: number,
  pageH: number,
  pad: ICanvasImagePad = DEFAULT_IMAGE_PAD,
): [number, number, number, number] {
  const [x0, y0, x1, y1] = bboxOf(b);
  const w = x1 - x0;
  const h = y1 - y0;
  // 页尺寸缺失（接口没给）时不做上限裁剪，免得把框夹成 0
  const mw = pageW > 0 ? pageW : Number.MAX_SAFE_INTEGER;
  const mh = pageH > 0 ? pageH : Number.MAX_SAFE_INTEGER;
  // ⚠️ 取整用**截断**（照参考实现的 `int()`），但**截之前先把浮点尾差擦掉** ——
  //    `1.12 - 1` 在二进制里是 `0.12000000000000001`，`100 × 它 = 12.000000000000002`，
  //    于是 `100 - 它 = 87.99999999999999`，直接 `trunc` 会**白丢一个像素**（该 88 却得 87）。
  //    擦到小数点后 4 位足够（坐标是像素量级），也**不会**把真实的小数悄悄抬成整数。
  const px = (v: number) => Math.trunc(Number(v.toFixed(4)));
  return [
    Math.max(0, px(x0 - w * (pad.left - 1))),
    Math.max(0, px(y0 - h * (pad.top - 1))),
    Math.min(mw, px(x1 + w * (pad.right - 1))),
    Math.min(mh, px(y1 + h * (pad.bottom - 1))),
  ];
}

export interface CanvasPage {
  width: number;
  height: number;
  /** 页内绝对定位的块（已渲染成 HTML 片段） */
  html: string;
}

/** 画布文档自带的**控制脚本**：接父级的缩放指令 + 把页面尺寸报上去。
 *
 *  为什么做在**文档里**而不是父级：预览的 iframe 是 `sandbox="allow-scripts"`（无 `allow-same-origin`），
 *  父级读不到它的 DOM；而这份文档是我们自己生成的，往里面放一段脚本最直接。
 *  （**别为了让父级能读 DOM 而加上 `allow-same-origin`**——那等于取消沙箱，表格那段是接口给的原始 HTML。）
 *
 *  - 父级 → 这里：`{ source, type: 'zoom', value }`
 *  - 这里 → 父级：`{ source, type: 'size', width, height }`（各页里**最大**的那一页；父级据此算适配）
 *
 *  ⚠️ 尺寸从**内联样式**上读（`style.width/height`），不用 `getBoundingClientRect`：
 *  后者会带上 `zoom` 的效果，缩过几轮之后越算越偏。页的几何是我们写进去的，内联样式最准。 */
const CANVAS_SCRIPT = `
<script>
(function () {
  var SRC = 'gongweidazi-canvas'
  var zoom = 1
  function report() {
    var ps = document.querySelectorAll('.page'), w = 0, h = 0
    for (var i = 0; i < ps.length; i++) {
      var pw = parseFloat(ps[i].style.width) || ps[i].offsetWidth || 0
      var ph = parseFloat(ps[i].style.height) || ps[i].offsetHeight || 0
      if (pw > w) w = pw
      if (ph > h) h = ph
    }
    try { parent.postMessage({ source: SRC, type: 'size', width: w, height: h }, '*') } catch (e) {}
  }
  window.addEventListener('message', function (e) {
    var d = e.data
    if (!d || d.source !== SRC || d.type !== 'zoom') return
    if (typeof d.value !== 'number' || !isFinite(d.value) || d.value <= 0) return
    zoom = d.value
    document.body.style.zoom = zoom
    report()
  })
  window.addEventListener('load', report)
  window.addEventListener('resize', report)
  report()
})()
</script>`;

/** 画布**元素**的样式 —— `elementHtml` 产出的那几种块长什么样。
 *
 *  🔴 **一个来源、两处消费**：落盘的画布文档（`canvasDocHtml`）与**编辑态**（`ICanvasEditor`）。
 *  编辑态是 React 直接渲染元素 HTML 的（不走 iframe），它**没有画布文档的 `<style>`** ——
 *  早先就这么出的毛病：编辑态里表格**一条边框都没有**（`.tbl td` 的边框在文档样式表里），
 *  而落盘之后又是对的（WYSIWYG 当场破掉，且不报错）。
 *
 *  ⚠️ 因此这一段必须**全部自带作用域**（`.blk` / `.txt` / `.math`）——
 *  它要被注入进 **app 自己的 DOM**，不带前缀的 `img {}` 会把整个界面的图片撑成 100%×100%。
 *  改动这一段时：**先确认每一条都没裸奔**。 */
export const CANVAS_EL_CSS = `
  .blk { position: absolute; overflow: hidden; font-family: 'SimSun', serif; line-height: 1.45; }
  /* **元素选中要有边框**（用户口径 2026-10-07）：点任意一个块都得看出选中的是哪一个 ——
     文字块只有光标、图和表格块连焦点都没有，靠边框才认得出边界在哪。
     ⚠️ 用 outline **不用 border**：border 占进盒模型会把块撑大、坐标跟着歪；
     outline 画在盒子外面，不参与布局，也不被块自身的 overflow:hidden 裁掉。
     ⚠️ 页面边缘那几个块的 outline 会被 .page 的 overflow:hidden 裁掉一条边——认得出就够了。 */
  .blk:hover { outline: 1px dashed rgba(22,119,255,.45); }
  .blk:focus { outline: 2px solid #1677ff; }
  /* 🔴 **转过的那一件：hover / focus 那一圈要跟着件一起转**（用户口径 2026-10-13
     「鼠标hover的框没有变化，要整体跟着旋转」）。
     根因：outline 画在**外框**上，而外框永远是轴对齐那个盒子 —— 件斜着、框却是正的，
     一眼看着就「不是它」。转过时改画在**内壳**上（内壳就是转过的那一层，尺寸与件逐点相同）
     ⇒ 框跟着一起斜。同一条口径也管 focus（就地改字那一圈）。
     ⚠️ **只认转过的那一件**：[data-el-angle] 只在真转过时写（见 i-canvas-html.ts 的
     ROT_OUTER）⇒ 没转的件一个字节不变、一个像素不挪。
     ⚠️ 内壳 position:absolute 且与件等大、outline-offset 缺省 0 ⇒ 与老那一圈**逐点相同**，
     变的只有「正 / 斜」。 */
  .blk[data-el-angle]:hover, .blk[data-el-angle]:focus { outline: none; }
  .blk[data-el-angle]:hover > div { outline: 1px dashed rgba(22,119,255,.45); }
  .blk[data-el-angle]:focus > div { outline: 2px solid #1677ff; }
  /* 接口给的 block_content **带 \n 换行**，不写 pre-line 两行会被折叠成一行 */
  /* 🔴 **一个折点都没有的长串也要折**（用户口径 2026-10-12 第八十八轮
     「文字组件不自动换行了」）：**pre-line 只定「空白怎么算、硬换行在哪」，折在哪由
     word-break 说了算** —— 而它的缺省值对一长串数字 / 英文单词 / 网址 / 连着的一串标点
     **一个折行机会都不给**，于是这种字一路往右跑，多出来的那截被 .blk 的
     overflow:hidden 当场裁掉（屏幕上就是「不换行」）。
     🔴 量字那一层（i-canvas-text-flow.ts 的 linesOfPlain）**本来就算「填满一行再换」**
     （逐字累加 used，行数 = ceil(used / 每行几个全角)）—— 两边从来不是一把尺子，
     这一条是**把渲染那一半补上**：量出来几行，屏幕上就真排几行。
     ⚠️ 用 break-word（**只在真放不下时才拆**），不用 break-all：英文卷子里的单词照旧整词换行。 */
  .txt { white-space: pre-line; word-break: break-word; }
  /* 🔴 **上标 / 下标**：把浏览器 UA 那套（vertical-align: super ＋ font-size: smaller）
     整个换掉。UA 的 vertical-align: super **会顶高行盒**，而画布的分行位置是
     i-canvas-text-flow.ts 按「一行 = 字号 × 1.45」量出来的 —— 行高一变，屏幕上排出来的行
     与量出来的那几行当场分家（还只在真机上才露）。
     这里（line-height: 0 ＋ position: relative ＋ top/bottom）**只画位移、不动布局**：
     行盒一个像素都不长，量字那把尺子照旧成立。
     ⚠️ 与 CanvasRichField.tsx 的 RF_CSS 里那一段**必须逐字一样**：编辑态复用这整段 CSS
     是另一条路（编辑框自己那条），两处不一致的症状就是「编辑时一个样、收起来另一个样」。 */
  .blk sup, .blk sub { font-size: .65em; line-height: 0; position: relative; vertical-align: baseline; }
  .blk sup { top: -.5em; }
  .blk sub { bottom: -.25em; }
  /* **着重号：三档形状各一个字形**（点 / 圈 / 逗号）。两条来历都写在这儿，别再各试一遍：
     ·
     ·① **为什么不能就用 「dot」 关键字**（第一百三十五轮，用户口径「ick 着重号能否大些」）：
     🔴 浏览器把 text-emphasis: dot 这个关键字画得极小 —— 真机量过（SimSun / 64px 字号）只有
     8×8 ≈ 0.125em，正文里几乎看不见。CSS **没有**「着重号多大」这一位（text-emphasis-size
     早从草案里删了）⇒ 唯一的杠杆是**换字形**：字符串 '●'（U+25CF，SimSun 自带）量到
     24×24 ≈ 0.375em，正好 3 倍，与字之间还留着缝。
     ⚠️ 再大的那几颗（'⬤' / '⚫' / '◉'）会**压到字头上**（量出来的缝是负的），不要。
     ·
     ·② **为什么按形状分三条**（第一百三十六轮，用户口径「着重号支持设置…」的形状那条）：
     形状是**唯一 Word 也跟得上的那一维** —— 「w:em@w:val」 正好有 dot / circle / comma，
     且中文下形状与位置**绑死**（真机量过：dot 与 underDot 渲染出来一模一样，都在字下）。
     所以面板给三档，每一档在画布与导出件里是同一个东西：
       点 dot    → 字下实心点（'●'，0.375em）         Word: w:val=underDot
       圈 circle → 字上空心圈（'○'，U+25CB，0.375em）  Word: w:val=circle
       逗号 sesame → 字上逗号（**sesame 关键字**，0.328em）Word: w:val=comma
       ⚠️ 逗号那一档的值是 **sesame** 不是 comma：comma **不是合法 CSS 关键字**，
       而编辑器那份样式是 JS 设进 DOM 的（「style.cssText」），CSSOM 会把不合法的声明整条丢掉
       ⇒ 点了「逗号」什么都不出现、而且存不住（见 「EmphShape」 那段）。
     ⚠️ 逗号那一档用 「sesame」（中文的ゴマ点，本来就是「、」形）而**不是**字符串 '、'：
     字符串那条路量出来只有 8×8（着重号是按缩小字号画的，而「、」的墨只是它字身左下一小截），
     在画布上会小得跟原来那个默认点一样 —— 正是①要治的病。「sesame」 与 '○' / '●' 一个量级。
     ·
     🔴 **必须 !important**：模型给的是**行内**的 text-emphasis:dot，行内样式压过任何不带
     !important 的规则 —— 少了它这三条一个像素都改不动（阴性对照：去掉 !important 量到 8×8）。
     🔴 **模型照旧只存形状**（text-emphasis:dot|circle|comma ＋ text-emphasis-position）：
     「用哪个字形把它画出来」是**画**的事，老文件打开即跟着变，「RICH_STYLE_OK」 的取值域、
     「docxRunsOf」 的识别、Word 出口三条路各改各的那一处，谁都不靠这三条规则。
     ⚠️ 认**属性子串**而不是类名：那一层 span 没有类名，只认得样式原文。
     🔴 **每条都要写两份选择器（冒号后带空格 / 不带）—— 这不是保险，是必须**：
     画布这份 HTML 是 「innerHTML」 的**原文**（「keepStyle」 归一后冒号后无空格），
     而**编辑器那份是 JS 设进 DOM 的**（ProseMirror 走 「style.cssText」），
     CSSOM 会**重新序列化**成 「text-emphasis: dot; …」（冒号后多一个空格）。
     真机实测（无头 Edge）：「cssText='text-emphasis:dot;…'」 ⇒ 「getAttribute('style')」 回来是
     「'text-emphasis: dot; text-emphasis-position: under;'」，且 「matches('[style*="text-emphasis:dot"]')」
     = **false**。少了带空格那一条，编辑器里就是「圈没放大、逗号是一个字都没有」，
     而收起后画布是对的 —— 正是这一族一直在治的那个「编辑时一个样、收起来另一个样」。
     ⚠️ **三条不能合成一条**（比如拿 [style*="text-emphasis"] 一条管全部）：字形是按形状分的，
     合成一条就只能给一个字形，圈与逗号会一起变成点。 */
  .blk [style*="text-emphasis:dot"], .blk [style*="text-emphasis: dot"] { text-emphasis-style: '●' !important; }
  .blk [style*="text-emphasis:circle"], .blk [style*="text-emphasis: circle"] { text-emphasis-style: '○' !important; }
  .blk [style*="text-emphasis:sesame"], .blk [style*="text-emphasis: sesame"] { text-emphasis-style: sesame !important; }
  /* 🔴 **老的 .tbl table / .tbl td 那两条随老表格一起删了**（2026-10-10，用户口径「表格取代容器」），
     从那以后 **.tbl 这一族一条规则都没有**：用户口径 2026-10-10 「把表格改成布局，只显示虚线
     不需要实际线框，导出的元素使用绝对定位」—— **网格在渲染里根本不存在**，格里的件各自绝对
     定位到纸面（见 i-canvas-html.ts 的 tableLayoutHtml）⇒ 这一段里没有、也不该有任何表格线。
     留着那两条会**两条都咬人**：
     · .tbl td 上那条 1px 实线 #333 会给**每一格**画一条硬编码的深灰线 —— 用户要的是没有线；
     · 那两条**只挂在 .tbl 这个类上**，所以它还是「谁还记得加类名」的那种暗礁。
     ⚠️ 画布上那一层**虚线尺子**（ICanvasEditor 的 .ice-grid）是**编辑态**的覆盖层，样式住在
     src/index.css —— 它**从不进这段 CSS、也从不进导出的 HTML**（有一条款式层的钉子盯着这条）。 */
  /* ⚠️ **必须挂在 .blk 下**：这两条原来是不带前缀的全局规则（img/math），
     而**编辑态要复用这整段 CSS**（见 CANVAS_EL_CSS）—— 不带前缀地注入进 app，
     会把界面里所有的 img 都撑成 100%×100%。画布里的图与公式本来就都在 .blk 里，
     收进作用域之后渲染结果一字不变。 */
  .blk img { width: 100%; height: 100%; object-fit: fill; }
  /* 公式是 MathML（temml 排的），由 WebView2 原生渲染，**不需要任何额外样式表**。
     这一条只把数学字体钉一下：不钉的话会跟着 .blk 的宋体走，公式里的拉丁字母和运算符会很难看。 */
  .blk math { font-family: 'Cambria Math', 'Latin Modern Math', 'STIX Two Math', serif; font-size: 1.06em; }
  /* **排不出来的公式**（上行那段兜底）回落到这里：把 LaTeX 原文显示出来。
     它比红色报错块有用——至少能看出接口给的是什么。 */
  .math { font-family: 'Cambria Math', 'Times New Roman', serif; color: #444; }
  /* **打印/导出 PDF**：屏幕上的灰底、卡片阴影、页与页之间的 20px 边距全是「看」的东西，
     打出来不该有 —— 纸的尺寸由上面的 .page 给，打印机照它出纸。
     ⚠️ break-after:page 是「一页一个 .page 元素」那句契约在纸面上的兑现：
     少了它，多页画布会被打成**连在一起的一长条**（屏幕上完全看不出来）。 */
`;

/** 把若干页拼成一份完整的、自包含的 HTML 文档（落盘的就是它）。
 *
 *  `island` 是给**编辑态**用的：i 族画布会把元素模型以一段 JSON 附在文档里
 *  （见 `i-canvas-html.ts`），预览/分享/导出仍然只读上面那堆渲染好的 HTML。
 *  识别那条链**不传它** —— 转出来的画布是只读产物，没有模型可编。 */
export function canvasDocHtml(title: string, pages: CanvasPage[], island = ''): string {
  const body = pages
    .map(
      (p) =>
        `<div class="page" style="width:${p.width}px;height:${p.height}px">${p.html}</div>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
  body { margin: 0; background: #f2f2f2; }
  /* 🔴 **这一段样式是一条 JS 模板字符串**：CSS 注释里**绝对不许出现反引号** ——
     一个反引号就把模板字符串截断，整个模块编译不过（今天为此栽了三回）。
     引 CSS 属性名时直接写，别加反引号。 */
  .page { position: relative; background: #fff; margin: 20px auto; box-shadow: 0 2px 14px rgba(0,0,0,.2); overflow: hidden; }
${CANVAS_EL_CSS}
  @media print {
    body { background: #fff; }
    .page { margin: 0 auto; box-shadow: none; break-after: page; }
    .page:last-child { break-after: auto; }
  }
</style></head>
<body>
${body}
${island}
${CANVAS_SCRIPT}
</body></html>`;
}

/* ------------------------------- 内部 ------------------------------- */

function bboxOf(b: OcrLayoutBlock): [number, number, number, number] {
  const a = b.block_bbox ?? [0, 0, 0, 0];
  return [Number(a[0]) || 0, Number(a[1]) || 0, Number(a[2]) || 0, Number(a[3]) || 0];
}

/** 表格 HTML：先清洗，再**只对文本节点**做公式与换行处理（标签一个都不动）。
 *
 *  ⚠️ 切分按 `/(<[^>]*>)/` 拆「标签 / 文本」两类——输入是接口给的 `<table>`，
 *  不是任意 HTML，这个粒度够用；上一步的清洗已经把能执行的东西拿掉了。 */
export function processTableHtml(html: string): string {
  return sanitizeTableHtml(html)
    .split(/(<[^>]*>)/)
    .map((seg) => (seg.startsWith('<') ? seg : tableCellText(seg)))
    .join('');
}

/** 一段文字 → **按换行切开**（切法只有这一处）。
 *
 *  ⚠️ **两种换行都要认**：**字面 `\n`**（识别那条链给的正文里就是这两个字符）与真换行。
 *  切完各出口自己拼：画布/DOCX 那边拼 `<br>`（HTML 里换行本来不成立），
 *  Excel 那边拼**真换行**（openpyxl 的 `wrap_text` 靠它断行）。各拼各的，但**切法共用一处** ——
 *  各切各的正是用户报的那个现象：画布上好好的，导出件里印出字面的 `\n`。 */
export function textLinesOf(t: string): string[] {
  return String(t ?? '').split(/\r?\n|\\n/);
}

/** 单元格里的一段纯文本。
 *
 *  ⚠️ **不转义**：接口给的就是 HTML 片段，单元格里已经带着实体（`&amp;` 之类），
 *  再转一遍会变成 `&amp;amp;` 显示出来。要防的注入在 `sanitizeTableHtml` 那一步做过了。
 *  ⚠️ 换行两种都要认（见 `textLinesOf`）—— 单元格里没有 `pre-line`，字面 `\n` 也不成立，
 *  两者都得换成 `<br>` 才看得见。 */
function tableCellText(t: string): string {
  if (!t) return t;
  return textLinesOf(t)
    .map((part) => segmentsHtml(mathSegments(part), false))
    .join('<br>');
}

/** 划出「这一段里哪些是公式」——**画布与三个导出出口共用同一条规则**。
 *
 *  🔴 为什么必须是**这一份**、而不是各出口自己再判一遍：判据有两条都不显然 ——
 *  ① `$...$` 定界（服务端常常**不给**定界符，所以还有第 ② 条）；
 *  ② 非中文的片里带 `\ ^ _ { }` 就当公式（逐行判：坏一行不带坏一片）——
 *     **手打的填空线除外**（一整片只有 `_`、或两个 `_` 连着 ⇒ 本来就不是 LaTeX，
 *     见下面 `plainSegments` 的 `blankLine`）。
 *  出口各写一套的话，结果就是「画布上排成公式、导出件里冒出源码」——用户报的正是这个。
 *
 *  ⚠️ 相邻的文字片会被**并回去**（判据是逐片判的，产出不必逐片）。
 */
export type MathSegment = { kind: 'text'; value: string } | { kind: 'math'; value: string };

/** 串里**每一对 `$..$`** 占的区间 `[起, 止)`（两头那个 `$` 算在内）。
 *
 *  🔴 配对规则**只有这一条**：排公式（`mathSegments`）、切续排（`i-canvas-rich` 的 `mathSafeCut`）、
 *  切词（同文件的 `tokensOf`）都读它。各写各的正是那个 bug 的成因 —— 切词那边不知道公式的边界，
 *  把公式里的 `<` 当成了标签的开头，从那儿一刀切下去，`$..$` 在切口上断开：左边那个 `$` 落单、
 *  后面每一个 `$` 都跟错了邻居，屏幕上是「一半源码 + 一半乱排」。
 *  ⚠️ 不跨行、不嵌套（`[^$\n]+`）：一条公式被换行劈成两行时，两个 `$` 各自落单。 */
export function mathPairs(text: string): [number, number][] {
  const out: [number, number][] = [];
  const re = /\$[^$\n]+\$/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push([m.index, m.index + m[0].length]);
  return out;
}

export function mathSegments(text: string): MathSegment[] {
  const out: MathSegment[] = [];
  /** 文字片并回去 */
  const pushText = (v: string) => {
    if (!v) return;
    const last = out[out.length - 1];
    if (last && last.kind === 'text') last.value += v;
    else out.push({ kind: 'text', value: v });
  };
  const pushPlain = (src: string) => {
    for (const seg of plainSegments(src)) {
      if (seg.kind === 'math') out.push(seg);
      else pushText(seg.value);
    }
  };

  let i = 0;
  for (const [a, b] of mathPairs(text)) {
    if (a > i) pushPlain(text.slice(i, a));
    out.push({ kind: 'math', value: text.slice(a + 1, b - 1) });
    i = b;
  }
  if (i < text.length) pushPlain(text.slice(i));
  return out;
}

/** 片段 → HTML。`escape=false` 给表格单元格用：那里的输入本来就是 HTML（标签不能转义掉）。 */
export function segmentsHtml(segs: MathSegment[], escape: boolean): string {
  return segs.map((s) => (s.kind === 'math' ? mathHtml(s.value) : escape ? escapeHtml(s.value) : s.value)).join('');
}

/** 没有 `$` 定界的那部分：逐行、按中英文切，非中文且带公式记号的那片当公式。
 *
 *  ⚠️ **逐行切**（换行是边界，但要**原样留着**——块的 `white-space: pre-line` 靠它断行）。
 *  不逐行的话，一整片西文（实测是「A. … B. … C. … D. …」那几行）会被当成**一段**送去排，
 *  其中任意一个 `\{` 就把整片拖下水；逐行之后每行各自判定，坏一行不带坏一片。
 *
 *  🔴 **例外**：一整片只有 `_`（可夹空白），或片里有两个连着 `_` / `^` 的，**不算公式** ——
 *  手打的填空线落在这一种形状里，而那两种写法在 LaTeX 里本来就不成立（见 `blankLine`）。 */
function plainSegments(seg: string): MathSegment[] {
  const out: MathSegment[] = [];
  for (const line of seg.split(/(\n)/)) {
    if (line === '\n') {
      out.push({ kind: 'text', value: '\n' });
      continue;
    }
    let i = 0;
    while (i < line.length) {
      const isCjk = CJK.test(line[i]);
      let j = i;
      while (j < line.length && CJK.test(line[j]) === isCjk) j++;
      const piece = line.slice(i, j);
      i = j;
      // 落单的 `$`（配对错位留下的残渣）丢掉。判据**故意卡得很窄**：只有「这一片去掉空白后
      // 就是一个 `$`」才算数 —— 正文里真写的美元符号（`$5`、`5$`）永远带着别的东西，不会被误伤。
      if (piece.trim() === '$') continue;
      /* 🔴 **一整串下划线不是公式**（用户口径 2026-10-13：「文本中使用 shift 加上减号生成的下划线
         被识别成了公式」）。规则②（下面那一行）是为**服务端不给 `$` 的 LaTeX** 写的，而 `_` 与 `^`
         在 LaTeX 里是**上下标算符** —— 两边都得有操作数才成立。手打的填空线两条都不成立：
         · **整片只有 `_`**（可以夹空白）：`____`、`__ __` —— 一个操作数都没有；
         · **两个 `_`（或 `^`）连着**：TeX 里 `a__b` 直接报 Double subscript，本来就不是合法写法。
         ⚠️ **带 `\` 的片一律不拦**（反斜杠是无歧义的 LaTeX 信号）：`\{x \mid …\}` 这类照旧走规则②。
         不拦的后果分两档：画布上这一片 `temml` 排不了 ⇒ 落进 `.math` 兜底（换成 Cambria Math、
         发灰 —— 屏幕上看着就是「成了公式」）；**Word 出口更重**：它落成真公式对象（`m:oMath`），
         而 `latex_omml` 把那串下划线几乎全吃掉（实测 21 个只剩 2 个）。 */
      const blankLine = !piece.includes('\\') && (/^[_\s]+$/.test(piece) || /__|\^\^/.test(piece));
      const looksMath = !isCjk && !blankLine && /[\\^_{}]/.test(piece) && piece.trim().length > 0;
      // 判成公式的片，把**紧贴首尾**的 `$` 也去掉再送排（同上，只有首尾贴着的才去）
      out.push(looksMath ? { kind: 'math', value: piece.replace(/^\$+|\$+$/g, '') } : { kind: 'text', value: piece });
    }
  }
  return out;
}

export function renderText(text: string): string {
  return segmentsHtml(mathSegments(text), true);
}

/** 一段 LaTeX → MathML（temml）。**排不了就原样显示源码**，不抛、不吞。
 *
 *  为什么要有兜底：上游的「公式」里混着根本不是公式的东西（实测有整段选项被 `$` 误配对吞进来）。
 *  那种输入 temml 会回一个 `.temml-error` 的标红 span——直接放进画布上等于给用户看一堆红色乱码，
 *  还不如把原文老老实实显示出来。 */
export function mathHtml(tex: string): string {
  const t = tex.trim();
  if (!t) return '';
  try {
    const ml = temml.renderToString(t);
    // temml 默认不抛，排不了时回一个带 `temml-error` 类的 span（见上面）
    if (ml && !ml.includes('temml-error')) return ml;
  } catch {
    // 落到下面的源码兜底
  }
  return `<span class="math">${escapeHtml(tex)}</span>`;
}

const CJK = /[⺀-鿿　-〿＀-￯]/;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 表格 HTML 白名单清洗：去掉 `<script>` / `<style>` / `<iframe>` 与所有 `on*` 属性、
 *  以及 `javascript:` 链接。
 *
 *  **不是**一个通用 sanitizer（那种东西自己就是漏洞源），只针对「上游给的 `<table>`」这一种输入：
 *  它要么是一张表，要么是垃圾。清完再嵌。 */
export function sanitizeTableHtml(html: string): string {
  return html
    .replace(/<\s*(script|style|iframe|object|embed|link|meta)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|link|meta)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*("|')\s*javascript:[^"']*\2/gi, '$1="#"');
}
