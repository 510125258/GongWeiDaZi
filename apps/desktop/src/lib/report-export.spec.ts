/** HTML 快照纯函数单测。
 *
 *  这张快照要能「双击就开、断网也能开」，所以断言的重点不是排版好看，而是**自包含**：
 *  四块运行时（ECharts / Pico / Alpine / Tablesort）在里面、数据在里面、图表 option 在里面，
 *  且没有任何**会去网上取的构造**。
 *  另外钉住的是「不该出现的东西」——text 组件不能凭空产生图表、文件名必须净化。
 */
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ARTIFACT_FAMILIES, ARTIFACT_KINDS, KIND_NAMES, withKind } from '@gongweidazi/shared'
import alpineRaw from 'alpinejs/dist/cdn.min.js?raw'
import picoRaw from '../assets/pico.min.css?raw'
import echartsRaw from 'echarts/dist/echarts.min.js?raw'
import tablesortRaw from 'tablesort/dist/tablesort.min.js?raw'
import imageRaw from './report-image.ts?raw'
import cellRaw from './report-cell.ts?raw'
import { compareModel } from './report-compare'
import {
  BOX_SLOT,
  PRINT_READY_TITLE,
  loadReportRuntime,
  measureFilterDefsOf,
  printHtml,
  artifactNames,
  reportBodyHtml,
  sanitizeFileName,
  sealHtml,
  selectionOf,
  panelScopesOf,
  scopedSelection,
  detailIdsOf,
  snapshotHtml,
  withoutFilterCells,
  type ReportFilterLabels,
  type ReportCubeEmbed,
  type ReportRuntime,
  type ReportSealLabels,
  type SnapshotValues,
} from './report-export'
import { CARD_CHROME_PX, TABLE_PAGE_SIZE, fillColWidths, headPxOf, pivotValues, tableRenderRows } from './report-cell'
import { ROW_PITCH } from './report-layout'
// `panelClaimedFilterIds` 长在 `report-design`（`report-export` 只是它的读者之一）：判据那一侧
// 与产物这一侧共用同一份，所以测它也就近测在定义它的那个模块的读者这儿。
import { panelClaimedFilterIds } from './report-design'
import { cellText, cellTextOf, dateFormatList, dateFormatOf, dateText } from './report-format'
import { allowMask, base64ToBytes, bytesToBase64, cubeDimGrain, cubeHash, cubePivotTotalsFor, cubeSubtotalsFor, cubeTotalsFor, decodeCube, detailRows, gzip, gunzip, havingHolds, measureHavingOf, periodShiftMonths, reduceComponent, rewriteCubeHeader, shiftMonths, sparkSeries, withMeasureFilters, type CubeHeader, type CubeView } from './report-dataset'
import { scopeArtifact, type ReportScope } from './report-scope'
import { CUBE_SAMPLE } from './__fixtures__/cube-sample'
import { NOSLOT_GOLDEN } from './__fixtures__/noslot-golden'
import { boldSegments, textInnerHtml, textRichOf, todayIso, TEXT_PARA_GAP_EM } from './report-text'
import { IMAGE_CONTENT_W, IMAGE_W, WM_ALPHA, WM_ANGLE_DEG, cellHeight, chartDrillMap, reportImageHeight } from './report-chart'
import { drillMatchDepth, visiblePages } from './report-drill'
import type { CellValues, ReportWatermark } from './report-chart'
import type { DatasetQueryResult, DrillStepSpec, ReportComponent, ReportDoc, ReportFilter, ReportFormatRule } from './office-client'
import { reportArtifactLabels } from '../i18n'

/** 桩运行时：真源码 1.2MB，渲染断言里只有「传进来的字符串被原样内联」这一件事要看，
 *  用桩才读得下去。**体积与真实解析另有专门用例**（见文末「内联运行时的体积预算」）。 */
const RUNTIME: ReportRuntime = {
  echarts: 'var echarts={init:function(){return {setOption:function(){},resize:function(){},getDom:function(){return null},dispose:function(){}}}};',
  pico: '/*pico-stub*/body{padding:0}',
  alpine: '/*alpine-stub*/window.Alpine={};',
  tablesort: '/*tablesort-stub*/function Tablesort(){}Tablesort.extend=function(){};window.Tablesort=Tablesort;',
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

function report(components: ReportDoc['pages'][number]['components']): ReportDoc {
  return {
    version: '1.0',
    report: { name: '销售月报' },
    dataSources: [{ id: '数据', datasetId: 'ds-1' }],
    pages: [{ id: 'p1', title: '经营概览', components }],
  }
}

const VALUES: SnapshotValues = { k1: RESULT, t1: RESULT, c1: RESULT }

/** 从产物 HTML 里抠出**运行时那一段**（解 cube 的那一段不算）。
 *
 *  这件事本身是几条判据的前提：`datasetRuntimeSource()` 是**另一个 `<script>`**，它把
 *  `shiftMonths` / `periodShiftMonths` / `allowMask` / `cubeDimGrain` 四个名字各内联一份。
 *  于是 `expect(html).toContain(fn.toString())` 这写法对这四个名字**恒真**——把筛选那一段的
 *  名册摘掉它照样绿。2026-09-24 实造同期对照卡时正是这么栽的：产物里 `ReferenceError`、
 *  整格退回生成期那张不筛也不带对照列的静态表，而钉它的断言全绿（当时那条写的就是整份 `html`）。
 *  要钉「这一段里有」，就得先只拿这一段。 */
const runtimeScriptOf = (html: string): string =>
  [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1])
    .find((b) => b.includes('function paintBox(')) ?? ''

/** 抠出**卡片渲染器**那一段（`report-cell.cellRuntimeSource()`，与上面那段是两个 `<script>`）。
 *  同一条纪律：`globalThis.__spCell` 是它唯一的标记，`dateText` 这类名字只在它里面。 */
const cellRuntimeScriptOf = (html: string): string =>
  [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1])
    .find((b) => b.includes('globalThis.__spCell')) ?? ''

/** 抠出运行时源码里**某一个函数**（从 `function 名字(` 到下一个同缩进的 `function` 声明）。
 *
 *  **不按花括号配平**：产物那一段里注释与字面量里到处是花括号（`{name} 小计`、`{点击值}`），
 *  配平法在这里量不准，而量不准的断言比没有断言更坏（它会时绿时红，或者干脆恒绿）。
 *  运行时里那些函数一律两空格缩进、各占一行，按这个切点足够准。
 *  抠不到回空串——用它的那几条断言因此要配一条**阳性对照**（先确认函数真在），否则空转着绿。 */
const fnSrcOf = (src: string, name: string): string => {
  const at = src.indexOf(`function ${name}(`)
  if (at < 0) return ''
  const next = src.indexOf('\n  function ', at + 1)
  return src.slice(at, next < 0 ? src.length : next)
}

/** 抠出运行时源码里**某一条 `var` 声明**（`inlineFn` 内联进来的那些，如 `var cubeDimGrain = …`）。
 *  它们不是 `function` 声明，所以 `fnSrcOf` 找不到；切点取**下一条 `\n  var `**——那几行在
 *  那段模板里各占一行、两空格缩进，是构造上的边界（`datasetRuntimeSource` 那边同款）。
 *  抠不到 / 没切到分号都回空串，用它的断言要配阳性对照。 */
const varSrcOf = (src: string, name: string): string => {
  const at = src.indexOf(`var ${name} = `)
  if (at < 0) return ''
  const next = src.indexOf('\n  var ', at + 1)
  const out = src.slice(at, next < 0 ? src.length : next).trimEnd()
  return out.endsWith(';') ? out : ''
}

describe('sanitizeFileName', () => {
  it('Windows 禁用字符替换成下划线', () => {
    expect(sanitizeFileName('销售/月报')).toBe('销售_月报')
    expect(sanitizeFileName('a:b*c?d"e<f>g|h\\i')).toBe('a_b_c_d_e_f_g_h_i')
  })

  it('首尾点与空格去掉（Windows 不接受），空名回落到缺省', () => {
    expect(sanitizeFileName('  报表. ')).toBe('报表')
    expect(sanitizeFileName('')).toBe('report')
    expect(sanitizeFileName('   ')).toBe('report')
  })
})

describe('artifactNames（三件套文件名）', () => {
  it('三件套共用同一个 stem，只换扩展名；快照那一件是**这一族专用后缀**', () => {
    expect(artifactNames('report', '销售月报')).toEqual({
      json: '销售月报.json',
      html: '销售月报.irt',
      dataset: '销售月报.dataset',
    })
    // ⚠️ 2026-10-09：原来这里还有 doc / deck 两族的两条断言（`.docw` / `.pptw`）——
    // 那两族已删（`ARTIFACT_FAMILIES` 只剩 `report`），类型上也就传不进来了。
    // 报表那一族同日后缀由 `.rptw` 改成 `.irt`（见 `docs/ARTIFACT-KIND-PLAN.md` §7/§8）。
  })

  it('**后缀逐族对着后缀表**（不是在这里抄一份字面量）', () => {
    for (const family of ARTIFACT_FAMILIES) {
      expect(artifactNames(family, 'X').html, family).toBe(`X.${ARTIFACT_KINDS[family].ext}`)
    }
  })

  it('stem 走 sanitizeFileName：非法字符清洗后三件套仍然同名', () => {
    const n = artifactNames('report', '2024/Q1: 报表')
    expect(n.json).toBe('2024_Q1_ 报表.json')
    expect(n.html).toBe(n.json.replace(/\.json$/, '.irt'))
    expect(n.dataset).toBe(n.json.replace(/\.json$/, '.dataset'))
  })

  it('空名回落到调用方给的兜底名（不给则 report）', () => {
    expect(artifactNames('report', '', '未命名报表').html).toBe('未命名报表.irt')
    expect(artifactNames('report', '   ').json).toBe('report.json')
  })

  it('含扩展名的报表名原样保留（不额外剥扩展名）', () => {
    // 落树后是「报表.xlsx.json」——与导出按钮 defaultPath `${baseName}.xlsx` 的行为一致，不另做去重
    expect(artifactNames('report', '报表.xlsx').json).toBe('报表.xlsx.json')
  })
})

describe('snapshotHtml', () => {
  const html = snapshotHtml(
    report([
      { id: 'k1', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } },
      { id: 'x1', type: 'text', layout: { x: 0, y: 2, w: 12, h: 2 }, text: '华东领先' },
      { id: 't1', type: 'table', layout: { x: 0, y: 4, w: 12, h: 4 }, data: { query: {} } },
      {
        id: 'c1',
        type: 'chart',
        layout: { x: 0, y: 8, w: 12, h: 6 },
        data: { query: {} },
        chart: { type: 'line' },
      },
    ]),
    VALUES,
    RUNTIME,
    { footer: '快照' },
  )

  it('四块运行时原样内联，且没有任何会去网上取的构造', () => {
    for (const src of [RUNTIME.echarts, RUNTIME.pico, RUNTIME.alpine, RUNTIME.tablesort]) {
      expect(html).toContain(src)
    }
    // 断网也能开：不能有 <script src>、<link href>、@import、url(http…)、src="http…"
    // 注意**不再**断言全文没有 `https://` —— 内联的 Pico 带 SVG 命名空间 URI
    // （`http://www.w3.org/2000/svg`，就是它那些 data-URI 图标里的），ECharts/Tablesort 的
    // 许可注释里也有 url，这些都不是去网上取的构造。原来那条断言之所以一直绿，只是因为
    // 测试塞的是没有 URL 的桩 echarts ——真实产物从来就不满足它。这里改成只挡住**会取**的东西。
    expect(html).not.toMatch(/<script[^>]+src=/i)
    expect(html).not.toMatch(/<link[^>]+href=/i)
    expect(html).not.toMatch(/@import/i)
    expect(html).not.toMatch(/url\(\s*['"]?https?:/i)
    expect(html).not.toMatch(/(?:src|href)\s*=\s*['"]https?:/i)
  })

  it('内联数据：定义与已算出的值都在 __REPORT_SNAPSHOT__ 里', () => {
    expect(html).toContain('window.__REPORT_SNAPSHOT__')
    expect(html).toContain('"datasetId":"ds-1"')
    expect(html).toContain('销售金额合计')
    expect(html).toContain('华东')
  })

  it('KPI / 文字 / 表格 / 图表都渲染出内容', () => {
    expect(html).toContain('class="kpi-value"')
    expect(html).toContain('华东领先')
    expect(html).toContain('<table data-sortable>')
    expect(html).toContain('data-chart="c1"')
    expect(html).toContain('"type":"line"')
  })

  it('text 组件不产生图表占位（它没有 data.query）', () => {
    expect(html).not.toContain('data-chart="x1"')
    expect(html).not.toContain('data-chart="k1"')
  })

  it('KPI 的涨跌徽标（T8）：那枚 `<span>` 与它的样式一起进了文件', () => {
    // 徽标是**后加上去的一段标记 + 一条 CSS**，两半缺一不可：少了标记是那句话干脆没有，
    // 少了 CSS 是一串跟旁边 28px 大数字一样大的裸字。位图化的打印页（PDF）那个面更是只有
    // 这一份 CSS 可依——它上面没有 echarts，也没有第二次机会。
    const badge: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '销售金额合计', role: 'measure' },
        { name: '销售金额合计', role: 'measure' },
      ],
      rows: [[600, 500]],
      rowCount: 1,
    }
    const out = snapshotHtml(
      report([
        {
          id: 'k1',
          type: 'kpi',
          layout: { x: 0, y: 0, w: 3, h: 2 },
          data: { query: {} },
          compare: { baseline: { kind: 'period', mode: 'prev' } },
        },
      ]),
      { k1: badge },
      RUNTIME,
      {},
    )
    expect(out).toContain('<span class="kpi-badge"')
    expect(out).toContain('▲ +20.0%</span>')
    expect(out).toContain('.kpi-badge { font-size: var(--kpi-l);')
    // 没配对照的那张卡（本文件顶上那份 html 里的 k1）：一枚徽标都不该有。
    // 注意断的是那枚 **`<span>`**——那条 CSS 规则是常量，没对照的产物里也照旧躺着
    expect(html).not.toContain('<span class="kpi-badge"')
  })

  it('`<` 被转义，脚本内容不能提前闭合 <script>', () => {
    const doc = report([
      { id: 'x1', type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: 'x</script><script>alert(1)</script>' },
    ])
    const out = snapshotHtml(doc, {}, RUNTIME)
    expect(out).not.toContain('x</script><script>alert(1)')
    expect(out).toContain('&lt;/script&gt;')
  })

  it('没有数据的组件降级成提示，不抛错', () => {
    const out = snapshotHtml(
      report([{ id: 'c1', type: 'chart', layout: { x: 0, y: 0, w: 12, h: 6 }, data: { query: {} }, chart: { type: 'bar' } }]),
      {},
      RUNTIME,
    )
    expect(out).toContain('（无数据）')
    expect(out).not.toContain('data-chart="c1"')
  })

  it('页标题与报表名进了文件（文件名由调用方净化）', () => {
    expect(html).toContain('<title>销售月报</title>')
    // 正文里**只有**这一个上屏的标题位。大标题与页内页名都撤了——快照的载体（预览 iframe、
    // 免登录分享页）本身就是「一份标题已知的文件」，页名在页签栏里也已经有了。
    expect(html).not.toContain('<h1>')
    expect(html).not.toContain('<h2>')
    expect(html).toContain('快照')
  })
})

/** **判别位盖进报表定义之后，`.rptw` 的字节变成什么样**（`docs/ARTIFACT-KIND-PLAN.md` §4 F 块）。
 *
 *  这一条盯着的是母方案 §6「报表侧的字节基线一条不许动」**唯一一次破例**：破例要改的就是报表定义
 *  的字节（判别位从此写进定义）。范围必须卡死——**只许多那一行**，出现第二种变化就是改坏了。
 *
 *  为什么落在这一份 spec 里：`.rptw` 的那份字节是 `snapshotHtml` 烘出来的，而产物把**定义原文**
 *  整份嵌进 `__REPORT_SNAPSHOT__`（见下面「老定义与步骤表烘出同一份产物」那条），所以定义里多一个
 *  键，快照就多那几个字节。**发布那一趟**（`publishReportArtifacts`，`withKind(doc, 'report')`
 *  盖了才烘）没有单测基建（要整套 runner），所以「只多那一行」在这里按同一对入参验。 */
describe('判别位：盖了 `kind` 的报表定义烘出来只多那一行（§4 F 块）', () => {
  /** 期望的那一段**从后缀表推**，不在测试里抄第二份后缀（与 §2「判别位与后缀同源」同一条） */
  const KIND_LINE = `"kind":"${KIND_NAMES.report}",`
  const doc = report([{ id: 'k1', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } }])
  const shot = (d: ReportDoc) => snapshotHtml(d, VALUES, RUNTIME)

  it('内嵌的那份定义带着判别位；存量定义（没有这个键）照旧烘得出来', () => {
    expect(shot(withKind(doc, 'report'))).toContain(KIND_LINE)
    // 阴性对照：不盖就是没有——「本来就有」与「盖上去的」在产物里分得开
    expect(shot(doc)).not.toContain(KIND_LINE)
  })

  it('**恰好只多那一行**：摘掉它就逐字节相同', () => {
    const plain = shot(doc)
    const typed = shot(withKind(doc, 'report'))
    expect(typed.length).toBeGreaterThan(plain.length)
    // 这条比「看起来只多一行」硬：哪天 `withKind` 顺手挪了键序、或者快照里多烘了一位由判别位
    // 派生的东西，这里当场红。**先 diff 再收**这个动作因此有了常驻的判据。
    expect(typed.replace(KIND_LINE, '')).toBe(plain)
    // 键序：`version` 之后紧跟判别位（`withKind` 的契约，`.json` 与快照共用同一份定义）
    expect(Object.keys(withKind(doc, 'report')).slice(0, 2)).toEqual(['version', 'kind'])
  })
})

/** 打印页是快照的孪生兄弟：同排版、同自包含，只把图换成位图、加一块打印流式规则。
 *  这里钉的就是那两处差异 —— 以及「没有把快照该有的东西弄丢」。 */
describe('printHtml（PDF 用的打印页）', () => {
  const CHART_IMG = 'data:image/png;base64,AAAA'
  const doc = report([
    { id: 'k1', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } },
    { id: 'x1', type: 'text', layout: { x: 0, y: 2, w: 12, h: 2 }, text: '华东领先' },
    { id: 't1', type: 'table', layout: { x: 0, y: 4, w: 12, h: 4 }, data: { query: {} } },
    { id: 'c1', type: 'chart', layout: { x: 0, y: 8, w: 12, h: 6 }, data: { query: {} }, chart: { type: 'line' } },
  ])
  const html = printHtml(doc, VALUES, { c1: CHART_IMG }, { footer: '快照' })
  /** 两页：只有多页才带页签，快照那条路的页名（`footTitle:'flow'`）与 `view` 才看得出来 */
  const twoPages: ReportDoc = {
    ...doc,
    pages: [
      { id: 'p1', title: '经营概览', components: [{ id: 'x1', type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: '华东领先' }] },
      { id: 'p2', title: '明细', components: [{ id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} } }] },
    ],
  }

  it('图表是内联位图：没有 echarts、没有 data-chart 占位', () => {
    expect(html).toContain(`src="${CHART_IMG}"`)
    expect(html).not.toContain('data-chart')
    expect(html).not.toContain('echarts')
  })

  it('KPI / 正文 / 表格与快照同一套渲染器，仍是文字（PDF 里是矢量、可选中）', () => {
    expect(html).toContain('class="kpi-value"')
    expect(html).toContain('华东领先')
    expect(html).toContain('<table data-sortable>')
    expect(html).toContain('销售金额合计')
    expect(html).toContain('<title>销售月报</title>')
    // 页名在**页顶**：与快照瀑布态那句 `.ptitle` 同一处（也在设计态画布的格子上方），
    // 正文顶上不再有 <h2>
    expect(html).not.toContain('<h2>')
    expect(html).toContain('<div class="ptitle">经营概览</div>')
    expect(html).toContain('快照')
  })

  it('带打印流式规则：卡片不被拦腰截断（换页那条只在「版式=分页」时才写，见下面那条）', () => {
    expect(html).toContain('break-inside: avoid')
    // 纸张/方向/边距/缩放走 WebView2 的打印设置，CSS 里不重复定义
    expect(html).not.toContain('@page')
  })

  /** 版式是导出面板那两个选择之一，「分页 / 瀑布」在打印上有两处差别：报表页之间换不换纸，
   *  以及那一段留白怎么给 —— 分页是 `.page` 的下内距 + 外距（纸本身就是页与页的分界），
   *  瀑布连排，改成「页名**上面**那 24」由 `padding-top` 给；页名不出时退回 12（= 栅格 gap，
   *  整份看起来是连续的一页）。页名**下方**那 12 两个态共用，由 baseCss 的 `.ptitle` 给。 */
  it('版式：分页换纸、瀑布连排（页间距换成页顶的 padding-top）', () => {
    expect(html).toContain('.page + .page { break-before: page; }')
    const flow = printHtml(doc, VALUES, { c1: CHART_IMG }, { footer: '快照', layout: 'flow' })
    expect(flow).not.toContain('break-before: page')
    expect(flow).toContain('.page { padding-top: 24px; padding-bottom: 0; margin-bottom: 0; }')
    expect(
      printHtml(doc, VALUES, { c1: CHART_IMG }, { footer: '快照', layout: 'flow', showPageNames: false }),
    ).toContain('.page { padding-top: 12px; padding-bottom: 0; margin-bottom: 0; }')
    // 不给 layout = 分页 = 与改造前那份 html 逐字相同
    expect(printHtml(doc, VALUES, { c1: CHART_IMG }, { footer: '快照' })).toBe(html)
  })

  /** 「页名」拨到隐藏 ≠ 页名画成透明：**两个面都整段不写**。快照这一面它只管瀑布态——分页态的
   *  名字长在页签栏里（那是导航，不是正文），那一排不受它管；打印页没有页签，分页态每张纸顶上
   *  那句就归它管。单页报表两种形态没得比，也不出。
   *  从前只有打印页整段不写、快照把选择退成产物工具条那颗勾选框的初值；那颗框已经删了，
   *  屏幕与打印在这里合流。 */
  it('关掉页名：打印页与快照都整段不写', () => {
    const print = printHtml(doc, VALUES, { c1: CHART_IMG }, { footer: '快照', showPageNames: false })
    expect(print).not.toContain('class="ptitle"')
    // 页脚那句出处是**文档级**的，与页名无关，关掉页名不该把它带走
    expect(print).toContain('快照')

    const off = snapshotHtml(twoPages, VALUES, RUNTIME, { showPageNames: false })
    expect(off).not.toContain('class="ptitle"')
    // 不传 = 显示，且只在瀑布态露
    expect(snapshotHtml(twoPages, VALUES, RUNTIME, {})).toContain('<div class="ptitle" x-show="flow" x-cloak>经营概览</div>')
  })

  /** 快照那条路早就支持 `view`，只是导出没把开关接出来 —— 现在接到导出面板的「版式」上 */
  it('导出 HTML 也认版式：瀑布的首帧就是 flow', () => {
    expect(snapshotHtml(twoPages, VALUES, RUNTIME, { view: 'flow' })).toContain('flow: true')
    expect(snapshotHtml(twoPages, VALUES, RUNTIME, { view: 'paged' })).toContain('flow: false')
  })

  /** 页与页之间那一格挂在**后一页的顶边**上，由 `.flow` 守着（分页态一次只露一页，页间距
   *  无从谈起），并按「这份产物出不出页名」分两条：出页名 24（页名上方那段），不出 12
   *  —— 与栅格 gap 同数，整份看起来就是连续的一页。那条 1px 分割线已删：纸与 xlsx 上本就
   *  没有它，只有屏幕这一面画着。
   *  外面那层壳上要写两份：静态的 `class` 管首帧（`:class` 得等 Alpine 启动完才挂上，
   *  而切瀑布时那几页是同一次 flush 里一起显出来的，差一帧就是页与页贴一下），
   *  `:class` 管之后在工具条上拨来拨去。`named` 同理必须静态，但**两个 view 都要写**：
   *  它说的是「这份产物出不出页名」，与读者当下看的是哪一态无关。 */
  it('页间距只在 .flow 里，且按有没有页名分流：静态首帧一份 + :class 一份', () => {
    // Pico 给 section 自带一圈 block 下边距（跟着字号走，实测 19px）：不显式抹掉，末页底下
    // 就还是白出一格——本条最要紧的就是这一句，它是「底部 40」的另一半来源。
    expect(html).toContain('.page { margin: 0; }')
    expect(html).toContain('.flow .page + .page { margin-top: 12px; }')
    expect(html).toContain('.flow.named .page + .page { margin-top: 24px; }')
    // 旧那条（挂在前一页底边的下内距 + 外距 + 1px 分割线）整条不许再回来
    expect(html).not.toContain('.flow .page:not(:last-of-type)')
    // 分页态的快照：静态类里只有 `named`（`flow` 归 :class，只有瀑布首帧才需要它先占上）。
    // `named` 与初始 view **无关**：读者随时能在工具条上拨到瀑布，那几页一露出来页名也在，
    // 那一格就必须是 24 —— 只把它挂在瀑布首帧上的话，分页起手的产物拨过去会顶着页名却只留
    // 12，页与页挤在一起（实测：拨之后页间距 12/12/12，上栅格到下栅格 42.83 而非 55）。
    const paged = snapshotHtml(twoPages, VALUES, RUNTIME, { view: 'paged' })
    expect(paged).toContain(`flow: false, go(id) {`)
    expect(paged).toContain(`}" class="named" :class="{ flow }"`)
    expect(paged).not.toContain('class="flow"')
    expect(snapshotHtml(twoPages, VALUES, RUNTIME, { view: 'flow' })).toContain(
      `}" class="flow named" :class="{ flow }"`,
    )
    // 页名整段不出（showPageNames:false）时静态类里没有 named：页间距退回 12，与栅格 gap 同数
    expect(snapshotHtml(twoPages, VALUES, RUNTIME, { view: 'flow', showPageNames: false })).toContain(
      `}" class="flow" :class="{ flow }"`,
    )
    // 分页起手 + 不出页名：`named` 也没有，壳上就一份静态类都不带（拨到瀑布也是 12、也没页名）
    expect(snapshotHtml(twoPages, VALUES, RUNTIME, { view: 'paged', showPageNames: false })).toContain(
      `}" :class="{ flow }"`,
    )
  })

  /** 底色是卡片版式的半边天：白底上摆白卡片只剩一圈极浅的边。打印页的 body 底色**必须是主题的**
   *  `page.bg`（baseCss 那一句），PRINT_CSS 不许再写死白色把它盖掉。 */
  it('纸上铺的是主题页面底色，不是写死的白', () => {
    // 底色现在走 `var(--page-bg)`：四套主题的值都在产物里（读者能拨），所以规则里不再写字面量。
    // 这一条钉的仍是同一件事——纸上是**主题的**底色，不是写死的白。
    expect(html).toMatch(/body \{[^}]*background: var\(--page-bg\)/)
    expect(html).toContain('--page-bg: #f5f5f5;')
    expect(html).not.toMatch(/body \{[^}]*background: #ffffff/)
  })

  /** 那圈灰边就是**卡片的外边距**：快照的 `body{padding:12px}` 与长图的 `IMAGE_PAD` 是同一个数
   *  （也是设计态画布那栏的 `padding:12`——这一轮统一成同一个数，三个面才所见即所得）。
   *  从前打印页写 `body{padding:0}`，想拿纸的留白顶替它 —— 可纸的留白是**白**的，
   *  于是卡片直接压在可印区边上（打印设置里的 `MARGIN_IN` 补不了这个）。 */
  it('保留 12px 灰边，卡片不贴纸边', () => {
    expect(html).toMatch(/body \{[^}]*padding: 0 12px/)
    expect(html).not.toMatch(/body \{[^}]*padding: 0\s*[;}]/)
    // 底下那 16px 打印页自己写：快照那份挂在 `.flow` 里，打印页没有那个类。这是**分页态**的；
    // 瀑布版式的 PDF 另有一套（见「版式：分页换纸、瀑布连排」那条）。
    expect(html).toMatch(/\.page \{[^}]*margin-bottom: 16px/)
  })

  /** **跨页**的每一张纸顶上都要有那 12px。body 的内边距是整份文档一个盒子的，上下只有头尾各吃
   *  一次，纸从中间断开时新纸顶上就贴边了。所以纵向内边距写在会被分片的 `.page` 上，并用
   *  `box-decoration-break: clone` 让每一片单独重画一遍。 */
  it('跨页时新纸顶上也有灰边（内边距写在会被分片的 .page 上）', () => {
    expect(html).toMatch(/\.page \{[^}]*padding-top: 12px/)
    expect(html).toMatch(/box-decoration-break: clone/)
    expect(html).toMatch(/-webkit-box-decoration-break: clone/)
  })

  it('load 后置就绪哨兵，且与快照一样自包含', () => {
    expect(html).toContain(PRINT_READY_TITLE)
    expect(html).not.toMatch(/<script[^>]+src=/i)
    expect(html).not.toMatch(/<link[^>]+href=/i)
    expect(html).not.toMatch(/url\(\s*['"]?https?:/i)
    // 打印页连运行时都不带（脚本在 WebView2 的打印窗口里跑不了），更没有别的东西可外链
    expect(html).not.toContain('echarts')
    expect(html).not.toContain('Tablesort')
  })

  it('不带工具条：纸上没有分页/瀑布可切，也没有全屏可按', () => {
    expect(html).not.toContain('class="bar"')
    expect(html).not.toContain('data-fullscreen')
    expect(html).not.toContain('class="seg"')
    // baseCss 里那条 @media print 只管**快照**被 Ctrl+P 直接打印时不上屏工具条；页名**要**印
    expect(html).toContain('@media print')
    expect(html).toContain('@media print { .bar { display: none; } }')
  })

  /** 打印页的页名不带 Alpine 属性：那边没有 Alpine，`x-show` 永远不求值，而 baseCss 的
   *  `[x-cloak]{display:none!important}` 会把它**永久藏掉** —— 纸上就一个字都不剩了。
   *  （断言盯的是**元素上的属性**：baseCss 的注释里也提过 x-show，那不是状态。） */
  it('页脚页名不带 Alpine 状态（打印页没有谁来求这个值）', () => {
    const one = printHtml(report([]), {}, {})
    expect(one).toContain('<div class="ptitle">经营概览</div>')
    expect(one).not.toMatch(/<[a-z][^>]*\sx-(show|cloak|data|init|on)[=:]/)
  })

  it('有数据但位图缺失时退回占位文案，不留空格子', () => {
    const out = printHtml(doc, VALUES, {}, { empty: '（无数据）' })
    expect(out).not.toContain('<img')
    expect(out).toContain('（无数据）')
  })

  it('没有数据的组件与快照同款降级（不是位图分支）', () => {
    const out = printHtml(doc, {}, { c1: CHART_IMG }, { empty: '（无数据）' })
    expect(out).not.toContain(CHART_IMG)
    expect(out).toContain('（无数据）')
  })
})

/** 判据 6：**静态面（PNG / PDF）里没有抽屉、没有容器，恒深度 0**。
 *
 *  这两面都是「一次取数、按深度 0 画」——下钻是产物里那套运行时点出来的行为，静态面连它的标记
 *  都不该有。证伪点取最强的那一档：**同一份报表加不加阶梯（含链尾步），纸面逐字节相同**。
 *  PNG 那一面（`report-image.ts`）是一份渲染器、要 canvas 才画得出来，没法在这层跑真渲染，
 *  所以改钉源：整段不出现 `drill` 这个词，也就是**连读都没读**
 *  （这两条断言为什么这么钉、以及第 ② 条的判据为什么取**标记**而不是那几个 class 名，见 §12 第 75 条）。
 *
 *  **2026-09-29 第 5 期 A 块：这里原先还有 PPTX 那一面。** 它随报表 PPTX 出口退役
 *  （`docs/DECK-PPTX-PLAN.md` §3 A 块）——那份渲染器 `lib/report-pptx.ts` 已经删了，
 *  静态面从三面变两面。**判据一个字没变**，只是少了一面来验它。 */
describe('判据 6：静态面与下钻无关', () => {
  const TAILED: DrillStepSpec[] = [
    { from: '区域', to: '城市' },
    { from: '城市', how: '抽屉', view: 'p_view' },
  ]
  const cards = (drill?: DrillStepSpec[]): ReportComponent[] => [
    {
      id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} },
      ...(drill ? { drill: { steps: drill } } : {}),
    },
    {
      id: 'c1', type: 'chart', layout: { x: 0, y: 4, w: 12, h: 6 }, data: { query: {} },
      chart: { type: 'bar' }, ...(drill ? { drill: { steps: drill } } : {}),
    },
  ]
  const IMG = 'data:image/png;base64,AAAA'

  it('PDF / PNG 那张纸：加不加阶梯（含链尾步）逐字节相同', () => {
    expect(printHtml(report(cards(TAILED)), VALUES, { c1: IMG }))
      .toBe(printHtml(report(cards()), VALUES, { c1: IMG }))
  })

  it('纸上没有抽屉、也没有面包屑栏——那两件是运行时点出来的，静态面只有画好的内容', () => {
    const paper = printHtml(report(cards(TAILED)), VALUES, {})
    expect(paper).not.toContain('data-box-act') // 抽屉的关闭键（只可能是标记，不在 CSS 里）
    expect(paper).not.toContain('class="sbox') // 抽屉那几个 class 只以**样式规则**存在
    expect(paper).not.toContain('data-drill-bar') // 面包屑空壳
    // 抽屉那几条样式仍然在纸里，且**打印时一律藏掉**——静态面「没有抽屉」不只是「没画」。
    // 遮罩跟壳一起收（三态方案 §12 起遮罩是一块独立的空壳，漏了它就是纸上多一层灰）。
    expect(paper).toMatch(/@media print \{\s*\.sbox, \.sbox-mask \{ display: none !important; \}/)
  })

  it('壳的观感（09-23 那四条 + 09-24 那几处改动）：遮罩一块定值半透明黑、不磨砂、四套主题一个样、三种壳有进出动画、每个层级都动、不描边只投影、壳上不留焦点圈、开壳时主文档冻住（一次只有一根滚动条）', () => {
    const paper = printHtml(report(cards(TAILED)), VALUES, {})
    // ① 遮罩 **一块 定值半透明黑 + 一层磨砂**（用户 2026-09-24：「改成比较通用的，就是大部分
    //    使用的样式」→「遮罩还是加上磨砂，不要计算，固定」→「透明度改为 0.7」→「0.8」→「0.95」
    //    →「把 blur 移除掉」→「0.65」→「改成 0.8 就行」→「再加磨砂效果」→「透明度改成 0.6」
    //    →「磨砂 0.8、透明度 0.5」→「磨砂 0.5」→「帮我设计一个效果比较好的磨砂和透明度」
    //    →「背景太模糊了，效果不好」→「磨砂变成 5」→「去掉磨砂，透明度改成 0.7」→「0.85」
    //    →「0.9」）。前面那几轮（.34 → .55 → .38 → .55+blur16 → .55+blur10 → 纯 .5
    //    → .5+blur10 → .7+blur10 → .8+blur10 → .95+blur10 → .95 → .65 → 无磨砂的 .8
    //    → .8+blur10 → .6+blur10 → .5+blur8 → .5+blur5 → .45+blur16 → .45+blur10 → .45+blur5
    //    → 无磨砂的 .7 → .85）连同「减小透明度」那次读反都留在计划文档里；这里钉的是**定稿那一版**
    expect(paper).toMatch(
      /\.sbox-mask \{ position: fixed; inset: 0; z-index: 69; background: rgba\(0, 0, 0, \.9\);/,
    )
    // 磨砂**又撤掉了**（第二十一条；第十四到第二十条那一版是「.45 + 磨砂」，用户看完实物
    // 「背景太模糊了」→「磨砂变成 5」→「去掉磨砂」）。这条断言因此**翻过四次面**：
    // 第五条撤磨砂时断「一条都不许有」，第七条加回来时翻成正面断言，第十一条翻回反向哨兵
    // （钉「别再加回来」），第十四条又翻回正面，**第二十一条再翻回反向**。所以它断的是
    // **声明形式**（`backdrop-filter:`）而不是那几个字——`baseCss` 上面那段注释里正解释着
    // 这件事，写成 `not.toContain('backdrop-filter')` 会被**自己的注释**绊倒。
    // 同一条坑的另一半：注释里也别写 `blur(10px)` 这个形状（要写就写 `blur10`）——
    // 下面那条 `not.toMatch(/blur\(\d/)` 一样会被自己的注释绊倒，加注释时真绊过一次。
    // （`paper` 是打印页，带 `baseCss` 但不带 Pico——**产物那份 HTML 里 Pico 自带一条
    // `--pico-modal-overlay-backdrop-filter`**，所以探针那边只盯 `.sbox-mask` 那一条规则。）
    expect(paper).not.toMatch(/backdrop-filter\s*:/)
    expect(paper).not.toMatch(/blur\(\d/)
    // （`paper` 是打印页，带 `baseCss` 但不带 Pico——**产物那份 HTML 里 Pico 自带一条
    // `--pico-modal-overlay-backdrop-filter`**，所以探针那边只盯 `.sbox-mask` 那一条规则。）
    // **一种遮罩，四套主题**：深浅不跟主题走。中间短暂挂过一条 `:root[data-theme="dark"]`
    // 的换档规则（暗底抬到 .75，按相对亮度比与浅底对齐），用户要的是「固定」，已撤掉——
    // 这条哨兵钉的就是**别再把遮罩做成算出来的**。
    expect(paper).not.toContain(':root[data-theme="dark"] .sbox-mask')
    expect(paper).not.toContain('rgba(0, 0, 0, .75)')
    // 遮罩自己也淡进淡出（同一个时长）：壳在滑、它一下子冒出来，两件事就读成两件事了
    expect(paper).toContain('.sbox-mask[hidden] { opacity: 0; }')
    // ①′ **一次只有一根滚动条**（2026-09-24 用户：「主页窗口有滚动条，抽屉 /页面 里面的视图超高
    //     也出滚动条，这个体验很差」）：壳一露面就把主文档冻住，补白按运行时量到的滚动条宽度垫
    //     （不垫的话正文当场横向铺开，底下每一张图的 ResizeObserver 都会跟着响一次）。
    //     `overflow: hidden` 写死在 **`html`** 上而不是 `body` 上——根上那一条管的才是**视口**这一根。
    expect(paper).toContain('html.sbox-lock { overflow: hidden; }')
    expect(paper).toContain('html.sbox-lock body { padding-right: calc(12px + var(--sp-sbw, 0px)); }')
    // ② 动画：**纯 CSS 的离散过渡**（`display` 那句是退场的关键，少了它 `hidden` 一到就没了），
    //    入场起点由 `@starting-style` 给，时长走 `--sp-box-ms`（运行时那个 BOX_ANIM_MS 与它同值）
    expect(paper).toMatch(/transition: opacity var\(--sp-box-ms\) ease,/)
    expect(paper).toContain('display var(--sp-box-ms) allow-discrete')
    expect(paper).toContain('@starting-style {')
    expect(paper).toContain('.sbox[data-kind="box"][hidden] { transform: translateX(100%); }')
    expect(paper).toContain('.sbox[data-kind="modal"][hidden] { transform: scale(.965); }')
    // 页面那支**走满一整屏**（09-24 用户从三个候选里挑的「整屏从下方升起」）
    expect(paper).toContain('.sbox[data-kind="page"][hidden] { transform: translateY(100%); }')
    // 入场位与退场位**逐字对称**：三个 transform 各**正好两处**（@starting-style 一处、[hidden] 一处），
    // 写歪一处就是「从右边进来、往下边出去」
    expect(paper.match(/transform: translateX\(100%\)/g)).toHaveLength(2)
    expect(paper.match(/transform: scale\(\.965\)/g)).toHaveLength(2)
    expect(paper.match(/transform: translateY\(100%\)/g)).toHaveLength(2)
    // **后面那些层级也要动**（09-24：「当前只有第一层级有动画」）：壳那套只认「从关到开」，
    // 在已开的容器里再点一层走的是换箱（hidden 没变）——那一下靠 .sbox-body 上的 **animation**，
    // 而每次重画都重建这棵子树，所以新建的元素自己会跑一遍，不需要 JS 记账
    expect(paper).toContain('.sbox-body { flex: 1; min-height: 0; overflow: auto; padding: 10px 12px;')
    expect(paper).toContain('animation: sp-sbox-in var(--sp-box-ms) cubic-bezier(.22, .61, .36, 1); }')
    expect(paper).toContain('@keyframes sp-sbox-in { from { opacity: 0; transform: translateY(8px); } }')
    // 三个动作**幅度不同**：壳的进出是「这一屏换了」，.sbox-body 只是「内容换了」——
    // 一样大的话读者会以为又开了一个窗（8px 那条就是这条口径的读数）
    expect(paper).toContain('translateY(8px)')
    // 关掉动效的读者（prefers-reduced-motion）走瞬时那一条：过渡与动画**同一个开关**
    expect(paper).toContain('@media (prefers-reduced-motion: reduce) {')
    expect(paper).toContain('.sbox, .sbox-mask { transition-duration: 0s; }')
    expect(paper).toContain('.sbox-body { animation: none; }')
    // 时长：280ms（页面那一下整屏位移定的档；**运行时那个 BOX_ANIM_MS 必须同值**）
    expect(paper).toContain('--sp-box-ms: 280ms;')
    // ③ **不描边、只投影**：抽屉原来那道 1px 的边撤了，三种壳各自一条影子
    expect(paper).not.toContain('border-inline-start: 1px solid')
    expect(paper).toContain(
      '.sbox[data-kind="box"] { inset-block: 0; inset-inline-end: 0; width: min(560px, 46vw);',
    )
    expect(paper).toContain('box-shadow: -22px 0 56px rgba(0, 0, 0, .34)')
    expect(paper).toContain('box-shadow: 0 28px 72px rgba(0, 0, 0, .38)')
    // 页面那支**照旧没有影子**——它铺满，四周就是视口边，画了也看不见
    expect(paper).toContain('border: 0; border-radius: 0; box-shadow: none;')
    // ④ 壳是程序化聚焦的（`tabindex="-1"`），不该因此画一圈 outline——用户看到的那句
    //    「四周好像有 focus 样式」就是它
    expect(paper).toContain('.sbox:focus, .sbox:focus-visible { outline: none; }')
  })

  it('PNG 那一面的下钻只到「哪几页不画」这一层', () => {
    // 这一面**不实现任何下钻渲染**：阶梯、路径、抽屉、面包屑全在别的模块里，它的输出是
    // 一次性画好的像素，点了没有任何东西会动。
    // 唯一被允许出现的下钻词是 `visiblePages`——视图页不进静态面（下钻视图方案 §8）。
    // 它读的是**页上的旗标**，与阶梯无关，也没有把下钻带进这一面。
    // 判据写得这么死是为了留一只哨兵：将来谁把阶梯或抽屉画进这里，剥掉那一行 import 之后
    // 剩下的源码里必然出现 `drill`（`drillLevelsOf` / `drillMatchDepth` / 注释里的「下钻」），
    // 这条当场红。剥掉的是**逐字那一行**：换个写法（如多加一个名字）也会红，逼着人来这里
    // 重新表态，而不是顺手把断言放宽。
    //
    // **2026-09-29 第 5 期 A 块：从前这里是 `[['report-image', imageRaw], ['report-pptx', pptxRaw]]`
    // 转一圈。** 报表 PPTX 那一面退役（`docs/DECK-PPTX-PLAN.md` §3 A 块）之后循环只剩一项，
    // 索性摊平——留一个只转一圈的 `for`，读起来像还有第二面没写。
    expect(imageRaw, 'report-image').toContain("import { visiblePages } from './report-drill'")
    expect(
      imageRaw.split("import { visiblePages } from './report-drill'").join(''),
      'report-image',
    ).not.toMatch(/drill/i)
  })
})

/** **D2 的四面验收**（方案 §6 那张表）：跳转只在**会动的那一面**（HTML 产物 / 设计器预览）存在，
 *  静态交付物连它的存在都不该知道——**给一份报表加/删 `jump`，PNG / PDF 的产物逐字节相同**。
 *
 *  这条同时证明**参数没被落进 `.dataset`**（落了字节就会变）：方案 §2.2 那句「跳转参数不落盘」
 *  在产物这一级的唯一机械证据就是它。
 *
 *  **必须带阳性对照**：只断「两面没变」的话，把 `jump` 整个功能写没了也照样绿——而那正是
 *  「验不出什么的验收比没有验收更坏」那一条（方案 §8 末尾）。所以第一条先断**正文变了**。
 *
 *  PNG 那一面要 canvas，这一层跑不了真渲染，改钉**源哨兵**（与上面判据 6 那一面同款）：
 *  `report-image.ts` 整段不出现 `jump` 这个词，也就是**连读都没读**。
 *
 *  **2026-09-29 第 5 期 A 块：五面变四面。** 报表 PPTX 那一面退役（`docs/DECK-PPTX-PLAN.md`
 *  §3 A 块），原先那条「PPTX：整份绘制计划逐字节相同」跟着一起删。**那是一条真判据的净损失**
 *  ——它不是双面哨兵里的一个副本，而是唯一验「PPTX 那一面读不读 `jump`」的那条。施工单 §2
 *  「已知损失」记着这一笔，别当成等价改写。 */
describe('D2 四面：跳转只在会动的那一面（加/删 `jump`，静态两面逐字节相同）', () => {
  const JUMPY: ReportComponent['jump'] = { to: 'p2', param: { field: '区域', sources: ['数据'] } }
  const cards = (jump?: ReportComponent['jump']): ReportComponent[] => [
    { id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} }, ...(jump ? { jump } : {}) },
    { id: 'c1', type: 'chart', layout: { x: 0, y: 4, w: 12, h: 6 }, data: { query: {} }, chart: { type: 'bar' } },
  ]
  const IMG = 'data:image/png;base64,AAAA'

  it('阳性对照：正文里**变了**——否则下面几条「没变」什么也证明不了', () => {
    // 变的那一处就是那只壳（`jumpable`）：`.nbar` 只在有卡配了 `jump` 时才出
    const withJump = reportBodyHtml(report(cards(JUMPY)), VALUES, {})
    const without = reportBodyHtml(report(cards()), VALUES, {})
    expect(withJump).not.toBe(without)
    expect(withJump).toContain('<div class="nbar" data-narrow-bar hidden></div>')
    expect(without).not.toContain('<div class="nbar"')
  })

  it('PDF / PNG 那张纸：加不加 `jump` 逐字节相同', () => {
    expect(printHtml(report(cards(JUMPY)), VALUES, { c1: IMG }))
      .toBe(printHtml(report(cards()), VALUES, { c1: IMG }))
  })

  it('PNG 那一面的源哨兵：整段不出现 `jump` 这个词（连读都没读）', () => {
    // 判据与上面判据 6 那一条同款、同一条理由：将来谁把跳转画进这一面，这条当场红。
    expect(imageRaw, 'report-image 里出现了 jump').not.toMatch(/jump/i)
  })
})

/** 视图（`drillView: true` 的那一页）**只在容器里出现**（下钻视图方案 §8）。
 *
 *  这一组不是逐处枚举去数，而是钉住两条**结构性**的事实：
 *  - 产物的**正文**里没有那一页的一个字（正文是唯一会把整页画出来的地方）；
 *  - **页签数 = 可见页数**，且首帧那个 `tab` 永远指向一张**可见**页（视图排在第一位时最容易坏）。
 *
 *  别的面（打印 / PNG）各自只再补一条「页数」的断言：那些面的页数是从同一份
 *  `visiblePages` 派生出去的，正文对了它们就对——各自续一条是为了让「谁哪天又漏了一处」
 *  停在自己那一份测试上，而不是等产物级脚本才发现。 */
describe('视图页不进正文与静态三面（下钻视图方案 §8）', () => {
  /** 视图页里那句只有它才有的文案。「这一页到底有没有被画出来」用一句可查的话钉住，
   *  比逐个数 `<section>` 更难漏。 */
  const VIEW_TEXT = '视图里才有的那句话'

  /** 正文里那一份**视图壳**先摘掉（P3 起，§6.1）：它包在 `<template>` 里——不进文档树、
   *  不渲染、`document.querySelectorAll` 也看不见，读者一个字看不到，容器打开时才取出来用。
   *  摘掉之后剩下的才是「读者会看到的正文」，本组那几条断言说的都是它。 */
  const withoutShells = (s: string) => s.replace(/<template data-view-shell="[^"]*">[\s\S]*?<\/template>/g, '')

  /** 三页：两页正文夹着**一页视图**（作者真实的摆法多半就是这样）。
   *  `viewFirst` 把它挪到第一位——那是判据 2 那一条（首屏空白）的现场。 */
  function withView(viewFirst = false): ReportDoc {
    const bodyPage = (id: string, title: string): ReportDoc['pages'][number] => ({
      id,
      title,
      components: [{ id: `${id}-k`, type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } }],
    })
    const view: ReportDoc['pages'][number] = {
      id: 'p_view',
      title: '城市明细',
      drillView: true,
      components: [{ id: 'v1', type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: VIEW_TEXT }],
    }
    return {
      version: '1.0',
      report: { name: '销售月报' },
      dataSources: [{ id: '数据', datasetId: 'ds-1' }],
      pages: viewFirst
        ? [view, bodyPage('p1', '经营概览'), bodyPage('p2', '区域明细')]
        : [bodyPage('p1', '经营概览'), view, bodyPage('p2', '区域明细')],
    }
  }

  it('正文里没有视图页的那一段（那页的文案一个字都不出现）', () => {
    // 断言只看**正文**：整份产物里那句文案其实是有的——`window.__REPORT_SNAPSHOT__` 嵌着整份
    // 定义（视图也在里面），那是容器要用的（§6.4）。所以「不进正文」要在正文那一份上验。
    const body = reportBodyHtml(withView(), VALUES)
    expect(withoutShells(body)).not.toContain(VIEW_TEXT)
    expect(body).not.toContain('id="page-p_view"')
    // 那句文案只住在**惰性模板**里（P3 的视图壳）：摘掉模板就一个字不剩，留着的那份也进不了
    // 文档树——这一条把「读者看不见」钉死，不让上面那句 `not.toContain` 退化成一个空断言。
    expect(body).toContain('<template data-view-shell="p_view">')
    expect(body).toContain(VIEW_TEXT)
    // 两页正文都在（别把整页过滤做成「全都不出」）
    expect(body).toContain('id="page-p1"')
    expect(body).toContain('id="page-p2"')
  })

  it('页签数 = 可见页数，视图那枚不出（点过去是一片空白）', () => {
    const html = snapshotHtml(withView(), VALUES, RUNTIME)
    expect(html.match(/class="tab"/g) ?? []).toHaveLength(2)
    expect(html).toContain('data-tab="p1"')
    expect(html).toContain('data-tab="p2"')
    expect(html).not.toContain('data-tab="p_view"')
    // 锚点同理：容器里那份视图**不带 id**（§6.1），正文再撞一个出来会让页签跳错地方
    expect(html).not.toContain('id="page-p_view"')
  })

  it('视图排在第一位时，首帧仍指向第一张**可见**页（否则首屏一片空白）', () => {
    const body = reportBodyHtml(withView(true), VALUES)
    // 只有第一张可见页不带 `x-cloak`，其余页等 Alpine 接管（数 `x-cloak` 的总数会把页名那句
    // 也算进去——瀑布态的 `.ptitle` 自己也挂一个，所以只看 `<section>` 那几个标签）。
    // 壳那份也先摘掉：它**故意不带** Alpine 属性（容器在 Alpine 作用域之外，`x-cloak` 没人摘，
    // 会把整份视图永久藏住，§6.1），不摘的话它会被当成「第三个可见页」混进这一段。
    const sections = withoutShells(body).match(/<section class="page"[^>]*>/g) ?? []
    expect(sections).toHaveLength(2)
    expect(sections[0]).not.toContain('x-cloak')
    expect(sections[1]).toContain('x-cloak')
    expect(sections[0]).toContain('id="page-p1"')
    const html = snapshotHtml(withView(true), VALUES, RUNTIME)
    expect(html).toContain("x-data=\"{ tab: 'p1'")
    expect(html).not.toContain("tab: 'p_view'")
  })

  it('调用方给的 tab 是一页视图时退回首页（设计器预览正在编辑视图的那一帧）', () => {
    const html = snapshotHtml(withView(), VALUES, RUNTIME, { tab: 'p_view' })
    expect(html).toContain("x-data=\"{ tab: 'p1'")
    expect(html).not.toContain("tab: 'p_view'")
    // 给的是可见页就照给（别把这条退化成「永远回首页」）
    expect(snapshotHtml(withView(), VALUES, RUNTIME, { tab: 'p2' })).toContain("x-data=\"{ tab: 'p2'")
  })

  it('只剩一页可见时不出页签、也不挂 Alpine（读者手上没有第二页可选）', () => {
    const html = snapshotHtml(withView(true), VALUES, RUNTIME)
    // 这里三页里有两页可见，还是带页签的；真正要验的是「可见页只剩一页」那一种
    expect(html).toContain('class="tabs"')
    const one = snapshotHtml(
      { ...withView(), pages: withView().pages.filter((p) => p.id !== 'p2') },
      VALUES,
      RUNTIME,
    )
    expect(one).not.toContain('class="tabs"')
    expect(one).not.toContain('x-data="')
    expect(one).toContain('<span class="doc-title" title="销售月报">销售月报</span>')
  })

  it('打印页（PDF）的页数 = 可见页数，视图那页的文案也不在纸上', () => {
    const paper = printHtml(withView(), VALUES, {})
    expect(paper.match(/<section class="page">/g) ?? []).toHaveLength(2)
    expect(paper).not.toContain(VIEW_TEXT)
    // 视图页要是画进去了，纸的末尾会多一段——连同它的页名一起
    expect(paper).not.toContain('城市明细')
  })

  it('`visiblePages` 只认 `true`（`false` 是校验会拒的错形状，这里当普通页）', () => {
    const page = (id: string, flag?: unknown): ReportDoc['pages'][number] =>
      ({ id, title: id, components: [], ...(flag === undefined ? {} : { drillView: flag }) }) as ReportDoc['pages'][number]
    expect(visiblePages([page('a'), page('b', true), page('c', false), page('d')]).map((p) => p.id)).toEqual(['a', 'c', 'd'])
    expect(visiblePages(undefined)).toEqual([])
  })
})

/** 条件格式在快照里只有一个去向：`<td>` 上的 `color` / `background`。
 *  它的规则由 LLM 写进 Report JSON（校验在 sidecar 的 report_schema），这里只管**照着画**——
 *  所以断言的看点是「颜色落在对的格上」和「不该上的格一个都没上」。 */
describe('快照的条件格式（正文表格）', () => {
  const R: DatasetQueryResult = {
    ok: true,
    columns: [
      { name: '区域', role: 'dimension' },
      { name: '环比增长', role: 'measure' },
      { name: '完成率', role: 'measure' },
    ],
    rows: [
      ['华东', 12, 95],
      ['华南', -5, 80],
      ['华北', 0, 60],
    ],
    rowCount: 3,
  }
  const values: SnapshotValues = { t1: R }

  /** 表格带条件格式时，第 i 行的三个 `<td ...>` 开标签 */
  const rowTags = (html: string, i: number): string[] => {
    const body = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'))
    const rows = body.match(/<tr>.*?<\/tr>/g) ?? []
    return rows[i].match(/<td[^>]*>/g) ?? []
  }

  /** 第 i 行第 j 格的**整段**（连内容）。数据条与图标集画在 `<td>` **里面**，
   *  只看开标签的那份 `rowTags` 看不见它们——这两样新东西恰好就是本轮要验的。 */
  const cellHtml = (html: string, i: number, j: number): string => {
    const body = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'))
    const rows = body.match(/<tr>.*?<\/tr>/g) ?? []
    return (rows[i].match(/<td[^>]*>[\s\S]*?<\/td>/g) ?? [])[j]
  }

  const tableWith = (format: ReportComponent['format']): ReportDoc =>
    report([
      { id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} }, format },
    ])

  it('sign：>0 绿、<0 红、=0 不着色，且只碰写了规则的那一列', () => {
    const html = snapshotHtml(tableWith([{ col: '环比增长', kind: 'sign' }]), values, RUNTIME)
    expect(rowTags(html, 0)[1]).toContain('color:#52c41a')
    expect(rowTags(html, 1)[1]).toContain('color:#cf1322')
    expect(rowTags(html, 2)[1]).not.toContain('color')
    expect(rowTags(html, 0)[0]).not.toContain('color') // 维度列
    expect(rowTags(html, 0)[2]).not.toContain('color') // 没规则的度量列
  })

  it('threshold：首个命中生效，都不中且没 else 就不着色', () => {
    const steps = [
      { gte: 90, tone: 'good' as const },
      { gte: 70, tone: 'warn' as const },
    ]
    const html = snapshotHtml(tableWith([{ col: '完成率', kind: 'threshold', steps }]), values, RUNTIME)
    expect(rowTags(html, 0)[2]).toContain('color:#52c41a') // 95 → good
    expect(rowTags(html, 1)[2]).toContain('color:#faad14') // 80 → warn（70 那一档）
    expect(rowTags(html, 2)[2]).not.toContain('color') // 60 落空且无 else
  })

  it('scale：只上底色，域取**整列**（最小最浅、最大最深、中间插值）', () => {
    const html = snapshotHtml(tableWith([{ col: '完成率', kind: 'scale' }]), values, RUNTIME)
    expect(rowTags(html, 0)[2]).toContain('background:#bae0ff') // 95 = 列最大
    expect(rowTags(html, 2)[2]).toContain('background:#f0f5ff') // 60 = 列最小
    expect(rowTags(html, 1)[2]).toContain('background:#d1e9ff') // 80 插到中间
    expect(rowTags(html, 0)[2]).not.toContain('color') // 色阶不碰字色
  })

  it('bar：条长 = 这一格在**整列**里的位置，条铺在格子里、不占列宽', () => {
    const html = snapshotHtml(tableWith([{ col: '完成率', kind: 'bar' }]), values, RUNTIME)
    // 完成率 = 95 / 80 / 60 → 100% / 57.14% / 0%（最小那一格是空条，不是没有条）
    expect(cellHtml(html, 0, 2)).toContain('width:100.00%')
    expect(cellHtml(html, 1, 2)).toContain('width:57.14%')
    expect(cellHtml(html, 2, 2)).toContain('width:0.00%')
    // 半透明的那一层 + 格子得是定位上下文（不然条会飘到表格外），文字另包一层压在条上面
    expect(cellHtml(html, 0, 2)).toContain('background:rgba(22,119,255,0.3)')
    expect(cellHtml(html, 0, 2)).toContain('position:relative')
    expect(cellHtml(html, 0, 2)).toMatch(/<i [^>]*><\/i><span style="position:relative">95<\/span>/)
    // 没写规则的列一个字节都不多（维度列与另一条度量列）
    expect(cellHtml(html, 0, 0)).not.toContain('<i ')
    expect(cellHtml(html, 0, 1)).not.toContain('<i ')
  })

  it('bar：颜色可以自己指定（规则里的 `color` 盖过主题主色）', () => {
    const html = snapshotHtml(tableWith([{ col: '完成率', kind: 'bar', color: '#e11d48' }]), values, RUNTIME)
    expect(cellHtml(html, 0, 2)).toContain('background:rgba(225,29,72,0.3)')
  })

  it('icon：取「at 不超过本格数值」的最高那档，画成**内联 SVG**（不是字体图标，产物零外部依赖）', () => {
    const steps = [
      { at: 0, icon: 'down' as const },
      { at: 90, icon: 'up' as const },
    ]
    const html = snapshotHtml(tableWith([{ col: '完成率', kind: 'icon', iconSteps: steps }]), values, RUNTIME)
    expect(cellHtml(html, 0, 2)).toContain('<svg') // 95 → up
    expect(cellHtml(html, 0, 2)).toContain('fill="#52c41a"')
    expect(cellHtml(html, 1, 2)).toContain('fill="#cf1322"') // 80 → down
    expect(cellHtml(html, 1, 2)).toContain('<path d="M8 13l5-6H3z"') // 闭集里的形状，路径写死在产物里
    // 图标在数字**前面**（读作「↑ 95」，而不是「95 ↑」）
    expect(cellHtml(html, 0, 2)).toMatch(/<svg[\s\S]*<\/svg>95<\/td>/)
    // 没写规则的列一个图标都不画
    expect(cellHtml(html, 0, 1)).not.toContain('<svg')
  })

  it('bar / icon：认不出的台阶与图标整档丢掉（校验是 sidecar 的事，快照只管画）', () => {
    const html = snapshotHtml(
      tableWith([
        { col: '完成率', kind: 'icon', iconSteps: [{ at: 0, icon: 'star' as never }] },
      ]),
      values,
      RUNTIME,
    )
    expect(html).toContain('完成率')
    // 比的是**格子**：工具条上那几枚图标（主题选择器）本来就是内联 SVG，拿整篇 HTML 比会恒红
    expect(cellHtml(html, 0, 2)).toContain('95')
    expect(cellHtml(html, 0, 2)).not.toContain('<svg')
  })

  it('同一列两条规则叠加：字色与底色并存（谁也不盖谁）', () => {
    const html = snapshotHtml(
      tableWith([
        { col: '环比增长', kind: 'sign' },
        { col: '环比增长', kind: 'scale' },
      ]),
      values,
      RUNTIME,
    )
    expect(rowTags(html, 0)[1]).toContain('color:#52c41a')
    expect(rowTags(html, 0)[1]).toContain('background:#bae0ff') // 12 = 列最大
    expect(rowTags(html, 1)[1]).toContain('background:#f0f5ff') // -5 = 列最小
  })

  it('认不出的规则整条丢掉，表格照出（校验是 sidecar 的事，快照只管画）', () => {
    const html = snapshotHtml(
      tableWith([
        { col: '不存在的列', kind: 'sign' },
        { kind: 'sign' },
        { col: '完成率', kind: '加粗' as ReportFormatRule['kind'] }, // 模型写得出协议外的 kind
      ]),
      values,
      RUNTIME,
    )
    expect(html).toContain('华东')
    expect(html).toContain('完成率')
    // 只看格子：整篇 CSS 里本来就有 color/background（那是主题的事）
    const tds = (html.match(/<td[^>]*>/g) ?? []).join('')
    expect(tds).not.toContain('color:')
    expect(tds).not.toContain('background:')
  })
})

/** §18 闸 3：刷新记录必须落在**产物本身**上（导出物离开应用之后，看的人只有它可依）。 */
// ---------------------------------------------------------------------------
// 交付物里的交互：页签 / 排序 / 翻页 / 增量更新
//
// 这些能力全在**内联的那段运行时**里。断言分两层：标记层（TS 侧拼出来的 DOM 对不对）与
// 脚本层（运行时该有的钩子有没有被写进去）。真正的点击行为只能在浏览器里验。
// ---------------------------------------------------------------------------

/** 两页报表 —— 页签只有在多页时才该出现。 */
function twoPages(): ReportDoc {
  return {
    version: '1.0',
    report: { name: '销售月报' },
    dataSources: [{ id: '数据', datasetId: 'ds-1' }],
    pages: [
      { id: 'p1', title: '经营概览', components: [{ id: 'c1', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } }] },
      { id: 'p2', title: '区域明细', components: [{ id: 'c2', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } }] },
    ],
  }
}

describe('多页报表的工具条（报表名 / 页签 / 分页·瀑布 / 全屏）', () => {
  const html = snapshotHtml(twoPages(), VALUES, RUNTIME)

  it('多页出页签栏，状态挂在 Alpine 上', () => {
    expect(html).toContain('<nav class="tabs" role="tablist">')
    expect(html).toContain('data-tab="p1"')
    expect(html).toContain('data-tab="p2"')
    // 点页签走 `go(id)`（见下一条）：分页态只是换 tab，瀑布态得滚过去
    expect(html).toContain(`@click="go('p1')"`)
    // 页签与形态 = `#report-app` 上 x-data 的字段，点一下就是赋值（Pico 没有页签组件，不引第二个库）。
    // 挂在**外面那层**：`__reportUpdate` 换掉的是里面的 `#report-inner`，挂在被换节点上的状态
    // 每推一次正文就被抹一次（预览里改个筛选，页签跳回第一页）。
    expect(html).toContain(`<div id="report-app" x-data="{ tab: 'p1', flow: false, go(id) {`)
    expect(html).toContain(':aria-selected=')
  })

  it('页面的显隐由 Alpine 管：非首页先 x-cloak 藏住（接管前不能几页叠着闪）', () => {
    // 每页挂 `id="page-<页id>"`：瀑布态点页签要 `getElementById` 滚过去（见 `go`）
    expect(html).toContain('id="page-p1"')
    expect(html).toContain('id="page-p2"')
    // 页名在**页顶**（瀑布态左对齐），不在页脚——设计态画布那栏也是页名在格子上方
    expect(html).toContain(
      `<section class="page" id="page-p1" x-show="flow || tab === 'p1'" x-transition.opacity.duration.200ms><div class="ptitle" x-show="flow" x-cloak>经营概览</div><div class="grid">`,
    )
    expect(html).toContain(
      `<section class="page" id="page-p2" x-show="flow || tab === 'p2'" x-transition.opacity.duration.200ms x-cloak><div class="ptitle" x-show="flow" x-cloak>区域明细</div><div class="grid">`,
    )
    // 页名必须在栅格**之前**：挪到页脚就跟末尾那张卡片挤在同一段视线里
    const p1 = html.indexOf(`x-show="flow || tab === 'p1'" x-transition.opacity.duration.200ms>`)
    expect(html.indexOf('class="ptitle"', p1)).toBeLessThan(html.indexOf('<div class="grid">', p1))
    // x-cloak 只有在样子里真被藏起来才算数，否则属性挂着也是白挂
    expect(html).toContain('[x-cloak] { display: none !important; }')
  })

  /** 两态都出页签。瀑布态下它改成「翻到那一页」——点了滚过去（与设计态画布那颗页签同一个行为）。
   *  从前瀑布态整排藏掉，理由是「全篇连排，没有当前页可选」；可读者正在一条长滚动里翻，
   *  恰恰最需要一根能直接跳过去的目录。 */
  it('页签两种形态都出，瀑布态点了滚过去', () => {
    expect(html).toContain('<nav class="tabs" role="tablist">')
    expect(html).not.toContain('x-show="!flow"')
    // 滚动量要减掉吸顶工具条那一截：不减的话页顶正好塞在 `.bar` 底下
    expect(html).toContain('getBoundingClientRect().height : 0) + 12')
    // 不加 x-cloak 兜底：接管前那一帧本来就长成「只显示第一页」的分页样子，藏起来反倒会闪
    expect(html).not.toContain('<nav class="tabs" role="tablist" x-cloak>')
  })

  it('工具条是一片吸顶卡片：上下留白归 padding（margin 吸顶时不跟着走），按钮文字不折行', () => {
    // 吸顶：页数一多要滚很久，工具条是回到「另一页 / 另一种看法」的唯一入口
    expect(html).toContain('.bar { position: sticky; top: 0; z-index: 5; margin: -12px 0 0; padding: 12px 0; background: var(--page-bg); }')
    // 卡片底必须实心，否则正文从它下面穿过去时是花的
    expect(html).toContain('background: var(--card-bg); border: 1px solid var(--card-border); border-radius: 8px; }')
    // 被挤窄时该让的是报表名（它自己会省略号收口），不是按钮——「全屏」折成两行就是这么来的
    expect(html).toContain('.bar-right { display: flex; align-items: center; gap: 8px; margin-left: auto; flex: none; }')
    expect(html).toContain('white-space: nowrap; border: 0; border-radius: 6px;')
    // 一行真放不下时整组掉到第二行，而不是把卡片撑出横向滚动（分享页在手机上就这么宽）
    expect(html).toContain('.bar-in { display: flex; flex-wrap: wrap;')
  })

  it('上下留白长在吸顶的衬底上，不在卡片上：卡片一贴顶边，留白还得在', () => {
    // 衬底与卡片是两层，留白只有落在衬底（.bar）的 padding 里才跟得住吸顶
    expect(html).toContain('margin: -12px 0 0; padding: 12px 0;')
    expect(html).toContain('<header class="bar"><div class="bar-in">')
    // 卡片自己不许再带纵向外边距：那会变成两层留白、不滚时也就罢了，吸顶时那层是空的
    expect(html).not.toContain('border-radius: 8px; margin:')
  })

  /** 悬停只换底色会被 Pico 反咬一口：它自带的 `button:hover`（元素 + 伪类）特异性高过光秃秃的
   *  `.fs`，会在那一刻把 `--pico-color` 刷成 `--pico-primary-inverse`（白）。底色换成浅色时
   *  就成了白字压浅底 —— 用户报的「hover 上去文字看不清」正是这么来的。所以颜色得一并钉死。 */
  it('悬停规则把文字色一并钉住，不让 Pico 的 hover 白字钻进来', () => {
    expect(html).toContain(
      '.tab:hover, .seg button:hover, .fs:hover { --pico-background-color: var(--accent-hover); --pico-color: var(--page-text); }',
    )
  })

  /** 表头那一格的字色**必须自己钉住**，与另外几面同一个来源。不钉的话生效的是 Pico 自带的
   *  `th { color: var(--pico-color) }`，而 `--pico-color` 在我们这套里只在**被显式覆盖过的那些
   *  构件**上有值（工具条、筛选栏、页签…），表格这一支没有，于是它落到 Pico 的缺省 `#373c44`。
   *  浅色表头底上只是略深一点、没人看得出来；**大屏那一套（表头底 #17233a、页字 #e6edf3）
   *  就变成深底压深字**——页面上最该先读到的一行反而最看不清。长图与设计器画布两面
   *  本来就是拿 `theme.page.text` 画的，只这一面漏了。
   *
   *  （2026-09-29 第 5 期 A 块：这句原先还引 `report-pptx.ts` 的 `headColor: c.text` 作证。
   *  报表 PPTX 那一面退役、文件已删，引文跟着撤——留着就是一处指不到东西的引用。） */
  it('表头字色跟着主题的页字走，不留给 Pico 的缺省灰', () => {
    expect(html).toContain('th { position: sticky; top: 0; background: var(--head-bg); color: var(--page-text);')
    // 深底那一套：表头底与页字确实一深一浅，两者都得在产物里，别让同一支灰把它们盖成一样
    const screenDoc = twoPages()
    screenDoc.report.theme = 'screen'
    const screen = snapshotHtml(screenDoc, VALUES, RUNTIME)
    expect(screen).toContain('--head-bg: #17233a;')
    expect(screen).toContain('--page-text: #e6edf3;')
  })

  /** 底色太浅等于没有：原来三个按钮的悬停是「在轨道上换卡片白、在卡片上换轨道白」，差 5/255，
   *  用户报「hover 看不出来」。现在一律换成主色淡底 —— 与选中态的实心主色是同一支颜色的两级，
   *  看得见又不抢戏。淡底由主题主色现算 rgba，所以换个主题它跟着换（vivid 起手是紫的）。 */
  it('悬停底色是主色淡底，深浅随主题走', () => {
    const vividDoc = twoPages()
    vividDoc.report.theme = 'vivid'
    const vivid = snapshotHtml(vividDoc, VALUES, RUNTIME)
    // business 的主色是 #1677ff、vivid 是 #6d28d9，两边的悬停底色不该是同一个字符串
    expect(html).toContain('--accent-hover: rgba(22, 119, 255, 0.1);')
    expect(vivid).toContain('--accent-hover: rgba(109, 40, 217, 0.1);')
    // 差 5/255 的那两套近白底不该再回来
    expect(html).not.toContain('--pico-background-color: #ffffff; --pico-color')
    expect(html).not.toContain('.fs:hover { --pico-background-color: #fafafa;')
  })

  /** 页名在页顶，2026-10-17 起是**水平居中的主题胶囊**（用户从 A/B/C 里选了 A：主题色
   *  10% 淡底 + 主题色文字）。名下那 12 归它自己的 margin-bottom；名上那 24 归
   *  `.flow.named .page + .page`（见前一条）。 */
  it('瀑布态页名是页顶居中的主题胶囊', () => {
    expect(html).toContain(
      '.ptitle { width: fit-content; margin: 0 auto 12px; padding: 3px 14px; border-radius: 999px;',
    )
    expect(html).toContain('color: var(--accent); background: var(--accent-hover);')
    expect(html).not.toMatch(/\.ptitle \{[^}]*text-align/)
  })

  it('工具条自左向右：报表名 → 页签轨道 →（推到右端）分页·瀑布 + 全屏', () => {
    expect(html).toContain('<header class="bar">')
    // 报表名回到工具条左端：快照里那句大标题撤了之后，导出物总得有个名字
    expect(html).toContain('<span class="doc-title" title="销售月报">销售月报</span>')
    const order = ['class="doc-title"', 'class="tabs"', 'class="bar-right"'].map((s) => html.indexOf(s))
    expect(order[0]).toBeGreaterThan(-1)
    expect(order[0]).toBeLessThan(order[1])
    expect(order[1]).toBeLessThan(order[2])
    // 「分页名称」那颗勾选框已经删了：工具条上不再有第二处管页名露不露的东西（见 barHtml）
    expect(html).not.toContain('class="names"')
    expect(html).not.toContain('.names {')
    // 分段控件两格：静态那个 aria-pressed 是给 Alpine 接管前那一帧兜底的（它最后才解析，工具条第一帧就在 DOM 里）
    expect(html).toContain('<button type="button" aria-pressed="true" @click="flow = false"')
    expect(html).toContain('<button type="button" aria-pressed="false" @click="flow = true"')
    // 全屏按钮：图标内联（产物要能断网双击打开，不引字体也不引图标库）
    expect(html).toContain('data-fullscreen')
    expect(html).toContain('data-fs-label')
    expect(html).toContain('<svg viewBox="0 0 16 16"')
    // 分段控件**不能**挂 role="group"：Pico 把 [role=group] 当表单按钮组接管（width:100% +
    // 子项 flex:1 1 auto），两格被撑到 83px 一颗，右端那颗全屏就被挤出工具条了
    expect(html).toContain('<div class="seg">')
    expect(html).not.toContain('class="seg" role="group"')
  })

  it('工具条上那几个词由调用方注入（不注就用快照自带的中文）', () => {
    const en = snapshotHtml(twoPages(), VALUES, RUNTIME, {
      ui: {
        themes: { business: 'Business', vivid: 'Vivid', muted: 'Muted', screen: 'Screen' },
        themeMenu: 'Theme',
        fullscreen: 'Fullscreen',
        exitFullscreen: 'Exit fullscreen',
        paged: 'Paged',
        flow: 'Flow',
      },
    })
    expect(en).toContain('>Paged</button>')
    expect(en).toContain('>Flow</button>')
    expect(en).toContain('>Fullscreen</span></button>')
    expect(en).not.toContain('>全屏</span>')
    expect(html).toContain('>全屏</span></button>')
    expect(html).toContain('>分页</button>')
    expect(html).toContain('>瀑布</button>')
  })

  /** C1a：那颗「打印」键的**生成能力**。
   *  🔴 2026-10-18 起产物不再传它（用户口径：「irt 产物中不要有打印按钮」，见上面那条
   *  「产物那套文案不再带打印键」）；这里钉的是「传了才出、纸上没有」这套机制本身。 */
  it('给了 `print` 才出那颗打印键，纸上一律没有它', () => {
    // 这份 `html` 一个词都没注，走的是 `TOOLBAR_LABELS` 那条兜底路：没有它
    expect(html).not.toContain('data-print')

    const art = snapshotHtml(twoPages(), VALUES, RUNTIME, {
      ui: {
        themes: { business: 'Business', vivid: 'Vivid', muted: 'Muted', screen: 'Screen' },
        themeMenu: 'Theme',
        fullscreen: 'Fullscreen',
        exitFullscreen: 'Exit fullscreen',
        paged: 'Paged',
        flow: 'Flow',
        print: 'Print',
      },
    })
    expect(art).toContain('data-print')
    expect(art).toContain('@click="window.print()"')
    // 词是注进来的那一个（不是兜底中文），且图标内联——产物要能断网双击打开，不引字体也不引图标库
    expect(art).toContain('aria-label="Print"')
    expect(art).toContain('title="Print"')
    expect(art).toContain('<span>Print</span>')
    // 位置：与全屏同在右端那只 `.bar-right` 里（那两颗挨着，左端是报表名与页签）
    const right = art.indexOf('class="bar-right"')
    expect(right).toBeGreaterThan(-1)
    expect(art.indexOf('data-print')).toBeGreaterThan(right)
    expect(art.indexOf('data-print')).toBeLessThan(art.indexOf('data-fullscreen'))

    // **纸上一律没有它**，两条路各走一遍：
    // ① 打印页根本不渲染工具条（`printHtml` 不调 `barHtml`），所以不可能带出这颗键；
    expect(printHtml(twoPages(), VALUES, {})).not.toContain('data-print')
    // ② 反过来，快照被 Ctrl+P 打时收掉的是**整条** `.bar`（不是逐颗按钮）——所以不必为这颗键
    //    单写一条 `@media print` 规则。长在**表体**里的键才要单写，那里没有 `.bar` 这个祖先
    //    可依；这颗长在工具条上，跟着整条走。
    expect(art).toContain('@media print { .bar { display: none; } }')
  })

  it('产物那套文案不再带「打印」键（用户口径：irt 产物里不要打印按钮）', () => {
    // 这里只钉「没有这一格」：`reportArtifactLabels()` 的其余词要 i18n 初始化，
    // 而本套是纯 node 环境；真正落盘那一份由下面那条「没注 print 就不出键」覆盖。
    expect('print' in reportArtifactLabels()).toBe(false)
  })

  it('切页签后重画图表（隐藏容器里 init 出来的是 0×0 空白）', () => {
    expect(html).toContain("$watch('tab'")
    expect(html).toContain('window.__reportSyncCharts')
  })

  it('切浏览形态也要重画', () => {
    expect(html).toContain("$watch('flow'")
  })

  it('单页也出工具条（报表名 + 全屏），但不出页签与分段控件、也不挂 Alpine', () => {
    const one = snapshotHtml(report([]), {}, RUNTIME)
    expect(one).not.toContain('class="tabs"')
    // 同理只看属性本身：运行时脚本的注释里提过 x-data
    expect(one).not.toContain('x-data="')
    expect(one).toContain('<header class="bar">')
    expect(one).toContain('<span class="doc-title" title="销售月报">销售月报</span>')
    expect(one).toContain('data-fullscreen')
    // 「分页 / 瀑布」那段不出（单页没得比）；主题那颗照样出。
    expect(one).not.toContain('>分页</button>')
    // 主题那颗**照样出**：它要的浮层已经搬进无条件内联的主题运行时，不再依赖有没有 cube
    expect(one).toContain('data-theme-pick-open')
  })

  it('打印页不做交互：多页全展开、无页签、不挂 Alpine', () => {
    const out = printHtml(twoPages(), VALUES, {})
    expect(out).not.toContain('class="tabs"')
    // 打印窗口里跑不了脚本（WebView2 的 PrintToPdf 不执行 JS），挂 x-show 只会让非首页**永久消失**
    expect(out).not.toMatch(/<[a-z][^>]*\sx-(show|cloak|data|init|on)[=:]/)
    // 每页的页名都出，且都在**页顶**（快照里那句 .ptitle 的位置）
    expect(out).toContain('<div class="ptitle">经营概览</div><div class="grid">')
    expect(out).toContain('<div class="ptitle">区域明细</div><div class="grid">')
    expect(out).not.toContain('<h2>')
  })
})

describe('表格的排序与翻页', () => {
  const one = (format?: ReportComponent['format']): ReportDoc =>
    report([{ id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 8 }, data: { query: {} }, format }])
  const html = snapshotHtml(one(), VALUES, RUNTIME)

  it('表格标了 data-sortable（Tablesort 的挂载点），度量列声明数值排序', () => {
    expect(html).toContain('<table data-sortable>')
    // 显示的是 toLocaleString 的「1,234」，不声明 method 的话 Tablesort 会按字符串排
    expect(html).toContain('<th class="r" data-sort-method="number">销售金额合计</th>')
    expect(html).toContain('<th class="l">区域</th>')
  })

  it('运行时注册了 number 排序器（Tablesort 的 dist 只带字符串比较器）', () => {
    expect(html).toContain("Tablesort.extend('number'")
    expect(html).toContain('isNaN')
  })

  it('排序后按当前 DOM 顺序重算页码窗口', () => {
    expect(html).toContain("table.addEventListener('afterSort'")
    expect(html).toContain('paginate(table, 1)')
  })

  it('行数不超过一页就不出分页条', () => {
    // 断言看标记不看字符串：运行时脚本里本来就有 '[data-pager]' 这个选择器
    expect(html).not.toContain('class="pager"')
  })

  it('超过一页才出分页条，页大小与常量同源', () => {
    const rows = Array.from({ length: TABLE_PAGE_SIZE + 1 }, (_, i) => [`R${i}`, i])
    const out = snapshotHtml(one(), { t1: { ...RESULT, rows } }, RUNTIME)
    expect(out).toContain('class="pager"')
    expect(out).toContain('data-page-label')
    expect(out).toContain(`var PAGE = ${TABLE_PAGE_SIZE}`)
    // 分页条只在快照里：打印页是纸，翻页没有意义
    expect(printHtml(one(), { t1: { ...RESULT, rows } }, {})).not.toContain('class="pager"')
  })

  it('分页条上那句条数：数在生成期就算好（没有 JS 也读得出），模板随标记一起走', () => {
    const rows = Array.from({ length: TABLE_PAGE_SIZE + 1 }, (_, i) => [`R${i}`, i])
    const out = snapshotHtml(one(), { t1: { ...RESULT, rows } }, RUNTIME)
    // 两条承重的东西都落在这**一格**上：
    //  ① **数**——生成期烘好的。产物是能双击打开的独立文件，没有 JS 的那一瞬也该读得出「几条」；
    //  ② **模板**（`data-tpl`）——运行时按搜索后的行数重写那个数时要用它，而运行时手里一个翻译
    //     都没有（这一格的语言只能随标记一起走）。
    // 调用方注进去的是哪个语言，标记里就是哪个语言，见上面那条 `"rowsTotal":"{n} rows"`。
    expect(out).toContain(`<span data-page-total data-tpl="共 {n} 条">共 ${rows.length} 条</span>`)
    // 「每页几行」（2026-09-26 用户：「表格底部要显示每页多少条」）：**静态**一格——翻页时它不变，
    // 所以生成期写死、不进上面那套 `data-tpl` 运行时替换
    expect(out).toContain(`<div class="pager" data-pager data-page-size="${TABLE_PAGE_SIZE}">`)
    expect(out).toContain(`<span>每页 ${TABLE_PAGE_SIZE} 条</span>`)
  })

  it('每页条数可以由作者按表改（`table.pageSize`）：那个数随标记走，运行时按它算页数', () => {
    const tableDoc = (table?: ReportComponent['table']): ReportDoc =>
      report([{ id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 8 }, data: { query: {} }, ...(table ? { table } : {}) }])
    /** 12 行：够不着缺省那 50，所以只有作者把每页缩到 10 才该出分页条。 */
    const small = Array.from({ length: 12 }, (_, i) => [`R${i}`, i])
    const capped = snapshotHtml(tableDoc({ pageSize: 10 }), { t1: { ...RESULT, rows: small } }, RUNTIME)
    expect(capped).toContain('class="pager"')
    expect(capped).toContain('data-page-size="10"')
    // 反面：同一份数据、不配 pageSize ⇒ 一行都不分页（这一条同时钉住「判据按作者那个数、
    // 不是按模块常量」——否则 12 行的表两种配法都不出分页条，上面那条就成了空转）
    expect(snapshotHtml(tableDoc(), { t1: { ...RESULT, rows: small } }, RUNTIME)).not.toContain('class="pager"')
    // 缺省那张表把缺省值带上（运行时拿它兜底），而且运行时读的是**标记上那个数**：
    // 读模块常量的话，「面板上写 10、产物里还是按 50 翻」——正是这个键要修的那种漂。
    const big = snapshotHtml(tableDoc(), { t1: { ...RESULT, rows: Array.from({ length: 60 }, (_, i) => [`R${i}`, i]) } }, RUNTIME)
    expect(big).toContain(`data-page-size="${TABLE_PAGE_SIZE}"`)
    expect(big).toContain("size: Number(pager.getAttribute('data-page-size')) || PAGE")
    expect(big).toContain('Math.ceil(rows.length / size)')
  })

  it('量过列宽的表在初始化时**补全 colgroup**：作者只量了一部分列时，其余列不该被压成一样宽', () => {
    // 作者往往只量了一部分列（很常见：量三五列、其余交给浏览器）。固定布局下**没写宽度的列
    // 只能平分剩余宽度**、与内容无关——于是「客户名称」与「数量」拿一样宽，长的被省略号截掉、
    // 短的留着空，而表宽恒等于卡片宽 ⇒ 横滑条永远不出现（用户报的正是这句）。补全那一段
    // 是**内联进运行时**的（`inlineFn`），漏了的症状就是那张表恒被压扁。
    const tdoc: ReportDoc = report([
      { id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 8 }, data: { query: {} }, table: { columns: { 地区: { w: 84 } } } },
    ])
    const out = snapshotHtml(tdoc, VALUES, RUNTIME)
    expect(out).toContain(fillColWidths.toString())
    expect(out).toContain('fillColWidths(table);')
    // 顺序也是承重的：补全会改列宽，跑在 `refreeze` 之后的话量到的冻列偏移是「压扁之后」的
    // （`refreeze` 别处也叫，所以钉的是**这两句挨着**、且先后如此）
    expect(out).toMatch(/fillColWidths\(table\);\s*refreeze\(table\);/)
  })

  it('表内搜索框的选择器**压得过 Pico**：单写一个 `.tsearch` 会被原生 input 那几条顶掉', () => {
    // Pico 给每个非勾选类的 input 写了 height + padding，选择器是 `input:not([type=checkbox], …)`
    // ——(0,1,1)，而裸的 `.tsearch` 只有 (0,1,0)，**输给它**：实测那个框 67px 高、左边还被留出
    // 一圈放大镜位（用户：「生成后的产物搜索栏太高了」）。抬到 `.cell-body input.tsearch` 之后与
    // 它打平，而 baseCss 排在 Pico 之后 ⇒ 我们赢。**这条钉子防的是「以后有人把它清理回裸类名」**。
    const withSearch: ReportDoc = report([
      { id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 8 }, data: { query: {} }, table: { search: true } },
    ])
    const out = snapshotHtml(withSearch, VALUES, RUNTIME)
    expect(out).toContain('<input class="tsearch" type="search" data-tsearch')   // 类名没变
    expect(out).toContain('.cell-body input.tsearch')
    expect(out).toMatch(/\.cell-body input\.tsearch \{[^}]*height: auto/)
    expect(out).not.toMatch(/^\s*\.tsearch \{/m)
  })

  it('条数那句：运行时按**筛完之后**的行数重写，模板从标记里读', () => {
    const rows = Array.from({ length: TABLE_PAGE_SIZE + 1 }, (_, i) => [`R${i}`, i])
    // 对着**整份产物**断言（不像别处那样抠出 runtime script）：`paginate` 长在 `runtimeJs` 那一段里，
    // 而现成那两个抠取器认的是别的标记（`paintBox` / `globalThis.__spCell`），都在 cube 那一支上。
    // 下面这两串只在运行时源码里出现——标记里是 `data-page-total` 这个属性名，不是这句 JS。
    const out = snapshotHtml(one(), { t1: { ...RESULT, rows } }, RUNTIME)
    // 两句都得在：少了前一句是「运行时要改的那一格根本没被记住」（搜索之后条数原地不动，而页码
    // 已经跟着变了——「1 / 1，共 300 条」这种自相矛盾的读法）；少了后一句是那个数被擦成空串。
    expect(out).toContain("total: pager.querySelector('[data-page-total]')")
    expect(out).toContain("(st.total.getAttribute('data-tpl') || '').replace('{n}', String(rows.length))")
  })

  it('打印页不上任何排序钩子（没有脚本会去跑它）', () => {
    expect(html).toContain('Tablesort')
    expect(printHtml(one(), VALUES, {})).not.toContain('Tablesort')
  })

  it('排序标记：缺省常驻一枚灰的双向箭头，排过换成实心三角', () => {
    // 缺省那枚由排序脚本初始化时写在**每个可排序的表头**上（`role=columnheader`），`aria-sort`
    // 由点击写在被点的那一格上——我们只按属性画，所以标记与真实排序状态不可能不一致。
    // **缺省态常驻**（2026-09-26 用户第二轮：「图标改成长驻」，第一轮那条「没排过不画」只活了一轮）；
    // 排过那两枚是**实心三角**（同一轮：「排序图标细条看不清楚」——箭头字形本身就是细笔画，
    // 压到 .7em 只剩一条线）。
    // **是行内盒子、始终跟在标题后边**（2026-09-26 第二轮：「图标要始终跟在标题文本后边」）：
    // 它有 14.4px 的推进宽（字形 + 4px 间距），算在标题这一行里——所以这里只钉「画的是什么」，
    // 「这一行放不放得下」钉在 `report-cell.spec.ts` 的 `fillColWidths` 那一组（列宽只往上取整、
    // 钉住的列至少放得下标题）。从前那 0.4px 的取整误差就是「标题被省略号吃掉」的根子。
    expect(html).toMatch(/th\[role=columnheader\]::after \{[^}]*content: '⇅'/)
    expect(html).toContain("th[aria-sort=ascending]::after { content: '▲'; }")
    expect(html).toContain("th[aria-sort=descending]::after { content: '▼'; }")
  })

  it('静态面不出箭头：打印页共用这份 CSS，但纸上没有谁来写那个属性', () => {
    const paper = printHtml(one(), VALUES, {})
    expect(paper).toContain('th[aria-sort]::after')
    expect(paper).not.toContain('Tablesort')
  })
})

/** 表格的阅读选项（T6）在**产物**里是怎么接上的：三样都靠 runtime 挂（冻结偏移、表内搜索的
 *  筛行、列宽把手），而 runtime 只在可交互的那一面里——生成期的标记里一个把手都不该有。
 *
 *  这一组钉的是**接缝**，不是算法：算法在 `report-cell.spec.ts`（`visibleTableValues` /
 *  `applyFrozenOffsets`）与 `report-cell` 那几条标记断言里。这里只问「那一头写的东西，
 *  这一头读的是不是同一个名字」——两处各写一个字符串字面量的地方，改一处不改另一处
 *  在屏幕上什么都不显示（表格照常出、冻结与搜索静默失效）。 */
describe('表格的阅读选项（T6）：产物里那三样接上了没有', () => {
  const one = (table?: ReportComponent['table']): ReportDoc =>
    report([{ id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 8 }, data: { query: {} }, table }])
  const html = (table?: ReportComponent['table'], result = RESULT) => snapshotHtml(one(table), { t1: result }, RUNTIME)

  it('`data-frozen` 写的那一头与读的那一头是同一个名字', () => {
    // 写：`report-cell.tableHtml`；读：runtime 的 `refreeze`。改名只改一处 = 冻结列静默失效
    expect(html({ frozen: 1 })).toContain('data-frozen="1"')
    expect(html({ frozen: 1 })).toContain("getAttribute('data-frozen')")
  })

  it('表内搜索的框与那句「没有匹配的行」也走同一对选择器', () => {
    const out = html({ search: true })
    expect(out).toContain('data-tsearch')
    expect(out).toContain('data-tnone')
    expect(out).toContain("querySelector('[data-tsearch]')")
    expect(out).toContain("querySelector('[data-tnone]')")
  })

  it('**先筛行再分页**：分页只数命中的行（不然「第 2 页」是一屏空白，读者当成数据没了）', () => {
    expect(html()).toMatch(/var rows = all\.filter\(function \(tr\) \{ return tr\.__spHit !== false; \}\);/)
    // 没命中的行当场藏起来：它们不在窗口里，也不该被下面那个循环重新点亮
    expect(html()).toContain('if (tr.__spHit === false) tr.hidden = true;')
  })

  it('拖列宽：**先量再切固定布局**（顺序反了，一拖别的列全跳）', () => {
    const out = html()
    const at = out.indexOf('pointerdown')
    const block = out.slice(at, at + 900)
    // A2 起 `colgroupOf` 要连着表头格一起收：透视表的表头是两行，`cells` 的下标不再是列下标
    expect(block.indexOf('colgroupOf(table, heads)')).toBeGreaterThan(-1)
    expect(block.indexOf('colgroupOf(table, heads)')).toBeLessThan(block.indexOf("classList.add('tfixed')"))
    // 拖动中每一帧都重新量冻结偏移：列宽一变，前几列加起来就过时了（冻住的列会叠在一起）
    expect(block).toContain('refreeze(table)')
  })

  it('把手不进生成期的标记：它是 runtime 现加的（静态面没有鼠标可拖）', () => {
    expect(html()).not.toContain('class="grip"')
    const paper = printHtml(one({ search: true }), VALUES, {})
    expect(paper).not.toContain('data-tsearch')
    expect(paper).not.toContain('class="grip"')
  })

  /** **最后一列那只把手不压出表右缘**（用户 2026-10-13：「表格始终显示着横向滚动条」）。
   *
   *  把手是绝对定位在表头格右缘的，CSS 里 `right: -3px` 让**半宽压出去**——两边都好抓，这一条
   *  对中间那些列是对的。可**最后一列的右边没有下一列**：那 3px 落到表右缘之外，成了包着它的
   *  `.scroll` 那层 `overflow: auto` 的**可滚溢出**，卡片于是**恒挂一条横向滚动条**——表里全是
   *  短内容、卡片宽得能再放两列也照样在，而表宽恒等于卡片宽（`width: 100%`）时它**一格也滚不动**。
   *  真机量过：把最后一只的 `right` 就地改成 0 ⇒ 卡片那层 `scrollWidth - clientWidth` 从 **3 变 0**，
   *  恢复 `-3px` 又变回 3（截图里那条滚动条肉眼可见）。
   *
   *  **为什么是把函数抠出来真跑一遍，而不是断言源码里有没有那几个字**：这一处判的是「是不是最后
   *  一列」，而下标来自 `headCells` 那条**稠密但可能留空档**的数组（透视表两行表头、尾部跨列都会
   *  让末尾几格是空的）。写成 `j === heads.length - 1` 时源码里那串字一模一样，行为却会差一格。
   *  这里把 `headCells` 换成一只造得出来的假表头，逐个把手读它写没写 `right`。 */
  it('把手：**最后一列那只不压出表右缘**', () => {
    // **不用 `runtimeScriptOf`**：它那只标记 `function paintBox(` 落在的是**筛选那一段**
    // （`filterRuntimeJs`），没有筛选器的报表里那一整段根本不出现——拿它当定位符这一条会空转着绿。
    const src =
      [...html().matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .map((m) => m[1])
        .find((b) => b.includes('function bindGrips(')) ?? ''
    // 阳性对照：抠不到时下面整条会**空转着绿**（`fnSrcOf` 抠不到回空串，`bindGrips` 就是 undefined）
    expect(src, '运行时那一段没抠到').toContain('function bindGrips(')
    const fn = fnSrcOf(src, 'bindGrips')
    expect(fn, 'bindGrips 没抠到').not.toBe('')

    type Th = { kids: { style: Record<string, string> }[]; appendChild: (v: { style: Record<string, string> }) => void }
    const thsOf = (n: number): Th[] =>
      Array.from({ length: n }, () => ({
        kids: [] as { style: Record<string, string> }[],
        appendChild(v: { style: Record<string, string> }) {
          this.kids.push(v)
        },
      }))
    /** 只喂 `bindGrips` 真正读到的四样：`headCells`（表头格按列下标）、`document`（造把手）、
     *  `colgroupOf` / `refreeze`（都在 pointerdown 里，这一条不按下去）。 */
    const bind = (heads: (Th | null)[]) => {
      const impl = new Function(
        'headCells',
        'document',
        'colgroupOf',
        'refreeze',
        `${fn}\nreturn bindGrips;`,
      )(
        () => heads,
        { createElement: () => ({ className: '', style: {}, addEventListener() {} }) },
        () => [],
        () => {},
      ) as (t: object) => void
      impl({ tHead: {}, rows: [{}] })
    }

    // ① 平表三列：前两列照旧压出去（两边都好抓），只有最后一列就地收回来
    const flat = thsOf(3)
    bind(flat)
    expect(flat.map((t) => t.kids.length), '每一列都该挂上一只把手').toEqual([1, 1, 1])
    expect(flat[0].kids[0].style.right, '中间那些列不该被一起改掉：压出去是故意的').toBeUndefined()
    expect(flat[1].kids[0].style.right).toBeUndefined()
    expect(flat[2].kids[0].style.right, '最后一列压出去了：卡片那层就成了 3px 的可滚溢出').toBe('0px')

    // ② 尾部留空档：钉的是**最后一只真把手**，不是数组长度（跨列会让末尾几格是空的）
    const holed: (Th | null)[] = thsOf(2)
    holed.push(null)
    bind(holed)
    expect(holed[0]?.kids[0]?.style.right).toBeUndefined()
    expect(holed[1]?.kids[0]?.style.right, '末尾那格空着时，最后一只把手是第 1 列那只').toBe('0px')
  })

  it('列宽在纸上照样生效（colgroup 与 `tfixed` 是生成期标记，不是 runtime 加的）', () => {
    const paper = printHtml(one(), VALUES, {})
    expect(paper).not.toContain('<colgroup>')
    expect(printHtml(one({ columns: { 销售金额合计: { w: 140 } } }), VALUES, {})).toContain('<col style="width:140px">')
  })
})

/** 列显隐（T6）**在各面上是同一层做的**：`report-cell.visibleTableValues` 把隐藏列从 `values`
 *  里摘掉、并同步重排 `totals` / `subtotals`，各绘制面各自调它一次（正文与打印页那一份走
 *  `tableHtml`，PNG 走 `renderReportImage`）。
 *
 *  **为什么不能各面各摘**：`tableRenderRows` / `tableMetrics` / `tableStyles` 三处都按**列下标**
 *  对齐 `columns`，而 `totals` / `subtotals[].values` 是按**度量顺序**存的——某一面自己 `filter`
 *  一下，那边就整体错位一格。屏幕上那是「色阶串了一列」「小计印到隔壁」，不是报错。
 *
 *  所以这一组钉两件事：**看得见的那几面里都找不到那一列**，以及**各面都是在同一层摘的**
 *  （源码哨兵：`visibleTableValues` 必须在 `tableRenderRows` 之前，而 `tableRenderRows`
 *  拿到的必须是它的返回值）。
 *
 *  **2026-09-29 第 5 期 A 块：这里原先还有 PPTX 那一面。** 报表 PPTX 出口退役
 *  （`docs/DECK-PPTX-PLAN.md` §3 A 块）之后，跟着删掉的是这一组里**判据最硬的三条**：
 *  「阳性对照：不藏时那一列在」「表头只剩可见列，被藏那列的名字一个字节都不在计划里」
 *  「列宽分配按可见列重算（剩一列就把整宽拿走）」。这三条钉的都是**真行为**，不是双面哨兵里的
 *  副本——PPTX 那一面是唯一能在这层把「计划里到底有没有那一列」整个序列化出来看的，正文与
 *  打印页只能断几个子串。施工单 §2「已知损失」记着这一笔。
 *  留下的是 PNG 那一面的源码次序哨兵（它要 canvas，本来也只能从源码钉）。 */
describe('列显隐：看得见的那几面里都没有那一列，且是在同一层摘的（T6）', () => {
  /** 两列：一个维度 + 一个指标。藏掉维度那一列，剩下的表就该只剩指标这一列。 */
  const TWO: DatasetQueryResult = {
    ok: true,
    columns: [
      { name: '区域', role: 'dimension' },
      { name: '销售金额合计', role: 'measure' },
    ],
    rows: [['华东', 600], ['华南', 900]],
    rowCount: 2,
  }
  const doc = (hidden: boolean): ReportDoc =>
    report([{
      id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 8 }, data: { query: {} },
      table: hidden ? { columns: { 区域: { hidden: true } } } : undefined,
    }])
  const values = (): SnapshotValues => ({ t1: TWO })

  it('正文与打印页：那一列的名字与取值都不在（打印页是与正文并列的第二份绘制）', () => {
    for (const [name, html] of [
      ['正文', reportBodyHtml(doc(true), values(), {})],
      ['打印页', printHtml(doc(true), values(), {})],
    ] as const) {
      expect(html, name).toContain('销售金额合计')
      expect(html, `${name}里还有被藏起来的那一列`).not.toContain('区域')
      expect(html, `${name}里还有被藏起来的那一列的取值`).not.toContain('华东')
    }
    // 对照：不藏时两面都写着它——证明这份 fixture 本来带得动那一列
    expect(reportBodyHtml(doc(false), values(), {})).toContain('华东')
    expect(printHtml(doc(false), values(), {})).toContain('华东')
  })

  it('PNG 那一面是在同一层摘的：`visibleTableValues` 的结果喂给 `tableRenderRows`', () => {
    // PNG 那一面要 canvas（jsdom 画不出来），所以它的接缝只能从源码上钉——与上面「下钻只到哪几页」
    // 那一条同一个办法。判据是**次序**：先摘列，再排行/量宽。谁哪天把摘列挪到 `tableRenderRows`
    // 之后（或干脆漏掉），色阶与小计就会按错的列对位，而屏幕上只是颜色串了一列。
    // （2026-09-29 第 5 期 A 块：从前这里是 `[['report-image', imageRaw], ['report-pptx', pptxRaw]]`
    //  转一圈，PPTX 那一面退役后只剩一项，摊平。）
    const name = 'report-image'
    // 这一行**不写死整串 import**：那份名单本身会随功能长（T9 起多了 `sparkPoints` 这些），
    // 写死整串的话每次都是这条先红、而不是真出了事。钉的是**这两个名字确实来自
    // report-cell**（同一份实现），加上下面那两条次序判据。
    const line = imageRaw.split('\n').find((l) => l.includes("from './report-cell'") && l.includes('tableRenderRows')) ?? ''
    expect(line, `${name} 没有从 report-cell 拿 visibleTableValues`).toContain('visibleTableValues')
    const visible = imageRaw.indexOf('visibleTableValues(comp, result)')
    expect(visible, `${name} 没有调 visibleTableValues`).toBeGreaterThan(-1)
    // A2 起这一层是**折两次**（先摘列、再透视），两次都得在 `tableRenderRows` 之前：
    // 透视会按列轴重排列，排在它后面的量宽/色阶就按错的列对位了
    // 那第三参（合计那一句文案）也是承重的：少了它最右那一组**不长**——而其余几面都长，
    // 症状是「长图里少一列合计」，屏幕上一点异常都看不出来
    expect(imageRaw, `${name} 摘列与透视不在同一层`).toContain('pivotValues(comp, visibleTableValues(comp, result), totalsLabel)')
    expect(visible, `${name} 先排行后摘列`).toBeLessThan(imageRaw.indexOf('tableRenderRows(values, comp'))
  })

  it('迷你趋势那条线的坐标只在一处算（`report-cell.sparkPoints`）：PNG 那一面去那儿拿', () => {
    // 与上一条同一个办法（PNG 那一面要 canvas）。T9 那条线有三个渲染面，其中两个真画线：
    // SVG 快照、PNG 画布（PPTX 那个 freeform 面 2026-09-29 随报表 PPTX 出口退役）。
    // **共用的是 `sparkPoints` 那一份归一化点**——「按值域摊到 0..1」这件事只许有一处实现
    // （含平序列落中线、8% 留白、`null` 断点），各面只做「乘自己那个盒子」。谁哪天在自己那一面
    // 写一份私有的摊法，两面的斜率与留白就不一致，而那种错在屏幕上几乎看不出来（一条看着挺像的小折线）。
    const line = imageRaw.split('\n').find((l) => l.includes("from './report-cell'") && l.includes('sparkPoints')) ?? ''
    expect(line, 'report-image 没有从 report-cell 拿 sparkPoints').toContain('sparkPoints')
    expect(imageRaw, 'report-image 没有调 sparkPoints(result.spark.values)').toContain('sparkPoints(result.spark.values)')
    // 一道轻闸：值域那两下（min/max）不该出现在这一面里（那正是 report-cell 那一份的活）
    expect(imageRaw, 'report-image 自己摊了一遍值域').not.toMatch(/Math\.(min|max)\([^)]*spark/i)
  })
})

/** 表尾合计行：`component.totals` 那条开关落到渲染面的样子。
 *
 *  这一份钉的是**「什么时候有合计」只有一处判据**：组件上的开关 + 结果里有没有 `totals`
 *  （数据侧那两条取数路径各自按同一条规则决定发不发第二条查询）。四个面（画布/快照/PNG/PDF）
 *  里，HTML 这两面走的就是这里断言的这一份 HTML。
 *  （PPTX 那一面 2026-09-29 随报表 PPTX 出口退役，五个面变四个。） */
describe('表尾合计行', () => {
  const LABELS = {
    title: '筛选',
    all: '全部',
    blank: '（空）',
    dateStart: '开始日期',
    dateEnd: '结束日期', today: '今天',
    clear: '清空',
    selected: '已选 {n} 项',
    locale: 'zh-CN',
    weekStart: 1,
    noMatch: '无匹配数据',
    totals: '合计',
    subtotal: '{name} 小计',
    compare: { cur: '本期', base: '对照', diff: '差额', pct: '差额率', rate: '达成率', share: '占比' },
    search: '搜索…',
    searchNone: '没有匹配的行',
    frozen: '此源不随筛选变化',
    frozenParams: '此卡不随筛选变化',
    frozenParamsNote: '作者把这张卡设成了不跟随筛选条件',
    detail: '明细（导出时冻结）',
    detailNote: '明细表的原始行是导出时取的，不随筛选栏变化',
    disabled: '此浏览器不支持筛选',
    drill: { back: '上一层', clear: '清除', home: '首页', noData: '未包含下钻数据', slow: '下钻较慢', close: '关闭' },
  }
  const table = (extra: Partial<ReportComponent> = {}): ReportDoc =>
    report([{ id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 8 }, data: { query: {} }, ...extra }])
  /** 合计那一趟的结果：无维度查询只回一行，值按度量顺序（与 `result.columns` 的度量列一一对应） */
  const SUMMED: SnapshotValues = { t1: { ...RESULT, totals: [1500] } }
  /** 只看**正文**：整份产物里内联着 `tableHtml` 的源码，而它的函数体里就写着 `<tfoot>` 与
   *  `class="totals-row"` 这些字面量——拿整份产物断言「有没有合计行」正反两边都会误判。
   *  （CSS 那一条反过来，它就在整份产物里，所以那一条用 `snapshotHtml`。） */
  const body = (doc = table({ totals: true }), values = SUMMED) =>
    reportBodyHtml(doc, values, { totalsLabel: '合计' })

  it('开了合计就出 `<tfoot>`：首格是那句文案、度量格按同一套格式化函数显示', () => {
    const out = body()
    expect(out).toContain('<tfoot><tr class="totals-row">')
    // 维度格空着、度量格 1,500（不是 1500：与明细同一个 numberText，两处口径必须一样）
    expect(out).toContain('<td class="l">合计</td><td class="r">1,500</td>')
    // 住在 `</tbody>` 之后：分页只 hide tbody 的行、排序只遍历 tbody，所以合计**每页都在、
    // 永远在最后、排不掉**——这条顺序断言就是那三件事的机制根据
    expect(out.indexOf('</tbody>')).toBeLessThan(out.indexOf('<tfoot>'))
  })

  it('结果里带着 totals 但组件没开开关 → 一个字都不画（开关是唯一判据）', () => {
    // 导出的 `data.values` 是能手工改的：光看数据会在一个没开合计的组件上凭空多出一行合计
    expect(body(table(), SUMMED)).not.toContain('<tfoot>')
    expect(body(table({ totals: false }), SUMMED)).not.toContain('<tfoot>')
  })

  it('一行数据都没有时不画合计：那句「无匹配数据」底下压一行 0/空，读起来像是它俩属于同一张空表', () => {
    expect(body(table({ totals: true }), { t1: { ...RESULT, rows: [], rowCount: 0, totals: [0] } })).not.toContain('<tfoot>')
  })

  it('没有维度列的表不画：整张表本来就只有一行，表尾是重影', () => {
    const onlyMeasures: CellValues = { ok: true, columns: [{ name: '销售金额合计', role: 'measure' }], rows: [[600]], rowCount: 1, totals: [600] }
    expect(body(table({ totals: true }), { t1: onlyMeasures })).not.toContain('<tfoot>')
  })

  it('文案由调用方注进来（i18n），没注时兜底「合计」', () => {
    // 产物不发 i18n，所以那句话只能生成时注进去：拿英文标签跑一遍，出来的就该是英文
    // （断言带尖括号：内联的运行时源码里可能出现「合计」这个字面量，`>合计<` 只可能来自正文）
    const en = snapshotHtml(table({ totals: true }), SUMMED, RUNTIME, { filters: { ...LABELS, totals: 'Total' } })
    expect(en).toContain('>Total</td>')
    expect(en).not.toContain('>合计<')
    // 没注（直接调 `reportBodyHtml` 的老调用点）时用兜底常量，别留一个空格子
    expect(reportBodyHtml(table({ totals: true }), SUMMED).length).toBeGreaterThan(0)
    expect(reportBodyHtml(table({ totals: true }), SUMMED)).toContain('>合计</td>')
  })

  it('打印页（PDF）吃同一份 body：纸上也有合计行', () => {
    const paper = printHtml(table({ totals: true }), SUMMED, { totals: '合计' })
    expect(paper).toContain('<tfoot><tr class="totals-row">')
    expect(paper).toContain('>合计</td>')
  })

  it('表尾那一条 CSS：整行加粗 + 2px 上边线 + 用卡片底色（不写死白）', () => {
    const out = snapshotHtml(table({ totals: true }), SUMMED, RUNTIME)
    expect(out).toContain('tfoot td {')
    expect(out).toMatch(/tfoot td \{[^}]*font-weight: 600/)
    // 2px 而不是 1px：它紧挨着每行底下那根 1px 的分隔线，同粗就分不出是「另一行」还是这一行的下边线
    expect(out).toMatch(/tfoot td \{[^}]*border-top: 2px solid/)
    // 底色走主题变量：写死白色的话，暗色主题下这一行会变成一条白带
    expect(out).toMatch(/tfoot td \{[^}]*background: var\(--card-bg\)/)
  })
})

describe('分组小计行', () => {
  // 与上面那组（合计）同一个结构，也同一个理由：整份产物里内联着 `tableHtml` 的源码，
  // 它的函数体里就写着 `class="subtotal-row"`——拿整份产物断言正反两边都会误判。
  // 所以正文那几条一律走 `reportBodyHtml`（纯标记、不带脚本）。
  const LABELS = {
    title: '筛选',
    all: '全部',
    blank: '（空）',
    dateStart: '开始日期',
    dateEnd: '结束日期', today: '今天',
    clear: '清空',
    selected: '已选 {n} 项',
    locale: 'zh-CN',
    weekStart: 1,
    noMatch: '无匹配数据',
    totals: '合计',
    subtotal: '{name} 小计',
    compare: { cur: '本期', base: '对照', diff: '差额', pct: '差额率', rate: '达成率', share: '占比' },
    search: '搜索…',
    searchNone: '没有匹配的行',
    frozen: '此源不随筛选变化',
    frozenParams: '此卡不随筛选变化',
    frozenParamsNote: '作者把这张卡设成了不跟随筛选条件',
    detail: '明细（导出时冻结）',
    detailNote: '明细表的原始行是导出时取的，不随筛选栏变化',
    disabled: '此浏览器不支持筛选',
    drill: { back: '上一层', clear: '清除', home: '首页', noData: '未包含下钻数据', slow: '下钻较慢', close: '关闭' },
  }
  const table = (extra: Partial<ReportComponent> = {}): ReportDoc =>
    report([{ id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 8 }, data: { query: {} }, ...extra }])

  /** 两个维度才分得出组（只有 1 个维度的表，每一组就是它自己那一行）。 */
  const SUB: DatasetQueryResult = {
    ok: true,
    columns: [
      { name: '地区', role: 'dimension' },
      { name: '品类', role: 'dimension' },
      { name: '销售额', role: 'measure' },
    ],
    rows: [
      ['华东', '甲', 10],
      ['华东', '乙', 20],
      ['华南', '甲', 30],
    ],
    rowCount: 3,
  }
  /** 小计那条额外查询的结果。**故意倒着给**（华南在前）：组序取的是明细行首次出现的顺序，
   *  按位置对、或照这个数组的顺序输出，都同样能绿——倒着给才咬得住「按第一个维度的值对组」。 */
  const SUBS: SnapshotValues = {
    t1: { ...SUB, subtotals: [{ key: '华南', values: [30] }, { key: '华东', values: [30] }] },
  }
  const body = (doc = table({ subtotals: true }), values = SUBS) =>
    reportBodyHtml(doc, values, { subtotalLabel: '{name} 小计' })

  it('每组末尾多一行：首格是替换后的文案，其余维度格空着、度量格是那条查询回来的数', () => {
    const out = body()
    expect(out).toContain('<tr class="subtotal-row"><td class="l">华东 小计</td><td class="l"></td><td class="r">30</td></tr>')
    expect(out).toContain('<tr class="subtotal-row"><td class="l">华南 小计</td><td class="l"></td><td class="r">30</td></tr>')
    // 组序按明细行首次出现的顺序（华东先出现），不是小计数组自己的顺序——先当场确认这份
    // fixture 的数组真是倒着的，否则上面那条顺序断言在「照数组输出」的实现上也照样绿
    expect((SUBS.t1 as CellValues).subtotals?.map((s) => s.key)).toEqual(['华南', '华东'])
    expect(out.indexOf('华东 小计')).toBeLessThan(out.indexOf('华南 小计'))
    // 小计紧跟各组的组尾：华东那组整个排在华南第一条明细**之前**
    expect(out.indexOf('华东 小计')).toBeLessThan(out.indexOf('>华南<'))
  })

  it('小计那格读的是 `values.subtotals`，不是把组里的行加起来', () => {
    // 口径是**按组重算**（avg/比率加起来是错的），而渲染面看不见这件事——它只负责印。
    // 这条拿一份「加起来 ≠ 小计」的数据把这条线钉住：行求和那条路会印出 0.6
    const avg: SnapshotValues = {
      t1: {
        ok: true,
        columns: [
          { name: '地区', role: 'dimension' },
          { name: '品类', role: 'dimension' },
          { name: '均价', role: 'measure' },
        ],
        rows: [['华东', '甲', 0.2], ['华东', '乙', 0.4]],
        rowCount: 2,
        subtotals: [{ key: '华东', values: [0.3] }],
      },
    }
    const out = body(table({ subtotals: true }), avg)
    expect(out).toContain('<td class="r">0.3</td>')
    expect(out).not.toContain('>0.6<')
  })

  it('文案由调用方注进来（i18n），没注时兜底中文', () => {
    // 「华东 小计」是**模板**：语序随语言变（英文那句是「subtotal: East」），所以注进来的是
    // 带 `{name}` 的模板而不是拼好的句子
    const en = snapshotHtml(table({ subtotals: true }), SUBS, RUNTIME, { filters: { ...LABELS, subtotal: 'subtotal: {name}' } })
    expect(en).toContain('>subtotal: 华东</td>')
    expect(en).not.toContain('>华东 小计<')
    // 没注（老调用点直接调 `reportBodyHtml`）时落到兜底模板，别印一个空首格
    expect(reportBodyHtml(table({ subtotals: true }), SUBS)).toContain('>华东 小计</td>')
  })

  it('汇总模式：正文里的表格没有 `data-sortable`（小计行会被当数据一起排，组被打散）', () => {
    // 反面那条是给这条当牙的：同一份数据只差这个开关，该有的排序标记就得在
    expect(body(table())).toContain('data-sortable')
    expect(body()).not.toContain('data-sortable')
    // （分页条那条同源的抑制在 `report-cell.spec.ts` 里，要 50 行以上才走得到，这里不重复造数据）
  })

  it('只有 1 个维度时不画：那种表的每一组就是一行本身，小计是重影', () => {
    const one: SnapshotValues = { t1: { ...RESULT, subtotals: [{ key: '华东', values: [600] }] } }
    expect(body(table({ subtotals: true }), one)).not.toContain('subtotal-row')
  })

  it('没开开关就不画（结果里带着小计数据也不画：开关是唯一判据）', () => {
    // 导出的 `data.values` 能手工改：光看数据会在没开小计的组件上凭空多出一批行
    expect(body(table(), SUBS)).not.toContain('subtotal-row')
    expect(body(table({ subtotals: false }), SUBS)).not.toContain('subtotal-row')
  })

  it('打印页（PDF）吃同一份 body：纸上也有小计行', () => {
    const paper = printHtml(table({ subtotals: true }), SUBS, { subtotal: '{name} 小计' })
    expect(paper).toContain('<tr class="subtotal-row">')
    expect(paper).toContain('>华东 小计</td>')
  })
})

describe('增量更新入口（预览靠它换内容而不换 iframe）', () => {
  const html = snapshotHtml(twoPages(), VALUES, RUNTIME)

  it('正文挂 id，供 __reportUpdate 整段换掉', () => {
    expect(html).toContain('id="report-inner"')
  })

  it('换的是 #report-inner，状态那层壳在它外面（推几次都不会把页签/形态抹掉）', () => {
    expect(html).toContain('<div id="report-app" x-data=')
    // 只换 inner：report-app 是稳定的父节点，x-data / x-init 挂在它身上，从没被换过
    expect(html).toContain("document.getElementById('report-inner')")
    expect(html).not.toContain("getElementById('report-app')")
  })

  it('暴露 __reportUpdate 与 postMessage 桥', () => {
    expect(html).toContain('window.__reportUpdate = function')
    expect(html).toContain("'sp:report-update'")
    expect(html).toContain("'sp:report-ready'")
    // 换完 DOM 要补一次 Alpine 扫描（新节点不是初始化时扫过的那批）
    expect(html).toContain('Alpine.initTree')
  })

  it('图与表在换完 DOM 后重建：老实例 dispose 掉再按新 option 画', () => {
    expect(html).toContain('dispose()')
    expect(html).toContain('initTables();')
  })

  it('图与图不联动：不把实例串进同一个 echarts group', () => {
    // `connect` 会把 tooltip 按下标同步到所有图——同一页的图维度各不相同，串出来的是错值
    expect(html).not.toContain('echarts.connect')
    expect(html).not.toContain('next.group =')
  })

  it('隐藏容器不初始化（切回那一页才画）', () => {
    expect(html).toContain('!el.offsetWidth')
  })

  /** 「分页/瀑布」与「停在哪一页」都归产物自己的工具条管：`view` / `tab` 只进**首帧**的 srcdoc，
   *  推送的正文里没有它们，所以宿主推几次正文都不会把用户选的那一档、那一页顶掉。
   *  正文层因此只剩 `interactive` 一个开关——它也兼着「页名怎么出」这件事（见下）。 */
  it('形态与当前页只由首帧给定，推送的正文不带状态', () => {
    const flow = snapshotHtml(twoPages(), VALUES, RUNTIME, { view: 'flow', tab: 'p2' })
    expect(flow).toContain(`<div id="report-app" x-data="{ tab: 'p2', flow: true, go(id) {`)

    // 宿主推的就是这一段：工具条与页签照发（页增删改名后必须跟着换），但状态那层壳不在里面
    const pushed = reportBodyHtml(twoPages(), VALUES, {})
    expect(pushed).toContain('class="tabs"')
    expect(pushed).toContain('class="seg"')
    expect(pushed).toContain('id="report-inner"')
    expect(pushed).not.toContain('x-data="')
    expect(pushed).not.toContain('<h2>')
    // 页名也不是渲染时定死的：它跟着 Alpine 的 flow 走，推几次正文都不会把瀑布态顶掉。
    // flow 住在外面那层壳里，所以推送里**不带**它（`pushed` 里那句 `x-data` 是找不到的）
    expect(pushed).toContain('class="ptitle" x-show="flow" x-cloak')

    // 打印那条路（interactive=false）反过来：没有 Alpine，页名必须**无条件**出，否则纸上一片空白
    const paper = reportBodyHtml(twoPages(), VALUES, { interactive: false })
    expect(paper).not.toMatch(/<[a-z][^>]*\sx-(show|cloak|data|init|on)[=:]/)
    expect(paper).toContain('<div class="ptitle">经营概览</div>')
  })
})

/** 内嵌了 cube 的那一份产物：筛选栏 + 归并那段 runtime。
 *
 *  这里钉的是「**控件与它的数据源同生共死**」——没有 cube 就没有栏，也没有那两段 runtime；
 *  有 cube 时选项来自字典（一次算、两处用）。真正拨一下数字对不对是浏览器里的事
 *  （report-cell.spec.ts 对的是渲染器，report-dataset.spec.ts 对的是归并）。 */
describe('内嵌 cube 的产物', () => {
  const CUBE_HEADER = CUBE_SAMPLE.header as unknown as CubeHeader
  /** `sourceId` 取 `report()` 那份文档的 `dataSources[0].id`：卡片上没写 `source` 时就是它 */
  const CUBE = { sourceId: '数据', data: CUBE_SAMPLE.data, header: CUBE_HEADER }
  const LABELS = {
    title: '筛选',
    all: '全部',
    blank: '（空）',
    dateStart: '开始日期',
    dateEnd: '结束日期', today: '今天',
    clear: '清空',
    selected: '已选 {n} 项',
    locale: 'zh-CN',
    weekStart: 1,
    noMatch: '无匹配数据',
    totals: '合计',
    subtotal: '{name} 小计',
    compare: { cur: '本期', base: '对照', diff: '差额', pct: '差额率', rate: '达成率', share: '占比' },
    search: '搜索…',
    searchNone: '没有匹配的行',
    frozen: '此源不随筛选变化',
    frozenParams: '此卡不随筛选变化',
    frozenParamsNote: '作者把这张卡设成了不跟随筛选条件',
    detail: '明细（导出时冻结）',
    detailNote: '明细表的原始行是导出时取的，不随筛选栏变化',
    disabled: '此浏览器不支持筛选',
    drill: { back: '上一层', clear: '清除', home: '首页', noData: '未包含下钻数据', slow: '下钻较慢', close: '关闭' },
  }

  /** 基准文档：一条报表级 `filters` + **一个筛选器格子**（`fx`，页顶 12×2），表格被它压在下面。
   *
   *  **格子是 2026-09-27 起唯一的形状**：那条栏从前还长在正文上方（「回落栏」），撤掉之后
   *  有 `filters` 却没有格子的文档里那些筛选器**哪儿都不出现**（sidecar 的 `FILTER_NO_CELL`
   *  拒的正是它，存量报表由读入时的迁移补格子——见 `report-migrate.spec.ts`）。所以要验
   *  「没有回落栏」那条判据，得自己造一份没格子的（`hostless()`）。 */
  const filtered = (): ReportDoc => {
    const doc = report([
      { id: 'c_1', type: 'table', layout: { x: 0, y: 2, w: 12, h: 4 }, data: { query: {} } },
      { id: 'fx', type: 'filter', layout: { x: 0, y: 0, w: 12, h: 2 } },
    ])
    doc.filters = [
      { id: 'f_1', label: '区域', field: '区域', control: 'select', default: '华东' },
      { id: 'f_2', label: '月份', field: '订单日期月', control: 'multi' },
    ]
    return doc
  }

  /** **没有格子的存量形状**：有 `filters`、整份文档一个 `type:'filter'` 都没有。撤掉回落栏之前
   *  它靠正文上方那条栏顶替，现在是「筛选器根本没有宿主」——产物这一面该做的是**什么都不出**
   *  （不是回落到哪儿去），那几条筛选器等读入迁移补上格子后才画得出来。 */
  const hostless = (): ReportDoc => {
    const doc = filtered()
    doc.pages[0].components = doc.pages[0].components.filter((c) => c.type !== 'filter')
    return doc
  }

  /** 文档里那个筛选器格子（按 `type` 找，别按下标——夹具里它排第几个是实现细节）。 */
  const fxIn = (doc: ReportDoc): ReportComponent => doc.pages[0].components.find((c) => c.type === 'filter')!

  const withCube = snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS })
  const celled = withCube

  /** 从产物里读出某条筛选器的选项表（`data-opts` 那对数组，属性值是转义过的 JSON）。 */
  function optsOf(html: string, fid: string): [string, string][] {
    const attr = new RegExp(`data-filter="${fid}"[^>]*data-opts="([^"]*)"`).exec(html)?.[1] ?? ''
    return JSON.parse(attr.replace(/&quot;/g, '"').replace(/&amp;/g, '&')) as [string, string][]
  }

  /** 抠出 runtime 里「把 selection 拨回控件上 / 铺浮层」那一段，对着桩 DOM 跑。
   *
   *  产物里那一段要等浏览器把 cube 解出来才会执行，单测够不着它跑起来的样子——所以只能抠源码。
   *  切点是**函数名**：`escAttr` 起、`redraw` 止（后者要一大串 cube/渲染上下文，本组不验它，
   *  就地换成空函数）。这中间正好是「值 → 控件」与两只浮层构造器，全部不碰 cube。 */
  function makeBarRuntime(source = withCube) {
    // 要**三段**拼起来：浮层那套（popEl / closePop / placePop / openFor）与 `escAttr` 搬去了
    // 「主题运行时」（无条件内联，那颗按钮因此不再看 cube 的脸色），而它排在筛选那段之前；
    // 文本块那几句（`esc` / `renderTextVars` / `textInnerHtml` 与两个常量）是**无条件内联**的，
    // 但它们落在筛选段最顶上、数据声明之后——`paintText` 的接线要验，就得把这三段都带上。
    // 段与段之间隔着 `var selection = …` / `var CUBES = …` / `var TVARS = …` 那些**数据**声明
    // ——整片切下来的话，它们会把调用方传进来的桩当场覆盖掉（`var` 重声明，静默的）：
    // `selection` 与 `TVARS` 因此**当参数传进来**（见下面 `new Function` 的形参表）。
    const themeFrom = source.indexOf('var THEME_KEY')
    const themeTo = source.indexOf('/* ---- 筛选')
    const helpersFrom = source.indexOf('var cubes = {};')
    const helpersTo = source.indexOf('function sourceOf')
    const from = source.indexOf('function pad2')
    const to = source.indexOf('function redraw()')
    expect(themeFrom).toBeGreaterThan(-1)
    expect(themeTo).toBeGreaterThan(themeFrom)
    expect(helpersFrom).toBeGreaterThan(themeTo)
    expect(helpersTo).toBeGreaterThan(helpersFrom)
    expect(from).toBeGreaterThan(helpersTo)
    expect(to).toBeGreaterThan(from)
    const impl = new Function(
      'document', 'selection', 'L', 'window', 'TVARS',
      `var ALL = L.all, WEEK_START = 1;
       function redraw() {}
       ${source.slice(themeFrom, themeTo)}
       ${source.slice(helpersFrom, helpersTo)}
       ${source.slice(from, to)}
       return { syncBar: syncBar, optionsInto: optionsInto, calendarInto: calendarInto, popEl: popEl, closePop: closePop, openFor: openFor,
                paramsOf: paramsOf, layerOf: layerOf, contextOf: contextOf, textVarsAt: textVarsAt, paintText: paintText,
                setPath: function (p) { PATH = p; }, setView: function (id, v, sid) { VIEWS[id] = v; SIDS[id] = sid; } };`,
    ) as (doc: unknown, sel: Record<string, unknown>, labels: unknown, win?: unknown, tvars?: unknown) => {
      syncBar(): void
      optionsInto(root: unknown, ctl: unknown): void
      calendarInto(root: unknown, ctl: unknown, idx: number): void
      popEl(): { parentNode: unknown }
      closePop(): void
      openFor(ctl: unknown, build: (p: unknown, ctl: unknown) => void): void
      /** 这张卡吃哪三样下钻参数（缺省全吃，§5.4） */
      paramsOf(comp: unknown): { click: boolean; filters: boolean; path: boolean }
      /** 一台卡片这一帧的全部入参——**画布与容器两个落点唯一的算法**（§5.4） */
      contextOf(
        comp: { id: string; drillParams?: Record<string, boolean> },
        sid: string,
        frozen: number,
      ): { pm: { click: boolean; filters: boolean; path: boolean }; drill?: { depth: number; steps: unknown[] }; sel: Record<string, unknown> }
      layerOf(comp: unknown): { j: number } | null
      /** 文本块**这一帧**的插值上下文（§5.3） */
      textVarsAt(comp: { id: string; drillParams?: Record<string, boolean> }, pageId: string, sid: string): Record<string, string>
      /** 文本块这一格的正文（§5.3）。`textStyle` 只用到 `rich` 那一位（§22.6）——
       *  运行时重画要跟生成期**同一句实现**，判据不传对的表现是「设计器里是粗的、产物里两个星号」 */
      paintText(
        comp: { id: string; text?: string; textStyle?: { rich?: boolean } },
        pageId: string,
        sid: string,
        slot: string,
      ): void
      /** 路径**按源**存（§3.1）：摆一条进去，就是「读者已经钻到这儿了」 */
      setPath(p: Record<string, { dimension: string; value: unknown }[]>): void
      /** 一台卡片的视图与它那份源（`layerOf` / `contextOf` 都按组件 id 查这两张表） */
      setView(id: string, v: unknown, sid: string): void
    }
    // 桩 document 补一个 no-op 的 `addEventListener`：主题那段（无条件内联）末尾要挂 document 级
    // 委托——点那颗主题下拉。补在**这一处**，九处调用就不用各自改桩。
    return ((doc, sel, labels, win, tvars) =>
      impl({ addEventListener() {}, ...(doc as object) }, sel, labels, win, tvars ?? {})) as typeof impl
  }

  /** 一颗日期宿主：`data-filter` / `data-kind` 在外层 span 上，里层是那几颗 `.fbar-dbox`。
   *  `syncBar` 往按钮上写两样东西——显示文字与 `data-empty`（空 = 显示「全部」且走灰字）。 */
  function dateHost(kind: 'date' | 'dateRange') {
    const boxes = (kind === 'dateRange' ? ['start', 'end'] : [null]).map((bound) => ({
      bound,
      text: '',
      empty: '',
    }))
    const wrap = (b: (typeof boxes)[number]) => ({
      getAttribute: () => b.bound,
      querySelector: () => ({ set textContent(v: string) { b.text = v } }),
      setAttribute: (k: string, v: string) => {
        if (k === 'data-empty') b.empty = v
      },
    })
    return {
      boxes,
      getAttribute: (k: string) => (k === 'data-filter' ? 'f_x' : k === 'data-kind' ? kind : null),
      querySelectorAll: (sel: string) => (sel === '.fbar-dbox' ? boxes.map(wrap) : []),
      querySelector: () => null,
      closest: () => null,
    }
  }

  it('不给 cube 时既不出筛选栏、也不内联归并与渲染那两段 runtime', () => {
    const plain = snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME)
    expect(plain).not.toContain('class="fbar"')
    expect(plain).not.toContain('__spCube')
    expect(plain).not.toContain('__spCell')
    // 文档里那两条筛选器本身照旧进快照——读者看不到控件，但定义仍原样带在 JSON 里
    expect(plain).toContain('"f_1"')
  })

  it('给了 cube 才出栏，且每个筛选器一个控件', () => {
    expect(withCube).toContain('class="fbar"')
    expect(withCube).toContain('data-filter="f_1"')
    expect(withCube).toContain('data-filter="f_2"')
  })

  it('一行高的筛选器格子挂 `tight`：那一档要收窄内边距才装得下一排控件', () => {
    // 48px 的格子扣掉常态那圈 10px 内边距只剩 26px，比一排控件（27px）还少 1——连装上都要靠挤，
    // 垂直对齐更是没有余量可分配。所以这一档挂 `tight` 换 4px 内边距（见 TIGHT_FILTER_PAD）。
    const one = filtered()
    fxIn(one).layout = { ...fxIn(one).layout, h: 1 }
    const out = snapshotHtml(one, { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS })
    expect(out).toContain('class="cell fcell a-left v-middle tight"')
    expect(out).toContain('.cell.fcell.tight {')
    // 两行及以上照旧不带
    expect(celled).toContain('class="cell fcell a-left v-middle" data-cell="fx"')
    expect(celled).not.toContain('cell fcell a-left v-middle tight')
  })

  it('摆了位置的筛选器格子带上对应的 a-* / v-* 类（缺省则是 a-left / v-middle）', () => {
    const doc = filtered()
    fxIn(doc).filterStyle = { align: 'right', valign: 'bottom' }
    const out = snapshotHtml(doc, { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS })
    expect(out).toContain('class="cell fcell a-right v-bottom" data-cell="fx"')
    // 对应的 CSS 也在（三条一组，缺一条就是「界面能选、产物不跟」）
    for (const sel of ['.cell.fcell.a-left > .fbar', '.cell.fcell.a-center > .fbar', '.cell.fcell.a-right > .fbar',
                       '.cell.fcell.v-top > .fbar', '.cell.fcell.v-middle > .fbar', '.cell.fcell.v-bottom > .fbar']) {
      expect(out).toContain(sel)
    }
  })

  it('筛选器组件：栏长在它自己那一格里，栏只有这一处（不再有第二个宿主）', () => {
    // 格子就是一只普通的 `.cell`（位置照样由 `layout` 算），只多一个 `fcell` 告诉样式层
    // 「里面装的已经是自带外壳的栏了，外面这层别再来一圈」（见 `baseCss` 那条），
    // 外加 `a-*` / `v-*` 两个摆放类。**没写过 `filterStyle` 的报表命中的是 `a-left` / `v-middle`**
    // ——`v-middle` 就是加这个字段之前那条写死的 `align-content: center`，所以存量产物逐字不变。
    // 尾巴上那截 `--sp-o:0` 是 §22.8 那条窄屏阅读序：这份 fixture 里格子**声明在表后面、摆在表
    // 上面**（`c_1` 在 `y=2`、`fx` 在 `y=0`），DOM 序读出来是倒的，于是生成期补了个名次。
    expect(celled).toContain(
      'class="cell fcell a-left v-middle" data-cell="fx" style="grid-column:1/span 12;grid-row:1/span 2;--sp-o:0"',
    )
    // 栏与它的控件都落在**那个格子之后**——即栅格里，不是正文上方
    const box = celled.indexOf('class="cell fcell"')
    expect(box).toBeLessThan(celled.indexOf('class="fbar"'))
    expect(box).toBeLessThan(celled.indexOf('data-filter="f_1"'))
    // 格子之前（页签/工具条那一段，以及正文第一页之前）不许再有一条栏：两处控件绑同一份选择
    // = 拨一处另一处不动。**这一条就是撤掉「回落栏」的那条判据**。
    expect(celled.slice(0, celled.indexOf('<section class="page"'))).not.toContain('class="fbar"')
  })

  it('主题那颗下拉：有数据（＝浮层那套机器在）才出，按钮上印着当前这套', () => {
    // 它复用筛选器那只浮层与选项行，而浮层（popEl / openFor / placePop）长在筛选运行时里——
    // 那段只在有内嵌 cube 的产物里才对，所以这里跟着 cube 走。
    expect(withCube).toContain('data-theme-pick-open')
    expect(withCube).toContain('data-theme-label')
    expect(withCube).toContain('>商务</span></button>')
    // 四套的候选是**开浮层时现铺**的（与筛选器那张选项表同一个做法）：这里只能断言那段机器在，
    // 不能断言 `data-theme-key=` 不在——它在内联的运行时源码里本来就有一处。
    expect(withCube).toContain('function themePickInto')
  })

  it(
    '主题那颗下拉打开时，当前那套要滚到看得见的地方；筛选器那只不动',
    () => {
      // 用户 2026-10-14：「预览或 html 产物中，工具条主题下拉要自动定位到已经选择的主题」。
      // 主题有五十九套、浮层高只有 264px（`.fbar-list` 的 `max-height`），不滚的话每次打开都停在
      // 开头那几套——真机上量过：选中 violet（第 44 套）时它在列表顶上 1609px 处，完全在视野外。
      const src = runtimeScriptOf(withCube)
      // ⚠️ 阳性对照**不能省**：`fnSrcOf` 抠不到就回空串，少了这两条，下面全是空转着绿。
      const open = fnSrcOf(src, 'openFor')
      const center = fnSrcOf(src, 'centerPicked')
      expect(open, '`openFor` 没抠出来').not.toBe('')
      expect(center, '`centerPicked` 没抠出来').not.toBe('')
      // 🔴 调用的**位置**是判据的一半：必须排在 `placePop` 之后——`build` 那会儿浮层还 `hidden`
      // （`display: none`），`clientHeight` 量出来是 0，照那个数居中会滚到一个歪的地方。
      expect(open.indexOf('centerPicked(p)'), '打开那一下没调到 centerPicked').toBeGreaterThan(-1)
      expect(open.indexOf('centerPicked(p)')).toBeGreaterThan(open.indexOf('placePop(ctl)'))
      // 它只认挂了标记的那一只 list（`.fbar-list` 在运行时里恰好两处：主题与筛选器）
      expect(center).toContain('.fbar-list[data-center-picked]')
      const lists = [...src.matchAll(/var html = '<div class="fbar-list".*/g)].map((m) => m[0])
      expect(lists, '运行时里的选项表不止「主题」与「筛选器」两只了——新那只要不要跟着滚，得先想清楚')
        .toHaveLength(2)
      const marked = lists.filter((l) => l.includes('data-center-picked'))
      expect(marked, '挂了标记的 list 应当**恰好**是主题那一只').toEqual([
        'var html = \'<div class="fbar-list" role="listbox" data-center-picked>\';',
      ])
    },
  )
  it('**没有格子的文档一条栏都不出**：回落栏撤了，筛选器不另找地方画', () => {
    // 从前这里长着一条「回落栏」（正文上方、正文之外）。2026-09-27 那条整个退役：筛选栏只长在
    // 舞台上，没有格子的文档那几条筛选器**哪儿都不出现**（侧栏 `FILTER_NO_CELL` 会把这种定义
    // 拒掉，存量报表由 `report-migrate.ensureFilterHosts` 补格子）。所以产物这一面该做的是
    // 「什么都不出」，而不是回落到正文上方——**这一条是那条退役的判据**。
    const out = snapshotHtml(hostless(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS })
    expect(out).not.toContain('class="fbar"')
    expect(out).not.toContain('data-filter="f_1"')
    // 样式表里那条 `.cell.fcell` 常在（与文档无关），要看的是**没有哪个 div 挂上它**
    expect(out).not.toContain('class="cell fcell"')
    // 别的卡片照旧：不出栏 ≠ 整张报表坏掉
    expect(out).toContain('data-cell="c_1"')
  })

  it('一条筛选器都没有时整格不出——空盒子看起来像是坏了', () => {
    const none = filtered()
    none.filters = []
    const empty = snapshotHtml(none, { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS })
    expect(empty).not.toContain('class="cell fcell"')
    expect(empty).not.toContain('class="fbar"')
    // 别的卡片照旧
    expect(empty).toContain('data-cell="c_1"')
  })

  it('**一页两格**：两处各长一条栏，每条筛选器两处都有宿主（运行时逐个回写 ⇒ 永远同步）', () => {
    /* 2026-09-27 撤掉「一页一个」之后新增的形状（用户：「筛选器不要限制个数，一页中可以多个，
       这样可以满足在不同地方放置方便使用」）。产物这一面要钉的是**两处都真长出来**：运行时按
       `[data-filter]` 找宿主（`syncBar` 遍历所有宿主逐个回写），宿主少一个，那个位置就是一只
       拨不动的死盒子——而它在生成期看着完全正常。 */
    const two = filtered()
    two.pages[0].components.push({ id: 'fx2', type: 'filter', layout: { x: 0, y: 8, w: 12, h: 2 } })
    const out = snapshotHtml(two, { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS })
    // 切到视图壳之前（那里面另有一份同源的正文，字面上也在，数它会随无关改动漂）
    const body = out.slice(0, out.indexOf('<template data-view-shell'))
    expect(body.match(/class="cell fcell/g) ?? []).toHaveLength(2)
    // 每条筛选器**两处各一份宿主**：这就是「拨一处另一处跟着走」的物理基础
    for (const fid of ['f_1', 'f_2']) {
      expect((body.match(new RegExp(`data-filter="${fid}"`, 'g')) ?? []).length, `${fid} 的宿主数`).toBe(2)
    }
    // 两格各按自己的 `layout` 落位（不是叠在同一处）
    expect(body).toContain('data-cell="fx"')
    expect(body).toContain('data-cell="fx2"')
  })

  it('选项来自该筛选列的字典——与设计器下拉同一份取值表', () => {
    const dict = CUBE_HEADER.grain[CUBE_HEADER.filterGrain.f_1].dict as string[]
    // 控件是自绘的，选项表以 `[键, 人话]` 的成对数组挂在宿主上（runtime 开浮层时照它铺）。
    // 键仍是 `optionKey`（JSON.stringify，`7` 与 `"7"` 分得开），与选择、归并同一把尺子。
    expect(optsOf(withCube, 'f_1')).toEqual(dict.map((v) => [JSON.stringify(v), v]))
  })

  it('单选与多选各报各的 kind；「全部」不占静态标记，它是运行时铺的表头', () => {
    expect(withCube).toMatch(/data-filter="f_1" data-kind="single"/)
    expect(withCube).toMatch(/data-filter="f_2" data-kind="multi"/)
    // 从前那条 `value=""` 的哨兵项是静态的；现在「全部 / 清空」是 optionsInto 铺的第一行
    // （它的 `data-key` 是空串），所以静态标记里一条 option 都不该有。
    expect(withCube).not.toContain('<option')
  })

  it('「全部」那条表头不会被当成取值去 parse——否则筛下去就再也回不来', () => {
    // 回归：把表头那行的 `data-key=""` 当取值去 JSON.parse 会抛 SyntaxError，把整段处理器打断。
    // 抠出 `optionsInto`，对着桩 DOM 真点一次。
    const handler = (ctl: Record<string, unknown>) => {
      let click: (e: unknown) => void = () => {}
      const root = { innerHTML: '', addEventListener: (_t: string, h: (e: unknown) => void) => { click = h } }
      makeBarRuntime()({ querySelectorAll: () => [] }, selection, LABELS).optionsInto(root, ctl)
      return click
    }
    const selection: Record<string, unknown> = {}
    const ctl = {
      getAttribute: (k: string) =>
        k === 'data-filter' ? 'f_1' : k === 'data-kind' ? 'single' : k === 'data-opts' ? JSON.stringify([['"华东"', '华东']]) : null,
    }
    const click = handler(ctl)
    const on = (key: string) => click({ target: { closest: (s: string) => (s === '[data-key]' ? { getAttribute: () => key } : null) } })

    on('')
    expect(selection.f_1).toEqual([])
    on('"华东"')
    expect(selection.f_1).toEqual(['华东'])
    // 再点回表头 → 回到「全部」
    on('')
    expect(selection.f_1).toEqual([])
  })

  it('浮层关掉就换一只新节点——旧监听留在旧节点上，不会把前面每一个筛选器一起写坏', () => {
    // 回归（真机实测到的）：`optionsInto` / `calendarInto` 都是往**传进来的那一只浮层**上挂 click，
    // 而浮层从前是全程共用的一只。只清 `innerHTML` 的话监听不跟着走——第二次开下拉时上一次那颗
    // 还在，按一下选项，**前面开过的每一个筛选器**的 selection 都被写成同一个值：
    // 开第一颗选「王强」没事；开第二颗选「电子产品」，销售员也变成「电子产品」；
    // 开第三颗选「4」，销售员与类别一起变成「4」，正文跟着筛成空。
    // 判据钉在「关掉时把节点摘下来，下次给的是另一只」——退回共用一只，这条就红。
    const created: { parentNode: unknown }[] = []
    const doc = {
      createElement: () => {
        const el: { className: string; hidden: boolean; parentNode: unknown; remove(): void } = {
          className: '',
          hidden: false,
          parentNode: null,
          remove() {
            el.parentNode = null
          },
        }
        created.push(el)
        return el
      },
      body: {
        appendChild: (el: { parentNode: unknown }) => {
          el.parentNode = { tag: 'body' }
        },
      },
      querySelectorAll: () => [],
    }
    const rt = makeBarRuntime()(doc, {}, LABELS)
    const first = rt.popEl()
    rt.closePop()
    const second = rt.popEl()
    expect(second).not.toBe(first)
    expect(first.parentNode).toBeNull()
  })

  it('开浮层：摆出去的就是刚填满的那一只——另造一只摆空的，点了等于没反应', () => {
    // 回归（真机实测到的）：「每次新建节点」这一改之后，`placePop` 里那句 `popEl()` 就不再是
    // 白叫的了——它会另造一只**空**节点去量尺寸、去定位，`build()` 刚填好的那只被丢在一边，
    // 于是点下拉什么也不出。钉住「这一趟只造一只、摆的就是填的那只」。
    const created: { style: Record<string, string>; parentNode: unknown }[] = []
    const doc = {
      createElement: () => {
        const e: { className: string; hidden: boolean; parentNode: unknown; style: Record<string, string>; innerHTML: string; offsetWidth: number; offsetHeight: number; querySelector: () => unknown; remove(): void } = {
          className: '',
          hidden: false,
          parentNode: null,
          style: {},
          innerHTML: '',
          offsetWidth: 0,
          offsetHeight: 0,
          // `openFor` 摆完浮层要调一次 `centerPicked`（把当前那套滚到看得见的地方），它第一句就是
          // `p.querySelector('.fbar-list[data-center-picked]')`——真元素当然有这一手，桩得补上，
          // 回 `null` 就是「这只浮层里没有挂标记的选项表」，正中这条用例关心的那条路（只造一只）。
          querySelector: () => null,
          remove() {
            e.parentNode = null
          },
        }
        created.push(e)
        return e
      },
      body: {
        appendChild: (n: { parentNode: unknown }) => {
          n.parentNode = { tag: 'body' }
        },
      },
      querySelectorAll: () => [],
    }
    const win = { innerWidth: 1440, innerHeight: 900 }
    const rt = makeBarRuntime()(doc, {}, LABELS, win)
    const ctl = { getBoundingClientRect: () => ({ left: 100, top: 100, right: 200, bottom: 120, width: 100, height: 20 }), querySelectorAll: () => [] }
    let built: { style: Record<string, string> } | null = null
    rt.openFor(ctl, (p) => {
      built = p as { style: Record<string, string> }
    })
    expect(created).toHaveLength(1) // 一趟只该造一只
    expect(built).not.toBeNull()
    expect(built!.style.left).toBeTruthy() // 定位的是它，不是别的一只
  })

  /** 日期那两种控件**也是自绘的**：一颗显示框 + 一只浮层日历（自包含单文件，不引第二个前端库）。
   *  原生 `<input type=date>` 那条路撤了——它的显示格式由浏览器语言定（实测加 `lang` 也没用，
   *  一律渲染成 `2026/03/15`），与设计器那边的 `2026-03-15` 对不上。
   *  这里把「栏里长出什么样的 DOM」与「runtime 怎么读它」一起钉住。 */
  describe('日期控件', () => {
    /** 借 fixture 那份字典当日期列用：`filterGrain` 指到同一列，只把它标成日期控件。 */
    const DATE_CUBE = {
      sourceId: '数据',
      data: CUBE_SAMPLE.data,
      header: {
        ...CUBE_HEADER,
        filterGrain: {
          ...CUBE_HEADER.filterGrain,
          f_d: CUBE_HEADER.filterGrain.f_2,
          f_r: CUBE_HEADER.filterGrain.f_2,
        },
        filterControl: { f_1: 'select', f_2: 'multi', f_d: 'date', f_r: 'dateRange' },
      } as unknown as CubeHeader,
    }

    const dated = (): ReportDoc => ({
      ...filtered(),
      filters: [
        ...(filtered().filters ?? []),
        { id: 'f_d', label: '下单日', field: '订单日期月', control: 'date' },
        { id: 'f_r', label: '区间', field: '订单日期月', control: 'dateRange' },
      ],
    })

    const html = snapshotHtml(dated(), { c_1: RESULT }, RUNTIME, { cubes: [DATE_CUBE], filters: LABELS })

    it('单一颗、范围两颗都是一只盒子；范围是**一只盒子装两段**，`data-filter` 仍在第一个属性位', () => {
      expect(html).toMatch(/<span class="fbar-ctl fbar-date" data-filter="f_d" data-kind="date">/)
      expect(html).toMatch(/<span class="fbar-ctl fbar-date fbar-range" data-filter="f_r" data-kind="dateRange">/)
      // 范围是 antd RangePicker 那个形：**一只** `.fbar-box` 里装着 start / 箭头 / end / 日历，
      // 不是两个各自带边框的小盒子
      const box = /<div class="fbar-box">(.*?)<\/div>/s.exec(html)?.[1] ?? ''
      expect(box).toContain('data-bound="start"')
      expect(box).toContain('data-bound="end"')
      expect(box).toContain('class="fbar-sep"')
      // 日期都是按钮（单选 1 + 范围 2）。只数**标记**里那两条类名——`fbar-dbox` 在 runtime 的
      // 源码里也出现（syncBar 与那段 click 委托都要按它找宿主），拿裸串数会连它一起数进来。
      expect(html.match(/class="fbar-box fbar-dbox"|class="fbar-dbox fbar-seg"/g)).toHaveLength(3)
      expect(html).not.toMatch(/<input[^>]*type="date"/)
      // 后缀图标**内联**（产物要能断网双击打开，不引图标库也不引字体），颜色靠 currentColor 跟主题
      expect(html).toContain('class="fbar-ico"')
      expect(html).toContain('stroke="currentColor"')
      // 浮层：日历与选项表共用那一只，阴影圆角只有一处真源
      expect(html).toContain('.fbar-pop {')
      expect(html).toContain('box-shadow:')
    })

    it('日期**不看选项表**：那一列在 `filterGrain` 里就该出，字典空着也照出', () => {
      // 字典里可能几千个日期，铺成选项既撑爆 HTML 又没法用——所以日期不能沿用
      // 「取不到选项就整条不出」那条兜底。
      const gi = CUBE_HEADER.filterGrain.f_2
      const header = {
        ...DATE_CUBE.header,
        grain: DATE_CUBE.header.grain.map((g, i) => (i === gi ? { ...g, dict: [] } : g)),
      } as unknown as CubeHeader
      const out = snapshotHtml(dated(), { c_1: RESULT }, RUNTIME,
        { cubes: [{ ...DATE_CUBE, header }], filters: LABELS })
      expect(out).toContain('data-filter="f_d"')
      expect(out).toContain('data-filter="f_r"')
    })

    it('`syncBar` 把 state 拨回按钮上：两颗各拨各的，没选就回「全部」并标灰', () => {
      const run = makeBarRuntime(html)
      const one = dateHost('date')
      run({ querySelectorAll: () => [one] }, { f_x: ['2024-03-15'] }, LABELS).syncBar()
      expect(one.boxes[0].text).toBe('2024-03-15')
      expect(one.boxes[0].empty).toBe('0')

      // 只给一端是常态：给的那端出日期，空的那端仍然是「全部」
      const two = dateHost('dateRange')
      run({ querySelectorAll: () => [two] }, { f_x: ['2024-03-01', ''] }, LABELS).syncBar()
      expect(two.boxes.map((b) => b.text)).toEqual(['2024-03-01', '全部'])
      expect(two.boxes.map((b) => b.empty)).toEqual(['0', '1'])
      // 清空 → 两颗都回「全部」，不是留着上一次的值
      run({ querySelectorAll: () => [two] }, {}, LABELS).syncBar()
      expect(two.boxes.map((b) => b.text)).toEqual(['全部', '全部'])
    })

    it('`syncBar` 给下拉写的是取值的人话，不是它的 JSON 键；多选报「已选 N 项」', () => {
      const run = makeBarRuntime()
      const sel = (kind: string, opts: string) => {
        const st = { text: '', empty: '' }
        const btn = {
          querySelector: () => ({ set textContent(v: string) { st.text = v } }),
          setAttribute: (k: string, v: string) => {
            if (k === 'data-empty') st.empty = v
          },
        }
        return {
          st,
          getAttribute: (k: string) =>
            k === 'data-filter' ? 'f_1' : k === 'data-kind' ? kind : k === 'data-opts' ? opts : null,
          querySelector: (s: string) => (s === 'button' ? btn : null),
          querySelectorAll: () => [],
        }
      }
      // 「华东」而不是 `"华东"`——按钮上给人看的是取值本身，JSON 键只活在 data-opts 里
      const single = sel('single', JSON.stringify([['"华东"', '华东']]))
      run({ querySelectorAll: () => [single] }, { f_1: ['华东'] }, LABELS).syncBar()
      expect(single.st.text).toBe('华东')
      expect(single.st.empty).toBe('0')

      const multi = sel('multi', '[]')
      run({ querySelectorAll: () => [multi] }, { f_1: [1, 2] }, LABELS).syncBar()
      expect(multi.st.text).toBe('已选 2 项')
      run({ querySelectorAll: () => [multi] }, {}, LABELS).syncBar()
      expect(multi.st.text).toBe('全部')
      expect(multi.st.empty).toBe('1')
    })

    /** 判据 13 的**筛选那一半**（§5.3）：`{筛选条件}` 印的必须与栏上那排控件印的是**同一句话**。
     *  算这句话的全篇只有 `syncBar` 一处，所以这条测试的落点也在它身上——另写一份格式化的话，
     *  这里红一次就能挡住「栏上写 2026、文本块里写 2026-01-01」那种漂移。 */
    it('判据 13：`{筛选条件}` 与栏上那排控件同源（`syncBar` 顺手算，另写一份就会漂）', () => {
      const LZ = { ...LABELS, locale: 'zh-CN' }
      /** 一颗下拉宿主，带**格子的标题**（字段名就从那儿读——读者在这一行看见的就是它）。 */
      const host = (label: string, kind = 'single') => ({
        getAttribute: (k: string) => (k === 'data-filter' ? 'f_1' : k === 'data-kind' ? kind : null),
        querySelector: () => null,
        querySelectorAll: () => [],
        closest: () => ({ firstElementChild: { textContent: label } }),
      })
      const tvars = { p_1: { reportName: '销售月报', pageTitle: '概览', dataSource: '数据', date: '2026-09-18', clickValue: '', clickDimension: '', drillPath: '', filters: '' } }

      const rt = makeBarRuntime()({ querySelectorAll: () => [host('地区')] }, { f_1: ['华东'] }, LZ, undefined, tvars)
      rt.syncBar()
      expect(rt.textVarsAt({ id: 'c_1' }, 'p_1', '数据').filters).toBe('地区：华东')
      // 拨掉 → 那句话整段消失，**不留旧项**（`FTEXT` 是整体赋值，不是逐条累积）
      const cleared = makeBarRuntime()({ querySelectorAll: () => [host('地区')] }, {}, LZ, undefined, tvars)
      cleared.syncBar()
      expect(cleared.textVarsAt({ id: 'c_1' }, 'p_1', '数据').filters).toBe('')

      // 多选报的是按钮上那句（取值一串装不下一行）；日期范围两端用 ` ~ ` 连——这是这一处新定的**唯一**
      // 一个格式（记在 modes 方案 §12），它印进文本块与印在按钮上是同一个串
      const m = makeBarRuntime()({ querySelectorAll: () => [host('地区', 'multi')] }, { f_1: [1, 2] }, LZ, undefined, tvars)
      m.syncBar()
      expect(m.textVarsAt({ id: 'c_1' }, 'p_1', '数据').filters).toBe('地区：已选 2 项')
      const d = makeBarRuntime()(
        { querySelectorAll: () => [dateHost('dateRange')] }, { f_x: ['2024-03-01', '2024-03-31'] }, LZ, undefined, tvars)
      d.syncBar()
      // 日期那颗宿主没有 `.fbar-item`（`closest` 回 null）→ 只留取值，不印一句「：2024-03-01」
      expect(d.textVarsAt({ id: 'c_1' }, 'p_1', '数据').filters).toBe('2024-03-01 ~ 2024-03-31')

      // 关掉「跟随筛选条件」的卡读到空串——同一个句柄、同一份栏，只是这一张不看
      expect(rt.textVarsAt({ id: 'c_1', drillParams: { filters: false } }, 'p_1', '数据').filters).toBe('')
    })

    it('判据 13：文本块重画落在**带后缀的格子**上，画布那份不受影响（§6.5 的键分得开）', () => {
      const cells: Record<string, { innerHTML: string }> = { c_1: { innerHTML: '旧的' }, 'c_1@box': { innerHTML: '旧的' } }
      const tvars = { p_1: { reportName: '销售月报', pageTitle: '概览', dataSource: '数据', date: '2026-09-18', clickValue: '', clickDimension: '', drillPath: '', filters: '' } }
      const rt = makeBarRuntime()(
        { querySelectorAll: () => [], querySelector: (s: string) => cells[/data-cell="([^"]+)"/.exec(s)?.[1] ?? ''] ?? null },
        {}, LABELS, undefined, tvars)
      rt.paintText({ id: 'c_1', text: '{报表名}·{页名}' }, 'p_1', '数据', '@box')
      expect(cells['c_1@box'].innerHTML).toBe('销售月报·概览')
      expect(cells.c_1.innerHTML).toBe('旧的')
      // 换行转 `<br>`、插值先于转义：两件都与生成期那支**同一句实现**（`textInnerHtml`），
      // 否则同一个文本块在画布上、容器里、导出图上会排成三个样子
      rt.paintText({ id: 'c_1', text: '上\n下 <b>' }, 'p_1', '数据', '')
      expect(cells.c_1.innerHTML).toBe('上<br>下 &lt;b&gt;')
      // 勾了富文本那一档（§22.6）：同一句实现换成分段 + `<strong>`。**这一格最容易漏**——
      // 画布那面走的是同一个 `textInnerHtml`，但产物这面靠运行时重画，判据没传对（忘了
      // `textRichOf(comp)`）的表现是「设计器里是粗的、产物里两个星号」。
      rt.paintText({ id: 'c_1', text: '上\n**下**', textStyle: { rich: true } }, 'p_1', '数据', '')
      expect(cells.c_1.innerHTML).toBe(
        `<p style="margin:0">上</p><p style="margin:${TEXT_PARA_GAP_EM}em 0 0"><strong>下</strong></p>`,
      )
      // 格子不在（那一页被删了 / 老产物）→ 什么都不做，不抛
      expect(() => rt.paintText({ id: '没有这张' }, 'p_1', '数据', '')).not.toThrow()
    })

    it('富文本（§22.6）：切法 / 判据 / 那句正文三段都整段内联，且调用点真接上了第三参', () => {
      // 与上面几条同一个理由（§0.4 纪律 1）：这一格是**内联出去那段 JS** 重画的，
      // 而 `textInnerHtml` 现在会调 `boldSegments` 与 `textRichOf`——两个名字都在
      // `report-text` 里，产物里没人声明过。漏了是 `ReferenceError` 之后**整格不画**，
      // 那一格留着生成期那份静态正文：首屏完全正常（正文是生成期画好的），
      // 只有拨一下筛选器、或者勾了富文本那种报表才会露出来。
      const rt = runtimeScriptOf(withCube)
      expect(rt).toContain('function paintText(')
      for (const fn of [boldSegments, textRichOf, textInnerHtml]) {
        expect(rt, `内联名单里少了 ${fn.name}`).toContain(fn.toString())
      }
      // **名单里有还不够**：调用点得真把 `rich` 传进去。只内联不接线的症状是「勾了不生效」，
      // 而上面那条判据正好也红——但两条钉的不是同一件事（一条钉声明、一条钉用法）。
      expect(rt).toMatch(/textInnerHtml\(comp\.text \|\| '', textVarsAt\(comp, pageId, sid\), textRichOf\(comp\)\)/)
    })

    /** 判据 12/13：文本块那一格上挂着的**角标**必须先摘后挂（§5.4）。
     *  `filters:false` 的角标挂在**任何类型**的格子上，含文本块；而 `paintText` 换的是整格
     *  `innerHTML`——不先摘就把它一起抹了，而抹掉的时机偏偏是读者一进页面（cube 解完那次重画）。
     *  那一句正是用来解释「为什么这块不跟着走」的，丢了它读者手上只剩「拨了筛选而这块没动」。
     *  这条测试与 `paintCard` 里那三行同一个口径（那边早就在做，文本支后加的，漏过一次）。 */
    it('判据 12/13：`paintText` 换整格正文时，`filters:false` 的角标**原样留在最前**', () => {
      /** 一格假宿主：这一支只要 `innerHTML` / `firstElementChild` / `firstChild` / `insertBefore`。 */
      const cell = (first: unknown) => ({
        kids: [] as unknown[],
        firstElementChild: first,
        firstChild: first,
        innerHTML: '',
        insertBefore(node: unknown) {
          this.kids.unshift(node)
        },
      })
      const badge = { classList: { contains: (c: string) => c === 'cfrozen' } }
      // 对照：第一个子节点**不是**角标（老产物里可能出现别的），那就别往回塞
      const other = { classList: { contains: () => false } }
      const cells: Record<string, ReturnType<typeof cell>> = { c_1: cell(badge), c_2: cell(other) }
      const tvars = { p_1: { reportName: '销售月报', pageTitle: '概览', dataSource: '数据', date: '2026-09-18', clickValue: '', clickDimension: '', drillPath: '', filters: '' } }
      const rt = makeBarRuntime()(
        { querySelectorAll: () => [], querySelector: (s: string) => cells[/data-cell="([^"]+)"/.exec(s)?.[1] ?? ''] ?? null },
        {}, LABELS, undefined, tvars)
      rt.paintText({ id: 'c_1', text: '静态[{点击值}]' }, 'p_1', '数据', '')
      expect(cells.c_1.innerHTML).toBe('静态[]')
      expect(cells.c_1.kids).toEqual([badge])
      rt.paintText({ id: 'c_2', text: '静态' }, 'p_1', '数据', '')
      expect(cells.c_2.kids).toEqual([])
    })

    /** 点一天 → 写进那一端。范围下选完起点自动切到终点那格，读者一趟把范围选完。 */
    it('点某一天写进对应的那一端，范围下自动从起点切到终点', () => {
      const run = makeBarRuntime(html)
      const selection: Record<string, unknown> = {}
      let click: (e: unknown) => void = () => {}
      const root = { innerHTML: '', addEventListener: (_t: string, h: (e: unknown) => void) => { click = h } }
      const ctl = {
        getAttribute: (k: string) => (k === 'data-filter' ? 'f_x' : k === 'data-kind' ? 'dateRange' : null),
      }
      run({ querySelectorAll: () => [] }, selection, LABELS).calendarInto(root, ctl, 0)
      const day = (v: string) =>
        click({ target: { closest: (s: string) => (s === '[data-day]' ? { getAttribute: () => v } : null) } })

      day('2024-03-01')
      expect(selection.f_x).toEqual(['2024-03-01'])
      day('2024-03-15')
      expect(selection.f_x).toEqual(['2024-03-01', '2024-03-15'])
    })

    /** 真机实测到的：终点被点得比起点早时，从前**原样存下去**，selection 成了一个倒着的区间
     *  （首 > 尾）——编译出去 `>= 首 AND <= 尾` 恒假，报表当场筛空，日历上那段淡底也一格不亮，
     *  而界面上只看见两个日期，看不出哪儿不对。标准区间选择器遇到这种是**交换两端**。 */
    it('区间倒着点：交换两端，绝不存一个首大于尾的区间', () => {
      const run = makeBarRuntime(html)
      const cal = (selection: Record<string, unknown>) => {
        let click: (e: unknown) => void = () => {}
        const root = { innerHTML: '', addEventListener: (_t: string, h: (e: unknown) => void) => { click = h } }
        const ctl = { getAttribute: (k: string) => (k === 'data-filter' ? 'f_x' : k === 'data-kind' ? 'dateRange' : null) }
        run({ querySelectorAll: () => [] }, selection, LABELS).calendarInto(root, ctl, 0)
        return (v: string) => click({ target: { closest: (s: string) => (s === '[data-day]' ? { getAttribute: () => v } : null) } })
      }

      // ① 终点落在起点之前
      const a: Record<string, unknown> = {}
      const dayA = cal(a)
      dayA('2024-03-15')
      dayA('2024-03-05')
      expect(a.f_x).toEqual(['2024-03-05', '2024-03-15'])

      // ② 回头去改起点、改到了终点之后（同一条判据的另一半）
      const b: Record<string, unknown> = {}
      const dayB = cal(b)
      dayB('2024-03-01')
      dayB('2024-03-15')
      const again = cal(b) // 重新开一次 = 接着这份 selection 编
      again('2024-03-20')
      expect(b.f_x).toEqual(['2024-03-15', '2024-03-20'])
    })

    /** 日历弹层**底部那一行**：**左「今天」右「清空」**（2026-09-26 用户：「html产物中的日期
     *  筛选器底部左侧今天，右侧清空」）。
     *
     *  这一组钉三件事，三件都是**静默失败**（不报错、不上控制台，屏幕上只是不对劲）：
     *  ① **版面**——两颗各在哪一头，只由那只容器的 `justify-content` 与 DOM 次序定；反了照常
     *     能点、照常筛，只是「今天」跑到了右边、清空跑到了左边；
     *  ② **「今天」落进哪一端**——它**必须**与点日历格走同一条路（运行时那支 `pickDay`）。
     *     两处各写一套的话，区间下点「今天」就是一个**倒着的区间**：编译出去
     *     `>= 首 AND <= 尾` 恒假、报表当场筛空，而屏幕上只看得见两个日期，看不出哪儿不对；
     *  ③ **那个词从语言包来**（`reportFilterLabels()` 读 `ai.report.filter.today`），
     *     组件里那句 `defaultValue` 只在**键缺失**时才用——本仓 2026-09-04 与 2026-09-26 各栽过
     *     一次「本地改了、语言包没改，屏幕上一个字都不动」。
     */
    describe('日历底部那一行：左「今天」右「清空」', () => {
      /** 今天那一天，按**本地零点**算——与运行时那支 `ymdOf(new Date())` 同一条口径。
       *  （走 `toISOString` 会按 UTC 解，东八区下半天的「今天」会差一天。） */
      const ymd = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

      /** 开一只**范围**日历：落起点那一下面板要留着接着选，于是会走到 `placePop`——它要
       *  `document.createElement` / `document.body` 与 `window` 的那两个尺寸（同 2090 那条用例的桩）。 */
      function rangeCal(selection: Record<string, unknown>) {
        let click: (e: unknown) => void = () => {}
        const root = { innerHTML: '', addEventListener: (_t: string, h: (e: unknown) => void) => { click = h } }
        const ctl = {
          getAttribute: (k: string) => (k === 'data-filter' ? 'f_x' : k === 'data-kind' ? 'dateRange' : null),
          getBoundingClientRect: () => ({ left: 100, top: 100, right: 200, bottom: 120, width: 100, height: 20 }),
          querySelectorAll: () => [],
        }
        const doc = {
          createElement: () => {
            const e: { className: string; hidden: boolean; parentNode: unknown; style: Record<string, string>; innerHTML: string; offsetWidth: number; offsetHeight: number; remove(): void } = {
              className: '', hidden: false, parentNode: null, style: {}, innerHTML: '', offsetWidth: 0, offsetHeight: 0,
              remove() { e.parentNode = null },
            }
            return e
          },
          body: { appendChild: (n: { parentNode: unknown }) => { n.parentNode = { tag: 'body' } } },
          querySelectorAll: () => [],
        }
        makeBarRuntime(html)(doc, selection, LABELS, { innerWidth: 1440, innerHeight: 900 }).calendarInto(root, ctl, 0)
        return {
          today: () => click({ target: { closest: (s: string) => (s === '.fbar-today' ? {} : null) } }),
          day: (v: string) =>
            click({ target: { closest: (s: string) => (s === '[data-day]' ? { getAttribute: () => v } : null) } }),
        }
      }

      it('版面上分居两头：容器走 space-between，且「今天」是那一行的**头一个**孩子', () => {
        const atRule = html.indexOf('.fbar-cal-foot {')
        expect(atRule).toBeGreaterThan(-1)
        expect(html.slice(atRule, html.indexOf('}', atRule))).toContain('justify-content: space-between')
        const atFoot = html.indexOf('<div class="fbar-cal-foot">')
        expect(atFoot).toBeGreaterThan(-1)
        const foot = html.slice(atFoot, html.indexOf('</div>', atFoot))
        const atToday = foot.indexOf('class="fbar-today"')
        const atClear = foot.indexOf('class="fbar-clear"')
        expect(atToday).toBeGreaterThan(-1)
        // 次序反了就是「右今天、左清空」——CSS 那一句只管「分两头」，哪一头由它定
        expect(atClear).toBeGreaterThan(atToday)
        // 这一行**只有这两颗**：多一颗就是谁顺手又塞了个动作进来
        expect(foot.match(/<button/g)).toHaveLength(2)
      })

      it('点「今天」写的就是今天那一天（单选：写完就收）', () => {
        const selection: Record<string, unknown> = {}
        let click: (e: unknown) => void = () => {}
        const root = { innerHTML: '', addEventListener: (_t: string, h: (e: unknown) => void) => { click = h } }
        const ctl = { getAttribute: (k: string) => (k === 'data-filter' ? 'f_x' : k === 'data-kind' ? 'date' : null) }
        makeBarRuntime(html)({ querySelectorAll: () => [] }, selection, LABELS).calendarInto(root, ctl, 0)
        click({ target: { closest: (s: string) => (s === '.fbar-today' ? {} : null) } })
        expect(selection.f_x).toEqual([ymd(new Date())])
      })

      it('范围下它与点格同一条路：先落起点，下一格自动切到**终点**那端', () => {
        const selection: Record<string, unknown> = {}
        const c = rangeCal(selection)
        c.today()
        const today = ymd(new Date())
        expect(selection.f_x).toEqual([today])
        // 还没选完（面板留着）——下一次点格落的必须是**终点**那一端，不是把起点又改了一遍
        c.day('2099-01-01')
        expect(selection.f_x).toEqual([today, '2099-01-01'])
      })

      it('它落进终点那端时，那条「倒着的区间要理正」照样管用', () => {
        const selection: Record<string, unknown> = {}
        const c = rangeCal(selection)
        c.day('2099-01-01') // 起点挑一个远在未来的日子（idx 随之切到终点那端）
        expect(selection.f_x).toEqual(['2099-01-01'])
        c.today() // 终点 = 今天，比起点早 ⇒ 必须交换，否则编译出去恒假、报表当场筛空
        expect(selection.f_x).toEqual([ymd(new Date()), '2099-01-01'])
      })

      it('语言包里也有这个键（仓源那份是运行值，另一份是冷启动回落包）', () => {
        const at = { ai: { report: { filter: {} as Record<string, string> } } }
        const seed = JSON.parse(
          readFileSync(new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url), 'utf8'),
        ) as typeof at
        const localPack = JSON.parse(
          readFileSync(new URL('../i18n/zh-CN.json', import.meta.url), 'utf8'),
        ) as typeof at
        expect(seed.ai.report.filter.today).toBe('今天')
        expect(localPack.ai.report.filter.today).toBe('今天')
      })
    })

    it('解不开 gzip 时禁用落在按钮上——控件现在是自绘的，没有原生 input 可挂了', () => {
      const at = html.indexOf('DecompressionStream !==')
      expect(at).toBeGreaterThan(-1)
      const block = html.slice(at, at + 700)
      expect(block).toContain(".fbar-ctl button")
      expect(block).toContain('b.disabled = true')
    })
  })

  /** **窗口标题栏上的筛选器**（`panel.filters`，2026-09-25，S3；`docs/REPORT-FILTER-SCOPE-PLAN.md`）。
   *
   *  S2 已经把**作用域**钉住了（那张排除表），这一组钉的是**它长什么样、长在哪儿**：
   *  产物里那一排是**真能拨的控件**（`[data-filter]` 的宿主——运行时按它找宿主、与位置无关，
   *  所以「搬个位置」接线一个字都不用改），而且**只长在那个窗口的标题栏里**。
   *
   *  **位置判据靠切段、不靠数个数**：交互产物的正文后面还挂着一份**视图壳**
   *  （`<template data-view-shell>`，容器里那份与画布同源），里面当然也有一份标题栏控件
   *  ——它不渲染、不进文档树，字面上却在。所以「一共出现几次」是个会随无关改动漂的数，
   *  「出现在哪一段里」才是这一轮真正要钉的那件事。 */
  describe('窗口标题栏上的筛选器（`panel.filters`，S3）', () => {
    /** 一个窗口装着 `c_1`、标题栏上摆 `f_1`；`f_2` 没被任何窗口列上（留作阳性对照，它画在
     *  **筛选器格子**那一条上）。那个格子是必须的——有 `filters` 就得有格子（`FILTER_NO_CELL`），
     *  而「页面级那一条撤没撤」这件事本来也得有个格子才判得了。 */
    const PANEL_DOC = (): ReportDoc => {
      const doc = filtered()
      doc.pages[0].components = [
        {
          id: 'pn',
          type: 'panel',
          layout: { x: 0, y: 0, w: 12, h: 6 },
          panel: { title: '华东区', filters: ['f_1'] },
          children: ['c_1'],
        },
        { id: 'c_1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} } },
        { id: 'fx', type: 'filter', layout: { x: 0, y: 6, w: 12, h: 2 } },
      ]
      return doc
    }
    const shot = (doc: ReportDoc = PANEL_DOC()) =>
      snapshotHtml(doc, { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS })
    /** 标题栏那一段：`.pnl-h` 起、内容区 `.pnl-i` 止（`panelHtml` 里这两块挨着写）。 */
    const headOf = (html: string) =>
      html.slice(html.indexOf('<div class="pnl-h"'), html.indexOf('<div class="pnl-i"'))
    /** **页面级那一条**（＝筛选器格子那一段）：`class="cell fcell"` 起、视图壳 `<template
     *  data-view-shell` 止——那一格是正文里最后一块。
     *
     *  从前切的是 `class="fbar"` 到 `<div class="pnl`（回落栏排在正文前面，正文第一块是窗口框）；
     *  回落栏退役之后正文之前再没有栏了，**那个切法会切出一段空串**（`pnl` 在前、`fbar` 在后），
     *  于是判据会静默变成「什么都对」。 */
    const cellBarOf = (html: string) =>
      html.slice(html.indexOf('class="cell fcell'), html.indexOf('<template data-view-shell'))

    it('标题栏里长出那条筛选器的宿主，且与标题同在那一栏里', () => {
      const head = headOf(shot())
      expect(head).toContain('华东区')
      expect(head).toContain('data-filter="f_1"')
      // 壳照给（`.fbar`）——抹平写在 CSS 的 `.pnl-h > .fbar` 上，不另造一套标记
      expect(head).toContain('class="fbar"')
      // 那一栏仍是**整行**：标题栏不许被控件撑高（子卡的行坐标靠这个才是整数）。
      // 一行 = 整行 = `headerBandPx(1)` = 60（含它下面那道缝；2026-09-25 起带高取整行、缝归零）
      expect(head).toContain('height:60px')
    })

    it('**筛选器格子画整份清单**：被窗口列上的那条**也在**（2026-09-27「一律都画」）', () => {
      // 这一条从前量的是**反的**：判据 3 要求被本页窗口列上的那条从格子里撤下来。用户 2026-09-27
      // 拍板撤掉那一刀——「可以放多个全局筛选器…**一律都画**，仍然要分窗口级」。同一条筛选器
      // 同时住在页面级格子里和窗口标题栏上是合法的，两处**取值只有一份**（运行时 `syncBar` 按
      // `[data-filter]` 的宿主逐个回写），所以两处永远同步。
      // **负向对照**：把 `componentHtml` 那一支改回按认领集过滤 ⇒ 这一条当场红。
      const cell = cellBarOf(shot())
      expect(cell).toContain('data-filter="f_1"')
      expect(cell).toContain('data-filter="f_2"')
      // 阳性对照：切出来的确实是那一格（切空了的话上面两句也会红，这里把原因钉死）
      expect(cell).toContain('class="cell fcell')
      expect(cell).toContain('class="fbar"')
    })

    it('没配筛选器的窗口：标题栏里还是只有那枚标题（逐字节相同由判据 3′ 的正文基线兜底）', () => {
      const doc = PANEL_DOC()
      doc.pages![0].components![0].panel = { title: '华东区' }
      const head = headOf(shot(doc))
      expect(head).toContain('华东区')
      expect(head).not.toContain('fbar')
      expect(head).not.toContain('data-filter')
    })

    it('**没有筛选栏的产物**（打印页 / 快照）：标题栏那一段整个不出', () => {
      // 静态面上不出现筛选器是刻意的（方案 §3.3：一排拨不动的控件比不出一条更像坏了）
      const html = snapshotHtml(PANEL_DOC(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE] })
      expect(html).not.toContain('data-filter=')
      expect(html).not.toContain('class="fbar"')
    })

    it('悬空的 id（筛选器被删了、引用还没清）：那一条不出，而不是画一个不存在的东西', () => {
      const doc = PANEL_DOC()
      doc.pages![0].components![0].panel = { title: '华东区', filters: ['f_1', 'f_gone'] }
      const head = headOf(shot(doc))
      expect(head).toContain('data-filter="f_1"')
      expect(head).not.toContain('f_gone')
      // 一条都解析不出时**整条栏不出**（与筛选器格子「整格不出」同一个取舍）
      doc.pages![0].components![0].panel = { title: '华东区', filters: ['f_gone'] }
      const none = headOf(shot(doc))
      expect(none).toContain('华东区')
      expect(none).not.toContain('fbar')
    })

    it('`panelClaimedFilterIds`：整份文档扫一遍（多页、多窗口、嵌套都算）', () => {
      const doc = PANEL_DOC()
      doc.pages![0].components!.push({
        id: 'pn2',
        type: 'panel',
        layout: { x: 0, y: 6, w: 6, h: 4 },
        panel: { filters: ['f_2', 'f_1'] },
      } as ReportComponent)
      // 同一条被两个窗口列上：只算一次（值仍按筛选器 id 一份，方案 §3.4）
      expect([...panelClaimedFilterIds(doc)].sort()).toEqual(['f_1', 'f_2'])
    })

    /** 2026-09-27 真机报障（「全局筛选器配置了不显示，只占了一个位置」）修出来的那条口径：
     *  **作用域是逐页算的**。
     *
     *  真机那份报表的形状：**窗口在第 1 页、筛选器格子摆在别的页上**。被第 1 页那个窗口列上的
     *  f_1 只在第 1 页收窄成那个窗口的子树；在第 2 页它没被任何窗口列上 ⇒ 对第 2 页的卡就是
     *  **全局**的——所以第 2 页格子里那颗控件拨得动（不是 §8 警告的那种「拨了没反应」）。
     *
     *  同一天晚些时候「一律都画」把**格子那一半**整条取消了（格子画整份清单，见上一条判据），
     *  于是这里只钉**作用域**这一半——它是唯一还在按页算的东西。 */
    it('作用域按页算：别的页上的窗口管不着这一页的卡，本页窗口照旧只管自己那一棵', () => {
      const doc = PANEL_DOC()
      doc.pages!.push({
        id: 'p2',
        title: '明细',
        components: [
          { id: 'c_9', type: 'table', layout: { x: 0, y: 2, w: 12, h: 4 }, data: { query: {} } } as ReportComponent,
          { id: 'fx2', type: 'filter', layout: { x: 0, y: 0, w: 12, h: 2 } } as ReportComponent,
        ],
      })
      // 阳性对照：f_1 确实**被认领了**（只是被第 1 页认领的）。少这一条的话，下面「第 2 页的卡
      // 吃得到 f_1」在「压根没人认领」的夹具上也照样绿——而那正是这条判据要防的那种假绿。
      expect([...panelClaimedFilterIds(doc)]).toEqual(['f_1'])
      const scopes = panelScopesOf(doc)
      // 第 2 页的卡吃得到 f_1（从前按整份文档算时这里会是 ['f_1']）
      expect(scopes.c_9).toBeUndefined()
      expect(scopes.fx2).toBeUndefined()
      // 阳性对照：第 1 页窗口外那一格照旧被撤下（按页 ≠ 整条放宽）
      expect(scopes.fx).toEqual(['f_1'])
    })

    it('**同一条筛选器在两个落点上各有一个宿主**，产物里数得出来（一律都画的字节判据）', () => {
      // 上一条判据量的是「两处都画」，这一条量的是**产物里真的这么长**：第 1 页的窗口标题栏
      // 一份、第 1 页的格子一份、第 2 页的格子一份 ⇒ f_1 三个宿主；f_2 没被任何窗口列上，
      // 两个格子各一份 ⇒ 两个。**运行时按宿主逐个回写**（`syncBar`），所以宿主有几个都不影响
      // 「值只有一份」这件事。
      const doc = PANEL_DOC()
      doc.pages!.push({
        id: 'p2',
        title: '明细',
        components: [
          { id: 'c_9', type: 'table', layout: { x: 0, y: 2, w: 12, h: 4 }, data: { query: {} } } as ReportComponent,
          { id: 'fx2', type: 'filter', layout: { x: 0, y: 0, w: 12, h: 2 } } as ReportComponent,
        ],
      })
      const html = shot(doc)
      const hosts = (id: string) => html.split(`data-filter="${id}"`).length - 1
      expect(hosts('f_1')).toBe(3)
      expect(hosts('f_2')).toBe(2)
    })
  })

  it('两段 runtime 内联进来，入口挂在稳定名字上（外面对不上压缩名）', () => {
    expect(withCube).toContain('globalThis.__spCube = { decode:')
    expect(withCube).toContain('globalThis.__spCell = { cellBodyHtml:')
    // cube 的字节原样内嵌——导出不重算，只把现成那份放进去
    expect(withCube).toContain(CUBE_SAMPLE.data)
  })

  /** 产物里那句 `CELL.xxx(...)` 只能碰 `__spCell` 上挂出去的键。**漏挂一个不会报「找不到」**：
   *  块里的名字打包后是短名，句法上外面写不出来——`tableRenderRows` 就这么漏过一次，
   *  现象是带阶梯的表一点就整篇哑掉（`redraw` 抛在 `CELL.tableRenderRows is not a function` 上，
   *  首帧是生成期画好的，所以看不出来）。 */
  it('runtime 用到的每一个 `CELL.*` 都在 `__spCell` 上挂了', () => {
    const obj = withCube.match(/globalThis\.__spCell = \{([^}]*)\}/)
    expect(obj).toBeTruthy()
    const exposed = new Set([...obj![1].matchAll(/(\w+):/g)].map((m) => m[1]))
    const used = new Set([...withCube.matchAll(/\bCELL\.(\w+)/g)].map((m) => m[1]))
    // `splitColumns` 是 D1.4 补那一条带进来的：KPI 与对比卡盖值时要认「第一个维度列」，
    // 与 `compareHtml` / `kpiHtml` 同一个取法（各写一遍迟早会漂成两处口径）。
    // `compareModel` 是 §22.10 G2 带进来的：那一行盖的值取自**原始行**，而作者配过排序或前 N
    // 之后画出来的行与原始行**不再一一对应**（行里那个 `ri` 才是原始下标）——复算一遍模型是
    // 产物里唯一拿得到 `ri` 的路子，写 `data-ri` 会改掉每一张对比卡的标记。
    // `numberText` 是 2026-10-17 带进来的：hover 那套（格式化 + 主题样式）现在**每张图都用**
    // （不再只在「配过数字格式」时才发），而它印数那一支在 runtime 里只能走 `CELL.numberText`
    // —— 那段与内联的 FNS 不在同一个作用域（`numberText is not defined` 那一课）。
    expect([...used].sort()).toEqual(['cellBodyHtml', 'chartOption', 'compareModel', 'numberText', 'pivotValues', 'splitColumns', 'tableRenderRows', 'visibleTableValues'])
    expect([...used].filter((u) => !exposed.has(u))).toEqual([])
  })

  it('给了 cube 却没给标签时照样不出栏（栏上的词是生成时注进去的）', () => {
    const noLabels = snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE] })
    expect(noLabels).not.toContain('class="fbar"')
    expect(noLabels).not.toContain('__spCube')
  })

  /** T6：表格的阅读选项（冻结列 / 表内搜索 / 列宽把手）全挂在 DOM 节点上，而**四处都会换掉或
   *  新长出整格 `innerHTML`**：首帧、宿主推正文、拨筛选器那次重画、抽屉第二拍。漏掉一处，
   *  那一趟之后那三样就静默失效——表格照常出、筛选照常拨，只是冻结列不冻了、搜索框打了字没反应。
   *  判据用「同一段里两个调用都在」：`initTables` 是老代码，它出现的地方就是「这一趟表格是新的」。 */
  it('凡是要重挂表格的地方，阅读选项都跟着一起重挂（T6 那三样）', () => {
    for (const [marker, name] of [
      ['换过的表格要重挂排序与分页', '拨筛选器那次重画'],
      ['function fillBox', '抽屉第二拍'],
      ['工具条是换过的新节点', '宿主推正文'],
    ] as const) {
      const at = withCube.indexOf(marker)
      expect(at, `${name} 那一段没找到：${marker}`).toBeGreaterThan(-1)
      const block = withCube.slice(at, at + 900)
      expect(block, `${name} 没有重挂表格`).toContain('initTables()')
      expect(block, `${name} 没有重挂阅读选项`).toContain('initExtras()')
    }
    // 首帧那一处夹在 theme / filter 两段内联脚本之后（中间隔着几万字符），所以从**后面那个锚点**
    // 往回看：那一句「可以推了」正跟在三个 init 之后。
    const ready = withCube.indexOf('告诉宿主「可以推了」')
    expect(ready, '首帧那一段没找到').toBeGreaterThan(-1)
    const boot = withCube.slice(ready - 900, ready)
    expect(boot, '首帧没有重挂表格').toContain('initTables()')
    expect(boot, '首帧没有重挂阅读选项').toContain('initExtras()')
  })

  it('筛选器的当前选择不在静态 HTML 里——它是运行态，从文档的 default 起手', () => {
    expect(selectionOf(filtered().filters)).toEqual({ f_1: ['华东'] })
    // 自绘之后更彻底：控件上写的是**初始那句「全部」**与 `data-empty="1"`，
    // 真正的值由 runtime 的 syncBar 从文档的 default 拨上去
    expect(withCube).toMatch(/data-empty="1"[^>]*><span class="fbar-btn-text">全部</)
    expect(withCube).not.toContain('华东</span>')
  })

  it('每一格都带 `data-cell`（键是组件 id）——运行时换筛选后按它就地重画', () => {
    const doc: ReportDoc = {
      ...filtered(),
      pages: [
        {
          id: 'p1',
          title: '经营概览',
          components: [
            { id: 'c_1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} } },
            { id: 'x_1', type: 'text', layout: { x: 0, y: 4, w: 12, h: 2 }, text: 'hello' },
          ],
        },
      ],
    }
    const out = snapshotHtml(doc, { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS })
    expect(out).toContain('data-cell="c_1"')
    // 文本块也挂（同一条渲染路径）；runtime 只对 cube 里有视图的组件取用它，挂上无害
    expect(out).toContain('data-cell="x_1"')
  })

  /** 第二份源：字典里多一个「只属于它」的取值。 */
  const CUBE_B = {
    sourceId: '目标',
    data: 'B-DATA',
    header: {
      ...CUBE_HEADER,
      grain: CUBE_HEADER.grain.map((g, i) =>
        i === CUBE_HEADER.filterGrain.f_1 ? { ...g, dict: [...g.dict, '只属于B'] } : g,
      ),
    } as unknown as CubeHeader,
  }

  it('多份 cube：选项是各份字典的**并集**，只属于某一份的取值也在', () => {
    const html = snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE, CUBE_B], filters: LABELS })
    const labels = optsOf(html, 'f_1').map((p) => p[1])
    for (const v of CUBE_HEADER.grain[CUBE_HEADER.filterGrain.f_1].dict as string[]) {
      expect(labels).toContain(v)
    }
    // 取交集会把这一条从控件里抹掉——而「两种来源的数据各看各的」正是多源报表的用法
    expect(labels).toContain('只属于B')
  })

  it('每份 cube 各带 sourceId 内嵌，运行时就按它给卡片派活', () => {
    const html = snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE, CUBE_B], filters: LABELS })
    expect(html).toContain('"sourceId":"数据"')
    expect(html).toContain('"sourceId":"目标"')
    // 两份的字节都在（各解各的，不是只留一份）
    expect(html).toContain(CUBE_SAMPLE.data)
    expect(html).toContain('B-DATA')
    // 「卡片没写 source 就落回第一份源」这条缺省也内联进去了——存量单源产物全靠它
    expect(html).toContain('function sourceOf(comp, report)')
  })

  it('有列但零行的卡片印 noMatch，不是 empty（跨源筛完的常态）', () => {
    const zero: DatasetQueryResult = { ok: true, columns: RESULT.columns, rows: [], rowCount: 0 }
    const doc = report([
      { id: 't', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} } },
      { id: 'c', type: 'chart', layout: { x: 0, y: 4, w: 12, h: 6 }, data: { query: {} }, chart: { type: 'bar' } },
    ])
    // `noMatch` 不在 `snapshotHtml` 的选项上：它跟着 `filters` 那几个词走（唯一一处来源），
    // 没 cube 时栏不出一条、但这句照旧按同一份标签出来
    const html = snapshotHtml(doc, { t: zero, c: zero }, RUNTIME, { empty: '（无数据）', filters: LABELS })
    // 表头照出（「筛没了」与「本来就没列」得看得出来是两回事），底下一行明说
    expect(html).toContain('<thead>')
    expect(html).toContain('无匹配数据')
    expect(html).not.toContain('（无数据）')
  })

  it('重画那一格时把合计/小计一起传下去（拨一下筛选器，那两行都还得在）', () => {
    // 首屏那份正文是生成期按判据画好的；读者拨一下筛选器走的是**内联出去的那段 JS**。两处判据
    // 是分开写着的，所以这条钉的是产物字符串里那几根线：
    //   1) 那几个标签串（合计 / 小计 / 对比卡的四列表头）按调用方给的注进来，不是源码里的兜底；
    //   2) 两份归并器**整段**内联（不是只剩个名字的桩）；
    //   3) 重画 `cellBodyHtml` 那一句把四个标签都当实参传了。
    // 段里的行为（内联那份 `tableRenderRows`/`cellBodyHtml` 算得对不对）在
    // `report-cell.spec.ts`：那边把内联源码单独跑起来与 TS 侧逐字对账。这段 JS 要 cube/echarts/
    // alpine，单测跑不起来，只能读它的源码。
    const html = snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, {
      cubes: [CUBE],
      filters: {
        ...LABELS,
        totals: 'Total',
        subtotal: '{name} total',
        // 对比卡那四个表头也走同一条路（`ReportFilterLabels.compare`）：首屏正文与重画那段
        // runtime 必须拿到**同一份**，各解一次的话拨一下筛选器那几个表头会换一种说法
        compare: { cur: 'This', base: 'Base', diff: 'Diff', pct: 'Pct', rate: 'Rate', share: 'Share' },
        search: 'Search…',
        searchNone: 'No matching rows',
        rowsTotal: '{n} rows',
      },
    })
    expect(html).toContain('var TOTALS = "Total";')
    expect(html).toContain('var SUBTOTAL = "{name} total";')
    expect(html).toContain('var CMP = {"cur":"This","base":"Base","diff":"Diff","pct":"Pct","rate":"Rate","share":"Share"};')
    // 表内搜索那两句（T6）走同一条路：`SEARCH` / `SEARCH_NONE` 也是重画时按调用方给的注传下去的
    expect(html).toContain('var SEARCH = "Search…";')
    expect(html).toContain('var SEARCH_NONE = "No matching rows";')
    // 与函数自己的 `toString()` 逐字对账：有人哪天把它换成手写的第二份实现，这条当场红
    expect(html).toContain(cubeTotalsFor.toString())
    expect(html).toContain(cubeSubtotalsFor.toString())
    // 列合计那次归并（§22.2）同一条路：漏内联的症状是**这一格留着生成期那份静态表**——拨一下
    // 筛选器最右那一组就不见了（`paintCard` 整格抛 `ReferenceError`），而首屏看着完全正常
    expect(html).toContain(cubePivotTotalsFor.toString())
    // 收窄那一段（§6.2）也必须真的在产物里：`reduceComponent` 的内联体调的就是它，
    // 少内联一次 = 拨一下筛选器整段 `ReferenceError: allowMask is not defined`
    // **钉在筛选那一段上**：`allowMask` 这个名字解 cube 的那一段里也有一份，对着整份 `html`
    // 断言的话这句恒真（见 `runtimeScriptOf`）
    expect(runtimeScriptOf(html)).toContain(allowMask.toString())
    // 传参这一句是承重的：少传一个（或顺序挪一位）的话，拨一下筛选器那两行要么整行消失、
    // 要么换成另一种语言，而首屏看着完全正常——正是这个模块最怕的那种失败。
    // 末位那几件（D1.4 的 `pick`、2026-09-26 的 `L.rowsTotal`）同样是承重的：少了 `pick` 是
    // 「点表格里的格子，什么都没发生」；少了 `L.rowsTotal` 是「拨一下筛选器，分页条上那句
    // 条数整格不见」（重画把那一格的 `data-tpl` 一起重建，模板得当场再给一次）；
    // `L.pageSize`（「每页几行」）同一条路子——重画时那一格也要重写一遍。
    // 最末那个 `slot` 是给「图表 + 明细表」用的（2026-10-13）：它图那半的容器键要带落点后缀
    // （`data-chart="id@box"`），所以那一截得知道自己在哪个落点上；别的卡递空串，与从前同义。
    expect(html).toMatch(/CELL\.cellBodyHtml\(comp, result, EMPTY, NO_MATCH, THEME, true, TOTALS, SUBTOTAL, CMP,\s*SEARCH, SEARCH_NONE, pick, L\.rowsTotal, L\.pageSize, slot\)/)
    // 条数那句走的是**整份 labels**（`L`）——它不在上面那串 `var XXX = ...` 里单独声明
    expect(html).toContain('"rowsTotal":"{n} rows"')
  })

  it('同期对照（T8）：归并那一整段与它引用的两处日期算式都在筛选那一段里', () => {
    // 这条是**实造一张同期对照卡、把产物打开**才发现的（2026-09-24）：`reduceComponent` 的内联体
    // 在 T8 之后会调 `periodShiftMonths`（算「一期有多长」）与 `shiftMonths`（把那条窗整体往前挪），
    // 而内联名单当时只跟着改了 `report-dataset.datasetRuntimeSource()`——产物里筛选那一段漏了两个名字。
    //
    // **失败的样子值得记下来**：抛的是 `ReferenceError`，`paintCard` 整格不画，于是这一格留着
    // **生成期那份静态表**——它既不筛也不带对照列。屏幕上是一张「数字对不上当前筛选、还少两列」
    // 的卡，看不出是坏了。而生成期正文是画好的，**首屏不炸**：只有真造一张同期对照卡、再打开
    // 产物才复现，所以这条判据只能钉在「那两段源码确实在产物里」这一层——**但必须是筛选那一段**：
    // 解 cube 的那一段（另一个 `<script>`）把这两个名字各内联了一份，对着整份 `html` 断言的话
    // 这条就是空转的（见 `runtimeScriptOf`，这条用例最早就是这么写错的）。
    const rt = runtimeScriptOf(snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS }))
    // 先确认那段真抠出来了：抠不到时它是空串，下面几条会一起红，但红在这句上看得最明白
    expect(rt).toContain('function paintCard(')
    // 归并器自己那一段（从前没人钉过它）：少内联一次 = 拨一下筛选器整格哑掉
    expect(rt).toContain(reduceComponent.toString())
    expect(rt).toContain(shiftMonths.toString())
    expect(rt).toContain(periodShiftMonths.toString())
  })

  it('指标筛选 / 前 N（A3）：两个算子长在**内联出去的那个归并器里**，五个面因此白拿', () => {
    // 这条钉的是 A3 的落地形状：`topN` / `having` 由 sidecar 照抄进视图（`views[cid]`）、由
    // `reduceComponent` 执行——所以画布、产物、PDF / PNG 谁都不必各自实现一遍。
    // **要是哪天有人把它们挪到调用方**（产物那段 `paintCard` 是新写的字符串），产物上就只剩
    // 生成期那一份，拨一下筛选器数字对不上；而这条判据当场红，不必等到真造一份产物。
    const rt = runtimeScriptOf(snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS }))
    // 先确认那段真抠出来了（抠不到时它是空串，下面两条一起红，而红在这句上看得最明白）
    expect(rt).toContain('function paintCard(')
    expect(rt).toContain(reduceComponent.toString())
    // 两个算子读的就是视图上那两个字面键（sidecar 照抄的那两个）
    expect(rt).toContain('view.having')
    expect(rt).toContain('view.topN')
  })

  /** 指标筛选器（§22.5）在产物里烘的那一份定义：`var MFILTERS = { <源>: [{id, field, op}] }`。
   *
   *  **烘定义不烘值**——值是读者状态（`selection` 那份）、门槛由运行时现算（`measureHavingOf`）。
   *  隔一层是有理由的：`selection` 是拨一下就变的那份，定义是文档里那份；两个各烘一遍就成了
   *  「拨一下两处一起变」之外的第二条同步义务。
   *
   *  这一档与前几档最大的不同是**它不编 SQL**（`query_dsl.plan()` 里根本没有 `having`）：跨不过
   *  去的那条路（查库）由调用方在结果上补一遍，走得通的那条（cube）由这里烘给运行时。 */
  const measured = (): ReportDoc => {
    const doc = filtered()
    doc.filters = [
      ...(doc.filters ?? []),
      // `op: '>'` 是**非缺省**的那个：烘丢了 `op` 的话产物会按 `>=` 算，而面板上印的是 `>`
      { id: 'f_3', label: '销售额', field: '销售额合计', control: 'number', op: '>', default: 1000000 },
    ]
    return doc
  }

  it('`measureFilterDefsOf`：定义**按源分好**、`op` 跟着走、没有指标档时是空对象', () => {
    const plain: ReportFilter = { id: 'f_9', label: '销售额', field: '销售额合计', control: 'number', op: '>' }
    // 限定给「数据」那一份源的那条：门槛只能管「数据」，「目标」上同名指标不许被它筛掉
    const scoped: ReportFilter = { ...plain, id: 'f_10', field: '利润', sources: ['数据'] }
    const doc: ReportDoc = { ...report([]), filters: [plain, scoped] }
    expect(measureFilterDefsOf(doc, [CUBE, CUBE_B])).toEqual({
      数据: [
        { id: 'f_9', field: '销售额合计', op: '>' },
        { id: 'f_10', field: '利润', op: '>' },
      ],
      目标: [{ id: 'f_9', field: '销售额合计', op: '>' }],
    })
    // 一条 `number` 都没有（存量报表）→ 空对象：产物因此只多一个 `{}` 常量，不是少一个键
    expect(measureFilterDefsOf(report([]), [CUBE])).toEqual({})
    // 一份 cube 都没嵌的产物也回空对象（不是抛）：两条闸各自都在，先撞上哪条都一样
    expect(measureFilterDefsOf(doc, [])).toEqual({})
  })

  it('产物里那一行 `MFILTERS`：定义在内、值不在内，且重画那一段真的会用它', () => {
    const html = snapshotHtml(measured(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE, CUBE_B], filters: LABELS })
    const line = html.match(/var MFILTERS = (.*);/)
    expect(line, '产物里没有 `var MFILTERS = …` 那一行').not.toBeNull()
    // 两份源各一份（`f_3` 没写 `sources` = 自动，两边都给）
    expect(JSON.parse(line![1])).toEqual({
      数据: [{ id: 'f_3', field: '销售额合计', op: '>' }],
      目标: [{ id: 'f_3', field: '销售额合计', op: '>' }],
    })
    // 值（作者定的 1000000）**不在这份定义里**：它住在 `selection` 那份读者状态里
    expect(line![1]).not.toContain('1000000')
    // 那一行得落在**筛选那一段**（`paintCard` 与它同一个 `<script>`）里，不是解 cube 的那一段：
    // 产物里两个 `<script>` 各有一份同名物这种事已经栽过（见 `runtimeScriptOf`），
    // 所以「在产物里」这条断言一律先抠段再钉。
    const rt = runtimeScriptOf(html)
    expect(rt).toContain('function paintCard(')
    expect(rt).toContain('var MFILTERS = ')
    // 门槛那两个算子**整段**内联（不是只剩个名字的桩）——漏一处就是拨一下指标筛选器整格
    // `ReferenceError`、退回生成期那张不筛的静态表，而首屏看着完全正常
    expect(rt).toContain(withMeasureFilters.toString())
    expect(rt).toContain(measureHavingOf.toString())
    expect(rt).toContain(havingHolds.toString())
    // 传参这一句承重：`MFILTERS[sid]` 是按**这张卡自己那份源**取的；写成 `MFILTERS` 整份
    // 传下去就是「限定给订单的门槛顺带筛掉另一份源」，两边数字一起变、看着都像对的
    expect(rt).toMatch(/withMeasureFilters\(cube\.header, comp\.id, MFILTERS\[sid\], sel\)/)
    // **两头接上**（2026-09-27 真机走查第二面抓到的缺陷）：上面这几条钉的都是「烘进去了没有」，
    // 而缺陷恰恰出在两头的**形状不一致**上——烘的是投影 `{id, field, op}`（没有 `control` 那一格），
    // 认的那一头却拿 `f.control !== 'number'` 逐条问 ⇒ 烘得再对也一条都不生效（控件在、作者的值在、
    // 读者拨了没人理）。所以这里把产物里那一行**原样**喂给运行时那个函数，量的是
    // 「这一份定义真的能变成一条 having」——中间不许有人再捏一份形状不同的样本。
    const baked = JSON.parse(line![1]) as Record<string, { id: string; field: string; op: string }[]>
    expect(measureHavingOf(baked['数据'], { f_3: 2000000 }, ['销售额合计']))
      .toEqual([{ measure: '销售额合计', op: '>', value: 2000000 }])
  })

  it('产物里那枚数字框：**真画出来了**，算子与上下界都在，且「没有一格算这个指标」时整条不出', () => {
    // 这一条是**真机走查抓到的缺陷**的回填（2026-09-27）：控件那一支从前排在那道 `inGrain`
    // 兜底闸**后面**，而指标筛选器按设计就不在 `filterGrain` 里（sidecar 第 5 步整条跳过它）
    // ⇒ 产物上一条指标筛选器都不出，连标签都没有；而设计器画布走的是另一份实现
    // （`ReportFilterBar`，真 antd 控件），照样画得出来——「作者看得见、读者看不见」。
    // 上面那条 `MFILTERS` 判据钉的是**烘进去的定义**，「定义在不在」与「控件在不在」是两件事，
    // 所以那条当时是绿的；这条补的就是缺的那半截。
    const doc = measured()
    doc.filters = [
      ...(doc.filters ?? []),
      // 与 `f_3` 成对：`销售金额合计` 是**有一格在算**的样本指标（`CUBE_SAMPLE` 的 `c_1`），
      // `f_3` 那个 `销售额合计` 一格都不算——同一份产物里同时量「出」与「不出」两条路。
      { id: 'f_4', label: '金额门槛', field: '销售金额合计', control: 'number', op: '>=', default: 300, min: 0, max: 5000 },
    ]
    const html = snapshotHtml(doc, { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS })
    const at = html.indexOf('data-filter="f_4"')
    expect(at, '产物里没有 `f_4` 那枚控件——指标筛选器又整条不见了').toBeGreaterThan(0)
    // 整枚抠出来断言（从标签那一层起），免得「这几个字在别处也出现过」把判据喂饱
    const item = html.slice(html.lastIndexOf('<span class="fbar-item">', at), html.indexOf('</span></span></span>', at))
    expect(item).toContain('<span>金额门槛</span>')
    expect(item).toContain('class="fbar-ctl fbar-num"')
    expect(item).toContain('data-kind="number"')
    // 算子：`>=` 印的是 `≥`（`HAVING_OP_GLYPH`），**不是** `input` 的值——值那一格只放读者敲的数
    expect(item).toContain('aria-hidden="true">≥</span>')
    // 上下界两处都写：属性那份管浏览器自己的校验，`data-` 那份是提交时真正读的
    expect(item).toContain('<input class="fbar-num-in" type="number" step="any" inputmode="decimal" min="0" data-min="0" max="5000" data-max="5000"')
    // **读的那一头必须读在同一枚元素上**（2026-09-27 真机走查第三面抓到的缺陷）：四个属性全长在
    // 那枚 `<input>` 上，而 `numCommit` 从前读的是外面那层 `ctl` ⇒ `parseFloat(null)` 是 `NaN`、
    // 两道界都判成「没有界」⇒ 超界的数就那么在框里躺着（屏幕上写着一个被拒的数、报表按另一个数筛）。
    // 「写得对」与「读得到」是两件事，上面那条只钉了前者，所以当时是绿的。
    expect(runtimeScriptOf(html)).toMatch(/parseFloat\(inp\.getAttribute\('data-min'\)\)/)
    expect(runtimeScriptOf(html)).toMatch(/parseFloat\(inp\.getAttribute\('data-max'\)\)/)
    // 作者定的默认值**不写进 `value`**：那一格是读者状态，由运行时按 `selection` 拨上去
    expect(item).not.toContain('value="300"')
    // 反向：一份报表里没有一格在算这个指标 → 拨了没反应，整条不出（不是画出来装样子）
    expect(html).not.toContain('data-filter="f_3"')
  })

  it('迷你趋势（T9）：重画那一格换套日期维度再归并一次，四个面读的是同一份结果', () => {
    // 与上一条同一个理由：首屏那份正文是生成期按判据画好的，读者拨一下筛选器走的是**内联出去
    // 的那段 JS**。那边少一句的表现是「一拨筛选器，那条小折线就没了」——首屏看着完全正常。
    const html = snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS })
    // 1) 那次归并**整段**内联（不是只剩个名字的桩）：少内联一次 = 拨一下筛选器整段 ReferenceError,
    //    连首屏那张卡一起带下去
    expect(html).toContain(sparkSeries.toString())
    // 2) 判据与首屏同一条（配了 `spark` 才画），且算的是**第三次归并**、不是第三条查询
    expect(html).toMatch(/if \(comp\.type === 'kpi' && comp\.spark && comp\.spark\.dimension\)/)
    expect(html).toMatch(/spark = sparkSeries\(reduceComponent, cube\.header, cube\.cols, comp\.id, sel, drill\);/)
    // 3) 归并出来那一份挂在结果的 `spark` 键上：三个渲染面（快照 / 画布 / PNG）都从这一处读，
    //    挂错名字的表现是「线在某些面上有、某些面上没有」
    expect(html).toMatch(/subtotals: subtotals, spark: spark, share: share, pivotTotals: pivotTotals \};/)
  })

  it('日期显示格式（A5）：`dateText` 家族整段内联进渲染那一段（漏一个的症状是静默的）', () => {
    // §0.4 纪律 1：`tableRenderRows` / `kpiHtml` 是**整段源码**进产物的，它们调谁就得把谁也带上。
    // 漏一个的表现不是报错而是**静默**：那一格留着生成期画好的静态正文，看着像数据没刷新；
    // 而首屏正文是生成期画好的，所以只有「拨一下筛选器」那条路才会踩到——本文件这一层正是
    // 唯一能在 CI 上抓住它的地方（另一处在 `report-cell.spec.ts` 的 BUNDLED 对账）。
    // 五个名字逐个钉：漏的是哪一个决定了症状（`cellTextOf` 漏了整张表哑、`dateText` 漏了
    // 日期格回落到原样），只断言其中一个的话另外几个漏了照样绿。
    const rt = cellRuntimeScriptOf(snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS }))
    // 先确认那一段真抠出来了：抠不到时它是空串，下面几条会一起红，但红在这句上看得最明白
    expect(rt).toContain('globalThis.__spCell')
    for (const fn of [dateText, dateFormatOf, dateFormatList, cellTextOf, cellText]) {
      expect(rt, `内联名单里少了 ${fn.name}`).toContain(fn.toString())
    }
  })

  it('透视（A2）：`tableHtml` · `tableRenderRows` · `pivotValues` 都在渲染那一段里，且真的接上了', () => {
    // 与上一条同一个理由（§0.4 纪律 1）：表头两行是内联出去那份 `tableHtml` 画的、折法是
    // 内联出去那份 `pivotValues` 算的。漏一个的症状同样是**静默**的——产物里那一格留着生成期
    // 画好的静态表头，看着像数据没刷新，只有拨一下筛选器那条路才踩到。
    const rt = cellRuntimeScriptOf(snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS }))
    expect(rt).toContain('globalThis.__spCell')
    // `tableHtml` 没导出（它是块内函数），所以这一句按源码里的声明形式钉
    expect(rt, '内联名单里少了 tableHtml').toContain('var tableHtml =')
    for (const fn of [tableRenderRows, pivotValues]) {
      expect(rt, `内联名单里少了 ${fn.name}`).toContain(fn.toString())
    }
    // **只在名单里还不够**：`stampRows` 得真按同一份折叠算行模型。少了这一折，产物里表头变了
    // 而**行还是按平表算的**——列数对不上，多出来的格子整片错位（下钻高亮也跟着错行）。
    // 这一句在**另一段**里找：`stampRows` 属于消费 cube 的那一段（它从 `CELL` 上取函数），
    // 而上面那几个名字在卡片渲染器那一段里（两段是两个 `<script>`）
    const rt2 = runtimeScriptOf(snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS }))
    // 第三参就是上面那个 `var TOTALS`（合计那一句文案）：少了它，折完最右那一组不长——
    // 而那正是「拨一下筛选器合计列没了」这个症状，或者更坏：长出来了但表头是空的
    expect(rt2).toContain('CELL.pivotValues(comp, CELL.visibleTableValues(comp, result), TOTALS)')
    // **列合计那次归并也要在重画这一段里**（§22.2）：与 `totals`/`subtotals`/`spark`/`share`
    // 那四条同一个位置、同一条判据——漏了它，拨一下筛选器最右那一组就没了
    expect(rt2).toContain('cubePivotTotalsFor(reduceComponent, cube.header, cube.cols, comp.id,')
    expect(rt2).toContain('pivotTotals: pivotTotals')
  })

  it('高亮（D1.2）：三档分派、热点、行上的值都接上了——漏一处是「点了没反应」', () => {
    // 这一条钉的是 D1.2 的**接线**，四处各漏一样就是一个不同的静默症状：
    // - `modeOf` 不认第三档 → 配了 `select` 的卡被当成 `drill`（点下去开容器，而不是高亮）；
    // - `hitCell` 少那一支 → 点了什么都不发生；
    // - `hotAt` 少那一半 → 鼠标不变手型，读者以为它不能点；
    // - `stampRows` 那一句少 `canSelect` → 表行上一个值都没盖，**点了没反应**（与 T10 同一个坑：
    //   那张表可能压根没有阶梯，而判据当时只看 `view.drill`）。
    const rt = runtimeScriptOf(snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS }))
    expect(rt).toContain('function paintCard(')
    expect(rt).toContain("m === 'narrow' || m === 'select' ? m : 'drill'")
    expect(rt).toMatch(/else if \(canSelect\(comp\)\) selectInto\(comp, value\)/)
    // D2.2 起这两句各多认一档（跳转）——`hotAt` 与表行盖值那两个出口都得带上它，
    // 漏了的症状与上面那两条同款：**点了没反应**
    expect(rt).toMatch(/if \(canNarrow\(comp\) \|\| canSelect\(comp\) \|\| canJump\(comp\)\) return true/)
    expect(rt).toMatch(/drillable \|\| canNarrow\(comp\) \|\| canSelect\(comp\) \|\| canJump\(comp\)/)
    // 撤掉那一路也得在：`clearPick` 挂在「点空白」那一支上，少一句读者就撤不掉高亮
    expect(rt).toContain('function clearPick(')
    expect(rt).toMatch(/clearPick\(\);\s*\n\s*closeBox\(\)/)
  })

  it('明细卡（§22.4）：重画那一趟认得出它、谓词整段内联、导出那一刻的选择另存一份', () => {
    // 这一条钉的是 §22.4 的**接线**，四处各漏一样就是一个不同的静默症状：
    // - `redraw` 那一支少写、或写到 `var cube = cubes[sid];` **之后** → 明细卡永远轮不到重画
    //   （明细不进 cube，`report_cube._is_detail`），症状是「读者拨筛选器、明细表纹丝不动」——
    //   与这一轮之前一模一样，看不出是漏写；
    // - 抽屉那一支（`fillCard`）少写 → 画布上那块对、点开抽屉看细节却是旧的，同一份数据两个说法；
    // - `detailRows` 没进 `inlineFn` 名单 → 那一格抛 `ReferenceError` 被 `try` 吞掉，留下的是
    //   **生成期画好的静态正文**，看着像数据没刷新（§0.4 纪律 1 那个老陷阱）；
    // - `BAKED` 不是深拷的那一份 → 「读者这一拨算不算收窄」拿运行态跟自己比，恒真，
    //   于是它每次都重算——含首屏那一次，正好把「没写 default 的报表」算成空表。
    const out = snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS })
    const rt = runtimeScriptOf(out)
    expect(rt).toContain('function paintDetail(')
    expect(rt).toContain(detailRows.toString())
    expect(rt).toContain('var BAKED = JSON.parse(JSON.stringify(selection));')
    expect(rt).toContain('detailRows(res, reportNow().filters, sel, BAKED)')
    // 两条出口各一句：`redraw` 一条（`comp.id`）、抽屉一条（`id`）
    expect(rt).toContain('if (DETAILS.indexOf(comp.id) >= 0) {')
    expect(rt).toContain('if (DETAILS.indexOf(id) >= 0) {')
    // `sel` 与别的卡**同一处算**（`contextOf`）：明细卡不另开一路取选择
    expect(rt).toContain("paintDetail(comp, '', contextOf(comp, sid, -1).sel)")
    // **顺序也是判据**：这一支必须紧挨在那串 cube 判据**之前**。不能用两处 `indexOf` 比大小——
    // `var cube = cubes[sid];` 在别处还有两句（`paintCard` 与抽屉那一支），全局第一个命中在它前面；
    // 反过来看「这一支之后紧接着就是 cube 那两句」才说明它真站在那道 `continue` 之前。
    const at = rt.indexOf('DETAILS.indexOf(comp.id)')
    expect(rt.slice(at, at + 400)).toContain('var cube = cubes[sid];')
    // 名单是**生成期烘的**——判据只有 `report-design.isDetail` 一处，所以这里连真值一起钉
    expect(detailIdsOf(filtered())).toEqual([])
    const doc = filtered()
    const c = doc.pages[0].components[0]
    c.data = { ...c.data, query: { mode: 'detail' } }
    expect(detailIdsOf(doc)).toEqual(['c_1'])
  })

  it('高亮（D1.3）：图那一档真把 `pick` 递到了 `chartOption` 上', () => {
    // 这一条钉的是 D1.3 的**最后一米**：`withPick` 那一整套（`report-chart.ts`）在单测里逐字验过，
    // 但它是**另一段源码**里的事——产物 runtime 这边的调用少写一个 `pick`，整套东西就全是死代码，
    // 症状是「点一格，图一点反应都没有」，而 `report-chart.spec.ts` 那几条照样全绿。
    const rt = runtimeScriptOf(snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS }))
    expect(rt).toContain('CELL.chartOption(comp, result, THEME, L.locale, { drill: true, pick: pick })')
    // 静态首屏那一份**不传** pick（生成期还没有选中态）；PNG/PDF 那条路也不传。
    // 所以带 pick 的调用**只有这几处**——多一处就有一处会漂。**两处**是 2026-10-13 起的定数：
    // 图表卡一处，加上「图表 + 明细表」的图那半（`chart_table`）一处——两处都带 `pick`，
    // 少一处就是「那张卡点一格，图一点反应都没有」。
    expect(rt.match(/CELL\.chartOption\(comp, result, THEME, L\.locale, \{ drill: true, pick: pick \}\)/g)).toHaveLength(2)
  })

  it('高亮（D1.4）：数据卡那一档真把 `pick` 递到了 `cellBodyHtml` 上，且只有这一处', () => {
    // 与上一条同一个位置（D1.3 的最后一米在 `chartOption` 上，这一条在 `cellBodyHtml` 上）：
    // 三族的标记在 `report-cell.spec.ts` 里逐字验过，但产物 runtime 这边的调用少写一个 `pick`，
    // 那三族就一个标记都不出——症状是「点表格里的格子，什么都没发生」。
    const rt = runtimeScriptOf(snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS }))
    // 末位那个 `slot`（2026-10-13）：图表 + 明细表那半的容器键要带落点后缀，别的卡递空串。
    // 落点后缀那件事本身不在这里验（它属 `report-cell.spec.ts` … 那一族的容器键），这里只钉
    // 「这一句还是那十五个实参、顺序没动」。
    expect(rt).toContain('SEARCH, SEARCH_NONE, pick, L.rowsTotal, L.pageSize, slot)')
    // 生成期那一份（`report-export.ts` 里那个 `cellBodyHtml(...)`）不在这一段里，PNG/PDF 也不传
    expect(rt.match(/CELL\.cellBodyHtml\(/g)).toHaveLength(1)
    // 样式那三条也得在产物里（`baseCss`）：**标记加上了而 CSS 没进去**的话，屏幕上一点变化都没有
    // ——那是最像「功能没做」的一种静默失败（标记在 DOM 里躺着，肉眼看不见）。
    expect(withCube).toContain('.pick-fade td, .pick-fade .kpi-label, .pick-fade .kpi-value, .pick-fade .kpi-rate, .pick-fade .kpi-share, .pick-fade .kpi-spark')
    expect(withCube).toContain('.pick-fade tr[data-pick] > td { opacity: 1; }')
    expect(withCube).toContain('.pick-fade td[data-pick], .pick-fade .kpi-value[data-pick]')
  })

  it('高亮（D1.4）：表停在第几页活过一次高亮重画（别的重画照旧回第一页）', () => {
    // 读者在第 3 页上点一格，那张表不该被推回第一页——「点之前在第几页，点完还在第几页」。
    // 而换筛选器 / 下钻 / 换主题那几条路照旧回第一页：那时行集整个换了，第 3 页早已不是他看的
    // 那几行（同 `initTables` 里排序那一条）。三句缺一句就是这个功能坏掉的一种形态：
    // 少了①或②是「点一格跳回第一页」，少了③是「拨一下筛选器停在半中间」。
    const rt = runtimeScriptOf(snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS }))
    // ① 翻页时把页号记在**卡片格**上（表节点下一次重画整个换掉，挂在它上面的 `__spPager` 随之消失）
    expect(rt).toMatch(/host\.__spPage = cur/)
    // ② 新表的起始页取那个记号（缺省 1）
    expect(rt).toMatch(/table\.closest\('\[data-cell\]'\) \|\| \{\}\)\.__spPage \|\| 1/)
    // ③ 整篇重画开头把它抹掉——这一句就是「别的重画照旧回第一页」的落点
    expect(rt).toMatch(/querySelectorAll\('\[data-cell\]'\)[\s\S]{0,90}delete el\.__spPage/)
  })

  it('高亮（D1.4 补）：KPI 与对比卡也有热点——盖值的分派、三处委托、`__spCell` 上的取列器', () => {
    // 这两族在 D1.4 当时**一个热点都没有**：`stampRows` 只在 `comp.type === 'table'` 时才被调，
    // 而委托判据是 `tr.__spDrill !== undefined`——KPI 卡里根本没有 `tr`，那条路它一辈子走不到。
    // 而成品上看不出来：`data-pick` 那一套（`report-cell`）逐字验过、全绿，只是**没人调它**。
    // 四处各漏一样是一个不同的静默症状：
    // - 分派少一句 → 那两族不盖值；
    // - 委托少 `!tr && …` 那一支 → 值盖上了、点下去没反应；
    // - 容器与画布只补一处 → 「抽屉里那张 KPI 点了没反应」；
    // - `splitColumns` 不挂 `__spCell` → 产物里 `CELL.splitColumns is not a function`，
    //   整篇重画抛在首帧之后（首帧是生成期画好的，看不出来）。
    // §22.10 G1（2026-09-28）再加一条：对比卡的取值点从**行**挪到**标签那一格**，
    // 于是「点得动」这条链上多了一处委托（`td.__spDrill`，容器与画布各一条）——
    // 漏了的症状与上面第二条同款：值盖上了（在 `td` 上）、点下去没反应。
    const out = withCube
    const rt = runtimeScriptOf(out)
    // ① 分派：三条支线，一条都不能少（表那一支原样在下）
    expect(rt).toContain("if (comp.type === 'compare') { stampCompareRows(box, comp, result, slot); return }")
    expect(rt).toContain("if (comp.type === 'kpi') { stampKpiRow(box, comp, result, slot); return }")
    expect(rt).toContain('var table = box.querySelector')
    // ② 调用点：**三条各写各的**（各自的判据不同，见 `paintInto` 那段）。对比卡 2026-09-28
    //    （§22.10 G1）从「只认 `select`」放开成四档全开——行标签那一格成了取值点；
    //    KPI **仍旧只认 `select`**：它没有行，点它收窄等于把整份源锁成一个值。
    expect(rt).toContain(
      "else if (comp.type === 'compare' && (canDrill(comp) || canNarrow(comp) || canSelect(comp) || canJump(comp))) stampRows(el, comp, result, slot);",
    )
    expect(rt).toContain("else if (comp.type === 'kpi' && canSelect(comp)) stampRows(el, comp, result, slot);")
    // ③ 三处委托：`!tr` / `!dtr` 是判据的一部分。表走**行**那一支、KPI 走「连行都没有」那一支，
    //    对比卡走**标签那一格**那一支（§22.10 G1）——四个落点各认各的节点
    //    （点表头、点分页键、点对比卡上的数值格都不该当点击）。
    expect(rt).toContain("if (!dtr && dbox && dbox.__spDrill !== undefined) {")
    expect(rt).toContain("if (!tr && cellBox && cellBox.__spDrill !== undefined) {")
    expect(rt).toContain("if (dtd && dbox && dtd.__spDrill !== undefined) {")
    expect(rt).toContain("if (ctd && cellBox && ctd.__spDrill !== undefined) {")
    // ④ 取列器挂上了（`report-cell.ts` 的 `globalThis.__spCell`）
    expect(cellRuntimeScriptOf(out)).toMatch(/splitColumns: splitColumns[,}]/)
  })

  it('高亮（D1.4 补）：把 `stampRows` 那一段真跑一遍——三族的配对与两条闸', () => {
    // **为什么非跑不可**：这一条正是 D1.8 那条铁判据逼出来的教训——上面那条接线断言当时全绿，
    // 而产品里 KPI 与对比卡根本点不动。接线对不代表跑起来对，所以这里把产物里那三个函数原样
    // 抠出来执行（不另 import 一份：另拿一份的话，将来漏内联了这条照样绿）。
    const rt = runtimeScriptOf(withCube)
    const from = rt.indexOf('function stampRows(')
    const to = rt.indexOf('function paintCard(')
    expect(from).toBeGreaterThan(-1)
    expect(to).toBeGreaterThan(from)
    const CELL = {
      // 表那一支要用的四个（这里只钉「分派之后表照旧工作」，折叠与分页本身另有专门用例）
      pivotValues: (_c: unknown, v: unknown) => v,
      visibleTableValues: (_c: unknown, r: unknown) => r,
      tableRenderRows: (v: { rows: unknown[][] }) => v.rows.map((_, i) => ({ kind: 'data', index: i })),
      // 与产物里那一份同源（`report-chart.ts` 的 `splitColumns`）
      splitColumns: (r: DatasetQueryResult) => {
        const dims: number[] = []
        ;(r.columns ?? []).forEach((c, i) => {
          if (c.role === 'dimension') dims.push(i)
        })
        return { cols: r.columns ?? [], dims, measures: [], rows: r.rows }
      },
      // 同上：拿真函数而不是再写一遍（`compareModel` 里那个 `ri` 是这一条要验的东西，
      // 自己写一遍桩等于把被测物换成了桩）
      compareModel,
    }
    /** 当前这一级的维度名（产物里 `layerOf` 现算）。**这个桩是可变的**：解耦之后「起点不是第一列」
     *  那一支要靠它才验得到——默认 `null` = 非 cube 的产物（`VIEWS` 里没有这台卡），回退第一维列。 */
    let drillName: string | null = null
    const layerOf = () => (drillName ? { name: drillName } : null)
    const stamp = new Function(
      'CELL',
      'hotAt',
      'SUBTOTAL',
      'TOTALS',
      'layerOf',
      'CMP',
      `${rt.slice(from, to)}; return stampRows;`,
    ) as (cell: unknown, hot: () => boolean, sub: unknown, tot: unknown, at: () => unknown, cmp: unknown) => (box: unknown, comp: unknown, result: unknown, slot: string) => void

    /** 一格。对比卡的取值点盖在**标签那一格**上（§22.10 G1），所以要有一个 `cells` 数组；
     *  表那一支只认**行**上的 `__spDrill`、根本不看 `cells`——两族共用这一份假表格。 */
    const cell = () => ({ __spDrill: undefined as { v: unknown } | undefined, style: { cursor: '' } })
    const tr = () => ({ __spDrill: undefined as { v: unknown } | undefined, cells: [cell(), cell()], style: { cursor: '' } })
    const tableOf = (n: number) => {
      const rows = Array.from({ length: n }, tr)
      return { style: { cursor: '' }, tBodies: [{ rows }] }
    }
    const boxOf = (table?: unknown) => ({
      __spDrill: undefined as { v: unknown } | undefined,
      style: { cursor: '' },
      querySelector: (s: string) => (s === 'table' ? (table ?? null) : null),
    })

    // **起点不是第一列**（2026-09-26 解耦）：行上盖的必须是**起点那一列**的值——盖成第一维的话
    // 「点一行」锁的是 A 列的值、而过滤条件写的是 B 列，屏幕上一点异常都看不出来（数字照样出）。
    drillName = '产品类别'
    const wide: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '客户名称', role: 'dimension' },
        { name: '产品类别', role: 'dimension' },
        { name: '销售金额合计', role: 'measure' },
      ],
      rows: [['甲公司', '服饰', 10], ['乙公司', '食品', 20]],
      rowCount: 2,
    }
    // 标签盒（产物里那份是本语言的文案）只影响印出来的字，不影响配对，这里给 `undefined`
    // 让它落到源语言那一份
    const on = () => stamp(CELL, () => true, undefined, undefined, layerOf, undefined)
    const wideBox = boxOf(tableOf(2))
    on()(wideBox, { type: 'table' }, wide, '')
    expect((wideBox.querySelector('table') as ReturnType<typeof tableOf>).tBodies[0].rows.map((r) => r.__spDrill?.v)).toEqual(['服饰', '食品'])
    // 级名在这张表里找不到（老产物、或起点那一列被删了）→ **回退第一维列**，那是解耦之前的行为
    drillName = '没有这一列'
    const fbBox = boxOf(tableOf(2))
    on()(fbBox, { type: 'table' }, wide, '')
    expect((fbBox.querySelector('table') as ReturnType<typeof tableOf>).tBodies[0].rows.map((r) => r.__spDrill?.v)).toEqual(['甲公司', '乙公司'])
    drillName = null

    // 对比卡（§22.10 G1）：值盖在**标签那一格**上（第 0 格），取**原始行**的首维。取一个
    // 「画出来会变样」的值当反例（标签是多维接出来的 `华东 · 1月`，拿它去比一个都命不中）
    // ——所以这里认原始值。
    const cmpResult: DatasetQueryResult = {
      ok: true,
      columns: [
        { name: '区域', role: 'dimension' },
        { name: '本期', role: 'measure' },
      ],
      rows: [
        ['华东', 1],
        ['华南', 2],
        ['华北', 3],
      ],
      rowCount: 3,
    }
    const hot = stamp(CELL, () => true, undefined, undefined, layerOf, undefined)
    const cmpBox = boxOf(tableOf(3))
    hot(cmpBox, { type: 'compare' }, cmpResult, '')
    const cmpTable = cmpBox.querySelector('table') as ReturnType<typeof tableOf>
    expect(cmpTable.tBodies[0].rows.map((r) => r.cells[0].__spDrill?.v)).toEqual(['华东', '华南', '华北'])
    // **只点标签那一格有效**：数值那几格一个值都没盖、光标也不竖
    // （它们是这一行的数，不是这一行的身份——点了不做事）。
    expect(cmpTable.tBodies[0].rows.every((r) => r.cells[1].__spDrill === undefined)).toBe(true)
    expect(cmpTable.tBodies[0].rows.map((r) => r.cells[1].style.cursor)).toEqual(['', '', ''])
    // 指针只给盖了值的那一格（表那一支给的是整张表；这一族给到格）
    expect(cmpTable.tBodies[0].rows.map((r) => r.cells[0].style.cursor)).toEqual(['pointer', 'pointer', 'pointer'])
    expect(cmpTable.style.cursor).toBe('')

    // **行数对不上就一个都不盖**：那时错位盖上去的是**别行**的值，而屏幕上一点异常都看不出来。
    // 一行不剩时产物里仍有一行 `colspan` 的占位（「无匹配数据」）——那行也走这一条（0 ≠ 1）。
    const shortBox = boxOf(tableOf(2))
    hot(shortBox, { type: 'compare' }, cmpResult, '')
    expect((shortBox.querySelector('table') as ReturnType<typeof tableOf>).tBodies[0].rows.every((r) => r.cells[0].__spDrill === undefined)).toBe(true)
    const emptyCmp = boxOf(tableOf(1))
    hot(emptyCmp, { type: 'compare' }, { ...cmpResult, rows: [] }, '')
    expect((emptyCmp.querySelector('table') as ReturnType<typeof tableOf>).tBodies[0].rows[0].cells[0].__spDrill).toBeUndefined()
    // 与表那一支**同源**（§22.10 G1）：起点不是第一列时盖的是**起点那一列**的值
    drillName = '产品类别'
    const wideCmp = boxOf(tableOf(2))
    hot(wideCmp, { type: 'compare' }, wide, '')
    expect((wideCmp.querySelector('table') as ReturnType<typeof tableOf>).tBodies[0].rows.map((r) => r.cells[0].__spDrill?.v)).toEqual(['服饰', '食品'])
    drillName = null

    // §22.10 G2：作者配过排序之后，**画出来的第 i 行不再是原始第 i 行**——盖的必须是那一行自己的
    // 值（按行里那个 `ri` 回原始行取）。拿画出来的位次去查原始行的话，点「华北」锁的是「华东」，
    // 屏幕上一点异常都看不出来（数字照样出、高亮照样有）。
    const byDesc = { type: 'compare', compare: { baseline: 'none', sort: { by: 'cur', dir: 'desc' } } }
    const sortBox = boxOf(tableOf(3))
    stamp(CELL, () => true, undefined, undefined, layerOf, undefined)(sortBox, byDesc, cmpResult, '')
    expect((sortBox.querySelector('table') as ReturnType<typeof tableOf>).tBodies[0].rows.map((r) => r.cells[0].__spDrill?.v)).toEqual([
      '华北',
      '华南',
      '华东',
    ])
    // 只看前 N：截断之后 `<tr>` 也只剩那么多（两处各改一次才配得上），盖的是留下来的那几行
    const topBox = boxOf(tableOf(2))
    stamp(CELL, () => true, undefined, undefined, layerOf, undefined)(topBox, { type: 'compare', compare: { baseline: 'none', top: 2 } }, cmpResult, '')
    expect((topBox.querySelector('table') as ReturnType<typeof tableOf>).tBodies[0].rows.map((r) => r.cells[0].__spDrill?.v)).toEqual(['华东', '华南'])

    // KPI：没有行，值盖在**卡片格自己**身上（委托那一支据此认它）
    const kpiBox = boxOf()
    hot(kpiBox, { type: 'kpi' }, cmpResult, '')
    expect(kpiBox.__spDrill).toEqual({ v: '华东' })
    expect(kpiBox.style.cursor).toBe('pointer')
    // 没有维度列就没有可标的取值（单指标汇总卡）——不盖，于是点了没反应，
    // 与它上面那个数本来就没有「哪一行的取值」可言是同一件事
    const noDim: DatasetQueryResult = { ok: true, columns: [{ name: '销售金额合计', role: 'measure' }], rows: [[600]], rowCount: 1 }
    const plainBox = boxOf()
    hot(plainBox, { type: 'kpi' }, noDim, '')
    expect(plainBox.__spDrill).toBeUndefined()
    // 对比卡同理：没有分组维度就没有标签列（`compareModel` 不拼 `label`），一个值都不盖
    // ——整张卡点了没反应，与「它本来就没有哪一格是可点的取值」是同一件事
    const noDimCmp = boxOf(tableOf(1))
    hot(noDimCmp, { type: 'compare' }, noDim, '')
    expect((noDimCmp.querySelector('table') as ReturnType<typeof tableOf>).tBodies[0].rows[0].cells[0].__spDrill).toBeUndefined()
    // 一行都没有（空结果）同样不盖
    const emptyBox = boxOf()
    hot(emptyBox, { type: 'kpi' }, { ...cmpResult, rows: [] }, '')
    expect(emptyBox.__spDrill).toBeUndefined()

    // 表那一支**照旧**（分派不能把原来那条路挤掉）：行上盖的是折叠后那份的首维
    const tblBox = boxOf(tableOf(2))
    hot(tblBox, { type: 'table' }, RESULT, '')
    expect((tblBox.querySelector('table') as ReturnType<typeof tableOf>).tBodies[0].rows.map((r) => r.__spDrill?.v)).toEqual(['华东', '华南'])
    // 到底了（不算热点）就把指针收回：那时按下去没有反应，光标却还竖着，比不给更糟
    const coldBox = boxOf(tableOf(2))
    stamp(CELL, () => false, undefined, undefined, layerOf, undefined)(coldBox, { type: 'table' }, RESULT, '')
    expect((coldBox.querySelector('table') as ReturnType<typeof tableOf>).style.cursor).toBe('')
    // 对比卡同理（这是新那一族里**唯一**一处写光标的地方，漏了「收回」就永远竖着）
    const coldCmp = boxOf(tableOf(2))
    stamp(CELL, () => false, undefined, undefined, layerOf, undefined)(coldCmp, { type: 'compare' }, cmpResult, '')
    expect((coldCmp.querySelector('table') as ReturnType<typeof tableOf>).tBodies[0].rows.map((r) => r.cells[0].style.cursor)).toEqual(['', ''])
  })

  it('高亮（D1.5）：`scope:\'source\'` 认同源同列——同源两张各标自己那一格，异源 / 异列一个都不标', () => {
    // **还是跑真代码**（D1.8 的教训：接线对不代表跑起来对）。抠产物里那一份 `drillOf` 与
    // `pickFor` 出来执行，`cubeDimGrain` 取产物里**内联的那一份**（`var cubeDimGrain = …`），
    // 于是这条同时钉住「它真被内联进去、且这两个函数真在用它」。
    // `paramsOf` / `PATH` / `inPlaceDepth` 是下钻那一路的既有件，当参数递进来（各自的取值另有用例）。
    const rt = runtimeScriptOf(withCube)
    const src = [
      fnSrcOf(rt, 'drillOf'),
      fnSrcOf(rt, 'contextOf'),
      fnSrcOf(rt, 'pickFor'),
      varSrcOf(rt, 'cubeDimGrain'),
    ].join('\n')
    // 阳性对照：抠不到时下面整条会**空转着绿**（`new Function` 里没有这两个名字，调用当场炸，
    // 所以真抠不到是炸不是绿；但把三处断言写出来，改切点的人立刻知道自己在动什么）
    expect(src).toContain('function drillOf(')
    expect(src).toContain('function contextOf(')
    expect(src).toContain('function pickFor(')
    expect(src).toContain('function cubeDimGrain(')

    const SID = '数据'
    const view = (dims: number[], dimNames: string[], drill?: CubeView['drill']): CubeView => ({
      dims,
      dimNames,
      measures: ['销售金额'],
      trees: [],
      static: {},
      sort: [],
      limit: 0,
      ...(drill ? { drill } : {}),
    })
    /** 一张卡：`pickFor` 只读 `id` 与 `selectStyle` 两处，别的字段在这里摆了也无用。 */
    const CARD = (id: string, scope?: 'card' | 'source') => ({ id, ...(scope ? { selectStyle: { scope } } : {}) })
    const VIEWS: Record<string, CubeView> = {
      c_a: view([0], ['区域']), // 发起卡：行轴头一列 = 第 0 列
      c_b: view([0], ['区域']), // 同源同列 → **要标**（发起卡自己也标，与联动的 `from` 正相反）
      c_c: view([1], ['订单日期月']), // 同源、**换了一列** → 不标
      c_e: view([2], ['订单日期']), // 下面那一对名字**一模一样**、列号不同
      c_f: view([3], ['订单日期']),
      c_h: view([0, 1], ['区域', '订单日期月'], { grain: [0, 1], names: ['区域', '订单日期月'] }),
      c_h2: view([0, 1], ['区域', '订单日期月'], { grain: [0, 1], names: ['区域', '订单日期月'] }),
    }
    const OTHER = '另一份源'
    const SIDS: Record<string, string> = {
      c_a: SID,
      c_b: SID,
      c_c: SID,
      c_e: SID,
      c_f: SID,
      c_h: SID,
      c_h2: SID,
      c_other: OTHER,
      c_other2: OTHER,
    }
    VIEWS.c_other = view([0], ['区域']) // 异源、列号与发起卡**逐位相同**——照样不标
    VIEWS.c_other2 = view([0], ['区域'])
    const PATH: Record<string, string[]> = {}
    const PICK: Record<string, unknown> = {}
    const built = new Function(
      'PICK',
      'VIEWS',
      'PATH',
      'selection',
      'paramsOf',
      'inPlaceDepth',
      'cubeDimGrain',
      `${src}; return { drillOf: drillOf, pickFor: pickFor };`,
    )(
      PICK,
      VIEWS,
      PATH,
      {},
      () => ({ click: true, filters: true, path: true }),
      // 只有 `c_h` / `c_h2` 在下钻里（下面那一条要证 `drill` 真被递进了 `cubeDimGrain`）
      (comp: { id: string }) => (comp.id === 'c_h' || comp.id === 'c_h2' ? 1 : 0),
      cubeDimGrain,
    ) as { drillOf: (c: unknown, sid: string, frozen: number) => unknown; pickFor: (c: unknown, sid: string, e: unknown, d: unknown) => unknown }
    /** 与生产同一条路：**`sid` 取这张卡自己那一份源**（`SIDS[comp.id]`——`repaintPick` 与
     *  `contextOf` 的每个调用点都是这么传的），选中态从 `PICK[sid]` 取，`drill` 由 `drillOf` 现算。 */
    const entryOf = (id: string): unknown => {
      const sid = SIDS[id]
      const comp = CARD(id, 'source')
      return built.pickFor(comp, sid, undefined, built.drillOf(comp, sid, -1))
    }

    PICK[SID] = { gi: 0, value: '华东', from: 'c_a', name: '区域' }
    // 同源同列两张都标（`c_a` 是发起卡、`c_b` 只是同列）
    expect(entryOf('c_a')).toEqual(PICK[SID])
    expect(entryOf('c_b')).toEqual(PICK[SID])
    // **异列不标**：同一份源上行轴头一列不是第 0 列，那一格本来就没有「华东」可言
    expect(entryOf('c_c')).toBeUndefined()
    // **异源不标**：`PICK` 按源存。两份源上各标一格，两边各看各的——这条比「另一份源上没有选中态」
    // 强：它同时证明 `数据` 那一条**没有漏过去**（漏过去的话 `c_other` 收到的会是 `from:'c_a'`）。
    PICK[OTHER] = { gi: 0, value: '华东', from: 'c_other2', name: '区域' }
    expect(entryOf('c_other')).toEqual(PICK[OTHER])
    expect(entryOf('c_b')).toEqual(PICK[SID])
    // **没写 `scope` 的（缺省 `'card'`）不跟着标**——这一档就是「只强调本卡这一格」
    expect(built.pickFor(CARD('c_b'), SID, undefined, undefined)).toBeUndefined()

    // **同一物理列的两种粒度、名字一模一样**：按名字认会把 `c_e` 一起标上（它那一格没有「4 月」），
    // 所以这一条就是「比列号、不比列名」的证据。
    PICK[SID] = { gi: 3, value: '2026-04-01T00:00:00', from: 'c_f', name: '订单日期' }
    expect(entryOf('c_e')).toBeUndefined()
    expect(entryOf('c_f')).toEqual(PICK[SID])

    // **下钻那一截真被用上了**：`c_h` 轴上有两列（`dims: [0, 1]`），而它在阶梯上走到第 1 级
    // （`inPlaceDepth` 那一支给 1）→ 行轴头一列是**第 1 列**，不是第 0 列。
    // 断言落在**跟着标的那一张**（`c_h2`）上——发起卡自己那一支在 `pickFor` 第一行就返回了，
    // 拿它验等于没验（这一条当场就漏过一次：把 `drill` 换成 `undefined` 时全绿）。
    PICK[SID] = { gi: 1, value: '2026-01-01T00:00:00', from: 'c_h', name: '订单日期月' }
    PATH[SID] = ['华东'] // `drillOf` 要有路径才给得出 `drill`
    expect(entryOf('c_h2')).toEqual(PICK[SID])
    // 同一份源、**没在下钻里**的卡（`c_b` 头一列还是第 0 列）不跟着标
    expect(entryOf('c_b')).toBeUndefined()
  })

  it('高亮（D1.5）闸·风险：跨卡那一下**只重画该重画的**——整篇 `redraw()` 是「点一下整页跳了一下」', () => {
    // 方案里点名的风险：`scope:'source'` 是**跨卡**行为，而「谁该重画」这件事第一次出现在
    // 高亮这条通道上。整篇重画会把别的卡的滚动位置、表的当前页、表内搜索词全推回初始态。
    // 所以这里把真 `repaintPick` 抠出来跑，断言的正是**画了哪几张**。
    const rt = runtimeScriptOf(withCube)
    const src = [
      // 窗口标题栏筛选器的作用域：`contextOf` 里那句 `scopeSel` 得在（它是那段的一部分）。
      // **那张表在这儿给个空表就够**——这一条判的是「高亮只重画该重画的」，与作用域无关；
      // 作用域本身另有一组（`panelScopesOf` / `scopedSelection`）。
      fnSrcOf(rt, 'scopeSel'),
      'var PANEL_SCOPES = {};',
      fnSrcOf(rt, 'drillOf'),
      fnSrcOf(rt, 'contextOf'),
      fnSrcOf(rt, 'pickFor'),
      fnSrcOf(rt, 'repaintPick'),
      varSrcOf(rt, 'cubeDimGrain'),
    ].join('\n')
    expect(src).toContain('function repaintPick(')

    const SID = '数据'
    const view = (dims: number[], dimNames: string[]): CubeView => ({
      dims,
      dimNames,
      measures: ['销售金额'],
      trees: [],
      static: {},
      sort: [],
      limit: 0,
    })
    const VIEWS: Record<string, CubeView> = {
      c_a: view([0], ['区域']),
      c_b: view([0], ['区域']), // 同源同列 → 跟着标
      c_c: view([1], ['订单日期月']), // 同源异列 → 不标
      c_d: view([0], ['区域']), // **异源**同列 → 不标（这条就是「别顺手 redraw 整篇」）
      c_e: view([0], ['区域']), // 同源同列但写的是缺省 `'card'` → 不标
    }
    const SIDS: Record<string, string> = { c_a: SID, c_b: SID, c_c: SID, c_d: '另一份源', c_e: SID }
    const COMPS: Record<string, { id: string; selectStyle?: { scope: 'card' | 'source' } }> = {
      c_a: { id: 'c_a', selectStyle: { scope: 'source' } },
      c_b: { id: 'c_b', selectStyle: { scope: 'source' } },
      c_c: { id: 'c_c', selectStyle: { scope: 'source' } },
      c_d: { id: 'c_d', selectStyle: { scope: 'source' } },
      c_e: { id: 'c_e' },
    }
    const painted: string[] = []
    /** 重画时**手上有没有那一格**（`paintCard` 的末位那个 `pick`）——「谁被重画」只答了一半，
     *  另一半是「重画成什么样子」。 */
    const withPick: string[] = []
    let tables = 0
    let extras = 0
    const box = {}
    const PICK: Record<string, unknown> = {}
    const made = new Function(
      'PICK',
      'VIEWS',
      'SIDS',
      'selection',
      'PATH',
      'paramsOf',
      'inPlaceDepth',
      'cubeDimGrain',
      'frozenAt',
      'reportNow',
      'paintCard',
      'initTables',
      'initExtras',
      'boxNow',
      'boxMembers',
      'paintBox',
      `${src}; return repaintPick;`,
    )(
      PICK,
      VIEWS,
      SIDS,
      {},
      {},
      () => ({ click: true, filters: true, path: true }),
      () => 0,
      cubeDimGrain,
      () => -1,
      () => ({ pages: [{ components: Object.values(COMPS) }] }),
      (comp: { id: string }, _sid: string, _slot: string, _v: unknown, _d: unknown, _s: unknown, pick: unknown) => {
        painted.push(comp.id)
        if (pick) withPick.push(comp.id)
      },
      () => {
        tables += 1
      },
      () => {
        extras += 1
      },
      () => box,
      () => ['m1'],
      () => painted.push('__box'),
    ) as (sid: string, before: unknown, after: unknown) => void
    /** 生产里的次序是**先落 `PICK`、再重画**（`selectInto` 末尾那三句），这里照做——
     *  `repaintPick` 里的 `contextOf` 读的正是这一份，落了它才画得出标记。 */
    const step = (before: unknown, after: Record<string, unknown> | null) => {
      if (after) PICK[SID] = after
      else delete PICK[SID]
      painted.length = 0
      withPick.length = 0
      made(SID, before, after)
      return { painted: painted.slice().sort(), withPick: withPick.slice().sort() }
    }

    // ① 点一格（发起卡是 `c_a`，行轴头一列 = 第 0 列）：同源同列两张**各自标出自己那一格**
    const a = { gi: 0, value: '华东', from: 'c_a', name: '区域' }
    expect(step(undefined, a)).toEqual({ painted: ['__box', 'c_a', 'c_b'], withPick: ['c_a', 'c_b'] })
    // ② 换掉（点 `c_c` 那一格，第 1 列）：**新旧两份的并集**——只问新的那份的话，刚才标着的
    //    那些卡会留在标着的样子上（而它们此刻已经不该标了）
    const b = { gi: 1, value: '2026-02-01T00:00:00', from: 'c_c', name: '订单日期月' }
    expect(step(a, b)).toEqual({ painted: ['__box', 'c_a', 'c_b', 'c_c'], withPick: ['c_c'] })
    // ③ 撤掉（点空白）：标着的那些要**画回没有标记的样子**，于是 `withPick` 空
    expect(step(b, null)).toEqual({ painted: ['__box', 'c_c'], withPick: [] })
    // 收尾那三句照旧（换过 innerHTML 的表要重挂排序 / 分页 / 冻列），各一次
    expect([tables, extras]).toEqual([3, 3])
  })

  it('高亮（D1.2）两条红线：`selectInto` 不跑归并、`PICK` 不进归并/掩码的入参', () => {
    // 这两条是 D1 的**全部**风险所在（方案 §1）：把 `PICK` 顺手掺进 `allowMask` / `reduceComponent`
    // 是最省事的写法，而它的症状是**读者点一下数字就变了**——那正是高亮要避免的第一件事。
    // 所以红线写成断言，不只写在注释里（`PICK` 那段注释也在，但注释拦不住任何一次提交）。
    const rt = runtimeScriptOf(snapshotHtml(filtered(), { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: LABELS }))
    // 阳性对照：两个函数真在这一段里。抠不到时 `fnSrcOf` 回空串，下面那条会**空转着绿**
    expect(rt).toContain('function selectInto(')
    expect(rt).toContain('function repaintPick(')
    // ① 高亮那条路上**一次归并都不跑**：`selectInto` 的函数体里不许出现 `reduceComponent`
    //    （它要算的只有「锁哪一列」= `cubeDimGrain`，那一步不碰任何数据）
    const body = fnSrcOf(rt, 'selectInto')
    expect(body.length).toBeGreaterThan(0)
    expect(body).not.toContain('reduceComponent')
    // ② `PICK` 与那两个名字**不许出现在同一行**。红线防的两种写法都必须写成一行
    //    （`reduceComponent(..., PICK[sid])` / `allowMask(..., PICK[sid])`），按行比就够；
    //    另外 `header.pins` 那一处也一并挡上（同一类「顺手接进去」）。
    //    **注释先剔掉再看**：`PICK` 那段与 `contextOf` 那段都明写着「不进 `allowMask`」，
    //    不剔的话这两句自己的说明会被当成违规（红线是**代码**不许写，不是注释不许提）。
    const codeOnly = rt.replace(/\/\*[\s\S]*?\*\//g, '')
    const off = codeOnly
      .split('\n')
      .filter((l) => !/^\s*\/\//.test(l) && /\bPICK\b/.test(l) && /reduceComponent|allowMask|\.pins\b/.test(l))
    expect(off, `PICK 不许进归并/掩码的入参：${off.join(' | ')}`).toEqual([])
    // 阳性对照（反面）：`PICK` 在这一段里**确实存在**——否则上面那条恒真，等于没测
    expect(rt).toMatch(/\bPICK\[sid\]/)
  })

  it('迷你趋势那条线的样式进产物：高度与另外三个面是同一个数', () => {
    // 这条 CSS 是**常量**，没配迷你趋势的产物里也照旧躺着（与 `.kpi-badge` 同一条规矩）；少了它
    // 不是报错，是那张卡上本来该有线的地方空一格——而位图化的 PNG/PDF 那两面更是只有这份 CSS 可依。
    //
    // 数**写在断言里**（不拿 `SPARK.h` 去插值）：这一档的高度就是 `report-cell.SPARK.h`，两处
    // 得逐字相同；拿同一个常量去插值的话，谁在这儿写死一个别的数都测不出来。
    expect(withCube).toContain('.kpi-spark { margin-top: 2px; height: 24px; }')
    expect(withCube).toContain('.kpi-spark svg { display: block; width: 100%; height: 100%; }')
  })

  it('指标卡的版面那几条 CSS：类名是表驱动的，省略号那三条也在（§22.9 S1–S3）', () => {
    // 版面那三档**一律走类名**（`kpiHtml` 一个字号都不写在行内），所以这几条规则一漏，症状是
    // 「屏幕上是对的、导出里退回缺省」——而 PNG / PDF 两面只有这份 CSS 可依，连屏幕都没有。
    //
    // 数**写在断言里**（不拿 `KPI_TIERS` 去插值）：这一档就是那四个数，两处得逐字相同；
    // 拿同一个常量插值的话，谁把这里换成别的数都测不出来。
    expect(withCube).toContain('.kpi.t-body { --kpi-l: 13px; --kpi-v: 28px; --kpi-lift: 4px; }')
    expect(withCube).toContain('.kpi.t-title { --kpi-l: 18px; --kpi-v: 44px; --kpi-lift: 6px; }')
    expect(withCube).toContain('.kpi.v-middle { justify-content: center; }')
    expect(withCube).toContain('.kpi.v-bottom { justify-content: flex-end; }')
    expect(withCube).toContain('.kpi.a-center { text-align: center; }')
    // D3：装不下就省略号，**不自动缩字号**——「读者看得见的每一位数都不许无声消失」
    expect(withCube).toContain('.kpi-label, .kpi-value { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }')
    // S3 的一层壳与 G2/G3 那两段（常量：没配的产物里也躺着，与 `.kpi-badge` 同一条规矩）
    expect(withCube).toContain('.kpi-row { display: flex; align-items: center; gap: 8px; }')
    expect(withCube).toContain('.kpi-vs { font-size: var(--kpi-l);')
    expect(withCube).toContain('.kpi-rate { display: flex; align-items: center; gap: 6px; font-size: var(--kpi-l); }')
    expect(withCube).toContain('.kpi-bar { flex: 1 1 auto; min-width: 0; height: 4px;')
    // 有尾巴（徽标 /「较上月」）时**只有数值那一枚允许截**：这几条一漏，长数值会把那两枚
    // 顶出卡片（`overflow:hidden` 直接吃掉），症状是「屏幕上没有徽标、长图上有」。
    // 尾巴那两枚的抬高从 `vertical-align` 换成 `top`——flex 项不吃前者，漏了这条的症状是
    // 「屏幕上徽标比平时矮几像素」，没人会为此去查代码。
    expect(withCube).toContain('.kpi-value.has-tail { display: flex; align-items: baseline; gap: 8px; }')
    expect(withCube).toContain('.kpi-value.has-tail > .kpi-num { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }')
    expect(withCube).toContain('.kpi-value.has-tail > .kpi-vs,\n  .kpi-value.has-tail > .kpi-badge { margin-left: 0; position: relative; top: calc(-1 * var(--kpi-lift)); }')
    expect(withCube).toContain('.kpi.a-center .kpi-value.has-tail { justify-content: center; }')
  })

  it('没能物化的源：它的卡片挂角标，理由在 title 里', () => {
    const doc: ReportDoc = {
      ...report([
        { id: 'c_1', type: 'table', layout: { x: 0, y: 0, w: 6, h: 4 }, data: { query: {} } },
        { id: 'c_2', type: 'table', layout: { x: 6, y: 0, w: 6, h: 4 }, data: { query: {}, source: '目标' } },
      ]),
      dataSources: [
        { id: '数据', datasetId: 'ds-1' },
        { id: '目标', datasetId: 'ds-2', frozen: '物化数据超过行数上限' },
      ],
    }
    const html = snapshotHtml(doc, { c_1: RESULT, c_2: RESULT }, RUNTIME, {
      cubes: [CUBE],
      filters: LABELS,
      frozen: { label: LABELS.frozen, reasons: { 目标: '物化数据超过行数上限' } },
    })
    expect(html).toContain('class="cfrozen"')
    expect(html).toContain('此源不随筛选变化')
    expect(html).toContain('title="物化数据超过行数上限"')
    // **只有那一格挂**：第一份源好好的，它不该背着一句「你不动」
    expect(html.split('class="cfrozen"')).toHaveLength(2)
  })

  /** 声明了阶梯的卡片（§3.2）。阶梯与 fixture 头部里 sidecar 真物化的那份逐字对齐
   *  （`header.components.c_1.drill.names`）——两边对不上时卡片要挂降级角标（见下）。 */
  const LADDER = ['区域', '订单日期月', '订单日期日']
  const laddered = (over: Partial<ReportComponent> = {}, levels = LADDER): ReportDoc =>
    report([{ id: 'c_1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, drill: { levels }, ...over }])
  const ladderWith = (doc: ReportDoc, cubes = [CUBE]) =>
    snapshotHtml(doc, { c_1: RESULT }, RUNTIME, { cubes, filters: LABELS })
  /** 容器那只空壳的整段标记（判据取整段而不是 `data-box` 这个属性名：runtime 里也有这个选择器）。
   *  `data-kind` 的初值是抽屉——那是**缺省那种壳**，真开起来由 `paintBox` 按被点那一步改写。
   *  `role`/`aria-modal`/`tabindex` 是 P3 起补上的无障碍那三样：抽屉与弹窗是**模态**的
   *  （弹窗那一支还带一块遮罩），页面那一种是**满屏**、不遮。 */
  const SHELL = '<div class="sbox" data-box data-kind="box" role="dialog" aria-modal="true" aria-labelledby="sp-box-title" tabindex="-1" hidden></div>'
  /** 遮罩那只空壳（抽屉/弹窗共用一块）：它**故意不带** `data-box`——那个属性是「容器壳」的判据，
   *  挂上去 `paintBox` 会把它当成壳来写内容。页面那种壳本身满屏，不需要遮。 */
  const MASK = '<div class="sbox-mask" data-box-mask hidden></div>'

  it('面包屑栏：有阶梯才出那只空壳，内容整段由 runtime 填', () => {
    // 壳只放一只（`hidden`），`redraw` 每次按路径重写它的内容；没有阶梯的报表连壳都不出——
    // 壳留着也永远不会露出来（没有任何一次点击能推进那条路径）。
    // 判据取**整段标记**而不是那个属性名：runtime 里也有 `[data-drill-bar]` 这个选择器。
    expect(ladderWith(laddered())).toContain('<div class="dbar" data-drill-bar hidden></div>')
    expect(withCube).not.toContain('<div class="dbar" data-drill-bar hidden></div>')
    // 样式是**无条件**进 baseCss 的（与那条壳的出面判据分开）：漏掉这一段就是「栏在、摊成一堆字」
    expect(withCube).toContain('.dbar-crumb')
  })

  it('容器壳：只有链里真有 `抽屉`/`弹窗` 步的报表才出，样式同样无条件', () => {
    // 判据与面包屑栏同一条（由 `drillHowsOf` 推）：没有那几步的报表**连壳都不出**——留着也永远
    // 不会被打开。判据一律取**整段标记**，因为 runtime 里也有 `[data-box]` 这个选择器。
    const steps: DrillStepSpec[] = [
      { from: '区域', to: '订单日期月' },
      { from: '订单日期月', to: '订单日期日' },
      { from: '订单日期日', how: '抽屉' },
    ]
    expect(ladderWith(laddered({ drill: { steps } }))).toContain(SHELL)
    // 遮罩与壳同进同出（一块遮罩服务抽屉与弹窗两种壳）
    expect(ladderWith(laddered({ drill: { steps } }))).toContain(MASK)
    // `抽屉` 也算（P2 起它会真的打开；今天它按原位走，但壳照样要摆出来）
    expect(
      ladderWith(laddered({ drill: { steps: [{ from: '区域', to: '订单日期月', how: '抽屉' }] } })),
    ).toContain(SHELL)
    // **`弹窗` 同样算**（P2 起的第三种壳）：它是同一个壳的另一种几何，不是另一样东西——
    // 漏了这一支的症状是「面板里选得到弹窗、点下去什么都不出」
    expect(
      ladderWith(laddered({ drill: { steps: [{ from: '区域', to: '订单日期月', how: '弹窗' }] } })),
    ).toContain(SHELL)
    // **`页面` 也算**（2026-09-23 起第四个值）：同样是这一个壳，只是几何换成满屏
    expect(
      ladderWith(laddered({ drill: { steps: [{ from: '区域', to: '订单日期月', how: '页面' }] } })),
    ).toContain(SHELL)
    // 全是 `原位` 的那两级阶梯、以及只配了 `结束` 的那一步：一个都不出（`结束` 不开容器）
    expect(ladderWith(laddered())).not.toContain(SHELL)
    expect(
      ladderWith(laddered({ drill: { steps: [{ from: '区域', to: '订单日期月', how: '结束' }] } })),
    ).not.toContain(SHELL)
    expect(withCube).not.toContain(SHELL)
    expect(withCube).not.toContain(MASK)
    // 容器的样式无条件在产物里（`.sbox` 那几段）：有壳没样式就是一堆裸字盖在右半边
    expect(withCube).toContain('.sbox {')
    // 三种几何各一条规则，**缺一条就是那种壳没有位置**（`.sbox` 那条已经把几何让出去了）
    expect(withCube).toContain('.sbox[data-kind="box"] {')
    expect(withCube).toContain('.sbox[data-kind="modal"] {')
    expect(withCube).toContain('.sbox[data-kind="page"] {')
    // 打印态必须收掉它俩：容器与遮罩是**屏幕上的第二块壳**，印在纸上就是把正文盖掉一半
    expect(withCube).toContain('@media print { .sbox, .sbox-mask { display: none !important; } }')
  })

  it('**老定义与步骤表烘出同一份产物**：升级是纯读侧的事，差别只剩被原样嵌回去的那份定义（判据 8）', () => {
    const legacy = { levels: LADDER }
    const steps = LADDER.slice(0, -1).map((from, i) => ({ from, to: LADDER[i + 1] }))
    const a = ladderWith(laddered())
    const b = ladderWith(laddered({ drill: { steps } }))
    // 产物把**定义原文**整份嵌进 `__REPORT_SNAPSHOT__`，所以「两份 html 逐字节相同」既不成立、
    // 也不该成立——真源换成 `steps` 之后那段字面量本来就该跟着换。判据 8 的原话是**行为**逐位
    // 相同，而在产物里「行为」= 下面烘出来的那两份载荷：cube 里物化到第几级（`view.drill.names`）
    // 与逐组件的 `DIMS_FLOOR`。运行时从头到尾**不读** `comp.drill`（读的是解码后的 cube 视图），
    // 所以把定义原文挖掉之后，两份产物必须逐字节相同——这比「行为看起来一样」硬：
    // 哪天有人往产物里多烘一位由 `levels` 派生的东西，这条当场就红。
    expect(a).toContain(JSON.stringify(legacy))
    expect(b).toContain(JSON.stringify({ steps }))
    expect(a).not.toBe(b)
    const strip = (html: string, def: unknown) => html.replace(JSON.stringify(def), '')
    expect(strip(a, legacy)).toBe(strip(b, { steps }))
  })

  it('声明了阶梯、但 cube 里没有下钻列 → 那一格挂「未包含下钻数据」', () => {
    // 阶梯是**逐级回退**的（超预算就少一级、连一级都放不下就整个不带），而卡片上看不出来：
    // 读者点了没反应只会以为坏了。所以复用 frozen 那条角标通道（§5）。
    const noDrill = { ...CUBE_HEADER, components: { ...CUBE_HEADER.components, c_1: { ...CUBE_HEADER.components.c_1, drill: undefined } } }
    const missing = ladderWith(laddered(), [{ ...CUBE, header: noDrill as unknown as CubeHeader }])
    expect(missing).toContain('未包含下钻数据')
    // 这句是**印在那一格上**的（`noData` 那几个词本身在 runtime 的标签表里，光查文本查不出差别）
    expect(missing).toMatch(/class="cfrozen" title=""[^>]*>未包含下钻数据</)
    // 这件事没有第二个理由可讲，所以不给悬停说明（空 title 不出提示框）
    expect(missing).toContain('class="cfrozen" title=""')
    // 物化出来了就一个字都不挂
    expect(ladderWith(laddered())).not.toContain('class="cfrozen"')
  })

  it('维度下限 `n` 沿卡片内联进 runtime：表与一维图是 1、六种 2 维图是 2', () => {
    // `CHART_NEEDS` 内联不进产物，所以「这一型最低要几维」必须在生成期烘焙好——
    // 运行时判「还能不能钻」用的正是 `j + n < 阶梯长度`
    expect(ladderWith(laddered())).toMatch(/var DIMS_FLOOR = \{"c_1":1\};/)
    expect(
      ladderWith(laddered({ type: 'chart', chart: { type: 'heatmap' } })),
    ).toMatch(/var DIMS_FLOOR = \{"c_1":2\};/)
    // 没声明阶梯的卡片**不进这张表**：它是跟随者（只吃面包屑收窄），运行时也不问它要 `n`
    expect(withCube).toMatch(/var DIMS_FLOOR = \{\};/)
  })

  it('点击那几个钩子都内联了，且与唯一那份实现逐字对账', () => {
    const out = ladderWith(laddered())
    // 图：实例建好之后补挂一次点击（实例是重建的，钩子只能挂在建实例那一处）
    expect(out).toContain('var bindChartClick = null;')
    expect(out).toContain('if (bindChartClick) bindChartClick(next, id);')
    expect(out).toContain('bindChartClick = bindDrillClick;')
    // 表：值挂在行节点的**属性**上而不是写进标记里（`<tr>` 的标记有四处逐字比对的断言），
    // 委托判据就是它；面板条那两颗按钮也走同一条 document 级委托
    expect(out).toContain('tr.__spDrill = { v: last };')
    expect(out).toContain('tr.__spDrill !== undefined')
    expect(out).toContain('data-drill-depth')
    // 取值与层名各只有一处实现：换一份手写的，两面对不上时只有点下去才知道
    expect(out).toContain(chartDrillMap.toString())
    expect(out).toContain(drillMatchDepth.toString())
  })

  it('面包屑那两行都从**首页**起：工具条一行、容器自己一行，节是同一套', () => {
    // 用户 2026-09-23：「今天没有回头路」——头一格恒是首页（深度 0 = 退回未下钻）。
    // 工具条那一行（`updateDrillBar`）与容器自己那一行（`shellHtml` 的 `.sbox-crumbs`）
    // 写的是同一套节，所以两处都认这一个属性名。
    const out = ladderWith(laddered())
    expect(out).toContain('class="dbar-crumb dbar-home" data-drill-src="')
    expect(out).toContain('data-drill-depth="0"')
    // 容器自己那一行：容器里**开不了容器**（`BOX` 只有一格、`inBox` 只推路径），
    // 所以这一行恒等于全部路径，不必分层画
    expect(out).toContain('sbox-crumbs')
    // 那一节的词在**标签包**里（`L.drill` 传进来，不烘进产物）：读不到就空着，**不编一个词**
    expect(out).toContain("escAttr(DRILL.home || '')")
  })

  it('不内嵌 cube 时不背这一段（不出事就不带机器）', () => {
    const plain = snapshotHtml(laddered(), { c_1: RESULT }, RUNTIME)
    expect(plain).not.toContain('DIMS_FLOOR')
    expect(plain).not.toContain('bindDrillClick')
    // 那条栏的**壳**在正文里（判据是定义里的阶梯，与有没有 cube 无关）：没有 cube 就没有点击，
    // 它永远不会被填上，永远是 `hidden`
    expect(plain).toContain('data-drill-bar')
  })

  /** 抠出 runtime 里「下钻」那一段（`var DIMS_FLOOR` 起、`function updateDrillBar(` 止），对着桩跑。
   *
   *  判据 5 要验的是**跑起来的可点性**（那一格长不长热点、点下去路径变不变），而这一段在产物里
   *  要等 cube 解出来才执行，单测够不着——所以只能抠源码。切点取两个标识符：中间正好是
   *  `DIMS_FLOOR` / `DRILL_HOWS` / `BOX_STEPS` / `TITLES` 四份烘出来的载荷，与 `layerOf` /
   *  `howAt` / `canDrill` / `frozenAt` / `boxNow` / `boxStep` / `boxMembers` / `boxView` /
   *  `drillInto` / `drillTo` / `closeBox` 这几个函数（`updateDrillBar` 及之后的都碰 DOM，
   *  切在它之前——那三颗退出键各自怎么走到 `closeBox` 是**委托**那一层的事，在另一侧）。
   *  **成员集合、开合、逐级进出这三条也算「算法」**而不是「渲染」，所以它们在切点这一侧；
   *  写壳写格子的那些（`paintBox` / `shellHtml` / `fillBox`）在另一侧。
   *
   *  `redraw` 换成桩：`drillInto` 末尾要调它，而这里验的不是重画（重画那一套要整份 cube 上下文）。
   *  `L` 也是桩——顶上有两句 `L.drill` / `L.locale` 在求值时就跑。
   *
   *  `selection` 与 `TVARS` **当参数传进来**（不切进切片）：它们声明在切片起点之前，切进来的话
   *  就得连带 `var selection = …` 一起求值，那会把调用方那份桩当场覆盖掉（`var` 重声明，静默的）。
   *  逐卡口径那三条要的正是「读者拨过筛选」与「这一页的插值底稿」这两份输入。 */
  function makeDrillRuntime(
    source = ladderWith(laddered()),
    sel: Record<string, unknown> = {},
    tvars: Record<string, unknown> = {},
    /** `jumpInto` 切页那一步要的两样（D2.2）。这一侧不是真 DOM——只够验「切页那一下调的是谁、
     *  调的哪一页」：`#report-app` 那只节点由调用方给，`Alpine.$data` 原样把它回给 `jumpInto`。 */
    dom: { app?: unknown } = {},
  ) {
    const from = source.indexOf('var DIMS_FLOOR')
    const to = source.indexOf('function updateDrillBar(')
    expect(from).toBeGreaterThan(-1)
    expect(to).toBeGreaterThan(from)
    // **那两个「同一刀两面」的函数原样接在切片前面**（T10）：`pinInto` 点一格要现算「锁哪一列」，
    // 而它们内联在比 `DIMS_FLOOR` 更靠前的一段载荷里——不接这一截，单测里点一下就 `ReferenceError`。
    // 切的是**产物里那一份**（不在这里另 import 一份）：另拿一份的话，将来漏内联了单测照样绿，
    // 而产物里点到那一下才炸——那正是这一截要防的事。
    const dimFrom = source.indexOf('var cubeDimNames =')
    const dimTo = source.indexOf('var cubeColumns =')
    expect(dimFrom).toBeGreaterThan(-1)
    expect(dimTo).toBeGreaterThan(dimFrom)
    // `plainText`（2026-09-26）也是同款：它声明在更靠前的一段载荷里，而 `textVarsAt` 现在要调它
    // （`{点击值}` / `{下钻路径}` 这些**读者看得到**的插值上，零点的时间不印）。切的是产物里
    // 那一份，不在这里另写一份实现——另写一份的话，将来漏内联了这里照样绿、产物里一拨筛选才哑。
    //
    // **起点要带那两个空格**：产物里 `plainText` 有两份——卡片那套 `__spCell` 名单里也有一份
    // （那一整段的每一行都顶格），而这里要的是**筛选这一段载荷**里的那一份（缩进两格）。
    // 只写 `var plainText =` 会切到前一份，终点标记（`\n  var `）要跨过中间整块 HTML 才找得到，
    // 于是 `new Function` 拿到的是「函数 + 半篇 HTML」，报 `Unexpected token '<'`。
    const ptFrom = source.indexOf('\n  var plainText =')
    const ptTo = source.indexOf('\n  var ', ptFrom + 1)
    expect(ptFrom).toBeGreaterThan(-1)
    expect(ptTo).toBeGreaterThan(ptFrom)
    const impl = new Function(
      'L',
      'redraw',
      'selection',
      'TVARS',
      // `jumpInto` 末尾那两句要的两样（D2.2）：认 `#report-app` 那只节点、再经 Alpine 的 `$data`
      // 拿它的 `go`。切片里别的函数都不碰它们，所以从前没传也不缺——跳转是头一个碰 DOM 的出口。
      'document',
      'window',
      `${source.slice(dimFrom, dimTo)}
       ${source.slice(ptFrom, ptTo)}
       ${source.slice(from, to)}
       return { canDrill: canDrill, howAt: howAt, layerOf: layerOf, drillInto: drillInto,
                paramsOf: paramsOf, contextOf: contextOf, textVarsAt: textVarsAt,
                boxNow: boxNow, closeBox: closeBox, box: boxNow,
                boxStep: boxStep, members: function () { var b = boxNow(); return b ? boxMembers(b) : []; },
                actAt: actAt, jumpOf: jumpOf, canNarrow: canNarrow, canSelect: canSelect,
                hotAt: hotAt, pinInto: pinInto,
                hitCell: hitCell, PINS: PINS,
                canJump: canJump, jumpInto: jumpInto, getJump: function () { return JUMP; },
                PATH: PATH, VIEWS: VIEWS, SIDS: SIDS, DRILL_HOWS: DRILL_HOWS, BOX_STEPS: BOX_STEPS };`,
    ) as (
      labels: { locale: string; drill: Record<string, string> },
      redraw: () => void,
      sel: Record<string, unknown>,
      tvars: Record<string, unknown>,
      document: unknown,
      window: unknown,
    ) => {
      canDrill(comp: { id: string; drillParams?: Record<string, boolean> }): boolean
      howAt(comp: { id: string }, j: number): string
      /** 这台卡片这一层在哪（源、第几级、这一级叫什么）；没有层回 `null`（`path: false` 也回 `null`） */
      layerOf(comp: { id: string; drillParams?: Record<string, boolean> }): { j: number } | null
      /** 第三位 `inBox` = 这一下是从**抽屉里**点的（§6.6 表里那两行的分界） */
      drillInto(comp: { id: string }, value: unknown, inBox?: boolean): void
      /** 这张卡吃哪三样下钻参数（缺省全吃，§5.4） */
      paramsOf(comp: unknown): { click: boolean; filters: boolean; path: boolean }
      /** 一台卡片这一帧的全部入参——**画布与容器两个落点唯一的算法**（§5.4） */
      contextOf(
        comp: { id: string; drillParams?: Record<string, boolean> },
        sid: string,
        frozen: number,
      ): { pm: { click: boolean; filters: boolean; path: boolean }; drill?: { depth: number; steps: unknown[] }; sel: Record<string, unknown> }
      /** 文本块**这一帧**的插值上下文（§5.3） */
      textVarsAt(comp: { id: string; drillParams?: Record<string, boolean> }, pageId: string, sid: string): Record<string, string>
      /** **重算一次「读者此刻看的那一屏」**（§4.3.1：箱子不留第二份真源，一切从箱链现算）。
       *  `redraw` 每帧都会调它，这里手动调是替那些「改了 `PATH` 但没走 `drillInto`」的用例
       *  走一遍重画里那一步。 */
      boxNow(): { src: string; compId: string; openDepth: number; kind: string } | null
      /** 三个显式出口（✕ / `Esc` / 点遮罩）共用的那一句：**返回上一层级**——退栈一层，
       *  上一层那一箱自己浮出来；退到栈空就回画布（用户 2026-09-23 拍板） */
      closeBox(): void
      /** 容器状态是**算出来的**（§6.6：内容不进状态）——所以这里给的是取值器而不是快照值。
       *  `kind` 是**壳**（`'box'` 抽屉 / `'modal'` 弹窗 / `'page'` 页面，§4.2）：由被点那一步决定。 */
      box(): { src: string; compId: string; openDepth: number; kind: string } | null
      /** 那一步的容器配置（容器步恒有；链尾步另带 `tail: true`）；读不到回 `null` */
      boxStep(compId: string, j: number): { members?: string[]; view?: string; tail?: true; kind?: 'modal' | 'page' } | null
      /** 容器里那几张（空配置 = `[发起卡片自己]`）。**没箱的时候恒空**——它是「那一屏装了什么」，
       *  而屏不在就没有这个问题。 */
      members(): string[]
      /** 这一点（这一级）点一格干什么（2026-09-25 起**逐级**）：逐级那份 `act` 优先，
       *  回落卡片级 `onClick`（再回落卡片级 `jump`），都没有就是 `'drill'`。 */
      actAt(comp: { id: string; onClick?: string; jump?: { to?: string } }): 'drill' | 'narrow' | 'select' | 'jump'
      /** 这一点那一跳的目标（`actAt` 回 `'jump'` 时才有人读）：逐级优先、卡片级兜底，
       *  两种来源摊平成同一个形状。 */
      jumpOf(comp: { id: string; jump?: { to?: string; param?: { field?: string; sources?: string[] } } }): { to?: string; field?: string; sources?: string[] } | null
      /** 这张卡能不能当筛选器（配了 `narrow` 且它真有视图——没有视图就没有可锁的源） */
      canNarrow(comp: { id: string; onClick?: string }): boolean
      /** 这张卡能不能点一格高亮（D1）：判据与 `canNarrow` 逐字同款，只是那一档换成 `select` */
      canSelect(comp: { id: string; onClick?: string }): boolean
      /** 这一格**此刻**长不长热点。图的光标与表的指针共用它（两处各判一次就会漂开）。
       *  D2.2 起认四档：`jump` 那一档也是「能点」，少它鼠标不变手型。 */
      hotAt(comp: { id: string; onClick?: string; jump?: { to?: string } }, inBox?: boolean): boolean
      /** 点一格 → 往这一份源上压一条/一组收窄（T10、C3）。不按键再点同一格 = 撤掉那一条；
       *  第四位 `add`（Ctrl/⌘）= 往这一条上再加一个取值（已有则摘掉那个）。 */
      pinInto(comp: { id: string }, value: unknown, add?: boolean): void
      /** 一格被点了：`narrow` 那张去收窄别的卡，`drill` 那张照旧开容器/推路径。
       *  第四位 `add` 只对收窄那一支有意义（下钻那条路上没有「两个取值」这种说法）。
       *  D2.2 起分派是**四档**，`jump` 排在最前（写了 `jump` 的卡 `onClick` 一律不生效）。 */
      hitCell(comp: { id: string; onClick?: string; jump?: { to?: string } }, value: unknown, inBox?: boolean, add?: boolean): void
      /** 这张卡能不能点一格跳走（D2.2）：有 `jump`（且指向一页）+ 视图在手。**不判阶梯** */
      canJump(comp: { id: string; jump?: { to?: string } }): boolean
      /** 点一格 → 写 `JUMP`（字段名 + 那一个取值）并切页。切页走 Alpine 的 `go`（见 `dom`） */
      jumpInto(comp: { id: string; jump?: { to?: string; param?: { field?: string; sources?: string[] } } }, value: unknown): void
      /** 读者跳过来的那条参数（**运行态**，与 `PINS` 同款）。`null` = 没跳过 / 已经清了 */
      getJump(): { page: string; field: string; values: unknown[]; sources?: string[]; from: string } | null
      /** 读者此刻压着的收窄（源 id → 那几条）。**运行态**，与 `PATH` 同款 */
      PINS: Record<string, { gi: number; values: unknown[]; from: string; name?: string }[] | undefined>
      PATH: Record<string, { dimension: string; value: unknown }[]>
      VIEWS: Record<string, unknown>
      SIDS: Record<string, string>
      DRILL_HOWS: Record<string, string[]>
      BOX_STEPS: Record<string, Record<string, { members?: string[]; view?: string; tail?: true; kind?: 'modal' | 'page' }>>
    }
    return impl(
      { locale: 'zh-CN', drill: {} },
      () => {},
      sel,
      tvars,
      { getElementById: (id: string) => (id === 'report-app' ? dom.app ?? null : null) },
      { Alpine: { $data: (el: unknown) => el } },
    )
  }

  /** 一台卡片在这一层上的全部输入：阶梯（cube 表头那份）与它那份源。路径由调用方摆。 */
  function atLevel(rt: ReturnType<typeof makeDrillRuntime>, names = LADDER) {
    rt.VIEWS.c_1 = { drill: { names } }
    rt.SIDS.c_1 = '数据'
    return rt
  }
  const pathOf = (depth: number, names = LADDER) =>
    names.slice(0, depth).map((dimension) => ({ dimension, value: 'x' }))

  /** **壳那一层**的桩（`paintBox` / `shellHtml` / `fillBox`）。
   *
   *  `makeDrillRuntime` 切在 `updateDrillBar` 之前，所以「箱子开起来长什么样」在它那一侧够不着。
   *  这一只换个切法：把产物里那段 runtime **整段**抠出来（连 IIFE 壳一起），在 node 里求值，
   *  配一套最小 DOM 桩——
   *
   *  - `document.querySelector` 只认 `[data-box]` / `[data-box-mask]` 两只空壳，其余一律 `null`
   *    （正文那几条路因此走不进 `paintBox`）；`querySelectorAll` 恒空。
   *  - `documentElement` 认 `classList` / `style`，并且**量得出滚动条那一条**（视口 1576、
   *    它自己 1561）：「开壳冻住主文档」那条判据要读的正是挂没挂类、补白写了多少。
   *  - `requestAnimationFrame` **收了不回**：排队那一拍里的 `fillBox` 要的是真格子真图表，
   *    不在这一条的判据里，而它跑起来会撞在桩上。
   *  - `redraw` 与 `cubes` 各有注入的 setter 顶掉：`drillInto` 末尾要重画，`paintBox` 只问
   *    「cube 在不在」（`if (!cube || !VIEWS[...]) return`），真解一份 cube 是另一条路。
   *  - `setTimeout` **不桩**（壳关掉之后那一下清内容是推迟 `BOX_ANIM_MS` 的），所以读它的判据
   *    要么当场读「还没清」，要么 `await` 过那段再读——桩掉它反而会把那一条真正要验的事抹平。
   *
   *  **为什么单起一只**：这一层的判据从前只有「源码里有没有那两段标记」这一档，而
   *  2026-09-23 那次「点下去什么都不发生」正是这一层的**实参错位**——`shellHtml` 被改成
   *  `(bx, ids)` 之后，有一处调用还按老的一位实参写。静态断言全绿、读起来也自洽，
   *  真跑一次才炸（那个 `TypeError` 关在产物里，读者看到的只是「没反应」）。
   */
  function makeShellRuntime(doc: ReportDoc, labels: ReportFilterLabels = LABELS) {
    const html = snapshotHtml(doc, { c_1: RESULT }, RUNTIME, { cubes: [CUBE], filters: labels })
    const script =
      [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .map((m) => m[1])
        .find((b) => b.includes('function paintBox(')) ?? ''
    expect(script).toContain('function paintBox(')
    const snapshot = /window\.__REPORT_SNAPSHOT__ = ([\s\S]*?)<\/script>/.exec(html)?.[1] ?? ''
    expect(snapshot).toContain('"report"')

    class El {
      hidden = true
      innerHTML = ''
      attrs: Record<string, string> = {}
      /** 挂上来的事件名（遮罩那条「拦一次就够」的判据读它） */
      listeners: string[] = []
      /** 视口减去它 = 滚动条占的那几条（`lockScroll` 拿它量补白；缺省 0 = 没有滚动条） */
      clientWidth = 0
      /** `<html>` 上挂的类（「一次只有一根滚动条」那条判据读它） */
      classes = new Set<string>()
      /** 内联自定义属性（同上：读 `--sp-sbw` 写没写进去） */
      props: Record<string, string> = {}
      style = {
        setProperty: (k: string, v: string) => {
          this.props[k] = String(v)
        },
        removeProperty: (k: string) => {
          delete this.props[k]
        },
      }
      classList = {
        add: (c: string) => {
          this.classes.add(c)
        },
        remove: (c: string) => {
          this.classes.delete(c)
        },
        contains: (c: string) => this.classes.has(c),
      }
      getAttribute(k: string) {
        return k in this.attrs ? this.attrs[k] : null
      }
      setAttribute(k: string, v: string) {
        this.attrs[k] = String(v)
      }
      hasAttribute(k: string) {
        return k in this.attrs
      }
      querySelectorAll() {
        return []
      }
      querySelector() {
        return null
      }
      addEventListener(ev: string) {
        this.listeners.push(ev)
      }
      focus() {
        /* 桩里没有焦点这回事 */
      }
    }
    const shell = new El()
    const mask = new El()
    /** 收窄条那只空壳（T10）。工具条里与面包屑栏并排的那一只——`updateNarrowBar` 整段重写它。 */
    const nbar = new El()
    /** `document` 上挂的监听（这一段 runtime 有几处挂在 document 上：全屏、浮层、最后那条大委托）。
     *  存起来是为了**只叫醒认收窄条的那一条**——另几条各自要的桩这一侧没有（见 `click`）。 */
    const docOn: { ev: string; fn: (e: unknown) => void }[] = []
    /** `documentElement`：视口 1576、它自己 1561 —— 差出来的 15 就是滚动条那一条 */
    const root = new El()
    root.clientWidth = 1561
    const impl = new Function(
      'document',
      'window',
      'globalThis',
      // `new Function` 的返回值是**函数体的完成值**，而 `(function(){…})();` 这种表达式语句
      // 不进完成值（`function f(){ 1+1 }` 也回 `undefined`）——所以那层 `return` 不能省
      'return ' +
        script.replace(
          /\}\)\(\);\s*$/,
          `
        return { paintBox: paintBox, boxNow: boxNow, drillInto: drillInto,
                 VIEWS: VIEWS, SIDS: SIDS,
                 attachPins: attachPins, updateNarrowBar: updateNarrowBar,
                 attachJump: attachJump, setJump: function (v) { JUMP = v; },
                 getJump: function () { return JUMP; },
                 pageLeave: function (id) { window.__reportPageLeave(id); },
                 pinInto: pinInto, canNarrow: canNarrow, PINS: PINS,
                 setCube: function (sid, v) { cubes[sid] = v; },
                 setRedraw: function (fn) { redraw = fn; } };
      })();`,
        ),
    )(
      {
        querySelector: (s: string) =>
          s === '[data-box]' ? shell
          : s === '[data-box-mask]' ? mask
          : s === '[data-narrow-bar]' ? nbar
          : null,
        querySelectorAll: () => [],
        addEventListener: (ev: string, fn: (e: unknown) => void) => { docOn.push({ ev, fn }) },
        createElement: () => new El(),
        body: new El(),
        documentElement: root,
      },
      {
        innerWidth: 1576,
        addEventListener: () => {},
        requestAnimationFrame: () => 0,
        parent: { postMessage: () => {} },
        __REPORT_SNAPSHOT__: JSON.parse(snapshot),
      },
      { __spCell: undefined, __spCube: { decode: () => new Promise(() => {}) } },
    ) as unknown as {
      paintBox(bx: unknown, ids?: string[]): void
      boxNow(): { src: string; compId: string; openDepth: number; kind: string } | null
      drillInto(comp: { id: string }, value: unknown, inBox?: boolean): void
      /** 把 `PINS` 整体挂到 cube 头上（T10）。`redraw` 每帧第一句就是它，而这里 `redraw` 是桩，
       *  所以手动调——它验的是「挂上去的是什么」，不是「重画里有没有调它」（那是源码文本那一条）。 */
      attachPins(): void
      /** 把跳转参数挂到 cube 头上（D2）。与 `attachPins` 同一处、同一个时机；`redraw` 在
       *  这一侧是桩，所以手动调（同上：它验的是「挂上去的是什么」）。 */
      attachJump(): void
      /** 读者点一格跳过去（D2.2 写 `JUMP` 的那一条）。这一侧只用来摆状态。 */
      setJump(v: unknown): void
      /** 读者跳过来的那条参数（运行态）。`null` = 没跳过 / 已经清了 */
      getJump(): unknown
      /** **读者切页了**（D2 红线 2）：那一枚全局由 runtime 装、由 `go(id)` 叫。
       *  这一侧直接叫它（`go` 在 Alpine 那串 x-data 里，这一侧够不着）。 */
      pageLeave(id: string): void
      /** 整条收窄条重画（源名 / 标签 / 每一条的 ✕） */
      updateNarrowBar(): void
      /** 点一格 → 压一条收窄 */
      pinInto(comp: { id: string }, value: unknown): void
      canNarrow(comp: { id: string; onClick?: string }): boolean
      PINS: Record<string, { gi: number; values: unknown[]; from: string; name?: string }[] | undefined>
      VIEWS: Record<string, unknown>
      SIDS: Record<string, string>
      setCube(sid: string, v: unknown): void
      setRedraw(fn: () => void): void
    }
    impl.setRedraw(() => {})
    impl.VIEWS.c_1 = { drill: { names: LADDER } }
    impl.SIDS.c_1 = '数据'
    impl.setCube('数据', { header: {}, rows: [] })
    /** 像 DOM 那样派发一次点击。
     *
     *  **只发给认收窄条的那一条委托**：同一个 document 上还挂着全屏、浮层那几条，它们各自要的桩
     *  这一侧没有（真叫醒它们只会在看不懂的地方抛，而那不是这条用例要验的事）。认法是那段源码里
     *  独有的 `data-narrow-src` —— 比「第几条」稳：那几条的注册顺序会随代码挪动。 */
    const click = (target: unknown): void => {
      docOn.forEach((l) => {
        if (l.ev === 'click' && String(l.fn).indexOf('data-narrow-src') >= 0) {
          l.fn({ target, composedPath: () => [target] })
        }
      })
    }
    return { rt: impl, shell, mask, root, nbar, click }
  }

  it('壳那一层（判据 6′）：点一下就真开起来——壳露面、`data-kind` 跟着那一步走、遮罩跟着露面', () => {
    // 这一条就是那颗实参错位的钉：错着的时候 `paintBox` 一进去就抛，`hidden` 一个都不动。
    const openWith = (how: DrillStepSpec['how']) => {
      const steps: DrillStepSpec[] = [{ from: '区域', to: '订单日期月', how }]
      const { rt, shell, mask, root } = makeShellRuntime(laddered({ drill: { steps } }))
      rt.drillInto({ id: 'c_1' }, '华北')
      expect(rt.boxNow()).toMatchObject({ compId: 'c_1', src: '数据' })
      rt.paintBox(rt.boxNow())
      return { shell, mask, root }
    }

    const drawer = openWith('抽屉')
    expect(drawer.shell.hidden).toBe(false)
    expect(drawer.shell.getAttribute('data-kind')).toBe('box')
    expect(drawer.shell.innerHTML).toContain('class="sbox-head"')
    // 容器头里那行导航与内容一起写进去（`shellHtml` 跑到底了，不是半路抛掉）
    expect(drawer.shell.innerHTML).toContain('sbox-crumbs')
    expect(drawer.mask.hidden).toBe(false)
    // **一次只有一根滚动条**（2026-09-24 用户：「主页窗口有滚动条，抽屉 /页面 里面的视图超高也出
    // 滚动条，这个体验很差」）：壳一露面，主文档就冻上，并且把滚动条占的那 15px 垫成补白——
    // 不垫的话正文当场横向铺开，底下每一张图的 ResizeObserver 都会跟着响一次。
    expect(drawer.root.classes.has('sbox-lock')).toBe(true)
    expect(drawer.root.props['--sp-sbw']).toBe('15px')

    const modal = openWith('弹窗')
    expect(modal.shell.getAttribute('data-kind')).toBe('modal')
    expect(modal.mask.hidden).toBe(false)
    expect(modal.root.classes.has('sbox-lock')).toBe(true)

    // **页面壳不铺遮罩**（§4.4）：它自己盖住整个视口，后面没有可点的东西
    const page = openWith('页面')
    expect(page.shell.getAttribute('data-kind')).toBe('page')
    expect(page.mask.hidden).toBe(true)
    // 页面壳**也冻**：它铺满整个视口，主文档那根还露在右边就是「没铺满」——两根并排正是用户那句话
    expect(page.root.classes.has('sbox-lock')).toBe(true)
  })

  it('壳那一层：关掉先把壳藏起来、**内容留到退场动画走完**，遮罩一起收，且拦截只挂一次', async () => {
    const { rt, shell, mask, root } = makeShellRuntime(
      laddered({ drill: { steps: [{ from: '区域', to: '订单日期月', how: '弹窗' }] } }),
    )
    rt.drillInto({ id: 'c_1' }, '华北')
    rt.paintBox(rt.boxNow())
    expect(shell.hidden).toBe(false)
    expect(mask.hidden).toBe(false)
    expect(shell.innerHTML).toContain('sbox-head')

    rt.paintBox(null)
    expect(shell.hidden).toBe(true)
    expect(mask.hidden).toBe(true)
    // **这一下内容还在**：退场是 CSS 的离散过渡（display 的 allow-discrete），浏览器这 280ms 里
    // 仍然把壳留在屏幕上——先清就是「一只空壳滑出去」。这条钉的正是 paintBox 里那个推迟。
    expect(shell.innerHTML).toContain('sbox-head')
    // 冻也一起留到这一刻：早一步放，视口当场窄 15px，那只 fixed 的抽屉会跟着往左跳一下
    expect(root.classes.has('sbox-lock')).toBe(true)

    // 再开一次：`__spSealed` 那条「挂一次就够」的规矩要立得住（壳会随重画换掉，遮罩不会，
    // 每开一次都挂一遍就是同一个事件挂了两条 `preventDefault`）
    rt.paintBox(rt.boxNow())
    expect(shell.hidden).toBe(false)
    expect(mask.listeners.filter((ev) => ev === 'wheel')).toHaveLength(1)
    expect(root.classes.has('sbox-lock')).toBe(true)

    rt.paintBox(null)
    // 退场动画走完之后：**整段清掉**（一张两万行的表留在 DOM 里白占内存，再打开反正要重算）。
    // 那一拍是迟到的，所以它自己认门——上面这次「关了又开」期间它来过一趟，见 `hidden` 是假就作废了。
    // 等的是 `BOX_ANIM_MS`（现在 280）——**这个数跟着壳的时长一起改**，写小了这条会假红。
    await new Promise((r) => setTimeout(r, 380))
    expect(shell.innerHTML).toBe('')
    expect(mask.listeners.filter((ev) => ev === 'touchmove')).toHaveLength(1)
    // 壳退干净了，主文档那一根才放回来（补白一并撤掉——它是按当时那一次量出来的，留着会变陈旧）
    expect(root.classes.has('sbox-lock')).toBe(false)
    expect(root.props['--sp-sbw']).toBeUndefined()
  })

  // ===== 联动收窄（T10）：这张图当筛选器用 =====

  /** 收窄那几张卡的那份视图：行轴上两维 + 一条三级阶梯（与 fixture 头部里那份逐字对齐）。
   *  `makeDrillRuntime` 里那几只老桩只给 `{ drill: { names } }`——`canDrill` 够用，而
   *  `cubeDimGrain` 要读 `view.dims`，缺了它点一格当场抛。 */
  const NARROW_VIEW = {
    dims: [0, 1],
    dimNames: ['区域', '订单日期月'],
    measures: ['销售金额合计'],
    trees: [{ prim: 'p0' }],
    static: {},
    sort: [],
    limit: 100,
    drill: { grain: [0, 1, 2], names: LADDER },
  }

  it('T10：收窄条的壳按「这份报表有没有当筛选器的卡」出面，样式无条件在产物里', () => {
    // 判据与面包屑栏同一条（整段标记，不是那个属性名——runtime 里也有 `[data-narrow-bar]`）
    expect(ladderWith(laddered({ onClick: 'narrow' })))
      .toContain('<div class="nbar" data-narrow-bar hidden></div>')
    expect(ladderWith(laddered())).not.toContain('<div class="nbar"')
    // **D2.4 起这只壳是两条族共用的**（收窄 + 跳转参数）：只配了 `jump`、一张收窄卡都没有的
    // 报表照样得出——漏了这一半的症状是「跳过去了，可页面上没有任何东西说明它为什么被筛着，
    // 也没有那颗 ✕」，而**参数照样生效**（收窄在 `header.param` 上，与文案无关）。
    expect(ladderWith(laddered({ jump: { to: 'p2' } })))
      .toContain('<div class="nbar" data-narrow-bar hidden></div>')
    // 样式无条件：漏了就是「栏在、摊成一堆字」
    expect(ladderWith(laddered())).toContain('.nbar-chip')
  })

  it('T10：配成「当筛选器」的卡不再往下钻，而且**轴画满了那一格照样有热点**', () => {
    const wide = atLevel(makeDrillRuntime(ladderWith(laddered({ onClick: 'narrow' }))))
    const drill = atLevel(makeDrillRuntime(ladderWith(laddered())))
    // 档位读的是**传进来那个组件对象**上的 `onClick`（真 runtime 里就是 `COMPS[id]` 那一只），
    // 所以这里两只桩要自己带上那个字段——不带就等于在试「老产物」（`actAt` 按 `drill` 认）
    const NARROW = { id: 'c_1', onClick: 'narrow' }
    const PLAIN = { id: 'c_1' }
    // 同一份阶梯、同一级：缺省那张可钻，配了 `narrow` 的那张不可钻（自己不开容器）
    expect(drill.canDrill(PLAIN)).toBe(true)
    expect(drill.canNarrow(PLAIN)).toBe(false)
    expect(wide.canDrill(NARROW)).toBe(false)
    expect(wide.canNarrow(NARROW)).toBe(true)
    expect(wide.actAt(NARROW)).toBe('narrow')
    expect(wide.actAt(PLAIN)).toBe('drill')
    // 热点的两条路：当筛选器的那张恒长热点（它不收窄自己、也不换维度，画满没画满都一样）；
    // 可钻的那张画满之后收回。**光标与指针共用这一个判据**（两处各判一次就会漂开）
    expect(wide.hotAt({ id: 'c_1', onClick: 'narrow' }, false)).toBe(true)
    expect(drill.hotAt(PLAIN, false)).toBe(true)
    wide.PATH['数据'] = pathOf(LADDER.length - 1)
    expect(wide.hotAt(NARROW, false)).toBe(true)
    // 没有视图的卡（不在这份 cube 里）当不成筛选器——没有可锁的源
    expect(wide.canNarrow({ id: 'c_9', onClick: 'narrow' })).toBe(false)
    expect(wide.hotAt({ id: 'c_9', onClick: 'narrow' }, false)).toBe(false)
  })

  it('逐级点一格：第 1 级当筛选器、第 2 级接着钻（2026-09-25「每级都能配那四项」）', () => {
    // 定义：两步的链，**第 1 步写了 `act: 'narrow'`，第 2 步没写**（= 往下钻）。
    // 这正是用户要的那件事：同一张卡上，不同级的格子点下去干不同的事。
    const doc = laddered({
      drill: { steps: [
        { from: LADDER[0], to: LADDER[1], act: 'narrow' },
        { from: LADDER[1], to: LADDER[2] },
      ] },
    })
    const rt = atLevel(makeDrillRuntime(ladderWith(doc)))
    const CARD = { id: 'c_1' }
    // 第 1 级：配的是当筛选器 → 不开容器、不换维度，但**有热点**（漏了它鼠标都不变手型）
    expect(rt.actAt(CARD)).toBe('narrow')
    expect(rt.canDrill(CARD)).toBe(false)
    expect(rt.canNarrow(CARD)).toBe(true)
    expect(rt.hotAt(CARD, false)).toBe(true)
    // 路径被推到第 2 级（**别的卡推的也算**——逐级配法下这一步很常见）：这一级没写 `act`
    expect(rt.PATH['数据']).toBeUndefined()
    rt.PATH['数据'] = pathOf(1)
    expect(rt.actAt(CARD)).toBe('drill')
    expect(rt.canNarrow(CARD)).toBe(false)
    expect(rt.canDrill(CARD)).toBe(true)
    // 两级都长热点（一条「能不能点」的口径，两种「点了干什么」）
    expect(rt.hotAt(CARD, false)).toBe(true)
  })

  it('落回卡片级：老定义（只有 `onClick`）在**每一级**都是那一档', () => {
    // 2026-09-25 之前「点一格」只有卡片级那一份，而面板从那天起不再写它——这条回落是老定义的
    // 唯一活路，错了就是「老报表打开来行为变了」。
    const rt = atLevel(makeDrillRuntime(ladderWith(laddered({ onClick: 'narrow' }))))
    const CARD = { id: 'c_1', onClick: 'narrow' }
    for (const depth of [0, 1, LADDER.length - 1]) {
      rt.PATH['数据'] = pathOf(depth)
      expect(rt.actAt(CARD)).toBe('narrow')
      expect(rt.canDrill(CARD)).toBe(false)
      expect(rt.canNarrow(CARD)).toBe(true)
    }
  })

  it('逐级那一份优先于卡片级（同一张卡上两份都写着时）', () => {
    const doc = laddered({
      onClick: 'narrow',
      drill: { steps: [{ from: LADDER[0], to: LADDER[1], act: 'select' }] },
    })
    const rt = atLevel(makeDrillRuntime(ladderWith(doc)))
    const CARD = { id: 'c_1', onClick: 'narrow' }
    expect(rt.actAt(CARD)).toBe('select')
    expect(rt.canSelect(CARD)).toBe(true)
    expect(rt.canNarrow(CARD)).toBe(false)
  })

  it('逐级的跳转：目标取那一步自己的 `jump`（卡片级那份只是兜底）', () => {
    const one = laddered({
      drill: { steps: [
        { from: LADDER[0], to: LADDER[1], act: 'jump', jump: { to: 'p2', param: { field: '地区' } } },
      ] },
    })
    const rt = atLevel(makeDrillRuntime(ladderWith({ ...one, pages: [...one.pages, { id: 'p2', title: '城市明细', components: [] }] })))
    const CARD = { id: 'c_1' }
    expect(rt.actAt(CARD)).toBe('jump')
    expect(rt.canJump(CARD)).toBe(true)
    // 摊平成同一个形状（逐级那份在产物里就是摊平的，组件级那份还套着 `param`）
    expect(rt.jumpOf(CARD)).toEqual({ to: 'p2', field: '地区', sources: undefined })
    rt.hitCell(CARD, '华东')
    expect(rt.getJump()).toEqual({ page: 'p2', field: '地区', values: ['华东'], sources: undefined, from: 'c_1' })
  })

  it('T10：点一格往这一份源上压一条（锁哪一列由 `cubeDimGrain` 现算），再点同一格撤掉', () => {
    const r = makeDrillRuntime(ladderWith(laddered({ onClick: 'narrow' })), {})
    r.VIEWS.c_1 = NARROW_VIEW
    r.SIDS.c_1 = '数据'
    r.pinInto({ id: 'c_1' }, '华东')
    // 锁的是**行轴那一列**（0 = 区域），名字取这一列的表头（收窄条上写它）
    expect(r.PINS['数据']).toEqual([{ gi: 0, values: ['华东'], from: 'c_1', name: '区域' }])
    // 值**原样存**（不 `String()`）：cube 那侧自己按 `String()` 对齐，这里一转就有两种形态
    r.pinInto({ id: 'c_1' }, 42)
    expect(r.PINS['数据']).toEqual([{ gi: 0, values: [42], from: 'c_1', name: '区域' }])
    // 同一张卡在**另一条行轴列**上再压一条：两条并存（另一列的下标不同，按卡片认会撤错）
    r.PATH['数据'] = pathOf(1)
    r.pinInto({ id: 'c_1' }, '2026-01-01T00:00:00')
    expect(r.PINS['数据']).toHaveLength(2)
    expect(r.PINS['数据']?.[1]).toMatchObject({ gi: 1, name: '订单日期月' })
    // 再点回同一个取值 = 撤掉那一条（不必去找那枚 ✕）
    r.pinInto({ id: 'c_1' }, '2026-01-01T00:00:00')
    expect(r.PINS['数据']?.map((p) => p.gi)).toEqual([0])
    // **回到第 0 层**再点那一格：认的是「这张卡 + 这一列」，`PATH` 还停在第 1 层时同一张卡
    // 落的是列 1——那是另一条，撤不掉列 0 上那条（`cubeDimGrain` 现算的正是这个）
    r.PATH['数据'] = pathOf(0)
    r.pinInto({ id: 'c_1' }, 42)
    // 撤光之后整个键都没了（留一条空数组会让收窄条画出一只空行）
    expect(r.PINS['数据']).toBeUndefined()
  })

  it('C3：按住 Ctrl/⌘ 点 = 往**同一条**上累加取值；再按着点同一个 = 摘掉那一个', () => {
    const r = makeDrillRuntime(ladderWith(laddered({ onClick: 'narrow' })), {})
    r.VIEWS.c_1 = NARROW_VIEW
    r.SIDS.c_1 = '数据'
    const 数据 = () => r.PINS['数据']
    r.pinInto({ id: 'c_1' }, '华东', true)
    expect(数据()).toEqual([{ gi: 0, values: ['华东'], from: 'c_1', name: '区域' }])
    r.pinInto({ id: 'c_1' }, '华南', true)
    // **还是一条**：多值只在同一条内累加，绝不长出第二条——`allowMask` 那边（`values` 本来就是
    // 数组、本来就是并集）因此一个字节都不用改，C3 的改动面就只有这一个函数与那条栏
    expect(数据()).toEqual([{ gi: 0, values: ['华东', '华南'], from: 'c_1', name: '区域' }])
    // 再按着点同一个取值 = 摘掉**那一个**（不是撤整条——那是 C3 的核心差别）
    r.pinInto({ id: 'c_1' }, '华东', true)
    expect(数据()).toEqual([{ gi: 0, values: ['华南'], from: 'c_1', name: '区域' }])
    // 值的比法按 `String()`：数字维度上 42 与 '42' 是同一个取值（与不按键那支逐字同一条）
    r.pinInto({ id: 'c_1' }, 42, true)
    expect(数据()?.[0].values).toEqual(['华南', 42])
    r.pinInto({ id: 'c_1' }, '42', true)
    expect(数据()?.[0].values).toEqual(['华南'])
    // 摘到空 → 那一条跟着走（留一条空 values = 那张卡一个取值都不放行，整个空掉）
    r.pinInto({ id: 'c_1' }, '华南', true)
    expect(数据()).toBeUndefined()
  })

  it('C3：不按键那一路**与加修饰键之前逐位相同**（换掉 / 撤掉），包括落在那条多值收窄上的那一下', () => {
    const r = makeDrillRuntime(ladderWith(laddered({ onClick: 'narrow' })), {})
    r.VIEWS.c_1 = NARROW_VIEW
    r.SIDS.c_1 = '数据'
    // 换掉：另一个取值把这一条换成它自己
    r.pinInto({ id: 'c_1' }, '华东')
    r.pinInto({ id: 'c_1' }, '华南')
    expect(r.PINS['数据']).toEqual([{ gi: 0, values: ['华南'], from: 'c_1', name: '区域' }])
    // 撤掉：同一个取值再点一下（那时这一条只有这一个值）
    r.pinInto({ id: 'c_1' }, '华南')
    expect(r.PINS['数据']).toBeUndefined()
    // 落在那条**多值**收窄上的不按键一下 = 换成这一个（「不按键 = 换掉」的字面意思）。
    // 这是 C3 新开出来的一种状态（C3 之前一条恒只有一个值，够不着），旧的那些状态逐位不变。
    r.pinInto({ id: 'c_1' }, '华东', true)
    r.pinInto({ id: 'c_1' }, '华南', true)
    r.pinInto({ id: 'c_1' }, '华东')
    expect(r.PINS['数据']).toEqual([{ gi: 0, values: ['华东'], from: 'c_1', name: '区域' }])
  })

  it('C3：修饰键只对**收窄**那一支有意义——下钻那条路上按着也照旧一步一级', () => {
    const rt = makeDrillRuntime(ladderWith(laddered()), {})
    rt.VIEWS.c_2 = NARROW_VIEW
    rt.SIDS.c_2 = '数据'
    // 这张没配 `onClick:'narrow'` → 走 `drillInto`；第四位给真也不改它：`PATH` 是一条链，
    // 「同一个 (列, 取值) 上的两个取值」这种说法在下钻里不存在
    rt.hitCell({ id: 'c_2' }, '华东', false, true)
    expect(rt.PATH['数据']).toEqual([{ dimension: '区域', value: '华东' }])
    expect(rt.PINS['数据']).toBeUndefined()
    // 收窄那一张：同一个 `hitCell`，第四位为真就真的累加。
    // **先把路径放回原处**：`pinInto` 锁哪一列是 `cubeDimGrain` 按**当前层**现算的，上面那一钻
    // 把这一份源推到了第 1 层，不收回来这几条就落在列 1 上（那是另一列，与本条要验的无关）。
    rt.PATH['数据'] = pathOf(0)
    rt.VIEWS.c_1 = NARROW_VIEW
    rt.SIDS.c_1 = '数据'
    rt.hitCell({ id: 'c_1', onClick: 'narrow' }, '华东', false, true)
    rt.hitCell({ id: 'c_1', onClick: 'narrow' }, '华南', false, true)
    expect(rt.PINS['数据']).toEqual([{ gi: 0, values: ['华东', '华南'], from: 'c_1', name: '区域' }])
  })

  it('T10：一格被点 → `narrow` 那张去收窄（路径不动、容器不开），`drill` 那张照旧推路径', () => {
    const rt = makeDrillRuntime(ladderWith(laddered({ onClick: 'narrow' })), {})
    rt.VIEWS.c_1 = NARROW_VIEW
    rt.SIDS.c_1 = '数据'
    rt.hitCell({ id: 'c_1', onClick: 'narrow' }, '华东')
    expect(rt.PINS['数据']).toHaveLength(1)
    // 「面包屑不留步」与「自己不开容器」这两条是 T10 的定义，不是副作用
    expect(rt.PATH['数据']).toBeUndefined()
    expect(rt.box()).toBe(null)
    // 同一份源上另一张没配 onClick 的卡照旧往下钻（两条出口共用 `hitCell`）
    rt.VIEWS.c_2 = NARROW_VIEW
    rt.SIDS.c_2 = '数据'
    rt.hitCell({ id: 'c_2' }, '华东')
    expect(rt.PATH['数据']).toEqual([{ dimension: '区域', value: '华东' }])
    expect(rt.PINS['数据']).toHaveLength(1)
  })

  it('D2.2：点一格**跳走**——写 `JUMP`（字段名 + 那一个取值）并调 `go(目标页)`，不推路径也不收窄', () => {
    /** 切页那一步落在 `go` 上（Alpine 那侧），这一侧记下它被叫了几次、叫的是哪一页。 */
    const went: string[] = []
    const rt = makeDrillRuntime(ladderWith(laddered({ jump: { to: 'p2' } })), {}, {}, {
      app: { go: (id: string) => { went.push(id) } },
    })
    rt.VIEWS.c_1 = NARROW_VIEW
    rt.SIDS.c_1 = '数据'
    const card = { id: 'c_1', jump: { to: 'p2' } }
    // 热点与另外三档同一个出口：漏了它这张卡的鼠标都不变手型（读者以为它不能点）
    expect(rt.canJump(card)).toBe(true)
    expect(rt.hotAt(card)).toBe(true)
    rt.hitCell(card, '华东')
    // 存的是**字段名**，不是行轴列号：跳转跨页，目标页那份 cube 未必是同一份、下标更对不上
    // （由 `attachJump` 逐源现算，见 `jumpParamFor`）。缺省那半取的就是被点那一格的维度名。
    expect(rt.getJump()).toEqual({ page: 'p2', field: '区域', values: ['华东'], sources: undefined, from: 'c_1' })
    // 切页**复用** `go(`：分页态换 `tab`、瀑布态滚过去，两条路它今天都会
    expect(went).toEqual(['p2'])
    // 跳转既不是收窄也不是下钻：两份运行态一个字节都不动——数字要等目标页那一趟重画才变
    expect(rt.PINS['数据']).toBeUndefined()
    expect(rt.PATH['数据']).toBeUndefined()
    expect(rt.box()).toBe(null)
  })

  it('D2.2：`param.field` 显式给就按它走；算不出字段名 / 没有视图那两下**什么都不做**', () => {
    const went: string[] = []
    const rt = makeDrillRuntime(ladderWith(laddered()), {}, {}, {
      app: { go: (id: string) => { went.push(id) } },
    })
    rt.VIEWS.c_1 = NARROW_VIEW
    rt.SIDS.c_1 = '数据'
    // 显式给的字段名照抄，`sources` 原样带过去（收窄「哪些源吃」那自动的一半由 `jumpParamFor` 判）
    const card = { id: 'c_1', jump: { to: 'p2', param: { field: '城市', sources: ['其他'] } } }
    rt.hitCell(card, '华东')
    expect(rt.getJump()).toEqual({ page: 'p2', field: '城市', values: ['华东'], sources: ['其他'], from: 'c_1' })
    expect(went).toEqual(['p2'])

    // **没有视图就不跳**（与 `canNarrow` / `selectInto` 逐字同款）：热点都不该有，
    // 更不该带一条「在目标页上筛不着任何东西」的参数过去——那种跳法在屏幕上与没跳一样
    rt.VIEWS.c_1 = undefined
    expect(rt.canJump(card)).toBe(false)
    expect(rt.hotAt(card)).toBe(false)
    rt.hitCell(card, '华南')
    expect(rt.getJump()).toEqual({ page: 'p2', field: '城市', values: ['华东'], sources: ['其他'], from: 'c_1' })
    expect(went).toEqual(['p2'])

    // 视图在、但**轴上一列都没有**：缺省那半算不出字段名，于是这一下不动。
    // （`canJump` 在那里**照样为真**——它与 `canNarrow` 同一条判据，只问「视图在不在」；
    //  轴上空不空是渲染面那一侧的事：那种卡连一个可点的值都盖不出来，`hitCell` 根本收不到这一下。）
    rt.VIEWS.c_1 = { dims: [], dimNames: [], measures: [], drill: { grain: [], names: [] } }
    expect(rt.canJump({ id: 'c_1', jump: { to: 'p2' } })).toBe(true)
    rt.hitCell({ id: 'c_1', jump: { to: 'p2' } }, '华东')
    expect(rt.getJump()).toEqual({ page: 'p2', field: '城市', values: ['华东'], sources: ['其他'], from: 'c_1' })
    expect(went).toEqual(['p2'])
  })

  it('D2.2：读者用别的方式切页 → 参数走掉（红线 2）；切回**落点那一页**那一次不清', () => {
    const { rt } = makeShellRuntime(laddered({ jump: { to: 'p2' } }))
    let redraws = 0
    rt.setRedraw(() => { redraws += 1 })
    rt.setJump({ page: 'p2', field: '区域', values: ['华东'], from: 'c_1' })
    // 跳转自己那一下也走 `go`（`jumpInto` 写完 `JUMP` 之后才切）：落点就是它，那一次**不能清**
    // ——否则刚带过去的参数当场就没用了。判据是「去的那一页是不是落点」，不是「有没有切页」。
    rt.pageLeave('p2')
    expect(rt.getJump()).not.toBe(null)
    expect(redraws).toBe(0)
    // 读者点别的页签 / 大屏 `‹ ›` / 自动翻页：三处都只是 `go` 的调用方，清的也就是这一处
    rt.pageLeave('p3')
    expect(rt.getJump()).toBe(null)
    expect(redraws).toBe(1)
    // 已经清了：再切页不白重画一遍（那是一整篇归并）
    rt.pageLeave('p1')
    expect(redraws).toBe(1)
  })

  it('T10：图与表那两条热点路都收在 `hitCell` 上，且 `cubeDimGrain` 跟 `cubeDimNames` 一起内联', () => {
    const out = ladderWith(laddered({ onClick: 'narrow' }))
    // 图：这一下要按**这张卡自己的档位**分流；漏了判据就是「点图没反应」
    // D1.2 起是三档（下钻 / 收窄 / 高亮）——高亮那档同样要过这道闸，否则点图仍无反应
    // D2.2 起是四档：跳转那档不置旗的话，这一下冒到委托末尾会把抽屉关掉、把高亮清掉
    expect(out).toContain('if (!canNarrow(comp) && !canSelect(comp) && !canJump(comp) && !canDrill(comp)) return;')
    // 修饰键取的是**原生事件**（C3）：ECharts 把原生那一个裹在 `params.event.event` 里，
    // 直接读 `params.event.ctrlKey` 恒 undefined（点着 Ctrl 也不累加，且看不出来）
    expect(out).toContain('var raw = params.event && (params.event.event || params.event);')
    expect(out).toContain('hitCell(comp, value, fromBox(), addKey(raw));')
    // 表：委托两处（抽屉里的成员 / 画布）共用同一句，第三位是落点、第四位是修饰键（那个 DOM 事件）
    expect(out).toContain("hitCell(COMPS[dbox.getAttribute('data-cell')], dtr.__spDrill.v, true, addKey(e));")
    expect(out).toContain("hitCell(COMPS[cellBox.getAttribute('data-cell')], tr.__spDrill.v, false, addKey(e));")
    // 修饰键的唯一判据只有一处实现（三处调用各写一遍就会漂，而漂的那一处只有真按下去才知道）
    expect(out).toContain('function addKey(ev)')
    expect(out).toContain('return !!(ev && (ev.ctrlKey || ev.metaKey));')
    // 光标（图）与指针（表）同一个判据
    expect(out).toContain('hotAt(comp, !!slot)')
    // 行上盖值的判据与阶梯无关：没有阶梯的表照样能当筛选器；D1.2 起高亮那档也走这一条
    // （`data-pick` 落在行上，没有 `__spDrill` 的表点了没反应），D2.2 起跳转那档同理
    // （它连阶梯都不需要，漏了这句 = 一张只配了 `jump` 的表点了没反应）。
    // §22.4 起「有没有阶梯」由调用方以 `drillable` 传进来——就地读 `view.drill` 的话，
    // 明细卡（没有视图）会连这一句都进不去。
    expect(out).toContain(
      "if (comp.type === 'table' && (drillable || canNarrow(comp) || canSelect(comp) || canJump(comp))) stampRows(el, comp, result, slot);",
    )
    // 三样都在内联名单里（少一样 = 产物里 `ReferenceError`，而且是点到那一下才炸）。
    // `cubeDimGrain` 那一条**钉在筛选那一段上**：解 cube 的那一段里也有一份，对着整份 `out`
    // 断言的话这句恒真（见 `runtimeScriptOf`）
    expect(runtimeScriptOf(out)).toContain(cubeDimGrain.toString())
    expect(out).toContain('function attachPins()')
    expect(out).toContain('attachPins();')
    // 跳转参数那一条（D2）同款：函数在、重画里也叫了。它是**第五层收窄**唯一的挂载点，
    // 少这一句的症状是「跳到目标页什么都没变」——而那正是「跳了跟没跳一样」。
    expect(out).toContain('function attachJump()')
    expect(out).toContain('attachJump();')
  })

  it('D2.2：点一格跳走——分派排在四档最前、切页**复用** `go(`、切页处把参数清掉', () => {
    // **必须是多页的 doc**：`go` 那一串只在 `parts.tabbed`（多页且可交互）时才拼进产物——
    // 单页那份压根没有「切页」这回事，对着它断言 `go` 里的那一句是恒假的。
    // 这一条落地时真栽过一次：断言红着，而 `window.__reportPageLeave` 那半段明明就在产物里。
    const one = laddered({ jump: { to: 'p2' } })
    const out = ladderWith({
      ...one,
      pages: [...one.pages, { id: 'p2', title: '城市明细', components: [] }],
    })
    // ① 分派：四档里 `jump` 排在最前。它与 `onClick` 本该互斥（sidecar 报 `JUMP_WITH_ON_CLICK`），
    //    真同时写下来了（手改的定义）就以它为准——那句公告只有排在这里才落得下来。
    expect(out).toContain('function canJump(comp)')
    expect(out).toContain('function jumpInto(comp, value)')
    expect(out).toContain('if (canJump(comp)) jumpInto(comp, value);')
    // 判据一：这一点配的是跳转（`actAt` 回 `'jump'`）且有个目标页、视图在手。**不判阶梯、不判类型**
    // （类型是 sidecar 的事）——所以一张没有阶梯的表也能跳走，漏了它鼠标都不变手型
    // （与 `hotAt` 里那一条同一个出口）。**2026-09-25 起逐级**：`actAt` 那四级回落里，
    // 「卡片级 `jump`」是第三级——老定义（`jump` 挂在组件上、没有 `act`）照旧回 `'jump'`。
    expect(out).toContain("return actAt(comp) === 'jump' && !!jumpOf(comp) && !!VIEWS[comp.id];")
    expect(out).toContain('if (j && j.to) return \'jump\';')
    expect(out).toContain('if (canNarrow(comp) || canSelect(comp) || canJump(comp)) return true;')
    // ② 切页**复用** `go(`：不另写一套滚动（分页态换 `tab`、瀑布态滚过去，两条路它今天都会）
    expect(out).toContain('if (d && d.go) d.go(j.to);')
    // ③ 切页那几处都清了 `JUMP`（红线 2）。唯一入口是 `go`，而页签、跳转分派全走它——
    //    所以钩子挂在 `go` 那一句上；漏了它的症状是「读者回到目标页，它还筛着」。
    //    （从前还有大屏那只 `‹ ›` 与自动翻页两个调用方，2026-09-27 连大屏一起撤了。）
    expect(out).toContain('window.__reportPageLeave = function (id) {')
    expect(out).toContain('if (!JUMP || JUMP.page === id) return;')
    expect(out).toContain('if (window.__reportPageLeave) window.__reportPageLeave(id);')
    // 挂到 `$watch('tab')` 上认不出「这一跳是谁发起的」（两份状态都是 `tab`），所以不在那儿
    expect(out).not.toContain('$watch(\'tab\', function (v)')
  })

  /** 大屏那条路 2026-09-27 整条撤了（面板那一行是它唯一的开关）。**这里钉的是「撤干净了」**：
   *  产物里不该再有任何一处留下它的痕迹——少钉这一条的话，将来谁把 `screenNav` / `SCREEN_PAGER`
   *  之类的东西拼回来，只要不接面板就不会有人发现。 */
  it('大屏撤干净了：产物里没有 stage、没有缩放脚本、没有那只页码、也没有那串页码状态', () => {
    const html = snapshotHtml(twoPages(), VALUES, RUNTIME)
    for (const gone of ['sp-stage', 'fitStage', 'spager', 'autoTick', 'pgs:', 'pv()', 'nx()']) {
      expect(html).not.toContain(gone)
    }
  })

  it('T10：收窄条——一条都没有时藏着；压上一条就露面，写清是哪一维、哪个值', () => {
    const { rt, nbar } = makeShellRuntime(laddered({ onClick: 'narrow' }), {
      ...LABELS,
      // C3 之后是三个词：标签说明（顺带说怎么多选）、逐条摘、整行清
      narrow: { label: '联动收窄', clear: '清除全部收窄', removeOne: '取消这一个取值' },
    })
    rt.updateNarrowBar()
    expect(nbar.hidden).toBe(true)
    expect(nbar.innerHTML).toBe('')
    rt.PINS['数据'] = [{ gi: 0, values: ['华东'], from: 'c_1', name: '区域' }]
    rt.updateNarrowBar()
    expect(nbar.hidden).toBe(false)
    expect(nbar.innerHTML).toContain('class="nbar-chip"')
    expect(nbar.innerHTML).toContain('data-narrow-src="数据"')
    expect(nbar.innerHTML).toContain('data-narrow-gi="0"')
    expect(nbar.innerHTML).toContain('data-narrow-from="c_1"')
    // 取值也写进属性（C3）：撤的时候要认到**那一个取值**，不认值就只能把整条摘掉
    expect(nbar.innerHTML).toContain('data-narrow-val="华东"')
    // 「哪一维：哪个值」两样都写——只写一个值读者认不出它锁的是哪一维
    expect(nbar.innerHTML).toContain('区域：华东')
    // 那枚 ✕ 的无障碍名与悬停说明是**同一句**，而它说的是**摘这一个取值**（`NARROW.removeOne`）
    expect(nbar.innerHTML).toContain('aria-label="取消这一个取值"')
    expect(nbar.innerHTML).toContain('title="取消这一个取值"')
    // 而**看得见的**那截是「维：值 ✕」——无障碍名不是按钮上的字（写成 `>取消这一个取值<` 就想反了）
    expect(nbar.innerHTML).toContain('>区域：华东 ✕</button>')
    // 整行末尾那颗是**另一件事**（清全部），所以是另一颗键、另一句话
    expect(nbar.innerHTML).toContain('class="nbar-clear"')
    expect(nbar.innerHTML).toContain('data-narrow-clear="数据"')
    expect(nbar.innerHTML).toContain('>清除全部收窄</button>')
    // 撤掉之后整条收回去：`hidden` 与内容一起（只清内容会在工具条里留一条空白条）
    delete rt.PINS['数据']
    rt.updateNarrowBar()
    expect(nbar.hidden).toBe(true)
    expect(nbar.innerHTML).toBe('')
  })

  it('C3：一条收窄压着好几个取值 → **每个取值各一枚标签**（各有各的 ✕），末尾还有一颗清全部', () => {
    const { rt, nbar } = makeShellRuntime(laddered({ onClick: 'narrow' }), {
      ...LABELS,
      narrow: { label: '联动收窄', clear: '清除全部收窄', removeOne: '取消这一个取值' },
    })
    rt.PINS['数据'] = [{ gi: 0, values: ['华东', '华南'], from: 'c_1', name: '区域' }]
    rt.updateNarrowBar()
    // 判据是**枚数**而不是「含不含那两个值」：一条一枚的话，第二个取值只是串在同一个按钮里
    // 当字面文本（`区域：华东` 那一枚的 title 还是「取消这一个取值」，按下去却把两个值一起撤了）
    expect(nbar.innerHTML.split('class="nbar-chip"').length - 1).toBe(2)
    expect(nbar.innerHTML).toContain('data-narrow-val="华东"')
    expect(nbar.innerHTML).toContain('data-narrow-val="华南"')
    expect(nbar.innerHTML).toContain('>区域：华东 ✕</button>')
    expect(nbar.innerHTML).toContain('>区域：华南 ✕</button>')
    // 两枚标签共用同一份身份（源 + 列 + 谁压的），分得开的只有那个取值
    expect(nbar.innerHTML.split('data-narrow-from="c_1"').length - 1).toBe(2)
    // 两条**不同**的收窄（两列）各自一枚，不因为都在同一份源上就并成一枚
    rt.PINS['数据'] = [
      { gi: 0, values: ['华东', '华南'], from: 'c_1', name: '区域' },
      { gi: 1, values: ['2026-01-01T00:00:00'], from: 'c_1', name: '订单日期月' },
    ]
    rt.updateNarrowBar()
    expect(nbar.innerHTML.split('class="nbar-chip"').length - 1).toBe(3)
    // 清全部那颗**一行一颗**（行 = 一份源），不是一枚标签一颗
    expect(nbar.innerHTML.split('class="nbar-clear"').length - 1).toBe(1)
  })

  it('D2.4：跳转条——那条参数在时才露面，写清「从哪一页带过来的」与「维：值」', () => {
    const { rt, nbar } = makeShellRuntime(laddered({ jump: { to: 'p2' } }), {
      ...LABELS,
      jump: { from: '从『{page}』带过来的', clear: '撤掉这条跳转条件' },
    })
    // 没跳过：条收着（与收窄那一族同款——空条会在工具条里留一条空白）
    rt.updateNarrowBar()
    expect(nbar.hidden).toBe(true)
    expect(nbar.innerHTML).toBe('')

    rt.setJump({ page: 'p2', field: '区域', values: ['华东'], from: 'c_1' })
    rt.updateNarrowBar()
    expect(nbar.hidden).toBe(false)
    // **页名是从发起那张卡在哪一页查出来的**，不是落点 `JUMP.page`——读者刚看的就是落点那一页，
    // 说「从『落点』带过来的」等于什么都没说。这里 `c_1` 在 `laddered` 的那一页上（`经营概览`）。
    expect(nbar.innerHTML).toContain('从『经营概览』带过来的')
    // 「维：值」两样都写——只写一个值读者认不出被筛的是哪一维（与收窄那枚标签同一个理由）
    expect(nbar.innerHTML).toContain('>区域：华东 ✕</button>')
    // 那颗 ✕ 认的是**属性**不是「第几枚」：`JUMP` 是一条条件（不是一组），所以只有一个属性
    expect(nbar.innerHTML).toContain('data-jump-clear="1"')
    expect(nbar.innerHTML).toContain('aria-label="撤掉这条跳转条件"')
    expect(nbar.innerHTML).toContain('title="撤掉这条跳转条件"')
    // 无障碍名不是按钮上的字（写成 `>撤掉这条跳转条件<` 就想反了）
    expect(nbar.innerHTML).not.toContain('>撤掉这条跳转条件<')

    // 撤掉 → 条收回去（`hidden` 与内容一起：只清内容会在工具条里留一条空白条）
    rt.setJump(null)
    rt.updateNarrowBar()
    expect(nbar.hidden).toBe(true)
    expect(nbar.innerHTML).toBe('')
  })

  it('D2.4：跳转条那枚 ✕ 清的是整条 `JUMP` 并重画，**不切页**', () => {
    const { rt, click } = makeShellRuntime(laddered({ jump: { to: 'p2' } }), {
      ...LABELS,
      jump: { from: '从『{page}』带过来的', clear: '撤掉这条跳转条件' },
    })
    let redraws = 0
    rt.setRedraw(() => { redraws += 1 })
    rt.setJump({ page: 'p2', field: '区域', values: ['华东'], from: 'c_1' })
    // 认那条属性（`data-jump-clear`），与收窄那两颗各认各的：三支互不重叠，抄串一处就是
    // 「按一个撤掉另一个」
    click({ closest: (sel: string) => (sel === '[data-jump-clear]' ? { getAttribute: () => '1' } : null) })
    expect(rt.getJump()).toBe(null)
    expect(redraws).toBe(1)
    // 点别处一声不响：不重画、参数也不动（判据是那一个属性，不是「点了工具条里任何东西」）
    rt.setJump({ page: 'p2', field: '区域', values: ['华东'], from: 'c_1' })
    click({ closest: () => null })
    expect(rt.getJump()).not.toBe(null)
    expect(redraws).toBe(1)
    // **那一行不是 ✕ 自己擦的**：✕ 只清 `JUMP` 再叫一次重画，条与目标页的数字都在那一次重画里
    // 一起更新（`updateNarrowBar` 挂在 `redraw` 上）。漏了这一句的症状正是「✕ 按下去，
    // 参数没了，条还挂着」——而那种残留会一直挂到下一次别的什么触发重画。
    expect(ladderWith(laddered({ jump: { to: 'p2' } }))).toContain('updateNarrowBar();')
  })

  it('D2.4：认不出「从哪一页来」时**整句不写**——那截是说明不是出口，那颗 ✕ 照旧在', () => {
    const { rt, nbar } = makeShellRuntime(laddered({ jump: { to: 'p2' } }), {
      ...LABELS,
      jump: { from: '从『{page}』带过来的', clear: '撤掉这条跳转条件' },
    })
    // `from` 指一张这篇里不存在的卡（手改的定义）→ `jumpFromTitle` 认不出来。
    // 拼半句话（「从『』带过来的」）比不写更坏，而**整条藏起来更坏**——那时读者连那颗 ✕ 都没了，
    // 而参数照样在收窄（收窄在 `header.param` 上，与这一行画不画得出来无关）。
    rt.setJump({ page: 'p2', field: '区域', values: ['华东'], from: '不存在的卡' })
    rt.updateNarrowBar()
    expect(nbar.hidden).toBe(false)
    expect(nbar.innerHTML).not.toContain('带过来的')
    expect(nbar.innerHTML).toContain('data-jump-clear="1"')
    expect(nbar.innerHTML).toContain('>区域：华东 ✕</button>')
  })

  it('收窄 / 跳转那两枚标签印的是**人话**（零点的时间不印），身份属性仍是一个字不动的原值', () => {
    // 2026-09-26：这一栏也是读者要读的字，与面包屑、下拉选项同一条规则（`report-format.plainText`）。
    // 而 `data-narrow-val` 是**认值**用的（撤那一枚时要认到它），必须原样——两件事分开写，
    // 别图省事把 `sv` 抹了：抹了就是「撤不掉这一枚」。
    const { rt, nbar } = makeShellRuntime(laddered({ onClick: 'narrow', jump: { to: 'p2' } }), {
      ...LABELS,
      narrow: { label: '联动收窄', clear: '清除全部收窄', removeOne: '取消这一个取值' },
      jump: { from: '从『{page}』带过来的', clear: '撤掉这条跳转条件' },
    })
    rt.PINS['数据'] = [{ gi: 1, values: ['2026-01-01T00:00:00'], from: 'c_1', name: '订单日期月' }]
    rt.setJump({ page: 'p2', field: '订单日期月', values: ['2026-01-01T00:00:00'], from: 'c_1' })
    rt.updateNarrowBar()
    expect(nbar.innerHTML.split('>订单日期月：2026-01-01 ✕</button>').length - 1).toBe(2)
    expect(nbar.innerHTML).not.toContain('>订单日期月：2026-01-01T00:00:00 ✕</button>')
    expect(nbar.innerHTML).toContain('data-narrow-val="2026-01-01T00:00:00"')
  })

  it('D2.4：跳转那一行排在收窄那几行**前面**，两族的说明各归各行', () => {
    const { rt, nbar } = makeShellRuntime(laddered({ onClick: 'narrow', jump: { to: 'p2' } }), {
      ...LABELS,
      narrow: { label: '联动收窄', clear: '清除全部收窄', removeOne: '取消这一个取值' },
      jump: { from: '从『{page}』带过来的', clear: '撤掉这条跳转条件' },
    })
    rt.PINS['数据'] = [{ gi: 0, values: ['华南'], from: 'c_1', name: '区域' }]
    rt.setJump({ page: 'p2', field: '区域', values: ['华东'], from: 'c_1' })
    rt.updateNarrowBar()
    // 两行、各有各的说明：跳转那行说的是「从哪儿来」，收窄那行说的是「这是什么、怎么多选」。
    // 少了任一句，那一行就退化成「一排认不出来的标签」——而两族的取值可以长得一模一样
    // （读者跳过来的条件和他在这一页点出来的条件都可能是「区域：华东」），所以说明**必须**
    // 逐行给，不能共用一个栏标题。
    expect(nbar.innerHTML.split('class="nbar-row"').length - 1).toBe(2)
    expect(nbar.innerHTML.indexOf('从『经营概览』带过来的')).toBeLessThan(nbar.innerHTML.indexOf('联动收窄'))
    expect(nbar.innerHTML).toContain('>区域：华东 ✕</button>')
    expect(nbar.innerHTML).toContain('>区域：华南 ✕</button>')
    // 两族各认各的属性：跳转那颗 `data-jump-clear`，收窄那两颗 `data-narrow-*`
    expect(nbar.innerHTML.split('data-jump-clear').length - 1).toBe(1)
    expect(nbar.innerHTML.split('data-narrow-src').length - 1).toBe(1)
    expect(nbar.innerHTML.split('data-narrow-clear').length - 1).toBe(1)
  })

  it('T10：收窄条上那枚 ✕ 撤的是**那一个取值**（认源 + 行列 + 谁压的 + 值），撤完就重画', () => {
    const { rt, click } = makeShellRuntime(laddered({ onClick: 'narrow' }))
    let redraws = 0
    rt.setRedraw(() => { redraws += 1 })
    // 同一张卡在两条列上各压一条、另一张卡再压一条：只按卡片认会把前两条一起撤掉
    rt.PINS['数据'] = [
      { gi: 0, values: ['华东'], from: 'c_1', name: '区域' },
      { gi: 1, values: ['2026-01-01T00:00:00'], from: 'c_1', name: '订单日期月' },
      { gi: 0, values: ['华北'], from: 'c_2', name: '区域' },
    ]
    const chip = (attrs: Record<string, string>) => ({
      closest: (sel: string) =>
        sel === '[data-narrow-src]' ? { getAttribute: (k: string) => attrs[k] ?? null } : null,
    })
    click(chip({ 'data-narrow-src': '数据', 'data-narrow-gi': '1', 'data-narrow-from': 'c_1',
                 'data-narrow-val': '2026-01-01T00:00:00' }))
    expect(rt.PINS['数据']?.map((p) => `${p.gi}@${p.from}`)).toEqual(['0@c_1', '0@c_2'])
    expect(redraws).toBe(1)
    // 撤最后一条 → 整个键都没了（`allowMask` 读的是 `?? []`，空数组与没键同义，而条上要的是没有行）
    click(chip({ 'data-narrow-src': '数据', 'data-narrow-gi': '0', 'data-narrow-from': 'c_1',
                 'data-narrow-val': '华东' }))
    click(chip({ 'data-narrow-src': '数据', 'data-narrow-gi': '0', 'data-narrow-from': 'c_2',
                 'data-narrow-val': '华北' }))
    expect(rt.PINS['数据']).toBeUndefined()
    expect(redraws).toBe(3)
    // 点别处（没有那几个属性）一声不响：不重画、也不撤任何一条
    click({ closest: () => null })
    expect(redraws).toBe(3)
  })

  it('C3：一枚 ✕ 只摘**它那一个取值**（同一条上的另外几个照旧压着）；摘空了那一条才消失', () => {
    const { rt, click } = makeShellRuntime(laddered({ onClick: 'narrow' }))
    let redraws = 0
    rt.setRedraw(() => { redraws += 1 })
    rt.PINS['数据'] = [{ gi: 0, values: ['华东', '华南'], from: 'c_1', name: '区域' }]
    const chip = (val: string) => ({
      closest: (sel: string) =>
        sel === '[data-narrow-src]'
          ? { getAttribute: (k: string) => ({ 'data-narrow-src': '数据', 'data-narrow-gi': '0',
              'data-narrow-from': 'c_1', 'data-narrow-val': val } as Record<string, string>)[k] ?? null }
          : null,
    })
    click(chip('华东'))
    // **那一条还在**（这是 C3 的核心：逐条摘不是逐条撤），少的只是华东
    expect(rt.PINS['数据']).toEqual([{ gi: 0, values: ['华南'], from: 'c_1', name: '区域' }])
    expect(redraws).toBe(1)
    // 值的比法与 `pinInto` 同一口径（`String()`）：数字维度上 `42` 与 `'42'` 是同一个取值
    rt.PINS['数据'] = [{ gi: 0, values: [42, 7], from: 'c_1', name: '区域' }]
    click(chip('42'))
    expect(rt.PINS['数据']).toEqual([{ gi: 0, values: [7], from: 'c_1', name: '区域' }])
    // 摘掉最后一个取值 → 那一条跟着走（留一条空 values 会让收窄条画出一枚没有字的标签，
    // 而 `allowMask` 那边它会变成「一个取值都不放行」= 那张卡整个空掉）
    click(chip('7'))
    expect(rt.PINS['数据']).toBeUndefined()
    expect(redraws).toBe(3)
    // 值对不上（同一列上那条的取值换过一轮之后的残影）**一颗都不摘**
    rt.PINS['数据'] = [{ gi: 0, values: ['华东'], from: 'c_1', name: '区域' }]
    click(chip('华南'))
    expect(rt.PINS['数据']).toEqual([{ gi: 0, values: ['华东'], from: 'c_1', name: '区域' }])
    expect(redraws).toBe(4)
  })

  it('C3：整行末尾那颗「清除全部收窄」撤光**这一份源**的收窄，别的源一条不动', () => {
    const { rt, click } = makeShellRuntime(laddered({ onClick: 'narrow' }))
    let redraws = 0
    rt.setRedraw(() => { redraws += 1 })
    rt.PINS['数据'] = [
      { gi: 0, values: ['华东', '华南'], from: 'c_1', name: '区域' },
      { gi: 1, values: ['2026-01-01T00:00:00'], from: 'c_2', name: '订单日期月' },
    ]
    rt.PINS['另一份源'] = [{ gi: 0, values: ['甲'], from: 'c_3', name: '区域' }]
    // 那一行末尾那颗**不带** `data-narrow-src`（它是兄弟节点，不是那一枚标签）——所以走的
    // 是另一支；带上的话上面那一支会先拦下它，而那支一个取值都摘不掉（它的 `data-narrow-val` 是空的）
    const clearBtn = {
      closest: (sel: string) =>
        sel === '[data-narrow-clear]' ? { getAttribute: () => '数据' } : null,
    }
    click(clearBtn)
    expect(rt.PINS['数据']).toBeUndefined()
    expect(rt.PINS['另一份源']).toHaveLength(1)
    expect(redraws).toBe(1)
  })

  it('T10：每轮重画把 `PINS` 整体挂到 cube 头上（撤掉的那条也必须跟着消失）', () => {
    const { rt } = makeShellRuntime(laddered({ onClick: 'narrow' }))
    const cube: { header: { pins?: unknown } } = { header: {} }
    rt.setCube('数据', cube)
    rt.PINS['数据'] = [{ gi: 0, values: ['华东'], from: 'c_1', name: '区域' }]
    rt.attachPins()
    expect(cube.header.pins).toEqual(rt.PINS['数据'])
    // 撤掉之后那一轮挂上去的是 `undefined`——**残留的表头会继续收窄**，而屏幕上没有任何东西
    // 说得清为什么（那种「少了一行」查不出来）
    delete rt.PINS['数据']
    rt.attachPins()
    expect(cube.header.pins).toBeUndefined()
  })

  it('D2：跳转参数挂到 cube 头上——只挂目标页那份源、只挂认得出的那一列、撤掉要跟着消失', () => {
    /** 两页两份源：`c_1` 在概览页（发起页），`c_2` 与筛选器在明细页（目标页），`c_3` 另挂一份源。
     *  取「页 + 源」这两个维度，是因为红线 1 落的正是这两样（见 `pageCardIds`）。 */
    const doc: ReportDoc = {
      version: '1.0',
      report: { name: '销售月报' },
      dataSources: [{ id: '数据', datasetId: 'ds-1' }, { id: '其他', datasetId: 'ds-2' }],
      pages: [
        { id: 'p1', title: '经营概览',
          components: [{ id: 'c_1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, onClick: 'narrow' }] },
        { id: 'p2', title: '明细',
          components: [
            { id: 'c_2', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 } },
            { id: 'c_3', type: 'chart', layout: { x: 0, y: 4, w: 12, h: 4 }, data: { source: '其他' } },
            { id: 'f_1', type: 'filter', layout: { x: 0, y: 8, w: 12, h: 2 } },
          ] },
      ],
    }
    const { rt } = makeShellRuntime(doc)
    const grain = (names: string[]) => ({ grain: names.map((name) => ({ name, type: 'string', dict: [] })) })
    const cubeA: { header: { grain?: unknown; param?: unknown } } = { header: grain(['区域', '城市']) }
    const cubeB: { header: { grain?: unknown; param?: unknown } } = { header: grain(['区域', '城市']) }
    rt.setCube('数据', cubeA)
    rt.setCube('其他', cubeB)
    rt.attachJump()
    // 没跳过：两个都**不该有那个键**（不是「挂了个空的」——那会让 `allowMask` 多走一段）
    expect(cubeA.header.param).toBeUndefined()
    expect(cubeB.header.param).toBeUndefined()

    rt.setJump({ page: 'p2', field: '区域', values: ['华东'], from: 'c_1' })
    rt.attachJump()
    // `ids` 是**目标页上这份源**的卡：筛选器格子不算（它不取数，也没有 `allowMask` 那一趟）
    expect(cubeA.header.param).toEqual({ gi: 0, values: ['华东'], ids: ['c_2'], name: '区域' })
    // 另一份源照吃同一条（字段名在它的轴上认得出）——「哪些源吃」是自动的那一半
    expect(cubeB.header.param).toEqual({ gi: 0, values: ['华东'], ids: ['c_3'], name: '区域' })

    // **认不出那一列就不挂**：按一个别的列去收窄是静默筛错，比不筛坏得多
    rt.setJump({ page: 'p2', field: '这个字段不在轴上', values: ['华东'], from: 'c_1' })
    rt.attachJump()
    expect(cubeA.header.param).toBeUndefined()

    // **目标页上这份源没有卡** → 整条不挂（`ids` 空着与「没挂」在 `allowMask` 里是同一件事）。
    // 这里跳回概览页：那份源在概览页只有 `c_1`，而另一份源在那一页一张卡都没有。
    rt.setJump({ page: 'p1', field: '区域', values: ['华东'], from: 'c_2' })
    rt.attachJump()
    expect(cubeB.header.param).toBeUndefined()
    // 有的那份源照挂，`ids` 是**那一页**的卡——反向跳也一样，红线 1 划的是「哪一页」，
    // 不是「谁点的」（所以发起页自己那张卡跳回自己这页时也在里面，见 `pageCardIds`）
    expect(cubeA.header.param).toEqual({ gi: 0, values: ['华东'], ids: ['c_1'], name: '区域' })

    // `sources` 收窄「哪些源吃」那自动的一半（与报表筛选器 `sources` 同一口径）
    rt.setJump({ page: 'p2', field: '区域', values: ['华东'], sources: ['其他'], from: 'c_1' })
    rt.attachJump()
    expect(cubeA.header.param).toBeUndefined()
    expect(cubeB.header.param).toEqual({ gi: 0, values: ['华东'], ids: ['c_3'], name: '区域' })

    // 撤掉（切页那一处清 `JUMP`，红线 2）之后那一轮挂上去的是 `undefined`
    rt.setJump(null)
    rt.attachJump()
    expect(cubeA.header.param).toBeUndefined()
    expect(cubeB.header.param).toBeUndefined()
  })

  it('判据 5：链里没有链尾步时，可点性逐位等于旧判据（`||` 右半句一声不响）', () => {
    const html = ladderWith(laddered())
    const rt = atLevel(makeDrillRuntime(html))
    // 右半句确实进了产物——这条断言是拿来证伪「补丁没落地」的
    expect(html).toContain('var tail = boxStep(comp.id, at.j);')
    // 烘出来的 `hows` 里一个容器步都没有、`BOX_STEPS` 更是空表：右半句唯一的凭据（`tail` 与
    // `view`）没有任何一组输入能取到，于是它恒为假
    expect(rt.DRILL_HOWS).toEqual({ c_1: ['原位', '原位'] })
    expect(rt.BOX_STEPS).toEqual({})
    // 于是逐层逐位等于老那句 `j + n < len`（表 n = 1，三级阶梯 → 只在前两级可点）
    for (let j = 0; j <= LADDER.length; j += 1) {
      rt.PATH['数据'] = pathOf(j)
      expect(rt.canDrill({ id: 'c_1' })).toBe(j + 1 < LADDER.length)
    }
  })

  it('判据 5：末步是链尾步时，最后一维那一格长出热点；点下去路径补到最后一级、热点收回', () => {
    const steps: DrillStepSpec[] = [
      { from: '区域', to: '订单日期月' },
      { from: '订单日期月', to: '订单日期日' },
      { from: '订单日期日', how: '抽屉', view: 'p_view' },
    ]

    const rt = atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps } }))))
    // `hows` 与 `names` **不等长**（三级阶梯配三步）——这正是 §6.6 说的那条，别写成等长。
    // 末位是 `抽屉` 而不是第三个词：链尾步的「展开方式」也是容器，认它靠 `BOX_STEPS` 的 `tail`
    expect(rt.DRILL_HOWS).toEqual({ c_1: ['原位', '原位', '抽屉'] })
    rt.PATH['数据'] = pathOf(2)
    // 轴已经画满（2 + 1 < 3 是 false），但这一步是**配了视图的**链尾步 → 给热区
    expect(rt.canDrill({ id: 'c_1' })).toBe(true)
    expect(rt.box()).toBe(null)
    rt.drillInto({ id: 'c_1' }, '2026-03-15')
    expect(rt.PATH['数据']).toEqual([...pathOf(2), { dimension: '订单日期日', value: '2026-03-15' }])
    // 链尾那一下**开容器**，`openDepth` 是**推进之前**的路径长（§6.6：它一身两职——发起卡片
    // 停在这一层，路径退到这一层或更浅就自动关）。写成推进之后的 3 的话，发起卡片会去渲染
    // 一个它从来没有过的深度，自动关也永远不触发。
    // 壳是**抽屉**：那一步写的就是它（链尾步的容器只有 `how` 这一个说法）。
    expect(rt.box()).toEqual({ src: '数据', compId: 'c_1', openDepth: 2, kind: 'box' })
    // 链走完了：再点没有下一步，热点收回（这一格只显示、不再可点）
    expect(rt.canDrill({ id: 'c_1' })).toBe(false)
  })

  it('判据 5：`原位` 那一下不开抽屉，且把已有的抽屉关掉（方式由被点的卡片自己定）', () => {
    // 同一条路径、同一级，两张卡片配得不一样：`c_1` 那一步是抽屉、`c_2` 那一步是 `原位`。
    // 抽屉那一下开容器，`原位` 那一下不开、而且把挂着的容器让出去——同一级点出两种结果，
    // 差别只在**被点的那张卡片自己的那一步**（这就是判据 5 那句的落点）。
    const steps: DrillStepSpec[] = [{ from: '区域', to: '订单日期月', how: '抽屉' }]
    const rt = atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps } }))))
    rt.VIEWS.c_2 = { drill: { names: LADDER } }
    rt.SIDS.c_2 = '数据'
    rt.PATH['数据'] = pathOf(0)
    rt.drillInto({ id: 'c_1' }, '华东')
    expect(rt.PATH['数据']).toHaveLength(1)
    expect(rt.box()).not.toBe(null)
    // 摆回同一级、点那张 `原位` 的卡片：路径照旧推进，容器收掉
    rt.PATH['数据'] = pathOf(0)
    rt.drillInto({ id: 'c_2' }, '华东')
    expect(rt.PATH['数据']).toHaveLength(1)
    expect(rt.box()).toBe(null)
  })

  it('冻结中的发起卡片：画布上那一下不做事（它只显示，路径与容器逐位不变）', () => {
    // 开容器的那张卡停在 `openDepth` 那一级（冻结），**可它脚下这一级在真实路径上已经过去了**。
    // 于是画布上再点它自己 ＝ 拿这一级的过滤值去锁下一级的维度名；下一步若是 `原位`，还会
    // 顺手把容器关掉——读者看到的是「点一下：后台换了一级、抽屉没了」，所以这一下不做任何事。
    // 容器里点它是另一回事（第三位 `inBox`）：那才是「在容器里接着往下钻」。
    const steps: DrillStepSpec[] = [
      { from: '区域', to: '订单日期月', how: '抽屉' },
      { from: '订单日期月', to: '订单日期日' },
    ]
    const rt = atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps } }))))
    rt.PATH['数据'] = pathOf(0)
    rt.drillInto({ id: 'c_1' }, '华东')
    const opened = rt.box()
    expect(opened).toEqual({ src: '数据', compId: 'c_1', openDepth: 0, kind: 'box' })
    // 冻结着：路径**比开启深度深**（自动关那一条不成立），画布上那一下什么都不做
    expect(rt.PATH['数据']).toHaveLength(1)
    rt.drillInto({ id: 'c_1' }, '2026-03')
    expect(rt.PATH['数据']).toHaveLength(1)
    expect(rt.box()).toEqual(opened)
    // 别的卡片照旧（它不是发起人，没被冻）：这一下走第 1 级、`原位` 把容器让出去
    rt.VIEWS.c_2 = { drill: { names: LADDER } }
    rt.SIDS.c_2 = '数据'
    rt.drillInto({ id: 'c_2' }, '2026-03')
    expect(rt.PATH['数据']).toHaveLength(2)
    expect(rt.box()).toBe(null)
  })

  it('判据 12：`抽屉` 那一下开的是**成员抽屉**，冻结值与容器配置都取自那一步', () => {
    // 三步：抽屉（第 0 步，带成员集合）→ 原位 → 链尾。容器配置在产物里烘成
    // `BOX_STEPS[compId][j]`，与 `DRILL_HOWS` 同一条链、同一个门槛（§4/§6.6）。
    const steps: DrillStepSpec[] = [
      { from: '区域', to: '订单日期月', how: '抽屉', members: ['c_1', 'c_2'] },
      { from: '订单日期月', to: '订单日期日' },
      { from: '订单日期日', how: '抽屉', view: 'p_view' },
    ]
    const html = ladderWith(laddered({ drill: { steps } }))
    // `DRILL_HOWS` 里那三条一句不少；`BOX_STEPS` 里只有两条——下标 0 是作者配的那些，下标 2 是
    // 链尾步那一位（`tail: true` 认身份、`view` 说内容）。中间的 `原位` 步两个表都不进（它不开容器）。
    expect(html).toContain('"c_1":{"0":{"members":["c_1","c_2"]},"2":{"tail":true,"view":"p_view"}}')

    const rt = atLevel(makeDrillRuntime(html))
    expect(rt.DRILL_HOWS).toEqual({ c_1: ['抽屉', '原位', '抽屉'] })
    rt.PATH['数据'] = pathOf(0)
    rt.drillInto({ id: 'c_1' }, '华东')
    expect(rt.PATH['数据']).toHaveLength(1)
    // `openDepth` = **推进之前**的路径长（第 0 步 → 0）；容器配置由那一步自己查出来
    expect(rt.box()).toEqual({ src: '数据', compId: 'c_1', openDepth: 0, kind: 'box' })
    expect(rt.boxStep('c_1', 0)).toEqual({ members: ['c_1', 'c_2'] })
    // 别的那几步读出来是 `null`（这一步没配容器配置；这里既是「下标没配」也是「不是容器步」）
    expect(rt.boxStep('c_1', 1)).toBe(null)
    expect(rt.boxStep('c_1', 9)).toBe(null)
    expect(rt.boxStep('不在表里', 0)).toBe(null)
  })

  /** 判据 11 / §4.1：`kind` 由**被点那一步**定，读者不选。两条壳走的是**同一个状态机**——
   *  所以这里对的不只是 `kind` 那一位，还有「另外三位逐字相同」。 */
  it('判据 11：`弹窗` 步开的是弹窗，配置里只有一个 `kind`（它压根不带成员）', () => {
    const steps: DrillStepSpec[] = [{ from: '区域', to: '订单日期月', how: '弹窗' }]
    const html = ladderWith(laddered({ drill: { steps } }))
    // `弹窗` 步的容器**就是 `how` 自己**，没有第二个说法；`members` 那条路它不走（sidecar 的允许键
    // 表里没有它），所以这里一个 `members` 都不该出现——写了就是「永远读不到的死配置」。
    expect(html).toContain('"c_1":{"0":{"kind":"modal"}}')
    expect(html).not.toContain('"members"')
    const rt = atLevel(makeDrillRuntime(html))
    expect(rt.DRILL_HOWS).toEqual({ c_1: ['弹窗'] })
    expect(rt.BOX_STEPS).toEqual({ c_1: { 0: { kind: 'modal' } } })
    rt.PATH['数据'] = pathOf(0)
    rt.drillInto({ id: 'c_1' }, '华东')
    expect(rt.box()).toEqual({ src: '数据', compId: 'c_1', openDepth: 0, kind: 'modal' })
    // 容器里那几张照旧是**发起卡片自己**（`弹窗` 步的成员集合恒空，与 `members` 为空的抽屉同款）
    expect(rt.members()).toEqual(['c_1'])
  })

  it('判据 11：链尾步的两条壳都认，开哪种**由它自己的 `how`** 说', () => {
    const run = (how: '抽屉' | '弹窗') => {
      const steps: DrillStepSpec[] = [
        { from: '区域', to: '订单日期月' },
        { from: '订单日期月', to: '订单日期日' },
        { from: '订单日期日', how, view: 'p_view' },
      ]
      const rt = atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps } }))))
      rt.PATH['数据'] = pathOf(2)
      rt.drillInto({ id: 'c_1' }, '2026-03-15')
      return rt
    }
    expect(run('弹窗').box()?.kind).toBe('modal')
    const box = { src: '数据', compId: 'c_1', openDepth: 2, kind: 'box' }
    expect(run('抽屉').box()).toEqual(box)
    // **缺省那一侧一个字都不多落**：`kind` 只在 `弹窗` 那侧写（`.sbox[data-kind]` 的初值就是 `box`）。
    // 链尾步恒带 `tail: true` ——那是 `canDrill` 认身份的凭据，两种壳都得有；`view` 是内容那一半。
    expect(run('抽屉').BOX_STEPS).toEqual({ c_1: { 2: { tail: true, view: 'p_view' } } })
    expect(run('弹窗').BOX_STEPS).toEqual({ c_1: { 2: { tail: true, view: 'p_view', kind: 'modal' } } })
  })

  it('§6.6 第 5 行：抽屉里点成员（`原位` 那一层）→ 路径 +1 而这一屏**一个字都不改**', () => {
    const steps: DrillStepSpec[] = [
      { from: '区域', to: '订单日期月', how: '抽屉', members: ['c_2'] },
      { from: '订单日期月', to: '订单日期日' },
      { from: '订单日期日', how: '抽屉', view: 'p_view' },
    ]
    const rt = atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps } }))))
    rt.PATH['数据'] = pathOf(0)
    rt.drillInto({ id: 'c_1' }, '华东')
    const opened = rt.box()
    expect(opened).toEqual({ src: '数据', compId: 'c_1', openDepth: 0, kind: 'box' })
    // 抽屉里那一下（第三位 = true）走的是**第 1 级**，而那一级是 `原位`：路径 +1，看的那一屏逐位不变
    rt.drillInto({ id: 'c_1' }, '2026-03', true)
    expect(rt.PATH['数据']).toHaveLength(2)
    expect(rt.box()).toEqual(opened)
    // 箱里装什么、装几张，一律是**查表查出来的**（`boxStep(box.compId, box.openDepth)`），不是在
    // 这里改状态——这条断言就是「内容不进状态」的证伪点。
    expect(rt.boxStep(opened!.compId, opened!.openDepth)).toEqual({ members: ['c_2'] })
    // 退路径：第 1 级是 `原位`、不展开任何东西，所以退到它那儿这一屏还得开着——退到第 0 级才关。
    // 「上一屏是谁开的」是**查箱链查出来的**，读者手上只有路径，反推不出来。
    rt.PATH['数据'] = pathOf(1)
    rt.boxNow()
    expect(rt.box()).toEqual(opened)
    rt.PATH['数据'] = pathOf(0)
    rt.boxNow()
    expect(rt.box()).toBe(null)
  })

  /** 用户 2026-09-23：「**支持页面 / 弹窗 / 抽屉内部也可以下钻的，这个逻辑是通用的**」。
   *  §4.3 的「进」：容器里那一下也认 `howAt(被点的卡, j)`——是容器就**换箱**（新的一屏压在栈上，
   *  旧的那一屏留在箱链里，✕ 一下退回它），是 `原位` 就只推路径。
   *  从前那一支整段包在 `if (!inBox)` 里：**只有第一层箱子会开**，第二层之后照推路径、不开箱，
   *  而且一个字都不报（`CONTAINER-PLAN.md` §4 把它记成了「容器不能嵌套」）。 */
  it('§4.3 进：容器里再点开一个容器 → **换箱**（上一层那一屏留在箱链里）', () => {
    const steps: DrillStepSpec[] = [
      { from: '区域', to: '订单日期月', how: '抽屉', members: ['c_2'] },
      { from: '订单日期月', to: '订单日期日', how: '弹窗', view: 'p_2' },
      { from: '订单日期日', how: '页面', view: 'p_3' },
    ]
    const rt = atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps } }))))
    rt.PATH['数据'] = pathOf(0)
    rt.drillInto({ id: 'c_1' }, '华东')
    expect(rt.box()).toEqual({ src: '数据', compId: 'c_1', openDepth: 0, kind: 'box' })
    // 容器里那一下（第三位 = true）：第 1 级是 `弹窗` → 路径 +1，读者看的那一屏换成**新那一箱**。
    // 三种壳走的是同一支，只有 `kind` 不同——这就是「这个逻辑是通用的」那一句的落点。
    rt.drillInto({ id: 'c_1' }, '2026-03', true)
    expect(rt.PATH['数据']).toHaveLength(2)
    expect(rt.box()).toEqual({ src: '数据', compId: 'c_1', openDepth: 1, kind: 'modal' })
    // 再往下一层：第 2 级是**链尾步**（`页面`）——链尾步也是容器，走的还是同一支
    rt.drillInto({ id: 'c_1' }, '2026-03-05', true)
    expect(rt.PATH['数据']).toHaveLength(3)
    expect(rt.box()).toEqual({ src: '数据', compId: 'c_1', openDepth: 2, kind: 'page' })
    // 轴画满了：这一格再点没有下一层，热点收回（与画布上那条判据同一句 `canDrill`）
    expect(rt.canDrill({ id: 'c_1' })).toBe(false)
  })

  /** 用户 2026-09-23 拍的那条：**链尾步点得动与否只看它有没有 `view`**——「配置了视图就能打开，
   *  没配置点击不做处理就行」。于是「配了」与「没配」在屏幕上唯一的差别就是那一格长不长热点，
   *  而点了没配的那一格**什么都不该发生**（不报错、也不推进路径）。 */
  it('链尾步的可点性只看它有没有 `view`：没配的那一格是死格（点了什么都不发生）', () => {
    const withView = (view?: string) => {
      const steps: DrillStepSpec[] = [
        { from: '区域', to: '订单日期月' },
        { from: '订单日期月', to: '订单日期日' },
        { from: '订单日期日', how: '抽屉', ...(view ? { view } : {}) },
      ]
      return atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps } }))))
    }
    // ① 配了视图：轴画满了也照旧给热区，点下去补上最后一级并开容器
    const a = withView('p_view')
    a.PATH['数据'] = pathOf(2)
    expect(a.canDrill({ id: 'c_1' })).toBe(true)
    a.drillInto({ id: 'c_1' }, '2026-03-15')
    expect(a.PATH['数据']).toHaveLength(3)
    expect(a.box()).not.toBe(null)
    // ② 同一条链、只是没配视图：**同一个槽位**（`tail: true` 照样烘着）不可点，
    //    `drillInto` 一步都不动——路径与容器都保持原样（这是「点击不做处理」那句的落点）
    const b = withView()
    b.PATH['数据'] = pathOf(2)
    expect(b.BOX_STEPS).toEqual({ c_1: { 2: { tail: true } } })
    expect(b.canDrill({ id: 'c_1' })).toBe(false)
    b.drillInto({ id: 'c_1' }, '2026-03-15')
    expect(b.PATH['数据']).toHaveLength(2)
    expect(b.box()).toBe(null)
    // ③ 链里压根没有链尾步：路径走到底也不可点（右半句那两半缺一不可）
    const c = atLevel(makeDrillRuntime(ladderWith(laddered({
      drill: { steps: [{ from: '区域', to: '订单日期月' }, { from: '订单日期月', to: '订单日期日' }] },
    }))))
    c.PATH['数据'] = pathOf(3)
    expect(c.canDrill({ id: 'c_1' })).toBe(false)
  })

  it('判据 12：成员集合空 = 抽屉里就是发起卡片自己（`boxMembers` 的兜底那一支）', () => {
    const steps: DrillStepSpec[] = [{ from: '区域', to: '订单日期月', how: '抽屉' }]
    const rt = atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps } }))))
    // 那一步**没有** `members` 这个键（不是一个空数组）：`boxStepsOf` 只在真有成员时才写它
    expect(rt.BOX_STEPS).toEqual({ c_1: { 0: {} } })
    rt.PATH['数据'] = pathOf(0)
    rt.drillInto({ id: 'c_1' }, '华东')
    expect(rt.members()).toEqual(['c_1'])
    // 摆了成员就是摆了（顺序照配置里的来，`boxMembers` 一个字都不重排）
    const rt2 = atLevel(makeDrillRuntime(ladderWith(laddered({
      drill: { steps: [{ from: '区域', to: '订单日期月', how: '抽屉', members: ['c_2', 'c_3'] } as DrillStepSpec] },
    }))))
    rt2.PATH['数据'] = pathOf(0)
    rt2.drillInto({ id: 'c_1' }, '华东')
    expect(rt2.members()).toEqual(['c_2', 'c_3'])
  })

  it('自动关只有一条判据：路径退到开启深度或更浅（变深不关）', () => {
    const steps: DrillStepSpec[] = [
      { from: '区域', to: '订单日期月' },
      { from: '订单日期月', to: '订单日期日' },
      { from: '订单日期日', how: '抽屉', view: 'p_view' },
    ]
    const rt = atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps } }))))
    rt.PATH['数据'] = pathOf(2)
    rt.drillInto({ id: 'c_1' }, '2026-03-15')
    expect(rt.box()).not.toBe(null)
    // 在抽屉里再往下点（P2 起才可能，今天只有链尾那一层）——路径**变深不关**：内容跟着重算
    rt.PATH['数据'] = pathOf(3)
    rt.boxNow()
    expect(rt.box()).not.toBe(null)
    // 面包屑退回上一层（= 开启深度）：那一格已经不在路上了，空壳留着没有意义
    rt.PATH['数据'] = pathOf(2)
    rt.boxNow()
    expect(rt.box()).toBe(null)
    // 已经是关着的：再算一次不炸（`boxNow` 在每一次重画的最顶上跑）
    rt.boxNow()
    expect(rt.box()).toBe(null)
  })

  /** 用户 2026-09-23 拍的那条：四种「往下点」里 `页面` 与 `弹窗` 是同一种壳的另外两种几何
   *  （`kind` 那一位分家），`结束` 根本不是容器——它一个字段都不该进这张表。 */
  it('`页面` / `弹窗` 步烘成各自的 `kind`，`结束` 步一个字段都不烘', () => {
    const steps: DrillStepSpec[] = [
      { from: '区域', to: '订单日期月', how: '页面', view: 'p_view' },
      { from: '订单日期月', to: '订单日期日', how: '弹窗', view: 'p_view' },
      { from: '订单日期日', how: '结束' },
    ]
    const html = ladderWith(laddered({ drill: { steps } }))
    // `kind` **只在非缺省那一侧写**（缺省那种壳是抽屉，一个字不写）：两处同一条纪律，
    // 所以老定义烘出来的 `BOX_STEPS` 与新产物逐字节相同。`结束` 那一步（下标 2）压根不在表里。
    expect(html).toContain('"c_1":{"0":{"view":"p_view","kind":"page"},"1":{"view":"p_view","kind":"modal"}}')

    const rt = atLevel(makeDrillRuntime(html))
    expect(rt.BOX_STEPS).toEqual({
      c_1: { 0: { view: 'p_view', kind: 'page' }, 1: { view: 'p_view', kind: 'modal' } },
    })
    // 点下去开的壳是**那一步说的那种**：`kind` 缺省才回落到抽屉
    rt.PATH['数据'] = pathOf(0)
    rt.drillInto({ id: 'c_1' }, '华东')
    expect(rt.box()).toEqual({ src: '数据', compId: 'c_1', openDepth: 0, kind: 'page' })
    rt.closeBox()
    rt.PATH['数据'] = pathOf(1)
    rt.drillInto({ id: 'c_1' }, '2026-03')
    expect(rt.box()).toEqual({ src: '数据', compId: 'c_1', openDepth: 1, kind: 'modal' })
    // 链尾那一步是 `结束`：开不了（`canDrill` 第一句），也不在表里（`boxStep` 读不到）
    rt.closeBox()
    rt.PATH['数据'] = pathOf(2)
    expect(rt.canDrill({ id: 'c_1' })).toBe(false)
    expect(rt.boxStep('c_1', 2)).toBe(null)
    // 壳照旧摆出来（前两步里就有容器步）——判据在产物那一头，这里只是把「开的是哪种壳」对上
    expect(html).toContain('data-kind="box"')
  })

  /** 「结束」= **只认选项，不按级特判**（用户 2026-09-23）：写在第 1 级就是「这张卡不下钻」，
   *  写在链中间就是「从这一级起不再往下钻」。更深的那几级照旧留在定义里（作者要能改回来），
   *  所以判据只在**那一级**上为假，不是把整条阶梯截断。 */
  it('`结束` 只挡它自己那一级：那级不可点，更深的几级照旧可点', () => {
    const steps: DrillStepSpec[] = [
      { from: '区域', to: '订单日期月', how: '结束' },
      { from: '订单日期月', to: '订单日期日' },
    ]
    const rt = atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps } }))))
    expect(rt.DRILL_HOWS).toEqual({ c_1: ['结束', '原位'] })
    // 第 0 级：轴明明没画满（0 + 1 < 3），`结束` 一句话把它挡住
    rt.PATH['数据'] = pathOf(0)
    expect(rt.canDrill({ id: 'c_1' })).toBe(false)
    rt.drillInto({ id: 'c_1' }, '华东')
    expect(rt.PATH['数据']).toHaveLength(0)
    expect(rt.box()).toBe(null)
    // 第 1 级：不挡（`结束` 说的是「从**这一级**起」，不是整张卡）
    rt.PATH['数据'] = pathOf(1)
    expect(rt.canDrill({ id: 'c_1' })).toBe(true)
    // 第 1 级就写在链尾 = 「这张卡不下钻」，而这一支走的是**链尾步**：`view` 有、`结束` 也在，
    // 前者说「点得开」后者说「不开」——两个都真时 `结束` 先（`canDrill` 第一句）
    const only: DrillStepSpec[] = [{ from: '区域', how: '结束', view: 'p_view' }]
    const rt2 = atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps: only } }))))
    expect(rt2.DRILL_HOWS).toEqual({ c_1: ['结束'] })
    expect(rt2.BOX_STEPS).toEqual({})
    rt2.PATH['数据'] = pathOf(0)
    expect(rt2.canDrill({ id: 'c_1' })).toBe(false)
    rt2.drillInto({ id: 'c_1' }, '华东')
    expect(rt2.PATH['数据']).toHaveLength(0)
    expect(rt2.box()).toBe(null)
  })

  /** 用户 2026-09-23 拍板：「**关闭页面 / 弹窗 / 抽屉都要返回上一层级**」。
   *  三颗显式退出键（✕ / `Esc` / 点遮罩）共用这一句，语义是**弹一层栈**——上一层那一箱自己
   *  浮出来（`boxNow` 从箱链现算），退到栈空就回画布。从前那句是「停在我点开的那个格子」
   *  （`keep = openDepth + 1`）：一次退干净，读者在容器里钻了两层之后按 ✕ 会直接跳回画布。 */
  it('`closeBox`：**返回上一层级**，一层一层退（三颗显式退出键共用的那一句）', () => {
    const steps: DrillStepSpec[] = [
      { from: '区域', to: '订单日期月', how: '抽屉' },
      { from: '订单日期月', to: '订单日期日', how: '抽屉' },
    ]
    const rt = atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps } }))))
    rt.PATH['数据'] = pathOf(0)
    rt.drillInto({ id: 'c_1' }, '华东')
    expect(rt.box()).toEqual({ src: '数据', compId: 'c_1', openDepth: 0, kind: 'box' })
    // 在容器里接着往下钻：第 1 级也是容器 → **换箱**（栈上多一层，上一层留在箱链里）
    rt.drillInto({ id: 'c_1' }, '2026-03', true)
    expect(rt.PATH['数据']).toHaveLength(2)
    expect(rt.box()).toEqual({ src: '数据', compId: 'c_1', openDepth: 1, kind: 'box' })
    // ✕ 第一下：退**一层**——回到「点开下面那一箱之前」的那一屏（第 0 级那只抽屉自己浮出来）
    rt.closeBox()
    expect(rt.PATH['数据']).toHaveLength(1)
    expect(rt.box()).toEqual({ src: '数据', compId: 'c_1', openDepth: 0, kind: 'box' })
    // ✕ 第二下：栈空了 → 回画布（整条路径撤掉，与 `drillTo(sid, 0)` 同款：删键，不留一个空数组）
    rt.closeBox()
    expect(rt.PATH['数据']).toBeUndefined()
    expect(rt.box()).toBe(null)
    // 已经回画布了：再按一次不动任何东西（`✕` 连点两下与 `Esc` 连按两次都走这一句）
    rt.closeBox()
    expect(rt.PATH['数据']).toBeUndefined()
    expect(rt.box()).toBe(null)
  })

  it('`hows` 读不到就是 `原位`（防御分支：老 payload 配新 runtime）', () => {
    const rt = atLevel(makeDrillRuntime())
    // 表里没有这台卡片 / 下标越界，两种都回 `原位`——退化结果恰好就是老行为，所以不需要版本号
    expect(rt.howAt({ id: 'c_1' }, 0)).toBe('原位')
    expect(rt.howAt({ id: 'c_1' }, 9)).toBe('原位')
    expect(rt.howAt({ id: '不在表里' }, 0)).toBe('原位')
    // 没有阶梯的卡片**根本不进这张表**（与 DIMS_FLOOR 同一条门槛）
    expect(
      ladderWith(laddered()),
    ).toMatch(/var DRILL_HOWS = \{"c_1":\["原位","原位"\]\};/)
    expect(withCube).toMatch(/var DRILL_HOWS = \{\};/)
  })

  /** **判据 12**：逐卡 `drillParams` 的三条口径（视图方案 §5.4）。
   *
   *  三条都对着**同一个入参算法** `contextOf` 验——画布与容器两个落点共用它就是判据 12 那句
   *  「容器里的值与把它放到画布上算出来的一致」的全部依据（容器那一支只是多传一个 `frozen = -1`）。
   *  第二样（`filters`）读的是读者拨出来的 `selection`，所以这个跑手把它当参数收。 */
  describe('判据 12：逐卡下钻参数（§5.4）', () => {
    /** 走满两级（区域 › 订单日期月）：只走一级的话，「去掉末一步」与「不关」看不出差别。 */
    const DEEP = () => [{ dimension: '区域', value: '华东' }, { dimension: '订单日期月', value: '2026-03' }]
    const withPath = (sel: Record<string, unknown> = { f_1: ['华东'] }) => {
      const rt = atLevel(makeDrillRuntime(ladderWith(laddered()), sel))
      rt.PATH['数据'] = DEEP()
      return rt
    }

    it('缺省全吃：不写 `drillParams` 的卡三样都跟（老定义一个字节都不用改）', () => {
      const rt = withPath()
      expect(rt.paramsOf({ id: 'c_1' })).toEqual({ click: true, filters: true, path: true })
      const cx = rt.contextOf({ id: 'c_1' }, '数据', -1)
      expect(cx.drill).toEqual({ depth: 2, steps: DEEP() })
      expect(cx.sel).toEqual({ f_1: ['华东'] })
      // 空对象（半成品定义）同款：判的是 `!== false` 而不是 `=== true`，所以 `{}` 与不写等价
      expect(rt.paramsOf({ id: 'c_1', drillParams: {} })).toEqual({ click: true, filters: true, path: true })
      expect(rt.contextOf({ id: 'c_1', drillParams: {} }, '数据', -1).drill).toEqual({ depth: 2, steps: DEEP() })
    })

    it('① 关「跟随点击值」= 路径去掉末一步、**深度不动**（不锁当前这一格，只按祖先级收窄）', () => {
      const rt = withPath()
      const cx = rt.contextOf({ id: 'c_1', drillParams: { click: false } }, '数据', -1)
      // 深度仍是 2：这一格还是按「订单日期月」切，只是不再锁死读者点的那一格。
      // 去掉的是**级**的话那是另一件事（少钻一级 = 画轴都换了），判据 12 第①条要的正是前一种。
      expect(cx.drill).toEqual({ depth: 2, steps: [{ dimension: '区域', value: '华东' }] })
      // 三样各判各的：关点击不动筛选，也不动热区（这一格照样有层、照样点得动，
      // 只是点下去收窄得浅一档——`canDrill` 还看深度够不够，那是另一件事）
      expect(cx.sel).toEqual({ f_1: ['华东'] })
      expect(rt.layerOf({ id: 'c_1', drillParams: { click: false } })?.j).toBe(2)
    })

    it('② 关「跟随下钻路径」= 整段路径都不进，**并且没有热区**（同一件事的两面）', () => {
      const rt = withPath()
      const cx = rt.contextOf({ id: 'c_1', drillParams: { path: false } }, '数据', -1)
      expect(cx.drill).toBeUndefined()
      // 「不给热区」落在 `layerOf` 首句：它同时是 `canDrill` 与 `drillInto` 的判据，所以只判一次。
      // 少了这一条，读者点得动而画面纹丝不动——比不给热点更糟（正是那两句注释要防的）。
      expect(rt.layerOf({ id: 'c_1', drillParams: { path: false } })).toBe(null)
      expect(rt.canDrill({ id: 'c_1', drillParams: { path: false } })).toBe(false)
      // 对照组：同一张卡不写这个键时有层、点得动（`canDrill` 还要看深度够不够，所以走浅一级那条路）
      expect(rt.layerOf({ id: 'c_1' })?.j).toBe(2)
      const shallow = withPath()
      shallow.PATH['数据'] = [{ dimension: '区域', value: '华东' }]
      expect(shallow.canDrill({ id: 'c_1' })).toBe(true)
      // 筛选那半照旧跟着走（`path` 与 `filters` 是两件事）
      expect(cx.sel).toEqual({ f_1: ['华东'] })
    })

    it('③ 关「跟随筛选条件」= 归并收一个空选择；路径那半照旧', () => {
      const rt = withPath()
      const cx = rt.contextOf({ id: 'c_1', drillParams: { filters: false } }, '数据', -1)
      expect(cx.sel).toEqual({})
      expect(cx.drill).toEqual({ depth: 2, steps: DEEP() })
      // 作者写死的静态过滤**不在这一路**（它在 `allowMask` 里是另一股），所以关掉它不会被带走
      expect(withPath().contextOf({ id: 'c_1' }, '数据', -1).sel).toEqual({ f_1: ['华东'] })
    })

    it('三样能叠：全关的卡与「不写」的那张在每一处入参上都不同', () => {
      const rt = withPath()
      const off = rt.contextOf({ id: 'c_1', drillParams: { click: false, filters: false, path: false } }, '数据', -1)
      expect(off.drill).toBeUndefined()
      expect(off.sel).toEqual({})
      expect(off.pm).toEqual({ click: false, filters: false, path: false })
    })

    it('冻住的是**发起卡片**：`frozen` 截路径，`steps` 跟着截成同一段前缀（§1.2）', () => {
      const rt = withPath()
      expect(rt.contextOf({ id: 'c_1' }, '数据', 1).drill)
        .toEqual({ depth: 1, steps: [{ dimension: '区域', value: '华东' }] })
      // 冻着也照样吃口径：关掉点击时截的是**冻结后那一段**的末一步（1 段截完就是 0 段）
      expect(rt.contextOf({ id: 'c_1', drillParams: { click: false } }, '数据', 1).drill)
        .toEqual({ depth: 1, steps: [] })
    })

    /** **§7 读法 A**（用户 2026-09-23 拍）：跳转不回写源图。
     *  同一份判据在纯函数那一侧是 `drillInPlaceDepth`（`report-drill.spec.ts`），
     *  这一侧验的是它**真的接进了画布那一支**——`contextOf` 从前那句 `depth = at.j`
     *  只看总深度，于是配了 `弹窗` 的那一步会把画布也推走一格。 */
    it('画布深度取**开头连续的 `原位` 步数**，容器那几步只推路径不推画布', () => {
      const withHows = (...hows: DrillStepSpec['how'][]) => {
        const steps = hows.map((how, i) => ({ from: LADDER[i], to: LADDER[i + 1], how }))
        const rt = atLevel(makeDrillRuntime(ladderWith(laddered({ drill: { steps } })), { f_1: ['华东'] }))
        rt.PATH['数据'] = DEEP()
        return rt
      }
      // 全原位：与从前逐位相同（`j = 2`）
      expect(withHows('原位', '原位').contextOf({ id: 'c_1' }, '数据', -1).drill?.depth).toBe(2)
      // 第一步就开容器：画布一步都不走
      expect(withHows('弹窗', '原位').contextOf({ id: 'c_1' }, '数据', -1).drill?.depth).toBe(0)
      // 第一步原位、第二步开容器：画布停在第一级
      expect(withHows('原位', '弹窗').contextOf({ id: 'c_1' }, '数据', -1).drill?.depth).toBe(1)
      // 容器那几步**照样落成 filters**（「携带当前的数据进入下一层级」那半句没丢，只是不换维度）
      expect(withHows('弹窗', '原位').contextOf({ id: 'c_1' }, '数据', -1).drill?.steps).toEqual(DEEP())
      // 冻在第二级那次（`frozen = 2`）：算的是**开箱那一刻**那段前缀里的原位步数
      expect(withHows('原位', '弹窗').contextOf({ id: 'c_1' }, '数据', 1).drill?.depth).toBe(1)
    })
  })

  /** **判据 13** 的路径那半（§5.3）：文本块那四个读者字段按**这张卡自己的口径**现算，
   *  于是同一页上两张文本块可以一张跟着钻、一张不跟。筛选那半在 `makeBarRuntime` 那组里
   *  （它要 `syncBar` 那一套桩 DOM 才算得出 `{筛选条件}`）。 */
  describe('判据 13：文本块的运行时插值（§5.3）', () => {
    const BASE = {
      reportName: '销售月报', pageTitle: '经营概览', dataSource: '数据', date: '2026-09-18',
      clickValue: '', clickDimension: '', drillPath: '', filters: '',
    }
    const rtAt = (path: { dimension: string; value: unknown }[] = [{ dimension: '区域', value: '华东' }, { dimension: '订单日期月', value: '2026-03' }]) => {
      const rt = atLevel(makeDrillRuntime(ladderWith(laddered()), {}, { p_1: BASE }))
      rt.PATH['数据'] = path
      return rt
    }

    it('走满两级：`{点击值}` 取路径末一步、`{下钻路径}` 是全长（分隔符与面包屑同一个）', () => {
      expect(rtAt().textVarsAt({ id: 'c_1' }, 'p_1', '数据')).toEqual({
        ...BASE,
        clickValue: '2026-03', clickDimension: '订单日期月',
        drillPath: '区域：华东 › 订单日期月：2026-03',
      })
    })

    it('没下钻时四个字段都是空串：文本块里印的是空，不是 `undefined`', () => {
      expect(rtAt([]).textVarsAt({ id: 'c_1' }, 'p_1', '数据')).toEqual(BASE)
    })

    it('三样参数各判各的：关哪样就少哪样，另两样照旧', () => {
      const rt = rtAt()
      const np = rt.textVarsAt({ id: 'c_1', drillParams: { path: false } }, 'p_1', '数据')
      // `path: false`：连「曾经钻到哪」都不给它看
      expect(np.drillPath).toBe('')
      expect(np.clickValue).toBe('')
      const nc = rt.textVarsAt({ id: 'c_1', drillParams: { click: false } }, 'p_1', '数据')
      // `click: false`：路径看得到，但没有「当前这一格」
      expect(nc.drillPath).toBe('区域：华东 › 订单日期月：2026-03')
      expect(nc.clickValue).toBe('')
      expect(nc.clickDimension).toBe('')
    })

    it('底稿那四样照抄，且**底稿本身不被改写**（那是整篇共用的一张表，写了「此刻」就是第二个真源）', () => {
      const rt = rtAt()
      expect(rt.textVarsAt({ id: 'c_1' }, 'p_1', '数据').reportName).toBe('销售月报')
      // 隔着一张卡再问一次，拿到的仍是底稿那份——上一句若就地改了 `TVARS[p_1]`，这里会读到别的东西
      expect(rt.textVarsAt({ id: 'c_1', drillParams: { path: false } }, 'p_1', '数据').reportName).toBe('销售月报')
      // 这一页不在底稿里（手改过的产物）→ 那四样回空串，不写 `undefined`（读者那四样照旧现算）
      expect(rt.textVarsAt({ id: 'c_1' }, '没这页', '数据'))
        .toMatchObject({ reportName: '', pageTitle: '', dataSource: '', date: '' })
    })
  })
})

/** 裁份在**产物这一级**的判据（§7 E1a.1 的 ①②③）。
 *
 *  这里走的是 `runReportExport` 那三行的**真实顺序**：先 `scopeArtifact` 切，再把切完的三样交给
 *  `snapshotHtml`。不直接调 `runReportExport` 是这份 spec 早就定了的纪律（那个函数一路牵到 Tauri
 *  与画布，见 `report-actions.spec.ts` 的头）——要钉的是「切完写进文件里长什么样」这一件事，
 *  模块自己的承诺（悬空引用、哈希跟着新内容走）在 `report-scope.spec.ts`。
 *
 *  **判据一律落在文件上**：源码里搜得到/搜不到、把内嵌的那份 cube 解出来看——而不是看某个 DOM
 *  藏没藏。CSS 藏起来的做法在「右键看源码」面前等于没做，这正是这一轮要的东西。 */
describe('裁份（E1a.1）：没勾的东西不进那个文件', () => {
  /** 只属于被裁那张卡的一列与一格：它被裁掉之后，这两个词在整份产物里都不该出现。 */
  const CUT_COL = '内部字段'
  const CUT_VAL = '内部取值'
  const CUT_RESULT: DatasetQueryResult = {
    ok: true,
    columns: [{ name: CUT_COL, role: 'measure' }],
    rows: [[CUT_VAL, 1234567.89]],
    rowCount: 1,
  }
  /** 产物页脚上那一句（`runReportExport` 里就是 `labels.scoped`） */
  const SCOPED = '本件为节选：未包含报表的全部页面与卡片'
  /** 筛选栏那几个词。**不是可有可无的配菜**：`var CUBES = …` 那一段与它同生共死
   *  （`snapshotHtml` 里 `filter = cubes.length && opts.filters ? … : undefined`），
   *  不给它，cube 压根不进产物——那几条判据就成了「在一份没有 cube 的文件里找 cube」。
   *  三个相邻的 describe 各有一份自己的 `LABELS`，这边不复用（各自的语言/词条本来就可能不同）。 */
  const FILTERS: ReportFilterLabels = {
    title: '筛选',
    all: '全部',
    blank: '（空）',
    dateStart: '开始日期',
    dateEnd: '结束日期', today: '今天',
    clear: '清空',
    selected: '已选 {n} 项',
    locale: 'zh-CN',
    weekStart: 1,
    noMatch: '无匹配数据',
    totals: '合计',
    subtotal: '{name} 小计',
    compare: { cur: '本期', base: '对照', diff: '差额', pct: '差额率', rate: '达成率', share: '占比' },
    search: '搜索…',
    searchNone: '没有匹配的行',
    frozen: '此源不随筛选变化',
    frozenParams: '此卡不随筛选变化',
    frozenParamsNote: '作者把这张卡设成了不跟随筛选条件',
    detail: '明细（导出时冻结）',
    detailNote: '明细表的原始行是导出时取的，不随筛选栏变化',
    disabled: '此浏览器不支持筛选',
    drill: { back: '上一层', clear: '清除', home: '首页', noData: '未包含下钻数据', slow: '下钻较慢', close: '关闭' },
  }

  /** 真实字节（sidecar 吐的那一份），只把视图换成能认出来的名字——**行块逐位不动**。
   *  这样「切了视图」与「行还是那些行」两件事可以在同一份文件上分开验。 */
  async function cubeOf(sourceId: string, names: readonly string[]): Promise<ReportCubeEmbed> {
    const base = CUBE_SAMPLE.header as unknown as CubeHeader
    const views = [base.components.c_1, base.components.c_2, base.components.c_3]
    const header: CubeHeader = {
      ...base,
      components: Object.fromEntries(names.map((n, i) => [n, views[i % views.length]])),
    }
    const plain = rewriteCubeHeader(await gunzip(base64ToBytes(CUBE_SAMPLE.data)), header)
    return { sourceId, data: bytesToBase64(await gzip(plain)), header }
  }

  const card = (id: string, source: string): ReportComponent => ({
    id,
    type: 'table',
    layout: { x: 0, y: 0, w: 12, h: 4 },
    // `source` 在 `data` 上、**不在 `query` 里**（缺省 = 第一份源，见 `ReportComponent`）
    data: { query: { dimensions: ['区域'], measures: ['金额'] }, source },
  })

  /** 三页两份源：p1 是给人看的、p2 是要裁掉的那一页（同一个源）、p3 整页只打在第二份源上
   *  （把那一页裁掉 = 那份 cube 一个视图都不剩 → 它整份不进文件）。 */
  const fullDoc = (): ReportDoc =>
    ({
      version: '1.0',
      report: { name: '销售月报' },
      dataSources: [
        { id: '数据', datasetId: 'ds-1', dataHash: 'sha256:落盘时的那一份' },
        { id: '目标', datasetId: 'ds-2', dataHash: 'sha256:落盘时的那一份' },
      ],
      pages: [
        { id: 'p1', title: '经营概览', components: [card('keep_1', '数据'), card('keep_2', '数据')] },
        { id: 'p2', title: '内部测算页', components: [card('cut_1', '数据')] },
        { id: 'p3', title: '目标对照', components: [card('drop_1', '目标')] },
      ],
    }) as unknown as ReportDoc

  /** 三样入参。**同一份实例会被用两遍**（见「勾满」那条）：不给 `scope` 时 `scopeArtifact`
   *  原引用返回，两份产物因此逐字节相同——那条判据也就不必依赖「两次 gzip 出来的字节一样」。 */
  async function inputs(): Promise<Parameters<typeof scopeArtifact>[0]> {
    return {
      doc: fullDoc(),
      values: { keep_1: RESULT, keep_2: RESULT, cut_1: CUT_RESULT, drop_1: RESULT },
      cubes: [await cubeOf('数据', ['keep_1', 'keep_2', 'cut_1']), await cubeOf('目标', ['drop_1'])],
    }
  }

  /** 切 → 渲染（`runReportExport` 那三行）。 */
  async function build(scope?: ReportScope, seed?: Parameters<typeof scopeArtifact>[0]) {
    const cut = await scopeArtifact(seed ?? (await inputs()), scope)
    const html = snapshotHtml(cut.doc, cut.values, RUNTIME, {
      cubes: cut.cubes,
      filters: FILTERS,
      footer: cut.scoped ? SCOPED : undefined,
    })
    return { cut, html }
  }

  /** 产物里那串 cube（`var CUBES = [{sourceId,data}]`；`__REPORT_SNAPSHOT__` 里只有定义与值）。 */
  const cubesOf = (html: string): { sourceId: string; data: string }[] =>
    JSON.parse(/var CUBES = (\[[\s\S]*?\]);/.exec(html)?.[1] ?? '[]') as { sourceId: string; data: string }[]

  /** 产物里那份定义（`window.__REPORT_SNAPSHOT__ = {report, values}`）。 */
  const reportOf = (html: string): ReportDoc =>
    (JSON.parse(/window\.__REPORT_SNAPSHOT__ = ([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '{}') as { report: ReportDoc }).report

  it('①裁掉的那一页：标题与卡片 id 在源码里搜不到，被裁那张卡的列与取值也不在', async () => {
    const { html } = await build({ pages: ['p1'], components: ['keep_1', 'keep_2'] })
    expect(html).not.toContain('内部测算页')
    expect(html).not.toContain('cut_1')
    // 值只跟着留下的卡片走：被裁那张卡的列名与取值一个字都不进产物（不然「没勾」只是没画出来）
    expect(html).not.toContain(CUT_COL)
    expect(html).not.toContain(CUT_VAL)
    // 阳性对照：留下那两张卡照旧（不然上面那几条「搜不到」也可能只是整份文件没生成对）
    expect(html).toContain('data-cell="keep_1"')
    expect(html).toContain('销售金额合计')
    const kept = reportOf(html)
    expect(kept.pages?.map((p) => p.id)).toEqual(['p1'])
    expect(kept.pages?.[0].components.map((c) => c.id)).toEqual(['keep_1', 'keep_2'])
  })

  it('②裁掉的卡片：它的视图不在产物内嵌的 cube 里，而**行一个位都没动**', async () => {
    const seed = await inputs()
    const { html } = await build({ pages: ['p1', 'p2'], components: ['keep_1', 'keep_2'] }, seed)
    // 「目标」那一份源的卡片全被裁光 → 那一整份 cube 不进文件（不是切成空的）
    expect(cubesOf(html).map((c) => c.sourceId)).toEqual(['数据'])
    const decoded = decodeCube(await gunzip(base64ToBytes(cubesOf(html)[0].data)))
    expect(Object.keys(decoded.header.components).sort()).toEqual(['keep_1', 'keep_2'])
    // 行块的布局只由 grain / prims / rowCount 定，与视图无关：切视图不该动它们一个位
    const before = decodeCube(await gunzip(base64ToBytes(seed.cubes[0].data)))
    expect(decoded.header.rowCount).toBe(before.header.rowCount)
    expect(decoded.header.grain).toEqual(before.header.grain)
    expect(decoded.cols.grain).toEqual(before.cols.grain)
    expect(decoded.cols.prims).toEqual(before.cols.prims)
  })

  it('③产物里那份 `dataHash` 与它自己内嵌的 cube 对得上（说的是真话，不是抄了旧值）', async () => {
    const { html } = await build({ pages: ['p1', 'p2'], components: ['keep_1', 'keep_2'] })
    const hash = await cubeHash(await gunzip(base64ToBytes(cubesOf(html)[0].data)))
    const kept = reportOf(html)
    expect(kept.dataSources?.find((s) => s.id === '数据')?.dataHash).toBe(hash)
    expect(hash).not.toBe('sha256:落盘时的那一份')
    // 裁光的那一份源：源本身留着（`data.source` 的缺省要靠它），但哈希跟着它那份 cube 一起走
    expect(kept.dataSources?.map((s) => s.id)).toEqual(['数据', '目标'])
    expect(kept.dataSources?.find((s) => s.id === '目标')?.dataHash).toBeUndefined()
  })

  it('④裁过了才在页脚留一句（没裁就不进产物）', async () => {
    const cut = await build({ pages: ['p1'], components: ['keep_1'] })
    expect(cut.cut.scoped).toBe(true)
    expect(cut.html).toContain(`<footer>${SCOPED}</footer>`)
    const whole = await build(undefined)
    expect(whole.cut.scoped).toBe(false)
    expect(whole.html).not.toContain('<footer>')
    expect(whole.html).not.toContain(SCOPED)
  })

  it('⑤勾满 = 与不带裁份**逐字节相同**（判据 3′ 那条保证在导出这一级也成立）', async () => {
    const seed = await inputs()
    const none = await build(undefined, seed)
    const all = await build({ pages: ['p1', 'p2', 'p3'], components: ['keep_1', 'keep_2', 'cut_1', 'drop_1'] }, seed)
    expect(all.cut.scoped).toBe(false)
    expect(all.html).toBe(none.html)
  })
})

/* ---------------- 口令（§7 E1b） ---------------- */

/** 从产物里抠出**引导页那一段脚本**（`sealRuntimeSource`）。它唯一的标记是 `__spSealOpen`。 */
const sealScriptOf = (html: string): string =>
  [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((b) => b.includes('__spSealOpen')) ?? ''

/** 把产物里那段脚本**原样**跑起来，返回它挂上去的那个 `open`（口令 → 产物）。
 *
 *  **不另写一份解密**：这一段的全部意义就是「产物里那段脚本能解开产物里那段密文」，两边各写
 *  一份就等于两条判据都在验我自己。`crypto` / `atob` / `TextDecoder` 都用宿主的真的。
 *
 *  `document` 是个桩：单测里没有引导页那个 DOM，而这一段真正要验的是**口令那一条链**
 *  （`getElementById` 全返回 null 时它自己会跳过绑表单那几行，见 `sealBoot`）。 */
function bootSeal(html: string): (pass: string) => Promise<string> {
  const g = globalThis as unknown as { __spSealOpen?: (p: string) => Promise<string>; document?: unknown }
  const hadDoc = 'document' in g
  const savedDoc = g.document
  g.document = { getElementById: () => null }
  try {
    // 间接 eval：跑在全局作用域里，所以那一段里的裸 `document` 拿到的就是我刚摆上去的桩
    ;(0, eval)(sealScriptOf(html))
  } finally {
    if (hadDoc) g.document = savedDoc
    else delete g.document
  }
  const open = g.__spSealOpen
  if (!open) throw new Error('产物里没挂上 __spSealOpen')
  return open
}

/** 解不开时**是哪种解不开**。引导页只认 `broken` / `unsupported` 两个 `spSeal` 标记，其余
 *  （AES-GCM 认证标签没过）一律按「口令不对」说——这条判据验的就是这个分派。 */
async function sealFail(pass: string, html: string): Promise<string | undefined> {
  return bootSeal(html)(pass).then(
    () => {
      throw new Error(`${pass} 竟然解开了`)
    },
    (err: { spSeal?: string }) => err?.spSeal,
  )
}

describe('口令（E1b.1/E1b.2）：整份产物封进去，密文之外一个字都不留', () => {
  const SEAL: ReportSealLabels = {
    title: '加密报表',
    prompt: '这份报表已加密，请输入打开口令',
    open: '打开',
    wrong: '口令不对，请重试',
    broken: '这份文件的加密数据不完整，无法打开',
    unsupported: '此浏览器不支持解密',
    locale: 'zh-CN',
  }
  /** 只在**被裁掉那一页**上出现的词。中文与点号**都不在 base64 字母表里**，所以「密文里搜不到」
   *  是结构性的、不是概率性的。**短数字不能这么断言**：`600` 这种在 base64 里撞上完全可能
   *  （`https://` 里的 `:`、`var CUBES` 里的空格同样落在字母表外，所以那几条第①组也成立）。 */
  const CUT_TITLE = '内部测算页'

  const FILTERS: ReportFilterLabels = {
    title: '筛选',
    all: '全部',
    blank: '（空）',
    dateStart: '开始日期',
    dateEnd: '结束日期', today: '今天',
    clear: '清空',
    selected: '已选 {n} 项',
    locale: 'zh-CN',
    weekStart: 1,
    noMatch: '无匹配数据',
    totals: '合计',
    subtotal: '{name} 小计',
    compare: { cur: '本期', base: '对照', diff: '差额', pct: '差额率', rate: '达成率', share: '占比' },
    search: '搜索…',
    searchNone: '没有匹配的行',
    frozen: '此源不随筛选变化',
    frozenParams: '此卡不随筛选变化',
    frozenParamsNote: '作者把这张卡设成了不跟随筛选条件',
    detail: '明细（导出时冻结）',
    detailNote: '明细表的原始行是导出时取的，不随筛选栏变化',
    disabled: '此浏览器不支持筛选',
    drill: { back: '上一层', clear: '清除', home: '首页', noData: '未包含下钻数据', slow: '下钻较慢', close: '关闭' },
  }

  /** 真字节那份 cube（视图名与下面两张卡的 id 对得上，产物里才画得出东西）。 */
  const CUBE: ReportCubeEmbed = {
    sourceId: '数据',
    data: CUBE_SAMPLE.data,
    header: CUBE_SAMPLE.header as unknown as CubeHeader,
  }

  const card = (id: string): ReportComponent => ({
    id,
    type: 'table',
    layout: { x: 0, y: 0, w: 12, h: 4 },
    data: { query: { dimensions: ['区域'], measures: ['销售金额合计'] } },
  })

  /** 两页：p1 留着、p2 是要裁掉的那一页（它那张卡的 id 也是 cube 里第三个视图）。 */
  const doc = (): ReportDoc =>
    ({
      version: '1.0',
      report: { name: '销售月报' },
      dataSources: [{ id: '数据', datasetId: 'ds-1' }],
      pages: [
        { id: 'p1', title: '经营概览', components: [card('c_1'), card('c_2')] },
        { id: 'p2', title: CUT_TITLE, components: [card('c_3')] },
      ],
    }) as unknown as ReportDoc

  /** 一份**真会长成那样**的产物：正文、内嵌 cube、内联运行时全在（`runReportExport` 那几行）。 */
  async function artifact(scope?: ReportScope): Promise<string> {
    const cut = await scopeArtifact(
      { doc: doc(), values: { c_1: RESULT, c_2: RESULT, c_3: RESULT }, cubes: [CUBE] },
      scope,
    )
    return snapshotHtml(cut.doc, cut.values, RUNTIME, { cubes: cut.cubes, filters: FILTERS })
  }

  it('①密文之外一个字都不留（阳性对照：这些词在没加密的那一份里一个不少）', async () => {
    const plain = await artifact()
    const sealed = await sealHtml(plain, '口令', SEAL)
    for (const word of ['__REPORT_SNAPSHOT__', 'var CUBES', 'echarts', '销售月报', '经营概览', '销售金额合计']) {
      expect(plain, `阳性对照：${word}`).toContain(word)
      expect(sealed, `密文里不该有：${word}`).not.toContain(word)
    }
    // 留在外面的只有引导页那点东西：标题与输入框
    expect(sealed).toContain('<!doctype html>')
    expect(sealed).toContain(SEAL.title)
    expect(sealed).toContain(SEAL.prompt)
    expect(sealed).toContain('id="sp-seal-pass"')
  })

  it('②引导页零外部依赖：不引脚本样式、不发一个网络请求', async () => {
    const sealed = await sealHtml(await artifact(), '口令', SEAL)
    // `https://` 五个字符里有 `:`，`<link` / `src=` 里有 `<`、`=`、空格，**都不是 base64 的字**，
    // 所以这几条不会被「密文里碰巧撞出一段像 URL 的东西」蒙混
    expect(sealed).not.toMatch(/https?:\/\//)
    expect(sealed).not.toContain('<link')
    expect(sealed).not.toContain('src=')
    expect(sealed).not.toContain('@import')
    // 脚本只有引导页自己那一段（`sealRuntimeSource`），没有第二个 `<script>`
    expect([...sealed.matchAll(/<script>/g)]).toHaveLength(1)
  })

  it('③拿产物里那段脚本，解产物里那段密文（生成期与引导页两份实现差一个字就挂在这条上）', async () => {
    const plain = await artifact()
    // 口令里带非 ASCII：`TextEncoder` 与 `importKey('raw')` 那一路要是少了编码，只有这种口令会现形
    const pass = '口令·带上标²'
    const sealed = await sealHtml(plain, pass, SEAL)
    await expect(bootSeal(sealed)(pass)).resolves.toBe(plain)
  })

  it('④口令不对解不开，而且报的是「口令不对」而不是「文件坏了」', async () => {
    const sealed = await sealHtml(await artifact(), '对的', SEAL)
    // AES-GCM 的认证标签没过 → 引导页那一层没有 spSeal 标记 → 显示 L.wrong（唯一能给的诊断）
    await expect(sealFail('错的', sealed)).resolves.toBeUndefined()
  })

  it('⑤同一个口令、同一份产物，两次封出来不一样（salt 与 iv 每次都新取，两边都解得回原文）', async () => {
    const plain = await artifact()
    const a = await sealHtml(plain, '口令', SEAL)
    const b = await sealHtml(plain, '口令', SEAL)
    // 固定 salt 会让同一个口令的两份产物产生同一把密钥；固定 iv 在 GCM 下更糟（密钥流一异或就抵消）
    expect(a).not.toBe(b)
    await expect(bootSeal(a)('口令')).resolves.toBe(plain)
    await expect(bootSeal(b)('口令')).resolves.toBe(plain)
  })

  it('⑥密文段缺了就直说文件不完整，别让用户一直试一个不可能对的口令', async () => {
    const sealed = await sealHtml(await artifact(), '口令', SEAL)
    const broken = sealed.replace(/"ct":"[^"]*"/, '"ct":""')
    expect(broken).not.toBe(sealed) // 真换掉了，不是一条恒真的断言
    await expect(sealFail('口令', broken)).resolves.toBe('broken')
  })

  it('⑦宿主没有 crypto.subtle 时说的是「换浏览器」，不是一个 undefined 报错', async () => {
    const g = globalThis as unknown as { crypto?: Crypto }
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true })
    try {
      await expect(sealHtml('<p>x</p>', '口令', SEAL)).rejects.toThrow(SEAL.unsupported)
    } finally {
      if (saved) Object.defineProperty(globalThis, 'crypto', saved)
      else delete g.crypto
    }
  })

  it('⑧裁份与口令叠着：被裁那一页在密文里不在，解出来也不在', async () => {
    const scoped = await artifact({ pages: ['p1'], components: ['c_1', 'c_2'] })
    expect(scoped).toContain('经营概览')
    expect(scoped).not.toContain(CUT_TITLE)
    const sealed = await sealHtml(scoped, '口令', SEAL)
    expect(sealed).not.toContain(CUT_TITLE)
    // 密文里那份就是裁过的那份（加密是最后一步，不是「先加密再往外挑」）
    await expect(bootSeal(sealed)('口令')).resolves.toBe(scoped)
  })
})

/** 水印（§7 E1c.1/E1c.2）。这一面出两处：页脚第二行 + 一层 CSS 平铺；外加一条源码里的注释。
 *  **编号三处都有**——页脚在 PDF/长图上只出现一次（末尾），而截图可以从中间裁。 */
describe('水印（E1c）：页脚第二行 + 一层平铺 + 源码里那条注释', () => {
  const DOC = report([
    { id: 'k1', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } },
    { id: 't1', type: 'table', layout: { x: 0, y: 2, w: 12, h: 4 }, data: { query: {} } },
  ])
  const WM: ReportWatermark = {
    text: '华东大区',
    id: 'SP-20260925-AB12CD34',
    line: '本件为 华东大区 于 2026-09-25 专阅 · SP-20260925-AB12CD34',
  }
  const TILE = '华东大区 · SP-20260925-AB12CD34'

  const withWm = () => snapshotHtml(DOC, VALUES, RUNTIME, { footer: '快照', watermark: WM })
  /** 阳性对照：同一份产物**不给**水印。这一节里每条「没有」都对着它核一遍——
   *  否则断言可能只是「这一份产物本来就长这样」。 */
  const without = () => snapshotHtml(DOC, VALUES, RUNTIME, { footer: '快照' })

  it('页脚那两行是**同一个** `<footer>`（不是两个页脚块）', () => {
    const html = withWm()
    const foot = html.slice(html.indexOf('<footer>'), html.indexOf('</footer>'))
    expect(foot).toContain('快照')
    // 水印整句缩进一格 `.wml`，它自带 4px 上间距（`footer` 那圈 padding 只算一次）
    expect(foot).toContain(`<div class="wml">${WM.line}</div>`)
    expect([...html.matchAll(/<footer>/g)]).toHaveLength(1)
    expect(without()).not.toContain('class="wml"')
  })

  it('平铺那一层在，瓦片是「名字 · 编号」，且**编号在瓦片里**（截图裁中段也追得回来）', () => {
    const html = withWm()
    expect(html).toContain('<div class="sp-wm" aria-hidden="true">')
    expect([...html.matchAll(new RegExp(`<span>${TILE}</span>`, 'g'))]).toHaveLength(4 * 14)
    // 阳性对照：不给水印时这一层整个不存在（正文里没有 `sp-wm` 这四个字）
    expect(without()).not.toContain('sp-wm')
  })

  it('那一层压在遮罩与容器之上，且不抢点击（开着下钻容器截图，水印得还在）', () => {
    const html = withWm()
    const rule = html.slice(html.indexOf('.sp-wm {'), html.indexOf('.sp-wm > span'))
    expect(rule).toContain('position: fixed')
    // 69 = 全屏遮罩、70 = 全屏容器、60 = 筛选浮层：追溯那一层要盖过它们全部
    expect(rule).toMatch(/z-index:\s*80/)
    expect(rule).toContain('pointer-events: none')
    // 打印时否则浏览器会把这一层当背景丢掉——PDF 每一页的水印就没了
    expect(rule).toContain('print-color-adjust: exact')
    expect(rule).toContain(`rotate(${WM_ANGLE_DEG}deg)`)
    expect(rule).toContain(`opacity: ${WM_ALPHA}`)
  })

  it('源码里那条注释带编号与名字（右键看源码搜得到），而且**不给水印就没有它**', () => {
    const html = withWm()
    expect(html).toMatch(/<!-- 水印 SP-20260925-AB12CD34 · 华东大区 · 生成 \d{4}-\d{2}-\d{2}T[\d:.]+Z -->/)
    expect(without()).not.toContain('<!-- 水印')
  })

  /** HTML 注释的定界符是 `--`：作者填的词是自由文本，`张三--李四` 会让注释提前收尾，
   *  后面半句（含生成时间）跑到正文里去。折成一个连字符最省事，也没人会因此认不出来。 */
  it('注释里不许出现 `--`（作者名里带了也要折掉）', () => {
    const html = snapshotHtml(DOC, VALUES, RUNTIME, {
      watermark: { text: '张--三', id: 'SP-1', line: '本件为 张--三 专阅' },
    })
    const start = html.indexOf('<!-- 水印')
    const inner = html.slice(start + 4, html.indexOf('-->', start)) // 掐掉定界符本身再看
    expect(inner).toContain('张-三')
    expect(inner).not.toContain('--')
    // 阳性对照：页脚那一行照旧是作者写的两个字——折叠只发生在注释里
    expect(html).toContain('本件为 张--三 专阅')
  })

  it('页脚那行与瓦片都走转义：作者名里的尖括号关不掉任何东西', () => {
    const html = snapshotHtml(DOC, VALUES, RUNTIME, {
      footer: '快照',
      watermark: { text: '甲公司', id: 'SP-1', line: '本件为 <script>alert(1)</script> 专阅' },
    })
    expect(html).not.toContain('<script>alert(1)</script> 专阅')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; 专阅')
  })

  it('加了水印的产物照样零外部依赖（那一层是纯 CSS，没多一个请求）', () => {
    const html = withWm()
    expect(html).not.toMatch(/<script[^>]+src=/i)
    expect(html).not.toMatch(/<link[^>]+href=/i)
    expect(html).not.toMatch(/@import/i)
    expect(html).not.toMatch(/url\(\s*['"]?https?:/i)
    expect(html).not.toMatch(/(?:src|href)\s*=\s*['"]https?:/i)
  })

  /** PDF 那一面是快照的孪生兄弟，水印那三处逐一对上：够不着的话「导出的 PDF 上没有水印」
   *  只有在真打印一次之后才看得出来。 */
  it('打印页同样有那两行 + 那一层', () => {
    const html = printHtml(DOC, VALUES, { c1: 'data:image/png;base64,AAAA' }, { footer: '快照', watermark: WM })
    expect(html).toContain(`<div class="wml">${WM.line}</div>`)
    expect(html).toContain('<div class="sp-wm" aria-hidden="true">')
    expect(html).toMatch(/<!-- 水印 SP-20260925-AB12CD34/)
    // `position:fixed` 那一条是「PDF 每页都有水印」的**全部依据**（页脚那行只在末尾）
    expect(html).toContain('.sp-wm { position: fixed;')
  })
})

/** 体积守卫。原来那条 `https?://` 全文断言挡的是「去网上取」，现在由结构断言接棒；
 *  这条挡的是另一件事：**悄悄再塞一个库进来**。 */
describe('内联运行时的体积预算', () => {
  it('四块运行时合计 ≤ 1.3MB', () => {
    const total = [echartsRaw, picoRaw, alpineRaw, tablesortRaw].reduce((n, s) => n + s.length, 0)
    // 实测 1,263,663 B（echarts 1,121,215 + pico 83,315 + alpine 55,886 + tablesort 3,247）
    expect(total).toBeLessThanOrEqual(1.3 * 1024 * 1024)
  })

  it('loadReportRuntime 拿到的就是这四个包（深路径没写错才会解析得到）', async () => {
    const runtime = await loadReportRuntime()
    expect(runtime).toEqual({
      echarts: echartsRaw,
      pico: picoRaw,
      alpine: alpineRaw,
      tablesort: tablesortRaw,
    })
  })

  /** cube 数据段跟上面那四块运行时**分开算**：它是每份产物各不相同的一块（报表越大越胖），
   *  钉在这里的是「内嵌的是现成那份字节，不是重算出来的」——体积对不上就是有人又开始在导出
   *  那条路上算数了（方案第六节：导出不计算、只内嵌，因此没有失败模式）。 */
  it('cube 数据段按原样内嵌，base64 一个字都不多', () => {
    const html = snapshotHtml(
      report([{ id: 'c_1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} } }]),
      { c_1: RESULT },
      RUNTIME,
      {
        cubes: [{ sourceId: '数据', data: CUBE_SAMPLE.data, header: CUBE_SAMPLE.header as unknown as CubeHeader }],
        filters: { title: '筛选', all: '全部', blank: '（空）', dateStart: '开始日期', dateEnd: '结束日期', today: '今天', clear: '清空', selected: '已选 {n} 项', locale: 'zh-CN', weekStart: 1, noMatch: '无匹配数据', totals: '合计', subtotal: '{name} 小计', compare: { cur: '本期', base: '对照', diff: '差额', pct: '差额率', rate: '达成率', share: '占比' }, search: '搜索…', searchNone: '没有匹配的行', frozen: 'x', frozenParams: 'x', frozenParamsNote: 'x', detail: 'x', detailNote: 'x', disabled: 'x', drill: { back: '上一层', clear: '清除', home: '首页', noData: '未包含下钻数据', slow: '下钻较慢', close: '关闭' } },
      },
    )
    expect(html).toContain(CUBE_SAMPLE.data)
    // 内嵌的基串只有一处（内联一次）——两处就会让每份产物白胖一倍
    expect(html.split(CUBE_SAMPLE.data)).toHaveLength(2)
  })

  it('Pico 的主题变量仍由我们喂（改主题不用改 Pico 源码）', () => {
    const html = snapshotHtml(report([]), {}, RUNTIME)
    expect(html).toContain('--pico-primary:')
    expect(html).toContain('--pico-background-color:')
    // 报表观感不随收件人的系统主题漂
    expect(html).toContain('data-theme="light"')
  })
  /** 🔴 **那批覆盖必须挂在 `:root[data-report-theme]` 上，不能退回光秃秃的 `:root`。**
   *  Pico 自己的浅色变量长在 `:root:not([data-theme=dark]), [data-theme=light]` 上——`:root` 加一个
   *  `:not([…])` ＝ **(0,2,0)**，而光秃秃的 `:root` 只有 (0,1,0) ⇒ **亮主题下这二十来条一条都压不住**：
   *  页签与「分页 / 瀑布」那两颗实心丸一直是最初那支 Pico 蓝 `#0172ad`（violet 的 accent 是 `#7c3aed`），
   *  换哪套浅色主题都不动；而**深色主题下 Pico 那条是 `[data-theme=dark]`（同样 (0,1,0)、却排在产物更
   *  前面）** ⇒ 同分看先后，我们反倒赢。用户 2026-10-14 报的「亮主题没有跟随变化，深色主题有变化」
   *  就是这个不对称（他给的那张截图里「概览」那颗丸算出来正是 `#0172AD`）。
   *
   *  `color-scheme` **不许跟着搬过去**：那一位得听**每条主题自己那一块**（`themeVarsBlock`，同样
   *  (0,2,0) 但排在 baseCss 更前面）的，搬过去会把深色主题压成浅色。
   *
   *  这条闸只钉「选择器与分组」；**真正的判据是浏览器算出来的颜色**（2026-10-14 实测：同一份产物只挪这
   *  一段 ⇒ 全篇只有那两颗实心丸变色、深色那份逐项零差异）。 */
  it('Pico 那批覆盖挂在 `:root[data-report-theme]` 上，且 `color-scheme` 没跟着搬过去', () => {
    const html = snapshotHtml(report([]), {}, RUNTIME)
    const head = html.indexOf(':root[data-report-theme] {')
    const tail = html.indexOf('--pico-form-element-border-color: var(--card-border); }', head)
    expect(head, '那批覆盖没挂上 `:root[data-report-theme]`：亮主题下一条都压不住 Pico').toBeGreaterThan(-1)
    const picoBlock = html.slice(head, tail)
    expect(picoBlock).toContain('--pico-primary: var(--accent);')
    expect(picoBlock).toContain('--pico-primary-background: var(--accent);')
    expect(picoBlock, '`color-scheme` 搬进来了 ⇒ 它 (0,2,0) 又排在主题块后面，深色主题会被压成浅色')
      .not.toContain('color-scheme')
    // 反面：留在 `:root` 那一段里（(0,1,0)）—— 就是用户报的那个 bug
    const rootBlock = html.slice(html.indexOf(':root { color-scheme: light;'), html.indexOf('--sp-box-ms: 280ms; }'))
    expect(rootBlock, '那批 `--pico-*` 又退回光秃秃的 `:root` 了').not.toContain('--pico-')
    expect(rootBlock).toContain('color-scheme: light')
  })

  /** 两个属性是一对：`data-report-theme` 说的是「取哪一套色」，`data-theme` 说的是
   *  「这一面是深底还是浅底」（Pico 的暗面开关，生成期按 theme.dark 写、运行时 applyTheme 同步）。
   *  遮罩现在是**定值**、不认这一位了，但这一位仍是面朝内其它东西的判据，钉住它别掉。 */
  it('深底那套主题：产物挂 data-theme="dark"', () => {
    const dark = snapshotHtml({ ...report([]), report: { name: '销售月报', theme: 'screen' } }, {}, RUNTIME)
    expect(dark).toContain('data-theme="dark"')
    expect(dark).not.toContain('<html lang="zh-CN" data-theme="light"')
    // 四套主题的名字照旧都在
    expect(dark).toContain('data-report-theme="screen"')
  })

  /** 大屏模式（导出面板那一行）**2026-09-27 整条撤了**——用户：「导出 html 设置中，删除大屏相关」。
   *  它管的是「收掉工具条 + 画布等比铺满 + 一只极简页码（外加可选的自动翻页）」，而面板那一行是
   *  它唯一的开关，所以连产物里那一整套也一并删了（同上一轮撤回落栏那条标准：不留点不亮的路）。
   *
   *  这一整段（stage / `screenCss` / `SCREEN_PAGER` / `screenNav` / `fitStage` / `autoTick` 共七条
   *  用例）随之作废，**换成正向的「撤干净了」那一条**（见上面 D2.2 后面那条）。留这段注释是为了
   *  下一个读到这里的人知道：它不是一个被遗漏的缺口，是一次有意的删除。
   *
   *  **注意「大屏」这个词在本文件里还有另一处**：`report.theme = 'screen'`（四套配色里最深的那套，
   *  见上面「深底那套主题」）。那是**主题**，与这里撤掉的**导出模式**是两件事，别连坐。
   */
})

describe('文本块：档位 / 对齐 / 壳 / 变量', () => {
  /** 正文一格的 HTML。`report()` 的报表名是「销售月报」、数据源 id 是「数据」、页名是「经营概览」 */
  const cell = (patch: Partial<ReportComponent>, values: SnapshotValues = {}) =>
    reportBodyHtml(
      report([{ id: 'x', type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: '一段正文', ...patch }]),
      values,
    )

  it('**没写过 textStyle 的老报表逐字不变**：`cell text` 两个老类名都在，档位与三向对齐是最初那档', () => {
    const html = cell({})
    expect(html).toContain('<div class="cell text t-body a-left v-top"')
    expect(html).toContain('一段正文')
  })

  it('换行照旧出 <br>，HTML 照旧转义（档位没动这条老路）', () => {
    const html = cell({ text: '第一行\n第二行 <b>x</b>' })
    expect(html).toContain('第一行<br>第二行 &lt;b&gt;x&lt;/b&gt;')
  })

  it('带壳：**不发 `text` 类**（`.cell.text` 那条管的就是透明无边框），就是一只普通卡片', () => {
    const html = cell({ textStyle: { boxed: true } })
    expect(html).toContain('<div class="cell t-body a-left v-top"')
    expect(html).not.toContain('cell text')
  })

  it('档位与对齐各自进类名', () => {
    expect(cell({ textStyle: { tier: 'title' } })).toContain('class="cell text t-title a-left v-top"')
    expect(cell({ textStyle: { align: 'center' } })).toContain('class="cell text t-body a-center v-top"')
    expect(cell({ textStyle: { align: 'right' } })).toContain('class="cell text t-body a-right v-top"')
  })

  it('垂直对齐进 `v-*` 类名，**与水平那个各走各的**（`middle` 不是 `center`）', () => {
    expect(cell({ textStyle: { valign: 'middle' } })).toContain('class="cell text t-body a-left v-middle"')
    expect(cell({ textStyle: { valign: 'bottom' } })).toContain('class="cell text t-body a-left v-bottom"')
    expect(cell({ textStyle: { align: 'center', valign: 'middle' } })).toContain('class="cell text t-body a-center v-middle"')
    // 只写水平时垂直仍是默认档，反之亦然
    expect(cell({ textStyle: { align: 'center' } })).toContain('v-top')
    expect(cell({ textStyle: { valign: 'bottom' } })).toContain('a-left')
  })

  it('`baseCss` 里四条档位规则、三条水平对齐规则、三条垂直对齐规则都在（快照与打印页共用这一份）', () => {
    const html = snapshotHtml(report([]), {}, RUNTIME)
    for (const tier of ['body', 'subhead', 'title', 'note']) expect(html).toContain(`.cell.t-${tier} {`)
    for (const align of ['left', 'center', 'right']) expect(html).toContain(`.cell.a-${align} {`)
    for (const valign of ['top', 'middle', 'bottom']) expect(html).toContain(`.cell.v-${valign} {`)
  })

  it('**`v-top` 那档就是内容框上沿**（`flex-start`）——三档都走 flex，默认档不变形', () => {
    const html = snapshotHtml(report([]), {}, RUNTIME)
    expect(html).toContain('.cell.v-top { display: flex; flex-direction: column; justify-content: flex-start; }')
    expect(html).toContain('.cell.v-middle { display: flex; flex-direction: column; justify-content: center; }')
    expect(html).toContain('.cell.v-bottom { display: flex; flex-direction: column; justify-content: flex-end; }')
  })

  it('正文那档的规则逐字等于页面基准：`.cell.t-body` 与 `body{font:14px/1.57}` 同规格', () => {
    const html = snapshotHtml(report([]), {}, RUNTIME)
    expect(html).toContain('.cell.t-body { font-size: 14px; font-weight: 400; line-height: 1.57; }')
  })

  it('打印页（PDF）吃的是同一份 baseCss，档位与垂直对齐规则跟着进纸', () => {
    const html = printHtml(report([]), {}, {})
    expect(html).toContain('.cell.t-title {')
    expect(html).toContain('.cell.a-center {')
    expect(html).toContain('.cell.v-middle {')
  })

  it('四个占位符换成真值：报表名/页名/数据源来自文档，日期是渲染当时那一天', () => {
    const html = cell({ text: '{报表名}·{页名}·{数据源}·{日期}' })
    expect(html).toContain(`销售月报·经营概览·数据·${todayIso()}`)
    expect(html).not.toContain('{报表名}')
  })

  it('别的花括号原样留着，不会被当成变量吃掉', () => {
    expect(cell({ text: '{随便}' })).toContain('{随便}')
  })

  it('变量值里的尖括号照旧转义（插值发生在转义之前，不是一个 XSS 的口子）', () => {
    const html = reportBodyHtml(
      { ...report([]), pages: [{ id: 'p1', title: '<img src=x>', components: [{ id: 'x', type: 'text', layout: { x: 0, y: 0, w: 12, h: 1 }, text: '{页名}' }] }] },
      {},
    )
    expect(html).toContain('&lt;img src=x&gt;')
    expect(html).not.toContain('<img src=x>')
  })
})

describe('图片块（T7）：那串 data URI 进产物，别的一概进不来', () => {
  /** 正文一格的 HTML。`report()` 的报表名是「销售月报」、数据源 id 是「数据」、页名是「经营概览」 */
  const cell = (image?: ReportComponent['image']) =>
    reportBodyHtml(report([{ id: 'x', type: 'image', layout: { x: 0, y: 0, w: 4, h: 4 }, ...(image ? { image } : {}) }]), {})
  const PNG = 'data:image/png;base64,iVBORw0KGgo='

  it('那一格就是 `<img>`：`cell icell` + `img` 两个类、`object-fit` 内联给', () => {
    const html = cell({ data: PNG })
    expect(html).toContain('<div class="cell icell"')
    expect(html).toContain(`<img class="img" src="${PNG}" alt="" style="object-fit:contain">`)
  })

  it('三档 `fit` 都写在 `object-fit` 上（不是类名，也不是不写就走缺省）', () => {
    for (const fit of ['contain', 'cover', 'fill'] as const) {
      expect(cell({ data: PNG, fit }), fit).toContain(`style="object-fit:${fit}"`)
    }
  })

  it('`alt` **恒写**（哪怕是空串）：读屏与分享页靠它，少写一档是「未知」不是「没有」', () => {
    expect(cell({ data: PNG })).toContain('alt=""')
    expect(cell({ data: PNG, alt: '华东销量趋势' })).toContain('alt="华东销量趋势"')
  })

  it('`alt` 里的尖括号与引号照旧转义（它是一个属性值，不是 HTML 的口子）', () => {
    const html = cell({ data: PNG, alt: '" onload="alert(1)' })
    expect(html).not.toContain('onload="alert(1)"')
    expect(html).toContain('alt="&quot; onload=&quot;alert(1)"')
  })

  it('**认不出的一律整格不出**：相对路径 / 外链 / 空 / 没有 image 这一棵', () => {
    // 这是「一个文件、断网可开」那条不变量在最外层的落地：写相对路径的定义在分享页里会 404，
    // 而 404 的 <img> 是一只带边框的破图标，比空白难看也更容易被当成产物坏了
    for (const bad of ['logo.png', './a/b.jpg', 'https://cdn.example.com/a.png', '', 'javascript:alert(1)']) {
      expect(cell({ data: bad }), bad).not.toContain('<img')
    }
    expect(cell()).not.toContain('<img')
  })

  it('读侧那一道**只认「`data:image/` 开头」这一句**——认格式是写侧的事', () => {
    // 两条判据刻意不是一条（见 `report-picture.imageSrcOf` 那段）：**写**进来的必须规规整整
    // （`isImageDataUri`，只认那四种位图、不容空白），**读**出去的只挡「不是 data:」这一类——
    // 别人的工具编码出来的 data URI 带换行照样画得出来，为几条空白把图丢掉才是真的坏。
    // 「只认四种位图」是**写侧**与 sidecar 的纪律（`report-picture.spec.ts` 钉着），这里不必再挡：
    // 落盘那关过不去，读侧放行的顶多是一份手改出来的定义，而 `img` 里的 SVG 不执行脚本。
    expect(cell({ data: 'data:image/svg+xml;base64,AAA' })).toContain('<img')
    // 但「不是 data:」这一句是硬的
    expect(cell({ data: 'blob:http://x/y' })).not.toContain('<img')
  })

  it('**产物里凡 `<img>`，`src` 都是 `data:`**（一次扫全文，不是逐条列举）', () => {
    // 这条不变量是 `REPORT-COMPONENTS-AND-CAPABILITIES-PLAN.md` §0 那条的落地。取的是**来源最杂**
    // 的一份：打印页同时带着图片块那张 data URI 图与图表的 2× 位图，再加上一张**故意走外链**的
    // 图片块（它必须整格不出，一张 `<img>` 都不留）。
    const doc = report([
      { id: 'ok', type: 'image', layout: { x: 0, y: 0, w: 4, h: 4 }, image: { data: PNG } },
      { id: 'bad', type: 'image', layout: { x: 4, y: 0, w: 4, h: 4 }, image: { data: 'https://cdn.example.com/a.png' } },
      { id: 'k1', type: 'kpi', layout: { x: 0, y: 4, w: 3, h: 2 }, data: { query: {} } },
      { id: 'c1', type: 'chart', layout: { x: 0, y: 6, w: 12, h: 6 }, data: { query: {} }, chart: { type: 'bar' } },
    ])
    const html = printHtml(doc, VALUES, { c1: 'data:image/png;base64,AAAA' }, {})
    const srcs = [...html.matchAll(/<img\b[^>]*?\ssrc="([^"]*)"/gi)].map((m) => m[1])
    // 两张：图片块那张 + 图表那张位图。少一张就说明这条断言其实没扫到东西
    expect(srcs.length, '这一份里扫到的 <img> 与预期不符（断言可能等于没跑）').toBe(2)
    expect(srcs.filter((s) => !s.startsWith('data:'))).toEqual([])
    expect(html).not.toContain('cdn.example.com')
  })

  it('`icell` 把 `.cell` 那圈白底/描边/内边距全抹平（图自己就是这一格的边）', () => {
    // 与筛选器格子同样的理由：给一张透明底的 logo 套一层白卡 + 1px 描边，观感是「贴错了」；
    // 而四个面画的壳还会把图挤小一圈、与作者摆的尺寸对不上
    const html = snapshotHtml(report([]), {}, RUNTIME)
    expect(html).toContain('.cell.icell { background: transparent; border: 0; padding: 0; }')
    expect(html).toContain('.cell.icell > .img { display: block; width: 100%; height: 100%; }')
  })

  it('两份 baseCss（快照与打印页）都带着 `icell` 那两条——图进纸也要贴边', () => {
    expect(printHtml(report([]), {}, {}), '打印页那份 baseCss 里没有 icell').toContain('.cell.icell {')
  })

  it('长图与打印页**不摘**图片格子（摘的只有筛选器）', () => {
    // `withoutFilterCells` 只认 filter：图是内容，摘掉它等于把作者摆的东西删了
    const doc = report([{ id: 'x', type: 'image', layout: { x: 0, y: 0, w: 4, h: 4 }, image: { data: PNG } }])
    expect(printHtml(doc, {}, {})).toContain('<img class="img"')
  })
})

/* ------------------------------ 卡片头在**产物**这一面（2026-10-14） ------------------------------ */

describe('🔴 卡片头：十型都要在产物里露出来（预览跑的就是这一份 HTML）', () => {
  // **用户 2026-10-14 报的**：「添加了标题，预览不显示」——右栏写了大标题 / 小标题，设计器画布上
  // 有、预览里没有。成因：产物这一面的头**只拼在 `cellBodyHtml` 那一处**，而 `chart` / `text` /
  // `image` 三型的正文根本不走它（一个的容器由调用方给、一个走插值、一个走 `<img>`）⇒ 头谁也不画。
  // ⚠️ 当时单测**全绿**：钉的是 `cellBodyHtml` 那一层，而那三型压根到不了那儿——判据落在别的路上
  //   等于没判。这一条钉的是**产物那条路**（`reportBodyHtml` → `componentHtml`）。
  const HEAD = { title: '这是大标题', subtitle: '这是小标题' }
  const body = (comp: ReportComponent, values: SnapshotValues = {}) => reportBodyHtml(report([comp]), values)
  const LAYOUT = { x: 0, y: 0, w: 6, h: 6 }
  /** 十型各来一件（取数的那些**一个 `values` 都不给**：那样走的是「没数据」那一支，
   *  头照样该在——读者没见过数据的卡也有标题）。 */
  const TEN: ReportComponent[] = [
    { id: 'k1', type: 'kpi', layout: LAYOUT, data: { query: {} } },
    { id: 't1', type: 'table', layout: LAYOUT, data: { query: {} } },
    { id: 'c1', type: 'chart', layout: LAYOUT, data: { query: {} }, chart: { type: 'bar' } },
    { id: 'c2', type: 'compare', layout: LAYOUT, data: { query: {} }, compare: { goodWhen: 'up' } },
    { id: 'x1', type: 'text', layout: LAYOUT, text: '华东领先' },
    { id: 'i1', type: 'image', layout: LAYOUT, image: { data: 'data:image/png;base64,iVBORw0KGgo=' } },
    { id: 'r1', type: 'rank', layout: LAYOUT, data: { query: {} } },
    { id: 'p1', type: 'progress', layout: LAYOUT, data: { query: {} } },
    { id: 'm1', type: 'metric_group', layout: LAYOUT, data: { query: {} } },
    { id: 'ct1', type: 'chart_table', layout: LAYOUT, data: { query: {} }, chart: { type: 'bar' } },
  ]

  it('十型**一个不落**都画得出头（漏一型的症状就是「导出去没了」，而画布上有）', () => {
    for (const c of TEN) {
      const html = body({ ...c, head: HEAD } as ReportComponent)
      expect(html, `${c.type} 那一格没有大标题`).toContain('这是大标题')
      expect(html, `${c.type} 那一格没有小标题`).toContain('这是小标题')
    }
  })

  it('🔴 图那一型（用户报的那一张）：头在、而且**图容器的高扣掉了头那一截**', () => {
    const comp: ReportComponent = { id: 'c1', type: 'chart', layout: LAYOUT, data: { query: {} }, chart: { type: 'bar' }, head: HEAD }
    // 带值才有图容器（没有值时那一支画的是「（无数据）」那句）
    const html = reportBodyHtml(report([comp]), { c1: RESULT })
    expect(html).toContain('这是大标题')
    // 图是**定高**的：不扣就是头把它顶出卡片，底下那行刻度被裁（`.cell{overflow:hidden}`）
    expect(html).toContain(`data-chart="c1" style="height:${cellHeight(comp.layout.h!, ROW_PITCH) - 40 - headPxOf(comp)}px"`)
    // 反面：没有头时那算式与从前**一个字不差**（老定义的字节基线另有一条钉着整份）
    const plain = reportBodyHtml(report([{ ...comp, head: undefined }]), { c1: RESULT })
    expect(plain).not.toContain('这是大标题')
    expect(plain).toContain(`data-chart="c1" style="height:${cellHeight(comp.layout.h!, ROW_PITCH) - 40}px"`)
  })

  it('🔴 有头的那一格变成 flex 列 + 正文套上 `.cbody`（正文里那些 `height:100%` 才量得到「头下面」）', () => {
    const headed = body({ id: 'k1', type: 'kpi', layout: LAYOUT, data: { query: {} }, head: HEAD } as ReportComponent)
    expect(headed).toContain('display:flex;flex-direction:column')
    expect(headed).toContain('<div class="cbody" style="flex:1 1 auto;min-height:0">')
    // 没有头 ⇒ 两样都不写（产物字节与从前逐字相同）
    const plain = body({ id: 'k1', type: 'kpi', layout: LAYOUT, data: { query: {} } })
    expect(plain).not.toContain('display:flex;flex-direction:column')
    expect(plain).not.toContain('cbody')
  })

  it('图片块是那一处的例外：图**留在直接子代**上（`.cell.icell > .img` 是直接子代选择器）', () => {
    const comp: ReportComponent = { id: 'i1', type: 'image', layout: LAYOUT, image: { data: 'data:image/png;base64,iVBORw0KGgo=' }, head: HEAD }
    const html = body(comp)
    expect(html).toContain('这是大标题')
    expect(html).toContain('<img class="img"')
    // `flex:1 1 auto` 顶替类里那条 `height:100%`（不顶的话图仍是整格高、底下被头挤掉）
    expect(html).toContain('flex:1 1 auto;min-height:0;height:auto')
    expect(html).not.toContain('cbody')
  })

  it('报表级那一档（`report.headAlign`）也走到这三型上（对齐落在头那一块上）', () => {
    for (const c of [TEN[2], TEN[4], TEN[5]]) {
      const doc = { ...report([{ ...c, head: { title: 't' } } as ReportComponent]), report: { name: '销售月报', headAlign: 'center' as const } }
      expect(reportBodyHtml(doc, {}), c.type).toContain('text-align:center')
    }
  })
})

describe('withoutFilterCells（长图与打印页：摘掉筛选器格子，并把空出来的行收掉）', () => {
  const kpi = (id: string, y: number, h = 2): ReportComponent => ({ id, type: 'kpi', layout: { x: 0, y, w: 12, h }, data: { query: {} } })
  const filter = (id: string, y: number, x = 0, w = 12, h = 2): ReportComponent => ({ id, type: 'filter', layout: { x, y, w, h } })

  it('筛选器格子整个不见，它下面的卡片往上顶满', () => {
    const doc = report([kpi('a', 0), filter('fx', 2), kpi('b', 4)])
    const out = withoutFilterCells(doc)
    expect(out.pages[0].components.map((c) => c.id)).toEqual(['a', 'b'])
    expect(out.pages[0].components.find((c) => c.id === 'b')?.layout.y).toBe(2)
  })

  it('高两格的筛选器顶掉两行', () => {
    const doc = report([kpi('a', 0), filter('fx', 2, 0, 12, 3), kpi('b', 5)])
    const out = withoutFilterCells(doc)
    expect(out.pages[0].components.find((c) => c.id === 'b')?.layout.y).toBe(2)
  })

  it('筛选器与别的卡片**并排**时那一行照旧占着，只在横向留白——不做横向重排', () => {
    const doc = report([kpi('a', 0), { ...filter('fx', 2, 0, 6), }, { ...kpi('b', 2), layout: { x: 6, y: 2, w: 6, h: 2 } }, kpi('c', 4)])
    const out = withoutFilterCells(doc)
    expect(out.pages[0].components.map((c) => c.id)).toEqual(['a', 'b', 'c'])
    expect(out.pages[0].components.find((c) => c.id === 'b')?.layout.y).toBe(2) // 没往上挪
    expect(out.pages[0].components.find((c) => c.id === 'c')?.layout.y).toBe(4)
  })

  it('没有筛选器时**原样返回同一份页对象**（不白白重建整份文档）', () => {
    const doc = report([kpi('a', 0)])
    const out = withoutFilterCells(doc)
    expect(out.pages[0]).toBe(doc.pages[0])
  })

  it('不动传进来的那份 doc（同一次导出里它还要给别的面用）', () => {
    const doc = report([kpi('a', 0), filter('fx', 2), kpi('b', 4)])
    const out = withoutFilterCells(doc)
    expect(doc.pages[0].components).toHaveLength(3)
    expect(out).not.toBe(doc)
  })
})

/** **判据 3′（视图方案 §14 风险 1 的那张网）**：不带 `slot` 的输出与「容器进视图之前」**逐字节相同**。
 *
 *  下一期要给 `componentHtml` / `pageHtml` 加一个可选形参 `slot`（视图进容器时那份渲染带后缀，
 *  免得与正文那份撞 id），而这两个函数是**生成期渲染**——正文那一份与打印页都从它们出。
 *  纪律是**先立网、再改函数**：这里把三条渲染面在同一份 fixture 上的输出钉死在基线字节上
 *  （基线取自 `6ba3526`，也就是动 `slot` 之前的那个提交），改完 `componentHtml` 之后这一组
 *  必须一个字节都不动。
 *
 *  **为什么是「钉基线」而不是像判据 6 那样比两次输出**：判据 6 比的是**同一份代码的两个入参**
 *  （加不加阶梯），而这里要对的「之前」在 git 里、不在运行时——只能在改之前把字节取下来。
 *  基线存 sha256 与字节数（`__fixtures__/noslot-golden.ts`）；失败时那句话带上两个哈希，
 *  另有一条**读得懂**的断言钉住 `data-cell` 那一处（真正会被 `slot` 碰到的就是它）。
 *
 *  **三条面里 PNG 钉的是「版面那一层」**：真像素要 canvas（jsdom 没有），这一层钉的是同一个 doc
 *  算出来的**版面高度**（页高、落位、文案）。`slot` 若碰到这一面，先从这儿红。
 *
 *  基线怎么重取（**只在「这一笔就是故意要改这几面」时才重取**，重取时往三态方案 §12 记一条）：
 *  `SP_WRITE_NOSLOT_GOLDEN=1 npx vitest run src/lib/report-export.spec.ts`。
 *
 *  **2026-09-29 第 5 期 A 块：四条面变三条。** 报表 PPTX 出口退役（`docs/DECK-PPTX-PLAN.md`
 *  §3 A 块），`pptx` 那一项（原 sha `37b8ea3d…`、2,169 字节）从基线与本文件里一并摘掉。
 *  **正文 / 打印页那两面的字节一个字都没动**——这一点由「取完基线的第一次运行仍然全绿」自证，
 *  不是靠人眼比。
 *
 *  **2026-10-09（报表编辑器恢复那一轮）：第二十六次重取。** 只动 `print` 那一项
 *  （123,451 → **124,388 B**，+937 = `baseCss` 里新加的那段注释 + `html { background:
 *  var(--page-bg) }` 一条；`body` / `height` 逐位不变）。为什么加那一条：用户口径「预览时候的
 *  背景要铺满，当前只显示了有内容的高度」—— Pico 那句 `:where(:root){background-color:
 *  var(--pico-background-color)}` 本来管这件事，可它的变量被 Pico 自己那句
 *  `:root:not([data-theme=dark])` 盖回 `#fff`（两个伪类对上一个 `:root`），于是 `html` 是白的、
 *  `body` 那层底色不再往画布上传，短报表下面留一大片白。打印页那一面**渲染没变**
 *  （它本来就不带 Pico，画布底色一直是 body 传播上去的），变的只是那段 CSS 文本。 */
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
/** 基线落盘的位置**按本文件自己算**，不看 cwd（vitest 的 cwd 是仓库根，但这条不该依赖它）。 */
const GOLDEN_PATH = fileURLToPath(new URL('./__fixtures__/noslot-golden.ts', import.meta.url))

describe('判据 3′：不带 slot 的生成期渲染与基线逐字节相同', () => {
  const CARDS: ReportDoc['pages'][number]['components'] = [
    { id: 'k1', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } },
    { id: 'x1', type: 'text', layout: { x: 3, y: 0, w: 9, h: 2 }, text: '华东领先' },
    { id: 't1', type: 'table', layout: { x: 0, y: 2, w: 12, h: 4 }, data: { query: {} } },
    { id: 'c1', type: 'chart', layout: { x: 0, y: 6, w: 12, h: 6 }, data: { query: {} }, chart: { type: 'bar' } },
  ]
  const DOC = report(CARDS)
  const PNG = 'data:image/png;base64,AAAA'
  /** 三条面的输出原样取下来：正文那一份、打印页那一份、PNG 那一面的版面高度。 */
  const faces = () => ({
    body: reportBodyHtml(DOC, VALUES, {}),
    print: printHtml(DOC, VALUES, { c1: PNG }),
    height: reportImageHeight(DOC, {}),
  })

  it('正文那一份：字节与基线相同', () => {
    expect(sha256(faces().body), '正文（reportBodyHtml）的字节变了').toBe(NOSLOT_GOLDEN.sha.body)
  })

  it('打印页那一份：字节与基线相同', () => {
    expect(sha256(faces().print), '打印页（printHtml）的字节变了').toBe(NOSLOT_GOLDEN.sha.print)
  })

  it('PNG 那一面：版面高度与基线相同', () => {
    expect(faces().height, 'PNG 那一面的页高变了').toBe(NOSLOT_GOLDEN.height)
  })

  it('真正会被 slot 碰到的那一处：`data-cell` 不带任何后缀（正文与打印页各一次）', () => {
    const out = faces()
    // 证伪点：`slot` 一旦漏到缺省这一支（比如默认值写成 `'_box'`、或拼串时忘了判空），
    // 这四个属性当场带上后缀。这两条断言就是为了让那种红**读得懂**，不必去比哈希。
    for (const [name, html] of [['正文', out.body], ['打印页', out.print]] as const) {
      for (const id of ['k1', 'x1', 't1', 'c1']) {
        expect(html, `${name}里 ${id} 的 data-cell 带了后缀`).toContain(`data-cell="${id}"`)
      }
    }
  })

  /** **重取基线的唯一入口**。平时一声不响地过；带上环境变量才写盘。
   *  为什么把生成器放在这儿而不是外部脚本：基线得跟着 fixture 走——两处各写一份 `CARDS`
   *  迟早会漂（漂了之后「基线对不上」看起来像回归，其实是取基线的那份 fixture 改了）。
   *  只在「这一笔就是故意要改这几面」时才用它，改完往三态方案 §12 记一条。 */
  it('重取基线（只有 SP_WRITE_NOSLOT_GOLDEN=1 时才写盘）', () => {
    if (!process.env.SP_WRITE_NOSLOT_GOLDEN) return
    const out = faces()
    const text = `/** 「判据 3′」的基线：三条渲染面在**动 \`slot\` 之前**的字节（取自 \`6ba3526\`）。
 *
 *  **这不是快照，是基线**：它只该在「这一笔就是故意要改这几面」时重取，重取时往三态方案 §12
 *  记一条。怎么重取见 \`report-export.spec.ts\` 里「判据 3′」那一段末尾那条用例。
 *
 *  **重取历史**（**只碰了 CSS 的那几轮只该动 \`print\` 那一项**；正文 / PNG 两面一起动
 *  就是碰了几何，那不是重取基线该干的事，回去查——**「该动哪一面」看这一轮碰了什么，
 *  不是一句「只动 print」**，最下面那一条就是反例）：
 *  - **D3.5（2026-09-25）**：\`baseCss\` 里 \`.pnl\` 那圈虚线从 \`border\` 换成 \`outline\`、
 *    窄屏那条下限的选择器收成 \`.page > .grid\` ⇒ \`print\` 80,984 → 81,530（+546）。
 *  - **S3「窗口标题栏筛选器」（2026-09-25）**：\`.pnl-h\` 加 \`position: relative\`、
 *    \`.pnl-t\` 加省略号那三条、新增 \`.pnl-h > .fbar\` 与 \`.pnl-h > .fbar-note\` ⇒
 *    \`print\` 81,530 → 83,392（+1,862）。
 *  - **窗口内布局那一轮（2026-09-25）**：\`.pnl\` 的 \`gap\` 从 \`GAP_PX\` 改成 \`0\`（标题栏那条带
 *    改成**整行**，分隔线于是正好落在内容区上沿——子卡距分隔线 = \`pad\`，与另外三边齐），
 *    外加 \`baseCss\` 里那段注释改长了 ⇒ \`print\` 83,392 → **83,775**（**+383**：−3 是
 *    \`12px\` 变 \`0\`、+386 是那段注释——**注释也算字节**，见下）。
 *  - **窗口边框改实线（2026-09-26）**：\`.pnl\` 的 \`outline\` 从 \`1px dashed\` 改成 \`1px solid\`
 *    （用户：「打开内边距，窗口四周要有实线边框」），外加注释改写 ⇒ \`print\` 83,775 → **83,960**（+185）。
 *    **每一次重取都只动 \`print\`**，正文 / PNG / PPTX 逐位不变——它们不含 CSS。
 *  - **框不要底色 + 边框取卡片色（2026-09-26）**：\`.pnl\` 撤掉 \`background\`、删掉 \`.nofill\` 那条，
 *    边框色从 \`--page-muted\` 改成 \`--card-border\`（与标题栏下沿那条分隔线同一档）⇒
 *    \`print\` 83,960 → **84,313**（+353）。
 *    三次都只动 \`print\`，正文 / PNG / PPTX 逐位不变——它们不含 CSS。
 *  - **明细表那几笔样式 + 右边冻结列（2026-09-26）**：排序图标调小并取主色、分页条换成方形
 *    图标键、表格加行悬停态、新增 \`.fzr\` 那一对粘性规则 ⇒ \`print\` 84,313 → **86,554**。
 *    **⚠️ \`baseCss\` 里的 CSS 注释也是产物字节的一部分**（整段 template literal 烘进去）：
 *    改一句注释同样会动 \`print\`。所以「只改注释」也要重取基线，别当它是噪声。
 *  - **排序图标 + 冻结列悬停底（2026-09-26）**：未排序态那枚常驻的灰 ⇅ 整条退役、排过的那两枚
 *    换成细箭头 ↑/↓、新增 \`--accent-hover-solid\`（悬停时给冻结列用的不透明档）与那条
 *    \`tbody/tfoot tr:hover > td.fz|.fzr\` 规则 ⇒ \`print\` 86,554 → **87,639**。
 *  - **排序图标改回常驻 + 实心三角（2026-09-26，同日第三轮）**：缺省那枚灰 ⇅ 重新常驻、
 *    排过那两枚从细箭头换回实心三角（同一轮用户：「图标改成长驻，排序图标细条看不清楚」）
 *    ⇒ \`print\` 87,639 → **87,625**。
 *  - **表内搜索框（2026-09-26，同日第五轮）**：那条规则的选择器抬到 \`.cell-body input.tsearch\`
 *    ——压过 Pico 给原生 input 的 \`height\`/\`padding\` 与 \`[type=search]\` 那圈放大镜位
 *    （用户：「生成后的产物搜索栏太高了」，实测 67px → 26px）⇒ \`print\` 87,671 → **89,041**。
 *  - **表头排序箭头：先挪出流、当天退回行内（2026-09-26，同日第六轮）**：用户第一轮报「表格列
 *    标题栏有时候默认会展示不全」，先把它挪出**行内流**（\`position: absolute; right: 1px\`，贴
 *    表头右边缘）⇒ \`print\` 89,041 → 91,669；第二轮用户要「图标要始终跟在标题文本后边」，于是
 *    退回行内、改去修**量宽那一头**（\`report-cell\` 的 \`fillColWidths\`：列宽只往上取整、钉住的
 *    列至少放得下标题——那个 \`Math.round\` 把 86.41 砍成 86，内容盒差 0.4px 装不下表头那行，
 *    \`.tfixed\` 的 \`text-overflow: ellipsis\` 于是把**整条标题**换成「客户地区…」）。CSS 规则
 *    因此与 89,041 那一版**逐字符相同**，差的只是这段注释（注释也进产物）⇒
 *    \`print\` 89,041 → **90,415**。
 *  - **日历弹层底部那一条（2026-09-26，同日第七轮）**：用户「html产物中的日期筛选器底部左侧今天，
 *    右侧清空」⇒ \`.fbar-cal-foot\` 的 \`justify-content\` 从 \`center\` 改成 \`space-between\`、
 *    \`.fbar-clear\` 那条样式**并成 \`.fbar-today, .fbar-clear\`**（新增那颗「今天」与它共用同一档），
 *    hover 与焦点两条同款各加一枚选择器 ⇒ \`print\` 90,415 → **90,661**（+246，含注释）。
 *    **照旧只动 \`print\`**：正文 / PNG / PPTX 逐位不变。
 *  - **撤掉「正文上方那条回落筛选栏」（2026-09-27）**：筛选栏从此只长在舞台上（筛选器格子或
 *    窗口标题栏），\`reportBodyParts\` 里那条回落栏整个删掉。**规则一条没改**，只把
 *    \`.pnl-h > .fbar\` 与 \`.cell.fcell > .fbar\` 两条注释里「给长在正文上方、背后什么都没有
 *    那条用的」改成今天的事实（那两个落点都长在别人画好的框里）⇒ \`print\` 90,661 → **90,753**
 *    （+92，全是那两条注释）。又一条「注释也算字节」的实例；**只动 \`print\`**，
 *    正文 / PNG / PPTX 逐位不变（它们不含 CSS）。
 *  - **导出设置那一轮（2026-09-27，§21.32）**：\`snapshotHtml\` 的 \`screen\` / \`screenAuto\`
 *    两条入参、\`screenCss\`、\`SCREEN_PAGER\` / \`screenNav\`、\`stageJs\` 与只服务它们的那几个
 *    常量整条删掉 ⇒ **\`print\` 一个字节都没动，基线没有重取**。这是**有对照的**（A/B：\`git stash\`
 *    回 HEAD 跑一遍、\`pop\` 再跑一遍，\`cmp\` 逐位相同）。它值得记一笔：那一轮删掉的是**产物里
 *    的一整段 JS**，可它只在「导出设置里开了大屏」时才进产物——**默认那一份本来就没有它**。
 *    换句话说，「改了 report-export.ts」不等于「基线要重取」，判据永远是**跑出来比字节**。
 *  - **主题四套加到十套（2026-09-27，§21.33）**：产物自带每一套主题的变量（\`themeVarsCss\`
 *    一块一套、运行时那张表一个键一套），所以**多六套就是多六块 CSS 加六个键** ⇒
 *    \`print\` 90,753 → **93,029**（+2,276）。这一笔最该记住的是**它不是手写的规则变了**：
 *    加主题时 \`print\` 一定会长，长出来的每一字节都是新那套的颜色；**正文 / PNG / PPTX
 *    照旧逐位不变**（它们不含 CSS），谁要是跟着动了，那才是真碰了几何。
 *  - **主题十套加到三十套（2026-09-27，§21.34）**：与上一轮**是同一条道理再走两遍**
 *    ——\`themeVarsCss\` 一块一套、运行时那张表一个键一套，多二十套就是多二十块 CSS 加二十个键
 *    ⇒ \`print\` 93,029 → **100,587**（+7,558）。值得记的是那个**每套成本**：这一轮 +7,558/20
 *    = 378 字节，上一轮 +2,276/6 = 379——同一个乘数，两轮可以互相验算。
 *    **正文 / PNG / PPTX 照旧逐位不变**：实测那三面的 sha 与字节数一个都没动，
 *    \`git diff\` 里只有 \`print\` 那两行（一行 sha、一行字节数）。
 *  - **主题三十套加到五十九套（2026-09-27，§21.35）**：**第三次走同一条道理**——多二十九套
 *    就是多二十九块 \`themeVarsCss\` ⇒ \`print\` 100,587 → **111,595**（+11,008）。
 *    这一笔的三轮乘数可以互相验算：**379.6**（本轮 +11,008/29）、**377.9**（上一轮 +7,558/20）、
 *    **379.3**（上上轮 +2,276/6）——同一个数是三套表共用的那 12 行变量。
 *    **正文 / PNG / PPTX 照旧逐位不变**（那三面不含 \`themeVarsCss\`）；这一轮与上两轮一样，
 *    \`git diff\` 里只有 \`print\` 那两行。它**不该红在别处**：红了就是碰到了几何，
 *    而不是「又加了几套颜色」。
 *  - **指标卡版面三旋钮（2026-09-27，§22.9）——\`body\` 头一回动**：这一轮给**每一张**指标卡的
 *    根节点无条件挂上四档取值（\`<div class="kpi a-left v-middle t-body arr-stack">\`），
 *    CSS 那边由 \`KPI_TIER_ORDER\` / \`KPI_TIERS\` / \`KPI_BADGE_LIFT\` 三张表驱动 ⇒
 *    \`body\` 1,446 → **1,479**（**+33**，正好是那四个 class 记号加空格）、
 *    \`print\` 111,595 → **115,909**（**+4,314**：新增的 \`.kpi.v-*\` / \`.kpi.a-*\` /
 *    \`.kpi.t-*\` 三组规则、那段「装不下 ⇒ 省略号」、\`.kpi-row\` / \`.kpi-vs\` / \`.kpi-rate\` /
 *    \`.kpi-bar\`，外加与上面一模一样的 33 字节）。
 *    **上面每一条都写着「只动 \`print\`」，那条规矩的前提是「这一轮只碰了 CSS」**——
 *    \`body\` 那一面是**不含 CSS 的正文 HTML**，只有标记本身（元素、class、内联样式、文本）
 *    变了它才会动。这一轮改的正是标记，所以 \`body\` 动是**对的**：判据从来不是「哪一面动过」，
 *    而是**「动的这一面本来就该动吗」**——\`pptx\`（sha \`37b8ea3d…\`、2,169 字节）与 \`height\`
 *    （763）这一轮逐位/逐值不变，那就是这条判据的对照。
 *    还有一点让这一笔更实：**四档全取缺省时的渲染结果与从前逐像素相同**
 *    （\`a-left v-middle t-body arr-stack\` 正是 \`.kpi\` 原来的左对齐 / 垂直居中 / 正文档 /
 *    上下两行），所以它是「记法变了、样子没变」。
 *
 *  - **长数值把尾巴顶出卡片（2026-09-27，§22.9 续）——\`body\` 没动，这正是判据**：五面验收
 *    时量出来的一处**真缺陷**：指标卡开了对照（\`.kpi-vs\` + \`.kpi-badge\`）而数值很长时，
 *    数值那一行把右边两枚顶出卡片，\`overflow:hidden\` 直接吃掉——症状是「屏幕上既没有『较上月』
 *    也没有徽标，长图上却有」，因为另外四面都只从**数值那一枚**里扣（长图的 \`shrink\`、PPTX 的
 *    \`fitText\` 是同一个口径），只有正文 HTML 这一面按整行排。修法是**有尾巴时数值自己包一层**
 *    \`.kpi-num\`、\`.kpi-value.has-tail\` 改成 flex 行（只有数字那一枚 \`min-width:0\` 可缩）⇒
 *    \`print\` 115,909 → **117,454**（+1,545：那段 \`.has-tail\` 规则加注释）。
 *    **\`body\` 1,479 逐字节没动**——基线那份 \`k1\` 没有对照，走的还是老路径。这一条比数字值钱：
 *    它证明「没有尾巴时一个字节都不多写」不是嘴上说的，是**跑出来比出来的**；
 *    \`pptx\` 与 \`height\` 也照旧逐位/逐值不变。
 *  - **指标卡「占比」那一行（2026-09-27，§22.9 G4）**：\`baseCss\` 新增 \`.kpi-share\` 一条规则，
 *    并把它加进 \`.pick-fade\` 那串「选中时淡下去」的选择器里 ⇒ \`print\` 117,454 → **118,104**
 *    （+650）。**\`body\` / \`pptx\` / \`height\` 三面逐位/逐值不变**——而这一轮的「不变」比前几轮
 *    更值得记：这一轮还往**内嵌 cube 的那段 runtime** 里加了 \`share: share\` 与一次
 *    \`cubeTotalsFor\` 调用（只在有 cube 时才进产物），基线这份 fixture 没有 cube，
 *    所以那两个字节**本来就不该出现**。老定义的口径照旧是**跑出来比**：\`kpiStyle.share\`
 *    没开时那一行整段不画，而「开着但没有分母（这张卡没有分组维度）」与「压根没开」两处的
 *    输出在 \`report-cell.spec\` 里对拍过，**逐字节相同**。
 *  - **指标筛选器（2026-09-27，§22.5）**：这一轮给 \`baseCss\` 添了那条数字框的一整段
 *    （\`.fbar-ctl.fbar-num\` / \`.fbar-op\` / \`.fbar-num-in\` 与收掉原生转盘按钮的那两条，
 *    外加一段中文注释）⇒ \`print\` 118,104 → **119,969**（+1,865）。
 *    量得出来：那一段在**产物里**是 **1,862 字节**（把它从打出来的 HTML 里抠出来按 UTF-8 数），
 *    差的 3 是它前后那几处换行——那一段几乎全是中文注释（一个字 3 字节），又一次「注释也算字节」。
 *    **同一轮还往 runtime 里加了 §22.5 的三件**（\`var MFILTERS = {};\`、\`measureHavingOf\` 与
 *    \`withMeasureFilters\` 两个整段内联的函数——这两个光函数体就 568 + 590 = 1,158 字节，
 *    连 \`var 名字 = …\` 那层包装 1,207；外加 \`paintCard\` 里那句改成
 *    \`reduceComponent(withMeasureFilters(cube.header, comp.id, MFILTERS[sid], sel), …)\`）
 *    ——**可 \`print\` 里一个字节都没因它们而动**：\`printHtml\` 出的是
 *    \`themeVarsCss + baseCss + printCss + 正文\`，**它不含 runtime**（runtime 只在快照那一份
 *    \`sealHtml\` 里）。这一轮 \`print\` 长的 1,865 **全部来自那段 CSS**。
 *    它与上一轮 §21.32 那条「改了 report-export.ts ≠ 基线要重取」正好是同一句判据的两个方向：
 *    **看字节长在哪儿，不是看改了哪个文件**——那一轮删了一整段 JS 而 \`print\` 纹丝不动（默认
 *    那一份本来就不含它），这一轮添了一整段 JS 而 \`print\` 照样纹丝不动（它本来就不含 runtime）。
 *    **\`body\` / \`pptx\` / \`height\` 三面逐位/逐值不变**，也正是判据：基线这份 fixture 里
 *    一条筛选器都没有（\`filters\` 空、也没有筛选器格子），所以新那一段 \`componentHtml\` 的
 *    \`control === 'number'\` 分支**本来就不该出东西**——它要是动了，那是「没有筛选器也画了个框」。
 *  - **窄屏单列堆叠（2026-09-27，§22.8，与 §22.5 同一次提交）**：\`.page > .grid\` 与
 *    \`.pnl-i > .grid\` 两张栅格加窄屏那一段、每格那三条 \`!important\`、名次改用
 *    \`order: var(--sp-o, 0)\` ⇒ \`print\` 119,969 → **121,527**（+1,558，重写后的窄屏注释
 *    加两条新规则——注释也算字节）。\`body\` / \`pptx\` / \`height\` 三面一个字没动。
 *  - **对比卡版面五档（2026-09-27，§22.10 第 2 批 S1–S3 + S5）**：\`baseCss\` 新增
 *    \`.cmp\` / \`.cmp th\` / \`.cmp td\` / \`.cmp.zebra\`（两条：隔行底 + 悬停）/
 *    \`.cmp.tinted th\` / \`.cmp.nohead thead\` / \`.cmp-title\` 共九条规则与三段注释 ⇒
 *    \`print\` 121,527 → **123,451**（**+1,924**）。
 *    这一笔的账好算：baseCss 之外只动了两处，而**两处都不该进这一面**——\`report-compare.ts\`
 *    那几张表与 \`report-cell.compareHtml\` 的标记（基线这份 fixture 里**一张对比卡都没有**），
 *    所以正文那一面（\`body\`）逐字节没动；\`pptx\` 与 \`height\` 照旧逐位/逐值不变。
 *    换句话说这 +1,924 **就是那九条规则加注释本身**，与 §22.5 那条同一个形状。
 *    （那几档的取值也确实是「不写就什么都不变」：缺省档一个变量都不发，
 *    \`var()\` 的兜底值就是今天那两个数——判据在 \`report-cell.spec\` 的「逐字节相同」那一组。）
 *
 *  - **报表 PPTX 出口退役（2026-09-29，第 5 期 A 块）**：用户「报表中移除导出 pptx 功能，
 *    只在 pptw 中放这个功能，彻底解决冲突问题」⇒ \`lib/report-pptx.ts\` 删掉，基线里 \`pptx\`
 *    那一项（sha \`37b8ea3d…\`、2,169 字节）跟着摘。**这一笔的判据是「另外三面一个字节都不该动」**
 *    ——\`body\` / \`print\` / \`height\` 三项的 sha 与字节数/页高**一字未改**，实测跑出来就是全绿。
 *    它值得记一笔：退役一刀删掉的是**一整面**，可那一面**不在**这三个读数里；谁要是顺手动了
 *  - **Pico 那批覆盖改挂 \`:root[data-report-theme]\`（2026-10-14，§21.40）**：用户「亮主题没有
 *    跟随变化，深色主题有变化」。根因是**特异性**：Pico 自己的浅色变量长在
 *    \`:root:not([data-theme=dark]), [data-theme=light]\` 上——\`:root\` 加一个 \`:not(…)\` ＝ **(0,2,0)**，
 *    而我们把那二十来条 \`--pico-*\` 覆盖挂在光秃秃的 \`:root\`（(0,1,0)）⇒ **亮主题下一条都没生效**，
 *    页签与「分页 / 瀑布」那两颗实心丸一直是最初那支 Pico 蓝 \`#0172ad\`；深色那条
 *    \`[data-theme=dark]\` 也是 (0,1,0) 却排在产物更前面 ⇒ 同分看先后，我们反倒赢。
 *    修法＝把那批覆盖挪到 \`:root[data-report-theme]\`（同样 (0,2,0)、且排在 Pico 那句之后），
 *    \`color-scheme\` 留在原来的 \`:root\` 里**不搬**（搬了会把深色主题压成浅色）⇒
 *    \`print\` 124,388 → **125,727**（+1,339：那段换掉的注释 ＋ 一行新选择器）。
 *    **\`body\` 1,479 与 \`height\` 763 逐位/逐值不变**——这一轮碰的就是 CSS，正文那一面本来就不含它。
 *    （同一天还量过一遍 A/B：同一份产物只挪这一段 ⇒ 全篇只有那两颗实心丸换了颜色，
 *    深色主题那份逐项零差异。）
 * *    另外三面，红的会是那三条而不是这一条。
 *
 *  只存 sha256 与字节数（正文与打印页那两份 HTML 各有几 KB，整段贴进来只会淹没 diff）。
 *  失败时那两句断言的另一半——\`data-cell\` 不带后缀——才是读得懂的那一条。
 */
export const NOSLOT_GOLDEN = {
  sha: {
    body: '${sha256(out.body)}',
    print: '${sha256(out.print)}',
  },
  bytes: {
    body: ${Buffer.byteLength(out.body, 'utf8')},
    print: ${Buffer.byteLength(out.print, 'utf8')},
  },
  height: ${out.height},
} as const
`
    writeFileSync(GOLDEN_PATH, text)
  })
})

/** P3「视图进容器」的**生成期那一半**（`docs/REPORT-DRILL-VIEWS-PLAN.md` §6.1）。

 *  这一组钉的是「壳是怎么烘出来的」——**运行时**那一半（点开容器、第二拍填内容、容器里再钻）
 *  在客户端单测里没有基建（没有 DOM、没有 ECharts 实例），归产物级脚本
 *  `F:\tmp\drill-box-view-verify.mjs`。
 *
 *  壳的判据只有一条是硬的：**容器里那几格必须与视图页的组件逐位对上、且都带 `BOX_SLOT`**。
 *  对不上就是「容器里缺一块 / 多一块 / 那块永远不亮」——三种都只在产物里才看得出来。 */
describe('视图壳（P3：容器里那份与画布同源，只是带后缀）', () => {
  const VIEW_TEXT = '视图里才有的那句话'
  const PNG = 'data:image/png;base64,AAAA'
  /** 一页正文（一张带阶梯的表 + 一张图，第 0 步开抽屉、抽屉里展 `p_view`）+ 一页视图（四类卡片各一）。
   *  正文里那张图是**对照组**：没有 `slot` 的那条路上，「有行 → 容器 / 无行 → 占位文案」由它现演。 */
  function withView(): ReportDoc {
    const doc = report([
      {
        id: 'c_1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} },
        drill: { steps: [{ from: '区域', to: '城市', how: '抽屉', view: 'p_view' }] },
      },
      { id: 'c_2', type: 'chart', layout: { x: 0, y: 4, w: 12, h: 6 }, data: { query: {} }, chart: { type: 'bar' } },
    ])
    return {
      ...doc,
      pages: [
        ...doc.pages,
        {
          id: 'p_view',
          title: '城市明细',
          drillView: true,
          components: [
            { id: 'v_k', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } },
            { id: 'v_x', type: 'text', layout: { x: 3, y: 0, w: 9, h: 2 }, text: VIEW_TEXT },
            { id: 'v_t', type: 'table', layout: { x: 0, y: 2, w: 12, h: 4 }, data: { query: {} } },
            { id: 'v_c', type: 'chart', layout: { x: 0, y: 6, w: 12, h: 6 }, data: { query: {} }, chart: { type: 'bar' } },
          ],
        },
      ],
    }
  }
  const shellOf = (html: string, id = 'p_view'): string => {
    const m = html.match(new RegExp(`<template data-view-shell="${id}">([\\s\\S]*?)</template>`))
    return m ? m[1] : ''
  }
  /** 本组里那两条要读**内联段源码**的用例必须把筛选栏烘出来：`DRILL_HOWS` / `BOX_STEPS` / `DSLOT`
   *  整段挂在 `filterRt` 上（`snapshotHtml` 里 `filter` 又要 `cubes` + `filters` 两样都齐）。
   *  只要开得了这一段，词本身是什么无所谓——照本文件其它几组的老规矩各写一份。 */
  const LABELS = {
    title: '筛选', all: '全部', blank: '（空）', dateStart: '开始日期', dateEnd: '结束日期', today: '今天',
    clear: '清空', selected: '已选 {n} 项', locale: 'zh-CN', weekStart: 1,
    noMatch: '无匹配数据', totals: '合计', subtotal: '{name} 小计',
    compare: { cur: '本期', base: '对照', diff: '差额', pct: '差额率', rate: '达成率', share: '占比' },
    search: '搜索…',
    searchNone: '没有匹配的行',
    frozen: '此源不随筛选变化',
    frozenParams: '此卡不随筛选变化',
    frozenParamsNote: '作者把这张卡设成了不跟随筛选条件',
    detail: '明细（导出时冻结）',
    detailNote: '明细表的原始行是导出时取的，不随筛选栏变化', disabled: '此浏览器不支持筛选',
    drill: { back: '上一层', clear: '清除', home: '首页', noData: '未包含下钻数据', slow: '下钻较慢', close: '关闭' },
  }
  const withRt = (doc: ReportDoc) =>
    snapshotHtml(doc, { c_1: RESULT }, RUNTIME, {
      cubes: [{ sourceId: '数据', data: CUBE_SAMPLE.data, header: CUBE_SAMPLE.header as unknown as CubeHeader }],
      filters: LABELS,
    })

  it('壳里那几格 = 视图页的组件，**逐位且都带 @box 后缀**', () => {
    const shell = shellOf(reportBodyHtml(withView(), VALUES))
    expect(shell, '正文里没有 p_view 的壳').not.toBe('')
    expect(shell.match(/data-cell="([^"]*)"/g)).toEqual([
      'data-cell="v_k@box"',
      'data-cell="v_x@box"',
      'data-cell="v_t@box"',
      'data-cell="v_c@box"',
    ])
  })

  it('图那一格：壳里没有数据也照样造容器（缺省那条路没有行就画占位文案，两回事）', () => {
    // 壳：`withView()` 的 values 故意给空——这时候正文里那张图会退成一句占位文案，而**壳里那张
    // 必须是容器**：运行时的第二拍算出来的 option 得有地方落，找不到 `[data-chart]` 就整张不画。
    const empty = reportBodyHtml(withView(), {})
    const shell = shellOf(empty)
    expect(shell.match(/data-chart="([^"]*)"/g)).toEqual(['data-chart="v_c@box"'])
    // 后缀是壳专用的：正文里那张不带它，两者互不误认（同步那一下就是按后缀查 DOM 的）
    expect(empty).not.toContain('data-chart="v_c"')
    // **同一次渲染里两相对照**（正文里那张 c_2，同一份定义）：有行 → 容器，无行 → 占位文案
    expect(reportBodyHtml(withView(), { c_2: RESULT })).toContain('data-chart="c_2"')
    expect(empty).not.toContain('data-chart="c_2"')
    expect(empty).toContain('<div class="muted">')
  })

  it('壳不带 Alpine 属性、也不带页锚点（容器在 Alpine 作用域之外，`x-cloak` 会把它永久藏住）', () => {
    const shell = shellOf(reportBodyHtml(withView(), VALUES))
    expect(shell).not.toContain('x-cloak')
    expect(shell).not.toContain('x-show')
    expect(shell).not.toContain('id="page-p_view"')
    // 页名那句也不出：容器头在说（§6.4），壳里再来一遍是重复
    expect(shell).not.toContain('ptitle')
  })

  it('静态面里没有壳（打印页那条路 `interactive: false`）', () => {
    // 2026-09-29 第 5 期 A 块：这个用例原先叫「静态三面里没有壳」，第三面是 PPTX——
    // 它随报表 PPTX 出口退役（`docs/DECK-PPTX-PLAN.md` §3 A 块），断言跟着删。
    expect(printHtml(withView(), VALUES, { v_c: PNG })).not.toContain('data-view-shell')
  })

  it('`view` 烘进 `BOX_STEPS`，两个都在时 `view` 与 `members` 并存（读侧 `view` 赢）', () => {
    // 断言**定向到 `BOX_STEPS` 那一段**：整份产物里还有 `window.__REPORT_SNAPSHOT__` 那份定义
    // （`view` 本来就在里面），拿整份串去 `toContain('"view"')` 正反两边都会误判。
    const html = withRt(withView())
    expect(html).toContain('var BOX_STEPS = {"c_1":{"0":{"view":"p_view"}}};')
    // 老定义（没配 view）烘出来的 `BOX_STEPS` 不带这个键——观感上就是「一个字没多」
    const plain = withRt(
      report([{
        id: 'c_1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 },
        drill: { steps: [{ from: '区域', to: '城市', how: '抽屉' }] },
      }]),
    )
    expect(plain).toContain('var BOX_STEPS = {"c_1":{"0":{}}};')
    expect(plain).not.toContain('"view"')
  })

  it('内联段那个 `DSLOT` 与生成期的 `BOX_SLOT` 同值（两处各写一个字面量迟早分叉）', () => {
    const html = withRt(withView())
    // 这一行是**插值**出来的（源码里就不是字面量）：改 `BOX_SLOT` 而漏了内联段，这里当场红
    expect(html).toContain(`var DSLOT = '${BOX_SLOT}';`)
  })
})

/** **W 轮 窗口级容器**（`docs/REPORT-CAPABILITY-GAPS-PLAN.md` §3）：这里跟退役的「组框」是**两回事**，
 *  断言的重心也换了地方——组框那次框的几何是**成员包围盒算出来的**、还靠负外边距往外撑；
 *  窗口的矩形是**作者自己的 `layout`**（卡片只是碰巧落在里面），内边距是**往里收**的 `pad`。
 *  所以这一面要钉的是：矩形照抄、没有负边距、框排在格子前面、以及**框现在占高度**（组框不占）。 */
describe('窗口容器（HTML 面）', () => {
  const CARDS: ReportDoc['pages'][number]['components'] = [
    { id: 'k1', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } },
    { id: 'x1', type: 'text', layout: { x: 3, y: 0, w: 9, h: 2 }, text: '华东领先' },
    { id: 't1', type: 'table', layout: { x: 0, y: 2, w: 12, h: 4 }, data: { query: {} } },
  ]
  /** 往第一页里再塞几个窗口。窗口是**普通组件**（第 7 种），就落在 `components` 里，不是文档级的另一张表。 */
  const withPanels = (...panels: ReportComponent[]): ReportDoc => {
    const doc = report(CARDS)
    return { ...doc, pages: doc.pages.map((p) => (p.id === 'p1' ? { ...p, components: [...CARDS, ...panels] } : p)) }
  }
  const panel = (id: string, layout: ReportComponent['layout'], p?: ReportComponent['panel']): ReportComponent =>
    ({ id, type: 'panel', layout, ...(p ? { panel: p } : {}) }) as ReportComponent
  /** 框那一块在正文里的位置：**必须早于第一个格子**（固定两趟：先框后卡，不引入 z 字段）。 */
  const frameAt = (html: string): number => html.indexOf('<div class="pnl')
  const firstCellAt = (html: string): number => html.indexOf('<div class="cell')

  it('没有窗口的报表：`.grid` 里一块框都不多', () => {
    const html = reportBodyHtml(report(CARDS), VALUES, {})
    expect(html).not.toContain('class="pnl')
    // 顺带钉住「缺省形参没改变输出」：`<div class="grid">` 后面紧跟第一个格子
    expect(html).toContain('<div class="grid"><div class="cell')
  })

  it('框的几何 = 作者给的矩形；**没有负外边距**（这一条就是与退役组框的分水岭）', () => {
    const html = reportBodyHtml(withPanels(panel('p1', { x: 1, y: 0, w: 6, h: 4 }, { title: '概览' })), VALUES, {})
    // 列/行号与 `componentHtml` 同一条式子（栅格线从 1 数起）。尾巴那截 `--sp-o` 是 §22.8 那条窄屏
    // 阅读序：**框固定排在卡片前面落笔**（z 序要它在下），而这份 fixture 里它在 `(y,x)` 序上排第一、
    // 后面的卡片各自往后挪一位——正是「DOM 序 ≠ 阅读序」那件事最小的一份。
    expect(html).toContain('<div class="pnl" style="grid-column:2/span 6;grid-row:1/span 4;--sp-o:1">')
    expect(html).not.toContain('margin:-')
    // 标题左边距 = 这个窗口的 `pad`（缺省 12；2026-09-26 起，从前是「按层数让」的 8）
    expect(html).toContain('<span class="pnl-t" style="margin-left:12px">概览</span>')
    // 标题栏与内容区各占一块：标题栏高按 `headerBandPx(rows)` 算 = **整行**（`rows × 60`），
    // 一行就是 60——分隔线画在它的下沿、内容区正好从那儿起（于是子卡距分隔线 = pad，四边齐）
    expect(html).toContain('<div class="pnl-h" style="height:60px">')
    expect(html).toContain('<div class="pnl-i" style="padding:12px"></div>')
  })

  it('窄屏阅读序（§22.8）：名次按 `(y,x)` 算，**框也得排进去**（它不只落在卡片前面）', () => {
    // 两趟落笔是固定的（框先落笔 ⇒ 框画在卡片下面，不引入 `z-index`），于是 **DOM 序不是阅读序**：
    // 这份 fixture 的 DOM 序是 `pnl, k1, x1, t1`，`(y,x)` 序是 `k1(0,0) → pnl(0,1) → x1(0,3) → t1(2,0)`。
    // 窄屏单列之后 **DOM 序就是竖着读的次序**，所以名次必须生成期算好（`narrowOrderOf`）——
    // 不算这一步，框会跑到所有卡片下面去，而屏幕上只有「顺序不对」这一种症状。
    const html = reportBodyHtml(withPanels(panel('p1', { x: 1, y: 0, w: 6, h: 4 })), VALUES, {})
    // 按**文档序**把名次挑出来：框在前、三张卡按 `components` 的声明序跟上
    expect([...html.matchAll(/--sp-o:(\d+)/g)].map((m) => Number(m[1]))).toEqual([1, 0, 2, 3])
  })

  it('窄屏阅读序：**DOM 序已经读得对时一个字节都不多写**（多数产物因此逐字节不变）', () => {
    // 这一条是上面那条的反面，也是这条实现敢碰「判据 3′ 基线」的底气：名次只在**真读错**的那种
    // 版面上才落进产物（有框、或作者把卡摆回上面又加在后面）。CARDS 是按阅读序声明的，
    // 于是它一个 `--sp-o` 都不带——`order: var(--sp-o, 0)` 对缺席的格子取 0，照 DOM 序流。
    expect(reportBodyHtml(report(CARDS), VALUES, {})).not.toContain('--sp-o')
  })

  it('标题栏行数：跨两行就是 108，而且框的矩形没被标题栏改动', () => {
    const html = reportBodyHtml(withPanels(panel('p1', { x: 0, y: 0, w: 12, h: 4 }, { headerRows: 2 })), VALUES, {})
    expect(html).toContain('grid-column:1/span 12;grid-row:1/span 4')
    expect(html).toContain('<div class="pnl-h" style="height:120px">')
  })

  it('框排在格子**前面**：两者都不定位，按文档序落笔，框就在卡片下面', () => {
    const html = reportBodyHtml(withPanels(panel('p1', { x: 0, y: 0, w: 12, h: 2 })), VALUES, {})
    expect(frameAt(html)).toBeGreaterThanOrEqual(0)
    expect(frameAt(html)).toBeLessThan(firstCellAt(html))
  })

  it('框套框：外框先落笔（两枚标题的左边距各取自己那个窗口的 `pad`）', () => {
    const html = reportBodyHtml(
      withPanels(
        panel('p_out', { x: 0, y: 0, w: 12, h: 8 }, { title: '外' }),
        panel('p_in', { x: 0, y: 1, w: 6, h: 4 }, { title: '内' }),
      ),
      VALUES,
      {},
    )
    // 两枚标题的左边距**各取自己那个窗口的 `pad`**（都在自己的框里量，所以都是 12）：
    // 内层窗口本来就在外框的内容区里，两枚标题天然错开——「按层数让」那条 2026-09-26 退役了
    expect(html).toContain('<span class="pnl-t" style="margin-left:12px">外</span>')
    expect(html).toContain('<span class="pnl-t" style="margin-left:12px">内</span>')
    // 外框先落笔：外框那层底是不透明的，反过来落笔会把内框连边线一起盖掉
    expect(html.indexOf('>外<')).toBeLessThan(html.indexOf('>内<'))
    expect(frameAt(html)).toBeLessThan(html.indexOf('grid-column:1/span 6'))
  })

  it('边框 / 内边距两个开关从 `panel` 上读（**底色那一支 2026-09-26 退役**）', () => {
    // 用户：「窗口彻底不要底色」——框上再没有 `background`，`.nofill` 类也删了。
    const off = reportBodyHtml(
      withPanels(panel('p1', { x: 0, y: 0, w: 3, h: 2 }, { fill: false, border: false, pad: 20 })),
      VALUES,
      {},
    )
    expect(off).toContain('<div class="pnl noborder" style="grid-column:1/span 3;grid-row:1/span 2">')
    expect(off).not.toContain('nofill')
    expect(off).not.toContain('background: var(--head-bg)')
    expect(off).toContain('padding:20px')
    // 没标题就不出那一枚（框上不留一条空白的占位）
    expect(off).not.toContain('pnl-t')
    // pad 坏值在**读侧**收口（`report-panels.panelPadOf`）：超上限钳到 24，不信任文档
    const bad = reportBodyHtml(withPanels(panel('p1', { x: 0, y: 0, w: 3, h: 2 }, { pad: 999 })), VALUES, {})
    expect(bad).toContain('padding:24px')
  })

  it('只关一样：`border: false` 只剩底，反过来只剩框', () => {
    const noBorder = reportBodyHtml(withPanels(panel('p1', { x: 0, y: 0, w: 3, h: 2 }, { border: false })), VALUES, {})
    expect(noBorder).toContain('class="pnl noborder"')
    expect(noBorder).not.toContain('nofill')
  })

  it('窗口画在它自己那一页上（组要拿成员推页，窗口自己有页——这是它当组件的便宜）', () => {
    const doc = report(CARDS)
    doc.pages.push({
      id: 'p2',
      title: '第二页',
      components: [
        { id: 'k2', type: 'kpi', layout: { x: 0, y: 1, w: 3, h: 2 }, data: { query: {} } },
        panel('p2_box', { x: 0, y: 0, w: 12, h: 3 }, { title: '只该出现一次' }),
      ],
    })
    const body = reportBodyHtml(doc, VALUES, {})
    expect(body.split('只该出现一次').length - 1).toBe(1)
    // 而且画在**第二页那一节**里（页一那一段里没有它）
    const p1 = body.slice(0, body.indexOf('id="page-p2"'))
    expect(p1).not.toContain('只该出现一次')
  })

  it('框**占**高度：长图那一面的页高跟着窗口长（这正是与退役组框正相反的一条）', () => {
    const plain = reportImageHeight(report(CARDS), {})
    const boxed = reportImageHeight(withPanels(panel('p1', { x: 0, y: 6, w: 12, h: 10 })), {})
    expect(boxed).toBeGreaterThan(plain)
  })

  it('视图壳里也带框（静态装饰：不重算、不重画，落在壳里就不用运行时再补一遍）', () => {
    const doc = report(CARDS)
    doc.pages.push({
      id: 'p_view',
      title: '视图',
      drillView: true,
      components: [
        { id: 'v_k', type: 'kpi', layout: { x: 0, y: 1, w: 3, h: 2 }, data: { query: {} } },
        { id: 'v_x', type: 'text', layout: { x: 3, y: 1, w: 9, h: 2 }, text: '视图里的话' },
        panel('v_p', { x: 0, y: 0, w: 12, h: 3 }, { title: '视图窗口' }),
      ],
    })
    const html = reportBodyHtml(doc, VALUES, {})
    const shell = html.match(/<template data-view-shell="p_view">([\s\S]*?)<\/template>/)
    expect(shell?.[1] ?? '').toContain('<div class="pnl"')
    expect(shell?.[1] ?? '').toContain('视图窗口')
  })

  /** **D3.5 · 递归**：声明的子卡进**父的内容区**那张 12 列栅格（`children`，D3.1 起）。
   *
   *  这一组钉的是**两个面画的是同一棵树**——画布那边是 `renderLevel`，这边是 `levelHtml`，
   *  两边读同一个 `renderLayerOf`。判据（`F:/tmp/d39`，不进仓库）量的是像素，这里钉的是标记：
   *  子卡的 `grid-column/grid-row` 是**相对父**的那份数、而不是页坐标。 */
  describe('声明的子卡进框里那张栅格（D3.5）', () => {
    const box = (id: string, layout: ReportComponent['layout'], extra: Partial<ReportComponent> = {}): ReportComponent =>
      ({ id, type: 'panel', layout, ...extra }) as ReportComponent

    it('子卡进内容区那张栅格：坐标照抄它自己那份，页那一层不再来一份', () => {
      const html = reportBodyHtml(withPanels(box('p1', { x: 0, y: 0, w: 12, h: 8 }, { children: ['k1'] })), VALUES, {})
      // 内容区里再放一张 12 列栅格（与页那一张同一个 `.grid`），子卡进那一张。
      // **内层那张带着自己的行刻度**（`grid-auto-rows`，2026-09-25）：框 8 行、一行标题栏
      // ⇒ 内容区 7 行 ⇒ 行距 60 − 24/7，行高再减一个 gap。**页那一张不带**（那条 CSS 给的就是
      // 页的值）——所以这里那半句要分开写，`<div class="grid"><div class="pnl` 那条断言管页级。
      expect(html).toContain(
        '<div class="pnl-i" style="padding:12px"><div class="grid" style="grid-auto-rows:44.57142857142857px">' +
          '<div class="cell" data-cell="k1" style="grid-column:1/span 3;grid-row:1/span 2">',
      )
      // **只画一次**：进了框就不在页栅格里再来一份（画两遍就是「子卡叠在自己身上」）
      expect(html.split('data-cell="k1"').length - 1).toBe(1)
      // 没被声明的两张留在页那一层
      expect(html).toContain('data-cell="x1"')
      expect(html).toContain('data-cell="t1"')
      // 页那一层的栅格直接是框（框先落笔），没有多包一层
      expect(html).toContain('<div class="grid"><div class="pnl"')
    })

    it('框套框：内框进外框的栅格，孙卡进内框的栅格（一层一层的 12 列）', () => {
      const html = reportBodyHtml(
        withPanels(
          box('p_out', { x: 0, y: 0, w: 12, h: 8 }, { children: ['p_in'] }),
          box('p_in', { x: 0, y: 1, w: 6, h: 4 }, { children: ['k1'] }),
        ),
        VALUES,
        {},
      )
      // 内框在外框的内容区里，且用的是**它自己**的相对坐标（y=1 → 第二行）。
      // **内层那张栅格带着自己的行刻度**（`grid-auto-rows`，2026-09-25）：外框 8 行、一行标题栏
      // ⇒ 内容区 7 行 ⇒ 行距 60 − 24/7 ≈ 56.571，行高 = 行距 − 12 ≈ 44.571。
      expect(html).toContain('style="padding:12px"><div class="grid" style="grid-auto-rows:44.57142857142857px"><div class="pnl" style="grid-column:1/span 6;grid-row:2/span 4">')
      // 孙卡在内框的内容区里
      expect(html).toContain('data-cell="k1" style="grid-column:1/span 3;grid-row:1/span 2"')
      // 三张栅格：页一张、外框内容区一张、内框内容区一张
      expect(html.split('class="grid"').length - 1).toBe(3)
      // 页那一层底下直接就是外框（框先落笔，中间不多包一层）
      expect(html).toContain('<div class="grid"><div class="pnl" style="grid-column:1/span 12;grid-row:1/span 8">')
    })

    it('**内边距关掉时标题栏那条下框线不画**（`pad === 0`，2026-09-26 用户）', () => {
      // 子卡上边这时正好贴着内容区上沿，线压在卡自己的边框上——两笔并成一笔还看得见错位。
      // 写成**内联覆盖**（不是加一条 CSS 类）：`baseCss` 无条件整段烘进产物，加类会动判据 3′
      // 那份基线；内联只在真有这种窗口的产物里出现。
      const noPad = reportBodyHtml(withPanels(box('p1', { x: 0, y: 0, w: 12, h: 8 }, { panel: { pad: 0 } })), VALUES, {})
      expect(noPad).toContain('style="height:60px;border-bottom:0"')
      const withPad = reportBodyHtml(withPanels(box('p1', { x: 0, y: 0, w: 12, h: 8 })), VALUES, {})
      expect(withPad).toContain('style="height:60px"')
      expect(withPad).not.toContain('border-bottom:0')
    })

    it('**老定义逐字节不变**：没有 `children` 的框，内容区还是空的那只 `.pnl-i`', () => {
      // 「读侧容错：老定义渲染一像素不变」——这是那条约束在产物这一面的样子。空栅格虽然量不出
      // 高度，多出来的仍是一个节点、一份 DOM 差；嵌套那一层标记只在该有时才写。
      const html = reportBodyHtml(withPanels(box('p1', { x: 0, y: 0, w: 12, h: 8 })), VALUES, {})
      expect(html).toContain('<div class="pnl-i" style="padding:12px"></div>')
      expect(html).not.toContain('class="grid"><div class="grid"')
      expect(html.split('class="grid"').length - 1).toBe(1)
    })

    it('`children` 写了个环：环上那几个退回页级（谁也不许消失，也不许画两遍）', () => {
      const html = reportBodyHtml(
        withPanels(
          box('p_a', { x: 0, y: 0, w: 12, h: 8 }, { children: ['p_b'] }),
          box('p_b', { x: 0, y: 1, w: 6, h: 4 }, { children: ['p_a'] }),
        ),
        VALUES,
        {},
      )
      // 两个框都画在页那一层（一张 `.grid`），谁也不进谁的框
      expect(html.split('class="grid"').length - 1).toBe(1)
      expect(html).toContain('grid-column:1/span 12;grid-row:1/span 8')
      expect(html).toContain('grid-column:1/span 6;grid-row:2/span 4')
    })

    it('那圈边框是 `outline` 不是 `border`（D3.4 在画布面量出来的那笔账）', () => {
      // §3.2 给的内容区是「外框宽 − 2 × pad」，而真 `border` 会再从四边各啃 1px、
      // **逐层累加**——内层栅格的列宽跟着缩，子卡就落不到式子算的位置上。全局那条
      // `* { box-sizing: border-box }` 挡不住它（内容盒仍是边框盒减 border 减 padding）。
      const html = snapshotHtml(report([]), VALUES, RUNTIME)
      // 形状是**实线**（2026-09-26 用户：「打开内边距，窗口四周要有实线边框」）
      // 颜色取**卡片那一档**（与标题栏下沿那条分隔线同一个 `--card-border`，2026-09-26 用户：
      // 「边框颜色要和标题栏底边框颜色和样式保持一样」）
      expect(html).toContain('outline: 1px solid var(--card-border); outline-offset: -1px;')
      expect(html).toContain('.pnl.noborder { outline-color: transparent; }')
      expect(html, '`.pnl` 那一块里不许再出现 border——它占布局').not.toMatch(/\.pnl \{[^}]*border:/)
    })
  })
})

describe('窄屏那一档（D4.1 → §22.8 乙）：单列堆叠，桌面一格不动', () => {
  const html = snapshotHtml(report([]), VALUES, RUNTIME)
  /** 断点那一块本身（从它的开头到 baseCss 尾上那条 `@media print` 之前）——几条反面断言要的是
   *  「这一块里有没有」，而不是「整篇有没有」：同样的字出现在别处是另一回事。 */
  const narrow = (() => {
    const rest = html.slice(html.indexOf('@media (max-width: 640px)'))
    return rest.slice(0, rest.indexOf('@media print'))
  })()
  /** 同一块、**去掉注释**：判据要的是**声明**，而这一档的注释正好在讲甲为什么被换掉
   *  （里面写着 `min-width` 那几个字），拿整块去比就是注释自己撞自己。 */
  const narrowCss = narrow.split('/*').map((p) => (p.includes('*/') ? p.slice(p.indexOf('*/') + 2) : p)).join('')

  it('断点在，且**两张栅格**都塌成一列', () => {
    // 这一档之前产物里**一个宽度断点都没有**（只有 @media print 与 prefers-reduced-motion）：
    // 360px 上每列 (360−24−11×12)/12 = 17px、w=6 的卡 162px——图被压成竖条、表格被省略号
    // 吃掉、一格 17px 手指点不中。断点没了这条就是「窄屏又回到压扁」。
    // **窗口内容区那张（`.pnl-i > .grid`）必须一起改**（§22.8）：它的列宽是「父的内容宽 ÷ 12」
    // 这条公式，页宽钉 708 时它从没被压过；页放开了、窗口整宽了，还让它保持 12 列就是每列
    // 15px——子卡被 `.pnl` 的 `overflow: hidden` 裁成一条缝（真机量过，见 `F:/tmp/d6-probe.mjs`）。
    expect(html).toContain('@media (max-width: 640px)')
    expect(narrowCss).toContain('.page > .grid, .pnl-i > .grid { grid-template-columns: minmax(0, 1fr); grid-auto-rows: auto !important; }')
  })

  it('每一格整宽、高矮交回内容、按名次流下去——三个 `!important` 一个都不能少', () => {
    // `grid-column` / `grid-row` 是**内联**写在卡片与窗口上的（`componentHtml` / `panelHtml`），
    // 样式表这几点压不住内联；窗口内容区那张的 `grid-auto-rows` 也是内联的。少了 `!important`
    // 症状是「CSS 明明写了、窄屏上一点没变」，而三处里少哪一处都得单独试才看得出来。
    expect(narrowCss).toContain('.page > .grid > *, .pnl-i > .grid > * {')
    expect(narrowCss).toContain('grid-column: 1 / -1 !important;')
    expect(narrowCss).toContain('grid-row: auto !important;')
    expect(narrowCss).toContain('height: auto !important;')
    expect(narrowCss).toContain('order: var(--sp-o, 0);')
  })

  it('名次走 `--sp-o` 这条自定义属性，**不直接写 `order`**（桌面因此一个像素不动）', () => {
    // `order` 在桌面那张 12 列栅格里也生效：栅格项带着确定行列时它不影响**落位**，但影响
    // **落笔次序**——两张卡真有重叠时谁压谁就变了。自定义属性本身零渲染效果，只有这一档里
    // 那句 `order: var(--sp-o, 0)` 读它。反面：断点那段里出现裸 `order: <数字>` 就是把它
    // 也写进了桌面（这一条挡的是「顺手直接写 order」那种改法）。
    expect(narrowCss).toMatch(/order: var\(--sp-o, 0\)/)
    expect(narrowCss).not.toMatch(/order: \d/)
  })

  it('甲那条下限**整份产物里一个字节都没剩下**（换成乙就是把它删掉，不是关掉）', () => {
    // 甲 = `.page > .grid { min-width: 708px }` + 外层横滑。2026-09-27 用户拍板换乙，依据是
    // 真机读数：360px 上 `scrollWidth` 720 / 视口 360 ⇒ **整页正好一半在屏外**。
    // 留着它（哪怕关在别的选择器里）就等于甲还在：乙根本不钉宽度，两者同时在场只会互相打架。
    // 判据取「整份产物里没有这个数」——`708` 不是手写进来的，是 `IMAGE_CONTENT_W * 0.6` 算出来的，
    // 所以这里也照着算一遍再用（谁动了版心，这条与真实的下限一起动）。
    const 甲的下限 = Math.ceil(IMAGE_CONTENT_W * 0.6)
    expect(甲的下限, '版心动了？那甲那个数也跟着动，别让这条悄悄换个值').toBe(708)
    expect(html).not.toContain(`min-width: ${甲的下限}px`)
  })

  it('`.grid` 那一条**无条件**规则里没有 min-width（下限只活在断点里）', () => {
    // 反面：把 min-width 写进无条件那一条，**桌面也会横滑**——而窄屏那几条验收一条都看不出来。
    expect(html).toContain('.grid { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); grid-auto-rows: 48px; gap: 12px; }')
    expect(html).not.toMatch(/\.grid \{ display: grid;[^}]*min-width/)
  })

  it('断点设在 640：手机（360–430）落进去，平板 768 不落', () => {
    expect(html).toContain('@media (max-width: 640px)')
    expect(430).toBeLessThanOrEqual(640)
    expect(768).toBeGreaterThan(640)
  })

  it('打印页吃同一份 baseCss，但它那份宽度落不进这一档', () => {
    // PDF 走的是**同一个 HTML 产物**（PrintToPdf），所以断点必然也在那份里；能不能落进去
    // 取决于出纸宽度：那一面按 `IMAGE_W` 出（`report-actions` 传给 `printReportPdf` 的就是它）。
    // 谁把断点抬过 `IMAGE_W`，PDF 就会去匹配窄屏那档——而定宽交付物根本没有「滑」这回事。
    expect(printHtml(report([]), {}, {})).toContain('@media (max-width: 640px)')
    expect(IMAGE_W).toBeGreaterThan(640)
  })
})

describe('窄屏那一档（D4.2）：量过列宽的表不缩，横滑', () => {
  const html = snapshotHtml(report([]), VALUES, RUNTIME)
  /** 断点那一块本身（从它的开头到 baseCss 尾上那条 @media print 之前）——几条反面断言要的是
   *  「这一块里有没有」，而不是「整篇有没有」：同样的字出现在别处是另一回事。 */
  const narrow = (() => {
    const rest = html.slice(html.indexOf('@media (max-width: 640px)'))
    return rest.slice(0, rest.indexOf('@media print'))
  })()

  /** 同一块、**去掉注释**：下面那几条「断点里没有 X」要的是**声明**里没有 X。 */
  /** （上面那段注释正好在讲「为什么不用 table-layout: auto」，拿整块去比会自己撞自己。） */
  const narrowCss = narrow.split('/*').map((p) => (p.includes('*/') ? p.slice(p.indexOf('*/') + 2) : p)).join('')

  it('`CARD_CHROME_PX` 与 `.cell` 两侧消耗掉的宽度同值（生成期钳列宽要用的那个数）', () => {
    // 生成期按 `cellWidth(w) − CARD_CHROME_PX` 算「这张卡能用多宽」（`report-cell.fitWidths`），
    // 而 `.cell` 的左右内边距与边框就写在这个文件的 `baseCss` 里——**两处改一处**的症状是
    // 「钳完之后还差二十几个像素」，肉眼看不出来，所以在这儿钉成一条。
    const rule = /\.cell \{([^}]*)\}/.exec(html)?.[1] ?? ''
    const pad = /padding: \d+px (\d+)px/.exec(rule)
    const bw = /border: (\d+)px/.exec(rule)
    expect(pad, '.cell 那行的左右内边距没取到（CSS 格式变了？）').not.toBeNull()
    expect(bw, '.cell 那行的边框没取到（CSS 格式变了？）').not.toBeNull()
    expect(Number(pad![1]) * 2 + Number(bw![1]) * 2).toBe(CARD_CHROME_PX)
  })

  it('`.tfixed` 有一条 min-width 下限：量过列宽的表按自己的宽度排、让外层横滑', () => {
    // 不动的话：`table-layout: fixed` 下表宽 = max(容器的 100%, 作者量过的那些列之和)，
    // 多出来的宽度按列摊给**没量过**的那些——量过的之和一顶满，剩下那些的份额就是 0（窄屏：
    // 实测 16 列量了 8 列、708px 卡片下后 8 列各 0px）或只剩一条（桌面：实测 16 列只量了一列
    // 84px、1576px 窗口下另外 15 列各 94px、每格都带省略号）。
    // **2026-09-26 从断点里搬到了无条件那一条**：用户报的正是桌面那一档（「怎么不出现横向
    // 滚动条了，而且列内容挤了」）。D4.2 当初把它关在断点里，理由是「写进无条件那一条，桌面
    // 也会多出一条横向滚动条（实测 1440 下表宽 1390 → 1568）」——那条实测没错，但**判断反了**：
    // 多出来的那条滚动条正是「列没被挤扁」的代价，用户要的就是它。见三态方案 §12 第 130 条。
    expect(html).toContain('.tfixed { table-layout: fixed; min-width: max-content; }')
  })

  it('这条下限**不在断点里**：对所有宽度都成立，别再往里加第二份', () => {
    expect(narrowCss).not.toContain('min-width: max-content')
    expect(narrowCss).not.toContain('.tfixed')
  })

  it('下限归下限，**布局策略没动**：仍是固定布局 + 省略号（量过的列宽必须是量过的那个数）', () => {
    // 方案 D4.2 原写的形态是「窄屏下不挂 `tfixed`」（= 把布局按回 auto），**实测是错的**：
    // auto 布局里列的宽只是「建议」，作者量的 120/120/160/88/180/88/110/110 会变成
    // 99.78/140.97/163/87.06/87.06/74.06/81.7/67.69——丢的正是版面，与「保版面 + 横滑」相反。
    // 顺带一条容易踩的：`table-layout: fixed` **只在表宽不是 auto 时才生效**（CSS 2.1 §17.5.2），
    // 把宽交回去得到的列宽与 auto 布局一模一样，类名看着还是 fixed、其实已经不是了。
    // 加下限只改**表有多宽**，不改「列宽由谁说了算」——这两件事分开钉。
    expect(html).toContain('.tfixed { table-layout: fixed; min-width: max-content; }')
    expect(html).toContain('.tfixed td, .tfixed th { overflow: hidden; text-overflow: ellipsis; }')
    expect(html).not.toMatch(/\.tfixed \{[^}]*table-layout: auto/)
  })

  it('这条规则上的类名，就是 `report-cell` 量过列宽时挂的那个', () => {
    // CSS 在 report-export、类在 report-cell——改一边不改另一边的症状是**静默失效**：
    // 没有报错，只是量过列宽的表照旧被挤扁。所以把两边钉在一起。
    expect(cellRaw).toContain("hasW ? 'tfixed'")
    expect(html).toContain('.tfixed {')
  })
})

describe('窄屏那一档（D4.4）：筛选栏的标签让位，控件不让', () => {
  const html = snapshotHtml(report([]), VALUES, RUNTIME)
  const narrow = (() => {
    const rest = html.slice(html.indexOf('@media (max-width: 640px)'))
    return rest.slice(0, rest.indexOf('@media print'))
  })()

  it('断点里让标签可缩：`.fbar-item` 放得下、标签自己走省略号', () => {
    // 症状（实测四个宽度 × 两条载体，量尺 F:/tmp/d4-fbar.mjs）：标签一长（作者写
    // 「客户地区（大区/省区/城市三级）」这种），`.fbar-item` 是 `inline-flex`、里面那句标签是
    // `white-space: nowrap`，于是这一项的最小宽度 = 标签整句 + 6 + 控件的 160——**比栏的内容盒
    // 还宽**，`flex-wrap` 对它无能为力（换行是把**整项**挪到下一行，项本身比栏宽时挪到哪一行
    // 都放不下）。实测（360、栏内容盒 310px）：两项各 343.36px，双双向右溢出 33.36px、
    // 越过栏自己的边框画在页面上，而 360 的视口装不下 ⇒ D4.4 那条「每一枚控件都在视口内」
    // 当场不成立。430 起就不复现了（栏内容盒 406px），所以这是窄屏独有的。
    expect(narrow).toContain('.fbar-item { min-width: 0; max-width: 100%; }')
    expect(narrow).toContain('.fbar-item > span { overflow: hidden; text-overflow: ellipsis; }')
  })

  it('`overflow: hidden` 那一句不是装饰：flex 项的自动最小尺寸只在 overflow 不是 visible 时才让缩', () => {
    // 只给 `.fbar-item { min-width: 0 }` 是不够的——标签自己也是 flex 项，它的 `min-width: auto`
    // 取的是**内容宽度**（nowrap 的整句）。CSS Flexbox 只在 `overflow` 不是 `visible` 时才把这条
    // 自动最小尺寸放成 0。少了 `overflow: hidden`，标签缩不下去、`text-overflow` 也就没东西可省略
    // ——症状是「看着改了，窄屏还是溢出」。实测（360）：标签 177.36 → 159.83、`scrollWidth` 仍是
    // 177 且多出省略号，而 1440 上它还是 177.36、`overflow: visible`——断点没漏出去。
    expect(narrow).toContain('.fbar-item > span { overflow: hidden; text-overflow: ellipsis; }')
    expect(narrow).not.toMatch(/\.fbar-item > span \{[^}]*overflow: visible/)
  })

  it('只改标签、**不改控件宽**：那几个数是照设计器里那颗 antd 控件量的', () => {
    // 下拉 160~280 / 日期 150 / 范围 240——改了就破「所见即所得」（设计器里那颗就是 antd，
    // 预览跑的是这份产物，两处对不上等于所见即所得是假的）。与 D4.2 那条「量过的列宽必须还是
    // 量过的那个数」同一条理由。实测佐证（360）：省略号落在**标签**上（177 → 159.83），
    // 控件盒仍是 160（`boxMinW: 160px`），控件里那个**值**没有被截。
    expect(html).toContain('.fbar-ctl.fbar-sel > .fbar-box { min-width: 160px; max-width: 280px; }')
    expect(html).toContain('.fbar-ctl.fbar-date > button.fbar-box { border-radius: 8px; width: 150px; }')
    expect(html).toContain('.fbar-ctl.fbar-range > .fbar-box { border-radius: 8px; width: 240px; }')
    expect(narrow).not.toContain('.fbar-box')
  })

  it('折行本来就是无条件那一条给的：方案 §2 ④ 把它当成要修的病，实测它一直在', () => {
    // 原稿写「两个控件就 320px+，360px 上必换行/溢出」——「必换行」是**设计如此**：`.fbar`
    // 一直是 `flex-wrap: wrap`，四字标签下四个宽度 × 两条载体**一次溢出、一次重叠都没有**
    // （360 / 430 上栏自己折成两行）。所以这一卡要修的不是「没折行」；把 `flex-wrap` 删了
    // 才会真的溢出。这条同时挡住「为了让标签换行而把 wrap 关掉」那种改法。
    expect(html).toContain('.fbar { display: flex; flex-wrap: wrap;')
    expect(narrow).not.toMatch(/\.fbar \{[^}]*flex-wrap/)
  })
})

describe('手指那一档（D4.3）：图上整列可点，表那一头本来就可点', () => {
  /** 这一档要断言的两样——**样式与热点都在 `filterRuntimeJs` 那一段里**，而那段只在给了
   *  `filters` 的产物上出现，所以这里的产物必须带一份（与别处那几份同款）。这份产物本身没有
   *  筛选栏，标签值一个都没被读到：它们在这儿只是「把那段叫出来」的开关。 */
  const LABELS = {
    title: '筛选', all: '全部', blank: '（空）', dateStart: '开始日期', dateEnd: '结束日期', today: '今天',
    clear: '清空', selected: '已选 {n} 项', locale: 'zh-CN', weekStart: 1,
    noMatch: '无匹配数据', totals: '合计', subtotal: '{name} 小计',
    compare: { cur: '本期', base: '对照', diff: '差额', pct: '差额率', rate: '达成率', share: '占比' },
    search: '搜索…',
    searchNone: '没有匹配的行',
    frozen: '此源不随筛选变化',
    frozenParams: '此卡不随筛选变化',
    frozenParamsNote: '作者把这张卡设成了不跟随筛选条件',
    detail: '明细（导出时冻结）',
    detailNote: '明细表的原始行是导出时取的，不随筛选栏变化', disabled: '此浏览器不支持筛选',
    drill: { back: '上一层', clear: '清除', home: '首页', noData: '未包含下钻数据', slow: '下钻较慢', close: '关闭' },
  }
  /** 产物本体**必须带筛选栏 + 一份内嵌 cube**：`filterRuntimeJs` 那一段（热点、命中盒、
   *  `bandAt` 全在里面）的开关是 `cubes.length && opts.filters` —— 两者缺一，那一整段就不烘，
   *  空文档或「只有栏没有源」的文档里连 `bindDrillClick` 都不存在，拿它断言等于在断言空气
   *  （这一条踩过一次：先只加了 `filters`，六个断言一起红，看着像实现没写）。
   *  这份文档没有卡片，所以 cube 内容一个字节都不会被读到。 */
  const DOC: ReportDoc = {
    ...report([]),
    filters: [{ id: 'f_1', label: '区域', field: '区域', control: 'select', default: '华东' }],
  }
  const html = snapshotHtml(DOC, VALUES, RUNTIME, {
    cubes: [{ sourceId: '数据', data: CUBE_SAMPLE.data, header: CUBE_SAMPLE.header as unknown as CubeHeader }],
    filters: LABELS,
  })

  /** 手指那一块（从它的 `@media (pointer: coarse)` 起，到 baseCss 尾上那条 `@media print` 之前）。
   *  「这一块里有没有」与「整篇有没有」是两件事——同样的字出现在别处是另一回事（D4.2 踩过）。 */
  const coarse = (() => {
    const rest = html.slice(html.indexOf('@media (pointer: coarse)'))
    return rest.slice(0, rest.indexOf('@media print'))
  })()
  /** baseCss 从它的第一行（`:root { color-scheme: light;`）到手指那一档之前的那一段，
   *  **去掉注释**。 **「这条只长在手指那一档里」必须在本仓这一层里比**：pico 也被内联在产物里，
   *  而它自己就带一条 `-webkit-tap-highlight-color`；同时手指那一档自己的注释里就写着这个属性名
   *  （讲解它在关什么），所以那一段也得先摘掉注释再比——不然是注释自己撞自己（D4.2 踩过同款）。 */
  const baseStart = html.indexOf(':root { color-scheme: light;')
  const noComment = (s: string) =>
    s.split('/*').map((p) => (p.includes('*/') ? p.slice(p.indexOf('*/') + 2) : p)).join('')
  const baseBeforeCoarse = noComment(html.slice(baseStart, html.indexOf('@media (pointer: coarse)')))

  it('手指那一档与宽度那一档**分开写**（§3.3），谁也不含谁', () => {
    // 合成一条的两种后果，各一条反证：「触屏笔记本上版面被降级」（1440px 宽、没有鼠标，
    // 但它不窄）与「窄屏鼠标上热区过大」。所以两条媒体查询各写各的、谁也不嵌套谁。
    expect(html).toContain('@media (pointer: coarse)')
    expect(html).toContain('@media (max-width: 640px)')
    expect(html).not.toContain('(max-width: 640px) and (pointer: coarse)')
    expect(html).not.toContain('(pointer: coarse) and (max-width: 640px)')
    // 手指那一块里**不许出现宽度**：出现就是「又按宽度分了一次档」
    expect(coarse).not.toContain('max-width')
  })

  it('这一档里 CSS 只有一条声明：关掉浏览器自己盖的那层灰闪', () => {
    // 整块压平了逐字比。多出一条声明就得先在这里解释——触屏那一档能定的本来只有这一句
    // （命中盒改在 runtime，见下面几条；表的尺寸改不得，见再下面那条）。
    expect(coarse.replace(/\s+/g, ' ').trim()).toBe(
      '@media (pointer: coarse) { * { -webkit-tap-highlight-color: transparent; } }',
    )
    // 反面：这条上了无条件那一段，桌面也就是没理由地少一层反馈。挑 `*` 而不是逐个点名，
    // 是因为这个属性**不是继承的**，点名会漏掉下一张新加的卡。
    expect(baseBeforeCoarse).not.toContain('-webkit-tap-highlight-color')
  })

  it('触屏下限只有一份：模块常量插进 runtime，`bandAt` 用的是那个名字', () => {
    // `var COARSE_HIT_MIN = ${COARSE_HIT_MIN};`（`NARROW_GRID_MIN_W` 同款做法）。
    // 44 这个数**不是这一仓量出来的**（产物没有真机读数）：按手指接触面取，Apple HIG 44 /
    // Material 48，44 是这一面通行的那个。
    expect(html).toContain('var COARSE_HIT_MIN = 44;')
    expect(html).toContain('Math.max(half, COARSE_HIT_MIN / 2)')
    // 反面：`bandAt` 里写死 44 —— 改模块常量时产物不动，症状是「改了没效果」
    expect(html).not.toMatch(/Math\.max\(half, 44/)
  })

  it('粗指针是**每一次点击现问**的，不是开场缓存一次', () => {
    // 产物是长开着的一页：插上鼠标、拔掉键盘都会实时改变这个判据。
    expect(html).toContain("window.matchMedia('(pointer: coarse)').matches")
    // 反面：缓存进一个变量 —— 之后接上鼠标，产物还按老判断走（手指那套热区一直留着）
    expect(html).not.toMatch(/var COARSE\w* = [^;]*matchMedia/)
  })

  it('兜底只补「符号」那一类：柱子的命中盒实测够手指，那几族一行不动', () => {
    // 实测（`F:/tmp/d4-hit-tap.mjs`，360 与 1440 同值）：折线／面积／散点离数据点 **3~5px**
    // 就点不中（约 8px 的方盒），而柱子的命中盒是**柱子自己**（上 0 / 下 54~80 / 左右 29~65px）。
    // 所以名单是按实测裁的、不是照图型清单抄的——补的是测出来坏的那一处。
    expect(html).toContain("var t = comp.chart && comp.chart.type;\n    return t === 'line' || t === 'area' || t === 'scatter' || t === 'effectScatter';")
    // 名单里**没有柱子**：这不是漏了，是它本来就够
    expect(html).not.toMatch(/bandFamilies[\s\S]{0,400}=== 'bar'/)
  })

  it('同一下点击两条路都跑 = 选中又立刻取消（`selectInto` 是 toggle），所以只认一次', () => {
    // 精确那一下走 ECharts 自己的命中测试，粗指针那支补整列。两条路跑在**同一个 DOM 事件**上
    // （实测同一性：`zr` 那支拿到的 `e.event` 与 `ec` 那支拿到的 `params.event.event` 是同一个
    // 对象，`F:/tmp/d4-line-eat.mjs` 里那一列 `同一事件=true`），而 `selectInto` 是 toggle
    // ⇒ 两条路都走完的净效果为零，屏幕上与「点了没反应」一样。闸因此设在**两条路共用的**
    // `takeHit` 上，判据是事件对象本身。
    expect(html).toContain('function takeHit(comp, value, raw)')
    expect(html).toContain("chart.getZr().on('click'")
    expect(html).toContain('var lastRaw = null;')
    expect(html).toContain('if (raw && raw === lastRaw) return;')
    // 旗标**只在真认下来之后**置：没热点的那一下（四个出口都不通）不算数，否则两条路的第一条
    // 会把这一下吃掉、第二条也照旧走一遍 early return —— 结果一样，但读起来是错的。
    expect(html).toContain('lastRaw = raw;\n      CHART_DRILL = true;')
    // 反面：拿「上一拍留下的旗标」当闸。ECharts 那条派发排在这一条的**后面**（实测
    // `zr(path) → ec(...)`），那样读到的永远是上一拍的值——症状是同一个位置「一下没反应、
    // 再一下又好了」（这一版就是这么错的，实测表在上面那个脚本里）。
    expect(html).not.toMatch(/\beaten\b/)
    // ② 的判据是**绘图区**，不是「落点是不是图形元素」。原来写的是 `e.target`，实测是错的：
    // zrender 的折线自己就可命中，手指压在**线上**（手指最自然的落点）时 `e.target` 非空，
    // 兜底于是全程让路（`F:/tmp/d4-band-target.mjs` 拿 `zr.handler.findHover` 逐点问出来的）。
    expect(html).toContain('chart.containPixel({ gridIndex: 0 }, [e.offsetX, e.offsetY])')
    expect(html).not.toContain('if (mine) return;')
    expect(html).not.toContain('if (mine || e.target) return;')
    // 取值判据只有 `chartHit` 那一处实现：兜底那一支伪造一个它认的 `params` 走过去，
    // 不另写一份「第几个数据项对应哪一行」（另一份就是下一处能漂的地方）
    expect(html).toContain(
      "takeHit(comp, chartHit(id, { componentType: 'series', seriesIndex: 0, dataIndex: at, dataType: 'main' }), e.event);",
    )
  })

  it('表那一头**不需要任何规则**：`<tr>` 整行跨满卡片，委托认的是 `closest(\'tr\')`', () => {
    // 先记一条量出来的事实（原稿以为问题在表这一头）：行**整行跨满卡片**（360 上 682px、
    // 1440 上 1390px），委托从落点 `closest('tr')` 认行，一行里任意位置点下去都命中那一行
    // ——实测两宽度 × 两档横滑 × 逐位置 **60/60**（`F:/tmp/d4-hit-tap.mjs`）。
    // 原稿那条「CSS 放大命中区、`hitCell` 仍按列号算」的风险**不存在**：表那一支根本没有列号
    // 运算，`stampRows` 给每个 `<tr>` 盖的是**一个**值。下面两条把这两件事钉住。
    expect(html).toContain("var tr = t.closest('tr');")
    expect(html).toContain('tr.__spDrill = { v: last };')
    // 反面：把行撑到 44px / 给格子加内边距 —— 那是改作者的版面（§3.3「而不是把格子画大」，
    // 同一句也挡住了「把行撑到 44px」那条路）。行高实测 31.41px，产物里没有任何一条撑行的规则。
    expect(html).not.toContain('min-height: 44px')
    expect(html).not.toMatch(/tbody tr \{[^}]*min-height/)
  })

  it('打印页吃同一份 baseCss，而那一面永远不是粗指针', () => {
    // PDF 走的是同一个 HTML 产物（PrintToPdf），断点必然也在那份里；它会不会生效取决于
    // 出纸那一面报的指针——那是**非粗**的，所以手指那一档在 PDF 上一句都不落地。
    // 顺带：这一块里那唯一一条声明（灰闪）本来就只对触屏浏览器有意义。
    expect(printHtml(report([]), {}, {})).toContain('@media (pointer: coarse)')
  })
})

/** **卡片那圈壳的两颗开关**（`component.fill` / `component.border`，2026-09-25 用户：
 *  「卡片放进去边距无法统一，而且也要支持设置是否显示边框」）。
 *
 *  这一组守两件事：**不写就照画**（老定义逐字节不变，这是「只写 `false` 那一侧」那条口径的
 *  机器形式），以及**四个画法读的是同一份判据**（`cellChromeOf`）——HTML 这一面看类名，
 *  另外两面（画布 / PNG）各自有一条读数，见各自的 spec。 */
describe('卡片那圈壳的两颗开关（`component.fill` / `component.border`）', () => {
  const card = (extra: Partial<ReportComponent> = {}): ReportDoc =>
    report([{ id: 'k1', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} }, ...extra }])

  it('不写这两颗 → 类名还是 `cell`（老定义逐字节不变）', () => {
    const html = snapshotHtml(card(), VALUES, RUNTIME)
    expect(html).toContain('class="cell" data-cell="k1"')
  })

  it('写了 `false` → 挂上 `noborder` / `nofill`（与窗口那两条同一套做法）', () => {
    const html = snapshotHtml(card({ fill: false, border: false }), VALUES, RUNTIME)
    expect(html).toContain('class="cell noborder nofill" data-cell="k1"')
    // 两条规则按类挂；`true`（= 缺省）那一侧**不写键**，所以也不挂类
    expect(html).toContain('.cell.nofill { background: transparent; }')
    expect(html).toContain('.cell.noborder { border: 0; }')
    const half = snapshotHtml(card({ border: false }), VALUES, RUNTIME)
    expect(half).toContain('class="cell noborder" data-cell="k1"')
  })
})

/** **窗口标题栏筛选器的作用域**（`panel.filters`，2026-09-25，S2）：
 *  被窗口列上的筛选器只作用于那个窗口的**子树**；生成期把这件事算成一张**排除表**烘进产物
 *  （`panelScopesOf`），运行时与生成期共用 `scopedSelection` / `scopeSel` **同一条判据**
 *  ——两处各写一遍就是「首屏没作用域、一拨筛选就有了」。这一组钉那张表的算法与「没配时原样返回」。 */
describe('窗口标题栏筛选器：作用域那张排除表（`panelScopesOf` / `scopedSelection`）', () => {
  const mkDoc = (): ReportDoc => ({
    version: '1.0',
    report: { name: 'r' },
    dataSources: [{ id: '数据', datasetId: 'ds' }],
    filters: [
      { id: 'f1', label: '本月', field: '月份', control: 'select', default: '1月' },
      { id: 'f2', label: '地区', field: '地区', control: 'select' },
    ],
    pages: [
      {
        id: 'p1',
        title: '页',
        components: [
          { id: 'A', type: 'panel', layout: { x: 0, y: 0, w: 6, h: 6 }, panel: { filters: ['f1'] }, children: ['k1', 'B'] },
          { id: 'B', type: 'panel', layout: { x: 0, y: 2, w: 6, h: 3 }, children: ['k2'] },
          { id: 'k1', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } },
          { id: 'k2', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } },
          { id: 'k3', type: 'kpi', layout: { x: 6, y: 0, w: 3, h: 2 }, data: { query: {} } },
        ],
      },
    ],
  })

  it('**窗口里那些卡吃得到、窗口外的吃不到**（方案 §3.1 ③：祖先窗口链里列着它才算吃得到）', () => {
    // 表里存的是「**不作用于它**的那几条」。f1 被 A 列上 ⇒ A 的子树（k1 / B / k2）一条都不排除；
    // 窗口外的 k3 要把它拿掉。A 自己也留一条（它不是数据卡，不画，留着无害）。
    //
    // ⚠️ **方向 2026-09-26 修过一次**：从前是把 A 的 `children` 子树**逐个塞进表里**，等于说
    // 「窗口的筛选不作用于自己的子树」——反了。它一直没露，是因为 `wrapPanel` 从前不写
    // `children`（圈出来的窗口一个子树都没有 ⇒ 表恒空 ⇒ 谁都吃得到）；建框那条路改成写关系
    // 之后第一次真有条目，用户当场撞上：「窗口中的筛选怎么不起作用了」。
    expect(panelScopesOf(mkDoc())).toEqual({ A: ['f1'], k3: ['f1'] })
    // 换个说法钉住同一件事：窗口里那三张，**一条都不在表里**
    const scopes = panelScopesOf(mkDoc())
    for (const inside of ['k1', 'B', 'k2']) expect(scopes[inside], inside).toBeUndefined()
    expect(scopes.k3).toEqual(['f1'])
  })

  it('同一条被两个窗口列上：两边的子树都吃得到，别处才排除', () => {
    const d = mkDoc()
    d.pages![0].components!.push({
      id: 'C',
      type: 'panel',
      layout: { x: 6, y: 3, w: 6, h: 4 },
      panel: { filters: ['f2'] },
      children: ['k4'],
    } as ReportComponent, { id: 'k4', type: 'kpi', layout: { x: 0, y: 0, w: 3, h: 2 }, data: { query: {} } } as ReportComponent)
    const scopes = panelScopesOf(d)
    // k1 在 A 里：吃得到 f1，吃不到 f2 ⇒ 排除表里是 ['f2']
    expect(scopes.k1).toEqual(['f2'])
    // k4 在 C 里：反过来
    expect(scopes.k4).toEqual(['f1'])
    // A 里嵌着的 B 与它的子卡 k2：f1 吃得到、f2 吃不到
    expect(scopes.k2).toEqual(['f2'])
    // 窗口外的 k3：两条都得拿掉
    expect(scopes.k3).toEqual(['f1', 'f2'])
  })

  it('没被任何窗口列上的筛选器不产生条目（老产物里这张表是空的）', () => {
    const d = mkDoc()
    d.pages![0].components![0].panel = {}
    expect(panelScopesOf(d)).toEqual({})
  })

  it('`scopedSelection`：拿掉不该吃的那几条；没得拿时**原样返回同一个引用**', () => {
    const sel = { f1: ['1月'], f2: ['华东'] }
    expect(scopedSelection({ k1: ['f1'] }, 'k1', sel)).toEqual({ f2: ['华东'] })
    expect(scopedSelection({ k1: ['f1'] }, 'k3', sel)).toBe(sel)
    expect(scopedSelection({}, 'k1', sel)).toBe(sel)
  })
})
