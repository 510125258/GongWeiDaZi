import { basename, extname, join, stem } from './path';
import { storagePathFor, groupDirPath } from './storage';
import type { ProjectRecord, ProjectFileItem, ProjectFileKind, ProjectGroup, RunRecord, StorageQuota } from '@gongweidazi/shared';
import { ARTIFACT_FAMILIES, artifactFamilyOf, familyOfDoc, iCanvasKindOfExt, isShareableName, metaOf, presentationNameOf, snapshotExtsOf, withKind } from '@gongweidazi/shared';
import { AppError, StorageQuotaExceededError, throwErr, tr } from './error';
import { buildZip, fileEntry, type ZipEntry } from './zip';
import type { IpcStore } from './store';
import { stat, exists, deleteFile, readText, writeText, moveFile as fsMove, mkdir } from './ipc-fs';

/** 按扩展名归类文件种类。
 *
 *  **画布产物（报表 / 文档 / 演示）那一档查的是后缀表**（`@gongweidazi/shared` 的 `artifact-kinds`）：
 *  它们各自单列一类、不并进 html——树上那一行印的就是类型的标签，并进 html 等于当众告诉用户
 *  「这是一份网页」。**2026-10-09 起只有 `.irt` 一个后缀算报表**（用户口径：
 *  「`'rptw','rpt','docw','pptw'` 这些要直接删除」）——那四个后缀连同文档/演示两族一起删了，
 *  现在它们一律落到 `other`（树上印「其他」）。
 *
 *  `.html`/`.htm` 仍是 html：用户自己放进去的网页、以及**更早那版存量报表**（`.rpt` 之前存的）
 *  都还是这个后缀，它们照旧能预览能导出能分享——也正因为两者同形，这里分不出来、也不该分
 *  （见 `artifact-kinds.ts` 头注释）。 */
export function kindOf(name: string): ProjectFileKind {
  const family = artifactFamilyOf(name);
  if (family) return family;
  const ext = extname(name).toLowerCase();
  // i 族（`.ick`）：这个后缀**自己就是 kind**（不像画布产物那样还有「族句柄」一层）。
  // 判据走 shared 那一张表，不在这里抄后缀字面量——漏一个的症状是树上那行印成「其他」、
  // 点开落进代码编辑器源码视图，两处都不报错。
  //
  // ⚠️ 用 `iCanvasKindOfExt` 而不是 `extname` 的结果本身：`extname` 是**带点**的，
  // 直接 `return ext` 会往库里写 `.ick`（kind 该是不带点的），而那种错法完全静默。
  const ic = iCanvasKindOfExt(ext);
  if (ic) return ic;
  // `.xls/.doc/.ppt` 是 97–2003 的二进制格式：**客户端看不了、但随包 LibreOffice 转得动**
  // （预览/转换/分享前都会转成带 X 的版本）。归到同一族，树上的标签与下载名才跟着对。
  if (['.xlsx', '.xlsm', '.xls'].includes(ext)) return 'excel';
  if (ext === '.csv') return 'csv';
  if (ext === '.tsv') return 'tsv';
  if (ext === '.json') return 'json';
  if (ext === '.md') return 'markdown';
  if (['.txt', '.log', '.py', '.js', '.ts'].includes(ext)) return 'text';
  if (['.html', '.htm'].includes(ext)) return 'html';
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'].includes(ext)) return 'image';
  if (ext === '.pdf') return 'pdf';
  if (ext === '.zip') return 'zip';
  if (ext === '.docx' || ext === '.doc') return 'word';
  if (ext === '.pptx' || ext === '.ppt') return 'ppt';
  return 'other';
}

/** 可否生成云端分享链接。判据在 `artifact-kinds` 的 `SHAREABLE_EXTS` 里——
 *  **必须与接收方页面（web `SharePreviewPage`）的渲染能力严格对齐**，放宽到别的格式
 *  只会造出「点开就报错」的链接。刻意不复用 `kindOf`：那个把 `.xlsm` 也归为 excel，
 *  而 `.xlsm` 从不在可分享集合里。 */
export function isShareableFile(name: string): boolean {
  return isShareableName(name);
}

/** **交出去的时候这份文件叫什么**——与「库里存的是什么」分开算。
 *
 *  产物快照的后缀（`.irt`）只是**内部标记**：那份文件本身
 *  就是一份自包含 HTML 文档。按原名落盘，用户拿到的是一个没有任何程序认识的文件——
 *  双击打不开、拖进浏览器也不认。所以**下载与打包这一条路上**一律还原成 `.html`。
 *
 *  api 侧是**同一个实现**（`artifact-kinds.presentationNameOf`）的另一半调用点：桌面端的下载
 *  根本不经过 api（`sp-file://` scheme 本地读盘，见 `scheme-fetch.ts`），所以两边各调一次。
 *
 *  **只给下载用**：树上的行、分享页顶栏、版本历史认的都是库里的原名，一个字不动。
 *  存量那批 `.html` 快照不在改写范围内：它们本来就叫 `.html`，而 `kindOf` 也认不出它们
 *  （用户自己放进去的网页与它同类），改了反而是错的。 */
export function downloadNameOf(name: string): string {
  return presentationNameOf(name);
}

/** 未取得服务端配额时的默认（0 = 不限，与后端未配置的默认一致）——不设本地虚构上限：配额只对登录用户存在 */const ZERO_QUOTA: StorageQuota = {
  maxFilesPerUser: 0,
  maxBytesPerUser: 0,
  maxBytesPerFile: 0,
};

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(1)}GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)}MB`;
  return `${Math.round(n / 1024)}KB`;
}

/** 画布产物的三件套扩展名：定义 / 快照 / 物化数据。同名同组，改名要一起改（见 `renameFile`）。
 *  快照那一件的**全部后缀**都在这个集合里（含报表特有的存量 `.html`，见 `artifact-kinds` 的
 *  `pairExts`）——把它们一并认着，新旧混着的三件套才不会只改一半
 *  （只动其中几个是最安静的那种坏，见 `renameFile` 的注释）。
 *
 *  **各族合成一个集合**（plan §4.5 里写的是 `artifactExtsOf(family)`，落到这里改成了并集）。
 *  理由是这个入口的**输入说不清家族**：`.json` / `.dataset` 自己不带家族，而改名的对象
 *  完全可能就是它。按并集扫，最坏是同名的另一件也跟着改了名——**看得见**；
 *  按家族扫则会撞上更坏的形态：同名两族并存时，那一件的三件套被劈成两个 stem
 *  （定义改了、快照没改），`pairReportTreeArtifacts` 就此配不上，定义当场漏成单独一行。
 *  宁可多改，不可半改。
 *
 *  ⚠️ 2026-10-09 起只剩报表一族，`.docw`/`.pptw`/`.rptw`/`.rpt` **不在这个集合里了**——
 *  存量那批文件改名时不再与同名的 `.json`/`.dataset` 一起动（它们已经不是产物了）。 */
const ARTIFACT_TRIPLET_EXTS = [
  '.json',
  ...ARTIFACT_FAMILIES.flatMap((f) => snapshotExtsOf(f)).map((e) => `.${e}`),
  '.dataset',
];

/** `renameFile` 的成果：一份文件改了名前后的四个坐标（`renameRunRefs` 按它们改写 run 上的引用）。 */
interface RenamedFile {
  id: string;
  fromName: string;
  fromPath: string;
  toName: string;
  toPath: string;
}

/** 本地 ProjectsService：形状/错误码对齐 API，存储落 SQLite（IpcStore 异步）+ 本地盘（ipc-fs 异步）。
 *  文件内联在 project.files，不做外部化。 */
export class ProjectsService {
  /** 有效配额来源（admin「系统配置」storageQuota 经 /api/site/storage-quota 下发，按登录账号取个性化覆盖 ?? 全局）；
   *  登录状态指示（无 token=匿名本地宽松模式）；未注入配额源一律按 0 = 不限。 */
  constructor(
    private readonly stores: { projects: IpcStore<ProjectRecord>; runs: IpcStore<RunRecord> },
    private readonly filesDir: string,
    private readonly quotaSource?: () => Promise<StorageQuota | null>,
    isLoggedIn?: () => boolean,
  ) {
    this._quotaCache = null;
    this._loggedIn = isLoggedIn ?? (() => false);
  }
  private readonly _loggedIn: () => boolean;
  private _quotaCache: { value: StorageQuota; ts: number } | null;
  /** 冷缓存并发去重：同一瞬间多次读取共享一次 /api/site 拉取（addFile 批量落盘避免重复请求） */
  private _quotaInflight: Promise<StorageQuota | null> | null = null;
  /** 突发去重窗口（5s）：后台改配额后，用户下一次交互即拿到新值；落盘突发内不重复请求 */
  private static readonly QUOTA_CACHE_TTL = 5_000;
  /** 最近一次成功拉取的配额按账号持久化（离线回退用；见 quotaOf 注释） */
  private static readonly QUOTA_STORAGE_KEY_PREFIX = 'gongweidazi:quota:v1:';

  private quotaStorageKey(userId: string): string {
    return `${ProjectsService.QUOTA_STORAGE_KEY_PREFIX}${userId}`;
  }

  private persistQuota(userId: string, q: StorageQuota): void {
    try {
      localStorage.setItem(this.quotaStorageKey(userId), JSON.stringify({ ts: Date.now(), quota: q }));
    } catch {
      /* localStorage 不可用（隐私/禁用）→ 仅内存缓存兜底 */
    }
  }

  private lastKnownQuota(userId: string): StorageQuota | null {
    try {
      const raw = localStorage.getItem(this.quotaStorageKey(userId));
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { quota?: StorageQuota };
      return parsed.quota ?? null;
    } catch {
      return null;
    }
  }

  private async save(project: ProjectRecord): Promise<ProjectRecord> {
    project.updatedAt = new Date().toISOString();
    project.fileCount = (project.files ?? []).length;
    await this.stores.projects.update(project);
    return project;
  }

  /** 同账号内项目名唯一（status 非 archived；可排除自身 id）。名称精确匹配，调用方已 trim。 */
  private async assertUniqueName(userId: string, name: string, excludeId?: string): Promise<void> {
    const ps = await this.stores.projects.list();
    const dup = ps.some((p) => p.userId === userId && p.status !== 'archived' && p.id !== excludeId && p.name === name);
    if (dup) throwErr('PROJECT.DUP_NAME', { name }, 409);
  }

  async create(userId: string, name: string, description?: string): Promise<ProjectRecord> {
    await this.assertUniqueName(userId, name);
    const now = new Date().toISOString();
    const project: ProjectRecord = {
      id: crypto.randomUUID(),
      name,
      description,
      userId,
      status: 'active',
      files: [],
      createdAt: now,
      updatedAt: now,
    };
    await this.stores.projects.create(project);
    return project;
  }

  /** 账号隔离：项目按归属校验（同机多账号互相不可见；导入时绑定当前账号） */
  async getOwned(projectId: string, userId?: string): Promise<ProjectRecord> {
    const project = await this.stores.projects.get(projectId);
    if (!project) throwErr('PROJECT.NOT_FOUND', { id: projectId }, 404);
    if (userId && project.userId !== userId) throwErr('PROJECT.NOT_FOUND', { id: projectId }, 404);
    project.groups = project.groups ?? [];
    const ids = new Set(project.groups.map((g) => g.id));
    for (const g of project.groups) {
      if (g.parentId && !ids.has(g.parentId)) g.parentId = undefined;
    }
    const files = project.files ?? [];
    const count = project.fileCount ?? files.length;
    return { ...project, files, fileCount: count };
  }

  /** 账号隔离：只返回归属当前账号的非归档项目。
   *  有 order 的项目（列表页手动钉序）按 order 升序整体置前；无 order（老数据/新建/云恢复）在尾部按 updatedAt 倒序。 */
  async listByUser(userId: string): Promise<ProjectRecord[]> {
    const ps = await this.stores.projects.list();
    return ps
      .filter((p) => p.userId === userId && p.status !== 'archived')
      .sort((a, b) => {
        const ao = a.order;
        const bo = b.order;
        if (ao !== undefined || bo !== undefined) {
          if (ao === undefined) return 1;
          if (bo === undefined) return -1;
          if (ao !== bo) return ao - bo;
        }
        const t = b.updatedAt.localeCompare(a.updatedAt);
        return t !== 0 ? t : a.createdAt.localeCompare(b.createdAt);
      });
  }

  /** 项目列表全量重排：按 orderedIds 顺序赋 order=0..n-1；未列出的本账号活跃项目保底补尾。
   *  直接 update()（不 bump updatedAt/重算 fileCount）——钉序与「最近更新」解耦，卡片相对时间不变。 */
  async reorderProjects(userId: string, orderedIds: string[]): Promise<void> {
    const actives = (await this.stores.projects.list()).filter((p) => p.userId === userId && p.status !== 'archived');
    const byId = new Map(actives.map((p) => [p.id, p]));
    const seen = new Set<string>();
    const seq: string[] = [];
    for (const id of orderedIds) {
      if (byId.has(id) && !seen.has(id)) {
        seen.add(id);
        seq.push(id);
      }
    }
    for (const p of actives) if (!seen.has(p.id)) seq.push(p.id);
    for (let i = 0; i < seq.length; i++) {
      const p = byId.get(seq[i])!;
      p.order = i;
      await this.stores.projects.update(p);
    }
  }

  /** 恢复默认排序 = 清空全部 order（移除该键）→ 回到纯 updatedAt 倒序。不 bump updatedAt。 */
  async resetProjectsOrder(userId: string): Promise<void> {
    const actives = (await this.stores.projects.list()).filter((p) => p.userId === userId && p.status !== 'archived');
    for (const p of actives) {
      if (p.order === undefined) continue;
      p.order = undefined;
      await this.stores.projects.update(p);
    }
  }

  async updateName(projectId: string, name: string, userId?: string): Promise<ProjectRecord> {
    const p = await this.getOwned(projectId, userId);
    await this.assertUniqueName(p.userId, name, p.id);
    p.name = name;
    return this.save(p);
  }

  async archive(projectId: string, userId?: string): Promise<ProjectRecord> {
    const p = await this.getOwned(projectId, userId);
    p.status = 'archived';
    return this.save(p);
  }

  async makeFileItem(absolutePath: string, name: string, groupId?: string): Promise<ProjectFileItem> {
    const [size] = await stat(absolutePath);
    return {
      id: crypto.randomUUID(),
      name,
      kind: kindOf(name),
      size,
      status: 'ready',
      path: absolutePath,
      group: groupId || undefined,
      createdAt: new Date().toISOString(),
    };
  }

  async assertQuota(userId: string, addFiles: number, addBytes: number): Promise<void> {
    const { quota: q, known } = await this.quotaOf(userId);
    // 登录用户离线且从未成功拉取过配额 → 真未知：不放行也不虚构上限（虚构会与云真实值冲突），
    // 抛明确错误提示联网校验，堵住「离线窗口无限产出、云端收不进」的洞；未登录（匿名本地宽松）维持 0=不限 现行为
    if (!known && this._loggedIn()) {
      throw new AppError('QUOTA.CHECK_UNAVAILABLE', {}, 400);
    }
    if (q.maxBytesPerFile && addBytes > q.maxBytesPerFile) {
      throw new StorageQuotaExceededError('QUOTA.SINGLE_FILE_TOO_LARGE', { max: fmtBytes(q.maxBytesPerFile) });
    }
    const usage = await this.getUserUsage(userId);
    if (q.maxFilesPerUser && usage.files + addFiles > q.maxFilesPerUser) {
      throw new StorageQuotaExceededError('QUOTA.TOO_MANY_FILES', { used: usage.files, total: q.maxFilesPerUser });
    }
    if (q.maxBytesPerUser && usage.bytes + addBytes > q.maxBytesPerUser) {
      throw new StorageQuotaExceededError('QUOTA.STORAGE_FULL', { used: fmtBytes(usage.bytes), total: fmtBytes(q.maxBytesPerUser) });
    }
  }

  async addFile(project: ProjectRecord, file: ProjectFileItem): Promise<ProjectRecord> {
    await this.assertQuota(project.userId, 1, file.size);
    const dup = (project.files ?? []).some(
      (f) => (f.group ?? undefined) === file.group && f.name === file.name,
    );
    if (dup) throwErr('PROJECT.DUP_FILE', { name: file.name });
    (project.files ??= []).push(file);
    return this.save(project);
  }

  async batchAddFiles(project: ProjectRecord, files: ProjectFileItem[]): Promise<ProjectRecord> {
    if (!files.length) return project;
    await this.assertQuota(project.userId, files.length, files.reduce((s, f) => s + f.size, 0));
    (project.files ??= []).push(...files);
    return this.save(project);
  }

  async removeFile(projectId: string, fileId: string, userId?: string): Promise<ProjectRecord> {
    const p = await this.getOwned(projectId, userId);
    const idx = (p.files ?? []).findIndex((f) => f.id === fileId);
    if (idx < 0) throwErr('FILE.NOT_FOUND', { id: fileId }, 404);
    const [file] = p.files.splice(idx, 1);
    try {
      await deleteFile(file.path);
    } catch {
      // 文件可能被占用，忽略
    }
    return this.save(p);
  }

  async listFilesPaged(
    projectId: string,
    opts: { groupId?: string; offset?: number; limit?: number; sort?: 'latest' },
    userId?: string,
  ): Promise<{ files: ProjectFileItem[]; total: number }> {
    const p = await this.getOwned(projectId, userId);
    let files = [...(p.files ?? [])];
    if (opts.groupId) files = files.filter((f) => (f.group ?? undefined) === opts.groupId);
    if (opts.sort === 'latest') files.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const total = files.length;
    const offset = opts.offset ?? 0;
    const limit = opts.limit ?? 100;
    return { files: files.slice(offset, offset + limit), total };
  }

  async saveFileContent(projectId: string, fileId: string, content: string, userId?: string): Promise<{ size: number }> {
    const p = await this.getOwned(projectId, userId);
    const file = (p.files ?? []).find((f) => f.id === fileId);
    if (!file) throwErr('FILE.NOT_FOUND', { id: fileId }, 404);
    await writeText(file.path, content);
    const [size] = await stat(file.path);
    file.size = size;
    await this.save(p);
    return { size: file.size };
  }

  /** 取项目内单个文件（本地内联，无外部化；port 自 api） */
  async getFileInProject(projectId: string, fileId: string, userId?: string): Promise<ProjectFileItem> {
    const p = await this.getOwned(projectId, userId);
    const f = (p.files ?? []).find((x) => x.id === fileId);
    if (!f) throwErr('FILE.NOT_FOUND', { id: fileId }, 404);
    return f;
  }

  /** 批量取文件（AI 执行输入列表；port 自 api） */
  async getFilesByIds(projectId: string, ids: string[], userId?: string): Promise<ProjectFileItem[]> {
    if (ids.length === 0) return [];
    const p = await this.getOwned(projectId, userId);
    return (p.files ?? []).filter((f) => ids.includes(f.id));
  }

  /** 更新文件列表/分组（AI 产出落盘、分组改名后落库） */
  async updateFiles(project: ProjectRecord): Promise<ProjectRecord> {
    return this.save(project);
  }

  /** 账号隔离：只统计归属当前账号的项目（配额按账号计） */
  async getUserUsage(userId: string): Promise<{ files: number; bytes: number }> {
    const projects = (await this.stores.projects.list()).filter((p) => p.userId === userId);
    let files = 0;
    let bytes = 0;
    for (const p of projects) {
      files += (p.files ?? []).length;
      bytes += (p.files ?? []).reduce((s, f) => s + f.size, 0);
    }
    return { files, bytes };
  }

  /** 有效配额解析（含 known 语义）。在线成功拉取 → 5s 内存去重 + 按账号持久化最近已知值；
   *  拉不到（离线/接口失败/未登录）→ 已登录则回退该账号最近一次已知配额；真未知返回 known:false（0=不限）。 */
  private async quotaOf(userId: string): Promise<{ quota: StorageQuota; known: boolean }> {
    const now = Date.now();
    if (this._quotaCache && now - this._quotaCache.ts < ProjectsService.QUOTA_CACHE_TTL) {
      return { quota: this._quotaCache.value, known: true };
    }
    if (!this._quotaInflight) {
      this._quotaInflight = this.quotaSource
        ? this.quotaSource()
            .then((q) => {
              if (q) {
                this._quotaCache = { value: q, ts: Date.now() };
                this.persistQuota(userId, q);
              }
              return q;
            })
            .catch(() => null)
            .finally(() => {
              this._quotaInflight = null;
            })
        : Promise.resolve(null);
    }
    const fresh = await this._quotaInflight;
    if (fresh) return { quota: fresh, known: true };
    if (this._loggedIn()) {
      const lastKnown = this._quotaCache?.value ?? this.lastKnownQuota(userId);
      if (lastKnown) return { quota: lastKnown, known: true };
    }
    return { quota: ZERO_QUOTA, known: false };
  }

  /** 有效配额（信息用途：存储胶囊/预检显示；0=不限 即合理值，不抛） */
  async effectiveQuotaOf(userId: string): Promise<StorageQuota> {
    return (await this.quotaOf(userId)).quota;
  }

  /** 批量下载为 ZIP（浏览器版 zip：Uint8Array，STORE 不压缩）。文件读取经 ipc-fs 异步。 */
  async batchDownload(
    projectId: string,
    opts: { ids?: string[]; groupId?: string; runId?: string; all?: boolean },
    userId?: string,
  ): Promise<{ zip: Uint8Array; filename: string }> {
    const p = await this.getOwned(projectId, userId);
    const entries: ZipEntry[] = [];
    const seen = new Set<string>();
    const push = async (rawName: string, path: string): Promise<void> => {
      // 报表快照在 zip 里也叫 `.html`（见 `downloadNameOf`）：解压出来双击就能开。
      // 去重按**改名后**的条目名算——两份本来不同名的文件（`.irt` 与存量的 `.html`）
      // 可能落到同一个条目上，而 zip 里出现两条同名条目比少一条更坏。
      const name = downloadNameOf(rawName);
      if (seen.has(name)) return;
      if (!(await exists(path))) return;
      seen.add(name);
      entries.push(await fileEntry(name, path));
    };

    if (opts.runId) {
      const run = await this.stores.runs.get(opts.runId);
      if (!run || run.projectId !== projectId) throwErr('RUN.NOT_FOUND', {}, 404);
      for (const f of run.outputFiles ?? []) await push(f.name, f.path);
    } else if (opts.ids?.length) {
      for (const id of opts.ids) {
        const f = (p.files ?? []).find((x) => x.id === id);
        if (f) await push(f.name, f.path);
      }
    } else if (opts.all) {
      // 全量导出：根级文件放 zip 根，分组文件按分组目录层级放（与分组打包同目录结构）
      const groups = p.groups ?? [];
      const dirByGroup = new Map<string, string>();
      const pathOf = (g: ProjectGroup): string => {
        const cached = dirByGroup.get(g.id);
        if (cached) return cached;
        const parentPath = g.parentId ? pathOf(groups.find((x) => x.id === g.parentId)!) : '';
        const pp = parentPath ? `${parentPath}/${g.name}` : g.name;
        dirByGroup.set(g.id, pp);
        return pp;
      };
      for (const f of p.files ?? []) {
        if (!f.group) {
          await push(f.name, f.path);
        } else {
          const g = groups.find((x) => x.id === f.group);
          const dir = g ? pathOf(g) : '';
          await push(dir ? `${dir}/${f.name}` : f.name, f.path);
        }
      }
    } else if (opts.groupId) {
      const groups = p.groups ?? [];
      const subIds = collectGroupSubtree(groups, opts.groupId);
      const dirByGroup = new Map<string, string>();
      const pathOf = (g: ProjectGroup): string => {
        const cached = dirByGroup.get(g.id);
        if (cached) return cached;
        const parentPath = g.parentId ? pathOf(groups.find((x) => x.id === g.parentId)!) : '';
        const pp = parentPath ? `${parentPath}/${g.name}` : g.name;
        dirByGroup.set(g.id, pp);
        return pp;
      };
      for (const f of (p.files ?? []).filter((f) => f.group && subIds.has(f.group))) {
        const dir = pathOf(groups.find((g) => g.id === f.group)!);
        await push(`${dir}/${f.name}`, f.path);
      }
    }
    if (entries.length === 0) throwErr('FILE.NOT_FOUND', {}, 404);
    return { zip: buildZip(entries), filename: `${p.name}.zip` };
  }

  // ---- 分组 ----
  async createGroup(projectId: string, name: string, parentId?: string, userId?: string): Promise<ProjectRecord> {
    const p = await this.getOwned(projectId, userId);
    const group: ProjectGroup = { id: crypto.randomUUID(), name: name || tr('project.group.untitled', { defaultValue: '未命名分组' }), parentId: parentId || undefined };
    (p.groups ??= []).push(group);
    return this.save(p);
  }

  /** 分组磁盘目录路径（树镜像存储）：filesDir/<projectId>/<groupPath>；根级=项目目录 */
  /** 项目在盘上的**根目录**（`filesDir/<项目 id>`）。
   *  生成类工具（二维码/密码/造数据）没有源文件，「落在源文件旁边」那条规矩用不上，
   *  它们的产出就落这儿——随后照常登记回项目树。 */
  rootDirOf(p: ProjectRecord): string {
    return join(this.filesDir, p.id);
  }

  private groupDiskPath(p: ProjectRecord, g: ProjectGroup): string {
    const gp = groupDirPath(p, g.id);
    return gp ? join(this.filesDir, p.id, ...gp.split('/')) : join(this.filesDir, p.id);
  }

  /** 移动磁盘目录并回写该组子树所有文件的 path（含子分组文件） */
  private async moveGroupDisk(p: ProjectRecord, oldDir: string, newDir: string): Promise<void> {
    if (oldDir === newDir) return;
    await mkdir(join(newDir, '..')).catch(() => {});
    await fsMove(oldDir, newDir);
    const prefix = oldDir + '\\';
    for (const f of p.files ?? []) {
      if (f.path.startsWith(prefix)) f.path = newDir + '\\' + f.path.slice(prefix.length);
    }
  }

  async renameGroup(projectId: string, groupId: string, name: string, userId?: string): Promise<ProjectRecord> {
    const p = await this.getOwned(projectId, userId);
    const g = (p.groups ?? []).find((x) => x.id === groupId);
    if (!g) throwErr('PROJECT.NOT_FOUND', {}, 404);
    const oldDir = this.groupDiskPath(p, g);
    g.name = name || tr('project.group.untitled', { defaultValue: '未命名分组' });
    await this.moveGroupDisk(p, oldDir, this.groupDiskPath(p, g));
    return this.save(p);
  }

  async moveGroup(projectId: string, groupId: string, parentId?: string, userId?: string): Promise<ProjectRecord> {
    const p = await this.getOwned(projectId, userId);
    const g = (p.groups ?? []).find((x) => x.id === groupId);
    if (!g) throwErr('PROJECT.NOT_FOUND', {}, 404);
    if (g.parentId === (parentId || undefined)) return this.save(p);
    const oldDir = this.groupDiskPath(p, g);
    g.parentId = parentId || undefined;
    await this.moveGroupDisk(p, oldDir, this.groupDiskPath(p, g));
    return this.save(p);
  }

  async deleteGroup(
    projectId: string,
    groupId: string,
    userId?: string,
  ): Promise<{ record: ProjectRecord; groupsRemoved: number; filesRemoved: number; removedPaths: string[] }> {
    const p = await this.getOwned(projectId, userId);
    const removed = collectGroupSubtree(p.groups ?? [], groupId);
    // 组内文件（含全部子分组文件）删除：磁盘 + 元数据。与删除确认文案「文件将被删除，不可恢复」一致
    const kept: ProjectFileItem[] = [];
    const removedPaths: string[] = [];
    let filesRemoved = 0;
    for (const f of p.files ?? []) {
      if (f.group && removed.has(f.group)) {
        try {
          await deleteFile(f.path);
        } catch {
          /* 文件可能被占用，忽略 */
        }
        removedPaths.push(f.path);
        filesRemoved += 1;
      } else {
        kept.push(f);
      }
    }
    p.files = kept;
    p.groups = (p.groups ?? []).filter((g) => !removed.has(g.id));
    await this.save(p);
    // removedPaths 回给调用方：源文件没了，挂在它上面的数据集也该一起回收，而这里看不到编排层
    return { record: p, groupsRemoved: removed.size, filesRemoved, removedPaths };
  }

  async reorderGroup(projectId: string, groupId: string, insertBeforeId?: string, userId?: string): Promise<ProjectRecord> {
    return this.moveItem(projectId, 'group', groupId, insertBeforeId, userId);
  }

  async reorderFile(projectId: string, fileId: string, insertBeforeId?: string, userId?: string): Promise<ProjectRecord> {
    return this.moveItem(projectId, 'file', fileId, insertBeforeId, userId);
  }

  /** 移动文件到分组（groupId 缺省/空 = 移到根级）。跨组移动后重置 order（新组按序排尾）。 */
  async moveFile(projectId: string, fileId: string, groupId?: string, userId?: string): Promise<ProjectRecord> {
    const p = await this.getOwned(projectId, userId);
    const f = (p.files ?? []).find((x) => x.id === fileId);
    if (!f) throwErr('FILE.NOT_FOUND', { id: fileId }, 404);
    if (groupId && !(p.groups ?? []).some((g) => g.id === groupId)) throwErr('PROJECT.NOT_FOUND', {}, 404);
    const newGroup = groupId || undefined;
    // 树镜像存储：磁盘文件移到新组路径（原名不变），更新 path
    const newPath = storagePathFor(this.filesDir, p, newGroup, f.name);
    if (f.path !== newPath) {
      try {
        await fsMove(f.path, newPath);
        f.path = newPath;
      } catch {
        /* 移动失败保持原路径（DB 与磁盘仍一致） */
      }
    }
    f.group = newGroup;
    f.order = undefined;
    return this.save(p);
  }

  /** 给文件改名：树里那一行与磁盘上那份一起改（与 `moveFile` 同一条口径）。
   *
   *  **扩展名不许改**：`kind` 是存下来的、由扩展名推出来的（见 `kindOf`），换了扩展名这份文件在
   *  树里仍是旧类型——图标、预览、可分享判定全都对不上，而界面上一眼看不出哪里不对。
   *
   *  **报表产物三件套一起改**：`<名>.json`（定义）/`<名>.irt`（快照，更早那版还有 `<名>.html`）/`<名>.dataset`
   *  （物化数据）同名同组。只改一个是最安静的那种坏：「查看 JSON」按同名找伴生文件，会当场消失；而取数与
   *  报表行聚合按后缀找，看起来照常——于是用户以为没事。同组里凑成一套（≥2 个）才一起改。
   *
   *  **盘上动不了就不改库**（与 `moveFile` 同款）：那一份保持原名原路径，DB 与磁盘仍一致；
   *  一份都没动成就整条空转。
   *
   *  run 上那几处引用由 `renameRunRefs` 接着改写——本服务只认识项目与磁盘，不认识 run 的语义。 */
  async renameFile(projectId: string, fileId: string, name: string, userId?: string): Promise<ProjectRecord> {
    const p = await this.getOwned(projectId, userId);
    const f = (p.files ?? []).find((x) => x.id === fileId);
    if (!f) throwErr('FILE.NOT_FOUND', { id: fileId }, 404);
    const next = name.trim();
    if (!next || next === f.name) return this.save(p);

    const ext = extname(f.name).toLowerCase();
    if (extname(next).toLowerCase() !== ext) throwErr('FILE.RENAME_EXT', { ext }, 400);
    if (hasSiblingSameName(p.groups ?? [], p.files ?? [], 'file', f.group, next, f.id)) {
      throwErr('FILE.RENAME_DUP', { name: next }, 409);
    }

    const sameStem = (n: string) => stem(n) === stem(f.name);
    const trio = ARTIFACT_TRIPLET_EXTS.includes(ext)
      ? (p.files ?? []).filter(
          (x) =>
            x.id !== f.id
            && (x.group ?? undefined) === (f.group ?? undefined)
            && ARTIFACT_TRIPLET_EXTS.includes(extname(x.name).toLowerCase())
            && sameStem(x.name),
        )
      : [];
    const targets = trio.length ? [f, ...trio] : [f];

    const moved: RenamedFile[] = [];
    for (const t of targets) {
      const toName = `${stem(next)}${extname(t.name).toLowerCase()}`;
      const toPath = storagePathFor(this.filesDir, p, t.group, toName);
      try {
        if (t.path !== toPath) await fsMove(t.path, toPath);
      } catch {
        continue; // 盘上没动 → 这一份的名字也不改（DB 与磁盘仍一致）
      }
      moved.push({ id: t.id, fromName: t.name, fromPath: t.path, toName, toPath });
      t.name = toName;
      t.path = toPath;
    }
    const saved = await this.save(p);
    await this.renameRunRefs(projectId, moved);
    return saved;
  }

  /** 改名之后：把 run 上对这几个文件的引用一并改写。
   *
   *  三处，缺一处就是**静默失效**（报表看着还在，点下去才报读不到）：
   *  `outputFiles[]`（按 file id 认——导出、产物索引、树里成对关系都读它）、`reportPath`
   *  （定义本体在树里的位置，「设计报表」与导出按它去读定义）、`reportArtifacts[]`（`out/<名>…`
   *  那几条 relPath，`artifactJsonPathOf` 拿它的 basename 回 `outputFiles` 里找同名条目）。
   *
   *  改的是**报表定义本体**时，再把定义里那句 `report.name` 也改成新名字：产物名由它推出来
   *  （`artifactNames`），不改的话下一次保存会在树里另起一份**旧名**的 `.json`，用户看到的
   *  是「我改过名的那份被撇在一边，又冒出来一份」。读不动/不是报表结构就只改名、不动内容。 */
  private async renameRunRefs(projectId: string, moved: RenamedFile[]): Promise<void> {
    if (!moved.length) return;
    const byId = new Map(moved.map((m) => [m.id, m]));
    const byFromPath = new Map(moved.map((m) => [m.fromPath, m]));
    const byFromName = new Map(moved.map((m) => [m.fromName, m]));
    for (const run of await this.stores.runs.list()) {
      if (run.projectId !== projectId) continue;
      let touched = false;
      for (const out of run.outputFiles ?? []) {
        const hit = byId.get(out.id);
        if (!hit) continue;
        out.name = hit.toName;
        out.path = hit.toPath;
        touched = true;
      }
      const def = run.reportPath ? byFromPath.get(run.reportPath) : undefined;
      if (def) {
        run.reportPath = def.toPath;
        touched = true;
      }
      if (run.reportArtifacts?.length) {
        const next = run.reportArtifacts.map((rel) => {
          const hit = byFromName.get(basename(rel));
          return hit ? rel.slice(0, rel.length - basename(rel).length) + hit.toName : rel;
        });
        if (next.some((x, i) => x !== run.reportArtifacts![i])) {
          run.reportArtifacts = next;
          touched = true;
        }
      }
      if (touched) await this.stores.runs.update(run);
      if (def && extname(def.toName).toLowerCase() === '.json') {
        await this.renameReportTitle(def.toName, def.toPath);
      }
    }
  }

  /** 定义里那句 `name` 跟着文件走（见 `renameRunRefs` 的注释）。
   *  **层在哪由 `metaOf` 推**：那一层的键名就是族名，所以这里不认「这是哪一族」，
   *  只认「这份定义有没有那一层、里面有没有一个字符串 `name`」。
   *
   *  **判别位在这一步补上**（`docs/ARTIFACT-KIND-PLAN.md` §4 C 块）：这一处是写点里唯一
   *  **不知道族**的——它只看文件。所以族只能从文件里那个判别位读（`familyOfDoc`）。
   *  ⚠️ 2026-10-09 起族只剩报表一个、也没有别名表了：`familyOfDoc` 认不出的一律回落报表
   *  （改名前的 `"rptw"` 走的正是这条），盖完就写成 `"irt"`。**没有名字那一层时早返回**，
   *  不为了盖章去动一份本来不该动的文件。 */
  private async renameReportTitle(fileName: string, filePath: string): Promise<void> {
    try {
      const doc: unknown = JSON.parse(await readText(filePath));
      const meta = metaOf(doc);
      if (!meta || typeof meta.name !== 'string') return;
      meta.name = stem(fileName);
      const family = familyOfDoc((doc ?? {}) as { kind?: unknown });
      await writeText(filePath, JSON.stringify(withKind(doc as object, family), null, 2));
    } catch {
      /* 读不动就只改名，不动内容 */
    }
  }

  /** 同父级混合排序（文件 + 分组共享序号）：按提交的 {kind,id} 全量列表赋 order = index。 */
  async reorderSiblings(
    projectId: string,
    parentGroupId: string | undefined,
    order: { kind: 'file' | 'group'; id: string }[],
    userId?: string,
  ): Promise<ProjectRecord> {
    const p = await this.getOwned(projectId, userId);
    const files = p.files ?? [];
    const groups = p.groups ?? [];
    const fileById = new Map(files.map((f) => [f.id, f]));
    const groupById = new Map(groups.map((g) => [g.id, g]));
    // 提交列表外的同级子项（前端全量提交后一般不存在）：追加到末尾，保证不丢
    const extraFiles = files.filter((f) => (f.group ?? undefined) === parentGroupId && !order.some((o) => o.kind === 'file' && o.id === f.id));
    const extraGroups = groups.filter((g) => (g.parentId ?? undefined) === parentGroupId && !order.some((o) => o.kind === 'group' && o.id === g.id));
    const refs = [
      ...order,
      ...extraFiles.map((f) => ({ kind: 'file' as const, id: f.id })),
      ...extraGroups.map((g) => ({ kind: 'group' as const, id: g.id })),
    ];
    refs.forEach((ref, i) => {
      if (ref.kind === 'file') {
        const f = fileById.get(ref.id);
        if (f) f.order = i;
      } else {
        const g = groupById.get(ref.id);
        if (g) g.order = i;
      }
    });
    return this.save(p);
  }

  private async moveItem(
    projectId: string,
    kind: 'file' | 'group',
    id: string,
    insertBeforeId: string | undefined,
    userId?: string,
  ): Promise<ProjectRecord> {
    const p = await this.getOwned(projectId, userId);
    const arr = kind === 'file' ? (p.files as unknown as { id: string }[]) ?? [] : (p.groups as unknown as { id: string }[]) ?? [];
    const idx = arr.findIndex((x) => x.id === id);
    if (idx < 0) throwErr('PROJECT.NOT_FOUND', {}, 404);
    const [item] = arr.splice(idx, 1);
    const beforeIdx = insertBeforeId ? arr.findIndex((x) => x.id === insertBeforeId) : -1;
    arr.splice(beforeIdx === -1 ? arr.length : beforeIdx, 0, item);
    return this.save(p);
  }
}

/** 分组子树 id 集合（含自身） */
export function collectGroupSubtree(groups: ProjectGroup[], rootId: string): Set<string> {
  const out = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const g of groups) {
      if (g.parentId && out.has(g.parentId) && !out.has(g.id)) {
        out.add(g.id);
        changed = true;
      }
    }
  }
  return out;
}

/** 同级同类型重名检测（AI 产出落盘/分组创建用；port 自 api projects.service） */
export function hasSiblingSameName(
  groups: ProjectGroup[],
  files: ProjectFileItem[],
  kind: 'group' | 'file',
  parentId: string | undefined,
  name: string,
  excludeId?: string,
): boolean {
  if (kind === 'group') {
    return groups.some((g) => (g.parentId ?? undefined) === parentId && g.name === name && g.id !== excludeId);
  }
  return files.some((f) => (f.group ?? undefined) === parentId && f.name === name && f.id !== excludeId);
}
