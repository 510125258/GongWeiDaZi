/** i 族画布的**页几何**：纸张 / 方向 / 页边距 —— 「像 Word 那样设纸」的唯一真源。
 *
 *  它照 `docs/ICANVAS-EXAM-DESIGN-PLAN.md` §5 从历史里那版 `artifact-geometry.ts`（第 5 期退役）
 *  搬过来，但**只搬与「这一页画多大」有关的部分**：那边还有 12 列栅格、行高、PNG 倍图、
 *  页名间隙 —— 那些是**报表/流式文档**的排版参数，i 族是**绝对定位画布**，一个都用不上。
 *
 *  ⚠️ **毫米是真相，像素是折出来的**：`PAPERS` 存 mm，`paperSizePx` 按 96dpi 折。
 *  反过来（存 px、折回 mm）会带上取整残差 —— A4 的 794px 折回 mm 是 210.05，
 *  界面上就成了「自定义纸张 21.01 厘米」。
 *  ⚠️ **朝向不在表里存两份**：表里 ISO 那几行存**竖版**，横版由使用时把长边短边换个个儿。
 *  存两份就一定有一份忘了改。 */

/** 纸张 / 画幅登记表，**毫米**，一律存**竖版**。 */
export const PAPERS = {
  A3: [297, 420],
  A4: [210, 297],
  A5: [148, 210],
  B4: [250, 353],
  B5: [176, 250],
  // 国内试卷与练习册最常说的两个「开本」。各家印厂的「正开/大开」差几毫米，
  // 这里取的是**常见的那一档**（大 16 开 / 大 8 开），要改就改这两个数。
  '16开': [185, 260],
  '8开': [260, 370],
  Letter: [215.9, 279.4],
} satisfies Record<string, [number, number]>;

export type PaperName = keyof typeof PAPERS;

/** 界面下拉里的顺序（**第一项即缺省**，所以没有第二张「缺省是哪张」的表 —— 两张一定分家）。
 *  顺序按「试卷常用度」排：A4 起，接着 A3 / 8开 这两种大题量卷子，再是 B4 / 16开，最后 A5 / B5 / Letter。 */
export const I_CANVAS_PAPERS: readonly PaperName[] = ['A4', 'A3', '8开', 'B4', '16开', 'A5', 'B5', 'Letter'];

/** i 族的缺省纸张 —— **A4 竖**。 */
export const DEFAULT_PAPER: PaperName = I_CANVAS_PAPERS[0];

/** 缺省页边距（px @96dpi）。与老族文档那份的 `pad = 56` 同数：**
 *  A4 竖 794×1123 减两个 56 = 682×1011**，那是当年量过的常用版心。 */
export const DEFAULT_COL_GAP = 24;
export const DEFAULT_MARGIN_PX = 56;

/** 分栏里**往哪边走**（见 {@link ICanvasPageSetup.colFlow}）：
 *  `'vertical'` = 先竖后横（填满一栏再下一栏）· `'horizontal'` = 先横后竖（从左流向右）。 */
export type ICanvasColFlow = 'vertical' | 'horizontal';

/** **交叉轴对齐**：纵排时管**横向**（一件多宽、靠哪边），横排时管**纵向**。
 *
 *  用户口径 2026-10-10：「新增容器组件…设置布局和对齐方式；自动纵排的时候所有组件宽度要自动撑满」。
 *  · `'stretch'`（**缺省**）= 撑满：独占一行的件宽度长到整栏/整版心（高度仍随内容）；
 *  · `'start' | 'center' | 'end'` = 各件保留自己的宽，在栏里靠左 / 居中 / 靠右。
 *
 *  ⚠️ 它是**页面与容器共用**的一套档名（用户口径：「页面中的栏也是一个容器」）——
 *  两处各造一套同义词的话，同一种对齐在两个地方就成了两个词。
 *  ⚠️ 定义在这一层（几何）而不是模型那一层：`ICanvasPageSetup` 住在这儿，
 *  而模型那一层往下 import 它 —— 反过来就是一条环（这一族栽过，见下面 `columnsOf` 那段注）。 */
export type ICanvasFlowAlign = 'start' | 'center' | 'end' | 'stretch';

/** 页眉 / 页脚里的**一个槽**（一栏一个槽）。文本里可以拼公式，见 `i-canvas-hf.ts`。 */
export interface ICanvasHFSlot {
  /** 模板文本（`{page}` `{colPage}` 那种占位符） */
  text: string;
  /** 对齐，缺省居中 */
  align?: 'left' | 'center' | 'right';
  /** 字号档位。**每栏各管各的**（用户口径：「每栏是独立的，不要设置一处全部同步了」）；
   *  不写就吃这一块（页眉/页脚）上的缺省。
   *  ⚠️ 现在只是**兜底**：`size` 那个自由字号优先（老文件里只有 `tier`，照样生效）。 */
  tier?: 'title' | 'subhead' | 'body' | 'note';
  /** **字号**（px，整格）。给了它就用它，没给才看 `tier`。 */
  size?: number;
  /** **字体**（整格）：键在 `ICANVAS_HF_FONTS` 里（宋体/黑体/楷体/仿宋/雅黑）。
   *  ⚠️ 存**键**不存 CSS 字体栈：导出到 Word 要的是中文字体名，两边各按各的映射取。 */
  font?: string;
  /** **颜色**（整格，`#rrggbb`）。
   *  🔴 用户报过「颜色设置后在画布上不生效」—— 根因是**行内 mark**：光标收起来（没选字）时
   *  `setColor` 只是给「接下来打的字」挂了个待生效的 mark，已有的字与画布都不会变。
   *  页眉页脚是一行字，**整格一个颜色**才是用户要的语义 ⇒ 颜色落在这儿，渲染与导出都按它来。
   *  （老文件里那种行内 `span.style.color` 仍然照旧生效，见 `hfRichHtml`。） */
  color?: string;
  /** 距版心的距离（px）。同上：**每栏各管各的**，不写吃块级缺省。 */
  offset?: number;
}

/** 一张**底图**（页面底图、页眉页脚那条带子的底图，通用）。
 *
 *  ⚠️ 存 **data URL**（与元素里的图片同一个口径：`.ick` 的契约是「一份自包含 HTML 就是全部」——
 *  外链一个磁盘路径，换台机器或分享出去就是一张裂图）。 */
export interface ICanvasBgImage {
  src: string;
  /** 不透明度 0~1，缺省 1（不透明）。压淡一点可以当水印纸用 */
  opacity?: number;
  /** 铺法：`cover` 铺满并裁掉多余（缺省，纸面照片/信纸那种）/ `contain` 完整放进去（留白）/
   *  `repeat` 平铺（小图案做底纹） */
  fit?: 'cover' | 'contain' | 'repeat';
}

/** 一页的页眉（或页脚）：**按栏分槽** —— 给 1 个槽 = 整幅居中那一种，给 N 个 = 每栏一个
 *  （两栏卷「同一张纸上左右两个页码」就是这么来的，见 `i-canvas-hf.ts` 文件头）。 */
export interface ICanvasHeaderFooter {
  slots: (ICanvasHFSlot | null)[];
  /* 下面两格是**这一块的缺省**（每个槽可以各自盖掉）—— 只影响这一块，不再牵连另一边 */
  /* ⚠️ **没有「从第几页起」**（用户口径：「删除页码从第几页起，自动从第一个填写了页码的栏开始统计」）——
     编号自动从**第一个填了页码的栏**起算：前面那些没填的单元既不显示也不占号，
     所以封面/卷头不用配任何东西。 */
  /** **这一块的底图**：页眉铺在页眉那条带子上（纸宽 × 上边距）、页脚同理铺在下边距那条带上。
   *  带子按**整幅纸宽**铺（出血），这是信纸/卷头那种观感。 */
  background?: ICanvasBgImage;
  /** 距**版心**上下边缘的距离（px），缺省 14 */
  offset?: number;
  /** 字号档位，缺省 `note`（12px） */
  tier?: 'title' | 'subhead' | 'body' | 'note';
  /** **通栏**：这一条（页眉或页脚）**横跨整个版心**，不按栏切 —— **只有第 1 槽生效**。
   *
   *  用户口径 2026-10-08：「页眉页脚要支持设置成通栏」。多栏卷的卷头（「XX 中学 2026 学年
   *  期中考试」那种横贯整幅的大字）就是它：按栏分槽会把一句话劈成两半摆在两栏底下。
   *  ⚠️ 其余槽**留在模型里**，切回「按栏」时它们自己回来 —— 与「栏数改回两栏、第 2 槽就回来」
   *  是同一条规矩（别在切换那一下顺手搬字，搬了切回去就成了两份）。
   *  ⚠️ 缺省 `false` = 按栏分槽；**单栏页上两者本来就一样**，但这一项照样显示 ——
   *  「藏起来的设置等于没有」。 */
  span?: boolean;
}

/** 四边页边距（px @96dpi）。 */
export interface ICanvasMargin {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** 一份画布的纸张设置。**三格都可缺**，缺了吃缺省。 */
export interface ICanvasPageSetup {
  /** 纸张，只能取 `I_CANVAS_PAPERS` 里的 */
  paper?: PaperName;
  /** 方向。缺省 `'portrait'` = 「按 `PAPERS` 里存的样子画」（表里存的是竖版） */
  orientation?: 'portrait' | 'landscape';
  /** 页边距。**收数字也收四边**：数字 = 四边同数（老族那种写法，读得回来） */
  margin?: number | Partial<ICanvasMargin>;
  /** **奇偶页镜像**（用户口径 2026-10-19：「试卷的各种对齐」）：双面印刷时第 2、4…页
   *  左右边距对调，装订线始终落在内侧。缺省 false ⇒ 一个字节不变。 */
  mirrorMargins?: boolean;
  /** **基线网格**（px）：纵排时每一行的**起点**向上取整到这条网格线上（0 / 缺省 = 不吸附）。
   *  行高本身不缩放；行高是网格整数倍时，各行的基线自然对齐。 */
  baselineGrid?: number;
  /** **整页底图**（信纸/扫描件那种底），铺满整张纸、在所有内容**之下** */
  background?: ICanvasBgImage;
  /** **自动纵排**（用户口径 2026-10-07：「由于绝对定位，试卷当前排版能力较弱，在保持绝对定位基础上…」）。
   *
   *  🔴 开了它：位置**仍然写在模型里**（绝对坐标一个不少），只是**由流算出来再写回** ——
   *  所以预览、三个导出出口、撤销栈全都不用改（它们读的还是那些数）。
   *  ⚠️ 缺省 **false**：老卷子一件都不动（「我什么都没改它自己变了」是底线口径）。 */
  flow?: boolean;
  /** 纵排时的**段间距**（px）。缺省 {@link DEFAULT_FLOW_GAP} */
  gap?: number;
  /** ⚠️ **已退役（2026-10-12）：页面没有「对齐」这一维了** —— 每一页都是**自由**
   *  （各件保留自己的 `x`/`w`，见 {@link ICanvasPageSetup.cols} 上一段），自由档里没有「格」可对齐。
   *  面板上设它的那一排 2026-10-11 就撤了（用户口径「排布固定成自由，对齐一起删掉」），
   *  2026-10-12 起**连最后一个读者也没了**（`PackFrame.align` 页面不给这一位）。
   *  ⚠️ 老文件里那一格**原样留着**（没人读、也没人擦）：渲染一个像素都不变 ——
   *  投影/居中/撑满每趟都**把结果写回模型**（`reflow` 的 `placed` 覆盖 `x`/`w`），
   *  盘上那些数本来就是它们的输出。
   *
   *  ⚠️ 这一段**留着是为了别再有人照着老注释去写它**：它跟 {@link ICanvasPageSetup.layout}
   *  是同一天退役的一对（页面级「排布」与「对齐」），**两个都没有读者了**。
   *  ⚠️ **类型上留着、代码里不删这一位**：老文件里带着它，而**没有任何一处会去擦它** ——
   *  `setup` / `pageSetups[p]` 那两个对象一直是**整体展开**着走的（`setSetup` 是
   *  `{...model.setup, ...setup}`，`setPageSetup` 是 `{...(list[p] ?? {}), ...rest}`），
   *  迁移也只**加**键、从不删键 ⇒ 打开再存回去**逐字节相同**。
   *  🔴 别哪天「顺手清理」把它擦掉：那是拿用户的文件当草稿纸，而收益是零。 */
  align?: ICanvasFlowAlign;
  /** ⚠️ **已退役（2026-10-12）：页面没有「排布」这一维了 —— 每一页恒自由**。
   *
   *  退役它的那条口径（用户原话）：
   *
   *  > 分栏要和单栏一样的逻辑，当前分栏后许多地方逻辑变了，不要有特殊处理，
   *  > 分栏后里面的组件需要保持和单栏那样
   *
   *  真因：面板上「把栏数改成多栏」会**顺手把这一位清掉**（`ICanvasEditSections` 的 `setCols`）
   *  ⇒ **分栏页成了唯一一个「纵排」的页面**，比单栏多出一档**横向投影**（`packRows` 里那句
   *  `shift`：把件拽回栏左缘）。真机症状就是用户报的那条：「分栏后移动位置和缩放都不正常」——
   *  拖动 `x` 与拖**左**把手缩放全被弹回去。
   *
   *  🔴 **「自由」与「哪一格」是两件事，页面这一层只该有后者**：单栏页那一格是**版心**、
   *  分栏页那一格是**某一栏**（`cols`）。扣掉「那一格」的差，两层算的必须**是同一套**。
   *
   *  ⚠️ **不必迁移、版面一个像素不变**：投影是**幂等**的，而它每趟的结果都由 `reflow`
   *  **写回模型**（`placed` 覆盖 `x`/`w`）⇒ 盘上那些数本来就是投影的输出，关掉它原样落回原地。
   *  ⚠️ 老文件里若还带着这一格（`layout: 'stack' | 'column'`），**没有一个读者**：
   *  渲染、导出、迁移都不碰它，只当它是 JSON 里一段没人认得的字节 ——
   *  而它照样**原样存回去**（理由与隔壁 `align` 那一段同一条），所以打开再存回去**逐字节相同**。 */
  layout?: 'column' | 'stack';
  /** **分栏数**（1 = 不分栏，缺省；语文/英语卷那种两栏卷用得上）。
   *
   *  🔴 它是**页面级**的（像 Word 的 `w:cols`），不是「一个容器」—— 容器跨不了页，
   *  而两栏卷最需要分栏的恰恰是**长文段**（现代文阅读）：它得从第 1 栏底接到第 2 栏、再接下一页。
   *  所以「每栏各自一条流」是**同一个排法在每一栏里各跑一遍**，天然跨页。 */
  cols?: number;
  /** 分栏之间的**栏间距**（px）。缺省 {@link DEFAULT_COL_GAP} */
  colGap?: number;
  /** 分栏里**往哪边走**（只有 `cols > 1` 时有意义）。缺省 `'vertical'`。
   *
   *  · `'vertical'`（先竖后横）：填满第 1 栏再第 2 栏 —— 试卷/Word 那种，
   *    长文段能从第 1 栏底接到第 2 栏；
   *  · `'horizontal'`（先横后竖 = **从左流向右**）：一行一件从左到右排过去，
   *    排满一栏数再下一行 —— 短条目（选项、词语、答案）成排铺开时用它。 */
  colFlow?: ICanvasColFlow;
  /** **识别分栏件收进栏宽**（用户口径 2026-10-18：「还有超出栏的内容」）：
   *  只由 OCR 导入在识别出多栏时写 true —— 识别出来的块宽是按**整页**量的，落到两栏里会
   *  横穿到下一栏。写着它，`reflow` 把每一件收进 `colW`；单栏 / 手工分栏的页面不受影响。
   *
   *  纯属新增可选键 ⇒ 老文件一个字节不变、不抬模型版本。 */
  colFit?: boolean;
  /** **页眉**：按栏分槽（不分栏时一个槽就够）—— 见 `ICanvasHeaderFooter` / `i-canvas-hf.ts` */
  header?: ICanvasHeaderFooter;
  /** **页脚**：同上（页码绝大多数时候住这儿） */
  footer?: ICanvasHeaderFooter;
  /** **自定义页尺寸**（px @96dpi）。
   *
   *  🔴 它是给「**识别进来的那一页**」用的：扫描件的页尺寸是接口按原图给的
   *  （实测 1819×1287、1280×1812 这种），**不是任何一种纸张** —— 转换那一刻必须原样保住，
   *  否则用户一转，版面就按 A4 重排了。
   *  优先级：**写了 `paper` 就按 paper**（用户明确选了纸），没写 paper 才用 custom。 */
  custom?: { w: number; h: number };
}

const px = (mm: number) => Math.round((mm / 25.4) * 96);

/** 纸面外廓的**毫米**尺寸。横版把长边短边换个个儿。 */
export function paperSizeMm(name: PaperName, orientation: 'portrait' | 'landscape' = 'portrait'): { w: number; h: number } {
  const [w, h] = PAPERS[name] ?? PAPERS[DEFAULT_PAPER];
  return orientation === 'landscape' ? { w: h, h: w } : { w, h };
}

/** 纸面外廓的**像素**尺寸（px @96dpi）。 */
export function paperSizePx(name: PaperName, orientation: 'portrait' | 'landscape' = 'portrait'): { w: number; h: number } {
  const mm = paperSizeMm(name, orientation);
  return { w: px(mm.w), h: px(mm.h) };
}

/** 把 `setup.margin` 规整成四边。
 *
 *  ⚠️ 非数一律回缺省 —— 它最后会变成版心与导出参数，**一个 NaN 就能让整页算不出来**
 *  （与 `i-canvas-pad.ts` 里那条同一个道理）。负数也当没给。 */
export function marginOf(setup?: ICanvasPageSetup | null): ICanvasMargin {
  const m = setup?.margin;
  if (m === undefined || m === null) return { top: DEFAULT_MARGIN_PX, right: DEFAULT_MARGIN_PX, bottom: DEFAULT_MARGIN_PX, left: DEFAULT_MARGIN_PX };
  if (typeof m === 'number') {
    const v = fixed(m);
    return { top: v, right: v, bottom: v, left: v };
  }
  return { top: fixed(m.top), right: fixed(m.right), bottom: fixed(m.bottom), left: fixed(m.left) };
}

/** 一个边距值：非有限数 / 负数 → 缺省；上限 200（老族的 `MARGIN_MAX`，超过就没版心了） */
const MARGIN_MAX = 200;
function fixed(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_MARGIN_PX;
  return Math.min(MARGIN_MAX, Math.round(n));
}

/** **一份画布该用哪套几何**：纸面尺寸 + 四边边距 + 版心尺寸。
 *  渲染、编辑、导出三处**都从这里取**，谁也不许自己拼纸面算术 ——
 *  散着写就是「画布上是 A4、导出件里是 Letter」。 */
export function pageGeometryOf(setup?: ICanvasPageSetup | null): ICanvasPageGeometry {
  return geometryOf(setup);
}

/** **一页的几何**：纸面尺寸 + 四边边距 + 版心尺寸。 */
export interface ICanvasPageGeometry {
  paper: PaperName;
  /** 页尺寸不是按纸张算的，而是识别原图给的那个（`setup.custom`） */
  custom: boolean;
  orientation: 'portrait' | 'landscape';
  /** 纸面（px @96dpi） */
  w: number;
  h: number;
  margin: ICanvasMargin;
  /** 版心（纸面减四边边距）—— 编辑态那条虚线框、导出的正文区都用它 */
  contentW: number;
  contentH: number;
}

function geometryOf(setup?: ICanvasPageSetup | null): ICanvasPageGeometry {
  const named = setup?.paper && PAPERS[setup.paper] ? setup.paper : undefined;
  const orientation = setup?.orientation === 'landscape' ? 'landscape' : 'portrait';
  // 没点名纸张、但有自定义尺寸 ⇒ 用自定义（识别进来的那一页）；两者都没有才回落 A4
  const c = setup?.custom;
  const customOk = !named && !!c && Number.isFinite(c.w) && Number.isFinite(c.h) && c.w > 0 && c.h > 0;
  const paper = named ?? DEFAULT_PAPER;
  const { w, h } = customOk ? { w: Math.round(c!.w), h: Math.round(c!.h) } : paperSizePx(paper, orientation);
  const margin = marginOf(setup);
  return {
    paper,
    /** 这一页是不是「自定义尺寸」（识别进来的那种）。界面据此把纸张下拉显示成「原图尺寸」 */
    custom: customOk,
    orientation,
    w,
    h,
    margin,
    // 版心不许算成负数（边距给到 200 而纸又很小的时候）—— 兜一个最小 1px，让界面还能画
    contentW: Math.max(1, w - margin.left - margin.right),
    contentH: Math.max(1, h - margin.top - margin.bottom),
  };
}

/** 🔴 **这三件原来住在 `i-canvas-flow.ts`**（2026-10-08 搬到几何这一层）。
 *
 *  搬的理由是**一条真实的环**：页眉页脚要按栏分槽，所以 `i-canvas-hf.ts` 一直 import 着
 *  `columnsOf`；而这一轮做的「版心给页眉页脚让位」是**排版**的事，`i-canvas-flow.ts`
 *  又得反过来 import `i-canvas-hf.ts` 的 `contentGeometryOf` —— 两个模块互相 import，
 *  在这台机器上就是那份「整页白屏、屏幕上还不报」的老账（这个仓吃过一次）。
 *  而 `columnsOf` 本来就只是 `pageGeometryOf(setup)` 上折出来的一层（纯函数、不碰模型），
 *  放进几何这一层名正言顺 —— 于是 hf 只往「下」import，环就没了。 */

/** 分栏最多几栏。**它不是防手滑，是防界面**：栏再多一条就是一句字，没人这么出卷子。 */
export const MAX_COLS = 4;

/** 一页**分栏之后**每栏的几何。`1 栏 ⇒ null`（不分栏）。 */
export interface ICanvasColumnSpec {
  count: number;
  colW: number;
  gap: number;
  left: number;
  /** 先竖后横（`'vertical'`，缺省）还是先横后竖（`'horizontal'` = 从左流向右） */
  flow: ICanvasColFlow;
}

/** 从页面设置读出栏参数。**1 栏 ⇒ `null`**（= 不分栏，走老路：`x` 一格不动）。 */
export function columnsOf(setup?: ICanvasPageSetup | null, page = 0): ICanvasColumnSpec | null {
  const want = Math.round(Number(setup?.cols ?? 1) || 1);
  if (want <= 1) return null;
  const count = Math.min(MAX_COLS, want);
  const geo = pageGeometryOf(setup);
  const gap = Math.max(0, Number(setup?.colGap ?? DEFAULT_COL_GAP) || 0);
  // 奇偶页镜像：偶数页（下标 1、3…）的栏从**右页边距**起算
  const left = setup?.mirrorMargins && page % 2 === 1 ? geo.margin.right : geo.margin.left;
  return {
    count,
    colW: Math.max(40, (geo.contentW - (count - 1) * gap) / count),
    gap,
    left,
    flow: setup?.colFlow === 'horizontal' ? 'horizontal' : 'vertical',
  };
}
