/** 画布组装的钉子。这里钉的都是**画出来才看得见、代码上看不出错**的规则：
 *  印章丢没丢、换行有没有被 HTML 折叠、接口给的表格里还留着脚本没有。
 */

import { describe, expect, it } from 'vitest';
import type { OcrLayoutBlock } from '@gongweidazi/shared';
import { CANVAS_EL_CSS, canvasDocHtml, imageCropBox, mathHtml, mathSegments, processTableHtml, renderText, sanitizeTableHtml } from './ocr-html'

function block(label: string, content: string, bbox: [number, number, number, number]): OcrLayoutBlock {
  return { block_label: label, block_content: content, block_bbox: bbox };
}

describe('「扩图」—— 唯一的算法是 imageCropBox（导入模型与回原图裁图都走它）', () => {
  const seal = block('seal', '', [100, 100, 200, 150]); // w=100 h=50

  it('🔴 默认四边都是 1.0 = **原样不扩**（我们不再自带任何偏移）', () => {
    expect(imageCropBox(seal, 1000, 1400)).toEqual([100, 100, 200, 150]);
  });

  it('四个方向各算各的：值 1.12 = 该方向再往外扩**该块宽/高**的 12%', () => {
    // 左右各 12（w=100）、上下各 6（h=50）
    expect(imageCropBox(seal, 1000, 1400, { left: 1.12, right: 1.12, top: 1.12, bottom: 1.12 })).toEqual([88, 94, 212, 156]);
  });

  it('四边可以**互不相同**（左 1.2、右 1.0、上 1.0、下 0.9：只往左扩、往下收）', () => {
    // 左 100-20=80；右不动 200；上不动 100；下 150-5=145
    expect(imageCropBox(seal, 1000, 1400, { left: 1.2, right: 1, top: 1, bottom: 0.9 })).toEqual([80, 100, 200, 145]);
  });

  it('🔴 外扩框要**夹在页面内**（跑到页外会被 `.page` 的 overflow:hidden 切掉）', () => {
    // 页 1000×1400。左 10-12 = -2 ⇒ 夹到 0；上 10-6 = 4
    expect(imageCropBox(block('seal', '', [10, 10, 110, 60]), 1000, 1400, { left: 1.12, right: 1.12, top: 1.12, bottom: 1.12 })).toEqual([0, 4, 122, 66]);
  });

  it('🔴 取整是**截断**，但先擦掉浮点尾差 —— `1.12-1` 的二进制尾差会白丢一个像素', () => {
    // 100 - 100×(1.12-1) 在浮点里是 87.99999999999999，直接 trunc 得 87（该 88）
    expect(imageCropBox(block('seal', '', [100, 100, 200, 150]), 1000, 1400, { left: 1.12, right: 1, top: 1, bottom: 1 })[0]).toBe(88);
  });

  it('页尺寸缺失时不做上限裁剪（夹成 0 就等于图没了）', () => {
    expect(imageCropBox(seal, 0, 0, { left: 1.12, right: 1.12, top: 1.12, bottom: 1.12 })).toEqual([88, 94, 212, 156]);
  });
});

describe('sanitizeTableHtml —— 接口给的表格是原始 HTML，过一道白名单再嵌', () => {
  it('去掉 script / style / iframe（成对的与自闭合的都去）', () => {
    expect(sanitizeTableHtml('<table><script>alert(1)</script><tr><td>甲</td></tr></table>')).not.toContain('script');
    expect(sanitizeTableHtml('<style>td{color:red}</style><table></table>')).not.toContain('<style>');
    expect(sanitizeTableHtml('<iframe src="//x"></iframe><table></table>')).not.toContain('iframe');
    expect(sanitizeTableHtml('<link rel="x"><meta charset="utf-8"><table></table>')).not.toContain('<link');
  });

  it('去掉所有 on* 事件属性（三种引号写法都要去）', () => {
    expect(sanitizeTableHtml('<td onclick="x()">甲</td>')).not.toContain('onclick');
    expect(sanitizeTableHtml("<td onmouseover='x()'>甲</td>")).not.toContain('onmouseover');
    expect(sanitizeTableHtml('<td onload=x()>甲</td>')).not.toContain('onload');
  });

  it('javascript: 链接换成死链', () => {
    expect(sanitizeTableHtml('<a href="javascript:alert(1)">甲</a>')).not.toContain('javascript:');
  });

  it('正常表格原样留下（清洗不能把表洗没了）', () => {
    const t = '<table><tr><td rowspan="2">甲</td><td>乙</td></tr></table>';
    expect(sanitizeTableHtml(t)).toBe(t);
  });
});

describe('processTableHtml —— 表格是原始 HTML，但**单元格里的文本**要照样处理', () => {
  // 这段是从真跑出来的 `.ick`（一份《安全生产考试…配备表》）里抄的原文
  const REAL = '<table><tr><td rowspan="7">≥ $ 10m^{2} $</td><td>1. 测量范围：500V及以下。\\n2. 应符合现行标准《测量、控制和实验室用电气设备的安全要求 第1部分：通用要求》（GB 4793.1）的有关要求。</td></tr></table>'

  it('🔴 单元格里的 `$...$` 也排成 MathML（表格不走 renderText，原样嵌就是源码）', () => {
    const out = processTableHtml(REAL)
    expect(out).toContain('<math')
    expect(out).toContain('<msup>') // 10m^{2}
    expect(out).not.toContain('$ 10m')
  });

  it('🔴 单元格里的**字面 `\\n`** 换成 <br>（单元格没有 pre-line，原样就是「\\n」两个字）', () => {
    const out = processTableHtml(REAL)
    expect(out).toContain('<br>')
    expect(out).not.toContain('\\n')
    // 真换行同样要换（在 HTML 里它只是空白，等于没有）
    expect(processTableHtml('<td>甲\n乙</td>')).toContain('甲<br>乙')
  });

  it('标签与属性一个都不动（rowspan / colspan 保住了）', () => {
    const out = processTableHtml(REAL)
    expect(out).toContain('<td rowspan="7">')
  });

  it('单元格里已有的实体**不重复转义**（表格的输入本来就是 HTML，不能拿 renderText 那套再转一遍）', () => {
    expect(processTableHtml('<td>甲&amp;乙</td>')).toContain('&amp;')
    expect(processTableHtml('<td>甲&amp;乙</td>')).not.toContain('&amp;amp;')
  });

  it('清洗照旧（先 sanitize 再处理文本）', () => {
    expect(processTableHtml('<table><script>alert(1)</script><td onclick="x()">甲</td></table>')).not.toContain('script')
    expect(processTableHtml('<table><td onclick="x()">甲</td></table>')).not.toContain('onclick')
  });

  it('正文块**不走**这条路：那里的换行原样留着，靠 `.txt` 的 pre-line 断行（不是 <br>）', () => {
    expect(renderText('甲\n乙')).toContain('\n');
  });
});

describe('renderText —— 公式排成 MathML', () => {
  // 下面这些都是**从真跑出来的那份 `.ick` 里抄的原文**（2026-10-07，一份数学试卷扫描件）
  it('\\frac / \\sqrt / 上下标都排成 MathML', () => {
    expect(mathHtml('\\frac{\\pi}{6}')).toContain('<mfrac>');
    expect(mathHtml('\\sqrt{2}')).toContain('<msqrt>');
    expect(mathHtml('F_{1}')).toContain('<msub>');
    expect(mathHtml('x^{2}')).toContain('<msup>');
    expect(mathHtml('C: \\frac{x^{2}}{9} + \\frac{y^{2}}{4} = 1')).toContain('<mfrac>');
  });

  it('$...$ 里的走 MathML', () => {
    const out = renderText('值 $x^2$ 结束')
    expect(out).toContain('<math')
    expect(out).toContain('<msup>')
    // 定界符本身不进产出
    expect(out).not.toContain('$')
  });

  it('🔴 排不出来的**原样显示源码**，绝不把 temml 的红色报错块放进画布', () => {
    // 上游的「公式」里混着根本不是公式的东西（实测有整段选项被落单的 $ 误配对吞进来）
    const out = mathHtml('\\this is not \\valid{tex')
    expect(out).not.toContain('temml-error')
    expect(out).toContain('class="math"')
    expect(out).toContain('\\this is not')
  });

  it('空的公式段不产出任何东西', () => {
    expect(mathHtml('')).toBe('')
    expect(mathHtml('   ')).toBe('')
  });

  it('🔴 `$` 配对**跨行时不吞** —— 实测有整段选项被一对落单的 $ 吞成一个公式', () => {
    // 真数据里的形状：一个 $ 在行内、配对的另一个在换行之后，中间夹着四行选项
    const src = '则 $A \\cap B = \nA. \\{2\\}  \nB. \\{2, 3\\}  $ 完'
    const out = renderText(src)
    // 四行选项没有被一起包进一个公式里（那正是当时画布上看到的坏相）
    expect(out).not.toMatch(/<math[^>]*>[\s\S]*B\.\s*\\?\{2, 3\\?\}[\s\S]*<\/math>/)
    expect(out).toContain('B.')
  });

  it('落单的 `$`（配对错位留下的定界符残渣）丢掉', () => {
    // 真数据里就是这样：`$A \cap B = $` 之后紧跟一个 `$`，配不上了
    expect(renderText('则 $x=1$\n$ 完')).not.toContain('$')
  });

  it('🔴 但夹在正文里的美元符号不受影响（清理只认「去掉空白后整片就是个 `$`」）', () => {
    // ⚠️ 别拿 `花费 $5 与 $10` 当例子：那两个 `$` 本来就会配成一对，是 `$` 定界的固有性质，
    //    跟这条清理无关。要验的是「带着别的字符的片不会被当成残留」。
    expect(renderText('价格 5$ 元')).toContain('$');
    expect(renderText('单价 $5')).toContain('$5');
  });

  it('判成公式的片，紧贴首尾的 `$` 也去掉再送排（同上，只去贴着的）', () => {
    // 真数据里的 `D. \{2, 3, 4\}$` —— 尾巴上那个是上一个错配留下的
    const out = renderText('D. \\{2, 3, 4\\}$')
    expect(out).not.toContain('$')
    expect(out).toContain('<math')
  });

  it('逐行判定：一行排不了不带坏相邻的一行', () => {
    const out = renderText('A. \\frac{1}{2}\nB. 普通一行')
    expect(out).toContain('<mfrac>')
    expect(out).toContain('普通一行')
  });

  it('没有 $ 定界符时，西文段里的 \\ ^ _ { } 也当公式（接口常常不给定界符）', () => {
    expect(renderText('求 \\frac{1}{2} 的值')).toContain('<mfrac>');
  });

  it('中文段不误判成公式', () => {
    expect(renderText('这是一段普通中文')).not.toContain('<math')
  });

  it('🔴 **手打的填空线不是公式**（用户口径 2026-10-13：shift＋减号打出来的下划线被识别成了公式）', () => {
    // 一整片只有下划线 ⇒ 规则② 在这里不成立：`_` 在 LaTeX 里是**下标算符**，两边都得有操作数
    expect(renderText('得分____')).not.toContain('<math');
    // 也不再走「排不了 ⇒ 原样显示源码」那条兜底（`.math` 会换字体、发灰，看着就是「成了公式」）
    expect(renderText('得分____')).not.toContain('class="math"');
    expect(renderText('__________')).not.toContain('class="math"');
    expect(renderText('__ __')).not.toContain('class="math"');
  });

  it('🔴 两个 `_`（或 `^`）连着也不算公式 —— TeX 里 `a__b` 直接报 Double subscript', () => {
    expect(renderText('my__file')).not.toContain('class="math"');
  });

  it('阴性对照：`_` / `^` 两边都有操作数的照旧是公式（拦的只有上面那两种形状）', () => {
    expect(renderText('a_b')).toContain('<msub>');
    expect(renderText('x^2')).toContain('<msup>');
    expect(renderText('\\frac{1}{2}')).toContain('<mfrac>');
  });

  it('HTML 特殊字符一律转义（块里的内容是用户文档，不能当标记跑）', () => {
    expect(renderText('a < b & c')).toContain('&lt;');
    expect(renderText('a < b & c')).toContain('&amp;');
  });

  it('换行原样留着（块的 pre-line 靠它断行）', () => {
    expect(renderText('第一行\n第二行')).toContain('\n');
    expect(renderText('A. \\frac{1}{2}\nB. 甲')).toContain('\n');
  });
});

describe('两份文档外壳', () => {
  it('canvasDocHtml 自包含：带 charset 与页容器', () => {
    const html = canvasDocHtml('月度', [{ width: 100, height: 200, html: '<div>甲</div>' }]);
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('width:100px;height:200px');
  });

  it('标题里的尖括号要转义（标题来自文件名，用户可以随便起）', () => {
    expect(canvasDocHtml('<img onerror=x>', [])).not.toContain('<img onerror');
  });

  it('🔴 两份文档都自带**控制脚本**（预览区那条工具条的缩放/适配全靠它）', () => {
    // 预览 iframe 是 sandbox="allow-scripts"（无 allow-same-origin），父级读不到这份文档的 DOM，
    // 只能靠这段脚本收缩放指令、报页面尺寸。删了它 = 工具条上那几颗按钮全部按了没反应。
    for (const html of [canvasDocHtml('甲', [{ width: 1, height: 1, html: '' }])]) {
      expect(html).toContain('gongweidazi-canvas');
      expect(html).toContain("document.body.style.zoom");
      expect(html).toContain('postMessage');
    }
  });

  it('🔴 元素选中要显示边框 —— 而且必须是 outline 不是 border', () => {
    // 用 border 会占进盒模型把块撑大、坐标跟着歪（坐标是接口给的，一个像素都不能动）；
    // outline 画在盒子外面、不参与布局，也不被块自身的 overflow:hidden 裁掉。
    const html = canvasDocHtml('甲', [{ width: 1, height: 1, html: '' }]);
    expect(html).toContain('.blk:focus { outline: 2px solid');
    expect(html).toContain('.blk:hover { outline: 1px dashed');
    expect(html).not.toMatch(/\.blk\s*\{[^}]*\bborder:/);
  });

  it('🔴 转过的那一件：hover / focus 那一圈**画在内壳上**（跟着件一起斜，用户口径 2026-10-13）', () => {
    // 根因：outline 画在**外框**上，而外框永远是轴对齐那个盒子 —— 件斜着、框却是正的，
    // 一眼看着就「不是它」。转过时外框自己不画（`outline:none`），改画在**内壳**上
    // （内壳就是转过的那一层，与件逐点等大）⇒ 框跟着一起斜。
    // ⚠️ `[data-el-angle]` 只在真转过时写 ⇒ 没转的件走的仍是上面那两条老规则，一个像素不挪。
    const html = canvasDocHtml('甲', [{ width: 1, height: 1, html: '' }]);
    expect(html).toContain('.blk[data-el-angle]:hover, .blk[data-el-angle]:focus { outline: none; }');
    expect(html).toContain('.blk[data-el-angle]:hover > div { outline: 1px dashed');
    expect(html).toContain('.blk[data-el-angle]:focus > div { outline: 2px solid');
    // 内壳只可能是**直接子元素**（`rotInnerStyle` 那一层）：写成后代选择器的话，
    // 文字块里任何一个 `<div>` 都会跟着冒出一圈虚线。
    expect(html).not.toContain('.blk[data-el-angle]:hover div');
  });


  it('🔴 老的 `.tbl td { border }` 那条**不许回来**（网格在渲染里本来就不存在）', () => {
    // 那两条是给「接口给的一段 `<table>` HTML」写的老样式；用户口径 2026-10-10 后来是「把表格
    // 改成布局，只显示虚线不需要实际线框，导出的元素使用绝对定位」—— 网格在渲染里**一笔都不画**
    // （格里的件各自绝对定位，见 `i-canvas-html.ts` 的 `tableLayoutHtml`）⇒ 留着硬编码边框的话，
    // 屏幕上会平白多出一片 1px 灰格线，而且不报错。
    // ⚠️ 判据要**先剥掉注释**：解释「那条为什么删了」的那段注释里就写着 `.tbl td`，
    //    直接 `toContain` 的话它自己会把这条断言判红（注释不参与样式）。
    const css = canvasDocHtml('甲', [{ width: 1, height: 1, html: '' }]).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/\.tbl\b/);
    expect(CANVAS_EL_CSS.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/\.tbl\b/);
  });

  it('🔴 编辑档那一层虚线尺子（`ice-grid`）**不许进这一段 CSS**', () => {
    // `CANVAS_EL_CSS` 这同一份同时喂着画布、预览、分享与四个导出（HTML / PDF / PNG / DOCX）——
    // 尺子混进来的话，成品 PDF/PNG 上会平白多出一片虚线网格（编辑档的辅助线跑到成品里去了），
    // 而且不报错。它只住在 src/index.css 与 `ICanvasEditor` 的 JSX 里。
    // ⚠️ 同上面那条：判据要**先剥掉注释**（解释这件事的那段注释里就写着 `.ice-grid`）
    const css = CANVAS_EL_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toContain('ice-grid');
    expect(css).not.toContain('#c8cfda'); // 那把尺子的线色
  });
});
describe('mathSegments —— 「哪一段是公式」的唯一那条规则（画布与三个导出出口共用）', () => {
  it('$...$ 划出公式，两边是文字', () => {
    expect(mathSegments('设集合 $A \\cap B$ 等于')).toEqual([
      { kind: 'text', value: '设集合 ' },
      { kind: 'math', value: 'A \\cap B' },
      { kind: 'text', value: ' 等于' },
    ]);
  });

  it('🔴 服务端常常**不给定界符** —— 西文片里带 \\ ^ _ { } 也当公式', () => {
    const segs = mathSegments('求 \\frac{1}{2} 的值');
    expect(segs.some((s) => s.kind === 'math' && s.value.includes('\\frac'))).toBe(true);
  });

  it('🔴 手打的填空线**并回文字**（片判成文字 ⇒ 与相邻的中文片合成一件，不留缝）', () => {
    expect(mathSegments('得分____')).toEqual([{ kind: 'text', value: '得分____' }]);
  });

  it('⚠️ 例外只认「**不带** `\\` 的片」—— 反斜杠是无歧义的 LaTeX 信号', () => {
    // 合成探针（真数据里不会有这种东西）：片里一有 `\` 就照旧走规则②，两个下划线也拦不住
    expect(mathSegments('\\mathrm{a__b}').some((s) => s.kind === 'math')).toBe(true);
  });

  it('🔴 相邻文字片并回去（判据逐片判，产出不必逐片）', () => {
    const segs = mathSegments('中文ABC中文');
    expect(segs).toEqual([{ kind: 'text', value: '中文ABC中文' }]);
  });

  it('落单的 `$` 丢掉，但正文里的美元符号不受影响', () => {
    expect(mathSegments('则 $x=1$\n$ 完').filter((s) => s.kind === 'text').every((s) => !s.value.includes('$'))).toBe(true);
    expect(mathSegments('价格 5$ 元').some((s) => s.value.includes('$'))).toBe(true);
  });

  it('🔴 画布与导出件**同一条规则**：renderText 排出来的 MathML，与 mathSegments 的数学片一一对应', () => {
    const src = '设 $A$ 与 $B$';
    const segs = mathSegments(src);
    expect(segs.filter((s) => s.kind === 'math')).toHaveLength(2);
    expect(renderText(src).match(/<math/g) ?? []).toHaveLength(2);
  });
});
