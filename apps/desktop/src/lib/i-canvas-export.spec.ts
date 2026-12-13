/** 导出那条链的钉子。判据只钉**我们这边能保证的**那几条 ——
 *  哨兵什么时候设、纸面尺寸怎么算成英寸、HTML 出口写的是哪份字节。
 */

import { describe, expect, it } from 'vitest';
import { PRINT_READY_TITLE, pngNamesOf, printDocHtml, pxToIn } from './i-canvas-export';
import { addEl, blankModel, newElement, setSetup } from './i-canvas-doc';

const model = () => {
  let m = setSetup(blankModel(), { paper: 'A4' });
  m = addEl(m, newElement('text', 0, 100, 120, { text: '甲' } as never));
  return m;
};

describe('px → 英寸（换算只有这一处）', () => {
  it('96dpi：A4 竖 794px 宽 ≈ 8.27in', () => {
    expect(pxToIn(794)).toBeCloseTo(8.27, 2);
  });
});

describe('printDocHtml —— 打印那一份', () => {
  const html = printDocHtml('三年级数学.ick', model());

  it('🔴 哨兵**不在 `<title>` 里**（写在那儿会在解析 head 时就发事件 ⇒ 图没解码完就开印）', () => {
    expect(html).toContain('<title>三年级数学.ick</title>');
    expect(html).not.toContain(`<title>${PRINT_READY_TITLE}</title>`);
  });

  it('哨兵是**在 load 之后**设的（命令等的就是它：不设要空等 15 秒）', () => {
    expect(html).toContain("addEventListener('load'");
    expect(html).toContain(`document.title="${PRINT_READY_TITLE}"`);
  });

  it('脚本**在 `</body>` 之前**（文档头尾照旧，画布内容一字不动）', () => {
    expect(html).toMatch(/<script>[^<]*addEventListener\('load'[\s\S]*<\/script>\n?<\/body>/);
  });

  it('还是那份自包含画布（页容器、元素、样式都在）', () => {
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('class="page"');
    expect(html).toContain('data-el-id');
    expect(html).toContain('break-after: page');
  });
});
describe('pngNamesOf —— 全部页导出时的文件名', () => {
  it('一页也给补零的名字（`-P01`，与多页那套一致）', () => {
    expect(pngNamesOf('未命名', 1)).toEqual(['未命名-P01.png']);
  });

  it('三页：P01 / P02 / P03', () => {
    expect(pngNamesOf('试卷', 3)).toEqual(['试卷-P01.png', '试卷-P02.png', '试卷-P03.png']);
  });

  it('🔴 补零位数**按总页数定** —— 不然文件管理器里会排成 P1、P10、P2', () => {
    const names = pngNamesOf('卷', 12);
    expect(names[0]).toBe('卷-P01.png');
    expect(names[9]).toBe('卷-P10.png');
    expect([...names].sort()).toEqual(names); // 字典序 == 页序
  });

  it('上百页时升到三位', () => {
    const names = pngNamesOf('卷', 120);
    expect(names[0]).toBe('卷-P001.png');
    expect(names[119]).toBe('卷-P120.png');
  });

  it('页号从 1 起、条数正好是页数', () => {
    expect(pngNamesOf('x', 5)).toHaveLength(5);
    expect(pngNamesOf('x', 5)[0]).toContain('-P01');
  });
});
