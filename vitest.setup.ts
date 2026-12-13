/**
 * Vitest 启动前的兼容补丁：Vitest 5 内部用到 `Map.groupBy`（Node 22+）。
 * 仓库要求 Node >= 22，但为了让 Node 20 的开发机也能跑单测，这里做一次最小 polyfill；
 * 已在 Node 22+ 上运行时不会覆盖原生实现。
 */
type GroupByFn = <T, K>(items: Iterable<T>, callbackFn: (item: T, index: number) => K) => Map<K, T[]>;

const MapCtor = Map as unknown as { groupBy?: GroupByFn };

if (typeof MapCtor.groupBy !== 'function') {
  MapCtor.groupBy = function groupBy<T, K>(items: Iterable<T>, callbackFn: (item: T, index: number) => K): Map<K, T[]> {
    const out = new Map<K, T[]>();
    let i = 0;
    for (const item of items) {
      const key = callbackFn(item, i++);
      const bucket = out.get(key);
      if (bucket) bucket.push(item);
      else out.set(key, [item]);
    }
    return out;
  };
}

export {};
