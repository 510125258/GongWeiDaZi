/** **右栏「尺寸」卡那两排框**的接线钉子 —— 用户口径 2026-10-13 第一百一十四轮：
 *  「行列卡片与上方没有间距；列尺寸和行尺寸要和宽高**一样支持设置百分比和数值**」。
 *
 *  两件事坏掉时**都不报任何错**，只是屏上难看 / 有数填不进去：
 *   · **间距**：卡片之间那 12px 是 `index.css` 的 `.pf-block + .pf-block` 给的，它认的是
 *     **DOM 上的相邻兄弟** —— 这一档的根节点哪天从 Fragment 退回 `<div>`，「行列」卡就重新
 *     贴到上面那张卡上（只是「看着挤」，没有一处会红）。文字那一档（`ICanvasTextBlocks`）
 *     本来就是 Fragment，所以只有表格这儿会犯。
 *   · **两种写法**：框从 `Input` 换回 `InputNumber` 的那一刻，`50%` 就**再也填不进去**
 *     （`InputNumber` 收不下百分号）—— 而 `200` 照收，屏上看起来一切正常。
 *
 *  ⚠️ 没有组件测试基建（本仓只测 lib），所以同 `ick-row-height.spec.ts` 那条的写法：
 *  读源码守几件**屏幕上看得出来、坏掉时却不报任何错**的形状。
 *  ⚠️ 同那个文件的两条纪律：端点**一律取语法结构**（落空会切片成空串 ⇒ 下面一起假绿）、
 *  说话前**先把注释剔掉**（这一族的散文正好在讲这几件事，不剔就是自己给自己作证）。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** 剥掉块注释与行注释：只用来判「代码里还有没有这个名字」。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
/** 归一空白（换行 / 缩进）：JSX 那些形状跨行，只按「词与词挨着」判。 */
const flat = (s: string) => s.replace(/\s+/g, ' ');

const panelRaw = read('../components/ICanvasTablePanel.tsx');
const panel = strip(panelRaw);
const sections = strip(read('../components/ICanvasEditSections.tsx'));

describe('🔴 「行列」卡与上面那张卡之间的 12px（用户口径「行列卡片与上方没有间距」）', () => {
  /** 整个表格面板：从组件入口起到文件末尾那支 `PAD_SIDES` 止。 */
  const body = (() => {
    const at = panel.indexOf('export function ICanvasTablePanel');
    const end = panel.indexOf('const PAD_SIDES', at);
    return at < 0 || end < 0 ? '' : panel.slice(at, end);
  })();

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(body.length).toBeGreaterThan(5000);
  });

  it('🔴 根节点是 **Fragment**（`<div>` 会把「相邻兄弟」这条 CSS 判据掐断）', () => {
    // 12px 那条选择器是 `.pf-block + .pf-block` —— 这一档的第一张卡前面隔着一个包裹节点的话，
    // 它就不是上一张卡的相邻兄弟了，于是紧贴着上面（**没有一处会报错**）。
    // ⚠️ 判据取 `return (\s*<>`：从函数头往下第一个 `return (` 是里面某个小函数的，
    //    而**紧跟 `<>` 的那一个**只可能是组件自己的根节点。
    expect(body).toMatch(/return \(\s*<>/);
    expect(flat(body.slice(-80))).toContain('</> ); }'); // 收尾那颗也得配上
    // 🔴 阴性对照：老那份写的是 `return (\n    <div>` —— 这条正则在它身上**必须不成立**
    expect(body).not.toMatch(/return \(\s*<div>/);
  });

  it('阴性对照 / 参照：文字那一档**本来就是 Fragment**（同一条 CSS 在它身上一直生效）', () => {
    const at = sections.indexOf('export function ICanvasTextBlocks');
    const end = sections.indexOf('export function ', at + 10);
    const blk = at < 0 || end < 0 ? '' : sections.slice(at, end);
    expect(blk.length).toBeGreaterThan(3000);
    expect(flat(blk)).toContain('return ( <>');
  });
});

describe('🔴 两格收得下 `200` 也收得下 `50%`（用户口径「和宽高一样支持百分比和数值」）', () => {
  /** `SizeBox`：从函数头起到下一个 `export function`（面板本体）止。 */
  const sizeBox = (() => {
    const at = panel.indexOf('function SizeBox(');
    const end = panel.indexOf('export function ICanvasTablePanel', at);
    return at < 0 || end < 0 ? '' : panel.slice(at, end);
  })();
  /** 两条轴的写口那一段（从列那一轴的壳起到那排格子的样式止）。
   *  ⚠️ 终点取的是**代码**（`const per = Math.min(n, 4);`）不是那行注释 ——
   *  注释已经被 `strip` 剔掉了，拿它当锚点会落空，而落空**不报错**：
   *  `slice(at, -1)` 会一路吞到文件尾，下面那几条阴性对照于是全都在看别人的代码。 */
  const block = (() => {
    const at = panel.indexOf('const patchCols = (');
    const end = panel.indexOf('const per = Math.min(n, 4);', at);
    return at < 0 || end < 0 ? '' : panel.slice(at, end);
  })();

  it('切片端点取到了（落空的话下面全是假绿）', () => {
    expect(sizeBox.length).toBeGreaterThan(200);
    expect(block.length).toBeGreaterThan(600);
  });

  it('🔴 用的是 `Input`（`InputNumber` 收不下一个百分号 ⇒ `50%` 会**填不进去**）', () => {
    expect(sizeBox).toContain('<Input');
    expect(sizeBox).not.toContain('InputNumber');
    // 阴性对照：老那格是 `InputNumber`（`min=1 max=99`，只收整数百分比）
    expect(block).not.toContain('InputNumber');
    expect(block).not.toContain('pct = Math.max(1, Math.min(99');
  });

  it('🔴 提交在**失焦 / 回车**那一刻，不是每敲一个字（每敲一个字都会记一步撤销 + 整页重画）', () => {
    expect(sizeBox).toContain('onChange={(e) => setDraft(e.target.value)}');
    expect(sizeBox).toContain('if (text !== null && text !== value) onSubmit(text);');
    expect(sizeBox).toContain('onPressEnter');
    // 🔴 **草稿住在这里**（受控）：宿主传下来的是**模型里那份**，打字不许直接写回去
    expect(sizeBox).toContain('value={draft ?? value}');
    // 「碰一下、什么都没改」不许提交（`put` 只在 `next === el` 时不记撤销 ⇒ 会白记一步）
    expect(sizeBox).not.toContain('onBlur={() => onSubmit(');
  });

  it('🔴 两种写法分得开：带 `%` 走百分比那一支，光秃秃一个数**就是像素**', () => {
    expect(panelRaw).toContain("import { parseSizeInput } from '../lib/i-canvas-model';");
    expect(panel).toContain('const parsed = parseSizeInput(s);');
    expect(panel).toContain('if (!parsed) return;'); // 看不懂 ⇒ 什么都不做，框里弹回原值
    expect(panel).toContain("if (parsed.mode === 'pct') putColsPct(i, parsed.pct);");
    expect(panel).toContain('else putColsPx(i, parsed.px);');
    // 行那一轴：`%` 先折成像素（`rowPxForPct` 解「这一行占整表高的百分之几」那条方程）
    expect(panel).toContain("putRows(i, parsed.mode === 'pct' ? rowPxForPct(px, i, parsed.pct) : parsed.px);");
  });

  it('🔴 **框里显示的是像素**（用户 2026-10-13 钉的口径）、灰字是等分时那一份', () => {
    expect(panel).toContain("value={isSet ? String(Math.round(p)) : ''}");
    expect(panel).toContain('placeholder={String(Math.round(sum / n))}');
    // 阴性对照：老那一格显示的是**百分比**（`value={isSet ? pct : null}`）
    expect(panel).not.toContain('value={isSet ? pct : null}');
  });

  it('清空 ⇒ 回缺省那一档（列：这几行回到等分；行：这一行回到自己的内容地板）', () => {
    expect(panel).toContain("if (axis === 'col') patchCols(() => null);");
    expect(panel).toContain('else clearRows(i);');
  });

  it('🔴 **不留变化就不写**（`put` 只在 `next === el` 时才不记撤销 ⇒ 白走一趟 = 白记一步）', () => {
    expect(panel).toContain('if (sameNums(el.colW, next)) return;');
    expect(panel).toContain(') && el.h === h) return;');
  });

  it('🔴 那一格的路由：`onSubmit` 进 `submit`（不是直接写模型）', () => {
    expect(block).toContain('const submit = (i: number, text: string)');
    /** 那排格子本身（从「一排最多 4 个」那份 `per` 起到这一支的收尾止）。 */
    const at = panel.indexOf('const per = Math.min(n, 4);');
    const end = panel.indexOf('\n  };', at);
    const render = at < 0 || end < 0 ? '' : panel.slice(at, end);
    expect(render.length).toBeGreaterThan(200);
    expect(render).toContain('<SizeBox');
    expect(render).toContain('onSubmit={(text) => submit(i, text)}');
    // 🔴 阴性对照：这一排上**不许再有任何 `onChange`**（= 每敲一个字就写一次模型 / 记一步撤销）
    expect(render).not.toContain('onChange');
  });
});

describe('🔴 那一句说明（`sizeUnitHint`）三个语言包里都得在', () => {
  it('面板读的是这个键', () => {
    expect(panelRaw).toContain("t('icanvas.props.table.sizeUnitHint'");
  });

  it('zh-CN（客户端）· zh-CN / en-US（API seed）三处都有、且都不是空串', () => {
    const paths = [
      '../i18n/zh-CN.json',
      '../../../api/src/i18n/seed/locales/zh-CN.json',
      '../../../api/src/i18n/seed/locales/en-US.json',
    ];
    for (const p of paths) {
      const json = JSON.parse(read(p)) as { icanvas: { props: { table: Record<string, string> } } };
      const v = json.icanvas.props.table.sizeUnitHint;
      expect(typeof v, p).toBe('string');
      expect(v.length, p).toBeGreaterThan(10);
    }
  });
});
