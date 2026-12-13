/** 类型 profile 的钉子：**面板给什么**由它说了算。
 *
 *  这一层错了的症状是「面板上少了一颗按钮」或「多了一颗按不动的按钮」，
 *  而模型照样存得下 —— 所以错得不响。2026-10-09 只剩 iCook 一型（用户口径：删除 ippt/ixls）。
 */
import { describe, expect, it } from 'vitest';
import { I_CANVAS_KINDS } from '@gongweidazi/shared';
import { I_CANVAS_KIND_PROFILES, profileOf } from './i-canvas-kind-profile';
import { I_CANVAS_EL_KINDS } from './i-canvas-model';
import { I_CANVAS_PAPERS } from './i-canvas-geometry';

describe('只剩 iCook 一型', () => {
  it('成员表里只有 ick（两族已删，历史的文件不管）', () => {
    expect(I_CANVAS_KINDS).toEqual(['ick']);
    expect(Object.keys(I_CANVAS_KIND_PROFILES)).toEqual(['ick']);
  });

  it('🔴 元素库只剩「内容」那一档：文字 / 表格 / 图片', () => {
    // 2026-10-12 用户口径「删除组件中的作答和版面相关内容」+ 更早那条「不给公式」（已并入文字）。
    // 🔴 **2026-10-13 第一百二十八轮补回 `shape`**（用户口径「添加形状类别的组件：像 word 那样的
    // 基础形状，右侧要配置不同参数样式」）—— 它回来时是**元素库里单独一档**（`EL_CATEGORY.shape`），
    // 与其余三格不在同一个组里，但**名单是同一份 `els`**（元素库有几个 kind 就给几格，
    // 那一档怎么摊成 24 格是 `ICanvasPalette` 的事）。
    // 名单写死是**故意的**（与 `i-canvas-el-palette.spec.ts` 那条同一条契约）：元素库增减要是
    // 一次能悄悄通过，这两条钉子就没用了。
    expect(I_CANVAS_KIND_PROFILES.ick.els).toEqual(['text', 'table', 'image', 'shape', 'spacer']);
  });

  it('🔴 拿掉的只是**入口**：那九种仍在册（老文件里的件照样画、照样导）', () => {
    // 阴性对照的另一半：`els` 少了不等于模型少了 —— `I_CANVAS_EL_KINDS` 一个都不许少。
    expect(I_CANVAS_EL_KINDS.length).toBe(14); // 2026-10-16 加了 spacer（占位件）
    const hidden = [
      'formula',
      'fill', 'choice', 'bubbles',
      // ⚠️ `shape` **2026-10-13 从这一列划掉了**（见上一条）：它回元素库了 ⇒ 不再是「拿掉入口」
      // 的那一类，但它**仍然是模型里的一种件**（下面那句 `toContain` 照样管它）。
      'rule', 'grid', 'binding', 'pagenum', 'watermark',
    ] as const;
    for (const k of hidden) {
      expect(I_CANVAS_KIND_PROFILES.ick.els).not.toContain(k);
      expect(I_CANVAS_EL_KINDS).toContain(k); // 模型里还在
    }
    // 模型里 13 种 = 元素库给的 4 种 + 藏起来的 9 种（**一个不重不漏**）
    expect(hidden.length).toBe(I_CANVAS_EL_KINDS.length - I_CANVAS_KIND_PROFILES.ick.els.length);
    expect(new Set([...I_CANVAS_KIND_PROFILES.ick.els, ...hidden]).size).toBe(I_CANVAS_EL_KINDS.length);
  });

  it('纸与版式该有的都有：纸张表 + 卷头 + 分栏 + 页眉页脚', () => {
    const p = I_CANVAS_KIND_PROFILES.ick;
    expect(p.papers).toEqual(I_CANVAS_PAPERS);
    expect(p.examHeader).toBe(true);
    expect(p.cols).toBe(true);
    expect(p.hf).toBe(true);
    expect(p.owns).toEqual(['docx', 'xlsx']); // 顺序即菜单顺序：Word 在前、Excel 在后
  });

  it('「画幅」那一套整个删了（只服务已删的 iPPT）', () => {
    expect(I_CANVAS_KIND_PROFILES.ick).not.toHaveProperty('frames');
  });

  it('`kind` 读不出来（null）时按 iCook 给 —— 面板不能空着', () => {
    expect(profileOf(null)).toBe(I_CANVAS_KIND_PROFILES.ick);
    expect(profileOf(undefined)).toBe(I_CANVAS_KIND_PROFILES.ick);
    expect(profileOf('ick')).toBe(I_CANVAS_KIND_PROFILES.ick);
  });
});
