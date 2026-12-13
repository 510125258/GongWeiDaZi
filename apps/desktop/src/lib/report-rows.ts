/** 「我的作品」页的纯逻辑：把散在项目树里的画布产物三件套收成「一行一份作品」。
 *  取数（listProjects / listRuns）放在 `report-actions.ts` 的 `loadReportRows` 里——
 *  这里不 import 任何 IPC，这样 vitest（node 环境）能直接测这套判据。
 *
 *  这一页只做聚合：版本历史与回滚在项目页里已经有了，这里不重复。
 *  另外 `pairReportTreeArtifacts` 服务的是项目页目录树：那边把定义 json 收进 html 那一行。
 *
 *  判据里最容易顺手改坏的两条：
 *  ① 行的键含**分组**（`projectId|groupId|family|主名`），不能只用「项目+主名」：不同会话分组里的
 *     同名报表（真机上就有两份「刷新验证报表」）会被错误合并成一行，而按分组拆开最多多一行。
 *  ② 同一个键里还有**家族**：报表/文档/演示共用这一套后缀与三件套，同名的报表与文档不收成
 *     两行的话，「点预览」会取到另一族的快照——而界面上看不出哪里不对（见 `artifactRefOf`）。
 */
import type { ProjectRecord } from '@gongweidazi/shared';
import { ARTIFACT_FAMILIES, familyOfDoc, snapshotExtsOf, type ArtifactFamily } from '@gongweidazi/shared';
import type { ProjectFileItem } from '@gongweidazi/local-api';
import type { FileVersion } from './file-versions';
import type { VersionProvenance } from './version-provenance';
import type { ReportRunIndex } from './report-actions';

export type ArtifactKind = 'json' | 'html' | 'dataset';

/** 产物的优先级：取行的元数据（大小）时按它挑主产物——`.json` 是定义、也是刷新与修订真正改的
 *  那份。`.dataset` 排最后：它是可重算的伴生件（丢了只是降级，见 `pairReportTreeArtifacts`）。 */
export const ARTIFACT_ORDER: ArtifactKind[] = ['json', 'html', 'dataset'];

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** 快照那一件的后缀，**当前的那个排前面**：写出来的是各族专用后缀，后面是改后缀之前存下的存量。
 *  名单由后缀表派生（`artifact-kinds` 的 `snapshotExtsOf`）——报表特有的存量 `.html` 在那边叫
 *  `pairExts`，正是**只有配对/排序才需要认它**的意思（认不认识身份是另一回事，见那边的 `exts`）。 */
const SNAPSHOT_EXTS: ReadonlyMap<ArtifactFamily, readonly string[]> = new Map(
  ARTIFACT_FAMILIES.map((f) => [f, snapshotExtsOf(f)]),
);

/** 这个后缀是哪一族的**快照**（含存量后缀）。非快照回 undefined。
 *
 *  **`.html` 归报表**：三族里只有报表写过 `.html` 快照。文档/演示没有这一段历史，
 *  所以它们没有 `pairExts`，「`.html` 是谁的」不可能有第二个答案。 */
function familyOfSnapshotExt(ext: string): ArtifactFamily | undefined {
  for (const f of ARTIFACT_FAMILIES) {
    if (SNAPSHOT_EXTS.get(f)?.includes(ext)) return f;
  }
  return undefined;
}

/** 同角色取哪一份用：数字小的胜。不是快照的（`.json`/`.dataset`）一律排最后，
 *  它们各自只有一份，这个值用不上。 */
function snapshotRank(family: ArtifactFamily, name: string): number {
  const exts = SNAPSHOT_EXTS.get(family) ?? [];
  const i = exts.indexOf(extOf(name));
  return i < 0 ? exts.length : i;
}

/** 报表主名：去掉产物的扩展名（`销售.报表.json` → `销售.报表`） */
export function reportStem(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/** 一件产物在**角色 × 家族**里的位置。 */
export interface ArtifactRef {
  kind: ArtifactKind;
  /** `.json` / `.dataset` **自己说不出家族**——同名的一份定义可以是任何一族，数据也一样。
   *  它们这里回 `undefined`，由调用方按「同一次 run、同一个 stem 的快照」补上（见 `inRunFamilyOf`）。 */
  family?: ArtifactFamily;
}

/** 是不是**画布产物**里的东西、是哪一件、属于哪一族。非产物（普通文件）返回 undefined。
 *
 *  快照那一件认**全族后缀**（`snapshotExtsOf`）：`.rptw` 是现在写出来的，`.rpt`/`.html` 是
 *  两次改后缀之前存下的——后缀换了，角色没换，都是三件套里的 html 那一件。
 *  只认新后缀会让存量报表当场散架（预览没了、定义与数据漏出来单独成行）。
 *
 *  **`.docw`/`.pptw` 现在也认**（第 2 期：这一页从「我的报表」扩成「我的作品」）——
 *  家族不是一个可以事后补的标签，它是**行的键**的一部分：同名的报表与文档必须分成两行，
 *  并成一行的话「点预览」会取到另一族的快照，而界面上看不出哪里不对。 */
export function artifactRefOf(name: string): ArtifactRef | undefined {
  const ext = extOf(name);
  if (ext === 'json' || ext === 'dataset') return { kind: ext };
  const family = familyOfSnapshotExt(ext);
  return family ? { kind: 'html', family } : undefined;
}

/** 只要角色、不要家族时的简写（判「这件是不是产物、是哪一件」的地方用它）。 */
export function artifactKindOf(name: string): ArtifactKind | undefined {
  return artifactRefOf(name)?.kind;
}

/** 同一次 run、同一个 stem 的快照是哪一族的。**`.json`/`.dataset` 的家族只可能从这里来**。
 *
 *  拿不到时回 `undefined`（孤儿定义：有 run 但同 run 里没有快照）——调用方再决定怎么办，
 *  这里不替它猜。 */
function inRunFamilyOf<T extends { name: string }>(outputs: T[] | undefined, stem: string): ArtifactFamily | undefined {
  let best: { family: ArtifactFamily; rank: number } | undefined;
  for (const g of outputs ?? []) {
    if (reportStem(g.name) !== stem) continue;
    const ref = artifactRefOf(g.name);
    if (ref?.kind !== 'html' || !ref.family) continue;
    const rank = snapshotRank(ref.family, g.name);
    if (!best || rank < best.rank) best = { family: ref.family, rank };
  }
  return best?.family;
}

/** 孤儿定义（有 run、同 run 里却没有快照）算哪一族：**报表**。
 *
 *  走 `familyOfDoc({})` 而**不是**在这里写 `?? 'report'`：判别位的缺省全仓只有那一处，
 *  散开写第二处就是「设计器里 A4、这一页当成报表」那种两边都说得通的坏法（见 `artifact-kinds`）。
 *  语义上也正好：`familyOfDoc({})` 就是「定义里没写判别位的一份」，而「这一页从前叫我的报表」
 *  正是「默认都是报表」的来历。**孤儿是判别位出现之前那一代的产物**——今天写出来的定义
 *  三族都带着它（`withKind`，见 `docs/ARTIFACT-KIND-PLAN.md`），所以这条缺省只会越用越少，
 *  但一行都不能删：存量那一批没有快照的老 run 永远要用它认。 */
function orphanFamily(): ArtifactFamily {
  return familyOfDoc({});
}

export interface ReportArtifact {
  fileId: string;
  name: string;
  kind: ArtifactKind;
  /** 这一件属于哪一族。`.json`/`.dataset` 的族是**从同 run 同 stem 的快照推出来的**，
   *  不是从自己的名字读出来的（见 `artifactRefOf`）。 */
  family: ArtifactFamily;
  path: string;
  size: number;
}

export interface ReportRow {
  /** `projectId|groupId|family|主名`，稳定且唯一。
   *  **家族在键里**：同名的报表与文档是两行（并成一行的话「点预览」会取到另一族的快照，
   *  而界面上看不出哪里不对），同一份内容的两个家族也不该被算成一次更新。 */
  key: string;
  projectId: string;
  projectName: string;
  groupId?: string;
  /** 分组全路径（父/子）；分组已被删则退回「根目录」 */
  groupName: string;
  /** 产物家族（行上的图标与类型标签由它决定） */
  family: ArtifactFamily;
  /** 主名（不含扩展名） */
  name: string;
  /** 树里仍在的产物，按 ARTIFACT_ORDER 排 */
  artifacts: ReportArtifact[];
  /** 产出当前内容的 run 时间（最新一次） */
  updatedAt: string;
}

/** 预览一份报表用哪种渲染 */
export type ReportPreviewSource = 'snapshot' | 'source'

/**
 * 预览取哪一件、怎么渲染。
 *
 * **刻意不按 ARTIFACT_ORDER**：那个顺序是取元数据（行的「大小」列）用的，`.json` 排第一是因为
 * 它才是报表的「定义」；但给人看的预览要的是快照（`.rptw`，存量是 `.rpt`/`.html`）——那就是报表
 * 本来的样子，自包含、带图。快照没了才退到定义源码。两件都缺的行不存在（没有产物就没有行）。
 */
export function previewSourceOf(row: ReportRow): { artifact: ReportArtifact; source: ReportPreviewSource } | undefined {
  const pick = (kind: ArtifactKind, source: ReportPreviewSource) => {
    // 同一角色有两份时按 `snapshotRank` 取当前那份：老报表被重新保存后两个后缀并存，
    // 取到老的那份就是**静默显示上一版内容**——界面上看不出哪里不对
    const artifact = row.artifacts
      .filter((a) => a.kind === kind)
      .sort((a, b) => snapshotRank(row.family, a.name) - snapshotRank(row.family, b.name))[0]
    return artifact ? { artifact, source } : undefined
  }
  return pick('html', 'snapshot') ?? pick('json', 'source')
}

/** 时间线上的一条：同一次操作波及的产物版本（报表三件套一起被覆盖 = 一条） */
export interface ReportVersionRef {
  artifact: ReportArtifact;
  version: FileVersion;
}

export interface ReportTimelineEntry {
  /** 归并键：批次号，老条目退回 ts 的秒级前缀 */
  key: string;
  /** 这条里最新的时刻（倒序展示用） */
  ts: string;
  /** 出处。同一批里三件套的 prov 本来就相同，任一有就取到 */
  prov?: VersionProvenance;
  /** 这条里各产物的版本，按 ARTIFACT_ORDER 排 */
  refs: ReportVersionRef[];
}

/**
 * 三件套各自的版本列表 → 一条条时间线（倒序）。
 *
 * 归并键优先 `batchId`（`land()` 传的是 run.id）：三件套是依次拍的，三次 copyFile 之间隔
 * 几十毫秒，跨秒时同一轮会被读成两条，所以在秒级前缀之外再要一个精确的键。老条目没有批次号，
 * 退回按秒归并——最坏只是把一轮拆成两行，不会丢版本。
 */
export function buildTimeline(
  buckets: { artifact: ReportArtifact; versions: FileVersion[] }[],
): ReportTimelineEntry[] {
  const byKey = new Map<string, ReportTimelineEntry>();
  for (const { artifact, versions } of buckets) {
    for (const v of versions) {
      const key = v.batchId ?? v.ts.slice(0, 19);
      let entry = byKey.get(key);
      if (!entry) {
        entry = { key, ts: v.ts, refs: [] };
        byKey.set(key, entry);
      }
      // 同一个产物在一批里只该有一条：坏数据里真出现两条时留最新的
      const dup = entry.refs.findIndex((r) => r.artifact.kind === artifact.kind);
      if (dup >= 0) {
        if (entry.refs[dup].version.ts >= v.ts) continue;
        entry.refs.splice(dup, 1);
      }
      entry.refs.push({ artifact, version: v });
      if (v.ts > entry.ts) entry.ts = v.ts;
      if (!entry.prov && v.prov) entry.prov = v.prov;
    }
  }
  const out = [...byKey.values()];
  for (const e of out) {
    e.refs.sort((a, b) => ARTIFACT_ORDER.indexOf(a.artifact.kind) - ARTIFACT_ORDER.indexOf(b.artifact.kind));
  }
  out.sort((a, b) => b.ts.localeCompare(a.ts) || a.key.localeCompare(b.key));
  return out;
}

/** 分组全路径：会话分组可以嵌套，只显示叶子名会看不出层级 */
function groupPathOf(project: ProjectRecord, groupId?: string): string {
  const groups = project.groups ?? [];
  const chain: string[] = [];
  let cur = groupId ? groups.find((g) => g.id === groupId) : undefined;
  // 环保护：坏数据里 parentId 成环时不能死循环
  for (let i = 0; cur && i < 32; i += 1) {
    chain.unshift(cur.name);
    const parentId = cur.parentId;
    cur = parentId ? groups.find((g) => g.id === parentId) : undefined;
  }
  return chain.join('/');
}

/**
 * 项目 + run 索引 → 产物行。
 * `runIndex` 由调用方用 `indexReportRuns` 建好（它是「最新 run 胜出」，见那边的注释），
 * 只认索引里的文件 id——产物就是这么认出来的，不能靠扩展名猜。
 *
 * **家族是行的键的一部分**：见 `ReportRow.key`。快照那一件的族从自己的后缀读；
 * 定义与数据的族从**同一次 run、同一个 stem 的快照**推（`inRunFamilyOf`）——
 * 两者都拿不到时退回报表（`orphanFamily`，那就是这一页从前的行为）。
 */
export function collectReportRows(inputs: { project: ProjectRecord; runIndex: ReportRunIndex }[]): ReportRow[] {
  const rows: ReportRow[] = [];
  for (const { project, runIndex } of inputs) {
    const byKey = new Map<string, ReportRow>();
    for (const f of project.files ?? []) {
      const run = runIndex.get(f.id);
      if (!run) continue;
      const ref = artifactRefOf(f.name);
      if (!ref) continue;
      const stem = reportStem(f.name);
      const family = ref.family ?? inRunFamilyOf(run.outputFiles, stem) ?? orphanFamily();
      const key = `${project.id}|${f.group ?? ''}|${family}|${stem}`;
      let row = byKey.get(key);
      if (!row) {
        row = {
          key,
          projectId: project.id,
          projectName: project.name,
          groupId: f.group,
          groupName: groupPathOf(project, f.group),
          family,
          name: stem,
          artifacts: [],
          updatedAt: run.createdAt,
        };
        byKey.set(key, row);
      }
      row.artifacts.push({ fileId: f.id, name: f.name, kind: ref.kind, family, path: f.path, size: f.size });
      if (run.createdAt > row.updatedAt) row.updatedAt = run.createdAt;
    }
    for (const row of byKey.values()) {
      row.artifacts.sort((a, b) => ARTIFACT_ORDER.indexOf(a.kind) - ARTIFACT_ORDER.indexOf(b.kind));
      rows.push(row);
    }
  }
  // 最近动过的排前面；同一时刻按项目名 + 主名，保证顺序稳定（刷新不跳行）。
  // 主名再相同时（同名的一报表一文档）按家族名兜底，否则两行的先后由 `sort` 的实现决定、
  // 每次刷新都可能换个次序。
  rows.sort(
    (a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.projectName.localeCompare(b.projectName) ||
      a.name.localeCompare(b.name) ||
      a.family.localeCompare(b.family),
  );
  return rows;
}

export interface ReportTreePairing {
  /** 该藏起来的定义 json 与物化数据（项目树里不再单独成行） */
  hiddenIds: Set<string>;
  /** html 的 fileId → 它那份定义 json 的 ProjectFileItem */
  jsonByHtmlId: Map<string, ProjectFileItem>;
  /** html 的 fileId → 它那份物化数据（可能没有：空报表、或降级跳过） */
  datasetByHtmlId: Map<string, ProjectFileItem>;
}

/**
 * 目录树里的成对关系：产物的定义 json 与物化数据都收进它的 html 快照那一行，不再各占一行。
 * 三个家族共用这一套——**`.docw` 的 json 收进 `.docw` 那一行，不会跑到同名报表那里去**。
 *
 * 判据要的是「同一次 run 落下的同 stem 三件」，不是按名字后缀猜的：`run.outputFiles` 是
 * `land`/`place` 真实落过树的清单，所以树里与产物无关的普通 json（没有 run，或同 run 里
 * stem 不同）不会被误藏。也不按 `artifactJsonPathOf` 的路径判——老 run 的 `reportPath` 还指着
 * `<shareDir>/<runId>/report.json`，按路径判会让这些 json 漏出来。
 *
 * 要求那个 html **现在仍在 `files` 里**：html 被别的途径删掉时 json 与 dataset 重新变回
 * 可见的行，而不是变成谁也够不到的隐形文件（`.dataset` 可重算，丢了只是降级，不是数据丢失）。
 */
export function pairReportTreeArtifacts(files: ProjectFileItem[], runIndex: ReportRunIndex): ReportTreePairing {
  const hiddenIds = new Set<string>();
  const jsonByHtmlId = new Map<string, ProjectFileItem>();
  const datasetByHtmlId = new Map<string, ProjectFileItem>();
  const present = new Set(files.map((f) => f.id));
  for (const f of files) {
    const kind = artifactKindOf(f.name);
    if (kind !== 'json' && kind !== 'dataset') continue;
    const run = runIndex.get(f.id);
    if (!run) continue;
    const stem = reportStem(f.name);
    // 快照的后缀随族不同（`.rptw` / `.docw` / `.pptw`，报表另有 `.rpt` 与更早的 `.html` 两个
    // 存量后缀）。同一份产物里几份快照都在时按**它自己那一族**的 `snapshotRank` 收进**当前**
    // 那一行——收错的那份留在树里单独成行，看着像多出来一份。
    let best: { file: ProjectFileItem; rank: number } | undefined;
    for (const g of run.outputFiles ?? []) {
      if (!present.has(g.id) || reportStem(g.name) !== stem) continue;
      const ref = artifactRefOf(g.name);
      if (ref?.kind !== 'html' || !ref.family) continue;
      const rank = snapshotRank(ref.family, g.name);
      if (!best || rank < best.rank) best = { file: g, rank };
    }
    if (!best) continue;
    hiddenIds.add(f.id);
    if (kind === 'json') jsonByHtmlId.set(best.file.id, f);
    else datasetByHtmlId.set(best.file.id, f);
  }
  return { hiddenIds, jsonByHtmlId, datasetByHtmlId };
}
