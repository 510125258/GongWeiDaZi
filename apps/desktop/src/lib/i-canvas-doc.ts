/** 画布模型的**增删改 + 撤销栈** —— 全是纯函数：进去一个模型、出来一个新模型。
 *
 *  ⚠️ **为什么整份快照而不是记「操作」**：一份试卷撑死几百个元素（`MAX_ELEMENTS` 那个量级），
 *  快照就是一次浅拷贝，而**记操作要实现每一种操作的逆**（拖一次要记住原来的 x/y、
 *  改一次字号要记住原来的号……漏一个就是「撤销了但没完全撤销」）。快照换的是内存，
 *  省下的是**每一处新增操作都要记得写逆操作**这件事。上限由 `CanvasHistory` 兜。
 *
 *  ⚠️ 这些函数**不碰 DOM、不碰文件、不碰 React** —— 它们能被单测逐条钉住，
 *  而「拖动时元素抖」「撤销回不去」这类毛病全都出在这一层。
 */

import { pageGeometryOf } from './i-canvas-geometry';
import {
  I_CANVAS_EL_SPECS,
  type ICanvasBoxLayout,
  type ICanvasElBase,
  type ICanvasBubblesEl,
  type ICanvasCell,
  type ICanvasGridEl,
  I_CANVAS_MODEL_VERSION,
  type ICanvasChoiceEl,
  type ICanvasDocModel,
  type ICanvasEl,
  type ICanvasElKind,
  type ICanvasFillEl,
  type ICanvasPageNumEl,
  type ICanvasPageSetup,
  type ICanvasRuleEl,
  type ICanvasShapeEl,
  type ICanvasShapeVariant,
  type ICanvasTableEl,
  type ICanvasTextEl,
  type ICanvasWatermarkEl,
} from './i-canvas-model';
// 🔴 **文字链的机械单独一个模块**（第八十七轮）：删件要补链上的缺口，而 `i-canvas-text-flow.ts`
//    已经在 import 这一份了 —— 链那套放这儿或放那儿都成环（反向 import 在本仓吃过亏）。
import { relinkOf, spliceChains } from './i-canvas-chain';
// 树的通用机械（第一百二十轮搬到叶子上：链那一套也要深度遍历 / 深度改写，留这儿会成环）
import { eachKidList, editDeep, kidsLayersOf } from './i-canvas-tree';
// 旋转那一套几何（`moveOutOfCell` 要用：外面那张表转过 ⇒ 表内位置得先转回纸面）
import { elAngleOf, rotAbout } from './i-canvas-rotate';
// 形状的**目录**（每一档的缺省尺寸；`newElement` 与 `insertSizeFor` 都读它）
import { shapeDefOf } from './i-canvas-shape';
// 表格的结构与几何**只有那一份**（渲染/排版/命中/导出都读它）
import {
  TABLE_DEFAULT_COLS,
  TABLE_DEFAULT_PAD,
  TABLE_DEFAULT_ROWS,
  anchorAt,
  cellBoxOf,
  colsOf,
  csOf,
  defaultTableBorder,
  flatCellKidsOf,
  gridFromHtml,
  gridOf,
  newCell,
  padSidesOf,
  rowsOf,
  rsOf,
  tableBoxes,
} from './i-canvas-table';

/** 一份画布最多几个元素。**防的是死循环**（一次性插几千个），不是防正常人。 */
export const MAX_ELEMENTS = 2000;
/** 页数上限 */
export const MAX_PAGES = 200;

let seq = 0;
/** 元素 id。**不依赖 `crypto.randomUUID`**（旧 WebView 里不一定有），用「时间 + 自增」就够：
 *  它只在**一份文件内部**要唯一，而一份文件不会在同一个毫秒里造两个元素。 */
export function newId(): string {
  seq += 1;
  return `e${Date.now().toString(36)}${seq.toString(36)}`;
}

/** **一份新 `.ick` 的缺省设置**：只剩**纵排**（`flow`）这一个开关。
 *
 *  🔴 2026-10-11 起「自动纵排」那颗开关与「版式」卡里的「排布」那一行**都撤掉了**
 *  （用户口径：「版式中删除排布，直接自由；删除自动纵排开关，直接纵排」）——
 *  于是「一份新卷子长什么样」这件事**不再有任何面板入口**，只能在造它的那一处写死。
 *  ⚠️ 从前这里还有第二位 `layout: 'stack'`；2026-10-12 起**页面恒自由**（那是唯一的档，
 *  见 {@link ICanvasPageSetup.layout}），写不写都一样，于是**不写**。
 *  🔴 **`flow` 这一位仍然必须写**：它是纵排的总闸（`reflow` 只在 `flow === true` 时才排），
 *  缺了它新卷子里画的件会**原地叠着**、谁也不让谁。自由 ≠ 不排版 —— 自由是「排，但不动你的 `x`/`w`」。
 *
 *  ⚠️ **不能靠迁移兜住**（`migrateCanvasModel` 那两趟）：`blankModel` 带出来的 `version`
 *  已经是当前那一版，而迁移只认 `version < 当前`。所以新建那条路（`client-api.ts` 的
 *  「新建文件」）必须显式把这一份摊进去 —— 漏了的症状是「新建的空卷子纵排没开，
 *  而面板上已经没有地方能打开了」。
 *  ⚠️ `blankModel()` 自己**仍然默认给空的**：几十条单测拿它当「不排版的那个底座」用，
 *  在这里塞默认值等于把它们全部改写。 */
export const I_CANVAS_FLOW_DEFAULTS: ICanvasPageSetup = { flow: true };

/** 新建一份空白画布模型 */
export function blankModel(setup: ICanvasPageSetup = {}): ICanvasDocModel {
  return { version: I_CANVAS_MODEL_VERSION, setup, pages: 1, elements: [] };
}

/** 造一个元素（元素库点一下就走它）。
 *
 *  `x/y` 是**页内坐标**；调用方给的是「插到哪儿」（通常是当前页中心，再减半个默认尺寸）。
 *  `seed` 让调用方盖掉默认内容（比如从识别迁移过来的文字块）。 */
export function newElement(kind: ICanvasElKind, page: number, x: number, y: number, seed: Partial<ICanvasEl> = {}): ICanvasEl {
  const size = I_CANVAS_EL_SPECS[kind].size;
  const base = { id: newId(), page, x: Math.round(x), y: Math.round(y), w: seed.w ?? size.w, h: seed.h ?? size.h };
  switch (kind) {
    case 'text':
      return { ...base, kind, text: '', tier: 'body', ...(seed as Partial<ICanvasTextEl>) } as ICanvasTextEl;
    case 'formula':
      return { ...base, kind, tex: 'x^2+y^2=r^2', ...seed } as ICanvasEl;
    // 🔴 **占位件**（用户口径 2026-10-16：「添加一个类似 irt 的点位组件」→ 确认＝占位组件）：
    //    与报表那边的 `spacer` 同一档 —— **一个协议字段都没有**、产物里什么都不画，只占住那块版面。
    case 'spacer':
      return { ...base, kind, ...seed } as ICanvasEl;
    case 'fill':
      return { ...base, kind, span: 96, style: 'underline', ...(seed as Partial<ICanvasFillEl>) } as ICanvasFillEl;
    case 'table': {
      // 新插的表格 = **2×2 空格子**（用户口径 2026-10-10：表格取代容器）。
      // ⚠️ 从前这里给的是一段 `<table>` HTML —— 那段字符串只读（不能加行加列、
      //    不能合并、不能往格里放件），正是这次要换掉的东西。
      // ⚠️ **第一格不先塞一件文字**（与容器不同）：表格有框线，插出来就看得见；
      //    空格子是「等你往里放东西」，塞一件空文字反而要多删一次。
      // ⚠️ **新插的表预设「网格」**（用户口径 2026-10-11「做到类似 word 的功能」）：
      //    插出来就有一圈框 + 内线，像 Word 的缺省表。**存量 `.ick` 不受影响** ——
      //    那些表压根没有 `border` 键，而「没有 `border` = 不画线」是渲染那一层的判据。
      const want = seed as Partial<ICanvasTableEl> & { rows?: number };
      const cols = Math.max(1, Math.round(Number(want.cols ?? TABLE_DEFAULT_COLS) || 1));
      const rows = Math.max(1, Math.round(Number(want.rows ?? TABLE_DEFAULT_ROWS) || 1));
      return {
        ...base,
        kind,
        cols,
        border: defaultTableBorder(),
        grid: Array.from({ length: rows }, () => Array.from({ length: cols }, () => newCell())),
        ...(seed as Partial<ICanvasTableEl>),
      } as ICanvasTableEl;
    }
    case 'image':
      return { ...base, kind, src: '', ...seed } as ICanvasEl;
    case 'choice':
      return {
        ...base,
        kind,
        layout: 'row',
        bracket: 'paren',
        items: [
          { key: 'A', text: '' },
          { key: 'B', text: '' },
          { key: 'C', text: '' },
          { key: 'D', text: '' },
        ],
        ...(seed as Partial<ICanvasChoiceEl>),
      } as ICanvasChoiceEl;
    case 'rule':
      return { ...base, kind, weight: 1, ...(seed as Partial<ICanvasRuleEl>) } as ICanvasRuleEl;
    case 'grid':
      // 插出来先给**田字格**（幼儿园/小学用得最多那一档）；行数按框高与格边长反推，别插出一个半格
      return {
        ...base,
        kind,
        variant: 'tian',
        cols: Math.max(1, Math.round(base.w / 48)),
        rows: Math.max(1, Math.round(base.h / 48)),
        ...(seed as Partial<ICanvasGridEl>),
      } as ICanvasGridEl;
    case 'bubbles':
      // 插出来先给「第 1-20 题、每题 4 个涂点」—— 一张答题卡最常见的那一段
      return {
        ...base,
        kind,
        variant: 'letters',
        from: 1,
        to: 20,
        count: 4,
        perColumn: 5,
        shape: 'box',
        showNumbers: true,
        ...(seed as Partial<ICanvasBubblesEl>),
      } as ICanvasBubblesEl;
    case 'shape':
      // 缺省一个**空矩形**：真正的形状由元素库那一格给（`seed.variant`）—— 用户口径 2026-10-13
      // 第一百二十八轮「一组磁贴、一种形状一格」，所以这里那个 `variant` 只是**兜底**
      // （AI / 测试直接调 `newElement('shape')` 时落成一个矩形，比落成某个偏门形状好懂）。
      return { ...base, kind, variant: 'rect', color: '#333333', weight: 1, ...(seed as Partial<ICanvasShapeEl>) } as ICanvasShapeEl;
    case 'pagenum':
      return { ...base, kind, format: 'n-of-m', align: 'center', ...(seed as Partial<ICanvasPageNumEl>) } as ICanvasPageNumEl;
    case 'watermark':
      return { ...base, kind, text: '内部资料', angle: -30, opacity: 0.12, size: 48, ...(seed as Partial<ICanvasWatermarkEl>) } as ICanvasWatermarkEl;
    case 'binding':
      // 新插的装订栏**三样都带**（字 + 虚线 + 剪刀位）—— 这正是试卷惯例那一条，
      // 要改的在右栏里改（`canvasEdit` 的装订栏属性那块）
      return { ...base, kind, text: '密 封 线 内 不 要 答 题', dashed: true, scissors: true, ...seed } as ICanvasEl;
  }
}

/** **插进来的默认尺寸按版心算**。
 *
 *  `I_CANVAS_EL_SPECS` 那张表里写的是 **A4 版的数**（文字 400 = 版心六成、线条「横贯版心」…）——
 *  换 A3 / 8开 / 16开 / 改边距之后，那几个数就不对了：真机上 A4 改 A5 之后，
 *  按版心宽插的卷头横着挂在纸外面；装订栏恒 600 高，在 A3（版心 1475 高）上只到一半。
 *  `i-canvas-template.ts`（试卷卷头）**一开始就是从版心算的** —— 这里补上同一件事。
 *
 *  ⚠️ **只有「与纸同量级」的那几样跟着走**（文字/表格/选项组/线条/装订栏）；
 *  填空、图片、形状、页码那种本来就小的**照旧** —— 它们在 A3 上也还是那么大。
 *  ⚠️ 形状 2026-10-13（第一百二十八轮）起按**变体**取尺寸：`variant` 那一位只有它用得上。 */
export function insertSizeFor(
  kind: ICanvasEl['kind'],
  geo: { contentW: number; contentH: number },
  /** 只有 `shape` 用得上：形状每一档的缺省尺寸不一样（见 `lib/i-canvas-shape.ts` 的 `size`）。 */
  variant?: ICanvasShapeVariant,
): { w: number; h: number } {
  const base = I_CANVAS_EL_SPECS[kind].size;
  const cw = Math.max(40, Math.round(geo.contentW));
  const ch = Math.max(40, Math.round(geo.contentH));
  switch (kind) {
    // 形状：**一档一个缺省尺寸**（一条直线与一个五角星当然不该同样大）——
    // 目录里没给 `size` 的档回落到库表那一份。
    case 'shape':
      return { ...shapeDefOf(variant).size };
    // 文字／表格／选项组：原来是 A4 版心的六成左右 ⇒ 按同一个比例走
    case 'text':
      return { w: Math.round(cw * 0.6), h: base.h };
    case 'table':
      return { w: Math.round(cw * 0.62), h: base.h };
    case 'choice':
      return { w: Math.round(cw * 0.62), h: base.h };
    // 涂卡区：答题卡那一栏是**整幅宽**（一列题号 + 一排涂点，窄了就得折成很多列）
    case 'bubbles':
      return { w: Math.round(cw * 0.94), h: base.h };
    // 格线：按「一行 8 个格子」给宽（`newElement` 拿它反推行列数），高按 A4 版心的一半
    case 'grid':
      return { w: Math.round(cw * 0.62), h: Math.round(base.h * 0.9) };
    // 「横贯版心」那一条（库表里的注释本来就是这么写的，只是数写死成了 400）
    case 'rule':
      return { w: cw, h: base.h };
    // 密封线竖贯版心 —— 恒 600 的话在 A3 上只到一半
    case 'binding':
      return { w: base.w, h: ch };
    default:
      return { ...base };
  }
}

/* ----------------------------- 增删改（纯） ----------------------------- */

export function addEl(model: ICanvasDocModel, el: ICanvasEl): ICanvasDocModel {
  if (model.elements.length >= MAX_ELEMENTS) return model;
  // 新元素落在它自己那页的最上面（后加的在上），但**页号越界就夹回来** ——
  // 删页之后残留的元素可能指着一页不存在的纸
  const page = clampPage(el.page, model.pages);
  return { ...model, elements: [...model.elements, { ...el, page }] };
}

export function addEls(model: ICanvasDocModel, els: readonly ICanvasEl[]): ICanvasDocModel {
  return els.reduce((m, e) => addEl(m, e), model);
}

/* ------------------------------- 老文件迁移 ------------------------------- */

/** **把老版本的岛搬到当前形状**（`readModel` 读岛之后、认形状之前的**第一件事**）。
 *
 *  ## 1 → 2（2026-10-10）
 *
 *  两件事一起发生，都是用户那一天拍的口径：
 *   · **表格从「一段 `<table>` HTML」变成结构化的格子**（`grid` + 列宽比例）——
 *     「让表格可以支持嵌套，也可以放其它元素，支持合并单元格」；
 *   · **容器（`block`）取消**，它的位置由表格顶上（「删除容器，增强表格…取代容器」）。
 *
 *  🔴 **这一趟是必须的，不是可选的**：`block` 一旦从元素种类里拿掉，`elementHtml` 就没有
 *  `case 'block'` 了 ⇒ 老文件里那些容器会在渲染时**整棵消失**，而且**一声不响**
 *  （`.filter(Boolean)` 把空串滤掉，屏幕上只是「东西没了」）。
 *
 *  ⚠️ **`block → 1×1 表格`是逐像素无损的**：容器那套排布字段原样搬进格子、子件坐标也是同一套
 *  （两者都相对那个框的左上角），**一个字段都不用补**。
 *  ⚠️ 从前这里还写着「必须显式写 `border: none`」（那时表格缺省那圈 1px `#333` 会让老容器突然
 *  长出框来）—— 用户口径 2026-10-10「把表格改成布局，只显示虚线不需要实际线框」之后，
 *  `border` 这个字段**整个没有了**，那一句随之作废。
 *  ⚠️ 没有岛的 HTML、以及人工删掉的老卷子**不在射程里**（`readModel` 对它们返回 `null`）。
 *  ⚠️ 迁移**单向**：格子能表达 HTML 表达不了的东西（格里放件、拖列宽、合并）。
 *
 *  ## 2 → 3（2026-10-11）与 3 → 4（2026-10-11）—— **这两趟今天一个键都不写了**
 *
 *  🔴 **2026-10-12 起它们空转**（用户口径：「分栏要和单栏一样的逻辑，当前分栏后许多地方逻辑变了，
 *  不要有特殊处理，分栏后里面的组件需要保持和单栏那样」）：页面不再有「排布」这一维，
 *  **每一页恒自由**（见 {@link ICanvasPageSetup.layout} 与 `i-canvas-flow.ts` 的 `PackFrame.free`）
 *  —— 它们当年费劲要达成的那件事（「让这一页自由 / 别动用户手摆的坐标」）**就是现在唯一的那一档**，
 *  于是没有键可写。迁移「只加不减」这条底线照旧，只是这两趟连加都不用加了。
 *
 *  **2 → 3 当年拆的是什么**：页面级的「左」从前**一身兼两职** —— 在**不分栏**的页面上
 *  `align: 'start'` 走的是「`x` 一格不动」那条近路，于是「版式」卡里点「左」**屏幕上什么都不发生**
 *  （用户口径：「版式的左对齐不生效」）；那其实是「自由摆放」那件事蹭了「左」这个名字。
 *  那一趟把它们分开：`align: 'start'` ＝ **真贴版心左缘**（与『中』『右』一视同仁，见
 *  `i-canvas-flow.ts` `packRows` 里那一处 `shift`），`setup.layout: 'stack'` ＝ **自由**
 *  （右栏「版式」卡那一行「排布」）＝ 各件保留自己的 `x`/`w`，只依次往下堆。
 *  ⚠️ 那一趟**只搬「不分栏」的页面**（`columnsOf(...) === null`）：那一档从前**才是**
 *  「`x` 一格不动」，搬过去版面一个像素不变（用户口径「你手摆过的卷子不动」）；
 *  分栏页故意不搬 —— 它那一档从前的算法是「把件**收进它那一栏**」，搬成自由会把件撒到栏外。
 *
 *  **3 → 4 当年钉的是什么**：「自动纵排」那颗开关与「版式」卡里的「排布」那一行**一起撤掉**
 *  （用户口径：「版式中删除排布，直接自由；删除自动纵排开关，直接纵排」）—— 从此面板上没有关掉
 *  它们的地方，缺省那一档成了**唯一**那一档，于是把 `setup.flow: true` 与**不分栏**页面的
 *  `layout: 'stack'` 钉进模型。⚠️ 它同样**不碰分栏页**。
 *  ⚠️ 当年 `align` 一个字节都不擦（它会顺着 `setupOfPage` 被后面的页面继承，擦第 1 页可能改到
 *  第 3 页的版面）—— 这条今天照旧，而且更彻底：**页面上没有人读它了**。
 *
 *  🔴 **那两趟都绕开分栏页，正是这一轮那个 bug 的根**：分栏页因此成了盘上唯一一个「纵排」
 *  的页面，比单栏多出一档横向投影 —— 真机症状就是用户报的「分栏后移动位置和缩放都不正常」。
 *  ⚠️ 判「分不分栏」要看**叠完差量的那一份**（`pageSetups` 存的是差量，`cols` 可能只在
 *  `setup` 里）—— 这一条今天仍然成立，`pinFlow` 那里照旧按页把两份合起来问。
 *  ⚠️ 老文件里那些 `align` / `layout` 现在是**死值**（一个读者都没有），**原样存着**，
 *  渲染一个像素都不变 —— 别再照着上面这两段去改代码，还活着的那半在 {@link pinFlow} 里。 */
export function migrateCanvasModel(model: ICanvasDocModel): ICanvasDocModel {
  const version = Number(model.version ?? 0) || 0;
  if (version >= I_CANVAS_MODEL_VERSION) return model;
  const migrated: ICanvasDocModel = { ...model, elements: model.elements.map((el) => migrateEl(el)) };
  // 🔴 **v5：把旧的「机器链」翻成有向链**（不翻就是断链 —— 当年切出来的每一件都成孤件，
  //    屏幕上那段字散成几块，见 `I_CANVAS_MODEL_VERSION` 的 v5 注）
  const chained = version < 5 ? chainifyLegacy(migrated) : migrated;
  const elements = chained.elements;
  const setup = pinFlow(model.setup, model.setup); // 顶层的 `d` 与 `eff` 本来就是同一份
  // ⚠️ **没动的那几页要留住对象身份**（没得改就原样返回）：老文件里绝大多数页与这一趟无关，
  //    整份重建一次数组只会让「设置那一份一个字节都没变」这句话查不出来。
  const diffs = model.pageSetups?.map((d) => (d ? pinFlow(d, { ...model.setup, ...d }) : d));
  const moved = diffs?.some((d, i) => d !== model.pageSetups![i]) === true;
  const out: ICanvasDocModel = { ...model, version: I_CANVAS_MODEL_VERSION, elements, setup };
  return moved ? { ...out, pageSetups: diffs } : out;
}

/** **v4 → v5：把旧的「机器链」翻成有向链**（`contOf` 分组 ⇒ 组内顺序补出 `contNext`）。
 *
 *  ## 为什么非迁不可
 *
 *  老文件里那几件只有 `contOf`（＝「我属于哪条链」，**平的** —— 当年 `splitForColumns`
 *  给**每个续件**都写链首 id，不是写上一件），而新口径的流向靠 `contNext`。
 *  不迁的话每一件都成了孤件：链首只显示它自己那一截、后面的件各自显示各自的，
 *  屏幕上那段字**散成几块**（且不报错）。
 *
 *  ## 次序从哪儿来：**数组序**
 *
 *  🔴 `contOf` 是平的 ⇒ 它**说不出**谁在谁后面。可当年那条链**在数组里就是连着、按序的**：
 *  `splitForColumns` 把一整条链**发在链首原来那个位置上**（`elements.push(...next)`），
 *  此后 `reflow` 只改那五个几何数、**从不打乱数组序**。所以「数组序」＝当年那套次序，
 *  而且比按坐标重排更准（分栏时 `y` 到下一栏会跳回去，按 `y` 排会把两栏交错）。
 *  ⚠️ 组内**先把链首提到最前**再按数组序排：老数据里续件可能排在链首前面
 *  （复制粘贴、`insertAfterDeep` 之类留下的），那种组的数组序里链首不在头一个。
 *  ⚠️ 只有一个成员的组（孤儿，或者用户就那一件）**一个字节都不写**。
 *  最后一律交给 `relinkOf` 重写两位指针 ——「补 `contNext`」与「把 `contOf` 从平的收成链式」
 *  是同一件事的两面，分两处写必然打架。 */
function chainifyLegacy(model: ICanvasDocModel): ICanvasDocModel {
  const texts = model.elements.filter((e): e is ICanvasTextEl => e.kind === 'text');
  const ids = new Set(texts.map((t) => t.id));
  const groups = new Map<string, ICanvasTextEl[]>();
  for (const t of texts) {
    // `contOf` 指向一个**已不在**的件（旧的悬空数据）⇒ 这一件自己就是链首
    const head = t.contOf && ids.has(t.contOf) && t.contOf !== t.id ? t.contOf : t.id;
    const g = groups.get(head);
    if (g) g.push(t);
    else groups.set(head, [t]);
  }
  const next = new Map<string, string>();
  for (const [head, group] of groups) {
    const first = group.find((m) => m.id === head);
    const members = first ? [first, ...group.filter((m) => m !== first)] : group;
    // 链尾不写（`contNext` 缺失 = 到这里为止）
    for (let i = 0; i + 1 < members.length; i += 1) next.set(members[i].id, members[i + 1].id);
  }
  let changed = false;
  const elements = model.elements.map((el) => {
    if (el.kind !== 'text') return el;
    const w = next.get(el.id);
    if ((el.contNext ?? undefined) === w) return el;
    changed = true;
    const { contNext: _n, ...rest } = el;
    return (w ? { ...rest, contNext: w } : rest) as ICanvasTextEl;
  });
  return relinkOf(changed ? { ...model, elements } : model);
}

/** **纵排**（见上面 3 → 4 那一段）。没得改的**原样返回**（对象身份别乱动）。
 *
 *  🔴 它从前叫 `pinFlowFree`、还兼着写 `layout: 'stack'` —— 2026-10-12 起**只剩 `flow` 这一半**：
 *  页面恒自由（见 {@link ICanvasPageSetup.layout}），那一半写不写都一样，于是不写。
 *  `flow` 落在哪一份上都行（`setup` 是整份的，差量里那一个是老文件里留下的）：
 *  只在**这一份**上写，不往差量里凭空加整份的开关。
 *  ⚠️ 判据看的是 **`eff`**（这一页实际生效的那一份）而不是 `d`：这一页已经在上一页那儿继承到
 *  「纵排」时**一个键都不写**（差量里不该凭空多出别的格子，对象身份也留住）。
 *  ⚠️ 顶层的 `setup` 传进来时 `d` 与 `eff` 就是同一份 —— 那一路本来就等价。 */
function pinFlow<T extends Partial<ICanvasPageSetup>>(d: T, eff: ICanvasPageSetup): T {
  if (eff.flow === true) return d;
  return { ...d, flow: true };
}

/** **老文件里的「容器」**（v1 有、v2 删了）。
 *
 *  🔴 只在**迁移**这一处出现 —— 故意**不放进 `i-canvas-model.ts`**：那边一旦留着它，
 *  「元素种类加一个就得在 `I_CANVAS_EL_SPECS` 里补一行」那道编译期守卫就绕得过去了
 *  （而绕过去的症状是运行时的 `undefined.size`）。
 *  形状照抄元素基类，只有 `kind` 钉成 `'block'`、多一层 `children`。 */
type ICanvasBlockLegacy = Omit<ICanvasElBase, 'kind'> & ICanvasBoxLayout & { kind: 'block'; children: ICanvasEl[] };

/** 一件（连带整棵子树）搬到当前的形状。没得改的**原样返回**（对象身份别乱动）。 */
function migrateEl(el: ICanvasEl | ICanvasBlockLegacy): ICanvasEl {
  if (el.kind === 'block') return tableFromBlock(el);
  if (el.kind === 'table') {
    const v1 = el as ICanvasTableEl & { html?: unknown };
    return typeof v1.html === 'string' ? tableFromV1(v1) : el;
  }
  return el;
}

/** 容器 → **1×1 表格**（内容、坐标、排布字段一个不少，屏幕上逐像素不变）。
 *  ⚠️ 从前这里还给这张表写一条 `border: { outer:'none', inner:'none' }`（容器本来就没有框线）——
 *  「表格改成布局」之后 `border` 这个字段**整个没有了**（渲染里没有网格 ⇒ 也没有线），
 *  这一句随之删掉：迁移出来的表与今天新建的表**长得一样**。 */
function tableFromBlock(b: ICanvasBlockLegacy): ICanvasTableEl {
  const { kind: _kind, children, ...rest } = b;
  const cell: ICanvasCell = { children: children.map((c) => migrateEl(c)), ...boxLayoutOf(b) };
  return {
    ...rest,
    kind: 'table',
    cols: 1,
    grid: [[cell]],
  };
}

/** 把「盒子里怎么排」那一套字段**照原样**搬过来：只留**填过的**（不留一堆 `undefined` 噪声）。 */
function boxLayoutOf(b: ICanvasBoxLayout): ICanvasBoxLayout {
  const out: ICanvasBoxLayout = {};
  if (b.gap !== undefined) out.gap = b.gap;
  if (b.colGap !== undefined) out.colGap = b.colGap;
  if (b.layout !== undefined) out.layout = b.layout;
  if (b.cols !== undefined) out.cols = b.cols;
  if (b.align !== undefined) out.align = b.align;
  if (b.pad !== undefined) out.pad = b.pad;
  return out;
}

/** **一段 `<table>` HTML → 一张结构化表格**。
 *  两条路都从 HTML 来（老 `.ick` 里的 v1 表格、识别接口给的表格块），所以转换**只写这一处**。
 *
 *  格里的字**原样进**（含字面的 `$..$` —— 渲染时由文字件排成公式）；
 *  `colspan`/`rowspan` 照搬（被盖住的位置是 `null`）。
 *  ⚠️ HTML 里**没有列宽信息** ⇒ 列宽只能等分（`box.w / cols`）—— 想改的去拖列宽。
 *  ⚠️ 文字的 `h` 先给 20：真正的行高由 `reflow` 量出来（`layoutTable` 只长不缩）。 */
export function tableFromHtml(html: string, page: number, box: { x: number; y: number; w: number; h: number }): ICanvasTableEl {
  const parsed = gridFromHtml(html);
  const cols = Math.max(1, Math.min(200, parsed.cols || 1));
  const colW = Math.max(1, box.w) / cols;
  const pad = TABLE_DEFAULT_PAD;
  const source = parsed.rows.length ? parsed.rows : [[{ text: '' }]];
  const grid: (ICanvasCell | null)[][] = source.map((row) =>
    Array.from({ length: cols }, (_, c): ICanvasCell | null => {
      const seed = row[c];
      if (!seed) return null; // 被合并盖住的位置
      const text = String(seed.text ?? '');
      const cell: ICanvasCell = { children: [] };
      if (text.trim()) {
        cell.children = [
          newElement('text', page, pad, pad, {
            w: Math.max(20, Math.round(colW - pad * 2)),
            h: 20,
            text,
          } as Partial<ICanvasTextEl>) as ICanvasEl,
        ];
      }
      if (seed.cs) cell.cs = seed.cs;
      if (seed.rs) cell.rs = seed.rs;
      return cell;
    }),
  );
  return { id: newId(), kind: 'table', page, x: box.x, y: box.y, w: box.w, h: box.h, cols, grid };
}

/** v1 的表格（`html` 那一段）→ 结构化格子 —— 壳，转换在 {@link tableFromHtml}。 */
function tableFromV1(el: ICanvasTableEl & { html?: unknown }): ICanvasTableEl {
  const { html, ...rest } = el;
  const t = tableFromHtml(typeof html === 'string' ? html : '', el.page, { x: el.x, y: el.y, w: el.w, h: el.h });
  return { ...rest, kind: 'table', cols: t.cols, grid: t.grid };
}

/** **一件的兄弟层**（与它同父的那些件；顶层就是 `model.elements`）。找不到 ⇒ `[]`。
 *
 *  🔴 「层级」那四颗按钮必须按**兄弟**算（用户口径 2026-10-10「多层嵌套」）：`z` 只在**同一层**里
 *  参与排序（渲染那一头 `byZ` 是按层各自排的），拿「同一页的所有件」去比，格子里的件会算到一个
 *  既超出它那一层、又跟着别的层乱动的数 —— 「置顶」于是把它顶到页面上层去。
 *  ⚠️ 返回的就是模型里那一个数组（**别改它**）。 */
export function siblingsOf(model: ICanvasDocModel, id: string): readonly ICanvasEl[] {
  const walk = (list: readonly ICanvasEl[]): readonly ICanvasEl[] | null => {
    if (list.some((e) => e.id === id)) return list;
    for (const e of list) {
      for (const kids of kidsLayersOf(e)) {
        const hit = walk(kids);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(model.elements) ?? [];
}

/** **深度优先地找一件**（容器里、表格的格子里也算）。选中、属性面板、拖动都靠它。 */
export function findEl(model: ICanvasDocModel, id: string): ICanvasEl | undefined {
  const walk = (els: readonly ICanvasEl[]): ICanvasEl | undefined => {
    for (const e of els) {
      if (e.id === id) return e;
      for (const list of kidsLayersOf(e)) {
        const hit = walk(list);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  return walk(model.elements);
}

/** 改一个元素（**容器里、格子里**的也认）。`patch` 只写要改的那几格
 *  （`id` / `kind` 不许改：种类一改，它的专属字段就对不上） */
export function updateEl(model: ICanvasDocModel, id: string, patch: Partial<Omit<ICanvasEl, 'id' | 'kind'>>): ICanvasDocModel {
  const elements = editDeep(model.elements, (e) => {
    if (e.id !== id) return null;
    const next = { ...e, ...patch } as ICanvasEl;
    // 🔴 **传 `undefined` = 请把这个键删掉**（与 `patchCells` 同一个口径，那是全仓的既有规矩）：
    //    直接展开会在对象里留一个**真键**（`'autoW' in el` 为真）而 `JSON.stringify` 又把它丢掉
    //    —— 内存里与盘上两个样，面板读数与「老元素没这两个键」那类判据跟着飘。
    for (const k of Object.keys(patch) as (keyof typeof patch)[]) if (patch[k] === undefined) delete next[k];
    // 位置尺寸一律取整：半像素的框在浏览器里会因为亚像素渲染**看起来比邻块粗一档**
    next.x = Math.round(next.x);
    next.y = Math.round(next.y);
    next.w = Math.max(1, Math.round(next.w));
    next.h = Math.max(1, Math.round(next.h));
    next.page = clampPage(next.page, model.pages);
    return next;
  });
  return elements ? { ...model, elements } : model;
}

export function removeEl(model: ICanvasDocModel, id: string): ICanvasDocModel {
  return removeEls(model, [id]);
}

export function removeEls(model: ICanvasDocModel, ids: readonly string[]): ICanvasDocModel {
  const set = new Set(ids);
  // 🔴 **先补链上的缺口，再摘件**（第八十七轮）：被删的那一件若在一条文字链中间，
  //    上游的 `contNext` 要**跳过它**接上它的下一条 —— 不补的话上游就此断流，
  //    而它的字会**停在原处不再往下流**（屏幕上像「字突然少了」）。顺序不能反：
  //    摘掉之后就读不到被删件的 `contNext` 了。
  const spliced = spliceChains(model, ids);
  const elements = editDeep(spliced.elements, (e) => (set.has(e.id) ? 'drop' : null));
  if (!elements) return model;
  // 收尾由 `relinkOf` 统一重写两位指针（链首被删 ⇒ 它的下一条自己成为新链首，`contOf` 在这一句里清掉）
  return relinkOf({ ...spliced, elements });
}

/** **把一件从树上摘下来，但不动链** —— 搬层专用（{@link moveIntoCell} / {@link moveOutOfCell}）。
 *
 *  🔴 与 {@link removeEls} 的差别**只在这一处**：删件要补链（上游跳过它、接上它的下一条），
 *  而**搬层那一件还活着** —— 走 `removeEls` 等于顺手把它的链断了，而屏幕上什么都不说
 *  （右栏看着还是那一件，连接点却没了）。用户口径 2026-10-13 第一百二十轮：
 *  「表格中的文本不要特殊处理」—— 搬进 / 搬出格子**不是**删一次再建一次。
 *  ⚠️ `contNext` / `contOf` 原样跟着它走，落地之后由调用方补一句 `relinkOf` 收口
 *  （它自己那两位自动对上，缺的是**对端**那几位）。
 *  ⚠️ 摘不到（id 不在树上）⇒ 返回**原对象**：调用方拿对象身份判「有没有动」。 */
function detachEl(model: ICanvasDocModel, id: string): ICanvasDocModel {
  const elements = editDeep(model.elements, (e) => (e.id === id ? 'drop' : null));
  return elements ? { ...model, elements } : model;
}

/** **打散表格**（用户口径 2026-10-19）：删掉表框，格里的内容原样留在页面上。
 *
 *  · 每件按它在格里的**实际位置**放回页面（`flatCellKidsOf` 那一份算术，含内边距与垂直对齐）；
 *  · 表转过时，按表心把每件的**中心**转回纸面，并把角度叠加到件自己身上；
 *  · 表格那层直接摘掉（`detachEl`，不补链），落地后统一 `relinkOf`；
 *  · 表里的子表不递归展开 —— 先只去掉这一层嵌套。
 */
export function explodeTable(model: ICanvasDocModel, id: string): { model: ICanvasDocModel; ids: string[] } | null {
  const table = model.elements.find((e) => e.id === id && e.kind === 'table') as ICanvasTableEl | undefined;
  if (!table) return null;
  const kids = flatCellKidsOf(table);
  if (!kids.length) return { model: removeEl(model, id), ids: [] };
  const angle = elAngleOf(table);
  const cx = table.x + table.w / 2;
  const cy = table.y + table.h / 2;
  let out = detachEl(model, id);
  const ids: string[] = [];
  kids.forEach((p, i) => {
    const el = p.el;
    const home = angle
      ? rotAbout(cx, cy, angle, table.x + p.x + el.w / 2, table.y + p.y + el.h / 2)
      : { x: table.x + p.x + el.w / 2, y: table.y + p.y + el.h / 2 };
    const next = {
      ...el,
      id: newId(),
      page: table.page,
      x: Math.round(home.x - el.w / 2),
      y: Math.round(home.y - el.h / 2),
      ...(table.order !== undefined ? { order: table.order + i * 0.001 } : {}),
      ...(angle ? { angle: (elAngleOf(el) + angle) % 360 } : {}),
    } as ICanvasEl;
    out = addEl(out, next);
    ids.push(next.id);
  });
  return { model: relinkOf(out), ids };
}

/** 复制一份（`Ctrl+D`）。偏移 8px 是为了**看得出是两份**，不是叠在一起。
 *  容器里/格子里的复制品**留在原来那件后面**（同层）—— 跨层挪会让坐标语义说不清。 */
export function duplicateEl(model: ICanvasDocModel, id: string, dx = 8, dy = 8): ICanvasDocModel {
  const src = findEl(model, id);
  if (!src) return model;
  const copy = { ...src, id: newId(), x: src.x + dx, y: src.y + dy } as ICanvasEl;
  if (model.elements.some((e) => e.id === id)) return addEl(model, copy);
  const elements = insertAfterDeep(model.elements, id, copy);
  return elements ? { ...model, elements } : model;
}

/** **粘贴**：把 `els` 这一批（**连同容器/表格里的子件**）加进 `page`，每件换新 id、整体挪 `dx/dy`。
 *
 *  🔴 与 `duplicateEl`（`Ctrl+D` 那个）的三点不同：
 *  ① 收的是**元素本身**（要能从别处/别的剪贴内容带进来，不只是本模型里的一个 id）；
 *  ② **递归换 id** —— 浅拷贝会让容器里的子件与**原件撞 id**（两份文档里同一个 id 出现两次，
 *     选中、删除、连线全都会指错人）；
 *  ③ **只挪最外层**那件的坐标：子件是**相对父**的，跟着挪就成了「在框里又跳一下」。
 *  ⚠️ 容器/表格那棵走 `eachKidList`（与 `duplicateEl` 同一条），别自己认字段。
 *  ⚠️ 落地之后的收流/重排交给调用方（编辑器的 `onEdit`），这里只把件加进去。 */
export function pasteEls(model: ICanvasDocModel, page: number, els: readonly ICanvasEl[], dx = 8, dy = 8): ICanvasDocModel {
  let next = model
  // 🔴 **跨页粘贴＝把件落到「目标页内容的末尾」**（真机反馈 2026-10-16：「其它页粘贴还是没有反应，
  //    应该是选中哪页就粘贴到哪页」）。为什么不能照抄源坐标：**重排每趟会按自己的排版重写 `el.page`**
  //    （`i-canvas-flow.ts` 那一处 `el.page !== at.page` 就是它），照抄源坐标 ⇒ 件按 `y` 的次序
  //    又回到**源页**去了（看着就是「粘了没反应」）。放到目标页末尾，重排才认它在那一页。
  //    ⚠️ 同一页内粘贴仍走「原坐标 +8px」（看得出是两份）—— 那才是 `dx/dy` 的用途。
  // ⚠️ **不能走 `addEl`**：它会按自己的口径给件另找位置、重造一遍（`breakBefore` 被它丢掉也是这个原因）
  //    ⇒ 粘贴要的是「就放在我说的这一页这一行」，**直接追加进 `elements`**，位置交给 `reflow` 收。
  const push = (m: ICanvasDocModel, el: ICanvasEl) => ({ ...m, elements: [...(m.elements ?? []), el] })
  const samePage = els.every((e) => e.page === page)
  if (samePage) {
    for (const el of els) next = push(next, recopyEl(el, dx, dy, page))
    return next
  }
  const gap = Math.max(0, Number((setupOfPage(model, page) as { gap?: unknown } | undefined)?.gap ?? 8) || 0)
  let at = (model.elements ?? [])
    .filter((e) => e.page === page)
    .reduce((m, e) => Math.max(m, e.y + e.h), 0)
  for (let i = 0; i < els.length; i += 1) {
    const el = els[i]
    const copy = recopyEl(el, 0, 0, page)
    // 🔴 **分页标记只在「目标页还不存在」时打**（用户口径 2026-10-16：「**始终**插入到选择页的末尾，
    //    如果位置不够就把其它内容挤走」）。两种情况实测都对不上：
    //    · 目标页**已有内容**（前面的页填满了）⇒ 重排本来就会把件放到那一页 ✓ ⇒ **不能打标记**
    //      （打了它会再另起一页、过冲到再下一页 ✗，实测 `expected 2 to be 1`）；
    //    · 目标页**还不存在**（前面几页大半空着）⇒ 光给页号会被重排填进前面的页 ✗ ⇒ **要打标记**，
    //      让它自己起一页（＝「挤走」）✓。
    //    判据用**重排之后**的页号（件上的 `page` 就是上一趟重排写的）⇒ 有没有那一页一眼看得出。
    const exists = (model.elements ?? []).some((e) => e.page === page)
    const placed = { ...copy, y: at + (at > 0 ? gap : 0), ...(i === 0 && !exists ? { breakBefore: true } : {}) } as ICanvasEl
    next = push(next, placed)
    at = placed.y + el.h
  }
  return next
}

/** 递归复制一件：换 id；**只有最外层挪 dx/dy**（子件相对父 ⇒ 传 0）；顶层顺带把 `page` 落成目标页。 */
function recopyEl(el: ICanvasEl, dx: number, dy: number, page?: number): ICanvasEl {
  const moved = { ...el, id: newId(), x: el.x + dx, y: el.y + dy, ...(page === undefined ? {} : { page }) } as ICanvasEl
  const withKids = eachKidList(moved, (list) => list.map((k) => recopyEl(k, 0, 0)))
  return (withKids ?? moved) as ICanvasEl
}
/** 把一件插到某个（可能在容器里、格子里）的元素**后面** */
function insertAfterDeep(els: readonly ICanvasEl[], id: string, el: ICanvasEl): ICanvasEl[] | null {
  const at = els.findIndex((e) => e.id === id);
  if (at >= 0) return [...els.slice(0, at + 1), el, ...els.slice(at + 1)];
  let hit = false;
  const out = els.map((e) => {
    const kids = eachKidList(e, (list) => insertAfterDeep(list, id, el));
    if (kids) {
      hit = true;
      return kids;
    }
    return e;
  });
  return hit ? out : null;
}

/** 往**表格的格子里**加一件（子元素坐标相对那一格；越界的夹回格内）。
 *
 *  这是「容器」删掉之后它留下的那个入口（用户口径 2026-10-10：「表格…完全取代容器」）：
 *  界面上「选中表格再点元素库」得把东西加进**表里**，加到页面上显然不是用户要的。
 *  ⚠️ 坐标**一律对到那一格**（`page` 取表的、`x/y` 夹在格内），不然加进去的件会落到别的格子上。
 *
 *  `at` = 加到**哪一格**（`{r,c}`，缺省 `(0,0)` 左上角那一格）；落在**被合并盖住**的位置时
 *  自动归到那个锚点上（锚点才是模型里真有格子的那一格）。右栏的格选区、从元素库加件、
 *  把已有的件拖进格子，三条路都从这里进。 */
export function addChild(model: ICanvasDocModel, tableId: string, child: ICanvasEl, at?: { r: number; c: number }): ICanvasDocModel {
  return intoCell(model, tableId, at, (kids, ctx) => {
    const box = cellBoxOf(ctx.el, ctx.r, ctx.c, csOf(ctx.cell), rsOf(ctx.cell));
    const maxX = Math.max(1, box.w - 24);
    const maxY = Math.max(1, box.h - 24);
    const placed = { ...child, page: ctx.el.page, x: Math.min(Math.max(0, child.x), maxX), y: Math.min(Math.max(0, child.y), maxY) };
    return [...kids, placed];
  });
}

/** **把一件搬进某一格**（从页面上、从别的格子里、从别的表格里都行）。
 *
 *  「表格取代容器」的最后一条：容器那会儿是「拖元件进去」，现在是「拖进某一格」。
 *
 *  规矩：
 *  · 🔴 **不许搬进自己里面**（`tableId` 等于自己 / 就在自己的子树里）⇒ 返回**原对象**：
 *    搬进去会让这棵树成环，而环的症状是**下一次读盘直接崩**（`kidsLayersOf` 无限深），
 *    离原因很远。返回同一个对象还有个好处 —— 撤销栈不白记一步。
 *  · 落在格子里时**排在那一格所有件的下面**（`y` 取现有内容的下缘）：`stack`（自由）那一档
 *    靠 `y` 决定次序，接在最后才符合「刚放进去的那一件在下面」这个直觉。
 *  · 横向位置给这一格的 `pad`（贴着内容区左边，不是贴着框）。
 *  · 找不到表 / 那件不存在 / 这一格满了 ⇒ 返回**原对象**。 */
export function moveIntoCell(model: ICanvasDocModel, elId: string, tableId: string, at?: { r: number; c: number }): ICanvasDocModel {
  const src = findEl(model, elId);
  const table = findEl(model, tableId);
  if (!src || !table || table.kind !== 'table') return model;
  if (elId === tableId || subtreeHas(src, tableId)) return model; // 环
  // 先摘下来（**不补链**：它只是换了个住处，见 `detachEl`），再往目标格里加 ——
  // 中途那一下的模型**不作为返回值**，调用方只拿到最后那一个。
  // 🔴 落地那一句 `relinkOf` 是这一轮加的：搬层**不改链**，可它的对端那几位要跟着重写
  //    （上游的 `contOf`／下游的 `contNext` 指向的还是这一件的 id，一个字节都没变，
  //    但 `relinkOf` 会顺手把整条链对齐；没变时它返回原对象，撤销栈不多一步）。
  return relinkOf(intoCell(detachEl(model, elId), tableId, at, (kids, ctx) => {
    const box = cellBoxOf(ctx.el, ctx.r, ctx.c, csOf(ctx.cell), rsOf(ctx.cell));
    const bottom = kids.reduce((m, k) => Math.max(m, k.y + k.h), 0);
    const placed = {
      ...src,
      page: ctx.el.page,
      x: Math.max(0, Math.min(Math.max(1, box.w - 24), padSidesOf(ctx.el, ctx.cell).l)),
      y: Math.max(0, Math.min(Math.max(1, box.h - 24), Math.round(bottom))),
    } as ICanvasEl;
    return [...kids, placed];
  }));
}

/** **把一件从它所在的单元格里拿出来**（落到表格**外面**、表格所在那一层上）。
 *
 *  用户口径 2026-10-11：「拖入单元格的元件拖不出来了」—— 这是那一半的修法。
 *  🔴 **为什么要专门一条路**：格子里的件，坐标是**相对那一格**的，而且格子每一帧都由
 *  `reflow`（`i-canvas-flow.ts`）重新排版 ⇒ 对子件做一次相对的 `updateEl` 会被下一次排版
 *  抹掉（真机读数：把格里的件拖到表外松手，**盘上一个字节都没变**）。
 *  出格子唯一的路就是「先摘下来、再插进表格那一层」（`detachEl` + `insertAfterDeep`）。
 *
 *  `d` 是**纸面坐标**上的位移（拖动那一刻算出来的），落地位置 ＝ 它当前在表里的位置
 *  （`flatCellKidsOf`：含格内容区原点与**垂直对齐富余**）＋ `d`。
 *  ⚠️ 相加用的是**表格父层**的坐标：`t.x + flat.x` —— 位移是平移量，跨层不变，
 *  所以嵌在别的表格格子里的表也照样对。
 *  ⚠️ 只在**单选一件**、且松手时**指针不在任何表里**时调它。
 *  🔴 它不在任何格子里 ⇒ 返回**原对象**（调用方拿对象身份判「有没有动」，不许白记一步撤销）。 */
export function moveOutOfCell(model: ICanvasDocModel, elId: string, d: { x: number; y: number }): ICanvasDocModel {
  /** 它爸爸那张表 + 它在表内的坐标（找不到 ⇒ 它不住在任何格子里） */
  const find = (els: readonly ICanvasEl[]): { table: ICanvasTableEl; el: ICanvasEl; x: number; y: number } | null => {
    for (const e of els) {
      if (e.kind === 'table') {
        const f = flatCellKidsOf(e).find((p) => p.el.id === elId);
        if (f) return { table: e, el: f.el, x: f.x, y: f.y };
      }
      // 容器（表格的格子 / 嵌在格子里的表）往下钻一层：嵌套的表里也能把件拿出来
      for (const list of kidsLayersOf(e)) {
        const deeper = find(list);
        if (deeper) return deeper;
      }
    }
    return null;
  };
  const found = find(model.elements);
  if (!found) return model;
  // 🔴 **外面那张表转过 ⇒ 它的「表内位置」先要转回纸面**（第一百一十轮）：`found.x/y` 是
  //    **没转过**那一套里的位置，而 `d` 是**纸面**位移 ⇒ 直接相加的话，从一张转过 90° 的表里
  //    把件拖到表外，它会落在离手指**差一整个转置**的地方（转得越多差得越远，屏幕上不报错）。
  //    转动中心＝那张表的**框心**（`transform-origin` 缺省 `50% 50%`，量的是件自己的框 ——
  //    与 `i-canvas-html.ts` 那个内壳、`i-canvas-rotate.ts` 的 `rotCenterOf` 同一份口径）。
  //    ⚠️ 没转过（`angle` 缺省 / 0）⇒ `rotAbout` **原样返回** ⇒ 与从前逐字节一样。
  //    ⚠️ **已知边界**：嵌在「另一张转过表的格子」里的表，更外层那个角这里没折 ——
  //    `find` 只带回「它爸爸那一张」（两层套转仍按老样子落点）。
  //
  // 🔴 **折的是「件心」而不是「件那个左上角」**（同轮走查逮到）：格里的件是**跟着表一起转**的，
  //    所以它画在屏幕上那一份是**斜着**的框；`d` 落下之后它成为页面上一件**没转过**的框。
  //    拿左上角去对 ⇒ 新框的**中心**落在 `(w/2, h/2) − R(angle)·(w/2, h/2)` 之外
  //    （真机读数：格里那件 60×60 的图片、表转 90° ⇒ 拖出表外时**整整差 60px**，
  //    而 80×20 的文字差 `(50, −30)` —— 差多少全看这一件的宽高，屏幕上不报错）。
  //    「落在眼睛看到的地方」这件事对旋转来说是**中心不变、形状不变**（见 `rotAabbOf` 同一条），
  //    所以先转**心**、再让没转过的框以它为中心铺开。
  //    ⚠️ 角度为 0 ⇒ 两个式子逐字节相同（`w/2 − w/2 = 0`），存量那些表一个字节都不变。
  const tb = found.table;
  const home = rotAbout(
    tb.x + tb.w / 2,
    tb.y + tb.h / 2,
    elAngleOf(tb),
    tb.x + found.x + found.el.w / 2,
    tb.y + found.y + found.el.h / 2,
  );
  const placed = {
    ...found.el,
    page: tb.page,
    x: Math.round(home.x - found.el.w / 2 + d.x),
    y: Math.round(home.y - found.el.h / 2 + d.y),
  } as ICanvasEl;
  // 先摘下来（深删），再插到**表格后面**那一层 —— 中途那一下的模型不作为返回值
  // 🔴 **摘的那一下不补链**（`detachEl`，不是 `removeEls`）：它只是换了个住处，
  //    链照旧 —— 落地后 `relinkOf` 把两位指针对齐（见 `moveIntoCell` 那一处的注释）。
  const cut = detachEl(model, elId);
  const elements = insertAfterDeep(cut.elements, found.table.id, placed);
  return elements ? relinkOf({ ...cut, elements }) : model;
}

/** **这一件住在哪一格**（含往下钻：格子里嵌的表里那一格也算）。`null` = 它直接摆在页面上。
 *
 *  ⚠️ 与 {@link moveOutOfCell} 里那段 `find` 同一套往下钻的走法（那一处连**坐标**一起要，
 *  这一处只要「哪张表、哪一格」）—— 两处各写一份的话，嵌套表里迟早一处认、一处不认。 */
export function cellHolding(model: ICanvasDocModel, elId: string): { table: ICanvasTableEl; cell: ICanvasCell } | null {
  const walk = (els: readonly ICanvasEl[]): { table: ICanvasTableEl; cell: ICanvasCell } | null => {
    for (const e of els) {
      if (e.kind === 'table') {
        const f = flatCellKidsOf(e).find((p) => p.el.id === elId);
        if (f) return { table: e, cell: f.cell };
      }
      for (const list of kidsLayersOf(e)) {
        const deeper = walk(list);
        if (deeper) return deeper;
      }
    }
    return null;
  };
  return walk(model.elements);
}

/** **这一件所在那一格的「剩余高」**（内容区高：上下内边距已经刨掉）。`null` = 它不住在任何格子里。
 *
 *  🔴 **只给「按撑满」那一下用**（`ICanvasEditSections` 的 `setAuto`）：格子里 `autoH: 'fill'`
 *  的子件，它自己的 `h` **就是**这一格的高 —— 按下去先把 `h` 写成这个数，版面才**一格不动**
 *  （撑满那一行原地不动的定点，见 `i-canvas-table.ts` 的 `fillHRowsOf`）。
 *  ⚠️ 不先写这一笔的真机症状：**图没变、别的行倒长了**（行高那条链以为它还是原来那么矮）。 */
export function cellFillHeightOf(model: ICanvasDocModel, elId: string): number | null {
  const at = cellHolding(model, elId);
  if (!at) return null;
  const pad = padSidesOf(at.table, at.cell);
  for (const row of tableBoxes(at.table)) {
    for (const b of row) if (b.cell === at.cell) return Math.max(1, Math.round(b.h - pad.t - pad.b));
  }
  return null;
}

/** 「这一件（含整棵子树）里有没有 `id`」—— 环检测用（拖进自己的后代 = 把树剪成环）。 */
function subtreeHas(el: ICanvasEl, id: string): boolean {
  for (const list of kidsLayersOf(el)) {
    for (const kid of list) {
      if (kid.id === id || subtreeHas(kid, id)) return true;
    }
  }
  return false;
}

/** `at` 落在表里的**那一格**（含把「被合并盖住的位置」归到锚点、越界夹回）。找不到 ⇒ `null`。 */
function cellRangeAt(el: ICanvasTableEl, at?: { r: number; c: number }): { r: number; c: number } | null {
  const rows = rowsOf(el);
  const cols = colsOf(el);
  const r = Math.max(0, Math.min(rows - 1, Math.round(Number(at?.r ?? 0) || 0)));
  const c = Math.max(0, Math.min(cols - 1, Math.round(Number(at?.c ?? 0) || 0)));
  const anchor = anchorAt(el, r, c);
  return anchor ? { r: anchor.r, c: anchor.c } : null;
}

/** 「往某一格加东西」的**唯一那条写口**（`addChild` 与 `moveIntoCell` 共用）：
 *  找到表 → 找到那一格 → `put` 给出新的件表 → 写回。加不进去一律返回 **`null`**
 *  （= 这一层不动；返回元素本身也是「命中」，会凭空造一个新模型 ⇒ 白记一次撤销）。
 *  `put` 拿到的是**那一格与它的框**（放东西要按格算位置：夹进格内、贴着 `pad` 排）。 */
function intoCell(
  model: ICanvasDocModel,
  tableId: string,
  at: { r: number; c: number } | undefined,
  put: (kids: ICanvasEl[], ctx: { el: ICanvasTableEl; r: number; c: number; cell: ICanvasCell }) => ICanvasEl[] | null,
): ICanvasDocModel {
  const elements = editDeep(model.elements, (e) => {
    if (e.id !== tableId || e.kind !== 'table') return null;
    const range = cellRangeAt(e, at);
    if (!range) return null;
    const cell = gridOf(e)[range.r][range.c] as ICanvasCell;
    if (cell.children.length >= MAX_ELEMENTS) return null;
    const kids = put(cell.children, { el: e, r: range.r, c: range.c, cell });
    if (!kids) return null;
    const grid = gridOf(e).map((row) => [...row]);
    grid[range.r][range.c] = { ...cell, children: kids };
    return { ...e, cols: colsOf(e), grid };
  });
  return elements ? { ...model, elements } : model;
}

export function setSetup(model: ICanvasDocModel, setup: ICanvasPageSetup): ICanvasDocModel {
  return { ...model, setup: { ...model.setup, ...setup } };
}

/* ---------------------- 每页各自的设置（默认跟随上一页） ---------------------- */

/** **这一页实际生效的设置**：文档默认 + 从第 1 页起**逐页叠加**（缺项就是「跟随上一页」）。
 *
 *  用户口径 2026-10-08：「每页默认和前一页设置一样，可以单独对页面进行设置」。
 *  ⚠️ 叠加而不是整份替换：第 1 页后来改了边距，没覆盖过边距的后面几页**跟着变** ——
 *     这正是「默认和前一页一样」该有的样子。 */
export function setupOfPage(model: ICanvasDocModel, page: number): ICanvasPageSetup {
  let s = model.setup;
  const upto = Math.max(0, Math.min(model.pages - 1, Math.round(page)));
  for (let p = 1; p <= upto; p++) {
    const own = model.pageSetups?.[p];
    if (own) s = { ...s, ...own };
  }
  return s;
}

/** **改某一页的设置**：第 1 页改的是**文档默认**（`setup`），其余页存**差量**。
 *  `null` 值表示「这一格恢复跟随上一页」（把那一格从差量里删掉）。 */
export function setPageSetup(model: ICanvasDocModel, page: number, patch: Partial<ICanvasPageSetup>): ICanvasDocModel {
  // ⚠️ **`flow` 是整份的**：它是排版引擎的开关（开不开纵排），不是「这一页的事」——
  //    落在差量里的话，面板上那个开关会「看着能点、点了不生效」（`reflow` 读的是 `setup.flow`）。
  const { flow, ...rest } = patch;
  const base = flow === undefined ? model : setSetup(model, { flow });
  const p = Math.max(0, Math.min(base.pages - 1, Math.round(page)));
  if (p === 0) return setSetup(base, rest);
  const list = [...(base.pageSetups ?? [])];
  while (list.length <= p) list.push(null);
  const merged: Partial<ICanvasPageSetup> = { ...(list[p] ?? {}), ...rest };
  // `undefined` = 这一格回到「跟随上一页」（差量里不留空壳）
  for (const k of Object.keys(merged) as (keyof ICanvasPageSetup)[]) {
    if (merged[k] === undefined) delete merged[k];
  }
  list[p] = Object.keys(merged).length ? merged : null;
  return { ...base, pageSetups: list };
}

/** **让这一页回到「跟随上一页」**（把它的差量整条清掉）。 */
export function clearPageSetup(model: ICanvasDocModel, page: number): ICanvasDocModel {
  const p = Math.max(0, Math.min(model.pages - 1, Math.round(page)));
  if (p === 0 || !model.pageSetups?.[p]) return model;
  const list = [...model.pageSetups];
  list[p] = null;
  return { ...model, pageSetups: list };
}

/** 这一页**自己**有没有设置（与上一页不同）—— 面板据此显示「本页单独设置」与「跟随上一页」 */
export function hasOwnSetup(model: ICanvasDocModel, page: number): boolean {
  return page > 0 && !!model.pageSetups?.[page] && Object.keys(model.pageSetups[page]!).length > 0;
}

/** 这一页**实际生效**的几何（纸面 / 版心 / 边距）—— 渲染、编辑、排版、导出都从这儿取 */
export function geometryOfPage(model: ICanvasDocModel, page: number) {
  const setup = setupOfPage(model, page);
  const g = pageGeometryOf(setup);
  // **奇偶页镜像**：第 2、4…页左右边距对调（装订线始终在内侧）。contentW 不变。
  if (!setup.mirrorMargins || page % 2 === 0) return g;
  return { ...g, margin: { ...g.margin, left: g.margin.right, right: g.margin.left } };
}

/** 整份文档里**各页的纸不一样**吗（导出 PDF/PNG 只有一张纸，得给用户提个醒） */
export function papersDiffer(model: ICanvasDocModel): boolean {
  if (model.pages < 2 || !model.pageSetups?.some(Boolean)) return false;
  const first = geometryOfPage(model, 0);
  for (let p = 1; p < model.pages; p++) {
    const g = geometryOfPage(model, p);
    if (g.w !== first.w || g.h !== first.h) return true;
  }
  return false;
}

/** 改页数。**缩页时把落在被删页面上的元素一起删掉** —— 留着就是一份「指向不存在的纸」的脏模型，
 *  渲染时它们会消失、但导出时又冒出来（那是最难查的一类）。 */
export function setPages(model: ICanvasDocModel, pages: number): ICanvasDocModel {
  const n = Math.max(1, Math.min(MAX_PAGES, Math.round(pages)));
  if (n === model.pages) return model;
  const elements = n < model.pages ? model.elements.filter((e) => e.page < n) : model.elements;
  return { ...model, pages: n, elements };
}

/** **加一页**（加在**末尾**）。已到上限时返回 `null` —— 让面板能说一句「到顶了」，
 *  而不是「点了没反应」（这一族最烦的就是那种按钮）。
 *
 *  ⚠️ **末尾加出来的空页留不住**：用户点「重排一遍」（或改纸 / 改栏数）时，
 *  `reflow` 会把**尾巴上连着的空页**收掉（`i-canvas-flow` 里那条，用户口径 2026-10-08：
 *  「页面设置改变栏数，没有实时刷新页数，导致出现空白页」）。打字、拖动那些连续操作不收，
 *  所以这一页在编辑期间是好好的 —— 只有**显式重排**那一趟会把它收走。要留住就往上面放东西。 */
export function addPage(model: ICanvasDocModel): ICanvasDocModel | null {
  if (model.pages >= MAX_PAGES) return null;
  return setPages(model, model.pages + 1);
}

/** **删掉第 `page` 页**（任意一页，不只是尾巴那一页）：这一页上的元素**一起走**，
 *  后面每一页**整体前移一格** —— 元素与那一页自己的设置都跟着前移。
 *
 *  用户口径 2026-10-09：「ick 右侧页面也要和 irt 一样的添加一个页面管理」——
 *  irt 那边删的是「一页定义」，ick 这边删的是「一张纸」，但**页序是靠下标说的**
 *  （元素带 `page`、`pageSetups` 按下标存），所以删中间那页必须前移：
 *  只把这一页摘掉、后面不动的话，第 3 页会变成一份**指向不存在的纸**的脏模型
 *  —— 渲染时消失、导出时又冒出来（最难查的一类，与 `setPages` 那条同一个理由）。
 *
 *  ⚠️ **只留一页时不许删**（原样返回）：没有页的画布画不出来，与 `setPages` 的下限同一条。
 *  ⚠️ **删的是第 1 页时要把它后面那页的设置并进 `setup`**：`pageSetups[0]` 恒为空
 *     （第 1 页就是文档默认本身，见 `setPageSetup`），不并的话「原来第 2 页单独换过 A5」
 *     会在它变成第 1 页时**静默丢掉**。并进去之后它仍是第 1 页的默认，屏幕上的样子不变。 */
export function removePageAt(model: ICanvasDocModel, page: number): ICanvasDocModel {
  const p = Math.round(page);
  if (model.pages <= 1 || !Number.isFinite(p) || p < 0 || p >= model.pages) return model;
  const elements = model.elements
    .filter((e) => e.page !== p)
    .map((e) => (e.page > p ? { ...e, page: e.page - 1 } : e));
  const pages = model.pages - 1;
  let setup = model.setup;
  let pageSetups = model.pageSetups;
  if (pageSetups && pageSetups.length) {
    const list = [...pageSetups];
    const promoted = p === 0 ? list[1] : null;
    if (promoted) setup = { ...setup, ...promoted };
    list.splice(p, 1);
    list.length = pages; // 尾巴上多出来的槽不要（缩页时元素已经跟着前移，槽也要对齐）
    list[0] = null; // 第 1 页**永远不写这里**：它就是 `setup` 本身
    pageSetups = list;
  }
  const out: ICanvasDocModel = { ...model, setup, pages, elements };
  return pageSetups === model.pageSetups ? out : { ...out, pageSetups };
}

/** **把第 `from` 页搬到第 `to` 位**（**移动，不是交换** —— 与报表那边的 `reorderPage` 同语义：
「拖到哪一格就是插到那一格」，中间的几页整体让位）。

用户口径 2026-10-09：「列表也和 irt 一样支持拖拽排序」。

页序在这一族里**是靠下标说的**（元素带 `page`、`pageSetups` 按下标存），所以搬一页要动的
是三样东西，缺一样就是一份「指向不存在的纸」的脏模型（渲染时消失、导出时又冒出来）：

1. **元素** —— 落在被搬那一页上的跟着走（它们就是那一页的内容），后面几页整体挪一格；
2. **`pageSetups`** —— **差量跟着页走**：这一页自己换过 A5，搬到哪儿都是 A5；
3. **第 1 页那一格** —— 它恒为空（第 1 页的设置就是文档默认 `setup` 本身，见 `setPageSetup`），
   所以有页搬到第 1 位时要把它那份差量**并进 `setup`**，不并的话「拖到最前面的那页换过 A5」
   会静默丢掉（与 `removePageAt` 同一条）。

⚠️ **标着「跟随上一页」的页在换位之后跟的是新的上一页** —— 那正是这四个字的意思。
差量里表达不了「把这一格取消掉」（`{...上一页, ...本页}` 这个合并里没有「删掉某个键」的写法），
所以不做「把每一页的生效设置都冻结下来」那一套；用户要的是「这一页自己那份跟着它走」。
 */
export function movePage(model: ICanvasDocModel, from: number, to: number): ICanvasDocModel {
  const a = Math.round(from);
  const b = Math.round(to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return model;
  if (a === b || a < 0 || b < 0 || a >= model.pages || b >= model.pages) return model;
  const elements = model.elements.map((e) => {
    const p = movedPageIndex(a, b, e.page);
    return p === e.page ? e : { ...e, page: p };
  });
  // 第 1 页那一格恒为空（它是 `setup` 本身），所以先摊平成「每页一份差量」再整列搬
  const list: (Partial<ICanvasPageSetup> | null)[] = Array.from({ length: model.pages }, (_, p) =>
    p === 0 ? null : (model.pageSetups?.[p] ?? null),
  );
  const moved: (Partial<ICanvasPageSetup> | null)[] = new Array(model.pages).fill(null);
  for (let p = 0; p < model.pages; p++) moved[movedPageIndex(a, b, p)] = list[p];
  let setup = model.setup;
  if (moved[0]) setup = { ...setup, ...moved[0] };
  moved[0] = null;
  const out: ICanvasDocModel = { ...model, setup, elements };
  const pageSetups = moved.some(Boolean) ? moved : null;
  if (pageSetups) return { ...out, pageSetups };
  return model.pageSetups ? { ...out, pageSetups: undefined } : out;
}

/** 第 `page` 页在「第 `from` 页搬到第 `to` 位」**之后**是第几页。
 *  搬页（`movePage`）与面板上那个「跟着走」的当前页都读它 —— 两处各写一遍迟早会差一格。 */
export function movedPageIndex(from: number, to: number, page: number): number {
  if (from === to) return page;
  if (page === from) return to;
  if (from < to) return page > from && page <= to ? page - 1 : page;
  return page >= to && page < from ? page + 1 : page;
}

function clampPage(page: number, pages: number): number {
  const p = Number.isFinite(page) ? Math.round(page) : 0;
  return Math.max(0, Math.min(pages - 1, p));
}

/* ------------------------------- 撤销栈 ------------------------------- */

/** 一份画布的**编辑历史**：整份模型快照的栈。
 *
 *  用法是「先改再记」：`history = history.push(nextModel)`。
 *  ⚠️ **连续操作要合并**（拖动时每一帧都算一次改动）——`push(model, { merge: true })`
 *  表示「与上一步同类、合并掉」，调用方按操作类型决定（拖动全程 merge，松手那次不 merge）。 */
export interface ICanvasHistory {
  past: ICanvasDocModel[];
  present: ICanvasDocModel;
  future: ICanvasDocModel[];
}

/** 栈深上限。**按份数算**：一份 A4 试卷的模型也就几十 KB，30 步足够任何一次手滑 */
export const HISTORY_MAX = 30;

export function newHistory(model: ICanvasDocModel): ICanvasHistory {
  return { past: [], present: model, future: [] };
}

/** 记一步。`merge` = 不新增历史，只把 present 换掉（连续拖动用）。 */
export function pushHistory(h: ICanvasHistory, next: ICanvasDocModel, opts: { merge?: boolean } = {}): ICanvasHistory {
  if (next === h.present) return h;
  if (opts.merge && h.past.length > 0) return { ...h, present: next, future: [] };
  const past = [...h.past, h.present];
  return { past: past.length > HISTORY_MAX ? past.slice(past.length - HISTORY_MAX) : past, present: next, future: [] };
}

export function undo(h: ICanvasHistory): ICanvasHistory {
  if (!h.past.length) return h;
  const prev = h.past[h.past.length - 1];
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future] };
}

export function redo(h: ICanvasHistory): ICanvasHistory {
  if (!h.future.length) return h;
  const [next, ...rest] = h.future;
  return { past: [...h.past, h.present], present: next, future: rest };
}
