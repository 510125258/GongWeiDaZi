/** 组件类型登记表的三道钉子。
 *
 *  ① **跨语言镜像**：`COMPONENT_TYPES` / 取数与否 / 能不能发起下钻三项与 sidecar 的
 *     `report_schema.py` 逐字一致。两边没有共用代码（一个 TS、一个 Python，中间隔着 HTTP），
 *     所以只能读 `.py` 源抽名字——与 `report-chart-types.spec.ts` / `report-theme.spec.ts` 同款。
 *     漂了的症状很具体：界面上给得出的类型落盘被判 `BAD_COMPONENT_TYPE`；或者面板允许在指标卡上
 *     配下钻阶梯，而保存时被拒（指标卡没有取值点可点，它是下钻的**跟随者**）。
 *
 *  ② **左栏磁贴不许漏**：`COMPONENT_TILES` 必须恰好是「全部类型去掉 chart」。它是字面量元组
 *     （`ComponentTile` 那个类型靠它做 `GLYPHS` 的穷尽检查），所以不能从登记表派生——只能钉住。
 *     加一个组件类型而忘了加磁贴，症状是「新组件在右栏能配、左栏却点不出来」。
 *
 *  ③ **协议上的组件键都得有人认领**：`FIELD_EDITOR` 里每一个 `pages[].components[].<键>`
 *     都必须出现在某个类型的 `keys` 里。加一个协议键而没有任何类型认它，就是一个**死键**
 *     ——写得进定义、没有任何一处在读，与「带错键是硬错」那条纪律正相反。
 *
 *  ④ **每块磁贴都得有一把左栏文案**：`ai.report.design.palette.<type>` 在**两份**语言包里
 *     都要有（客户端内置那份 + api 种子那份）。漏了的症状是左栏那一行**显示键名本身**
 *     ——`ReportPalette` 拼键时不给 `defaultValue`。对比卡漏过一次、窗口又漏过一次。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  COMPONENT_TYPES,
  canDrillIn,
  componentKeys,
  defaultComponentSize,
  hasCardShell,
  hasHead,
  kindOf,
  rendersIn,
  takesData,
  type ComponentFace,
} from './report-component-types'
import { FIELD_EDITOR } from './report-design'
import { COMPONENT_TILES } from './report-chart-types'
import { isBareText } from './report-text'
import type { ReportComponent } from './office-client'

/** sidecar 那份源文件。从**本文件**起算，不从 cwd：换谁跑（包内、还是仓库根一次性跑全部）都指得到 */
function pySource(): string {
  return readFileSync(
    new URL('../../src-tauri/resources/office-service/office_service/report_schema.py', import.meta.url),
    'utf8',
  )
}

/** 抽一个单行集合字面量：`NAME = {"a", "b"}` → `['a','b']`（保序）。 */
function pySet(src: string, name: string): string[] {
  const at = src.indexOf(`${name} = {`)
  expect(at, `report_schema.py 里找不到 ${name}`).toBeGreaterThan(0)
  const body = src.slice(src.indexOf('{', at) + 1, src.indexOf('}', at))
  return [...body.matchAll(/"([a-z_]+)"/g)].map((m) => m[1])
}

/** 每个渲染面各自那个文件。`faces` 说「画得出来」的面，文件里必须真的提到那个类型。
 *  **`pptx` 那一档 2026-09-29 随报表 PPTX 出口退役**（`docs/DECK-PPTX-PLAN.md` §3 A 块）：
 *  它指的是 `lib/report-pptx.ts`，而那份文件已经删了——继续留着这一行，这一组用例会变成
 *  「读一个不存在的文件」，报出来的是一句跟本意无关的 ENOENT。 */
const FACE_FILES: Record<ComponentFace, string> = {
  canvas: 'components/ReportCanvas.tsx',
  html: 'lib/report-export.ts',
  png: 'lib/report-image.ts',
}

function faceSource(file: string): string {
  return readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
}

/** 造一张最小卡片。`keys` 之外的东西一概不管——这里只问类型层面的声明。 */
function comp(type: ReportComponent['type'], extra: Partial<ReportComponent> = {}): ReportComponent {
  return { id: 'c_1', type, layout: { x: 0, y: 0, w: 3, h: 2 }, ...extra }
}

describe('与 sidecar 的镜像', () => {
  it('类型名单逐字一致', () => {
    expect([...COMPONENT_TYPES].sort()).toEqual(pySet(pySource(), 'COMPONENT_TYPES').sort())
  })

  it('「取不取数」逐字一致', () => {
    expect(COMPONENT_TYPES.filter(takesData).sort()).toEqual(pySet(pySource(), 'DATA_TYPES').sort())
  })

  it('「能不能发起下钻」逐字一致', () => {
    expect(COMPONENT_TYPES.filter(canDrillIn).sort()).toEqual(pySet(pySource(), 'DRILL_TYPES').sort())
  })

  it('指标卡是下钻的跟随者，不是发起者', () => {
    // 单独写一条：这一条最容易被「顺手加上」而没人发现——KPI 上没有取值点可点，
    // 声明了阶梯就是结构上无解（sidecar 会拒），而面板看起来一切正常。
    expect(canDrillIn('kpi')).toBe(false)
    expect(takesData('kpi')).toBe(true)
  })
})

describe('左栏磁贴', () => {
  it('恰好是「全部类型去掉 chart」', () => {
    expect([...COMPONENT_TILES]).toEqual(COMPONENT_TYPES.filter((t) => t !== 'chart'))
  })

  it('每块磁贴都有一把 palette 键，**两份**语言包里都有', () => {
    // 这条是 T3 与 W2 各栽过一次的那个形态：`ReportPalette.tsx:201` 按类型拼键
    // （`ai.report.design.palette.${type}`）且**不给 `defaultValue`**，i18next 找不到键就把它
    // 原样吐出来——左栏那一行显示的是键名本身。加一个组件类型时右栏面板那侧的字多半会补，
    // 左栏这把键最容易漏（对比卡漏过一次，窗口又漏过一次）。
    // 两份都要钉：客户端内置那份管首次启动，api 种子那份管运行时拉的文案——只补一份就是
    // 同一个词在两种时机下两个样子。
    const locales = [
      new URL('../i18n/zh-CN.json', import.meta.url),
      new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url),
    ]
    for (const url of locales) {
      const palette = JSON.parse(readFileSync(url, 'utf8'))?.ai?.report?.design?.palette as Record<string, string>
      expect(palette, url.pathname).toBeTruthy()
      for (const type of COMPONENT_TILES) {
        expect(palette[type], `${url.pathname} 缺 palette.${type}`).toBeTruthy()
      }
    }
  })
})

describe('协议键都有人认领', () => {
  it('FIELD_EDITOR 里每个组件键都出现在某个类型的 keys 里', () => {
    const claimed = new Set(COMPONENT_TYPES.flatMap((t) => [...componentKeys(t)]))
    // 只取**顶层**组件键：`pages[].components[].textStyle.boxed` 那种子路径归 textStyle 管。
    // `id`/`type`/`layout` 是共有的，不在任何类型的 keys 里（登记表只管「专属键」，见它的注释）。
    const shared = new Set(['id', 'type', 'layout'])
    const orphans = Object.keys(FIELD_EDITOR)
      .map((p) => /^pages\[\]\.components\[\]\.([a-zA-Z]+)$/.exec(p)?.[1])
      .filter((k): k is string => !!k && !shared.has(k) && !claimed.has(k))
    expect(orphans).toEqual([])
  })
})

describe('每个渲染面都提到了画得出来的类型', () => {
  for (const [face, file] of Object.entries(FACE_FILES) as [ComponentFace, string][]) {
    it(`${face}（${file}）`, () => {
      const src = faceSource(file)
      const promised = COMPONENT_TYPES.filter((t) => rendersIn(t, face))
      const missing = promised.filter((t) => !src.includes(`'${t}'`))
      expect(missing, `${file} 里找不到这几种类型的字面量，但登记表说它在这一面画得出来`).toEqual([])
    })
  }
})

/** **对比卡那一格的颜色，每个面读的是同一处**（§22.10 G4 的 C4）。
 *
 *  「规则命中 → 它的 `else` → 回落涨跌色」这三档的顺序只在 `compareModel` 里结算一次，
 *  各面拿的是结算好的色档（`compareToneAt`）。哪个面自己写一遍「先看规则、再看 `tone`」，
 *  症状是**屏幕上这格是红的、导出的 PDF 里是绿的**——而两个面各自看都挑不出错，
 *  只能靠这一条「谁也不许自己解规则」照出来。HTML 与 PDF 两面共用 `report-cell` 那一份
 *  产物 runtime，所以这里三个文件就是四个面（画布 / HTML / PNG / PDF）。**PPTX 那一面
 *  2026-09-29 退役**（`docs/DECK-PPTX-PLAN.md` §3 A 块），四个文件随之变三个。 */
describe('条件格式：没有一面自己去解规则', () => {
  for (const file of ['components/ReportCanvas.tsx', 'lib/report-cell.ts', 'lib/report-image.ts']) {
    it(`${file} 只调 compareToneAt，不碰 thresholdTone`, () => {
      const src = faceSource(file)
      expect(src, `${file} 没调 compareToneAt（那一格的颜色档就没落笔）`).toContain('compareToneAt(')
      // 解阈值那一档的求解器只有两处调用方（`columnStyles` 与对比卡的 `compareRulesOf`），
      // 都在内核里——渲染面自己调它，等于把「谁赢」这件事又抄了一份
      expect(src, `${file} 自己解了 thresholds（C4 那三档的顺序会被抄成第二份）`).not.toContain('thresholdTone(')
    })
  }
})

describe('卡片壳的判据', () => {
  it('文本块按 boxed 定，其余类型按登记表定', () => {
    expect(hasCardShell(comp('text'))).toBe(false)
    expect(hasCardShell(comp('text', { textStyle: { boxed: true } }))).toBe(true)
    expect(hasCardShell(comp('kpi'))).toBe(true)
    expect(hasCardShell(comp('table'))).toBe(true)
    expect(hasCardShell(comp('chart'))).toBe(true)
    expect(hasCardShell(comp('compare'))).toBe(true)
    // 筛选器格子自带一套一模一样的壳，外面再套一层就是双描边
    expect(hasCardShell(comp('filter'))).toBe(false)
    // 图片块的壳是**图自己**：`shell: 'never'`，而 `isBareText` 判的是「文本块有没有框」——
    // 两者都指向「没有壳」但不是同一条判据（见下一条那条等价性钉子）
    expect(hasCardShell(comp('image'))).toBe(false)
    // 第一百三十一轮那三个版式件同理：一条分隔线 / 一行标题 / 一块空地**自己就是那一格的样子**，
    // 外面再套一层白底壳，观感是「一条线外头还有个框」（用户要的正是「不加卡片的版式件」）。
    expect(hasCardShell(comp('divider'))).toBe(false)
    expect(hasCardShell(comp('heading'))).toBe(false)
    expect(hasCardShell(comp('spacer'))).toBe(false)
    // 四个数据展示件照旧有壳：进度 / 排行 / 指标组 / 图表+明细表都是「一张卡里画东西」，
    // 与 kpi/table/chart 那一档同款。**这一条与上面三个是一对**：少了它，谁哪天把
    // `shell` 抄成 `'never'` 也照绿。
    expect(hasCardShell(comp('progress'))).toBe(true)
    expect(hasCardShell(comp('rank'))).toBe(true)
    expect(hasCardShell(comp('metric_group'))).toBe(true)
    expect(hasCardShell(comp('chart_table'))).toBe(true)
  })

  it('isBareText 与从前那句逐类型等价', () => {
    // 从前是 `comp.type === 'text' && !comp.textStyle?.boxed`。换成读登记表之后
    // **每一个类型上的返回值都必须一样**——它是每个面共用的判据（底色/描边/圆角 + 内边距）。
    const legacy = (c: ReportComponent) => c.type === 'text' && !c.textStyle?.boxed
    const samples: ReportComponent[] = [
      comp('text'),
      comp('text', { textStyle: { boxed: true } }),
      comp('text', { textStyle: { boxed: false } }),
      comp('kpi'),
      comp('table'),
      comp('chart'),
      comp('compare'),
      comp('filter'),
      // 图片块：`shell` 那一格是 `never`（各面在画壳那一段之**前**分派），但 `isBareText` 问的是
      // 「这是不是一个不带框的**文本块**」——它在图片上是 `false`。这一条正是「`shell:'never'` 不
      // 等于 bare」那个坑的钉子：任何一面把图片块排到共享壳代码**之后**，就会多画一只白盒子。
      comp('image'),
      // 第一百三十一轮那七个一并列进来：`isBareText` 是每个面共用的判据（底色/描边/圆角 + 内边距），
      // 新类型只要有一个在上面返回 `true`，屏幕上就是「一条分隔线被塞进一只带内边距的白盒子」。
      // 三个版式件尤其危险——它们的 `shell` 正是 `never`，与图片块同一个坑。
      comp('divider'),
      comp('heading'),
      comp('spacer'),
      comp('progress'),
      comp('rank'),
      comp('metric_group'),
      comp('chart_table'),
    ]
    for (const c of samples) expect(isBareText(c), `${c.type}`).toBe(legacy(c))
  })
})

describe('兜底与默认值', () => {
  it('不认识的类型走兜底：不取数、不画壳、每个面都当画不出来', () => {
    const k = kindOf('nope')
    expect(k.data).toBe(false)
    expect(k.drill).toBe(false)
    expect(k.shell).toBe('never')
    expect(Object.values(k.faces).every((v) => v === false)).toBe(true)
  })

  it('默认尺寸与从前那张表一字不差', () => {
    // 这几个数字决定「点一下磁贴掉在哪儿、占多大」，改动是有意的才改
    expect(defaultComponentSize('kpi')).toEqual({ w: 3, h: 2 })
    expect(defaultComponentSize('table')).toEqual({ w: 6, h: 6 })
    expect(defaultComponentSize('chart')).toEqual({ w: 6, h: 6 })
    expect(defaultComponentSize('compare')).toEqual({ w: 6, h: 5 })
    expect(defaultComponentSize('text')).toEqual({ w: 12, h: 2 })
    expect(defaultComponentSize('filter')).toEqual({ w: 12, h: 2 })
    // 图片块一放下去 4×4 格（192×192）：logo 与示意图都在这个量级，图多半是正方形的
    expect(defaultComponentSize('image')).toEqual({ w: 4, h: 4 })
    // 窗口 6×6（半页宽、288px 高）：装得下两三张卡片，是「先拉个框再往里放」的常见起点
    expect(defaultComponentSize('panel')).toEqual({ w: 6, h: 6 })
    // 第一百三十一轮那七个。数字同样是「改动是有意的才改」：它们决定新磁贴点一下掉在哪儿、
    // 占多大，而那正是作者对这套组件的第一印象（一放下去就要拖，说明缺省尺寸没量对）。
    // 版式件三个都**整页宽**：分隔与标题「横着划开一段」，占半格宽会看着像一张卡片；
    // 占位块反过来——3×1 是「把下面那一段推开一行」的最小可用量。
    expect(defaultComponentSize('divider')).toEqual({ w: 12, h: 1 })
    expect(defaultComponentSize('heading')).toEqual({ w: 12, h: 2 })
    expect(defaultComponentSize('spacer')).toEqual({ w: 3, h: 1 })
    // 展示件：进度 4×4、排行 4×5（比进度高一行，缺省八行名次一屏看个大概）、
    // 指标组整页宽两行高（三个数并排）、组合卡 6×8（上图下表各占一半）
    expect(defaultComponentSize('progress')).toEqual({ w: 4, h: 4 })
    expect(defaultComponentSize('rank')).toEqual({ w: 4, h: 5 })
    expect(defaultComponentSize('metric_group')).toEqual({ w: 12, h: 2 })
    expect(defaultComponentSize('chart_table')).toEqual({ w: 6, h: 8 })
  })
})

/* ------------------------------ 卡片头（`head`，2026-10-14） ------------------------------ */

describe('🔴 卡片头：十型认领、五型不认，且 sidecar 那侧**不判类型**', () => {
  const YES = ['kpi', 'table', 'chart', 'compare', 'text', 'image', 'progress', 'rank', 'metric_group', 'chart_table']
  const NO = ['filter', 'panel', 'divider', 'heading', 'spacer']

  it('认领的正好是「有自己那段正文」的十型', () => {
    for (const t of YES) expect(hasHead(t), t).toBe(true)
    for (const t of NO) expect(hasHead(t), t).toBe(false)
  });

  it('🔴 两半加起来正好是全部类型 —— 加类型时必须表态（漏一个 = 既没头、也没人说不该有）', () => {
    expect([...YES, ...NO].sort()).toEqual([...COMPONENT_TYPES].sort())
  });

  it('🔴 sidecar 那一侧：`_validate_head` 的调用**不传 ctype**（通用键，与互斥键那一族正相反）', () => {
    const py = pySource()
    expect(py).toContain('def _validate_head(')
    // 互斥键那些都是 `(comp, cpath, ctype, errors)`；这一条只有三个参数 ⇒ 每一型都过这一关
    expect(py).toContain('_validate_head(comp, cpath, errors)')
    expect(py).toContain('BAD_HEAD')
    // 整份报表那一档也校验了（`report.headAlign`，与 `cardStyle` 同一条）
    expect(py).toContain('BAD_HEAD_ALIGN')
  });
});
