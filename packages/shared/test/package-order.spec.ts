import { describe, expect, it } from 'vitest';
import { applySubsetOrder } from '../src/index.js';

/** 造一个带市场的套餐视图（只有 id 与 market 参与断言，其余字段无关） */
const pkg = (id: string, market: 'cn' | 'intl') => ({ id, market });
const ids = (list: { id: string }[]) => list.map((p) => p.id);
const readMarket = (list: { id: string; market: string }[], market: string) =>
  list.filter((p) => p.market === market).map((p) => p.id);

describe('applySubsetOrder 子集重排（后台套餐拖拽排序的共享算法）', () => {
  it('全量子集 = 整体按新序重排', () => {
    const all = [pkg('a', 'cn'), pkg('b', 'cn'), pkg('c', 'cn')];
    expect(ids(applySubsetOrder(all, ['c', 'a', 'b']))).toEqual(['c', 'a', 'b']);
  });

  it('子集只动选中元素占据的槽位，未选中的原位不动', () => {
    const all = [pkg('a', 'cn'), pkg('b', 'cn'), pkg('c', 'cn'), pkg('d', 'cn')];
    // 选中 {a(0), c(2)}，倒序 → a 与 c 交换，b(1)/d(3) 不动
    expect(ids(applySubsetOrder(all, ['c', 'a']))).toEqual(['c', 'b', 'a', 'd']);
  });

  it('核心不变量：只重排某个市场的子集，不改变另一市场在 C 端的相对顺序', () => {
    const all = [pkg('A', 'cn'), pkg('B', 'intl'), pkg('C', 'cn'), pkg('D', 'intl')];
    const next = applySubsetOrder(all, ['C', 'A']); // 后台在「中文用户」筛选下把 C 拖到 A 前
    expect(ids(next)).toEqual(['C', 'B', 'A', 'D']);
    expect(readMarket(next, 'cn')).toEqual(['C', 'A']); // 中文用户看到的新序
    expect(readMarket(next, 'intl')).toEqual(['B', 'D']); // 非中文用户原封不动
  });

  it('跨类型共处一个数组时同理：只动本类型槽位', () => {
    const all = [pkg('p1', 'cn'), pkg('l1', 'cn'), pkg('p2', 'cn'), pkg('l2', 'cn')];
    // 积分侧 {p1, p2} 倒序；授权侧 {l1, l2} 各自留在原槽位
    expect(ids(applySubsetOrder(all, ['p2', 'p1']))).toEqual(['p2', 'l1', 'p1', 'l2']);
  });

  it('单元素子集 = 原样返回（值相等）', () => {
    const all = [pkg('a', 'cn'), pkg('b', 'cn')];
    expect(ids(applySubsetOrder(all, ['b']))).toEqual(['a', 'b']);
  });

  it('返回新数组，入参不被改动', () => {
    const all = [pkg('a', 'cn'), pkg('b', 'cn')];
    const next = applySubsetOrder(all, ['b', 'a']);
    expect(next).not.toBe(all);
    expect(ids(all)).toEqual(['a', 'b']);
  });

  it('忽略入参里不存在的 id（服务端已校验，此处只保证不崩、不产生空洞）', () => {
    const all = [pkg('a', 'cn'), pkg('b', 'cn')];
    const next = applySubsetOrder(all, ['b', 'zzz', 'a']);
    expect(ids(next)).toEqual(['b', 'a']);
    expect(next).toHaveLength(2);
  });
});
