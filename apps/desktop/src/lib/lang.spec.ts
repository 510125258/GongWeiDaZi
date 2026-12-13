import { describe, expect, it } from 'vitest';
import { isCodeExt, isTextExt, langFor } from './lang';

describe('langFor', () => {
  it('常见扩展 → 编辑器 languageId', () => {
    expect(langFor('a.py')).toBe('python');
    expect(langFor('a.ts')).toBe('typescript');
    expect(langFor('a.json')).toBe('json');
    expect(langFor('a.md')).toBe('markdown');
  });
  it('扩展名大小写不敏感；未知/无扩展 → plaintext', () => {
    expect(langFor('a.PY')).toBe('python');
    expect(langFor('a.unknownext')).toBe('plaintext');
    expect(langFor('Makefile')).toBe('plaintext');
  });
});

describe('isCodeExt', () => {
  it('代码扩展为 true（json/md 单独走其它预览 → false）', () => {
    expect(isCodeExt('a.py')).toBe(true);
    expect(isCodeExt('a.cpp')).toBe(true);
    expect(isCodeExt('a.json')).toBe(false);
    expect(isCodeExt('a.md')).toBe(false);
    expect(isCodeExt('a.txt')).toBe(false);
    expect(isCodeExt('noext')).toBe(false);
  });
});

describe('isTextExt', () => {
  it('代码/标记/纯文本都为 true（版本预览靠它决定能不能退化成源码）', () => {
    expect(isTextExt('a.py')).toBe(true);
    expect(isTextExt('report.json')).toBe(true);
    expect(isTextExt('a.html')).toBe(true);
    // 报表快照的专用后缀：点开看源码时也得当 HTML，不能掉进 plaintext。
    // ⚠️ 2026-10-09 起只剩 `.irt`——`.rptw`/`.rpt`/`.docw`/`.pptw` 随那两族一起删了，见下一条
    expect(isTextExt('a.irt')).toBe(true);
    expect(isTextExt('a.md')).toBe(true);
    expect(isTextExt('a.txt')).toBe(true);
    expect(isTextExt('a.log')).toBe(true);
  });
  it('🔴 删掉的那四个后缀不再当文本/源码（版本预览那条退路也一起关了）', () => {
    for (const n of ['a.rptw', 'a.rpt', 'a.docw', 'a.pptw']) expect(isTextExt(n), n).toBe(false);
  });
  it('Office 与二进制为 false（交回 sidecar / 照旧报不支持）', () => {
    expect(isTextExt('a.xlsx')).toBe(false);
    expect(isTextExt('a.png')).toBe(false);
    expect(isTextExt('a.zip')).toBe(false);
    expect(isTextExt('noext')).toBe(false);
  });
});
