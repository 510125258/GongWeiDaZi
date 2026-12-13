/** 报表版本的出处（版本历史里那道「这一版是怎么来的」的说明）。
 *
 *  **语义是「后被什么替换」，不是「由什么产出」。** 版本快照统一在写盘**之前**拍
 *  （`snapshotOfFile`：内容必变的覆盖写前先留旧版），所以一条版本记录对应的是**被换掉的那份内容**，
 *  当时手里只有「即将发生的那次改动」这一条信息。硬要反过来标「内容由谁产出」就得维护一份
 *  「当前内容是谁写的」的状态，而每个写入口（AI 落树、编辑器保存、伴随执行）都得记得更新它——
 *  漏一个就开始静默标错，正是在这个功能里最不该出现的那种错。所以照实标成「后被 X 替换」。
 *
 *  纯函数、不碰 IO：判断只在标题说的这两个字段上，与上面那段语义说明一起看。
 *
 *  `design` 不由这里判断：它**复用原来的 run**（不是一次新的执行，铸 run 只是噪音），run 上没有任何
 *  字段能区分「首次生成」与「在设计器里改过」，所以那几版由 `saveReportDraft` 把 `{kind}` 显式传进
 *  `createScriptRegistrar`。`theme` / `regenerate` / `layout` 同理（三者已随入口退役，2026-09-20）——
 *  **几个 kind 都留在联合类型里**：旧版本记录写的就是它们，`provLabel` 得照原样译出来。
 *  主题那份存的是**主题名**（`business`/`vivid`/`muted`）而不是译好的字，译在展示时做（`provLabel`）——
 *  主题名是闭集，任何时候都译得回来；另几种出处存的是用户文本，存下来即终稿。
 */
import type { ProjectRecord, RunRecord } from '@gongweidazi/shared';

export interface VersionProvenance {
  kind: 'refresh' | 'revise' | 'theme' | 'regenerate' | 'layout' | 'design';
  /** 刷新=新源表名；修订=用户下的那句指令（超长截断）；主题=主题名（展示时再译）；其余=无 */
  detail?: string;
}

/** 指令一般是一句话，超长的截到能看出一件事为止（完整内容在会话里） */
export const PROV_DETAIL_MAX = 60;

/** 报表 run → 版本出处；非报表 run（普通脚本/媒体产出）返回 undefined。
 *
 *  判据取 run 上的字段而不是去猜：刷新认 `refreshFromRunId`，修订认 `baseReportPath`，
 *  两者都没有就是首次生成——那种情况下 `source: 'ai-main'` 已经说完了，不需要再加一句同义的话。
 *  刷新虽已退役（2026-09-20），判据留着：**旧 run 上那个字段还在**，版本历史里那几行仍要说得准。 */
export function reportProvenance(run: RunRecord, project: ProjectRecord): VersionProvenance | undefined {
  if (run.refreshFromRunId) {
    const src = (project.files ?? []).find((f) => (run.inputFileIds ?? []).includes(f.id))?.name;
    return { kind: 'refresh', detail: src };
  }
  if (run.baseReportPath) {
    const ins = run.instructions?.trim();
    return { kind: 'revise', detail: ins ? ins.slice(0, PROV_DETAIL_MAX) : undefined };
  }
  return undefined;
}
