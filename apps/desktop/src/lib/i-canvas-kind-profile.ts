/** **iCook（`.ick`）承载什么** —— 编辑态右栏按类型走的唯一一张表。
 *
 *  2026-10-09 用户口径：「把 iWord 改成 iCook，后缀名称改成 ick；删除 ippt/ixls」——
 *  这一族原来三件套（iCook 文档 / iExcel 表格 / iPPT 演示），现在只剩 **iCook** 一型。
 *  「画幅」（`custom` 尺寸 + 16:9/4:3 预设）那一套只服务 iPPT，随它一起删了：
 *  iCook 是**纸**上的文档/试卷，纸张表与纵横向就是它的全部。
 *
 *  ⚠️ 这张表只影响**面板上给什么**，不影响模型能存什么 —— 识别进来的块、老文件里已有的件，
 *  一个都不会因此消失（模型是真相）。所以收缩这张表是安全的。
 */

import type { ICanvasKind } from '@gongweidazi/shared';
import { I_CANVAS_PAPERS, type PaperName } from './i-canvas-geometry';
import { I_CANVAS_EL_KINDS, type ICanvasElKind } from './i-canvas-model';

/* 🔴 **不再提供「公式」这个元素**（用户口径 2026-10-07：「删除单独的公式组件，文字组件要支持插入公式，
   这样和编辑链接打通」）：公式现在是**文字的一部分** —— 文字里写 `$...$`、编辑态里是一个可点开的 chip。
   ⚠️ **类型与渲染没删**：老文件里已经存在的 `formula` 元素照样画得出来、照样导得出去。
   删的只是**入口**（从这里开始，新文件里不会再产生它）。 */

/* 🔴 **不再提供「作答」与「版面」那两档**（用户口径 2026-10-12：「删除组件中的作答和版面相关内容」）
   —— 元素库从此只剩「内容」那一档：**文字 / 表格 / 图片**。一起拿掉的九种：
   作答 = 填空（`fill`）/ 选项组（`choice`）/ 涂卡区（`bubbles`）；
   版面 = 线条（`rule`）/ 格线（`grid`）/ 装订栏（`binding`）/ 形状（`shape`）/
   页码（`pagenum`）/ 水印（`watermark`）。
   ⚠️ 与上面「公式」**同一条口径：只删入口**。类型、渲染（画布 + 预览）、右栏那几张属性卡、
   两个导出出口（Word / Excel）、老文件里的存量件，**一个字节都没动** —— 那些件照样画、
   照样选中、照样改；`EL_CATEGORY` / `EL_CATEGORY_COLOR` / `GLYPHS` 那三张表也原样留着
   （它们是 `Record<ICanvasElKind, …>`，删掉这九条就得连「模型里还有这些件」这个事实一起改）。

   🔴 **2026-10-13（第一百二十八轮）形状回来了**：用户口径「添加形状类别的组件：像 word 那样的
   基础形状，右侧要配置不同参数样式」。它不是在「版面」那一档里复活的 —— 元素库里新开了
   **「形状」一档**（`EL_CATEGORY.shape`），而且那一档是**一档 24 格**（五小类，见
   `lib/i-canvas-shape.ts`）。所以今天元素库两组：**内容（3 格）+ 形状（24 格）**。 */

/** 这一族**自己的**那几个导出格式：iCook 给 **Word** 与 **Excel**（顺序即导出菜单里的顺序）。
 *  ⚠️ 演示文稿（pptx）那条随 iPPT 一起删了，**不是漏了**；PDF / HTML / PNG 是共用出口，不在这里。
 *  Excel 这一条 2026-10-09 用户口径点名要回来：「导出 Word 后面添加导出 Excel」。 */
export type ICanvasOwnDoc = 'docx' | 'xlsx';

export interface ICanvasKindProfile {
  /** 本族自己的格式（**顺序即导出菜单里的顺序**） */
  owns: readonly ICanvasOwnDoc[];
  /** 元素库里给哪几种，**顺序即按钮顺序**（这一族最常用的排头） */
  els: readonly ICanvasElKind[];
  /** 纸张（毫米那一套） */
  papers: readonly PaperName[];
  /** 有没有「试卷卷头」那个模板件 */
  examHeader: boolean;
  /** 有没有**分栏**（`setup.cols`）—— 语文/英语卷的两栏现代文阅读要用 */
  cols: boolean;
  /** 有没有**页眉页脚**（打印出来要页码） */
  hf: boolean;
  /** 上面那一段在这型里叫什么 */
  sectionTitle: string;
}

/** **元素库不出**的那几种（上面两条口径合成这一张表）。写成一张**排除表**、而不是正面列举
 *  「还剩下哪几种」：新加一种元素时缺省是**进元素库**（要藏起来得在这儿点名）——与从前那句
 *  `filter((k) => k !== 'formula')` 同一个方向，也与本文件开头那句「收缩这张表是安全的」一致。 */
const HIDDEN_FROM_PALETTE: readonly ICanvasElKind[] = [
  'formula', // 已并入文字（见上）
  'fill', 'choice', 'bubbles', // 作答（2026-10-12）
  // 版面（2026-10-12）—— ⚠️ `shape` 2026-10-13（第一百二十八轮）**从这里划掉了**：
  // 用户口径「添加形状类别的组件：像 word 那样的基础形状，右侧要配置不同参数样式」。
  // 它回来的时候不是原来那一格，而是**一档 24 格**（见 `components/ICanvasElIcon.tsx` 的
  // `EL_CATEGORY.shape` 与 `lib/i-canvas-shape.ts`）—— 恢复入口这件事按当初记的那样，
  // 正是「把这一行里对应的那个名字划掉」。
  'rule', 'grid', 'binding', 'pagenum', 'watermark', // 版面（2026-10-12）
];

export const I_CANVAS_KIND_PROFILES: Record<ICanvasKind, ICanvasKindProfile> = {
  // iCook（原 iCook）：文档/试卷 —— 元素库只剩「内容」那一档（文字/表格/图片，见上面两条口径），
  // 纸张表、卷头、分栏、页眉页脚都有
  ick: {
    owns: ['docx', 'xlsx'],
    els: I_CANVAS_EL_KINDS.filter((k) => !HIDDEN_FROM_PALETTE.includes(k)),
    papers: I_CANVAS_PAPERS,
    examHeader: true,
    cols: true,
    hf: true,
    sectionTitle: '纸张与版式',
  },
};

/** 取 profile。`kind` 为 `null`（读不出类型）时按这一型给 —— 宁可多给几颗按钮，也不要让面板空着。 */
export function profileOf(kind: ICanvasKind | null | undefined): ICanvasKindProfile {
  return I_CANVAS_KIND_PROFILES[kind ?? 'ick'] ?? I_CANVAS_KIND_PROFILES.ick;
}
