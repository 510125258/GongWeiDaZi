/** 形状那一族的**目录与几何**（第一百二十八轮）。
 *
 *  这一份钉的是那条口径：**一份数字，三处用**（画布 / 磁贴图标 / Word 出口）。
 *  前两处共用 `shapeSvgBody` 吐出来的那段 SVG，第三处**不可能**共用渲染代码
 *  （那是 Python 拼 OOXML）—— 所以共用的是**参数**：变体名 / 预置名 / 调节值 / 箭头两端。
 *  于是这里钉两类东西：
 *   · **参数本身**：`shapePresetOf` / `shapeAdjOf` / `shapeArrowsOf` 的取值与缺省；
 *   · **参数与图形是同一个数**：`adj` 换算回去必须等于路径里那段圆弧的半径、星形的顶点数
 *     必须等于角数 × 2 —— 两边各算各的（一边写 `a:avLst`、一边画 `<path>`）时，
 *     唯一能防走样的就是这条。
 *
 *  ⚠️ 判据里几个数**写死**是故意的（半径 30、邻边 16 个顶点…）：这些数一旦跟着实现走，
 *  这一份就退化成「把实现抄一遍」。
 */
import { describe, expect, it } from 'vitest';
import {
  SHAPE_DEFS,
  SHAPE_GROUPS,
  SHAPE_GROUP_CN,
  shapeAdjOf,
  shapeArrowsOf,
  shapeDefOf,
  shapeDefsIn,
  shapeLineStyleOf,
  shapePlanBoxOf,
  shapePresetOf,
  shapeRadiusOf,
  shapeSvgBody,
  shapeTailAdjOf,
  shapeTailLenOf,
  shapeTailOf,
  starPointsOf,
} from './i-canvas-shape';
import type { ICanvasShapeVariant } from './i-canvas-model';

/** 名单**写死**是故意的（与 `i-canvas-kind-profile.spec.ts` 里那份藏起来的名单同一条契约）：
 *  `Record<ICanvasShapeVariant, true>` 这一句在**编译期**就要求模型那 24 个一个不少
 *  （少一个当场报缺键），运行期那半再钉「目录里不许有模型不认的」（多一个就是画不出来）。 */
const ALL_VARIANTS: Record<ICanvasShapeVariant, true> = {
  line: true,
  lineArrow: true,
  lineDouble: true,
  elbow: true,
  rect: true,
  round: true,
  ellipse: true,
  triangle: true,
  rtTriangle: true,
  diamond: true,
  parallelogram: true,
  trapezoid: true,
  hexagon: true,
  star: true,
  rightArrow: true,
  leftArrow: true,
  upArrow: true,
  downArrow: true,
  leftRightArrow: true,
  wedgeRectCallout: true,
  wedgeEllipseCallout: true,
  flowChartProcess: true,
  flowChartDecision: true,
  flowChartData: true,
};

describe('形状目录', () => {
  it('24 种、五小类，一种不重（重了就是同一格在元素库里出两遍）', () => {
    expect(SHAPE_DEFS).toHaveLength(24);
    expect(SHAPE_GROUPS).toEqual(['line', 'basic', 'arrow', 'callout', 'flow']);
    const names = SHAPE_DEFS.map((d) => d.variant);
    expect(new Set(names).size).toBe(24);
    // 目录与模型那份名单**必须是同一批**：模型少一个（存不进）或多一个（画不出来）都是坏
    expect([...names].sort()).toEqual(Object.keys(ALL_VARIANTS).sort());
    // 每小类都非空，且五类加起来正好是全部
    expect(SHAPE_GROUPS.map((g) => shapeDefsIn(g).length).reduce((a, b) => a + b, 0)).toBe(24);
    for (const g of SHAPE_GROUPS) expect(shapeDefsIn(g).length, g).toBeGreaterThan(0);
    // 五小类各自摊出来的是目录里那一小类（元素库里五个组标题与它一一对应）
    expect(SHAPE_GROUPS.map((g) => shapeDefsIn(g).length)).toEqual([4, 10, 5, 2, 3]);
  });

  it('每种的缺省尺寸与中文名都在（磁贴插出来那一下靠它）', () => {
    for (const d of SHAPE_DEFS) {
      expect(d.size.w, d.variant).toBeGreaterThan(0);
      expect(d.size.h, d.variant).toBeGreaterThan(0);
      expect(d.cn, d.variant).toBeTruthy();
      expect(SHAPE_GROUP_CN[d.group], d.variant).toBeTruthy();
    }
    expect(SHAPE_GROUP_CN.line).toBe('线条');
  });

  it('认不出的变体按矩形（老文件里万一有个别的写法，画成框总比什么都不画强）', () => {
    expect(shapeDefOf('note').variant).toBe('rect');
    expect(shapeDefOf(undefined).variant).toBe('rect');
    expect(shapeDefOf('ellipse').variant).toBe('ellipse');
  });
});

/** 变体 → 预置名，**逐字写死**（不从 `SHAPE_DEFS` 读，见下面那条的注释）。
 *  四处例外（`round` / 线条族三种 / `star` / `flowChartData`）都在这张表里看得见。 */
const PRESET_OF: Record<ICanvasShapeVariant, string> = {
  line: 'line',
  lineArrow: 'line',
  lineDouble: 'line',
  elbow: 'bentConnector3',
  rect: 'rect',
  round: 'roundRect',
  ellipse: 'ellipse',
  triangle: 'triangle',
  rtTriangle: 'rtTriangle',
  diamond: 'diamond',
  parallelogram: 'parallelogram',
  trapezoid: 'trapezoid',
  hexagon: 'hexagon',
  star: 'star6',
  rightArrow: 'rightArrow',
  leftArrow: 'leftArrow',
  upArrow: 'upArrow',
  downArrow: 'downArrow',
  leftRightArrow: 'leftRightArrow',
  wedgeRectCallout: 'wedgeRectCallout',
  wedgeEllipseCallout: 'wedgeEllipseCallout',
  flowChartProcess: 'flowChartProcess',
  flowChartDecision: 'flowChartDecision',
  flowChartData: 'flowChartInputOutput',
};

/** 🔴 **`ST_ShapeType` 里真有的那些名字** —— 这一张是**问 Word 要来的**，不是查文档抄的：
 *  2026-10-13 建一个空文档、按 `msoShapeType` 各摆一件（`Shapes.AddShape`）、存成 `.docx`、
 *  读回每一件的 `a:prstGeom@prst`，23 件一件不差。**它必须手写**：`prst` 写错一个字的后果
 *  是 Word **整份文档打不开**（枚举类型，见下面那条），而这种错在画布与 WPS 上都看不出来
 *  （WPS 会悄悄退回矩形）—— 唯一能提前挡住的就是「名字必须在这张表里」。
 *  ⚠️ 以后加形状：先问 Word 要名字（或查 `ST_ShapeType`），再加进这一张。 */
const OOXML_PRESETS = [
  'rect', 'roundRect', 'ellipse', 'triangle', 'rtTriangle', 'diamond', 'parallelogram',
  'trapezoid', 'hexagon', 'star4', 'star5', 'star6', 'star8',
  'rightArrow', 'leftArrow', 'upArrow', 'downArrow', 'leftRightArrow',
  'wedgeRectCallout', 'wedgeEllipseCallout',
  'flowChartProcess', 'flowChartDecision', 'flowChartInputOutput', 'bentConnector3', 'line',
];

describe('预置名（写给 Word 的 `a:prstGeom@prst`）', () => {
  it('🔴 吐出来的名字必须是**纯字母数字**：Python 那边要把它剔一遍再写进属性值', () => {
    // 这一条是**跨语言**的钉子：`canvas_docx.py` 那句 `re.sub(r"[^A-Za-z0-9]", "", preset)`
    // 真剔掉了东西的话，Word 拿到的名字与画布画的就不是同一种形状了 —— 而两边都不报错。
    // 所以这里直接钉「剔一遍等于没剔」。
    for (const d of SHAPE_DEFS) {
      const name = shapePresetOf({ variant: d.variant, points: 6 });
      expect(name, d.variant).toMatch(/^[A-Za-z][A-Za-z0-9]*$/);
    }
  });

  it('四处例外之外，变体名与预置名逐字相同', () => {
    // 例外一：`round` → `roundRect`（变体名短、面板上那一格叫「圆角半径」比「调节值」好懂）
    expect(shapePresetOf({ variant: 'round' })).toBe('roundRect');
    // 例外二：线条族三种变体共用一个 `line`（DrawingML 只有这一个「线段」预置）
    for (const v of ['line', 'lineArrow', 'lineDouble'] as const) expect(shapePresetOf({ variant: v }), v).toBe('line');
    // 例外三：星形按角数拼（`star7` 在 OOXML 里压根不存在）
    expect(shapePresetOf({ variant: 'star' })).toBe('star5');
    expect(shapePresetOf({ variant: 'star', points: 4 })).toBe('star4');
    expect(shapePresetOf({ variant: 'star', points: 8 })).toBe('star8');
    // 例外四：`flowChartData` → `flowChartInputOutput`（**Word 里没有前者这个名字** —— 见
    // `PRESET_OF` 上面那段：写错的后果是整份文档打不开，不是画错）
    expect(shapePresetOf({ variant: 'flowChartData' })).toBe('flowChartInputOutput');
    // 其余 20 种：目录里那份就是答案
    for (const d of SHAPE_DEFS) {
      if (d.variant === 'star' || d.variant === 'flowChartData') continue;
      expect(shapePresetOf({ variant: d.variant }), d.variant).toBe(d.preset);
    }
  });

  it('🔴 24 个变体各自的预置名**逐字**对（名单写死，不从目录读）', () => {
    // 上面那条比的是「`shapePresetOf` 算出来的」与「目录里那一格」—— 两处一起改就一起绿。
    // 这一条把 24 个名字**逐字写死**：目录那份是「画布怎么画」的输入，这一份是「Word 认不认」
    // 的输入，两处**必须分开维护**（合在一起就没有第二双眼睛了）。
    for (const [v, want] of Object.entries(PRESET_OF) as [keyof typeof PRESET_OF, string][]) {
      expect(shapePresetOf({ variant: v, points: 6 }), v).toBe(want);
    }
  });

  it('🔴 吐出来的名字**必须在 `ST_ShapeType` 里**：不认得的名字会让 Word 整份文档打不开', () => {
    // 这一条是 2026-10-13 真机验收的产物，也是**唯一**能挡住这一类错的那道闸：
    // `a:prstGeom@prst` 是**枚举类型**，一个不在集合里的值（当年的 `flowChartData`）让
    // Word 判整份 XML 不合法 —— 症状是「这个 docx 打不开」，**不是**「形状画成方框」；
    // 而 WPS 宽一些、会把它悄悄退回矩形，所以光拿 WPS 看是看不出来的。
    for (const d of SHAPE_DEFS) {
      const name = shapePresetOf({ variant: d.variant, points: 6 });
      expect(OOXML_PRESETS, `${d.variant} -> ${name}`).toContain(name);
    }
  });

  it('角数只认 4/5/6/8，别的写法一律 5', () => {
    for (const n of [4, 5, 6, 8]) expect(starPointsOf({ points: n })).toBe(n);
    // ⚠️ 5.4 那种「数得出来但不是那四档」的也回 5：`Math.round` 之后拼出 `star5`，
    //    而**不能**原样拼进预置名（`star5.4` 是个不存在的形状）
    for (const n of [0, 3, 7, 9, 5.4, NaN, undefined]) {
      expect(starPointsOf({ points: n as number }), String(n)).toBe(5);
    }
  });
});

describe('线型与箭头（Word 那边落成 a:prstDash / a:ln@cmpd / a:headEnd|a:tailEnd）', () => {
  it('老写法 `dashed` 只在这一个地方被认（老文件回读）', () => {
    expect(shapeLineStyleOf({ dashed: true })).toBe('dash');
    expect(shapeLineStyleOf({ dashed: false })).toBe('solid');
    expect(shapeLineStyleOf({})).toBe('solid');
    // 显式的 `lineStyle` 优先：模型里两位同时存在时（老文件 + 新面板改过）听新的
    expect(shapeLineStyleOf({ lineStyle: 'dot', dashed: true })).toBe('dot');
  });

  it('缺省：`lineArrow` 只末端、`lineDouble` 两端、其余不带', () => {
    expect(shapeArrowsOf({ variant: 'lineArrow' })).toEqual({ head: false, tailEnd: true });
    expect(shapeArrowsOf({ variant: 'lineDouble' })).toEqual({ head: true, tailEnd: true });
    expect(shapeArrowsOf({ variant: 'line' })).toEqual({ head: false, tailEnd: false });
    expect(shapeArrowsOf({ variant: 'elbow' })).toEqual({ head: false, tailEnd: false });
  });

  it('🔴 显式关掉的那一端**不许自己弹回来**（`lineDouble` 的起点就是那一格）', () => {
    // 判据写成「`v ?? 缺省`」时这一条会红：`false ?? true` 是 `false`，但
    // 「`v || 缺省`」就是 `true` —— 面板上点一下关，屏幕上看它原样亮着，且不报错。
    expect(shapeArrowsOf({ variant: 'lineDouble', head: false })).toEqual({ head: false, tailEnd: true });
    expect(shapeArrowsOf({ variant: 'lineArrow', tailEnd: false })).toEqual({ head: false, tailEnd: false });
    // 反方向：非线条族带了这两个布尔也**一个都不画**（有没有箭头由目录说了算）
    expect(shapeArrowsOf({ variant: 'rect', head: true, tailEnd: true })).toEqual({ head: false, tailEnd: false });
  });
});

describe('调节值（`a:avLst` 与画布上那条路径是同一个数）', () => {
  it('圆角：`adj = 半径% × 1000`，值域 0–50（越界夹住、缺省 17 ≈ Word 的 16667）', () => {
    expect(shapeRadiusOf({})).toBe(17);
    expect(shapeRadiusOf({ radius: 25 })).toBe(25);
    expect(shapeRadiusOf({ radius: 80 })).toBe(50);
    expect(shapeRadiusOf({ radius: -3 })).toBe(0);
    // 圆角矩形才有这一位；别的形状给了也**不进 avLst**（写进去 Word 也不认）
    expect(shapeAdjOf({ variant: 'round' })).toEqual({ adj: 17000 });
    expect(shapeAdjOf({ variant: 'round', radius: 25 })).toEqual({ adj: 25000 });
    expect(shapeAdjOf({ variant: 'rect', radius: 25 })).toEqual({});
  });

  it('🔴 调节值与画布那段圆弧**对得上**：半径 25% × 短边 120 = 30 px', () => {
    const d = shapeSvgBody({ variant: 'round', w: 240, h: 120, radius: 25 }, { color: '#333', fill: 'none', weight: 1, lineStyle: 'solid' });
    expect(d).toContain('A30 30 0 0 1 240 30');
    // 同一个 25% 在 Word 那边就是 `fmla="val 25000"`（同一个数，两种刻度）
    expect(shapeAdjOf({ variant: 'round', radius: 25 })).toEqual({ adj: 25000 });
    // 缺省那 17% ⇒ 短边 120 × 0.17 = 20.4 px
    expect(shapeSvgBody({ variant: 'round', w: 240, h: 120 }, { color: '#333', fill: 'none', weight: 1, lineStyle: 'solid' })).toContain('A20.4 20.4');
  });

  it('标注尾巴：八方位 → `adj1`/`adj2`（50000 = 框心，超出去就是伸到框外）', () => {
    expect(shapeTailOf({})).toBe('bl');
    expect(shapeTailLenOf({})).toBe(150);
    expect(shapeTailLenOf({ tailLen: 400 })).toBe(300);
    // 缺省 `bl` + 150% ⇒ 左下角外侧（两个方向各 1.5 个半框）
    expect(shapeTailAdjOf({})).toEqual({ adj1: -25000, adj2: 125000 });
    expect(shapeTailAdjOf({ tail: 'br' })).toEqual({ adj1: 125000, adj2: 125000 });
    expect(shapeTailAdjOf({ tail: 't', tailLen: 100 })).toEqual({ adj1: 50000, adj2: 0 });
    expect(shapeAdjOf({ variant: 'wedgeRectCallout', tail: 'br', tailLen: 100 })).toEqual({ adj1: 100000, adj2: 100000 });
    expect(shapeAdjOf({ variant: 'rect' })).toEqual({});
  });
});

describe('图形本身（`shapeSvgBody`）', () => {
  const base = { color: '#333333', fill: 'none', weight: 1, lineStyle: 'solid' } as const;

  it('线宽**一笔不差**等于模型里那个数（`preserveAspectRatio="none"` + 像素 viewBox）', () => {
    expect(shapeSvgBody({ variant: 'rect', w: 240, h: 120 }, { ...base, weight: 3 })).toContain('stroke-width="3"');
  });

  it('线条族**不填充**（`strokeOnly`：面板上压根没有那一格，老数据里给了也不画）', () => {
    const line = shapeSvgBody({ variant: 'line', w: 240, h: 20 }, { ...base, fill: '#ff0000' });
    expect(line).not.toContain('fill="#ff0000"');
  });

  it('🔴 直的那三条画的是**框的水平中线**，不是框的对角线（用户口径：「都是斜着的」）', () => {
    for (const v of ['line', 'lineArrow', 'lineDouble'] as const) {
      const d = shapeSvgBody({ variant: v, w: 240, h: 20 }, base);
      expect(d, v).toContain('M0 10H240'); // h/2 = 10：两头都在中线上
      expect(d, v).not.toContain('L240 20'); // 阴性对照：对角线一个字都不许有
    }
    // 高度变了，线仍在中线上（框高只是抓手那一圈，不是「斜多少」）
    expect(shapeSvgBody({ variant: 'lineArrow', w: 240, h: 60 }, base)).toContain('M0 30H240');
    // ⚠️ `elbow` **不在这条里**：它自己就是折的，框高是它的形状
    expect(shapeSvgBody({ variant: 'elbow', w: 200, h: 140 }, base)).toContain('V140');
  });

  it('星形的顶点数 = 角数 × 2（内半径那一跳就是「星」这个字）', () => {
    for (const n of [4, 5, 6, 8]) {
      const d = shapeSvgBody({ variant: 'star', w: 160, h: 160, points: n }, base);
      expect((d.match(/L/g) ?? []).length, String(n)).toBe(n * 2 - 1);
    }
  });

  it('「无」线型：有填充就只剩一块色块，没填充就什么都不画', () => {
    const filled = shapeSvgBody({ variant: 'rect', w: 240, h: 120 }, { ...base, lineStyle: 'none', fill: '#e8f0fe' });
    expect(filled).toBe('<g><path d="M0 0H240V120H0Z" fill="#e8f0fe"/></g>');
    // 空形状：一个字节都不吐（与 `drawsNothing` 那条口径同一个意思 —— 屏幕上没有的东西不该占版面）
    expect(shapeSvgBody({ variant: 'rect', w: 240, h: 120 }, { ...base, lineStyle: 'none' })).toBe('');
  });

  it('双线是「粗线 + 一道背景色的细线」，缝的颜色跟着填充走（没填充就是纸白）', () => {
    const dbl = shapeSvgBody({ variant: 'rect', w: 240, h: 120 }, { ...base, lineStyle: 'double', weight: 2 });
    expect(dbl).toContain('stroke-width="5.2"');
    expect(dbl).toContain('stroke="#ffffff"');
    expect(shapeSvgBody({ variant: 'rect', w: 240, h: 120 }, { ...base, lineStyle: 'double', fill: '#e8f0fe' })).toContain('stroke="#e8f0fe"');
  });

  it('箭头：实心三角落在端点上，一端的画一个、两端的画两个', () => {
    const one = shapeSvgBody({ variant: 'lineArrow', w: 240, h: 20 }, { ...base, tailEnd: true, arrowLen: 12 });
    expect((one.match(/fill="#333333"/g) ?? []).length).toBe(1);
    const two = shapeSvgBody({ variant: 'lineDouble', w: 240, h: 20 }, { ...base, head: true, tailEnd: true, arrowLen: 12 });
    expect((two.match(/fill="#333333"/g) ?? []).length).toBe(2);
    // 非线条族一个都不画（目录说了算）
    expect(shapeSvgBody({ variant: 'rect', w: 240, h: 120 }, { ...base, tailEnd: true })).not.toContain('fill="#333333"');
  });

  it('🔴 两端那两支箭头**都朝外、都落在框里**（起点那支不许退到框外 —— 用户口径 2026-10-13：「双箭头不正确」）', () => {
    const two = shapeSvgBody({ variant: 'lineDouble', w: 240, h: 20 }, { ...base, head: true, tailEnd: true, arrowLen: 12 });
    // 起点：顶点在 (0,10)、身子朝 **+x** 退进线内（三角落在 [0,12]，一个负号都不许有）
    expect(two).toContain('d="M0 10L12 4.96L12 15.04Z"');
    // 终点：顶点在 (240,10)、身子朝 -x 退进线内
    expect(two).toContain('d="M240 10L228 15.04L228 4.96Z"');
    // 阴性对照：整段几何里没有任何负坐标（`L-` / `M-`）—— 越出框就是这么现形的
    expect(shapeSvgBody({ variant: 'lineDouble', w: 240, h: 20 }, { ...base, head: true, tailEnd: true, arrowLen: 12 })).not.toMatch(/[ML]-\d/);
  });

  it('不透明度挂在图形那一层（框里的字不掉 —— 字是另一层）', () => {
    expect(shapeSvgBody({ variant: 'rect', w: 240, h: 120 }, { ...base, opacity: 0.5 })).toContain('opacity="0.5"');
    expect(shapeSvgBody({ variant: 'rect', w: 240, h: 120 }, { ...base, opacity: 1 })).not.toContain('opacity=');
  });
});

describe('出口那个框（`shapePlanBoxOf`）', () => {
  it('🔴 直的那三条出口时**压平**：框心一个像素不挪（画布是横线，Word 的 `line` 预置画的是框的对角线）', () => {
    for (const v of ['line', 'lineArrow', 'lineDouble'] as const) {
      const box = shapePlanBoxOf({ variant: v, x: 100, y: 200, w: 240, h: 20 });
      expect(box, v).toEqual({ x: 100, y: 209, w: 240, h: 2 });
      // 判据：**框心**与画布那个框的框心逐值相同（2 px 高 ⇒ 中心 210 = 200 + 20/2）
      expect(box.y + box.h / 2, v).toBe(210);
    }
  });

  it('其余各档**一个数都不改**（21 档的计划逐字节不变），`elbow` 尤其不许被压平', () => {
    const flat = new Set(['line', 'lineArrow', 'lineDouble']);
    const others = SHAPE_DEFS.filter((d) => !flat.has(d.variant));
    expect(others.length).toBe(21); // 24 − 3：名单一旦变动这里当场红
    for (const d of others) {
      expect(shapePlanBoxOf({ variant: d.variant, x: 100, y: 200, w: 240, h: 120 }), d.variant).toEqual({ x: 100, y: 200, w: 240, h: 120 });
    }
    // `elbow` 是折线：框高是它的**形状**，压平了折线就没了（上面那一圈已经覆盖它，这里明写一句）
    expect(shapePlanBoxOf({ variant: 'elbow', x: 100, y: 200, w: 200, h: 140 })).toEqual({ x: 100, y: 200, w: 200, h: 140 });
  });
});
