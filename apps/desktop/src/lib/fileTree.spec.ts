import { describe, expect, it } from 'vitest';
import type { ProjectFileItem, ProjectGroup } from '@gongweidazi/local-api';
import { buildFileTree, pruneFileTree, sortedChildren } from './fileTree';

/** 最小夹具：只给实现真正读取的字段，其余以类型断言补齐 */
function file(id: string, name: string, group?: string): ProjectFileItem {
  return { id, name, kind: 'excel', size: 1, status: 'ready', group } as unknown as ProjectFileItem;
}
function group(id: string, name: string, parentId?: string): ProjectGroup {
  return { id, name, parentId } as unknown as ProjectGroup;
}

const GROUPS = [
  group('g1', '组1'),
  group('g2', '子组', 'g1'),
  group('g3', '空组'),
];
const FILES = [
  file('fr', '销售表.xlsx'), // 根级
  file('fo', '孤儿.xlsx', 'nope'), // 分组不存在 → 归根显示
  file('fa', '明细.csv', 'g1'),
  file('fb', '汇总.txt', 'g2'),
];

const keys = (nodes: { key: string }[]): string[] => nodes.map((n) => n.key);
const childByKey = (nodes: { key: string; children?: unknown[] }[], key: string) => nodes.find((n) => n.key === key) as { key: string; children: { key: string; children?: { key: string }[] }[] };

describe('buildFileTree（无关键字）', () => {
  it('根级=无分组文件+孤儿文件+根级分组；分组递归嵌套', () => {
    const tree = buildFileTree(GROUPS, FILES);
    expect(keys(tree)).toEqual(['f:fr', 'f:fo', 'g:g1', 'g:g3']);
    const g1 = childByKey(tree, 'g:g1');
    expect(keys(g1.children)).toEqual(['f:fa', 'g:g2']);
    expect(keys(childByKey(g1.children, 'g:g2').children)).toEqual(['f:fb']);
  });
  it('空分组放占位节点（非 leaf，可拖入）', () => {
    const g3 = childByKey(buildFileTree(GROUPS, FILES), 'g:g3');
    expect(g3.children).toHaveLength(1);
    expect(g3.children[0].key).toBe('ph:g3');
  });
});

describe('buildFileTree（关键字过滤）', () => {
  it('只保留命中的文件并裁剪无命中祖先', () => {
    const tree = buildFileTree(GROUPS, FILES, '汇总');
    expect(keys(tree)).toEqual(['g:g1']);
    const g2 = childByKey(childByKey(tree, 'g:g1').children, 'g:g2');
    expect(keys(g2.children)).toEqual(['f:fb']);
  });
  it('关键字全不命中 → 空树', () => {
    expect(buildFileTree(GROUPS, FILES, '不存在xyz')).toEqual([]);
  });
});

describe('pruneFileTree（选择器那面剪掉的）', () => {
  it('空分组整条去掉（连它那个 `__empty__` 占位一起）', () => {
    const tree = pruneFileTree(buildFileTree(GROUPS, FILES));
    expect(keys(tree)).toEqual(['f:fr', 'f:fo', 'g:g1']);
    const g1 = childByKey(tree, 'g:g1');
    expect(keys(g1.children)).toEqual(['f:fa', 'g:g2']);
  });
  it('只有空分组的一棵树剪成空的', () => {
    expect(pruneFileTree(buildFileTree([group('gx', '空')], []))).toEqual([]);
  });
  it('**不剪非空分组的子节点**：文件一个不少、顺序不动（`buildFileTree` 的排法原样留着）', () => {
    const tree = pruneFileTree(buildFileTree(GROUPS, FILES));
    const ids: string[] = [];
    const walk = (nodes: { key: string; children?: unknown[] }[]) => {
      for (const n of nodes as unknown as { key: string; data: { kind: string; id: string }; children?: { key: string; data: { kind: string; id: string } }[] }[]) {
        if (n.data.kind === 'file') ids.push(n.data.id);
        else walk(n.children ?? []);
      }
    };
    walk(tree);
    expect(ids).toEqual(['fr', 'fo', 'fa', 'fb']);
  });
});

describe('sortedChildren', () => {
  it('根级直接子项含孤儿分组引用文件（不因文件不可见而吞）', () => {
    const kids = sortedChildren(undefined, GROUPS, FILES);
    const fileRefs = kids.filter((k) => k.kind === 'file').map((k) => (k.ref as ProjectFileItem).id);
    const groupRefs = kids.filter((k) => k.kind === 'group').map((k) => (k.ref as ProjectGroup).id);
    expect(fileRefs).toEqual(['fr', 'fo']);
    expect(groupRefs).toEqual(['g1', 'g3']);
  });
  it('有 order 时文件/分组混排按 order 升序，无 order 置尾', () => {
    const ordered = [group('og', '有序组', undefined)];
    const withOrder = [
      file('z', '有顺序.xlsx'),
      file('a', '无顺序.xlsx'),
    ];
    (withOrder[0] as unknown as { order?: number }).order = 1;
    (ordered[0] as unknown as { order?: number }).order = 2;
    // 根级既有分组又有文件：文件 z(order1) 与 分组 og(order2) 按 order 排，无 order 的 a 置尾
    const kids = sortedChildren(undefined, ordered, withOrder);
    expect(kids.map((k) => (k.ref as { id: string }).id)).toEqual(['z', 'og', 'a']);
  });
});
