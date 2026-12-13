/** 报表版本出处的单测。
 *
 *  钉住的是**判据取自 run 上的哪个字段**——刷新 run 从不带 baseReportPath、修订 run 不带
 *  refreshFromRunId，这两条一旦哪天真被改掉，这里先红：
 *  标错出处的版本历史比没有出处更糟，用户是照着它决定回退哪一版的。
 */
import { describe, expect, it } from 'vitest';
import type { ProjectRecord, RunRecord } from '@gongweidazi/shared';
import { PROV_DETAIL_MAX, reportProvenance } from './version-provenance';

const run = (extra: Partial<RunRecord>): RunRecord =>
  ({ id: 'r1', projectId: 'p1', status: 'done', inputFileIds: [], outputs: [], createdAt: '2026-09-17T00:00:00.000Z', ...extra }) as RunRecord;

const project = (files: { id: string; name: string }[]) => ({ id: 'p1', files } as unknown as ProjectRecord);

describe('reportProvenance', () => {
  it('刷新：认 refreshFromRunId，detail 带上新源表名', () => {
    const p = reportProvenance(
      run({ refreshFromRunId: 'old-run', inputFileIds: ['f2'], reportPath: '/x/report.json' }),
      project([{ id: 'f2', name: '职工信息_v3.xlsx' }]),
    );
    expect(p).toEqual({ kind: 'refresh', detail: '职工信息_v3.xlsx' });
  });

  it('源表已删/不在项目里 → 只报种类，不编一个名字', () => {
    const p = reportProvenance(run({ refreshFromRunId: 'old-run', inputFileIds: ['gone'] }), project([]));
    expect(p).toEqual({ kind: 'refresh', detail: undefined });
  });

  it('修订：认 baseReportPath，detail 是用户那句指令', () => {
    const p = reportProvenance(run({ baseReportPath: '/x/报表.json', instructions: '概览换成折线图' }), project([]));
    expect(p).toEqual({ kind: 'revise', detail: '概览换成折线图' });
  });

  it('指令超长截断（列表一栏放不下，完整内容在会话里）', () => {
    const p = reportProvenance(run({ baseReportPath: '/x/报表.json', instructions: '改'.repeat(200) }), project([]));
    expect(p?.detail).toHaveLength(PROV_DETAIL_MAX);
  });

  it('刷新优先于修订：刷新 run 上没有 baseReportPath，两条判据不会同时命中', () => {
    const p = reportProvenance(
      run({ refreshFromRunId: 'old-run', baseReportPath: '/x/报表.json', instructions: '不该被用' }),
      project([]),
    );
    expect(p?.kind).toBe('refresh');
  });

  it('普通脚本 / 媒体 run（两个字段都没有）→ undefined，不加一句同义的话', () => {
    expect(reportProvenance(run({ reportPath: '/x/report.json' }), project([]))).toBeUndefined();
    expect(reportProvenance(run({}), project([]))).toBeUndefined();
  });
});
