/** 画布产物家族（**现在只剩报表一族**）的**唯一后缀表**。
 *
 *  这一族是一条链：定义 `.json` + 自包含 HTML 快照 + 物化 `.dataset`，由三栏设计器画出来、
 *  落进项目树、走同一套预览 / 分享 / 导出。
 *
 *  ⚠️ **2026-10-09 三族收成一族**（用户口径：「`'rptw','rpt','docw','pptw'` 这些要直接删除」）：
 *  - 报表那一族改叫 **`.irt`**（由 `.rptw` 改名），且**不留任何存量后缀** ——
 *    `.rptw` / `.rpt` 从 `exts` 里删掉；
 *  - **文档（`.docw`）与演示（`.pptw`）两族整个删掉**（它们的新建入口早在第 5 期就随设计器
 *    一起删了），连 `KIND_NAMES` / `ARTIFACT_KINDS` / 判别位别名里的条目一起清；
 *  - 后果是**明知的**：用户项目里已经躺着的 `.docw`/`.pptw`/`.rptw`/`.rpt` 文件不再被认作产物
 *    （树上印「其他」、预览与分享都失效，与更早那次删 iExcel/iPPT 同一个路数，**历史文件不迁移**）。
 *
 *  **这份表为什么必须只有一份**：认后缀的地方散在 client / api / web 三端十几个位置，
 *  而且错起来**全都不报错**——预览区空白、分享页拿到旧后缀、树上类型标签印错、三件套散架各占一行。
 *  2026-09-28 改一次后缀就同时踩了「预览空白」与「分享下载拿到旧后缀」两个坑，
 *  两处都是「这个后缀不在那张表里」。收在这里之后，加一个后缀 = 改这一处，
 *  其余由编译器把每个面逼出来表态（`Record<ProjectFileKind, …>` 这类穷尽表会直接报缺键）。
 *
 *  **`.html` 不在表里**：更早那版报表快照直接存成 `.html`，与用户自己放进去的网页**同形**，
 *  认不出身份、也不该认（把它当报表，用户自己的网页就会被算成报表产物）。
 *  它只作为报表的**存量快照后缀**出现在配对 / 排序那两处，见 `pairExts`。 */

import { I_CANVAS_EXTS, isICanvasExt } from './i-canvas.js';

/** 产物家族。字符串同时也是 `ProjectFileKind` 的成员——树上那一行印的类型标签由它决定。
 *  **顺序即界面顺序**（「新建」菜单、我的作品页的归类）。
 *
 *  ⚠️ 成员**只剩报表**了（2026-10-09 删掉 doc / deck，见文件头）。这个数组是「族」这个概念
 *  在全仓的唯一定义处：删掉一个成员，`ProjectFileKind`、树上的标签、`FileKindIcon` 的
 *  穷尽表、`HTML_DOC_EXTS` / `SHAREABLE_EXTS` 会一起跟着变——不用（也不许）去别处补刀。 */
export const ARTIFACT_FAMILIES = ['report'] as const;

export type ArtifactFamily = (typeof ARTIFACT_FAMILIES)[number];

/** **定义里那个判别位（`doc.kind`）写出来的取值 = 本族快照的后缀名**（2026-09-29 拍板）。
 *
 *  报表从「一个字都不写」变成写它（从前缺省成报表，那是为了守住存量字节；这条纪律那一次
 *  被明确破例——改动的题中之义就是让判别位写进定义，见 `docs/ARTIFACT-KIND-PLAN.md`）。
 *
 *  与 `ARTIFACT_KINDS[*].ext` **是同一个值**（下面那张表的 `ext` 直接引用它），不是第二份字面量：
 *  两张表漂移的症状是「保存出来的后缀与定义里的 kind 说的不是一族」，两边各自都说得通、
 *  没人报错——与文件头讲的「后缀表必须只有一份」是同一个病。 */
export const KIND_NAMES = { report: 'irt' } as const;

/** 判别位**当前能写**的取值 */
export type ArtifactKindName = (typeof KIND_NAMES)[ArtifactFamily];

/** 上面那个联合**按族拆开的那一份**。族特异的那一层（`ReportDoc.kind` 那处声明）写它，
 *  而不是把后缀再抄一遍：抄一份等于把这张表复制到了第二处。 */
export type ReportKindName = (typeof KIND_NAMES)['report'];

export interface ArtifactKindDef {
  /** 家族 id，与本记录在 `ARTIFACT_KINDS` 里的键一致（查表回来时不必再回头找键） */
  family: ArtifactFamily;
  /** **写出来**时用的后缀（不带点），**同时也是定义里的判别位**（`KIND_NAMES`）。
   *  这个值的字面量只声明在 `KIND_NAMES` 那一处，这里与 `exts` 首项都引用它——
   *  改后缀时不可能只改到一半。认的全在 `exts` 里。 */
  ext: ArtifactKindName;
  /** 认作**本族产物**的后缀：当前 + 历史。**只增不改**——存量产物永远读得回来 */
  exts: readonly string[];  /** 快照那一件在**配对 / 排序**里还要认的存量后缀（不带点）。
   *  报表独有：更早那版报表快照存成 `.html`，与用户的网页同形所以认不出身份（见文件头注释），
   *  但配对与「同类取哪一份」不认它就是存量报表当场散架——同一个角色出现两份、定义与数据漏出来单独成行。 */
  pairExts: readonly string[];
  /** 这一族的文件**本身是一份自包含 HTML 文档**（决定 MIME / 预览分支 / 分享分支 / 版本渲染） */
  html: boolean;
  /** **交出去时**还原成什么后缀（不带点）；缺省 = 原名原样。见 `presentationNameOf` */
  presentAs?: string;
}

/** 家族 → 定义。写成 `Record<ArtifactFamily, …>` 是故意的：加一个家族时缺一项就编译不过 */
export const ARTIFACT_KINDS: Record<ArtifactFamily, ArtifactKindDef> = {
  // 报表：快照就只有 `.irt` 一个后缀（2026-10-09 起）。
  // ⚠️ `.rptw`/`.rpt` **已删**（用户口径「直接删除」）——存量那批报表不再被认作产物，
  //    认不出的后果见文件头那段；`.html`（更早那版，与用户的网页同形）只进 `pairExts`。
  report: { family: 'report', ext: KIND_NAMES.report, exts: [KIND_NAMES.report], pairExts: ['html'], html: true, presentAs: 'html' },
};

/** 取扩展名（小写、不带点）。**首点前缀的名字不算扩展名**（`.gitignore` → 空串），
 *  与 client 的 `lib/path.extname` 同一条判据。 */
function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

/** 后缀 → 家族（**只认身份后缀**，不含 `pairExts`：存量 `.html` 认不出身份） */
export function artifactFamilyOfExt(ext: string): ArtifactFamily | undefined {
  const e = ext.toLowerCase().replace(/^\./, '');
  for (const family of ARTIFACT_FAMILIES) {
    if (ARTIFACT_KINDS[family].exts.includes(e)) return family;
  }
  return undefined;
}

/** 这份文件是不是某个家族的产物、是哪一族（非产物返回 undefined） */
export function artifactFamilyOf(name: string): ArtifactFamily | undefined {
  return artifactFamilyOfExt(extOf(name));
}

/** 快照那一件的全部后缀（不带点），**当前写出来的那个排最前**。
 *  配对 / 排序按这个顺序取「现在那一份」——取到老的那份就是**静默显示上一版内容**。 */
export function snapshotExtsOf(family: ArtifactFamily): readonly string[] {
  const k = ARTIFACT_KINDS[family];
  return [k.ext, ...k.exts.filter((e) => e !== k.ext), ...k.pairExts];
}

/** 「是一份完整的 HTML 文档」的后缀：普通网页 + 报表那一族的快照（含它存量的 `.html`）
 *  + i 族画布（`.ick`）。
 *
 *  **预览的 blob MIME（`scheme-fetch.mimeFor`）、版本历史渲染（`version-preview`）、
 *  预览分支（`FilePreviewPanel`）、分享页分支（`web/SharePreviewPage`）四处共用它**——
 *  漏掉任何一个后缀，那处都是**静默空白**（blob 成了 `application/octet-stream`，
 *  预览区那个 iframe 拿到它不渲染、也不报错）。 */
const HTML_DOC_EXTS_LIST: readonly string[] = [
  // 去重是**必须的**：`html` 既在字面量里、又是报表的存量快照后缀（`pairExts`），
  // 不去重就会在名单里出现两次——MIME 表那种 `Object.fromEntries` 恰好掩盖得住，
  // 但凡有哪一处按下标取用（或数个数）就当场错。
  //
  // `I_CANVAS_EXTS`（`.ick`）也在这里入伙：那一族同样是**一份自包含 HTML
  // 文档**，四个面（blob MIME / 预览分支 / 版本渲染 / 分享分支）必须一起认它。
  // 依赖是**单向的**——后缀表仍只有 `i-canvas.ts` 一份，这里只是取来用。
  ...new Set(['html', 'htm', ...ARTIFACT_FAMILIES.flatMap((f) => snapshotExtsOf(f)), ...I_CANVAS_EXTS]),
];

/** 上面那份的集合形态（判据用） */
const HTML_DOC_EXT_SET: ReadonlySet<string> = new Set(HTML_DOC_EXTS_LIST);

/** 「当 HTML 文档渲染」的**全部后缀**（小写不带点）。表用它的地方按需拼：
 *  MIME 表（`scheme-fetch`）要名单，预览分支要判据——两边都不许自己再抄一份。 */
export const HTML_DOC_EXTS: readonly string[] = HTML_DOC_EXTS_LIST;

/** 按**名字**判：这份文件是不是一份完整的 HTML 文档 */
export function isHtmlDocName(name: string): boolean {
  return HTML_DOC_EXT_SET.has(extOf(name));
}

/** 按**类型**判同一件事。树上那几处认的是存下来的 kind（未必与名字同步），故两条判据都留着。
 *
 *  **这里的 `kind` 是 `ProjectFileKind`**（树/DB 里那一格，取值＝**族名** `'report'`），
 *  与定义里那个判别位（取值＝**后缀名** `'irt'`，见 `KIND_NAMES`）是两码事——
 *  两边都叫 kind 是历史，别拿一个去判另一个。
 *
 *  ⚠️ 库里还躺着 2026-10-09 之前存下的 `'doc'`/`'deck'`（那些 `.docw`/`.pptw` 文件早已
 *  不在 `ARTIFACT_FAMILIES` 里）——这里**如实返回 false**，界面上按「其他」兜底
 *  （`FileKindIcon` 的 `MAP[kind] ?? MAP.other`），正是删族那一步要的效果。 */
export function isHtmlDocKind(kind: string): boolean {
  return kind === 'html' || (ARTIFACT_FAMILIES as readonly string[]).includes(kind);
}

/** 可生成云端分享链接的后缀。
 *
 *  **必须与接收方页面（`web/SharePreviewPage`）的渲染能力严格对齐**——放宽到别的格式
 *  只会造出「点开就报错」的链接。
 *
 *  2026-10-01：接收方换成 `@silurus/ooxml` 之后能渲 **docx / xlsx / pptx / csv / tsv** 四族
 *  （用户口径：「PPT/WORD/EXCEL/CSV 都支持分享」），这里跟着放宽到同一张名单——
 *  两处是同一件事的两面，**改一边必须改另一边**。
 *  `xlsx` 族不是画布产物（不在 `ARTIFACT_KINDS` 里），故单列；
 *  `.xlsm` 仍**刻意不在**其中：`kindOf` 把它归 excel，但上游解析器对宏表没把握，先不放行。 */
export const SHAREABLE_EXTS: readonly string[] = [
  // Office 四族：接收方由 `@silurus/ooxml` 渲（与 `client/components/OoxmlView.tsx` 同一套分派）
  'xlsx',
  'docx',
  'pptx',
  'csv',
  'tsv',
  'html',
  'htm',
  // i 族（`.ick`，一份自包含 HTML 文档）：接收方页面按 `isHtmlDocName` 选 iframe 分支渲染，
  // 与报表快照（`.irt`）**走的是同一条路** —— 两条路同进同出。
  // 2026-10-09 核过接收方（`SharePreviewPage` 只认 `isHtmlDocName`、blob 一律 `text/html`），
  // 确认渲得了才放进来的。
  ...I_CANVAS_EXTS,
  ...ARTIFACT_FAMILIES.flatMap((f) => ARTIFACT_KINDS[f].exts),
];

const SHAREABLE_EXT_SET: ReadonlySet<string> = new Set(SHAREABLE_EXTS);

/** 这份文件能不能生成免登录分享链接 */
export function isShareableName(name: string): boolean {
  return SHAREABLE_EXT_SET.has(extOf(name));
}

/** **交出去的时候这份文件叫什么**（附件下载、桌面端保存框、打包 zip 的条目名）。
 *
 *  产物快照的后缀只是**内部标记**：那份文件本身就是一份自包含 HTML 文档。按原名发 / 存出去，
 *  对方拿到的是一个没有任何程序认识的后缀——双击打不开、拖进浏览器也不认。所以一律还原成 `presentAs`。
 *
 *  **只给「交出去」这一条路用**：树上的行、分享页顶栏、版本历史认的都是库里的原名，一个字不动。
 *  api（附件下载）与 C 端（`sp-file://` 本地读盘，根本不经过 api）各调一次这里。 */
export function presentationNameOf(name: string): string {
  const ext = extOf(name);
  const family = artifactFamilyOfExt(ext);
  // i 族（`.ick`）与报表快照**同一条理由**：那份文件本身就是一份自包含 HTML
  // 文档，按原名交出去对方拿到的是一个没有任何程序认识的后缀。它们不在 `ARTIFACT_KINDS` 里
  // （见 `i-canvas.ts` 文件头），所以这一档单独认——**判据仍是后缀表那一个函数**，
  // 不在这儿再抄一遍后缀字面量。
  const presentAs = family ? ARTIFACT_KINDS[family].presentAs : isICanvasExt(ext) ? 'html' : undefined;
  if (!presentAs) return name;
  return `${name.slice(0, name.length - ext.length - 1)}.${presentAs}`;
}

/** **判别位 → 族**。判别位的**唯一读点**。
 *
 *  认两组取值：当前值（`KIND_NAMES`，与族一一对应）与**缺省 = 报表**——存量报表定义里
 *  根本没有这个键，那正是它当年「什么都不写」的全部意义。
 *  认不出的值也回落报表：与「缺省」同一条口径，不为这个键新引入一种失败方式。
 *
 *  ⚠️ **2026-10-09 起没有「存量别名」这一档了**：`rptw`（改名前的报表值）与 `doc`/`deck`
 *  （已删两族的取值）都**不再单列**——族只剩报表一个，回落本来就把它们兜住。
 *  这不是「靠兜底活着」：那批定义所属的文件（`.docw`/`.pptw`/`.rptw`/`.rpt`）同时也不再被
 *  认作产物，没有任何一条路会拿它们来问这个函数。
 *
 *  **不许在别处写 `doc.kind ?? 'report'`**：那种散开的缺省值一旦有一处写成别的，症状是
 *  「同一份文档，设计器里是 A4、导出件却是报表版面」，而两处各自都说得通、没人报错。
 *
 *  参数是 `unknown` 而不是某个模型类型：它读的是**盘上的 JSON**，比类型旧——
 *  存量文件里长着这个类型从没声明过的取值。 */
export function familyOfKind(kind?: unknown): ArtifactFamily {
  if (typeof kind !== 'string') return 'report';
  const current = ARTIFACT_FAMILIES.find((f) => KIND_NAMES[f] === kind);
  return current ?? 'report';
}

/** **一份定义属于哪一族**。缺省 = 报表。判别位的唯一读点，判据全在 `familyOfKind` 里。
 *
 *  参数写成结构类型而不是 `ReportDoc`：定义模型在 client（`office-client.ts`），
 *  api / web 两侧只经手 JSON，它们也要能问同一句话。 */
export function familyOfDoc(doc: { kind?: unknown }): ArtifactFamily {
  return familyOfKind(doc.kind);
}

/** **把判别位盖进一份定义**（写点用，见 `docs/ARTIFACT-KIND-PLAN.md` §4 C 块）。
 *
 *  键序**是 `version` 之后紧跟 `kind`**，所以这里拆键重建，不是 `{ ...doc, kind }`——
 *  后者把 `kind` 撂在整份定义的末尾，定义读起来是散的，也会把字节基线连带改成一个本不必改的形状。
 *
 *  **幂等**：对一份已经是当前值的定义再盖一次逐字节相同，写点因此可以无脑盖。
 *
 *  **族由调用方给定、不从 `doc.kind` 推**：写点知道自己正把这份定义写成哪一族；
 *  若问 `familyOfDoc(doc)`，一份被模型写坏了 `kind` 的定义就**顺着谎话**盖下去了。
 *  唯一的例外是改名那一处（`renameReportTitle` 只看文件、不知道族），那里只能 `familyOfDoc(doc)`。 */
export function withKind<T extends object, F extends ArtifactFamily>(
  doc: T,
  family: F,
): T & { kind: (typeof KIND_NAMES)[F] } {
  const src = doc as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (src.version !== undefined) out.version = src.version;
  out.kind = KIND_NAMES[family];
  for (const [k, v] of Object.entries(src)) {
    if (k === 'version' || k === 'kind') continue;
    out[k] = v;
  }
  return out as T & { kind: (typeof KIND_NAMES)[F] };
}

/** 定义里那一层**元信息**（`{ name, theme, … }`），可能没有。
 *
 *  那一层的键名**就是族名**（`report`），所以这一句是**推出来的**，
 *  不是一个按族分派的 `switch`——加一族时这里不用改（与 `snapshotExtsOf` 同一个路数）。
 *
 *  这是**文件层**唯一要问元信息的地方：改文件名的同时要把定义里那句 `name` 跟着改
 *  （`project-service.ts` 的 `renameReportTitle`）。**它只认下面这三个字段**，
 *  其余字段各族自己声明、这一层不去碰——碰了就是在这一处兼容多族的元信息，
 *  而那正是 `docs/DOC-DECK-CANVAS-PLAN.md` §1 判据要拆掉的东西。
 *
 *  `theme` / `customTheme` 是给**共用层**（`report-theme.ts`）用的：那一套颜色板各族共用，
 *  而它要读的两个键也长在元信息这一层。它们与 `name` 一样是**各族同名**的，所以这里多认两个
 *  不等于开了兼容的口子——文件名与配色本来就是「一份产物叫什么、长什么样」，与族无关。 */
export function metaOf(doc: unknown): ArtifactMeta | undefined {
  if (!doc || typeof doc !== 'object') return undefined;
  const d = doc as { kind?: unknown } & Record<string, unknown>;
  const meta = d[familyOfDoc(d)];
  return meta && typeof meta === 'object' ? (meta as ArtifactMeta) : undefined;
}

/** 元信息那一层里**共用层**认得的字段。
 *
 *  各族的元信息各有一堆自己的键，这里**只列共用层真要读的**——多列一个就多一处
 *  「以为谁在用」的死字段。 */
export interface ArtifactMeta {
  /** 作者写的名字（改文件名时要跟着改，见 `project-service.ts`）。 */
  name?: unknown;
  /** 预置主题名（配色板在 `report-theme.ts`，名字里的 report 是历史）。 */
  theme?: unknown;
  /** 作者逐格改过的那一套颜色；没有 = 这份产物只用预置的一套。 */
  customTheme?: unknown;
}
