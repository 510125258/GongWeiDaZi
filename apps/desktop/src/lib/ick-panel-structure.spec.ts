/** **右栏那几张卡的分层**（第一百一十六轮，2026-10-13）—— 用户口径原话：
 *
 *  > 右侧面板优化：位置与尺寸分成两个卡片；把适应内容和撑满剩余和固定位置，旋转都放在一起，
 *  > 不要隐藏按钮，不能使用的改成不可用状态就行；文本专用的书写方向和连通放到编辑态里面去。
 *  > 外面只保留公共配置
 *
 *
 *  🔴 **第一百一十九轮又动了一处**（用户口径：「固定位置改成摆放，做成一个和图片一样的开关：
 *  任意位置/随文档流」）：这一位从一颗开/关换成两档 `Segmented`（口径见下面那一组），
 *  写口也顺势从「写 `false`」改成「删键」。
 *
 *  这一族坏起来全都**不报错**（只是东西跑到了别处 / 少了入口）：
 *   · 两个数留在同一张卡里 ⇒ 用户报的那件事原样还在（改「摆哪儿」的时候满眼是「多大」）；
 *   · 「摆放」还靠 `m.setup.flow ? … : null` **整卡隐藏** ⇒ 没开自动纵排的文件里
 *     这一位**永远找不着**（第一百一十六轮口径：「不能使用的改成不可用状态就行」）；
 *   · 换了两档却把老那颗开/关留着（或者只换了字没换控件）⇒ 同一件事两个入口 / 读起来还是
 *     「开了一半」（第一百一十九轮）；
 *   · 「恢复比例」留在公共卡里 ⇒ 每一型都多出一颗按下去只会说「量不出原图尺寸」的钮；
 *   · 书写方向 / 连通 两头都画（搬了但没删旧的）⇒ 同一件事两个入口，改一处另一处不动。
 *
 *  ⚠️ 同 `ick-manual-size.spec.ts` / `ick-text-writing.spec.ts` 那两条纪律：
 *  端点**一律取语法结构**、说话前**先把注释剔掉**（这一族的散文正好在讲这些事，不剔就是自己给自己作证）。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** 剥掉块注释与行注释：只用来判「代码里还有没有这一句」。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

const sections = strip(read('../components/ICanvasEditSections.tsx'));

/** **选中态那个组件**：这个文件的最后一个 `export function`，切到文件尾。 */
const props = (() => {
  const at = sections.indexOf('export function CanvasPropsSection');
  return at < 0 ? '' : sections.slice(at);
})();

/** 一张卡的身：从卡头那个键切到**这一张卡**的收口（`</FormBlock>`）。 */
const cardAt = (key: string, from = props) => {
  const at = from.indexOf(key);
  return at < 0 ? '' : from.slice(at, from.indexOf('</FormBlock>', at));
};

/** 「位置」卡与「尺寸」卡 —— 两张分开的卡（本轮的正题）。 */
const posCard = cardAt("t('icanvas.props.pos'");
const sizeCard = cardAt("t('icanvas.props.size'");

/** **本型自己的那一张卡**：从 `HAS_OWN_PROPS` 那道闸起到文件尾。 */
const kindCard = (() => {
  const at = props.indexOf('{HAS_OWN_PROPS.has(el.kind) ? (');
  return at < 0 ? '' : props.slice(at);
})();

describe('切片端点都取到了（落空的话下面全是假绿）', () => {
  it('四段都落在**代码**上，而且没有把整份文件吞进来', () => {
    expect(props).toContain('export function CanvasPropsSection');
    expect(posCard).toContain("t('icanvas.props.pos'");
    expect(sizeCard).toContain("t('icanvas.props.size'");
    expect(kindCard).toContain('{HAS_OWN_PROPS.has(el.kind) ? (');
    expect(posCard.length).toBeGreaterThan(80);
    // 切的是**这一张卡**：不许一路吞到「层级」/「连通」那些卡里去
    expect(posCard).not.toContain("t('icanvas.props.size'");
    expect(sizeCard).not.toContain("t('icanvas.props.layer'");
    expect(kindCard).not.toContain('export function ICanvasTextBlocks');
    // 🔴 反面：`indexOf` 落空给 `-1` ⇒ `slice(at, -1)` 会吞掉整个文件尾（那种假绿比红还坏）
    expect(cardAt('t(\'icanvas.props.pos\'.repeat.')).toBe('');
  });
});

describe('🔴 「位置」与「尺寸」分成两张卡（用户口径：「位置与尺寸分成两个卡片」）', () => {
  it('四个数各归各的卡：X / Y 在「位置」、W / H 在「尺寸」', () => {
    expect(posCard).toContain("(['x', 'y'] as const).map(sizeCell)");
    // ⚠️ W / H 那一行同日改过长相（见下面那一组）：它现在**不是** `.map(sizeCell)`，
    //    而是 `.map((k) => (<FormRow …>{sizeBox(k)}…` —— X / Y 那边的 `sizeCell` 也顺势
    //    收窄成只认 `'x' | 'y'`（两格都只有一颗数字框）。
    expect(sizeCard).toContain("(['w', 'h'] as const).map((k) => (");
    expect(sizeCard).toContain('{sizeBox(k)}');
    // 阴性对照：四个数**不许**还留在同一张卡里
    expect(posCard).not.toContain("(['w', 'h'] as const)");
    expect(sizeCard).not.toContain("(['x', 'y'] as const)");
  });

  it('顺序：位置在前、尺寸在后（改「摆哪儿」的时候先读到它）', () => {
    expect(props.indexOf("t('icanvas.props.pos'")).toBeLessThan(props.indexOf("t('icanvas.props.size'"));
    expect(posCard.length).toBeGreaterThan(0);
  });
});

describe('🔴 「尺寸」卡里那四样**放在一起**（适应内容 / 撑满剩余 / 固定位置 / 旋转）', () => {
  it('两颗自动尺寸钮与「旋转」都在这一张卡里', () => {
    expect(sizeCard).toContain('AUTO_MODES');
    expect(sizeCard).toContain("t('icanvas.props.angle'");
    // 阴性对照：「位置」卡里一件都不许有（那一张只管 X / Y 两个数）
    expect(posCard).not.toContain("t('icanvas.props.angle'");
    expect(posCard).not.toContain('AUTO_MODES');
  });

  it('🔴 「摆放」从「纵排」卡搬进来，且**画出来**（不是整卡隐藏）', () => {
    expect(sizeCard).toContain("t('icanvas.flow.pin'");
    // 🔴 口径（第一百一十六轮）：「不要隐藏按钮，不能使用的改成不可用状态就行」
    //    —— 用不了时**灰着**并把理由挂出来（`disabled` 的控件吃不到鼠标事件，
    //    所以话挂在包着它的那个 `span` 上，`FormSwitch` / 这里那颗 `Tooltip` 同一条）。
    expect(sizeCard).toContain('disabled={!m.setup.flow}');
    expect(sizeCard).toContain("title={!m.setup.flow ? t('icanvas.flow.pinNoFlow'");
    // 阴性对照：老那一道「没开自动纵排 ⇒ 整张卡不画」的闸不许罩着这一位
    expect(sizeCard).not.toContain('m.setup.flow ? (');
  });

  it('🔴 「固定位置」改成「摆放」、长相是**两档**（第一百一十九轮：「任意位置/随文档流」）', () => {
    /** **那一行**：从卡头那个键切到这一行的收口 `</FormRow>`。 */
    const at = sizeCard.indexOf("t('icanvas.flow.pin'");
    const row = at < 0 ? '' : sizeCard.slice(at, sizeCard.indexOf('</FormRow>', at));
    // 🔴 反面：`indexOf` 落空给 `-1` ⇒ `slice(at, -1)` 会吞掉整个文件尾（那种假绿比红还坏）
    expect(row.length).toBeGreaterThan(200);
    expect(row).not.toContain("t('icanvas.props.layer'");
    // 两档、两颗都带字 —— 这一位本来就是两档（不排队 / 排队），不是「开 / 关」
    expect(row).toContain('<Segmented');
    expect(row).toContain("{ value: 'abs', label: t('icanvas.flow.placeAbs'");
    expect(row).toContain("{ value: 'flow', label: t('icanvas.flow.placeFlow'");
    // 独占一行 ⇒ 拉满整宽（同「页眉排布」那颗）
    expect(row).toContain('block');
    // 读数还是 `pinned` 那一位：**模型一个字没改**（`true` ⇒ 任意位置）
    expect(row).toContain("value={el.pinned ? 'abs' : 'flow'}");
    // 🔴 写口：任意位置 ⇒ `pinned: true`；随文档流 ⇒ **删键**（`undefined`，与隔壁
    //    「页眉排布」写 `span` 那条同一条 —— 老那颗开关写的是 `false`，白留一个键）
    expect(row).toContain("patch({ pinned: v === 'abs' ? true : undefined }");
    // 阴性对照：老那一颗开/关不许留下（同一件事两个入口）
    expect(row).not.toContain('<FormSwitch');
    expect(row).not.toContain('checked={!!el.pinned}');
  });

  it('「纵排」那张卡只剩「跨栏」，而且**不许摊出一张空卡**', () => {
    const flowCard = cardAt("t('icanvas.flow.card'");
    expect(flowCard).toContain("t('icanvas.props.spanning'");
    expect(flowCard).not.toContain("t('icanvas.flow.pin'");
    // 只剩一颗开关 ⇒ 闸要把 `flow` 与「真的分栏」一起收进来（空卡片是用户明说不要的）
    expect(props).toContain('{m.setup.flow && Number(m.setup.cols ?? 1) > 1 ? (');
  });
});

describe('🔴 「尺寸」卡里 W / H 那一行：数与两颗自动档钮**同一行**、标题是「宽度 / 高度」', () => {
  /** **那一行**：从 `.map((k) => (` 切到这一行的收口 `</FormRow>`。 */
  const row = (() => {
    const at = sizeCard.indexOf("(['w', 'h'] as const).map((k) => (");
    return at < 0 ? '' : sizeCard.slice(at, sizeCard.indexOf('</FormRow>', at));
  })();

  it('切到了那一行（落空的话下面全是假绿）', () => {
    expect(row.length).toBeGreaterThan(200);
    // ⚠️ 2026-10-14 起这里多了一道**按轴过滤**（「两端撑满」只画在宽度那一行），
    //    所以锚点从 `AUTO_MODES.map` 换成带 filter 的那一句。
    expect(row).toContain('AUTO_MODES.filter');
    // 🔴 反面：`indexOf` 落空给 `-1` ⇒ `slice(at, -1)` 会吞掉整个文件尾
    expect(row).not.toContain('HAS_OWN_PROPS');
  });

  it('🔴 「两端撑满」**两轴都画**（2026-10-16 口径改了）（`axes: [\'w\']`）', () => {
    // 用户口径 2026-10-14：「尺寸配置中再加一个两端撑满，这个任意位置和随文档流都可以使用」。
    // ⚠️ 2026-10-14 那一版只给宽轴，理由是「纵排里 `y` 由流给，两端不是这一件能定的」——
    //    2026-10-16 用户明确要它：「尺寸中高度也添加两端撑满」＋「宽高撑满都是可用空间，一定要统一」，
    //    落法是「流给的那一端不动、另一端撑到可用区」（钉住件两轴都由自己定）。
    // ⚠️ 那张表住在**这个文件的模块层**（`props` 只从 `CanvasPropsSection` 切到文件尾）⇒ 表本身
    //    要问 `sections`（整份），渲染那一段才在 `row` 里。
    expect(sections).toContain("mode: 'span'");
    expect(sections).not.toContain("axes: ['w']"); // 两轴都画 ⇒ 不再按轴分家
    expect(row).toContain('AUTO_MODES.filter((mo) => !mo.axes || mo.axes.includes(k))');
  });

  it('🔴 标注是**「宽度 / 高度」**、走 `FormRow` 那一套（用户口径：「W/H 改成宽度和高度作为标题和其它项目一样布局」）', () => {
    expect(row).toContain("label={k === 'w' ? t('icanvas.props.width'");
    expect(row).toContain("t('icanvas.props.height'");
    // ⚠️ 老那一个 12px 宽的字母挂件（`W` / `H`）**不许**长回来 —— 标题已经说了是哪一轴
    expect(row).not.toContain('{k.toUpperCase()}');
    // 老那一行是 `RowWide`（**没有**标注那一位）⇒ 标题根本没地方写
    expect(row).not.toContain('<RowWide key={k}>');
  });

  it('🔴 那个数与两颗钮**同属一行**（用户口径：「把 w h 的数值设置与适应和撑满放在同一行」）', () => {
    expect(row).toContain('{sizeBox(k)}');
    // 顺序：先是数、再是那几颗钮（读起来就是「宽度：300 或 适应内容 / 撑满剩余 / 两端撑满」）
    expect(row.indexOf('{sizeBox(k)}')).toBeLessThan(row.indexOf('AUTO_MODES.filter'));
    // 🔴 **两颗钮不吃 `FILL`**：一行 213px 里三件平分只剩 55px 给字（「适应内容」四个字约 70px）
    //    ⇒ 那颗框吃剩余、两颗钮按自身宽度。判据：这一段里一个 `FILL` 都不该有（框自己那层
    //    在 `sizeBox` 里，不在这一段）。
    expect(strip(row)).not.toContain('style={FILL}');
    expect(row).toContain('<Button');
  });

  it('🔴 那个框自己那一格：套一层 `FILL` 的盒子、带 `WIDE`（`sizeBox`）', () => {
    expect(props).toContain("const sizeBox = (k: 'w' | 'h') => (");
    const at = props.indexOf("const sizeBox = (k: 'w' | 'h') => (");
    const body = props.slice(at, props.indexOf('\n  );', at));
    expect(body.length).toBeGreaterThan(200);
    expect(body).toContain('<div key={k} style={FILL}>');
    expect(body).toContain('style={WIDE}');
    // X / Y 那边顺势收窄：那两格只有一颗数字框（W / H 才认百分号）
    expect(props).toContain("const sizeCell = (k: 'x' | 'y') => (");
    expect(props).not.toContain("const sizeCell = (k: 'x' | 'y' | 'w' | 'h') => (");
  });

  it('🔴 「W / H 填 50% 按可用区算…」那句提示删了（用户口径原话），但盒子上的 `title` 留着', () => {
    expect(sections).not.toContain('sizePctHint');
    expect(sizeCard).not.toContain('<Typography.Text');
    // ⚠️ 语法得有地方说：划过才出的那句（`title`）留着 —— 删的是**站在那儿的一行灰字**
    expect(props).toContain("t('icanvas.props.sizeHint'");
  });

  it('🔴 文案键 `width` / `height` 进了三个语言包、`sizePctHint` 从三个语言包里删干净', () => {
    const packs = [
      read('../i18n/zh-CN.json'),
      read('../../../api/src/i18n/seed/locales/zh-CN.json'),
      read('../../../api/src/i18n/seed/locales/en-US.json'),
    ];
    for (const s of packs) {
      expect(s).toContain('"width":');
      expect(s).toContain('"height":');
      expect(s).not.toContain('"sizePctHint"');
    }
  });
});

describe('🔴 「恢复比例」住图片自己那张卡（外面只保留公共配置）', () => {
  it('它在**本型卡**里，不在「尺寸」卡里', () => {
    expect(kindCard).toContain("el.kind === 'image' ? (");
    expect(kindCard).toContain("t('icanvas.props.ratio'");
    expect(sizeCard).not.toContain("t('icanvas.props.ratio'");
    expect(posCard).not.toContain("t('icanvas.props.ratio'");
  });

  it('图片这一型进了 `HAS_OWN_PROPS`（不进的话那张卡根本不出现 —— 一个错都不报）', () => {
    expect(props).toContain("'image',");
    expect(props).toContain('{HAS_OWN_PROPS.has(el.kind) ? (');
  });
});

describe('🔴 文本专用的两样搬进了编辑态：外面（尺寸卡）一件都不留', () => {
  it('「书写方向」不在公共卡里了（它住 `ICanvasTextBlocks` 的「排版」块）', () => {
    expect(sizeCard).not.toContain("t('icanvas.props.writingMode'");
    expect(props).not.toContain("t('icanvas.props.writingMode'");
  });

  it('「连通」不在公共卡里了（它住 `ICanvasTextBlocks`）', () => {
    expect(props).not.toContain("t('icanvas.props.link'");
    expect(sections).toContain("t('icanvas.props.link'");
    // 🔴 两头都画（搬了没删旧的）⇒ 同一件事两个入口，改一处另一处不动
    expect(sections.split("t('icanvas.props.link'").length - 1).toBe(1);
  });
});

describe('🔴 三个语言包都有新键（缺一个 ⇒ 那一边回落到 defaultValue，屏幕上不报错）', () => {
  const locales = {
    '客户端': read('../i18n/zh-CN.json'),
    'api seed zh': read('../../../api/src/i18n/seed/locales/zh-CN.json'),
    'api seed en': read('../../../api/src/i18n/seed/locales/en-US.json'),
  };
  // ⚠️ 2026-10-14：这里原来钉的是 `fillNoPinned`（「钉住的件没有剩余」那句提示）——
  //    口径反转之后那句**没有读者了**，键已删；换上本轮新加的 `spanBoth`（「两端撑满」那颗钮）。
  const KEYS = ['"pos":', '"size":', '"spanBoth":'];

  for (const [name, json] of Object.entries(locales)) {
    it(`${name}：位置 / 尺寸 / 钉住那句`, () => {
      const props = json.slice(json.indexOf('"icanvas"'));
      for (const k of KEYS) expect(props, `${name} 缺 ${k}`).toContain(k);
      expect(json).toContain('"pinNoFlow":');
      // 🔴 第一百一十九轮那两档（「任意位置」/「随文档流」）：缺一个 ⇒ 那一边的
      //    那颗字回落到 `defaultValue`，屏幕上不报错（正是这一族最容易漏的那个）
      expect(json, `${name} 缺 placeAbs`).toContain('"placeAbs":');
      expect(json, `${name} 缺 placeFlow`).toContain('"placeFlow":');
    });
  }
});
