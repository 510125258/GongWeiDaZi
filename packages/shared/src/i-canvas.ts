/** 「i 族」画布文档：`ick`（iCook）—— 后缀与默认几何的**唯一出处**。
 *
 *  ⚠️ 2026-10-09：这一族原来是三件套（`idoc` iWord / `ixls` iExcel / `ippt` iPPT，
 *  用户口径：「把 iWord 改成 iCook，后缀改成 ick；删除 ippt/ixls」，历史的文件不管）。
 *  下面凡是写「三型」的地方都已经按**只剩一型**改过。
 *
 *  **它为什么不并进 `artifact-kinds.ts`**：那张表是**报表那条链的契约**（定义 JSON + 自包含
 *  HTML 快照 + 物化 `.dataset`，靠 `KIND_NAMES` 那个判别位互认，`snapshotExtsOf` 还要按它配对）。
 *  这一族是**另一件事**：一份自包含 HTML 文档就是全部，没有定义、没有物化数据、不配对。
 *  硬塞进去会同时惊动 `test/artifact-kinds.spec.ts` 里那条「族名恒等于 irt」的断言，
 *  而那正是守着存量用户文件的契约——为一件不相干的新事去改它，改对了也没人受益。
 *
 *  **但后缀仍然只有一份**：`artifact-kinds.ts` 的 `HTML_DOC_EXTS` 从这里取（单向依赖，
 *  本文件不反过来 import 它），于是 blob MIME、预览分支、版本渲染、分享分支那四个面
 *  自动跟着认——那四个面漏一个就是**静默空白**，见 `artifact-kinds.ts` 文件头。
 *
 *  名字与后缀**故意不同名**（用户口径 2026-10-07 定的规矩，2026-10-09 改名后照旧）：
 *  菜单上叫 **文档**，落盘是 **`.ick`**。 */

/** 成员。**顺序即「新建」菜单顺序**（2026-10-09 起只剩这一型）。 */
export const I_CANVAS_KINDS = ['ick'] as const;

export type ICanvasKind = (typeof I_CANVAS_KINDS)[number];

/* ⚠️ 2026-10-09：这里原来有一格 `ICanvasIngest`（`tablesOnly` 只画表格块 / `oneBlockPerSlide`
   一块一页）—— 那两条**只服务 iExcel 与 iPPT**，两型随这一轮一起删掉，导入行为回到「不筛块、
   不切页」。识别那条链上的 `ICanvasImportOpts` 一并瘦了身（见 `i-canvas-ocr.ts`）。 */

export interface ICanvasKindDef {
  kind: ICanvasKind;
  /** 「新建」菜单上的名字（`icanvas.new.<kind>` 语言包取不到时的兜底） */
  label: string;
  /** 新建出来的空画布几何（px）。识别进来但拿不到原图尺寸时的兜底。 */
  page: { width: number; height: number };
}

export const I_CANVAS_KINDS_DEF: Record<ICanvasKind, ICanvasKindDef> = {
  // 文档（原 iWord → iCook）：文档/试卷 —— 竖版 A4 比例，字多、公式多；整页按坐标摆，不筛块也不切页
  //  ⚠️ 2026-10-09：界面上这一族**不再叫 iCook**（用户口径：「把新建 iCook 改成新建文档，
  //  右侧面板顶部也显示文档」）。`label` 是**拉不到语言包时的兜底名**，屏上的字来自
  //  `icanvas["new.ick"]` —— 新建菜单那一项与右栏配置面板的头**共用这一个键**，两处一起改。
  ick: {
    kind: 'ick',
    label: '文档',
    page: { width: 1200, height: 1697 },
  },
};

/** 「扩图」：**图类块**四个方向各自的外扩倍数（用户口径 2026-10-07：
 *  「给三个类型的配置加一个扩图，默认值四个方向都为 1.0，用户可以单独修改四个方向」）。
 *
 *  🔴 **1.0 = 原样不扩**。`1.12` 的意思是「这个方向再往外扩该块宽/高的 12%」
 *  （所以整块会变成 `1.24w × 1.16h` 那种量级）。
 *
 *  ⚠️ 这四格**曾经是写死的**（左右各 12%、上下各 8%，即方案 B 的 `PAD_X/PAD_Y`）；
 *  现在交给用户按类型调，**默认四边都是 1.0** —— 也就是默认贴着接口给的框画，
 *  我们不再自带任何偏移。 */
export interface ICanvasImagePad {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** 四边默认值：**都是 1.0 = 不扩**。 */
export const DEFAULT_IMAGE_PAD: ICanvasImagePad = { left: 1, right: 1, top: 1, bottom: 1 };

/** 外扩倍数的**允许区间**。下限 0.5（往里收一半）已经足够表达「框太松」，
 *  上限 3（往外扩两倍）足够表达「图被切得很厉害」；再大就是把邻块整个盖住。 */
const PAD_MIN = 0.5;
const PAD_MAX = 3;

/** 把**存下来的东西**规整成合法的 pad。
 *
 *  ⚠️ 这一层是必须的：值住在 localStorage 里，用户手改、旧版本残留、串类型都可能送进来
 *  非数字 / NaN / 缺项，而它最后会变成裁剪坐标 —— **一个 NaN 就能让整张图消失**（`drawImage` 静默不画）。
 *  所以每一格都：非有限数 → 1.0，然后夹进 [0.5, 3]。 */
export function normalizeImagePad(v: unknown): ICanvasImagePad {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof ICanvasImagePad, unknown>>;
  const one = (x: unknown): number => {
    const n = typeof x === 'number' ? x : Number(x);
    if (!Number.isFinite(n)) return 1;
    return Math.min(PAD_MAX, Math.max(PAD_MIN, n));
  };
  return { left: one(o.left), right: one(o.right), top: one(o.top), bottom: one(o.bottom) };
}

/** 两个 pad 是不是一回事（用来判断「用户改过没有」，避免每次开面板都写一遍 localStorage）。 */
export function sameImagePad(a: ICanvasImagePad, b: ICanvasImagePad): boolean {
  return a.left === b.left && a.right === b.right && a.top === b.top && a.bottom === b.bottom;
}

/** 后缀（**可带前导点**）→ i 族成员；不是则 `undefined`。 *
 *  ⚠️ **返回的是规范化后的那个值（不带点）**，不是把入参原样还回去——这一个字之差真出过事：
 *  客户端的 `extname()` 是带点的，若把入参原样当 kind 存进库，库里就是 `.idoc`；
 *  于是树上那一行印「其他」、右栏也不换岗（`isICanvasKind('.ick')` 为假），**两处都不报错**。
 *  所以这一族对外**只提供这一个判据**：要 kind 就问它、要布尔就用它的结果比 undefined，
 *  不要另写一个「只判真假」的版本——那种函数没法阻止调用方把带点的值当 kind 用。 */
export function iCanvasKindOfExt(ext: string): ICanvasKind | undefined {
  const e = ext.toLowerCase().replace(/^\./, '');
  return (I_CANVAS_KINDS as readonly string[]).includes(e) ? (e as ICanvasKind) : undefined;
}

/** 这个后缀是不是 i 族（带不带点都认）。**注意它只回答真假**——
 *  要拿 kind 请用 `iCanvasKindOfExt`。 */
export function isICanvasExt(ext: string): boolean {
  return iCanvasKindOfExt(ext) !== undefined;
}

/** 按**文件名**判 i 族 */
export function isICanvasName(name: string): boolean {
  const i = name.lastIndexOf('.');
  return i > 0 && isICanvasExt(name.slice(i + 1));
}

/** 按**类型**（树/DB 里存下来的 `kind`）判 i 族。
 *  **它只认不带点的规范形态**——库里存的一律是那个形态，认宽了反而会掩盖上面那种写错的存法。 */
export function isICanvasKind(kind: string): kind is ICanvasKind {
  return (I_CANVAS_KINDS as readonly string[]).includes(kind);
}

/** i 族那一族的全部后缀（供 MIME / 可分享名单派生，**不要手抄第二份**） */
export const I_CANVAS_EXTS: readonly string[] = I_CANVAS_KINDS;
