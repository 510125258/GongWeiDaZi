import { describe, expect, it } from 'vitest';
import { basename, dirname, extname, join, stem } from './path';

describe('path.join', () => {
  it('用反斜杠连接并去除空段/undefined', () => {
    expect(join('a', 'b')).toBe('a\\b');
    expect(join('a', '', 'b')).toBe('a\\b');
    expect(join(undefined, 'x')).toBe('x');
    expect(join('a', null as unknown as string, 'b')).toBe('a\\b');
  });
  it('连成后收敛重复反斜杠', () => {
    expect(join('C:\\d', 'e')).toBe('C:\\d\\e');
    expect(join('x\\', 'y')).toBe('x\\y');
  });
});

describe('path.basename / extname / stem / dirname', () => {
  it('按 \\ 或 / 取末段', () => {
    expect(basename('C:\\a\\b.txt')).toBe('b.txt');
    expect(basename('a/b.txt')).toBe('b.txt');
  });
  it('extname 从最后一个点起（首点前缀文件不误判），无点为空', () => {
    expect(extname('a.tar.gz')).toBe('.gz');
    expect(extname('noext')).toBe('');
    expect(extname('.gitignore')).toBe('');
  });
  it('stem 去扩展名（只去最后一段），与 extname 同一条判据', () => {
    expect(stem('销售表.xlsx')).toBe('销售表');
    expect(stem('a.tar.gz')).toBe('a.tar');
    expect(stem('C:\\a\\b.txt')).toBe('b');
    expect(stem('noext')).toBe('noext');
    expect(stem('.gitignore')).toBe('.gitignore');
  });
  it('dirname 截到最后分隔符；无分隔返回自身', () => {
    expect(dirname('C:\\a\\b')).toBe('C:\\a');
    expect(dirname('a/b')).toBe('a');
    expect(dirname('b')).toBe('b');
  });
});
