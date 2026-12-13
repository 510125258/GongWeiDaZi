/** i 族（`.ick`）后缀表的钉子。
 *
 *  它是**第二张后缀表**，所以更要钉：这个仓库里「后缀不在那张表里」的坏法**全都不报错**
 *  ——预览区空白、下载拿到一个谁都不认识的后缀、分享页点开就报错。下面这几条分别钉住
 *  「认不认得出」「四个渲染面认不认」「交出去的时候叫什么」，以及**刻意不放行的那一处**。
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_IMAGE_PAD,
  HTML_DOC_EXTS,
  I_CANVAS_KINDS,
  I_CANVAS_KINDS_DEF,
  normalizeImagePad,
  sameImagePad,
  SHAREABLE_EXTS,
  isICanvasExt,
  isICanvasKind,
  isICanvasName,
  isHtmlDocName,
  iCanvasKindOfExt,
  presentationNameOf,
} from '../src/index.js';

describe('认后缀', () => {
  it('成员认得出（ext / name / kind 三条判据）', () => {
    for (const k of I_CANVAS_KINDS) {
      expect(isICanvasExt(k), k).toBe(true);
      expect(isICanvasExt(`.${k}`), k).toBe(true);
      expect(isICanvasName(`未命名.${k}`), k).toBe(true);
      expect(isICanvasKind(k), k).toBe(true);
    }
  });

  it('🔴 iCanvasKindOfExt 返回的是**不带点**的规范值 —— 原样还回入参就是那个真出过的 bug', () => {
    // 客户端的 `extname()` 是带点的。若把入参原样当 kind 存进库，库里就是 `.ick`，
    // 于是树上印「其他」、右栏不换岗，两处都不报错（2026-10-07 首次真机走查逮到）。
    for (const k of I_CANVAS_KINDS) {
      expect(iCanvasKindOfExt(`.${k}`), k).toBe(k);
      expect(iCanvasKindOfExt(k), k).toBe(k);
    }
    expect(iCanvasKindOfExt('.ICK')).toBe('ick'); // 大小写归一
  });

  it('iCanvasKindOfExt 对非 i 族一律 undefined（不是空串、不是入参）', () => {
    expect(iCanvasKindOfExt('docw')).toBeUndefined();
    expect(iCanvasKindOfExt('.xlsx')).toBeUndefined();
    expect(iCanvasKindOfExt('xick')).toBeUndefined();
    expect(iCanvasKindOfExt('')).toBeUndefined();
  });

  it('isICanvasKind **只认不带点的规范形态**（库里存的就是它，认宽了会掩盖写错的存法）', () => {
    expect(isICanvasKind('ick')).toBe(true);
    expect(isICanvasKind('.ick')).toBe(false);
  });

  it('大小写不敏感（后缀一律小写比对），但 kind 是内部枚举、大小写敏感', () => {
    expect(isICanvasExt('ICK')).toBe(true);
    expect(isICanvasName('未命名.ICK')).toBe(true);
    expect(isICanvasKind('ICK')).toBe(false);
  });

  it('首点前缀的名字不算后缀（`.ick` 那份文件没有扩展名），空串也不认', () => {
    expect(isICanvasName('.ick')).toBe(false);
    expect(isICanvasExt('')).toBe(false);
    // 含子串不算——否则 `xick` / `foo.ickx` 都会被认成 i 族
    expect(isICanvasExt('xick')).toBe(false);
    expect(isICanvasName('foo.ickx')).toBe(false);
  });
});

describe('渲染面（漏一个 = 静默空白）', () => {
  it('这个后缀在 HTML_DOC_EXTS 里 —— blob MIME / 预览分支 / 版本渲染 / 分享分支四处共用它', () => {
    for (const k of I_CANVAS_KINDS) expect(HTML_DOC_EXTS, k).toContain(k);
  });

  it('isHtmlDocName 认它们（预览区那个 iframe 靠它选分支）', () => {
    for (const k of I_CANVAS_KINDS) expect(isHtmlDocName(`x.${k}`), k).toBe(true);
  });

  it('交出去时还原成 .html —— 那份文件本身就是一份自包含 HTML 文档', () => {
    for (const k of I_CANVAS_KINDS) {
      expect(presentationNameOf(`月度.${k}`), k).toBe('月度.html');
    }
    // 不带点、带点混着来都只换最后一段
    expect(presentationNameOf('a.b.ick')).toBe('a.b.html');
  });
});

describe('分享：两条路同进同出', () => {
  it('i 族**在** SHAREABLE_EXTS 里（2026-10-09 放开）', () => {
    // 这条原来钉的是「**不在**里」，理由写得很清楚：接收方渲不了的后缀放出去只会造出
    // 「点开就报错」的链接。2026-10-09 核过接收方（`web/SharePreviewPage`）——
    // 它按 `isHtmlDocName` 选分支、blob 一律 `text/html`，i 族与三种快照走**同一条路**，
    // 于是按那条注释说的顺序放开了：先确认接收方渲得了，再进名单，最后回来改这条断言。
    for (const k of I_CANVAS_KINDS) expect(SHAREABLE_EXTS, k).toContain(k);
  });
});

describe('画布行为（面板上已经没有开关了）', () => {
  it('🔴 字段表**整个没了** —— 面板上只剩「选一张图 → 开始转换」', () => {
    // 用户口径 2026-10-07：「右侧 paddleocr 配置参数移除，这个要在服务端配置固定，
    // 不要在前端传，前端只需调用转换获得结果就行」。识别侧的参数归服务端的 `ocrPayloadOf`。
    // 这条断言拦的是「顺手再加一个开关回来」。
    for (const k of I_CANVAS_KINDS) {
      expect(I_CANVAS_KINDS_DEF[k], k).not.toHaveProperty('fields');
    }
  });

  it('`ingest` 那一格整个拆了（它只服务已删的 iExcel / iPPT）', () => {
    // 2026-10-09 用户口径：「删除 ippt/ixls」—— `tablesOnly`（只画表格块）与
    // `oneBlockPerSlide`（一块一页）**只服务那两型**，随它们一起删；导入回到不筛块、不切页。
    for (const k of I_CANVAS_KINDS) {
      expect(I_CANVAS_KINDS_DEF[k], k).not.toHaveProperty('ingest');
    }
  });

  it('菜单名与后缀**故意不同名**（界面上叫「文档」，落盘 `.ick`）', () => {
    // 2026-10-09 用户口径：「把新建 iCook 改成新建文档，右侧面板顶部也显示文档」——
    // 屏上的字来自语言包 `icanvas["new.ick"]`，这里守的是**拉不到语言包时的兜底名**。
    expect(I_CANVAS_KINDS_DEF.ick.label).toBe('文档');
    expect(I_CANVAS_KINDS).toEqual(['ick']);
  });
});

describe('「扩图」四个方向（ICanvasImagePad）', () => {
  it('默认四边都是 1.0 —— 就是我们不再自带任何偏移', () => {
    expect(DEFAULT_IMAGE_PAD).toEqual({ left: 1, right: 1, top: 1, bottom: 1 });
  });

  it('normalizeImagePad：缺项 / 非数 / NaN 一律回 1.0（一个 NaN 就能让整张图不画）', () => {
    expect(normalizeImagePad(undefined)).toEqual(DEFAULT_IMAGE_PAD);
    expect(normalizeImagePad(null)).toEqual(DEFAULT_IMAGE_PAD);
    expect(normalizeImagePad('nope')).toEqual(DEFAULT_IMAGE_PAD);
    expect(normalizeImagePad({ left: NaN, top: 'x' })).toEqual(DEFAULT_IMAGE_PAD);
    expect(normalizeImagePad({ left: 1.2 })).toEqual({ left: 1.2, right: 1, top: 1, bottom: 1 });
  });

  it('normalizeImagePad：夹进 [0.5, 3]（再大就是把邻块整个盖住）', () => {
    expect(normalizeImagePad({ left: 0, right: 99, top: 0.5, bottom: 3 })).toEqual({ left: 0.5, right: 3, top: 0.5, bottom: 3 });
    expect(normalizeImagePad({ left: -5 })).toEqual({ left: 0.5, right: 1, top: 1, bottom: 1 });
  });

  it('数字字符串也认（从 localStorage / 输入框里捞出来的常常是字符串）', () => {
    expect(normalizeImagePad({ left: '1.5' })).toEqual({ left: 1.5, right: 1, top: 1, bottom: 1 });
  });

  it('sameImagePad：逐格比，不做容差', () => {
    expect(sameImagePad(DEFAULT_IMAGE_PAD, { ...DEFAULT_IMAGE_PAD })).toBe(true);
    expect(sameImagePad(DEFAULT_IMAGE_PAD, { ...DEFAULT_IMAGE_PAD, left: 1.01 })).toBe(false);
  });
});
