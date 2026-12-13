/**
 * 收工扫描的判据：**哪些算产出**。
 *
 * 这类"哪些文件算数"的规则最容易两头都错：漏了会把中间物当产出落进项目树（用户看到一堆垃圾），
 * 多滤了会把真产出丢掉（用户以为 AI 没干活）。所以逐条钉住，且每条都对应一个**踩过的**坑。
 */
import { describe, expect, it } from 'vitest';
import { listWorkspaceOutputs, type LandFs } from './agent-land';

/** 内存目录树：path → 文件大小；目录用 null 表示。 */
function memFs(tree: Record<string, number | null>): LandFs {
  const norm = (p: string) => p.replace(/\//g, '\\');
  return {
    async listDir(path) {
      const base = norm(path).replace(/\\$/, '');
      // ⚠️ **真实语义照抄 Rust 的 `fs::list_dir`**：**递归、且只回文件**（目录往下走、自己不进结果），
      //    空目录回 `[]`，给的是文件路径就报错。
      //    🔴 这一段原来是「只回直接子项」——**夹具与实现一起错**，于是单测全绿、
      //    而真机上（2026-10-02）相对路径被拍平、`inputs/` 的跳过永不触发、一个产出都不落。**假绿的典型**。
      if (tree[base] !== undefined && tree[base] !== null) throw new Error('not a directory');
      const kids = Object.keys(tree)
        .map(norm)
        .filter((k) => k.startsWith(`${base}\\`) && tree[k] !== null) // 只回**文件**（目录自己不进结果）
      if (kids.length) return kids;
      if (tree[base] === null) return []; // 空目录
      throw new Error('not a directory');
    },
    async stat(path) {
      const v = tree[norm(path)];
      if (typeof v !== 'number') throw new Error('not a file');
      return [v, 0];
    },
  };
}

const WS = 'F:\\ws';

describe('收工扫描（listWorkspaceOutputs）', () => {
  it('根目录的普通文件算产出，带大小', async () => {
    const fs = memFs({ 'F:\\ws\\汇总.xlsx': 1234 });
    expect(await listWorkspaceOutputs(fs, WS)).toEqual([{ relPath: '汇总.xlsx', size: 1234 }]);
  });

  it('★ `inputs/` 与 `templates/` 不算产出（那是备料区，不是 AI 做的）', async () => {
    const fs = memFs({
      'F:\\ws\\inputs\\数据.xlsx': 10,
      'F:\\ws\\templates\\模板.xlsx': 20,
      'F:\\ws\\真产出.xlsx': 30,
    });
    expect(await listWorkspaceOutputs(fs, WS)).toEqual([{ relPath: '真产出.xlsx', size: 30 }]);
  });

  it('★ **草稿目录不算产出**（`work/`/`tmp/`/`temp/`）：模型把中间产物写在那儿，用户要的是产出不是过程垃圾', async () => {
    const fs = memFs({
      'F:\\ws\\work\\ocr_结果.txt': 10,
      'F:\\ws\\tmp\\中间.png': 20,
      'F:\\ws\\outputs\\问卷.docx': 30,
    });
    expect(await listWorkspaceOutputs(fs, WS)).toEqual([{ relPath: 'outputs/问卷.docx', size: 30 }]);
  });

  it('★ `__pycache__` 与 `*.pyc` 不算（随包 Python 一跑就生成，今天已坑过一次）', async () => {
    const fs = memFs({
      'F:\\ws\\__pycache__\\mod.cpython-314.pyc': 5,
      'F:\\ws\\tmp.pyc': 5,
      'F:\\ws\\报告.docx': 40,
    });
    expect(await listWorkspaceOutputs(fs, WS)).toEqual([{ relPath: '报告.docx', size: 40 }]);
  });

  it('点开头的（.git / .DS_Store）不算', async () => {
    const fs = memFs({
      'F:\\ws\\.git\\config': 1,
      'F:\\ws\\.DS_Store': 1,
      'F:\\ws\\好文件.txt': 7,
    });
    expect(await listWorkspaceOutputs(fs, WS)).toEqual([{ relPath: '好文件.txt', size: 7 }]);
  });

  it('子目录里的产出要收，相对路径用 `/` 且带目录', async () => {
    const fs = memFs({
      'F:\\ws\\out\\报表.html': 100,
      'F:\\ws\\out\\deep\\数据.json': 200,
    });
    const got = (await listWorkspaceOutputs(fs, WS)).map((o) => o.relPath).sort();
    expect(got).toEqual(['out/deep/数据.json', 'out/报表.html']);
  });

  it('目录本身不进结果；空目录不占位', async () => {
    const fs = memFs({ 'F:\\ws\\空目录': null });
    expect(await listWorkspaceOutputs(fs, WS)).toEqual([]);
  });

  it('读不了的目录不炸（收工不该因为一个坏目录整轮失败）', async () => {
    const fs: LandFs = {
      async listDir() {
        throw new Error('boom');
      },
      async stat() {
        throw new Error('boom');
      },
    };
    await expect(listWorkspaceOutputs(fs, WS)).resolves.toEqual([]);
  });
});
