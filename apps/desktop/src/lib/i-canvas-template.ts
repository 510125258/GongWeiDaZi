/** **试卷模板件**：点一下往当前页插一组元素。
 *
 *  ⚠️ 模型里**没有「组」这个概念**（元素各自独立、各自可拖），所以这里就是「一次插好几个」——
 *  插完用户可以逐个挪、删。**刻意不做分组**：分组要引入容器的定位与命中选择，
 *  而绝对定位的画布里「一组东西」用肉眼对齐比用容器更直观。
 *
 *  位置全部**从版心算**（`pageGeometryOf` 给的内容区），不写绝对像素 ——
 *  换 A3 / 换 8开 / 改页边距之后，卷头仍然落在该落的地方。
 */

import { newElement } from './i-canvas-doc';
import { TABLE_DEFAULT_PAD } from './i-canvas-table';
import type { ICanvasCell, ICanvasEl } from './i-canvas-model';

/** 版心几何（`pageGeometryOf` 的子集 —— 只声明用得到的那几个，免得这里跟着几何一起漂） */
export interface IContentBox {
  margin: { top: number; left: number };
  contentW: number;
}

/** **试卷卷头**：标题 + 「姓名／学号／班级」一行 + 一张得分表。
 *
 *  这三样是每张试卷开头的固定件（用户口径里的「从空白纸创建一张试卷」就得从它们开始）。
 *  得分表按试卷惯例给六列：题号 / 一 / 二 / 三 / 总分 / 得分，**行数按需要再改**。 */
export function examHeaderEls(box: IContentBox, page: number, title = '试卷标题'): ICanvasEl[] {
  const left = box.margin.left;
  const top = box.margin.top;
  const w = box.contentW;

  // 标题：整幅宽、居中，独占版心第一行
  const titleEl = newElement('text', page, left, top, {
    w,
    h: 44,
    text: title,
    tier: 'title',
    align: 'center',
  } as never);

  // 姓名／学号／班级：一行靠右的填空（用「填空」元素拼，而不是一整段文字 ——
  // 那样每一格都能单独调长度、也能单独挪）
  const lineY = top + 58;
  const gap = 12;
  const cellW = 116;
  // ⚠️ 标签框**必须放得下「姓名：」三个字**（14px 宋体下约 42px）——
  //    给 40px 时的真机表现是**折成两行**（「姓」「名：」各一行，选中框上看得一清二楚）✓ 已改 48
  const labelW = 48;
  const startX = left + Math.max(0, w - (cellW * 3 + gap * 2));
  const fills = ['姓名', '学号', '班级'].map((label, i) => {
    const el = newElement('fill', page, startX + i * (cellW + gap) + labelW, lineY, {
      w: cellW - labelW,
      h: 24,
      span: cellW - labelW - 4,
      style: 'underline',
    } as never);
    return { el, label };
  });
  const labels = fills.map(({ label }, i) =>
    newElement('text', page, startX + i * (cellW + gap), lineY, {
      w: labelW,
      h: 24,
      text: `${label}：`,
      tier: 'body',
    } as never),
  );

  // 得分表：试卷开头那张「题号 / 一 / 二 / 三 / 总分」的格子
  // 🔴 **结构化格子**（用户口径 2026-10-10「表格取代容器」）：从前这里给的是一段 `<table>`
  //    HTML —— 那种表只读（加不了行、合不了格、更放不进别的件）。现在每一格都是个小容器，
  //    插出来就能改：拖列宽、拆并格、往空格里放东西。
  const tableY = lineY + 38;
  const rows = [
    ['题号', '一', '二', '三', '总分'],
    ['得分', '', '', '', ''],
    ['评卷人', '', '', '', ''],
  ];
  const tableW = Math.min(w, 420);
  const cols = rows[0].length;
  const colW = tableW / cols;
  const pad = TABLE_DEFAULT_PAD;
  const grid: ICanvasCell[][] = rows.map((r) =>
    r.map((text) => ({
      // 空格子**不给件**（不是给一件空文字）：插出来那张表里，空格就是等你往里放东西的
      children: text
        ? [
            newElement('text', page, pad, pad, {
              w: Math.max(20, Math.round(colW - pad * 2)),
              h: 20,
              text,
            } as never),
          ]
        : [],
    })),
  );
  const table = newElement('table', page, left, tableY, {
    w: tableW,
    h: 78,
    cols,
    grid,
  } as never);

  return [titleEl, ...labels, ...fills.map((f) => f.el), table];
}
