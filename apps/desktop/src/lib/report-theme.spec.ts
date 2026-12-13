/** 报表主题单测。
 *
 *  这张表要满足两条互相拉扯的要求：**默认观感零变化**（business 逐字等于改造前那份硬编码），
 *  以及 **主题只换颜色**（换一套主题，版面与几何一个字都不许动）。前者用一组写死的字面量钉住，
 *  后者用「把所有颜色抹掉后两段 HTML 必须逐字相同」来钉——比逐条列尺寸常量严谨得多：
 *  将来谁往主题里塞了字号或内边距，那条断言立刻红。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { REPORT_THEMES as SHARED_THEMES, themesByGroup as sharedThemesByGroup } from '@gongweidazi/shared'
import {
  COLOR_RE,
  CUSTOM_THEME_NAME,
  DEFAULT_SHARED_THEME,
  LEGACY_THEME_NAMES,
  PALETTE_MAX,
  REPORT_THEMES,
  REPORT_THEME_NAMES,
  THEME_SLOTS,
  artifactThemeName,
  customThemeOf,
  editorThemeName,
  extraThemeOfDoc,
  normalizeColor,
  reportTheme,
  resolveTheme,
  slotColorOf,
  themeNameOf,
  themeOfDoc,
} from './report-theme'
import { reportToolbarLabels } from '../i18n'
import { snapshotHtml, themeVarsCss, type ReportRuntime, type SnapshotValues } from './report-export'
import type { DatasetQueryResult, ReportCustomTheme, ReportDoc } from './office-client'

/** 桩运行时。真 Pico 里那 149 个 `--pico-*` 缺省值本身不带业务色，也不随我们的主题变，
 *  所以桩与真品在这里是等价的 —— 本文件要看的只有「我们喂进去的色」。
 *  用桩还顺带保证了下面「抹色后逐字相同」比较的是**我们的**渲染面，而不是 Pico 源码。 */
const RUNTIME: ReportRuntime = {
  echarts: 'var echarts={init:function(){return {setOption:function(){},resize:function(){}}}};',
  pico: '/*pico-stub*/',
  alpine: '/*alpine-stub*/',
  tablesort: '/*tablesort-stub*/',
}

const RESULT: DatasetQueryResult = {
  ok: true,
  columns: [
    { name: '区域', role: 'dimension' },
    { name: '销售金额合计', role: 'measure' },
  ],
  rows: [
    ['华东', 600],
    ['华南', 900],
  ],
  rowCount: 2,
}

const VALUES: SnapshotValues = { c1: RESULT, k1: RESULT }

function report(theme?: string): ReportDoc {
  return {
    version: '1.0',
    report: theme ? { name: '销售月报', theme } : { name: '销售月报' },
    dataSources: [{ id: '数据', datasetId: 'ds-1' }],
    pages: [
      {
        id: 'p1',
        title: '经营概览',
        components: [
          { id: 'k1', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } },
          { id: 'c1', type: 'chart', layout: { x: 0, y: 2, w: 12, h: 6 }, data: { query: {} }, chart: { type: 'line' } },
        ],
      },
    ],
  }
}

/** 带自定义主题（C4）的那一份。`over` 是逐格覆盖，`theme` 是定义里那个**退居二线**的预置名。 */
function custom(
  over: ReportCustomTheme['overrides'] = {},
  base = 'business',
  theme = 'business',
): ReportDoc {
  const doc = report(theme)
  doc.report.customTheme = { base, overrides: over }
  return doc
}

/** sidecar 落盘校验那份主题名单（`report_schema.THEMES`）。
 *
 *  从前这里钉的是**颜色**的跨语言镜像——报表还能导出 xlsx 时，sidecar 那份渲染器自带一张
 *  `_THEMES`，两边各自渲染、没有共用代码绑得住。那一面随 Excel 导出一起退役了，颜色只剩
 *  本模块一份。但**名字这一层**仍要两边一致：面板给得出的主题若不在落盘名单里，
 *  保存时就是 BAD_THEME。 */
function pyThemeNames(): string[] {
  // 从**本文件**起算，不从 cwd：换谁跑（包内、还是仓库根一次性跑全部）都指得到
  const src = readFileSync(
    new URL('../../src-tauri/resources/office-service/office_service/report_schema.py', import.meta.url),
    'utf8',
  )
  const at = src.indexOf('THEMES = {')
  expect(at).toBeGreaterThan(0)
  const open = src.indexOf('{', at)
  return [...src.slice(open + 1, src.indexOf('}', open)).matchAll(/"([^"]*)"/g)].map((m) => m[1])
}

describe('跨语言主题名单镜像（sidecar 的 report_schema.py）', () => {
  it('同一批主题名（共享 96 + 老 59；client 多一个少一个都会存不进去）', () => {
    expect(pyThemeNames().sort()).toEqual([...LEGACY_THEME_NAMES, ...REPORT_THEME_NAMES].sort())
  })
})

/** 把所有颜色抹成同一枚占位符：剩下的就是版面本身。
 *  十六进制与 rgb()/rgba() 都得抹——悬停那层主色淡底是**按主题主色现算**的 rgba，
 *  只抹 hex 的话三套主题会在那儿各留一个不同的数，这条判据就假红了。
 *  只吃颜色函数本身，不吃尾随的长度：`box-shadow: 0 0 0 3px rgba(...)` 里的 3px 得留下，
 *  它正是这条判据要守的东西。 */
const stripColors = (s: string) => s.replace(/#[0-9a-fA-F]{3,8}\b/g, '#C').replace(/\brgba?\([^)]*\)/g, '#C')

/** 抹色前的干扰只有两处，都不是渲染面：
 *  1) `window.__REPORT_SNAPSHOT__` 把报表定义本身内联进去了（含 theme 名字）——剥掉它。
 *  2) **颜色开关**：深色主题（夜幕 / 松林）要写 `data-theme="dark"` 与 `color-scheme: dark`。这两样
 *     本身就是颜色（它们只决定 Pico 自带控件的底色），不是版面，抹平了这条判据才仍然说的是
 *     「字号/行高/内边距/页宽不受主题影响」——那正是它要守的东西。 */
const renderSurface = (html: string) =>
  stripColors(html.replace(/window\.__REPORT_SNAPSHOT__ = .*/g, ''))
    .replace(/data-theme="[^"]*"/g, 'data-theme="X"')
    // 产物现在**自带每一套主题**（读者在工具条上拨），所以「哪一套」这件事只剩两个记号：
    // `<html>` 上那个属性与运行时那个名字。比「版面与几何」时把它们一并抹平——抹掉之后四份
    // 逐字相同，恰恰说明主题一个尺寸都没碰。
    .replace(/data-report-theme="[^"]*"/g, 'data-report-theme="X"')
    .replace(/var THEME_NAME = "[^"]*"/g, 'var THEME_NAME = "X"')
    // 主题那排按钮上「当前是这套」的勾也随之不同。它是**状态**不是几何，比版面时一并抹平。
    .replace(/aria-pressed="(true|false)"/g, 'aria-pressed="X"')
    // 主题那颗按钮上印着**当前这套的名字**（商务 / 鲜明 / 素雅 / 夜幕 …），也随主题不同。
    // 它是**文案**不是几何，比版面时一并抹平。
    .replace(/(data-theme-label>)[^<]*/g, '$1X')
    .replace(/color-scheme: (light|dark)/g, 'color-scheme: X')

describe('主题表', () => {
  /** **96 套 AI 主题**（2026-10-17）：数据与顺序都直接取共享表，与 AI 画廊逐条同序。
   *  老 59 套仍留在渲染表里（老报表解析用），但不在选择器上。 */
  it('96 套共享主题，顺序即 AI 画廊顺序', () => {
    const sharedIds = SHARED_THEMES.map((t) => t.id)
    expect(REPORT_THEME_NAMES).toEqual(sharedIds)
    expect(REPORT_THEME_NAMES).toHaveLength(96)
    expect(DEFAULT_SHARED_THEME).toBe(sharedIds[0])
    // 整张渲染表 = 共享 96 + 老 59
    expect(Object.keys(REPORT_THEMES).sort()).toEqual([...LEGACY_THEME_NAMES, ...REPORT_THEME_NAMES].sort())
  })

  /** 共享 96 套的名字是**数据**（中英双语）；老主题与自定义仍在语言包里。 */
  it('共享主题的名字中英都非空；老主题与自定义仍在两份语言包里', () => {
    for (const theme of SHARED_THEMES) {
      expect(theme.name.trim(), theme.id).not.toBe('')
      expect(theme.nameEn.trim(), theme.id).not.toBe('')
    }
    const packs = [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]
    for (const url of packs) {
      const json = JSON.parse(readFileSync(url, 'utf8')) as unknown
      for (const n of [...LEGACY_THEME_NAMES, CUSTOM_THEME_NAME]) {
        expect(String(at(json, `ai.report.theme.${n}`) ?? '').trim(), `${url.pathname} ${n}`).not.toBe('')
      }
    }
  })

  /** 产物工具条的兜底名字表也要一套不落（漏了就在产物工具条上印键名）。
   *  共享 96 套的标签由数据现拼，所以不再扫源码文本，直接问生成的那一份。 */
  it('产物工具条的兜底名字表也一套不落', () => {
    const labels = reportToolbarLabels().themes
    for (const n of [...REPORT_THEME_NAMES, CUSTOM_THEME_NAME]) {
      expect(String(labels[n] ?? '').trim(), n).not.toBe('')
      expect(labels[n], n).not.toBe(n)
    }
  })

  it('认不出的名字、缺省、null 一律回落 business（不报错：颜色认不出来不该炸在渲染路径上）', () => {
    for (const bad of [undefined, null, '', 'neon', 42, {}]) {
      expect(themeNameOf(bad)).toBe('business')
      expect(reportTheme(bad)).toBe(REPORT_THEMES.business)
    }
    expect(themeNameOf('vivid')).toBe('vivid')
    expect(themeNameOf('screen')).toBe('screen')
    expect(themeOfDoc({ report: { theme: 'muted' } })).toBe(REPORT_THEMES.muted)
    expect(themeOfDoc(null)).toBe(REPORT_THEMES.business)
  })

  /** 改造前那一份硬编码（EC / BASE_CSS / report-image 的 C）。改动这里必须是有意识的。 */
  it('business 逐字等于改造前的硬编码——默认观感零变化', () => {
    expect(REPORT_THEMES.business.ec).toEqual({
      tick: '#8c8c8c',
      legend: '#595959',
      axisLine: '#d9d9d9',
      split: '#f0f0f0',
      palette: ['#1677ff', '#13c2c2', '#52c41a', '#faad14', '#722ed1', '#fa8c16', '#eb2f96', '#f5222d', '#a0d911', '#1d39c4'],
    })
    expect(REPORT_THEMES.business.page).toEqual({
      bg: '#f5f5f5',
      text: '#262626',
      // 2026-10-16：新增的**标题色**那一档（卡片头大标题读它）—— 取值先与正文色一致 ⇒ 观感零变化
      title: '#262626',
      muted: '#8c8c8c',
      cardBg: '#ffffff',
      cardBorder: '#f0f0f0',
      rowBorder: '#f5f5f5',
      headBg: '#fafafa',
    })
    expect(REPORT_THEMES.business.tone).toEqual({ good: '#52c41a', warn: '#faad14', bad: '#cf1322' })
  })

  /** 色阶只上**底色**、不动字色（见 `report-format.ts` 的 `columnStyles`），所以两端必须待在
   *  **字色的另一侧**：浅色主题的字是深的、色阶取浅；深色主题（大屏）反过来。取反了就是
   *  「浅字压浅底」，读不出来——这里用相对亮度把这条判据钉住（原先只断言了格式，等于没钉）。 */
  const luma = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  it('色阶两端都待在字色的另一侧（浅主题取浅、深主题取深），且两端不同', () => {
    for (const name of REPORT_THEME_NAMES) {
      const [lo, hi] = REPORT_THEMES[name].scale
      expect(lo).toMatch(/^#[0-9a-f]{6}$/i)
      expect(hi).toMatch(/^#[0-9a-f]{6}$/i)
      expect(lo).not.toBe(hi)
      const dark = !!REPORT_THEMES[name].dark
      for (const c of [lo, hi]) {
        expect(dark ? luma(c) : 1 - luma(c), `${name} ${c}`).toBeLessThan(0.5)
      }
    }
  })

  it('深色主题的底色确实比字暗（共享的科技/暗色组 + 老 11 套）', () => {
    for (const n of ['tech-deepspace', 'tech-terminal', 'dark-midnight', 'edu-blackboard']) {
      expect(REPORT_THEMES[n].dark, n).toBe(true)
    }
    for (const n of ['forest', 'abyss', 'screen', 'midnight', 'starry', 'nocturne', 'ember', 'ingot', 'graphite', 'obsidian', 'dusk']) {
      expect(REPORT_THEMES[n].dark, n).toBe(true)
    }
    const darks = [...REPORT_THEME_NAMES, ...LEGACY_THEME_NAMES].filter((n) => REPORT_THEMES[n].dark)
    expect(darks.length).toBeGreaterThan(11)
    for (const n of darks) {
      const p = REPORT_THEMES[n].page
      expect(luma(p.bg), n).toBeLessThan(luma(p.text))
      expect(luma(p.cardBg), n).toBeLessThan(luma(p.text))
    }
  })
})

describe('主题流到 HTML 快照', () => {
  it('没写 theme 的老报表与显式 business 渲染面逐字相同', () => {
    const bare = renderSurface(snapshotHtml(report(), VALUES, RUNTIME, { footer: '快照' }))
    const biz = renderSurface(snapshotHtml(report('business'), VALUES, RUNTIME, { footer: '快照' }))
    expect(bare).toBe(biz)
  })

  it('business 快照里仍是原来那几个字面量（CSS 与图表 option 都算）', () => {
    const html = snapshotHtml(report('business'), VALUES, RUNTIME, { footer: '快照' })
    for (const c of ['#f5f5f5', '#262626', '#8c8c8c', '#fafafa', '#f0f0f0', '#1677ff']) {
      expect(html).toContain(c)
    }
  })

  /** 读起来与从前不同了，是因为**做法变了**：从前一份产物只带一套主题，换主题＝重出文件；
   *  现在四套的值都在同一份文件里（读者能当场拨），作者选的这套只是「默认用哪个」。所以这里
   *  钉的不再是「两份文件色板不同」，而是「这份文件默认用的是它那套」——属性、运行时那个名字、
   *  以及首屏那次烘进标记里的取色，三处一起看。 */
  it('换主题真的换了色', () => {
    const biz = snapshotHtml(report('business'), VALUES, RUNTIME)
    const muted = snapshotHtml(report('muted'), VALUES, RUNTIME)
    expect(muted).not.toBe(biz)
    expect(biz).toContain('data-report-theme="business"')
    expect(muted).toContain('data-report-theme="muted"')
    expect(muted).toContain('var THEME_NAME = "muted"')
    // 各套的值各归各的块：读者拨到哪套，取到的就是哪套的色。
    // 老主题（muted/business）已不在选择器上，但它们**当前用着时**仍会带自己那一块。
    expect(muted).toContain(`--page-text: ${REPORT_THEMES.muted.page.text};`)
    expect(muted).toContain(`--page-text: ${SHARED_THEMES[0].text};`)
    // 共享那 96 套的色都在同一份文件里（读者拨得回去）——这是新做法的要求，不是漏出去的
    expect(muted).toContain(`--accent: ${SHARED_THEMES[0].accent};`)
  })

  /** `data-theme` 管的是 **Pico 自带控件**的底色（深色产物里就是筛选栏那几个 `<select>`）。
   *  深色主题不换它的话，浅壳配深底，字色与底色当场反过来。 */
  it('深色主题把 data-theme 与 color-scheme 一起换掉', () => {
    for (const n of ['screen', 'forest'] as const) {
      const html = snapshotHtml(report(n), VALUES, RUNTIME)
      expect(html, n).toContain('data-theme="dark"')
      expect(html, n).toContain('color-scheme: dark;')
    }
    expect(snapshotHtml(report('business'), VALUES, RUNTIME)).toContain('data-theme="light"')
    expect(snapshotHtml(report('business'), VALUES, RUNTIME)).toContain('color-scheme: light;')
  })

  /** 硬约束的机器判据：主题**只换颜色**。 */
  it('五十九套主题抹掉颜色后逐字相同——版面与几何不受主题影响', () => {
    const stripped = REPORT_THEME_NAMES.map((n) =>
      renderSurface(snapshotHtml(report(n), VALUES, RUNTIME, { footer: '快照' })),
    )
    // **逐套都过一遍**（不再是写死三个下标）：加主题时不必回来改这一条，
    // 而新那一套只要碰了尺寸，它自己那一行就红了 —— 红的那句带名字。
    for (let i = 1; i < stripped.length; i++) {
      expect(stripped[i], REPORT_THEME_NAMES[i]).toBe(stripped[0])
    }
    // 顺带确认抹色没把这段比成两个空串：版面常量必须还在（长图高度就是按这几个量出来的）
    expect(stripped[0]).toContain('padding: 12px')
    expect(stripped[0]).toContain('grid-auto-rows: 48px')
    expect(stripped[0]).toContain('font: 14px/1.57')
    // 抹色也没把页与页之间那一格的几何吃掉——12（不出页名）与 24（出页名）两条分流，
    // 加页名下方那 12，正是这条判据要守的
    expect(stripped[0]).toContain('.flow .page + .page { margin-top: 12px; }')
    expect(stripped[0]).toContain('.flow.named .page + .page { margin-top: 24px; }')
    expect(stripped[0]).toContain('.ptitle { width: fit-content; margin: 0 auto 12px;')
  })
})

/** 只剥掉内联的那份定义（它本身含 `customTheme`），颜色与版面**一个字节都不动**。
 *  「没有自定义主题的产物逐字不变」这条判据要与它一致：定义变了不算，产物变了才算。 */
const noDef = (html: string) => html.replace(/window\.__REPORT_SNAPSHOT__ = .*/g, '')

/** sidecar 那份槽表（`report_schema.THEME_SLOTS`）。与 `pyThemeNames` 同一路数：
 *  面板按 client 这一份铺、落盘按 sidecar 那一份校验，漂了的样子是「改得了、存不进去」。 */
function pyThemeSlots(): string[] {
  const src = readFileSync(
    new URL('../../src-tauri/resources/office-service/office_service/report_schema.py', import.meta.url),
    'utf8',
  )
  const at = src.indexOf('THEME_SLOTS = (')
  expect(at).toBeGreaterThan(0)
  const open = src.indexOf('(', at)
  return [...src.slice(open + 1, src.indexOf(')', open)).matchAll(/"([^"]*)"/g)].map((m) => m[1])
}

/** 面板上那个驼峰键名规则（`ReportSettingsModal.slotKey`）：`ec.tick` → `ecTick`。
 *  这里**另写一遍**是故意的——共用同一份实现的话，「面板查得到那句话」这条断言就成了同义反复。
 *  键名里不能留点：i18next 拿点当层级分隔符，`slot.page.bg` 会被读成三级。 */
const slotKey = (slot: string) => slot.replace(/\.(\w)/g, (_: string, c: string) => c.toUpperCase())

/** 按点分路径取一层（语言包就是普通嵌套对象）。 */
function at(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], obj)
}

describe('自定义主题（C4）', () => {
  it('槽表与 sidecar 那份逐字一致（顺序也算）', () => {
    expect(pyThemeSlots()).toEqual([...THEME_SLOTS])
    expect(THEME_SLOTS).toHaveLength(16)
  })

  /** `THEME_SLOTS` 是**运行时**的闭集，少写一个 tsc 不报（数组比联合类型宽不允许、窄则不报，
   *  而这里两端都是 `ThemeSlot`——漏掉一个只是这个数组短一格）。这条从另一头兜住：
   *  每一个槽在每一套主题上都取得到颜色，取不到的当场红。 */
  it('16 个槽在四套预置上全都取得到颜色（都是颜色，没有字号行高那种格子）', () => {
    for (const name of REPORT_THEME_NAMES) {
      for (const slot of THEME_SLOTS) {
        const v = slotColorOf(REPORT_THEMES[name], slot)
        const ok = Array.isArray(v) ? v.length > 0 && v.every((c) => COLOR_RE.test(c)) : COLOR_RE.test(v)
        expect(ok, `${name} ${slot}`).toBe(true)
      }
    }
  })

  it('normalizeColor：三位展成六位、大小写拉平，认不出的一律 undefined', () => {
    expect(normalizeColor('#ABC')).toBe('#aabbcc')
    expect(normalizeColor('  #A1B2C3 ')).toBe('#a1b2c3')
    expect(normalizeColor('#a1b2c3')).toBe('#a1b2c3')
    // 八位**刻意不认**：这 16 个槽在下游每一处都被当成不透明色（色阶插值 / 数据条 rgba /
    // 产物里的悬停色 / PPTX 的 RGBColor 全是六位尺子），收下八位就会在那儿被静默丢掉
    expect(normalizeColor('#a1b2c3d4')).toBeUndefined()
    expect(normalizeColor('#a1b2')).toBeUndefined()
    expect(normalizeColor('#a1b2c3d')).toBeUndefined()
    expect(normalizeColor('rgb(1,2,3)')).toBeUndefined()
    expect(normalizeColor('red')).toBeUndefined()
    expect(normalizeColor('')).toBeUndefined()
    expect(normalizeColor(42)).toBeUndefined()
    expect(normalizeColor(undefined)).toBeUndefined()
  })

  it('resolveTheme：base 覆盖 theme、逐格覆盖生效、没覆盖的格仍跟着 base', () => {
    const t = resolveTheme(
      custom(
        { 'page.bg': '#123456', 'ec.palette': ['#000000'], scale: ['#111111', '#222222'] },
        'muted', // base
        'business', // theme：退居二线
      ),
    )
    expect(t.page.bg).toBe('#123456')
    expect(t.ec.palette).toEqual(['#000000'])
    expect(t.scale).toEqual(['#111111', '#222222'])
    expect(t.page.text).toBe(REPORT_THEMES.muted.page.text) // base 说了算
    expect(t.ec.tick).toBe(REPORT_THEMES.muted.ec.tick) // 没覆盖的格仍是 base 的
    expect(t.ec.palette).toHaveLength(1) // 覆盖是整槽替掉，不是并进去
  })

  /** 抄漏一层就会**永久污染** `REPORT_THEMES`——那次自定义之后，换了张报表颜色还在，重启才好。 */
  it('解析出来的是副本：就地改它碰不到预置，一格都不许写回 REPORT_THEMES', () => {
    const before = JSON.stringify(REPORT_THEMES)
    const t = resolveTheme(custom({}, 'vivid'))
    t.ec.palette[0] = '#000000'
    t.page.bg = '#000000'
    t.scale[0] = '#000000'
    t.tone.good = '#000000'
    expect(JSON.stringify(REPORT_THEMES)).toBe(before)
    expect(REPORT_THEMES.vivid.ec.palette[0]).toBe('#6d28d9')
    expect(REPORT_THEMES.vivid.page.bg).toBe('#eef1f8')
  })

  it('认不出的槽、不合格的值一律丢掉（认得出几格算几格，不在渲染路径上炸）', () => {
    // 入参刻意放宽成任意字符串：槽名的闭集是**协议**那一层的事（`ThemeSlot` 联合类型），
    // 而这里要验的正是「盘上那份未受信任的 JSON 里冒出个不认识的槽名时怎么办」。
    const over = (o: Record<string, string | string[]>) => {
      const doc = report('vivid')
      doc.report.customTheme = { base: 'neon', overrides: o } as unknown as ReportCustomTheme
      return doc
    }
    const c = customThemeOf(
      over({
        'page.bg': 'red', // 不是颜色
        'page.fontSize': '14px', // 根本没有这一格
        scale: ['#111111'], // 色阶恰好 2 个
        'ec.palette': [], // 色板至少 1 个
        'tone.good': ['#123456'], // 单色槽给了个数组
      }),
    )
    expect(c?.base).toBe('business') // 野名字回落 business
    expect(c?.overrides).toEqual({})
    expect(resolveTheme(over({}))).toEqual(REPORT_THEMES.business)
    // 色板最多 `PALETTE_MAX` 色（与 sidecar 的 `THEME_LIST_LEN` 同一个值）：超了整槽丢掉
    const pal = (n: number) => over({ 'ec.palette': Array.from({ length: n }, () => '#123456') })
    expect(customThemeOf(pal(PALETTE_MAX + 1))?.overrides).toEqual({})
    expect(customThemeOf(pal(PALETTE_MAX))?.overrides['ec.palette']).toHaveLength(PALETTE_MAX)
  })

  it('customTheme 缺省 / 不是对象 / 是数组：一律当没有（回落 theme）', () => {
    for (const bad of [undefined, null, '#fff', 42, ['page.bg'], { overrides: { 'page.bg': '#123456' } }]) {
      const doc = report('vivid')
      if (bad !== undefined) (doc.report as { customTheme?: unknown }).customTheme = bad
      // 最后那个「只有 overrides 没有 base」：`customThemeOf` 认它（base 回落 business），
      // 但它已经**不是**「没有自定义」——所以只钉前五个
      if (bad === undefined || bad === null || typeof bad !== 'object' || Array.isArray(bad)) {
        expect(customThemeOf(doc), String(bad)).toBeUndefined()
        expect(themeOfDoc(doc)).toBe(REPORT_THEMES.vivid)
        expect(artifactThemeName(doc)).toBe('vivid')
      }
    }
  })

  /** 「点进去又点出来」在产物上不留痕迹：进了自定义模式却一格没改时，解析出来的与定义里那个
   *  `theme` 所指的预置**逐格相同**，于是不多带那一块、读者工具条上也不多出一个空选项。 */
  it('进了自定义模式却一格没改：产物逐字节不变、也没有第五个选项', () => {
    const bare = noDef(snapshotHtml(report('business'), VALUES, RUNTIME, { footer: '快照' }))
    const entered = noDef(snapshotHtml(custom({}, 'business', 'business'), VALUES, RUNTIME, { footer: '快照' }))
    expect(entered).toBe(bare)
    expect(entered).not.toContain('"custom"')
    expect(entered).not.toContain(':root[data-report-theme="custom"]')
  })

  /** **`base` 能单独换**（面板上那颗「基础主题」下拉，换它不动已改过的格），所以判据不能是
   *  「改没改过格子」——那会让产物照 `theme` 那个名字取色：同一次导出，HTML 一份商务色、
   *  PNG/PDF 一份素雅色。颜色对不对这件事只能问颜色。 */
  it('只换基础主题、一格没改：产物也得跟着换（HTML 与 PNG/PDF 不许各画一套）', () => {
    const onlyBase = custom({}, 'muted', 'business')
    expect(artifactThemeName(onlyBase)).toBe(CUSTOM_THEME_NAME)
    expect(extraThemeOfDoc(onlyBase)?.page.bg).toBe(REPORT_THEMES.muted.page.bg)
    const html = snapshotHtml(onlyBase, VALUES, RUNTIME, { footer: '快照' })
    expect(html).toContain('data-report-theme="custom"')
    expect(html).toContain(`--page-bg: ${REPORT_THEMES.muted.page.bg};`)
    // 解析出来的那一套与 PNG/PDF 读到的是同一份（它们本来就只走 themeOfDoc）
    expect(extraThemeOfDoc(onlyBase)).toEqual(resolveTheme(onlyBase))
  })

  it('真改了一格：产物带上自定义那一块变量与那个名字，预置的照旧都在', () => {
    const html = snapshotHtml(custom({ 'page.bg': '#123456' }), VALUES, RUNTIME, { footer: '快照' })
    expect(html).toContain('data-report-theme="custom"')
    expect(html).toContain('var THEME_NAME = "custom"')
    expect(html).toContain(':root[data-report-theme="custom"]')
    expect(html).toContain('--page-bg: #123456;')
    expect(html).toContain('"custom":') // 运行时那张表里多出来的那个键（读者拨得到）
    for (const n of REPORT_THEME_NAMES) expect(html).toContain(`:root[data-report-theme="${n}"]`)
    expect(html).toContain(SHARED_THEMES[0].accent) // 共享那 96 套的色也在同一份文件里
  })

  it('themeVarsCss：预置那几块永远在，自定义那块只在真要带它时出现（且排在最后）', () => {
    const preset = themeVarsCss()
    expect(preset).toBe(themeVarsCss(undefined))
    for (const n of REPORT_THEME_NAMES) expect(preset).toContain(`:root[data-report-theme="${n}"]`)
    expect(preset).not.toContain(CUSTOM_THEME_NAME)
    const withCustom = themeVarsCss(extraThemeOfDoc(custom({ 'page.bg': '#123456' })))
    expect(withCustom).toContain(':root[data-report-theme="custom"]')
    expect(withCustom.indexOf('data-report-theme="custom"')).toBeGreaterThan(
      withCustom.indexOf('data-report-theme="screen"'),
    )
    // 自定义那一块与预置那几块**同一个模子**：`themeVarsBlock` 共用一份实现，抄成两份的话
    // `color-scheme` / `--accent-hover` 总有一天漏一处
    expect(withCustom).toContain('--accent-hover:')
    // 不透明的那一档（悬停时给冻结列用）也在这个模子里——它是**算出来**的第二个派生色
    expect(withCustom).toContain('--accent-hover-solid:')
    expect(withCustom).toContain('color-scheme: light;')
  })

  /** 「主题只换颜色」对自定义这一路同样成立：只改色值，抹平颜色后产物逐字相同。
   *  比的是两份都带自定义的产物，因为多出来的那一块本身是**结构**（它一定要在），
   *  这条要守的是「改颜色没顺手改版面」。 */
  it('自定义那一路也只换颜色：只改色值，抹掉颜色后逐字相同', () => {
    const a = renderSurface(snapshotHtml(custom({ 'page.bg': '#123456' }), VALUES, RUNTIME, { footer: '快照' }))
    const b = renderSurface(snapshotHtml(custom({ 'page.bg': '#abcdef' }), VALUES, RUNTIME, { footer: '快照' }))
    expect(a).toBe(b)
    expect(a).toContain('padding: 12px')
    expect(a).toContain('grid-auto-rows: 48px')
  })

  it('产物那个名字与编辑器那个名字各问各的（一个问颜色、一个问作者停在哪儿）', () => {
    // 没有自定义：两个名字都是那套预置
    expect(artifactThemeName(report('muted'))).toBe('muted')
    expect(editorThemeName(report('muted'))).toBe('muted')
    // 点了「自定义」但一格没改：**产物不带**那一块（颜色本来就是商务的），**编辑器照样停在自定义**
    const entered = custom({}, 'business', 'business')
    expect(artifactThemeName(entered)).toBe('business')
    expect(editorThemeName(entered)).toBe(CUSTOM_THEME_NAME)
    // 真改了一格或换了基础主题：两边一致
    expect(artifactThemeName(custom({ 'page.bg': '#123456' }))).toBe(CUSTOM_THEME_NAME)
    expect(editorThemeName(custom({ 'page.bg': '#123456' }))).toBe(CUSTOM_THEME_NAME)
    expect(editorThemeName(custom({}, 'muted'))).toBe(CUSTOM_THEME_NAME)
  })

  /** 面板上印的 16 句槽名。**两份语言包都要有**：client 那份给设计器用，
   *  api 那份是运行时从服务端拉的那一份（改了文案要三处同改，缺一处就是 KEY= 或串语言）。 */
  it('16 个槽在两份语言包里都查得到一句非空的话', () => {
    const packs = [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]
    for (const url of packs) {
      const json = JSON.parse(readFileSync(url, 'utf8')) as unknown
      const slot = at(json, 'ai.report.theme.slot') as Record<string, unknown> | undefined
      expect(slot, url.pathname).toBeTruthy()
      // 键名集合两边逐字一致：多一个 = 那里留了句没人读的话，少一个 = 面板上印键名
      expect(Object.keys(slot ?? {}).sort(), url.pathname).toEqual(THEME_SLOTS.map(slotKey).sort())
      for (const s of THEME_SLOTS) {
        expect(String(slot?.[slotKey(s)] ?? '').trim(), `${url.pathname} ${s}`).not.toBe('')
      }
      for (const k of ['custom', 'customBase', 'customReset', 'customPaletteAdd', 'customPaletteRemove']) {
        expect(String(at(json, `ai.report.theme.${k}`) ?? '').trim(), `${url.pathname} ${k}`).not.toBe('')
      }
    }
  })
})

/** 面板那 16 格取色块画的是**谁**的颜色——真机验收（2026-09-25）当场抓出来的两个错都出在
 *  这一处：拿设计器那颗 `theme` prop（**应用外围**那套写死的预置）去画块，于是
 *  ① 改完一格那颗块的颜色**不变**、十六进制框还弹回预置值（作者看不到自己设了什么，
 *     换了 `base` 之后未覆盖的格显示的也是错的）；
 *  ② 更狠的是色阶 / 图表色板那两格——它们一行多块、改一块写的是**整行**，基准取预置的话，
 *     改第 2 块会把第 1 块悄悄弹回预置色（存下去就是真丢了，不报错）。
 *  判据在 `slotColorOf` 自己的注释里：**从已解析的那一套里取**。
 *
 *  这一层没有能直接渲染的出口（弹窗是 antd 的 portal，还挂着 i18n 与 ConfigProvider），
 *  所以照 `report-design.spec.ts` / `report-drill.spec.ts` 那一路数，**读源码钉调用点**。 */
describe('面板取色块的颜色从哪来（读 `ReportSettingsModal` 的源码）', () => {
  const panel = readFileSync(new URL('../components/ReportSettingsModal.tsx', import.meta.url), 'utf8')
  /** 每处 `slotColorOf(<谁>, …)` 的第一个实参（就是个标识符，这里不给传表达式）。 */
  const sources = [...panel.matchAll(/slotColorOf\(([A-Za-z_$][\w$]*)\s*,/g)].map((m) => m[1])

  it('三处取值（单格 / 色阶 / 色板）问的是同一套，且**不是**外围那颗 `theme`', () => {
    expect(sources.length, '取色块的处数变了——色阶/色板那两格若被挪走，这条判据要跟着挪').toBe(3)
    expect(new Set(sources).size).toBe(1)
    expect(sources[0]).not.toBe('theme')
  })

  it('那一套是从**这份草稿**上解析出来的（`themeOfDoc(doc)`，不是预置、不是 base）', () => {
    const m = /const\s+([A-Za-z_$][\w$]*)\s*=\s*themeOfDoc\(doc\)/.exec(panel)
    expect(m, '面板里没有一份从 doc 解析出来的主题——那 16 格只好去读外围那套').not.toBeNull()
    for (const arg of sources) expect(arg).toBe(m![1])
  })
})

/** 主题画廊（2026-10-17 用户口径：「irt 的主题改成和主 AI 创建报表时弹出的主题一样的，
 *  样式也改一样」）：数据与卡片都直接复用 AI 那张画廊。 */
describe('主题画廊（与 AI 创建报表同一份）', () => {
  const panel = readFileSync(new URL('../components/ReportSettingsModal.tsx', import.meta.url), 'utf8')

  it('共享 96 套按分组铺开：拼起来正好是 REPORT_THEME_NAMES，不重不漏', () => {
    const ids = sharedThemesByGroup().flatMap((g) => g.themes.map((t) => t.id))
    expect(ids).toEqual(REPORT_THEME_NAMES)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('设置面板用的是同一张卡片、同一份分组（ThemeCard / ThemeSwatch / sharedThemesByGroup）', () => {
    expect(panel).toContain("from './chat/theme-gallery'")
    expect(panel).toContain('ThemeCard')
    expect(panel).toContain('ThemeSwatch')
    expect(panel).toContain('sharedThemesByGroup')
    expect(panel).toContain('themeGroups.map')
  })

  it('老主题只在当前用着时单列一张（选择器不铺开）', () => {
    expect(panel).toContain('legacyCurrent')
    expect(panel).toContain('sharedPreviewOf')
  })

  it('自定义仍是入口：斜纹小样 + 十六格取色块', () => {
    expect(panel).toContain('customSwatch')
    expect(panel).toContain('THEME_SLOTS.map')
  })
})
