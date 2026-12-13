/** 模型 ⇄ HTML 的钉子。这一层错了的症状是**「改了没保存上」或「打开是空的」**，
 *  而两边都不报错。
 *
 *  最值钱的一条是**往返**：模型 → HTML → 模型，逐字段相等。
 *  它一红就说明「存下去的东西和读回来的不是一个」——那正是最难查的一类。
 */

import { describe, expect, it } from 'vitest';
import { inFlow } from './i-canvas-flow';
import { MODEL_ISLAND_ID, byZ, elementHtml, modelDocHtml, normalizeCanvasHtml, pageNumText, readModel, renderModel } from './i-canvas-html';
import { addEl, blankModel, newElement, setPages, setSetup } from './i-canvas-doc';
import { TABLE_DEFAULT_PAD, cellContentOffset, mergeRect, tableBoxes } from './i-canvas-table';
import {
  I_CANVAS_EL_KINDS,
  type ICanvasCell,
  type ICanvasDocModel,
  type ICanvasEl,
  type ICanvasFlowAlign,
  type ICanvasTableEl,
  type ICanvasTextEl,
} from './i-canvas-model';

/** **一张 2026-10-10 那一版的老表**：一条线都没有（存量 `.ick` 就长这样）—— fixture 专用。
 *
 *  ⚠️ `newElement('table')` 自 2026-10-11 起**自带「网格」边框**（新插的表像 Word 的缺省表），
 *  而这一份 spec 里绝大多数判据说的都是**没有线的表**（骨架不吐字节、格子层阴性对照、
 *  格内件绝对定位……）。要线的用例自己会写 `border`（见 `grid2` 那个参数）。
 *  🔴 删的是**那个键**（不是写 `border: undefined`：那会留一个真键，仓库口径是「清除用删空字段」）。 */
function bareTable(el: ICanvasEl): ICanvasTableEl {
  const t = el as ICanvasTableEl;
  delete t.border;
  return t;
}

/** 一份「各种元素都有」的模型 —— 往返、渲染、迁移都用它当样本 */
function fullModel(): ICanvasDocModel {
  let m = blankModel({ paper: 'A4', orientation: 'portrait', margin: 56 });
  m = setPages(m, 2);
  m = addEl(m, newElement('text', 0, 100, 120, { text: '一、填空题（$x^2$）', tier: 'subhead' } as never));
  m = addEl(m, newElement('formula', 0, 300, 200, { tex: '\\frac{a}{b}' } as never));
  m = addEl(m, newElement('fill', 0, 400, 260));
  m = addEl(m, bareTable(newElement('table', 0, 100, 320, { html: '<table><tr><td>甲</td></tr></table>' } as never)));
  m = addEl(m, newElement('image', 0, 100, 400, { src: 'data:image/png;base64,AA' } as never));
  m = addEl(m, newElement('choice', 0, 100, 500));
  m = addEl(m, newElement('rule', 0, 100, 560, { w: 400, h: 2 } as never));
  m = addEl(m, newElement('binding', 1, 20, 60, { h: 600 } as never));
  // 后来加的那三种也要在样本里 —— 少一种，上面那条「种类一个不丢」就会红（那是它的用处）
  m = addEl(m, newElement('shape', 0, 100, 620, { text: '注意' } as never));
  // 2026-10-08 补的三种：涂卡区、格线（田字格）、三角形 ——
  // 少一种，下面那条「种类一个不丢」就会红（那正是它的用处）
  m = addEl(m, newElement('bubbles', 0, 100, 660, {} as never));
  m = addEl(m, newElement('grid', 0, 100, 700, { cols: 4, rows: 3 } as never));
  m = addEl(m, newElement('shape', 0, 100, 800, { variant: 'triangle' } as never));
  m = addEl(m, newElement('pagenum', 1, 300, 1000, {} as never));
  m = addEl(m, newElement('watermark', 1, 100, 400, { text: '内部资料' } as never));
  // 表格（独一格、带一件子元素 —— 从前的「容器」就是迁成这个形状）
  // 少一种，下面那条「种类一个不丢」就会红（那是它的用处）
  m = addEl(
    m,
    bareTable(
      newElement('table', 0, 100, 700, {
        w: 400,
        h: 120,
        cols: 1,
        grid: [[{ children: [newElement('text', 0, 0, 0, { w: 380, h: 28, text: '题干' } as never)] }]],
      } as never),
    ),
  );
  return m;
}

describe('正向：模型 → HTML', () => {
  it('页几何从 setup 算出来（A4 竖 = 794×1123）', () => {
    const pages = renderModel(fullModel());
    expect(pages).toHaveLength(2);
    expect([pages[0].width, pages[0].height]).toEqual([794, 1123]);
  });

  it('元素只落在自己那一页上', () => {
    const pages = renderModel(fullModel());
    expect(pages[0].html).toContain('一、填空题');
    expect(pages[1].html).toContain('密'); // 装订栏在第 2 页
  });

  it('落盘的文档带**模型岛**，而且预览读的那半份 HTML 照旧在', () => {
    const html = modelDocHtml('试卷', fullModel());
    expect(html).toContain(`id="${MODEL_ISLAND_ID}"`);
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('gongweidazi-canvas'); // 控制脚本（缩放/适配）也还在
    expect(html).toContain('position:absolute');
  });

  it('🔴 内容里出现 `</script>` 不许把文档切开（岛里的 `<` 一律转义）', () => {
    let m = blankModel();
    m = addEl(m, newElement('text', 0, 0, 0, { text: '坏东西 </script><b>x</b>' } as never));
    const html = modelDocHtml('t', m);
    expect(html.match(/<\/script>/gi)!.length).toBe(2); // 只有模型岛与控制脚本这两处收尾
    expect(readModel(html)!.elements[0]).toMatchObject({ text: '坏东西 </script><b>x</b>' });
  });

  it('画不出东西的元素不占位（空文字、没图的图片）——不留一个看不见的空框在小偷小摸地挡点击', () => {
    expect(elementHtml(newElement('text', 0, 0, 0))).toBe('');
    expect(elementHtml(newElement('image', 0, 0, 0))).toBe('');
  });

  it('🔴 「画不出东西」= **渲染不吐字节** 且 **排版不给它占地方**（一句话两处同源）', () => {
    // 从前这两件事各写各的：渲染那三条散在 `case` 里，排版（`inFlow`）一条都没有 ——
    // 于是「屏幕上没有的东西占着地方」：合并格里一个看不见的空文字框能把可见的字顶到
    // 中线以下（用户口径：「合并单元格的垂直对齐不正确」）。这条断言就是那道闸：
    // 两边**必须同时**成立 —— 谁单飞，就是同一个 bug 换个方向再犯一次。
    const invisible: ICanvasEl[] = [
      newElement('text', 0, 0, 0), // 空文字
      newElement('text', 0, 0, 0, { text: '   ' } as never), // 只有空白
      newElement('text', 0, 0, 0, { text: '<b></b>' } as never), // 有标签没字（`.trim()` 非空、屏幕上没有）
      newElement('image', 0, 0, 0), // 没图的图片
      newElement('choice', 0, 0, 0, { items: [] } as never), // 没选项的选项组
    ];
    for (const el of invisible) {
      expect(elementHtml(el), el.kind).toBe('');
      expect(inFlow(el), el.kind).toBe(false);
    }
    // 阴性对照：同类**有内容**的件两件事都得反过来（别把闸做成「一律不占位」）
    const visible: ICanvasEl[] = [
      newElement('text', 0, 0, 0, { text: '甲' } as never),
      newElement('text', 0, 0, 0, { text: '<b>x</b>' } as never),
      newElement('image', 0, 0, 0, { src: 'data:image/png;base64,AA' } as never),
      newElement('choice', 0, 0, 0, { items: [{ key: 'A', text: '甲' }] } as never),
      newElement('fill', 0, 0, 0), // 认不出的种类一律当**画得出**（`drawsNothing` 的 `default` 支）
    ];
    for (const el of visible) {
      expect(elementHtml(el), el.kind).not.toBe('');
      expect(inFlow(el), el.kind).toBe(true);
    }
    // 另两条**不参与纵排**的老路照旧（与画不画得出无关）：页面家具、固定位置
    expect(inFlow(newElement('rule', 0, 0, 0, { w: 400, h: 2 } as never))).toBe(false);
    expect(inFlow(newElement('text', 0, 0, 0, { text: '甲', pinned: true } as never))).toBe(false);
  });

  it('线条的横竖由 w/h 谁大决定（只有一个真相源）', () => {
    const wide = elementHtml(newElement('rule', 0, 0, 0, { w: 400, h: 2 } as never));
    const tall = elementHtml(newElement('rule', 0, 0, 0, { w: 2, h: 400 } as never));
    expect(wide).toContain('border-top');
    expect(tall).toContain('border-left');
  });

  it('选项组横排一列、竖排一行，括号跟着设置走', () => {
    const row = elementHtml(newElement('choice', 0, 0, 0));
    const col = elementHtml(newElement('choice', 0, 0, 0, { layout: 'column', bracket: 'square' } as never));
    expect(row).toContain('A. （）');
    expect(row).not.toContain('<div>A.');
    expect(col).toContain('<div>A. []</div>');
  });
});

describe('🔴 往返：模型 → HTML → 模型，逐字段相等', () => {
  it('每种元素都原样回来', () => {
    const m = fullModel();
    const back = readModel(modelDocHtml('试卷', m));
    expect(back).not.toBeNull();
    expect(back!.pages).toBe(m.pages);
    expect(back!.setup).toEqual(m.setup);
    expect(back!.elements).toEqual(m.elements);
  });

  it('元素的种类一个不丢（加一种新元素而忘了渲染，这条会红）', () => {
    const back = readModel(modelDocHtml('t', fullModel()))!;
    const kinds = new Set(back.elements.map((e) => e.kind));
    // 样本里八种都放了；表格与图片那两种也在
    // ⚠️ **`spacer`（占位件）是例外，而且是有意的**（2026-10-16）：它一个字节都不吐（与报表那边的
    //    `spacer` 同一条口径），所以当然读不回来 —— 那不是「忘了渲染」，那是它的语义。
    //    这一条其余各型一律不许漏：真漏了（渲染分支没写）这里仍然会红 ✓
    expect([...I_CANVAS_EL_KINDS].filter((k) => k !== 'spacer').every((k) => kinds.has(k))).toBe(true);
  });
});

describe('反向：读岛', () => {
  it('🔴 岛写坏了返回 null，不许把半个模型塞给编辑器', () => {
    const bad = `<script type="application/json" id="${MODEL_ISLAND_ID}">{ 这不是 json</script>`;
    expect(readModel(bad)).toBeNull();
    const wrongShape = `<script type="application/json" id="${MODEL_ISLAND_ID}">{"version":1,"pages":0,"elements":[]}</script>`;
    expect(readModel(wrongShape)).toBeNull();
  });

  it('🔴 今天已经转出来的那些 `.ick`（纯 HTML、没有岛）**读不出模型**', () => {
    // 用户口径：「无需考虑老试卷，到时候人工去删除」—— 所以不给它们写反推。
    // 界面按 null 走「这份文件没有可编辑的模型，请重新转换一次」，而不是猜着改人家版面。
    const old = '<!doctype html><html><body><div class="page" style="width:1819px;height:1287px"><div class="blk txt" style="position:absolute;left:1px;top:2px;width:3px;height:4px;font-size:14px">甲</div></div></body></html>';
    expect(readModel(old)).toBeNull();
    expect(readModel('<html><body>空</body></html>')).toBeNull();
    expect(readModel('')).toBeNull();
  });

  it('有岛时**只信岛**（DOM 长什么样都不影响）', () => {
    let m = setSetup(blankModel(), { paper: 'A3' });
    m = addEl(m, newElement('text', 0, 5, 5, { text: '甲' } as never));
    const back = readModel(modelDocHtml('t', m))!;
    expect(back.setup.paper).toBe('A3');
    expect(back.elements).toHaveLength(1);
  });
});
describe('元素 HTML 上那几条「看得见才认得出」的规矩', () => {
  it('🔴 每件都带 data-el-id 与 tabindex —— 图和表格块也要能被点中（文字块靠 contenteditable）', () => {
    const els = [
      newElement('text', 0, 0, 0, { text: '甲' } as never),
      bareTable(newElement('table', 0, 0, 0, { html: '<table><tr><td>乙</td></tr></table>' } as never)),
      newElement('image', 0, 0, 0, { src: 'data:image/png;base64,AA' } as never),
    ];
    for (const el of els) {
      const html = elementHtml(el);
      // 少一个 data-el-id 的症状：**第一次能选中，之后再拖就没反应了**（编辑态按它认元素）
      expect(html, el.kind).toContain(`data-el-id="${el.id}"`);
      expect(html, el.kind).toContain('tabindex="0"');
    }
  });

  it('文字块带 txt 类（接口给的换行靠 `white-space:pre-line` 断行）+ 档位字号', () => {
    const t = elementHtml(newElement('text', 0, 0, 0, { text: '第一行\n第二行', tier: 'title' } as never));
    expect(t).toContain('class="cel blk txt"');
    expect(t).toContain('font-size:21px');
  });

  it('🔴 正在就地改字的那一件：**它自己那一份的字不画**（编辑层压在同一格上，两处都画就是双影）', () => {
    // 用户口径 2026-10-12 第八十五轮「选中的位置与尺寸，双击进入编辑还有一个位置与尺寸，这两个数据
    // 应该是共享的」那一笔的收尾：编辑框改成**透明**（就是元素框）之后，底下那件自己的旧字会原样
    // 透出来（真机实测：打一个字母，新旧两份字并排在框里）。只隐藏**字** —— 框、data-el-id、
    // 命中区都还在原地；底图 / 压在下层的件照样透出来。
    const el = newElement('text', 0, 10, 20, { text: '下面那一件' } as never);
    const plain = elementHtml(el, { page: 0, pages: 1 });
    const hiding = elementHtml(el, { page: 0, pages: 1, hideTextOf: el.id });
    // 没进编辑态：**一个字节都不多**（那几道逐字节比对的闸指着这一条）
    expect(plain).not.toContain('visibility');
    expect(hiding).toContain('visibility:hidden;');
    // 除这一句之外 HTML 逐字节相同（框 / data-el-id / 命中区都在）
    expect(hiding.replace('visibility:hidden;', '')).toBe(plain);
    // 阴性对照①：`color:transparent` 压不住富文本里**自带颜色**的 span（那是另一条路，别换过去）
    expect(hiding).not.toContain('color:transparent');
    // 阴性对照②：id 不是它的就不隐藏
    expect(elementHtml(el, { page: 0, pages: 1, hideTextOf: 'someone-else' })).toBe(plain);
    // 格子里的件走**同一个 ctx**（`tableLayoutHtml` 把它传进去）—— 编辑格里的字也压得住
    const kid = newElement('text', 0, 0, 0, { text: '格子里的字' } as never);
    const tb = {
      ...bareTable(newElement('table', 0, 0, 0, { w: 200, h: 80 } as never)),
      cols: 1,
      grid: [[{ children: [kid] } as ICanvasCell]],
    } as ICanvasTableEl;
    expect(elementHtml(tb, { page: 0, pages: 1, hideTextOf: kid.id })).toContain('visibility:hidden;');
    expect(elementHtml(tb, { page: 0, pages: 1 })).not.toContain('visibility:hidden;');
  })

  it('🔴 结尾那个回车要**画得出来**（补一个 `<br>`）；被切出来的前一截（`tailCut`）不补', () => {
    // `pre-line` 下块尾的换行不产生行盒：`甲\n` 与 `甲` 屏幕上都是一行（真机量过 21px）
    const tail = (seed: Record<string, unknown>) => elementHtml(newElement('text', 0, 0, 0, { text: '甲\n', ...seed } as never));
    expect(tail({})).toContain('甲\n<br>'); // 用户按的 ⇒ 留一行空白
    expect(tail({ tailCut: true })).not.toContain('<br>'); // 切点 ⇒ 不留（一行都不浪费）
    // 阴性对照：结尾没有换行的件，一个字节都不多（老模型的逐字节边界就在这）
    expect(elementHtml(newElement('text', 0, 0, 0, { text: '甲' } as never))).not.toContain('<br>');
  });

  it('居中/右对齐落到元素自己的内联样式上', () => {
    expect(elementHtml(newElement('text', 0, 0, 0, { text: '甲', align: 'center' } as never))).toContain('text-align:center');
  });
});
describe('装订栏：竖排字 + 密封线 + 剪刀位', () => {
  const binding = (seed: Record<string, unknown>) => elementHtml(newElement('binding', 0, 20, 60, { h: 600, ...seed } as never));

  it('默认三样都带（新插的那个就是试卷惯例那一条）', () => {
    const html = binding({});
    expect(html).toContain('密 封 线 内 不 要 答 题');
    expect(html).toContain('writing-mode:vertical-rl');
    expect(html).toContain('border-right:1px dashed');
    expect(html.match(/✂/g)).toHaveLength(2); // 两端各一个
  });

  it('关掉密封线就只剩字与剪刀（剪刀**不跟着线一起消失**）', () => {
    const html = binding({ dashed: false });
    expect(html).not.toContain('border-right');
    expect(html.match(/✂/g)).toHaveLength(2);
  });

  it('关掉剪刀位就只剩线', () => {
    const html = binding({ scissors: false });
    expect(html).not.toContain('✂');
    expect(html).toContain('border-right:1px dashed');
  });

  it('🔴 剪刀**留在框内**（`top:0/bottom:0` 且 `right:0`）—— 挪到框外会被 .blk 的 overflow:hidden 裁掉', () => {
    const html = binding({});
    expect(html).toContain('position:absolute;top:0;right:0');
    expect(html).toContain('position:absolute;bottom:0;right:0');
    expect(html).not.toMatch(/top:-/);
  });

  it('🔴 剪刀自己声明横向书写（`writing-mode` 是继承属性，不写就跟着竖排）', () => {
    expect(binding({})).toContain('writing-mode:horizontal-tb');
  });
});
describe('新加的三种：形状 / 页码 / 水印', () => {
  it('形状：文字在 SVG **之外**那一层（字号 / 字色 / 居中都跟着走）', () => {
    const html = elementHtml(
      newElement('shape', 0, 10, 20, { variant: 'round', text: '注意', textSize: 18, textColor: '#c00000', textAlign: 'left' } as never),
    );
    expect(html).toContain('注意');
    expect(html).toContain('font-size:18px');
    expect(html).toContain('color:#c00000');
    expect(html).toContain('justify-content:flex-start'); // 左对齐（缺省是居中）
    // 🔴 线条族**一个字的文字层都不吐**（线里写不了字，Word 那边也一样）
    const line = elementHtml(newElement('shape', 0, 0, 0, { variant: 'line', text: '注意' } as never));
    expect(line).not.toContain('注意');
  });

  it('形状：几何全落成一条 `<path d>`（不再是 border-radius / 边框）', () => {
    const round = elementHtml(newElement('shape', 0, 0, 0, { variant: 'round', w: 240, h: 120 } as never));
    // 圆角半径**落在 d 里那几个弧上**：缺省 17% × 短边 120 = 20.4px（与 Word 的 adj 同源）
    expect(round).toContain('A20.4 20.4');
    expect(round).toContain('preserveAspectRatio="none"'); // 1:1 的描边（viewBox 就是像素盒）
    expect(round).not.toContain('border-radius');
    // 直角矩形：四个直角、一条曲线都没有
    const rect = elementHtml(newElement('shape', 0, 0, 0, { variant: 'rect', w: 240, h: 120 } as never));
    expect(rect).toContain('d="M0 0H240V120H0Z"');
    // 椭圆：两条弧（不是 border-radius:50%）
    expect(elementHtml(newElement('shape', 0, 0, 0, { variant: 'ellipse' } as never))).toMatch(/d="[^"]*A[^"]*A[^"]*"/);
    // 半径改成 0 ⇒ 那一圈弧整个消失（面板上那个数真的落在几何上）
    const sharp = elementHtml(newElement('shape', 0, 0, 0, { variant: 'round', w: 240, h: 120, radius: 0 } as never));
    expect(sharp).not.toContain('A20.4 20.4');
    // 🔴 直的那三条落在**框的水平中线**上（用户口径「直线，箭头，双向箭头 都是斜着的」；
    //    画布这一条路径与元素库磁贴那份是**同一个函数**吐的）
    const line = elementHtml(newElement('shape', 0, 0, 0, { variant: 'lineArrow', w: 240, h: 20 } as never));
    expect(line).toContain('d="M0 10H240"');
    expect(line).not.toContain('L240 20');
  });

  it('形状：箭头是**画出来的实心三角**（顶点落在线头上，与 Word 的 `headEnd/tailEnd` 同源）', () => {
    const one = elementHtml(newElement('shape', 0, 0, 0, { variant: 'lineArrow', w: 240, h: 20 } as never));
    // 末端一个箭头（缺省只末端）＋ 线体本身
    expect(one.match(/fill="#333333"/g) ?? []).toHaveLength(1);
    expect(one).toContain('fill="none" stroke="#333333"');
    const two = elementHtml(newElement('shape', 0, 0, 0, { variant: 'lineDouble', w: 240, h: 20 } as never));
    expect(two.match(/fill="#333333"/g) ?? []).toHaveLength(2); // 双向 = 两端各一个
  });

  it('🔴 页码用**当页的上下文**（页号不进模型 —— 存了就页一动全错）', () => {
    const el = newElement('pagenum', 1, 0, 0, { format: 'n-of-m' } as never);
    const here = elementHtml(el, { page: 1, pages: 5 });
    expect(here).toContain('第 2 页 / 共 5 页'); // page 从 0 起 ⇒ 第 2 页
    expect(elementHtml(el, { page: 0, pages: 5 })).toContain('第 1 页 / 共 5 页');
  });

  it('页码三种写法', () => {
    expect(pageNumText('n', 2, 9)).toBe('3');
    expect(pageNumText('dash', 2, 9)).toBe('- 3 -');
    expect(pageNumText('n-of-m', 2, 9)).toBe('第 3 页 / 共 9 页');
  });

  it('水印：斜排 + 半透明 + 不挡操作（pointer-events:none）', () => {
    const html = elementHtml(newElement('watermark', 0, 0, 0, { text: '内部资料', angle: -30, opacity: 0.12 } as never));
    expect(html).toContain('rotate(-30deg)');
    expect(html).toContain('opacity:0.12');
    expect(html).toContain('pointer-events:none');
  });

  it('🔴 落盘的文档里，第 2 页的页码写的是「第 2 页」（`renderModel` 把上下文带下去了）', () => {
    let m = blankModel({ paper: 'A4' });
    m = setPages(m, 3);
    m = addEl(m, newElement('pagenum', 1, 0, 0, { format: 'n-of-m' } as never));
    const pages = renderModel(m);
    expect(pages[1].html).toContain('第 2 页 / 共 3 页');
    expect(pages[0].html).not.toContain('第 2 页');
  });
});
describe('层级（z）：谁压在谁身上', () => {
  it('byZ 按 z 升序；同层保持插入顺序（稳定排序）', () => {
    const mk = (id: string, z?: number) => newElement('text', 0, 0, 0, { text: id, ...(z === undefined ? {} : { z }) } as never);
    const els = [mk('甲', 2), mk('乙'), mk('丙', 1), mk('丁')];
    expect(byZ(els).map((e) => (e as ICanvasTextEl).text)).toEqual(['乙', '丁', '丙', '甲']);
  });

  it('🔴 设过层级就落成 z-index —— 元素是绝对定位的，这是唯一说了算的地方', () => {
    expect(elementHtml(newElement('text', 0, 1, 2, { text: '甲', z: 3 } as never))).toContain('z-index:3');
  });

  it('没设过层级**一个 z-index 都不加**（凭空写 0 会把同层顺序钉死，多此一举）', () => {
    expect(elementHtml(newElement('text', 0, 1, 2, { text: '甲' } as never))).not.toContain('z-index');
  });

  it('落盘那份文档里也按层级排（画布、文档、导出件同一条）', () => {
    let m = blankModel({ paper: 'A4' });
    m = addEl(m, newElement('text', 0, 0, 0, { text: '上', z: 5 } as never));
    m = addEl(m, newElement('text', 0, 0, 0, { text: '下', z: 1 } as never));
    const html = renderModel(m)[0].html;
    expect(html.indexOf('z-index:1')).toBeLessThan(html.indexOf('z-index:5'));
  });
});

describe('落盘前的归一化：正文跟着岛走', () => {
  it('🔴 正文与岛对不上时，整份按岛重画一遍（结果 = 重新渲染一次）', () => {
    const m = fullModel();
    const good = modelDocHtml('数学卷.ick', m);
    // 造一份「岛是新的、正文是旧的」：把正文里那一段换成旧版（模拟模型只改了岛）
    const stale = good.replace('一、填空题（<math', '旧标题<math');
    expect(stale).not.toBe(good);
    expect(normalizeCanvasHtml('数学卷.ick', stale)).toBe(good);
  });

  it('正文里多出来的东西也一并按岛抹掉（岛是唯一真相，正文只是它的影子）', () => {
    const m = fullModel();
    const good = modelDocHtml('数学卷.ick', m);
    const dirty = good.replace('</body>', '<div class="cel blk txt" data-el-id="凭空冒出来的">野的</div></body>');
    expect(normalizeCanvasHtml('数学卷.ick', dirty)).toBe(good);
  });

  it('🔴 没有岛的老画布**一个字节都不动**（那种文件本来就不进编辑器，重画等于毁掉它）', () => {
    const old = '<!doctype html><html><body><div class="page" style="width:1819px;height:1287px"><div class="blk txt" style="position:absolute;left:1px;top:2px">甲</div></div></body></html>';
    expect(normalizeCanvasHtml('老卷.ick', old)).toBe(old);
  });

  it('岛写坏了也原样返回（读不回来就别动它，让界面去说「没有可编辑的模型」）', () => {
    const broken = `<html><body><script type="application/json" id="${MODEL_ISLAND_ID}">{ 这不是 json</script></body></html>`;
    expect(normalizeCanvasHtml('x.ick', broken)).toBe(broken);
  });

  it('幂等：已经是它写出来的那份，再归一化一次一字不改', () => {
    const good = modelDocHtml('数学卷.ick', fullModel());
    expect(normalizeCanvasHtml('数学卷.ick', good)).toBe(good);
  });
});

/** 一件（按它那个字认）在**表这一层**的坐标 —— 网格摊平之后，件自己的 `left/top` 就是它。
 *  ⚠️ 认「字」不认 id：`data-el-id` 是随机 id，写死进断言等于每次都得改。 */
const atOf = (t: ICanvasTableEl, s: string): { x: number; y: number } => {
  const m = new RegExp(`left:(-?\\d+)px;top:(-?\\d+)px;width:\\d+px;height:\\d+px;[^"]*">${s}</div>`).exec(elementHtml(t));
  expect(m, `没找到那件「${s}」`).toBeTruthy();
  return { x: Number(m![1]), y: Number(m![2]) };
};

/** **逐格的垂直对齐**（用户口径 2026-10-10「单元格要支持独立编辑水平和垂直对齐方式」）：
 *  渲染这一头只多做一件事 —— 把那一格里的件**整体往下挪**一个富余（`cellContentOffset`）。
 *  ⚠️ 网格摊平之后**没有「那层壳」了**：件自己那个 `left/top` 就带着富余（从前是套一层
 *  `position:absolute` 的壳），而**模型里那个数一个字节不动** —— 富余是渲染期的派生量，
 *  写进模型就是「行高每存一次涨一截」。
 *
 *  🔴 判据分两头：**缺省（顶）时一点也不挪**；设了中 / 底时件的 `top` 正好多出
 *  `cellContentOffset` 算出来的那个数。 */
describe('🔴 逐格垂直对齐：挪的是件自己的坐标', () => {
  /** 一行两格：左格内容高 100（行高由它撑起）、右格 20 ⇒ 富余全在右格。`v` 给右格。 */
  const rowOf2 = (v?: ICanvasFlowAlign): ICanvasTableEl =>
    ({
      ...bareTable(newElement('table', 0, 0, 0, { w: 400, h: 0 } as never)),
      cols: 2,
      grid: [
        [
          { children: [newElement('text', 0, 0, TABLE_DEFAULT_PAD, { w: 60, h: 100, text: '高' } as never)] } as ICanvasCell,
          {
            children: [newElement('text', 0, 0, TABLE_DEFAULT_PAD, { w: 60, h: 20, text: '矮' } as never)],
            ...(v ? { valign: v } : {}),
          } as ICanvasCell,
        ],
      ],
    }) as ICanvasTableEl;
  const rightOff = (t: ICanvasTableEl) => cellContentOffset(t, tableBoxes(t)[0][1]);

  it('缺省（顶）⇒ **一点也不挪**（老表的位置逐像素不变）', () => {
    const t = rowOf2();
    expect(rightOff(t)).toEqual({ x: 0, y: 0 });
    // 右格的内容区原点 = 列宽 200（内边距那一点已经在件自己的坐标里 —— 摆件的人加过了）
    expect(atOf(t, '矮')).toEqual({ x: 200, y: TABLE_DEFAULT_PAD });
  });

  it('中：件的 `top` 多出富余的一半（这里 40）；底：整个富余（80）', () => {
    const mid = rowOf2('center');
    expect(rightOff(mid).y).toBe(40); // (106 − 26) / 2 —— 行高 = 3+100+3，矮格只要 3+20+3
    expect(atOf(mid, '矮').y).toBe(TABLE_DEFAULT_PAD + 40);
    const low = rowOf2('end');
    expect(rightOff(low).y).toBe(80);
    expect(atOf(low, '矮').y).toBe(TABLE_DEFAULT_PAD + 80);
  });

  it('🔴 挪的只是**渲染出来**的那个位置：模型里件自己的 `y` 一个字不改', () => {
    expect(rowOf2('center').grid[0][1]!.children[0].y).toBe(TABLE_DEFAULT_PAD);
    expect(rowOf2('end').grid[0][1]!.children[0].y).toBe(TABLE_DEFAULT_PAD);
  });
});

/** 🔴 **网格在渲染里不存在**（用户口径 2026-10-10：「把表格改成布局，只显示虚线不需要实际线框，
 *  导出的元素使用绝对定位」）。
 *
 *  · **不吐骨架**：`<table>` / `<td>` / `<tr>` / `<colgroup>` / 格线 `<i>` 与 `border-*` 一个都没有
 *    —— 导出件里只有那些**被网格摆好的件**，各自绝对定位到纸面坐标（HTML/PDF/PNG/分享/预览/DOCX 一个样）；
 *  · **件的位置 = 表的原点 + 格内容区原点 + 垂直对齐富余 + 件自己的坐标**（`flatCellKidsOf` 那一份算术）；
 *  · **合并格的整跨只算一格**（`tableBoxes` 只给锚点）—— 摊平之后没有「格线要断开」那件事了。
 *
 *  ⚠️ 虚线尺子在**编辑档**那一侧（`ICanvasEditor` 的 `.ice-grid` 覆盖层），绝不能画在这里 ——
 *  这一处出口同时喂着画布、预览、分享与四个导出。所以第一条判据盯的就是「骨架一个字节都不吐」。 */
describe('🔴 网格在渲染里不存在：件绝对定位', () => {
  /** 2×2，每格一件 100 高的文字（`w=400` ⇒ 列宽各 200；行高 = 3+100+3 = 106）。 */
  const twoByTwo = (): ICanvasTableEl =>
    ({
      ...bareTable(newElement('table', 0, 0, 0, { w: 400, h: 0 } as never)),
      cols: 2,
      grid: [
        ['甲', '乙'],
        ['丙', '丁'],
      ].map((row) =>
        row.map(
          (s) =>
            ({
              children: [newElement('text', 0, 0, TABLE_DEFAULT_PAD, { w: 60, h: 100, text: s } as never)],
            }) as ICanvasCell,
        ),
      ),
    }) as ICanvasTableEl;

  it('🔴 骨架一个字节都不吐：`<table>` / `<td>` / `<tr>` / `<colgroup>` / 格线 `<i>`', () => {
    const h = elementHtml(twoByTwo());
    for (const tag of ['<table', '<td', '<tr', '<colgroup', '<i style', 'border-top', 'border-left']) {
      expect(h, `还吐了「${tag}」`).not.toContain(tag);
    }
  });

  it('🔴 编辑档那一层虚线尺子（`ice-grid`）不许漏进渲染出口', () => {
    // 这同一个 `elementHtml` 喂着画布、预览、分享与四个导出 —— 尺子漏出去的话，成品 PDF/PNG 上
    // 会多出一片虚线网格（编辑档的辅助线跑到成品里去了），而且不报错。
    const h = elementHtml(twoByTwo());
    expect(h).not.toContain('ice-grid');
    expect(h).not.toContain('#c8cfda'); // 那把尺子的线色
  });

  it('件按「表原点 + 格内容区原点 + 件自己的坐标」绝对定位（四角落）', () => {
    const t = twoByTwo();
    expect(atOf(t, '甲')).toEqual({ x: 0, y: TABLE_DEFAULT_PAD });
    expect(atOf(t, '乙')).toEqual({ x: 200, y: TABLE_DEFAULT_PAD });
    expect(atOf(t, '丙')).toEqual({ x: 0, y: 106 + TABLE_DEFAULT_PAD });
    expect(atOf(t, '丁')).toEqual({ x: 200, y: 106 + TABLE_DEFAULT_PAD });
  });

  it('嵌套：表里的表**逐层叠上去**（内表自己被挪到外格原点，内层那件再相对内表）', () => {
    const inner = {
      ...bareTable(newElement('table', 0, 10, 20, { w: 200, h: 100 } as never)),
      cols: 1,
      grid: [[{ children: [newElement('text', 0, 0, 0, { w: 60, h: 20, text: '内' } as never)] } as ICanvasCell]],
    } as ICanvasTableEl;
    const outer = {
      ...bareTable(newElement('table', 0, 0, 0, { w: 400, h: 200 } as never)),
      cols: 1,
      grid: [[{ children: [inner], pad: 0 } as ICanvasCell]],
    } as ICanvasTableEl;
    // ⚠️ 一层一层叠着定位（与页面上的件一样：绝对定位找的是**最近的定位祖先**）——
    //    所以 `atOf` 读到的只是「这件相对它爸爸」的那一对数，纸上位置要自己把外层加起来。
    //    内表这件被挪到了外格的原点上（它的坐标 10 / 20 是相对**外层那件**的）：
    expect(elementHtml(outer)).toContain('left:10px;top:20px;width:200px;height:100px');
    // 内层那件仍然相对内表 ⇒ 纸上位置 = 10 + 0 / 20 + 0
    expect(atOf(outer, '内')).toEqual({ x: 0, y: 0 });
  });

  it('🔴 合并格整跨只算一格：并进来那件按**合并后的格原点**落（不按它原来那一格）', () => {
    // 左列上下合并 ⇒ `mergeRect` 把那件重挂到合并格的内容区里（它的 `y` 变成 106 + 3），
    // 渲染时再按**合并格**那一个原点算 —— 落在 109，与合并前的位置逐像素相同。
    const t = mergeRect(twoByTwo(), 0, 0, 1, 0);
    expect(atOf(t, '甲')).toEqual({ x: 0, y: TABLE_DEFAULT_PAD });
    expect(atOf(t, '丙')).toEqual({ x: 0, y: 106 + TABLE_DEFAULT_PAD });
  });

  it('🔴 格子的「水平对齐」吐成件上的 `text-align` —— 件自己那个框**一格不动**', () => {
    // 用户口径 2026-10-11：「表格的水平对齐不生效」。根因是缺省那档「撑满」先把件自己的 `w`
    // 写满，用户再改成左/中/右时**拿一个已经铺满的框去靠边** —— 靠不动。现在铺满恒成立
    // （`PackFrame.fillAlways`）、`align` 只管**格里的字**：渲染期把 `cellAlignOf` 吐成
    // `text-align`，**模型里一个字节都不改**（写回去就是把用户的字偷偷挪走）。
    const aligned = (align: ICanvasCell['align']) => {
      const t = twoByTwo();
      return { ...t, grid: t.grid.map((row) => row.map((c) => ({ ...c, align }))) } as ICanvasTableEl;
    };
    // ⚠️ 没设过 ⇒ 一个字节都不多（存量 `.ick` 逐字节不变，`i-canvas-html.spec.ts` 那道老闸指着它）
    expect(elementHtml(aligned(undefined))).not.toContain('text-align');
    expect(elementHtml(aligned('start'))).toContain('text-align:left');
    expect(elementHtml(aligned('center'))).toContain('text-align:center');
    expect(elementHtml(aligned('end'))).toContain('text-align:right');
    // 🔴 四档的差别**只在**那一条 `text-align` 上：把它抹掉（`id` 每次新建都不同，一并抹），
    //    四个出口逐字节相同
    const strip = (h: string) => h.replace(/text-align:[a-z]+;?/g, '').replace(/data-el-id="[^"]*"/g, '');
    for (const a of ['start', 'center', 'end'] as const) {
      expect(strip(elementHtml(aligned(a))), a).toBe(strip(elementHtml(aligned(undefined))));
    }
  });

  it('🔴 「自由」格里**一个字都不吐**（第八十二轮：面板上灰了就得不生效）', () => {
    // 用户口径 2026-10-11 第八十二轮：「设置成自由后应该要**禁用对齐方式，不受对齐方式约束**」，
    // 追问定的是「置灰 ＋ **彻底不生效**」。自由档的件按自己的 `x` 摆，再叠一条 `text-align`
    // 就是**两套定位打架**（面板灰着、屏幕上还认 —— 那叫换了个样子，不叫禁用）。
    // 判据落在 `cellAlignOf`（`i-canvas-table.ts`）那一处，渲染只是它的一条出口。
    const laid = (layout: ICanvasCell['layout'], align: ICanvasCell['align']) => {
      const t = twoByTwo();
      return { ...t, grid: t.grid.map((row) => row.map((c) => ({ ...c, layout, align }))) } as ICanvasTableEl;
    };
    expect(elementHtml(laid('column', 'center'))).toContain('text-align:center'); // 阴性对照：竖排照吐
    expect(elementHtml(laid('stack', 'center'))).not.toContain('text-align');
    // ⚠️ 只掐这一条：件本身、框线、坐标一个字节都不差（与「自由 ⇒ 没有 text-align」成对）
    const strip = (h: string) => h.replace(/text-align:[a-z]+;?/g, '').replace(/data-el-id="[^"]*"/g, '');
    expect(strip(elementHtml(laid('stack', 'center')))).toBe(strip(elementHtml(laid('column', 'center'))));
  });
});

/** 2026-10-11（用户口径「增强组件中的表格，做到类似 word 的功能」）：**框线回来了** ——
 *  但它仍然是**画出来的**（一层绝对定位的 `div`），不是把 `<table>` 骨架请回来。
 *
 *  为什么要另起一层画：空格里的件坐标是从**内容区**起算的，`<td>` 的 border/padding 会把
 *  那个原点挪走 ⇒ 给一格加个内边距就能让整格内容错开。画线（自带 `box-sizing:border-box`
 *  的 div）与排版彻底解耦，画布/预览/分享/HTML/PDF/PNG 六个面一次全对。
 *
 *  🔴 这一层**只在非缺省时吐字节**（上面那一组「一个字节都不吐」的闸仍然指着它）。 */
describe('2026-10-11 框线回来了：格子层是画出来的（仍然不吐 `<table>` 骨架）', () => {
  /** 2×2，格子外框 = 200×106（列宽各 200；行高 = 3 + 100 + 3），件摆在内容区原点。 */
  const grid2 = (table: Partial<ICanvasTableEl> = {}, cell: Partial<ICanvasCell> = {}): ICanvasTableEl =>
    ({
      ...bareTable(newElement('table', 0, 0, 0, { w: 400, h: 0 } as never)),
      cols: 2,
      grid: [
        ['甲', '乙'],
        ['丙', '丁'],
      ].map((row) =>
        row.map(
          (s) =>
            ({
              ...cell,
              children: [newElement('text', 0, 0, TABLE_DEFAULT_PAD, { w: 60, h: 100, text: s } as never)],
            }) as ICanvasCell,
        ),
      ),
      ...table,
    }) as ICanvasTableEl;

  /** 一层里各种边各画了几条（`border-top` 那种字样的出现次数）。 */
  const edges = (h: string) => ({
    top: h.split('border-top:').length - 1,
    right: h.split('border-right:').length - 1,
    bottom: h.split('border-bottom:').length - 1,
    left: h.split('border-left:').length - 1,
  });

  const SOLID = '1px solid #333333';

  it('预设「网格」（外框 + 内线）⇒ 四条边齐：12 段 —— 但**共用的那条边只画一次**', () => {
    // 2×2 一共 12 段边：上面 2 段 + 左面 2 段 + 右面 2 段 + 下面 2 段 = 8 段外沿，
    // 中间那一横一竖各 2 段 = 4 段内线。每段**只画一次** ⇒ 恰好 4+4+2+2。
    // 若每格四边都画，这里会变成 16 段，且相邻两格会在同一条边上各画一条（粗成 2px）。
    const h = elementHtml(grid2({ border: { outer: {}, inner: {} } }));
    expect(edges(h)).toEqual({ top: 4, right: 2, bottom: 2, left: 4 });
    expect(h).toContain(`border-top:${SOLID};border-left:${SOLID};`);
    // 画画的那一层要自带 `border-box`（仓库里没有全局 `*{box-sizing}`）——
    // 少了它，边框会**长在** 200×106 之外，与件的内容区原点对不上
    expect(h).toContain('box-sizing:border-box');
  });

  it('只设内线 ⇒ 纸上只剩中间那一横一竖（外沿一条都不画）', () => {
    const h = elementHtml(grid2({ border: { inner: {} } }));
    expect(edges(h)).toEqual({ top: 2, right: 0, bottom: 0, left: 2 });
  });

  it('只设外框 ⇒ 只画表的外沿一圈（中间那两条内线不画）', () => {
    const h = elementHtml(grid2({ border: { outer: {} } }));
    expect(edges(h)).toEqual({ top: 2, right: 2, bottom: 2, left: 2 });
  });

  it('🔴 一格的线色/粗细各归各的：外框 3px 红、内线 1px 黑，互不串', () => {
    const h = elementHtml(grid2({ border: { outer: { weight: 3, color: '#ff0000' }, inner: { style: 'dashed' } } }));
    expect(h).toContain('border-top:3px solid #ff0000');
    expect(h).toContain('border-top:1px dashed #333333');
    expect(h).not.toContain('3px dashed');
  });

  it('🔴 逐格「不要这条线」压得住表级；它跟邻格**共用的那条边也一起没**（一条边一条线）', () => {
    const t = grid2({ border: { outer: {}, inner: {} } });
    (t.grid[1]![0] as ICanvasCell).border = { style: 'none' }; // 左下那格：四条边全不要
    const h = elementHtml(t);
    // 不设它时是 {top:4,right:2,bottom:2,left:4}（12 段）。左下那格自己负责画的是「上、左」两条
    // ⇒ top 4→3、left 4→3；**left 再少一条**：右邻那格的「左」是同一条边，它自己没写，
    // 跨过去读到的正是这一格的 `none` ⇒ 那条边两边都不画（4→2）。
    // 它自己那条 `bottom`（最下行）是它画的 ⇒ 2→1；`right` 归右邻画、不受影响 ⇒ 仍 2。
    expect(edges(h)).toEqual({ top: 3, right: 2, bottom: 1, left: 2 });
  });

  it('底纹：`fill` ⇒ 那一格的 `background-color`（且只那一格有）', () => {
    const t = grid2({ border: { outer: {} } });
    (t.grid[0]![1] as ICanvasCell).fill = '#ffcc00';
    const h = elementHtml(t);
    expect(h.split('background-color:#ffcc00').length - 1).toBe(1);
    expect(h).toContain('background-color:#ffcc00;');
  });

  it('🔴 颜色只认 `#rgb`/`#rrggbb`：别的值**整条丢掉**（`.ick` 是自带样式的 HTML）', () => {
    // 这个值是模型里的字符串，而导出件是**浏览器要解析的 HTML** —— 放行就等于把
    // 一个能随便写 CSS 的洞开在文件里。丢掉之后这张表既无线又无底纹 ⇒ 一层都不吐。
    const t = grid2({}, { fill: 'red;background-image:url(javascript:alert(1))' });
    const h = elementHtml(t);
    expect(h).not.toContain('background-color');
    expect(h).not.toContain('javascript:');
    expect(h).not.toContain('<i style');
  });

  it('斜线表头：一条 `linear-gradient`，方向取**对角线的垂线**（与对角线点乘为 0）', () => {
    const t = grid2({ border: { outer: {} } }, { diag: 'tlbr' });
    const style = elementHtml(t).match(/<i style="([^"]*)"/)![1]!;
    const angle = Number(style.match(/linear-gradient\(([-\d.]+)deg/)![1]);
    // 判据**不抄那个算法**：拿渐变方向 (sin A, -cos A) 去与对角线 (w, h) 点乘 —— 垂线才为 0。
    // 抄一遍 `atan2(h, -w)` 当断言等于自证；这里量的是「那条带子到底压在哪条线上」。
    const rad = (angle * Math.PI) / 180;
    const dot = Math.sin(rad) * 200 + -Math.cos(rad) * 106;
    // 容差按**角度只留两位小数**给（0.014 ≈ 226 × sin(0.005°)）；差 1° 就是 3.9 ⇒ 分得很开。
    expect(Math.abs(dot)).toBeLessThan(0.05);
    // 且不是它的 180° 反向（反向会让带子落到**另一条**对角线上）
    expect(Math.sin(rad)).toBeGreaterThan(0);
    expect(style).toContain('background-image:linear-gradient(27.92deg,'); // 200×106 ⇒ atan(106/200)
  });

  it('斜线表头：`trbl` 是另一条（角度与 `tlbr` 不是 180° 的关系，是两个不同的方向）', () => {
    const pick = (d: 'tlbr' | 'trbl' | 'both') =>
      elementHtml(grid2({ border: { outer: {} } }, { diag: d }))
        .match(/background-image:([^"]*)"/)![1]!;
    const tlbr = pick('tlbr');
    const trbl = pick('trbl');
    expect(tlbr).not.toBe(trbl);
    const deg = (s: string) => Number(s.match(/linear-gradient\(([-\d.]+)deg/)![1]);
    expect(deg(trbl)).toBeCloseTo(180 - deg(tlbr), 6); // 斜率取反 ⇒ 副对角线
    // `both` 是两条一起（两个 `linear-gradient` 并列）
    expect(pick('both').split('linear-gradient(').length - 1).toBe(2);
    expect(pick('both')).toContain(tlbr.split('linear-gradient(')[1]!.split(')')[0]!);
  });

  it('🔴 格子层排在格里的件**之前**（线与底纹在下、内容在上，与 Word 同序）', () => {
    const h = elementHtml(grid2({ border: { outer: {} } }));
    expect(h.indexOf('box-sizing:border-box')).toBeLessThan(h.indexOf('>甲<'));
  });

  it('🔴 阴性对照：没有线 / 底纹 / 斜线的表，格子层**一个字节都不吐**', () => {
    // 存量 `.ick` 全走这条路 —— 它们的外观必须与 2026-10-10 那一版**逐字节相同**。
    for (const t of [
      grid2(), // 连 `border` 键都没有
      grid2({ border: {} }), // 有键、里面空的
      grid2({ border: { outer: { style: 'none' } } }), // 明说「不画」
      grid2({ border: { outer: { weight: 0 } } }), // 粗细 0
    ]) {
      const h = elementHtml(t);
      expect(h).not.toContain('border-top');
      expect(h).not.toContain('<i style');
      expect(h).not.toContain('box-sizing:border-box');
    }
  });
});

/** 2026-10-08 补的三种：格线 / 涂卡区 / 三角形（原先还有第四样**描红**，
 *  已于 2026-10-10 按用户口径「删除描红」整族撤掉 —— 模型字段、面板那一行、
 *  画布渲染、DOCX 出口、python 那一支与这份样本里的样本件一起没了）。
 *  用户口径：「ick 需要支持从幼儿园到大学的所有试卷类型，还缺少哪些组件，你一次性给我全部补充」。
 *  这一层错了的症状是**画面上少一根线**而谁都不报错，所以钉在产出的标记上。 */
describe('新补的三样（格线 / 涂卡区 / 三角形）', () => {
  it('田字格：实线格 + 每格一横一竖的**虚线**中线', () => {
    const h = elementHtml(newElement('grid', 0, 0, 0, { variant: 'tian', cols: 4, rows: 3, w: 200, h: 150 } as never));
    expect(h).toContain('repeating-linear-gradient(90deg'); // 竖线
    expect(h).toContain('repeating-linear-gradient(180deg'); // 横线
    expect(h).toContain('border-left:1px dashed'); // 竖中线（每格一根）
    expect(h).toContain('border-top:1px dashed'); // 横中线
  });

  it('纯方格一根虚线都没有（田字那两笔是它跟田字格唯一的区别）', () => {
    const h = elementHtml(newElement('grid', 0, 0, 0, { variant: 'square', cols: 4, rows: 3 } as never));
    expect(h).not.toContain('dashed');
  });

  it('米字格多两族对角线（45°/135°，周期 cell/√2 才落回格角）', () => {
    const h = elementHtml(newElement('grid', 0, 0, 0, { variant: 'mi', cols: 2, rows: 2 } as never));
    expect(h).toContain('repeating-linear-gradient(45deg');
    expect(h).toContain('repeating-linear-gradient(135deg');
  });

  it('四线三格只有横线（没有竖线那一层）', () => {
    const h = elementHtml(newElement('grid', 0, 0, 0, { variant: 'fourline', cols: 1, rows: 3 } as never));
    expect(h).toContain('repeating-linear-gradient(180deg');
    expect(h).not.toContain('repeating-linear-gradient(90deg');
  });

  it('坐标格：正中间那一横一竖加重（于是「一片格子」变成「一个坐标系」）', () => {
    const h = elementHtml(newElement('grid', 0, 0, 0, { variant: 'axis', cols: 4, rows: 4, w: 200, h: 200 } as never));
    expect(h).toContain('border-top:2px solid');
    expect(h).toContain('border-left:2px solid');
  });

  it('涂卡区·选择题：题号 + 字母涂点，按「每列几题」折列', () => {
    const h = elementHtml(newElement('bubbles', 0, 0, 0, { variant: 'letters', from: 1, to: 8, count: 4, perColumn: 4, w: 400, h: 160 } as never));
    expect(h).toContain('>1.<');
    expect(h).toContain('>8.<');
    expect(h).toContain('>A<');
    expect(h).toContain('>D<');
    expect(h).not.toContain('>E<'); // 每题只有 4 个涂点
  });

  it('涂卡区·考号：**一位一列**、0-9 竖排、列顶标位号（与两个导出出口同一套排法）', () => {
    const h = elementHtml(newElement('bubbles', 0, 0, 0, { variant: 'digits', from: 1, to: 3, w: 240, h: 260 } as never));
    expect(h).toContain('第1位');
    expect(h).toContain('第3位');
    expect((h.match(/>第\d位</g) ?? []).length).toBe(3); // 一位一列，不是一位一行
    expect(h).toContain('>0<');
    expect(h).toContain('>9<');
  });

  it('三角形：一条闭合的路径描边（第一百二十八轮起与其余 23 种同一套：不再退化成 `△` 字形）', () => {
    const h = elementHtml(newElement('shape', 0, 0, 0, { variant: 'triangle', color: '#333333', w: 100, h: 80 } as never));
    expect(h).toContain('d="M50 0L100 80L0 80Z"');
    expect(h).toContain('stroke="#333333"');
  });
});

describe('文字框的垂直对齐 —— 用户口径 2026-10-10「文字框要支持水平和垂直对齐方式」', () => {
  // 🔴 **id 要钉死**：`newElement` 每次给一个新 id，拿两次渲染结果比字符串会一直差在那个 id 上
  const textEl = (valign?: ICanvasFlowAlign): string => {
    const el = newElement('text', 0, 0, 0, { text: '甲甲', w: 100, h: 60 } as never) as ICanvasTextEl;
    return elementHtml({ ...el, id: 'T1', ...(valign ? { valign } : {}) });
  };
  const OWN = 'position:absolute;left:0px;top:0px;width:100px;height:60px;font-size:14px;';

  it('🔴 缺省 / `stretch` ⇒ **一个字节都不多写**（老画布的 HTML 与从前逐字节相同）', () => {
    const plain = textEl();
    expect(plain).toContain(`style="${OWN}">甲甲</div>`);
    expect(plain).not.toContain('display:flex');
    expect(textEl('stretch')).toBe(plain); // 纵向没有「撑满」这一档 ⇒ 视同顶
    expect(textEl('start')).toBe(plain);
  });

  it('中 / 底 ⇒ 一列 flex。**`column` 不是 `row`**：改成 row 会把文字压成 shrink-to-fit、横排对齐当场全废', () => {
    expect(textEl('center')).toContain('display:flex;flex-direction:column;justify-content:center;');
    expect(textEl('end')).toContain('display:flex;flex-direction:column;justify-content:flex-end;');
  });

  it('除了多出来那一段 style，框与内容**逐字相同**（不套壳、不加标签，只多一段 CSS）', () => {
    expect(textEl('end')).toContain(`style="${OWN}display:flex;flex-direction:column;justify-content:flex-end;">甲甲</div>`);
  });

  it('垂直对齐**不动**件自己的 `x/y/w/h`（挪的是框里的内容，框在哪还在哪）', () => {
    for (const v of ['start', 'center', 'end', 'stretch'] as ICanvasFlowAlign[]) {
      expect(textEl(v)).toContain('left:0px;top:0px;width:100px;height:60px');
    }
  });

  it('往返：`valign` 存得下去、读得回来；没设的件里**连这个键都没有**', () => {
    let m = blankModel();
    m = addEl(m, newElement('text', 0, 10, 10, { text: '甲', valign: 'end' } as never));
    m = addEl(m, newElement('text', 0, 10, 40, { text: '乙' } as never));
    const back = readModel(modelDocHtml('t', m))!;
    expect((back.elements[0] as ICanvasTextEl).valign).toBe('end');
    expect('valign' in (back.elements[1] as ICanvasTextEl)).toBe(false);
  });
});

describe('🔴 文字件的**竖排** —— 用户口径 2026-10-13 第一百一十五轮「文本要一键切换横排和竖排」', () => {
  // ⚠️ **id 要钉死**（同上面那一档）：`newElement` 每次给一个新 id，拿两次渲染结果比字符串
  //    会一直差在那个 id 上。
  const textEl = (seed: Record<string, unknown> = {}): string => {
    const el = newElement('text', 0, 0, 0, { text: '甲乙', w: 100, h: 60, ...seed } as never) as ICanvasTextEl;
    return elementHtml({ ...el, id: 'T1' }, { page: 0, pages: 1 });
  };
  const OWN = 'position:absolute;left:0px;top:0px;width:100px;height:60px;font-size:14px;';
  /** 竖排那一句 —— 与「装订栏」那一件**同一份写法**（全仓唯一一处真竖排，别再发明第二套）。 */
  const VERT = 'writing-mode:vertical-rl;text-orientation:upright;';

  it('缺省 / `false` ⇒ **一个字节都不多**（老画布的 HTML 与从前逐字节相同）', () => {
    const plain = textEl();
    expect(plain).toContain(`style="${OWN}">甲乙</div>`);
    expect(plain).not.toContain('writing-mode');
    expect(plain).not.toContain('data-el-vertical');
    expect(textEl({ verticalText: false })).toBe(plain);
  });

  it('竖排 ⇒ 框上多出那一句 CSS 与 `data-el-vertical`，**其余逐字相同**（不套壳、不加标签）', () => {
    const vert = textEl({ verticalText: true });
    expect(vert).toContain(VERT);
    expect(vert).toContain('data-el-vertical="1"');
    // 剔掉这两处新增，剩下的与横排那份**逐字相同**
    expect(vert.replace(' data-el-vertical="1"', '').replace(VERT, '')).toBe(textEl());
  });

  it('🔴 与「装订栏」**同一句写法**（`writing-mode` 落在框上：它是**继承**属性，里面每个 `<p>` 都跟着竖）', () => {
    const binding = elementHtml(newElement('binding', 0, 20, 60, { h: 600 } as never), { page: 0, pages: 1 });
    expect(binding).toContain(VERT);
  });

  it('🔴 垂直对齐那一句**照旧在同一处**（两样并肩写在框上，各自管自己那把轴）', () => {
    const vert = textEl({ verticalText: true, valign: 'center' });
    expect(vert).toContain('display:flex;flex-direction:column;justify-content:center;');
    expect(vert).toContain(VERT);
  });

  it('🔴 竖排 ＋ 转过 ⇒ 那一句进**内壳**（留在外层就是「字横回去」，且别处都不报错）', () => {
    const spun = textEl({ verticalText: true, angle: 30 });
    expect(spun).toContain('transform:rotate(30deg)');
    // 外层（到第一个 `>` 为止）里**没有** `writing-mode`，但 `data-el-vertical` **在**（编辑档认它）
    const head = spun.slice(0, spun.indexOf('>') + 1);
    expect(head).not.toContain('writing-mode');
    expect(head).toContain('data-el-vertical="1"');
    // 内层那一句里两样都有，而 `rotate` 在前（先按自己的轴排版，再整体转 —— 与画布同一套）
    expect(spun.indexOf('transform:rotate(30deg)')).toBeLessThan(spun.indexOf(VERT));
    expect(spun.endsWith('</div></div>')).toBe(true);
  });

  it('往返：`verticalText` 存得下去、读得回来；没设的件里**连这个键都没有**', () => {
    let m = blankModel();
    m = addEl(m, newElement('text', 0, 10, 10, { text: '甲', verticalText: true } as never));
    m = addEl(m, newElement('text', 0, 10, 40, { text: '乙' } as never));
    const back = readModel(modelDocHtml('t', m))!;
    expect((back.elements[0] as ICanvasTextEl).verticalText).toBe(true);
    expect('verticalText' in (back.elements[1] as ICanvasTextEl)).toBe(false);
  });

  it('🔴 字数一个不丢：竖排那一趟只多一段 CSS，`richHtml` 那一份照旧（岛里的正文逐字节相同）', () => {
    // 竖排是**渲染层**的事（`writing-mode` 交给 WebView2），**不逐字转 90°** ——
    // 所以正文那一份（连同 `$公式$` 之类的富文本）一个字节都不该动。
    const vert = textEl({ verticalText: true, text: '甲<b>乙</b>' });
    expect(vert).toContain('<b>乙</b>');
    expect(vert.replace(' data-el-vertical="1"', '').replace(VERT, '')).toBe(textEl({ text: '甲<b>乙</b>' }));
  });
});

describe('🔴 文字件的**字体 / 自由字号** —— 用户口径 2026-10-13 第一百二十二轮', () => {
  const textEl = (seed: Record<string, unknown> = {}): string => {
    const el = newElement('text', 0, 0, 0, { text: '甲乙', w: 100, h: 60, ...seed } as never) as ICanvasTextEl;
    return elementHtml({ ...el, id: 'T1' }, { page: 0, pages: 1 });
  };
  const OWN = 'position:absolute;left:0px;top:0px;width:100px;height:60px;font-size:14px;';

  it('缺省 ⇒ 档位表那一号字，**一个字节都不多**（老 `.ick` 逐字节相同）', () => {
    expect(textEl()).toContain('style="' + OWN + '">甲乙</div>');
    expect(textEl()).not.toContain('font-family');
    expect(textEl({ font: undefined, size: undefined })).toBe(textEl());
  });

  it('自由字号**盖过**档位（`size` 优先、`tier` 兜底）', () => {
    expect(textEl({ tier: 'title', size: 30 })).toContain('font-size:30px;');
    expect(textEl({ tier: 'title' })).toContain('font-size:21px;');
    // 非正数 / 认不出 ⇒ 回到档位（不是 0px 那种会把字整个吃掉的数）；上限 200 夹住
    expect(textEl({ size: 0 })).toContain('font-size:14px;');
    expect(textEl({ size: -3 })).toContain('font-size:14px;');
    expect(textEl({ size: 999 })).toContain('font-size:200px;');
    // 档位也认不出（手工改过的岛）⇒ 落 `body`，不是 `undefinedpx`
    expect(textEl({ tier: 'nope', size: 0 })).toContain('font-size:14px;');
  });

  it('字体 ⇒ 框上多一句 `font-family`，**其余逐字相同**', () => {
    const kai = textEl({ font: 'kai' });
    expect(kai).toContain("font-family:'KaiTi','楷体',serif;");
    expect(kai.replace("font-family:'KaiTi','楷体',serif;", '')).toBe(textEl());
    // 🔴 栈里只有**单引号**：来一对双引号会把 `style="…"` 当场截断（后面的对齐 / 颜色全丢）
    expect(kai).not.toContain('font-family:"');
  });

  it('认不出的字体键 ⇒ 一个字节都不写（不吐 `font-family:undefined;` 这种坏样式）', () => {
    expect(textEl({ font: 'comic-sans' })).not.toContain('font-family');
  });

  it('🔴 转过的那一件：字号与字体**照旧在外层**（内壳只管转，样式跟着件走）', () => {
    const spun = textEl({ font: 'kai', size: 18, angle: 30 });
    const head = spun.slice(0, spun.indexOf('>') + 1);
    expect(head).toContain('font-size:18px;');
    expect(head).toContain("font-family:'KaiTi','楷体',serif;");
  });

  it('往返：两格存得下去、读得回来；没设的件里**连键都没有**', () => {
    let m = blankModel();
    m = addEl(m, newElement('text', 0, 10, 10, { text: '甲', font: 'kai', size: 18 } as never));
    m = addEl(m, newElement('text', 0, 10, 40, { text: '乙' } as never));
    const back = readModel(modelDocHtml('t', m))!;
    expect((back.elements[0] as ICanvasTextEl).font).toBe('kai');
    expect((back.elements[0] as ICanvasTextEl).size).toBe(18);
    expect('font' in (back.elements[1] as ICanvasTextEl)).toBe(false);
    expect('size' in (back.elements[1] as ICanvasTextEl)).toBe(false);
  });
});

describe('🔴 文字件的**段间距 / 首行缩进 / 悬挂缩进** —— 用户口径 2026-10-13 第一百二十二轮', () => {
  // 用户把「段」钉死了：**「每个换行＝一段」**（不是「空行才分段」、也不是「整块一段」）。
  const textEl = (seed: Record<string, unknown> = {}): string => {
    const el = newElement('text', 0, 0, 0, { text: '甲乙', w: 100, h: 60, ...seed } as never) as ICanvasTextEl;
    return elementHtml({ ...el, id: 'T1' }, { page: 0, pages: 1 });
  };

  it('三样都不给 ⇒ **一个字节都不多**（存量 `.ick` 的渲染逐字节相同）', () => {
    const plain = textEl({ text: '甲\n乙' });
    expect(plain).toContain('>甲\n乙</div>'); // 老那一句：裸文字 + `white-space:pre-line` 断行
    expect(plain).not.toContain('<div style=');
    expect(plain).not.toContain('text-indent');
    expect(plain).not.toContain('padding-inline-start');
    expect(plain).not.toContain('margin-block-start');
    expect(textEl({ text: '甲\n乙', para: 0, indent: 0, hang: 0 })).toBe(plain); // 0 与没给这个键一个样
  });

  it('开了就**一段一个 `<div>`**（「一段」＝用户按下的那一个换行，末尾那个也算一段）', () => {
    const html = textEl({ text: '甲\n乙\n', indent: 2 });
    expect(html).toContain('<div style="text-indent:2em;">甲</div>');
    expect(html).toContain('<div style="text-indent:2em;">乙</div>');
    // 末尾那个空段：**空 `<div>` 在浏览器里高 0**，而量字那边把空行数成一整行 ⇒ 补 `<br>` 撑开
    expect(html).toContain('<div style="text-indent:2em;"><br></div>');
    expect(html.match(/<div/g)!.length).toBe(4); // 外框 1 + 三段 3
  });

  it('🔴 段间距**只挂第 2 段起**（首段之上是件的上缘），且与缩进并排写在同一个 `style`', () => {
    const html = textEl({ text: '甲\n乙', para: 10, indent: 2 });
    expect(html).toContain('<div style="text-indent:2em;">甲</div>');
    expect(html).toContain('<div style="margin-block-start:10px;text-indent:2em;">乙</div>');
    expect(html).not.toContain('margin-block-start:10px;text-indent:2em;">甲');
  });

  it('🔴 悬挂 ⇒ `padding-inline-start` + **负** `text-indent`；首行 ⇒ 正 `text-indent`；左缩进 ⇒ 只 padding', () => {
    // 口径以 Word 为准：只给 hang ⇒ 首行齐左、折行让 H；hang + indent ⇒ 首行再让 I。
    const both = textEl({ text: '甲', hang: 2, indent: 1 });
    expect(both).toContain('<div style="padding-inline-start:2em;text-indent:1em;">甲</div>');
    const hang = textEl({ text: '甲', hang: 2 });
    expect(hang).toContain('padding-inline-start:2em;');
    expect(hang).toContain('text-indent:-2em;');
    expect(textEl({ text: '甲', indent: 2 })).toContain('<div style="text-indent:2em;">甲</div>');
    expect(textEl({ text: '甲', indent: 2 })).not.toContain('padding-inline-start');
    const left = textEl({ text: '甲', indentLeft: 2 });
    expect(left).toContain('<div style="padding-inline-start:2em;">甲</div>');
    expect(left).not.toContain('text-indent');
  });

  it('🔴 逻辑属性（不是 `padding-left` / `margin-top`）：竖排下轴是对调的', () => {
    const vert = textEl({ text: '甲\n乙', para: 10, hang: 2, verticalText: true });
    expect(vert).toContain('padding-inline-start:2em;');
    expect(vert).toContain('margin-block-start:10px;');
    expect(vert).not.toContain('padding-left');
    expect(vert).not.toContain('margin-top');
  });

  it('🔴 富文本跨段时**每段各自闭合**（`<b>` 不许跨过段边界 —— 那会把两段都染成粗体）', () => {
    const html = textEl({ text: '甲<b>乙\n丙</b>丁', indent: 2 });
    expect(html).toContain('<div style="text-indent:2em;">甲<b>乙</b></div>');
    expect(html).toContain('<div style="text-indent:2em;"><b>丙</b>丁</div>');
  });

  it('切出来的前一截（`tailCut`）：末尾那个空段是**切点**、不是用户按的回车 ⇒ 不画', () => {
    const cut = textEl({ text: '甲\n', indent: 2, tailCut: true });
    expect(cut).toContain('<div style="text-indent:2em;">甲</div>');
    expect(cut).not.toContain('<br>');
    // 只有一段时不 pop（`'甲'` 那件与没切的一个样）
    expect(textEl({ text: '甲', indent: 2, tailCut: true })).toBe(textEl({ text: '甲', indent: 2 }));
  });

  it('往返：三个键存得下去、读得回来；没设的件里**连键都没有**', () => {
    let m = blankModel();
    m = addEl(m, newElement('text', 0, 10, 10, { text: '甲', para: 8, indent: 2, hang: 1 } as never));
    m = addEl(m, newElement('text', 0, 10, 40, { text: '乙' } as never));
    const back = readModel(modelDocHtml('t', m))!;
    const one = back.elements[0] as ICanvasTextEl;
    expect([one.para, one.indent, one.hang]).toEqual([8, 2, 1]);
    const two = back.elements[1] as ICanvasTextEl;
    expect(['para', 'indent', 'hang'].filter((k) => k in two)).toEqual([]);
  });
});

describe('🔴 占位件：产物里没有、编辑器里画虚线框（2026-10-16）', () => {
  // 用户口径：「占位在画布中要和 irt 类似的样式，不然看不见了」——报表那边的 `spacer` 在设计器里
  // 也是画出来的（虚线块），产物里同样什么都不画。
  const el = () => newElement('spacer', 0, 10, 10, {});
  it('导出/预览那一面（不传 editing）：一个字节都不吐', () => {
    expect(elementHtml(el(), { page: 0, pages: 1 })).toBe('');
  });
  it('编辑器那一面（editing: true）：**套元件外壳**、里面画一个虚线框（看得见才占得住）', () => {
    const html = elementHtml(el(), { page: 0, pages: 1, editing: true });
    // 🔴 **外壳与别的每一型同一套**（`cel blk` + `position:absolute` + 绝对坐标）——
    //    少了它就会「塌成一条 2px 的缝」（2026-10-16 真机读数：父盒 780×2 ✗）⇒ 看不见也点不中 ✗
    expect(html).toContain('class="cel blk"');
    expect(html).toContain('position:absolute');
    expect(html).toContain('dashed');
    expect(html).toContain('data-el-kind="spacer"');
  });
});

describe('右缩进 / 逐段覆盖 / 两端对齐（2026-10-19 试卷各种对齐）', () => {
  const textEl = (seed: Record<string, unknown> = {}): string => {
    const el = newElement('text', 0, 0, 0, { text: '甲乙', w: 100, h: 60, ...seed } as never) as ICanvasTextEl;
    return elementHtml({ ...el, id: 'T2' }, { page: 0, pages: 1 });
  };
  it('右缩进落到每一段的 padding-inline-end', () => {
    const html = textEl({ text: '甲\n乙', indentRight: 1 });
    expect(html).toContain('<div style="padding-inline-end:1em;">甲</div>');
    expect(html).toContain('<div style="padding-inline-end:1em;">乙</div>');
  });

  it('逐段覆盖只改点名的段', () => {
    const html = textEl({ text: '甲\n乙', paraIndent: { 1: { left: 2, first: 1 } } });
    expect(html).toContain('<div>甲</div>');
    expect(html).toContain('<div style="padding-inline-start:2em;text-indent:1em;">乙</div>');
  });

  it('两端对齐写进 text-align:justify', () => {
    expect(textEl({ text: '甲', align: 'justify' })).toContain('text-align:justify;');
  });
});

describe('公式编号（2026-10-19 试卷各种对齐）', () => {
  it('编号画在公式框右缘；不填时一个字节不多', () => {
    const el = newElement('formula', 0, 0, 0, { tex: 'x', w: 200, h: 40, number: '1' } as never);
    const html = elementHtml({ ...el, id: 'F1' }, { page: 0, pages: 1 });
    expect(html).toContain('(1)');
    expect(html).toContain('right:0');
    const plain = newElement('formula', 0, 0, 0, { tex: 'x', w: 200, h: 40 } as never);
    expect(elementHtml({ ...plain, id: 'F2' }, { page: 0, pages: 1 })).not.toContain('right:0');
  });
});

describe('制表位 / 引导线（2026-10-19 试卷各种对齐）', () => {
  it('tabSize 落成 tab-size；填空线的点线/虚线落成 border 样式', () => {
    const el = newElement('text', 0, 0, 0, { text: '甲\t乙', w: 200, h: 40, tabSize: 4 } as never);
    expect(elementHtml({ ...el, id: 'T3' }, { page: 0, pages: 1 })).toContain('tab-size:4em');
    const dotTab = newElement('text', 0, 0, 0, { text: '甲\t乙', w: 200, h: 40, tabSize: 4, tabLeader: 'dot' } as never);
    expect(elementHtml({ ...dotTab, id: 'T4' }, { page: 0, pages: 1 })).toContain('radial-gradient');
    const dashTab = newElement('text', 0, 0, 0, { text: '甲\t乙', w: 200, h: 40, tabSize: 4, tabLeader: 'dash' } as never);
    expect(elementHtml({ ...dashTab, id: 'T5' }, { page: 0, pages: 1 })).toContain('repeating-linear-gradient');
    const dot = newElement('fill', 0, 0, 0, { span: 80, style: 'underline', leader: 'dot' } as never);
    expect(elementHtml({ ...dot, id: 'F3' }, { page: 0, pages: 1 })).toContain('dotted');
    const dash = newElement('fill', 0, 0, 0, { span: 80, style: 'underline', leader: 'dash' } as never);
    expect(elementHtml({ ...dash, id: 'F4' }, { page: 0, pages: 1 })).toContain('dashed');
  });
});

describe('自定义制表位（2026-10-19 试卷各种对齐）', () => {
  it('tabStops 直接换成到下一个停靠点的定宽 span', () => {
    const el = newElement('text', 0, 0, 0, { text: '甲\t乙', w: 200, h: 40, tabStops: [3], tabLeader: 'dot' } as never);
    const html = elementHtml({ ...el, id: 'T6' }, { page: 0, pages: 1 });
    expect(html).toContain('width:2em');
    expect(html).toContain('radial-gradient');
  });
});
