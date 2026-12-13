/** **标了「固定位置」的件：「适应内容」与「撑满剩余」都要** —— 用户口径两轮：
 *
 *  > 2026-10-13 第一百一十五轮：固定位置要支持适应内容，**不要支持撑满**
 *  > 2026-10-14（本轮）：**撑满剩余也要支持任意位置**        ← **反转**上面那半句
 *
 *  两半各自都**坏得很安静**：
 *   · 少了「适应内容」那一半（从前就是 `if (!inFlow(el)) return el`）：那颗钮**亮着点不动** ——
 *     而钉住的件恰恰是最想要它的一档（钉在角上的一段注，字多了得把框收高；它不在流里，
 *     没有别人替它算）。屏幕上「按了没反应」，控制台一个错都不报。
 *   · 少了「撑满剩余」那一半：症状同上（亮着点不动）。第一百一十五轮当时的理由是「『剩余』是
 *     流算出来的概念」——**那条理由站不住**：撑满量的是「从这个位置到**下一个挡路者**之间
 *     那块地方」，`fillSpanOf` 只吃绝对矩形，与谁在排队无关 ⇒ 钉住的件一样有那块地方。
 *
 *  行为那一半（两条重排路径各自量出来的宽高、正负对照）钉在 `i-canvas-flow.spec.ts`；
 *  这一份补的是**引擎那两个分岔的源头**与**右栏写入口** —— 「纯函数全对、而分岔走错了」
 *  这种组合两边都不报错，只在真机上表现为「亮着不动 / 一按就跳」。
 *
 *  ⚠️ 同 `ick-manual-size.spec.ts` / `ick-table-size-box.spec.ts` 那两条纪律：
 *  端点**一律取语法结构**（落空会切片成空串 ⇒ 下面一起假绿）、说话前**先把注释剔掉**
 *  （这一族的散文正好在讲这两件事，不剔就是自己给自己作证）。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** 剥掉块注释与行注释：只用来判「代码里还有没有这一句」。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

const flowRaw = read('./i-canvas-flow.ts');
const flow = strip(flowRaw);
const sectionsRaw = read('../components/ICanvasEditSections.tsx');
const sections = strip(sectionsRaw);

/** ① **不在流里那一趟**（`autoSizeOutsideFlow`）：从函数头切到下一个顶层函数头。 */
const outside = (() => {
  const at = flow.indexOf('function autoSizeOutsideFlow(');
  const end = flow.indexOf('\nfunction ', at + 10);
  return at < 0 || end < 0 ? '' : flow.slice(at, end);
})();

/** ② **流里那一趟**（`reflowOnce`）：同上切法（它后面那一段顶层函数都是别的活，不影响判据）。 */
const reflow = (() => {
  const at = flow.indexOf('function reflowOnce(');
  const end = flow.indexOf('\nfunction ', at + 10);
  return at < 0 || end < 0 ? '' : flow.slice(at, end);
})();

/** ③ **右栏「位置与尺寸」卡**：从组件入口起到文件末尾（它是这个文件最后一个 `export function`）。 */
const props = (() => {
  const at = sections.indexOf('export function CanvasPropsSection');
  return at < 0 ? '' : sections.slice(at);
})();

describe('切片端点都取到了（落空的话下面全是假绿）', () => {
  it('三段都落在**代码**上，而且没有把整份文件吞进来', () => {
    expect(outside).toContain('function autoSizeOutsideFlow(');
    expect(reflow).toContain('function reflowOnce(');
    expect(props).toContain('export function CanvasPropsSection');
    expect(outside.length).toBeGreaterThan(600);
    expect(reflow.length).toBeGreaterThan(2000);
    expect(props.length).toBeGreaterThan(5000);
    // 🔴 反面：`indexOf` 落空给 `-1` ⇒ `slice(at, -1)` 会**吞掉整个文件尾**（那种假绿比红还坏）
    expect(outside).not.toContain('function reflowOnce(');
    expect(reflow).not.toContain('function tailSpotOn(');
    expect(props).not.toContain('export function ICanvasTextBlocks');
  });
});

describe('🔴 引擎·不在流里那一趟：钉住的件**照样量**，但**不许撑满**', () => {
  it('门口那一句放行的判据是「在流里 **或** 钉住」（从前只认「在流里」）', () => {
    expect(outside).toContain('const pin = !!el.pinned;');
    expect(outside).toContain('if (!inFlow(el) && !pin) return el;');
  });

  it('🔴 阴性对照：老那一句 `if (!inFlow(el)) return el;` **不许**长回来', () => {
    // 它长回来的症状正是这一轮要治的那个「适应内容那颗钮亮着点不动」。
    expect(outside).not.toContain('if (!inFlow(el)) return el;');
  });

  it('🔴 `fill` 那一支**也走钉住的件**（用户口径 2026-10-14：「撑满剩余也要支持任意位置」）', () => {
    // 反转第一百一十五轮那半句。算法本身只吃绝对矩形（`fillSpanOf`）+ 这一页别的件 + 版心边界
    // ⇒ 与「谁在排队」无关，所以两支合成了一个助手。
    expect(outside).toContain('const fill = fillBoxOf(model, next);');
  });

  it('🔴 阴性对照：那道 `!pin` 闸**不许**长回来（长回来 ⇒ 钉住的件点「撑满剩余」亮着不动）', () => {
    expect(outside).not.toContain('!pin && (');
  });
});

describe('🔴 引擎·流里那一趟：钉住的件也进 hug 那一趟，但**不按栏宽折行**', () => {
  it('门口那一句放行的判据是「在流里 **或** 钉住」（覆盖件与画不出的件照旧不动）', () => {
    expect(reflow).toContain("if (el.kind === 'table' || (!inFlow(el) && !el.pinned)) return el;");
  });

  it('🔴 量的时候**拿它自己的 `w` 当宽**（钉住的件不在栏里，栏宽折行会量出一个它用不上的高）', () => {
    // ⚠️ 2026-10-14 起这一支多了一步：**「两端撑满」先按可用区把 `x`/`w` 定下来**（那一档要的正是
    //    「贴住可用区两端」），定完宽再量高 ⇒ 交出去的是 `base.w`：开着「两端撑满」时是新宽，
    //    没开时**仍是它自己的 `w`** —— 后面这一半才是本条判据要守的东西。
    expect(reflow).toContain('return autoSizedEl(base, base.w);');
    // 那一步必须是**按档位**的（`spanBoxOf` 只喂给 `'span'`），不许对所有钉住的件都套一遍
    expect(reflow).toContain("const at = autoModeOf(el.autoW) === 'span' ? spanBoxOf(model, el) : null;");
  });

  it('🔴 阴性对照：老那一句 `|| !inFlow(el)) return el;` **不许**长回来（钉住的件被整个挡在门外）', () => {
    expect(reflow).not.toContain("if (el.kind === 'table' || !inFlow(el)) return el;");
  });

  it('🔴 阴性对照：钉住那一支**不许**改用栏宽那个 `w0`（那就又回到「按栏折行」了）', () => {
    expect(reflow).not.toContain('if (el.pinned) return autoSizedEl(el, w0)');
    expect(reflow).not.toContain('if (el.pinned) return autoSizedEl(el, g.contentW)');
    // 🔴 也不许退化成「钉住的件一律按可用区量」——只有开着「两端撑满」那一档才贴可用区
    expect(reflow).not.toContain('if (el.pinned) return autoSizedEl({ ...el, ...spanBoxOf');
  });
});

describe('🔴 右栏「尺寸」卡：钉住时那两颗自动档钮**都亮着**（口径 2026-10-14 反转）', () => {
  it('🔴 `off` 只认「适应内容量不出来」，**钉住不再是理由**（那道 `pinnedFill` 闸撤了）', () => {
    // 第一百一十五轮写的是 `… : pinnedFill`（钉住 ⇒ 「撑满剩余」灰着）；2026-10-14 用户口径
    // 「撑满剩余也要支持任意位置」之后，钉住不再等于「不能用」。
    expect(props).toContain("const off = mo.mode === 'content' && (!axes[k] || isVertical);");
    // 阴性对照：那道闸**不许**长回来
    expect(props).not.toContain('pinnedFill');
    expect(props).not.toContain("if (mo.mode === 'fill' && el.pinned) return null;");
  });

  it('🔴 写口那道闸也撤了（钉住 + 撑满剩余现在能写进模型）', () => {
    expect(props).not.toContain("if (mode === 'fill' && el.pinned) return;");
  });

  it('🔴 阴性对照：「适应内容」那颗钮**照旧亮着**（`off` 只认「量不出来」，钉住不在其中）', () => {
    // 这一条是第一一五轮的正题：钉住的文字件量得出内容尺寸 ⇒ `off` 为假 ⇒ 钮亮着、点得动。
    // ⚠️ 判据里多出来的 `isVertical` 是**另一件事**（第一百一十五轮的竖排，
    //    见 `ick-text-writing.spec.ts`）—— 它跟「钉住」一点关系都没有，别把两者混成一档。
    expect(props).not.toContain('!axes[k] || el.pinned');
    expect(props).not.toContain('!axes[k] || isVertical || el.pinned');
  });

  it('🔴 灰着那颗的 `title` 分三档：竖排 / **钉住** / 其余 —— 钉住时不许再说「只能用撑满剩余」', () => {
    // 钉住时那颗「撑满剩余」**灰着点不动** ⇒ 老那句话（`fitNoSize`）会**指着一颗用不了的钮**。
    const at = props.indexOf('title={');
    const slice = at < 0 ? '' : props.slice(at, props.indexOf('onClick=', at));
    expect(slice.length).toBeGreaterThan(200);
    expect(slice).toContain("t('icanvas.props.fitNoSizeVertical'");
    expect(slice).toContain("t('icanvas.props.fitNoSizePinned'");
    expect(slice).toContain("t('icanvas.props.fitNoSize'");
    // 三档的先后：竖排最靠前（它说的是「内容尺寸量不出来」这件事本身）、钉住在中、其余兜底。
    // ⚠️ 判据带引号收口（`fitNoSize'`）—— 不带的话前缀会把 `fitNoSizeVertical` 也算进来。
    const v = slice.indexOf("t('icanvas.props.fitNoSizeVertical'");
    const p = slice.indexOf("t('icanvas.props.fitNoSizePinned'");
    const rest = slice.indexOf("t('icanvas.props.fitNoSize'");
    expect(v).toBeGreaterThan(-1);
    expect(v).toBeLessThan(p);
    expect(p).toBeLessThan(rest);
  });

  it('🔴 阴性对照：老那一句「只能用撑满剩余」**不许**升成钉住那一档的文案', () => {
    const at = props.indexOf("t('icanvas.props.fitNoSizePinned'");
    expect(at).toBeGreaterThan(0);
    const line = props.slice(at, props.indexOf('\n', at));
    expect(line).not.toContain('只能用');
    expect(line).toContain('这一型量不出内容尺寸');
  });
});
