/** 方案 B 的「**从原图重裁**」那一步（用户口径 2026-10-07：`扫描件转HTML：图片处理方法` §2）。
 *
 *  🔴 **为什么非要回原图裁**：接口 `markdown.images` 里给的那张图是**按它自己的块框裁好的**，
 *  而那个框常常**比图本身紧** —— 实测某印章：接口框 `[925,137,1207,351]`，印章实际范围
 *  `x820~1235, y75~399`，四周各少了一截 ⇒ 裁出来的图缺了虚线外环与首字。
 *  缺的那些像素**不在接口给的那张图里**，只在**原图**里 —— 所以扩框之后必须回原图重裁一次，
 *  光把接口那张图放大是补不回来的（那只是把缺角一起放大）。
 *
 *  ⚠️ **坐标系换算**：块框是**接口那一页**的坐标（`result.width/height`），原图是文件本身的像素。
 *  两者常常一样（实测 1280×1812 就是原图尺寸），但接口会按 `minPixels`/`maxPixels` 缩图，
 *  所以这里**必须按比例换算**，不能拿框直接当像素用。
 *
 *  ⚠️ **编码成 JPEG**（用户口径 2026-10-07：「改成 jpeg」）。参考实现 §2 写的是「PNG 无损」——
 *  那是给**小而锐的图**（印章那种）说的，而且它把图**存成一个个文件**。我们这边不一样：
 *  裁出来的图是**塞进自包含 HTML 的 base64 data URL**，体量直接进那份文档，用户还要在预览里打开它。
 *  实测某页全是**照片类**图块（扫描整页图），PNG 要 **1.2~1.6 字节/像素**，
 *  光一张 1966×2695 就 8.9MB ⇒ **整份文档被撑到 16.9MB**。同样那几张转 JPEG：
 *  q0.92 只有 PNG 的 **1/7 ~ 1/10**（8.9MB → 1.2MB），整份降到 ~2MB。
 *  ⚠️ 质量取 **0.92** 是折中：0.85 省得有限、细小笔画开始出差错；0.95 体积回来得快。
 *  ⚠️ 裁不出来（读不到原图、解码失败、画布不可用）**不抛**，调用方回落接口那张图 ——
 *  宁可图紧一点，也不能因为一张图把整次转换判失败。 */

import type { ICanvasImagePad, OcrLayoutBlock } from '@gongweidazi/shared';
import { DEFAULT_IMAGE_PAD } from '@gongweidazi/shared';
import { imageCropBox } from './ocr-html';

/** 裁出来的图一律编码成 **JPEG**，质量这个数（理由与实测见文件头）。 */
export const IMG_JPEG_Q = 0.92;

/** 认作图类块的标签（与 `ocr-html.ts` 的 `IMAGE_LABELS` 同一份口径，故意再写一遍：
 *  那边不导出，导出它会把「哪些标签算图」这件事摊给两处调用方去记）。 */
const IMAGE_LABELS = new Set(['image', 'seal', 'chart', 'figure', 'header_image', 'footer_image', 'photograph']);

/** 接口按 `x0_y0_x1_y1` 给图归键；这里必须用**接口原始框**算键，才能盖住它那一张。 */
function keyOf(b: OcrLayoutBlock): string {
  const a = b.block_bbox ?? [0, 0, 0, 0];
  return `${Math.round(Number(a[0]) || 0)}_${Math.round(Number(a[1]) || 0)}_${Math.round(Number(a[2]) || 0)}_${Math.round(Number(a[3]) || 0)}`;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image decode failed'));
    img.src = src;
  });
}

/** 按扩展名给个 mime —— `<img>` 要能认出这份 data URL。认不出就交给浏览器嗅探。 */
export function imageMimeOf(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'bmp') return 'image/bmp';
  if (ext === 'gif') return 'image/gif';
  return 'image/png';
}

/**
 * 原图 → 每个图类块一张**外扩后**的 PNG data URL，键是**接口原始框**（`x0_y0_x1_y1`）。
 *
 * 调用方把它并进 `result.images`（同键覆盖接口那张），再交给 `renderCanvasPages`：
 * 摆位用的是 `imageCropBox` 算出来的同一个框，两边必然对得上。
 *
 * @param imageDataUrl 原图的 data URL（本地文件读出来的）
 * @param pageW/pageH  接口那一页的尺寸（块框所在的空间）
 */
export async function cropImageBlocks(
  imageDataUrl: string,
  pageW: number,
  pageH: number,
  blocks: readonly OcrLayoutBlock[],
  pad: ICanvasImagePad = DEFAULT_IMAGE_PAD,
): Promise<Record<string, string>> {
  const targets = blocks.filter(
    (b) => IMAGE_LABELS.has((b.block_label ?? '').toLowerCase()) && Array.isArray(b.block_bbox) && b.block_bbox.length >= 4,
  );
  if (!targets.length) return {};

  const img = await loadImage(imageDataUrl);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return {};

  // 页坐标 → 原图像素。页尺寸缺失时按 1:1（那种情况下两者本来就是一个空间）
  const sx = pageW > 0 ? img.naturalWidth / pageW : 1;
  const sy = pageH > 0 ? img.naturalHeight / pageH : 1;

  const out: Record<string, string> = {};
  for (const b of targets) {
    const [x0, y0, x1, y1] = imageCropBox(b, pageW, pageH, pad);
    // 换算到原图像素，并再夹一次（外扩是按页夹的，换算后可能差一两个像素出界）
    const cx = Math.max(0, Math.min(img.naturalWidth, Math.round(x0 * sx)));
    const cy = Math.max(0, Math.min(img.naturalHeight, Math.round(y0 * sy)));
    const cw = Math.max(1, Math.min(img.naturalWidth - cx, Math.round((x1 - x0) * sx)));
    const ch = Math.max(1, Math.min(img.naturalHeight - cy, Math.round((y1 - y0) * sy)));
    canvas.width = cw;
    canvas.height = ch;
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(img, cx, cy, cw, ch, 0, 0, cw, ch);
    out[keyOf(b)] = canvas.toDataURL('image/jpeg', IMG_JPEG_Q);
  }
  return out;
}
