/** 我的报表页纯逻辑的单测。
 *
 *  钉住三条容易「顺手改坏」的判据：**行的键含分组**——项目里同名报表落在不同会话分组时是两行，
 *  合并成一行会把两条独立报表的元数据（最近更新/大小）混在一起；
 *  **预览优先 `.html` 快照而不是 `.json`**——后者只是定义，给不了图；
 *  **时间线按批次号归并**——几件产物是依次拍的，靠秒级时间戳会把同一轮读成两条；
 *  **成对判据不按名字后缀猜**——定义 json 收进 html 那一行，凭的是 run 真实的产出清单。
 */
import { describe, expect, it } from 'vitest';
import type { ProjectRecord, RunRecord } from '@gongweidazi/shared';
import type { FileVersion } from './file-versions';
import type { ReportRunIndex } from './report-actions';
import {
  artifactKindOf,
  artifactRefOf,
  buildTimeline,
  collectReportRows,
  pairReportTreeArtifacts,
  previewSourceOf,
  reportStem,
  type ArtifactKind,
  type ReportArtifact,
  type ReportRow,
} from './report-rows';

const run = (id: string, createdAt: string): RunRecord =>
  ({ id, projectId: 'p1', status: 'done', inputFileIds: [], outputs: [], createdAt }) as unknown as RunRecord;

const file = (id: string, name: string, group?: string) =>
  ({ id, name, group, path: `/f/${name}`, size: 1 }) as ProjectRecord['files'][number];

const project = (
  files: ProjectRecord['files'],
  groups: { id: string; name: string; parentId?: string }[] = [],
): ProjectRecord => ({ id: 'p1', name: '示例项目', files, groups } as unknown as ProjectRecord);

/** 建 run 索引：fileId → 产出它的 run */
const index = (pairs: [string, RunRecord][]): ReportRunIndex => new Map(pairs);

describe('reportStem / artifactKindOf', () => {
  it('主名取最后一个点之前，名字里的点保留', () => {
    expect(reportStem('销售.报表.json')).toBe('销售.报表');
    expect(reportStem('无扩展名')).toBe('无扩展名');
  });

  it('认产物三件（json / html / dataset），大小写不敏感；其余一律不是报表产物', () => {
    expect(artifactKindOf('报表.JSON')).toBe('json');
    expect(artifactKindOf('报表.Html')).toBe('html');
    expect(artifactKindOf('报表.dataset')).toBe('dataset');
    // 遗留的 .xlsx 已退役：不再算报表产物，也就不再出现在「我的报表」页
    expect(artifactKindOf('报表.xlsx')).toBeUndefined();
    expect(artifactKindOf('报表.txt')).toBeUndefined();
    expect(artifactKindOf('报表')).toBeUndefined();
    // 点开头 = 隐藏文件，不是扩展名
    expect(artifactKindOf('.json')).toBeUndefined();
  });

  it('快照那一件认报表专用后缀（`.irt`，大小写不敏感）', () => {
    expect(artifactKindOf('报表.IRT')).toBe('html');
    expect(artifactKindOf('报表.irt')).toBe('html');
    // ⚠️ 2026-10-09：原来这里还钉着 `.rptw`/`.rpt`（两次改后缀前的存量）与 `.html` 三个后缀。
    // 那三个已从表里删掉（用户口径「这些要直接删除」），今天**一个都不再是「快照那一件」**。
    // ⚠️ `.html` 例外：它照样回到 'html' —— 那是**通用网页**那一档，不是报表身份
    //    （它与用户自己放的网页同形，见 `artifact-kinds` 的 `pairExts` 那条注释）。
    for (const n of ['报表.RPTW', '报表.rptw', '报表.RPT', '报表.rpt']) {
      expect(artifactKindOf(n), n).toBeUndefined();
    }
    expect(artifactKindOf('报表.html')).toBe('html');
  });
});

describe('collectReportRows', () => {
  it('三件产物合成一行，按 json → html → dataset 排', () => {
    const rows = collectReportRows([
      {
        project: project([file('a', '报表.dataset'), file('b', '报表.json'), file('c', '报表.html')]),
        runIndex: index([
          ['a', run('r1', '2026-09-17T01:00:00.000Z')],
          ['b', run('r1', '2026-09-17T01:00:00.000Z')],
          ['c', run('r1', '2026-09-17T01:00:00.000Z')],
        ]),
      },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('报表');
    expect(rows[0].artifacts.map((a) => a.kind)).toEqual(['json', 'html', 'dataset']);
  });

  it('缺一件就只记有的那几件（降级跳过物化时就没有 dataset）', () => {
    const rows = collectReportRows([
      { project: project([file('a', '报表.json')]), runIndex: index([['a', run('r1', '2026-09-17T01:00:00.000Z')]]) },
    ]);
    expect(rows[0].artifacts.map((a) => a.kind)).toEqual(['json']);
  });

  it('树里只有遗留的 .xlsx 时这一行不出现（那一件已退役，不再参与聚合）', () => {
    const rows = collectReportRows([
      { project: project([file('a', '报表.xlsx')]), runIndex: index([['a', run('r1', '2026-09-17T01:00:00.000Z')]]) },
    ]);
    expect(rows).toHaveLength(0);
  });

  it('不在 run 索引里的文件不算报表产物——不能靠扩展名猜', () => {
    const rows = collectReportRows([
      {
        project: project([file('a', '报表.json'), file('x', '随便.json')]),
        runIndex: index([['a', run('r1', '2026-09-17T01:00:00.000Z')]]),
      },
    ]);
    expect(rows[0].artifacts.map((a) => a.fileId)).toEqual(['a']);
  });

  it('不同分组里的同名报表是两行（真机上就有两份「刷新验证报表」）', () => {
    const rows = collectReportRows([
      {
        project: project([file('a', '报表.json', 'g1'), file('b', '报表.json', 'g2')], [
          { id: 'g1', name: '会话甲' },
          { id: 'g2', name: '会话乙' },
        ]),
        runIndex: index([
          ['a', run('r1', '2026-09-17T01:00:00.000Z')],
          ['b', run('r2', '2026-09-17T02:00:00.000Z')],
        ]),
      },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.groupName).sort()).toEqual(['会话甲', '会话乙'].sort());
    // 最近动过的排前面
    expect(rows[0].groupName).toBe('会话乙');
  });

  it('三件套被历次 run 分别引用时，最近更新取最新的那个 run', () => {
    const rows = collectReportRows([
      {
        project: project([file('a', '报表.json'), file('c', '报表.html')]),
        runIndex: index([
          ['a', run('r2', '2026-09-17T05:00:00.000Z')],
          ['c', run('r1', '2026-09-17T01:00:00.000Z')],
        ]),
      },
    ]);
    expect(rows[0].updatedAt).toBe('2026-09-17T05:00:00.000Z');
  });

  it('文件已从树里删掉就不计；产物全没了整行不出现', () => {
    const rows = collectReportRows([
      {
        project: project([file('a', '报表.json')]),
        runIndex: index([
          ['a', run('r1', '2026-09-17T01:00:00.000Z')],
          ['gone', run('r1', '2026-09-17T01:00:00.000Z')],
        ]),
      },
      { project: { ...project([]), id: 'p2' } as ProjectRecord, runIndex: index([['gone', run('r1', '2026-09-17T01:00:00.000Z')]]) },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].projectId).toBe('p1');
  });

  it('分组名给全路径（会话分组可嵌套）', () => {
    const rows = collectReportRows([
      {
        project: project([file('a', '报表.json', 'child')], [
          { id: 'root', name: '一期' },
          { id: 'child', name: '九月', parentId: 'root' },
        ]),
        runIndex: index([['a', run('r1', '2026-09-17T01:00:00.000Z')]]),
      },
    ]);
    expect(rows[0].groupName).toBe('一期/九月');
  });

  it('分组已被删时分组名为空（页面显示「根目录」）', () => {
    const rows = collectReportRows([
      { project: project([file('a', '报表.json', 'gone')]), runIndex: index([['a', run('r1', '2026-09-17T01:00:00.000Z')]]) },
    ]);
    expect(rows[0].groupName).toBe('');
  });
});

describe('previewSourceOf', () => {
  const rowOf = (...names: string[]): ReportRow => {
    const files = names.map((n, i) => file(`f${i}`, n));
    const runs = index(names.map((_, i) => [`f${i}`, run('r1', '2026-09-17T01:00:00.000Z')]) as [string, RunRecord][]);
    return collectReportRows([{ project: project(files), runIndex: runs }])[0];
  };

  it('产物齐全时挑 .html 快照，不是排在 artifacts[0] 的 .json', () => {
    const row = rowOf('报表.json', '报表.html', '报表.dataset');
    expect(row.artifacts[0].kind).toBe('json');
    expect(previewSourceOf(row)).toMatchObject({ source: 'snapshot', artifact: { kind: 'html' } });
  });

  it('没有快照就退到 .json 定义，按源码看', () => {
    expect(previewSourceOf(rowOf('报表.json', '报表.dataset'))).toMatchObject({ source: 'source', artifact: { kind: 'json' } });
  });

  it('取**当前那个后缀**那一份（老后缀已删，认不出的不再进候选）', () => {
    // ⚠️ 2026-10-09：这条原来叫「三个后缀都在时取 .rptw 那一份，不取不再更新的 .rpt/.html」——
    // 那三个后缀排先后顺序的前提（同一个角色有两代）今天不存在了：表里只剩 `.irt`。
    // 留下的纪律是同一条：**认得出的那一份赢**，认不出的根本不进候选。
    const row = rowOf('报表.json', '报表.html', '报表.rpt', '报表.irt', '报表.dataset');
    expect(previewSourceOf(row)).toMatchObject({ source: 'snapshot', artifact: { name: '报表.irt' } });
  });
});

describe('buildTimeline', () => {
  const art = (kind: ArtifactKind): ReportArtifact => ({
    fileId: `${kind}-id`,
    name: `报表.${kind}`,
    kind,
    family: 'report',
    path: `/f/报表.${kind}`,
    size: 1,
  });

  let seq = 0;
  const ver = (ts: string, rest: Partial<FileVersion> = {}): FileVersion => ({
    id: `v${(seq += 1)}`,
    ts,
    size: 1,
    source: 'ai-main',
    file: `${(seq += 1)}.json`,
    ...rest,
  });

  it('同一批次的三件套归成一条——各自跨了秒也算同一轮', () => {
    const t = buildTimeline([
      { artifact: art('dataset'), versions: [ver('2026-09-17T03:47:20.100Z', { batchId: 'r1' })] },
      { artifact: art('html'), versions: [ver('2026-09-17T03:47:21.400Z', { batchId: 'r1' })] },
      { artifact: art('json'), versions: [ver('2026-09-17T03:47:22.900Z', { batchId: 'r1' })] },
    ]);
    expect(t).toHaveLength(1);
    // 条目的时刻取这批里最新的那个，产物按 ARTIFACT_ORDER 排
    expect(t[0].ts).toBe('2026-09-17T03:47:22.900Z');
    expect(t[0].refs.map((r) => r.artifact.kind)).toEqual(['json', 'html', 'dataset']);
  });

  it('老条目没有批次号：同秒归一条、跨秒就是两条（钉住这个已知的退化）', () => {
    const same = buildTimeline([
      { artifact: art('json'), versions: [ver('2026-09-17T03:47:20.100Z')] },
      { artifact: art('dataset'), versions: [ver('2026-09-17T03:47:20.900Z')] },
    ]);
    expect(same).toHaveLength(1);

    const split = buildTimeline([
      { artifact: art('json'), versions: [ver('2026-09-17T03:47:20.900Z')] },
      { artifact: art('dataset'), versions: [ver('2026-09-17T03:47:21.100Z')] },
    ]);
    expect(split).toHaveLength(2);
    // 不丢版本：拆成两条也各自带着自己那件的版本
    expect(split.flatMap((e) => e.refs)).toHaveLength(2);
  });

  it('出处从这批里任一产物取到；三件都没有就留空（回滚前留的那版就没有）', () => {
    const prov = { kind: 'refresh', detail: '职工信息.xlsx' } as const;
    const t = buildTimeline([
      { artifact: art('json'), versions: [ver('2026-09-17T03:47:20.000Z', { batchId: 'r1', prov })] },
      { artifact: art('dataset'), versions: [ver('2026-09-17T03:47:20.500Z', { batchId: 'r1' })] },
    ]);
    expect(t[0].prov).toEqual(prov);

    const bare = buildTimeline([{ artifact: art('json'), versions: [ver('2026-09-17T03:47:20.000Z', { batchId: 'r2' })] }]);
    expect(bare[0].prov).toBeUndefined();
  });

  it('最近的一批在最前，批次之间不串味', () => {
    const t = buildTimeline([
      {
        artifact: art('json'),
        versions: [ver('2026-09-17T03:47:20.000Z', { batchId: 'r1' }), ver('2026-09-17T05:10:00.000Z', { batchId: 'r2' })],
      },
      { artifact: art('dataset'), versions: [ver('2026-09-17T03:47:20.500Z', { batchId: 'r1' })] },
    ]);
    expect(t.map((e) => e.refs.length)).toEqual([1, 2]);
    expect(t[0].ts).toBe('2026-09-17T05:10:00.000Z');
  });
});

describe('pairReportTreeArtifacts（树里定义 json 收进 html 那一行）', () => {
  const T = '2026-09-17T01:00:00.000Z';
  /** 带产出清单的 run：成对判据认的是 land/place 真实落过树的那份清单 */
  const runWith = (outputFiles: ProjectRecord['files']): RunRecord =>
    ({ ...run('r1', T), outputFiles }) as unknown as RunRecord;

  it('同 run 同 stem 两件：json 藏起来，配到 html 上', () => {
    const json = file('b', '报表.json');
    const html = file('c', '报表.html');
    const p = pairReportTreeArtifacts([json, html], index([['b', runWith([json, html])]]));
    expect([...p.hiddenIds]).toEqual(['b']);
    expect(p.jsonByHtmlId.get('c')?.id).toBe('b');
  });

  it('认不出的老后缀**不参与配对**：json 只配到 `.irt` 那一份上', () => {
    // ⚠️ 2026-10-09：原用例拿 `.rptw`/`.rpt`/`.html` 三代比先后——那三个已从表里删掉。
    const json = file('b', '报表.json');
    const legacy = file('c', '报表.html');
    const rpt = file('d', '报表.rpt');
    const snap = file('e', '报表.irt');
    const p = pairReportTreeArtifacts([json, legacy, rpt, snap], index([['b', runWith([json, legacy, rpt, snap])]]));
    expect([...p.hiddenIds]).toEqual(['b']);
    expect(p.jsonByHtmlId.get('e')?.id).toBe('b');
  });

  it('html 已经不在树里 → json 照旧显示成一行，不配对', () => {
    const json = file('b', '报表.json');
    const html = file('c', '报表.html');
    // run 的产出清单里还记着 html，但它已从 project.files 里消失
    const p = pairReportTreeArtifacts([json], index([['b', runWith([json, html])]]));
    expect([...p.hiddenIds]).toEqual([]);
    expect(p.jsonByHtmlId.size).toBe(0);
  });

  it('没有 run 的普通 json 不动它', () => {
    const cfg = file('x', 'config.json');
    const p = pairReportTreeArtifacts([cfg], index([]));
    expect([...p.hiddenIds]).toEqual([]);
    expect(p.jsonByHtmlId.size).toBe(0);
  });

  it('同 stem 里还留着旧 xlsx → 只藏 json，xlsx 照旧成行', () => {
    const xlsx = file('a', '报表.xlsx');
    const json = file('b', '报表.json');
    const html = file('c', '报表.html');
    const p = pairReportTreeArtifacts([xlsx, json, html], index([['b', runWith([xlsx, json, html])]]));
    expect([...p.hiddenIds]).toEqual(['b']);
    expect(p.jsonByHtmlId.get('c')?.id).toBe('b');
  });

  it('两个分组里的同名报表各配各的 json', () => {
    const j1 = file('b1', '报表.json', 'g1');
    const h1 = file('c1', '报表.html', 'g1');
    const j2 = file('b2', '报表.json', 'g2');
    const h2 = file('c2', '报表.html', 'g2');
    const p = pairReportTreeArtifacts(
      [j1, h1, j2, h2],
      index([
        ['b1', runWith([j1, h1])],
        ['b2', { ...runWith([j2, h2]), id: 'r2' } as unknown as RunRecord],
      ]),
    );
    expect([...p.hiddenIds].sort()).toEqual(['b1', 'b2']);
    expect(p.jsonByHtmlId.get('c1')?.id).toBe('b1');
    expect(p.jsonByHtmlId.get('c2')?.id).toBe('b2');
  });

  it('同 run 里 stem 对不上的 json 不藏（不是这份报表的定义）', () => {
    const stray = file('d', '数据.json');
    const html = file('c', '报表.html');
    const p = pairReportTreeArtifacts([stray, html], index([['d', runWith([stray, html])]]));
    expect([...p.hiddenIds]).toEqual([]);
    expect(p.jsonByHtmlId.size).toBe(0);
  });
});

// ── 家族轴（第 2 期：这一页从「我的报表」扩成「我的作品」） ──────────────────────

describe('artifactRefOf：一件产物在角色 × 家族里的位置', () => {
  it('快照那一件的家族从**后缀**读（表里那一份，不在这里抄字面量）', () => {
    expect(artifactRefOf('报表.irt')).toEqual({ kind: 'html', family: 'report' });
    // 大小写不敏感
    expect(artifactRefOf('报表.IRT')?.family).toBe('report');
    // ⚠️ 2026-10-09：原来这里还钉着 doc/deck 两族（`.docw`/`.pptw`）与报表的存量两代
    // （`.rpt`/`.html`）。doc/deck 已整族删掉、`.rpt`/`.rptw` 也从表里删了，所以：
    //   · 那两族的后缀现在**说不出家族**（undefined）；
    //   · `.html` 仍是 `{kind:'html'}` 但**说不出家族**——它与用户自己放的网页同形，
    //     「是一份 HTML 文档」认得出、「是报表产物」认不出（`pairExts` 那一条注释写的就是它）。
    for (const n of ['说明.docw', '汇报.pptw', '老报表.rpt', '老报表.rptw']) {
      expect(artifactRefOf(n), n).toBeUndefined();
    }
    // ⚠️ `.html` 是**唯一还归报表**的那一个存量后缀：它在 `pairExts` 里（最早那版报表快照
    // 就存成 `.html`），配对与「同类取哪一份」认它，但**认不出身份**（上面那条 `kind html`）。
    expect(artifactRefOf('老报表.html')).toEqual({ kind: 'html', family: 'report' });
  });

  it('定义与数据**自己说不出家族**（同名的一份 json 可以是任何一族）', () => {
    expect(artifactRefOf('说明书.json')).toEqual({ kind: 'json' });
    expect(artifactRefOf('说明书.dataset')).toEqual({ kind: 'dataset' });
    expect(artifactRefOf('说明书.json')?.family).toBeUndefined();
  });

  it('非产物一律 undefined', () => {
    for (const n of ['报表.xlsx', '报表.txt', '报表', '.json']) {
      expect(artifactRefOf(n), n).toBeUndefined();
    }
  });
});

describe('collectReportRows：家族是行的键的一部分', () => {
  const T = '2026-09-17T01:00:00.000Z';

  it('孤儿定义（有 run、同 run 里没有快照）按**报表**算——那就是这一页从前的行为', () => {
    const rows = collectReportRows([
      { project: project([file('a', '报表.json')]), runIndex: index([['a', run('r1', T)]]) },
    ]);
    expect(rows[0].family).toBe('report');
  });
});

describe('pairReportTreeArtifacts：定义 json 收进快照那一行', () => {
  const T = '2026-09-17T01:00:00.000Z';
  const runWith = (outputFiles: ProjectRecord['files']): RunRecord =>
    ({ ...run('r1', T), outputFiles }) as unknown as RunRecord;

  it('报表：json 藏起来，配到 .irt 快照上', () => {
    const json = file('b', '月度.json');
    const snap = file('c', '月度.irt');
    const p = pairReportTreeArtifacts([json, snap], index([['b', runWith([json, snap])]]));
    expect([...p.hiddenIds]).toEqual(['b']);
    expect(p.jsonByHtmlId.get('c')?.id).toBe('b');
  });

  it('报表的 dataset 也收进快照那一行（物化数据是第三件）', () => {
    const ds = file('e', '月度.dataset');
    const snap = file('d', '月度.irt');
    const p = pairReportTreeArtifacts([ds, snap], index([['e', runWith([ds, snap])]]));
    expect([...p.hiddenIds]).toEqual(['e']);
    expect(p.datasetByHtmlId.get('d')?.id).toBe('e');
  });
});
// ⚠️ 2026-10-09：这一段原来还有三条**多族**用例（文档三件套 / 同名两族并存 / 文档的 dataset），
// 以及一个「文档的定义 json 收进 .docw」的 describe —— doc、deck 两族已删，
// ARTIFACT_FAMILIES 只剩 report，那几条连同描述一起收成了单族版（源：8e1028a^）。
