/** **长文按栏续排**：一件文字比一栏还高时，把它在栏底切开，剩下的接到下一栏（再下一栏、
 *  下一页）—— 就是 Word 里那段字自己流过去的样子。
 *
 *  ## 为什么这一层是**估**出来的行高
 *
 *  `reflow` 是**纯函数**（不进 DOM、可单测、模型层唯一说了算的地方），所以这里量不了真实的
 *  行盒。但 `.blk` 的排版规则是**死的**（`ocr-html.ts` 的样式表）：
 *  `font-family:'SimSun'` + `line-height:1.45` + `.txt{white-space:pre-line}` —— 于是
 *  **行高 = 字号 × 1.45**、**宋体里 CJK 一个字符正好一个字号宽**，两样都能算准。
 *  ⚠️ 样式表在 `ocr-html.ts`，行高常数在这一份里（`TEXT_LINE_RATIO`）—— 改那边要改这里。
 *
 *  ⚠️ **单件可以覆盖**：件上有**行距**（`lh`，倍数）与**字距**（`ls`，px）时按件算
 *  （{@link ICanvasTypo}）—— 行距改行高、字距改折行，两条都会顶到框高，所以量宽/量高/切分
 *  三条路都得认它。**两个都不填 = 上面那套老口径，逐位不变**（阴性对照，见 `ICanvasTypo`）。
 *
 *  ⚠️ **估高了会少放字**（栏底留一条缝，看得见、不丢内容），**估低了会多放字**
 *  （多出来的字越过框底，而 `.blk` 是 `overflow:hidden` ⇒ **直接被裁掉**）。
 *  所以西文那半按 0.5em 算时宁可再保守一点 —— 丢字是不可接受的，留缝是可接受的。
 *
 *  ## 公式原子是**量**出来的（`formulaLinePx`）
 *
 *  行内公式（`$..$`，`temml` 排成 MathML）**不走上面那套字宽口径**：`\dfrac` / `pmatrix` /
 *  `cases` 这类会把它所在的那**一行**整体撑高，而「一行 = 字号 × 1.45」对此一无所知 ——
 *  框高估矮，多出来的那截被裁（真机实测 @14px：`\dfrac{a}{b}` 排 28px，模型只当 21px）。
 *  所以公式那一行的高是**离屏真量**的，量不到（Node / jsdom）就回落成 `字号 × 1.45`
 *  ——**回落值正是改这一条之前的老数**，于是既有单测一动不动。
 *  ⚠️ 量出来只会**更长**（`Math.max(一行高, 原子高)`），不会缩。
 *  🔴 **按「每一行自己的高」相加，不是按公式逐个相加**（2026-10-10 同一轮的第二个错）：
 *  一行里三个公式**只会把那一行撑到最高的那个**，逐个相加会算三遍 ⇒ 框比内容高（底下一条缝）。
 *  量公式那块离屏盒还必须**与 `.blk math` 同款**（`mathWrap`：`Cambria Math` + `1.06em`）——
 *  不套那一层量出来**恒短 6%**，症状是框底把最后一行的分数**裁掉**（第 6 题那个）。
 *  这两条凑一起才是「估高 ≈ 真排」：`i-canvas-text-flow.spec.ts` 里 `setFormulaHeightProbe`
 *  那个口子就是钉它们的。
 *
 *  **宽也一样是量出来的**（2026-10-10 第五十八轮：用户报「高度自适应下方间距还挺大」）。
 *  模型里公式存的是 **LaTeX 源码**，而源码字符数比它排出来的 MathML **宽好几倍**
 *  （真机实测：`$ (\frac{\pi}{2},\pi) $` 源码 22 个字符按 0.5em 折出 154px，屏幕上那个
 *  `<math>` 只有 35px）⇒ 一行里公式一多，逐字折算的老口径就以为放不下、**白折一行**，
 *  框高跟着多整整一行，而 `.blk` 是 `overflow:hidden` ⇒ 那就是用户看到的**框底那条缝**。
 *  所以**宽**也走离屏真量（{@link formulaWidthPx}），量不到（Node / jsdom）就回落成逐字折算
 *  ——回落值正是老口径，于是既有单测一动不动。
 *
 *  **空白也一样**（2026-10-10 同一轮）：`.blk.txt` 是 `pre-line`，一串空格只算一个、行首与行尾
 *  那一串整个不算，而逐字折算把**每个**空格都按 0.5em 数 —— AI 生成的卷子里 `$..$` 两边
 *  到处是双空格，一份卷子攒出几十像素，又是一条**白折的行**（真机逮到第 5 题：672 → 637，
 *  屏幕上真排 634.9）。三条规矩都在真机上量过，见 {@link runEm}。
 *
 *  ## 谁在切：**用户画的框**，不是这一层（2026-10-12 第八十七轮的口径翻转）
 *
 *  🔴 从前这里还有一条 `splitForColumns`：按栏/页预算**自动切开**、**凭空冒出新的框**，
 *  次序按版面坐标定。用户口径把它整个否掉了：
 *
 *  > 文字组件不要自动流到下一页，默认超出后截断，可以通过多个文字组件建立连通的关系实现流动
 *
 *  所以现在：**框是用户画的、几个就是几个**；装不下的字由 `.blk{overflow:hidden}` 当场裁掉
 *  （框高恒等于用户给的 `h` —— 见 `i-canvas-flow.ts` 的 `autoSizedEl`）；想让它接着排，
 *  用户自己再画一个框、把前一个的**连通把手**拖上去（{@link ICanvasTextEl.contNext}）。
 *  这一层只剩**量**（宽/高/切点）与**分**（{@link distributeChains}，顺用户拖出来的链把字分下去）。
 *
 *  ## 链
 *
 *  `A.contNext = B` ⇒ A 装不下的字流进 B。**方向由手拖定，不看位置**；
 *  **末件吞下全部剩余** ⇒ 模型里一个字不丢（屏幕上裁掉），删掉链首字也还在。
 *  链的写动作（连通 / 断开 / 删件补缺口）全在 `i-canvas-chain.ts` 里收口 ——
 *  这一份只**读**（`chainsOf`）。
 */

import { autoModeOf, paraFlowOf, paragraphIndentOf, textSizeOf, type ICanvasDocModel, type ICanvasEl, type ICanvasParaIndent, type ICanvasTextEl } from './i-canvas-model';
// 文字件里的 `text` 是**模型形富文本**（可带 `b/i/u/s` 与 `span`）。这一层只做两件事：
// 量宽高一律投到**纯文本投影**上算（标签不算宽度、`<br>` 才是换行），切分用 `splitRich`
// 保证两半各自标签闭合。**算术一个字没改** —— 变的只是「算的那串字」从哪儿来。
import { plainOf, splitRich, tokensOf } from './i-canvas-rich';
// 公式原子的**配对规则**与**排版**都从 `ocr-html.ts` 拿（`mathPairs` 是全仓唯一那条配对规则，
// `mathHtml` 是画布上真正渲染用的那份 MathML）—— 这一层**不自己认 LaTeX**。
import { mathHtml, mathPairs } from './ocr-html';
// 文字链那套（谁接谁、断开、删件补缺口）**单独一个模块**（第八十七轮）：这一层只**读**它
// （`distributeChains` 顺链分配），写链的动作全在 `i-canvas-chain.ts` 里收口。
// ⚠️ 方向不能反过来 —— 那一份只 import `i-canvas-model.ts`，这一份 import 它，不成环。
import { chainsOf } from './i-canvas-chain';
// 深树写口（第一百二十轮）：分配结果要能写进表格的格子里（见 `distributeChains` 尾那一段）。
import { editDeep } from './i-canvas-tree';

/** 行高倍数。**与 `ocr-html.ts` 里 `.blk` 的 `line-height:1.45` 是同一个数** —— 改一处要改两处。 */
export const TEXT_LINE_RATIO = 1.45;

/** 一个文字件在这一层的**排版参数**：行距倍数与字距（px）。
 *
 *  🔴 **两个都不填 = 老行为**（行高 = `字号 × {@link TEXT_LINE_RATIO}`、字距 0）：
 *  老 `.ick` 里没有这两个字段，于是这**每一个数**都要**逐位不变** —— 这是这一改的**阴性对照**
 *  （估高/估宽这一层靠的就是「不填时表达式与从前一字不差」，见文件头「宁可估高」那条）。
 *  ⚠️ 它们同时改**折行**（每个字多占一点 ⇒ 一行少放几个）与**行高**（行距），
 *  所以量宽、量高、切分三条路都得认它，漏一条就是「框裹不住字 ⇒ 被 `overflow:hidden` 裁掉」。 */
export interface ICanvasTypo {
  lh?: number;
  ls?: number;
  /** **段间距 / 左缩进 / 首行缩进 / 悬挂缩进**（用户口径 2026-10-13 第一百二十二轮）——
   *  与 {@link ICanvasTextEl.para} / `.indentLeft` / `.indent` / `.hang` 一一对应，缺省 0。
   *
   *  🔴 **单位不都一样**（照模型那一份）：`para` 是 **px**，缩进那三位是**字**（em）——
   *  缩进天然跟着字号走（「空两格」），而段与段之间那道缝是个绝对高度。
   *
   *  🔴 **「一段」＝ 一个 `\n`**（用户口径原话「每个换行＝一段」）—— 投影里那些换行切出来的
   *  就是段，与 `linesOfPlain` 里那个 `flush()` 的边界**是同一个**（那边早就在按段收了）。
   *
   *  ⚠️ **四位都是 0 ⇒ 下面四条算式逐位不变**（存量 `.ick` 的框高 / 切点 / 自动宽全靠它）：
   *  · `left`（= `indentLeft + hang`）是**每一行**都窄这么多 ⇒ 等价于把量字用的宽换成 `w − left × 字号`；
   *  · `first`（按 Word 那一句：只给 hang ⇒ `−hang`，否则 `indent`，**可为负**）只改**每段第一行**
   *    ⇒ 靠「段首把已用量预置成 `first` 个全角」实现；
   *  · `para` 不改行数，只在**段与段之间**多算这么高（见 `inlineHeightPx`）。 */
  para?: number;
  indentLeft?: number;
  indentRight?: number;
  indent?: number;
  hang?: number;
  paraIndent?: Record<number, ICanvasParaIndent>;
  /** **制表位**（字）：`\t` 走到下一个制表位（与 CSS `tab-size` 同一句）。 */
  tabSize?: number;
  /** 自定义停靠点（字，升序）；给了就优先于 `tabSize` 的等距停靠。 */
  tabStops?: number[];
}


/** 从当前位置 `used`（字）走到下一个制表位之后的已用量。 */
function nextTabStop(used: number, stops: readonly number[] | undefined, tabEm: number): number {
  if (stops && stops.length) {
    const s = stops.find((v) => v > used + 1e-6);
    if (s !== undefined) return s;
  }
  if (tabEm > 0) return tabEm * (Math.floor(used / tabEm) + 1);
  return used + 0.5; // 老口径：\t 当半个全角
}

/** 这一串字的**行高**（px）。`lh` 不填（或 ≤0，那是没意义的输入）就走 {@link TEXT_LINE_RATIO}。 */
function lineHOf(fontPx: number, lh?: number): number {
  return fontPx * (lh && lh > 0 ? lh : TEXT_LINE_RATIO);
}

/** **全角**字符（宋体里占一个字号宽）。
 *
 *  三块：(1) CJK 汉字/标点、假名、韩文、全角字母数字；(2) **U+2000 以上那些「宋体里当全角画」
 *  的符号块** —— 圈号 ①-⑳、罗马数字 Ⅰ Ⅱ、数学符 ∑ √ ∠ ∵、几何 ■ ○ ●、箭头 → —— 试卷里
 *  满纸都是这几样，**数漏一个就是估窄一个字号宽**（真机逮到过：`w=65` 而真实 77）；
 *  (3) Latin-1 里那几个中文字体印成全角的 `° ± · × ÷`。
 *
 *  ⚠️ **宁可估宽，不能估窄**：估宽了框右边多一条白（看不见），估窄了字会折行、折出来的行落到
 *  框外被 `overflow:hidden` 裁掉（丢字）。ASCII 拉丁字母与数字仍是半个字号 —— 这条不动，
 *  英文卷子靠它。 */
const FULL_WIDTH = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u00b0\u00b1\u00b7\u00d7\u00f7\u2000-\u206f\u20a0-\u20cf\u2100-\u214f\u2150-\u218f\u2190-\u21ff\u2200-\u22ff\u2300-\u23ff\u2460-\u24ff\u25a0-\u25ff\u2600-\u26ff\u2700-\u27bf]/;

/** 一个字符占**几个字号宽**：全角 1、西文/数字/半角标点 0.5。 */
export function charEm(ch: string): number {
  return FULL_WIDTH.test(ch) ? 1 : 0.5;
}

/* ------------------------------ 公式原子有多高 ------------------------------ */

/** 量公式用的一块离屏盒子（惰性建，只建一次 —— 每次量都挂/摘一个节点太贵）。 */
let mathProbe: HTMLDivElement | undefined;
/** 量过的公式高（`字号|LaTeX` → px）。一份卷子里同一个公式反复出现，这一层省下大半。 */
const formulaCache = new Map<string, number>();

/** 单测用的**量高替身**（真机上永远是 `undefined`）—— 与 {@link setFormulaWidthProbe} 同一路。
 *
 *  🔴 为什么非留这个口子：jsdom 里 `getBoundingClientRect().height` 恒 0 ⇒「公式把那一行撑到
 *  多高」在单测里根本走不到真量那一步，于是**「一行里三个高公式只算一次」这条规矩没法钉住**
 *  —— 而那正是 2026-10-10 用户报上来的那个裁切。 */
let formulaHeightForTest: ((tex: string, fontPx: number, lh?: number) => number) | undefined;

/** 把 `<math>` 套进一层**与 `.blk math` 同款**的 `<span>` 里再量。
 *
 *  🔴 `.blk math { font-family: 'Cambria Math'…; font-size: 1.06em }` 是**挂在 `.blk` 下**的
 *  （见 `ocr-html.ts` 的 `CANVAS_EL_CSS`），而两块探针都挂在 `body` 上、**够不着** ——
 *  不套这一层，量出来的公式**恒短 6%**。真机实测 2026-10-10（第 6 题那四个选项的分数）：
 *  不套 ⇒ 22.2px，套上 ⇒ 23.1px，而屏幕上真排 **23.1px**。
 *  ⚠️ 量**宽**与量**高**两处**必须用同一个壳** —— 一处套一处不套，就是「宽量对了、高矮一截」
 *  这种谁都不容易看出来的偏差（当初量高就没套，症状是开了自适应的件**底边把最后一行的
 *  分数裁掉**，而宽那边一直是对的）。
 *  🔴 壳上那句 `line-height:normal` **不是可有可无**（2026-10-10 第三趟逮到的）：
 *  壳是个**普通行内盒**，跟着探针的 `1.45` 走的话它自己就撑到 `14 × 1.06 × 1.45 = 21.52`
 *  —— **比一行（20.3）还高**，于是量出来的「行盒」对**每一个**公式都恒等于 21.52，
 *  比一行矮的公式全被当成撑高了 1.2px。真机上 `.blk math` 那一条里 `math` 算出来的
 *  `line-height` 是 `normal`（不是继承下去的 20.3px），壳必须**跟着一样**才量得准。 */
function mathWrap(html: string): string {
  return (
    "<span style=\"font-family:'Cambria Math','Latin Modern Math','STIX Two Math',serif;" +
    'font-size:1.06em;line-height:normal">' +
    html +
    '</span>'
  );
}

/** 一个公式原子（`$..$` 里那段 LaTeX）**排出来**占几行高（px，含它自己那一行）。
 *
 *  🔴 为什么非得真量：`.blk` 里的公式是**行内**的，`\dfrac` / `pmatrix` / `cases` 这类会把
 *  **那一行**整体撑高 —— 而模型高是按「一行 = 字号 × 1.45」估的（{@link TEXT_LINE_RATIO}），
 *  于是行高估矮、框高跟着估矮，多出来的那截被 `.blk` 的 `overflow:hidden` **裁掉**
 *  （真机实测 @14px：纯文字一行 20px，而 `\dfrac{a}{b}` 排到 28px、3 行 pmatrix 排到 56px，
 *  模型却只当一行 21px 算 ⇒ 裁掉七八像素）。
 *
 *  ⚠️ **回落是必须的，而且回落值 = 改这一条之前的老数**（`fontPx × 1.45`）：Node / jsdom 里
 *  `getBoundingClientRect().height` 恒 0（量不出字形），回落之后既有单测的数值**一个都不动**、
 *  单测仍然确定性。而且回落只被**真量到的、更高的**结果超过 ⇒ 这条只会**长高**、不会缩。
 *  ⚠️ 离屏盒子的样式**必须与 `.blk` 一致**（`SimSun` / 1.45 / `math` 1.06em，见 `ocr-html.ts`
 *  的 `CANVAS_EL_CSS`）—— 那边一改，这里要跟着改，否则量出来的高与画布上排的不是一回事
 *  ——那个 `1.06em` 由 {@link mathWrap} 一处套上。 */
function formulaLinePx(tex: string, fontPx: number, lh?: number): number {
  const fallback = lineHOf(fontPx, lh);
  if (formulaHeightForTest) return Math.max(fallback, formulaHeightForTest(tex, fontPx, lh));
  if (typeof document === 'undefined') return fallback;
  const key = `${fontPx}\u0000${lh ?? ''}\u0000${tex}`;
  const hit = formulaCache.get(key);
  if (hit !== undefined) return hit;
  const html = mathHtml(tex);
  if (!html) return fallback;
  if (mathProbe === undefined) {
    mathProbe = document.createElement('div');
    mathProbe.setAttribute('aria-hidden', 'true');
    // 缩到屏幕外但**照常排版**（`display:none` / `visibility:hidden` 量不到高）
    mathProbe.style.cssText =
      'position:absolute;left:-99999px;top:0;pointer-events:none;' +
      "font-family:'SimSun',serif;line-height:1.45;white-space:pre-line;";
    document.body.appendChild(mathProbe);
  }
  mathProbe.style.fontSize = `${fontPx}px`;
  mathProbe.style.lineHeight = String(lh && lh > 0 ? lh : TEXT_LINE_RATIO);
  mathProbe.innerHTML = mathWrap(html);
  // 🔴 **量的是整个探针盒（= 那一行的行盒），不是那个 `<math>` 元素**（2026-10-10 第三趟）：
  //    行盒与公式自己**不是一个数** —— 真机实测（14px）：
  //      · `\{2,3\}`（自己 14） ⇒ 行盒还是 **20.3**（= 一行，撑不动）
  //      · `(\pi,\frac{3\pi}{2})`（自己 23.14） ⇒ 行盒 **23.14**（撑动了，数一样）
  //      · `f(x)=7\sin(x-\frac{\pi}{6})`（自己 21.14） ⇒ 行盒 **22.45** —— **差 1.31**
  //    最后一档就是量元素量不到的那一截：那一行是**文字 + 公式**，行盒按「最高的上行 +
  //    最低的下行」拼出来，偏偏比公式自己高。第 4 题（`4ie`）正是这一档 —— 量元素估 45、
  //    屏幕上真排 **45.59**，那 0.59 被 `overflow:hidden` 裁掉（用户报的「自适应后底部被截」）。
  //    ⚠️ 字距（`ls`）不进探针：这一块量的是**高**，探针盒也不可能折行。
  //    ⚠️ 行距（`lh`）只进**回落值**：真量到的是**行盒**的高，行距已经含在探针的 strut 里。
  const box = mathProbe.getBoundingClientRect().height;
  const out = box > 0 ? Math.max(fallback, box) : fallback;
  if (formulaCache.size > 2000) formulaCache.clear(); // 简单上限：别跟着文档越长越大
  formulaCache.set(key, out);
  return out;
}

/** 一串投影里**每一个公式原子**（起点下标 → 它排出来多高，px）。
 *
 *  ⚠️ 下标就是公式的 `$`（`mathPairs` 的区间两头含 `$`）；配对规则只有 `mathPairs` 一条，
 *  这一层不自己认 LaTeX。
 *  🔴 **「公式把那一行撑多高」的两处消费者共用它**：{@link linesOfPlain} 的逐行回调（估高）
 *  与 {@link splitTextAtHeight}（切点）。两处各量各的话，切点会与框高分家。 */
function formulaTopsOf(text: string, fontPx: number, lh?: number): Map<number, number> {
  const out = new Map<number, number>();
  for (const [a, b] of mathPairs(text)) out.set(a, formulaLinePx(text.slice(a + 1, b - 1), fontPx, lh));
  return out;
}

/* ------------------------------ 公式原子有多宽 ------------------------------ */

/** 量**宽**用的一块离屏盒子（与量高那块分开：这块要 `inline-block` 收缩到内容宽，
 *  块盒量出来恒是满宽、量不出「这个公式自己要多宽」）。 */
let mathProbeW: HTMLDivElement | undefined;
/** 量过的公式宽（`字号|字距|LaTeX` → px）。同 {@link formulaCache}：一份卷子里同一个公式反复出现。 */
const formulaWCache = new Map<string, number>();

/** 单测用的**量宽替身**（真机上永远是 `undefined`）。
 *
 *  🔴 为什么非留这个口子：真机量得到宽，**jsdom 里量不到**（`getBoundingClientRect().width`
 *  恒 0）⇒「按渲染宽折算」这条路在单测里根本跑不到。装上替身之后
 *  「同一段文字、同一个宽，有公式时估几行」才能被钉住（见 `i-canvas-text-flow.spec.ts`）。
 *  ⚠️ **只给单测用**：应用代码一处都不许调它（真机上那条路是真量，替身会把它盖掉）。 */
let formulaWidthForTest: ((tex: string, fontPx: number, ls: number) => number | null) | undefined;

/** 装上 / 卸下上面那个替身（卸下传 `null`）。**只给单测用**，应用代码一处都不许调。 */
export function setFormulaHeightProbe(fn: ((tex: string, fontPx: number, lh?: number) => number) | null): void {
  formulaHeightForTest = fn ?? undefined;
}

/** 装上 / 卸下上面那个替身（卸下传 `null`）。 */
export function setFormulaWidthProbe(
  fn: ((tex: string, fontPx: number, ls: number) => number | null) | null,
): void {
  formulaWidthForTest = fn ?? undefined;
}

/** 一个公式原子（`$..$` 里那段 LaTeX）**排出来有多宽**（px）。量不到 ⇒ `null` = 按源码字数折算。
 *
 *  🔴 这条是「框底那条缝」的正主：这一层量宽/数行一直是**逐字符**折的（{@link charEm}：
 *  全角 1、西文 0.5），而公式存的是 **LaTeX 源码** —— `$ (\frac{\pi}{2},\pi) $` 的 22 个源码
 *  字符折出 154px，屏幕上那个 `<math>` 只有 **35.1px**（真机实测 2026-10-10）。
 *  于是「A. $..$ B. $..$ C. $..$ D. $..$」这种一行四个公式的选项行，估出来 786px > 框宽 668px
 *  ⇒ **白折一行** ⇒ 框高估 70 / 真实 45.6（底下一条 24px 的缝，用户就是这么报上来的）。
 *  ⚠️ **只动公式那几段**：没有公式的串一个字符都不走它（空白的折算见 {@link runEm}，
 *  那是另一条独立的规矩）。
 *
 *  ⚠️ **离屏盒子的样式必须与画布上的公式一致**：`ocr-html.ts` 里那条 `.blk math`
 *  （`Cambria Math` 一族 + `font-size:1.06em`）**挂在 `.blk` 下**，而探针挂在 `body` 上
 *  ——够不着。所以这里**自己套一层**把那两个数写出来；不套的话量出来恒短 6%。
 *  ⚠️ **字距**（`ls`）进盒子：CSS 的 `letter-spacing` 在**每个字后面**都加（最后一个也加），
 *  所以量出来这个宽就是它在画布上真正占的宽（含尾巴那一份）—— 调用方**不再另加** `lsEm`。
 *  ⚠️ 回落（`null`）走的是**源码字数**那条老口径 ⇒ 与从前逐位相同。 */
export function formulaWidthPx(tex: string, fontPx: number, ls = 0): number | null {
  if (formulaWidthForTest) return formulaWidthForTest(tex, fontPx, ls);
  if (typeof document === 'undefined') return null;
  const key = `${fontPx}\u0000${ls}\u0000${tex}`;
  const hit = formulaWCache.get(key);
  if (hit !== undefined) return hit > 0 ? hit : null;
  const html = mathHtml(tex);
  if (!html) return null;
  if (mathProbeW === undefined) {
    mathProbeW = document.createElement('div');
    mathProbeW.setAttribute('aria-hidden', 'true');
    // 缩到屏幕外但**照常排版**（`display:none` / `visibility:hidden` 量不到宽）：
    //   `inline-block` + `width:auto` = 收缩到内容宽，`white-space:pre` = 绝不折行（折了就量短了）
    mathProbeW.style.cssText =
      'position:absolute;left:-99999px;top:0;pointer-events:none;display:inline-block;width:auto;' +
      "white-space:pre;font-family:'SimSun',serif;line-height:1.45;";
    document.body.appendChild(mathProbeW);
  }
  mathProbeW.style.fontSize = `${fontPx}px`;
  mathProbeW.style.letterSpacing = ls ? `${ls}px` : 'normal';
  mathProbeW.innerHTML = mathWrap(html);
  const w = mathProbeW.getBoundingClientRect().width;
  if (formulaWCache.size > 2000) formulaWCache.clear(); // 简单上限：别跟着文档越长越大
  formulaWCache.set(key, w);
  return w > 0 ? w : null;
}

/** 一串**空白**（空格 / 制表符）在 `pre-line` 里真占几个全角。
 *
 *  🔴 2026-10-10 第五十八轮（用户报「有些高度自适应下方间距还挺大」）：`.blk.txt` 是
 *  `white-space:pre-line`，它对空白的处理**与逐字折算不是一回事**。三条都在真机上量过
 *  （`SimSun` 14px 的离屏盒，`white-space:pre` 当阳性对照）：
 *  · `甲   乙` ⇒ **35px** = 14 + **7** + 14：**一串空格只算一个**（`pre` 的对照是 49px）；
 *  · `   甲` / `甲\n   乙` ⇒ **14px**：**行首那一串整个不算**（段首与 `\n` 之后同规）；
 *  · `甲 ` ⇒ **14px**：**行尾那一串挂出去**，不进这一行的宽（`pre` 的对照是 21px）。
 *  老口径把**每个**空格都按 0.5em 数 ⇒ AI 生成的卷子里 `$..$` 两边那些双空格攒起来能多出
 *  几十像素、**白折一行** —— 真机逮到的那一件（第 5 题）就是这么来的：估 672 / 折后 637 /
 *  屏幕上真排 **634.9**。
 *
 *  ⚠️ 只对空白生效，别的字符一个都没动。**每一个位置都自己回答**（不看调用方走了几步），
 *  所以 {@link emRow} 逐位问它也不会把一串数成好几个。
 *  ⚠️ 制表符也按**一个空格**算：`.blk` 没有 `tab-size` 设置，而卷子里根本没有制表符。 */
function runEm(text: string, i: number): number {
  const prev = i > 0 ? text[i - 1] : '';
  if (prev === ' ' || prev === '\t') return 0; // 这一串里排在**后面**的那些：并进第一个
  if (prev === '' || prev === '\n') return 0; // 行首那一串（段首 / `\n` 之后）：整个不算
  let after = i;
  while (after < text.length && (text[after] === ' ' || text[after] === '\t')) after += 1;
  if (after >= text.length || text[after] === '\n') return 0; // 行尾那一串：挂出去
  return charEm(' '); // 一串只算一个（算在这一串的**第一个**上）
}

/** 一段投影里**每个 UTF-16 下标占几个全角**（不含字距）。
 *
 *  🔴 **量宽 / 数行 / 切分共用这一把尺子**：{@link linesOfPlain}（数行）、{@link textWidthPx}（量宽）、
 *  {@link widestWrappedLinePx}（折完行之后最宽的那一行）、
 *  {@link splitTextAtHeight}（切点）。各写一套的话，「框算出来正好、字却折了行」就会时灵时不灵。
 *  两处**不是逐字折算**的地方：
 *  · **公式**在它自己那一格（开头那个 `$`）把整段的宽一次性算满，里面一律 **0** —— 于是切点
 *    照旧只落在 `$` 上（下标与投影一一对应，`splitRich` 靠的就是这个）；
 *  · **空白**按 `pre-line` 的真规矩（{@link runEm}）。
 *
 *  ⚠️ **代理对（emoji 这类）整对算一个字**：`charEm` 只看这一对，与 `for…of` 的粒度一致 ——
 *  逐 UTF-16 单元各算一次会把它数成两个字、宽直接翻倍。 */
function emRow(text: string, fontPx: number, ls: number): number[] {
  const row: number[] = new Array(text.length);
  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i) as number;
    if (cp > 0xffff) {
      row[i] = charEm(text.slice(i, i + 2));
      row[i + 1] = 0; // 低代理那一格不再计宽（与 `for…of` 一个字对齐）
      i += 2;
      continue;
    }
    row[i] = text[i] === ' ' || text[i] === '\t' ? runEm(text, i) : charEm(text[i]);
    i += 1;
  }
  // 公式那几段**盖在**上面那层之上：量到宽就用它，量不到（Node / jsdom）就留着逐字折算
  // —— 回落值正是老口径。
  for (const [a, b] of mathPairs(text)) {
    const w = formulaWidthPx(text.slice(a + 1, b - 1), fontPx, ls);
    if (w === null) continue;
    row[a] = w / fontPx;
    for (let k = a + 1; k < b; k += 1) row[k] = 0; // 公式内部（含它里面的空格）一律 0
  }
  return row;
}

/** 逐**字**（码点）走一段投影，把「这个字占几个全角」交给 `fn`。
 *
 *  🔴 四处量宽/数行都用它走，于是**只有一份粒度**：码点（与 `for…of` 同规），
 *  而每个码点占多少由 {@link emRow} 一处说了算。
 *  ⚠️ `text` 与 `row` 必须**同起点对齐**（要截短就一起截：`row` 只被下标取用）。 */
function eachChar(text: string, row: number[], fn: (em: number, i: number, ch: string) => void): void {
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i) as number;
    const ch = cp > 0xffff ? text.slice(i, i + 2) : text[i];
    fn(row[i], i, ch);
    i += ch.length;
  }
}

/** 一段**纯文本投影**排成几行（`\n` 是硬换行；空行也算一行）。
 *
 *  `ls`：**字距**（px，加在每个字**后面**）—— 每个字多占 `ls / 字号` 个全角。
 *  🔴 **不填（0）时逐位等于从前**：`+ 0` 是精确运算，求和与 `perLine` 一个 bit 都不差
 *  （这一条就是本节那条阴性对照 —— 老 `.ick` 里的行数、切点、框高必须**一个数都不动**）。 */
function linesOfPlain(
  text: string,
  w: number,
  fontPx: number,
  ls = 0,
  keepTail = true,
  opt?: { lh?: number; onLine?: (top: number) => void; indentLeft?: number; indentRight?: number; indent?: number; hang?: number; paraIndent?: Record<number, ICanvasParaIndent>; tabSize?: number; tabStops?: number[] },
): number {
  // 🔴 **左/右缩进＝把量字的宽收窄**（每一行都窄这么多，与 CSS padding 同义）——
  //    它是**字**（em）⇒ 先乘字号换回 px；都为 0 时与从前的
  //    `Math.max(1, w / fontPx)` **逐位相同**。
  //    **逐段覆盖**（`paraIndent`）在换段时重算一次（见下面的 `\n` 分支）。
  let paraIndex = 0;
  let ind = paragraphIndentOf(opt, 0);
  let perLine = Math.max(1, (w - (ind.left + ind.right) * fontPx) / fontPx); // 一行容得下几个「全角」
  const lsEm = fontPx > 0 ? ls / fontPx : 0;
  const tabEm = opt?.tabSize && opt.tabSize > 0 ? opt.tabSize : 0;
  // 🔴 **首行偏移＝段首把「已用量」预置成 `first` 个全角**（只让**每段第一行**窄）。
  //
  //    为什么这一句就够：设每行容量 `P`、首行偏移 `I`、本段内容 `C`（都是全角数），
  //    「第一行放 `P − I`、其余行放 `P`」数出来是 `1 + ⌈max(0, C − (P − I)) / P⌉`；
  //    · `I + C ≤ P` ⇒ 要 1 行，而 `⌈(I + C) / P⌉ = 1` ✔
  //    · `I + C > P` ⇒ 要 `1 + ⌈(C + I − P) / P⌉`，而 `⌈(I + C) / P − 1⌉ + 1 = ⌈(I + C) / P⌉` ✔
  //    两档都能对上 ⇒ **下面那个 `flush()` 一个字都不用改**（它本来就在按段收）。
  //    ⚠️ `first` 可以是**负数**（悬挂缩进：首行退到左缩进左边）⇒ 首行多装 `-first` 个字，
  //    同一句算式照样成立（`I + C` 变小而已）；`first = 0` ⇒ 逐位不变。
  //    ⚠️ 它本来就是**字**（em）⇒ 这里**不除字号**（与 `left` 那一句差一个乘除，别抄错）。
  let indentEm = ind.first;
  let lines = 0;
  const paras = text.split('\n');
  // ⚠️ **末尾那个换行也算一行**（2026-10-10 改的口径）：`pre-line` 下块尾的换行**不**产生行盒
  //    （真机量过：`甲\n` 与 `甲` 都是 21px，浏览器都这么算），所以这里从前是把它弹掉的。
  //    现在渲染那一步会自己补一个 `<br>` 把那一行**撑出来**（见 `richHtml` 末尾那条注），
  //    于是屏幕上真的多一行 —— 这里跟着数，两边才是一把尺子。不数的话框高少一行，
  //    那一行会被 `.blk` 的 `overflow:hidden` 裁掉，用户看到的还是「回车没了」。
  //  🔴 `keepTail = false` = **这一件是被切出来的前一截**（`el.tailCut`）：它结尾那个 `\n` 是
  //    切点、渲染那一步也不补 `<br>`（见 `richHtml`），所以这里**照老规矩弹掉它** ——
  //    两边仍然是一把尺子，而且切点落在段边界上时**不白占一行**（一栏 10 行就还是 10 行）。
  const dropped = !keepTail && paras.length > 1 && paras[paras.length - 1] === '';
  if (dropped) paras.pop();
  // 🔴 逐下标走，每个字的宽由 `emRow` 一处说了算（公式是**渲染宽**、空白是 `pre-line` 的真规矩）
  //    —— 次序与算式与从前那句 `for (const para of paras)` 一模一样，变的只是「一个字占多少」。
  const row = emRow(text, fontPx, ls);
  // 🔴 **公式把这一行撑到多高**只在**要逐行回调**时才去量：不给 `onLine` 就一个公式都不走探针，
  //    纯文字那条路（含所有老 `.ick`）的数**一个 bit 都不动**。
  const atoms = opt?.onLine ? formulaTopsOf(text, fontPx, opt.lh) : undefined;
  let used = indentEm; // 首行缩进：预置成「已经用掉一个缩进」（见上面那段推导）
  /** 本段各行上最高的那个公式（下标 = 段内第几行，px；没有公式的行是 0）。 */
  let bucket: number[] = [];
  /** 收掉正在填的这一幕（一段 / 一次硬换行）：行数照老算式加，逐行把**真高**交给回调。 */
  const flush = () => {
    const k = Math.max(1, Math.ceil(used / perLine - 1e-6));
    // ⚠️ 行数**永远只按 `k` 加**（与从前逐位相同）；`bucket` 只在回调那一侧用，多出来的下标
    //    （理论上只有「零宽的公式」才排得出来）就地丢掉，绝不影响计数。
    for (let n = 0; n < k; n += 1) {
      lines += 1;
      opt?.onLine?.(bucket[n] ?? 0);
    }
    bucket = [];
    used = indentEm; // 新的一段：**又是「第一行」了**，缩进重新预置一次
  };
  eachChar(dropped ? text.slice(0, text.length - 1) : text, row, (em, i, ch) => {
    if (ch === '\n') {
      flush();
      // 新的一段：**整件级 + 这一段自己的覆盖**重新算一次（每行容量/首行偏移都可能不同）
      paraIndex += 1;
      ind = paragraphIndentOf(opt, paraIndex);
      perLine = Math.max(1, (w - (ind.left + ind.right) * fontPx) / fontPx);
      indentEm = ind.first;
      used = indentEm;
      return;
    }
    const top = atoms?.get(i);
    if (top !== undefined) {
      // 这个公式落在**段内第几行**：它起点那个字累计到的宽摊出来的 —— 与下面 `Math.ceil(used /
      // perLine)` 数行数是同一份估计（一个按已用量取整、一个按总量取整）。
      const at = Math.floor(used / perLine);
      while (bucket.length <= at) bucket.push(0);
      if (top > bucket[at]) bucket[at] = top;
    }
    used += ch === '\t' && (tabEm > 0 || (opt?.tabStops?.length ?? 0) > 0)
      ? nextTabStop(used, opt?.tabStops, tabEm) - used
      : em + lsEm;
  });
  flush();
  return lines;
}

/** 一段文字排成几行（`\n` 是硬换行；空行也算一行）。 */
export function linesOfText(rawText: string, w: number, fontPx: number, ls = 0): number {
  return linesOfPlain(plainOf(rawText), w, fontPx, ls); // 🔴 量的是**看得见的字**：标签不占宽
}

/** 一段文字排成**一行**要多宽（px）—— 取最宽的那一行，**外加 2px 余量**。
 *
 *  🔴 那个余量不是保险丝，是必需：浏览器按亚像素排版，量出来常常比 `ceil` 大零点几像素
 *  （真机量到 `w=247` / 真实 248），而**宽正好相等的那一行会折行** —— 折出来的行落到框外
 *  就被 `overflow:hidden` 裁掉。宁可宽两个像素。
 *  ⚠️ 与 `linesOfText` **同一套字宽**（宋体里全角 1em、西文 0.5em）：两处要是各写一套，
 *  「框刚好裹住字」这条就会时灵时不灵。 */
export function textWidthPx(rawText: string, fontPx: number, ls = 0): number {
  const text = plainOf(rawText); // 同上：这一层量的永远是那串看得见的字
  // ⚠️ `ls` 加在**每个字后面**（CSS `letter-spacing` 最后一个字后面也加）⇒ 那一行要 `+ 字数 × ls`。
  //    `ls` 不填时 `+ 0` ⇒ 逐位等于从前那句 `Math.ceil(widest × fontPx) + 2`。
  let widest = 0;
  // 🔴 与 `linesOfPlain` **同一把尺子**：含公式时公式那一段算的是**渲染宽**（`emRow`），
  //    于是「估出来几行」与「估出来多宽」永远说的是同一件事。
  const row = emRow(text, fontPx, ls);
  let em = 0;
  let n = 0;
  eachChar(text, row, (e, _i, ch) => {
    if (ch === '\n') {
      widest = Math.max(widest, em * fontPx + n * ls);
      em = 0;
      n = 0;
      return;
    }
    em += e;
    n += 1;
  });
  widest = Math.max(widest, em * fontPx + n * ls);
  return Math.ceil(widest) + 2;
}

/** 一段纯文本投影在给定框宽下**折完行之后，最宽的那一行有多宽**（px，不含余量）。
 *
 *  🔴 **断行规则与 {@link linesOfPlain} / {@link splitTextAtHeight} 是同一条**
 *  （`perLine = w / 字号`、字距 `lsEm`、那个 `1e-6` 容差、`\n` 是硬换行）——
 *  三处要是各写一套，「框宽算出来正好、字却折了行」就会时灵时不灵。
 *
 *  ⚠️ **不能拿「总宽 ÷ 行数」当它**（那是平均宽）：一段长文最后一行往往很短，
 *  平均值比真实的最宽行窄好几像素 ⇒ 算出来的框裹不住字，最宽那一行被 `overflow:hidden`
 *  裁掉。所以这里**一个字一个字走一遍**，量的是真的每一行。
 *  ⚠️ 行尾空白**计进本行宽**：与 `linesOfPlain` 数它们（`used` 含空白）同一条口径，
 *  宁可估宽 —— 估宽了框右边多一条白（看不见），估窄了就是丢字。 */
export function widestWrappedLinePx(
  text: string,
  w: number,
  fontPx: number,
  ls = 0,
  opt?: { indentLeft?: number; indentRight?: number; indent?: number; hang?: number; paraIndent?: Record<number, ICanvasParaIndent>; tabSize?: number; tabStops?: number[] },
): number {
  // 左/右缩进＝每一行都窄这么多；首行偏移＝段首预置（可为负，悬挂时首行退到 0）。
  // 与 `linesOfPlain` 同款；逐段覆盖在换段时重算。
  let paraIndex = 0;
  let ind = paragraphIndentOf(opt, 0);
  let left = ind.left;
  let first = ind.first;
  let perLine = Math.max(1, (w - (ind.left + ind.right) * fontPx) / fontPx); // 一行容得下几个「全角」
  const lsEm = fontPx > 0 ? ls / fontPx : 0;
  const tabEm = opt?.tabSize && opt.tabSize > 0 ? opt.tabSize : 0;
  let widest = 0;
  let usedEm = first; // 正在填的这一行用了几个「全角」（段首预置偏移）
  /** 收掉正在填的这一行 —— 画出来的宽从**框左缘**算起（`left` 也要算进去）。 */
  const close = (next: number): void => {
    widest = Math.max(widest, (left + usedEm) * fontPx);
    usedEm = next;
  };
  // 🔴 与 `linesOfPlain` **同一把尺子**：公式那一段算的是**渲染宽**（`emRow`）。
  //    不给的话，「按当前折行算最宽的那一行」会把公式行算得比框还宽 ⇒ 自动宽收出一个
  //    比内容宽出几百像素的框（同一件公式密集的件，两种症状是同一个原因）。
  const row = emRow(text, fontPx, ls);
  eachChar(text, row, (em, _i, ch) => {
    if (ch === '\n') {
      close(first); // 收掉上一段（用它的 left/first 量）
      paraIndex += 1;
      ind = paragraphIndentOf(opt, paraIndex);
      left = ind.left;
      first = ind.first;
      perLine = Math.max(1, (w - (ind.left + ind.right) * fontPx) / fontPx);
      usedEm = first; // 新的一段：首行偏移重新预置
      return;
    }
    const e = ch === '\t' && (tabEm > 0 || (opt?.tabStops?.length ?? 0) > 0)
      ? nextTabStop(usedEm, opt?.tabStops, tabEm) - usedEm
      : em + lsEm;
    // ⚠️ 与 `splitTextAtHeight` 同一句、同一个方向：**放不下才断**（先断再放），
    //    所以「一个字比整行还宽」时它照旧占满那一行，不会在这里打转。
    if (usedEm + e > perLine + 1e-6) close(0); // 同一段里折出来的行不缩
    usedEm += e;
  });
  close(first);
  return widest;
}

/** **自动宽**：把框宽收到「按当前折行算，最宽那一行 + 2px」（用户口径 2026-10-10
 *  「框本身要支持宽高可设置成自适应内容」）。
 *
 *  ## 为什么要迭代
 *
 *  收窄会让字**重新折行**、行宽跟着变 ⇒ 一次算不准。`w ← 最宽行宽 + 2` 一直算到不再变：
 *  {@link widestWrappedLinePx} 对 `w` **单调不减**（`perLine` 随 `w` 长，断点只往后移），
 *  整数上单调迭代**不可能来回震**（要么一直升、要么一直降），而它上下都有界 ⇒ **一定收敛**。
 *  收敛之后同一个宽再算一次结果一字不差 ⇒ **幂等**（这一族最在意的性质：同一份模型跑两遍
 *  不能长一截）。
 *
 *  🔴 那个 **`+2` 与 {@link textWidthPx} 同一条道理**（见它的注释）：浏览器按亚像素排版，
 *  量出来常比 `ceil` 大零点几像素，而**宽正好相等的那一行会折行** ⇒ 不给余量就会停在
 *  「刚好折行」的点上反复震。
 *
 *  ⚠️ **不动点跟着 `w0` 走**（不是全局唯一的那一个）：从一个已经窄到「一行两个字」的框起步，
 *  算出来还是那个窄框 —— 因为**「当前折行下最宽的那一行」本来就只有两个字宽**。这是
 *  「按当前折行取最宽行」这条口径的字面后果（用户明确选的这一档；要一步撑成「不折行那么宽」
 *  的是 `textWidthPx`）。实际调用点传的都是**这一件当前的宽**，不会从 1px 起步。
 *  ⚠️ **空文字（没有看得见的字）不参与**：返回 `null`，调用方保持 `el.w` 不动
 *  （与 {@link hugHeightOf} 同一条判据）。 */
export function autoWidthOf(el: ICanvasTextEl, w0: number): number | null {
  const plain = plainOf(el.text);
  if (!plain.trim()) return null;
  const fontPx = textSizeOf(el);
  let w = Math.max(1, Math.round(w0));
  // 正常两三步就收敛（上面的单调性），这个上限只是防呆：触顶就返回当前值
  //（偏宽 = 安全方向，宁可右边多一条白，不能把字裁掉）
  for (let i = 0; i < 24; i += 1) {
    const next = Math.max(
      1,
      Math.ceil(widestWrappedLinePx(plain, w, fontPx, el.ls, { indentLeft: el.indentLeft, indentRight: el.indentRight, indent: el.indent, hang: el.hang, paraIndent: el.paraIndent, tabSize: el.tabSize, tabStops: el.tabStops })) + 2,
    );
    if (next === w) break;
    w = next;
  }
  return w;
}

/** 一段**行内**文字在给定宽下要多高（px，**不取整**）。
 *
 *  🔴 **公式撑出来的高算在里面**：`.blk` 是行内的，一个 `\dfrac` 会把它那一行撑高 ——
 *  不算的话框高估矮，多出来的那截被 `overflow:hidden` 裁掉。
 *  🔴 **按「每一行自己的高」加**（`max(行高, 这一行上最高的那个公式)`），**不是按公式逐个相加**：
 *  一行里排三个公式时，那一行**只会被撑到最高的那一个**，逐个相加会把它算三遍 ——
 *  真机实测 2026-10-10（第 1 题那几个选项）：逐个相加估 111，屏幕上真排 **101.5**，
 *  多出来的 9.5px 就是「开了自适应的件底下一条缝」。这条与 {@link splitTextAtHeight}
 *  的记账（`usedH += Math.max(lineH, lineTop)`）**是同一条**【一条尺子管估高与切点】。
 *  纯文字（没有 `$..$`）时每行都返回 0 ⇒ 与从前逐位相同。 */
function inlineHeightPx(plain: string, w: number, fontPx: number, typo: ICanvasTypo, keepTail = true): number {
  const lineH = lineHOf(fontPx, typo.lh);
  let lines = 0;
  let extra = 0; // 被公式撑高的那些行**多出来**的那部分（纯文字恒 0）
  linesOfPlain(plain, w, fontPx, typo.ls, keepTail, {
    lh: typo.lh,
    indentLeft: typo.indentLeft,
    indentRight: typo.indentRight,
    indent: typo.indent,
    hang: typo.hang,
    paraIndent: typo.paraIndent,
    tabSize: typo.tabSize,
    tabStops: typo.tabStops,
    onLine: (top) => {
      lines += 1;
      if (top > lineH) extra += top - lineH;
    },
  });
  // ⚠️ **仍写成 `行数 × 行高 + 多出来的那部分`**，别改成逐行累加 `max(行高, 原子高)`：
  //    浮点加法不满足结合律，`20.3` 加十次是 `203.00000000000003`（`Math.ceil` ⇒ 204），
  //    而 `10 × 20.3` 是 `202.99999999999997`（⇒ 203）—— 纯文字那一格比从前多 1px，
  //    老 `.ick` 的框高与切点就动了（真机逮到：`para(230)` 估 204，从前 203）。
  const h = lines * lineH + extra;
  // **段间距**（用户口径 2026-10-13）：段与段之间多留这么高 —— `(段数 − 1) × para`。
  // 🔴 段数**按「切点算不算一段」判**（与渲染那一侧同一句）：`keepTail = false` 的件结尾那个
  //    换行是切点、渲染时也不画那一段 ⇒ 这里也不给它留间距（否则切完每一截都白掉一截）。
  // ⚠️ `para` 是 0（缺省）⇒ 这一句整条不成立，返回的还是上面那个 `h`，**逐位不变**。
  const gap = paraGapOf(plain, keepTail, typo);
  return gap ? h + gap : h;
}

/** 这一段投影要算几道**段间距**（`(段数 − 1) × para`，没开 / 只有一段 ⇒ 0）。
 *
 *  🔴 段就是 `\n` 切出来的那几段 —— 与 {@link linesOfPlain} 里 `flush()` 的边界同一个
 *  （「每个换行＝一段」）。`keepTail = false` 时末尾那个空段是**切点**，不算（见调用点）。 */
function paraGapOf(plain: string, keepTail: boolean, typo: ICanvasTypo): number {
  const para = typo.para && typo.para > 0 ? typo.para : 0;
  if (!para) return 0;
  const parts = plain.split('\n');
  const n = !keepTail && parts.length > 1 && parts[parts.length - 1] === '' ? parts.length - 1 : parts.length;
  return n > 1 ? (n - 1) * para : 0;
}

/** 一段文字在给定框宽下要**多高**（px）。
 *
 *  ⚠️ `keepTail = false` = **这是一件被切出来的前一截**（`el.tailCut`，切点那个换行不占行盒）
 *  —— 量的是屏幕上真排出来的样子，所以渲染与估高必须同款（见 `richHtml` 的 `keepTail`）。 */
export function textHeightPx(text: string, w: number, fontPx: number, typo: ICanvasTypo = {}, keepTail = true): number {
  return Math.ceil(inlineHeightPx(plainOf(text), w, fontPx, typo, keepTail));
}

/** 把文字切成「装得下 `maxH` 的那一半」与「剩下的」。
 *
 *  返回 `tail` 为空 = 整段都装得下（不用切）。
 *  ⚠️ 切点落在**行边界**上，且**可能在一段的中间**（与 Word 一样，接着排下去读得通就行）——
 *  两半各自是一个独立的框，所以切在中途不会留下痕迹。 */
export function splitTextAtHeight(
  raw: string,
  w: number,
  fontPx: number,
  maxH: number,
  typo: ICanvasTypo = {},
): { head: string; tail: string } {
  // 切点**只在纯文本投影上定位**，落到哪半再由 `splitRich` 把标签补齐/重开 ——
  // 直接 `slice` 富文本会把 `<b` 从中间下刀，那半句会渲染成跑到框外的粗体（且不报错）。
  const text = plainOf(raw);
  // **段间距 / 左缩进 / 首行缩进 / 悬挂**（第一百二十二轮）：口径与 `linesOfPlain` / `inlineHeightPx`
  // **同一套**（左缩进＝整行窄 `left`；首行＝段首预置 `first` 个全角，可为负；`para` 落在段与段之间）
  // —— 几处各写一套的话，切点与屏幕上排出来的样子会分家（表现是切出来的那一截塞不下）。
  // ⚠️ 都不填 ⇒ 下面每一句都与从前**逐位相同**。
  const flow = paraFlowOf(typo);
  let paraIndex = 0;
  let ind = paragraphIndentOf(typo, 0);
  let perLine = Math.max(1, (w - (ind.left + ind.right) * fontPx) / fontPx);
  const lsEm = fontPx > 0 ? (typo.ls ?? 0) / fontPx : 0; // 字距：每个字多占这么多全角（不填 = 0）
  const tabEm = typo.tabSize && typo.tabSize > 0 ? typo.tabSize : 0;
  let indentEm = ind.first; // 单位是**字**，不除字号；负数＝悬挂
  const lineH = lineHOf(fontPx, typo.lh);
  // 公式原子：起点下标 → 它排出来有多高（与 `inlineHeightPx` 估高**同一处**量的，见 formulaTopsOf）
  const atoms = formulaTopsOf(text, fontPx, typo.lh);
  // 🔴 **宽那一半也是同一把尺子**：公式在它开头那一格算它**渲染出来**的宽（见 `emRow`）——
  //    不认它的话，切点会按 LaTeX 源码的字数往前提，切出来的每一段都比它实际占的地方短
  //    （症状：一栏本来装得下 10 行，屏幕上只排了 7 行，栏底白留一条）。
  const row = emRow(text, fontPx, typo.ls ?? 0);

  // 🔴 **按「这一行实际多高」记账，不是按行数**：一个 `\dfrac` / `pmatrix` 会把那一行撑高，
  //    按行数算就会把它整行放进装不下的地方 ⇒ 多出来的那截被 `.blk` 的 `overflow:hidden` 裁掉。
  //    纯文字时每一行都是 `lineH`，这一套**与从前的 `maxLines` 逐点等价**（见本文件头的推导）。
  let usedH = 0; // 已经收下的几行加起来多高
  let done = 0; // 已经收下几行
  let lineStart = 0; // 正在填的这一行在**投影**上的起点 —— 切点只落在这种地方
  let lineTop = 0; // 正在填的这一行里最高的那个公式原子
  let usedEm = indentEm; // 正在填的这一行用了几个全角（段首预置一个缩进，见 `linesOfPlain`）
  let idx = 0; // UTF-16 下标（`slice` 用的就是这个）
  /** 收掉正在填的这一行；装不下就返回 `false`（调用方在 `lineStart` 切）。 */
  const close = (): boolean => {
    // ⚠️ 第一行**无条件收**：空 head 会让 `divideText` 原地打转（从前那句 `Math.max(1, …)`）
    if (done > 0 && usedH + Math.max(lineH, lineTop) > maxH + 1e-6) return false;
    usedH += Math.max(lineH, lineTop);
    done += 1;
    return true;
  };
  for (const ch of text) {
    const atom = atoms.get(idx);
    if (atom !== undefined) lineTop = Math.max(lineTop, atom);
    if (ch === '\n') {
      if (!close()) return splitRich(raw, lineStart);
      // **段间距**：这一段与下一段之间那道缝也要装得下 —— 装不下就把切点放在**这个换行之后**
      // （下一段整段归后一件，读起来正是「另起一段接着排」）。切在这里时那一道缝不该占高，
      // 所以先判后加；`para` 为 0 ⇒ 这一整段不成立。
      if (flow && flow.para > 0) {
        if (usedH + flow.para > maxH + 1e-6) return splitRich(raw, idx + 1);
        usedH += flow.para;
      }
      lineStart = idx + 1; // 换行符**留给上一件**（`pre-line` 下它本来就不产生行盒）
      lineTop = 0;
      paraIndex += 1;
      ind = paragraphIndentOf(typo, paraIndex);
      perLine = Math.max(1, (w - (ind.left + ind.right) * fontPx) / fontPx);
      indentEm = ind.first;
      usedEm = indentEm; // 新的一段：**又是「第一行」了**
      idx += 1;
      continue;
    }
    const e = ch === '\t' && (tabEm > 0 || (typo.tabStops?.length ?? 0) > 0)
      ? nextTabStop(usedEm, typo.tabStops, tabEm) - usedEm
      : row[idx] + lsEm;
    if (usedEm + e > perLine + 1e-6) {
      // 这一行满了：先把它收掉（装不下就在它的起点切），再从这个字符起开新的一行
      if (!close()) return splitRich(raw, lineStart);
      lineStart = idx; // ⚠️ 新行的起点**就是这个字符**（它没能挤进上一行）
      lineTop = atom ?? 0; // 刚查到的那个原子跟到新行上（它正落在换行处）
      // 🔴 **归 0 不归 `indentEm`**：首行缩进只管**每段的第一行**，同一段里折出来的行不缩
      //    （与 `linesOfPlain` 那条同一个意思 —— 那边的 `used` 只在段首预置一次）。
      usedEm = 0;
    }
    usedEm += e;
    idx += ch.length;
  }
  if (!close()) return splitRich(raw, lineStart);
  return { head: raw, tail: '' };
}

/** 把模型形文字按**硬换行**（`\n` 与 `<br>`）切成一行一行；标签跟着它所在的那一行。
 *  `hasText` 只看**看得见的字**（只有标签 / 空白的行算空行）。 */
function hardLinesOf(raw: string): { raw: string; hasText: boolean }[] {
  const lines: { raw: string; hasText: boolean }[] = [];
  let cur = '';
  let hasText = false;
  const end = () => {
    lines.push({ raw: cur, hasText });
    cur = '';
    hasText = false;
  };
  for (const t of tokensOf(raw)) {
    if (t.tag) {
      if (t.void) {
        // `<br>` 是硬换行：收掉这一行，不把它写进行里（下面统一用 `\n` 连接）
        if (!t.closing) end();
        continue;
      }
      cur += t.raw;
      continue;
    }
    const parts = t.raw.split('\n');
    for (let i = 0; i < parts.length; i += 1) {
      cur += parts[i];
      if (parts[i].trim()) hasText = true;
      if (i < parts.length - 1) end();
    }
  }
  end();
  return lines;
}

/** **删掉所有空行**（用户口径 2026-10-18：「改成删除空行」）。
 *
 *  空行 = 一行里**没有任何看得见的字**（只有空白或只有标签）。
 *  连同段首/段尾的空行一起去掉；一行空行都没有时**原样返回**（不把 `<br>` 改成 `\n`）。
 *  富文本标签原样留着。 */
export function removeBlankLines(raw: string): string {
  const lines = hardLinesOf(raw);
  if (lines.every((l) => l.hasText)) return raw;
  return lines
    .filter((l) => l.hasText)
    .map((l) => l.raw)
    .join('\n');
}

/** **在现有每一行之间加一个空行**（用户口径：「改成添加空行，功能也同理」——
 *  行的末尾加，**最后一行不加**）。
 *
 *  「行」＝**现有硬换行**（`\n` / `<br>`）切出来的行，不是按框宽自动折出来的视觉行
 *  （用户 2026-10-18 选定「按现有行」）。
 *  ⚠️ 已经有空行的地方不再补（幂等）；没有可加的地方原样返回。
 *  ⚠️ 加空行时会用 `\n` 重新连接各行（`<br>` 统一成 `\n`）——两者在 `.txt` 的
 *  `white-space: pre-line` 下是同一个断行，不改画面。 */
export function addBlankLines(raw: string): string {
  const lines = hardLinesOf(raw);
  const out: string[] = [];
  let added = false;
  for (let i = 0; i < lines.length; i += 1) {
    out.push(lines[i].raw);
    const next = lines[i + 1];
    if (lines[i].hasText && next?.hasText) {
      out.push('');
      added = true;
    }
  }
  return added ? out.join('\n') : raw;
}

/** 把一段文字按「一段不超过 `budget` 高」分成若干段（至少一段）。 */
export function divideText(text: string, w: number, fontPx: number, budget: number, typo: ICanvasTypo = {}): string[] {
  const parts: string[] = [];
  let rest = text;
  // 估算是**保守**的（宁可少放），所以循环一定会往前走；`parts.length` 那个上限是防死循环的兜底
  const cap = Math.max(1, Math.ceil(textHeightPx(text, w, fontPx, typo) / budget) + 2);
  while (rest && parts.length < cap) {
    const { head, tail } = splitTextAtHeight(rest, w, fontPx, budget, typo);
    parts.push(head);
    if (!tail) return parts;
    rest = tail;
  }
  if (rest) parts.push(rest);
  return parts;
}

/** 一件文字在这个宽度下**该有多高**（不是文字件 / 没内容 ⇒ `null` = 不管它）。
 *
 *  这就是「文字件的高度恒随内容」那条：打字时框自己长高 ⇒ 流把下面的东西顺下去、
 *  装不下自己进下一栏/下一页（用户口径：「不论多栏都没有自动跑到下一页」）。
 *  ⚠️ 只对**文字**成立：表格件的高是它自己那份几何算的、图有自己的比例、容器的高是它自己的事。
 *  ⚠️ 宽度要给**栏里的有效宽**（分栏时 `w` 会被收进栏宽 ⇒ 折行更多 ⇒ 高要跟着重算）。 */
export function hugHeightOf(el: ICanvasEl, w: number): number | null {
  if (el.kind !== 'text' || !plainOf(el.text).trim()) return null;
  // ⚠️ `tailCut` 那一件（切出来的前一截）：它结尾的换行是**切点**，屏幕上不占行盒
  //    ⇒ 高也少一行（`reflow` 发出来的 `h` 就是这么算的，两处必须同一句）
  return Math.max(
    1,
    textHeightPx(
      el.text,
      Math.max(20, w),
      textSizeOf(el),
      { lh: el.lh, ls: el.ls, para: el.para, indentLeft: el.indentLeft, indentRight: el.indentRight, indent: el.indent, hang: el.hang, paraIndent: el.paraIndent, tabSize: el.tabSize, tabStops: el.tabStops },
      !el.tailCut,
    ),
  );
}

/** **顺链分配**：把用户拖出来的连通关系（`contNext`）落地 —— 每一件显示自己能装下的那一截，
 *  剩下的往下传，**末件吞下全部剩余**。
 *
 *  ## 它与刚退役的 `splitForColumns` 是**两件事**
 *
 *  那一条是**机器切**：按栏/页预算自动切开、**凭空冒出新的框**，次序按**版面坐标**定。
 *  用户口径 2026-10-12 把它整个否掉了（「文字组件不要自动流到下一页，默认超出后截断，
 *  可以通过多个文字组件建立连通的关系实现流动」）：**框是用户画的、几个就是几个**，
 *  流向**由手拖定**。所以这一条：
 *  · **不新建、不删除任何件**，只改 `text` 与 `tailCut`（几何一个字节都不动）；
 *  · 次序**只认 `contNext`**，不看坐标 —— 某件被挪到哪儿、挪到第几页，流向一个字不变；
 *  · **末件吞下全部剩余**：模型里一个字不丢（屏幕上由 `.blk{overflow:hidden}` 裁掉）。
 *    顺带一个白拿的好处：**删掉链首，字还在末件手里**。
 *
 *  ## 什么时候跑：只有 `reflow` 的 `hug` 那一趟（打字每帧 / 松手提交）
 *
 *  **不进载入路**（守住「打开一个字节不动」）、**不进 `opts.split`**（那趟只管拆表与收空页）。
 *  每帧重算**不会跳版面**：框高是用户的 `h`，分配既不改几何也不增减件 ⇒ 选中与光标都不动；
 *  空闲时确定性 ⇒ `reflow` 那句「没变就返回同一对象」仍成立（撤销栈不多步、存盘不抖）。
 *  打字那一趟已经在传 `merge: true`（`ICanvasEditor`）⇒ **整条链一起回退，是「一步」**。
 *
 *  🔴 **正在编辑的那一件是例外**（`editingId`，见下面那一支）：它**收下自己那份字、不按框高切** ——
 *  用户此刻在敲的字被切走就等于「刚敲的飞了」，回同步之后光标退回落点、下一个字敲在上一笔前面
 *  （真机读数：满链首连敲「丙丁戊」⇒ 下一件落成 `戊丁丙`）。收笔那一下照旧切 ⇒ 多出来的字流下去。
 *
 *  ⚠️ **没连通的件一个字节都不碰**：`chainsOf` 把孤件也切成「一条只含自己的链」，
 *  下面 `length > 1` 那一句把它们整个滤掉 ⇒ 返回**同一个对象**（阴性对照就钉这一条）。
 *
 *  ⚠️ **`colWOf` 给的是「这一页文字件的有效宽」**（分栏 ⇒ 栏宽，不分栏 ⇒ 版心宽）。
 *  某件落在**更窄的栏**里就按件收窄（宽→折行→切点是同一条链，不收窄会切出装不下的行）。
 */
export function distributeChains(model: ICanvasDocModel, colWOf: (page: number) => number, editingId?: string): ICanvasDocModel {
  const chains = chainsOf(model).filter((c) => c.length > 1);
  if (!chains.length) return model;
  const patch = new Map<string, { text: string; tailCut: boolean }>();
  for (const members of chains) {
    // 整链原文：`plainOf` 对这种拼接是同态的（富文本按件切开也拼得回来）
    const text = members.map((m) => m.text).join('');
    // 🔴 **排版参数跟各件自己**（第一百二十七轮改；改前跟的是**链首**那一份）。
    //    从前那条口径写的是「同一条链读起来是一个段落，各件用各自的字号会让切点与屏幕上排出来的
    //    样子对不上」—— 可**排出来的样子本来就是各件自己的**：渲染（`elementHtml` 的
    //    `.blk{font-size/line-height}`）、面板上那把「还有 N 字未显示」的尺子、以及 Word 出口
    //    （`canvas_docx` 的 `_text_el` 按 `el.size`/`el.lh` 算行盒）**三条路读的都是这一件自己**。
    //    ⇒ 跟链首切出来的那一份，在**链首自己**的框里对得上，在**别件**的框里对不上：
    //    真机读数（用户那份 `未命名-2.ick`，六件一条链：链首 `lh:1.2` ⇒ 16.8px 一行、第 2～4 件
    //    自己那份是缺省 1.45 ⇒ 20.3px 一行）⇒ 六件里**三件** `scrollH` 1218 > `clientH` 1011，
    //    每件约 430 字被自己的框裁掉，而面板同时还在承诺「超出部分流入下一件」。
    //    ⚠️ 切点跟着件走以后，**容量也按件算**：六个框装不下就是装不下（末件吞下剩余、
    //    由 `.blk{overflow:hidden}` 裁掉，面板改用「还有 N 字未显示」说实话）。
    let rest = text;
    members.forEach((m, i) => {
      const last = i === members.length - 1;
      const fontPx = textSizeOf(m);
      const typo: ICanvasTypo = {
        lh: m.lh,
        ls: m.ls,
        para: m.para,
        indentLeft: m.indentLeft,
        indentRight: m.indentRight,
        indent: m.indent,
        hang: m.hang,
        paraIndent: m.paraIndent,
        tabSize: m.tabSize,
        tabStops: m.tabStops,
      };
      const lineH = lineHOf(fontPx, typo.lh);
      let piece = rest;
      let cut = false;
      if (!last) {
        // 🔴 **宽那一半**：开了「适应内容」的件按**它马上要收下的那段字**迭代出宽
        //    （不按 `m.w`：那是上一帧分配结果算出来的，会让「宽→折行→切点」来回震荡）。
        const colW = Math.max(1, colWOf(m.page));
        const w = autoModeOf(m.autoW) === 'content' ? (autoWidthOf({ ...m, text: rest }, colW) ?? Math.min(m.w, colW)) : Math.min(m.w, colW);
        // 🔴 **一行都装不下的框一个字节都不给**（全部下传）：`splitTextAtHeight` 的
        //    「第一行无条件收」是为了让 `divideText` 不原地打转 —— 在这里它会让 0 高框
        //    也吃掉一行，屏幕上**白丢一段字**（框看不见，字也没了）。
        if (m.h < lineH) {
          piece = '';
        } else if (m.id === editingId && rest.startsWith(m.text)) {
          // 🔴 **正在编辑的这一件不按框高切**（第八十七轮真机走查逮到的）：它那份字是**用户此刻
          //    正在敲的**，切走了就等于「刚敲的字从框里飞走」—— 编辑框跟着回同步之后光标退回落点，
          //    **下一个字就敲在上一笔的前面**：真机读数 在满的链首连敲「丙丁戊」⇒ 下一件头部
          //    落成 `戊丁丙`（顺序反了，而总量是对的 +1/+1/+1）。改前那一版是另一种错：
          //    不回同步 ⇒ 把前面几笔反复重提交（总量 +1/+2/+3/+4/+5）。
          //    这里从源头堵住：**编辑中的这一件收下自己那份字**（框外那截由 `.blk{overflow:hidden}`
          //    裁掉，编辑框本身可滚 ⇒ 打字时看得见），**收笔那一刻**（`closeText` 不带 `editing`）
          //    才按框高切、多出来的字流去下一件 —— 那一下正是用户要的「流下去」。
          //    ⚠️ 比的是**这一件自己那份字**（链的原文就是各件文字按序拼出来的 ⇒ 它必是 `rest`
          //    的前缀）；对不上（盘上被手改过的模型）就退回下面那条老路，不硬来。
          piece = m.text;
          rest = rest.slice(m.text.length);
          cut = splitTextAtHeight(piece, w, fontPx, m.h, typo).tail !== '';
        } else {
          const r = splitTextAtHeight(rest, w, fontPx, m.h, typo);
          piece = r.head;
          rest = r.tail;
          // ⚠️ **只有真切掉了才标 `tailCut`**（那一位管的是「结尾那个换行是切点、不占行盒」）。
          //    这一段把剩余全吃下了（`tail === ''`）就**不是**切点，标上去会把用户自己按的
          //    那个回车也吃掉（屏幕上末尾白掉一行）。
          cut = r.tail !== '';
        }
      } else {
        // 末件**吞下全部剩余**：模型里一个字不丢（这也是「删掉链首、字还在」的来头）
        rest = '';
      }
      patch.set(m.id, { text: piece, tailCut: cut });
    });
  }
  // 🔴 **写口走 `editDeep`**（第一百二十轮）：链这一轮起也住进表格的格子里
  //    （用户口径 2026-10-13「表格中的文本不要特殊处理」）。只 `map` 顶层的话，
  //    格里那一件**一个字的分配都收不到** —— 面板上看着连上了、字一动不动，一声不响。
  const elements = editDeep(model.elements, (el) => {
    const w = patch.get(el.id);
    if (!w || el.kind !== 'text') return null;
    if (el.text === w.text && (el.tailCut === true) === w.tailCut) return null;
    const { tailCut: _t, ...rest } = el;
    return (w.tailCut ? { ...rest, text: w.text, tailCut: true } : { ...rest, text: w.text }) as ICanvasTextEl;
  });
  return elements ? { ...model, elements } : model;
}
