/** `mimeFor` 的判据——**预览区那一档空白**的根因就在这张表里。
 *
 *  桌面端预览是「拉本地字节 → blob URL → iframe」。blob 的类型跟着这张表走，而 iframe 对
 *  `application/octet-stream` 的处置是**不渲染**（不是报错、不是乱码，是空白/当场变下载）。
 *  所以报表快照改名（`.html` → `.rptw`，后来又改成 `.irt`）时漏了这一处，表现就是
 *  「预览区打不开」，而 `FilePreviewPanel` 那边分支明明走对了。
 *
 *  这一档现在**只有 `.irt`**（外加普通网页与 i 族 `.ick`）：2026-10-09 用户口径
 *  「`'rptw','rpt','docw','pptw'` 这些要直接删除」，那四个后缀连这份名单一起删掉了。 */
import { describe, expect, it } from 'vitest';
import { mimeFor } from './scheme-fetch';

describe('mimeFor：报表快照按 HTML 渲染', () => {
  it('`.irt` 是 text/html（漏了 = 那批报表在预览区里恒空白）', () => {
    expect(mimeFor('新建报表 2.irt')).toBe('text/html');
    expect(mimeFor('说明.html')).toBe('text/html');
    expect(mimeFor('说明.htm')).toBe('text/html');
  });

  it('后缀大小写不敏感', () => {
    expect(mimeFor('报表.IRT')).toBe('text/html');
  });

  it('🔴 删掉的那四个后缀落回 octet-stream（iframe 不再渲染它们 = 预览不显示）', () => {
    for (const n of ['报表.rptw', '报表.rpt', '产品说明.docw', '季度汇报.pptw']) {
      expect(mimeFor(n), n).toBe('application/octet-stream');
    }
  });
});

describe('mimeFor：别的类型照旧、未知落 octet-stream', () => {
  it('图片/pdf/表格/json 各归各的', () => {
    expect(mimeFor('图.png')).toBe('image/png');
    expect(mimeFor('说明.pdf')).toBe('application/pdf');
    expect(mimeFor('销售.xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(mimeFor('报表.json')).toBe('application/json');
  });

  it('未知/无扩展名回退 octet-stream（真正的二进制靠它走下载）', () => {
    expect(mimeFor('报表.dataset')).toBe('application/octet-stream');
    expect(mimeFor('Makefile')).toBe('application/octet-stream');
  });
});
