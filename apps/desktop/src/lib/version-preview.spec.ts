/** 版本预览兜底的单测。
 *
 *  背景：office 版本走原始字节（`@silurus/ooxml`），剩下的报表 .json 与 .html 等
 *  没有 office 查看器，靠这里退化成源码/文档预览。这里钉住的是「哪些格式走兜底、
 *  兜底成什么样、哪些必须原样返回 null」——最后一条同等重要：
 *  兜底不能变成"什么都能预览"的假象。
 */
import { describe, expect, it } from 'vitest';
import { VERSION_TEXT_MAX, fallbackVersionHtml } from './version-preview';

/** 版本文件的真实命名带 8 位前缀：`<uuid前8>-<原文件名>` */
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

describe('fallbackVersionHtml', () => {
  it('HTML 快照原样返回：它是自包含文档，套壳会把自己的 <html>/<style> 变成正文', () => {
    const doc = '<!doctype html><html><body><div id="report">销售月报</div></body></html>';
    expect(fallbackVersionHtml('643491a6-职工信息报表.html', b64(doc))).toBe(doc);
    // 报表快照（`.irt`）走同一条：它是自包含文档，套壳同样会毁掉它
    expect(fallbackVersionHtml('643491a6-职工信息报表.irt', b64(doc))).toBe(doc);
  });

  it('🔴 删掉的那四个后缀返回 null（既不当 HTML 也不当纯文本 ⇒ 版本历史不给预览）', () => {
    // 2026-10-09 用户口径「直接删除」：`.rptw`/`.rpt`/`.docw`/`.pptw` 从那两张名单里一起下去了
    for (const n of ['643491a6-报表.rptw', '643491a6-报表.rpt', '643491a6-说明.docw', '643491a6-汇报.pptw']) {
      expect(fallbackVersionHtml(n, b64('anything')), n).toBeNull();
    }
  });

  it('报表 json 转义后进 <pre>：能看见 refresh.source、chart.type 这些判断依据', () => {
    const json = '{"version":"1.0","refresh":{"source":"职工信息_v3.xlsx"}}';
    const html = fallbackVersionHtml('bc0ea892-报表.json', b64(json));
    expect(html).not.toBeNull();
    expect(html).toContain(`<pre>${json.replace(/</g, '&lt;')}</pre>`);
    expect(html).toContain('职工信息_v3.xlsx');
  });

  it('内容里的 < & > 一律转义（报表名、字段名都是用户输入）', () => {
    const html = fallbackVersionHtml('a.json', b64('{"name":"<A&B>"}'))!;
    expect(html).toContain('&lt;A&amp;B&gt;');
    expect(html).not.toContain('<A&B>');
  });

  it('中文按 UTF-8 解出来（不二次编码成乱码）', () => {
    const html = fallbackVersionHtml('a.txt', b64('部门：所属部门'))!;
    expect(html).toContain('部门：所属部门');
  });

  it('超过上限截断并说明，正文不再原样吐出', () => {
    const long = 'x'.repeat(VERSION_TEXT_MAX + 100);
    const html = fallbackVersionHtml('a.log', b64(long))!;
    expect(html).toContain(String(VERSION_TEXT_MAX));
    expect(html).toContain(`<pre>${'x'.repeat(VERSION_TEXT_MAX)}</pre>`);
    expect(html.length).toBeLessThan(long.length + 1000);
  });

  it('恰好没超上限时不加说明行', () => {
    const html = fallbackVersionHtml('a.txt', b64('x'.repeat(VERSION_TEXT_MAX)))!;
    expect(html).not.toContain('内容过长');
  });

  it('Office / 二进制返回 null：交回调用方报「不支持」而不是假装能预览', () => {
    expect(fallbackVersionHtml('a.xlsx', b64('PK'))).toBeNull();
    expect(fallbackVersionHtml('a.xls', b64('x'))).toBeNull();
    expect(fallbackVersionHtml('a.docx', b64('PK'))).toBeNull();
    expect(fallbackVersionHtml('a.png', b64('x'))).toBeNull();
    expect(fallbackVersionHtml('noext', b64('x'))).toBeNull();
  });
});
