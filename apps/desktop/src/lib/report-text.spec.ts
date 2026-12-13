/** 文本块的档位表 / 对齐 / 裸文本判据 / 变量插值。
 *
 *  两条主线：
 *  ① **缺省取值不许动**。`body` 那一档必须逐字等于加这套档位之前各面用的常量（快照
 *     `body{font:14px/1.57}`、长图 `BASE='14px'` / `LINE=1.57`）——老报表里没有 `textStyle`，
 *     一打开就得跟从前逐像素一样。
 *  ② **取值名单没漂**。对齐/垂直对齐那几个词是落盘校验（sidecar 的 `report_schema.py`）与
 *     本模块各自写死的，漂了的表现是「面板给得出的选项，保存时被判非法」或者反过来的静默回落；
 *     照 `report-theme.spec.ts` 的先例，在这里钉一条。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  TEXT_ALIGN_ORDER,
  TEXT_PARA_GAP_EM,
  TEXT_TIERS,
  TEXT_TIER_ORDER,
  TEXT_VALIGN_ORDER,
  TEXT_VAR_TOKENS,
  alignOf,
  boldSegments,
  isBareText,
  renderTextVars,
  textInnerHtml,
  textRichOf,
  textVarsInlineSource,
  textVarsKey,
  textVarsOf,
  tierOf,
  todayIso,
  valignOf,
  type ReportTextVars,
} from './report-text'
import type { ReportComponent, ReportDoc } from './office-client'

function comp(patch: Partial<ReportComponent> = {}): ReportComponent {
  return { id: 'c1', type: 'text', layout: { x: 0, y: 0, w: 6, h: 2 }, text: '一段正文', ...patch }
}

/** 一份完整的插值上下文。**八个字段全写出来**（`ReportTextVars` 全是 required）：
 *  前四个是文档自己的、后四个是读者点出来的（设计期与静态各面一律空串）。 */
const VARS: ReportTextVars = {
  reportName: '销售月报', pageTitle: '经营概览', dataSource: '数据', date: '2026-09-18',
  clickValue: '华西', clickDimension: '地区',
  drillPath: '地区：华西 › 城市：成都', filters: '年份：2026',
}

describe('档位表', () => {
  it('四个档位，顺序即下拉顺序，正文排头（它就是默认档）', () => {
    expect(TEXT_TIER_ORDER).toEqual(['body', 'subhead', 'title', 'note'])
    expect(Object.keys(TEXT_TIERS)).toEqual([...TEXT_TIER_ORDER])
    expect(TEXT_TIER_ORDER[0]).toBe('body')
  })

  it('`body` 逐字等于加这套档位之前各面用的那套常量：14px / 400 / 1.57 / 正文色', () => {
    expect(TEXT_TIERS.body).toEqual({ px: 14, weight: 400, lineHeight: 1.57, tone: 'text' })
  })

  it('说明那一档取的是次要色（其余三档都走正文色）', () => {
    expect(TEXT_TIERS.note.tone).toBe('muted')
    expect(TEXT_TIERS.body.tone).toBe('text')
    expect(TEXT_TIERS.subhead.tone).toBe('text')
    expect(TEXT_TIERS.title.tone).toBe('text')
  })

  it('三档对齐，左排头', () => {
    expect(TEXT_ALIGN_ORDER).toEqual(['left', 'center', 'right'])
  })

  it('三档垂直对齐，**顶排头**——加这个字段之前文本块就是贴着内容框上沿写的', () => {
    expect(TEXT_VALIGN_ORDER).toEqual(['top', 'middle', 'bottom'])
    expect(TEXT_VALIGN_ORDER[0]).toBe('top')
  })
})

describe('tierOf / alignOf / valignOf：调用方永远拿得到确定值', () => {
  it('没有 textStyle 就是正文 + 左对齐 + 顶对齐', () => {
    expect(tierOf(comp())).toBe('body')
    expect(alignOf(comp())).toBe('left')
    expect(valignOf(comp())).toBe('top')
  })

  it('空对象也一样（patchComponent 删键删不干净时的半成品）', () => {
    expect(tierOf(comp({ textStyle: {} }))).toBe('body')
    expect(alignOf(comp({ textStyle: {} }))).toBe('left')
    expect(valignOf(comp({ textStyle: {} }))).toBe('top')
  })

  it('写了就取写了的值，**其余项仍然缺省补齐**', () => {
    const c = comp({ textStyle: { tier: 'title' } })
    expect(tierOf(c)).toBe('title')
    expect(alignOf(c)).toBe('left')
    expect(valignOf(c)).toBe('top')

    const v = comp({ textStyle: { valign: 'bottom' } })
    expect(tierOf(v)).toBe('body')
    expect(alignOf(v)).toBe('left')
    expect(valignOf(v)).toBe('bottom')
  })

  it('**水平与垂直各走各的**：只写一个不会把另一个也带过去（`middle` 是垂直专有词）', () => {
    const c = comp({ textStyle: { align: 'center', valign: 'middle' } })
    expect(alignOf(c)).toBe('center')
    expect(valignOf(c)).toBe('middle')
  })
})

describe('isBareText：画不画卡片壳就这一个判据', () => {
  it('文本块不勾壳 = 裸的（五个面都问它）', () => {
    expect(isBareText(comp())).toBe(true)
    expect(isBareText(comp({ textStyle: {} }))).toBe(true)
    expect(isBareText(comp({ textStyle: { tier: 'title', align: 'center' } }))).toBe(true)
  })

  it('勾了壳就不是裸的', () => {
    expect(isBareText(comp({ textStyle: { boxed: true } }))).toBe(false)
  })

  it('**别的类型一律不是裸文本** —— 它们本来就都画卡片', () => {
    expect(isBareText(comp({ type: 'kpi' }))).toBe(false)
    // 即便有人手写了 boxed:false，非文本也不受影响（壳照画）
    expect(isBareText(comp({ type: 'table', textStyle: { boxed: false } }))).toBe(false)
  })
})

describe('renderTextVars', () => {
  it('八个 token 各换一次', () => {
    expect(renderTextVars('{报表名} / {页名} / {数据源} / {日期}', VARS)).toBe('销售月报 / 经营概览 / 数据 / 2026-09-18')
    // 后四个是**读者点出来的**那几样（视图方案 §5.3）：产物里跟着点击与筛选变，静态各面恒空串
    expect(renderTextVars('{点击值}@{点击维度}', VARS)).toBe('华西@地区')
    expect(renderTextVars('{下钻路径}', VARS)).toBe('地区：华西 › 城市：成都')
    expect(renderTextVars('{筛选条件}', VARS)).toBe('年份：2026')
  })

  it('同一个 token 出现多次全都换', () => {
    expect(renderTextVars('{报表名}-{报表名}', VARS)).toBe('销售月报-销售月报')
  })

  it('没有 token 就原样返回（不留痕、不重排）', () => {
    expect(renderTextVars('一段普通正文\n第二行', VARS)).toBe('一段普通正文\n第二行')
  })

  it('**别的花括号原样留着**：`{随便}` 是字面量，不为它发明转义', () => {
    expect(renderTextVars('{随便}与{reportName}', VARS)).toBe('{随便}与{reportName}')
    expect(renderTextVars('{}', VARS)).toBe('{}')
    // 半个花括号同样不动
    expect(renderTextVars('{报表名', VARS)).toBe('{报表名')
  })

  it('值缺失时换成空串，不留下 `undefined`', () => {
    expect(renderTextVars('{报表名}', { ...VARS, reportName: '' })).toBe('')
    // 没下钻时 `{点击值}` 整段消失（而不是印一个 `undefined`）——静态各面印的就是这个样子
    expect(renderTextVars('[{点击值}]', { ...VARS, clickValue: '' })).toBe('[]')
  })

  it('词表与解析器同源：表里每一个 token 都真的会被换掉', () => {
    expect(TEXT_VAR_TOKENS).toHaveLength(8)
    for (const { token } of TEXT_VAR_TOKENS) {
      expect(renderTextVars(token, VARS)).not.toBe(token)
    }
    // 反向：解析器认的也只有表里这八个
    expect(new Set(TEXT_VAR_TOKENS.map((t) => t.token))).toEqual(
      new Set([
        '{报表名}', '{页名}', '{数据源}', '{日期}',
        '{点击值}', '{点击维度}', '{下钻路径}', '{筛选条件}',
      ]),
    )
  })
})

describe('textInnerHtml：整格正文（插值 → 转义 → 换行）', () => {
  it('转义与换行都在这一句里，两个渲染面共用', () => {
    expect(textInnerHtml('{报表名}', VARS)).toBe('销售月报')
    // 换行转 `<br>`：这一条与生成期那支逐字相同（否则同一个文本块在两个面上排版不一样）
    expect(textInnerHtml('上\n下', VARS)).toBe('上<br>下')
  })

  it('值里带尖括号也要转义——插值发生在转义之前', () => {
    expect(textInnerHtml('{点击值}', { ...VARS, clickValue: '<b>x</b>' })).toBe('&lt;b&gt;x&lt;/b&gt;')
  })
})

describe('boldSegments：`**强调**` 的切法（§22.6，三面共用这一处）', () => {
  it('成对的切出来：前后各一段普通字、中间那段是强调', () => {
    expect(boldSegments('本月 **华东** 最高')).toEqual([
      { t: '本月 ', bold: false },
      { t: '华东', bold: true },
      { t: ' 最高', bold: false },
    ])
  })

  it('**落单的两个星号原样留着**——作者想打两个字面星号时不会掉字', () => {
    expect(boldSegments('单价 ** 元')).toEqual([{ t: '单价 ** 元', bold: false }])
    expect(boldSegments('**只开不闭')).toEqual([{ t: '**只开不闭', bold: false }])
  })

  it('整串就是一处强调：只有一段，前面不留空段', () => {
    expect(boldSegments('**全部**')).toEqual([{ t: '全部', bold: true }])
  })

  it('连着两处强调各算一段；空串切出来是空的（不是一段空字）', () => {
    expect(boldSegments('**甲**和**乙**')).toEqual([
      { t: '甲', bold: true },
      { t: '和', bold: false },
      { t: '乙', bold: true },
    ])
    expect(boldSegments('')).toEqual([])
  })
})

describe('textRichOf：富文本那一档只由这一个判据说了算（§22.6）', () => {
  it('缺省关——存量定义里写过的 `**` 照旧原样印出来', () => {
    expect(textRichOf(comp())).toBe(false)
    expect(textRichOf(comp({ textStyle: {} }))).toBe(false)
    expect(textRichOf(comp({ textStyle: { tier: 'title' } }))).toBe(false)
  })

  it('**只有 true 那一档才算开**（`rich: false` 与没写同义：产物逐字节不变）', () => {
    expect(textRichOf(comp({ textStyle: { rich: true } }))).toBe(true)
    expect(textRichOf(comp({ textStyle: { rich: false } }))).toBe(false)
  })
})

describe('textInnerHtml 的富文本那一支（§22.6）', () => {
  it('`\\n` 从 `<br>` 变成**另起一段**：段距只挂在第二段起的那几段上', () => {
    expect(textInnerHtml('上\n下', VARS, true)).toBe(
      `<p style="margin:0">上</p><p style="margin:${TEXT_PARA_GAP_EM}em 0 0">下</p>`,
    )
    // 单段也要包一层 `<p>`：不包的话「一段变两段」那一刻整块字的盒子会跳一下
    expect(textInnerHtml('一整段', VARS, true)).toBe('<p style="margin:0">一整段</p>')
  })

  it('`**` 变成 `<strong>`，而且**是先转义、后包标签**', () => {
    expect(textInnerHtml('**粗**', VARS, true)).toBe('<p style="margin:0"><strong>粗</strong></p>')
    // 顺序反了就是把作者的输入当 HTML 解释——这里那对尖括号必须还是转义过的
    expect(textInnerHtml('**{点击值}**', { ...VARS, clickValue: '<img onerror=x>' }, true)).toBe(
      '<p style="margin:0"><strong>&lt;img onerror=x&gt;</strong></p>',
    )
  })

  it('不勾富文本时**逐字不变**：还是 `<br>`、两个星号还是两个星号', () => {
    expect(textInnerHtml('上\n下', VARS)).toBe('上<br>下')
    expect(textInnerHtml('**粗**', VARS)).toBe('**粗**')
  })

  it('段距那个数与内联声明**同一处**：内联源里必须真的把它声明出来', () => {
    // 产物里 `textInnerHtml` 的富文本支引用的是压缩后的短名，`textVarsInlineSource()` 不声明
    // 就是 `ReferenceError`——而且只在勾了富文本的报表上炸（生成期那份正文是画好的）。
    expect(TEXT_PARA_GAP_EM).toBe(0.5)
    expect(textVarsInlineSource()).toContain(`var TEXT_PARA_GAP_EM = ${TEXT_PARA_GAP_EM};`)
  })
})

describe('todayIso：本地日历，不是 UTC', () => {
  it('补零到 YYYY-MM-DD', () => {
    expect(todayIso(new Date(2026, 0, 5, 9, 0, 0))).toBe('2026-01-05')
    expect(todayIso(new Date(2026, 11, 31, 23, 59, 59))).toBe('2026-12-31')
  })

  it('**东八区清晨按本地日历算，不按 UTC 退回前一天** —— 倒退正是 `toISOString()` 干的事', () => {
    // 2026-09-18 07:00 本地（UTC+8）= 2026-09-17 23:00 UTC：两者不是同一天，
    // 所以这条能真的分辨出实现走的是哪一个（UTC 机器上这条会退化成恒真，但不会假红）
    expect(todayIso(new Date(2026, 8, 18, 7, 0, 0))).toBe('2026-09-18')
  })
})

describe('textVarsOf：一份文档 + 一页 → 那一页的插值上下文', () => {
  const report: ReportDoc = {
    version: '1.0',
    report: { name: '销售月报' },
    dataSources: [{ id: '数据', datasetId: 'ds-1' }],
    pages: [{ id: 'p1', title: '经营概览', components: [] }],
  }

  it('名字/数据源取文档，页名取这一页，日期取传进来的那一天', () => {
    expect(textVarsOf(report, report.pages[0], new Date(2026, 8, 18))).toEqual({
      reportName: '销售月报',
      pageTitle: '经营概览',
      dataSource: '数据',
      date: '2026-09-18',
      // **读者那四样在生成期恒为空串**：本函数是生成期那一份上下文（正文/PNG/PPTX/打印页/
      // 设计器画布都用它），那几面没有「读者点过哪一格」这回事。断言空串而不是「有值」，
      // 就是为了钉住这条：谁哪天顺手在这里填了值，静态各面就会印出一个不属于它们的数。
      clickValue: '',
      clickDimension: '',
      drillPath: '',
      filters: '',
    })
  })

  it('文档缺名字、没有数据源、页缺标题都不炸（回空串，不写 `undefined`）', () => {
    const bare = { pages: [{ id: 'p1' }] } as unknown as ReportDoc
    expect(textVarsOf(bare, {}, new Date(2026, 8, 18))).toEqual({
      reportName: '',
      pageTitle: '',
      dataSource: '',
      date: '2026-09-18',
      clickValue: '',
      clickDimension: '',
      drillPath: '',
      filters: '',
    })
  })
})

describe('textVarsKey：记忆键里不许混进版式', () => {
  function doc(layoutX: number, title = '经营概览'): ReportDoc {
    return {
      version: '1.0',
      report: { name: '销售月报' },
      dataSources: [{ id: '数据', datasetId: 'ds-1' }],
      pages: [{ id: 'p1', title, components: [comp({ layout: { x: layoutX, y: 0, w: 6, h: 2 } })] }],
    }
  }

  it('**同一份文档改版式，键不变** —— 否则拖动时每帧重建 vars 表，`Cell` 的 memo 白包', () => {
    const a = doc(0)
    const b = doc(6)
    expect(textVarsKey(a, a.pages)).toBe(textVarsKey(b, b.pages))
  })

  it('页名改了键就变（页名真的进插值）', () => {
    const a = doc(0, '经营概览')
    const b = doc(0, '明细')
    expect(textVarsKey(a, a.pages)).not.toBe(textVarsKey(b, b.pages))
  })

  it('报表名改了键也变；没有 pages 不炸', () => {
    const a = doc(0)
    const renamed = { ...a, report: { name: '经营月报' } }
    expect(textVarsKey(a, a.pages)).not.toBe(textVarsKey(renamed, renamed.pages))
    expect(textVarsKey({ report: { name: 'x' } } as ReportDoc, [])).toContain('x')
  })
})

// ---------------------------------------------------------------------------
// 跨语言镜像
// ---------------------------------------------------------------------------

/** 从 sidecar 的某个模块里抠出一个**字符串元组**字面量，例如 `TEXT_ALIGNS = ("left", "center")`。
 *  取值名单是落盘校验（report_schema）与渲染各面两边各自写死的，TS 这边还有一份
 *  —— 任一处漂了，表现是「面板给得出的选项，保存时被判非法」或者反过来的静默回落。 */
function pyTuple(module: string, name: string): string[] {
  const src = readFileSync(new URL(`../../src-tauri/resources/office-service/office_service/${module}`, import.meta.url), 'utf8')
  const at = src.indexOf(`${name} = (`)
  expect(at, `${module} 里没有 ${name}`).toBeGreaterThan(0)
  const open = src.indexOf('(', at)
  const body = src.slice(open + 1, src.indexOf(')', open))
  return [...body.matchAll(/"([^"]*)"/g)].map((m) => m[1])
}

describe('跨语言取值名单镜像（顺序也是它：两边都按它排下拉/报错）', () => {
  it('水平对齐三档两边一致', () => {
    expect(pyTuple('report_schema.py', 'TEXT_ALIGNS')).toEqual([...TEXT_ALIGN_ORDER])
  })

  it('垂直对齐三档两边一致，且**顶排头**（`top` 是默认档）', () => {
    expect(pyTuple('report_schema.py', 'TEXT_VALIGNS')).toEqual([...TEXT_VALIGN_ORDER])
  })

  it('**`middle` 是垂直专有词**：两套名单没有交集以外的重名（`center` 只属于水平那套）', () => {
    expect(TEXT_VALIGN_ORDER).not.toContain('center')
    expect(TEXT_VALIGN_ORDER.filter((v) => (TEXT_ALIGN_ORDER as readonly string[]).includes(v))).toEqual([])
  })
})
