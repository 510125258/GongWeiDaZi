/** 画布产物的**页几何** —— 三族的差别之一（另三处：后缀 / 组件白名单 / 导出计划）。
 *
 *  从前这些数散在 `report-chart.ts` 里当模块常量用（`ROW_PX` / `GAP_PX` / `IMAGE_CONTENT_W` …），
 *  也就是说**只有报表那套版面**。文档与演示要的是另一套，所以先把它们收成一张表，
 *  再让取数的四支函数从表里取——报表取的还是今天那套数，**逐位不变**。
 *
 *  **表里只放「版面尺寸」，不放排版细节**：行高的字号折算（`LINE = 1.57`）、页名那一截的高、
 *  页脚上下那两圈、水印的浓淡与平铺格，都留在 `report-chart.ts` 原地——它们是**文字排版**，
 *  与「这一页画多大」是两件事，而且今天三族用的是同一套（那份注释里写着「整份产物的节奏都是 12」）。
 *  真到了文档/演示需要另一套排版参数那一天，再加第二张表，别往这张里塞。
 *
 *  **2026-09-29 拍板（§8.1 / §8.2）：纸张与版式有缺省、可覆盖。** 所以 `GEOMETRY` 这张表
 *  是**每族的缺省**，不是全部——一份定义可以在 `doc.page` 里改纸张 / 方向 / 页边距，
 *  由 `geometryOfDoc` 叠上去（见下面那段注释）。两族的差别只在**开放哪几种尺寸**
 *  （`PAPERS_OF`）：文档给 ISO/美制纸张，演示给屏幕比例。
 *
 *  **`GEOMETRY` 写成 `Record<ArtifactFamily, …>` 是故意的**：加一个家族时缺一项就编译不过
 *  （与 `artifact-kinds.ts` 的 `ARTIFACT_KINDS`、`FileKindIcon` 的 `MAP` 同一个路数）。 */

import { familyOfDoc, type ArtifactFamily } from '@gongweidazi/shared';

export interface PageGeometry {
  /** 栅格列数。**sidecar 校验器里有同一个数**（`report_schema.py`），改它要两边一起 */
  cols: number;
  /** 一行高（px @96dpi）。**行距**是 `rowPx + gapPx`，见 `rowPitchOf` */
  rowPx: number;
  /** 栅格间隙。**两轴共用**，但两轴的用法不同式：行按**行距**（pitch）加它，
   *  列按**列宽**（width）减它——见 `columnWidthAt`。改它就是改版面 */
  gapPx: number;
  /** **内容区**宽（px）——注意**不是纸面宽**。纸面 = 内容区 + 2×`pad`（见 `pad`）。
   *  PNG 长图与快照的定宽 */
  contentW: number;
  /** **内容区**高（px）。**给了就是「定页」**：纸面高定死，内容多了往下溢（文档 / 演示）。
   *  **不给就是报表今天这样「纸面高随内容长」**——`reportImageHeight` 按行数算出来那个高。
   *  「A4 定页」与「不限高的连续流」在数据结构上的全部差别就是这个字段。 */
  contentH?: number;
  /** 页边距 = PNG 画布两侧的留白（`纸面 = contentW + 2×pad`，由式子推、不手写）。
   *  **同时是快照 CSS `body{padding:12px}` 的镜像** —— 改它等于同时改预览、PNG、分享页
   *  三处版面，所以它不是一个可以按家族随手定的数（见 `report-chart.ts` 里那段注释）。
   *  定页那一族里它就是「纸张的页边距」，由 `PageSetup.margin` 覆盖。 */
  pad: number;
  /** PNG 倍图（发到群里被压缩/放大后仍然清楚）。**只有 PNG 那一面读它** */
  scale: number;
  /** 页名显示时，页与页之间那一格 */
  pageGap: number;
}

/** 纸张 / 画幅登记表：**外廓**尺寸（mm）。
 *
 *  横版由使用时把长边短边换个个儿（`paperSizePx`），**不在表里存两份**——存两份就一定会有
 *  一份忘了改。ISO 与美制纸张用的是物理尺寸（mm 是真相）；屏幕画幅用的是标称像素
 *  （1280×720 这类才是真相，mm 是折出来的），所以后三项写成 `338.6582` 这种精确小数。
 *
 *  ⚠️ **这五行存的朝向不是同一个**（第 4 期 E 块实测，两族的缺省因此相反）：
 *  ISO / 美制那五行存的是**竖版**（A4 = 210×297），而**后三行屏幕画幅存的是横版**
 *  （`'16:9'` = 338.6582×190.5 就是 1280×720，PowerPoint「宽屏」那个默认）。
 *  `paperSizePx` 只在 `orientation === 'landscape'` 时换个个儿，于是两族的**缺省**是：
 *   - 文档：`orientation` 不写 → 照表画 → A4 **竖**（这就是「缺省竖版」那句话的出处）；
 *   - 演示：`orientation` 不写 → 照表画 → 16:9 **横**（`GEOMETRY.deck` 就是 1232×672）。
 *  给演示写 `orientation: 'landscape'` 得到的是 **720×1280**——「把 16:9 立起来」是**这一档**，
 *  不是缺省。界面上的字（`DeckSettingsModal`）按作者的话说成「横屏 / 竖屏」。 */
export const PAPERS = {
  A4: [210, 297],
  A3: [297, 420],
  A5: [148, 210],
  Letter: [215.9, 279.4],
  Legal: [215.9, 355.6],
  '16:9': [338.6582, 190.5], // 13.333in × 7.5in = 1280×720 @96dpi（PowerPoint「宽屏」默认）
  '16:10': [338.6582, 211.6582], // 1280×800
  '4:3': [254, 190.5], // 10in × 7.5in = 960×720
} satisfies Record<string, [number, number]>;

export type PaperName = keyof typeof PAPERS;

/** 每族开放哪几种。**列表第一项就是这一族的缺省**（所以没有第二张「缺省是哪张」的表，
 *  两张表一定会分家）。报表是空数组——它今天就没有纸张这一层，别顺手给它加上：
 *  报表的「纸面」是随内容长出来的，`contentH` 不填。
 *  ⚠️ 2026-10-09：只剩报表一族（doc/deck 两族已删，见 `docs/ARTIFACT-KIND-PLAN.md` §8）——
 *  原来那两行（文档 A4/A3/A5/Letter/Legal、演示 16:9/16:10/4:3）随之删掉。 */
export const PAPERS_OF: Record<ArtifactFamily, readonly PaperName[]> = {
  report: [],
};

/** 一份定义可覆盖的版面设置。**三个字段都可缺**，缺了就吃族缺省。 */
export interface PageSetup {
  /** 纸张 / 画幅。只能取 `PAPERS_OF[family]` 里的（UI 那份下拉就是从那儿来的） */
  paper?: PaperName;
  /** 方向。**缺省 `'portrait'`，而它的意思是「按 `PAPERS` 里存的样子画」**——`PAPERS` 里
   *  ISO 那五行存的是竖版、后三行屏幕画幅存的是横版（见那张表），所以同一个缺省在两族画出来
   *  是相反的：文档 = A4 竖版，演示 = 16:9 横屏。演示写 `'landscape'` 才是「把 16:9 立起来」
   *  （720×1280）——**一般不会有人这么选**，界面给它两个字：「竖屏」。 */
  orientation?: 'portrait' | 'landscape';
  /** 页边距（px @96dpi，**四边同数**）。这一期不做四边各设 */
  margin?: number;
}

/** 纸面外廓的**毫米**尺寸。横版把长边短边换个个儿。
 *
 *  **给的是表里那两个数本身**，不是从 px 折回来的：ISO 纸的 mm 是真相（`PAPERS` 那段注释），
 *  px 才是折出来的。折回去再折回来会带上一次取整的残差——A4 的 794px 折回 mm 是 210.05，
 *  Word 里就显示成「自定义纸张 21.01 厘米」。
 *
 *  这一条与 `paperSizePx` **共用同一份 `PAPERS` 与同一段横竖版逻辑**（后者就建在它上面）：
 *  各写一份的话，那个「横版换个个儿」的判断就会有两处可以漂。 */
export function paperSizeMm(name: PaperName, orientation: 'portrait' | 'landscape' = 'portrait'): { w: number; h: number } {
  const [w, h] = PAPERS[name];
  return orientation === 'landscape' ? { w: h, h: w } : { w, h };
}

/** 纸面外廓的像素尺寸（px @96dpi）。横版把长边短边换个个儿。 */
export function paperSizePx(name: PaperName, orientation: 'portrait' | 'landscape' = 'portrait'): { w: number; h: number } {
  const mm = paperSizeMm(name, orientation);
  const px = (v: number) => Math.round((v / 25.4) * 96);
  return { w: px(mm.w), h: px(mm.h) };
}

/** 每族的缺省几何。**报表那行是今天这一套，逐位不变**（第 1 期的硬判据就是它：
 *  改这里 = 改报表版面 = 那些字节基线当场红）。
 *
 *  ⚠️ 2026-10-09：只剩报表一族（doc/deck 已删）。原来那两行是**由纸张推出来的**
 *  （`纸面 − 2×缺省页边距`）：A4 竖 794×1123 减 2×56 → 682×1011；16:9 1280×720 减 2×24
 *  → 1232×672。哪天要恢复文档/演示，这两行连同 `PAPERS_OF` 那两行一起从 git 里捞回来
 *  （`8e1028a^`），别重新挑数。
 *  （`PAPERS_OF[family][0]` 是缺省纸张，不在这里重复写。） */
export const GEOMETRY: Record<ArtifactFamily, PageGeometry> = {
  report: { cols: 12, rowPx: 48, gapPx: 12, contentW: 1180, pad: 12, scale: 2, pageGap: 24 },
};

/** 报表几何。**全仓唯一允许当缺省值的那一份**。
 *
 *  凡是非报表的调用点，都必须**显式**把家族几何传进 `cellWidth` / `columnWidthAt` 这一类取数函数。
 *  漏传**不会报错**（缺省值合法），只会静默按报表的版面排出来——症状是「文档导出件里字比画布上大一圈」
 *  这种说不清的事。这条与 `cellHeight` 那条既有的「别顺手把 contentWidth 传进来」是同一类地雷。 */
export const REPORT_G: PageGeometry = GEOMETRY.report;

/** 行距（含 gap）。展开就是原来那条 `ROW_PX + GAP_PX`，逐位不变。 */
export function rowPitchOf(g: PageGeometry): number {
  return g.rowPx + g.gapPx;
}

/** 定页那一族**一页放得下几行**（余数留成页脚白，不凑整）。
 *  报表那种「纸面随内容长」的几何**没有这个数**（返回 `undefined`）——调用方按「不限行」处理。 */
export function pageRowsOf(g: PageGeometry): number | undefined {
  return g.contentH === undefined ? undefined : Math.floor(g.contentH / rowPitchOf(g));
}

/** 把 `PageSetup` 叠到族缺省上。**只有真给了 setup 才建新对象**——没给就原样返回族缺省
 *  （`toBe` 那一层不动，第 1 期「族缺省就是表里那一项」的断言照旧成立）。 */
function withSetup(family: ArtifactFamily, setup?: PageSetup | null): PageGeometry {
  const base = GEOMETRY[family];
  const open = PAPERS_OF[family];
  // 报表（以及任何没开放纸张的族）：这一层对它不存在。**给了也当没给**，不是报错也不是静默照做——
  // 「报表没有纸张」是一条真话，`doc.page` 落在报表定义上属于脏数据，最无害的处理就是无视它。
  if (!setup || open.length === 0) return base;

  const paper = setup.paper ?? open[0];
  const margin = setup.margin ?? base.pad;
  const { w, h } = paperSizePx(paper, setup.orientation);
  return { ...base, contentW: w - 2 * margin, contentH: h - 2 * margin, pad: margin };
}

/** **一份定义该用哪套几何**：查族缺省，再叠这份定义自己的纸张 / 版式（`doc.page`）。报表缺省。
 *
 *  这是渲染面取几何的**唯一入口**：每个渲染函数在自己的顶上取一次 `g`，往下用 `g.rowPx` 这种
 *  属性读，不要在各个读点上散着写 `withSetup(...)`，也不要绕回 `ROW_PX` 那几个转发壳——
 *  壳里恒是**报表**的几何，非报表的文档绕回去就是静默按报表版面排。
 *
 *  **为什么不要求调用方显式传 `g`**：渲染链上每个函数手里本来就有那份 doc（`snapshotHtml` /
 *  `drawPage` / `pptxPlan` … 的第一个业务参数就是它），从它推比一路多传一个参数更难漏——
 *  漏传的表现是「静默用报表几何」，而从这里推根本不存在「忘了传」这个状态。
 *  纸张可设之后这一条更值钱：**预览与导出件两边都只有 `doc` 这一个出处**，
 *  「设计器里是 A4、导出件里是 Letter」这种错无从发生。
 *  真正的缺省只剩一处：`PageGeometry` 那几个取数函数的缺省参数（设计器里那些拿不到 doc 的
 *  零散调用点），见 `REPORT_G` 的注释。
 *
 *  **收 `undefined`**：`placementOf(doc, …)` 那一类函数的 doc 是可以缺的（读一份还没挂上页的
 *  定义），那时按报表几何算——与它从前写死 `REPORT_G` 的缺省参数是同一件事，只是换了个写法。
 *
 *  **`kind` 收 `string` 而不是某个判别位联合**：它原样转发给 `familyOfDoc`，而那是判别位的
 *  唯一读点（当前值 / 存量别名 / 缺省三类全认）。这里再收窄一次只会多出一处要跟着改的地方。 */
export function geometryOfDoc(doc?: { kind?: string; page?: PageSetup } | null): PageGeometry {
  return doc ? withSetup(familyOfDoc(doc), doc.page) : REPORT_G;
}
