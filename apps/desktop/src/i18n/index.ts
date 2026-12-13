import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import { DEFAULT_LANG } from '@gongweidazi/shared'
import { setErrorLocale, setErrorTranslator } from '../lib/error'
import type { ReportFilterLabels, ReportSealLabels, ReportToolbarLabels } from '../lib/report-export'
import { CHART_TYPES, COMPONENT_TILES } from '../lib/report-chart-types'
import { REPORT_THEME_NAMES, sharedThemeOf } from '../lib/report-theme'
import zhCN from './zh-CN.json'
import enUS from './en-US.json'

/** 客户端内置语言（当前只需中英文） */
export const SUPPORTED_UI_LANGS = ['zh-CN', 'en-US'] as const
export type UiLang = (typeof SUPPORTED_UI_LANGS)[number]
const LANG_STORAGE_KEY = 'gongweidazi_lang'

/**
 * 语言包存在“组内点号平铺”叶与嵌套并存；载入时统一拍平为顶层键，
 * 配合 keySeparator:false 让 t('tools.xxx')、t('picker.confirm') 都能解析。
 */
export function flattenCatalog(o: Record<string, unknown>, prefix = '', acc: Record<string, string> = {}): Record<string, string> {
  for (const [k, v] of Object.entries(o)) {
    const q = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) flattenCatalog(v as Record<string, unknown>, q, acc)
    else acc[q] = String(v)
  }
  return acc
}

/** 当前 UI 语言：本机偏好优先，否则中文。 */
export function getUiLang(): UiLang {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY)
    if (saved === 'en-US' || saved === 'zh-CN') return saved
  } catch {
    /* ignore */
  }
  return DEFAULT_LANG as UiLang
}

/** 切换 UI 语言：改 i18n、写本机偏好、同步 <html lang>。 */
export async function setUiLang(lang: UiLang): Promise<void> {
  await i18n.changeLanguage(lang)
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang)
  } catch {
    /* ignore */
  }
  document.documentElement.lang = lang
  setErrorLocale(() => i18n.language)
}

/** 初始化 i18n（main.tsx 渲染前 await）。中英文语言包随应用发布，不联网加载。 */
export async function initI18n(): Promise<void> {
  const resources = {
    'zh-CN': { translation: flattenCatalog(zhCN as Record<string, unknown>) },
    'en-US': { translation: flattenCatalog(enUS as Record<string, unknown>) },
  }
  const lng = getUiLang()
  if (!i18n.isInitialized) {
    await i18n.use(initReactI18next).init({
      resources,
      lng,
      fallbackLng: DEFAULT_LANG,
      keySeparator: false,
      nsSeparator: false,
      interpolation: { escapeValue: false },
      returnNull: false,
    })
  } else {
    for (const code of SUPPORTED_UI_LANGS) {
      i18n.addResourceBundle(code, 'translation', resources[code].translation, true, true)
    }
    await i18n.changeLanguage(lng)
  }
  document.documentElement.lang = lng
  // 本地业务错误文案跟随 UI 语言（error.ts 反向注入，避免 i18n↔error 循环依赖）
  setErrorLocale(() => i18n.language)
  setErrorTranslator((key, opts) => i18n.t(key, opts) as string)
}

export { i18n, DEFAULT_LANG }

/** ───── 报表产物的那几份文案 helper：随三族在 2026-10-01 删掉，2026-10-09 恢复编辑器时搬回
 * （源：8e1028a^ 的 i18n/index.ts；演示那一份 deckExportLabels **没搬** —— 那一族已删）。
 * 它们都是**产物生成期注进去**的：产物不发 i18n 运行时，这些词只能在这里取一次。 ───── */

/** 报表 html 产物自带那条工具条上的几个词（`report-export.ts` 的 `ReportToolbarLabels`）。
 *  产物不发 i18n，所以生成时注进去——与 `footer` / `empty` 同一条口径，只是那两样各处不同、
 *  这几样处处相同，于是口径收在这里一份，四个调用点各取一次。
 *  键与预览工具条、设计器共用；语言包缺 key 时按语言兜底（与 `PreviewFullscreenButton` 同一姿态）。 */
export function reportToolbarLabels(): ReportToolbarLabels {
  const zh = (i18n.language || DEFAULT_LANG).toLowerCase().startsWith('zh')
  return {
    // 产物工具条上那排主题：读者在 HTML 里就能换，词与设计器那颗下拉**共用同一批 key**，
    // 两个地方说同一件事就不该有两种叫法。
    // **`custom`（C4）在这一份里，却不一定进产物**：没有自定义主题时 `report-export` 的
    // `themeLabelsOf` 只取预置那几项，这一个键于是根本不出现（多一份主题才多一个名字）。
    // **这一份的名字必须跟着 `REPORT_THEME_NAMES` 走**：漏一个的样子是产物工具条上印出
    // `fresh` 这种键名（中文环境看不出来，因为中文走的是语言包那一份）。
    // **顺序跟着 `report-theme.ts` 的 `REPORT_THEME_NAMES`**（中性 → 蓝 → 青 → 绿 → 黄 →
    //  橙棕 → 红粉 → 紫 → 深色，每族内由浅到深）。它在这儿不驱动任何东西，但三份名单
    //  （这一份、面板那一片、产物那张 `TOOLBAR_LABELS`）并排读时才对得齐——加主题时漏了谁，
    //  肉眼一扫就看出来。
    themes: {
      business: i18n.t('ai.report.theme.business', { defaultValue: zh ? '商务' : 'Business' }),
      vivid: i18n.t('ai.report.theme.vivid', { defaultValue: zh ? '鲜明' : 'Vivid' }),
      muted: i18n.t('ai.report.theme.muted', { defaultValue: zh ? '素雅' : 'Muted' }),
      pastel: i18n.t('ai.report.theme.pastel', { defaultValue: zh ? '粉彩' : 'Pastel' }),
      paper: i18n.t('ai.report.theme.paper', { defaultValue: zh ? '纸白' : 'Paper' }),
      inkwash: i18n.t('ai.report.theme.inkwash', { defaultValue: zh ? '写意' : 'Ink Wash' }),
      ink: i18n.t('ai.report.theme.ink', { defaultValue: zh ? '墨玉' : 'Ink' }),
      glacier: i18n.t('ai.report.theme.glacier', { defaultValue: zh ? '冰蓝' : 'Glacier' }),
      sky: i18n.t('ai.report.theme.sky', { defaultValue: zh ? '天青' : 'Sky' }),
      lake: i18n.t('ai.report.theme.lake', { defaultValue: zh ? '湖蓝' : 'Lake' }),
      sea: i18n.t('ai.report.theme.sea', { defaultValue: zh ? '海蓝' : 'Sea' }),
      azure: i18n.t('ai.report.theme.azure', { defaultValue: zh ? '蔚蓝' : 'Azure' }),
      indigo: i18n.t('ai.report.theme.indigo', { defaultValue: zh ? '靛青' : 'Indigo' }),
      navy: i18n.t('ai.report.theme.navy', { defaultValue: zh ? '藏青' : 'Navy' }),
      celadon: i18n.t('ai.report.theme.celadon', { defaultValue: zh ? '青瓷' : 'Celadon' }),
      billow: i18n.t('ai.report.theme.billow', { defaultValue: zh ? '碧波' : 'Billow' }),
      mint: i18n.t('ai.report.theme.mint', { defaultValue: zh ? '薄荷' : 'Mint' }),
      fresh: i18n.t('ai.report.theme.fresh', { defaultValue: zh ? '清新' : 'Fresh' }),
      peacock: i18n.t('ai.report.theme.peacock', { defaultValue: zh ? '孔雀' : 'Peacock' }),
      deepgreen: i18n.t('ai.report.theme.deepgreen', { defaultValue: zh ? '墨绿' : 'Deep Green' }),
      bamboo: i18n.t('ai.report.theme.bamboo', { defaultValue: zh ? '竹青' : 'Bamboo' }),
      olive: i18n.t('ai.report.theme.olive', { defaultValue: zh ? '橄榄' : 'Olive' }),
      sage: i18n.t('ai.report.theme.sage', { defaultValue: zh ? '艾绿' : 'Sage' }),
      lime: i18n.t('ai.report.theme.lime', { defaultValue: zh ? '柠檬' : 'Lime' }),
      turmeric: i18n.t('ai.report.theme.turmeric', { defaultValue: zh ? '姜黄' : 'Turmeric' }),
      champagne: i18n.t('ai.report.theme.champagne', { defaultValue: zh ? '香槟' : 'Champagne' }),
      khaki: i18n.t('ai.report.theme.khaki', { defaultValue: zh ? '卡其' : 'Khaki' }),
      apricot: i18n.t('ai.report.theme.apricot', { defaultValue: zh ? '杏黄' : 'Apricot' }),
      warm: i18n.t('ai.report.theme.warm', { defaultValue: zh ? '暖阳' : 'Warm' }),
      oat: i18n.t('ai.report.theme.oat', { defaultValue: zh ? '燕麦' : 'Oat' }),
      camel: i18n.t('ai.report.theme.camel', { defaultValue: zh ? '驼色' : 'Camel' }),
      latte: i18n.t('ai.report.theme.latte', { defaultValue: zh ? '奶咖' : 'Latte' }),
      cocoa: i18n.t('ai.report.theme.cocoa', { defaultValue: zh ? '可可' : 'Cocoa' }),
      dousha: i18n.t('ai.report.theme.dousha', { defaultValue: zh ? '豆沙' : 'Rosewood' }),
      pomegranate: i18n.t('ai.report.theme.pomegranate', { defaultValue: zh ? '石榴' : 'Pomegranate' }),
      wine: i18n.t('ai.report.theme.wine', { defaultValue: zh ? '酒红' : 'Wine' }),
      rose: i18n.t('ai.report.theme.rose', { defaultValue: zh ? '绯樱' : 'Rose' }),
      rosegold: i18n.t('ai.report.theme.rosegold', { defaultValue: zh ? '玫瑰' : 'Rose Gold' }),
      coral: i18n.t('ai.report.theme.coral', { defaultValue: zh ? '珊瑚' : 'Coral' }),
      peach: i18n.t('ai.report.theme.peach', { defaultValue: zh ? '蜜桃' : 'Peach' }),
      magenta: i18n.t('ai.report.theme.magenta', { defaultValue: zh ? '梅红' : 'Magenta' }),
      rouge: i18n.t('ai.report.theme.rouge', { defaultValue: zh ? '胭脂' : 'Rouge' }),
      violetblue: i18n.t('ai.report.theme.violetblue', { defaultValue: zh ? '青莲' : 'Mauve' }),
      violet: i18n.t('ai.report.theme.violet', { defaultValue: zh ? '紫藤' : 'Violet' }),
      grape: i18n.t('ai.report.theme.grape', { defaultValue: zh ? '葡萄' : 'Grape' }),
      lilac: i18n.t('ai.report.theme.lilac', { defaultValue: zh ? '丁香' : 'Lilac' }),
      mulberry: i18n.t('ai.report.theme.mulberry', { defaultValue: zh ? '绛紫' : 'Mulberry' }),
      lotus: i18n.t('ai.report.theme.lotus', { defaultValue: zh ? '藕荷' : 'Lotus' }),
      forest: i18n.t('ai.report.theme.forest', { defaultValue: zh ? '松林' : 'Forest' }),
      abyss: i18n.t('ai.report.theme.abyss', { defaultValue: zh ? '深海' : 'Abyss' }),
      screen: i18n.t('ai.report.theme.screen', { defaultValue: zh ? '夜幕' : 'Nightfall' }),
      midnight: i18n.t('ai.report.theme.midnight', { defaultValue: zh ? '午夜' : 'Midnight' }),
      starry: i18n.t('ai.report.theme.starry', { defaultValue: zh ? '星空' : 'Starry' }),
      nocturne: i18n.t('ai.report.theme.nocturne', { defaultValue: zh ? '夜紫' : 'Nocturne' }),
      ember: i18n.t('ai.report.theme.ember', { defaultValue: zh ? '余烬' : 'Ember' }),
      ingot: i18n.t('ai.report.theme.ingot', { defaultValue: zh ? '暗金' : 'Ingot' }),
      graphite: i18n.t('ai.report.theme.graphite', { defaultValue: zh ? '石墨' : 'Graphite' }),
      obsidian: i18n.t('ai.report.theme.obsidian', { defaultValue: zh ? '玄墨' : 'Obsidian' }),
      dusk: i18n.t('ai.report.theme.dusk', { defaultValue: zh ? '暮色' : 'Dusk' }),
      // **AI 画廊那 96 套**（2026-10-17 起 irt 用同一份）：名字是**数据**（共享表里的
      // 中/英两档），不走语言包——加一套主题只改共享那张表，这里自动跟着长。
      ...Object.fromEntries(
        REPORT_THEME_NAMES.map((n) => {
          const t = sharedThemeOf(n)
          return [n, t ? (zh ? t.name : t.nameEn) : n]
        }),
      ),
      // 自定义这颗：运行时语言包还没加载时 `t` 可能给空串（i18next 的 returnEmptyString），
      // 兜底词必须自己兜住——否则产物工具条上会印一个空白项。
      custom:
        i18n.t('ai.report.theme.custom', { defaultValue: zh ? '自定义' : 'Custom' }) ||
        (zh ? '自定义' : 'Custom'),
    },
    themeMenu: i18n.t('ai.report.theme.menu', { defaultValue: zh ? '主题' : 'Theme' }),
    fullscreen: i18n.t('preview.fullscreen', { defaultValue: zh ? '全屏' : 'Fullscreen' }),
    exitFullscreen: i18n.t('preview.exitFullscreen', { defaultValue: zh ? '退出全屏' : 'Exit fullscreen' }),
    paged: i18n.t('ai.report.design.view.paged', { defaultValue: zh ? '分页' : 'Paged' }),
    // 「瀑布」改成「连续」（用户口径 2026-10-17：「把瀑布改成连续」）：与「编辑视角」里那档
    // （`editView.flow` = 连续视图）同一个词 —— 同一个形态在两个地方不能叫两个名字
    flow: i18n.t('ai.report.design.view.flow', { defaultValue: zh ? '连续' : 'Continuous' }),
    // 类型名 → 名字：**左栏调色板怎么念它，这里就怎么念**（`ReportPalette` 用的就是这两个 key），
    // 于是抽屉里那几块的小标题与用户在图里给自己卡片起的名字是同一个词——不新造一套命名。
    // 39 个图型 + 7 个组件全装进来，是因为**哪几个用得着要到生成期才知道**（只有真被 `members`
    // 引用到的那几个会进产物，见 `drillTitlesOf`）；这一份只是「能查到的名字」，不是「要背的负担」。
    // 某个语言缺这几个 key 时 i18next 会走 `fallbackLng`（内置 zh-CN），所以最后那个
    // `defaultValue` 只在「连 zh-CN 都没有这个 key」时才露出来（新图型忘了补语言包）。
    types: {
      // 组件那几块走 `palette.*`、39 个图型走 `chart.*`——两份名单各有各的真源
      // （`COMPONENT_TILES` / `CHART_TYPES`），这里只负责把它们念出来。
      ...Object.fromEntries(
        COMPONENT_TILES.map((type) => [type, i18n.t(`ai.report.design.palette.${type}`, { defaultValue: type })]),
      ),
      ...Object.fromEntries(
        CHART_TYPES.map((type) => [type, i18n.t(`ai.report.design.chart.${type}`, { defaultValue: type })]),
      ),
    },
  }
}

/** 报表**产物**（导出 / 分享 / AI 落盘）那条工具条的文案。
 *
 *  🔴 **2026-10-18 起不再带「打印」那颗键**（用户口径：「irt 产物中不要有打印按钮」）——
 *  产物打开后读者要用浏览器打印就自己 Ctrl+P；工具条上不摆一颗 `window.print()` 的键。
 *  预览那一帧本来就用 `reportToolbarLabels()`，现在两边是同一份文案。
 *  ⚠️ 这颗键的**生成能力**还留在 `report-export` 的 `ReportToolbarLabels.print` 里（那个面
 *  明确要给时才传），但产物这条路不再传它。 */
export function reportArtifactLabels(): ReportToolbarLabels {
  return reportToolbarLabels()
}

/** 报表产物里那条筛选栏要的那几个词（`report-export.ts` 的 `ReportFilterLabels`）。
 *  同 `reportToolbarLabels`：产物不发 i18n，生成时注进去。
 *  `disabled` 是方案第八节那条降级告知——读者浏览器解不开 gzip 时**必须说出来**，
 *  不能让筛选器点了没反应。 */
export function reportFilterLabels(): ReportFilterLabels {
  const zh = (i18n.language || DEFAULT_LANG).toLowerCase().startsWith('zh')
  return {
    title: i18n.t('ai.report.filter.title', { defaultValue: zh ? '筛选' : 'Filters' }),
    all: i18n.t('ai.report.filter.all', { defaultValue: zh ? '全部' : 'All' }),
    blank: i18n.t('ai.report.filter.blank', { defaultValue: zh ? '（空）' : '(blank)' }),
    dateStart: i18n.t('ai.report.filter.dateStart', { defaultValue: zh ? '开始日期' : 'Start date' }),
    dateEnd: i18n.t('ai.report.filter.dateEnd', { defaultValue: zh ? '结束日期' : 'End date' }),
    // 产物日历弹层**底部那两颗**（左「今天」右「清空」）。与上面那两句同一条通道：产物不发
    // i18n 运行时，生成时注进去。`today` 落的是**正在编的那一端**，见 report-export 的 pickDay。
    today: i18n.t('ai.report.filter.today', { defaultValue: zh ? '今天' : 'Today' }),
    clear: i18n.t('ai.report.filter.clear', { defaultValue: zh ? '清空' : 'Clear' }),
    // `{n}` 由产物那边的 syncBar 就地替换（它没有 i18n 运行时，只有这几个词）
    selected: i18n.t('ai.report.filter.selected', { defaultValue: zh ? '已选 {n} 项' : '{n} selected' }),
    // 日历的月份名/星期名由产物用 Intl 现算，所以只把语言标识递过去，不搬 24 条翻译
    locale: i18n.language || DEFAULT_LANG,
    // Intl 不管「一周从哪天起」，而这在中文与英文里不是一个答案（周一 / 周日）
    weekStart: zh ? 1 : 0,
    noMatch: i18n.t('ai.report.filter.noMatch', { defaultValue: zh ? '无匹配数据' : 'No matching data' }),
    // 表尾合计那一行首格。**不是协议字段**：写进 ReportComponent 的话，AI 会拿它猜的语言把
    // 界面文案写进文档，而文档是五台渲染器共用的（与 noMatch 同一条）
    totals: i18n.t('ai.report.totals', { defaultValue: zh ? '合计' : 'Total' }),
    // 分组小计那一行首格，**模板**（`{name}` 换成组值）。写成模板而不是两格（一格写值一格写
    // 「小计」），是因为语序随语言变：中文是「华东 小计」、英文是「East subtotal」。同 `totals`，
    // 不进协议。
    subtotal: i18n.t('ai.report.subtotal', { defaultValue: zh ? '{name} 小计' : '{name} subtotal' }),
    // 对比卡那四个表头（T3）+ 指标卡那句达成率（§22.9 G3）。同 `totals`/`subtotal`：**不是协议
    // 字段**——写进 `ReportComponent` 的话，AI 会拿它猜的语言把界面文案写进文档，而文档是五台
    // 渲染器共用的。作者要改「对照」那一列的名字，走的是 `compare.baseline.label`（那是**数据**：
    // 这一列比的是什么）；`rate` 则在指标卡上只出现在达成率那一行（没开达成率就一个字都不印）。
    compare: {
      cur: i18n.t('ai.report.compare.cur', { defaultValue: zh ? '本期' : 'Current' }),
      base: i18n.t('ai.report.compare.base', { defaultValue: zh ? '对照' : 'Baseline' }),
      diff: i18n.t('ai.report.compare.diff', { defaultValue: zh ? '差额' : 'Diff' }),
      pct: i18n.t('ai.report.compare.pct', { defaultValue: zh ? '差额率' : 'Diff %' }),
      rate: i18n.t('ai.report.compare.rate', { defaultValue: zh ? '达成率' : 'Achievement' }),
      share: i18n.t('ai.report.compare.share', { defaultValue: zh ? '占比' : 'Share' }),
    },
    // 表内搜索那两句（T6 的 `table.search`）。同 `totals`/`compare`：**不是协议字段**——
    // 写进 `ReportComponent` 的话，AI 会拿它猜的语言把界面文案写进文档。
    search: i18n.t('ai.report.search', { defaultValue: zh ? '搜索…' : 'Search…' }),
    searchNone: i18n.t('ai.report.searchNone', { defaultValue: zh ? '没有匹配的行' : 'No matching rows' }),
    // 分页条上那句条数（2026-09-26）。**与上面那句同一条通道、同一个理由**（不是协议字段）。
    // 唯一的差别是它是**模板**（`{n}` 换成行数）——`{n}` 走调用方自己的 `.replace`，不是 i18next
    // 的 `{{}}`：这一族（`ReportFilterLabels`）在产物运行时里没有 i18n 运行时可用。
    rowsTotal: i18n.t('ai.report.rowsTotal', { defaultValue: zh ? '共 {n} 条' : '{n} rows' }),
    // 分页条上「每页几行」（2026-09-26）。与上一句同一条通道、同一个理由（不是协议字段）；
    // 差别是它**不需要运行时替换**——每页几行不随翻页变，生成期写死即可。
    pageSize: i18n.t('ai.report.pageSize', { defaultValue: zh ? '每页 {n} 条' : '{n} per page' }),
    frozen: i18n.t('ai.report.filter.frozen', {
      defaultValue: zh ? '此源不随筛选变化' : 'Not affected by filters',
    }),
    // 作者**主动**关掉「跟随筛选条件」那张卡的角标（方案 §5.4）。与上面那句**复用同一条通道、
    // 同一处渲染，但必须是另一句话**：`frozen` 说的是「这份源没能物化」，对一张作者有意弃权的卡
    // 是错的话——读者会去查数据源，而那儿什么毛病都没有。措辞上也要分得开：主语是**作者**。
    frozenParams: i18n.t('ai.report.filter.frozenParams', {
      defaultValue: zh ? '作者设成不跟筛选' : 'Author: ignores filters',
    }),
    frozenParamsNote: i18n.t('ai.report.filter.frozenParamsNote', {
      defaultValue: zh ? '作者把这张卡设成了不跟随筛选条件。' : 'The author set this card not to follow the filters.',
    }),
    // 明细表的角标（T5）。同样的通道、同样的位置，第三句话：上面两句一句讲「源坏了」、
    // 一句讲「作者故意定死」，这句讲「这张表出的就是导出那一刻的原始行」——三条理由互不相同，
    // 能做的事也不同（前两条要去改配置，这条本来就是这样）。
    detail: i18n.t('ai.report.filter.detail', { defaultValue: zh ? '明细（导出时冻结）' : 'Detail (frozen at export)' }),
    detailNote: i18n.t('ai.report.filter.detailNote', {
      defaultValue: zh
        ? '明细表出的是原始行，导出时就已经取好了——它不随上面的筛选栏变化。要跟着筛选变，把这张表的形态切回「汇总」。'
        : 'A detail table shows raw rows captured at export time, so it does not follow the filter bar above. Switch the table back to “Summary” to make it follow.',
    }),
    // 产物里那条面包屑栏上的几个词（方案 §6.1）。**产物不发 i18n 运行时**，所以这几个词
    // 与上面那几件一样是在生成期注进去的；栏本身是自绘的胶囊，不加图标字体、不引库。
    drill: {
      back: i18n.t('ai.report.drill.back', { defaultValue: zh ? '上一层' : 'Up one level' }),
      clear: i18n.t('ai.report.drill.clear', { defaultValue: zh ? '清除' : 'Clear' }),
      noData: i18n.t('ai.report.drill.noData', { defaultValue: zh ? '未包含下钻数据' : 'No drill-down data' }),
      // 一次重画实测过了预算才出现的那句（方案 §9 判据 4）。**不是「点了没反应」的道歉**：
      // 它出现在读者按下之前（首屏那次重画就把这份产物的量级量出来了），说的是这条路要等多久
      slow: i18n.t('ai.report.drill.slow', { defaultValue: zh ? '下钻较慢' : 'Drill-down is slow' }),
      close: i18n.t('ai.report.drill.close', { defaultValue: zh ? '关闭' : 'Close' }),
      // 面包屑的**头一格**（2026-09-23）：点它回到未下钻的样子。容器头那行也用它，所以
      // 「怎么回到首页」在画布与容器里是同一个词
      home: i18n.t('ai.report.drill.home', { defaultValue: zh ? '首页' : 'Home' }),
    },
    // 联动收窄条那几个词（T10）。与面包屑那几条同一条通道（生成期注进产物），但**说的不是一件事**：
    // 面包屑记「走到第几层」，这条栏记「拿哪一格当条件」——所以它多一句 `label` 说明这几枚是什么，
    // 少了它读者只看见一排「地区：华东 ✕」，认不出那是自己刚点出来的、也认不出点 ✕ 会撤销什么。
    // C3（2026-09-25）多值之后多一句「怎么多选」：那半句写在 `label` 里（见 `NarrowLabels` 那段），
    // 按住 Ctrl 那一下点的正是卡片上的格子，产物里没有第二处能挂这句话。
    narrow: {
      label: i18n.t('ai.report.narrow.label', {
        defaultValue: zh ? '联动收窄（按住 Ctrl 点别的格子可多选）' : 'Narrowed by (Ctrl+click to add more)',
      }),
      clear: i18n.t('ai.report.narrow.clear', { defaultValue: zh ? '清除全部收窄' : 'Clear all narrowing' }),
      removeOne: i18n.t('ai.report.narrow.removeOne', { defaultValue: zh ? '取消这一个取值' : 'Remove this value' }),
    },
    // 跳转参数条那两个词（D2.4）。与 `narrow` 同一族：都在工具条那条「读者压着的条件」栏里，
    // 但说的不是一件事——收窄是「我点的这一格把别的卡筛窄了」，跳转是「我从**那一页**跳过来、
    // 这一页被它筛着」。所以它必得多一句「从哪儿来」，而且那句必须带**页名**：筛选栏里看不到
    // 这条参数（它是页级的），除此之外没有任何东西说得清这一页为什么少了几行。
    jump: {
      from: i18n.t('ai.report.jump.from', { defaultValue: zh ? '从『{page}』带过来的' : 'From “{page}”' }),
      clear: i18n.t('ai.report.jump.clear', { defaultValue: zh ? '撤掉这条跳转条件' : 'Remove this jump condition' }),
    },
    disabled: i18n.t('ai.report.exportFilterDisabled', {
      defaultValue: zh
        ? '此浏览器不支持筛选：筛选栏照常显示默认数据，但拨动不会生效。换用新版 Chrome / Edge / Safari 打开即可。'
        : 'This browser cannot filter: the bar shows the default data, but changing it has no effect. Open in a current Chrome / Edge / Safari.',
    }),
  }
}

/** 要口令的那份产物，**引导页**上那几个词（§7 E1b.2，`report-export.ts` 的 `ReportSealLabels`）。
 *  与 `reportFilterLabels` / `reportToolbarLabels` 同一条通道：产物不发 i18n 运行时，
 *  这几个词是生成期注进去的。
 *
 *  与那一族唯一的差别：**这一页要在解密之前就能看**，所以它连产物那套 `baseCss` 都用不上
 *  （那在密文里），样式是引导页自己带的一小段。 */
export function reportSealLabels(): ReportSealLabels {
  const zh = (i18n.language || DEFAULT_LANG).toLowerCase().startsWith('zh')
  return {
    // 标题**不含报表名**：这份文件的意义就是「没口令的人看不了」，名字也不必白给
    title: i18n.t('ai.report.seal.title', { defaultValue: zh ? '加密报表' : 'Encrypted report' }),
    prompt: i18n.t('ai.report.seal.prompt', {
      defaultValue: zh ? '这份报表已加密，请输入打开口令' : 'This report is encrypted. Enter the passphrase to open it.',
    }),
    open: i18n.t('ai.report.seal.open', { defaultValue: zh ? '打开' : 'Open' }),
    wrong: i18n.t('ai.report.seal.wrong', { defaultValue: zh ? '口令不对，请重试' : 'Wrong passphrase, try again' }),
    // 密文那段本身不全（被截断 / 手改坏）：与「口令不对」分开说，否则用户会一直重试一个
    // 根本不可能对的口令（见 `sealRuntimeSource` 那三个 kind）
    broken: i18n.t('ai.report.seal.broken', {
      defaultValue: zh ? '这份文件的加密数据不完整，无法打开' : 'The encrypted data in this file is incomplete and cannot be opened.',
    }),
    unsupported: i18n.t('ai.report.seal.unsupported', {
      defaultValue: zh
        ? '此浏览器不支持解密（没有 crypto.subtle），换用新版 Chrome / Edge / Safari 打开即可'
        : 'This browser cannot decrypt (no crypto.subtle). Open it in a current Chrome / Edge / Safari.',
    }),
    // 引导页的 `<html lang>`：决定系统字体的回退与断行（与筛选栏那份 locale 同值同源）
    locale: i18n.language || DEFAULT_LANG,
  }
}

