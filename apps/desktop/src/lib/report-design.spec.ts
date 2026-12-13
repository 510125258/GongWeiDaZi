/** 设计器文档层 + 协议覆盖面。
 *
 *  覆盖面那组是**防倒退**的：设计器存在的意义是「AI 能写的字段，人也能改」，
 *  而协议真源在 sidecar（`report_schema.py`）。它加了字段而这里没表态的话，
 *  手工路径就悄悄降级回「只能让 AI 重出一遍」——那正是这轮要拆掉的东西。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SHARED_THEME } from './report-theme'
import {
  DETAIL_MODE,
  FIELD_EDITOR,
  OPAQUE_SUBTREES,
  addComponent,
  addPage,
  addPanel,
  addPanelAt,
  collectFieldPaths,
  countComponents,
  defaultQuery,
  docDirty,
  fieldEditorOf,
  freeSlot,
  isDetail,
  normalizeFieldPath,
  normalizePanels,
  outputDateColumns,
  patchComponent,
  patchPanel,
  patchQuery,
  removeComponent,
  removePanel,
  removePage,
  renamePage,
  reparent,
  pasteComponents,
  reorderPage,
  clampLayouts,
  separatePanels,
  landMovingByOrder,
  packFlowPinned,
  setLayouts,
  setDetailMode,
  setPanelStyle,
  setTableColumn,
  tidyTable,
  starterReport,
  firstFree,
  unusedValues,
  takenAggsOnSameColumn,
  exprLabel,
  binComplete,
  defaultBinLabels,
  measureOfRow,
  padBinLabels,
  rowsOfMeasure,
  adoptStepActs,
  clearPanelFilterRefs,
  filterCellLossOf,
  fitPanelHeights,
  fitPanelsInPage,
  filterCellOf,
  flowPreview,
  hasFilterCell,
  hostlessFilterIds,
  insertFilterCell,
  panelClaimedFilterIds,
  removeFilterCell,
  unclaimedFilterIds,
  setStepJumpField,
  setOperand,
  setReportMeta,
  moveComponentToPage,
  stepChoiceOf,
  switchMode,
  withStepChoice,
  wrapPanel,
  type BinOp,
  type MeasureRow,
  type PanelIssue,
} from './report-design'
import { cellChromeOf } from './report-component-types'
import { MAX_PANELS, MAX_PANEL_DEPTH, PANEL_HEADER_ROWS_DEFAULT, PANEL_PAD_DEFAULT, innerRowPitch, layerColPitchOf, pageBoxOf } from './report-panels'
import { DATE_PATTERNS } from './report-format'
import { COMPARE_DENSITY, COMPARE_TIERS, COMPARE_TITLE_MAX, COMPARE_VALUE_KEYS, compareStyleOf } from './report-compare'
import { IMAGE_CONTENT_W, MAX_COL_W, MIN_COL_W, cellHeight } from './report-chart'
import { MAX_PAGE_SIZE, MIN_PAGE_SIZE, TABLE_PAGE_SIZE } from './report-cell'
import { ROW_PITCH, inBounds, overlaps } from './report-layout'
import { TEXT_VAR_TOKENS } from './report-text'
import type { DrillStepSpec, ReportCompareBar, ReportCompareDensity, ReportCompareHead, ReportCompareTier, ReportComponent, ReportDoc, ReportPage } from './office-client'

const FIELDS = { dimensions: [{ name: '地区' }, { name: '月份' }], measures: [{ name: '销售额' }, { name: '订单数' }] }

function blank(): ReportDoc {
  return starterReport('测试报表', '概览', FIELDS)
}

/** 一份「卡片带着下钻步骤」的文档：p_1 是正文页、它的第一张卡片上挂着 `step`，p_2 是视图页、
 *  p_3 是正文页——三种删除组合（删视图、删正文、删掉没人指向的那一页）都够用。
 *
 *  步骤由调用方给：那几个用例验的是**删页之后这一步还剩几格**，所以起手那一步必须写得清清楚楚。 */
function drilled(step: DrillStepSpec): ReportDoc {
  const doc = addPage(addPage(blank(), '视图 2', 'x', { drillView: true })!, '第 3 页', 'x')!
  return {
    ...doc,
    pages: doc.pages.map((p): ReportPage =>
      p.id === 'p_1'
        ? { ...p, components: p.components.map((c): ReportComponent => ({ ...c, drill: { steps: [step] } })) }
        : p,
    ),
  }
}

/** 覆盖**每一种**组件类型 / 图表类型 / 条件格式类型的 fixture。
 *  协议新增枚举值时先在这里加一条，`FIELD_EDITOR` 的缺口才会当场暴露。 */
function fixture(): ReportDoc {
  return {
    version: '1.0',
    // `view` / `lock` / `cardStyle` 也要写全：`collectFieldPaths` 是按实际出现的键走一遍的
    // （`cardStyle` 那一档缺省＝`plain`，而**缺省的键采集不到路径** ⇒ 不写出来，
    //  `FIELD_EDITOR` 里那条就会被下一条测试判成死键）。
    report: { name: '全量', theme: 'vivid', view: 'flow', lock: { theme: true, view: false }, cardStyle: 'shadow' },
    // 源这一条要把**五个字段全写出来**（`id` / `datasetId` / `sheet` / `dataHash` / `frozen`）：
    // `collectFieldPaths` 是按实际出现的键走一遍的，缺一个键那条路径就采集不到，
    // 于是 `FIELD_EDITOR` 里对应的那条会被上一条测试判成「死键」。
    dataSources: [
      { id: '数据', datasetId: 'ds_1', sheet: 'Sheet1', dataHash: 'sha256:aaa', frozen: '超了行数上限' },
    ],
    // 两个筛选器是刻意的：`control` 两种值各占一条，`default` 的两种形状（串 / 串数组）
    // 也各露一次面——`collectFieldPaths` 对它们的归一化路径不同（`default` vs `default[]`），
    // 少写一种这个 fixture 就测不到那条路径。
    filters: [
      { id: 'f_1', label: '地区', field: '地区', control: 'multi', default: ['华东'], sources: ['数据'] },
      { id: 'f_2', label: '月份', field: '月份', control: 'select', default: '1月' },
    ],
    dataHash: 'sha256:0123456789abcdef',
    pages: [
      {
        id: 'p_1',
        title: '第 1 页',
        components: [
          {
            id: 'c_1',
            type: 'chart',
            layout: { x: 0, y: 0, w: 6, h: 6 },
            data: {
              source: '数据',
              query: {
                sheet: 'Sheet1',
                dimensions: ['地区'],
                measures: ['销售额', { agg: 'sum', column: '订单数', alias: '订单数合计' }],
                filters: [{ field: '地区', op: 'contains', value: '华' }],
                sort: [{ field: '销售额', direction: 'desc' }],
                limit: 100,
              },
              values: [{ 地区: '华东', 销售额: 12 }],
            },
            chart: {
              type: 'combo',
              series: [{ kind: 'bar', axis: 'left' }, { kind: 'line', axis: 'right' }],
              // style 六条**全写出来**，不是挑几条代表性的：`collectFieldPaths` 按实际出现的键走，
              // 少写一条，`FIELD_EDITOR` 里对应的那条就被下一条测试判成死键。
              // `refLine` 必须落在 `kind:'value'` 那一支——写 `{kind:'avg'}` 就采不到 `refLine.value`，
              // 而它恰恰是「判别式 + 一个数」里最容易漏表态的那半条。
              // **单位不在这里**（2026-09-22 从 `style.unit` 挪进了下面那条 `numberFormats`）。
              style: { smooth: false, numbers: true, legend: 'top', radius: 4, zoom: true, refLine: { kind: 'value', value: 100 } },
            },
            format: [
              { col: '销售额', kind: 'sign' },
              { col: '销售额', kind: 'threshold', steps: [{ gte: 90, tone: 'good' }], else: 'bad' },
              { col: '销售额', kind: 'scale', steps: [{ gte: 0, tone: 'warn' }] },
            ],
            // 图表收一条**模板**（第 ③ 期起 `unit` 那个键没了：单位写在模板末尾，`report-format.unitOfFormat`
            // 从那儿认回来当轴名）。这一条同时是「图表上的模板」唯一的活键来源。
            numberFormats: [{ col: '销售额', template: '#,##0 万元' }],
            // 下钻阶梯（`levels[]` 是它唯一的路径，写在 chart 上）：首项与 `dimensions` 首项一致
            // ——这是协议要求（前 n 项逐位相等），fixture 也得是合法文档。
            // **这一张刻意留在老形状上**：`levels` 是派生视图而不是死字段（存量定义里全是它），
            // 所以 `FIELD_EDITOR` 里那条要一直是活键——下面 `c_6` 写新形状，这一张写老形状。
            drill: { levels: ['地区', '月份'] },
          },
          { id: 'c_2', type: 'kpi', layout: { x: 6, y: 0, w: 3, h: 2 }, data: { query: { measures: ['销售额'] } }, fill: false, border: false,
            // 指标卡专有的那一棵（`§22.9` D1）：**六个键全写出来**。六项都可缺省，而**缺省的键
            // 采集不到路径**——`FIELD_EDITOR` 里那六条会被下一条测试判成死键，可它们偏偏是右栏
            // 那块「样式」里作者真能改的六项（同 `image.fit` / `panel.pad` 那条口径）。
            kpiStyle: { align: 'center', valign: 'bottom', tier: 'title', arrange: 'inline',
              title: '本月销售额（元）', progress: true } },
          // 两个键都写出来：`col` 与 `template` 都在这两条里露面（`col` 那条更要紧——它是
          // 「一列一条」的判据；两条各写一次才把 `numberFormats[]` 的整张表走到）
          {
            id: 'c_3',
            type: 'table',
            layout: { x: 9, y: 0, w: 3, h: 2 },
            data: { query: { measures: ['销售额', '订单数'] } },
            numberFormats: [
              { col: '销售额', template: '#,##0.00 元' },
              { col: '订单数', template: '0.0%' },
            ],
            totals: true,
            subtotals: true,
            // 点一格干什么 + 高亮的样子（T10 的 `onClick` / D1 的 `selectStyle`）：`onClick` 在
            // T10 落地时 fixture 与 `FIELD_EDITOR` **两边都漏了**，那条覆盖面测试因此查不出它
            // （它比的是「fixture 里出现的键表过态没有」）——D1 补上第三个取值时一并补这一条。
            // 挂在表上而不是图上是刻意的：图那条已经挂着一串阶梯，这一档与阶梯无关。
            onClick: 'select',
            selectStyle: { scope: 'source', fade: 0.2 },
          },
          {
            id: 'c_4',
            type: 'text',
            layout: { x: 0, y: 6, w: 12, h: 2 },
            text: '一段正文',
            textStyle: { tier: 'subhead', align: 'center', valign: 'middle', boxed: true, rich: true },
            // 下钻参数（视图方案 §5.4）：三个键**全写出来**——少写一个那条路径就是死键。
            // 拿文本块当例子也正是最常用的那一种：一条横幅固定显示全量，谁也不跟。
            drillParams: { click: false, filters: false, path: false },
          },
          // 筛选器组件：那组筛选器是**文档级**的 `filters`，组件只是它在画布上的摆放位置，
          // 所以它自己只多一棵 `filterStyle`（那排控件在格子里怎么摆）。放一条在这里是为了让
          // 「每种组件类型都露过面」这句注释不落空——**协议再给它加字段时，这条会替
          // `FIELD_EDITOR` 把缺口暴露出来**（`filterStyle` 就是这么被逼着补上去的）。
          { id: 'c_5', type: 'filter', layout: { x: 0, y: 8, w: 12, h: 2 }, filterStyle: { align: 'right', valign: 'bottom' } },
          // 步骤表（真源）：三种 `how` 各占一步，步内配置**全写出来**——`members`/`view` 属于
          // 抽屉与弹窗步（链尾步里只认 `view`），少写一种那几条路径就是死键。`view` 与 `members`
          // **刻意并存**（校验允许：读侧 `view` 赢，手改 JSON 的老定义不必为此被拒）。
          // `how: '原位'` 也要写：读侧会把它归一成「缺省」（`stepOf` 只留抽屉/弹窗），但定义里它
          // 是个合法值，`collectFieldPaths` 走的是**写下来的那份原文**。
          // 链尾步恒在末位、**没有 `to`**，它的容器就是它自己的 `how`（这里写 `弹窗`，于是三个词各
          // 露面一次，`怎样展开` 那条枚举的每一支都有真定义指着），容器里装的是作者挂的那份视图。
          {
            id: 'c_6',
            type: 'chart',
            layout: { x: 6, y: 2, w: 6, h: 4 },
            data: { query: { dimensions: ['地区'], measures: ['销售额'] } },
            chart: { type: 'bar' },
            drill: {
              steps: [
                { from: '地区', to: '月份', how: '原位' },
                { from: '月份', to: '城市', how: '抽屉', members: ['c_2', 'c_3'], view: 'p_view' },
                // 逐级的点法（2026-09-25）：`act` 与 `jump` 那三个键都在这儿露一次面
                // ——`collectFieldPaths` 按实际出现的键走，少一个就是一条死键要人肉查
                // （与 `selectStyle.fade` / `image.fit` 同款）。`param.sources` 也要写出来
                // 才是活键，所以这一份与 `c_10` 那一条同样写全。
                { from: '城市', to: '门店', act: 'jump', jump: { to: 'p_view', param: { field: '地区', sources: ['数据'] } } },
                // 末级：没有 `to`、没有 `how`，只有一个 `act`（`_step_of` 认它的那一半）
                { from: '门店', act: 'narrow' },
              ],
            },
          },
          // 对比卡（T3）：`compare` 那一棵**全写出来**——`baseline` 是判别式 + 载荷，三档里只有
          // `const` 认 `value`，所以这里落 `const`（`measure` 那支不额外带键，值由
          // `query.measures[1]` 供）；`label`、`show` 四档、`goodWhen` 各露一次面。
          {
            id: 'c_7',
            type: 'compare',
            layout: { x: 0, y: 10, w: 6, h: 5 },
            data: { query: { dimensions: ['地区'], measures: ['销售额', '订单数'] } },
            compare: {
              baseline: { kind: 'const', value: 1000, label: '预算' },
              show: { base: true, diff: true, pct: true, bar: true },
              goodWhen: 'up',
            },
          },
          // 图片块（T7）：三个键**全写出来**。`fit` 与 `alt` 都是可缺省的（缺省时按 `contain`、
          // 按空串读），但**缺省的键采集不到路径**——`FIELD_EDITOR` 里那两条会被下一条测试判成
          // 死键，而它们恰恰是面板上真能改的那两条。那串 data URI 是假的短串：这一层只走键。
          {
            id: 'c_8',
            type: 'image',
            layout: { x: 6, y: 10, w: 4, h: 4 },
            image: { data: 'data:image/png;base64,AAAA', fit: 'cover', alt: '门店照片' },
          },
          // 窗口（W 轮）：`panel` 那一棵**五个键全写出来**。`headerRows`/`pad`/`fill`/`border`
          // 都可缺省，而**缺省的键采集不到路径**——`FIELD_EDITOR` 里那几条会被下一条测试判成
          // 死键，可它们恰恰是右栏窗口面板上真能改的那几条。
          // 外框就是它自己的 `layout`，所以没有第六条（与退役的 `doc.groups[]` 最大的结构差别：
          // 那边的框是成员外接矩形算出来的，没有自己的坐标）。
          {
            id: 'c_9',
            type: 'panel',
            layout: { x: 0, y: 15, w: 12, h: 5 },
            panel: { title: '华东', headerRows: 2, pad: 8, fill: false, border: false, filters: ['f_1'] },
          },
          // 跳转（D2）：`jump` 那一棵**三个键全写出来**（`to` / `param.field` / `param.sources[]`）
          // ——`param` 整棵可缺省，而缺省的键采集不到路径，`FIELD_EDITOR` 里那两条就会被下一条
          // 测试判成死键，可它们恰恰是面板上真能改的那两条。
          //
          // **单独一张卡而不是挂在 c_1 / c_3 上**是刻意的：`jump` 与 `onClick` 互斥（sidecar 报
          // `JUMP_WITH_ON_CLICK`），而 c_3 上正写着 `onClick: 'select'`；c_1 / c_6 上写着阶梯，
          // 挂上去是一份**语义上讲不通、只是校验还拦不住**的文档。fixture 是「合法文档」的样子，
          // 不该在这里留一条得靠读者脑补的自相矛盾。
          {
            id: 'c_10',
            type: 'table',
            layout: { x: 6, y: 15, w: 6, h: 5 },
            data: { query: { dimensions: ['地区'], measures: ['销售额'] } },
            jump: { to: 'p_2', param: { field: '地区', sources: ['数据'] } },
          },
          // ---- 第一百三十一轮那七个（版式件 / 数据展示件 / 组合卡）------------------
          // 七条各写全自己的专属键：这几棵**每一个键都可缺省**（缺省时读侧有回落），
          // 而缺省的键采集不到路径 ⇒ `FIELD_EDITOR` 里那 16 条会被下一条测试判成死键，
          // 可它们恰恰是右栏上真能改的那几条。
          //
          // 版式件三支**不吃数据**，所以 `data` 一个字都不写（`takesData` 为假的类型写了
          // 反而是 fixture 自己造出来的一种非法文档）。三支都摆在同一页同一行上，读起来是
          // 「一条分隔带 + 一个小标题 + 一段留白」的常见排法。
          { id: 'x_1', type: 'divider', layout: { x: 0, y: 20, w: 12, h: 1 }, divider: { dir: 'v', line: 'dashed', thick: 3 } },
          { id: 'x_2', type: 'heading', layout: { x: 0, y: 21, w: 6, h: 2 }, heading: { text: '华东片区', bar: false, rule: false, align: 'center' } },
          { id: 'x_3', type: 'spacer', layout: { x: 6, y: 21, w: 2, h: 4 } },
          // 展示件三支吃数据、不吃下钻：`data.query` 那两条路径别的卡已经表过态，这里照写。
          {
            id: 'x_4',
            type: 'progress',
            layout: { x: 0, y: 23, w: 6, h: 4 },
            data: { query: { dimensions: ['地区'], measures: ['销售额'] } },
            progress: { shape: 'ring', max: 200, target: 80 },
          },
          {
            id: 'x_5',
            type: 'rank',
            layout: { x: 6, y: 23, w: 6, h: 4 },
            data: { query: { dimensions: ['门店'], measures: ['销售额'] } },
            rank: { top: 12, bar: false },
          },
          {
            id: 'x_6',
            type: 'metric_group',
            layout: { x: 0, y: 27, w: 12, h: 3 },
            data: { query: { measures: ['销售额', '订单数'] } },
            metricGroup: { cols: 3, label: false },
          },
          // 组合卡：图那一半复用 `chart` 那棵树（`c_6` 已经表过态），自己只多一棵 `chartTable`。
          {
            id: 'x_7',
            type: 'chart_table',
            layout: { x: 0, y: 30, w: 12, h: 6 },
            data: { query: { dimensions: ['地区'], measures: ['销售额'] } },
            chart: { type: 'line' },
            chartTable: { split: 60, rows: 6 },
          },
        ],
      },
      // 第二页**正文**：`c_10` 的 `jump.to` 指着它。它是这一份 fixture 里唯一一个「能跳过去」
      // 的落点——`p_view` 是视图页，跳过去是 `JUMP_TO_VIEW`（视图页是某张卡的投影，没有「那一页」）。
      {
        id: 'p_2',
        title: '第 2 页',
        components: [
          { id: 'd_1', type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: '落点' },
        ],
      },
      // 一页**视图**（`drillView: true`）：上面那一步的 `view` 指着它，而它自己要给 `pages[].drillView`
      // 这条路径露面（不写的话 `FIELD_EDITOR` 里那条会被判成死键，而它恰恰是最该有人守着的旗标）。
      {
        id: 'p_view',
        title: '视图 1',
        drillView: true,
        components: [
          { id: 'v_1', type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: '视图' },
        ],
      },
    ],
    refresh: {
      at: '2026-09-01T00:00:00.000Z',
      source: '销售_v2.xlsx',
      hadLowConfidence: false,
      mappings: [{ from: '金额', to: '销售额', kind: 'measure', confidence: 0.9, method: 'exact', confirmed: true }],
      recon: [{ componentId: 'c_1', level: 'alert', rows: { before: 10, after: 7 }, measures: [] }],
    },
  }
}

describe('FIELD_EDITOR 覆盖面', () => {
  const paths = () => [...new Set(collectFieldPaths(fixture(), '', OPAQUE_SUBTREES).map(normalizeFieldPath))]

  it('fixture 里每个字段都表过态（可编辑 / 只读）', () => {
    expect(paths().filter((p) => !(p in FIELD_EDITOR))).toEqual([])
  })

  it('表里没有协议里不存在的字段（死键会让覆盖面看着比实际全）', () => {
    const seen = new Set(paths())
    // dataSources[].datasetId 这类：fixture 里必须有，否则上一条测的是一份缩水协议
    expect(seen.has('dataSources[].datasetId')).toBe(true)
    expect([...Object.keys(FIELD_EDITOR)].filter((k) => !seen.has(k))).toEqual([])
  })

  it('归一化把下标吃掉', () => {
    expect(normalizeFieldPath('pages[2].components[0].layout.x')).toBe('pages[].components[].layout.x')
    expect(fieldEditorOf('pages[2].components[0].layout.x')).toBe('editable')
    expect(fieldEditorOf('version')).toBe('readonly')
  })
})

describe('报表元信息（setReportMeta）', () => {
  const withMeta = (patch: Partial<ReportDoc['report']>): ReportDoc => {
    const doc = blank()
    return { ...doc, report: { ...doc.report, view: 'flow', lock: { theme: true }, ...patch } }
  }

  it('只动传进来的那几项：改主题不该把形态与锁顺手抹掉', () => {
    const doc = withMeta({})
    const next = setReportMeta(doc, { theme: 'muted' })
    expect(next.report.theme).toBe('muted')
    expect(next.report.view).toBe('flow')
    expect(next.report.lock).toEqual({ theme: true })
    // 改的是**副本**：原文档一格不动（设计器是「拿改好的那份 update」的写法）
    expect(doc.report.theme).toBe(DEFAULT_SHARED_THEME)
    expect(next).not.toBe(doc)
  })

  it('自定义主题整块落键；传 undefined 时**删键**（不是留个空对象、也不是留个 undefined）', () => {
    const doc = blank()
    const overrides = { 'page.bg': '#123456' }
    const mine = setReportMeta(doc, { customTheme: { base: 'muted', overrides } })
    expect(mine.report.customTheme).toEqual({ base: 'muted', overrides })
    expect(doc.report.customTheme).toBeUndefined() // 原文档没有被就地改
    // 挑回某套预置：一次调用既换名字又清掉自定义（`pickTheme` 就是这么调的）
    const back = setReportMeta(mine, { theme: 'business', customTheme: undefined })
    expect(back.report.theme).toBe('business')
    expect('customTheme' in back.report).toBe(false) // 键真的没了
    expect(JSON.parse(JSON.stringify(back)).report.customTheme).toBeUndefined()
  })

  it('view 的空值也一律删键（留 undefined 会以 null 落进 JSON）', () => {
    const doc = withMeta({ view: 'flow' })
    const back = setReportMeta(doc, { view: undefined })
    expect('view' in back.report).toBe(false)
  })
})

describe('新增组件', () => {
  it('起始报表就是合法形状：一页一表、绑到语义层', () => {
    const doc = blank()
    expect(doc.pages).toHaveLength(1)
    expect(doc.pages[0].components).toHaveLength(1)
    const c = doc.pages[0].components[0]
    expect(c.type).toBe('table')
    expect(c.data?.query?.dimensions).toEqual(['地区'])
    expect(c.data?.query?.measures).toEqual(['销售额', '订单数'])
  })

  it('语义层空时退回文本组件（协议要求每页至少一个）', () => {
    const doc = starterReport('空报表', '概览')
    expect(doc.pages[0].components[0].type).toBe('text')
    expect(doc.pages[0].components[0].text).toBeTruthy()
  })

  it('落点找的是第一块空地，不与已有卡片重叠', () => {
    const doc = blank()
    const added = addComponent(doc, 'p_1', 'kpi', { fields: FIELDS })
    expect(added).not.toBeNull()
    const layouts = added!.doc.pages[0].components.map((c) => c.layout)
    for (let i = 0; i < layouts.length; i += 1) {
      for (let j = i + 1; j < layouts.length; j += 1) {
        const a = layouts[i]
        const b = layouts[j]
        const hit = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
        expect(hit).toBe(false)
      }
    }
  })

  it('🔴 占位块**追加到末尾**（`tailSlot`）；同一时刻别的卡照旧落「第一个空处」—— 两档各走各的', () => {
    // 用户口径 2026-10-16：「irt 占位块也自动插入到末尾」（与 ick 组件库那一档
    // `ICanvasPalette` 的「追加到末尾」同一份口径）。
    // 🔴 夹具要造出**中间的空档**：没有空档时「第一个空处」与「末尾」正好是同一格，
    //    这一条会变成假绿（两档换成同一份实现也照过）。
    let doc = addPage(blank(), '空页')!
    const pid = doc.pages[1].id
    // ⚠️ `addPage` 自己会给新页塞一张 12×2 的占位卡（`text`）—— 先把它收成一行，
    //    免得它把 y=0..1 全占掉、把下面这一份「空档」的位置算歪。
    doc = patchComponent(doc, pid, doc.pages[1].components[0].id, { layout: { x: 0, y: 0, w: 12, h: 1 } })
    const a = addComponent(doc, pid, 'kpi', { fields: FIELDS })!
    doc = patchComponent(a.doc, pid, a.componentId, { layout: { x: 0, y: 3, w: 4, h: 1 } })
    const b = addComponent(doc, pid, 'kpi', { fields: FIELDS })!
    doc = patchComponent(b.doc, pid, b.componentId, { layout: { x: 0, y: 6, w: 4, h: 1 } })
    // 这一页现在：y=0 一张整页宽的占位卡、y=3 一件、y=6 一件 ⇒ `limit = 7`，而 1..2 是空的
    const layoutOf = (r: { doc: ReportDoc; componentId: string }) =>
      r.doc.pages.find((p) => p.id === pid)!.components.find((c) => c.id === r.componentId)!.layout

    const sp = addComponent(doc, pid, 'spacer', undefined, 'tail')!
    expect(layoutOf(sp)).toEqual({ x: 0, y: 7, w: 3, h: 1 }) // **末尾那一行**、最左边（3×1 是它的默认尺寸）
    // 反面：同一份文档、同一时刻，别的卡仍然落**第一个空处**（y=1 那个洞）—— 占位块那一档
    // 不许顺手把卡片类也搬走（卡片落下来要离视线近，随后由作者拖到想要的地方）
    const kp = addComponent(doc, pid, 'kpi', { fields: FIELDS })!
    expect(layoutOf(kp).y).toBe(1)
    expect(layoutOf(sp).y).not.toBe(layoutOf(kp).y)
  })

  it('id 递增且不与既有 id 撞', () => {
    let doc = blank()
    const ids = [doc.pages[0].components[0].id]
    for (let i = 0; i < 3; i += 1) {
      const r = addComponent(doc, 'p_1', 'kpi', { fields: FIELDS })!
      doc = r.doc
      ids.push(r.componentId)
    }
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids[0]).toBe('c_1')
    expect(ids[1]).toBe('c_2')
  })

  it('KPI 只取第一个度量；文本组件不带 data', () => {
    expect(defaultQuery('kpi', FIELDS)?.measures).toEqual(['销售额'])
    expect(defaultQuery('text', FIELDS)).toBeUndefined()
    const r = addComponent(blank(), 'p_1', 'text', { text: '标题' })!
    expect(r.doc.pages[0].components.at(-1)!.data).toBeUndefined()
  })

  it('不传图型时照旧（一维度两度量）——右栏那些老调用点一个字都不用改', () => {
    expect(defaultQuery('chart', FIELDS)).toEqual({ dimensions: ['地区'], measures: ['销售额', '订单数'], limit: 100 })
  })

  it('图型要几个维度就取几个：热力图拿两个（它要两轴）', () => {
    expect(defaultQuery('chart', FIELDS, 'heatmap')?.dimensions).toEqual(['地区', '月份'])
    // 只要一个维度的照旧只取一个——多带一列会变成「按两组类目分块」的另一个形状
    expect(defaultQuery('chart', FIELDS, 'bar')?.dimensions).toEqual(['地区'])
  })

  it('「恰好几列」的按那个数取（K 线 4、箱线 5），不是照旧取两条', () => {
    const wide = { dimensions: [{ name: '地区' }], measures: ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => ({ name })) }
    expect(defaultQuery('chart', wide, 'candlestick')?.measures).toEqual(['a', 'b', 'c', 'd'])
    expect(defaultQuery('chart', wide, 'boxplot')?.measures).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('源里没那么多列时**能取多少取多少**：缺口由右栏那句提示去说，不在这里造列', () => {
    // FIELDS 只有两个度量，气泡图要三个
    expect(defaultQuery('chart', FIELDS, 'bubble')?.measures).toEqual(['销售额', '订单数'])
    // 一个维度也没有的源照样落回 count，不会吐一条空 measure
    expect(defaultQuery('chart', { dimensions: [], measures: [] }, 'heatmap')?.measures).toEqual([{ agg: 'count' }])
  })

  it('🔴 维度与指标互斥：同一列只取一处（用户口径 2026-10-17）', () => {
    // 评分既能分组（低基数数值）又能聚合；默认查询不能把它同时写进两边
    const f = {
      dimensions: [{ name: '评分' }, { name: '地区' }],
      measures: [{ name: '评分', column: '评分' }, { name: '销售额', column: '销售额' }],
    }
    const q = defaultQuery('chart', f, 'bar')
    expect(q?.dimensions).toEqual(['评分'])
    expect(q?.measures).toEqual(['销售额'])
    // 唯一那个指标正好是维度列时，回落到 count（不写出一条会撞列名的查询）
    const only = { dimensions: [{ name: '评分' }], measures: [{ name: '评分', column: '评分' }] }
    expect(defaultQuery('chart', only, 'bar')).toEqual({
      dimensions: ['评分'], measures: [{ agg: 'count' }], limit: 100,
    })
  })

  it('日期列默认按月分组——维度写对象形态，`column` 仍是表头（不造「订单日期月」）', () => {
    const f = {
      dimensions: [{ name: '订单日期' }, { name: '地区' }],
      measures: [{ name: '销售额', column: '销售额' }],
      dateLikeColumns: ['订单日期'],
    }
    expect(defaultQuery('chart', f, 'bar')?.dimensions).toEqual([{ column: '订单日期', transform: 'month' }])
  })

  it('磁贴即新建：`seed.chart` 决定图型，查询按**那个图型**的需求拼', () => {
    const r = addComponent(blank(), 'p_1', 'chart', { fields: FIELDS, chart: 'heatmap' })!
    const c = r.doc.pages[0].components.at(-1)!
    expect(c.chart).toEqual({ type: 'heatmap' })
    expect(c.data?.query?.dimensions).toEqual(['地区', '月份'])
  })

  it('没有度量时用 {agg:count} 兜底（保证新卡片一放下去就合法）', () => {
    expect(defaultQuery('table', { dimensions: [{ name: '地区' }], measures: [] })?.measures).toEqual([{ agg: 'count' }])
  })

  it('给了 source 就写进 `data.source`；不给**不写这个键**——存量文档那套「缺省 = 第一份源」照旧', () => {
    const r = addComponent(blank(), 'p_1', 'kpi', { fields: FIELDS, source: '库存' })!
    expect(r.doc.pages[0].components.at(-1)!.data).toEqual({ query: defaultQuery('kpi', FIELDS), source: '库存' })
    const plain = addComponent(blank(), 'p_1', 'kpi', { fields: FIELDS })!
    expect(plain.doc.pages[0].components.at(-1)!.data).toEqual({ query: defaultQuery('kpi', FIELDS) })
  })

  it('文本组件本来就没有 `data`，`source` 也就无处可写（它不取数）', () => {
    const r = addComponent(blank(), 'p_1', 'text', { text: '标题', source: '库存' })!
    expect('data' in r.doc.pages[0].components.at(-1)!).toBe(false)
  })

  it('组件数不封顶：130 张卡一路铺下去，一张都不拒（2026-09-26 删了 `MAX_COMPONENTS = 40`）', () => {
    const doc0 = blank()
    const start = countComponents(doc0)
    let doc = doc0
    // KPI 是 3×2，一行 4 个 —— 130 张要铺到第 33 排，**底边越过了原来那条 60 行的画布上限**：
    // 两条上限一起失效，正是这一条要钉的。
    for (let i = 0; i < 130; i += 1) {
      const r = addComponent(doc, 'p_1', 'kpi', { fields: FIELDS })
      expect(r, `第 ${i + 1} 个组件被拒了`).not.toBeNull()
      doc = r!.doc
    }
    expect(countComponents(doc)).toBe(start + 130)
    const bottom = Math.max(...doc.pages[0].components.map((c) => c.layout.y + c.layout.h))
    expect(bottom).toBeGreaterThan(60)
    // 摆得下的判据自检：谁都不越界、两两不相交（`freeSlot` 逐格扫出来的，本来就该是干净的）
    const ls = doc.pages[0].components.map((c) => c.layout)
    for (const l of ls) expect(inBounds(l)).toBe(true)
    for (let i = 0; i < ls.length; i += 1)
      for (let j = i + 1; j < ls.length; j += 1) expect(overlaps(ls[i], ls[j])).toBe(false)
  })

  it('freeSlot 一直往下长：60 行铺满之后接着铺第 60 行，而不是 null', () => {
    // 12 列 × 60 行用三张 w=12/h=20 的卡铺满——底边正好 60，从前这就是「一页满了」
    const page: ReportPage = {
      id: 'p_1',
      title: 't',
      components: [0, 20, 40].map((y, i) => ({
        id: `c_${i + 1}`,
        type: 'text' as const,
        layout: { x: 0, y, w: 12, h: 20 },
      })),
    }
    expect(freeSlot(page, 12, 20)).toEqual({ x: 0, y: 60, w: 12, h: 20 })
  })

  it('freeSlot 绕开已占的格子', () => {
    const page = { id: 'p_1', title: 't', components: [{ id: 'c_1', type: 'kpi' as const, layout: { x: 0, y: 0, w: 3, h: 2 } }] }
    expect(freeSlot(page, 3, 2)).toEqual({ x: 3, y: 0, w: 3, h: 2 })
  })
})

describe('改组件', () => {
  it('patchComponent 里给 undefined 就删键（文本与数据两支互斥）', () => {
    const doc = blank()
    const id = doc.pages[0].components[0].id
    const next = patchComponent(doc, 'p_1', id, { type: 'text', text: '正文', data: undefined })
    const comp = next.pages[0].components[0]
    expect(comp.text).toBe('正文')
    expect('data' in comp).toBe(false)
  })

  it('patchQuery 换绑定但不动 data.values（快照态由导出写）', () => {
    const doc = blank()
    const id = doc.pages[0].components[0].id
    const withValues: ReportDoc = {
      ...doc,
      pages: doc.pages.map((p) => ({ ...p, components: p.components.map((c) => ({ ...c, data: { ...c.data, values: [{ a: 1 }] } })) })),
    }
    const next = patchQuery(withValues, 'p_1', id, { measures: ['订单数'] })
    expect(next.pages[0].components[0].data?.query?.measures).toEqual(['订单数'])
    expect(next.pages[0].components[0].data?.values).toEqual([{ a: 1 }])
  })

  it('setLayouts 一次落多张版式（拖动时的排斥会让好几张一起挪）', () => {
    const doc = blank()
    const id = doc.pages[0].components[0].id
    const two = addComponent(doc, 'p_1', 'kpi', { fields: FIELDS })!.doc
    const second = two.pages[0].components[1].id
    const next = setLayouts(two, 'p_1', { [id]: { x: 6, y: 0, w: 6, h: 4 }, [second]: { x: 0, y: 0, w: 6, h: 4 } })
    expect(next.pages[0].components[0].layout).toEqual({ x: 6, y: 0, w: 6, h: 4 })
    expect(next.pages[0].components[1].layout).toEqual({ x: 0, y: 0, w: 6, h: 4 })
    expect(next.pages[0].components[0].data?.query?.measures).toEqual(['销售额', '订单数'])
  })

  it('版式没变的那张原样带过——否则草稿会凭空多出一片改动', () => {
    const doc = blank()
    const comp = doc.pages[0].components[0]
    const next = setLayouts(doc, 'p_1', { [comp.id]: { ...comp.layout } })
    expect(next.pages[0].components[0]).toBe(comp)
    expect(docDirty(doc, next)).toBe(false)
  })

  it('没给到的卡片、对不上的页面都不动', () => {
    const doc = blank()
    const comp = doc.pages[0].components[0]
    const next = setLayouts(doc, '没有这页', { [comp.id]: { x: 1, y: 1, w: 1, h: 1 } })
    expect(next.pages[0].components[0].layout).toEqual(comp.layout)
  })
})

describe('明细表（形态切换）', () => {
  /** 一张「已经配好汇总态」的表：两个维度、两条指标、一条按指标的排序、一条按维度的排序，
   *  外加合计/小计/下钻三样开关、条件格式与数字格式各两条（一条指指标列、一条指维度列）——
   *  切到明细时该留什么、该清什么，一次看全。 */
  function summaryTable(): ReportDoc {
    const doc = addComponent(blank(), 'p_1', 'table', { fields: FIELDS })!.doc
    const comp: ReportComponent = {
      ...doc.pages[0].components[1],
      totals: true,
      subtotals: true,
      format: [{ kind: 'scale', col: '销售额' }, { kind: 'threshold', col: '地区' }],
      numberFormats: [{ col: '销售额', decimals: 2 }, { col: '地区', decimals: 0 }],
      drill: { steps: [{ from: '地区' }] },
      data: {
        ...doc.pages[0].components[1].data,
        query: {
          ...doc.pages[0].components[1].data!.query,
          sort: [
            { field: '销售额', direction: 'desc' },
            { field: '地区', direction: 'asc' },
          ],
        },
      },
    }
    return { ...doc, pages: doc.pages.map((p) => (p.id === 'p_1' ? { ...p, components: [p.components[0], comp] } : p)) }
  }

  it('判据只有 query.mode 一处', () => {
    const doc = summaryTable()
    const comp = doc.pages[0].components[1]
    expect(isDetail(comp)).toBe(false)
    expect(isDetail(patchComponent(doc, 'p_1', comp.id, { data: { query: { mode: 'detail' } } }).pages[0].components[1])).toBe(true)
  })

  it('切到明细：清掉指标 / 合计 / 小计 / 下钻 / 两条格式，排序只留指维度的那条', () => {
    const doc = summaryTable()
    const comp = doc.pages[0].components[1]
    const next = patchComponent(doc, 'p_1', comp.id, setDetailMode(comp, true)).pages[0].components[1]
    const q = next.data!.query!
    expect(q.mode).toBe(DETAIL_MODE)
    // 指标没了（明细不聚合），维度原样留着——它在明细态就是这张表的列清单
    expect(q.measures).toBeUndefined()
    expect(q.dimensions).toEqual(comp.data!.query!.dimensions)
    // 排序按**还剩哪几列**过一遍：按指标的丢掉，按维度的留下（排序列只要是输出列就合法）
    expect(q.sort).toEqual([{ field: '地区', direction: 'asc' }])
    for (const k of ['totals', 'subtotals', 'drill'] as const) expect(next[k]).toBeUndefined()
    // 格式那两条**整个清掉**，dimension 那条也不例外：作用列必须是数值列，而两种形态的数值列
    // 不相交（汇总是指标名 `销售额`，明细是原始列名）。留着的话定义当场存不下去
    // （`FORMAT_COL_NOT_MEASURE`），屏幕上却只有右栏那两条规则看着还好好的。
    expect(next.format).toBeUndefined()
    expect(next.numberFormats).toBeUndefined()
    // 别的 query 键一个不动
    expect(q.limit).toBe(comp.data!.query!.limit)
  })

  it('一条排序都不剩时整个 sort 键丢掉（不留空数组）', () => {
    const doc = summaryTable()
    const withOnlyMeasureSort = patchComponent(doc, 'p_1', doc.pages[0].components[1].id, {
      data: { ...doc.pages[0].components[1].data, query: { ...doc.pages[0].components[1].data!.query, sort: [{ field: '销售额' }] } },
    })
    const comp = withOnlyMeasureSort.pages[0].components[1]
    const next = patchComponent(withOnlyMeasureSort, 'p_1', comp.id, setDetailMode(comp, true)).pages[0].components[1]
    expect('sort' in (next.data!.query as object)).toBe(false)
  })

  it('切回汇总**也**清两条格式：指标在切进明细时就删空了，剩下的列全是维度，一条都留不住', () => {
    const doc = summaryTable()
    const comp = doc.pages[0].components[1]
    const asDetailDoc = patchComponent(doc, 'p_1', comp.id, setDetailMode(comp, true))
    // 明细态里重新配的两条（`销售金额` 是原始数值列，那时它合法）
    const withRules = patchComponent(asDetailDoc, 'p_1', comp.id, {
      format: [{ kind: 'scale', col: '销售金额' }],
      numberFormats: [{ col: '销售金额', decimals: 2 }],
    })
    const back = patchComponent(withRules, 'p_1', comp.id, setDetailMode(withRules.pages[0].components[1], false)).pages[0].components[1]
    expect(back.format).toBeUndefined()
    expect(back.numberFormats).toBeUndefined()
  })

  it('切回汇总：只摘掉 mode，已经清掉的那几样不会自己复活', () => {
    const doc = summaryTable()
    const comp = doc.pages[0].components[1]
    const asDetailDoc = patchComponent(doc, 'p_1', comp.id, setDetailMode(comp, true))
    const asDetail = asDetailDoc.pages[0].components[1]
    const back = patchComponent(asDetailDoc, 'p_1', comp.id, setDetailMode(asDetail, false)).pages[0].components[1]
    expect('mode' in (back.data!.query as object)).toBe(false)
    expect(back.totals).toBeUndefined()
    expect(back.drill).toBeUndefined()
  })

  it('切到明细：`table.columns` 按**还剩哪几列**过一遍（按指标定的那几条必须走）', () => {
    // 与 `query.sort` 同一个理由：明细态的输出列换成 `dimensions` 那批，留着指标名那一格的话
    // sidecar 报 `UNKNOWN_COLUMN`（保存按钮一直红着），而屏幕上什么都看不出来——那一格挂在
    // 没人读的列名下面；面板上也删不掉它：列显隐那排开关只列当前输出列。
    const doc = summaryTable()
    const comp = patchComponent(doc, 'p_1', doc.pages[0].components[1].id, {
      table: { columns: { 销售额: { w: 140 }, 地区: { hidden: true } }, frozen: 1, search: true },
    }).pages[0].components[1]
    const next = patchComponent(doc, 'p_1', comp.id, setDetailMode(comp, true)).pages[0].components[1]
    expect(Object.keys(next.table!.columns!)).toEqual(['地区'])
    // 与列名无关的那两格照旧留着（冻结列数、表内搜索跟哪几列无关）
    expect(next.table!.frozen).toBe(1)
    expect(next.table!.search).toBe(true)
  })

  it('切到明细：一格都不剩时整棵 `table` 丢掉（不留空树）', () => {
    const doc = summaryTable()
    const comp = patchComponent(doc, 'p_1', doc.pages[0].components[1].id, {
      table: { columns: { 销售额: { w: 140 } } },
    }).pages[0].components[1]
    const next = patchComponent(doc, 'p_1', comp.id, setDetailMode(comp, true)).pages[0].components[1]
    expect(next.table).toBeUndefined()
  })
})

describe('表格的显示选项（T6）：落键前的整理', () => {
  const comp = (table?: ReportComponent['table']): ReportComponent => ({
    id: 't1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} }, table,
  })

  it('三格全空时整棵 `table` 不写（AI 写的与点出来的两份 JSON 要逐字相同）', () => {
    expect(tidyTable({})).toBeUndefined()
    expect(tidyTable(undefined)).toBeUndefined()
    expect(tidyTable({ columns: {} })).toBeUndefined()
    expect(tidyTable({ frozen: 0 })).toBeUndefined()
    expect(tidyTable({ search: false })).toBeUndefined()
  })

  it('列宽取整并夹进 24..2000（拖动给的是小数；超界的值顺手修回来）', () => {
    expect(tidyTable({ columns: { 地区: { w: 140.6 } } })).toEqual({ columns: { 地区: { w: 141 } } })
    expect(tidyTable({ columns: { 地区: { w: 3 } } })).toEqual({ columns: { 地区: { w: MIN_COL_W } } })
    expect(tidyTable({ columns: { 地区: { w: 99999 } } })).toEqual({ columns: { 地区: { w: MAX_COL_W } } })
    // 不是有限数的当没配（`JSON.stringify(NaN)` 落成 `null`，而那在协议里是另一种形状）
    expect(tidyTable({ columns: { 地区: { w: Number.NaN } } })).toBeUndefined()
    expect(tidyTable({ columns: { 地区: { w: '140' as unknown as number } } })).toBeUndefined()
  })

  it('`hidden: false` 与「没配过」归一（面板上「显示」那一档写回来的就是 false）', () => {
    expect(tidyTable({ columns: { 地区: { hidden: false } } })).toBeUndefined()
    expect(tidyTable({ columns: { 地区: { hidden: true } } })).toEqual({ columns: { 地区: { hidden: true } } })
  })

  it('`frozen` 只留正整数、`search` 只留 true', () => {
    expect(tidyTable({ frozen: 2.7 })).toEqual({ frozen: 2 })
    expect(tidyTable({ frozen: -1 })).toBeUndefined()
    expect(tidyTable({ search: true })).toEqual({ search: true })
  })

  it('`pageSize` 取整并夹进 5..200；**等于缺省那个值不抹掉**', () => {
    expect(tidyTable({ pageSize: 20 })).toEqual({ pageSize: 20 })
    expect(tidyTable({ pageSize: 12.4 })).toEqual({ pageSize: 12 })
    expect(tidyTable({ pageSize: 1 })).toEqual({ pageSize: MIN_PAGE_SIZE })
    expect(tidyTable({ pageSize: 9999 })).toEqual({ pageSize: MAX_PAGE_SIZE })
    // 非有限数当没配（与列宽同一条：`JSON.stringify(NaN)` 落成 `null`，协议里是另一种形状）
    expect(tidyTable({ pageSize: Number.NaN })).toBeUndefined()
    // **与 `frozen: 0` 那条不同**：作者写下的 50 是「五十行一页」，不是空操作，留着
    expect(tidyTable({ pageSize: TABLE_PAGE_SIZE })).toEqual({ pageSize: TABLE_PAGE_SIZE })
  })

  it('`height`：`content` 是作者选下的那一档，`fixed` 是缺省不写键（老定义逐字节不变）', () => {
    expect(tidyTable({ height: 'content' })).toEqual({ height: 'content' })
    expect(tidyTable({ height: 'fixed' })).toBeUndefined()
    // `tidyTable` 是白名单：别的键在这里被丢掉，所以 `height` 必须显式列出来
    expect(tidyTable({ height: 'content', pageSize: 20 })).toEqual({ height: 'content', pageSize: 20 })
  })

  it('改一列：取消隐藏之后这一列若没有列宽，整条就消失（那正是「没配过」该有的样子）', () => {
    const table: ReportComponent['table'] = { columns: { 地区: { hidden: true } }, frozen: 1 }
    const shown = setTableColumn(comp(table), '地区', { hidden: false })
    expect(shown.table).toEqual({ frozen: 1 })
    // 有列宽时只摘 `hidden` 那半格
    const kept = setTableColumn(comp({ columns: { 地区: { w: 120, hidden: true } } }), '地区', { hidden: false })
    expect(kept.table).toEqual({ columns: { 地区: { w: 120 } } })
  })

  it('改一列：不动别的列、也不动另外两格', () => {
    const table: ReportComponent['table'] = { columns: { 地区: { w: 120 }, 销售额: { hidden: true } }, frozen: 2, search: true }
    expect(setTableColumn(comp(table), '销售额', { w: 200 }).table).toEqual({
      columns: { 地区: { w: 120 }, 销售额: { hidden: true, w: 200 } },
      frozen: 2,
      search: true,
    })
  })

  it('改一列：第一次量列宽时从「没有这棵树」长出来', () => {
    expect(setTableColumn(comp(undefined), '地区', { w: 120 }).table).toEqual({ columns: { 地区: { w: 120 } } })
  })
})

describe('删组件 / 页面管理', () => {
  it('一页的最后一个组件删不掉（协议要求每页非空）', () => {
    const doc = blank()
    const id = doc.pages[0].components[0].id
    expect(removeComponent(doc, 'p_1', id)).toBe(doc)
  })

  it('页里还有别的组件时才删得掉', () => {
    const r = addComponent(blank(), 'p_1', 'kpi', { fields: FIELDS })!
    const first = r.doc.pages[0].components[0].id
    expect(removeComponent(r.doc, 'p_1', first).pages[0].components).toHaveLength(1)
  })

  it('新增页带一个可编辑的占位文本（空页在协议里不合法）', () => {
    const doc = addPage(blank(), '第 2 页', '从这里开始')!
    expect(doc.pages).toHaveLength(2)
    const page = doc.pages[1]
    expect(page.title).toBe('第 2 页')
    expect(page.components).toHaveLength(1)
    expect(page.components[0].type).toBe('text')
    expect(page.components[0].text).toBe('从这里开始')
    expect(page.id).toBe('p_2')
  })

  it('「新建视图」建的是**同一种页**，只多一个旗标（老定义读写仍然逐字节不变）', () => {
    const view = addPage(blank(), '视图 2', '从这里开始', { drillView: true })!
    // 其余每一格都与 `addPage` 那份逐字相同：id 走同一条生成规则、同样一个占位文本组件
    expect(view.pages[1]).toEqual({ ...addPage(blank(), '视图 2', '从这里开始')!.pages[1], drillView: true })
    // 旗标**只写 true 这一侧**：不建视图时那一格压根不存在（`'drillView' in page` 为假），
    // 所以老定义存回来仍然逐字节相同——「也让它在正文里显示」将来就是把这一格删掉
    expect('drillView' in addPage(blank(), '第 2 页', 'x')!.pages[1]).toBe(false)
    // 视图**不再吃页数上限**（2026-10-09 用户：「正文页和视图都不要限制页数」——从前视图与
    // 正文页共用一个 12 页的池子，现在两边都不封顶）。翻成阳性对照：一路加下去照样加得动。
    let doc = blank()
    for (let i = 1; i < 30; i += 1) doc = addPage(doc, `第 ${i + 1} 页`, 'x', { drillView: true })!
    expect(doc.pages).toHaveLength(30)
    expect(addPage(doc, '还要更多', 'x', { drillView: true })!.pages).toHaveLength(31)
  })

  it('最后一页删不掉', () => {
    const doc = blank()
    expect(removePage(doc, 'p_1')).toBe(doc)
  })

  it('正文的最后一页删不掉——即便**视图页**还在（视图不进正文，不算数）', () => {
    // 总页数是 2，但删掉正文那一页，产物打开就是一片空白：守卫数的是**正文页**，不是总页数。
    // 面板里那颗删除键的 `disabled` 判据（`body.length <= 1`）与这里同一句话。
    const doc = addPage(blank(), '视图 2', 'x', { drillView: true })!
    expect(removePage(doc, 'p_1')).toBe(doc)
    // 视图页自己删得掉：它不占正文那一个名额
    expect(removePage(doc, 'p_2').pages.map((p) => p.id)).toEqual(['p_1'])
  })

  it('正文还有别的页时，两种页都删得掉', () => {
    const doc = addPage(addPage(blank(), '视图 2', 'x', { drillView: true })!, '第 3 页', 'x')!
    expect(removePage(doc, 'p_2').pages.map((p) => p.id)).toEqual(['p_1', 'p_3'])
    expect(removePage(doc, 'p_1').pages.map((p) => p.id)).toEqual(['p_2', 'p_3'])
  })

  it('删掉一页会清掉指向它的下钻步骤（`steps[].view`），**步骤本身留着**', () => {
    const doc = drilled({ from: '地区', to: '城市', how: '抽屉', view: 'p_2' }) // p_2 是视图页，p_1 那张卡片指向它
    const step = removePage(doc, 'p_2').pages[0].components[0].drill!.steps![0]
    // 只少 `view` 那一格：这一步仍是「地区 → 城市、抽屉」，它本身就是作者写下的东西，
    // 而 `view` 指向的那一页没了——留着它会变成一次点不动的下钻（读者点上去没有任何反应）。
    expect(step).toEqual({ from: '地区', to: '城市', how: '抽屉' })
    // 这一步本来就没有 `view`：整条原样不动（`clearViewRefs` 没事可做时返回**同一个数组**）
    const bare = drilled({ from: '地区' })
    expect(removePage(bare, 'p_2').pages[0].components[0].drill!.steps).toEqual([{ from: '地区' }])
  })

  it('删**正文页**走同一条清引用（手写的旧定义也自愈）', () => {
    // `view` 只是「一个页 id」——协议没规定它必须指着视图页，手写的定义里它可能指着正文页。
    // 正文页删除因此跑的是同一段清理，不是「视图页才管」。
    const doc = drilled({ from: '地区', to: '城市', how: '抽屉', view: 'p_3' })
    const next = removePage(doc, 'p_3')
    expect(next.pages.map((p) => p.id)).toEqual(['p_1', 'p_2'])
    expect(next.pages[0].components[0].drill!.steps![0]).toEqual({ from: '地区', to: '城市', how: '抽屉' })
  })

  it('认不出的页 id：原样返回**同一个引用**', () => {
    // 同一个引用而不是等值的新对象：`update` 那边靠它判「有没有真改」，白造一份就是白标一次脏。
    const doc = blank()
    expect(removePage(doc, 'p_9')).toBe(doc)
  })

  it('页数不封顶：一路加下去，没有「到顶了」这一支', () => {
    // 从前这里是「页数到 12 就不再新增」（`addPage` 返回 null）。2026-10-09 用户拍板
    // 「正文页和视图都不要限制页数」，那条上限三层一起撤（这里 / `ReportSettingsModal`
    // 两颗「新建」的置灰判据 / sidecar 的 `TOO_MANY_PAGES`）。
    let doc = blank()
    for (let i = 1; i < 30; i += 1) doc = addPage(doc, `第 ${i + 1} 页`, 'x')!
    expect(doc.pages).toHaveLength(30)
    expect(addPage(doc, '还要更多', 'x')!.pages.map((p) => p.title)).toContain('还要更多')
  })

  it('改名 / 换序，越界不动', () => {
    const doc = addPage(addPage(blank(), 'B', 'x')!, 'C', 'x')!
    expect(renamePage(doc, 'p_2', '乙').pages[1].title).toBe('乙')
    // 拖拽是**移动**：「p_1 拖到 p_3 的位置」= p_1 落到末位，p_2/p_3 顺次前挪。
    expect(reorderPage(doc, 'p_1', 'p_3').pages.map((p) => p.id)).toEqual(['p_2', 'p_3', 'p_1'])
    // 反向同理：p_3 拖到首位。
    expect(reorderPage(doc, 'p_3', 'p_1').pages.map((p) => p.id)).toEqual(['p_3', 'p_1', 'p_2'])
    // 拖回原地 / 认不出的 id：原样返回（同一个引用，`update` 那边才不会白标一次脏）。
    expect(reorderPage(doc, 'p_2', 'p_2')).toBe(doc)
    expect(reorderPage(doc, 'p_1', 'p_9')).toBe(doc)
  })
})

describe('脏判定', () => {
  it('同一份文档不算改过', () => {
    const doc = blank()
    expect(docDirty(doc, JSON.parse(JSON.stringify(doc)))).toBe(false)
  })

  it('动一个字节就算改过', () => {
    const doc = blank()
    expect(docDirty(doc, renamePage(doc, 'p_1', '换了'))).toBe(true)
  })
})

/** 属性面板「同一组里的下拉不重复」那件事（面板本身没有单测——本仓没有 jsdom，规则抽在这里）。 */
describe('组内候选去重', () => {
  const ALL = ['地区', '月份', '销售额']

  it('去掉别的行选走的，保留本行自己的', () => {
    expect(unusedValues(ALL, ['地区'], '月份')).toEqual(['月份', '销售额'])
    // 本行自己选的那个必须在结果里，否则那一下拉会显示成空白
    expect(unusedValues(ALL, ['月份'], '地区')).toEqual(['地区', '销售额'])
  })

  it('别的行没选过就一个不去', () => {
    expect(unusedValues(ALL, [undefined, ''], '地区')).toEqual(ALL)
  })

  it('本行的值不在清单里也留着（存量文档的孤儿列）', () => {
    expect(unusedValues(ALL, ['地区'], '订单日期月')).toEqual(['月份', '销售额', '订单日期月'])
  })

  it('候选里重复的只出一份，且不打乱顺序', () => {
    expect(unusedValues(['月份', '地区', '月份'], [], undefined)).toEqual(['月份', '地区'])
  })

  it('加一行的初值：第一个还没被选走的', () => {
    expect(firstFree(ALL, ['地区'])).toBe('月份')
    expect(firstFree(ALL, ['地区', '月份', '销售额'])).toBe('')   // 全用过了 → 半成品行
  })
})

/** 度量那一组的另一条约束：自定义聚合档「同一列同一个聚合只能来一次」（因为输出列名会撞）。
 *  与上面那张表同一件事——面板没有单测，规则抽在 lib 里。 */
describe('同列聚合去重', () => {
  const sum = (column?: string, alias?: string) => ({ mode: 'agg', agg: 'sum', ...(column ? { column } : {}), ...(alias ? { alias } : {}) })

  it('别的行在同一列上用过的聚合挡掉', () => {
    expect(takenAggsOnSameColumn({ agg: 'avg', column: '金额' }, [sum('金额')])).toEqual(['sum'])
    // 列不一样就不挡：sum(金额) 与 sum(数量) 是两个不同的输出列
    expect(takenAggsOnSameColumn({ agg: 'sum', column: '数量' }, [sum('金额')])).toEqual([])
  })

  it('本行有别名时一个都不挡——输出列名由别名定，同列同聚合是合法的', () => {
    expect(takenAggsOnSameColumn({ agg: 'sum', column: '金额', alias: '销售总额' }, [sum('金额')])).toEqual([])
  })

  it('别行有别名时也不算占位：它占的是那个名字，不是这一列', () => {
    expect(takenAggsOnSameColumn({ agg: 'sum', column: '金额' }, [sum('金额', '销售总额')])).toEqual([])
  })

  it('引用档的行不参与（它的名字来自语义层，与列无关）', () => {
    expect(takenAggsOnSameColumn({ agg: 'sum', column: '金额' }, [{ mode: 'ref', agg: 'sum', column: '金额' }])).toEqual([])
  })

  it('两行都没填列时也算同列：兜底名都是 `sum(*)`，撞在一起', () => {
    expect(takenAggsOnSameColumn({ agg: 'sum' }, [sum()])).toEqual(['sum'])
  })
})

/** 度量那一组的**形状**：面板态 ⇄ 协议里的 `MeasureItem`。
 *
 *  这一组是**修缺陷修出来的**（2026-09-24）：从前 `rowsOfMeasure` 把「没有 `agg` 的对象」读成
 *  `{mode:'agg', agg: undefined}`，于是作者在面板上碰一下度量那一栏，`setRows` 就把每一行重新
 *  序列化，那份手写的 `{ratio:[…]}` 变成 `{agg: undefined}`——保存时 sidecar 报 `BAD_OPERATOR`。
 *  **一份手写的 ratio 报表，在面板上碰一下就存不回去了。**
 *
 *  所以第一条测试就是**往返**：认得出来的条目进去再出来必须逐字节相同，认不出来的一律原样留着。
 *  规矩是一条：**面板呈现不出来的东西，它就不许动**。 */
describe('度量行 ⇄ 协议', () => {
  const ref = (name: string): MeasureRow => ({ mode: 'ref', name, agg: 'sum' })
  const agg = (a: string, column?: string, alias?: string): MeasureRow =>
    ({ mode: 'agg', agg: a, ...(column ? { column } : {}), ...(alias ? { alias } : {}) })

  it('认得出的四种条目往返之后逐字节相同', () => {
    const entries: unknown[] = [
      '销售金额合计',
      { agg: 'count' },                                   // 不带列的 count 是合法写法
      { agg: 'sum', column: '金额', alias: '销售总额' },
      { ratio: [{ agg: 'sum', column: '利润' }, { agg: 'sum', column: '收入' }], alias: '毛利率' },
      // **修缺陷那一条**：一条不带 alias 的手写算式，从前会在这里被改写成 `{agg: undefined}`
      { sub: [{ ref: '毛利' }, { ref: '收入' }] },
      { ratio: [{ sub: [{ agg: 'sum', column: 'A' }, { agg: 'sum', column: 'B' }] },
                { ref: '收入' }], alias: '差额率' },
      // `pct` 是**一元**节点：值那一边直接就是子树对象，不是数组
      { pct: [{ ref: '销售额' }] },
      { pct: [{ sub: [{ ref: '销售额' }, { agg: 'sum', column: '成本' }] }], alias: '差额占比' },
      // 四则里的另外两个（A4）：`add` / `mul` 与 `ratio` / `sub` 是同一种形状的二元键
      { add: [{ ref: '保额' }, { agg: 'sum', column: '保费' }], alias: '保额加保费' },
      { mul: [{ ref: '单价' }, { agg: 'sum', column: '数量' }], alias: '金额' },
    ]
    for (const m of entries) {
      expect(measureOfRow(rowsOfMeasure(m)), JSON.stringify(m)).toEqual(m)
    }
  })

  it('认不出的一律原样留着（`raw` 档存在的全部理由）', () => {
    // 三种「面板解释不了」：未知节点、聚合不是字符串、算式只有一个操作数（`ratio` 要两个）。
    // 它们都**不该被编辑**，但也都不该被丢掉。
    const weird: unknown[] = [
      { funky: 1 },
      { agg: 42, column: '金额' },
      { ratio: [{ agg: 'sum', column: '金额' }] },
      // `pct` 的值必须是**对象**：写成数组/空/null 都不是面板认得的形态（协议那边也会被
      // `_expand` 顶回来），所以它们一根手指都不许碰
      { pct: [{ agg: 'sum', column: '金额' }, { ref: '收入' }] },
      { pct: null },
    ]
    for (const m of weird) {
      const row = rowsOfMeasure(m)
      expect(row.mode, JSON.stringify(m)).toBe('raw')
      expect(measureOfRow(row), JSON.stringify(m)).toEqual(m)
    }
    // 算式的**一个操作数**认不出来时，外层照样是算式、那一边落 `raw`——整棵树原样留得住。
    // （不然「一个看不懂的分支」会让上面那层也变成只读，作者就再也改不动另一个分支了。）
    const half = { ratio: [{ agg: 'sum', column: '金额' }, { funky: 1 }] }
    const row = rowsOfMeasure(half)
    expect(row).toMatchObject({ mode: 'calc', left: { mode: 'agg' }, right: { mode: 'raw' } })
    expect(measureOfRow(row)).toEqual(half)
    // 彻底不成形的（数字 / null / undefined）落成空对象：它在面板里连一行都不该变成可编辑的
    // ——那一行上的每一次编辑都是**编造**。
    for (const bad of [42, null, undefined]) {
      expect(rowsOfMeasure(bad)).toMatchObject({ mode: 'raw', expr: {} })
    }
  })

  it('算式的操作数写得出来也读得回来——`{ref: 指标名}` 不许落进 `raw`', () => {
    // 钉的是 2026-09-25 真机验收 A4 时抓到的那条：`operandOf` 把引用写成 `{ref: X}`，
    // 而 `rowsOfMeasure` 只认裸名字与 `{agg}`——于是**面板自己刚落的两个操作数**当场变成
    // 只读的 `{"ref":"…"}`，作者把一条指标切成「求和 + / 乘积 ×」之后再也没法选操作数。
    // 上面那条往返测试抓不到它：`raw` 原样存回，字节一模一样，坏掉的只是「能不能编辑」。
    const row = rowsOfMeasure({ add: [{ ref: '数量合计' }, { ref: '记录数' }], alias: '求和' })
    expect(row).toMatchObject({
      mode: 'calc', op: 'add',
      left: { mode: 'ref', name: '数量合计' },
      right: { mode: 'ref', name: '记录数' },
      alias: '求和',
    })
    expect(measureOfRow(row)).toEqual({ add: [{ ref: '数量合计' }, { ref: '记录数' }], alias: '求和' })
    // 嵌套那一层也一样：`{pct: {ref: X}}` 的值那一半是个引用
    expect(rowsOfMeasure({ pct: { ref: '销售额' } })).toMatchObject({
      mode: 'calc', op: 'pct', left: { mode: 'ref', name: '销售额' },
    })
    // 与 `agg` 同时出现时**按 `ref` 判**——`_expand` 那边就是 `if "ref" in expr` 先于取 `agg`，
    // 面板必须认同一份先后，否则同一份表达式在两边变成两种意思。
    expect(rowsOfMeasure({ ref: '毛利', agg: 'sum', column: '利润' })).toMatchObject({
      mode: 'ref', name: '毛利',
    })
  })

  it('算式里的操作数一定写成对象——`{ref: 指标名}`，不是裸名字', () => {
    // 这条钉的是一个**在面板上完全看不出来**的坑：`query_dsl._expand` 对操作数的第一条判断
    // 就是「非对象即报错」，裸名字只认在 `measures` 的条目位置上（那里先按字符串查语义层）。
    // 写成裸串的话 `{ratio:["毛利","收入"]}` 会当场 `BAD_FIELD_SHAPE`——而且是**取数时**才炸。
    const row: MeasureRow = {
      mode: 'calc', op: 'ratio', agg: 'sum', alias: '毛利率',
      left: ref('毛利'), right: ref('收入'),
    }
    expect(measureOfRow(row)).toEqual({
      ratio: [{ ref: '毛利' }, { ref: '收入' }], alias: '毛利率',
    })
    // 每个算式的两个操作数都得是**对象**（嵌套的也一样）。裸串在那一层是查不出「引用谁」的：
    // `_expand` 只认 `{ref}` / `{agg,column}` 两种节点。
    const nested: MeasureRow = {
      mode: 'calc', op: 'sub', agg: 'sum',
      left: ref('收入'),
      right: { mode: 'calc', op: 'ratio', agg: 'sum', left: ref('利润'),
               right: { mode: 'calc', op: 'pct', agg: 'sum', left: agg('sum', '成本') } },
    }
    const operands: unknown[] = []
    const walk = (v: unknown) => {
      if (!v || typeof v !== 'object') return
      const o = v as Record<string, unknown>
      // 四个二元键都要走进去（A4 之后是 ratio/sub/add/mul）。**少列一个，那个算子的操作数
      // 就没人检查**——而这一条正是「操作数写成裸串」唯一的防线。
      for (const op of ['ratio', 'sub', 'add', 'mul']) {
        if (Array.isArray(o[op])) {
          for (const side of o[op] as unknown[]) {
            operands.push(side)
            walk(side)
          }
        }
      }
      // `pct` 是一元：它的操作数**不是数组**，直接就是那个子树对象。这一支也得走进去——
      // 不然「占比的操作数写成了裸串」这种错在面板上看不出来（取数时才炸）。
      if (o.pct && typeof o.pct === 'object') {
        operands.push(o.pct)
        walk(o.pct)
      }
    }
    walk(measureOfRow(nested))
    expect(operands.length, '一个操作数都没走到').toBe(5)
    for (const side of operands) {
      expect(typeof side, `操作数写成了 ${JSON.stringify(side)}`).toBe('object')
      expect(['ref', 'agg', 'ratio', 'sub', 'add', 'mul', 'pct']).toContain(Object.keys(side as object)[0])
    }
  })

  it('`alias` 只写在条目这一层，操作数一个都不带（别名属于输出列）', () => {
    const row: MeasureRow = {
      mode: 'calc', op: 'ratio', agg: 'sum', alias: '毛利率',
      left: { mode: 'ref', name: '利润', agg: 'sum', alias: '这个别名不该进协议' },
      right: agg('sum', '收入', '这个也是'),
    }
    const out = measureOfRow(row) as { ratio: Record<string, unknown>[]; alias?: string }
    expect(out.alias).toBe('毛利率')
    for (const side of out.ratio) expect(side.alias).toBeUndefined()
  })

  it('`exprLabel`：引用念名字、聚合念 `agg(列)`、算式念「左 算子 右」', () => {
    expect(exprLabel(ref('销售金额合计'))).toBe('销售金额合计')
    expect(exprLabel(agg('sum', '金额'))).toBe('sum(金额)')
    expect(exprLabel(agg('count'))).toBe('count(*)')
    expect(exprLabel(agg('sum', '金额', '销售总额'))).toBe('销售总额')
    const calc = (op: BinOp): MeasureRow =>
      ({ mode: 'calc', op, agg: 'sum', left: ref('A'), right: agg('sum', 'B') })
    expect(exprLabel(calc('ratio'))).toBe('A÷sum(B)')
    expect(exprLabel(calc('sub'))).toBe('A−sum(B)')
    // 四则里另外两个（A4）：符号与键一一对应，`Record<BinOp, string>` 保证加一个算子就得
    // 在这儿补一个符号（漏了编译不过，而不是悄悄念成 `÷`）
    expect(exprLabel(calc('add'))).toBe('A+sum(B)')
    expect(exprLabel(calc('mul'))).toBe('A×sum(B)')
    // 一元节点念「××占比」：右边那一半对 `pct` 不存在，念出来不该是一个空算子
    expect(exprLabel(calc('pct'))).toBe('A占比')
    expect(exprLabel({ mode: 'calc', op: 'pct', agg: 'sum', left: { mode: 'ref', name: '', agg: 'sum' } })).toBe('占比')
    // `raw` 只有它自己带的别名可念；没有就是空（面板那边会退回 placeholder）
    expect(exprLabel(rowsOfMeasure({ funky: 1 }))).toBe('')
    expect(exprLabel(rowsOfMeasure({ funky: 1, alias: '谁知道' }))).toBe('谁知道')
  })

  it('换到算式那一档：两个操作数各取一个**还没被用掉的**指标，名字先拼一个', () => {
    const NAMES = ['销售额', '订单数']
    const row = switchMode('ratio', NAMES, [])
    expect(row).toMatchObject({ mode: 'calc', op: 'ratio' })
    expect([row.left?.name, row.right?.name]).toEqual(['销售额', '订单数'])
    // 别名跟着拼出来（作者可以改），而不是空着——空着的话面板上那一行没有名字
    expect(row.alias).toBe('销售额÷订单数')
    // 全被占光了：两个操作数都空着（半成品行），不硬塞一个重复的名字
    expect(switchMode('sub', NAMES, NAMES)).toMatchObject({ left: { name: '' }, right: { name: '' } })
    expect(switchMode('ref', NAMES, NAMES).name).toBe('')
    expect(switchMode('agg', NAMES, NAMES)).toEqual({ mode: 'agg', agg: 'sum' })
    // 一元那一档只落**左边一个**操作数，右边不写（写了 `operandOf` 也不会读它）
    const pct = switchMode('pct', NAMES, [])
    expect(pct).toMatchObject({ mode: 'calc', op: 'pct', left: { name: '销售额' } })
    expect(pct.right).toBeUndefined()
    expect(pct.alias).toBe('销售额占比')
    expect(measureOfRow(pct)).toEqual({ pct: { ref: '销售额' }, alias: '销售额占比' })
    // A4 那两个算子与 ratio/sub 同一档：名字按「左 符号 右」拼，节点键就是那个算子
    const add = switchMode('add', NAMES, [])
    expect(add.alias).toBe('销售额+订单数')
    expect(measureOfRow(add)).toEqual({ add: [{ ref: '销售额' }, { ref: '订单数' }], alias: '销售额+订单数' })
    const mul = switchMode('mul', NAMES, [])
    expect(mul.alias).toBe('销售额×订单数')
    expect(measureOfRow(mul)).toEqual({ mul: [{ ref: '销售额' }, { ref: '订单数' }], alias: '销售额×订单数' })
  })

  it('改一个操作数时别名跟着走——但只在这条别名**没被作者改过**的时候', () => {
    const row = switchMode('ratio', ['销售额', '订单数'], [])
    const renamed = setOperand(row, 'left', { mode: 'ref', name: '订单数', agg: 'sum' })
    expect(renamed.alias).toBe('订单数÷订单数')      // 跟着走

    const mine = { ...row, alias: '我自己起的' }
    expect(setOperand(mine, 'left', { mode: 'ref', name: '订单数', agg: 'sum' }).alias).toBe('我自己起的')
  })
})

describe('窗口容器', () => {
  /** 一份起手报表，再加两张卡凑够三张（`starterReport` 只落一张表） */
  function three(): { doc: ReportDoc; ids: string[] } {
    let doc = blank()
    for (let i = 0; i < 2; i += 1) doc = addComponent(doc, 'p_1', 'kpi', { fields: FIELDS })!.doc
    return { doc, ids: doc.pages[0].components.map((c) => c.id) }
  }

  /** 手摆一张卡（上限那条要几十张，走 `addComponent` 摆不满一页） */
  const card = (id: string, x: number, y: number): ReportComponent =>
    ({ id, type: 'kpi', layout: { x, y, w: 3, h: 2 }, data: { query: {} } }) as ReportComponent

  /** 一张页、一批手摆的卡——版式完全由用例说了算，不受 `freeSlot` 摆布 */
  const board = (comps: ReportComponent[]): ReportDoc => ({
    version: '1.0',
    report: { name: 'x' },
    dataSources: [],
    pages: [{ id: 'p_1', title: '概览', components: comps }],
  })

  const compOf = (doc: ReportDoc, id: string) => doc.pages[0].components.find((c) => c.id === id)!
  const idsOf = (doc: ReportDoc) => doc.pages[0].components.map((c) => c.id)
  const built = (r: { doc: ReportDoc; panelId: string } | { issue: PanelIssue }) => {
    expect('doc' in r).toBe(true)
    return r as { doc: ReportDoc; panelId: string }
  }

  it('建窗口：矩形就是作者给的那一个，卡片一个都不动、归属现算', () => {
    const d = board([card('a', 0, 1), card('b', 3, 1)])
    const r = built(addPanel(d, 'p_1', { x: 0, y: 0, w: 6, h: 3 }, '华东'))
    expect(compOf(r.doc, r.panelId).type).toBe('panel')
    expect(compOf(r.doc, r.panelId).layout).toEqual({ x: 0, y: 0, w: 6, h: 3 })
    expect(compOf(r.doc, r.panelId).panel).toEqual({ title: '华东' })
    // 卡片原位不动——框是作者摆的一件东西，不是从卡片算出来的
    expect(r.doc.pages[0].components.slice(0, 2)).toEqual(d.pages[0].components)
  })

  it('title 缺省（含全空白）不写这个键，连 panel 一起不落', () => {
    const d = board([card('a', 0, 1)])
    // **按返回的 `panelId` 找，不写死 `p_1`**（2026-09-25）：`p_` 这个前缀页与窗口共用，
    // 新窗口从这一轮起按整份文档的 id 取名（页 `p_1` 在 ⇒ 它拿 `p_2`）。
    const one = built(addPanel(d, 'p_1', { x: 0, y: 0, w: 6, h: 3 }))
    expect('panel' in compOf(one.doc, one.panelId)).toBe(false)
    const two = built(addPanel(d, 'p_1', { x: 0, y: 0, w: 6, h: 3 }, '   '))
    expect('panel' in compOf(two.doc, two.panelId)).toBe(false)
    expect(one.panelId).not.toBe('p_1')
  })

  it('框出界 / 太矮 → 两种不同的拒（文案也不一样）', () => {
    const d = board([card('a', 0, 1)])
    expect(addPanel(d, 'p_1', { x: 0, y: -1, w: 6, h: 3 })).toEqual({ issue: 'NO_ROOM' })
    expect(addPanel(d, 'p_1', { x: 10, y: 0, w: 6, h: 3 })).toEqual({ issue: 'NO_ROOM' })
    expect(addPanel(d, 'p_1', { x: 0, y: 0, w: 6, h: 22 })).toEqual({ issue: 'NO_ROOM' })
    // 高 1 行 = 标题栏吃完就什么都不剩
    expect(addPanel(d, 'p_1', { x: 0, y: 0, w: 6, h: 1 })).toEqual({ issue: 'TOO_SHALLOW' })
  })

  it('卡「半进半出」→ 拒；整个罩住 → 收成子卡（不改归属，因为归属本来就是现算的）', () => {
    // 内容区 0..6 列 × 1..3 行；卡在 2..4 行 → 跨在框的下边上
    expect(addPanel(board([card('a', 0, 2)]), 'p_1', { x: 0, y: 0, w: 6, h: 3 })).toEqual({ issue: 'PARTIAL_OVERLAP' })
    // 同一张卡往上一行就整个落在内容区里了
    expect('doc' in addPanel(board([card('a', 0, 1)]), 'p_1', { x: 0, y: 0, w: 6, h: 3 })).toBe(true)
  })

  it('同一个矩形上再建一个 → DUPLICATE（别叠两层框）', () => {
    const once = built(addPanel(board([card('a', 0, 1)]), 'p_1', { x: 0, y: 0, w: 6, h: 3 })).doc
    expect(addPanel(once, 'p_1', { x: 0, y: 0, w: 6, h: 3 })).toEqual({ issue: 'DUPLICATE' })
  })

  it('框套框：整个落在内容区里就放行，到第 9 层才 TOO_DEEP', () => {
    // **层数上限 D3 从 2 提到 8**（`docs/REPORT-D3-NESTED-LAYOUT-PLAN.md` §3.4）。构造是让每层
    // 正好铺满上一层的内容区：第 k 层是 `y = k-1, h = 12-k`，它的内容区因此恒为 `y = k..11`，
    // 而第 k+1 层的矩形正好是 `y = k..11`。于是 8 层一路放行。
    let doc = board([])
    for (let k = 1; k <= MAX_PANEL_DEPTH; k += 1) {
      doc = built(addPanel(doc, 'p_1', { x: 0, y: k - 1, w: 12, h: 12 - k })).doc
    }
    expect(doc.pages[0].components).toHaveLength(MAX_PANEL_DEPTH)
    // 第 9 层同样落得进第 8 层的内容区里——几何没问题，**是层数超了**
    expect(addPanel(doc, 'p_1', { x: 0, y: MAX_PANEL_DEPTH, w: 12, h: 12 - MAX_PANEL_DEPTH - 1 }))
      .toEqual({ issue: 'TOO_DEEP' })
  })

  it('超过 20 个窗口 → TOO_MANY（**只有「一页几个框」这一条**了：组件总数那条上限 2026-09-26 删了）', () => {
    let doc = board([card('a', 0, 50)])
    for (let i = 0; i < MAX_PANELS; i += 1) {
      doc = built(addPanel(doc, 'p_1', { x: 0, y: i * 2, w: 12, h: 2 })).doc
    }
    expect(addPanel(doc, 'p_1', { x: 0, y: 41, w: 12, h: 2 })).toEqual({ issue: 'TOO_MANY' })
  })

  it('面板磁贴那条路也过窗口校验（不是绕开它直接落一张卡）', () => {
    const r = built(addPanelAt(blank(), 'p_1'))
    const made = compOf(r.doc, r.panelId)
    expect(made.type).toBe('panel')
    expect(made.layout.h).toBeGreaterThan(PANEL_HEADER_ROWS_DEFAULT)
    // 建出来就是干净的：收口过一遍原样返回
    expect(normalizePanels(r.doc)).toBe(r.doc)
  })

  it('「选中几张卡 → 新建窗口」：标题栏把这一批卡整体压下一行，主入口在一份刚建好的报表上也走得通', () => {
    const { doc, ids } = three()
    // 起手报表整页都摆在第 0 行（`freeSlot` 从上往下扫）——外接矩形往上加标题栏会算出负的 y
    expect(doc.pages[0].components.every((c) => c.layout.y === 0)).toBe(true)
    const chosen = doc.pages[0].components.slice(1)
    const left = Math.min(...chosen.map((c) => c.layout.x))
    const right = Math.max(...chosen.map((c) => c.layout.x + c.layout.w))
    const bottom = Math.max(...chosen.map((c) => c.layout.y + c.layout.h))
    const r = built(wrapPanel(doc, 'p_1', chosen.map((c) => c.id), IMAGE_CONTENT_W))
    expect(compOf(r.doc, r.panelId).layout).toEqual({ x: left, y: 0, w: right - left, h: bottom + 1 })
    /** **选中的那几张同时变成它的声明子卡**（2026-09-25）：坐标从「页绝对」折成「相对内容区」，
     *  于是窗口的 `pad` / 行距对它们生效。从前只摆版式、不写关系——它们还是页级组件，
     *  按页的格摆，量出来四边距全是 0（用户：「窗口内容区的四周边距还没有统一」）。 */
    // **按集合比**：收编走的是 `reparent` → `adoptPlan`（把这一层整批切过来），
    // 它给的次序是它自己那条几何/文档扫出来的，不是「我传进去的次序」。
    expect([...(compOf(r.doc, r.panelId) as { children?: string[] }).children!].sort())
      .toEqual(chosen.map((c) => c.id).sort())
    const rows = bottom + 1 - PANEL_HEADER_ROWS_DEFAULT
    for (const c of chosen) {
      const L = compOf(r.doc, c.id).layout
      expect(L.x).toBeGreaterThanOrEqual(0)
      expect(L.x + L.w).toBeLessThanOrEqual(12)
      expect(L.y).toBeGreaterThanOrEqual(0)
      expect(L.y + L.h).toBeLessThanOrEqual(rows)
    }
    // 没选中的那张一个字没动（仍在页级、坐标没折）
    expect(compOf(r.doc, ids[0]).layout).toEqual(doc.pages[0].components[0].layout)
  })

  it('挪不动就拒（下移会撞上别人的卡），绝不静默乱放', () => {
    expect(wrapPanel(board([card('a', 0, 0), card('b', 0, 2)]), 'p_1', ['a'], IMAGE_CONTENT_W)).toEqual({ issue: 'NO_ROOM' })
  })

  it('一张都没选 / 只选了窗口本身 → NO_ROOM（界面据此不给这个入口）', () => {
    expect(wrapPanel(blank(), 'p_1', [], IMAGE_CONTENT_W)).toEqual({ issue: 'NO_ROOM' })
    const made = built(addPanel(board([card('a', 0, 1)]), 'p_1', { x: 0, y: 0, w: 6, h: 3 })).doc
    // 窗口型的选中项不进这批搬运工：子卡坐标是页绝对的，挪框等于把它们拆散
    expect(wrapPanel(made, 'p_1', [made.pages[0].components[1].id], IMAGE_CONTENT_W)).toEqual({ issue: 'NO_ROOM' })
  })

  it('本来被别的窗口装着的卡：挪完还在那个框的内容区里才放行', () => {
    // 外框 6..12 列、0..3 行 → 内容区 6..12 × 1..3；卡只占内容区最上面那一行
    const base = board([card('free', 0, 0), card('in', 6, 1)])
    const outer = built(addPanel(base, 'p_1', { x: 6, y: 0, w: 6, h: 3 })).doc
    // 下移一行后那张卡整个落到框外了 → 它会静默地不再算子卡，宁可拒
    expect(wrapPanel(outer, 'p_1', ['free', 'in'], IMAGE_CONTENT_W)).toEqual({ issue: 'NO_ROOM' })
  })

  it('改窗口（浅合并一层）：`patch` 里显式给 undefined = 删掉这个键', () => {
    const { doc: made, panelId } = built(addPanel(board([card('a', 0, 1)]), 'p_1', { x: 0, y: 0, w: 6, h: 3 }, '华东'))
    expect(compOf(patchPanel(made, panelId, { title: '华南' }), panelId).panel).toEqual({ title: '华南' })
    expect(compOf(patchPanel(made, panelId, { title: undefined }), panelId).panel).toBeUndefined()
    // 认不出的窗口 id 一字不动（与 `patchComponent` 同款：都返回新对象，按值相等论）
    expect(patchPanel(made, 'p_nope', { title: 'x' })).toEqual(made)
  })

  it('窗口的样子：只写非缺省那一侧', () => {
    const { doc: made, panelId } = built(addPanel(board([card('a', 0, 1)]), 'p_1', { x: 0, y: 0, w: 6, h: 3 }))
    const off = setPanelStyle(made, panelId, { fill: false, border: false })
    expect(compOf(off, panelId).panel).toEqual({ fill: false, border: false })
    // 再打开 → 键消失（回到缺省那一侧）
    expect(compOf(setPanelStyle(off, panelId, { fill: true, border: true }), panelId).panel).toBeUndefined()
  })

  it('标题栏行数 / 内边距：等于缺省不落键，改过就落；都回缺省时连 panel 键一起删掉', () => {
    const { doc: made, panelId } = built(addPanel(board([card('a', 0, 1)]), 'p_1', { x: 0, y: 0, w: 6, h: 3 }))
    const defaults = setPanelStyle(made, panelId, { pad: PANEL_PAD_DEFAULT, headerRows: PANEL_HEADER_ROWS_DEFAULT })
    expect(compOf(defaults, panelId).panel).toBeUndefined()
    const wide = setPanelStyle(made, panelId, { pad: 18, headerRows: 2 })
    expect(compOf(wide, panelId).panel).toEqual({ pad: 18, headerRows: 2 })
    // 底色关着、再把内边距与行数拨回缺省 → 整个 panel 键消失（不留空壳对象）
    const both = setPanelStyle(setPanelStyle(setPanelStyle(made, panelId, { fill: false }), panelId, { pad: PANEL_PAD_DEFAULT }), panelId, { headerRows: PANEL_HEADER_ROWS_DEFAULT })
    expect(compOf(both, panelId).panel).toEqual({ fill: false })
    // 认不出的窗口 id 一字不动
    expect(setPanelStyle(made, 'p_nope', { pad: 0 })).toEqual(made)
  })

  it('标题栏筛选器（`panel.filters`）：**数组得单独认**，否则「一条都不摆」永远拨不回去', () => {
    const { doc: made, panelId } = built(addPanel(board([card('a', 0, 1)]), 'p_1', { x: 0, y: 0, w: 6, h: 3 }))
    const two = setPanelStyle(made, panelId, { filters: ['f1', 'f2'] })
    expect(compOf(two, panelId).panel).toEqual({ filters: ['f1', 'f2'] })
    // **这一条就是那个坑**：`setPanelStyle` 那条兜底判的是 `v !== false`（「只写 false 那一侧」，
    // 给 `fill` / `border` 那两颗开关用的），而数组恒不等于 false ⇒ 不单独认 `filters` 的话，
    // 空数组会被当成「非缺省」原样存回去，于是标题栏上那几条**永远摘不掉**（面板上那条多选
    // 看着能清、一松手又回来了）。
    expect(compOf(setPanelStyle(two, panelId, { filters: [] }), panelId).panel).toBeUndefined()
    expect(compOf(setPanelStyle(two, panelId, { filters: undefined }), panelId).panel).toBeUndefined()
    // 与别的键共存：摘掉筛选器只删这一个键，不连带 `panel` 整棵
    const mixed = setPanelStyle(setPanelStyle(made, panelId, { title: '华东', filters: ['f1'] }), panelId, { filters: [] })
    expect(compOf(mixed, panelId).panel).toEqual({ title: '华东' })
    // 认不出的窗口 id 一字不动
    expect(setPanelStyle(made, 'p_nope', { filters: ['f1'] })).toEqual(made)
  })

  it('删窗口 = 连框里的卡片一起删（确认弹窗在界面上，这里只管删干净）', () => {
    // 内容区 0..6 × 1..3：a(0..3) 与 b(3..6) 都在里面，c 在外面
    const { doc: made, panelId } = built(addPanel(board([card('a', 0, 1), card('b', 3, 1), card('c', 0, 5)]), 'p_1', { x: 0, y: 0, w: 6, h: 3 }))
    expect(idsOf(removePanel(made, 'p_1', panelId))).toEqual(['c'])
    // 认不出的窗口 id 一字不动
    expect(removePanel(made, 'p_1', 'p_nope')).toEqual(made)
  })

  it('删窗口会删空这一页时原样返回（「一页至少留一个」是结构约束）', () => {
    const { doc: made, panelId } = built(addPanel(board([card('a', 0, 1), card('b', 3, 1)]), 'p_1', { x: 0, y: 0, w: 6, h: 3 }))
    expect(removePanel(made, 'p_1', panelId)).toBe(made)
  })

  it('收口：坏形状在落盘前收干净（非 panel 类型上的 panel 键、内容区不剩一行的窗口）', () => {
    const dirty = board([
      { ...card('a', 0, 1), panel: { title: '长错了地方' } } as ReportComponent,
      { id: 'p_bad', type: 'panel', layout: { x: 0, y: 20, w: 6, h: 1 }, panel: { headerRows: 1 } },
      { id: 'p_ok', type: 'panel', layout: { x: 0, y: 30, w: 6, h: 3 } },
    ])
    const clean = normalizePanels(dirty)
    expect(idsOf(clean)).toEqual(['a', 'p_ok'])
    expect('panel' in compOf(clean, 'a')).toBe(false)
  })

  it('没有窗口的文档过一遍收口**逐字节不变**（读进来再写出去要一样）', () => {
    const d = blank()
    expect(normalizePanels(d)).toBe(d)
    const gone = removeComponent(d, 'p_1', d.pages[0].components[0].id)
    expect(JSON.stringify(normalizePanels(gone))).toBe(JSON.stringify(gone))
    expect(JSON.stringify(gone).includes('"panel"')).toBe(false)
  })

  it('收口**不修几何**（部分重叠、层数超限）：修法只有「丢掉谁」，丢谁都不对', () => {
    const overlap = board([
      { id: 'p_1', type: 'panel', layout: { x: 0, y: 0, w: 6, h: 3 } },
      { id: 'p_2', type: 'panel', layout: { x: 3, y: 1, w: 6, h: 3 }, panel: { title: '半叠着' } },
    ])
    expect(normalizePanels(overlap)).toBe(overlap)
  })

  it('收口：超过 20 个窗口，多出来的丢掉（按文档序留前 20 个）', () => {
    const panels = Array.from({ length: MAX_PANELS + 5 }, (_, i): ReportComponent =>
      ({ id: `p_${i}`, type: 'panel', layout: { x: 0, y: i * 2, w: 12, h: 2 } }))
    const clean = normalizePanels(board(panels))
    expect(clean.pages[0].components.map((c) => c.id)).toEqual(panels.slice(0, MAX_PANELS).map((c) => c.id))
  })
})

/** `PanelIssue` 那六个码的文案。
 *
 *  两处提示（`ReportDesigner.tsx:1317` 建完窗口 / `:1513` 放下卡片）都是
 *  `t(\`ai.report.design.panels.issue.${code}\`)`——**不给 `defaultValue`**，所以语言包里漏一个码，
 *  用户看到的就是键名本身。而这几个码偏偏是最不容易被人工走到的分支（要放不下才弹一次），
 *  对比卡与窗口各漏过一次 palette 键，同一个形态。
 *  名单从 `report-design.ts` 那个联合类型里读：**加一个码而没补文案，这条会红**。
 *  两份语言包都要有——内置那份管首次启动，api 种子那份管运行时拉的文案。 */
describe('窗口那几个失败码都有文案', () => {
  const codes = (() => {
    const m = /export type PanelIssue =([^\n]+)/.exec(
      readFileSync(new URL('./report-design.ts', import.meta.url), 'utf8'),
    )
    expect(m, 'report-design.ts 里找不到 PanelIssue 那个联合类型').toBeTruthy()
    return [...m![1].matchAll(/'([A-Z_]+)'/g)].map((x) => x[1])
  })()

  it('联合类型里真的读到了码（不然下面那条是空转）', () => {
    expect(codes).toContain('NO_ROOM')
    expect(codes.length).toBeGreaterThanOrEqual(6)
  })

  it('每个码在两份语言包里都有整句文案', () => {
    const locales = [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]
    for (const url of locales) {
      const issue = JSON.parse(readFileSync(url, 'utf8'))?.ai?.report?.design?.panels?.issue as Record<string, string>
      expect(issue, url.pathname).toBeTruthy()
      for (const code of codes) {
        // 「有没有」与「是不是一句人话」一起判：占位成键名的样子也算漏
        expect(issue[code], `${url.pathname} 缺 panels.issue.${code}`).toBeTruthy()
        expect(issue[code], `${url.pathname} 的 panels.issue.${code} 像是键名`).not.toContain('panels.issue')
      }
    }
  })
})

/** 日期格式（A5）的两处对外契约：候选列怎么挑、五档标签在两份语言包里都在。
 *
 *  这两条都不是「实现对不对」而是「接得上接不上」——`outputDateColumns` 是面板唯一一处判
 *  「这一列能不能配日期格式」，判错的表现分别是「选不到」与「选得到却存不进去」。 */
describe('日期格式（A5）：候选列与标签', () => {
  it('候选只取 `dateLike` 为真的那些列（维度/度量都不看——判据是值的形态，不是角色）', () => {
    const result = {
      columns: [
        { name: '订单日期月', role: 'dimension' as const, dateLike: true },
        { name: '区域', role: 'dimension' as const },
        { name: '金额', role: 'measure' as const },
        // 一个「看着像日期」的度量列：判据是 sidecar 给的 `dateLike`，不是列名，所以它照样在候选里
        { name: '首次成交日', role: 'measure' as const, dateLike: true },
      ],
    }
    expect(outputDateColumns(result)).toEqual(['订单日期月', '首次成交日'])
  })

  it('没取过数（或结果里没有 columns）时是空清单，不是报错', () => {
    expect(outputDateColumns(undefined)).toEqual([])
    expect(outputDateColumns({})).toEqual([])
    // 老 sidecar / 老缓存回来的结果里没有 `dateLike` 这个键 —— 一律当「不是日期列」，
    // 面板那节于是空着（而不是拿一列普通维度当日期列印出一堆原值）
    expect(outputDateColumns({ columns: [{ name: '区域', role: 'dimension' }] })).toEqual([])
  })

  it('五个档位的标签在两份语言包里都有，且不是键名冒充', () => {
    const locales = [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]
    for (const url of locales) {
      const labels = JSON.parse(readFileSync(url, 'utf8'))?.ai?.report?.design?.dateFormat as Record<string, string>
      expect(labels, url.pathname).toBeTruthy()
      for (const p of DATE_PATTERNS) {
        expect(labels[p], `${url.pathname} 缺 design.dateFormat.${p}`).toBeTruthy()
        expect(labels[p], `${url.pathname} 的 design.dateFormat.${p} 像是键名`).not.toContain('dateFormat.')
      }
    }
  })
})

/** 分桶（A4）：维度行上那一个 `bin`。
 *
 *  这一组钉的是**面板拼出来的那一份**——协议那一侧（分界点严格升序、桶数上限、
 *  正好等于分界点归上一档、空值自成一档）由 sidecar 的 spec 逐条钉着，这里只管
 *  「面板给出去的东西拼得对不对」：桶名个数是不是正好比分界点多一个（少一个就
 *  `BAD_BIN`，而那是**存不下去**的），以及作者改过的名字有没有被悄悄抹掉。 */
describe('分桶（A4）：桶名与合法性', () => {
  it('缺省桶名按分界点拼：`<200` / `200–500` / `≥500`', () => {
    expect(defaultBinLabels([200, 500])).toEqual(['<200', '200–500', '≥500'])
    expect(defaultBinLabels([0])).toEqual(['<0', '≥0'])
    // 一个分界点都没有时也给得出**一个**名字（协议上分界点至少要一个，这一档只是兜住
    // 面板刚打开的那一瞬间，不让那一格是个空白）
    expect(defaultBinLabels([])).toEqual(['全部'])
  })

  it('加/删分界点之后桶名个数跟着对齐，**改过的名字按位置留着**', () => {
    // 加一个分界点：原有的两个名字按位置留下，末尾补一个新的
    expect(padBinLabels([200, 500, 800], ['小额', '中额', '大额']))
      .toEqual(['小额', '中额', '大额', '≥800'])
    // 删掉一个分界点：多出来的名字丢掉，长度自动回到 edges+1。**按位置留**的代价就在这一行
    // ——`中额` 现在挂在 `≥200` 那一档上（往中间插/删分界点时右边的名字会平移一格）。
    // 不改成「按新分界点整片重生成」是因为那样会把作者打的名字全抹掉，而改分界点是常事。
    expect(padBinLabels([200], ['小额', '中额', '大额'])).toEqual(['小额', '中额'])
    // 没改过名字（undefined）：整排都是缺省
    expect(padBinLabels([200, 500], undefined)).toEqual(['<200', '200–500', '≥500'])
    // 空串当作没填（作者把名字清空之后该看到缺省名，而不是一格空白）
    expect(padBinLabels([200], ['', ''])).toEqual(['<200', '≥200'])
  })

  it('`binComplete`：协议那两条硬要求（至少一个分界点、桶名比分界点多一个）', () => {
    expect(binComplete({ edges: [200], labels: ['<200', '≥200'] })).toBe(true)
    expect(binComplete({ edges: [], labels: ['全部'] })).toBe(false)          // 一个分界点都没有
    expect(binComplete({ edges: [200, 500], labels: ['a', 'b'] })).toBe(false) // 桶名少一个 → BAD_BIN
    expect(binComplete(undefined)).toBe(false)
  })

  it('十个键在两份语言包里都有，且不是键名冒充（三处同改那条纪律）', () => {
    // 「三处」= 组件里的 `defaultValue`、客户端这份语言包、API 的 seed。这里守后两份：
    // 少一处的话中文界面靠 defaultValue 还看得过去，别的语言那边看到的就是一枚键名。
    const keys = ['bin', 'binCount', 'binHint', 'binEmpty', 'binEdges', 'binLabels',
                  'binAddEdge', 'binRemoveEdge', 'binOff', 'measureAdd', 'measureMul']
    const locales = [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]
    for (const url of locales) {
      const panel = JSON.parse(readFileSync(url, 'utf8'))?.ai?.report?.design?.panel as Record<string, string>
      expect(panel, url.pathname).toBeTruthy()
      for (const k of keys) {
        expect(panel[k], `${url.pathname} 缺 design.panel.${k}`).toBeTruthy()
        expect(panel[k], `${url.pathname} 的 design.panel.${k} 像是键名`).not.toContain('panel.')
      }
    }
  })
})

/** 「点一格跳到哪儿」那一栏的写回规则（D2.5）。**面板本身没有单测**（本仓没有 jsdom），
 *  规则抽在 `setJumpTarget` / `setJumpParamField` 里，这里守三件事：
 *  **与 `onClick` 互斥**（sidecar 的 `JUMP_WITH_ON_CLICK` 是硬错，面板不能写出一份存不下的定义）、
 *  **撤掉跳转时把交出去的那一档还回来**（不然作者点错一次就丢了一条配置，而屏幕上什么也不说）、
 *  **`param` 只动自己那一个键**（`sources` 是 AI 或手写写下的，不归这颗控件管）。 */
/** **逐级点法**的读写（2026-09-25，用户：「点一格的四项只能在顶级，优化一下，让每一级都可以支持
 *  这些选项」）。面板本身没有单测（本仓没有 jsdom），所以规则抽在 `stepChoiceOf` /
 *  `withStepChoice` / `adoptStepActs` / `setStepJumpField` 里，这里守四件事：
 *  **八档读得出来**、**换档把不该留的键清干净**（sidecar 那两条硬错 `STEP_ACT_WITH_HOW` /
 *  `STEP_JUMP_UNUSED`——面板是唯一写这些键的地方，留着的症状是「换个档就保存不上了」）、
 *  **懒展开摊的正是每一级的有效值**（不然改一级、别的级的行为会跟着变）、**键序恒定**
 *  （定义序列化按插入序走，顺序一变 `docDirty` 永远为真、保存键一直亮着）。 */
describe('逐级点法：读写（`stepChoiceOf` / `withStepChoice` / `adoptStepActs`）', () => {
  const step = (over: Partial<DrillStepSpec> = {}): DrillStepSpec => ({ from: '地区', to: '城市', ...over })

  it('八档读得出来：`act` 优先，其次 `how`，都没有就是「换到下一级」', () => {
    expect(stepChoiceOf(step())).toBe('原位')
    expect(stepChoiceOf(step({ how: '抽屉' }))).toBe('抽屉')
    expect(stepChoiceOf(step({ act: 'narrow' }))).toBe('narrow')
    // **末级没有那一步**时也回 `原位`——它在末级读作「不打开」
    expect(stepChoiceOf(undefined)).toBe('原位')
  })

  it('换到「不往下钻」那三档：容器那几样一并清掉（`STEP_ACT_WITH_HOW`）', () => {
    const box = step({ how: '抽屉', view: 'p_v', members: ['c_2'] })
    for (const act of ['narrow', 'select'] as const) {
      expect(withStepChoice(box, act)).toEqual({ from: '地区', to: '城市', act })
    }
    // 「跳到某一页」的目标由调用方给（面板那边是卡片级那份、或者第一个正文页）
    expect(withStepChoice(box, 'jump', { to: 'p2' })).toEqual({ from: '地区', to: '城市', act: 'jump', jump: { to: 'p2' } })
  })

  it('换回「往下钻」：`act` / `jump` 一并清掉（`STEP_JUMP_UNUSED`）', () => {
    const j = step({ act: 'jump', jump: { to: 'p2' } })
    expect(withStepChoice(j, '原位')).toEqual({ from: '地区', to: '城市' })
    expect(withStepChoice(j, '抽屉')).toEqual({ from: '地区', to: '城市', how: '抽屉' })
  })

  it('换「壳」：新壳不认的键不跟着走；`结束` 什么都不留', () => {
    const drawer = step({ how: '抽屉', view: 'p_v', members: ['c_2'] })
    // 抽屉 → 弹窗：`view` 留着（两种壳都认 `view`），`members` 落掉（只有抽屉认）
    expect(withStepChoice(drawer, '弹窗')).toEqual({ from: '地区', to: '城市', how: '弹窗', view: 'p_v' })
    expect(withStepChoice(drawer, '结束')).toEqual({ from: '地区', to: '城市', how: '结束' })
  })

  it('那一步自己那份 `jump` 优先于卡片级带过来的（`carried` 只是兜底）', () => {
    expect(withStepChoice(step({ act: 'jump', jump: { to: 'p3' } }), 'jump', { to: 'p2' }).jump).toEqual({ to: 'p3' })
  })

  it('懒展开：把每一级的**有效**值摊到自己身上，drill 那几级不写键', () => {
    const steps = [step({ from: '地区' }), step({ from: '城市', act: 'select' })]
    // 卡片级是 narrow → 第一级显式写上 narrow；第二级**保持它自己那份**（select，同一个引用）
    const out = adoptStepActs(steps, { onClick: 'narrow' } as ReportComponent)
    expect(out[0]).toEqual({ from: '地区', to: '城市', act: 'narrow' })
    expect(out[1]).toBe(steps[1])
    // 卡片级什么都没写 → 原样返回**同一个引用**（绝大多数字典都是这一支）
    expect(adoptStepActs(steps, {} as ReportComponent)).toBe(steps)
  })

  it('懒展开把卡片级那份跳转目标带过来（不带的话那一步就成了存不下去的定义）', () => {
    expect(adoptStepActs([step()], { jump: { to: 'p2' } } as ReportComponent)[0])
      .toEqual({ from: '地区', to: '城市', act: 'jump', jump: { to: 'p2' } })
  })

  it('键序恒定（`from` / `to` / `how` / `act` / `view` / `jump` / `members`）', () => {
    expect(JSON.stringify(withStepChoice(step({ act: 'narrow' }), '抽屉')))
      .toBe('{"from":"地区","to":"城市","how":"抽屉"}')
    expect(Object.keys(withStepChoice(step({ act: 'jump', jump: { to: 'p2' } }), '抽屉'))).toEqual(['from', 'to', 'how'])
  })

  it('逐级跳转那个字段：清掉只删这一个键，`sources` 原样留着', () => {
    expect(setStepJumpField({ to: 'p2', param: { field: '地区', sources: ['甲'] } }, undefined))
      .toEqual({ to: 'p2', param: { sources: ['甲'] } })
    expect(setStepJumpField({ to: 'p2', param: { sources: ['甲'] } }, '城市'))
      .toEqual({ to: 'p2', param: { sources: ['甲'], field: '城市' } })
    // `param` 空了才整棵落掉
    expect(setStepJumpField({ to: 'p2', param: { field: '地区' } }, undefined)).toEqual({ to: 'p2' })
  })
})

/** 那一栏**接上了没有**（面板没有单测，只能读源码守）：两条写回必须走 lib 里那两条纯函数
 *  ——就地再写一遍规则的话，上面那组测的就是一份没人用的副本；而「配了跳转就置灰」与
 *  「候选只给正文页」是 §5.3 点名的两条形态，退回任何一种都只有读者那一侧看得出来。 */
describe('逐级点一格：面板接上了', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')
  const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')

  it('每一级那颗下拉的读写都走 lib 里那两个纯函数（面板自己不拼协议键）', () => {
    expect(panel).toContain('const choice = stepChoiceOf(step)')
    expect(panel).toContain('withStepChoice(s, choice, carried)')
    // 懒展开在**写之前**那一步，且卡片级那两个键**一并交出去**
    expect(panel).toContain('const adopted = adoptStepActs(steps, comp)')
    expect(panel).toContain('onClick: undefined, jump: undefined })')
    expect(panel).toContain('setStepJumpField(step.jump!, v)')
  })

  it('卡片级那一行**退役了**（用户：「点一格的四项只能在顶级……每一级都可以支持」）', () => {
    // 那一栏（四档一颗 + 下钻参数）整段不在页面上了：它现在活在每一级那一行里。
    expect(panel).not.toContain('const clickField')
    expect(panel).not.toContain('{clickField}')
    // 八档那一颗的取值就是协议那两个键的并集（少一个档，作者就没法配那件事）
    expect(panel).toContain("(['原位', '抽屉', '弹窗', '页面', 'narrow', 'select', 'jump', '结束'] as StepChoice[])")
  })

  it('目标页候选只给**正文页**（视图页跳过去是 JUMP_TO_VIEW）', () => {
    expect(designer).toContain('pages={visiblePages(draft.pages)}')
  })
})

/** 撤销 / 重做的**接线**（纯函数那一半在 `report-history.spec.ts`）。
 *
 *  这里守两件事：**记步只发生在 `update` 这一个出口里**（它是设计器所有改动的唯一漏斗——
 *  在别处 `setEdit` 就是绕过了栈，症状是「有些改动撤不掉」，而那种漏一处很难看出来），
 *  以及**草稿不再是独立的 `useState`**（分开存会让同一次事件里连着两次改动读到没提交的那份）。 */
describe('撤销 / 重做：设计器接上了', () => {
  const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')

  it('`update` 里记一步，且**没有第二个** `setEdit` 写文档的地方', () => {
    // ⚠️ 2026-10-15：`update` 里多了一步「纵向自动排列」（当时叫 `packFlow`，第一百八十五轮起换成
    //    `fitPanelHeights`）—— 记进撤销栈的是**排完之后**
    // 那一份，所以下面这句的变量名从 `next` 变成了 `packed`。判据要守的「记一步」一个字没变。
    expect(designer).toContain('const packed = clampLayouts(fitPanelHeights(separatePanels(next)))')
    expect(designer).toContain('setEdit((s) => recordEdit(s, packed, selRef.current, now))')
    // 两条撤销路径（按钮与快捷键）都走 `undoEdit` / `redoEdit` 这两个纯函数
    expect(designer).toContain('setEdit(undoEdit)')
    expect(designer).toContain('setEdit(redoEdit)')
    // 草稿不再是独立的一份状态：`setDraft` 这个口整个退役了
    expect(designer).not.toContain('setDraft')
    expect(designer).toContain('const draft = edit.doc')
  })

  it('快捷键认四样，且**焦点在能打字的地方就不抢**', () => {
    expect(designer).toContain("k === 'z' && !e.shiftKey")
    expect(designer).toContain("(k === 'z' && e.shiftKey) || k === 'y'")
    // 守卫改成**两族共用**的那一份（`lib/typing-guard`），不再是本文件里那句按 tag 判的弱式子：
    // 弱式子会被顶上那颗 `Segmented`（编辑 / 预览）底下的 radio 攥住焦点，把 `Ctrl+Z` 一路哑掉。
    expect(designer).toContain('isTyping(e.target) || isTyping(document.activeElement)')
    expect(designer).not.toContain("tag === 'INPUT'")
  })

  it('🔴 `Delete` / `Backspace` 删掉选中的元件（用户口径 2026-10-13：「irt 画布同理支持键盘删除元件」）', () => {
    const at = designer.indexOf('const onKey = (e: KeyboardEvent) => {')
    // 端点自检（端点落空会让下面几条一起变假绿）
    expect(at).toBeGreaterThan(-1)
    expect(designer).toContain("import { isTyping } from '../lib/typing-guard'")
    expect(designer).toContain("if (e.key === 'Delete' || e.key === 'Backspace') {")
    // 预览档不许改文档（与 `onCanvasDown` 那道闸同一条）；没选中就没有可删的
    expect(designer).toContain("if (mode !== 'edit' || !selectedIds.length) return")
    expect(designer).toContain('removeSelected()')
    // 删的是整批、按类型分三支（与右栏那颗删除按钮同源），一串 id 挨个接着上一份结果删
    expect(designer).toContain('const removeSelected = useCallback(')
    expect(designer).toContain('? removePanel(next, page.id, id)')
    expect(designer).toContain('? removeFilterCell(next, page.id, id)')
    expect(designer).toContain(': removeComponent(next, page.id, id)')
  })

  it('🔴 删除那一支排在 `ctrl/meta` 早退**之前** —— 删除键不带修饰键，排后面永远走不到', () => {
    const at = designer.indexOf('const onKey = (e: KeyboardEvent) => {')
    const del = designer.indexOf("if (e.key === 'Delete' || e.key === 'Backspace')", at)
    const mod = designer.indexOf('if (!(e.ctrlKey || e.metaKey) || e.altKey) return', at)
    expect(at).toBeGreaterThan(-1)
    expect(del).toBeGreaterThan(at)
    expect(mod).toBeGreaterThan(del)
  })
})

/** **跟随者那几张卡的下钻开关**（2026-09-25 用户：「指标卡和对比卡的下钻没有开关」）。
 *  指标卡 / 对比卡 / 文本块不发起下钻（`COMPONENT_KINDS` 里 `drill: false`——查询没有维度、
 *  没有可点的格子），所以那一颗管的是**跟不跟随**：关 = 写一份三样全 false 的 `drillParams`
 *  （固定成基线卡，sidecar 认这个形状），开 = 把关之前那一份写回（本会话缓冲，按卡片 id 认人）。
 *
 *  面板没有单测（本仓没有组件测试基建，见 CONTAINER-PLAN §8），所以同「跳转那一栏」那条：
 *  **读源码守两个最要紧的形状**——写的是什么、判据是什么。 */
describe('下钻那一栏：跟随者也有开关', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')

  it('关 = 写一份**三样全 false** 的 `drillParams`（不是删键——删键等于三样全跟随）', () => {
    expect(panel).toContain('drillParams: { click: false, filters: false, path: false }')
  })

  it('开关的判据是「三样里至少还有一样开着」', () => {
    expect(panel).toContain('const followOn = drillParams.click || drillParams.filters || drillParams.path')
  })
})

/** 新加的那些键**三处同改**（组件里的 `defaultValue`、客户端语言包、api seed）。
 *  这里守后两份：少一处的话中文界面靠 `defaultValue` 还看得过去，别的语言那边看到的
 *  就是一枚键名。 */
describe('下钻那一栏（D2.5 跳转 + 2026-09-25 四档一颗）：文案', () => {
  it('那些键在两份语言包里都有，且不是键名冒充', () => {
    const keys = [
      // 跳转那一栏（D2.5）
      'jumpTo',
      'jumpHint',
      'jumpPickPage',
      'jumpNoPage',
      'jumpFieldPick',
      'jumpNote',
      'clickModeJumpHint',
      // 2026-09-25 取消翻转 + 四档一颗带进来的三个新键
      'stepClick',
      'stepClickHint',
      'howNothing',
      // 2026-09-25 跟随者那几张卡的开关（指标卡 / 对比卡 / 文本块）
      'drillFollow',
      'drillFollowHint',
    ]
    const locales = [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]
    for (const url of locales) {
      const panel = JSON.parse(readFileSync(url, 'utf8'))?.ai?.report?.design?.panel as Record<string, string>
      expect(panel, url.pathname).toBeTruthy()
      for (const k of keys) {
        expect(panel[k], `${url.pathname} 缺 design.panel.${k}`).toBeTruthy()
        expect(panel[k], `${url.pathname} 的 design.panel.${k} 像是键名`).not.toContain('panel.')
      }
    }
  })

  it('设计器那四把撤销 / 重做的键也在两份语言包里（同一把尺子，只是不在 `panel` 段下）', () => {
    // 它们与 `save` / `dirty` 同一层（`ai.report.design.*`），所以不走上面那张表——但
    // 「三处同改」这条纪律一样：只写语言包不写组件、或反过来，都是一枚键名或一句看不见的话。
    for (const url of [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]) {
      const design = JSON.parse(readFileSync(url, 'utf8'))?.ai?.report?.design as Record<string, string>
      for (const k of ['undo', 'redo', 'undoHint', 'redoHint']) {
        expect(design[k], `${url.pathname} 缺 design.${k}`).toBeTruthy()
      }
      // ⓘ 里那句要带快捷键：只写「撤销」的话，快捷键没有任何地方告诉作者
      expect(design.undoHint).toContain('Ctrl+Z')
      expect(design.redoHint).toContain('Ctrl+Shift+Z')
    }
  })
})

/** **窗口标题栏筛选那一栏**（`panel.filters`，2026-09-25，`docs/REPORT-FILTER-SCOPE-PLAN.md` §4.4）。
 *
 *  与「跳转那一栏」那几条同款：面板没有单测（本仓没有组件测试基建），所以**读源码守形状**。
 *  三条各有一个「看着对、实际不生效」的退化样子：
 *  ①写回不走 `setPanelStyle` → 「一条都不摆」拨不回去（纯函数那一侧在上面那组判据里）；
 *  ②候选只给现存的 → 悬空的 id 作者看不见、也就清不掉；
 *  ③到上限不拦 → 画出来点不着（而 sidecar 会拒存，症状是「设计器里拨得进去、存盘被拒」）。 */
describe('窗口标题栏筛选那一栏：面板接上了', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')

  it('写回走 `setPanelStyle`（不就地拼 `panel` 那棵树），空数组写成 `undefined`', () => {
    expect(panel).toContain('set({ filters: ids.length ? ids : undefined })')
  })

  it('候选 = 现存的（按 `label`）+ **悬空的**（`（已删除）`，能清掉）', () => {
    expect(panel).toContain('...live.map((f) => ({ value: f.id, label: f.label }))')
    expect(panel).toContain('const dangling = headIds.filter((id) => !liveIds.has(id))')
    // 悬空那几个**不能 disabled**：它在多选里唯一的用处就是被摘掉，置灰等于永远清不掉
    expect(panel).not.toContain('disabled: !liveIds.has')
    expect(panel).toContain("（已删除）")
  })

  it('到上限（`MAX_PANEL_FILTERS`）把**还没选上的**置灰；已选中的照旧能摘', () => {
    expect(panel).toContain('const atCap = headIds.length >= MAX_PANEL_FILTERS')
    expect(panel).toContain('disabled: atCap && !headIds.includes(o.value)')
  })

  it('按**名字**搜（默认是按筛选器 id，那串东西作者没见过）', () => {
    expect(panel).toContain('optionFilterProp="label"')
  })

  it('一条候选都没有时给一句实话，不给一只空下拉', () => {
    expect(panel).toContain('ai.report.design.panels.headFiltersNone')
  })
})

/** **「卡片样式」那一项退役了**（2026-09-26 深夜，用户：「删除右侧配置面板中的卡片样式，所有组件
 *  都不用配置这个」）。撤的是**控件**，不是字段——所以两头都得钉：右栏里写这两个字段的地方一枚
 *  不剩，而字段本身与它那四个画法原样留着。**两头都会静默出错**：控件从别处又长回来没有编译期
 *  提示；顺手把字段一起删了，则是存量报表的渲染当场变样（本仓没有组件测试基建，屏幕上看得出来、
 *  控制台一个字不报）。 */
describe('卡片样式那一项：退役了', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')

  it('右栏里写这两个字段的地方一枚不剩（那两颗开关与它那一项）', () => {
    expect(panel).not.toContain('onChange({ fill })')
    expect(panel).not.toContain('onChange({ border })')
    expect(panel).not.toContain('ai.report.design.panel.cardChrome')
  })

  it('字段本身还在协议里、渲染判据也没动（撤的是控件，不是这件事）', () => {
    // 这一列说的是「这一格是人配的还是机器算的」，不是「今天有没有旋钮」（见 FIELD_EDITOR 那段）
    expect(FIELD_EDITOR['pages[].components[].fill']).toBe('editable')
    expect(FIELD_EDITOR['pages[].components[].border']).toBe('editable')
    // 存量定义照旧读得出来：只写 `false` 那一侧，不写 = 画
    expect(cellChromeOf({ fill: false })).toEqual({ fill: false, border: true })
    expect(cellChromeOf({})).toEqual({ fill: true, border: true })
  })
})

/** **画布上那条栏摆的就是整份清单**（与产物同一份判据）。
 *
 *  这里从前守的是**反的**：判据 3 要求画布也把被窗口列上的那几条撤下来（S3 落地时只在产物那侧
 *  窄化过，画布照旧喂 `draft.filters` ⇒「产物里没有、画布上有」，而拨它连值都改了）。用户
 *  2026-09-27 拍板撤掉那一刀——「可以放多个全局筛选器…**一律都画**，仍然要分窗口级」：两处
 *  都画、**取值只有一份**，所以「画布上有、产物里没有」这件事在结构上不可能再发生。
 *  面板没有单测，只能读源码守这一处；判据要的是「唯一的那个落点喂的是整份清单，没人在半路
 *  切一刀」。 */
describe('画布上的筛选器格子摆的是整份清单（与产物同一份判据）', () => {
  const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')

  it('`pageFilters` 就是文档那一份，那唯一的落点（筛选器格子）走它', () => {
    expect(designer).toContain('const pageFilters = draft.filters ?? []')
    expect(designer).toContain('filters: pageFilters,')
    // 回落栏撤了：画布上不该再有第二处页面级落点
    expect(designer).not.toContain('filters={pageFilters}')
  })

  it('**不许再按「本页窗口认领集」在画布上切一刀**（那正是判据 3 的残骸）', () => {
    // 昨天那两样（`pageFiltersOf(draft, page?.id)` 与 `claimedOnPage`）都随「一律都画」作废：
    // 前者是撤下那一刀本身，后者是它的空态分支。
    expect(designer).not.toContain('pageFiltersOf')
    expect(designer).not.toContain('claimedOnPage')
  })
})

/** 新加的那几把键**三处同改**（组件、客户端语言包、api seed）。这里守后两份——只写一处的话
 *  中文界面能靠 `defaultValue` 蒙混过去，别的语言那边看到的是一枚键名。 */
describe('窗口标题栏筛选那一栏：文案', () => {
  it('那几把键在两份语言包里都有，且不是键名冒充', () => {
    const keys = ['headFilters', 'headFiltersHint', 'headFiltersPlaceholder', 'headFiltersNone']
    for (const url of [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]) {
      const panels = JSON.parse(readFileSync(url, 'utf8'))?.ai?.report?.design?.panels as Record<string, string>
      expect(panels, url.pathname).toBeTruthy()
      for (const k of keys) {
        expect(panels[k], `${url.pathname} 缺 design.panels.${k}`).toBeTruthy()
        expect(panels[k], `${url.pathname} 的 design.panels.${k} 像是键名`).not.toContain('panels.')
      }
    }
    // ⓘ 那句得把**上限**说出口：不说的话，作者只会看到选项忽然点不动了
    const seed = JSON.parse(readFileSync(new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url), 'utf8'))
    expect(seed.ai.report.design.panels.headFiltersHint).toContain('3 条')
  })
})

/** 筛选器格子空着时那句话：**只剩一个空**（2026-09-27「一律都画」）。
 *
 *  昨天这里守的是「两个空各说各的」（真机报障时加的那一对：整份文档一条都没有 vs 筛选器都在
 *  本页窗口的标题栏上）。**「一律都画」之后第二种空不存在了**：格子画的是整份清单，它空 ⟺
 *  文档里一条筛选器都没有，所以那句「都摆到窗口标题栏上了」现在**永远是假话**——键、分支、
 *  以及设计器那一侧的传参一起作废。这条判据守的就是**别把它加回来**。 */
describe('筛选器格子空着时那句话：两个空收成一个', () => {
  it('`ai.report.filter.onWindows` 已作废：两份语言包里都不该再有它', () => {
    for (const url of [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]) {
      const filter = JSON.parse(readFileSync(url, 'utf8'))?.ai?.report?.filter as Record<string, string>
      // 唯一那句还在（收成一个空，不是整块被误删）
      expect(filter?.empty, `${url.pathname} 缺 ai.report.filter.empty`).toBeTruthy()
      expect(filter?.onWindows, `${url.pathname} 又长回了 ai.report.filter.onWindows`).toBeUndefined()
    }
  })

  it('组件里也没了那个分支', () => {
    const bar = readFileSync(new URL('../components/ReportFilterBar.tsx', import.meta.url), 'utf8')
    expect(bar).not.toContain('claimedOnPage')
    // 只剩 `empty` 那一句（少了 `onWindows` 那一支）
    expect(bar).toContain("t('ai.report.filter.empty'")
    expect(bar).not.toContain('ai.report.filter.onWindows')
  })
})

/** **迷你趋势的候选只列像日期的列**（2026-09-27）。
 *
 *  从前那一段是「像日期的排在前面，**其余照样给**」，理由写的是「画像的判据与侧车那条不一定完全
 *  同源」。那个理由经不起看：`semantic.is_date_like` 一份代码同时喂着画像那面旗（
 *  `dateLikeColumns`）与侧车判「能不能套 `date_trunc`」的那一关，所以非日期的列**没有第二种
 *  结局**——查询期 `TRANSFORM_NOT_ALLOWED`、保存期 `SPARK_NOT_DATE`。
 *
 *  代价落在一个很别扭的地方：查库那条取数路不看日期（`sparkSpecOf` 只换个轴再查一次），于是
 *  作者在画布上看得到线、**产物里永远没有**——正是本仓最忌讳的那种「两面不一致」。留的口子
 *  还顺手让「给得出的配置必须能存下去」这条纪律破了个例。 */
describe('迷你趋势那一栏：候选只列像日期的列', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')

  it('候选来自 `dateLikeColumns`，不留「其余照样给」那条口子', () => {
    expect(panel).not.toContain('columns.filter((c: string) => !dateLike.has(c))')
    expect(panel).toContain('const options = [...dateLike].map((n) => ({ value: n, label: n }))')
  })

  it('存量/别处写进来的非日期轴**照样显示**（否则那颗下拉看着是空的，作者连清都点不到）', () => {
    expect(panel).toContain('if (row?.column && !dateLike.has(row.column)) options.unshift(')
  })

  it('一条日期列都没有时：下拉置灰 + ⓘ 里那句实话（不给一只点开是空的下拉）', () => {
    expect(panel).toContain('disabled={!options.length}')
    expect(panel).toContain('ai.report.design.panel.sparkNoDate')
    const seed = JSON.parse(readFileSync(new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url), 'utf8'))
    const zh = JSON.parse(readFileSync(new URL('../i18n/zh-CN.json', import.meta.url), 'utf8'))
    for (const [where, cat] of [['seed', seed], ['客户端', zh]] as const) {
      expect(cat.ai.report.design.panel.sparkNoDate, where).toBeTruthy()
      expect(cat.ai.report.design.panel.sparkNoDate, where).not.toContain('panel.')
    }
  })
})

/** **KPI 上数字格式/日期格式那两颗删除键不独占一行**（用户 2026-09-27 连报两轮：先要「统一放到
 *  右侧」，看过之后又说「指标卡上位置不对」）。KPI 没有「哪一列」可配，头一行就只剩那颗 24px 的
 *  图标——它在那儿读着像「删掉整节」；现在它跟控件那一行走（表格/图表照旧留在头一行）。
 *  判据是**文本扫描**：这一栏没有 DOM 测试台，而这两处的差别正好全在源码里（哪个分支渲染它）。 */
describe('数字格式/日期格式的删除键：KPI 上不独占一行', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')
  it('两个落点共用一份 `removeOf(i)`（同一件事不许各写一颗）', () => {
    // 两节各一处：数字格式、日期格式
    expect(panel.match(/const removeOf = \(i: number\) => \(/g) ?? []).toHaveLength(2)
  })
  it('KPI 那一支把它放进**控件那一行**（头一行整行不渲染，省掉一条高度）', () => {
    // 两个落点各一条：数字格式落在「小数位 + 单位」那行，日期格式落在档位那行
    // 🔴 **2026-10-17 泛化之后两份认的不是同一个词**：数字格式那一份改认 `noCol`（KPI 与报表级
    //    共用同一份编辑器），日期那一份仍认 `comp.type` ⇒ 各 1 处；仍然都**落在控件那一行**（见下一条）。
    expect(panel.match(/\{noCol && !reportLevel \? removeOf\(i\) : null\}/g) ?? []).toHaveLength(1)
    expect(panel.match(/\{comp\.type === 'kpi' \? removeOf\(i\) : null\}/g) ?? []).toHaveLength(1)
    // 反面：KPI 分支里不许再留「只有删除」的头一行
    expect(panel).not.toContain("comp.type === 'kpi' ? null : (\n            <RowWide>\n              <RemoveButton")
  })
})

/** **指标卡那两颗对齐与文本组件同一副版**（用户 2026-09-27：「指标卡右侧配置的对齐方式布局改成
 *  和文本组件一样」）。从前它们挤在一只 `RowWide` 里，理由写的是「各占一行会白吃两条高度」——
 *  实际是两颗 `Segmented` 都 `block`、`Field` 又都不 `flex: 1`，于是各按内容宽度收缩：宽窄不一、
 *  也不吃满整栏，与同一栏里别的控件不是一套。这里守的是**形状**（各占一行、整宽），不是像素——
 *  这一栏没有 DOM 测试台。 */
describe('指标卡的对齐：与文本组件同一副版（各占一行，不挤在一只 `RowWide` 里）', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')
  /** 只扫 `KpiFields` 那一个函数体：同一份源码里 `RowWide` 还有别的用处（维度行、排序行），
   *  整文件范围断言「没有 `RowWide`」是假的。
   *
   *  末端不能用 `function ChartFields(` 当锚点：中间那五个（第一百三十一轮新加的版式件 / 展示件）
   *  里 `LayoutFields` 也有一行 `TEXT_ALIGN_ORDER`，切片一旦连它们一起圈进来，下面那两条
   *  「各一枚」的计数就变成二 —— 且**看起来像新代码坏了，其实是尺子量宽了**。
   *  改成「本函数起、到下一个顶层 `function ` 止」，加多少兄弟函数都不再影响这一量。 */
  const kpiFields = panel.slice(
    panel.indexOf('function KpiFields('),
    panel.indexOf('\nfunction ', panel.indexOf('function KpiFields(') + 1),
  )

  it('两个函数体都抠到了（锚点没了的话下面几条会**恒真**，那是最难发现的一种假绿）', () => {
    expect(kpiFields).toContain('function KpiFields(')
    expect(kpiFields).toContain('kpiShare')
    // 反面锚点：切开的位置不能越过下一个函数
    expect(kpiFields).not.toContain('function ChartFields(')
  })

  it('两颗各占一行**且各是一颗整宽 `Segmented`**（`block` 一个都不能少）', () => {
    expect(kpiFields).not.toContain('<RowWide>')
    for (const key of ['kpiAlign', 'kpiValign']) {
      // `Field` 紧跟 `<Segmented`、中间没有别的东西（挤在一行的那种写法中间会先是 `<RowWide>`）
      // ⚠️ 判据**不认 `size`**：2026-10-14 那天它翻过两次（先去 small 改默认、当天又回到 small）
      //    —— 钉死 size 的话，这种口径反复会让判据跟着红两遍。要守的是「`Field` 紧接 `<Segmented`
      //    且那一颗是 `block`」这一件事。
      expect(kpiFields, key).toMatch(
        new RegExp(`<Field label=\\{t\\('ai\\.report\\.design\\.panel\\.${key}'[^>]*\\}>\\s*<Segmented[\\s\\S]{0,80}?block`),
      )
    }
    // 与文本组件那一节同一副骨架（同一个 `size` + `block`，选项也共用 ORDER 表）
    expect(kpiFields.match(/options=\{TEXT_ALIGN_ORDER\.map/g) ?? []).toHaveLength(1)
    expect(kpiFields.match(/options=\{TEXT_VALIGN_ORDER\.map/g) ?? []).toHaveLength(1)
  })
})

/** 「插入变量」下拉里那八个名字（用户 2026-09-27 报「显示了多语言 key」）。
 *
 *  根因不在组件：**后四个占位符是运行时变量，语言包里长期只有前四个** ⇒ `t()` 找不到键就把
 *  键名原样吐出来，下拉里印成 `ai.report.design.textVar.clickValue` 这种串。这里守两件事：
 *  两份语言包里八个键都在，且组件那个兜底**取的是 token 自己那两个字**（`{点击值}` → `点击值`）
 *  ——翻译没跟上的语言那边，一枚英文名对不上插进正文的 `{点击值}`。 */
describe('文本组件的「插入变量」下拉：八个名字', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')

  it('八个键在两份语言包里都有，且不是键名冒充（三处同改那条纪律）', () => {
    const keys = ['reportName', 'pageTitle', 'dataSource', 'date', 'clickValue', 'clickDimension', 'drillPath', 'filters']
    for (const url of [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]) {
      const vars = JSON.parse(readFileSync(url, 'utf8'))?.ai?.report?.design?.textVar as Record<string, string>
      expect(vars, url.pathname).toBeTruthy()
      for (const k of keys) {
        expect(vars[k], `${url.pathname} 缺 design.textVar.${k}`).toBeTruthy()
        expect(vars[k], `${url.pathname} 的 design.textVar.${k} 像是键名`).not.toContain('textVar.')
      }
    }
  })

  it('下拉的兜底＝token 自己那两个字，而且**两份语言包里的名字就是那两个字**', () => {
    expect(panel).toContain('defaultValue: token.slice(1, -1)')
    // 兜底与词表**同源**：兜底取的是花括号里那两个字，所以语言包里那个值必须正好等于它——
    // 两处各写一份词的话，改名一处就漂了，而漂了之后正文里插进去的词与下拉里念的词不是一个
    const zh = JSON.parse(readFileSync(new URL('../i18n/zh-CN.json', import.meta.url), 'utf8'))
    for (const { key, token } of TEXT_VAR_TOKENS) {
      expect(token.slice(1, -1), token).toBe(token.replace(/[{}]/g, ''))
      expect(zh.ai.report.design.textVar[key], key).toBe(token.slice(1, -1))
    }
  })
})

describe('D3.8：拖进 / 拖出窗口（`reparent`）', () => {
  /** 与「窗口容器」那一段同一套手摆的料：版式由用例说了算，不受 `freeSlot` 摆布。 */
  const card = (id: string, x: number, y: number): ReportComponent =>
    ({ id, type: 'kpi', layout: { x, y, w: 3, h: 2 }, data: { query: {} } }) as ReportComponent
  const box = (id: string, x: number, y: number, w: number, h: number, children?: string[]): ReportComponent =>
    ({ id, type: 'panel', layout: { x, y, w, h }, ...(children ? { children } : {}) }) as ReportComponent
  const board = (comps: ReportComponent[]): ReportDoc => ({
    version: '1.0',
    report: { name: 'x' },
    dataSources: [],
    pages: [{ id: 'p_1', title: '概览', components: comps }],
  })
  const compOf = (doc: ReportDoc, id: string) => doc.pages[0].components.find((c) => c.id === id)!
  const kidsOf = (doc: ReportDoc, id: string) => (compOf(doc, id) as { children?: string[] }).children

  it('**新窗口的 id 不与页 id 撞**（`p_` 前缀页与窗口共用；2026-09-25 修）', () => {
    // 真 bug：一份新报表的第一页页 id 就是 `p_1`，而 `addPanel` 生成 id 时只收了「本页的组件 id」
    // ⇒ 在它上面建的**第一个**窗口拿到的也是 `p_1` ⇒ 存盘被 sidecar 的 `DUPLICATE_ID` 拒掉
    // （页 id 与组件 id 是**同一个名字空间**，见 `report_schema` 的 `seen_ids`）。
    // 症状是「一建窗口就存不了」，而设计器这一路看着全对——判据只能落在 id 上。
    const idsOf = (d: ReportDoc) => d.pages.flatMap((pg) => [pg.id, ...(pg.components ?? []).map((c) => c.id)])
    const made = addPanel(board([card('a', 0, 1)]), 'p_1', { x: 0, y: 0, w: 6, h: 3 })
    if (!('doc' in made)) throw new Error(`建窗口被拒了：${JSON.stringify(made)}`)
    expect(made.panelId).not.toBe('p_1')
    const ids = idsOf(made.doc)
    expect(new Set(ids).size, `id 撞了：${ids.join(',')}`).toBe(ids.length)
    // 再建一个也不撞（它该走 `p_2`，而 `p_2` 也可能是某一页的 id）
    const two = addPanel(made.doc, 'p_1', { x: 0, y: 4, w: 6, h: 3 })
    if (!('doc' in two)) throw new Error(`第二个窗口被拒了：${JSON.stringify(two)}`)
    const ids2 = idsOf(two.doc)
    expect(new Set(ids2).size).toBe(ids2.length)
  })

  it('拖进窗口：写上 `children`，坐标折成**相对本层**的整数格', () => {
    const d = board([box('P', 0, 0, 6, 3), card('a', 0, 1)])
    const out = reparent(d, 'p_1', 'a', 'P', IMAGE_CONTENT_W)
    expect(kidsOf(out, 'P')).toEqual(['a'])
    expect(compOf(out, 'P').layout).toEqual(compOf(d, 'P').layout) // 框自己一动不动
    // 折的是**像素**、不是格数：3 列页宽 ≈ 286px，而窗口这一层的列只有约 49px——
    // 照搬 `w: 3` 会把它压成 134px（§4.1 那条岔路量到的 385 → 197 就是这个错法）
    expect(compOf(out, 'a').layout.w).toBeGreaterThan(3)
    const before = pageBoxOf(d, 'p_1', 'a', compOf(d, 'a').layout, IMAGE_CONTENT_W)
    const after = pageBoxOf(out, 'p_1', 'a', compOf(out, 'a').layout, IMAGE_CONTENT_W)
    expect(Math.abs(after.w - before.w)).toBeLessThan(layerColPitchOf(out, 'p_1', 'a', IMAGE_CONTENT_W) / 2)
    // **纵轴也换了一层刻度**（2026-09-25）：行数照像素折回来（这里两张都在内容区的行数里），
    // 但「一行多少像素」变了——窗口里的行距 = 父层行距 − 2 × pad ÷ 内容区行数（P 是 3 行、
    // 一行标题栏 ⇒ 内容区 2 行 ⇒ 60 − 24/2 = 48）。所以它落进去之后比页上那 108 矮。
    const pRow = innerRowPitch(3, PANEL_HEADER_ROWS_DEFAULT, PANEL_PAD_DEFAULT, ROW_PITCH)
    expect(pRow).toBeLessThan(ROW_PITCH)
    expect(after.h).toBeCloseTo(cellHeight(compOf(out, 'a').layout.h, pRow), 9)
    expect(after.h).toBeLessThan(before.h)
  })

  it('拖出窗口：从父的名单里摘干净，坐标折回页的格（回到原来那一格）', () => {
    const d = board([box('P', 0, 0, 6, 3), card('a', 0, 1)])
    const inside = reparent(d, 'p_1', 'a', 'P', IMAGE_CONTENT_W)
    const out = reparent(inside, 'p_1', 'a', null, IMAGE_CONTENT_W)
    // 「摘干净」写出来的是空名单，不是把这个键删掉：键还在＝这个窗口已经在新世界里了，
    // 它的子卡只认 `children`（几何回落是为**从没写过的**老定义留的）。
    expect(kidsOf(out, 'P')).toEqual([])
    // 一进一出回到原来那一格（保像素 ⇒ 折回来的误差在半格以内，正好落回原格）
    expect(compOf(out, 'a').layout).toEqual(compOf(d, 'a').layout)
  })

  it('🔴 **按次序落位**：往下拖过邻居 ⇒ 落点跟到「邻居合过空档之后」的正下方（中间不留洞）', () => {
    // 用户 2026-10-16：「画布中往下拖的卡片松手后原位置空出来了」。插入线给的是**绝对行号**，
    // 而它自己原来那一截一空出来、线上方那些会往上合 ⇒ 钉在线上就留一个洞。正身＝按次序落。
    const d = board([card('a', 0, 0), card('b', 0, 2), card('c', 0, 4)])
    // 字面落点写在第 4 行（＝`b` 那条下沿，「插在 b 后面」），`c` 按插入让位挪到第 6 行
    let at = setLayouts(d, 'p_1', { a: { x: 0, y: 4, w: 3, h: 2 }, c: { x: 0, y: 6, w: 3, h: 2 } })
    at = landMovingByOrder(at, 'p_1', ['a'], new Set(['a']))
    const out = packFlowPinned(at, new Set(['a']))
    expect(compOf(out, 'b').layout.y).toBe(0) // 邻居合上空档、顶到最上面
    expect(compOf(out, 'a').layout.y).toBe(compOf(out, 'b').layout.y + compOf(out, 'b').layout.h)
    expect(compOf(out, 'c').layout.y).toBe(compOf(out, 'a').layout.y + compOf(out, 'a').layout.h)
  })

  it('🔴 线落在**自己那条边上**（＝「不动」的意思）⇒ 合完空档它就回原位，别人也不被推走', () => {
    const d = board([card('a', 0, 0), card('b', 0, 2)])
    // 往下拖一点点：字面落点＝`b` 的上沿（＝`a` 自己那条下沿），`b` 按插入让位挪到第 4 行
    const at = setLayouts(d, 'p_1', { a: { x: 0, y: 2, w: 3, h: 2 }, b: { x: 0, y: 4, w: 3, h: 2 } })
    const out = packFlowPinned(landMovingByOrder(at, 'p_1', ['a'], new Set(['a'])), new Set(['a']))
    expect(compOf(out, 'a').layout.y).toBe(0)
    expect(compOf(out, 'b').layout.y).toBe(2)
  })
  it('🔴 **跨页**粘贴：子卡要跟着走（真机反馈「贴出来是空窗口」），位置落在原件附近', () => {
    // 主用例就是跨页：这页复制、翻页粘贴。上一轮那条是同页粘贴 ⇒ 没暴露出「在目标页里找子卡」。
    const d = board([card('a', 0, 0), box('P', 0, 4, 6, 4, ['k']), card('k', 0, 5)])
    const two = { ...d, pages: [...d.pages, { id: 'p_2', components: [] }] } as never
    const out = pasteComponents(two, 'p_2', [compOf(d, 'P')])
    expect(out).not.toBeNull()
    const pid = out!.ids[0]
    const p2 = (out!.doc.pages ?? []).find((p) => p.id === 'p_2')!
    const panel = (p2.components ?? []).find((c) => c.id === pid)!
    // 子卡跟着来了（不是空窗口）
    expect(panel.children?.length).toBe(1)
    const kid = (p2.components ?? []).find((c) => c.id === panel.children?.[0])!
    expect(kid).toBeTruthy()
    expect(kid.id).not.toBe('k')
    // 坐标是**相对父**的 ⇒ 原样带过去
    expect(kid.layout).toEqual(compOf(d, 'k').layout)
    // 位置：空页上 ⇒ 落在**原件那一行附近**（不是被扔到页底）
    expect(panel.layout.y).toBe(compOf(d, 'P').layout.y)
  });
  it('🔴 **粘贴**：每件换新 id、窗口连子卡一起走、筛选器不复制（2026-10-16）', () => {
    // 用户口径：「直接删除掉这个，只支持分页的，各页自己编辑各自的，不过你要添加复制和粘贴功能」
    // —— 连续视图那颗开关去掉之后，跨页搬运就靠「这页复制 → 翻页 → 粘贴」。
    const d = board([card('a', 0, 0), box('P', 0, 4, 6, 4, ['k']), card('k', 0, 5)])
    const filtered = addComponent(d, 'p_1', 'text')
    expect(filtered).not.toBeNull()
    const withFilter = filtered!.doc
    const src = [compOf(withFilter, 'a'), compOf(withFilter, 'P'),
      ({ id: 'f_1', type: 'filter', layout: { x: 0, y: 0, w: 12, h: 2 } } as never)]
    const out = pasteComponents(withFilter, 'p_1', src)
    expect(out).not.toBeNull()
    const ids = out!.ids
    expect(ids.length).toBe(2) // 筛选器没跟着（一页只有一个筛选器格）
    expect(ids).not.toContain('a')
    expect(ids).not.toContain('P')
    const page = (out!.doc.pages ?? [])[0]
    const all = page.components ?? []
    // id 全库唯一（含新贴出来的窗口子卡）
    const allIds = all.map((c) => c.id)
    expect(new Set(allIds).size).toBe(allIds.length)
    // 窗口那棵：新窗口的 children 指向**新**子卡（不是原来那张 `k`）
    const panel = all.find((c) => c.id === ids[1])!
    expect(panel.children?.length).toBe(1)
    expect(panel.children?.[0]).not.toBe('k')
    expect(allIds).toContain(panel.children?.[0])
    // 位置：**原件还在** ⇒ 原位放不下，落到空位（`freeSlot`）—— 关键是**不许压在原件上**
    const pasted = all.find((c) => c.id === ids[0])!.layout
    const orig = compOf(withFilter, 'a').layout
    const hit = pasted.x < orig.x + orig.w && orig.x < pasted.x + pasted.w && pasted.y < orig.y + orig.h && orig.y < pasted.y + pasted.h
    expect(hit, '贴出来的那份压在了原件上').toBe(false)
  });
  it('父没变就原样返回**同一个 doc**：同层里挪一挪一个字节都不多改', () => {
    // 拖动里每松一次手都调它一次，而「同层里挪一挪」是最常见的那种——不早退的话每一拖都会
    // 重写一遍 `children`（顺序也重排），草稿平白多出一片改动。
    const d = board([box('P', 0, 0, 6, 3, ['a']), card('a', 0, 0)])
    expect(reparent(d, 'p_1', 'a', 'P', IMAGE_CONTENT_W)).toBe(d)
    const loose = board([box('P', 0, 0, 6, 3), card('a', 0, 8)])
    expect(reparent(loose, 'p_1', 'a', null, IMAGE_CONTENT_W)).toBe(loose)
  })

  it('**一个窗口一套规矩**：拖外面的卡进一个老窗口，它底下那几张几何子卡一起切过来', () => {
    // 这一条是 `adoptPlan` 的全部理由。只把新来的那张写进 `children`、老的留在几何世界，
    // 得到的是一份「同一个窗口，一半靠声明、一半靠几何」的文档：存盘时正是 sidecar 反向那条
    // `PANEL_CHILD_MISMATCH`（「摆在内容区里、却没写进 `children`」）。
    const d = board([box('P', 0, 0, 8, 6), card('a', 0, 1), card('b', 0, 3), card('c', 0, 8)])
    const out = reparent(d, 'p_1', 'c', 'P', IMAGE_CONTENT_W)
    expect(kidsOf(out, 'P')).toEqual(['a', 'b', 'c'])
    // 三张**都**成了相对的：老的两张也折过来了（`c` 从外面来、两张老的本来就在框里）
    for (const id of ['a', 'b', 'c']) {
      expect(compOf(out, id).layout.x, id).toBe(0)
      expect(compOf(out, id).layout.w, id).toBeGreaterThan(3)
    }
    expect(compOf(out, 'a').layout.y).toBe(0) // 页第 1 行 → 内容区第 0 行
    expect(compOf(out, 'b').layout.y).toBe(2) // 页第 3 行 → 内容区第 2 行
  })

  it('搬运工自己是个老窗口时同理：它底下的子卡跟着它一起进新世界', () => {
    const d = board([box('Q', 0, 0, 12, 10), box('P', 0, 6, 6, 4), card('a', 0, 7)])
    const out = reparent(d, 'p_1', 'P', 'Q', IMAGE_CONTENT_W)
    expect(kidsOf(out, 'Q')).toEqual(['P'])
    expect(kidsOf(out, 'P')).toEqual(['a'])
    // `a` 相对 `P`、`P` 相对 `Q`：折完的落脚点与它原来在页上的那一格**同一处**
    // （`P` 页第 6 行 = `Q` 内容区第 5 行；`a` 又相对 `P` 重算了一遍）
    expect(compOf(out, 'P').layout.y).toBe(5)
    expect(compOf(out, 'a').layout.y).toBe(0)
  })

  it('坏定义下「摘干净」是**每个**写着它的窗口都摘：不能关联完还是两个父', () => {
    // `PANEL_TWO_PARENTS` 那种手改坏的文档：`a` 同时写在两个窗口下。
    const d = board([box('P1', 0, 0, 6, 3, ['a', 'z']), box('P2', 6, 0, 6, 3, ['a']), box('P3', 0, 4, 6, 3), card('a', 0, 0)])
    const out = reparent(d, 'p_1', 'a', 'P3', IMAGE_CONTENT_W)
    expect(kidsOf(out, 'P1')).toEqual(['z'])
    expect(kidsOf(out, 'P2')).toEqual([])
    expect(kidsOf(out, 'P3')).toEqual(['a'])
  })

  it('坏输入原样返回同一个 doc：人不在这一页 / 落点不是窗口', () => {
    const d = board([box('P', 0, 0, 6, 3), card('a', 0, 1)])
    expect(reparent(d, 'p_1', 'ghost', 'P', IMAGE_CONTENT_W)).toBe(d)
    expect(reparent(d, 'p_1', 'a', 'ghost', IMAGE_CONTENT_W)).toBe(d)
    expect(reparent(d, 'p_1', 'a', 'a', IMAGE_CONTENT_W)).toBe(d) // 卡片不是窗口
    expect(reparent(d, 'ghost', 'a', 'P', IMAGE_CONTENT_W)).toBe(d)
  })

  it('删卡 / 删窗口都不留悬空的 `children`（存盘时那是 `PANEL_UNKNOWN_CHILD`）', () => {
    // 删窗口 = 连它里面的卡一起删（W5），而**它自己**也可能正写在它父亲的名单里——
    // 所以这一趟按「要走的这一批」整批摘，不分删的是卡还是窗口。
    const d = board([box('Q', 0, 0, 12, 10, ['P']), box('P', 1, 1, 6, 6, ['a']), card('a', 1, 2)])
    const gone = removeComponent(d, 'p_1', 'P')
    expect(gone.pages[0].components.map((c) => c.id)).toEqual(['Q'])
    expect(kidsOf(gone, 'Q')).toEqual([])
    // 删一张被声明的子卡：父的名单里只剩另一张
    const d2 = board([box('P', 0, 0, 6, 3, ['a', 'b']), card('a', 0, 0), card('b', 0, 1)])
    expect(kidsOf(removeComponent(d2, 'p_1', 'a'), 'P')).toEqual(['b'])
  })
})


/** **窗口的标题栏筛选器**（`panel.filters`，2026-09-25）：这一组只钉 S1 那半——
 *  「筛选器清单一变，窗口里指向已删筛选器的 id 顺手清掉」（先例：`removePage` 清 `steps[].view`）。
 *  作用域那一半（取数 / 产物 / 标题栏那一格）是 S2/S3 的事。 */
describe('窗口的标题栏筛选器：悬空引用顺手清（`clearPanelFilterRefs`）', () => {
  const withPanel = (ids: string[], live: string[]): ReportDoc => ({
    version: '1.0',
    report: { name: 'r' },
    dataSources: [{ id: '数据', datasetId: 'ds' }],
    filters: live.map((id) => ({ id, label: id, field: '地区', control: 'select' as const })),
    pages: [
      {
        id: 'p1',
        title: '页',
        components: [{ id: 'P', type: 'panel', layout: { x: 0, y: 0, w: 12, h: 6 }, panel: { filters: ids } }],
      },
    ],
  })
  const panelOf = (d: ReportDoc) => d.pages![0].components!.find((c) => c.id === 'P')!.panel!

  it('删掉的那条从列表里去掉；还有别的就留着', () => {
    const out = clearPanelFilterRefs(withPanel(['f1', 'f2'], ['f2']))
    expect(panelOf(out).filters).toEqual(['f2'])
  })

  it('清空了就把键删掉（不是留一个空数组——那是 `PANEL_FILTER_EMPTY` 死配置）', () => {
    const out = clearPanelFilterRefs(withPanel(['f1'], []))
    expect('filters' in panelOf(out)).toBe(false)
    // 窗口自己还在，别的键一个字没动
    expect(panelOf(out).title).toBeUndefined()
  })

  it('没有悬空引用时**原样返回同一个引用**（`update` 那边按引用比）', () => {
    const d = withPanel(['f1'], ['f1'])
    expect(clearPanelFilterRefs(d)).toBe(d)
  })

  it('设计器在「筛选器清单变了」那条路上接了它', () => {
    const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
    expect(designer).toContain('update(clearPanelFilterRefs(setFilters(draft, next)))')
  })
})

/** **筛选器的落脚点**（2026-09-27）：筛选栏只长在舞台上，于是「哪几条筛选器有地方显示」成了
 *  一条要现算的判据。这一组钉三处：判据本身（`hostlessFilterIds`）、补格子（`insertFilterCell`）、
 *  删格子的收尾（`removeFilterCell` / `filterCellLossOf`）。
 *
 *  **为什么非有不可**：撤掉正文上方那条回落栏之前，没有格子的文档还能把栏画在正文上方；撤掉之后
 *  那几条筛选器**哪儿都不出现**，而且**没有任何界面能编辑它们**——管理面板是选中那一格才出的。
 *  所以「删格子」这一件事必须把「从此无处可放的筛选器」一并处理掉，且**删之前要说清丢几条**。 */
describe('筛选器的落脚点：格子补、删、判（`insertFilterCell` / `removeFilterCell`）', () => {
  /** 一份正文档：两条报表级筛选器、一张卡、**没有格子**（迁移之前的样子）。 */
  const doc = (): ReportDoc => ({
    version: '1.0',
    report: { name: 'r' },
    dataSources: [{ id: '数据', datasetId: 'ds' }],
    filters: [
      { id: 'f1', label: '区域', field: '地区', control: 'select' },
      { id: 'f2', label: '月份', field: '月份', control: 'multi' },
    ],
    pages: [
      {
        id: 'p1',
        title: '页',
        components: [{ id: 'c1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} } }],
      },
    ],
  })
  const comps = (d: ReportDoc, i = 0) => d.pages![i].components!
  const yOf = (d: ReportDoc, id: string, i = 0) => comps(d, i).find((c) => c.id === id)!.layout.y
  /** 一页只装一块文本——「别的页」用（`type` 得在这里收窄，写在外面的对象字面量会散成 `string`）。 */
  const textPage = (id: string): ReportPage => ({
    id,
    title: id,
    components: [{ id: `x_${id}`, type: 'text', layout: { x: 0, y: 0, w: 12, h: 2 }, text: 'a' }],
  })
  /** 往 `p1` 上挂一个窗口 `P`（罩着 `c1`）——用来验「被窗口列上的那条不算没落脚点」。 */
  const withPanel = (claimed: string[]): ReportDoc => {
    const d = doc()
    comps(d)[0] = { id: 'c1', type: 'table', layout: { x: 0, y: 0, w: 12, h: 4 }, data: { query: {} } }
    comps(d).push({
      id: 'P', type: 'panel', layout: { x: 0, y: 0, w: 12, h: 6 },
      panel: { title: '华东区', filters: claimed }, children: ['c1'],
    } as ReportComponent)
    return d
  }

  it('判据：没有格子时，没被窗口列上的那几条**全都没落脚点**', () => {
    expect(hasFilterCell(doc())).toBe(false)
    expect(filterCellOf(doc().pages![0])).toBeUndefined()
    expect(hostlessFilterIds(doc())).toEqual(['f1', 'f2'])
    expect(unclaimedFilterIds(doc())).toEqual(['f1', 'f2'])
    // 被窗口列上的那条另有归宿（长在窗口标题栏里），不算没落脚点
    expect(hostlessFilterIds(withPanel(['f1']))).toEqual(['f2'])
    expect([...panelClaimedFilterIds(withPanel(['f1']))]).toEqual(['f1'])
    // 一条筛选器都没有的文档：判据是空数组，不是「全都算丢」
    expect(hostlessFilterIds({ ...doc(), filters: undefined })).toEqual([])
  })

  it('有了格子，整份文档的落脚点就不再缺（哪怕只有别的页有）', () => {
    const p2 = textPage('p2')
    const d: ReportDoc = { ...doc(), pages: [...doc().pages!, p2] }
    const two = insertFilterCell(d, 'p2')!.doc
    expect(hasFilterCell(two)).toBe(true)
    expect(hostlessFilterIds(two)).toEqual([])
    // 「别页有格子」也算有家：p1 不用再补一格
    expect(filterCellOf(two.pages![0])).toBeUndefined()
  })

  it('`insertFilterCell`：格子落在页顶整行、其余组件整体下移它那几行', () => {
    const before = doc()
    const r = insertFilterCell(before, 'p1')!
    expect(r.componentId).toBeTruthy()
    const cell = comps(r.doc).find((c) => c.id === r.componentId)!
    expect(cell.type).toBe('filter')
    expect(cell.layout).toEqual({ x: 0, y: 0, w: 12, h: 2 })
    // 表格让出那两行（下移不改变任何两件东西的相对顺序）
    expect(yOf(r.doc, 'c1')).toBe(2)
    // **不动传进来的那份**（调用方可能就是拿它当「已保存」基准的）
    expect(yOf(before, 'c1')).toBe(0)
    expect(comps(before)).toHaveLength(1)
  })

  it('`insertFilterCell`：窗口往下走、**子卡一个字节都不动**（它的坐标是相对父的）', () => {
    // 子卡的 `layout` 从 D3.8 起是**相对父的内容区**的——sidecar 那条 `PANEL_CHILD_OUTSIDE`
    // 就是按这个读的（`子卡.y + 子卡.h ≤ 内容区行数`，见 `_validate_page_panels`）。父往下走，
    // 子卡**自动**跟着走；再给它 +2 是把它在窗口内部又推下去两行。内容区被填满时（子卡顶到
    // 最底那一行，很常见）当场越界 → 存盘被判 `PANEL_CHILD_OUTSIDE`，而屏幕上什么都不报，
    // 症状就是**「无法保存」**（2026-09-27 晚用户在 `会话 10/新建报表.json` 的 p_1 上撞到）。
    const d = withPanel([])
    const before = comps(d).find((c) => c.id === 'c1')!
    const r = insertFilterCell(d, 'p1')!
    expect(yOf(r.doc, 'P')).toBe(2)
    const kid = comps(r.doc).find((c) => c.id === 'c1')!
    expect(kid.layout).toEqual(before.layout)
    // 而它在页面上确实跟着窗口下了两行：内容区从页第 3 行起（去掉一行标题栏）
    const P = comps(r.doc).find((c) => c.id === 'P')!
    expect(P.layout.y + 1).toBe(3)
    // 尺寸一字未变 ⇒ 子卡仍在内容区里，这条题面（`c1` 高 4、内容区 5 行）本来就只有 1 行余量
    expect(kid.layout.y + kid.layout.h).toBeLessThanOrEqual(P.layout.h - 1)

    // 真机那一份的形状：子卡**正好填满**内容区（高 5 = 窗口 6 行 − 标题栏 1 行）。
    // 老的「父子一起 +2」在这里当场越界（2 + 5 = 7 > 5），而那正是用户看到的「无法保存」。
    const full = doc()
    comps(full)[0] = { id: 'k', type: 'table', layout: { x: 0, y: 0, w: 12, h: 5 }, data: { query: {} } }
    comps(full).push({ id: 'Q', type: 'panel', layout: { x: 0, y: 0, w: 12, h: 6 },
                       panel: { title: '华东区' }, children: ['k'] } as ReportComponent)
    const filled = insertFilterCell(full, 'p1')!.doc
    const Q = comps(filled).find((c) => c.id === 'Q')!
    const k = comps(filled).find((c) => c.id === 'k')!
    expect(k.layout).toEqual({ x: 0, y: 0, w: 12, h: 5 })   // 一个字节都没动
    expect(k.layout.y + k.layout.h).toBeLessThanOrEqual(Q.layout.h - 1)  // 5 ≤ 5，仍在内容区里
  })

  it('`insertFilterCell`：**一页可以摆好几格**（2026-09-27 撤掉「一页一个」），第二格走同一条规矩', () => {
    const once = insertFilterCell(doc(), 'p1')!
    // 一页再来一格：同一条筛选器在页首、页尾各摆一份，读者在页尾就不必先滚回页首
    const twice = insertFilterCell(once.doc, 'p1')!
    expect(twice.componentId).not.toBe(once.componentId)
    expect(comps(twice.doc).filter((c) => c.type === 'filter')).toHaveLength(2)
    // 第二格**也落在页顶**、其余整体下移——只有一条规矩，落点随后由作者拖
    const second = comps(twice.doc).find((c) => c.id === twice.componentId)!
    expect(second.layout).toEqual({ x: 0, y: 0, w: 12, h: 2 })
    expect(yOf(twice.doc, once.componentId)).toBe(2)
    expect(yOf(twice.doc, 'c1')).toBe(4)
    // **不动传进来的那份**（第二格这条也一样）
    expect(comps(once.doc).filter((c) => c.type === 'filter')).toHaveLength(1)
    // 返回 `null` 只剩「页不在这份文档里」一种情形（调用方按 id 找页）
    expect(insertFilterCell(twice.doc, '没这页')).toBeNull()
  })

  it('`removeFilterCell`：删掉唯一一格时，那几条**没有别处可放**的筛选器一并删掉', () => {
    const d = insertFilterCell(doc(), 'p1')!.doc
    const fx = filterCellOf(d.pages![0])!.id
    const out = removeFilterCell(d, 'p1', fx)
    expect(comps(out)).toHaveLength(1)
    // 键**整个去掉**，不留一个空数组（那是另一个形状，与 `setFilters` 同一条规矩）
    expect('filters' in out).toBe(false)
  })

  it('`removeFilterCell`：还有别的宿主时那几条留着（挪格子＝先加后删，中间那步不该带走它们）', () => {
    // 宿主一：另一个页面上的格子
    const d = { ...insertFilterCell(doc(), 'p1')!.doc }
    const d2: ReportDoc = { ...d, pages: [...d.pages!, textPage('p2')] }
    const two = insertFilterCell(d2, 'p2')!.doc
    const out = removeFilterCell(two, 'p1', filterCellOf(two.pages![0])!.id)
    expect(out.filters!.map((f) => f.id)).toEqual(['f1', 'f2'])
    // 宿主二：窗口标题栏。这一条被列上 → 只剩它留着，另一条跟着格子走
    const withCell = insertFilterCell(withPanel(['f1']), 'p1')!.doc
    const out2 = removeFilterCell(withCell, 'p1', filterCellOf(withCell.pages![0])!.id)
    expect(out2.filters!.map((f) => f.id)).toEqual(['f1'])
  })

  it('`removeFilterCell`：**同页还有一格时一条都不删**（撤一格 ≠ 撤筛选栏）；删到最后一格才收尾', () => {
    const twice = insertFilterCell(insertFilterCell(doc(), 'p1')!.doc, 'p1')!
    const cells = comps(twice.doc).filter((c) => c.type === 'filter')
    expect(cells).toHaveLength(2)
    // 删第一格（作者摆在前面的那一格）——这一页还剩一格画着同一排控件，筛选器**都还有家**
    const out = removeFilterCell(twice.doc, 'p1', cells[0].id)
    expect(comps(out).filter((c) => c.type === 'filter')).toHaveLength(1)
    expect(out.filters!.map((f) => f.id)).toEqual(['f1', 'f2'])
    expect(hostlessFilterIds(out)).toEqual([])
    // 再删剩下的那一格：这回真的没家了，键整个去掉
    const last = comps(out).filter((c) => c.type === 'filter')[0].id
    expect('filters' in removeFilterCell(out, 'p1', last)).toBe(false)
  })

  it('`removeFilterCell`：传进来的不是筛选器格子就原样返回（同一份引用）', () => {
    const d = doc()
    expect(removeFilterCell(d, 'p1', 'c1')).toBe(d)
  })

  it('`filterCellLossOf`：判的是「删掉之后还有没有家」，**与删的是第几格无关**', () => {
    const d = insertFilterCell(doc(), 'p1')!.doc
    expect(filterCellLossOf(d, 'p1', filterCellOf(d.pages![0])!.id)).toBe(2)
    // 被窗口列上的那条不算丢
    const mixed = insertFilterCell(withPanel(['f1']), 'p1')!.doc
    expect(filterCellLossOf(mixed, 'p1', filterCellOf(mixed.pages![0])!.id)).toBe(1)
    // 同页两格：**删哪一格都是 0**（另一格还在画着同一排控件）。这条钉的是**答案**、与「删的是
    // 第几格」无关——旧写法那句「只认第一格」在这儿恰好也给出 0（真会丢的那一格必然是数组里
    // 第一格），所以它不是新旧写法的对照，是把三种输入（一格 / 两格 / 非格子）的答案一起钉住
    const twice = insertFilterCell(d, 'p1')!
    const cells = comps(twice.doc).filter((c) => c.type === 'filter')
    for (const c of cells) expect(filterCellLossOf(twice.doc, 'p1', c.id)).toBe(0)
    // 别的卡片（确认框那一支根本不会问它）恒为 0
    expect(filterCellLossOf(d, 'p1', 'c1')).toBe(0)
    expect(filterCellLossOf(twice.doc, 'p1', 'c1')).toBe(0)
  })

  it('设计器那三处接线：加走 `insertFilterCell`、删走 `removeFilterCell` 并报数、回落栏没了', () => {
    const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
    expect(designer).toContain('const f = insertFilterCell(draft, page.id)')
    expect(designer).toContain('update(removeFilterCell(draft, page.id, selected.id))')
    expect(designer).toContain('const filterCellLoss = selected?.type === \'filter\' && page ? filterCellLossOf(draft, page.id, selected.id) : 0')
    // 回落栏那一支（`!docHasFilter && pageFilters.length`）整条撤掉，连它的判据一起
    expect(designer).not.toContain('docHasFilter')
    expect(designer).not.toContain('filters={pageFilters}')
  })

  it('「一页一个」那三处一起撤：主组件那道闸、左栏置灰、它读的那个键', () => {
    /* 一页可以摆好几格（2026-09-27 用户：「筛选器不要限制个数，一页中可以多个，这样可以满足
       在不同地方放置方便使用」）。**三处是一个整体**：主组件不再短路、左栏不再置灰、语言包里
       那句「一页放一个就够」不再有人念——漏掉任何一处，屏幕上都会留一句与能力相反的话。 */
    const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
    const palette = readFileSync(new URL('../components/ReportPalette.tsx', import.meta.url), 'utf8')
    expect(designer).not.toContain('pageHasFilter')
    expect(designer).not.toContain('palette.filterFull')
    expect(palette).not.toContain('filterUsed')
    expect(palette).not.toContain('palette.filterFull')
    // 图片那一条（`MAX_IMAGES`）与它无关，别连坐
    expect(palette).toContain('imagesFull')
    for (const url of [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]) {
      expect(readFileSync(url, 'utf8'), `${url.pathname} 里还留着「一页放一个」那句话`).not.toContain('filterFull')
    }
  })

  it('sidecar 那条「一页最多一个」撤了；视图里不放那一条留着', () => {
    const py = readFileSync(new URL('../../src-tauri/resources/office-service/office_service/report_schema.py', import.meta.url), 'utf8')
    // 按**带引号的字面量**找：散文（注释）里提到这个名字用的是反引号，不会撞上——「注释是散文、
    // 判据是文本扫描」那条纪律在这儿的具体落法
    expect(py).not.toContain('"DUPLICATE_FILTER"')
    // 视图页那一格都不放（理由与「几格」无关：视图与正文是两个展示面）
    expect(py).toContain('"VIEW_HAS_FILTER"')
    // 「有没有落脚点」那条照旧——多摆一格不是多一条命
    expect(py).toContain('"FILTER_NO_CELL"')
  })

  it('删格子那句确认文案：代码要的那个键，两份语言包里真有（`defaultValue` 只兜键缺失）', () => {
    /* 抠的是**代码里那个键**，不是往这儿抄一份键名：抄一份的话，代码改名而语言包没跟着改，
       这一条照样绿，屏幕上退回 `defaultValue`——**一个字都不动、也不报错**（本仓 2026-09-04、
       2026-09-26、2026-09-27 各栽过一次，最近这次是代码写 `design.filter.*`、包里落的
       `design.filterCell.*`，两边都「看着对」）。 */
    const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
    const m = /t\('(ai\.report\.design\.[\w.]+)',\s*\{\s*n: filterCellLoss/.exec(designer)
    expect(m, '没找到「删格子」那句 t(…)，或者它不再按 `n:` 报数——换写法了？').not.toBeNull()
    const dotted = m![1]
    for (const url of [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]) {
      let node: unknown = JSON.parse(readFileSync(url, 'utf8'))
      for (const seg of dotted.split('.')) node = (node as Record<string, unknown> | undefined)?.[seg]
      expect(typeof node, `${url.pathname} 缺 ${dotted}`).toBe('string')
      // 占位符也得在：这句要报「丢几条」，少一个花括号屏幕上就是个报不出数的句子
      expect(node as string, `${url.pathname} 的 ${dotted} 少了 {{n}}`).toContain('{{n}}')
    }
  })
})

/** **对比卡的排序与「只看前 N 行」**（§22.10 G2，`docs/REPORT-ENHANCEMENTS-PLAN.md`）。
 *
 *  与上面那几组同款：面板没有单测（本仓没有组件测试基建），所以**读源码守形状**。三条各有一个
 *  「看着对、实际不生效」的退化样子：
 *  ①写回把键名写错（或漏掉 `dir`）→ 拨了没反应，而 `compare` 那棵树看着也像是对的；
 *  ②指标卡上照样出这两颗 → 拨完存盘被 sidecar 拒（`BAD_COMPARE`，理由在 kpi 那一支）；
 *  ③上限自己写一个数 → 与导出面那枚常量分家，画出来的行数与校验器认的不是一回事。 */
describe('对比卡的排序与前 N：面板接上了', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')

  it('两样都写进 `compare`，且**指标卡上一律不写**（那张卡只有一行）', () => {
    expect(panel).toContain('if (sort?.by) next.sort = { by: sort.by, dir: sort.dir }')
    expect(panel).toContain('if (top !== undefined) next.top = top')
    // 指标的来源必须是「这一格改了就用新的、没改就还是原来那份」——直接读 `spec` 的话，
    // 从「不排」拨回某一列会读到自己刚写下去的空值
    expect(panel).toContain("const sort = !isKpi && 'sort' in patch ? patch.sort : spec.sort")
    expect(panel).toContain("const top = !isKpi && 'top' in patch ? patch.top : spec.top")
  })

  it('上限与导出面**共用同一枚常量**（各写一个数迟早分家）', () => {
    expect(panel).toContain('max={COMPARE_TOP_MAX}')
    // 认的是「同一句 import 里带着它」，不是那串字面量：这一行会随别的新常量插进来而重排
    // （§22.10 第 2 批就往前面插了 `COMPARE_TITLE_MAX`），钉死字面量的话每次都得改这一条，
    // 而它守的其实是「面板自己写了个数」那件事。
    expect(panel).toMatch(/import \{[^}]*\bCOMPARE_TOP_MAX\b[^}]*\} from '\.\.\/lib\/report-compare'/)
  })

  it('那九把键在两份语言包里都有，且不是键名冒充', () => {
    const keys = [
      'compareSort',
      'compareSortHint',
      'compareSortNone',
      'compareSortLabel',
      'compareSortAsc',
      'compareSortDesc',
      'compareTop',
      'compareTopHint',
      'compareTopPlaceholder',
    ]
    for (const url of [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]) {
      const pack = JSON.parse(readFileSync(url, 'utf8'))?.ai?.report?.design?.panel as Record<string, string>
      expect(pack, url.pathname).toBeTruthy()
      for (const k of keys) {
        expect(pack[k], `${url.pathname} 缺 design.panel.${k}`).toBeTruthy()
        expect(pack[k], `${url.pathname} 的 design.panel.${k} 像是键名`).not.toContain('panel.')
      }
    }
  })
})

/** **对比卡的表尾合计行**（§22.10 G3，`docs/REPORT-ENHANCEMENTS-PLAN.md`）。
 *
 *  与上面两组同款（面板没有单测，读源码守形状），但它比那两组多守一层：这一项是全七项里
 *  **唯一要碰取数的一批**（`wantsTotals` 那一行 + 设计器那份记账），而漏掉它的症状是
 *  「开关拨得动、屏幕上那一行就是不出来」——屏上一点红都不给，只能靠这三处判据。
 *  另一处最容易漏的是**成本**：标了这张卡就多取一次数，那句话得写在提示里。 */
describe('对比卡的表尾合计行：面板接上了，取数那一行也带上了', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')
  const sources = readFileSync(new URL('../lib/report-sources.ts', import.meta.url), 'utf8')
  const dataset = readFileSync(new URL('../lib/report-dataset.ts', import.meta.url), 'utf8')

  it('开关写进 `compare.totals`：关掉 = 不写这个键；指标卡上一律不写', () => {
    expect(panel).toContain('const dimCount = (comp.data?.query?.dimensions ?? []).length')
    // 与 `sort`/`top` 同一条：改了就用新的、没改还是原来那份（直接读 `spec` 会把刚拨的那一下吞掉）
    expect(panel).toContain("const totals = !isKpi && 'totals' in patch ? patch.totals : spec.totals")
    expect(panel).toContain('if (totals) next.totals = true')
    expect(panel).toContain("onChange={(v) => write({ totals: v || undefined })}")
  })

  it('那颗开关在 `!isKpi` 那一节里面（写出口掐掉了，屏上也不能摆）', () => {
    const guard = panel.indexOf('{!isKpi && (')
    const head = panel.indexOf("'ai.report.design.panel.compareHeadNone'")
    const block = panel.slice(guard, panel.indexOf('</>', head))
    expect(block).toContain("'ai.report.design.panel.totals'")
    // 没有分组维度时置灰并说明理由（这张卡本来就只有一行，表尾是重影）——与表格那颗同一句
    expect(block).toContain('disabled={!dimCount}')
    expect(block).toContain("hint={dimCount ? t('ai.report.design.panel.compareTotalsHint') : t('ai.report.design.panel.totalsNeedsDim')}")
  })

  it('取数那一层认这个键，多取的那一次也带上了 `compare`（不带 = 回来的是没有对照的一行）', () => {
    // ①要数的那一面：对比卡分支只看 `compare.totals`（顶层那个是平面表的表尾，两件事）
    expect(sources).toContain("if (comp.type === 'compare') return comp.compare?.totals === true")
    // ②清维度那一次要把 `compare` 带过去：`cubeTotalsFor` 里那一行；漏了的话对照那一列变成
    //   本期的重影，合计行印的是「差额 0、持平」——与它上面那几行当众对不上，而屏幕上
    //   「开关拨了、行也出来了」，看着像数据本来就是平的（数值守卫在 `report-dataset.spec.ts`）
    expect(dataset).toContain('if (view.compare) cleared.compare = view.compare')
  })

  it('三把键在两份语言包里都有，且不是键名冒充', () => {
    // `totals` 与 `totalsNeedsDim` 是**表格那颗开关的原句**（同一件事同一句话，不另造一份）
    const keys = ['totals', 'totalsNeedsDim', 'compareTotalsHint']
    for (const url of [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]) {
      const pack = JSON.parse(readFileSync(url, 'utf8'))?.ai?.report?.design?.panel as Record<string, string>
      expect(pack, url.pathname).toBeTruthy()
      for (const k of keys) {
        expect(pack[k], `${url.pathname} 缺 design.panel.${k}`).toBeTruthy()
        expect(pack[k], `${url.pathname} 的 design.panel.${k} 像是键名`).not.toContain('panel.')
      }
    }
  })
})

/** **对比卡的版面六档**（§22.10 S1–S4 + S5，`docs/REPORT-ENHANCEMENTS-PLAN.md`）。
 *
 *  与上面那组同款（面板没有单测，读源码守形状），但**档名那一份不在这儿抄**：认哪几档的真源在
 *  sidecar 的白名单里，所以判据是「拿它那三张表**逐个喂给** TS 的归一化」——行为对拍。
 *  抄一份键名的话，哪天 sidecar 加一档而 TS 没加（或反过来），这一条照样绿，而用户看到的是
 *  「面板上拨得到、存盘被拒」或者「存得下但画不出来」。 */
describe('对比卡的版面六档：面板接上了，档名两边同源', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')
  const py = readFileSync(
    new URL('../../src-tauri/resources/office-service/office_service/report_schema.py', import.meta.url),
    'utf8',
  )
  /** 从 py 那几行白名单里抠出档名（**不写死**：真源就是那几行）。
   *  元组与集合两种写法都收（`("a", "b")` 与 `{"a", "b"}`）。 */
  const pyList = (name: string): string[] => {
    const m = new RegExp(`${name} = [({]([^)}\\n]*)[)}]`).exec(py)
    expect(m, `report_schema.py 里没有 ${name}`).not.toBeNull()
    return [...m![1].matchAll(/"([\w-]+)"/g)].map((x) => x[1]).sort()
  }

  it('六档都写进 `style`，且**指标卡上一律不写**（那张卡没有表格，sidecar 会拒）', () => {
    expect(panel).toContain('const style = compareStyleOf(comp)')
    // 每次写都带上它：`next` 从零搭起，漏掉这一行就变成「改一下对照值，标题没了」
    expect(panel).toContain("const st = isKpi ? undefined : ('style' in patch ? patch.style : style)")
    expect(panel).toContain('const styleOut = st ? compareStyleWrite(st) : undefined')
    expect(panel).toContain('if (styleOut) next.style = styleOut')
    // 拨一格 = `{...style, 某一档}`——直接写 `{}` 的话其余几档会被抹掉
    expect(panel).toContain('onChange={(e) => write({ style: { ...style, title: e.target.value } })}')
    expect(panel).toContain('onChange={(v) => write({ style: { ...style, tier: v as ReportCompareTier } })}')
  })

  it('六颗控件都在 `!isKpi` 那一节里面（写出口掐掉、屏上也不能摆）', () => {
    const guard = panel.indexOf('{!isKpi && (')
    expect(guard, '面板里没有 `!isKpi && (` 那一节').toBeGreaterThan(-1)
    const head = panel.indexOf("'ai.report.design.panel.compareHeadNone'")
    expect(head).toBeGreaterThan(guard)
    // 那一节的收尾：最后一个 `</>`（这一节里没有嵌套的 Fragment）
    const block = panel.slice(guard, panel.indexOf('</>', head))
    for (const k of ['compareTitle', 'compareTier', 'compareDensity', 'compareZebra', 'compareHead', 'compareBarStyle']) {
      expect(block, `${k} 不在非指标卡那一节里`).toContain(`'ai.report.design.panel.${k}'`)
    }
  })

  it('标题的上限与导出面**共用同一枚常量**（各写一个数迟早分家）', () => {
    expect(panel).toContain('maxLength={COMPARE_TITLE_MAX}')
    expect(panel).toMatch(/import \{[^}]*\bCOMPARE_TITLE_MAX\b[^}]*\} from '\.\.\/lib\/report-compare'/)
    // 同一个数在 py 那份校验器里（`title.strip()` 那一条）
    expect(/COMPARE_TITLE_MAX = (\d+)/.exec(py)?.[1]).toBe(String(COMPARE_TITLE_MAX))
  })

  it('四张表的档名与 py 的 whitelist **互相认**（少一个方向就是「拨得到存不下」或「存得下画不出」）', () => {
    // 方向一：py 认的每一档，TS 的归一化也认（不认就退回缺省——面板上拨一下毫无反应）
    for (const tier of pyList('COMPARE_STYLE_TIERS') as ReportCompareTier[]) {
      expect(compareStyleOf({ compare: { style: { tier } } }).tier, `TS 不认识字号档 ${tier}`).toBe(tier)
    }
    for (const density of pyList('COMPARE_STYLE_DENSITIES') as ReportCompareDensity[]) {
      expect(compareStyleOf({ compare: { style: { density } } }).density, `TS 不认识行距档 ${density}`).toBe(density)
    }
    for (const head of pyList('COMPARE_STYLE_HEADS') as ReportCompareHead[]) {
      expect(compareStyleOf({ compare: { style: { head } } }).head, `TS 不认识表头档 ${head}`).toBe(head)
    }
    for (const bar of pyList('COMPARE_STYLE_BARS') as ReportCompareBar[]) {
      expect(compareStyleOf({ compare: { style: { bar } } }).bar, `TS 不认识条样式档 ${bar}`).toBe(bar)
    }
    // 方向二：TS 认的每一档都在 py 的白名单里（不在就是存盘被拒，而屏幕上一点提示都没有）
    expect(pyList('COMPARE_STYLE_TIERS')).toEqual(Object.keys(COMPARE_TIERS).sort())
    expect(pyList('COMPARE_STYLE_DENSITIES')).toEqual(Object.keys(COMPARE_DENSITY).sort())
    expect(pyList('COMPARE_STYLE_HEADS')).toContain('plain')
    // 条样式那一档 TS 这边**没有第三张表可对**（只有一条联合类型，运行时列不出来），所以对的是
    // 面板上那三颗自己的字面量——它才是「作者拨得到的那三档」。
    const barOpts = [...panel.matchAll(/\{ value: '(rail|delta|duo)', label: t\('ai\.report\.design\.panel\.compareBarStyle/g)]
      .map((m) => m[1])
      .sort()
    expect(barOpts, '面板上那三颗没抠到（锚点没了的话下面两条会恒真）').toEqual(['delta', 'duo', 'rail'])
    expect(pyList('COMPARE_STYLE_BARS')).toEqual(barOpts)
    // 六个键名两个方向都对得上（面板写的、py 收的、导出面读的是同一批字）
    expect(pyList('COMPARE_STYLE_KEYS')).toEqual(['bar', 'density', 'head', 'tier', 'title', 'zebra'])
  })

  it('那二十八把键在两份语言包里都有，且不是键名冒充', () => {
    // 与上面那组同一个理由：改代码时语言包没跟着改，屏幕上会**静默**退回 `defaultValue`
    // （中文看不出、英文那半边是英文兜底），所以这里抠的是键在不在、值是不是键名本身
    const keys = [
      'compareTitle', 'compareTitleHint', 'compareTitlePlaceholder',
      'compareTier', 'compareTierHint', 'compareTierNote', 'compareTierBody', 'compareTierSub', 'compareTierTitle',
      'compareDensity', 'compareDensityHint', 'compareDensityCompact', 'compareDensityCozy', 'compareDensityLoose',
      'compareZebra', 'compareZebraHint', 'compareZebraOff', 'compareZebraOn',
      'compareHead', 'compareHeadHint', 'compareHeadPlain', 'compareHeadTinted', 'compareHeadNone',
      'compareBarStyle', 'compareBarStyleHint', 'compareBarStyleRail', 'compareBarStyleDelta', 'compareBarStyleDuo',
    ]
    for (const url of [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]) {
      const pack = JSON.parse(readFileSync(url, 'utf8'))?.ai?.report?.design?.panel as Record<string, string>
      expect(pack, url.pathname).toBeTruthy()
      for (const k of keys) {
        expect(pack[k], `${url.pathname} 缺 design.panel.${k}`).toBeTruthy()
        expect(pack[k], `${url.pathname} 的 design.panel.${k} 像是键名`).not.toContain('panel.')
      }
    }
    // 面板上这二十八把键都真的用到了（多写了键没人用，也是「改了没生效」的一种）
    for (const k of keys) expect(panel, `面板没用到 ${k}`).toContain(`ai.report.design.panel.${k}`)
  })
})

/** **对比卡的条件格式**（§22.10 G4，`docs/REPORT-ENHANCEMENTS-PLAN.md`）。
 *
 *  与上面几组同款（面板没有单测，读源码守形状），这一批多守两层：
 *  ① 四个**保留列键**在 TS（`COMPARE_VALUE_KEYS`）与 sidecar（`COMPARE_FORMAT_COLS`）两处必须
 *  互相认——只认一个方向的样子分别是「面板上配得下去、存盘被拒」与「存得下、屏上一点变化都没有」；
 *  ② 面板那一列下拉印的是**中文列名**（表头那一批键），不是键名本身：这张卡的四个取址是保留键，
 *  直接印出来就是一处语言泄漏。剩下一条是这一批特有的**存量**面——按度量名写的旧规则在这张卡上
 *  不生效，但它照旧列得出来、删得掉（抹掉它等于用户没地方改）。 */
describe('对比卡的条件格式：面板接上了，保留列键两边同源', () => {
  const panel = readFileSync(new URL('../components/ReportPropertyPanel.tsx', import.meta.url), 'utf8')
  const py = readFileSync(
    new URL('../../src-tauri/resources/office-service/office_service/report_schema.py', import.meta.url),
    'utf8',
  )
  /** 从 py 那一行人写集合里抠出键名（**不写死**：真源就是那一行）。与上面那组同一个写法。 */
  const pyList = (name: string): string[] => {
    const m = new RegExp(`${name} = [({]([^)}\\n]*)[)}]`).exec(py)
    expect(m, `report_schema.py 里没有 ${name}`).not.toBeNull()
    return [...m![1].matchAll(/"([\w-]+)"/g)].map((x) => x[1]).sort()
  }

  it('四个保留列键**单一来源**：候选列由 `COMPARE_VALUE_KEYS` 铺，印的是表头那批字', () => {
    expect(panel).toMatch(/import \{[^}]*\bCOMPARE_VALUE_KEYS\b[^}]*\} from '\.\.\/lib\/report-compare'/)
    // 键名出去、中文名进来：`ai.report.compare.*` 就是表头那四个词（不另造一份文案）
    expect(panel).toContain('COMPARE_VALUE_KEYS.map((k) => ({ value: k as string, label: t(`ai.report.compare.${k}`) }))')
    expect(panel).toContain('<FormatFields comp={comp} cols={formatCols} onChange={props.onChange} />')
    // 其余各型两半相同（印列名本身）——这条是阴性对照：改错了整块会一起变
    expect(panel).toContain(': outCols.map((c) => ({ value: c, label: c }))')
  })

  it('对比卡只给**阈值**一档，新建的那条也是阈值（建成色阶的话屏幕上只剩一个改不回去的下拉）', () => {
    expect(panel).toMatch(/comp\.type === 'compare'\s*\?\s*\['threshold'\]/)
    expect(panel).toContain('? newFormatRule(\'threshold\', firstFree(colOptions, rules.map((x) => x.col)))')
  })

  it('差额率那一列挂了「这是比值」的提示，别的列不给一句用不上的话', () => {
    // 0.05 才是 5%：两列单位不同（差额是钱），写 5 那条规则一条都命中不了
    expect(panel).toContain("title={r.col === 'pct' ? t('ai.report.design.panel.formatPctHint') : ''}")
  })

  it('存量里按**度量名**写的那条照旧列得出来、删得掉（它在这张卡上不生效，但用户得有地方改）', () => {
    // 候选 = 保留键 ∪ 定义里已配过的列名；认不出的**原样印键名**（不是抹掉）
    expect(panel).toContain('const colOptions = [...new Set([...cols.map((c) => c.value), ...rules.map((r) => r.col).filter((c): c is string => !!c)])]')
    expect(panel).toContain('const colLabel = (v: string) => cols.find((c) => c.value === v)?.label ?? v')
  })

  it('四个键与那一档 kind 在 TS 与 py 之间**互相认**（少一个方向就是「配得到存不下」）', () => {
    expect(COMPARE_VALUE_KEYS).toEqual(['cur', 'base', 'diff', 'pct'])
    expect(pyList('COMPARE_FORMAT_COLS')).toEqual([...COMPARE_VALUE_KEYS].sort())
    expect(/COMPARE_FORMAT_KIND = "(\w+)"/.exec(py)?.[1]).toBe('threshold')
  })

  it('五个键在两份语言包里都有，且不是键名冒充', () => {
    for (const url of [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]) {
      const doc = JSON.parse(readFileSync(url, 'utf8')) as Record<string, never>
      const cmp = ((doc as unknown as { ai: { report: { compare: Record<string, string> } } }).ai.report.compare)
      for (const k of COMPARE_VALUE_KEYS) {
        expect(cmp[k], `${url.pathname} 缺 ai.report.compare.${k}`).toBeTruthy()
        expect(cmp[k], `${url.pathname} 的 ai.report.compare.${k} 像是键名`).not.toBe(k)
      }
      const pack = (doc as unknown as { ai: { report: { design: { panel: Record<string, string> } } } })
        .ai.report.design.panel
      expect(pack.formatPctHint, `${url.pathname} 缺 design.panel.formatPctHint`).toBeTruthy()
      expect(pack.formatPctHint, `${url.pathname} 的 design.panel.formatPctHint 像是键名`).not.toContain('panel.')
    }
  })
})

/** **画布拖不动**那一类（用户口径 2026-10-09：「报表画布无法编辑」）。
 *
 *  真机定位到的那一条：`const fits = Object.values(nexts).every(inBounds)` —— `every` 会把
 *  **下标**当第二个实参递给回调，而 `inBounds(l, maxRows = 20)` 的第二个形参正是 `maxRows`：
 *  第一件的下标是 **0** ⇒ `h <= 0` 当场为假 ⇒ `fits` **恒为 false** ⇒ `s.valid` 恒假 ⇒
 *  每一次拖动都被判「越界/撞窗口」，松手弹回。屏幕上是「怎么拖都不动」，控制台一声不响。
 *
 *  这条坑在 `8e1028a^` 那份老代码里就有（逐字搬过来时一并继承），所以判据钉在源码上：
 *  改写回 `every(inBounds)` 当场红。 */
describe('拖动落点那句必须写成箭头（`every` 的下标会坐进 `maxRows`）', () => {
  const dir = new URL('../components/', import.meta.url)
  const designer = readFileSync(new URL('ReportDesigner.tsx', dir), 'utf8')
  const layout = readFileSync(new URL('../lib/report-layout.ts', import.meta.url), 'utf8')

  it('`inBounds` 的第二个形参确实是 `maxRows`（前提变了这条判据得跟着改）', () => {
    expect(layout).toContain('export function inBounds(l: ReportLayout, maxRows: number = MAX_LAYOUT_H)')
  })

  it('源码里那句是**箭头**（2026-10-16 起还多带一个 `maxRows`），不是 `.every(inBounds)`', () => {
    // 箭头的形状是这条判据的正身；`maxRows` 那一档是 2026-10-16 加的：**窗口的高由内容决定、
    // 没有上限**（`fitPanelsInPage`），拿 20 去量它就会把「三张 8 行的卡进框」判成越界 ⇒
    // 整笔变红、松手弹回（用户那句「窗口内也是流式，为什么撑不开」的现场）。
    expect(designer).toContain('const fits = Object.entries(shown).every(([id, l]) => {')
    expect(designer, '`every(inBounds)` 又回来了：下标 0 会坐进 maxRows，fits 恒 false、画布整个拖不动').not.toContain('.every(inBounds)')
    // 2026-10-16：换层那一趟还要按**折到目标层之后**那一份判（见 `inTarget` 那三行）
    expect(designer).toContain('const rect = inTarget ? toTarget(id, l, ctrlTarget) : l')
  })
})

/* ------------------------------ 跨页搬卡（2026-10-15） ------------------------------ */

/** **把一件搬到另一页**（用户口径 2026-10-15：「拖动元件滚动的时候也要和 ICK 那样」）。
 *  画布上「拖到别的页」松手时走的就是它：源页摘掉、目标页接上、版式按落点写。
 *  三条边界与 ick 逐条对应（顶层件 / 一页至少留一个 / 别的页一字不动），一条写错都是「存盘才报」。 */
describe('moveComponentToPage：顶层件换页、窗口带子卡、别的都不许动', () => {
  /** 两页的文档：p_1 上两张卡（kpi + table），p_2 空着。 */
  const twoPages = (): ReportDoc => {
    const d = addPage(blank(), '第 2 页', 'x')!
    return { ...d, pages: d.pages.map((p) => (p.id === 'p_1' ? { ...p, components: [...(p.components ?? []), { id: 't_1', type: 'table' as const, layout: { x: 0, y: 4, w: 6, h: 4 }, data: { query: {} } }] } : p)) }
  }
  const compsOf = (d: ReportDoc, id: string) => (d.pages.find((p) => p.id === id)?.components ?? []).map((c) => c.id)

  it('顶层件换页：源页少一件、目标页多一件，版式就是给的那一份', () => {
    const d = twoPages()
    const id = (d.pages.find((p) => p.id === 'p_1')?.components ?? [])[0].id
    const out = moveComponentToPage(d, 'p_1', 'p_2', id, { x: 3, y: 7, w: 6, h: 4 })
    expect(compsOf(out, 'p_1')).not.toContain(id)
    // ⚠️ `addPage` 会给新页放一张起始卡 —— 断言「接在它后面」而不是「只有它」
    expect(compsOf(out, 'p_2')).toEqual([...compsOf(d, 'p_2'), id])
    const landed = (out.pages.find((p) => p.id === 'p_2')?.components ?? []).find((c) => c.id === id)!
    expect(landed.layout).toEqual({ x: 3, y: 7, w: 6, h: 4 })
    // **别的字段原样带走**（查询 / 样式 / 关系都是）——只写 page 与 layout，别的一个字节不动
    expect(landed.data).toEqual((d.pages.find((p) => p.id === 'p_1')?.components ?? []).find((c) => c.id === id)!.data)
    // 页序、页 id、别的页一字不动
    expect(out.pages.map((p) => p.id)).toEqual(d.pages.map((p) => p.id))
    expect(out.pages.find((p) => p.id === 'p_1')?.title).toBe(d.pages.find((p) => p.id === 'p_1')?.title)
  })

  it('窗口跨页 ⇒ 它**声明的子卡**跟着一起走（相对坐标原样，关系不断）', () => {
    let d = twoPages()
    // 框 + 子卡都用现成的两条路造（`wrapPanel` 只圈一张卡会因为没地方而 NO_ROOM）
    const panel0 = addPanel(d, 'p_1', { x: 0, y: 12, w: 12, h: 4 })
    if ('issue' in panel0) throw new Error('夹具没建成框：' + panel0.issue)
    const kid0 = (panel0.doc.pages.find((p) => p.id === 'p_1')?.components ?? []).find((c) => c.id !== panel0.panelId)!.id
    d = reparent(panel0.doc, 'p_1', kid0, panel0.panelId, 900)
    const panel = (d.pages.find((p) => p.id === 'p_1')?.components ?? []).find((c) => c.type === 'panel')!
    const kids = (panel.children ?? []).length
    expect(kids, '夹具里这个框一个子卡都没有，这条判据等于没跑').toBeGreaterThan(0)
    const out = moveComponentToPage(d, 'p_1', 'p_2', panel.id, { x: 0, y: 0, w: 6, h: 6 })
    expect(compsOf(out, 'p_2')).toHaveLength(compsOf(d, 'p_2').length + 1 + kids)
    const moved = (out.pages.find((p) => p.id === 'p_2')?.components ?? []).find((c) => c.id === panel.id)!
    expect((moved.children ?? []).length).toBe(kids)
    // 源页只剩没进框的那一张
    expect(compsOf(out, 'p_1')).toHaveLength((d.pages.find((p) => p.id === 'p_1')?.components ?? []).length - 1 - kids)
  })

  it('🔴 带父的件**拒**（子卡的坐标是相对父的，换页要连父一起搬 —— 那是另一条路）', () => {
    const d = twoPages()
    // 框落在**下面那一片空处**（p_1 上面已经有卡了，y=0 那儿没地方）
    const panel = addPanel(d, 'p_1', { x: 0, y: 12, w: 12, h: 4 })
    if ('issue' in panel) throw new Error('夹具没建成框：' + panel.issue)
    const kid = (panel.doc.pages.find((p) => p.id === 'p_1')?.components ?? []).find((c) => c.id !== panel.panelId)!.id
    // 子卡的坐标是**相对父**的（`reparent` 那一步折算过）—— 换页要连父一起搬，所以这一档必须拒
    const withKid = reparent(panel.doc, 'p_1', kid, panel.panelId, 900)
    const panelNow = withKid.pages.find((p) => p.id === 'p_1')!.components.find((c) => c.id === panel.panelId)!
    expect((panelNow.children ?? []).length, '夹具没把子卡放进框里').toBe(1)
    expect(moveComponentToPage(withKid, 'p_1', 'p_2', kid, { x: 0, y: 0, w: 3, h: 2 })).toBe(withKid)
  })

  it('🔴 搬完源页会空 ⇒ 拒（一页至少留一个组件，与 removeComponent 同一条）', () => {
    const d = twoPages()
    const one = { ...d, pages: d.pages.map((p) => (p.id === 'p_1' ? { ...p, components: [(p.components ?? [])[0]] } : p)) }
    const id = (one.pages.find((p) => p.id === 'p_1')?.components ?? [])[0].id
    expect(moveComponentToPage(one, 'p_1', 'p_2', id, { x: 0, y: 0, w: 3, h: 2 })).toBe(one)
  })

  it('同一页 / 目标页不存在 / 件不存在 ⇒ 原样返回同一个引用（不抛、不白造一份副本）', () => {
    const d = twoPages()
    const id = (d.pages.find((p) => p.id === 'p_1')?.components ?? [])[0].id
    expect(moveComponentToPage(d, 'p_1', 'p_1', id, { x: 0, y: 0, w: 3, h: 2 })).toBe(d)
    expect(moveComponentToPage(d, 'p_1', 'nope', id, { x: 0, y: 0, w: 3, h: 2 })).toBe(d)
    expect(moveComponentToPage(d, 'p_1', 'p_2', 'nope', { x: 0, y: 0, w: 3, h: 2 })).toBe(d)
  })
})

describe('🔴 拖动预览＝松手那一份算术（预览 vs 改动漏斗）', () => {
  // 病根（第一百六十二轮之前）：预览只算到「槽 + 让位」就画出去，而**提交**那一趟会把空档收掉
  // ⇒ 屏幕上停在一处、松手落到另一处（往下拖一格看着整列让开、收完流等于没动）。
  // ⚠️ 参照物换过一次：第一百八十五轮起，改动漏斗是
  // `clampLayouts(fitPanelHeights(separatePanels(next)))`（从前那支 `packFlow` 已退役）——
  // 判据照旧钉**提交之后真正落定的那一份**：`setLayouts(预览)` 再走一遍漏斗，一个字节都不许变。
  const kpi = (id: string, x: number, y: number, w = 6, h = 6): ReportComponent =>
    ({ id, type: 'kpi', layout: { x, y, w, h } }) as ReportComponent
  const docOf = (): ReportDoc =>
    ({ pages: [{ id: 'p1', title: '甲', components: [kpi('a', 0, 0), kpi('b', 0, 12), kpi('c', 6, 0)] }] }) as unknown as ReportDoc

  it('预览排出来的那一份，就是松手后模型里的那一份（漏斗在它上面跑完仍然逐字节相同）', () => {
    const doc = docOf()
    // 一张卡被拖到 (0, 20)：空档在 6..20 ⇒ 两边都得把它合上、并让 c 的位置逐字节相同
    const rects = { a: { x: 0, y: 20, w: 6, h: 6 } }
    const preview = flowPreview(doc.pages![0], rects)
    const committed = clampLayouts(fitPanelHeights(separatePanels(setLayouts(doc, 'p1', preview)))).pages![0]
    const byId: Record<string, unknown> = {}
    for (const c of committed.components ?? []) byId[c.id] = c.layout
    expect(preview).toEqual(byId)
  })

  it('🔴 预览走的正是提交那一支：`setLayouts(rects)` 那一条路上，预览与提交同源同结果', () => {
    const doc = docOf()
    const rects = { a: { x: 0, y: 20, w: 6, h: 6 } }
    const preview = flowPreview(doc.pages![0], rects)
    // 提交那一趟：先写落点、再跑漏斗 —— 跑完必须**回到预览那一份**（漏斗在预览上是不动点）
    const after = clampLayouts(fitPanelHeights(separatePanels(setLayouts(doc, 'p1', rects))))
    const idAgain = flowPreview(after.pages![0], {})
    expect(idAgain).toEqual(preview)
  })
})

describe('🔴 fitPanelHeights：框随内容长/收 ＋ 页上在它下面的跟着让（第一百八十九轮）', () => {
  const P = (h: number, kids: string[]) => ({ id: 'P', type: 'panel', layout: { x: 0, y: 0, w: 6, h }, children: kids })
  const K = (id: string, y: number, h = 5) => ({ id, type: 'text', layout: { x: 0, y, w: 6, h } })
  const D = (below?: { y: number }) =>
    ({ pages: [{ id: 'p1', title: 't', components: [P(6, ['k']), K('k', 0), K('k2', 6),
      ...(below ? [{ id: 'c1', type: 'text', layout: { x: 0, y: below.y!, w: 6, h: 3 } }] : [])] }] }) as unknown as ReportDoc
  const H = (d: ReportDoc) => (d.pages![0].components!.find((c) => c.id === 'P') as ReportComponent).layout.h
  const Y = (d: ReportDoc, id: string) => (d.pages![0].components!.find((c) => c.id === id) as ReportComponent).layout.y

  it('子卡探出内容区 ⇒ 框长到「标题栏 + 最低那条边」', () => {
    const d = D()
    d.pages![0].components![1].layout.y = 6 // k 压到 6..11
    expect(H(fitPanelHeights(d))).toBe(12) // 1 + 11
  })

  it('子卡收回去 ⇒ 框也跟着收（双向，不是只长不缩）', () => {
    const d = D()
    d.pages![0].components![0].layout.h = 20 // 先摆一个过高的
    expect(H(fitPanelHeights(d))).toBe(6) // 子卡 0..5 ⇒ 1 + 5
  })

  it('🔴 框长高之后，页上在它**下面**（同列）的跟着下移 Δ', () => {
    const d = D({ y: 6 })
    d.pages![0].components![1].layout.y = 6
    const out = fitPanelHeights(d)
    expect(H(out)).toBe(12)
    expect(Y(out, 'c1')).toBe(12) // 原来 6 ⇒ +6（框从 6 长到 12）
  })

  it('框**上面**的不动（只动它下面那条下沿以下的）', () => {
    const d = D()
    d.pages![0].components![1].layout.y = 6
    const above = { id: 'c0', type: 'text', layout: { x: 0, y: 0, w: 6, h: 3 } }
    d.pages![0].components!.push(above as never)
    expect(Y(fitPanelHeights(d), 'c0')).toBe(0)
  })

  it('🔴 同层去重叠：三张全叠在行 1 ⇒ 后两张依次被推到下面（只改 y）', () => {
    const P = { id: 'P', type: 'panel', layout: { x: 0, y: 0, w: 12, h: 20 }, children: ['a', 'b', 'c'] }
    const A = { id: 'a', type: 'text', layout: { x: 0, y: 0, w: 4, h: 8 } }
    const B = { id: 'b', type: 'text', layout: { x: 4, y: 0, w: 4, h: 8 } } // 与 a 并排，不压 ⇒ 不动
    const C = { id: 'c', type: 'text', layout: { x: 0, y: 0, w: 4, h: 8 } } // 压在 a 上 ⇒ 让
    const d = { pages: [{ id: 'p1', title: 't', components: [P, A, B, C] }] } as unknown as ReportDoc
    const out = separatePanels(d)
    const y = (id: string) => (out.pages![0].components!.find((c) => c.id === id) as ReportComponent).layout.y
    expect(y('a')).toBe(0)
    expect(y('b')).toBe(0) // 并排的不动
    expect(y('c')).toBe(8) // 压着 a ⇒ 跳到 a 下面
  })
})

/* ---------------------------------------------------------------------------------------------
   2026-10-16「窗口内要和主画布一样的流式」
   ---------------------------------------------------------------------------------------------
   用户口径原话：「窗口内要和主画布一样的流式，当前问题挺多，你自己来解决」。真机上量到的三条
   病根（都在设计器那一侧）：

   ① **窗口里的子卡根本抓不起来** —— 按框里任意一张子卡，拎起来的是**整只窗口**（真机读数：
      浮层里是 1127×1188 的框）。`PanelBox` 的整只框都是抓握区，同一次 `pointerdown` 把两个
      draggable 都激活了，而 dnd-kit 认的是最后激活的那一个 ⇒ 子卡永远够不着。修法：卡片那层
      的 `onPointerDown` 先 `stopPropagation`（与 `PanelBox` / `ResizeHandle` 同一写法）。
   ② **拖子卡时整页跟着重排** —— `flowPreview` 把**每一层**都收了一遍流 ⇒ 页上 c_49 75→86、
      c_2 69→80、p_23 69→80。拖动只该动**搬运工自己那一层**（`packLayers(…, only)`）。
   ③ **框撑不开** —— 框高封顶在 20 行（那是**单张卡**的行数预算），三张 8 行的卡放进一只框
      ⇒ 第三张露在框外 ⇒ 存盘报 `PANEL_CHILD_OUTSIDE`；而拖动里那条 20 行判据又让整笔变红
      （「窗口内也是流式，为什么撑不开」＋「存盘报纵向越界」就是这么咬在一起的）。
      ⇒ 框高由内容决定、**不封顶**（sidecar 那一侧同步放行）。
   --------------------------------------------------------------------------------------------- */
describe('🔴 窗口内＝主画布那一套：只排自己那一层（2026-10-16）', () => {
  /** 一页：一只 12 栏的窗口 P 装两张子卡；页上另有 k1 / k2 两张卡，中间**刻意留着空档**（10 行）
   *  —— 空档在不在，就是「页那一层有没有被收流」的读数。 */
  const page = (): ReportPage => ({
    id: 'p1',
    title: 't',
    components: [
      { id: 'P', type: 'panel', layout: { x: 0, y: 0, w: 12, h: 11 }, children: ['a', 'b'] },
      { id: 'a', type: 'text', layout: { x: 0, y: 0, w: 6, h: 4 } },
      { id: 'b', type: 'text', layout: { x: 0, y: 6, w: 6, h: 4 } },
      { id: 'k1', type: 'text', layout: { x: 0, y: 20, w: 6, h: 3 } },
      { id: 'k2', type: 'text', layout: { x: 0, y: 30, w: 6, h: 3 } },
    ],
  }) as unknown as ReportPage
  const yOf = (out: Record<string, { y: number }>, id: string) => out[id].y

  it('拖**窗口里**的子卡：页上那两张的相对空档一个字节不动（只排窗口那一层）', () => {
    // b 往上拖到 a 身上 ⇒ 那一层收流（b 落到 4），页那一层**一格都不许动**
    const out = flowPreview(page(), { b: { x: 0, y: 0, w: 6, h: 4 } }, undefined, 'P')
    expect(yOf(out, 'a')).toBe(0)
    expect(yOf(out, 'b')).toBe(4) // 收流后的位置
    // ⚠️ 框高跟着内容收（11 → 9）⇒ 页上在它下面的跟着 -2，**两张一起**移 ⇒ 相对空档不变
    expect(yOf(out, 'k2') - yOf(out, 'k1')).toBe(10)
  })

  it('反面：不传层（老行为 = 整页每一层都排）⇒ 页上那段空档会被合上', () => {
    const out = flowPreview(page(), { b: { x: 0, y: 0, w: 6, h: 4 } })
    expect(yOf(out, 'k2') - yOf(out, 'k1')).toBe(3) // 收流把空档合上：两张紧挨着
  })

  it('拖**页上**的卡：窗口里的子卡一个字节不动', () => {
    // k1 拖到 y=0（窗口那一块让开）⇒ 窗口里的 a/b 仍是 0 / 6
    const out = flowPreview(page(), { k1: { x: 0, y: 0, w: 6, h: 3 } }, undefined, null)
    expect(yOf(out, 'a')).toBe(0)
    expect(yOf(out, 'b')).toBe(6)
  })

  it('🔴 框高不封顶：三张 8 行的卡同列 ⇒ 框长到 25 行（不是停在 20）', () => {
    const p = {
      id: 'p1',
      title: 't',
      components: [
        { id: 'P', type: 'panel', layout: { x: 0, y: 0, w: 12, h: 17 }, children: ['a', 'b', 'c'] },
        { id: 'a', type: 'text', layout: { x: 4, y: 0, w: 4, h: 8 } },
        { id: 'b', type: 'text', layout: { x: 4, y: 8, w: 4, h: 8 } },
        { id: 'c', type: 'text', layout: { x: 0, y: 0, w: 4, h: 8 } },
      ],
    } as unknown as ReportPage
    // c 横着挪到那一列（x 0 → 4）⇒ 同列三张依次码开 ⇒ 内容 24 行 ⇒ 框 25 行
    // ⚠️ 2026-10-16 第二百一十三轮起，**拖动预览不再跑「框随内容长」**（松手才长：往下拖时框一直长
    //    就永远拖不出去）⇒ 这一条改成直接断 `fitPanelsInPage`（改动漏斗跑的就是它）。
    const packed = flowPreview(p, { c: { x: 4, y: 0, w: 4, h: 8 } }, undefined, 'P')
    expect([packed.a.y, packed.b.y, packed.c.y].sort((m, n) => m - n)).toEqual([0, 8, 16])
    const out = fitPanelsInPage({ ...p, components: (p.components ?? []).map((c) => (packed[c.id] ? { ...c, layout: packed[c.id] } : c)) })
    expect((out.components ?? []).find((c) => c.id === 'P')!.layout.h).toBe(25)
  })

  it('`fitPanelsInPage` 的 `hidden`：正在离开这一层的子卡不再把框撑着', () => {
    // 换归属那一趟：子卡已经「不属于这一层」⇒ 框该收回去（不摘的话拖出去时框反而越长越高）
    const out = fitPanelsInPage(page(), new Set(['b']))
    expect((out.components ?? []).find((c) => c.id === 'P')!.layout.h).toBe(5) // 只剩 a（0..4）⇒ 标题栏 1 + 4
  })

  it('🔴 被拖那件**真正落下的那一格**＝收完流之后的那一格（落点虚框画的就是它）', () => {
    // 两张同列上下堆着：A（0..5）、B（8..16）。把 A 拖到**B 下面**（槽＝B 的下沿 16）——
    // 收流之后 B 提到 0、A 落在 8 ⇒ 虚框要画在 8 那一格（画在「槽」16 上就会出现
    // 「框画在最底下（多半已经出了视口）、卡片落在中间」，用户 2026-10-16：「拖动上方的到底部，
    // 看不到拖动的浅蓝底框」）。
    const p = {
      id: 'p1',
      title: 't',
      components: [
        { id: 'P', type: 'panel', layout: { x: 0, y: 0, w: 12, h: 17 }, children: ['A', 'B'] },
        { id: 'A', type: 'text', layout: { x: 0, y: 0, w: 6, h: 5 } },
        { id: 'B', type: 'text', layout: { x: 0, y: 8, w: 6, h: 8 } },
      ],
    } as unknown as ReportPage
    const out = flowPreview(p, { A: { x: 0, y: 16, w: 6, h: 5 } }, undefined, 'P')
    expect(out.A.y).toBe(8) // 落点（＝虚框那一格）
    expect(out.B.y).toBe(0) // 让出来的那一格由 B 顶上——空档因此是真的空档，看得见
  })
})

describe('🔴 夹回模型范围：窗口的 h 不夹、卡片的 h 照夹（2026-10-16）', () => {
  const d = (h: number, type: string) =>
    ({ pages: [{ id: 'p1', title: 't', components: [{ id: 'x', type, layout: { x: 0, y: 0, w: 6, h } }] }] }) as unknown as ReportDoc

  it('窗口 h=25 原样留着（它的高由内容决定）', () => {
    const out = clampLayouts(d(25, 'panel'))
    expect((out.pages![0].components![0] as ReportComponent).layout.h).toBe(25)
  })

  it('普通卡 h=25 仍夹回 20（单张卡的行数预算是另一条）', () => {
    const out = clampLayouts(d(25, 'text'))
    expect((out.pages![0].components![0] as ReportComponent).layout.h).toBe(20)
  })

  it('🔴 适应内容的表格 h 不夹（行数可以超过 20 行——夹了滚动条又回来）', () => {
    const doc = {
      pages: [{ id: 'p1', title: 't', components: [{ id: 'x', type: 'table', layout: { x: 0, y: 0, w: 6, h: 25 }, table: { height: 'content' } }] }],
    } as unknown as ReportDoc
    expect((clampLayouts(doc).pages![0].components![0] as ReportComponent).layout.h).toBe(25)
  })

  it('窗口**别的**越界照夹（x/w/y 一条不松）', () => {
    const doc = { pages: [{ id: 'p1', title: 't', components: [{ id: 'x', type: 'panel', layout: { x: 9, y: -3, w: 6, h: 25 } }] }] } as unknown as ReportDoc
    const l = (clampLayouts(doc).pages![0].components![0] as ReportComponent).layout
    expect(l).toEqual({ x: 6, y: 0, w: 6, h: 25 })
  })
})
