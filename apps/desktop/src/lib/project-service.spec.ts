/** 报表快照后缀的三处判据（`kindOf` / `isShareableFile` / `downloadNameOf`）钉在这里。
 *
 *  为什么单给这几个纯函数一份：它们是**后缀改名时最容易漏掉的地方**，而漏了以后都不是报错、
 *  是静默走错分支——
 *  - `kindOf` 决定文件类型（树上的标签、图标、以及预览走哪条路）。漏了 `.irt` 就回落成
 *    `other`，快照点开是一段源码/一句「不支持」，而不是那份报表；
 *  - `isShareableFile` 决定「分享」那一项能不能点。漏了就是**报表的免登录分享当场没了**，
 *    而接收方那侧（web 分享页）认的是文件名后缀，两处必须同时认同一批后缀；
 *  - `downloadNameOf` 决定**交出去时叫什么**（保存框的默认名、打包 zip 里的条目名）。漏了
 *    用户拿到的是 `.irt`：双击打不开、拖进浏览器也不认，而程序这边一切正常。
 *
 *  ⚠️ **2026-10-09 起「存量后缀」这一档整个没了**（用户口径：「`'rptw','rpt','docw','pptw'`
 *  这些要直接删除」）：报表只认 `.irt` 一个后缀，文档/演示两族连同它们的后缀一起删掉。
 *  下面每组都钉了**删掉的那四个一律不认**——它们现在是这套判据的反面，不再是历史包袱。 */
import { describe, expect, it } from 'vitest';
import { downloadNameOf, isShareableFile, kindOf } from './project-service';

/** 2026-10-09 删掉的两族（`.docw`/`.pptw`）与报表存量的两代（`.rptw`/`.rpt`） */
const DELETED = ['销售月报.rptw', '销售月报.rpt', '产品说明.docw', '季度汇报.pptw'];

describe('kindOf：报表快照的后缀', () => {
  it('只有 `.irt` 是 report 一类，大小写不敏感', () => {
    expect(kindOf('销售月报.irt')).toBe('report');
    expect(kindOf('销售月报.IRT')).toBe('report');
  });

  it('🔴 删掉的那四个后缀一律落到 `other`（树上印「其他」、点开也不再走产物那条路）', () => {
    for (const n of DELETED) expect(kindOf(n), n).toBe('other');
    for (const n of ['销售月报.RPTW', '销售月报.RPT', '产品说明.DOCW', '季度汇报.PPTW']) {
      expect(kindOf(n), n).toBe('other'); // 大小写归一之后照样不认
    }
  });

  it('存量 html 快照仍是 html：用户自己放的网页与它同一类，不该被抢成 report', () => {
    expect(kindOf('说明.html')).toBe('html');
    expect(kindOf('说明.htm')).toBe('html');
  });

  it('🔴 i 族返回的是**不带点**的 kind —— `.ick` 存进库就全静默了', () => {
    // 2026-10-07 真机走查逮到的：`extname` 是带点的，直接把它当 kind 还回去，
    // 库里就存下 `.ick`。症状是三处同时错又同时不报错：
    // 树上那行印「其他」、右栏不换成配置面板、预览落到代码编辑器源码视图。
    expect(kindOf('未命名.ick')).toBe('ick');
    // ⚠️ 2026-10-09：`.ixls` / `.ippt` 两族已删（用户口径「删除 ippt/ixls」）——
    // 它们现在落到 `other`（树上印「其他」、点开也不会进画布编辑器）。**历史文件不迁移**，
    // 用户要留就把后缀改回 `.ick` 让它重新姓 iCook。
    expect(kindOf('未命名.ixls')).toBe('other');
    expect(kindOf('未命名.ippt')).toBe('other');
    expect(kindOf('未命名.IDOC')).toBe('other'); // 老后缀不再认（历史的不用管）
    expect(kindOf('未命名.ICK')).toBe('ick'); // 大小写归一仍然认
    // 形近但不是
    expect(kindOf('未命名.ickx')).toBe('other');
    expect(kindOf('ick')).toBe('other');
  });
});

describe('isShareableFile：报表快照能生成免登录链接', () => {
  it('`.irt` 能分享（漏了 = 那批报表的分享入口当场置灰）', () => {
    expect(isShareableFile('销售月报.irt')).toBe(true);
    expect(isShareableFile('销售月报.html')).toBe(true);
    expect(isShareableFile('销售.xlsx')).toBe(true);
  });

  it('🔴 删掉的那四个后缀**不再能分享**（接收方也不认它们了，两处同进同出）', () => {
    for (const n of DELETED) expect(isShareableFile(n), n).toBe(false);
  });

  it('接收方页面渲染不了的格式一律 false（放宽只会造出点开就报错的链接）', () => {
    expect(isShareableFile('销售.xlsm')).toBe(false);
    expect(isShareableFile('报表.json')).toBe(false);
    expect(isShareableFile('报表.dataset')).toBe(false);
    expect(isShareableFile('图.png')).toBe(false);
    // 形近但不是：后缀多一个字少一个字都不算
    expect(isShareableFile('报表.irtx')).toBe(false);
    expect(isShareableFile('报表.rp')).toBe(false);
  });
});

describe('downloadNameOf：交出去时报表快照叫 .html', () => {
  it('当前后缀还原（保存框与 zip 条目都吃这一条）', () => {
    expect(downloadNameOf('新建报表 2.irt')).toBe('新建报表 2.html');
    expect(downloadNameOf('销售月报.IRT')).toBe('销售月报.html');
  });

  it('🔴 删掉的那四个后缀**原样交出去**（不再被当产物、也就没有还原这一说）', () => {
    for (const n of DELETED) expect(downloadNameOf(n), n).toBe(n);
  });

  it('别的文件一个字节都不动（名字与后缀都照旧）', () => {
    expect(downloadNameOf('销售.xlsx')).toBe('销售.xlsx');
    expect(downloadNameOf('报表.json')).toBe('报表.json');
    expect(downloadNameOf('报表.dataset')).toBe('报表.dataset');
    expect(downloadNameOf('图.png')).toBe('图.png');
    expect(downloadNameOf('Makefile')).toBe('Makefile');
    // 名字里的点只换最后那一段（`a.b.irt` → `a.b.html`，中间那个点不动）
    expect(downloadNameOf('a.b.irt')).toBe('a.b.html');
    // 形近但不是（判的是 kindOf，不是子串）
    expect(downloadNameOf('报表.irtx')).toBe('报表.irtx');
    expect(downloadNameOf('irt 说明.txt')).toBe('irt 说明.txt');
  });

  it('存量 .html 快照原样通过——它本来就叫 html，且 kindOf 认不出它（用户网页同类）', () => {
    expect(downloadNameOf('说明.html')).toBe('说明.html');
  });
});
