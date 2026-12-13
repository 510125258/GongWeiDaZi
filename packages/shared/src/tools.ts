/**
 * 工具箱的**数据层**：227 支工具的元数据 + 分组 + 选项表。
 *
 * ⚠️ **两端共用，一处定义**（2026-10-04 从 `apps/client/src/pages/tools/catalog.tsx` 搬来）：
 *   - **客户端**拿它渲染卡片、拼侧车参数并执行（图标、`defOf`/`buildArgs` 留在那边——
 *     那些依赖客户端的 i18n 与引擎）；
 *   - **官网**拿它生成 227 个 SEO 落地页（每支一页，见 `docs/WEBSITE-SEO-PLAN.md`）。
 *
 * 搬家的理由：原来官网有一份**手写的 26 条**目录，与这里靠人肉对齐，已经出过事
 * （深链按卡片 id 找卡，官网写成命令名 → 点了没反应）。全铺 227 支之前必须先合成一处。
 *
 * 工具表是**数据**：加一支工具 = 这里加一行 + 补两个 i18n 键（`tools.tool.<id>.name`/`.desc`），
 * 不必动渲染逻辑；官网那边自动跟着多一页。
 */

export type ToolGroup = 'pdf' | 'image' | 'sheet' | 'word' | 'ppt' | 'gen'
export type ArgMode = 'path' | 'paths'

export interface OptSpec {
  kind: 'number' | 'text' | 'textarea' | 'select' | 'switch'
  key: string
  def: string | number | boolean
  /** 默认值是**给人看的词**时（水印文字/改名前缀/示例数据…）挂一个语言包键：屏上按当前语言显示，
   *  引擎那头也拿到同一个词（见 `defOf`）。不给就跟 `def` 一样是固定值。 */
  defKey?: string
  options?: string[]
  min?: number
  max?: number
  /** 值要以数字进参数（侧车那边认 int/float） */
  numeric?: boolean
}

export interface ToolMeta {
  id: string
  group: ToolGroup
  /** 选几个文件：false = 单选（`args.path`），true = 多选（`args.paths`、或按 `firstPath` 只用第一个） */
  multi: boolean
  /** 多选时，参数是 `paths`（数组）还是只用第一个（如「拆分」一次只拆一份） */
  args: ArgMode
  exts: string[]
  /** 单个文件进参数时用的键名（缺省 `path`）——引擎的形参名不叫 path 的那几支在这里点明 */
  pathKey?: string
  /** 侧车那边真正要跑的命令（缺省 = 卡片 id）——多张卡共用同一支引擎 op 时用它指过去 */
  op?: string
  /** **多份怎么处理**（只对 `multi: true` 的卡有意义；不给按「合成一份」算）：
   *  `merge` 按顺序合成一份 · `each` 每份各处理一遍 · `pair` 两份配一对 · `scan` 多份一起看出一份结果。
   *  ⚠️ 别拿 `multi` 一位推——「批量重命名」也是多选，但它一份都不合并（真机上那句提示就是错的）。 */
  multiMode?: 'merge' | 'each' | 'pair' | 'scan'
  /** 组内二级分组（转换 / 提取 / 清洗…）。**顺序按它在 `TOOLS` 里第一次出现的次序**，
   *  所以二级分组不存在单独的注册表——加卡片时按想要的顺序排就行。 */
  sub?: string
  /** **不需要输入文件**（二维码 / 密码 / 造数据这类生成器）：不选文件也能跑，
   *  产出落进 `out_dir`（选了项目就是项目目录，否则是数据根下的「工具箱产出」）。 */
  noInput?: boolean
  opts?: OptSpec[]
}

export const PDF_EXT = ['pdf']
export const IMG_EXT = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff']
/** 三个家族各自能吃进来的后缀（含旧格式——引擎走随包 LibreOffice，读得了） */
const DOC_EXT = ['docx', 'doc']
const BOOK_EXT = ['xlsx', 'xlsm', 'xls']
const DECK_EXT = ['pptx', 'ppt']

/** 三支「转图片」共用同一份选项（一处定义，三处引用——别各写一遍，改一处漏两处）。 */
const TO_IMAGES_OPTS: OptSpec[] = [
  { kind: 'select', key: 'fmt', def: 'png', options: ['png', 'jpg', 'webp'] },
  { kind: 'number', key: 'dpi', def: 150, min: 30, max: 600, numeric: true },
]

/** 表格那一族反复出现的几个选项——共用一份，省得每张卡各写一遍写歪。 */
export const SHEET_OPT: OptSpec = { kind: 'text', key: 'sheet', def: '' }
export const COL_OPT: OptSpec = { kind: 'text', key: 'column', def: '' }
export const COLS_OPT: OptSpec = { kind: 'text', key: 'columns', def: '' }
export const PAPER_OPT: OptSpec = { kind: 'select', key: 'paper', def: 'a4', options: ['a4', 'a3', 'a5', 'letter', 'legal'] }
export const ORIENT_OPT: OptSpec = { kind: 'select', key: 'orientation', def: 'portrait', options: ['portrait', 'landscape'] }

/** 表格源文件的后缀（导出族能吃 csv/tsv，清洗族只吃工作簿） */
const TABLE_SRC = ['xlsx', 'xlsm', 'csv', 'tsv']
const XLS_SRC = ['xlsx', 'xlsm']

export const TOOLS: ToolMeta[] = [
  { id: 'pdf-info', group: 'pdf', sub: 'base', multi: false, args: 'path', exts: PDF_EXT },
  { id: 'pdf-merge', group: 'pdf', sub: 'base', multi: true, args: 'paths', exts: PDF_EXT },
  {
    id: 'pdf-split', group: 'pdf', sub: 'base', multi: false, args: 'path', exts: PDF_EXT,
    opts: [
      { kind: 'select', key: 'mode', def: 'every', options: ['every', 'parts', 'ranges', 'max_mb'] },
      { kind: 'text', key: 'value', def: '1' },
    ],
  },
  {
    id: 'pdf-to-images', group: 'pdf', sub: 'base', multi: false, args: 'path', exts: PDF_EXT,
    opts: [
      { kind: 'select', key: 'fmt', def: 'png', options: ['png', 'jpg', 'webp'] },
      { kind: 'number', key: 'dpi', def: 150, min: 30, max: 600, numeric: true },
    ],
  },
  {
    // 一页一张幻灯片，内容就是原页的图；幻灯片尺寸跟着 PDF 页面走（原样比例，不硬塞 16:9）
    id: 'pdf-to-pptx', group: 'pdf', sub: 'base',
    multi: false, args: 'path', exts: PDF_EXT,
    opts: [
      { kind: 'text', key: 'pages', def: '' },
      { kind: 'number', key: 'dpi', def: 150, min: 30, max: 600, numeric: true },
    ],
  },
  {
    id: 'url-to-pdf', group: 'pdf', sub: 'base', multi: false, args: 'path', noInput: true, exts: [],
    opts: [
      { kind: 'text', key: 'url', def: 'https://' },
      { kind: 'number', key: 'wait_ms', def: 8000, min: 1000, max: 60000, numeric: true },
    ],
  },
  { id: 'images-to-pdf', group: 'pdf', sub: 'base', multi: true, args: 'paths', exts: IMG_EXT },
  { id: 'pdf-compress', group: 'pdf', sub: 'base', multi: false, args: 'path', exts: PDF_EXT },
  {
    id: 'pdf-encrypt', group: 'pdf', sub: 'base', multi: false, args: 'path', exts: PDF_EXT,
    opts: [{ kind: 'text', key: 'user_password', def: '' }],
  },
  { id: 'pdf-decrypt', group: 'pdf', sub: 'base', multi: false, args: 'path', exts: PDF_EXT,
    opts: [{ kind: 'text', key: 'password', def: '' }] },
  {
    id: 'image-convert', group: 'image', sub: 'base', multi: true, args: 'paths', multiMode: 'each', exts: IMG_EXT,
    opts: [{ kind: 'select', key: 'fmt', def: 'png', options: ['png', 'jpg', 'webp', 'bmp', 'tiff'] }],
  },
  {
    id: 'image-resize', group: 'image', sub: 'base', multi: true, args: 'paths', multiMode: 'each', exts: IMG_EXT,
    opts: [
      { kind: 'select', key: 'by', def: 'percent', options: ['percent', 'width', 'height'] },
      { kind: 'number', key: 'value', def: 50, min: 1, numeric: true },
    ],
  },
  {
    id: 'image-compress', group: 'image', sub: 'base', multi: true, args: 'paths', multiMode: 'each', exts: IMG_EXT,
    opts: [
      { kind: 'number', key: 'quality', def: 85, min: 1, max: 100, numeric: true },
      { kind: 'number', key: 'max_side', def: 0, min: 0, numeric: true },
    ],
  },
  { id: 'image-grayscale', group: 'image', sub: 'base', multi: true, args: 'paths', multiMode: 'each', exts: IMG_EXT },
  {
    id: 'image-concat', group: 'image', sub: 'base', multi: true, args: 'paths', exts: IMG_EXT,
    opts: [
      { kind: 'select', key: 'axis', def: 'vertical', options: ['vertical', 'horizontal'] },
      { kind: 'number', key: 'gap', def: 0, min: 0, numeric: true },
    ],
  },
  {
    id: 'image-grid', group: 'image', sub: 'base', multi: true, args: 'paths', exts: IMG_EXT,
    opts: [
      { kind: 'number', key: 'cols', def: 0, min: 0, numeric: true },
      { kind: 'number', key: 'gap', def: 0, min: 0, numeric: true },
    ],
  },
  {
    id: 'image-slice', group: 'image', sub: 'base', multi: false, args: 'path', exts: IMG_EXT,
    opts: [
      { kind: 'select', key: 'mode', def: 'every_px', options: ['every_px', 'parts'] },
      { kind: 'number', key: 'value', def: 800, min: 1, numeric: true },
    ],
  },
  {
    id: 'image-grid-split', group: 'image', sub: 'base', multi: false, args: 'path', exts: IMG_EXT,
    opts: [
      { kind: 'number', key: 'rows', def: 3, min: 1, numeric: true },
      { kind: 'number', key: 'cols', def: 3, min: 1, numeric: true },
    ],
  },
  {
    id: 'image-crop', group: 'image', sub: 'base', multi: false, args: 'path', exts: IMG_EXT,
    opts: [
      { kind: 'select', key: 'mode', def: 'aspect', options: ['aspect', 'size'] },
      { kind: 'text', key: 'value', def: '1:1' },
    ],
  },
  { id: 'image-trim', group: 'image', sub: 'base', multi: false, args: 'path', exts: IMG_EXT },
  {
    id: 'image-ocr', group: 'image', sub: 'base', multi: false, args: 'path', exts: IMG_EXT,
    // 引擎与「扫描件转 Word」同一套（随包 RapidOCR，中英）；原来那个 `lang` 是给
    // Windows 自带引擎挑语言包用的，换了引擎就没有意义了，去掉。
  },
  { id: 'merge-workbook', group: 'sheet', sub: 'base', multi: true, args: 'paths', exts: ['xlsx', 'xlsm'] },
  { id: 'split-sheet', group: 'sheet', sub: 'base', multi: false, args: 'path', exts: ['xlsx', 'xlsm'],
    opts: [
      { kind: 'select', key: 'by', def: 'column', options: ['column', 'rows'] },
      { kind: 'text', key: 'column', def: '' },
      { kind: 'number', key: 'every', def: 1000, min: 1, numeric: true },
      { kind: 'switch', key: 'sheets', def: false },
    ],
  },
  {
    id: 'merge-lookup', group: 'sheet', sub: 'base', multi: true, args: 'paths', multiMode: 'pair', exts: ['xlsx', 'xlsm'],
    opts: [{ kind: 'text', key: 'on', def: '' }],
  },
  { id: 'docx-merge', group: 'word', sub: 'base', multi: true, args: 'paths', exts: DOC_EXT },
  { id: 'docx-split-by-page', group: 'word', sub: 'base', multi: false, args: 'path', exts: DOC_EXT },
  { id: 'pptx-merge', group: 'ppt', sub: 'base', multi: true, args: 'paths', exts: DECK_EXT },
  {
    id: 'pptx-split', group: 'ppt', sub: 'base', multi: false, args: 'path', exts: DECK_EXT,
    opts: [
      { kind: 'select', key: 'mode', def: 'every', options: ['every', 'parts', 'pages'] },
      { kind: 'text', key: 'value', def: '1' },
    ],
  },
  { id: 'word-to-pdf', group: 'word', sub: 'out', multi: false, args: 'path', op: 'office-to-pdf', exts: DOC_EXT },
  { id: 'word-to-images', group: 'word', sub: 'out', multi: false, args: 'path', op: 'office-to-images', exts: DOC_EXT, opts: TO_IMAGES_OPTS },
  { id: 'excel-to-pdf', group: 'sheet', sub: 'conv', multi: false, args: 'path', op: 'office-to-pdf', exts: BOOK_EXT },
  { id: 'excel-to-images', group: 'sheet', sub: 'conv', multi: false, args: 'path', op: 'office-to-images', exts: BOOK_EXT, opts: TO_IMAGES_OPTS },
  { id: 'ppt-to-pdf', group: 'ppt', sub: 'out', multi: false, args: 'path', op: 'office-to-pdf', exts: DECK_EXT },
  { id: 'ppt-to-images', group: 'ppt', sub: 'out', multi: false, args: 'path', op: 'office-to-images', exts: DECK_EXT, opts: TO_IMAGES_OPTS },
  {
    id: 'pdf-transform', group: 'pdf', sub: 'page', multi: false, args: 'path', exts: PDF_EXT,
    // 删 → 排 → 转 的次序由引擎定死；三项都空着引擎会报（不会静默产出原件副本）
    opts: [
      { kind: 'text', key: 'delete', def: '' },
      { kind: 'text', key: 'reorder', def: '' },
      { kind: 'text', key: 'rotate_pages', def: '' },
      { kind: 'select', key: 'rotate_angle', def: '90', options: ['90', '180', '270'] },
    ],
  },
  {
    id: 'pdf-pages-per-sheet', group: 'pdf', sub: 'page', multi: false, args: 'path', exts: PDF_EXT,
    opts: [
      { kind: 'select', key: 'per', def: '2', options: ['2', '4', '6', '9', '16'] },
      PAPER_OPT, ORIENT_OPT,
      { kind: 'switch', key: 'border', def: false },
    ],
  },
  {
    id: 'pdf-halve-pages', group: 'pdf', sub: 'page', multi: false, args: 'path', exts: PDF_EXT,
    opts: [{ kind: 'select', key: 'axis', def: 'vertical', options: ['vertical', 'horizontal'] }],
  },
  {
    id: 'pdf-assemble', group: 'pdf', sub: 'page', multi: true, args: 'paths', exts: PDF_EXT,
    opts: [{ kind: 'select', key: 'how', def: 'interleave', options: ['interleave', 'reverse', 'booklet'] }],
  },
  {
    id: 'pdf-crop', group: 'pdf', sub: 'page', multi: false, args: 'path', exts: PDF_EXT,
    opts: [
      { kind: 'number', key: 'margin', def: 0, min: 0, numeric: true },
      { kind: 'text', key: 'box', def: '' },
    ],
  },
  { id: 'pdf-resize-page', group: 'pdf', sub: 'page', multi: false, args: 'path', exts: PDF_EXT, opts: [PAPER_OPT, ORIENT_OPT] },
  {
    id: 'pdf-bookmark', group: 'pdf', sub: 'page', multi: false, args: 'path', exts: PDF_EXT,
    opts: [{ kind: 'textarea', key: 'entries', defKey: 'tools.def.bookmarks', def: '第一章:1\n第二章:3' }],
  },
  {
    id: 'pdf-watermark', group: 'pdf', sub: 'edit', multi: false, args: 'path', exts: PDF_EXT,
    opts: [
      { kind: 'text', key: 'text', def: '内部资料', defKey: 'tools.def.watermark' },
      { kind: 'number', key: 'opacity', def: 15, min: 1, max: 100, numeric: true },
      { kind: 'number', key: 'angle', def: 45, numeric: true },
      { kind: 'number', key: 'size', def: 48, min: 8, max: 200, numeric: true },
    ],
  },
  {
    id: 'pdf-page-numbers', group: 'pdf', sub: 'edit', multi: false, args: 'path', exts: PDF_EXT,
    opts: [
      { kind: 'select', key: 'pos', def: 'bottom-center', options: ['bottom-center', 'bottom-right', 'bottom-left', 'top-center', 'top-right', 'top-left'] },
      { kind: 'select', key: 'style', def: 'n', options: ['n', 'n/N', '- n -'] },
      { kind: 'number', key: 'start', def: 1, min: 1, numeric: true },
      { kind: 'number', key: 'size', def: 10, min: 6, max: 36, numeric: true },
    ],
  },
  {
    id: 'pdf-overlay', group: 'pdf', sub: 'edit', multi: true, args: 'paths', exts: PDF_EXT,
    opts: [{ kind: 'switch', key: 'under', def: false }],
  },
  {
    id: 'pdf-set-info', group: 'pdf', sub: 'edit', multi: false, args: 'path', exts: PDF_EXT,
    opts: [
      { kind: 'text', key: 'title', def: '' }, { kind: 'text', key: 'author', def: '' },
      { kind: 'text', key: 'subject', def: '' }, { kind: 'text', key: 'keywords', def: '' },
    ],
  },
  { id: 'pdf-flatten', group: 'pdf', sub: 'edit', multi: false, args: 'path', exts: PDF_EXT },
  { id: 'pdf-to-txt', group: 'pdf', sub: 'edit', multi: false, args: 'path', exts: PDF_EXT, opts: [{ kind: 'text', key: 'pages', def: '' }] },
  {
    id: 'pdf-ocr', group: 'pdf', sub: 'edit', multi: false, args: 'path', exts: PDF_EXT,
    // 引擎与「扫描件转 Word」同一套（随包 RapidOCR，中英）；原来的 `lang`（挑 Windows 语言包）去掉了
    opts: [{ kind: 'text', key: 'pages', def: '' }],
  },
  {
    id: 'pdf-rasterize', group: 'pdf', sub: 'optimize', multi: false, args: 'path', exts: PDF_EXT,
    opts: [
      { kind: 'number', key: 'dpi', def: 150, min: 30, max: 600, numeric: true },
      { kind: 'select', key: 'fmt', def: 'png', options: ['png', 'jpg'] },
    ],
  },
  { id: 'pdf-web-optimize', group: 'pdf', sub: 'optimize', multi: false, args: 'path', exts: PDF_EXT },
  { id: 'pdf-repair', group: 'pdf', sub: 'optimize', multi: false, args: 'path', exts: PDF_EXT },
  { id: 'pdf-remove-metadata', group: 'pdf', sub: 'optimize', multi: false, args: 'path', exts: PDF_EXT },
  {
    id: 'pdf-extract-images', group: 'pdf', sub: 'optimize', multi: false, args: 'path', exts: PDF_EXT,
    opts: [{ kind: 'number', key: 'min_side', def: 64, min: 1, numeric: true }],
  },
  {
    id: 'pdf-search', group: 'pdf', sub: 'view', multi: false, args: 'path', exts: PDF_EXT,
    opts: [{ kind: 'text', key: 'text', def: '' }, { kind: 'switch', key: 'ignore_case', def: true }],
  },
  { id: 'pdf-compare', group: 'pdf', sub: 'view', multi: true, args: 'paths', multiMode: 'pair', exts: PDF_EXT },
  {
    id: 'pdf-set-viewer-prefs', group: 'pdf', sub: 'view', multi: false, args: 'path', exts: PDF_EXT,
    opts: [
      { kind: 'select', key: 'layout', def: 'SinglePage', options: ['SinglePage', 'OneColumn', 'TwoColumnLeft', 'TwoColumnRight', 'TwoPageLeft', 'TwoPageRight'] },
      { kind: 'select', key: 'mode', def: 'UseNone', options: ['UseNone', 'UseOutlines', 'UseThumbs', 'FullScreen'] },
    ],
  },
  { id: 'xlsx-to-csv', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-to-tsv', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  {
    id: 'xlsx-to-json', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: TABLE_SRC,
    opts: [SHEET_OPT, { kind: 'select', key: 'mode', def: 'array', options: ['array', 'object'] }],
  },
  { id: 'xlsx-to-jsonl', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-to-html', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-to-text', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-to-markdown', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-column-to-text', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT, COL_OPT] },
  { id: 'csv-to-xlsx', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: ['csv'], opts: [{ kind: 'text', key: 'sheet_name', def: '' }] },
  { id: 'tsv-to-xlsx', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: ['tsv'], opts: [{ kind: 'text', key: 'sheet_name', def: '' }] },
  { id: 'json-to-xlsx', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: ['json'], opts: [{ kind: 'text', key: 'sheet_name', def: '' }] },
  {
    id: 'text-to-xlsx', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: ['txt', 'csv', 'tsv'],
    opts: [{ kind: 'text', key: 'delimiter', def: '' }, { kind: 'text', key: 'sheet_name', def: '' }],
  },
  { id: 'textlist-to-xlsx', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: ['txt'], opts: [{ kind: 'text', key: 'sheet_name', def: '' }] },
  { id: 'xlsx-to-sql', group: 'sheet', sub: 'code', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  {
    id: 'xlsx-to-sql-adv', group: 'sheet', sub: 'code', multi: false, args: 'path', op: 'xlsx-to-sql',
    exts: TABLE_SRC,
    opts: [SHEET_OPT, { kind: 'text', key: 'table', def: '' }, { kind: 'text', key: 'types', def: '' }, { kind: 'number', key: 'batch', def: 0, min: 0, numeric: true }],
  },
  {
    id: 'xlsx-to-xml', group: 'sheet', sub: 'code', multi: false, args: 'path', exts: TABLE_SRC,
    opts: [SHEET_OPT, { kind: 'text', key: 'root_tag', def: 'rows' }, { kind: 'text', key: 'row_tag', def: 'row' }],
  },
  { id: 'xlsx-to-yaml', group: 'sheet', sub: 'code', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-to-php', group: 'sheet', sub: 'code', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-to-js', group: 'sheet', sub: 'code', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-to-python', group: 'sheet', sub: 'code', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-to-vcf', group: 'sheet', sub: 'code', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-to-ics', group: 'sheet', sub: 'code', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-to-geojson', group: 'sheet', sub: 'code', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-info', group: 'sheet', sub: 'sheet', multi: false, args: 'path', exts: XLS_SRC },
  { id: 'xlsx-sheet-names', group: 'sheet', sub: 'sheet', multi: false, args: 'path', exts: XLS_SRC },
  { id: 'xlsx-extract-sheet', group: 'sheet', sub: 'sheet', multi: false, args: 'path', exts: XLS_SRC, opts: [SHEET_OPT] },
  {
    id: 'xlsx-add-sheets', group: 'sheet', sub: 'sheet', multi: false, args: 'path', exts: XLS_SRC,
    opts: [{ kind: 'text', key: 'names', def: '' }, { kind: 'number', key: 'count', def: 3, min: 1, numeric: true }, { kind: 'text', key: 'prefix', def: '' }],
  },
  {
    id: 'xlsx-manage-sheets', group: 'sheet', sub: 'sheet', multi: false, args: 'path', exts: XLS_SRC,
    opts: [
      { kind: 'select', key: 'action', def: 'clean_empty', options: ['clean_empty', 'delete', 'rename', 'reorder'] },
      { kind: 'text', key: 'names', def: '' }, SHEET_OPT,
    ],
  },
  { id: 'xlsx-extract-images', group: 'sheet', sub: 'sheet', multi: false, args: 'path', exts: XLS_SRC },
  { id: 'xlsx-formula-to-value', group: 'sheet', sub: 'sheet', multi: false, args: 'path', exts: XLS_SRC },
  { id: 'xlsx-extract-phones', group: 'sheet', sub: 'extract', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT, COL_OPT, { kind: 'switch', key: 'dedupe', def: true }] },
  { id: 'xlsx-extract-emails', group: 'sheet', sub: 'extract', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT, COL_OPT, { kind: 'switch', key: 'dedupe', def: true }] },
  { id: 'xlsx-extract-idcards', group: 'sheet', sub: 'extract', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT, COL_OPT, { kind: 'switch', key: 'dedupe', def: true }] },
  { id: 'xlsx-extract-urls', group: 'sheet', sub: 'extract', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT, COL_OPT, { kind: 'switch', key: 'dedupe', def: true }] },
  { id: 'xlsx-extract-ipv4', group: 'sheet', sub: 'extract', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT, COL_OPT, { kind: 'switch', key: 'dedupe', def: true }] },
  { id: 'xlsx-extract-hyperlinks', group: 'sheet', sub: 'extract', multi: false, args: 'path', exts: XLS_SRC },
  {
    id: 'xlsx-filter-rows', group: 'sheet', sub: 'extract', multi: false, args: 'path', exts: TABLE_SRC,
    opts: [
      SHEET_OPT, COL_OPT,
      { kind: 'select', key: 'op', def: 'contains', options: ['contains', 'equals', 'not_equals', 'gt', 'lt', 'regex', 'not_empty'] },
      { kind: 'text', key: 'value', def: '' },
    ],
  },
  {
    id: 'xlsx-type-convert', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC,
    opts: [SHEET_OPT, { kind: 'select', key: 'to', def: 'text', options: ['text', 'number'] }, COLS_OPT],
  },
  {
    id: 'xlsx-drop-empty', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC,
    opts: [SHEET_OPT, { kind: 'select', key: 'what', def: 'rows', options: ['rows', 'columns'] }],
  },
  {
    id: 'xlsx-dedupe', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC,
    opts: [SHEET_OPT, COLS_OPT, { kind: 'select', key: 'keep', def: 'first', options: ['first', 'last'] }],
  },
  { id: 'xlsx-blank-duplicate-cells', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC, opts: [SHEET_OPT, COL_OPT] },
  {
    id: 'xlsx-sort-column', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC,
    opts: [SHEET_OPT, COL_OPT, { kind: 'switch', key: 'desc', def: false }],
  },
  {
    id: 'xlsx-mask', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC,
    opts: [SHEET_OPT, COL_OPT, { kind: 'select', key: 'mode', def: 'phone', options: ['phone', 'idcard', 'email', 'name'] }],
  },
  {
    id: 'xlsx-split-column', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC,
    opts: [SHEET_OPT, COL_OPT, { kind: 'text', key: 'delimiter', def: ',' }, { kind: 'number', key: 'into', def: 0, min: 0, numeric: true }],
  },
  {
    id: 'xlsx-merge-columns', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC,
    opts: [SHEET_OPT, COLS_OPT, { kind: 'text', key: 'sep', def: '-' }, { kind: 'text', key: 'name', def: '' }, { kind: 'switch', key: 'keep_source', def: true }],
  },
  {
    id: 'xlsx-wrap-column', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC,
    opts: [SHEET_OPT, COL_OPT, { kind: 'number', key: 'per', def: 3, min: 2, numeric: true }],
  },
  { id: 'xlsx-transpose', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC, opts: [SHEET_OPT] },
  {
    id: 'xlsx-find-replace', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC,
    opts: [SHEET_OPT, { kind: 'text', key: 'find', def: '' }, { kind: 'text', key: 'replace', def: '' }, COL_OPT, { kind: 'switch', key: 'regex', def: false }],
  },
  {
    id: 'xlsx-clean-text', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC,
    opts: [SHEET_OPT, COLS_OPT, { kind: 'switch', key: 'trim', def: true }, { kind: 'switch', key: 'collapse', def: true },
      { kind: 'switch', key: 'invisible', def: true }, { kind: 'switch', key: 'fullwidth', def: false }],
  },
  {
    id: 'xlsx-datetime-to-text', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC,
    opts: [SHEET_OPT, COLS_OPT, { kind: 'text', key: 'fmt', def: '%Y-%m-%d %H:%M:%S' }],
  },
  { id: 'xlsx-reorder-columns', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC, opts: [SHEET_OPT, { kind: 'text', key: 'order', def: '' }] },
  {
    id: 'xlsx-sum', group: 'sheet', sub: 'calc', multi: false, args: 'path', exts: TABLE_SRC,
    opts: [SHEET_OPT, COL_OPT, { kind: 'select', key: 'mode', def: 'plain', options: ['plain', 'units', 'thousands'] }],
  },
  {
    id: 'xlsx-group-by', group: 'sheet', sub: 'calc', multi: false, args: 'path', exts: TABLE_SRC,
    opts: [SHEET_OPT, { kind: 'text', key: 'keys', def: '' }, { kind: 'text', key: 'values', def: '' },
      { kind: 'select', key: 'agg', def: 'sum', options: ['sum', 'count', 'mean', 'max', 'min', 'nunique'] }],
  },
  { id: 'xlsx-describe', group: 'sheet', sub: 'calc', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-diff', group: 'sheet', sub: 'compare', multi: true, args: 'paths', multiMode: 'pair', exts: TABLE_SRC, opts: [{ kind: 'text', key: 'key', def: '' }] },
  { id: 'xlsx-multi-dedupe', group: 'sheet', sub: 'compare', multi: true, args: 'paths', multiMode: 'scan', exts: TABLE_SRC, opts: [{ kind: 'select', key: 'keep', def: 'unique', options: ['unique', 'duplicates'] }] },
  { id: 'xlsx-compare-files', group: 'sheet', sub: 'compare', multi: true, args: 'paths', multiMode: 'scan', exts: TABLE_SRC },
  {
    id: 'xlsx-sample', group: 'sheet', sub: 'random', multi: false, args: 'path', exts: TABLE_SRC,
    opts: [SHEET_OPT, { kind: 'number', key: 'count', def: 10, min: 0, numeric: true }, { kind: 'number', key: 'percent', def: 0, min: 0, numeric: true }],
  },
  { id: 'xlsx-shuffle', group: 'sheet', sub: 'random', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT] },
  { id: 'xlsx-mock-data', group: 'sheet', sub: 'random', multi: false, args: 'path', exts: TABLE_SRC, opts: [{ kind: 'number', key: 'rows', def: 50, min: 1, numeric: true }] },
  { id: 'xlsx-create-files', group: 'sheet', sub: 'base', multi: false, args: 'path', exts: XLS_SRC, opts: [{ kind: 'number', key: 'count', def: 3, min: 1, numeric: true }] },
  { id: 'docx-split-by-heading', group: 'word', sub: 'base', multi: false, args: 'path', exts: DOC_EXT, opts: [{ kind: 'text', key: 'levels', def: '1' }] },
  { id: 'docx-mailmerge', group: 'word', sub: 'base', multi: false, args: 'path', exts: DOC_EXT, pathKey: 'template', opts: [{ kind: 'textarea', key: 'data', def: '姓名,部门\n张三,销售\n李四,研发' }] },
  { id: 'docx-find-replace', group: 'word', sub: 'edit', multi: false, args: 'path', exts: DOC_EXT, opts: [
      { kind: 'text', key: 'find', def: '' }, { kind: 'text', key: 'replace', def: '' },
      { kind: 'switch', key: 'regex', def: false }, { kind: 'switch', key: 'whole_word', def: false },
    ] },
  { id: 'docx-set-format', group: 'word', sub: 'edit', multi: false, args: 'path', exts: DOC_EXT, opts: [
      { kind: 'text', key: 'font', def: '' }, { kind: 'number', key: 'size', def: 0, min: 0, numeric: true },
      { kind: 'number', key: 'line_spacing', def: 0, min: 0, numeric: true },
      { kind: 'number', key: 'first_indent', def: 0, min: 0, numeric: true },
      { kind: 'select', key: 'align', def: '', options: ['', 'left', 'center', 'right', 'justify'] },
    ] },
  { id: 'docx-fix-punctuation', group: 'word', sub: 'edit', multi: false, args: 'path', exts: DOC_EXT, opts: [{ kind: 'select', key: 'direction', def: 'to-cn', options: ['to-cn', 'to-en'] }] },
  { id: 'docx-clean-text', group: 'word', sub: 'edit', multi: false, args: 'path', exts: DOC_EXT, opts: [
      { kind: 'switch', key: 'drop_empty', def: true }, { kind: 'switch', key: 'collapse_spaces', def: true },
      { kind: 'switch', key: 'strip_soft_breaks', def: true },
    ] },
  { id: 'docx-strip-hyperlinks', group: 'word', sub: 'edit', multi: false, args: 'path', exts: DOC_EXT },
  { id: 'docx-swap-images', group: 'word', sub: 'edit', multi: true, args: 'paths', exts: ['docx', 'png', 'jpg', 'jpeg', 'webp', 'gif'] },
  { id: 'docx-add-image', group: 'word', sub: 'edit', multi: true, args: 'paths', exts: ['docx', 'png', 'jpg', 'jpeg', 'webp', 'gif'], opts: [
      { kind: 'number', key: 'width_cm', def: 4, min: 0.5, numeric: true },
      { kind: 'select', key: 'at', def: 'end', options: ['end', 'start'] },
    ] },
  { id: 'docx-comments', group: 'word', sub: 'edit', multi: false, args: 'path', exts: DOC_EXT, opts: [
      { kind: 'select', key: 'action', def: 'read', options: ['read', 'remove'] },
    ] },
  { id: 'docx-protect', group: 'word', sub: 'edit', multi: false, args: 'path', exts: DOC_EXT, opts: [
      { kind: 'select', key: 'mode', def: 'readOnly', options: ['readOnly', 'comments', 'trackedChanges'] },
    ] },
  { id: 'docx-unprotect', group: 'word', sub: 'edit', multi: false, args: 'path', exts: DOC_EXT },
  { id: 'docx-extract-images', group: 'word', sub: 'extract', multi: false, args: 'path', exts: DOC_EXT, opts: [{ kind: 'number', key: 'min_side', def: 32, min: 1, numeric: true }] },
  { id: 'docx-to-text', group: 'word', sub: 'extract', multi: false, args: 'path', exts: DOC_EXT, opts: [{ kind: 'switch', key: 'keep_empty_lines', def: false }] },
  { id: 'docx-to-markdown', group: 'word', sub: 'extract', multi: false, args: 'path', exts: DOC_EXT },
  { id: 'markdown-to-docx', group: 'word', sub: 'base', multi: false, args: 'path', exts: ['md', 'markdown'] },
  { id: 'docx-to-html', group: 'word', sub: 'extract', multi: false, args: 'path', exts: DOC_EXT },
  { id: 'docx-extract-tables', group: 'word', sub: 'extract', multi: false, args: 'path', exts: DOC_EXT },
  { id: 'docx-info', group: 'word', sub: 'extract', multi: false, args: 'path', exts: DOC_EXT },
  { id: 'docx-page-setup', group: 'word', sub: 'page', multi: false, args: 'path', exts: DOC_EXT, opts: [
      { kind: 'select', key: 'paper', def: 'a4', options: ['a4', 'a3', 'a5', 'letter'] },
      { kind: 'select', key: 'orientation', def: 'portrait', options: ['portrait', 'landscape'] },
      { kind: 'number', key: 'margin', def: 2.54, min: 0, numeric: true },
    ] },
  { id: 'docx-header-footer', group: 'word', sub: 'page', multi: false, args: 'path', exts: DOC_EXT, opts: [
      { kind: 'text', key: 'header', def: '' }, { kind: 'text', key: 'footer', def: '' },
      { kind: 'switch', key: 'page_numbers', def: true },
    ] },
  { id: 'docx-watermark', group: 'word', sub: 'page', multi: false, args: 'path', exts: DOC_EXT, opts: [
      { kind: 'text', key: 'text', def: '内部资料', defKey: 'tools.def.watermark' },
      { kind: 'number', key: 'size', def: 48, min: 8, max: 200, numeric: true },
      { kind: 'text', key: 'color', def: '#c0c0c0' },
    ] },
  { id: 'docx-set-props', group: 'word', sub: 'page', multi: false, args: 'path', exts: DOC_EXT, opts: [
      { kind: 'text', key: 'title', def: '' }, { kind: 'text', key: 'author', def: '' },
      { kind: 'text', key: 'subject', def: '' }, { kind: 'text', key: 'keywords', def: '' },
    ] },
  { id: 'docx-compare', group: 'word', sub: 'compare', multi: true, args: 'paths', multiMode: 'pair', exts: DOC_EXT },
  { id: 'pptx-from-outline', group: 'ppt', sub: 'base', multi: false, args: 'path', pathKey: 'source', exts: ['docx', 'xlsx', 'md', 'txt'] },
  { id: 'pptx-find-replace', group: 'ppt', sub: 'edit', multi: false, args: 'path', exts: ['pptx', 'ppt'], opts: [
      { kind: 'text', key: 'find', def: '' }, { kind: 'text', key: 'replace', def: '' },
      { kind: 'switch', key: 'regex', def: false }, { kind: 'switch', key: 'with_notes', def: true },
    ] },
  { id: 'pptx-set-font', group: 'ppt', sub: 'edit', multi: false, args: 'path', exts: ['pptx', 'ppt'], opts: [
      { kind: 'text', key: 'font', def: '' },
      { kind: 'number', key: 'size', def: 0, min: 0, numeric: true },
    ] },
  { id: 'pptx-manage-slides', group: 'ppt', sub: 'edit', multi: false, args: 'path', exts: ['pptx', 'ppt'], opts: [
      { kind: 'select', key: 'action', def: 'drop_notes', options: ['drop_notes', 'drop_hidden', 'delete'] },
      { kind: 'text', key: 'pages', def: '' },
    ] },
  { id: 'pptx-extract-images', group: 'ppt', sub: 'extract', multi: false, args: 'path', exts: ['pptx', 'ppt'], opts: [{ kind: 'number', key: 'min_side', def: 32, min: 1, numeric: true }] },
  { id: 'pptx-to-text', group: 'ppt', sub: 'extract', multi: false, args: 'path', exts: ['pptx', 'ppt'], opts: [{ kind: 'switch', key: 'with_notes', def: true }] },
  { id: 'pptx-to-markdown', group: 'ppt', sub: 'extract', multi: false, args: 'path', exts: ['pptx', 'ppt'], opts: [{ kind: 'switch', key: 'with_notes', def: true }] },
  { id: 'pptx-extract-notes', group: 'ppt', sub: 'extract', multi: false, args: 'path', exts: ['pptx', 'ppt'] },
  { id: 'pptx-watermark', group: 'ppt', sub: 'page', multi: false, args: 'path', exts: ['pptx', 'ppt'], opts: [
      { kind: 'text', key: 'text', def: '内部资料', defKey: 'tools.def.watermark' },
      { kind: 'number', key: 'size', def: 28, min: 8, max: 120, numeric: true },
      { kind: 'text', key: 'color', def: '#c0c0c0' },
    ] },
  { id: 'pptx-page-numbers', group: 'ppt', sub: 'page', multi: false, args: 'path', exts: ['pptx', 'ppt'], opts: [
      { kind: 'number', key: 'start', def: 1, min: 1, numeric: true },
      { kind: 'number', key: 'size', def: 12, min: 6, max: 48, numeric: true },
    ] },
  { id: 'pptx-resize', group: 'ppt', sub: 'page', multi: false, args: 'path', exts: ['pptx', 'ppt'], opts: [{ kind: 'text', key: 'ratio', def: '16:9' }] },
  { id: 'pptx-comments', group: 'ppt', sub: 'edit', multi: false, args: 'path', exts: ['pptx', 'ppt'], opts: [
      { kind: 'select', key: 'action', def: 'read', options: ['read', 'remove'] },
    ] },
  { id: 'pptx-protect', group: 'ppt', sub: 'page', multi: false, args: 'path', exts: ['pptx', 'ppt'] },
  { id: 'pptx-unprotect', group: 'ppt', sub: 'page', multi: false, args: 'path', exts: ['pptx', 'ppt'] },
  { id: 'pptx-compress-images', group: 'ppt', sub: 'optimize', multi: false, args: 'path', exts: ['pptx', 'ppt'], opts: [
      { kind: 'number', key: 'quality', def: 70, min: 10, max: 100, numeric: true },
      { kind: 'number', key: 'max_side', def: 1600, min: 200, numeric: true },
    ] },
  { id: 'pptx-to-longimage', group: 'ppt', sub: 'out', multi: false, args: 'path', exts: ['pptx', 'ppt'], opts: [
      { kind: 'number', key: 'dpi', def: 110, min: 40, max: 300, numeric: true },
      { kind: 'number', key: 'gap', def: 0, min: 0, numeric: true },
    ] },
  { id: 'image-watermark', group: 'image', sub: 'edit', multi: false, args: 'path', exts: IMG_EXT, opts: [
      { kind: 'text', key: 'text', def: '内部资料', defKey: 'tools.def.watermark' },
      { kind: 'select', key: 'mode', def: 'tile', options: ['tile', 'single'] },
      { kind: 'number', key: 'opacity', def: 30, min: 1, max: 100, numeric: true },
      { kind: 'number', key: 'angle', def: 30, numeric: true },
      { kind: 'number', key: 'size', def: 40, min: 8, max: 300, numeric: true },
      { kind: 'text', key: 'color', def: '#808080' },
      { kind: 'select', key: 'position', def: 'bottom-right', options: ['bottom-right', 'bottom-left', 'top-right', 'top-left', 'center'] },
    ] },
  { id: 'image-watermark-logo', group: 'image', sub: 'edit', multi: true, args: 'paths', op: 'image-watermark', exts: IMG_EXT, opts: [
      { kind: 'select', key: 'mode', def: 'single', options: ['single', 'tile'] },
      { kind: 'number', key: 'opacity', def: 60, min: 1, max: 100, numeric: true },
      { kind: 'select', key: 'position', def: 'bottom-right', options: ['bottom-right', 'bottom-left', 'top-right', 'top-left', 'center'] },
    ] },
  { id: 'image-rotate', group: 'image', sub: 'edit', multi: false, args: 'path', exts: IMG_EXT, opts: [
      { kind: 'number', key: 'angle', def: 90, numeric: true },
      { kind: 'select', key: 'flip', def: 'none', options: ['none', 'horizontal', 'vertical', 'both'] },
    ] },
  { id: 'image-adjust', group: 'image', sub: 'edit', multi: false, args: 'path', exts: IMG_EXT, opts: [
      { kind: 'number', key: 'brightness', def: 0, min: -100, max: 100, numeric: true },
      { kind: 'number', key: 'contrast', def: 0, min: -100, max: 100, numeric: true },
      { kind: 'number', key: 'saturation', def: 0, min: -100, max: 100, numeric: true },
      { kind: 'number', key: 'sharpness', def: 0, min: -100, max: 100, numeric: true },
      { kind: 'number', key: 'blur', def: 0, min: 0, max: 50, numeric: true },
    ] },
  { id: 'image-frame', group: 'image', sub: 'edit', multi: false, args: 'path', exts: IMG_EXT, opts: [
      { kind: 'number', key: 'width', def: 12, min: 0, numeric: true },
      { kind: 'text', key: 'color', def: '#ffffff' },
      { kind: 'number', key: 'radius', def: 0, min: 0, numeric: true },
      { kind: 'select', key: 'shape', def: 'rect', options: ['rect', 'circle'] },
    ] },
  { id: 'image-number', group: 'image', sub: 'edit', multi: false, args: 'path', exts: IMG_EXT, opts: [
      { kind: 'switch', key: 'use_name', def: true },
      { kind: 'number', key: 'start', def: 1, min: 1, numeric: true },
      { kind: 'select', key: 'position', def: 'bottom-right', options: ['bottom-right', 'bottom-left', 'top-right', 'top-left'] },
      { kind: 'number', key: 'size', def: 28, min: 8, max: 200, numeric: true },
      { kind: 'text', key: 'color', def: '#ffffff' },
    ] },
  { id: 'image-id-photo', group: 'image', sub: 'special', multi: false, args: 'path', exts: IMG_EXT, opts: [
      { kind: 'select', key: 'spec', def: '1inch', options: ['1inch', 'small1', '2inch', 'small2', 'passport', 'visa'] },
      { kind: 'select', key: 'bg', def: 'white', options: ['white', 'blue', 'red', 'gray'] },
      { kind: 'number', key: 'dpi', def: 300, min: 72, max: 600, numeric: true },
    ] },
  { id: 'image-compress-to-size', group: 'image', sub: 'special', multi: false, args: 'path', exts: IMG_EXT, opts: [{ kind: 'number', key: 'target_kb', def: 200, min: 1, numeric: true }] },
  { id: 'image-to-ico', group: 'image', sub: 'special', multi: false, args: 'path', exts: IMG_EXT, opts: [{ kind: 'text', key: 'sizes', def: '16,32,48,256' }] },
  { id: 'image-gif', group: 'image', sub: 'special', multi: true, args: 'paths', exts: ['gif', 'png', 'jpg', 'jpeg', 'webp'], opts: [
      { kind: 'select', key: 'action', def: 'frames', options: ['make', 'frames', 'compress'] },
      { kind: 'number', key: 'fps', def: 8, min: 1, max: 60, numeric: true },
      { kind: 'number', key: 'max_side', def: 0, min: 0, numeric: true },
    ] },
  { id: 'image-encode', group: 'image', sub: 'special', multi: false, args: 'path', exts: IMG_EXT, opts: [{ kind: 'switch', key: 'data_uri', def: true }] },
  { id: 'image-decode', group: 'image', sub: 'special', multi: false, args: 'path', exts: ['txt'], opts: [{ kind: 'select', key: 'image_format', def: 'png', options: ['png', 'jpg', 'webp', 'bmp', 'gif'] }] },
  { id: 'image-find-duplicates', group: 'image', sub: 'privacy', multi: true, args: 'paths', multiMode: 'scan', exts: IMG_EXT, opts: [{ kind: 'number', key: 'threshold', def: 6, min: 0, max: 20, numeric: true }] },
  { id: 'image-exif', group: 'image', sub: 'privacy', multi: false, args: 'path', exts: IMG_EXT, opts: [
      { kind: 'select', key: 'action', def: 'read', options: ['read', 'strip', 'set-date'] },
      { kind: 'text', key: 'datetime', def: '' },
    ] },
  { id: 'image-mosaic', group: 'image', sub: 'privacy', multi: false, args: 'path', exts: IMG_EXT, opts: [
      { kind: 'text', key: 'box', def: '100,100,400,300' },
      { kind: 'select', key: 'mode', def: 'mosaic', options: ['mosaic', 'blur'] },
      { kind: 'number', key: 'strength', def: 12, min: 2, max: 50, numeric: true },
    ] },
  { id: 'image-info', group: 'image', sub: 'privacy', multi: false, args: 'path', exts: IMG_EXT },
  { id: 'pdf-read-bookmarks', group: 'pdf', sub: 'view', multi: false, args: 'path', exts: PDF_EXT },
  { id: 'pdf-split-by-bookmark', group: 'pdf', sub: 'page', multi: false, args: 'path', exts: PDF_EXT, opts: [{ kind: 'number', key: 'level', def: 1, min: 1, max: 6, numeric: true }] },
  { id: 'pdf-drop-blank-pages', group: 'pdf', sub: 'page', multi: false, args: 'path', exts: PDF_EXT },
  { id: 'pdf-merge-keep-bookmarks', group: 'pdf', sub: 'page', multi: true, args: 'paths', exts: PDF_EXT },
  { id: 'pdf-mask-area', group: 'pdf', sub: 'edit', multi: false, args: 'path', exts: PDF_EXT, opts: [
      { kind: 'text', key: 'box', def: '60,700,300,780' },
      { kind: 'text', key: 'pages', def: '' },
      { kind: 'select', key: 'fill', def: 'black', options: ['black', 'white'] },
      { kind: 'select', key: 'mode', def: 'box', options: ['box', 'stripe'] },
    ] },
  { id: 'pdf-fill-form', group: 'pdf', sub: 'edit', multi: false, args: 'path', exts: PDF_EXT, opts: [{ kind: 'textarea', key: 'data', def: '字段名=值' }] },
  { id: 'pdf-form-export', group: 'pdf', sub: 'extract', multi: false, args: 'path', exts: PDF_EXT },
  {
    // ⚠️ **两份、顺序有意义**：第一份是模板 PDF、第二份是数据表（`multiMode: 'pair'` 管这个）
    id: 'pdf-form-import', group: 'pdf', sub: 'edit',
    multi: true, args: 'paths', multiMode: 'pair', exts: ['pdf', 'xlsx', 'xlsm', 'csv', 'tsv'],
    opts: [{ kind: 'text', key: 'name_col', def: '' }],
  },
  { id: 'pdf-header-footer', group: 'pdf', sub: 'edit', multi: false, args: 'path', exts: PDF_EXT, opts: [
      { kind: 'text', key: 'header', def: '' }, { kind: 'text', key: 'footer', def: '' },
      { kind: 'number', key: 'size', def: 10, min: 6, max: 36, numeric: true },
    ] },
  { id: 'pdf-bates', group: 'pdf', sub: 'edit', multi: false, args: 'path', exts: PDF_EXT, opts: [
      { kind: 'text', key: 'prefix', def: 'DOC' },
      { kind: 'number', key: 'start', def: 1, min: 0, numeric: true },
      { kind: 'number', key: 'digits', def: 6, min: 1, max: 12, numeric: true },
    ] },
  { id: 'pdf-annotate', group: 'pdf', sub: 'edit', multi: false, args: 'path', exts: PDF_EXT, opts: [
      { kind: 'text', key: 'text', def: '' },
      { kind: 'number', key: 'page', def: 1, min: 1, numeric: true },
      { kind: 'number', key: 'x', def: 40, numeric: true },
      { kind: 'number', key: 'y', def: 40, numeric: true },
    ] },
  { id: 'pdf-extract-tables', group: 'pdf', sub: 'extract', multi: false, args: 'path', exts: PDF_EXT, opts: [{ kind: 'text', key: 'pages', def: '' }] },
  {
    id: 'scan-to-word', group: 'pdf', sub: 'extract',
    multi: false, args: 'path',
    exts: ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff', 'gif'],
    opts: [
      { kind: 'number', key: 'dpi', def: 200, min: 72, max: 400, numeric: true },
      { kind: 'number', key: 'max_pages', def: 100, min: 1, max: 1000, numeric: true },
    ],
  },
  {
    // 与「扫描件转 Word」同一族、同一批后缀；只是产出换成表格（一张表一个工作表）
    id: 'scan-to-excel', group: 'pdf', sub: 'extract',
    multi: false, args: 'path',
    exts: ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'tif', 'tiff', 'gif'],
    opts: [
      { kind: 'number', key: 'dpi', def: 200, min: 72, max: 400, numeric: true },
      { kind: 'number', key: 'max_pages', def: 50, min: 1, max: 500, numeric: true },
    ],
  },
  { id: 'pdf-to-markdown', group: 'pdf', sub: 'extract', multi: false, args: 'path', exts: PDF_EXT },
  { id: 'pdf-to-docx', group: 'pdf', sub: 'extract', multi: false, args: 'path', exts: PDF_EXT,
    opts: [{ kind: 'text', key: 'pages', def: '' }] },
  { id: 'pdf-extract-attachments', group: 'pdf', sub: 'extract', multi: false, args: 'path', exts: PDF_EXT },
  { id: 'pdf-extract-links', group: 'pdf', sub: 'extract', multi: false, args: 'path', exts: PDF_EXT },
  { id: 'pdf-deskew', group: 'pdf', sub: 'optimize', multi: false, args: 'path', exts: PDF_EXT, opts: [
      { kind: 'number', key: 'max_angle', def: 8, min: 1, max: 20, numeric: true },
      { kind: 'number', key: 'dpi', def: 150, min: 72, max: 400, numeric: true },
      { kind: 'text', key: 'pages', def: '' },
    ] },
  { id: 'pdf-enhance', group: 'pdf', sub: 'optimize', multi: false, args: 'path', exts: PDF_EXT, opts: [
      { kind: 'select', key: 'mode', def: 'bw', options: ['bw', 'gray'] },
      { kind: 'number', key: 'dpi', def: 200, min: 72, max: 400, numeric: true },
      { kind: 'switch', key: 'contrast', def: true },
    ] },
  { id: 'pdf-compress-to-size', group: 'pdf', sub: 'optimize', multi: false, args: 'path', exts: PDF_EXT, opts: [
      { kind: 'number', key: 'target_kb', def: 1024, min: 10, numeric: true },
      { kind: 'number', key: 'min_dpi', def: 60, min: 30, max: 150, numeric: true },
    ] },
  { id: 'xlsx-chart', group: 'sheet', sub: 'calc', multi: false, args: 'path', exts: XLS_SRC, opts: [
      { kind: 'select', key: 'kind', def: 'column', options: ['column', 'bar', 'line', 'pie', 'scatter', 'area'] },
      SHEET_OPT,
    ] },
  { id: 'xlsx-pivot', group: 'sheet', sub: 'calc', multi: false, args: 'path', exts: TABLE_SRC, opts: [
      SHEET_OPT, { kind: 'text', key: 'index', def: '' }, { kind: 'text', key: 'columns', def: '' },
      { kind: 'text', key: 'values', def: '' },
      { kind: 'select', key: 'agg', def: 'sum', options: ['sum', 'count', 'mean', 'max', 'min'] },
    ] },
  { id: 'xlsx-conditional-format', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC, opts: [
      { kind: 'select', key: 'kind', def: 'duplicates', options: ['duplicates', 'color-scale', 'data-bar', 'top10'] },
      SHEET_OPT, COL_OPT,
    ] },
  { id: 'xlsx-layout', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC, opts: [
      SHEET_OPT, { kind: 'text', key: 'freeze', def: 'A2' },
      { kind: 'switch', key: 'autofit', def: true }, { kind: 'text', key: 'merge', def: '' },
    ] },
  { id: 'xlsx-number-format', group: 'sheet', sub: 'clean', multi: false, args: 'path', exts: XLS_SRC, opts: [
      SHEET_OPT, COL_OPT,
      { kind: 'select', key: 'fmt', def: 'thousands', options: ['percent', 'currency-cny', 'currency-usd', 'thousands', 'integer', 'date', 'datetime', 'text'] },
    ] },
  { id: 'xlsx-print-setup', group: 'sheet', sub: 'page', multi: false, args: 'path', exts: XLS_SRC, opts: [
      SHEET_OPT,
      { kind: 'select', key: 'orientation', def: 'landscape', options: ['landscape', 'portrait'] },
      { kind: 'switch', key: 'fit_one_page', def: true },
      { kind: 'number', key: 'margin', def: 1.5, min: 0, numeric: true },
      { kind: 'switch', key: 'repeat_header', def: true },
    ] },
  { id: 'xlsx-header-footer', group: 'sheet', sub: 'page', multi: false, args: 'path', exts: XLS_SRC, opts: [
      SHEET_OPT, { kind: 'text', key: 'header', def: '' }, { kind: 'text', key: 'footer', def: '第 &P 页' },
    ] },
  { id: 'xlsx-comments', group: 'sheet', sub: 'edit', multi: false, args: 'path', exts: XLS_SRC, opts: [
      SHEET_OPT,
      { kind: 'select', key: 'action', def: 'read', options: ['read', 'write'] },
      { kind: 'text', key: 'cell', def: 'A1' }, { kind: 'text', key: 'text', def: '' },
    ] },
  { id: 'xlsx-add-hyperlinks', group: 'sheet', sub: 'edit', multi: false, args: 'path', exts: XLS_SRC, opts: [
      SHEET_OPT, COL_OPT, { kind: 'text', key: 'template', def: 'https://x.com/u/{值}' },
    ] },
  { id: 'xlsx-insert-image', group: 'sheet', sub: 'edit', multi: true, args: 'paths', exts: ['xlsx', 'png', 'jpg', 'jpeg', 'webp'], opts: [
      { kind: 'text', key: 'cell', def: 'A1' },
      { kind: 'number', key: 'width_cm', def: 4, min: 0.5, numeric: true },
    ] },
  { id: 'xlsx-validation', group: 'sheet', sub: 'edit', multi: false, args: 'path', exts: XLS_SRC, opts: [
      SHEET_OPT, COL_OPT, { kind: 'text', key: 'options', def: '甲,乙,丙', defKey: 'tools.def.choices' },
    ] },
  { id: 'xlsx-protect', group: 'sheet', sub: 'edit', multi: false, args: 'path', exts: XLS_SRC, opts: [
      SHEET_OPT, { kind: 'text', key: 'password', def: '' }, { kind: 'text', key: 'unlock_cells', def: '' },
    ] },
  { id: 'xlsx-unprotect', group: 'sheet', sub: 'edit', multi: false, args: 'path', exts: XLS_SRC },
  { id: 'text-encoding', group: 'sheet', sub: 'conv', multi: false, args: 'path', exts: ['csv', 'txt', 'tsv'], opts: [
      { kind: 'select', key: 'to', def: 'utf-8-sig', options: ['utf-8-sig', 'utf-8', 'gbk', 'gb18030', 'big5', 'utf-16'] },
      { kind: 'select', key: 'frm', def: '', options: ['', 'utf-8', 'gbk', 'gb18030', 'big5', 'utf-16'] },
    ] },
  { id: 'xlsx-id-card', group: 'sheet', sub: 'extract', multi: false, args: 'path', exts: TABLE_SRC, opts: [SHEET_OPT, COL_OPT] },
  { id: 'xlsx-check-code', group: 'sheet', sub: 'extract', multi: false, args: 'path', exts: TABLE_SRC, opts: [
      SHEET_OPT, COL_OPT,
      { kind: 'select', key: 'kind', def: 'uscc', options: ['uscc', 'bankcard'] },
    ] },
  { id: 'xlsx-filter-by-color', group: 'sheet', sub: 'extract', multi: false, args: 'path', exts: XLS_SRC, opts: [
      SHEET_OPT, COL_OPT, { kind: 'text', key: 'color', def: 'FFFF00' },
    ] },
  { id: 'pack-zip', group: 'gen', sub: 'base', multi: true, args: 'paths', exts: ['*'], opts: [{ kind: 'text', key: 'name', def: '' }] },
  { id: 'unpack-archive', group: 'gen', sub: 'base', multi: false, args: 'path', exts: ['zip', 'tar', 'gz', 'tgz'] },
  { id: 'file-hash', group: 'gen', sub: 'base', multi: true, args: 'paths', multiMode: 'scan', exts: ['*'] },
  { id: 'file-split', group: 'gen', sub: 'base', multi: false, args: 'path', exts: ['*'], opts: [
      { kind: 'number', key: 'size_mb', def: 10, min: 0, numeric: true },
      { kind: 'number', key: 'parts', def: 0, min: 0, numeric: true },
    ] },
  { id: 'file-join', group: 'gen', sub: 'base', multi: true, args: 'paths', exts: ['*'] },
  { id: 'text-tools', group: 'gen', sub: 'base', multi: false, args: 'path', exts: ['txt', 'csv', 'tsv', 'md', 'json', 'log'], opts: [
      { kind: 'select', key: 'action', def: 'sort', options: ['sort', 'dedupe', 'count', 'upper', 'lower', 'trim-lines', 'drop-empty', 'replace'] },
      { kind: 'text', key: 'find', def: '' }, { kind: 'text', key: 'replace', def: '' },
      { kind: 'switch', key: 'desc', def: false },
    ] },
  { id: 'file-compare', group: 'gen', sub: 'base', multi: true, args: 'paths', multiMode: 'pair', exts: ['*'], opts: [{ kind: 'select', key: 'mode', def: 'auto', options: ['auto', 'text', 'binary'] }] },
  {
    id: 'batch-rename', group: 'gen', sub: 'base', multi: true, args: 'paths', multiMode: 'each', exts: ['*'],
    // 就地改文件名（同目录、**不改后缀**、不覆盖已有文件）——参数由 buildArgs 的 default 那支按 opts 拼
    op: 'rename-files',
    opts: [
      { kind: 'select', key: 'mode', def: 'prefix', options: ['prefix', 'suffix', 'sequence', 'replace'] },
      { kind: 'text', key: 'value', def: '新_', defKey: 'tools.def.renamePrefix' },
      { kind: 'number', key: 'start', def: 1, min: 1, numeric: true },
    ],
  },
  {
    id: 'file-metadata', group: 'gen', sub: 'base', multi: false, args: 'path',
    exts: ['docx', 'docm', 'xlsx', 'xlsm', 'pptx', 'pdf', 'jpg', 'jpeg', 'tif', 'tiff', 'webp',
           'png', 'gif', 'svg', 'odt', 'ods', 'odp', 'epub', 'rtf', 'zip', 'mp3'],
    // ⚠️ 这一支**没有选项**（用户口径：改元数据只能是写入模式）。字段**随文件而变**
    //    （docx 有「公司」、EXIF 有「相机」、MP3 有「专辑」…），由 `MetadataForm` 读一次文件后
    //    **一行一个**摆出来（引擎的 read 会回 `可改字段`），拼好的 `data` 写回 `values` 再转交。
    opts: [],
  },
  {
    id: 'pdf-extract-pages', group: 'pdf', sub: 'page', multi: false, args: 'path', exts: PDF_EXT,
    opts: [
      { kind: 'text', key: 'pages', def: '1-3' },
      { kind: 'select', key: 'target', def: 'pdf', options: ['pdf', 'images'] },
      { kind: 'select', key: 'fmt', def: 'png', options: ['png', 'jpg', 'webp'] },
      { kind: 'number', key: 'dpi', def: 150, min: 30, max: 600, numeric: true },
    ],
  },
  {
    id: 'pdf-delete-pages', group: 'pdf', sub: 'page', multi: false, args: 'path', op: 'pdf-transform', exts: PDF_EXT,
    opts: [{ kind: 'text', key: 'delete', def: '2' }],
  },
  {
    id: 'merge-sheets', group: 'sheet', sub: 'base', multi: false, args: 'path', exts: XLS_SRC,
    opts: [
      { kind: 'text', key: 'sheets', def: '' },
      { kind: 'select', key: 'how', def: 'outer', options: ['outer', 'inner'] },
    ],
  },
  {
    id: 'qr-code', group: 'gen', sub: 'base', multi: false, args: 'path', noInput: true, exts: [],
    opts: [
      { kind: 'text', key: 'text', def: 'https://' },
      { kind: 'number', key: 'size', def: 512, min: 64, max: 4096, numeric: true },
      { kind: 'select', key: 'ec', def: 'm', options: ['l', 'm', 'q', 'h'] },
    ],
  },
  { id: 'qr-decode', group: 'gen', sub: 'base', multi: false, args: 'path', exts: IMG_EXT },
  {
    id: 'gen-password', group: 'gen', sub: 'base', multi: false, args: 'path', noInput: true, exts: [],
    opts: [
      { kind: 'number', key: 'length', def: 16, min: 4, max: 128, numeric: true },
      { kind: 'number', key: 'count', def: 5, min: 1, max: 500, numeric: true },
      { kind: 'switch', key: 'upper', def: true }, { kind: 'switch', key: 'lower', def: true },
      { kind: 'switch', key: 'digits', def: true }, { kind: 'switch', key: 'symbols', def: false },
    ],
  },
  {
    id: 'gen-mock-data', group: 'gen', sub: 'base', multi: false, args: 'path', noInput: true, exts: [],
    opts: [
      { kind: 'number', key: 'rows', def: 50, min: 1, numeric: true },
      { kind: 'text', key: 'columns', def: '姓名,电话,邮箱,城市,金额', defKey: 'tools.def.mockColumns' },
    ],
  },
]

export const GROUP_IDS: ToolGroup[] = [
  'pdf',
  'sheet',
  'word',
  'ppt',
  'image',
  'gen',
]

/** **官网落地页要提前说清的「边界」**（id → 语言包键；没列出来的就是没有需要预警的地方）。
 *
 *  为什么也要放这里：官网的 React 落地页与**构建期静态页**（`apps/web/scripts/prerender.mjs`）
 *  都要渲染这一段，两边各写一份必然漂移——那正是静态页被判作弊的典型（两边内容不一致）。
 *
 *  判别标准：**用户会因为不知道这件事而做错决定**的那种。比如「Office 转 PDF 会掉版式」
 *  （以为能像素级还原）、「合并工作簿只搬值不搬公式」（以为公式跟着走）。 */
export const TOOL_LIMIT_KEY: Record<string, string> = {
  'image-trim': 'webTools.limit.trim',
  'merge-workbook': 'webTools.limit.valuesOnly',
  'merge-lookup': 'webTools.limit.valuesOnly',
  'excel-to-pdf': 'webTools.limit.officeFidelity',
  'excel-to-images': 'webTools.limit.officeFidelity',
  'docx-merge': 'webTools.limit.docxStyles',
  'word-to-pdf': 'webTools.limit.officeFidelity',
  'word-to-images': 'webTools.limit.officeFidelity',
  'pptx-merge': 'webTools.limit.pptxMedia',
  'ppt-to-pdf': 'webTools.limit.officeFidelity',
  'ppt-to-images': 'webTools.limit.officeFidelity',
}

/** **每支工具的图标名**（`@ant-design/icons` 的组件名）。
 *
 *  为什么放数据层而不是各端各配一份：官网要跟客户端**长得一样**（用户口径 2026-10-04
 *  「卡片样式和 client 端对齐」），而图标是卡片视觉的大头。两端都用 antd 图标集，
 *  所以共享「哪支工具用哪个图标」这件事本身，各自只留一张「名字 → 组件」的 18 行映射表。
 *  ⚠️ 名字必须是两端都有的组件名；写错了那边会落到兜底图标（不会崩，但会不一致）。 */
export const TOOL_ICON: Record<string, string> = {
  'pdf-info': 'FileSearchOutlined',
  'pdf-merge': 'MergeCellsOutlined',
  'pdf-split': 'SplitCellsOutlined',
  'pdf-to-images': 'FileImageOutlined',
  'pdf-to-pptx': 'FilePptOutlined',
  'url-to-pdf': 'FilePdfOutlined',
  'images-to-pdf': 'FilePdfOutlined',
  'pdf-compress': 'CompressOutlined',
  'pdf-encrypt': 'BlockOutlined',
  'pdf-decrypt': 'ThunderboltOutlined',
  'image-convert': 'PictureOutlined',
  'image-resize': 'FontSizeOutlined',
  'image-compress': 'CompressOutlined',
  'image-grayscale': 'PictureOutlined',
  'image-concat': 'GroupOutlined',
  'image-grid': 'TableOutlined',
  'image-slice': 'ScissorOutlined',
  'image-grid-split': 'TableOutlined',
  'image-crop': 'ScissorOutlined',
  'image-trim': 'ScissorOutlined',
  'image-ocr': 'FileSearchOutlined',
  'merge-workbook': 'MergeCellsOutlined',
  'split-sheet': 'SplitCellsOutlined',
  'merge-lookup': 'TableOutlined',
  'docx-merge': 'MergeCellsOutlined',
  'docx-split-by-page': 'SplitCellsOutlined',
  'pptx-merge': 'MergeCellsOutlined',
  'pptx-split': 'SplitCellsOutlined',
  'word-to-pdf': 'FilePdfOutlined',
  'word-to-images': 'FileImageOutlined',
  'excel-to-pdf': 'FilePdfOutlined',
  'excel-to-images': 'FileImageOutlined',
  'ppt-to-pdf': 'FilePdfOutlined',
  'ppt-to-images': 'FileImageOutlined',
  'pdf-transform': 'ReloadOutlined',
  'pdf-pages-per-sheet': 'AppstoreOutlined',
  'pdf-halve-pages': 'SplitCellsOutlined',
  'pdf-assemble': 'MergeCellsOutlined',
  'pdf-crop': 'ScissorOutlined',
  'pdf-resize-page': 'FontSizeOutlined',
  'pdf-bookmark': 'TableOutlined',
  'pdf-watermark': 'BlockOutlined',
  'pdf-page-numbers': 'FileSearchOutlined',
  'pdf-overlay': 'GroupOutlined',
  'pdf-set-info': 'FileWordOutlined',
  'pdf-flatten': 'BlockOutlined',
  'pdf-to-txt': 'FileWordOutlined',
  'pdf-ocr': 'FileSearchOutlined',
  'pdf-rasterize': 'PictureOutlined',
  'pdf-web-optimize': 'ThunderboltOutlined',
  'pdf-repair': 'ThunderboltOutlined',
  'pdf-remove-metadata': 'BlockOutlined',
  'pdf-extract-images': 'FileImageOutlined',
  'pdf-search': 'FileSearchOutlined',
  'pdf-compare': 'FileSearchOutlined',
  'pdf-set-viewer-prefs': 'AppstoreOutlined',
  'xlsx-to-csv': 'TableOutlined',
  'xlsx-to-tsv': 'TableOutlined',
  'xlsx-to-json': 'FileWordOutlined',
  'xlsx-to-jsonl': 'FileWordOutlined',
  'xlsx-to-html': 'FileWordOutlined',
  'xlsx-to-text': 'FileWordOutlined',
  'xlsx-to-markdown': 'FileWordOutlined',
  'xlsx-column-to-text': 'FileWordOutlined',
  'csv-to-xlsx': 'TableOutlined',
  'tsv-to-xlsx': 'TableOutlined',
  'json-to-xlsx': 'TableOutlined',
  'text-to-xlsx': 'TableOutlined',
  'textlist-to-xlsx': 'TableOutlined',
  'xlsx-to-sql': 'FileWordOutlined',
  'xlsx-to-sql-adv': 'FileWordOutlined',
  'xlsx-to-xml': 'FileWordOutlined',
  'xlsx-to-yaml': 'FileWordOutlined',
  'xlsx-to-php': 'FileWordOutlined',
  'xlsx-to-js': 'FileWordOutlined',
  'xlsx-to-python': 'FileWordOutlined',
  'xlsx-to-vcf': 'FileWordOutlined',
  'xlsx-to-ics': 'FileWordOutlined',
  'xlsx-to-geojson': 'FileWordOutlined',
  'xlsx-info': 'FileSearchOutlined',
  'xlsx-sheet-names': 'FileWordOutlined',
  'xlsx-extract-sheet': 'SplitCellsOutlined',
  'xlsx-add-sheets': 'AppstoreOutlined',
  'xlsx-manage-sheets': 'AppstoreOutlined',
  'xlsx-extract-images': 'FileImageOutlined',
  'xlsx-formula-to-value': 'ThunderboltOutlined',
  'xlsx-extract-phones': 'FileSearchOutlined',
  'xlsx-extract-emails': 'FileSearchOutlined',
  'xlsx-extract-idcards': 'FileSearchOutlined',
  'xlsx-extract-urls': 'FileSearchOutlined',
  'xlsx-extract-ipv4': 'FileSearchOutlined',
  'xlsx-extract-hyperlinks': 'FileSearchOutlined',
  'xlsx-filter-rows': 'FileSearchOutlined',
  'xlsx-type-convert': 'FontSizeOutlined',
  'xlsx-drop-empty': 'SplitCellsOutlined',
  'xlsx-dedupe': 'SplitCellsOutlined',
  'xlsx-blank-duplicate-cells': 'SplitCellsOutlined',
  'xlsx-sort-column': 'FontSizeOutlined',
  'xlsx-mask': 'BlockOutlined',
  'xlsx-split-column': 'SplitCellsOutlined',
  'xlsx-merge-columns': 'MergeCellsOutlined',
  'xlsx-wrap-column': 'TableOutlined',
  'xlsx-transpose': 'TableOutlined',
  'xlsx-find-replace': 'FileSearchOutlined',
  'xlsx-clean-text': 'ThunderboltOutlined',
  'xlsx-datetime-to-text': 'FontSizeOutlined',
  'xlsx-reorder-columns': 'TableOutlined',
  'xlsx-sum': 'TableOutlined',
  'xlsx-group-by': 'TableOutlined',
  'xlsx-describe': 'FileSearchOutlined',
  'xlsx-diff': 'FileSearchOutlined',
  'xlsx-multi-dedupe': 'SplitCellsOutlined',
  'xlsx-compare-files': 'FileSearchOutlined',
  'xlsx-sample': 'FileSearchOutlined',
  'xlsx-shuffle': 'ReloadOutlined',
  'xlsx-mock-data': 'ThunderboltOutlined',
  'xlsx-create-files': 'AppstoreOutlined',
  'docx-split-by-heading': 'SplitCellsOutlined',
  'docx-mailmerge': 'FileWordOutlined',
  'docx-find-replace': 'FileSearchOutlined',
  'docx-set-format': 'FontSizeOutlined',
  'docx-fix-punctuation': 'ThunderboltOutlined',
  'docx-clean-text': 'BlockOutlined',
  'docx-strip-hyperlinks': 'BlockOutlined',
  'docx-swap-images': 'PictureOutlined',
  'docx-add-image': 'PictureOutlined',
  'docx-comments': 'FileSearchOutlined',
  'docx-protect': 'BlockOutlined',
  'docx-unprotect': 'BlockOutlined',
  'docx-extract-images': 'FileImageOutlined',
  'docx-to-text': 'FileWordOutlined',
  'docx-to-markdown': 'FileWordOutlined',
  'markdown-to-docx': 'FileWordOutlined',
  'docx-to-html': 'FileWordOutlined',
  'docx-extract-tables': 'TableOutlined',
  'docx-info': 'FileSearchOutlined',
  'docx-page-setup': 'FontSizeOutlined',
  'docx-header-footer': 'FileWordOutlined',
  'docx-watermark': 'BlockOutlined',
  'docx-set-props': 'FileWordOutlined',
  'docx-compare': 'FileSearchOutlined',
  'pptx-from-outline': 'FileWordOutlined',
  'pptx-find-replace': 'FileSearchOutlined',
  'pptx-set-font': 'FontSizeOutlined',
  'pptx-manage-slides': 'BlockOutlined',
  'pptx-extract-images': 'FileImageOutlined',
  'pptx-to-text': 'FileWordOutlined',
  'pptx-to-markdown': 'FileWordOutlined',
  'pptx-extract-notes': 'FileWordOutlined',
  'pptx-watermark': 'BlockOutlined',
  'pptx-page-numbers': 'FileSearchOutlined',
  'pptx-resize': 'FontSizeOutlined',
  'pptx-comments': 'FileSearchOutlined',
  'pptx-protect': 'BlockOutlined',
  'pptx-unprotect': 'BlockOutlined',
  'pptx-compress-images': 'CompressOutlined',
  'pptx-to-longimage': 'PictureOutlined',
  'image-watermark': 'BlockOutlined',
  'image-watermark-logo': 'PictureOutlined',
  'image-rotate': 'ReloadOutlined',
  'image-adjust': 'ThunderboltOutlined',
  'image-frame': 'AppstoreOutlined',
  'image-number': 'FileSearchOutlined',
  'image-id-photo': 'PictureOutlined',
  'image-compress-to-size': 'CompressOutlined',
  'image-to-ico': 'AppstoreOutlined',
  'image-gif': 'PictureOutlined',
  'image-encode': 'FileWordOutlined',
  'image-decode': 'PictureOutlined',
  'image-find-duplicates': 'FileSearchOutlined',
  'image-exif': 'BlockOutlined',
  'image-mosaic': 'ScissorOutlined',
  'image-info': 'FileSearchOutlined',
  'pdf-read-bookmarks': 'TableOutlined',
  'pdf-split-by-bookmark': 'SplitCellsOutlined',
  'pdf-drop-blank-pages': 'BlockOutlined',
  'pdf-merge-keep-bookmarks': 'MergeCellsOutlined',
  'pdf-mask-area': 'BlockOutlined',
  'pdf-fill-form': 'FileWordOutlined',
  'pdf-form-export': 'TableOutlined',
  'pdf-form-import': 'FilePdfOutlined',
  'pdf-header-footer': 'FileWordOutlined',
  'pdf-bates': 'FileSearchOutlined',
  'pdf-annotate': 'FileSearchOutlined',
  'pdf-extract-tables': 'TableOutlined',
  'scan-to-word': 'FileWordOutlined',
  'scan-to-excel': 'FileExcelOutlined',
  'pdf-to-markdown': 'FileWordOutlined',
  'pdf-to-docx': 'FileWordOutlined',
  'pdf-extract-attachments': 'FileWordOutlined',
  'pdf-extract-links': 'FileSearchOutlined',
  'pdf-deskew': 'ReloadOutlined',
  'pdf-enhance': 'ThunderboltOutlined',
  'pdf-compress-to-size': 'CompressOutlined',
  'xlsx-chart': 'TableOutlined',
  'xlsx-pivot': 'TableOutlined',
  'xlsx-conditional-format': 'ThunderboltOutlined',
  'xlsx-layout': 'AppstoreOutlined',
  'xlsx-number-format': 'FontSizeOutlined',
  'xlsx-print-setup': 'FilePdfOutlined',
  'xlsx-header-footer': 'FileWordOutlined',
  'xlsx-comments': 'FileSearchOutlined',
  'xlsx-add-hyperlinks': 'FileSearchOutlined',
  'xlsx-insert-image': 'PictureOutlined',
  'xlsx-validation': 'FileSearchOutlined',
  'xlsx-protect': 'BlockOutlined',
  'xlsx-unprotect': 'BlockOutlined',
  'text-encoding': 'FileWordOutlined',
  'xlsx-id-card': 'FileSearchOutlined',
  'xlsx-check-code': 'FileSearchOutlined',
  'xlsx-filter-by-color': 'FileSearchOutlined',
  'pack-zip': 'AppstoreOutlined',
  'unpack-archive': 'AppstoreOutlined',
  'file-hash': 'FileSearchOutlined',
  'file-split': 'SplitCellsOutlined',
  'file-join': 'MergeCellsOutlined',
  'text-tools': 'FileWordOutlined',
  'file-compare': 'FileSearchOutlined',
  'batch-rename': 'FileWordOutlined',
  'file-metadata': 'FileWordOutlined',
  'pdf-extract-pages': 'FilePdfOutlined',
  'pdf-delete-pages': 'ScissorOutlined',
  'merge-sheets': 'MergeCellsOutlined',
  'qr-code': 'AppstoreOutlined',
  'qr-decode': 'FileSearchOutlined',
  'gen-password': 'BlockOutlined',
  'gen-mock-data': 'ThunderboltOutlined',
}

/** **分组配色**：图标色块用它、卡片左沿用它、分组标题也用它。
 *  取色与项目树里同族文件的图标色一致（PDF 橙、图片洋红、表格绿、Word 蓝、PPT 砖红），
 *  这样「工具箱里看到的颜色」与「项目树里看到的颜色」是同一套；生成类没有对应文件族，给紫色。
 *
 *  ⚠️ **收在数据层是为了两端长得一样**（用户口径 2026-10-04「卡片样式和 client 端对齐」）：
 *  官网的工具卡片与客户端用的是同一批色值，各端只负责把它抹到自己的组件上。 */
export const GROUP_COLOR: Record<ToolGroup, string> = {
  pdf: '#fa541c',
  image: '#eb2f96',
  sheet: '#2e9e44',
  word: '#2b579a',
  ppt: '#c43e1c',
  gen: '#722ed1',
}

/** 同色系的**浅底**：只给图标色块用——不拿主色铺整张卡，227 张看着会吵 */
export const GROUP_TINT: Record<ToolGroup, string> = {
  pdf: '#fff2e8',
  image: '#fff0f6',
  sheet: '#f6ffed',
  word: '#f0f5ff',
  ppt: '#fff1f0',
  gen: '#f9f0ff',
}
