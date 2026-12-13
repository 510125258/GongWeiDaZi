/** **往画布上放一张图**：从磁盘选一张 → data URL + 原图尺寸。
 *  以及**放进来之后**的两件几何：`fitImageBox`（按比例缩进上限里）与 `fitRatioIntoBox`
 *  （拖变形之后**一键纠回原比例**）。
 *
 *  为什么这一层必须存在：元素库里那个「图片」原先只是 `newElement('image', …)` ——
 *  元素是插进模型了，可 `src` 是空的，而 `elementHtml` 对空 src **什么都不画**
 *  （那是故意的：不留一个看不见的空框在小偷小摸地挡点击）。两边都对，
 *  合起来的症状却是「点了『图片』，画布上什么也没发生」，且不报错。
 *
 *  ⚠️ 图**存成 data URL 进模型岛**：`.ick` 的契约是「一份自包含 HTML 就是全部」——
 *  外链一个磁盘路径，换台机器或分享出去就是一张裂图。
 */

import { open } from '@tauri-apps/plugin-dialog';
import { imageMimeOf } from './ocr-crop';
import { readFileB64 } from './ipc-fs';

/** 能当图放进画布的扩展名（与 `imageMimeOf` 认的那几张同源） */
export const I_CANVAS_IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'];

export interface PickedImage {
  src: string;
  /** 原图像素尺寸 —— 用来按比例算它在纸上的框 */
  w: number;
  h: number;
}

/** 按原图比例缩进给定的上限里。**不放大小图**（放大只会糊），宽高都取整
 *  （画布上一切坐标都是整数像素，留小数会在拖动时累积成肉眼可见的偏移）。
 *  ⚠️ 下限 8px：接口/量测给回 0 或负数时不能产出 0×0 的框 —— 那样的元素**画不出来也选不中**。 */
export function fitImageBox(natW: number, natH: number, maxW: number, maxH: number): { w: number; h: number } {
  const w = Math.max(1, Number(natW) || 1);
  const h = Math.max(1, Number(natH) || 1);
  const k = Math.min(1, Math.max(1, maxW) / w, Math.max(1, maxH) / h);
  return { w: Math.max(8, Math.round(w * k)), h: Math.max(8, Math.round(h * k)) };
}

/** **把一个「拖变形了」的框按原图比例纠回来**：以**装得进现在这个框**为前提，取最大的那个等比框。
 *
 *  🔴 「恢复比例」恢复的是**比例**，不是尺寸 —— 所以框**只会缩、不会长**：结果两轴都 ≤ 现在这个框，
 *  且恰好有一边贴着它（先碰到的那条边）。这样按一下**绝不会**把图顶到旁边的件身上
 *  —— 纸是定尺寸的，长出去就是压盖。宽是限制边时按宽缩、高跟着走；高是限制边时反过来。
 *  位置（`x` / `y`）一个像素都不动。
 *
 *  ⚠️ 量不出原图尺寸、或框本身是退化的 ⇒ **`null`**，调用方**什么都不做**并说清为什么。
 *  这里**不许**学 `fitImageBox` 那样退回 1×1 —— 那会把一张好图**压成正方形**，
 *  而屏幕上看起来正是「这个功能算错了」（两条路对这一档的兜法**故意不同**）。
 *
 *  宽高取整（画布上一切坐标都是整数像素），下限 1（0 宽的框画不出来也选不中）。 */
export function fitRatioIntoBox(natW: number, natH: number, boxW: number, boxH: number): { w: number; h: number } | null {
  const nw = Number(natW);
  const nh = Number(natH);
  const bw = Number(boxW);
  const bh = Number(boxH);
  if (!(nw > 0) || !(nh > 0) || !(bw >= 1) || !(bh >= 1)) return null;
  const k = Math.min(bw / nw, bh / nh);
  return { w: Math.max(1, Math.round(nw * k)), h: Math.max(1, Math.round(nh * k)) };
}

/** 选一张图并读成 data URL。**用户取消返回 `null`**（调用方据此什么都不插）。 */
export async function pickImageFile(): Promise<PickedImage | null> {
  const picked = await open({
    multiple: false,
    directory: false,
    filters: [{ name: '图片', extensions: I_CANVAS_IMAGE_EXTS }],
  });
  if (!picked || typeof picked !== 'string') return null;
  const src = `data:${imageMimeOf(picked)};base64,${await readFileB64(picked)}`;
  /* 插入这一趟量不出来 ⇒ **退回 1×1**（比例按 1:1 算，至少插得进去、不抛）；「恢复比例」那一趟
     遇到同一档则**什么都不写**——兜法不同的理由见 `measureImage`。 */
  return { src, ...((await measureImage(src)) ?? { w: 1, h: 1 }) };
}

/** 量原图尺寸。**量不出来给 `null`**（裂图 / 空 `src` / 天然尺寸是 0），不抛。
 *
 *  🔴 两条调用路对这一档的兜法**故意不同**（合成一条总有一条是错的）：
 *  · **插入那一趟**（`pickImageFile`）：退回 1×1 —— 至少插得进去；
 *  · **「恢复比例」那一趟**：`null` 一路上抛给调用方，**什么都不写**并说一句。 */
export function measureImage(src: string): Promise<{ w: number; h: number } | null> {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      resolve(w > 0 && h > 0 ? { w, h } : null);
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
