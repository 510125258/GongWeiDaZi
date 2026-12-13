/**
 * 备料：把选中的文件按**目录分区**拷进会话工作区。
 *
 * 判据是"**实际落盘的名字**"与"返回给模型的名字"一致——不一致的话模型会说"处理 inputs/foo.xlsx"，
 * 而盘上叫 `foo (2).xlsx`，两边对不上（这类错在模型端看不出来，只会悄悄体现在产出里）。
 */
import { describe, expect, it } from 'vitest';
import { IPC_STAGE_FS, clearWorkspace, describeStaged, languageRule, stageInputs, type StageFs } from './agent-stage';
import type { ProjectGroup } from '@gongweidazi/shared';

/** 内存文件系统：只记「谁被拷到了哪」，判据足够。 */
function memFs(): StageFs & { files: Map<string, string>; dirs: Set<string> } {
  const files = new Map<string, string>(); // 目标路径 → 源路径
  const dirs = new Set<string>();
  return {
    files,
    dirs,
    async copyFile(src, dst) {
      files.set(dst.replace(/\//g, '\\'), src);
    },
    async mkdir(path) {
      dirs.add(path.replace(/\//g, '\\'));
    },
    async exists(path) {
      const p = path.replace(/\//g, '\\');
      return dirs.has(p) || [...files.keys()].some((f) => f.startsWith(`${p}\\`));
    },
    /** 只回**直接子项**（与 ipc-fs 的 listDir 语义一致：返回完整路径） */
    async listDir(path) {
      const BS = String.fromCharCode(92);
      const p = path.replace(/\//g, BS).replace(new RegExp(BS + '+$'), '');
      const out = new Set<string>();
      for (const d of dirs) {
        if (d.startsWith(p + BS)) out.add(p + BS + d.slice(p.length + 1).split(BS)[0]);
      }
      for (const f of files.keys()) {
        if (f.startsWith(p + BS) && !f.slice(p.length + 1).includes(BS)) out.add(f);
      }
      return [...out];
    },
    async deleteFile(path) {
      const BS = String.fromCharCode(92);
      const p = path.replace(/\//g, BS);
      files.delete(p);
      for (const f of [...files.keys()]) if (f.startsWith(p + BS)) files.delete(f);
      for (const d of [...dirs]) if (d === p || d.startsWith(p + BS)) dirs.delete(d);
    },
  };
}

const groups: ProjectGroup[] = [
  { id: 'g1', name: '一季度', parentId: undefined } as ProjectGroup,
  { id: 'g2', name: '一季度', parentId: undefined } as ProjectGroup,
];

describe('备料（stageInputs）', () => {
  it('普通文件进 inputs/，模板进 templates/（**目录名就是给模型的语义**）', async () => {
    const fs = memFs();
    const r = await stageInputs(fs, {
      workspace: 'F:\\ws',
      groups: [],
      templateIds: ['t1'],
      files: [
        { id: 'f1', name: '数据.xlsx', path: 'D:\\p\\数据.xlsx' },
        { id: 't1', name: '模板.xlsx', path: 'D:\\p\\模板.xlsx' },
      ],
    });
    expect(r).toEqual({ inputs: ['数据.xlsx'], templates: ['模板.xlsx'] });
    expect([...fs.files.keys()].sort()).toEqual(['F:\\ws\\inputs\\数据.xlsx', 'F:\\ws\\templates\\模板.xlsx']);
  });

  it('不同分组的同名文件靠**分组路径前缀**区分（否则模型分不清是哪一份）', async () => {
    const fs = memFs();
    const diffGroups: ProjectGroup[] = [
      { id: 'g1', name: '一季度', parentId: undefined } as ProjectGroup,
      { id: 'g2', name: '二季度', parentId: undefined } as ProjectGroup,
    ];
    const r = await stageInputs(fs, {
      workspace: 'F:\\ws',
      groups: diffGroups,
      files: [
        { id: 'a', name: '明细.xlsx', path: 'D:\\p\\a.xlsx', group: 'g1' },
        { id: 'b', name: '明细.xlsx', path: 'D:\\p\\b.xlsx', group: 'g2' },
      ],
    });
    // 两条都保留原名——靠**前缀**区分来源，而不是把名字改乱
    expect(r.inputs).toEqual(['一季度/明细.xlsx', '二季度/明细.xlsx']);
    // 子目录要真的建出来
    expect(fs.files.has('F:\\ws\\inputs\\一季度\\明细.xlsx')).toBe(true);
    expect(fs.files.has('F:\\ws\\inputs\\二季度\\明细.xlsx')).toBe(true);
  });

  it('前缀也相同（同名分组）时再追加 (2)——不能出现两条同名', async () => {
    const fs = memFs();
    const r = await stageInputs(fs, {
      workspace: 'F:\\ws',
      groups, // 两个都叫「一季度」
      files: [
        { id: 'a', name: '明细.xlsx', path: 'D:\\p\\a.xlsx', group: 'g1' },
        { id: 'b', name: '明细.xlsx', path: 'D:\\p\\b.xlsx', group: 'g2' },
      ],
    });
    expect(r.inputs).toEqual(['一季度/明细.xlsx', '一季度/明细 (2).xlsx']);
  });

  it('返回的名字与**实际落盘**逐字一致（两处不一致会让模型指错文件）', async () => {
    const fs = memFs();
    const r = await stageInputs(fs, {
      workspace: 'F:/ws',
      groups: [],
      files: [
        { id: 'a', name: 'x.xlsx', path: 'D:\\p\\1.xlsx' },
        { id: 'b', name: 'x.xlsx', path: 'D:\\p\\2.xlsx' },
      ],
    });
    // 目标盘路径（含 (2) 那条）都要在
    const landed = [...fs.files.keys()].map((p) => p.replace('F:\\ws\\inputs\\', ''));
    expect(landed.sort()).toEqual([...r.inputs].sort());
    expect(r.inputs).toContain('x (2).xlsx');
  });

  it('重复备料是幂等的：同名目标覆盖，不堆出 (2)/(3)', async () => {
    const fs = memFs();
    const opts = {
      workspace: 'F:\\ws',
      groups: [],
      files: [{ id: 'a', name: 'x.xlsx', path: 'D:\\p\\1.xlsx' }],
    };
    const first = await stageInputs(fs, opts);
    const second = await stageInputs(fs, { ...opts, files: [{ id: 'a', name: 'x.xlsx', path: 'D:\\p\\2.xlsx' }] });
    expect(second).toEqual(first);
    expect(fs.files.size).toBe(1);
  });

  it('清单文案把两个分区讲清楚（模板明说"它本身不是待处理数据"）', () => {
    const text = describeStaged({ inputs: ['a.xlsx'], templates: ['t.xlsx'] });
    expect(text).toContain('inputs/');
    expect(text).toContain('templates/');
    expect(text).toContain('不是待处理数据');
  });

  it('没选文件时不建目录、返回空', async () => {
    const fs = memFs();
    const r = await stageInputs(fs, { workspace: 'F:\\ws', groups: [], files: [] });
    expect(r).toEqual({ inputs: [], templates: [] });
    expect(fs.files.size).toBe(0);
    expect(fs.dirs.size).toBe(0);
  });

  it('IPC_STAGE_FS 是 ipc-fs 那套（真机走这条）', () => {
    expect(typeof IPC_STAGE_FS.copyFile).toBe('function');
    expect(typeof IPC_STAGE_FS.listDir).toBe('function');
  });
});

describe('每轮开工先清空工作区（clearWorkspace）', () => {
  it('上一轮的 inputs 副本 + AI 自己的产出都清掉，**工作区目录本身留着**', async () => {
    const BS = String.fromCharCode(92);
    const fs = memFs();
    const ws = `F:${BS}ws`;
    await fs.mkdir(ws);
    await stageInputs(fs, {
      workspace: ws,
      groups: [],
      files: [{ id: 'a', name: '上轮选中的表.xlsx', path: `F:${BS}p${BS}a.xlsx` }],
    });
    // 上一轮 AI 的产出（收工已落项目树，这份副本还在工作区里）
    await fs.copyFile(`F:${BS}out${BS}报表.xlsx`, `${ws}${BS}报表.xlsx`);

    await clearWorkspace(fs, ws);

    expect([...fs.files.keys()]).toEqual([]);
    expect(await fs.exists(ws)).toBe(true); // cwd 还在——dsh 进程正指着它
  });

  it('清完再备料：工作区里只剩**这一轮**选中的文件（"没选文件就处理了刚生成的"从此不可能）', async () => {
    const BS = String.fromCharCode(92);
    const fs = memFs();
    const ws = `F:${BS}ws`;
    await fs.mkdir(ws);
    await stageInputs(fs, { workspace: ws, groups: [], files: [{ id: 'a', name: '上轮.xlsx', path: `F:${BS}p${BS}a.xlsx` }] });
    await clearWorkspace(fs, ws);
    const r = await stageInputs(fs, { workspace: ws, groups: [], files: [{ id: 'b', name: '本轮.docx', path: `F:${BS}p${BS}b.docx` }] });

    expect(r.inputs).toEqual(['本轮.docx']);
    expect([...fs.files.keys()]).toEqual([`${ws}${BS}inputs${BS}本轮.docx`]);
  });
});

describe('交给模型的清单里，那条"必须先选文件"的规矩恒在', () => {
  it('**没勾选任何文件时也要说话**（那正是最需要它的时刻：模型手上空空，而它刚造过文件）', () => {
    const t = describeStaged({ inputs: [], templates: [] });
    expect(t).toContain('没有勾选任何文件');
    expect(t).toContain('只装**这一轮**加进来的文件');
    // 指路要指对地方：加文件的地方是 **AI 面板下方的「添加文件」**，不是左侧目录树的勾选
    expect(t).toContain('添加文件');
    expect(t).toContain('别自己重建');
  });

  it('勾选了文件时，清单 + 同一套规矩', () => {
    const t = describeStaged({ inputs: ['报销单.docx'], templates: [] });
    expect(t).toContain('inputs/报销单.docx');
    expect(t).toContain('别自己重建');
  });
});

describe('回复语言的规矩（languageRule）', () => {
  it('**过程里的说明也要点名**（真机：最终答复是中文，过程那句却是英文「I will start by loading…」）', () => {
    const t = languageRule('zh-CN');
    expect(t).toContain('过程里的说明');
    expect(t).toContain('最终答复');
  });

  it('默认跟界面语言走', () => {
    expect(languageRule('zh-CN')).toContain('简体中文');
    expect(languageRule('en-US')).toContain('English');
  });

  it('**同一句里必须写清"用户点名换语言就按他说的来"**——只写默认那一半，用户说「用英文回答」会被当耳旁风', () => {
    const t = languageRule('zh-CN');
    expect(t).toContain('用户');
    expect(t).toContain('按他说的来');
  });

  it('拿不到语言就不写这一段（宁可不写，也不写句半截话）', () => {
    expect(languageRule(undefined)).toBe('');
    expect(languageRule('')).toBe('');
  });
});
