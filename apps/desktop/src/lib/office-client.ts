import { fetch } from './fetch';
import { tr } from './error';
import type { PageSetup } from './artifact-geometry';
import type { ReportKindName } from '@gongweidazi/shared';

/** 单次 sidecar 请求的兜底超时（毫秒）。从前是 `CLIENT_CONFIG.SCRIPT_TIMEOUT_SEC + 30s`——
 *  那套 build 期 env 覆盖随 `run-script` / `data-exec` 那条链一起删了，数值按原样搬过来。
 *  必须比 sidecar 自己的 `real-exec` 超时（如 120s）久，否则两边赛跑：客户端先超时 →
 *  误报「连接失败」，而不是 sidecar 的真实超时原因。 */
const HTTP_TIMEOUT_MS = 270_000;


/** 本地计算 sidecar（tools/office-service 原样打包）客户端。port 自 office-client.service.ts。
 *
 *  ⚠️ 抛出去的 message **会原样上屏**（工具箱那些报错提示就是它）——所以里面不许出现
 *     内部实现名（「office 服务」这类），固定措辞走 `err.tool.*` 语言包，引擎给的那句人话原样透出。
 *  字节一律 base64 字符串（浏览器无 Buffer；读盘经 ipc-fs）。fetch 走 tauri-plugin-http（CORS 绕行）。 */
export class OfficeServiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OfficeServiceError';
  }
}

/** real-exec 结果（脚本业务失败是正常结果，不抛错） */
export interface RealExecResult {
  ok: boolean;
  category?: string;
  message?: string;
  stdout?: string;
  blockedOps?: string[];
}

/** 工作簿样本（sidecar snapshot）：结构 + 前 N 行（columns=表头，rows=数据行） */
export interface WorkbookSnapshot {
  name: string
  rowCount: number
  columns: string[]
  rows: unknown[][]
  truncated?: boolean
  sampled?: boolean
  error?: string
}

/**
 * 文档样本（sidecar `snapshot` 的 doc 族）：段落（**带样式名**）+ 表格规模与左上角样本。
 * 样式名用 `NameLocal`，即用户在界面上看到的那个（「标题 1」/「正文」）。
 */
export interface DocSnapshot {
  kind: 'doc'
  name?: string
  paragraphCount: number
  /** `index` 是 `Paragraphs` 里的**真实序号**（从 1 起）——空段落被跳过了，
   *  所以"列表里的第 n 条"≠"`doc.Paragraphs(n)`"，模型改第几段要按它写。 */
  paragraphs: { index: number; style: string; text: string }[]
  tables: { index: number; rows: number; cols: number; sample: string[][] }[]
  truncated?: boolean
}

/** 演示样本（sidecar `snapshot` 的 deck 族）：逐页的**文字**（按形状顺序，标题通常在最前） */
export interface DeckSnapshot {
  kind: 'deck'
  name?: string
  slideCount: number
  slides: { index: number; texts: string[] }[]
  truncated?: boolean
}

/** sidecar `snapshot` 的返回：**形状按族不同**（表格是每表一条的数组；文档/演示是单个对象） */
export type OpenFileSnapshot = WorkbookSnapshot[] | DocSnapshot | DeckSnapshot

/**
 * 三族文件（`sheet`/`doc`/`deck`）由后缀定，见 sidecar 的 `family_of_path`。
 *
 * 引擎名是**两套应用**的粒度：MS Office 三族各一个名（三个独立程序，本机可能只装一部分），
 * WPS 只有一个名（`wps`）——它的三族由文件后缀在 sidecar 里分派（WPS 表格/文字/演示是三个应用）。
 */
export type OfficeFamily = 'sheet' | 'doc' | 'deck'
export type OfficeEngine = 'excel' | 'word' | 'ppt' | 'wps'

/** 本机装没装：MS 三族 + WPS 三族（`wps` 只表示装了 WPS 表格） */
export interface OfficeEngines {
  excel: boolean
  word: boolean
  ppt: boolean
  wps: boolean
  wps_word: boolean
  wps_ppt: boolean
}

/** 文件后缀 → 族（与 sidecar 的 `family_of_path` 同一套；认不出按 sheet，老行为不变） */
export function familyOfPath(path: string): OfficeFamily {
  const ext = (path.match(/\.[^.\\/]+$/)?.[0] ?? '').toLowerCase()
  if (['.docx', '.docm', '.doc', '.dotx', '.dot', '.rtf', '.odt', '.wps'].includes(ext)) return 'doc'
  if (['.pptx', '.pptm', '.ppt', '.ppsx', '.potx', '.dps'].includes(ext)) return 'deck'
  return 'sheet'
}

/* ─────────────────────────────────────────────────────────────────────────
 * 报表 / 数据集类型层：随三族在 2026-10-01 删掉，2026-10-09 恢复编辑器时搬回来
 * （源：8e1028a^ 的 office-client.ts；doc/deck 两族的类型**没搬**）。
 * 搬的是**类型声明**，一个字节都没改；要改先看 docs/REPORT-EDITOR-RESTORE-PLAN.md。
 * ───────────────────────────────────────────────────────────────────────── */

/** office 服务 `run-script` 产出文件（share 模式含 relPath，宿主从共享卷读取） */
export interface OfficeOutputFile {
  name: string;
  data?: string; // base64（legacy 模式 / 宿主读取后填充）
  relPath?: string; // share 模式：共享卷内相对路径
  size?: number;
}

/** agent exec-tool 产出文件 */
export interface OfficeToolOutput {
  name: string;
  relPath: string;
  size?: number;
}

/** agent exec-tool 响应（业务 ok:false 返回而非抛错，供 LLM 自修正） */
export interface OfficeToolResult {
  ok: boolean;
  markdown: string;
  outputs?: OfficeToolOutput[];
  current?: string;
  category?: string;
}

/** office 服务 `run-script` 响应 */
export interface OfficeRunResult {
  ok: boolean;
  outputs: OfficeOutputFile[];
  stdout: string;
  stderr: string;
  message?: string;
  exitCode?: number;
  category?: string;
  blockedOps?: string[];
  share?: boolean;
}

/** 客户端运行配置（浏览器无 process.env；可用 Vite 构建期 env 覆盖，缺省常量） */
export interface ClientConfig {
  SCRIPT_TIMEOUT_SEC: number;
  OFFICE_DATA_EXEC_TIMEOUT_CAP_SEC: number;
  /** 数据集导入：几十万行的 xlsx 解析 + 灌 DuckDB 是长任务，吃默认超时会被误判成连接失败 */
  DATASET_IMPORT_TIMEOUT_SEC: number;
}

function envNum(v: string | undefined, fallback: number): number {
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const VITE_ENV = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;

export const CLIENT_CONFIG: ClientConfig = {
  SCRIPT_TIMEOUT_SEC: envNum(VITE_ENV?.VITE_SCRIPT_TIMEOUT_SEC, 240),
  OFFICE_DATA_EXEC_TIMEOUT_CAP_SEC: envNum(VITE_ENV?.VITE_OFFICE_DATA_EXEC_TIMEOUT_CAP_SEC, 1200),
  DATASET_IMPORT_TIMEOUT_SEC: envNum(VITE_ENV?.VITE_DATASET_IMPORT_TIMEOUT_SEC, 600),
};

/** 列画像（sidecar datasets.py）：类型 + 分布 + 统计。 */
export interface DatasetColumnProfile {
  name: string;
  type: 'string' | 'number' | 'date' | 'boolean' | 'currency' | 'percentage';
  /** DuckDB 原始类型；type 是映射后的产品词表 */
  rawType: string;
  nullRate: number;
  distinctCount: number;
  min?: unknown;
  max?: unknown;
  sum?: number | null;
  avg?: number | null;
  /** 仅在基数有界且非全唯一时出现（单号/姓名这类列没有「取值分布」可言） */
  topValues?: { value: unknown; count: number }[];
  unsupportedRawType?: boolean;
  /** **这一列能不能当日期用**（判据 `semantic.is_date_like`：看值不看列名，`2024-03-15` 这种
   *  文本列同样算）。**画像里本来没有这一笔**——它是 `dataset_inspect` 两处出口现算加上去的：
   *  概览那份（`sheets[].columns`）一直带着，详情形（点了 sheet / 带 `join` 的关联源）从 2026-09-24
   *  起也带上。设计器的字段下拉全靠它决定给不给日期控件，而**关联源的字段清单只走详情形**。 */
  dateLike?: boolean;
}

export interface DatasetSheetProfile {
  name: string;
  rowCount: number;
  columns: DatasetColumnProfile[];
  sampleRows: Record<string, unknown>[];
  /** 含导入期的列名改写备注（空列名按位置命名、重名列改名）——那些事实只在导入那一刻存在 */
  qualityIssues: string[];
}

export interface DatasetProfile {
  datasetId: string;
  projectId: string;
  importedAt: string;
  sheets: DatasetSheetProfile[];
}

export interface DatasetImportResult {
  ok: boolean;
  category?: string;
  message?: string;
  datasetId?: string;
  datasetDir?: string;
  source?: string;
  sheets?: { name: string; tableName: string; rows: number; columns: number }[];
  warnings?: string[];
}

export interface DatasetProfileResult {
  ok: boolean;
  category?: string;
  message?: string;
  profilePath?: string;
  profile?: DatasetProfile;
}

/** 语义层维度（sidecar semantic.py）。LLM 只说名字，列名映射在这一层，用户改不了也不用改。 */
export interface SemanticDimension {
  name: string;
  column: string;
  type: string;
  /** 唯一值个数（日期轴取源列的基数） */
  cardinality: number;
  /** 日期轴：month / year / quarter / day。查询层据此编译 date_trunc */
  transform?: string;
}

/** 度量表达式是**结构化对象**而不是字符串——仓里因此不存在任何「度量表达式字符串」，
 *  查询层也就不需要表达式解析器（解析漏一个 case 就是一条进 SQL 的路）。
 *
 *  `ratio`（比值）与 `sub`（差值）是**同一种二元节点**，只是算的算子不同，两个都能递归。
 *  它们在 cube 里也是同一种归并节点（`{"div":[a,b]}` / `{"sub":[a,b]}`，见 `report_cube`）：
 *  分子分母、左项右项各自按当下的分组归并出来再算，所以**筛选器一改它们跟着变**——
 *  这正是「算完冻住」那版做不到的（见 `docs/REPORT-TASK-PLAN-V2.md` §3）。
 *
 *  `pct`（占比）是**一元节点**：`{pct:T}` = T 占同一视口总计的比例，值是 **0..1 的小数**
 *  （要显示成百分数就给它那条 `numberFormats[].percent`，见 `report-format` 的口径）。
 *  它只许套在**可加**子树上：分母是「各分组的值加起来」，不可加的量加出来不是任何有意义的数
 *  （`PCT_NOT_ADDITIVE`，判据在 `query_dsl._pct_bad`）。
 *
 *  `ref` **只在操作数位置上写**：`{ratio:[{ref:'毛利'},{ref:'收入'}]}`。裸指标名是合法的，
 *  但只在 `query.measures` 的**条目位置**上（那里 `query_dsl` 先按字符串查语义层）；写进
 *  `ratio`/`sub`/`pct` 里就成了一条 `BAD_FIELD_SHAPE`——而且是**取数时**才炸，面板上看不出来。
 *
 *  **四则运算就是四个二元键**（A4 加的 `add` / `mul`）：`add` 加、`sub` 减、`mul` 乘、
 *  `ratio` 除。不另造一个 `{kind:'calc', op:…}` 那样的判别键节点——这一棵树上**每一个节点都是
 *  「哪个键在就是哪个算子」**，多一套写法等于同一件事两种拼法（A3 那六个比较算子同理）。
 *  除叫 `ratio` 是个历史名字，不改：存量定义里的 `ratio` 逐字节不动比名字整齐值钱。
 *
 *  四个算子里 `add` / `sub` **可加**（分组的值加起来就是合计）、`mul` / `ratio` 不可加——
 *  所以后两个在 cube 里是**归并层的节点**（按同一掩码把左右两边各自归并出来再算），
 *  见 `report_cube._decompose`。嵌套深度上限 `MAX_EXPR_DEPTH`（`report_schema` 拒）。 */
export type MeasureExpression =
  | { ref: string }
  | { agg: 'count'; column?: string }
  | { agg: 'sum' | 'avg' | 'min' | 'max' | 'count_distinct'; column: string }
  | { ratio: [MeasureExpression, MeasureExpression] }
  | { sub: [MeasureExpression, MeasureExpression] }
  | { add: [MeasureExpression, MeasureExpression] }
  | { mul: [MeasureExpression, MeasureExpression] }
  | { pct: MeasureExpression };

/** `query.measures` 里的**一个条目**：语义层指标名（字符串），或一个表达式。
 *  `alias` 是**输出列名**——它属于列，所以写在条目这一层（`{ratio:[…], alias:'毛利率'}`）
 *  而不是表达式内部；`query_dsl._default_alias` 是它的兜底。 */
export type MeasureItem = string | (MeasureExpression & { alias?: string });

export interface SemanticMeasure {
  name: string;
  expression: MeasureExpression;
  type: string;
  sourceColumn?: string;
}

export interface SemanticSheet {
  name: string;
  /** 物理表名，可能与 sheet 名不同（重名 sheet 会加 _2 后缀），所以单独记一份 */
  tableName: string;
  rowCount: number;
  dimensions: SemanticDimension[];
  measures: SemanticMeasure[];
}

export interface SemanticModel {
  datasetId: string;
  projectId: string;
  sourceProfileAt?: string;
  builtAt: string;
  sheets: SemanticSheet[];
}

/** 一个分组维度：**真实列 + 可选的日期粒度**。
 *
 *  粒度以前只能靠语义层造出来的轴名表达（`订单日期月`），那些名字数据里并不存在。写成对象之后
 *  「按哪一列分组」与「按什么粒度」是两件分得开的事，界面上也就不必再摆四个假字段。
 *  `transform` 取值与 `query_dsl._TRANSFORM_UNITS` 同集，也正好是 antd `DatePicker` 的
 *  `picker` 取值。 */
export interface PlanDimension {
  column: string;
  transform?: string;
  /** **分桶**（A4）：把一列数值切成几档，档名进维度轴（「按 0-100 / 100-500 / 500+ 分档」）。
   *
   *  与 `transform` 同一个位置、同一件事——都是「这个轴上的值不是列里那个值」：`transform`
   *  换的是**粒度**（日 → 月），`bin` 换的是**分段**。所以两者**互斥**（日期不能分桶，
   *  分桶的也不是日期），落地形状也照抄它（别名仍是那一个列名，见 `query_dsl._dim_ref`）。
   *
   *  **在 SQL 里切**（`CASE WHEN col < e0 THEN … END`），不是归并层：桶名就是这一列的值，
   *  cube 的 grain 存的是它，归并一个字节都不用改。
   *
   *  `edges` 升序、严格递增（重复的分界点会造出一个空桶），`labels` 长度**必须**是
   *  `edges.length + 1`。客户端不替它拼缺省档名：那是**屏幕上给人看的字**，得走 i18n。 */
  bin?: { edges: number[]; labels: string[] };
}

/** 归并之后的度量比较算子（A3 的 `having`）。**就是 `filters` 那六个比较算子**（`=` / `!=` /
 *  `>` / `>=` / `<` / `<=`）——同一份 query 里两处比大小用两种拼法（`eq` 与 `=`）的话，
 *  写混了的表现是「保存被拒」，而不是「存下去不生效」，但那仍是一处白造的差别。
 *  `in` / `contains` / `is_null` 几个不在其中：它们比的是**行**，而这里比的是**聚合之后的数**。 */
export type HavingOp = '=' | '!=' | '>' | '>=' | '<' | '<=';

/** Query DSL（sidecar query_dsl.py）：LLM 只输出这个，SQL 由确定性代码编译。 */
export interface DatasetQuerySpec {
  /** 缺省=第一个有数据的 sheet */
  sheet?: string;
  /** 字符串 = 语义维度名或物理列名（老形状，原样保留）；对象 = 真实列 + 粒度 */
  dimensions?: (string | PlanDimension)[];
  measures?: MeasureItem[];
  /** `control` 是**筛选栏控件类型**（`report_schema.FILTER_CONTROLS`）：只在日期控件这一档
   *  起作用——它是个显式声明，让「列名叫 A 列、存的是文本日期」这种列也能按日期比。 */
  filters?: { field: string; op: string; value?: unknown; control?: string }[];
  sort?: { field: string; direction?: 'asc' | 'desc' }[];
  limit?: number;
  /** `'detail'` = **不聚合**：`dimensions` 改读作「要哪几列」的列清单，`measures` 一律不许有，
   *  编译出来没有 GROUP BY。缺省（不写）= 今天的分组聚合，存量定义一字不改。
   *
   *  为什么是 query 上的键、不是组件上的：改的本来就是**这份取数怎么读**，而读它的人有五处
   *  （设计器编译、cube 判定、导出取数、`report_schema` 校验、AI 的 schema 文案）——放在
   *  组件上的话，每一处都得先做一次「组件 → query」的翻译，迟早有一处漏掉。 */
  mode?: 'detail';
  /** **归并之后**取前 N 组（「销售金额前 10 的地区」）。
   *
   *  **不在 SQL 里做**（A3 那条最要紧的判断）：cube 是**预聚合**的，SQL 里 Top-N 等于
   *  「按全量取前 N 组」——读者拨了筛选器之后**还是那 N 组**，图表上看着正常、口径是错的。
   *  归并层做（先按当前掩码归并、再取前 N）才是「当前视图的前 N」。
   *
   *  `measure` 必须是本卡 `measures` 之一（`report_schema` 判，报 `UNKNOWN_MEASURE`）；
   *  `order` 缺省 `desc`（「前 N」的直觉），`asc` 是「最差的 N 个」。 */
  topN?: { measure: string; n: number; order?: 'desc' | 'asc' };
  /** **归并之后**的度量筛选（SQL 里 `HAVING` 那个意思：**聚合之后**的条件，与 `filters`
   *  的「聚合之前筛行」是两件事）。
   *
   *  与 `totals` / `subtotals` **互斥**（`report_schema` 拒）：表尾那两个是「全表的合计」，
   *  而 `having` 筛掉的行不参与它们——两个口径同时摆在一张表上，读者没法知道底下那行
   *  是筛前的还是筛后的。一期不给「两个口径同时存在」的机会，比在提示词与面板上解释它便宜。 */
  having?: { measure: string; op: HavingOp; value: number }[];
}

/** 一个语义维度「是什么」。`transform` 只有日期轴有，取值与 `query_dsl._TRANSFORM_UNITS`
 *  同集（month / year / quarter / week / day），也正好是 antd `DatePicker` 的 `picker` 取值。
 *  `column` 是这个维度名背后**真实的列**——`订单日期月` 的 column 是 `订单日期`。
 *  有了它，「这个名字是不是造出来的」是 `name !== column` 一句精确判断，不用按
 *  `月|年|季|日` 后缀反推（真实列名叫「订单月」的并不少见）。 */
export interface DimensionKind {
  type?: string;
  transform?: string;
  column?: string;
}

export interface DatasetInspectResult {
  ok: boolean;
  category?: string;
  message?: string;
  /** 失败时 sidecar 直接给的 Markdown（`_err` 形状），错误分支直接回传给 LLM */
  markdown?: string;
  datasetId?: string;
  source?: string;
  /** 概览形态：所有 sheet 各一行，不含统计细节 */
  sheets?: {
    name: string;
    rowCount: number;
    /** 物理列。`dateLike` = 这一列能不能当日期用（**看值不看列名**，判据在 sidecar 的
     *  `semantic.is_date_like`，与编译 SQL 用的是同一条）。设计器**所有**字段下拉都从这份
     *  清单来——语义层 `dimensions` 里那些「订单日期月」是造出来的名字，数据里没有。
     *  缺省 = 拿不到（老 dataset 或老 sidecar），那时一律按「不是日期」处理。 */
    columns: { name: string; type: string; dateLike?: boolean }[];
    dimensions: string[];
    /** 维度名 → 类型与日期轴单位（`report_schema._date_axes` 产出的「X月/X年/X季/X日」都带
     *  `transform`）。设计器用它判断某个字段能不能配日期控件、以及该用哪种粒度的选择器。
     *  缺省 = 拿不到（老 dataset 或老 sidecar），那时一律只给 select/multi 两种控件。 */
    dimensionKinds?: Record<string, DimensionKind>;
    measures: string[];
    /** 指标名 → 背后的**物理列（表头）**。设计器用它做「维度/指标互斥」：同一列已经选进
     *  维度，指标下拉里就不再出现（用户口径 2026-10-17）。缺省 = 老 sidecar，那时按
     *  「名字就是列名」处理（新模型本来就是表头）。 */
    measureColumns?: Record<string, string>;
  }[];
  /** 点名 sheet 后的详情形：完整统计 + 样例行 + 质量问题 */
  sheet?: string;
  rowCount?: number;
  /** **只在这份源带 `join` 时有**：主表（左表）自己的行数。设计器据此显示
   *  「主表 N 行 → 关联后 M 行」——多对多放大必须在**配的时候**就看得见（见 A1.6）。 */
  leftRowCount?: number;
  columns?: DatasetColumnProfile[];
  /** 关联源的详情形也会带这一份（轴名 → 类型/粒度）：`dimensions` 只交表头，
   *  而日期链与存量轴名的选择器粒度要从这里拿（与概览的 `sheets[].dimensionKinds` 同形）。 */
  dimensionKinds?: Record<string, DimensionKind>;
  dimensions?: SemanticDimension[];
  measures?: SemanticMeasure[];
  sampleRows?: Record<string, unknown>[];
  qualityIssues?: string[];
}

export interface DatasetQueryResult {
  ok: boolean;
  category?: string;
  message?: string;
  markdown?: string;
  /** QUERY_INVALID 时逐条列出，每条带 JSON 指针，好让 LLM 一轮改完 */
  errors?: { path: string; code: string; message: string }[];
  columns?: { name: string; role: 'dimension' | 'measure'; dateLike?: boolean }[];
  rows?: unknown[][];
  rowCount?: number;
  limit?: number;
  sheet?: string;
  sql?: string;
}

export interface DatasetModelResult {
  ok: boolean;
  category?: string;
  message?: string;
  modelPath?: string;
  model?: SemanticModel;
}

/** Report JSON（设计稿 §11 / §13.2）：报表是「什么」与「怎么取数」的声明，不含实际数据。
 *  绑定的真相源只有 data.query——用的就是上面那套 Query DSL，所以 LLM 依然不写 SQL、不算数。
 *  data.values 是 §13.2 要求第一版就得有的快照态；本阶段保留字段但只读不写（写它属快照导出）。 */
/** 画布上的组件类型。`filter` 是**筛选器**：它只是个位置（配置在文档级 `filters` 里），
 *  不取数、不绑源，导出到 PNG/PDF 时不出现（HTML 快照里留着——那条栏是它的命根子）。
 *  `compare` 是**对比卡**：本期 vs 对照，一张卡上说清「差多少、好还是坏」（见 `ReportCompare`）。
 *  `image` 是**图片块**（T7）：不取数，图以 data URI 存在自己的定义里（见 `ReportImage`）。
 *
 *  **2026-10-13 加了七个**（用户：「还缺少一些其它样式或类型的组件」），按三族：
 *  - **版式件**（不取数、没有数据，只是版面）：`divider` 分隔线 / `heading` 标题条 / `spacer` 占位；
 *  - **数据展示件**（取数）：`progress` 进度 / `rank` 排行 / `metric_group` 指标组；
 *  - **组合卡**：`chart_table` 图表 + 明细表（一条查询、上下两块画）。
 *
 *  七个子树的可选键都在 `ReportComponent` 上，形状见各自那个接口；「哪一类型认哪些键」的
 *  唯一名单在 `report-component-types.ts` 的 `COMPONENT_KINDS`（sidecar 那份镜像见
 *  `report_schema.py`，两边由 `report-component-types.spec.ts` 逐字对账）。 */
export type ReportComponentType =
  | 'kpi'
  | 'table'
  | 'chart'
  | 'compare'
  | 'text'
  | 'image'
  | 'filter'
  | 'panel'
  | 'divider'
  | 'heading'
  | 'spacer'
  | 'progress'
  | 'rank'
  | 'metric_group'
  | 'chart_table';

/** 一个组件在**栅格**里的位置：`x/y` 是左上角、`w/h` 是跨几格。域是 `1 ≤ w ≤ 12`、`x + w ≤ 12`。
 *
 *  **单位是「作者摆它时那张栅格」的 12 列**（设计见 `docs/REPORT-D3-NESTED-LAYOUT-PLAN.md` §3.2）：
 *  - **没有父**（页上的直系卡片）＝ **页**的 12 列，列宽 `= (页宽 − 11 × GAP_PX) / 12`；
 *  - **有父**（写进了某个窗口的 `children`）＝ **父容器内容区**的 12 列，
 *    列宽 `= (容器内宽 − 11 × GAP_PX) / 12`。
 *
 *  所以「12 列」这个**域**不变、`x + w ≤ 12` 这条校验也不变——变的是那个 12 的单位。
 *  换算是同一条式子（`report-chart.cellWidth(w, contentWidth)`），只是 `contentWidth`
 *  由**父链**决定而不是恒等于 `IMAGE_CONTENT_W`。
 *
 *  **纵轴也递归**（2026-09-25 改的版面，原 §3.3 那条「纵轴不跟着递归」已作废）：`y/h` 的单位是
 *  **本层的行距**——页那一层是 `ROW_PITCH`（= `ROW_PX + GAP_PX`），窗口里是
 *  `report-panels.panelInnerRowPitch` 算出来的「父层行距 − 2 × pad ÷ 内容区行数」。
 *
 *  **为什么要改**：行距恒为绝对像素时窗口里配不平四周的边距——
 *  「(外框行数 − 标题栏行数 − 子卡行数) × 60 = 2 × pad」这条等式对整数无解，
 *  子卡要么从框底探出去、要么底部空出一大截。现在行距自己吸收那 2 × pad，铺满即四边等距。
 *  **代价**：`cellHeight(h, row)` 要带上本层行距（`row` 不是 `contentWidth`，两个别传混）；
 *  同一张「2 行」的卡在窗口里比在页上矮一点——这是「内容随框缩放」的语义，不是缺陷。
 *  **`x + w ≤ 12` 那条域仍然不变**（只有列的单位在换），行数上限 `MAX_LAYOUT_H` 也不变。 */
export interface ReportLayout {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 条件格式（设计稿 §17 V2）。**规则由 LLM 声明**：哪一列是「环比增长」只有它知道；
 *  用什么颜色由各渲染面按主题算（client 见 report-format.ts）。
 *  校验在 report_schema——列名拼错会当场报 UNKNOWN_COLUMN 并列出可用列。 */
export type ReportFormatTone = 'good' | 'warn' | 'bad';

/** 一档阈值：`值 >= gte` 即命中（steps 必须按 gte 严格递减） */
export interface ReportFormatStep {
  gte: number;
  tone: ReportFormatTone;
}

/** 图标集的**闭集五个**（C2）。**不是任意 emoji / 图标字体**：产物必须是零外部依赖的一个
 *  .html，图标字体本身就是外部依赖；而这五个是内联 SVG 的几个字节，与那条不冲突。
 *  形状与颜色的对应写在 `report-format.ICON_PATHS` / `iconColor`。 */
export type ReportFormatIcon = 'up' | 'flat' | 'down' | 'dot' | 'warn';

/** 图标集的一档：`值 >= at` 即命中（`iconSteps` 必须按 at 严格升序）。 */
export interface ReportIconStep {
  at: number;
  icon: ReportFormatIcon;
}

/** 条件格式的两种「列内相对」玩法（C2）：数据条只改**几何**，图标集在格子里加一个
 *  内联 SVG。两者都只在 table 上有意义（图里没有格子、KPI 只有一格），落在别处会被 sidecar 拒。 */
export type ReportFormatKind = 'sign' | 'threshold' | 'scale' | 'bar' | 'icon';

export interface ReportFormatRule {
  /** 作用列（该组件 query 的输出列名）。kpi 不写——它只有一个度量。
   *  必须是**数值列**（`role === 'measure'`）：明细表也照这条走，它不聚合，但金额/数量那几列
   *  在 plan 里报的就是 `measure`（报的是列形态），所以明细里能上色、订单号不能。 */
  col?: string;
  kind: ReportFormatKind;
  /** 仅 threshold（色档：`{gte, tone}`，按 gte **递减**）与 scale
   *  —— 色阶那一支不读它（见 report-format.ts），留着只是老定义里可能有。 */
  steps?: ReportFormatStep[];
  /** 仅 icon：图标台阶 `{at, icon}`，按 `at` **升序**、最多 5 档。
   *
   *  **与 `steps` 并列而不是复用同一个键**：两个键里的元素是两种形状（一个 `{gte, tone}` 是色档、
   *  一个 `{at, icon}` 是形状档），合成一个键就得在读的地方按 `kind` 逐个断言往下压——
   *  而 `kind` 本来就把「这条规则读哪个键」定死了，一个判别式配一个键，读的地方不必断言。
   *  写错了（在 icon 上写 `steps`）由 sidecar 拒，不是静默不生效。 */
  iconSteps?: ReportIconStep[];
  /** 仅 threshold：都没命中时的兜底色 */
  else?: ReportFormatTone;
  /** 仅 bar：底条颜色 `#rrggbb`。不写 = 本主题图表主色（`theme.ec.palette[0]`），
   *  透明到 30% 铺在字底下——取图表主色是「这一列的数与那张图是同一个东西」的意思。 */
  color?: string;
}

/** 一个数值列怎么显示。与 `format` **正交**：`format` 管颜色，`numberFormats` 管文本。
 *
 *  格里放的永远是**真数字**（源侧口径原封不动），这里只说显示成什么样 —— Excel 的单元格数字格式。
 *  所以「明细按 2 位显示、合计对未取整的值求和」做得到：格式化是渲染时的最后一步，
 *  不是数据的一步。谁要在源侧就把数字变成串（`round`/×100/拼「万元」），会同时坏掉合计算术、
 *  条件格式（要真数字）与「同一份数据三张卡片三种口径」。详见计划 §6。
 *
 *  形状与 `ReportFormatRule` 同款（数组 + `col`）是有意的：校验码、右栏编辑器、提示词句式全照抄。 */
export interface ReportNumberFormat {
  /** 作用列 = 该组件 query 的输出列名，且必须是**数值列**（与 format 同一条判据；明细表的
   *  金额列也满足它——见 `ReportFormatRule.col`）。kpi 不写——它只有一个度量。 */
  col?: string;
  /** 小数位，整数 0..6。不写 = `toLocaleString()` 的缺省（与加这个字段之前逐字相同） */
  decimals?: number;
  /** 数值后缀，如 `万元`。≤8 字、不含 `{`/`}`/换行（它会被拼进 ECharts 的字符串模板）。与 `percent` 互斥 */
  unit?: string;
  /** 值域 0..1：显示时 ×100 加 `%`。与 `unit` 互斥 */
  percent?: boolean;
  /** 🔴 **模板**（2026-10-17 用户选定 B：数字格式改成模板）：写了它以它为准，三档随之作废
   *  （第 ②③ 期从协议里删掉那三位）。语法只认 Excel 那一小撮 —— `0` `#` `,` `.` `%` `;`
   *  ＋字面量；**不许含 `{` `}` 或换行**（chart 的 tooltip 是 ECharts 的字符串模板，撞了会坏）。
   *  实现见 `report-format.ts` 的 `templateText`；施工图 `docs/REPORT-NUMBER-TEMPLATE-PLAN.md`。 */
  template?: string;
}

/** 日期列的显示格式（`component.dateFormats`，设计见计划 §5.1 的 A5）。
 *
 *  **与 `numberFormats` 并列、不合并**：那个是数值列的（sidecar 有两条规则专门拒日期列——
 *  `FORMAT_COL_NOT_MEASURE` 那一族），两个键各管一种列，同一个 `col` 不许同时出现在两处
 *  （`FORMAT_COL_CONFLICT`）。 */
export interface ReportDateFormat {
  /** 作用列 = 该组件 query 的输出列名，且必须是**日期列**（判据是 sidecar 的
   *  `semantic.is_date_like`——看值不看列名，文本日期列也算）。kpi 不写——它只有一个指标，
   *  与 `ReportNumberFormat.col` 同一条规矩。 */
  col?: string;
  pattern: DatePattern;
}

/** 日期列的显示格式。**闭集，不是任意格式串**：任意格式串等于一个要在五个渲染面各实现一遍的
 *  解析器，而日期格式正是各家各说各话的重灾区（`YYYY` vs `yyyy`、`M` vs `MM`）。 */
export type DatePattern =
  | 'YYYY-MM-DD'   // 2026-09-24
  | 'YYYY-MM'      // 2026-09
  | 'YYYY年M月'    // 2026年9月
  | 'M月D日'       // 9月24日
  | 'MM-DD'        // 09-24

/** combo（双轴组合）里每个系列自己的形态与挂轴。真源是 sidecar 的
 *  `report_schema.SERIES_KINDS/SERIES_AXES`，这里只是协议在客户端的声明处。 */
export interface ReportChartSeries {
  kind?: 'bar' | 'line' | 'area';
  axis?: 'left' | 'right';
}

/** 图例位置。`auto` = 沿用各图型现在写死的那个默认（直角坐标/极坐标：多度量才画在顶上；
 *  饼/环/玫瑰：底部；雷达/主题河流：底部、可滚动）。**缺省即 `auto`**。 */
export type ReportLegendPos = 'auto' | 'none' | 'top' | 'bottom'

/** 参考线：一条横贯（横向图里是竖贯）作图区的虚线。`avg` 是这一系列的平均值——由 ECharts 自己
 *  算，与轴的范围无关；`value` 是给定的一条标线。
 *  用 `kind` 判别式而不是「枚举 + 可选数值」，是为了让「写了 `avg` 却还带着 value」这种半生效形状
 *  在类型上就不成立（sidecar 两个方向都拒，`BAD_CHART_STYLE`）。 */
export type ReportRefLine = { kind: 'avg' } | { kind: 'value'; value: number }

/** 图表的样子，与形状正交。**六项全可缺省，不写 = 沿用各图型的写死默认**——所以 `style` 整棵不写、
 *  写 `{}`、写 `undefined` 三者完全等价，且与加这个字段之前一字不差（`report-parity.spec.ts`
 *  有覆盖全部 39 图型的回归钉子）。
 *
 *  为什么不叫兄弟键 `chartStyle`：`textStyle`/`filterStyle` 之所以是兄弟键，是因为它们要在**别的**
 *  组件类型上被拒（`report_schema.py` 两个方向都拒）。图表已经有类型专有的子树 `chart`，而
 *  `kpi` 上写 `chart` 本身就是错的——互斥性天然成立，做兄弟键只是把同一件事再抄一遍。
 *
 *  不扁平进 `chart`（不写成 `chart.smooth`）：`type`/`series` 声明的是**形状**（数据怎么读、
 *  每条系列什么形态），这六项是一组内聚、可封闭、右栏整块渲染、AI 整块书写的**可读性偏好**。
 *
 *  谁能用哪几项由 `report-chart-types.ts` 的 `CHART_STYLE_APPLIES` 决定（不生效的组合 sidecar 会拒，
 *  报 `CHART_STYLE_UNUSED`）——比如圆角只对不堆叠的柱子有意义。
 *
 *  **单位不在这里**：它是「一个数值怎么显示」，归 `ReportComponent.numberFormats`（有 col、能给
 *  不同度量不同单位）。这里原有一个 `unit?: string`，2026-09-22 删掉并改了加载期迁移——
 *  「同一个数在轴名上是万元、在表里是元」正是它做不到的事。 */
export interface ReportChartStyle {
  /** 折线/面积族的线要不要平滑。缺省 true（现在就是） */
  smooth?: boolean;
  /** 每个数据点上标出数值。缺省 false（现在只有饼/漏斗有各自的标签，柱族完全没有） */
  numbers?: boolean;
  /** 图例摆哪儿。缺省 `auto` */
  legend?: ReportLegendPos;
  /** 🔴 **图例的「水平对齐」**（2026-10-16 用户：「图例要支持设置水平对齐方式，和标题同样的四项」）：
   *  与卡片头 `head.align` 同一套词（`left`/`center`/`right`），面板上那四项＝这三档 ＋ **自动**
   *  （不写这个键＝跟随报表级 `report.legendAlign`，两级都没有＝`left`）。 */
  legendAlign?: ReportAlign;
  /** 柱子四角圆角半径（像素），整数 0..20。缺省 0（现在就是直角） */
  radius?: number;
  /** 类目轴太长时给一条可缩放的滑条。缺省 false。**注意它只在屏幕与 HTML 快照里能动**，
   *  PNG/PDF/PPTX 是静态图，滑条印上去只是个装饰 */
  zoom?: boolean;
  /** 参考线上的数值。图上**不写「平均」二字**：`chartOption` 拿不到语言，任何内置文案都会变成
   *  语言泄漏，所以标签是强制关掉的——这条例外是刻意的 */
  refLine?: ReportRefLine;
}

export interface ReportChart {
  /** 全部图型与各自的字段需求在 `report-chart-types.ts`（唯一名单：左栏磁贴、右栏下拉、
   *  sidecar 落盘校验的 `CHART_TYPES` 都以它为准）。这里只声明协议上的取值集合。
   *
   *  名字里的形状即数据读法：`h_` 前缀是横向（两轴对调）、`stack_` 是堆叠、`percent_` 是
   *  百分比堆叠（轴钉 0..100）、`_line`/`_area` 是折线/面积的兄弟档。两维度的那几种
   *  （heatmap/matrix/sankey/graph/chord/theme_river）维度按位读作两轴或两端，
   *  `calendar` 是**一**个维度但那一列必须是日期。
   *  两个 `gantt_*` 都是「一个维度（任务名）+ 两个度量（开始，然后 结束值/工期）」——
   *  `_end` 的第 2 个度量是**结束值**（与第 1 个同量纲），`_duration` 的第 2 个是**工期本身**。 */
  type: ReportChartType;
  /** 仅 combo 读它，与度量列一一对应；缺省 = 第 1 度量柱/左轴、其余线/右轴。
   *  堆叠（stack_bar/percent_bar 及其横向档）不开放栈名：全部度量同一个栈。 */
  series?: ReportChartSeries[];
  /** 可读性旋钮，见 ReportChartStyle */
  style?: ReportChartStyle;
}

/** 对照值从哪来（`component.compare.baseline`）。
 *
 *  **本期值不在这里**：它就是 `query.measures[0]`，与别的组件走同一条取数路——多一个「本期」
 *  字段就是同一件事的第二个真源，两份迟早会漂。
 *  对照同样不新开字段：`measure` 指的就是 `query.measures[1]`，那个度量由**度量编辑器**照常编辑
 *  （它可以是任意 `MeasureExpression`，所以对照本身也能是一条算式）。
 *
 *  `period`（上一期 / 去年同期）**不在查询里多要一列**：它的数由 runtime 把那条日期区间筛选器
 *  的窗**平移一个周期**再归并一次得到（`report-dataset.reduceComponent` 的对照那一趟）。
 *  所以这一档带的是 `mode`，不是值——「一期有多长」由那条窗自己决定（一个月、一个季度、一年
 *  各自就是不同的上一期），**故意不设一个粒度字段**：多一个字段就多一种「窗是季度、粒度写着月」
 *  的配法，而那种配法算出来的错数看不出来。
 *
 *  这一档要求报表里有**恰好一条**日期区间筛选器（`control: 'dateRange'`），且它当前的选择两端
 *  都写着——开着的窗（「2024 年起」）没有上一期：挪完还叠在本期上面，差额差不多是反号的。 */
export type ReportBaseline =
  | { kind: 'none' }
  | { kind: 'const'; value: number; label?: string }
  | { kind: 'measure'; label?: string }
  | { kind: 'period'; mode: 'prev' | 'yoy'; label?: string };

/** 对比卡的字号档（`§22.10` S1）。档名与文本块 / 指标卡那四档**同一套词**，但各是各的表
 *  （`report-compare.ts` 的 `COMPARE_TIERS`）——同一个档名在「一张对比表」「一段字」「一张
 *  指标卡」上不是同一个号。**`body` 就是加这个字段之前那张卡**（13px）。 */
export type ReportCompareTier = 'note' | 'body' | 'subhead' | 'title';

/** 对比卡的行密度（`§22.10` S2）：表头与正文各自的内边距。**`cozy` 就是今天**（6/10 与 5/10）。
 *  纵向那两个数是**量出来的**：长图与 PPTX 两面按它算行高（表在 `COMPARE_DENSITY`）。 */
export type ReportCompareDensity = 'compact' | 'cozy' | 'loose';

/** 对比卡表头那一行怎么画（`§22.10` S3）。**`plain` 就是今天**：主题给的 `headBg` 那层底
 *  （浅色主题里它浅到基本看不见，读起来是一条线）+ 一行底边框；`tinted` 再压一层主色浅底；
 *  `none` 整行不画（数据自己还带着列名，但表头那行连高度都不占）。 */
export type ReportCompareHead = 'plain' | 'tinted' | 'none';

/** 对比卡的迷你条怎么画（`§22.10` S4）。**`rail` 就是今天**：一条轨、一根零线，
 *  对照在上、本期在下两根从零线起量的横杠。
 *  `delta` 只画**差额**那一根（从零线到差额，涨跌同色）；`duo` 把对照**镜像到零线左边**、
 *  本期在右，两根背靠背共用那根轴。**三档共用同一份归一化**（`compareModel` 的 `zero` 与
 *  同一组区间）：换档只换画法，不改任何一个数。 */
export type ReportCompareBar = 'rail' | 'delta' | 'duo';

/** 对比卡的版面（`§22.10` A 那五个旋钮）。
 *
 *  **五项都可缺省，全缺省 = 加这个字段之前那张卡**（`body` 档 / `cozy` 行密度 / 不画斑马纹 /
 *  今天那层表头 / 没有标题 / `rail` 那条迷你条）——所以存量定义一个字不改就还是原来那个样子，
 *  五面逐像素相同。
 *  这一条是这张卡从 T3 起就守着的那条纪律（与 `kpiStyle` / `textStyle` 同款）。
 *
 *  **`title` 是文案，不是样式**：仍然放进这个键，因为它是**这一张卡自己**的一件事，为它单开一个
 *  顶层键等于让每一张卡（表格、图表、窗口…）都多一个可能被写错的槽位（与 §22.9 G1 同一条）。 */
export interface ReportCompareStyle {
  tier?: ReportCompareTier;
  density?: ReportCompareDensity;
  zebra?: boolean;
  head?: ReportCompareHead;
  /** 迷你条那一档（`§22.10` S4）。 */
  bar?: ReportCompareBar;
  /** 卡上一行**作者写的**标题（空 = 不画，与从前逐字节相同）。 */
  title?: string;
}

/** 对照的配置（`component.compare`）。**两类组件认它**：对比卡（`type==='compare'`）与指标卡
 *  （`type==='kpi'`，挂一枚涨跌徽标）。**只声明配置**：差额、差额率、方向、迷你条
 *  都由 `report-compare.ts` 从取数结果算，五个渲染面共用那一份（`report-compare.ts` 的注释里有
 *  「为什么在渲染面算」）。
 *
 *  指标卡上**没有列**，所以这份配置里那两样按列来的东西在它上面不合法（`measure` / `show`，
 *  sidecar 会拒）：指标卡只画一个指标、一格列都不出。
 *  `baseline.label` **在指标卡上合法**（`§22.9` G2 解禁）：它落成徽标左边那句「较上月」——
 *  在对比卡上它是那一列的表头，在指标卡上就是「在跟什么比」，两处的意思本来就同源。 */
export interface ReportCompare {
  /** 缺省 `{kind:'none'}` = 只出「本期」一列（等于一张条形表）。 */
  baseline?: ReportBaseline;
  /** 出哪几列。**缺省四档全开**（「不写」与「逐个写 true」是一回事，别在文档里留下两种写法）；
   *  没有对照时后三档自然落空。**只有对比卡有这一项**（指标卡没有列可显隐）。 */
  show?: { base?: boolean; diff?: boolean; pct?: boolean; bar?: boolean };
  /** 涨是好还是坏：决定差额的配色与方向标（成本类指标要 `'down'`）。缺省 `'up'`。 */
  goodWhen?: 'up' | 'down';
  /** **怎么摆这些行**（§22.10 G2）。不写 = 取数结果本来的顺序。
   *
   *  **排序在渲染层做，不在查询层**：差额与差额率是**算出来的**（`compareModel` 里 `cur - base`），
   *  查询的 `sort` 排不了它们；拿 `{sub:[…]}` 在 SQL 里排是另一条路，会让「屏幕上这几行的顺序」
   *  与「查询里那个 `sort`」变成两件事。落在这里 = 一处实现、五个渲染面自动同序。 */
  sort?: { by?: 'label' | 'cur' | 'base' | 'diff' | 'pct'; dir?: 'asc' | 'desc' };
  /** **只看前 N 行**（§22.10 G2）。与 `sort` 配套用（「变化最大的 5 行」），不写 = 全画。
   *  上限 200 与表格的「前 N」同一个量级——它管的是**这张卡画几行**，不是查询取几条。 */
  top?: number;
  /** **表尾那一行合计**（§22.10 G3）。不写 = 不画。
   *
   *  **键住在 `compare` 下面**（与 `sort` / `top` 同族：对比卡的每一个旋钮都在这一支里），
   *  组件根上那个 `totals` 是**平面表**的（同一个键在透视表上指列合计）——两个键共用的只是
   *  **取数通道**（都是「把分组维度清空再算一遍」，见 `report-sources.wantsTotals`）。
   *  它因此也是**成本开关**：标了这张卡就多取一次数。 */
  totals?: boolean;
  /** 版面（§22.10 A 的 S1–S3 + S5）：字号档 / 行密度 / 斑马纹与表头 / 标题。
   *  **只有对比卡有这一项**（指标卡没有列，那些旋钮在它上面没有可施加的东西）。 */
  style?: ReportCompareStyle;
}

/** 指标卡上的**迷你趋势**（`component.spark`）：同一张卡按另一条日期轴再归并一次，取末 N 期
 *  画一条小折线。**只有 type==='kpi' 有意义**，与 `compare`/`table`/`image` 同一套互斥语言。 */
export interface ReportSpark {
  /** 画折线用的那条**日期轴**：写法与 `query.dimensions` 里那些**逐字相同**
   *  （字符串 = 语义维度名或物理列名，或 `{column, transform}` 对象带粒度）。
   *
   *  它**不进** `query.dimensions`：那是这张卡的取值口径，动一下就变成另一张卡了。迷你趋势是
   *  cube 的一次**视图**——换套维度把那几行再归并一遍，产物里筛选器一改它跟着重算，与别的卡片
   *  同款（设计见 `docs/REPORT-TASK-PLAN-V2.md` §4.2 的 T9 那一行与 §4.12）。所以这里写
   *  「订单日期 + 按月」而 `query` 里按「地区」分组，正是最常见的用法。
   *
   *  必须是日期列：取数时按画像判（看值不看列名，文本日期列算数），判不过 = 生成期报错。
   *  **不写粒度**时按原值分组——一条逐日的轴画出来是一片锯齿，所以面板那边默认带上「按月」。 */
  dimension?: string | PlanDimension;
  /** 取末几期。缺省 12（一年的月份）——不封顶的话，一条十年的月轴画出来是一团墨。 */
  points?: number;
}

/** 图型名单的**声明处**（取值集合），排序与分组在 `report-chart-types.ts`。 */
export type ReportChartType =
  | 'bar'
  | 'h_bar'
  | 'stack_bar'
  | 'h_stack_bar'
  | 'percent_bar'
  | 'h_percent_bar'
  | 'pictorial_bar'
  // **柱族那六种的「显示折线」版**（2026-09-26，用户：「加上各自保形」）：形状全在基型上
  // （横向 / 堆叠 / 百分比 / 象形），它只多一条折线系列。配对表见
  // `report-chart-types.MIXED_PAIRS`，渲染侧按 `MIXED_BASE` 判形状。
  | 'h_combo'
  | 'stack_combo'
  | 'h_stack_combo'
  | 'percent_combo'
  | 'h_percent_combo'
  | 'pictorial_combo'
  | 'gantt_end'
  | 'gantt_duration'
  | 'line'
  | 'step_line'
  | 'stack_line'
  | 'area'
  | 'stack_area'
  | 'combo'
  | 'pie'
  | 'pie_plain'
  | 'rose'
  | 'funnel'
  | 'gauge'
  | 'scatter'
  | 'bubble'
  | 'effect_scatter'
  | 'heatmap'
  | 'calendar'
  | 'matrix'
  | 'polar_bar'
  | 'polar_stack_bar'
  | 'radar'
  | 'treemap'
  | 'sunburst'
  | 'tree'
  | 'sankey'
  | 'graph'
  | 'chord'
  | 'theme_river'
  | 'candlestick'
  | 'boxplot'
  | 'parallel';

/** 文本块的样式档位。**字号/行高是常量**（三个渲染面共用同一套节奏），只有颜色才走主题——
 *  主题换色不换尺寸，`report-theme.spec.ts` 有一条测试专门防尺寸键混进主题表。
 *  表本身在 report-text.ts；**取值名单**在 sidecar 的 `report_schema.py`，靠跨语言镜像测试钉住。 */
export type ReportTextTier = 'body' | 'subhead' | 'title' | 'note';

/** 水平对齐轴。三面（DOM/CSS/画布）都能表达。
 *  **文本块与筛选器格子共用这一条轴**（所以名字里不带 text）：两处要的是同一套词。 */
export type ReportAlign = 'left' | 'center' | 'right';

/** 垂直对齐轴。**`middle` 而不是 `center`**：它要一路映射到画布的 `textBaseline` 与 CSS 的
 *  `justify-content`，而 `left|center|right` 已经是水平那套词 —— 同名两套值最容易接错线。 */
export type ReportVAlign = 'top' | 'middle' | 'bottom';

/** 文本块专有的几件事。**只有 type==='text' 有意义**——sidecar 会拒绝别处带它，
 *  与「text 组件不取数」同一套互斥语言。四项都可缺省，全缺省 = 整棵不写。 */
export interface ReportTextStyle {
  tier?: ReportTextTier;
  align?: ReportAlign;
  valign?: ReportVAlign;
  /** 要不要画卡片壳（底/边/圆角）。缺省 false = 透明无壳，与加这个字段之前一致 */
  boxed?: boolean;
  /** **按富文本解释 `text`**（`§22.6`）。缺省 false = 今天的样子（原样印，`**` 就是两个星号）。
   *
   *  这是一次**协议决定**：一旦开了，`text` 里的 `**` 就有了语义（强调）、`\n` 就从
   *  「软换行」变成「另起一段」——存量定义里真写过 `**` 的会当场变粗，所以必须显式勾。
   *  一颗开关管三件事（强调 / 确定的段落 / 段距），因为三件都会动字节，分三颗的话
   *  「勾了富文本却没勾段距」这种组合既没人测也说不清该长什么样。 */
  rich?: boolean;
}

/** 指标卡的字号档（`§22.9` S2）：**一对**字号（标签 / 数值），表在 `report-cell.ts` 的
 *  `KPI_TIERS`。档名与文本块那四档**同一套词**（`ReportTextTier`），但含义不同——那边是
 *  「一段字多大」，这边是「一张卡的那两个数多大」，所以是两张表、一处档名。
 *
 *  **`body` 就是加这个字段之前的样子**（标签 13 / 数值 28），所以不写这个键的存量定义逐像素不变。 */
export type ReportKpiTier = 'note' | 'body' | 'subhead' | 'title';

/** 指标卡那两行的排布（`§22.9` S3）：`stack` 标签在值上面（今天）、`inline` 两者同一行、
 *  `valueOnly` 只印值。 */
export type ReportKpiArrange = 'stack' | 'inline' | 'valueOnly';

/** 指标卡专有的几件事（`§22.9`）。**只有 type==='kpi' 有意义**——sidecar 会拒绝别处带它，
 *  与 `textStyle` / `filterStyle` 同一套互斥语言。
 *
 *  六项都可缺省，**全缺省 = 加这个字段之前那张卡**（左对齐 / 垂直居中 / 13+28 / 堆叠 / 算出来的
 *  标签 / 不画达成率）——所以存量定义一个字不改就还是原来那个样子，五面逐像素相同。
 *
 *  **`title` 是文案，不是样式**：仍然放进这个键，因为它是**这一张卡自己**的一件事，为它单开一个
 *  顶层键等于让每一张卡（表格、图表、窗口…）都多一个可能被写错的槽位。 */
export interface ReportKpiStyle {
  align?: ReportAlign;
  /** 垂直对齐摆的是**整块**（标签+值+达成率+迷你趋势），不是某一行 */
  valign?: ReportVAlign;
  tier?: ReportKpiTier;
  arrange?: ReportKpiArrange;
  /** 作者自己写的标题（G1）。缺省 = **算**出来的那个：**有度量就印度量名**（卡上那个大数
   *  就是它），只有维度、没有度量时才退回首行那个维度的取值（见 `report-cell.ts` 的
   *  `kpiLabelOf`——那一处注释里记着这条容易记反的方向）。 */
  title?: string;
  /** 画不画「达成率 + 进度条」（G3）。**这一项读的是对照里那个手填目标**
   *  （`compare.baseline{kind:'const'}`），所以没有那一档时写了也不画（口径见 §22.9 D4） */
  progress?: boolean;
  /** 画不画「占比」那一行读数（G4）：这个数占**该指标全量**的百分之几。
   *
   *  **全量 = 同一个筛选范围下、一个分组维度都不留的那一行**——不是「屏幕上这些行加起来」，
   *  也不是「不带筛选的总数」：前者对 `avg`/比率是错的（`totalsSpecOf` 那段讲的就是这件事），
   *  后者会让拨一下筛选器这个百分比纹丝不动（它该跟着变）。
   *
   *  **这张卡没有分组维度时写了也不画**：那种卡上那个数本来就是全量，占比恒 100%，
   *  印出来是一句废话（两条取数路的抑制条件正好也是这一条，见 `wantsShare`）。 */
  share?: boolean;
}

/** 一张图怎么落进这一格。三个词就是 CSS `object-fit` 那三个（第四个 `none` 不收：它等于
 *  「图片只画一部分」，作者要的从来不是那个）——
 *  `contain` 整张图都在、留白；`cover` 铺满这一格、超出的裁掉；`fill` 拉伸到正好。 */
export type ReportImageFit = 'contain' | 'cover' | 'fill';

/** 图片块专有的几件事（`type==='image'`，T7）。**图片以 data URI 进定义**——产物是一份
 *  自足的单文件 HTML，相对路径在分享页里 404、外链被 `report-export.spec.ts` 那几条钉子
 *  直接毙掉（见 `docs/REPORT-COMPONENTS-AND-CAPABILITIES-PLAN.md` §2.4）。
 *
 *  **`data` 是必填的**：图片块没有「占位」这一档——一张没有图的图片块是个永远画不出来的空盒子，
 *  面板根本不给它落地的机会（选文件那一步取消掉就不放这张卡了）。sidecar 也照这条判。
 *
 *  两项可缺省：`fit` 缺省 `contain`（不拉伸、不裁，与「作者把图摆进这一格」的预期一致），
 *  `alt` 是给读屏与分享页保底的替代文字（产物里写进 `<img alt>`；PNG/PPTX 是位图/图片对象，
 *  那边只有 PPTX 的 alt 文本用得上）。 */
export interface ReportImage {
  data: string;
  fit?: ReportImageFit;
  alt?: string;
}

/** 筛选器组件专有的几件事。**只有 type==='filter' 有意义**，与 `textStyle` 同一套互斥语言
 *  （sidecar 两个方向都拒）。
 *
 *  两项都可缺省，而**缺省值跟的不是文本那条**：文本默认 `top`（贴着内容框上沿写），
 *  筛选器默认 **`middle`**——格子里的那排控件本来就居中（见 `report-filters.ts` 的
 *  `filterValignOf`）。两条轴共用取值，缺省各自成对。 */
export interface ReportFilterStyle {
  align?: ReportAlign;
  valign?: ReportVAlign;
}

/** 一步的**展开方式**（`drill.steps[].how`）。五个值分成三组：
 *  `原位` = 卡片自己换维度（现状）；`抽屉` / `弹窗` / `页面` = 下一层开在一个**容器**里；
 *  `结束` = **到这一级就不再往下钻**（用户 2026-09-23：不下钻了，一选就完事）。
 *
 *  三种容器是**同一件事的三种壳**（容器里展哪份视图、开在屏幕的哪一处），所以它们共用一套
 *  步内配置（`view`），只在呈现上分家（`report-drill.drillBoxKind`）：抽屉从右侧滑上来、
 *  弹窗居中弹出来、**页面铺满整个视口**（不是一枚「全屏」开关，是一种壳）。
 *
 *  `结束` 不认任何步内配置，也不看自己是第几级：引擎读到的就一个词——这一步之后不再往下钻。
 *  `结束` 在第 1 级 = 这张卡不下钻（也是「显式关掉下钻」的唯一写法：写着一个 `drill` 的卡片
 *  不会被 `drillStampChains` 盖上日期链）。
 *
 *  值是**中文面值**而不是 `'inline' | 'drawer'`：这份定义里维度名、图型、档位本来就全是中文面值，
 *  多一套英文枚举只会让「定义里那两个字符串是同一件事吗」变成要先查映射表才知道的事。 */
export type DrillHow = '原位' | '抽屉' | '弹窗' | '页面' | '结束'

/** 一步的**点法**（`drill.steps[].act`，2026-09-25 从卡片级下放到每一级）。
 *
 *  **取值与 `ReportClickMode` 是同一套字面量**（`narrow`/`select`/`jump`，不是 `how` 那种中文面值）
 *  ——那四件点法本来就是同一件事，写同一套词，读侧那条回落才是一句话：
 *  `steps[j].act ?? comp.onClick ?? 'drill'`（`report-drill.actAt`）。
 *
 *  **没有 `'drill'`**：缺席就是它（与 `原位` 省略同一条口径）；写上它只是给每一级多一个字节。
 *  与 sidecar 的 `STEP_ACTS` 同集同序，跨语言由 `report-drill.spec.ts` 对拍。 */
export type DrillStepAct = 'narrow' | 'select' | 'jump'

/** 步骤表里的一步（`component.drill.steps[]`，设计见 `docs/REPORT-DRILL-MODES-PLAN.md` §2）。
 *
 *  **下钻不是「点这里跳哪里」，而是「某个维度按什么层级逐步展开、每一级用什么方式」**——
 *  所以配置的主体是一张步骤表，`levels` 降级成它的派生视图（`report-drill.ts` 的 `drillLevelsOf`）。
 *
 *  **没有 `to` 的那一步是「链尾步」**（至多一个、必在末位）：它不指向更细的一级，说的是
 *  「读到最细一层之后，再点那一格会怎样」——`how` 只能是 `抽屉` / `弹窗` / `页面` / `结束`
 *  （`原位` 在链尾等于什么都不做，那一步就不该存在）。三种容器壳里装的就是它自己挑的那份
 *  **视图**；**没挑视图就是个死格子**（点了不处理）：明细不是系统提供的一种内容，
 *  想看行级明细就自己建一份视图挂在这一步上（用户 2026-09-23 拍板）；`结束` 则一颗键都不认。
 *
 *  链的规矩（sidecar 逐条校验）：`steps[i].to === steps[i+1].from`（链尾步不参与，它没有 `to`）。 */
export interface DrillStepSpec {
  /** 从哪一层展开。第一步的 `from` 由**轴**决定，作者改不动（换轴就是换阶梯开头）。 */
  from: string
  /** 展开到哪一层。**链尾步没有这个键**——有它就是「再往下展一级」，没有就是「到此为止，开容器」。 */
  to?: string
  /** 缺省 `'原位'`——所以老定义升级后行为一字不变，写盘时也不必写这个键。 */
  how?: DrillHow
  /** 抽屉/弹窗步：容器里展哪份**视图**（页 id，该页带 `drillView: true`）。
   *
   *  取代了从前的 `members`（画布上挑几张卡）：视图是一整页，容器只是它的一个展示面，
   *  所以作者用**设计器**策展它（拖拽、布局、字段全照旧）。设计见 `docs/REPORT-DRILL-VIEWS-PLAN.md` §2。
   *
   *  **链尾步全靠它**：链尾步没有别的可配项，没这个键就是什么都不开。 */
  view?: string
  /** @deprecated 抽屉步的老写法：画布上挑几张组件。**只读不写**——读侧永久认（已发布的产物里嵌的
   *  是当时的定义），面板不再提供它，作者改那一步时写 `view` 并顺手把这个键去掉。 */
  members?: string[]
  /** 这一级点了**不往下钻**时干什么（`narrow`/`select`/`jump`）。不写 = 往下钻（今天的行为，
   *  也就是读 `how` 那一套）。**与 `how`/`view`/`members` 互斥**（sidecar 的 `STEP_ACT_WITH_HOW`）
   *  ——那一步不钻，容器那几样没有任何一处会读。
   *
   *  设计见 `docs/REPORT-DRILL-CLICK-MODEL-PLAN.md`（逐级点一格那一节）。 */
  act?: DrillStepAct
  /** `act === 'jump'` 时**跳到哪儿**。与组件级的 `ReportJump` **同一个形状**（sidecar 那边也是
   *  同一个校验函数），只是它挂在某一步上。 */
  jump?: ReportJump
}

/** 下钻（`component.drill`）。单独立一个 interface 是为了让「这是个协议对象」在类型层面
 *  看得出来（与 `filterStyle`/`textStyle` 同款）。
 *
 *  **真源是 `steps`**；`levels` 与组件级 `into` 是初稿那版形状，只作**读侧兼容**
 *  永久支持（已发布的产物里嵌的是当时的定义，改不了）——写侧一律只写 `steps`。
 *  级数上限与过滤条件预算都在 sidecar 里把关（`MAX_DRILL_LEVELS = 5` / `MAX_FILTERS`），
 *  这里只管形状。 */
export interface ReportDrill {
  steps?: DrillStepSpec[]
  /** @deprecated 老定义（`[顶层, …, 末层]`）。读侧走 `normalizeDrill` 升级，别再写它。 */
  levels?: string[]
  /** @deprecated 初稿的组件级方式：升级时摊成每一步的 `how`。 */
  into?: DrillHow
}

/** 表格的**显示选项**（`component.table`，`type==='table'`）。
 *
 *  **与 T5 的 `query.mode` 不是一回事**：那个管「这一次取数怎么读」（会不会 GROUP BY、输出哪
 *  几列），这个管「已经拿到的那几列怎么显示」。所以两个键分家，一个挂在 `query` 上、一个挂在
 *  组件上——同一张明细表可以把某列藏起来，同一张汇总表也一样。
 *
 *  **三个键都是「不写等于今天」**：缺省的下标都是「全部照旧」，老定义读进来再写出去仍然逐字节
 *  相同（与 `page.drillView` / `lock.theme` 同一条纪律）。 */
export interface ReportTableSpec {
  /** 逐列的显示选项，**按输出列名**（与 `format` / `numberFormats` 同款取键方式）。
   *
   *  写错列名**不报错**：那一格挂在没人读的那个名字下面，屏幕上看不出任何异常。所以面板给的是
   *  一排开关（每个输出列一颗，开着＝这一列显示；列名从输出列来），手写 JSON 才需要自己保证
   *  拼写——那样写错的列名由 sidecar 报 `UNKNOWN_COLUMN`，两边都堵上。
   *
   *  `w` 是**列宽（px）**，由设计器画布拖拽写回；**产物里读者拖的列宽只在本会话有效**——
   *  那是读者当下的阅读姿势，不是作者排版的一部分（见 `report-export.ts` 的 `colgroup` 那段）。 */
  columns?: Record<string, { w?: number; hidden?: boolean }>;
  /** 前 n 列冻住（横向滚动时 `position: sticky` 粘在左边）。
   *
   *  **只对屏幕与 HTML 有意义**：PNG / PPTX / 打印页是静态图，没有滚动可冻。面板的提示里写明
   *  这一条——不说的话，作者会以为导出来也冻着。 */
  frozen?: number;
  /** **后 n 列**冻住（横向滚动时粘在右边，2026-09-26 用户：「要支持左右两边可以锁定」）。
   *
   *  与 `frozen` 是**两头各一根**：两个数加起来不许把可滚的列吃光（渲染侧夹在
   *  `行轴列数 − frozen` 上），否则同一格会既粘左又粘右。
   *  与 `frozen` 一样**只对屏幕与 HTML 有意义**：PNG / PPTX / 打印页是静态图，没有滚动可冻。 */
  frozenRight?: number;
  /** 表内搜索框（产物 runtime 给读者一只输入框，**先筛行再分页**）。
   *
   *  作者决定要不要：三行的表上挂一只搜索框纯属噪音。不做服务端搜索——产物里没有服务端。 */
  search?: boolean;
  /** **每页几行**（缺省 `TABLE_PAGE_SIZE` = 50，2026-09-26 用户：「右侧面板支持设置每页条数」）。
   *  夹在 `MIN_PAGE_SIZE..MAX_PAGE_SIZE`（5..200）里。
   *
   *  与 `frozen` / `search` 同一条口径：**只对屏幕与 HTML 有意义**——打印页 / PNG / PPTX 三面是
   *  静态的，一张纸没有「下一页」。 */
  pageSize?: number;
  /** **高度怎么定**（2026-10-17 用户：「固定高度和适应内容」）。
   *  - 不写 / `'fixed'`：设计画布上摆多高就多高（老定义逐字节不变）；
   *  - `'content'`：编辑画布、预览与产物里都按当前取数结果撑高，**表格不出现滚动条**，
   *    下面的卡片跟着下移（编辑态把结果写回草稿，所以存下来的 `layout.h` 也是这个高度）。
   *
   *  `chart_table` 也读这一格：图那半保持设计高度，表那半按行数撑。 */
  height?: 'fixed' | 'content';
  /** **列轴取哪一维**（设计见计划 §5.2 的 A2）。值 = `query.dimensions` 里某个维度的名字。
   *  缺省（不写）= 今天那张平表，与加这个键之前逐字节相同。
   *
   *  行轴 = `dimensions` 里**除它之外**的那些，按原顺序；**至少要留一个**（否则整张表只剩一行
   *  表头，sidecar 报 `PIVOT_NEEDS_TWO_DIMS`）。列轴的取值集合**从归并结果里现算**——读者一拨
   *  筛选器，列轴取值可能变少，列要跟着消失（写死一份列清单就会留下一排空列）。
   *
   *  **这三件事它做不了，都是明文拒的**（不是静默无效）：
   *  - `totals`（表尾合计）：合计那条查询把维度全丢了，摆不进「某个列轴取值下」那一列；
   *  - `subtotals`（分组小计）：小计只按第一个维度聚合，同样落不到列轴方向上；
   *  - 图表 / 非表格型：与 `totals` 同一族。
   *  列轴方向的合计（每个地区一行合计）是第二套表尾逻辑，一期不做。 */
  pivot?: string;
}

/* ── 版式件 / 数据展示件 / 组合卡（2026-10-13，第一百三十一轮）─────────────────────────
 *
 *  七个子树在这里一次声明完。共同的两条口径：
 *
 *  ① **整棵不写 = 最朴素的那一档**。每一棵里的每个键都可缺，缺省各自落在「不配也能看」的那一样
 *     上（与 `kpiStyle` / `textStyle` / `table` 同一套）——所以这一轮加的类型，新放下去那张卡
 *     与手写 JSON 两张路给的是同一个东西。
 *  ② **互斥语言照旧**。这些键都只在**自己那个类型**上有意义，写到别的类型上 sidecar 两个方向
 *     都拒（`report_schema.py` 的 `_validate_layout_parts` 一族），症状与 `textStyle` 那几个同款：
 *     「界面上配不出来、手写能配」那条口子不留。
 *
 *  「这一类型认哪些键」的**唯一名单**仍然是 `report-component-types.ts` 的 `COMPONENT_KINDS`。
 */

/** 分隔线（`divider`）。三个键都可缺，一个都不写就是一条 1px 的横向实线。 */
export interface ReportDivider {
  /** `h` 横（缺省）/ `v` 竖 */
  dir?: 'h' | 'v';
  /** `solid` 实线（缺省）/ `dashed` 虚线 / `dotted` 点线 */
  line?: 'solid' | 'dashed' | 'dotted';
  /** 粗细（px，1–8，缺省 1） */
  thick?: number;
}

/** 标题条（`heading`）：一句话，左边一条竖条，底下可选一条横线。
 *
 *  **文本走与文本块同一套 `{{变量}}` 插值**（同一个 `renderTextVars`）：标题里写「{{月份}} 汇总」
 *  与正文里写是同一件事，两处各写一遍必然漂。 */
export interface ReportHeading {
  text?: string;
  /** 左边那条竖条（缺省出）。它的颜色是主题主色，与 `heading` 的底色同一支 */
  bar?: boolean;
  /** 底下那条横线（缺省不出） */
  rule?: boolean;
  /** `left`（缺省）/ `center` / `right` */
  align?: ReportAlign;
}

/** 进度（`progress`）：一行一个条（或一个环）。
 *
 *  **一条数据一个**：维度那一列当标签、度量那一列当读数，多行时竖着排。值与 `max` 的比决定
 *  条长 / 环的弧度，**读数照实印**——超过 `max` 的（完成了 137%）读数是 137，只是条画满。
 *  把读数夹到满格是把「超额完成」这件事抹掉，而那正是进度卡要看的东西。 */
export interface ReportProgress {
  /** `bar` 条（缺省）/ `ring` 环。**环只画第一行**：一格里一圈环已经占满这一格的方寸，
   *  再来第二个只能并排缩一半，读数就没地方了。 */
  shape?: 'bar' | 'ring';
  /** 满格值（缺省 100） */
  max?: number;
  /** 达标线：条上画一条竖刻度、旁边一个小读数。缺省不画 */
  target?: number;
}

/** 排行（`rank`）：按度量**倒序**取前 N 行，一行一条——名次 + 标签 + 条 + 读数。
 *
 *  排序**不看 `query.orderBy`**：这张卡的定义就是「最大的那几个」，跟着查询的排序走的话，
 *  作者在别处改一下排序，这一格的名次就跟着变，而它叫「排行」。 */
export interface ReportRank {
  /** 取前几名（1–50，缺省 8）。上限与 sidecar 的 `MAX_RANK_TOP` 同一个数——
   *  面板夹到 50、服务端也只收到 50，面板上就写不出一个存不下去的数。 */
  top?: number;
  /** 每行那条底色条（缺省出）。关掉就是一张纯名单 */
  bar?: boolean;
}

/** 指标组（`metric_group`）：一格里摆好几个数，每个数一张小卡。
 *
 *  **与「窗口里塞几张指标卡」的差别是取数**：指标组是**一条查询多个度量**（一次请求、一个
 *  结果集），窗口里那几张各查各的。所以它要几个度量由 `COMPONENT_KINDS` 的 `want.measures`
 *  定（3 个），面板上是一栏一栏配，而窗口里是几张独立的卡。 */
export interface ReportMetricGroup {
  /** 一行摆几个（1–4，缺省 3）。多出来的换行 */
  cols?: number;
  /** 每个数上面那行标签（缺省出） */
  label?: boolean;
}

/** 图表 + 明细表（`chart_table`）：**一条查询两块画**——上面一张图，下面一张明细表。
 *
 *  两块共用同一次取数（`data.query` 只写一份），所以读者拨一下筛选两块一起变；
 *  明细那半的列就是**同一条查询**的维度与度量，图那半的图型走**上面那个 `chart` 键**
 *  （见 `ReportComponent.chart` 那段追加的说明）。
 *
 *  **为什么不是一个 `chart` 加一个 `table` 叠在一起**：那样是两次请求、两套筛选、两个排序，
 *  而且两张卡的坐标各摆各的，一改布局就对不齐。用户要的正是「合在一起的卡片」。 */
export interface ReportChartTable {
  /** 图占几成高（20–80，缺省 55），剩下的给明细表 */
  split?: number;
  /** 明细表最多几行（1–20，缺省 5）。一格里两块共用，表那半只能是**摘要**——
   *  要完整明细请另摆一张明细表 */
  rows?: number;
}

/** **卡片头**：大标题 + 小标题 + 对齐 —— **每一种组件都认这一个键**（用户口径 2026-10-14：
 *  「irt 所有组件都要支持添加大标题小标题，而且还可以统一设置对齐方式」）。
 *
 *  🔴 **它与 `textStyle` / `kpiStyle` / `table` … 那一族不是一类**：那些是「只有某一型有意义」
 *  （sidecar 两个方向都拒）；这一棵**每一型都有意义** —— 与 `fill` / `border` 同档。
 *  所以它在 `report-component-types.ts` 的 `keys` 里**每一型都要认领**（那份 spec 会逼着表态）。
 *
 *  **整棵不写 = 今天的样子**（老定义一字不改，不写迁移）；头**占卡片内部的高**
 *  （内容区跟着下移，宁可挤也不缩字号 —— 同一份报表里标题大小必须一致）。
 *
 *  ⚠️ **标题只有一个真相**：指标卡那个老位置（`kpiStyle.title`）**不迁移也不并写**，
 *  读数一律走 `report-cell.ts` 的 `headTitleOf(comp) = comp.head?.title ?? comp.kpiStyle?.title`。
 *
 *  **不挂它的类型**（见 `docs/REPORT-HEAD-PLAN.md` §2）：`heading` 标题条自己就是标题、
 *  `divider`/`spacer` 没有可加头的内容、`filter` 格子是一排控件、`panel` 已有自己那条标题栏。 */
export interface ReportHead {
  /** 大标题（一行；超了就截断——卡片的头不该把内容挤没） */
  title?: string;
  /** 小标题（第二行，同上） */
  subtitle?: string;
  /** 三值 `left|center|right`。**不写 = 跟随报表级默认**（`settings.headAlign`，第 2 期） */
  align?: ReportAlign;
}

export interface ReportComponent {
  id: string;
  type: ReportComponentType;
  /** 12 列栅格；行高 48px（几何由 `ReportCanvas.tsx` 的 `ReportGrid` 画，常量在 `report-chart.ts`） */
  layout: ReportLayout;
  /** `source` 指这份组件打在哪份数据源上（= `dataSources[].id`）。**缺省 = 第一份源**——
   *  所以存量定义一字不改就还是「打在第一份源上」。
   *  它**不能**放进 `query` 里：`DatasetQuerySpec` 被 `dataset_query` 与 AI 工具 schema 逐字共用，
   *  塞一个非 DSL 的键进去会被 `plan` 静默无视。 */
  data?: { query?: DatasetQuerySpec; values?: Record<string, unknown>[]; source?: string };
  /** 只声明图型：类目轴取 query.dimensions[0]，每个 measure 一条系列。
   *
   *  `chart_table` 那一族**也用这一个键**（2026-10-13）：它上半张图与图表卡片是同一件事，
   *  另开一个 `chartTable.chartType` 就等于把 `CHART_TYPES`、面板那张图型下拉、sidecar 的
   *  `chart` 形状校验、图型与字段数的匹配（`CHART_NEEDS`）全部复制一份。所以那边只多两个
   *  「怎么分上下」的数（`chartTable.split` / `.rows`）。**一句话：`chart` 的归属是两个类型，
   *  `chartTable` 的归属只有一个。** */
  chart?: ReportChart;
  /** 对照的配置（对照从哪来、出哪几列、涨是好还是坏）。**只有 type==='compare' 与 'kpi' 有意义**
   *  （指标卡上挂的是一枚涨跌徽标，少三样按列的配置），与 `textStyle`/`filterStyle` 同一套互斥
   *  语言（sidecar 两个方向都拒），见 ReportCompare */
  compare?: ReportCompare;
  /** 指标卡上的迷你趋势（画哪条日期轴、取末几期）。**只有 type==='kpi' 有意义**，
   *  与 `textStyle`/`compare` 同一套互斥语言（sidecar 两个方向都拒），见 ReportSpark */
  spark?: ReportSpark;
  /** 指标卡的**长相**：对齐 / 字号档 / 排布 / 自定义标题 / 达成率（`§22.9`）。**只有 type==='kpi'
   *  有意义**，与 `textStyle`/`compare` 同一套互斥语言（sidecar 两个方向都拒），见 `ReportKpiStyle`。
   *  **整棵不写 = 加这个字段之前那张卡**：六项缺省各自落在「今天那一样」上。 */
  kpiStyle?: ReportKpiStyle;
  /** 表格的显示选项（列宽 / 列显隐 / 冻结列 / 表内搜索）。**只有 type==='table' 有意义**，
   *  与 `textStyle`/`compare` 同一套互斥语言（sidecar 两个方向都拒），见 ReportTableSpec */
  table?: ReportTableSpec;
  text?: string;
  /** 图片块的那张图（data URI + 怎么落进这一格）。**只有 type==='image' 有意义**，
   *  与 `textStyle`/`compare`/`table` 同一套互斥语言（sidecar 两个方向都拒），见 ReportImage */
  image?: ReportImage;
  /** 文本块的档位/对齐/壳。**只有 type==='text' 有意义**，见 ReportTextStyle */
  textStyle?: ReportTextStyle;
  /** 筛选器格子里那排控件的水平/垂直对齐。**只有 type==='filter' 有意义**，见 ReportFilterStyle */
  /** 底色（`theme.page.cardBg`）。**只写 `false` 那一侧**（与 `panel.fill` / `report.lock.*` /
   *  `drillView` 同款）——不写 = 今天的样子。各个画法共用一份判据（`cellChromeOf`）。 */
  fill?: boolean;
  /** **卡片头：大标题 + 小标题 + 对齐**（2026-10-14）。与 `fill`/`border` 同档的**通用键** ——
   *  每一种组件都认（那两型没有可加头的内容的除外，见 `ReportHead` 那条注释）。 */
  head?: ReportHead;
  /** 边框（那条 1px）。同上。**框里的卡通常两颗都关**（框已经是一层边了），
   *  但那不自动发生——要靠「框内排列 › 统一去掉边框」或作者自己点。 */
  border?: boolean;
  filterStyle?: ReportFilterStyle;
  /** **窗口**（能装子组件的容器，设计见 `docs/REPORT-CAPABILITY-GAPS-PLAN.md` §3）。
   *  **只有 type==='panel' 有意义**，与 `textStyle`/`compare`/`table` 同一套互斥语言
   *  （sidecar 两个方向都拒），见 ReportPanel */
  panel?: ReportPanel;
  /** **窗口里装的东西**：子组件 id 的**有序**列表（顺序 = 画序，与 `page.components` 同款语义）。
   *  **只有 type==='panel' 有意义**（sidecar 两个方向都拒）。
   *
   *  **它为什么必须写下来，而不是像 W 轮那样现算**（设计见 `docs/REPORT-D3-NESTED-LAYOUT-PLAN.md`
   *  §3.1）：一旦子卡坐标改成**相对父**（§3.2），「父是谁」就决定了同一个 `layout.x` 的含义。
   *  而几何包含**可以当交互判据，不能当语义**——作者把窗口往右挪两格，几何包含的结果变了、
   *  某张卡的父跟着变，于是**同一个 `layout.x` 值有了两种解读**：同一份文档在两台机器上画出两个
   *  样子。那正是这仓最贵的一类 bug。所以关系进文档，几何退回去只当**拖放时**的判据。
   *
   *  **装的是「直接」子卡，不是「里面所有的东西」。** 包含是**传递**的：三层嵌套里最里面那张
   *  卡同时落在三层的 `inner` 里，但它只有一个父，是最内层那个窗口。所以每一层只写自己那一层
   *  的子卡——爷爷不写孙子。这条与 sidecar 的 `PANEL_TWO_PARENTS`（「一个卡不能有两个父」）
   *  是一对：不这么定，三层嵌套里那张卡就得写进三层，而那条判据会把它判成错。
   *
   *  **顶格放在组件上，不放进 `panel` 那棵**：`panel` 整棵不写是常态（缺省 = 有标题栏、有底色
   *  有边框），而「一个有缺省外观的窗口照样能装卡」——放进 `panel` 就等于「想装卡必须先写
   *  `panel`」，那是个假约束。与 `layout` 同一档：**结构**留在组件上，`panel` 只管**长相**
   *  （title / headerRows / pad / fill / border）。
   *
   *  **缺省的两重含义，别混**：落到磁盘上的老定义里没有这个键，那在**校验器**那边是「关系还没
   *  声明」——两个方向都不查，所以 D3 之前的定义逐字过（§4.1）；而**读入迁移**（`report-design`
   *  的读入口）会照几何补一次，补完它就是权威、**不再回算**（不然每次打开都可能因为浮点差一行
   *  而改写文档）。内存里的窗口因此总是有 `children`（哪怕是个空数组），「缺省 = 没有子卡」
   *  说的是迁移**之后**那一侧。 */
  children?: string[];
  /** 条件格式：只改颜色，不动布局（见 report-format.ts） */
  format?: ReportFormatRule[];
  /** 数字格式：只改显示文本，不动值、不动颜色（见 report-format.ts 的 `numberText`）。
   *  table/kpi 用得上；chart 只认 `unit`（轴刻度的四舍五入我们插不上手，见计划 §6） */
  numberFormats?: ReportNumberFormat[];
  /** 日期格式：把一个日期列印成 `2026-09` / `2026年9月`（见 report-format.ts 的 `dateText`）。
   *  **kpi / table / compare 三型有意义**：对比卡的行标签印的就是维度取值，而那张卡按月份分组
   *  是常态（明细表印 `2026年9月`、对比卡印 `2026-09` 正是这功能最显眼的漏）。
   *  chart 上写它会判 `DATE_FORMAT_ON_CHART` 拒——横轴的标签由 ECharts 自己格式化，我们的字符串
   *  模板够不着（与 `numberFormats` 在图表上只认 `unit` 是同一个理由：**声明了就必须看得见**，
   *  静默不生效最难查）。图表以外的四型（filter/text/image/panel）不取数，一并拒。 */
  dateFormats?: ReportDateFormat[];
  /** 表尾合计行。**只有 type==='table' 有意义**（sidecar 两个方向都拒别的类型）。
   *
   *  口径 = 同一条 query **去掉分组维度**再查一次，不是把可见行加起来：avg 与比率的加法不等于
   *  整体口径（各组的平均再平均 ≠ 总平均）。所以这个开关同时是**正确性开关**与**成本开关**
   *  ——没标 true 的表一分钱不多花。 */
  totals?: boolean;
  /** 分组小计：按**第一个维度**分组、每组末尾一行小计。需要 ≥2 个维度（只有 1 个维度时
   *  每组就是一行本身，不画）；维度不足**不硬拒**，只是不生效（面板把开关置灰说明原因）。
   *
   *  开启后这张表是**汇总视图：不排序、不分页**——Tablesort 会把小计行当数据一起排（组被打散），
   *  按行号切的分页还会从组中间切断。 */
  subtotals?: boolean;
  /** 下钻阶梯：**这台卡片自己**的分析路径（设计见 `docs/REPORT-DRILLDOWN-PLAN.md` §3.2）。
   *
   *  前 `n` 项必须与 `query.dimensions` 的前 `n` 项逐位相同（`n` = 该图型的维度下限：六种二维图
   *  与表为 1、heatmap/matrix/sankey/graph/chord/theme_river 为 2）——画在轴上的那几维就是「当前
   *  走到的层」。深度 0 仍按 `query.dimensions` 渲染（作者摆的视图优先），钻下去之后按
   *  `levels.slice(j)`。
   *
   *  **阶梯不是 `query.dimensions` 的马甲**：声明过的维度会真的进 GROUP BY，把「城市」塞进一份按
   *  地区分组的图里，类目轴当场变成一行一个 `(地区, 城市)`。所以它只能走 cube 的 grain 进产物。
   *
   *  只有 table / chart 有意义（kpi 没有取值点可点，是下钻的**跟随者**：不声明阶梯照样吃面包屑）。 */
  drill?: ReportDrill;
  /** **这张卡吃哪几样下钻参数**（设计见 `docs/REPORT-DRILL-VIEWS-PLAN.md` §5.4）。
   *
   *  缺省（不写）= **全吃**，也就是与今天逐位相同——所以老定义一个字节都不用改。
   *  关掉某一样是为了在同一屏上并置「跟随的」与「固定的」：一张跟着点击值收窄的明细，
   *  配一张永远看全国的基线。三样各自关掉之后的效果见 `ReportDrillParams`。 */
  drillParams?: ReportDrillParams;
  /** **点一格干什么**（T10 / D1）。三档：
   *  - `'drill'`（缺省，不写就是它）= 今天这套——开着容器、面包屑留一步、跟着换维度；
   *  - `'narrow'` = **这张卡当筛选器用**：点一格只把**同源的别的卡**收窄到那一格，
   *    自己不动、不开容器、面包屑不留步；
   *  - `'select'` = **高亮**（D1）：点一格把那一格标出来，同源的卡跟着标同一个取值，
   *    **数字一个都不动**。
   *
   *  前两档是**同一件事的两个出口**（收窄都走 `report-dataset.allowMask`），所以互斥：一个组件
   *  只能是其中一种。`'narrow'` 的收窄也不进 `PATH`——所以它随手上随手下（再点一格是**换掉**那
   *  一条，不是叠一条），面包屑上永远看不见它，收窄条上是它的位置。
   *
   *  **第三档与前两档不是一件事**（这是 D1 最要紧的一句，代码里也照此实现）：高亮**不进
   *  `allowMask`**、一次 `reduceComponent` 都不调、四个静态交付面（PNG/PDF/PPTX/画布）一个像素
   *  都不变。谁把 `select` 接进收窄那条链，就是把「高亮」做成了「联动」，症状是**读者点一下数字
   *  就变了**——而那正是高亮要避免的第一件事。
   *
   *  只有 table / chart 有意义（与 `drill` 同一张类型表：kpi 没有可点的取值点，text/image 没有
   *  数据，filter 的点击是它自己的控件，compare 是两张卡）。 */
  onClick?: ReportClickMode;
  /** 高亮的样子（`component.selectStyle`，D1）。**只写非缺省那一侧**（与 `report.lock.*` /
   *  `drillView` / `ReportGroupStyle` 同款），于是老定义读进来再写出去逐字节相同。
   *
   *  **只在 `onClick === 'select'` 时合法**：别的档位上写它是死配置（sidecar 报
   *  `SELECT_STYLE_UNUSED`）——面板切换档位时会把它一起摘掉。 */
  selectStyle?: ReportSelectStyle;
  /** **点一格跳到哪儿**（D2）。与 `onClick` **互斥**：两样都是「点一格干什么」，同时写会打架，
   *  而打架的形态是「点下去随机走一条」，读者永远查不明白。写了 `jump` 的卡，`onClick` 一律
   *  不生效（sidecar 直接拒成 `JUMP_WITH_ON_CLICK`，面板上那一栏也跟着置灰）。
   *
   *  只有 chart / table 认这一格（与 `onClick` 同一张类型表）。可缺省——存量报表没有它，
   *  一字不改。落点与交互见 `docs/REPORT-D2-JUMP-PLAN.md`。 */
  jump?: ReportJump;
  /* ── 版式件 / 数据展示件 / 组合卡的七个子树（2026-10-13）─────────────────────────
   *  形状见各自那个接口（就在 `ReportComponent` 上面）。每个都**只在自己那个类型上有意义**，
   *  与 `textStyle`/`compare`/`table` 同一套互斥语言（sidecar 两个方向都拒）。 */
  /** 分隔线（`divider`） */
  divider?: ReportDivider;
  /** 标题条（`heading`）。它的文本**支持 `{{变量}}` 插值**，与 `text` 同一个渲染器 */
  heading?: ReportHeading;
  /** 进度（`progress`） */
  progress?: ReportProgress;
  /** 排行（`rank`） */
  rank?: ReportRank;
  /** 指标组（`metric_group`） */
  metricGroup?: ReportMetricGroup;
  /** 图表 + 明细表（`chart_table`） */
  chartTable?: ReportChartTable;
}

/** 「点一格跳到哪儿」（`component.jump`，D2）。
 *
 *  **只在同一份报表内跳**（跳到另一份报表**这个形态下做不到**：产物是单文件、离线、零外部
 *  依赖，它里面没有第二份报表——见 `docs/REPORT-D2-JUMP-PLAN.md` §1 那条）。
 *
 *  带过去的那条条件**不落盘**：它是「这一次访问的落点」，不是报表的定义。落盘的话，第二次
 *  打开产物会带着上一位读者点过的那条筛选，谁也解释不了它为什么在。 */
export interface ReportJump {
  /** 目标页 id（`doc.pages[].id`）。必须是同一份报表里真实存在、且**不是视图页**的一页
   *  ——视图页是某张卡的投影，跳过去没有「那一页」（sidecar 报 `JUMP_TO_VIEW`）。 */
  to: string;
  /** 带过去的条件。缺省 = 「用被点那一格自己的维度名与取值」。 */
  param?: {
    /** 目标页上按**哪一个字段**筛。缺省 = 被点那一格的维度名。
     *
     *  **显式给，不做自动匹配**：两张源都有「地区」而一张是销售大区、一张是收货地区时，
     *  自动匹配会**静默筛错**——数字看着完全合理，没有任何东西能发现（见方案 §3）。 */
    field?: string;
    /** 落在哪些源上。**缺省 = 按字段名自动**（哪份源解析得出这个 `field`，它就吃这一条）
     *  ——与 `ReportFilter.sources` **同一口径**：给值时是「自动 ∩ 这个集合」，
     *  列了一份解析不出该字段的源，它照样不受影响。 */
    sources?: string[];
  };
}

/** 「点一格干什么」的三个取值（`component.onClick`）。
 *
 *  单独立一个类型是为了**别处能引用它**：面板那颗单选、sidecar 的 `ON_CLICK_MODES`、
 *  提示词里那句「只讲两档」讲的是同一个名单。 */
export type ReportClickMode = 'drill' | 'narrow' | 'select';

/** 高亮的样子（`component.selectStyle`，D1）。落点与交互见 `docs/REPORT-D1-SELECTION-PLAN.md`。 */
export interface ReportSelectStyle {
  /** 高亮谁：`'card'`（缺省）= 只强调本卡这一格；`'source'` = **同源的卡一起标**
   *  （行轴含同一个列号的卡各自标出自己那一格；发起卡自己也标——这一条与联动的 `from` 正相反）。
   *
   *  比的是**列号**（`cubeDimGrain`），不是维度名：同一物理列的两种粒度在行轴上是两列、名字却
   *  同一个，按名字比会标到另一种粒度上，那一格于是**静默地标不出来**。 */
  scope?: 'card' | 'source';
  /** 非命中项的淡化系数 0..0.8（缺省 0.45 = 「看得清、但不抢眼」）。0 = 不淡化，只给命中项加描边。
   *
   *  **上限 0.8 是刻意的**：0.9 以上那一格基本看不见，读者会以为数据没了——那是另一类静默错。 */
  fade?: number;
}

/** 逐卡的下钻参数口径（`component.drillParams`）。三样各自可以关，缺省（不写）都是开。
 *
 *  **这三样不是同一平面上的三个开关，而是三层收窄**——由外到内是
 *  `静态过滤 ∩ 筛选条件 ∩ 下钻路径`（`report-dataset.allowMask` 那一处实现；T10 之后
 *  末尾还接了一层**联动收窄** `header.pins`，它不受这三样管，另有 `onClick` 管它）。
 *  所以关掉某一样 = 把对应的那个入参拿掉，**不新增任何状态**：参数是**口径**不是**值**，
 *  值永远是读者点出来的（`docs/REPORT-DRILL-VIEWS-PLAN.md` §5.5）。 */
export interface ReportDrillParams {
  /** 跟随**当前点击值**（路径末步）：关掉 = 只按祖先级收窄，不锁读者刚点的那一格。 */
  click?: boolean;
  /** 跟随**当前筛选条件**（读者拨的那排筛选器）：关掉 = 只关读者拨的，作者写死的静态过滤照旧生效。 */
  filters?: boolean;
  /** 跟随**下钻路径**：关掉 = 不随下钻收窄、不换维度、也**不给下钻热点**（这是一张固定的基线卡）。 */
  path?: boolean;
}

export interface ReportPage {
  id: string;
  title: string;
  components: ReportComponent[];
  /** **下钻视图**（设计见 `docs/REPORT-DRILL-VIEWS-PLAN.md` §2）：这一页只在下钻的容器里出现，
   *  **不进正文**（页签 / 瀑布 / 打印 / 图片 / PPTX / 大屏分页，九处枚举全过滤）。
   *  缺省（不写）= 普通页，与今天逐位相同。
   *
   *  **只写 `true` 这一侧**（与 `report.lock.theme` 同款）：这样老定义读进来再写出去仍然逐字节相同，
   *  而「也让它在报表里显示」将来就是把这一格删掉——布尔旗标的自然退化，不用再改枚举。
   *  不叫 `view`：`ReportDoc.report.view` 已经是「浏览形态 = 分页 / 瀑布」，同名两义必认错。 */
  drillView?: true;
}

/** 刷新记录里的一条字段映射（设计稿 §18 闸 1/闸 3）。
 *  存结构化的 from/to 而不是成品句子——这份 doc 会被 4 个渲染器以各自的 UI 语言渲染，
 *  句子只能在渲染时组。
 *  **刷新功能已退役（2026-09-20）**：这组类型留着只为旧定义仍能原样读进来、原样写回去。 */
export interface ReportRefreshMapping {
  from: string;
  to: string;
  kind: 'sheet' | 'dimension' | 'measure' | 'column';
  /** 0..1，打分器给的置信度（`template` 层是当初被确认时的那个分） */
  confidence: number;
  method: 'exact' | 'normalized' | 'physical' | 'profile' | 'expr' | 'template' | 'manual';
  /** 低置信度项是否经用户确认（§18 闸 2：不静默通过） */
  confirmed: boolean;
  /** 本条沿用了上次人工确认的结果，值为那次确认的时刻（见 ReportMappingTemplateEntry） */
  carriedAt?: string;
}

/** 一条「人工确认过的映射」的记忆（设计稿 §17 V2 的模板/字段自动映射）。
 *  与 ReportRefreshMapping 的区别在于**生命周期**：后者描述**上一次**刷新、每次都被整份替换，
 *  这份是**累积**的，只记本来需要人点头的那些行，下次刷新用来预填并标注出处。 */
export interface ReportMappingTemplateEntry {
  from: string;
  to: string;
  kind: 'sheet' | 'dimension' | 'measure' | 'column';
  /** 该引用所属的 sheet（sheet 引用自身为 undefined） */
  sheet?: string;
  /** 这条被**人工确认**的时刻（ISO）。沿用行保持原值，绝不刷新成今天——那是这个功能的可见性本身。 */
  at: string;
  /** 当时的置信度。沿用行的进度条照实显示，不伪装成 100%。 */
  confidence: number;
  /** 度量的话：表达式下沉到的物理列（按当前模型重算聚合翻转要用） */
  column?: string;
  /** 这条当初伴随聚合口径翻转（sum↔avg）——下次命中仍然要人确认 */
  aggFlip?: boolean;
}

/** 刷新前后的一次总量对账（§18 闸 4）。只记非 ok 的项。 */
export interface ReportRefreshRecon {
  componentId: string;
  level: 'ok' | 'warn' | 'alert';
  rows: { before: number | null; after: number | null };
  measures: { name: string; before: number | null; after: number | null; level: 'ok' | 'warn' | 'alert' }[];
}

export interface ReportRefresh {
  at: string;
  /** 新源文件名（basename，仅展示） */
  source: string;
  fromDatasetId?: string;
  toDatasetId?: string;
  fromRunId?: string;
  mappings: ReportRefreshMapping[];
  recon: ReportRefreshRecon[];
  hadLowConfidence: boolean;
  /** 这份报表上历次人工确认过的映射。`mappings` 描述**上一次**刷新，这份描述**累积的记忆**。 */
  template?: ReportMappingTemplateEntry[];
}

/** 报表级筛选器（筛选栏上的一条）。与组件里 `data.query.filters` 是两回事：那是**一条查询自己的**
 *  条件（AI 写进 query 的），这是**整张报表共用**、给人当场拨的开关。
 *
 *  **五个控件分两族**：前四个建在**维度**上（选值 / 选日期），第五个 `number` 建在**指标**上
 *  ——它比的是聚合之后的数，走的是 `query.having` 那一套谓词（§22.5）。两者的门是两种：
 *  维度那条按字段名开（`report_cube._allowed` 里 `gi === undefined`），指标那条按「这张卡的
 *  `measures` 里有没有这个指标」开（`withMeasureFilters`）。
 *
 *  **跨源**：一张报表可以有多份源，而维度筛选的门是「按字段名」开的——哪份源解析得出这个
 *  `field`，它就筛哪份（解析不出的源**完全不受影响**）。`sources` 用来**收窄**这个自动范围，
 *  不是开启筛选的前提。 */
export interface ReportFilter {
  /** `f_1` 起（同 report-design 的 id 规则） */
  id: string;
  /** 显示名。给人看的，不参与取数 */
  label: string;
  /** 维度名（语义层维度，或物理列名）；`control: 'number'` 那一档写的是**指标名**。 */
  field: string;
  control: 'select' | 'multi' | 'date' | 'dateRange' | 'number';
  /** 缺省选中项。缺省 = 全部（不筛）。`date` 是**一个** `"YYYY-MM-DD"`；`dateRange` 是
   *  `[起, 止]`（**可以只给一端**，另一端不设限）——落盘与比较都只用 `YYYY-MM-DD` 这一种形状
   *  ——与 DuckDB 的 DATE 字面量同形，产物里的 `<input type="date">` 吐的也是这个。
   *  `number` 是**一个数**（作者定的那道门槛，读者可以在 `min`/`max` 之间改）。 */
  default?: string | string[] | number;
  /** 限定只作用于这几份源（= `dataSources[].id`）。**缺省 = 按字段名自动**，即所有能解析
   *  `field` 的源。给值时是「自动 ∩ 这个集合」——列了一份解析不出该字段的源，它照样不受影响。 */
  sources?: string[];
  /** **只有 `number` 那一档有**：这个数与指标怎么比。缺省 `>=`（「只看不低于这个数的」）。
   *  取值与 `query.having` 的算子同一套（`HavingOp`）——**不是**另立一套拼法：编出来的东西
   *  就是 `{measure, op, value}`，与作者自己在右栏配的那条度量筛选逐字同形。 */
  op?: HavingOp;
  /** **只有 `number` 那一档有**：给读者那个输入框的上下界（作者定）。**只约束输入**——
   *  它不改这个筛选器的语义，也不参与编译；缺省 = 那一端不设限。两者都写时 `min ≤ max`。 */
  min?: number;
  max?: number;
}

/** 一条跨源关联（`ReportSource.join` 里的一项）。**单独一个类型**：它不只在文档里出现，也在
 *  「还没落盘」的那几处出现——设计器预览字段清单 / 卡片取数都拿它当入参（见 `datasetInspect`
 *  与 `datasetQuery` 的 `join`），那时它还不是任何源的字段。 */
export interface ReportSourceJoin {
  /** 关联表：与主表**同一份或另一份**数据集。 */
  with: { datasetId: string; sheet: string };
  /** 关联键。左 = 主表列，右 = 关联表列，**两边都是真实物理列名**（不是语义层的维度名）。
   *  **链上第 2 条起的左列可以是第 1 条带进来的列**（`客户·区域`）——第 k 步的左表是第 k−1
   *  步之后那张视图，所以这个名字在那时确实是一个物理列名（见 `report_join._apply_step`）。 */
  on: { left: string; right: string }[];
  /** 只给 `left` / `inner`：`right` 是「换个主表」（让用户换一下主表就行），`full` 在报表语境里
   *  只会造出一组说不清的 `NULL` 归到「（空）」里。两条都由 sidecar 的 `BAD_JOIN_TYPE` 拒。 */
  type: 'left' | 'inner';
}

/** 一份数据源 = **（文件, sheet）**。独立文件与同一工作簿的多个 sheet 是同一条机制：
 *  后者的两条源共用 `datasetId`，只是 `sheet` 不同。
 *
 *  `sheet` 缺省时**不收窄**——整份数据集的模型照旧交给 `plan`，`query.sheet` 仍然是说了算的那个
 *  （`query_dsl.resolve_sheet`）。这条是给存量报表留的：收窄成「第一张有数据的表」会让存量里
 *  合法的 `query.sheet` 当场变成 `UNKNOWN_SHEET`。设计器新加的源一律显式写 `sheet`。 */
export interface ReportSource {
  /** 逻辑名。它不只是个键——`{数据源}` 那个文字变量就是把它印给读者的（插值在 `report-text.ts`），
   *  所以取**源文件的主名**（多 sheet 时再加 `·sheet名` 区分）。 */
  id: string;
  datasetId?: string;
  sheet?: string;
  /** 这一份源自己的物化数据哈希。**逐源各算一份**：单源时它还写进顶层的 `dataHash`，
   *  那份文件因此与今天逐位相同，存量 `.dataset` 一个都不用迁移。 */
  dataHash?: string;
  /** 这一份源**没能物化**时记下的理由（超行数上限、那张表不在了…）。它的卡片退回保存前那份
   *  预印快照、**不随筛选变化**——逐源降级，不是整份拒存。物化成功的那一份会把这个键清掉。 */
  frozen?: string;
  /** **这份源是一条关联链**（一条见 `docs/REPORT-CAPABILITY-GAPS-PLAN.md` §4 的 A1，一条链见
   *  §21）。缺省（不写）= 「一份源 = 一张表」，与加这个键之前逐字节相同。
   *
   *  **写出来恒是数组**（面板为一条也写 `[one]`）：形状只有一个，读的那一侧就只有一个归一
   *  入口（`report-sources.joinsOf`）。sidecar 两种形状都收——**存量报表里是那个对象**（A1 时期
   *  写的），那句兼容在 `report_join.joins_of` 里，客户端不必为它留第二套形状；
   *  一条链就是「按数组顺序依次接上去」，第 k 步的左表是第 k−1 步之后那张视图。
   *
   *  关联的结果在 sidecar 侧**现造成一张临时视图**（`report_join.apply_join`），**不落盘**：
   *  join 是文档里的东西，改一次就得重算一次。落盘会多出一份必须与文档同步的状态，而它同步
   *  失败的样子是「查出来的数还是上一版关联的」——静默错。
   *
   *  下游（语义层 / 筛选器 / cube / 五个渲染面）**全都免改**：它们认的都是「一份源 = 一张表」，
   *  而这里把它做成了一张可 `resolve_sheet` 的虚拟表。 */
  join?: ReportSourceJoin[];
}

/** 主题里**可以改的那几格**（C4）。**闭集 + 扁平**是刻意的：
 *
 *  - **闭集** → sidecar 能逐键校验（`overrides` 的键必须在这一份里），面板也才知道要画几行；
 *  - **扁平**（点号路径，不是嵌套对象）→ `report-theme.spec.ts` 那条「client 与 sidecar 各持一份
 *    名单、两面逐字对齐」的跨语言镜像只多一层**键名**比对，不必递归比对两棵形状不同的树。
 *
 *  这 16 个槽**全是颜色**——槽表里根本没有字号/行高这种格子，所以「主题只换颜色」那条硬约束
 *  在这里是**结构上成立**的，不靠自觉。 */
export type ThemeSlot =
  | 'ec.tick'
  | 'ec.legend'
  | 'ec.axisLine'
  | 'ec.split'
  | 'ec.palette'
  | 'page.bg'
  | 'page.text'
  | 'page.muted'
  | 'page.cardBg'
  | 'page.cardBorder'
  | 'page.rowBorder'
  | 'page.headBg'
  | 'tone.good'
  | 'tone.warn'
  | 'tone.bad'
  | 'scale';

/** 作者的自定义主题（C4）。`report.customTheme`（`ReportDoc.report` 那一层）。
 *
 *  **用 `base` 继承而不是全量覆盖**：全量覆盖意味着主题将来加一个新色，所有老的自定义主题
 *  都会缺那一格——而缺格的表现是某个角落白底黑字。继承则永远跟着基础主题长。 */
export interface ReportCustomTheme {
  /** 继承哪个预置主题。认不出的名字回落 `business`（与 `theme` 同一条口径）。 */
  base: string;
  /** 改过的格子。**空的那些 = 跟着 `base`**；整个 `overrides` 是空对象 = 与 `base` 一模一样
   *  （作者进了自定义模式但还没动手，合法且渲染上等同——见 `editorThemeName`）。 */
  overrides: Partial<Record<ThemeSlot, string | string[]>>;
}

/** 卡片样式（`report.cardStyle`）。**四档，缺省 `plain` = 今天的样子**。
 *
 *  | 档 | 底色 | 描边 | 投影 | 圆角 |
 *  |---|---|---|---|---|
 *  | `plain` 扁平 | 主题卡片底 | 1px `cardBorder` | 无 | 8px（= `CARD_RADIUS`） |
 *  | `outline` 描边 | 透明 | 2px 主题主色 | 无 | 8px |
 *  | `shadow` 阴影 | 主题卡片底 | 无 | 一层柔和投影 | 8px |
 *  | `round` 圆角 | 主题卡片底 | 无 | 无 | 16px |
 *
 *  **四档只换这四件事**（`cardLookOf` 一处算、三个渲染面共用）——内边距、栅格几何、正文排版
 *  一个都不动，所以换档不会让任何一张卡挪位或变形。 */
export type ReportCardStyle = 'plain' | 'outline' | 'shadow' | 'round';

export interface ReportDoc {  version: string;
  /** **产物家族判别位**（`docs/DOC-DECK-CANVAS-PLAN.md` §4.2）。取值 = 本族快照的后缀名，
   *  与后缀表**同源**（`KIND_NAMES`，见 `docs/ARTIFACT-KIND-PLAN.md`）。
   *
   *  **可选是因为存量**：2026-09-29 之前写出来的报表定义里没有这个键，读进来仍然是报表
   *  （`familyOfKind` 的缺省）。**写点一律盖它**（`withKind`）——从今往后每一份落盘的报表
   *  定义都带 `"kind": "rptw"`。
   *
   *  类型只给这一个值（`ReportKindName` = 后缀表里的那个字面量）：报表定义写别的族名是一句
   *  谎话（写点若顺着它盖，就会落成别的后缀）。
   *
   *  **读它一律走 `familyOfDoc`**（`@gongweidazi/shared`），别在这里写 `?? 'report'`：
   *  散开的缺省值一旦有一处写成别的，就是「设计器里 A4、导出件是报表版面」那种两边都说得通的坏法。 */
  kind?: ReportKindName;
  /** **这份定义的纸张与版式**（`docs/DOC-DECK-CANVAS-PLAN.md` §4.3.1）。缺省 = 族缺省
   *  （文档 A4 竖、演示 16:9）。
   *
   *  三个字段都可缺，缺了吃族缺省；**报表这一层不存在**——报表的「纸面」是随内容长出来的，
   *  `PAPERS_OF.report` 是空数组，`geometryOfDoc` 对报表定义**无视这个字段**（给了也当没给）。
   *
   *  与 `kind` 一样**不进报表的产物字节**：报表定义不写它，存量定义读进来再写出去逐字节相同。
   *  读它一律走 `geometryOfDoc(doc)`（`./artifact-geometry`），别在这里拼纸面算术——
   *  那份算术只有一份，散开写就是「设计器里 A4、导出件里 Letter」。 */
  page?: PageSetup;
  /** 报表元信息。
   *  `theme` / `view` 是**产物打开时**的那几样（作者在设计器「设置」里定的）；
   *  `lock.*` 为 true 时产物里那颗控件不出、读者改不了。都缺省＝读者可拨、形态按 paged
   *  ——与加这几个字段之前的行为一致。页名自 2026-10-17 起恒出（那颗设置已删）。 */
  report: {
    name: string;
    theme?: string;
    /** 作者逐格改过的颜色（C4）。**缺省＝没有自定义**，此时 `theme` 说一不二；
     *  给了它时 `theme` 退成「作者上一次挑的预置」——`customTheme.base` 才是继承的那一套。
     *
     *  形状与取值规则见 `report-theme.ts`（那是它的**唯一**读取方）：这里只声明协议，
     *  解析（哪些槽合法、颜色怎么归一）在 `resolveTheme` 那一层做一次。 */
    customTheme?: ReportCustomTheme;
    view?: 'paged' | 'flow';
    lock?: { theme?: boolean; view?: boolean };
    /** **整份报表的卡片样式**一档（2026-10-13 第一百三十一轮）。缺省 = 今天的样子。
     *
     *  **整份一档、不逐卡配**：2026-09-26 那条口径（用户：「删除右侧配置面板中的卡片样式，
     *  所有组件都不用配置这个」）照旧守着——逐卡那两颗开关仍然退役、界面上仍然没有它们。
     *  这一档落在**报表元信息**里，管的是这一份里所有卡片的同一副长相。
     *
     *  四档只在「底色 / 描边 / 投影 / 圆角」这四件事上换一套值，**不动内边距与栅格几何**
     *  ——所以换一档不会让任何一张卡的位置或大小动一格（判据见 `report-component-types.ts`
     *  的 `cardLookOf`，三个渲染面共用它）。 */
    cardStyle?: ReportCardStyle;
    /** **整份报表的「卡片头」对齐默认**（2026-10-14）。缺省 = `left`。
     *
     *  用户口径那句「而且还可以**统一设置**对齐方式」就落在这儿：**整份一档、不逐卡配**
     *  （与上面 `cardStyle` 同一个理由、同一个位置），单卡写了自己的 `head.align` 就听它的
     *  ——「一次改全篇 ＋ 单卡覆盖」两档都在，而**不改逐卡的输入方式**。
     *
     *  🔴 **它必须一路走到产物**：单文件快照与长图那一面靠 `headWithDefault(comp, 它)`
     *  在渲染前把默认落到每一件上（定义不动）；产物 runtime 里那份是 `var HEAD_ALIGN`
     *  ——漏了它的症状是「拨一下筛选，卡片的标题对齐跳回左边」。 */
    headAlign?: ReportAlign;
    /** 🔴 **图例水平对齐的报表级默认**（2026-10-16 用户：「图例…和标题同样的四项，然后也加报表级别的」）：
     *  三值 `left|center|right`，与 `headAlign` **同一个位置、同一条规矩** —— 卡片级没写
     *  `chart.style.legendAlign` 时用它；两级都没写 ⇒ 各家族原来的观感（不发 `legend.left`）。 */
    legendAlign?: ReportAlign;
    /** **数值列的报表级默认格式**（2026-10-16 用户：「画布上的元件都只显示数据，没有单位的，
     *  这个如何解决？」→ 选定「报表级默认」这一档）。
     *
     *  形状与单卡那个 `component.numberFormats` **逐位相同**（`{col?, decimals?, unit?, percent?}`，
     *  见 {@link ReportNumberFormat}），差别只在**作用范围**：
     *  · 写了 `col` 的 ⇒ 那一列的缺省（与单卡那一条同名时以单卡为准）；
     *  · **没写 `col` 的那一条 ⇒ 所有数值列的缺省**（「整份一个单位」就写这一条：`[{unit:'元'}]`）。
     *
     *  🔴 **与 `headAlign` 同一条纪律 —— 定义不动、渲染前落到每一件上**：单文件快照与长图那一面
     *  靠 `formatsWithDefault(comp, 它)` 派生副本（`report-cell.ts`）；产物 runtime 里那份是
     *  `var REPORT_NMF`（`report-export.ts`），**留空 = 不注入**（产物的字节与从前逐字相同）。
     *  存进每张卡里是不行的：那就是把「一处口径」变成一堆快照，以后再改默认谁也不会跟着变。 */
    numberFormats?: ReportNumberFormat[];
  };
  dataSources: ReportSource[];
  /** 筛选栏。可缺省——存量报表没有它，一字不改（`validate` 也是这么放的） */
  filters?: ReportFilter[];
  /** 与 `<名>.dataset` 的绑定：那份物化数据的内容哈希（sidecar 生成时算并回写）。
   *  对得上 = 直接读 dataset（快，且与导出逐位一致）；对不上/文件不在 = 落回 DuckDB 重算并提示。
   *  **不是时间戳**——时间戳在复制/恢复后会骗人。存量报表没有它，与今天行为一致。
   *
   *  多源之后**只有单源时才写它**（= `dataSources[0].dataHash`）；多源时逐源写在
   *  `dataSources[].dataHash` 上。单源保留顶层那份是刻意的：文件字节与哈希都与今天逐位相同，
   *  存量 `.dataset` 因此一个都不用迁移。读侧一律走 `hashOfSource`。 */
  dataHash?: string;
  pages: ReportPage[];
  /** §18 闸 3：映射结果落盘。sidecar 的 validate 不拒未知顶层键、stamp_dataset 只动 dataSources，
   *  所以它随定义一路落树与落 artifact，四个渲染器都能读到。 */
  refresh?: ReportRefresh;
}

/** 一个**窗口**：能装子组件的容器（`ReportComponent.panel`，设计见
 *  `docs/REPORT-CAPABILITY-GAPS-PLAN.md` §3）。它是**组件**（第七类），与 T6 那个纯装饰的
 *  `groups` 有两点根本差别：
 *
 *  - **矩形是作者定的**（`comp.layout`），不是成员包围盒。所以能先拉一个空框、能拉大拉小、
 *    能真的占住那块地（`report-layout` 把它算进占用集与页高）。
 *  - **归属是现算的几何包含**，不记 `members`。于是没有「成员数组与坐标打架」这种第二份要
 *    同步的真相——代价是删窗口得连子卡一起删（子卡留在原地会被判成「在窗口的位置上」，
 *    而那块地已经不占格了），所以删窗口有确认弹窗。
 *
 *  子卡坐标**保持页绝对**、不引入第二套坐标系：五个渲染面只读 `report-panels` 那一份几何，
 *  改成相对坐标就会让 HTML/PNG/PPTX 三个像素面都从「一次线性换算」变成递归换算
 *  （屏幕上对、导出不对那类 bug 的温床）。
 *
 *  全部可缺省——存量报表没有它，一字不改。 */
export interface ReportPanel {
  /** 标题栏文案。缺省 = 只有一条空栏，不写字 */
  title?: string;
  /** 标题栏占几**整行**（1 行 = 48px）。缺省 1。
   *  **占整行是刻意的**：子卡的行坐标因此永远是整数，不必处理「标题栏吃掉半行」这种分数几何
   *  ——那种东西会在三个像素面各写一遍取整，然后各不相同。 */
  headerRows?: number;
  /** 内边距（像素），缺省 6。**方向与退役的组框相反**：组框的 pad 是往外探的（压在栅格缝里），
   *  窗口的 pad 是往内收的（内容区让出那一圈）。 */
  pad?: number;
  /** 底色（`theme.page.cardBg`）。**只写 `false` 那一侧**（与 `report.lock.*`、`drillView` 同款） */
  fill?: boolean;
  /** 边框。同上，只写 `false` 那一侧 */
  border?: boolean;
  /** **标题栏里摆哪几条筛选器**（引用文档级 `filters[].id`）。写了就两件事一起定：
   *  这几条**画在这个窗口的标题栏上**，并且**只作用于这个窗口**（含子树）。
   *  不写 = 这个窗口没有标题栏筛选器（今天的行为）。
   *
   *  **作用域不用另外声明**——它就是「摆在哪儿」。**也不可能悬空**：列表挂在窗口上，窗口删了
   *  它跟着走；反过来（筛选器被删、窗口还列着它）由 `report-design.clearPanelFilterRefs`
   *  在筛选器清单变化时顺手清掉，手写定义里的野 id 由 sidecar 报 `PANEL_FILTER_UNKNOWN`。
   *  设计见 `docs/REPORT-FILTER-SCOPE-PLAN.md`。 */
  filters?: string[];
}

/** 校验错误的一条：JSON 指针 + 机器可判的 code + 给人看的话 + 可用取值。
 *  单独成类型是因为设计器要把 `path` 拆开回填到具体字段上（见 ReportDesigner），
 *  而 `AppError.params` 只装得下 string|number，塞不下这个结构——所以校验失败一路是**返回值**不是抛错。 */
export interface ReportSaveIssue {
  path: string;
  code: string;
  message: string;
  available?: unknown[];
  allowed?: unknown[];
  hint?: string;
}

export interface ReportSaveResult {
  ok: boolean;
  category?: string;
  message?: string;
  markdown?: string;
  /** REPORT_INVALID 时逐条列出，每条带 JSON 指针 + 可用取值，好让 LLM 一轮改完 */
  errors?: ReportSaveIssue[];
  datasetId?: string;
  /** 盖过真实 datasetId 的最终形态；预览直接读它的 dataSources[].datasetId。
   *  sidecar 不再落盘任何定义（定义只存项目树一份，由 client 在发布时写进去）。 */
  report?: ReportDoc;
}

/** `report-cube` 的三种结论（见 sidecar `report_cube.build_cube`）。**`ok:true` 也可能是
 *  「没有 cube」**，所以调用方必须连 `skipped` 一起看，不能只看 `ok`。
 *
 *  - `ok:true` + `cubes` 有内容：建好了，每份源一格 `data`（base64 的 gzip 字节）
 *  - `ok:true` 但某份源落在 `frozen` 里：那一份没建出来，逐源降级（没有筛选器时才允许）
 *  - `ok:false`             ：拒绝保存（有筛选器却一条源都筛不着，或报表本身有误）
 */
export interface ReportCubeResult {
  ok: boolean;
  category?: string;
  message?: string;
  markdown?: string;
  /** 跳过的原因：`NO_DATA` / `MULTI_SHEET` / `TOO_MANY_ROWS`。**只在旧的单份形状里出现**——
   *  多源时凡没建出来的源都落在 `frozen` 里。 */
  skipped?: string;
  /** 为什么跳过（`skipped` 时给人看的解释） */
  reason?: string;
  /** base64(gzip(cube 字节)) */
  data?: string;
  /** `sha256:<hex>`，算的是**解压后的明文**——写回定义 json 的 `dataHash` 就是它 */
  dataHash?: string;
  rowCount?: number;
  /** gzip 之后的字节数（超限提示里要连着体积一起报） */
  bytes?: number;
  limit?: number;
  /** 超限时把「是哪几列把行数顶上去的」报出来，好让用户去掉一个筛选字段 */
  grain?: string[];
  /** 逐源那一份（键 = `dataSources[].id`）。每一格与上面那组同形。 */
  cubes?: Record<string, ReportCubeResult>;
  /** 没建出来的源 → 理由。**逐源降级**：它的卡片退回预印快照、不随筛选变化。 */
  frozen?: Record<string, string>;
  /** 筛选器 id → 它**实际**筛着了哪几份源。按名自动时这是算出来的，人工限定时是那个集合的子集
   *  （列了一份解析不出该字段的源，它照样不在里头）。 */
  filterScope?: Record<string, string[]>;
  errors?: ReportSaveIssue[];
}

export class OfficeClient {
  constructor(
    private readonly baseUrl: string,
    readonly shareDir: string, // agent 产出 finalize 读 <shareDir>/<runId>/<rel>，公开供编排层用
    private readonly opts?: { revive?: () => Promise<boolean> },
  ) {}

  private async post(req: Record<string, unknown>): Promise<Record<string, unknown>> {
    const data = await this.postRaw(req);
    if (data.ok === false) {
      throw new OfficeServiceError(
        (data.message as string) || tr('err.tool.FAILED', { defaultValue: '处理失败' }),
      );
    }
    return data;
  }

  /** 底层 POST：不因 ok:false 抛错（run-script 脚本失败是业务结果，需把 stderr 带回来）。 */
  private async postRaw(
    req: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<Record<string, unknown>> {
    // 单次请求实现；传输层失败（fetch 抛错 = 请求未达服务端）由外层自愈后重试一次
    const attempt = async (): Promise<Record<string, unknown>> => {
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      if (signal?.aborted) controller.abort();
      else signal?.addEventListener('abort', onAbort, { once: true });
      const httpTimeoutMs = timeoutMs ?? HTTP_TIMEOUT_MS;
      const timer = setTimeout(() => controller.abort(), httpTimeoutMs);
      try {
        const res = await fetch(`${this.baseUrl}/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req),
          signal: controller.signal,
          // 把超时传给 Rust：sidecar 的 real-exec/run-script 有自己的超时（如 120s），
          // 客户端必须比它久，否则两边赛跑 → 客户端先 120s 超时 → 误报「连接失败」，而非 sidecar 的真实超时原因
          timeoutMs: httpTimeoutMs,
        });
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok) {
          throw new OfficeServiceError(
            (data.message as string) || `HTTP ${res.status}`,
          );
        }
        return data;
      } catch (err) {
        if (signal?.aborted) throw new OfficeServiceError(tr('err.tool.CANCELLED', { defaultValue: '已取消' }));
        if (err instanceof OfficeServiceError) throw err;
        // 网络/连接层错误原样上抛（外层判定是否自愈重试），不在此包成业务错误
        throw err;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    };

    let thrown: unknown;
    try {
      return await attempt();
    } catch (err) {
      thrown = err;
      // 仅传输层失败（sidecar 崩/重启中，请求未达服务端 → 重试不重复副作用）触发自愈 + 单次重试；
      // abort/业务失败/HTTP 已响应错误一律不重试直接上抛
      if (thrown instanceof OfficeServiceError || signal?.aborted || !this.opts?.revive) {
        throw thrown;
      }
      const revived = await this.opts.revive().catch(() => false);
      if (revived) {
        try {
          return await attempt();
        } catch (retryErr) {
          // ⚠️ 重试那趟**已经到过服务端**了：它抛的是**业务**错误（「这份演示文稿里没有批注」），
          //    别再套成「连不上」——侧车冷启动后的第一次运行全会走这条路，套错了就是
          //    「没有批注」被说成「处理没能开始，重开一下客户端再试」（真机抓到过）。
          if (retryErr instanceof OfficeServiceError) throw retryErr;
          thrown = retryErr;
        }
      }
    }
    throw new OfficeServiceError(
      `${tr('err.tool.UNAVAILABLE', { defaultValue: '处理没能开始，重开一下客户端再试' })}：${
        thrown instanceof Error ? thrown.message : String(thrown)
      }`,
    );
  }


  /** **文件操作**（工具箱那条路，侧车 `fileops-*`）：入参与产出都是**绝对路径**，
   *  字节不进 JSON（一份 200MB 的 PDF 走 base64 会变 266MB）。
   *  `root` 给了就强制每个 in/out 都在其内——服务端不猜数据根在哪，由调用方声明。 */
  async fileops<T = unknown>(op: string, args: Record<string, unknown>, root?: string): Promise<T> {
    const data = (await this.post({ cmd: `fileops-${op}`, root: root ?? '', args })) as { result?: T };
    return data.result as T;
  }

  /** 在**会话工作区**里跑一段 Python（AI Agent 的执行口）。
   *  `root` 是允许的根，`cwd` 缺省 = root；两者都必须在 root 内。 */
  async runPython(input: {
    code: string
    root: string
    cwd?: string
    timeoutSec?: number
  }): Promise<{ ok: boolean; code?: number | null; stdout?: string; stderr?: string; message?: string }> {
    return (await this.postRaw({
      cmd: 'run-python',
      code: input.code,
      root: input.root,
      cwd: input.cwd ?? input.root,
      timeoutSec: input.timeoutSec ?? 120,
    })) as { ok: boolean; code?: number | null; stdout?: string; stderr?: string; message?: string };
  }

  /** 检测本机装了哪些 Office 应用（registry 探测，不启动应用）。
   *  ⚠️ 六个键各自独立：**不能把 WPS 压成一个布尔**——真机上就有只装表格不装文字/演示的。 */
  async detectOffice(): Promise<OfficeEngines> {
    const data = (await this.post({ cmd: 'detect-office' })) as { ok: boolean; engines?: Partial<OfficeEngines> };
    const e = data.engines ?? {};
    return {
      excel: e.excel === true,
      word: e.word === true,
      ppt: e.ppt === true,
      wps: e.wps === true,
      wps_word: e.wps_word === true,
      wps_ppt: e.wps_ppt === true,
    };
  }

  /** 引擎是否仍在运行——伴生窗轮询，应用关闭则自动关小窗。
   *  `wps` 名下有三个应用（表格/文字/演示），sidecar 那边**任一活着即算活着**。 */
  async engineAlive(engine: OfficeEngine): Promise<boolean> {
    const res = (await this.postRaw({ cmd: 'engine-alive', engine })) as { ok?: boolean; alive?: boolean };
    return res.alive === true;
  }

  /** 用本机 Office/WPS 通过 COM 打开本地文件（传绝对路径，sidecar 与客户端同机，无需 base64） */
  async realOpen(path: string, app: OfficeEngine): Promise<void> {
    await this.post({ cmd: 'real-open', engine: app, path });
  }
  /** 在已打开的文件上实时执行 AI 脚本（worker 线程内注入 app + 该族的目标对象；
   *  postRaw 不因 ok:false 抛错）。变量名按族：sheet→`wb`/`ws`、doc→`doc`、deck→`prs`/`slide`。 */
  async realExec(input: {
    engine: OfficeEngine
    path: string
    code: string
    timeoutSec?: number
    signal?: AbortSignal
  }): Promise<RealExecResult> {
    const sec = input.timeoutSec ?? 120;
    const data = await this.postRaw(
      { cmd: 'real-exec', engine: input.engine, path: input.path, code: input.code, timeoutSec: sec },
      input.signal,
      (sec + 30) * 1000,
    );
    return data as unknown as RealExecResult;
  }

  /** 读**当前打开着的**那份文件（喂 LLM）：表格→结构+前 N 行；文档→段落+表格样本；演示→逐页文字。
   *  走 COM（sidecar `office_com`）——未保存的改动也在里面，而那正是伴随窗的前提。 */
  async snapshot(engine: OfficeEngine, path: string, maxRows = 10): Promise<OpenFileSnapshot> {
    const res = await this.post({ cmd: 'snapshot', engine, path, maxRows });
    const snap = res.snapshot as OpenFileSnapshot | undefined;
    // 表格族老口径：拿不到就给空数组（调用方按数组处理）；文档/演示拿不到由调用方判 undefined
    return snap ?? [];
  }

  /** xlsx 字节 → xlsm 字节（保留内容 + 注入空/指定 VBA 工程；VBA 安全扫描不过会拒绝） */
  async convertToXlsm(input: {
    name: string
    dataB64: string
    vbaModules?: Record<string, string>
    thisWorkbook?: string
    codePage?: number
  }): Promise<{ xlsmName: string; dataB64: string }> {
    const res = await this.post({
      cmd: 'to-xlsm',
      name: input.name,
      data: input.dataB64,
      vbaModules: input.vbaModules,
      thisWorkbook: input.thisWorkbook,
      codePage: input.codePage ?? 936,
    });
    return { xlsmName: res.xlsmName as string, dataB64: res.data as string };
  }

  /** xlsx/csv/tsv → csv/tsv/xlsx 字节（目录树右键「转为 csv/tsv/xlsx」；不含 xlsm） */
  async convertTo(input: {
    name: string
    dataB64: string
    dst: string
  }): Promise<{ name: string; dataB64: string }> {
    const res = await this.post({
      cmd: 'convert',
      name: input.name,
      data: input.dataB64,
      dst: input.dst,
    });
    return { name: res.name as string, dataB64: res.data as string };
  }

  /** **带 X → 旧版二进制**（`.docx→.doc`、`.xlsx→.xls`、`.pptx→.ppt`）。
   *
   *  ⚠️ 这条走的是**本机装的 Office/WPS 的 COM**，不是随包引擎——随包那套的转换矩阵
   *  **不允许输出旧格式**（`docx → doc` 会被引擎直接拒）。没装 Office/WPS 时它会给一句人话。
   *  慢得多（PowerShell + COM 冷启动，约 5~10 秒），所以只在用户明确点「转为 doc/xls/ppt」时才走。 */
  async convertToLegacy(input: {
    name: string
    dataB64: string
    dst: 'doc' | 'xls' | 'ppt'
  }): Promise<{ name: string; dataB64: string }> {
    const res = await this.post({
      cmd: 'x-to-legacy',
      name: input.name,
      data: input.dataB64,
      dst: input.dst,
    });
    return { name: res.name as string, dataB64: res.data as string };
  }

  /** **`.doc/.xls/.ppt` → 带 X 的格式**（随包 LibreOffice 引擎，同族：doc→docx、xls→xlsx、ppt→pptx）。
   *
   *  三处共用同一转换：预览（看不了二进制格式）、目录树「转为 …」、分享（分享前自动转，
   *  否则接收方那台机器只有 OOXML 渲染器、打开就是空白）。
   *  引擎在随包 dsh 运行时里（184MB），侧车按 Rust 递进来的路径调用；没装运行时会明确报错。 */
  /** **i 族画布 → .docx**（绝对定位那一族，见 office_service/canvas_docx.py）。
   *
   *  入参是一份**导出计划 JSON**（由 lib/i-canvas-docx.ts 的 planOf 生成：
   *  纸与边距是毫米、元素坐标是像素 @96dpi）—— 两边各管一段，这头不懂 OOXML。
   *  **纸型跟着设计走**：计划的 paper 就是画布上那张纸。 */
  /** **i 族画布 → 字节**（三个出口同形：给计划 JSON、拿回字节）。
   *  词表与取舍见 `canvas_docx.py` / `canvas_xlsx.py` 各自的文件头。 */

  async canvasToDocx(input: { name: string; plan: unknown }): Promise<{ name: string; dataB64: string }> {
    const res = await this.post({ cmd: 'canvas-docx', name: input.name, plan: input.plan })
    return { name: res.name as string, dataB64: res.data as string }
  }

  async canvasToXlsx(input: { name: string; plan: unknown }): Promise<{ name: string; dataB64: string }> {
    const r = await this.post({ cmd: 'canvas-xlsx', name: input.name, plan: input.plan });
    return { name: String(r.name), dataB64: String(r.data) };
  }

  async convertLegacyTo(input: {
    name: string
    dataB64: string
    dst: 'docx' | 'xlsx' | 'pptx'
  }): Promise<{ name: string; dataB64: string }> {
    const res = await this.post({
      cmd: 'legacy-to-x',
      name: input.name,
      data: input.dataB64,
      dst: input.dst,
    });
    return { name: res.name as string, dataB64: res.data as string };
  }

  /* ── 数据集 / 报表那几条：随三族在 2026-10-01 删掉，2026-10-09 恢复编辑器时搬回
   *   （源：8e1028a^ 的 office-client.ts；doc/deck 那几条**没搬**）。
   *   它们只是把 cmd 发给 sidecar，逻辑一个字没改。 ── */

  async datasetImport(input: {
    projectId: string;
    sourcePath: string;
    signal?: AbortSignal;
  }): Promise<DatasetImportResult> {
    const sec = CLIENT_CONFIG.DATASET_IMPORT_TIMEOUT_SEC;
    const data = await this.postRaw(
      { cmd: 'dataset-import', projectId: input.projectId, sourcePath: input.sourcePath },
      input.signal,
      (sec + 60) * 1000,
    );
    return data as unknown as DatasetImportResult;
  }

  /** 库里的表 → profile.json（字段/类型/空值率/统计/Top 值/样例/质量问题）。 */

  async datasetProfile(input: {
    projectId: string;
    datasetId: string;
    sheet?: string;
    signal?: AbortSignal;
  }): Promise<DatasetProfileResult> {
    const sec = CLIENT_CONFIG.DATASET_IMPORT_TIMEOUT_SEC;
    const data = await this.postRaw(
      {
        cmd: 'dataset-profile',
        projectId: input.projectId,
        datasetId: input.datasetId,
        ...(input.sheet ? { sheet: input.sheet } : {}),
      },
      input.signal,
      (sec + 60) * 1000,
    );
    return data as unknown as DatasetProfileResult;
  }

  /** 删掉一个数据集目录（幂等：不存在也算成功）。给 datasetId 或 sourcePath 皆可——
   *  后者供「删源文件」的钩子用，免得客户端复刻 sidecar 里的路径哈希算法。 */

  async datasetDrop(input: {
    projectId: string;
    datasetId?: string;
    sourcePath?: string;
    signal?: AbortSignal;
  }): Promise<{ ok: boolean; category?: string; message?: string; removed?: boolean }> {
    const data = await this.postRaw(
      {
        cmd: 'dataset-drop',
        projectId: input.projectId,
        ...(input.datasetId ? { datasetId: input.datasetId } : {}),
        ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
      },
      input.signal,
    );
    return data as unknown as { ok: boolean; category?: string; message?: string; removed?: boolean };
  }

  /** 处置重导留下的上一代数据（datasets.py 的 prev/）。`restore` = 刷新被取消，还原回去；
   *  `discard` = 刷新已成功落盘，丢掉旧的一代。没有上一代时是 no-op（首次导入本就没有可还原的）。 */

  async datasetPrev(input: {
    projectId: string;
    datasetId: string;
    action: 'restore' | 'discard';
    signal?: AbortSignal;
  }): Promise<{ ok: boolean; category?: string; message?: string; restored?: boolean; discarded?: boolean }> {
    const data = await this.postRaw(
      { cmd: 'dataset-prev', projectId: input.projectId, datasetId: input.datasetId, action: input.action },
      input.signal,
    );
    return data as unknown as { ok: boolean; category?: string; message?: string; restored?: boolean; discarded?: boolean };
  }

  /** 画像 → 语义层（metadata.json）。确定性推导，不经过 LLM，也不花一轮对话。 */

  async datasetModel(input: {
    projectId: string;
    datasetId: string;
    signal?: AbortSignal;
  }): Promise<DatasetModelResult> {
    const sec = CLIENT_CONFIG.DATASET_IMPORT_TIMEOUT_SEC;
    const data = await this.postRaw(
      { cmd: 'dataset-model', projectId: input.projectId, datasetId: input.datasetId },
      input.signal,
      (sec + 60) * 1000,
    );
    return data as unknown as DatasetModelResult;
  }

  /** 喂给 LLM 的数据集清单。不给 sheet → 所有 sheet 的紧凑概览；给了 → 该 sheet 的全量画像。
   *  给 sourcePath 也行：工具层只拿得到文件，拿不到内部 datasetId。
   *
   *  给 `join` = 「这份源是一条关联链」：回的是**关联之后**的清单（右表的列以 `<右表名>·<列名>`
   *  出现，第 2 条起带进来的列也各带自己那张表的前缀），并多一个 `leftRowCount`（**链之前**
   *  主表自己的行数）——设计器要显示「主表 N 行 → 关联后 M 行」，关联配到一半的那次预览也用它。
   *  带 `join` 时 `sheet` **必给**（关联得先说清主表是哪一张），否则 sidecar 回 `ARG_INVALID`。
   *
   *  `sampleRows` 只影响回包里样例行的**条数**：不说就是喂模型那一档（`PROMPT_SAMPLE_ROWS`），
   *  数据源预览弹窗点名要 100 行印成一张数据表（上限是画像里存的那份，见 sidecar `_sample_rows`）。 */

  async datasetInspect(input: {
    projectId: string;
    datasetId?: string;
    sourcePath?: string;
    sheet?: string;
    join?: ReportSourceJoin[];
    sampleRows?: number;
    signal?: AbortSignal;
  }): Promise<DatasetInspectResult> {
    const sec = CLIENT_CONFIG.DATASET_IMPORT_TIMEOUT_SEC;
    const data = await this.postRaw(
      {
        cmd: 'dataset-inspect',
        projectId: input.projectId,
        ...(input.datasetId ? { datasetId: input.datasetId } : {}),
        ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
        ...(input.sheet ? { sheet: input.sheet } : {}),
        ...(input.join ? { join: input.join } : {}),
        ...(input.sampleRows ? { sampleRows: input.sampleRows } : {}),
      },
      input.signal,
      (sec + 60) * 1000,
    );
    return data as unknown as DatasetInspectResult;
  }

  /** 执行 Query DSL。查不动/查得不对都回 HTTP 200，`ok:false` 在体内（与其余命令一致）。
   *
   *  给 `join` = 这份源是一条关联链（设计器里卡片那次预览取数走的就是这里）：sidecar 先逐步造出
   *  临时视图再 `plan`。**主表取 `query.sheet`，没写就按 `resolve_sheet` 那条规则取**
   *  （第一张有数据的表）——所以这里不必为了关联而被逼着写 `sheet`。 */

  async datasetQuery(input: {
    projectId: string;
    datasetId?: string;
    sourcePath?: string;
    query: DatasetQuerySpec;
    join?: ReportSourceJoin[];
    signal?: AbortSignal;
  }): Promise<DatasetQueryResult> {
    const sec = CLIENT_CONFIG.DATASET_IMPORT_TIMEOUT_SEC;
    const data = await this.postRaw(
      {
        cmd: 'dataset-query',
        projectId: input.projectId,
        ...(input.datasetId ? { datasetId: input.datasetId } : {}),
        ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
        query: input.query,
        ...(input.join ? { join: input.join } : {}),
      },
      input.signal,
      (sec + 60) * 1000,
    );
    return data as unknown as DatasetQueryResult;
  }

  /** 校验 Report JSON。校验在 sidecar——那里有语义模型，且 Query DSL 的校验器只有一份，
   *  在 TS 里再实现一遍必然漂移。LLM 猜不到的内部 datasetId 也由 sidecar 盖上（D4）。
   *
   *  **不落盘**：定义只存项目树一份（`projects-files/`），落树是调用方的事——见
   *  `agent-runner.publishReportArtifacts`。所以这里不传 runId、也不回路径。 */

  async reportSave(input: {
    projectId: string;
    datasetId?: string;
    sourcePath?: string;
    /** 逐源句柄 `[{sourceId, datasetId}]`（`report-sources.sourceRefsOf`）。**多源报表非给不可**：
     *  只给顶层那个 `datasetId` 的话，sidecar 会把它当成「整份报表只有一份源」，于是每份源都按
     *  第一份的数据集去校验与盖章。老 sidecar 不认这个键，顶层句柄**照旧一起传**。 */
    sources?: { sourceId: string; datasetId: string }[];
    report: unknown;
    signal?: AbortSignal;
  }): Promise<ReportSaveResult> {
    const sec = CLIENT_CONFIG.DATASET_IMPORT_TIMEOUT_SEC;
    const data = await this.postRaw(
      {
        cmd: 'report-save',
        projectId: input.projectId,
        ...(input.datasetId ? { datasetId: input.datasetId } : {}),
        ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
        ...(input.sources?.length ? { sources: input.sources } : {}),
        report: input.report,
      },
      input.signal,
      (sec + 60) * 1000,
    );
    return data as unknown as ReportSaveResult;
  }

  /** 校验 Doc JSON（文档 / 演示那一族）。与 `reportSave` 是**两条命令、两套校验器**
   *  （`doc_schema.py` 认的是那五种块，`report_schema.py` 认的是卡片），不是同一条路换参数
   *  ——那份校验器里一个 `if family` 都没有，两族的白名单本来就不同。
   *
   *  **没有数据源要解析**，所以这里不收 `datasetId` / `sources`：文档这一期不取数（§4.6），
   *  一次校验就够了。**同样不落盘**：定义只存项目树一份，落树是调用方的事
   *  （见 `agent-runner.publishReportArtifacts`）。 */

  async reportCube(input: {
    projectId: string;
    /** 老的**单份**形状：只给一份源。多源一律走 `sources`。 */
    datasetId?: string;
    sourcePath?: string;
    /** 每份源各指各的数据集（`datasetId` 或 `sourcePath`），`sheet` 一并收窄。 */
    sources?: { sourceId: string; datasetId?: string; sourcePath?: string; sheet?: string }[];
    report: unknown;
    signal?: AbortSignal;
  }): Promise<ReportCubeResult> {
    const sec = CLIENT_CONFIG.DATASET_IMPORT_TIMEOUT_SEC;
    const data = await this.postRaw(
      {
        cmd: 'report-cube',
        projectId: input.projectId,
        ...(input.datasetId ? { datasetId: input.datasetId } : {}),
        ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
        ...(input.sources ? { sources: input.sources } : {}),
        report: input.report,
      },
      input.signal,
      (sec + 60) * 1000,
    );
    return data as unknown as ReportCubeResult;
  }

  /** DOCX 计划（`doc-docx.ts` 出的纯 JSON）→ docx 字节（base64）。
   *
   *  版面全在客户端算完（纸面与页边距是 mm、字号与线宽是 pt、颜色是十六进制串），
   *  这一侧只递不做——它不认识 `DocDoc`、不认识主题表、不认识字号档位。**与下面
   *  `deckPptx` 同一个切法**：那两个产物都是可编辑的原生元件，几何/颜色/字号几张表本来就
   *  全在 TS 里，镜像到 Python 就是当初删掉 `report_render.py` 的那个理由。
   *
   *  **单位那条「相反」的结论已经不对了**（2026-09-29 第 5 期）：一句
   *  「幻灯片整页缩放过、不能拿 0.75 乘」说的是**报表那一版 PPTX**（整页等比缩放着塞进
   *  16:9，字号要跟着那把尺走），它随 A 块退役了。Word 与演示的画幅**都是 1:1 的介质**，
   *  两边 `px × 0.75 = pt` 都成立。`doc-docx.ts` 模块头那段对照还留着旧话，与另外几处散文
   *  一起记在清账项里（`docs/DECK-PPTX-PLAN.md` §5）。 */

}

