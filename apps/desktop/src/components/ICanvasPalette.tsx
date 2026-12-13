/** 画布右栏「组件」那一档：**加元素**那一片（13 种）——ick 这一族的**名单适配器**。
 *
 *  **机械不在这里**：一格一格的磁贴、顶上那只搜索框、那条不画的宽度尺（以及三个尺寸常量）都在
 *  `TilePalette` 里，与报表那一族共用一份（用户口径 2026-10-09：「ick组件改成和irt一样的」——
 *  两块设计器的组件面板从此是同一套排版、同一只搜索框）。这一份只剩**ick 那一层**：
 *  名单从哪儿来（`profileOf('ick').els`，按 `EL_CATEGORY` 分堆 —— 2026-10-12 起**只剩「内容」
 *  那一堆**，见下面那条口径）、名字怎么翻
 *  （`icanvas.el.*`）、图标怎么画（`ICanvasElIcon`）、点一下怎么加到画布上（三条路，见 `add`）。
 *
 *  **与 `ReportPalette` 是同一个位置上的两份**（那一份在 `ReportPalette.tsx`）：它们长得像，
 *  但**不该合成一份**——两族的名单位置不同（报表是 `COMPONENT_TILES` + 45 种图型，这里今天只剩
 *  3 种元素）、点一下做的事也不同（报表交给 `onAdd`，这里自己落元素、还要认「选中了题目块」）。
 *
 *  🔴 **2026-10-12 用户口径：「删除组件中的作答和版面相关内容」** —— 拿掉的是**入口**，
 *  那九种元素（填空/选项组/涂卡区 ＋ 线条/格线/装订栏/形状/页码/水印）在模型、渲染、属性面板、
 *  导出、老文件里**一个都没动**。名单那一处不在本文件里（在 `lib/i-canvas-kind-profile.ts` 的
 *  `HIDDEN_FROM_PALETTE`）—— 这一片只管画。
 *  能合的那一半（排版）已经在 `TilePalette` 里了。
 *
 *  ⚠️ **这一片整个就是那个滚动区**（与 irt 那一档逐字相同）：根上带着 `flex:1 1 auto` +
 *  `minHeight:0`（`TilePalette` 自己给的），滚动与内边距由调用方那句 `style` 给。
 *  **外面不要再套 `.pf-scroll`**：两个滚动区套起来会有两条滚动条，而屏幕上只是「这一档滚不动」。
 */
import { useCallback, useMemo, type CSSProperties } from 'react'
import { App } from 'antd'
import { useTranslation } from 'react-i18next'
import { EL_CATEGORIES, EL_CATEGORY, EL_CATEGORY_COLOR, ICanvasElIcon, ICanvasShapeIcon, elIconColor, type ICanvasElCat } from './ICanvasElIcon'
import { ICON_W, TilePalette, type TileGroup, type TileRow } from './TilePalette'
import { I_CANVAS_EL_SPECS, type ICanvasEl, type ICanvasElKind, type ICanvasShapeEl, type ICanvasShapeVariant, type ICanvasTableEl } from '../lib/i-canvas-model'
// 形状那一族的目录（**一格一种形状**，见下面 `groups` 那一段）
import { SHAPE_DEFS, SHAPE_GROUP_CN, SHAPE_GROUPS, shapeDefOf, shapeDefsIn } from '../lib/i-canvas-shape'
import { profileOf } from '../lib/i-canvas-kind-profile'
import { addChild, addEl, findEl, newElement } from '../lib/i-canvas-doc'
import { fitImageBox, pickImageFile } from '../lib/i-canvas-image'
import { contentGeometryOf } from '../lib/i-canvas-hf'
import { appendSpotFor } from '../lib/i-canvas-flow'
import { TABLE_DEFAULT_PAD, anchorAt, cellBoxOf, csOf, gridOf, rsOf } from '../lib/i-canvas-table'
import type { ICanvasEdit } from '../lib/use-i-canvas-doc'

/** 三个档名兜底用的中文（与 `icanvas.lib.group.*` 那份一致）。写成 `Record<ICanvasElCat, …>`：
 *  **加一档而这里没表态就编译不过**——正是 `GLYPHS` / `EL_CATEGORY` 用的那个手法。
 *  ⚠️ 2026-10-12 起「作答」「版面」两档一件都不给（见文件头那条口径），这两条兜底因此
 *  **暂时画不出来**；留着是因为这张表是三档齐全的 `Record`，而档位本身没删（哪天入口回来
 *  还得有个兜底）。 */
const GROUP_FALLBACK: Record<ICanvasElCat, string> = {
  content: '内容',
  shape: '形状',
  answer: '作答',
  layout: '版面',
}

/** **形状那一档再分五小类**（用户口径 2026-10-13：五小类、24 种）。
 *
 *  为什么 24 格还要再分：一档 24 格 = 8 行，而「直线」与「流程·判定」排在同一片里读不出层次；
 *  Word 的形状库也是按小类分 galleries 的。组名走 `icanvas.shape.group.*`，兜底那份中文
 *  **住在目录里**（`SHAPE_GROUP_CN`）—— 右栏那个变体下拉的分组标题读的是同一份，
 *  两处各写一张表迟早会印成两种字。
 *  ⚠️ 这是**元素库分组**（怎么摆），与 `EL_CATEGORY`（哪种元素归哪一档）不是一回事：
 *  形状在档位上仍只有一档（`EL_CATEGORY.shape = 'shape'`），它是**一档摊成五组**。 */

/** **把刚落到「末尾」的那一件带进视野**（用户口径 2026-10-12：「点击组件直接**追踪**到末尾」）。
 *
 *  为什么非有这一步：落点从「页中心」改成「末尾」之后，新件会落在**这一页的最下面** ——
 *  而用户多半正看着页面上半截（尤其在长卷上），屏幕上就是「点了一下，什么也没看见」；
 *  再遇上**空文字**那种本来就不落 DOM 的件（`drawsNothing`，见 `lib/i-canvas-rich.ts`），
 *  连个框都看不见。`page` 顺延到下一页那一半由编辑器现成的翻页器那条接住，
 *  这里接的是**同一页内**往下那一截。
 *
 *  🔴 **已经整件看得见就一个像素都不动**（与「翻页器」那条同一口径：露着一条边就说明
 *  他正看着那儿，别动）—— 每点一下都硬滚一下，会把用户正在看的地方甩走。
 *  🔴 只按**下沿**对齐：追加永远是往下的，把下沿带进来就是「跟到最后」；上沿对齐会在
 *  「下沿被切掉一截」时反而往上滚。那件比视口还高时也只保证下沿（罕见：追加的都是素件）。
 *  ⚠️ 几何**拿纸面的屏幕框 ＋ `zoom` 算**，不查那件自己的 DOM：空文字件压根没有节点。 */
function followToBottom(page: number, y: number, h: number, zoom: number) {
  const host = document.querySelector<HTMLElement>('.ice-viewport')
  const paper = host?.querySelector<HTMLElement>(`.ice-paper[data-page="${page}"]`)
  if (!host || !paper) return
  const hr = host.getBoundingClientRect()
  const pr = paper.getBoundingClientRect()
  const top = pr.top + y * zoom
  const bottom = top + h * zoom
  if (top >= hr.top + 8 && bottom <= hr.bottom - 8) return
  host.scrollTop += bottom - hr.bottom + 24
}

export function ICanvasPalette({ edit, style }: { edit: ICanvasEdit; style?: CSSProperties }) {
  const { t, i18n } = useTranslation()
  const { message } = App.useApp()

  /** 名单：`profileOf` 那张表给哪几种（**顺序即组内顺序**，ick 这一型全给，只除了已并入文字的
   *  公式）。这个数组来自模块级那张表，**引用是稳的**——`allNames` 那个 `useMemo` 靠这一点。 */
  const kinds = profileOf(edit.kind).els

  /** 尺子上的名字：**全量**（不筛），语言一换跟着换。`useMemo` 只为打字时不重算——清单里用的
   *  是**同一句话**（都走下面那个 `labelOf`），两处必须同源，否则尺子白量（`TilePalette`
   *  的 `RULER` 那段）。 */
  const labelOf = useCallback(
    (kind: ICanvasElKind) => t(`icanvas.el.${kind}`, { defaultValue: I_CANVAS_EL_SPECS[kind].fallback }),
    [t, i18n.language],
  )
  /** 形状那一格的名字：`icanvas.shape.<变体>`，兜底用目录里那份中文（见 `ICanvasShapeDef.cn`）。 */
  const shapeLabelOf = useCallback(
    (variant: ICanvasShapeVariant) => t(`icanvas.shape.${variant}`, { defaultValue: shapeDefOf(variant).cn }),
    [t, i18n.language],
  )
  /** 尺子上的名字：**全量**。⚠️ 形状那一档在屏幕上摊成 24 格（下面 `groups` 里摊的），
   *  尺子也得跟着摊 —— 只放一个「形状」的话，最长那个名字（「直角三角形」那一档）
   *  量不到，左轨宽度会按「形状」两个字定，那几格只有省略号。 */
  const allNames = useMemo(
    () => kinds.flatMap((kind) => (kind === 'shape' ? SHAPE_DEFS.map((d) => shapeLabelOf(d.variant)) : [labelOf(kind)])),
    [kinds, labelOf, shapeLabelOf],
  )

  const m = edit.model
  // **读不出模型就什么都不画**（调用方那句三元已挡过一道，这里是第二道）：下面三条插入路径
  // 句句都在往模型上写。
  if (!m) return null

  /** **图片**那一格用它（插在**当前页**版心正中，见 `insertImage`）。
   *  ⚠️ 用 `contentGeometryOf`（**让过位**的那份）：页眉页脚占了地方，插图就该落在剩下的版心正中，
   *  而不是按「名义版心」居中、结果一半压在页脚里。
   *  ⚠️ 其余十二型的落点与尺寸**都在 `appendSpotFor` 里算**（连同「落在哪一页」）——
   *  这里再算一份的话，屏幕上就会出现「件落在第 2 页、尺寸按第 1 页量的」。 */
  const geo = contentGeometryOf(m, edit.page)

  /** **选中的那一格**（没选格 = 左上那一格）：角标 + 那一格**内容区**的盒子。
   *  ⚠️ 画布上点一格（`ICanvasEditor` 的命中测试）与右栏那张小网格写的是**同一份** `edit.cellSel`
   *  —— 两个入口一份真相，别各算一份。
   *  🔴 **Ctrl 多选之后落点认 `ranges[0]`**（＝**手上最新那一块**的左上一格，见
   *  `toggleCellRange` 那一段）：多块时「加到哪一格」总得挑一格 —— 挑用户最后点的那一块
   *  才跟手感一致（挑第 0 块的话，点完远处那一格再按元素库会落回最早那一块）。 */
  const cellSpotOf = (target: ICanvasTableEl) => {
    const sel = edit.cellSel?.tableId === target.id ? edit.cellSel : null;
    const first = sel?.ranges[0];
    const at = first ? anchorAt(target, first.r0, first.c0) : null;
    const r = at?.r ?? 0;
    const c = at?.c ?? 0;
    const cell = gridOf(target)[r]?.[c];
    return { r, c, sel, box: cell ? cellBoxOf(target, r, c, csOf(cell), rsOf(cell)) : { x: 0, y: 0, w: target.w, h: target.h } };
  };

  /** **往选中的格子里加一件**（选中表格时三条路都走它）。坐标从**那一格的内容区**起算、
   *  `y` 给格底 ⇒ 格内流把它接在后面。
   *  🔴 加完必须把**格选区补回来**：`edit.select([child.id])` 会顺手清掉它（那一条守卫在
   *  `use-i-canvas-doc` 的 `select` 里）—— 不补的话连着往同一格里加第二件时，第二件会跑回
   *  左上角，而屏幕上只表现为「加错格了」，一声不响。 */
  const addIntoCell = (target: ICanvasTableEl, kind: ICanvasElKind, w: number, h: number, seed: Partial<ICanvasEl> = {}) => {
    const { r, c, sel, box } = cellSpotOf(target);
    const child = newElement(kind, target.page, TABLE_DEFAULT_PAD, Math.max(0, box.h), {
      ...seed,
      w: Math.max(40, Math.min(box.w - TABLE_DEFAULT_PAD * 2, w)),
      h,
    } as never);
    edit.edit(addChild(m, target.id, child, { r, c }));
    edit.select([child.id]);
    if (sel) edit.setCellSel(sel);
  };

  /** **图片那一格走另一条路**：先选图、按原图比例算框，再插。
   *  直接 `newElement('image', …)` 的话 `src` 是空的，而空 src 什么都不画 ——
   *  「点了『图片』，画布上什么也没发生」（症状与理由见 `lib/i-canvas-image.ts` 文件头）。 */
  const insertImage = async () => {
    try {
      const picked = await pickImageFile()
      if (!picked) return // 取消：什么都不插（别留一个空图元素在版面上）
      // 🔴 **选中表格（或某一格）时缩进那一格里**：与其余十二型走同一套落点，不然
      //    「选着一格点图片」会把图插到**页面正中**，而用户的意图明明写在那格上。
      // 🔴 **格选区优先于「选中的那件」**：刚往一格加完一件之后，选中是**那一件**
      //    （`addIntoCell` 里那次 `select`），而那一格**还亮着** —— 只看 `selected[0]`
      //    的话「选着一格连点两下图片」第二张会跑到页面正中。与下面 `add` 同一条。
      const target = findEl(m, edit.cellSel?.tableId ?? '') ?? findEl(m, edit.selected[0] ?? '');
      if (target?.kind === 'table') {
        const { box } = cellSpotOf(target);
        const fit = fitImageBox(
          picked.w,
          picked.h,
          Math.round(Math.max(40, box.w - TABLE_DEFAULT_PAD * 2)),
          Math.round(Math.max(40, box.h - TABLE_DEFAULT_PAD * 2)),
        );
        addIntoCell(target, 'image', fit.w, fit.h, { src: picked.src });
        return;
      }
      // 缩到**版心**里：最多占版心宽 3/4、版心高 1/2 —— 整幅铺满会压掉已有的题
      const box = fitImageBox(picked.w, picked.h, Math.round(geo.contentW * 0.75), Math.round(geo.contentH * 0.5))
      const spot = {
        page: edit.page,
        x: Math.round(geo.margin.left + (geo.contentW - box.w) / 2),
        y: Math.round(geo.margin.top + (geo.contentH - box.h) / 2),
      }
      const el = newElement('image', spot.page, spot.x, spot.y, { w: box.w, h: box.h, src: picked.src } as never)
      edit.edit(addEl(m, el))
      edit.select([el.id])
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  /** 加进**格子里**那一格用多大（页面上那一趟的尺寸由 `appendSpotFor` 算，见它）。
   *  ⚠️ 形状按**变体**取（一档一个数，见 `lib/i-canvas-shape.ts`）；其余照旧走库表。 */
  const cellSizeFor = (kind: ICanvasElKind, variant?: ICanvasShapeVariant) =>
    kind === 'shape' ? shapeDefOf(variant).size : I_CANVAS_EL_SPECS[kind].size

  /** **点一下 = 往画布上加一件**（从 `CanvasElLibrarySection` 原样搬过来的三条路）。
   *
   *  `seed` 是**这一格自己的初始值**（第一百二十八轮加的）：形状那一档一格一种形状，
   *  点哪格就得先知道是哪一种 —— `variant` 走 `seed` 进去，尺寸也跟着按变体算。
   *  其余每一种都不传 `seed`，走法与从前逐字节相同。 */
  const add = (kind: ICanvasElKind, seed: Partial<ICanvasEl> = {}) => {
    if (kind === 'image') {
      void insertImage()
      return
    }
    const variant = kind === 'shape' ? (seed as Partial<ICanvasShapeEl>).variant : undefined
    // 🔴 **选中表格时往表里加**（加进**选中的那一格**，没选格就是左上那一格）——
    //    不这么做的话「选中一张表再点元素库」会把东西加到页面上，那不是用户要的。
    // 🔴 **格选区排在最前**：`addIntoCell` 加完会把选中换成**刚加的那一件**（并把格选区
    //    补回来），所以「选着一格连点两下『文字』」时第二件只看 `selected[0]` 就会落到
    //    页面正中 —— 而那一格**还亮着**，界面上说有、行为上说没有。
    const target = findEl(m, edit.cellSel?.tableId ?? '') ?? findEl(m, edit.selected[0] ?? '')
    if (target?.kind === 'table') {
      const sz = cellSizeFor(kind, variant)
      addIntoCell(target, kind, sz.w, sz.h, seed)
      return
    }
    // **追加到「末尾」**：这一页阅读次序最后那一件的正下方（装不下就往后顺延一页）——
    // 一句口径全在 `appendSpotFor` 里（用户口径 2026-10-12：「组件库中点击组件要追加到
    // 画布最后边」／「点击组件直接追踪到末尾」）。**落点不再取页中心**。
    const spot = appendSpotFor(m, kind, edit.page, variant)
    // 🔴 **顺延到别的页时，当前页要跟着走**：不然翻页器还停在第 1 页、蓝框也在第 1 页上，
    //    而新件落在第 2 页 —— 屏幕上就是「点了一下，什么也没看见」。
    //    （再往后那一步「那一页整页滚进视野」是编辑器现成的一条，见 `ICanvasEditor` 里那个 effect。）
    if (spot.page !== edit.page) edit.setPage(spot.page)
    const el = newElement(kind, spot.page, spot.x, spot.y, { ...seed, w: spot.w, h: spot.h })
    edit.edit(addEl(m, el))
    edit.select([el.id])
    // **跟过去**（「追踪到末尾」的另一半）：整件已经看得见就不动，见 `followToBottom` 文件头。
    followToBottom(spot.page, spot.y, spot.h, edit.zoom)
  }

  /** 分组：**组的顺序、组的成员都从 `EL_CATEGORY` 那一张表来**（见 `ICanvasElIcon` 文件头），
   *  这里只负责把名字翻出来（`icanvas.lib.group.*`）。一组一件都没有时整组收掉——空组只会留下
   *  一个孤零零的组标题。**2026-10-12 起正好用上这一条**：作答/版面两档一个成员都没有
   *  （名单那一处见 `lib/i-canvas-kind-profile.ts`）⇒ 整组收起，元素库只剩「内容」一组。
   *  ⚠️ `defaultValue` **不能省**（`ReportPalette` 那边就因为不给兜底栽过两次）：语言包是按
   *  「客户端内置一份 + api 种子一份」两处维护的（见 `i-canvas-el-palette.spec.ts`），两份里
   *  少哪一份、或者这份语言包还没同步到容器里时，不给兜底的 `t()` 会把**键名本身**印在磁贴上
   *  ——中文环境看不出来（中文这儿有兜底），只有别的语言才现形。 */
  /** 一格普通的元素（一种 kind 一格）。 */
  const elRow = (kind: ICanvasElKind): TileRow => ({
    id: kind,
    label: labelOf(kind),
    icon: <ICanvasElIcon kind={kind} size={ICON_W} />,
    onPick: () => add(kind),
    // 悬停提示的底色 = 这枚图标自己的颜色（同 `ReportPalette`，见 `elIconColor`）
    tipColor: elIconColor(kind),
  })

  /** 一格形状（**一种形状一格**，用户口径 2026-10-13：「一组磁贴，一种形状一格」）。
   *  🔴 点下去**先钉住是哪一种**（`seed.variant`）—— 磁贴上画的是圆角矩形，落下来就得是圆角矩形。
   *  ⚠️ `id` 带 `shape:` 前缀：`TileRow.id` 要当 React 的 key，而形状这一族的变体名与 `kind`
   *  同处一个数组里（`rect` / `line` 这种名字恰巧也不与 kind 撞，但别赌这件事）。 */
  const shapeRow = (variant: ICanvasShapeVariant): TileRow => ({
    id: `shape:${variant}`,
    label: shapeLabelOf(variant),
    icon: <ICanvasShapeIcon variant={variant} size={ICON_W} />,
    onPick: () => add('shape', { variant }),
    tipColor: EL_CATEGORY_COLOR.shape,
  })

  const groups: TileGroup[] = EL_CATEGORIES.flatMap((cat) => {
    const inCat = kinds.filter((kind) => EL_CATEGORY[kind] === cat)
    if (!inCat.length) return []
    const out: TileGroup[] = []
    const plain = inCat.filter((k) => k !== 'shape')
    if (plain.length) {
      out.push({ id: cat, title: t(`icanvas.lib.group.${cat}`, { defaultValue: GROUP_FALLBACK[cat] }), rows: plain.map(elRow) })
    }
    // 形状那一档摊成五小类（见 `SHAPE_GROUP_CN`）：一档 24 格、八行摞在一起读不出层次。
    if (inCat.includes('shape')) {
      for (const sg of SHAPE_GROUPS) {
        out.push({
          id: `shape:${sg}`,
          title: t(`icanvas.shape.group.${sg}`, { defaultValue: SHAPE_GROUP_CN[sg] }),
          rows: shapeDefsIn(sg).map((d) => shapeRow(d.variant)),
        })
      }
    }
    return out
  })

  return (
    <TilePalette
      groups={groups}
      names={allNames}
      searchPlaceholder={t('icanvas.lib.search', { defaultValue: '搜索元素' })}
      emptyText={t('icanvas.lib.searchEmpty', { defaultValue: '没有匹配的元素' })}
      style={style}
    />
  )
}
