/** **文字件的书写方向（横排 ⇄ 竖排）** ＋ 同一条街上那件小事（删掉旋转下方的提示文案）
 *  —— 用户口径 2026-10-13 第一百一十五轮：
 *
 *  > 删除旋转下方的提示文案；文本要一键切换横排和竖排
 *
 *  追问钉死两条（都推翻了默认方案）：
 *   · 竖排**要不要连 Word 导出也真竖** ⇒ 「**要，Word 里也真竖**」（页面上的件走浮动文本框
 *     ＋ `wps:bodyPr@vert="eaVert"` —— **不是**段落那句 `w:textDirection`，真机实测那句
 *     WPS 不认；python 那半钉在 `office-service/tests/test_canvas_new_elements.py`）；
 *   · 那颗开关**放哪张卡** ⇒ 「**位置与尺寸卡·挨着旋转**」（不是只在就地编辑态才出的「排版」卡）。
 *
 *  这一族坏起来全都不报错：
 *   · 切换那一趟**忘了把「适应内容」放掉** ⇒ 每一趟重排都按**横排公式**把高重算一遍，
 *     用户手拖出来的高被无声地弹回去（而那颗钮灰在「位置与尺寸」卡里，他多半看不见）；
 *   · 量字那一层**只认横排**（折行按**框宽**算，竖排的容量是**框高**）⇒ 竖排时那颗钮
 *     **必须灰着并写出理由**（亮着点不动正是这一轮在治的毛病）；
 *   · 对齐那两行的**标题**在竖排下要跟着换（`text-align` 走行内轴 = 屏幕上的**上下**，
 *     `justify-content` 走块轴 = 屏幕上的**左右**），绑的字段一个都不许换；
 *   · 编辑层不跟这一位 ⇒ **就地改字时是横的、一失焦变竖的**（所见非所得）。
 *
 *  渲染那一半（真吐 `writing-mode` / 转角后进内壳 / 缺省逐字节不变）钉在 `i-canvas-html.spec.ts`，
 *  导出一半钉在 `i-canvas-docx.spec.ts`；这一份补的是**接线** —— 纯函数全对而某一处没接上，
 *  两边都不报错，只在真机上表现为「按了没反应 / 一失焦就变样」。
 *
 *  ⚠️ 同 `ick-manual-size.spec.ts` / `ick-table-size-box.spec.ts` 那两条纪律：
 *  端点**一律取语法结构**、说话前**先把注释剔掉**。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** 剥掉块注释与行注释：只用来判「代码里还有没有这一句」。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

const sectionsRaw = read('../components/ICanvasEditSections.tsx');
const sections = strip(sectionsRaw);
const editor = strip(read('../components/ICanvasEditor.tsx'));
const richField = strip(read('../components/CanvasRichField.tsx'));

/** **「位置与尺寸」卡**：这一件住在这个文件的最后一个 `export function` 里，切到文件尾。 */
const props = (() => {
  const at = sections.indexOf('export function CanvasPropsSection');
  return at < 0 ? '' : sections.slice(at);
})();

/** **文字件那一档**（对齐那两行住这儿）：从它自己的组件头切到下一个 `export function`。 */
const blocks = (() => {
  const at = sections.indexOf('export function ICanvasTextBlocks');
  const end = sections.indexOf('export function ', at + 10);
  return at < 0 || end < 0 ? '' : sections.slice(at, end);
})();

describe('切片端点都取到了（落空的话下面全是假绿）', () => {
  it('两段都落在**代码**上，而且没有把整份文件吞进来', () => {
    expect(props).toContain('export function CanvasPropsSection');
    expect(blocks).toContain('export function ICanvasTextBlocks');
    expect(props.length).toBeGreaterThan(5000);
    expect(blocks.length).toBeGreaterThan(3000);
    // 🔴 反面：`indexOf` 落空给 `-1` ⇒ `slice(at, -1)` 会吞掉整个文件尾
    expect(props).not.toContain('export function ICanvasTextBlocks');
    expect(blocks).not.toContain('export function CanvasPropsSection');
  });
});

describe('🔴 「文字样式」块：2026-10-17 起选中态也在（整件）/ 编辑态（选区）', () => {
  it('卡不再套 `editing` 闸；整件那一档接上了纯函数（读状态 + 写整件）', () => {
    expect(blocks).toContain("t('icanvas.block.textStyle'");
    const at = blocks.indexOf("t('icanvas.block.textStyle'");
    expect(blocks.slice(Math.max(0, at - 160), at)).not.toContain('{editing ? (');
    // 四颗字形键 + 上下标 + 颜色 / 背景 / 着重号：两档各自接对
    expect(blocks).toContain('wholeMarkOn(el.text');
    expect(blocks).toContain('toggleWholeMark(el.text');
    expect(blocks).toContain('wholeColorOf(el.text)');
    expect(blocks).toContain('withWholeColor(el.text');
    expect(blocks).toContain('wholeBgOf(el.text)');
    expect(blocks).toContain('withWholeBg(el.text');
    expect(blocks).toContain('wholeEmphOf(el.text)');
    expect(blocks).toContain('withWholeEmph(el.text');
    // 编辑态那一档照旧走编辑器命令
    expect(blocks).toContain('richApply((c) => c.toggleBold())');
    expect(blocks).toContain('c.setColor(k)');
  });
});

describe('🔴 「排版」块：一键切换横排 / 竖排（第一百一十六轮搬进「排版」；2026-10-17 起两态都在）', () => {
  it('🔴 落点是**「排版」那一块**（选中态与编辑态都画 —— 选中时改的是整件）', () => {
    // 阴性对照：选中态那张「尺寸」卡里**不许**再有这一行 —— 搬了两处都画，才是真出问题。
    expect(blocks).toContain("t('icanvas.props.writingMode'");
    expect(props).not.toContain("t('icanvas.props.writingMode'");
    // 它自己那张卡（「排版」）在：2026-10-17 起**不再**套 `{editing ? (` 那道闸
    // （用户口径：「如果选中文本框也出现配置，这时候设置的是整体的」）。
    expect(blocks).toContain("t('icanvas.block.layout'");
    const at = blocks.indexOf("t('icanvas.block.layout'");
    const before = blocks.slice(Math.max(0, at - 160), at);
    expect(before).not.toContain('{editing ? (');
  });

  it('🔴 两档的读与写：`value` 认 `verticalText`、`onChange` 走 `setWriting`（**带字**，不做裸图标）', () => {
    expect(blocks).toContain("value={el.verticalText ? 'v' : 'h'}");
    expect(blocks).toContain('onChange={(v) => setWriting(v === \'v\')}');
    expect(blocks).toContain("t('icanvas.props.writingH'");
    expect(blocks).toContain("t('icanvas.props.writingV'");
    // 与「对齐」那两颗同一个长相（这一族「一键切换」的既有长相）
    expect(blocks).toContain('<Segmented');
  });

  it('🔴 写口收在一处：`verticalText: v ? true : undefined`（**缺省即删键**，不是写 `false`）', () => {
    // 写 `false` 会留一个真键（仓库口径「清除用删空字段」）；虽然渲染那边 falsy 也不吐字节，
    // 但盘上会多出一个键 —— 走查逐字比对的闸认的就是那个。
    expect(blocks).toContain('const setWriting = (v: boolean) => {');
    expect(blocks).toContain('const p: Record<string, unknown> = { verticalText: v ? true : undefined };');
    expect(blocks).not.toContain('verticalText: v ? true : false');
  });

  it('🔴 切成竖排时**把「适应内容」两档放掉**（否则用户手拖出来的高每一趟都被弹回去）', () => {
    const at = blocks.indexOf('const setWriting = (v: boolean) => {');
    const slice = at < 0 ? '' : blocks.slice(at, blocks.indexOf('\n  };', at));
    expect(slice.length).toBeGreaterThan(150);
    expect(slice).toContain('if (v) {');
    // ⚠️ 搬进编辑态之后这一件读的是 `el.autoW`（`el` 在这里已经是 `ICanvasTextEl`，
    //    不必再走那张卡里的 `autoOf` 帮手）
    expect(slice).toContain("if (autoModeOf(el.autoW) === 'content') p.autoW = 'manual';");
    expect(slice).toContain("if (autoModeOf(el.autoH) === 'content') p.autoH = 'manual';");
    // 顺序：先只有「切成竖排」那一支才放（切回横排不复原 —— 「改了什么就写什么，不替用户回忆」）
    expect(slice.indexOf('if (v) {')).toBeLessThan(slice.indexOf("p.autoW = 'manual'"));
  });

  it('🔴 阴性对照：**「撑满剩余」一个字都不许动**（它从框上算，竖排里正是最常用的那一手）', () => {
    const at = blocks.indexOf('const setWriting = (v: boolean) => {');
    const slice = at < 0 ? '' : blocks.slice(at, blocks.indexOf('\n  };', at));
    expect(slice).not.toContain("'fill'");
    expect(slice).not.toContain('autoW = undefined');
    expect(slice).not.toContain('autoH = undefined');
  });

  it('🔴 阴性对照：切换那一趟**不走 `hug`**（书写方向不动件的几何，与「旋转」同一档）', () => {
    const at = blocks.indexOf('const setWriting = (v: boolean) => {');
    const slice = at < 0 ? '' : blocks.slice(at, blocks.indexOf('\n  };', at));
    // 🔴 这一块里别的几件（档位 / 行距 / 字距）都走本组件那个恒带 `hug` 的 `patch`；
    //    这一件**直接调 `edit.edit`**（不传 hug）—— 判据就钉在这个差别上。
    expect(slice).toContain('edit.edit(updateEl(m, el.id, p as never));');
    expect(slice).not.toContain('hug');
  });
});

describe('🔴 竖排量不出内容尺寸 ⇒「适应内容」**灰着并把理由写出来**', () => {
  it('那一位的读法收成一处（`el` 是联合类型，直接摸 `el.verticalText` 过不了 tsc）', () => {
    expect(props).toContain("const isVertical = el.kind === 'text' && el.verticalText === true;");
  });

  it('🔴 两颗钮的 `off` 认它（**只有 `content` 那一档**灰 —— 撑满照旧可用）', () => {
    // ⚠️ 2026-10-14 起 `off` 只剩这一个条件：那道「钉住不给撑满」的 `pinnedFill` 闸被用户口径
    //    反转掉了（「撑满剩余也要支持任意位置」，见 `ick-pinned-autosize.spec.ts`）。
    expect(props).toContain("const off = mo.mode === 'content' && (!axes[k] || isVertical);");
  });

  it('🔴 写口另有一道闸（老文件里存着的那一位、以及哪天那颗钮又亮出来，都写不进来）', () => {
    expect(props).toContain("if (mode === 'content' && isVertical) return;");
    // **撑满不拦**：它是竖排里最常用的那一手
    expect(props).not.toContain("if (mode === 'fill' && isVertical) return;");
  });

  it('🔴 灰着要说**为什么**（仓库老规矩：灰着而不说理由，只是把「点了没反应」换个样子）', () => {
    expect(props).toContain("t('icanvas.props.fitNoSizeVertical'");
    // 与「这一型量不出」那一档分开：竖排是「量字那一层只认横排」，不是「这一型没有内容尺寸」
    expect(props).not.toContain("isVertical ? t('icanvas.props.fitNoSize'");
  });
});

describe('🔴 「对齐」那块**选中态与编辑态都在**（用户口径第一百一十六轮追补）', () => {
  it('它**不带** `editing` 那道闸（数据是共享的：读写的还是 `align` / `valign`）', () => {
    // 「把对齐和连通两个卡显示在非编辑态，编辑态也显示，但是数据是共享的」
    const at = blocks.indexOf("t('icanvas.props.align'");
    expect(at).toBeGreaterThan(0);
    // 往前看一点点：那块的开头**不许**是 `{editing ? (`
    const before = blocks.slice(Math.max(0, at - 120), at);
    expect(before).not.toContain('{editing ? (');
    expect(blocks).toContain("onChange={(v) => patch({ align: v } as never)}");
    expect(blocks).toContain("onChange={(v) => patch({ valign: v === 'start' ? undefined : v } as never)}");
    // ⚠️ 预览态仍然灰着（`edit.mode !== 'edit'` 那两道）—— 右栏不写预览里的模型
    expect(blocks).toContain("disabled={edit.mode !== 'edit'}");
  });
});

describe('🔴 对齐那两行的**标题**跟着换轴（绑的字段一个都不换）', () => {
  it('竖排下 `inline` 说的是「垂直对齐」、`block` 说的是「水平对齐」（横排下反着来）', () => {
    const at = blocks.indexOf('const axisLabels = el.verticalText');
    const slice = at < 0 ? '' : blocks.slice(at, blocks.indexOf('};', at) + 1);
    expect(at).toBeGreaterThan(0);
    expect(slice.length).toBeGreaterThan(150);
    expect(slice).toContain("inline: t('icanvas.props.vAlign'");
    expect(slice).toContain("block: t('icanvas.props.hAlign'");
    expect(slice).toContain("inline: t('icanvas.props.hAlign'");
    expect(slice).toContain("block: t('icanvas.props.vAlign'");
    // 🔴 两个字段名一个字都没变（`align` 与 `valign`）—— 换的只是**哪一行用哪一个**
    expect(slice).toContain("t('icanvas.props.hAlign'");
    expect(slice).not.toContain('icanvas.props.hAlignH');
    expect(slice).not.toContain('icanvas.props.vAlignV');
  });

  it('🔴 那两行**真读它**（写好了没接上 = 屏幕上一点变化都没有，且不报错）', () => {
    expect(blocks).toContain('<FormRow label={axisLabels.inline}>');
    expect(blocks).toContain('<FormRow label={axisLabels.block}>');
    expect(blocks).not.toContain("label={t('icanvas.props.hAlign'");
    expect(blocks).not.toContain("label={t('icanvas.props.vAlign'");
  });
});

describe('🔴 就地编辑层跟着元素走（不跟的话：就地改字时是横的、一失焦变竖的）', () => {
  it('`CanvasRichField` 多收一位 `vertical`', () => {
    expect(richField).toContain('vertical?: boolean;');
    expect(richField).toContain('align, vertical, z }: Props');
  });

  it('🔴 写在 `.ice-rf-box` 上，与画布那一份**逐字同款**（`writing-mode` 是继承属性）', () => {
    expect(richField).toContain(
      "const boxWriting: React.CSSProperties | undefined = vertical\n    ? { writingMode: 'vertical-rl', textOrientation: 'upright' }\n    : undefined;",
    );
    expect(richField).toContain('...boxWriting');
    expect(richField).toContain("'--ice-rf-pad': `${indentPad}em`");
    expect(richField).toContain("'--ice-rf-first': `${indentFirst}em`");
  });

  it('编辑层**缺省一个字节都不多**（与从前逐字相同）', () => {
    expect(richField).toContain(': undefined;');
  });

  it('🔴 编辑器把元素上那一位传下去（`vertical={editingEl.verticalText}`）', () => {
    expect(editor).toContain('vertical={editingEl.verticalText}');
  });
});

describe('🔴 旋转那一行下面那句说明删了（用户口径「删除旋转下方的提示文案」）', () => {
  it('卡里**不再画**它（`angleHint` 在 tsx 里一个消费者都不剩）', () => {
    expect(sections).not.toContain('angleHint');
    expect(sectionsRaw).not.toMatch(/t\(\s*'icanvas\.props\.angleHint'/);
  });

  it('🔴 输入框那一行**照旧在**（删的是说明，不是这一栏）', () => {
    expect(props).toContain("t('icanvas.props.angle'");
    expect(props).toContain('min={-180}');
  });

  it('🔴 文案键从**三个语言包**一起删（留着就是死键；下次谁也不会再想起它）', () => {
    const packs = [
      read('../i18n/zh-CN.json'),
      read('../../../api/src/i18n/seed/locales/zh-CN.json'),
      read('../../../api/src/i18n/seed/locales/en-US.json'),
    ];
    for (const s of packs) {
      expect(s).not.toContain('"angleHint"');
    }
  });

  it('🔴 新加的三个键**进了三个语言包**（只在 tsx 里写着 = 英文用户看到中文，且不报错）', () => {
    const zh = read('../i18n/zh-CN.json');
    const apiZh = read('../../../api/src/i18n/seed/locales/zh-CN.json');
    const apiEn = read('../../../api/src/i18n/seed/locales/en-US.json');
    for (const key of ['writingMode', 'writingH', 'writingV', 'fitNoSizeVertical', 'fitNoSizePinned']) {
      for (const s of [zh, apiZh, apiEn]) {
        expect(s, key).toContain(`"${key}"`);
        expect(s, key).toMatch(new RegExp(`"${key}":\\s*"[^"]{2,}"`));
      }
      // 中文那份说的是中文（英文那份说了英文 —— 两边都不许拿 `defaultValue` 顶）
      expect(apiZh, key).toMatch(new RegExp(`"${key}":\\s*"[^"]*[\\u4e00-\\u9fa5]`));
    }
  });
});
