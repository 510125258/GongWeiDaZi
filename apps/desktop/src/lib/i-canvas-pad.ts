/** 「扩图」四个方向倍数的**存放**：**按类型**一份（用户口径 2026-10-07：
 *  「给三个类型的配置加一个扩图，默认值四个方向都为 1.0，用户可以单独修改四个方向」
 *  → 「跟类型走（三种类型各一份）」）。
 *
 *  🔴 **为什么存 localStorage 而不是数据库**：这是**这台机器上画布怎么摆**的口味
 *  （类似于文件栏的宽度），不是文档内容；跟着账号走反而会让「我在 A 机调好的值」
 *  悄悄改掉 B 机上的观感。文件树那一栏的选择键（`tools.optkey.*`）也是这个路子。
 *
 *  ⚠️ **读写都要 `normalizeImagePad`**：值住在 localStorage 里，用户手改、旧版本残留、
 *  串类型都可能送进来非数字；它最后会变成裁剪坐标，**一个 NaN 就让那张图整张不画**
 *  （`drawImage` 遇到 NaN 是静默跳过）。读时规整、写时也规整，两头都堵。
 *  ⚠️ localStorage 在隐私模式/禁用存储时**会抛**，所以每一处都包 try/catch：
 *  取不到就当默认（1.0），写不进去就算了 —— 不能因为存个口味把面板弄崩。 */

import type { ICanvasImagePad, ICanvasKind } from '@gongweidazi/shared';
import { DEFAULT_IMAGE_PAD, normalizeImagePad } from '@gongweidazi/shared';

/** 一种类型一个键。带前缀是为了将来能一眼看出这些键是谁写的。 */
export function imagePadKey(kind: ICanvasKind): string {
  return `icanvas.imgpad.${kind}`;
}

export function loadImagePad(kind: ICanvasKind): ICanvasImagePad {
  try {
    const raw = window.localStorage.getItem(imagePadKey(kind));
    if (!raw) return { ...DEFAULT_IMAGE_PAD };
    return normalizeImagePad(JSON.parse(raw));
  } catch {
    // 没存过 / 存坏了 / 拿不到 localStorage —— 一律回默认
    return { ...DEFAULT_IMAGE_PAD };
  }
}

export function saveImagePad(kind: ICanvasKind, pad: ICanvasImagePad): void {
  try {
    window.localStorage.setItem(imagePadKey(kind), JSON.stringify(normalizeImagePad(pad)));
  } catch {
    // 存不进去不影响这一轮转换（它就活在内存里），忽略
  }
}
