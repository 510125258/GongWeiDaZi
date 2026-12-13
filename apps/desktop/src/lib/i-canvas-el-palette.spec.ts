/** 画布元素库那一片的**文案钉子**（`ICanvasPalette` + `ICanvasElIcon`）。
 *
 *  **为什么钉**：`ICanvasPalette` 与 `ReportPalette` 一样，是按种类**拼键**的
 *  （`icanvas.el.${kind}` / `icanvas.lib.group.${cat}`），而 `ReportPalette` 那边栽过两次
 *  ——拼出来的键在语言包里没有时，磁贴上显示的是**键名本身**（"icanvas.el.grid"），
 *  而中文环境里那两个恰好有 `defaultValue` 兜着，只有别的语言才露馅。
 *
 *  **两份都要钉**：客户端内置那份管首次启动的同步渲染，api 种子那份管运行时拉的文案
 *  （见 `apps/client/src/i18n/index.ts` 的 `localCatalog` / `refreshInBackground`）。
 *  只补一份就是同一个词在两种时机下两个样子。
 *
 *  🔴 **口径：语言包与客户端内置那份必须**逐字齐全**；api 种子那一批**开了工就得翻完**
 *  （见下面 `started()`）——这一条是 2026-10-09 补的，起因是一次真实的漂移：
 *  `icanvas.el.bubbles` / `grid` 两份中文包里一份有一份没有，英文种子里更是一个都没有，
 *  于是中文环境看不出来（有 `defaultValue`），**换成英文那两个磁贴印的是中文**。
 *  只钉中文那份的话，这种「英文里少了」永远钉不住——而它才是用户看得见的那个。
 *
 *  ⚠️ **这一条只管元素库用的那几个键**（`icanvas.el.*` / `icanvas.lib.group.*` /
 *  `icanvas.lib.search*`）。ick 右栏还有**一大片**（`icanvas.props.*` 整个属性面板、
 *  `icanvas.tab.*` 四个档名、`icanvas.bg.*` / `icanvas.hf.*` …）在英文种子里压根没开工，
 *  那不是这一条该管的，别看到它绿了就以为英文那半边是全的。
 *
 *  分组那三个键**在测试里写死**（不从 `EL_CATEGORIES` 读）：这是一条**契约**——
 *  改档名是一次要动语言包的改动，不该被一个自动跟着变的断言悄悄放过去。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { I_CANVAS_EL_KINDS } from './i-canvas-model'
import { profileOf } from './i-canvas-kind-profile'
import { SHAPE_DEFS, SHAPE_GROUPS, shapeDefsIn } from './i-canvas-shape'

/** 客户端内置那份（首次启动、还没拉到 api 语言包时用的兜底）——**它必须齐全**，没有「没开工」一说。 */
const BUNDLED = new URL('../i18n/zh-CN.json', import.meta.url)

/** api 种子那一批（运行时拉给客户端的）。**扫目录而不是写死文件名**：以后加了语种就自动进网，
 *  漏一个语种的症状正好就是这一条要防的那种（屏幕上冒中文/冒键名）。 */
const SEED_DIR = new URL('../../../api/src/i18n/seed/locales/', import.meta.url)
const SEEDS = readdirSync(fileURLToPath(SEED_DIR))
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => new URL(f, SEED_DIR))

/** 元素库那几档的**档名**（`icanvas.lib.group.<这个名字>`），写死见文件头。
 *  ⚠️ `shape` 是 2026-10-13（第一百二十八轮）加进来的第四档。 */
const GROUPS = ['content', 'shape', 'answer', 'layout'] as const

function icanvasOf(url: URL): Record<string, unknown> {
  return (JSON.parse(readFileSync(url, 'utf8')) as Record<string, unknown>).icanvas as Record<string, unknown>
}

/** 这个语种**开没开工**：`icanvas` 底下这一小片翻过一条没有。
 *  一条都没翻的（ja-JP/fr-FR/ko-KR 今天就是，整个 `icanvas` 只有一个 `ai`）**不进网**——
 *  那是「整族未翻译」，与「翻了一半漏了几个键」不是一回事，拿这一条去逼它只会逼出一串假红。
 *  ⚠️ 但**只要开了一条**，这一片就得齐全：半份语言包在屏幕上比不翻译更糟（一句英文夹一句中文）。 */
function started(url: URL): boolean {
  const ic = icanvasOf(url)
  const el = (ic?.el ?? {}) as Record<string, unknown>
  const lib = (ic?.lib ?? {}) as Record<string, unknown>
  return Object.keys(el).length > 0 || Object.keys(lib).length > 0
}

/** 要钉的那些「语言包」：内置那份（必齐全）+ 种子里**已开工**的那些。 */
const SOURCES: { url: URL; all: boolean }[] = [
  { url: BUNDLED, all: true },
  ...SEEDS.map((url) => ({ url, all: started(url) })).filter((s) => s.all),
]

describe('画布元素库', () => {
  it('钉的语言包里既有中文那份、也有开工的种子（否则下面两条是在钉空气）', () => {
    // 阴性对照：`started()` 写错（比如路径拼错、读成空对象）时，SOURCES 会缩到只剩内置那一份，
    // 而下面两条照样绿。这一条把「至少钉到了一只种子」当场变成断言。
    const seeds = SOURCES.filter((s) => s.url !== BUNDLED).map((s) => fileURLToPath(s.url).split(/[\\/]/).pop())
    expect(seeds.some((f) => f === 'zh-CN.json')).toBe(true)
    expect(seeds.some((f) => f === 'en-US.json')).toBe(true)
  })

  it('每种元素都有一把名字键，该有的语言包里一个不缺', () => {
    // 按**全部**种类钉（含 `formula`，即使元素库里今天不给它）：老文件里的公式元素照样画得出来，
    // 哪天入口回来时名字也得在——与 `GLYPHS` 那张 `Record<ICanvasElKind, …>` 同一条口径。
    for (const { url } of SOURCES) {
      const el = icanvasOf(url).el as Record<string, string>
      expect(el, url.pathname).toBeTruthy()
      for (const kind of I_CANVAS_EL_KINDS) {
        expect(el[kind], `${url.pathname} 缺 icanvas.el.${kind}`).toBeTruthy()
      }
    }
  })

  it('搜索框那两句 + 四个组名，该有的语言包里一个不缺', () => {
    for (const { url } of SOURCES) {
      const lib = icanvasOf(url).lib as Record<string, unknown>
      expect(lib, url.pathname).toBeTruthy()
      expect(lib.search, `${url.pathname} 缺 icanvas.lib.search`).toBeTruthy()
      expect(lib.searchEmpty, `${url.pathname} 缺 icanvas.lib.searchEmpty`).toBeTruthy()
      const group = lib.group as Record<string, string>
      expect(group, `${url.pathname} 缺 icanvas.lib.group`).toBeTruthy()
      for (const cat of GROUPS) {
        expect(group[cat], `${url.pathname} 缺 icanvas.lib.group.${cat}`).toBeTruthy()
      }
    }
  })

  it('🔴 形状那 24 格的名字（含五小类的组名），该有的语言包里一个不缺', () => {
    // 为什么这一条非有不可：形状那一档是**按变体拼键**的（`icanvas.shape.${variant}`），
    // 与 `icanvas.el.${kind}` 同一种拼法 —— 拼出来的键缺一个，中文环境有 `defaultValue`
    // 兜着看不出来（印的是目录里那份中文），**只有英文环境现形**（印的还是中文）。
    // 24 格 × 3 份语言包 = 72 个可能漏的键，靠人眼是数不过来的。
    const names = SHAPE_DEFS.map((d) => d.variant)
    expect(new Set(names).size).toBe(names.length) // 目录里不许有重名的变体
    for (const { url } of SOURCES) {
      const shape = icanvasOf(url).shape as Record<string, unknown>
      expect(shape, `${url.pathname} 缺 icanvas.shape`).toBeTruthy()
      for (const v of names) {
        expect(shape[v], `${url.pathname} 缺 icanvas.shape.${v}`).toBeTruthy()
      }
      const group = shape.group as Record<string, string>
      expect(group, `${url.pathname} 缺 icanvas.shape.group`).toBeTruthy()
      for (const g of SHAPE_GROUPS) {
        expect(group[g], `${url.pathname} 缺 icanvas.shape.group.${g}`).toBeTruthy()
      }
    }
  })

  it('元素库给的那几种，一种都不少地分进了「内容」那一档', () => {
    // 「加了一种元素、却忘了给它归组」是这一片最容易出的漏，而屏幕上只是**少了一格**
    // ——谁也不会去数。`EL_CATEGORY` 那张表是 `Record<ICanvasElKind, …>`（编译期就要求每种都表态），
    // 这一条钉的是另一半：**元素库给的那份名单**就是屏幕上该有的那几格。
    const els = profileOf('ick').els
    expect(els.length).toBeGreaterThan(0)
    expect(new Set(els).size).toBe(els.length) // 不重
    // 4 种（2026-10-12 用户口径「删除组件中的作答和版面相关内容」之后只剩内容那一档 ——
    // 而 `formula` 更早已并入文字；2026-10-13 第一百二十八轮又补回 **`shape`**：它自成一档，
    // 在元素库里摊成 24 格）。名字写死是**故意的**：元素库增减要是一次能悄悄通过，
    // 这条钉子就没用了。模型侧那 13 种一个都没少 —— 那一半钉在 `i-canvas-kind-profile.spec.ts`。
    // ⚠️ 2026-10-16 加了 **`spacer`（占位件）**（用户：「添加一个类似 irt 的点位组件」→ 确认＝占位组件）
    //    —— 它归**版式**那一档（`EL_CATEGORY.spacer = 'layout'`），所以元素库里会多出「版式」这一组
    expect(els).toEqual(['text', 'table', 'image', 'shape', 'spacer'])
    expect(I_CANVAS_EL_KINDS.length).toBe(14)
  })

  it('🔴 形状那一档摊成的格数：**一种形状一格**（24 种，一格里一个变体）', () => {
    // 「入口形态」是用户 2026-10-13 钉死的三条之一：「一组磁贴，一种形状一格」。
    // 这一条钉的是**摊法**（`ICanvasPalette` 那句 `kinds.flatMap`）：`shape` 这一种 kind
    // 在屏幕上不是一格，是 24 格；少摊一次就少 23 格，而屏幕上只是「那一档空了」。
    const tiles = profileOf('ick').els.flatMap((kind) => (kind === 'shape' ? SHAPE_DEFS.map((d) => d.variant) : [kind]))
    // ⚠️ 判据写成 `String(t)`：摊过之后这个数组的类型里已经**没有**裸的 `shape` 了
    //    （变体那一族不含它），直接比 `t === 'shape'` 编译器会说「这两边不可能相等」
    //    —— 那句话正是这一条的**意思**，但断言得留在运行期，不能靠类型帮忙。
    expect(tiles.filter((t) => String(t) === 'shape')).toHaveLength(0) // 那一个 kind 本身不再单独占一格
    expect(SHAPE_DEFS).toHaveLength(24)
    // 3 格是 `text`/`table`/`image`；2026-10-16 起 **+ `spacer`（占位件）** ⇒ 4 格，再摊出 24 格形状
    expect(tiles).toHaveLength(4 + 24)
    // 五小类各自摊出来的是目录里那一小类（顺序也照目录）—— 与元素库那五个组标题一一对应
    expect(SHAPE_GROUPS.map((g) => shapeDefsIn(g).length)).toEqual([4, 10, 5, 2, 3])
  })
})
