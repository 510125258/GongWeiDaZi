/** 关联链（§21）从前的那个**数**：一份源最多几条关联。2026-09-26 用户拍「不限制关联数」，
 *  这个数就没了——这条 spec 于是从「两边比同一个数」翻成「**哪儿都不许再有这个数**」。
 *
 *  为什么不是「调大一点」：留一个数就必然要在 client 里再抄一份镜像（面板要据此决定那颗加号
 *  灰不灰、那两句提示怎么写），两边一漂就是**界面说可以、保存被拒**（`TOO_MANY_JOINS`），
 *  而屏幕上一切正常。这件事真正的闸从头到尾都是**行数**（`MAX_JOIN_ROWS`，20 万，
 *  `_apply_step` **逐步**判）：链再长也过不了那一关，所以条数这一层不必再管——删掉这个数
 *  比维护两处镜像便宜。
 *
 *  于是判据反过来：那个常量在 sidecar 与 client **任何一处都不该再出现**（留一句「上限是 N」
 *  的提示也算——那正是漂的起点），而那个行数的闸还在、还在逐步判。链本身的形状（`joins_of`
 *  两种形状归一、同一张表一条链上不重复）另有判据，一条都没动；「第三条接得下去」这件事
 *  由 sidecar 的 `test_join_chain_third_step_has_no_cap` 跑真数据证（比在这里读源码强）。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/** ⚠️ **读进来先归一换行**：盘上这些 `.py` 是 CRLF（`core.autocrlf=true`，而 .gitattributes
 *  只钉了 `.sh` / `.toml`），而下面那几条锚点里带 `\n` —— 不归一就恒不配（本仓的老坑，
 *  见 memory `patch-anchor-and-crlf-hazards`）。 */
const pyJoin = readFileSync(
  new URL('../../src-tauri/resources/office-service/office_service/report_join.py', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n')
const pySchema = readFileSync(
  new URL('../../src-tauri/resources/office-service/office_service/report_schema.py', import.meta.url),
  'utf8',
)
const sources = readFileSync(new URL('./report-sources.ts', import.meta.url), 'utf8')
const designer = readFileSync(new URL('../components/ReportDesigner.tsx', import.meta.url), 'utf8')
const modal = readFileSync(new URL('../components/ReportJoinModal.tsx', import.meta.url), 'utf8')

/** 从源码里抠一个模块级整数常量（`NAME = 2`）。 */
function intConst(src: string, name: string): number {
  const m = new RegExp(`^${name} = (\\d+)$`, 'm').exec(src)
  expect(m, `${name} 没找到——它改名了？`).not.toBeNull()
  return Number(m![1])
}

describe('一份源接几条关联：**不设上限**（2026-09-26）', () => {
  it('sidecar 的定义侧与落盘校验侧都不再有这个常量', () => {
    expect(pyJoin).not.toContain('MAX_JOINS_PER_SOURCE')
    expect(pySchema).not.toContain('MAX_JOINS_PER_SOURCE')
    // 那个错误码跟着它一起走——它只在「条数超了」这一件事上出现过
    expect(pySchema).not.toContain('TOO_MANY_JOINS')
  })

  it('client 也不再镜像一个数（常量、灰按钮、那句提示一并不在）', () => {
    for (const src of [sources, designer, modal]) {
      expect(src).not.toContain('MAX_JOINS_PER_SOURCE')
    }
  })

  /** 真正的闸是行数：它没有跟着条数缩放（不是「链越长每条的行数上限越小」那种设计），
   *  也**不是**保存时才判一次——`_apply_step` 每接上一条就量一次，链再长也过不了这一关。 */
  it('成本闸是另一个数（`MAX_JOIN_ROWS`），它还在、还是逐步判的', () => {
    expect(intConst(pyJoin, 'MAX_JOIN_ROWS')).toBe(200000)
    expect(pyJoin).toMatch(/rows > MAX_JOIN_ROWS/)
    expect(pyJoin).toMatch(/for i, join in enumerate\(joins\):/)
  })
})

describe('sidecar 那边 `joins_of` 一处归一', () => {
  it('`join` 写成对象 = 一条：两种形状在 `joins_of` 里归一（四个调用点一处都不改）', () => {
    expect(pyJoin).toMatch(/def joins_of\(/)
    // 两种形状都得收——只收数组的话存量报表会静默少掉那条关联；只收对象的话面板写的链当场丢
    expect(pyJoin).toMatch(/if isinstance\(j, dict\):\n\s+return \[j\]/)
    expect(pyJoin).toMatch(/if isinstance\(j, list\):/)
    // 数组里不是对象的那几项不算一条（界面上还没落盘的候选关联会喂进来）
    expect(pyJoin).toMatch(/\[x for x in j if isinstance\(x, dict\)\]/)
  })
})

/** 关联那一套文案的**落点**（`ai.report.source.join*`）。
 *
 *  这一块从前只有一半进了 seed：另一半只写了 `defaultValue`，中文下看不出差别（屏幕上印的就是
 *  那份兜底），**别的语言下当场露**——运行时从 API 拉语言包，查不到就回落 `defaultValue`，
 *  于是整段弹窗在英文界面里还是中文。从前是「一条关联」那一版留下的欠账，§21 把这一块整个
 *  补上了。
 *
 *  判据是**双向**的：用了的必须在 seed 里；seed 里那些 `join*` 也不能是没人读的死键——上限那
 *  三句（`joinTaken` / `joinMoreFull` / `joinCap`）就是随着「不限制关联数」一起走的，留着它们
 *  这一条当场红。
 *
 *  **扫的是哪几个文件，是这条判据最容易做错的地方**（2026-09-26 晚）。四个面读这一族文案：
 *  右栏卡（`ReportDesigner`）、配关联的弹窗（`ReportJoinModal`）、数据预览弹窗里那两张卡
 *  （`ReportSourcePreviewModal`，`joinMainLabel` / `joinWithLabel` 撤掉右栏 ① 之后**只剩它在读**）、
 *  以及只看不改的那只查看窗（`ReportJoinViewModal`）。**漏一个的后果是双向的**：那边新加的键
 *  会被判成死键，而它真读的键会被判成「没人用」。
 *  **不能图省事去扫整个目录**：`join*` 是文案的**键名**，注释里写着 `（`joinCap` 已删）` 这样的
 *  句子照样能匹配上——扫全树等于把注释当成使用点，那几条死键判据就永远绿。 */
describe('关联文案都在 seed 语言包里（`ai.report.source.join*`）', () => {
  const seed = JSON.parse(
    readFileSync(new URL('../../../api/src/i18n/seed/locales/zh-CN.json', import.meta.url), 'utf8'),
  ) as { ai: { report: { source: Record<string, string> } } }
  const pack = seed.ai.report.source
  const preview = readFileSync(new URL('../components/ReportSourcePreviewModal.tsx', import.meta.url), 'utf8')
  const view = readFileSync(new URL('../components/ReportJoinViewModal.tsx', import.meta.url), 'utf8')
  const used = [
    ...new Set(
      [designer, modal, preview, view].flatMap((src) =>
        [...src.matchAll(/ai\.report\.source\.(join[A-Za-z]*)/g)].map((m) => m[1]),
      ),
    ),
  ].sort()
  const seeded = Object.keys(pack)
    .filter((k) => k.startsWith('join'))
    .sort()

  it('面板用到的每一句都查得到（查不到就只剩中文兜底，英文界面里当场露）', () => {
    expect(used.filter((k) => !(k in pack))).toEqual([])
    for (const k of used) expect(String(pack[k]).trim(), k).not.toBe('')
  })

  it('seed 里没有没人读的 `join*` 死键', () => {
    expect(seeded.filter((k) => !used.includes(k))).toEqual([])
  })
})

/** 弹窗左边那列（「主表列」/「左边那列」）的候选**从哪一份来**。
 *
 *  sidecar 那两种形状各有一个读法：带 `join` 的那次 inspect 回详情形（平铺 `columns[]`，右表的列
 *  带 `<右表名>·` 前缀）→ `fieldsOfJoined`；不带的那次回概览（`sheets[]`）→ `fieldsOfInspect`。
 *  **拿错不报错，只回 `undefined`**，而界面上那是「一个候选都没有」——看起来像「这张表没列」。
 *
 *  2026-09-26 真机验收抓到的就是这个：链上那条新加的 effect 用 `fieldsOfInspect` 去读详情形，
 *  于是**每一个**关联弹窗左边都空掉（「编辑关联」那颗从 A1 起就是好的，也跟着坏了）。
 *  两条判据各钉一半：读法对不对、以及「有没有前几条」这个判据是不是按**条数**算的。 */
describe('链上「左边那列」读的是哪一份清单', () => {
  it('链上那份用 `fieldsOfJoined`（详情形），不是 `fieldsOfInspect`', () => {
    expect(modal).toContain('fieldsOfJoined(ins)')
    // 详情形没有 `sheets[]`，拿概览那把读法读它恒 undefined——这行是那次的形状
    expect(modal).not.toContain('fieldsOfInspect(ins, mainSheet)')
  })

  it('「有没有前几条」按**条数**算，不是按 `priorKey` 是不是空串', () => {
    // `JSON.stringify([])` 是 `"[]"`——**真值**。拿它当判据，等于把每一条（含「编辑第一条」那条路）
    // 都当成链上第 2 条：左边去读 `left.joined`，而那个只在真在链上时才被填过，于是整列空掉。
    expect(modal).toContain('const onChain = prior.length > 0')
    expect(modal).toContain('onChain ? left.joined : fieldsOf(left)')
    expect(/priorKey\s*\?/.test(modal)).toBe(false)
    // 那一趟 inspect 也只在真在链上时才发（空链发了就是白跑一次 DuckDB，还会把左边冲成空的）
    expect(modal).toContain('if (!open || !onChain || !mainDatasetId || !mainSheet) return')
  })
})

/** **两把读法各认一种形状**，而拿错**不报错、只回 `undefined`**——所以三处调用点各钉一条：
 *  带 `sheet`（或 `join`）的那趟 inspect 回详情形（平铺 `columns[]`），只能用 `fieldsOfJoined` 读；
 *  不带的那趟回概览（`sheets[]`），只能用 `fieldsOfInspect` 读。改回旧写法就红。
 *
 *  2026-09-26 一天里修了两处同款：关联弹窗链上那条 effect（见上一条 describe 的注释）与
 *  `agent-runner` 的 `stampDrill`（它从前一律用概览那把，而源的 `sheet` 恒在 → 日期链静默盖不出来）。
 *  那两处当时各有一条判据。⚠️ **2026-10-09：`stampDrill` 那条判据（`report-drill-stamp.spec.ts`）
 *  已随文件一起退役**——`stampDrill` 服务的是**旧 AI 工具链**（`create_report`/`update_report`
 *  那条路），DSH 换底座时整支没了，本分支恢复报表编辑器时也没把它捞回来。
 *  设计器这条 `loadFields` 的判据留下来（它还在）。 */
describe('设计器 `loadFields`：两趟 inspect 各用各的读法', () => {
  it('设计器 `loadFields`：带 `join` 的那趟走详情形读法，不带的那趟走概览', () => {
    expect(designer).toContain('const got = join ? fieldsOfJoined(ins) : fieldsOfInspect(ins, sheet)')
  })
})
